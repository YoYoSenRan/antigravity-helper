import {
  hasExpiredQuotaBucket,
  parseQuotaSummary,
  type QuotaGroup,
} from '../../../shared/features/quota.ts';
import {
  findCloudCodeService,
  tapCloudCodeService,
  type CloudCodeService,
} from '../../host/adapter.ts';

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
const ERROR_BACKOFF_BASE_MS = 15_000;
const ERROR_BACKOFF_MAX_MS = 300_000;
const SERVICE_MISS_COOLDOWN_MS = 5_000;
const WAKE_DEDUP_MS = 1_500;
const MAX_EXPIRED_FORCE_RETRIES = 3;
const CROSS_TAB_FORCE_KEY = 'agt:quota-last-force:v1';
const CROSS_TAB_FETCH_KEY = 'agt:quota-last-fetch:v1';

function readCrossTabTs(key: string): number {
  try {
    const raw = Storage.prototype.getItem.call(localStorage, key);
    const val = Number(raw);
    return Number.isFinite(val) && val > 0 ? val : 0;
  } catch {
    return 0;
  }
}

function writeCrossTabTs(key: string, ts: number): void {
  try {
    Storage.prototype.setItem.call(localStorage, key, String(ts));
  } catch {
    // Ignore storage quota or restricted-context errors.
  }
}

function computeExpiredBucketSignature(groups: readonly QuotaGroup[], nowMs: number): string {
  const parts: string[] = [];
  for (const g of groups) {
    for (const b of [g.fiveHour, g.weekly]) {
      if (b && !b.disabled && b.resetMs !== null && b.resetMs <= nowMs && b.remainingFraction < 1) {
        parts.push(`${g.displayName}:${b.window}:${b.resetMs}`);
      }
    }
  }
  return parts.join('|');
}

function randomBetween(minMs: number, maxMs: number): number {
  return minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
}

const RESET_SWITCH_TOL_MS = 120_000;
const REM_SWITCH_REBOUND_TOL = 0.015;

