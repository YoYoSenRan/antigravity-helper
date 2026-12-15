import fs from 'node:fs';
import path from 'node:path';
import {
  closeLocalWritableDb,
  getSqliteFileStatInfoAsync,
  loadDatabaseSync,
  openLocalWritableDb,
  type DatabaseSyncCtor,
} from '../core/sqlite.ts';
import {
  initUsageStoreSchema,
  LOCAL_USAGE_DB_PRAGMAS,
  readAllCursorMeta,
  resolveUsageCacheDbTarget,
  UUID_DB_RE,
  type CursorMetaRow,
  type LocalSqliteDb,
} from './schema.ts';
import {
  computeForeignForkCutoff,
  readDirSignatureAsync,
  recomputeResolvedProjectAndSessionKeys,
  syncSingleConversationDb,
} from './sync.ts';

const FAILED_DB_RETRY_COOLDOWN_MS = 60_000;
const AUTO_STAT_TTL_MS = 2_000;
const BACKGROUND_REFRESH_STALE_MS = 60_000;
const DEFAULT_IDLE_EVICT_MS = 5 * 60_000;

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    setImmediate(resolve);
  });
}

export interface UsageDbEngineOptions {
  idleEvictMs?: number;
  legacyJsonFiles?: readonly string[];
}

export interface UsageDbRefreshResult {
  ok: boolean;
  db?: LocalSqliteDb;
  error?: string;
}

export interface UsageDbFastReadResult {
  ok: boolean;
  db?: LocalSqliteDb;
  hasData?: boolean;
  stale?: boolean;
  error?: string;
}

export interface UsageDbEngine {
  ensureRefreshed(
    conversationsDir: string,
    cacheFile: string | undefined,
    force: boolean
  ): Promise<UsageDbRefreshResult>;
  openForFastRead(
    conversationsDir: string,
    cacheFile: string | undefined
  ): Promise<UsageDbFastReadResult>;
  clear(): void;
  close(): void;
}

/**
 * Manages the shared local SQLite incremental usage database lifecycle, idle eviction,
 * legacy JSON cleanup, and single-flight host DB cursor synchronization.
 */
