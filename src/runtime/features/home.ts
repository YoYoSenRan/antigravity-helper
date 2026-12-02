import type { ThemeConfig } from '../../shared/config.ts';
import {
  computeDelta,
  computeHeatLevel,
  computeNiceAxisMax,
  computePeakHourBlock,
  formatHomeCount,
  formatHomeDuration,
  formatHomeMetric,
  formatHomeTokens,
  formatLocalDayKey,
  formatProjectDisplayName,
  getHomeStrings,
  HOME_CALENDAR_WEEKS,
  HOME_METRICS,
  HOME_RANGES,
  pad2,
  parseLocalDayKey,
  pickMetricValue,
  type HomeAnalyticsSnapshot,
  type HomeCalendarCell,
  type HomeHeatmapMode,
  type HomeLocale,
  type HomeMetric,
  type HomeRange,
  type HomeStrings,
  type HomeTrendItem,
  type HomeViewTab,
} from '../../shared/home.ts';
import { findHostReduxStore, SELECTORS, type HostReduxStore } from '../host/adapter.ts';
import { callDaemon, isDaemonRpcAvailable } from '../host/rpc.ts';

export const HOME_SEAT_ID = 'agt-home-seat';
export const HOME_PANEL_ID = 'agt-home-panel';
export const HOME_TIP_ID = 'agt-home-tip';
export const HOME_ACTIVE_ATTR = 'data-agt-home-active';

const PREFS_STORAGE_KEY = 'agt:home-panel-prefs:v1';
const CLIENT_CACHE_TTL_MS = 30_000;
const REENTER_REFRESH_MIN_MS = 15_000;
const RPC_TIMEOUT_MS = 15_000;
const MODEL_COLOR_VARS = ['var(--agt-home-m0)', 'var(--agt-home-m1)', 'var(--agt-home-m2)', 'var(--agt-home-m3)', 'var(--agt-home-m4)', 'var(--agt-home-m5)'] as const;

