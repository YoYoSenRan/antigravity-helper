import { resolveUiLocale, type ThemeConfig } from '../../../shared/core/config.ts';
import { formatCacheHitPct } from '../../../shared/features/context.ts';
import { applyDigitRoll } from '../../../shared/ui/digit-roll.ts';
import { METRIC_GAP } from '../../../shared/ui/text.ts';
import {
  computeDelta,
  computeHeatLevel,
  computeNiceAxisMax,
  computePeakHourBlock,
  computeRhythmBreakdown,
  formatHomeCount,
  formatHomeDuration,
  formatHomeMetric,
  formatHomeTokens,
  formatLocalDayKey,
  formatProjectDisplayName,
  getHomeStrings,
  HOME_CALENDAR_WEEKS,
  HOME_LATE_NIGHT_WARN_PCT,
  HOME_METRICS,
  HOME_MODEL_HEALTH_SLOTS,
  HOME_RANGES,
  pad2,
  parseLocalDayKey,
  pickMetricValue,
  readHomeLiveSignals,
  resolveHomeStatusBanner,
  type HomeAnalyticsSnapshot,
  type HomeCalendarCell,
  type HomeCallOutcome,
  type HomeHeatmapMode,
  type HomeLiveSignals,
  type HomeLocale,
  type HomeMetric,
  type HomeRange,
  type HomeStatusBanner,
  type HomeStrings,
  type HomeTrendItem,
  type HomeViewTab,
} from '../../../shared/features/home.ts';
import { escapeHtml as _escapeHtml, findHostReduxStore, SELECTORS, type HostReduxStore } from '../../host/adapter.ts';
const escapeHtml = _escapeHtml;
import { subscribeBodyChildList } from '../../host/dom-bus.ts';
import { callDaemon, isDaemonRpcAvailable } from '../../host/rpc.ts';

export const HOME_SEAT_ID = 'agt-home-seat';
export const HOME_PANEL_ID = 'agt-home-panel';
export const HOME_POPOVER_ID = 'agt-home-popover';
export const HOME_PROJECT_TRIGGER_ID = 'agt-home-project-trigger';
export const HOME_TIP_ID = 'agt-home-tip';
export const HOME_ACTIVE_ATTR = 'data-agt-home-active';

const PREFS_STORAGE_KEY = 'agt:home-panel-prefs:v1';
const CLIENT_CACHE_TTL_MS = 30_000;
const REENTER_REFRESH_MIN_MS = 15_000;
const RPC_TIMEOUT_MS = 15_000;
const LIVE_STORE_DEBOUNCE_MS = 150;
const LIVE_CLOCK_TICK_MS = 60_000;
const MODEL_COLOR_VARS = [
  'var(--agt-home-m0)',
  'var(--agt-home-m1)',
  'var(--agt-home-m2)',
  'var(--agt-home-m3)',
  'var(--agt-home-m4)',
  'var(--agt-home-m5)',
] as const;

interface PersistedHomePrefs {
  tab: HomeViewTab;
  range: HomeRange;
  metric: HomeMetric;
  hmMode: HomeHeatmapMode;
  collapsed: boolean;
}

interface HomeMountTarget {
  homeEl: HTMLElement;
  container: HTMLElement;
  insertBeforeNode: ChildNode | null;
  colMaxWidth: string;
}

interface CachedClientEntry {
  snapshot: HomeAnalyticsSnapshot;
  fetchedAtMs: number;
}

export interface MountHomePanelOptions {
  generation?: number;
}

function loadPrefs(): PersistedHomePrefs {
  const defaults: PersistedHomePrefs = {
    tab: 'intensity',
    range: '7d',
    metric: 'tokens',
    hmMode: 'calendar',
    collapsed: false,
  };
  try {
    const raw = Storage.prototype.getItem.call(localStorage, PREFS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<PersistedHomePrefs>;
    if (parsed.tab === 'intensity' || parsed.tab === 'trends') defaults.tab = parsed.tab;
    if (
      parsed.range === 'today' ||
      parsed.range === '7d' ||
      parsed.range === '30d' ||
      parsed.range === 'all'
    ) {
      defaults.range = parsed.range;
    }
    if (parsed.metric === 'tokens' || parsed.metric === 'calls' || parsed.metric === 'minutes') {
      defaults.metric = parsed.metric;
    }
    if (parsed.hmMode === 'calendar' || parsed.hmMode === 'hourly') {
      defaults.hmMode = parsed.hmMode;
    }
    if (typeof parsed.collapsed === 'boolean') {
      defaults.collapsed = parsed.collapsed;
    }
  } catch {
    // Ignore restricted or malformed storage.
  }
  return defaults;
}

function savePrefs(prefs: PersistedHomePrefs): void {
  try {
    Storage.prototype.setItem.call(localStorage, PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota or sandbox errors.
  }
}

function isNodeHiddenOrInert(el: HTMLElement, doc?: Document): boolean {
  const docEl = doc?.documentElement ?? el.ownerDocument?.documentElement ?? null;
  let cur: HTMLElement | null = el;
  while (cur && cur !== docEl) {
    if (cur.hidden) return true;
    if (cur.hasAttribute('inert')) return true;
    if (cur.getAttribute('aria-hidden') === 'true') return true;
    const styleAttr = cur.getAttribute('style') || '';
    if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(styleAttr)) return true;
    cur = cur.parentElement;
  }
  try {
    const rect = el.getBoundingClientRect();
    if (rect.width < 160 || rect.height < 120) return true;
    const cs = window.getComputedStyle?.(el);
    if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0')) {
      return true;
    }
  } catch {
    return true;
  }
  return false;
}

function resolveHostColumnMaxWidth(
  homeEl: HTMLElement,
  stageEl: HTMLElement | null,
  composerEl: HTMLElement | null
): string {
  // 1. Prefer the exact inline max-width expression Antigravity puts on sibling/composer wrappers
  //    (e.g. "max(30vw, var(--max-conversation-width, ...))").
  if (stageEl) {
    for (const child of Array.from(stageEl.children)) {
      if (!(child instanceof HTMLElement) || child.id === HOME_SEAT_ID) continue;
      const mw = child.style.maxWidth?.trim();
      if (mw) return mw;
    }
  }
  if (composerEl) {
    let cur: HTMLElement | null = composerEl;
    while (cur && cur !== homeEl) {
      const mw = cur.style.maxWidth?.trim();
      if (mw) return mw;
      cur = cur.parentElement;
    }
  }
  return '';
}

/**
 * Locates the visible Antigravity Home page container and resolves a resilient insertion slot
 * inside the greeting's scrollable stage right after [data-testid="home-greeting"], sharing the
 * exact host column max-width with the starter prompts and bottom composer.
 */
export function findVisibleHomeMount(doc: Document = document): HomeMountTarget | null {
  try {
    const homes = Array.from(doc.querySelectorAll<HTMLElement>('.agy-home'));
    for (const homeEl of homes) {
      if (!homeEl.isConnected || isNodeHiddenOrInert(homeEl, doc)) continue;

      // Ignore any stale home wrapper that currently hosts an active conversation stream.
      const conv = homeEl.querySelector<HTMLElement>(SELECTORS.conversationView);
      if (conv && !isNodeHiddenOrInert(conv, doc)) continue;

      const greetingEl = homeEl.querySelector<HTMLElement>('[data-testid="home-greeting"]');
      const composerEl =
        homeEl.querySelector<HTMLElement>(SELECTORS.composerBox) ??
        homeEl.querySelector<HTMLElement>(SELECTORS.composerSurface);

      // Primary path: mount directly inside the greeting's own flex stage, right below home-greeting
      // (above the mt-auto starter prompts and inside the stage's px-4 centered column).
      if (greetingEl?.parentElement && homeEl.contains(greetingEl.parentElement)) {
        const stageEl = greetingEl.parentElement;
        // Skip our own mounted seat so repeated syncMount calls stay idempotent instead of calling insertBefore(seat, seat).
        let insertBeforeNode: ChildNode | null = greetingEl.nextSibling;
        while (insertBeforeNode instanceof HTMLElement && insertBeforeNode.id === HOME_SEAT_ID) {
          insertBeforeNode = insertBeforeNode.nextSibling;
        }
        return {
          homeEl,
          container: stageEl,
          insertBeforeNode,
          colMaxWidth: resolveHostColumnMaxWidth(homeEl, stageEl, composerEl),
        };
      }

      // Fallback path when home-greeting is hidden/removed: mount right above the composer wrapper.
      if (composerEl?.parentElement) {
        let anchor: HTMLElement | null = composerEl;
        while (anchor && anchor.parentElement && anchor.parentElement !== homeEl) {
          if (anchor.style.maxWidth?.trim()) break;
          anchor = anchor.parentElement;
        }
        if (anchor?.parentElement) {
          return {
            homeEl,
            container: anchor.parentElement,
            insertBeforeNode: anchor,
            colMaxWidth: resolveHostColumnMaxWidth(homeEl, anchor.parentElement, composerEl),
          };
        }
      }
    }
  } catch {
    // Ignore transient DOM layout states during route transitions.
  }
  return null;
}

function readHostProjectNames(store: HostReduxStore | null): Map<string, string> {
  const map = new Map<string, string>();
  if (!store) return map;
  try {
    const state = store.getState();
    if (!state || typeof state !== 'object') return map;
    const sidebarProjects = state.sidebarProjects as { projects?: unknown } | undefined;
    const list = Array.isArray(sidebarProjects?.projects) ? sidebarProjects.projects : [];
    for (const item of list) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as { id?: unknown; name?: unknown };
      if (
        typeof rec.id === 'string' &&
        typeof rec.name === 'string' &&
        rec.id.trim() &&
        rec.name.trim()
      ) {
        map.set(rec.id.trim(), rec.name.trim());
      }
    }
  } catch {
    // Ignore transient Redux store errors.
  }
  return map;
}

function formatSuccessRatePct(calls: number, errors: number): number {
  if (calls <= 0) return 100;
  const ok = Math.max(0, calls - Math.max(0, errors));
  return Math.round((ok / calls) * 1000) / 10;
}

