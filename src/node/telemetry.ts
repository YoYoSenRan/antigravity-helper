import fs from 'node:fs';
import path from 'node:path';
import {
  cloneTelemetryAccumulator,
  createTelemetryAccumulator,
  finalizeTelemetrySnapshot,
  ingestGenMetadataRow,
  parseGenMetadataBlob,
  parseStepMetadataTimestampMs,
  parseUserStepPayload,
  type ConversationTelemetrySnapshot,
  type TelemetryAccumulator,
} from '../shared/telemetry.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CACHE_ENTRIES = 64;
const USER_INPUT_STEP_TYPE = 14;

interface SqliteStatementLike {
  all(...params: unknown[]): Array<Record<string, unknown>>;
  get(...params: unknown[]): Record<string, unknown> | undefined;
}

interface SqliteDatabaseLike {
  prepare(sql: string): SqliteStatementLike;
  close(): void;
}

type DatabaseSyncCtor = new (
  location: string,
  options?: { readOnly?: boolean; open?: boolean; timeout?: number }
) => SqliteDatabaseLike;

let sqliteCtorPromise: Promise<DatabaseSyncCtor | null> | null = null;

async function loadDatabaseSync(): Promise<DatabaseSyncCtor | null> {
  if (!sqliteCtorPromise) {
    sqliteCtorPromise = import('node:sqlite')
      .then((mod) => (mod.DatabaseSync as unknown as DatabaseSyncCtor) ?? null)
      .catch(() => null);
  }
  return sqliteCtorPromise;
}

interface CachedConversationEntry {
  signature: string;
  sealedAcc: TelemetryAccumulator;
  sealedMaxIdx: number;
  startedAtMs: number | null;
  startedAtChecked: boolean;
  lastUserStepIdx: number;
  lastUserInputMs: number | null;
  lastUserMessage: string;
  snapshot: ConversationTelemetrySnapshot;
}

function getFileSignature(dbPath: string): string | null {
  try {
    const dbStat = fs.statSync(dbPath);
    let walPart = '0:0';
    try {
      const walStat = fs.statSync(`${dbPath}-wal`);
      walPart = `${Math.trunc(walStat.mtimeMs)}:${walStat.size}`;
    } catch {
      // WAL file may not exist when checkpointed.
    }
    return `${Math.trunc(dbStat.mtimeMs)}:${dbStat.size}:${walPart}`;
  } catch {
    return null;
  }
}

function toUint8Array(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return null;
}

export interface TelemetryReadResult {
  ok: boolean;
  snapshot: ConversationTelemetrySnapshot | null;
  error?: string;
}

export interface ConversationTelemetryReader {
  read(cascadeId: string, conversationsDir: string): Promise<TelemetryReadResult>;
  clear(): void;
}

/**
 * Creates a read-only SQLite conversation telemetry reader with file+WAL stat caching
 * and incremental row scanning (only parses rows beyond the last sealed gen_metadata idx).
 */
