import fs from 'node:fs';
import type { BootPayload } from '../../runtime/index.ts';
import type { PerfReliefOptions, ThemeConfig } from '../../shared/core/config.ts';
import {
  parseRpcRequest,
  RPC_LIVE_CONFIG_EVENT_CALLBACK,
  RPC_MAX_CHUNK_COUNT,
  RPC_MAX_REASSEMBLED_CHARS,
  RPC_MAX_RESPONSE_CHUNK_CHARS,
  RPC_MAX_RESPONSE_CHUNK_COUNT,
  RPC_PERF_EVENT_CALLBACK,
  RPC_RECV_CALLBACK,
  RPC_SEND_BINDING,
  RPC_UPDATE_EVENT_CALLBACK,
  RPC_UPDATE_PROGRESS_EVENT_CALLBACK,
  RPC_WALLPAPER_EVENT_CALLBACK,
  type LiveConfigSnapshot,
  type RpcChunkEnvelope,
  type RpcDispatchMeta,
  type RpcHandlerMap,
  type RpcRequestEnvelope,
  type RpcResponseEnvelope,
  type UpdateProgressSnapshot,
  type UpdateStatusSnapshot,
} from '../../shared/core/rpc.ts';
import {
  buildRuntimeSourceUrl,
  type PerfClosableWebviewsSummary,
  type PerfGcRequest,
  type PerfGcResult,
  type PerfReloadUiRequest,
  type PerfReloadUiResult,
} from '../../shared/features/perf.ts';
import {
  listAllCdpTargets,
  purgeClosableWebviewsOnCdp,
  summarizeClosableWebviews,
  sweepLiveTargetMemory,
} from '../features/cdp-purge.ts';
import {
  assembleRuntimeScript,
  getActiveRuntimeSlices,
  isRuntimeSliceName,
  ON_DEMAND_RUNTIME_SLICE_NAMES,
  parseRuntimeBundle,
  type ParsedRuntimeBundle,
  type RuntimeSliceName,
} from '../../shared/core/slices.ts';
import type { WallpaperMeta, WallpaperStateSnapshot } from '../../shared/features/wallpaper.ts';
import { parsePortFileContent, type ResolvedPaths } from './paths.ts';
import type { CdpTargetPerfSample } from '../features/perf.ts';

export interface CdpTarget {
  id: string;
  type: string;
  title?: string;
  url?: string;
  webSocketDebuggerUrl?: string;
}

export interface CdpBridgeOptions {
  getPayload: () => { boot: BootPayload; runtimeJs: string };
  getPaths: () => ResolvedPaths;
  getConfig: () => ThemeConfig;
  log?: (message: string) => void;
  onAttached?: () => void;
  onScanComplete?: (status: {
    portReachable: boolean;
    targetCount: number;
    forceRelaunchProbe: boolean;
  }) => void;
  rpcHandlers?: RpcHandlerMap;
}

function extractRawRequestId(raw: string): number | null {
  try {
    const parsed = JSON.parse(raw) as { id?: unknown };
    return typeof parsed?.id === 'number' && Number.isInteger(parsed.id) && parsed.id > 0
      ? parsed.id
      : null;
  } catch {
    return null;
  }
}

const CHUNK_PREFIX = '{"__agtChunk":true,';
const CHUNK_STALE_MS = 30_000;
const CHUNK_PRUNE_INTERVAL_MS = 5_000;
const CHUNK_MAX_BUCKETS = 8;
const CHUNK_MAX_TOTAL_CHARS = 30_000_000;

export interface RpcPayloadReassembler {
  push: (rawPayload: string, nowMs?: number) => { status: 'complete'; payload: string } | { status: 'pending' } | { status: 'invalid'; id: number | null; error: string };
  clear: () => void;
}

/**
 * Reassembles chunked Runtime.bindingCalled RPC payloads while bounding memory and rejecting malformed frames.
 */
export function createRpcPayloadReassembler(): RpcPayloadReassembler {
  const buckets = new Map<
    number,
    { total: number; parts: Array<string | undefined>; received: number; chars: number; updatedAt: number }
  >();
  const rejectedIds = new Map<number, number>();
  let totalChars = 0;
  let lastPruneAt = 0;

  const deleteBucket = (id: number) => {
    const existing = buckets.get(id);
    if (!existing) return;
    totalChars = Math.max(0, totalChars - existing.chars);
    buckets.delete(id);
  };

  const markRejected = (id: number, nowMs: number) => {
    deleteBucket(id);
    if (rejectedIds.size >= 64) {
      const oldest = rejectedIds.keys().next().value;
      if (oldest !== undefined) rejectedIds.delete(oldest);
    }
    rejectedIds.set(id, nowMs + CHUNK_STALE_MS);
  };

  const prune = (nowMs: number, force = false) => {
    if (!force && buckets.size === 0 && rejectedIds.size === 0) return;
    if (!force && nowMs - lastPruneAt < CHUNK_PRUNE_INTERVAL_MS) return;
    lastPruneAt = nowMs;
    for (const [id, bucket] of buckets) {
      if (nowMs - bucket.updatedAt > CHUNK_STALE_MS) {
        deleteBucket(id);
      }
    }
    for (const [id, expiresAt] of rejectedIds) {
      if (nowMs >= expiresAt) {
        rejectedIds.delete(id);
      }
    }
  };

  return {
    push(rawPayload: string, nowMs = Date.now()) {
      if (!rawPayload.startsWith(CHUNK_PREFIX)) {
        prune(nowMs, false);
        return { status: 'complete', payload: rawPayload };
      }
      prune(nowMs, true);
      let parsed: Partial<RpcChunkEnvelope> | null = null;
      try {
        parsed = JSON.parse(rawPayload) as Partial<RpcChunkEnvelope>;
      } catch {
        return { status: 'invalid', id: null, error: 'Malformed RPC chunk envelope' };
      }
      if (
        !parsed ||
        parsed.__agtChunk !== true ||
        typeof parsed.id !== 'number' ||
        !Number.isInteger(parsed.id) ||
        parsed.id <= 0 ||
        typeof parsed.total !== 'number' ||
        !Number.isInteger(parsed.total) ||
        parsed.total < 1 ||
        parsed.total > RPC_MAX_CHUNK_COUNT ||
        typeof parsed.seq !== 'number' ||
        !Number.isInteger(parsed.seq) ||
        parsed.seq < 0 ||
        parsed.seq >= parsed.total ||
        typeof parsed.data !== 'string'
      ) {
        const id =
          parsed && typeof parsed.id === 'number' && Number.isInteger(parsed.id) && parsed.id > 0
            ? parsed.id
            : null;
        if (id !== null) markRejected(id, nowMs);
        return { status: 'invalid', id, error: 'Invalid RPC chunk metadata' };
      }

      const rejectedUntil = rejectedIds.get(parsed.id);
      if (rejectedUntil !== undefined && nowMs < rejectedUntil) {
        // Ignore trailing chunks belonging to an already-rejected oversized/invalid burst so no zombie bucket forms.
        return { status: 'pending' };
      }

      let bucket = buckets.get(parsed.id);
      if (!bucket) {
        if (buckets.size >= CHUNK_MAX_BUCKETS) {
          return { status: 'invalid', id: parsed.id, error: 'Too many concurrent chunked RPC payloads' };
        }
        bucket = {
          total: parsed.total,
          parts: new Array<string | undefined>(parsed.total),
          received: 0,
          chars: 0,
          updatedAt: nowMs,
        };
        buckets.set(parsed.id, bucket);
      } else if (bucket.total !== parsed.total) {
        markRejected(parsed.id, nowMs);
        return { status: 'invalid', id: parsed.id, error: 'Mismatched RPC chunk total' };
      }

      const prevPart = bucket.parts[parsed.seq];
      const deltaChars = parsed.data.length - (prevPart?.length ?? 0);
      const nextChars = bucket.chars + deltaChars;
      if (nextChars > RPC_MAX_REASSEMBLED_CHARS || totalChars + deltaChars > CHUNK_MAX_TOTAL_CHARS) {
        markRejected(parsed.id, nowMs);
        return { status: 'invalid', id: parsed.id, error: 'RPC payload exceeds size limit' };
      }

      if (prevPart === undefined) {
        bucket.received += 1;
      }
      bucket.parts[parsed.seq] = parsed.data;
      bucket.chars = nextChars;
      totalChars += deltaChars;
      bucket.updatedAt = nowMs;

      if (bucket.received === bucket.total) {
        deleteBucket(parsed.id);
        return { status: 'complete', payload: bucket.parts.join('') };
      }
      return { status: 'pending' };
    },
    clear() {
      buckets.clear();
      rejectedIds.clear();
      totalChars = 0;
    },
  };
}

/**
 * Validates and dispatches a raw JSON RPC string from Runtime.bindingCalled to a typed handler map.
 */
