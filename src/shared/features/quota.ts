import type { UiLocale } from './i18n.ts';

export type QuotaWindow = '5h' | 'weekly';
export type QuotaLevel = 'ok' | 'warn' | 'low' | 'disabled';
export type QuotaPaceStatus = 'idle' | 'ok' | 'tight' | 'exhaust';
export type QuotaPoolKind = 'gemini' | 'claude' | 'openai' | 'third_party' | 'other';

export interface QuotaUsageQueryWindow {
  key: string;
  pool: QuotaPoolKind;
  startMs: number;
  endMs: number;
  /** Optional server remaining fraction [0, 1] for account-switch detection & fresh calibration. */
  remainingFraction?: number;
  /** Optional server reset epoch ms identifying the active quota cycle. */
  resetMs?: number;
}

export interface QuotaUsageQueryOptions {
  /** True when the quota snapshot came from a fresh server fetch (force=true). */
  fresh?: boolean;
  /** Client epoch ms when the quota snapshot was fetched. */
  observedAtMs?: number;
  /** Optional opaque hashed account fingerprint (never raw PII/email). */
  accountKey?: string;
}

export interface QuotaUsageBucketStats {
  requestCount: number;
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  estimatedCostUsd: number;
  costSamples: number;
  costEstimated: boolean;
  longContextRequests: number;
  /** Full local window vs post-switch isolated incremental calibration. */
  calibrationMode?: 'full' | 'incremental';
  /** Observed server quota drop fraction across fresh-aligned calibration intervals. */
  calibratedUsedFraction?: number;
  /** Local USD cost strictly aligned to calibrated fresh-fetch intervals. */
  calibratedCostUsd?: number;
  /** Local tokens strictly aligned to calibrated fresh-fetch intervals. */
  calibratedTokens?: number;
  /** Count of costed requests strictly aligned to calibrated fresh-fetch intervals. */
  calibratedSamples?: number;
}

export interface QuotaUsageSnapshot {
  buckets: Record<string, QuotaUsageBucketStats>;
  scannedDbCount: number;
  updatedAtMs: number;
}

export interface QuotaBudgetEstimate {
  spentUsd: number;
  spentTokens: number;
  requestCount: number;
  usedPct: number;
  costEstimated: boolean;
  longContextRequests: number;
  canEstimateFull: boolean;
  /** True while calibrated drop is in the early converging band (0.2% .. 1.5%). */
  preliminary?: boolean;
  /** True when isolated from pre-switch / foreign-account history. */
  incremental?: boolean;
  /** Observed server drop percentage backing the calibration (rounded to 0.1%). */
  calibratedDropPct?: number;
  estimatedFullUsd: number | null;
  estimatedRemainingUsd: number | null;
  estimatedFullTokens: number | null;
}

export const QUOTA_BUDGET_MIN_USED_FRACTION = 0.002;
export const QUOTA_BUDGET_STABLE_USED_FRACTION = 0.015;
export const QUOTA_BUDGET_MIN_SAMPLES = 3;
const QUOTA_PACE_MIN_USED_FRACTION = 0.05;

export interface QuotaPacing {
  timeLeftPct: number;
  leftMs: number;
  elapsedMs: number;
  paceRatio: number;
  status: QuotaPaceStatus;
  projectedEndPct: number;
  exhaustInMs: number | null;
}

const QUOTA_WINDOW_SPAN_MS: Readonly<Record<QuotaWindow, number>> = {
  '5h': 5 * 60 * 60 * 1000,
  weekly: 7 * 24 * 60 * 60 * 1000,
};

const QUOTA_PACE_FLOOR_MS: Readonly<Record<QuotaWindow, number>> = {
  '5h': 20 * 60 * 1000,
  weekly: 12 * 60 * 60 * 1000,
};

const QUOTA_PACE_MIN_ELAPSED_MS = 3 * 60 * 1000;
const QUOTA_PACE_CLOCK_SKEW_TOLERANCE_MS = 2 * 60 * 1000;
const QUOTA_PACE_TIGHT_END_PCT = 10;
export const QUOTA_PACE_MIN_MARK_PCT = 2;
export const QUOTA_PACE_MAX_MARK_PCT = 98;

