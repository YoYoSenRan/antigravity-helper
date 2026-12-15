import path from 'node:path';
import type {
  QuotaPoolKind,
  QuotaUsageQueryOptions,
  QuotaUsageQueryWindow,
  QuotaUsageSnapshot,
} from '../../shared/features/quota.ts';
import {
  cloneTelemetryAccumulator,
  createTelemetryAccumulator,
  finalizeTelemetrySnapshot,
  ingestGenMetadataRow,
  mergeTimeIntervalsMs,
  parseGenMetadataBlob,
  parseStepMetadataTimestampMs,
  parseStepMetadataTiming,
  parseUserStepPayload,
  resolveToolExecutionInterval,
  sumTimeIntervalsSec,
  type ConversationTelemetrySnapshot,
  type ModelSpeedBaselines,
  type ParsedGenMetadataRow,
  type TelemetryAccumulator,
  type TimeIntervalMs,
} from '../../shared/features/telemetry.ts';
import {
  closeReadOnlyHostDb,
  getSqliteFileStatInfoAsync,
  loadDatabaseSync,
  openReadOnlyHostDb,
  type SqliteDatabaseLike,
  type SqliteStatementLike,
} from '../core/sqlite.ts';
import { createUsageStore, type UsageStore } from '../usage/store.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CACHE_ENTRIES = 16;
const CACHE_IDLE_EVICT_MS = 5 * 60_000;
const BASELINE_CACHE_TTL_MS = 60_000;
const BASELINE_PENDING_TTL_MS = 2_000;
const BASELINE_COLD_SYNC_BUDGET_MS = 250;
const MAX_BASELINE_CACHE_ENTRIES = 32;
const MAX_CACHED_STEP_TS_ENTRIES = 512;
const MAX_QUOTA_WINDOWS = 16;
const MAX_QUOTA_WINDOW_SPAN_MS = 31 * 24 * 60 * 60 * 1000;
const USER_INPUT_STEP_TYPE = 14;
const TOOL_STEP_TYPE = 132;
const MAX_PENDING_TOOL_RECHECK = 32;
const VALID_QUOTA_POOLS: ReadonlySet<string> = new Set<QuotaPoolKind>([
  'gemini',
  'claude',
  'openai',
  'third_party',
  'other',
]);

function iterateRows(
  stmt: SqliteStatementLike,
  ...params: unknown[]
): Iterable<Record<string, unknown>> {
  return typeof stmt.iterate === 'function' ? stmt.iterate(...params) : stmt.all(...params);
}

interface CachedConversationEntry {
  signature: string;
  sealedAcc: TelemetryAccumulator;
  sealedMaxIdx: number;
  sealedStepMaxIdx: number;
  stepTsMap: Map<number, number>;
  turnCount: number;
  stepCount: number;
  toolIntervals: TimeIntervalMs[];
  pendingToolStepIdxs: Set<number>;
  startedAtMs: number | null;
  startedAtChecked: boolean;
  lastUserStepIdx: number;
  lastUserInputMs: number | null;
  lastUserMessage: string;
  snapshot: ConversationTelemetrySnapshot;
}

function resolveStepTimestampMs(
  stepIdx: number,
  stepTsMap: ReadonlyMap<number, number>,
  fallbackMs: number,
  lookupDbStepTs?: (idx: number) => number | null
): number {
  if (stepIdx >= 0) {
    const direct = stepTsMap.get(stepIdx);
    if (direct !== undefined) return direct;
    const next = stepTsMap.get(stepIdx + 1);
    if (next !== undefined) return next;
    const prev = stepTsMap.get(stepIdx - 1);
    if (prev !== undefined) return prev;
    if (lookupDbStepTs) {
      const dbDirect = lookupDbStepTs(stepIdx);
      if (dbDirect !== null) return dbDirect;
      const dbNext = lookupDbStepTs(stepIdx + 1);
      if (dbNext !== null) return dbNext;
      if (stepIdx > 0) {
        const dbPrev = lookupDbStepTs(stepIdx - 1);
        if (dbPrev !== null) return dbPrev;
      }
    }
  }
  return fallbackMs;
}

