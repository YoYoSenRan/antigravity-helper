import { parseProtobufTimestampMs, RUNNING_STATUS_CODE } from './sidebar.ts';

export interface ModelPricing {
  inputPerM: number;
  outputPerM: number;
  cacheReadPerM: number;
  cacheWritePerM: number;
  estimated: boolean;
}

export interface ParsedGenMetadataRow {
  idx: number;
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
}

export interface ConversationTelemetrySnapshot {
  cascadeId: string;
  source: 'sqlite' | 'memory';
  requestCount: number;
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
  avgTtftSec: number | null;
  estimatedCostUsd: number | null;
  costEstimated: boolean;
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
  sumTtftSec: number;
  ttftSamples: number;
  costUsd: number;
  costSamples: number;
  costEstimated: boolean;
  modelId: string;
  modelLabel: string;
  maxGenIdx: number;
}

const MIN_RATE_STREAM_SEC = 0.3;
const MAX_SANE_TPS = 5_000;
const MAX_SANE_TTFT_SEC = 600;
const CACHE_WARN_MIN_INPUT_TOKENS = 20_000;
const CACHE_WARN_THRESHOLD = 0.5;
const MAX_MESSAGE_PREVIEW_CHARS = 160;
const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function decodeVarint(bytes: Uint8Array, offset: number): [bigint, number] | null {
  let result = 0n;
  let shift = 0n;
  let i = offset;
  while (i < bytes.length) {
    const b = bytes[i++];
    result |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) return [result, i];
    shift += 7n;
    if (shift > 64n) return null;
  }
  return null;
}

function toSafeNonNegInt(value: bigint): number {
  if (value <= 0n) return 0;
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) return Number.MAX_SAFE_INTEGER;
  return Number(value);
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
    const fn = Number(tag[0] >> 3n);
    const wt = Number(tag[0] & 7n);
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
    const fn = Number(tag[0] >> 3n);
    const wt = Number(tag[0] & 7n);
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

/**
 * Shallow-scans an Antigravity gen_metadata protobuf blob in O(fields) time,
 * skipping large prompt/config payloads without allocating them.
 */
