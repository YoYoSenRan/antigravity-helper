import fs from 'node:fs';
import type { BootPayload } from '../runtime/index.ts';
import type { PerfReliefOptions, ThemeConfig } from '../shared/config.ts';
import {
  parseRpcRequest,
  RPC_LIVE_CONFIG_EVENT_CALLBACK,
  RPC_MAX_CHUNK_COUNT,
  RPC_MAX_REASSEMBLED_CHARS,
  RPC_PERF_EVENT_CALLBACK,
  RPC_RECV_CALLBACK,
  RPC_SEND_BINDING,
  RPC_UPDATE_EVENT_CALLBACK,
  RPC_WALLPAPER_EVENT_CALLBACK,
  type LiveConfigSnapshot,
  type RpcChunkEnvelope,
  type RpcDispatchMeta,
  type RpcHandlerMap,
  type RpcRequestEnvelope,
  type RpcResponseEnvelope,
  type UpdateStatusSnapshot,
} from '../shared/rpc.ts';
import { buildRuntimeSourceUrl, type PerfGcResult } from '../shared/perf.ts';
import type { WallpaperStateSnapshot } from '../shared/wallpaper.ts';
import { parsePortFileContent, type ResolvedPaths } from './paths.ts';
import type { CdpTargetPerfSample } from './perf.ts';

export interface CdpTarget {
  id: string;
  type: string;
  title?: string;
  url?: string;
  webSocketDebuggerUrl?: string;
}

export interface CdpBridgeOptions {
  getPayload: () => { boot: BootPayload; runtimeJs: string };
  getPaths: () => ResolvedPaths;
  getConfig: () => ThemeConfig;
  log?: (message: string) => void;
  onAttached?: () => void;
  onScanComplete?: (status: { portReachable: boolean; targetCount: number }) => void;
  rpcHandlers?: RpcHandlerMap;
}

function extractRawRequestId(raw: string): number | null {
  try {
    const parsed = JSON.parse(raw) as { id?: unknown };
    return typeof parsed?.id === 'number' && Number.isInteger(parsed.id) && parsed.id > 0
      ? parsed.id
      : null;
  } catch {
    return null;
  }
}

const CHUNK_PREFIX = '{"__agtChunk":true,';
const CHUNK_STALE_MS = 30_000;
const CHUNK_PRUNE_INTERVAL_MS = 5_000;
const CHUNK_MAX_BUCKETS = 8;
const CHUNK_MAX_TOTAL_CHARS = 30_000_000;

export interface RpcPayloadReassembler {
  push: (rawPayload: string, nowMs?: number) => { status: 'complete'; payload: string } | { status: 'pending' } | { status: 'invalid'; id: number | null; error: string };
  clear: () => void;
}

/**
 * Reassembles chunked Runtime.bindingCalled RPC payloads while bounding memory and rejecting malformed frames.
 */