export function createUsageDbEngine(options?: UsageDbEngineOptions): UsageDbEngine {
  const idleEvictMs =
    typeof options?.idleEvictMs === 'number' && options.idleEvictMs >= 0
      ? options.idleEvictMs
      : DEFAULT_IDLE_EVICT_MS;
  const configuredLegacyFiles = options?.legacyJsonFiles ?? [];

  let activeDb: LocalSqliteDb | null = null;
  let activeDbPath = '';
  let activeConvDir = '';
  let lastStatAtMs = 0;
  let lastDirSig: string | null = null;
  let failedSignatures = new Map<string, { signature: string; failedAtMs: number }>();
  let inflightRefresh: Promise<{ ok: boolean; error?: string }> | null = null;
  let inflightOpen: {
    dbPath: string;
    promise: Promise<{ db: LocalSqliteDb | null; DatabaseSync: DatabaseSyncCtor | null; error?: string }>;
  } | null = null;
  let idleEvictTimer: ReturnType<typeof setTimeout> | null = null;
  const cleanedLegacyFiles = new Set<string>();

  const clearIdleTimer = () => {
    if (idleEvictTimer) {
      clearTimeout(idleEvictTimer);
      idleEvictTimer = null;
    }
  };

  const closeActiveDb = () => {
    if (!activeDb) return;
    const db = activeDb;
    activeDb = null;
    closeLocalWritableDb(db);
  };

  const touchIdleEviction = () => {
    clearIdleTimer();
    if (idleEvictMs <= 0) return;
    idleEvictTimer = setTimeout(() => {
      idleEvictTimer = null;
      if (inflightRefresh) {
        touchIdleEviction();
        return;
      }
      closeActiveDb();
      failedSignatures.clear();
      lastStatAtMs = 0;
      lastDirSig = null;
    }, idleEvictMs);
    idleEvictTimer.unref?.();
  };

  const cleanupLegacyJsonFiles = async (files: readonly string[]): Promise<void> => {
    for (const file of files) {
      if (!file || cleanedLegacyFiles.has(file)) continue;
      cleanedLegacyFiles.add(file);
      try {
        await fs.promises.unlink(file);
      } catch {
        // Ignore ENOENT or permission errors; legacy files are purely optional derived caches.
      }
    }
  };

  let closeEpoch = 0;

  const ensureStoreOpen = async (
    dbPath: string
  ): Promise<{ db: LocalSqliteDb | null; DatabaseSync: DatabaseSyncCtor | null; error?: string }> => {
    while (inflightOpen) {
      if (inflightOpen.dbPath === dbPath) {
        return inflightOpen.promise;
      }
      await inflightOpen.promise.catch(() => {});
    }

    const runOpen = async (): Promise<{
      db: LocalSqliteDb | null;
      DatabaseSync: DatabaseSyncCtor | null;
      error?: string;
    }> => {
      const startEpoch = closeEpoch;
      const DatabaseSync = await loadDatabaseSync();
      if (closeEpoch !== startEpoch) {
        return { db: null, DatabaseSync: null, error: 'Usage store closed' };
      }
      if (!DatabaseSync) {
        return { db: null, DatabaseSync: null, error: 'node:sqlite unavailable' };
      }
      if (activeDb && activeDbPath === dbPath) {
        return { db: activeDb, DatabaseSync };
      }
      closeActiveDb();
      try {
        if (dbPath !== ':memory:') {
          await fs.promises.mkdir(path.dirname(dbPath), { recursive: true, mode: 0o700 });
          if (closeEpoch !== startEpoch) {
            return { db: null, DatabaseSync: null, error: 'Usage store closed' };
          }
        }
        if (activeDb && activeDbPath === dbPath) {
          return { db: activeDb, DatabaseSync };
        }
        closeActiveDb();
        const db = openLocalWritableDb(DatabaseSync, dbPath, {
          timeoutMs: 2_000,
          pragmas: LOCAL_USAGE_DB_PRAGMAS,
        });
        try {
          initUsageStoreSchema(db);
        } catch (err) {
          closeLocalWritableDb(db);
          throw err;
        }
        if (closeEpoch !== startEpoch) {
          closeLocalWritableDb(db);
          return { db: null, DatabaseSync: null, error: 'Usage store closed' };
        }
        activeDb = db;
        activeDbPath = dbPath;
        return { db, DatabaseSync };
      } catch (err) {
        return {
          db: null,
          DatabaseSync,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    };

    const promise = runOpen();
    inflightOpen = { dbPath, promise };
    try {
      return await promise;
    } finally {
      if (inflightOpen?.promise === promise) {
        inflightOpen = null;
      }
    }
  };

  const ensureRefreshed = async (
    conversationsDir: string,
    cacheFile: string | undefined,
    force: boolean
  ): Promise<UsageDbRefreshResult> => {
    touchIdleEviction();
    const { dbPath, legacyJsonFiles } = resolveUsageCacheDbTarget(cacheFile, configuredLegacyFiles);

    if (activeConvDir !== conversationsDir || activeDbPath !== dbPath) {
      activeConvDir = conversationsDir;
      lastStatAtMs = 0;
      lastDirSig = null;
      failedSignatures.clear();
      if (activeDbPath !== dbPath) {
        closeActiveDb();
      }
    }

    const opened = await ensureStoreOpen(dbPath);
    if (!opened.db || !opened.DatabaseSync) {
      return { ok: false, error: opened.error || 'node:sqlite unavailable' };
    }

    if (!force && lastStatAtMs > 0 && Date.now() - lastStatAtMs < AUTO_STAT_TTL_MS) {
      const curDirSig = await readDirSignatureAsync(conversationsDir);
      if (curDirSig !== null && curDirSig === lastDirSig) {
        return { ok: true, db: opened.db };
      }
    }

    if (inflightRefresh) {
      const res = await inflightRefresh;
      return res.ok && activeDb ? { ok: true, db: activeDb } : { ok: false, error: res.error };
    }

    const storeDb = opened.db;
    const DatabaseSync = opened.DatabaseSync;

    const run = (async (): Promise<{ ok: boolean; error?: string }> => {
      let entries: string[] = [];
      try {
        entries = await fs.promises.readdir(conversationsDir);
      } catch (err) {
        if (activeDb !== storeDb) return { ok: false, error: 'Usage store closed' };
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === 'ENOENT' || code === 'ENOTDIR') {
          failedSignatures.clear();
          storeDb.exec(
            'BEGIN; DELETE FROM usage_events; DELETE FROM conv_active_spans; DELETE FROM file_cursors; DELETE FROM quota_state; DELETE FROM quota_segments; COMMIT;'
          );
          try {
            storeDb.exec('PRAGMA wal_checkpoint(PASSIVE); PRAGMA shrink_memory;');
          } catch {}
          lastStatAtMs = Date.now();
          lastDirSig = null;
          if (dbPath !== ':memory:' && legacyJsonFiles.length > 0) {
            await cleanupLegacyJsonFiles(legacyJsonFiles);
          }
          return { ok: true };
        }
        return {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
      if (activeDb !== storeDb) return { ok: false, error: 'Usage store closed' };

      const dbFiles: Array<{ cascadeId: string; dbPath: string; name: string }> = [];
      const presentIds = new Set<string>();
      const walNames = new Set<string>();
      for (const name of entries) {
        if (name.endsWith('-wal')) {
          walNames.add(name);
          continue;
        }
        const match = name.match(UUID_DB_RE);
        if (!match) continue;
        const cascadeId = match[1].toLowerCase();
        presentIds.add(cascadeId);
        dbFiles.push({ cascadeId, dbPath: path.join(conversationsDir, name), name });
      }

      const cursors = readAllCursorMeta(storeDb);
      let dirty = false;
      let structureChanged = false;

      // Prune deleted conversations from SQLite store.
      const deletedIds: string[] = [];
      for (const cachedId of cursors.keys()) {
        if (!presentIds.has(cachedId)) {
          deletedIds.push(cachedId);
          cursors.delete(cachedId);
        }
      }
      if (deletedIds.length > 0) {
        const delEvents = storeDb.prepare('DELETE FROM usage_events WHERE cascade_id = ?');
        const delSpans = storeDb.prepare('DELETE FROM conv_active_spans WHERE cascade_id = ?');
        const delCursor = storeDb.prepare('DELETE FROM file_cursors WHERE cascade_id = ?');
        storeDb.exec('BEGIN');
        try {
          for (const cid of deletedIds) {
            delEvents.run(cid);
            delSpans.run(cid);
            delCursor.run(cid);
          }
          storeDb.exec('COMMIT');
        } catch (err) {
          try {
            storeDb.exec('ROLLBACK');
          } catch {}
          throw err;
        }
        dirty = true;
        structureChanged = true;
      }

      for (const failedId of [...failedSignatures.keys()]) {
        if (!presentIds.has(failedId)) {
          failedSignatures.delete(failedId);
        }
      }

      const scanNowMs = Date.now();
      const toSync: Array<{
        cascadeId: string;
        dbPath: string;
        signature: string;
        mtimeMs: number;
        cursor: CursorMetaRow | null;
      }> = [];

      const statBatchSize = 16;
      for (let i = 0; i < dbFiles.length; i += statBatchSize) {
        if (activeDb !== storeDb) return { ok: false, error: 'Usage store closed' };
        const batch = dbFiles.slice(i, i + statBatchSize);
        const statResults = await Promise.all(
          batch.map((item) => getSqliteFileStatInfoAsync(item.dbPath, walNames.has(`${item.name}-wal`)))
        );
        if (activeDb !== storeDb) return { ok: false, error: 'Usage store closed' };
        for (let j = 0; j < batch.length; j += 1) {
          const item = batch[j]!;
          const sigInfo = statResults[j];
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
          const cached = cursors.get(item.cascadeId) ?? null;
          const expectedCutoff = cached
            ? computeForeignForkCutoff(cached.parentRefs, item.cascadeId, presentIds)
            : -1;
          if (
            !cached ||
            cached.signature !== sigInfo.signature ||
            cached.dedupCutoffStepIdx !== expectedCutoff
          ) {
            toSync.push({
              cascadeId: item.cascadeId,
              dbPath: item.dbPath,
              signature: sigInfo.signature,
              mtimeMs: sigInfo.mtimeMs,
              cursor: cached,
            });
          }
        }
      }

      if (toSync.length > 0) {
        toSync.sort((a, b) => b.mtimeMs - a.mtimeMs);
        for (const item of toSync) {
          if (activeDb !== storeDb) return { ok: false, error: 'Usage store closed' };
          const ok = syncSingleConversationDb(
            storeDb,
            DatabaseSync,
            item.dbPath,
            item.cascadeId,
            item.signature,
            item.mtimeMs,
            presentIds,
            item.cursor
          );
          if (ok) {
            failedSignatures.delete(item.cascadeId);
            dirty = true;
            if (!item.cursor || item.cursor.lastStepIdx < 0 || !item.cursor.projectId) {
              structureChanged = true;
            }
          } else {
            failedSignatures.set(item.cascadeId, {
              signature: item.signature,
              failedAtMs: Date.now(),
            });
          }
          await yieldEventLoop();
        }
      }
      if (activeDb !== storeDb) return { ok: false, error: 'Usage store closed' };

      if (dirty) {
        if (structureChanged) {
          recomputeResolvedProjectAndSessionKeys(storeDb);
        }
        try {
          storeDb.exec('PRAGMA wal_checkpoint(PASSIVE); PRAGMA shrink_memory;');
        } catch {}
      }

      if (dbPath !== ':memory:' && legacyJsonFiles.length > 0) {
        await cleanupLegacyJsonFiles(legacyJsonFiles);
      }

      lastDirSig = await readDirSignatureAsync(conversationsDir);
      if (activeDb !== storeDb) return { ok: false, error: 'Usage store closed' };
      lastStatAtMs = Date.now();
      return { ok: true };
    })();

    inflightRefresh = run;
    try {
      const res = await run;
      if (!res.ok || activeDb !== storeDb) {
        return { ok: false, error: res.error || 'Usage store closed' };
      }
      return { ok: true, db: storeDb };
    } finally {
      if (inflightRefresh === run) {
        inflightRefresh = null;
      }
      if (activeDb === storeDb) {
        touchIdleEviction();
      }
    }
  };

  const openForFastRead = async (
    conversationsDir: string,
    cacheFile: string | undefined
  ): Promise<UsageDbFastReadResult> => {
    touchIdleEviction();
    const { dbPath } = resolveUsageCacheDbTarget(cacheFile, configuredLegacyFiles);
    if (activeConvDir !== conversationsDir || activeDbPath !== dbPath) {
      activeConvDir = conversationsDir;
      lastStatAtMs = 0;
      lastDirSig = null;
      failedSignatures.clear();
      if (activeDbPath !== dbPath) {
        closeActiveDb();
      }
    }
    const opened = await ensureStoreOpen(dbPath);
    if (!opened.db) {
      return { ok: false, error: opened.error || 'node:sqlite unavailable' };
    }
    let hasData = false;
    try {
      hasData = Boolean(opened.db.prepare('SELECT 1 FROM file_cursors LIMIT 1').get());
    } catch {
      hasData = false;
    }
    const stale =
      lastStatAtMs === 0 || Date.now() - lastStatAtMs >= BACKGROUND_REFRESH_STALE_MS;
    return { ok: true, db: opened.db, hasData, stale };
  };

  const reset = () => {
    closeEpoch += 1;
    clearIdleTimer();
    closeActiveDb();
    activeDbPath = '';
    activeConvDir = '';
    failedSignatures.clear();
    lastStatAtMs = 0;
    lastDirSig = null;
  };

  return {
    ensureRefreshed,
    openForFastRead,
    clear: reset,
    close: reset,
  };
}
