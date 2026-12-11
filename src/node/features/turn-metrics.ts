import path from 'node:path';
import {
  CACHE_DROP_MIN_PREV_PROMPT,
  computeCacheHitRate,
  detectCacheDrop,
  normalizeMonitorModelName,
} from '../../shared/features/monitor.ts';
import {
  createTelemetryAccumulator,
  ingestGenMetadataRow,
  mergeTimeIntervalsMs,
  parseGenMetadataBlob,
  parseStepMetadataTiming,
  resolveToolExecutionInterval,
  sumTimeIntervalsSec,
  type ParsedGenMetadataRow,
  type TelemetryAccumulator,
  type TimeIntervalMs,
} from '../../shared/features/telemetry.ts';
import type {
  ConversationTurnsSnapshot,
  TurnMetricsItem,
  TurnMetricsReadResult,
} from '../../shared/features/turn-metrics.ts';
import {
  closeReadOnlyHostDb,
  getSqliteFileStatInfo,
  loadDatabaseSync,
  openReadOnlyHostDb,
  type SqliteDatabaseLike,
  type SqliteStatementLike,
} from '../core/sqlite.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CACHE_ENTRIES = 12;
const CACHE_IDLE_EVICT_MS = 3 * 60_000;
const USER_INPUT_STEP_TYPE = 14;
const TOOL_STEP_TYPE = 132;

function toUint8Array(value: unknown): Uint8Array | null {
  if (!value) return null;
  if (value instanceof Uint8Array) return value;
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  return null;
}

function iterateRows(
  stmt: SqliteStatementLike,
  ...params: unknown[]
): Iterable<Record<string, unknown>> {
  return typeof stmt.iterate === 'function' ? stmt.iterate(...params) : stmt.all(...params);
}

interface TurnBucket {
  startStepIdx: number;
  endStepIdx: number;
  acc: TelemetryAccumulator;
  toolIntervals: TimeIntervalMs[];
  cacheDrop: boolean;
  cacheDropInputTokens: number;
  errorCount: number;
  models: Set<string>;
  maxGenIdx: number;
}

interface CachedTurnsEntry {
  signature: string;
  sealedTurns: TurnMetricsItem[];
  sealedSeenKeys: Set<string>;
  sealedBaselineByModel: Map<string, number>;
  sealedMaxGenIdx: number;
  tailStartStepIdx: number;
  snapshot: ConversationTurnsSnapshot;
}

export interface TurnMetricsReaderOptions {
  idleEvictMs?: number;
}

export interface TurnMetricsReader {
  read(cascadeId: string, conversationsDir: string): Promise<TurnMetricsReadResult>;
  clear(): void;
}

function createTurnBucket(startStepIdx: number, endStepIdx: number): TurnBucket {
  return {
    startStepIdx,
    endStepIdx,
    acc: createTelemetryAccumulator(),
    toolIntervals: [],
    cacheDrop: false,
    cacheDropInputTokens: 0,
    errorCount: 0,
    models: new Set<string>(),
    maxGenIdx: -1,
  };
}

function finalizeTurnBucket(bucket: TurnBucket): TurnMetricsItem | null {
  const { acc } = bucket;
  if (acc.requestCount === 0 && bucket.errorCount === 0) return null;

  const totalInput = acc.inputTokens + acc.cacheReadTokens + acc.cacheWriteTokens;
  const totalTokens = totalInput + acc.outputTokens;
  const cacheHitRate = totalInput > 0 ? acc.cacheReadTokens / totalInput : null;
  const avgTps =
    acc.sumRateStreamSec > 0
      ? Math.round((acc.sumRateOutput / acc.sumRateStreamSec) * 10) / 10
      : null;
  const peakTps = acc.peakTps !== null ? Math.round(acc.peakTps * 10) / 10 : null;
  const avgTtftSec =
    acc.ttftSamples > 0 ? Math.round((acc.sumTtftSec / acc.ttftSamples) * 100) / 100 : null;
  const mergedTools = mergeTimeIntervalsMs(bucket.toolIntervals);
  const toolTimeSec = Math.round(sumTimeIntervalsSec(mergedTools) * 10) / 10;
  const modelsList = Array.from(bucket.models);
  const primaryModel =
    acc.modelLabel ||
    modelsList[modelsList.length - 1] ||
    normalizeMonitorModelName(acc.modelLabel, acc.modelId);

  return {
    startStepIdx: bucket.startStepIdx,
    endStepIdx: bucket.endStepIdx,
    requestCount: acc.requestCount,
    inputTokens: acc.inputTokens,
    outputTokens: acc.outputTokens,
    responseOutputTokens: acc.responseOutputTokens,
    thinkingOutputTokens: acc.thinkingOutputTokens,
    cacheReadTokens: acc.cacheReadTokens,
    cacheWriteTokens: acc.cacheWriteTokens,
    totalTokens,
    cacheHitRate,
    cacheDrop: bucket.cacheDrop,
    cacheDropInputTokens: bucket.cacheDropInputTokens,
    avgTps,
    peakTps,
    avgTtftSec,
    modelTimeSec: Math.round(acc.modelTimeSec * 10) / 10,
    toolTimeSec,
    estimatedCostUsd: acc.costSamples > 0 ? Math.round(acc.costUsd * 10_000) / 10_000 : null,
    costEstimated: acc.costEstimated,
    longContext: acc.longContextRequests > 0,
    errorCount: bucket.errorCount,
    modelLabel: primaryModel,
    ...(modelsList.length > 1 ? { models: modelsList } : {}),
    ...(acc.sumRateStreamSec > 0
      ? {
          rateOutputTokens: acc.sumRateOutput,
          rateStreamSec: Math.round(acc.sumRateStreamSec * 100) / 100,
        }
      : {}),
    ...(acc.ttftSamples > 0
      ? {
          ttftSumSec: Math.round(acc.sumTtftSec * 100) / 100,
          ttftSamples: acc.ttftSamples,
        }
      : {}),
  };
}

