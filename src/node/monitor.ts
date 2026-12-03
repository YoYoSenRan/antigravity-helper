import fs from 'node:fs';
import path from 'node:path';
import {
  aggregateMonitorOverview,
  annotateConversationCacheDrops,
  buildSortedEventIndex,
  computeSafeMonitorTps,
  MONITOR_MAX_SANE_STREAM_SEC,
  MONITOR_MAX_SANE_TTFT_SEC,
  normalizeMonitorModelName,
  queryMonitorRequests,
  type FlattenedEventRef,
  type MonitorConversationRecord,
  type MonitorOverviewRequest,
  type MonitorOverviewResponse,
  type MonitorRequestsQuery,
  type MonitorRequestsResponse,
  type MonitorStoredEvent,
} from '../shared/monitor.ts';
import {
  estimateRowCostUsd,
  parseGenMetadataBlob,
  parseParentReferenceBlob,
  parseStepMetadataTimestampMs,
  parseTrajectoryMetadataBlob,
  parseUserStepPayload,
  type ParsedParentReference,
} from '../shared/telemetry.ts';

const UUID_DB_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.db$/i;
const CACHE_SCHEMA_VERSION = 2;
const MAX_CACHE_FILE_BYTES = 32 * 1024 * 1024;
const USER_INPUT_STEP_TYPE = 14;
const MAX_FALLBACK_TITLE_LEN = 48;
/** Avoid re-statting all DB files on rapid keystrokes/pagination; manual refresh passes force=true. */
const AUTO_STAT_TTL_MS = 2_000;

interface SqliteStatementLike {
  all(...params: unknown[]): Array<Record<string, unknown>>;
  get(...params: unknown[]): Record<string, unknown> | undefined;
  iterate(...params: unknown[]): IterableIterator<Record<string, unknown>>;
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

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

function toUint8Array(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return null;
}

function getDbFileSignature(dbPath: string): { signature: string; mtimeMs: number } | null {
  try {
    const dbStat = fs.statSync(dbPath);
    let walPart = '0:0';
    let latestMtime = dbStat.mtimeMs;
    try {
      const walStat = fs.statSync(`${dbPath}-wal`);
      walPart = `${Math.trunc(walStat.mtimeMs)}:${walStat.size}`;
      if (walStat.mtimeMs > latestMtime) latestMtime = walStat.mtimeMs;
    } catch {
      // WAL file may not exist when checkpointed.
    }
    return {
      signature: `${Math.trunc(dbStat.mtimeMs)}:${dbStat.size}:${walPart}`,
      mtimeMs: latestMtime,
    };
  } catch {
    return null;
  }
}

function computeForeignForkCutoff(
  refs: readonly ParsedParentReference[] | undefined,
  selfId: string,
  presentIds: ReadonlySet<string>
): number {
  if (!refs || refs.length === 0) return -1;
  let cutoff = -1;
  for (const ref of refs) {
    if (ref.refCascadeId !== selfId && presentIds.has(ref.refCascadeId)) {
      if (ref.forkStepIdx > cutoff) cutoff = ref.forkStepIdx;
    }
  }
  return cutoff;
}

function lookupTimestampAtStep(
  stepTimes: ReadonlyArray<readonly [number, number]>,
  stepIdx: number,
  fallbackMs: number
): number {
  if (stepTimes.length === 0) return fallbackMs;
  if (stepIdx < 0) return stepTimes[0][1];
  let lo = 0;
  let hi = stepTimes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (stepTimes[mid][0] <= stepIdx) lo = mid + 1;
    else hi = mid;
  }
  return stepTimes[Math.max(0, lo - 1)][1];
}

function sanitizeTitle(raw: string): string {
  const singleLine = String(raw || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!singleLine) return '';
  if (singleLine.length <= MAX_FALLBACK_TITLE_LEN) return singleLine;
  return `${singleLine.slice(0, MAX_FALLBACK_TITLE_LEN - 1).trimEnd()}…`;
}

