import { parseProtobufTimestampMs, RUNNING_STATUS_CODE } from './sidebar.ts';

import {
  DEFAULT_CURRENCY_CONFIG,
  formatCompactCurrency,
  type CurrencyDisplayLike,
} from './currency.ts';
import { normalizeCanonicalModelName } from './quota.ts';

export interface ModelPricingTier {
  inputPerM: number;
  outputPerM: number;
  cacheReadPerM: number;
  cacheWritePerM: number;
}

export interface ModelPricing extends ModelPricingTier {
  estimated: boolean;
  /** Optional long-context pricing tier applied when a single request exceeds thresholdTokens prompt input. */
  longContext?: ModelPricingTier & { thresholdTokens: number };
}

export interface ParsedGenMetadataRow {
  idx: number;
  maxStepIdx: number;
  modelNum: number;
  modelId: string;
  modelLabel: string;
  inputTokens: number;
  outputTokens: number;
  responseOutputTokens: number;
  thinkingOutputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  ttftSec: number | null;
  streamSec: number | null;
  dedupKey: string | null;
  hasError: boolean;
  errorCode: number;
  errorMessage: string;
}

export interface ParsedTrajectoryMetadata {
  createdAtMs: number | null;
  projectId: string;
  parentCascadeId: string;
  rootCascadeId: string;
  subagentKind: number;
}

export interface ParsedParentReference {
  refCascadeId: string;
  forkStepIdx: number;
}

export interface SpeedSample {
  seq: number;
  tps: number;
  modelId: string;
  timestampMs: number | null;
}

export type SpeedCompareDim = '24h' | '7d' | '30d' | 'all';

export const SPEED_COMPARE_DIMS: readonly SpeedCompareDim[] = ['24h', '7d', '30d', 'all'];
export const MIN_INTRA_SPEED_SAMPLES = 6;
export const INTRA_RECENT_WINDOW = 5;
export const SPEED_DELTA_DEADBAND_PCT = 8;
export const TTFT_FASTER_THRESHOLD_PCT = -10;
export const TTFT_SLOWER_THRESHOLD_PCT = 15;
export const INTRA_SLOWDOWN_ALERT_PCT = 12;
export const MIN_CACHE_COMPARE_SAMPLES = 6;
export const CACHE_HIT_DEADBAND_PP = 2;

export interface SpeedTrendPoint {
  tsMs: number;
  tps: number;
  n: number;
}

export interface ResolvedModelSpeedCompare {
  curTps: number | null;
  baseTps: number | null;
  tpsDeltaPct: number | null;
  curTtftSec: number | null;
  baseTtftSec: number | null;
  ttftDeltaPct: number | null;
  curCacheHitRate: number | null;
  baseCacheHitRate: number | null;
  cacheDeltaPp: number | null;
  intraSlowPct: number | null;
  trend?: readonly SpeedTrendPoint[];
}

export function normalizeSpeedCompareDim(raw: unknown): SpeedCompareDim {
  if (raw === '24h' || raw === '30d' || raw === 'all') return raw;
  return '7d';
}

export function computeSpeedDeltaPct(cur: number | null, base: number | null): number | null {
  if (
    cur === null ||
    base === null ||
    !Number.isFinite(cur) ||
    !Number.isFinite(base) ||
    base <= 0
  ) {
    return null;
  }
  return Math.round(((cur - base) / base) * 100);
}

export function computeCacheDeltaPp(cur: number | null, base: number | null): number | null {
  if (
    cur === null ||
    base === null ||
    !Number.isFinite(cur) ||
    !Number.isFinite(base) ||
    cur < 0 ||
    cur > 1 ||
    base < 0 ||
    base > 1
  ) {
    return null;
  }
  return Math.round((cur - base) * 1000) / 10;
}

export function resolveModelSpeedCompare(
  entry: ModelSpeedComparison,
  dim: SpeedCompareDim
): ResolvedModelSpeedCompare {
  const intraDelta = computeSpeedDeltaPct(entry.intraRecentTps, entry.intraFirstHalfTps);
  const intraSlowPct =
    intraDelta !== null && intraDelta <= -INTRA_SLOWDOWN_ALERT_PCT ? Math.abs(intraDelta) : null;

  const basePoint =
    dim === '24h'
      ? entry.baselines?.h24
      : dim === '7d'
        ? entry.baselines?.d7
        : dim === '30d'
          ? entry.baselines?.d30
          : entry.baselines?.all;
  const baseTps = basePoint?.avgTps ?? null;
  const baseTtftSec = basePoint?.avgTtftSec ?? null;
  const curCacheHitRate = entry.cacheHitRate ?? null;
  const curCacheSamples = entry.cacheSamples ?? 0;
  const baseCacheHitRate = basePoint?.cacheHitRate ?? null;
  const cacheDeltaPp =
    curCacheSamples >= MIN_CACHE_COMPARE_SAMPLES
      ? computeCacheDeltaPp(curCacheHitRate, baseCacheHitRate)
      : null;
  return {
    curTps: entry.avgTps,
    baseTps,
    tpsDeltaPct: computeSpeedDeltaPct(entry.avgTps, baseTps),
    curTtftSec: entry.avgTtftSec,
    baseTtftSec,
    ttftDeltaPct: computeSpeedDeltaPct(entry.avgTtftSec, baseTtftSec),
    curCacheHitRate,
    baseCacheHitRate,
    cacheDeltaPp,
    intraSlowPct,
    trend: basePoint?.trend,
  };
}

export interface SpeedBaselinePoint {
  avgTps: number | null;
  avgTtftSec: number | null;
  rateSamples: number;
  ttftSamples: number;
  cacheHitRate?: number | null;
  cacheSamples?: number;
  trend?: SpeedTrendPoint[];
}

export interface ModelSpeedBaselines {
  h24?: SpeedBaselinePoint;
  d7?: SpeedBaselinePoint;
  d30?: SpeedBaselinePoint;
  all?: SpeedBaselinePoint;
}

export interface ModelSpeedComparison {
  model: string;
  calls: number;
  avgTps: number | null;
  peakTps: number | null;
  latestTps: number | null;
  avgTtftSec: number | null;
  rateSamples: number;
  ttftSamples: number;
  cacheHitRate?: number | null;
  cacheSamples?: number;
  intraRecentTps: number | null;
  intraFirstHalfTps: number | null;
  intraRecentTtftSec: number | null;
  intraFirstHalfTtftSec: number | null;
  baselines?: ModelSpeedBaselines;
}

export interface TimeIntervalMs {
  startMs: number;
  endMs: number;
}

export interface StepTimingFields {
  createdAtMs: number | null;
  finishedGeneratingAtMs: number | null;
  startedAtMs: number | null;
  completedAtMs: number | null;
}

export interface ParsedCheckpointMetadata {
  createdAtMs: number | null;
  completedAtMs: number | null;
  durationSec: number | null;
  modelNum: number;
  inputTokens: number;
  outputTokens: number;
  responseOutputTokens: number;
  thinkingOutputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  dedupKey: string | null;
}

export interface ConversationTelemetrySnapshot {
  cascadeId: string;
  source: 'sqlite' | 'memory';
  requestCount: number;
  turnCount?: number;
  stepCount?: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  responseOutputTokens: number;
  thinkingOutputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cacheHitRate: number | null;
  cacheWarn: boolean;
  avgTps: number | null;
  peakTps?: number | null;
  latestTps?: number | null;
  speedHistory?: SpeedSample[];
  activeModel?: string;
  activeSpeedHistory?: SpeedSample[];
  modelSpeeds?: ModelSpeedComparison[];
  avgTtftSec: number | null;
  modelTimeSec?: number;
  toolTimeSec?: number;
  estimatedCostUsd: number | null;
  costEstimated: boolean;
  longContextRequests: number;
  modelId: string;
  modelLabel: string;
  startedAtMs: number | null;
  lastUserInputMs: number | null;
  lastUserMessage: string;
  maxGenIdx: number;
  updatedAtMs: number;
}

export type LiveStatusKind = 'waiting' | 'background' | 'running' | 'completed' | 'idle';

export interface LiveConversationStatus {
  kind: LiveStatusKind;
  isRunning: boolean;
  waitingCount: number;
  backgroundTaskCount: number;
  hasRunningSubagents: boolean;
  stepCount: number;
  runningStartMs: number | null;
  completedDurationMs: number | null;
  createdAtMs: number | null;
  lastUserInputMs: number | null;
  lastModifiedMs: number | null;
}

export interface ModelSpeedAccumulator {
  model: string;
  calls: number;
  sumRateOutput: number;
  sumRateStreamSec: number;
  rateSamples: number;
  peakTps: number | null;
  latestTps: number | null;
  sumTtftSec: number;
  ttftSamples: number;
  cacheReadTokens: number;
  cachePromptTokens: number;
  cacheSamples: number;
  rateOuts: number[];
  rateSecs: number[];
  ttftPoints: number[];
  speedHistory: SpeedSample[];
}

