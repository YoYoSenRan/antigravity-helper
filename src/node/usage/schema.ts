import path from 'node:path';
import type { ParsedParentReference } from '../../shared/features/telemetry.ts';
import {
  LOCAL_WRITABLE_DB_PRAGMAS,
  type SqliteWritableDatabaseLike,
} from '../core/sqlite.ts';

export const UUID_DB_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.db$/i;
export const USAGE_STORE_SCHEMA_VERSION = 3;
export const MONITOR_MAX_SINGLE_CALL_DUR_SEC = 600;
export const DAY_MS = 24 * 60 * 60 * 1_000;

export const LOCAL_USAGE_DB_PRAGMAS = LOCAL_WRITABLE_DB_PRAGMAS;

export type LocalSqliteDb = SqliteWritableDatabaseLike;

export interface CursorMetaRow {
  cascadeId: string;
  signature: string;
  dedupCutoffStepIdx: number;
  parentRefs: ParsedParentReference[];
  lastGenIdx: number;
  lastStepIdx: number;
  lastStepTsMs: number;
  projectId: string;
  resolvedProjectId: string;
  sessionGroupKey: string;
  isSubagent: boolean;
  parentCascadeId: string;
  rootCascadeId: string;
  fallbackTitle: string;
  createdAtMs: number;
  lastActiveMs: number;
}

