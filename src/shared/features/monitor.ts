import {
  DEFAULT_CURRENCY_CONFIG,
  formatMonitorCurrency,
  type CurrencyDisplayLike,
} from './currency.ts';
import { cleanModelLabel, normalizeCanonicalModelName } from './quota.ts';
import type { ParsedParentReference } from './telemetry.ts';
import { METRIC_GAP } from '../ui/text.ts';

export type MonitorRange = 'today' | '7d' | '30d' | 'all';
export type MonitorTab = 'requests' | 'overview';
export type MonitorLocale = 'en' | 'zh';

export const MONITOR_RANGES: readonly MonitorRange[] = ['today', '7d', '30d', 'all'];
export const MONITOR_NAV_BTN_ID = 'agt-monitor-nav-btn';
export const MONITOR_DEFAULT_PAGE_SIZE = 50;
export const MONITOR_MAX_PAGE_SIZE = 100;
export const MONITOR_MAX_SESSION_FACETS = 60;
export const MONITOR_HEATMAP_DAYS = 84;
export const MONITOR_SPARKLINE_SAMPLES = 24;

/** Thresholds for detecting an abrupt cache hit rate collapse within the same conversation. */
export const CACHE_DROP_MIN_PREV_RATE = 0.5;
export const CACHE_DROP_MAX_CUR_RATE = 0.25;
export const CACHE_DROP_MIN_DELTA = 0.4;
export const CACHE_DROP_MIN_PREV_PROMPT = 4_000;
export const CACHE_DROP_MIN_RECOMPUTE_INPUT = 8_000;

/** Streaming rate sanity bounds matching telemetry.ts (rejects <1s buffered tool/thinking bursts). */
export const MONITOR_MIN_RATE_STREAM_SEC = 1;
export const MONITOR_MAX_SANE_TPS = 1_000;
export const MONITOR_MAX_SANE_TTFT_SEC = 600;
export const MONITOR_MAX_SANE_STREAM_SEC = 3_600;

const MAX_SINGLE_CALL_DUR_SEC = 600;
const DAY_MS = 24 * 60 * 60 * 1_000;

/**
 * Computes streaming tok/s only for genuine streaming responses (>= 1s stream duration and <= 1000 tok/s).
 * Single-chunk buffered tool calls or thinking flushes return null so they never distort averages or peaks.
 */
export function computeSafeMonitorTps(
  outputTokens: number,
  streamSec: number | null
): number | null {
  if (
    !Number.isFinite(outputTokens) ||
    outputTokens <= 0 ||
    streamSec === null ||
    !Number.isFinite(streamSec) ||
    streamSec < MONITOR_MIN_RATE_STREAM_SEC ||
    streamSec > MONITOR_MAX_SANE_STREAM_SEC
  ) {
    return null;
  }
  const tps = outputTokens / streamSec;
  if (!Number.isFinite(tps) || tps <= 0 || tps > MONITOR_MAX_SANE_TPS) {
    return null;
  }
  return Math.round(tps * 10) / 10;
}

/**
 * Merges overlapping [startSec, endSec] intervals into total non-overlapping active seconds.
 */
export function mergeMonitorActiveSec(spans: Array<readonly [number, number]>): number {
  if (spans.length === 0) return 0;
  spans.sort((a, b) => a[0] - b[0]);
  let total = 0;
  let curStart = spans[0][0];
  let curEnd = spans[0][1];
  for (let i = 1; i < spans.length; i++) {
    const [s, e] = spans[i];
    if (s <= curEnd) {
      if (e > curEnd) curEnd = e;
    } else {
      total += Math.max(0, curEnd - curStart);
      curStart = s;
      curEnd = e;
    }
  }
  total += Math.max(0, curEnd - curStart);
  return total;
}

/**
 * Compact per-request record stored inside a cached conversation entry (cascadeId/title kept on parent).
 */
export interface MonitorStoredEvent {
  genIdx: number;
  stepIdx: number;
  ts: number;
  modelId: string;
  model: string;
  input: number;
  output: number;
  responseOutput: number;
  thinkingOutput: number;
  cacheRead: number;
  cacheWrite: number;
  hitRate: number | null;
  prevHitRate: number | null;
  cacheDrop: boolean;
  tps: number | null;
  ttftSec: number | null;
  streamSec: number | null;
  costUsd: number | null;
  costEstimated: boolean;
  longContext: boolean;
  hasError: boolean;
}

export interface MonitorConversationRecord {
  cascadeId: string;
  signature: string;
  dedupCutoffStepIdx: number;
  parentRefs?: ParsedParentReference[];
  createdAtMs: number;
  lastActiveMs: number;
  fallbackTitle: string;
  isSubagent: boolean;
  events: MonitorStoredEvent[];
}

export interface MonitorRequestRow {
  id: string;
  cascadeId: string;
  fallbackTitle: string;
  isSubagent: boolean;
  genIdx: number;
  stepIdx: number;
  timestampMs: number;
  modelId: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  responseOutputTokens: number;
  thinkingOutputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cacheHitRate: number | null;
  prevCacheHitRate: number | null;
  cacheDrop: boolean;
  tps: number | null;
  ttftSec: number | null;
  streamSec: number | null;
  costUsd: number | null;
  costEstimated: boolean;
  longContext: boolean;
  hasError: boolean;
}

export interface MonitorRequestsQuery {
  search?: string;
  model?: string;
  cascadeId?: string;
  dropOnly?: boolean;
  errorOnly?: boolean;
  range?: MonitorRange;
  page?: number;
  pageSize?: number;
  /** Optional map of known session titles (cascadeId -> title) from host Redux for accurate search. */
  sessionTitles?: Record<string, string>;
}

export interface MonitorSessionFacet {
  cascadeId: string;
  fallbackTitle: string;
  requestCount: number;
  dropCount: number;
  lastActiveMs: number;
}

export interface MonitorRequestSummary {
  totalCount: number;
  dropCount: number;
  errorCount: number;
  totalTokens: number;
  avgTps: number | null;
  avgCacheHitRate: number | null;
  totalCostUsd: number | null;
  costEstimated: boolean;
}

