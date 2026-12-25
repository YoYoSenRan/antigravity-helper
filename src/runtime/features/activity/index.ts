import { resolveUiLocale, type ThemeConfig } from '../../../shared/core/config.ts';
import {
  ACTIVITY_MAX_PREVIEW_BATCH,
  countActivityBuckets,
  extractActivityConversations,
  formatRelativeAge,
  getActivityStrings,
  groupActivityTimeline,
  isToggleActivityShortcut,
  pruneTimestampMap,
  sortActivityItems,
  type ActivityConversationItem,
  type ActivityFlyoutTab,
  type ActivityOverlayFilter,
  type ActivityPreviewItem,
  type ActivityStatus,
} from '../../../shared/features/activity.ts';
import type { UiLocale } from '../../../shared/features/i18n.ts';
import { formatElapsedClock } from '../../../shared/features/sidebar.ts';
import {
  escapeHtml as _escHtml,
  findHostReduxStore,
  getActiveConversationId,
  getReactFiber,
  SELECTORS,
  type HostReduxStore,
} from '../../host/adapter.ts';
const escHtml = _escHtml;
import { subscribeBodyChildList } from '../../host/dom-bus.ts';
import { notifyOverlayOpen, registerOverlay } from '../../host/overlay-bus.ts';
import { callDaemon, isDaemonRpcAvailable } from '../../host/rpc.ts';

export const ACTIVITY_NAV_BTN_ID = 'agt-activity-nav-btn';
export const ACTIVITY_FLYOUT_ID = 'agt-activity-flyout';
export const ACTIVITY_OVERLAY_ID = 'agt-activity-overlay';
export const ACTIVITY_OPEN_ATTR = 'data-agt-activity-open';

const SIDEBAR_NAV_SELECTOR = '[data-testid="sidebar-navigation-items"]';
const PERF_NAV_BTN_ID = 'agt-perf-nav-btn';
const MONITOR_NAV_BTN_ID = 'agt-monitor-nav-btn';

const READ_TIMES_KEY = 'agt:activity-read-times:v1';
const MANUAL_UNREAD_KEY = 'agt:activity-manual-unread:v1';
const MAX_READ_ENTRIES = 200;
const MAX_MANUAL_UNREAD_ENTRIES = 120;
const MAX_PREVIEW_CACHE_ENTRIES = 200;
const OVERLAY_PAGE_STEP = 24;
const HOVER_OPEN_DELAY_MS = 90;
const HOVER_CLOSE_DELAY_MS = 190;
const DOM_HEAL_DEBOUNCE_MS = 160;
const TICK_INTERVAL_MS = 1_000;
const EMPTY_PREVIEW_RETRY_MS = 8_000;
const MAX_FIBER_DEPTH = 260;
const MAX_BOOTSTRAP_ATTEMPTS = 20;
const MAX_EXPAND_RETRIES = 6;
const EXPAND_RETRY_MS = 80;

interface HostRouterLike {
  navigate?: (opts: { to: string; params?: Record<string, string> }) => unknown;
  buildLocation?: unknown;
  routesByPath?: unknown;
}

interface HostProjectServiceLike {
  projectsStateProvider?: { getState?: () => unknown };
}

interface FiberLike {
  return?: FiberLike | null;
  memoizedProps?: {
    value?: Record<string, unknown> & {
      core?: { projectManagementService?: HostProjectServiceLike };
      store?: HostReduxStore;
    };
  };
}

interface CachedPreviewRecord extends ActivityPreviewItem {
  modSec: number;
  fetchedAtMs: number;
}

interface StoreSliceRefs {
  trajectorySummaries: unknown;
  localLastViewedTimes: unknown;
  selectedCascadeId: unknown;
  sidebarProjects: unknown;
  sidebarIsOpen: unknown;
}

export interface MountActivityOptions {
  generation?: number;
  getSidebarTiming?: (cascadeId: string) => {
    runningStartMs: number | null;
    completedDurationMs: number | null;
  };
}

const SVG_ICONS: Readonly<Record<ActivityStatus | 'radar' | 'close' | 'chevronRight' | 'check', string>> = {
  waiting:
    '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="8" cy="8" r="5.75" stroke-opacity="0.32"/>' +
    '<path class="agt-act-wait-pulse" d="M6.4 5.75v4.5M9.6 5.75v4.5"/></svg>',
  error:
    '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="8" cy="8" r="5.75" stroke-opacity="0.32"/>' +
    '<path d="M8 5.25v3.25"/><circle cx="8" cy="11" r="0.7" fill="currentColor" stroke="none"/></svg>',
  running:
    '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" aria-hidden="true">' +
    '<circle cx="8" cy="8" r="5.5" stroke-opacity="0.22"/>' +
    '<path class="agt-act-arc-spin" d="M8 2.5A5.5 5.5 0 0 1 13.5 8"/></svg>',
  unread:
    '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M3.75 8.4 6.65 11.25 12.25 5"/></svg>',
  idle:
    '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="8" cy="8" r="2.25"/></svg>',
  radar:
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M21 11.5V15a2.5 2.5 0 0 1-2.5 2.5H7.6L3.5 21V5.5A2.5 2.5 0 0 1 6 3h7.5"/>' +
    '<circle cx="19" cy="5.5" r="2.25" fill="currentColor" stroke="none"/></svg>',
  close:
    '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true">' +
    '<path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5"/></svg>',
  chevronRight:
    '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M6 4l4 4-4 4"/></svg>',
  check:
    '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M3.5 8.5 6.5 11.5 12.5 5"/></svg>',
};

