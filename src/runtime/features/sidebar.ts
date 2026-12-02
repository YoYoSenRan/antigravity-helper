import type { ThemeConfig } from '../../shared/config.ts';
import {
  extractRunningFromStoreState,
  formatElapsedClock,
  parsePersistedRunStarts,
  reconcileRunningStarts,
  serializePersistedRunStarts,
  type RunningConversationMeta,
} from '../../shared/sidebar.ts';
import {
  findHostReduxStore,
  SELECTORS,
  type HostReduxStore,
} from '../host/adapter.ts';

export const SIDEBAR_TIMER_ATTR = 'data-agt-sidebar-timer';
const SIDEBAR_TIMER_SELECTOR = `[${SIDEBAR_TIMER_ATTR}="true"]`;
const STORAGE_KEY = 'agt:sidebar-run-starts:v1';
const RETRY_DISCOVER_MS = 1_000;
const TICK_INTERVAL_MS = 1_000;

export interface MountSidebarOptions {
  generation?: number;
}

function readPersistedStarts(nowMs: number): Map<string, number> {
  try {
    return parsePersistedRunStarts(Storage.prototype.getItem.call(sessionStorage, STORAGE_KEY), nowMs);
  } catch {
    return new Map();
  }
}

function writePersistedStarts(starts: ReadonlyMap<string, number>): void {
  try {
    if (starts.size === 0) {
      Storage.prototype.removeItem.call(sessionStorage, STORAGE_KEY);
    } else {
      Storage.prototype.setItem.call(sessionStorage, STORAGE_KEY, serializePersistedRunStarts(starts));
    }
  } catch {
    // Ignore storage quota or restricted-context errors.
  }
}

function removeAllTimers(): void {
  const nodes = document.querySelectorAll(SIDEBAR_TIMER_SELECTOR);
  for (let i = 0; i < nodes.length; i += 1) {
    nodes[i]?.remove();
  }
}

/**
 * Mounts live elapsed-duration indicators beside Antigravity's native working animation in the sidebar.
 */
