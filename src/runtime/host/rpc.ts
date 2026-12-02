import {
  RPC_DEFAULT_TIMEOUT_MS,
  RPC_RECV_CALLBACK,
  RPC_SEND_BINDING,
  RPC_UPDATE_EVENT_CALLBACK,
  type RpcContract,
  type RpcMethod,
  type RpcResponseEnvelope,
  type UpdateStatusSnapshot,
} from '../../shared/rpc.ts';

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

type BridgeSendFn = (payload: string) => void;
type BridgeRecvFn = (envelope: RpcResponseEnvelope) => void;
type UpdateEventRecvFn = (status: UpdateStatusSnapshot | null) => void;

type GlobalWithRpc = typeof globalThis & {
  [RPC_SEND_BINDING]?: BridgeSendFn;
  [RPC_RECV_CALLBACK]?: BridgeRecvFn;
  [RPC_UPDATE_EVENT_CALLBACK]?: UpdateEventRecvFn;
};

const pending = new Map<number, PendingRpc>();
const updateListeners = new Set<(status: UpdateStatusSnapshot | null) => void>();
let nextRequestId = 1;
let activeReceiver: BridgeRecvFn | null = null;
let activeUpdateReceiver: UpdateEventRecvFn | null = null;
let latestUpdateStatus: UpdateStatusSnapshot | null = null;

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

function handleResponse(envelope: RpcResponseEnvelope): void {
  if (!envelope || typeof envelope.id !== 'number') return;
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
  const g = globalThis as GlobalWithRpc;
  return typeof g[RPC_SEND_BINDING] === 'function';
}

/**
 * Registers the response receiver on globalThis and returns a cleanup that aborts in-flight calls.
 */
export function mountRpc(initialUpdateStatus: UpdateStatusSnapshot | null = null): () => void {
  const g = globalThis as GlobalWithRpc;
  latestUpdateStatus = initialUpdateStatus;
  const receiver: BridgeRecvFn = (envelope) => {
    handleResponse(envelope);
  };
  const updateReceiver: UpdateEventRecvFn = (status) => {
    notifyUpdateListeners(status ?? null);
  };
  activeReceiver = receiver;
  activeUpdateReceiver = updateReceiver;
  g[RPC_RECV_CALLBACK] = receiver;
  g[RPC_UPDATE_EVENT_CALLBACK] = updateReceiver;

  return () => {
    for (const [id, waiter] of pending) {
      pending.delete(id);
      clearTimeout(waiter.timer);
      waiter.reject(new Error('Daemon RPC client disposed'));
    }
    updateListeners.clear();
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

  if (!activeReceiver || g[RPC_RECV_CALLBACK] !== activeReceiver) {
    const receiver: BridgeRecvFn = (envelope) => handleResponse(envelope);
    activeReceiver = receiver;
    g[RPC_RECV_CALLBACK] = receiver;
  }

  const id = nextRequestId++;
  const timeoutMs =
    typeof customTimeoutMs === 'number' && customTimeoutMs > 0
      ? customTimeoutMs
      : RPC_DEFAULT_TIMEOUT_MS[method];

  return new Promise<RpcContract[M]['res']>((resolve, reject) => {
    const timer = setTimeout(() => {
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
      send(JSON.stringify({ id, method, params }));
    } catch (err) {
      if (pending.delete(id)) {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    }
  });
}
