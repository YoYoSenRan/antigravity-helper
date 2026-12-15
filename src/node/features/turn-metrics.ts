import path from 'node:path';
import {
  CACHE_DROP_MIN_PREV_PROMPT,
  computeCacheHitRate,
  detectCacheDrop,
  normalizeMonitorModelName,
} from '../../shared/features/monitor.ts';
import {
  createTelemetryAccumulator,
  estimateRowCostUsd,
  ingestGenMetadataRow,
  mergeTimeIntervalsMs,
  parseGenMetadataBlob,
  parseStepMetadataCheckpoint,
  parseStepMetadataTiming,
  resolveToolExecutionInterval,
  sumTimeIntervalsSec,
  type ParsedCheckpointMetadata,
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
  getSqliteFileStatInfoAsync,
  loadDatabaseSync,
  openReadOnlyHostDb,
  type SqliteDatabaseLike,
  type SqliteStatementLike,
} from '../core/sqlite.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CACHE_ENTRIES = 12;
const CACHE_IDLE_EVICT_MS = 3 * 60_000;
const USER_INPUT_STEP_TYPE = 14;
const CHECKPOINT_STEP_TYPE = 23;
const TOOL_STEP_TYPE = 132;
const DONE_STEP_STATUS = 3;
const CLEARED_STEP_STATUS = 5;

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

interface ModelIdentity {
  modelId: string;
  modelLabel: string;
}

interface CheckpointEvent {
  stepIdx: number;
  meta: ParsedCheckpointMetadata;
  afterTokens: number | null;
}

interface TurnBucket {
  startStepIdx: number;
  endStepIdx: number;
  acc: TelemetryAccumulator;
  toolIntervals: TimeIntervalMs[];
  checkpoints: CheckpointEvent[];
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
  sealedModelByNum: Map<number, ModelIdentity>;
  sealedLastModel: ModelIdentity | null;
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
    checkpoints: [],
    cacheDrop: false,
    cacheDropInputTokens: 0,
    errorCount: 0,
    models: new Set<string>(),
    maxGenIdx: -1,
  };
}

function resolveCompactionSummary(checkpoints: readonly CheckpointEvent[]): {
  compactionCount: number;
  compactionBeforeTokens: number | null;
  compactionAfterTokens: number | null;
} {
  let beforeTokens: number | null = null;
  let afterTokens: number | null = null;
  for (let i = 0; i < checkpoints.length; i += 1) {
    const cp = checkpoints[i]!;
    const promptTok = cp.meta.inputTokens + cp.meta.cacheReadTokens + cp.meta.cacheWriteTokens;
    if (beforeTokens === null && promptTok > 0) {
      beforeTokens = promptTok;
    }
    if (cp.afterTokens !== null && cp.afterTokens > 0) {
      afterTokens = cp.afterTokens;
    }
  }
  return {
    compactionCount: checkpoints.length,
    compactionBeforeTokens: beforeTokens,
    compactionAfterTokens: afterTokens,
  };
}

function finalizeStandaloneCompactionBucket(
  bucket: TurnBucket,
  modelByNum: ReadonlyMap<number, ModelIdentity>,
  lastModel: ModelIdentity | null
): TurnMetricsItem | null {
  if (bucket.checkpoints.length === 0) return null;
  const seenKeys = new Set<string>();
  let requestCount = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let responseOutputTokens = 0;
  let thinkingOutputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let durationSec = 0;
  let costUsdSum = 0;
  let costSamples = 0;
  let costEstimated = false;
  let longContext = false;
  let modelLabel = '';
  const models = new Set<string>();

  for (let i = 0; i < bucket.checkpoints.length; i += 1) {
    const { meta } = bucket.checkpoints[i]!;
    if (meta.dedupKey) {
      if (seenKeys.has(meta.dedupKey)) continue;
      seenKeys.add(meta.dedupKey);
    }
    requestCount += 1;
    inputTokens += meta.inputTokens;
    outputTokens += meta.outputTokens;
    responseOutputTokens += meta.responseOutputTokens;
    thinkingOutputTokens += meta.thinkingOutputTokens;
    cacheReadTokens += meta.cacheReadTokens;
    cacheWriteTokens += meta.cacheWriteTokens;
    if (meta.durationSec !== null && meta.durationSec > 0) {
      durationSec += meta.durationSec;
    }

    const identity =
      (meta.modelNum > 0 ? modelByNum.get(meta.modelNum) : undefined) ?? lastModel;
    if (identity) {
      const displayModel =
        identity.modelLabel ||
        normalizeMonitorModelName(identity.modelLabel, identity.modelId) ||
        identity.modelId;
      if (displayModel) {
        modelLabel = displayModel;
        models.add(displayModel);
      }
      const cost = estimateRowCostUsd({
        modelId: identity.modelId,
        modelLabel: identity.modelLabel,
        inputTokens: meta.inputTokens,
        outputTokens: meta.outputTokens,
        cacheReadTokens: meta.cacheReadTokens,
        cacheWriteTokens: meta.cacheWriteTokens,
      });
      if (cost) {
        costUsdSum += cost.costUsd;
        costSamples += 1;
        if (cost.estimated) costEstimated = true;
        if (cost.longContext) longContext = true;
      }
    }
  }

  if (requestCount === 0) return null;

  const totalInput = inputTokens + cacheReadTokens + cacheWriteTokens;
  const totalTokens = totalInput + outputTokens;
  const cacheHitRate = totalInput > 0 ? cacheReadTokens / totalInput : null;
  const modelsList = Array.from(models);
  const compSummary = resolveCompactionSummary(bucket.checkpoints);

  return {
    startStepIdx: bucket.startStepIdx,
    endStepIdx: bucket.endStepIdx,
    requestCount,
    inputTokens,
    outputTokens,
    responseOutputTokens,
    thinkingOutputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    totalTokens,
    cacheHitRate,
    cacheDrop: false,
    cacheDropInputTokens: 0,
    avgTps: null,
    peakTps: null,
    avgTtftSec: null,
    modelTimeSec: Math.round(durationSec * 10) / 10,
    toolTimeSec: 0,
    estimatedCostUsd: costSamples > 0 ? Math.round(costUsdSum * 10_000) / 10_000 : null,
    costEstimated,
    longContext,
    errorCount: bucket.errorCount,
    modelLabel,
    ...(modelsList.length > 1 ? { models: modelsList } : {}),
    turnKind: 'compaction',
    compactionCount: compSummary.compactionCount,
    compactionBeforeTokens: compSummary.compactionBeforeTokens,
    compactionAfterTokens: compSummary.compactionAfterTokens,
  };
}

