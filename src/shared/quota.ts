export type QuotaWindow = '5h' | 'weekly';
export type QuotaLevel = 'ok' | 'warn' | 'low' | 'disabled';
export type QuotaPaceStatus = 'idle' | 'ok' | 'tight' | 'exhaust';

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
  '5h': 15 * 60 * 1000,
  weekly: 2 * 60 * 60 * 1000,
};

const QUOTA_PACE_MIN_ELAPSED_MS = 3 * 60 * 1000;
const QUOTA_PACE_MIN_MARK_PCT = 2;
const QUOTA_PACE_MAX_MARK_PCT = 98;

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
    .replace(/\s*(?:and|&|\/)\s*/gi, ' · ')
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
    .replace(/[。.]\s*(?:适用于|智能体运行期间|会话中途无法)[\s\S]*$/, '')
    .replace(/,\s*(?:Model\s+cannot\s+be\s+changed|Cannot\s+be\s+changed|Disabled|Locked)[\s\S]*$/i, '')
    .replace(
      /\s*[（(]\s*(?:Model\s+cannot\s+be\s+changed|Cannot\s+be\s+changed|智能体运行期间无法切换模型|会话中途无法更改)[^）)]*[）)]\s*$/i,
      ''
    )
    .trim();
  if (/^(?:Select model|选择模型)$/i.test(s)) return '';
  return s;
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
  return formatQuotaDuration(Math.max(0, resetMs - nowMs));
}

/**
 * Computes the remaining-time tick position and damped burn-rate forecast for a quota bucket.
 * Stateless O(1) math using only existing bucket fields; returns null when full, exhausted, disabled, or near edges.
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

  const rawLeft = bucket.resetMs - nowMs;
  if (rawLeft <= 0) return null;

  const spanMs = QUOTA_WINDOW_SPAN_MS[bucket.window];
  const leftMs = Math.min(spanMs, rawLeft);
  const elapsedMs = Math.max(0, spanMs - leftMs);
  const timeLeftPct = (leftMs / spanMs) * 100;
  if (timeLeftPct < QUOTA_PACE_MIN_MARK_PCT || timeLeftPct > QUOTA_PACE_MAX_MARK_PCT) {
    return null;
  }

  const used = Math.max(0, 1 - rem);
  if (used < 0.005 || elapsedMs < QUOTA_PACE_MIN_ELAPSED_MS) {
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

  const burnRate = used / Math.max(elapsedMs, QUOTA_PACE_FLOOR_MS[bucket.window]);
  const idealUsed = elapsedMs / spanMs;
  const paceRatio = used / Math.max(idealUsed, 0.02);
  const toZeroMs = burnRate > 0 ? rem / burnRate : Number.POSITIVE_INFINITY;
  const endRem = Math.max(0, Math.min(rem, rem - burnRate * leftMs));
  const willExhaust = Number.isFinite(toZeroMs) && toZeroMs < leftMs * 0.95 && used >= 0.06;
  const isTight = !willExhaust && paceRatio > 1.18 && used >= 0.05;
  const status: QuotaPaceStatus = willExhaust ? 'exhaust' : isTight ? 'tight' : 'ok';

  return {
    timeLeftPct,
    leftMs,
    elapsedMs,
    paceRatio: Math.round(paceRatio * 100) / 100,
    status,
    projectedEndPct: Math.round(endRem * 100),
    exhaustInMs: willExhaust ? Math.max(0, Math.round(toZeroMs)) : null,
  };
}

const WEEKDAY_LABELS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * Formats a reset timestamp into a concise local clock string (HH:MM today, or 周X HH:MM).
 */
export function formatQuotaResetClock(
  resetMs: number | null,
  remainingFraction: number,
  nowMs: number
): string {
  if (resetMs === null || remainingFraction >= 1) return '';
  const target = new Date(resetMs);
  const now = new Date(nowMs);
  if (Number.isNaN(target.getTime())) return '';
  const hhmm = `${pad2(target.getHours())}:${pad2(target.getMinutes())}`;
  const sameDay =
    target.getFullYear() === now.getFullYear() &&
    target.getMonth() === now.getMonth() &&
    target.getDate() === now.getDate();
  if (sameDay) return hhmm;
  const weekday = WEEKDAY_LABELS[target.getDay()] ?? '';
  return weekday ? `${weekday} ${hhmm}` : hhmm;
}
