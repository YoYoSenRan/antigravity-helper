import {
  doesModelMatchQuotaPool,
  QUOTA_BUDGET_MIN_SAMPLES,
  QUOTA_BUDGET_MIN_USED_FRACTION,
  QUOTA_BUDGET_STABLE_USED_FRACTION,
  type QuotaUsageBucketStats,
  type QuotaUsageQueryOptions,
  type QuotaUsageQueryWindow,
  type QuotaUsageSnapshot,
} from '../../shared/features/quota.ts';
import { DAY_MS, type LocalSqliteDb } from './schema.ts';

const RESET_TOLERANCE_MS = 2 * 60_000;
const REM_REBOUND_TOL = 0.015;
const FRESH_ALIGN_FULL_THRESHOLD = 0.05;
const SELF_HEAL_SEVERE_RATIO = 2.0;
const SELF_HEAL_SEVERE_MIN_SAMPLES = 5;
const SELF_HEAL_MAX_RATIO = 1.4;
const MID_WINDOW_SWITCH_GRACE_MS = 5_000;
const SEGMENT_RETENTION_MS = 14 * DAY_MS;
const OBS_CLOCK_SKEW_MAX_MS = 5 * 60_000;

interface QuotaStateRow {
  bucketKey: string;
  accountKey: string;
  resetMs: number;
  lastSeenMs: number;
  lastRem: number;
  activeSegId: number;
}

interface QuotaSegmentRow {
  id: number;
  bucketKey: string;
  pool: string;
  accountKey: string;
  resetMs: number;
  windowStartMs: number;
  isIsolated: number;
  segStartMs: number;
  segEndMs: number;
  anchorTsMs: number;
  anchorRem: number | null;
  lastFreshTsMs: number;
  lastFreshRem: number | null;
  closed: number;
}

interface TimeInterval {
  startMs: number;
  endMs: number;
  startInclusive: boolean;
}

interface WindowEvalPlan {
  window: QuotaUsageQueryWindow;
  hasLedger: boolean;
  isolated: boolean;
  activeSegId: number;
  localIntervals: TimeInterval[];
  calIntervals: TimeInterval[];
  calDeltaUsed: number;
  freshFullInterval: TimeInterval | null;
  freshFullUsedFraction: number | null;
  calCostUsd: number;
  calTokens: number;
  calSamples: number;
  ownCostUsd: number;
  ownTokens: number;
  ownInputTokens: number;
  ownOutputTokens: number;
  ownCacheReadTokens: number;
  ownCacheWriteTokens: number;
  ownRequests: number;
  ownCostSamples: number;
  ownCostEstimated: boolean;
  ownLongContext: number;
  freshFullCostUsd: number;
  freshFullTokens: number;
  freshFullSamples: number;
}

function createEmptyQuotaBucketStats(): QuotaUsageBucketStats {
  return {
    requestCount: 0,
    totalTokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    estimatedCostUsd: 0,
    costSamples: 0,
    costEstimated: false,
    longContextRequests: 0,
  };
}

function clamp01(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(0, Math.min(1, val));
}

function hasLedgerFields(
  w: QuotaUsageQueryWindow
): w is QuotaUsageQueryWindow & { resetMs: number; remainingFraction: number } {
  return (
    typeof w.resetMs === 'number' &&
    Number.isFinite(w.resetMs) &&
    w.resetMs > 0 &&
    typeof w.remainingFraction === 'number' &&
    Number.isFinite(w.remainingFraction) &&
    w.remainingFraction >= 0 &&
    w.remainingFraction <= 1
  );
}

function isSameCycle(resetA: number, resetB: number): boolean {
  return Math.abs(resetA - resetB) <= RESET_TOLERANCE_MS;
}

function isAccountCompatible(a: string, b: string): boolean {
  return !a || !b || a === b;
}

