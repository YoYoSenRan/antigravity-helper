import type { PerfClosableWebviewsSummary } from '../../shared/features/perf.ts';

export interface PurgeableCdpTarget {
  id: string;
  type: string;
  title?: string;
  url?: string;
  webSocketDebuggerUrl?: string;
}

const LOCAL_HOST_URL_RE =
  /^(?:https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)|(?:vscode-file|file):\/\/)/i;
const ANTIGRAVITY_TITLE_RE = /(?:^|\s[-–—]\s)Antigravity$/i;

function isProtectedHostTarget(t: PurgeableCdpTarget): boolean {
  if (!t) return true;
  const url = String(t.url || '').trim();
  const title = String(t.title || '').trim();
  if (!url || url === 'about:blank') return true;
  if (/^(?:devtools|data|chrome|chrome-extension|edge|vscode-file|file|plugin):/i.test(url)) {
    return true;
  }
  if (/sidecar|plugin:\/\//i.test(url)) return true;
  if (title.includes('Launchpad')) return true;
  if (t.type === 'page' && LOCAL_HOST_URL_RE.test(url) && ANTIGRAVITY_TITLE_RE.test(title)) {
    return true;
  }
  return false;
}

export function isLocalPreviewTarget(target: PurgeableCdpTarget | null | undefined): boolean {
  try {
    const u = new URL(String(target?.url || ''));
    return u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]';
  } catch {
    return false;
  }
}

/**
 * Identifies embedded browser / preview webviews that can be safely reclaimed without touching
 * Antigravity host windows, DevTools, or plugin pages.
 */
