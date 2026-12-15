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

interface WindowStatsAcc {
  out: number;
  sec: number;
  rateN: number;
  ttftSum: number;
  ttftN: number;
  cacheRead: number;
  cachePrompt: number;
  cacheN: number;
}

function createWindowAcc(): WindowStatsAcc {
  return { out: 0, sec: 0, rateN: 0, ttftSum: 0, ttftN: 0, cacheRead: 0, cachePrompt: 0, cacheN: 0 };
}

function addGroupToWindowAcc(
  acc: WindowStatsAcc,
  rOut: number,
  rSec: number,
  rN: number,
  tSum: number,
  tN: number,
  cRead: number,
  cPrompt: number,
  cN: number
): void {
  acc.out += rOut;
  acc.sec += rSec;
  acc.rateN += rN;
  acc.ttftSum += tSum;
  acc.ttftN += tN;
  acc.cacheRead += cRead;
  acc.cachePrompt += cPrompt;
  acc.cacheN += cN;
}

function addTrendBucket(
  map: Map<number, RawTrendBucket>,
  bkt: number,
  maxTs: number,
  outSum: number,
  secSum: number,
  n: number
): void {
  const existing = map.get(bkt);
  if (existing) {
    if (maxTs > existing.maxTs) existing.maxTs = maxTs;
    existing.outSum += outSum;
    existing.secSum += secSum;
    existing.n += n;
  } else {
    map.set(bkt, { bkt, maxTs, outSum, secSum, n });
  }
}

function sortedBuckets(map: Map<number, RawTrendBucket>): RawTrendBucket[] {
  if (map.size === 0) return [];
  return Array.from(map.values()).sort((a, b) => a.bkt - b.bkt);
}

function toBaselinePoint(acc: WindowStatsAcc, minSamples: number): SpeedBaselinePoint | undefined {
  const avgTps =
    acc.rateN >= minSamples && acc.sec > 0 && Number.isFinite(acc.out / acc.sec)
      ? acc.out / acc.sec
      : null;
  const avgTtftSec =
    acc.ttftN >= minSamples && Number.isFinite(acc.ttftSum / acc.ttftN)
      ? acc.ttftSum / acc.ttftN
      : null;
  const cacheHitRate =
    acc.cacheN >= minSamples &&
    acc.cachePrompt > 0 &&
    Number.isFinite(acc.cacheRead / acc.cachePrompt)
      ? Math.min(1, Math.max(0, acc.cacheRead / acc.cachePrompt))
      : null;
  if (avgTps === null && avgTtftSec === null && cacheHitRate === null) return undefined;
  return {
    avgTps,
    avgTtftSec,
    rateSamples: acc.rateN,
    ttftSamples: acc.ttftN,
    cacheHitRate,
    cacheSamples: acc.cacheN,
  };
}

interface ModelBaselineAcc {
  accAll: WindowStatsAcc;
  acc30d: WindowStatsAcc;
  acc7d: WindowStatsAcc;
  acc24h: WindowStatsAcc;
  b15m: Map<number, RawTrendBucket>;
  b6h: Map<number, RawTrendBucket>;
  b1d: Map<number, RawTrendBucket>;
}