export interface MonitorConcurrencyMetrics {
  rpm1m: number;
  rpm5mAvg: number;
  activeNow: number;
  peakConcurrency1m: number;
  peakRpm: number;
  peakConcurrency: number;
}

export function toRequestIntervalSpan(
  tsMs: number,
  ttftSec: number | null,
  streamSec: number | null
): readonly [number, number] {
  const start = Number.isFinite(tsMs) ? tsMs : 0;
  const ttftMs = ttftSec !== null && Number.isFinite(ttftSec) && ttftSec > 0 ? ttftSec * 1000 : 0;
  const streamMs =
    streamSec !== null && Number.isFinite(streamSec) && streamSec > 0 ? streamSec * 1000 : 0;
  const durMs = Math.max(1500, Math.min(300_000, ttftMs + streamMs || 2500));
  return [start, start + durMs];
}

/**
 * Computes the maximum number of overlapping request intervals within `[winStart, winEnd]`
 * using an O(N log N) sweep line (end events precede start events on timestamp ties).
 */
export function sweepMaxConcurrency(
  intervals: ReadonlyArray<readonly [number, number]>,
  winStart = 0,
  winEnd = Number.MAX_SAFE_INTEGER
): number {
  const events: Array<[number, number]> = [];
  for (const [s, e] of intervals) {
    if (e < winStart || s > winEnd) continue;
    events.push([Math.max(s, winStart), 1]);
    events.push([Math.min(e, winEnd), -1]);
  }
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let cur = 0;
  let peak = 0;
  for (const [, delta] of events) {
    cur += delta;
    if (cur > peak) peak = cur;
  }
  return peak;
}

export function computeMonitorConcurrencyFromEvents(
  allEvents: ReadonlyArray<{ ts: number; ttftSec: number | null; streamSec: number | null }>,
  rangeStartMs: number | null,
  nowMs: number,
  liveRunningCount = 0
): MonitorConcurrencyMetrics {
  const cut1m = nowMs - 60_000;
  const cut5m = nowMs - 300_000;

  let rpm1m = 0;
  let recent5mCount = 0;
  let sqlActiveNow = 0;
  const recentSpans: Array<readonly [number, number]> = [];
  const minuteCounts = new Map<number, number>();
  const rangeSpans: Array<readonly [number, number]> = [];

  for (const ev of allEvents) {
    const span = toRequestIntervalSpan(ev.ts, ev.ttftSec, ev.streamSec);
    const [s, e] = span;
    if (s >= cut5m && s <= nowMs) {
      recent5mCount += 1;
      if (s >= cut1m) rpm1m += 1;
      if (s <= nowMs && e >= nowMs - 3_000) sqlActiveNow += 1;
      if (e >= cut1m && s <= nowMs) recentSpans.push(span);
    }
    if (rangeStartMs === null || s >= rangeStartMs) {
      const m = Math.floor(s / 60_000);
      minuteCounts.set(m, (minuteCounts.get(m) ?? 0) + 1);
      rangeSpans.push(span);
    }
  }

  const activeNow = Math.max(sqlActiveNow, Math.max(0, Math.round(liveRunningCount)));
  const peakConcurrency1m = Math.max(
    rpm1m > 0 ? 1 : 0,
    activeNow,
    sweepMaxConcurrency(recentSpans, cut1m, nowMs)
  );
  const rpm5mAvg = Number((recent5mCount / 5).toFixed(1));

  const topMinutes = [...minuteCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3);
  const peakRpm = topMinutes.length > 0 ? topMinutes[0][1] : 0;
  let peakConcurrency = peakConcurrency1m;
  for (const [m] of topMinutes) {
    const minStart = m * 60_000;
    const minEnd = minStart + 60_000;
    const p = sweepMaxConcurrency(rangeSpans, minStart, minEnd);
    if (p > peakConcurrency) peakConcurrency = p;
  }

  return {
    rpm1m,
    rpm5mAvg,
    activeNow,
    peakConcurrency1m,
    peakRpm: Math.max(peakRpm, rpm1m),
    peakConcurrency: Math.max(peakConcurrency, peakRpm > 0 ? 1 : 0),
  };
}

export interface MonitorRequestsSnapshot {
  syncedAtMs: number;
  conversationCount: number;
  totalDropCountAll: number;
  page: number;
  pageSize: number;
  totalPages: number;
  rows: MonitorRequestRow[];
  summary: MonitorRequestSummary;
  concurrency?: MonitorConcurrencyMetrics;
  models: string[];
  sessions: MonitorSessionFacet[];
}

export interface MonitorRequestsResponse {
  ok: boolean;
  snapshot: MonitorRequestsSnapshot | null;
  error?: string;
}

export interface MonitorOverviewRequest {
  range?: MonitorRange;
}

export interface MonitorHeatmapDay {
  dayKey: string;
  tokens: number;
  calls: number;
  costUsd: number;
  level: 0 | 1 | 2 | 3 | 4;
}

export interface MonitorSpeedPoint {
  ts: number;
  tps: number;
  model: string;
}

export interface MonitorModelStat {
  model: string;
  tokens: number;
  calls: number;
  errors: number;
  dropCount: number;
  sharePct: number;
  avgTps: number | null;
  avgCacheHitRate: number | null;
  costUsd: number | null;
  costEstimated: boolean;
}

export interface MonitorOverviewSnapshot {
  syncedAtMs: number;
  range: MonitorRange;
  conversationCount: number;
  summary: {
    totalTokens: number;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    calls: number;
    errors: number;
    dropCount: number;
    avgCacheHitRate: number | null;
    avgTps: number | null;
    peakTps: number | null;
    costUsd: number | null;
    costEstimated: boolean;
    activeSec: number;
    tokenDeltaPct: number | null;
  };
  worstDrop: {
    count: number;
    maxRecomputedInput: number;
    maxDropCostUsd: number | null;
  };
  heatmap: MonitorHeatmapDay[];
  sparkline: MonitorSpeedPoint[];
  models: MonitorModelStat[];
  concurrency?: MonitorConcurrencyMetrics;
}

export interface MonitorOverviewResponse {
  ok: boolean;
  snapshot: MonitorOverviewSnapshot | null;
  error?: string;
}

