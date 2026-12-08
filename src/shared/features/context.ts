import type { UiLocale } from './i18n.ts';

export type ContextLevel = 'ok' | 'warn' | 'low';
export type ContextCategoryKey = 'chat' | 'tools' | 'skills' | 'system';

export interface ContextTokenItem {
  name: string;
  label: string;
  tokens: number;
}

export interface ContextCategoryBucket {
  key: ContextCategoryKey;
  label: string;
  tokens: number;
  items: ContextTokenItem[];
}

export type SessionPerfScope = 'session' | 'recent';

export interface SessionPerfSnapshot {
  avgTps: number | null;
  latestTps: number | null;
  avgTtftSec: number | null;
  rateSamples: number;
  cacheHitRate: number | null;
  cacheReadTokens: number;
  totalInputTokens: number;
  uncachedInputTokens: number;
  cacheWriteTokens: number;
  cacheRequests: number;
  cacheWarn: boolean;
  scope?: SessionPerfScope;
}

export interface TelemetryPerfSource {
  source: 'sqlite' | 'memory';
  requestCount: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  cacheHitRate: number | null;
  cacheWarn: boolean;
  avgTps: number | null;
  latestTps?: number | null;
  avgTtftSec: number | null;
  speedHistory?: ReadonlyArray<{ seq: number }>;
}

export interface LatestInputCacheBreakdown {
  cacheReadTokens: number;
  freshInputTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  cacheHitPct: number;
}

export interface ContextSnapshot {
  usedTokens: number;
  maxTokens: number;
  remainingTokens: number;
  pct: number;
  pctExact?: number;
  level: ContextLevel;
  compacted: boolean;
  compactionCount?: number;
  compactedSinceLastCall?: boolean;
  categories: ContextCategoryBucket[];
  latestInputCache?: LatestInputCacheBreakdown | null;
  perf?: SessionPerfSnapshot | null;
}

const MIN_RATE_STREAM_SEC = 1;
const MAX_SANE_TPS = 1_000;
const CACHE_WARN_MIN_INPUT_TOKENS = 20_000;
const CACHE_WARN_THRESHOLD = 0.5;
const INACTIVE_STEP_STATUS_NUMS = new Set<number>([1, 2, 4, 5, 6, 7, 8, 9, 11, 12]);
const INACTIVE_STEP_STATUS_RE = /PENDING|RUNNING|GENERATING|WAITING|QUEUED|INVALID|CLEARED|CANCEL|ERROR|INTERRUPT/i;

interface RawCategoryMeta {
  key: ContextCategoryKey;
  labelEn: string;
  labelZh: string;
}

const CATEGORY_ORDER: readonly RawCategoryMeta[] = [
  { key: 'chat', labelEn: 'Chat', labelZh: '对话' },
  { key: 'tools', labelEn: 'Tools/MCP', labelZh: '工具/MCP' },
  { key: 'skills', labelEn: 'Skills/Agents', labelZh: '技能/代理' },
  { key: 'system', labelEn: 'System/Rules', labelZh: '系统/规则' },
];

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
 * Classifies context window usage percentage: >=85% low (critical), >=70% warn, else ok.
 */
export function classifyContextLevel(pct: number): ContextLevel {
  if (pct >= 85) return 'low';
  if (pct >= 70) return 'warn';
  return 'ok';
}

/**
 * Formats a token count concisely for UI readouts (e.g. 566, 12K, 189K, 512K, 1.05M).
 */
export function formatTokenCount(tokens: number): string {
  const n = Math.max(0, Math.round(Number(tokens) || 0));
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return `${m >= 10 ? m.toFixed(1) : m.toFixed(2).replace(/\.?0+$/, '')}M`;
  }
  if (n >= 100_000) {
    return `${Math.round(n / 1_000)}K`;
  }
  if (n >= 1_000) {
    const k = n / 1_000;
    return `${k % 1 === 0 ? k.toFixed(0) : k.toFixed(1)}K`;
  }
  return String(n);
}

/**
 * Formats a context percentage with 1 to 2 decimal places (shows the 2nd decimal when non-zero),
 * keeping exact 0% and 100% as integers and preventing (0, 100) values from rounding to fake 0% / 100%.
 */