function hasQuotaDiscontinuity(
  prev: readonly QuotaGroup[],
  next: readonly QuotaGroup[],
  nowMs: number
): boolean {
  for (const ng of next) {
    const pg = prev.find((g) => g.displayName === ng.displayName || g.shortLabel === ng.shortLabel);
    if (!pg) continue;
    for (const [pb, nb] of [
      [pg.weekly, ng.weekly],
      [pg.fiveHour, ng.fiveHour],
    ] as const) {
      if (!pb || !nb || pb.resetMs === null || nb.resetMs === null) continue;
      if (nowMs >= pb.resetMs - RESET_SWITCH_TOL_MS) continue;
      const resetDiff = Math.abs(nb.resetMs - pb.resetMs) > RESET_SWITCH_TOL_MS;
      const rebounded = !resetDiff && nb.remainingFraction > pb.remainingFraction + REM_SWITCH_REBOUND_TOL;
      if (resetDiff || rebounded) return true;
    }
  }
  return false;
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
  getLastFreshFetchAt: () => number;
  getSyncStatus: () => SyncStatusKind;
  isManualRefreshing: () => boolean;
  start: () => void;
  ensureInitialFetch: () => void;
  onWake: (contextChanged: boolean) => void;
  onTick: () => void;
  requestFreshIfDue: (minAgeMs?: number) => void;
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
  let lastFreshFetchAt = 0;
  let lastAttemptAt = 0;
  let lastServiceMissAt = 0;
  let lastWakeAt = 0;
  let lastForceFetchAt = 0;
  let lastRealForceFetchAt = 0;
  let consecutiveErrors = 0;
  let backoffUntilMs = 0;
  let expiredForceRetries = 0;
  let lastExpiredSignature = '';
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
    if (realForce) {
      lastRealForceFetchAt = nowMs;
      writeCrossTabTs(CROSS_TAB_FORCE_KEY, nowMs);
    }
    nextForceIntervalMs = randomBetween(FORCE_POLL_MIN_MS, FORCE_POLL_MAX_MS);
    if (expiredFetchTimer !== null) {
      window.clearTimeout(expiredFetchTimer);
      expiredFetchTimer = null;
    }
  };

  const applyResponse = (raw: unknown, nowMs: number, fresh = false) => {
    if (opts.isDisposed()) return;
    const parsed = parseQuotaSummary(raw);
    lastFetchAt = nowMs;
    if (fresh) lastFreshFetchAt = nowMs;
    writeCrossTabTs(CROSS_TAB_FETCH_KEY, nowMs);
    if (parsed.length > 0) {
      const switched = Boolean(lastGroups && hasQuotaDiscontinuity(lastGroups, parsed, nowMs));
      lastGroups = parsed;
      const expiredSig = computeExpiredBucketSignature(parsed, nowMs);
      if (!expiredSig) {
        lastExpiredSignature = '';
        expiredForceRetries = 0;
      } else if (expiredSig !== lastExpiredSignature) {
        lastExpiredSignature = expiredSig;
        expiredForceRetries = 0;
      }
      if (coldStartTimer !== null) {
        window.clearTimeout(coldStartTimer);
        coldStartTimer = null;
      }
      if (!manualRefreshing) opts.onDataChange();
      if (switched && !fresh && nowMs - lastRealForceFetchAt >= CLICK_FORCE_COOLDOWN_MS) {
        void fetchQuota(true, { bypassCooldown: true });
      }
    }
  };

  const canAutoForceForExpired = (groups: readonly QuotaGroup[] | null, nowMs: number): boolean => {
    if (!groups?.length) return false;
    const sig = computeExpiredBucketSignature(groups, nowMs);
    if (!sig) return false;
    if (sig !== lastExpiredSignature) {
      lastExpiredSignature = sig;
      expiredForceRetries = 0;
    }
    return expiredForceRetries < MAX_EXPIRED_FORCE_RETRIES;
  };

  const recordFetchFailure = (nowMs: number) => {
    consecutiveErrors += 1;
    const delay = Math.min(
      ERROR_BACKOFF_MAX_MS,
      ERROR_BACKOFF_BASE_MS * Math.pow(2, Math.min(consecutiveErrors - 1, 5))
    );
    backoffUntilMs = nowMs + delay;
  };

  const resolveService = (manual = false): CloudCodeService | null => {
    if (cachedService && typeof cachedService.retrieveUserQuotaSummary === 'function') {
      return cachedService;
    }
    const nowMs = Date.now();
    if (!manual && lastServiceMissAt > 0 && nowMs - lastServiceMissAt < SERVICE_MISS_COOLDOWN_MS) {
      return null;
    }
    const svc = findCloudCodeService();
    if (!svc) {
      lastServiceMissAt = nowMs;
      return null;
    }
    lastServiceMissAt = 0;
    cachedService = svc;
    untapFn();
    untapFn = tapCloudCodeService(
      svc,
      (res, forced) => {
        if (opts.isDisposed()) return;
        const now = Date.now();
        consecutiveErrors = 0;
        backoffUntilMs = 0;
        if (forced) markForceCompleted(now, true);
        applyResponse(res, now, forced);
      },
      () => internalFetchDepth > 0
    );
    return svc;
  };

  const fetchQuota = async (
    force = false,
    options?: { manual?: boolean; bypassCooldown?: boolean }
  ): Promise<FetchOutcome> => {
    if (opts.isDisposed() || document.hidden) return 'skipped';
    const manual = Boolean(options?.manual);
    const bypassCooldown = Boolean(options?.bypassCooldown);
    const nowBefore = Date.now();

    if (!manual && !bypassCooldown && nowBefore < backoffUntilMs) {
      return 'skipped';
    }

    const effectiveLastForceAt = Math.max(lastForceFetchAt, readCrossTabTs(CROSS_TAB_FORCE_KEY));
    if (
      force &&
      !manual &&
      !bypassCooldown &&
      effectiveLastForceAt > 0 &&
      nowBefore - effectiveLastForceAt < FORCE_COOLDOWN_MS
    ) {
      if (lastGroups && nowBefore - lastFetchAt < WAKE_CACHE_COOLDOWN_MS) return 'skipped';
      return fetchQuota(false);
    }
    if (!force && !manual && lastGroups?.length) {
      const sharedFetchAt = readCrossTabTs(CROSS_TAB_FETCH_KEY);
      if (sharedFetchAt > lastFetchAt && nowBefore - sharedFetchAt < WAKE_CACHE_COOLDOWN_MS) {
        return 'skipped';
      }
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

    const svc = resolveService(manual);
    if (!svc) return manual ? 'error' : 'skipped';

    const expiredSigAtStart =
      force && !manual && lastGroups?.length ? computeExpiredBucketSignature(lastGroups, nowBefore) : '';
    if (expiredSigAtStart) {
      if (expiredSigAtStart !== lastExpiredSignature) {
        lastExpiredSignature = expiredSigAtStart;
        expiredForceRetries = 1;
      } else {
        expiredForceRetries += 1;
      }
    }

    lastAttemptAt = nowBefore;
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
        consecutiveErrors = 0;
        backoffUntilMs = 0;
        if (force) markForceCompleted(now, true);
        applyResponse(res, now, force);
        return 'ok';
      } catch {
        const failNow = Date.now();
        recordFetchFailure(failNow);
        if (force) {
          lastForceFetchAt = failNow;
          pendingForce = false;
          pendingManual = false;
        }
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
      if (nextManual || outcome === 'ok') {
        void fetchQuota(true, nextManual ? { manual: true } : undefined);
      }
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
        if (now >= backoffUntilMs) {
          const needForce =
            (!lastGroups && lastForceFetchAt === 0) ||
            canAutoForceForExpired(lastGroups, now) ||
            now - Math.max(lastForceFetchAt, readCrossTabTs(CROSS_TAB_FORCE_KEY)) >= nextForceIntervalMs;
          void fetchQuota(needForce);
        }
      }
      scheduleNextFetch();
    }, randomBetween(FETCH_INTERVAL_MIN_MS, FETCH_INTERVAL_MAX_MS));
  };

  const runInitialFetch = () => {
    void fetchQuota(false).then((outcome) => {
      if (opts.isDisposed() || lastGroups?.length || coldStartRetries >= MAX_COLD_START_RETRIES) return;
      if (outcome === 'error') return;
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
      // Clear non-manual queued force so it cannot preempt the explicit manual refresh.
      if (!pendingManual) pendingForce = false;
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
    getLastFreshFetchAt: () => lastFreshFetchAt,
    getSyncStatus: () => syncStatus,
    isManualRefreshing: () => manualRefreshing,
    start() {
      scheduleNextFetch();
      runInitialFetch();
    },
    ensureInitialFetch() {
      const now = Date.now();
      if (
        (!lastGroups || lastGroups.length === 0) &&
        !fetchInFlight &&
        now >= backoffUntilMs &&
        now - Math.max(lastFetchAt, lastAttemptAt, lastServiceMissAt) >= 5_000
      ) {
        void fetchQuota(false);
      }
    },
    onWake(contextChanged: boolean) {
      const now = Date.now();
      if (now - lastWakeAt < WAKE_DEDUP_MS) {
        if (contextChanged) opts.onDataChange();
        return;
      }
      lastWakeAt = now;
      if (now < backoffUntilMs) {
        if (contextChanged) opts.onDataChange();
        return;
      }
      const effectiveLastForceAt = Math.max(lastForceFetchAt, readCrossTabTs(CROSS_TAB_FORCE_KEY));
      const forceDue =
        (!lastGroups && lastForceFetchAt === 0) ||
        canAutoForceForExpired(lastGroups, now) ||
        now - effectiveLastForceAt >= nextForceIntervalMs;
      if (forceDue) {
        if (contextChanged) opts.onDataChange();
        void fetchQuota(true);
      } else if (now - lastFetchAt >= WAKE_CACHE_COOLDOWN_MS) {
        if (contextChanged) opts.onDataChange();
        void fetchQuota(false);
      } else if (contextChanged) {
        opts.onDataChange();
      }
    },
    onTick() {
      if (!lastGroups?.length) return;
      const now = Date.now();
      if (now < backoffUntilMs) return;
      const effectiveLastForceAt = Math.max(lastForceFetchAt, readCrossTabTs(CROSS_TAB_FORCE_KEY));
      if (
        canAutoForceForExpired(lastGroups, now) &&
        now - effectiveLastForceAt >= FORCE_COOLDOWN_MS &&
        expiredFetchTimer === null
      ) {
        expiredFetchTimer = window.setTimeout(() => {
          expiredFetchTimer = null;
          if (!opts.isDisposed() && !document.hidden) void fetchQuota(true);
        }, randomBetween(EXPIRED_FETCH_MIN_MS, EXPIRED_FETCH_MAX_MS));
      }
    },
    requestFreshIfDue(minAgeMs = FORCE_COOLDOWN_MS) {
      if (opts.isDisposed() || document.hidden || fetchInFlight) return;
      const now = Date.now();
      if (now < backoffUntilMs) return;
      const eff = Math.max(lastRealForceFetchAt, readCrossTabTs(CROSS_TAB_FORCE_KEY));
      if (eff === 0 || now - eff >= Math.max(FORCE_COOLDOWN_MS, minAgeMs)) {
        void fetchQuota(true);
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