export async function dispatchRpcPayload(
  rawPayload: string,
  handlers: RpcHandlerMap,
  meta?: RpcDispatchMeta
): Promise<RpcResponseEnvelope | null> {
  const req: RpcRequestEnvelope | null = parseRpcRequest(rawPayload);
  if (!req) {
    const rawId = extractRawRequestId(rawPayload);
    return rawId !== null
      ? { id: rawId, ok: false, error: 'Invalid or unsupported RPC request' }
      : null;
  }

  try {
    const handler = handlers[req.method] as (
      params: unknown,
      dispatchMeta?: RpcDispatchMeta
    ) => Promise<unknown> | unknown;
    const data = await handler(req.params, meta);
    return { id: req.id, ok: true, data };
  } catch (err) {
    return {
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface CdpOneShotResult {
  port: number | null;
  reachable: boolean;
  targetCount: number;
  affectedCount: number;
}

export interface CdpBridge {
  start: () => void;
  triggerScan: (options?: { forceRelaunchProbe?: boolean }) => void;
  reloadAll: () => Promise<void>;
  refreshNewDocumentScripts: () => Promise<void>;
  syncSlices: (nextConfig: ThemeConfig, wallpaperMedia?: WallpaperMeta | null) => Promise<void>;
  loadSliceTarget: (
    targetId: string | undefined,
    name: RuntimeSliceName
  ) => Promise<{ ok: boolean; loaded: boolean; error?: string }>;
  broadcastUpdateStatus: (status: UpdateStatusSnapshot | null) => Promise<void>;
  broadcastUpdateProgress: (progress: UpdateProgressSnapshot | null) => Promise<void>;
  broadcastWallpaperState: (snapshot: WallpaperStateSnapshot) => Promise<void>;
  broadcastPerfRelief: (options: PerfReliefOptions) => Promise<void>;
  broadcastLiveConfig: (snapshot: LiveConfigSnapshot) => Promise<void>;
  samplePerfTarget: (targetId?: string) => Promise<CdpTargetPerfSample | null>;
  disablePerfTarget: (targetId?: string) => Promise<void>;
  runPerfGcTarget: (targetId?: string, req?: PerfGcRequest) => Promise<PerfGcResult>;
  reloadUiTarget: (targetId?: string, req?: PerfReloadUiRequest) => Promise<PerfReloadUiResult>;
  suspend: () => Promise<void>;
  resume: () => void;
  stop: (options?: { preserveDom?: boolean }) => Promise<void>;
  attachedCount: () => number;
}

type CdpSendFn = (
  method: string,
  params?: Record<string, unknown>,
  timeoutMs?: number
) => Promise<unknown>;

export interface TargetRpcProbeResult {
  hasSend: boolean;
  rpcAvailable: boolean | null;
}

/**
 * Probes whether the page still holds the live RPC send binding and daemon boot flag.
 */
export async function probeTargetRpcState(
  send: CdpSendFn,
  bindingName = RPC_SEND_BINDING
): Promise<TargetRpcProbeResult | null> {
  try {
    const res = (await send(
      'Runtime.evaluate',
      {
        expression: `(() => ({ hasSend: typeof globalThis[${JSON.stringify(bindingName)}] === 'function', rpcAvailable: typeof globalThis.__AGT_BOOT__?.rpcAvailable === 'boolean' ? globalThis.__AGT_BOOT__.rpcAvailable : null }))()`,
        returnByValue: true,
      },
      3000
    )) as { result?: { result?: { value?: unknown } } } | null;
    const val = res?.result?.result?.value;
    if (!val || typeof val !== 'object') return null;
    const rec = val as { hasSend?: unknown; rpcAvailable?: unknown };
    return {
      hasSend: rec.hasSend === true,
      rpcAvailable: typeof rec.rpcAvailable === 'boolean' ? rec.rpcAvailable : null,
    };
  } catch {
    return null;
  }
}

/**
 * Ensures CDP Runtime.addBinding is active on the target. When the global property was deleted
 * in-page (e.g. by a one-shot inject or cleanup), Chromium requires removeBinding before addBinding
 * to re-expose the function on globalThis.
 */
export async function ensureTargetRpcBinding(
  send: CdpSendFn,
  options?: { bindingName?: string; rebindIfMissing?: boolean; forceRebind?: boolean }
): Promise<{ ok: boolean; rebound: boolean; error?: string }> {
  const bindingName = options?.bindingName ?? RPC_SEND_BINDING;
  const forceRebind = options?.forceRebind === true;
  const rebindIfMissing = options?.rebindIfMissing === true;

  try {
    if (rebindIfMissing && !forceRebind) {
      const probe = await probeTargetRpcState(send, bindingName);
      if (probe?.hasSend) {
        return { ok: true, rebound: false };
      }
    }

    await send('Runtime.enable').catch(() => {});
    if (forceRebind || rebindIfMissing) {
      await send('Runtime.removeBinding', { name: bindingName }).catch(() => {});
    }
    await send('Runtime.addBinding', { name: bindingName });

    if (forceRebind || rebindIfMissing) {
      const verify = await probeTargetRpcState(send, bindingName);
      if (verify && !verify.hasSend) {
        return { ok: false, rebound: true, error: `Binding ${bindingName} remained missing after rebind` };
      }
    }
    return { ok: true, rebound: true };
  } catch (err) {
    return {
      ok: false,
      rebound: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

interface PrecomputedInjectScript {
  quotedSource: string;
  activeSlices: readonly RuntimeSliceName[];
  evalQuotedSource?: string;
  evalSlices?: readonly RuntimeSliceName[];
}

interface AttachedTarget {
  id: string;
  url: string;
  ws: WebSocket;
  evalScriptId: string | null;
  ready: boolean;
  healing: boolean;
  perfEnabled: boolean;
  lastRpcProbeAtMs: number;
  loadedSlices: Set<RuntimeSliceName>;
  newDocSlices: Set<RuntimeSliceName>;
  navEpoch: number;
  shellEpoch: number;
  mainFrameId: string | null;
  mainDefaultContextId: number | null;
  hasTrackedContexts: boolean;
  pending: Map<number, { resolve: (res: unknown) => void; reject: (err: Error) => void }>;
  nextId: number;
  send: CdpSendFn;
  sendRawFrame: (
    buildFrame: (id: number) => string,
    methodLabel: string,
    timeoutMs?: number
  ) => Promise<unknown>;
  sendEvalExpression: (
    expression: string,
    opts?: {
      quotedExpression?: string;
      timeoutMs?: number;
      contextId?: number;
      returnByValue?: boolean;
    }
  ) => Promise<unknown>;
  updateNewDocumentScript: (
    precomputed?: PrecomputedInjectScript
  ) => Promise<PrecomputedInjectScript>;
  inject: (precomputed?: PrecomputedInjectScript) => Promise<void>;
  healRpcIfNeeded: (forceProbe?: boolean) => Promise<void>;
  cleanupAndClose: (options?: { preserveDom?: boolean }) => Promise<void>;
}

let cachedArgvPort: { file: string; sig: string; port: number | null } | null = null;

function parseArgvDebugPort(argvFile: string): number | null {
  try {
    const st = fs.statSync(argvFile, { throwIfNoEntry: false });
    if (!st || !st.isFile()) {
      if (cachedArgvPort?.file === argvFile) cachedArgvPort = null;
      return null;
    }
    const sig = `${Math.trunc(st.mtimeMs)}:${st.size}`;
    if (cachedArgvPort && cachedArgvPort.file === argvFile && cachedArgvPort.sig === sig) {
      return cachedArgvPort.port;
    }
    const raw = fs.readFileSync(argvFile, 'utf8');
    // Match "remote-debugging-port": 9222 ignoring line comments in Electron's JSONC argv.json
    const stripped = raw.replace(/^\s*\/\/.*$/gm, '');
    const match = stripped.match(/"remote-debugging-port"\s*:\s*(\d+)/);
    const port = match ? Number(match[1]) : null;
    const valid =
      port !== null && Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
    cachedArgvPort = { file: argvFile, sig, port: valid };
    return valid;
  } catch {
    return null;
  }
}

export function resolveActivePortFile(
  paths: ResolvedPaths
): { file: string; port: number } | null {
  const candidates =
    paths.portFileCandidates && paths.portFileCandidates.length > 0
      ? paths.portFileCandidates
      : [paths.portFile];

  if (candidates.length === 1) {
    const file = candidates[0];
    try {
      if (fs.existsSync(file)) {
        const port = parsePortFileContent(fs.readFileSync(file, 'utf8'));
        if (port !== null) return { file, port };
      }
    } catch {
      // Ignore unreadable DevToolsActivePort and fall back to argv/config.
    }
    return null;
  }

  const existing: Array<{ file: string; mtimeMs: number }> = [];
  for (const file of candidates) {
    try {
      const st = fs.statSync(file, { throwIfNoEntry: false });
      if (st && st.isFile() && st.size > 0) {
        existing.push({ file, mtimeMs: st.mtimeMs });
      }
    } catch {
      // Ignore unreadable candidate path.
    }
  }
  existing.sort((a, b) => b.mtimeMs - a.mtimeMs);

  for (const item of existing) {
    try {
      const port = parsePortFileContent(fs.readFileSync(item.file, 'utf8'));
      if (port !== null) return { file: item.file, port };
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

export function discoverCdpPort(paths: ResolvedPaths, config: ThemeConfig): number | null {
  const active = resolveActivePortFile(paths);
  if (active !== null) return active.port;

  const argvPort = parseArgvDebugPort(paths.argvFile);
  if (argvPort !== null) return argvPort;

  const fallback = config.cdp.fallbackPort;
  return Number.isInteger(fallback) && fallback > 0 && fallback <= 65535 ? fallback : null;
}

const LOCAL_HOST_URL_RE = /^(?:https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)|(?:vscode-file|file):\/\/)/i;
const ANTIGRAVITY_TITLE_RE = /(?:^|\s[-–—]\s)Antigravity$/i;

/**
 * Returns true only for Antigravity host renderer pages (excludes built-in browser tabs and splash pages).
 */
export function isEligibleAntigravityTarget(t: CdpTarget): boolean {
  if (!t || t.type !== 'page' || !t.webSocketDebuggerUrl) return false;
  const url = String(t.url || '').trim();
  const title = String(t.title || '').trim();
  if (!url || url === 'about:blank') return false;
  if (/^(?:devtools|data|chrome|chrome-extension|edge):/i.test(url)) return false;
  if (title.includes('Launchpad')) return false;
  if (url.startsWith('vscode-file://')) return true;
  return LOCAL_HOST_URL_RE.test(url) && ANTIGRAVITY_TITLE_RE.test(title);
}

export async function listEligibleTargets(port: number): Promise<CdpTarget[]> {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
    signal: AbortSignal.timeout(2500),
  });
  if (!res.ok) {
    throw new Error(`CDP /json/list returned HTTP ${res.status}`);
  }
  const items = (await res.json()) as unknown;
  if (!Array.isArray(items)) return [];
  return (items as CdpTarget[]).filter(isEligibleAntigravityTarget);
}

const PARSED_RUNTIME_IDLE_MS = 15_000;
const JSON_QUOTE_CHUNK_CHARS = 65_536;

let cachedRawRuntimeJs = '';
let cachedParsedRuntime: ParsedRuntimeBundle | null = null;
let parsedRuntimeIdleTimer: ReturnType<typeof setTimeout> | null = null;

function clearParsedRuntimeCache(): void {
  if (parsedRuntimeIdleTimer) {
    clearTimeout(parsedRuntimeIdleTimer);
    parsedRuntimeIdleTimer = null;
  }
  cachedRawRuntimeJs = '';
  cachedParsedRuntime = null;
}

function touchParsedRuntimeIdleEviction(): void {
  if (parsedRuntimeIdleTimer) {
    clearTimeout(parsedRuntimeIdleTimer);
  }
  parsedRuntimeIdleTimer = setTimeout(() => {
    parsedRuntimeIdleTimer = null;
    cachedRawRuntimeJs = '';
    cachedParsedRuntime = null;
  }, PARSED_RUNTIME_IDLE_MS);
  parsedRuntimeIdleTimer.unref?.();
}

function getParsedRuntime(runtimeJs: string): ParsedRuntimeBundle {
  if (cachedParsedRuntime && cachedRawRuntimeJs === runtimeJs) {
    touchParsedRuntimeIdleEviction();
    return cachedParsedRuntime;
  }
  cachedRawRuntimeJs = runtimeJs;
  cachedParsedRuntime = parseRuntimeBundle(runtimeJs);
  touchParsedRuntimeIdleEviction();
  return cachedParsedRuntime;
}

/**
 * JSON-quotes a large string in 64 KB surrogate-safe chunks so V8 avoids exponential Large Object
 * Space doubling when serializing multi-megabyte UTF-16 CDP injection payloads.
 */
export function jsonQuoteStringChunked(raw: string, chunkSize = JSON_QUOTE_CHUNK_CHARS): string {
  if (raw.length <= chunkSize) return JSON.stringify(raw);
  const parts: string[] = ['"'];
  let i = 0;
  while (i < raw.length) {
    let end = Math.min(raw.length, i + chunkSize);
    if (end < raw.length && end > i + 1) {
      const lastCode = raw.charCodeAt(end - 1);
      if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
        end -= 1;
      }
    }
    const quoted = JSON.stringify(raw.slice(i, end));
    parts.push(quoted.slice(1, -1));
    i = end;
  }
  parts.push('"');
  return parts.join('');
}

function splitSurrogateSafeRanges(raw: string, maxChars: number): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let i = 0;
  while (i < raw.length) {
    let end = Math.min(raw.length, i + maxChars);
    if (end < raw.length && end > i + 1) {
      const lastCode = raw.charCodeAt(end - 1);
      if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
        end -= 1;
      }
    }
    ranges.push([i, end]);
    i = end;
  }
  return ranges;
}

const TOP_FRAME_GUARD_PREFIX =
  '(() => {\ntry { if (typeof window !== "undefined" && window.top != null && window.self !== window.top) return; } catch { return; }\n';
const TOP_FRAME_GUARD_SUFFIX = '\n})();';

export function buildEffectiveScript(
  payload: { boot: BootPayload; runtimeJs: string },
  targetUrl?: string,
  extraSlices?: readonly RuntimeSliceName[]
): string {
  const parsed = getParsedRuntime(payload.runtimeJs);
  const activeSlices = getActiveRuntimeSlices(payload.boot.config);
  // Offline one-shot injections (no live daemon RPC) eagerly include settings so it works without RPC.
  if (
    payload.boot.config.enabled &&
    payload.boot.rpcAvailable === false &&
    !activeSlices.includes('settings')
  ) {
    activeSlices.push('settings');
  }
  if (payload.boot.config.enabled && extraSlices) {
    for (const name of extraSlices) {
      if (!activeSlices.includes(name)) {
        activeSlices.push(name);
      }
    }
  }
  const runtimeCode = assembleRuntimeScript(parsed, activeSlices);
  const effectiveBoot = payload.boot.config.i18n.enabled
    ? payload.boot
    : { ...payload.boot, i18nOverrides: undefined };
  const bootJson = JSON.stringify(effectiveBoot);
  const sourceUrl = buildRuntimeSourceUrl(targetUrl);
  const suffix = sourceUrl ? `\n//# sourceURL=${sourceUrl}\n` : '';
  return `${TOP_FRAME_GUARD_PREFIX}globalThis.__AGT_BOOT__ = ${bootJson};\n${runtimeCode}${TOP_FRAME_GUARD_SUFFIX}${suffix}`;
}

function collectPreservedOnDemandSlices(
  loadedSlices: ReadonlySet<RuntimeSliceName>,
  config: ThemeConfig,
  activeSlices: readonly RuntimeSliceName[]
): RuntimeSliceName[] {
  if (!config.enabled) return [];
  const preserved: RuntimeSliceName[] = [];
  for (const name of ON_DEMAND_RUNTIME_SLICE_NAMES) {
    if (loadedSlices.has(name) && !activeSlices.includes(name)) {
      preserved.push(name);
    }
  }
  return preserved;
}

const RPC_HEALTH_PROBE_INTERVAL_MS = 15_000;

export function createCdpBridge(options: CdpBridgeOptions): CdpBridge {
  const log = options.log ?? (() => {});
  const attached = new Map<string, AttachedTarget>();
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let scanning = false;
  let pendingScanRequested = false;
  let pendingScanForceRelaunch = false;
  let activeScanPromise: Promise<void> | null = null;
  let stopped = false;
  let suspended = false;
  let lastWorkingPort: number | null = null;
  const isInactive = () => stopped || suspended;

  const attachTarget = (target: CdpTarget): Promise<void> => {
    const wsUrl = target.webSocketDebuggerUrl;
    if (!wsUrl) return Promise.resolve();

    return new Promise((resolveAttach) => {
      let settled = false;
      let connectTimer: ReturnType<typeof setTimeout> | null = null;
      const clearConnectTimer = () => {
        if (connectTimer !== null) {
          clearTimeout(connectTimer);
          connectTimer = null;
        }
      };
      const done = () => {
        clearConnectTimer();
        if (!settled) {
          settled = true;
          resolveAttach();
        }
      };

      const ws = new WebSocket(wsUrl);
      connectTimer = setTimeout(() => {
        connectTimer = null;
        if (!settled && ws.readyState === WebSocket.CONNECTING) {
          log(`CDP handshake timed out on target ${target.id}`);
          try {
            ws.close();
          } catch {}
          done();
        }
      }, 8_000);
      const pending = new Map<
        number,
        { resolve: (res: unknown) => void; reject: (err: Error) => void }
      >();
      let scriptUpdateChain: Promise<void> = Promise.resolve();

      const defaultContextsByFrame = new Map<string, number>();

      const entry: AttachedTarget = {
        id: target.id,
        url: String(target.url || ''),
        ws,
        evalScriptId: null,
        ready: false,
        healing: false,
        perfEnabled: false,
        lastRpcProbeAtMs: 0,
        loadedSlices: new Set<RuntimeSliceName>(),
        newDocSlices: new Set<RuntimeSliceName>(),
        navEpoch: 0,
        shellEpoch: 0,
        mainFrameId: null,
        mainDefaultContextId: null,
        hasTrackedContexts: false,
        pending,
        nextId: 1,
        send(method, params = {}, timeoutMs = 10000) {
          return entry.sendRawFrame(
            (id) => JSON.stringify({ id, method, params }),
            method,
            timeoutMs
          );
        },
        sendRawFrame(buildFrame, methodLabel, timeoutMs = 10000) {
          if (ws.readyState !== WebSocket.OPEN) {
            return Promise.reject(new Error(`WebSocket is not open for ${methodLabel}`));
          }
          const id = entry.nextId++;
          return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
              if (pending.delete(id)) {
                reject(new Error(`CDP timeout: ${methodLabel}`));
              }
            }, timeoutMs);
            pending.set(id, {
              resolve: (val) => {
                clearTimeout(timeout);
                resolve(val);
              },
              reject: (err) => {
                clearTimeout(timeout);
                reject(err);
              },
            });
            try {
              ws.send(buildFrame(id));
            } catch (err) {
              clearTimeout(timeout);
              pending.delete(id);
              reject(err instanceof Error ? err : new Error(String(err)));
            }
          });
        },
        sendEvalExpression(expression, evalOpts) {
          const timeoutMs = evalOpts?.timeoutMs ?? 10000;
          const contextId = evalOpts?.contextId;
          const returnByValue = evalOpts?.returnByValue === true;
          const quoted = evalOpts?.quotedExpression ?? jsonQuoteStringChunked(expression);
          const ctxSuffix =
            typeof contextId === 'number' && Number.isInteger(contextId)
              ? `,"contextId":${contextId}`
              : '';
          const rbvSuffix = returnByValue ? ',"returnByValue":true' : '';
          return entry.sendRawFrame(
            (id) =>
              `{"id":${id},"method":"Runtime.evaluate","params":{"expression":${quoted},"awaitPromise":false${ctxSuffix}${rbvSuffix}}}`,
            'Runtime.evaluate',
            timeoutMs
          );
        },
        updateNewDocumentScript(precomputed?: PrecomputedInjectScript) {
          const run = async (): Promise<PrecomputedInjectScript> => {
            let quotedSource: string;
            let activeSlices: readonly RuntimeSliceName[];
            if (precomputed) {
              quotedSource = precomputed.quotedSource;
              activeSlices = precomputed.activeSlices;
            } else {
              const payload = options.getPayload();
              if (!payload.runtimeJs) {
                return { quotedSource: '', activeSlices: [] };
              }
              activeSlices = getActiveRuntimeSlices(payload.boot.config);
              quotedSource = jsonQuoteStringChunked(buildEffectiveScript(payload, entry.url));
            }
            if (!quotedSource) {
              return { quotedSource: '', activeSlices };
            }
            if (entry.evalScriptId) {
              const prevId = entry.evalScriptId;
              entry.evalScriptId = null;
              entry.newDocSlices = new Set<RuntimeSliceName>();
              await entry
                .send('Page.removeScriptToEvaluateOnNewDocument', { identifier: prevId })
                .catch(() => {});
            }
            const addRes = (await entry
              .sendRawFrame(
                (id) =>
                  `{"id":${id},"method":"Page.addScriptToEvaluateOnNewDocument","params":{"source":${quotedSource}}}`,
                'Page.addScriptToEvaluateOnNewDocument'
              )
              .catch(() => null)) as { result?: { identifier?: string } } | null;
            if (addRes?.result?.identifier) {
              entry.evalScriptId = addRes.result.identifier;
              entry.newDocSlices = new Set(activeSlices);
            }
            return { quotedSource, activeSlices };
          };
          const queued = scriptUpdateChain.then(run, run);
          scriptUpdateChain = queued.then(
            () => undefined,
            () => undefined
          );
          return queued;
        },
        async inject(precomputed?: PrecomputedInjectScript) {
          if (options.rpcHandlers) {
            const bindRes = await ensureTargetRpcBinding(entry.send, { rebindIfMissing: true });
            if (!bindRes.ok) {
              log(`RPC binding check failed on ${target.id}: ${bindRes.error || 'unknown error'}`);
            } else if (bindRes.rebound) {
              log(`Restored missing RPC binding on target ${target.id} before reload`);
            }
          }
          const { quotedSource, activeSlices } = await entry.updateNewDocumentScript(precomputed);
          if (!quotedSource) return;
          const evalQuoted = precomputed?.evalQuotedSource ?? quotedSource;
          const evalSlices = precomputed?.evalSlices ?? activeSlices;
          await evaluateShellScript(evalQuoted, evalSlices);
          entry.lastRpcProbeAtMs = Date.now();
        },
        async healRpcIfNeeded(forceProbe = false) {
          if (
            !options.rpcHandlers ||
            !options.getConfig().enabled ||
            entry.healing ||
            ws.readyState !== WebSocket.OPEN
          ) {
            return;
          }
          const nowMs = Date.now();
          if (
            !forceProbe &&
            entry.lastRpcProbeAtMs > 0 &&
            nowMs - entry.lastRpcProbeAtMs < RPC_HEALTH_PROBE_INTERVAL_MS
          ) {
            return;
          }
          entry.lastRpcProbeAtMs = nowMs;
          const probe = await probeTargetRpcState(entry.send);
          if (!probe || (probe.hasSend && probe.rpcAvailable === true)) return;

          entry.healing = true;
          try {
            log(
              `RPC bridge interrupted on target ${target.id} (hasSend=${probe.hasSend}, rpcAvailable=${String(probe.rpcAvailable)}); healing...`
            );
            if (!probe.hasSend) {
              const rebind = await ensureTargetRpcBinding(entry.send, { forceRebind: true });
              if (!rebind.ok) {
                log(`Failed to restore RPC binding on ${target.id}: ${rebind.error || 'unknown error'}`);
                return;
              }
            }
            const payload = options.getPayload();
            if (!payload.runtimeJs) return;
            const activeSlices = getActiveRuntimeSlices(payload.boot.config);
            const preservedOnDemand = collectPreservedOnDemandSlices(
              entry.loadedSlices,
              payload.boot.config,
              activeSlices
            );
            const newDocQuoted = jsonQuoteStringChunked(buildEffectiveScript(payload, entry.url));
            const evalSlices =
              preservedOnDemand.length > 0 ? [...activeSlices, ...preservedOnDemand] : activeSlices;
            const evalQuoted =
              preservedOnDemand.length > 0
                ? jsonQuoteStringChunked(buildEffectiveScript(payload, entry.url, preservedOnDemand))
                : newDocQuoted;
            await entry.updateNewDocumentScript({ quotedSource: newDocQuoted, activeSlices });
            await evaluateShellScript(evalQuoted, evalSlices);
            entry.lastRpcProbeAtMs = Date.now();
            log(`Restored live RPC bridge on target ${target.id}`);
          } catch (err) {
            log(`Failed to heal RPC bridge on ${target.id}: ${err instanceof Error ? err.message : String(err)}`);
          } finally {
            entry.healing = false;
          }
        },
        async cleanupAndClose(closeOpts?: { preserveDom?: boolean }) {
          if (entry.perfEnabled) {
            entry.perfEnabled = false;
            await entry.send('Performance.disable', {}, 2500).catch(() => {});
          }
          if (entry.evalScriptId) {
            await entry
              .send('Page.removeScriptToEvaluateOnNewDocument', { identifier: entry.evalScriptId })
              .catch(() => {});
            entry.evalScriptId = null;
            entry.newDocSlices.clear();
          }
          if (options.rpcHandlers) {
            await entry
              .send('Runtime.removeBinding', { name: RPC_SEND_BINDING })
              .catch(() => {});
          }
          if (!closeOpts?.preserveDom) {
            const cleanupExpr = options.rpcHandlers
              ? `try { globalThis.__AGT_CLEANUP__?.(); } catch {} try { delete globalThis.${RPC_SEND_BINDING}; } catch {}`
              : 'try { globalThis.__AGT_CLEANUP__?.(); } catch {}';
            await entry
              .send('Runtime.evaluate', {
                expression: cleanupExpr,
              })
              .catch(() => {});
          }
          try {
            ws.close();
          } catch {
            // Ignore close errors.
          }
        },
      };

      const evaluateShellScript = async (
        evalQuotedSource: string,
        evalSlices: readonly RuntimeSliceName[]
      ): Promise<void> => {
        const evalEpoch = entry.navEpoch;
        entry.shellEpoch += 1;
        const myShellEpoch = entry.shellEpoch;
        // Clear loadedSlices BEFORE evaluating the new shell so any synchronous Runtime.bindingCalled
        // emitted during bootShell (e.g. mountSettingsLoader requesting runtime.loadSlice) never
        // mistakes stale slices from the torn-down shell as still registered in the page.
        entry.loadedSlices = new Set<RuntimeSliceName>();
        const evalRes = (await entry.sendEvalExpression('', {
          quotedExpression: evalQuotedSource,
        })) as { result?: { exceptionDetails?: unknown } } | null;
        const hasException = Boolean(evalRes?.result?.exceptionDetails);
        if (!hasException && entry.navEpoch === evalEpoch && entry.shellEpoch === myShellEpoch) {
          for (const slice of evalSlices) {
            entry.loadedSlices.add(slice);
          }
        }
      };

      const reassembler = createRpcPayloadReassembler();

      const sendRpcEnvelope = async (
        envelope: RpcResponseEnvelope,
        contextId?: number
      ): Promise<void> => {
        if (ws.readyState !== WebSocket.OPEN) return;
        const serialized = JSON.stringify(envelope);
        if (serialized.length <= RPC_MAX_RESPONSE_CHUNK_CHARS) {
          const evalParams: Record<string, unknown> = {
            expression: `try { globalThis.${RPC_RECV_CALLBACK}?.(${serialized}); } catch {}`,
            awaitPromise: false,
          };
          if (typeof contextId === 'number' && Number.isInteger(contextId)) {
            evalParams.contextId = contextId;
          }
          await entry.send('Runtime.evaluate', evalParams, 15000).catch(() => {});
          return;
        }

        const ranges = splitSurrogateSafeRanges(serialized, RPC_MAX_RESPONSE_CHUNK_CHARS);
        const total = ranges.length;
        if (total > RPC_MAX_RESPONSE_CHUNK_COUNT) {
          const errEnv: RpcResponseEnvelope = {
            id: envelope.id,
            ok: false,
            error: 'RPC response exceeds maximum chunk count',
          };
          const evalParams: Record<string, unknown> = {
            expression: `try { globalThis.${RPC_RECV_CALLBACK}?.(${JSON.stringify(errEnv)}); } catch {}`,
            awaitPromise: false,
          };
          if (typeof contextId === 'number' && Number.isInteger(contextId)) {
            evalParams.contextId = contextId;
          }
          await entry.send('Runtime.evaluate', evalParams, 15000).catch(() => {});
          return;
        }
        for (let seq = 0; seq < total; seq += 1) {
          if (ws.readyState !== WebSocket.OPEN) return;
          const [start, end] = ranges[seq];
          const chunk: RpcChunkEnvelope = {
            __agtChunk: true,
            id: envelope.id,
            seq,
            total,
            data: serialized.slice(start, end),
          };
          const evalParams: Record<string, unknown> = {
            expression: `try { globalThis.${RPC_RECV_CALLBACK}?.(${JSON.stringify(chunk)}); } catch {}`,
            awaitPromise: false,
          };
          if (typeof contextId === 'number' && Number.isInteger(contextId)) {
            evalParams.contextId = contextId;
          }
          try {
            await entry.send('Runtime.evaluate', evalParams, 15000);
          } catch {
            return;
          }
        }
      };

      const isAllowedRpcContext = (contextId?: number): boolean => {
        return (
          typeof contextId === 'number' &&
          Number.isInteger(contextId) &&
          entry.mainDefaultContextId !== null &&
          contextId === entry.mainDefaultContextId
        );
      };

      const handleBindingCalled = async (payload: string, contextId?: number): Promise<void> => {
        if (!options.rpcHandlers) return;
        if (!isAllowedRpcContext(contextId)) {
          log(
            `Blocked RPC call from non-main execution context (${String(contextId)}) on target ${target.id}`
          );
          return;
        }
        const assembled = reassembler.push(payload);
        if (assembled.status === 'pending') return;
        if (assembled.status === 'invalid') {
          if (assembled.id !== null) {
            await sendRpcEnvelope({ id: assembled.id, ok: false, error: assembled.error }, contextId);
          }
          return;
        }
        const envelope = await dispatchRpcPayload(assembled.payload, options.rpcHandlers, {
          targetId: target.id,
        });
        if (!envelope) return;
        await sendRpcEnvelope(envelope, contextId);
      };

      ws.addEventListener('message', (event) => {
        try {
          const rawData = typeof event.data === 'string' ? event.data : String(event.data);
          // Skip JSON.parse for unsolicited high-volume CDP events (e.g. Runtime.consoleAPICalled).
          if (
            rawData.startsWith('{"method":"') &&
            !rawData.startsWith('{"method":"Runtime.bindingCalled"') &&
            !rawData.startsWith('{"method":"Runtime.executionContext') &&
            !rawData.startsWith('{"method":"Page.frameNavigated"')
          ) {
            return;
          }
          const msg = JSON.parse(rawData) as {
            id?: number;
            method?: string;
            params?: {
              name?: string;
              payload?: string;
              executionContextId?: number;
              context?: {
                id?: number;
                auxData?: { isDefault?: boolean; frameId?: string; type?: string };
              };
              frame?: { id?: string; parentId?: string };
            };
            error?: { message?: string };
          };
          if (typeof msg.id === 'number') {
            const waiter = pending.get(msg.id);
            if (waiter) {
              pending.delete(msg.id);
              if (msg.error) {
                waiter.reject(new Error(msg.error.message || 'CDP error'));
              } else {
                waiter.resolve(msg);
              }
            }
            return;
          }
          if (
            msg.method === 'Runtime.bindingCalled' &&
            msg.params?.name === RPC_SEND_BINDING &&
            typeof msg.params.payload === 'string'
          ) {
            void handleBindingCalled(msg.params.payload, msg.params.executionContextId);
          } else if (msg.method === 'Runtime.executionContextCreated') {
            entry.hasTrackedContexts = true;
            const ctx = msg.params?.context;
            const ctxId = ctx?.id;
            const aux = ctx?.auxData;
            if (
              typeof ctxId === 'number' &&
              Number.isInteger(ctxId) &&
              aux?.isDefault === true &&
              (!aux.type || aux.type === 'default')
            ) {
              if (typeof aux.frameId === 'string' && aux.frameId) {
                defaultContextsByFrame.set(aux.frameId, ctxId);
                if (entry.mainFrameId && aux.frameId === entry.mainFrameId) {
                  entry.mainDefaultContextId = ctxId;
                }
              }
            }
          } else if (msg.method === 'Runtime.executionContextDestroyed') {
            const deadId = msg.params?.executionContextId;
            if (typeof deadId === 'number') {
              if (entry.mainDefaultContextId === deadId) {
                entry.mainDefaultContextId = null;
              }
              for (const [fid, cid] of defaultContextsByFrame) {
                if (cid === deadId) defaultContextsByFrame.delete(fid);
              }
            }
          } else if (
            (msg.method === 'Page.frameNavigated' && !msg.params?.frame?.parentId) ||
            msg.method === 'Runtime.executionContextsCleared'
          ) {
            entry.navEpoch += 1;
            entry.shellEpoch += 1;
            entry.lastRpcProbeAtMs = 0;
            entry.loadedSlices = new Set(entry.newDocSlices);
            reassembler.clear();
            if (msg.method === 'Runtime.executionContextsCleared') {
              entry.mainDefaultContextId = null;
              defaultContextsByFrame.clear();
            } else if (msg.params?.frame?.id) {
              entry.mainFrameId = msg.params.frame.id;
              const resolved = defaultContextsByFrame.get(entry.mainFrameId);
              if (resolved !== undefined) {
                entry.mainDefaultContextId = resolved;
              }
            }
          }
        } catch {
          // Ignore malformed CDP frames.
        }
      });

      ws.addEventListener('open', () => {
        clearConnectTimer();
        if (isInactive()) {
          try {
            ws.close();
          } catch {}
          done();
          return;
        }
        attached.set(target.id, entry);

        void entry
          .send('Page.enable')
          .catch(() => {})
          .then(async () => {
            if (isInactive()) return;
            const treeRes = (await entry.send('Page.getFrameTree', {}, 3000).catch(() => null)) as {
              result?: { frameTree?: { frame?: { id?: string } } };
            } | null;
            const rootFrameId = treeRes?.result?.frameTree?.frame?.id;
            if (typeof rootFrameId === 'string' && rootFrameId) {
              entry.mainFrameId = rootFrameId;
              const matchedCtx = defaultContextsByFrame.get(rootFrameId);
              if (matchedCtx !== undefined) {
                entry.mainDefaultContextId = matchedCtx;
              } else {
                entry.mainDefaultContextId = null;
              }
            }
          })
          .then(async () => {
            if (isInactive() || !options.rpcHandlers) return;
            const res = await ensureTargetRpcBinding(entry.send, { forceRebind: true });
            if (!res.ok) {
              log(`Initial RPC binding failed on ${target.id}: ${res.error || 'unknown error'}`);
            }
          })
          .then(async () => {
            if (isInactive()) return;
            const { quotedSource, activeSlices } = await entry.updateNewDocumentScript();
            if (isInactive() || !quotedSource) return;
            await evaluateShellScript(quotedSource, activeSlices);
          })
          .then(async () => {
            if (isInactive()) {
              attached.delete(target.id);
              await entry.cleanupAndClose({ preserveDom: true });
              return;
            }
            entry.ready = true;
            entry.lastRpcProbeAtMs = Date.now();
            options.onAttached?.();
            log(`Injected into target ${target.id} (${target.title || target.url || 'page'})`);
          })
          .catch((err) => {
            if (!isInactive()) {
              log(`Injection failed on ${target.id}: ${err instanceof Error ? err.message : String(err)}`);
            }
            // Evict failed initial attachment so the next scan cleanly retries instead of staying zombie-attached.
            attached.delete(target.id);
            try {
              ws.close();
            } catch {}
          })
          .finally(done);
      });

      ws.addEventListener('close', (event) => {
        const wasAttached = attached.delete(target.id);
        reassembler.clear();
        for (const [, waiter] of pending) {
          waiter.reject(new Error('CDP socket closed'));
        }
        pending.clear();
        if (wasAttached && !isInactive()) {
          const code = typeof (event as { code?: unknown })?.code === 'number' ? (event as { code: number }).code : 0;
          log(`CDP target disconnected (${target.id}, code=${code}); will reattach on next scan`);
        }
        done();
      });

      ws.addEventListener('error', () => {
        if (!isInactive() && attached.has(target.id)) {
          log(`CDP socket error on target ${target.id}`);
        }
        done();
      });
    });
  };

  const scan = async (scanOpts?: {
    forceRelaunchProbe?: boolean;
    queueIfBusy?: boolean;
  }): Promise<void> => {
    if (isInactive()) return;
    if (scanning) {
      if (scanOpts?.queueIfBusy) {
        pendingScanRequested = true;
        if (scanOpts.forceRelaunchProbe) {
          pendingScanForceRelaunch = true;
        }
      }
      return;
    }
    scanning = true;
    const forceRelaunchProbe = scanOpts?.forceRelaunchProbe === true;
    const run = (async () => {
      let portReachable = false;
      let targetCount = 0;
      try {
        let targets: CdpTarget[] | null = null;
        if (attached.size > 0 && lastWorkingPort !== null) {
          targets = await listEligibleTargets(lastWorkingPort).catch(() => null);
        }
        if (isInactive()) return;
        if (!targets) {
          const port = discoverCdpPort(options.getPaths(), options.getConfig());
          if (port === null) {
            lastWorkingPort = null;
            return;
          }
          targets = await listEligibleTargets(port).catch(() => null);
          if (!targets) {
            lastWorkingPort = null;
            return;
          }
          lastWorkingPort = port;
        }
        if (isInactive()) return;

        portReachable = true;
        targetCount = targets.length;

        const liveIds = new Set(targets.map((t) => t.id));
        for (const [id, entry] of attached) {
          if (!liveIds.has(id)) {
            attached.delete(id);
            try {
              entry.ws.close();
            } catch {}
          }
        }

        for (const target of targets) {
          if (isInactive()) break;
          const existing = attached.get(target.id);
          if (!existing) {
            await attachTarget(target);
          } else {
            await existing.healRpcIfNeeded();
          }
        }
      } finally {
        scanning = false;
        activeScanPromise = null;
        if (!isInactive()) {
          options.onScanComplete?.({ portReachable, targetCount, forceRelaunchProbe });
          if (pendingScanRequested) {
            const nextForce = pendingScanForceRelaunch;
            pendingScanRequested = false;
            pendingScanForceRelaunch = false;
            void scan({ forceRelaunchProbe: nextForce });
          }
        }
      }
    })();
    activeScanPromise = run;
    await run;
  };

  const startPolling = () => {
    if (isInactive() || pollTimer) return;
    void scan();
    pollTimer = setInterval(() => {
      void scan();
    }, 3000);
  };

  return {
    start() {
      startPolling();
    },
    triggerScan(scanOpts) {
      if (isInactive()) return;
      void scan({ forceRelaunchProbe: scanOpts?.forceRelaunchProbe, queueIfBusy: true });
    },
    async reloadAll() {
      const openTargets = Array.from(attached.values()).filter(
        (entry) => entry.ready && entry.ws.readyState === WebSocket.OPEN
      );
      if (openTargets.length === 0) return;
      const payload = options.getPayload();
      if (!payload.runtimeJs) return;
      const activeSlices = getActiveRuntimeSlices(payload.boot.config);
      const quotedNewDocByUrl = new Map<string, string>();
      const quotedEvalByKey = new Map<string, string>();
      await Promise.all(
        openTargets.map((entry) => {
          let newDocQuoted = quotedNewDocByUrl.get(entry.url);
          if (newDocQuoted === undefined) {
            newDocQuoted = jsonQuoteStringChunked(buildEffectiveScript(payload, entry.url));
            quotedNewDocByUrl.set(entry.url, newDocQuoted);
          }
          // Include already-loaded on-demand slices (e.g. settings) directly in the reload
          // evaluation payload so an open Settings modal remounts synchronously without flicker,
          // while keeping Page.addScriptToEvaluateOnNewDocument free of on-demand slices.
          const preservedOnDemand = collectPreservedOnDemandSlices(
            entry.loadedSlices,
            payload.boot.config,
            activeSlices
          );
          const evalSlices =
            preservedOnDemand.length > 0 ? [...activeSlices, ...preservedOnDemand] : activeSlices;
          let evalQuoted = newDocQuoted;
          if (preservedOnDemand.length > 0) {
            const cacheKey = `${entry.url}\0${preservedOnDemand.join(',')}`;
            const cached = quotedEvalByKey.get(cacheKey);
            if (cached !== undefined) {
              evalQuoted = cached;
            } else {
              evalQuoted = jsonQuoteStringChunked(
                buildEffectiveScript(payload, entry.url, preservedOnDemand)
              );
              quotedEvalByKey.set(cacheKey, evalQuoted);
            }
          }
          return entry
            .inject({
              quotedSource: newDocQuoted,
              activeSlices,
              evalQuotedSource: evalQuoted,
              evalSlices,
            })
            .catch((err) => {
              log(`Reload failed on ${entry.id}: ${err instanceof Error ? err.message : String(err)}`);
            });
        })
      );
    },
    async syncSlices(nextConfig: ThemeConfig, wallpaperMedia?: WallpaperMeta | null) {
      const openTargets = Array.from(attached.values()).filter(
        (entry) => entry.ready && entry.ws.readyState === WebSocket.OPEN
      );
      if (openTargets.length === 0) return;
      const payload = options.getPayload();
      const parsed = getParsedRuntime(payload.runtimeJs);
      const desiredSlices = getActiveRuntimeSlices(nextConfig);
      const syncCall = `try { globalThis.__AGT_SHELL__?.syncSlices?.(${JSON.stringify(nextConfig)}, ${JSON.stringify(wallpaperMedia ?? null)}); } catch {}`;

      await Promise.all(
        openTargets.map(async (entry) => {
          const missingNames: RuntimeSliceName[] = [];
          const chunks: string[] = [];
          if (parsed.indexed) {
            for (const name of desiredSlices) {
              if (!entry.loadedSlices.has(name)) {
                const sliceCode = parsed.slices[name];
                if (sliceCode) {
                  missingNames.push(name);
                  chunks.push(sliceCode);
                }
              }
            }
          }
          chunks.push(syncCall);
          const sourceUrl = buildRuntimeSourceUrl(entry.url);
          const suffix =
            chunks.length > 1 && sourceUrl ? `\n//# sourceURL=${sourceUrl}\n` : '';
          const evalEpoch = entry.navEpoch;
          const evalShellEpoch = entry.shellEpoch;
          await entry
            .sendEvalExpression(`${chunks.join('\n')}${suffix}`)
            .then((res) => {
              const hasException = Boolean(
                (res as { result?: { exceptionDetails?: unknown } } | null)?.result
                  ?.exceptionDetails
              );
              if (
                !hasException &&
                entry.navEpoch === evalEpoch &&
                entry.shellEpoch === evalShellEpoch
              ) {
                for (const name of missingNames) {
                  entry.loadedSlices.add(name);
                }
              }
            })
            .catch(() => {});
        })
      );
    },
    async loadSliceTarget(targetId, name) {
      if (!isRuntimeSliceName(name)) {
        return { ok: false, loaded: false, error: `Unknown runtime slice: ${String(name)}` };
      }
      const entry =
        (targetId ? attached.get(targetId) : undefined) ??
        Array.from(attached.values()).find((e) => e.ws.readyState === WebSocket.OPEN);
      if (!entry || entry.ws.readyState !== WebSocket.OPEN) {
        return { ok: false, loaded: false, error: 'Target not attached' };
      }

      const sliceLiteral = JSON.stringify(name);
      const mountExpr = `(() => { try { const s = globalThis.__AGT_SHELL__; if (!s || !s.hasSlice?.(${sliceLiteral})) return 'missing'; if (s.isSliceMounted?.(${sliceLiteral})) return 'mounted'; return s.mountSlice?.(${sliceLiteral}) ? 'mounted' : 'mount-failed'; } catch { return 'missing'; } })()`;

      if (entry.loadedSlices.has(name)) {
        try {
          const res = (await entry.send('Runtime.evaluate', {
            expression: mountExpr,
            returnByValue: true,
            awaitPromise: false,
          })) as {
            result?: {
              exceptionDetails?: unknown;
              result?: { value?: unknown };
            };
          } | null;
          const hasException = Boolean(res?.result?.exceptionDetails);
          if (hasException) {
            return { ok: false, loaded: false, error: 'Slice mount failed' };
          }
          const status = res?.result?.result?.value;
          if (status === 'mount-failed') {
            return { ok: false, loaded: false, error: 'Slice mount failed' };
          }
          if (status !== 'missing') {
            return { ok: true, loaded: true };
          }
          // Page shell no longer has this slice factory registered; evict stale cache and resend.
          entry.loadedSlices.delete(name);
        } catch (err) {
          return {
            ok: false,
            loaded: false,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }

      const payload = options.getPayload();
      const parsed = getParsedRuntime(payload.runtimeJs);

      if (!parsed.indexed) {
        try {
          const res = (await entry.send('Runtime.evaluate', {
            expression: mountExpr,
            returnByValue: true,
            awaitPromise: false,
          })) as {
            result?: {
              exceptionDetails?: unknown;
              result?: { value?: unknown };
            };
          } | null;
          const hasException = Boolean(res?.result?.exceptionDetails);
          const status = res?.result?.result?.value;
          return hasException || status === 'missing' || status === 'mount-failed'
            ? { ok: false, loaded: false, error: 'Slice mount failed' }
            : { ok: true, loaded: true };
        } catch (err) {
          return {
            ok: false,
            loaded: false,
            error: err instanceof Error ? err.message : String(err),
          };
        }
      }

      const sliceCode = parsed.slices[name];
      if (!sliceCode) {
        return { ok: false, loaded: false, error: `Slice payload missing: ${name}` };
      }

      const sourceUrl = buildRuntimeSourceUrl(entry.url);
      const suffix = sourceUrl ? `\n//# sourceURL=${sourceUrl}\n` : '';
      const evalEpoch = entry.navEpoch;
      const evalShellEpoch = entry.shellEpoch;
      try {
        const res = (await entry.sendEvalExpression(
          `${sliceCode}\n;${mountExpr}${suffix}`,
          { returnByValue: true }
        )) as {
          result?: {
            exceptionDetails?: unknown;
            result?: { value?: unknown };
          };
        } | null;
        const hasException = Boolean(res?.result?.exceptionDetails);
        if (hasException) {
          return { ok: false, loaded: false, error: 'Slice evaluation failed' };
        }
        const status = res?.result?.result?.value;
        if (status === 'missing' || status === 'mount-failed') {
          return { ok: false, loaded: false, error: 'Slice mount failed' };
        }
        if (entry.navEpoch !== evalEpoch || entry.shellEpoch !== evalShellEpoch) {
          return { ok: false, loaded: false, error: 'Target navigated during slice load' };
        }
        entry.loadedSlices.add(name);
        return { ok: true, loaded: true };
      } catch (err) {
        return {
          ok: false,
          loaded: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },
    async refreshNewDocumentScripts() {
      const openTargets = Array.from(attached.values()).filter(
        (entry) => entry.ws.readyState === WebSocket.OPEN
      );
      if (openTargets.length === 0) return;
      const payload = options.getPayload();
      if (!payload.runtimeJs) return;
      const activeSlices = getActiveRuntimeSlices(payload.boot.config);
      const quotedByUrl = new Map<string, string>();
      await Promise.all(
        openTargets.map((entry) => {
          let quotedSource = quotedByUrl.get(entry.url);
          if (quotedSource === undefined) {
            quotedSource = jsonQuoteStringChunked(buildEffectiveScript(payload, entry.url));
            quotedByUrl.set(entry.url, quotedSource);
          }
          return entry.updateNewDocumentScript({ quotedSource, activeSlices }).catch(() => {});
        })
      );
    },
    async broadcastUpdateStatus(status) {
      const expr = `try { globalThis.${RPC_UPDATE_EVENT_CALLBACK}?.(${JSON.stringify(status)}); } catch {}`;
      await Promise.all(
        Array.from(attached.values()).map((entry) =>
          entry.ws.readyState === WebSocket.OPEN
            ? entry.send('Runtime.evaluate', { expression: expr, awaitPromise: false }).catch(() => {})
            : Promise.resolve()
        )
      );
    },
    async broadcastUpdateProgress(progress) {
      const expr = `try { globalThis.${RPC_UPDATE_PROGRESS_EVENT_CALLBACK}?.(${JSON.stringify(progress)}); } catch {}`;
      await Promise.all(
        Array.from(attached.values()).map((entry) =>
          entry.ws.readyState === WebSocket.OPEN
            ? entry.send('Runtime.evaluate', { expression: expr, awaitPromise: false }).catch(() => {})
            : Promise.resolve()
        )
      );
    },
    async broadcastWallpaperState(snapshot) {
      const expr = `try { globalThis.${RPC_WALLPAPER_EVENT_CALLBACK}?.(${JSON.stringify(snapshot)}); } catch {}`;
      await Promise.all(
        Array.from(attached.values()).map((entry) =>
          entry.ws.readyState === WebSocket.OPEN
            ? entry.send('Runtime.evaluate', { expression: expr, awaitPromise: false }).catch(() => {})
            : Promise.resolve()
        )
      );
    },
    async broadcastPerfRelief(perfOptions) {
      const expr = `try { globalThis.${RPC_PERF_EVENT_CALLBACK}?.(${JSON.stringify(perfOptions)}); } catch {}`;
      await Promise.all(
        Array.from(attached.values()).map((entry) =>
          entry.ws.readyState === WebSocket.OPEN
            ? entry.send('Runtime.evaluate', { expression: expr, awaitPromise: false }).catch(() => {})
            : Promise.resolve()
        )
      );
    },
    async broadcastLiveConfig(snapshot) {
      const expr = `try { globalThis.${RPC_LIVE_CONFIG_EVENT_CALLBACK}?.(${JSON.stringify(snapshot)}); } catch {}`;
      await Promise.all(
        Array.from(attached.values()).map((entry) =>
          entry.ws.readyState === WebSocket.OPEN
            ? entry.send('Runtime.evaluate', { expression: expr, awaitPromise: false }).catch(() => {})
            : Promise.resolve()
        )
      );
    },
    async samplePerfTarget(targetId?: string): Promise<CdpTargetPerfSample | null> {
      const pickTarget = (): AttachedTarget | null => {
        if (targetId) {
          const direct = attached.get(targetId);
          if (direct && direct.ws.readyState === WebSocket.OPEN) return direct;
        }
        for (const entry of attached.values()) {
          if (entry.ws.readyState === WebSocket.OPEN) return entry;
        }
        return null;
      };

      const entry = pickTarget();
      if (!entry) return null;

      if (!entry.perfEnabled) {
        const enabledOk = await entry
          .send('Performance.enable', { timeDomain: 'threadTicks' }, 3000)
          .then(() => true)
          .catch(() => false);
        if (enabledOk) entry.perfEnabled = true;
      }

      const [domRes, heapRes, metricsRes, allTargets] = await Promise.all([
        entry.send('Memory.getDOMCounters', {}, 3000).catch(() => null),
        entry.send('Runtime.getHeapUsage', {}, 3000).catch(() => null),
        entry.perfEnabled ? entry.send('Performance.getMetrics', {}, 3000).catch(() => null) : Promise.resolve(null),
        lastWorkingPort !== null ? listAllCdpTargets(lastWorkingPort).catch(() => []) : Promise.resolve([]),
      ]);

      const domRaw = (domRes as { result?: Record<string, unknown> } | null)?.result;
      const domCounters =
        domRaw && typeof domRaw.nodes === 'number'
          ? {
              documents: typeof domRaw.documents === 'number' ? domRaw.documents : 0,
              nodes: domRaw.nodes,
              jsEventListeners:
                typeof domRaw.jsEventListeners === 'number' ? domRaw.jsEventListeners : 0,
            }
          : null;

      const heapRaw = (heapRes as { result?: Record<string, unknown> } | null)?.result;
      const heapUsage =
        heapRaw && typeof heapRaw.usedSize === 'number'
          ? {
              usedBytes: heapRaw.usedSize,
              totalBytes: typeof heapRaw.totalSize === 'number' ? heapRaw.totalSize : heapRaw.usedSize,
              embedderBytes:
                typeof heapRaw.embedderHeapUsedSize === 'number' ? heapRaw.embedderHeapUsedSize : 0,
              backingBytes:
                typeof heapRaw.backingStorageSize === 'number' ? heapRaw.backingStorageSize : 0,
            }
          : null;

      const metricItems = (
        metricsRes as { result?: { metrics?: Array<{ name?: unknown; value?: unknown }> } } | null
      )?.result?.metrics;
      let metrics: Record<string, number> | null = null;
      if (Array.isArray(metricItems)) {
        metrics = {};
        for (const item of metricItems) {
          if (typeof item?.name === 'string' && typeof item.value === 'number' && Number.isFinite(item.value)) {
            metrics[item.name] = item.value;
          }
        }
      }

      const closableWebviews: PerfClosableWebviewsSummary | null =
        allTargets.length > 0 ? summarizeClosableWebviews(allTargets) : null;

      return {
        targetId: entry.id,
        domCounters,
        heapUsage,
        metrics,
        closableWebviews,
      };
    },
    async disablePerfTarget(targetId?: string): Promise<void> {
      const targetsToDisable: AttachedTarget[] = [];
      if (targetId) {
        const direct = attached.get(targetId);
        if (direct && direct.perfEnabled && direct.ws.readyState === WebSocket.OPEN) {
          targetsToDisable.push(direct);
        }
      } else {
        for (const entry of attached.values()) {
          if (entry.perfEnabled && entry.ws.readyState === WebSocket.OPEN) {
            targetsToDisable.push(entry);
          }
        }
      }
      await Promise.all(
        targetsToDisable.map((entry) => {
          entry.perfEnabled = false;
          return entry.send('Performance.disable', {}, 2500).catch(() => {});
        })
      );
    },
    async runPerfGcTarget(targetId?: string, req?: PerfGcRequest): Promise<PerfGcResult> {
      const mode = req?.mode === 'idle' ? 'idle' : 'manual';
      const includeLocalPreviews = Boolean(req?.includeLocalPreviews);

      const openTargets: AttachedTarget[] = [];
      if (targetId) {
        const direct = attached.get(targetId);
        if (direct && direct.ws.readyState === WebSocket.OPEN) {
          openTargets.push(direct);
        }
      }
      // In idle mode, only sweep the requesting idle window so another active window never stutters.
      if (mode !== 'idle' || openTargets.length === 0) {
        for (const entry of attached.values()) {
          if (entry.ws.readyState === WebSocket.OPEN && !openTargets.includes(entry)) {
            openTargets.push(entry);
          }
        }
      }

      let purgedWebviews = 0;
      let dedupedWebviews = 0;
      if (lastWorkingPort !== null) {
        const purgeRes = await purgeClosableWebviewsOnCdp(lastWorkingPort, {
          mode,
          includeLocalPreviews,
          protectedTargetIds: new Set(attached.keys()),
        }).catch(() => ({ purgedCount: 0, dedupedCount: 0, purgedTitles: [] as string[] }));
        purgedWebviews = purgeRes.purgedCount;
        dedupedWebviews = purgeRes.dedupedCount;
      }

      if (openTargets.length === 0) {
        return {
          ok: purgedWebviews > 0,
          beforeUsedBytes: null,
          afterUsedBytes: null,
          freedBytes: null,
          purgedWebviews,
          dedupedWebviews,
          sweptTargets: 0,
          nodesReclaimed: 0,
          ...(purgedWebviews > 0 ? {} : { error: 'No active renderer target' }),
        };
      }

      const sweepResults = await Promise.all(
        openTargets.map((entry) => sweepLiveTargetMemory(entry.send))
      );
      const anySweepOk = sweepResults.some((r) => r.ok);
      if (!anySweepOk && purgedWebviews === 0) {
        return {
          ok: false,
          beforeUsedBytes: sweepResults[0]?.beforeUsedBytes ?? null,
          afterUsedBytes: null,
          freedBytes: null,
          purgedWebviews: 0,
          dedupedWebviews: 0,
          sweptTargets: 0,
          nodesReclaimed: 0,
          error: 'Memory sweep failed on renderer targets',
        };
      }

      let beforeSum = 0;
      let afterSum = 0;
      let hasHeapCounts = false;
      let nodesReclaimed = 0;
      let sweptTargets = 0;
      for (const r of sweepResults) {
        if (r.ok) sweptTargets += 1;
        if (r.beforeUsedBytes !== null && r.afterUsedBytes !== null) {
          beforeSum += r.beforeUsedBytes;
          afterSum += r.afterUsedBytes;
          hasHeapCounts = true;
        }
        if (r.beforeNodes !== null && r.afterNodes !== null) {
          nodesReclaimed += Math.max(0, r.beforeNodes - r.afterNodes);
        }
      }

      return {
        ok: true,
        beforeUsedBytes: hasHeapCounts ? beforeSum : null,
        afterUsedBytes: hasHeapCounts ? afterSum : null,
        freedBytes: hasHeapCounts ? Math.max(0, beforeSum - afterSum) : null,
        purgedWebviews,
        dedupedWebviews,
        sweptTargets,
        nodesReclaimed,
      };
    },
    async reloadUiTarget(targetId?: string, req?: PerfReloadUiRequest): Promise<PerfReloadUiResult> {
      const includeLocalPreviews = req?.includeLocalPreviews !== false;
      let purgedWebviews = 0;
      if (lastWorkingPort !== null) {
        const purgeRes = await purgeClosableWebviewsOnCdp(lastWorkingPort, {
          mode: 'manual',
          includeLocalPreviews,
          protectedTargetIds: new Set(attached.keys()),
          budgetMs: 5_000,
        }).catch(() => ({ purgedCount: 0, dedupedCount: 0, purgedTitles: [] as string[] }));
        purgedWebviews = purgeRes.purgedCount;
      }

      const targetsToReload: AttachedTarget[] = [];
      if (targetId) {
        const direct = attached.get(targetId);
        if (direct && direct.ws.readyState === WebSocket.OPEN) {
          targetsToReload.push(direct);
        }
      }
      if (targetsToReload.length === 0) {
        for (const entry of attached.values()) {
          if (entry.ws.readyState === WebSocket.OPEN) {
            targetsToReload.push(entry);
          }
        }
      }

      if (targetsToReload.length === 0) {
        return {
          ok: false,
          purgedWebviews,
          reloadedTargets: 0,
          error: 'No active renderer target',
        };
      }

      let reloadedTargets = 0;
      await Promise.all(
        targetsToReload.map(async (entry) => {
          try {
            await entry.send('Memory.forciblyPurgeMemory', {}, 2_000).catch(() => {});
            await entry.send('Page.reload', { ignoreCache: true }, 5_000);
            reloadedTargets += 1;
          } catch {
            // Ignore single target reload failure.
          }
        })
      );

      return {
        ok: reloadedTargets > 0,
        purgedWebviews,
        reloadedTargets,
        ...(reloadedTargets > 0 ? {} : { error: 'Failed to reload renderer target' }),
      };
    },
    async suspend() {
      if (stopped) return;
      suspended = true;
      pendingScanRequested = false;
      pendingScanForceRelaunch = false;
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      lastWorkingPort = null;
      if (activeScanPromise) {
        await activeScanPromise.catch(() => {});
      }
      const entries = Array.from(attached.values());
      attached.clear();
      await Promise.all(entries.map((entry) => entry.cleanupAndClose({ preserveDom: true })));
      clearParsedRuntimeCache();
    },
    resume() {
      if (stopped) return;
      suspended = false;
      startPolling();
    },
    async stop(stopOpts?: { preserveDom?: boolean }) {
      stopped = true;
      suspended = false;
      pendingScanRequested = false;
      pendingScanForceRelaunch = false;
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      lastWorkingPort = null;
      if (activeScanPromise) {
        await activeScanPromise.catch(() => {});
      }
      const entries = Array.from(attached.values());
      attached.clear();
      await Promise.all(entries.map((entry) => entry.cleanupAndClose(stopOpts)));
      clearParsedRuntimeCache();
    },
    attachedCount() {
      return attached.size;
    },
  };
}

function evalOnceOnTarget(wsUrl: string, expression: string): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (!settled) {
        settled = true;
        resolve(ok);
      }
    };

    const ws = new WebSocket(wsUrl);
    const timeout = setTimeout(() => {
      try {
        ws.close();
      } catch {}
      finish(false);
    }, 5000);

    ws.addEventListener('open', () => {
      const quoted = jsonQuoteStringChunked(expression);
      ws.send(`{"id":1,"method":"Runtime.evaluate","params":{"expression":${quoted},"awaitPromise":false}}`);
    });

    ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as { id?: number; error?: unknown };
        if (msg.id === 1) {
          clearTimeout(timeout);
          try {
            ws.close();
          } catch {}
          finish(!msg.error);
        }
      } catch {
        // Ignore non-JSON frames.
      }
    });

    ws.addEventListener('error', () => {
      clearTimeout(timeout);
      finish(false);
    });

    ws.addEventListener('close', () => {
      clearTimeout(timeout);
      finish(false);
    });
  });
}

