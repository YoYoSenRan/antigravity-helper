import {
  computeRhythmBreakdown,
  distributeSpansByDayAndHour,
  formatLocalDayKey,
  HOME_CALENDAR_WEEKS,
  HOME_MODEL_HEALTH_SLOTS,
  HOME_SPARKLINE_DAYS,
  mergeActiveSpans,
  normalizeHomeRange,
  OUTSIDE_PROJECT_ID,
  parseLocalDayKey,
  resolveHomePersona,
  type HomeAnalyticsRequest,
  type HomeAnalyticsResponse,
  type HomeAnalyticsSnapshot,
  type HomeCalendarCell,
  type HomeCallOutcome,
  type HomeHourlyCell,
  type HomeModelStat,
  type HomePeriodComparison,
  type HomePeriodSummary,
  type HomeProjectSummary,
  type HomeSparklineData,
  type HomeTrendItem,
} from '../../shared/features/home.ts';
import { pad2 } from '../../shared/features/monitor.ts';
import { createUsageDbEngine } from './db.ts';
import type { LocalSqliteDb } from './schema.ts';
import type { UsageStore } from './store.ts';

function buildCalendarDayKeys(nowMs: number, weeks = HOME_CALENDAR_WEEKS): string[] {
  const today = new Date(nowMs);
  today.setHours(0, 0, 0, 0);
  const todayDowMon = (today.getDay() + 6) % 7;
  const thisWeekMon = new Date(today);
  thisWeekMon.setDate(today.getDate() - todayDowMon);
  const calStart = new Date(thisWeekMon);
  calStart.setDate(thisWeekMon.getDate() - (weeks - 1) * 7);

  const keys: string[] = [];
  for (const cur = new Date(calStart); cur <= today; cur.setDate(cur.getDate() + 1)) {
    keys.push(formatLocalDayKey(cur.getTime()));
  }
  return keys;
}

function buildTrailingDayKeys(endDate: Date, count: number): string[] {
  const keys: string[] = [];
  const start = new Date(endDate);
  start.setDate(endDate.getDate() - (count - 1));
  for (let i = 0; i < count; i += 1) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    keys.push(formatLocalDayKey(d.getTime()));
  }
  return keys;
}