export function normalizeMonitorRange(raw: unknown): MonitorRange {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (s === 'today' || s === '7d' || s === '30d' || s === 'all') return s;
  return '7d';
}

export function normalizeMonitorModelName(modelLabel: string, modelId = ''): string {
  return normalizeCanonicalModelName(modelLabel, modelId);
}

export function computeCacheHitRate(
  inputTokens: number,
  cacheReadTokens: number,
  cacheWriteTokens: number
): number | null {
  const promptTotal = inputTokens + cacheReadTokens + cacheWriteTokens;
  if (promptTotal <= 0) return null;
  const ratio = cacheReadTokens / promptTotal;
  return Math.max(0, Math.min(1, ratio));
}

export function detectCacheDrop(
  prevHitRate: number | null,
  curHitRate: number | null,
  inputTokens: number
): boolean {
  if (prevHitRate === null || curHitRate === null) return false;
  if (prevHitRate < CACHE_DROP_MIN_PREV_RATE) return false;
  if (curHitRate > CACHE_DROP_MAX_CUR_RATE) return false;
  if (prevHitRate - curHitRate < CACHE_DROP_MIN_DELTA) return false;
  return inputTokens >= CACHE_DROP_MIN_RECOMPUTE_INPUT;
}

/**
 * Annotates chronologically ordered events within a single conversation with cache hit rates and
 * cache-drop flags. Baselines are tracked per model so switching models does not produce false
 * cache-drop alerts, and small cold-start prompts (< 4K tokens) do not seed the baseline.
 */
export function annotateConversationCacheDrops(events: MonitorStoredEvent[]): MonitorStoredEvent[] {
  const baselineByModel = new Map<string, number>();
  for (const ev of events) {
    const modelKey = ev.model || ev.modelId || '__unknown__';
    const baselineHitRate = baselineByModel.get(modelKey) ?? null;
    const promptTotal = ev.input + ev.cacheRead + ev.cacheWrite;
    const hitRate = computeCacheHitRate(ev.input, ev.cacheRead, ev.cacheWrite);
    ev.hitRate = hitRate;
    ev.prevHitRate = baselineHitRate;
    ev.cacheDrop =
      !ev.hasError && detectCacheDrop(baselineHitRate, hitRate, ev.input);
    if (!ev.hasError && hitRate !== null && promptTotal >= CACHE_DROP_MIN_PREV_PROMPT) {
      baselineByModel.set(modelKey, hitRate);
    }
  }
  return events;
}

export function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function formatLocalDayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function getRangeWindowMs(
  range: MonitorRange,
  nowMs: number
): { startMs: number | null; prevStartMs: number | null; prevEndMs: number | null } {
  if (range === 'all') {
    return { startMs: null, prevStartMs: null, prevEndMs: null };
  }
  const d = new Date(nowMs);
  const startOfToday = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  if (range === 'today') {
    return {
      startMs: startOfToday,
      prevStartMs: startOfToday - DAY_MS,
      prevEndMs: startOfToday,
    };
  }
  const days = range === '7d' ? 7 : 30;
  const startMs = startOfToday - (days - 1) * DAY_MS;
  return {
    startMs,
    prevStartMs: startMs - days * DAY_MS,
    prevEndMs: startMs,
  };
}

export interface FlattenedEventRef {
  record: MonitorConversationRecord;
  event: MonitorStoredEvent;
}

/**
 * Builds a pre-sorted descending array of references to all stored events across conversations.
 * Rebuilt lazily by the daemon only when underlying DB signatures change.
 */
export function buildSortedEventIndex(
  records: Iterable<MonitorConversationRecord>
): FlattenedEventRef[] {
  const list: FlattenedEventRef[] = [];
  for (const record of records) {
    for (const event of record.events) {
      list.push({ record, event });
    }
  }
  list.sort((a, b) => {
    if (b.event.ts !== a.event.ts) return b.event.ts - a.event.ts;
    if (b.event.genIdx !== a.event.genIdx) return b.event.genIdx - a.event.genIdx;
    return a.record.cascadeId < b.record.cascadeId ? -1 : 1;
  });
  return list;
}

function hydrateRow(ref: FlattenedEventRef): MonitorRequestRow {
  const { record, event } = ref;
  return {
    id: `${record.cascadeId}:${event.genIdx}`,
    cascadeId: record.cascadeId,
    fallbackTitle: record.fallbackTitle,
    isSubagent: record.isSubagent,
    genIdx: event.genIdx,
    stepIdx: event.stepIdx,
    timestampMs: event.ts,
    modelId: event.modelId,
    model: event.model,
    inputTokens: event.input,
    outputTokens: event.output,
    responseOutputTokens: event.responseOutput,
    thinkingOutputTokens: event.thinkingOutput,
    cacheReadTokens: event.cacheRead,
    cacheWriteTokens: event.cacheWrite,
    cacheHitRate: event.hitRate,
    prevCacheHitRate: event.prevHitRate,
    cacheDrop: event.cacheDrop,
    tps: event.tps,
    ttftSec: event.ttftSec,
    streamSec: event.streamSec,
    costUsd: event.costUsd,
    costEstimated: event.costEstimated,
    longContext: event.longContext,
    hasError: event.hasError,
  };
}

