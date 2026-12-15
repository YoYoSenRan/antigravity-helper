import type { ThemeConfig } from '../../../shared/core/config.ts';
import { formatCacheHitPct } from '../../../shared/features/context.ts';
import { formatExchangeRate } from '../../../shared/features/currency.ts';
import { applyDigitRoll } from '../../../shared/ui/digit-roll.ts';
import { METRIC_GAP } from '../../../shared/ui/text.ts';
import { resolveUiLocale } from '../../../shared/features/i18n.ts';
import {
  detectMonitorModelBrand,
  extractMonitorModelSubLabel,
  formatMonitorCost,
  formatMonitorDuration,
  formatMonitorRelativeTime,
  formatMonitorTime,
  formatMonitorTokens,
  getMonitorStrings,
  MONITOR_DEFAULT_PAGE_SIZE,
  MONITOR_NAV_BTN_ID,
  MONITOR_RANGES,
  type MonitorModelBrand,
  type MonitorOverviewSnapshot,
  type MonitorRange,
  type MonitorRequestRow,
  type MonitorRequestsSnapshot,
  type MonitorStrings,
  type MonitorTab,
} from '../../../shared/features/monitor.ts';
import { escapeHtml as _escapeHtml, findHostReduxStore, type HostReduxStore } from '../../host/adapter.ts';
const escapeHtml = _escapeHtml;
import { subscribeBodyChildList } from '../../host/dom-bus.ts';
import { notifyOverlayOpen, registerOverlay } from '../../host/overlay-bus.ts';
import { countActiveHostSessions } from '../../host/perf-accelerators.ts';
import { callDaemon, isDaemonRpcAvailable } from '../../host/rpc.ts';

export { MONITOR_NAV_BTN_ID };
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
const MANUAL_SPIN_MIN_MS = 560;
const MODEL_COLOR_VARS = [
  'var(--agt-mon-m0)',
  'var(--agt-mon-m1)',
  'var(--agt-mon-m2)',
  'var(--agt-mon-m3)',
  'var(--agt-mon-m4)',
  'var(--agt-mon-m5)',
] as const;

const ICON_LOGS_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true">' +
  '<path d="M210-140q-29 0-49.5-20.5T140-210v-540q0-29 20.5-49.5T210-820h540q29 0 49.5 20.5T820-750v540q0 29-20.5 49.5T750-140H210Zm0-60h540q4 0 7-3t3-7v-540q0-4-3-7t-7-3H210q-4 0-7 3t-3 7v540q0 4 3 7t7 3Z" />' +
  '<rect x="280" y="-670" width="60" height="60" rx="18" />' +
  '<rect x="405" y="-670" width="275" height="60" rx="30" />' +
  '<rect x="280" y="-510" width="60" height="60" rx="18" />' +
  '<rect x="405" y="-510" width="275" height="60" rx="30" />' +
  '<rect x="280" y="-350" width="60" height="60" rx="18" />' +
  '<rect x="405" y="-350" width="195" height="60" rx="30" />' +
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

const ICON_KPI_REQUESTS_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />' +
  '</svg>';

const ICON_KPI_TOKENS_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M12 2L2 7l10 5 10-5-10-5z" />' +
  '<path d="M2 17l10 5 10-5" />' +
  '<path d="M2 12l10 5 10-5" />' +
  '</svg>';

const ICON_KPI_SPEED_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z" />' +
  '</svg>';

const ICON_KPI_CACHE_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<ellipse cx="12" cy="5" rx="9" ry="3" />' +
  '<path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5" />' +
  '<path d="M3 12c0 1.66 4 3 9 3s9-1.34 9-3" />' +
  '</svg>';

const ICON_KPI_COST_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<circle cx="12" cy="12" r="9" />' +
  '<path d="M9.5 9.5c0-1.2 1.1-2 2.5-2s2.5.8 2.5 2-1.1 2-2.5 2-2.5.8-2.5 2 1.1 2 2.5 2 2.5-.8 2.5-2" />' +
  '<path d="M12 6v1.5M12 16.5V18" />' +
  '</svg>';

const BRAND_SVG_DEFS =
  '<svg class="agt-mon-svg-defs" width="0" height="0" aria-hidden="true">' +
  '<defs>' +
  '<linearGradient id="agt-mon-gem-g" gradientUnits="userSpaceOnUse" x1="7" x2="11" y1="15.5" y2="12">' +
  '<stop stop-color="#08b962" /><stop offset="1" stop-color="#08b962" stop-opacity="0" />' +
  '</linearGradient>' +
  '<linearGradient id="agt-mon-gem-r" gradientUnits="userSpaceOnUse" x1="8" x2="11.5" y1="5.5" y2="11">' +
  '<stop stop-color="#f94543" /><stop offset="1" stop-color="#f94543" stop-opacity="0" />' +
  '</linearGradient>' +
  '<linearGradient id="agt-mon-gem-y" gradientUnits="userSpaceOnUse" x1="3.5" x2="17.5" y1="13.5" y2="12">' +
  '<stop stop-color="#fabc12" /><stop offset=".46" stop-color="#fabc12" stop-opacity="0" />' +
  '</linearGradient>' +
  '</defs>' +
  '</svg>';

const GEMINI_STAR_PATH =
  'M20.616 10.835a14.147 14.147 0 01-4.45-3.001 14.111 14.111 0 01-3.678-6.452.503.503 0 00-.975 0 14.134 14.134 0 01-3.679 6.452 14.155 14.155 0 01-4.45 3.001c-.65.28-1.318.505-2.002.678a.502.502 0 000 .975c.684.172 1.35.397 2.002.677a14.147 14.147 0 014.45 3.001 14.112 14.112 0 013.679 6.453.502.502 0 00.975 0c.172-.685.397-1.351.677-2.003a14.145 14.145 0 013.001-4.45 14.113 14.113 0 016.453-3.678.503.503 0 000-.975 13.245 13.245 0 01-2.003-.678z';

