import type { PerfReliefOptions } from '../../shared/core/config.ts';
import {
  PERF_AUTO_GC_COOLDOWN_MS,
  PERF_AUTO_GC_HEAP_THRESHOLD_BYTES,
  PERF_AUTO_GC_IDLE_MS,
  shouldTriggerIdleAutoGc,
} from '../../shared/features/perf.ts';
import { extractRunningFromStoreState } from '../../shared/features/sidebar.ts';
import { findHostReduxStore, findToolbarMount, isComposerRunning, SELECTORS } from './adapter.ts';
import { callDaemon, isDaemonRpcAvailable, subscribePerfReliefOptions } from './rpc.ts';

export const PERF_RELIEF_ATTR = 'data-agt-perf-relief';
const LEGACY_PERF_OFFSCREEN_ATTR = 'data-agt-perf-offscreen';

const AUTO_GC_STORAGE_KEY = 'agt:perf-last-auto-gc:v1';
const AUTO_GC_CHECK_INTERVAL_MS = 60_000;

interface BrowserPerfMemory {
  usedJSHeapSize?: number;
  totalJSHeapSize?: number;
}

function readCrossTabAutoGcTs(): number {
  try {
    const raw = Storage.prototype.getItem.call(localStorage, AUTO_GC_STORAGE_KEY);
    const val = Number(raw);
    return Number.isFinite(val) && val > 0 ? val : 0;
  } catch {
    return 0;
  }
}

function writeCrossTabAutoGcTs(ts: number): void {
  try {
    Storage.prototype.setItem.call(localStorage, AUTO_GC_STORAGE_KEY, String(ts));
  } catch {
    // Ignore restricted storage errors.
  }
}

export function readLocalJsHeap(): { usedBytes: number; totalBytes: number } | null {
  try {
    const mem = (performance as unknown as { memory?: BrowserPerfMemory }).memory;
    if (!mem || typeof mem.usedJSHeapSize !== 'number') return null;
    return {
      usedBytes: mem.usedJSHeapSize,
      totalBytes:
        typeof mem.totalJSHeapSize === 'number' ? mem.totalJSHeapSize : mem.usedJSHeapSize,
    };
  } catch {
    return null;
  }
}

export function countActiveHostSessions(): number {
  let active = 0;
  try {
    const store = findHostReduxStore();
    if (store) {
      const running = extractRunningFromStoreState(store.getState());
      active = Math.max(active, running.size);
    }
  } catch {
    // Ignore transient store lookup errors.
  }
  try {
    const spinners = document.querySelectorAll(SELECTORS.sidebarSpinner).length;
    active = Math.max(active, spinners);
    const mount = findToolbarMount();
    if (mount?.composerBox && isComposerRunning(mount.composerBox)) {
      active = Math.max(active, 1);
    }
  } catch {
    // Ignore transient DOM errors.
  }
  return active;
}

export function applyPerfRootAttrs(options: PerfReliefOptions): void {
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  if (!root) return;
  root.removeAttribute(LEGACY_PERF_OFFSCREEN_ATTR);
  if (options.reduceVisualEffects) {
    root.setAttribute(PERF_RELIEF_ATTR, 'true');
  } else {
    root.removeAttribute(PERF_RELIEF_ATTR);
  }
}

/**
 * Synchronizes the root attribute disabling large-surface backdrop-blur layers (preserves GPU animations).
 */
export function mountPerfRelief(enabled: boolean): () => void {
  const root = document.documentElement;
  if (!root) return () => {};
  if (enabled) {
    root.setAttribute(PERF_RELIEF_ATTR, 'true');
  } else {
    root.removeAttribute(PERF_RELIEF_ATTR);
  }
  return () => {
    root.removeAttribute(PERF_RELIEF_ATTR);
  };
}

/**
 * Mounts optional host performance accelerators (large-blur removal and idle auto-GC)
 * with zero-reload live synchronization across windows.
 */
