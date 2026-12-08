import type { PerfReliefOptions } from '../../shared/core/config.ts';
import {
  RPC_DEFAULT_TIMEOUT_MS,
  RPC_LIVE_CONFIG_EVENT_CALLBACK,
  RPC_MAX_BINDING_CHUNK_CHARS,
  RPC_MAX_RESPONSE_CHUNK_COUNT,
  RPC_PERF_EVENT_CALLBACK,
  RPC_RECV_CALLBACK,
  RPC_SEND_BINDING,
  RPC_UPDATE_EVENT_CALLBACK,
  RPC_UPDATE_PROGRESS_EVENT_CALLBACK,
  RPC_WALLPAPER_EVENT_CALLBACK,
  type LiveConfigSnapshot,
  type RpcChunkEnvelope,
  type RpcContract,
  type RpcMethod,
  type RpcResponseEnvelope,
  type UpdateProgressSnapshot,
  type UpdateStatusSnapshot,
} from '../../shared/core/rpc.ts';
import type { WallpaperStateSnapshot } from '../../shared/features/wallpaper.ts';

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

type BridgeSendFn = (payload: string) => void;
type BridgeRecvFn = (envelope: RpcResponseEnvelope | RpcChunkEnvelope) => void;
type UpdateEventRecvFn = (status: UpdateStatusSnapshot | null) => void;
type UpdateProgressEventRecvFn = (progress: UpdateProgressSnapshot | null) => void;
type WallpaperEventRecvFn = (snapshot: WallpaperStateSnapshot) => void;
type PerfEventRecvFn = (options: PerfReliefOptions) => void;
type LiveConfigEventRecvFn = (snapshot: LiveConfigSnapshot) => void;

type GlobalWithRpc = typeof globalThis & {
  __AGT_GEN__?: number;
  __AGT_RPC_SEQ__?: number;
  [RPC_SEND_BINDING]?: BridgeSendFn;
  [RPC_RECV_CALLBACK]?: BridgeRecvFn;
  [RPC_UPDATE_EVENT_CALLBACK]?: UpdateEventRecvFn;
  [RPC_UPDATE_PROGRESS_EVENT_CALLBACK]?: UpdateProgressEventRecvFn;
  [RPC_WALLPAPER_EVENT_CALLBACK]?: WallpaperEventRecvFn;
  [RPC_PERF_EVENT_CALLBACK]?: PerfEventRecvFn;
  [RPC_LIVE_CONFIG_EVENT_CALLBACK]?: LiveConfigEventRecvFn;
};

const pending = new Map<number, PendingRpc>();
const responseChunkBuckets = new Map<
  number,
  { total: number; parts: Array<string | undefined>; received: number }
>();
const updateListeners = new Set<(status: UpdateStatusSnapshot | null) => void>();
const updateProgressListeners = new Set<(progress: UpdateProgressSnapshot | null) => void>();
const wallpaperListeners = new Set<(snapshot: WallpaperStateSnapshot) => void>();
const perfReliefListeners = new Set<(options: PerfReliefOptions) => void>();
const liveConfigListeners = new Set<(snapshot: LiveConfigSnapshot) => void>();
let nextRequestId = 1;
let rpcMounted = false;
let mountedGen: number | undefined;
let activeReceiver: BridgeRecvFn | null = null;
let activeUpdateReceiver: UpdateEventRecvFn | null = null;
let activeUpdateProgressReceiver: UpdateProgressEventRecvFn | null = null;
let activeWallpaperReceiver: WallpaperEventRecvFn | null = null;
let activePerfReceiver: PerfEventRecvFn | null = null;
let activeLiveConfigReceiver: LiveConfigEventRecvFn | null = null;
let latestUpdateStatus: UpdateStatusSnapshot | null = null;
let latestUpdateProgress: UpdateProgressSnapshot | null = null;
let latestWallpaperState: WallpaperStateSnapshot | null = null;
let latestPerfReliefOptions: PerfReliefOptions | null = null;
let latestLiveConfig: LiveConfigSnapshot | null = null;
let bootRpcAvailable: boolean | null = null;

function notifyUpdateListeners(status: UpdateStatusSnapshot | null): void {
  latestUpdateStatus = status;
  for (const listener of Array.from(updateListeners)) {
    try {
      listener(status);
    } catch {
      // Isolate listener errors.
    }
  }
}

function notifyWallpaperListeners(snapshot: WallpaperStateSnapshot): void {
  latestWallpaperState = snapshot;
  for (const listener of Array.from(wallpaperListeners)) {
    try {
      listener(snapshot);
    } catch {
      // Isolate listener errors.
    }
  }
}

export function getLatestUpdateStatus(): UpdateStatusSnapshot | null {
  return latestUpdateStatus;
}

