import type { UiLocale } from './i18n.ts';
import { parseProtobufTimestampMs } from './sidebar.ts';

export interface TurnMetricsItem {
  startStepIdx: number;
  endStepIdx: number;
  requestCount: number;
  inputTokens: number;
  outputTokens: number;
  responseOutputTokens: number;
  thinkingOutputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  cacheHitRate: number | null;
  cacheDrop: boolean;
  cacheDropInputTokens: number;
  avgTps: number | null;
  peakTps: number | null;
  avgTtftSec: number | null;
  modelTimeSec: number;
  toolTimeSec: number;
  estimatedCostUsd: number | null;
  costEstimated: boolean;
  longContext: boolean;
  errorCount: number;
  modelLabel: string;
  models?: string[];
  /** 'compaction' when the turn only executed context compaction (no normal assistant replies). */
  turnKind?: 'compaction';
  /** Number of completed context compaction checkpoints in this turn (standalone or mid-turn). */
  compactionCount?: number;
  /** Prompt context tokens fed into compaction before compression. */
  compactionBeforeTokens?: number | null;
  /** Measured post-compaction prompt context tokens from the first subsequent model call. */
  compactionAfterTokens?: number | null;
  /** Internal weighting metadata omitted or optional over wire; used when merging coalesced turns. */
  rateOutputTokens?: number;
  rateStreamSec?: number;
  ttftSumSec?: number;
  ttftSamples?: number;
}

export interface ConversationTurnsSnapshot {
  cascadeId: string;
  source: 'sqlite' | 'memory';
  turns: TurnMetricsItem[];
  updatedAtMs: number;
}

export interface TurnMetricsReadResult {
  ok: boolean;
  snapshot: ConversationTurnsSnapshot | null;
  error?: string;
}

export interface TurnStepBounds {
  userStepIdx: number | null;
  minStepIdx: number | null;
  maxStepIdx: number | null;
}

export interface TurnMetricsStrings {
  cardTitle: string;
  triggerAriaLabel: string;
  inlineCachePrefix: string;
  requestsBadge: (count: number) => string;
  longContextBadge: string;
  cacheDropBadge: string;
  errorBadge: (count: number) => string;
  kpiTotalTokens: string;
  kpiOutputSub: (out: string) => string;
  kpiCacheHit: string;
  kpiCacheReadSub: (read: string) => string;
  kpiSpeed: string;
  kpiTtftSub: (ttft: string) => string;
  kpiCost: string;
  costAvgSub: (avg: string) => string;
  costSingleSub: string;
  costLongCtxSub: string;
  costUnknownSub: string;
  legendCacheRead: (read: string, write?: string) => string;
  legendInput: (val: string) => string;
  legendResponse: (val: string) => string;
  legendThinking: (val: string) => string;
  footerTotalDur: string;
  footerModelTool: (modelDur: string, toolDur: string | null) => string;
  footerPeakTps: (peak: string) => string;
  cacheDropWarning: (recomputedInput: string) => string;
  errorWarning: (count: number) => string;
  modelsUsedPrefix: string;
  tpsUnitShort: string;
  tpsUnit: string;
  compactionTitle: string;
  compactionTriggerAriaLabel: string;
  compactionInlineLabel: string;
  compactionBeforeInline: (val: string) => string;
  compactionSummaryBadge: string;
  compactionFreedBadge: (pct: number) => string;
  midTurnCompactedBadge: (count: number) => string;
  kpiCompactionBefore: string;
  kpiCompactionAfter: string;
  kpiCompactionDuration: string;
  compactionSummaryOutSub: (out: string) => string;
  compactionFreedSub: (saved: string) => string;
  compactionPendingVal: string;
  compactionTotalSub: (total: string) => string;
  compactionCacheHitSub: (pct: string) => string;
  compactionCostSub: string;
  compactionFootFreed: (saved: string, pct: number) => string;
  compactionFootPending: string;
  compactionFootTotal: (total: string) => string;
  midTurnCompactionNote: (
    count: number,
    before: string | null,
    after: string | null,
    savedPct: number | null
  ) => string;
}

