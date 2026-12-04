export const RUNNING_STATUS_CODE = 2;

const FRESH_INPUT_WINDOW_MS = 15_000;
const CLOCK_SKEW_TOLERANCE_MS = 5_000;
const COLD_START_MAX_INPUT_AGE_MS = 6 * 60 * 60 * 1_000;
const STALE_INPUT_GAP_MS = 30 * 60 * 1_000;
const MAX_PERSISTED_AGE_MS = 24 * 60 * 60 * 1_000;
const COMPLETION_LAG_THRESHOLD_MS = 5_000;

export interface TrajectorySummaryLike {
  status?: unknown;
  lastUserInputTime?: unknown;
  lastModifiedTime?: unknown;
  waitingSteps?: unknown;
}

export interface RunningConversationMeta {
  lastUserInputMs: number | null;
  lastModifiedMs: number | null;
}

export interface CompletedRunRecord {
  durationMs: number;
  completedAtMs: number;
}

export interface ReconcileStartsOptions {
  running: ReadonlyMap<string, RunningConversationMeta>;
  currentStarts: ReadonlyMap<string, number>;
  currentCompleted?: ReadonlyMap<string, CompletedRunRecord>;
  summaryModifiedMs?: ReadonlyMap<string, number>;
  persistedStarts?: ReadonlyMap<string, number>;
  isInitialSync: boolean;
  nowMs: number;
}

export interface ReconcileStartsResult {
  starts: Map<string, number>;
  completed: Map<string, CompletedRunRecord>;
  changed: boolean;
  completedChanged: boolean;
}

/**
 * Formats an elapsed duration in milliseconds as MM:SS, expanding to H:MM:SS at 1 hour and above.
 */
export function formatElapsedClock(elapsedMs: number): string {
  const safeMs = Number.isFinite(elapsedMs) && elapsedMs > 0 ? elapsedMs : 0;
  const totalSec = Math.floor(safeMs / 1000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * Parses a Protobuf Timestamp ({ seconds, nanos }), Unix timestamp, or ISO string into epoch milliseconds.
 */
export function parseProtobufTimestampMs(value: unknown): number | null {
  if (value === null || value === undefined) return null;

  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value <= 0) return null;
    return value >= 1e12 ? Math.floor(value) : Math.floor(value * 1000);
  }

  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      return parseProtobufTimestampMs(Number(trimmed));
    }
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }

  if (typeof value === 'object') {
    const rec = value as { seconds?: unknown; nanos?: unknown };
    const rawSec = rec.seconds;
    let secNum: number | null = null;
    if (typeof rawSec === 'number') {
      secNum = Number.isFinite(rawSec) ? rawSec : null;
    } else if (typeof rawSec === 'bigint') {
      secNum = Number(rawSec);
    } else if (typeof rawSec === 'string' && /^-?\d+$/.test(rawSec.trim())) {
      secNum = Number(rawSec.trim());
    }
    if (secNum === null || !Number.isFinite(secNum) || secNum <= 0) return null;

    let nanosMs = 0;
    if (typeof rec.nanos === 'number' && Number.isFinite(rec.nanos) && rec.nanos > 0) {
      nanosMs = Math.floor(rec.nanos / 1e6);
    }
    return Math.floor(secNum * 1000) + nanosMs;
  }

  return null;
}

/**
 * Returns true when a host CascadeTrajectorySummary indicates an actively working conversation.
 */
export function isRunningSummary(summary: unknown): boolean {
  if (!summary || typeof summary !== 'object') return false;
  const rec = summary as TrajectorySummaryLike;
  return rec.status === RUNNING_STATUS_CODE;
}

/**
 * Extracts currently running conversations and their timestamps from Redux store state.
 */
export function extractRunningFromStoreState(
  storeState: unknown
): Map<string, RunningConversationMeta> {
  const result = new Map<string, RunningConversationMeta>();
  if (!storeState || typeof storeState !== 'object') return result;

  const ts = (storeState as { trajectorySummaries?: unknown }).trajectorySummaries;
  if (!ts || typeof ts !== 'object') return result;

  const summaries = (ts as { summaries?: unknown }).summaries;
  const indexes = (ts as { indexes?: unknown }).indexes;
  const activeIndex =
    indexes && typeof indexes === 'object'
      ? ((indexes as { active?: unknown }).active as Record<string, unknown> | undefined)
      : undefined;

  const summaryMap =
    summaries && typeof summaries === 'object' ? (summaries as Record<string, unknown>) : null;

  if (summaryMap) {
    for (const [cid, raw] of Object.entries(summaryMap)) {
      if (!cid) continue;
      if (isRunningSummary(raw)) {
        const rec = raw as TrajectorySummaryLike;
        result.set(cid, {
          lastUserInputMs: parseProtobufTimestampMs(rec.lastUserInputTime),
          lastModifiedMs: parseProtobufTimestampMs(rec.lastModifiedTime),
        });
      }
    }
  }

  if (activeIndex && typeof activeIndex === 'object') {
    for (const [cid, flag] of Object.entries(activeIndex)) {
      if (!cid || !flag || result.has(cid)) continue;
      const raw = summaryMap?.[cid] as TrajectorySummaryLike | undefined;
      result.set(cid, {
        lastUserInputMs: parseProtobufTimestampMs(raw?.lastUserInputTime),
        lastModifiedMs: parseProtobufTimestampMs(raw?.lastModifiedTime),
      });
    }
  }

  return result;
}