function parseConversationForMonitor(
  DatabaseSync: DatabaseSyncCtor,
  dbPath: string,
  cascadeId: string,
  signature: string,
  mtimeMs: number,
  presentIds: ReadonlySet<string>
): MonitorConversationRecord | null {
  let db: SqliteDatabaseLike | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: 1_000 });
    const tableRows = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
    const tables = new Set(tableRows.map((r) => String(r.name || '')));

    const parentRefs: ParsedParentReference[] = [];
    if (tables.has('parent_references')) {
      for (const row of db.prepare('SELECT data FROM parent_references ORDER BY rowid').iterate()) {
        const bytes = toUint8Array(row.data);
        if (!bytes) continue;
        const parsed = parseParentReferenceBlob(bytes);
        if (parsed) parentRefs.push(parsed);
      }
    }
    const dedupCutoffStepIdx = computeForeignForkCutoff(parentRefs, cascadeId, presentIds);

    let createdAtMs = Math.round(mtimeMs);
    let parentCascadeId = '';
    let rootCascadeId = '';
    let subagentKind = 0;

    if (tables.has('trajectory_metadata_blob')) {
      const metaRow = db.prepare('SELECT data FROM trajectory_metadata_blob LIMIT 1').get();
      const metaBytes = metaRow ? toUint8Array(metaRow.data) : null;
      if (metaBytes) {
        const meta = parseTrajectoryMetadataBlob(metaBytes);
        if (meta.createdAtMs !== null && meta.createdAtMs > 0) {
          createdAtMs = meta.createdAtMs;
        }
        parentCascadeId = meta.parentCascadeId;
        rootCascadeId = meta.rootCascadeId;
        subagentKind = meta.subagentKind;
      }
    }

    const isSubagent = Boolean(
      subagentKind > 0 ||
        (parentCascadeId && parentCascadeId !== cascadeId) ||
        (rootCascadeId && rootCascadeId !== cascadeId)
    );

    let fallbackTitle = '';
    const stepTimes: Array<[number, number]> = [];
    let lastActiveMs = 0;

    if (tables.has('steps')) {
      try {
        const firstUserRow = db
          .prepare(
            'SELECT step_payload FROM steps WHERE step_type = ? AND step_payload IS NOT NULL ORDER BY idx ASC LIMIT 1'
          )
          .get(USER_INPUT_STEP_TYPE);
        if (firstUserRow) {
          const payloadBytes = toUint8Array(firstUserRow.step_payload);
          if (payloadBytes) {
            fallbackTitle = sanitizeTitle(parseUserStepPayload(payloadBytes));
          }
        }
      } catch {
        // Optional title extraction must never block telemetry indexing.
      }

      const stmt = db.prepare(
        'SELECT idx, step_type, metadata FROM steps WHERE step_type IN (14, 15, 101, 132) AND metadata IS NOT NULL AND idx > ? ORDER BY idx ASC'
      );
      for (const row of stmt.iterate(dedupCutoffStepIdx)) {
        const idx = typeof row.idx === 'number' ? row.idx : Number(row.idx);
        const stepType = typeof row.step_type === 'number' ? row.step_type : Number(row.step_type);
        const metaBytes = toUint8Array(row.metadata);
        if (!metaBytes || !Number.isFinite(idx)) continue;
        const ms = parseStepMetadataTimestampMs(metaBytes);
        if (ms !== null && ms > 0) {
          if (stepType === 15) {
            stepTimes.push([idx, ms]);
          }
          if (ms > lastActiveMs) lastActiveMs = ms;
        }
      }
    }

    const events: MonitorStoredEvent[] = [];
    const seenKeys = new Set<string>();

    if (tables.has('gen_metadata')) {
      const gmStmt = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx ASC');
      for (const row of gmStmt.iterate()) {
        const idx = typeof row.idx === 'number' ? row.idx : Number(row.idx);
        const bytes = toUint8Array(row.data);
        if (!bytes || !Number.isFinite(idx)) continue;
        const parsed = parseGenMetadataBlob(bytes, idx);
        if (!parsed) continue;
        if (parsed.maxStepIdx >= 0 && parsed.maxStepIdx <= dedupCutoffStepIdx) continue;
        if (parsed.dedupKey) {
          if (seenKeys.has(parsed.dedupKey)) continue;
          seenKeys.add(parsed.dedupKey);
        }

        const totalTokens =
          parsed.inputTokens +
          parsed.outputTokens +
          parsed.cacheReadTokens +
          parsed.cacheWriteTokens;
        if (totalTokens <= 0 && !parsed.hasError) continue;

        const ts = lookupTimestampAtStep(stepTimes, parsed.maxStepIdx, createdAtMs);
        if (ts > lastActiveMs) lastActiveMs = ts;

        const model = normalizeMonitorModelName(parsed.modelLabel, parsed.modelId);
        const costInfo = estimateRowCostUsd(parsed);
        const validTtftSec =
          parsed.ttftSec !== null &&
          Number.isFinite(parsed.ttftSec) &&
          parsed.ttftSec >= 0 &&
          parsed.ttftSec <= MONITOR_MAX_SANE_TTFT_SEC
            ? Math.round(parsed.ttftSec * 100) / 100
            : null;
        const validStreamSec =
          parsed.streamSec !== null &&
          Number.isFinite(parsed.streamSec) &&
          parsed.streamSec > 0 &&
          parsed.streamSec <= MONITOR_MAX_SANE_STREAM_SEC
            ? Math.round(parsed.streamSec * 100) / 100
            : null;
        const tps = computeSafeMonitorTps(parsed.outputTokens, validStreamSec);

        events.push({
          genIdx: idx,
          stepIdx: parsed.maxStepIdx >= 0 ? parsed.maxStepIdx : idx,
          ts,
          modelId: parsed.modelId,
          model,
          input: parsed.inputTokens,
          output: parsed.outputTokens,
          responseOutput: parsed.responseOutputTokens,
          thinkingOutput: parsed.thinkingOutputTokens,
          cacheRead: parsed.cacheReadTokens,
          cacheWrite: parsed.cacheWriteTokens,
          hitRate: null,
          prevHitRate: null,
          cacheDrop: false,
          tps,
          ttftSec: validTtftSec,
          streamSec: validStreamSec,
          costUsd: costInfo ? Math.round(costInfo.costUsd * 10_000) / 10_000 : null,
          costEstimated: costInfo ? costInfo.estimated : false,
          longContext: costInfo ? costInfo.longContext : false,
          hasError: parsed.hasError,
        });
      }
    }

    annotateConversationCacheDrops(events);

    return {
      cascadeId,
      signature,
      dedupCutoffStepIdx,
      parentRefs: parentRefs.length > 0 ? parentRefs : undefined,
      createdAtMs,
      lastActiveMs: lastActiveMs || createdAtMs,
      fallbackTitle,
      isSubagent,
      events,
    };
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore SQLite close errors.
    }
  }
}