function buildBucketsForUserSteps(
  userStepIdxs: readonly number[],
  maxStepIdx: number,
  leadingStartIdx: number | null
): TurnBucket[] {
  const buckets: TurnBucket[] = [];
  if (leadingStartIdx !== null && (userStepIdxs.length === 0 || leadingStartIdx < userStepIdxs[0]!)) {
    const endIdx =
      userStepIdxs.length > 0 ? userStepIdxs[0]! - 1 : Math.max(leadingStartIdx, maxStepIdx);
    buckets.push(createTurnBucket(leadingStartIdx, endIdx));
  }
  for (let i = 0; i < userStepIdxs.length; i += 1) {
    const start = userStepIdxs[i]!;
    const nextStart = i + 1 < userStepIdxs.length ? userStepIdxs[i + 1]! : null;
    const end = nextStart !== null ? Math.max(start, nextStart - 1) : Math.max(start, maxStepIdx);
    buckets.push(createTurnBucket(start, end));
  }
  return buckets;
}

function findBucketIndexForStep(buckets: readonly TurnBucket[], stepIdx: number): number {
  if (buckets.length === 0) return -1;
  if (stepIdx < 0) return buckets.length - 1;
  if (stepIdx < buckets[0]!.startStepIdx) return -1;
  let lo = 0;
  let hi = buckets.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (buckets[mid]!.startStepIdx <= stepIdx) lo = mid + 1;
    else hi = mid;
  }
  return Math.max(0, lo - 1);
}

/**
 * Read-only incremental SQLite reader producing per-turn usage, speed, cache, duration, and cost
 * metrics directly from each conversation's `<cascadeId>.db` (preserves forked pre-fork history).
 */
