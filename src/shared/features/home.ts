import { cleanModelLabel } from './quota.ts';
import { METRIC_GAP } from '../ui/text.ts';
import {
  extractLastViewedMs,
  extractRunningFromStoreState,
  parseProtobufTimestampMs,
  type TrajectorySummaryLike,
} from './sidebar.ts';

export type HomeRange = 'today' | '7d' | '30d' | 'all';
export type HomeMetric = 'tokens' | 'calls' | 'minutes';
export type HomeViewTab = 'intensity' | 'trends';
export type HomeHeatmapMode = 'calendar' | 'hourly';
export type HomeLocale = 'en' | 'zh';
export type HomeIntensityPersona =
  | 'nightOwl'
  | 'weekendWarrior'
  | 'surge'
  | 'marathon'
  | 'deepFocus'
  | 'tokenBurner'
  | 'steady'
  | 'chill';
export type HomePersonaTone = 'warn' | 'accent' | 'ok' | 'muted';
export type HomeLiveEventKind =
  | 'multiRunning'
  | 'singleRunning'
  | 'unreadDone'
  | 'streakPending'
  | 'lateNightNow'
  | 'earlyBirdNow'
  | 'fridaySprint'
  | 'streakRecord';
export type HomeCallOutcome = 'ok' | 'err';

export interface HomeLiveSignals {
  nowMs: number;
  runningCount: number;
  unreadDoneCount: number;
}

export interface HomeStatusBanner {
  kind: HomeLiveEventKind | HomeIntensityPersona;
  isLive: boolean;
  tone: HomePersonaTone;
  label: string;
  quip: string;
}

export const HOME_PERSONA_TONE: Readonly<Record<HomeIntensityPersona, HomePersonaTone>> = {
  nightOwl: 'warn',
  weekendWarrior: 'warn',
  surge: 'warn',
  marathon: 'accent',
  deepFocus: 'accent',
  tokenBurner: 'warn',
  steady: 'ok',
  chill: 'muted',
};

export const HOME_LIVE_TONE: Readonly<Record<HomeLiveEventKind, HomePersonaTone>> = {
  multiRunning: 'accent',
  singleRunning: 'accent',
  unreadDone: 'ok',
  streakPending: 'warn',
  lateNightNow: 'warn',
  earlyBirdNow: 'ok',
  fridaySprint: 'warn',
  streakRecord: 'accent',
};

export const HOME_RANGES: readonly HomeRange[] = ['today', '7d', '30d', 'all'];
export const HOME_METRICS: readonly HomeMetric[] = ['tokens', 'calls', 'minutes'];
export const HOME_CALENDAR_WEEKS = 52;
export const HOME_MODEL_HEALTH_SLOTS = 24;
export const HOME_SPARKLINE_DAYS = 14;
export const HOME_LATE_NIGHT_WARN_PCT = 15;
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
  errors: number;
  durSec: number;
}

export interface CachedDayBucket {
  tokens: number;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  calls: number;
  errors: number;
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
  /** Recent per-model call outcomes as [epochSec, ok (1=ok, 0=err)], sorted ascending, capped at HOME_MODEL_HEALTH_SLOTS. */
  recentModelCalls?: Record<string, Array<[number, 0 | 1]>>;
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
  errors: number;
  sessions: number;
  activeDays: number;
  spanDays: number;
  minutes: number;
  cacheHitRate: number | null;
  topModel: string;
  topProjectId: string;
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
  errors: number;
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
  errors: number;
  minutes: number;
  cacheHitRate: number | null;
  recentOutcomes: HomeCallOutcome[];
}

export interface HomeSparklineData {
  isHourly: boolean;
  minutes: number[];
  tokens: number[];
  calls: number[];
  active14d: boolean[];
}

export interface HomeRhythmBucket {
  id: 'morning' | 'afternoon' | 'evening' | 'lateNight';
  pct: number;
  isLateNight: boolean;
}

export interface HomeRhythmBreakdown {
  buckets: HomeRhythmBucket[];
  lateNightPct: number;
  weekdayPct: number;
  weekendPct: number;
  hasActivity: boolean;
}

