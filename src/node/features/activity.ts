import path from 'node:path';
import {
  ACTIVITY_MAX_PREVIEW_BATCH,
  ACTIVITY_MAX_PREVIEW_CHARS,
  stripMarkdownPreview,
  type ActivityPreviewItem,
  type ActivityPreviewsResponse,
} from '../../shared/features/activity.ts';
import {
  closeReadOnlyHostDb,
  getSqliteFileStatInfoAsync,
  loadDatabaseSync,
  openReadOnlyHostDb,
  type SqliteDatabaseLike,
} from '../core/sqlite.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CANCEL_TEXT_RE =
  /\b(cancel(?:led|ed)?|aborted|user\s+cancel|stop\s+requested)\b|用户已取消|已取消/i;

const MAX_CACHE_ENTRIES = 160;
const STEP_TYPE_PLANNER_RESPONSE = 15;
const STEP_TYPE_ERROR = 17;
const STEP_STATUS_ERROR = 7;
const MAX_RESPONSE_ROWS_SCAN = 40;

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

export interface ActivityPreviewReader {
  readBatch(cascadeIds: readonly string[], conversationsDir: string): Promise<ActivityPreviewsResponse>;
  clear(): void;
}

interface CacheEntry {
  sig: string;
  item: ActivityPreviewItem;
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

function findLengthDelimitedField(buf: Uint8Array, targetField: number): Uint8Array | null {
  let pos = 0;
  while (pos < buf.length) {
    const tag = readVarint(buf, pos);
    if (!tag) break;
    pos = tag.nextPos;
    const field = Math.floor(tag.value / 8);
    const wire = tag.value & 7;
    if (field === targetField && wire === 2) {
      const len = readVarint(buf, pos);
      if (!len) break;
      const start = len.nextPos;
      const end = Math.min(buf.length, start + len.value);
      return buf.subarray(start, end);
    }
    pos = skipWireField(buf, wire, pos);
  }
  return null;
}

/**
 * Extracts displayed assistant reply text from a serialized Antigravity planner step payload.
 * Protobuf path: field 20 (plannerResponse) -> field 8 (modifiedResponse) or field 1 (response).
 */
export function extractAssistantReplyFromStepPayload(rawPayload: unknown): string {
  const buf = toUint8Array(rawPayload);
  if (!buf || buf.length === 0) return '';
  const plannerBuf = findLengthDelimitedField(buf, 20);
  if (!plannerBuf || plannerBuf.length === 0) return '';

  const modified = findLengthDelimitedField(plannerBuf, 8);
  if (modified && modified.length > 0) {
    const text = utf8Decoder.decode(modified).trim();
    if (text) return text;
  }
  const direct = findLengthDelimitedField(plannerBuf, 1);
  if (direct && direct.length > 0) {
    const text = utf8Decoder.decode(direct).trim();
    if (text) return text;
  }
  return '';
}

function isNonCancelErrorStep(row: {
  step_type?: unknown;
  status?: unknown;
  error_details?: unknown;
  step_payload?: unknown;
}): boolean {
  const isErr =
    Number(row.step_type) === STEP_TYPE_ERROR || Number(row.status) === STEP_STATUS_ERROR;
  if (!isErr) return false;
  const errBuf = toUint8Array(row.error_details);
  if (errBuf && errBuf.length > 0) {
    const head = utf8Decoder.decode(errBuf.subarray(0, Math.min(errBuf.length, 512)));
    if (CANCEL_TEXT_RE.test(head)) return false;
  }
  const payBuf = toUint8Array(row.step_payload);
  if (payBuf && payBuf.length > 0) {
    const head = utf8Decoder.decode(payBuf.subarray(0, Math.min(payBuf.length, 512)));
    if (CANCEL_TEXT_RE.test(head)) return false;
  }
  return true;
}

function readPreviewFromOpenDb(db: SqliteDatabaseLike): { text: string; hasError: boolean } {
  let text = '';
  let hasError = false;

  try {
    // `+step_type` forces INTEGER PRIMARY KEY reverse scan (zero TEMP B-TREE) so we stop at the first reply.
    const stmt = db.prepare(
      `SELECT step_payload FROM steps WHERE +step_type = ${STEP_TYPE_PLANNER_RESPONSE} ORDER BY idx DESC LIMIT ${MAX_RESPONSE_ROWS_SCAN}`
    );
    const iter =
      typeof (stmt as { iterate?: () => Iterable<{ step_payload?: unknown }> }).iterate === 'function'
        ? (stmt as { iterate: () => Iterable<{ step_payload?: unknown }> }).iterate()
        : (stmt.all() as Array<{ step_payload?: unknown }>);
    for (const row of iter) {
      const raw = extractAssistantReplyFromStepPayload(row?.step_payload);
      if (!raw) continue;
      const cleaned = stripMarkdownPreview(raw, ACTIVITY_MAX_PREVIEW_CHARS);
      if (cleaned) {
        text = cleaned;
        break;
      }
    }
  } catch {
    // Ignore schema mismatches on legacy or partial conversation DBs.
  }

  try {
    const tailRows = db
      .prepare(
        `SELECT step_type, status,
                CASE WHEN step_type = ${STEP_TYPE_ERROR} OR status = ${STEP_STATUS_ERROR} THEN SUBSTR(error_details, 1, 512) ELSE NULL END AS error_details,
                CASE WHEN step_type = ${STEP_TYPE_ERROR} OR status = ${STEP_STATUS_ERROR} THEN SUBSTR(step_payload, 1, 512) ELSE NULL END AS step_payload
         FROM steps ORDER BY idx DESC LIMIT 2`
      )
      .all() as Array<{
      step_type?: unknown;
      status?: unknown;
      error_details?: unknown;
      step_payload?: unknown;
    }>;
    if (tailRows.length > 0 && isNonCancelErrorStep(tailRows[0]!)) {
      hasError = true;
    } else if (
      tailRows.length > 1 &&
      Number(tailRows[0]?.step_type) !== STEP_TYPE_PLANNER_RESPONSE &&
      isNonCancelErrorStep(tailRows[1]!)
    ) {
      hasError = true;
    }
  } catch {
    // Some older DBs may not have `error_details`; fall back to a narrower query.
    try {
      const tailRows = db
        .prepare(`SELECT step_type, status FROM steps ORDER BY idx DESC LIMIT 2`)
        .all() as Array<{ step_type?: unknown; status?: unknown }>;
      if (tailRows.length > 0 && isNonCancelErrorStep(tailRows[0]!)) {
        hasError = true;
      }
    } catch {
      // Ignore unreadable steps table.
    }
  }

  return { text, hasError };
}

/**
 * Creates a read-only, signature-cached conversation preview reader for Activity View.
 * Never holds open SQLite handles across calls and strictly bounds LRU cache size.
 */
export function createActivityPreviewReader(): ActivityPreviewReader {
  const cache = new Map<string, CacheEntry>();

  const setCache = (cid: string, entry: CacheEntry): void => {
    if (cache.has(cid)) cache.delete(cid);
    cache.set(cid, entry);
    if (cache.size > MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest) cache.delete(oldest);
    }
  };

