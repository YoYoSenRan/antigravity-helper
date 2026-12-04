import fs from 'node:fs';
import path from 'node:path';
import {
  doesModelMatchQuotaPool,
  type QuotaPoolKind,
  type QuotaUsageBucketStats,
  type QuotaUsageQueryWindow,
  type QuotaUsageSnapshot,
} from '../../shared/features/quota.ts';
import {
  cloneTelemetryAccumulator,
  createTelemetryAccumulator,
  estimateRowCostUsd,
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
  type ParsedGenMetadataRow,
  type TelemetryAccumulator,
  type TimeIntervalMs,
} from '../../shared/features/telemetry.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CACHE_ENTRIES = 64;
const MAX_TIMED_CACHE_ENTRIES = 192;
const TIMED_CACHE_IDLE_EVICT_MS = 5 * 60_000;
const QUOTA_YIELD_EVERY_OPENED_DBS = 2;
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

import {
  closeReadOnlyHostDb,
  loadDatabaseSync,
  openReadOnlyHostDb,
  type DatabaseSyncCtor,
  type SqliteDatabaseLike,
  type SqliteStatementLike,
} from '../core/sqlite.ts';

function iterateRows(
  stmt: SqliteStatementLike,
  ...params: unknown[]
): Iterable<Record<string, unknown>> {
  return typeof stmt.iterate === 'function' ? stmt.iterate(...params) : stmt.all(...params);
}

function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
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

interface TimedUsageEntry {
  tsMs: number;
  modelId: string;
  modelLabel: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  costUsd: number;
  hasCost: boolean;
  costEstimated: boolean;
  longContext: boolean;
}

interface CachedTimedDbEntry {
  signature: string;
  latestMtimeMs: number;
  sealedGenMaxIdx: number;
  sealedStepMaxIdx: number;
  sealedSeenKeys: Set<string>;
  stepTsMap: Map<number, number>;
  sealedEntries: TimedUsageEntry[];
  entries: TimedUsageEntry[];
}

function getFileStatInfo(dbPath: string): { signature: string; latestMtimeMs: number } | null {
  try {
    const dbStat = fs.statSync(dbPath);
    let walPart = '0:0';
    let latestMtimeMs = dbStat.mtimeMs;
    try {
      const walStat = fs.statSync(`${dbPath}-wal`);
      walPart = `${Math.trunc(walStat.mtimeMs)}:${walStat.size}`;
      if (walStat.mtimeMs > latestMtimeMs) latestMtimeMs = walStat.mtimeMs;
    } catch {
      // WAL file may not exist when checkpointed.
    }
    return {
      signature: `${Math.trunc(dbStat.mtimeMs)}:${dbStat.size}:${walPart}`,
      latestMtimeMs,
    };
  } catch {
    return null;
  }
}

function getFileSignature(dbPath: string): string | null {
  return getFileStatInfo(dbPath)?.signature ?? null;
}

function resolveStepTimestampMs(
  stepIdx: number,
  stepTsMap: ReadonlyMap<number, number>,
  fallbackMs: number
): number {
  if (stepIdx >= 0) {
    const direct = stepTsMap.get(stepIdx);
    if (direct !== undefined) return direct;
    const next = stepTsMap.get(stepIdx + 1);
    if (next !== undefined) return next;
    const prev = stepTsMap.get(stepIdx - 1);
    if (prev !== undefined) return prev;
  }
  return fallbackMs;
}

function buildTimedUsageEntry(row: ParsedGenMetadataRow, tsMs: number): TimedUsageEntry {
  const cost = estimateRowCostUsd(row);
  const totalTokens =
    row.inputTokens + row.outputTokens + row.cacheReadTokens + row.cacheWriteTokens;
  return {
    tsMs,
    modelId: row.modelId,
    modelLabel: row.modelLabel,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    cacheReadTokens: row.cacheReadTokens,
    cacheWriteTokens: row.cacheWriteTokens,
    totalTokens,
    costUsd: cost ? cost.costUsd : 0,
    hasCost: Boolean(cost),
    costEstimated: Boolean(cost?.estimated),
    longContext: Boolean(cost?.longContext),
  };
}

