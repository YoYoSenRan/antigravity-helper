import fs from 'node:fs';
import path from 'node:path';
import {
  aggregateHomeAnalytics,
  formatLocalDayKey,
  HOME_MODEL_HEALTH_SLOTS,
  MAX_SINGLE_CALL_DUR_SEC,
  mergeActiveSpans,
  normalizeHomeModelName,
  normalizeHomeProjectId,
  normalizeHomeRange,
  type CachedDayBucket,
  type ConversationAnalyticsRecord,
  type HomeAnalyticsRequest,
  type HomeAnalyticsResponse,
} from '../shared/home.ts';
import {
  parseGenMetadataBlob,
  parseParentReferenceBlob,
  parseStepMetadataTimestampMs,
  parseTrajectoryMetadataBlob,
  type ParsedParentReference,
} from '../shared/telemetry.ts';

const UUID_DB_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.db$/i;
const CACHE_SCHEMA_VERSION = 2;
const MAX_CACHE_FILE_BYTES = 32 * 1024 * 1024;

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

function parseConversationDb(
  DatabaseSync: DatabaseSyncCtor,
  dbPath: string,
  cascadeId: string,
  signature: string,
  mtimeMs: number,
  presentIds: ReadonlySet<string>
): ConversationAnalyticsRecord | null {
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
    let projectId = '';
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
        projectId = meta.projectId;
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

    const stepTimes: Array<[number, number]> = [];
    const rawSpans: Array<[number, number]> = [];
    let lastActiveMs = 0;

    if (tables.has('steps')) {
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
          const sec = ms / 1000;
          rawSpans.push([sec, sec]);
          if (ms > lastActiveMs) lastActiveMs = ms;
        }
      }
    }

    const days: Record<string, CachedDayBucket> = Object.create(null);
    const seenKeys = new Set<string>();
    const rawModelCalls = new Map<string, Array<[number, 0 | 1]>>();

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
        const ttft = parsed.ttftSec !== null && parsed.ttftSec >= 0 ? parsed.ttftSec : 0;
        const stream = parsed.streamSec !== null && parsed.streamSec >= 0 ? parsed.streamSec : 0;
        const durSec = Math.min(MAX_SINGLE_CALL_DUR_SEC, ttft + stream);
        if (totalTokens <= 0 && durSec <= 0 && !parsed.hasError) continue;

        const ms = lookupTimestampAtStep(stepTimes, parsed.maxStepIdx, createdAtMs);
        if (ms > lastActiveMs) lastActiveMs = ms;
        const startSec = ms / 1000;
        rawSpans.push([startSec, startSec + durSec]);

        const dayKey = formatLocalDayKey(ms);
        const hourKey = String(new Date(ms).getHours());
        const modelName = normalizeHomeModelName(parsed.modelLabel, parsed.modelId);
        const errInc = parsed.hasError ? 1 : 0;

        let day = days[dayKey];
        if (!day) {
          day = {
            tokens: 0,
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            calls: 0,
            errors: 0,
            hours: Object.create(null),
            models: Object.create(null),
          };
          days[dayKey] = day;
        }
        day.tokens += totalTokens;
        day.input += parsed.inputTokens;
        day.output += parsed.outputTokens;
        day.cacheRead += parsed.cacheReadTokens;
        day.cacheWrite += parsed.cacheWriteTokens;
        day.calls += 1;
        day.errors += errInc;

        let hb = day.hours[hourKey];
        if (!hb) {
          hb = { tokens: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, calls: 0 };
          day.hours[hourKey] = hb;
        }
        hb.tokens += totalTokens;
        hb.input += parsed.inputTokens;
        hb.output += parsed.outputTokens;
        hb.cacheRead += parsed.cacheReadTokens;
        hb.cacheWrite += parsed.cacheWriteTokens;
        hb.calls += 1;

        let mb = day.models[modelName];
        if (!mb) {
          mb = {
            tokens: 0,
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            calls: 0,
            errors: 0,
            durSec: 0,
          };
          day.models[modelName] = mb;
        }
        mb.tokens += totalTokens;
        mb.input += parsed.inputTokens;
        mb.output += parsed.outputTokens;
        mb.cacheRead += parsed.cacheReadTokens;
        mb.cacheWrite += parsed.cacheWriteTokens;
        mb.calls += 1;
        mb.errors += errInc;
        mb.durSec += durSec;

        let callEvents = rawModelCalls.get(modelName);
        if (!callEvents) {
          callEvents = [];
          rawModelCalls.set(modelName, callEvents);
        }
        callEvents.push([Math.round(startSec), parsed.hasError ? 0 : 1]);
      }
    }

    const recentModelCalls: Record<string, Array<[number, 0 | 1]>> = Object.create(null);
    for (const [mName, events] of rawModelCalls) {
      if (events.length === 0) continue;
      events.sort((a, b) => a[0] - b[0]);
      recentModelCalls[mName] = events.slice(-HOME_MODEL_HEALTH_SLOTS);
    }

    const activeSpans = mergeActiveSpans(rawSpans);
    return {
      cascadeId,
      signature,
      projectId: normalizeHomeProjectId(projectId),
      isSubagent,
      parentCascadeId: parentCascadeId === cascadeId ? '' : parentCascadeId,
      rootCascadeId: rootCascadeId === cascadeId ? '' : rootCascadeId,
      dedupCutoffStepIdx,
      parentRefs: parentRefs.length > 0 ? parentRefs : undefined,
      createdAtMs,
      lastActiveMs: lastActiveMs || createdAtMs,
      days,
      activeSpans,
      recentModelCalls,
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
  records: Record<string, ConversationAnalyticsRecord>;
}