function renderSparklineSvg(values: readonly number[], colorVar: string, gradId: string): string {
  const vals = values.length >= 2 ? values : [0, values[0] ?? 0];
  let maxVal = 0;
  for (const v of vals) {
    if (Number.isFinite(v) && v > maxVal) maxVal = v;
  }
  const W = 160;
  const H = 22;
  const padY = 2;
  const n = vals.length;
  const pts = vals.map((raw, i) => {
    const v = Number.isFinite(raw) && raw > 0 ? raw : 0;
    const x = n <= 1 ? W : (i / (n - 1)) * W;
    const y = maxVal > 0 ? H - padY - (v / maxVal) * (H - padY * 2) : H - padY;
    return [x, y] as const;
  });
  const lineD = pts
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`)
    .join(' ');
  const areaD = `${lineD} L${W} ${H} L0 ${H} Z`;
  return (
    `<svg class="agt-home-spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">` +
    `<defs>` +
    `<linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0%" stop-color="${colorVar}" stop-opacity="0.22" />` +
    `<stop offset="100%" stop-color="${colorVar}" stop-opacity="0" />` +
    `</linearGradient>` +
    `</defs>` +
    `<path d="${areaD}" fill="url(#${gradId})" />` +
    `<path d="${lineD}" fill="none" stroke="${colorVar}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" />` +
    `</svg>`
  );
}

function renderLoadingHtml(): string {
  return (
    `<div class="agt-home-metrics">` +
    [0, 1, 2, 3]
      .map(
        () =>
          `<div class="agt-home-metric">` +
          `<div class="agt-home-skel agt-home-skel-sm"></div>` +
          `<div class="agt-home-skel agt-home-skel-lg"></div>` +
          `<div class="agt-home-skel agt-home-skel-md"></div>` +
          `<div class="agt-home-skel agt-home-skel-spark"></div>` +
          `</div>`
      )
      .join('') +
    `</div>` +
    `<div class="agt-home-viz">` +
    `<div class="agt-home-viz-head">` +
    `<div class="agt-home-skel agt-home-skel-pill"></div>` +
    `<div class="agt-home-skel agt-home-skel-md"></div>` +
    `</div>` +
    `<div class="agt-home-skel agt-home-skel-grid"></div>` +
    `</div>`
  );
}

function renderEmptyHtml(s: HomeStrings): string {
  return (
    `<div class="agt-home-empty">` +
    `<div class="agt-home-empty-icon" aria-hidden="true">` +
    `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">` +
    `<path d="M3 12h4l3-7 4 14 3-7h4" />` +
    `</svg>` +
    `</div>` +
    `<div class="agt-home-empty-title">${escapeHtml(s.emptyTitle)}</div>` +
    `<div class="agt-home-empty-desc">${escapeHtml(s.emptyDesc)}</div>` +
    `</div>`
  );
}

function renderErrorHtml(s: HomeStrings, message: string): string {
  return (
    `<div class="agt-home-empty">` +
    `<div class="agt-home-empty-title">${escapeHtml(s.errorTitle)}</div>` +
    (message ? `<div class="agt-home-empty-desc">${escapeHtml(message)}</div>` : '') +
    `<button type="button" class="agt-home-retry-btn" data-home-action="retry">${escapeHtml(s.retryBtn)}</button>` +
    `</div>`
  );
}

function renderCollapsedBarHtml(
  snap: HomeAnalyticsSnapshot | null,
  banner: HomeStatusBanner | null,
  loading: boolean,
  errorMsg: string,
  locale: HomeLocale,
  s: HomeStrings
): string {
  const expandBtn =
    `<button type="button" class="agt-home-icon-btn" data-home-action="toggleCollapse" title="${escapeHtml(s.expandTitle)}" aria-label="${escapeHtml(s.expandTitle)}">` +
    `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 6.25L8 9.75l3.5-3.5" /></svg>` +
    `</button>`;

  if (
    !snap ||
    !banner ||
    (snap.summary.calls === 0 && snap.summary.tokens === 0 && snap.streak.activeDays52w === 0)
  ) {
    const statusText = loading
      ? locale === 'zh'
        ? '正在统计本地会话…'
        : 'Loading local activity…'
      : errorMsg
        ? s.errorTitle
        : s.emptyTitle;
    return (
      `<div class="agt-home-collapsed">` +
      `<div class="agt-home-collapsed-main">` +
      `<span class="agt-home-collapsed-strong">${escapeHtml(s.tabIntensity)}</span>` +
      `<span class="agt-home-collapsed-muted">${escapeHtml(statusText)}</span>` +
      `</div>` +
      expandBtn +
      `</div>`
    );
  }

  const sum = snap.summary;
  const okRate = formatSuccessRatePct(sum.calls, sum.errors).toFixed(1);
  const callsSummary = s.formatCollapsedCalls(formatHomeCount(sum.calls, locale), okRate);
  const streakSummary = `${s.streakPrefix}${snap.streak.currentDays}${locale === 'zh' ? ` ${s.daysUnit}` : s.daysUnit}`;

  return (
    `<div class="agt-home-collapsed">` +
    `<div class="agt-home-collapsed-main">` +
    `<span class="agt-home-pace" data-tone="${banner.tone}">${escapeHtml(banner.label)}</span>` +
    `<span class="agt-home-collapsed-muted">${escapeHtml(s.collapsedRanges[snap.range])}</span>` +
    `<strong class="agt-home-collapsed-strong" data-agt-roll-key="home:col:active-time" data-agt-roll-val="${sum.minutes}">${escapeHtml(formatHomeDuration(sum.minutes, locale))}</strong>` +
    `<strong class="agt-home-collapsed-strong" data-agt-roll-key="home:col:tokens" data-agt-roll-val="${sum.tokens}">${escapeHtml(formatHomeTokens(sum.tokens, locale))}</strong>` +
    `<span class="agt-home-collapsed-muted" data-agt-roll-key="home:col:calls" data-agt-roll-val="${sum.calls}">${escapeHtml(callsSummary)}</span>` +
    `<span class="agt-home-collapsed-muted" data-agt-roll-key="home:col:streak" data-agt-roll-val="${snap.streak.currentDays}">${escapeHtml(streakSummary)}</span>` +
    `</div>` +
    expandBtn +
    `</div>`
  );
}