export interface TelemetryAccumulator {
  seenKeys: Set<string>;
  requestCount: number;
  inputTokens: number;
  outputTokens: number;
  responseOutputTokens: number;
  thinkingOutputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  sumRateOutput: number;
  sumRateStreamSec: number;
  rateSamples: number;
  peakTps: number | null;
  latestTps: number | null;
  speedHistory: SpeedSample[];
  sumTtftSec: number;
  ttftSamples: number;
  modelTimeSec: number;
  costUsd: number;
  costSamples: number;
  costEstimated: boolean;
  longContextRequests: number;
  modelId: string;
  modelLabel: string;
  activeModel: string;
  perModel: Map<string, ModelSpeedAccumulator>;
  maxGenIdx: number;
}

const MIN_RATE_STREAM_SEC = 1;
const MIN_BURST_STREAM_SEC = 2;
const MAX_SANE_TPS = 1_000;
const BUFFERED_THINK_MIN_RATIO = 0.6;
const BUFFERED_THINK_TTFT_MULTIPLIER = 1.5;
const BUFFERED_SHORT_TTFT_MULTIPLIER = 2;
const MAX_SANE_TTFT_SEC = 600;
const MAX_SANE_STREAM_SEC = 3_600;
const MAX_TOOL_INTERVAL_MS = 30 * 60 * 1_000;
const MAX_SPEED_HISTORY = 32;
const CACHE_WARN_MIN_INPUT_TOKENS = 20_000;
const CACHE_WARN_THRESHOLD = 0.5;
const MAX_MESSAGE_PREVIEW_CHARS = 160;
const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function decodeVarint(bytes: Uint8Array, offset: number): [number, number] | null {
  let i = offset;
  let result = 0;
  let mult = 1;
  let shift = 0;
  while (i < bytes.length) {
    const b = bytes[i++];
    if (shift < 49) {
      result += (b & 0x7f) * mult;
      mult *= 128;
    } else if ((b & 0x7f) !== 0) {
      result = Number.MAX_SAFE_INTEGER;
    }
    if ((b & 0x80) === 0) return [result, i];
    shift += 7;
    if (shift > 64) return null;
  }
  return null;
}

function toSafeNonNegInt(value: number): number {
  if (value <= 0) return 0;
  if (value > Number.MAX_SAFE_INTEGER) return Number.MAX_SAFE_INTEGER;
  return value;
}

function parseNonNegIntUnknown(value: unknown): number | null {
  if (typeof value === 'bigint') {
    const n = Number(value);
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const n = Number(value.trim());
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  }
  return null;
}

function skipWireValue(bytes: Uint8Array, wireType: number, offset: number): number | null {
  if (wireType === 0) {
    const v = decodeVarint(bytes, offset);
    return v ? v[1] : null;
  }
  if (wireType === 1) {
    return offset + 8 <= bytes.length ? offset + 8 : null;
  }
  if (wireType === 2) {
    const len = decodeVarint(bytes, offset);
    if (!len) return null;
    const n = toSafeNonNegInt(len[0]);
    const end = len[1] + n;
    return end <= bytes.length ? end : null;
  }
  if (wireType === 5) {
    return offset + 4 <= bytes.length ? offset + 4 : null;
  }
  return null;
}

function decodeUtf8(bytes: Uint8Array): string {
  return utf8Decoder.decode(bytes);
}

function parseProtoDurationSec(bytes: Uint8Array): number | null {
  let seconds = 0;
  let nanos = 0;
  let hasField = false;
  let i = 0;
  while (i < bytes.length) {
    const tag = decodeVarint(bytes, i);
    if (!tag) return null;
    i = tag[1];
    const fn = Math.floor(tag[0] / 8);
    const wt = tag[0] & 7;
    if (wt === 0 && (fn === 1 || fn === 2)) {
      const val = decodeVarint(bytes, i);
      if (!val) return null;
      i = val[1];
      if (fn === 1) seconds = toSafeNonNegInt(val[0]);
      else nanos = toSafeNonNegInt(val[0]);
      hasField = true;
    } else {
      const next = skipWireValue(bytes, wt, i);
      if (next === null) return null;
      i = next;
    }
  }
  if (!hasField || nanos >= 1_000_000_000) return null;
  const total = seconds + nanos / 1_000_000_000;
  return Number.isFinite(total) && total >= 0 ? total : null;
}

function parseProtoTimestampMs(bytes: Uint8Array): number | null {
  const sec = parseProtoDurationSec(bytes);
  if (sec === null || sec < 1_000_000_000) return null;
  return Math.round(sec * 1000);
}

interface ParsedUsageFields {
  modelNum: number;
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  apiProvider: number;
  responseId: string;
  responseOutputTokens: number;
  thinkingOutputTokens: number;
  messageId: string;
}

function parseUsageSubmessage(bytes: Uint8Array): ParsedUsageFields | null {
  const out: ParsedUsageFields = {
    modelNum: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    apiProvider: 0,
    responseId: '',
    responseOutputTokens: 0,
    thinkingOutputTokens: 0,
    messageId: '',
  };
  let hasTokenField = false;
  let i = 0;
  while (i < bytes.length) {
    const tag = decodeVarint(bytes, i);
    if (!tag) return null;
    i = tag[1];
    const fn = Math.floor(tag[0] / 8);
    const wt = tag[0] & 7;
    if (wt === 0) {
      const val = decodeVarint(bytes, i);
      if (!val) return null;
      i = val[1];
      const n = toSafeNonNegInt(val[0]);
      if (fn === 1) out.modelNum = n;
      else if (fn === 2) {
        out.inputTokens = n;
        hasTokenField = true;
      } else if (fn === 3) {
        out.outputTokens = n;
        hasTokenField = true;
      } else if (fn === 4) {
        out.cacheWriteTokens = n;
        hasTokenField = true;
      } else if (fn === 5) {
        out.cacheReadTokens = n;
        hasTokenField = true;
      } else if (fn === 6) out.apiProvider = n;
      else if (fn === 9) out.responseOutputTokens = n;
      else if (fn === 10) out.thinkingOutputTokens = n;
    } else if (wt === 2 && (fn === 7 || fn === 11)) {
      const len = decodeVarint(bytes, i);
      if (!len) return null;
      const n = toSafeNonNegInt(len[0]);
      const end = len[1] + n;
      if (end > bytes.length) return null;
      const str = decodeUtf8(bytes.subarray(len[1], end)).trim();
      if (fn === 7) out.responseId = str;
      else out.messageId = str;
      i = end;
    } else {
      const next = skipWireValue(bytes, wt, i);
      if (next === null) return null;
      i = next;
    }
  }
  return hasTokenField ? out : null;
}

function decodePackedMaxVarint(bytes: Uint8Array): number {
  let i = 0;
  let maxVal = -1;
  while (i < bytes.length) {
    const val = decodeVarint(bytes, i);
    if (!val) break;
    const n = toSafeNonNegInt(val[0]);
    if (n > maxVal) maxVal = n;
    i = val[1];
  }
  return maxVal;
}

function parseLastStepIndexMapEntry(bytes: Uint8Array): number | null {
  let key = '';
  let val = '';
  let i = 0;
  while (i < bytes.length) {
    const tag = decodeVarint(bytes, i);
    if (!tag) return null;
    i = tag[1];
    const fn = Math.floor(tag[0] / 8);
    const wt = tag[0] & 7;
    if (wt === 2 && (fn === 1 || fn === 2)) {
      const len = decodeVarint(bytes, i);
      if (!len) return null;
      const n = toSafeNonNegInt(len[0]);
      const end = len[1] + n;
      if (end > bytes.length || n > 64) return null;
      const s = decodeUtf8(bytes.subarray(len[1], end)).trim();
      if (fn === 1) key = s;
      else val = s;
      i = end;
    } else {
      const next = skipWireValue(bytes, wt, i);
      if (next === null) return null;
      i = next;
    }
  }
  if (key !== 'last_step_index' || !val) return null;
  const parsed = Number(val);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : null;
}

function parseChatModelStatusError(bytes: Uint8Array): { code: number; message: string } {
  let code = 0;
  let message = '';
  let i = 0;
  while (i < bytes.length) {
    const tag = decodeVarint(bytes, i);
    if (!tag) break;
    i = tag[1];
    const fn = Math.floor(tag[0] / 8);
    const wt = tag[0] & 7;
    if (fn === 5 && wt === 0) {
      const val = decodeVarint(bytes, i);
      if (!val) break;
      code = toSafeNonNegInt(val[0]);
      i = val[1];
    } else if (fn === 3 && wt === 2) {
      const len = decodeVarint(bytes, i);
      if (!len) break;
      const n = toSafeNonNegInt(len[0]);
      const end = len[1] + n;
      if (end > bytes.length) break;
      if (!message && n > 0) {
        const cappedEnd = len[1] + Math.min(n, 240);
        message = decodeUtf8(bytes.subarray(len[1], cappedEnd)).trim();
      }
      i = end;
    } else {
      const next = skipWireValue(bytes, wt, i);
      if (next === null) break;
      i = next;
    }
  }
  return { code, message };
}

