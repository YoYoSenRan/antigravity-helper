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

function toBaselinePoint(
  outSum: number,
  secSum: number,
  rateSamples: number,
  ttftSum: number,
  ttftSamples: number,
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
  if (avgTps === null && avgTtftSec === null) return undefined;
  return {
    avgTps,
    avgTtftSec,
    rateSamples,
    ttftSamples,
  };
}

/**
 * Queries same-model historical speed and TTFT baselines (trailing 24h, 7d, 30d, and all-time)
 * from usage_events in a single indexed pass while excluding the active conversation itself.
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

  const aggRows = db
    .prepare(
      `SELECT
        model_monitor AS model,
        COALESCE(SUM(CASE WHEN tps IS NOT NULL AND stream_sec >= ? AND stream_sec <= ? AND output_tokens > 0 THEN output_tokens ELSE 0 END), 0) AS all_out,
        COALESCE(SUM(CASE WHEN tps IS NOT NULL AND stream_sec >= ? AND stream_sec <= ? AND output_tokens > 0 THEN stream_sec ELSE 0 END), 0) AS all_sec,
        COALESCE(SUM(CASE WHEN tps IS NOT NULL AND stream_sec >= ? AND stream_sec <= ? AND output_tokens > 0 THEN 1 ELSE 0 END), 0) AS all_rate_n,
        COALESCE(SUM(CASE WHEN ttft_sec IS NOT NULL AND ttft_sec >= 0 AND ttft_sec <= ? THEN ttft_sec ELSE 0 END), 0) AS all_ttft_sum,
        COALESCE(SUM(CASE WHEN ttft_sec IS NOT NULL AND ttft_sec >= 0 AND ttft_sec <= ? THEN 1 ELSE 0 END), 0) AS all_ttft_n,
        COALESCE(SUM(CASE WHEN ts_ms >= ? AND tps IS NOT NULL AND stream_sec >= ? AND stream_sec <= ? AND output_tokens > 0 THEN output_tokens ELSE 0 END), 0) AS d30_out,
        COALESCE(SUM(CASE WHEN ts_ms >= ? AND tps IS NOT NULL AND stream_sec >= ? AND stream_sec <= ? AND output_tokens > 0 THEN stream_sec ELSE 0 END), 0) AS d30_sec,
        COALESCE(SUM(CASE WHEN ts_ms >= ? AND tps IS NOT NULL AND stream_sec >= ? AND stream_sec <= ? AND output_tokens > 0 THEN 1 ELSE 0 END), 0) AS d30_rate_n,
        COALESCE(SUM(CASE WHEN ts_ms >= ? AND ttft_sec IS NOT NULL AND ttft_sec >= 0 AND ttft_sec <= ? THEN ttft_sec ELSE 0 END), 0) AS d30_ttft_sum,
        COALESCE(SUM(CASE WHEN ts_ms >= ? AND ttft_sec IS NOT NULL AND ttft_sec >= 0 AND ttft_sec <= ? THEN 1 ELSE 0 END), 0) AS d30_ttft_n,
        COALESCE(SUM(CASE WHEN ts_ms >= ? AND tps IS NOT NULL AND stream_sec >= ? AND stream_sec <= ? AND output_tokens > 0 THEN output_tokens ELSE 0 END), 0) AS d7_out,
        COALESCE(SUM(CASE WHEN ts_ms >= ? AND tps IS NOT NULL AND stream_sec >= ? AND stream_sec <= ? AND output_tokens > 0 THEN stream_sec ELSE 0 END), 0) AS d7_sec,
        COALESCE(SUM(CASE WHEN ts_ms >= ? AND tps IS NOT NULL AND stream_sec >= ? AND stream_sec <= ? AND output_tokens > 0 THEN 1 ELSE 0 END), 0) AS d7_rate_n,
        COALESCE(SUM(CASE WHEN ts_ms >= ? AND ttft_sec IS NOT NULL AND ttft_sec >= 0 AND ttft_sec <= ? THEN ttft_sec ELSE 0 END), 0) AS d7_ttft_sum,
        COALESCE(SUM(CASE WHEN ts_ms >= ? AND ttft_sec IS NOT NULL AND ttft_sec >= 0 AND ttft_sec <= ? THEN 1 ELSE 0 END), 0) AS d7_ttft_n,
        COALESCE(SUM(CASE WHEN ts_ms >= ? AND tps IS NOT NULL AND stream_sec >= ? AND stream_sec <= ? AND output_tokens > 0 THEN output_tokens ELSE 0 END), 0) AS h24_out,
        COALESCE(SUM(CASE WHEN ts_ms >= ? AND tps IS NOT NULL AND stream_sec >= ? AND stream_sec <= ? AND output_tokens > 0 THEN stream_sec ELSE 0 END), 0) AS h24_sec,
        COALESCE(SUM(CASE WHEN ts_ms >= ? AND tps IS NOT NULL AND stream_sec >= ? AND stream_sec <= ? AND output_tokens > 0 THEN 1 ELSE 0 END), 0) AS h24_rate_n,
        COALESCE(SUM(CASE WHEN ts_ms >= ? AND ttft_sec IS NOT NULL AND ttft_sec >= 0 AND ttft_sec <= ? THEN ttft_sec ELSE 0 END), 0) AS h24_ttft_sum,
        COALESCE(SUM(CASE WHEN ts_ms >= ? AND ttft_sec IS NOT NULL AND ttft_sec >= 0 AND ttft_sec <= ? THEN 1 ELSE 0 END), 0) AS h24_ttft_n
       FROM usage_events
       WHERE in_monitor = 1
         AND cascade_id != ?
         AND model_monitor IN (${placeholders})
       GROUP BY model_monitor`
    )
    .all(
      MONITOR_MIN_RATE_STREAM_SEC,
      MONITOR_MAX_SANE_STREAM_SEC,
      MONITOR_MIN_RATE_STREAM_SEC,
      MONITOR_MAX_SANE_STREAM_SEC,
      MONITOR_MIN_RATE_STREAM_SEC,
      MONITOR_MAX_SANE_STREAM_SEC,
      MONITOR_MAX_SANE_TTFT_SEC,
      MONITOR_MAX_SANE_TTFT_SEC,
      cutoff30dMs,
      MONITOR_MIN_RATE_STREAM_SEC,
      MONITOR_MAX_SANE_STREAM_SEC,
      cutoff30dMs,
      MONITOR_MIN_RATE_STREAM_SEC,
      MONITOR_MAX_SANE_STREAM_SEC,
      cutoff30dMs,
      MONITOR_MIN_RATE_STREAM_SEC,
      MONITOR_MAX_SANE_STREAM_SEC,
      cutoff30dMs,
      MONITOR_MAX_SANE_TTFT_SEC,
      cutoff30dMs,
      MONITOR_MAX_SANE_TTFT_SEC,
      cutoff7dMs,
      MONITOR_MIN_RATE_STREAM_SEC,
      MONITOR_MAX_SANE_STREAM_SEC,
      cutoff7dMs,
      MONITOR_MIN_RATE_STREAM_SEC,
      MONITOR_MAX_SANE_STREAM_SEC,
      cutoff7dMs,
      MONITOR_MIN_RATE_STREAM_SEC,
      MONITOR_MAX_SANE_STREAM_SEC,
      cutoff7dMs,
      MONITOR_MAX_SANE_TTFT_SEC,
      cutoff7dMs,
      MONITOR_MAX_SANE_TTFT_SEC,
      cutoff24hMs,
      MONITOR_MIN_RATE_STREAM_SEC,
      MONITOR_MAX_SANE_STREAM_SEC,
      cutoff24hMs,
      MONITOR_MIN_RATE_STREAM_SEC,
      MONITOR_MAX_SANE_STREAM_SEC,
      cutoff24hMs,
      MONITOR_MIN_RATE_STREAM_SEC,
      MONITOR_MAX_SANE_STREAM_SEC,
      cutoff24hMs,
      MONITOR_MAX_SANE_TTFT_SEC,
      cutoff24hMs,
      MONITOR_MAX_SANE_TTFT_SEC,
      excludeCid,
      ...models
    );

  for (const r of aggRows) {
    const model = String(r.model || '');
    if (!model) continue;
    const h24 = toBaselinePoint(
      Number(r.h24_out || 0),
      Number(r.h24_sec || 0),
      Number(r.h24_rate_n || 0),
      Number(r.h24_ttft_sum || 0),
      Number(r.h24_ttft_n || 0),
      SPEED_BASELINE_MIN_24H_SAMPLES
    );
    const d7 = toBaselinePoint(
      Number(r.d7_out || 0),
      Number(r.d7_sec || 0),
      Number(r.d7_rate_n || 0),
      Number(r.d7_ttft_sum || 0),
      Number(r.d7_ttft_n || 0),
      SPEED_BASELINE_MIN_AGG_SAMPLES
    );
    const d30 = toBaselinePoint(
      Number(r.d30_out || 0),
      Number(r.d30_sec || 0),
      Number(r.d30_rate_n || 0),
      Number(r.d30_ttft_sum || 0),
      Number(r.d30_ttft_n || 0),
      SPEED_BASELINE_MIN_AGG_SAMPLES
    );
    const all = toBaselinePoint(
      Number(r.all_out || 0),
      Number(r.all_sec || 0),
      Number(r.all_rate_n || 0),
      Number(r.all_ttft_sum || 0),
      Number(r.all_ttft_n || 0),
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
