import type { ThemeConfig } from '../../shared/config.ts';
import {
  formatMonitorCost,
  formatMonitorDuration,
  formatMonitorTime,
  formatMonitorTokens,
  getMonitorStrings,
  MONITOR_DEFAULT_PAGE_SIZE,
  MONITOR_RANGES,
  type MonitorLocale,
  type MonitorOverviewSnapshot,
  type MonitorRange,
  type MonitorRequestRow,
  type MonitorRequestsSnapshot,
  type MonitorStrings,
  type MonitorTab,
} from '../../shared/monitor.ts';
import { findHostReduxStore, type HostReduxStore } from '../host/adapter.ts';
import { callDaemon, isDaemonRpcAvailable } from '../host/rpc.ts';

export const MONITOR_NAV_BTN_ID = 'agt-monitor-nav-btn';
export const MONITOR_PANE_ID = 'agt-monitor-pane';
export const MONITOR_ACTIVE_ATTR = 'data-agt-monitor-active';
export const MONITOR_NAV_ACTIVE_ATTR = 'data-agt-monitor-nav-active';

const SIDEBAR_NAV_SELECTOR = '[data-testid="sidebar-navigation-items"]';
const MAIN_BODY_SELECTOR = '[data-main-content-body="true"]';
const SIDEBAR_ROOT_SELECTOR = '[role="navigation"]';
const CONVERSATION_ROW_SELECTOR = '[data-testid="conversation-row-sidebar"]';
const OBSERVER_DEBOUNCE_MS = 160;
const SEARCH_DEBOUNCE_MS = 160;
const RPC_TIMEOUT_MS = 15_000;
const MODEL_COLOR_VARS = [
  'var(--agt-mon-m0)',
  'var(--agt-mon-m1)',
  'var(--agt-mon-m2)',
  'var(--agt-mon-m3)',
  'var(--agt-mon-m4)',
  'var(--agt-mon-m5)',
] as const;

const ICON_ACTIVITY_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true">' +
  '<path d="M479.04-325.92q33.58-1.08 49.27-24.23L689.64-583.84q8.59-12.93-1.95-23.47t-23.49-1.97L430.15-448.31q-23.54,15.69-25.42,48.27t19.42,53.88t54.88,20.23ZM480-780q39.46,0 75.42,7.15t70.12,22.08q12.15,4.85 24.19,17.31t6.15,23.61t-25.42,14.81t-32.31-1.19q-28.08-12.08-57.23-17.92T480-720q-133,0-226.5,93.5T160-400q0,42 11.5,83T204-240H756q23-38 33.5-79T800-404q0-28.31-5.65-58.12t-17.73-57.27q-4.85-12.77-2-24.92t13.46-20.13q9.85-7.25 21.51-4.02t16.5,14.15q17.31,37.69 25.31,74.19T860-405.23q0.62,54.31-12.23,102.65T809.08-208q-7.92,13-22.31,20.5T756-180H204q-16,0-30.19-7.69t-22.88-21.85Q128-249.54 114-296.77T100-400q0-78.38 29.74-147.37t81.19-120.85t120.99-81.82T480-780Zm4.31,295.69Z" />' +
  '</svg>';

const ICON_REFRESH_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true">' +
  '<path d="M481.54-180q-125.62,0-212.81-87.17T181.54-479.94t87.19-212.83T481.54-780q70.15,0 132.77,31.19t104.15,88.04V-780h60v244.61H533.85v-60h158q-31.62-57.92-87.69-91.27T481.54-720q-100,0-170,70t-70,170t70,170t170,70q77,0 139-44t87-116h63.23Q743.54-302.08 663.5-241.04T481.54-180Z" />' +
  '</svg>';

const ICON_CLOSE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true">' +
  '<path d="M480-437.85L277.08-234.92q-8.31,8.31-20.88,8.5t-21.27-8.5T226.23-256t8.69-21.08L437.85-480L234.92-682.92q-8.31-8.31-8.5-20.88t8.5-21.27T256-733.77t21.08,8.69L480-522.15L682.92-725.08q8.31-8.31 20.88-8.5t21.27,8.5T733.77-704t-8.69,21.08L522.15-480L725.08-277.08q8.31,8.31 8.5,20.88t-8.5,21.27T704-226.23t-21.08-8.69L480-437.85Z" />' +
  '</svg>';

const ICON_SEARCH_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true">' +
  '<path d="M781.69-136.92L530.46-388.16q-30,24.77-69,38.77t-80.69,14q-102.46,0-173.54-71.08T136.16-580t71.08-173.54t173.54-71.08t173.54,71.08T625.38-580q0,42.85-14.38,81.85t-38.38,67.85L823.84-179.08l-42.15,42.15ZM380.77-395.38q77.31,0 130.96-53.65T565.39-580T511.73-710.96T380.77-764.62T249.81-710.96T196.15-580t53.65,130.96t130.96,53.65Z" />' +
  '</svg>';

const ICON_CHEVRON_DOWN_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true">' +
  '<path d="M480-357.85L253.85-584L296-626.15l184,184l184-184L706.15-584L480-357.85Z" />' +
  '</svg>';

const ICON_CHECK_SVG =
  '<svg viewBox="0 -960 960 960" width="14" height="14" fill="currentColor" aria-hidden="true">' +
  '<path d="M382-339.38L727.54-684.92q8.92-8.92 20.88-9.12t21.27,9.12T779-663.54t-9.31,21.38l-362.38,363Q396.46-268.31 382-268.31t-25.31-10.85l-167-167q-8.92-8.92-8.81-21.19t9.42-21.58t21.38-9.31t21.38,9.31L382-339.38Z" />' +
  '</svg>';

export interface MountMonitorOptions {
  generation?: number;
}

export interface MonitorHandle {
  dispose(): void;
  open(): void;
  close(): void;
  isOpen(): boolean;
}

function escapeHtml(raw: string): string {
  return String(raw ?? '').replace(/[&<>"']/g, (ch) => {
    if (ch === '&') return '&amp;';
    if (ch === '<') return '&lt;';
    if (ch === '>') return '&gt;';
    if (ch === '"') return '&quot;';
    return '&#39;';
  });
}

function resolveLocale(config: ThemeConfig): MonitorLocale {
  if (config.i18n.enabled) return 'zh';
  const lang = typeof navigator !== 'undefined' ? navigator.language || '' : '';
  return /^zh\b/i.test(lang) ? 'zh' : 'en';
}

function pickModelDotColor(model: string): string {
  const k = model.toLowerCase();
  if (k.includes('claude')) return 'var(--agt-mon-m2)';
  if (k.includes('gpt') || k.includes('o3') || k.includes('o4')) return 'var(--agt-mon-m1)';
  if (k.includes('hydrogen') || k.includes('flash')) return 'var(--agt-mon-m0)';
  if (k.includes('carbon')) return 'var(--agt-mon-m4)';
  return 'var(--agt-mon-accent)';
}

function readHostSessionTitles(store: HostReduxStore | null): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  if (!store) return out;
  try {
    const state = store.getState();
    const ts = state?.trajectorySummaries as { summaries?: unknown } | undefined;
    const summaries =
      ts && typeof ts === 'object' ? (ts.summaries as Record<string, unknown> | undefined) : null;
    if (!summaries || typeof summaries !== 'object') return out;
    for (const [cid, raw] of Object.entries(summaries)) {
      if (!cid || !raw || typeof raw !== 'object') continue;
      const summary = (raw as { summary?: unknown }).summary;
      if (typeof summary === 'string' && summary.trim()) {
        out[cid.toLowerCase()] = summary.trim();
      }
    }
  } catch {
    // Host Redux store is optional; DB fallback titles remain available.
  }
  return out;
}

function resolveSessionLabel(
  cascadeId: string,
  fallbackTitle: string,
  titles: Record<string, string>,
  strings: MonitorStrings
): string {
  const key = cascadeId.toLowerCase();
  return titles[key] || fallbackTitle || strings.untitledSession(cascadeId.slice(0, 8));
}

