import fs from 'node:fs';
import {
  MAX_SINGLE_CALL_DUR_SEC as HOME_MAX_SINGLE_CALL_DUR_SEC,
  mergeActiveSpans,
  normalizeHomeModelName,
  normalizeHomeProjectId,
  OUTSIDE_PROJECT_ID,
} from '../../shared/features/home.ts';
import {
  CACHE_DROP_MIN_PREV_PROMPT,
  computeCacheHitRate,
  computeSafeMonitorTps,
  detectCacheDrop,
  MONITOR_MAX_SANE_STREAM_SEC,
  MONITOR_MAX_SANE_TTFT_SEC,
  normalizeMonitorModelName,
  pad2,
} from '../../shared/features/monitor.ts';
import {
  estimateRowCostUsd,
  parseGenMetadataBlob,
  parseParentReferenceBlob,
  parseStepMetadataTimestampMs,
  parseTrajectoryMetadataBlob,
  parseUserStepPayload,
  type ParsedParentReference,
} from '../../shared/features/telemetry.ts';
import {
  closeReadOnlyHostDb,
  getSqliteFileStatInfo,
  openReadOnlyHostDb,
  type DatabaseSyncCtor,
  type SqliteDatabaseLike,
  type SqliteStatementLike,
} from '../core/sqlite.ts';
import {
  MONITOR_MAX_SINGLE_CALL_DUR_SEC,
  readAllCursorMeta,
  type CursorMetaRow,
  type LocalSqliteDb,
} from './schema.ts';

const USER_INPUT_STEP_TYPE = 14;
const MAX_FALLBACK_TITLE_LEN = 48;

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

export function getDbFileSignature(dbPath: string): { signature: string; mtimeMs: number } | null {
  return getSqliteFileStatInfo(dbPath);
}

export async function readDirSignatureAsync(dir: string): Promise<string | null> {
  try {
    const st = await fs.promises.stat(dir, { bigint: true });
    return `${st.mtimeNs}:${st.ctimeNs}:${st.size}`;
  } catch {
    return null;
  }
}

