import {
  buildTelemetryFromMemorySteps,
  extractLiveConversationStatus,
  type ConversationTelemetrySnapshot,
} from '../../shared/features/telemetry.ts';
import {
  findAgentStateManager,
  findHostReduxStore,
  readSelectedModelLabel,
  type AgentStateManager,
  type HostReduxStore,
} from './adapter.ts';
import { callDaemon, isDaemonRpcAvailable } from './rpc.ts';

const IDLE_CACHE_TTL_MS = 15_000;
const RUNNING_CACHE_TTL_MS = 4_000;
const FAILED_CACHE_TTL_MS = 2_000;
const TELEMETRY_RPC_TIMEOUT_MS = 5_000;
const RPC_UNSUPPORTED_COOLDOWN_MS = 30_000;
const MAX_EMPTY_RETRIES = 4;
const MAX_CLIENT_CACHE = 48;

/**
 * Distinguishes a legacy daemon missing `telemetry.get` from transient RPC failures (timeout/busy/dispose).
 */
export function classifyTelemetryRpcError(message: string): 'unsupported' | 'transient' {
  if (/unsupported|unknown\s+method|not\s+implemented/i.test(message)) {
    return 'unsupported';
  }
  return 'transient';
}

export interface TelemetryCacheEntry {
  snapshot: ConversationTelemetrySnapshot | null;
  fetchedAtMs: number;
  stepCount: number;
  lastModifiedMs: number | null;
  lastFetchOk: boolean;
  viaRpc: boolean;
  consecutiveMisses: number;
  inFlight: Promise<ConversationTelemetrySnapshot | null> | null;
}

export interface TelemetryLiveHint {
  isRunning?: boolean;
  isBackground?: boolean;
  kind?: string;
  stepCount?: number;
  lastModifiedMs?: number | null;
  force?: boolean;
}

export type TelemetryStoreListener = (cascadeId: string, entry: TelemetryCacheEntry) => void;

export interface TelemetryStoreDeps {
  fetchTelemetry: (
    cascadeId: string,
    timeoutMs: number
  ) => Promise<{ ok: boolean; snapshot: ConversationTelemetrySnapshot | null }>;
  isRpcAvailable: () => boolean;
  isHidden: () => boolean;
  now: () => number;
  readStoreState: () => Record<string, unknown> | null;
  readMemoryFallback: (cascadeId: string) => ConversationTelemetrySnapshot | null;
}

export interface TelemetryStore {
  getEntry(cascadeId: string): TelemetryCacheEntry | undefined;
  getSnapshot(cascadeId: string): ConversationTelemetrySnapshot | null;
  request(cascadeId: string, hint?: TelemetryLiveHint): void;
  needsRetry(cascadeId: string, hint?: TelemetryLiveHint): boolean;
  subscribe(listener: TelemetryStoreListener): () => void;
  reset(): void;
}

interface ResolvedLiveMeta {
  isRunning: boolean;
  isBackground: boolean;
  stepCount: number;
  lastModifiedMs: number | null;
}

function normalizeCascadeId(raw: string): string {
  return String(raw || '').trim().toLowerCase();
}

function createDefaultDeps(): TelemetryStoreDeps & { resetRefs: () => void } {
  let cachedStore: HostReduxStore | null = null;
  let cachedAgentMgr: AgentStateManager | null = null;

  return {
    fetchTelemetry: (cascadeId, timeoutMs) =>
      callDaemon('telemetry.get', { cascadeId }, timeoutMs),
    isRpcAvailable: () => isDaemonRpcAvailable(),
    isHidden: () => typeof document !== 'undefined' && Boolean(document.hidden),
    now: () => Date.now(),
    readStoreState: () => {
      if (!cachedStore) {
        cachedStore = findHostReduxStore();
      }
      if (!cachedStore) return null;
      try {
        const st = cachedStore.getState();
        return st && typeof st === 'object' ? (st as Record<string, unknown>) : null;
      } catch {
        cachedStore = null;
        return null;
      }
    },
    readMemoryFallback: (cascadeId: string) => {
      if (!cachedAgentMgr) {
        cachedAgentMgr = findAgentStateManager();
      }
      if (!cachedAgentMgr) return null;
      try {
        const provider = cachedAgentMgr.peek(cascadeId);
        const state = provider?.getState();
        const trajSlice = state?.trajectorySlice as Record<string, unknown> | undefined;
        const steps = trajSlice?.stepsInSlice;
        const turnCount = Array.isArray(state?.turns) ? state.turns.length : undefined;
        const stepCount =
          typeof trajSlice?.totalStepsLength === 'number' ? trajSlice.totalStepsLength : undefined;
        const fallbackModel = readSelectedModelLabel();
        return buildTelemetryFromMemorySteps(cascadeId, steps, fallbackModel, {
          turnCount,
          stepCount,
        });
      } catch {
        return null;
      }
    },
    resetRefs: () => {
      cachedStore = null;
      cachedAgentMgr = null;
    },
  };
}