function buildSparklineSvg(points: ReadonlyArray<{ tps: number }>): string {
  if (points.length < 2) return '';
  const width = 420;
  const height = 52;
  const padY = 6;
  let minVal = Infinity;
  let maxVal = -Infinity;
  for (const p of points) {
    if (p.tps < minVal) minVal = p.tps;
    if (p.tps > maxVal) maxVal = p.tps;
  }
  const span = Math.max(1, maxVal - minVal);
  const coords = points.map((p, i) => {
    const x = (i / (points.length - 1)) * width;
    const norm = (p.tps - minVal) / span;
    const y = height - padY - norm * (height - padY * 2);
    return [Math.round(x * 10) / 10, Math.round(y * 10) / 10] as const;
  });
  const linePts = coords.map(([x, y]) => `${x},${y}`).join(' ');
  const areaPath = `M${coords[0][0]},${coords[0][1]} ${coords
    .slice(1)
    .map(([x, y]) => `L${x},${y}`)
    .join(' ')} L${width},${height} L0,${height} Z`;
  const last = coords[coords.length - 1];
  return (
    `<svg class="agt-mon-spark-svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">` +
    `<defs><linearGradient id="agtMonSparkGrad" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0%" stop-color="var(--agt-mon-accent)" stop-opacity="0.22" />` +
    `<stop offset="100%" stop-color="var(--agt-mon-accent)" stop-opacity="0" />` +
    `</linearGradient></defs>` +
    `<path d="${areaPath}" fill="url(#agtMonSparkGrad)" />` +
    `<polyline points="${linePts}" fill="none" stroke="var(--agt-mon-accent)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" />` +
    `<circle cx="${last[0]}" cy="${last[1]}" r="2.8" fill="var(--agt-mon-accent)" />` +
    `</svg>`
  );
}

/**
 * Mounts a zero-idle-cost "Usage Monitor" entry below Customizations in the native sidebar,
 * opening a full-bleed non-destructive Requests + Overview dashboard inside [data-main-content-body].
 */