export function createTurnMetricsReader(options?: TurnMetricsReaderOptions): TurnMetricsReader {
  const idleEvictMs =
    typeof options?.idleEvictMs === 'number' && options.idleEvictMs >= 0
      ? options.idleEvictMs
      : CACHE_IDLE_EVICT_MS;
  const cache = new Map<string, CachedTurnsEntry>();
  let idleTimer: ReturnType<typeof setTimeout> | null = null;

  const clearIdleTimer = () => {
    if (idleTimer) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const touchIdleEviction = () => {
    clearIdleTimer();
    if (idleEvictMs <= 0) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      cache.clear();
    }, idleEvictMs);
    idleTimer.unref?.();
  };

  const touchLru = (key: string, entry: CachedTurnsEntry) => {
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
  ): Promise<TurnMetricsReadResult> => {
    const cascadeId = String(cascadeIdRaw || '').trim().toLowerCase();
    if (!UUID_RE.test(cascadeId)) {
      return { ok: false, snapshot: null, error: 'Invalid cascadeId' };
    }

    const dbPath = path.join(conversationsDir, `${cascadeId}.db`);
    const stat = getSqliteFileStatInfo(dbPath);
    if (!stat) {
      return { ok: true, snapshot: null };
    }

    touchIdleEviction();
    const cacheKey = `${conversationsDir}\0${cascadeId}`;
    const existing = cache.get(cacheKey);
    if (existing && existing.signature === stat.signature) {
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

      const tableRows = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
      const tables = new Set(tableRows.map((r) => String(r.name || '')));
      if (!tables.has('gen_metadata')) {
        const emptySnap: ConversationTurnsSnapshot = {
          cascadeId,
          source: 'sqlite',
          turns: [],
          updatedAtMs: Date.now(),
        };
        return { ok: true, snapshot: emptySnap };
      }

      const maxStepRow = tables.has('steps')
        ? db.prepare('SELECT MAX(idx) AS maxIdx FROM steps').get()
        : null;
      const dbMaxStepIdx =
        maxStepRow?.maxIdx !== null && maxStepRow?.maxIdx !== undefined
          ? Number(maxStepRow.maxIdx)
          : -1;

      const maxGmRow = db.prepare('SELECT MAX(idx) AS maxIdx FROM gen_metadata').get();
      const dbMaxGenIdx =
        maxGmRow?.maxIdx !== null && maxGmRow?.maxIdx !== undefined
          ? Number(maxGmRow.maxIdx)
          : -1;

      const canIncremental = Boolean(
        existing &&
          existing.tailStartStepIdx >= 0 &&
          existing.sealedMaxGenIdx >= -1 &&
          dbMaxGenIdx >= existing.sealedMaxGenIdx &&
          dbMaxStepIdx >= existing.tailStartStepIdx
      );

      const scanStepFloor = canIncremental ? existing!.tailStartStepIdx : 0;
      const scanGenFloor = canIncremental ? existing!.sealedMaxGenIdx : -1;

      const userStepIdxs: number[] = [];
      const toolEvents: Array<{ stepIdx: number; interval: TimeIntervalMs }> = [];

      if (tables.has('steps')) {
        // `+step_type` forces INTEGER PRIMARY KEY scan without a temp B-tree sort.
        const stepStmt = db.prepare(
          `SELECT idx, step_type,
                  CASE WHEN step_type = ${TOOL_STEP_TYPE} THEN metadata ELSE NULL END AS meta_blob
           FROM steps
           WHERE idx >= ? AND +step_type IN (${USER_INPUT_STEP_TYPE}, ${TOOL_STEP_TYPE})
           ORDER BY idx ASC`
        );
        for (const row of iterateRows(stepStmt, scanStepFloor)) {
          const sIdx = typeof row.idx === 'number' ? row.idx : Number(row.idx);
          const sType = typeof row.step_type === 'number' ? row.step_type : Number(row.step_type);
          if (!Number.isFinite(sIdx)) continue;
          if (sType === USER_INPUT_STEP_TYPE) {
            userStepIdxs.push(sIdx);
          } else if (sType === TOOL_STEP_TYPE && row.meta_blob) {
            const bytes = toUint8Array(row.meta_blob);
            if (bytes) {
              const iv = resolveToolExecutionInterval(parseStepMetadataTiming(bytes));
              if (iv) toolEvents.push({ stepIdx: sIdx, interval: iv });
            }
          }
        }
      }

      const parsedGmRows: ParsedGenMetadataRow[] = [];
      const gmStmt = db.prepare('SELECT idx, data FROM gen_metadata WHERE idx > ? ORDER BY idx ASC');
      let maxSeenGmStepIdx = dbMaxStepIdx;
      let minSeenGmStepIdx: number | null = null;
      for (const row of iterateRows(gmStmt, scanGenFloor)) {
        const gIdx = typeof row.idx === 'number' ? row.idx : Number(row.idx);
        const bytes = toUint8Array(row.data);
        if (!bytes || !Number.isFinite(gIdx)) continue;
        const parsed = parseGenMetadataBlob(bytes, gIdx);
        if (!parsed) continue;
        if (parsed.maxStepIdx > maxSeenGmStepIdx) maxSeenGmStepIdx = parsed.maxStepIdx;
        if (parsed.maxStepIdx >= 0 && (minSeenGmStepIdx === null || parsed.maxStepIdx < minSeenGmStepIdx)) {
          minSeenGmStepIdx = parsed.maxStepIdx;
        }
        parsedGmRows.push(parsed);
      }

      const leadingStartIdx =
        !canIncremental &&
        minSeenGmStepIdx !== null &&
        (userStepIdxs.length === 0 || minSeenGmStepIdx < userStepIdxs[0]!)
          ? 0
          : canIncremental && userStepIdxs.length === 0
            ? scanStepFloor
            : null;

      const buckets = buildBucketsForUserSteps(userStepIdxs, maxSeenGmStepIdx, leadingStartIdx);

      // Attach tool intervals to their owning turn bucket.
      for (let i = 0; i < toolEvents.length; i += 1) {
        const ev = toolEvents[i]!;
        const bi = findBucketIndexForStep(buckets, ev.stepIdx);
        if (bi >= 0) {
          buckets[bi]!.toolIntervals.push(ev.interval);
        }
      }

      const seenKeys = canIncremental ? new Set(existing!.sealedSeenKeys) : new Set<string>();
      const baselineByModel = canIncremental
        ? new Map(existing!.sealedBaselineByModel)
        : new Map<string, number>();

      // Seal all buckets strictly before the final bucket so active streaming only rescans 1 turn.
      const sealCount = buckets.length > 1 ? buckets.length - 1 : 0;
      const nextSealedSeenKeys = canIncremental
        ? new Set(existing!.sealedSeenKeys)
        : new Set<string>();
      const nextSealedBaselineByModel = canIncremental
        ? new Map(existing!.sealedBaselineByModel)
        : new Map<string, number>();
      let nextSealedMaxGenIdx = canIncremental ? existing!.sealedMaxGenIdx : -1;

      for (let i = 0; i < parsedGmRows.length; i += 1) {
        const parsed = parsedGmRows[i]!;
        const bi = findBucketIndexForStep(buckets, parsed.maxStepIdx);
        if (bi < 0) continue;
        const bucket = buckets[bi]!;
        const isSealing = bi < sealCount;

        if (parsed.dedupKey) {
          if (seenKeys.has(parsed.dedupKey)) continue;
          seenKeys.add(parsed.dedupKey);
          if (isSealing) nextSealedSeenKeys.add(parsed.dedupKey);
        }

        if (parsed.idx > bucket.maxGenIdx) bucket.maxGenIdx = parsed.idx;
        if (isSealing && parsed.idx > nextSealedMaxGenIdx) {
          nextSealedMaxGenIdx = parsed.idx;
        }

        if (parsed.hasError) {
          bucket.errorCount += 1;
        }

        const totalTok =
          parsed.inputTokens +
          parsed.outputTokens +
          parsed.cacheReadTokens +
          parsed.cacheWriteTokens;

        if (totalTok > 0) {
          ingestGenMetadataRow(bucket.acc, parsed, null);

          const modelMonitor = normalizeMonitorModelName(parsed.modelLabel, parsed.modelId);
          const displayModel = parsed.modelLabel || modelMonitor || parsed.modelId;
          if (displayModel) bucket.models.add(displayModel);

          const modelKey = modelMonitor || parsed.modelId || '__unknown__';
          const prevHit = baselineByModel.get(modelKey) ?? null;
          const promptTotal = parsed.inputTokens + parsed.cacheReadTokens + parsed.cacheWriteTokens;
          const hitRate = computeCacheHitRate(
            parsed.inputTokens,
            parsed.cacheReadTokens,
            parsed.cacheWriteTokens
          );
          if (!parsed.hasError && detectCacheDrop(prevHit, hitRate, parsed.inputTokens)) {
            bucket.cacheDrop = true;
            if (parsed.inputTokens > bucket.cacheDropInputTokens) {
              bucket.cacheDropInputTokens = parsed.inputTokens;
            }
          }
          if (!parsed.hasError && hitRate !== null && promptTotal >= CACHE_DROP_MIN_PREV_PROMPT) {
            baselineByModel.set(modelKey, hitRate);
            if (isSealing) nextSealedBaselineByModel.set(modelKey, hitRate);
          }
        }
      }

      const newlySealedTurns: TurnMetricsItem[] = [];
      const tailTurns: TurnMetricsItem[] = [];
      for (let i = 0; i < buckets.length; i += 1) {
        const finalized = finalizeTurnBucket(buckets[i]!);
        if (!finalized) continue;
        if (i < sealCount) {
          newlySealedTurns.push(finalized);
        } else {
          tailTurns.push(finalized);
        }
      }

      const sealedTurns = canIncremental
        ? [...existing!.sealedTurns, ...newlySealedTurns]
        : newlySealedTurns;
      const allTurns = [...sealedTurns, ...tailTurns];
      const nextTailStartStepIdx =
        buckets.length > 0 ? buckets[buckets.length - 1]!.startStepIdx : scanStepFloor;

      const snapshot: ConversationTurnsSnapshot = {
        cascadeId,
        source: 'sqlite',
        turns: allTurns,
        updatedAtMs: Date.now(),
      };

      touchLru(cacheKey, {
        signature: stat.signature,
        sealedTurns,
        sealedSeenKeys: nextSealedSeenKeys,
        sealedBaselineByModel: nextSealedBaselineByModel,
        sealedMaxGenIdx: nextSealedMaxGenIdx,
        tailStartStepIdx: nextTailStartStepIdx,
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

  const clear = () => {
    clearIdleTimer();
    cache.clear();
  };

  return { read, clear };
}