export function queryMonitorRequests(
  records: readonly MonitorConversationRecord[],
  sortedIndex: readonly FlattenedEventRef[],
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
  const sessionTitles = query.sessionTitles && typeof query.sessionTitles === 'object'
    ? query.sessionTitles
    : null;

  const rawPageSize = Number(query.pageSize);
  const pageSize =
    Number.isInteger(rawPageSize) && rawPageSize >= 10
      ? Math.min(MONITOR_MAX_PAGE_SIZE, rawPageSize)
      : MONITOR_DEFAULT_PAGE_SIZE;

  // Facets across all records (unfiltered by model/session/search so dropdowns stay stable)
  const modelSet = new Set<string>();
  const sessionFacets: MonitorSessionFacet[] = [];
  let totalDropCountAll = 0;

  for (const rec of records) {
    if (rec.events.length === 0) continue;
    let recDrops = 0;
    for (const ev of rec.events) {
      if (ev.model) modelSet.add(ev.model);
      if (ev.cacheDrop) {
        recDrops += 1;
        totalDropCountAll += 1;
      }
    }
    sessionFacets.push({
      cascadeId: rec.cascadeId,
      fallbackTitle: rec.fallbackTitle,
      requestCount: rec.events.length,
      dropCount: recDrops,
      lastActiveMs: rec.lastActiveMs,
    });
  }
  sessionFacets.sort((a, b) => b.lastActiveMs - a.lastActiveMs);
  const models = [...modelSet].sort((a, b) => a.localeCompare(b));
  const sessions = sessionFacets.slice(0, MONITOR_MAX_SESSION_FACETS);

  // Filter & aggregate in one single pass over the pre-sorted index
  const matched: FlattenedEventRef[] = [];
  let dropCount = 0;
  let errorCount = 0;
  let totalTokens = 0;
  let sumRateOut = 0;
  let sumRateSec = 0;
  let sumCacheRead = 0;
  let sumPromptTotal = 0;
  let costSum = 0;
  let costSamples = 0;
  let costEstimated = false;

  for (const ref of sortedIndex) {
    const { record, event } = ref;
    if (startMs !== null && event.ts < startMs) continue;
    if (modelFilter && event.model !== modelFilter) continue;
    if (cascadeFilter && record.cascadeId !== cascadeFilter) continue;
    if (dropOnly && !event.cacheDrop) continue;
    if (errorOnly && !event.hasError) continue;

    if (search) {
      const liveTitle = sessionTitles?.[record.cascadeId] ?? '';
      const matches =
        event.model.toLowerCase().includes(search) ||
        event.modelId.toLowerCase().includes(search) ||
        record.cascadeId.includes(search) ||
        record.fallbackTitle.toLowerCase().includes(search) ||
        (liveTitle ? liveTitle.toLowerCase().includes(search) : false) ||
        (event.cacheDrop && (search === '骤降' || search === 'drop')) ||
        (event.hasError && (search === '错误' || search === '失败' || search === 'error'));
      if (!matches) continue;
    }

    matched.push(ref);
    if (event.cacheDrop) dropCount += 1;
    if (event.hasError) errorCount += 1;
    const prompt = event.input + event.cacheRead + event.cacheWrite;
    totalTokens += prompt + event.output;
    sumPromptTotal += prompt;
    sumCacheRead += event.cacheRead;
    if (event.tps !== null && event.streamSec !== null && event.streamSec >= MONITOR_MIN_RATE_STREAM_SEC) {
      sumRateOut += event.output;
      sumRateSec += event.streamSec;
    }
    if (event.costUsd !== null && Number.isFinite(event.costUsd)) {
      costSum += event.costUsd;
      costSamples += 1;
      if (event.costEstimated) costEstimated = true;
    }
  }

  const totalCount = matched.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const rawPage = Number(query.page);
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? Math.min(totalPages, rawPage) : 1;
  const startIdx = (page - 1) * pageSize;
  const pageRows = matched.slice(startIdx, startIdx + pageSize).map(hydrateRow);

  const concurrency = computeMonitorConcurrencyFromEvents(
    matched.map((m) => m.event),
    startMs,
    nowMs
  );

  return {
    syncedAtMs: nowMs,
    conversationCount: sessionFacets.length,
    totalDropCountAll,
    page,
    pageSize,
    totalPages,
    rows: pageRows,
    summary: {
      totalCount,
      dropCount,
      errorCount,
      totalTokens,
      avgTps: sumRateSec > 0 ? sumRateOut / sumRateSec : null,
      avgCacheHitRate: sumPromptTotal > 0 ? sumCacheRead / sumPromptTotal : null,
      totalCostUsd: costSamples > 0 ? costSum : null,
      costEstimated,
    },
    concurrency,
    models,
    sessions,
  };
}