function pruneStepTsMap(stepTsMap: Map<number, number>, maxEntries = MAX_CACHED_STEP_TS_ENTRIES): void {
  if (stepTsMap.size <= maxEntries) return;
  const excess = stepTsMap.size - maxEntries;
  let removed = 0;
  for (const key of stepTsMap.keys()) {
    stepTsMap.delete(key);
    removed += 1;
    if (removed >= excess) break;
  }
}

function normalizeQuotaWindows(rawWindows: unknown): QuotaUsageQueryWindow[] | null {
  if (!Array.isArray(rawWindows) || rawWindows.length === 0 || rawWindows.length > MAX_QUOTA_WINDOWS) {
    return null;
  }
  const out: QuotaUsageQueryWindow[] = [];
  const seenKeys = new Set<string>();
  for (const item of rawWindows) {
    if (!item || typeof item !== 'object') return null;
    const rec = item as Record<string, unknown>;
    const key = typeof rec.key === 'string' ? rec.key.trim() : '';
    const pool = typeof rec.pool === 'string' ? rec.pool.trim() : '';
    const startMs = typeof rec.startMs === 'number' ? rec.startMs : Number(rec.startMs);
    const endMs = typeof rec.endMs === 'number' ? rec.endMs : Number(rec.endMs);
    if (
      !key ||
      key.length > 160 ||
      seenKeys.has(key) ||
      !VALID_QUOTA_POOLS.has(pool) ||
      !Number.isFinite(startMs) ||
      !Number.isFinite(endMs) ||
      startMs <= 0 ||
      endMs < startMs ||
      endMs - startMs > MAX_QUOTA_WINDOW_SPAN_MS
    ) {
      return null;
    }
    seenKeys.add(key);
    const win: QuotaUsageQueryWindow = { key, pool: pool as QuotaPoolKind, startMs, endMs };
    if (rec.remainingFraction !== undefined && rec.remainingFraction !== null) {
      const rf = Number(rec.remainingFraction);
      if (!Number.isFinite(rf) || rf < 0 || rf > 1) return null;
      win.remainingFraction = rf;
    }
    if (rec.resetMs !== undefined && rec.resetMs !== null) {
      const rm = Number(rec.resetMs);
      if (!Number.isFinite(rm) || rm <= 0) return null;
      win.resetMs = rm;
    }
    out.push(win);
  }
  return out;
}

function normalizeQuotaQueryOptions(raw?: QuotaUsageQueryOptions): QuotaUsageQueryOptions | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: QuotaUsageQueryOptions = {};
  if (raw.fresh === true) out.fresh = true;
  if (typeof raw.observedAtMs === 'number' && Number.isFinite(raw.observedAtMs) && raw.observedAtMs > 0) {
    out.observedAtMs = Math.round(raw.observedAtMs);
  }
  if (typeof raw.accountKey === 'string') {
    const trimmed = raw.accountKey.trim().slice(0, 64);
    if (trimmed) out.accountKey = trimmed;
  }
  return Object.keys(out).length > 0 ? out : undefined;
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

export interface QuotaUsageReadResult {
  ok: boolean;
  snapshot: QuotaUsageSnapshot | null;
  error?: string;
}

export interface ConversationTelemetryReaderOptions {
  store?: UsageStore;
  idleEvictMs?: number;
}

export interface ConversationTelemetryReader {
  read(cascadeId: string, conversationsDir: string, cacheFile?: string): Promise<TelemetryReadResult>;
  readQuotaUsage(
    windows: readonly QuotaUsageQueryWindow[],
    conversationsDir: string,
    cacheFile?: string,
    options?: QuotaUsageQueryOptions
  ): Promise<QuotaUsageReadResult>;
  clear(): void;
}

/**
 * Creates a read-only SQLite conversation telemetry reader with file+WAL stat caching
 * and incremental row scanning (only parses rows beyond the last sealed gen_metadata idx).
 * Quota window queries reuse the shared incremental SQLite `UsageStore` instead of rescanning raw DBs.
 */