/**
 * Reads lastModifiedTime (epoch ms) for specific conversation IDs from Redux store state.
 */
export function extractSummaryModifiedMap(
  storeState: unknown,
  cids: Iterable<string>
): Map<string, number> {
  const out = new Map<string, number>();
  if (!storeState || typeof storeState !== 'object') return out;
  const ts = (storeState as { trajectorySummaries?: unknown }).trajectorySummaries;
  const summaries =
    ts && typeof ts === 'object' ? (ts as { summaries?: unknown }).summaries : undefined;
  if (!summaries || typeof summaries !== 'object') return out;
  const map = summaries as Record<string, unknown>;
  for (const cid of cids) {
    const raw = map[cid] as TrajectorySummaryLike | undefined;
    const modMs = parseProtobufTimestampMs(raw?.lastModifiedTime);
    if (modMs !== null) out.set(cid, modMs);
  }
  return out;
}

/**
 * Extracts local last-viewed timestamps (epoch ms) from Redux conversation state.
 */
export function extractLastViewedMs(storeState: unknown, cid: string): number | null {
  if (!storeState || typeof storeState !== 'object' || !cid) return null;
  const conv = (storeState as { conversation?: unknown }).conversation;
  if (!conv || typeof conv !== 'object') return null;
  const times = (conv as { localLastViewedTimes?: unknown }).localLastViewedTimes;
  if (!times || typeof times !== 'object') return null;
  return parseProtobufTimestampMs((times as Record<string, unknown>)[cid]);
}

function isReasonableStartMs(
  startMs: number | undefined,
  nowMs: number,
  maxAgeMs: number
): startMs is number {
  if (typeof startMs !== 'number' || !Number.isFinite(startMs) || startMs <= 0) return false;
  if (startMs > nowMs + CLOCK_SKEW_TOLERANCE_MS) return false;
  return nowMs - startMs <= maxAgeMs;
}

function resolveStartTime(
  meta: RunningConversationMeta,
  persistedStartMs: number | undefined,
  isInitialSync: boolean,
  nowMs: number
): number {
  if (isInitialSync) {
    if (isReasonableStartMs(persistedStartMs, nowMs, MAX_PERSISTED_AGE_MS)) {
      return Math.min(persistedStartMs, nowMs);
    }
    const inputMs = meta.lastUserInputMs;
    const modMs = meta.lastModifiedMs;
    if (inputMs !== null && isReasonableStartMs(inputMs, nowMs, COLD_START_MAX_INPUT_AGE_MS)) {
      return Math.min(inputMs, nowMs);
    }
    if (
      modMs !== null &&
      inputMs !== null &&
      modMs - inputMs > STALE_INPUT_GAP_MS &&
      isReasonableStartMs(modMs, nowMs, COLD_START_MAX_INPUT_AGE_MS)
    ) {
      return Math.min(modMs, nowMs);
    }
    return nowMs;
  }

  // Live transition from idle -> running: align to lastUserInputTime only when it belongs to this turn.
  const inputMs = meta.lastUserInputMs;
  if (
    inputMs !== null &&
    inputMs <= nowMs + CLOCK_SKEW_TOLERANCE_MS &&
    nowMs - inputMs <= FRESH_INPUT_WINDOW_MS
  ) {
    return Math.min(inputMs, nowMs);
  }
  return nowMs;
}

function resolveCompletedDurationMs(
  startMs: number,
  lastModifiedMs: number | undefined,
  nowMs: number
): number {
  if (
    typeof lastModifiedMs === 'number' &&
    Number.isFinite(lastModifiedMs) &&
    lastModifiedMs >= startMs &&
    lastModifiedMs <= nowMs + CLOCK_SKEW_TOLERANCE_MS &&
    nowMs - lastModifiedMs > COMPLETION_LAG_THRESHOLD_MS
  ) {
    return Math.max(0, lastModifiedMs - startMs);
  }
  return Math.max(0, nowMs - startMs);
}