export function createRpcPayloadReassembler(): RpcPayloadReassembler {
  const buckets = new Map<
    number,
    { total: number; parts: Array<string | undefined>; received: number; chars: number; updatedAt: number }
  >();
  let totalChars = 0;
  let lastPruneAt = 0;

  const deleteBucket = (id: number) => {
    const existing = buckets.get(id);
    if (!existing) return;
    totalChars = Math.max(0, totalChars - existing.chars);
    buckets.delete(id);
  };

  const prune = (nowMs: number, force = false) => {
    if (!force && buckets.size === 0) return;
    if (!force && nowMs - lastPruneAt < CHUNK_PRUNE_INTERVAL_MS) return;
    lastPruneAt = nowMs;
    for (const [id, bucket] of buckets) {
      if (nowMs - bucket.updatedAt > CHUNK_STALE_MS) {
        deleteBucket(id);
      }
    }
  };

  return {
    push(rawPayload: string, nowMs = Date.now()) {
      if (!rawPayload.startsWith(CHUNK_PREFIX)) {
        prune(nowMs, false);
        return { status: 'complete', payload: rawPayload };
      }
      prune(nowMs, true);
      let parsed: Partial<RpcChunkEnvelope> | null = null;
      try {
        parsed = JSON.parse(rawPayload) as Partial<RpcChunkEnvelope>;
      } catch {
        return { status: 'invalid', id: null, error: 'Malformed RPC chunk envelope' };
      }
      if (
        !parsed ||
        parsed.__agtChunk !== true ||
        typeof parsed.id !== 'number' ||
        !Number.isInteger(parsed.id) ||
        parsed.id <= 0 ||
        typeof parsed.total !== 'number' ||
        !Number.isInteger(parsed.total) ||
        parsed.total < 1 ||
        parsed.total > RPC_MAX_CHUNK_COUNT ||
        typeof parsed.seq !== 'number' ||
        !Number.isInteger(parsed.seq) ||
        parsed.seq < 0 ||
        parsed.seq >= parsed.total ||
        typeof parsed.data !== 'string'
      ) {
        const id =
          parsed && typeof parsed.id === 'number' && Number.isInteger(parsed.id) && parsed.id > 0
            ? parsed.id
            : null;
        if (id !== null) deleteBucket(id);
        return { status: 'invalid', id, error: 'Invalid RPC chunk metadata' };
      }

      let bucket = buckets.get(parsed.id);
      if (!bucket) {
        if (buckets.size >= CHUNK_MAX_BUCKETS) {
          return { status: 'invalid', id: parsed.id, error: 'Too many concurrent chunked RPC payloads' };
        }
        bucket = {
          total: parsed.total,
          parts: new Array<string | undefined>(parsed.total),
          received: 0,
          chars: 0,
          updatedAt: nowMs,
        };
        buckets.set(parsed.id, bucket);
      } else if (bucket.total !== parsed.total) {
        deleteBucket(parsed.id);
        return { status: 'invalid', id: parsed.id, error: 'Mismatched RPC chunk total' };
      }

      const prevPart = bucket.parts[parsed.seq];
      const deltaChars = parsed.data.length - (prevPart?.length ?? 0);
      const nextChars = bucket.chars + deltaChars;
      if (nextChars > RPC_MAX_REASSEMBLED_CHARS || totalChars + deltaChars > CHUNK_MAX_TOTAL_CHARS) {
        deleteBucket(parsed.id);
        return { status: 'invalid', id: parsed.id, error: 'RPC payload exceeds size limit' };
      }

      if (prevPart === undefined) {
        bucket.received += 1;
      }
      bucket.parts[parsed.seq] = parsed.data;
      bucket.chars = nextChars;
      totalChars += deltaChars;
      bucket.updatedAt = nowMs;

      if (bucket.received === bucket.total) {
        deleteBucket(parsed.id);
        return { status: 'complete', payload: bucket.parts.join('') };
      }
      return { status: 'pending' };
    },
    clear() {
      buckets.clear();
      totalChars = 0;
    },
  };
}

/**
 * Validates and dispatches a raw JSON RPC string from Runtime.bindingCalled to a typed handler map.
 */