function mapSegmentRow(r: Record<string, unknown>): QuotaSegmentRow {
  return {
    id: Number(r.id) || 0,
    bucketKey: String(r.bucket_key || ''),
    pool: String(r.pool || ''),
    accountKey: String(r.account_key || ''),
    resetMs: Number(r.reset_ms) || 0,
    windowStartMs: Number(r.window_start_ms) || 0,
    isIsolated: Number(r.is_isolated) || 0,
    segStartMs: Number(r.seg_start_ms) || 0,
    segEndMs: Number(r.seg_end_ms) || 0,
    anchorTsMs: Number(r.anchor_ts_ms) || 0,
    anchorRem: r.anchor_rem === null || r.anchor_rem === undefined ? null : Number(r.anchor_rem),
    lastFreshTsMs: Number(r.last_fresh_ts_ms) || 0,
    lastFreshRem:
      r.last_fresh_rem === null || r.last_fresh_rem === undefined ? null : Number(r.last_fresh_rem),
    closed: Number(r.closed) || 0,
  };
}

function inIntervals(tsMs: number, intervals: readonly TimeInterval[]): boolean {
  for (let i = 0; i < intervals.length; i += 1) {
    const iv = intervals[i];
    if (iv.startInclusive ? tsMs >= iv.startMs && tsMs <= iv.endMs : tsMs > iv.startMs && tsMs <= iv.endMs) {
      return true;
    }
  }
  return false;
}