interface DiskCacheEnvelope {
  schemaVersion: number;
  updatedAtMs: number;
  records: Record<string, MonitorConversationRecord>;
}

function loadDiskCache(cacheFile: string): Map<string, MonitorConversationRecord> {
  const out = new Map<string, MonitorConversationRecord>();
  if (!cacheFile) return out;
  try {
    const stat = fs.statSync(cacheFile);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_CACHE_FILE_BYTES) return out;
    const raw = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as Partial<DiskCacheEnvelope>;
    if (
      !raw ||
      raw.schemaVersion !== CACHE_SCHEMA_VERSION ||
      !raw.records ||
      typeof raw.records !== 'object'
    ) {
      return out;
    }
    for (const [id, rec] of Object.entries(raw.records)) {
      if (
        rec &&
        typeof rec === 'object' &&
        typeof rec.cascadeId === 'string' &&
        typeof rec.signature === 'string' &&
        Array.isArray(rec.events)
      ) {
        out.set(id.toLowerCase(), rec);
      }
    }
  } catch {
    // Missing or corrupt cache is safely rebuilt.
  }
  return out;
}

function saveDiskCache(cacheFile: string, records: Map<string, MonitorConversationRecord>): void {
  if (!cacheFile) return;
  const tmpPath = `${cacheFile}.tmp.${process.pid}.${Date.now()}`;
  try {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    const payload: DiskCacheEnvelope = {
      schemaVersion: CACHE_SCHEMA_VERSION,
      updatedAtMs: Date.now(),
      records: Object.fromEntries(records),
    };
    const serialized = JSON.stringify(payload);
    if (serialized.length > MAX_CACHE_FILE_BYTES) return;
    fs.writeFileSync(tmpPath, serialized, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, cacheFile);
  } catch {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    // Ignore transient disk write failures; in-memory index stays valid.
  }
}