export function queryHomeAnalyticsSql(
  db: LocalSqliteDb,
  req: HomeAnalyticsRequest | undefined,
  nowMs = Date.now()
): HomeAnalyticsSnapshot {
  const range = normalizeHomeRange(req?.range);
  const requestedProject =
    typeof req?.projectId === 'string' && req.projectId.trim() ? req.projectId.trim() : 'all';

  const today = new Date(nowMs);
  today.setHours(0, 0, 0, 0);
  const todayKey = formatLocalDayKey(today.getTime());

  let curStartKey: string | null = null;
  let prevStartKey: string | null = null;
  let prevEndKey: string | null = null;
  let trendDayKeys: string[] = [];
  let spanDays = 1;

  if (range === 'today') {
    curStartKey = todayKey;
    const yest = new Date(today);
    yest.setDate(today.getDate() - 1);
    const yKey = formatLocalDayKey(yest.getTime());
    prevStartKey = yKey;
    prevEndKey = yKey;
    spanDays = 1;
  } else if (range === '7d') {
    const keys = buildTrailingDayKeys(today, 7);
    curStartKey = keys[0];
    const prevEnd = new Date(today);
    prevEnd.setDate(today.getDate() - 7);
    const prevKeys = buildTrailingDayKeys(prevEnd, 7);
    prevStartKey = prevKeys[0];
    prevEndKey = prevKeys[prevKeys.length - 1];
    trendDayKeys = keys;
    spanDays = 7;
  } else if (range === '30d') {
    const keys = buildTrailingDayKeys(today, 30);
    curStartKey = keys[0];
    const prevEnd = new Date(today);
    prevEnd.setDate(today.getDate() - 30);
    const prevKeys = buildTrailingDayKeys(prevEnd, 30);
    prevStartKey = prevKeys[0];
    prevEndKey = prevKeys[prevKeys.length - 1];
    trendDayKeys = keys;
    spanDays = 30;
  } else {
    curStartKey = null;
    prevStartKey = null;
    prevEndKey = null;
    trendDayKeys = buildTrailingDayKeys(today, 30);
  }

  const inCurRange = (dk: string): boolean =>
    dk <= todayKey && (curStartKey === null || dk >= curStartKey);
  const inPrevRange = (dk: string): boolean =>
    prevStartKey !== null && prevEndKey !== null && dk >= prevStartKey && dk <= prevEndKey;

  // Load lightweight cursor lookup once (~tens of rows) to avoid 20k+ repeated PK joins.
  const cursorMap = new Map<string, { resolvedProjectId: string; sessionGroupKey: string }>();
  for (const r of db
    .prepare('SELECT cascade_id, resolved_project_id, session_group_key FROM file_cursors')
    .all()) {
    const cid = String(r.cascade_id || '');
    if (!cid) continue;
    cursorMap.set(cid, {
      resolvedProjectId: String(r.resolved_project_id || OUTSIDE_PROJECT_ID),
      sessionGroupKey: String(r.session_group_key || ''),
    });
  }

  // Single streaming pass ordered by idx_ue_home_day(in_home, day_key, cascade_id) — zero temp B-tree.
  // Feeds project totals, per-day aggregates, and current-range distinct session counts together.
  const dayConvRows = db
    .prepare(
      `SELECT
        e.day_key,
        e.cascade_id,
        COALESCE(SUM(e.total_tokens), 0) AS tokens,
        COALESCE(SUM(e.input_tokens), 0) AS input,
        COALESCE(SUM(e.output_tokens), 0) AS output,
        COALESCE(SUM(e.cache_read_tokens), 0) AS cache_read,
        COALESCE(SUM(e.cache_write_tokens), 0) AS cache_write,
        COUNT(*) AS calls,
        COALESCE(SUM(e.has_error), 0) AS errors
       FROM usage_events e
       WHERE e.in_home = 1 AND e.day_key <= ?
       GROUP BY e.day_key, e.cascade_id`
    )
    .all(todayKey);

  const projAccMap = new Map<
    string,
    {
      allTokens: number;
      allCalls: number;
      curTokens: number;
      curCalls: number;
      curSessionKeys: Set<string>;
    }
  >();

  for (const r of dayConvRows) {
    const cid = String(r.cascade_id || '');
    const meta = cursorMap.get(cid);
    if (!meta) continue;
    const dk = String(r.day_key || '');
    const tokens = Number(r.tokens || 0);
    const calls = Number(r.calls || 0);
    const pid = meta.resolvedProjectId;
    let pAcc = projAccMap.get(pid);
    if (!pAcc) {
      pAcc = {
        allTokens: 0,
        allCalls: 0,
        curTokens: 0,
        curCalls: 0,
        curSessionKeys: new Set<string>(),
      };
      projAccMap.set(pid, pAcc);
    }
    pAcc.allTokens += tokens;
    pAcc.allCalls += calls;
    if (curStartKey === null || dk >= curStartKey) {
      pAcc.curTokens += tokens;
      pAcc.curCalls += calls;
      pAcc.curSessionKeys.add(meta.sessionGroupKey);
    }
  }

  // Load lightweight merged active spans grouped by resolved project ID.
  const spansByProject = new Map<string, Array<[number, number]>>();
  const allSpans: Array<[number, number]> = [];
  for (const r of db
    .prepare('SELECT cascade_id, start_sec, end_sec FROM conv_active_spans')
    .iterate()) {
    const meta = cursorMap.get(String(r.cascade_id || ''));
    if (!meta) continue;
    const pid = meta.resolvedProjectId;
    const pair: [number, number] = [Number(r.start_sec), Number(r.end_sec)];
    allSpans.push(pair);
    let list = spansByProject.get(pid);
    if (!list) {
      list = [];
      spansByProject.set(pid, list);
    }
    list.push(pair);
  }

  const curStartSec = curStartKey !== null ? parseLocalDayKey(curStartKey).getTime() / 1000 : -Infinity;
  const todayEndSec = (today.getTime() + 86_400_000) / 1000;
  const existingProjectIds = new Set<string>();
  const mergedSpansByProject = new Map<string, Array<[number, number]>>();
  const projectsWithAll: Array<HomeProjectSummary & { allTokens: number }> = [];
  for (const [id, pAcc] of projAccMap) {
    if (pAcc.allTokens <= 0 && pAcc.allCalls <= 0) continue;
    existingProjectIds.add(id);
    const mergedProjSpans = mergeActiveSpans(spansByProject.get(id) ?? []);
    mergedSpansByProject.set(id, mergedProjSpans);
    let rangeSec = 0;
    for (let i = 0; i < mergedProjSpans.length; i += 1) {
      const [s, e] = mergedProjSpans[i]!;
      const lo = s > curStartSec ? s : curStartSec;
      const hi = e < todayEndSec ? e : todayEndSec;
      if (hi > lo) rangeSec += hi - lo;
    }
    projectsWithAll.push({
      id,
      tokens: pAcc.curTokens,
      calls: pAcc.curCalls,
      sessions: pAcc.curSessionKeys.size,
      minutes: Math.round((rangeSec / 60) * 10) / 10,
      allTokens: pAcc.allTokens,
    });
  }
  projectsWithAll.sort(
    (a, b) =>
      b.tokens - a.tokens ||
      b.calls - a.calls ||
      b.allTokens - a.allTokens ||
      a.id.localeCompare(b.id)
  );
  const projects: HomeProjectSummary[] = projectsWithAll.map(({ allTokens: _all, ...rest }) => rest);
  const topProjectEntry = projects.find((p) => p.tokens > 0 || p.calls > 0);
  const topProjectId = topProjectEntry ? topProjectEntry.id : '';

  // Also check file_cursors with spans even if no events, matching original projectMap.has(requestedProject).
  const activeProject =
    requestedProject === 'all' ||
    existingProjectIds.has(requestedProject) ||
    spansByProject.has(requestedProject)
      ? requestedProject
      : 'all';

  const projJoinSql = activeProject === 'all' ? '' : ' JOIN file_cursors c ON c.cascade_id = e.cascade_id';
  const projFilterSql = activeProject === 'all' ? '' : ' AND c.resolved_project_id = ?';
  const projParams = activeProject === 'all' ? [] : [activeProject];

  const mergedSpans =
    activeProject === 'all'
      ? mergeActiveSpans(allSpans)
      : (mergedSpansByProject.get(activeProject) ?? mergeActiveSpans(spansByProject.get(activeProject) ?? []));
  const activeDist = distributeSpansByDayAndHour(mergedSpans);

  const dayAgg = new Map<
    string,
    {
      tokens: number;
      input: number;
      output: number;
      cacheRead: number;
      cacheWrite: number;
      calls: number;
      errors: number;
      sessions: number;
    }
  >();
  const daySessionSets = new Map<string, Set<string>>();
  const curSessionSet = new Set<string>();

  for (const r of dayConvRows) {
    const cid = String(r.cascade_id || '');
    const meta = cursorMap.get(cid);
    if (!meta) continue;
    if (activeProject !== 'all' && meta.resolvedProjectId !== activeProject) continue;
    const dk = String(r.day_key || '');
    const tokens = Number(r.tokens || 0);
    const calls = Number(r.calls || 0);
    let entry = dayAgg.get(dk);
    if (!entry) {
      entry = {
        tokens: 0,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        calls: 0,
        errors: 0,
        sessions: 0,
      };
      dayAgg.set(dk, entry);
    }
    entry.tokens += tokens;
    entry.input += Number(r.input || 0);
    entry.output += Number(r.output || 0);
    entry.cacheRead += Number(r.cache_read || 0);
    entry.cacheWrite += Number(r.cache_write || 0);
    entry.calls += calls;
    entry.errors += Number(r.errors || 0);
    let dSet = daySessionSets.get(dk);
    if (!dSet) {
      dSet = new Set<string>();
      daySessionSets.set(dk, dSet);
    }
    dSet.add(meta.sessionGroupKey);
    if (inCurRange(dk)) {
      curSessionSet.add(meta.sessionGroupKey);
    }
  }

  let curTokens = 0;
  let curInput = 0;
  let curOutput = 0;
  let curCacheRead = 0;
  let curCacheWrite = 0;
  let curCalls = 0;
  let curErrors = 0;
  const curActiveDaySet = new Set<string>();
  let prevTokens = 0;
  let prevCalls = 0;

  for (const [dk, entry] of dayAgg) {
    if (entry.tokens <= 0 && entry.calls <= 0) {
      dayAgg.delete(dk);
      continue;
    }
    entry.sessions = daySessionSets.get(dk)?.size ?? 0;

    if (inCurRange(dk)) {
      curTokens += entry.tokens;
      curInput += entry.input;
      curOutput += entry.output;
      curCacheRead += entry.cacheRead;
      curCacheWrite += entry.cacheWrite;
      curCalls += entry.calls;
      curErrors += entry.errors;
      curActiveDaySet.add(dk);
    } else if (inPrevRange(dk)) {
      prevTokens += entry.tokens;
      prevCalls += entry.calls;
    }
  }

  const curRangeWhere =
    curStartKey !== null
      ? `e.in_home = 1 AND e.day_key >= ? AND e.day_key <= ?${projFilterSql}`
      : `e.in_home = 1 AND e.day_key <= ?${projFilterSql}`;
  const curRangeParams = curStartKey !== null ? [curStartKey, todayKey, ...projParams] : [todayKey, ...projParams];

  const curSessionsCount = curSessionSet.size;

  // 7x24 hourly matrix pushed down to SQL.
  const hourlyMatrix: HomeHourlyCell[][] = Array.from({ length: 7 }, () =>
    Array.from({ length: 24 }, () => ({ tokens: 0, calls: 0, minutes: 0 }))
  );
  const hourlyRows = db
    .prepare(
      `SELECT e.dow_local, e.hour_local, COALESCE(SUM(e.total_tokens), 0) AS tokens, COUNT(*) AS calls
       FROM usage_events e${projJoinSql}
       WHERE ${curRangeWhere}
       GROUP BY e.dow_local, e.hour_local`
    )
    .all(...curRangeParams);
  for (const r of hourlyRows) {
    const dow = Number(r.dow_local);
    const h = Number(r.hour_local);
    if (dow >= 0 && dow < 7 && h >= 0 && h < 24) {
      hourlyMatrix[dow][h].tokens = Number(r.tokens || 0);
      hourlyMatrix[dow][h].calls = Number(r.calls || 0);
    }
  }

  // Today's 24-hour breakdown pushed down to SQL.
  const todayHourly: HomeTrendItem[] = Array.from({ length: 24 }, (_, h) => ({
    key: `${todayKey}|${pad2(h)}`,
    label: `${pad2(h)}:00`,
    tokens: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    calls: 0,
    minutes: 0,
  }));
  const todayHourRows = db
    .prepare(
      `SELECT e.hour_local,
              COALESCE(SUM(e.total_tokens), 0) AS tokens,
              COALESCE(SUM(e.input_tokens), 0) AS input,
              COALESCE(SUM(e.output_tokens), 0) AS output,
              COALESCE(SUM(e.cache_read_tokens), 0) AS cache_read,
              COUNT(*) AS calls
       FROM usage_events e${projJoinSql}
       WHERE e.in_home = 1 AND e.day_key = ?${projFilterSql}
       GROUP BY e.hour_local`
    )
    .all(todayKey, ...projParams);
  for (const r of todayHourRows) {
    const h = Number(r.hour_local);
    if (h >= 0 && h < 24) {
      todayHourly[h].tokens = Number(r.tokens || 0);
      todayHourly[h].input = Number(r.input || 0);
      todayHourly[h].output = Number(r.output || 0);
      todayHourly[h].cacheRead = Number(r.cache_read || 0);
      todayHourly[h].calls = Number(r.calls || 0);
    }
  }

  // Attribute active minutes to current/previous periods, hourlyMatrix, and todayHourly.
  let curMinutes = 0;
  let prevMinutes = 0;
  for (const [dk, mins] of activeDist.byDay) {
    if (dk > todayKey) continue;
    if (inCurRange(dk)) {
      curMinutes += mins;
      if (mins > 0 && !curActiveDaySet.has(dk) && dayAgg.has(dk)) {
        curActiveDaySet.add(dk);
      }
    } else if (inPrevRange(dk)) {
      prevMinutes += mins;
    }
  }

  const dowMonByDay = new Map<string, number>();
  for (const [hk, mins] of activeDist.byDayHour) {
    const sep = hk.indexOf('|');
    if (sep < 0) continue;
    const dk = hk.slice(0, sep);
    const h = Number(hk.slice(sep + 1));
    if (dk > todayKey || !Number.isInteger(h) || h < 0 || h > 23) continue;
    if (inCurRange(dk)) {
      let dowMon = dowMonByDay.get(dk);
      if (dowMon === undefined) {
        dowMon = (parseLocalDayKey(dk).getDay() + 6) % 7;
        dowMonByDay.set(dk, dowMon);
      }
      hourlyMatrix[dowMon][h].minutes += mins;
      if (dk === todayKey) {
        todayHourly[h].minutes += mins;
      }
    }
  }

  for (let r = 0; r < 7; r += 1) {
    for (let h = 0; h < 24; h += 1) {
      hourlyMatrix[r][h].minutes = Math.round(hourlyMatrix[r][h].minutes * 10) / 10;
    }
  }
  for (let h = 0; h < 24; h += 1) {
    todayHourly[h].minutes = Math.round(todayHourly[h].minutes * 10) / 10;
  }

  if (range === 'all') {
    const sortedDays = [...dayAgg.keys()].sort();
    if (sortedDays.length > 0) {
      const first = parseLocalDayKey(sortedDays[0]).getTime();
      spanDays = Math.max(1, Math.round((today.getTime() - first) / 86_400_000) + 1);
    } else {
      spanDays = 1;
    }
  }

  const calKeys = buildCalendarDayKeys(nowMs, HOME_CALENDAR_WEEKS);
  const calendar: HomeCalendarCell[] = [];
  let activeDays52w = 0;
  for (const dk of calKeys) {
    const dEntry = dayAgg.get(dk);
    const mins = Math.round((activeDist.byDay.get(dk) ?? 0) * 10) / 10;
    const tokens = dEntry?.tokens ?? 0;
    const calls = dEntry?.calls ?? 0;
    const errors = dEntry?.errors ?? 0;
    const sessions = dEntry?.sessions ?? 0;
    if (calls > 0 || tokens > 0) activeDays52w += 1;
    calendar.push({ date: dk, tokens, calls, errors, minutes: mins, sessions });
  }

  const allActiveDates = new Set<string>();
  for (const [dk, dEntry] of dayAgg) {
    if (dEntry.calls > 0 || dEntry.tokens > 0) allActiveDates.add(dk);
  }
  let currentDays = 0;
  {
    const cursor = new Date(today);
    if (!allActiveDates.has(formatLocalDayKey(cursor.getTime()))) {
      cursor.setDate(cursor.getDate() - 1);
    }
    while (allActiveDates.has(formatLocalDayKey(cursor.getTime()))) {
      currentDays += 1;
      cursor.setDate(cursor.getDate() - 1);
    }
  }

  let longestDays = 0;
  const sortedActive = [...allActiveDates].sort();
  let run = 0;
  let prevDayMs = 0;
  for (const dk of sortedActive) {
    const ms = parseLocalDayKey(dk).getTime();
    if (prevDayMs > 0 && Math.round((ms - prevDayMs) / 86_400_000) === 1) {
      run += 1;
    } else {
      run = 1;
    }
    if (run > longestDays) longestDays = run;
    prevDayMs = ms;
  }

  const trendItems: HomeTrendItem[] =
    range === 'today'
      ? todayHourly
      : trendDayKeys.map((dk) => {
          const dEntry = dayAgg.get(dk);
          const mins = Math.round((activeDist.byDay.get(dk) ?? 0) * 10) / 10;
          return {
            key: dk,
            label: dk,
            tokens: dEntry?.tokens ?? 0,
            input: dEntry?.input ?? 0,
            output: dEntry?.output ?? 0,
            cacheRead: dEntry?.cacheRead ?? 0,
            calls: dEntry?.calls ?? 0,
            minutes: mins,
          };
        });

  const last14Keys = buildTrailingDayKeys(today, HOME_SPARKLINE_DAYS);
  const active14d = last14Keys.map((dk) => {
    const dEntry = dayAgg.get(dk);
    return Boolean(dEntry && (dEntry.calls > 0 || dEntry.tokens > 0));
  });
  const sparkline: HomeSparklineData =
    range === 'today'
      ? {
          isHourly: true,
          minutes: todayHourly.map((h) => h.minutes),
          tokens: todayHourly.map((h) => h.tokens),
          calls: todayHourly.map((h) => h.calls),
          active14d,
        }
      : {
          isHourly: false,
          minutes: last14Keys.map((dk) => Math.round((activeDist.byDay.get(dk) ?? 0) * 10) / 10),
          tokens: last14Keys.map((dk) => dayAgg.get(dk)?.tokens ?? 0),
          calls: last14Keys.map((dk) => dayAgg.get(dk)?.calls ?? 0),
          active14d,
        };

  // Model distribution pushed down to SQL; per-model recent outcomes use idx_ue_home_model_ts LIMIT directly (avoiding full-range ROW_NUMBER window sort).
  const rawModelRows = db
    .prepare(
      `SELECT
        e.model_home AS id,
        COALESCE(SUM(e.total_tokens), 0) AS tokens,
        COALESCE(SUM(e.input_tokens), 0) AS input,
        COALESCE(SUM(e.output_tokens), 0) AS output,
        COALESCE(SUM(e.cache_read_tokens), 0) AS cache_read,
        COUNT(*) AS calls,
        COALESCE(SUM(e.has_error), 0) AS errors,
        COALESCE(SUM(e.home_dur_sec), 0) AS dur_sec
       FROM usage_events e${projJoinSql}
       WHERE ${curRangeWhere}
       GROUP BY e.model_home`
    )
    .all(...curRangeParams)
    .map((r) => ({
      id: String(r.id || ''),
      tokens: Number(r.tokens || 0),
      input: Number(r.input || 0),
      output: Number(r.output || 0),
      cacheRead: Number(r.cache_read || 0),
      calls: Number(r.calls || 0),
      errors: Number(r.errors || 0),
      durSec: Number(r.dur_sec || 0),
    }))
    .filter((m) => m.tokens > 0 || m.calls > 0)
    .sort((a, b) => b.tokens - a.tokens || b.calls - a.calls || a.id.localeCompare(b.id));

  const modelEventsMap = new Map<string, Array<[number, number, 0 | 1]>>();
  // Unary '+' on day_key keeps SQLite on idx_ue_home_model_ts(in_home, model_home, ts_ms DESC, gen_idx DESC)
  // so LIMIT stops after 24 rows without a full-range temp B-tree sort.
  const outcomeStmt = db.prepare(
    `SELECT e.ts_ms, e.gen_idx, e.has_error
     FROM usage_events e${projJoinSql}
     WHERE e.in_home = 1 AND e.model_home = ? AND ${
       curStartKey !== null ? '+e.day_key >= ? AND +e.day_key <= ?' : '+e.day_key <= ?'
     }${projFilterSql}
     ORDER BY e.ts_ms DESC, e.gen_idx DESC
     LIMIT ?`
  );
  for (const m of rawModelRows) {
    const rows =
      curStartKey !== null
        ? outcomeStmt.all(m.id, curStartKey, todayKey, ...projParams, HOME_MODEL_HEALTH_SLOTS)
        : outcomeStmt.all(m.id, todayKey, ...projParams, HOME_MODEL_HEALTH_SLOTS);
    const list: Array<[number, number, 0 | 1]> = [];
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const r = rows[i]!;
      list.push([Number(r.ts_ms || 0), Number(r.gen_idx || 0), Number(r.has_error) === 1 ? 0 : 1]);
    }
    modelEventsMap.set(m.id, list);
  }

  const toRecentOutcomes = (
    events: Array<[number, number, 0 | 1]> | undefined
  ): HomeCallOutcome[] => {
    if (!events || events.length === 0) return [];
    const sorted = events.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const tail = sorted.slice(-HOME_MODEL_HEALTH_SLOTS);
    return tail.map(([, , ok]) => (ok === 1 ? 'ok' : 'err'));
  };

  const sumDurSec = rawModelRows.reduce((acc, m) => acc + m.durSec, 0);
  const sumCalls = rawModelRows.reduce((acc, m) => acc + m.calls, 0);

  const models: HomeModelStat[] = rawModelRows.slice(0, 6).map((m) => {
    const denom = m.cacheRead + m.input;
    const weight = sumDurSec > 0 ? m.durSec / sumDurSec : sumCalls > 0 ? m.calls / sumCalls : 0;
    return {
      id: m.id,
      tokens: m.tokens,
      input: m.input,
      output: m.output,
      cacheRead: m.cacheRead,
      calls: m.calls,
      errors: m.errors,
      minutes: Math.round(curMinutes * weight * 10) / 10,
      cacheHitRate: denom > 0 ? m.cacheRead / denom : null,
      recentOutcomes: toRecentOutcomes(modelEventsMap.get(m.id)),
    };
  });

  if (rawModelRows.length > 6) {
    let oTok = 0;
    let oIn = 0;
    let oOut = 0;
    let oCR = 0;
    let oCalls = 0;
    let oErrors = 0;
    let oDur = 0;
    const oEvents: Array<[number, number, 0 | 1]> = [];
    for (let i = 6; i < rawModelRows.length; i += 1) {
      const m = rawModelRows[i];
      oTok += m.tokens;
      oIn += m.input;
      oOut += m.output;
      oCR += m.cacheRead;
      oCalls += m.calls;
      oErrors += m.errors;
      oDur += m.durSec;
      const evs = modelEventsMap.get(m.id);
      if (evs) {
        for (const triple of evs) oEvents.push(triple);
      }
    }
    const oDenom = oCR + oIn;
    const oWeight = sumDurSec > 0 ? oDur / sumDurSec : sumCalls > 0 ? oCalls / sumCalls : 0;
    models.push({
      id: 'Other',
      tokens: oTok,
      input: oIn,
      output: oOut,
      cacheRead: oCR,
      calls: oCalls,
      errors: oErrors,
      minutes: Math.round(curMinutes * oWeight * 10) / 10,
      cacheHitRate: oDenom > 0 ? oCR / oDenom : null,
      recentOutcomes: toRecentOutcomes(oEvents),
    });
  }

  const totalCacheDenom = curCacheRead + curInput;
  const cacheHitRate = totalCacheDenom > 0 ? curCacheRead / totalCacheDenom : null;
  const topModel = models.length > 0 ? models[0].id : '';
  const summary: HomePeriodSummary = {
    tokens: curTokens,
    input: curInput,
    output: curOutput,
    cacheRead: curCacheRead,
    cacheWrite: curCacheWrite,
    calls: curCalls,
    errors: curErrors,
    sessions: curSessionsCount,
    activeDays: curActiveDaySet.size,
    spanDays,
    minutes: Math.round(curMinutes * 10) / 10,
    cacheHitRate,
    topModel,
    topProjectId,
  };

  const previous: HomePeriodComparison | null =
    prevStartKey !== null
      ? {
          tokens: prevTokens,
          calls: prevCalls,
          minutes: Math.round(prevMinutes * 10) / 10,
        }
      : null;

  const timeRhythm = computeRhythmBreakdown(hourlyMatrix, 'minutes');
  const activeProjects = projects.filter((p) => p.tokens > 0 || p.calls > 0);
  const totalProjectTokens = activeProjects.reduce((acc, p) => acc + p.tokens, 0);
  const topProjectShare =
    activeProjects.length >= 2 && totalProjectTokens > 0
      ? activeProjects[0].tokens / totalProjectTokens
      : 0;

  return {
    generatedAtMs: nowMs,
    range,
    projectId: activeProject,
    projects,
    summary,
    previous,
    pace: resolveHomePersona({
      summary,
      previous,
      range,
      projectId: activeProject,
      lateNightPct: timeRhythm.lateNightPct,
      weekendPct: timeRhythm.weekendPct,
      streakDays: currentDays,
      topProjectShare,
      activeProjectCount: activeProjects.length,
    }),
    sparkline,
    streak: {
      currentDays,
      longestDays,
      activeDays52w,
    },
    calendar,
    hourlyMatrix,
    trend: {
      isHourly: range === 'today',
      items: trendItems,
    },
    models,
  };
}