interface PersistedHomePrefs {
  tab: HomeViewTab;
  range: HomeRange;
  metric: HomeMetric;
  hmMode: HomeHeatmapMode;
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

function escapeHtml(raw: string): string {
  return String(raw ?? '').replace(/[&<>"']/g, (ch) => {
    if (ch === '&') return '&amp;';
    if (ch === '<') return '&lt;';
    if (ch === '>') return '&gt;';
    if (ch === '"') return '&quot;';
    return '&#39;';
  });
}

function loadPrefs(): PersistedHomePrefs {
  const defaults: PersistedHomePrefs = {
    tab: 'intensity',
    range: '7d',
    metric: 'tokens',
    hmMode: 'calendar',
  };
  try {
    const raw = Storage.prototype.getItem.call(localStorage, PREFS_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<PersistedHomePrefs>;
    if (parsed.tab === 'intensity' || parsed.tab === 'trends') defaults.tab = parsed.tab;
    if (parsed.range === 'today' || parsed.range === '7d' || parsed.range === '30d' || parsed.range === 'all') {
      defaults.range = parsed.range;
    }
    if (parsed.metric === 'tokens' || parsed.metric === 'calls' || parsed.metric === 'minutes') {
      defaults.metric = parsed.metric;
    }
    if (parsed.hmMode === 'calendar' || parsed.hmMode === 'hourly') {
      defaults.hmMode = parsed.hmMode;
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
      if (typeof rec.id === 'string' && typeof rec.name === 'string' && rec.id.trim() && rec.name.trim()) {
        map.set(rec.id.trim(), rec.name.trim());
      }
    }
  } catch {
    // Ignore transient Redux store errors.
  }
  return map;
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

function renderMetricsStripHtml(
  snap: HomeAnalyticsSnapshot,
  metric: HomeMetric,
  locale: HomeLocale,
  s: HomeStrings
): string {
  const sum = snap.summary;
  const curMain = pickMetricValue(metric, sum);
  const prevMain = snap.previous ? pickMetricValue(metric, snap.previous) : null;
  const delta = snap.range === 'all' ? { pct: null, dir: 'flat' as const } : computeDelta(curMain, prevMain);

  let deltaText = s.allPeriodBadge;
  if (snap.range !== 'all') {
    if (delta.pct === null) deltaText = '—';
    else if (delta.pct === 0) deltaText = '0%';
    else deltaText = `${delta.pct > 0 ? '+' : ''}${delta.pct.toFixed(1)}%`;
  }

  const denomDays = Math.max(1, snap.range === 'all' ? sum.activeDays : sum.spanDays);
  const avgObj = {
    tokens: sum.tokens / denomDays,
    calls: sum.calls / denomDays,
    minutes: sum.minutes / denomDays,
  };
  const tile1Sub =
    snap.range === 'today'
      ? s.vsYesterday
      : `${s.dailyAvgPrefix}${formatHomeMetric(metric, avgObj, locale)}`;

  let tile2Label = s.tileCallsAndDur;
  let tile2Val = '';
  let tile2Sub = '';
  const sessText = `${formatHomeCount(sum.sessions, locale)} ${s.sessionsUnit}`;
  const durText = `${s.estPrefix}${formatHomeDuration(sum.minutes, locale)}`;
  if (metric === 'tokens') {
    tile2Label = s.tileCallsAndDur;
    tile2Val = formatHomeMetric('calls', sum, locale);
    tile2Sub = `${durText} · ${sessText}`;
  } else if (metric === 'calls') {
    tile2Label = s.tileTotalTokens;
    tile2Val = formatHomeTokens(sum.tokens, locale);
    tile2Sub = `${durText} · ${sessText}`;
  } else {
    tile2Label = s.tileTotalTokens;
    tile2Val = formatHomeTokens(sum.tokens, locale);
    tile2Sub = `${formatHomeCount(sum.calls, locale)} ${s.callsUnit} · ${sessText}`;
  }

  const peak = computePeakHourBlock(snap.hourlyMatrix, metric);
  const tile3Label = snap.range === 'today' ? s.tilePeakWindow : s.tileActiveDays;
  const tile3Val =
    snap.range === 'today'
      ? peak.label
      : snap.range === 'all'
        ? `${sum.activeDays} ${s.daysUnit}`
        : `${sum.activeDays} / ${sum.spanDays} ${s.daysUnit}`;
  const streakText = `${s.streakPrefix}${snap.streak.currentDays} ${s.daysUnit}`;
  const tile3Sub =
    snap.range === 'today'
      ? streakText
      : peak.hasActivity
        ? `${streakText} · ${s.peakPrefix}${pad2(peak.startHour)}:00`
        : streakText;

  const cacheVal = sum.cacheHitRate !== null ? `${(sum.cacheHitRate * 100).toFixed(1)}%` : '—';
  const topModelSub = sum.topModel ? `${s.favModelPrefix}${sum.topModel}` : '—';

  return (
    `<div class="agt-home-metrics">` +
    `<div class="agt-home-metric">` +
    `<div class="agt-home-metric-top">` +
    `<span class="agt-home-metric-lbl">${escapeHtml(s.metricLabels[metric])}</span>` +
    `<span class="agt-home-delta" data-dir="${delta.dir}">${escapeHtml(deltaText)}</span>` +
    `</div>` +
    `<div class="agt-home-metric-val">${escapeHtml(formatHomeMetric(metric, sum, locale))}</div>` +
    `<div class="agt-home-metric-sub" title="${escapeHtml(tile1Sub)}">${escapeHtml(tile1Sub)}</div>` +
    `</div>` +
    `<div class="agt-home-metric">` +
    `<div class="agt-home-metric-lbl">${escapeHtml(tile2Label)}</div>` +
    `<div class="agt-home-metric-val">${escapeHtml(tile2Val)}</div>` +
    `<div class="agt-home-metric-sub" title="${escapeHtml(tile2Sub)}">${escapeHtml(tile2Sub)}</div>` +
    `</div>` +
    `<div class="agt-home-metric">` +
    `<div class="agt-home-metric-lbl">${escapeHtml(tile3Label)}</div>` +
    `<div class="agt-home-metric-val">${escapeHtml(tile3Val)}</div>` +
    `<div class="agt-home-metric-sub" title="${escapeHtml(tile3Sub)}">${escapeHtml(tile3Sub)}</div>` +
    `</div>` +
    `<div class="agt-home-metric">` +
    `<div class="agt-home-metric-lbl">${escapeHtml(s.tileCacheHit)}</div>` +
    `<div class="agt-home-metric-val">${escapeHtml(cacheVal)}</div>` +
    `<div class="agt-home-metric-sub" title="${escapeHtml(topModelSub)}">${escapeHtml(topModelSub)}</div>` +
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
  const months = new Array<string>(weeks).fill('');
  let prevM = -1;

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
      if (r === 0 && d.getMonth() !== prevM && w < weeks - 1) {
        prevM = d.getMonth();
        months[w] = s.formatMonth(prevM);
      }
      const key = formatLocalDayKey(d.getTime());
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

  const monthsHtml = `<span></span>` + months.map((m) => `<span>${escapeHtml(m)}</span>`).join('');
  return (
    `<div class="agt-home-scroll">` +
    `<div class="agt-home-cal-inner">` +
    `<div class="agt-home-cal-months">${monthsHtml}</div>` +
    `<div class="agt-home-cal-grid">${cellsHtml}</div>` +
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

  return (
    `<div class="agt-home-scroll">` +
    `<div class="agt-home-hr-inner">` +
    `<div class="agt-home-hr-grid">${rowsHtml}</div>` +
    `<div class="agt-home-hr-axis">${axisHtml}</div>` +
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
  const peak = computePeakHourBlock(snap.hourlyMatrix, metric);
  const leftFoot = selCell
    ? s.formatSelectedDayFoot(
        s.formatDayTitle(selCell.date),
        formatHomeTokens(selCell.tokens, locale),
        formatHomeCount(selCell.calls, locale),
        formatHomeDuration(selCell.minutes, locale)
      )
    : hmMode === 'calendar'
      ? s.formatCalendarFoot(
          snap.streak.activeDays26w,
          snap.streak.currentDays,
          snap.streak.longestDays
        )
      : s.formatHourlyFoot(peak.label, formatHomeCount(snap.summary.calls, locale));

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

function renderTrendsViewHtml(
  snap: HomeAnalyticsSnapshot,
  metric: HomeMetric,
  locale: HomeLocale,
  s: HomeStrings
): string {
  const { isHourly, items } = snap.trend;
  const rawMax = Math.max(0, ...items.map((it) => pickMetricValue(metric, it)));
  const axisMax = computeNiceAxisMax(rawMax || 1);

  const W = 680;
  const H = 148;
  const padL = 62;
  const padR = 10;
  const padT = 12;
  const padB = 24;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const colW = plotW / Math.max(1, items.length);
  const barW = Math.max(4, Math.min(24, colW * 0.62));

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
          ? ` · ${s.cacheShort} ${Math.round(m.cacheHitRate * 100)}%`
          : '';
      return (
        `<div class="agt-home-model-row">` +
        `<div class="agt-home-model-name-wrap">` +
        `<span class="agt-home-model-dot" style="background:${colorVar}"></span>` +
        `<span class="agt-home-model-name" title="${escapeHtml(displayName)}">${escapeHtml(displayName)}</span>` +
        `</div>` +
        `<div class="agt-home-model-track"><div class="agt-home-model-fill" style="width:${share.toFixed(1)}%;background:${colorVar}"></div></div>` +
        `<div class="agt-home-model-meta">` +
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
    `<span class="agt-home-foot-right">${escapeHtml(s.localOnlyNote)}</span>` +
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
  const locale: HomeLocale = config.i18n.enabled ? 'zh' : 'en';
  const strings = getHomeStrings(locale);
  const prefs = loadPrefs();

  let tab: HomeViewTab = prefs.tab;
  let range: HomeRange = prefs.range;
  let metric: HomeMetric = prefs.metric;
  let hmMode: HomeHeatmapMode = prefs.hmMode;
  let projectId = 'all';
  let selectedDay: string | null = null;

  let snapshot: HomeAnalyticsSnapshot | null = null;
  let loading = false;
  let errorMsg = '';
  let requestSeq = 0;
  let lastMountedAt = 0;
  let lastUnmountedAt = 0;
  let cachedStore: HostReduxStore | null = null;
  const clientCache = new Map<string, CachedClientEntry>();

  let seatEl: HTMLDivElement | null = null;
  let panelEl: HTMLElement | null = null;
  let tipEl: HTMLDivElement | null = null;
  let activeHomeEl: HTMLElement | null = null;
  let syncTimer: ReturnType<typeof setTimeout> | null = null;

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

  const positionTip = (ev: MouseEvent): void => {
    if (!tipEl || tipEl.getAttribute('data-visible') !== 'true') return;
    const pad = 12;
    const rect = tipEl.getBoundingClientRect();
    let x = ev.clientX - rect.width / 2;
    let y = ev.clientY - rect.height - 12;
    if (x < pad) x = pad;
    if (x + rect.width > window.innerWidth - pad) {
      x = Math.max(pad, window.innerWidth - rect.width - pad);
    }
    if (y < pad) y = ev.clientY + 14;
    tipEl.style.left = `${Math.round(x)}px`;
    tipEl.style.top = `${Math.round(y)}px`;
  };

  const showTip = (ev: MouseEvent, title: string, detail: string): void => {
    const el = ensureTipEl();
    el.innerHTML =
      `<div class="agt-home-tip-title">${escapeHtml(title)}</div>` +
      `<div class="agt-home-tip-detail">${escapeHtml(detail)}</div>`;
    el.setAttribute('data-visible', 'true');
    el.setAttribute('aria-hidden', 'false');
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
    hideTip();

    const projectNameMap = readHostProjectNames(getStore());
    const projects = snapshot?.projects ?? [];
    if (projectId !== 'all' && projects.length > 0 && !projects.some((p) => p.id === projectId)) {
      projectId = 'all';
    }

    const projectOptions =
      `<option value="all"${projectId === 'all' ? ' selected' : ''}>${escapeHtml(strings.allProjects)}</option>` +
      projects
        .map((p) => {
          const name = formatProjectDisplayName(p.id, projectNameMap, locale);
          const sel = projectId === p.id ? ' selected' : '';
          return `<option value="${escapeHtml(p.id)}"${sel}>${escapeHtml(name)}</option>`;
        })
        .join('');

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
      `<div class="agt-home-select-wrap">` +
      `<select class="agt-home-select" data-home-project="1" aria-label="${escapeHtml(strings.projectFilterAria)}">${projectOptions}</select>` +
      `<svg class="agt-home-select-chevron" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 6.25L8 9.75l3.5-3.5" /></svg>` +
      `</div>` +
      `</div>` +
      `<div class="agt-home-head-right">` +
      `<div class="agt-home-seg" role="group">${rangeBtns}</div>` +
      `</div>` +
      `</div>`;

    let bodyHtml = '';
    if (loading && !snapshot) {
      bodyHtml = renderLoadingHtml();
    } else if (errorMsg && !snapshot) {
      bodyHtml = renderErrorHtml(strings, errorMsg);
    } else if (!snapshot || (snapshot.summary.calls === 0 && snapshot.summary.tokens === 0 && snapshot.streak.activeDays26w === 0)) {
      bodyHtml = renderEmptyHtml(strings);
    } else {
      const metricsHtml = renderMetricsStripHtml(snapshot, metric, locale, strings);
      const vizHtml =
        tab === 'intensity'
          ? renderIntensityViewHtml(snapshot, hmMode, metric, selectedDay, locale, strings)
          : renderTrendsViewHtml(snapshot, metric, locale, strings);
      bodyHtml = metricsHtml + vizHtml;
    }

    panelEl.setAttribute('data-busy', loading && Boolean(snapshot) ? 'true' : 'false');
    panelEl.innerHTML = headerHtml + `<div class="agt-home-body">${bodyHtml}</div>`;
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
      const res = await callDaemon(
        'analytics.getHome',
        { range, projectId },
        RPC_TIMEOUT_MS
      );
      if (isStale() || seq !== requestSeq) return;
      if (res?.ok && res.snapshot) {
        snapshot = res.snapshot;
        errorMsg = '';
        clientCache.set(cacheKey, { snapshot: res.snapshot, fetchedAtMs: Date.now() });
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

    const retryBtn = target.closest('[data-home-action="retry"]');
    if (retryBtn) {
      void fetchAnalytics(true);
      return;
    }

    const setBtn = target.closest<HTMLElement>('[data-home-set]');
    if (setBtn) {
      const key = setBtn.getAttribute('data-home-set');
      const val = setBtn.getAttribute('data-val') || '';
      if (key === 'tab' && (val === 'intensity' || val === 'trends')) {
        if (tab !== val) {
          tab = val;
          savePrefs({ tab, range, metric, hmMode });
          renderPanel();
        }
      } else if (key === 'metric' && (val === 'tokens' || val === 'calls' || val === 'minutes')) {
        if (metric !== val) {
          metric = val;
          savePrefs({ tab, range, metric, hmMode });
          renderPanel();
        }
      } else if (key === 'hmMode' && (val === 'calendar' || val === 'hourly')) {
        if (hmMode !== val) {
          hmMode = val;
          selectedDay = null;
          savePrefs({ tab, range, metric, hmMode });
          renderPanel();
        }
      } else if (key === 'range' && (val === 'today' || val === '7d' || val === '30d' || val === 'all')) {
        if (range !== val) {
          range = val;
          savePrefs({ tab, range, metric, hmMode });
          void fetchAnalytics(false);
        }
      }
      return;
    }

    const calCell = target.closest<HTMLElement>('[data-cal-day]');
    if (calCell) {
      const day = calCell.getAttribute('data-cal-day');
      if (day) {
        selectedDay = selectedDay === day ? null : day;
        renderPanel();
      }
    }
  };

  const handlePanelChange = (ev: Event): void => {
    const target = ev.target;
    if (target instanceof HTMLSelectElement && target.hasAttribute('data-home-project')) {
      const next = target.value || 'all';
      if (next !== projectId) {
        projectId = next;
        selectedDay = null;
        void fetchAnalytics(false);
      }
    }
  };

  const handlePanelMouseMove = (ev: MouseEvent): void => {
    if (!snapshot) return;
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target) return;

    const calCell = target.closest<HTMLElement>('[data-cal-day]');
    if (calCell) {
      const dayKey = calCell.getAttribute('data-cal-day') || '';
      const rec = snapshot.calendar.find((c) => c.date === dayKey);
      if (!rec) return;
      const isToday = dayKey === formatLocalDayKey(snapshot.generatedAtMs);
      const title = `${strings.formatDayTitle(dayKey)}${isToday ? ` · ${strings.todayTag}` : ''}`;
      const detail =
        rec.calls > 0 || rec.tokens > 0
          ? strings.formatTooltipLine(
              formatHomeTokens(rec.tokens, locale),
              formatHomeCount(rec.calls, locale),
              formatHomeDuration(rec.minutes, locale),
              rec.sessions
            )
          : strings.noActivityDay;
      showTip(ev, title, detail);
      return;
    }

    const hrCell = target.closest<HTMLElement>('[data-hr-row]');
    if (hrCell) {
      const r = Number(hrCell.getAttribute('data-hr-row'));
      const h = Number(hrCell.getAttribute('data-hr-col'));
      const cell = snapshot.hourlyMatrix[r]?.[h];
      if (!cell) return;
      const title = `${strings.weekdayFull[r] ?? ''} ${pad2(h)}:00–${pad2((h + 1) % 24)}:00`;
      const detail =
        cell.calls > 0 || cell.tokens > 0
          ? strings.formatTooltipLine(
              formatHomeTokens(cell.tokens, locale),
              formatHomeCount(cell.calls, locale),
              formatHomeDuration(cell.minutes, locale)
            )
          : strings.noActivityHour;
      showTip(ev, title, detail);
      return;
    }

    const trendCol = target.closest<HTMLElement>('[data-trend-idx]');
    if (trendCol) {
      const idx = Number(trendCol.getAttribute('data-trend-idx'));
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
                formatHomeTokens(item.tokens, locale),
                formatHomeCount(item.calls, locale),
                formatHomeDuration(item.minutes, locale)
              )
          : strings.noActivityShort;
      showTip(ev, title, detail);
      return;
    }

    hideTip();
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
    panel.addEventListener('change', handlePanelChange);
    panel.addEventListener('mousemove', handlePanelMouseMove);
    panel.addEventListener('mouseleave', hideTip);

    seat.appendChild(panel);
    seatEl = seat;
    panelEl = panel;
    return { seat, panel };
  };

  const parkSeat = (): void => {
    hideTip();
    if (activeHomeEl) {
      activeHomeEl.removeAttribute(HOME_ACTIVE_ATTR);
      activeHomeEl = null;
      lastUnmountedAt = Date.now();
    }
    if (seatEl?.parentElement) {
      seatEl.parentElement.removeChild(seatEl);
    }
  };

  const syncMount = (): void => {
    if (isStale()) return;
    const target = findVisibleHomeMount();
    if (!target) {
      parkSeat();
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
      renderPanel();
      if (needsInitial || returningAfterAway) {
        void fetchAnalytics(returningAfterAway);
      }
    }
  };

  const scheduleSync = (): void => {
    if (isStale() || syncTimer !== null) return;
    syncTimer = setTimeout(() => {
      syncTimer = null;
      syncMount();
    }, 80);
  };

  const observer = new MutationObserver((mutations) => {
    if (isStale()) return;
    for (const m of mutations) {
      const t = m.target;
      if (t instanceof Element) {
        if (seatEl?.contains(t) || tipEl?.contains(t)) continue;
        if (m.type === 'attributes') {
          if (m.attributeName === HOME_ACTIVE_ATTR) continue;
          // While mounted, ignore unrelated attribute churn outside our active home ancestor chain.
          if (
            activeHomeEl?.isConnected &&
            seatEl?.isConnected &&
            t !== activeHomeEl &&
            !t.contains(activeHomeEl) &&
            !activeHomeEl.contains(t)
          ) {
            continue;
          }
        }
      }
      scheduleSync();
      return;
    }
  });

  if (document.body) {
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'hidden', 'inert', 'aria-hidden', 'style'],
    });
  }

  const onScrollOrResize = (): void => {
    hideTip();
  };
  window.addEventListener('scroll', onScrollOrResize, { passive: true, capture: true });
  window.addEventListener('resize', onScrollOrResize, { passive: true });
  window.addEventListener('popstate', scheduleSync);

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
    observer.disconnect();
    window.removeEventListener('scroll', onScrollOrResize, { capture: true });
    window.removeEventListener('resize', onScrollOrResize);
    window.removeEventListener('popstate', scheduleSync);

    if (activeHomeEl) {
      activeHomeEl.removeAttribute(HOME_ACTIVE_ATTR);
      activeHomeEl = null;
    }
    if (panelEl) {
      panelEl.removeEventListener('click', handlePanelClick);
      panelEl.removeEventListener('change', handlePanelChange);
      panelEl.removeEventListener('mousemove', handlePanelMouseMove);
      panelEl.removeEventListener('mouseleave', hideTip);
    }
    seatEl?.remove();
    tipEl?.remove();
    seatEl = null;
    panelEl = null;
    tipEl = null;
    clientCache.clear();
  };
}