export function mountPerfAccelerators(initial: PerfReliefOptions): () => void {
  let disposed = false;
  let current: PerfReliefOptions = {
    reduceVisualEffects: Boolean(initial.reduceVisualEffects),
    idleAutoGc: Boolean(initial.idleAutoGc),
  };

  let lastUserActivityMs = Date.now();
  let lastLocalAutoGcMs = 0;
  let gcInFlight = false;
  let idleTimer: number | null = null;
  let activityListenersAttached = false;

  const onUserActivity = () => {
    lastUserActivityMs = Date.now();
  };

  const stopIdleGcWatcher = () => {
    if (idleTimer !== null) {
      window.clearInterval(idleTimer);
      idleTimer = null;
    }
    if (activityListenersAttached) {
      activityListenersAttached = false;
      try {
        document.removeEventListener('pointerdown', onUserActivity, true);
        document.removeEventListener('keydown', onUserActivity, true);
      } catch {
        // Ignore teardown failures in mocked environments.
      }
    }
  };

  const runIdleGcCheck = () => {
    if (disposed || gcInFlight || !current.idleAutoGc) return;
    const nowMs = Date.now();
    const heap = readLocalJsHeap();
    const lastAutoGcMs = Math.max(lastLocalAutoGcMs, readCrossTabAutoGcTs());
    if (
      !shouldTriggerIdleAutoGc({
        enabled: current.idleAutoGc,
        rpcAvailable: isDaemonRpcAvailable(),
        nowMs,
        lastUserActivityMs,
        lastAutoGcMs,
        usedJsHeapBytes: heap?.usedBytes ?? null,
        activeHostSessions: countActiveHostSessions(),
        idleMs: PERF_AUTO_GC_IDLE_MS,
        heapThresholdBytes: PERF_AUTO_GC_HEAP_THRESHOLD_BYTES,
        cooldownMs: PERF_AUTO_GC_COOLDOWN_MS,
      })
    ) {
      return;
    }
    gcInFlight = true;
    lastLocalAutoGcMs = nowMs;
    writeCrossTabAutoGcTs(nowMs);
    void callDaemon('perf.gc', undefined, 8_000)
      .catch(() => {})
      .finally(() => {
        gcInFlight = false;
      });
  };

  const syncIdleGcWatcher = () => {
    if (disposed || !current.idleAutoGc) {
      stopIdleGcWatcher();
      return;
    }
    if (!activityListenersAttached && typeof document !== 'undefined') {
      activityListenersAttached = true;
      lastUserActivityMs = Date.now();
      try {
        document.addEventListener('pointerdown', onUserActivity, { capture: true, passive: true });
        document.addEventListener('keydown', onUserActivity, { capture: true, passive: true });
      } catch {
        // Ignore in mocked test environments.
      }
    }
    if (
      idleTimer === null &&
      typeof window !== 'undefined' &&
      typeof window.setInterval === 'function'
    ) {
      idleTimer = window.setInterval(runIdleGcCheck, AUTO_GC_CHECK_INTERVAL_MS);
    }
  };

  const applyOptions = (next: PerfReliefOptions) => {
    if (disposed) return;
    current = {
      reduceVisualEffects: Boolean(next.reduceVisualEffects),
      idleAutoGc: Boolean(next.idleAutoGc),
    };
    applyPerfRootAttrs(current);
    syncIdleGcWatcher();
  };

  applyOptions(current);
  const unsub = subscribePerfReliefOptions((next) => {
    applyOptions(next);
  });

  return () => {
    if (disposed) return;
    disposed = true;
    unsub();
    stopIdleGcWatcher();
    const root = typeof document !== 'undefined' ? document.documentElement : null;
    root?.removeAttribute(PERF_RELIEF_ATTR);
    root?.removeAttribute(LEGACY_PERF_OFFSCREEN_ATTR);
  };
}