export function computeForeignForkCutoff(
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

export function recomputeResolvedProjectAndSessionKeys(db: LocalSqliteDb): void {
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

interface PreparedSyncStmts {
  selectSpans: ReturnType<LocalSqliteDb['prepare']>;
  insertEvent: ReturnType<LocalSqliteDb['prepare']>;
  insertSpan: ReturnType<LocalSqliteDb['prepare']>;
  upsertCursor: ReturnType<LocalSqliteDb['prepare']>;
  delAllEvents: ReturnType<LocalSqliteDb['prepare']>;
  delTailEvents: ReturnType<LocalSqliteDb['prepare']>;
  delSpans: ReturnType<LocalSqliteDb['prepare']>;
}

const syncStmtCache = new WeakMap<LocalSqliteDb, PreparedSyncStmts>();

function getPreparedSyncStmts(storeDb: LocalSqliteDb): PreparedSyncStmts {
  let cached = syncStmtCache.get(storeDb);
  if (cached) return cached;
  cached = {
    selectSpans: storeDb.prepare(
      'SELECT start_sec, end_sec FROM conv_active_spans WHERE cascade_id = ? ORDER BY start_sec ASC'
    ),
    insertEvent: storeDb.prepare(`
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
    `),
    insertSpan: storeDb.prepare(
      'INSERT OR REPLACE INTO conv_active_spans (cascade_id, start_sec, end_sec) VALUES (?, ?, ?)'
    ),
    upsertCursor: storeDb.prepare(`
      INSERT OR REPLACE INTO file_cursors (
        cascade_id, signature, dedup_cutoff_step_idx, parent_refs_json,
        last_gen_idx, last_step_idx, last_step_ts_ms, project_id,
        resolved_project_id, session_group_key, is_subagent,
        parent_cascade_id, root_cascade_id, fallback_title, fallback_title_lower,
        created_at_ms, last_active_ms, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
    delAllEvents: storeDb.prepare('DELETE FROM usage_events WHERE cascade_id = ?'),
    delTailEvents: storeDb.prepare('DELETE FROM usage_events WHERE cascade_id = ? AND gen_idx >= ?'),
    delSpans: storeDb.prepare('DELETE FROM conv_active_spans WHERE cascade_id = ?'),
  };
  syncStmtCache.set(storeDb, cached);
  return cached;
}

function spansEqual(
  a: readonly (readonly [number, number])[],
  b: readonly (readonly [number, number])[]
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]![0] !== b[i]![0] || a[i]![1] !== b[i]![1]) return false;
  }
  return true;
}

export function syncSingleConversationDb(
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
    const userStepTimes: Array<[number, number]> = [];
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
      // Field 1 (createdAt) sits at offset 0 of steps.metadata, whereas tool steps (132) can
      // carry 90+ KB payloads in later fields. Read a 64-byte head slice first and fall back to
      // the full BLOB only if wire ordering places field 1 past byte 64.
      const STEP_META_HEAD_BYTES = 64;
      const stmt = srcDb.prepare(
        `SELECT idx, step_type, CASE WHEN LENGTH(metadata) <= ${STEP_META_HEAD_BYTES} THEN metadata ELSE SUBSTR(metadata, 1, ${STEP_META_HEAD_BYTES}) END AS meta_head, LENGTH(metadata) AS meta_len FROM steps WHERE idx > ? AND +step_type IN (14, 15, 101, 132) AND metadata IS NOT NULL ORDER BY idx ASC`
      );
      let fullMetaStmt: SqliteStatementLike | null = null;
      for (const row of stmt.iterate(stepFloor)) {
        const idx = typeof row.idx === 'number' ? row.idx : Number(row.idx);
        const stepType = typeof row.step_type === 'number' ? row.step_type : Number(row.step_type);
        const headBytes = toUint8Array(row.meta_head);
        if (!headBytes || !Number.isFinite(idx)) continue;
        if (idx > lastStepIdx) lastStepIdx = idx;
        let ms = parseStepMetadataTimestampMs(headBytes);
        if (ms === null && Number(row.meta_len) > STEP_META_HEAD_BYTES) {
          if (!fullMetaStmt) {
            fullMetaStmt = srcDb.prepare('SELECT metadata FROM steps WHERE idx = ?');
          }
          const fullRow = fullMetaStmt.get(idx);
          const fullBytes = fullRow ? toUint8Array(fullRow.metadata) : null;
          if (fullBytes) ms = parseStepMetadataTimestampMs(fullBytes);
        }
        if (ms !== null && ms > 0) {
          if (stepType === 15) {
            stepTimes.push([idx, ms]);
            lastStepTsMs = ms;
          } else if (stepType === USER_INPUT_STEP_TYPE) {
            userStepTimes.push([idx, ms]);
          }
          const sec = ms / 1000;
          rawSpans.push([sec, sec]);
          if (ms > lastActiveMs) lastActiveMs = ms;
        }
      }
      if (stepTimes.length === 0 && userStepTimes.length > 0 && lastStepTsMs === 0) {
        lastStepTsMs = userStepTimes[userStepTimes.length - 1][1];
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
    let fallbackUserStepLookupStmt: SqliteStatementLike | null = null;
    const stepLookupCache = new Map<number, number>();
    const fullEffectiveStepTimes = stepTimes.length > 0 ? stepTimes : userStepTimes;

    const resolveTsForStep = (maxStepIdx: number): number => {
      if (!canIncremental) {
        return lookupTimestampAtStep(fullEffectiveStepTimes, maxStepIdx, createdAtMs);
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
          // Fall back to user step or cursor timestamp.
        }
      }
      if (userStepTimes.length > 0 && maxStepIdx >= userStepTimes[0][0]) {
        const ms = lookupTimestampAtStep(userStepTimes, maxStepIdx, lastStepTsMs || createdAtMs);
        stepLookupCache.set(maxStepIdx, ms);
        return ms;
      }
      if (tables.has('steps')) {
        try {
          if (!fallbackUserStepLookupStmt) {
            fallbackUserStepLookupStmt = srcDb!.prepare(
              'SELECT metadata FROM steps WHERE idx <= ? AND idx > ? AND step_type = 14 AND metadata IS NOT NULL ORDER BY idx DESC LIMIT 1'
            );
          }
          const hit = fallbackUserStepLookupStmt.get(maxStepIdx, dedupCutoffStepIdx);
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

    const stmts = getPreparedSyncStmts(storeDb);
    let mergedSpans: Array<[number, number]> | null = null;
    if (!canIncremental) {
      mergedSpans = mergeActiveSpans(rawSpans);
    } else if (rawSpans.length > 0) {
      const prevSpans: Array<[number, number]> = [];
      for (const sRow of stmts.selectSpans.iterate(cascadeId)) {
        prevSpans.push([Number(sRow.start_sec), Number(sRow.end_sec)]);
      }
      const combined = prevSpans.concat(rawSpans);
      const nextMerged = mergeActiveSpans(combined);
      if (!spansEqual(prevSpans, nextMerged)) {
        mergedSpans = nextMerged;
      }
    }

    const finalLastActiveMs = lastActiveMs || createdAtMs;
    const parentRefsJson = parentRefs.length > 0 ? JSON.stringify(parentRefs) : '';

    storeDb.exec('BEGIN');
    try {
      if (!canIncremental) {
        stmts.delAllEvents.run(cascadeId);
      } else {
        stmts.delTailEvents.run(cascadeId, incrementalStartGenIdx);
      }

      for (const ev of newEvents) {
        stmts.insertEvent.run(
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
        stmts.delSpans.run(cascadeId);
        for (const [sSec, eSec] of mergedSpans) {
          stmts.insertSpan.run(cascadeId, sSec, eSec);
        }
      }

      stmts.upsertCursor.run(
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