function renderMetricsStripHtml(
  snap: HomeAnalyticsSnapshot,
  projectNameMap: ReadonlyMap<string, string>,
  locale: HomeLocale,
  s: HomeStrings
): string {
  const sum = snap.summary;
  const dMin =
    snap.range === 'all'
      ? { pct: null, dir: 'flat' as const }
      : computeDelta(sum.minutes, snap.previous?.minutes);
  const dTok =
    snap.range === 'all'
      ? { pct: null, dir: 'flat' as const }
      : computeDelta(sum.tokens, snap.previous?.tokens);

  const fmtDelta = (d: { pct: number | null; dir: 'up' | 'down' | 'flat' }): string => {
    if (snap.range === 'all') return s.allPeriodBadge;
    if (d.pct === null) return '—';
    if (d.pct === 0) return '0%';
    return `${d.pct > 0 ? '+' : ''}${d.pct.toFixed(1)}%`;
  };

  const denomDays = Math.max(1, snap.range === 'all' ? sum.activeDays : sum.spanDays);
  const avgMin = sum.minutes / denomDays;
  const timeRhythm = computeRhythmBreakdown(snap.hourlyMatrix, 'minutes');
  const latePct = timeRhythm.lateNightPct;
  const lateWarn = latePct >= HOME_LATE_NIGHT_WARN_PCT;
  const tipSep = locale === 'zh' ? '，' : ', ';
  const tile1SubHtml =
    `<span data-agt-roll-key="home:sub-avg-min" data-agt-roll-val="${avgMin.toFixed(2)}">${escapeHtml(`${s.dailyAvgPrefix}${formatHomeDuration(avgMin, locale)}`)}</span>${METRIC_GAP}` +
    `<span${lateWarn ? ' class="agt-home-warn-txt"' : ''} data-agt-roll-key="home:sub-late-pct" data-agt-roll-val="${latePct}">${escapeHtml(`${s.lateNightPrefix}${latePct}%`)}</span>`;
  const tile1SubTitle = `${s.dailyAvgPrefix}${formatHomeDuration(avgMin, locale)}${tipSep}${s.lateNightPrefix}${latePct}%`;

  const cacheRateText =
    sum.cacheHitRate !== null ? formatCacheHitPct(sum.cacheHitRate * 100) : '—';
  const tile2Sub = `${s.cacheRatePrefix}${cacheRateText}${METRIC_GAP}${s.outputShortPrefix}${formatHomeTokens(sum.output, locale)}`;

  const okRate = formatSuccessRatePct(sum.calls, sum.errors);
  const sessionsText = `${formatHomeCount(sum.sessions, locale)} ${s.sessionsUnit}`;
  let tile3SubHtml = `<span data-agt-roll-key="home:sub-sessions" data-agt-roll-val="${sum.sessions}">${escapeHtml(sessionsText)}</span>`;
  let tile3SubTitle = sessionsText;
  if (sum.errors > 0) {
    const okLabel = `${okRate.toFixed(1)}%${s.okRateSuffix}`;
    const errLabel = `${formatHomeCount(sum.errors, locale)}${s.errorsSuffix}`;
    tile3SubHtml = `<span class="agt-home-ok-txt" data-agt-roll-key="home:sub-ok-rate" data-agt-roll-val="${okRate.toFixed(1)}">${escapeHtml(okLabel)}</span>${METRIC_GAP}<span class="agt-home-err-txt" data-agt-roll-key="home:sub-errors" data-agt-roll-val="${sum.errors}">${escapeHtml(errLabel)}</span>`;
    tile3SubTitle = `${okLabel}${tipSep}${errLabel}`;
  } else if (sum.calls > 0) {
    tile3SubHtml = `<span class="agt-home-ok-txt">${escapeHtml(s.stableAllText)}</span>${METRIC_GAP}<span data-agt-roll-key="home:sub-sessions" data-agt-roll-val="${sum.sessions}">${escapeHtml(sessionsText)}</span>`;
    tile3SubTitle = `${s.stableAllText}${tipSep}${sessionsText}`;
  }

  const activeDaysRatio =
    snap.range === 'all'
      ? `${sum.activeDays} ${s.daysUnit}`
      : `${sum.activeDays}/${sum.spanDays} ${s.daysUnit}`;
  const streakVal = `${s.streakPrefix}${snap.streak.currentDays}${locale === 'zh' ? ` ${s.daysUnit}` : s.daysUnit}`;

  let focusSub = '—';
  let focusSubHtml = '—';
  if (snap.projectId === 'all' && sum.topProjectId) {
    const focusProjectName = formatProjectDisplayName(sum.topProjectId, projectNameMap, locale);
    focusSub = `${s.focusProjectPrefix}${focusProjectName}`;
    focusSubHtml =
      `${escapeHtml(s.focusProjectPrefix)}` +
      `<span class="agt-home-focus-project">${escapeHtml(focusProjectName)}</span>`;
  } else if (sum.topModel) {
    focusSub = `${s.favModelPrefix}${sum.topModel}`;
    focusSubHtml = escapeHtml(focusSub);
  }

  const streakBarsHtml = snap.sparkline.active14d
    .map((on) => `<span class="agt-home-streak-bar" data-on="${on}"></span>`)
    .join('');

  return (
    `<div class="agt-home-metrics">` +
    `<div class="agt-home-metric">` +
    `<div class="agt-home-metric-body">` +
    `<div class="agt-home-metric-top">` +
    `<span class="agt-home-metric-lbl">${escapeHtml(s.tileActiveTime)}</span>` +
    `<span class="agt-home-delta" data-dir="${dMin.dir}" data-agt-roll-key="home:delta-min" data-agt-roll-val="${dMin.pct ?? ''}">${escapeHtml(fmtDelta(dMin))}</span>` +
    `</div>` +
    `<div class="agt-home-metric-val" data-agt-roll-key="home:active-time" data-agt-roll-val="${sum.minutes}">${escapeHtml(formatHomeDuration(sum.minutes, locale))}</div>` +
    `<div class="agt-home-metric-sub" title="${escapeHtml(tile1SubTitle)}">${tile1SubHtml}</div>` +
    `</div>` +
    renderSparklineSvg(snap.sparkline.minutes, 'var(--agt-home-accent)', 'agt-home-sp-min') +
    `</div>` +
    `<div class="agt-home-metric">` +
    `<div class="agt-home-metric-body">` +
    `<div class="agt-home-metric-top">` +
    `<span class="agt-home-metric-lbl">${escapeHtml(s.tileTotalTokens)}</span>` +
    `<span class="agt-home-delta" data-dir="${dTok.dir}" data-agt-roll-key="home:delta-tok" data-agt-roll-val="${dTok.pct ?? ''}">${escapeHtml(fmtDelta(dTok))}</span>` +
    `</div>` +
    `<div class="agt-home-metric-val" data-agt-roll-key="home:tokens" data-agt-roll-val="${sum.tokens}">${escapeHtml(formatHomeTokens(sum.tokens, locale))}</div>` +
    `<div class="agt-home-metric-sub" data-agt-roll-key="home:sub-tokens" title="${escapeHtml(tile2Sub)}">${escapeHtml(tile2Sub)}</div>` +
    `</div>` +
    renderSparklineSvg(snap.sparkline.tokens, 'var(--agt-home-m0)', 'agt-home-sp-tok') +
    `</div>` +
    `<div class="agt-home-metric">` +
    `<div class="agt-home-metric-body">` +
    `<div class="agt-home-metric-top">` +
    `<span class="agt-home-metric-lbl">${escapeHtml(s.tileRequestsHealth)}</span>` +
    `</div>` +
    `<div class="agt-home-metric-val" data-agt-roll-key="home:calls" data-agt-roll-val="${sum.calls}">${escapeHtml(formatHomeMetric('calls', sum, locale))}</div>` +
    `<div class="agt-home-metric-sub" title="${escapeHtml(tile3SubTitle)}">${tile3SubHtml}</div>` +
    `</div>` +
    renderSparklineSvg(snap.sparkline.calls, 'var(--agt-home-ok)', 'agt-home-sp-req') +
    `</div>` +
    `<div class="agt-home-metric">` +
    `<div class="agt-home-metric-body">` +
    `<div class="agt-home-metric-top">` +
    `<span class="agt-home-metric-lbl">${escapeHtml(s.tileStreakFocus)}</span>` +
    `<span class="agt-home-metric-ratio" data-agt-roll-key="home:ratio-days" data-agt-roll-val="${sum.activeDays}">${escapeHtml(activeDaysRatio)}</span>` +
    `</div>` +
    `<div class="agt-home-metric-val" data-agt-roll-key="home:streak" data-agt-roll-val="${snap.streak.currentDays}">${escapeHtml(streakVal)}</div>` +
    `<div class="agt-home-metric-sub" title="${escapeHtml(focusSub)}">${focusSubHtml}</div>` +
    `</div>` +
    `<div class="agt-home-streak-bars" aria-hidden="true">${streakBarsHtml}</div>` +
    `</div>` +
    `</div>`
  );
}

function renderCalendarHeatmapHtml(
  snap: HomeAnalyticsSnapshot,
  metric: HomeMetric,
  selectedDay: string | null,
  s: HomeStrings
): string {
  const cells = snap.calendar;
  const maxVal = Math.max(0, ...cells.map((c) => pickMetricValue(metric, c)));
  const byDate = new Map<string, HomeCalendarCell>();
  for (const c of cells) byDate.set(c.date, c);

  const todayKey = formatLocalDayKey(snap.generatedAtMs);
  const startDate = cells.length > 0 ? parseLocalDayKey(cells[0].date) : new Date(snap.generatedAtMs);
  const weeks = HOME_CALENDAR_WEEKS;
  const colDates: string[] = [];

  interface GridSlot {
    date: string;
    isFuture: boolean;
    isToday: boolean;
    lv: 0 | 1 | 2 | 3 | 4;
  }
  const grid: GridSlot[][] = Array.from({ length: 7 }, () => []);

  for (let w = 0; w < weeks; w += 1) {
    for (let r = 0; r < 7; r += 1) {
      const d = new Date(startDate);
      d.setDate(startDate.getDate() + w * 7 + r);
      const key = formatLocalDayKey(d.getTime());
      if (r === 0) colDates.push(key);
      const isFuture = key > todayKey;
      const cell = byDate.get(key);
      const val = cell ? pickMetricValue(metric, cell) : 0;
      grid[r].push({
        date: key,
        isFuture,
        isToday: key === todayKey,
        lv: isFuture ? 0 : computeHeatLevel(val, maxVal),
      });
    }
  }

  let cellsHtml = '';
  for (let r = 0; r < 7; r += 1) {
    cellsHtml += `<span class="agt-home-day-lbl">${escapeHtml(s.weekdayShort[r] ?? '')}</span>`;
    for (let w = 0; w < weeks; w += 1) {
      const slot = grid[r][w];
      if (slot.isFuture) {
        cellsHtml += `<span class="agt-home-cell" data-future="true"></span>`;
      } else {
        const isSel = selectedDay === slot.date;
        cellsHtml += `<button type="button" class="agt-home-cell" data-cal-day="${slot.date}" data-lv="${slot.lv}" data-selected="${isSel}" data-today="${slot.isToday}" aria-label="${escapeHtml(s.formatDayTitle(slot.date))}"></button>`;
      }
    }
  }

  const markIndices = [0, 13, 26, 39, weeks - 1];
  const marksHtml = markIndices
    .map((idx) => {
      const rawKey = idx === weeks - 1 ? todayKey : (colDates[idx] ?? todayKey);
      return `<span>${escapeHtml(s.formatDayPadded(rawKey))}</span>`;
    })
    .join('');

  return (
    `<div class="agt-home-scroll">` +
    `<div class="agt-home-cal52-inner">` +
    `<div class="agt-home-cal52-grid">${cellsHtml}</div>` +
    `<div class="agt-home-cal52-dates">${marksHtml}</div>` +
    `</div>` +
    `</div>`
  );
}

function renderHourlyHeatmapHtml(
  snap: HomeAnalyticsSnapshot,
  metric: HomeMetric,
  s: HomeStrings
): string {
  const matrix = snap.hourlyMatrix;
  let maxVal = 0;
  for (let r = 0; r < 7; r += 1) {
    for (let h = 0; h < 24; h += 1) {
      const v = pickMetricValue(metric, matrix[r][h]);
      if (v > maxVal) maxVal = v;
    }
  }
  const peak = computePeakHourBlock(matrix, metric);
  const peakHours = peak.hasActivity
    ? new Set([0, 1, 2, 3].map((k) => (peak.startHour + k) % 24))
    : new Set<number>();

  let rowsHtml = '';
  for (let r = 0; r < 7; r += 1) {
    const dayName = s.weekdayFull[r] ?? '';
    rowsHtml += `<span class="agt-home-day-lbl">${escapeHtml(dayName)}</span>`;
    for (let h = 0; h < 24; h += 1) {
      const v = pickMetricValue(metric, matrix[r][h]);
      const lv = computeHeatLevel(v, maxVal);
      const isPeak = peakHours.has(h) && lv > 0;
      rowsHtml += `<button type="button" class="agt-home-hr-cell" data-hr-row="${r}" data-hr-col="${h}" data-lv="${lv}" data-peak="${isPeak}" aria-label="${escapeHtml(`${dayName} ${pad2(h)}:00`)}"></button>`;
    }
  }

  const axisHtml =
    `<span></span>` +
    Array.from({ length: 24 }, (_, h) => `<span>${h % 3 === 0 ? pad2(h) : ''}</span>`).join('');

  const rhythm = computeRhythmBreakdown(matrix, metric);
  const rhythmRowsHtml = rhythm.buckets
    .map((b) => {
      const warnLate = b.isLateNight && b.pct >= HOME_LATE_NIGHT_WARN_PCT;
      return (
        `<div class="agt-home-rhythm-row">` +
        `<div class="agt-home-rhythm-row-head">` +
        `<span>${escapeHtml(s.rhythmLabels[b.id])}</span>` +
        `<span class="agt-home-rhythm-pct" data-late="${warnLate}">${b.pct}%</span>` +
        `</div>` +
        `<div class="agt-home-rhythm-track"><div class="agt-home-rhythm-fill" data-late="${warnLate}" style="width:${b.pct}%"></div></div>` +
        `</div>`
      );
    })
    .join('');

  const wkDayText = rhythm.hasActivity ? `${s.weekdayPrefix}${rhythm.weekdayPct}%` : `${s.weekdayPrefix}—`;
  const wkEndText = rhythm.hasActivity ? `${s.weekendPrefix}${rhythm.weekendPct}%` : `${s.weekendPrefix}—`;

  return (
    `<div class="agt-home-hourly-split">` +
    `<div class="agt-home-scroll">` +
    `<div class="agt-home-hr-grid">${rowsHtml}</div>` +
    `<div class="agt-home-hr-axis">${axisHtml}</div>` +
    `</div>` +
    `<div class="agt-home-rhythm">` +
    `<div class="agt-home-rhythm-head">` +
    `<span class="agt-home-rhythm-title">${escapeHtml(s.peakWindowTitle)}</span>` +
    `<strong class="agt-home-rhythm-peak">${escapeHtml(peak.label)}</strong>` +
    `</div>` +
    `<div class="agt-home-rhythm-list">${rhythmRowsHtml}</div>` +
    `<div class="agt-home-rhythm-foot">` +
    `<span>${escapeHtml(wkDayText)}</span>` +
    `<span>${escapeHtml(wkEndText)}</span>` +
    `</div>` +
    `</div>` +
    `</div>`
  );
}