function finalizeTurnBucket(
  bucket: TurnBucket,
  modelByNum: ReadonlyMap<number, ModelIdentity>,
  lastModel: ModelIdentity | null
): TurnMetricsItem | null {
  const { acc } = bucket;
  if (acc.requestCount === 0 && bucket.errorCount === 0) {
    return finalizeStandaloneCompactionBucket(bucket, modelByNum, lastModel);
  }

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
  const compSummary =
    bucket.checkpoints.length > 0 ? resolveCompactionSummary(bucket.checkpoints) : null;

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
    ...(compSummary
      ? {
          compactionCount: compSummary.compactionCount,
          compactionBeforeTokens: compSummary.compactionBeforeTokens,
          compactionAfterTokens: compSummary.compactionAfterTokens,
        }
      : {}),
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
    const stat = await getSqliteFileStatInfoAsync(dbPath);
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
      const checkpointEvents: CheckpointEvent[] = [];

      if (tables.has('steps')) {
        // `+step_type` forces INTEGER PRIMARY KEY scan without a temp B-tree sort.
        const stepStmt = db.prepare(
          `SELECT idx, step_type, status,
                  CASE WHEN step_type IN (${CHECKPOINT_STEP_TYPE}, ${TOOL_STEP_TYPE}) THEN metadata ELSE NULL END AS meta_blob
           FROM steps
           WHERE idx >= ? AND +step_type IN (${USER_INPUT_STEP_TYPE}, ${CHECKPOINT_STEP_TYPE}, ${TOOL_STEP_TYPE})
           ORDER BY idx ASC`
        );
        for (const row of iterateRows(stepStmt, scanStepFloor)) {
          const sIdx = typeof row.idx === 'number' ? row.idx : Number(row.idx);
          const sType = typeof row.step_type === 'number' ? row.step_type : Number(row.step_type);
          const sStatus = typeof row.status === 'number' ? row.status : Number(row.status);
          if (!Number.isFinite(sIdx)) continue;
          if (sType === USER_INPUT_STEP_TYPE) {
            userStepIdxs.push(sIdx);
          } else if (sType === TOOL_STEP_TYPE && row.meta_blob) {
            const bytes = toUint8Array(row.meta_blob);
            if (bytes) {
              const iv = resolveToolExecutionInterval(parseStepMetadataTiming(bytes));
              if (iv) toolEvents.push({ stepIdx: sIdx, interval: iv });
            }
          } else if (
            sType === CHECKPOINT_STEP_TYPE &&
            (sStatus === DONE_STEP_STATUS || sStatus === CLEARED_STEP_STATUS) &&
            row.meta_blob
          ) {
            const bytes = toUint8Array(row.meta_blob);
            if (bytes) {
              const meta = parseStepMetadataCheckpoint(bytes);
              if (meta) {
                checkpointEvents.push({ stepIdx: sIdx, meta, afterTokens: null });
              }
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

      if (checkpointEvents.length > 0) {
        const firstCpIdx = checkpointEvents[0]!.stepIdx;
        const lastCpIdx = checkpointEvents[checkpointEvents.length - 1]!.stepIdx;
        if (lastCpIdx > maxSeenGmStepIdx) maxSeenGmStepIdx = lastCpIdx;
        if (minSeenGmStepIdx === null || firstCpIdx < minSeenGmStepIdx) {
          minSeenGmStepIdx = firstCpIdx;
        }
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

      // Attach checkpoint events to their owning turn bucket and resolve measured post-compaction
      // context tokens from the first valid subsequent gen_metadata request.
      let gmAfterCursor = 0;
      for (let i = 0; i < checkpointEvents.length; i += 1) {
        const cp = checkpointEvents[i]!;
        const nextCpStepIdx =
          i + 1 < checkpointEvents.length ? checkpointEvents[i + 1]!.stepIdx : null;
        while (gmAfterCursor < parsedGmRows.length) {
          const gm = parsedGmRows[gmAfterCursor]!;
          if (gm.maxStepIdx <= cp.stepIdx) {
            gmAfterCursor += 1;
            continue;
          }
          if (nextCpStepIdx !== null && gm.maxStepIdx >= nextCpStepIdx) {
            break;
          }
          const gmPrompt = gm.inputTokens + gm.cacheReadTokens + gm.cacheWriteTokens;
          if (!gm.hasError && gmPrompt > 0) {
            cp.afterTokens = gmPrompt;
            break;
          }
          gmAfterCursor += 1;
        }
        const bi = findBucketIndexForStep(buckets, cp.stepIdx);
        if (bi >= 0) {
          buckets[bi]!.checkpoints.push(cp);
        }
      }

      const seenKeys = canIncremental ? new Set(existing!.sealedSeenKeys) : new Set<string>();
      const baselineByModel = canIncremental
        ? new Map(existing!.sealedBaselineByModel)
        : new Map<string, number>();
      const modelByNum = canIncremental
        ? new Map(existing!.sealedModelByNum)
        : new Map<number, ModelIdentity>();
      let lastModel: ModelIdentity | null = canIncremental ? existing!.sealedLastModel : null;

      // Seal buckets strictly before the final bucket, keeping any trailing compaction bucket
      // unsealed while it waits for the first post-compaction model call to measure afterTokens.
      let sealCount = buckets.length > 1 ? buckets.length - 1 : 0;
      while (sealCount > 0) {
        const candidate = buckets[sealCount - 1]!;
        const hasPendingAfter =
          candidate.checkpoints.length > 0 &&
          candidate.checkpoints[candidate.checkpoints.length - 1]!.afterTokens === null;
        const laterHasCheckpoint = buckets.slice(sealCount).some((b) => b.checkpoints.length > 0);
        if (hasPendingAfter && !laterHasCheckpoint) {
          sealCount -= 1;
        } else {
          break;
        }
      }

      const nextSealedSeenKeys = canIncremental
        ? new Set(existing!.sealedSeenKeys)
        : new Set<string>();
      const nextSealedBaselineByModel = canIncremental
        ? new Map(existing!.sealedBaselineByModel)
        : new Map<string, number>();
      const nextSealedModelByNum = canIncremental
        ? new Map(existing!.sealedModelByNum)
        : new Map<number, ModelIdentity>();
      let nextSealedLastModel: ModelIdentity | null = canIncremental
        ? existing!.sealedLastModel
        : null;
      let nextSealedMaxGenIdx = canIncremental ? existing!.sealedMaxGenIdx : -1;

      let cpBaselineCursor = 0;
      const advanceCheckpointsUpTo = (stepIdxLimit: number) => {
        while (
          cpBaselineCursor < checkpointEvents.length &&
          checkpointEvents[cpBaselineCursor]!.stepIdx <= stepIdxLimit
        ) {
          const cpEv = checkpointEvents[cpBaselineCursor]!;
          const cpBi = findBucketIndexForStep(buckets, cpEv.stepIdx);
          // Context compaction intentionally rebuilds the prompt prefix; clear cache baseline so
          // the first post-compaction call is not misreported as an unexpected cache drop.
          baselineByModel.clear();
          if (cpBi >= 0 && cpBi < sealCount) {
            nextSealedBaselineByModel.clear();
          }
          cpBaselineCursor += 1;
        }
      };

      for (let i = 0; i < parsedGmRows.length; i += 1) {
        const parsed = parsedGmRows[i]!;
        if (parsed.maxStepIdx >= 0) {
          advanceCheckpointsUpTo(parsed.maxStepIdx);
        }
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
          if (parsed.modelId || parsed.modelLabel) {
            const identity: ModelIdentity = {
              modelId: parsed.modelId,
              modelLabel: parsed.modelLabel,
            };
            lastModel = identity;
            if (isSealing) nextSealedLastModel = identity;
            if (parsed.modelNum > 0) {
              modelByNum.set(parsed.modelNum, identity);
              if (isSealing) nextSealedModelByNum.set(parsed.modelNum, identity);
            }
          }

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
      advanceCheckpointsUpTo(Number.POSITIVE_INFINITY);

      const newlySealedTurns: TurnMetricsItem[] = [];
      const tailTurns: TurnMetricsItem[] = [];
      for (let i = 0; i < buckets.length; i += 1) {
        const finalized = finalizeTurnBucket(buckets[i]!, modelByNum, lastModel);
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
        sealCount < buckets.length ? buckets[sealCount]!.startStepIdx : scanStepFloor;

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
        sealedModelByNum: nextSealedModelByNum,
        sealedLastModel: nextSealedLastModel,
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