export interface HomeAnalyticsReaderOptions {
  idleEvictMs?: number;
  store?: UsageStore;
  legacyJsonFiles?: readonly string[];
}

export interface HomeAnalyticsReader {
  getHome(
    req: HomeAnalyticsRequest | undefined,
    conversationsDir: string,
    cacheFile?: string,
    nowMs?: number
  ): Promise<HomeAnalyticsResponse>;
  clear(): void;
}

/**
 * Creates a SQLite-backed home analytics reader backed by the shared incremental usage store.
 * Preserves full API compatibility while pushing period, calendar, hourly, and model aggregations into SQL.
 */
export function createHomeAnalyticsReader(options?: HomeAnalyticsReaderOptions): HomeAnalyticsReader {
  if (options?.store) {
    const sharedStore = options.store;
    return {
      getHome(req, conversationsDir, cacheFile, nowMs) {
        return sharedStore.getHomeAnalytics(req, conversationsDir, cacheFile, nowMs);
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
    async getHome(req, conversationsDir, cacheFile, nowMs = Date.now()) {
      const refresh = await engine.ensureRefreshed(conversationsDir, cacheFile, false);
      if (!refresh.ok || !refresh.db) {
        return { ok: false, snapshot: null, error: refresh.error };
      }
      const snapshot = queryHomeAnalyticsSql(refresh.db, req, nowMs);
      return { ok: true, snapshot };
    },
    clear() {
      engine.clear();
    },
  };
}