export function formatContextPct(pctExact: number): string {
  if (!Number.isFinite(pctExact) || pctExact <= 0) return '0%';
  if (pctExact >= 100) return '100%';
  const rounded = Math.round(pctExact * 100) / 100;
  if (rounded >= 100) return '99.99%';
  if (rounded <= 0) return '0.01%';
  const fixed2 = rounded.toFixed(2);
  return `${fixed2.endsWith('0') ? fixed2.slice(0, -1) : fixed2}%`;
}

/**
 * Formats a cache hit percentage (0..100) to 2 decimal places, keeping exact 0% and 100%
 * as integers and never rounding strictly sub-100% or non-zero values to a fake 100% / 0%.
 */
export function formatCacheHitPct(pct: number): string {
  if (!Number.isFinite(pct) || pct <= 0) return '0%';
  if (pct >= 100) return '100%';
  const rounded = Math.round(pct * 100) / 100;
  if (rounded >= 100) return '99.99%';
  if (rounded <= 0) return '0.01%';
  return `${rounded.toFixed(2)}%`;
}

/**
 * Formats output throughput concisely (integer at >=10 tok/s, 1 decimal below 10).
 */
export function formatTps(tps: number): string {
  if (!Number.isFinite(tps) || tps <= 0) return '0';
  return tps >= 10 ? String(Math.round(tps)) : tps.toFixed(1);
}

/**
 * Formats latency/duration in seconds concisely (1 decimal below 10s, integer at >=10s).
 */
export function formatDurationSec(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0s';
  return sec >= 10 ? `${Math.round(sec)}s` : `${sec.toFixed(1)}s`;
}

function parseTimestampSec(value: unknown): number | null {
  if (typeof value === 'string') {
    const ms = Date.parse(value);
    return Number.isFinite(ms) && ms >= 0 ? ms / 1000 : null;
  }
  if (!isRecord(value)) return null;
  if (value.seconds === undefined && value.nanos === undefined) return null;
  const whole = value.seconds === undefined ? 0 : parseNonNegInt(value.seconds);
  const nanos = value.nanos === undefined ? 0 : parseNonNegInt(value.nanos);
  if (whole === null || nanos === null || nanos >= 1_000_000_000) return null;
  const sec = whole + nanos / 1_000_000_000;
  return Number.isFinite(sec) ? sec : null;
}

function isInactiveStepStatus(status: unknown): boolean {
  if (status === undefined || status === null) return false;
  if (typeof status === 'number' || typeof status === 'bigint') {
    return INACTIVE_STEP_STATUS_NUMS.has(Number(status));
  }
  return INACTIVE_STEP_STATUS_RE.test(String(status));
}

function extractStepModelKey(
  metadata: Record<string, unknown>,
  usage: Record<string, unknown>
): string | null {
  const raw = usage.model ?? metadata.generatorModel;
  if (typeof raw === 'number' || typeof raw === 'bigint') {
    const n = Number(raw);
    return Number.isSafeInteger(n) && n > 0 ? String(n) : null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed && trimmed !== '0' ? trimmed : null;
  }
  return null;
}

function extractUsageDedupKey(usage: Record<string, unknown>): string | null {
  const provider = usage.apiProvider !== undefined && usage.apiProvider !== null
    ? String(usage.apiProvider)
    : '';
  if (typeof usage.responseId === 'string' && usage.responseId.trim()) {
    return `r:${provider}:${usage.responseId.trim()}`;
  }
  if (typeof usage.messageId === 'string' && usage.messageId.trim()) {
    return `m:${provider}:${usage.messageId.trim()}`;
  }
  return null;
}

function hasConflictingRetryUsage(
  metadata: Record<string, unknown>,
  usage: Record<string, unknown>
): boolean {
  if (!Array.isArray(metadata.retryInfos) || metadata.retryInfos.length <= 1) return false;
  const attempts = metadata.retryInfos.filter(
    (info): info is { usage: Record<string, unknown> } =>
      isRecord(info) && isRecord(info.usage)
  );
  if (attempts.length <= 1) return false;
  const targetOut = parseNonNegInt(usage.outputTokens);
  return attempts.some((info) => parseNonNegInt(info.usage.outputTokens) !== targetOut);
}

/**
 * Computes recent-window throughput (tok/s) and cache hit rate from in-memory trajectory steps.
 * Scopes statistics to the latest executed model in the slice to avoid mixing different models.
 */