function parsePlannerModelFallback(bytes: Uint8Array): string {
  let i = 0;
  while (i < bytes.length) {
    const tag = decodeVarint(bytes, i);
    if (!tag) return '';
    i = tag[1];
    const fn = Math.floor(tag[0] / 8);
    const wt = tag[0] & 7;
    if (fn === 28 && wt === 2) {
      const len = decodeVarint(bytes, i);
      if (!len) return '';
      const n = toSafeNonNegInt(len[0]);
      const end = len[1] + n;
      if (end > bytes.length || n > 200) return '';
      return decodeUtf8(bytes.subarray(len[1], end)).trim();
    }
    const next = skipWireValue(bytes, wt, i);
    if (next === null) return '';
    i = next;
  }
  return '';
}

/**
 * Shallow-scans an Antigravity gen_metadata protobuf blob in O(fields) time,
 * skipping large prompt/config payloads without allocating them.
 */
export function parseGenMetadataBlob(bytes: Uint8Array, idx = 0): ParsedGenMetadataRow | null {
  if (!bytes || bytes.length === 0) return null;

  let chatModelSlice: Uint8Array | null = null;
  let plannerSlice: Uint8Array | null = null;
  let maxStepIdx = -1;
  let i = 0;
  while (i < bytes.length) {
    const tag = decodeVarint(bytes, i);
    if (!tag) return null;
    i = tag[1];
    const fn = Math.floor(tag[0] / 8);
    const wt = tag[0] & 7;
    if (fn === 1 && wt === 2) {
      const len = decodeVarint(bytes, i);
      if (!len) return null;
      const n = toSafeNonNegInt(len[0]);
      const end = len[1] + n;
      if (end > bytes.length) return null;
      chatModelSlice = bytes.subarray(len[1], end);
      i = end;
    } else if (fn === 2 && wt === 0) {
      const val = decodeVarint(bytes, i);
      if (!val) return null;
      const n = toSafeNonNegInt(val[0]);
      if (n > maxStepIdx) maxStepIdx = n;
      i = val[1];
    } else if (fn === 2 && wt === 2) {
      const len = decodeVarint(bytes, i);
      if (!len) return null;
      const n = toSafeNonNegInt(len[0]);
      const end = len[1] + n;
      if (end > bytes.length) return null;
      const packedMax = decodePackedMaxVarint(bytes.subarray(len[1], end));
      if (packedMax > maxStepIdx) maxStepIdx = packedMax;
      i = end;
    } else if (fn === 3 && wt === 2) {
      const len = decodeVarint(bytes, i);
      if (!len) return null;
      const n = toSafeNonNegInt(len[0]);
      const end = len[1] + n;
      if (end > bytes.length) return null;
      plannerSlice = bytes.subarray(len[1], end);
      i = end;
    } else {
      const next = skipWireValue(bytes, wt, i);
      if (next === null) return null;
      i = next;
    }
  }

  if (!chatModelSlice || chatModelSlice.length === 0) return null;

  let modelNum = 0;
  let modelId = '';
  let modelLabel = '';
  let usage: ParsedUsageFields | null = null;
  let ttftSec: number | null = null;
  let streamSec: number | null = null;
  let lastStepIndex: number | null = null;
  let errorCode = 0;
  let errorMessage = '';

  let j = 0;
  while (j < chatModelSlice.length) {
    const tag = decodeVarint(chatModelSlice, j);
    if (!tag) return null;
    j = tag[1];
    const fn = Math.floor(tag[0] / 8);
    const wt = tag[0] & 7;

    if (fn === 3 && wt === 0) {
      const val = decodeVarint(chatModelSlice, j);
      if (!val) return null;
      modelNum = toSafeNonNegInt(val[0]);
      j = val[1];
    } else if (
      wt === 2 &&
      (fn === 4 || fn === 11 || fn === 12 || fn === 17 || fn === 19 || fn === 20 || fn === 21)
    ) {
      const len = decodeVarint(chatModelSlice, j);
      if (!len) return null;
      const n = toSafeNonNegInt(len[0]);
      const end = len[1] + n;
      if (end > chatModelSlice.length) return null;
      const slice = chatModelSlice.subarray(len[1], end);
      j = end;

      if (fn === 4) usage = parseUsageSubmessage(slice);
      else if (fn === 11) ttftSec = parseProtoDurationSec(slice);
      else if (fn === 12) streamSec = parseProtoDurationSec(slice);
      else if (fn === 17) {
        const err = parseChatModelStatusError(slice);
        if (err.code > 0) errorCode = err.code;
        if (err.message) errorMessage = err.message;
      } else if (fn === 19 && n <= 200) modelId = decodeUtf8(slice).trim();
      else if (fn === 20 && n <= 128 && lastStepIndex === null) {
        const parsedStepIdx = parseLastStepIndexMapEntry(slice);
        if (parsedStepIdx !== null) lastStepIndex = parsedStepIdx;
      } else if (fn === 21 && n <= 200) modelLabel = decodeUtf8(slice).trim();
    } else {
      const next = skipWireValue(chatModelSlice, wt, j);
      if (next === null) return null;
      j = next;
    }
  }

  const hasError = errorCode > 0 || errorMessage.length > 0;
  if (!usage && !hasError) return null;

  if (!modelLabel && !modelId && plannerSlice) {
    const fallback = parsePlannerModelFallback(plannerSlice);
    if (fallback) modelLabel = fallback;
  }

  const inputTokens = usage?.inputTokens ?? 0;
  const outputRaw = usage?.outputTokens ?? 0;
  const respRaw = usage?.responseOutputTokens ?? 0;
  const thinkRaw = usage?.thinkingOutputTokens ?? 0;
  const cacheReadTokens = usage?.cacheReadTokens ?? 0;
  const cacheWriteTokens = usage?.cacheWriteTokens ?? 0;

  const resolvedOut = outputRaw > 0 ? outputRaw : respRaw + thinkRaw;
  const resolvedResp = respRaw > 0 ? respRaw : Math.max(0, resolvedOut - thinkRaw);
  const providerPrefix = usage?.apiProvider ? String(usage.apiProvider) : '';
  const dedupKey = usage?.responseId
    ? `r:${providerPrefix}:${usage.responseId}`
    : usage?.messageId
      ? `m:${providerPrefix}:${usage.messageId}`
      : null;

  return {
    idx,
    maxStepIdx: maxStepIdx >= 0 ? maxStepIdx : (lastStepIndex ?? -1),
    modelNum: modelNum || (usage?.modelNum ?? 0),
    modelId,
    modelLabel,
    inputTokens,
    outputTokens: resolvedOut,
    responseOutputTokens: resolvedResp,
    thinkingOutputTokens: thinkRaw,
    cacheReadTokens,
    cacheWriteTokens,
    ttftSec,
    streamSec,
    dedupKey,
    hasError,
    errorCode,
    errorMessage,
  };
}

function cleanUserMessagePreview(raw: string): string {
  const collapsed = String(raw || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\s+/g, ' ')
    .trim();
  if (!collapsed) return '';
  if (collapsed.length <= MAX_MESSAGE_PREVIEW_CHARS) return collapsed;
  return `${collapsed.slice(0, MAX_MESSAGE_PREVIEW_CHARS - 1).trimEnd()}…`;
}

/**
 * Extracts the latest user prompt text from a step_type=14 (user input) protobuf step_payload.
 */
export function parseUserStepPayload(bytes: Uint8Array): string {
  if (!bytes || bytes.length === 0) return '';
  let f19Slice: Uint8Array | null = null;
  let i = 0;
  while (i < bytes.length) {
    const tag = decodeVarint(bytes, i);
    if (!tag) return '';
    i = tag[1];
    const fn = Math.floor(tag[0] / 8);
    const wt = tag[0] & 7;
    if (fn === 19 && wt === 2) {
      const len = decodeVarint(bytes, i);
      if (!len) return '';
      const n = toSafeNonNegInt(len[0]);
      const end = len[1] + n;
      if (end > bytes.length) return '';
      f19Slice = bytes.subarray(len[1], end);
      break;
    }
    const next = skipWireValue(bytes, wt, i);
    if (next === null) return '';
    i = next;
  }

  if (!f19Slice) return '';

  let primary = '';
  let fallback = '';
  let j = 0;
  while (j < f19Slice.length) {
    const tag = decodeVarint(f19Slice, j);
    if (!tag) break;
    j = tag[1];
    const fn = Math.floor(tag[0] / 8);
    const wt = tag[0] & 7;
    if (wt === 2 && (fn === 2 || fn === 3)) {
      const len = decodeVarint(f19Slice, j);
      if (!len) break;
      const n = toSafeNonNegInt(len[0]);
      const end = len[1] + n;
      if (end > f19Slice.length) break;
      const slice = f19Slice.subarray(len[1], end);
      j = end;
      if (fn === 2) {
        primary = cleanUserMessagePreview(decodeUtf8(slice));
        if (primary) return primary;
      } else if (fn === 3 && !fallback) {
        // Nested item message: field 1 is text chunk.
        let k = 0;
        while (k < slice.length) {
          const itag = decodeVarint(slice, k);
          if (!itag) break;
          k = itag[1];
          const ifn = Math.floor(itag[0] / 8);
          const iwt = itag[0] & 7;
          if (ifn === 1 && iwt === 2) {
            const ilen = decodeVarint(slice, k);
            if (!ilen) break;
            const inLen = toSafeNonNegInt(ilen[0]);
            const iEnd = ilen[1] + inLen;
            if (iEnd > slice.length) break;
            fallback = cleanUserMessagePreview(decodeUtf8(slice.subarray(ilen[1], iEnd)));
            break;
          }
          const inext = skipWireValue(slice, iwt, k);
          if (inext === null) break;
          k = inext;
        }
      }
    } else {
      const next = skipWireValue(f19Slice, wt, j);
      if (next === null) break;
      j = next;
    }
  }
  return primary || fallback;
}

