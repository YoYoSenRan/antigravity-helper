import fs from 'node:fs';
import type { BootPayload } from '../runtime/index.ts';
import type { ThemeConfig } from '../shared/config.ts';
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
}

export interface CdpBridge {
  start: () => void;
  reloadAll: () => Promise<void>;
  stop: () => Promise<void>;
  attachedCount: () => number;
}

interface AttachedTarget {
  id: string;
  ws: WebSocket;
  evalScriptId: string | null;
  pending: Map<number, { resolve: (res: unknown) => void; reject: (err: Error) => void }>;
  nextId: number;
  send: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  inject: () => Promise<void>;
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

export async function listEligibleTargets(port: number): Promise<CdpTarget[]> {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
    signal: AbortSignal.timeout(2500),
  });
  if (!res.ok) {
    throw new Error(`CDP /json/list returned HTTP ${res.status}`);
  }
  const items = (await res.json()) as unknown;
  if (!Array.isArray(items)) return [];
  return (items as CdpTarget[]).filter((t) => {
    if (!t || t.type !== 'page' || !t.webSocketDebuggerUrl) return false;
    const url = String(t.url || '');
    const title = String(t.title || '');
    if (url.startsWith('devtools://') || url === 'about:blank') return false;
    if (title.includes('Launchpad')) return false;
    return true;
  });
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
        pending,
        nextId: 1,
        send(method, params = {}) {
          if (ws.readyState !== WebSocket.OPEN) {
            return Promise.reject(new Error(`WebSocket is not open for ${method}`));
          }
          const id = entry.nextId++;
          return new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
              if (pending.delete(id)) {
                reject(new Error(`CDP timeout: ${method}`));
              }
            }, 8000);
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
        async inject() {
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
          await entry.send('Runtime.evaluate', {
            expression: source,
            awaitPromise: false,
          });
        },
        async cleanupAndClose() {
          if (entry.evalScriptId) {
            await entry
              .send('Page.removeScriptToEvaluateOnNewDocument', { identifier: entry.evalScriptId })
              .catch(() => {});
            entry.evalScriptId = null;
          }
          await entry
            .send('Runtime.evaluate', {
              expression: 'try { globalThis.__AGT_CLEANUP__?.(); } catch {}',
            })
            .catch(() => {});
          try {
            ws.close();
          } catch {
            // Ignore close errors.
          }
        },
      };

      ws.addEventListener('message', (event) => {
        try {
          const msg = JSON.parse(String(event.data)) as {
            id?: number;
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
        void entry
          .send('Page.enable')
          .catch(() => {})
          .then(() => entry.inject())
          .then(() => {
            log(`Injected into target ${target.id} (${target.title || target.url || 'page'})`);
          })
          .catch((err) => {
            log(`Injection failed on ${target.id}: ${err instanceof Error ? err.message : String(err)}`);
          })
          .finally(done);
      });

      ws.addEventListener('close', () => {
        attached.delete(target.id);
        for (const [, waiter] of pending) {
          waiter.reject(new Error('CDP socket closed'));
        }
        pending.clear();
        done();
      });

      ws.addEventListener('error', () => {
        done();
      });
    });
  };

  const scan = async (): Promise<void> => {
    if (stopped || scanning) return;
    scanning = true;
    try {
      const port = discoverCdpPort(options.getPaths(), options.getConfig());
      if (port === null) return;

      const targets = await listEligibleTargets(port).catch(() => null);
      if (!targets) return;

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
        if (!attached.has(target.id)) {
          await attachTarget(target);
        }
      }
    } finally {
      scanning = false;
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