const MODEL_BRAND_SVGS: Readonly<Record<MonitorModelBrand, string>> = {
  gemini:
    '<svg class="agt-mon-brand-ic" viewBox="0 0 24 24" aria-hidden="true">' +
    `<path d="${GEMINI_STAR_PATH}" fill="#3186ff" />` +
    `<path d="${GEMINI_STAR_PATH}" fill="url(#agt-mon-gem-g)" />` +
    `<path d="${GEMINI_STAR_PATH}" fill="url(#agt-mon-gem-r)" />` +
    `<path d="${GEMINI_STAR_PATH}" fill="url(#agt-mon-gem-y)" />` +
    '</svg>',
  claude:
    '<svg class="agt-mon-brand-ic" viewBox="0 0 24 24" aria-hidden="true">' +
    '<path d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z" fill="#d97757" />' +
    '</svg>',
  openai:
    '<svg class="agt-mon-brand-ic agt-mon-brand-openai" fill="currentColor" fill-rule="evenodd" viewBox="0 0 24 24" aria-hidden="true">' +
    '<path d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z" />' +
    '</svg>',
  other:
    '<svg class="agt-mon-brand-ic agt-mon-brand-other" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z" />' +
    '<path d="M12 12l8-4.5M12 12v9M12 12L4 7.5" />' +
    '</svg>',
};

function formatCompactHitPct(pct: number): string {
  if (pct > 0 && pct < 1) return '<1%';
  return `${Math.round(pct)}%`;
}

function formatCompactSpeed(tps: number): string {
  return tps >= 10 ? `${Math.round(tps)}/s` : `${tps.toFixed(1)}/s`;
}

export interface MountMonitorOptions {
  generation?: number;
  onBeforeOpen?: () => void;
}

export interface MonitorHandle {
  dispose(): void;
  open(): void;
  close(): void;
  isOpen(): boolean;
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
  const width = 520;
  const height = 96;
  const padY = 10;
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
  const g1 = Math.round(height * 0.25);
  const g2 = Math.round(height * 0.55);
  const g3 = Math.round(height * 0.85);
  return (
    `<svg class="agt-mon-spark-svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">` +
    `<defs><linearGradient id="agtMonSparkGrad" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0%" stop-color="var(--agt-mon-accent)" stop-opacity="0.28" />` +
    `<stop offset="100%" stop-color="var(--agt-mon-accent)" stop-opacity="0.01" />` +
    `</linearGradient></defs>` +
    `<line class="agt-mon-spark-grid" x1="0" y1="${g1}" x2="${width}" y2="${g1}" />` +
    `<line class="agt-mon-spark-grid" x1="0" y1="${g2}" x2="${width}" y2="${g2}" />` +
    `<line class="agt-mon-spark-grid" x1="0" y1="${g3}" x2="${width}" y2="${g3}" />` +
    `<path d="${areaPath}" fill="url(#agtMonSparkGrad)" />` +
    `<polyline points="${linePts}" fill="none" stroke="var(--agt-mon-accent)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke" />` +
    `</svg>`
  );
}

/**
 * Mounts a zero-idle-cost "Session Call Logs" entry below Customizations in the native sidebar,
 * opening a full-bleed non-destructive Requests + Overview dashboard inside [data-main-content-body].
 */