/**
 * Extracts epoch ms from a step metadata protobuf blob (field 1 = google.protobuf.Timestamp).
 */
export function parseStepMetadataTimestampMs(bytes: Uint8Array): number | null {
  if (!bytes || bytes.length === 0) return null;
  let i = 0;
  while (i < bytes.length) {
    const tag = decodeVarint(bytes, i);
    if (!tag) return null;
    i = tag[1];
    const fn = Math.floor(tag[0] / 8);
    const wt = tag[0] & 7;
    if (fn === 1 && wt === 2) {
      const len = decodeVarint(bytes, i);
      if (!len) return null;
      const n = toSafeNonNegInt(len[0]);
      const end = len[1] + n;
      if (end > bytes.length) return null;
      return parseProtoTimestampMs(bytes.subarray(len[1], end));
    }
    const next = skipWireValue(bytes, wt, i);
    if (next === null) return null;
    i = next;
  }
  return null;
}

/**
 * Extracts timing timestamps from a step metadata protobuf blob
 * (f1=createdAt, f7=finishedGeneratingAt, f8=completedAt, f32=startedAt).
 */
export function parseStepMetadataTiming(bytes: Uint8Array): StepTimingFields | null {
  if (!bytes || bytes.length === 0) return null;
  let createdAtMs: number | null = null;
  let finishedGeneratingAtMs: number | null = null;
  let startedAtMs: number | null = null;
  let completedAtMs: number | null = null;
  let foundAny = false;
  let i = 0;
  while (i < bytes.length) {
    const tag = decodeVarint(bytes, i);
    if (!tag) return foundAny ? { createdAtMs, finishedGeneratingAtMs, startedAtMs, completedAtMs } : null;
    i = tag[1];
    const fn = Math.floor(tag[0] / 8);
    const wt = tag[0] & 7;
    if (wt === 2 && (fn === 1 || fn === 7 || fn === 8 || fn === 32)) {
      const len = decodeVarint(bytes, i);
      if (!len) break;
      const n = toSafeNonNegInt(len[0]);
      const end = len[1] + n;
      if (end > bytes.length) break;
      const ts = parseProtoTimestampMs(bytes.subarray(len[1], end));
      i = end;
      if (ts !== null) {
        foundAny = true;
        if (fn === 1) createdAtMs = ts;
        else if (fn === 7) finishedGeneratingAtMs = ts;
        else if (fn === 8) completedAtMs = ts;
        else if (fn === 32) startedAtMs = ts;
      }
    } else {
      const next = skipWireValue(bytes, wt, i);
      if (next === null) break;
      i = next;
    }
  }
  return foundAny ? { createdAtMs, finishedGeneratingAtMs, startedAtMs, completedAtMs } : null;
}

/**
 * Extracts a validated tool execution interval from step timing fields (null if incomplete or out of bounds).
 */
export function resolveToolExecutionInterval(timing: StepTimingFields | null): TimeIntervalMs | null {
  if (!timing || timing.completedAtMs === null) return null;
  const startMs = timing.startedAtMs ?? timing.finishedGeneratingAtMs ?? timing.createdAtMs;
  if (startMs === null) return null;
  const span = timing.completedAtMs - startMs;
  if (span <= 0 || span > MAX_TOOL_INTERVAL_MS) return null;
  return { startMs, endMs: timing.completedAtMs };
}

/**
 * Extracts timing and model usage fields from a checkpoint step's metadata protobuf blob
 * (f1=createdAt, f8=completedAt, f9=modelUsage). Returns null if no usage tokens are recorded.
 */
export function parseStepMetadataCheckpoint(bytes: Uint8Array): ParsedCheckpointMetadata | null {
  if (!bytes || bytes.length === 0) return null;
  let createdAtMs: number | null = null;
  let completedAtMs: number | null = null;
  let usage: ParsedUsageFields | null = null;
  let i = 0;
  while (i < bytes.length) {
    const tag = decodeVarint(bytes, i);
    if (!tag) break;
    i = tag[1];
    const fn = Math.floor(tag[0] / 8);
    const wt = tag[0] & 7;
    if (wt === 2 && (fn === 1 || fn === 8 || fn === 9)) {
      const len = decodeVarint(bytes, i);
      if (!len) break;
      const n = toSafeNonNegInt(len[0]);
      const end = len[1] + n;
      if (end > bytes.length) break;
      const slice = bytes.subarray(len[1], end);
      i = end;
      if (fn === 1) createdAtMs = parseProtoTimestampMs(slice);
      else if (fn === 8) completedAtMs = parseProtoTimestampMs(slice);
      else if (fn === 9) usage = parseUsageSubmessage(slice);
    } else {
      const next = skipWireValue(bytes, wt, i);
      if (next === null) break;
      i = next;
    }
  }

  if (!usage) return null;
  const outputRaw = usage.outputTokens;
  const respRaw = usage.responseOutputTokens;
  const thinkRaw = usage.thinkingOutputTokens;
  const resolvedOut = outputRaw > 0 ? outputRaw : respRaw + thinkRaw;
  const resolvedResp = respRaw > 0 ? respRaw : Math.max(0, resolvedOut - thinkRaw);
  const totalTok = usage.inputTokens + resolvedOut + usage.cacheReadTokens + usage.cacheWriteTokens;
  if (totalTok <= 0) return null;

  let durationSec: number | null = null;
  if (createdAtMs !== null && completedAtMs !== null) {
    const spanMs = completedAtMs - createdAtMs;
    if (spanMs > 0 && spanMs <= MAX_TOOL_INTERVAL_MS) {
      durationSec = Math.round((spanMs / 1000) * 10) / 10;
    }
  }

  const providerPrefix = usage.apiProvider ? String(usage.apiProvider) : '';
  const dedupKey = usage.responseId
    ? `r:${providerPrefix}:${usage.responseId}`
    : usage.messageId
      ? `m:${providerPrefix}:${usage.messageId}`
      : null;

  return {
    createdAtMs,
    completedAtMs,
    durationSec,
    modelNum: usage.modelNum,
    inputTokens: usage.inputTokens,
    outputTokens: resolvedOut,
    responseOutputTokens: resolvedResp,
    thinkingOutputTokens: thinkRaw,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
    dedupKey,
  };
}

/**
 * Merges overlapping wall-clock intervals so parallel tool invocations are never double-counted.
 */
export function mergeTimeIntervalsMs(intervals: readonly TimeIntervalMs[]): TimeIntervalMs[] {
  if (intervals.length <= 1) {
    return intervals
      .filter((iv) => Number.isFinite(iv.startMs) && Number.isFinite(iv.endMs) && iv.endMs > iv.startMs)
      .map((iv) => ({ startMs: iv.startMs, endMs: iv.endMs }));
  }
  const sorted = intervals
    .filter((iv) => Number.isFinite(iv.startMs) && Number.isFinite(iv.endMs) && iv.endMs > iv.startMs)
    .sort((a, b) => a.startMs - b.startMs);
  if (sorted.length === 0) return [];

  const merged: TimeIntervalMs[] = [{ startMs: sorted[0].startMs, endMs: sorted[0].endMs }];
  for (let i = 1; i < sorted.length; i += 1) {
    const cur = sorted[i];
    const last = merged[merged.length - 1];
    if (cur.startMs <= last.endMs) {
      if (cur.endMs > last.endMs) last.endMs = cur.endMs;
    } else {
      merged.push({ startMs: cur.startMs, endMs: cur.endMs });
    }
  }
  return merged;
}

export function sumTimeIntervalsSec(intervals: readonly TimeIntervalMs[]): number {
  let totalMs = 0;
  for (let i = 0; i < intervals.length; i += 1) {
    const span = intervals[i].endMs - intervals[i].startMs;
    if (span > 0) totalMs += span;
  }
  return totalMs / 1000;
}