export interface HomeAnalyticsSnapshot {
  generatedAtMs: number;
  range: HomeRange;
  projectId: string;
  projects: HomeProjectSummary[];
  summary: HomePeriodSummary;
  previous: HomePeriodComparison | null;
  pace: HomeIntensityPersona;
  sparkline: HomeSparklineData;
  streak: {
    currentDays: number;
    longestDays: number;
    activeDays52w: number;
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

  // Build project summaries for the custom popover (current-range breakdown while keeping historical projects selectable)
  const projectMap = new Map<
    string,
    {
      tokens: number;
      calls: number;
      allTokens: number;
      allCalls: number;
      sessions: Set<string>;
      spans: Array<[number, number]>;
    }
  >();
  for (const rec of records) {
    const pid = resolvedProjects.get(rec.cascadeId) ?? OUTSIDE_PROJECT_ID;
    let entry = projectMap.get(pid);
    if (!entry) {
      entry = {
        tokens: 0,
        calls: 0,
        allTokens: 0,
        allCalls: 0,
        sessions: new Set<string>(),
        spans: [],
      };
      projectMap.set(pid, entry);
    }
    let hasRangeUsage = false;
    for (const [dk, day] of Object.entries(rec.days || {})) {
      if (dk > todayKey) continue;
      if (day.tokens <= 0 && day.calls <= 0) continue;
      entry.allTokens += day.tokens;
      entry.allCalls += day.calls;
      if (inCurRange(dk)) {
        entry.tokens += day.tokens;
        entry.calls += day.calls;
        hasRangeUsage = true;
      }
    }
    if (hasRangeUsage) {
      entry.sessions.add(sessionGroupKey(rec));
    }
    if (rec.activeSpans?.length) {
      for (const sp of rec.activeSpans) entry.spans.push(sp);
    }
  }

  const projectsWithAll: Array<HomeProjectSummary & { allTokens: number }> = [];
  for (const [id, info] of projectMap) {
    if (info.allTokens <= 0 && info.allCalls <= 0) continue;
    const merged = mergeActiveSpans(info.spans);
    const dist = distributeSpansByDayAndHour(merged);
    let rangeMins = 0;
    for (const [dk, mins] of dist.byDay) {
      if (dk <= todayKey && inCurRange(dk)) rangeMins += mins;
    }
    projectsWithAll.push({
      id,
      tokens: info.tokens,
      calls: info.calls,
      sessions: info.sessions.size,
      minutes: Math.round(rangeMins * 10) / 10,
      allTokens: info.allTokens,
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

  // Aggregate per-day totals across filtered records (for 52w calendar + streaks + daily trends + sparklines)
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
  let curErrors = 0;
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
      errors: number;
      durSec: number;
    }
  >();

  const modelEventsMap = new Map<string, Array<[number, 0 | 1]>>();

  for (const rec of filteredRecords) {
    const sKey = sessionGroupKey(rec);
    for (const [dk, day] of Object.entries(rec.days || {})) {
      if (dk > todayKey) continue;
      if (day.tokens <= 0 && day.calls <= 0) continue;
      const dayErrors = day.errors || 0;

      let dEntry = dayAgg.get(dk);
      if (!dEntry) {
        dEntry = {
          tokens: 0,
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          calls: 0,
          errors: 0,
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
      dEntry.errors += dayErrors;
      dEntry.sessions.add(sKey);

      if (inCurRange(dk)) {
        curTokens += day.tokens;
        curInput += day.input;
        curOutput += day.output;
        curCacheRead += day.cacheRead;
        curCacheWrite += day.cacheWrite;
        curCalls += day.calls;
        curErrors += dayErrors;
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
            mEntry = {
              tokens: 0,
              input: 0,
              output: 0,
              cacheRead: 0,
              calls: 0,
              errors: 0,
              durSec: 0,
            };
            modelAgg.set(mName, mEntry);
          }
          mEntry.tokens += mb.tokens;
          mEntry.input += mb.input;
          mEntry.output += mb.output;
          mEntry.cacheRead += mb.cacheRead;
          mEntry.calls += mb.calls;
          mEntry.errors += mb.errors || 0;
          mEntry.durSec += mb.durSec || 0;
        }
      } else if (inPrevRange(dk)) {
        prevTokens += day.tokens;
        prevCalls += day.calls;
      }
    }

    if (rec.recentModelCalls) {
      for (const [mName, events] of Object.entries(rec.recentModelCalls)) {
        if (!Array.isArray(events) || events.length === 0) continue;
        for (const pair of events) {
          const tsSec = Number(pair[0]);
          if (!Number.isFinite(tsSec) || tsSec <= 0) continue;
          const dk = formatLocalDayKey(tsSec * 1000);
          if (dk > todayKey || !inCurRange(dk)) continue;
          let list = modelEventsMap.get(mName);
          if (!list) {
            list = [];
            modelEventsMap.set(mName, list);
          }
          list.push([tsSec, pair[1] === 0 ? 0 : 1]);
        }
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

  // Build 52-week calendar
  const calKeys = buildCalendarDayKeys(nowMs, HOME_CALENDAR_WEEKS);
  const calendar: HomeCalendarCell[] = [];
  let activeDays52w = 0;
  for (const dk of calKeys) {
    const dEntry = dayAgg.get(dk);
    const mins = Math.round((activeDist.byDay.get(dk) ?? 0) * 10) / 10;
    const tokens = dEntry?.tokens ?? 0;
    const calls = dEntry?.calls ?? 0;
    const errors = dEntry?.errors ?? 0;
    const sessions = dEntry?.sessions.size ?? 0;
    if (calls > 0 || tokens > 0) activeDays52w += 1;
    calendar.push({ date: dk, tokens, calls, errors, minutes: mins, sessions });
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

  // Build KPI sparklines (today: 24h; other ranges: trailing 14 days) + 14-day activity strip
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

  const toRecentOutcomes = (events: Array<[number, 0 | 1]> | undefined): HomeCallOutcome[] => {
    if (!events || events.length === 0) return [];
    const sorted = events.slice().sort((a, b) => a[0] - b[0]);
    const tail = sorted.slice(-HOME_MODEL_HEALTH_SLOTS);
    return tail.map(([, ok]) => (ok === 1 ? 'ok' : 'err'));
  };

  // Build model distribution with pro-rata active minutes attribution + recent call health strip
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
      errors: m.errors,
      minutes: Math.round(curMinutes * weight * 10) / 10,
      cacheHitRate: denom > 0 ? m.cacheRead / denom : null,
      recentOutcomes: toRecentOutcomes(modelEventsMap.get(id)),
    };
  });

  if (rawModels.length > 6) {
    let oTok = 0;
    let oIn = 0;
    let oOut = 0;
    let oCR = 0;
    let oCalls = 0;
    let oErrors = 0;
    let oDur = 0;
    const oEvents: Array<[number, 0 | 1]> = [];
    for (let i = 6; i < rawModels.length; i += 1) {
      const [mId, m] = rawModels[i];
      oTok += m.tokens;
      oIn += m.input;
      oOut += m.output;
      oCR += m.cacheRead;
      oCalls += m.calls;
      oErrors += m.errors;
      oDur += m.durSec;
      const evs = modelEventsMap.get(mId);
      if (evs) {
        for (const pair of evs) oEvents.push(pair);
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
    sessions: curSessions.size,
    activeDays: curActiveDaySet.size,
    spanDays,
    minutes: Math.round(curMinutes * 10) / 10,
    cacheHitRate,
    topModel,
    topProjectId,
  };
  const previous: HomePeriodComparison | null =
    prevDaySet !== null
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

export interface HomePersonaInput {
  summary: Pick<HomePeriodSummary, 'tokens' | 'calls' | 'minutes' | 'activeDays' | 'spanDays'>;
  previous?: HomePeriodComparison | null;
  range: HomeRange;
  projectId?: string;
  lateNightPct?: number;
  weekendPct?: number;
  streakDays?: number;
  topProjectShare?: number;
  activeProjectCount?: number;
}

export function resolveHomePersona(input: HomePersonaInput): HomeIntensityPersona {
  const { summary, previous, range } = input;
  if (summary.calls <= 0 && summary.tokens <= 0 && summary.minutes <= 0) {
    return 'chill';
  }
  const denomDays = Math.max(1, range === 'all' ? summary.activeDays : summary.spanDays);
  const avgDailyHours = summary.minutes / denomDays / 60;
  const deltaMin =
    range === 'all' ? { pct: null, dir: 'flat' as const } : computeDelta(summary.minutes, previous?.minutes);
  const isHigh = avgDailyHours >= 5.5 || (deltaMin.pct !== null && deltaMin.pct >= 20);
  const lateNightPct = input.lateNightPct ?? 0;
  const weekendPct = input.weekendPct ?? 0;
  const streakDays = input.streakDays ?? 0;
  const topProjectShare = input.topProjectShare ?? 0;
  const activeProjectCount = input.activeProjectCount ?? 0;
  const isAllProjects = !input.projectId || input.projectId === 'all';

  if ((isHigh && lateNightPct >= HOME_LATE_NIGHT_WARN_PCT) || (avgDailyHours >= 2 && lateNightPct >= 30)) {
    return 'nightOwl';
  }
  if (range !== 'today' && avgDailyHours >= 2.5 && weekendPct >= 30) {
    return 'weekendWarrior';
  }
  if (range !== 'all' && deltaMin.pct !== null && deltaMin.pct >= 40 && avgDailyHours >= 2.5) {
    return 'surge';
  }
  if (streakDays >= 10 && avgDailyHours >= 2.5) {
    return 'marathon';
  }
  if (isAllProjects && activeProjectCount >= 2 && topProjectShare >= 0.75 && avgDailyHours >= 2.5) {
    return 'deepFocus';
  }
  if (isHigh || summary.tokens >= 1_000_000_000) {
    return 'tokenBurner';
  }
  if (avgDailyHours >= 2) {
    return 'steady';
  }
  return 'chill';
}

export function computeRhythmBreakdown(
  hourlyMatrix: readonly (readonly HomeHourlyCell[])[],
  metric: HomeMetric
): HomeRhythmBreakdown {
  const bVals = [0, 0, 0, 0];
  let weekdayVal = 0;
  let weekendVal = 0;

  for (let r = 0; r < hourlyMatrix.length; r += 1) {
    const row = hourlyMatrix[r];
    if (!row) continue;
    const isWeekend = r >= 5;
    for (let h = 0; h < 24; h += 1) {
      const cell = row[h];
      if (!cell) continue;
      const v = pickMetricValue(metric, cell);
      if (v <= 0) continue;
      if (isWeekend) weekendVal += v;
      else weekdayVal += v;
      if (h >= 6 && h < 12) bVals[0] += v;
      else if (h >= 12 && h < 18) bVals[1] += v;
      else if (h >= 18 && h < 23) bVals[2] += v;
      else bVals[3] += v;
    }
  }

  const total = bVals[0] + bVals[1] + bVals[2] + bVals[3];
  if (total <= 0) {
    return {
      buckets: [
        { id: 'morning', pct: 0, isLateNight: false },
        { id: 'afternoon', pct: 0, isLateNight: false },
        { id: 'evening', pct: 0, isLateNight: false },
        { id: 'lateNight', pct: 0, isLateNight: true },
      ],
      lateNightPct: 0,
      weekdayPct: 0,
      weekendPct: 0,
      hasActivity: false,
    };
  }

  const pct0 = Math.round((bVals[0] / total) * 100);
  const pct1 = Math.round((bVals[1] / total) * 100);
  const pct2 = Math.round((bVals[2] / total) * 100);
  const pct3 = Math.round((bVals[3] / total) * 100);
  const wkTotal = weekdayVal + weekendVal;
  const weekdayPct = wkTotal > 0 ? Math.round((weekdayVal / wkTotal) * 100) : 0;
  const weekendPct = wkTotal > 0 ? 100 - weekdayPct : 0;

  return {
    buckets: [
      { id: 'morning', pct: pct0, isLateNight: false },
      { id: 'afternoon', pct: pct1, isLateNight: false },
      { id: 'evening', pct: pct2, isLateNight: false },
      { id: 'lateNight', pct: pct3, isLateNight: true },
    ],
    lateNightPct: pct3,
    weekdayPct,
    weekendPct,
    hasActivity: true,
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
  collapsedRanges: Record<HomeRange, string>;
  paceLabels: Record<HomeIntensityPersona, string>;
  paceQuips: Record<HomeIntensityPersona, readonly string[]>;
  collapseTitle: string;
  expandTitle: string;
  hmCalendar: string;
  hmHourly: string;
  metrics: Record<HomeMetric, string>;
  tileActiveTime: string;
  tileTotalTokens: string;
  tileRequestsHealth: string;
  tileStreakFocus: string;
  allPeriodBadge: string;
  dailyAvgPrefix: string;
  lateNightPrefix: string;
  cacheRatePrefix: string;
  outputShortPrefix: string;
  stableAllText: string;
  okRateSuffix: string;
  errorsSuffix: string;
  sessionsUnit: string;
  daysUnit: string;
  streakPrefix: string;
  focusProjectPrefix: string;
  favModelPrefix: string;
  peakWindowTitle: string;
  rhythmLabels: Record<HomeRhythmBucket['id'], string>;
  weekdayPrefix: string;
  weekendPrefix: string;
  legendLow: string;
  legendHigh: string;
  localOnlyNote: string;
  trendHourlyTitle: string;
  trendDailyTitle: string;
  legendOutput: string;
  legendInput: string;
  legendCache: string;
  modelsTitle: string;
  modelsHealthHint: string;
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
  formatDayTitle: (dayKey: string) => string;
  formatDayShort: (dayKey: string) => string;
  formatDayPadded: (dayKey: string) => string;
  formatHourShort: (hour: number) => string;
  formatSelectedDayFoot: (dateLabel: string, dur: string, tok: string, calls: string) => string;
  formatCalendarFoot: (active52w: number, maxStreak: number) => string;
  hourlyFootNote: string;
  formatTooltipLine: (dur: string, tok: string, calls: string, errors?: number, sessions?: number) => string;
  formatTrendTokenTooltip: (tok: string, outTok: string, inTok: string, calls: string, dur: string) => string;
  formatHealthTooltipTitle: (modelName: string) => string;
  formatHealthTooltipDetail: (okPct: string, calls: string, errors: number) => string;
  formatCollapsedCalls: (calls: string, okPct: string) => string;
}

const EN_HOME_STRINGS: HomeStrings = {
  panelAria: 'Work Intensity Panel',
  tabIntensity: 'Intensity',
  tabTrends: 'Trends & Models',
  allProjects: 'All projects',
  projectFilterAria: 'Filter by project',
  ranges: { today: 'Today', '7d': '7d', '30d': '30d', all: 'All' },
  collapsedRanges: { today: 'Today', '7d': '7d', '30d': '30d', all: 'All time' },
  paceLabels: {
    nightOwl: 'Night Owl Grind',
    weekendWarrior: 'Weekend Grinder',
    surge: 'Sudden Liftoff',
    marathon: 'Nonstop Streak',
    deepFocus: 'Tunnel Vision',
    tokenBurner: 'Token Shredder',
    steady: 'Cruise Control',
    chill: 'Sipping Tea',
  },
  paceQuips: {
    nightOwl: [
      'The moon already clocked out while you and the agent are still shipping. Get some rest soon.',
      'Late-night screens glow extra bright. Coffee covers tonight, not tomorrow’s yawn.',
      'Everyone else rebooted for the night while you are still having heart-to-hearts with the codebase.',
      'Quiet hours are great for focus, though both your eyes and the fan deserve a break soon.',
      'Still typing at this hour; even the streetlights outside are impressed by your stamina.',
      'The agent never needs sleep, but you do. Wrap up this thought and call it a night.',
    ],
    weekendWarrior: [
      'Everyone else took the weekend off while you and the agent quietly kept pushing.',
      'Nice weekend weather outside, yet the keyboard somehow won the vote again.',
      'Clocking in on a day off. Clearly this idea refused to wait until Monday.',
      'Sneaking in solid progress over the weekend; Monday morning you will thank yourself.',
      'No boss asked for weekend commits, purely driven by flow. Treat yourself to a good drink.',
      'Others spent the weekend on the couch; you spent yours polishing the commit graph.',
    ],
    surge: [
      'Intensity jumped way past the previous stretch. Looks like a big release is brewing.',
      'Output just went straight into launch mode; the agent barely kept up with your pace.',
      'The activity curve just pointed skyward. Must have landed on something exciting to build.',
      'From a gentle warm-up straight to full sprint. Neither your keyboard nor the fan stayed idle.',
      'Momentum is clearly spiking right now. Remember to stand up and stretch between bursts.',
      'Full throttle lately. Keep this pace and that backlog will disappear in no time.',
    ],
    marathon: [
      'Online every single day on a long streak. Those keycaps must be polished shiny by now.',
      'Showing up like clockwork; the agent has practically memorized your daily routine.',
      'With an unbroken run like this, you would already have unlocked the attendance trophy.',
      'Day after day without dropping the thread. Steady deposits always turn into real milestones.',
      'Still going strong after days in a row. Are you secretly running on solar power?',
      'That unbroken row of lit squares on the calendar is pure, earned peace of mind.',
    ],
    deepFocus: [
      'Almost all firepower is locked onto one project, refusing to move on until it yields.',
      'Zero context-switching, eyes fixed on a single repo. Even a Pomodoro timer would salute.',
      'Pouring every ounce of context into one goal is usually how the best work gets made.',
      'No juggling five tabs here; you and this project are officially inseparable lately.',
      'Locked in on one target from start to finish. No wonder its progress bar is flying.',
      'All compute aimed squarely at one spot. Honestly kind of admirable dedication.',
    ],
    tokenBurner: [
      'Full throttle lately, burning through stacks of context fast enough to warm the room.',
      'Typing fast enough to leave smoke trails; the agent’s spinner is practically catching its breath.',
      'Heavy throughput across the board, and thankfully the cache is doing the heavy lifting.',
      'Putting in serious mileage lately. You have definitely earned a proper meal after this.',
      'Nonstop high-volume run; even the model latency is trying its best to keep pace.',
      'All engines firing right now. Grab a glass of water between prompts.',
    ],
    steady: [
      'Smooth, unhurried, and locked in. Just about the nicest rhythm for writing code.',
      'No midnight burnout and no disappearing acts. This steady pace is the one that lasts.',
      'Great flow today, working with the agent like a longtime pair-programming partner.',
      'Right in the pocket. Big problems always shrink down nicely at this tempo.',
      'Balanced, calm, and productive. Ideal marathon posture for shipping solid work.',
      'No dramatic spikes, just dependable progress quietly stacking up day by day.',
    ],
    chill: [
      'Nice and relaxed lately. The agent has pulled up a stool, ready whenever you send a task.',
      'Taking it slow with a cup of tea, recharging before the next big push.',
      'Easygoing tempo today. The best ideas usually wander in right when things quiet down.',
      'Your keyboard finally got a bit of paid leave. Say the word whenever you want to roll.',
      'Unhurried pace for now. Thinking clearly first always makes the coding part smoother.',
      'The agent already has the kettle on and is standing by for your next spark.',
    ],
  },
  collapseTitle: 'Collapse to summary bar',
  expandTitle: 'Expand intensity panel',
  hmCalendar: '52w Calendar',
  hmHourly: '7×24 Hourly',
  metrics: { tokens: 'Tokens', calls: 'Requests', minutes: 'Duration' },
  tileActiveTime: 'Active Time',
  tileTotalTokens: 'Total Tokens',
  tileRequestsHealth: 'Requests & Health',
  tileStreakFocus: 'Streak & Focus',
  allPeriodBadge: 'All time',
  dailyAvgPrefix: 'Avg ',
  lateNightPrefix: 'Late ',
  cacheRatePrefix: 'Cache ',
  outputShortPrefix: 'Out ',
  stableAllText: '100% stable',
  okRateSuffix: ' OK',
  errorsSuffix: ' err',
  sessionsUnit: 'sessions',
  daysUnit: 'd',
  streakPrefix: 'Streak ',
  focusProjectPrefix: 'Focus ',
  favModelPrefix: 'Top ',
  peakWindowTitle: 'Peak 4h window',
  rhythmLabels: {
    morning: 'Morning 06–12',
    afternoon: 'Afternoon 12–18',
    evening: 'Evening 18–23',
    lateNight: 'Late 23–06',
  },
  weekdayPrefix: 'Weekdays ',
  weekendPrefix: 'Weekends ',
  legendLow: 'Less',
  legendHigh: 'More',
  localOnlyNote: 'Local saved sessions only',
  trendHourlyTitle: 'Today hourly trend',
  trendDailyTitle: 'Recent daily trend',
  legendOutput: 'Out',
  legendInput: 'In',
  legendCache: 'Cache',
  modelsTitle: 'Models & recent stability',
  modelsHealthHint: 'Green OK, Red error, Hover for details',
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
  formatDayTitle: (dk) => {
    const [, m, d] = dk.split('-').map(Number);
    const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][(m || 1) - 1] ?? '';
    return `${mon} ${d}`;
  },
  formatDayShort: (dk) => {
    const [, m, d] = dk.split('-').map(Number);
    return `${m}/${d}`;
  },
  formatDayPadded: (dk) => {
    const [, m, d] = dk.split('-').map(Number);
    return `${pad2(m || 1)}/${pad2(d || 1)}`;
  },
  formatHourShort: (h) => `${pad2(h)}h`,
  formatSelectedDayFoot: (dateLabel, dur, tok, calls) =>
    `${dateLabel}${METRIC_GAP}${dur}${METRIC_GAP}${tok} tok${METRIC_GAP}${calls} req (click again to clear)`,
  formatCalendarFoot: (active52w, maxStreak) =>
    `52w active ${active52w}d${METRIC_GAP}Best streak ${maxStreak}d`,
  hourlyFootNote: '7×24 square matrix on left, work rhythm breakdown on right',
  formatTooltipLine: (dur, tok, calls, errors, sessions) =>
    `${dur}, ${tok} tok, ${calls} req${errors ? `, ${errors} err` : ''}${sessions ? `, ${sessions} sess` : ''}`,
  formatTrendTokenTooltip: (tok, outTok, inTok, calls, dur) =>
    `${tok} tok (Out ${outTok} / In ${inTok}), ${calls} req, ${dur}`,
  formatHealthTooltipTitle: (modelName) => `${modelName} (Recent stability)`,
  formatHealthTooltipDetail: (okPct, calls, errors) =>
    `${okPct}% success (${calls} req, ${errors} errors)`,
  formatCollapsedCalls: (calls, okPct) => `${calls} req (${okPct}%)`,
};

const ZH_HOME_STRINGS: HomeStrings = {
  panelAria: '首页工作强度面板',
  tabIntensity: '工作强度',
  tabTrends: '趋势与模型',
  allProjects: '全部项目',
  projectFilterAria: '按项目筛选',
  ranges: { today: '今日', '7d': '7天', '30d': '30天', all: '全部' },
  collapsedRanges: { today: '今日', '7d': '近 7 天', '30d': '近 30 天', all: '累计' },
  paceLabels: {
    nightOwl: '夜猫子肝帝',
    weekendWarrior: '周末还在卷',
    surge: '火力突然起飞',
    marathon: '连肝不断电',
    deepFocus: '单挑死磕中',
    tokenBurner: 'Token 粉碎机',
    steady: '定速巡航中',
    chill: '带薪喝茶中',
  },
  paceQuips: {
    nightOwl: [
      '月亮都打卡下班了，你和 Agent 还在深夜对线，记得早点合上电脑。',
      '凌晨的屏幕格外亮，咖啡续得住精神，可续不住明天的黑眼圈。',
      '别人已经在梦里重启了，你还在和代码谈深夜心事。',
      '夜深人静灵感确实好，但再写两行真该让电脑和眼睛都歇会儿了。',
      '这个点还在敲键盘，连窗外的路灯都开始佩服你的耐力了。',
      'Agent 可以通宵待命不困，你可不行，收个尾早点睡觉吧。',
    ],
    weekendWarrior: [
      '别人周末躺平刷剧，你拉着 Agent 悄悄赶进度，卷得安静又狠。',
      '周末的阳光挺好，不过你的键盘显然比公园长椅更有吸引力。',
      '法定休息日照常开工，看来这波灵感不落地连周末都过不踏实。',
      '趁大家放假偷偷往前冲了一大截，周一打开仓库估计自己都要乐。',
      '周末加班不靠催全靠爱，记得给自己点杯好喝的犒劳一下。',
      '别人把周末交给躺椅和外卖，你把周末交给了提交记录。',
    ],
    surge: [
      '强度比上个周期猛拉一截，这架势是准备连夜赶出一个大版本。',
      '工作量突然开启弹射起步，Agent 差点都没跟上你的手速。',
      '这波输出曲线直接抬头起飞，看来最近撞上了什么好玩的大活。',
      '从慢热瞬间切到狂飙模式，键盘和风扇这几天都没闲着。',
      '推进速度肉眼可见地飙了起来，冲刺归冲刺，别忘了站起来伸个懒腰。',
      '火力一下拉满，这股劲头持续下去，待办清单很快就要见底了。',
    ],
    marathon: [
      '连续这么久每天都在线，键盘键帽怕是快被你敲出包浆了。',
      '天天准时上线打卡，Agent 都已经摸清你的作息规律了。',
      '这股不断电的持久战力，放在游戏里早拿全勤成就奖杯了。',
      '一天不落持续推进，日积月累出来的进度看着就让人踏实。',
      '连续输出这么久还不见疲态，你这是自带太阳能充电板吗。',
      '日历上那一排亮起的格子，全是实打实敲出来的安全感。',
    ],
    deepFocus: [
      '绝大部分火力都砸在同一个项目里，不啃下这块硬骨头绝不收手。',
      '心无旁骛只盯一个仓库，这专注度连番茄钟都要给你点赞。',
      '把所有上下文都留给同一个目标，深挖下去最容易做出好东西。',
      '多线程横跳不存在的，最近就是和这个项目锁死了。',
      '一门心思死磕到底，难怪这个项目的进度条走得飞快。',
      '所有算力精准聚焦在一处，专一得让人有点感动。',
    ],
    tokenBurner: [
      '这波直接肝爆，成堆上下文灰飞烟灭，机房温度都要被你点高一度。',
      '键盘敲得快冒烟了，感觉 Agent 的进度条都在跟着你喘气。',
      '这消耗量看着就霸气，好在缓存给力，没有白白浪费算力。',
      '高强度输出拉满，今天写完这些绝对配得上一顿丰盛的加餐。',
      '一路狂飙不停歇，连模型的响应速度都被你逼出了最佳状态。',
      '火力全开的一段时间，记得多喝两口水，别光顾着喂上下文。',
    ],
    steady: [
      '不急不躁、手感正顺，节奏稳得像开了定速巡航，写起代码最舒服。',
      '既不熬夜爆肝也不三天打鱼，这种细水长流的推进最让人安心。',
      '今天的手感恰到好处，和 Agent 配合得像老搭档一样默契。',
      '节奏稳稳拿捏，按这个步调走，难题也能被一块块顺手拆掉。',
      '张弛有度、从容推进，这才是写代码最理想的长跑姿势。',
      '没有大起大落，稳扎稳打的每一天都在悄悄攒大成果。',
    ],
    chill: [
      '这段时间画风很松弛，Agent 搬好小板凳在一旁等你随时派活。',
      '慢悠悠地看看代码喝口茶，攒够精力再开下一场硬仗。',
      '今天节奏很轻松，偶尔放空一下，好点子往往就在这时冒出来。',
      '键盘难得享受了一回带薪休假，随时想开工招呼一声就行。',
      '不紧不慢的养生节奏，先把思路理顺，动手的时候才更丝滑。',
      'Agent 已经泡好茶候着了，灵感来了随时发车。',
    ],
  },
  collapseTitle: '折叠为单行摘要',
  expandTitle: '展开工作强度面板',
  hmCalendar: '52 周日历',
  hmHourly: '7×24 分时',
  metrics: { tokens: '按 Token', calls: '按次数', minutes: '按时长' },
  tileActiveTime: '活跃时长',
  tileTotalTokens: '总 Token',
  tileRequestsHealth: '请求与稳定度',
  tileStreakFocus: '连续与焦点',
  allPeriodBadge: '全周期',
  dailyAvgPrefix: '每日平均 ',
  lateNightPrefix: '深夜 ',
  cacheRatePrefix: '缓存 ',
  outputShortPrefix: '输出 ',
  stableAllText: '100% 稳定',
  okRateSuffix: ' 成功',
  errorsSuffix: ' 异常',
  sessionsUnit: '会话',
  daysUnit: '天',
  streakPrefix: '连续 ',
  focusProjectPrefix: '焦点 ',
  favModelPrefix: '主力 ',
  peakWindowTitle: '高峰 4 小时',
  rhythmLabels: {
    morning: '上午 06–12',
    afternoon: '下午 12–18',
    evening: '晚间 18–23',
    lateNight: '深夜 23–06',
  },
  weekdayPrefix: '工作日 ',
  weekendPrefix: '周末 ',
  legendLow: '低',
  legendHigh: '高',
  localOnlyNote: '仅统计本机已保存会话',
  trendHourlyTitle: '今日分时趋势',
  trendDailyTitle: '近期每日趋势',
  legendOutput: '输出',
  legendInput: '输入',
  legendCache: '缓存',
  modelsTitle: '模型用量与近期稳定性',
  modelsHealthHint: '绿块正常，红块异常，悬停查看',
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
  formatDayTitle: (dk) => {
    const [, m, d] = dk.split('-').map(Number);
    return `${m}月${d}日`;
  },
  formatDayShort: (dk) => {
    const [, m, d] = dk.split('-').map(Number);
    return `${m}/${d}`;
  },
  formatDayPadded: (dk) => {
    const [, m, d] = dk.split('-').map(Number);
    return `${pad2(m || 1)}/${pad2(d || 1)}`;
  },
  formatHourShort: (h) => `${pad2(h)}时`,
  formatSelectedDayFoot: (dateLabel, dur, tok, calls) =>
    `已选 ${dateLabel}${METRIC_GAP}${dur}${METRIC_GAP}${tok} Token${METRIC_GAP}${calls} 次（再点取消）`,
  formatCalendarFoot: (active52w, maxStreak) =>
    `近 52 周活跃 ${active52w} 天${METRIC_GAP}最长连续 ${maxStreak} 天`,
  hourlyFootNote: '左侧为 7×24 正方形活跃矩阵，右侧按当前口径拆解作息时段',
  formatTooltipLine: (dur, tok, calls, errors, sessions) =>
    `${dur}，Token ${tok}，${calls} 次${errors ? `，${errors} 异常` : ''}${sessions ? `，${sessions} 会话` : ''}`,
  formatTrendTokenTooltip: (tok, outTok, inTok, calls, dur) =>
    `Token ${tok}（输出 ${outTok} / 输入 ${inTok}），${calls} 次，${dur}`,
  formatHealthTooltipTitle: (modelName) => `${modelName}（近期稳定性）`,
  formatHealthTooltipDetail: (okPct, calls, errors) =>
    `成功率 ${okPct}%（共 ${calls} 次，${errors} 次异常）`,
  formatCollapsedCalls: (calls, okPct) => `${calls} 次 (${okPct}%)`,
};

const PERSONA_ORDER: readonly HomeIntensityPersona[] = [
  'nightOwl',
  'weekendWarrior',
  'surge',
  'marathon',
  'deepFocus',
  'tokenBurner',
  'steady',
  'chill',
];

const LIVE_EVENT_ORDER: readonly HomeLiveEventKind[] = [
  'multiRunning',
  'singleRunning',
  'unreadDone',
  'streakPending',
  'lateNightNow',
  'earlyBirdNow',
  'fridaySprint',
  'streakRecord',
];

const UNREAD_DONE_MAX_AGE_MS = 2 * 3_600_000;
const UNREAD_VIEW_GRACE_MS = 2_000;
const FUTURE_CLOCK_SKEW_MS = 60_000;

interface LiveCopyTemplate {
  label: string;
  quips: readonly ((ctx: { count: number; streak: number; hour: number }) => string)[];
}

const ZH_LIVE_COPY: Readonly<Record<HomeLiveEventKind, LiveCopyTemplate>> = {
  multiRunning: {
    label: '多线程监工',
    quips: [
      ({ count }) => `后台正有 ${count} 个 Agent 埋头干活，你这是把电脑开成小型研发部了。`,
      ({ count }) => `${count} 条任务线同时在后台狂奔，这监工阵仗看着就带劲。`,
      ({ count }) => `此刻后台有 ${count} 个会话并发推进，喝口水坐等它们轮流交卷吧。`,
      ({ count }) => `${count} 个 Agent 正在后台全速敲代码，你可以顺手构思下一个好点子。`,
    ],
  },
  singleRunning: {
    label: '后台有人在忙',
    quips: [
      () => '还有 1 个任务在后台狂奔，你可以先喝口水，或者顺手再派个新活。',
      () => '后台那位 Agent 正在认真干活，趁它忙着，正好整理一下接下来的思路。',
      () => '有 1 个会话还在后台推进中，不着急的话开条新对话并行也不错。',
      () => '后台任务正在稳步执行，等它亮起完成提示再去验收就行。',
    ],
  },
  unreadDone: {
    label: '成果待验收',
    quips: [
      ({ count }) => `侧边栏有 ${count} 个会话刚交卷等你验收，别让 Agent 在旁边干站着。`,
      ({ count }) => `刚刚有 ${count} 份任务在后台收尾了，快去看看写得合不合心意。`,
      ({ count }) => `后台 ${count} 个会话已经举手示意完工，随时可以切过去检阅成果。`,
      ({ count }) => `${count} 个刚跑完的对话还在等你翻牌，趁热看一眼最省心。`,
    ],
  },
  streakPending: {
    label: '火种待续',
    quips: [
      ({ streak }) => `连续 ${streak} 天的打卡纪录正等着你，今天发第一条消息就能继续连击。`,
      ({ streak }) => `已经连亮 ${streak} 天的格子可别断档，今天随便聊两句就能续上火种。`,
      ({ streak }) => `今日还没开张，发个小任务就能把 ${streak} 天连击稳稳往前再推一天。`,
      ({ streak }) => `日历上那排 ${streak} 天连胜正虚位以待，Agent 已就位等你开第一枪。`,
    ],
  },
  lateNightNow: {
    label: '凌晨值夜班',
    quips: [
      ({ hour }) => `都凌晨 ${hour} 点多了还在新建对话，今晚是月亮和 Agent 陪你一起值班。`,
      ({ hour }) => `凌晨 ${hour} 点的灵感确实安静好使，但收完这波真该让眼睛和风扇歇歇了。`,
      ({ hour }) => `窗外都睡熟了，凌晨 ${hour} 点还在和代码切磋，记得早点合上电脑。`,
      ({ hour }) => `深夜 ${hour} 点档开播，Agent 不困可你会困，做完手头这点就去睡吧。`,
    ],
  },
  earlyBirdNow: {
    label: '早起第一班',
    quips: [
      () => '天刚亮就上线打卡，别人还在赖床，你的第一波代码已经发车了。',
      () => '一大早就精神满满地开工，趁头脑最清醒先拿下一块硬骨头。',
      () => '清晨第一班代码专列已发车，顺手倒杯热咖啡配着写更舒服。',
      () => '早起的开发者有好手感，趁消息还没多起来，这段黄金时间最出活。',
    ],
  },
  fridaySprint: {
    label: '周五冲线中',
    quips: [
      () => '周五下午了，收完这波稳稳下班，千万别在临门一脚乱动线上。',
      () => '距离周末只差临门几步，把收尾做好，这两天才能彻底放心躺平。',
      () => '周五最后冲刺时段，小步快跑稳稳落袋，别给自己留周末加班隐患。',
      () => '快到周末放风时间了，把当前改动收干净，安心迎接休息日。',
    ],
  },
  streakRecord: {
    label: '连击创新高',
    quips: [
      ({ streak }) => `已连打 ${streak} 天，正踩在自己的历史最高连击纪录上。`,
      ({ streak }) => `连续 ${streak} 天不断电刷新个人新高，这稳定输出自己看了都服气。`,
      ({ streak }) => `第 ${streak} 天全勤达成，日历上的纪录每天都在被你自己亲手改写。`,
      ({ streak }) => `连击来到 ${streak} 天历史峰值，键盘和 Agent 的默契度已经拉满。`,
    ],
  },
};

const EN_LIVE_COPY: Readonly<Record<HomeLiveEventKind, LiveCopyTemplate>> = {
  multiRunning: {
    label: 'Multi-Agent Boss',
    quips: [
      ({ count }) => `${count} agents are grinding in the background—you basically have a mini dev team running.`,
      ({ count }) => `${count} background tasks sprinting in parallel right now. Sit back and watch them ship.`,
      ({ count }) => `${count} sessions are actively coding behind the scenes. Grab a drink while they finish up.`,
      ({ count }) => `Orchestrating ${count} live agents at once—plenty of headroom to sketch your next idea.`,
    ],
  },
  singleRunning: {
    label: 'Agent at Work',
    quips: [
      () => '1 task is sprinting in the background. Grab a sip of water or spin up another thread.',
      () => 'Your background agent is hard at work—nice moment to line up the next step.',
      () => '1 session is still rolling behind the scenes; feel free to kick off a parallel chat.',
      () => 'Background run in progress. You can review it as soon as the completion dot lights up.',
    ],
  },
  unreadDone: {
    label: 'Ready for Review',
    quips: [
      ({ count }) => `${count} finished session${count > 1 ? 's are' : ' is'} waiting in the sidebar for your sign-off.`,
      ({ count }) => `${count} background run${count > 1 ? 's' : ''} just wrapped up—pop over and inspect the diff.`,
      ({ count }) => `${count} agent${count > 1 ? 's' : ''} just raised a hand with fresh results ready to review.`,
      ({ count }) => `Fresh work from ${count} completed thread${count > 1 ? 's' : ''} is waiting in the sidebar.`,
    ],
  },
  streakPending: {
    label: 'Keep the Streak',
    quips: [
      ({ streak }) => `Your ${streak}-day streak is waiting—send one prompt today to keep the fire going.`,
      ({ streak }) => `${streak} lit days in a row on the line. One quick task keeps the run alive.`,
      ({ streak }) => `No prompts yet today; kick off a conversation to extend your ${streak}-day streak.`,
      ({ streak }) => `The ${streak}-day streak is ready for its next square whenever you send the first message.`,
    ],
  },
  lateNightNow: {
    label: 'Midnight Shift',
    quips: [
      ({ hour }) => `Past ${pad2(hour)}:00 and still starting threads—just you, the moon, and the agent on duty.`,
      ({ hour }) => `${pad2(hour)}:00 focus hits different, though your eyes and laptop fan deserve a rest soon.`,
      ({ hour }) => `Everyone else is asleep at ${pad2(hour)}:00 while you are still shipping. Wrap up soon.`,
      ({ hour }) => `Late-night ${pad2(hour)}:00 session underway. The agent never yawns, so take care of yourself.`,
    ],
  },
  earlyBirdNow: {
    label: 'Early Bird',
    quips: [
      () => 'Bright and early—your first wave of code is already rolling while others hit snooze.',
      () => 'Fresh morning start. Great window to knock out the trickiest problem of the day.',
      () => 'Early train out of the station—pour a hot cup and enjoy the quiet focus.',
      () => 'Morning clarity is undefeated. Best stretch of the day before notifications pile up.',
    ],
  },
  fridaySprint: {
    label: 'Friday Finish',
    quips: [
      () => 'Friday afternoon already—wrap this cleanly and definitely skip risky prod deploys.',
      () => 'Almost weekend o’clock. Tie up the loose ends so you can unplug guilt-free.',
      () => 'Final Friday stretch: keep changes small, clean, and safe before heading off.',
      () => 'Weekend is right around the corner—land this cleanly and enjoy the break.',
    ],
  },
  streakRecord: {
    label: 'New Streak Record',
    quips: [
      ({ streak }) => `${streak} consecutive days active—you are standing right on your personal best.`,
      ({ streak }) => `New personal record at ${streak} days straight. Consistency like that really adds up.`,
      ({ streak }) => `Day ${streak} of an all-time high streak—rewriting your own calendar record.`,
      ({ streak }) => `Peaking at ${streak} days in a row. You and the agent are completely in sync.`,
    ],
  },
};

function computeUtcDayNum(dayKey: string): number {
  const [y, m, d] = dayKey.split('-').map(Number);
  return Math.round(Date.UTC(y || 2026, (m || 1) - 1, d || 1) / 86_400_000);
}

/**
 * Extracts live background agent counts (actively running & recently completed unread)
 * directly from the host Redux store state using the same contract as the sidebar timers.
 */
export function readHomeLiveSignals(storeState: unknown, nowMs = Date.now()): HomeLiveSignals {
  const running = extractRunningFromStoreState(storeState);
  let unreadDoneCount = 0;

  if (storeState && typeof storeState === 'object') {
    const ts = (storeState as { trajectorySummaries?: unknown }).trajectorySummaries;
    const summaries =
      ts && typeof ts === 'object' ? (ts as { summaries?: unknown }).summaries : undefined;
    if (summaries && typeof summaries === 'object') {
      for (const [cid, raw] of Object.entries(summaries as Record<string, unknown>)) {
        if (!cid || running.has(cid) || !raw || typeof raw !== 'object') continue;
        const modMs = parseProtobufTimestampMs((raw as TrajectorySummaryLike).lastModifiedTime);
        if (modMs === null) continue;
        const ageMs = nowMs - modMs;
        if (ageMs < -FUTURE_CLOCK_SKEW_MS || ageMs > UNREAD_DONE_MAX_AGE_MS) continue;
        const viewedMs = extractLastViewedMs(storeState, cid);
        if (viewedMs !== null && modMs > viewedMs + UNREAD_VIEW_GRACE_MS) {
          unreadDoneCount += 1;
        }
      }
    }
  }

  return {
    nowMs,
    runningCount: running.size,
    unreadDoneCount,
  };
}

function isStreakRecordMilestone(days: number): boolean {
  if (days < 3) return false;
  return days === 3 || days === 7 || days === 14 || days === 21 || days % 5 === 0;
}

/**
 * Picks a deterministic daily quip for the given persona and range so copy stays stable within
 * the same day (avoiding jitter/fragmentation) while rotating cleanly without back-to-back repeats.
 */
export function pickHomePersonaQuip(
  persona: HomeIntensityPersona,
  dayKey: string,
  range: HomeRange,
  locale: HomeLocale
): string {
  const pool = getHomeStrings(locale).paceQuips[persona];
  if (!pool || pool.length === 0) return '';
  const utcDayNum = computeUtcDayNum(dayKey);
  const pIdx = Math.max(0, PERSONA_ORDER.indexOf(persona));
  const rIdx = Math.max(0, HOME_RANGES.indexOf(range));
  const slot = (((utcDayNum + pIdx * 3 + rIdx * 2) % pool.length) + pool.length) % pool.length;
  return pool[slot] ?? pool[0];
}

function buildLiveBanner(
  kind: HomeLiveEventKind,
  dayKey: string,
  locale: HomeLocale,
  ctx: { count: number; streak: number; hour: number }
): HomeStatusBanner {
  const tpl = (locale === 'zh' ? ZH_LIVE_COPY : EN_LIVE_COPY)[kind];
  const utcDayNum = computeUtcDayNum(dayKey);
  const eIdx = Math.max(0, LIVE_EVENT_ORDER.indexOf(kind));
  const slot = (((utcDayNum + eIdx * 3) % tpl.quips.length) + tpl.quips.length) % tpl.quips.length;
  const quipFn = tpl.quips[slot] ?? tpl.quips[0];
  return {
    kind,
    isLive: true,
    tone: HOME_LIVE_TONE[kind],
    label: tpl.label,
    quip: quipFn(ctx),
  };
}

/**
 * Resolves the top status badge and quip strip by layering live host/clock events (in today/7d)
 * ahead of the 8 historical intensity personas, while keeping 30d/all strictly historical.
 */
export function resolveHomeStatusBanner(
  snapshot: HomeAnalyticsSnapshot,
  live: HomeLiveSignals | null | undefined,
  locale: HomeLocale
): HomeStatusBanner {
  const nowMs = live?.nowMs ?? snapshot.generatedAtMs;
  const dayKey = formatLocalDayKey(nowMs);
  const enableLive = snapshot.range === 'today' || snapshot.range === '7d';

  if (enableLive) {
    const runningCount = live?.runningCount ?? 0;
    const unreadDoneCount = live?.unreadDoneCount ?? 0;
    const nowDate = new Date(nowMs);
    const hour = nowDate.getHours();
    const minuteOfDay = hour * 60 + nowDate.getMinutes();
    const dow = nowDate.getDay();
    const todayCell = snapshot.calendar.find((c) => c.date === dayKey);
    const hasTodayActivity = Boolean(todayCell && (todayCell.calls > 0 || todayCell.tokens > 0));
    const curStreak = snapshot.streak.currentDays;
    const maxStreak = snapshot.streak.longestDays;

    if (runningCount >= 2) {
      return buildLiveBanner('multiRunning', dayKey, locale, {
        count: runningCount,
        streak: curStreak,
        hour,
      });
    }
    if (runningCount === 1) {
      return buildLiveBanner('singleRunning', dayKey, locale, {
        count: 1,
        streak: curStreak,
        hour,
      });
    }
    if (unreadDoneCount >= 1) {
      return buildLiveBanner('unreadDone', dayKey, locale, {
        count: unreadDoneCount,
        streak: curStreak,
        hour,
      });
    }
    if (curStreak >= 3 && !hasTodayActivity) {
      return buildLiveBanner('streakPending', dayKey, locale, {
        count: 0,
        streak: curStreak,
        hour,
      });
    }
    if (hour >= 0 && hour < 5 && (hasTodayActivity || snapshot.summary.calls > 0)) {
      return buildLiveBanner('lateNightNow', dayKey, locale, {
        count: 0,
        streak: curStreak,
        hour,
      });
    }
    if (minuteOfDay >= 330 && minuteOfDay < 510 && hasTodayActivity) {
      return buildLiveBanner('earlyBirdNow', dayKey, locale, {
        count: 0,
        streak: curStreak,
        hour,
      });
    }
    if (dow === 5 && hour >= 15 && hour < 19 && hasTodayActivity) {
      return buildLiveBanner('fridaySprint', dayKey, locale, {
        count: 0,
        streak: curStreak,
        hour,
      });
    }
    if (
      hasTodayActivity &&
      curStreak >= 3 &&
      curStreak === maxStreak &&
      (snapshot.range === 'today' || isStreakRecordMilestone(curStreak))
    ) {
      return buildLiveBanner('streakRecord', dayKey, locale, {
        count: 0,
        streak: curStreak,
        hour,
      });
    }
  }

  const strings = getHomeStrings(locale);
  return {
    kind: snapshot.pace,
    isLive: false,
    tone: HOME_PERSONA_TONE[snapshot.pace] ?? 'muted',
    label: strings.paceLabels[snapshot.pace],
    quip: pickHomePersonaQuip(snapshot.pace, dayKey, snapshot.range, locale),
  };
}

export function getHomeStrings(locale: HomeLocale): HomeStrings {
  return locale === 'zh' ? ZH_HOME_STRINGS : EN_HOME_STRINGS;
}
