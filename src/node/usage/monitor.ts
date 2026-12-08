import { formatLocalDayKey } from '../../shared/features/home.ts';
import {
  getRangeWindowMs,
  MONITOR_DEFAULT_PAGE_SIZE,
  MONITOR_HEATMAP_DAYS,
  MONITOR_MAX_PAGE_SIZE,
  MONITOR_MAX_SANE_STREAM_SEC,
  MONITOR_MAX_SESSION_FACETS,
  MONITOR_MIN_RATE_STREAM_SEC,
  MONITOR_SPARKLINE_SAMPLES,
  normalizeMonitorRange,
  sweepMaxConcurrency,
  toRequestIntervalSpan,
  type MonitorConcurrencyMetrics,
  type MonitorHeatmapDay,
  type MonitorModelStat,
  type MonitorOverviewRequest,
  type MonitorOverviewResponse,
  type MonitorOverviewSnapshot,
  type MonitorRequestRow,
  type MonitorRequestsQuery,
  type MonitorRequestsResponse,
  type MonitorRequestsSnapshot,
  type MonitorSessionFacet,
  type MonitorSpeedPoint,
} from '../../shared/features/monitor.ts';
import { createUsageDbEngine } from './db.ts';
import { DAY_MS, type LocalSqliteDb } from './schema.ts';
import type { UsageStore } from './store.ts';

function computeMonitorConcurrencySql(
  db: LocalSqliteDb,
  rangeWhereSql: string,
  rangeParams: readonly unknown[],
  nowMs: number,
  extraJoinSql = ''
): MonitorConcurrencyMetrics {
  const cut1m = nowMs - 60_000;
  const cut5m = nowMs - 300_000;
  const spanLookbackMs = 300_000;

  const recentRows = db
    .prepare(
      `SELECT e.ts_ms, e.ttft_sec, e.stream_sec
       FROM usage_events e${extraJoinSql}
       WHERE (${rangeWhereSql}) AND e.ts_ms >= ? AND e.ts_ms <= ?`
    )
    .all(...rangeParams, cut5m, nowMs);

  let rpm1m = 0;
  let sqlActiveNow = 0;
  const recentSpans: Array<readonly [number, number]> = [];
  for (const r of recentRows) {
    const tsMs = Number(r.ts_ms || 0);
    const ttftSec = r.ttft_sec === null || r.ttft_sec === undefined ? null : Number(r.ttft_sec);
    const streamSec =
      r.stream_sec === null || r.stream_sec === undefined ? null : Number(r.stream_sec);
    const span = toRequestIntervalSpan(tsMs, ttftSec, streamSec);
    const [s, e] = span;
    if (s >= cut1m) rpm1m += 1;
    if (s <= nowMs && e >= nowMs - 3_000) sqlActiveNow += 1;
    if (e >= cut1m && s <= nowMs) recentSpans.push(span);
  }

  const peakConcurrency1m = Math.max(
    rpm1m > 0 ? 1 : 0,
    sqlActiveNow,
    sweepMaxConcurrency(recentSpans, cut1m, nowMs)
  );
  const rpm5mAvg = Number((recentRows.length / 5).toFixed(1));

  const topMins = db
    .prepare(
      `SELECT CAST(e.ts_ms / 60000 AS INTEGER) AS m, COUNT(*) AS cnt
       FROM usage_events e${extraJoinSql}
       WHERE ${rangeWhereSql}
       GROUP BY m
       ORDER BY cnt DESC
       LIMIT 3`
    )
    .all(...rangeParams);

  const peakRpm = topMins.length > 0 ? Number(topMins[0].cnt || 0) : 0;
  let peakConcurrency = peakConcurrency1m;
  for (const row of topMins) {
    const minStart = Number(row.m || 0) * 60_000;
    const minEnd = minStart + 60_000;
    const winRows = db
      .prepare(
        `SELECT e.ts_ms, e.ttft_sec, e.stream_sec
         FROM usage_events e${extraJoinSql}
         WHERE (${rangeWhereSql}) AND e.ts_ms >= ? AND e.ts_ms <= ?`
      )
      .all(...rangeParams, minStart - spanLookbackMs, minEnd);
    const spans = winRows.map((r) =>
      toRequestIntervalSpan(
        Number(r.ts_ms || 0),
        r.ttft_sec === null || r.ttft_sec === undefined ? null : Number(r.ttft_sec),
        r.stream_sec === null || r.stream_sec === undefined ? null : Number(r.stream_sec)
      )
    );
    const p = sweepMaxConcurrency(spans, minStart, minEnd);
    if (p > peakConcurrency) peakConcurrency = p;
  }

  return {
    rpm1m,
    rpm5mAvg,
    activeNow: sqlActiveNow,
    peakConcurrency1m,
    peakRpm: Math.max(peakRpm, rpm1m),
    peakConcurrency: Math.max(peakConcurrency, peakRpm > 0 ? 1 : 0),
  };
}