const PARENT_REF_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Shallow-scans trajectory_metadata_blob to extract creation timestamp, project ID, and subagent lineage.
 */
export function parseTrajectoryMetadataBlob(bytes: Uint8Array): ParsedTrajectoryMetadata {
  const out: ParsedTrajectoryMetadata = {
    createdAtMs: null,
    projectId: '',
    parentCascadeId: '',
    rootCascadeId: '',
    subagentKind: 0,
  };
  if (!bytes || bytes.length === 0) return out;

  let i = 0;
  while (i < bytes.length) {
    const tag = decodeVarint(bytes, i);
    if (!tag) break;
    i = tag[1];
    const fn = Math.floor(tag[0] / 8);
    const wt = tag[0] & 7;
    if (fn === 17 && wt === 0) {
      const val = decodeVarint(bytes, i);
      if (!val) break;
      out.subagentKind = toSafeNonNegInt(val[0]);
      i = val[1];
    } else if (wt === 2 && (fn === 2 || fn === 5 || fn === 6 || fn === 18)) {
      const len = decodeVarint(bytes, i);
      if (!len) break;
      const n = toSafeNonNegInt(len[0]);
      const end = len[1] + n;
      if (end > bytes.length) break;
      const slice = bytes.subarray(len[1], end);
      i = end;
      if (fn === 2) {
        out.createdAtMs = parseProtoTimestampMs(slice);
      } else if (n <= 256) {
        const str = decodeUtf8(slice).trim();
        if (fn === 5) out.parentCascadeId = str.toLowerCase();
        else if (fn === 6) out.rootCascadeId = str.toLowerCase();
        else if (fn === 18) out.projectId = str;
      }
    } else {
      const next = skipWireValue(bytes, wt, i);
      if (next === null) break;
      i = next;
    }
  }
  return out;
}

/**
 * Shallow-scans a parent_references row protobuf blob for fork deduplication.
 * Protobuf omits scalar zero, so a missing field 2 represents a fork at step index 0.
 */
export function parseParentReferenceBlob(bytes: Uint8Array): ParsedParentReference | null {
  if (!bytes || bytes.length === 0) return null;
  let refCascadeId = '';
  let forkStepIdx = 0;
  let i = 0;
  while (i < bytes.length) {
    const tag = decodeVarint(bytes, i);
    if (!tag) break;
    i = tag[1];
    const fn = Math.floor(tag[0] / 8);
    const wt = tag[0] & 7;
    if (fn === 2 && wt === 0) {
      const val = decodeVarint(bytes, i);
      if (!val) break;
      forkStepIdx = toSafeNonNegInt(val[0]);
      i = val[1];
    } else if (fn === 6 && wt === 2) {
      const len = decodeVarint(bytes, i);
      if (!len) break;
      const n = toSafeNonNegInt(len[0]);
      const end = len[1] + n;
      if (end > bytes.length) break;
      if (n <= 128) {
        refCascadeId = decodeUtf8(bytes.subarray(len[1], end)).trim().toLowerCase();
      }
      i = end;
    } else {
      const next = skipWireValue(bytes, wt, i);
      if (next === null) break;
      i = next;
    }
  }
  if (!PARENT_REF_UUID_RE.test(refCascadeId)) return null;
  return { refCascadeId, forkStepIdx };
}

const GEMINI_LONG_CONTEXT_THRESHOLD = 200_000;

/**
 * Maps a model identifier or display label to per-1M-token USD reference rates.
 * Gemini Pro family includes the official >200K long-context pricing tier.
 * Internal/preview codenames (e.g. Neon/Hydrogen/Carbon) are mapped to closest public tier
 * and flagged with estimated=true.
 */
export function resolveModelPricing(modelId: string, modelLabel: string): ModelPricing | null {
  const key = `${modelId || ''} ${modelLabel || ''}`.trim().toLowerCase();
  if (!key) return null;

  // Claude models
  if (key.includes('claude')) {
    if (key.includes('opus')) {
      const isNewOpus = /opus[-_\s]*(?:4[.\-_][5-9]|5)/.test(key);
      return isNewOpus
        ? { inputPerM: 5.0, outputPerM: 25.0, cacheReadPerM: 0.5, cacheWritePerM: 6.25, estimated: key.includes('5') }
        : { inputPerM: 15.0, outputPerM: 75.0, cacheReadPerM: 1.5, cacheWritePerM: 18.75, estimated: false };
    }
    if (key.includes('haiku')) {
      return { inputPerM: 1.0, outputPerM: 5.0, cacheReadPerM: 0.1, cacheWritePerM: 1.25, estimated: false };
    }
    // Default Claude Sonnet tier
    return { inputPerM: 3.0, outputPerM: 15.0, cacheReadPerM: 0.3, cacheWritePerM: 3.75, estimated: false };
  }

  // Gemini models (including Antigravity preview codenames)
  if (key.includes('gemini')) {
    if (key.includes('flash-lite') || key.includes('flash lite')) {
      return { inputPerM: 0.1, outputPerM: 0.4, cacheReadPerM: 0.01, cacheWritePerM: 0.025, estimated: false };
    }
    if (key.includes('hydrogen')) {
      return { inputPerM: 0.5, outputPerM: 3.0, cacheReadPerM: 0.05, cacheWritePerM: 0.125, estimated: true };
    }
    if (key.includes('flash')) {
      return { inputPerM: 0.3, outputPerM: 2.5, cacheReadPerM: 0.03, cacheWritePerM: 0.075, estimated: false };
    }
    if (/2[.\-_]5/.test(key) && key.includes('pro')) {
      return {
        inputPerM: 1.25,
        outputPerM: 10.0,
        cacheReadPerM: 0.125,
        cacheWritePerM: 0.3125,
        estimated: false,
        longContext: {
          thresholdTokens: GEMINI_LONG_CONTEXT_THRESHOLD,
          inputPerM: 2.5,
          outputPerM: 15.0,
          cacheReadPerM: 0.25,
          cacheWritePerM: 0.625,
        },
      };
    }
    if (key.includes('neon') || key.includes('carbon')) {
      return {
        inputPerM: 2.0,
        outputPerM: 12.0,
        cacheReadPerM: 0.2,
        cacheWritePerM: 0.5,
        estimated: true,
        longContext: {
          thresholdTokens: GEMINI_LONG_CONTEXT_THRESHOLD,
          inputPerM: 4.0,
          outputPerM: 18.0,
          cacheReadPerM: 0.4,
          cacheWritePerM: 1.0,
        },
      };
    }
    if (key.includes('pro')) {
      return {
        inputPerM: 2.0,
        outputPerM: 12.0,
        cacheReadPerM: 0.2,
        cacheWritePerM: 0.5,
        estimated: false,
        longContext: {
          thresholdTokens: GEMINI_LONG_CONTEXT_THRESHOLD,
          inputPerM: 4.0,
          outputPerM: 18.0,
          cacheReadPerM: 0.4,
          cacheWritePerM: 1.0,
        },
      };
    }
    return {
      inputPerM: 1.25,
      outputPerM: 10.0,
      cacheReadPerM: 0.125,
      cacheWritePerM: 0.3,
      estimated: true,
      longContext: {
        thresholdTokens: GEMINI_LONG_CONTEXT_THRESHOLD,
        inputPerM: 2.5,
        outputPerM: 15.0,
        cacheReadPerM: 0.25,
        cacheWritePerM: 0.6,
      },
    };
  }

  // OpenAI GPT / o-series
  if (key.includes('gpt-5')) {
    return { inputPerM: 1.25, outputPerM: 10.0, cacheReadPerM: 0.125, cacheWritePerM: 0, estimated: false };
  }
  if (key.includes('gpt-4o') || key.includes('o3') || key.includes('o4')) {
    return { inputPerM: 2.5, outputPerM: 10.0, cacheReadPerM: 1.25, cacheWritePerM: 0, estimated: false };
  }

  return null;
}

export function estimateRowCostUsd(
  row: Pick<
    ParsedGenMetadataRow,
    'modelId' | 'modelLabel' | 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'
  >
): { costUsd: number; estimated: boolean; longContext: boolean } | null {
  const pricing = resolveModelPricing(row.modelId, row.modelLabel);
  if (!pricing) return null;
  const promptInputTokens = row.inputTokens + row.cacheReadTokens + row.cacheWriteTokens;
  const longContext = Boolean(
    pricing.longContext && promptInputTokens > pricing.longContext.thresholdTokens
  );
  const tier: ModelPricingTier =
    longContext && pricing.longContext ? pricing.longContext : pricing;
  const costUsd =
    (row.inputTokens * tier.inputPerM +
      row.outputTokens * tier.outputPerM +
      row.cacheReadTokens * tier.cacheReadPerM +
      row.cacheWriteTokens * tier.cacheWritePerM) /
    1_000_000;
  return { costUsd, estimated: pricing.estimated, longContext };
}

