import {
  hasExpiredQuotaBucket,
  parseQuotaSummary,
  type QuotaGroup,
} from '../../shared/quota.ts';
import {
  findCloudCodeService,
  tapCloudCodeService,
  type CloudCodeService,
} from '../host/adapter.ts';

export type SyncStatusKind = 'idle' | 'loading' | 'error' | 'cooldown';
type FetchOutcome = 'ok' | 'error' | 'skipped';

const FETCH_INTERVAL_MIN_MS = 90_000;
const FETCH_INTERVAL_MAX_MS = 160_000;
const FORCE_COOLDOWN_MS = 60_000;
const FORCE_POLL_MIN_MS = 300_000;
const FORCE_POLL_MAX_MS = 540_000;
const EXPIRED_FETCH_MIN_MS = 3_000;
const EXPIRED_FETCH_MAX_MS = 12_000;
const COLD_START_RETRY_MIN_MS = 2_500;
const COLD_START_RETRY_MAX_MS = 4_500;
const MAX_COLD_START_RETRIES = 2;
const WAKE_CACHE_COOLDOWN_MS = 30_000;
const CLICK_FORCE_COOLDOWN_MS = 5_000;
const MIN_MANUAL_SPIN_MS = 350;
const ERROR_HINT_DURATION_MS = 2_500;
const COOLDOWN_HINT_DURATION_MS = 1_800;

function randomBetween(minMs: number, maxMs: number): number {
  return minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
}

export interface QuotaPollerOptions {
  isDisposed: () => boolean;
  onDataChange: () => void;
  onLiveSyncStatus: (status: SyncStatusKind) => void;
  onBeforeManualRefresh?: () => boolean;
}

export interface QuotaPoller {
  getGroups: () => QuotaGroup[] | null;
  getLastFetchAt: () => number;
  getSyncStatus: () => SyncStatusKind;
  isManualRefreshing: () => boolean;
  start: () => void;
  ensureInitialFetch: () => void;
  onWake: (contextChanged: boolean) => void;
  onTick: () => void;
  manualRefresh: () => Promise<void>;
  dispose: () => void;
}

/**
 * Manages randomized quota polling, passive host RPC tapping, wake throttling, and manual refresh state.
 */
