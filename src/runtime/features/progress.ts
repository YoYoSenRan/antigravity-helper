import type { ThemeConfig } from '../../shared/config.ts';
import {
  createTextTranslator,
  type I18nDict,
  type TextTranslator,
} from '../../shared/i18n.ts';
import {
  extractTurnProgressSnapshot,
  formatProgressStepDuration,
  formatProgressTurnClock,
  type ProgressStepItem,
  type TurnProgressPhase,
  type TurnProgressSnapshot,
} from '../../shared/progress.ts';
import {
  findAgentStateManager,
  findHostReduxStore,
  findOverviewScrollContainer,
  getOverviewConversationId,
  OVERVIEW_SECTION_ATTR,
  placeOverviewSection,
  SELECTORS,
  type AgentStateManager,
  type AgentStateProvider,
  type HostReduxStore,
} from '../host/adapter.ts';
import { BASE_ZH_CN_DICT } from './i18n.ts';

export const OVERVIEW_PROGRESS_ID = 'agt-overview-progress';
export const MAX_COLLAPSED_STEPS = 10;

const RETRY_DISCOVER_MS = 1_200;
const TICK_INTERVAL_MS = 1_000;

export interface OverviewProgressHandle {
  dispose: () => void;
  setEnabled: (enabled: boolean) => void;
  isEnabled: () => boolean;
}

export interface MountOverviewProgressOptions {
  generation?: number;
  i18nOverrides?: I18nDict;
  findPanel?: () => HTMLElement | null;
  resolveProvider?: (panel: HTMLElement) => {
    conversationId: string | null;
    provider: AgentStateProvider | null;
  };
}

interface StepRowRefs {
  row: HTMLDivElement;
  dot: HTMLSpanElement;
  label: HTMLSpanElement;
  dur: HTMLSpanElement;
}

interface ProgressDomRefs {
  root: HTMLElement;
  headerBtn: HTMLButtonElement;
  badgeEl: HTMLSpanElement;
  chevronEl: SVGSVGElement;
  bodyEl: HTMLDivElement;
  iconEl: HTMLSpanElement;
  statusTitleEl: HTMLDivElement;
  statusSubEl: HTMLDivElement;
  listEl: HTMLDivElement;
  expandBtn: HTMLButtonElement;
  footerCountEl: HTMLSpanElement;
  footerElapsedEl: HTMLSpanElement;
}

const ICON_MARKUP: Readonly<Record<TurnProgressPhase, string>> = {
  running:
    `<span class="agt-op-dots" aria-hidden="true">` +
    `<span style="animation-delay:0s"></span>` +
    `<span style="animation-delay:-1.05s"></span>` +
    `<span style="animation-delay:-0.35s"></span>` +
    `<span style="animation-delay:-0.7s"></span>` +
    `</span>`,
  compacting:
    `<span class="agt-op-dots" aria-hidden="true">` +
    `<span style="animation-delay:0s"></span>` +
    `<span style="animation-delay:-1.05s"></span>` +
    `<span style="animation-delay:-0.35s"></span>` +
    `<span style="animation-delay:-0.7s"></span>` +
    `</span>`,
  done:
    `<svg class="agt-op-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" ` +
    `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
    `<polyline points="20 6 9 17 4 12" />` +
    `</svg>`,
  waiting:
    `<svg class="agt-op-svg-pause" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">` +
    `<rect x="6" y="5" width="4" height="14" rx="1.5" />` +
    `<rect x="14" y="5" width="4" height="14" rx="1.5" />` +
    `</svg>`,
  error:
    `<svg class="agt-op-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" ` +
    `stroke-linecap="round" aria-hidden="true">` +
    `<line x1="18" y1="6" x2="6" y2="18" />` +
    `<line x1="6" y1="6" x2="18" y2="18" />` +
    `</svg>`,
};