export interface MonitorDataReader {
  queryRequests(
    query: (MonitorRequestsQuery & { force?: boolean }) | undefined,
    conversationsDir: string,
    cacheFile?: string,
    nowMs?: number
  ): Promise<MonitorRequestsResponse>;
  getOverview(
    req: (MonitorOverviewRequest & { force?: boolean }) | undefined,
    conversationsDir: string,
    cacheFile?: string,
    nowMs?: number
  ): Promise<MonitorOverviewResponse>;
  clear(): void;
}

const FAILED_DB_RETRY_COOLDOWN_MS = 60_000;

/**
 * Creates a read-only SQLite monitor indexer with per-DB signature caching, disk persistence,
 * cooperative event-loop yielding, single-flight deduplication, and lazy sorted event indexing.
 */
export function createMonitorDataReader(): MonitorDataReader {
  let cacheKeyDir = '';
  let cacheLoaded = false;
  let lastStatAtMs = 0;
  let records = new Map<string, MonitorConversationRecord>();
  let failedSignatures = new Map<string, { signature: string; failedAtMs: number }>();
  let sortedIndex: FlattenedEventRef[] | null = null;
  let recordListCache: MonitorConversationRecord[] | null = null;
  let inflightRefresh: Promise<{ ok: boolean; error?: string }> | null = null;

  const invalidateDerived = () => {
    sortedIndex = null;
    recordListCache = null;
  };

  const getDerived = (): {
    list: MonitorConversationRecord[];
    index: FlattenedEventRef[];
  } => {
    if (!recordListCache) {
      recordListCache = [...records.values()];
    }
    if (!sortedIndex) {
      sortedIndex = buildSortedEventIndex(recordListCache);
    }
    return { list: recordListCache, index: sortedIndex };
  };

  const ensureRefreshed = async (
    conversationsDir: string,
    cacheFile?: string,
    force = false,
    nowMs = Date.now()
  ): Promise<{ ok: boolean; error?: string }> => {
    if (cacheKeyDir !== conversationsDir) {
      cacheKeyDir = conversationsDir;
      cacheLoaded = false;
      lastStatAtMs = 0;
      records = new Map();
      failedSignatures = new Map();
      invalidateDerived();
    }
    if (!cacheLoaded) {
      records = cacheFile ? loadDiskCache(cacheFile) : new Map();
      cacheLoaded = true;
      invalidateDerived();
    }

    if (!force && lastStatAtMs > 0 && nowMs - lastStatAtMs < AUTO_STAT_TTL_MS) {
      return { ok: true };
    }

    if (inflightRefresh) {
      return inflightRefresh;
    }

    const run = (async (): Promise<{ ok: boolean; error?: string }> => {
      let entries: string[] = [];
      try {
        entries = fs.readdirSync(conversationsDir);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === 'ENOENT' || code === 'ENOTDIR') {
          failedSignatures.clear();
          if (records.size > 0) {
            records.clear();
            invalidateDerived();
            if (cacheFile) saveDiskCache(cacheFile, records);
          }
          lastStatAtMs = Date.now();
          return { ok: true };
        }
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }

      const dbFiles: Array<{ cascadeId: string; dbPath: string }> = [];
      const presentIds = new Set<string>();
      for (const name of entries) {
        const match = name.match(UUID_DB_RE);
        if (!match) continue;
        const cascadeId = match[1].toLowerCase();
        presentIds.add(cascadeId);
        dbFiles.push({ cascadeId, dbPath: path.join(conversationsDir, name) });
      }

      let dirty = false;

      for (const cachedId of [...records.keys()]) {
        if (!presentIds.has(cachedId)) {
          records.delete(cachedId);
          dirty = true;
        }
      }
      for (const failedId of [...failedSignatures.keys()]) {
        if (!presentIds.has(failedId)) {
          failedSignatures.delete(failedId);
        }
      }

      const scanNowMs = Date.now();
      const toParse: Array<{ cascadeId: string; dbPath: string; signature: string; mtimeMs: number }> = [];
      for (const item of dbFiles) {
        const sigInfo = getDbFileSignature(item.dbPath);
        if (!sigInfo) continue;
        if (!force) {
          const failed = failedSignatures.get(item.cascadeId);
          if (
            failed &&
            failed.signature === sigInfo.signature &&
            scanNowMs - failed.failedAtMs < FAILED_DB_RETRY_COOLDOWN_MS
          ) {
            continue;
          }
        }
        const cached = records.get(item.cascadeId);
        const expectedCutoff = cached
          ? computeForeignForkCutoff(cached.parentRefs, item.cascadeId, presentIds)
          : -1;
        if (
          !cached ||
          cached.signature !== sigInfo.signature ||
          cached.dedupCutoffStepIdx !== expectedCutoff
        ) {
          toParse.push({
            cascadeId: item.cascadeId,
            dbPath: item.dbPath,
            signature: sigInfo.signature,
            mtimeMs: sigInfo.mtimeMs,
          });
        }
      }

      if (toParse.length > 0) {
        const DatabaseSync = await loadDatabaseSync();
        if (!DatabaseSync) {
          return { ok: false, error: 'node:sqlite unavailable' };
        }
        toParse.sort((a, b) => b.mtimeMs - a.mtimeMs);
        for (const item of toParse) {
          const parsed = parseConversationForMonitor(
            DatabaseSync,
            item.dbPath,
            item.cascadeId,
            item.signature,
            item.mtimeMs,
            presentIds
          );
          if (parsed) {
            failedSignatures.delete(item.cascadeId);
            records.set(item.cascadeId, parsed);
            dirty = true;
          } else {
            failedSignatures.set(item.cascadeId, {
              signature: item.signature,
              failedAtMs: Date.now(),
            });
          }
          if (toParse.length > 1) {
            await yieldEventLoop();
          }
        }
      }

      if (dirty) {
        invalidateDerived();
        if (cacheFile) saveDiskCache(cacheFile, records);
      }
      lastStatAtMs = Date.now();
      return { ok: true };
    })();

    inflightRefresh = run;
    try {
      return await run;
    } finally {
      if (inflightRefresh === run) {
        inflightRefresh = null;
      }
    }
  };

  return {
    async queryRequests(
      query: (MonitorRequestsQuery & { force?: boolean }) | undefined,
      conversationsDir: string,
      cacheFile?: string,
      nowMs = Date.now()
    ): Promise<MonitorRequestsResponse> {
      const refresh = await ensureRefreshed(
        conversationsDir,
        cacheFile,
        Boolean(query?.force),
        nowMs
      );
      if (!refresh.ok) {
        return { ok: false, snapshot: null, error: refresh.error };
      }
      const { list, index } = getDerived();
      const snapshot = queryMonitorRequests(list, index, query, nowMs);
      return { ok: true, snapshot };
    },

    async getOverview(
      req: (MonitorOverviewRequest & { force?: boolean }) | undefined,
      conversationsDir: string,
      cacheFile?: string,
      nowMs = Date.now()
    ): Promise<MonitorOverviewResponse> {
      const refresh = await ensureRefreshed(
        conversationsDir,
        cacheFile,
        Boolean(req?.force),
        nowMs
      );
      if (!refresh.ok) {
        return { ok: false, snapshot: null, error: refresh.error };
      }
      const { list, index } = getDerived();
      const snapshot = aggregateMonitorOverview(list, index, req?.range, nowMs);
      return { ok: true, snapshot };
    },

    clear() {
      records.clear();
      failedSignatures.clear();
      cacheLoaded = false;
      cacheKeyDir = '';
      lastStatAtMs = 0;
      invalidateDerived();
    },
  };
}