export function createQuotaPoller(opts: QuotaPollerOptions): QuotaPoller {
  let cachedService: CloudCodeService | null = null;
  let untapFn: () => void = () => {};
  let internalFetchDepth = 0;
  let fetchInFlight = false;
  let inFlightPromise: Promise<FetchOutcome> | null = null;
  let pendingForce = false;
  let pendingManual = false;
  let lastFetchAt = 0;
  let lastForceFetchAt = 0;
  let lastRealForceFetchAt = 0;
  let nextForceIntervalMs = randomBetween(FORCE_POLL_MIN_MS, FORCE_POLL_MAX_MS);
  let lastGroups: QuotaGroup[] | null = null;
  let manualRefreshing = false;
  let syncStatus: SyncStatusKind = 'idle';

  let fetchTimer: number | null = null;
  let expiredFetchTimer: number | null = null;
  let coldStartTimer: number | null = null;
  let coldStartRetries = 0;
  let statusHintTimer: number | null = null;

  const setLiveStatus = (status: SyncStatusKind) => {
    syncStatus = status;
    opts.onLiveSyncStatus(status);
  };

  const setTransientStatus = (status: 'error' | 'cooldown', durationMs: number) => {
    if (statusHintTimer !== null) window.clearTimeout(statusHintTimer);
    setLiveStatus(status);
    statusHintTimer = window.setTimeout(() => {
      statusHintTimer = null;
      if (!opts.isDisposed() && !manualRefreshing && syncStatus === status) {
        setLiveStatus('idle');
      }
    }, durationMs);
  };

  const markForceCompleted = (nowMs: number, realForce: boolean) => {
    lastForceFetchAt = nowMs;
    if (realForce) lastRealForceFetchAt = nowMs;
    nextForceIntervalMs = randomBetween(FORCE_POLL_MIN_MS, FORCE_POLL_MAX_MS);
    if (expiredFetchTimer !== null) {
      window.clearTimeout(expiredFetchTimer);
      expiredFetchTimer = null;
    }
  };

  const applyResponse = (raw: unknown, nowMs: number) => {
    if (opts.isDisposed()) return;
    const parsed = parseQuotaSummary(raw);
    lastFetchAt = nowMs;
    if (parsed.length > 0) {
      lastGroups = parsed;
      if (coldStartTimer !== null) {
        window.clearTimeout(coldStartTimer);
        coldStartTimer = null;
      }
      if (!manualRefreshing) opts.onDataChange();
    }
  };

  const resolveService = (): CloudCodeService | null => {
    if (cachedService && typeof cachedService.retrieveUserQuotaSummary === 'function') {
      return cachedService;
    }
    const svc = findCloudCodeService();
    if (!svc) return null;
    cachedService = svc;
    untapFn();
    untapFn = tapCloudCodeService(
      svc,
      (res, forced) => {
        if (opts.isDisposed()) return;
        const now = Date.now();
        if (forced) markForceCompleted(now, true);
        applyResponse(res, now);
      },
      () => internalFetchDepth > 0
    );
    return svc;
  };

  const fetchQuota = async (force = false, options?: { manual?: boolean }): Promise<FetchOutcome> => {
    if (opts.isDisposed() || document.hidden) return 'skipped';
    const manual = Boolean(options?.manual);
    const nowBefore = Date.now();

    if (force && !manual && lastForceFetchAt > 0 && nowBefore - lastForceFetchAt < FORCE_COOLDOWN_MS) {
      if (lastGroups && nowBefore - lastFetchAt < WAKE_CACHE_COOLDOWN_MS) return 'skipped';
      return fetchQuota(false);
    }
    if (force && manual && lastRealForceFetchAt > 0 && nowBefore - lastRealForceFetchAt < CLICK_FORCE_COOLDOWN_MS) {
      return 'skipped';
    }
    if (fetchInFlight) {
      if (force) {
        pendingForce = true;
        if (manual) pendingManual = true;
      }
      return 'skipped';
    }

    const svc = resolveService();
    if (!svc) return manual ? 'error' : 'skipped';

    fetchInFlight = true;
    const run = (async (): Promise<FetchOutcome> => {
      try {
        internalFetchDepth++;
        let req: Promise<unknown>;
        try {
          req = svc.retrieveUserQuotaSummary(force);
        } finally {
          internalFetchDepth--;
        }
        const res = await req;
        if (opts.isDisposed()) return 'skipped';
        const now = Date.now();
        if (force) markForceCompleted(now, true);
        applyResponse(res, now);
        if (!force && lastForceFetchAt === 0 && lastGroups?.length && !hasExpiredQuotaBucket(lastGroups, now)) {
          markForceCompleted(now, false);
        }
        return 'ok';
      } catch {
        cachedService = null;
        untapFn();
        untapFn = () => {};
        return 'error';
      } finally {
        fetchInFlight = false;
        inFlightPromise = null;
      }
    })();

    inFlightPromise = run;
    const outcome = await run;

    if (!opts.isDisposed() && !document.hidden && pendingForce) {
      const nextManual = pendingManual;
      pendingForce = false;
      pendingManual = false;
      void fetchQuota(true, nextManual ? { manual: true } : undefined);
    }

    return outcome;
  };

  const scheduleNextFetch = () => {
    if (opts.isDisposed()) return;
    if (fetchTimer !== null) window.clearTimeout(fetchTimer);
    fetchTimer = window.setTimeout(() => {
      fetchTimer = null;
      if (opts.isDisposed()) return;
      if (!document.hidden) {
        const now = Date.now();
        const needForce =
          !lastGroups ||
          hasExpiredQuotaBucket(lastGroups, now) ||
          now - lastForceFetchAt >= nextForceIntervalMs;
        void fetchQuota(needForce);
      }
      scheduleNextFetch();
    }, randomBetween(FETCH_INTERVAL_MIN_MS, FETCH_INTERVAL_MAX_MS));
  };

  const runInitialFetch = () => {
    void fetchQuota(false).then(() => {
      if (opts.isDisposed() || lastGroups?.length || coldStartRetries >= MAX_COLD_START_RETRIES) return;
      coldStartRetries++;
      coldStartTimer = window.setTimeout(() => {
        coldStartTimer = null;
        if (!opts.isDisposed() && !document.hidden && !lastGroups?.length) {
          runInitialFetch();
        }
      }, randomBetween(COLD_START_RETRY_MIN_MS, COLD_START_RETRY_MAX_MS));
    });
  };

  const manualRefresh = async (): Promise<void> => {
    if (opts.isDisposed() || manualRefreshing) return;
    const ctxChanged = opts.onBeforeManualRefresh?.() ?? false;

    const now = Date.now();
    if (lastRealForceFetchAt > 0 && now - lastRealForceFetchAt < CLICK_FORCE_COOLDOWN_MS) {
      if (ctxChanged) opts.onDataChange();
      setTransientStatus('cooldown', COOLDOWN_HINT_DURATION_MS);
      return;
    }

    if (statusHintTimer !== null) {
      window.clearTimeout(statusHintTimer);
      statusHintTimer = null;
    }

    manualRefreshing = true;
    setLiveStatus('loading');
    const startedAt = Date.now();
    let outcome: FetchOutcome = 'error';

    try {
      if (inFlightPromise) {
        await inFlightPromise;
      }
      if (opts.isDisposed()) return;
      outcome = await fetchQuota(true, { manual: true });
    } catch {
      outcome = 'error';
    }

    const elapsed = Date.now() - startedAt;
    if (!opts.isDisposed() && elapsed < MIN_MANUAL_SPIN_MS) {
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, MIN_MANUAL_SPIN_MS - elapsed);
      });
    }
    if (opts.isDisposed()) return;

    manualRefreshing = false;
    if (outcome === 'error') {
      syncStatus = 'error';
      opts.onDataChange();
      setTransientStatus('error', ERROR_HINT_DURATION_MS);
    } else if (outcome === 'skipped') {
      syncStatus = 'cooldown';
      opts.onDataChange();
      setTransientStatus('cooldown', COOLDOWN_HINT_DURATION_MS);
    } else {
      syncStatus = 'idle';
      opts.onDataChange();
    }
  };

  return {
    getGroups: () => lastGroups,
    getLastFetchAt: () => lastFetchAt,
    getSyncStatus: () => syncStatus,
    isManualRefreshing: () => manualRefreshing,
    start() {
      scheduleNextFetch();
      runInitialFetch();
    },
    ensureInitialFetch() {
      if ((!lastGroups || lastGroups.length === 0) && !fetchInFlight && Date.now() - lastFetchAt >= 5000) {
        void fetchQuota(false);
      }
    },
    onWake(contextChanged: boolean) {
      const now = Date.now();
      const forceDue =
        !lastGroups ||
        hasExpiredQuotaBucket(lastGroups, now) ||
        now - lastForceFetchAt >= nextForceIntervalMs;
      if (forceDue) {
        if (contextChanged) opts.onDataChange();
        void fetchQuota(true);
      } else if (now - lastFetchAt >= WAKE_CACHE_COOLDOWN_MS) {
        if (contextChanged) opts.onDataChange();
        void fetchQuota(false);
      } else {
        opts.onDataChange();
      }
    },
    onTick() {
      if (!lastGroups?.length) return;
      const now = Date.now();
      if (
        hasExpiredQuotaBucket(lastGroups, now) &&
        now - lastForceFetchAt >= FORCE_COOLDOWN_MS &&
        expiredFetchTimer === null
      ) {
        expiredFetchTimer = window.setTimeout(() => {
          expiredFetchTimer = null;
          if (!opts.isDisposed() && !document.hidden) void fetchQuota(true);
        }, randomBetween(EXPIRED_FETCH_MIN_MS, EXPIRED_FETCH_MAX_MS));
      }
    },
    manualRefresh,
    dispose() {
      untapFn();
      untapFn = () => {};
      if (fetchTimer !== null) window.clearTimeout(fetchTimer);
      if (expiredFetchTimer !== null) window.clearTimeout(expiredFetchTimer);
      if (coldStartTimer !== null) window.clearTimeout(coldStartTimer);
      if (statusHintTimer !== null) window.clearTimeout(statusHintTimer);
    },
  };
}