export function createConversationTelemetryReader(): ConversationTelemetryReader {
  const cache = new Map<string, CachedConversationEntry>();

  const touchLru = (key: string, entry: CachedConversationEntry) => {
    cache.delete(key);
    cache.set(key, entry);
    if (cache.size > MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  };

  const read = async (
    cascadeIdRaw: string,
    conversationsDir: string
  ): Promise<TelemetryReadResult> => {
    const cascadeId = String(cascadeIdRaw || '').trim().toLowerCase();
    if (!UUID_RE.test(cascadeId)) {
      return { ok: false, snapshot: null, error: 'Invalid cascadeId' };
    }

    const dbPath = path.join(conversationsDir, `${cascadeId}.db`);
    const signature = getFileSignature(dbPath);
    if (!signature) {
      return { ok: true, snapshot: null };
    }

    const cacheKey = `${conversationsDir}\0${cascadeId}`;
    const existing = cache.get(cacheKey);
    if (existing && existing.signature === signature) {
      touchLru(cacheKey, existing);
      return { ok: true, snapshot: existing.snapshot };
    }

    const DatabaseSync = await loadDatabaseSync();
    if (!DatabaseSync) {
      return { ok: false, snapshot: null, error: 'node:sqlite unavailable' };
    }

    let db: SqliteDatabaseLike | null = null;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true, timeout: 1_000 });

      const sealedAcc = existing
        ? cloneTelemetryAccumulator(existing.sealedAcc)
        : createTelemetryAccumulator();
      let sealedMaxIdx = existing ? existing.sealedMaxIdx : -1;

      // Read only rows beyond sealedMaxIdx so prior turns are never re-parsed.
      const genRows = db
        .prepare('SELECT idx, data FROM gen_metadata WHERE idx > ? ORDER BY idx ASC')
        .all(sealedMaxIdx);

      // Seal all rows except the very latest row (which Antigravity may rewrite in-place).
      const tailIndex = genRows.length - 1;
      for (let i = 0; i < tailIndex; i += 1) {
        const row = genRows[i];
        const idx = typeof row.idx === 'number' ? row.idx : Number(row.idx);
        const bytes = toUint8Array(row.data);
        if (bytes && Number.isFinite(idx)) {
          const parsed = parseGenMetadataBlob(bytes, idx);
          if (parsed) ingestGenMetadataRow(sealedAcc, parsed);
          if (idx > sealedMaxIdx) sealedMaxIdx = idx;
        }
      }

      const workingAcc = cloneTelemetryAccumulator(sealedAcc);
      if (tailIndex >= 0) {
        const lastRow = genRows[tailIndex];
        const idx = typeof lastRow.idx === 'number' ? lastRow.idx : Number(lastRow.idx);
        const bytes = toUint8Array(lastRow.data);
        if (bytes && Number.isFinite(idx)) {
          const parsed = parseGenMetadataBlob(bytes, idx);
          if (parsed) ingestGenMetadataRow(workingAcc, parsed);
        }
      }

      let startedAtMs = existing?.startedAtMs ?? null;
      let startedAtChecked = existing?.startedAtChecked ?? false;
      if (!startedAtChecked) {
        try {
          const firstStep = db.prepare('SELECT metadata FROM steps ORDER BY idx ASC LIMIT 1').get();
          const metaBytes = firstStep ? toUint8Array(firstStep.metadata) : null;
          startedAtMs = metaBytes ? parseStepMetadataTimestampMs(metaBytes) : null;
          startedAtChecked = true;
        } catch {
          startedAtChecked = true;
        }
      }

      let lastUserStepIdx = existing?.lastUserStepIdx ?? -1;
      let lastUserInputMs = existing?.lastUserInputMs ?? null;
      let lastUserMessage = existing?.lastUserMessage ?? '';
      try {
        const userStep = db
          .prepare(
            'SELECT idx, metadata, step_payload FROM steps WHERE step_type = ? ORDER BY idx DESC LIMIT 1'
          )
          .get(USER_INPUT_STEP_TYPE);
        if (userStep) {
          const uIdx = typeof userStep.idx === 'number' ? userStep.idx : Number(userStep.idx);
          if (Number.isFinite(uIdx) && uIdx !== lastUserStepIdx) {
            lastUserStepIdx = uIdx;
            const metaBytes = toUint8Array(userStep.metadata);
            const payloadBytes = toUint8Array(userStep.step_payload);
            lastUserInputMs = metaBytes ? parseStepMetadataTimestampMs(metaBytes) : lastUserInputMs;
            const parsedMsg = payloadBytes ? parseUserStepPayload(payloadBytes) : '';
            if (parsedMsg) lastUserMessage = parsedMsg;
          }
        }
      } catch {
        // Ignore missing steps table on partial/corrupted DBs.
      }

      const snapshot = finalizeTelemetrySnapshot(workingAcc, {
        cascadeId,
        source: 'sqlite',
        startedAtMs,
        lastUserInputMs,
        lastUserMessage,
      });

      touchLru(cacheKey, {
        signature,
        sealedAcc,
        sealedMaxIdx,
        startedAtMs,
        startedAtChecked,
        lastUserStepIdx,
        lastUserInputMs,
        lastUserMessage,
        snapshot,
      });

      return { ok: true, snapshot };
    } catch (err) {
      return {
        ok: false,
        snapshot: existing?.snapshot ?? null,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      try {
        db?.close();
      } catch {
        // Ignore close errors.
      }
    }
  };

  return {
    read,
    clear: () => {
      cache.clear();
    },
  };
}