export function queryMonitorRequestsSql(
  db: LocalSqliteDb,
  query: MonitorRequestsQuery = {},
  nowMs = Date.now()
): MonitorRequestsSnapshot {
  const range = query.range ? normalizeMonitorRange(query.range) : 'all';
  const { startMs } = getRangeWindowMs(range, nowMs);
  const modelFilter =
    typeof query.model === 'string' && query.model.trim() && query.model !== 'all'
      ? query.model.trim()
      : '';
  const cascadeFilter =
    typeof query.cascadeId === 'string' && query.cascadeId.trim() && query.cascadeId !== 'all'
      ? query.cascadeId.trim().toLowerCase()
      : '';
  const dropOnly = Boolean(query.dropOnly);
  const errorOnly = Boolean(query.errorOnly);
  const search = typeof query.search === 'string' ? query.search.trim().toLowerCase() : '';
  const sessionTitles =
    query.sessionTitles && typeof query.sessionTitles === 'object' ? query.sessionTitles : null;

  const rawPageSize = Number(query.pageSize);
  const pageSize =
    Number.isInteger(rawPageSize) && rawPageSize >= 10
      ? Math.min(MONITOR_MAX_PAGE_SIZE, rawPageSize)
      : MONITOR_DEFAULT_PAGE_SIZE;

  const totalDropCountAll = Number(
    db
      .prepare('SELECT COUNT(*) AS cnt FROM usage_events WHERE in_monitor = 1 AND cache_drop = 1')
      .get()?.cnt || 0
  );

  const models = db
    .prepare(
      "SELECT DISTINCT model_monitor AS m FROM usage_events WHERE in_monitor = 1 AND model_monitor != ''"
    )
    .all()
    .map((r) => String(r.m || ''))
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));

  // Stream per-conversation counts over covering partial index idx_ue_mon_conv, then join small file_cursors in JS.
  const cursorMetaMap = new Map<string, { fallbackTitle: string; lastActiveMs: number }>();
  for (const c of db
    .prepare('SELECT cascade_id, fallback_title, last_active_ms FROM file_cursors')
    .all()) {
    const cid = String(c.cascade_id || '');
    if (!cid) continue;
    cursorMetaMap.set(cid, {
      fallbackTitle: String(c.fallback_title || ''),
      lastActiveMs: Number(c.last_active_ms || 0),
    });
  }

  const sessionAggRows = db
    .prepare(
      `SELECT cascade_id, COUNT(*) AS req_cnt, COALESCE(SUM(cache_drop), 0) AS drop_cnt
       FROM usage_events
       WHERE in_monitor = 1
       GROUP BY cascade_id`
    )
    .all();

  const joinedSessions: MonitorSessionFacet[] = [];
  for (const r of sessionAggRows) {
    const cascadeId = String(r.cascade_id || '');
    const meta = cursorMetaMap.get(cascadeId);
    if (!meta) continue;
    joinedSessions.push({
      cascadeId,
      fallbackTitle: meta.fallbackTitle,
      requestCount: Number(r.req_cnt || 0),
      dropCount: Number(r.drop_cnt || 0),
      lastActiveMs: meta.lastActiveMs,
    });
  }
  joinedSessions.sort((a, b) => b.lastActiveMs - a.lastActiveMs);

  const conversationCount = joinedSessions.length;
  const sessions: MonitorSessionFacet[] = joinedSessions.slice(0, MONITOR_MAX_SESSION_FACETS);

  const whereParts: string[] = ['e.in_monitor = 1'];
  const params: unknown[] = [];
  if (startMs !== null) {
    whereParts.push('e.ts_ms >= ?');
    params.push(startMs);
  }
  if (modelFilter) {
    whereParts.push('e.model_monitor = ?');
    params.push(modelFilter);
  }
  if (cascadeFilter) {
    whereParts.push('e.cascade_id = ?');
    params.push(cascadeFilter);
  }
  if (dropOnly) {
    whereParts.push('e.cache_drop = 1');
  }
  if (errorOnly) {
    whereParts.push('e.has_error = 1');
  }

  if (search) {
    const orParts: string[] = [
      'INSTR(e.model_monitor_lower, ?) > 0',
      'INSTR(e.model_id_lower, ?) > 0',
      'INSTR(e.cascade_id, ?) > 0',
      'INSTR(c.fallback_title_lower, ?) > 0',
    ];
    params.push(search, search, search, search);

    if (sessionTitles) {
      const matchedIds: string[] = [];
      for (const [cid, title] of Object.entries(sessionTitles)) {
        if (typeof title === 'string' && title.toLowerCase().includes(search)) {
          matchedIds.push(cid.toLowerCase());
        }
      }
      if (matchedIds.length > 0) {
        const ph = matchedIds.map(() => '?').join(',');
        orParts.push(`e.cascade_id IN (${ph})`);
        params.push(...matchedIds);
      }
    }
    if (search === '骤降' || search === 'drop') {
      orParts.push('e.cache_drop = 1');
    }
    if (search === '错误' || search === '失败' || search === 'error') {
      orParts.push('e.has_error = 1');
    }
    whereParts.push(`(${orParts.join(' OR ')})`);
  }

  const whereSql = whereParts.join(' AND ');
  const sumJoinSql = search ? ' JOIN file_cursors c ON c.cascade_id = e.cascade_id' : '';
  const sumRow = db
    .prepare(
      `SELECT
        COUNT(*) AS total_count,
        COALESCE(SUM(e.cache_drop), 0) AS drop_count,
        COALESCE(SUM(e.has_error), 0) AS error_count,
        COALESCE(SUM(e.total_tokens), 0) AS total_tokens,
        COALESCE(SUM(e.cache_read_tokens), 0) AS sum_cache_read,
        COALESCE(SUM(e.input_tokens + e.cache_read_tokens + e.cache_write_tokens), 0) AS sum_prompt,
        COALESCE(SUM(CASE WHEN e.tps IS NOT NULL AND e.stream_sec IS NOT NULL AND e.stream_sec >= ? THEN e.output_tokens ELSE 0 END), 0) AS sum_rate_out,
        COALESCE(SUM(CASE WHEN e.tps IS NOT NULL AND e.stream_sec IS NOT NULL AND e.stream_sec >= ? THEN e.stream_sec ELSE 0 END), 0) AS sum_rate_sec,
        COALESCE(SUM(CASE WHEN e.cost_usd IS NOT NULL THEN e.cost_usd ELSE 0 END), 0) AS cost_sum,
        COALESCE(SUM(CASE WHEN e.cost_usd IS NOT NULL THEN 1 ELSE 0 END), 0) AS cost_samples,
        COALESCE(MAX(CASE WHEN e.cost_usd IS NOT NULL THEN e.cost_estimated ELSE 0 END), 0) AS cost_estimated
       FROM usage_events e${sumJoinSql}
       WHERE ${whereSql}`
    )
    .get(MONITOR_MIN_RATE_STREAM_SEC, MONITOR_MIN_RATE_STREAM_SEC, ...params);

  const totalCount = Number(sumRow?.total_count || 0);
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const rawPage = Number(query.page);
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? Math.min(totalPages, rawPage) : 1;
  const offset = (page - 1) * pageSize;

  const pageRawRows = db
    .prepare(
      `SELECT
         e.cascade_id, e.gen_idx, e.step_idx, e.ts_ms, e.model_id, e.model_monitor,
         e.input_tokens, e.output_tokens, e.response_output_tokens, e.thinking_output_tokens,
         e.cache_read_tokens, e.cache_write_tokens, e.hit_rate, e.prev_hit_rate, e.cache_drop,
         e.tps, e.ttft_sec, e.stream_sec, e.cost_usd, e.cost_estimated, e.long_context, e.has_error,
         c.fallback_title, c.is_subagent
       FROM usage_events e
       JOIN file_cursors c ON c.cascade_id = e.cascade_id
       WHERE ${whereSql}
       ORDER BY e.ts_ms DESC, e.gen_idx DESC, e.cascade_id ASC
       LIMIT ? OFFSET ?`
    )
    .all(...params, pageSize, offset);

  const rows: MonitorRequestRow[] = pageRawRows.map((r) => {
    const cascadeId = String(r.cascade_id || '');
    const genIdx = Number(r.gen_idx || 0);
    return {
      id: `${cascadeId}:${genIdx}`,
      cascadeId,
      fallbackTitle: String(r.fallback_title || ''),
      isSubagent: Number(r.is_subagent) === 1,
      genIdx,
      stepIdx: Number(r.step_idx || 0),
      timestampMs: Number(r.ts_ms || 0),
      modelId: String(r.model_id || ''),
      model: String(r.model_monitor || ''),
      inputTokens: Number(r.input_tokens || 0),
      outputTokens: Number(r.output_tokens || 0),
      responseOutputTokens: Number(r.response_output_tokens || 0),
      thinkingOutputTokens: Number(r.thinking_output_tokens || 0),
      cacheReadTokens: Number(r.cache_read_tokens || 0),
      cacheWriteTokens: Number(r.cache_write_tokens || 0),
      cacheHitRate: r.hit_rate === null || r.hit_rate === undefined ? null : Number(r.hit_rate),
      prevCacheHitRate:
        r.prev_hit_rate === null || r.prev_hit_rate === undefined ? null : Number(r.prev_hit_rate),
      cacheDrop: Number(r.cache_drop) === 1,
      tps: r.tps === null || r.tps === undefined ? null : Number(r.tps),
      ttftSec: r.ttft_sec === null || r.ttft_sec === undefined ? null : Number(r.ttft_sec),
      streamSec: r.stream_sec === null || r.stream_sec === undefined ? null : Number(r.stream_sec),
      costUsd: r.cost_usd === null || r.cost_usd === undefined ? null : Number(r.cost_usd),
      costEstimated: Number(r.cost_estimated) === 1,
      longContext: Number(r.long_context) === 1,
      hasError: Number(r.has_error) === 1,
    };
  });

  const sumRateOut = Number(sumRow?.sum_rate_out || 0);
  const sumRateSec = Number(sumRow?.sum_rate_sec || 0);
  const sumCacheRead = Number(sumRow?.sum_cache_read || 0);
  const sumPrompt = Number(sumRow?.sum_prompt || 0);
  const costSamples = Number(sumRow?.cost_samples || 0);

  const concurrency = computeMonitorConcurrencySql(db, whereSql, params, nowMs, sumJoinSql);

  return {
    syncedAtMs: nowMs,
    conversationCount,
    totalDropCountAll,
    page,
    pageSize,
    totalPages,
    rows,
    summary: {
      totalCount,
      dropCount: Number(sumRow?.drop_count || 0),
      errorCount: Number(sumRow?.error_count || 0),
      totalTokens: Number(sumRow?.total_tokens || 0),
      avgTps: sumRateSec > 0 ? sumRateOut / sumRateSec : null,
      avgCacheHitRate: sumPrompt > 0 ? sumCacheRead / sumPrompt : null,
      totalCostUsd: costSamples > 0 ? Number(sumRow?.cost_sum || 0) : null,
      costEstimated: Number(sumRow?.cost_estimated) === 1,
    },
    concurrency,
    models,
    sessions,
  };
}