export function parseSessionPerfSnapshot(rawSteps: unknown): SessionPerfSnapshot | null {
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) return null;

  interface EligibleStep {
    metadata: Record<string, unknown>;
    usage: Record<string, unknown>;
    modelKey: string | null;
  }

  const eligible: EligibleStep[] = [];
  for (const rawStep of rawSteps) {
    if (!isRecord(rawStep)) continue;
    if (isInactiveStepStatus(rawStep.status)) continue;
    const metadata = isRecord(rawStep.metadata) ? rawStep.metadata : null;
    const usage = metadata && isRecord(metadata.modelUsage) ? metadata.modelUsage : null;
    if (!metadata || !usage) continue;
    eligible.push({
      metadata,
      usage,
      modelKey: extractStepModelKey(metadata, usage),
    });
  }
  if (eligible.length === 0) return null;

  let activeModelKey: string | null = null;
  for (let i = eligible.length - 1; i >= 0; i--) {
    if (eligible[i].modelKey !== null) {
      activeModelKey = eligible[i].modelKey;
      break;
    }
  }

  const seenIds = new Set<string>();
  let sumOutput = 0;
  let sumStreamSec = 0;
  let rateSamples = 0;
  let latestTps: number | null = null;
  let sumTtftSec = 0;
  let ttftSamples = 0;

  let uncachedInputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let totalInputTokens = 0;
  let cacheRequests = 0;

  for (const entry of eligible) {
    if (activeModelKey !== null && entry.modelKey !== activeModelKey) continue;

    const dedupKey = extractUsageDedupKey(entry.usage);
    if (dedupKey) {
      if (seenIds.has(dedupKey)) continue;
      seenIds.add(dedupKey);
    }

    const input = parseNonNegInt(entry.usage.inputTokens);
    const read =
      entry.usage.cacheReadTokens === undefined
        ? 0
        : parseNonNegInt(entry.usage.cacheReadTokens);
    const write =
      entry.usage.cacheWriteTokens === undefined
        ? 0
        : parseNonNegInt(entry.usage.cacheWriteTokens);
    if (input !== null && read !== null && write !== null) {
      const reqTotal = input + read + write;
      if (Number.isSafeInteger(reqTotal) && reqTotal >= 0) {
        uncachedInputTokens += input;
        cacheReadTokens += read;
        cacheWriteTokens += write;
        totalInputTokens += reqTotal;
        cacheRequests++;
      }
    }

    if (hasConflictingRetryUsage(entry.metadata, entry.usage)) continue;

    const rawOut = parseNonNegInt(entry.usage.outputTokens);
    const respOut = parseNonNegInt(entry.usage.responseOutputTokens);
    const thinkOut = parseNonNegInt(entry.usage.thinkingOutputTokens);
    const outputTokens =
      rawOut ?? (respOut !== null || thinkOut !== null ? (respOut ?? 0) + (thinkOut ?? 0) : null);

    const viewSec = parseTimestampSec(entry.metadata.viewableAt);
    const finishSec = parseTimestampSec(entry.metadata.finishedGeneratingAt);
    const createSec = parseTimestampSec(entry.metadata.createdAt);
    const streamSec =
      viewSec !== null && finishSec !== null && finishSec > viewSec ? finishSec - viewSec : null;

    if (outputTokens !== null && outputTokens > 0 && streamSec !== null && streamSec >= MIN_RATE_STREAM_SEC) {
      const tps = outputTokens / streamSec;
      if (Number.isFinite(tps) && tps > 0 && tps <= MAX_SANE_TPS) {
        sumOutput += outputTokens;
        sumStreamSec += streamSec;
        rateSamples++;
        latestTps = tps;
        if (createSec !== null && viewSec !== null && viewSec >= createSec) {
          sumTtftSec += viewSec - createSec;
          ttftSamples++;
        }
      }
    }
  }

  const avgTps = sumStreamSec > 0 ? sumOutput / sumStreamSec : null;
  const avgTtftSec = ttftSamples > 0 ? sumTtftSec / ttftSamples : null;
  const cacheHitRate = totalInputTokens > 0 ? cacheReadTokens / totalInputTokens : null;

  if (avgTps === null && cacheHitRate === null) return null;

  const cacheWarn =
    totalInputTokens >= CACHE_WARN_MIN_INPUT_TOKENS &&
    cacheHitRate !== null &&
    cacheHitRate < CACHE_WARN_THRESHOLD;

  return {
    avgTps,
    latestTps,
    avgTtftSec,
    rateSamples,
    cacheHitRate,
    cacheReadTokens,
    totalInputTokens,
    uncachedInputTokens,
    cacheWriteTokens,
    cacheRequests,
    cacheWarn,
    scope: 'recent',
  };
}