const ZH_STRINGS: TurnMetricsStrings = {
  cardTitle: '本轮消耗',
  triggerAriaLabel: '查看本轮对话消耗详情',
  inlineCachePrefix: '缓存',
  requestsBadge: (count) => `${count} 次请求`,
  longContextBadge: '长上下文',
  cacheDropBadge: '缓存骤降',
  errorBadge: (count) => `${count} 次错误`,
  kpiTotalTokens: '总 Token',
  kpiOutputSub: (out) => `输出 ${out}`,
  kpiCacheHit: '缓存命中',
  kpiCacheReadSub: (read) => `读取 ${read}`,
  kpiSpeed: '生成速度',
  kpiTtftSub: (ttft) => `首字延迟 ${ttft}`,
  kpiCost: '估算费用',
  costAvgSub: (avg) => `平均 ${avg}/次`,
  costSingleSub: '单次请求估算',
  costLongCtxSub: '含长上下文计费',
  costUnknownSub: '暂无定价数据',
  legendCacheRead: (read, write) =>
    write ? `缓存读取 ${read} / 缓存写入 ${write}` : `缓存读取 ${read}`,
  legendInput: (val) => `输入 ${val}`,
  legendResponse: (val) => `正文 ${val}`,
  legendThinking: (val) => `思考 ${val}`,
  footerTotalDur: '总耗时',
  footerModelTool: (modelDur, toolDur) =>
    toolDur ? `模型 ${modelDur}，工具 ${toolDur}` : `模型 ${modelDur}`,
  footerPeakTps: (peak) => `峰值 ${peak} tok/s`,
  cacheDropWarning: (recomputedInput) =>
    `本轮缓存命中率明显下滑，新增输入重算 ${recomputedInput}`,
  errorWarning: (count) => `本轮包含 ${count} 次请求报错或重试`,
  modelsUsedPrefix: '涉及模型：',
  tpsUnitShort: 't/s',
  tpsUnit: 'tok/s',
  compactionTitle: '上下文压缩',
  compactionTriggerAriaLabel: '查看本次上下文压缩详情',
  compactionInlineLabel: '上下文压缩',
  compactionBeforeInline: (val) => `压缩前 ${val}`,
  compactionSummaryBadge: '上下文摘要',
  compactionFreedBadge: (pct) => `释放 ${pct}%`,
  midTurnCompactedBadge: (count) => (count > 1 ? `含 ${count} 次压缩` : '含上下文压缩'),
  kpiCompactionBefore: '压缩前',
  kpiCompactionAfter: '压缩后',
  kpiCompactionDuration: '压缩耗时',
  compactionSummaryOutSub: (out) => `摘要输出 ${out}`,
  compactionFreedSub: (saved) => `释放 ${saved}`,
  compactionPendingVal: '下轮统计',
  compactionTotalSub: (total) => `总消耗 ${total}`,
  compactionCacheHitSub: (pct) => `缓存 ${pct}`,
  compactionCostSub: '本次压缩估算',
  compactionFootFreed: (saved, pct) => `已释放 ${saved} 上下文（${pct}%），后续基于摘要继续`,
  compactionFootPending: '发送下一条消息后，更新压缩后的实际上下文大小',
  compactionFootTotal: (total) => `总消耗 ${total}`,
  midTurnCompactionNote: (count, before, after, savedPct) => {
    if (before && after && savedPct !== null && savedPct > 0) {
      return `本轮触发上下文压缩：${before} → ${after}（释放 ${savedPct}%）`;
    }
    if (before && after) {
      return `本轮触发上下文压缩：${before} → ${after}`;
    }
    return `本轮触发 ${count} 次上下文压缩`;
  },
};