export async function dispatchRpcPayload(
  rawPayload: string,
  handlers: RpcHandlerMap,
  meta?: RpcDispatchMeta
): Promise<RpcResponseEnvelope | null> {
  const req: RpcRequestEnvelope | null = parseRpcRequest(rawPayload);
  if (!req) {
    const rawId = extractRawRequestId(rawPayload);
    return rawId !== null
      ? { id: rawId, ok: false, error: 'Invalid or unsupported RPC request' }
      : null;
  }

  try {
    const handler = handlers[req.method] as (
      params: unknown,
      dispatchMeta?: RpcDispatchMeta
    ) => Promise<unknown> | unknown;
    const data = await handler(req.params, meta);
    return { id: req.id, ok: true, data };
  } catch (err) {
    return {
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface CdpOneShotResult {
  port: number | null;
  reachable: boolean;
  targetCount: number;
  affectedCount: number;
}

export interface CdpBridge {
  start: () => void;
  reloadAll: () => Promise<void>;
  refreshNewDocumentScripts: () => Promise<void>;
  broadcastUpdateStatus: (status: UpdateStatusSnapshot | null) => Promise<void>;
  broadcastWallpaperState: (snapshot: WallpaperStateSnapshot) => Promise<void>;
  broadcastPerfRelief: (options: PerfReliefOptions) => Promise<void>;
  broadcastLiveConfig: (snapshot: LiveConfigSnapshot) => Promise<void>;
  samplePerfTarget: (targetId?: string) => Promise<CdpTargetPerfSample | null>;
  disablePerfTarget: (targetId?: string) => Promise<void>;
  runPerfGcTarget: (targetId?: string) => Promise<PerfGcResult>;
  stop: () => Promise<void>;
  attachedCount: () => number;
}

type CdpSendFn = (
  method: string,
  params?: Record<string, unknown>,
  timeoutMs?: number
) => Promise<unknown>;

export interface TargetRpcProbeResult {
  hasSend: boolean;
  rpcAvailable: boolean | null;
}

/**
 * Probes whether the page still holds the live RPC send binding and daemon boot flag.
 */
export async function probeTargetRpcState(
  send: CdpSendFn,
  bindingName = RPC_SEND_BINDING
): Promise<TargetRpcProbeResult | null> {
  try {
    const res = (await send(
      'Runtime.evaluate',
      {
        expression: `(() => ({ hasSend: typeof globalThis[${JSON.stringify(bindingName)}] === 'function', rpcAvailable: typeof globalThis.__AGT_BOOT__?.rpcAvailable === 'boolean' ? globalThis.__AGT_BOOT__.rpcAvailable : null }))()`,
        returnByValue: true,
      },
      3000
    )) as { result?: { result?: { value?: unknown } } } | null;
    const val = res?.result?.result?.value;
    if (!val || typeof val !== 'object') return null;
    const rec = val as { hasSend?: unknown; rpcAvailable?: unknown };
    return {
      hasSend: rec.hasSend === true,
      rpcAvailable: typeof rec.rpcAvailable === 'boolean' ? rec.rpcAvailable : null,
    };
  } catch {
    return null;
  }
}

/**
 * Ensures CDP Runtime.addBinding is active on the target. When the global property was deleted
 * in-page (e.g. by a one-shot inject or cleanup), Chromium requires removeBinding before addBinding
 * to re-expose the function on globalThis.
 */
export async function ensureTargetRpcBinding(
  send: CdpSendFn,
  options?: { bindingName?: string; rebindIfMissing?: boolean; forceRebind?: boolean }
): Promise<{ ok: boolean; rebound: boolean; error?: string }> {
  const bindingName = options?.bindingName ?? RPC_SEND_BINDING;
  const forceRebind = options?.forceRebind === true;
  const rebindIfMissing = options?.rebindIfMissing === true;

  try {
    if (rebindIfMissing && !forceRebind) {
      const probe = await probeTargetRpcState(send, bindingName);
      if (probe?.hasSend) {
        return { ok: true, rebound: false };
      }
    }

    await send('Runtime.enable').catch(() => {});
    if (forceRebind || rebindIfMissing) {
      await send('Runtime.removeBinding', { name: bindingName }).catch(() => {});
    }
    await send('Runtime.addBinding', { name: bindingName });

    if (forceRebind || rebindIfMissing) {
      const verify = await probeTargetRpcState(send, bindingName);
      if (verify && !verify.hasSend) {
        return { ok: false, rebound: true, error: `Binding ${bindingName} remained missing after rebind` };
      }
    }
    return { ok: true, rebound: true };
  } catch (err) {
    return {
      ok: false,
      rebound: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

interface AttachedTarget {
  id: string;
  url: string;
  ws: WebSocket;
  evalScriptId: string | null;
  healing: boolean;
  perfEnabled: boolean;
  pending: Map<number, { resolve: (res: unknown) => void; reject: (err: Error) => void }>;
  nextId: number;
  send: CdpSendFn;
  updateNewDocumentScript: () => Promise<string>;
  inject: () => Promise<void>;
  healRpcIfNeeded: () => Promise<void>;
  cleanupAndClose: () => Promise<void>;
}

function parseArgvDebugPort(argvFile: string): number | null {
  try {
    if (!fs.existsSync(argvFile)) return null;
    const raw = fs.readFileSync(argvFile, 'utf8');
    // Match "remote-debugging-port": 9222 ignoring line comments in Electron's JSONC argv.json
    const stripped = raw.replace(/^\s*\/\/.*$/gm, '');
    const match = stripped.match(/"remote-debugging-port"\s*:\s*(\d+)/);
    if (!match) return null;
    const port = Number(match[1]);
    return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
  } catch {
    return null;
  }
}

export function resolveActivePortFile(
  paths: ResolvedPaths
): { file: string; port: number } | null {
  const candidates =
    paths.portFileCandidates && paths.portFileCandidates.length > 0
      ? paths.portFileCandidates
      : [paths.portFile];

  if (candidates.length === 1) {
    const file = candidates[0];
    try {
      if (fs.existsSync(file)) {
        const port = parsePortFileContent(fs.readFileSync(file, 'utf8'));
        if (port !== null) return { file, port };
      }
    } catch {
      // Ignore unreadable DevToolsActivePort and fall back to argv/config.
    }
    return null;
  }

  const existing: Array<{ file: string; mtimeMs: number }> = [];
  for (const file of candidates) {
    try {
      const st = fs.statSync(file, { throwIfNoEntry: false });
      if (st && st.isFile() && st.size > 0) {
        existing.push({ file, mtimeMs: st.mtimeMs });
      }
    } catch {
      // Ignore unreadable candidate path.
    }
  }
  existing.sort((a, b) => b.mtimeMs - a.mtimeMs);

  for (const item of existing) {
    try {
      const port = parsePortFileContent(fs.readFileSync(item.file, 'utf8'));
      if (port !== null) return { file: item.file, port };
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

export function discoverCdpPort(paths: ResolvedPaths, config: ThemeConfig): number | null {
  const active = resolveActivePortFile(paths);
  if (active !== null) return active.port;

  const argvPort = parseArgvDebugPort(paths.argvFile);
  if (argvPort !== null) return argvPort;

  const fallback = config.cdp.fallbackPort;
  return Number.isInteger(fallback) && fallback > 0 && fallback <= 65535 ? fallback : null;
}

const LOCAL_HOST_URL_RE = /^(?:https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)|(?:vscode-file|file):\/\/)/i;
const ANTIGRAVITY_TITLE_RE = /(?:^|\s[-–—]\s)Antigravity$/i;

/**
 * Returns true only for Antigravity host renderer pages (excludes built-in browser tabs and splash pages).
 */
export function isEligibleAntigravityTarget(t: CdpTarget): boolean {
  if (!t || t.type !== 'page' || !t.webSocketDebuggerUrl) return false;
  const url = String(t.url || '').trim();
  const title = String(t.title || '').trim();
  if (!url || url === 'about:blank') return false;
  if (/^(?:devtools|data|chrome|chrome-extension|edge):/i.test(url)) return false;
  if (title.includes('Launchpad')) return false;
  if (url.startsWith('vscode-file://')) return true;
  return LOCAL_HOST_URL_RE.test(url) && ANTIGRAVITY_TITLE_RE.test(title);
}

export async function listEligibleTargets(port: number): Promise<CdpTarget[]> {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
    signal: AbortSignal.timeout(2500),
  });
  if (!res.ok) {
    throw new Error(`CDP /json/list returned HTTP ${res.status}`);
  }
  const items = (await res.json()) as unknown;
  if (!Array.isArray(items)) return [];
  return (items as CdpTarget[]).filter(isEligibleAntigravityTarget);
}

function buildEffectiveScript(
  payload: { boot: BootPayload; runtimeJs: string },
  targetUrl?: string
): string {
  const bootJson = JSON.stringify(payload.boot);
  const sourceUrl = buildRuntimeSourceUrl(targetUrl);
  const suffix = sourceUrl ? `\n//# sourceURL=${sourceUrl}\n` : '';
  return `globalThis.__AGT_BOOT__ = ${bootJson};\n${payload.runtimeJs}${suffix}`;
}

export function createCdpBridge(options: CdpBridgeOptions): CdpBridge {
  const log = options.log ?? (() => {});
  const attached = new Map<string, AttachedTarget>();
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let scanning = false;
  let stopped = false;

  const attachTarget = (target: CdpTarget): Promise<void> => {
    const wsUrl = target.webSocketDebuggerUrl;
    if (!wsUrl) return Promise.resolve();

    return new Promise((resolveAttach) => {
      let settled = false;
      let connectTimer: ReturnType<typeof setTimeout> | null = null;
      const clearConnectTimer = () => {
        if (connectTimer !== null) {
          clearTimeout(connectTimer);
          connectTimer = null;
        }
      };
      const done = () => {
        clearConnectTimer();
        if (!settled) {
          settled = true;
          resolveAttach();
        }
      };

      const ws = new WebSocket(wsUrl);
      connectTimer = setTimeout(() => {
        connectTimer = null;
        if (!settled && ws.readyState === WebSocket.CONNECTING) {
          log(`CDP handshake timed out on target ${target.id}`);
          try {
            ws.close();
          } catch {}
          done();
        }
      }, 8_000);
      const pending = new Map<
        number,
        { resolve: (res: unknown) => void; reject: (err: Error) => void }
      >();
      let scriptUpdateChain: Promise<void> = Promise.resolve();

      const entry: AttachedTarget = {
        id: target.id,
        url: String(target.url || ''),
        ws,
        evalScriptId: null,
        healing: false,
        perfEnabled: false,
        pending,
        nextId: 1,
        send(method, params = {}, timeoutMs = 10000) {
          if (ws.readyState !== WebSocket.OPEN) {
            return Promise.reject(new Error(`WebSocket is not open for ${method}`));
          }
          const id = entry.nextId++;
          return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
              if (pending.delete(id)) {
                reject(new Error(`CDP timeout: ${method}`));
              }
            }, timeoutMs);
            pending.set(id, {
              resolve: (val) => {
                clearTimeout(timeout);
                resolve(val);
              },
              reject: (err) => {
                clearTimeout(timeout);
                reject(err);
              },
            });
            try {
              ws.send(JSON.stringify({ id, method, params }));
            } catch (err) {
              clearTimeout(timeout);
              pending.delete(id);
              reject(err instanceof Error ? err : new Error(String(err)));
            }
          });
        },
        updateNewDocumentScript() {
          const run = async (): Promise<string> => {
            const source = buildEffectiveScript(options.getPayload(), entry.url);
            if (entry.evalScriptId) {
              const prevId = entry.evalScriptId;
              entry.evalScriptId = null;
              await entry
                .send('Page.removeScriptToEvaluateOnNewDocument', { identifier: prevId })
                .catch(() => {});
            }
            const addRes = (await entry
              .send('Page.addScriptToEvaluateOnNewDocument', { source })
              .catch(() => null)) as { result?: { identifier?: string } } | null;
            if (addRes?.result?.identifier) {
              entry.evalScriptId = addRes.result.identifier;
            }
            return source;
          };
          const queued = scriptUpdateChain.then(run, run);
          scriptUpdateChain = queued.then(
            () => undefined,
            () => undefined
          );
          return queued;
        },
        async inject() {
          if (options.rpcHandlers) {
            const bindRes = await ensureTargetRpcBinding(entry.send, { rebindIfMissing: true });
            if (!bindRes.ok) {
              log(`RPC binding check failed on ${target.id}: ${bindRes.error || 'unknown error'}`);
            } else if (bindRes.rebound) {
              log(`Restored missing RPC binding on target ${target.id} before reload`);
            }
          }
          const source = await entry.updateNewDocumentScript();
          await entry.send('Runtime.evaluate', {
            expression: source,
            awaitPromise: false,
          });
        },
        async healRpcIfNeeded() {
          if (
            !options.rpcHandlers ||
            !options.getConfig().enabled ||
            entry.healing ||
            ws.readyState !== WebSocket.OPEN
          ) {
            return;
          }
          const probe = await probeTargetRpcState(entry.send);
          if (!probe || (probe.hasSend && probe.rpcAvailable === true)) return;

          entry.healing = true;
          try {
            log(
              `RPC bridge interrupted on target ${target.id} (hasSend=${probe.hasSend}, rpcAvailable=${String(probe.rpcAvailable)}); healing...`
            );
            if (!probe.hasSend) {
              const rebind = await ensureTargetRpcBinding(entry.send, { forceRebind: true });
              if (!rebind.ok) {
                log(`Failed to restore RPC binding on ${target.id}: ${rebind.error || 'unknown error'}`);
                return;
              }
            }
            const source = await entry.updateNewDocumentScript();
            await entry.send('Runtime.evaluate', {
              expression: source,
              awaitPromise: false,
            });
            log(`Restored live RPC bridge on target ${target.id}`);
          } catch (err) {
            log(`Failed to heal RPC bridge on ${target.id}: ${err instanceof Error ? err.message : String(err)}`);
          } finally {
            entry.healing = false;
          }
        },
        async cleanupAndClose() {
          if (entry.perfEnabled) {
            entry.perfEnabled = false;
            await entry.send('Performance.disable', {}, 2500).catch(() => {});
          }
          if (entry.evalScriptId) {
            await entry
              .send('Page.removeScriptToEvaluateOnNewDocument', { identifier: entry.evalScriptId })
              .catch(() => {});
            entry.evalScriptId = null;
          }
          if (options.rpcHandlers) {
            await entry
              .send('Runtime.removeBinding', { name: RPC_SEND_BINDING })
              .catch(() => {});
          }
          const cleanupExpr = options.rpcHandlers
            ? `try { globalThis.__AGT_CLEANUP__?.(); } catch {} try { delete globalThis.${RPC_SEND_BINDING}; } catch {}`
            : 'try { globalThis.__AGT_CLEANUP__?.(); } catch {}';
          await entry
            .send('Runtime.evaluate', {
              expression: cleanupExpr,
            })
            .catch(() => {});
          try {
            ws.close();
          } catch {
            // Ignore close errors.
          }
        },
      };

      const reassembler = createRpcPayloadReassembler();

      const sendRpcEnvelope = async (
        envelope: RpcResponseEnvelope,
        contextId?: number
      ): Promise<void> => {
        if (ws.readyState !== WebSocket.OPEN) return;
        const evalParams: Record<string, unknown> = {
          expression: `try { globalThis.${RPC_RECV_CALLBACK}?.(${JSON.stringify(envelope)}); } catch {}`,
          awaitPromise: false,
        };
        if (typeof contextId === 'number' && Number.isInteger(contextId)) {
          evalParams.contextId = contextId;
        }
        await entry.send('Runtime.evaluate', evalParams, 15000).catch(() => {});
      };

      const handleBindingCalled = async (payload: string, contextId?: number): Promise<void> => {
        if (!options.rpcHandlers) return;
        const assembled = reassembler.push(payload);
        if (assembled.status === 'pending') return;
        if (assembled.status === 'invalid') {
          if (assembled.id !== null) {
            await sendRpcEnvelope({ id: assembled.id, ok: false, error: assembled.error }, contextId);
          }
          return;
        }
        const envelope = await dispatchRpcPayload(assembled.payload, options.rpcHandlers, {
          targetId: target.id,
        });
        if (!envelope) return;
        await sendRpcEnvelope(envelope, contextId);
      };

      ws.addEventListener('message', (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as {
            id?: number;
            method?: string;
            params?: { name?: string; payload?: string; executionContextId?: number };
            error?: { message?: string };
          };
          if (typeof msg.id === 'number') {
            const waiter = pending.get(msg.id);
            if (waiter) {
              pending.delete(msg.id);
              if (msg.error) {
                waiter.reject(new Error(msg.error.message || 'CDP error'));
              } else {
                waiter.resolve(msg);
              }
            }
            return;
          }
          if (
            msg.method === 'Runtime.bindingCalled' &&
            msg.params?.name === RPC_SEND_BINDING &&
            typeof msg.params.payload === 'string'
          ) {
            void handleBindingCalled(msg.params.payload, msg.params.executionContextId);
          }
        } catch {
          // Ignore malformed CDP frames.
        }
      });

      ws.addEventListener('open', () => {
        clearConnectTimer();
        if (stopped) {
          try {
            ws.close();
          } catch {}
          done();
          return;
        }
        attached.set(target.id, entry);
        const setupRpc = options.rpcHandlers
          ? ensureTargetRpcBinding(entry.send, { forceRebind: true }).then((res) => {
              if (!res.ok) {
                log(`Initial RPC binding failed on ${target.id}: ${res.error || 'unknown error'}`);
              }
            })
          : Promise.resolve();

        void entry
          .send('Page.enable')
          .catch(() => {})
          .then(() => setupRpc)
          .then(async () => {
            const source = await entry.updateNewDocumentScript();
            await entry.send('Runtime.evaluate', {
              expression: source,
              awaitPromise: false,
            });
          })
          .then(() => {
            options.onAttached?.();
            log(`Injected into target ${target.id} (${target.title || target.url || 'page'})`);
          })
          .catch((err) => {
            log(`Injection failed on ${target.id}: ${err instanceof Error ? err.message : String(err)}`);
            // Evict failed initial attachment so the next scan cleanly retries instead of staying zombie-attached.
            attached.delete(target.id);
            try {
              ws.close();
            } catch {}
          })
          .finally(done);
      });

      ws.addEventListener('close', (event) => {
        const wasAttached = attached.delete(target.id);
        reassembler.clear();
        for (const [, waiter] of pending) {
          waiter.reject(new Error('CDP socket closed'));
        }
        pending.clear();
        if (wasAttached && !stopped) {
          const code = typeof (event as { code?: unknown })?.code === 'number' ? (event as { code: number }).code : 0;
          log(`CDP target disconnected (${target.id}, code=${code}); will reattach on next scan`);
        }
        done();
      });

      ws.addEventListener('error', () => {
        if (!stopped && attached.has(target.id)) {
          log(`CDP socket error on target ${target.id}`);
        }
        done();
      });
    });
  };

  const scan = async (): Promise<void> => {
    if (stopped || scanning) return;
    scanning = true;
    let portReachable = false;
    let targetCount = 0;
    try {
      const port = discoverCdpPort(options.getPaths(), options.getConfig());
      if (port === null) return;

      const targets = await listEligibleTargets(port).catch(() => null);
      if (!targets) return;

      portReachable = true;
      targetCount = targets.length;

      const liveIds = new Set(targets.map((t) => t.id));
      for (const [id, entry] of attached) {
        if (!liveIds.has(id)) {
          attached.delete(id);
          try {
            entry.ws.close();
          } catch {}
        }
      }

      for (const target of targets) {
        const existing = attached.get(target.id);
        if (!existing) {
          await attachTarget(target);
        } else {
          await existing.healRpcIfNeeded();
        }
      }
    } finally {
      scanning = false;
      if (!stopped) {
        options.onScanComplete?.({ portReachable, targetCount });
      }
    }
  };

  return {
    start() {
      if (stopped || pollTimer) return;
      void scan();
      pollTimer = setInterval(() => {
        void scan();
      }, 3000);
    },
    async reloadAll() {
      for (const entry of attached.values()) {
        await entry.inject().catch((err) => {
          log(`Reload failed on ${entry.id}: ${err instanceof Error ? err.message : String(err)}`);
        });
      }
    },
    async refreshNewDocumentScripts() {
      await Promise.all(
        Array.from(attached.values()).map((entry) =>
          entry.ws.readyState === WebSocket.OPEN
            ? entry.updateNewDocumentScript().catch(() => {})
            : Promise.resolve()
        )
      );
    },
    async broadcastUpdateStatus(status) {
      const expr = `try { globalThis.${RPC_UPDATE_EVENT_CALLBACK}?.(${JSON.stringify(status)}); } catch {}`;
      await Promise.all(
        Array.from(attached.values()).map((entry) =>
          entry.ws.readyState === WebSocket.OPEN
            ? entry.send('Runtime.evaluate', { expression: expr, awaitPromise: false }).catch(() => {})
            : Promise.resolve()
        )
      );
    },
    async broadcastWallpaperState(snapshot) {
      const expr = `try { globalThis.${RPC_WALLPAPER_EVENT_CALLBACK}?.(${JSON.stringify(snapshot)}); } catch {}`;
      await Promise.all(
        Array.from(attached.values()).map((entry) =>
          entry.ws.readyState === WebSocket.OPEN
            ? entry.send('Runtime.evaluate', { expression: expr, awaitPromise: false }).catch(() => {})
            : Promise.resolve()
        )
      );
    },
    async broadcastPerfRelief(perfOptions) {
      const expr = `try { globalThis.${RPC_PERF_EVENT_CALLBACK}?.(${JSON.stringify(perfOptions)}); } catch {}`;
      await Promise.all(
        Array.from(attached.values()).map((entry) =>
          entry.ws.readyState === WebSocket.OPEN
            ? entry.send('Runtime.evaluate', { expression: expr, awaitPromise: false }).catch(() => {})
            : Promise.resolve()
        )
      );
    },
    async broadcastLiveConfig(snapshot) {
      const expr = `try { globalThis.${RPC_LIVE_CONFIG_EVENT_CALLBACK}?.(${JSON.stringify(snapshot)}); } catch {}`;
      await Promise.all(
        Array.from(attached.values()).map((entry) =>
          entry.ws.readyState === WebSocket.OPEN
            ? entry.send('Runtime.evaluate', { expression: expr, awaitPromise: false }).catch(() => {})
            : Promise.resolve()
        )
      );
    },
    async samplePerfTarget(targetId?: string): Promise<CdpTargetPerfSample | null> {
      const pickTarget = (): AttachedTarget | null => {
        if (targetId) {
          const direct = attached.get(targetId);
          if (direct && direct.ws.readyState === WebSocket.OPEN) return direct;
        }
        for (const entry of attached.values()) {
          if (entry.ws.readyState === WebSocket.OPEN) return entry;
        }
        return null;
      };

      const entry = pickTarget();
      if (!entry) return null;

      if (!entry.perfEnabled) {
        const enabledOk = await entry
          .send('Performance.enable', { timeDomain: 'threadTicks' }, 3000)
          .then(() => true)
          .catch(() => false);
        if (enabledOk) entry.perfEnabled = true;
      }

      const [domRes, heapRes, metricsRes] = await Promise.all([
        entry.send('Memory.getDOMCounters', {}, 3000).catch(() => null),
        entry.send('Runtime.getHeapUsage', {}, 3000).catch(() => null),
        entry.perfEnabled ? entry.send('Performance.getMetrics', {}, 3000).catch(() => null) : Promise.resolve(null),
      ]);

      const domRaw = (domRes as { result?: Record<string, unknown> } | null)?.result;
      const domCounters =
        domRaw && typeof domRaw.nodes === 'number'
          ? {
              documents: typeof domRaw.documents === 'number' ? domRaw.documents : 0,
              nodes: domRaw.nodes,
              jsEventListeners:
                typeof domRaw.jsEventListeners === 'number' ? domRaw.jsEventListeners : 0,
            }
          : null;

      const heapRaw = (heapRes as { result?: Record<string, unknown> } | null)?.result;
      const heapUsage =
        heapRaw && typeof heapRaw.usedSize === 'number'
          ? {
              usedBytes: heapRaw.usedSize,
              totalBytes: typeof heapRaw.totalSize === 'number' ? heapRaw.totalSize : heapRaw.usedSize,
              embedderBytes:
                typeof heapRaw.embedderHeapUsedSize === 'number' ? heapRaw.embedderHeapUsedSize : 0,
              backingBytes:
                typeof heapRaw.backingStorageSize === 'number' ? heapRaw.backingStorageSize : 0,
            }
          : null;

      const metricItems = (
        metricsRes as { result?: { metrics?: Array<{ name?: unknown; value?: unknown }> } } | null
      )?.result?.metrics;
      let metrics: Record<string, number> | null = null;
      if (Array.isArray(metricItems)) {
        metrics = {};
        for (const item of metricItems) {
          if (typeof item?.name === 'string' && typeof item.value === 'number' && Number.isFinite(item.value)) {
            metrics[item.name] = item.value;
          }
        }
      }

      return {
        targetId: entry.id,
        domCounters,
        heapUsage,
        metrics,
      };
    },
    async disablePerfTarget(targetId?: string): Promise<void> {
      const targetsToDisable: AttachedTarget[] = [];
      if (targetId) {
        const direct = attached.get(targetId);
        if (direct && direct.perfEnabled && direct.ws.readyState === WebSocket.OPEN) {
          targetsToDisable.push(direct);
        }
      } else {
        for (const entry of attached.values()) {
          if (entry.perfEnabled && entry.ws.readyState === WebSocket.OPEN) {
            targetsToDisable.push(entry);
          }
        }
      }
      await Promise.all(
        targetsToDisable.map((entry) => {
          entry.perfEnabled = false;
          return entry.send('Performance.disable', {}, 2500).catch(() => {});
        })
      );
    },
    async runPerfGcTarget(targetId?: string): Promise<PerfGcResult> {
      const pickTarget = (): AttachedTarget | null => {
        if (targetId) {
          const direct = attached.get(targetId);
          if (direct && direct.ws.readyState === WebSocket.OPEN) return direct;
        }
        for (const entry of attached.values()) {
          if (entry.ws.readyState === WebSocket.OPEN) return entry;
        }
        return null;
      };

      const entry = pickTarget();
      if (!entry) {
        return {
          ok: false,
          beforeUsedBytes: null,
          afterUsedBytes: null,
          freedBytes: null,
          error: 'No active renderer target',
        };
      }

      const readUsed = async (): Promise<number | null> => {
        const res = (await entry.send('Runtime.getHeapUsage', {}, 3000).catch(() => null)) as {
          result?: { usedSize?: unknown };
        } | null;
        return typeof res?.result?.usedSize === 'number' ? res.result.usedSize : null;
      };

      const beforeUsedBytes = await readUsed();
      try {
        await entry.send('HeapProfiler.collectGarbage', {}, 6000);
      } catch (err) {
        return {
          ok: false,
          beforeUsedBytes,
          afterUsedBytes: null,
          freedBytes: null,
          error: err instanceof Error ? err.message : String(err),
        };
      }
      const afterUsedBytes = await readUsed();
      const freedBytes =
        beforeUsedBytes !== null && afterUsedBytes !== null
          ? Math.max(0, beforeUsedBytes - afterUsedBytes)
          : null;

      return {
        ok: true,
        beforeUsedBytes,
        afterUsedBytes,
        freedBytes,
      };
    },
    async stop() {
      stopped = true;
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      const entries = Array.from(attached.values());
      attached.clear();
      await Promise.all(entries.map((entry) => entry.cleanupAndClose()));
    },
    attachedCount() {
      return attached.size;
    },
  };
}

function evalOnceOnTarget(wsUrl: string, expression: string): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (!settled) {
        settled = true;
        resolve(ok);
      }
    };

    const ws = new WebSocket(wsUrl);
    const timeout = setTimeout(() => {
      try {
        ws.close();
      } catch {}
      finish(false);
    }, 5000);

    ws.addEventListener('open', () => {
      ws.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression, awaitPromise: false },
        })
      );
    });

    ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as { id?: number; error?: unknown };
        if (msg.id === 1) {
          clearTimeout(timeout);
          try {
            ws.close();
          } catch {}
          finish(!msg.error);
        }
      } catch {
        // Ignore non-JSON frames.
      }
    });

    ws.addEventListener('error', () => {
      clearTimeout(timeout);
      finish(false);
    });

    ws.addEventListener('close', () => {
      clearTimeout(timeout);
      finish(false);
    });
  });
}