function updateQuotaLedger(
  db: LocalSqliteDb,
  windows: readonly QuotaUsageQueryWindow[],
  nowMs: number,
  options?: QuotaUsageQueryOptions
): { obsMs: number; accountKey: string; activeSegIds: Map<string, number> } {
  const rawObs = options?.observedAtMs;
  const hasRecentObs =
    typeof rawObs === 'number' &&
    Number.isFinite(rawObs) &&
    Math.abs(rawObs - nowMs) <= OBS_CLOCK_SKEW_MAX_MS;
  const obsMs = hasRecentObs ? Math.round(rawObs) : Math.round(nowMs);
  const fresh = Boolean(options?.fresh) && (rawObs === undefined || hasRecentObs);
  const accountKey = String(options?.accountKey || '').trim().slice(0, 64);
  const activeSegIds = new Map<string, number>();

  const tracked = windows.filter(hasLedgerFields);
  if (tracked.length === 0) {
    return { obsMs, accountKey, activeSegIds };
  }

  const stateRows = db
    .prepare(
      'SELECT bucket_key, account_key, reset_ms, last_seen_ms, last_rem, active_seg_id FROM quota_state'
    )
    .all();
  const stateByKey = new Map<string, QuotaStateRow>();
  for (const r of stateRows) {
    const bucketKey = String(r.bucket_key || '');
    if (!bucketKey) continue;
    stateByKey.set(bucketKey, {
      bucketKey,
      accountKey: String(r.account_key || ''),
      resetMs: Number(r.reset_ms) || 0,
      lastSeenMs: Number(r.last_seen_ms) || 0,
      lastRem: Number(r.last_rem ?? 1),
      activeSegId: Number(r.active_seg_id) || 0,
    });
  }

  // Detect account switch across the incoming quota batch (explicit fingerprint OR cycle discontinuity).
  let batchSwitched = false;
  if (accountKey) {
    for (const prev of stateByKey.values()) {
      if (prev.accountKey && prev.accountKey !== accountKey) {
        batchSwitched = true;
        break;
      }
    }
  }
  if (!batchSwitched) {
    for (const w of tracked) {
      const prev = stateByKey.get(w.key);
      if (!prev || prev.resetMs <= 0) continue;
      const prevStillActive = obsMs < prev.resetMs - RESET_TOLERANCE_MS;
      const resetChanged = !isSameCycle(w.resetMs, prev.resetMs);
      const remRebounded =
        !resetChanged && prevStillActive && w.remainingFraction > prev.lastRem + REM_REBOUND_TOL;
      if ((prevStillActive && resetChanged) || remRebounded) {
        batchSwitched = true;
        break;
      }
    }
  }

  const selectSegById = db.prepare(
    `SELECT id, bucket_key, pool, account_key, reset_ms, window_start_ms, is_isolated,
            seg_start_ms, seg_end_ms, anchor_ts_ms, anchor_rem, last_fresh_ts_ms, last_fresh_rem, closed
     FROM quota_segments WHERE id = ?`
  );
  const insertSeg = db.prepare(
    `INSERT INTO quota_segments (
      bucket_key, pool, account_key, reset_ms, window_start_ms, is_isolated,
      seg_start_ms, seg_end_ms, anchor_ts_ms, anchor_rem, last_fresh_ts_ms, last_fresh_rem, closed
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
  );
  const updateSeg = db.prepare(
    `UPDATE quota_segments
     SET account_key = ?, seg_end_ms = ?, anchor_ts_ms = ?, anchor_rem = ?,
         last_fresh_ts_ms = ?, last_fresh_rem = ?
     WHERE id = ?`
  );
  const upsertState = db.prepare(
    `INSERT OR REPLACE INTO quota_state (
      bucket_key, account_key, reset_ms, last_seen_ms, last_rem, active_seg_id
    ) VALUES (?, ?, ?, ?, ?, ?)`
  );
  const hasForeignSwitchOverlapStmt = db.prepare(
    `SELECT 1 FROM quota_segments
     WHERE closed = 2
       AND seg_end_ms > ?
       AND NOT (bucket_key = ? AND reset_ms >= ? AND reset_ms <= ? AND (account_key = '' OR ? = '' OR account_key = ?))
     LIMIT 1`
  );

  let insertedNewSeg = false;
  db.exec('BEGIN');
  try {
    if (batchSwitched) {
      // Mark all previously active segments across all pools as switch-closed (closed = 2).
      db.prepare('UPDATE quota_segments SET closed = 2 WHERE closed = 0').run();
      // Remove stale state rows for buckets absent in the switched account so future new pools don't false-trigger.
      const trackedKeys = new Set(tracked.map((w) => w.key));
      for (const oldKey of stateByKey.keys()) {
        if (!trackedKeys.has(oldKey)) {
          db.prepare('DELETE FROM quota_state WHERE bucket_key = ?').run(oldKey);
        }
      }
    }

    for (const w of tracked) {
      const prev = stateByKey.get(w.key);
      let activeSeg: QuotaSegmentRow | null = null;
      if (
        !batchSwitched &&
        prev &&
        prev.activeSegId > 0 &&
        isSameCycle(prev.resetMs, w.resetMs) &&
        isAccountCompatible(prev.accountKey, accountKey)
      ) {
        const raw = selectSegById.get(prev.activeSegId);
        if (raw) {
          const parsed = mapSegmentRow(raw);
          if (parsed.closed === 0) activeSeg = parsed;
        }
      }

      if (activeSeg) {
        const nextAccount = activeSeg.accountKey || accountKey;
        const nextSegEnd = Math.max(activeSeg.segEndMs, obsMs);
        let anchorTs = activeSeg.anchorTsMs;
        let anchorRem = activeSeg.anchorRem;
        let lastFreshTs = activeSeg.lastFreshTsMs;
        let lastFreshRem = activeSeg.lastFreshRem;

        if (fresh) {
          if (anchorTs <= 0 || anchorRem === null) {
            anchorTs = obsMs;
            anchorRem = w.remainingFraction;
            lastFreshTs = obsMs;
            lastFreshRem = w.remainingFraction;
          } else if (obsMs >= lastFreshTs) {
            lastFreshTs = obsMs;
            lastFreshRem =
              lastFreshRem === null
                ? w.remainingFraction
                : Math.min(lastFreshRem, w.remainingFraction);
          }
        }

        if (
          nextAccount !== activeSeg.accountKey ||
          nextSegEnd !== activeSeg.segEndMs ||
          anchorTs !== activeSeg.anchorTsMs ||
          anchorRem !== activeSeg.anchorRem ||
          lastFreshTs !== activeSeg.lastFreshTsMs ||
          lastFreshRem !== activeSeg.lastFreshRem
        ) {
          updateSeg.run(
            nextAccount,
            nextSegEnd,
            anchorTs,
            anchorRem,
            lastFreshTs,
            lastFreshRem,
            activeSeg.id
          );
        }
        const nextLastSeen = Math.max(prev?.lastSeenMs ?? 0, obsMs);
        if (
          !prev ||
          prev.accountKey !== nextAccount ||
          prev.resetMs !== activeSeg.resetMs ||
          prev.lastSeenMs !== nextLastSeen ||
          prev.lastRem !== w.remainingFraction ||
          prev.activeSegId !== activeSeg.id
        ) {
          upsertState.run(
            w.key,
            nextAccount,
            activeSeg.resetMs,
            nextLastSeen,
            w.remainingFraction,
            activeSeg.id
          );
        }
        activeSegIds.set(w.key, activeSeg.id);
      } else {
        // Close any naturally expired previous active segment for this bucket key.
        if (!batchSwitched && prev && prev.activeSegId > 0) {
          db.prepare('UPDATE quota_segments SET closed = 1 WHERE id = ? AND closed = 0').run(
            prev.activeSegId
          );
        }

        const midWindowSwitch = batchSwitched && w.startMs < obsMs - MID_WINDOW_SWITCH_GRACE_MS;
        const foreignOverlap = Boolean(
          hasForeignSwitchOverlapStmt.get(
            w.startMs + MID_WINDOW_SWITCH_GRACE_MS,
            w.key,
            w.resetMs - RESET_TOLERANCE_MS,
            w.resetMs + RESET_TOLERANCE_MS,
            accountKey,
            accountKey
          )
        );
        const isIsolated = midWindowSwitch || foreignOverlap ? 1 : 0;
        const anchorTs = fresh ? obsMs : 0;
        const anchorRem = fresh ? w.remainingFraction : null;

        const info = insertSeg.run(
          w.key,
          w.pool,
          accountKey,
          Math.round(w.resetMs),
          Math.round(w.startMs),
          isIsolated,
          obsMs,
          obsMs,
          anchorTs,
          anchorRem,
          anchorTs,
          anchorRem
        ) as { lastInsertRowid?: number | bigint };
        const segId = Number(info?.lastInsertRowid) || 0;
        upsertState.run(w.key, accountKey, Math.round(w.resetMs), obsMs, w.remainingFraction, segId);
        activeSegIds.set(w.key, segId);
        insertedNewSeg = true;
      }
    }

    // Prune closed segments older than 14 days when creating a new segment or switched account.
    if (insertedNewSeg || batchSwitched) {
      db.prepare('DELETE FROM quota_segments WHERE closed != 0 AND seg_end_ms < ?').run(
        obsMs - SEGMENT_RETENTION_MS
      );
    }

    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {}
    throw err;
  }

  return { obsMs, accountKey, activeSegIds };
}

/**
 * Aggregates multi-window, per-pool quota usage directly from the shared SQLite `usage_events`
 * index via `idx_ue_mon_ts` range scan, with per-account switch isolation and fresh-fetch
 * incremental calibration persisted in `quota_state` / `quota_segments`.
 */
export function queryQuotaUsageSql(
  db: LocalSqliteDb,
  windows: readonly QuotaUsageQueryWindow[],
  nowMs = Date.now(),
  options?: QuotaUsageQueryOptions
): QuotaUsageSnapshot {
  const buckets: Record<string, QuotaUsageBucketStats> = {};
  let minStartMs = Number.POSITIVE_INFINITY;
  let maxEndMs = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < windows.length; i += 1) {
    const w = windows[i];
    buckets[w.key] = createEmptyQuotaBucketStats();
    if (w.startMs < minStartMs) minStartMs = w.startMs;
    if (w.endMs > maxEndMs) maxEndMs = w.endMs;
  }

  if (windows.length === 0 || !Number.isFinite(minStartMs) || !Number.isFinite(maxEndMs)) {
    return { buckets, scannedDbCount: 0, updatedAtMs: nowMs };
  }

  const { accountKey, activeSegIds } = updateQuotaLedger(db, windows, nowMs, options);

  const selectOwnSegs = db.prepare(
    `SELECT id, bucket_key, pool, account_key, reset_ms, window_start_ms, is_isolated,
            seg_start_ms, seg_end_ms, anchor_ts_ms, anchor_rem, last_fresh_ts_ms, last_fresh_rem, closed
     FROM quota_segments
     WHERE bucket_key = ?
       AND reset_ms >= ? AND reset_ms <= ?
       AND (account_key = '' OR ? = '' OR account_key = ?)
     ORDER BY id ASC`
  );
  const hasForeignSwitchOverlapStmt = db.prepare(
    `SELECT 1 FROM quota_segments
     WHERE closed = 2
       AND seg_end_ms > ?
       AND NOT (bucket_key = ? AND reset_ms >= ? AND reset_ms <= ? AND (account_key = '' OR ? = '' OR account_key = ?))
     LIMIT 1`
  );

  const plans: WindowEvalPlan[] = [];
  for (let i = 0; i < windows.length; i += 1) {
    const w = windows[i];
    if (!hasLedgerFields(w)) {
      plans.push({
        window: w,
        hasLedger: false,
        isolated: false,
        activeSegId: 0,
        localIntervals: [],
        calIntervals: [],
        calDeltaUsed: 0,
        freshFullInterval: null,
        freshFullUsedFraction: null,
        calCostUsd: 0,
        calTokens: 0,
        calSamples: 0,
        ownCostUsd: 0,
        ownTokens: 0,
        ownInputTokens: 0,
        ownOutputTokens: 0,
        ownCacheReadTokens: 0,
        ownCacheWriteTokens: 0,
        ownRequests: 0,
        ownCostSamples: 0,
        ownCostEstimated: false,
        ownLongContext: 0,
        freshFullCostUsd: 0,
        freshFullTokens: 0,
        freshFullSamples: 0,
      });
      continue;
    }

    const ownSegs = selectOwnSegs
      .all(w.key, w.resetMs - RESET_TOLERANCE_MS, w.resetMs + RESET_TOLERANCE_MS, accountKey, accountKey)
      .map(mapSegmentRow);
    const activeSegId = activeSegIds.get(w.key) ?? 0;
    const foreignOverlap = Boolean(
      hasForeignSwitchOverlapStmt.get(
        w.startMs + MID_WINDOW_SWITCH_GRACE_MS,
        w.key,
        w.resetMs - RESET_TOLERANCE_MS,
        w.resetMs + RESET_TOLERANCE_MS,
        accountKey,
        accountKey
      )
    );
    const isolated = foreignOverlap || ownSegs.some((s) => s.isIsolated === 1);

    const localIntervals: TimeInterval[] = [];
    const calIntervals: TimeInterval[] = [];
    let calDeltaUsed = 0;
    let latestFreshTs = 0;
    let latestFreshRem: number | null = null;

    for (const seg of ownSegs) {
      const segEnd = seg.closed === 0 ? Math.max(seg.segEndMs, w.endMs) : seg.segEndMs;
      if (segEnd > seg.segStartMs) {
        localIntervals.push({
          startMs: seg.segStartMs,
          endMs: segEnd,
          startInclusive: seg.segStartMs <= w.startMs,
        });
      }
      if (
        seg.anchorTsMs > 0 &&
        seg.lastFreshTsMs > seg.anchorTsMs &&
        seg.anchorRem !== null &&
        seg.lastFreshRem !== null
      ) {
        const drop = seg.anchorRem - seg.lastFreshRem;
        if (drop > 0) {
          calDeltaUsed += drop;
          calIntervals.push({
            startMs: seg.anchorTsMs,
            endMs: seg.lastFreshTsMs,
            startInclusive: false,
          });
        }
      }
      if (seg.lastFreshTsMs > latestFreshTs && seg.lastFreshRem !== null) {
        latestFreshTs = seg.lastFreshTsMs;
        latestFreshRem = seg.lastFreshRem;
      }
    }

    const usedFraction = clamp01(1 - w.remainingFraction);
    let freshFullInterval: TimeInterval | null = null;
    let freshFullUsedFraction: number | null = null;
    if (!isolated && usedFraction < FRESH_ALIGN_FULL_THRESHOLD) {
      if (latestFreshTs > w.startMs && latestFreshRem !== null) {
        const freshUsed = clamp01(1 - latestFreshRem);
        if (freshUsed >= QUOTA_BUDGET_MIN_USED_FRACTION) {
          freshFullInterval = {
            startMs: w.startMs,
            endMs: Math.min(latestFreshTs, w.endMs),
            startInclusive: true,
          };
          freshFullUsedFraction = freshUsed;
        }
      }
    }

    plans.push({
      window: w,
      hasLedger: true,
      isolated,
      activeSegId,
      localIntervals,
      calIntervals,
      calDeltaUsed: Math.min(1, calDeltaUsed),
      freshFullInterval,
      freshFullUsedFraction,
      calCostUsd: 0,
      calTokens: 0,
      calSamples: 0,
      ownCostUsd: 0,
      ownTokens: 0,
      ownInputTokens: 0,
      ownOutputTokens: 0,
      ownCacheReadTokens: 0,
      ownCacheWriteTokens: 0,
      ownRequests: 0,
      ownCostSamples: 0,
      ownCostEstimated: false,
      ownLongContext: 0,
      freshFullCostUsd: 0,
      freshFullTokens: 0,
      freshFullSamples: 0,
    });
  }

  const countRow = db
    .prepare('SELECT COUNT(*) AS cnt FROM file_cursors WHERE last_active_ms >= ?')
    .get(minStartMs);
  const scannedDbCount = Math.max(0, Number(countRow?.cnt) || 0);

  const stmt = db.prepare(`
    SELECT ts_ms, model_id, model_monitor,
           input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, total_tokens,
           cost_usd, cost_estimated, long_context
    FROM usage_events
    WHERE in_monitor = 1 AND ts_ms >= ? AND ts_ms <= ?
  `);

  const poolMatchCache = new Map<string, boolean>();

  for (const row of stmt.iterate(minStartMs, maxEndMs)) {
    const tsMs = Number(row.ts_ms);
    if (!Number.isFinite(tsMs)) continue;
    const modelId = String(row.model_id || '');
    const modelMonitor = String(row.model_monitor || '');
    const modelPairKey = `${modelId}\0${modelMonitor}\0`;
    const inputTokens = Number(row.input_tokens) || 0;
    const outputTokens = Number(row.output_tokens) || 0;
    const cacheReadTokens = Number(row.cache_read_tokens) || 0;
    const cacheWriteTokens = Number(row.cache_write_tokens) || 0;
    const totalTokens = Number(row.total_tokens) || 0;
    const hasCost = row.cost_usd !== null && row.cost_usd !== undefined;
    const costUsd = hasCost ? Number(row.cost_usd) || 0 : 0;
    const costEstimated = Number(row.cost_estimated) === 1;
    const longContext = Number(row.long_context) === 1;

    for (let k = 0; k < plans.length; k += 1) {
      const p = plans[k];
      const w = p.window;
      if (tsMs < w.startMs || tsMs > w.endMs) continue;
      const pk = `${modelPairKey}${w.pool}`;
      let matched = poolMatchCache.get(pk);
      if (matched === undefined) {
        matched = doesModelMatchQuotaPool(modelId, modelMonitor, w.pool);
        poolMatchCache.set(pk, matched);
      }
      if (!matched) continue;

      if (p.hasLedger && p.localIntervals.length > 0 && inIntervals(tsMs, p.localIntervals)) {
        p.ownRequests += 1;
        p.ownTokens += totalTokens;
        p.ownInputTokens += inputTokens;
        p.ownOutputTokens += outputTokens;
        p.ownCacheReadTokens += cacheReadTokens;
        p.ownCacheWriteTokens += cacheWriteTokens;
        if (hasCost) {
          p.ownCostUsd += costUsd;
          p.ownCostSamples += 1;
          if (costEstimated) p.ownCostEstimated = true;
          if (longContext) p.ownLongContext += 1;
        }
      }

      if (p.calIntervals.length > 0 && inIntervals(tsMs, p.calIntervals)) {
        p.calTokens += totalTokens;
        if (hasCost) {
          p.calCostUsd += costUsd;
          p.calSamples += 1;
        }
      }

      if (
        p.freshFullInterval &&
        tsMs >= p.freshFullInterval.startMs &&
        tsMs <= p.freshFullInterval.endMs
      ) {
        p.freshFullTokens += totalTokens;
        if (hasCost) {
          p.freshFullCostUsd += costUsd;
          p.freshFullSamples += 1;
        }
      }

      if (!p.isolated) {
        const acc = buckets[w.key];
        acc.requestCount += 1;
        acc.totalTokens += totalTokens;
        acc.inputTokens += inputTokens;
        acc.outputTokens += outputTokens;
        acc.cacheReadTokens += cacheReadTokens;
        acc.cacheWriteTokens += cacheWriteTokens;
        if (hasCost) {
          acc.estimatedCostUsd += costUsd;
          acc.costSamples += 1;
          if (costEstimated) acc.costEstimated = true;
          if (longContext) acc.longContextRequests += 1;
        }
      }
    }
  }

  const markIsolatedStmt = db.prepare('UPDATE quota_segments SET is_isolated = 1 WHERE id = ?');

  for (let k = 0; k < plans.length; k += 1) {
    const p = plans[k];
    if (!p.hasLedger) continue;
    const w = p.window;
    const acc = buckets[w.key];
    const usedFraction = clamp01(1 - (w.remainingFraction ?? 1));

    const applyIncremental = () => {
      acc.requestCount = p.ownRequests;
      acc.totalTokens = p.ownTokens;
      acc.inputTokens = p.ownInputTokens;
      acc.outputTokens = p.ownOutputTokens;
      acc.cacheReadTokens = p.ownCacheReadTokens;
      acc.cacheWriteTokens = p.ownCacheWriteTokens;
      acc.estimatedCostUsd = p.ownCostUsd;
      acc.costSamples = p.ownCostSamples;
      acc.costEstimated = p.ownCostEstimated;
      acc.longContextRequests = p.ownLongContext;
      acc.calibrationMode = 'incremental';
      acc.calibratedUsedFraction = p.calDeltaUsed;
      acc.calibratedCostUsd = p.calCostUsd;
      acc.calibratedTokens = p.calTokens;
      acc.calibratedSamples = p.calSamples;
    };

    if (p.isolated) {
      applyIncremental();
      continue;
    }

    // Two-tier self-healing guard: catches severe pre-upgrade/cross-account pollution (>2x) as early as 0.2%
    // (>=5 samples) and moderate pollution (>40%) once converged (>=1.5%, >=3 samples).
    if (
      usedFraction >= FRESH_ALIGN_FULL_THRESHOLD &&
      p.calDeltaUsed >= QUOTA_BUDGET_MIN_USED_FRACTION &&
      p.calSamples >= QUOTA_BUDGET_MIN_SAMPLES &&
      p.calCostUsd > 0 &&
      acc.costSamples > 0 &&
      acc.estimatedCostUsd > 0
    ) {
      const fullEst = acc.estimatedCostUsd / usedFraction;
      const incEst = p.calCostUsd / p.calDeltaUsed;
      const ratio = incEst > 0 ? fullEst / incEst : 1;
      const severeMismatch =
        p.calSamples >= SELF_HEAL_SEVERE_MIN_SAMPLES &&
        (ratio > SELF_HEAL_SEVERE_RATIO || ratio < 1 / SELF_HEAL_SEVERE_RATIO);
      const moderateMismatch =
        p.calDeltaUsed >= QUOTA_BUDGET_STABLE_USED_FRACTION &&
        (ratio > SELF_HEAL_MAX_RATIO || ratio < 1 / SELF_HEAL_MAX_RATIO);
      if (severeMismatch || moderateMismatch) {
        applyIncremental();
        if (p.activeSegId > 0) {
          try {
            markIsolatedStmt.run(p.activeSegId);
          } catch {}
        }
        continue;
      }
    }

    // Clean fresh window (<5% used): strictly align calibration to the latest fresh (force=true) snapshot
    // so cached poll responses cannot inflate small-drop projections.
    if (usedFraction < FRESH_ALIGN_FULL_THRESHOLD) {
      acc.calibrationMode = 'full';
      if (p.freshFullUsedFraction !== null) {
        acc.calibratedUsedFraction = p.freshFullUsedFraction;
        acc.calibratedCostUsd = p.freshFullCostUsd;
        acc.calibratedTokens = p.freshFullTokens;
        acc.calibratedSamples = p.freshFullSamples;
      } else {
        acc.calibratedUsedFraction = 0;
        acc.calibratedCostUsd = 0;
        acc.calibratedTokens = 0;
        acc.calibratedSamples = 0;
      }
    }
  }

  return {
    buckets,
    scannedDbCount,
    updatedAtMs: nowMs,
  };
}