const EN_STRINGS: TurnMetricsStrings = {
  cardTitle: 'Turn Usage',
  triggerAriaLabel: 'View turn usage details',
  inlineCachePrefix: 'Cache',
  requestsBadge: (count) => `${count} ${count === 1 ? 'req' : 'reqs'}`,
  longContextBadge: 'Long context',
  cacheDropBadge: 'Cache drop',
  errorBadge: (count) => `${count} ${count === 1 ? 'error' : 'errors'}`,
  kpiTotalTokens: 'Total Tokens',
  kpiOutputSub: (out) => `Out ${out}`,
  kpiCacheHit: 'Cache Hit',
  kpiCacheReadSub: (read) => `Read ${read}`,
  kpiSpeed: 'Speed',
  kpiTtftSub: (ttft) => `TTFT ${ttft}`,
  kpiCost: 'Est. Cost',
  costAvgSub: (avg) => `Avg ${avg}/req`,
  costSingleSub: 'Single request est.',
  costLongCtxSub: 'Includes long-ctx tier',
  costUnknownSub: 'No pricing data',
  legendCacheRead: (read, write) =>
    write ? `Cache read ${read} / write ${write}` : `Cache read ${read}`,
  legendInput: (val) => `Input ${val}`,
  legendResponse: (val) => `Response ${val}`,
  legendThinking: (val) => `Thinking ${val}`,
  footerTotalDur: 'Total time',
  footerModelTool: (modelDur, toolDur) =>
    toolDur ? `Model ${modelDur}, Tool ${toolDur}` : `Model ${modelDur}`,
  footerPeakTps: (peak) => `Peak ${peak} tok/s`,
  cacheDropWarning: (recomputedInput) =>
    `Cache hit rate dropped in this turn (${recomputedInput} recomputed input)`,
  errorWarning: (count) =>
    `${count} request ${count === 1 ? 'error/retry' : 'errors/retries'} occurred in this turn`,
  modelsUsedPrefix: 'Models: ',
  tpsUnitShort: 't/s',
  tpsUnit: 'tok/s',
  compactionTitle: 'Context Compaction',
  compactionTriggerAriaLabel: 'View context compaction details',
  compactionInlineLabel: 'Context compacted',
  compactionBeforeInline: (val) => `${val} before`,
  compactionSummaryBadge: 'Summary',
  compactionFreedBadge: (pct) => `Freed ${pct}%`,
  midTurnCompactedBadge: (count) => (count > 1 ? `Compacted ${count}x` : 'Compacted'),
  kpiCompactionBefore: 'Before',
  kpiCompactionAfter: 'After',
  kpiCompactionDuration: 'Duration',
  compactionSummaryOutSub: (out) => `Summary ${out}`,
  compactionFreedSub: (saved) => `Freed ${saved}`,
  compactionPendingVal: 'Next turn',
  compactionTotalSub: (total) => `Total ${total}`,
  compactionCacheHitSub: (pct) => `Cache ${pct}`,
  compactionCostSub: 'Compaction est.',
  compactionFootFreed: (saved, pct) => `Freed ${saved} context (${pct}%); continuing from summary`,
  compactionFootPending: 'Post-compaction size updates after the next message',
  compactionFootTotal: (total) => `Total ${total}`,
  midTurnCompactionNote: (count, before, after, savedPct) => {
    if (before && after && savedPct !== null && savedPct > 0) {
      return `Compacted mid-turn: ${before} → ${after} (freed ${savedPct}%)`;
    }
    if (before && after) {
      return `Compacted mid-turn: ${before} → ${after}`;
    }
    return `Compacted ${count} ${count === 1 ? 'time' : 'times'} mid-turn`;
  },
};

export function getTurnMetricsStrings(locale: UiLocale): TurnMetricsStrings {
  return locale === 'en' ? EN_STRINGS : ZH_STRINGS;
}