export function mountUsageMonitor(
  config: ThemeConfig,
  options?: MountMonitorOptions
): MonitorHandle {
  const gen = options?.generation;
  const locale = resolveLocale(config);
  const strings = getMonitorStrings(locale);

  let disposed = false;
  let isOpen = false;
  let activeTab: MonitorTab = 'requests';
  let requestsRange: MonitorRange = 'all';
  let overviewRange: MonitorRange = '7d';
  let searchQuery = '';
  let modelFilter = 'all';
  let sessionFilter = 'all';
  let dropOnly = false;
  let currentPage = 1;
  let openDropdown: 'model' | 'session' | null = null;
  let selectedRow: MonitorRequestRow | null = null;
  let reqSeq = 0;
  let isLoading = false;
  let lastError = '';

  let requestsSnap: MonitorRequestsSnapshot | null = null;
  let overviewSnap: MonitorOverviewSnapshot | null = null;
  let sessionTitles: Record<string, string> = Object.create(null);
  let hostStore: HostReduxStore | null = null;

  let navBtn: HTMLButtonElement | null = null;
  let navBadge: HTMLSpanElement | null = null;
  let paneEl: HTMLElement | null = null;
  let activeBodyHost: HTMLElement | null = null;
  let activeSidebarHost: HTMLElement | null = null;
  let observer: MutationObserver | null = null;
  let observerTimer: number | null = null;
  let searchTimer: number | null = null;

  const isStale = (): boolean =>
    disposed || (gen !== undefined && globalThis.__AGT_GEN__ !== gen);

  const ensureStore = (): HostReduxStore | null => {
    if (!hostStore) {
      hostStore = findHostReduxStore();
    }
    return hostStore;
  };

  const refreshSessionTitles = (): void => {
    sessionTitles = readHostSessionTitles(ensureStore());
  };

  const updateNavVisualState = (): void => {
    if (navBtn) {
      navBtn.setAttribute('data-active', String(isOpen));
      if (isOpen) navBtn.setAttribute('aria-current', 'page');
      else navBtn.removeAttribute('aria-current');
    }
    if (navBadge) {
      const drops = requestsSnap?.totalDropCountAll ?? overviewSnap?.summary.dropCount ?? 0;
      if (drops > 0) {
        navBadge.textContent = drops > 99 ? '99+' : String(drops);
        navBadge.hidden = false;
      } else {
        navBadge.hidden = true;
      }
    }
  };

  const findSidebarNavContainer = (): HTMLElement | null => {
    return document.querySelector<HTMLElement>(SIDEBAR_NAV_SELECTOR);
  };

  const findMainBodyHost = (): HTMLElement | null => {
    return document.querySelector<HTMLElement>(MAIN_BODY_SELECTOR);
  };

  const syncNavGeometryFromSibling = (navContainer: HTMLElement, btn: HTMLButtonElement): void => {
    try {
      const sibling =
        navContainer.querySelector<HTMLElement>('[data-testid="automations-button"]') ??
        navContainer.querySelector<HTMLElement>('a[href*="/customizations"]') ??
        navContainer.querySelector<HTMLElement>('[data-testid="plugins-button"]');
      if (!sibling || sibling === btn) return;
      const cs = window.getComputedStyle(sibling);
      if (cs.padding) btn.style.setProperty('--agt-mon-nav-pad', cs.padding);
      if (cs.gap) btn.style.setProperty('--agt-mon-nav-gap', cs.gap);
      if (cs.borderRadius) btn.style.setProperty('--agt-mon-nav-radius', cs.borderRadius);
      if (cs.fontWeight) btn.style.setProperty('--agt-mon-nav-weight', cs.fontWeight);
    } catch {
      // Fall back cleanly to CSS host-matched defaults.
    }
  };

  const ensureNavButton = (): void => {
    if (isStale()) return;
    const navContainer = findSidebarNavContainer();
    if (!navContainer) return;

    const existing = navContainer.querySelector<HTMLButtonElement>(`#${MONITOR_NAV_BTN_ID}`);
    if (existing && existing === navBtn) {
      syncNavGeometryFromSibling(navContainer, existing);
      updateNavVisualState();
      return;
    }

    const staleBtn = document.getElementById(MONITOR_NAV_BTN_ID);
    if (staleBtn && staleBtn !== navBtn) {
      staleBtn.remove();
    }

    const btn = document.createElement('button');
    btn.id = MONITOR_NAV_BTN_ID;
    btn.type = 'button';
    btn.className = 'agt-mon-nav-btn';
    btn.setAttribute('title', strings.navLabel);
    btn.setAttribute('aria-label', strings.navLabel);
    btn.setAttribute('data-active', String(isOpen));
    btn.innerHTML =
      `<span class="agt-mon-nav-icon">${ICON_ACTIVITY_SVG}</span>` +
      `<span class="agt-mon-nav-label">${escapeHtml(strings.navLabel)}</span>` +
      `<span class="agt-mon-nav-badge" hidden></span>`;
    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (isOpen) {
        void loadActiveTab(true);
      } else {
        openMonitor();
      }
    });

    navContainer.appendChild(btn);
    syncNavGeometryFromSibling(navContainer, btn);
    navBtn = btn;
    navBadge = btn.querySelector<HTMLSpanElement>('.agt-mon-nav-badge');
    updateNavVisualState();
  };

  const buildPaneShell = (): HTMLElement => {
    const pane = document.createElement('section');
    pane.id = MONITOR_PANE_ID;
    pane.className = 'agt-mon-pane';
    pane.setAttribute('role', 'region');
    pane.setAttribute('aria-label', strings.pageTitle);
    pane.hidden = true;

    const reqRangeButtons = MONITOR_RANGES.map(
      (r) =>
        `<button type="button" class="agt-mon-seg-btn" data-mon-req-range="${r}" data-active="${String(
          r === requestsRange
        )}">${escapeHtml(strings.rangeLabels[r])}</button>`
    ).join('');

    const ovRangeButtons = MONITOR_RANGES.map(
      (r) =>
        `<button type="button" class="agt-mon-seg-btn" data-mon-range="${r}" data-active="${String(
          r === overviewRange
        )}">${escapeHtml(strings.rangeLabels[r])}</button>`
    ).join('');

    pane.innerHTML =
      `<div class="agt-mon-shell">` +
      `<header class="agt-mon-head">` +
      `<div class="agt-mon-head-left">` +
      `<h1 class="agt-mon-title">${escapeHtml(strings.pageTitle)}</h1>` +
      `<span class="agt-mon-subtitle" data-mon-el="sessions-text"></span>` +
      `</div>` +
      `<div class="agt-mon-head-right">` +
      `<div class="agt-mon-seg" role="tablist" aria-label="${escapeHtml(strings.pageTitle)}">` +
      `<button type="button" role="tab" class="agt-mon-seg-btn" data-mon-tab="overview" data-active="false" aria-selected="false">${escapeHtml(strings.tabOverview)}</button>` +
      `<button type="button" role="tab" class="agt-mon-seg-btn" data-mon-tab="requests" data-active="true" aria-selected="true">${escapeHtml(strings.tabRequests)}</button>` +
      `</div>` +
      `<button type="button" class="agt-mon-ghost-btn" data-mon-action="refresh" title="${escapeHtml(strings.refreshTitle)}" aria-label="${escapeHtml(strings.refreshTitle)}">${ICON_REFRESH_SVG}</button>` +
      `<button type="button" class="agt-mon-ghost-btn" data-mon-action="close" title="${escapeHtml(strings.drawerClose)}" aria-label="${escapeHtml(strings.drawerClose)}">${ICON_CLOSE_SVG}</button>` +
      `</div>` +
      `</header>` +
      `<div class="agt-mon-card" data-mon-el="requests-card" data-busy="false">` +
      `<div class="agt-mon-kpi-band agt-mon-kpi-compact" data-mon-el="req-kpi-band"></div>` +
      `<div class="agt-mon-toolbar">` +
      `<div class="agt-mon-filters">` +
      `<div class="agt-mon-ctrl agt-mon-search-wrap">` +
      ICON_SEARCH_SVG +
      `<input type="text" class="agt-mon-search-input" data-mon-el="search-input" placeholder="${escapeHtml(strings.searchPlaceholder)}" autocomplete="off" spellcheck="false" />` +
      `<button type="button" class="agt-mon-clear-btn" data-mon-action="clear-search" hidden aria-label="Clear">✕</button>` +
      `</div>` +
      `<div class="agt-mon-dd" data-mon-dd="model">` +
      `<button type="button" class="agt-mon-ctrl agt-mon-dd-btn" data-mon-action="toggle-dd" data-dd-key="model">` +
      `<span class="agt-mon-dd-label" data-mon-el="dd-label-model">${escapeHtml(strings.allModels)}</span>` +
      ICON_CHEVRON_DOWN_SVG +
      `</button>` +
      `<div class="agt-mon-dd-menu" data-mon-el="dd-menu-model" hidden></div>` +
      `</div>` +
      `<div class="agt-mon-dd" data-mon-dd="session">` +
      `<button type="button" class="agt-mon-ctrl agt-mon-dd-btn" data-mon-action="toggle-dd" data-dd-key="session">` +
      `<span class="agt-mon-dd-label" data-mon-el="dd-label-session">${escapeHtml(strings.allSessions)}</span>` +
      ICON_CHEVRON_DOWN_SVG +
      `</button>` +
      `<div class="agt-mon-dd-menu" data-mon-el="dd-menu-session" hidden></div>` +
      `</div>` +
      `<button type="button" class="agt-mon-ctrl agt-mon-drop-toggle" data-mon-action="toggle-drop" data-active="false">` +
      `<span class="agt-mon-dot-err"></span>` +
      `<span>${escapeHtml(strings.dropOnlyLabel)}</span>` +
      `<span class="agt-mon-drop-num" data-mon-el="drop-count">0</span>` +
      `</button>` +
      `</div>` +
      `<div class="agt-mon-seg agt-mon-seg-quiet" role="group">${reqRangeButtons}</div>` +
      `</div>` +
      `<div class="agt-mon-table-wrap" data-mon-el="table-wrap">` +
      `<table class="agt-mon-table">` +
      `<colgroup>` +
      `<col class="agt-col-time" />` +
      `<col class="agt-col-model" />` +
      `<col class="agt-col-session" />` +
      `<col class="agt-col-speed" />` +
      `<col class="agt-col-ttft" />` +
      `<col class="agt-col-num" />` +
      `<col class="agt-col-num-wide" />` +
      `<col class="agt-col-hit" />` +
      `<col class="agt-col-num" />` +
      `<col class="agt-col-cost" />` +
      `</colgroup>` +
      `<thead><tr>` +
      `<th>${escapeHtml(strings.colTime)}</th>` +
      `<th>${escapeHtml(strings.colModel)}</th>` +
      `<th>${escapeHtml(strings.colSession)}</th>` +
      `<th class="agt-mon-num">${escapeHtml(strings.colSpeed)}</th>` +
      `<th class="agt-mon-num">${escapeHtml(strings.colTtft)}</th>` +
      `<th class="agt-mon-num">${escapeHtml(strings.colInput)}</th>` +
      `<th class="agt-mon-num">${escapeHtml(strings.colCacheRead)}</th>` +
      `<th class="agt-mon-num">${escapeHtml(strings.colCacheHit)}</th>` +
      `<th class="agt-mon-num">${escapeHtml(strings.colOutput)}</th>` +
      `<th class="agt-mon-num">${escapeHtml(strings.colCost)}</th>` +
      `</tr></thead>` +
      `<tbody data-mon-el="tbody"></tbody>` +
      `</table>` +
      `<div class="agt-mon-state" data-mon-el="req-state" hidden></div>` +
      `</div>` +
      `<div class="agt-mon-footer">` +
      `<span data-mon-el="page-caption">${escapeHtml(strings.pageCaptionEmpty)}</span>` +
      `<div class="agt-mon-pager">` +
      `<button type="button" class="agt-mon-ctrl" data-mon-action="prev-page" disabled>${escapeHtml(strings.prevPage)}</button>` +
      `<span class="agt-mon-page-num" data-mon-el="page-num">1 / 1</span>` +
      `<button type="button" class="agt-mon-ctrl" data-mon-action="next-page" disabled>${escapeHtml(strings.nextPage)}</button>` +
      `</div>` +
      `</div>` +
      `</div>` +
      `<div class="agt-mon-card" data-mon-el="overview-card" data-busy="false" hidden>` +
      `<div class="agt-mon-ov-head">` +
      `<div class="agt-mon-seg" role="group">${ovRangeButtons}</div>` +
      `<span class="agt-mon-ov-hint">${escapeHtml(strings.overviewHint)}</span>` +
      `</div>` +
      `<div class="agt-mon-ov-body" data-mon-el="overview-body"></div>` +
      `</div>` +
      `</div>` +
      `<div class="agt-mon-drawer-mask" data-mon-el="drawer-mask" data-open="false"></div>` +
      `<aside class="agt-mon-drawer" data-mon-el="drawer" data-open="false" aria-label="${escapeHtml(strings.drawerTitle)}">` +
      `<div class="agt-mon-drawer-head">` +
      `<div><div class="agt-mon-drawer-title" data-mon-el="drawer-title"></div><div class="agt-mon-drawer-sub" data-mon-el="drawer-sub"></div></div>` +
      `<button type="button" class="agt-mon-ghost-btn" data-mon-action="close-drawer" aria-label="${escapeHtml(strings.drawerClose)}">${ICON_CLOSE_SVG}</button>` +
      `</div>` +
      `<div class="agt-mon-drawer-body" data-mon-el="drawer-body"></div>` +
      `<div class="agt-mon-drawer-foot">` +
      `<button type="button" class="agt-mon-primary-btn" data-mon-action="jump-session">${escapeHtml(strings.drawerJumpBtn)}</button>` +
      `</div>` +
      `</aside>`;

    pane.addEventListener('click', (ev) => {
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target) return;

      if (target.getAttribute('data-mon-el') === 'drawer-mask') {
        closeDrawer();
        return;
      }

      const tabBtn = target.closest<HTMLElement>('[data-mon-tab]');
      if (tabBtn) {
        const nextTab = tabBtn.getAttribute('data-mon-tab') as MonitorTab;
        if (nextTab === 'requests' || nextTab === 'overview') {
          switchTab(nextTab);
        }
        return;
      }

      const reqRangeBtn = target.closest<HTMLElement>('[data-mon-req-range]');
      if (reqRangeBtn) {
        const nextRange = reqRangeBtn.getAttribute('data-mon-req-range') as MonitorRange;
        if (nextRange !== requestsRange) {
          requestsRange = nextRange;
          currentPage = 1;
          syncRangeButtons();
          void loadRequests(false);
        }
        return;
      }

      const rangeBtn = target.closest<HTMLElement>('[data-mon-range]');
      if (rangeBtn) {
        const nextRange = rangeBtn.getAttribute('data-mon-range') as MonitorRange;
        if (nextRange !== overviewRange) {
          overviewRange = nextRange;
          syncRangeButtons();
          void loadOverview(false);
        }
        return;
      }

      const ddOpt = target.closest<HTMLElement>('[data-dd-pick]');
      if (ddOpt) {
        ev.stopPropagation();
        const ddKey = ddOpt.getAttribute('data-dd-key');
        const val = ddOpt.getAttribute('data-dd-pick') || 'all';
        if (ddKey === 'model') {
          modelFilter = val;
          currentPage = 1;
        } else if (ddKey === 'session') {
          sessionFilter = val;
          currentPage = 1;
        }
        closeDropdowns();
        void loadRequests(false);
        return;
      }

      const actEl = target.closest<HTMLElement>('[data-mon-action]');
      if (actEl) {
        const action = actEl.getAttribute('data-mon-action');
        if (action === 'close') {
          closeMonitor();
        } else if (action === 'refresh') {
          void loadActiveTab(true);
        } else if (action === 'close-drawer') {
          closeDrawer();
        } else if (action === 'jump-session' && selectedRow) {
          jumpToConversation(selectedRow.cascadeId);
        } else if (action === 'toggle-dd') {
          ev.stopPropagation();
          const key = actEl.getAttribute('data-dd-key') as 'model' | 'session';
          openDropdown = openDropdown === key ? null : key;
          syncDropdownVisibility();
        } else if (action === 'toggle-drop') {
          dropOnly = !dropOnly;
          currentPage = 1;
          syncFilterControls();
          void loadRequests(false);
        } else if (action === 'clear-search') {
          searchQuery = '';
          currentPage = 1;
          const inp = pane.querySelector<HTMLInputElement>('[data-mon-el="search-input"]');
          if (inp) inp.value = '';
          syncFilterControls();
          void loadRequests(false);
        } else if (action === 'reset-filters') {
          searchQuery = '';
          modelFilter = 'all';
          sessionFilter = 'all';
          requestsRange = 'all';
          dropOnly = false;
          currentPage = 1;
          const inp = pane.querySelector<HTMLInputElement>('[data-mon-el="search-input"]');
          if (inp) inp.value = '';
          syncRangeButtons();
          syncFilterControls();
          void loadRequests(false);
        } else if (action === 'retry') {
          void loadActiveTab(true);
        } else if (action === 'prev-page' && currentPage > 1) {
          currentPage -= 1;
          void loadRequests(false);
        } else if (
          action === 'next-page' &&
          requestsSnap &&
          currentPage < requestsSnap.totalPages
        ) {
          currentPage += 1;
          void loadRequests(false);
        } else if (action === 'jump-drops') {
          dropOnly = true;
          requestsRange = overviewRange;
          modelFilter = 'all';
          sessionFilter = 'all';
          searchQuery = '';
          currentPage = 1;
          const inp = pane.querySelector<HTMLInputElement>('[data-mon-el="search-input"]');
          if (inp) inp.value = '';
          syncRangeButtons();
          switchTab('requests');
        }
        return;
      }

      if (openDropdown && !target.closest('.agt-mon-dd')) {
        closeDropdowns();
      }

      const rowTr = target.closest<HTMLElement>('tr[data-mon-row-id]');
      if (rowTr && requestsSnap) {
        const rowId = rowTr.getAttribute('data-mon-row-id');
        const hit = requestsSnap.rows.find((r) => r.id === rowId);
        if (hit) {
          openDrawer(hit);
        }
      }
    });

    pane.addEventListener('mouseover', (ev) => {
      const target = ev.target instanceof Element ? ev.target : null;
      const cell = target?.closest<HTMLElement>('[data-hm-tip]');
      if (!cell) return;
      const cap = pane.querySelector<HTMLElement>('[data-mon-el="hm-caption"]');
      if (cap) {
        cap.textContent = cell.getAttribute('data-hm-tip') || strings.heatmapDefaultCaption;
      }
    });

    const searchInput = pane.querySelector<HTMLInputElement>('[data-mon-el="search-input"]');
    searchInput?.addEventListener('input', () => {
      searchQuery = searchInput.value;
      currentPage = 1;
      syncFilterControls();
      if (searchTimer !== null) window.clearTimeout(searchTimer);
      searchTimer = window.setTimeout(() => {
        searchTimer = null;
        if (!isOpen || isStale()) return;
        void loadRequests(false);
      }, SEARCH_DEBOUNCE_MS);
    });

    return pane;
  };

  const getEl = <T extends HTMLElement>(key: string): T | null =>
    paneEl?.querySelector<T>(`[data-mon-el="${key}"]`) ?? null;

  const closeDropdowns = (): void => {
    openDropdown = null;
    syncDropdownVisibility();
  };

  const syncDropdownVisibility = (): void => {
    const modelMenu = getEl('dd-menu-model');
    const sessionMenu = getEl('dd-menu-session');
    if (modelMenu) modelMenu.hidden = openDropdown !== 'model';
    if (sessionMenu) sessionMenu.hidden = openDropdown !== 'session';
  };

  const syncRangeButtons = (): void => {
    if (!paneEl) return;
    paneEl.querySelectorAll<HTMLElement>('[data-mon-range]').forEach((btn) => {
      const active = btn.getAttribute('data-mon-range') === overviewRange;
      btn.setAttribute('data-active', String(active));
    });
    paneEl.querySelectorAll<HTMLElement>('[data-mon-req-range]').forEach((btn) => {
      const active = btn.getAttribute('data-mon-req-range') === requestsRange;
      btn.setAttribute('data-active', String(active));
    });
  };

  const syncFilterControls = (): void => {
    if (!paneEl) return;
    const clearBtn = paneEl.querySelector<HTMLElement>('[data-mon-action="clear-search"]');
    if (clearBtn) clearBtn.hidden = searchQuery.length === 0;
    const dropBtn = paneEl.querySelector<HTMLElement>('[data-mon-action="toggle-drop"]');
    if (dropBtn) dropBtn.setAttribute('data-active', String(dropOnly));
    const modelLbl = getEl('dd-label-model');
    if (modelLbl) modelLbl.textContent = modelFilter === 'all' ? strings.allModels : modelFilter;
    const sessionLbl = getEl('dd-label-session');
    if (sessionLbl) {
      if (sessionFilter === 'all') {
        sessionLbl.textContent = strings.allSessions;
      } else {
        const facet = requestsSnap?.sessions.find((s) => s.cascadeId === sessionFilter);
        sessionLbl.textContent = resolveSessionLabel(
          sessionFilter,
          facet?.fallbackTitle ?? '',
          sessionTitles,
          strings
        );
      }
    }
  };

  const setBusy = (busy: boolean): void => {
    isLoading = busy;
    const reqCard = getEl('requests-card');
    const ovCard = getEl('overview-card');
    if (reqCard) reqCard.setAttribute('data-busy', String(busy));
    if (ovCard) ovCard.setAttribute('data-busy', String(busy));
    const refreshSvg = paneEl?.querySelector<SVGElement>('[data-mon-action="refresh"] svg');
    if (refreshSvg) {
      refreshSvg.classList.toggle('agt-mon-spin', busy);
    }
  };

  const updateSessionHeaderText = (count: number): void => {
    const text = getEl('sessions-text');
    if (!text) return;
    text.textContent = count > 0 ? strings.sessionsBadge(count) : '';
  };

  const renderDropdownMenus = (snap: MonitorRequestsSnapshot): void => {
    const modelMenu = getEl('dd-menu-model');
    if (modelMenu) {
      const options = ['all', ...snap.models];
      modelMenu.innerHTML = options
        .map((opt) => {
          const sel = modelFilter === opt;
          const label = opt === 'all' ? strings.allModels : opt;
          return (
            `<button type="button" class="agt-mon-dd-item" data-dd-key="model" data-dd-pick="${escapeHtml(opt)}" data-selected="${sel}">` +
            `<span class="agt-mon-dd-item-text">${escapeHtml(label)}</span>` +
            (sel ? ICON_CHECK_SVG : '') +
            `</button>`
          );
        })
        .join('');
    }

    const sessionMenu = getEl('dd-menu-session');
    if (sessionMenu) {
      const allSelected = sessionFilter === 'all';
      const itemsHtml =
        `<button type="button" class="agt-mon-dd-item" data-dd-key="session" data-dd-pick="all" data-selected="${allSelected}">` +
        `<span class="agt-mon-dd-item-text">${escapeHtml(strings.allSessions)}</span>` +
        (allSelected ? ICON_CHECK_SVG : '') +
        `</button>` +
        snap.sessions
          .map((s) => {
            const sel = sessionFilter === s.cascadeId;
            const label = resolveSessionLabel(s.cascadeId, s.fallbackTitle, sessionTitles, strings);
            return (
              `<button type="button" class="agt-mon-dd-item" data-dd-key="session" data-dd-pick="${escapeHtml(s.cascadeId)}" data-selected="${sel}" title="${escapeHtml(label)}">` +
              `<span class="agt-mon-dd-item-text">${escapeHtml(label)}</span>` +
              `<span class="agt-mon-dd-item-meta">${s.requestCount}</span>` +
              `</button>`
            );
          })
          .join('');
      sessionMenu.innerHTML = itemsHtml;
    }
  };

  const renderRequestsView = (): void => {
    if (!paneEl) return;
    const tbody = getEl('tbody');
    const stateBox = getEl('req-state');
    const tableEl = paneEl.querySelector<HTMLTableElement>('.agt-mon-table');
    const kpiBand = getEl('req-kpi-band');
    const dropCountEl = getEl('drop-count');
    const pageCaption = getEl('page-caption');
    const pageNum = getEl('page-num');
    const prevBtn = paneEl.querySelector<HTMLButtonElement>('[data-mon-action="prev-page"]');
    const nextBtn = paneEl.querySelector<HTMLButtonElement>('[data-mon-action="next-page"]');

    syncFilterControls();

    if (lastError && !requestsSnap) {
      if (tableEl) tableEl.hidden = true;
      if (stateBox) {
        stateBox.hidden = false;
        stateBox.innerHTML =
          `<span>${escapeHtml(lastError)}</span>` +
          `<button type="button" class="agt-mon-ctrl" data-mon-action="retry">${escapeHtml(strings.retryBtn)}</button>`;
      }
      return;
    }

    if (!requestsSnap) {
      if (tableEl) tableEl.hidden = true;
      if (stateBox) {
        stateBox.hidden = false;
        stateBox.textContent = strings.loadingText;
      }
      return;
    }

    const snap = requestsSnap;
    updateSessionHeaderText(snap.conversationCount);
    updateNavVisualState();
    renderDropdownMenus(snap);

    if (dropCountEl) dropCountEl.textContent = String(snap.summary.dropCount);

    const sum = snap.summary;
    if (kpiBand) {
      const tpsStr = sum.avgTps !== null ? `${sum.avgTps.toFixed(1)} tok/s` : '—';
      const hitPct = sum.avgCacheHitRate !== null ? sum.avgCacheHitRate * 100 : null;
      const hitStr = hitPct !== null ? `${hitPct.toFixed(1)}%` : '—';
      const hitCls =
        hitPct === null
          ? ''
          : hitPct >= 85
            ? 'agt-mon-tone-ok'
            : hitPct >= 50
              ? 'agt-mon-tone-warn'
              : 'agt-mon-tone-err';
      const costStr = formatMonitorCost(sum.totalCostUsd, sum.costEstimated);
      kpiBand.innerHTML =
        `<div class="agt-mon-kpi">` +
        `<div class="agt-mon-kpi-lbl">${escapeHtml(strings.tabRequests)}</div>` +
        `<div class="agt-mon-kpi-val">${escapeHtml(sum.totalCount.toLocaleString('en-US'))}</div>` +
        `<div class="agt-mon-kpi-sub">${escapeHtml(formatMonitorTokens(sum.totalTokens))} Token</div>` +
        `</div>` +
        `<div class="agt-mon-kpi">` +
        `<div class="agt-mon-kpi-lbl">${escapeHtml(strings.kpiSpeed)}</div>` +
        `<div class="agt-mon-kpi-val">${escapeHtml(tpsStr)}</div>` +
        `<div class="agt-mon-kpi-sub">${escapeHtml(strings.kpiSpeedSub)}</div>` +
        `</div>` +
        `<div class="agt-mon-kpi">` +
        `<div class="agt-mon-kpi-lbl">${escapeHtml(strings.kpiCacheHit)}</div>` +
        `<div class="agt-mon-kpi-val ${hitCls}">${escapeHtml(hitStr)}</div>` +
        `<div class="agt-mon-kpi-sub">${escapeHtml(strings.dropOnlyLabel)} ${sum.dropCount}</div>` +
        `</div>` +
        `<div class="agt-mon-kpi">` +
        `<div class="agt-mon-kpi-lbl">${escapeHtml(strings.kpiCost)}</div>` +
        `<div class="agt-mon-kpi-val">${escapeHtml(costStr)}</div>` +
        `<div class="agt-mon-kpi-sub">${escapeHtml(strings.kpiCostSub)}</div>` +
        `</div>`;
    }

    if (pageNum) pageNum.textContent = `${snap.page} / ${snap.totalPages}`;
    if (prevBtn) prevBtn.disabled = snap.page <= 1;
    if (nextBtn) nextBtn.disabled = snap.page >= snap.totalPages;

    if (snap.rows.length === 0) {
      if (tableEl) tableEl.hidden = true;
      if (tbody) tbody.innerHTML = '';
      if (pageCaption) pageCaption.textContent = strings.pageCaptionEmpty;
      if (stateBox) {
        stateBox.hidden = false;
        const hasFilter =
          Boolean(searchQuery.trim()) ||
          modelFilter !== 'all' ||
          sessionFilter !== 'all' ||
          requestsRange !== 'all' ||
          dropOnly;
        stateBox.innerHTML =
          `<span>${escapeHtml(strings.emptyTitle)}</span>` +
          (hasFilter
            ? `<button type="button" class="agt-mon-ctrl" data-mon-action="reset-filters">${escapeHtml(strings.resetFilters)}</button>`
            : '');
      }
      return;
    }

    if (tableEl) tableEl.hidden = false;
    if (stateBox) stateBox.hidden = true;

    const from = (snap.page - 1) * snap.pageSize + 1;
    const to = from + snap.rows.length - 1;
    if (pageCaption) pageCaption.textContent = strings.pageCaption(from, to, sum.totalCount);

    if (tbody) {
      tbody.innerHTML = snap.rows
        .map((r) => {
          const sessionName = resolveSessionLabel(r.cascadeId, r.fallbackTitle, sessionTitles, strings);
          const hitPct = r.cacheHitRate !== null ? r.cacheHitRate * 100 : null;
          const hitCls = r.cacheDrop
            ? 'agt-mon-tone-err agt-mon-strong'
            : hitPct !== null && hitPct >= 88
              ? 'agt-mon-tone-ok'
              : hitPct !== null && hitPct < 60
                ? 'agt-mon-tone-warn'
                : '';
          const costCls =
            r.costUsd !== null && r.costUsd >= 0.5 ? 'agt-mon-tone-warn agt-mon-strong' : '';
          const speedText = r.tps !== null ? `${r.tps.toFixed(1)} tok/s` : '—';
          const speedTitle = r.tps === null ? strings.burstSpeedHint : '';
          const ttftText = r.ttftSec !== null ? `${r.ttftSec.toFixed(1)}s` : '—';
          const ttftCls =
            r.ttftSec !== null && r.ttftSec >= 20 ? 'agt-mon-tone-warn' : 'agt-mon-td-muted';
          const isSelected = selectedRow?.id === r.id;
          const dotColor = pickModelDotColor(r.model);

          return (
            `<tr class="agt-mon-tr" data-mon-row-id="${escapeHtml(r.id)}" data-drop="${String(
              r.cacheDrop
            )}" data-selected="${String(isSelected)}">` +
            `<td class="agt-mon-td-muted">${escapeHtml(formatMonitorTime(r.timestampMs))}</td>` +
            `<td class="agt-mon-td-model" title="${escapeHtml(r.model)}"><span class="agt-mon-model-cell"><span class="agt-mon-model-dot" style="background:${dotColor}"></span><span class="agt-mon-trunc">${escapeHtml(r.model)}</span></span></td>` +
            `<td class="agt-mon-td-session" title="${escapeHtml(sessionName)}">${escapeHtml(sessionName)}</td>` +
            `<td class="agt-mon-num ${r.tps === null ? 'agt-mon-td-muted' : ''}"${
              speedTitle ? ` title="${escapeHtml(speedTitle)}"` : ''
            }>${escapeHtml(speedText)}</td>` +
            `<td class="agt-mon-num ${ttftCls}">${escapeHtml(ttftText)}</td>` +
            `<td class="agt-mon-num ${r.inputTokens >= 50_000 ? 'agt-mon-strong' : ''}">${escapeHtml(
              formatMonitorTokens(r.inputTokens)
            )}</td>` +
            `<td class="agt-mon-num agt-mon-td-secondary">${escapeHtml(
              formatMonitorTokens(r.cacheReadTokens)
            )}</td>` +
            `<td class="agt-mon-num"><span class="agt-mon-hit-wrap">` +
            (r.hasError
              ? `<span class="agt-mon-chip-err">${escapeHtml(strings.errorTag)}</span>`
              : r.cacheDrop
                ? `<span class="agt-mon-chip-err">${escapeHtml(strings.dropTag)}</span>`
                : '') +
            `<span class="${hitCls}">${hitPct !== null ? `${hitPct.toFixed(1)}%` : '—'}</span>` +
            `</span></td>` +
            `<td class="agt-mon-num">${escapeHtml(formatMonitorTokens(r.outputTokens))}</td>` +
            `<td class="agt-mon-num ${costCls}">${escapeHtml(
              formatMonitorCost(r.costUsd, r.costEstimated)
            )}</td>` +
            `</tr>`
          );
        })
        .join('');
    }
  };

  const renderOverviewView = (): void => {
    const body = getEl('overview-body');
    if (!body) return;

    if (lastError && !overviewSnap) {
      body.innerHTML =
        `<div class="agt-mon-state">` +
        `<span>${escapeHtml(lastError)}</span>` +
        `<button type="button" class="agt-mon-ctrl" data-mon-action="retry">${escapeHtml(strings.retryBtn)}</button>` +
        `</div>`;
      return;
    }

    if (!overviewSnap) {
      body.innerHTML = `<div class="agt-mon-state">${escapeHtml(strings.loadingText)}</div>`;
      return;
    }

    const snap = overviewSnap;
    const sum = snap.summary;
    updateSessionHeaderText(snap.conversationCount);
    updateNavVisualState();

    const hitPct = sum.avgCacheHitRate !== null ? sum.avgCacheHitRate * 100 : null;
    const hitCls =
      hitPct === null ? '' : hitPct >= 85 ? 'agt-mon-tone-ok' : hitPct >= 50 ? 'agt-mon-tone-warn' : 'agt-mon-tone-err';
    const deltaHtml =
      sum.tokenDeltaPct !== null && sum.tokenDeltaPct !== 0
        ? `<span class="${sum.tokenDeltaPct > 0 ? 'agt-mon-chip-ok' : 'agt-mon-chip-warn'}">${
            sum.tokenDeltaPct > 0 ? '+' : ''
          }${sum.tokenDeltaPct}%</span>`
        : '';

    const kpiHtml =
      `<div class="agt-mon-kpi-band">` +
      `<div class="agt-mon-kpi">` +
      `<div class="agt-mon-kpi-top"><span class="agt-mon-kpi-lbl">${escapeHtml(strings.kpiTokens)}</span>${deltaHtml}</div>` +
      `<div class="agt-mon-kpi-val">${escapeHtml(formatMonitorTokens(sum.totalTokens))}</div>` +
      `<div class="agt-mon-kpi-sub">${escapeHtml(
        strings.kpiCallsSub(sum.calls, formatMonitorDuration(sum.activeSec))
      )}</div>` +
      `</div>` +
      `<div class="agt-mon-kpi">` +
      `<div class="agt-mon-kpi-top"><span class="agt-mon-kpi-lbl">${escapeHtml(strings.kpiCacheHit)}</span></div>` +
      `<div class="agt-mon-kpi-val ${hitCls}">${hitPct !== null ? `${hitPct.toFixed(1)}%` : '—'}</div>` +
      `<div class="agt-mon-kpi-sub">${escapeHtml(strings.kpiCacheSub)}</div>` +
      `</div>` +
      `<div class="agt-mon-kpi">` +
      `<div class="agt-mon-kpi-top"><span class="agt-mon-kpi-lbl">${escapeHtml(strings.kpiSpeed)}</span></div>` +
      `<div class="agt-mon-kpi-val">${
        sum.avgTps !== null ? `${sum.avgTps.toFixed(1)} tok/s` : '—'
      }</div>` +
      `<div class="agt-mon-kpi-sub">${escapeHtml(strings.kpiSpeedSub)}</div>` +
      `</div>` +
      `<div class="agt-mon-kpi">` +
      `<div class="agt-mon-kpi-top"><span class="agt-mon-kpi-lbl">${escapeHtml(strings.kpiCost)}</span></div>` +
      `<div class="agt-mon-kpi-val">${escapeHtml(
        formatMonitorCost(sum.costUsd, sum.costEstimated)
      )}</div>` +
      `<div class="agt-mon-kpi-sub">${escapeHtml(strings.kpiCostSub)}</div>` +
      `</div>` +
      `</div>`;

    const heatmapCells = snap.heatmap
      .map((day) => {
        const tip = strings.heatmapDayCaption(day.dayKey, day.calls, formatMonitorTokens(day.tokens));
        return `<button type="button" class="agt-mon-hm-cell agt-mon-hm-${day.level}" data-hm-tip="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}"></button>`;
      })
      .join('');

    const sparkSvg = buildSparklineSvg(snap.sparkline);
    const sparkSummary =
      sum.avgTps !== null && sum.peakTps !== null
        ? strings.sparklineSummary(`${sum.avgTps.toFixed(1)} tok/s`, `${sum.peakTps.toFixed(0)} tok/s`)
        : strings.sparklineEmpty;

    const modelsHtml =
      snap.models.length === 0
        ? `<div class="agt-mon-state">${escapeHtml(strings.modelsEmpty)}</div>`
        : `<div class="agt-mon-model-list">` +
          snap.models
            .slice(0, 6)
            .map((m, idx) => {
              const color = pickModelDotColor(m.model) || MODEL_COLOR_VARS[idx % MODEL_COLOR_VARS.length];
              const mHit = m.avgCacheHitRate !== null ? `${(m.avgCacheHitRate * 100).toFixed(1)}%` : '—';
              const mTps = m.avgTps !== null ? `${m.avgTps.toFixed(0)} tok/s` : '—';
              return (
                `<div class="agt-mon-tile">` +
                `<div class="agt-mon-model-top">` +
                `<span class="agt-mon-model-name" title="${escapeHtml(m.model)}"><span class="agt-mon-model-dot" style="background:${color}"></span>${escapeHtml(m.model)}</span>` +
                `<span class="agt-mon-strong">${escapeHtml(formatMonitorTokens(m.tokens))}</span>` +
                `</div>` +
                `<div class="agt-mon-bar-track"><div class="agt-mon-bar-fill" style="width:${Math.max(
                  2,
                  m.sharePct
                )}%;background:${color}"></div></div>` +
                `<div class="agt-mon-model-meta">` +
                `<span>${m.sharePct}% · ${escapeHtml(mTps)}</span>` +
                `<span><strong class="agt-mon-tone-ok">${escapeHtml(mHit)}</strong> · ${escapeHtml(
                  formatMonitorCost(m.costUsd, m.costEstimated)
                )}</span>` +
                `</div>` +
                `</div>`
              );
            })
            .join('') +
          `</div>`;

    const dropBannerHtml =
      snap.worstDrop.count > 0
        ? `<div class="agt-mon-drop-banner">` +
          `<div class="agt-mon-drop-banner-left">` +
          `<span class="agt-mon-chip-err">${escapeHtml(strings.dropBannerTag)}</span>` +
          `<span>${escapeHtml(
            strings.dropBannerText(
              snap.worstDrop.count,
              formatMonitorTokens(snap.worstDrop.maxRecomputedInput),
              formatMonitorCost(snap.worstDrop.maxDropCostUsd, sum.costEstimated)
            )
          )}</span>` +
          `</div>` +
          `<button type="button" class="agt-mon-link-btn" data-mon-action="jump-drops">${escapeHtml(strings.dropBannerBtn)}</button>` +
          `</div>`
        : '';

    body.innerHTML =
      kpiHtml +
      `<div class="agt-mon-ov-grid">` +
      `<div class="agt-mon-ov-col agt-mon-ov-col-left">` +
      `<div class="agt-mon-sec-head">` +
      `<span class="agt-mon-sec-title">${escapeHtml(strings.heatmapTitle)}</span>` +
      `<span class="agt-mon-legend"><span>${escapeHtml(strings.heatmapLess)}</span>` +
      `<span class="agt-mon-hm-cell agt-mon-hm-0" style="width:10px;height:10px;pointer-events:none"></span>` +
      `<span class="agt-mon-hm-cell agt-mon-hm-1" style="width:10px;height:10px;pointer-events:none"></span>` +
      `<span class="agt-mon-hm-cell agt-mon-hm-2" style="width:10px;height:10px;pointer-events:none"></span>` +
      `<span class="agt-mon-hm-cell agt-mon-hm-3" style="width:10px;height:10px;pointer-events:none"></span>` +
      `<span class="agt-mon-hm-cell agt-mon-hm-4" style="width:10px;height:10px;pointer-events:none"></span>` +
      `<span>${escapeHtml(strings.heatmapMore)}</span></span>` +
      `</div>` +
      `<div class="agt-mon-hm-wrap"><div class="agt-mon-hm-grid">${heatmapCells}</div></div>` +
      `<div class="agt-mon-hm-caption" data-mon-el="hm-caption">${escapeHtml(strings.heatmapDefaultCaption)}</div>` +
      `<div class="agt-mon-tile">` +
      `<div class="agt-mon-sec-head">` +
      `<span class="agt-mon-sec-title">${escapeHtml(strings.sparklineTitle)}</span>` +
      `<span class="agt-mon-ov-hint">${escapeHtml(sparkSummary)}</span>` +
      `</div>` +
      (sparkSvg || `<div class="agt-mon-ov-hint" style="margin-top:8px">${escapeHtml(strings.sparklineEmpty)}</div>`) +
      `</div>` +
      `</div>` +
      `<div class="agt-mon-ov-col">` +
      `<div class="agt-mon-sec-head">` +
      `<span class="agt-mon-sec-title">${escapeHtml(strings.modelsTitle)}</span>` +
      `<span class="agt-mon-ov-hint">${escapeHtml(strings.modelsMeta)}</span>` +
      `</div>` +
      modelsHtml +
      `</div>` +
      `</div>` +
      dropBannerHtml;
  };

  const openDrawer = (row: MonitorRequestRow): void => {
    selectedRow = row;
    renderRequestsView();

    const titleEl = getEl('drawer-title');
    const subEl = getEl('drawer-sub');
    const bodyEl = getEl('drawer-body');
    const mask = getEl('drawer-mask');
    const drawer = getEl('drawer');
    if (!titleEl || !subEl || !bodyEl || !mask || !drawer) return;

    const sessionName = resolveSessionLabel(row.cascadeId, row.fallbackTitle, sessionTitles, strings);
    titleEl.textContent = row.model;
    subEl.textContent = `${formatMonitorTime(row.timestampMs)} · ${sessionName} · #${row.stepIdx}`;

    const totalPrompt = row.inputTokens + row.cacheReadTokens + row.cacheWriteTokens;
    const hitPct = row.cacheHitRate !== null ? row.cacheHitRate * 100 : null;
    const prevPct = row.prevCacheHitRate !== null ? row.prevCacheHitRate * 100 : null;
    const cacheBarPct = totalPrompt > 0 ? Math.round((row.cacheReadTokens / totalPrompt) * 100) : 0;

    bodyEl.innerHTML =
      (row.cacheDrop
        ? `<div class="agt-mon-drawer-alert">` +
          `<div class="agt-mon-strong" style="margin-bottom:2px">${escapeHtml(strings.drawerDropTitle)}</div>` +
          `<div>${escapeHtml(
            strings.drawerDropDetail(
              prevPct !== null ? `${prevPct.toFixed(1)}%` : '—',
              hitPct !== null ? `${hitPct.toFixed(1)}%` : '—',
              formatMonitorTokens(row.inputTokens)
            )
          )}</div>` +
          `</div>`
        : '') +
      `<div class="agt-mon-drawer-grid">` +
      `<div class="agt-mon-tile">` +
      `<div class="agt-mon-kpi-lbl">${escapeHtml(strings.drawerCacheHit)}</div>` +
      `<div class="agt-mon-drawer-val ${row.cacheDrop ? 'agt-mon-tone-err' : 'agt-mon-tone-ok'}">${
        hitPct !== null ? `${hitPct.toFixed(1)}%` : '—'
      }</div>` +
      `<div class="agt-mon-kpi-sub">${escapeHtml(
        strings.drawerPrevHit(prevPct !== null ? `${prevPct.toFixed(1)}%` : '—')
      )}</div>` +
      `</div>` +
      `<div class="agt-mon-tile">` +
      `<div class="agt-mon-kpi-lbl">${escapeHtml(strings.drawerSpeed)}</div>` +
      `<div class="agt-mon-drawer-val">${
        row.tps !== null ? `${row.tps.toFixed(1)} tok/s` : '—'
      }</div>` +
      `<div class="agt-mon-kpi-sub">${
        row.ttftSec !== null ? `TTFT ${row.ttftSec.toFixed(2)}s` : '—'
      }</div>` +
      `</div>` +
      `<div class="agt-mon-tile">` +
      `<div class="agt-mon-kpi-lbl">${escapeHtml(strings.drawerCost)}</div>` +
      `<div class="agt-mon-drawer-val ${
        row.costUsd !== null && row.costUsd >= 0.5 ? 'agt-mon-tone-warn' : ''
      }">${escapeHtml(formatMonitorCost(row.costUsd, row.costEstimated))}</div>` +
      `<div class="agt-mon-kpi-sub">${escapeHtml(
        strings.drawerPromptTotal(formatMonitorTokens(totalPrompt))
      )}</div>` +
      `</div>` +
      `<div class="agt-mon-tile">` +
      `<div class="agt-mon-kpi-lbl">${escapeHtml(strings.drawerOutput)}</div>` +
      `<div class="agt-mon-drawer-val">${escapeHtml(formatMonitorTokens(row.outputTokens))}</div>` +
      `<div class="agt-mon-kpi-sub">${escapeHtml(
        strings.drawerOutputSplit(
          formatMonitorTokens(row.thinkingOutputTokens),
          formatMonitorTokens(row.responseOutputTokens)
        )
      )}</div>` +
      `</div>` +
      `</div>` +
      `<div class="agt-mon-tile">` +
      `<div class="agt-mon-sec-head">` +
      `<span class="agt-mon-kpi-lbl">${escapeHtml(strings.drawerPromptBreakdown)}</span>` +
      `<span class="agt-mon-strong">${cacheBarPct}%</span>` +
      `</div>` +
      `<div class="agt-mon-bar-track">` +
      `<div class="agt-mon-bar-fill" style="width:${cacheBarPct}%;background:${
        row.cacheDrop ? 'var(--agt-mon-err)' : 'var(--agt-mon-ok)'
      }"></div>` +
      `<div class="agt-mon-bar-fill" style="width:${100 - cacheBarPct}%;background:var(--agt-mon-accent)"></div>` +
      `</div>` +
      `<div class="agt-mon-model-meta">` +
      `<span>${escapeHtml(strings.drawerCacheRead)} <strong>${escapeHtml(formatMonitorTokens(row.cacheReadTokens))}</strong></span>` +
      `<span>${escapeHtml(strings.drawerNewInput)} <strong>${escapeHtml(formatMonitorTokens(row.inputTokens))}</strong></span>` +
      `<span>${escapeHtml(strings.drawerCacheWrite)} <strong>${escapeHtml(formatMonitorTokens(row.cacheWriteTokens))}</strong></span>` +
      `</div>` +
      `</div>`;

    mask.setAttribute('data-open', 'true');
    drawer.setAttribute('data-open', 'true');
  };

  const closeDrawer = (): void => {
    if (!selectedRow && getEl('drawer')?.getAttribute('data-open') !== 'true') return;
    selectedRow = null;
    getEl('drawer-mask')?.setAttribute('data-open', 'false');
    getEl('drawer')?.setAttribute('data-open', 'false');
    if (activeTab === 'requests' && requestsSnap) {
      renderRequestsView();
    }
  };

  const loadRequests = async (force: boolean): Promise<void> => {
    if (!isOpen || isStale()) return;
    const seq = ++reqSeq;
    lastError = '';
    if (!isDaemonRpcAvailable()) {
      lastError = strings.rpcUnavailable;
      renderRequestsView();
      return;
    }

    refreshSessionTitles();
    setBusy(true);
    if (!requestsSnap) renderRequestsView();

    try {
      const trimmedSearch = searchQuery.trim();
      const res = await callDaemon(
        'monitor.queryRequests',
        {
          search: trimmedSearch || undefined,
          model: modelFilter,
          cascadeId: sessionFilter,
          range: requestsRange,
          dropOnly,
          page: currentPage,
          pageSize: MONITOR_DEFAULT_PAGE_SIZE,
          sessionTitles: trimmedSearch ? sessionTitles : undefined,
          force,
        },
        RPC_TIMEOUT_MS
      );
      if (seq !== reqSeq || !isOpen || isStale()) return;
      if (!res.ok || !res.snapshot) {
        lastError = `${strings.errorPrefix}${res.error || 'unknown error'}`;
      } else {
        requestsSnap = res.snapshot;
        currentPage = res.snapshot.page;
      }
    } catch (err) {
      if (seq !== reqSeq || !isOpen || isStale()) return;
      lastError = `${strings.errorPrefix}${err instanceof Error ? err.message : String(err)}`;
    } finally {
      if (seq === reqSeq && !isStale()) {
        setBusy(false);
        renderRequestsView();
      }
    }
  };

  const loadOverview = async (force: boolean): Promise<void> => {
    if (!isOpen || isStale()) return;
    const seq = ++reqSeq;
    lastError = '';
    if (!isDaemonRpcAvailable()) {
      lastError = strings.rpcUnavailable;
      renderOverviewView();
      return;
    }

    setBusy(true);
    if (!overviewSnap) renderOverviewView();

    try {
      const res = await callDaemon(
        'monitor.getOverview',
        {
          range: overviewRange,
          force,
        },
        RPC_TIMEOUT_MS
      );
      if (seq !== reqSeq || !isOpen || isStale()) return;
      if (!res.ok || !res.snapshot) {
        lastError = `${strings.errorPrefix}${res.error || 'unknown error'}`;
      } else {
        overviewSnap = res.snapshot;
      }
    } catch (err) {
      if (seq !== reqSeq || !isOpen || isStale()) return;
      lastError = `${strings.errorPrefix}${err instanceof Error ? err.message : String(err)}`;
    } finally {
      if (seq === reqSeq && !isStale()) {
        setBusy(false);
        renderOverviewView();
      }
    }
  };

  const loadActiveTab = async (force: boolean): Promise<void> => {
    if (activeTab === 'overview') {
      await loadOverview(force);
    } else {
      await loadRequests(force);
    }
  };

  const switchTab = (tab: MonitorTab): void => {
    activeTab = tab;
    closeDropdowns();
    closeDrawer();
    if (!paneEl) return;
    paneEl.querySelectorAll<HTMLElement>('[data-mon-tab]').forEach((btn) => {
      const active = btn.getAttribute('data-mon-tab') === tab;
      btn.setAttribute('data-active', String(active));
      btn.setAttribute('aria-selected', String(active));
    });
    const reqCard = getEl('requests-card');
    const ovCard = getEl('overview-card');
    if (reqCard) reqCard.hidden = tab !== 'requests';
    if (ovCard) ovCard.hidden = tab !== 'overview';
    void loadActiveTab(false);
  };

  const jumpToConversation = (cascadeId: string): void => {
    const cid = cascadeId.trim();
    if (!cid) return;
    closeDrawer();
    closeMonitor();

    const escapedCid = cid.replace(/"/g, '\\"');
    const nativeLink =
      document.querySelector<HTMLElement>(
        `${CONVERSATION_ROW_SELECTOR}[data-cascade-id="${escapedCid}"]`
      ) ??
      document.querySelector<HTMLElement>(`a[href*="/c/${escapedCid}"]`);
    if (nativeLink) {
      nativeLink.click();
      return;
    }

    try {
      const targetPath = `/c/${encodeURIComponent(cid)}`;
      if (window.location.pathname !== targetPath) {
        window.history.pushState(null, '', targetPath);
        window.dispatchEvent(new PopStateEvent('popstate'));
      }
    } catch {
      // Ignore restricted history navigation.
    }
  };

  const openMonitor = (): void => {
    if (isStale()) return;
    const bodyHost = findMainBodyHost();
    if (!bodyHost) return;

    if (!paneEl) {
      paneEl = buildPaneShell();
    }
    if (paneEl.parentElement !== bodyHost) {
      bodyHost.appendChild(paneEl);
    }

    if (activeBodyHost && activeBodyHost !== bodyHost) {
      activeBodyHost.removeAttribute(MONITOR_ACTIVE_ATTR);
    }
    activeBodyHost = bodyHost;
    bodyHost.setAttribute(MONITOR_ACTIVE_ATTR, 'true');

    const navContainer = findSidebarNavContainer();
    const sidebarHost =
      navContainer?.closest<HTMLElement>(SIDEBAR_ROOT_SELECTOR) ?? navContainer?.parentElement ?? null;
    if (activeSidebarHost && activeSidebarHost !== sidebarHost) {
      activeSidebarHost.removeAttribute(MONITOR_NAV_ACTIVE_ATTR);
    }
    activeSidebarHost = sidebarHost;
    sidebarHost?.setAttribute(MONITOR_NAV_ACTIVE_ATTR, 'true');

    paneEl.hidden = false;
    isOpen = true;
    updateNavVisualState();
    switchTab(activeTab);
  };

  const closeMonitor = (): void => {
    if (!isOpen && !activeBodyHost && !activeSidebarHost) return;
    isOpen = false;
    reqSeq += 1;
    if (searchTimer !== null) {
      window.clearTimeout(searchTimer);
      searchTimer = null;
    }
    closeDropdowns();
    closeDrawer();
    if (paneEl) {
      paneEl.hidden = true;
    }
    if (activeBodyHost) {
      activeBodyHost.removeAttribute(MONITOR_ACTIVE_ATTR);
      activeBodyHost = null;
    }
    if (activeSidebarHost) {
      activeSidebarHost.removeAttribute(MONITOR_NAV_ACTIVE_ATTR);
      activeSidebarHost = null;
    }
    if (isLoading) setBusy(false);
    updateNavVisualState();
  };

  const onDocumentClickCapture = (ev: MouseEvent): void => {
    if (!isOpen || isStale()) return;
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target) return;
    if (target.closest(`#${MONITOR_NAV_BTN_ID}`) || target.closest(`#${MONITOR_PANE_ID}`)) {
      return;
    }
    if (
      target.closest(`${SIDEBAR_NAV_SELECTOR} a, ${SIDEBAR_NAV_SELECTOR} button`) ||
      target.closest(CONVERSATION_ROW_SELECTOR) ||
      target.closest('[data-testid="conversation-list-sidebar"] a')
    ) {
      closeMonitor();
    }
  };

  const onDocumentKeyDown = (ev: KeyboardEvent): void => {
    if (!isOpen || isStale() || ev.key !== 'Escape') return;
    if (openDropdown) {
      ev.stopPropagation();
      closeDropdowns();
      return;
    }
    if (selectedRow) {
      ev.stopPropagation();
      closeDrawer();
    }
  };

  const onHistoryNavigate = (): void => {
    if (isOpen) closeMonitor();
  };

  const scheduleNavSync = (): void => {
    if (isStale() || observerTimer !== null) return;
    observerTimer = window.setTimeout(() => {
      observerTimer = null;
      if (!isStale()) ensureNavButton();
    }, OBSERVER_DEBOUNCE_MS);
  };

  ensureNavButton();

  if (typeof MutationObserver === 'function' && document.body) {
    observer = new MutationObserver((mutations) => {
      if (isStale()) return;
      if (navBtn && navBtn.isConnected) return;
      for (const m of mutations) {
        if (m.target instanceof Element) {
          if (m.target.closest(`#${MONITOR_PANE_ID}`)) continue;
        }
        if (m.addedNodes.length > 0) {
          scheduleNavSync();
          return;
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  document.addEventListener('click', onDocumentClickCapture, true);
  document.addEventListener('keydown', onDocumentKeyDown, true);
  window.addEventListener('popstate', onHistoryNavigate);
  window.addEventListener('hashchange', onHistoryNavigate);

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    closeMonitor();
    if (observerTimer !== null) {
      window.clearTimeout(observerTimer);
      observerTimer = null;
    }
    if (searchTimer !== null) {
      window.clearTimeout(searchTimer);
      searchTimer = null;
    }
    observer?.disconnect();
    observer = null;
    document.removeEventListener('click', onDocumentClickCapture, true);
    document.removeEventListener('keydown', onDocumentKeyDown, true);
    window.removeEventListener('popstate', onHistoryNavigate);
    window.removeEventListener('hashchange', onHistoryNavigate);
    navBtn?.remove();
    navBtn = null;
    navBadge = null;
    paneEl?.remove();
    paneEl = null;
    requestsSnap = null;
    overviewSnap = null;
    hostStore = null;
  };

  return {
    dispose,
    open: openMonitor,
    close: closeMonitor,
    isOpen: () => isOpen,
  };
}