export function emitLocalUpdateStatus(status: UpdateStatusSnapshot | null): void {
  notifyUpdateListeners(status);
}

export function subscribeUpdateStatus(
  listener: (status: UpdateStatusSnapshot | null) => void
): () => void {
  updateListeners.add(listener);
  return () => {
    updateListeners.delete(listener);
  };
}

function notifyUpdateProgressListeners(progress: UpdateProgressSnapshot | null): void {
  latestUpdateProgress = progress ? { ...progress } : null;
  for (const listener of Array.from(updateProgressListeners)) {
    try {
      listener(latestUpdateProgress);
    } catch {
      // Isolate listener errors.
    }
  }
}

export function getLatestUpdateProgress(): UpdateProgressSnapshot | null {
  return latestUpdateProgress;
}

export function emitLocalUpdateProgress(progress: UpdateProgressSnapshot | null): void {
  notifyUpdateProgressListeners(progress);
}

export function subscribeUpdateProgress(
  listener: (progress: UpdateProgressSnapshot | null) => void
): () => void {
  updateProgressListeners.add(listener);
  return () => {
    updateProgressListeners.delete(listener);
  };
}

export function getLatestWallpaperState(): WallpaperStateSnapshot | null {
  return latestWallpaperState;
}

export function emitLocalWallpaperState(snapshot: WallpaperStateSnapshot): void {
  notifyWallpaperListeners(snapshot);
}

export function subscribeWallpaperState(
  listener: (snapshot: WallpaperStateSnapshot) => void
): () => void {
  wallpaperListeners.add(listener);
  return () => {
    wallpaperListeners.delete(listener);
  };
}

function notifyPerfReliefListeners(options: PerfReliefOptions): void {
  latestPerfReliefOptions = { ...options };
  for (const listener of Array.from(perfReliefListeners)) {
    try {
      listener(latestPerfReliefOptions);
    } catch {
      // Isolate listener errors.
    }
  }
}

export function getLatestPerfReliefOptions(): PerfReliefOptions | null {
  return latestPerfReliefOptions;
}

export function emitLocalPerfReliefOptions(options: PerfReliefOptions): void {
  notifyPerfReliefListeners(options);
}

export function subscribePerfReliefOptions(
  listener: (options: PerfReliefOptions) => void
): () => void {
  perfReliefListeners.add(listener);
  return () => {
    perfReliefListeners.delete(listener);
  };
}

function notifyLiveConfigListeners(snapshot: LiveConfigSnapshot): void {
  latestLiveConfig = snapshot;
  for (const listener of Array.from(liveConfigListeners)) {
    try {
      listener(snapshot);
    } catch {
      // Isolate listener errors.
    }
  }
}

export function getLatestLiveConfig(): LiveConfigSnapshot | null {
  return latestLiveConfig;
}

export function emitLocalLiveConfig(snapshot: LiveConfigSnapshot): void {
  notifyLiveConfigListeners(snapshot);
}

export function subscribeLiveConfig(
  listener: (snapshot: LiveConfigSnapshot) => void
): () => void {
  liveConfigListeners.add(listener);
  return () => {
    liveConfigListeners.delete(listener);
  };
}

function handleResponse(raw: RpcResponseEnvelope | RpcChunkEnvelope): void {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'number') return;

  if ((raw as Partial<RpcChunkEnvelope>).__agtChunk === true) {
    const chunk = raw as Partial<RpcChunkEnvelope>;
    const waiter = pending.get(raw.id);
    if (!waiter) {
      responseChunkBuckets.delete(raw.id);
      return;
    }
    const rejectChunkError = (msg: string) => {
      responseChunkBuckets.delete(raw.id);
      pending.delete(raw.id);
      clearTimeout(waiter.timer);
      waiter.reject(new Error(msg));
    };
    if (
      typeof chunk.total !== 'number' ||
      !Number.isInteger(chunk.total) ||
      chunk.total < 1 ||
      chunk.total > RPC_MAX_RESPONSE_CHUNK_COUNT ||
      typeof chunk.seq !== 'number' ||
      !Number.isInteger(chunk.seq) ||
      chunk.seq < 0 ||
      chunk.seq >= chunk.total ||
      typeof chunk.data !== 'string'
    ) {
      rejectChunkError('Malformed chunked daemon RPC response');
      return;
    }
    let bucket = responseChunkBuckets.get(raw.id);
    if (!bucket) {
      bucket = {
        total: chunk.total,
        parts: new Array<string | undefined>(chunk.total),
        received: 0,
      };
      responseChunkBuckets.set(raw.id, bucket);
    } else if (bucket.total !== chunk.total) {
      rejectChunkError('Mismatched chunked daemon RPC response total');
      return;
    }
    if (bucket.parts[chunk.seq] === undefined) {
      bucket.received += 1;
    }
    bucket.parts[chunk.seq] = chunk.data;
    if (bucket.received === bucket.total) {
      responseChunkBuckets.delete(raw.id);
      try {
        const parsed = JSON.parse(bucket.parts.join('')) as RpcResponseEnvelope;
        handleResponse(parsed);
      } catch {
        rejectChunkError('Failed to parse reassembled daemon RPC response');
      }
    }
    return;
  }

  const envelope = raw as RpcResponseEnvelope;
  responseChunkBuckets.delete(envelope.id);
  const waiter = pending.get(envelope.id);
  if (!waiter) return;
  pending.delete(envelope.id);
  clearTimeout(waiter.timer);
  if (envelope.ok) {
    waiter.resolve(envelope.data);
  } else {
    waiter.reject(new Error(envelope.error || 'Daemon RPC request failed'));
  }
}