export function mountSidebar(config: ThemeConfig, opts: MountSidebarOptions = {}): () => void {
  let disposed = false;
  let store: HostReduxStore | null = null;
  let unsubscribeStore: (() => void) | null = null;
  let lastTrajectoryRef: unknown = undefined;
  let lastSideBarRef: unknown = undefined;
  let hasSyncedStoreOnce = false;

  let listEl: HTMLElement | null = null;
  let listObserver: MutationObserver | null = null;
  let discoverTimer: number | null = null;
  let tickTimer: number | null = null;
  let rafId: number | null = null;
  let isSyncingDom = false;

  let activeStarts = new Map<string, number>();
  const initialPersisted = readPersistedStarts(Date.now());

  const isStale = (): boolean =>
    disposed || (opts.generation !== undefined && globalThis.__AGT_GEN__ !== opts.generation);

  const startDiscoverTimer = () => {
    if (isStale() || discoverTimer !== null) return;
    discoverTimer = window.setInterval(tryBootstrap, RETRY_DISCOVER_MS);
  };

  const stopDiscoverTimer = () => {
    if (discoverTimer !== null) {
      window.clearInterval(discoverTimer);
      discoverTimer = null;
    }
  };

  const stopTickTimer = () => {
    if (tickTimer !== null) {
      window.clearInterval(tickTimer);
      tickTimer = null;
    }
  };

  const cancelRaf = () => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const disconnectListObserver = () => {
    if (listObserver) {
      listObserver.disconnect();
      listObserver = null;
    }
    listEl = null;
  };

  const syncTickLifecycle = () => {
    if (isStale() || document.hidden || activeStarts.size === 0) {
      stopTickTimer();
      return;
    }
    if (tickTimer === null) {
      tickTimer = window.setInterval(() => {
        if (isStale()) {
          dispose();
          return;
        }
        if (document.hidden || activeStarts.size === 0) {
          stopTickTimer();
          return;
        }
        if (!store) {
          syncFromDomFallback();
        }
        syncAllRows();
      }, TICK_INTERVAL_MS);
    }
  };

  const applyRunningSnapshot = (
    running: ReadonlyMap<string, RunningConversationMeta>,
    isInitialSync: boolean
  ) => {
    const nowMs = Date.now();
    const reconciled = reconcileRunningStarts({
      running,
      currentStarts: activeStarts,
      persistedStarts: isInitialSync ? initialPersisted : undefined,
      isInitialSync,
      nowMs,
    });
    activeStarts = reconciled.starts;
    if (reconciled.changed || isInitialSync) {
      writePersistedStarts(activeStarts);
    }
    syncTickLifecycle();
  };

  const syncFromStore = (force = false) => {
    if (!store || isStale()) return;
    let state: Record<string, unknown> | null | undefined;
    try {
      state = store.getState();
    } catch {
      return;
    }
    if (!state || typeof state !== 'object') return;

    const trajRef = state.trajectorySummaries;
    const sideBarRef = state.sideBar;
    const trajChanged = force || !hasSyncedStoreOnce || trajRef !== lastTrajectoryRef;
    const sideBarChanged = sideBarRef !== lastSideBarRef;

    if (!trajChanged && !sideBarChanged && listEl?.isConnected) {
      return;
    }

    lastTrajectoryRef = trajRef;
    lastSideBarRef = sideBarRef;

    if (trajChanged) {
      const isInitial = !hasSyncedStoreOnce;
      hasSyncedStoreOnce = true;
      const running = extractRunningFromStoreState(state);
      applyRunningSnapshot(running, isInitial);
    }

    if (sideBarChanged || !listEl?.isConnected) {
      ensureListAttached();
    }
    scheduleDomSync();
  };

  const syncFromDomFallback = () => {
    if (store || isStale()) return;
    const rows = document.querySelectorAll<HTMLElement>(SELECTORS.sidebarRow);
    const running = new Map<string, RunningConversationMeta>();
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      const cid = row?.getAttribute('data-cascade-id')?.trim();
      if (!cid) continue;
      if (row.querySelector(SELECTORS.sidebarSpinner)) {
        running.set(cid, { lastUserInputMs: null, lastModifiedMs: null });
      }
    }
    applyRunningSnapshot(running, activeStarts.size === 0 && initialPersisted.size > 0);
  };

  const createTimerNode = (): HTMLSpanElement => {
    const el = document.createElement('span');
    el.className = 'agt-sidebar-timer text-sm text-foreground tabular-nums';
    el.setAttribute(SIDEBAR_TIMER_ATTR, 'true');
    el.setAttribute('data-agt-i18n-ignore', 'true');
    el.setAttribute('aria-hidden', 'true');
    return el;
  };

  const syncRow = (rowEl: HTMLElement, nowMs: number) => {
    const cid = rowEl.getAttribute('data-cascade-id')?.trim();
    const statusEl = rowEl.querySelector<HTMLElement>(SELECTORS.sidebarRowStatus);
    const existing = rowEl.querySelector<HTMLSpanElement>(SIDEBAR_TIMER_SELECTOR);

    if (!cid || !statusEl) {
      existing?.remove();
      return;
    }

    const startMs = activeStarts.get(cid);
    if (startMs === undefined) {
      existing?.remove();
      return;
    }

    const spinner = statusEl.querySelector<HTMLElement>(SELECTORS.sidebarSpinner);
    if (!spinner) {
      const hasIdleOrUnread = Boolean(
        statusEl.querySelector(SELECTORS.sidebarIdleTime) ||
          statusEl.querySelector(SELECTORS.sidebarUnreadDot)
      );
      if (hasIdleOrUnread) {
        existing?.remove();
        return;
      }
    }

    const timerEl = existing ?? createTimerNode();
    const nextText = formatElapsedClock(nowMs - startMs);
    if (timerEl.textContent !== nextText) {
      timerEl.textContent = nextText;
    }

    if (spinner && spinner.parentElement === statusEl) {
      if (timerEl.parentElement !== statusEl || spinner.nextSibling !== timerEl) {
        statusEl.insertBefore(timerEl, spinner.nextSibling);
      }
    } else if (timerEl.parentElement !== statusEl || statusEl.lastChild !== timerEl) {
      statusEl.appendChild(timerEl);
    }
  };

  const syncAllRows = () => {
    if (isStale() || !config.sidebar.enabled) return;
    if (!listEl || !listEl.isConnected) {
      const attached = ensureListAttached();
      if (!attached) {
        const sideBarState = store?.getState()?.sideBar as { isOpen?: unknown } | undefined;
        if (!store || sideBarState?.isOpen !== false) {
          startDiscoverTimer();
        }
      }
    }
    const root: ParentNode = listEl && listEl.isConnected ? listEl : document;
    const rows = root.querySelectorAll<HTMLElement>(SELECTORS.sidebarRow);
    const nowMs = Date.now();

    isSyncingDom = true;
    try {
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i];
        if (row) syncRow(row, nowMs);
      }
    } finally {
      isSyncingDom = false;
    }
  };

  const scheduleDomSync = () => {
    if (isStale() || rafId !== null) return;
    rafId = window.requestAnimationFrame(() => {
      rafId = null;
      if (isStale()) return;
      if (!store) {
        syncFromDomFallback();
      }
      syncAllRows();
    });
  };

  const ensureListAttached = (): boolean => {
    if (listEl && listEl.isConnected) return true;
    disconnectListObserver();
    const found = document.querySelector<HTMLElement>(SELECTORS.sidebarList);
    if (!found) return false;
    listEl = found;
    listObserver = new MutationObserver(() => {
      if (isStale() || isSyncingDom) return;
      scheduleDomSync();
    });
    listObserver.observe(found, { childList: true, subtree: true });
    return true;
  };

  const ensureStoreAttached = (): boolean => {
    if (store) return true;
    const found = findHostReduxStore(listEl);
    if (!found) return false;
    store = found;
    unsubscribeStore = found.subscribe(() => {
      if (isStale()) {
        dispose();
        return;
      }
      syncFromStore(false);
    });
    syncFromStore(true);
    return true;
  };

  const tryBootstrap = () => {
    if (isStale()) {
      dispose();
      return;
    }
    const hasList = ensureListAttached();
    const hasStore = ensureStoreAttached();
    if (!hasStore && hasList) {
      syncFromDomFallback();
    }
    if (hasList) {
      syncAllRows();
    }
    if (hasStore && hasList) {
      stopDiscoverTimer();
    }
  };

  const onVisibilityChange = () => {
    if (isStale()) {
      dispose();
      return;
    }
    if (document.hidden) {
      stopTickTimer();
      return;
    }
    if (store) {
      syncFromStore(true);
    } else {
      syncFromDomFallback();
    }
    syncAllRows();
    syncTickLifecycle();
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    stopDiscoverTimer();
    stopTickTimer();
    cancelRaf();
    disconnectListObserver();
    if (unsubscribeStore) {
      try {
        unsubscribeStore();
      } catch {
        // Ignore unsubscribe failures if host tore down store.
      }
      unsubscribeStore = null;
    }
    store = null;
    document.removeEventListener('visibilitychange', onVisibilityChange);
    if (opts.generation === undefined || globalThis.__AGT_GEN__ === opts.generation) {
      removeAllTimers();
    }
  };

  removeAllTimers();
  document.addEventListener('visibilitychange', onVisibilityChange);
  tryBootstrap();

  if (!store || !listEl) {
    startDiscoverTimer();
  }

  return dispose;
}
