import path from 'node:path';
import type { UiLocale } from '../../shared/features/i18n.ts';
import {
  buildSubagentProgressSnapshot,
  type SubagentProgressSnapshot,
} from '../../shared/features/progress.ts';
import {
  parseGenMetadataBlob,
  parseStepMetadataTiming,
} from '../../shared/features/telemetry.ts';
import {
  closeReadOnlyHostDb,
  getSqliteFileStatInfoAsync,
  loadDatabaseSync,
  openReadOnlyHostDb,
  type SqliteDatabaseLike,
} from '../core/sqlite.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CACHE_ENTRIES = 24;
const CACHE_IDLE_EVICT_MS = 90_000;
const MAX_TOOL_ARGS_DECODE_BYTES = 4_096;

const STEP_TYPE_USER_INPUT = 14;
const STEP_TYPE_PLANNER_RESPONSE = 15;
const STEP_TYPE_TOOL_CALL = 132;

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

export interface SubagentProgressReadResult {
  ok: boolean;
  snapshot: SubagentProgressSnapshot | null;
  error?: string;
}

export interface SubagentProgressReader {
  read(
    cascadeId: string,
    conversationsDir: string,
    locale?: UiLocale,
    activeHint?: boolean
  ): Promise<SubagentProgressReadResult>;
  clear(): void;
}

interface DecodedToolCall {
  name: string;
  argumentsJson: string;
}

function toUint8Array(raw: unknown): Uint8Array | null {
  if (!raw) return null;
  if (raw instanceof Uint8Array) return raw;
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  return null;
}

function readVarint(buf: Uint8Array, pos: number): { value: number; nextPos: number } | null {
  let result = 0;
  let mult = 1;
  let shift = 0;
  let i = pos;
  while (i < buf.length && shift < 64) {
    const b = buf[i++]!;
    if (shift < 49) {
      result += (b & 0x7f) * mult;
      mult *= 128;
    } else if ((b & 0x7f) !== 0) {
      result = Number.MAX_SAFE_INTEGER;
    }
    if ((b & 0x80) === 0) {
      return { value: result, nextPos: i };
    }
    shift += 7;
  }
  return null;
}

function skipWireField(buf: Uint8Array, wire: number, pos: number): number {
  if (wire === 0) {
    const v = readVarint(buf, pos);
    return v ? v.nextPos : buf.length;
  }
  if (wire === 1) return Math.min(buf.length, pos + 8);
  if (wire === 2) {
    const len = readVarint(buf, pos);
    if (!len) return buf.length;
    const end = len.nextPos + len.value;
    return Number.isSafeInteger(end) && end >= len.nextPos ? Math.min(buf.length, end) : buf.length;
  }
  if (wire === 5) return Math.min(buf.length, pos + 4);
  return buf.length;
}

/**
 * Extracts `metadata.toolCall` (protobuf field 4 -> subfields 2: name, 3: argumentsJson)
 * from a serialized Antigravity step metadata blob without allocating full huge arguments.
 */
export function parseStepToolCallFromMeta(buf: Uint8Array): DecodedToolCall | null {
  let pos = 0;
  while (pos < buf.length) {
    const tag = readVarint(buf, pos);
    if (!tag) break;
    pos = tag.nextPos;
    const field = Math.floor(tag.value / 8);
    const wire = tag.value & 7;

    if (field === 4 && wire === 2) {
      const len = readVarint(buf, pos);
      if (!len) break;
      const start = len.nextPos;
      const end = Math.min(buf.length, start + len.value);
      let name = '';
      let argumentsJson = '';
      let subPos = start;
      while (subPos < end) {
        const subTag = readVarint(buf, subPos);
        if (!subTag) break;
        subPos = subTag.nextPos;
        const subField = Math.floor(subTag.value / 8);
        const subWire = subTag.value & 7;
        if ((subField === 2 || subField === 3) && subWire === 2) {
          const subLen = readVarint(buf, subPos);
          if (!subLen) break;
          const sStart = subLen.nextPos;
          const sEnd = Math.min(end, sStart + subLen.value);
          if (subField === 2) {
            name = utf8Decoder.decode(buf.subarray(sStart, Math.min(sEnd, sStart + 128))).trim();
          } else if (subLen.value <= MAX_TOOL_ARGS_DECODE_BYTES) {
            argumentsJson = utf8Decoder.decode(buf.subarray(sStart, sEnd));
          } else {
            // Bounded head scan still lets us extract `toolSummary` / `Path` / `CommandLine` on huge writes.
            argumentsJson = utf8Decoder.decode(
              buf.subarray(sStart, Math.min(sEnd, sStart + MAX_TOOL_ARGS_DECODE_BYTES))
            );
          }
          subPos = sEnd;
        } else {
          subPos = skipWireField(buf, subWire, subPos);
        }
      }
      if (name) return { name, argumentsJson };
      pos = end;
      continue;
    }

    pos = skipWireField(buf, wire, pos);
  }
  return null;
}