function findVisibleOverviewPanel(): HTMLElement | null {
  try {
    const panels = Array.from(document.querySelectorAll<HTMLElement>(SELECTORS.overviewPanel));
    if (panels.length === 0) return null;
    for (const panel of panels) {
      const rect = panel.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return panel;
    }
    return panels[0] ?? null;
  } catch {
    return null;
  }
}

function setTextIfChanged(el: Element, next: string): void {
  if (el.textContent !== next) {
    el.textContent = next;
  }
}

function setAttrIfChanged(el: Element, name: string, value: string): void {
  if (el.getAttribute(name) !== value) {
    el.setAttribute(name, value);
  }
}

function createProgressDom(): ProgressDomRefs {
  const root = document.createElement('section');
  root.id = OVERVIEW_PROGRESS_ID;
  root.className = 'agt-op';
  root.setAttribute(OVERVIEW_SECTION_ATTR, 'progress');
  root.setAttribute('data-agt-i18n-ignore', 'true');
  root.setAttribute('aria-label', '任务进度');

  const headerBtn = document.createElement('button');
  headerBtn.type = 'button';
  headerBtn.className = 'agt-op-head';
  headerBtn.setAttribute('aria-expanded', 'true');

  const titleEl = document.createElement('span');
  titleEl.className = 'agt-op-title text-sm font-medium select-none';
  titleEl.textContent = '任务进度';

  const badgeEl = document.createElement('span');
  badgeEl.className = 'agt-op-badge';
  badgeEl.textContent = '0';

  const chevronNs = 'http://www.w3.org/2000/svg';
  const chevronEl = document.createElementNS(chevronNs, 'svg');
  chevronEl.setAttribute('class', 'agt-op-chevron');
  chevronEl.setAttribute('width', '16');
  chevronEl.setAttribute('height', '16');
  chevronEl.setAttribute('viewBox', '0 -960 960 960');
  chevronEl.setAttribute('fill', 'currentColor');
  chevronEl.setAttribute('aria-hidden', 'true');
  const chevronPath = document.createElementNS(chevronNs, 'path');
  chevronPath.setAttribute(
    'd',
    'M517.85-480l-184-184L376-706.15L602.15-480L376-253.85L333.85-296l184-184Z'
  );
  chevronEl.appendChild(chevronPath);

  headerBtn.append(titleEl, badgeEl, chevronEl);

  const bodyEl = document.createElement('div');
  bodyEl.className = 'agt-op-body';

  const heroEl = document.createElement('div');
  heroEl.className = 'agt-op-hero';

  const iconEl = document.createElement('span');
  iconEl.className = 'agt-op-icon';
  iconEl.setAttribute('aria-hidden', 'true');

  const heroMeta = document.createElement('div');
  heroMeta.className = 'agt-op-hero-meta';

  const statusTitleEl = document.createElement('div');
  statusTitleEl.className = 'agt-op-status-title';

  const statusSubEl = document.createElement('div');
  statusSubEl.className = 'agt-op-status-sub text-sm';
  statusSubEl.hidden = true;

  heroMeta.append(statusTitleEl, statusSubEl);
  heroEl.append(iconEl, heroMeta);

  const listEl = document.createElement('div');
  listEl.className = 'agt-op-list';

  const expandBtn = document.createElement('button');
  expandBtn.type = 'button';
  expandBtn.className = 'agt-op-expand text-sm';
  expandBtn.hidden = true;

  const footerEl = document.createElement('div');
  footerEl.className = 'agt-op-footer text-sm';

  const footerCountEl = document.createElement('span');
  footerCountEl.className = 'agt-op-footer-count';

  const footerElapsedEl = document.createElement('span');
  footerElapsedEl.className = 'agt-op-footer-elapsed';

  footerEl.append(footerCountEl, footerElapsedEl);
  bodyEl.append(heroEl, listEl, expandBtn, footerEl);
  root.append(headerBtn, bodyEl);

  return {
    root,
    headerBtn,
    badgeEl,
    chevronEl,
    bodyEl,
    iconEl,
    statusTitleEl,
    statusSubEl,
    listEl,
    expandBtn,
    footerCountEl,
    footerElapsedEl,
  };
}