export function parseGenMetadataBlob(bytes: Uint8Array, idx = 0): ParsedGenMetadataRow | null {
  if (!bytes || bytes.length === 0) return null;

  let chatModelSlice: Uint8Array | null = null;
  let i = 0;
  while (i < bytes.length) {
    const tag = decodeVarint(bytes, i);
    if (!tag) return null;
    i = tag[1];
    const fn = Number(tag[0] >> 3n);
    const wt = Number(tag[0] & 7n);
    if (fn === 1 && wt === 2) {
      const len = decodeVarint(bytes, i);
      if (!len) return null;
      const n = toSafeNonNegInt(len[0]);
      const end = len[1] + n;
      if (end > bytes.length) return null;
      chatModelSlice = bytes.subarray(len[1], end);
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

  let j = 0;
  while (j < chatModelSlice.length) {
    const tag = decodeVarint(chatModelSlice, j);
    if (!tag) return null;
    j = tag[1];
    const fn = Number(tag[0] >> 3n);
    const wt = Number(tag[0] & 7n);

    if (fn === 3 && wt === 0) {
      const val = decodeVarint(chatModelSlice, j);
      if (!val) return null;
      modelNum = toSafeNonNegInt(val[0]);
      j = val[1];
    } else if (wt === 2 && (fn === 4 || fn === 11 || fn === 12 || fn === 19 || fn === 21)) {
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
      else if (fn === 19 && n <= 200) modelId = decodeUtf8(slice).trim();
      else if (fn === 21 && n <= 200) modelLabel = decodeUtf8(slice).trim();
    } else {
      const next = skipWireValue(chatModelSlice, wt, j);
      if (next === null) return null;
      j = next;
    }
  }

  if (!usage) return null;

  const resolvedOut =
    usage.outputTokens > 0
      ? usage.outputTokens
      : usage.responseOutputTokens + usage.thinkingOutputTokens;
  const resolvedResp =
    usage.responseOutputTokens > 0
      ? usage.responseOutputTokens
      : Math.max(0, resolvedOut - usage.thinkingOutputTokens);
  const providerPrefix = usage.apiProvider ? String(usage.apiProvider) : '';
  const dedupKey = usage.responseId
    ? `r:${providerPrefix}:${usage.responseId}`
    : usage.messageId
      ? `m:${providerPrefix}:${usage.messageId}`
      : null;

  return {
    idx,
    modelNum: modelNum || usage.modelNum,
    modelId,
    modelLabel,
    inputTokens: usage.inputTokens,
    outputTokens: resolvedOut,
    responseOutputTokens: resolvedResp,
    thinkingOutputTokens: usage.thinkingOutputTokens,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
    ttftSec,
    streamSec,
    dedupKey,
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
    const fn = Number(tag[0] >> 3n);
    const wt = Number(tag[0] & 7n);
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
    const fn = Number(tag[0] >> 3n);
    const wt = Number(tag[0] & 7n);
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
          const ifn = Number(itag[0] >> 3n);
          const iwt = Number(itag[0] & 7n);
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
    const fn = Number(tag[0] >> 3n);
    const wt = Number(tag[0] & 7n);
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
 * Maps a model identifier or display label to per-1M-token USD reference rates.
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
    if (key.includes('neon') || key.includes('carbon')) {
      return { inputPerM: 2.0, outputPerM: 12.0, cacheReadPerM: 0.2, cacheWritePerM: 0.5, estimated: true };
    }
    if (key.includes('pro')) {
      return { inputPerM: 2.0, outputPerM: 12.0, cacheReadPerM: 0.2, cacheWritePerM: 0.5, estimated: false };
    }
    return { inputPerM: 1.25, outputPerM: 10.0, cacheReadPerM: 0.125, cacheWritePerM: 0.3, estimated: true };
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
): { costUsd: number; estimated: boolean } | null {
  const pricing = resolveModelPricing(row.modelId, row.modelLabel);
  if (!pricing) return null;
  const costUsd =
    (row.inputTokens * pricing.inputPerM +
      row.outputTokens * pricing.outputPerM +
      row.cacheReadTokens * pricing.cacheReadPerM +
      row.cacheWriteTokens * pricing.cacheWritePerM) /
    1_000_000;
  return { costUsd, estimated: pricing.estimated };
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
    sumTtftSec: 0,
    ttftSamples: 0,
    costUsd: 0,
    costSamples: 0,
    costEstimated: false,
    modelId: '',
    modelLabel: '',
    maxGenIdx: -1,
  };
}

export function cloneTelemetryAccumulator(src: TelemetryAccumulator): TelemetryAccumulator {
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
    sumTtftSec: src.sumTtftSec,
    ttftSamples: src.ttftSamples,
    costUsd: src.costUsd,
    costSamples: src.costSamples,
    costEstimated: src.costEstimated,
    modelId: src.modelId,
    modelLabel: src.modelLabel,
    maxGenIdx: src.maxGenIdx,
  };
}

export function ingestGenMetadataRow(acc: TelemetryAccumulator, row: ParsedGenMetadataRow): boolean {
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

  if (
    row.outputTokens > 0 &&
    row.streamSec !== null &&
    row.streamSec >= MIN_RATE_STREAM_SEC
  ) {
    const tps = row.outputTokens / row.streamSec;
    if (Number.isFinite(tps) && tps > 0 && tps <= MAX_SANE_TPS) {
      acc.sumRateOutput += row.outputTokens;
      acc.sumRateStreamSec += row.streamSec;
    }
  }

  if (row.ttftSec !== null && row.ttftSec >= 0 && row.ttftSec <= MAX_SANE_TTFT_SEC) {
    acc.sumTtftSec += row.ttftSec;
    acc.ttftSamples += 1;
  }

  const cost = estimateRowCostUsd(row);
  if (cost) {
    acc.costUsd += cost.costUsd;
    acc.costSamples += 1;
    if (cost.estimated) acc.costEstimated = true;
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

  return {
    cascadeId: meta.cascadeId,
    source: meta.source,
    requestCount: acc.requestCount,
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
    avgTtftSec,
    estimatedCostUsd: acc.costSamples > 0 ? acc.costUsd : null,
    costEstimated: acc.costEstimated,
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

/**
 * Fallback builder from in-memory AgentStateProvider trajectorySlice.stepsInSlice
 * (used when daemon RPC is unavailable, e.g. --once mode, or before SQLite flushes).
 */
export function buildTelemetryFromMemorySteps(
  cascadeId: string,
  rawSteps: unknown,
  modelLabelFallback = ''
): ConversationTelemetrySnapshot | null {
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) return null;
  const acc = createTelemetryAccumulator();
  let startedAtMs: number | null = null;
  let lastUserInputMs: number | null = null;

  for (let i = 0; i < rawSteps.length; i += 1) {
    const step = rawSteps[i];
    if (!isRecord(step)) continue;
    const metadata = isRecord(step.metadata) ? step.metadata : null;
    if (!metadata) continue;

    const createSec = parseStepTimestampSec(metadata.createdAt);
    if (createSec !== null && startedAtMs === null) {
      startedAtMs = Math.round(createSec * 1000);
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

    ingestGenMetadataRow(acc, {
      idx: i,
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
    });
  }

  if (acc.requestCount === 0) return null;
  return finalizeTelemetrySnapshot(acc, {
    cascadeId,
    source: 'memory',
    startedAtMs,
    lastUserInputMs,
    lastUserMessage: '',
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
    return `${m >= 100 ? m.toFixed(2).replace(/\.?0+$/, '') : m.toFixed(2).replace(/\.?0+$/, '')}M`;
  }
  if (n >= 1_000) {
    const k = n / 1_000;
    return `${k >= 100 ? k.toFixed(1).replace(/\.0$/, '') : k.toFixed(1).replace(/\.0$/, '')}K`;
  }
  return String(n);
}

/**
 * Formats USD cost estimate concisely (e.g. $72.3, $4.85, $0.12, <$0.01, --).
 */
export function formatCostUsd(usd: number | null): string {
  if (usd === null || !Number.isFinite(usd) || usd < 0) return '--';
  if (usd === 0) return '$0';
  if (usd < 0.01) return '<$0.01';
  if (usd < 10) return `$${usd.toFixed(2)}`;
  if (usd < 1000) return `$${usd.toFixed(1)}`;
  return `$${Math.round(usd).toLocaleString('en-US')}`;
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
