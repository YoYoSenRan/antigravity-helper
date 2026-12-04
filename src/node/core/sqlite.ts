export interface SqliteStatementLike {
  all(...params: unknown[]): Array<Record<string, unknown>>;
  get(...params: unknown[]): Record<string, unknown> | undefined;
  iterate(...params: unknown[]): IterableIterator<Record<string, unknown>>;
}

export interface SqliteDatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatementLike;
  close(): void;
}

export interface SqliteWritableStatementLike extends SqliteStatementLike {
  run(...params: unknown[]): unknown;
}

export interface SqliteWritableDatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): SqliteWritableStatementLike;
  close(): void;
}

export type DatabaseSyncCtor = new (
  location: string,
  options?: { readOnly?: boolean; open?: boolean; timeout?: number }
) => SqliteDatabaseLike;

export const READONLY_HOST_DB_PRAGMAS =
  'PRAGMA query_only=ON; PRAGMA cache_size=-256; PRAGMA mmap_size=0;';
export const LOCAL_WRITABLE_DB_PRAGMAS =
  'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA cache_size = -512; PRAGMA mmap_size = 0; PRAGMA temp_store = DEFAULT; PRAGMA wal_autocheckpoint = 200;';
export const CHECKPOINT_AND_SHRINK_PRAGMA =
  'PRAGMA wal_checkpoint(TRUNCATE); PRAGMA shrink_memory;';
export const SHRINK_MEMORY_PRAGMA = 'PRAGMA shrink_memory;';

let sqliteCtorPromise: Promise<DatabaseSyncCtor | null> | null = null;

export async function loadDatabaseSync(): Promise<DatabaseSyncCtor | null> {
  if (!sqliteCtorPromise) {
    sqliteCtorPromise = import('node:sqlite')
      .then((mod) => (mod.DatabaseSync as unknown as DatabaseSyncCtor) ?? null)
      .catch(() => null);
  }
  return sqliteCtorPromise;
}

export function openReadOnlyHostDb(
  DatabaseSync: DatabaseSyncCtor,
  dbPath: string,
  timeoutMs = 1_000
): SqliteDatabaseLike {
  const db = new DatabaseSync(dbPath, { readOnly: true, timeout: timeoutMs });
  try {
    db.exec(READONLY_HOST_DB_PRAGMAS);
  } catch (err) {
    try {
      db.close();
    } catch {
      // Ignore SQLite close errors after PRAGMA failure.
    }
    throw err;
  }
  return db;
}

export function closeReadOnlyHostDb(db: SqliteDatabaseLike | null | undefined): void {
  if (!db) return;
  try {
    db.exec(SHRINK_MEMORY_PRAGMA);
  } catch {
    // Ignore shrink_memory errors on failed or already-closed connections.
  }
  try {
    db.close();
  } catch {
    // Ignore SQLite close errors.
  }
}

export function openLocalWritableDb(
  DatabaseSync: DatabaseSyncCtor,
  dbPath: string,
  options?: { timeoutMs?: number; pragmas?: string }
): SqliteWritableDatabaseLike {
  const timeoutMs = options?.timeoutMs ?? 2_000;
  const pragmas = options?.pragmas ?? LOCAL_WRITABLE_DB_PRAGMAS;
  const db = new DatabaseSync(dbPath, {
    timeout: timeoutMs,
  }) as unknown as SqliteWritableDatabaseLike;
  try {
    if (pragmas) {
      db.exec(pragmas);
    }
  } catch (err) {
    try {
      db.close();
    } catch {
      // Ignore SQLite close errors after PRAGMA failure.
    }
    throw err;
  }
  return db;
}

export function closeLocalWritableDb(db: SqliteWritableDatabaseLike | null | undefined): void {
  if (!db) return;
  try {
    db.exec(CHECKPOINT_AND_SHRINK_PRAGMA);
  } catch {
    // Ignore checkpoint/shrink failures on shutdown or already-closed connections.
  }
  try {
    db.close();
  } catch {
    // Ignore SQLite close errors.
  }
}