export function isDaemonRpcAvailable(): boolean {
  if (bootRpcAvailable === false) return false;
  const g = globalThis as GlobalWithRpc;
  return typeof g[RPC_SEND_BINDING] === 'function';
}

/**
 * Registers the response receiver on globalThis and returns a cleanup that aborts in-flight calls.
 */
export function mountRpc(
  initialUpdateStatus: UpdateStatusSnapshot | null = null,
  initialWallpaperState: WallpaperStateSnapshot | null = null,
  rpcAvailable?: boolean,
  initialPerfRelief: PerfReliefOptions | null = null,
  initialLiveConfig: LiveConfigSnapshot | null = null
): () => void {
  const g = globalThis as GlobalWithRpc;
  bootRpcAvailable = typeof rpcAvailable === 'boolean' ? rpcAvailable : null;
  if (bootRpcAvailable === false) {
    try {
      delete g[RPC_SEND_BINDING];
    } catch {
      // Ignore deletion failures in restricted environments.
    }
  }
  latestUpdateStatus = initialUpdateStatus;
  latestUpdateProgress = null;
  latestWallpaperState = initialWallpaperState;
  latestPerfReliefOptions = initialPerfRelief ? { ...initialPerfRelief } : null;
  latestLiveConfig = initialLiveConfig;
  const receiver: BridgeRecvFn = (envelope) => {
    handleResponse(envelope);
  };
  const updateReceiver: UpdateEventRecvFn = (status) => {
    notifyUpdateListeners(status ?? null);
  };
  const updateProgressReceiver: UpdateProgressEventRecvFn = (progress) => {
    notifyUpdateProgressListeners(progress ?? null);
  };
  const wallpaperReceiver: WallpaperEventRecvFn = (snapshot) => {
    if (snapshot && typeof snapshot === 'object') {
      notifyWallpaperListeners(snapshot);
    }
  };
  const perfReceiver: PerfEventRecvFn = (options) => {
    if (options && typeof options === 'object') {
      notifyPerfReliefListeners({
        idleAutoGc: Boolean(options.idleAutoGc),
      });
    }
  };
  const liveConfigReceiver: LiveConfigEventRecvFn = (snapshot) => {
    if (snapshot && typeof snapshot === 'object') {
      notifyLiveConfigListeners(snapshot);
    }
  };
  activeReceiver = receiver;
  activeUpdateReceiver = updateReceiver;
  activeUpdateProgressReceiver = updateProgressReceiver;
  activeWallpaperReceiver = wallpaperReceiver;
  activePerfReceiver = perfReceiver;
  activeLiveConfigReceiver = liveConfigReceiver;
  rpcMounted = true;
  mountedGen = typeof g.__AGT_GEN__ === 'number' ? g.__AGT_GEN__ : undefined;
  g[RPC_RECV_CALLBACK] = receiver;
  g[RPC_UPDATE_EVENT_CALLBACK] = updateReceiver;
  g[RPC_UPDATE_PROGRESS_EVENT_CALLBACK] = updateProgressReceiver;
  g[RPC_WALLPAPER_EVENT_CALLBACK] = wallpaperReceiver;
  g[RPC_PERF_EVENT_CALLBACK] = perfReceiver;
  g[RPC_LIVE_CONFIG_EVENT_CALLBACK] = liveConfigReceiver;

  return () => {
    rpcMounted = false;
    mountedGen = undefined;
    bootRpcAvailable = null;
    latestUpdateProgress = null;
    for (const [id, waiter] of pending) {
      pending.delete(id);
      clearTimeout(waiter.timer);
      waiter.reject(new Error('Daemon RPC client disposed'));
    }
    responseChunkBuckets.clear();
    updateListeners.clear();
    updateProgressListeners.clear();
    wallpaperListeners.clear();
    perfReliefListeners.clear();
    liveConfigListeners.clear();
    if (activeReceiver === receiver) {
      activeReceiver = null;
      if (g[RPC_RECV_CALLBACK] === receiver) {
        delete g[RPC_RECV_CALLBACK];
      }
    }
    if (activeUpdateReceiver === updateReceiver) {
      activeUpdateReceiver = null;
      if (g[RPC_UPDATE_EVENT_CALLBACK] === updateReceiver) {
        delete g[RPC_UPDATE_EVENT_CALLBACK];
      }
    }
    if (activeUpdateProgressReceiver === updateProgressReceiver) {
      activeUpdateProgressReceiver = null;
      if (g[RPC_UPDATE_PROGRESS_EVENT_CALLBACK] === updateProgressReceiver) {
        delete g[RPC_UPDATE_PROGRESS_EVENT_CALLBACK];
      }
    }
    if (activeWallpaperReceiver === wallpaperReceiver) {
      activeWallpaperReceiver = null;
      if (g[RPC_WALLPAPER_EVENT_CALLBACK] === wallpaperReceiver) {
        delete g[RPC_WALLPAPER_EVENT_CALLBACK];
      }
    }
    if (activePerfReceiver === perfReceiver) {
      activePerfReceiver = null;
      if (g[RPC_PERF_EVENT_CALLBACK] === perfReceiver) {
        delete g[RPC_PERF_EVENT_CALLBACK];
      }
    }
    if (activeLiveConfigReceiver === liveConfigReceiver) {
      activeLiveConfigReceiver = null;
      if (g[RPC_LIVE_CONFIG_EVENT_CALLBACK] === liveConfigReceiver) {
        delete g[RPC_LIVE_CONFIG_EVENT_CALLBACK];
      }
    }
  };
}