export function createConversationTelemetryReader(
  options?: ConversationTelemetryReaderOptions
): ConversationTelemetryReader {
  const idleEvictMs =
    typeof options?.idleEvictMs === 'number' && options.idleEvictMs >= 0
      ? options.idleEvictMs
      : CACHE_IDLE_EVICT_MS;
  const cache = new Map<string, CachedConversationEntry>();
  const baselineCache = new Map<
    string,
    { expiresAtMs: number; baselines: Record<string, ModelSpeedBaselines> }
  >();
  const inFlightBaselines = new Map<
    string,
    Promise<{ baselines: Record<string, ModelSpeedBaselines>; pendingSync: boolean }>
  >();
  let cacheIdleTimer: ReturnType<typeof setTimeout> | null = null;
  let ownedUsageStore: UsageStore | null = null;

  const getUsageStore = (): UsageStore => {
    if (options?.store) return options.store;
    if (!ownedUsageStore) {
      ownedUsageStore = createUsageStore();
    }
    return ownedUsageStore;
  };

  const clearCacheIdleTimer = () => {
    if (cacheIdleTimer) {
      clearTimeout(cacheIdleTimer);
      cacheIdleTimer = null;
    }
  };

  const touchCacheIdleEviction = () => {
    clearCacheIdleTimer();
    if (idleEvictMs <= 0) return;
    cacheIdleTimer = setTimeout(() => {
      cacheIdleTimer = null;
      cache.clear();
      baselineCache.clear();
    }, idleEvictMs);
    cacheIdleTimer.unref?.();
  };

  const touchLru = (key: string, entry: CachedConversationEntry) => {
    cache.delete(key);
    cache.set(key, entry);
    if (cache.size > MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  };

  const attachSpeedBaselines = async (
    snapshot: ConversationTelemetrySnapshot,
    conversationsDir: string,
    cacheFile?: string
  ): Promise<ConversationTelemetrySnapshot> => {
    if ((!options?.store && !cacheFile) || !snapshot.modelSpeeds || snapshot.modelSpeeds.length === 0) {
      return snapshot;
    }
    const models = snapshot.modelSpeeds.map((m) => m.model).filter(Boolean);
    if (models.length === 0) return snapshot;

    const sortedModelsKey = [...models].sort().join('\0');
    const bKey = `${conversationsDir}\0${cacheFile || ''}\0${snapshot.cascadeId}\0${sortedModelsKey}`;
    const nowMs = Date.now();
    const cached = baselineCache.get(bKey);
    let baselines: Record<string, ModelSpeedBaselines> | null =
      cached && nowMs < cached.expiresAtMs ? cached.baselines : null;

    if (!baselines) {
      let pending = inFlightBaselines.get(bKey);
      if (!pending) {
        pending = getUsageStore()
          .queryModelSpeedBaselines(models, snapshot.cascadeId, conversationsDir, cacheFile, nowMs, {
            coldSyncBudgetMs: BASELINE_COLD_SYNC_BUDGET_MS,
          })
          .then((res) => ({
            baselines: res.ok ? res.baselines : {},
            pendingSync: Boolean(res.pendingSync),
          }))
          .catch(() => ({ baselines: {}, pendingSync: false }))
          .finally(() => {
            if (inFlightBaselines.get(bKey) === pending) {
              inFlightBaselines.delete(bKey);
            }
          });
        inFlightBaselines.set(bKey, pending);
      }
      const res = await pending;
      baselines = res.baselines;
      const ttl = res.pendingSync ? BASELINE_PENDING_TTL_MS : BASELINE_CACHE_TTL_MS;
      baselineCache.delete(bKey);
      baselineCache.set(bKey, { expiresAtMs: Date.now() + ttl, baselines });
      if (baselineCache.size > MAX_BASELINE_CACHE_ENTRIES) {
        const oldest = baselineCache.keys().next().value;
        if (oldest !== undefined) baselineCache.delete(oldest);
      }
    }

    if (!baselines || Object.keys(baselines).length === 0) {
      return snapshot;
    }

    let changed = false;
    const nextModelSpeeds = snapshot.modelSpeeds.map((entry) => {
      const b = baselines![entry.model];
      if (!b) return entry;
      changed = true;
      return { ...entry, baselines: b };
    });
    return changed ? { ...snapshot, modelSpeeds: nextModelSpeeds } : snapshot;
  };

  const read = async (
    cascadeIdRaw: string,
    conversationsDir: string,
    cacheFile?: string
  ): Promise<TelemetryReadResult> => {
    const cascadeId = String(cascadeIdRaw || '').trim().toLowerCase();
    if (!UUID_RE.test(cascadeId)) {
      return { ok: false, snapshot: null, error: 'Invalid cascadeId' };
    }

    const dbPath = path.join(conversationsDir, `${cascadeId}.db`);
    const statInfo = await getSqliteFileStatInfoAsync(dbPath);
    const signature = statInfo?.signature ?? null;
    if (!signature) {
      return { ok: true, snapshot: null };
    }

    touchCacheIdleEviction();
    const cacheKey = `${conversationsDir}\0${cascadeId}`;
    const existing = cache.get(cacheKey);
    if (existing && existing.signature === signature) {
      touchLru(cacheKey, existing);
      const enriched = await attachSpeedBaselines(existing.snapshot, conversationsDir, cacheFile);
      return { ok: true, snapshot: enriched };
    }

    const DatabaseSync = await loadDatabaseSync();
    if (!DatabaseSync) {
      return { ok: false, snapshot: null, error: 'node:sqlite unavailable' };
    }

    let db: SqliteDatabaseLike | null = null;
    try {
      db = openReadOnlyHostDb(DatabaseSync, dbPath);

      let startedAtMs = existing?.startedAtMs ?? null;
      let startedAtChecked = existing?.startedAtChecked ?? false;
      let sealedStepMaxIdx = existing ? existing.sealedStepMaxIdx : -1;
      let stepTsMap = existing ? existing.stepTsMap : new Map<number, number>();
      let stepTsCloned = !existing;
      let turnCount = existing ? existing.turnCount : 0;
      let stepCount = existing ? existing.stepCount : 0;
      let latestNewUserStepIdx = -1;
      const newToolIntervals: TimeIntervalMs[] = [];
      let pendingToolStepIdxs = existing ? existing.pendingToolStepIdxs : new Set<number>();
      let pendingToolsCloned = !existing;

      const ensureStepTsWritable = () => {
        if (!stepTsCloned) {
          stepTsMap = new Map(stepTsMap);
          stepTsCloned = true;
        }
        return stepTsMap;
      };
      const ensurePendingToolsWritable = () => {
        if (!pendingToolsCloned) {
          pendingToolStepIdxs = new Set(pendingToolStepIdxs);
          pendingToolsCloned = true;
        }
        return pendingToolStepIdxs;
      };

      try {
        // Re-check previously incomplete tool steps so completedAt timestamps are captured once finished.
        if (pendingToolStepIdxs.size > 0) {
          const checkStmt = db.prepare('SELECT metadata FROM steps WHERE idx = ?');
          for (const pendingIdx of [...pendingToolStepIdxs]) {
            const row = checkStmt.get(pendingIdx);
            if (!row) {
              ensurePendingToolsWritable().delete(pendingIdx);
              continue;
            }
            const metaBytes = toUint8Array(row.metadata);
            const timing = metaBytes ? parseStepMetadataTiming(metaBytes) : null;
            const iv = resolveToolExecutionInterval(timing);
            if (iv) {
              newToolIntervals.push(iv);
              ensurePendingToolsWritable().delete(pendingIdx);
            } else if (sealedStepMaxIdx - pendingIdx > 24) {
              ensurePendingToolsWritable().delete(pendingIdx);
            }
          }
        }

        const stepStmt = db.prepare(
          'SELECT idx, step_type, metadata FROM steps WHERE idx > ? ORDER BY idx ASC'
        );
        let sawNewSteps = false;
        for (const sRow of iterateRows(stepStmt, sealedStepMaxIdx)) {
          sawNewSteps = true;
          const sIdx = typeof sRow.idx === 'number' ? sRow.idx : Number(sRow.idx);
          if (!Number.isFinite(sIdx)) continue;
          const sType = typeof sRow.step_type === 'number' ? sRow.step_type : Number(sRow.step_type);
          const metaBytes = toUint8Array(sRow.metadata);
          const timing = metaBytes ? parseStepMetadataTiming(metaBytes) : null;
          const stepTs =
            timing?.finishedGeneratingAtMs ??
            timing?.completedAtMs ??
            timing?.createdAtMs ??
            null;
          if (stepTs !== null) {
            ensureStepTsWritable().set(sIdx, stepTs);
          }
          if (!startedAtChecked && timing?.createdAtMs !== null && timing?.createdAtMs !== undefined) {
            startedAtMs = timing.createdAtMs;
            startedAtChecked = true;
          }
          if (sType === USER_INPUT_STEP_TYPE) {
            turnCount += 1;
            if (sIdx > latestNewUserStepIdx) latestNewUserStepIdx = sIdx;
          } else if (sType === TOOL_STEP_TYPE) {
            const iv = resolveToolExecutionInterval(timing);
            if (iv) {
              newToolIntervals.push(iv);
            } else if (pendingToolStepIdxs.size < MAX_PENDING_TOOL_RECHECK) {
              ensurePendingToolsWritable().add(sIdx);
            }
          }
          stepCount += 1;
          if (sIdx > sealedStepMaxIdx) sealedStepMaxIdx = sIdx;
        }
        if (sawNewSteps && !startedAtChecked) {
          startedAtChecked = true;
        }
      } catch {
        // Ignore missing steps table on partial/corrupted DBs.
      }

      const toolIntervals =
        newToolIntervals.length > 0
          ? mergeTimeIntervalsMs([...(existing?.toolIntervals ?? []), ...newToolIntervals])
          : existing?.toolIntervals ?? [];

      let sealedAcc = existing ? existing.sealedAcc : createTelemetryAccumulator();
      let sealedAccCloned = !existing;
      let sealedMaxIdx = existing ? existing.sealedMaxIdx : -1;

      // On incremental reads where older stepTsMap entries were pruned, lazily look up missed
      // historical step timestamps by PK on the already-open read-only connection.
      let fallbackStepTsStmt: SqliteStatementLike | null = null;
      let fallbackStepLookupDisabled = false;
      const lookupDbStepTs = existing
        ? (idx: number): number | null => {
            if (fallbackStepLookupDisabled || !db) return null;
            try {
              if (!fallbackStepTsStmt) {
                fallbackStepTsStmt = db.prepare('SELECT metadata FROM steps WHERE idx = ?');
              }
              const row = fallbackStepTsStmt.get(idx);
              const metaBytes = row ? toUint8Array(row.metadata) : null;
              const timing = metaBytes ? parseStepMetadataTiming(metaBytes) : null;
              return (
                timing?.finishedGeneratingAtMs ??
                timing?.completedAtMs ??
                timing?.createdAtMs ??
                null
              );
            } catch {
              fallbackStepLookupDisabled = true;
              return null;
            }
          }
        : undefined;

      // Stream rows beyond sealedMaxIdx so large gen_metadata blobs are never buffered all at once.
      // Seal all rows except the very latest row (which Antigravity may rewrite in-place).
      const genStmt = db.prepare('SELECT idx, data FROM gen_metadata WHERE idx > ? ORDER BY idx ASC');
      let pendingTail: { idx: number; parsed: ParsedGenMetadataRow } | null = null;
      for (const row of iterateRows(genStmt, sealedMaxIdx)) {
        const idx = typeof row.idx === 'number' ? row.idx : Number(row.idx);
        const bytes = toUint8Array(row.data);
        if (!bytes || !Number.isFinite(idx)) continue;
        const parsed = parseGenMetadataBlob(bytes, idx);
        if (pendingTail) {
          if (!sealedAccCloned) {
            sealedAcc = cloneTelemetryAccumulator(sealedAcc);
            sealedAccCloned = true;
          }
          const prevTs = resolveStepTimestampMs(
            pendingTail.parsed.maxStepIdx,
            stepTsMap,
            0,
            lookupDbStepTs
          );
          ingestGenMetadataRow(sealedAcc, pendingTail.parsed, prevTs > 0 ? prevTs : null);
          if (pendingTail.idx > sealedMaxIdx) sealedMaxIdx = pendingTail.idx;
          pendingTail = null;
        }
        if (parsed) {
          pendingTail = { idx, parsed };
        }
      }

      let workingAcc = sealedAcc;
      if (pendingTail) {
        workingAcc = cloneTelemetryAccumulator(sealedAcc);
        const ts = resolveStepTimestampMs(
          pendingTail.parsed.maxStepIdx,
          stepTsMap,
          0,
          lookupDbStepTs
        );
        ingestGenMetadataRow(workingAcc, pendingTail.parsed, ts > 0 ? ts : null);
      }

      // Trim stepTsMap to the most recent window before persisting in LRU cache so long sessions
      // do not retain tens of thousands of historical step timestamps in V8 heap.
      if (stepTsCloned && stepTsMap.size > MAX_CACHED_STEP_TS_ENTRIES) {
        pruneStepTsMap(stepTsMap, MAX_CACHED_STEP_TS_ENTRIES);
      }

      let lastUserStepIdx = existing?.lastUserStepIdx ?? -1;
      let lastUserInputMs = existing?.lastUserInputMs ?? null;
      let lastUserMessage = existing?.lastUserMessage ?? '';
      if (!existing || latestNewUserStepIdx > lastUserStepIdx) {
        try {
          const userStep =
            latestNewUserStepIdx >= 0
              ? db
                  .prepare('SELECT idx, metadata, step_payload FROM steps WHERE idx = ?')
                  .get(latestNewUserStepIdx)
              : db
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
      }

      const snapshot = finalizeTelemetrySnapshot(workingAcc, {
        cascadeId,
        source: 'sqlite',
        startedAtMs,
        lastUserInputMs,
        lastUserMessage,
        turnCount,
        stepCount,
        toolTimeSec: sumTimeIntervalsSec(toolIntervals),
      });

      touchLru(cacheKey, {
        signature,
        sealedAcc,
        sealedMaxIdx,
        sealedStepMaxIdx,
        stepTsMap,
        turnCount,
        stepCount,
        toolIntervals,
        pendingToolStepIdxs,
        startedAtMs,
        startedAtChecked,
        lastUserStepIdx,
        lastUserInputMs,
        lastUserMessage,
        snapshot,
      });

      const enriched = await attachSpeedBaselines(snapshot, conversationsDir, cacheFile);
      return { ok: true, snapshot: enriched };
    } catch (err) {
      return {
        ok: false,
        snapshot: existing?.snapshot ?? null,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      closeReadOnlyHostDb(db);
    }
  };

  let inFlightQuotaUsage: { key: string; promise: Promise<QuotaUsageReadResult> } | null = null;

  const readQuotaUsage = async (
    rawWindows: readonly QuotaUsageQueryWindow[],
    conversationsDir: string,
    cacheFile?: string,
    rawOptions?: QuotaUsageQueryOptions
  ): Promise<QuotaUsageReadResult> => {
    const windows = normalizeQuotaWindows(rawWindows);
    if (!windows) {
      return { ok: false, snapshot: null, error: 'Invalid quota usage windows' };
    }
    const queryOptions = normalizeQuotaQueryOptions(rawOptions);
    const optKey = queryOptions
      ? `${queryOptions.fresh ? 1 : 0}:${queryOptions.observedAtMs ?? 0}:${queryOptions.accountKey ?? ''}`
      : '';
    const reqKey = `${conversationsDir}|${cacheFile || ''}|${optKey}|${windows.map((w) => `${w.key}:${w.pool}:${w.startMs}:${w.endMs}:${w.resetMs ?? ''}:${w.remainingFraction ?? ''}`).join(',')}`;
    if (inFlightQuotaUsage && inFlightQuotaUsage.key === reqKey) {
      return inFlightQuotaUsage.promise;
    }

    const task = getUsageStore().queryQuotaUsage(
      windows,
      conversationsDir,
      cacheFile,
      Date.now(),
      queryOptions
    );
    inFlightQuotaUsage = { key: reqKey, promise: task };
    try {
      return await task;
    } finally {
      if (inFlightQuotaUsage?.promise === task) {
        inFlightQuotaUsage = null;
      }
    }
  };

  return {
    read,
    readQuotaUsage,
    clear: () => {
      clearCacheIdleTimer();
      cache.clear();
      baselineCache.clear();
      inFlightBaselines.clear();
      if (ownedUsageStore) {
        ownedUsageStore.close();
        ownedUsageStore = null;
      }
    },
  };
}