export function formatTurnTokens(tokens: number): string {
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

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function formatTurnDuration(sec: number | null | undefined, isZh: boolean): string {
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

export function formatTurnCachePct(rate: number | null | undefined): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return '--';
  const pct = Math.max(0, Math.min(100, rate * 100));
  if (pct >= 99.95) return '100%';
  return `${pct.toFixed(1)}%`;
}

export function formatTurnTps(tps: number | null | undefined): string {
  if (tps === null || tps === undefined || !Number.isFinite(tps) || tps <= 0) return '--';
  if (tps >= 100) return String(Math.round(tps));
  return tps.toFixed(1).replace(/\.0$/, '');
}

export interface TokenBreakdownPcts {
  cachePct: number;
  inputPct: number;
  responsePct: number;
  thinkingPct: number;
}

export function computeTokenBreakdownPcts(item: TurnMetricsItem): TokenBreakdownPcts {
  const cache = Math.max(0, item.cacheReadTokens + item.cacheWriteTokens);
  const input = Math.max(0, item.inputTokens);
  const resp = Math.max(0, item.responseOutputTokens);
  const think = Math.max(0, item.thinkingOutputTokens);
  const total = cache + input + resp + think;
  if (total <= 0) {
    return { cachePct: 0, inputPct: 0, responsePct: 0, thinkingPct: 0 };
  }
  return {
    cachePct: (cache / total) * 100,
    inputPct: (input / total) * 100,
    responsePct: (resp / total) * 100,
    thinkingPct: (think / total) * 100,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseNonNegInt(value: unknown): number | null {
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

/**
 * Extracts step index bounds from an Antigravity turn's React `props.steps` array.
 */
export function extractTurnStepBounds(rawSteps: unknown): TurnStepBounds {
  const empty: TurnStepBounds = { userStepIdx: null, minStepIdx: null, maxStepIdx: null };
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) return empty;

  let userStepIdx: number | null = null;
  let minStepIdx: number | null = null;
  let maxStepIdx: number | null = null;

  for (let i = 0; i < rawSteps.length; i += 1) {
    const step = rawSteps[i];
    if (!isRecord(step)) continue;
    const meta = isRecord(step.metadata) ? step.metadata : null;
    if (!meta) continue;
    const srcInfo = isRecord(meta.sourceTrajectoryStepInfo) ? meta.sourceTrajectoryStepInfo : null;
    const idx =
      (srcInfo ? parseNonNegInt(srcInfo.stepIndex) : null) ??
      parseNonNegInt(meta.stepIndex);
    if (idx === null) continue;

    if (minStepIdx === null || idx < minStepIdx) minStepIdx = idx;
    if (maxStepIdx === null || idx > maxStepIdx) maxStepIdx = idx;

    const stepCase = isRecord(step.step) && typeof step.step.case === 'string' ? step.step.case : '';
    if (stepCase === 'userInput' && userStepIdx === null) {
      userStepIdx = idx;
    }
  }

  return { userStepIdx, minStepIdx, maxStepIdx };
}

/**
 * Merges multiple overlapping backend turn metrics (e.g. when queued follow-up user inputs
 * were coalesced into a single rendered turn container in the UI).
 */
export function mergeTurnMetricsItems(items: readonly TurnMetricsItem[]): TurnMetricsItem {
  if (items.length === 1) return items[0]!;
  let startStepIdx = items[0]!.startStepIdx;
  let endStepIdx = items[0]!.endStepIdx;
  let requestCount = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let responseOutputTokens = 0;
  let thinkingOutputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let cacheDrop = false;
  let cacheDropInputTokens = 0;
  let sumRateOut = 0;
  let sumRateSec = 0;
  let peakTps: number | null = null;
  let sumTtft = 0;
  let ttftSamples = 0;
  let modelTimeSec = 0;
  let toolTimeSec = 0;
  let costUsdSum = 0;
  let costSamples = 0;
  let costEstimated = false;
  let longContext = false;
  let errorCount = 0;
  let modelLabel = '';
  const modelSet = new Set<string>();
  let allCompaction = true;
  let compactionCount = 0;
  let compactionBeforeTokens: number | null = null;
  let compactionAfterTokens: number | null = null;

  for (let i = 0; i < items.length; i += 1) {
    const it = items[i]!;
    if (it.turnKind !== 'compaction') allCompaction = false;
    if (it.compactionCount && it.compactionCount > 0) {
      compactionCount += it.compactionCount;
    } else if (it.turnKind === 'compaction') {
      compactionCount += 1;
    }
    if (
      compactionBeforeTokens === null &&
      typeof it.compactionBeforeTokens === 'number' &&
      it.compactionBeforeTokens > 0
    ) {
      compactionBeforeTokens = it.compactionBeforeTokens;
    }
    if (typeof it.compactionAfterTokens === 'number' && it.compactionAfterTokens > 0) {
      compactionAfterTokens = it.compactionAfterTokens;
    }
    if (it.startStepIdx < startStepIdx) startStepIdx = it.startStepIdx;
    if (it.endStepIdx > endStepIdx) endStepIdx = it.endStepIdx;
    requestCount += it.requestCount;
    inputTokens += it.inputTokens;
    outputTokens += it.outputTokens;
    responseOutputTokens += it.responseOutputTokens;
    thinkingOutputTokens += it.thinkingOutputTokens;
    cacheReadTokens += it.cacheReadTokens;
    cacheWriteTokens += it.cacheWriteTokens;
    if (it.cacheDrop) {
      cacheDrop = true;
      if (it.cacheDropInputTokens > cacheDropInputTokens) {
        cacheDropInputTokens = it.cacheDropInputTokens;
      }
    }
    if (it.rateStreamSec && it.rateStreamSec > 0 && it.rateOutputTokens && it.rateOutputTokens > 0) {
      sumRateOut += it.rateOutputTokens;
      sumRateSec += it.rateStreamSec;
    } else if (it.avgTps !== null && it.avgTps > 0 && it.outputTokens > 0) {
      sumRateOut += it.outputTokens;
      sumRateSec += it.outputTokens / it.avgTps;
    }
    if (it.peakTps !== null && (peakTps === null || it.peakTps > peakTps)) {
      peakTps = it.peakTps;
    }
    if (it.ttftSamples && it.ttftSamples > 0 && it.ttftSumSec !== undefined) {
      sumTtft += it.ttftSumSec;
      ttftSamples += it.ttftSamples;
    } else if (it.avgTtftSec !== null && it.requestCount > 0) {
      sumTtft += it.avgTtftSec * it.requestCount;
      ttftSamples += it.requestCount;
    }
    modelTimeSec += it.modelTimeSec;
    toolTimeSec += it.toolTimeSec;
    if (it.estimatedCostUsd !== null) {
      costUsdSum += it.estimatedCostUsd;
      costSamples += 1;
      if (it.costEstimated) costEstimated = true;
    }
    if (it.longContext) longContext = true;
    errorCount += it.errorCount;
    if (it.modelLabel) modelLabel = it.modelLabel;
    if (it.models && it.models.length > 0) {
      for (const m of it.models) {
        if (m) modelSet.add(m);
      }
    } else if (it.modelLabel) {
      modelSet.add(it.modelLabel);
    }
  }

  const promptTokens = inputTokens + cacheReadTokens + cacheWriteTokens;
  const cacheHitRate = promptTokens > 0 ? cacheReadTokens / promptTokens : null;
  const avgTps = sumRateSec > 0 ? Math.round((sumRateOut / sumRateSec) * 10) / 10 : null;
  const avgTtftSec = ttftSamples > 0 ? Math.round((sumTtft / ttftSamples) * 100) / 100 : null;
  const models = modelSet.size > 1 ? Array.from(modelSet) : undefined;

  return {
    startStepIdx,
    endStepIdx,
    requestCount,
    inputTokens,
    outputTokens,
    responseOutputTokens,
    thinkingOutputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
    cacheHitRate,
    cacheDrop,
    cacheDropInputTokens,
    avgTps,
    peakTps,
    avgTtftSec,
    modelTimeSec: Math.round(modelTimeSec * 10) / 10,
    toolTimeSec: Math.round(toolTimeSec * 10) / 10,
    estimatedCostUsd: costSamples > 0 ? Math.round(costUsdSum * 10_000) / 10_000 : null,
    costEstimated,
    longContext,
    errorCount,
    modelLabel,
    ...(models ? { models } : {}),
    ...(allCompaction ? { turnKind: 'compaction' as const } : {}),
    ...(compactionCount > 0
      ? {
          compactionCount,
          compactionBeforeTokens,
          compactionAfterTokens,
        }
      : {}),
  };
}

/**
 * Matches a rendered turn's step bounds against sorted disjoint backend turns in O(log N).
 */
export function matchTurnMetrics(
  turns: readonly TurnMetricsItem[],
  bounds: TurnStepBounds
): TurnMetricsItem | null {
  if (turns.length === 0) return null;
  const { userStepIdx, minStepIdx, maxStepIdx } = bounds;

  if (minStepIdx !== null && maxStepIdx !== null) {
    // Binary search for first turn with endStepIdx >= minStepIdx.
    let lo = 0;
    let hi = turns.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (turns[mid]!.endStepIdx < minStepIdx) lo = mid + 1;
      else hi = mid;
    }

    const matched: TurnMetricsItem[] = [];
    for (let i = lo; i < turns.length; i += 1) {
      const t = turns[i]!;
      if (t.startStepIdx > maxStepIdx) break;
      if (t.endStepIdx >= minStepIdx && t.startStepIdx <= maxStepIdx) {
        matched.push(t);
      }
    }
    if (matched.length === 1) return matched[0]!;
    if (matched.length > 1) return mergeTurnMetricsItems(matched);
  }

  if (userStepIdx !== null) {
    let lo = 0;
    let hi = turns.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (turns[mid]!.endStepIdx < userStepIdx) lo = mid + 1;
      else hi = mid;
    }
    const cand = turns[lo];
    if (cand && cand.startStepIdx <= userStepIdx && userStepIdx <= cand.endStepIdx) {
      return cand;
    }
  }

  return null;
}

const MIN_RATE_STREAM_SEC = 1;
const MAX_SANE_TPS = 1_000;
const MAX_SANE_TTFT_SEC = 600;
const MAX_SANE_STREAM_SEC = 3_600;
const MAX_TOOL_INTERVAL_MS = 30 * 60 * 1_000;
const NON_TOOL_CASES = new Set([
  'userInput',
  'plannerResponse',
  'systemMessage',
  'ephemeralMessage',
  'errorMessage',
  'checkpoint',
]);

function parseStepTsSec(value: unknown): number | null {
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isFinite(ms) && ms >= 0 ? ms / 1000 : null;
  }
  const ms = parseProtobufTimestampMs(value);
  return ms !== null ? ms / 1000 : null;
}

