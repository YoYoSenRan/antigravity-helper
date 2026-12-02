import { cleanModelLabel } from './quota.ts';

export type HomeRange = 'today' | '7d' | '30d' | 'all';
export type HomeMetric = 'tokens' | 'calls' | 'minutes';
export type HomeViewTab = 'intensity' | 'trends';
export type HomeHeatmapMode = 'calendar' | 'hourly';
export type HomeLocale = 'en' | 'zh';

export const HOME_RANGES: readonly HomeRange[] = ['today', '7d', '30d', 'all'];
export const HOME_METRICS: readonly HomeMetric[] = ['tokens', 'calls', 'minutes'];
export const HOME_CALENDAR_WEEKS = 26;
export const ACTIVE_SPAN_GAP_SEC = 300;
export const MIN_ACTIVE_SPAN_SEC = 60;
export const MAX_SINGLE_CALL_DUR_SEC = 300;
export const OUTSIDE_PROJECT_ID = 'outside-of-project';
export const CLI_PROJECT_ID = 'default-cli-project';

export interface CachedHourBucket {
  tokens: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  calls: number;
}

export interface CachedModelBucket {
  tokens: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  calls: number;
  durSec: number;
}

export interface CachedDayBucket {
  tokens: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  calls: number;
  hours: Record<string, CachedHourBucket>;
  models: Record<string, CachedModelBucket>;
}

export interface ConversationAnalyticsRecord {
  cascadeId: string;
  signature: string;
  projectId: string;
  isSubagent: boolean;
  parentCascadeId: string;
  rootCascadeId: string;
  dedupCutoffStepIdx: number;
  parentRefs?: Array<{ refCascadeId: string; forkStepIdx: number }>;
  createdAtMs: number;
  lastActiveMs: number;
  days: Record<string, CachedDayBucket>;
  /** Merged active wall-clock intervals [startEpochSec, endEpochSec] in UTC epoch seconds. */
  activeSpans: Array<[number, number]>;
}

export interface HomeProjectSummary {
  id: string;
  tokens: number;
  calls: number;
  sessions: number;
  minutes: number;
}

export interface HomePeriodSummary {
  tokens: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  calls: number;
  sessions: number;
  activeDays: number;
  spanDays: number;
  minutes: number;
  cacheHitRate: number | null;
  topModel: string;
}

export interface HomePeriodComparison {
  tokens: number;
  calls: number;
  minutes: number;
}

export interface HomeCalendarCell {
  date: string;
  tokens: number;
  calls: number;
  minutes: number;
  sessions: number;
}

export interface HomeHourlyCell {
  tokens: number;
  calls: number;
  minutes: number;
}

export interface HomeTrendItem {
  key: string;
  label: string;
  tokens: number;
  input: number;
  output: number;
  cacheRead: number;
  calls: number;
  minutes: number;
}

export interface HomeModelStat {
  id: string;
  tokens: number;
  input: number;
  output: number;
  cacheRead: number;
  calls: number;
  minutes: number;
  cacheHitRate: number | null;
}

export interface HomeAnalyticsSnapshot {
  generatedAtMs: number;
  range: HomeRange;
  projectId: string;
  projects: HomeProjectSummary[];
  summary: HomePeriodSummary;
  previous: HomePeriodComparison | null;
  streak: {
    currentDays: number;
    longestDays: number;
    activeDays26w: number;
  };
  calendar: HomeCalendarCell[];
  /** 7 rows (0=Mon..6=Sun) x 24 columns (0..23 local hour). */
  hourlyMatrix: HomeHourlyCell[][];
  trend: {
    isHourly: boolean;
    items: HomeTrendItem[];
  };
  models: HomeModelStat[];
}

export interface HomeAnalyticsRequest {
  range?: HomeRange;
  projectId?: string;
}

export interface HomeAnalyticsResponse {
  ok: boolean;
  snapshot: HomeAnalyticsSnapshot | null;
  error?: string;
}

export interface PeakHourBlock {
  startHour: number;
  endHour: number;
  label: string;
  hasActivity: boolean;
}

export interface MetricDelta {
  pct: number | null;
  dir: 'up' | 'down' | 'flat';
}

const EFFORT_SUFFIX_RE =
  /\s*\((?:Extra\s*High|XHigh|High|Medium|Low|Minimal|Standard)\)\s*$/i;

export function normalizeHomeModelName(modelLabel: string, modelId = ''): string {
  const cleaned = cleanModelLabel(modelLabel || modelId);
  if (!cleaned) return 'Unknown';
  const stripped = cleaned.replace(EFFORT_SUFFIX_RE, '').trim();
  return stripped || cleaned;
}

export function normalizeHomeProjectId(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed || trimmed === 'Unassigned') return OUTSIDE_PROJECT_ID;
  return trimmed;
}

export function normalizeHomeRange(raw: unknown): HomeRange {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'today' || s === '7d' || s === '30d' || s === 'all') return s;
  return '7d';
}