export interface QuotaBucket {
  window: QuotaWindow;
  remainingFraction: number;
  pct: number;
  resetMs: number | null;
  disabled?: boolean;
  disabledReason?: string;
}

export interface QuotaGroup {
  displayName: string;
  shortLabel: string;
  description: string;
  models: string[];
  fiveHour: QuotaBucket | null;
  weekly: QuotaBucket | null;
}

const GENERIC_POOL_WORDS = new Set([
  'gemini',
  'claude',
  'gpt',
  'openai',
  'anthropic',
  'google',
  'model',
  'models',
  'pool',
  'quota',
  'group',
  'and',
  'or',
  'other',
  'others',
  'all',
  'default',
  'general',
  'experimental',
  'third',
  'party',
  '3p',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Converts a protobuf-style { seconds, nanos } timestamp into epoch milliseconds.
 */
export function parseQuotaResetMs(resetTime: unknown): number | null {
  if (typeof resetTime === 'number' && Number.isFinite(resetTime) && resetTime > 0) {
    return resetTime;
  }
  if (!isRecord(resetTime)) return null;
  const rawSec = resetTime.seconds;
  if (rawSec === undefined || rawSec === null || rawSec === '') return null;
  const sec = Number(rawSec);
  if (!Number.isFinite(sec) || sec <= 0) return null;
  const nanos = Number(resetTime.nanos ?? 0);
  const ms = sec * 1000 + (Number.isFinite(nanos) ? Math.floor(nanos / 1e6) : 0);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

export function formatShortPoolLabel(displayName: string): string {
  const raw = String(displayName || '').trim();
  if (!raw) return 'Quota';
  if (/^gemini(?:\s+models?)?$/i.test(raw)) return 'Gemini';
  if (/claude/i.test(raw) && /gpt/i.test(raw)) return 'Claude';
  const cleaned = raw
    .replace(/\s+models?$/i, '')
    .replace(/\s*(?:and|&|\/)\s*/gi, ' / ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > 18 ? `${cleaned.slice(0, 17)}…` : cleaned || raw;
}

function extractGroupModelNames(description: string): string[] {
  const match = String(description || '').match(/models\s+within\s+this\s+group\s*:\s*([^\n]+)/i);
  if (!match?.[1]) return [];
  return match[1]
    .replace(/\.\s*$/, '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * Parses a single raw quota bucket from retrieveUserQuotaSummary.
 */
export function parseQuotaBucket(raw: unknown): QuotaBucket | null {
  if (!isRecord(raw)) return null;
  const rawWin = String(raw.window || '').trim().toLowerCase();
  const rawBucketId = String(raw.bucketId || '').trim().toLowerCase();
  let win: QuotaWindow | null = null;
  if (rawWin === '5h' || rawWin === 'weekly') {
    win = rawWin;
  } else if (/weekly/i.test(rawBucketId)) {
    win = 'weekly';
  } else if (/5h/i.test(rawBucketId)) {
    win = '5h';
  }
  if (!win) return null;

  const rem = isRecord(raw.remaining) ? raw.remaining : null;
  let rawFrac: unknown;
  if (rem && rem.case === 'remainingFraction') {
    rawFrac = rem.value;
  } else if (typeof raw.remainingFraction === 'number') {
    rawFrac = raw.remainingFraction;
  }
  if (rawFrac === undefined || rawFrac === null || rawFrac === '') return null;

  const frac = Number(rawFrac);
  if (!Number.isFinite(frac)) return null;
  const remainingFraction = Math.max(0, Math.min(1, frac));
  const pct = Math.round(remainingFraction * 100);

  const bucket: QuotaBucket = {
    window: win,
    remainingFraction,
    pct,
    resetMs: parseQuotaResetMs(raw.resetTime ?? raw.resetTimeMs),
  };

  if (raw.disabled === true) {
    bucket.disabled = true;
    const reason = String(raw.description || '').trim();
    if (reason) bucket.disabledReason = reason;
  }

  return bucket;
}

/**
 * Parses raw retrieveUserQuotaSummary output into structured QuotaGroup entries.
 */
export function parseQuotaSummary(rawResponse: unknown): QuotaGroup[] {
  if (!isRecord(rawResponse)) return [];
  const inner = isRecord(rawResponse.response) ? rawResponse.response : rawResponse;
  const rawGroups = Array.isArray(inner.groups) ? inner.groups : [];
  const groups: QuotaGroup[] = [];

  for (const rawGroup of rawGroups) {
    if (!isRecord(rawGroup)) continue;
    const rawBuckets = Array.isArray(rawGroup.buckets) ? rawGroup.buckets : [];
    let fiveHour: QuotaBucket | null = null;
    let weekly: QuotaBucket | null = null;

    for (const rawBucket of rawBuckets) {
      const parsed = parseQuotaBucket(rawBucket);
      if (!parsed) continue;
      if (parsed.window === '5h' && (!fiveHour || (fiveHour.disabled && !parsed.disabled))) {
        fiveHour = parsed;
      } else if (parsed.window === 'weekly' && (!weekly || (weekly.disabled && !parsed.disabled))) {
        weekly = parsed;
      }
    }

    if (!fiveHour && !weekly) continue;
    const displayName = String(rawGroup.displayName || '').trim();
    const description = String(rawGroup.description || '').trim();
    groups.push({
      displayName,
      shortLabel: formatShortPoolLabel(displayName),
      description,
      models: extractGroupModelNames(description),
      fiveHour,
      weekly,
    });
  }

  return groups;
}

/**
 * Strips UI prefixes and lock/disabled hints from a model selector label.
 */
export function cleanModelLabel(raw: string): string {
  let s = String(raw || '').trim();
  if (!s) return '';
  s = s
    .replace(/^(?:Select model|Model(?:\s+selector)?)(?:,\s*current)?:\s*/i, '')
    .replace(/^模型(?:选择器)?(?:[，,]\s*当前)?[：:]\s*/, '')
    .trim();
  s = s
    .replace(/\.\s+(?:Applies\s+to|Model\s+cannot|Cannot\s+be|Disabled|Locked)[\s\S]*$/i, '')
    .replace(/[。.]\s*(?:适用于|(?:Agent\s*|智能体)运行期间|会话中途无法)[\s\S]*$/i, '')
    .replace(/,\s*(?:Model\s+cannot\s+be\s+changed|Cannot\s+be\s+changed|Disabled|Locked)[\s\S]*$/i, '')
    .replace(
      /\s*[（(]\s*(?:Model\s+cannot\s+be\s+changed|Cannot\s+be\s+changed|(?:Agent\s*|智能体)运行期间无法切换模型|会话中途无法更改)[^）)]*[）)]\s*$/i,
      ''
    )
    .trim();
  if (/^(?:Select model|选择模型)$/i.test(s)) return '';
  return s;
}

const CANONICAL_EFFORT_SUFFIX_RE =
  /\s*\((?:Extra\s*High|XHigh|High|Medium|Low|Minimal|Standard)\)\s*$/i;

/**
 * Normalizes a model label/id to the canonical family name used across UsageStore and Session Stats.
 */
export function normalizeCanonicalModelName(modelLabel: string, modelId = ''): string {
  const cleaned = cleanModelLabel(modelLabel || modelId);
  if (!cleaned) return 'Unknown';
  const stripped = cleaned.replace(CANONICAL_EFFORT_SUFFIX_RE, '').trim();
  return stripped || cleaned;
}

function stripEffortSuffix(label: string): string {
  return String(label || '')
    .replace(
      /(?:\s*[（(]?\s*(?:extra[\s_-]*high|x[\s_-]*high|minimal|low|medium|high|max|thinking)\s*[）)]?\s*)+$/i,
      ''
    )
    .trim();
}

function toModelKey(label: string): string {
  return cleanModelLabel(label)
    .toLowerCase()
    .replace(/\(\s*extra[\s_-]*high\s*\)|\bextra[\s_-]*high\b/g, 'extrahigh')
    .replace(/\(\s*x[\s_-]*high\s*\)|\bx[\s_-]*high\b/g, 'extrahigh')
    .replace(/\(\s*extra\s*\)|\bextra\b/g, 'extrahigh')
    .replace(/[^a-z0-9]+/g, '');
}

function scoreModelMatch(
  modelKey: string,
  modelBaseKey: string,
  modelTokens: string[],
  candidateName: string
): number {
  const itemKey = toModelKey(candidateName);
  if (!modelKey || !itemKey) return 0;
  if (modelKey === itemKey || (modelBaseKey && modelBaseKey === itemKey)) {
    return 1000 + itemKey.length;
  }
  if (
    modelKey.startsWith(itemKey) ||
    itemKey.startsWith(modelKey) ||
    (modelBaseKey && (modelBaseKey.startsWith(itemKey) || itemKey.startsWith(modelBaseKey)))
  ) {
    return 700 + Math.min((modelBaseKey || modelKey).length, itemKey.length);
  }
  if (
    modelKey.includes(itemKey) ||
    itemKey.includes(modelKey) ||
    (modelBaseKey && (modelBaseKey.includes(itemKey) || itemKey.includes(modelBaseKey)))
  ) {
    return 400 + Math.min((modelBaseKey || modelKey).length, itemKey.length);
  }
  const itemTokens = String(candidateName || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2);
  if (modelTokens.length > 0 && itemTokens.length > 0) {
    let overlap = 0;
    for (const tok of modelTokens) {
      if (itemTokens.includes(tok)) overlap++;
    }
    if (overlap >= 2) return 150 * overlap;
  }
  return 0;
}

function extractDisplayNameCandidate(displayName: string): string {
  const cleaned = String(displayName || '')
    .trim()
    .replace(/\s+models?$/i, '')
    .trim();
  if (!cleaned) return '';
  const tokens = cleaned
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (tokens.length === 0 || !tokens.some((t) => !GENERIC_POOL_WORDS.has(t))) {
    return '';
  }
  return cleaned;
}

/**
 * Returns the index of the quota group matching the active model label, or 0/(-1) fallback.
 */
export function matchActiveQuotaGroupIndex(groups: QuotaGroup[], modelLabel: string): number {
  if (!Array.isArray(groups) || groups.length === 0) return -1;
  const rawLabel = cleanModelLabel(modelLabel);
  if (!rawLabel) return 0;

  const modelKey = toModelKey(rawLabel);
  const stripped = stripEffortSuffix(rawLabel);
  const modelBaseKey = toModelKey(stripped);
  const modelTokens = stripped
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2);

  let bestIdx = -1;
  let bestScore = 0;
  let bestFromModels = false;

  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    const models = g.models.length > 0 ? g.models : extractGroupModelNames(g.description);
    let modelBest = 0;
    for (const modelName of models) {
      const score = scoreModelMatch(modelKey, modelBaseKey, modelTokens, modelName);
      if (score > modelBest) modelBest = score;
    }

    const nameCandidate = extractDisplayNameCandidate(g.displayName);
    const nameScore = nameCandidate
      ? scoreModelMatch(modelKey, modelBaseKey, modelTokens, nameCandidate)
      : 0;

    const groupBest = Math.max(modelBest, nameScore);
    const groupFromModels = modelBest >= nameScore && modelBest > 0;
    if (
      groupBest > bestScore ||
      (groupBest > 0 && groupBest === bestScore && groupFromModels && !bestFromModels)
    ) {
      bestScore = groupBest;
      bestFromModels = groupFromModels;
      bestIdx = i;
    }
  }

  if (bestIdx >= 0) return bestIdx;

  const lower = rawLabel.toLowerCase();
  if (/gemini/i.test(lower)) {
    const idx = groups.findIndex((g) => /gemini/i.test(g.displayName));
    if (idx >= 0) return idx;
  }
  if (/claude|gpt|sonnet|opus|haiku|o1|o3|o4/i.test(lower)) {
    const idx = groups.findIndex((g) => /claude|gpt/i.test(g.displayName));
    if (idx >= 0) return idx;
  }

  return 0;
}

export function classifyQuotaLevel(pct: number, disabled?: boolean): QuotaLevel {
  if (disabled) return 'disabled';
  if (pct <= 15) return 'low';
  if (pct <= 40) return 'warn';
  return 'ok';
}

/**
 * Formats a quota remaining fraction (0..1) with 1 to 2 decimal places
 * (shows the 2nd decimal when non-zero), keeping exact 0% and 100% as integers
 * and preventing (0, 1) values from rounding to fake 0% / 100%.
 */
export function formatQuotaPct(remainingFraction: number): string {
  if (!Number.isFinite(remainingFraction) || remainingFraction <= 0) return '0%';
  if (remainingFraction >= 1) return '100%';
  const rounded = Math.round(remainingFraction * 10000) / 100;
  if (rounded >= 100) return '99.99%';
  if (rounded <= 0) return '0.01%';
  const fixed2 = rounded.toFixed(2);
  return `${fixed2.endsWith('0') ? fixed2.slice(0, -1) : fixed2}%`;
}

export function hasExpiredQuotaBucket(groups: QuotaGroup[], nowMs: number): boolean {
  for (const g of groups) {
    for (const bucket of [g.fiveHour, g.weekly]) {
      if (
        bucket &&
        !bucket.disabled &&
        bucket.resetMs !== null &&
        bucket.resetMs <= nowMs &&
        bucket.remainingFraction < 1
      ) {
        return true;
      }
    }
  }
  return false;
}

export function formatQuotaDuration(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return '0m';
  if (durationMs < 60_000) return '0m';
  const totalMinutes = Math.floor(durationMs / 60_000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const mins = totalMinutes % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  return `${mins}m`;
}

export function formatQuotaCountdown(
  resetMs: number | null,
  remainingFraction: number,
  nowMs: number
): string {
  if (resetMs === null || remainingFraction >= 1) return '—';
  const diffMs = resetMs - nowMs;
  if (!(diffMs >= 60_000)) return '0m';
  const alignedMins = Math.floor(resetMs / 60_000) - Math.floor(nowMs / 60_000);
  return formatQuotaDuration(Math.max(60_000, alignedMins * 60_000));
}

/**
 * Computes the remaining-time tick position and damped burn-rate forecast for a quota bucket.
 * Stateless O(1) math using only existing bucket fields; returns null when full, exhausted, disabled, expired, or resetting imminently.
 */
export function computeQuotaPacing(bucket: QuotaBucket, nowMs: number): QuotaPacing | null {
  if (
    bucket.disabled ||
    bucket.resetMs === null ||
    !Number.isFinite(bucket.resetMs) ||
    !Number.isFinite(nowMs)
  ) {
    return null;
  }
  const rem = bucket.remainingFraction;
  if (!Number.isFinite(rem) || rem >= 0.995 || rem <= 0) return null;

  const spanMs = QUOTA_WINDOW_SPAN_MS[bucket.window];
  const rawLeft = bucket.resetMs - nowMs;
  if (rawLeft <= 0 || rawLeft > spanMs + QUOTA_PACE_CLOCK_SKEW_TOLERANCE_MS) return null;

  const leftMs = Math.min(spanMs, rawLeft);
  const elapsedMs = Math.max(0, spanMs - leftMs);
  const timeLeftPct = (leftMs / spanMs) * 100;
  if (timeLeftPct < QUOTA_PACE_MIN_MARK_PCT) {
    return null;
  }

  const used = Math.max(0, 1 - rem);
  const floorMs = QUOTA_PACE_FLOOR_MS[bucket.window];
  if (
    elapsedMs < QUOTA_PACE_MIN_ELAPSED_MS ||
    (elapsedMs < floorMs && used < QUOTA_PACE_MIN_USED_FRACTION)
  ) {
    return {
      timeLeftPct,
      leftMs,
      elapsedMs,
      paceRatio: 0,
      status: 'idle',
      projectedEndPct: bucket.pct,
      exhaustInMs: null,
    };
  }

  const effectiveElapsedMs = Math.max(elapsedMs, floorMs);
  const burnRate = used / effectiveElapsedMs;
  const projectedAdditionalUse = burnRate * leftMs;
  const paceRatio = used + projectedAdditionalUse;
  const toZeroMs = burnRate > 0 ? rem / burnRate : Number.POSITIVE_INFINITY;
  const endRem = Math.max(0, Math.min(rem, rem - projectedAdditionalUse));
  const projectedEndPct = Math.round(endRem * 100);
  const willExhaust = Number.isFinite(toZeroMs) && toZeroMs < leftMs * 0.95;
  const isTight =
    !willExhaust && (projectedEndPct <= QUOTA_PACE_TIGHT_END_PCT || toZeroMs <= leftMs);
  const status: QuotaPaceStatus = willExhaust ? 'exhaust' : isTight ? 'tight' : 'ok';

  return {
    timeLeftPct,
    leftMs,
    elapsedMs,
    paceRatio: Math.round(paceRatio * 100) / 100,
    status,
    projectedEndPct,
    exhaustInMs: Number.isFinite(toZeroMs) ? Math.max(0, Math.round(toZeroMs)) : null,
  };
}

const WEEKDAY_LABELS_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;
const WEEKDAY_LABELS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * Formats a reset timestamp into a concise local clock string (HH:MM today, or localized weekday + HH:MM).
 */
export function formatQuotaResetClock(
  resetMs: number | null,
  remainingFraction: number,
  nowMs: number,
  locale: UiLocale = 'en'
): string {
  if (resetMs === null || remainingFraction >= 1) return '';
  const target = new Date(resetMs);
  const now = new Date(nowMs);
  if (Number.isNaN(target.getTime())) return '';
  const hhmm = `${pad2(target.getHours())}:${pad2(target.getMinutes())}`;
  const toDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayDiff = Math.round((toDay(target) - toDay(now)) / 86_400_000);
  if (dayDiff === 0) return hhmm;
  if (dayDiff === 1) return locale === 'zh' ? `明天 ${hhmm}` : `Tomorrow ${hhmm}`;
  if (dayDiff >= 7) return `${target.getMonth() + 1}/${target.getDate()} ${hhmm}`;
  const labels = locale === 'zh' ? WEEKDAY_LABELS_ZH : WEEKDAY_LABELS_EN;
  const weekday = labels[target.getDay()] ?? '';
  return weekday ? `${weekday} ${hhmm}` : hhmm;
}

/**
 * Classifies a quota group into a model-pool family so local SQLite generation rows
 * can be attributed accurately to each quota pool.
 */
export function classifyQuotaGroupPool(group: Pick<QuotaGroup, 'displayName' | 'models' | 'description'>): QuotaPoolKind {
  const haystack = `${group.displayName || ''} ${(group.models || []).join(' ')} ${group.description || ''}`.toLowerCase();
  const hasGemini = /\bgemini\b|neon|hydrogen|carbon/.test(haystack);
  const hasClaude = /\bclaude\b|opus|sonnet|haiku|anthropic/.test(haystack);
  const hasOpenAi = /\bgpt\b|openai|\bo[134]\b/.test(haystack);

  if (hasClaude && hasOpenAi) return 'third_party';
  if (hasClaude) return 'claude';
  if (hasOpenAi) return 'openai';
  if (hasGemini) return 'gemini';
  return 'other';
}

/**
 * Matches a generation row's modelId/modelLabel against a quota pool family.
 */
export function doesModelMatchQuotaPool(
  modelId: string,
  modelLabel: string,
  pool: QuotaPoolKind
): boolean {
  const key = `${modelId || ''} ${modelLabel || ''}`.toLowerCase();
  if (!key.trim()) return pool === 'other';
  const isGemini = /gemini|neon|hydrogen|carbon/.test(key);
  const isClaude = /claude|opus|sonnet|haiku|anthropic/.test(key);
  const isOpenAi = /gpt|openai|\bo[134]\b/.test(key);

  if (pool === 'gemini') return isGemini && !isClaude && !isOpenAi;
  if (pool === 'claude') return isClaude;
  if (pool === 'openai') return isOpenAi;
  if (pool === 'third_party') return isClaude || isOpenAi;
  return !isGemini && !isClaude && !isOpenAi;
}

/**
 * Builds a deterministic lookup key for a group's 5h or weekly bucket.
 */
export function buildQuotaBucketKey(
  group: Pick<QuotaGroup, 'displayName' | 'models' | 'description'>,
  window: QuotaWindow
): string {
  const pool = classifyQuotaGroupPool(group);
  const normName = String(group.displayName || pool)
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  return `${pool}:${normName}:${window}`;
}

/**
 * Derives exact [startMs, endMs] query windows for all active non-full quota buckets.
 */
export function buildQuotaUsageQueryWindows(
  groups: readonly QuotaGroup[],
  nowMs: number
): QuotaUsageQueryWindow[] {
  if (groups.length === 0 || !Number.isFinite(nowMs)) return [];
  const out: QuotaUsageQueryWindow[] = [];
  const seen = new Set<string>();

  for (const group of groups) {
    const pool = classifyQuotaGroupPool(group);
    const buckets: Array<QuotaBucket | null> = [group.fiveHour, group.weekly];
    for (const bucket of buckets) {
      if (!bucket || bucket.disabled || bucket.resetMs === null) continue;
      if (!Number.isFinite(bucket.resetMs) || bucket.remainingFraction >= 1) continue;
      const spanMs = QUOTA_WINDOW_SPAN_MS[bucket.window];
      const startMs = bucket.resetMs - spanMs;
      const endMs = Math.max(startMs, Math.min(nowMs, bucket.resetMs));
      if (endMs <= startMs) continue;
      const key = buildQuotaBucketKey(group, bucket.window);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({
        key,
        pool,
        startMs,
        endMs,
        remainingFraction: bucket.remainingFraction,
        resetMs: bucket.resetMs,
      });
    }
  }
  return out;
}

/**
 * Computes observed window consumption and inferred full/remaining capacity from a quota bucket
 * and its local SQLite usage (supports both clean full windows and post-switch incremental calibration).
 */
export function computeQuotaBudgetEstimate(
  bucket: QuotaBucket,
  usage: QuotaUsageBucketStats | null | undefined
): QuotaBudgetEstimate | null {
  if (bucket.disabled || !usage || !Number.isFinite(bucket.remainingFraction)) return null;
  const usedFraction = Math.max(0, Math.min(1, 1 - bucket.remainingFraction));
  const usedPct = Math.round(usedFraction * 1000) / 10;
  const incremental = usage.calibrationMode === 'incremental';
  if (usage.requestCount <= 0 && !incremental) return null;

  const hasCal = usage.calibratedUsedFraction !== undefined;
  const calDrop = hasCal
    ? Math.max(0, Math.min(1, Number(usage.calibratedUsedFraction) || 0))
    : usedFraction;
  const calUsd = hasCal
    ? Math.max(0, Number(usage.calibratedCostUsd) || 0)
    : Math.max(0, Number(usage.estimatedCostUsd) || 0);
  const calTokens = hasCal
    ? Math.max(0, Math.round(Number(usage.calibratedTokens) || 0))
    : Math.max(0, Math.round(Number(usage.totalTokens) || 0));
  const calSamples = hasCal
    ? Math.max(0, Math.round(Number(usage.calibratedSamples) || 0))
    : Math.max(0, Math.round(Number(usage.costSamples) || 0));

  const canEstimateFull =
    calDrop >= QUOTA_BUDGET_MIN_USED_FRACTION &&
    calSamples >= QUOTA_BUDGET_MIN_SAMPLES &&
    calUsd > 0;

  const estimatedFullUsd = canEstimateFull ? calUsd / calDrop : null;
  const estimatedRemainingUsd =
    estimatedFullUsd !== null ? Math.max(0, estimatedFullUsd * bucket.remainingFraction) : null;
  const estimatedFullTokens =
    canEstimateFull && calTokens > 0 ? calTokens / calDrop : null;

  const rawSpentUsd = Math.max(0, Number(usage.estimatedCostUsd) || 0);
  const rawSpentTokens = Math.max(0, Math.round(Number(usage.totalTokens) || 0));
  const spentUsd =
    incremental && estimatedFullUsd !== null && estimatedRemainingUsd !== null
      ? Math.max(0, estimatedFullUsd - estimatedRemainingUsd)
      : rawSpentUsd;
  const spentTokens =
    incremental && estimatedFullTokens !== null
      ? Math.max(0, Math.round(estimatedFullTokens * usedFraction))
      : rawSpentTokens;

  return {
    spentUsd,
    spentTokens,
    requestCount: incremental && canEstimateFull && hasCal ? calSamples : usage.requestCount,
    usedPct,
    costEstimated: Boolean(usage.costEstimated || incremental),
    longContextRequests: Math.max(0, Math.round(Number(usage.longContextRequests) || 0)),
    canEstimateFull,
    preliminary: canEstimateFull && calDrop < QUOTA_BUDGET_STABLE_USED_FRACTION,
    incremental,
    calibratedDropPct: Math.round(calDrop * 1000) / 10,
    estimatedFullUsd,
    estimatedRemainingUsd,
    estimatedFullTokens,
  };
}