/**
 * Queries same-model historical speed, TTFT, cache hit baselines, and multi-dimension trend curves
 * (trailing 24h, 7d, 30d, and all-time) in ONE single SQLite C++ aggregation pass over
 * idx_ue_mon_model_ts, avoiding both multi-pass scans and per-row V8 marshaling overhead.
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
  const tzOffsetMs = -new Date(nowMs).getTimezoneOffset() * 60_000;
  const placeholders = models.map(() => '?').join(',');

  const rateCond = 'tps IS NOT NULL AND stream_sec >= ? AND stream_sec <= ? AND output_tokens > 0';
  const cacheCond = '(input_tokens + cache_read_tokens + cache_write_tokens) > 0';
  const rows = db
    .prepare(
      `SELECT
        model_monitor AS model,
        CASE WHEN cascade_id = ? THEN 1 ELSE 0 END AS is_excl,
        CASE
          WHEN ts_ms >= ? THEN 1
          WHEN ts_ms >= ? THEN 2
          WHEN ts_ms >= ? THEN 3
          ELSE 4
        END AS win,
        CASE
          WHEN ts_ms >= ? THEN CAST((ts_ms + ?) / ${TREND_15M_MS} AS INTEGER)
          WHEN ts_ms >= ? THEN CAST((ts_ms + ?) / ${TREND_6H_MS} AS INTEGER)
          ELSE CAST((ts_ms + ?) / ${DAY_MS} AS INTEGER)
        END AS bkt,
        MAX(CASE WHEN ${rateCond} THEN ts_ms ELSE 0 END) AS r_max_ts,
        COALESCE(SUM(CASE WHEN ${rateCond} THEN output_tokens ELSE 0 END), 0) AS r_out,
        COALESCE(SUM(CASE WHEN ${rateCond} THEN stream_sec ELSE 0 END), 0) AS r_sec,
        COALESCE(SUM(CASE WHEN ${rateCond} THEN 1 ELSE 0 END), 0) AS r_n,
        COALESCE(SUM(CASE WHEN ttft_sec IS NOT NULL AND ttft_sec >= 0 AND ttft_sec <= ? THEN ttft_sec ELSE 0 END), 0) AS t_sum,
        COALESCE(SUM(CASE WHEN ttft_sec IS NOT NULL AND ttft_sec >= 0 AND ttft_sec <= ? THEN 1 ELSE 0 END), 0) AS t_n,
        COALESCE(SUM(CASE WHEN ${cacheCond} THEN cache_read_tokens ELSE 0 END), 0) AS c_read,
        COALESCE(SUM(CASE WHEN ${cacheCond} THEN (input_tokens + cache_read_tokens + cache_write_tokens) ELSE 0 END), 0) AS c_prompt,
        COALESCE(SUM(CASE WHEN ${cacheCond} THEN 1 ELSE 0 END), 0) AS c_n
       FROM usage_events
       WHERE in_monitor = 1 AND model_monitor IN (${placeholders})
       GROUP BY model_monitor, is_excl, win, bkt`
    )
    .all(
      excludeCid,
      cutoff24hMs,
      cutoff7dMs,
      cutoff30dMs,
      cutoff24hMs,
      tzOffsetMs,
      cutoff7dMs,
      tzOffsetMs,
      tzOffsetMs,
      MONITOR_MIN_RATE_STREAM_SEC,
      MONITOR_MAX_SANE_STREAM_SEC,
      MONITOR_MIN_RATE_STREAM_SEC,
      MONITOR_MAX_SANE_STREAM_SEC,
      MONITOR_MIN_RATE_STREAM_SEC,
      MONITOR_MAX_SANE_STREAM_SEC,
      MONITOR_MIN_RATE_STREAM_SEC,
      MONITOR_MAX_SANE_STREAM_SEC,
      MONITOR_MAX_SANE_TTFT_SEC,
      MONITOR_MAX_SANE_TTFT_SEC,
      ...models
    );

  const byModel = new Map<string, ModelBaselineAcc>();
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i]!;
    const model = String(r.model || '');
    if (!model) continue;
    let mAcc = byModel.get(model);
    if (!mAcc) {
      mAcc = {
        accAll: createWindowAcc(),
        acc30d: createWindowAcc(),
        acc7d: createWindowAcc(),
        acc24h: createWindowAcc(),
        b15m: new Map(),
        b6h: new Map(),
        b1d: new Map(),
      };
      byModel.set(model, mAcc);
    }

    const isExcl = Number(r.is_excl || 0) === 1;
    const win = Number(r.win || 4);
    const bkt = Number(r.bkt || 0);
    const rMaxTs = Number(r.r_max_ts || 0);
    const rOut = Number(r.r_out || 0);
    const rSec = Number(r.r_sec || 0);
    const rN = Number(r.r_n || 0);

    if (rN > 0) {
      if (win === 1) {
        addTrendBucket(mAcc.b15m, bkt, rMaxTs, rOut, rSec, rN);
        addTrendBucket(mAcc.b6h, Math.floor(bkt / 24), rMaxTs, rOut, rSec, rN);
        addTrendBucket(mAcc.b1d, Math.floor(bkt / 96), rMaxTs, rOut, rSec, rN);
      } else if (win === 2) {
        addTrendBucket(mAcc.b6h, bkt, rMaxTs, rOut, rSec, rN);
        addTrendBucket(mAcc.b1d, Math.floor(bkt / 4), rMaxTs, rOut, rSec, rN);
      } else {
        addTrendBucket(mAcc.b1d, bkt, rMaxTs, rOut, rSec, rN);
      }
    }

    if (isExcl) continue;

    const tSum = Number(r.t_sum || 0);
    const tN = Number(r.t_n || 0);
    const cRead = Number(r.c_read || 0);
    const cPrompt = Number(r.c_prompt || 0);
    const cN = Number(r.c_n || 0);

    addGroupToWindowAcc(mAcc.accAll, rOut, rSec, rN, tSum, tN, cRead, cPrompt, cN);
    if (win <= 3) {
      addGroupToWindowAcc(mAcc.acc30d, rOut, rSec, rN, tSum, tN, cRead, cPrompt, cN);
      if (win <= 2) {
        addGroupToWindowAcc(mAcc.acc7d, rOut, rSec, rN, tSum, tN, cRead, cPrompt, cN);
        if (win === 1) {
          addGroupToWindowAcc(mAcc.acc24h, rOut, rSec, rN, tSum, tN, cRead, cPrompt, cN);
        }
      }
    }
  }

  const out: Record<string, ModelSpeedBaselines> = {};
  for (const [model, mAcc] of byModel) {
    const h24 = toBaselinePoint(mAcc.acc24h, SPEED_BASELINE_MIN_24H_SAMPLES);
    const d7 = toBaselinePoint(mAcc.acc7d, SPEED_BASELINE_MIN_AGG_SAMPLES);
    const d30 = toBaselinePoint(mAcc.acc30d, SPEED_BASELINE_MIN_AGG_SAMPLES);
    const all = toBaselinePoint(mAcc.accAll, SPEED_BASELINE_MIN_AGG_SAMPLES);
    if (!h24 && !d7 && !d30 && !all) continue;

    const entry: ModelSpeedBaselines = {
      ...(h24 ? { h24 } : {}),
      ...(d7 ? { d7 } : {}),
      ...(d30 ? { d30 } : {}),
      ...(all ? { all } : {}),
    };

    const raw15m = sortedBuckets(mAcc.b15m);
    const raw1h = mergeTrendBuckets(raw15m, (r) => Math.floor(r.bkt / 4));
    const h24Rows = raw1h.length >= 4 ? raw1h : raw15m.length >= 2 ? raw15m : raw1h;
    const raw6h = sortedBuckets(mAcc.b6h);
    const d7Rows = raw6h.length >= 2 ? raw6h : h24Rows;
    const raw1dAll = sortedBuckets(mAcc.b1d);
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

    out[model] = entry;
  }

  return out;
}
