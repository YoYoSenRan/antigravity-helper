import {
  doesModelMatchQuotaPool,
  type QuotaUsageBucketStats,
  type QuotaUsageQueryWindow,
  type QuotaUsageSnapshot,
} from '../../shared/features/quota.ts';
import type { LocalSqliteDb } from './schema.ts';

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

/**
 * Aggregates multi-window, per-pool quota usage directly from the shared SQLite `usage_events`
 * index via `idx_ue_mon_ts` range scan, avoiding raw conversation DB rescans and large heap caches.
 */
export function queryQuotaUsageSql(
  db: LocalSqliteDb,
  windows: readonly QuotaUsageQueryWindow[],
  nowMs = Date.now()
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

  for (const row of stmt.iterate(minStartMs, maxEndMs)) {
    const tsMs = Number(row.ts_ms);
    if (!Number.isFinite(tsMs)) continue;
    const modelId = String(row.model_id || '');
    const modelMonitor = String(row.model_monitor || '');
    const inputTokens = Number(row.input_tokens) || 0;
    const outputTokens = Number(row.output_tokens) || 0;
    const cacheReadTokens = Number(row.cache_read_tokens) || 0;
    const cacheWriteTokens = Number(row.cache_write_tokens) || 0;
    const totalTokens = Number(row.total_tokens) || 0;
    const hasCost = row.cost_usd !== null && row.cost_usd !== undefined;
    const costUsd = hasCost ? Number(row.cost_usd) || 0 : 0;
    const costEstimated = Number(row.cost_estimated) === 1;
    const longContext = Number(row.long_context) === 1;

    for (let k = 0; k < windows.length; k += 1) {
      const w = windows[k];
      if (tsMs < w.startMs || tsMs > w.endMs) continue;
      if (!doesModelMatchQuotaPool(modelId, modelMonitor, w.pool)) continue;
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

  return {
    buckets,
    scannedDbCount,
    updatedAtMs: nowMs,
  };
}