/**
 * Runs a single CDP pass to either inject the latest payload or invoke in-page cleanup without staying attached.
 */
export async function runCdpOneShot(options: {
  paths: ResolvedPaths;
  config: ThemeConfig;
  mode: 'inject' | 'cleanup';
  payload?: { boot: BootPayload; runtimeJs: string };
}): Promise<CdpOneShotResult> {
  const port = discoverCdpPort(options.paths, options.config);
  if (port === null) {
    return { port: null, reachable: false, targetCount: 0, affectedCount: 0 };
  }

  const targets = await listEligibleTargets(port).catch(() => null);
  if (!targets) {
    return { port, reachable: false, targetCount: 0, affectedCount: 0 };
  }

  let affectedCount = 0;
  for (const target of targets) {
    if (!target.webSocketDebuggerUrl) continue;
    const expression =
      options.mode === 'cleanup'
        ? 'try { globalThis.__AGT_CLEANUP__?.(); } catch {}'
        : options.payload
          ? buildEffectiveScript(options.payload, target.url)
          : '';
    if (!expression) continue;
    const ok = await evalOnceOnTarget(target.webSocketDebuggerUrl, expression);
    if (ok) affectedCount += 1;
  }

  return { port, reachable: true, targetCount: targets.length, affectedCount };
}