function renderIntensityViewHtml(
  snap: HomeAnalyticsSnapshot,
  hmMode: HomeHeatmapMode,
  metric: HomeMetric,
  selectedDay: string | null,
  locale: HomeLocale,
  s: HomeStrings
): string {
  const selCell = selectedDay ? snap.calendar.find((c) => c.date === selectedDay) ?? null : null;
  const leftFoot = selCell
    ? s.formatSelectedDayFoot(
        s.formatDayTitle(selCell.date),
        formatHomeDuration(selCell.minutes, locale),
        formatHomeTokens(selCell.tokens, locale),
        formatHomeCount(selCell.calls, locale)
      )
    : hmMode === 'calendar'
      ? s.formatCalendarFoot(snap.streak.activeDays52w, snap.streak.longestDays)
      : s.hourlyFootNote;

  const metricBtns = HOME_METRICS.map(
    (m) =>
      `<button type="button" class="agt-home-seg-btn" data-home-set="metric" data-val="${m}" data-active="${metric === m}" aria-pressed="${metric === m}">${escapeHtml(s.metrics[m])}</button>`
  ).join('');

  return (
    `<div class="agt-home-viz">` +
    `<div class="agt-home-viz-head">` +
    `<div class="agt-home-viz-ctrls">` +
    `<div class="agt-home-seg" role="group">` +
    `<button type="button" class="agt-home-seg-btn" data-home-set="hmMode" data-val="calendar" data-active="${hmMode === 'calendar'}" aria-pressed="${hmMode === 'calendar'}">${escapeHtml(s.hmCalendar)}</button>` +
    `<button type="button" class="agt-home-seg-btn" data-home-set="hmMode" data-val="hourly" data-active="${hmMode === 'hourly'}" aria-pressed="${hmMode === 'hourly'}">${escapeHtml(s.hmHourly)}</button>` +
    `</div>` +
    `<div class="agt-home-seg" role="group">${metricBtns}</div>` +
    `</div>` +
    `<div class="agt-home-legend" aria-hidden="true">` +
    `<span>${escapeHtml(s.legendLow)}</span>` +
    `<i class="agt-home-swatch" data-lv="0"></i>` +
    `<i class="agt-home-swatch" data-lv="1"></i>` +
    `<i class="agt-home-swatch" data-lv="2"></i>` +
    `<i class="agt-home-swatch" data-lv="3"></i>` +
    `<i class="agt-home-swatch" data-lv="4"></i>` +
    `<span>${escapeHtml(s.legendHigh)}</span>` +
    `</div>` +
    `</div>` +
    (hmMode === 'calendar'
      ? renderCalendarHeatmapHtml(snap, metric, selectedDay, s)
      : renderHourlyHeatmapHtml(snap, metric, s)) +
    `<div class="agt-home-foot">` +
    `<span class="agt-home-foot-left">${escapeHtml(leftFoot)}</span>` +
    `<span class="agt-home-foot-right">${escapeHtml(s.localOnlyNote)}</span>` +
    `</div>` +
    `</div>`
  );
}

function buildHealthSlots(outcomes: readonly HomeCallOutcome[]): Array<'ok' | 'err' | 'idle'> {
  const trimmed = outcomes.slice(-HOME_MODEL_HEALTH_SLOTS);
  const padCount = Math.max(0, HOME_MODEL_HEALTH_SLOTS - trimmed.length);
  const slots: Array<'ok' | 'err' | 'idle'> = [];
  for (let i = 0; i < padCount; i += 1) slots.push('idle');
  for (const st of trimmed) slots.push(st);
  return slots;
}

function renderTrendsViewHtml(
  snap: HomeAnalyticsSnapshot,
  metric: HomeMetric,
  locale: HomeLocale,
  s: HomeStrings
): string {
  const { isHourly, items } = snap.trend;
  const rawMax = Math.max(0, ...items.map((it) => pickMetricValue(metric, it)));
  const axisMax = computeNiceAxisMax(rawMax || 1);

  const W = 800;
  const H = 148;
  const padL = 64;
  const padR = 10;
  const padT = 12;
  const padB = 24;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const colW = plotW / Math.max(1, items.length);
  const barW = Math.max(5, Math.min(28, colW * 0.56));

  let gridLines = '';
  for (const frac of [0, 0.5, 1]) {
    const y = padT + plotH * (1 - frac);
    const val = axisMax * frac;
    const lbl =
      frac === 0
        ? '0'
        : metric === 'tokens'
          ? formatHomeTokens(val, locale)
          : metric === 'calls'
            ? formatHomeCount(val, locale)
            : formatHomeDuration(val, locale);
    gridLines += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" class="agt-home-chart-grid"${frac === 0 ? '' : ' stroke-dasharray="3 3"'} />`;
    gridLines += `<text x="${padL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="agt-home-chart-tick">${escapeHtml(lbl)}</text>`;
  }

  let barsSvg = '';
  items.forEach((it, idx) => {
    const cx = padL + (idx + 0.5) * colW;
    const x = cx - barW / 2;
    const v = pickMetricValue(metric, it);
    const totalH = v > 0 ? Math.max(3, (v / axisMax) * plotH) : 0;

    let barInner = '';
    if (metric === 'tokens' && it.tokens > 0) {
      const hCache = (it.cacheRead / it.tokens) * totalH;
      const hIn = (it.input / it.tokens) * totalH;
      const hOut = Math.max(2, totalH - hCache - hIn);
      const yCache = padT + plotH - hCache;
      const yIn = yCache - hIn;
      const yOut = Math.max(padT, yIn - hOut);
      barInner =
        `<rect x="${x.toFixed(1)}" y="${yCache.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1, hCache).toFixed(1)}" rx="1.5" class="agt-home-bar-cache" />` +
        `<rect x="${x.toFixed(1)}" y="${yIn.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1, hIn).toFixed(1)}" class="agt-home-bar-in" />` +
        `<rect x="${x.toFixed(1)}" y="${yOut.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(2, hOut).toFixed(1)}" rx="1.5" class="agt-home-bar-out" />`;
    } else if (totalH > 0) {
      const y = padT + plotH - totalH;
      barInner = `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${totalH.toFixed(1)}" rx="2" class="agt-home-bar-solid" />`;
    }

    let showTick = false;
    let tickText = '';
    if (isHourly) {
      showTick = idx % 4 === 0;
      tickText = showTick ? s.formatHourShort(idx) : '';
    } else {
      showTick =
        items.length <= 7
          ? true
          : items.length <= 14
            ? idx === 0 || idx === items.length - 1 || (idx % 2 === 0 && idx < items.length - 1)
            : idx === 0 || idx === items.length - 1 || (idx % 5 === 0 && idx < items.length - 2);
      tickText = showTick ? s.formatDayShort(it.key) : '';
    }

    const xTick = showTick
      ? `<text x="${cx.toFixed(1)}" y="${H - 5}" text-anchor="middle" class="agt-home-chart-tick">${escapeHtml(tickText)}</text>`
      : '';

    barsSvg +=
      `<g class="agt-home-trend-col" data-trend-idx="${idx}">` +
      `<rect class="agt-home-bar-hit" x="${(padL + idx * colW).toFixed(1)}" y="${padT}" width="${colW.toFixed(1)}" height="${plotH}" rx="3" />` +
      barInner +
      xTick +
      `</g>`;
  });

  const metricBtns = HOME_METRICS.map(
    (m) =>
      `<button type="button" class="agt-home-seg-btn" data-home-set="metric" data-val="${m}" data-active="${metric === m}" aria-pressed="${metric === m}">${escapeHtml(s.metrics[m])}</button>`
  ).join('');

  const tokenLegend =
    metric === 'tokens'
      ? `<div class="agt-home-token-legend" aria-hidden="true">` +
        `<span><i class="agt-home-swatch agt-home-sw-out"></i>${escapeHtml(s.legendOutput)}</span>` +
        `<span><i class="agt-home-swatch agt-home-sw-in"></i>${escapeHtml(s.legendInput)}</span>` +
        `<span><i class="agt-home-swatch agt-home-sw-cache"></i>${escapeHtml(s.legendCache)}</span>` +
        `</div>`
      : '';

  const sortedModels = [...snap.models].sort(
    (a, b) => pickMetricValue(metric, b) - pickMetricValue(metric, a)
  );
  const modelSum = Math.max(
    1,
    sortedModels.reduce((acc, m) => acc + pickMetricValue(metric, m), 0)
  );

  const modelsRowsHtml = sortedModels
    .map((m, idx) => {
      const val = pickMetricValue(metric, m);
      const share = (val / modelSum) * 100;
      const colorVar = MODEL_COLOR_VARS[idx % MODEL_COLOR_VARS.length];
      const displayName = m.id === 'Other' ? s.otherModel : m.id;
      const cacheStr =
        m.cacheHitRate !== null
          ? `${METRIC_GAP}${s.cacheShort} ${formatCacheHitPct(m.cacheHitRate * 100)}`
          : '';
      const okPct = formatSuccessRatePct(m.calls, m.errors).toFixed(1);
      const pips = buildHealthSlots(m.recentOutcomes)
        .map((st) => `<span class="agt-home-health-pip" data-st="${st}"></span>`)
        .join('');

      return (
        `<div class="agt-home-model-row">` +
        `<div class="agt-home-model-name-wrap">` +
        `<span class="agt-home-model-dot" style="background:${colorVar}"></span>` +
        `<span class="agt-home-model-name" title="${escapeHtml(displayName)}">${escapeHtml(displayName)}</span>` +
        `</div>` +
        `<div class="agt-home-health-strip" data-health-model="${escapeHtml(displayName)}" data-health-ok="${okPct}" data-health-err="${m.errors}" data-health-calls="${m.calls}">${pips}</div>` +
        `<div class="agt-home-model-track"><div class="agt-home-model-fill" style="width:${share.toFixed(1)}%;background:${colorVar}"></div></div>` +
        `<div class="agt-home-model-meta">` +
        `<span class="agt-home-model-ok" data-has-err="${m.errors > 0}">${okPct}%</span>` +
        `<span class="agt-home-model-detail">${escapeHtml(`${formatHomeMetric(metric, m, locale)}${cacheStr}`)}</span>` +
        `<span class="agt-home-model-share">${share.toFixed(1)}%</span>` +
        `</div>` +
        `</div>`
      );
    })
    .join('');

  return (
    `<div class="agt-home-viz">` +
    `<div class="agt-home-viz-head">` +
    `<div class="agt-home-viz-ctrls">` +
    `<span class="agt-home-sec-title">${escapeHtml(isHourly ? s.trendHourlyTitle : s.trendDailyTitle)}</span>` +
    `<div class="agt-home-seg" role="group">${metricBtns}</div>` +
    `</div>` +
    tokenLegend +
    `</div>` +
    `<div class="agt-home-scroll">` +
    `<svg class="agt-home-chart-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeHtml(isHourly ? s.trendHourlyTitle : s.trendDailyTitle)}">` +
    gridLines +
    barsSvg +
    `</svg>` +
    `</div>` +
    `<div class="agt-home-models">` +
    `<div class="agt-home-models-head">` +
    `<span class="agt-home-sec-title">${escapeHtml(s.modelsTitle)}</span>` +
    `<span class="agt-home-foot-right">${escapeHtml(s.modelsHealthHint)}</span>` +
    `</div>` +
    modelsRowsHtml +
    `</div>` +
    `</div>`
  );
}