export function pad2(n: number): string {
  const v = Math.trunc(n);
  return v < 10 ? `0${v}` : String(v);
}

export function formatLocalDayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function parseLocalDayKey(dayKey: string): Date {
  const [y, m, d] = dayKey.split('-').map(Number);
  return new Date(y || 1970, (m || 1) - 1, d || 1, 0, 0, 0, 0);
}

/**
 * Merges unsorted [startSec, endSec] intervals whose gap is <= gapSec and applies a minimum span floor.
 */
export function mergeActiveSpans(
  spans: ReadonlyArray<readonly [number, number]>,
  gapSec = ACTIVE_SPAN_GAP_SEC,
  minSpanSec = MIN_ACTIVE_SPAN_SEC
): Array<[number, number]> {
  if (!spans || spans.length === 0) return [];
  const valid: Array<[number, number]> = [];
  for (const pair of spans) {
    const start = Number(pair[0]);
    const end = Number(pair[1]);
    if (!Number.isFinite(start) || start <= 0) continue;
    const clampedEnd = Number.isFinite(end) && end >= start ? end : start;
    valid.push([Math.floor(start), Math.ceil(clampedEnd)]);
  }
  if (valid.length === 0) return [];
  valid.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  const merged: Array<[number, number]> = [];
  let curStart = valid[0][0];
  let curEnd = valid[0][1];

  for (let i = 1; i < valid.length; i += 1) {
    const [nextStart, nextEnd] = valid[i];
    if (nextStart - curEnd <= gapSec) {
      if (nextEnd > curEnd) curEnd = nextEnd;
    } else {
      merged.push([curStart, Math.max(curEnd, curStart + minSpanSec)]);
      curStart = nextStart;
      curEnd = nextEnd;
    }
  }
  merged.push([curStart, Math.max(curEnd, curStart + minSpanSec)]);
  return merged;
}

export interface DistributedActiveMinutes {
  byDay: Map<string, number>;
  byDayHour: Map<string, number>; // key: `${dayKey}|${hour}`
}

/**
 * Splits merged UTC epoch-second active spans across exact local hour and midnight boundaries.
 */
export function distributeSpansByDayAndHour(
  mergedSpans: ReadonlyArray<readonly [number, number]>
): DistributedActiveMinutes {
  const byDaySec = new Map<string, number>();
  const byDayHourSec = new Map<string, number>();

  for (const [startSec, endSec] of mergedSpans) {
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec) || endSec <= startSec) continue;
    let curMs = startSec * 1000;
    const endMs = endSec * 1000;

    while (curMs < endMs) {
      const d = new Date(curMs);
      const y = d.getFullYear();
      const m = d.getMonth();
      const day = d.getDate();
      const hour = d.getHours();
      let nextHourMs = new Date(y, m, day, hour + 1, 0, 0, 0).getTime();
      if (nextHourMs <= curMs) {
        nextHourMs = curMs + 3_600_000;
      }
      const sliceEndMs = Math.min(endMs, nextHourMs);
      const sliceSec = (sliceEndMs - curMs) / 1000;
      if (sliceSec > 0) {
        const dk = `${y}-${pad2(m + 1)}-${pad2(day)}`;
        byDaySec.set(dk, (byDaySec.get(dk) ?? 0) + sliceSec);
        const hk = `${dk}|${hour}`;
        byDayHourSec.set(hk, (byDayHourSec.get(hk) ?? 0) + sliceSec);
      }
      curMs = sliceEndMs;
    }
  }

  const byDay = new Map<string, number>();
  for (const [k, sec] of byDaySec) {
    byDay.set(k, sec / 60);
  }
  const byDayHour = new Map<string, number>();
  for (const [k, sec] of byDayHourSec) {
    byDayHour.set(k, sec / 60);
  }
  return { byDay, byDayHour };
}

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

function resolveRecordProject(
  rec: ConversationAnalyticsRecord,
  byId: Map<string, ConversationAnalyticsRecord>
): string {
  let cur: ConversationAnalyticsRecord | undefined = rec;
  for (let hop = 0; cur && hop < 5; hop += 1) {
    if (cur.projectId && cur.projectId !== OUTSIDE_PROJECT_ID) {
      return cur.projectId;
    }
    const parentId =
      cur.parentCascadeId && cur.parentCascadeId !== cur.cascadeId
        ? cur.parentCascadeId
        : cur.rootCascadeId && cur.rootCascadeId !== cur.cascadeId
          ? cur.rootCascadeId
          : '';
    if (!parentId) break;
    cur = byId.get(parentId);
  }
  return normalizeHomeProjectId(rec.projectId);
}