export function queryMonitorOverviewSql(
  db: LocalSqliteDb,
  rangeInput: unknown = '7d',
  nowMs = Date.now()
): MonitorOverviewSnapshot {
  const range = normalizeMonitorRange(rangeInput);
  const { startMs, prevStartMs, prevEndMs } = getRangeWindowMs(range, nowMs);

  const rangeClause = startMs !== null ? 'in_monitor = 1 AND ts_ms >= ?' : 'in_monitor = 1';
  const rangeParams = startMs !== null ? [startMs] : [];

  // Single per-model aggregation pass replaces both sumRow and modelRows full scans; conv_cnt runs on covering idx_ue_mon_ts.
  const convCntRow = db
    .prepare(`SELECT COUNT(DISTINCT cascade_id) AS conv_cnt FROM usage_events WHERE ${rangeClause}`)
    .get(...rangeParams);

  const modelRows = db
    .prepare(
      `SELECT
        model_monitor AS model,
        COALESCE(SUM(total_tokens), 0) AS tokens,
        COALESCE(SUM(input_tokens), 0) AS input_tokens,
        COALESCE(SUM(output_tokens), 0) AS output_tokens,
        COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
        COALESCE(SUM(cache_write_tokens), 0) AS cache_write_tokens,
        COUNT(*) AS calls,
        COALESCE(SUM(has_error), 0) AS errors,
        COALESCE(SUM(cache_drop), 0) AS drop_count,
        COALESCE(SUM(CASE WHEN tps IS NOT NULL AND stream_sec >= ? AND stream_sec <= ? AND output_tokens > 0 THEN output_tokens ELSE 0 END), 0) AS sum_out,
        COALESCE(SUM(CASE WHEN tps IS NOT NULL AND stream_sec >= ? AND stream_sec <= ? AND output_tokens > 0 THEN stream_sec ELSE 0 END), 0) AS sum_sec,
        MAX(CASE WHEN tps IS NOT NULL AND stream_sec >= ? AND stream_sec <= ? AND output_tokens > 0 THEN tps ELSE NULL END) AS peak_tps,
        COALESCE(SUM(CASE WHEN cost_usd IS NOT NULL THEN cost_usd ELSE 0 END), 0) AS cost_sum,
        COALESCE(SUM(CASE WHEN cost_usd IS NOT NULL THEN 1 ELSE 0 END), 0) AS cost_samples,
        COALESCE(MAX(CASE WHEN cost_usd IS NOT NULL THEN cost_estimated ELSE 0 END), 0) AS cost_estimated,
        COALESCE(MAX(CASE WHEN cache_drop = 1 THEN input_tokens ELSE 0 END), 0) AS max_drop_input,
        MAX(CASE WHEN cache_drop = 1 AND cost_usd IS NOT NULL THEN cost_usd ELSE NULL END) AS max_drop_cost
       FROM usage_events
       WHERE ${rangeClause}
       GROUP BY model_monitor
       ORDER BY tokens DESC`
    )
    .all(
      MONITOR_MIN_RATE_STREAM_SEC,
      MONITOR_MAX_SANE_STREAM_SEC,
      MONITOR_MIN_RATE_STREAM_SEC,
      MONITOR_MAX_SANE_STREAM_SEC,
      MONITOR_MIN_RATE_STREAM_SEC,
      MONITOR_MAX_SANE_STREAM_SEC,
      ...rangeParams
    );

  let totalTokens = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let totalCalls = 0;
  let totalErrors = 0;
  let totalDropCount = 0;
  let accRateOut = 0;
  let accRateSec = 0;
  let peakTpsVal: number | null = null;
  let totalCostSum = 0;
  let totalCostSamples = 0;
  let totalCostEstimated = 0;
  let maxDropInput = 0;
  let maxDropCost: number | null = null;

  for (const r of modelRows) {
    totalTokens += Number(r.tokens || 0);
    inputTokens += Number(r.input_tokens || 0);
    outputTokens += Number(r.output_tokens || 0);
    cacheReadTokens += Number(r.cache_read_tokens || 0);
    cacheWriteTokens += Number(r.cache_write_tokens || 0);
    totalCalls += Number(r.calls || 0);
    totalErrors += Number(r.errors || 0);
    totalDropCount += Number(r.drop_count || 0);
    accRateOut += Number(r.sum_out || 0);
    accRateSec += Number(r.sum_sec || 0);
    if (r.peak_tps !== null && r.peak_tps !== undefined) {
      const p = Number(r.peak_tps);
      if (peakTpsVal === null || p > peakTpsVal) peakTpsVal = p;
    }
    totalCostSum += Number(r.cost_sum || 0);
    totalCostSamples += Number(r.cost_samples || 0);
    if (Number(r.cost_estimated) === 1) totalCostEstimated = 1;
    const di = Number(r.max_drop_input || 0);
    if (di > maxDropInput) maxDropInput = di;
    if (r.max_drop_cost !== null && r.max_drop_cost !== undefined) {
      const dc = Number(r.max_drop_cost);
      if (maxDropCost === null || dc > maxDropCost) maxDropCost = dc;
    }
  }

  const sumRow = {
    conv_cnt: Number(convCntRow?.conv_cnt || 0),
    calls: totalCalls,
    errors: totalErrors,
    drop_count: totalDropCount,
    sum_rate_out: accRateOut,
    sum_rate_sec: accRateSec,
    peak_tps: peakTpsVal,
    cost_sum: totalCostSum,
    cost_samples: totalCostSamples,
    cost_estimated: totalCostEstimated,
    max_drop_input: maxDropInput,
    max_drop_cost: maxDropCost,
  };

  let prevTokens = 0;
  if (prevStartMs !== null && prevEndMs !== null) {
    const prevRow = db
      .prepare(
        'SELECT COALESCE(SUM(total_tokens), 0) AS tok FROM usage_events WHERE in_monitor = 1 AND ts_ms >= ? AND ts_ms < ?'
      )
      .get(prevStartMs, prevEndMs);
    prevTokens = Number(prevRow?.tok || 0);
  }

  // Merge active spans in O(1) memory via sorted streaming iteration.
  let activeSec = 0;
  let hasCur = false;
  let curStart = 0;
  let curEnd = 0;
  const spanStmt = db.prepare(
    `SELECT ts_ms, monitor_dur_sec FROM usage_events
     WHERE ${rangeClause} AND monitor_dur_sec > 0 AND ts_ms > 0
     ORDER BY ts_ms ASC`
  );
  for (const r of spanStmt.iterate(...rangeParams)) {
    const s = Number(r.ts_ms) / 1000;
    const e = s + Number(r.monitor_dur_sec);
    if (!hasCur) {
      hasCur = true;
      curStart = s;
      curEnd = e;
    } else if (s <= curEnd) {
      if (e > curEnd) curEnd = e;
    } else {
      activeSec += Math.max(0, curEnd - curStart);
      curStart = s;
      curEnd = e;
    }
  }
  if (hasCur) {
    activeSec += Math.max(0, curEnd - curStart);
  }

  // 84-day heatmap anchored to local calendar midnight (DST-safe).
  const nowDate = new Date(nowMs);
  const heatmapStartDate = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate() - (MONITOR_HEATMAP_DAYS - 1)
  );
  const heatmapStartMs = heatmapStartDate.getTime();

  const dayRows = db
    .prepare(
      `SELECT day_key, COALESCE(SUM(total_tokens), 0) AS tokens, COUNT(*) AS calls,
              COALESCE(SUM(CASE WHEN cost_usd IS NOT NULL THEN cost_usd ELSE 0 END), 0) AS cost_usd
       FROM usage_events
       WHERE in_monitor = 1 AND ts_ms >= ?
       GROUP BY day_key`
    )
    .all(heatmapStartMs);
  const dayBuckets = new Map<string, { tokens: number; calls: number; costUsd: number }>();
  let maxDayTokens = 0;
  for (const r of dayRows) {
    const dk = String(r.day_key || '');
    const tokens = Number(r.tokens || 0);
    if (tokens > maxDayTokens) maxDayTokens = tokens;
    dayBuckets.set(dk, {
      tokens,
      calls: Number(r.calls || 0),
      costUsd: Number(r.cost_usd || 0),
    });
  }

  const heatmap: MonitorHeatmapDay[] = [];
  for (let i = 0; i < MONITOR_HEATMAP_DAYS; i += 1) {
    const dayDate = new Date(
      heatmapStartDate.getFullYear(),
      heatmapStartDate.getMonth(),
      heatmapStartDate.getDate() + i
    );
    const dayKey = formatLocalDayKey(dayDate.getTime());
    const b = dayBuckets.get(dayKey);
    const tokens = b?.tokens ?? 0;
    let level: 0 | 1 | 2 | 3 | 4 = 0;
    if (tokens > 0 && maxDayTokens > 0) {
      const ratio = tokens / maxDayTokens;
      if (ratio >= 0.72) level = 4;
      else if (ratio >= 0.45) level = 3;
      else if (ratio >= 0.2) level = 2;
      else level = 1;
    }
    heatmap.push({
      dayKey,
      tokens,
      calls: b?.calls ?? 0,
      costUsd: b?.costUsd ?? 0,
      level,
    });
  }

  const promptSum = inputTokens + cacheReadTokens + cacheWriteTokens;

  const models: MonitorModelStat[] = modelRows.map((r) => {
    const mTokens = Number(r.tokens || 0);
    const mSumOut = Number(r.sum_out || 0);
    const mSumSec = Number(r.sum_sec || 0);
    const mSumCR = Number(r.cache_read_tokens || 0);
    const mSumPrompt =
      Number(r.input_tokens || 0) + mSumCR + Number(r.cache_write_tokens || 0);
    const mCostSamples = Number(r.cost_samples || 0);
    return {
      model: String(r.model || ''),
      tokens: mTokens,
      calls: Number(r.calls || 0),
      errors: Number(r.errors || 0),
      dropCount: Number(r.drop_count || 0),
      sharePct: totalTokens > 0 ? Math.round((mTokens / totalTokens) * 100) : 0,
      avgTps: mSumSec > 0 ? mSumOut / mSumSec : null,
      avgCacheHitRate: mSumPrompt > 0 ? mSumCR / mSumPrompt : null,
      costUsd: mCostSamples > 0 ? Number(r.cost_sum || 0) : null,
      costEstimated: Number(r.cost_estimated) === 1,
    };
  });

  const sparkRows = db
    .prepare(
      `SELECT ts_ms, tps, model_monitor
       FROM usage_events
       WHERE ${rangeClause} AND tps IS NOT NULL AND tps > 0
       ORDER BY ts_ms DESC, gen_idx DESC, cascade_id ASC
       LIMIT ?`
    )
    .all(...rangeParams, MONITOR_SPARKLINE_SAMPLES);
  const sparkline: MonitorSpeedPoint[] = sparkRows
    .map((r) => ({
      ts: Number(r.ts_ms || 0),
      tps: Number(r.tps || 0),
      model: String(r.model_monitor || ''),
    }))
    .reverse();

  const sumRateOut = Number(sumRow?.sum_rate_out || 0);
  const sumRateSec = Number(sumRow?.sum_rate_sec || 0);
  const costSamples = Number(sumRow?.cost_samples || 0);
  const dropCount = Number(sumRow?.drop_count || 0);
  const tokenDeltaPct =
    prevTokens > 0 && range !== 'all'
      ? Math.round(((totalTokens - prevTokens) / prevTokens) * 100)
      : null;

  const ovWhereSql = startMs !== null ? 'e.in_monitor = 1 AND e.ts_ms >= ?' : 'e.in_monitor = 1';
  const concurrency = computeMonitorConcurrencySql(db, ovWhereSql, rangeParams, nowMs);

  return {
    syncedAtMs: nowMs,
    range,
    conversationCount: Number(sumRow?.conv_cnt || 0),
    summary: {
      totalTokens,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      calls: Number(sumRow?.calls || 0),
      errors: Number(sumRow?.errors || 0),
      dropCount,
      avgCacheHitRate: promptSum > 0 ? cacheReadTokens / promptSum : null,
      avgTps: sumRateSec > 0 ? sumRateOut / sumRateSec : null,
      peakTps:
        sumRow?.peak_tps === null || sumRow?.peak_tps === undefined
          ? null
          : Number(sumRow.peak_tps),
      costUsd: costSamples > 0 ? Number(sumRow?.cost_sum || 0) : null,
      costEstimated: Number(sumRow?.cost_estimated) === 1,
      activeSec,
      tokenDeltaPct,
    },
    worstDrop: {
      count: dropCount,
      maxRecomputedInput: Number(sumRow?.max_drop_input || 0),
      maxDropCostUsd:
        sumRow?.max_drop_cost === null || sumRow?.max_drop_cost === undefined
          ? null
          : Number(sumRow.max_drop_cost),
    },
    heatmap,
    sparkline,
    models,
    concurrency,
  };
}