function createStepRow(): StepRowRefs {
  const row = document.createElement('div');
  row.className = 'agt-op-step';

  const dot = document.createElement('span');
  dot.className = 'agt-op-step-dot';
  dot.setAttribute('aria-hidden', 'true');

  const label = document.createElement('span');
  label.className = 'agt-op-step-label text-compact';

  const dur = document.createElement('span');
  dur.className = 'agt-op-step-dur text-sm';

  row.append(dot, label, dur);
  return { row, dot, label, dur };
}

/**
 * Mounts the live Task Progress section at the bottom of Antigravity's native Overview panel.
 */
export function mountOverviewProgress(
  config: ThemeConfig,
  opts: MountOverviewProgressOptions = {}
): OverviewProgressHandle {
  let disposed = false;
  let enabled = config.overview.progress;
  let manager: AgentStateManager | null = null;
  let store: HostReduxStore | null = null;
  let unsubscribeStore: (() => void) | null = null;

  let currentPanel: HTMLElement | null = null;
  let currentScrollContainer: HTMLElement | null = null;
  let currentConversationId: string | null = null;
  let currentProvider: AgentStateProvider | null = null;
  let unsubProvider: (() => void) | null = null;

  let bodyObserver: MutationObserver | null = null;
  let scrollObserver: MutationObserver | null = null;
  let discoverTimer: number | null = null;
  let tickTimer: number | null = null;
  let rafId: number | null = null;
  let isSyncingDom = false;

  let collapsed = false;
  let expandedAll = false;
  let pinnedToBottom = true;
  let lastStepCount = 0;
  let lastTailStepId = '';
  let renderedIconPhase: TurnProgressPhase | null = null;
  let lastActiveState = false;
  const rowPool = new Map<string, StepRowRefs>();
  const dom = createProgressDom();
  const translator: TextTranslator | null = config.i18n.enabled
    ? createTextTranslator(BASE_ZH_CN_DICT, opts.i18nOverrides)
    : null;

  const isStale = (): boolean =>
    disposed || (opts.generation !== undefined && globalThis.__AGT_GEN__ !== opts.generation);

  const stopDiscoverTimer = () => {
    if (discoverTimer !== null) {
      window.clearInterval(discoverTimer);
      discoverTimer = null;
    }
  };

  const startDiscoverTimer = () => {
    if (isStale() || discoverTimer !== null) return;
    discoverTimer = window.setInterval(() => {
      if (isStale()) {
        dispose();
        return;
      }
      syncAll();
    }, RETRY_DISCOVER_MS);
  };

  const stopTickTimer = () => {
    if (tickTimer !== null) {
      window.clearInterval(tickTimer);
      tickTimer = null;
    }
  };

  const syncTickLifecycle = (isActive: boolean) => {
    lastActiveState = isActive;
    if (isStale() || document.hidden || !isActive || collapsed || !currentPanel?.isConnected) {
      stopTickTimer();
      return;
    }
    if (tickTimer === null) {
      tickTimer = window.setInterval(() => {
        if (isStale()) {
          dispose();
          return;
        }
        if (document.hidden || !lastActiveState || collapsed || !currentPanel?.isConnected) {
          stopTickTimer();
          return;
        }
        renderCurrentSnapshot();
      }, TICK_INTERVAL_MS);
    }
  };

  const cancelRaf = () => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const scheduleSync = () => {
    if (isStale() || rafId !== null) return;
    rafId = window.requestAnimationFrame(() => {
      rafId = null;
      if (isStale()) return;
      syncAll();
    });
  };

  const disconnectScrollObserver = () => {
    if (scrollObserver) {
      scrollObserver.disconnect();
      scrollObserver = null;
    }
  };

  const detachProvider = () => {
    if (unsubProvider) {
      try {
        unsubProvider();
      } catch {
        // Ignore host listener cleanup errors.
      }
      unsubProvider = null;
    }
    currentProvider = null;
  };

  const detachRootNode = () => {
    if (!dom.root.parentElement) return;
    isSyncingDom = true;
    try {
      dom.root.remove();
    } finally {
      scrollObserver?.takeRecords();
      bodyObserver?.takeRecords();
      isSyncingDom = false;
    }
  };

  const attachRootToContainer = (panel: HTMLElement, container: HTMLElement) => {
    const layout = panel.getAttribute('data-layout') === 'cards' ? 'cards' : 'single';
    setAttrIfChanged(dom.root, 'data-layout', layout);
    isSyncingDom = true;
    try {
      placeOverviewSection(container, dom.root, 'progress');
    } finally {
      scrollObserver?.takeRecords();
      bodyObserver?.takeRecords();
      isSyncingDom = false;
    }
  };

  const syncListScrollFade = () => {
    const el = dom.listEl;
    const scrollHeight = el.scrollHeight || 0;
    const clientHeight = el.clientHeight || 0;
    const scrollTop = el.scrollTop || 0;
    const overflow = scrollHeight - clientHeight > 2;
    const hasTop = overflow && scrollTop > 2;
    const hasBottom = overflow && scrollHeight - scrollTop - clientHeight > 2;
    setAttrIfChanged(el, 'data-fade-top', hasTop ? 'true' : 'false');
    setAttrIfChanged(el, 'data-fade-bottom', hasBottom ? 'true' : 'false');
  };

  const onListScroll = () => {
    const el = dom.listEl;
    const gapToBottom = (el.scrollHeight || 0) - (el.scrollTop || 0) - (el.clientHeight || 0);
    pinnedToBottom = gapToBottom <= 16;
    syncListScrollFade();
  };

  const renderStepList = (steps: readonly ProgressStepItem[]) => {
    const hiddenCount = Math.max(0, steps.length - MAX_COLLAPSED_STEPS);
    const visibleSteps =
      expandedAll || hiddenCount === 0
        ? steps
        : steps.slice(steps.length - MAX_COLLAPSED_STEPS);

    const activeIds = new Set<string>();
    const orderedNodes: HTMLElement[] = [];

    for (let i = 0; i < visibleSteps.length; i += 1) {
      const item = visibleSteps[i];
      activeIds.add(item.id);
      let refs = rowPool.get(item.id);
      if (!refs) {
        refs = createStepRow();
        rowPool.set(item.id, refs);
      }
      setAttrIfChanged(refs.row, 'data-state', item.state);
      setTextIfChanged(refs.label, item.label);
      const nextTitle = item.detail || item.label;
      if (refs.row.title !== nextTitle) {
        refs.row.title = nextTitle;
      }
      setTextIfChanged(refs.dur, formatProgressStepDuration(item.durationMs));
      orderedNodes.push(refs.row);
    }

    for (const [id, refs] of rowPool) {
      if (!activeIds.has(id)) {
        refs.row.remove();
        rowPool.delete(id);
      }
    }

    let needsReorder = dom.listEl.children.length !== orderedNodes.length;
    if (!needsReorder) {
      for (let i = 0; i < orderedNodes.length; i += 1) {
        if (dom.listEl.children[i] !== orderedNodes[i]) {
          needsReorder = true;
          break;
        }
      }
    }
    if (needsReorder) {
      dom.listEl.replaceChildren(...orderedNodes);
    }

    const tailStepId = visibleSteps.length > 0 ? visibleSteps[visibleSteps.length - 1].id : '';
    const stepsGrew = steps.length !== lastStepCount || tailStepId !== lastTailStepId;
    lastStepCount = steps.length;
    lastTailStepId = tailStepId;

    if (stepsGrew && pinnedToBottom) {
      const maxScroll = Math.max(0, (dom.listEl.scrollHeight || 0) - (dom.listEl.clientHeight || 0));
      if (maxScroll > 0) {
        dom.listEl.scrollTop = maxScroll;
      }
    }

    if (hiddenCount > 0) {
      if (dom.expandBtn.hidden) dom.expandBtn.hidden = false;
      setTextIfChanged(
        dom.expandBtn,
        expandedAll ? '收起较早步骤' : `展开全部 ${steps.length} 条步骤`
      );
    } else if (!dom.expandBtn.hidden) {
      dom.expandBtn.hidden = true;
    }

    syncListScrollFade();
  };

  const applySnapshotToDom = (snapshot: TurnProgressSnapshot) => {
    if (!currentPanel || !currentScrollContainer) return;

    isSyncingDom = true;
    try {
      setAttrIfChanged(dom.root, 'data-phase', snapshot.phase);
      setAttrIfChanged(dom.root, 'data-collapsed', collapsed ? 'true' : 'false');
      setAttrIfChanged(dom.root, 'data-expanded', expandedAll ? 'true' : 'false');
      setAttrIfChanged(dom.headerBtn, 'aria-expanded', collapsed ? 'false' : 'true');
      setTextIfChanged(dom.badgeEl, String(snapshot.toolCount));

      if (dom.bodyEl.hidden !== collapsed) {
        dom.bodyEl.hidden = collapsed;
      }

      if (!collapsed) {
        if (renderedIconPhase !== snapshot.phase) {
          renderedIconPhase = snapshot.phase;
          setAttrIfChanged(dom.iconEl, 'data-phase', snapshot.phase);
          dom.iconEl.innerHTML = ICON_MARKUP[snapshot.phase];
        }

        setTextIfChanged(dom.statusTitleEl, snapshot.statusTitle);
        const hasSub = snapshot.subtitle.length > 0;
        if (dom.statusSubEl.hidden !== !hasSub) {
          dom.statusSubEl.hidden = !hasSub;
        }
        if (hasSub) {
          setTextIfChanged(dom.statusSubEl, snapshot.subtitle);
          if (dom.statusSubEl.title !== snapshot.subtitle) {
            dom.statusSubEl.title = snapshot.subtitle;
          }
        }

        renderStepList(snapshot.steps);

        const countText =
          snapshot.failedCount > 0
            ? `工具调用 ${snapshot.toolCount} · ${snapshot.failedCount} 失败`
            : `工具调用 ${snapshot.toolCount}`;
        setTextIfChanged(dom.footerCountEl, countText);
        setTextIfChanged(
          dom.footerElapsedEl,
          `用时 ${formatProgressTurnClock(snapshot.elapsedMs)}`
        );
      }
    } finally {
      scrollObserver?.takeRecords();
      bodyObserver?.takeRecords();
      isSyncingDom = false;
    }

    attachRootToContainer(currentPanel, currentScrollContainer);
    if (!collapsed) {
      if (pinnedToBottom) {
        const maxScroll = Math.max(0, (dom.listEl.scrollHeight || 0) - (dom.listEl.clientHeight || 0));
        if (maxScroll > 0 && dom.listEl.scrollTop !== maxScroll) {
          dom.listEl.scrollTop = maxScroll;
        }
      }
      syncListScrollFade();
    }
    syncTickLifecycle(snapshot.isActive);
  };

  const renderCurrentSnapshot = () => {
    if (isStale() || !enabled) return;
    if (!currentPanel?.isConnected || !currentScrollContainer?.isConnected || !currentProvider) {
      detachRootNode();
      syncTickLifecycle(false);
      return;
    }

    let rawState: Record<string, unknown> | null | undefined;
    try {
      rawState = currentProvider.getState();
    } catch {
      rawState = null;
    }

    const snapshot = extractTurnProgressSnapshot(rawState, Date.now(), { translator });
    if (!snapshot) {
      detachRootNode();
      syncTickLifecycle(false);
      return;
    }

    applySnapshotToDom(snapshot);
  };

  const ensureProviderBound = (panel: HTMLElement) => {
    let cid: string | null = null;
    let nextProvider: AgentStateProvider | null = null;

    if (opts.resolveProvider) {
      const resolved = opts.resolveProvider(panel);
      cid = resolved.conversationId;
      nextProvider = resolved.provider;
    } else {
      cid = getOverviewConversationId(panel);
      if (!manager) {
        manager = findAgentStateManager();
      }
      if (manager && cid) {
        try {
          nextProvider = manager.peek(cid) ?? null;
        } catch {
          nextProvider = null;
        }
      }
    }

    if (cid !== currentConversationId) {
      currentConversationId = cid;
      expandedAll = false;
      pinnedToBottom = true;
      lastStepCount = 0;
      lastTailStepId = '';
    }

    if (nextProvider === currentProvider) return;

    detachProvider();
    currentProvider = nextProvider;
    if (nextProvider && typeof nextProvider.onDidChange === 'function') {
      try {
        const sub = nextProvider.onDidChange(() => {
          scheduleSync();
        });
        if (typeof sub === 'function') {
          unsubProvider = sub;
        } else if (sub && typeof sub.dispose === 'function') {
          unsubProvider = () => sub.dispose();
        }
      } catch {
        unsubProvider = null;
      }
    }
  };

  const ensurePanelAttached = (): boolean => {
    const foundPanel = opts.findPanel ? opts.findPanel() : findVisibleOverviewPanel();
    if (!foundPanel || !foundPanel.isConnected) {
      disconnectScrollObserver();
      currentPanel = null;
      currentScrollContainer = null;
      detachRootNode();
      syncTickLifecycle(false);
      return false;
    }

    const nextContainer = findOverviewScrollContainer(foundPanel);
    const panelChanged = foundPanel !== currentPanel || nextContainer !== currentScrollContainer;
    currentPanel = foundPanel;
    currentScrollContainer = nextContainer;

    if (panelChanged) {
      disconnectScrollObserver();
      scrollObserver = new MutationObserver((mutations) => {
        if (isStale() || isSyncingDom || !enabled) return;
        let relevant = !mutations || mutations.length === 0;
        if (!relevant) {
          for (const m of mutations) {
            for (const n of Array.from(m.addedNodes)) {
              if (n instanceof HTMLElement && !n.getAttribute(OVERVIEW_SECTION_ATTR)) {
                relevant = true;
                break;
              }
            }
            if (relevant) break;
            for (const n of Array.from(m.removedNodes)) {
              if (n instanceof HTMLElement && !n.getAttribute(OVERVIEW_SECTION_ATTR)) {
                relevant = true;
                break;
              }
            }
            if (relevant) break;
          }
        }
        if (relevant) scheduleSync();
      });
      // Observe direct children only (no subtree/attributes) to keep our section pinned safely.
      scrollObserver.observe(nextContainer, { childList: true });
    }

    return true;
  };

  const ensureStoreAttached = () => {
    if (store || opts.resolveProvider) return;
    const found = findHostReduxStore(currentPanel);
    if (!found) return;
    store = found;
    let prevConvRef: unknown = undefined;
    let prevSidePanelRef: unknown = undefined;
    unsubscribeStore = found.subscribe(() => {
      if (isStale()) {
        dispose();
        return;
      }
      try {
        const s = found.getState();
        if (!s || typeof s !== 'object') return;
        const convRef = s.conversation;
        const sidePanelRef = s.sidePanelV2 ?? s.sidePanel;
        if (convRef !== prevConvRef || sidePanelRef !== prevSidePanelRef) {
          prevConvRef = convRef;
          prevSidePanelRef = sidePanelRef;
          scheduleSync();
        }
      } catch {
        // Ignore transient store read failures.
      }
    });
  };

  const syncAll = () => {
    if (isStale() || !enabled) return;
    ensureStoreAttached();
    const hasPanel = ensurePanelAttached();
    if (!hasPanel || !currentPanel) {
      if (!manager && !opts.resolveProvider) {
        startDiscoverTimer();
      }
      return;
    }

    ensureProviderBound(currentPanel);
    renderCurrentSnapshot();

    if (currentProvider || opts.resolveProvider) {
      stopDiscoverTimer();
    } else {
      startDiscoverTimer();
    }
  };

  const onHeaderClick = () => {
    collapsed = !collapsed;
    renderCurrentSnapshot();
  };

  const onExpandClick = () => {
    expandedAll = !expandedAll;
    pinnedToBottom = true;
    renderCurrentSnapshot();
    const maxScroll = Math.max(0, (dom.listEl.scrollHeight || 0) - (dom.listEl.clientHeight || 0));
    if (maxScroll > 0) {
      dom.listEl.scrollTop = maxScroll;
    }
    syncListScrollFade();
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
    syncAll();
  };

  const onPopState = () => {
    scheduleSync();
  };

  dom.headerBtn.addEventListener('click', onHeaderClick);
  dom.expandBtn.addEventListener('click', onExpandClick);
  dom.listEl.addEventListener('scroll', onListScroll, { passive: true });
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('popstate', onPopState);

  const staleExisting = document.getElementById(OVERVIEW_PROGRESS_ID);
  if (staleExisting && staleExisting !== dom.root) {
    staleExisting.remove();
  }

  const startBodyObserver = () => {
    if (!document.body || bodyObserver) return;
    bodyObserver = new MutationObserver(() => {
      if (isStale() || isSyncingDom || !enabled) return;
      if (!currentPanel || !currentPanel.isConnected) {
        scheduleSync();
      } else {
        const nextCid = opts.resolveProvider ? null : getOverviewConversationId(currentPanel);
        if (nextCid && nextCid !== currentConversationId) {
          scheduleSync();
        }
      }
    });
    bodyObserver.observe(document.body, { childList: true, subtree: true });
  };

  const stopActiveRuntime = (removeDom: boolean) => {
    stopDiscoverTimer();
    stopTickTimer();
    cancelRaf();
    disconnectScrollObserver();
    if (bodyObserver) {
      bodyObserver.disconnect();
      bodyObserver = null;
    }
    detachProvider();
    if (unsubscribeStore) {
      try {
        unsubscribeStore();
      } catch {
        // Ignore store unsubscribe failures.
      }
      unsubscribeStore = null;
    }
    store = null;
    currentPanel = null;
    currentScrollContainer = null;
    if (removeDom) {
      detachRootNode();
    }
  };

  const setEnabled = (next: boolean) => {
    if (isStale() || enabled === next) return;
    enabled = next;
    if (!enabled) {
      stopActiveRuntime(true);
      return;
    }
    const stale = document.getElementById(OVERVIEW_PROGRESS_ID);
    if (stale && stale !== dom.root) {
      stale.remove();
    }
    startBodyObserver();
    syncAll();
    if (!currentProvider && !opts.resolveProvider) {
      startDiscoverTimer();
    }
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    enabled = false;
    stopActiveRuntime(opts.generation === undefined || globalThis.__AGT_GEN__ === opts.generation);
    manager = null;
    dom.headerBtn.removeEventListener('click', onHeaderClick);
    dom.expandBtn.removeEventListener('click', onExpandClick);
    dom.listEl.removeEventListener('scroll', onListScroll);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('popstate', onPopState);
    rowPool.clear();
  };

  if (enabled) {
    startBodyObserver();
    syncAll();
    if (!currentProvider && !opts.resolveProvider) {
      startDiscoverTimer();
    }
  }

  return {
    dispose,
    setEnabled,
    isEnabled: () => enabled,
  };
}