export function aggregateMonitorOverview(
  records: readonly MonitorConversationRecord[],
  sortedIndex: readonly FlattenedEventRef[],
  rangeInput: unknown = '7d',
  nowMs = Date.now()
): MonitorOverviewSnapshot {
  const range = normalizeMonitorRange(rangeInput);
  const { startMs, prevStartMs, prevEndMs } = getRangeWindowMs(range, nowMs);

  let totalTokens = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let calls = 0;
  let errors = 0;
  let dropCount = 0;
  let sumRateOut = 0;
  let sumRateSec = 0;
  let peakTps: number | null = null;
  let costSum = 0;
  let costSamples = 0;
  let costEstimated = false;
  const activeSpans: Array<[number, number]> = [];
  let prevTokens = 0;

  let maxRecomputedInput = 0;
  let maxDropCostUsd: number | null = null;

  const modelMap = new Map<
    string,
    {
      tokens: number;
      calls: number;
      errors: number;
      dropCount: number;
      sumOut: number;
      sumSec: number;
      sumCacheRead: number;
      sumPrompt: number;
      costSum: number;
      costSamples: number;
      costEstimated: boolean;
    }
  >();

  // 84-day heatmap buckets anchored to local midnight
  const nowDate = new Date(nowMs);
  const todayMidnight = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate()
  ).getTime();
  const heatmapStartMs = todayMidnight - (MONITOR_HEATMAP_DAYS - 1) * DAY_MS;
  const dayBuckets = new Map<string, { tokens: number; calls: number; costUsd: number }>();

  const sparkline: MonitorSpeedPoint[] = [];
  let activeConversations = 0;

  for (const rec of records) {
    if (rec.events.length === 0) continue;
    let recInRange = false;
    for (const ev of rec.events) {
      const prompt = ev.input + ev.cacheRead + ev.cacheWrite;
      const evTokens = prompt + ev.output;

      if (ev.ts >= heatmapStartMs) {
        const dk = formatLocalDayKey(ev.ts);
        let db = dayBuckets.get(dk);
        if (!db) {
          db = { tokens: 0, calls: 0, costUsd: 0 };
          dayBuckets.set(dk, db);
        }
        db.tokens += evTokens;
        db.calls += 1;
        if (ev.costUsd !== null && Number.isFinite(ev.costUsd)) {
          db.costUsd += ev.costUsd;
        }
      }

      if (prevStartMs !== null && prevEndMs !== null && ev.ts >= prevStartMs && ev.ts < prevEndMs) {
        prevTokens += evTokens;
      }

      if (startMs !== null && ev.ts < startMs) continue;
      recInRange = true;

      totalTokens += evTokens;
      inputTokens += ev.input;
      outputTokens += ev.output;
      cacheReadTokens += ev.cacheRead;
      cacheWriteTokens += ev.cacheWrite;
      calls += 1;
      if (ev.hasError) errors += 1;
      if (ev.cacheDrop) {
        dropCount += 1;
        if (ev.input > maxRecomputedInput) {
          maxRecomputedInput = ev.input;
        }
        if (ev.costUsd !== null && (maxDropCostUsd === null || ev.costUsd > maxDropCostUsd)) {
          maxDropCostUsd = ev.costUsd;
        }
      }

      const ttft =
        ev.ttftSec !== null && ev.ttftSec > 0 && ev.ttftSec <= MONITOR_MAX_SANE_TTFT_SEC
          ? ev.ttftSec
          : 0;
      const stream =
        ev.streamSec !== null && ev.streamSec > 0 && ev.streamSec <= MONITOR_MAX_SANE_STREAM_SEC
          ? ev.streamSec
          : 0;
      const durSec = Math.min(MAX_SINGLE_CALL_DUR_SEC, ttft + stream);
      if (durSec > 0 && ev.ts > 0) {
        const startSec = ev.ts / 1000;
        activeSpans.push([startSec, startSec + durSec]);
      }

      if (ev.tps !== null && stream >= MONITOR_MIN_RATE_STREAM_SEC && ev.output > 0) {
        sumRateOut += ev.output;
        sumRateSec += stream;
        if (peakTps === null || ev.tps > peakTps) peakTps = ev.tps;
      }
      if (ev.costUsd !== null && Number.isFinite(ev.costUsd)) {
        costSum += ev.costUsd;
        costSamples += 1;
        if (ev.costEstimated) costEstimated = true;
      }

      let mb = modelMap.get(ev.model);
      if (!mb) {
        mb = {
          tokens: 0,
          calls: 0,
          errors: 0,
          dropCount: 0,
          sumOut: 0,
          sumSec: 0,
          sumCacheRead: 0,
          sumPrompt: 0,
          costSum: 0,
          costSamples: 0,
          costEstimated: false,
        };
        modelMap.set(ev.model, mb);
      }
      mb.tokens += evTokens;
      mb.calls += 1;
      if (ev.hasError) mb.errors += 1;
      if (ev.cacheDrop) mb.dropCount += 1;
      if (ev.tps !== null && stream >= MONITOR_MIN_RATE_STREAM_SEC && ev.output > 0) {
        mb.sumOut += ev.output;
        mb.sumSec += stream;
      }
      mb.sumCacheRead += ev.cacheRead;
      mb.sumPrompt += prompt;
      if (ev.costUsd !== null && Number.isFinite(ev.costUsd)) {
        mb.costSum += ev.costUsd;
        mb.costSamples += 1;
        if (ev.costEstimated) mb.costEstimated = true;
      }
    }
    if (recInRange) activeConversations += 1;
  }

  // Collect latest valid speed samples from pre-sorted desc index (chronological order for SVG line)
  for (const ref of sortedIndex) {
    if (sparkline.length >= MONITOR_SPARKLINE_SAMPLES) break;
    const ev = ref.event;
    if (startMs !== null && ev.ts < startMs) continue;
    if (ev.tps !== null && Number.isFinite(ev.tps) && ev.tps > 0) {
      sparkline.push({ ts: ev.ts, tps: ev.tps, model: ev.model });
    }
  }
  sparkline.reverse();

  // Build dense 84-day heatmap with relative 0..4 intensity levels
  let maxDayTokens = 0;
  for (const b of dayBuckets.values()) {
    if (b.tokens > maxDayTokens) maxDayTokens = b.tokens;
  }
  const heatmap: MonitorHeatmapDay[] = [];
  for (let i = 0; i < MONITOR_HEATMAP_DAYS; i++) {
    const ms = heatmapStartMs + i * DAY_MS;
    const dayKey = formatLocalDayKey(ms);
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

  const models: MonitorModelStat[] = [...modelMap.entries()]
    .map(([model, m]) => ({
      model,
      tokens: m.tokens,
      calls: m.calls,
      errors: m.errors,
      dropCount: m.dropCount,
      sharePct: totalTokens > 0 ? Math.round((m.tokens / totalTokens) * 100) : 0,
      avgTps: m.sumSec > 0 ? m.sumOut / m.sumSec : null,
      avgCacheHitRate: m.sumPrompt > 0 ? m.sumCacheRead / m.sumPrompt : null,
      costUsd: m.costSamples > 0 ? m.costSum : null,
      costEstimated: m.costEstimated,
    }))
    .sort((a, b) => b.tokens - a.tokens);

  const activeSec = mergeMonitorActiveSec(activeSpans);
  const promptSum = inputTokens + cacheReadTokens + cacheWriteTokens;
  const tokenDeltaPct =
    prevTokens > 0 && range !== 'all'
      ? Math.round(((totalTokens - prevTokens) / prevTokens) * 100)
      : null;

  const concurrency = computeMonitorConcurrencyFromEvents(
    sortedIndex.map((r) => r.event),
    startMs,
    nowMs
  );

  return {
    syncedAtMs: nowMs,
    range,
    conversationCount: activeConversations,
    summary: {
      totalTokens,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      calls,
      errors,
      dropCount,
      avgCacheHitRate: promptSum > 0 ? cacheReadTokens / promptSum : null,
      avgTps: sumRateSec > 0 ? sumRateOut / sumRateSec : null,
      peakTps,
      costUsd: costSamples > 0 ? costSum : null,
      costEstimated,
      activeSec,
      tokenDeltaPct,
    },
    worstDrop: {
      count: dropCount,
      maxRecomputedInput,
      maxDropCostUsd,
    },
    heatmap,
    sparkline,
    models,
    concurrency,
  };
}