/**
 * Shared client-side cache and request deduplicator for `telemetry.get` across
 * right-side Session Stats, hover cards, and composer toolbar context/perf UI.
 */
export function createTelemetryStore(
  overrides: Partial<TelemetryStoreDeps> = {},
  onReset?: () => void
): TelemetryStore {
  const defaults = createDefaultDeps();
  const deps: TelemetryStoreDeps = {
    fetchTelemetry: overrides.fetchTelemetry ?? defaults.fetchTelemetry,
    isRpcAvailable: overrides.isRpcAvailable ?? defaults.isRpcAvailable,
    isHidden: overrides.isHidden ?? defaults.isHidden,
    now: overrides.now ?? defaults.now,
    readStoreState: overrides.readStoreState ?? defaults.readStoreState,
    readMemoryFallback: overrides.readMemoryFallback ?? defaults.readMemoryFallback,
  };

  const cache = new Map<string, TelemetryCacheEntry>();
  const listeners = new Set<TelemetryStoreListener>();
  let rpcUnsupportedUntilMs = 0;
  let epoch = 0;

  const touchCacheEntry = (cid: string, entry: TelemetryCacheEntry) => {
    cache.delete(cid);
    cache.set(cid, entry);
    if (cache.size > MAX_CLIENT_CACHE) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  };

  const notifyListeners = (cid: string, entry: TelemetryCacheEntry) => {
    for (const listener of Array.from(listeners)) {
      try {
        listener(cid, entry);
      } catch {
        // Isolate subscriber errors.
      }
    }
  };

  const resolveLiveMeta = (cid: string, hint?: TelemetryLiveHint): ResolvedLiveMeta => {
    const hintBg =
      hint?.isBackground !== undefined
        ? hint.isBackground
        : hint?.kind !== undefined
          ? hint.kind === 'background'
          : undefined;
    const hintSteps =
      typeof hint?.stepCount === 'number' && Number.isFinite(hint.stepCount) && hint.stepCount > 0
        ? Math.floor(hint.stepCount)
        : 0;
    const hintMod =
      typeof hint?.lastModifiedMs === 'number' && Number.isFinite(hint.lastModifiedMs)
        ? hint.lastModifiedMs
        : null;
    if (
      hint?.isRunning !== undefined &&
      hintBg !== undefined &&
      hint?.stepCount !== undefined &&
      hint?.lastModifiedMs !== undefined
    ) {
      return {
        isRunning: hint.isRunning,
        isBackground: hintBg,
        stepCount: hintSteps,
        lastModifiedMs: hintMod,
      };
    }
    const storeLive = extractLiveConversationStatus(deps.readStoreState(), cid);
    return {
      isRunning: hint?.isRunning ?? storeLive.isRunning,
      isBackground: hintBg ?? storeLive.kind === 'background',
      stepCount: Math.max(storeLive.stepCount, hintSteps),
      lastModifiedMs: hintMod ?? storeLive.lastModifiedMs,
    };
  };

  const getEntry = (cascadeId: string): TelemetryCacheEntry | undefined => {
    const cid = normalizeCascadeId(cascadeId);
    return cid ? cache.get(cid) : undefined;
  };

  const getSnapshot = (cascadeId: string): ConversationTelemetrySnapshot | null => {
    return getEntry(cascadeId)?.snapshot ?? null;
  };

  const request = (cascadeId: string, hint?: TelemetryLiveHint): void => {
    const cid = normalizeCascadeId(cascadeId);
    if (!cid || deps.isHidden()) return;

    const live = resolveLiveMeta(cid, hint);
    const nowMs = deps.now();
    const existing = cache.get(cid);
    const canCallRpc = deps.isRpcAvailable() && nowMs >= rpcUnsupportedUntilMs;
    const metaChanged = Boolean(
      existing &&
        (existing.stepCount !== live.stepCount || existing.lastModifiedMs !== live.lastModifiedMs)
    );
    const rpcJustRecovered = Boolean(existing && !existing.viaRpc && canCallRpc);
    const baseTtlMs =
      live.isRunning || live.isBackground ? RUNNING_CACHE_TTL_MS : IDLE_CACHE_TTL_MS;
    const ttlMs = existing && !existing.lastFetchOk ? FAILED_CACHE_TTL_MS : baseTtlMs;
    const minMetaRefetchGapMs = 1_500;

    if (existing) {
      if (existing.inFlight) return;
      const elapsedMs = nowMs - existing.fetchedAtMs;
      if (!hint?.force && !rpcJustRecovered) {
        if (!metaChanged && elapsedMs < ttlMs) {
          return;
        }
        if (metaChanged && (live.isRunning || live.isBackground) && elapsedMs < minMetaRefetchGapMs) {
          return;
        }
      }
    }

    if (!canCallRpc) {
      const memSnap = deps.readMemoryFallback(cid);
      const nextEntry: TelemetryCacheEntry = {
        snapshot: memSnap ?? existing?.snapshot ?? null,
        fetchedAtMs: nowMs,
        stepCount: live.stepCount,
        lastModifiedMs: live.lastModifiedMs,
        lastFetchOk: Boolean(memSnap && memSnap.requestCount > 0),
        viaRpc: false,
        consecutiveMisses:
          memSnap && memSnap.requestCount > 0 ? 0 : (existing?.consecutiveMisses ?? 0) + 1,
        inFlight: null,
      };
      touchCacheEntry(cid, nextEntry);
      if (memSnap) notifyListeners(cid, nextEntry);
      return;
    }

    const entry: TelemetryCacheEntry = existing ?? {
      snapshot: deps.readMemoryFallback(cid),
      fetchedAtMs: 0,
      stepCount: live.stepCount,
      lastModifiedMs: live.lastModifiedMs,
      lastFetchOk: false,
      viaRpc: false,
      consecutiveMisses: 0,
      inFlight: null,
    };

    const reqEpoch = epoch;
    const reqStepCount = live.stepCount;
    const reqLastModifiedMs = live.lastModifiedMs;

    const reqPromise = deps
      .fetchTelemetry(cid, TELEMETRY_RPC_TIMEOUT_MS)
      .then((res): { snap: ConversationTelemetrySnapshot | null; ok: boolean } => {
        if (reqEpoch !== epoch) return { snap: null, ok: false };
        if (res.ok && res.snapshot) {
          if (res.snapshot.requestCount > 0) {
            return { snap: res.snapshot, ok: true };
          }
          const memSnap = deps.readMemoryFallback(cid);
          if (memSnap && memSnap.requestCount > 0) {
            return { snap: memSnap, ok: false };
          }
          // SQLite DB exists with 0 gen_metadata rows; keep retrying briefly if conversation has activity.
          const expectsData = live.isRunning || live.isBackground || live.stepCount > 0;
          return { snap: res.snapshot, ok: !expectsData };
        }
        return { snap: deps.readMemoryFallback(cid), ok: false };
      })
      .catch((err): { snap: ConversationTelemetrySnapshot | null; ok: boolean } => {
        if (reqEpoch !== epoch) return { snap: null, ok: false };
        const msg = err instanceof Error ? err.message : String(err);
        if (classifyTelemetryRpcError(msg) === 'unsupported') {
          rpcUnsupportedUntilMs = deps.now() + RPC_UNSUPPORTED_COOLDOWN_MS;
        }
        return { snap: deps.readMemoryFallback(cid), ok: false };
      })
      .then(({ snap, ok }) => {
        if (reqEpoch !== epoch) return null;
        entry.inFlight = null;
        entry.fetchedAtMs = deps.now();
        entry.stepCount = reqStepCount;
        entry.lastModifiedMs = reqLastModifiedMs;
        entry.viaRpc = true;
        const hasMetrics = Boolean(snap && snap.requestCount > 0);
        entry.lastFetchOk = ok && hasMetrics;
        entry.consecutiveMisses = hasMetrics ? 0 : metaChanged ? 1 : entry.consecutiveMisses + 1;
        if (snap && (snap.requestCount > 0 || !entry.snapshot || entry.snapshot.requestCount === 0)) {
          entry.snapshot = snap;
        } else if (entry.snapshot === null) {
          entry.snapshot = null;
        }
        touchCacheEntry(cid, entry);
        notifyListeners(cid, entry);
        return entry.snapshot;
      });

    entry.inFlight = reqPromise;
    touchCacheEntry(cid, entry);
  };

  const needsRetry = (cascadeId: string, hint?: TelemetryLiveHint): boolean => {
    const cid = normalizeCascadeId(cascadeId);
    if (!cid || !deps.isRpcAvailable() || deps.now() < rpcUnsupportedUntilMs) return false;
    const live = resolveLiveMeta(cid, hint);
    if (live.isRunning || live.isBackground) return true;
    if (live.stepCount <= 0) return false;
    const entry = cache.get(cid);
    if (!entry) return true;
    if (entry.snapshot && entry.snapshot.requestCount > 0 && entry.snapshot.source === 'sqlite') {
      return false;
    }
    return !entry.lastFetchOk && entry.consecutiveMisses < MAX_EMPTY_RETRIES;
  };

  const subscribe = (listener: TelemetryStoreListener): (() => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const reset = (): void => {
    epoch += 1;
    rpcUnsupportedUntilMs = 0;
    cache.clear();
    listeners.clear();
    defaults.resetRefs();
    onReset?.();
  };

  return {
    getEntry,
    getSnapshot,
    request,
    needsRetry,
    subscribe,
    reset,
  };
}

export const sharedTelemetryStore = createTelemetryStore();

export function resetSharedTelemetryStore(): void {
  sharedTelemetryStore.reset();
}