export function createTelemetryAccumulator(): TelemetryAccumulator {
  return {
    seenKeys: new Set<string>(),
    requestCount: 0,
    inputTokens: 0,
    outputTokens: 0,
    responseOutputTokens: 0,
    thinkingOutputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    sumRateOutput: 0,
    sumRateStreamSec: 0,
    rateSamples: 0,
    peakTps: null,
    latestTps: null,
    speedHistory: [],
    sumTtftSec: 0,
    ttftSamples: 0,
    modelTimeSec: 0,
    costUsd: 0,
    costSamples: 0,
    costEstimated: false,
    longContextRequests: 0,
    modelId: '',
    modelLabel: '',
    activeModel: '',
    perModel: new Map<string, ModelSpeedAccumulator>(),
    maxGenIdx: -1,
  };
}

function cloneModelSpeedAcc(src: ModelSpeedAccumulator): ModelSpeedAccumulator {
  return {
    model: src.model,
    calls: src.calls,
    sumRateOutput: src.sumRateOutput,
    sumRateStreamSec: src.sumRateStreamSec,
    rateSamples: src.rateSamples,
    peakTps: src.peakTps,
    latestTps: src.latestTps,
    sumTtftSec: src.sumTtftSec,
    ttftSamples: src.ttftSamples,
    cacheReadTokens: src.cacheReadTokens,
    cachePromptTokens: src.cachePromptTokens,
    cacheSamples: src.cacheSamples,
    rateOuts: src.rateOuts.slice(),
    rateSecs: src.rateSecs.slice(),
    ttftPoints: src.ttftPoints.slice(),
    speedHistory: src.speedHistory.slice(),
  };
}

export function cloneTelemetryAccumulator(src: TelemetryAccumulator): TelemetryAccumulator {
  const perModel = new Map<string, ModelSpeedAccumulator>();
  for (const [k, v] of src.perModel) {
    perModel.set(k, cloneModelSpeedAcc(v));
  }
  return {
    seenKeys: new Set(src.seenKeys),
    requestCount: src.requestCount,
    inputTokens: src.inputTokens,
    outputTokens: src.outputTokens,
    responseOutputTokens: src.responseOutputTokens,
    thinkingOutputTokens: src.thinkingOutputTokens,
    cacheReadTokens: src.cacheReadTokens,
    cacheWriteTokens: src.cacheWriteTokens,
    sumRateOutput: src.sumRateOutput,
    sumRateStreamSec: src.sumRateStreamSec,
    rateSamples: src.rateSamples,
    peakTps: src.peakTps,
    latestTps: src.latestTps,
    speedHistory: src.speedHistory.slice(),
    sumTtftSec: src.sumTtftSec,
    ttftSamples: src.ttftSamples,
    modelTimeSec: src.modelTimeSec,
    costUsd: src.costUsd,
    costSamples: src.costSamples,
    costEstimated: src.costEstimated,
    longContextRequests: src.longContextRequests,
    modelId: src.modelId,
    modelLabel: src.modelLabel,
    activeModel: src.activeModel,
    perModel,
    maxGenIdx: src.maxGenIdx,
  };
}

function getOrCreateModelAcc(acc: TelemetryAccumulator, model: string): ModelSpeedAccumulator {
  let entry = acc.perModel.get(model);
  if (!entry) {
    entry = {
      model,
      calls: 0,
      sumRateOutput: 0,
      sumRateStreamSec: 0,
      rateSamples: 0,
      peakTps: null,
      latestTps: null,
      sumTtftSec: 0,
      ttftSamples: 0,
      cacheReadTokens: 0,
      cachePromptTokens: 0,
      cacheSamples: 0,
      rateOuts: [],
      rateSecs: [],
      ttftPoints: [],
      speedHistory: [],
    };
    acc.perModel.set(model, entry);
  }
  return entry;
}

function computeIntraWeightedTps(
  outs: readonly number[],
  secs: readonly number[]
): { firstHalf: number | null; recent: number | null } {
  const n = outs.length;
  if (n < MIN_INTRA_SPEED_SAMPLES) {
    return { firstHalf: null, recent: null };
  }
  const halfEnd = Math.floor(n / 2);
  const recentStart = Math.max(halfEnd, n - INTRA_RECENT_WINDOW);
  let firstOut = 0;
  let firstSec = 0;
  for (let i = 0; i < halfEnd; i += 1) {
    firstOut += outs[i];
    firstSec += secs[i];
  }
  let recentOut = 0;
  let recentSec = 0;
  for (let i = recentStart; i < n; i += 1) {
    recentOut += outs[i];
    recentSec += secs[i];
  }
  return {
    firstHalf: firstSec > 0 ? firstOut / firstSec : null,
    recent: recentSec > 0 ? recentOut / recentSec : null,
  };
}

function computeIntraAvgTtft(
  points: readonly number[]
): { firstHalf: number | null; recent: number | null } {
  const n = points.length;
  if (n < MIN_INTRA_SPEED_SAMPLES) {
    return { firstHalf: null, recent: null };
  }
  const halfEnd = Math.floor(n / 2);
  const recentStart = Math.max(halfEnd, n - INTRA_RECENT_WINDOW);
  let firstSum = 0;
  for (let i = 0; i < halfEnd; i += 1) firstSum += points[i];
  let recentSum = 0;
  for (let i = recentStart; i < n; i += 1) recentSum += points[i];
  const recentCount = n - recentStart;
  return {
    firstHalf: halfEnd > 0 ? firstSum / halfEnd : null,
    recent: recentCount > 0 ? recentSum / recentCount : null,
  };
}

/**
 * Detects server-buffered flushes where generation elapsed during TTFT before the first viewable
 * chunk arrived, inflating outputTokens / streamSec across thinking-heavy replies and <2s bursts
 * preceded by a long TTFT.
 */
function isBufferedStreamFlush(row: ParsedGenMetadataRow): boolean {
  if (row.streamSec === null || row.ttftSec === null || row.outputTokens <= 0) {
    return false;
  }
  if (
    row.thinkingOutputTokens / row.outputTokens >= BUFFERED_THINK_MIN_RATIO &&
    row.ttftSec > row.streamSec * BUFFERED_THINK_TTFT_MULTIPLIER
  ) {
    return true;
  }
  return (
    row.streamSec < MIN_BURST_STREAM_SEC &&
    row.ttftSec > row.streamSec * BUFFERED_SHORT_TTFT_MULTIPLIER
  );
}

export function ingestGenMetadataRow(
  acc: TelemetryAccumulator,
  row: ParsedGenMetadataRow,
  timestampMs: number | null = null
): boolean {
  if (row.idx > acc.maxGenIdx) {
    acc.maxGenIdx = row.idx;
  }
  if (row.dedupKey) {
    if (acc.seenKeys.has(row.dedupKey)) return false;
    acc.seenKeys.add(row.dedupKey);
  }

  acc.requestCount += 1;
  acc.inputTokens += row.inputTokens;
  acc.outputTokens += row.outputTokens;
  acc.responseOutputTokens += row.responseOutputTokens;
  acc.thinkingOutputTokens += row.thinkingOutputTokens;
  acc.cacheReadTokens += row.cacheReadTokens;
  acc.cacheWriteTokens += row.cacheWriteTokens;

  if (row.modelId) acc.modelId = row.modelId;
  if (row.modelLabel) acc.modelLabel = row.modelLabel;

  const canonicalModel =
    row.modelLabel || row.modelId
      ? normalizeCanonicalModelName(row.modelLabel, row.modelId)
      : acc.activeModel;
  const modelAcc =
    canonicalModel && canonicalModel !== 'Unknown'
      ? getOrCreateModelAcc(acc, canonicalModel)
      : null;
  if (modelAcc) {
    acc.activeModel = canonicalModel;
    modelAcc.calls += 1;
    const rowPrompt = row.inputTokens + row.cacheReadTokens + row.cacheWriteTokens;
    if (rowPrompt > 0) {
      modelAcc.cacheReadTokens += row.cacheReadTokens;
      modelAcc.cachePromptTokens += rowPrompt;
      modelAcc.cacheSamples += 1;
    }
  }

  if (row.streamSec !== null && row.streamSec >= 0 && row.streamSec <= MAX_SANE_STREAM_SEC) {
    acc.modelTimeSec += row.streamSec;
  }

  if (
    row.outputTokens > 0 &&
    row.streamSec !== null &&
    row.streamSec >= MIN_RATE_STREAM_SEC &&
    !isBufferedStreamFlush(row)
  ) {
    const tps = row.outputTokens / row.streamSec;
    if (Number.isFinite(tps) && tps > 0 && tps <= MAX_SANE_TPS) {
      acc.sumRateOutput += row.outputTokens;
      acc.sumRateStreamSec += row.streamSec;
      acc.rateSamples += 1;
      acc.latestTps = tps;
      if (acc.peakTps === null || tps > acc.peakTps) {
        acc.peakTps = tps;
      }
      const roundedTs =
        timestampMs !== null && Number.isFinite(timestampMs) && timestampMs > 0
          ? Math.round(timestampMs)
          : null;
      const sample: SpeedSample = {
        seq: acc.rateSamples,
        tps: Math.round(tps * 10) / 10,
        modelId: row.modelId || row.modelLabel || '',
        timestampMs: roundedTs,
      };
      acc.speedHistory.push(sample);
      if (acc.speedHistory.length > MAX_SPEED_HISTORY) {
        acc.speedHistory.splice(0, acc.speedHistory.length - MAX_SPEED_HISTORY);
      }
      if (modelAcc) {
        modelAcc.sumRateOutput += row.outputTokens;
        modelAcc.sumRateStreamSec += row.streamSec;
        modelAcc.rateSamples += 1;
        modelAcc.latestTps = tps;
        if (modelAcc.peakTps === null || tps > modelAcc.peakTps) {
          modelAcc.peakTps = tps;
        }
        modelAcc.rateOuts.push(row.outputTokens);
        modelAcc.rateSecs.push(row.streamSec);
        modelAcc.speedHistory.push(sample);
        if (modelAcc.speedHistory.length > MAX_SPEED_HISTORY) {
          modelAcc.speedHistory.splice(0, modelAcc.speedHistory.length - MAX_SPEED_HISTORY);
        }
      }
    }
  }

  if (row.ttftSec !== null && row.ttftSec >= 0 && row.ttftSec <= MAX_SANE_TTFT_SEC) {
    acc.sumTtftSec += row.ttftSec;
    acc.ttftSamples += 1;
    acc.modelTimeSec += row.ttftSec;
    if (modelAcc) {
      modelAcc.sumTtftSec += row.ttftSec;
      modelAcc.ttftSamples += 1;
      modelAcc.ttftPoints.push(row.ttftSec);
    }
  }

  const cost = estimateRowCostUsd(row);
  if (cost) {
    acc.costUsd += cost.costUsd;
    acc.costSamples += 1;
    if (cost.estimated) acc.costEstimated = true;
    if (cost.longContext) acc.longContextRequests += 1;
  }

  return true;
}