export function formatMonitorTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 100_000_000 ? 1 : 2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

export function formatMonitorCost(
  costUsd: number | null,
  estimated = false,
  currency: CurrencyDisplayLike = DEFAULT_CURRENCY_CONFIG
): string {
  return formatMonitorCurrency(costUsd, estimated, currency);
}

export function formatMonitorTime(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  const d = new Date(ms);
  return `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function formatMonitorRelativeTime(
  ms: number,
  nowMs: number,
  strings: Pick<MonitorStrings, 'relJustNow' | 'relMinutesAgo' | 'relHoursAgo'>
): string {
  if (!Number.isFinite(ms) || ms <= 0) return '—';
  const diffMs = nowMs - ms;
  if (diffMs > -60_000 && diffMs < 60_000) return strings.relJustNow;
  if (diffMs >= 60_000 && diffMs < 3_600_000) {
    return strings.relMinutesAgo(Math.floor(diffMs / 60_000));
  }
  if (diffMs >= 3_600_000 && diffMs < DAY_MS) {
    return strings.relHoursAgo(Math.floor(diffMs / 3_600_000));
  }
  const d = new Date(ms);
  const now = new Date(nowMs);
  const md = `${pad2(d.getMonth() + 1)}/${pad2(d.getDate())}`;
  return d.getFullYear() === now.getFullYear() ? md : `${d.getFullYear()}/${md}`;
}

export type MonitorModelBrand = 'gemini' | 'claude' | 'openai' | 'other';

export function detectMonitorModelBrand(model: string, modelId = ''): MonitorModelBrand {
  const key = `${modelId || ''} ${model || ''}`.toLowerCase();
  if (/claude|opus|sonnet|haiku|anthropic/.test(key)) return 'claude';
  if (/gpt|openai|codex|\bo[134]\b/.test(key)) return 'openai';
  if (/gemini|neon|hydrogen|carbon|flash/.test(key)) return 'gemini';
  return 'other';
}

export function extractMonitorModelSubLabel(
  row: Pick<MonitorRequestRow, 'modelId' | 'isSubagent' | 'thinkingOutputTokens' | 'longContext'>,
  strings: Pick<MonitorStrings, 'subagentLabel' | 'mainSessionLabel'>
): string {
  const raw = row.modelId || '';
  let tier = '';
  if (/(?:extra[\s_-]*high|x[\s_-]*high)/i.test(raw)) tier = 'XHigh';
  else if (/\bthinking\b/i.test(raw)) tier = 'Thinking';
  else if (/(?:^|[\s(_-])high(?:$|[\s)_-])/i.test(raw)) tier = 'High';
  else if (/(?:^|[\s(_-])medium(?:$|[\s)_-])/i.test(raw)) tier = 'Medium';
  else if (/(?:^|[\s(_-])low(?:$|[\s)_-])/i.test(raw)) tier = 'Low';

  if (row.isSubagent) {
    return tier ? `${strings.subagentLabel} (${tier})` : strings.subagentLabel;
  }
  if (tier) return tier;
  if (row.thinkingOutputTokens > 0) return 'Thinking';
  if (row.longContext) return '200K+';
  return strings.mainSessionLabel;
}

export function formatMonitorDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0m';
  const totalMin = Math.round(sec / 60);
  if (totalMin < 60) return `${Math.max(1, totalMin)}m`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

export interface MonitorStrings {
  navLabel: string;
  pageTitle: string;
  sessionsBadge: (count: number) => string;
  tabOverview: string;
  tabRequests: string;
  refreshTitle: string;
  clearSearch: string;
  searchPlaceholder: string;
  allModels: string;
  allSessions: string;
  dropOnlyLabel: string;
  colTime: string;
  colModel: string;
  colSession: string;
  colTotalTokens: string;
  colCacheHit: string;
  colOutput: string;
  colSpeed: string;
  colTtft: string;
  colCost: string;
  colStatus: string;
  burstSpeedHint: string;
  statusOk: string;
  statusErr: string;
  cacheDropHint: (prev: string, cur: string) => string;
  subagentLabel: string;
  mainSessionLabel: string;
  relJustNow: string;
  relMinutesAgo: (m: number) => string;
  relHoursAgo: (h: number) => string;
  dropTag: string;
  emptyTitle: string;
  resetFilters: string;
  loadingText: string;
  errorPrefix: string;
  retryBtn: string;
  rpcUnavailable: string;
  pageCaption: (from: number, to: number, total: number) => string;
  pageCaptionEmpty: string;
  prevPage: string;
  nextPage: string;
  rangeLabels: Record<MonitorRange, string>;
  overviewHint: string;
  kpiTokens: string;
  kpiCacheHit: string;
  kpiCacheSub: string;
  kpiSpeed: string;
  kpiSpeedSub: string;
  kpiCost: string;
  kpiCostSub: string;
  kpiCallsSub: (calls: number, active: string) => string;
  heatmapTitle: string;
  heatmapLess: string;
  heatmapMore: string;
  heatmapDefaultCaption: string;
  heatmapDayCaption: (dayKey: string, calls: number, tokens: string) => string;
  sparklineTitle: string;
  sparklineSummary: (avg: string, peak: string) => string;
  sparklineEmpty: string;
  modelsTitle: string;
  modelsMeta: string;
  modelsEmpty: string;
  dropBannerTag: string;
  dropBannerText: (count: number, maxInput: string, maxCost: string) => string;
  dropBannerBtn: string;
  drawerTitle: string;
  drawerClose: string;
  drawerDropTitle: string;
  drawerDropDetail: (prev: string, cur: string, input: string) => string;
  drawerCacheHit: string;
  drawerPrevHit: (v: string) => string;
  drawerSpeed: string;
  drawerCost: string;
  drawerPromptTotal: (v: string) => string;
  drawerOutput: string;
  drawerOutputSplit: (think: string, ans: string) => string;
  drawerPromptBreakdown: string;
  drawerCacheRead: string;
  drawerNewInput: string;
  drawerCacheWrite: string;
  drawerJumpBtn: string;
  untitledSession: (idPrefix: string) => string;
  inlineCount: (n: number) => string;
  inlineAvgSpeed: string;
  inlineCache: string;
  inlineCost: string;
  concurrencyTitle: string;
  concurrencyActive: string;
  concurrencyRpm1m: string;
  concurrencyRpm5m: string;
  concurrencyPeak1m: string;
  concurrencyPeakRpm: string;
  concurrencyPeakConc: string;
  rpmUnit: string;
  reqThroughputPill: (rpm1m: number, activeNow: number) => string;
  reqThroughputTip: (rpm1m: number, rpm5mAvg: number, peakRpm: number, peakConc: number) => string;
}

const ZH_STRINGS: MonitorStrings = {
  navLabel: '会话调用日志',
  pageTitle: '会话调用日志',
  sessionsBadge: (n) => `本地 ${n} 会话`,
  tabOverview: '概览',
  tabRequests: '请求明细',
  refreshTitle: '刷新本地记录',
  clearSearch: '清除搜索',
  searchPlaceholder: '搜索模型或会话...',
  allModels: '全部模型',
  allSessions: '全部会话',
  dropOnlyLabel: '缓存骤降',
  colTime: '时间',
  colModel: '模型',
  colSession: '会话',
  colTotalTokens: '总 Token',
  colCacheHit: '缓存命中',
  colOutput: '输出',
  colSpeed: '速度',
  colTtft: '首字延迟',
  colCost: '费用',
  colStatus: '状态',
  burstSpeedHint: '流式耗时不足 1 秒（单包或短突发），不计入输出速率统计',
  statusOk: '成功',
  statusErr: '失败',
  cacheDropHint: (prev, cur) => `缓存命中率骤降：${prev} → ${cur}`,
  subagentLabel: '子代理',
  mainSessionLabel: '主会话',
  relJustNow: '刚刚',
  relMinutesAgo: (m) => `${m} 分钟前`,
  relHoursAgo: (h) => `${h} 小时前`,
  dropTag: '骤降',
  emptyTitle: '没有匹配的请求记录',
  resetFilters: '重置筛选',
  loadingText: '正在读取本地会话记录…',
  errorPrefix: '读取失败：',
  retryBtn: '重试',
  rpcUnavailable: '后台守护进程未连接，请重启 Antigravity 助手守护进程后重试。',
  pageCaption: (from, to, total) => `显示 ${from}–${to} / 共 ${total} 条，点击行查看 Token 拆解与定位会话`,
  pageCaptionEmpty: '共 0 条匹配记录',
  prevPage: '上一页',
  nextPage: '下一页',
  rangeLabels: {
    today: '今日',
    '7d': '近 7 天',
    '30d': '近 30 天',
    all: '全部',
  },
  overviewHint: '本地 SQLite 增量缓存，仅扫描变更会话',
  kpiTokens: '总 Token',
  kpiCacheHit: '缓存命中',
  kpiCacheSub: '跨会话加权命中率',
  kpiSpeed: '平均速度',
  kpiSpeedSub: '模型流式输出平均速度',
  kpiCost: '估算费用',
  kpiCostSub: '按公开阶梯单价估算',
  kpiCallsSub: (calls, active) => `累计 ${calls} 次${METRIC_GAP}活跃 ${active}`,
  heatmapTitle: '近 12 周活跃强度',
  heatmapLess: '少',
  heatmapMore: '多',
  heatmapDefaultCaption: '悬停方格查看当日调用与 Token 消耗',
  heatmapDayCaption: (dayKey, calls, tokens) => `${dayKey}${METRIC_GAP}${calls} 次请求${METRIC_GAP}消耗 ${tokens} Token`,
  sparklineTitle: '近期输出速度走势',
  sparklineSummary: (avg, peak) => `平均 ${avg}${METRIC_GAP}峰值 ${peak}`,
  sparklineEmpty: '暂无速度采样数据',
  modelsTitle: '模型消耗分布',
  modelsMeta: 'Token、费用、命中',
  modelsEmpty: '当前范围暂无模型调用记录',
  dropBannerTag: '缓存骤降',
  dropBannerText: (count, maxInput, maxCost) =>
    `当前范围共 ${count} 次，最高单次非缓存重算 ${maxInput}（估算 ${maxCost}）`,
  dropBannerBtn: '筛选异常请求 →',
  drawerTitle: '请求拆解',
  drawerClose: '关闭',
  drawerDropTitle: '缓存命中骤降',
  drawerDropDetail: (prev, cur, input) =>
    `同会话上笔命中 ${prev}，本轮降至 ${cur}，非缓存输入 ${input}（常见于上下文压缩、提示前缀变化或缓存过期）。`,
  drawerCacheHit: '缓存命中',
  drawerPrevHit: (v) => `上笔 ${v}`,
  drawerSpeed: '输出速度',
  drawerCost: '估算费用',
  drawerPromptTotal: (v) => `总输入 ${v}`,
  drawerOutput: '总输出',
  drawerOutputSplit: (think, ans) => `思考 ${think}${METRIC_GAP}回答 ${ans}`,
  drawerPromptBreakdown: '提示词缓存构成',
  drawerCacheRead: '缓存读取',
  drawerNewInput: '新增输入',
  drawerCacheWrite: '缓存写入',
  drawerJumpBtn: '跳转到所属会话 →',
  untitledSession: (id) => `会话 ${id}`,
  inlineCount: (n) => `${n} 条`,
  inlineAvgSpeed: '平均速度',
  inlineCache: '缓存',
  inlineCost: '估算',
  concurrencyTitle: '实时并发与速率',
  concurrencyActive: '当前并发',
  concurrencyRpm1m: '近 1 分钟请求',
  concurrencyRpm5m: '5 分钟平均',
  concurrencyPeak1m: '1 分钟峰值并发',
  concurrencyPeakRpm: '时段峰值速率',
  concurrencyPeakConc: '时段峰值并发',
  rpmUnit: '次/分',
  reqThroughputPill: (rpm1m, activeNow) =>
    activeNow > 0 ? `并发 ${activeNow}${METRIC_GAP}${rpm1m} 次/分` : `${rpm1m} 次/分`,
  reqThroughputTip: (rpm1m, rpm5mAvg, peakRpm, peakConc) =>
    `近 1 分钟 ${rpm1m} 次/分，5 分钟平均 ${rpm5mAvg} 次/分，时段峰值 ${peakRpm} 次/分，峰值并发 ${peakConc}`,
};

const EN_STRINGS: MonitorStrings = {
  navLabel: 'Session Call Logs',
  pageTitle: 'Session Call Logs',
  sessionsBadge: (n) => `${n} local sessions`,
  tabOverview: 'Overview',
  tabRequests: 'Requests',
  refreshTitle: 'Refresh local records',
  clearSearch: 'Clear search',
  searchPlaceholder: 'Search model or session…',
  allModels: 'All models',
  allSessions: 'All sessions',
  dropOnlyLabel: 'Cache drops',
  colTime: 'Time',
  colModel: 'Model',
  colSession: 'Session',
  colTotalTokens: 'Tokens',
  colCacheHit: 'Cache',
  colOutput: 'Output',
  colSpeed: 'Speed',
  colTtft: 'TTFT',
  colCost: 'Cost',
  colStatus: 'Status',
  burstSpeedHint: 'Streaming duration under 1s (single-chunk burst); excluded from throughput stats',
  statusOk: 'OK',
  statusErr: 'Error',
  cacheDropHint: (prev, cur) => `Cache hit dropped: ${prev} → ${cur}`,
  subagentLabel: 'Subagent',
  mainSessionLabel: 'Main',
  relJustNow: 'Just now',
  relMinutesAgo: (m) => `${m}m ago`,
  relHoursAgo: (h) => `${h}h ago`,
  dropTag: 'Drop',
  emptyTitle: 'No matching request records',
  resetFilters: 'Reset filters',
  loadingText: 'Reading local session records…',
  errorPrefix: 'Failed to load: ',
  retryBtn: 'Retry',
  rpcUnavailable: 'Background daemon RPC is unavailable. Restart the daemon and try again.',
  pageCaption: (from, to, total) =>
    `Showing ${from}–${to} of ${total}, click any row for breakdown & session jump`,
  pageCaptionEmpty: '0 matching records',
  prevPage: 'Prev',
  nextPage: 'Next',
  rangeLabels: {
    today: 'Today',
    '7d': '7d',
    '30d': '30d',
    all: 'All',
  },
  overviewHint: 'Incremental SQLite cache, scans changed sessions only',
  kpiTokens: 'Total Tokens',
  kpiCacheHit: 'Cache Hit',
  kpiCacheSub: 'Weighted across sessions',
  kpiSpeed: 'Avg Speed',
  kpiSpeedSub: 'Streaming token throughput',
  kpiCost: 'Est. Cost',
  kpiCostSub: 'Public tiered pricing estimate',
  kpiCallsSub: (calls, active) => `${calls} calls${METRIC_GAP}${active} active`,
  heatmapTitle: '12-Week Activity',
  heatmapLess: 'Less',
  heatmapMore: 'More',
  heatmapDefaultCaption: 'Hover a day cell to inspect requests and tokens',
  heatmapDayCaption: (dayKey, calls, tokens) => `${dayKey}${METRIC_GAP}${calls} calls${METRIC_GAP}${tokens} tokens`,
  sparklineTitle: 'Recent Speed Trend',
  sparklineSummary: (avg, peak) => `Avg ${avg}${METRIC_GAP}Peak ${peak}`,
  sparklineEmpty: 'No speed samples yet',
  modelsTitle: 'Model Breakdown',
  modelsMeta: 'Tokens, Cost, Hit',
  modelsEmpty: 'No model calls in this range',
  dropBannerTag: 'Cache Drop',
  dropBannerText: (count, maxInput, maxCost) =>
    `${count} drops in range, peak uncached input ${maxInput} (est. ${maxCost})`,
  dropBannerBtn: 'Inspect drops →',
  drawerTitle: 'Request Breakdown',
  drawerClose: 'Close',
  drawerDropTitle: 'Cache Hit Drop',
  drawerDropDetail: (prev, cur, input) =>
    `Previous call hit ${prev}, dropped to ${cur} with ${input} uncached input (often due to compaction, prompt change, or TTL expiry).`,
  drawerCacheHit: 'Cache Hit',
  drawerPrevHit: (v) => `Prev ${v}`,
  drawerSpeed: 'Speed',
  drawerCost: 'Est. Cost',
  drawerPromptTotal: (v) => `Prompt ${v}`,
  drawerOutput: 'Output',
  drawerOutputSplit: (think, ans) => `Think ${think}${METRIC_GAP}Ans ${ans}`,
  drawerPromptBreakdown: 'Prompt Cache Mix',
  drawerCacheRead: 'Cache read',
  drawerNewInput: 'Uncached',
  drawerCacheWrite: 'Cache write',
  drawerJumpBtn: 'Open Session →',
  untitledSession: (id) => `Session ${id}`,
  inlineCount: (n) => `${n} rows`,
  inlineAvgSpeed: 'Avg',
  inlineCache: 'Cache',
  inlineCost: 'Est.',
  concurrencyTitle: 'Live Concurrency & Throughput',
  concurrencyActive: 'In-Flight',
  concurrencyRpm1m: '1m RPM',
  concurrencyRpm5m: '5m Avg RPM',
  concurrencyPeak1m: '1m Peak Conc.',
  concurrencyPeakRpm: 'Range Peak RPM',
  concurrencyPeakConc: 'Range Peak Conc.',
  rpmUnit: 'RPM',
  reqThroughputPill: (rpm1m, activeNow) =>
    activeNow > 0 ? `${activeNow} active${METRIC_GAP}${rpm1m} RPM` : `${rpm1m} RPM`,
  reqThroughputTip: (rpm1m, rpm5mAvg, peakRpm, peakConc) =>
    `1m: ${rpm1m} RPM, 5m avg: ${rpm5mAvg} RPM, Range peak: ${peakRpm} RPM / ${peakConc} concurrent`,
};

export function getMonitorStrings(locale: MonitorLocale): MonitorStrings {
  return locale === 'zh' ? ZH_STRINGS : EN_STRINGS;
}