/**
 * Unifies toolbar perf/cache readout with full-conversation telemetry when available,
 * falling back cleanly to the in-memory trajectory slice when SQLite data is not yet ready.
 */
export function resolveSessionPerfWithTelemetry(
  memoryPerf: SessionPerfSnapshot | null,
  telemetry: TelemetryPerfSource | null | undefined
): SessionPerfSnapshot | null {
  if (!telemetry || telemetry.requestCount <= 0) {
    return memoryPerf;
  }

  const inputTokens = Math.max(0, telemetry.inputTokens);
  const cacheReadTokens = Math.max(0, telemetry.cacheReadTokens);
  const cacheWriteTokens = Math.max(0, telemetry.cacheWriteTokens);
  const totalInputTokens = inputTokens + cacheReadTokens + cacheWriteTokens;
  const cacheHitRate =
    telemetry.cacheHitRate !== null
      ? telemetry.cacheHitRate
      : totalInputTokens > 0
        ? cacheReadTokens / totalInputTokens
        : null;

  const avgTps = telemetry.avgTps ?? memoryPerf?.avgTps ?? null;
  const latestTps = telemetry.latestTps ?? memoryPerf?.latestTps ?? null;
  const avgTtftSec = telemetry.avgTtftSec ?? memoryPerf?.avgTtftSec ?? null;
  const history = telemetry.speedHistory;
  const lastSeq = history && history.length > 0 ? history[history.length - 1].seq : 0;
  const rateSamples =
    lastSeq > 0 ? lastSeq : telemetry.avgTps !== null ? 0 : (memoryPerf?.rateSamples ?? 0);

  if (avgTps === null && latestTps === null && cacheHitRate === null) {
    return memoryPerf;
  }

  return {
    avgTps,
    latestTps,
    avgTtftSec,
    rateSamples,
    cacheHitRate,
    cacheReadTokens,
    totalInputTokens,
    uncachedInputTokens: inputTokens,
    cacheWriteTokens,
    cacheRequests: telemetry.requestCount,
    cacheWarn: telemetry.cacheWarn,
    scope: telemetry.source === 'sqlite' ? 'session' : 'recent',
  };
}

function mapRawTokenGroup(
  name: string,
  type: unknown,
  locale: UiLocale
): { cat: ContextCategoryKey; label: string } {
  const lower = String(name || '').trim().toLowerCase();
  const typeNum = typeof type === 'number' ? type : -1;
  const isZh = locale === 'zh';

  if (lower.includes('chat') || lower.includes('message') || typeNum === 7) {
    return { cat: 'chat', label: isZh ? '对话消息' : 'Chat Messages' };
  }
  if (lower.includes('mcp') || typeNum === 4) {
    return { cat: 'tools', label: isZh ? 'MCP 工具' : 'MCP Tools' };
  }
  if (lower.includes('tool') || typeNum === 2) {
    return { cat: 'tools', label: isZh ? '内置工具' : 'Built-in Tools' };
  }
  if (lower.includes('skill') || typeNum === 5) {
    return { cat: 'skills', label: 'Skills' };
  }
  if (lower.includes('subagent') || typeNum === 6) {
    return { cat: 'skills', label: isZh ? '子代理' : 'Subagents' };
  }
  if (lower.includes('workflow') || typeNum === 8) {
    return { cat: 'skills', label: isZh ? '工作流' : 'Workflows' };
  }
  if (lower.includes('flow') || typeNum === 10) {
    return { cat: 'skills', label: isZh ? '自动化流' : 'Flows' };
  }
  if (lower.includes('plugin') || typeNum === 9) {
    return { cat: 'skills', label: isZh ? '插件描述' : 'Plugins' };
  }
  if (lower.includes('rule') || typeNum === 3) {
    return { cat: 'system', label: isZh ? '用户规则' : 'User Rules' };
  }
  if (lower.includes('system') || typeNum === 1) {
    return { cat: 'system', label: isZh ? '系统提示' : 'System Prompt' };
  }
  return { cat: 'system', label: name.trim() || (isZh ? '其他' : 'Other') };
}

