import type { ThemeConfig } from '../../../shared/core/config.ts';
import {
  extractLastViewedMs,
  extractRunningFromStoreState,
  extractSummaryModifiedMap,
  formatElapsedClock,
  parsePersistedCompletedRuns,
  parsePersistedRunStarts,
  reconcileRunningStarts,
  serializePersistedCompletedRuns,
  serializePersistedRunStarts,
  type CompletedRunRecord,
  type RunningConversationMeta,
} from '../../../shared/features/sidebar.ts';
import {
  findHostReduxStore,
  SELECTORS,
  type HostReduxStore,
} from '../../host/adapter.ts';
import { subscribeLiveConfig } from '../../host/rpc.ts';

export const SIDEBAR_TIMER_ATTR = 'data-agt-sidebar-timer';
export const PROJECT_MASK_ATTR = 'data-agt-mask-projects';
export const CONVERSATION_MASK_ATTR = 'data-agt-mask-conversations';
const SIDEBAR_TIMER_STATE_ATTR = 'data-agt-sidebar-state';
const SIDEBAR_TIMER_SELECTOR = `[${SIDEBAR_TIMER_ATTR}="true"]`;
const STARTS_STORAGE_KEY = 'agt:sidebar-run-starts:v1';
const COMPLETED_STORAGE_KEY = 'agt:sidebar-completed-runs:v1';
const RETRY_DISCOVER_MS = 1_000;
const TICK_INTERVAL_MS = 1_000;

export interface MountSidebarOptions {
  generation?: number;
}

export interface SidebarTiming {
  runningStartMs: number | null;
  completedDurationMs: number | null;
}

export interface SidebarHandle {
  dispose: () => void;
  getTiming: (cascadeId: string) => SidebarTiming;
}

function readPersistedStarts(nowMs: number): Map<string, number> {
  try {
    return parsePersistedRunStarts(
      Storage.prototype.getItem.call(sessionStorage, STARTS_STORAGE_KEY),
      nowMs
    );
  } catch {
    return new Map();
  }
}

function writePersistedStarts(starts: ReadonlyMap<string, number>): void {
  try {
    if (starts.size === 0) {
      Storage.prototype.removeItem.call(sessionStorage, STARTS_STORAGE_KEY);
    } else {
      Storage.prototype.setItem.call(
        sessionStorage,
        STARTS_STORAGE_KEY,
        serializePersistedRunStarts(starts)
      );
    }
  } catch {
    // Ignore storage quota or restricted-context errors.
  }
}

function readPersistedCompleted(nowMs: number): Map<string, CompletedRunRecord> {
  try {
    return parsePersistedCompletedRuns(
      Storage.prototype.getItem.call(sessionStorage, COMPLETED_STORAGE_KEY),
      nowMs
    );
  } catch {
    return new Map();
  }
}