export function isClosableWebviewTarget(target: PurgeableCdpTarget | null | undefined): boolean {
  if (!target?.id) return false;
  if (target.type !== 'page' && target.type !== 'webview' && target.type !== 'other') {
    return false;
  }
  const url = String(target.url || '').trim();
  if (!/^https?:\/\//i.test(url)) return false;
  return !isProtectedHostTarget(target);
}

export function normalizeWebviewDedupKey(rawUrl = ''): string {
  try {
    const u = new URL(String(rawUrl || ''));
    const cleanPath = u.pathname.replace(/\/+$/, '') || '/';
    // Preserve query & hash routes so distinct SPA views (e.g. #/customerSet vs #/dashboard) never collide.
    return `${u.origin}${cleanPath}${u.search}${u.hash}`;
  } catch {
    return String(rawUrl || '').trim();
  }
}

export function humanizeWebviewTarget(target: { title?: string; url?: string } = {}): string {
  const title = String(target.title || '').trim();
  if (title && title !== 'about:blank') return title.slice(0, 64);
  try {
    const u = new URL(String(target.url || ''));
    return `${u.host}${u.pathname}`.slice(0, 64);
  } catch {
    return String(target.url || 'webview').slice(0, 64);
  }
}

export function summarizeClosableWebviews(
  targets: readonly PurgeableCdpTarget[]
): PerfClosableWebviewsSummary {
  const closable = targets.filter(isClosableWebviewTarget);
  const seen = new Map<string, number>();
  let duplicateCount = 0;
  let localCount = 0;
  let externalCount = 0;
  const titles: string[] = [];

  for (const t of closable) {
    if (isLocalPreviewTarget(t)) localCount += 1;
    else externalCount += 1;
    const key = normalizeWebviewDedupKey(t.url);
    const prev = seen.get(key) ?? 0;
    if (prev >= 1) duplicateCount += 1;
    seen.set(key, prev + 1);
    const label = humanizeWebviewTarget(t);
    if (label && titles.length < 8) titles.push(label);
  }

  return {
    count: closable.length,
    duplicateCount,
    externalCount,
    localCount,
    titles,
  };
}

export async function listAllCdpTargets(port: number): Promise<PurgeableCdpTarget[]> {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`, {
    signal: AbortSignal.timeout(2_000),
  });
  if (!res.ok) return [];
  const items = (await res.json()) as unknown;
  return Array.isArray(items) ? (items as PurgeableCdpTarget[]) : [];
}

type ShortCdpSend = (
  method: string,
  params?: Record<string, unknown>,
  timeoutMs?: number
) => Promise<unknown>;

async function withShortCdpSession<T>(
  wsUrl: string,
  fn: (send: ShortCdpSend) => Promise<T>,
  timeoutMs = 2_000
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 1;
    let settled = false;
    const pending = new Map<number, { res: (v: unknown) => void; rej: (e: Error) => void }>();

    const cleanup = () => {
      for (const p of pending.values()) {
        p.rej(new Error('CDP session closed'));
      }
      pending.clear();
      try {
        ws.close();
      } catch {}
    };

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(new Error('CDP session timeout'));
      }
    }, timeoutMs);
    timer.unref?.();

    const send: ShortCdpSend = (method, params = {}, reqTimeoutMs = 1_500) =>
      new Promise((res, rej) => {
        if (ws.readyState !== WebSocket.OPEN) {
          rej(new Error('CDP socket not open'));
          return;
        }
        const id = nextId++;
        const t = setTimeout(() => {
          pending.delete(id);
          rej(new Error(`CDP ${method} timeout`));
        }, reqTimeoutMs);
        t.unref?.();
        pending.set(id, {
          res: (val) => {
            clearTimeout(t);
            res(val);
          },
          rej: (err) => {
            clearTimeout(t);
            rej(err);
          },
        });
        try {
          ws.send(JSON.stringify({ id, method, params }));
        } catch (err) {
          clearTimeout(t);
          pending.delete(id);
          rej(err instanceof Error ? err : new Error(String(err)));
        }
      });

    ws.addEventListener('message', (event) => {
      try {
        const msg = JSON.parse(String(event.data)) as { id?: number; error?: { message?: string } };
        if (typeof msg.id === 'number') {
          const item = pending.get(msg.id);
          if (item) {
            pending.delete(msg.id);
            if (msg.error) item.rej(new Error(msg.error.message || 'CDP error'));
            else item.res(msg);
          }
        }
      } catch {
        // Ignore malformed CDP message.
      }
    });

    ws.addEventListener('open', () => {
      void fn(send)
        .then((result) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            cleanup();
            resolve(result);
          }
        })
        .catch((err) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            cleanup();
            reject(err instanceof Error ? err : new Error(String(err)));
          }
        });
    });

    ws.addEventListener('error', () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        cleanup();
        reject(new Error('CDP WebSocket error'));
      }
    });

    ws.addEventListener('close', () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        cleanup();
        reject(new Error('CDP WebSocket closed'));
      }
    });
  });
}

async function closeCdpTarget(port: number, target: PurgeableCdpTarget): Promise<boolean> {
  if (!isClosableWebviewTarget(target)) return false;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/close/${encodeURIComponent(target.id)}`, {
      signal: AbortSignal.timeout(2_000),
    });
    if (res.ok) return true;
  } catch {
    // Fall back to Target.closeTarget below.
  }
  if (!target.webSocketDebuggerUrl) return false;
  try {
    await withShortCdpSession(
      target.webSocketDebuggerUrl,
      async (send) => {
        await send('Target.closeTarget', { targetId: target.id });
      },
      1_500
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Releases WebGL/Canvas GPU buffers and DOM media on a background webview before closing it.
 * If the host keeps the webview container alive, forces navigation to `about:blank` + GC sweep.
 */
export async function purgeSingleWebviewTarget(
  port: number,
  target: PurgeableCdpTarget,
  opts?: { skipIfVisibleAndFocused?: boolean }
): Promise<boolean> {
  if (!port || !isClosableWebviewTarget(target)) return false;

  if (target.webSocketDebuggerUrl) {
    let abortActive = false;
    await withShortCdpSession(
      target.webSocketDebuggerUrl,
      async (send) => {
        if (opts?.skipIfVisibleAndFocused) {
          const visRes = (await send(
            'Runtime.evaluate',
            {
              expression: `Boolean(document.visibilityState === 'visible' && typeof document.hasFocus === 'function' && document.hasFocus())`,
              returnByValue: true,
            },
            800
          ).catch(() => null)) as { result?: { result?: { value?: unknown } } } | null;
          if (visRes?.result?.result?.value === true) {
            abortActive = true;
            return;
          }
        }
        await send('Runtime.evaluate', {
          expression: `(() => {
            try {
              document.querySelectorAll('canvas').forEach((c) => {
                try {
                  const gl = c.getContext('webgl2') || c.getContext('webgl');
                  gl?.getExtension('WEBGL_lose_context')?.loseContext();
                } catch {}
                c.width = 0;
                c.height = 0;
              });
              document.querySelectorAll('img,video,iframe').forEach((n) => {
                try {
                  n.removeAttribute('src');
                  n.removeAttribute('srcset');
                } catch {}
              });
              if (document.body) document.body.innerHTML = '';
            } catch {}
          })()`,
          returnByValue: true,
        }).catch(() => {});
        await send('Memory.setPressureNotificationsSuppressed', { suppressed: false }).catch(
          () => {}
        );
        await send('Memory.simulatePressureNotification', { level: 'critical' }).catch(() => {});
        await send('Memory.forciblyPurgeMemory').catch(() => {});
      },
      1_500
    ).catch(() => {});
    if (abortActive) return false;
  }

  const closed = await closeCdpTarget(port, target);
  await new Promise((r) => setTimeout(r, 120));

  const afterTargets = await listAllCdpTargets(port).catch(() => null);
  if (afterTargets === null) {
    return closed;
  }
  const stillAlive = afterTargets.find((t) => t.id === target.id && isClosableWebviewTarget(t));
  if (stillAlive?.webSocketDebuggerUrl) {
    let navigated = false;
    await withShortCdpSession(
      stillAlive.webSocketDebuggerUrl,
      async (send) => {
        await send('Page.navigate', { url: 'about:blank' });
        navigated = true;
        await send('HeapProfiler.enable').catch(() => {});
        await send('HeapProfiler.collectGarbage').catch(() => {});
        await send('Memory.forciblyPurgeMemory').catch(() => {});
        await send('HeapProfiler.disable').catch(() => {});
      },
      1_500
    ).catch(() => {});
    return navigated;
  }

  return closed || !stillAlive;
}

export interface PurgeWebviewsResult {
  purgedCount: number;
  dedupedCount: number;
  purgedTitles: string[];
}

/**
 * Plans which webviews to purge:
 * - Always deduplicates duplicate exact-URL webviews (keeping index 0, which Chromium /json/list orders newest/most-recent first).
 * - Never selects any target listed in `protectedTargetIds` (attached Antigravity host windows).
 * - In `manual` mode, also purges external webviews (and local previews if requested).
 * - In `idle` mode, only deduplicates repeated copies so single active tabs stay untouched.
 */
export function selectWebviewsToPurge(
  targets: readonly PurgeableCdpTarget[],
  options: {
    mode: 'manual' | 'idle';
    includeLocalPreviews?: boolean;
    protectedTargetIds?: ReadonlySet<string>;
  }
): { toPurge: PurgeableCdpTarget[]; dedupeIds: Set<string> } {
  const protectedIds = options.protectedTargetIds;
  const closable = targets.filter(
    (t) => isClosableWebviewTarget(t) && !(protectedIds && protectedIds.has(t.id))
  );
  const groups = new Map<string, PurgeableCdpTarget[]>();
  for (const t of closable) {
    const key = normalizeWebviewDedupKey(t.url);
    const list = groups.get(key) ?? [];
    list.push(t);
    groups.set(key, list);
  }

  const dedupeIds = new Set<string>();
  const pickedIds = new Set<string>();
  const toPurge: PurgeableCdpTarget[] = [];

  for (const list of groups.values()) {
    if (list.length < 2) continue;
    // Chromium /json/list places the most recently active/created target first; keep index 0 and purge older copies.
    for (const stale of list.slice(1)) {
      dedupeIds.add(stale.id);
      if (!pickedIds.has(stale.id)) {
        pickedIds.add(stale.id);
        toPurge.push(stale);
      }
    }
  }

  if (options.mode === 'manual') {
    for (const t of closable) {
      if (pickedIds.has(t.id)) continue;
      if (!options.includeLocalPreviews && isLocalPreviewTarget(t)) continue;
      pickedIds.add(t.id);
      toPurge.push(t);
    }
  }

  return { toPurge, dedupeIds };
}

export async function purgeClosableWebviewsOnCdp(
  port: number,
  options: {
    mode: 'manual' | 'idle';
    includeLocalPreviews?: boolean;
    protectedTargetIds?: ReadonlySet<string>;
    budgetMs?: number;
  }
): Promise<PurgeWebviewsResult> {
  const targets = await listAllCdpTargets(port).catch(() => [] as PurgeableCdpTarget[]);
  if (targets.length === 0) {
    return { purgedCount: 0, dedupedCount: 0, purgedTitles: [] };
  }

  const { toPurge, dedupeIds } = selectWebviewsToPurge(targets, options);
  const purgedTitles: string[] = [];
  let dedupedCount = 0;

  // Bounded concurrency + overall wall-clock budget prevents blowing past RPC reload/GC timeouts.
  const deadlineMs = Date.now() + Math.max(1_500, options.budgetMs ?? 5_500);
  const concurrency = Math.min(3, Math.max(1, toPurge.length));
  let cursor = 0;
  const workers = Array.from({ length: concurrency }, async () => {
    while (cursor < toPurge.length && Date.now() < deadlineMs) {
      const target = toPurge[cursor];
      cursor += 1;
      if (!target) continue;
      const ok = await purgeSingleWebviewTarget(port, target, {
        skipIfVisibleAndFocused: options.mode === 'idle',
      });
      if (ok) {
        purgedTitles.push(humanizeWebviewTarget(target));
        if (dedupeIds.has(target.id)) dedupedCount += 1;
      }
    }
  });
  await Promise.all(workers);

  return {
    purgedCount: purgedTitles.length,
    dedupedCount,
    purgedTitles,
  };
}

export interface TargetMemorySweepResult {
  ok: boolean;
  beforeUsedBytes: number | null;
  afterUsedBytes: number | null;
  beforeNodes: number | null;
  afterNodes: number | null;
}

/**
 * Runs a non-destructive Chromium critical memory-pressure sweep + double V8/Oilpan GC on a live
 * renderer target without reloading the window or interrupting active sessions.
 */
export async function sweepLiveTargetMemory(send: ShortCdpSend): Promise<TargetMemorySweepResult> {
  const readStats = async (): Promise<{ usedBytes: number | null; nodes: number | null }> => {
    const [heapRes, domRes] = await Promise.all([
      send('Runtime.getHeapUsage', {}, 2_500).catch(() => null),
      send('Memory.getDOMCounters', {}, 2_500).catch(() => null),
    ]);
    const usedRaw = (heapRes as { result?: { usedSize?: unknown } } | null)?.result?.usedSize;
    const nodesRaw = (domRes as { result?: { nodes?: unknown } } | null)?.result?.nodes;
    return {
      usedBytes: typeof usedRaw === 'number' && Number.isFinite(usedRaw) ? usedRaw : null,
      nodes: typeof nodesRaw === 'number' && Number.isFinite(nodesRaw) ? nodesRaw : null,
    };
  };

  const before = await readStats();
  try {
    await send('Memory.setPressureNotificationsSuppressed', { suppressed: false }, 2_000).catch(
      () => {}
    );
    await send('Memory.simulatePressureNotification', { level: 'critical' }, 2_000).catch(() => {});
    await send('HeapProfiler.collectGarbage', {}, 6_000);
    await send('Memory.forciblyPurgeMemory', {}, 2_500).catch(() => {});
    await new Promise((r) => setTimeout(r, 200));
    await send('HeapProfiler.collectGarbage', {}, 6_000).catch(() => {});
  } catch {
    return {
      ok: false,
      beforeUsedBytes: before.usedBytes,
      afterUsedBytes: null,
      beforeNodes: before.nodes,
      afterNodes: null,
    };
  }

  const after = await readStats();
  return {
    ok: true,
    beforeUsedBytes: before.usedBytes,
    afterUsedBytes: after.usedBytes,
    beforeNodes: before.nodes,
    afterNodes: after.nodes,
  };
}