/**
 * Computes real non-thinking context tokens from a modelUsage record.
 */
export function computeModelUsageContextTokens(rawUsage: unknown): number | null {
  if (!isRecord(rawUsage)) return null;
  const input = parseNonNegInt(rawUsage.inputTokens);
  const read = parseNonNegInt(rawUsage.cacheReadTokens);
  const write = parseNonNegInt(rawUsage.cacheWriteTokens);
  if (input === null && read === null && write === null) return null;

  const output = parseNonNegInt(rawUsage.outputTokens);
  const visible = parseNonNegInt(rawUsage.responseOutputTokens);
  const thinking = parseNonNegInt(rawUsage.thinkingOutputTokens);
  const nonThinkingOutput =
    visible ?? (output !== null && thinking !== null ? Math.max(0, output - thinking) : output);

  return (input ?? 0) + (read ?? 0) + (write ?? 0) + (nonThinkingOutput ?? 0);
}

/**
 * Aggregates raw host tokenGroups into 4 calm visual categories while preserving exact item breakdowns.
 */
export function aggregateTokenGroups(
  rawGroups: unknown,
  locale: UiLocale = 'en'
): ContextCategoryBucket[] {
  if (!Array.isArray(rawGroups) || rawGroups.length === 0) return [];
  const isZh = locale === 'zh';
  const map = new Map<ContextCategoryKey, ContextCategoryBucket>();
  for (const meta of CATEGORY_ORDER) {
    map.set(meta.key, {
      key: meta.key,
      label: isZh ? meta.labelZh : meta.labelEn,
      tokens: 0,
      items: [],
    });
  }

  for (const item of rawGroups) {
    if (!isRecord(item)) continue;
    const tokens = parseNonNegInt(item.numTokens);
    if (tokens === null || tokens <= 0) continue;
    const rawName = typeof item.name === 'string' ? item.name : '';
    const mapped = mapRawTokenGroup(rawName, item.type, locale);
    const bucket = map.get(mapped.cat);
    if (!bucket) continue;
    bucket.tokens += tokens;
    bucket.items.push({ name: rawName || mapped.label, label: mapped.label, tokens });
  }

  const out: ContextCategoryBucket[] = [];
  for (const meta of CATEGORY_ORDER) {
    const bucket = map.get(meta.key);
    if (bucket && bucket.tokens > 0) {
      bucket.items.sort((a, b) => b.tokens - a.tokens);
      out.push(bucket);
    }
  }
  return out;
}

/**
 * Extracts single-step cache reuse vs newly added input tokens from the latest modelUsage record.
 */
export function parseLatestInputCache(rawUsage: unknown): LatestInputCacheBreakdown | null {
  if (!isRecord(rawUsage)) return null;
  const input = parseNonNegInt(rawUsage.inputTokens);
  const read =
    rawUsage.cacheReadTokens === undefined ? 0 : parseNonNegInt(rawUsage.cacheReadTokens);
  const write =
    rawUsage.cacheWriteTokens === undefined ? 0 : parseNonNegInt(rawUsage.cacheWriteTokens);
  if (input === null || read === null || write === null) return null;
  const totalTokens = input + read + write;
  if (totalTokens <= 0) return null;
  const freshInputTokens = input + write;
  const rawPct = (read / totalTokens) * 100;
  const cacheHitPct =
    read >= totalTokens
      ? 100
      : read <= 0
        ? 0
        : Math.min(99.99, Math.max(0.01, Math.round(rawPct * 100) / 100));
  return {
    cacheReadTokens: read,
    freshInputTokens,
    cacheWriteTokens: write,
    totalTokens,
    cacheHitPct,
  };
}

const CHECKPOINT_STEP_TYPE_NUM = 23;
const DONE_STEP_STATUS_NUM = 3;
const DONE_STEP_STATUS_RE = /^(?:CORTEX_STEP_STATUS_)?DONE$/i;

function extractSourceStepIndex(metadata: Record<string, unknown>): number | null {
  const srcInfo = isRecord(metadata.sourceTrajectoryStepInfo)
    ? metadata.sourceTrajectoryStepInfo
    : null;
  if (srcInfo) {
    const idx = parseNonNegInt(srcInfo.stepIndex);
    if (idx !== null) return idx;
  }
  return parseNonNegInt(metadata.stepIndex);
}