function readNumMapStorage(key: string): Record<string, number> {
  try {
    const raw = Storage.prototype.getItem.call(localStorage, key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (k && typeof v === 'number' && Number.isFinite(v) && v > 0) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeNumMapStorage(key: string, map: Readonly<Record<string, number>>): void {
  try {
    if (Object.keys(map).length === 0) {
      Storage.prototype.removeItem.call(localStorage, key);
    } else {
      Storage.prototype.setItem.call(localStorage, key, JSON.stringify(map));
    }
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

function detectIsMac(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /mac/i.test(`${navigator.platform || ''} ${navigator.userAgent || ''}`);
}

function readSliceRefs(st: Record<string, unknown> | null | undefined): StoreSliceRefs | null {
  if (!st || typeof st !== 'object') return null;
  const conv = st.conversation as { localLastViewedTimes?: unknown; convoState?: { cascadeId?: unknown } } | undefined;
  const sideBar = st.sideBar as { isOpen?: unknown } | undefined;
  return {
    trajectorySummaries: st.trajectorySummaries,
    localLastViewedTimes: conv?.localLastViewedTimes,
    selectedCascadeId: conv?.convoState?.cascadeId,
    sidebarProjects: st.sidebarProjects,
    sidebarIsOpen: sideBar?.isOpen,
  };
}

function findHostExtras(): {
  router: HostRouterLike | null;
  pms: HostProjectServiceLike | null;
} {
  let router: HostRouterLike | null = null;
  let pms: HostProjectServiceLike | null = null;
  const seeds = [
    document.querySelector(SELECTORS.sidebarList),
    document.querySelector(SIDEBAR_NAV_SELECTOR),
    document.querySelector(SELECTORS.conversationView),
  ];
  for (let s = 0; s < seeds.length; s += 1) {
    const el = seeds[s];
    if (!el) continue;
    let f = getReactFiber(el) as FiberLike | null;
    if (!f) continue;
    for (let i = 0; f && i < MAX_FIBER_DEPTH; i += 1, f = f.return ?? null) {
      const v = f.memoizedProps?.value;
      if (!v || typeof v !== 'object') continue;
      if (!pms && v.core?.projectManagementService) {
        pms = v.core.projectManagementService;
      }
      if (
        !router &&
        typeof v.navigate === 'function' &&
        (typeof v.buildLocation === 'function' || Boolean(v.routesByPath))
      ) {
        router = v as unknown as HostRouterLike;
      }
      if (router && pms) return { router, pms };
    }
  }
  return { router, pms };
}

function readPmsProjectNames(pms: HostProjectServiceLike | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!pms?.projectsStateProvider?.getState) return out;
  try {
    const raw = pms.projectsStateProvider.getState();
    if (!Array.isArray(raw)) return out;
    for (let i = 0; i < raw.length; i += 1) {
      const proj = (raw[i] as { project?: { id?: unknown; name?: unknown } } | null)?.project;
      if (proj && typeof proj.id === 'string' && typeof proj.name === 'string' && proj.id && proj.name) {
        out[proj.id] = proj.name;
      }
    }
  } catch {
    // Ignore transient host state errors.
  }
  return out;
}

function isEditableFocus(target: EventTarget | null): boolean {
  const el = target instanceof HTMLElement ? target : null;
  if (!el) return false;
  const tag = el.tagName.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  return Boolean(el.closest('[contenteditable="true"], [role="textbox"]'));
}

function isModalBlocking(): boolean {
  const modals = document.querySelectorAll<HTMLElement>(
    '[data-testid="settings-sidebar"], [role="dialog"][aria-modal="true"]'
  );
  for (let i = 0; i < modals.length; i += 1) {
    const rect = modals[i]!.getBoundingClientRect();
    if (rect.width > 120 && rect.height > 120) return true;
  }
  return false;
}

function isForegroundLayerOpen(): boolean {
  if (isModalBlocking()) return true;
  const overlays = document.querySelectorAll<HTMLElement>(
    '#agt-monitor-pane [data-open="true"], #agt-perf-pane [data-open="true"], #agt-menu.is-open, #agt-toolbar-card.is-open, #agt-home-popover.is-open, [role="menu"], [role="listbox"]'
  );
  for (let i = 0; i < overlays.length; i += 1) {
    const el = overlays[i]!;
    if (el.id === ACTIVITY_FLYOUT_ID || el.id === ACTIVITY_OVERLAY_ID) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width > 24 && rect.height > 24) return true;
  }
  return false;
}

/**
 * Mounts the sidebar navigation active-sessions status row below App Performance,
 * wide right-side hover flyout card, and click / Opt+Cmd+U full-sidebar list overlay.
 */
export function mountActivity(
  config: ThemeConfig,
  opts: MountActivityOptions = {}
): () => void {
  if (!config.sidebar.activityView || typeof document === 'undefined') return () => {};

  const locale: UiLocale = resolveUiLocale(config);
  const strings = getActivityStrings(locale);
  const isMac = detectIsMac();
  const shortcutLabel = isMac ? '⌥⌘U' : 'Ctrl+Alt+U';
  const myGen = opts.generation;
  const isStale = (): boolean =>
    disposed ||
    (myGen !== undefined &&
      globalThis.__AGT_SHELL__ !== undefined &&
      globalThis.__AGT_SHELL__.generation !== myGen);

  let disposed = false;
  let store: HostReduxStore | null = null;
  let storeUnsub: (() => void) | null = null;
  let router: HostRouterLike | null = null;
  let pms: HostProjectServiceLike | null = null;
  let lastSliceRefs: StoreSliceRefs | null = null;

  let navBtn: HTMLButtonElement | null = null;
  let navMetricsEl: HTMLSpanElement | null = null;
  let lastSyncedNavSibling: HTMLElement | null = null;
  let lastSyncedNavBtn: HTMLButtonElement | null = null;
  let flyoutEl: HTMLDivElement | null = null;
  let overlayEl: HTMLDivElement | null = null;
  let overlayHostParent: HTMLElement | null = null;

  let flyoutOpen = false;
  let flyoutPinned = false;
  let flyoutTab: ActivityFlyoutTab = 'all';
  let overlayOpen = false;
  let overlayFilter: ActivityOverlayFilter = 'all';
  let overlayLimit = OVERLAY_PAGE_STEP;

  let lastItems: ActivityConversationItem[] = [];
  let lastMetricsSig = '';
  let lastFlyoutSig = '';
  let lastOverlaySig = '';

  let localReadTimes = readNumMapStorage(READ_TIMES_KEY);
  let manualUnreadMap = readNumMapStorage(MANUAL_UNREAD_KEY);
  const prevServerUnread = new Map<string, boolean>();
  const previewCache = new Map<string, CachedPreviewRecord>();
  const previewInFlight = new Set<string>();
  let previewsDisabled = false;

  let hoverOpenTimer: ReturnType<typeof setTimeout> | null = null;
  let hoverCloseTimer: ReturnType<typeof setTimeout> | null = null;
  let domHealTimer: ReturnType<typeof setTimeout> | null = null;
  let expandRetryTimer: ReturnType<typeof setTimeout> | null = null;
  let bootstrapTimer: ReturnType<typeof setInterval> | null = null;
  let bootstrapAttempts = 0;
  let tickTimer: ReturnType<typeof setInterval> | null = null;
  let renderRafId: number | null = null;

  const clearExpandRetryTimer = (): void => {
    if (expandRetryTimer) {
      clearTimeout(expandRetryTimer);
      expandRetryTimer = null;
    }
  };

  const clearHoverTimers = (): void => {
    if (hoverOpenTimer) {
      clearTimeout(hoverOpenTimer);
      hoverOpenTimer = null;
    }
    if (hoverCloseTimer) {
      clearTimeout(hoverCloseTimer);
      hoverCloseTimer = null;
    }
  };

  const stopTick = (): void => {
    if (tickTimer !== null) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
  };

  const syncLiveTimersInPlace = (): void => {
    if (isStale() || document.hidden || (!flyoutOpen && !overlayOpen)) {
      stopTick();
      return;
    }
    const nowMs = Date.now();
    const map = new Map<string, string>();
    for (let i = 0; i < lastItems.length; i += 1) {
      const it = lastItems[i]!;
      if (it.status === 'running' && it.runStartMs) {
        map.set(it.id, formatElapsedClock(Math.max(0, nowMs - it.runStartMs)));
      }
    }
    if (map.size === 0) {
      stopTick();
      return;
    }
    const containers = [flyoutOpen ? flyoutEl : null, overlayOpen ? overlayEl : null];
    for (let c = 0; c < containers.length; c += 1) {
      const root = containers[c];
      if (!root) continue;
      const nodes = root.querySelectorAll<HTMLElement>('[data-agt-act-timer]');
      for (let j = 0; j < nodes.length; j += 1) {
        const el = nodes[j]!;
        const id = el.getAttribute('data-agt-act-timer');
        if (!id) continue;
        const text = map.get(id);
        if (text && el.textContent !== text) {
          el.textContent = text;
        }
      }
    }
  };

  const syncTickLifecycle = (): void => {
    if (isStale() || document.hidden || (!flyoutOpen && !overlayOpen)) {
      stopTick();
      return;
    }
    const hasRunning = lastItems.some((it) => it.status === 'running' && it.runStartMs);
    if (!hasRunning) {
      stopTick();
      return;
    }
    if (tickTimer === null) {
      tickTimer = setInterval(syncLiveTimersInPlace, TICK_INTERVAL_MS);
    }
  };

  const cachePreview = (cid: string, rec: CachedPreviewRecord): void => {
    if (previewCache.has(cid)) previewCache.delete(cid);
    previewCache.set(cid, rec);
    if (previewCache.size > MAX_PREVIEW_CACHE_ENTRIES) {
      const oldest = previewCache.keys().next().value;
      if (oldest) previewCache.delete(oldest);
    }
  };

  const requestPreviewsFor = (candidates: readonly ActivityConversationItem[]): void => {
    if (isStale() || previewsDisabled || !isDaemonRpcAvailable()) return;
    const nowMs = Date.now();
    const toFetch: ActivityConversationItem[] = [];
    for (let i = 0; i < candidates.length && toFetch.length < ACTIVITY_MAX_PREVIEW_BATCH; i += 1) {
      const it = candidates[i]!;
      if (!it.id || previewInFlight.has(it.id)) continue;
      const cached = previewCache.get(it.id);
      const staleByMod = Boolean(cached && it.modSec > 0 && it.modSec > cached.modSec + 0.5);
      const retryEmpty = Boolean(
        cached &&
          !cached.text &&
          !cached.sig &&
          it.status !== 'idle' &&
          nowMs - cached.fetchedAtMs >= EMPTY_PREVIEW_RETRY_MS
      );
      if (cached && !staleByMod && !retryEmpty) continue;
      toFetch.push(it);
    }
    if (toFetch.length === 0) return;

    const ids = toFetch.map((it) => it.id);
    for (let i = 0; i < ids.length; i += 1) previewInFlight.add(ids[i]!);

    void callDaemon('activity.previews', { cascadeIds: ids })
      .then((res) => {
        for (let i = 0; i < ids.length; i += 1) previewInFlight.delete(ids[i]!);
        if (isStale()) return;
        if (!res?.ok) {
          if (res?.error === 'node:sqlite unavailable') previewsDisabled = true;
          return;
        }
        const doneAtMs = Date.now();
        let changed = false;
        const map = res.previews || {};
        for (let i = 0; i < toFetch.length; i += 1) {
          const it = toFetch[i]!;
          const fresh = map[it.id];
          const prev = previewCache.get(it.id);
          if (fresh) {
            if (!prev || prev.text !== fresh.text || prev.hasError !== fresh.hasError || prev.sig !== fresh.sig) {
              changed = true;
            }
            cachePreview(it.id, { ...fresh, modSec: it.modSec, fetchedAtMs: doneAtMs });
          } else {
            cachePreview(it.id, {
              text: prev?.text || '',
              hasError: prev?.hasError || false,
              sig: prev?.sig || '',
              modSec: it.modSec,
              fetchedAtMs: doneAtMs,
            });
          }
        }
        if (changed && (flyoutOpen || overlayOpen)) {
          scheduleRender();
        }
      })
      .catch(() => {
        for (let i = 0; i < ids.length; i += 1) previewInFlight.delete(ids[i]!);
      });
  };

  const markConversationRead = (cid: string, modSec: number): void => {
    if (!cid) return;
    // Anchor on modSec + 1 when available so local-vs-server clock skew never swallows upcoming replies.
    const readSec = modSec > 0 ? Math.ceil(modSec) + 1 : Math.floor(Date.now() / 1000);
    localReadTimes[cid] = Math.max(Number(localReadTimes[cid] || 0), readSec);
    localReadTimes = pruneTimestampMap(localReadTimes, MAX_READ_ENTRIES);
    writeNumMapStorage(READ_TIMES_KEY, localReadTimes);
    if (Object.prototype.hasOwnProperty.call(manualUnreadMap, cid)) {
      delete manualUnreadMap[cid];
      writeNumMapStorage(MANUAL_UNREAD_KEY, manualUnreadMap);
    }
  };

  const toggleUnreadInPlace = (cid: string, isCurrentlyUnread: boolean, modSec: number): void => {
    if (!cid) return;
    if (isCurrentlyUnread) {
      markConversationRead(cid, modSec);
    } else {
      manualUnreadMap[cid] = Date.now();
      manualUnreadMap = pruneTimestampMap(manualUnreadMap, MAX_MANUAL_UNREAD_ENTRIES);
      writeNumMapStorage(MANUAL_UNREAD_KEY, manualUnreadMap);
    }
    lastMetricsSig = '';
    lastFlyoutSig = '';
    lastOverlaySig = '';
    scheduleRender();
  };

  const markAllUnreadAsRead = (): void => {
    let touched = false;
    for (let i = 0; i < lastItems.length; i += 1) {
      const it = lastItems[i]!;
      if (it.status === 'unread') {
        markConversationRead(it.id, it.modSec);
        touched = true;
      }
    }
    if (touched) {
      lastMetricsSig = '';
      lastFlyoutSig = '';
      lastOverlaySig = '';
      scheduleRender();
    }
  };

  const notifyConversationNavigated = (): void => {
    try {
      window.dispatchEvent(new CustomEvent('agt:navigate-conversation'));
    } catch {
      // Ignore event dispatch errors in minimal test environments.
    }
  };

  const navigateToConversation = (cid: string, modSec: number): void => {
    if (isStale() || !cid) return;
    markConversationRead(cid, modSec);
    closeFlyout();

    if (!router) {
      const extras = findHostExtras();
      router = extras.router;
      if (!pms) pms = extras.pms;
    }

    if (router?.navigate) {
      try {
        router.navigate({ to: '/c/$cascadeId', params: { cascadeId: cid } });
        notifyConversationNavigated();
        lastMetricsSig = '';
        lastOverlaySig = '';
        scheduleRender();
        return;
      } catch {
        // Fall through to native row click or history navigation.
      }
    }

    try {
      const safeId = typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(cid) : cid;
      const row = document.querySelector<HTMLElement>(
        `[data-testid="conversation-row-sidebar"][data-cascade-id="${safeId}"] a[href]`
      );
      if (row) {
        row.click();
        notifyConversationNavigated();
        scheduleRender();
        return;
      }
    } catch {
      // Fall through to History API.
    }

    try {
      window.history.pushState({}, '', `/c/${encodeURIComponent(cid)}`);
      window.dispatchEvent(new PopStateEvent('popstate'));
      notifyConversationNavigated();
    } catch {
      // Ignore navigation fallback errors.
    }
    scheduleRender();
  };

  const isSidebarCollapsed = (): boolean => {
    try {
      const st = store?.getState?.() as { sideBar?: { isOpen?: boolean } } | null | undefined;
      if (typeof st?.sideBar?.isOpen === 'boolean') return !st.sideBar.isOpen;
    } catch {
      // Fall through to bounding rect check.
    }
    const listEl = document.querySelector<HTMLElement>(SELECTORS.sidebarList);
    if (!listEl) return true;
    const rect = listEl.getBoundingClientRect();
    return rect.width < 80 || rect.right <= 8;
  };

  const expandSidebarIfCollapsed = (): boolean => {
    if (!isSidebarCollapsed()) return false;
    const toggleBtn = document.querySelector<HTMLButtonElement>('[data-testid="sidebar-toggle"]');
    if (toggleBtn) {
      toggleBtn.click();
      return true;
    }
    return false;
  };

  const syncNavButtonState = (): void => {
    if (!navBtn) return;
    navBtn.setAttribute('data-active', String(overlayOpen));
    navBtn.classList.toggle('is-hover-open', flyoutOpen && !overlayOpen);
    navBtn.setAttribute('aria-expanded', flyoutOpen || overlayOpen ? 'true' : 'false');
  };

  const positionFlyout = (): void => {
    if (!flyoutEl || !navBtn) return;
    const btnRect = navBtn.getBoundingClientRect();
    const sidebarSel = '[role="navigation"], aside, [data-testid="sidebar-split"] > div:first-child';
    const listEl = document.querySelector<HTMLElement>(SELECTORS.sidebarList);
    const sidebarEl = navBtn.closest<HTMLElement>(sidebarSel) ?? listEl?.closest<HTMLElement>(sidebarSel) ?? navBtn.parentElement;
    const listRect = listEl?.getBoundingClientRect();
    const sidebarRight = Math.max(
      btnRect.right,
      sidebarEl ? sidebarEl.getBoundingClientRect().right : 0,
      listRect && listRect.width > 80 ? listRect.right : 0
    );

    const vw = window.innerWidth || 1200;
    const vh = window.innerHeight || 800;

    const cardWidth = Math.min(376, Math.max(280, vw - 24));
    flyoutEl.style.width = `${cardWidth}px`;

    // Anchor cleanly along the sidebar right edge, vertically aligned with the nav row.
    let left = Math.round(sidebarRight + 8);
    if (left + cardWidth > vw - 12) {
      left = Math.max(12, vw - cardWidth - 12);
    }
    left = Math.max(10, left);

    const bridgeW = Math.max(20, Math.min(48, Math.ceil(left - btnRect.right) + 6));
    flyoutEl.style.setProperty('--agt-act-bridge-w', `${bridgeW}px`);

    const top = Math.max(12, Math.min(vh - 240, Math.round(btnRect.top - 10)));
    flyoutEl.style.left = `${left}px`;
    flyoutEl.style.top = `${top}px`;
    flyoutEl.style.maxHeight = `${Math.max(220, vh - top - 16)}px`;
  };

  const closeFlyout = (): void => {
    clearHoverTimers();
    if (!flyoutOpen) return;
    flyoutOpen = false;
    flyoutPinned = false;
    if (flyoutEl) {
      flyoutEl.classList.remove('is-open');
      flyoutEl.setAttribute('aria-hidden', 'true');
      flyoutEl.inert = true;
    }
    syncNavButtonState();
    syncTickLifecycle();
  };

  const openFlyout = (pin = false): void => {
    if (isStale() || overlayOpen || isModalBlocking()) return;
    clearHoverTimers();
    if (!ensureFlyoutEl()) return;
    flyoutOpen = true;
    flyoutPinned = pin;
    notifyOverlayOpen('hover-card');
    positionFlyout();
    renderFlyoutContent(true);
    flyoutEl!.inert = false;
    flyoutEl!.removeAttribute('aria-hidden');
    flyoutEl!.classList.add('is-open');
    syncNavButtonState();
    syncTickLifecycle();
    requestPreviewsFor(lastItems.filter((it) => it.status !== 'idle'));
  };

  const scheduleOpenFlyout = (): void => {
    if (isStale() || overlayOpen || flyoutOpen || isModalBlocking()) return;
    clearHoverTimers();
    hoverOpenTimer = setTimeout(() => {
      hoverOpenTimer = null;
      openFlyout(false);
    }, HOVER_OPEN_DELAY_MS);
  };

  const scheduleCloseFlyout = (): void => {
    if (flyoutPinned) return;
    clearHoverTimers();
    hoverCloseTimer = setTimeout(() => {
      hoverCloseTimer = null;
      closeFlyout();
    }, HOVER_CLOSE_DELAY_MS);
  };

  const scheduleOverlayMountRetry = (attempt = 0): void => {
    clearExpandRetryTimer();
    if (isStale() || !overlayOpen || attempt >= MAX_EXPAND_RETRIES) return;
    expandRetryTimer = setTimeout(() => {
      expandRetryTimer = null;
      if (isStale() || !overlayOpen) return;
      const mounted = ensureOverlayEl();
      lastOverlaySig = '';
      renderNow();
      if (!mounted || isSidebarCollapsed()) {
        scheduleOverlayMountRetry(attempt + 1);
      }
    }, EXPAND_RETRY_MS);
  };

  const setOverlayOpen = (nextOpen: boolean): void => {
    if (isStale()) return;
    if (nextOpen && overlayOpen && isSidebarCollapsed()) {
      expandSidebarIfCollapsed();
      scheduleOverlayMountRetry(0);
      scheduleRender();
      return;
    }
    if (nextOpen === overlayOpen) return;
    overlayOpen = nextOpen;
    clearExpandRetryTimer();
    if (overlayOpen) {
      closeFlyout();
      overlayLimit = OVERLAY_PAGE_STEP;
      const expanded = expandSidebarIfCollapsed();
      const mounted = ensureOverlayEl();
      if (expanded || !mounted) {
        scheduleOverlayMountRetry(0);
      }
    } else {
      overlayHostParent?.removeAttribute(ACTIVITY_OPEN_ATTR);
      overlayEl?.parentElement?.removeAttribute(ACTIVITY_OPEN_ATTR);
    }
    syncNavButtonState();
    lastOverlaySig = '';
    renderNow();
    syncTickLifecycle();
  };

  const formatMetricCol = (it: ActivityConversationItem, nowMs: number): string => {
    if (it.status === 'waiting') return strings.statusWaiting;
    if (it.status === 'error') return strings.statusError;
    if (it.status === 'running') {
      return it.runStartMs ? formatElapsedClock(Math.max(0, nowMs - it.runStartMs)) : strings.statusRunning;
    }
    if (it.status === 'unread') {
      return it.completedDurationMs !== null && it.completedDurationMs >= 1_000
        ? formatElapsedClock(it.completedDurationMs)
        : formatRelativeAge(it.recencyMs, nowMs, locale) || strings.statusUnread;
    }
    return formatRelativeAge(it.recencyMs, nowMs, locale);
  };

  const fallbackMetaLine = (it: ActivityConversationItem): string => {
    if (it.previewText) return it.previewText;
    if (it.status === 'waiting') return strings.fallbackWaitingMeta;
    if (it.status === 'error') return strings.fallbackErrorMeta;
    if (it.status === 'running') {
      if (it.hasRunningSubagents) return strings.fallbackSubagentMeta;
      if (it.backgroundTaskCount > 0) return strings.fallbackBgTaskMeta(it.backgroundTaskCount);
      return strings.fallbackRunningMeta;
    }
    if (it.status === 'unread') return strings.fallbackUnreadMeta;
    return '';
  };

  const renderTaskRowHtml = (
    it: ActivityConversationItem,
    nowMs: number,
    narrowMode: boolean
  ): string => {
    const canMarkRead = it.status === 'unread' || it.status === 'error';
    const canToggleRead = canMarkRead || (narrowMode && it.status === 'idle');
    const metric = formatMetricCol(it, nowMs);
    const timerAttr =
      it.status === 'running' && it.runStartMs ? ` data-agt-act-timer="${escHtml(it.id)}"` : '';
    const subText = fallbackMetaLine(it);

    const middleHtml = narrowMode
      ? `<div class="agt-act-title">${escHtml(it.title)}</div>` +
        `<div class="agt-act-meta"><span class="agt-act-proj">${escHtml(it.projectLabel)}</span></div>` +
        (subText ? `<div class="agt-act-preview">${escHtml(subText)}</div>` : '')
      : `<div class="agt-act-title">${escHtml(it.title)}</div>` +
        `<div class="agt-act-meta"><span class="agt-act-proj">${escHtml(it.projectLabel)}</span>` +
        (subText
          ? `<span class="agt-act-sep" aria-hidden="true">/</span><span class="agt-act-sub agt-act-preview">${escHtml(subText)}</span>`
          : '') +
        `</div>`;

    const quickActHtml = canToggleRead
      ? `<button type="button" class="agt-act-quick-btn" data-agt-act-read="${escHtml(it.id)}" data-agt-act-unread="${canMarkRead ? '1' : '0'}" data-agt-act-mod="${it.modSec}" title="${escHtml(canMarkRead ? strings.markRead : strings.markUnread)}">${
          canMarkRead ? SVG_ICONS.check : ''
        }<span>${escHtml(canMarkRead ? strings.markRead : strings.markUnread)}</span></button>`
      : '';

    return (
      `<div class="agt-act-row${it.isSelected ? ' is-current' : ''}${canToggleRead ? ' has-quick-act' : ''}" role="button" tabindex="0" data-agt-act-open="${escHtml(it.id)}" data-agt-act-mod="${it.modSec}">` +
      `<div class="agt-act-col-glyph"><span class="agt-act-glyph is-${it.status}">${SVG_ICONS[it.status]}</span></div>` +
      `<div class="agt-act-col-main">${middleHtml}</div>` +
      `<div class="agt-act-col-right"><span class="agt-act-metric is-${it.status}"${timerAttr}>${escHtml(metric)}</span>${quickActHtml}</div>` +
      `</div>`
    );
  };

  const renderNavBtn = (items: readonly ActivityConversationItem[]): void => {
    if (!navBtn || !navBtn.isConnected || !navMetricsEl) return;
    syncNavButtonState();
    const c = countActivityBuckets(items);
    const sig = `${c.urgent}|${c.running}|${c.unread}`;
    if (sig === lastMetricsSig) return;
    lastMetricsSig = sig;

    if (c.all === 0) {
      navMetricsEl.innerHTML = `<span class="agt-act-nav-idle">${escHtml(strings.idleLabel)}</span>`;
      return;
    }

    const parts: string[] = [];
    if (c.urgent > 0) {
      parts.push(
        `<span class="agt-act-nav-seg is-urgent"><span class="agt-act-nav-dot" aria-hidden="true"></span><span>${c.urgent}</span></span>`
      );
    }
    if (c.running > 0) {
      parts.push(
        `<span class="agt-act-nav-seg is-running">${SVG_ICONS.running}<span>${c.running}</span></span>`
      );
    }
    if (c.unread > 0) {
      parts.push(
        `<span class="agt-act-nav-seg is-unread"><span class="agt-act-nav-dot" aria-hidden="true"></span><span>${c.unread}</span></span>`
      );
    }
    navMetricsEl.innerHTML = parts.join('');
  };

  const renderFlyoutContent = (force = false): void => {
    if (!flyoutEl || (!flyoutOpen && !force)) return;
    const active = sortActivityItems(lastItems.filter((it) => it.status !== 'idle'));
    const c = countActivityBuckets(active);
    if (flyoutTab !== 'all' && c[flyoutTab] === 0) {
      flyoutTab = 'all';
    }

    const sigParts: Array<string | number> = [flyoutTab, c.all, c.urgent, c.running, c.unread];
    for (let i = 0; i < active.length; i += 1) {
      const it = active[i]!;
      sigParts.push(`${it.id}:${it.status}:${it.isSelected ? 1 : 0}:${it.title}:${it.projectLabel}:${it.previewText}`);
    }
    const nextSig = sigParts.join('\x1f');
    if (!force && nextSig === lastFlyoutSig) return;
    lastFlyoutSig = nextSig;

    if (flyoutOpen) {
      requestPreviewsFor(active);
    }

    const nowMs = Date.now();
    const tabs: Array<{ id: ActivityFlyoutTab; label: string; count: number }> = [
      { id: 'all', label: strings.tabAll, count: c.all },
      { id: 'urgent', label: strings.tabUrgent, count: c.urgent },
      { id: 'running', label: strings.tabRunning, count: c.running },
      { id: 'unread', label: strings.tabUnread, count: c.unread },
    ];
    const tabsHtml = tabs
      .map(
        (t) =>
          `<button type="button" class="agt-act-tab${flyoutTab === t.id ? ' is-active' : ''}" data-agt-act-tab="${t.id}">` +
          `<span>${escHtml(t.label)}</span><span class="agt-act-tab-num">${t.count}</span></button>`
      )
      .join('');

    let bodyHtml = '';
    if (c.all === 0) {
      bodyHtml =
        `<div class="agt-act-empty">` +
        `<div class="agt-act-empty-ico">${SVG_ICONS.check}</div>` +
        `<div class="agt-act-empty-title">${escHtml(strings.emptyTitle)}</div>` +
        `<div class="agt-act-empty-desc">${escHtml(strings.emptyDesc)}</div>` +
        `</div>`;
    } else {
      const groups: Array<{ key: Exclude<ActivityFlyoutTab, 'all'>; label: string; items: ActivityConversationItem[] }> = [
        { key: 'urgent', label: strings.groupUrgent, items: active.filter((s) => s.status === 'waiting' || s.status === 'error') },
        { key: 'running', label: strings.groupRunning, items: active.filter((s) => s.status === 'running') },
        { key: 'unread', label: strings.groupUnread, items: active.filter((s) => s.status === 'unread') },
      ];
      const sections: string[] = [];
      for (let g = 0; g < groups.length; g += 1) {
        const grp = groups[g]!;
        if (flyoutTab !== 'all' && flyoutTab !== grp.key) continue;
        if (grp.items.length === 0) continue;
        if (flyoutTab === 'all') {
          sections.push(
            `<div class="agt-act-grp-head"><span>${escHtml(grp.label)}</span><span class="agt-act-grp-cnt">${grp.items.length}</span></div>`
          );
        }
        for (let j = 0; j < grp.items.length; j += 1) {
          sections.push(renderTaskRowHtml(grp.items[j]!, nowMs, false));
        }
      }
      bodyHtml = sections.join('');
    }

    const prevScrollTop = flyoutEl.querySelector<HTMLElement>('.agt-act-body')?.scrollTop ?? 0;
    flyoutEl.innerHTML =
      `<div class="agt-act-fly-head">` +
      `<div class="agt-act-fly-title-wrap"><span class="agt-act-fly-title">${escHtml(strings.title)}</span><span class="agt-act-fly-total">${escHtml(strings.itemCount(c.all))}</span></div>` +
      `<div class="agt-act-fly-actions">` +
      (c.unread > 0
        ? `<button type="button" class="agt-act-head-btn" data-agt-act-mark-all="1">${escHtml(strings.markAllRead)}</button>`
        : '') +
      `<button type="button" class="agt-act-head-btn" data-agt-act-timeline="1"><span>${escHtml(strings.timelineBtn)}</span>${SVG_ICONS.chevronRight}</button>` +
      `</div>` +
      `</div>` +
      `<div class="agt-act-tabs">${tabsHtml}</div>` +
      `<div class="agt-act-body">${bodyHtml}</div>` +
      `<div class="agt-act-foot"><span>${escHtml(strings.footerHint)}</span><kbd class="agt-act-kbd">${escHtml(shortcutLabel)}</kbd></div>`;
    const nextBody = flyoutEl.querySelector<HTMLElement>('.agt-act-body');
    if (nextBody && prevScrollTop > 0) {
      nextBody.scrollTop = prevScrollTop;
    }
  };

  const renderOverlayContent = (force = false): void => {
    if (!overlayOpen) return;
    const panel = ensureOverlayEl();
    if (!panel || !overlayHostParent) return;
    overlayHostParent.setAttribute(ACTIVITY_OPEN_ATTR, 'true');

    const filtered = lastItems.filter((it) => {
      if (overlayFilter === 'attention') {
        return it.status === 'waiting' || it.status === 'error' || it.status === 'unread';
      }
      if (overlayFilter === 'running') return it.status === 'running';
      return true;
    });
    const grouped = groupActivityTimeline(filtered);
    const hasUnread = lastItems.some((it) => it.status === 'unread');

    const visiblePool: ActivityConversationItem[] = [];
    const takeSlice = (arr: readonly ActivityConversationItem[]): ActivityConversationItem[] => {
      const rem = overlayLimit - visiblePool.length;
      if (rem <= 0) return [];
      const slice = arr.length <= rem ? arr.slice() : arr.slice(0, rem);
      for (let i = 0; i < slice.length; i += 1) visiblePool.push(slice[i]!);
      return slice;
    };

    const sPriority = takeSlice(grouped.priority);
    const sToday = takeSlice(grouped.today);
    const sYesterday = takeSlice(grouped.yesterday);
    const sEarlier = takeSlice(grouped.earlier);
    const remaining = Math.max(0, filtered.length - visiblePool.length);

    const sigParts: Array<string | number> = [overlayFilter, overlayLimit, hasUnread ? 1 : 0, remaining];
    for (let i = 0; i < visiblePool.length; i += 1) {
      const it = visiblePool[i]!;
      sigParts.push(`${it.id}:${it.status}:${it.isSelected ? 1 : 0}:${it.title}:${it.projectLabel}:${it.previewText}`);
    }
    const nextSig = sigParts.join('\x1f');
    if (!force && nextSig === lastOverlaySig) return;
    lastOverlaySig = nextSig;

    requestPreviewsFor(visiblePool);

    const nowMs = Date.now();
    const filterDefs: Array<{ id: ActivityOverlayFilter; label: string }> = [
      { id: 'all', label: strings.filterAll },
      { id: 'attention', label: strings.filterAttention },
      { id: 'running', label: strings.filterRunning },
    ];
    const filterHtml = filterDefs
      .map(
        (f) =>
          `<button type="button" class="agt-act-tab${overlayFilter === f.id ? ' is-active' : ''}" data-agt-act-ov-filter="${f.id}">${escHtml(f.label)}</button>`
      )
      .join('');

    const sections: string[] = [];
    const appendSec = (label: string, arr: readonly ActivityConversationItem[]): void => {
      if (arr.length === 0) return;
      sections.push(
        `<div class="agt-act-grp-head"><span>${escHtml(label)}</span><span class="agt-act-grp-cnt">${arr.length}</span></div>`
      );
      for (let i = 0; i < arr.length; i += 1) {
        sections.push(renderTaskRowHtml(arr[i]!, nowMs, true));
      }
    };

    appendSec(strings.groupPriority, sPriority);
    appendSec(strings.groupToday, sToday);
    appendSec(strings.groupYesterday, sYesterday);
    appendSec(strings.groupEarlier, sEarlier);

    if (sections.length === 0) {
      sections.push(
        `<div class="agt-act-empty"><div class="agt-act-empty-desc">${escHtml(strings.emptyFiltered)}</div></div>`
      );
    } else if (remaining > 0) {
      sections.push(
        `<button type="button" class="agt-act-more-btn" data-agt-act-more="1">${escHtml(strings.showMore(remaining))}</button>`
      );
    }

    const prevScrollTop = panel.querySelector<HTMLElement>('.agt-act-body')?.scrollTop ?? 0;
    panel.innerHTML =
      `<div class="agt-act-ov-head">` +
      `<div class="agt-act-ov-filters">${filterHtml}</div>` +
      `<div class="agt-act-ov-actions">` +
      (hasUnread
        ? `<button type="button" class="agt-act-head-btn" data-agt-act-mark-all="1" title="${escHtml(strings.markAllRead)}">${escHtml(strings.markAllRead)}</button>`
        : '') +
      `<button type="button" class="agt-act-icon-btn" data-agt-act-close="1" title="${escHtml(strings.closeLabel)}" aria-label="${escHtml(strings.closeLabel)}">${SVG_ICONS.close}</button>` +
      `</div>` +
      `</div>` +
      `<div class="agt-act-body">${sections.join('')}</div>`;
    const nextBody = panel.querySelector<HTMLElement>('.agt-act-body');
    if (nextBody && prevScrollTop > 0) {
      nextBody.scrollTop = prevScrollTop;
    }
  };

  const handleListActionClick = (ev: MouseEvent): void => {
    const rawTarget = ev.target;
    const target =
      rawTarget instanceof Element
        ? rawTarget
        : rawTarget instanceof Node
          ? rawTarget.parentElement
          : null;
    if (!target) return;

    const tabBtn = target.closest<HTMLElement>('[data-agt-act-tab]');
    if (tabBtn) {
      ev.preventDefault();
      ev.stopPropagation();
      const next = tabBtn.getAttribute('data-agt-act-tab') as ActivityFlyoutTab | null;
      if (next && next !== flyoutTab) {
        flyoutTab = next;
        renderFlyoutContent(true);
      }
      return;
    }

    const ovFilterBtn = target.closest<HTMLElement>('[data-agt-act-ov-filter]');
    if (ovFilterBtn) {
      ev.preventDefault();
      ev.stopPropagation();
      const next = ovFilterBtn.getAttribute('data-agt-act-ov-filter') as ActivityOverlayFilter | null;
      if (next && next !== overlayFilter) {
        overlayFilter = next;
        overlayLimit = OVERLAY_PAGE_STEP;
        renderOverlayContent(true);
      }
      return;
    }

    if (target.closest('[data-agt-act-timeline]')) {
      ev.preventDefault();
      ev.stopPropagation();
      setOverlayOpen(true);
      return;
    }

    if (target.closest('[data-agt-act-close]')) {
      ev.preventDefault();
      ev.stopPropagation();
      setOverlayOpen(false);
      return;
    }

    if (target.closest('[data-agt-act-mark-all]')) {
      ev.preventDefault();
      ev.stopPropagation();
      markAllUnreadAsRead();
      return;
    }

    if (target.closest('[data-agt-act-more]')) {
      ev.preventDefault();
      ev.stopPropagation();
      overlayLimit += OVERLAY_PAGE_STEP;
      renderOverlayContent(true);
      return;
    }

    const readBtn = target.closest<HTMLElement>('[data-agt-act-read]');
    if (readBtn) {
      ev.preventDefault();
      ev.stopPropagation();
      const cid = readBtn.getAttribute('data-agt-act-read') || '';
      const isUnread = readBtn.getAttribute('data-agt-act-unread') === '1';
      const modSec = Number(readBtn.getAttribute('data-agt-act-mod') || 0);
      toggleUnreadInPlace(cid, isUnread, modSec);
      return;
    }

    const row = target.closest<HTMLElement>('[data-agt-act-open]');
    if (row) {
      ev.preventDefault();
      ev.stopPropagation();
      const cid = row.getAttribute('data-agt-act-open') || '';
      const modSec = Number(row.getAttribute('data-agt-act-mod') || 0);
      navigateToConversation(cid, modSec);
    }
  };

  const handleRowKeydown = (ev: KeyboardEvent): void => {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target || target.tagName.toUpperCase() === 'BUTTON') return;
    const row = target.closest<HTMLElement>('[data-agt-act-open]');
    if (!row) return;
    ev.preventDefault();
    const cid = row.getAttribute('data-agt-act-open') || '';
    const modSec = Number(row.getAttribute('data-agt-act-mod') || 0);
    navigateToConversation(cid, modSec);
  };

  const syncNavGeometryFromSibling = (navContainer: HTMLElement, btn: HTMLButtonElement): void => {
    try {
      if (btn === lastSyncedNavBtn && lastSyncedNavSibling && lastSyncedNavSibling.isConnected) {
        return;
      }
      const sibling =
        navContainer.querySelector<HTMLElement>('[data-testid="automations-button"]') ??
        navContainer.querySelector<HTMLElement>('a[href*="/customizations"]') ??
        navContainer.querySelector<HTMLElement>('[data-testid="plugins-button"]');
      if (!sibling || sibling === btn) return;
      if (sibling === lastSyncedNavSibling && btn === lastSyncedNavBtn) return;
      const cs = window.getComputedStyle(sibling);
      if (cs.padding) btn.style.setProperty('--agt-act-nav-pad', cs.padding);
      if (cs.gap) btn.style.setProperty('--agt-act-nav-gap', cs.gap);
      if (cs.borderRadius) btn.style.setProperty('--agt-act-nav-radius', cs.borderRadius);
      if (cs.fontWeight) btn.style.setProperty('--agt-act-nav-weight', cs.fontWeight);
      lastSyncedNavSibling = sibling;
      lastSyncedNavBtn = btn;
    } catch {
      // Fall back cleanly to CSS host-matched defaults.
    }
  };

  const placeNavButton = (navContainer: HTMLElement, btn: HTMLButtonElement): void => {
    const perfBtn = navContainer.querySelector<HTMLElement>(`#${PERF_NAV_BTN_ID}`);
    const anchor =
      perfBtn && perfBtn.parentElement === navContainer
        ? perfBtn
        : navContainer.querySelector<HTMLElement>(`#${MONITOR_NAV_BTN_ID}`);
    if (anchor && anchor.parentElement === navContainer) {
      if (anchor.nextSibling !== btn) {
        try {
          navContainer.insertBefore(btn, anchor.nextSibling);
        } catch {
          // Ignore transient host DOM reconciliation errors.
        }
      }
      return;
    }
    if (btn.parentElement !== navContainer) {
      try {
        navContainer.appendChild(btn);
      } catch {
        // Ignore transient host DOM reconciliation errors.
      }
    }
  };

  const isNavButtonOrderWrong = (): boolean => {
    if (!navBtn || !navBtn.isConnected) return true;
    const prevId = navBtn.previousElementSibling?.id || '';
    if (prevId === PERF_NAV_BTN_ID) return false;
    const navContainer = navBtn.parentElement;
    if (!navContainer) return true;
    const perfBtn = navContainer.querySelector<HTMLElement>(`#${PERF_NAV_BTN_ID}`);
    if (perfBtn && perfBtn.parentElement === navContainer) {
      return perfBtn.nextElementSibling !== navBtn;
    }
    if (prevId === MONITOR_NAV_BTN_ID) return false;
    const monitorBtn = navContainer.querySelector<HTMLElement>(`#${MONITOR_NAV_BTN_ID}`);
    if (monitorBtn && monitorBtn.parentElement === navContainer) {
      return monitorBtn.nextElementSibling !== navBtn;
    }
    return false;
  };

  const ensureNavBtn = (): HTMLButtonElement | null => {
    const navContainer = document.querySelector<HTMLElement>(SIDEBAR_NAV_SELECTOR);
    if (!navContainer) return null;

    if (!navBtn) {
      const stale = document.getElementById(ACTIVITY_NAV_BTN_ID);
      if (stale) stale.remove();

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = ACTIVITY_NAV_BTN_ID;
      btn.className = 'agt-act-nav-btn';
      btn.setAttribute('data-agt-i18n-ignore', 'true');
      btn.setAttribute('aria-label', strings.title);
      btn.setAttribute('aria-expanded', 'false');
      btn.setAttribute('data-active', String(overlayOpen));
      btn.title = strings.pillTooltip(shortcutLabel);
      btn.innerHTML =
        `<span class="agt-act-nav-ico">${SVG_ICONS.radar}</span>` +
        `<span class="agt-act-nav-label">${escHtml(strings.title)}</span>` +
        `<span class="agt-act-nav-metrics"><span class="agt-act-nav-idle">${escHtml(strings.idleLabel)}</span></span>` +
        `<span class="agt-act-nav-chev" aria-hidden="true">${SVG_ICONS.chevronRight}</span>`;
      btn.addEventListener('pointerenter', scheduleOpenFlyout);
      btn.addEventListener('pointerleave', scheduleCloseFlyout);
      btn.addEventListener('click', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        setOverlayOpen(!overlayOpen);
      });
      navBtn = btn;
      navMetricsEl = btn.querySelector<HTMLSpanElement>('.agt-act-nav-metrics');
      lastMetricsSig = '';
    }

    placeNavButton(navContainer, navBtn);
    syncNavGeometryFromSibling(navContainer, navBtn);
    syncNavButtonState();
    return navBtn;
  };

  const ensureFlyoutEl = (): HTMLDivElement | null => {
    if (flyoutEl && flyoutEl.isConnected) return flyoutEl;
    if (!document.body) return null;
    const el = document.createElement('div');
    el.id = ACTIVITY_FLYOUT_ID;
    el.className = 'agt-act-flyout';
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', strings.title);
    el.setAttribute('aria-hidden', 'true');
    el.setAttribute('data-agt-i18n-ignore', 'true');
    el.inert = true;
    el.addEventListener('pointerenter', clearHoverTimers);
    el.addEventListener('pointerleave', scheduleCloseFlyout);
    el.addEventListener('click', handleListActionClick);
    el.addEventListener('keydown', handleRowKeydown);
    document.body.appendChild(el);
    flyoutEl = el;
    return el;
  };

  const ensureOverlayEl = (): HTMLDivElement | null => {
    const listEl = document.querySelector<HTMLElement>(SELECTORS.sidebarList);
    const parent = listEl?.parentElement;
    if (!listEl || !parent) return null;

    if (overlayHostParent && overlayHostParent !== parent) {
      overlayHostParent.removeAttribute(ACTIVITY_OPEN_ATTR);
    }
    overlayHostParent = parent;

    if (!overlayEl) {
      const panel = document.createElement('div');
      panel.id = ACTIVITY_OVERLAY_ID;
      panel.className = 'agt-act-overlay';
      panel.setAttribute('role', 'region');
      panel.setAttribute('aria-label', strings.timelineBtn);
      panel.setAttribute('data-agt-i18n-ignore', 'true');
      panel.addEventListener('click', handleListActionClick);
      panel.addEventListener('keydown', handleRowKeydown);
      overlayEl = panel;
    }

    if (overlayEl.parentElement !== parent) {
      try {
        parent.insertBefore(overlayEl, listEl);
      } catch {
        return null;
      }
    }
    return overlayEl;
  };

  const syncServerUnreadReversals = (snapshot: ReadonlyMap<string, boolean>): void => {
    let readDirty = false;
    let manualDirty = false;
    for (const [cid, curSrvUnread] of snapshot) {
      if (prevServerUnread.has(cid)) {
        const prev = prevServerUnread.get(cid);
        if (!prev && curSrvUnread && Object.prototype.hasOwnProperty.call(localReadTimes, cid)) {
          delete localReadTimes[cid];
          readDirty = true;
        } else if (prev && !curSrvUnread && Object.prototype.hasOwnProperty.call(manualUnreadMap, cid)) {
          delete manualUnreadMap[cid];
          manualDirty = true;
        }
      }
      prevServerUnread.set(cid, curSrvUnread);
    }
    if (prevServerUnread.size > snapshot.size + 16) {
      for (const cid of prevServerUnread.keys()) {
        if (!snapshot.has(cid)) prevServerUnread.delete(cid);
      }
    }
    if (readDirty) writeNumMapStorage(READ_TIMES_KEY, localReadTimes);
    if (manualDirty) writeNumMapStorage(MANUAL_UNREAD_KEY, manualUnreadMap);
  };

  let lastExtrasMissAt = 0;

  const collectAndRender = (): void => {
    if (isStale() || document.hidden) return;
    ensureNavBtn();

    if (!store) {
      tryBootstrapStore();
    }
    if (!pms && Date.now() - lastExtrasMissAt >= 2_000) {
      const extras = findHostExtras();
      if (extras.pms) pms = extras.pms;
      else lastExtrasMissAt = Date.now();
      if (!router && extras.router) router = extras.router;
    }

    let state: Record<string, unknown> | null | undefined;
    try {
      state = store?.getState?.();
    } catch {
      state = null;
    }

    if (state) {
      const selectedCid =
        (state.conversation as { convoState?: { cascadeId?: string } } | undefined)?.convoState?.cascadeId ||
        getActiveConversationId() ||
        '';
      const extracted = extractActivityConversations({
        storeState: state,
        projectNameMap: readPmsProjectNames(pms),
        selectedCascadeId: selectedCid,
        localReadTimes,
        manualUnreadMap,
        previews: previewCache,
        getSidebarTiming: opts.getSidebarTiming,
        locale,
      });
      syncServerUnreadReversals(extracted.serverUnreadSnapshot);
      lastItems = extracted.items;
    }

    renderNavBtn(lastItems);
    if (flyoutOpen) {
      renderFlyoutContent(false);
    }
    if (overlayOpen) {
      renderOverlayContent(false);
    }
    syncTickLifecycle();
  };

  const renderNow = (): void => {
    if (renderRafId !== null) {
      cancelAnimationFrame(renderRafId);
      renderRafId = null;
    }
    collectAndRender();
  };

  const scheduleRender = (): void => {
    if (isStale() || renderRafId !== null) return;
    renderRafId = requestAnimationFrame(() => {
      renderRafId = null;
      collectAndRender();
    });
  };

  const tryBootstrapStore = (): void => {
    if (isStale() || store) return;
    const found = findHostReduxStore();
    if (!found) return;
    store = found;
    if (bootstrapTimer !== null) {
      clearInterval(bootstrapTimer);
      bootstrapTimer = null;
    }
    try {
      lastSliceRefs = readSliceRefs(store.getState());
    } catch {
      lastSliceRefs = null;
    }
    if (typeof store.subscribe === 'function') {
      try {
        storeUnsub = store.subscribe(() => {
          if (isStale() || !store) return;
          try {
            const nextRefs = readSliceRefs(store.getState());
            if (
              lastSliceRefs &&
              nextRefs &&
              nextRefs.trajectorySummaries === lastSliceRefs.trajectorySummaries &&
              nextRefs.localLastViewedTimes === lastSliceRefs.localLastViewedTimes &&
              nextRefs.selectedCascadeId === lastSliceRefs.selectedCascadeId &&
              nextRefs.sidebarProjects === lastSliceRefs.sidebarProjects &&
              nextRefs.sidebarIsOpen === lastSliceRefs.sidebarIsOpen
            ) {
              return;
            }
            lastSliceRefs = nextRefs;
          } catch {
            // Proceed to render on transient state read error.
          }
          scheduleRender();
        });
      } catch {
        storeUnsub = null;
      }
    }
    scheduleRender();
  };

  const onDocumentClick = (ev: MouseEvent): void => {
    if (!flyoutOpen) return;
    const target = ev.target instanceof Node ? ev.target : null;
    if (!target) return;
    if (flyoutEl?.contains(target) || navBtn?.contains(target)) return;
    closeFlyout();
  };

  const onWindowKeydown = (ev: KeyboardEvent): void => {
    if (isStale() || ev.isComposing) return;
    if (ev.key === 'Escape') {
      if (flyoutOpen) {
        ev.preventDefault();
        closeFlyout();
        return;
      }
      if (overlayOpen && !isEditableFocus(ev.target) && !isForegroundLayerOpen()) {
        ev.preventDefault();
        setOverlayOpen(false);
      }
      return;
    }
    if (isToggleActivityShortcut(ev, isMac)) {
      if (isModalBlocking()) return;
      ev.preventDefault();
      ev.stopPropagation();
      setOverlayOpen(overlayOpen && isSidebarCollapsed() ? true : !overlayOpen);
    }
  };

  const onWindowBlur = (): void => {
    if (flyoutOpen && !flyoutPinned) {
      closeFlyout();
    }
  };

  const onWindowResize = (): void => {
    if (flyoutOpen) positionFlyout();
  };

  const onVisibilityChange = (): void => {
    if (document.hidden) {
      stopTick();
      closeFlyout();
    } else {
      scheduleRender();
    }
  };

  const unregisterOverlay = registerOverlay('hover-card', closeFlyout);
  const unsubDomBus = subscribeBodyChildList(
    () => {
      if (isStale()) return;
      const navMissingOrMisplaced = isNavButtonOrderWrong();
      const overlayMissing =
        overlayOpen &&
        (!overlayEl || !overlayEl.isConnected || !overlayHostParent?.hasAttribute(ACTIVITY_OPEN_ATTR));
      if (!navMissingOrMisplaced && !overlayMissing && store) return;
      if (domHealTimer) return;
      domHealTimer = setTimeout(() => {
        domHealTimer = null;
        if (isStale()) return;
        const mountedNav = ensureNavBtn();
        if (overlayOpen) ensureOverlayEl();
        if (!store) tryBootstrapStore();
        if (!mountedNav && !overlayOpen) return;
        renderNow();
      }, DOM_HEAL_DEBOUNCE_MS);
    },
    { ignoreFloatingAndSidebar: true }
  );

  document.addEventListener('click', onDocumentClick, true);
  window.addEventListener('keydown', onWindowKeydown, true);
  window.addEventListener('resize', onWindowResize, { passive: true });
  window.addEventListener('blur', onWindowBlur);
  document.addEventListener('visibilitychange', onVisibilityChange);

  tryBootstrapStore();
  if (!store) {
    bootstrapTimer = setInterval(() => {
      bootstrapAttempts += 1;
      if (isStale() || store || bootstrapAttempts >= MAX_BOOTSTRAP_ATTEMPTS) {
        if (bootstrapTimer !== null) {
          clearInterval(bootstrapTimer);
          bootstrapTimer = null;
        }
        return;
      }
      tryBootstrapStore();
      ensureNavBtn();
    }, 1_000);
  }
  scheduleRender();

  return () => {
    if (disposed) return;
    disposed = true;
    clearHoverTimers();
    clearExpandRetryTimer();
    stopTick();
    if (domHealTimer) {
      clearTimeout(domHealTimer);
      domHealTimer = null;
    }
    if (bootstrapTimer !== null) {
      clearInterval(bootstrapTimer);
      bootstrapTimer = null;
    }
    if (renderRafId !== null) {
      cancelAnimationFrame(renderRafId);
      renderRafId = null;
    }
    try {
      storeUnsub?.();
    } catch {
      // Ignore store unsubscribe errors.
    }
    storeUnsub = null;
    unregisterOverlay();
    unsubDomBus();
    document.removeEventListener('click', onDocumentClick, true);
    window.removeEventListener('keydown', onWindowKeydown, true);
    window.removeEventListener('resize', onWindowResize);
    window.removeEventListener('blur', onWindowBlur);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    overlayHostParent?.removeAttribute(ACTIVITY_OPEN_ATTR);
    overlayHostParent = null;
    navBtn?.remove();
    navBtn = null;
    navMetricsEl = null;
    lastSyncedNavSibling = null;
    lastSyncedNavBtn = null;
    flyoutEl?.remove();
    flyoutEl = null;
    overlayEl?.remove();
    overlayEl = null;
    previewCache.clear();
    previewInFlight.clear();
    prevServerUnread.clear();
    lastItems = [];
  };
}