  return {
    async readBatch(
      cascadeIds: readonly string[],
      conversationsDir: string
    ): Promise<ActivityPreviewsResponse> {
      if (!conversationsDir || !Array.isArray(cascadeIds) || cascadeIds.length === 0) {
        return { ok: true, previews: {} };
      }

      const uniqueIds: string[] = [];
      const seen = new Set<string>();
      for (let i = 0; i < cascadeIds.length && uniqueIds.length < ACTIVITY_MAX_PREVIEW_BATCH; i += 1) {
        const raw = String(cascadeIds[i] || '').trim();
        if (!raw || !UUID_RE.test(raw) || seen.has(raw)) continue;
        seen.add(raw);
        uniqueIds.push(raw);
      }
      if (uniqueIds.length === 0) {
        return { ok: true, previews: {} };
      }

      const previews: Record<string, ActivityPreviewItem> = {};
      const toRead: Array<{ cid: string; dbPath: string; sig: string }> = [];

      const statBatchSize = 16;
      for (let i = 0; i < uniqueIds.length; i += statBatchSize) {
        const chunk = uniqueIds.slice(i, i + statBatchSize);
        const infos = await Promise.all(
          chunk.map((cid) => getSqliteFileStatInfoAsync(path.join(conversationsDir, `${cid}.db`)))
        );
        for (let j = 0; j < chunk.length; j += 1) {
          const cid = chunk[j]!;
          const info = infos[j];
          if (!info) continue;
          const dbPath = path.join(conversationsDir, `${cid}.db`);
          const sig = info.signature;
          const hit = cache.get(cid);
          if (hit && hit.sig === sig) {
            cache.delete(cid);
            cache.set(cid, hit);
            previews[cid] = hit.item;
          } else {
            toRead.push({ cid, dbPath, sig });
          }
        }
      }

      if (toRead.length === 0) {
        return { ok: true, previews };
      }

      const DatabaseSync = await loadDatabaseSync();
      if (!DatabaseSync) {
        return { ok: false, previews, error: 'node:sqlite unavailable' };
      }

      for (let i = 0; i < toRead.length; i += 1) {
        if (i > 0 && i % 4 === 0) {
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
        const { cid, dbPath, sig } = toRead[i]!;
        let db: SqliteDatabaseLike | null = null;
        try {
          db = openReadOnlyHostDb(DatabaseSync, dbPath);
          const { text, hasError } = readPreviewFromOpenDb(db);
          const item: ActivityPreviewItem = { text, hasError, sig };
          setCache(cid, { sig, item });
          previews[cid] = item;
        } catch {
          // Skip transient SQLITE_BUSY or partially written DBs without poisoning cache.
        } finally {
          closeReadOnlyHostDb(db);
        }
      }

      return { ok: true, previews };
    },

    clear(): void {
      cache.clear();
    },
  };
}