/**
 * Mirrors host `Eyd`: detects whether a completed non-intentOnly CHECKPOINT step occurred at or
 * after `contextWindowUsage.lastStepIndex`, meaning usage numbers have not refreshed yet.
 */
export function detectCompactedSinceLastCall(
  rawSteps: unknown,
  rawLastStepIndex: unknown
): boolean {
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) return false;
  const lastStepIndex = parseNonNegInt(rawLastStepIndex);
  if (lastStepIndex === null) return false;

  for (let i = rawSteps.length - 1; i >= 0; i -= 1) {
    const step = rawSteps[i];
    if (!isRecord(step)) continue;
    const metadata = isRecord(step.metadata) ? step.metadata : null;
    const stepIndex = metadata ? extractSourceStepIndex(metadata) : null;
    if (stepIndex === null) continue;
    if (stepIndex < lastStepIndex) break;

    const rawType = step.type;
    const innerStep = isRecord(step.step) ? step.step : null;
    const isCheckpoint =
      rawType === CHECKPOINT_STEP_TYPE_NUM ||
      (typeof rawType === 'string' && rawType.toUpperCase().includes('CHECKPOINT')) ||
      innerStep?.case === 'checkpoint';
    if (!isCheckpoint) continue;

    const rawStatus = step.status;
    const isDone =
      rawStatus === DONE_STEP_STATUS_NUM ||
      (typeof rawStatus === 'string' && DONE_STEP_STATUS_RE.test(rawStatus));
    if (!isDone) continue;

    if (
      innerStep?.case === 'checkpoint' &&
      isRecord(innerStep.value) &&
      innerStep.value.intentOnly === true
    ) {
      continue;
    }
    return true;
  }

  return false;
}

/**
 * Parses host AgentState.contextWindowUsage (optionally calibrated with latest modelUsage) into ContextSnapshot.
 */
export function parseContextSnapshot(
  rawContextWindowUsage: unknown,
  latestModelUsage?: unknown,
  perf: SessionPerfSnapshot | null = null,
  rawCompactionCount?: unknown,
  locale: UiLocale = 'en',
  compactedSinceLastCall = false
): ContextSnapshot | null {
  if (!isRecord(rawContextWindowUsage)) return null;
  const estUsed = parseNonNegInt(rawContextWindowUsage.estimatedTokensUsed);
  const maxTokens = parseNonNegInt(rawContextWindowUsage.maxContextTokens);
  if (estUsed === null || maxTokens === null || maxTokens <= 0) return null;

  const compacted = rawContextWindowUsage.estimatedAfterCompaction === true;
  const pendingCompaction = Boolean(compactedSinceLastCall);
  const parsedCompactionCount = parseNonNegInt(rawCompactionCount) ?? 0;
  const compactionCount = Math.max(compacted || pendingCompaction ? 1 : 0, parsedCompactionCount);
  const skipCalibration = compacted || pendingCompaction;
  const calibrated = !skipCalibration ? computeModelUsageContextTokens(latestModelUsage) : null;
  const cappedCalibrated = calibrated !== null ? Math.min(calibrated, maxTokens) : null;
  const usedTokens =
    cappedCalibrated !== null ? Math.max(estUsed, cappedCalibrated) : estUsed;

  const remainingTokens = Math.max(0, maxTokens - usedTokens);
  const ratioPct = Math.min(100, (usedTokens / maxTokens) * 100);
  const pct = Math.min(100, Math.round(ratioPct));
  const pctExact =
    usedTokens <= 0
      ? 0
      : usedTokens >= maxTokens
        ? 100
        : Math.min(99.99, Math.max(0.01, Math.round(ratioPct * 100) / 100));
  const level = classifyContextLevel(pct);
  const categories = aggregateTokenGroups(rawContextWindowUsage.tokenGroups, locale);
  const latestInputCache = !skipCalibration ? parseLatestInputCache(latestModelUsage) : null;

  return {
    usedTokens,
    maxTokens,
    remainingTokens,
    pct,
    pctExact,
    level,
    compacted,
    compactionCount,
    ...(pendingCompaction ? { compactedSinceLastCall: true } : {}),
    categories,
    latestInputCache,
    perf,
  };
}