function loadDiskCache(cacheFile: string): Map<string, ConversationAnalyticsRecord> {
  const out = new Map<string, ConversationAnalyticsRecord>();
  if (!cacheFile) return out;
  try {
    const stat = fs.statSync(cacheFile);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_CACHE_FILE_BYTES) return out;
    const raw = JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as Partial<DiskCacheEnvelope>;
    if (!raw || raw.schemaVersion !== CACHE_SCHEMA_VERSION || !raw.records || typeof raw.records !== 'object') {
      return out;
    }
    for (const [id, rec] of Object.entries(raw.records)) {
      if (
        rec &&
        typeof rec === 'object' &&
        typeof rec.cascadeId === 'string' &&
        typeof rec.signature === 'string' &&
        rec.days &&
        typeof rec.days === 'object' &&
        Array.isArray(rec.activeSpans)
      ) {
        out.set(id.toLowerCase(), rec);
      }
    }
  } catch {
    // Missing or malformed cache is safely rebuilt.
  }
  return out;
}

function saveDiskCache(cacheFile: string, records: Map<string, ConversationAnalyticsRecord>): void {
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
    // Ignore read-only or transient filesystem errors; in-memory cache remains valid.
  }
}

export interface HomeAnalyticsReader {
  getHome(
    req: HomeAnalyticsRequest | undefined,
    conversationsDir: string,
    cacheFile?: string,
    nowMs?: number
  ): Promise<HomeAnalyticsResponse>;
  clear(): void;
}

const FAILED_DB_RETRY_COOLDOWN_MS = 60_000;

/**
 * Creates a read-only local SQLite home-intensity aggregator with persistent per-file incremental caching
 * and single-flight refresh protection.
 */
export function createHomeAnalyticsReader(): HomeAnalyticsReader {
  let cacheKeyDir = '';
  let cacheLoaded = false;
  let records = new Map<string, ConversationAnalyticsRecord>();
  let failedSignatures = new Map<string, { signature: string; failedAtMs: number }>();
  let inflightRefresh: Promise<{ ok: boolean; error?: string }> | null = null;

  const ensureRefreshed = async (
    conversationsDir: string,
    cacheFile?: string
  ): Promise<{ ok: boolean; error?: string }> => {
    if (cacheKeyDir !== conversationsDir) {
      cacheKeyDir = conversationsDir;
      cacheLoaded = false;
      records = new Map();
      failedSignatures = new Map();
    }
    if (!cacheLoaded) {
      records = cacheFile ? loadDiskCache(cacheFile) : new Map();
      cacheLoaded = true;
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
            if (cacheFile) saveDiskCache(cacheFile, records);
          }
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

      // Prune deleted conversations from cache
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
      // Identify stale or newly-added DB files (including fork-cutoff changes when parent DBs appear/disappear)
      const toParse: Array<{ cascadeId: string; dbPath: string; signature: string; mtimeMs: number }> = [];
      for (const item of dbFiles) {
        const sigInfo = getDbFileSignature(item.dbPath);
        if (!sigInfo) continue;
        const failed = failedSignatures.get(item.cascadeId);
        if (
          failed &&
          failed.signature === sigInfo.signature &&
          scanNowMs - failed.failedAtMs < FAILED_DB_RETRY_COOLDOWN_MS
        ) {
          continue;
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
        // Parse newest conversations first
        toParse.sort((a, b) => b.mtimeMs - a.mtimeMs);
        for (const item of toParse) {
          const parsed = parseConversationDb(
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

      if (dirty && cacheFile) {
        saveDiskCache(cacheFile, records);
      }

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
    async getHome(
      req: HomeAnalyticsRequest | undefined,
      conversationsDir: string,
      cacheFile?: string,
      nowMs = Date.now()
    ): Promise<HomeAnalyticsResponse> {
      const refresh = await ensureRefreshed(conversationsDir, cacheFile);
      if (!refresh.ok) {
        return { ok: false, snapshot: null, error: refresh.error };
      }
      const range = normalizeHomeRange(req?.range);
      const projectId =
        typeof req?.projectId === 'string' && req.projectId.trim() ? req.projectId.trim() : 'all';
      const snapshot = aggregateHomeAnalytics([...records.values()], {
        range,
        projectId,
        nowMs,
      });
      return { ok: true, snapshot };
    },
    clear() {
      records.clear();
      failedSignatures.clear();
      cacheLoaded = false;
      cacheKeyDir = '';
    },
  };
}