export function mountUsageMonitor(
  config: ThemeConfig,
  options?: MountMonitorOptions
): MonitorHandle {
  const gen = options?.generation;
  const locale = resolveUiLocale(config);
  const strings = getMonitorStrings(locale);
  const currency = config.currency;
  const kpiCostSubText =
    currency.code === 'cny'
      ? `${strings.kpiCostSub}${locale === 'zh' ? '，' : ', '}1 USD = ${formatExchangeRate(currency.cnyRate)} CNY`
      : strings.kpiCostSub;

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
  let paneEl: HTMLElement | null = null;
  let activeBodyHost: HTMLElement | null = null;
  let activeSidebarHost: HTMLElement | null = null;
  let unsubBodyDom: (() => void) | null = null;
  let observerTimer: number | null = null;
  let searchTimer: number | null = null;
  let manualSpinActive = false;
  let manualSpinStartedAt = 0;
  let manualSpinTimer: number | null = null;
  let manualSpinSeq = 0;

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
  };

  const findSidebarNavContainer = (): HTMLElement | null => {
    return document.querySelector<HTMLElement>(SIDEBAR_NAV_SELECTOR);
  };

  const findMainBodyHost = (): HTMLElement | null => {
    return document.querySelector<HTMLElement>(MAIN_BODY_SELECTOR);
  };

  let lastSyncedNavSibling: HTMLElement | null = null;
  let lastSyncedNavBtn: HTMLButtonElement | null = null;

  const syncNavGeometryFromSibling = (navContainer: HTMLElement, btn: HTMLButtonElement): void => {
    try {
      const sibling =
        navContainer.querySelector<HTMLElement>('[data-testid="automations-button"]') ??
        navContainer.querySelector<HTMLElement>('a[href*="/customizations"]') ??
        navContainer.querySelector<HTMLElement>('[data-testid="plugins-button"]');
      if (!sibling || sibling === btn) return;
      if (sibling === lastSyncedNavSibling && btn === lastSyncedNavBtn) return;
      const cs = window.getComputedStyle(sibling);
      if (cs.padding) btn.style.setProperty('--agt-mon-nav-pad', cs.padding);
      if (cs.gap) btn.style.setProperty('--agt-mon-nav-gap', cs.gap);
      if (cs.borderRadius) btn.style.setProperty('--agt-mon-nav-radius', cs.borderRadius);
      if (cs.fontWeight) btn.style.setProperty('--agt-mon-nav-weight', cs.fontWeight);
      lastSyncedNavSibling = sibling;
      lastSyncedNavBtn = btn;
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
    btn.setAttribute('data-agt-i18n-ignore', 'true');
    btn.setAttribute('title', strings.navLabel);
    btn.setAttribute('aria-label', strings.navLabel);
    btn.setAttribute('data-active', String(isOpen));
    btn.innerHTML =
      `<span class="agt-mon-nav-icon">${ICON_LOGS_SVG}</span>` +
      `<span class="agt-mon-nav-label">${escapeHtml(strings.navLabel)}</span>`;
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
    updateNavVisualState();
  };

  const buildPaneShell = (): HTMLElement => {
    const pane = document.createElement('section');
    pane.id = MONITOR_PANE_ID;
    pane.className = 'agt-mon-pane';
    pane.setAttribute('data-agt-i18n-ignore', 'true');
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
      BRAND_SVG_DEFS +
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
      `<div class="agt-mon-view" data-mon-el="requests-card" data-busy="false">` +
      `<div class="agt-mon-drop-banner" data-mon-el="req-error-banner" role="alert" hidden></div>` +
      `<div class="agt-mon-kpi-band agt-mon-kpi-compact" data-mon-el="req-kpi-band"></div>` +
      `<div class="agt-mon-card agt-mon-table-card">` +
      `<div class="agt-mon-toolbar">` +
      `<div class="agt-mon-filters">` +
      `<div class="agt-mon-ctrl agt-mon-search-wrap">` +
      ICON_SEARCH_SVG +
      `<input type="text" class="agt-mon-search-input" data-mon-el="search-input" placeholder="${escapeHtml(strings.searchPlaceholder)}" autocomplete="off" spellcheck="false" />` +
      `<button type="button" class="agt-mon-clear-btn" data-mon-action="clear-search" hidden aria-label="${escapeHtml(strings.clearSearch)}">✕</button>` +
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
      `<col class="agt-col-session" />` +
      `<col class="agt-col-model" />` +
      `<col class="agt-col-tok" />` +
      `<col class="agt-col-hit" />` +
      `<col class="agt-col-out" />` +
      `<col class="agt-col-speed" />` +
      `<col class="agt-col-ttft" />` +
      `<col class="agt-col-cost" />` +
      `<col class="agt-col-status" />` +
      `</colgroup>` +
      `<thead><tr>` +
      `<th>${escapeHtml(strings.colTime)}</th>` +
      `<th>${escapeHtml(strings.colSession)}</th>` +
      `<th>${escapeHtml(strings.colModel)}</th>` +
      `<th class="agt-mon-num">${escapeHtml(strings.colTotalTokens)}</th>` +
      `<th class="agt-mon-num">${escapeHtml(strings.colCacheHit)}</th>` +
      `<th class="agt-mon-num">${escapeHtml(strings.colOutput)}</th>` +
      `<th class="agt-mon-num">${escapeHtml(strings.colSpeed)}</th>` +
      `<th class="agt-mon-num">${escapeHtml(strings.colTtft)}</th>` +
      `<th class="agt-mon-num">${escapeHtml(strings.colCost)}</th>` +
      `<th class="agt-mon-num">${escapeHtml(strings.colStatus)}</th>` +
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
      `</div>` +
      `<div class="agt-mon-view" data-mon-el="overview-card" data-busy="false" hidden>` +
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
          void loadActiveTab(true, true);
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
          syncFilterControls();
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

    pane.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      const target = ev.target instanceof Element ? ev.target : null;
      const rowTr = target?.closest<HTMLElement>('tr[data-mon-row-id]');
      if (!rowTr || !requestsSnap) return;
      ev.preventDefault();
      const rowId = rowTr.getAttribute('data-mon-row-id');
      const hit = requestsSnap.rows.find((r) => r.id === rowId);
      if (hit) {
        openDrawer(hit);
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
        sessionLbl.removeAttribute('data-has-session');
      } else {
        const facet = requestsSnap?.sessions.find((s) => s.cascadeId === sessionFilter);
        sessionLbl.textContent = resolveSessionLabel(
          sessionFilter,
          facet?.fallbackTitle ?? '',
          sessionTitles,
          strings
        );
        sessionLbl.setAttribute('data-has-session', 'true');
      }
    }
  };

  const clearManualSpin = (): void => {
    manualSpinSeq += 1;
    manualSpinActive = false;
    if (manualSpinTimer !== null) {
      window.clearTimeout(manualSpinTimer);
      manualSpinTimer = null;
    }
    paneEl?.querySelector<Element>('[data-mon-action="refresh"] svg')?.classList.remove('agt-mon-spin');
  };

  const startManualSpin = (): number => {
    const seq = ++manualSpinSeq;
    manualSpinActive = true;
    manualSpinStartedAt = Date.now();
    if (manualSpinTimer !== null) {
      window.clearTimeout(manualSpinTimer);
      manualSpinTimer = null;
    }
    paneEl?.querySelector<Element>('[data-mon-action="refresh"] svg')?.classList.add('agt-mon-spin');
    return seq;
  };

  const stopManualSpin = (seq?: number): void => {
    if (!manualSpinActive) return;
    if (seq !== undefined && seq !== manualSpinSeq) return;
    const targetSeq = manualSpinSeq;
    const remaining = MANUAL_SPIN_MIN_MS - (Date.now() - manualSpinStartedAt);
    if (remaining <= 0) {
      clearManualSpin();
      return;
    }
    if (manualSpinTimer !== null) {
      window.clearTimeout(manualSpinTimer);
    }
    manualSpinTimer = window.setTimeout(() => {
      manualSpinTimer = null;
      if (isStale() || targetSeq !== manualSpinSeq) return;
      clearManualSpin();
    }, remaining);
  };

  const setBusy = (busy: boolean): void => {
    isLoading = busy;
    const reqCard = getEl('requests-card');
    const ovCard = getEl('overview-card');
    if (reqCard) reqCard.setAttribute('data-busy', String(busy));
    if (ovCard) ovCard.setAttribute('data-busy', String(busy));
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
    const reqErrBanner = getEl('req-error-banner');
    const tableEl = paneEl.querySelector<HTMLTableElement>('.agt-mon-table');
    const kpiBand = getEl('req-kpi-band');
    const dropCountEl = getEl('drop-count');
    const pageCaption = getEl('page-caption');
    const pageNum = getEl('page-num');
    const prevBtn = paneEl.querySelector<HTMLButtonElement>('[data-mon-action="prev-page"]');
    const nextBtn = paneEl.querySelector<HTMLButtonElement>('[data-mon-action="next-page"]');

    syncFilterControls();

    if (lastError && !requestsSnap) {
      if (reqErrBanner) reqErrBanner.hidden = true;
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
      if (reqErrBanner) reqErrBanner.hidden = true;
      if (tableEl) tableEl.hidden = true;
      if (stateBox) {
        stateBox.hidden = false;
        stateBox.textContent = strings.loadingText;
      }
      return;
    }

    if (reqErrBanner) {
      if (lastError) {
        reqErrBanner.hidden = false;
        reqErrBanner.innerHTML =
          `<div class="agt-mon-drop-banner-left"><span class="agt-mon-dot-err"></span><span>${escapeHtml(lastError)}</span></div>` +
          `<button type="button" class="agt-mon-link-btn" data-mon-action="retry">${escapeHtml(strings.retryBtn)}</button>`;
      } else {
        reqErrBanner.hidden = true;
        reqErrBanner.innerHTML = '';
      }
    }

    const snap = requestsSnap;
    updateSessionHeaderText(snap.conversationCount);
    renderDropdownMenus(snap);

    if (dropCountEl) dropCountEl.textContent = String(snap.summary.dropCount);

    const sum = snap.summary;
    if (kpiBand) {
      const tpsStr = sum.avgTps !== null ? `${sum.avgTps.toFixed(1)} tok/s` : '—';
      const hitPct = sum.avgCacheHitRate !== null ? sum.avgCacheHitRate * 100 : null;
      const hitStr = hitPct !== null ? formatCacheHitPct(hitPct) : '—';
      const hitState =
        hitPct === null ? '' : hitPct >= 85 ? 'ok' : hitPct >= 50 ? 'warn' : 'err';
      const hitCls =
        hitState === 'ok'
          ? 'agt-mon-tone-ok'
          : hitState === 'warn'
            ? 'agt-mon-tone-warn'
            : hitState === 'err'
              ? 'agt-mon-tone-err'
              : '';
      const hitBarColor =
        hitState === 'ok'
          ? 'var(--agt-mon-ok)'
          : hitState === 'warn'
            ? 'var(--agt-mon-warn)'
            : hitState === 'err'
              ? 'var(--agt-mon-err)'
              : 'var(--agt-mon-accent)';
      const costStr = formatMonitorCost(sum.totalCostUsd, sum.costEstimated, currency);
      const currencyTag = currency.code.toUpperCase();
      const rangeTag = strings.rangeLabels[requestsRange];
      const reqConc = snap.concurrency;
      const liveSessions = countActiveHostSessions();
      const liveActiveNow = reqConc ? Math.max(reqConc.activeNow, liveSessions) : liveSessions;
      const reqRpm1m = reqConc?.rpm1m ?? 0;
      const reqThroughputPill =
        reqConc && (liveActiveNow > 0 || reqRpm1m > 0 || reqConc.peakRpm > 0)
          ? `<span class="agt-mon-pill ${liveActiveNow > 0 ? 'agt-mon-pill-live' : 'agt-mon-pill-neutral'}" title="${escapeHtml(
              strings.reqThroughputTip(
                reqRpm1m,
                reqConc.rpm5mAvg,
                reqConc.peakRpm,
                Math.max(reqConc.peakConcurrency, liveActiveNow)
              )
            )}">${liveActiveNow > 0 ? '<i class="agt-mon-live-dot" aria-hidden="true"></i>' : ''}${escapeHtml(
              strings.reqThroughputPill(reqRpm1m, liveActiveNow)
            )}</span>`
          : '';
      const dropPill =
        sum.dropCount > 0
          ? `<span class="agt-mon-pill agt-mon-pill-err" data-agt-roll-key="mon-req:drops" data-agt-roll-val="${sum.dropCount}">${escapeHtml(strings.dropTag)} ${sum.dropCount}</span>`
          : '';
      const hitFootHtml =
        hitPct !== null
          ? `<div class="agt-mon-kpi-foot">` +
            `<div class="agt-mon-meter"><div class="agt-mon-meter-fill" style="width:${Math.max(
              2,
              Math.min(100, hitPct)
            ).toFixed(1)}%;background:${hitBarColor}"></div></div>` +
            `<span class="agt-mon-kpi-sub agt-mon-kpi-sub-inline">${escapeHtml(strings.kpiCacheSub)}</span>` +
            `</div>`
          : `<div class="agt-mon-kpi-sub">${escapeHtml(strings.kpiCacheSub)}</div>`;

      kpiBand.innerHTML =
        `<div class="agt-mon-kpi">` +
        `<div class="agt-mon-kpi-top">` +
        `<span class="agt-mon-kpi-lbl-wrap"><span class="agt-mon-kpi-icon">${ICON_KPI_REQUESTS_SVG}</span><span class="agt-mon-kpi-lbl">${escapeHtml(strings.tabRequests)}</span></span>` +
        `<span class="agt-mon-kpi-badges">${reqThroughputPill}<span class="agt-mon-pill agt-mon-pill-neutral">${escapeHtml(rangeTag)}</span></span>` +
        `</div>` +
        `<div class="agt-mon-kpi-val" data-agt-roll-key="mon-req:count" data-agt-roll-val="${sum.totalCount}">${escapeHtml(sum.totalCount.toLocaleString('en-US'))}</div>` +
        `<div class="agt-mon-kpi-sub" data-agt-roll-key="mon-req:tokens" data-agt-roll-val="${sum.totalTokens}">${escapeHtml(formatMonitorTokens(sum.totalTokens))} Token</div>` +
        `</div>` +
        `<div class="agt-mon-kpi">` +
        `<div class="agt-mon-kpi-top">` +
        `<span class="agt-mon-kpi-lbl-wrap"><span class="agt-mon-kpi-icon">${ICON_KPI_SPEED_SVG}</span><span class="agt-mon-kpi-lbl">${escapeHtml(strings.kpiSpeed)}</span></span>` +
        `</div>` +
        `<div class="agt-mon-kpi-val" data-agt-roll-key="mon-req:tps" data-agt-roll-val="${sum.avgTps !== null ? sum.avgTps : ''}">${escapeHtml(tpsStr)}</div>` +
        `<div class="agt-mon-kpi-sub">${escapeHtml(strings.kpiSpeedSub)}</div>` +
        `</div>` +
        `<div class="agt-mon-kpi">` +
        `<div class="agt-mon-kpi-top">` +
        `<span class="agt-mon-kpi-lbl-wrap"><span class="agt-mon-kpi-icon"${hitState ? ` data-state="${hitState}"` : ''}>${ICON_KPI_CACHE_SVG}</span><span class="agt-mon-kpi-lbl">${escapeHtml(strings.kpiCacheHit)}</span></span>` +
        dropPill +
        `</div>` +
        `<div class="agt-mon-kpi-val ${hitCls}" data-agt-roll-key="mon-req:cache" data-agt-roll-val="${hitPct !== null ? hitPct : ''}">${escapeHtml(hitStr)}</div>` +
        hitFootHtml +
        `</div>` +
        `<div class="agt-mon-kpi">` +
        `<div class="agt-mon-kpi-top">` +
        `<span class="agt-mon-kpi-lbl-wrap"><span class="agt-mon-kpi-icon">${ICON_KPI_COST_SVG}</span><span class="agt-mon-kpi-lbl">${escapeHtml(strings.kpiCost)}</span></span>` +
        `<span class="agt-mon-pill agt-mon-pill-neutral">${escapeHtml(currencyTag)}</span>` +
        `</div>` +
        `<div class="agt-mon-kpi-val" data-agt-roll-key="mon-req:cost" data-agt-roll-val="${sum.totalCostUsd !== null ? sum.totalCostUsd : ''}">${escapeHtml(costStr)}</div>` +
        `<div class="agt-mon-kpi-sub" title="${escapeHtml(kpiCostSubText)}">${escapeHtml(kpiCostSubText)}</div>` +
        `</div>`;
      applyDigitRoll(kpiBand);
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
      const nowMs = Date.now();
      tbody.innerHTML = snap.rows
        .map((r) => {
          const sessionName = resolveSessionLabel(r.cascadeId, r.fallbackTitle, sessionTitles, strings);
          const fullTime = formatMonitorTime(r.timestampMs);
          const relText = formatMonitorRelativeTime(r.timestampMs, nowMs, strings);
          const timeTitle =
            relText && relText !== '—'
              ? locale === 'zh'
                ? `${relText}（${fullTime}）`
                : `${relText} (${fullTime})`
              : fullTime;
          const brand = detectMonitorModelBrand(r.model, r.modelId);
          const modelSub = extractMonitorModelSubLabel(r, strings);
          const modelTitle = modelSub ? `${r.model} (${modelSub})` : r.model;
          const sessionTitle = `${sessionName} #${r.stepIdx}`;

          const totalTokens =
            r.inputTokens + r.cacheReadTokens + r.cacheWriteTokens + r.outputTokens;
          const tokBreakdownParts = [
            `${strings.drawerNewInput} ${formatMonitorTokens(r.inputTokens)}`,
            `${strings.drawerCacheRead} ${formatMonitorTokens(r.cacheReadTokens)}`,
          ];
          if (r.cacheWriteTokens > 0) {
            tokBreakdownParts.push(
              `${strings.drawerCacheWrite} ${formatMonitorTokens(r.cacheWriteTokens)}`
            );
          }
          const tokTitle = tokBreakdownParts.join(locale === 'zh' ? '，' : ', ');

          const hitPct = r.cacheHitRate !== null ? r.cacheHitRate * 100 : null;
          const hitCls =
            r.cacheDrop || r.hasError
              ? 'agt-mon-tone-err agt-mon-cell-strong'
              : hitPct !== null && hitPct >= 80
                ? 'agt-mon-tone-ok agt-mon-cell-strong'
                : hitPct !== null
                  ? 'agt-mon-tone-warn agt-mon-cell-strong'
                  : 'agt-mon-cell-muted';
          const hitText = hitPct !== null ? formatCompactHitPct(hitPct) : '—';
          const hitTitle = r.cacheDrop
            ? strings.cacheDropHint(
                r.prevCacheHitRate !== null ? formatCacheHitPct(r.prevCacheHitRate * 100) : '—',
                hitPct !== null ? formatCacheHitPct(hitPct) : '—'
              )
            : '';
          const hitCellHtml = r.cacheDrop
            ? `<span class="agt-mon-hit-drop"><span class="agt-mon-hit-arrow" aria-hidden="true">↓</span>${escapeHtml(hitText)}</span>`
            : escapeHtml(hitText);

          const outputTitle =
            r.thinkingOutputTokens > 0
              ? strings.drawerOutputSplit(
                  formatMonitorTokens(r.thinkingOutputTokens),
                  formatMonitorTokens(r.responseOutputTokens)
                )
              : '';
          const speedText = r.tps !== null ? formatCompactSpeed(r.tps) : '—';
          const speedCls = r.tps !== null ? 'agt-mon-cell-secondary' : 'agt-mon-cell-muted';
          const speedTitle = r.tps === null ? strings.burstSpeedHint : `${r.tps.toFixed(1)} tok/s`;

          const ttftText = r.ttftSec !== null ? `${r.ttftSec.toFixed(1)}s` : '—';
          const ttftCls =
            r.ttftSec !== null && r.ttftSec >= 20 ? 'agt-mon-tone-warn' : 'agt-mon-cell-muted';

          const costCls =
            r.cacheDrop || (r.costUsd !== null && r.costUsd >= 0.5)
              ? 'agt-mon-tone-warn agt-mon-cell-strong'
              : 'agt-mon-cell-strong';

          const statusHtml = r.hasError
            ? `<span class="agt-mon-status is-err"><i aria-hidden="true"></i>${escapeHtml(strings.statusErr)}</span>`
            : `<span class="agt-mon-status is-ok"><i aria-hidden="true"></i>${escapeHtml(strings.statusOk)}</span>`;

          const isSelected = selectedRow?.id === r.id;

          return (
            `<tr class="agt-mon-tr" tabindex="0" data-mon-row-id="${escapeHtml(r.id)}" data-drop="${String(
              r.cacheDrop
            )}" data-error="${String(r.hasError)}" data-selected="${String(isSelected)}">` +
            `<td class="agt-mon-cell-time" title="${escapeHtml(timeTitle)}">${escapeHtml(fullTime)}</td>` +
            `<td class="agt-mon-cell-session" title="${escapeHtml(sessionTitle)}">${escapeHtml(sessionName)}</td>` +
            `<td title="${escapeHtml(modelTitle)}"><div class="agt-mon-mcell">${MODEL_BRAND_SVGS[brand]}<span class="agt-mon-cell-model">${escapeHtml(r.model)}</span></div></td>` +
            `<td class="agt-mon-num agt-mon-cell-strong" title="${escapeHtml(tokTitle)}">${escapeHtml(formatMonitorTokens(totalTokens))}</td>` +
            `<td class="agt-mon-num ${hitCls}"${hitTitle ? ` title="${escapeHtml(hitTitle)}"` : ''}>${hitCellHtml}</td>` +
            `<td class="agt-mon-num"${outputTitle ? ` title="${escapeHtml(outputTitle)}"` : ''}>${escapeHtml(formatMonitorTokens(r.outputTokens))}</td>` +
            `<td class="agt-mon-num ${speedCls}" title="${escapeHtml(speedTitle)}">${escapeHtml(speedText)}</td>` +
            `<td class="agt-mon-num ${ttftCls}">${escapeHtml(ttftText)}</td>` +
            `<td class="agt-mon-num ${costCls}">${escapeHtml(formatMonitorCost(r.costUsd, r.costEstimated, currency))}</td>` +
            `<td class="agt-mon-num">${statusHtml}</td>` +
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

    const hitPct = sum.avgCacheHitRate !== null ? sum.avgCacheHitRate * 100 : null;
    const hitState =
      hitPct === null ? '' : hitPct >= 85 ? 'ok' : hitPct >= 50 ? 'warn' : 'err';
    const hitCls =
      hitState === 'ok'
        ? 'agt-mon-tone-ok'
        : hitState === 'warn'
          ? 'agt-mon-tone-warn'
          : hitState === 'err'
            ? 'agt-mon-tone-err'
            : '';
    const hitBarColor =
      hitState === 'ok'
        ? 'var(--agt-mon-ok)'
        : hitState === 'warn'
          ? 'var(--agt-mon-warn)'
          : hitState === 'err'
            ? 'var(--agt-mon-err)'
            : 'var(--agt-mon-accent)';
    const deltaHtml =
      sum.tokenDeltaPct !== null && sum.tokenDeltaPct !== 0
        ? `<span class="${sum.tokenDeltaPct > 0 ? 'agt-mon-chip-ok' : 'agt-mon-chip-warn'}" data-agt-roll-key="mon-ov:delta" data-agt-roll-val="${sum.tokenDeltaPct}">${
            sum.tokenDeltaPct > 0 ? '+' : ''
          }${sum.tokenDeltaPct}%</span>`
        : '';
    const peakPill =
      sum.peakTps !== null
        ? `<span class="agt-mon-pill agt-mon-pill-neutral" data-agt-roll-key="mon-ov:peak-tps" data-agt-roll-val="${sum.peakTps}">${escapeHtml(`${sum.peakTps.toFixed(0)} tok/s`)}</span>`
        : '';
    const currencyTag = currency.code.toUpperCase();
    const ovHitFootHtml =
      hitPct !== null
        ? `<div class="agt-mon-kpi-foot">` +
          `<div class="agt-mon-meter"><div class="agt-mon-meter-fill" style="width:${Math.max(
            2,
            Math.min(100, hitPct)
          ).toFixed(1)}%;background:${hitBarColor}"></div></div>` +
          `<span class="agt-mon-kpi-sub agt-mon-kpi-sub-inline">${escapeHtml(strings.kpiCacheSub)}</span>` +
          `</div>`
        : `<div class="agt-mon-kpi-sub">${escapeHtml(strings.kpiCacheSub)}</div>`;

    const kpiHtml =
      `<div class="agt-mon-kpi-band">` +
      `<div class="agt-mon-kpi">` +
      `<div class="agt-mon-kpi-top"><span class="agt-mon-kpi-lbl-wrap"><span class="agt-mon-kpi-icon">${ICON_KPI_TOKENS_SVG}</span><span class="agt-mon-kpi-lbl">${escapeHtml(strings.kpiTokens)}</span></span>${deltaHtml}</div>` +
      `<div class="agt-mon-kpi-val" data-agt-roll-key="mon-ov:tokens" data-agt-roll-val="${sum.totalTokens}">${escapeHtml(formatMonitorTokens(sum.totalTokens))}</div>` +
      `<div class="agt-mon-kpi-sub" data-agt-roll-key="mon-ov:calls-sub">${escapeHtml(
        strings.kpiCallsSub(sum.calls, formatMonitorDuration(sum.activeSec))
      )}</div>` +
      `</div>` +
      `<div class="agt-mon-kpi">` +
      `<div class="agt-mon-kpi-top"><span class="agt-mon-kpi-lbl-wrap"><span class="agt-mon-kpi-icon"${hitState ? ` data-state="${hitState}"` : ''}>${ICON_KPI_CACHE_SVG}</span><span class="agt-mon-kpi-lbl">${escapeHtml(strings.kpiCacheHit)}</span></span></div>` +
      `<div class="agt-mon-kpi-val ${hitCls}" data-agt-roll-key="mon-ov:cache" data-agt-roll-val="${hitPct !== null ? hitPct : ''}">${hitPct !== null ? formatCacheHitPct(hitPct) : '—'}</div>` +
      ovHitFootHtml +
      `</div>` +
      `<div class="agt-mon-kpi">` +
      `<div class="agt-mon-kpi-top"><span class="agt-mon-kpi-lbl-wrap"><span class="agt-mon-kpi-icon">${ICON_KPI_SPEED_SVG}</span><span class="agt-mon-kpi-lbl">${escapeHtml(strings.kpiSpeed)}</span></span>${peakPill}</div>` +
      `<div class="agt-mon-kpi-val" data-agt-roll-key="mon-ov:tps" data-agt-roll-val="${sum.avgTps !== null ? sum.avgTps : ''}">${
        sum.avgTps !== null ? `${sum.avgTps.toFixed(1)} tok/s` : '—'
      }</div>` +
      `<div class="agt-mon-kpi-sub">${escapeHtml(strings.kpiSpeedSub)}</div>` +
      `</div>` +
      `<div class="agt-mon-kpi">` +
      `<div class="agt-mon-kpi-top"><span class="agt-mon-kpi-lbl-wrap"><span class="agt-mon-kpi-icon">${ICON_KPI_COST_SVG}</span><span class="agt-mon-kpi-lbl">${escapeHtml(strings.kpiCost)}</span></span><span class="agt-mon-pill agt-mon-pill-neutral">${escapeHtml(currencyTag)}</span></div>` +
      `<div class="agt-mon-kpi-val" data-agt-roll-key="mon-ov:cost" data-agt-roll-val="${sum.costUsd !== null ? sum.costUsd : ''}">${escapeHtml(
        formatMonitorCost(sum.costUsd, sum.costEstimated, currency)
      )}</div>` +
      `<div class="agt-mon-kpi-sub" title="${escapeHtml(kpiCostSubText)}">${escapeHtml(kpiCostSubText)}</div>` +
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
              const mHit = m.avgCacheHitRate !== null ? formatCacheHitPct(m.avgCacheHitRate * 100) : '—';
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
                `<span>${m.sharePct}%${METRIC_GAP}${escapeHtml(mTps)}</span>` +
                `<span><strong class="agt-mon-tone-ok">${escapeHtml(mHit)}</strong>${METRIC_GAP}${escapeHtml(
                  formatMonitorCost(m.costUsd, m.costEstimated, currency)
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
              formatMonitorCost(snap.worstDrop.maxDropCostUsd, sum.costEstimated, currency)
            )
          )}</span>` +
          `</div>` +
          `<button type="button" class="agt-mon-link-btn" data-mon-action="jump-drops">${escapeHtml(strings.dropBannerBtn)}</button>` +
          `</div>`
        : '';

    const ovConc = snap.concurrency;
    const liveOvSessions = countActiveHostSessions();
    const ovActiveNow = ovConc ? Math.max(ovConc.activeNow, liveOvSessions) : liveOvSessions;
    const ovPeak1m = ovConc ? Math.max(ovConc.peakConcurrency1m, ovActiveNow) : ovActiveNow;
    const ovPeakConc = ovConc ? Math.max(ovConc.peakConcurrency, ovPeak1m) : ovActiveNow;
    const concStripHtml = ovConc
      ? `<div class="agt-mon-card agt-mon-conc-strip">` +
        `<div class="agt-mon-conc-item">` +
        `<span class="agt-mon-conc-lbl">${ovActiveNow > 0 ? '<i class="agt-mon-live-dot" aria-hidden="true"></i>' : ''}${escapeHtml(strings.concurrencyActive)}</span>` +
        `<span class="agt-mon-conc-val${ovActiveNow > 0 ? ' agt-mon-tone-ok' : ''}" data-agt-roll-key="mon-ov:conc-now" data-agt-roll-val="${ovActiveNow}">${ovActiveNow}</span>` +
        `</div>` +
        `<div class="agt-mon-conc-item">` +
        `<span class="agt-mon-conc-lbl">${escapeHtml(strings.concurrencyRpm1m)}</span>` +
        `<span class="agt-mon-conc-val" data-agt-roll-key="mon-ov:rpm-1m" data-agt-roll-val="${ovConc.rpm1m}">${ovConc.rpm1m} <small>${escapeHtml(strings.rpmUnit)}</small></span>` +
        `</div>` +
        `<div class="agt-mon-conc-item">` +
        `<span class="agt-mon-conc-lbl">${escapeHtml(strings.concurrencyRpm5m)}</span>` +
        `<span class="agt-mon-conc-val" data-agt-roll-key="mon-ov:rpm-5m" data-agt-roll-val="${ovConc.rpm5mAvg}">${ovConc.rpm5mAvg} <small>${escapeHtml(strings.rpmUnit)}</small></span>` +
        `</div>` +
        `<div class="agt-mon-conc-item">` +
        `<span class="agt-mon-conc-lbl">${escapeHtml(strings.concurrencyPeak1m)}</span>` +
        `<span class="agt-mon-conc-val" data-agt-roll-key="mon-ov:conc-1m" data-agt-roll-val="${ovPeak1m}">${ovPeak1m}</span>` +
        `</div>` +
        `<div class="agt-mon-conc-item">` +
        `<span class="agt-mon-conc-lbl">${escapeHtml(strings.concurrencyPeakRpm)}</span>` +
        `<span class="agt-mon-conc-val" data-agt-roll-key="mon-ov:rpm-peak" data-agt-roll-val="${ovConc.peakRpm}">${ovConc.peakRpm} <small>${escapeHtml(strings.rpmUnit)}</small></span>` +
        `</div>` +
        `<div class="agt-mon-conc-item">` +
        `<span class="agt-mon-conc-lbl">${escapeHtml(strings.concurrencyPeakConc)}</span>` +
        `<span class="agt-mon-conc-val" data-agt-roll-key="mon-ov:conc-peak" data-agt-roll-val="${ovPeakConc}">${ovPeakConc}</span>` +
        `</div>` +
        `</div>`
      : '';

    const ovErrBannerHtml = lastError
      ? `<div class="agt-mon-drop-banner" role="alert">` +
        `<div class="agt-mon-drop-banner-left"><span class="agt-mon-dot-err"></span><span>${escapeHtml(lastError)}</span></div>` +
        `<button type="button" class="agt-mon-link-btn" data-mon-action="retry">${escapeHtml(strings.retryBtn)}</button>` +
        `</div>`
      : '';

    body.innerHTML =
      ovErrBannerHtml +
      kpiHtml +
      concStripHtml +
      `<div class="agt-mon-ov-grid">` +
      `<div class="agt-mon-ov-col agt-mon-ov-col-left">` +
      `<div class="agt-mon-card agt-mon-ov-panel">` +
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
      `</div>` +
      `<div class="agt-mon-card agt-mon-ov-panel agt-mon-spark-card">` +
      `<div class="agt-mon-sec-head">` +
      `<span class="agt-mon-sec-title">${escapeHtml(strings.sparklineTitle)}</span>` +
      `<span class="agt-mon-ov-hint">${escapeHtml(sparkSummary)}</span>` +
      `</div>` +
      `<div class="agt-mon-chart-well">` +
      (sparkSvg || `<div class="agt-mon-ov-hint agt-mon-chart-empty">${escapeHtml(strings.sparklineEmpty)}</div>`) +
      `</div>` +
      `</div>` +
      `</div>` +
      `<div class="agt-mon-card agt-mon-ov-panel">` +
      `<div class="agt-mon-sec-head">` +
      `<span class="agt-mon-sec-title">${escapeHtml(strings.modelsTitle)}</span>` +
      `<span class="agt-mon-ov-hint">${escapeHtml(strings.modelsMeta)}</span>` +
      `</div>` +
      modelsHtml +
      `</div>` +
      `</div>` +
      dropBannerHtml;
    applyDigitRoll(body);
  };

  const syncSelectedRowAttr = (nextId: string | null): void => {
    const tbody = getEl('tbody');
    if (!tbody) return;
    tbody.querySelector<HTMLElement>('tr[data-selected="true"]')?.setAttribute('data-selected', 'false');
    if (nextId) {
      for (const r of Array.from(tbody.children)) {
        if (r.getAttribute('data-mon-row-id') === nextId) {
          r.setAttribute('data-selected', 'true');
          break;
        }
      }
    }
  };

  const openDrawer = (row: MonitorRequestRow): void => {
    notifyOverlayOpen('monitor-drawer');
    selectedRow = row;
    syncSelectedRowAttr(row.id);

    const titleEl = getEl('drawer-title');
    const subEl = getEl('drawer-sub');
    const bodyEl = getEl('drawer-body');
    const mask = getEl('drawer-mask');
    const drawer = getEl('drawer');
    if (!titleEl || !subEl || !bodyEl || !mask || !drawer) return;

    const sessionName = resolveSessionLabel(row.cascadeId, row.fallbackTitle, sessionTitles, strings);
    titleEl.textContent = row.model;
    subEl.innerHTML =
      `${escapeHtml(formatMonitorTime(row.timestampMs))}${METRIC_GAP}` +
      `<span class="agt-mon-drawer-session">${escapeHtml(sessionName)}</span>${METRIC_GAP}` +
      `#${escapeHtml(String(row.stepIdx))}`;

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
              prevPct !== null ? formatCacheHitPct(prevPct) : '—',
              hitPct !== null ? formatCacheHitPct(hitPct) : '—',
              formatMonitorTokens(row.inputTokens)
            )
          )}</div>` +
          `</div>`
        : '') +
      `<div class="agt-mon-drawer-grid">` +
      `<div class="agt-mon-tile">` +
      `<div class="agt-mon-kpi-lbl">${escapeHtml(strings.drawerCacheHit)}</div>` +
      `<div class="agt-mon-drawer-val ${row.cacheDrop ? 'agt-mon-tone-err' : 'agt-mon-tone-ok'}">${
        hitPct !== null ? formatCacheHitPct(hitPct) : '—'
      }</div>` +
      `<div class="agt-mon-kpi-sub">${escapeHtml(
        strings.drawerPrevHit(prevPct !== null ? formatCacheHitPct(prevPct) : '—')
      )}</div>` +
      `</div>` +
      `<div class="agt-mon-tile">` +
      `<div class="agt-mon-kpi-lbl">${escapeHtml(strings.drawerSpeed)}</div>` +
      `<div class="agt-mon-drawer-val">${
        row.tps !== null ? `${row.tps.toFixed(1)} tok/s` : '—'
      }</div>` +
      `<div class="agt-mon-kpi-sub">${
        row.ttftSec !== null ? escapeHtml(`${strings.colTtft} ${row.ttftSec.toFixed(2)}s`) : '—'
      }</div>` +
      `</div>` +
      `<div class="agt-mon-tile">` +
      `<div class="agt-mon-kpi-lbl">${escapeHtml(strings.drawerCost)}</div>` +
      `<div class="agt-mon-drawer-val ${
        row.costUsd !== null && row.costUsd >= 0.5 ? 'agt-mon-tone-warn' : ''
      }">${escapeHtml(formatMonitorCost(row.costUsd, row.costEstimated, currency))}</div>` +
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
    syncSelectedRowAttr(null);
  };

  const loadRequests = async (force: boolean, manualRefresh = false): Promise<void> => {
    if (!isOpen || isStale()) return;
    const seq = ++reqSeq;
    lastError = '';
    if (!isDaemonRpcAvailable()) {
      lastError = strings.rpcUnavailable;
      renderRequestsView();
      return;
    }

    refreshSessionTitles();
    const spinSeq = manualRefresh ? startManualSpin() : null;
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
      if (spinSeq !== null) {
        stopManualSpin(spinSeq);
      }
      if (seq === reqSeq && !isStale()) {
        setBusy(false);
        renderRequestsView();
      }
    }
  };

  const loadOverview = async (force: boolean, manualRefresh = false): Promise<void> => {
    if (!isOpen || isStale()) return;
    const seq = ++reqSeq;
    lastError = '';
    if (!isDaemonRpcAvailable()) {
      lastError = strings.rpcUnavailable;
      renderOverviewView();
      return;
    }

    const spinSeq = manualRefresh ? startManualSpin() : null;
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
      if (spinSeq !== null) {
        stopManualSpin(spinSeq);
      }
      if (seq === reqSeq && !isStale()) {
        setBusy(false);
        renderOverviewView();
      }
    }
  };

  const loadActiveTab = async (force: boolean, manualRefresh = false): Promise<void> => {
    if (activeTab === 'overview') {
      await loadOverview(force, manualRefresh);
    } else {
      await loadRequests(force, manualRefresh);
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

    const escapeAttrVal = (val: string): string =>
      val.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/[\n\r\f\0]/g, '');
    const escapedCid = escapeAttrVal(cid);
    const escapedEncodedCid = escapeAttrVal(encodeURIComponent(cid));
    let nativeLink: HTMLElement | null = null;
    try {
      nativeLink =
        document.querySelector<HTMLElement>(
          `${CONVERSATION_ROW_SELECTOR}[data-cascade-id="${escapedCid}"]`
        ) ??
        document.querySelector<HTMLElement>(`a[href*="/c/${escapedCid}"]`) ??
        (escapedEncodedCid !== escapedCid
          ? document.querySelector<HTMLElement>(`a[href*="/c/${escapedEncodedCid}"]`)
          : null);
    } catch {
      nativeLink = null;
    }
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
    notifyOverlayOpen('full-pane');
    options?.onBeforeOpen?.();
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
    clearManualSpin();
    if (searchTimer !== null) {
      window.clearTimeout(searchTimer);
      searchTimer = null;
    }
    closeDropdowns();
    closeDrawer();
    if (paneEl) {
      paneEl.hidden = true;
      for (const k of ['tbody', 'overview-body', 'drawer-body', 'dd-menu-model', 'dd-menu-session', 'req-kpi-band']) {
        const el = getEl(k);
        if (el) el.innerHTML = '';
      }
    }
    requestsSnap = null;
    overviewSnap = null;
    sessionTitles = {};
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
    if (
      target.closest(`#${MONITOR_NAV_BTN_ID}`) ||
      target.closest(`#${MONITOR_PANE_ID}`) ||
      target.closest('#agt-activity-nav-btn') ||
      target.closest('[data-agt-act-read]')
    ) {
      return;
    }
    if (
      target.closest(`${SIDEBAR_NAV_SELECTOR} a, ${SIDEBAR_NAV_SELECTOR} button`) ||
      target.closest(CONVERSATION_ROW_SELECTOR) ||
      target.closest('[data-testid="conversation-list-sidebar"] a') ||
      target.closest('[data-agt-act-open]')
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
    unsubBodyDom = subscribeBodyChildList((mutations) => {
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
  }

  document.addEventListener('click', onDocumentClickCapture, true);
  document.addEventListener('keydown', onDocumentKeyDown, true);
  window.addEventListener('popstate', onHistoryNavigate);
  window.addEventListener('hashchange', onHistoryNavigate);
  window.addEventListener('agt:navigate-conversation', onHistoryNavigate);

  const unsubMonitorDrawerOverlay = registerOverlay('monitor-drawer', () => {
    if (selectedRow) closeDrawer();
  });

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    unsubMonitorDrawerOverlay();
    closeMonitor();
    clearManualSpin();
    if (observerTimer !== null) {
      window.clearTimeout(observerTimer);
      observerTimer = null;
    }
    if (searchTimer !== null) {
      window.clearTimeout(searchTimer);
      searchTimer = null;
    }
    unsubBodyDom?.();
    unsubBodyDom = null;
    document.removeEventListener('click', onDocumentClickCapture, true);
    document.removeEventListener('keydown', onDocumentKeyDown, true);
    window.removeEventListener('popstate', onHistoryNavigate);
    window.removeEventListener('hashchange', onHistoryNavigate);
    window.removeEventListener('agt:navigate-conversation', onHistoryNavigate);
    navBtn?.remove();
    navBtn = null;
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
