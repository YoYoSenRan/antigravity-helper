import fs from 'node:fs';
import type { BootPayload } from '../runtime/index.ts';
import type { ThemeConfig } from '../shared/config.ts';
import {
  parseRpcRequest,
  RPC_MAX_CHUNK_COUNT,
  RPC_MAX_REASSEMBLED_CHARS,
  RPC_RECV_CALLBACK,
  RPC_SEND_BINDING,
  RPC_UPDATE_EVENT_CALLBACK,
  RPC_WALLPAPER_EVENT_CALLBACK,
  type RpcChunkEnvelope,
  type RpcHandlerMap,
  type RpcRequestEnvelope,
  type RpcResponseEnvelope,
  type UpdateStatusSnapshot,
} from '../shared/rpc.ts';
import type { WallpaperStateSnapshot } from '../shared/wallpaper.ts';
import { parsePortFileContent, type ResolvedPaths } from './paths.ts';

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

  const prune = (nowMs: number) => {
    for (const [id, bucket] of buckets) {
      if (nowMs - bucket.updatedAt > CHUNK_STALE_MS) {
        buckets.delete(id);
      }
    }
  };

  return {
    push(rawPayload: string, nowMs = Date.now()) {
      if (!rawPayload.startsWith(CHUNK_PREFIX)) {
        return { status: 'complete', payload: rawPayload };
      }
      prune(nowMs);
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
        if (id !== null) buckets.delete(id);
        return { status: 'invalid', id, error: 'Invalid RPC chunk metadata' };
      }

      let bucket = buckets.get(parsed.id);
      if (!bucket) {
        bucket = {
          total: parsed.total,
          parts: new Array<string | undefined>(parsed.total),
          received: 0,
          chars: 0,
          updatedAt: nowMs,
        };
        buckets.set(parsed.id, bucket);
      } else if (bucket.total !== parsed.total) {
        buckets.delete(parsed.id);
        return { status: 'invalid', id: parsed.id, error: 'Mismatched RPC chunk total' };
      }

      const prevPart = bucket.parts[parsed.seq];
      const nextChars = bucket.chars - (prevPart?.length ?? 0) + parsed.data.length;
      if (nextChars > RPC_MAX_REASSEMBLED_CHARS) {
        buckets.delete(parsed.id);
        return { status: 'invalid', id: parsed.id, error: 'RPC payload exceeds size limit' };
      }

      if (prevPart === undefined) {
        bucket.received += 1;
      }
      bucket.parts[parsed.seq] = parsed.data;
      bucket.chars = nextChars;
      bucket.updatedAt = nowMs;

      if (bucket.received === bucket.total) {
        buckets.delete(parsed.id);
        return { status: 'complete', payload: bucket.parts.join('') };
      }
      return { status: 'pending' };
    },
    clear() {
      buckets.clear();
    },
  };
}

/**
 * Validates and dispatches a raw JSON RPC string from Runtime.bindingCalled to a typed handler map.
 */
export async function dispatchRpcPayload(
  rawPayload: string,
  handlers: RpcHandlerMap
): Promise<RpcResponseEnvelope | null> {
  const req: RpcRequestEnvelope | null = parseRpcRequest(rawPayload);
  if (!req) {
    const rawId = extractRawRequestId(rawPayload);
    return rawId !== null
      ? { id: rawId, ok: false, error: 'Invalid or unsupported RPC request' }
      : null;
  }

  try {
    const handler = handlers[req.method] as (params: unknown) => Promise<unknown> | unknown;
    const data = await handler(req.params);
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
  ws: WebSocket;
  evalScriptId: string | null;
  healing: boolean;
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

export function discoverCdpPort(paths: ResolvedPaths, config: ThemeConfig): number | null {
  try {
    if (fs.existsSync(paths.portFile)) {
      const parsed = parsePortFileContent(fs.readFileSync(paths.portFile, 'utf8'));
      if (parsed !== null) return parsed;
    }
  } catch {
    // Ignore unreadable DevToolsActivePort and fall back to argv/config.
  }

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

function buildEffectiveScript(payload: { boot: BootPayload; runtimeJs: string }): string {
  const bootJson = JSON.stringify(payload.boot);
  return `globalThis.__AGT_BOOT__ = ${bootJson};\n${payload.runtimeJs}`;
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
      const done = () => {
        if (!settled) {
          settled = true;
          resolveAttach();
        }
      };

      const ws = new WebSocket(wsUrl);
      const pending = new Map<
        number,
        { resolve: (res: unknown) => void; reject: (err: Error) => void }
      >();

      const entry: AttachedTarget = {
        id: target.id,
        ws,
        evalScriptId: null,
        healing: false,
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
            ws.send(JSON.stringify({ id, method, params }));
          });
        },
        async updateNewDocumentScript() {
          const source = buildEffectiveScript(options.getPayload());
          if (entry.evalScriptId) {
            await entry
              .send('Page.removeScriptToEvaluateOnNewDocument', { identifier: entry.evalScriptId })
              .catch(() => {});
            entry.evalScriptId = null;
          }
          const addRes = (await entry
            .send('Page.addScriptToEvaluateOnNewDocument', { source })
            .catch(() => null)) as { result?: { identifier?: string } } | null;
          if (addRes?.result?.identifier) {
            entry.evalScriptId = addRes.result.identifier;
          }
          return source;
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
          if (!options.rpcHandlers || entry.healing || ws.readyState !== WebSocket.OPEN) return;
          const probe = await probeTargetRpcState(entry.send);
          if (!probe || (probe.hasSend && probe.rpcAvailable !== false)) return;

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
        const envelope = await dispatchRpcPayload(assembled.payload, options.rpcHandlers);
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
          .then(() => entry.inject())
          .then(() => {
            options.onAttached?.();
            log(`Injected into target ${target.id} (${target.title || target.url || 'page'})`);
          })
          .catch((err) => {
            log(`Injection failed on ${target.id}: ${err instanceof Error ? err.message : String(err)}`);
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

  const expression =
    options.mode === 'cleanup'
      ? 'try { globalThis.__AGT_CLEANUP__?.(); } catch {}'
      : options.payload
        ? buildEffectiveScript(options.payload)
        : '';
  if (!expression) {
    return { port, reachable: true, targetCount: targets.length, affectedCount: 0 };
  }

  let affectedCount = 0;
  for (const target of targets) {
    if (!target.webSocketDebuggerUrl) continue;
    const ok = await evalOnceOnTarget(target.webSocketDebuggerUrl, expression);
    if (ok) affectedCount += 1;
  }

  return { port, reachable: true, targetCount: targets.length, affectedCount };
}
