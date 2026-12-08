import {
  MONITOR_MAX_SANE_STREAM_SEC,
  MONITOR_MAX_SANE_TTFT_SEC,
  MONITOR_MIN_RATE_STREAM_SEC,
} from '../../shared/features/monitor.ts';
import type { ModelSpeedBaselines, SpeedBaselinePoint } from '../../shared/features/telemetry.ts';
import { DAY_MS, type LocalSqliteDb } from './schema.ts';

export const SPEED_BASELINE_24H_MS = DAY_MS;
export const SPEED_BASELINE_7D_MS = 7 * DAY_MS;
export const SPEED_BASELINE_30D_MS = 30 * DAY_MS;
export const SPEED_BASELINE_MIN_24H_SAMPLES = 3;
export const SPEED_BASELINE_MIN_AGG_SAMPLES = 5;

const CACHE_VALID_EXPR = '(input_tokens + cache_read_tokens + cache_write_tokens) > 0';

function buildWindowSelectSql(prefix: string, hasCutoff: boolean): string {
  const tsCond = hasCutoff ? 'ts_ms >= ? AND ' : '';
  return [
    `COALESCE(SUM(CASE WHEN ${tsCond}tps IS NOT NULL AND stream_sec >= ? AND stream_sec <= ? AND output_tokens > 0 THEN output_tokens ELSE 0 END), 0) AS ${prefix}_out`,
    `COALESCE(SUM(CASE WHEN ${tsCond}tps IS NOT NULL AND stream_sec >= ? AND stream_sec <= ? AND output_tokens > 0 THEN stream_sec ELSE 0 END), 0) AS ${prefix}_sec`,
    `COALESCE(SUM(CASE WHEN ${tsCond}tps IS NOT NULL AND stream_sec >= ? AND stream_sec <= ? AND output_tokens > 0 THEN 1 ELSE 0 END), 0) AS ${prefix}_rate_n`,
    `COALESCE(SUM(CASE WHEN ${tsCond}ttft_sec IS NOT NULL AND ttft_sec >= 0 AND ttft_sec <= ? THEN ttft_sec ELSE 0 END), 0) AS ${prefix}_ttft_sum`,
    `COALESCE(SUM(CASE WHEN ${tsCond}ttft_sec IS NOT NULL AND ttft_sec >= 0 AND ttft_sec <= ? THEN 1 ELSE 0 END), 0) AS ${prefix}_ttft_n`,
    `COALESCE(SUM(CASE WHEN ${tsCond}${CACHE_VALID_EXPR} THEN cache_read_tokens ELSE 0 END), 0) AS ${prefix}_cache_read`,
    `COALESCE(SUM(CASE WHEN ${tsCond}${CACHE_VALID_EXPR} THEN (input_tokens + cache_read_tokens + cache_write_tokens) ELSE 0 END), 0) AS ${prefix}_cache_prompt`,
    `COALESCE(SUM(CASE WHEN ${tsCond}${CACHE_VALID_EXPR} THEN 1 ELSE 0 END), 0) AS ${prefix}_cache_n`,
  ].join(',\n        ');
}

function pushWindowParams(params: unknown[], cutoffMs: number | null): void {
  const pushTs = () => {
    if (cutoffMs !== null) params.push(cutoffMs);
  };
  for (let i = 0; i < 3; i += 1) {
    pushTs();
    params.push(MONITOR_MIN_RATE_STREAM_SEC, MONITOR_MAX_SANE_STREAM_SEC);
  }
  for (let i = 0; i < 2; i += 1) {
    pushTs();
    params.push(MONITOR_MAX_SANE_TTFT_SEC);
  }
  for (let i = 0; i < 3; i += 1) {
    pushTs();
  }
}

function toBaselinePoint(
  outSum: number,
  secSum: number,
  rateSamples: number,
  ttftSum: number,
  ttftSamples: number,
  cacheReadSum: number,
  cachePromptSum: number,
  cacheSamples: number,
  minSamples: number
): SpeedBaselinePoint | undefined {
  const avgTps =
    rateSamples >= minSamples && secSum > 0 && Number.isFinite(outSum / secSum)
      ? outSum / secSum
      : null;
  const avgTtftSec =
    ttftSamples >= minSamples && Number.isFinite(ttftSum / ttftSamples)
      ? ttftSum / ttftSamples
      : null;
  const cacheHitRate =
    cacheSamples >= minSamples &&
    cachePromptSum > 0 &&
    Number.isFinite(cacheReadSum / cachePromptSum)
      ? Math.min(1, Math.max(0, cacheReadSum / cachePromptSum))
      : null;
  if (avgTps === null && avgTtftSec === null && cacheHitRate === null) return undefined;
  return {
    avgTps,
    avgTtftSec,
    rateSamples,
    ttftSamples,
    cacheHitRate,
    cacheSamples,
  };
}