/**
 * Lightweight in-memory fallback builder from a single rendered turn's `props.steps`
 * (provides immediate token/cache/speed/duration before SQLite flushes or in offline mode).
 */
export function buildTurnMetricsFromMemorySteps(
  rawSteps: unknown,
  modelLabelFallback = ''
): TurnMetricsItem | null {
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) return null;
  const bounds = extractTurnStepBounds(rawSteps);
  const seenKeys = new Set<string>();
  let requestCount = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let responseOutputTokens = 0;
  let thinkingOutputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let sumRateOut = 0;
  let sumRateSec = 0;
  let peakTps: number | null = null;
  let sumTtft = 0;
  let ttftSamples = 0;
  let modelTimeSec = 0;
  let errorCount = 0;
  let modelLabel = modelLabelFallback;
  const modelSet = new Set<string>();
  const toolIntervals: Array<[number, number]> = [];

  // Track compaction checkpoints separately so they never pollute normal chat metrics,
  // and so standalone `/compact` turns render dedicated compaction info immediately.
  const cpSeenKeys = new Set<string>();
  let cpCount = 0;
  let cpInputTokens = 0;
  let cpOutputTokens = 0;
  let cpResponseTokens = 0;
  let cpThinkingTokens = 0;
  let cpCacheReadTokens = 0;
  let cpCacheWriteTokens = 0;
  let cpDurSec = 0;
  let cpBeforeTokens: number | null = null;
  let cpModelLabel = modelLabelFallback;

  for (let i = 0; i < rawSteps.length; i += 1) {
    const step = rawSteps[i];
    if (!isRecord(step)) continue;
    const stepInner = isRecord(step.step) ? step.step : null;
    const stepCase = stepInner && typeof stepInner.case === 'string' ? stepInner.case : '';
    const meta = isRecord(step.metadata) ? step.metadata : null;
    if (!meta) continue;

    const createSec = parseStepTsSec(meta.createdAt);
    if (stepCase === 'checkpoint') {
      if (isRecord(stepInner?.value) && stepInner.value.intentOnly === true) continue;
      const compSec = parseStepTsSec(meta.completedAt);
      const durSec =
        createSec !== null &&
        compSec !== null &&
        compSec > createSec &&
        (compSec - createSec) * 1000 <= MAX_TOOL_INTERVAL_MS
          ? compSec - createSec
          : 0;
      const usage = isRecord(meta.modelUsage) ? meta.modelUsage : null;
      let countedUsage = false;
      if (usage) {
        const provider =
          usage.apiProvider !== undefined && usage.apiProvider !== null ? String(usage.apiProvider) : '';
        const responseId = typeof usage.responseId === 'string' ? usage.responseId.trim() : '';
        const messageId = typeof usage.messageId === 'string' ? usage.messageId.trim() : '';
        const dedupKey = responseId
          ? `r:${provider}:${responseId}`
          : messageId
            ? `m:${provider}:${messageId}`
            : '';
        if (!dedupKey || !cpSeenKeys.has(dedupKey)) {
          if (dedupKey) cpSeenKeys.add(dedupKey);
          const inTok = parseNonNegInt(usage.inputTokens) ?? 0;
          const rawOut = parseNonNegInt(usage.outputTokens);
          const respOut = parseNonNegInt(usage.responseOutputTokens) ?? 0;
          const thinkOut = parseNonNegInt(usage.thinkingOutputTokens) ?? 0;
          const outTok = rawOut ?? respOut + thinkOut;
          const crTok = parseNonNegInt(usage.cacheReadTokens) ?? 0;
          const cwTok = parseNonNegInt(usage.cacheWriteTokens) ?? 0;
          if (inTok + outTok + crTok + cwTok > 0) {
            countedUsage = true;
            cpInputTokens += inTok;
            cpOutputTokens += outTok;
            cpResponseTokens += respOut > 0 ? respOut : Math.max(0, outTok - thinkOut);
            cpThinkingTokens += thinkOut;
            cpCacheReadTokens += crTok;
            cpCacheWriteTokens += cwTok;
            const promptTok = inTok + crTok + cwTok;
            if (cpBeforeTokens === null && promptTok > 0) {
              cpBeforeTokens = promptTok;
            }
          }
        }
      }
      if (countedUsage || durSec > 0) {
        cpCount += 1;
        cpDurSec += durSec;
        const lbl = typeof meta.modelLabel === 'string' && meta.modelLabel.trim() ? meta.modelLabel.trim() : '';
        if (lbl) cpModelLabel = lbl;
      }
      continue;
    }

    if (stepCase === 'errorMessage') {
      errorCount += 1;
    } else if (stepCase && !NON_TOOL_CASES.has(stepCase)) {
      const startSec =
        parseStepTsSec(meta.startedAt) ?? parseStepTsSec(meta.finishedGeneratingAt) ?? createSec;
      const compSec = parseStepTsSec(meta.completedAt);
      if (startSec !== null && compSec !== null) {
        const spanMs = (compSec - startSec) * 1000;
        if (spanMs > 0 && spanMs <= MAX_TOOL_INTERVAL_MS) {
          toolIntervals.push([startSec * 1000, compSec * 1000]);
        }
      }
    }

    const usage = isRecord(meta.modelUsage) ? meta.modelUsage : null;
    if (!usage) continue;

    const provider =
      usage.apiProvider !== undefined && usage.apiProvider !== null ? String(usage.apiProvider) : '';
    const responseId = typeof usage.responseId === 'string' ? usage.responseId.trim() : '';
    const messageId = typeof usage.messageId === 'string' ? usage.messageId.trim() : '';
    const dedupKey = responseId
      ? `r:${provider}:${responseId}`
      : messageId
        ? `m:${provider}:${messageId}`
        : '';
    if (dedupKey) {
      if (seenKeys.has(dedupKey)) continue;
      seenKeys.add(dedupKey);
    }

    const inTok = parseNonNegInt(usage.inputTokens) ?? 0;
    const rawOut = parseNonNegInt(usage.outputTokens);
    const respOut = parseNonNegInt(usage.responseOutputTokens) ?? 0;
    const thinkOut = parseNonNegInt(usage.thinkingOutputTokens) ?? 0;
    const outTok = rawOut ?? respOut + thinkOut;
    const crTok = parseNonNegInt(usage.cacheReadTokens) ?? 0;
    const cwTok = parseNonNegInt(usage.cacheWriteTokens) ?? 0;
    if (inTok + outTok + crTok + cwTok <= 0) continue;

    requestCount += 1;
    inputTokens += inTok;
    outputTokens += outTok;
    responseOutputTokens += respOut > 0 ? respOut : Math.max(0, outTok - thinkOut);
    thinkingOutputTokens += thinkOut;
    cacheReadTokens += crTok;
    cacheWriteTokens += cwTok;

    const viewSec = parseStepTsSec(meta.viewableAt);
    const finishSec = parseStepTsSec(meta.finishedGeneratingAt);
    const streamSec =
      viewSec !== null && finishSec !== null && finishSec > viewSec && finishSec - viewSec <= MAX_SANE_STREAM_SEC
        ? finishSec - viewSec
        : null;
    const ttftSec =
      createSec !== null && viewSec !== null && viewSec >= createSec && viewSec - createSec <= MAX_SANE_TTFT_SEC
        ? viewSec - createSec
        : null;

    if (ttftSec !== null) {
      sumTtft += ttftSec;
      ttftSamples += 1;
      modelTimeSec += ttftSec;
    }
    if (streamSec !== null) {
      modelTimeSec += streamSec;
      if (streamSec >= MIN_RATE_STREAM_SEC && outTok > 0) {
        const tps = outTok / streamSec;
        if (tps <= MAX_SANE_TPS) {
          sumRateOut += outTok;
          sumRateSec += streamSec;
          if (peakTps === null || tps > peakTps) peakTps = Math.round(tps * 10) / 10;
        }
      }
    }

    const lbl = typeof meta.modelLabel === 'string' && meta.modelLabel.trim() ? meta.modelLabel.trim() : '';
    if (lbl) {
      modelLabel = lbl;
      modelSet.add(lbl);
    }
  }

  if (requestCount === 0 && cpCount > 0) {
    const cpPromptTokens = cpInputTokens + cpCacheReadTokens + cpCacheWriteTokens;
    return {
      startStepIdx: bounds.userStepIdx ?? bounds.minStepIdx ?? 0,
      endStepIdx: bounds.maxStepIdx ?? bounds.userStepIdx ?? 0,
      requestCount: cpCount,
      inputTokens: cpInputTokens,
      outputTokens: cpOutputTokens,
      responseOutputTokens: cpResponseTokens,
      thinkingOutputTokens: cpThinkingTokens,
      cacheReadTokens: cpCacheReadTokens,
      cacheWriteTokens: cpCacheWriteTokens,
      totalTokens: cpPromptTokens + cpOutputTokens,
      cacheHitRate: cpPromptTokens > 0 ? cpCacheReadTokens / cpPromptTokens : null,
      cacheDrop: false,
      cacheDropInputTokens: 0,
      avgTps: null,
      peakTps: null,
      avgTtftSec: null,
      modelTimeSec: Math.round(cpDurSec * 10) / 10,
      toolTimeSec: 0,
      estimatedCostUsd: null,
      costEstimated: false,
      longContext: false,
      errorCount,
      modelLabel: cpModelLabel,
      turnKind: 'compaction',
      compactionCount: cpCount,
      compactionBeforeTokens: cpBeforeTokens,
      compactionAfterTokens: null,
    };
  }

  if (requestCount === 0) return null;

  let toolTimeSec = 0;
  if (toolIntervals.length > 0) {
    toolIntervals.sort((a, b) => a[0] - b[0]);
    let curStart = toolIntervals[0]![0];
    let curEnd = toolIntervals[0]![1];
    for (let i = 1; i < toolIntervals.length; i += 1) {
      const [s, e] = toolIntervals[i]!;
      if (s <= curEnd) {
        if (e > curEnd) curEnd = e;
      } else {
        toolTimeSec += (curEnd - curStart) / 1000;
        curStart = s;
        curEnd = e;
      }
    }
    toolTimeSec += (curEnd - curStart) / 1000;
  }

  const promptTokens = inputTokens + cacheReadTokens + cacheWriteTokens;
  const models = modelSet.size > 1 ? Array.from(modelSet) : undefined;
  return {
    startStepIdx: bounds.userStepIdx ?? bounds.minStepIdx ?? 0,
    endStepIdx: bounds.maxStepIdx ?? bounds.userStepIdx ?? 0,
    requestCount,
    inputTokens,
    outputTokens,
    responseOutputTokens,
    thinkingOutputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens: inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens,
    cacheHitRate: promptTokens > 0 ? cacheReadTokens / promptTokens : null,
    cacheDrop: false,
    cacheDropInputTokens: 0,
    avgTps: sumRateSec > 0 ? Math.round((sumRateOut / sumRateSec) * 10) / 10 : null,
    peakTps,
    avgTtftSec: ttftSamples > 0 ? Math.round((sumTtft / ttftSamples) * 100) / 100 : null,
    modelTimeSec: Math.round(modelTimeSec * 10) / 10,
    toolTimeSec: Math.round(toolTimeSec * 10) / 10,
    estimatedCostUsd: null,
    costEstimated: false,
    longContext: false,
    errorCount,
    modelLabel,
    ...(models ? { models } : {}),
    ...(cpCount > 0
      ? {
          compactionCount: cpCount,
          compactionBeforeTokens: cpBeforeTokens,
          compactionAfterTokens: null,
        }
      : {}),
  };
}