function toProtoTs(ms: number | null): { seconds: number; nanos: number } | undefined {
  if (ms === null || !Number.isFinite(ms) || ms <= 0) return undefined;
  const sec = Math.floor(ms / 1000);
  const nanos = Math.round((ms - sec * 1000) * 1_000_000);
  return { seconds: sec, nanos };
}

const FALLBACK_ARG_FIELD_KEYS = [
  'Path',
  'AbsolutePath',
  'TargetFile',
  'CommandLine',
  'Query',
  'Pattern',
  'focus',
] as const;

const TRUNCATED_ARG_FIELD_REGEXES: ReadonlyMap<string, RegExp> = new Map(
  ['toolSummary', ...FALLBACK_ARG_FIELD_KEYS].map((key) => [
    key,
    new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`),
  ])
);

function readTruncatedStrField(argsJson: string, key: string): string {
  const re = TRUNCATED_ARG_FIELD_REGEXES.get(key);
  if (!re) return '';
  const m = argsJson.match(re);
  if (!m?.[1]) return '';
  try {
    return JSON.parse(`"${m[1]}"`) as string;
  } catch {
    return m[1];
  }
}

function extractSummaryFromTruncatedArgs(argsJson: string): {
  toolSummary: string;
  parsedArgs: Record<string, unknown> | null;
} {
  if (!argsJson) return { toolSummary: '', parsedArgs: null };
  // Avoid throwing SyntaxError on truncated (>4 KiB) payloads that clearly do not close with '}'.
  const trimmedEnd = argsJson.trimEnd();
  if (trimmedEnd.startsWith('{') && trimmedEnd.endsWith('}')) {
    try {
      const parsed = JSON.parse(argsJson);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>;
        const toolSummary = typeof rec.toolSummary === 'string' ? rec.toolSummary.trim() : '';
        return { toolSummary, parsedArgs: rec };
      }
    } catch {
      // Fallback for arguments truncated at MAX_TOOL_ARGS_DECODE_BYTES: pick common fields via precompiled regexes.
    }
  }
  const toolSummary = readTruncatedStrField(argsJson, 'toolSummary');
  const fallbackArgs: Record<string, unknown> = {};
  for (let i = 0; i < FALLBACK_ARG_FIELD_KEYS.length; i += 1) {
    const key = FALLBACK_ARG_FIELD_KEYS[i]!;
    const v = readTruncatedStrField(argsJson, key);
    if (v) fallbackArgs[key] = v;
  }
  return {
    toolSummary,
    parsedArgs: Object.keys(fallbackArgs).length > 0 ? fallbackArgs : null,
  };
}

interface CachedSubagentEntry {
  signature: string;
  locale: UiLocale;
  snapshot: SubagentProgressSnapshot | null;
  fetchedAtMs: number;
}

/**
 * Lightweight read-only SQLite reader for unmounted subagent conversations.
 * Shares the exact `buildSubagentProgressSnapshot` extractor used by in-memory subagents.
 */
export function createSubagentProgressReader(): SubagentProgressReader {
  const cache = new Map<string, CachedSubagentEntry>();
  let evictTimer: ReturnType<typeof setTimeout> | null = null;

  const scheduleEvict = () => {
    if (evictTimer) clearTimeout(evictTimer);
    evictTimer = setTimeout(() => {
      cache.clear();
      evictTimer = null;
    }, CACHE_IDLE_EVICT_MS);
    evictTimer.unref?.();
  };

  const read = async (
    cascadeIdRaw: string,
    conversationsDir: string,
    locale: UiLocale = 'zh',
    activeHint = false
  ): Promise<SubagentProgressReadResult> => {
    const cascadeId = String(cascadeIdRaw || '').trim().toLowerCase();
    if (!UUID_RE.test(cascadeId)) {
      return { ok: false, snapshot: null, error: 'Invalid cascadeId' };
    }
    const dbPath = path.join(conversationsDir, `${cascadeId}.db`);
    const stat = await getSqliteFileStatInfoAsync(dbPath);
    if (!stat) {
      return { ok: true, snapshot: null };
    }

    scheduleEvict();
    const nowMs = Date.now();
    const cacheKey = `${conversationsDir}\0${cascadeId}\0${locale}\0${activeHint ? 1 : 0}`;
    const existing = cache.get(cacheKey);
    if (existing && existing.signature === stat.signature) {
      cache.delete(cacheKey);
      cache.set(cacheKey, existing);
      if (existing.snapshot && existing.snapshot.isActive) {
        const delta = Math.max(0, nowMs - existing.fetchedAtMs);
        return {
          ok: true,
          snapshot: {
            ...existing.snapshot,
            elapsedMs: existing.snapshot.elapsedMs + delta,
          },
        };
      }
      return { ok: true, snapshot: existing.snapshot };
    }

    const DatabaseSync = await loadDatabaseSync();
    if (!DatabaseSync) {
      return { ok: false, snapshot: null, error: 'node:sqlite unavailable' };
    }

    let db: SqliteDatabaseLike | null = null;
    try {
      db = openReadOnlyHostDb(DatabaseSync, dbPath);
      // Locate latest turn boundary first so we never scan or decode historical turns' metadata BLOBs.
      // `+step_type` forces INTEGER PRIMARY KEY traversal (zero TEMP B-TREE sort).
      const lastUserRow = db
        .prepare('SELECT MAX(idx) AS max_idx FROM steps WHERE +step_type = 14')
        .get();
      const startIdx =
        lastUserRow?.max_idx !== null && lastUserRow?.max_idx !== undefined
          ? Number(lastUserRow.max_idx)
          : 0;
      const stmt = db.prepare(
        'SELECT idx, step_type, status, metadata FROM steps WHERE idx >= ? AND +step_type IN (14, 15, 132) ORDER BY idx ASC'
      );

      let latestModelLabel = '';
      try {
        const genRow = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx DESC LIMIT 1').get();
        const genBytes = toUint8Array(genRow?.data);
        if (genBytes) {
          const parsedGen = parseGenMetadataBlob(genBytes, Number(genRow?.idx ?? 0));
          if (parsedGen?.modelLabel) latestModelLabel = parsedGen.modelLabel;
        }
      } catch {
        // Older or partial DBs may not have gen_metadata yet.
      }

      const stepsInSlice: Record<string, unknown>[] = [];
      let hasActiveStep = false;
      for (const row of stmt.iterate(startIdx)) {
        if (!row) continue;
        const idx = Number(row.idx);
        const stepType = Number(row.step_type);
        const status = Number(row.status);
        if (status === 1 || status === 2 || status === 8 || status === 9 || status === 11) {
          hasActiveStep = true;
        }
        const metaBytes = toUint8Array(row.metadata);
        const timing = metaBytes ? parseStepMetadataTiming(metaBytes) : null;

        const metadata: Record<string, unknown> = {
          executionId: `sub-${cascadeId.slice(0, 8)}`,
          sourceTrajectoryStepInfo: { stepIndex: idx },
        };
        const createdAt = toProtoTs(timing?.createdAtMs ?? null);
        const startedAt = toProtoTs(timing?.startedAtMs ?? null);
        const finishedGeneratingAt = toProtoTs(timing?.finishedGeneratingAtMs ?? null);
        const completedAt = toProtoTs(timing?.completedAtMs ?? null);
        if (createdAt) metadata.createdAt = createdAt;
        if (startedAt) {
          metadata.startedAt = startedAt;
          if (stepType === STEP_TYPE_PLANNER_RESPONSE) metadata.viewableAt = startedAt;
        }
        if (finishedGeneratingAt) metadata.finishedGeneratingAt = finishedGeneratingAt;
        if (completedAt) metadata.completedAt = completedAt;

        if (stepType === STEP_TYPE_USER_INPUT) {
          stepsInSlice.push({ step: { case: 'userInput', value: {} }, status, metadata });
        } else if (stepType === STEP_TYPE_PLANNER_RESPONSE) {
          stepsInSlice.push({ step: { case: 'plannerResponse', value: {} }, status, metadata });
        } else if (stepType === STEP_TYPE_TOOL_CALL) {
          const toolCall = metaBytes ? parseStepToolCallFromMeta(metaBytes) : null;
          if (!toolCall) continue;
          const { toolSummary, parsedArgs } = extractSummaryFromTruncatedArgs(toolCall.argumentsJson);
          metadata.toolCall = {
            name: toolCall.name,
            argumentsJson: toolCall.argumentsJson,
          };
          if (toolSummary) metadata.toolSummary = toolSummary;
          stepsInSlice.push({
            step: {
              case: 'generic',
              value: parsedArgs ? { args: parsedArgs } : {},
            },
            status,
            metadata,
          });
        }
      }

      const isRunning = hasActiveStep || activeHint;
      const rawState: Record<string, unknown> = {
        status: isRunning ? 2 : 1,
        executorLoopStatus: isRunning ? 2 : 1,
        fullyIdle: !isRunning,
        selectedModelLabel: latestModelLabel,
        trajectorySlice: { stepsInSlice },
      };

      const snapshot = buildSubagentProgressSnapshot(cascadeId, rawState, nowMs, {
        locale,
        fallbackModelLabel: latestModelLabel,
      });

      cache.delete(cacheKey);
      cache.set(cacheKey, {
        signature: stat.signature,
        locale,
        snapshot,
        fetchedAtMs: nowMs,
      });
      while (cache.size > MAX_CACHE_ENTRIES) {
        const oldest = cache.keys().next().value;
        if (!oldest) break;
        cache.delete(oldest);
      }
      return { ok: true, snapshot };
    } catch (err) {
      return {
        ok: false,
        snapshot: null,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      closeReadOnlyHostDb(db);
    }
  };

  const clear = () => {
    if (evictTimer) {
      clearTimeout(evictTimer);
      evictTimer = null;
    }
    cache.clear();
  };

  return { read, clear };
}