/**
 * Mounts the Home work intensity panel on Antigravity's Home screen (.agy-home) and cleanly
 * unmounts/parks it whenever the user navigates into a conversation or disables the feature.
 */
export function mountHomePanel(config: ThemeConfig, options?: MountHomePanelOptions): () => void {
  const expectedGen = options?.generation;
  const isStale = (): boolean =>
    disposed || (expectedGen !== undefined && globalThis.__AGT_GEN__ !== expectedGen);

  let disposed = false;
  const locale: HomeLocale = resolveUiLocale(config);
  const strings = getHomeStrings(locale);
  const prefs = loadPrefs();

  let tab: HomeViewTab = prefs.tab;
  let range: HomeRange = prefs.range;
  let metric: HomeMetric = prefs.metric;
  let hmMode: HomeHeatmapMode = prefs.hmMode;
  let collapsed: boolean = prefs.collapsed;
  let projectId = 'all';
  let selectedDay: string | null = null;
  let popoverOpen = false;

  let snapshot: HomeAnalyticsSnapshot | null = null;
  let loading = false;
  let errorMsg = '';
  let requestSeq = 0;
  let lastMountedAt = 0;
  let lastUnmountedAt = 0;
  let cachedStore: HostReduxStore | null = null;
  let unsubscribeStore: (() => void) | null = null;
  let subscribedStore: HostReduxStore | null = null;
  let lastTrajectoryRef: unknown = undefined;
  let lastConversationRef: unknown = undefined;
  let lastBannerSig = '';
  let liveDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let liveClockTimer: ReturnType<typeof setInterval> | null = null;
  const clientCache = new Map<string, CachedClientEntry>();

  let seatEl: HTMLDivElement | null = null;
  let panelEl: HTMLElement | null = null;
  let tipEl: HTMLDivElement | null = null;
  let popoverEl: HTMLDivElement | null = null;
  let activeHomeEl: HTMLElement | null = null;
  let syncTimer: ReturnType<typeof setTimeout> | null = null;

  const persistPrefs = (): void => {
    savePrefs({ tab, range, metric, hmMode, collapsed });
  };

  const ensureTipEl = (): HTMLDivElement => {
    if (tipEl && tipEl.isConnected) return tipEl;
    const existing = document.getElementById(HOME_TIP_ID);
    if (existing instanceof HTMLDivElement) {
      tipEl = existing;
      return existing;
    }
    const el = document.createElement('div');
    el.id = HOME_TIP_ID;
    el.className = 'agt-home-tip';
    el.setAttribute('role', 'tooltip');
    el.setAttribute('aria-hidden', 'true');
    el.setAttribute('data-agt-owned', '1');
    el.setAttribute('data-agt-i18n-ignore', 'true');
    document.body.appendChild(el);
    tipEl = el;
    return el;
  };

  const hideTip = (): void => {
    if (!tipEl || !tipEl.hasAttribute('data-visible')) return;
    tipEl.removeAttribute('data-visible');
    tipEl.setAttribute('aria-hidden', 'true');
  };

  let lastTipW = 0;
  let lastTipH = 0;

  const positionTip = (ev: MouseEvent): void => {
    if (!tipEl || tipEl.getAttribute('data-visible') !== 'true') return;
    const pad = 12;
    if (lastTipW <= 0 || lastTipH <= 0) {
      const rect = tipEl.getBoundingClientRect();
      lastTipW = rect.width;
      lastTipH = rect.height;
    }
    let x = ev.clientX - lastTipW / 2;
    let y = ev.clientY - lastTipH - 12;
    if (x < pad) x = pad;
    if (x + lastTipW > window.innerWidth - pad) {
      x = Math.max(pad, window.innerWidth - lastTipW - pad);
    }
    if (y < pad) y = ev.clientY + 14;
    tipEl.style.left = `${Math.round(x)}px`;
    tipEl.style.top = `${Math.round(y)}px`;
  };

  let lastTipKey = '';
  const showTip = (ev: MouseEvent, title: string, detail: string): void => {
    const el = ensureTipEl();
    const nextKey = `${title}\n${detail}`;
    if (lastTipKey !== nextKey || el.getAttribute('data-visible') !== 'true') {
      lastTipKey = nextKey;
      el.innerHTML =
        `<div class="agt-home-tip-title">${escapeHtml(title)}</div>` +
        `<div class="agt-home-tip-detail">${escapeHtml(detail)}</div>`;
      el.setAttribute('data-visible', 'true');
      el.setAttribute('aria-hidden', 'false');
      lastTipW = 0;
      lastTipH = 0;
    }
    positionTip(ev);
  };

  const getStore = (): HostReduxStore | null => {
    if (cachedStore) {
      try {
        cachedStore.getState();
        return cachedStore;
      } catch {
        cachedStore = null;
      }
    }
    cachedStore = findHostReduxStore();
    return cachedStore;
  };

  const readCurrentLiveSignals = (): HomeLiveSignals => {
    const store = getStore();
    let state: unknown = null;
    if (store) {
      try {
        state = store.getState();
      } catch {
        cachedStore = null;
      }
    }
    return readHomeLiveSignals(state, Date.now());
  };

  const hasSnapshotData = (snap: HomeAnalyticsSnapshot | null): snap is HomeAnalyticsSnapshot =>
    Boolean(
      snap &&
        (snap.summary.calls > 0 || snap.summary.tokens > 0 || snap.streak.activeDays52w > 0)
    );

  const syncLiveBannerDom = (): void => {
    if (isStale() || !panelEl || !panelEl.isConnected || !hasSnapshotData(snapshot)) return;
    const banner = resolveHomeStatusBanner(snapshot, readCurrentLiveSignals(), locale);
    const sig = `${banner.kind}|${banner.tone}|${banner.label}|${banner.quip}`;
    if (sig === lastBannerSig) return;
    lastBannerSig = sig;

    const badgeEl = panelEl.querySelector<HTMLElement>('.agt-home-pace');
    if (badgeEl) {
      badgeEl.setAttribute('data-tone', banner.tone);
      badgeEl.textContent = banner.label;
    }
    const quipEl = panelEl.querySelector<HTMLElement>('.agt-home-quip');
    if (quipEl) {
      quipEl.setAttribute('data-tone', banner.tone);
      const textEl = quipEl.querySelector<HTMLElement>('.agt-home-quip-text');
      if (textEl) textEl.textContent = banner.quip;
    }
  };

  const scheduleLiveBannerSync = (): void => {
    if (isStale() || liveDebounceTimer !== null) return;
    liveDebounceTimer = setTimeout(() => {
      liveDebounceTimer = null;
      syncLiveBannerDom();
    }, LIVE_STORE_DEBOUNCE_MS);
  };

  const stopLiveWatchers = (): void => {
    if (liveDebounceTimer !== null) {
      clearTimeout(liveDebounceTimer);
      liveDebounceTimer = null;
    }
    if (liveClockTimer !== null) {
      clearInterval(liveClockTimer);
      liveClockTimer = null;
    }
    if (unsubscribeStore) {
      try {
        unsubscribeStore();
      } catch {
        // Ignore store unsubscribe failures during teardown.
      }
      unsubscribeStore = null;
      subscribedStore = null;
      lastTrajectoryRef = undefined;
      lastConversationRef = undefined;
    }
  };

  const ensureLiveWatchers = (): void => {
    if (isStale()) return;
    if (liveClockTimer === null) {
      liveClockTimer = setInterval(() => {
        if (isStale()) {
          stopLiveWatchers();
          return;
        }
        if (!document.hidden) {
          syncLiveBannerDom();
        }
      }, LIVE_CLOCK_TICK_MS);
    }

    const store = getStore();
    if (!store || store === subscribedStore) return;
    if (unsubscribeStore) {
      try {
        unsubscribeStore();
      } catch {
        // Ignore prior store unsubscribe failures.
      }
      unsubscribeStore = null;
    }
    try {
      const initial = store.getState();
      lastTrajectoryRef = initial?.trajectorySummaries;
      lastConversationRef = initial?.conversation;
      subscribedStore = store;
      unsubscribeStore = store.subscribe(() => {
        if (isStale() || !activeHomeEl?.isConnected) return;
        let state: Record<string, unknown> | null = null;
        try {
          state = store.getState() ?? null;
        } catch {
          return;
        }
        if (
          state?.trajectorySummaries === lastTrajectoryRef &&
          state?.conversation === lastConversationRef
        ) {
          return;
        }
        lastTrajectoryRef = state?.trajectorySummaries;
        lastConversationRef = state?.conversation;
        scheduleLiveBannerSync();
      });
    } catch {
      subscribedStore = null;
      unsubscribeStore = null;
    }
  };

  const syncPopoverTriggerExpanded = (): void => {
    const btn = panelEl?.querySelector<HTMLButtonElement>(`#${HOME_PROJECT_TRIGGER_ID}`);
    if (btn) {
      btn.setAttribute('aria-expanded', popoverOpen ? 'true' : 'false');
    }
  };

  const closePopover = (restoreFocus = false): void => {
    if (!popoverOpen && (!popoverEl || popoverEl.getAttribute('data-open') !== 'true')) return;
    popoverOpen = false;
    if (popoverEl) {
      popoverEl.inert = true;
      popoverEl.removeAttribute('role');
      popoverEl.setAttribute('data-open', 'false');
      popoverEl.setAttribute('aria-hidden', 'true');
    }
    syncPopoverTriggerExpanded();
    if (restoreFocus) {
      const btn = panelEl?.querySelector<HTMLButtonElement>(`#${HOME_PROJECT_TRIGGER_ID}`);
      btn?.focus();
    }
  };

  const handlePopoverClick = (ev: MouseEvent): void => {
    const target = ev.target instanceof Element ? ev.target : null;
    const item = target?.closest<HTMLElement>('[data-home-pick-project]');
    if (!item) return;
    const next = item.getAttribute('data-home-pick-project') || 'all';
    closePopover(true);
    if (next !== projectId) {
      projectId = next;
      selectedDay = null;
      void fetchAnalytics(false);
    }
  };

  const ensurePopoverEl = (): HTMLDivElement => {
    if (popoverEl && popoverEl.isConnected) return popoverEl;
    const existing = document.getElementById(HOME_POPOVER_ID);
    if (existing instanceof HTMLDivElement) {
      popoverEl = existing;
      if (!popoverOpen) {
        existing.inert = true;
        existing.removeAttribute('role');
      }
      return existing;
    }
    const el = document.createElement('div');
    el.id = HOME_POPOVER_ID;
    el.className = 'agt-home-popover';
    el.setAttribute('aria-label', strings.projectFilterAria);
    el.setAttribute('aria-hidden', 'true');
    el.setAttribute('data-open', 'false');
    el.inert = true;
    el.setAttribute('data-agt-owned', '1');
    el.setAttribute('data-agt-i18n-ignore', 'true');
    el.addEventListener('click', handlePopoverClick);
    document.body.appendChild(el);
    popoverEl = el;
    return el;
  };

  const positionPopover = (): void => {
    if (!popoverOpen || !popoverEl) return;
    const btn = panelEl?.querySelector<HTMLElement>(`#${HOME_PROJECT_TRIGGER_ID}`);
    if (!btn || !btn.isConnected) {
      closePopover();
      return;
    }
    const r = btn.getBoundingClientRect();
    popoverEl.inert = false;
    popoverEl.setAttribute('role', 'listbox');
    popoverEl.setAttribute('data-open', 'true');
    popoverEl.setAttribute('aria-hidden', 'false');

    const pad = 12;
    const pw = popoverEl.offsetWidth || 272;
    const ph = popoverEl.offsetHeight || 160;
    const left = Math.min(window.innerWidth - pw - pad, Math.max(pad, r.left));
    let top = r.bottom + 6;
    if (top + ph > window.innerHeight - pad && r.top - ph - 6 >= pad) {
      top = r.top - ph - 6;
    }
    popoverEl.style.left = `${Math.round(left)}px`;
    popoverEl.style.top = `${Math.round(top)}px`;
  };

  const renderPopoverContents = (projectNameMap: ReadonlyMap<string, string>): void => {
    if (!popoverOpen) {
      if (popoverEl) {
        popoverEl.inert = true;
        popoverEl.removeAttribute('role');
        popoverEl.setAttribute('data-open', 'false');
        popoverEl.setAttribute('aria-hidden', 'true');
      }
      return;
    }
    const el = ensurePopoverEl();
    const projects = snapshot?.projects ?? [];
    const totalTok = projects.reduce((acc, p) => acc + p.tokens, 0);
    const denomTok = Math.max(1, totalTok);

    const allSelected = projectId === 'all';
    const allRow =
      `<button type="button" class="agt-home-pop-item" role="option" aria-selected="${allSelected}" data-home-pick-project="all" data-selected="${allSelected}">` +
      `<span class="agt-home-pop-left">` +
      `<span class="agt-home-pop-check" aria-hidden="true">${allSelected ? '✓' : ''}</span>` +
      `<span class="agt-home-pop-name agt-home-pop-name-all">${escapeHtml(strings.allProjects)}</span>` +
      `</span>` +
      `<span class="agt-home-pop-tok">${escapeHtml(formatHomeTokens(totalTok, locale))}</span>` +
      `</button>`;

    const divider = projects.length > 0 ? `<div class="agt-home-pop-div"></div>` : '';
    const rows = projects
      .map((p) => {
        const name = formatProjectDisplayName(p.id, projectNameMap, locale);
        const sel = projectId === p.id;
        const pct = totalTok > 0 ? Math.round((p.tokens / denomTok) * 100) : 0;
        const barWidth = p.tokens > 0 ? Math.max(6, pct) : 0;
        return (
          `<button type="button" class="agt-home-pop-item" role="option" aria-selected="${sel}" data-home-pick-project="${escapeHtml(p.id)}" data-selected="${sel}" title="${escapeHtml(name)}">` +
          `<span class="agt-home-pop-left">` +
          `<span class="agt-home-pop-check" aria-hidden="true">${sel ? '✓' : ''}</span>` +
          `<span class="agt-home-pop-name">${escapeHtml(name)}</span>` +
          `</span>` +
          `<span class="agt-home-pop-right">` +
          `<span class="agt-home-pop-bar" aria-hidden="true"><i style="width:${barWidth}%"></i></span>` +
          `<span class="agt-home-pop-tok">${escapeHtml(formatHomeTokens(p.tokens, locale))}</span>` +
          `</span>` +
          `</button>`
        );
      })
      .join('');

    el.innerHTML = allRow + divider + rows;
    positionPopover();
  };

  const applyColumnMaxWidth = (colMaxWidth: string): void => {
    if (!seatEl) return;
    if (colMaxWidth) {
      if (seatEl.style.maxWidth !== colMaxWidth) {
        seatEl.style.maxWidth = colMaxWidth;
      }
    } else if (seatEl.style.maxWidth) {
      seatEl.style.removeProperty('max-width');
    }
  };

  const renderPanel = (): void => {
    if (isStale() || !panelEl || !panelEl.isConnected) return;
    lastHoverCell = null;
    hideTip();

    const projectNameMap = readHostProjectNames(getStore());
    const projects = snapshot?.projects ?? [];
    if (projectId !== 'all' && projects.length > 0 && !projects.some((p) => p.id === projectId)) {
      projectId = 'all';
    }

    const readySnapshot = hasSnapshotData(snapshot) ? snapshot : null;
    const banner = readySnapshot
      ? resolveHomeStatusBanner(readySnapshot, readCurrentLiveSignals(), locale)
      : null;
    lastBannerSig = banner
      ? `${banner.kind}|${banner.tone}|${banner.label}|${banner.quip}`
      : '';

    if (collapsed) {
      closePopover();
      panelEl.setAttribute('data-busy', loading && Boolean(snapshot) ? 'true' : 'false');
      panelEl.setAttribute('data-collapsed', 'true');
      panelEl.innerHTML = renderCollapsedBarHtml(snapshot, banner, loading, errorMsg, locale, strings);
      if (readySnapshot) {
        applyDigitRoll(panelEl, { animate: !loading });
      }
      return;
    }

    panelEl.setAttribute('data-collapsed', 'false');

    const curProjLabel =
      projectId === 'all'
        ? strings.allProjects
        : formatProjectDisplayName(projectId, projectNameMap, locale);

    const paceBadgeHtml = banner
      ? `<span class="agt-home-pace" data-tone="${banner.tone}">${escapeHtml(banner.label)}</span>`
      : '';

    const rangeBtns = HOME_RANGES.map(
      (r) =>
        `<button type="button" class="agt-home-seg-btn" data-home-set="range" data-val="${r}" data-active="${range === r}" aria-pressed="${range === r}">${escapeHtml(strings.ranges[r])}</button>`
    ).join('');

    const headerHtml =
      `<div class="agt-home-head">` +
      `<div class="agt-home-head-left">` +
      `<div class="agt-home-seg" role="tablist" aria-label="${escapeHtml(strings.panelAria)}">` +
      `<button type="button" role="tab" class="agt-home-seg-btn" data-home-set="tab" data-val="intensity" data-active="${tab === 'intensity'}" aria-selected="${tab === 'intensity'}">${escapeHtml(strings.tabIntensity)}</button>` +
      `<button type="button" role="tab" class="agt-home-seg-btn" data-home-set="tab" data-val="trends" data-active="${tab === 'trends'}" aria-selected="${tab === 'trends'}">${escapeHtml(strings.tabTrends)}</button>` +
      `</div>` +
      `<button type="button" id="${HOME_PROJECT_TRIGGER_ID}" class="agt-home-pop-trigger" data-home-action="togglePop" data-has-project="${projectId !== 'all'}" aria-haspopup="listbox" aria-expanded="${popoverOpen}" aria-label="${escapeHtml(strings.projectFilterAria)}" title="${escapeHtml(curProjLabel)}">` +
      `<span class="agt-home-pop-trigger-lbl">${escapeHtml(curProjLabel)}</span>` +
      `<svg class="agt-home-pop-chevron" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 6.25L8 9.75l3.5-3.5" /></svg>` +
      `</button>` +
      `</div>` +
      `<div class="agt-home-head-right">` +
      paceBadgeHtml +
      `<div class="agt-home-seg" role="group">${rangeBtns}</div>` +
      `<button type="button" class="agt-home-icon-btn" data-home-action="toggleCollapse" title="${escapeHtml(strings.collapseTitle)}" aria-label="${escapeHtml(strings.collapseTitle)}">` +
      `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 9.75L8 6.25l3.5 3.5" /></svg>` +
      `</button>` +
      `</div>` +
      `</div>`;

    let bodyHtml = '';
    if (loading && !snapshot) {
      bodyHtml = renderLoadingHtml();
    } else if (errorMsg && !snapshot) {
      bodyHtml = renderErrorHtml(strings, errorMsg);
    } else if (!readySnapshot || !banner) {
      bodyHtml = renderEmptyHtml(strings);
    } else {
      const quipHtml =
        `<div class="agt-home-quip" data-tone="${banner.tone}">` +
        `<span class="agt-home-quip-text">${escapeHtml(banner.quip)}</span>` +
        `</div>`;
      const metricsHtml = renderMetricsStripHtml(readySnapshot, projectNameMap, locale, strings);
      const vizHtml =
        tab === 'intensity'
          ? renderIntensityViewHtml(readySnapshot, hmMode, metric, selectedDay, locale, strings)
          : renderTrendsViewHtml(readySnapshot, metric, locale, strings);
      bodyHtml = quipHtml + metricsHtml + vizHtml;
    }

    panelEl.setAttribute('data-busy', loading && Boolean(snapshot) ? 'true' : 'false');
    panelEl.innerHTML = headerHtml + `<div class="agt-home-body">${bodyHtml}</div>`;
    if (readySnapshot) {
      applyDigitRoll(panelEl, { animate: !loading });
    }
    renderPopoverContents(projectNameMap);
  };

  const fetchAnalytics = async (force = false): Promise<void> => {
    if (isStale()) return;
    const cacheKey = `${range}|${projectId}`;
    const cached = clientCache.get(cacheKey);
    const now = Date.now();
    if (!force && cached && now - cached.fetchedAtMs < CLIENT_CACHE_TTL_MS) {
      snapshot = cached.snapshot;
      loading = false;
      errorMsg = '';
      renderPanel();
      return;
    }

    if (!isDaemonRpcAvailable()) {
      loading = false;
      errorMsg = locale === 'zh' ? '后台服务桥接暂不可用' : 'Background bridge unavailable';
      renderPanel();
      return;
    }

    const seq = ++requestSeq;
    loading = true;
    errorMsg = '';
    renderPanel();

    try {
      const res = await callDaemon('analytics.getHome', { range, projectId }, RPC_TIMEOUT_MS);
      if (isStale() || seq !== requestSeq) return;
      if (res?.ok && res.snapshot) {
        snapshot = res.snapshot;
        errorMsg = '';
        clientCache.set(cacheKey, { snapshot: res.snapshot, fetchedAtMs: Date.now() });
        if (clientCache.size > 16) {
          const oldest = clientCache.keys().next().value;
          if (oldest !== undefined) clientCache.delete(oldest);
        }
      } else {
        errorMsg = res?.error || (locale === 'zh' ? '读取失败' : 'Failed to load');
      }
    } catch (err) {
      if (isStale() || seq !== requestSeq) return;
      errorMsg = err instanceof Error ? err.message : String(err);
    } finally {
      if (!isStale() && seq === requestSeq) {
        loading = false;
        renderPanel();
      }
    }
  };

  const handlePanelClick = (ev: MouseEvent): void => {
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target) return;

    const actionBtn = target.closest<HTMLElement>('[data-home-action]');
    if (actionBtn) {
      const action = actionBtn.getAttribute('data-home-action');
      if (action === 'retry') {
        closePopover();
        void fetchAnalytics(true);
        return;
      }
      if (action === 'togglePop') {
        popoverOpen = !popoverOpen;
        syncPopoverTriggerExpanded();
        if (popoverOpen) {
          renderPopoverContents(readHostProjectNames(getStore()));
        } else {
          closePopover();
        }
        return;
      }
      if (action === 'toggleCollapse') {
        collapsed = !collapsed;
        closePopover();
        persistPrefs();
        renderPanel();
        return;
      }
    }

    const setBtn = target.closest<HTMLElement>('[data-home-set]');
    if (setBtn) {
      closePopover();
      const key = setBtn.getAttribute('data-home-set');
      const val = setBtn.getAttribute('data-val') || '';
      if (key === 'tab' && (val === 'intensity' || val === 'trends')) {
        if (tab !== val) {
          tab = val;
          persistPrefs();
          renderPanel();
        }
      } else if (key === 'metric' && (val === 'tokens' || val === 'calls' || val === 'minutes')) {
        if (metric !== val) {
          metric = val;
          persistPrefs();
          renderPanel();
        }
      } else if (key === 'hmMode' && (val === 'calendar' || val === 'hourly')) {
        if (hmMode !== val) {
          hmMode = val;
          selectedDay = null;
          persistPrefs();
          renderPanel();
        }
      } else if (key === 'range' && (val === 'today' || val === '7d' || val === '30d' || val === 'all')) {
        if (range !== val) {
          range = val;
          persistPrefs();
          void fetchAnalytics(false);
        }
      }
      return;
    }

    const calCell = target.closest<HTMLElement>('[data-cal-day]');
    if (calCell) {
      closePopover();
      const day = calCell.getAttribute('data-cal-day');
      if (day) {
        selectedDay = selectedDay === day ? null : day;
        renderPanel();
      }
    }
  };

  let calIndexSnapshot: HomeAnalyticsSnapshot | null = null;
  let calByDate = new Map<string, HomeCalendarCell>();
  let calTodayKey = '';
  let lastHoverCell: HTMLElement | null = null;

  const ensureCalIndex = (snap: HomeAnalyticsSnapshot): void => {
    if (calIndexSnapshot === snap) return;
    calIndexSnapshot = snap;
    calByDate = new Map<string, HomeCalendarCell>();
    for (let i = 0; i < snap.calendar.length; i += 1) {
      const c = snap.calendar[i];
      if (c) calByDate.set(c.date, c);
    }
    calTodayKey = formatLocalDayKey(snap.generatedAtMs);
  };

  const handlePanelMouseMove = (ev: MouseEvent): void => {
    if (!snapshot || collapsed) return;
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target) return;

    const hit = target.closest<HTMLElement>(
      '[data-cal-day],[data-hr-row],[data-trend-idx],[data-health-model]'
    );
    if (!hit) {
      lastHoverCell = null;
      hideTip();
      return;
    }
    if (hit === lastHoverCell && tipEl?.getAttribute('data-visible') === 'true') {
      positionTip(ev);
      return;
    }
    lastHoverCell = hit;

    const dayKey = hit.getAttribute('data-cal-day');
    if (dayKey !== null) {
      ensureCalIndex(snapshot);
      const rec = calByDate.get(dayKey);
      if (!rec) return;
      const isToday = dayKey === calTodayKey;
      const title = `${strings.formatDayTitle(dayKey)}${
        isToday ? (locale === 'zh' ? `（${strings.todayTag}）` : ` (${strings.todayTag})`) : ''
      }`;
      const detail =
        rec.calls > 0 || rec.tokens > 0
          ? strings.formatTooltipLine(
              formatHomeDuration(rec.minutes, locale),
              formatHomeTokens(rec.tokens, locale),
              formatHomeCount(rec.calls, locale),
              rec.errors,
              rec.sessions
            )
          : strings.noActivityDay;
      showTip(ev, title, detail);
      return;
    }

    const hrRow = hit.getAttribute('data-hr-row');
    if (hrRow !== null) {
      const r = Number(hrRow);
      const h = Number(hit.getAttribute('data-hr-col'));
      const cell = snapshot.hourlyMatrix[r]?.[h];
      if (!cell) return;
      const title = `${strings.weekdayFull[r] ?? ''} ${pad2(h)}:00–${pad2((h + 1) % 24)}:00`;
      const detail =
        cell.calls > 0 || cell.tokens > 0
          ? strings.formatTooltipLine(
              formatHomeDuration(cell.minutes, locale),
              formatHomeTokens(cell.tokens, locale),
              formatHomeCount(cell.calls, locale)
            )
          : strings.noActivityHour;
      showTip(ev, title, detail);
      return;
    }

    const trendIdxAttr = hit.getAttribute('data-trend-idx');
    if (trendIdxAttr !== null) {
      const idx = Number(trendIdxAttr);
      const item: HomeTrendItem | undefined = snapshot.trend.items[idx];
      if (!item) return;
      const title = snapshot.trend.isHourly
        ? `${strings.todayTag} ${pad2(idx)}:00–${pad2((idx + 1) % 24)}:00`
        : strings.formatDayTitle(item.key);
      const detail =
        item.calls > 0 || item.tokens > 0
          ? metric === 'tokens'
            ? strings.formatTrendTokenTooltip(
                formatHomeTokens(item.tokens, locale),
                formatHomeTokens(item.output, locale),
                formatHomeTokens(item.input, locale),
                formatHomeCount(item.calls, locale),
                formatHomeDuration(item.minutes, locale)
              )
            : strings.formatTooltipLine(
                formatHomeDuration(item.minutes, locale),
                formatHomeTokens(item.tokens, locale),
                formatHomeCount(item.calls, locale)
              )
          : strings.noActivityShort;
      showTip(ev, title, detail);
      return;
    }

    const name = hit.getAttribute('data-health-model') || '';
    const okPct = hit.getAttribute('data-health-ok') || '100.0';
    const errs = Number(hit.getAttribute('data-health-err') || '0');
    const calls = Number(hit.getAttribute('data-health-calls') || '0');
    showTip(
      ev,
      strings.formatHealthTooltipTitle(name),
      strings.formatHealthTooltipDetail(okPct, formatHomeCount(calls, locale), errs)
    );
  };

  const handleDocumentPointerDown = (ev: Event): void => {
    if (!popoverOpen) return;
    const target = ev.target instanceof Node ? ev.target : null;
    if (!target) return;
    if (popoverEl?.contains(target)) return;
    const trigger = panelEl?.querySelector<HTMLElement>(`#${HOME_PROJECT_TRIGGER_ID}`);
    if (trigger?.contains(target)) return;
    closePopover();
  };

  const handleDocumentKeyDown = (ev: KeyboardEvent): void => {
    if (ev.key === 'Escape' && popoverOpen) {
      ev.stopPropagation();
      closePopover(true);
    }
  };

  const ensurePanelElements = (): { seat: HTMLDivElement; panel: HTMLElement } => {
    if (seatEl && panelEl) return { seat: seatEl, panel: panelEl };
    const seat = document.createElement('div');
    seat.id = HOME_SEAT_ID;
    seat.className = 'agt-home-seat';
    seat.setAttribute('data-agt-owned', '1');
    seat.setAttribute('data-agt-i18n-ignore', 'true');

    const panel = document.createElement('section');
    panel.id = HOME_PANEL_ID;
    panel.className = 'agt-home-panel';
    panel.setAttribute('aria-label', strings.panelAria);
    panel.addEventListener('click', handlePanelClick);
    panel.addEventListener('mousemove', handlePanelMouseMove);
    panel.addEventListener('mouseleave', hideTip);

    seat.appendChild(panel);
    seatEl = seat;
    panelEl = panel;
    return { seat, panel };
  };

  const parkSeat = (): void => {
    lastHoverCell = null;
    hideTip();
    closePopover();
    stopLiveWatchers();
    if (activeHomeEl) {
      activeHomeEl.removeAttribute(HOME_ACTIVE_ATTR);
      activeHomeEl = null;
      lastUnmountedAt = Date.now();
    }
    if (seatEl?.parentElement) {
      seatEl.parentElement.removeChild(seatEl);
    }
  };

  const HOME_VISIBILITY_ATTRS = ['class', 'hidden', 'inert', 'aria-hidden', 'style'];
  let homeAttrObserver: MutationObserver | null = null;
  let observedHomeAttrTargets = new Set<Element>();

  const collectHomeAttrTargets = (): Set<Element> => {
    const targets = new Set<Element>();
    if (typeof document === 'undefined' || !document.body) return targets;
    const homes = document.querySelectorAll('.agy-home');
    for (let i = 0; i < homes.length; i += 1) {
      const homeEl = homes[i];
      if (!homeEl || !homeEl.isConnected) continue;
      let cur: Element | null = homeEl;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        targets.add(cur);
        cur = cur.parentElement;
      }
      const conv = homeEl.querySelector(SELECTORS.conversationView);
      if (conv && conv.isConnected) {
        let c: Element | null = conv;
        while (c && c !== homeEl && c !== document.body && c !== document.documentElement) {
          targets.add(c);
          c = c.parentElement;
        }
      }
    }
    return targets;
  };

  const syncHomeAttrObserver = (): void => {
    if (typeof MutationObserver !== 'function') return;
    const nextTargets = collectHomeAttrTargets();
    if (
      nextTargets.size === observedHomeAttrTargets.size &&
      Array.from(nextTargets).every((el) => observedHomeAttrTargets.has(el))
    ) {
      return;
    }
    homeAttrObserver?.disconnect();
    observedHomeAttrTargets = nextTargets;
    if (nextTargets.size === 0) return;
    if (!homeAttrObserver) {
      homeAttrObserver = new MutationObserver((mutations) => {
        if (isStale() || document.hidden) return;
        for (let i = 0; i < mutations.length; i += 1) {
          if (mutations[i]?.attributeName === HOME_ACTIVE_ATTR) continue;
          scheduleSync();
          return;
        }
      });
    }
    for (const target of nextTargets) {
      try {
        homeAttrObserver.observe(target, {
          attributes: true,
          attributeFilter: HOME_VISIBILITY_ATTRS,
        });
      } catch {
        // Ignore transient observer attach errors.
      }
    }
  };

  const syncMount = (): void => {
    if (isStale()) return;
    const target = findVisibleHomeMount();
    if (!target) {
      parkSeat();
      syncHomeAttrObserver();
      return;
    }

    const { seat } = ensurePanelElements();
    const wasMounted = Boolean(activeHomeEl && seat.isConnected);

    if (activeHomeEl && activeHomeEl !== target.homeEl) {
      activeHomeEl.removeAttribute(HOME_ACTIVE_ATTR);
    }
    activeHomeEl = target.homeEl;
    if (activeHomeEl.getAttribute(HOME_ACTIVE_ATTR) !== '1') {
      activeHomeEl.setAttribute(HOME_ACTIVE_ATTR, '1');
    }

    applyColumnMaxWidth(target.colMaxWidth);

    const alreadyInSlot =
      seat.parentElement === target.container &&
      (seat.nextSibling === target.insertBeforeNode || target.insertBeforeNode === seat);
    if (!alreadyInSlot && target.insertBeforeNode !== seat) {
      target.container.insertBefore(seat, target.insertBeforeNode);
    }

    if (!wasMounted) {
      const now = Date.now();
      const returningAfterAway =
        lastUnmountedAt > 0 && now - lastUnmountedAt >= REENTER_REFRESH_MIN_MS;
      const needsInitial = !snapshot || now - lastMountedAt >= CLIENT_CACHE_TTL_MS;
      lastMountedAt = now;
      if (returningAfterAway) {
        clientCache.clear();
      }
      ensureLiveWatchers();
      renderPanel();
      if (needsInitial || returningAfterAway) {
        void fetchAnalytics(returningAfterAway);
      }
    } else {
      ensureLiveWatchers();
    }
    syncHomeAttrObserver();
  };

  const scheduleSync = (): void => {
    if (isStale() || syncTimer !== null) return;
    syncTimer = setTimeout(() => {
      syncTimer = null;
      syncMount();
    }, 80);
  };

  let unsubBodyDom: (() => void) | null = null;
  if (document.body) {
    unsubBodyDom = subscribeBodyChildList(
      (mutations) => {
        if (isStale() || document.hidden) return;
        for (let i = 0; i < mutations.length; i += 1) {
          const t = mutations[i]?.target;
          if (t && t.nodeType === 1) {
            const el = t as Element;
            if (seatEl?.contains(el) || tipEl?.contains(el) || popoverEl?.contains(el)) {
              continue;
            }
          }
          scheduleSync();
          return;
        }
      },
      { ignoreFloatingAndSidebar: true }
    );
  }

  const onWindowScroll = (ev: Event): void => {
    const t = ev.target instanceof Node ? ev.target : null;
    if (
      t &&
      t !== document &&
      t !== document.documentElement &&
      t !== document.body &&
      panelEl &&
      !t.contains(panelEl) &&
      !panelEl.contains(t)
    ) {
      return;
    }
    lastHoverCell = null;
    hideTip();
    if (popoverOpen) {
      if (!t || !popoverEl?.contains(t)) {
        closePopover();
      }
    }
  };
  const onWindowResize = (): void => {
    lastHoverCell = null;
    hideTip();
    if (popoverOpen) positionPopover();
  };

  window.addEventListener('scroll', onWindowScroll, { passive: true, capture: true });
  window.addEventListener('resize', onWindowResize, { passive: true });
  window.addEventListener('popstate', scheduleSync);
  document.addEventListener('pointerdown', handleDocumentPointerDown, true);
  document.addEventListener('keydown', handleDocumentKeyDown, true);

  // Initial mount check
  syncMount();

  return () => {
    if (disposed) return;
    disposed = true;
    requestSeq += 1;
    if (syncTimer !== null) {
      clearTimeout(syncTimer);
      syncTimer = null;
    }
    stopLiveWatchers();
    unsubBodyDom?.();
    unsubBodyDom = null;
    homeAttrObserver?.disconnect();
    homeAttrObserver = null;
    observedHomeAttrTargets.clear();
    window.removeEventListener('scroll', onWindowScroll, { capture: true });
    window.removeEventListener('resize', onWindowResize);
    window.removeEventListener('popstate', scheduleSync);
    document.removeEventListener('pointerdown', handleDocumentPointerDown, true);
    document.removeEventListener('keydown', handleDocumentKeyDown, true);

    if (activeHomeEl) {
      activeHomeEl.removeAttribute(HOME_ACTIVE_ATTR);
      activeHomeEl = null;
    }
    if (panelEl) {
      panelEl.removeEventListener('click', handlePanelClick);
      panelEl.removeEventListener('mousemove', handlePanelMouseMove);
      panelEl.removeEventListener('mouseleave', hideTip);
    }
    if (popoverEl) {
      popoverEl.removeEventListener('click', handlePopoverClick);
    }
    seatEl?.remove();
    tipEl?.remove();
    popoverEl?.remove();
    seatEl = null;
    panelEl = null;
    tipEl = null;
    popoverEl = null;
    clientCache.clear();
  };
}