/**
 * Reconciles active run starts and freezes final durations when conversations finish running.
 */
export function reconcileRunningStarts(opts: ReconcileStartsOptions): ReconcileStartsResult {
  const next = new Map<string, number>();
  const nextCompleted = new Map<string, CompletedRunRecord>();
  let changed = false;
  let completedChanged = false;

  if (opts.currentCompleted) {
    for (const [cid, rec] of opts.currentCompleted) {
      if (opts.running.has(cid)) {
        // Conversation resumed working: clear stale completed duration.
        completedChanged = true;
        continue;
      }
      if (
        Number.isFinite(rec.completedAtMs) &&
        opts.nowMs - rec.completedAtMs <= MAX_PERSISTED_AGE_MS
      ) {
        nextCompleted.set(cid, rec);
      } else {
        completedChanged = true;
      }
    }
  }

  for (const [cid, meta] of opts.running) {
    const existing = opts.currentStarts.get(cid);
    if (existing !== undefined) {
      next.set(cid, existing);
      continue;
    }
    const persisted = opts.persistedStarts?.get(cid);
    const startMs = resolveStartTime(meta, persisted, opts.isInitialSync, opts.nowMs);
    next.set(cid, startMs);
    changed = true;
  }

  // Conversations that were running previously and just finished freeze their elapsed duration.
  for (const [cid, prevStartMs] of opts.currentStarts) {
    if (!next.has(cid)) {
      changed = true;
      const durationMs = resolveCompletedDurationMs(
        prevStartMs,
        opts.summaryModifiedMs?.get(cid),
        opts.nowMs
      );
      nextCompleted.set(cid, {
        durationMs,
        completedAtMs: opts.nowMs,
      });
      completedChanged = true;
    }
  }

  if (!changed && next.size !== opts.currentStarts.size) {
    changed = true;
  }

  return { starts: next, completed: nextCompleted, changed, completedChanged };
}

/**
 * Parses persisted start timestamps from sessionStorage JSON, discarding malformed or expired entries.
 */
export function parsePersistedRunStarts(raw: string | null, nowMs: number): Map<string, number> {
  const result = new Map<string, number>();
  if (!raw) return result;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return result;
    for (const [cid, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!cid) continue;
      if (typeof value === 'number' && isReasonableStartMs(value, nowMs, MAX_PERSISTED_AGE_MS)) {
        result.set(cid, value);
      }
    }
  } catch {
    // Ignore corrupted storage payloads.
  }
  return result;
}

/**
 * Serializes active start timestamps for sessionStorage persistence across hot reloads.
 */
export function serializePersistedRunStarts(starts: ReadonlyMap<string, number>): string {
  const obj: Record<string, number> = {};
  for (const [cid, startMs] of starts) {
    if (cid && Number.isFinite(startMs) && startMs > 0) {
      obj[cid] = startMs;
    }
  }
  return JSON.stringify(obj);
}

/**
 * Parses persisted completed run durations from sessionStorage JSON, discarding malformed or expired entries.
 */
export function parsePersistedCompletedRuns(
  raw: string | null,
  nowMs: number
): Map<string, CompletedRunRecord> {
  const result = new Map<string, CompletedRunRecord>();
  if (!raw) return result;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return result;
    for (const [cid, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (!cid || !value || typeof value !== 'object' || Array.isArray(value)) continue;
      const rec = value as { durationMs?: unknown; completedAtMs?: unknown };
      if (
        typeof rec.durationMs === 'number' &&
        Number.isFinite(rec.durationMs) &&
        rec.durationMs >= 0 &&
        typeof rec.completedAtMs === 'number' &&
        isReasonableStartMs(rec.completedAtMs, nowMs, MAX_PERSISTED_AGE_MS)
      ) {
        result.set(cid, {
          durationMs: rec.durationMs,
          completedAtMs: rec.completedAtMs,
        });
      }
    }
  } catch {
    // Ignore corrupted storage payloads.
  }
  return result;
}

/**
 * Serializes completed run durations for sessionStorage persistence across hot reloads.
 */
export function serializePersistedCompletedRuns(
  completed: ReadonlyMap<string, CompletedRunRecord>
): string {
  const obj: Record<string, CompletedRunRecord> = {};
  for (const [cid, rec] of completed) {
    if (
      cid &&
      Number.isFinite(rec.durationMs) &&
      rec.durationMs >= 0 &&
      Number.isFinite(rec.completedAtMs) &&
      rec.completedAtMs > 0
    ) {
      obj[cid] = { durationMs: rec.durationMs, completedAtMs: rec.completedAtMs };
    }
  }
  return JSON.stringify(obj);
}