export function parseParentRefsJson(raw: unknown): ParsedParentReference[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const arr = JSON.parse(raw) as unknown;
    if (!Array.isArray(arr)) return [];
    const out: ParsedParentReference[] = [];
    for (const item of arr) {
      if (
        item &&
        typeof item === 'object' &&
        typeof (item as ParsedParentReference).refCascadeId === 'string' &&
        typeof (item as ParsedParentReference).forkStepIdx === 'number'
      ) {
        out.push({
          refCascadeId: (item as ParsedParentReference).refCascadeId,
          forkStepIdx: (item as ParsedParentReference).forkStepIdx,
        });
      }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Resolves a caller-provided cacheFile path (supporting legacy .json paths) to a SQLite .db path
 * plus any legacy .json path that should be cleaned up after migration succeeds.
 */
export function resolveUsageCacheDbTarget(
  cacheFile?: string,
  extraLegacyJsonFiles?: readonly string[]
): { dbPath: string; legacyJsonFiles: string[] } {
  const legacySet = new Set<string>();
  if (extraLegacyJsonFiles) {
    for (const f of extraLegacyJsonFiles) {
      if (f) legacySet.add(f);
    }
  }

  const trimmed = String(cacheFile || '').trim();
  if (!trimmed) {
    return { dbPath: ':memory:', legacyJsonFiles: [...legacySet] };
  }

  if (trimmed.toLowerCase().endsWith('.json')) {
    legacySet.add(trimmed);
    const base = path.basename(trimmed).toLowerCase();
    const dir = path.dirname(trimmed);
    const dbPath =
      base === 'monitor-cache.json' || base === 'home-analytics-cache.json'
        ? path.join(dir, 'usage-cache.db')
        : `${trimmed.slice(0, -5)}.db`;
    return { dbPath, legacyJsonFiles: [...legacySet] };
  }

  return { dbPath: trimmed, legacyJsonFiles: [...legacySet] };
}

export function initUsageStoreSchema(db: LocalSqliteDb): void {
  const verRow = db.prepare('PRAGMA user_version').get();
  const curVer = Number(verRow?.user_version) || 0;
  if (curVer === 1 || curVer === 2) {
    // In-place upgrade from v1/v2 without discarding synced usage_events.
    if (curVer === 1) {
      db.exec(`
        DROP INDEX IF EXISTS idx_ue_mon_model_ts;
        DROP INDEX IF EXISTS idx_ue_mon_drop_ts;
        DROP INDEX IF EXISTS idx_ue_mon_err_ts;
        DROP INDEX IF EXISTS idx_ue_conv_ts;
      `);
    }
    db.exec(`PRAGMA user_version = ${USAGE_STORE_SCHEMA_VERSION};`);
  } else if (curVer !== USAGE_STORE_SCHEMA_VERSION) {
    db.exec(`
      DROP TABLE IF EXISTS usage_events;
      DROP TABLE IF EXISTS conv_active_spans;
      DROP TABLE IF EXISTS file_cursors;
      DROP TABLE IF EXISTS quota_state;
      DROP TABLE IF EXISTS quota_segments;
      PRAGMA user_version = ${USAGE_STORE_SCHEMA_VERSION};
    `);
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS file_cursors (
      cascade_id TEXT PRIMARY KEY,
      signature TEXT NOT NULL,
      dedup_cutoff_step_idx INTEGER NOT NULL DEFAULT -1,
      parent_refs_json TEXT NOT NULL DEFAULT '',
      last_gen_idx INTEGER NOT NULL DEFAULT -1,
      last_step_idx INTEGER NOT NULL DEFAULT -1,
      last_step_ts_ms INTEGER NOT NULL DEFAULT 0,
      project_id TEXT NOT NULL DEFAULT '',
      resolved_project_id TEXT NOT NULL DEFAULT '',
      session_group_key TEXT NOT NULL DEFAULT '',
      is_subagent INTEGER NOT NULL DEFAULT 0,
      parent_cascade_id TEXT NOT NULL DEFAULT '',
      root_cascade_id TEXT NOT NULL DEFAULT '',
      fallback_title TEXT NOT NULL DEFAULT '',
      fallback_title_lower TEXT NOT NULL DEFAULT '',
      created_at_ms INTEGER NOT NULL DEFAULT 0,
      last_active_ms INTEGER NOT NULL DEFAULT 0,
      updated_at_ms INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS usage_events (
      cascade_id TEXT NOT NULL,
      gen_idx INTEGER NOT NULL,
      step_idx INTEGER NOT NULL,
      ts_ms INTEGER NOT NULL,
      day_key TEXT NOT NULL,
      hour_local INTEGER NOT NULL,
      dow_local INTEGER NOT NULL,
      dedup_key TEXT NOT NULL DEFAULT '',
      model_id TEXT NOT NULL DEFAULT '',
      model_monitor TEXT NOT NULL DEFAULT '',
      model_monitor_lower TEXT NOT NULL DEFAULT '',
      model_id_lower TEXT NOT NULL DEFAULT '',
      model_home TEXT NOT NULL DEFAULT '',
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      response_output_tokens INTEGER NOT NULL DEFAULT 0,
      thinking_output_tokens INTEGER NOT NULL DEFAULT 0,
      cache_read_tokens INTEGER NOT NULL DEFAULT 0,
      cache_write_tokens INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      hit_rate REAL,
      prev_hit_rate REAL,
      cache_drop INTEGER NOT NULL DEFAULT 0,
      tps REAL,
      ttft_sec REAL,
      stream_sec REAL,
      monitor_dur_sec REAL NOT NULL DEFAULT 0,
      home_dur_sec REAL NOT NULL DEFAULT 0,
      cost_usd REAL,
      cost_estimated INTEGER NOT NULL DEFAULT 0,
      long_context INTEGER NOT NULL DEFAULT 0,
      has_error INTEGER NOT NULL DEFAULT 0,
      in_monitor INTEGER NOT NULL DEFAULT 1,
      in_home INTEGER NOT NULL DEFAULT 1,
      PRIMARY KEY (cascade_id, gen_idx)
    );

    CREATE TABLE IF NOT EXISTS conv_active_spans (
      cascade_id TEXT NOT NULL,
      start_sec REAL NOT NULL,
      end_sec REAL NOT NULL,
      PRIMARY KEY (cascade_id, start_sec, end_sec)
    );

    CREATE TABLE IF NOT EXISTS quota_state (
      bucket_key TEXT PRIMARY KEY,
      account_key TEXT NOT NULL DEFAULT '',
      reset_ms INTEGER NOT NULL DEFAULT 0,
      last_seen_ms INTEGER NOT NULL DEFAULT 0,
      last_rem REAL NOT NULL DEFAULT 1,
      active_seg_id INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS quota_segments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bucket_key TEXT NOT NULL,
      pool TEXT NOT NULL,
      account_key TEXT NOT NULL DEFAULT '',
      reset_ms INTEGER NOT NULL,
      window_start_ms INTEGER NOT NULL,
      is_isolated INTEGER NOT NULL DEFAULT 0,
      seg_start_ms INTEGER NOT NULL,
      seg_end_ms INTEGER NOT NULL,
      anchor_ts_ms INTEGER NOT NULL DEFAULT 0,
      anchor_rem REAL,
      last_fresh_ts_ms INTEGER NOT NULL DEFAULT 0,
      last_fresh_rem REAL,
      closed INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_qseg_lookup
      ON quota_segments(bucket_key, reset_ms, account_key, id);

    CREATE INDEX IF NOT EXISTS idx_ue_mon_ts
      ON usage_events(in_monitor, ts_ms DESC, gen_idx DESC, cascade_id ASC);
    CREATE INDEX IF NOT EXISTS idx_ue_mon_model_ts
      ON usage_events(in_monitor, model_monitor, ts_ms DESC, gen_idx DESC, cascade_id ASC);
    CREATE INDEX IF NOT EXISTS idx_ue_mon_drop_ts
      ON usage_events(in_monitor, cache_drop, ts_ms DESC, gen_idx DESC, cascade_id ASC)
      WHERE in_monitor = 1 AND cache_drop = 1;
    CREATE INDEX IF NOT EXISTS idx_ue_mon_err_ts
      ON usage_events(in_monitor, has_error, ts_ms DESC, gen_idx DESC, cascade_id ASC)
      WHERE in_monitor = 1 AND has_error = 1;
    CREATE INDEX IF NOT EXISTS idx_ue_mon_conv
      ON usage_events(in_monitor, cascade_id, cache_drop);
    CREATE INDEX IF NOT EXISTS idx_ue_home_day
      ON usage_events(in_home, day_key, cascade_id);
    CREATE INDEX IF NOT EXISTS idx_ue_home_model_ts
      ON usage_events(in_home, model_home, ts_ms DESC, gen_idx DESC);
    CREATE INDEX IF NOT EXISTS idx_ue_conv_ts
      ON usage_events(in_monitor, cascade_id, ts_ms DESC, gen_idx DESC);
    CREATE INDEX IF NOT EXISTS idx_spans_conv
      ON conv_active_spans(cascade_id, start_sec);
  `);
}

export function readAllCursorMeta(db: LocalSqliteDb): Map<string, CursorMetaRow> {
  const out = new Map<string, CursorMetaRow>();
  const rows = db
    .prepare(
      `SELECT cascade_id, signature, dedup_cutoff_step_idx, parent_refs_json,
              last_gen_idx, last_step_idx, last_step_ts_ms, project_id,
              resolved_project_id, session_group_key, is_subagent,
              parent_cascade_id, root_cascade_id, fallback_title,
              created_at_ms, last_active_ms
       FROM file_cursors`
    )
    .all();
  for (const r of rows) {
    const cascadeId = String(r.cascade_id || '').toLowerCase();
    if (!cascadeId) continue;
    out.set(cascadeId, {
      cascadeId,
      signature: String(r.signature || ''),
      dedupCutoffStepIdx: Number(r.dedup_cutoff_step_idx ?? -1),
      parentRefs: parseParentRefsJson(r.parent_refs_json),
      lastGenIdx: Number(r.last_gen_idx ?? -1),
      lastStepIdx: Number(r.last_step_idx ?? -1),
      lastStepTsMs: Number(r.last_step_ts_ms ?? 0),
      projectId: String(r.project_id || ''),
      resolvedProjectId: String(r.resolved_project_id || ''),
      sessionGroupKey: String(r.session_group_key || ''),
      isSubagent: Number(r.is_subagent) === 1,
      parentCascadeId: String(r.parent_cascade_id || ''),
      rootCascadeId: String(r.root_cascade_id || ''),
      fallbackTitle: String(r.fallback_title || ''),
      createdAtMs: Number(r.created_at_ms ?? 0),
      lastActiveMs: Number(r.last_active_ms ?? 0),
    });
  }
  return out;
}