function createEmptyQuotaBucketStats(): QuotaUsageBucketStats {
  return {
    requestCount: 0,
    totalTokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    estimatedCostUsd: 0,
    costSamples: 0,
    costEstimated: false,
    longContextRequests: 0,
  };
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
    out.push({ key, pool: pool as QuotaPoolKind, startMs, endMs });
  }
  return out;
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

export interface ConversationTelemetryReader {
  read(cascadeId: string, conversationsDir: string): Promise<TelemetryReadResult>;
  readQuotaUsage(
    windows: readonly QuotaUsageQueryWindow[],
    conversationsDir: string
  ): Promise<QuotaUsageReadResult>;
  clear(): void;
}

/**
 * Creates a read-only SQLite conversation telemetry reader with file+WAL stat caching
 * and incremental row scanning (only parses rows beyond the last sealed gen_metadata idx).
 */
export function createConversationTelemetryReader(): ConversationTelemetryReader {
  const cache = new Map<string, CachedConversationEntry>();
  const timedCache = new Map<string, CachedTimedDbEntry>();
  let timedIdleTimer: ReturnType<typeof setTimeout> | null = null;

  const clearTimedIdleTimer = () => {
    if (timedIdleTimer) {
      clearTimeout(timedIdleTimer);
      timedIdleTimer = null;
    }
  };

  const touchTimedIdleEviction = () => {
    clearTimedIdleTimer();
    timedIdleTimer = setTimeout(() => {
      timedIdleTimer = null;
      if (inFlightQuotaUsage) {
        touchTimedIdleEviction();
        return;
      }
      timedCache.clear();
    }, TIMED_CACHE_IDLE_EVICT_MS);
    timedIdleTimer.unref?.();
  };

  const touchLru = (key: string, entry: CachedConversationEntry) => {
    cache.delete(key);
    cache.set(key, entry);
    if (cache.size > MAX_CACHE_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  };

  const touchTimedLru = (key: string, entry: CachedTimedDbEntry) => {
    timedCache.delete(key);
    timedCache.set(key, entry);
    if (timedCache.size > MAX_TIMED_CACHE_ENTRIES) {
      const oldest = timedCache.keys().next().value;
      if (oldest !== undefined) timedCache.delete(oldest);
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
      db = openReadOnlyHostDb(DatabaseSync, dbPath);

      let startedAtMs = existing?.startedAtMs ?? null;
      let startedAtChecked = existing?.startedAtChecked ?? false;
      let sealedStepMaxIdx = existing ? existing.sealedStepMaxIdx : -1;
      let stepTsMap = existing ? existing.stepTsMap : new Map<number, number>();
      let stepTsCloned = !existing;
      let turnCount = existing ? existing.turnCount : 0;
      let stepCount = existing ? existing.stepCount : 0;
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
          const prevTs = resolveStepTimestampMs(pendingTail.parsed.maxStepIdx, stepTsMap, 0);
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
        const ts = resolveStepTimestampMs(pendingTail.parsed.maxStepIdx, stepTsMap, 0);
        ingestGenMetadataRow(workingAcc, pendingTail.parsed, ts > 0 ? ts : null);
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

      return { ok: true, snapshot };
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

  const loadTimedEntriesForDb = (
    DatabaseSync: DatabaseSyncCtor,
    dbPath: string,
    statInfo: { signature: string; latestMtimeMs: number }
  ): { entries: TimedUsageEntry[]; fromCache: boolean } => {
    const existing = timedCache.get(dbPath);
    if (existing && existing.signature === statInfo.signature) {
      touchTimedLru(dbPath, existing);
      return { entries: existing.entries, fromCache: true };
    }

    let db: SqliteDatabaseLike | null = null;
    try {
      db = openReadOnlyHostDb(DatabaseSync, dbPath);
      let stepTsMap = existing ? existing.stepTsMap : new Map<number, number>();
      let stepTsCloned = !existing;
      let sealedStepMaxIdx = existing ? existing.sealedStepMaxIdx : -1;

      try {
        const stepStmt = db.prepare('SELECT idx, metadata FROM steps WHERE idx > ? ORDER BY idx ASC');
        for (const sRow of iterateRows(stepStmt, sealedStepMaxIdx)) {
          const sIdx = typeof sRow.idx === 'number' ? sRow.idx : Number(sRow.idx);
          if (!Number.isFinite(sIdx)) continue;
          const metaBytes = toUint8Array(sRow.metadata);
          const ts = metaBytes ? parseStepMetadataTimestampMs(metaBytes) : null;
          if (ts !== null) {
            if (!stepTsCloned) {
              stepTsMap = new Map(stepTsMap);
              stepTsCloned = true;
            }
            stepTsMap.set(sIdx, ts);
          }
          if (sIdx > sealedStepMaxIdx) sealedStepMaxIdx = sIdx;
        }
      } catch {
        // Ignore missing steps table on partial/corrupted DBs.
      }

      let sealedEntries = existing ? existing.sealedEntries : [];
      let sealedEntriesCloned = !existing;
      let sealedSeenKeys = existing ? existing.sealedSeenKeys : new Set<string>();
      let sealedSeenCloned = !existing;
      let sealedGenMaxIdx = existing ? existing.sealedGenMaxIdx : -1;
      let lastKnownTs =
        sealedEntries.length > 0
          ? sealedEntries[sealedEntries.length - 1].tsMs
          : statInfo.latestMtimeMs;

      const genStmt = db.prepare('SELECT idx, data FROM gen_metadata WHERE idx > ? ORDER BY idx ASC');
      let pendingTail: { idx: number; parsed: ParsedGenMetadataRow } | null = null;
      for (const row of iterateRows(genStmt, sealedGenMaxIdx)) {
        const idx = typeof row.idx === 'number' ? row.idx : Number(row.idx);
        const bytes = toUint8Array(row.data);
        if (!bytes || !Number.isFinite(idx)) continue;
        const parsed = parseGenMetadataBlob(bytes, idx);
        if (pendingTail) {
          const isDup = Boolean(
            pendingTail.parsed.dedupKey && sealedSeenKeys.has(pendingTail.parsed.dedupKey)
          );
          if (!isDup) {
            if (pendingTail.parsed.dedupKey) {
              if (!sealedSeenCloned) {
                sealedSeenKeys = new Set(sealedSeenKeys);
                sealedSeenCloned = true;
              }
              sealedSeenKeys.add(pendingTail.parsed.dedupKey);
            }
            if (!sealedEntriesCloned) {
              sealedEntries = [...sealedEntries];
              sealedEntriesCloned = true;
            }
            const tsMs = resolveStepTimestampMs(pendingTail.parsed.maxStepIdx, stepTsMap, lastKnownTs);
            lastKnownTs = tsMs;
            sealedEntries.push(buildTimedUsageEntry(pendingTail.parsed, tsMs));
          }
          if (pendingTail.idx > sealedGenMaxIdx) sealedGenMaxIdx = pendingTail.idx;
          pendingTail = null;
        }
        if (parsed) {
          pendingTail = { idx, parsed };
        }
      }

      let entries = sealedEntries;
      if (pendingTail) {
        if (!pendingTail.parsed.dedupKey || !sealedSeenKeys.has(pendingTail.parsed.dedupKey)) {
          const tsMs = resolveStepTimestampMs(pendingTail.parsed.maxStepIdx, stepTsMap, lastKnownTs);
          entries = [...sealedEntries, buildTimedUsageEntry(pendingTail.parsed, tsMs)];
        }
      }

      touchTimedLru(dbPath, {
        signature: statInfo.signature,
        latestMtimeMs: statInfo.latestMtimeMs,
        sealedGenMaxIdx,
        sealedStepMaxIdx,
        sealedSeenKeys,
        stepTsMap,
        sealedEntries,
        entries,
      });
      return { entries, fromCache: false };
    } catch {
      return { entries: existing?.entries ?? [], fromCache: false };
    } finally {
      closeReadOnlyHostDb(db);
    }
  };

  let inFlightQuotaUsage: { key: string; promise: Promise<QuotaUsageReadResult> } | null = null;

  const readQuotaUsage = async (
    rawWindows: readonly QuotaUsageQueryWindow[],
    conversationsDir: string
  ): Promise<QuotaUsageReadResult> => {
    const windows = normalizeQuotaWindows(rawWindows);
    if (!windows) {
      return { ok: false, snapshot: null, error: 'Invalid quota usage windows' };
    }

    const reqKey = `${conversationsDir}|${windows.map((w) => `${w.key}:${w.pool}:${w.startMs}:${w.endMs}`).join(',')}`;
    if (inFlightQuotaUsage && inFlightQuotaUsage.key === reqKey) {
      return inFlightQuotaUsage.promise;
    }

    const task = (async (): Promise<QuotaUsageReadResult> => {
      const DatabaseSync = await loadDatabaseSync();
      if (!DatabaseSync) {
        return { ok: false, snapshot: null, error: 'node:sqlite unavailable' };
      }

      const buckets: Record<string, QuotaUsageBucketStats> = {};
      let minStartMs = Number.POSITIVE_INFINITY;
      for (const w of windows) {
        buckets[w.key] = createEmptyQuotaBucketStats();
        if (w.startMs < minStartMs) minStartMs = w.startMs;
      }

      let fileNames: string[];
      try {
        fileNames = await fs.promises.readdir(conversationsDir);
      } catch {
        return {
          ok: true,
          snapshot: { buckets, scannedDbCount: 0, updatedAtMs: Date.now() },
        };
      }
      touchTimedIdleEviction();

      let scannedDbCount = 0;
      let openedSinceYield = 0;
      for (let i = 0; i < fileNames.length; i += 1) {
        const name = fileNames[i];
        if (!name.endsWith('.db')) continue;
        const baseId = name.slice(0, -3);
        if (!UUID_RE.test(baseId)) continue;
        const dbPath = path.join(conversationsDir, name);
        const statInfo = getFileStatInfo(dbPath);
        if (!statInfo || statInfo.latestMtimeMs < minStartMs) continue;

        scannedDbCount += 1;
        const { entries, fromCache } = loadTimedEntriesForDb(DatabaseSync, dbPath, statInfo);
        for (let j = 0; j < entries.length; j += 1) {
          const e = entries[j];
          if (e.tsMs < minStartMs) continue;
          for (let k = 0; k < windows.length; k += 1) {
            const w = windows[k];
            if (e.tsMs < w.startMs || e.tsMs > w.endMs) continue;
            if (!doesModelMatchQuotaPool(e.modelId, e.modelLabel, w.pool)) continue;
            const acc = buckets[w.key];
            acc.requestCount += 1;
            acc.totalTokens += e.totalTokens;
            acc.inputTokens += e.inputTokens;
            acc.outputTokens += e.outputTokens;
            acc.cacheReadTokens += e.cacheReadTokens;
            acc.cacheWriteTokens += e.cacheWriteTokens;
            if (e.hasCost) {
              acc.estimatedCostUsd += e.costUsd;
              acc.costSamples += 1;
              if (e.costEstimated) acc.costEstimated = true;
              if (e.longContext) acc.longContextRequests += 1;
            }
          }
        }
        if (!fromCache) {
          openedSinceYield += 1;
          if (openedSinceYield >= QUOTA_YIELD_EVERY_OPENED_DBS) {
            openedSinceYield = 0;
            await yieldEventLoop();
          }
        }
      }

      return {
        ok: true,
        snapshot: {
          buckets,
          scannedDbCount,
          updatedAtMs: Date.now(),
        },
      };
    })();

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
      clearTimedIdleTimer();
      cache.clear();
      timedCache.clear();
    },
  };
}