export interface MonitorDataReaderOptions {
  idleEvictMs?: number;
  store?: UsageStore;
  legacyJsonFiles?: readonly string[];
}

export interface MonitorDataReader {
  queryRequests(
    query: (MonitorRequestsQuery & { force?: boolean }) | undefined,
    conversationsDir: string,
    cacheFile?: string,
    nowMs?: number
  ): Promise<MonitorRequestsResponse>;
  getOverview(
    req: (MonitorOverviewRequest & { force?: boolean }) | undefined,
    conversationsDir: string,
    cacheFile?: string,
    nowMs?: number
  ): Promise<MonitorOverviewResponse>;
  clear(): void;
}

/**
 * Creates a SQLite-backed monitor data reader backed by the shared incremental usage store.
 * Preserves full API compatibility while pushing filtering, aggregation, and pagination into SQL.
 */
export function createMonitorDataReader(options?: MonitorDataReaderOptions): MonitorDataReader {
  if (options?.store) {
    const sharedStore = options.store;
    return {
      queryRequests(query, conversationsDir, cacheFile, nowMs) {
        return sharedStore.queryMonitorRequests(query, conversationsDir, cacheFile, nowMs);
      },
      getOverview(req, conversationsDir, cacheFile, nowMs) {
        return sharedStore.getMonitorOverview(req, conversationsDir, cacheFile, nowMs);
      },
      clear() {
        // Shared store lifecycle is managed by its owner.
      },
    };
  }

  const engine = createUsageDbEngine({
    idleEvictMs: options?.idleEvictMs,
    legacyJsonFiles: options?.legacyJsonFiles,
  });

  return {
    async queryRequests(query, conversationsDir, cacheFile, nowMs = Date.now()) {
      const refresh = await engine.ensureRefreshed(conversationsDir, cacheFile, Boolean(query?.force));
      if (!refresh.ok || !refresh.db) {
        return { ok: false, snapshot: null, error: refresh.error };
      }
      const snapshot = queryMonitorRequestsSql(refresh.db, query, nowMs);
      try {
        refresh.db.exec('PRAGMA shrink_memory;');
      } catch {}
      return { ok: true, snapshot };
    },
    async getOverview(req, conversationsDir, cacheFile, nowMs = Date.now()) {
      const refresh = await engine.ensureRefreshed(conversationsDir, cacheFile, Boolean(req?.force));
      if (!refresh.ok || !refresh.db) {
        return { ok: false, snapshot: null, error: refresh.error };
      }
      const snapshot = queryMonitorOverviewSql(refresh.db, req?.range, nowMs);
      try {
        refresh.db.exec('PRAGMA shrink_memory;');
      } catch {}
      return { ok: true, snapshot };
    },
    clear() {
      engine.clear();
    },
  };
}