export function finalizeTelemetrySnapshot(
  acc: TelemetryAccumulator,
  meta: {
    cascadeId: string;
    source: 'sqlite' | 'memory';
    startedAtMs: number | null;
    lastUserInputMs: number | null;
    lastUserMessage: string;
    turnCount?: number;
    stepCount?: number;
    toolTimeSec?: number;
    nowMs?: number;
  }
): ConversationTelemetrySnapshot {
  const totalInput = acc.inputTokens + acc.cacheReadTokens + acc.cacheWriteTokens;
  const totalTokens = totalInput + acc.outputTokens;
  const cacheHitRate = totalInput > 0 ? acc.cacheReadTokens / totalInput : null;
  const cacheWarn =
    totalInput >= CACHE_WARN_MIN_INPUT_TOKENS &&
    cacheHitRate !== null &&
    cacheHitRate < CACHE_WARN_THRESHOLD;
  const avgTps = acc.sumRateStreamSec > 0 ? acc.sumRateOutput / acc.sumRateStreamSec : null;
  const avgTtftSec = acc.ttftSamples > 0 ? acc.sumTtftSec / acc.ttftSamples : null;

  const modelSpeeds: ModelSpeedComparison[] = [];
  for (const m of acc.perModel.values()) {
    const intraTps = computeIntraWeightedTps(m.rateOuts, m.rateSecs);
    const intraTtft = computeIntraAvgTtft(m.ttftPoints);
    modelSpeeds.push({
      model: m.model,
      calls: m.calls,
      avgTps: m.sumRateStreamSec > 0 ? m.sumRateOutput / m.sumRateStreamSec : null,
      peakTps: m.peakTps,
      latestTps: m.latestTps,
      avgTtftSec: m.ttftSamples > 0 ? m.sumTtftSec / m.ttftSamples : null,
      rateSamples: m.rateSamples,
      ttftSamples: m.ttftSamples,
      cacheHitRate: m.cachePromptTokens > 0 ? m.cacheReadTokens / m.cachePromptTokens : null,
      cacheSamples: m.cacheSamples,
      intraRecentTps: intraTps.recent,
      intraFirstHalfTps: intraTps.firstHalf,
      intraRecentTtftSec: intraTtft.recent,
      intraFirstHalfTtftSec: intraTtft.firstHalf,
    });
  }
  modelSpeeds.sort((a, b) => {
    if (a.model === acc.activeModel) return -1;
    if (b.model === acc.activeModel) return 1;
    return b.calls - a.calls;
  });
  const activeEntry = acc.activeModel ? acc.perModel.get(acc.activeModel) : undefined;
  const activeSpeedHistory =
    acc.perModel.size > 1 && activeEntry && activeEntry.speedHistory.length > 0
      ? activeEntry.speedHistory.slice()
      : undefined;

  return {
    cascadeId: meta.cascadeId,
    source: meta.source,
    requestCount: acc.requestCount,
    turnCount: meta.turnCount ?? 0,
    stepCount: meta.stepCount ?? 0,
    totalTokens,
    inputTokens: acc.inputTokens,
    outputTokens: acc.outputTokens,
    responseOutputTokens: acc.responseOutputTokens,
    thinkingOutputTokens: acc.thinkingOutputTokens,
    cacheReadTokens: acc.cacheReadTokens,
    cacheWriteTokens: acc.cacheWriteTokens,
    cacheHitRate,
    cacheWarn,
    avgTps,
    peakTps: acc.peakTps,
    latestTps: acc.latestTps,
    speedHistory: acc.speedHistory.slice(),
    ...(acc.activeModel ? { activeModel: acc.activeModel } : {}),
    ...(activeSpeedHistory ? { activeSpeedHistory } : {}),
    ...(modelSpeeds.length > 0 ? { modelSpeeds } : {}),
    avgTtftSec,
    modelTimeSec: Math.round(acc.modelTimeSec * 10) / 10,
    toolTimeSec:
      meta.toolTimeSec !== undefined && Number.isFinite(meta.toolTimeSec) && meta.toolTimeSec >= 0
        ? Math.round(meta.toolTimeSec * 10) / 10
        : 0,
    estimatedCostUsd: acc.costSamples > 0 ? acc.costUsd : null,
    costEstimated: acc.costEstimated,
    longContextRequests: acc.longContextRequests,
    modelId: acc.modelId,
    modelLabel: acc.modelLabel,
    startedAtMs: meta.startedAtMs,
    lastUserInputMs: meta.lastUserInputMs,
    lastUserMessage: meta.lastUserMessage,
    maxGenIdx: acc.maxGenIdx,
    updatedAtMs: meta.nowMs ?? Date.now(),
  };
}

function parseStepTimestampSec(value: unknown): number | null {
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isFinite(ms) && ms >= 0 ? ms / 1000 : null;
  }
  const ms = parseProtobufTimestampMs(value);
  return ms !== null ? ms / 1000 : null;
}

const NON_TOOL_MEMORY_CASES = new Set<string>([
  'userInput',
  'plannerResponse',
  'systemMessage',
  'ephemeralMessage',
  'errorMessage',
  'checkpoint',
]);

/**
 * Fallback builder from in-memory AgentStateProvider trajectorySlice.stepsInSlice
 * (used when daemon RPC is unavailable, e.g. --once mode, or before SQLite flushes).
 */