/**
 * Runs a single CDP pass to either inject the latest payload or invoke in-page cleanup without staying attached.
 */
export async function runCdpOneShot(options: {
  paths: ResolvedPaths;
  config: ThemeConfig;
  mode: 'inject' | 'cleanup';
  payload?: { boot: BootPayload; runtimeJs: string };
}): Promise<CdpOneShotResult> {
  const port = discoverCdpPort(options.paths, options.config);
  if (port === null) {
    return { port: null, reachable: false, targetCount: 0, affectedCount: 0 };
  }

  const targets = await listEligibleTargets(port).catch(() => null);
  if (!targets) {
    return { port, reachable: false, targetCount: 0, affectedCount: 0 };
  }

  let affectedCount = 0;
  for (const target of targets) {
    if (!target.webSocketDebuggerUrl) continue;
    const expression =
      options.mode === 'cleanup'
        ? 'try { globalThis.__AGT_CLEANUP__?.(); } catch {}'
        : options.payload
          ? buildEffectiveScript(options.payload, target.url)
          : '';
    if (!expression) continue;
    const ok = await evalOnceOnTarget(target.webSocketDebuggerUrl, expression);
    if (ok) affectedCount += 1;
  }

  return { port, reachable: true, targetCount: targets.length, affectedCount };
}
