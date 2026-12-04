import fs from 'node:fs';
import path from 'node:path';
import {
  computeRhythmBreakdown,
  distributeSpansByDayAndHour,
  formatLocalDayKey,
  HOME_CALENDAR_WEEKS,
  HOME_MODEL_HEALTH_SLOTS,
  HOME_SPARKLINE_DAYS,
  MAX_SINGLE_CALL_DUR_SEC as HOME_MAX_SINGLE_CALL_DUR_SEC,
  mergeActiveSpans,
  normalizeHomeModelName,
  normalizeHomeProjectId,
  normalizeHomeRange,
  OUTSIDE_PROJECT_ID,
  parseLocalDayKey,
  resolveHomePersona,
  type HomeAnalyticsRequest,
  type HomeAnalyticsResponse,
  type HomeAnalyticsSnapshot,
  type HomeCalendarCell,
  type HomeCallOutcome,
  type HomeHourlyCell,
  type HomeModelStat,
  type HomePeriodComparison,
  type HomePeriodSummary,
  type HomeProjectSummary,
  type HomeSparklineData,
  type HomeTrendItem,
} from '../shared/home.ts';
import {
  CACHE_DROP_MIN_PREV_PROMPT,
  computeCacheHitRate,
  computeSafeMonitorTps,
  detectCacheDrop,
  getRangeWindowMs,
  MONITOR_DEFAULT_PAGE_SIZE,
  MONITOR_HEATMAP_DAYS,
  MONITOR_MAX_PAGE_SIZE,
  MONITOR_MAX_SANE_STREAM_SEC,
  MONITOR_MAX_SANE_TTFT_SEC,
  MONITOR_MAX_SESSION_FACETS,
  MONITOR_MIN_RATE_STREAM_SEC,
  MONITOR_SPARKLINE_SAMPLES,
  normalizeMonitorModelName,
  normalizeMonitorRange,
  pad2,
  type MonitorHeatmapDay,
  type MonitorModelStat,
  type MonitorOverviewRequest,
  type MonitorOverviewResponse,
  type MonitorOverviewSnapshot,
  type MonitorRequestRow,
  type MonitorRequestsQuery,
  type MonitorRequestsResponse,
  type MonitorRequestsSnapshot,
  type MonitorSessionFacet,
  type MonitorSpeedPoint,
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
import {
  closeLocalWritableDb,
  closeReadOnlyHostDb,
  loadDatabaseSync,
  LOCAL_WRITABLE_DB_PRAGMAS,
  openLocalWritableDb,
  openReadOnlyHostDb,
  type DatabaseSyncCtor,
  type SqliteDatabaseLike,
  type SqliteWritableDatabaseLike,
} from './sqlite-readonly.ts';

const UUID_DB_RE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.db$/i;
export const USAGE_STORE_SCHEMA_VERSION = 1;
const USER_INPUT_STEP_TYPE = 14;
const MAX_FALLBACK_TITLE_LEN = 48;
const MONITOR_MAX_SINGLE_CALL_DUR_SEC = 600;
const DAY_MS = 24 * 60 * 60 * 1_000;
const FAILED_DB_RETRY_COOLDOWN_MS = 60_000;
const AUTO_STAT_TTL_MS = 2_000;
const DEFAULT_IDLE_EVICT_MS = 5 * 60_000;

export const LOCAL_USAGE_DB_PRAGMAS = LOCAL_WRITABLE_DB_PRAGMAS;

type LocalSqliteDb = SqliteWritableDatabaseLike;

interface CursorMetaRow {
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

function sanitizeTitle(raw: string): string {
  const singleLine = String(raw || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!singleLine) return '';
  if (singleLine.length <= MAX_FALLBACK_TITLE_LEN) return singleLine;
  return `${singleLine.slice(0, MAX_FALLBACK_TITLE_LEN - 1).trimEnd()}…`;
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

async function readDirSignatureAsync(dir: string): Promise<string | null> {
  try {
    const st = await fs.promises.stat(dir, { bigint: true });
    return `${st.mtimeNs}:${st.ctimeNs}:${st.size}`;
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

function parseParentRefsJson(raw: unknown): ParsedParentReference[] {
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

function initUsageStoreSchema(db: LocalSqliteDb): void {
  const verRow = db.prepare('PRAGMA user_version').get();
  const curVer = Number(verRow?.user_version) || 0;
  if (curVer !== USAGE_STORE_SCHEMA_VERSION) {
    db.exec(`
      DROP TABLE IF EXISTS usage_events;
      DROP TABLE IF EXISTS conv_active_spans;
      DROP TABLE IF EXISTS file_cursors;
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

    CREATE INDEX IF NOT EXISTS idx_ue_mon_ts
      ON usage_events(in_monitor, ts_ms DESC, gen_idx DESC, cascade_id ASC);
    CREATE INDEX IF NOT EXISTS idx_ue_mon_model_ts
      ON usage_events(in_monitor, model_monitor, ts_ms DESC);
    CREATE INDEX IF NOT EXISTS idx_ue_mon_drop_ts
      ON usage_events(ts_ms DESC) WHERE in_monitor = 1 AND cache_drop = 1;
    CREATE INDEX IF NOT EXISTS idx_ue_mon_err_ts
      ON usage_events(ts_ms DESC) WHERE in_monitor = 1 AND has_error = 1;
    CREATE INDEX IF NOT EXISTS idx_ue_home_day
      ON usage_events(in_home, day_key, cascade_id);
    CREATE INDEX IF NOT EXISTS idx_ue_home_model_ts
      ON usage_events(in_home, model_home, ts_ms DESC, gen_idx DESC);
    CREATE INDEX IF NOT EXISTS idx_ue_conv_ts
      ON usage_events(cascade_id, ts_ms DESC);
    CREATE INDEX IF NOT EXISTS idx_spans_conv
      ON conv_active_spans(cascade_id, start_sec);
  `);
}

function readAllCursorMeta(db: LocalSqliteDb): Map<string, CursorMetaRow> {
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

function recomputeResolvedProjectAndSessionKeys(db: LocalSqliteDb): void {
  const cursors = readAllCursorMeta(db);
  if (cursors.size === 0) return;

  const updates: Array<[string, string, string]> = [];
  for (const rec of cursors.values()) {
    let resolvedProject = normalizeHomeProjectId(rec.projectId);
    let cur: CursorMetaRow | undefined = rec;
    for (let hop = 0; cur && hop < 5; hop += 1) {
      if (cur.projectId && cur.projectId !== OUTSIDE_PROJECT_ID) {
        resolvedProject = cur.projectId;
        break;
      }
      const parentId =
        cur.parentCascadeId && cur.parentCascadeId !== cur.cascadeId
          ? cur.parentCascadeId
          : cur.rootCascadeId && cur.rootCascadeId !== cur.cascadeId
            ? cur.rootCascadeId
            : '';
      if (!parentId) break;
      cur = cursors.get(parentId);
    }

    const sessionGroupKey = !rec.isSubagent
      ? rec.cascadeId
      : rec.rootCascadeId && rec.rootCascadeId !== rec.cascadeId
        ? rec.rootCascadeId
        : rec.parentCascadeId && rec.parentCascadeId !== rec.cascadeId
          ? rec.parentCascadeId
          : rec.cascadeId;

    if (rec.resolvedProjectId !== resolvedProject || rec.sessionGroupKey !== sessionGroupKey) {
      updates.push([resolvedProject, sessionGroupKey, rec.cascadeId]);
    }
  }

  if (updates.length === 0) return;
  const stmt = db.prepare(
    'UPDATE file_cursors SET resolved_project_id = ?, session_group_key = ? WHERE cascade_id = ?'
  );
  db.exec('BEGIN');
  try {
    for (const [rp, sk, cid] of updates) {
      stmt.run(rp, sk, cid);
    }
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {}
    throw err;
  }
}

interface PendingEventRow {
  genIdx: number;
  stepIdx: number;
  tsMs: number;
  dayKey: string;
  hourLocal: number;
  dowLocal: number;
  dedupKey: string;
  modelId: string;
  modelMonitor: string;
  modelHome: string;
  input: number;
  output: number;
  responseOutput: number;
  thinkingOutput: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  hitRate: number | null;
  prevHitRate: number | null;
  cacheDrop: boolean;
  tps: number | null;
  ttftSec: number | null;
  streamSec: number | null;
  monitorDurSec: number;
  homeDurSec: number;
  costUsd: number | null;
  costEstimated: boolean;
  longContext: boolean;
  hasError: boolean;
  inMonitor: boolean;
  inHome: boolean;
}

function syncSingleConversationDb(
  storeDb: LocalSqliteDb,
  DatabaseSync: DatabaseSyncCtor,
  dbPath: string,
  cascadeId: string,
  signature: string,
  mtimeMs: number,
  presentIds: ReadonlySet<string>,
  existingCursor: CursorMetaRow | null
): boolean {
  let srcDb: SqliteDatabaseLike | null = null;
  try {
    srcDb = openReadOnlyHostDb(DatabaseSync, dbPath);
    const tableRows = srcDb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
    const tables = new Set(tableRows.map((r) => String(r.name || '')));

    const parentRefs: ParsedParentReference[] = [];
    if (tables.has('parent_references')) {
      for (const row of srcDb.prepare('SELECT data FROM parent_references ORDER BY rowid').iterate()) {
        const bytes = toUint8Array(row.data);
        if (!bytes) continue;
        const parsed = parseParentReferenceBlob(bytes);
        if (parsed) parentRefs.push(parsed);
      }
    }
    const dedupCutoffStepIdx = computeForeignForkCutoff(parentRefs, cascadeId, presentIds);

    let canIncremental =
      existingCursor !== null &&
      existingCursor.dedupCutoffStepIdx === dedupCutoffStepIdx &&
      existingCursor.lastGenIdx >= 0;

    if (canIncremental && tables.has('gen_metadata')) {
      const gmMax = srcDb.prepare('SELECT MAX(idx) AS maxIdx FROM gen_metadata').get();
      const maxGenIdx = gmMax?.maxIdx === null || gmMax?.maxIdx === undefined ? -1 : Number(gmMax.maxIdx);
      if (maxGenIdx < existingCursor!.lastGenIdx) {
        canIncremental = false;
      }
    } else if (canIncremental && !tables.has('gen_metadata')) {
      canIncremental = false;
    }

    if (canIncremental && tables.has('steps') && existingCursor!.lastStepIdx >= 0) {
      const stMax = srcDb.prepare('SELECT MAX(idx) AS maxIdx FROM steps').get();
      const maxStepIdx = stMax?.maxIdx === null || stMax?.maxIdx === undefined ? -1 : Number(stMax.maxIdx);
      if (maxStepIdx < existingCursor!.lastStepIdx) {
        canIncremental = false;
      }
    }

    let createdAtMs = canIncremental ? existingCursor!.createdAtMs : Math.round(mtimeMs);
    let projectId = canIncremental ? existingCursor!.projectId : '';
    let parentCascadeId = canIncremental ? existingCursor!.parentCascadeId : '';
    let rootCascadeId = canIncremental ? existingCursor!.rootCascadeId : '';
    let isSubagent = canIncremental ? existingCursor!.isSubagent : false;
    let fallbackTitle = canIncremental ? existingCursor!.fallbackTitle : '';
    let lastActiveMs = canIncremental ? existingCursor!.lastActiveMs : 0;
    let lastStepIdx = canIncremental ? existingCursor!.lastStepIdx : -1;
    let lastStepTsMs = canIncremental ? existingCursor!.lastStepTsMs : 0;

    if (!canIncremental && tables.has('trajectory_metadata_blob')) {
      const metaRow = srcDb.prepare('SELECT data FROM trajectory_metadata_blob LIMIT 1').get();
      const metaBytes = metaRow ? toUint8Array(metaRow.data) : null;
      if (metaBytes) {
        const meta = parseTrajectoryMetadataBlob(metaBytes);
        if (meta.createdAtMs !== null && meta.createdAtMs > 0) {
          createdAtMs = meta.createdAtMs;
        }
        projectId = normalizeHomeProjectId(meta.projectId);
        parentCascadeId = meta.parentCascadeId === cascadeId ? '' : meta.parentCascadeId;
        rootCascadeId = meta.rootCascadeId === cascadeId ? '' : meta.rootCascadeId;
        isSubagent = Boolean(
          meta.subagentKind > 0 ||
            (parentCascadeId && parentCascadeId !== cascadeId) ||
            (rootCascadeId && rootCascadeId !== cascadeId)
        );
      }
    }
    if (!projectId) {
      projectId = normalizeHomeProjectId('');
    }

    const stepTimes: Array<[number, number]> = [];
    const rawSpans: Array<[number, number]> = [];

    if (tables.has('steps')) {
      if (!fallbackTitle) {
        try {
          const firstUserRow = srcDb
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
          // Optional title extraction must never block indexing.
        }
      }

      const stepFloor = canIncremental
        ? Math.max(dedupCutoffStepIdx, existingCursor!.lastStepIdx)
        : dedupCutoffStepIdx;
      const stmt = srcDb.prepare(
        'SELECT idx, step_type, metadata FROM steps WHERE idx > ? AND +step_type IN (14, 15, 101, 132) AND metadata IS NOT NULL ORDER BY idx ASC'
      );
      for (const row of stmt.iterate(stepFloor)) {
        const idx = typeof row.idx === 'number' ? row.idx : Number(row.idx);
        const stepType = typeof row.step_type === 'number' ? row.step_type : Number(row.step_type);
        const metaBytes = toUint8Array(row.metadata);
        if (!metaBytes || !Number.isFinite(idx)) continue;
        if (idx > lastStepIdx) lastStepIdx = idx;
        const ms = parseStepMetadataTimestampMs(metaBytes);
        if (ms !== null && ms > 0) {
          if (stepType === 15) {
            stepTimes.push([idx, ms]);
            lastStepTsMs = ms;
          }
          const sec = ms / 1000;
          rawSpans.push([sec, sec]);
          if (ms > lastActiveMs) lastActiveMs = ms;
        }
      }
    }

    // Seed dedup keys and per-model cache baselines from prior sealed events when appending incrementally.
    const seenKeys = new Set<string>();
    const baselineByModel = new Map<string, number>();
    const incrementalStartGenIdx = canIncremental ? existingCursor!.lastGenIdx : -1;

    if (canIncremental) {
      for (const row of storeDb
        .prepare(
          "SELECT dedup_key FROM usage_events WHERE cascade_id = ? AND gen_idx < ? AND dedup_key != ''"
        )
        .iterate(cascadeId, incrementalStartGenIdx)) {
        const k = String(row.dedup_key || '');
        if (k) seenKeys.add(k);
      }
      for (const row of storeDb
        .prepare(
          `SELECT model_monitor, model_id, hit_rate
           FROM usage_events
           WHERE cascade_id = ? AND gen_idx < ? AND in_monitor = 1 AND has_error = 0
             AND hit_rate IS NOT NULL
             AND (input_tokens + cache_read_tokens + cache_write_tokens) >= ?
           ORDER BY gen_idx ASC`
        )
        .iterate(cascadeId, incrementalStartGenIdx, CACHE_DROP_MIN_PREV_PROMPT)) {
        const modelKey = String(row.model_monitor || row.model_id || '__unknown__');
        const hr = Number(row.hit_rate);
        if (Number.isFinite(hr)) {
          baselineByModel.set(modelKey, hr);
        }
      }
    }

    const fallbackStepLookupStmt =
      canIncremental && tables.has('steps')
        ? srcDb.prepare(
            'SELECT metadata FROM steps WHERE idx <= ? AND idx > ? AND step_type = 15 AND metadata IS NOT NULL ORDER BY idx DESC LIMIT 1'
          )
        : null;
    const stepLookupCache = new Map<number, number>();

    const resolveTsForStep = (maxStepIdx: number): number => {
      if (!canIncremental) {
        return lookupTimestampAtStep(stepTimes, maxStepIdx, createdAtMs);
      }
      if (stepTimes.length > 0 && maxStepIdx >= stepTimes[0][0]) {
        return lookupTimestampAtStep(stepTimes, maxStepIdx, lastStepTsMs || createdAtMs);
      }
      if (maxStepIdx < 0) {
        return existingCursor!.lastStepTsMs > 0 ? existingCursor!.lastStepTsMs : createdAtMs;
      }
      const cachedTs = stepLookupCache.get(maxStepIdx);
      if (cachedTs !== undefined) return cachedTs;
      if (fallbackStepLookupStmt) {
        try {
          const hit = fallbackStepLookupStmt.get(maxStepIdx, dedupCutoffStepIdx);
          const bytes = hit ? toUint8Array(hit.metadata) : null;
          const ms = bytes ? parseStepMetadataTimestampMs(bytes) : null;
          if (ms !== null && ms > 0) {
            stepLookupCache.set(maxStepIdx, ms);
            return ms;
          }
        } catch {
          // Fall back to cursor timestamp.
        }
      }
      const fb = lastStepTsMs || createdAtMs;
      stepLookupCache.set(maxStepIdx, fb);
      return fb;
    };

    const newEvents: PendingEventRow[] = [];
    let lastGenIdx = canIncremental ? existingCursor!.lastGenIdx : -1;

    if (tables.has('gen_metadata')) {
      const gmStmt = canIncremental
        ? srcDb.prepare('SELECT idx, data FROM gen_metadata WHERE idx >= ? ORDER BY idx ASC')
        : srcDb.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx ASC');
      const iter = canIncremental ? gmStmt.iterate(incrementalStartGenIdx) : gmStmt.iterate();

      for (const row of iter) {
        const idx = typeof row.idx === 'number' ? row.idx : Number(row.idx);
        const bytes = toUint8Array(row.data);
        if (!bytes || !Number.isFinite(idx)) continue;
        if (idx > lastGenIdx) lastGenIdx = idx;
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
        const rawTtft = parsed.ttftSec !== null && parsed.ttftSec >= 0 ? parsed.ttftSec : 0;
        const rawStream = parsed.streamSec !== null && parsed.streamSec >= 0 ? parsed.streamSec : 0;
        const homeDurSec = Math.min(HOME_MAX_SINGLE_CALL_DUR_SEC, rawTtft + rawStream);

        const inMonitor = totalTokens > 0 || parsed.hasError;
        const inHome = totalTokens > 0 || homeDurSec > 0 || parsed.hasError;
        if (!inMonitor && !inHome) continue;

        const tsMs = resolveTsForStep(parsed.maxStepIdx);
        if (tsMs > lastActiveMs) lastActiveMs = tsMs;
        if (inHome) {
          const startSec = tsMs / 1000;
          rawSpans.push([startSec, startSec + homeDurSec]);
        }

        const modelMonitor = normalizeMonitorModelName(parsed.modelLabel, parsed.modelId);
        const modelHome = normalizeHomeModelName(parsed.modelLabel, parsed.modelId);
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
        const monTtft = validTtftSec !== null && validTtftSec > 0 ? validTtftSec : 0;
        const monStream = validStreamSec !== null && validStreamSec > 0 ? validStreamSec : 0;
        const monitorDurSec = Math.min(MONITOR_MAX_SINGLE_CALL_DUR_SEC, monTtft + monStream);

        let hitRate: number | null = null;
        let prevHitRate: number | null = null;
        let cacheDrop = false;
        if (inMonitor) {
          const modelKey = modelMonitor || parsed.modelId || '__unknown__';
          prevHitRate = baselineByModel.get(modelKey) ?? null;
          const promptTotal = parsed.inputTokens + parsed.cacheReadTokens + parsed.cacheWriteTokens;
          hitRate = computeCacheHitRate(
            parsed.inputTokens,
            parsed.cacheReadTokens,
            parsed.cacheWriteTokens
          );
          cacheDrop = !parsed.hasError && detectCacheDrop(prevHitRate, hitRate, parsed.inputTokens);
          if (!parsed.hasError && hitRate !== null && promptTotal >= CACHE_DROP_MIN_PREV_PROMPT) {
            baselineByModel.set(modelKey, hitRate);
          }
        }

        const d = new Date(tsMs);
        const dayKey = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
        const hourLocal = d.getHours();
        const dowLocal = (d.getDay() + 6) % 7;

        newEvents.push({
          genIdx: idx,
          stepIdx: parsed.maxStepIdx >= 0 ? parsed.maxStepIdx : idx,
          tsMs,
          dayKey,
          hourLocal,
          dowLocal,
          dedupKey: parsed.dedupKey || '',
          modelId: parsed.modelId,
          modelMonitor,
          modelHome,
          input: parsed.inputTokens,
          output: parsed.outputTokens,
          responseOutput: parsed.responseOutputTokens,
          thinkingOutput: parsed.thinkingOutputTokens,
          cacheRead: parsed.cacheReadTokens,
          cacheWrite: parsed.cacheWriteTokens,
          totalTokens,
          hitRate,
          prevHitRate,
          cacheDrop,
          tps,
          ttftSec: validTtftSec,
          streamSec: validStreamSec,
          monitorDurSec,
          homeDurSec,
          costUsd: costInfo ? Math.round(costInfo.costUsd * 10_000) / 10_000 : null,
          costEstimated: costInfo ? costInfo.estimated : false,
          longContext: costInfo ? costInfo.longContext : false,
          hasError: parsed.hasError,
          inMonitor,
          inHome,
        });
      }
    }

    let mergedSpans: Array<[number, number]> | null = null;
    if (!canIncremental) {
      mergedSpans = mergeActiveSpans(rawSpans);
    } else if (rawSpans.length > 0) {
      const prevSpans: Array<[number, number]> = [];
      for (const sRow of storeDb
        .prepare('SELECT start_sec, end_sec FROM conv_active_spans WHERE cascade_id = ?')
        .iterate(cascadeId)) {
        prevSpans.push([Number(sRow.start_sec), Number(sRow.end_sec)]);
      }
      for (const sp of rawSpans) prevSpans.push(sp);
      mergedSpans = mergeActiveSpans(prevSpans);
    }

    const insertEventStmt = storeDb.prepare(`
      INSERT OR REPLACE INTO usage_events (
        cascade_id, gen_idx, step_idx, ts_ms, day_key, hour_local, dow_local,
        dedup_key, model_id, model_monitor, model_monitor_lower, model_id_lower, model_home,
        input_tokens, output_tokens, response_output_tokens, thinking_output_tokens,
        cache_read_tokens, cache_write_tokens, total_tokens,
        hit_rate, prev_hit_rate, cache_drop, tps, ttft_sec, stream_sec,
        monitor_dur_sec, home_dur_sec, cost_usd, cost_estimated, long_context, has_error,
        in_monitor, in_home
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?,
        ?, ?
      )
    `);
    const insertSpanStmt = storeDb.prepare(
      'INSERT OR REPLACE INTO conv_active_spans (cascade_id, start_sec, end_sec) VALUES (?, ?, ?)'
    );
    const upsertCursorStmt = storeDb.prepare(`
      INSERT OR REPLACE INTO file_cursors (
        cascade_id, signature, dedup_cutoff_step_idx, parent_refs_json,
        last_gen_idx, last_step_idx, last_step_ts_ms, project_id,
        resolved_project_id, session_group_key, is_subagent,
        parent_cascade_id, root_cascade_id, fallback_title, fallback_title_lower,
        created_at_ms, last_active_ms, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const finalLastActiveMs = lastActiveMs || createdAtMs;
    const parentRefsJson = parentRefs.length > 0 ? JSON.stringify(parentRefs) : '';

    storeDb.exec('BEGIN');
    try {
      if (!canIncremental) {
        storeDb.prepare('DELETE FROM usage_events WHERE cascade_id = ?').run(cascadeId);
      } else {
        storeDb
          .prepare('DELETE FROM usage_events WHERE cascade_id = ? AND gen_idx >= ?')
          .run(cascadeId, incrementalStartGenIdx);
      }

      for (const ev of newEvents) {
        insertEventStmt.run(
          cascadeId,
          ev.genIdx,
          ev.stepIdx,
          ev.tsMs,
          ev.dayKey,
          ev.hourLocal,
          ev.dowLocal,
          ev.dedupKey,
          ev.modelId,
          ev.modelMonitor,
          ev.modelMonitor.toLowerCase(),
          ev.modelId.toLowerCase(),
          ev.modelHome,
          ev.input,
          ev.output,
          ev.responseOutput,
          ev.thinkingOutput,
          ev.cacheRead,
          ev.cacheWrite,
          ev.totalTokens,
          ev.hitRate,
          ev.prevHitRate,
          ev.cacheDrop ? 1 : 0,
          ev.tps,
          ev.ttftSec,
          ev.streamSec,
          ev.monitorDurSec,
          ev.homeDurSec,
          ev.costUsd,
          ev.costEstimated ? 1 : 0,
          ev.longContext ? 1 : 0,
          ev.hasError ? 1 : 0,
          ev.inMonitor ? 1 : 0,
          ev.inHome ? 1 : 0
        );
      }

      if (mergedSpans !== null) {
        storeDb.prepare('DELETE FROM conv_active_spans WHERE cascade_id = ?').run(cascadeId);
        for (const [sSec, eSec] of mergedSpans) {
          insertSpanStmt.run(cascadeId, sSec, eSec);
        }
      }

      upsertCursorStmt.run(
        cascadeId,
        signature,
        dedupCutoffStepIdx,
        parentRefsJson,
        lastGenIdx,
        lastStepIdx,
        lastStepTsMs,
        projectId,
        existingCursor?.resolvedProjectId || projectId,
        existingCursor?.sessionGroupKey || cascadeId,
        isSubagent ? 1 : 0,
        parentCascadeId,
        rootCascadeId,
        fallbackTitle,
        fallbackTitle.toLowerCase(),
        createdAtMs,
        finalLastActiveMs,
        Date.now()
      );
      storeDb.exec('COMMIT');
    } catch (err) {
      try {
        storeDb.exec('ROLLBACK');
      } catch {}
      throw err;
    }

    return true;
  } catch {
    return false;
  } finally {
    closeReadOnlyHostDb(srcDb);
  }
}

function queryMonitorRequestsSql(
  db: LocalSqliteDb,
  query: MonitorRequestsQuery = {},
  nowMs = Date.now()
): MonitorRequestsSnapshot {
  const range = query.range ? normalizeMonitorRange(query.range) : 'all';
  const { startMs } = getRangeWindowMs(range, nowMs);
  const modelFilter =
    typeof query.model === 'string' && query.model.trim() && query.model !== 'all'
      ? query.model.trim()
      : '';
  const cascadeFilter =
    typeof query.cascadeId === 'string' && query.cascadeId.trim() && query.cascadeId !== 'all'
      ? query.cascadeId.trim().toLowerCase()
      : '';
  const dropOnly = Boolean(query.dropOnly);
  const errorOnly = Boolean(query.errorOnly);
  const search = typeof query.search === 'string' ? query.search.trim().toLowerCase() : '';
  const sessionTitles =
    query.sessionTitles && typeof query.sessionTitles === 'object' ? query.sessionTitles : null;

  const rawPageSize = Number(query.pageSize);
  const pageSize =
    Number.isInteger(rawPageSize) && rawPageSize >= 10
      ? Math.min(MONITOR_MAX_PAGE_SIZE, rawPageSize)
      : MONITOR_DEFAULT_PAGE_SIZE;

  const totalDropCountAll = Number(
    db
      .prepare('SELECT COUNT(*) AS cnt FROM usage_events WHERE in_monitor = 1 AND cache_drop = 1')
      .get()?.cnt || 0
  );

  const models = db
    .prepare(
      "SELECT DISTINCT model_monitor AS m FROM usage_events WHERE in_monitor = 1 AND model_monitor != ''"
    )
    .all()
    .map((r) => String(r.m || ''))
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));

  const sessionRows = db
    .prepare(
      `SELECT c.cascade_id, c.fallback_title, c.last_active_ms,
              COUNT(*) AS req_cnt, COALESCE(SUM(e.cache_drop), 0) AS drop_cnt
       FROM usage_events e
       JOIN file_cursors c ON c.cascade_id = e.cascade_id
       WHERE e.in_monitor = 1
       GROUP BY e.cascade_id
       ORDER BY c.last_active_ms DESC`
    )
    .all();

  const conversationCount = sessionRows.length;
  const sessions: MonitorSessionFacet[] = sessionRows
    .slice(0, MONITOR_MAX_SESSION_FACETS)
    .map((r) => ({
      cascadeId: String(r.cascade_id || ''),
      fallbackTitle: String(r.fallback_title || ''),
      requestCount: Number(r.req_cnt || 0),
      dropCount: Number(r.drop_cnt || 0),
      lastActiveMs: Number(r.last_active_ms || 0),
    }));

  const whereParts: string[] = ['e.in_monitor = 1'];
  const params: unknown[] = [];
  if (startMs !== null) {
    whereParts.push('e.ts_ms >= ?');
    params.push(startMs);
  }
  if (modelFilter) {
    whereParts.push('e.model_monitor = ?');
    params.push(modelFilter);
  }
  if (cascadeFilter) {
    whereParts.push('e.cascade_id = ?');
    params.push(cascadeFilter);
  }
  if (dropOnly) {
    whereParts.push('e.cache_drop = 1');
  }
  if (errorOnly) {
    whereParts.push('e.has_error = 1');
  }

  if (search) {
    const orParts: string[] = [
      'INSTR(e.model_monitor_lower, ?) > 0',
      'INSTR(e.model_id_lower, ?) > 0',
      'INSTR(e.cascade_id, ?) > 0',
      'INSTR(c.fallback_title_lower, ?) > 0',
    ];
    params.push(search, search, search, search);

    if (sessionTitles) {
      const matchedIds: string[] = [];
      for (const [cid, title] of Object.entries(sessionTitles)) {
        if (typeof title === 'string' && title.toLowerCase().includes(search)) {
          matchedIds.push(cid.toLowerCase());
        }
      }
      if (matchedIds.length > 0) {
        const ph = matchedIds.map(() => '?').join(',');
        orParts.push(`e.cascade_id IN (${ph})`);
        params.push(...matchedIds);
      }
    }
    if (search === '骤降' || search === 'drop') {
      orParts.push('e.cache_drop = 1');
    }
    if (search === '错误' || search === '失败' || search === 'error') {
      orParts.push('e.has_error = 1');
    }
    whereParts.push(`(${orParts.join(' OR ')})`);
  }

  const whereSql = whereParts.join(' AND ');
  const sumRow = db
    .prepare(
      `SELECT
        COUNT(*) AS total_count,
        COALESCE(SUM(e.cache_drop), 0) AS drop_count,
        COALESCE(SUM(e.has_error), 0) AS error_count,
        COALESCE(SUM(e.total_tokens), 0) AS total_tokens,
        COALESCE(SUM(e.cache_read_tokens), 0) AS sum_cache_read,
        COALESCE(SUM(e.input_tokens + e.cache_read_tokens + e.cache_write_tokens), 0) AS sum_prompt,
        COALESCE(SUM(CASE WHEN e.tps IS NOT NULL AND e.stream_sec IS NOT NULL AND e.stream_sec >= ? THEN e.output_tokens ELSE 0 END), 0) AS sum_rate_out,
        COALESCE(SUM(CASE WHEN e.tps IS NOT NULL AND e.stream_sec IS NOT NULL AND e.stream_sec >= ? THEN e.stream_sec ELSE 0 END), 0) AS sum_rate_sec,
        COALESCE(SUM(CASE WHEN e.cost_usd IS NOT NULL THEN e.cost_usd ELSE 0 END), 0) AS cost_sum,
        COALESCE(SUM(CASE WHEN e.cost_usd IS NOT NULL THEN 1 ELSE 0 END), 0) AS cost_samples,
        COALESCE(MAX(CASE WHEN e.cost_usd IS NOT NULL THEN e.cost_estimated ELSE 0 END), 0) AS cost_estimated
       FROM usage_events e
       JOIN file_cursors c ON c.cascade_id = e.cascade_id
       WHERE ${whereSql}`
    )
    .get(MONITOR_MIN_RATE_STREAM_SEC, MONITOR_MIN_RATE_STREAM_SEC, ...params);

  const totalCount = Number(sumRow?.total_count || 0);
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const rawPage = Number(query.page);
  const page = Number.isInteger(rawPage) && rawPage >= 1 ? Math.min(totalPages, rawPage) : 1;
  const offset = (page - 1) * pageSize;

  const pageRawRows = db
    .prepare(
      `SELECT
         e.cascade_id, e.gen_idx, e.step_idx, e.ts_ms, e.model_id, e.model_monitor,
         e.input_tokens, e.output_tokens, e.response_output_tokens, e.thinking_output_tokens,
         e.cache_read_tokens, e.cache_write_tokens, e.hit_rate, e.prev_hit_rate, e.cache_drop,
         e.tps, e.ttft_sec, e.stream_sec, e.cost_usd, e.cost_estimated, e.long_context, e.has_error,
         c.fallback_title, c.is_subagent
       FROM usage_events e
       JOIN file_cursors c ON c.cascade_id = e.cascade_id
       WHERE ${whereSql}
       ORDER BY e.ts_ms DESC, e.gen_idx DESC, e.cascade_id ASC
       LIMIT ? OFFSET ?`
    )
    .all(...params, pageSize, offset);

  const rows: MonitorRequestRow[] = pageRawRows.map((r) => {
    const cascadeId = String(r.cascade_id || '');
    const genIdx = Number(r.gen_idx || 0);
    return {
      id: `${cascadeId}:${genIdx}`,
      cascadeId,
      fallbackTitle: String(r.fallback_title || ''),
      isSubagent: Number(r.is_subagent) === 1,
      genIdx,
      stepIdx: Number(r.step_idx || 0),
      timestampMs: Number(r.ts_ms || 0),
      modelId: String(r.model_id || ''),
      model: String(r.model_monitor || ''),
      inputTokens: Number(r.input_tokens || 0),
      outputTokens: Number(r.output_tokens || 0),
      responseOutputTokens: Number(r.response_output_tokens || 0),
      thinkingOutputTokens: Number(r.thinking_output_tokens || 0),
      cacheReadTokens: Number(r.cache_read_tokens || 0),
      cacheWriteTokens: Number(r.cache_write_tokens || 0),
      cacheHitRate: r.hit_rate === null || r.hit_rate === undefined ? null : Number(r.hit_rate),
      prevCacheHitRate:
        r.prev_hit_rate === null || r.prev_hit_rate === undefined ? null : Number(r.prev_hit_rate),
      cacheDrop: Number(r.cache_drop) === 1,
      tps: r.tps === null || r.tps === undefined ? null : Number(r.tps),
      ttftSec: r.ttft_sec === null || r.ttft_sec === undefined ? null : Number(r.ttft_sec),
      streamSec: r.stream_sec === null || r.stream_sec === undefined ? null : Number(r.stream_sec),
      costUsd: r.cost_usd === null || r.cost_usd === undefined ? null : Number(r.cost_usd),
      costEstimated: Number(r.cost_estimated) === 1,
      longContext: Number(r.long_context) === 1,
      hasError: Number(r.has_error) === 1,
    };
  });

  const sumRateOut = Number(sumRow?.sum_rate_out || 0);
  const sumRateSec = Number(sumRow?.sum_rate_sec || 0);
  const sumCacheRead = Number(sumRow?.sum_cache_read || 0);
  const sumPrompt = Number(sumRow?.sum_prompt || 0);
  const costSamples = Number(sumRow?.cost_samples || 0);

  return {
    syncedAtMs: nowMs,
    conversationCount,
    totalDropCountAll,
    page,
    pageSize,
    totalPages,
    rows,
    summary: {
      totalCount,
      dropCount: Number(sumRow?.drop_count || 0),
      errorCount: Number(sumRow?.error_count || 0),
      totalTokens: Number(sumRow?.total_tokens || 0),
      avgTps: sumRateSec > 0 ? sumRateOut / sumRateSec : null,
      avgCacheHitRate: sumPrompt > 0 ? sumCacheRead / sumPrompt : null,
      totalCostUsd: costSamples > 0 ? Number(sumRow?.cost_sum || 0) : null,
      costEstimated: Number(sumRow?.cost_estimated) === 1,
    },
    models,
    sessions,
  };
}

function queryMonitorOverviewSql(
  db: LocalSqliteDb,
  rangeInput: unknown = '7d',
  nowMs = Date.now()
): MonitorOverviewSnapshot {
  const range = normalizeMonitorRange(rangeInput);
  const { startMs, prevStartMs, prevEndMs } = getRangeWindowMs(range, nowMs);

  const rangeClause = startMs !== null ? 'in_monitor = 1 AND ts_ms >= ?' : 'in_monitor = 1';
  const rangeParams = startMs !== null ? [startMs] : [];

  const sumRow = db
    .prepare(
      `SELECT
        COUNT(DISTINCT cascade_id) AS conv_cnt,
        COALESCE(SUM(total_tokens), 0) AS total_tokens,
        COALESCE(SUM(input_tokens), 0) AS input_tokens,
        COALESCE(SUM(output_tokens), 0) AS output_tokens,
        COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
        COALESCE(SUM(cache_write_tokens), 0) AS cache_write_tokens,
        COUNT(*) AS calls,
        COALESCE(SUM(has_error), 0) AS errors,
        COALESCE(SUM(cache_drop), 0) AS drop_count,
        COALESCE(SUM(CASE WHEN tps IS NOT NULL AND stream_sec >= ? AND stream_sec <= ? AND output_tokens > 0 THEN output_tokens ELSE 0 END), 0) AS sum_rate_out,
        COALESCE(SUM(CASE WHEN tps IS NOT NULL AND stream_sec >= ? AND stream_sec <= ? AND output_tokens > 0 THEN stream_sec ELSE 0 END), 0) AS sum_rate_sec,
        MAX(CASE WHEN tps IS NOT NULL AND stream_sec >= ? AND stream_sec <= ? AND output_tokens > 0 THEN tps ELSE NULL END) AS peak_tps,
        COALESCE(SUM(CASE WHEN cost_usd IS NOT NULL THEN cost_usd ELSE 0 END), 0) AS cost_sum,
        COALESCE(SUM(CASE WHEN cost_usd IS NOT NULL THEN 1 ELSE 0 END), 0) AS cost_samples,
        COALESCE(MAX(CASE WHEN cost_usd IS NOT NULL THEN cost_estimated ELSE 0 END), 0) AS cost_estimated,
        COALESCE(MAX(CASE WHEN cache_drop = 1 THEN input_tokens ELSE 0 END), 0) AS max_drop_input,
        MAX(CASE WHEN cache_drop = 1 AND cost_usd IS NOT NULL THEN cost_usd ELSE NULL END) AS max_drop_cost
       FROM usage_events
       WHERE ${rangeClause}`
    )
    .get(
      MONITOR_MIN_RATE_STREAM_SEC,
      MONITOR_MAX_SANE_STREAM_SEC,
      MONITOR_MIN_RATE_STREAM_SEC,
      MONITOR_MAX_SANE_STREAM_SEC,
      MONITOR_MIN_RATE_STREAM_SEC,
      MONITOR_MAX_SANE_STREAM_SEC,
      ...rangeParams
    );

  let prevTokens = 0;
  if (prevStartMs !== null && prevEndMs !== null) {
    const prevRow = db
      .prepare(
        'SELECT COALESCE(SUM(total_tokens), 0) AS tok FROM usage_events WHERE in_monitor = 1 AND ts_ms >= ? AND ts_ms < ?'
      )
      .get(prevStartMs, prevEndMs);
    prevTokens = Number(prevRow?.tok || 0);
  }

  // Merge active spans in O(1) memory via sorted streaming iteration.
  let activeSec = 0;
  let hasCur = false;
  let curStart = 0;
  let curEnd = 0;
  const spanStmt = db.prepare(
    `SELECT ts_ms, monitor_dur_sec FROM usage_events
     WHERE ${rangeClause} AND monitor_dur_sec > 0 AND ts_ms > 0
     ORDER BY ts_ms ASC`
  );
  for (const r of spanStmt.iterate(...rangeParams)) {
    const s = Number(r.ts_ms) / 1000;
    const e = s + Number(r.monitor_dur_sec);
    if (!hasCur) {
      hasCur = true;
      curStart = s;
      curEnd = e;
    } else if (s <= curEnd) {
      if (e > curEnd) curEnd = e;
    } else {
      activeSec += Math.max(0, curEnd - curStart);
      curStart = s;
      curEnd = e;
    }
  }
  if (hasCur) {
    activeSec += Math.max(0, curEnd - curStart);
  }

  // 84-day heatmap anchored to local midnight.
  const nowDate = new Date(nowMs);
  const todayMidnight = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate()
  ).getTime();
  const heatmapStartMs = todayMidnight - (MONITOR_HEATMAP_DAYS - 1) * DAY_MS;

  const dayRows = db
    .prepare(
      `SELECT day_key, COALESCE(SUM(total_tokens), 0) AS tokens, COUNT(*) AS calls,
              COALESCE(SUM(CASE WHEN cost_usd IS NOT NULL THEN cost_usd ELSE 0 END), 0) AS cost_usd
       FROM usage_events
       WHERE in_monitor = 1 AND ts_ms >= ?
       GROUP BY day_key`
    )
    .all(heatmapStartMs);
  const dayBuckets = new Map<string, { tokens: number; calls: number; costUsd: number }>();
  let maxDayTokens = 0;
  for (const r of dayRows) {
    const dk = String(r.day_key || '');
    const tokens = Number(r.tokens || 0);
    if (tokens > maxDayTokens) maxDayTokens = tokens;
    dayBuckets.set(dk, {
      tokens,
      calls: Number(r.calls || 0),
      costUsd: Number(r.cost_usd || 0),
    });
  }

  const heatmap: MonitorHeatmapDay[] = [];
  for (let i = 0; i < MONITOR_HEATMAP_DAYS; i += 1) {
    const ms = heatmapStartMs + i * DAY_MS;
    const dayKey = formatLocalDayKey(ms);
    const b = dayBuckets.get(dayKey);
    const tokens = b?.tokens ?? 0;
    let level: 0 | 1 | 2 | 3 | 4 = 0;
    if (tokens > 0 && maxDayTokens > 0) {
      const ratio = tokens / maxDayTokens;
      if (ratio >= 0.72) level = 4;
      else if (ratio >= 0.45) level = 3;
      else if (ratio >= 0.2) level = 2;
      else level = 1;
    }
    heatmap.push({
      dayKey,
      tokens,
      calls: b?.calls ?? 0,
      costUsd: b?.costUsd ?? 0,
      level,
    });
  }

  const totalTokens = Number(sumRow?.total_tokens || 0);
  const inputTokens = Number(sumRow?.input_tokens || 0);
  const outputTokens = Number(sumRow?.output_tokens || 0);
  const cacheReadTokens = Number(sumRow?.cache_read_tokens || 0);
  const cacheWriteTokens = Number(sumRow?.cache_write_tokens || 0);
  const promptSum = inputTokens + cacheReadTokens + cacheWriteTokens;

  const modelRows = db
    .prepare(
      `SELECT
        model_monitor AS model,
        COALESCE(SUM(total_tokens), 0) AS tokens,
        COUNT(*) AS calls,
        COALESCE(SUM(has_error), 0) AS errors,
        COALESCE(SUM(cache_drop), 0) AS drop_count,
        COALESCE(SUM(CASE WHEN tps IS NOT NULL AND stream_sec >= ? AND stream_sec <= ? AND output_tokens > 0 THEN output_tokens ELSE 0 END), 0) AS sum_out,
        COALESCE(SUM(CASE WHEN tps IS NOT NULL AND stream_sec >= ? AND stream_sec <= ? AND output_tokens > 0 THEN stream_sec ELSE 0 END), 0) AS sum_sec,
        COALESCE(SUM(cache_read_tokens), 0) AS sum_cache_read,
        COALESCE(SUM(input_tokens + cache_read_tokens + cache_write_tokens), 0) AS sum_prompt,
        COALESCE(SUM(CASE WHEN cost_usd IS NOT NULL THEN cost_usd ELSE 0 END), 0) AS cost_sum,
        COALESCE(SUM(CASE WHEN cost_usd IS NOT NULL THEN 1 ELSE 0 END), 0) AS cost_samples,
        COALESCE(MAX(CASE WHEN cost_usd IS NOT NULL THEN cost_estimated ELSE 0 END), 0) AS cost_estimated
       FROM usage_events
       WHERE ${rangeClause}
       GROUP BY model_monitor
       ORDER BY tokens DESC`
    )
    .all(
      MONITOR_MIN_RATE_STREAM_SEC,
      MONITOR_MAX_SANE_STREAM_SEC,
      MONITOR_MIN_RATE_STREAM_SEC,
      MONITOR_MAX_SANE_STREAM_SEC,
      ...rangeParams
    );

  const models: MonitorModelStat[] = modelRows.map((r) => {
    const mTokens = Number(r.tokens || 0);
    const mSumOut = Number(r.sum_out || 0);
    const mSumSec = Number(r.sum_sec || 0);
    const mSumCR = Number(r.sum_cache_read || 0);
    const mSumPrompt = Number(r.sum_prompt || 0);
    const mCostSamples = Number(r.cost_samples || 0);
    return {
      model: String(r.model || ''),
      tokens: mTokens,
      calls: Number(r.calls || 0),
      errors: Number(r.errors || 0),
      dropCount: Number(r.drop_count || 0),
      sharePct: totalTokens > 0 ? Math.round((mTokens / totalTokens) * 100) : 0,
      avgTps: mSumSec > 0 ? mSumOut / mSumSec : null,
      avgCacheHitRate: mSumPrompt > 0 ? mSumCR / mSumPrompt : null,
      costUsd: mCostSamples > 0 ? Number(r.cost_sum || 0) : null,
      costEstimated: Number(r.cost_estimated) === 1,
    };
  });

  const sparkRows = db
    .prepare(
      `SELECT ts_ms, tps, model_monitor
       FROM usage_events
       WHERE ${rangeClause} AND tps IS NOT NULL AND tps > 0
       ORDER BY ts_ms DESC, gen_idx DESC, cascade_id ASC
       LIMIT ?`
    )
    .all(...rangeParams, MONITOR_SPARKLINE_SAMPLES);
  const sparkline: MonitorSpeedPoint[] = sparkRows
    .map((r) => ({
      ts: Number(r.ts_ms || 0),
      tps: Number(r.tps || 0),
      model: String(r.model_monitor || ''),
    }))
    .reverse();

  const sumRateOut = Number(sumRow?.sum_rate_out || 0);
  const sumRateSec = Number(sumRow?.sum_rate_sec || 0);
  const costSamples = Number(sumRow?.cost_samples || 0);
  const dropCount = Number(sumRow?.drop_count || 0);
  const tokenDeltaPct =
    prevTokens > 0 && range !== 'all'
      ? Math.round(((totalTokens - prevTokens) / prevTokens) * 100)
      : null;

  return {
    syncedAtMs: nowMs,
    range,
    conversationCount: Number(sumRow?.conv_cnt || 0),
    summary: {
      totalTokens,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheWriteTokens,
      calls: Number(sumRow?.calls || 0),
      errors: Number(sumRow?.errors || 0),
      dropCount,
      avgCacheHitRate: promptSum > 0 ? cacheReadTokens / promptSum : null,
      avgTps: sumRateSec > 0 ? sumRateOut / sumRateSec : null,
      peakTps:
        sumRow?.peak_tps === null || sumRow?.peak_tps === undefined
          ? null
          : Number(sumRow.peak_tps),
      costUsd: costSamples > 0 ? Number(sumRow?.cost_sum || 0) : null,
      costEstimated: Number(sumRow?.cost_estimated) === 1,
      activeSec,
      tokenDeltaPct,
    },
    worstDrop: {
      count: dropCount,
      maxRecomputedInput: Number(sumRow?.max_drop_input || 0),
      maxDropCostUsd:
        sumRow?.max_drop_cost === null || sumRow?.max_drop_cost === undefined
          ? null
          : Number(sumRow.max_drop_cost),
    },
    heatmap,
    sparkline,
    models,
  };
}

function buildCalendarDayKeys(nowMs: number, weeks = HOME_CALENDAR_WEEKS): string[] {
  const today = new Date(nowMs);
  today.setHours(0, 0, 0, 0);
  const todayDowMon = (today.getDay() + 6) % 7;
  const thisWeekMon = new Date(today);
  thisWeekMon.setDate(today.getDate() - todayDowMon);
  const calStart = new Date(thisWeekMon);
  calStart.setDate(thisWeekMon.getDate() - (weeks - 1) * 7);

  const keys: string[] = [];
  for (const cur = new Date(calStart); cur <= today; cur.setDate(cur.getDate() + 1)) {
    keys.push(formatLocalDayKey(cur.getTime()));
  }
  return keys;
}

function buildTrailingDayKeys(endDate: Date, count: number): string[] {
  const keys: string[] = [];
  const start = new Date(endDate);
  start.setDate(endDate.getDate() - (count - 1));
  for (let i = 0; i < count; i += 1) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    keys.push(formatLocalDayKey(d.getTime()));
  }
  return keys;
}

function queryHomeAnalyticsSql(
  db: LocalSqliteDb,
  req: HomeAnalyticsRequest | undefined,
  nowMs = Date.now()
): HomeAnalyticsSnapshot {
  const range = normalizeHomeRange(req?.range);
  const requestedProject =
    typeof req?.projectId === 'string' && req.projectId.trim() ? req.projectId.trim() : 'all';

  const today = new Date(nowMs);
  today.setHours(0, 0, 0, 0);
  const todayKey = formatLocalDayKey(today.getTime());

  let curStartKey: string | null = null;
  let prevStartKey: string | null = null;
  let prevEndKey: string | null = null;
  let trendDayKeys: string[] = [];
  let spanDays = 1;

  if (range === 'today') {
    curStartKey = todayKey;
    const yest = new Date(today);
    yest.setDate(today.getDate() - 1);
    const yKey = formatLocalDayKey(yest.getTime());
    prevStartKey = yKey;
    prevEndKey = yKey;
    spanDays = 1;
  } else if (range === '7d') {
    const keys = buildTrailingDayKeys(today, 7);
    curStartKey = keys[0];
    const prevEnd = new Date(today);
    prevEnd.setDate(today.getDate() - 7);
    const prevKeys = buildTrailingDayKeys(prevEnd, 7);
    prevStartKey = prevKeys[0];
    prevEndKey = prevKeys[prevKeys.length - 1];
    trendDayKeys = keys;
    spanDays = 7;
  } else if (range === '30d') {
    const keys = buildTrailingDayKeys(today, 30);
    curStartKey = keys[0];
    const prevEnd = new Date(today);
    prevEnd.setDate(today.getDate() - 30);
    const prevKeys = buildTrailingDayKeys(prevEnd, 30);
    prevStartKey = prevKeys[0];
    prevEndKey = prevKeys[prevKeys.length - 1];
    trendDayKeys = keys;
    spanDays = 30;
  } else {
    curStartKey = null;
    prevStartKey = null;
    prevEndKey = null;
    trendDayKeys = buildTrailingDayKeys(today, 30);
  }

  const inCurRange = (dk: string): boolean =>
    dk <= todayKey && (curStartKey === null || dk >= curStartKey);
  const inPrevRange = (dk: string): boolean =>
    prevStartKey !== null && prevEndKey !== null && dk >= prevStartKey && dk <= prevEndKey;

  // Project summary totals pushed down to SQL.
  const projRows = db
    .prepare(
      `SELECT
        c.resolved_project_id AS pid,
        COALESCE(SUM(e.total_tokens), 0) AS all_tokens,
        COUNT(*) AS all_calls,
        COALESCE(SUM(CASE WHEN (? IS NULL OR e.day_key >= ?) THEN e.total_tokens ELSE 0 END), 0) AS cur_tokens,
        COALESCE(SUM(CASE WHEN (? IS NULL OR e.day_key >= ?) THEN 1 ELSE 0 END), 0) AS cur_calls,
        COUNT(DISTINCT CASE WHEN (? IS NULL OR e.day_key >= ?) THEN c.session_group_key ELSE NULL END) AS cur_sessions
       FROM usage_events e
       JOIN file_cursors c ON c.cascade_id = e.cascade_id
       WHERE e.in_home = 1 AND e.day_key <= ?
       GROUP BY c.resolved_project_id`
    )
    .all(curStartKey, curStartKey, curStartKey, curStartKey, curStartKey, curStartKey, todayKey);

  // Load lightweight merged active spans grouped by resolved project ID.
  const spansByProject = new Map<string, Array<[number, number]>>();
  const allSpans: Array<[number, number]> = [];
  for (const r of db
    .prepare(
      `SELECT c.resolved_project_id AS pid, s.start_sec, s.end_sec
       FROM conv_active_spans s
       JOIN file_cursors c ON c.cascade_id = s.cascade_id`
    )
    .iterate()) {
    const pid = String(r.pid || OUTSIDE_PROJECT_ID);
    const pair: [number, number] = [Number(r.start_sec), Number(r.end_sec)];
    allSpans.push(pair);
    let list = spansByProject.get(pid);
    if (!list) {
      list = [];
      spansByProject.set(pid, list);
    }
    list.push(pair);
  }

  const existingProjectIds = new Set<string>();
  const projectsWithAll: Array<HomeProjectSummary & { allTokens: number }> = [];
  for (const r of projRows) {
    const id = String(r.pid || OUTSIDE_PROJECT_ID);
    const allTokens = Number(r.all_tokens || 0);
    const allCalls = Number(r.all_calls || 0);
    if (allTokens <= 0 && allCalls <= 0) continue;
    existingProjectIds.add(id);
    const mergedProjSpans = mergeActiveSpans(spansByProject.get(id) ?? []);
    const projDist = distributeSpansByDayAndHour(mergedProjSpans);
    let rangeMins = 0;
    for (const [dk, mins] of projDist.byDay) {
      if (inCurRange(dk)) rangeMins += mins;
    }
    projectsWithAll.push({
      id,
      tokens: Number(r.cur_tokens || 0),
      calls: Number(r.cur_calls || 0),
      sessions: Number(r.cur_sessions || 0),
      minutes: Math.round(rangeMins * 10) / 10,
      allTokens,
    });
  }
  projectsWithAll.sort(
    (a, b) =>
      b.tokens - a.tokens ||
      b.calls - a.calls ||
      b.allTokens - a.allTokens ||
      a.id.localeCompare(b.id)
  );
  const projects: HomeProjectSummary[] = projectsWithAll.map(({ allTokens: _all, ...rest }) => rest);
  const topProjectEntry = projects.find((p) => p.tokens > 0 || p.calls > 0);
  const topProjectId = topProjectEntry ? topProjectEntry.id : '';

  // Also check file_cursors with spans even if no events, matching original projectMap.has(requestedProject).
  const activeProject =
    requestedProject === 'all' ||
    existingProjectIds.has(requestedProject) ||
    spansByProject.has(requestedProject)
      ? requestedProject
      : 'all';

  const projFilterSql = activeProject === 'all' ? '' : ' AND c.resolved_project_id = ?';
  const projParams = activeProject === 'all' ? [] : [activeProject];

  const mergedSpans = mergeActiveSpans(
    activeProject === 'all' ? allSpans : (spansByProject.get(activeProject) ?? [])
  );
  const activeDist = distributeSpansByDayAndHour(mergedSpans);

  // Per-day aggregation pushed down to SQL (52w calendar, streaks, trends, sparklines, current & previous summaries).
  const dayRows = db
    .prepare(
      `SELECT
        e.day_key,
        COALESCE(SUM(e.total_tokens), 0) AS tokens,
        COALESCE(SUM(e.input_tokens), 0) AS input,
        COALESCE(SUM(e.output_tokens), 0) AS output,
        COALESCE(SUM(e.cache_read_tokens), 0) AS cache_read,
        COALESCE(SUM(e.cache_write_tokens), 0) AS cache_write,
        COUNT(*) AS calls,
        COALESCE(SUM(e.has_error), 0) AS errors,
        COUNT(DISTINCT c.session_group_key) AS sessions
       FROM usage_events e
       JOIN file_cursors c ON c.cascade_id = e.cascade_id
       WHERE e.in_home = 1 AND e.day_key <= ?${projFilterSql}
       GROUP BY e.day_key`
    )
    .all(todayKey, ...projParams);

  const dayAgg = new Map<
    string,
    {
      tokens: number;
      input: number;
      output: number;
      cacheRead: number;
      cacheWrite: number;
      calls: number;
      errors: number;
      sessions: number;
    }
  >();

  let curTokens = 0;
  let curInput = 0;
  let curOutput = 0;
  let curCacheRead = 0;
  let curCacheWrite = 0;
  let curCalls = 0;
  let curErrors = 0;
  const curActiveDaySet = new Set<string>();
  let prevTokens = 0;
  let prevCalls = 0;

  for (const r of dayRows) {
    const dk = String(r.day_key || '');
    const tokens = Number(r.tokens || 0);
    const calls = Number(r.calls || 0);
    if (tokens <= 0 && calls <= 0) continue;
    const entry = {
      tokens,
      input: Number(r.input || 0),
      output: Number(r.output || 0),
      cacheRead: Number(r.cache_read || 0),
      cacheWrite: Number(r.cache_write || 0),
      calls,
      errors: Number(r.errors || 0),
      sessions: Number(r.sessions || 0),
    };
    dayAgg.set(dk, entry);

    if (inCurRange(dk)) {
      curTokens += entry.tokens;
      curInput += entry.input;
      curOutput += entry.output;
      curCacheRead += entry.cacheRead;
      curCacheWrite += entry.cacheWrite;
      curCalls += entry.calls;
      curErrors += entry.errors;
      curActiveDaySet.add(dk);
    } else if (inPrevRange(dk)) {
      prevTokens += entry.tokens;
      prevCalls += entry.calls;
    }
  }

  const curRangeWhere =
    curStartKey !== null
      ? `e.in_home = 1 AND e.day_key >= ? AND e.day_key <= ?${projFilterSql}`
      : `e.in_home = 1 AND e.day_key <= ?${projFilterSql}`;
  const curRangeParams = curStartKey !== null ? [curStartKey, todayKey, ...projParams] : [todayKey, ...projParams];

  const curSessionsCount = Number(
    db
      .prepare(
        `SELECT COUNT(DISTINCT c.session_group_key) AS cnt
         FROM usage_events e
         JOIN file_cursors c ON c.cascade_id = e.cascade_id
         WHERE ${curRangeWhere}`
      )
      .get(...curRangeParams)?.cnt || 0
  );

  // 7x24 hourly matrix pushed down to SQL.
  const hourlyMatrix: HomeHourlyCell[][] = Array.from({ length: 7 }, () =>
    Array.from({ length: 24 }, () => ({ tokens: 0, calls: 0, minutes: 0 }))
  );
  const hourlyRows = db
    .prepare(
      `SELECT e.dow_local, e.hour_local, COALESCE(SUM(e.total_tokens), 0) AS tokens, COUNT(*) AS calls
       FROM usage_events e
       JOIN file_cursors c ON c.cascade_id = e.cascade_id
       WHERE ${curRangeWhere}
       GROUP BY e.dow_local, e.hour_local`
    )
    .all(...curRangeParams);
  for (const r of hourlyRows) {
    const dow = Number(r.dow_local);
    const h = Number(r.hour_local);
    if (dow >= 0 && dow < 7 && h >= 0 && h < 24) {
      hourlyMatrix[dow][h].tokens = Number(r.tokens || 0);
      hourlyMatrix[dow][h].calls = Number(r.calls || 0);
    }
  }

  // Today's 24-hour breakdown pushed down to SQL.
  const todayHourly: HomeTrendItem[] = Array.from({ length: 24 }, (_, h) => ({
    key: `${todayKey}|${pad2(h)}`,
    label: `${pad2(h)}:00`,
    tokens: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    calls: 0,
    minutes: 0,
  }));
  const todayHourRows = db
    .prepare(
      `SELECT e.hour_local,
              COALESCE(SUM(e.total_tokens), 0) AS tokens,
              COALESCE(SUM(e.input_tokens), 0) AS input,
              COALESCE(SUM(e.output_tokens), 0) AS output,
              COALESCE(SUM(e.cache_read_tokens), 0) AS cache_read,
              COUNT(*) AS calls
       FROM usage_events e
       JOIN file_cursors c ON c.cascade_id = e.cascade_id
       WHERE e.in_home = 1 AND e.day_key = ?${projFilterSql}
       GROUP BY e.hour_local`
    )
    .all(todayKey, ...projParams);
  for (const r of todayHourRows) {
    const h = Number(r.hour_local);
    if (h >= 0 && h < 24) {
      todayHourly[h].tokens = Number(r.tokens || 0);
      todayHourly[h].input = Number(r.input || 0);
      todayHourly[h].output = Number(r.output || 0);
      todayHourly[h].cacheRead = Number(r.cache_read || 0);
      todayHourly[h].calls = Number(r.calls || 0);
    }
  }

  // Attribute active minutes to current/previous periods, hourlyMatrix, and todayHourly.
  let curMinutes = 0;
  let prevMinutes = 0;
  for (const [dk, mins] of activeDist.byDay) {
    if (dk > todayKey) continue;
    if (inCurRange(dk)) {
      curMinutes += mins;
      if (mins > 0 && !curActiveDaySet.has(dk) && dayAgg.has(dk)) {
        curActiveDaySet.add(dk);
      }
    } else if (inPrevRange(dk)) {
      prevMinutes += mins;
    }
  }

  for (const [hk, mins] of activeDist.byDayHour) {
    const sep = hk.indexOf('|');
    if (sep < 0) continue;
    const dk = hk.slice(0, sep);
    const h = Number(hk.slice(sep + 1));
    if (dk > todayKey || !Number.isInteger(h) || h < 0 || h > 23) continue;
    if (inCurRange(dk)) {
      const dowMon = (parseLocalDayKey(dk).getDay() + 6) % 7;
      hourlyMatrix[dowMon][h].minutes += mins;
      if (dk === todayKey) {
        todayHourly[h].minutes += mins;
      }
    }
  }

  for (let r = 0; r < 7; r += 1) {
    for (let h = 0; h < 24; h += 1) {
      hourlyMatrix[r][h].minutes = Math.round(hourlyMatrix[r][h].minutes * 10) / 10;
    }
  }
  for (let h = 0; h < 24; h += 1) {
    todayHourly[h].minutes = Math.round(todayHourly[h].minutes * 10) / 10;
  }

  if (range === 'all') {
    const sortedDays = [...dayAgg.keys()].sort();
    if (sortedDays.length > 0) {
      const first = parseLocalDayKey(sortedDays[0]).getTime();
      spanDays = Math.max(1, Math.round((today.getTime() - first) / 86_400_000) + 1);
    } else {
      spanDays = 1;
    }
  }

  const calKeys = buildCalendarDayKeys(nowMs, HOME_CALENDAR_WEEKS);
  const calendar: HomeCalendarCell[] = [];
  let activeDays52w = 0;
  for (const dk of calKeys) {
    const dEntry = dayAgg.get(dk);
    const mins = Math.round((activeDist.byDay.get(dk) ?? 0) * 10) / 10;
    const tokens = dEntry?.tokens ?? 0;
    const calls = dEntry?.calls ?? 0;
    const errors = dEntry?.errors ?? 0;
    const sessions = dEntry?.sessions ?? 0;
    if (calls > 0 || tokens > 0) activeDays52w += 1;
    calendar.push({ date: dk, tokens, calls, errors, minutes: mins, sessions });
  }

  const allActiveDates = new Set<string>();
  for (const [dk, dEntry] of dayAgg) {
    if (dEntry.calls > 0 || dEntry.tokens > 0) allActiveDates.add(dk);
  }
  let currentDays = 0;
  {
    const cursor = new Date(today);
    if (!allActiveDates.has(formatLocalDayKey(cursor.getTime()))) {
      cursor.setDate(cursor.getDate() - 1);
    }
    while (allActiveDates.has(formatLocalDayKey(cursor.getTime()))) {
      currentDays += 1;
      cursor.setDate(cursor.getDate() - 1);
    }
  }

  let longestDays = 0;
  const sortedActive = [...allActiveDates].sort();
  let run = 0;
  let prevDayMs = 0;
  for (const dk of sortedActive) {
    const ms = parseLocalDayKey(dk).getTime();
    if (prevDayMs > 0 && Math.round((ms - prevDayMs) / 86_400_000) === 1) {
      run += 1;
    } else {
      run = 1;
    }
    if (run > longestDays) longestDays = run;
    prevDayMs = ms;
  }

  const trendItems: HomeTrendItem[] =
    range === 'today'
      ? todayHourly
      : trendDayKeys.map((dk) => {
          const dEntry = dayAgg.get(dk);
          const mins = Math.round((activeDist.byDay.get(dk) ?? 0) * 10) / 10;
          return {
            key: dk,
            label: dk,
            tokens: dEntry?.tokens ?? 0,
            input: dEntry?.input ?? 0,
            output: dEntry?.output ?? 0,
            cacheRead: dEntry?.cacheRead ?? 0,
            calls: dEntry?.calls ?? 0,
            minutes: mins,
          };
        });

  const last14Keys = buildTrailingDayKeys(today, HOME_SPARKLINE_DAYS);
  const active14d = last14Keys.map((dk) => {
    const dEntry = dayAgg.get(dk);
    return Boolean(dEntry && (dEntry.calls > 0 || dEntry.tokens > 0));
  });
  const sparkline: HomeSparklineData =
    range === 'today'
      ? {
          isHourly: true,
          minutes: todayHourly.map((h) => h.minutes),
          tokens: todayHourly.map((h) => h.tokens),
          calls: todayHourly.map((h) => h.calls),
          active14d,
        }
      : {
          isHourly: false,
          minutes: last14Keys.map((dk) => Math.round((activeDist.byDay.get(dk) ?? 0) * 10) / 10),
          tokens: last14Keys.map((dk) => dayAgg.get(dk)?.tokens ?? 0),
          calls: last14Keys.map((dk) => dayAgg.get(dk)?.calls ?? 0),
          active14d,
        };

  // Model distribution & recent 24 health outcomes pushed down to SQL.
  const rawModelRows = db
    .prepare(
      `SELECT
        e.model_home AS id,
        COALESCE(SUM(e.total_tokens), 0) AS tokens,
        COALESCE(SUM(e.input_tokens), 0) AS input,
        COALESCE(SUM(e.output_tokens), 0) AS output,
        COALESCE(SUM(e.cache_read_tokens), 0) AS cache_read,
        COUNT(*) AS calls,
        COALESCE(SUM(e.has_error), 0) AS errors,
        COALESCE(SUM(e.home_dur_sec), 0) AS dur_sec
       FROM usage_events e
       JOIN file_cursors c ON c.cascade_id = e.cascade_id
       WHERE ${curRangeWhere}
       GROUP BY e.model_home`
    )
    .all(...curRangeParams)
    .map((r) => ({
      id: String(r.id || ''),
      tokens: Number(r.tokens || 0),
      input: Number(r.input || 0),
      output: Number(r.output || 0),
      cacheRead: Number(r.cache_read || 0),
      calls: Number(r.calls || 0),
      errors: Number(r.errors || 0),
      durSec: Number(r.dur_sec || 0),
    }))
    .filter((m) => m.tokens > 0 || m.calls > 0)
    .sort((a, b) => b.tokens - a.tokens || b.calls - a.calls || a.id.localeCompare(b.id));

  const recentOutcomeRows = db
    .prepare(
      `SELECT model_home, ts_ms, gen_idx, has_error FROM (
        SELECT e.model_home, e.ts_ms, e.gen_idx, e.has_error,
               ROW_NUMBER() OVER (PARTITION BY e.model_home ORDER BY e.ts_ms DESC, e.gen_idx DESC) AS rn
        FROM usage_events e
        JOIN file_cursors c ON c.cascade_id = e.cascade_id
        WHERE ${curRangeWhere}
      ) WHERE rn <= ?
      ORDER BY model_home, ts_ms ASC, gen_idx ASC`
    )
    .all(...curRangeParams, HOME_MODEL_HEALTH_SLOTS);

  const modelEventsMap = new Map<string, Array<[number, number, 0 | 1]>>();
  for (const r of recentOutcomeRows) {
    const mName = String(r.model_home || '');
    const tsMs = Number(r.ts_ms || 0);
    const genIdx = Number(r.gen_idx || 0);
    const ok: 0 | 1 = Number(r.has_error) === 1 ? 0 : 1;
    let list = modelEventsMap.get(mName);
    if (!list) {
      list = [];
      modelEventsMap.set(mName, list);
    }
    list.push([tsMs, genIdx, ok]);
  }

  const toRecentOutcomes = (
    events: Array<[number, number, 0 | 1]> | undefined
  ): HomeCallOutcome[] => {
    if (!events || events.length === 0) return [];
    const sorted = events.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const tail = sorted.slice(-HOME_MODEL_HEALTH_SLOTS);
    return tail.map(([, , ok]) => (ok === 1 ? 'ok' : 'err'));
  };

  const sumDurSec = rawModelRows.reduce((acc, m) => acc + m.durSec, 0);
  const sumCalls = rawModelRows.reduce((acc, m) => acc + m.calls, 0);

  const models: HomeModelStat[] = rawModelRows.slice(0, 6).map((m) => {
    const denom = m.cacheRead + m.input;
    const weight = sumDurSec > 0 ? m.durSec / sumDurSec : sumCalls > 0 ? m.calls / sumCalls : 0;
    return {
      id: m.id,
      tokens: m.tokens,
      input: m.input,
      output: m.output,
      cacheRead: m.cacheRead,
      calls: m.calls,
      errors: m.errors,
      minutes: Math.round(curMinutes * weight * 10) / 10,
      cacheHitRate: denom > 0 ? m.cacheRead / denom : null,
      recentOutcomes: toRecentOutcomes(modelEventsMap.get(m.id)),
    };
  });

  if (rawModelRows.length > 6) {
    let oTok = 0;
    let oIn = 0;
    let oOut = 0;
    let oCR = 0;
    let oCalls = 0;
    let oErrors = 0;
    let oDur = 0;
    const oEvents: Array<[number, number, 0 | 1]> = [];
    for (let i = 6; i < rawModelRows.length; i += 1) {
      const m = rawModelRows[i];
      oTok += m.tokens;
      oIn += m.input;
      oOut += m.output;
      oCR += m.cacheRead;
      oCalls += m.calls;
      oErrors += m.errors;
      oDur += m.durSec;
      const evs = modelEventsMap.get(m.id);
      if (evs) {
        for (const triple of evs) oEvents.push(triple);
      }
    }
    const oDenom = oCR + oIn;
    const oWeight = sumDurSec > 0 ? oDur / sumDurSec : sumCalls > 0 ? oCalls / sumCalls : 0;
    models.push({
      id: 'Other',
      tokens: oTok,
      input: oIn,
      output: oOut,
      cacheRead: oCR,
      calls: oCalls,
      errors: oErrors,
      minutes: Math.round(curMinutes * oWeight * 10) / 10,
      cacheHitRate: oDenom > 0 ? oCR / oDenom : null,
      recentOutcomes: toRecentOutcomes(oEvents),
    });
  }

  const totalCacheDenom = curCacheRead + curInput;
  const cacheHitRate = totalCacheDenom > 0 ? curCacheRead / totalCacheDenom : null;
  const topModel = models.length > 0 ? models[0].id : '';
  const summary: HomePeriodSummary = {
    tokens: curTokens,
    input: curInput,
    output: curOutput,
    cacheRead: curCacheRead,
    cacheWrite: curCacheWrite,
    calls: curCalls,
    errors: curErrors,
    sessions: curSessionsCount,
    activeDays: curActiveDaySet.size,
    spanDays,
    minutes: Math.round(curMinutes * 10) / 10,
    cacheHitRate,
    topModel,
    topProjectId,
  };

  const previous: HomePeriodComparison | null =
    prevStartKey !== null
      ? {
          tokens: prevTokens,
          calls: prevCalls,
          minutes: Math.round(prevMinutes * 10) / 10,
        }
      : null;

  const timeRhythm = computeRhythmBreakdown(hourlyMatrix, 'minutes');
  const activeProjects = projects.filter((p) => p.tokens > 0 || p.calls > 0);
  const totalProjectTokens = activeProjects.reduce((acc, p) => acc + p.tokens, 0);
  const topProjectShare =
    activeProjects.length >= 2 && totalProjectTokens > 0
      ? activeProjects[0].tokens / totalProjectTokens
      : 0;

  return {
    generatedAtMs: nowMs,
    range,
    projectId: activeProject,
    projects,
    summary,
    previous,
    pace: resolveHomePersona({
      summary,
      previous,
      range,
      projectId: activeProject,
      lateNightPct: timeRhythm.lateNightPct,
      weekendPct: timeRhythm.weekendPct,
      streakDays: currentDays,
      topProjectShare,
      activeProjectCount: activeProjects.length,
    }),
    sparkline,
    streak: {
      currentDays,
      longestDays,
      activeDays52w,
    },
    calendar,
    hourlyMatrix,
    trend: {
      isHourly: range === 'today',
      items: trendItems,
    },
    models,
  };
}

export interface UsageStoreOptions {
  idleEvictMs?: number;
  legacyJsonFiles?: readonly string[];
}

export interface UsageStore {
  queryMonitorRequests(
    query: (MonitorRequestsQuery & { force?: boolean }) | undefined,
    conversationsDir: string,
    cacheFile?: string,
    nowMs?: number
  ): Promise<MonitorRequestsResponse>;
  getMonitorOverview(
    req: (MonitorOverviewRequest & { force?: boolean }) | undefined,
    conversationsDir: string,
    cacheFile?: string,
    nowMs?: number
  ): Promise<MonitorOverviewResponse>;
  getHomeAnalytics(
    req: HomeAnalyticsRequest | undefined,
    conversationsDir: string,
    cacheFile?: string,
    nowMs?: number
  ): Promise<HomeAnalyticsResponse>;
  clear(): void;
  close(): void;
}

/**
 * Shared local SQLite incremental usage store backing both Monitor and Home Analytics.
 * Replaces monolithic JSON disk caches with cursor-indexed SQLite tables and SQL pagination/aggregation.
 */
export function createUsageStore(options?: UsageStoreOptions): UsageStore {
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

  const ensureStoreOpen = async (
    dbPath: string
  ): Promise<{ db: LocalSqliteDb | null; DatabaseSync: DatabaseSyncCtor | null; error?: string }> => {
    const DatabaseSync = await loadDatabaseSync();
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
      }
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

  const ensureRefreshed = async (
    conversationsDir: string,
    cacheFile: string | undefined,
    force: boolean
  ): Promise<{ ok: boolean; db?: LocalSqliteDb; error?: string }> => {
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
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code === 'ENOENT' || code === 'ENOTDIR') {
          failedSignatures.clear();
          storeDb.exec('BEGIN; DELETE FROM usage_events; DELETE FROM conv_active_spans; DELETE FROM file_cursors; COMMIT;');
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

      const dbFiles: Array<{ cascadeId: string; dbPath: string }> = [];
      const presentIds = new Set<string>();
      for (const name of entries) {
        const match = name.match(UUID_DB_RE);
        if (!match) continue;
        const cascadeId = match[1].toLowerCase();
        presentIds.add(cascadeId);
        dbFiles.push({ cascadeId, dbPath: path.join(conversationsDir, name) });
      }

      const cursors = readAllCursorMeta(storeDb);
      let dirty = false;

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

      if (toSync.length > 0) {
        toSync.sort((a, b) => b.mtimeMs - a.mtimeMs);
        for (const item of toSync) {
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
          } else {
            failedSignatures.set(item.cascadeId, {
              signature: item.signature,
              failedAtMs: Date.now(),
            });
          }
          await yieldEventLoop();
        }
      }

      if (dirty) {
        recomputeResolvedProjectAndSessionKeys(storeDb);
        try {
          storeDb.exec('PRAGMA wal_checkpoint(PASSIVE); PRAGMA shrink_memory;');
        } catch {}
      } else {
        try {
          storeDb.exec('PRAGMA shrink_memory;');
        } catch {}
      }

      if (dbPath !== ':memory:' && legacyJsonFiles.length > 0) {
        await cleanupLegacyJsonFiles(legacyJsonFiles);
      }

      lastDirSig = await readDirSignatureAsync(conversationsDir);
      lastStatAtMs = Date.now();
      return { ok: true };
    })();

    inflightRefresh = run;
    try {
      const res = await run;
      return res.ok ? { ok: true, db: storeDb } : { ok: false, error: res.error };
    } finally {
      if (inflightRefresh === run) {
        inflightRefresh = null;
      }
      touchIdleEviction();
    }
  };

  return {
    async queryMonitorRequests(
      query: (MonitorRequestsQuery & { force?: boolean }) | undefined,
      conversationsDir: string,
      cacheFile?: string,
      nowMs = Date.now()
    ): Promise<MonitorRequestsResponse> {
      const refresh = await ensureRefreshed(conversationsDir, cacheFile, Boolean(query?.force));
      if (!refresh.ok || !refresh.db) {
        return { ok: false, snapshot: null, error: refresh.error };
      }
      const snapshot = queryMonitorRequestsSql(refresh.db, query, nowMs);
      try {
        refresh.db.exec('PRAGMA shrink_memory;');
      } catch {}
      return { ok: true, snapshot };
    },

    async getMonitorOverview(
      req: (MonitorOverviewRequest & { force?: boolean }) | undefined,
      conversationsDir: string,
      cacheFile?: string,
      nowMs = Date.now()
    ): Promise<MonitorOverviewResponse> {
      const refresh = await ensureRefreshed(conversationsDir, cacheFile, Boolean(req?.force));
      if (!refresh.ok || !refresh.db) {
        return { ok: false, snapshot: null, error: refresh.error };
      }
      const snapshot = queryMonitorOverviewSql(refresh.db, req?.range, nowMs);
      try {
        refresh.db.exec('PRAGMA shrink_memory;');
      } catch {}
      return { ok: true, snapshot };
    },

    async getHomeAnalytics(
      req: HomeAnalyticsRequest | undefined,
      conversationsDir: string,
      cacheFile?: string,
      nowMs = Date.now()
    ): Promise<HomeAnalyticsResponse> {
      const refresh = await ensureRefreshed(conversationsDir, cacheFile, false);
      if (!refresh.ok || !refresh.db) {
        return { ok: false, snapshot: null, error: refresh.error };
      }
      const snapshot = queryHomeAnalyticsSql(refresh.db, req, nowMs);
      try {
        refresh.db.exec('PRAGMA shrink_memory;');
      } catch {}
      return { ok: true, snapshot };
    },

    clear() {
      clearIdleTimer();
      closeActiveDb();
      activeDbPath = '';
      activeConvDir = '';
      failedSignatures.clear();
      lastStatAtMs = 0;
      lastDirSig = null;
    },

    close() {
      clearIdleTimer();
      closeActiveDb();
      activeDbPath = '';
      activeConvDir = '';
      failedSignatures.clear();
      lastStatAtMs = 0;
      lastDirSig = null;
    },
  };
}
