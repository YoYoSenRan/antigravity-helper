import {
  MONITOR_MAX_SANE_STREAM_SEC,
  MONITOR_MAX_SANE_TTFT_SEC,
  MONITOR_MIN_RATE_STREAM_SEC,
} from '../../shared/features/monitor.ts';
import type {
  ModelSpeedBaselines,
  SpeedBaselinePoint,
  SpeedTrendPoint,
} from '../../shared/features/telemetry.ts';
import { DAY_MS, type LocalSqliteDb } from './schema.ts';

export const SPEED_BASELINE_24H_MS = DAY_MS;
export const SPEED_BASELINE_7D_MS = 7 * DAY_MS;
export const SPEED_BASELINE_30D_MS = 30 * DAY_MS;
export const SPEED_BASELINE_MIN_24H_SAMPLES = 3;
export const SPEED_BASELINE_MIN_AGG_SAMPLES = 5;

const TREND_15M_MS = 15 * 60_000;
const TREND_6H_MS = 6 * 3_600_000;
const MAX_TREND_POINTS = 24;

interface RawTrendBucket {
  bkt: number;
  maxTs: number;
  outSum: number;
  secSum: number;
  n: number;
}

function mergeTrendBuckets(
  rows: readonly RawTrendBucket[],
  groupKey: (row: RawTrendBucket, idx: number) => number
): RawTrendBucket[] {
  const out: RawTrendBucket[] = [];
  let curKey = Number.NaN;
  let cur: RawTrendBucket | null = null;
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i]!;
    const k = groupKey(r, i);
    if (!cur || k !== curKey) {
      curKey = k;
      cur = { bkt: k, maxTs: r.maxTs, outSum: r.outSum, secSum: r.secSum, n: r.n };
      out.push(cur);
    } else {
      if (r.maxTs > cur.maxTs) cur.maxTs = r.maxTs;
      cur.outSum += r.outSum;
      cur.secSum += r.secSum;
      cur.n += r.n;
    }
  }
  return out;
}

function finalizeTrendPoints(rows: readonly RawTrendBucket[]): SpeedTrendPoint[] | undefined {
  const valid = rows.filter((r) => r.secSum > 0 && r.outSum > 0 && r.n > 0);
  if (valid.length < 2) return undefined;
  const reduced =
    valid.length > MAX_TREND_POINTS
      ? mergeTrendBuckets(valid, (_r, idx) => Math.floor((idx * MAX_TREND_POINTS) / valid.length))
      : valid;
  const pts: SpeedTrendPoint[] = [];
  for (let i = 0; i < reduced.length; i += 1) {
    const r = reduced[i]!;
    const tps = r.outSum / r.secSum;
    if (!Number.isFinite(tps) || tps <= 0) continue;
    pts.push({
      tsMs: r.maxTs,
      tps: Math.round(tps * 10) / 10,
      n: r.n,
    });
  }
  return pts.length >= 2 ? pts : undefined;
}

function queryModelTrendBuckets(
  db: LocalSqliteDb,
  models: readonly string[],
  bucketMs: number,
  tzOffsetMs: number,
  cutoffMs: number | null
): Map<string, RawTrendBucket[]> {
  const placeholders = models.map(() => '?').join(',');
  const params: unknown[] = [tzOffsetMs, bucketMs, ...models];
  if (cutoffMs !== null) params.push(cutoffMs);
  params.push(MONITOR_MIN_RATE_STREAM_SEC, MONITOR_MAX_SANE_STREAM_SEC);

  const rows = db
    .prepare(
      `SELECT
        model_monitor AS model,
        CAST((ts_ms + ?) / ? AS INTEGER) AS bkt,
        MAX(ts_ms) AS max_ts,
        SUM(output_tokens) AS out_sum,
        SUM(stream_sec) AS sec_sum,
        COUNT(*) AS n
       FROM usage_events
       WHERE in_monitor = 1
         AND model_monitor IN (${placeholders})
         ${cutoffMs !== null ? 'AND ts_ms >= ?' : ''}
         AND tps IS NOT NULL
         AND stream_sec >= ?
         AND stream_sec <= ?
         AND output_tokens > 0
       GROUP BY model_monitor, bkt
       ORDER BY model_monitor ASC, bkt ASC`
    )
    .all(...params);

  const map = new Map<string, RawTrendBucket[]>();
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i]!;
    const model = String(r.model || '');
    if (!model) continue;
    let list = map.get(model);
    if (!list) {
      list = [];
      map.set(model, list);
    }
    list.push({
      bkt: Number(r.bkt || 0),
      maxTs: Number(r.max_ts || 0),
      outSum: Number(r.out_sum || 0),
      secSum: Number(r.sec_sum || 0),
      n: Number(r.n || 0),
    });
  }
  return map;
}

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

  const baselineModels = Object.keys(out);
  if (baselineModels.length > 0) {
    const tzOffsetMs = -new Date(nowMs).getTimezoneOffset() * 60_000;
    const b15mMap = queryModelTrendBuckets(db, baselineModels, TREND_15M_MS, tzOffsetMs, cutoff24hMs);
    const b6hMap = queryModelTrendBuckets(db, baselineModels, TREND_6H_MS, tzOffsetMs, cutoff7dMs);
    const b1dMap = queryModelTrendBuckets(db, baselineModels, DAY_MS, tzOffsetMs, null);

    for (const model of baselineModels) {
      const entry = out[model];
      if (!entry) continue;
      const raw15m = b15mMap.get(model) ?? [];
      const raw1h = mergeTrendBuckets(raw15m, (r) => Math.floor(r.bkt / 4));
      const h24Rows = raw1h.length >= 4 ? raw1h : raw15m.length >= 2 ? raw15m : raw1h;
      const raw6h = b6hMap.get(model) ?? [];
      const d7Rows = raw6h.length >= 2 ? raw6h : h24Rows;
      const raw1dAll = b1dMap.get(model) ?? [];
      const raw1d30 = raw1dAll.filter((r) => r.maxTs >= cutoff30dMs);
      const d30Rows = raw1d30.length >= 2 ? raw1d30 : d7Rows;
      const allRows = raw1dAll.length >= 2 ? raw1dAll : d7Rows;

      if (entry.h24) {
        const trend = finalizeTrendPoints(h24Rows);
        if (trend) entry.h24.trend = trend;
      }
      if (entry.d7) {
        const trend = finalizeTrendPoints(d7Rows);
        if (trend) entry.d7.trend = trend;
      }
      if (entry.d30) {
        const trend = finalizeTrendPoints(d30Rows);
        if (trend) entry.d30.trend = trend;
      }
      if (entry.all) {
        const trend = finalizeTrendPoints(allRows);
        if (trend) entry.all.trend = trend;
      }
    }
  }

  return out;
}