function sessionGroupKey(rec: ConversationAnalyticsRecord): string {
  if (!rec.isSubagent) return rec.cascadeId;
  if (rec.rootCascadeId && rec.rootCascadeId !== rec.cascadeId) return rec.rootCascadeId;
  if (rec.parentCascadeId && rec.parentCascadeId !== rec.cascadeId) return rec.parentCascadeId;
  return rec.cascadeId;
}

function createEmptyHourlyMatrix(): HomeHourlyCell[][] {
  return Array.from({ length: 7 }, () =>
    Array.from({ length: 24 }, () => ({ tokens: 0, calls: 0, minutes: 0 }))
  );
}

/**
 * Pure aggregator transforming cached per-conversation records into a complete HomeAnalyticsSnapshot.
 */
export function aggregateHomeAnalytics(
  records: readonly ConversationAnalyticsRecord[],
  options: { range?: HomeRange; projectId?: string; nowMs?: number } = {}
): HomeAnalyticsSnapshot {
  const nowMs = options.nowMs ?? Date.now();
  const range = normalizeHomeRange(options.range);
  const requestedProject =
    typeof options.projectId === 'string' && options.projectId.trim()
      ? options.projectId.trim()
      : 'all';

  const byId = new Map<string, ConversationAnalyticsRecord>();
  for (const rec of records) {
    if (rec?.cascadeId) byId.set(rec.cascadeId, rec);
  }

  const resolvedProjects = new Map<string, string>();
  for (const rec of records) {
    resolvedProjects.set(rec.cascadeId, resolveRecordProject(rec, byId));
  }

  const today = new Date(nowMs);
  today.setHours(0, 0, 0, 0);
  const todayKey = formatLocalDayKey(today.getTime());

  // Determine current and previous range day-key sets
  let curDaySet: Set<string> | null = null;
  let prevDaySet: Set<string> | null = null;
  let trendDayKeys: string[] = [];
  let spanDays = 1;

  if (range === 'today') {
    curDaySet = new Set([todayKey]);
    const yest = new Date(today);
    yest.setDate(today.getDate() - 1);
    prevDaySet = new Set([formatLocalDayKey(yest.getTime())]);
    spanDays = 1;
  } else if (range === '7d') {
    const keys = buildTrailingDayKeys(today, 7);
    curDaySet = new Set(keys);
    const prevEnd = new Date(today);
    prevEnd.setDate(today.getDate() - 7);
    prevDaySet = new Set(buildTrailingDayKeys(prevEnd, 7));
    trendDayKeys = keys;
    spanDays = 7;
  } else if (range === '30d') {
    const keys = buildTrailingDayKeys(today, 30);
    curDaySet = new Set(keys);
    const prevEnd = new Date(today);
    prevEnd.setDate(today.getDate() - 30);
    prevDaySet = new Set(buildTrailingDayKeys(prevEnd, 30));
    trendDayKeys = keys;
    spanDays = 30;
  } else {
    curDaySet = null; // All time
    prevDaySet = null;
    trendDayKeys = buildTrailingDayKeys(today, 30);
  }

  const inCurRange = (dk: string): boolean => (curDaySet === null ? dk <= todayKey : curDaySet.has(dk));
  const inPrevRange = (dk: string): boolean => (prevDaySet !== null ? prevDaySet.has(dk) : false);

  // Build project dropdown summaries across all records
  const projectMap = new Map<
    string,
    { tokens: number; calls: number; sessions: Set<string>; spans: Array<[number, number]> }
  >();
  for (const rec of records) {
    const pid = resolvedProjects.get(rec.cascadeId) ?? OUTSIDE_PROJECT_ID;
    let entry = projectMap.get(pid);
    if (!entry) {
      entry = { tokens: 0, calls: 0, sessions: new Set<string>(), spans: [] };
      projectMap.set(pid, entry);
    }
    let hasUsage = false;
    for (const [dk, day] of Object.entries(rec.days || {})) {
      if (dk > todayKey) continue;
      if (day.tokens > 0 || day.calls > 0) {
        entry.tokens += day.tokens;
        entry.calls += day.calls;
        hasUsage = true;
      }
    }
    if (hasUsage) {
      entry.sessions.add(sessionGroupKey(rec));
    }
    if (rec.activeSpans?.length) {
      for (const sp of rec.activeSpans) entry.spans.push(sp);
    }
  }

  const projects: HomeProjectSummary[] = [];
  for (const [id, info] of projectMap) {
    if (info.tokens <= 0 && info.calls <= 0) continue;
    const merged = mergeActiveSpans(info.spans);
    const totalSec = merged.reduce((acc, [s, e]) => acc + Math.max(0, e - s), 0);
    projects.push({
      id,
      tokens: info.tokens,
      calls: info.calls,
      sessions: info.sessions.size,
      minutes: Math.round((totalSec / 60) * 10) / 10,
    });
  }
  projects.sort((a, b) => b.tokens - a.tokens || b.calls - a.calls || a.id.localeCompare(b.id));

  const activeProject =
    requestedProject === 'all' || projectMap.has(requestedProject) ? requestedProject : 'all';

  const filteredRecords =
    activeProject === 'all'
      ? records
      : records.filter((r) => resolvedProjects.get(r.cascadeId) === activeProject);

  // Merge active wall-clock spans across all filtered conversations to prevent parallel double-counting
  const combinedSpans: Array<[number, number]> = [];
  for (const rec of filteredRecords) {
    if (rec.activeSpans?.length) {
      for (const sp of rec.activeSpans) combinedSpans.push(sp);
    }
  }
  const mergedSpans = mergeActiveSpans(combinedSpans);
  const activeDist = distributeSpansByDayAndHour(mergedSpans);

  // Aggregate per-day totals across filtered records (for 26w calendar + streaks + daily trends)
  const dayAgg = new Map<
    string,
    {
      tokens: number;
      input: number;
      output: number;
      cacheRead: number;
      cacheWrite: number;
      calls: number;
      sessions: Set<string>;
    }
  >();

  // Summary accumulators
  let curTokens = 0;
  let curInput = 0;
  let curOutput = 0;
  let curCacheRead = 0;
  let curCacheWrite = 0;
  let curCalls = 0;
  const curSessions = new Set<string>();
  const curActiveDaySet = new Set<string>();

  let prevTokens = 0;
  let prevCalls = 0;

  const hourlyMatrix = createEmptyHourlyMatrix();
  const todayHourly = Array.from({ length: 24 }, (_, h) => ({
    key: `${todayKey}|${pad2(h)}`,
    label: `${pad2(h)}:00`,
    tokens: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    calls: 0,
    minutes: 0,
  }));

  const modelAgg = new Map<
    string,
    {
      tokens: number;
      input: number;
      output: number;
      cacheRead: number;
      calls: number;
      durSec: number;
    }
  >();

  for (const rec of filteredRecords) {
    const sKey = sessionGroupKey(rec);
    for (const [dk, day] of Object.entries(rec.days || {})) {
      if (dk > todayKey) continue;
      if (day.tokens <= 0 && day.calls <= 0) continue;

      let dEntry = dayAgg.get(dk);
      if (!dEntry) {
        dEntry = {
          tokens: 0,
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          calls: 0,
          sessions: new Set<string>(),
        };
        dayAgg.set(dk, dEntry);
      }
      dEntry.tokens += day.tokens;
      dEntry.input += day.input;
      dEntry.output += day.output;
      dEntry.cacheRead += day.cacheRead;
      dEntry.cacheWrite += day.cacheWrite;
      dEntry.calls += day.calls;
      dEntry.sessions.add(sKey);

      if (inCurRange(dk)) {
        curTokens += day.tokens;
        curInput += day.input;
        curOutput += day.output;
        curCacheRead += day.cacheRead;
        curCacheWrite += day.cacheWrite;
        curCalls += day.calls;
        curSessions.add(sKey);
        curActiveDaySet.add(dk);

        const dowMon = (parseLocalDayKey(dk).getDay() + 6) % 7;
        for (const [hKey, hb] of Object.entries(day.hours || {})) {
          const h = Number(hKey);
          if (!Number.isInteger(h) || h < 0 || h > 23) continue;
          hourlyMatrix[dowMon][h].tokens += hb.tokens;
          hourlyMatrix[dowMon][h].calls += hb.calls;
          if (dk === todayKey) {
            todayHourly[h].tokens += hb.tokens;
            todayHourly[h].input += hb.input;
            todayHourly[h].output += hb.output;
            todayHourly[h].cacheRead += hb.cacheRead;
            todayHourly[h].calls += hb.calls;
          }
        }

        for (const [mName, mb] of Object.entries(day.models || {})) {
          if (mb.tokens <= 0 && mb.calls <= 0) continue;
          let mEntry = modelAgg.get(mName);
          if (!mEntry) {
            mEntry = { tokens: 0, input: 0, output: 0, cacheRead: 0, calls: 0, durSec: 0 };
            modelAgg.set(mName, mEntry);
          }
          mEntry.tokens += mb.tokens;
          mEntry.input += mb.input;
          mEntry.output += mb.output;
          mEntry.cacheRead += mb.cacheRead;
          mEntry.calls += mb.calls;
          mEntry.durSec += mb.durSec || 0;
        }
      } else if (inPrevRange(dk)) {
        prevTokens += day.tokens;
        prevCalls += day.calls;
      }
    }
  }

  // Attribute active minutes to current range, previous range, hourly matrix, and today hourly trend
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

  for (const [hk, mins] of activeDist.byDayHour) {
    const sep = hk.indexOf('|');
    if (sep < 0) continue;
    const dk = hk.slice(0, sep);
    const h = Number(hk.slice(sep + 1));
    if (dk > todayKey || !Number.isInteger(h) || h < 0 || h > 23) continue;
    if (inCurRange(dk)) {
      const dowMon = (parseLocalDayKey(dk).getDay() + 6) % 7;
      hourlyMatrix[dowMon][h].minutes += mins;
      if (dk === todayKey) {
        todayHourly[h].minutes += mins;
      }
    }
  }

  // Round hourly matrix minutes neatly
  for (let r = 0; r < 7; r += 1) {
    for (let h = 0; h < 24; h += 1) {
      hourlyMatrix[r][h].minutes = Math.round(hourlyMatrix[r][h].minutes * 10) / 10;
    }
  }
  for (let h = 0; h < 24; h += 1) {
    todayHourly[h].minutes = Math.round(todayHourly[h].minutes * 10) / 10;
  }

  // Compute spanDays for 'all' range
  if (range === 'all') {
    const sortedDays = [...dayAgg.keys()].sort();
    if (sortedDays.length > 0) {
      const first = parseLocalDayKey(sortedDays[0]).getTime();
      spanDays = Math.max(1, Math.round((today.getTime() - first) / 86_400_000) + 1);
    } else {
      spanDays = 1;
    }
  }

  // Build 26-week calendar
  const calKeys = buildCalendarDayKeys(nowMs, HOME_CALENDAR_WEEKS);
  const calendar: HomeCalendarCell[] = [];
  let activeDays26w = 0;
  for (const dk of calKeys) {
    const dEntry = dayAgg.get(dk);
    const mins = Math.round((activeDist.byDay.get(dk) ?? 0) * 10) / 10;
    const tokens = dEntry?.tokens ?? 0;
    const calls = dEntry?.calls ?? 0;
    const sessions = dEntry?.sessions.size ?? 0;
    if (calls > 0 || tokens > 0) activeDays26w += 1;
    calendar.push({ date: dk, tokens, calls, minutes: mins, sessions });
  }

  // Compute streaks across all active days (gracefully preserve streak if today hasn't started yet)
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

  // Build trend items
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

  // Build model distribution with pro-rata active minutes attribution
  const rawModels = [...modelAgg.entries()].sort(
    (a, b) => b[1].tokens - a[1].tokens || b[1].calls - a[1].calls || a[0].localeCompare(b[0])
  );
  const sumDurSec = rawModels.reduce((acc, [, m]) => acc + m.durSec, 0);
  const sumCalls = rawModels.reduce((acc, [, m]) => acc + m.calls, 0);

  const models: HomeModelStat[] = rawModels.slice(0, 6).map(([id, m]) => {
    const denom = m.cacheRead + m.input;
    const weight = sumDurSec > 0 ? m.durSec / sumDurSec : sumCalls > 0 ? m.calls / sumCalls : 0;
    return {
      id,
      tokens: m.tokens,
      input: m.input,
      output: m.output,
      cacheRead: m.cacheRead,
      calls: m.calls,
      minutes: Math.round(curMinutes * weight * 10) / 10,
      cacheHitRate: denom > 0 ? m.cacheRead / denom : null,
    };
  });

  if (rawModels.length > 6) {
    let oTok = 0;
    let oIn = 0;
    let oOut = 0;
    let oCR = 0;
    let oCalls = 0;
    let oDur = 0;
    for (let i = 6; i < rawModels.length; i += 1) {
      const m = rawModels[i][1];
      oTok += m.tokens;
      oIn += m.input;
      oOut += m.output;
      oCR += m.cacheRead;
      oCalls += m.calls;
      oDur += m.durSec;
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
      minutes: Math.round(curMinutes * oWeight * 10) / 10,
      cacheHitRate: oDenom > 0 ? oCR / oDenom : null,
    });
  }

  const totalCacheDenom = curCacheRead + curInput;
  const cacheHitRate = totalCacheDenom > 0 ? curCacheRead / totalCacheDenom : null;
  const topModel = models.length > 0 ? models[0].id : '';

  return {
    generatedAtMs: nowMs,
    range,
    projectId: activeProject,
    projects,
    summary: {
      tokens: curTokens,
      input: curInput,
      output: curOutput,
      cacheRead: curCacheRead,
      cacheWrite: curCacheWrite,
      calls: curCalls,
      sessions: curSessions.size,
      activeDays: curActiveDaySet.size,
      spanDays,
      minutes: Math.round(curMinutes * 10) / 10,
      cacheHitRate,
      topModel,
    },
    previous:
      prevDaySet !== null
        ? {
            tokens: prevTokens,
            calls: prevCalls,
            minutes: Math.round(prevMinutes * 10) / 10,
          }
        : null,
    streak: {
      currentDays,
      longestDays,
      activeDays26w,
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

export function pickMetricValue(
  metric: HomeMetric,
  item: { tokens: number; calls: number; minutes: number }
): number {
  if (metric === 'calls') return item.calls || 0;
  if (metric === 'minutes') return item.minutes || 0;
  return item.tokens || 0;
}

export function computeHeatLevel(value: number, maxValue: number): 0 | 1 | 2 | 3 | 4 {
  if (!Number.isFinite(value) || value <= 0 || !Number.isFinite(maxValue) || maxValue <= 0) {
    return 0;
  }
  const r = value / maxValue;
  if (r <= 0.22) return 1;
  if (r <= 0.48) return 2;
  if (r <= 0.76) return 3;
  return 4;
}

export function computeDelta(cur: number, prev: number | null | undefined): MetricDelta {
  if (prev === null || prev === undefined || !Number.isFinite(prev) || prev <= 0) {
    return { pct: null, dir: 'flat' };
  }
  const pct = ((cur - prev) / prev) * 100;
  if (!Number.isFinite(pct) || Math.abs(pct) < 0.5) {
    return { pct: 0, dir: 'flat' };
  }
  return {
    pct: Math.round(pct * 10) / 10,
    dir: pct > 0 ? 'up' : 'down',
  };
}

export function computePeakHourBlock(
  hourlyMatrix: readonly (readonly HomeHourlyCell[])[],
  metric: HomeMetric
): PeakHourBlock {
  const hourTotals = new Array<number>(24).fill(0);
  for (let r = 0; r < hourlyMatrix.length; r += 1) {
    const row = hourlyMatrix[r];
    if (!row) continue;
    for (let h = 0; h < 24; h += 1) {
      const cell = row[h];
      if (cell) hourTotals[h] += pickMetricValue(metric, cell);
    }
  }
  let bestStart = 0;
  let bestSum = 0;
  for (let h = 0; h < 24; h += 1) {
    let sum4 = 0;
    for (let k = 0; k < 4; k += 1) {
      sum4 += hourTotals[(h + k) % 24];
    }
    if (sum4 > bestSum) {
      bestSum = sum4;
      bestStart = h;
    }
  }
  const endHour = (bestStart + 4) % 24;
  return {
    startHour: bestStart,
    endHour,
    label: bestSum > 0 ? `${pad2(bestStart)}:00–${pad2(endHour)}:00` : '—',
    hasActivity: bestSum > 0,
  };
}

export function computeNiceAxisMax(rawMax: number): number {
  if (!Number.isFinite(rawMax) || rawMax <= 0) return 10;
  const exp = Math.pow(10, Math.floor(Math.log10(rawMax)));
  const frac = rawMax / exp;
  const mult =
    frac <= 1
      ? 1
      : frac <= 1.2
        ? 1.2
        : frac <= 1.5
          ? 1.5
          : frac <= 2
            ? 2
            : frac <= 2.5
              ? 2.5
              : frac <= 3
                ? 3
                : frac <= 4
                  ? 4
                  : frac <= 5
                    ? 5
                    : frac <= 6
                      ? 6
                      : frac <= 8
                        ? 8
                        : 10;
  return mult * exp;
}

export function formatHomeTokens(n: number, locale: HomeLocale): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (locale === 'zh') {
    if (n >= 1e8) return `${(n / 1e8).toFixed(2).replace(/\.?0+$/, '')}亿`;
    if (n >= 1e6) return `${Math.round(n / 1e4).toLocaleString('zh-CN')}万`;
    if (n >= 1e4) return `${(n / 1e4).toFixed(1).replace(/\.0$/, '')}万`;
    return Math.round(n).toLocaleString('zh-CN');
  }
  if (n >= 1e9) return `${(n / 1e9).toFixed(2).replace(/\.?0+$/, '')}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1).replace(/\.0$/, '')}K`;
  return Math.round(n).toLocaleString('en-US');
}

export function formatHomeCount(n: number, locale: HomeLocale): string {
  const v = Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
  return v.toLocaleString(locale === 'zh' ? 'zh-CN' : 'en-US');
}

export function formatHomeDuration(minutes: number, locale: HomeLocale): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return locale === 'zh' ? '0m' : '0m';
  const m = Math.round(minutes);
  if (m < 60) return `${m}m`;
  const h = m / 60;
  if (h < 10) return `${h.toFixed(1).replace(/\.0$/, '')}h`;
  return `${Math.round(h)}h`;
}