function writePersistedCompleted(completed: ReadonlyMap<string, CompletedRunRecord>): void {
  try {
    if (completed.size === 0) {
      Storage.prototype.removeItem.call(sessionStorage, COMPLETED_STORAGE_KEY);
    } else {
      Storage.prototype.setItem.call(
        sessionStorage,
        COMPLETED_STORAGE_KEY,
        serializePersistedCompletedRuns(completed)
      );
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

function setTimerText(timerEl: HTMLSpanElement, nextText: string): void {
  const textNode =
    timerEl.firstChild && timerEl.firstChild.nodeType === 3
      ? (timerEl.firstChild as Text)
      : timerEl.appendChild(document.createTextNode(''));
  if (textNode.nodeValue !== nextText) {
    textNode.nodeValue = nextText;
  }
}

/**
 * Mounts live working timers beside Antigravity's native spinner and freezes the final duration
 * beside the unread dot until the conversation is viewed.
 */
export function mountSidebar(config: ThemeConfig, opts: MountSidebarOptions = {}): SidebarHandle {
  let disposed = false;
  let store: HostReduxStore | null = null;
  let unsubscribeStore: (() => void) | null = null;
  let lastTrajectoryRef: unknown = undefined;
  let lastSideBarRef: unknown = undefined;
  let lastConversationRef: unknown = undefined;
  let hasSyncedStoreOnce = false;

  let listEl: HTMLElement | null = null;
  let listObserver: MutationObserver | null = null;
  let discoverTimer: number | null = null;
  let tickTimer: number | null = null;
  let rafId: number | null = null;
  let isSyncingDom = false;

  const bootNow = Date.now();
  let activeStarts = new Map<string, number>();
  let completedRuns = readPersistedCompleted(bootNow);
  const initialPersistedStarts = readPersistedStarts(bootNow);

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

  const activeTimerNodes = new Map<string, HTMLSpanElement>();
  let mountedTimerCount = 0;

  const tickActiveTimersFast = (): boolean => {
    if (!store || activeTimerNodes.size !== activeStarts.size) return false;
    const nowMs = Date.now();
    for (const [cid, startMs] of activeStarts) {
      const el = activeTimerNodes.get(cid);
      if (!el || !el.isConnected) return false;
      setTimerText(el, formatElapsedClock(nowMs - startMs));
    }
    return true;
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
        } else if (tickActiveTimersFast()) {
          return;
        }
        syncAllRows();
      }, TICK_INTERVAL_MS);
    }
  };

  const applyRunningSnapshot = (
    running: ReadonlyMap<string, RunningConversationMeta>,
    isInitialSync: boolean,
    storeState?: unknown
  ) => {
    const nowMs = Date.now();
    // On initial hydration, pass persisted starts as previous starts so runs that finished
    // across a reload boundary cleanly carry over into completedRuns.
    const prevStarts = isInitialSync ? initialPersistedStarts : activeStarts;
    const finishedCandidates: string[] = [];
    for (const cid of prevStarts.keys()) {
      if (!running.has(cid)) finishedCandidates.push(cid);
    }
    const summaryModifiedMs =
      storeState && finishedCandidates.length > 0
        ? extractSummaryModifiedMap(storeState, finishedCandidates)
        : undefined;

    const reconciled = reconcileRunningStarts({
      running,
      currentStarts: prevStarts,
      currentCompleted: completedRuns,
      summaryModifiedMs,
      persistedStarts: isInitialSync ? initialPersistedStarts : undefined,
      isInitialSync,
      nowMs,
    });
    activeStarts = reconciled.starts;
    completedRuns = reconciled.completed;

    if (reconciled.changed || isInitialSync) {
      writePersistedStarts(activeStarts);
    }
    if (reconciled.completedChanged || isInitialSync) {
      writePersistedCompleted(completedRuns);
    }
    syncTickLifecycle();
  };

  const pruneViewedCompletedFromStore = (state: Record<string, unknown>): boolean => {
    if (completedRuns.size === 0) return false;
    let removed = false;
    for (const [cid, rec] of completedRuns) {
      const viewedMs = extractLastViewedMs(state, cid);
      if (viewedMs !== null && viewedMs >= rec.completedAtMs - 1_000) {
        completedRuns.delete(cid);
        removed = true;
      }
    }
    if (removed) {
      writePersistedCompleted(completedRuns);
    }
    return removed;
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
    const convRef = state.conversation;
    const trajChanged = force || !hasSyncedStoreOnce || trajRef !== lastTrajectoryRef;
    const sideBarChanged = sideBarRef !== lastSideBarRef;
    const convChanged = convRef !== lastConversationRef;

    if (!trajChanged && !sideBarChanged && !(convChanged && completedRuns.size > 0) && listEl?.isConnected) {
      return;
    }

    lastTrajectoryRef = trajRef;
    lastSideBarRef = sideBarRef;
    lastConversationRef = convRef;

    if (trajChanged) {
      const isInitial = !hasSyncedStoreOnce;
      hasSyncedStoreOnce = true;
      const running = extractRunningFromStoreState(state);
      applyRunningSnapshot(running, isInitial, state);
    }

    if (convChanged || trajChanged) {
      pruneViewedCompletedFromStore(state);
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
    applyRunningSnapshot(running, activeStarts.size === 0 && initialPersistedStarts.size > 0);
  };

  const createTimerNode = (): HTMLSpanElement => {
    const el = document.createElement('span');
    el.className = 'agt-sidebar-timer text-sm text-foreground tabular-nums';
    el.setAttribute(SIDEBAR_TIMER_ATTR, 'true');
    el.setAttribute('data-agt-i18n-ignore', 'true');
    el.setAttribute('aria-hidden', 'true');
    el.appendChild(document.createTextNode(''));
    return el;
  };

  const mountTimerAfterAnchor = (
    statusEl: HTMLElement,
    timerEl: HTMLSpanElement,
    anchor: HTMLElement | null
  ): void => {
    if (anchor && anchor.parentElement === statusEl) {
      if (timerEl.parentElement !== statusEl || anchor.nextSibling !== timerEl) {
        statusEl.insertBefore(timerEl, anchor.nextSibling);
      }
    } else if (timerEl.parentElement !== statusEl || statusEl.lastChild !== timerEl) {
      statusEl.appendChild(timerEl);
    }
  };

  const syncRow = (rowEl: HTMLElement, nowMs: number): boolean => {
    const cid = rowEl.getAttribute('data-cascade-id')?.trim();
    const statusEl = rowEl.querySelector<HTMLElement>(SELECTORS.sidebarRowStatus);
    const existing = rowEl.querySelector<HTMLSpanElement>(SIDEBAR_TIMER_SELECTOR);

    if (!cid || !statusEl) {
      existing?.remove();
      return false;
    }

    const startMs = activeStarts.get(cid);
    if (startMs !== undefined) {
      const spinner = statusEl.querySelector<HTMLElement>(SELECTORS.sidebarSpinner);
      if (!spinner) {
        const hasIdleOrUnread = Boolean(
          statusEl.querySelector(SELECTORS.sidebarIdleTime) ||
            statusEl.querySelector(SELECTORS.sidebarUnreadDot)
        );
        if (hasIdleOrUnread) {
          existing?.remove();
          return false;
        }
      }

      const timerEl = existing ?? createTimerNode();
      if (timerEl.getAttribute(SIDEBAR_TIMER_STATE_ATTR) !== 'running') {
        timerEl.setAttribute(SIDEBAR_TIMER_STATE_ATTR, 'running');
      }
      setTimerText(timerEl, formatElapsedClock(nowMs - startMs));
      mountTimerAfterAnchor(statusEl, timerEl, spinner);
      activeTimerNodes.set(cid, timerEl);
      mountedTimerCount += 1;
      return false;
    }

    const completed = completedRuns.get(cid);
    if (completed !== undefined) {
      const unreadDot = statusEl.querySelector<HTMLElement>(SELECTORS.sidebarUnreadDot);
      if (unreadDot) {
        const timerEl = existing ?? createTimerNode();
        if (timerEl.getAttribute(SIDEBAR_TIMER_STATE_ATTR) !== 'completed') {
          timerEl.setAttribute(SIDEBAR_TIMER_STATE_ATTR, 'completed');
        }
        setTimerText(timerEl, formatElapsedClock(completed.durationMs));
        mountTimerAfterAnchor(statusEl, timerEl, unreadDot);
        mountedTimerCount += 1;
        return false;
      }

      existing?.remove();
      // Only evict once host renders the idle relative timestamp (confirmed read, not mid-transition).
      if (statusEl.querySelector(SELECTORS.sidebarIdleTime)) {
        completedRuns.delete(cid);
        return true;
      }
      return false;
    }

    existing?.remove();
    return false;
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
    let completedPruned = false;

    isSyncingDom = true;
    activeTimerNodes.clear();
    mountedTimerCount = 0;
    try {
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i];
        if (row && syncRow(row, nowMs)) {
          completedPruned = true;
        }
      }
    } finally {
      // Drain self-inflicted DOM mutations synchronously before releasing the guard.
      listObserver?.takeRecords();
      isSyncingDom = false;
    }

    if (completedPruned) {
      writePersistedCompleted(completedRuns);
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
      if (store && activeStarts.size === 0 && completedRuns.size === 0 && mountedTimerCount === 0) {
        return;
      }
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
    if (document.hidden) return;
    const hasList = ensureListAttached();
    const hasStore = ensureStoreAttached();
    if (!hasStore && hasList) {
      syncFromDomFallback();
    }
    if (hasList) {
      syncAllRows();
    }
    const sideBarState = store?.getState()?.sideBar as { isOpen?: unknown } | undefined;
    if (hasStore && (hasList || sideBarState?.isOpen === false)) {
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

  return {
    dispose,
    getTiming: (cascadeId: string): SidebarTiming => ({
      runningStartMs: activeStarts.get(cascadeId) ?? null,
      completedDurationMs: completedRuns.get(cascadeId)?.durationMs ?? null,
    }),
  };
}

export interface PrivacyMaskOptions {
  maskProjectNames: boolean;
  maskConversationTitles: boolean;
}

/**
 * Applies root HTML attributes driving independent blur masking for project names and conversation titles.
 */
export function applyPrivacyMaskAttrs(options: PrivacyMaskOptions): void {
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  if (!root) return;
  if (options.maskProjectNames) {
    root.setAttribute(PROJECT_MASK_ATTR, 'true');
  } else {
    root.removeAttribute(PROJECT_MASK_ATTR);
  }
  if (options.maskConversationTitles) {
    root.setAttribute(CONVERSATION_MASK_ATTR, 'true');
  } else {
    root.removeAttribute(CONVERSATION_MASK_ATTR);
  }
}

/**
 * Synchronizes root attributes driving continuous blur masking for project names and conversation titles.
 */
export function mountPrivacyMask(options: PrivacyMaskOptions): () => void {
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  if (!root) return () => {};
  applyPrivacyMaskAttrs(options);
  const unsubscribeLive = subscribeLiveConfig((snap) => {
    if (snap?.privacyMask) {
      applyPrivacyMaskAttrs(snap.privacyMask);
    }
  });
  return () => {
    unsubscribeLive();
    root.removeAttribute(PROJECT_MASK_ATTR);
    root.removeAttribute(CONVERSATION_MASK_ATTR);
  };
}