export function buildTelemetryFromMemorySteps(
  cascadeId: string,
  rawSteps: unknown,
  modelLabelFallback = '',
  extra?: { turnCount?: number; stepCount?: number }
): ConversationTelemetrySnapshot | null {
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) return null;
  const acc = createTelemetryAccumulator();
  let startedAtMs: number | null = null;
  let lastUserInputMs: number | null = null;
  let inferredTurns = 0;
  const toolIntervals: TimeIntervalMs[] = [];

  for (let i = 0; i < rawSteps.length; i += 1) {
    const step = rawSteps[i];
    if (!isRecord(step)) continue;
    const stepCase =
      isRecord(step.step) && typeof step.step.case === 'string' ? step.step.case : '';
    const metadata = isRecord(step.metadata) ? step.metadata : null;
    if (!metadata) continue;

    const createSec = parseStepTimestampSec(metadata.createdAt);
    if (createSec !== null && startedAtMs === null) {
      startedAtMs = Math.round(createSec * 1000);
    }

    if (stepCase === 'userInput') {
      inferredTurns += 1;
      if (createSec !== null) lastUserInputMs = Math.round(createSec * 1000);
    } else if (stepCase && !NON_TOOL_MEMORY_CASES.has(stepCase)) {
      const startSec =
        parseStepTimestampSec(metadata.startedAt) ??
        parseStepTimestampSec(metadata.finishedGeneratingAt) ??
        createSec;
      const compSec = parseStepTimestampSec(metadata.completedAt);
      if (startSec !== null && compSec !== null) {
        const iv = resolveToolExecutionInterval({
          createdAtMs: createSec !== null ? Math.round(createSec * 1000) : null,
          finishedGeneratingAtMs: null,
          startedAtMs: Math.round(startSec * 1000),
          completedAtMs: Math.round(compSec * 1000),
        });
        if (iv) toolIntervals.push(iv);
      }
    }

    const usage = isRecord(metadata.modelUsage) ? metadata.modelUsage : null;
    if (!usage) continue;

    const inputTokens = parseNonNegIntUnknown(usage.inputTokens) ?? 0;
    const rawOut = parseNonNegIntUnknown(usage.outputTokens);
    const respOut = parseNonNegIntUnknown(usage.responseOutputTokens) ?? 0;
    const thinkOut = parseNonNegIntUnknown(usage.thinkingOutputTokens) ?? 0;
    const outputTokens = rawOut ?? respOut + thinkOut;
    const cacheReadTokens = parseNonNegIntUnknown(usage.cacheReadTokens) ?? 0;
    const cacheWriteTokens = parseNonNegIntUnknown(usage.cacheWriteTokens) ?? 0;

    const viewSec = parseStepTimestampSec(metadata.viewableAt);
    const finishSec = parseStepTimestampSec(metadata.finishedGeneratingAt);
    const streamSec =
      viewSec !== null && finishSec !== null && finishSec > viewSec ? finishSec - viewSec : null;
    const ttftSec =
      createSec !== null && viewSec !== null && viewSec >= createSec ? viewSec - createSec : null;

    const provider =
      usage.apiProvider !== undefined && usage.apiProvider !== null ? String(usage.apiProvider) : '';
    const responseId = typeof usage.responseId === 'string' ? usage.responseId.trim() : '';
    const messageId = typeof usage.messageId === 'string' ? usage.messageId.trim() : '';
    const dedupKey = responseId
      ? `r:${provider}:${responseId}`
      : messageId
        ? `m:${provider}:${messageId}`
        : null;

    const modelLabel =
      typeof metadata.modelLabel === 'string' && metadata.modelLabel.trim()
        ? metadata.modelLabel.trim()
        : modelLabelFallback;

    const tsSec = finishSec ?? viewSec ?? createSec;
    ingestGenMetadataRow(
      acc,
      {
        idx: i,
        maxStepIdx: i,
        modelNum: parseNonNegIntUnknown(usage.model) ?? 0,
        modelId: typeof metadata.generatorModel === 'string' ? metadata.generatorModel : '',
        modelLabel,
        inputTokens,
        outputTokens,
        responseOutputTokens: respOut || Math.max(0, outputTokens - thinkOut),
        thinkingOutputTokens: thinkOut,
        cacheReadTokens,
        cacheWriteTokens,
        ttftSec,
        streamSec,
        dedupKey,
        hasError: false,
        errorCode: 0,
        errorMessage: '',
      },
      tsSec !== null ? Math.round(tsSec * 1000) : null
    );
  }

  if (acc.requestCount === 0) return null;
  const mergedTools = mergeTimeIntervalsMs(toolIntervals);
  return finalizeTelemetrySnapshot(acc, {
    cascadeId,
    source: 'memory',
    startedAtMs,
    lastUserInputMs,
    lastUserMessage: '',
    turnCount: extra?.turnCount ?? inferredTurns,
    stepCount: extra?.stepCount ?? rawSteps.length,
    toolTimeSec: sumTimeIntervalsSec(mergedTools),
  });
}

/**
 * Extracts real-time conversation status (waiting/background/running/completed/idle) from Redux store.
 */
export function extractLiveConversationStatus(
  storeState: unknown,
  cascadeId: string,
  timing?: { runningStartMs?: number | null; completedDurationMs?: number | null }
): LiveConversationStatus {
  const empty: LiveConversationStatus = {
    kind: 'idle',
    isRunning: false,
    waitingCount: 0,
    backgroundTaskCount: 0,
    hasRunningSubagents: false,
    stepCount: 0,
    runningStartMs: timing?.runningStartMs ?? null,
    completedDurationMs: timing?.completedDurationMs ?? null,
    createdAtMs: null,
    lastUserInputMs: null,
    lastModifiedMs: null,
  };

  if (!isRecord(storeState) || !cascadeId) return empty;
  const traj = isRecord(storeState.trajectorySummaries) ? storeState.trajectorySummaries : null;
  const summaries = traj && isRecord(traj.summaries) ? traj.summaries : null;
  const summary = summaries && isRecord(summaries[cascadeId]) ? summaries[cascadeId] : null;
  if (!summary) {
    if (empty.runningStartMs !== null) {
      return { ...empty, kind: 'running', isRunning: true };
    }
    if (empty.completedDurationMs !== null) {
      return { ...empty, kind: 'completed' };
    }
    return empty;
  }

  const isRunning = Number(summary.status) === RUNNING_STATUS_CODE;
  const waitingCount = Array.isArray(summary.waitingSteps) ? summary.waitingSteps.length : 0;
  const backgroundTaskCount = parseNonNegIntUnknown(summary.backgroundTaskCount) ?? 0;
  const hasRunningSubagents = Boolean(summary.hasRunningSubagents || summary.hasActiveChildren);
  const stepCount = parseNonNegIntUnknown(summary.stepCount) ?? 0;
  const createdAtMs = parseProtobufTimestampMs(summary.createdTime);
  const lastUserInputMs = parseProtobufTimestampMs(summary.lastUserInputTime);
  const lastModifiedMs = parseProtobufTimestampMs(summary.lastModifiedTime);

  const runningStartMs =
    timing?.runningStartMs ?? (isRunning ? lastUserInputMs ?? lastModifiedMs : null);
  const completedDurationMs = isRunning ? null : (timing?.completedDurationMs ?? null);

  let kind: LiveStatusKind = 'idle';
  if (waitingCount > 0) {
    kind = 'waiting';
  } else if (backgroundTaskCount > 0 || hasRunningSubagents) {
    kind = 'background';
  } else if (isRunning) {
    kind = 'running';
  } else if (completedDurationMs !== null) {
    kind = 'completed';
  }

  return {
    kind,
    isRunning,
    waitingCount,
    backgroundTaskCount,
    hasRunningSubagents,
    stepCount,
    runningStartMs,
    completedDurationMs,
    createdAtMs,
    lastUserInputMs,
    lastModifiedMs,
  };
}

/**
 * Formats large token counts cleanly (e.g. 240.99M, 7.67M, 966.3K, 44.2K, 820).
 */
export function formatTelemetryTokens(tokens: number): string {
  const n = Math.max(0, Math.round(Number(tokens) || 0));
  if (n >= 1_000_000_000) {
    const b = n / 1_000_000_000;
    return `${b >= 100 ? b.toFixed(0) : b.toFixed(2).replace(/\.?0+$/, '')}B`;
  }
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return `${m.toFixed(2).replace(/\.?0+$/, '')}M`;
  }
  if (n >= 1_000) {
    const k = n / 1_000;
    return `${k.toFixed(1).replace(/\.0$/, '')}K`;
  }
  return String(n);
}

/**
 * Formats a USD cost estimate concisely in the chosen display currency
 * (e.g. $72.3, $4.85, $0.12, <$0.01, ¥520.6, --).
 */
export function formatCostUsd(
  usd: number | null,
  currency: CurrencyDisplayLike = DEFAULT_CURRENCY_CONFIG
): string {
  return formatCompactCurrency(usd, currency);
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * Formats an epoch timestamp as local HH:mm:ss.
 */
export function formatClockHms(epochMs: number): string {
  if (!Number.isFinite(epochMs) || epochMs <= 0) return '';
  const d = new Date(epochMs);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/**
 * Formats elapsed duration in Chinese verbose form (e.g. 2 小时 11 分 46 秒, 18 分 24 秒, 48 秒).
 */
export function formatElapsedVerbose(ms: number): string {
  const totalSec = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) return `${hours} 小时 ${mins} 分 ${secs} 秒`;
  if (mins > 0) return `${mins} 分 ${secs} 秒`;
  return `${secs} 秒`;
}

/**
 * Formats cumulative model/tool/TTFT durations concisely for narrow 3-column stat strips.
 */
export function formatCompactDurationSec(sec: number | null | undefined, isZh: boolean): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec) || sec <= 0) return '--';
  if (sec < 10) {
    return isZh ? `${sec.toFixed(1)}秒` : `${sec.toFixed(1)}s`;
  }
  const rounded = Math.round(sec);
  const hours = Math.floor(rounded / 3600);
  const mins = Math.floor((rounded % 3600) / 60);
  const secs = rounded % 60;
  if (hours > 0) {
    return isZh ? `${hours}时${pad2(mins)}分` : `${hours}h ${pad2(mins)}m`;
  }
  if (mins > 0) {
    return isZh ? `${mins}分${pad2(secs)}秒` : `${mins}m ${pad2(secs)}s`;
  }
  return isZh ? `${secs}秒` : `${secs}s`;
}