export function formatHomeMetric(
  metric: HomeMetric,
  item: { tokens: number; calls: number; minutes: number },
  locale: HomeLocale
): string {
  if (metric === 'calls') {
    const c = formatHomeCount(item.calls, locale);
    return locale === 'zh' ? `${c} 次` : c;
  }
  if (metric === 'minutes') return formatHomeDuration(item.minutes, locale);
  return formatHomeTokens(item.tokens, locale);
}

export function formatProjectDisplayName(
  projectId: string,
  nameMap: ReadonlyMap<string, string>,
  locale: HomeLocale
): string {
  const raw = String(projectId || '').trim();
  if (!raw || raw === OUTSIDE_PROJECT_ID) {
    return locale === 'zh' ? '项目外' : 'Outside Project';
  }
  if (raw === CLI_PROJECT_ID) {
    return locale === 'zh' ? 'CLI 项目' : 'CLI Project';
  }
  const hit = nameMap.get(raw);
  if (hit && hit.trim()) return hit.trim();
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(raw)) {
    return `${locale === 'zh' ? '项目' : 'Project'} ${raw.slice(0, 6)}`;
  }
  return raw;
}

export interface HomeStrings {
  panelAria: string;
  tabIntensity: string;
  tabTrends: string;
  allProjects: string;
  projectFilterAria: string;
  ranges: Record<HomeRange, string>;
  hmCalendar: string;
  hmHourly: string;
  metrics: Record<HomeMetric, string>;
  metricLabels: Record<HomeMetric, string>;
  tileCallsAndDur: string;
  tileTotalTokens: string;
  tileActiveDays: string;
  tilePeakWindow: string;
  tileCacheHit: string;
  allPeriodBadge: string;
  vsYesterday: string;
  dailyAvgPrefix: string;
  estPrefix: string;
  sessionsUnit: string;
  callsUnit: string;
  daysUnit: string;
  streakPrefix: string;
  peakPrefix: string;
  favModelPrefix: string;
  legendLow: string;
  legendHigh: string;
  localOnlyNote: string;
  trendHourlyTitle: string;
  trendDailyTitle: string;
  legendOutput: string;
  legendInput: string;
  legendCache: string;
  modelsTitle: string;
  cacheShort: string;
  otherModel: string;
  todayTag: string;
  noActivityDay: string;
  noActivityHour: string;
  noActivityShort: string;
  emptyTitle: string;
  emptyDesc: string;
  errorTitle: string;
  retryBtn: string;
  weekdayShort: readonly string[];
  weekdayFull: readonly string[];
  formatMonth: (monthIndex0: number) => string;
  formatDayTitle: (dayKey: string) => string;
  formatDayShort: (dayKey: string) => string;
  formatHourShort: (hour: number) => string;
  formatSelectedDayFoot: (dateLabel: string, tok: string, calls: string, dur: string) => string;
  formatCalendarFoot: (active26w: number, curStreak: number, maxStreak: number) => string;
  formatHourlyFoot: (peakRange: string, calls: string) => string;
  formatTooltipLine: (tok: string, calls: string, dur: string, sessions?: number) => string;
  formatTrendTokenTooltip: (tok: string, outTok: string, inTok: string, calls: string, dur: string) => string;
}