/**
 * Queries same-model historical speed, TTFT, and cache hit baselines (trailing 24h, 7d, 30d, and
 * all-time) from usage_events in a single indexed pass while excluding the active conversation.
 */
export function queryModelSpeedBaselinesSql(
  db: LocalSqliteDb,
  rawModels: readonly string[],
  excludeCascadeId: string,
  nowMs = Date.now()
): Record<string, ModelSpeedBaselines> {
  const models: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawModels) {
    const m = String(raw || '').trim();
    if (!m || m === 'Unknown' || seen.has(m)) continue;
    seen.add(m);
    models.push(m);
  }
  if (models.length === 0) return {};

  const excludeCid = String(excludeCascadeId || '').trim().toLowerCase();
  const cutoff24hMs = Math.max(0, nowMs - SPEED_BASELINE_24H_MS);
  const cutoff7dMs = Math.max(0, nowMs - SPEED_BASELINE_7D_MS);
  const cutoff30dMs = Math.max(0, nowMs - SPEED_BASELINE_30D_MS);
  const placeholders = models.map(() => '?').join(',');
  const out: Record<string, ModelSpeedBaselines> = {};

  const params: unknown[] = [];
  pushWindowParams(params, null);
  pushWindowParams(params, cutoff30dMs);
  pushWindowParams(params, cutoff7dMs);
  pushWindowParams(params, cutoff24hMs);
  params.push(excludeCid, ...models);

  const aggRows = db
    .prepare(
      `SELECT
        model_monitor AS model,
        ${buildWindowSelectSql('all', false)},
        ${buildWindowSelectSql('d30', true)},
        ${buildWindowSelectSql('d7', true)},
        ${buildWindowSelectSql('h24', true)}
       FROM usage_events
       WHERE in_monitor = 1
         AND cascade_id != ?
         AND model_monitor IN (${placeholders})
       GROUP BY model_monitor`
    )
    .all(...params);

  for (const r of aggRows) {
    const model = String(r.model || '');
    if (!model) continue;
    const h24 = toBaselinePoint(
      Number(r.h24_out || 0),
      Number(r.h24_sec || 0),
      Number(r.h24_rate_n || 0),
      Number(r.h24_ttft_sum || 0),
      Number(r.h24_ttft_n || 0),
      Number(r.h24_cache_read || 0),
      Number(r.h24_cache_prompt || 0),
      Number(r.h24_cache_n || 0),
      SPEED_BASELINE_MIN_24H_SAMPLES
    );
    const d7 = toBaselinePoint(
      Number(r.d7_out || 0),
      Number(r.d7_sec || 0),
      Number(r.d7_rate_n || 0),
      Number(r.d7_ttft_sum || 0),
      Number(r.d7_ttft_n || 0),
      Number(r.d7_cache_read || 0),
      Number(r.d7_cache_prompt || 0),
      Number(r.d7_cache_n || 0),
      SPEED_BASELINE_MIN_AGG_SAMPLES
    );
    const d30 = toBaselinePoint(
      Number(r.d30_out || 0),
      Number(r.d30_sec || 0),
      Number(r.d30_rate_n || 0),
      Number(r.d30_ttft_sum || 0),
      Number(r.d30_ttft_n || 0),
      Number(r.d30_cache_read || 0),
      Number(r.d30_cache_prompt || 0),
      Number(r.d30_cache_n || 0),
      SPEED_BASELINE_MIN_AGG_SAMPLES
    );
    const all = toBaselinePoint(
      Number(r.all_out || 0),
      Number(r.all_sec || 0),
      Number(r.all_rate_n || 0),
      Number(r.all_ttft_sum || 0),
      Number(r.all_ttft_n || 0),
      Number(r.all_cache_read || 0),
      Number(r.all_cache_prompt || 0),
      Number(r.all_cache_n || 0),
      SPEED_BASELINE_MIN_AGG_SAMPLES
    );
    if (h24 || d7 || d30 || all) {
      out[model] = {
        ...(h24 ? { h24 } : {}),
        ...(d7 ? { d7 } : {}),
        ...(d30 ? { d30 } : {}),
        ...(all ? { all } : {}),
      };
    }
  }

  return out;
}