/**
 * Sends a typed RPC request to the local background daemon over CDP Runtime.addBinding.
 */
export function callDaemon<M extends RpcMethod>(
  method: M,
  ...rest: RpcContract[M]['req'] extends undefined
    ? [params?: undefined, timeoutMs?: number]
    : [params: RpcContract[M]['req'], timeoutMs?: number]
): Promise<RpcContract[M]['res']> {
  const [params, customTimeoutMs] = rest;
  const g = globalThis as GlobalWithRpc;
  const send = g[RPC_SEND_BINDING];

  if (typeof send !== 'function') {
    return Promise.reject(new Error(`Daemon RPC bridge is unavailable for "${method}"`));
  }

  // Never let a disposed or superseded generation overwrite globalThis[RPC_RECV_CALLBACK].
  if (
    !rpcMounted ||
    !activeReceiver ||
    (mountedGen !== undefined && g.__AGT_GEN__ !== mountedGen) ||
    (g[RPC_RECV_CALLBACK] !== undefined && g[RPC_RECV_CALLBACK] !== activeReceiver)
  ) {
    return Promise.reject(new Error(`Daemon RPC client is disposed or superseded for "${method}"`));
  }

  if (g[RPC_RECV_CALLBACK] === undefined) {
    g[RPC_RECV_CALLBACK] = activeReceiver;
  }

  const seq =
    typeof g.__AGT_RPC_SEQ__ === 'number' &&
    Number.isInteger(g.__AGT_RPC_SEQ__) &&
    g.__AGT_RPC_SEQ__ >= 1
      ? Math.max(g.__AGT_RPC_SEQ__ + 1, nextRequestId)
      : nextRequestId;
  g.__AGT_RPC_SEQ__ = seq;
  nextRequestId = seq + 1;
  const id = seq;
  const timeoutMs =
    typeof customTimeoutMs === 'number' && customTimeoutMs > 0
      ? customTimeoutMs
      : RPC_DEFAULT_TIMEOUT_MS[method];

  return new Promise<RpcContract[M]['res']>((resolve, reject) => {
    const timer = setTimeout(() => {
      responseChunkBuckets.delete(id);
      if (pending.delete(id)) {
        reject(new Error(`Daemon RPC timeout (${timeoutMs}ms): ${method}`));
      }
    }, timeoutMs);

    pending.set(id, {
      resolve: (val) => resolve(val as RpcContract[M]['res']),
      reject,
      timer,
    });

    try {
      const serialized = JSON.stringify({ id, method, params });
      if (serialized.length <= RPC_MAX_BINDING_CHUNK_CHARS) {
        send(serialized);
      } else {
        const total = Math.ceil(serialized.length / RPC_MAX_BINDING_CHUNK_CHARS);
        for (let seq = 0; seq < total; seq += 1) {
          const chunk: RpcChunkEnvelope = {
            __agtChunk: true,
            id,
            seq,
            total,
            data: serialized.slice(
              seq * RPC_MAX_BINDING_CHUNK_CHARS,
              (seq + 1) * RPC_MAX_BINDING_CHUNK_CHARS
            ),
          };
          send(JSON.stringify(chunk));
        }
      }
    } catch (err) {
      if (pending.delete(id)) {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    }
  });
}