const EN_HOME_STRINGS: HomeStrings = {
  panelAria: 'Work Intensity Panel',
  tabIntensity: 'Intensity',
  tabTrends: 'Trends & Models',
  allProjects: 'All projects',
  projectFilterAria: 'Filter by project',
  ranges: { today: 'Today', '7d': '7d', '30d': '30d', all: 'All' },
  hmCalendar: '26w Calendar',
  hmHourly: '7×24 Hourly',
  metrics: { tokens: 'Tokens', calls: 'Requests', minutes: 'Duration' },
  metricLabels: { tokens: 'Total Tokens', calls: 'Requests', minutes: 'Est. Active' },
  tileCallsAndDur: 'Requests & Time',
  tileTotalTokens: 'Total Tokens',
  tileActiveDays: 'Active Days',
  tilePeakWindow: 'Peak Window',
  tileCacheHit: 'Cache Hit',
  allPeriodBadge: 'All time',
  vsYesterday: 'vs yesterday',
  dailyAvgPrefix: 'Avg ',
  estPrefix: 'Est. ',
  sessionsUnit: 'sessions',
  callsUnit: 'req',
  daysUnit: 'd',
  streakPrefix: 'Streak ',
  peakPrefix: 'Peak ',
  favModelPrefix: 'Top ',
  legendLow: 'Less',
  legendHigh: 'More',
  localOnlyNote: 'Local saved sessions only',
  trendHourlyTitle: 'Today hourly trend',
  trendDailyTitle: 'Recent daily trend',
  legendOutput: 'Out',
  legendInput: 'In',
  legendCache: 'Cache',
  modelsTitle: 'Model distribution',
  cacheShort: 'Cache',
  otherModel: 'Other',
  todayTag: 'Today',
  noActivityDay: 'No activity on this day',
  noActivityHour: 'No activity in this hour',
  noActivityShort: 'No activity',
  emptyTitle: 'No local sessions match this filter',
  emptyDesc: 'Start a conversation or switch to All projects / 30d to view recent intensity.',
  errorTitle: 'Unable to load local activity data',
  retryBtn: 'Retry',
  weekdayShort: ['M', '', 'W', '', 'F', '', 'S'],
  weekdayFull: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
  formatMonth: (m0) => ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m0] ?? '',
  formatDayTitle: (dk) => {
    const [, m, d] = dk.split('-').map(Number);
    const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][(m || 1) - 1] ?? '';
    return `${mon} ${d}`;
  },
  formatDayShort: (dk) => {
    const [, m, d] = dk.split('-').map(Number);
    return `${m}/${d}`;
  },
  formatHourShort: (h) => `${pad2(h)}h`,
  formatSelectedDayFoot: (dateLabel, tok, calls, dur) =>
    `${dateLabel} · ${tok} tok · ${calls} req · Est. ${dur} (click again to clear)`,
  formatCalendarFoot: (active26w, curStreak, maxStreak) =>
    `26w active ${active26w}d · Streak ${curStreak}d · Best ${maxStreak}d`,
  formatHourlyFoot: (peakRange, calls) => `Peak 4h ${peakRange} · ${calls} requests`,
  formatTooltipLine: (tok, calls, dur, sessions) =>
    `${tok} tok · ${calls} req · Est. ${dur}${sessions ? ` · ${sessions} sess` : ''}`,
  formatTrendTokenTooltip: (tok, outTok, inTok, calls, dur) =>
    `${tok} tok (Out ${outTok} / In ${inTok}) · ${calls} req · ${dur}`,
};

const ZH_HOME_STRINGS: HomeStrings = {
  panelAria: '首页工作强度面板',
  tabIntensity: '工作强度',
  tabTrends: '趋势与模型',
  allProjects: '全部项目',
  projectFilterAria: '按项目筛选',
  ranges: { today: '今日', '7d': '7天', '30d': '30天', all: '全部' },
  hmCalendar: '26 周日历',
  hmHourly: '7×24 分时',
  metrics: { tokens: '按 Token', calls: '按次数', minutes: '按时长' },
  metricLabels: { tokens: '总 Token', calls: '请求次数', minutes: '估算时长' },
  tileCallsAndDur: '请求与时长',
  tileTotalTokens: '总 Token',
  tileActiveDays: '活跃天数',
  tilePeakWindow: '高峰时段',
  tileCacheHit: '缓存命中率',
  allPeriodBadge: '全周期',
  vsYesterday: '较昨日对比',
  dailyAvgPrefix: '日均 ',
  estPrefix: '估算 ',
  sessionsUnit: '会话',
  callsUnit: '次请求',
  daysUnit: '天',
  streakPrefix: '连续 ',
  peakPrefix: '高峰 ',
  favModelPrefix: '主力 ',
  legendLow: '低',
  legendHigh: '高',
  localOnlyNote: '仅统计本机已保存会话',
  trendHourlyTitle: '今日分时趋势',
  trendDailyTitle: '近期每日趋势',
  legendOutput: '输出',
  legendInput: '输入',
  legendCache: '缓存',
  modelsTitle: '模型分布',
  cacheShort: '缓存',
  otherModel: '其他模型',
  todayTag: '今天',
  noActivityDay: '当日无活动',
  noActivityHour: '该时段无活动',
  noActivityShort: '无活动',
  emptyTitle: '该筛选条件下暂无本地会话记录',
  emptyDesc: '开始一段新对话，或切换为「全部项目 / 30天」查看历史工作强度。',
  errorTitle: '暂时无法读取本地工作统计',
  retryBtn: '重试',
  weekdayShort: ['一', '', '三', '', '五', '', '日'],
  weekdayFull: ['周一', '周二', '周三', '周四', '周五', '周六', '周日'],
  formatMonth: (m0) => `${m0 + 1}月`,
  formatDayTitle: (dk) => {
    const [, m, d] = dk.split('-').map(Number);
    return `${m}月${d}日`;
  },
  formatDayShort: (dk) => {
    const [, m, d] = dk.split('-').map(Number);
    return `${m}/${d}`;
  },
  formatHourShort: (h) => `${pad2(h)}时`,
  formatSelectedDayFoot: (dateLabel, tok, calls, dur) =>
    `已选 ${dateLabel} · ${tok} Token · ${calls} 次请求 · 估算 ${dur}（再次点击取消）`,
  formatCalendarFoot: (active26w, curStreak, maxStreak) =>
    `近 26 周活跃 ${active26w} 天 · 当前连续 ${curStreak} 天 · 最长 ${maxStreak} 天`,
  formatHourlyFoot: (peakRange, calls) => `高峰 4 小时 ${peakRange} · 当前周期共 ${calls} 次请求`,
  formatTooltipLine: (tok, calls, dur, sessions) =>
    `Token ${tok} · ${calls} 次请求 · 估算 ${dur}${sessions ? ` · ${sessions} 会话` : ''}`,
  formatTrendTokenTooltip: (tok, outTok, inTok, calls, dur) =>
    `Token ${tok}（出 ${outTok} / 入 ${inTok}）· ${calls} 次 · ${dur}`,
};

export function getHomeStrings(locale: HomeLocale): HomeStrings {
  return locale === 'zh' ? ZH_HOME_STRINGS : EN_HOME_STRINGS;
}
