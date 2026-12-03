import type { ThemeConfig } from '../../shared/config.ts';
import { formatTps, formatDurationSec } from '../../shared/context.ts';
import {
  DEFAULT_CURRENCY_CONFIG,
  formatExchangeRate,
  formatRatePerMCurrency,
  type CurrencyDisplayLike,
} from '../../shared/currency.ts';
import { formatElapsedClock } from '../../shared/sidebar.ts';
import {
  buildTelemetryFromMemorySteps,
  extractLiveConversationStatus,
  formatClockHms,
  formatCompactDurationSec,
  formatCostUsd,
  formatElapsedVerbose,
  formatTelemetryTokens,
  resolveModelPricing,
  type ConversationTelemetrySnapshot,
  type LiveConversationStatus,
  type SpeedSample,
} from '../../shared/telemetry.ts';
import {
  findAgentStateManager,
  findCascadeIdFromElement,
  findHostReduxStore,
  findOverviewScrollContainer,
  getActiveConversationId,
  getOverviewConversationId,
  OVERVIEW_SECTION_ATTR,
  placeOverviewSection,
  readSelectedModelLabel,
  SELECTORS,
  type AgentStateManager,
  type HostReduxStore,
} from '../host/adapter.ts';
import { callDaemon, isDaemonRpcAvailable } from '../host/rpc.ts';
import type { SidebarTiming } from './sidebar.ts';

export const OVERVIEW_STATS_ATTR = 'data-agt-overview-stats';
export const HOVER_STATS_ATTR = 'data-agt-hover-stats';
export const HOVER_SCROLL_ATTR = 'data-agt-hc-scroll';
const OVERVIEW_STATS_SELECTOR = `[${OVERVIEW_STATS_ATTR}="true"]`;
const HOVER_STATS_SELECTOR = `[${HOVER_STATS_ATTR}="true"]`;

const HOVER_VIEWPORT_MARGIN_PX = 12;

export interface HoverPopupViewportFit {
  shiftY: number;
  scrollable: boolean;
}

/**
 * Computes a minimal vertical viewport clamp for a native hover popup without assuming any
 * fixed host alignOffset. Returns shiftY = 0 whenever the popup already fits inside the viewport.
 */
export function computeHoverPopupViewportFit(input: {
  nativeTop: number;
  height: number;
  viewportHeight: number;
  marginPx?: number;
}): HoverPopupViewportFit {
  const margin = input.marginPx ?? HOVER_VIEWPORT_MARGIN_PX;
  const { nativeTop, height, viewportHeight } = input;
  if (
    !Number.isFinite(nativeTop) ||
    !Number.isFinite(height) ||
    !Number.isFinite(viewportHeight) ||
    height <= 0 ||
    viewportHeight <= margin * 2
  ) {
    return { shiftY: 0, scrollable: false };
  }

  const maxAvail = viewportHeight - margin * 2;
  if (height > maxAvail) {
    const shift = Math.round(margin - nativeTop);
    return {
      shiftY: Math.abs(shift) < 1 ? 0 : shift,
      scrollable: true,
    };
  }

  let shiftY = 0;
  const nativeBottom = nativeTop + height;
  if (nativeBottom > viewportHeight - margin) {
    shiftY = viewportHeight - margin - nativeBottom;
  }
  if (nativeTop + shiftY < margin) {
    shiftY = margin - nativeTop;
  }

  const rounded = Math.round(shiftY);
  return {
    shiftY: Math.abs(rounded) < 1 ? 0 : rounded,
    scrollable: false,
  };
}
const IDLE_CACHE_TTL_MS = 15_000;
const RUNNING_CACHE_TTL_MS = 4_000;
const FAILED_CACHE_TTL_MS = 2_000;
const TELEMETRY_RPC_TIMEOUT_MS = 5_000;
const RPC_UNSUPPORTED_COOLDOWN_MS = 30_000;
const MAX_EMPTY_RETRIES = 4;
const DISCOVER_INTERVAL_MS = 1_000;
const TICK_INTERVAL_MS = 1_000;
const MAX_CLIENT_CACHE = 48;

/**
 * Distinguishes a legacy daemon missing `telemetry.get` from transient RPC failures (timeout/busy/dispose).
 */
export function classifyTelemetryRpcError(message: string): 'unsupported' | 'transient' {
  if (/unsupported|unknown\s+method|not\s+implemented/i.test(message)) {
    return 'unsupported';
  }
  return 'transient';
}

export interface MountSessionStatsOptions {
  generation?: number;
  getSidebarTiming?: (cascadeId: string) => SidebarTiming;
}

export interface SessionStatsHandle {
  dispose: () => void;
  setOverviewEnabled: (enabled: boolean) => void;
  isOverviewEnabled: () => boolean;
}

interface TelemetryCacheEntry {
  snapshot: ConversationTelemetrySnapshot | null;
  fetchedAtMs: number;
  stepCount: number;
  lastModifiedMs: number | null;
  lastFetchOk: boolean;
  viaRpc: boolean;
  consecutiveMisses: number;
  inFlight: Promise<ConversationTelemetrySnapshot | null> | null;
}

interface LiveElapsedBinding {
  prefix: string;
  mode: 'clock' | 'verbose';
  startMs: number;
  textNode: Text;
}

interface OverviewPanelBinding {
  panelEl: HTMLElement;
  scrollContainer: HTMLElement;
  scrollObserver: MutationObserver | null;
  layoutObserver: MutationObserver | null;
  sectionEl: HTMLElement;
  headerBtn: HTMLButtonElement;
  badgeSlotEl: HTMLSpanElement;
  bodyEl: HTMLDivElement;
  onHeaderClick: () => void;
  onBodyPointerMove: (e: MouseEvent) => void;
  onBodyMouseLeave: () => void;
  cascadeId: string | null;
  collapsed: boolean;
  lastRenderKey: string;
  liveElapsed: LiveElapsedBinding[];
  isSyncingDom: boolean;
}

interface HoverPopupBinding {
  popupEl: HTMLElement;
  sectionEl: HTMLDivElement;
  cascadeId: string;
  lastRenderKey: string;
  liveElapsed: LiveElapsedBinding[];
  appliedShiftY: number;
  appliedTranslate: string;
  fitRafId: number | null;
  resizeObserver: ResizeObserver | null;
  positionerObserver: MutationObserver | null;
  onAnimationEnd: () => void;
}

interface UiLabels {
  cardTitle: string;
  totalTokens: string;
  inputShort: string;
  outputShort: string;
  cacheHit: string;
  cacheReadShort: string;
  cacheWriteShort: string;
  estCost: string;
  requestsSuffix: string;
  recentOnlyShort: string;
  avgSpeed: string;
  latestSpeed: string;
  avgShort: string;
  peakShort: string;
  modelTime: string;
  toolTime: string;
  ttftLabel: string;
  thinkShort: string;
  replyShort: string;
  outputLabel: string;
  statusRunning: string;
  statusWaiting: (n: number) => string;
  statusBackground: (n: number) => string;
  statusCompleted: string;
  statusIdle: string;
  elapsedPrefix: string;
  completedDurationPrefix: string;
  startedAtPrefix: string;
  stepsCount: (n: number) => string;
  turnsStepsCount: (turns: number, steps: number) => string;
  emptyHint: string;
  loadingHint: string;
  costEstimateTitle: string;
  memorySliceHint: string;
}

const ZH_LABELS: UiLabels = {
  cardTitle: '会话统计',
  totalTokens: '总 Token',
  inputShort: '入',
  outputShort: '出',
  cacheHit: '缓存命中',
  cacheReadShort: '缓存',
  cacheWriteShort: '写',
  estCost: '估算费用',
  requestsSuffix: '次请求',
  recentOnlyShort: '仅近期',
  avgSpeed: '平均速度',
  latestSpeed: '最近速度',
  avgShort: '均',
  peakShort: '峰',
  modelTime: '模型用时',
  toolTime: '工具用时',
  ttftLabel: '首字延迟',
  thinkShort: '思考',
  replyShort: '回答',
  outputLabel: '输出',
  statusRunning: '运行中',
  statusWaiting: (n) => (n > 0 ? `待确认 (${n})` : '待确认'),
  statusBackground: (n) => (n > 0 ? `后台任务 (${n})` : '后台任务'),
  statusCompleted: '已完成',
  statusIdle: '空闲',
  elapsedPrefix: '已执行 ',
  completedDurationPrefix: '本次耗时 ',
  startedAtPrefix: '开始于 ',
  stepsCount: (n) => `共 ${n} 步`,
  turnsStepsCount: (turns, steps) => `${turns} 轮 / ${steps} 步`,
  emptyHint: '暂无模型生成记录',
  loadingHint: '正在统计会话数据…',
  costEstimateTitle: '按模型参考单价估算，非官方账单',
  memorySliceHint: '仅统计当前内存切片（重启后台服务后可读取整场完整记录）',
};

const EN_LABELS: UiLabels = {
  cardTitle: 'Session Stats',
  totalTokens: 'Total Tokens',
  inputShort: 'In',
  outputShort: 'Out',
  cacheHit: 'Cache Hit',
  cacheReadShort: 'Cached',
  cacheWriteShort: 'W',
  estCost: 'Est. Cost',
  requestsSuffix: 'reqs',
  recentOnlyShort: 'recent',
  avgSpeed: 'Avg Speed',
  latestSpeed: 'Latest Speed',
  avgShort: 'Avg',
  peakShort: 'Peak',
  modelTime: 'Model',
  toolTime: 'Tools',
  ttftLabel: 'TTFT',
  thinkShort: 'Think',
  replyShort: 'Reply',
  outputLabel: 'Out',
  statusRunning: 'Running',
  statusWaiting: (n) => (n > 0 ? `Waiting (${n})` : 'Waiting'),
  statusBackground: (n) => (n > 0 ? `Background (${n})` : 'Background'),
  statusCompleted: 'Done',
  statusIdle: 'Idle',
  elapsedPrefix: 'Elapsed ',
  completedDurationPrefix: 'Last run ',
  startedAtPrefix: 'Started ',
  stepsCount: (n) => `${n} steps`,
  turnsStepsCount: (turns, steps) => `${turns}t / ${steps} steps`,
  emptyHint: 'No generation metrics yet',
  loadingHint: 'Loading session stats…',
  costEstimateTitle: 'Estimated from reference model rates, not an official bill',
  memorySliceHint: 'Showing in-memory slice only (restart daemon for full session totals)',
};

function escHtml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatLiveText(mode: 'clock' | 'verbose', elapsedMs: number, isZh: boolean): string {
  if (mode === 'verbose' && isZh) return formatElapsedVerbose(elapsedMs);
  return formatElapsedClock(elapsedMs);
}

function findNearestPositionedAncestor(el: HTMLElement, maxDepth = 3): HTMLElement | null {
  let cur: HTMLElement | null = el.parentElement;
  for (let depth = 0; cur && depth < maxDepth; depth += 1, cur = cur.parentElement) {
    if (cur === document.body || cur === document.documentElement) break;
    try {
      const pos = window.getComputedStyle(cur).position;
      if (pos === 'fixed' || pos === 'absolute') return cur;
    } catch {
      break;
    }
  }
  return null;
}

function removeOverviewInjected(): void {
  const nodes = document.querySelectorAll(OVERVIEW_STATS_SELECTOR);
  for (let i = 0; i < nodes.length; i += 1) {
    nodes[i]?.remove();
  }
}

function removeAllInjected(): void {
  const nodes = document.querySelectorAll(`${OVERVIEW_STATS_SELECTOR}, ${HOVER_STATS_SELECTOR}`);
  for (let i = 0; i < nodes.length; i += 1) {
    nodes[i]?.remove();
  }
  const scrolledPopups = document.querySelectorAll<HTMLElement>(`[${HOVER_SCROLL_ATTR}="true"]`);
  for (let i = 0; i < scrolledPopups.length; i += 1) {
    scrolledPopups[i]?.removeAttribute(HOVER_SCROLL_ATTR);
  }
}

function createOverviewSectionDom(title: string): {
  sectionEl: HTMLElement;
  headerBtn: HTMLButtonElement;
  badgeSlotEl: HTMLSpanElement;
  bodyEl: HTMLDivElement;
} {
  const sectionEl = document.createElement('section');
  sectionEl.className = 'agt-ov-stats';
  sectionEl.setAttribute(OVERVIEW_STATS_ATTR, 'true');
  sectionEl.setAttribute(OVERVIEW_SECTION_ATTR, 'stats');
  sectionEl.setAttribute('data-agt-i18n-ignore', 'true');
  sectionEl.setAttribute('data-collapsed', 'false');
  sectionEl.setAttribute('aria-label', title);

  const headerBtn = document.createElement('button');
  headerBtn.type = 'button';
  headerBtn.className = 'agt-ov-stats-head';
  headerBtn.setAttribute('aria-expanded', 'true');

  const titleEl = document.createElement('span');
  titleEl.className = 'agt-ov-stats-title text-sm font-medium select-none';
  titleEl.textContent = title;

  const chevronNs = 'http://www.w3.org/2000/svg';
  const chevronEl = document.createElementNS(chevronNs, 'svg');
  chevronEl.setAttribute('class', 'agt-ov-stats-chevron');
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

  const badgeSlotEl = document.createElement('span');
  badgeSlotEl.className = 'agt-ov-stats-badge-slot';

  headerBtn.append(titleEl, chevronEl, badgeSlotEl);

  const bodyEl = document.createElement('div');
  bodyEl.className = 'agt-ov-stats-body';

  sectionEl.append(headerBtn, bodyEl);
  return { sectionEl, headerBtn, badgeSlotEl, bodyEl };
}

function buildStatusBadge(
  status: LiveConversationStatus,
  labels: UiLabels,
  nowMs: number
): { kind: string; text: string; pulse: boolean; hasLiveClock: boolean } {
  if (status.kind === 'waiting') {
    return {
      kind: 'waiting',
      text: labels.statusWaiting(status.waitingCount),
      pulse: true,
      hasLiveClock: false,
    };
  }
  if (status.kind === 'background') {
    return {
      kind: 'background',
      text: labels.statusBackground(status.backgroundTaskCount),
      pulse: true,
      hasLiveClock: false,
    };
  }
  if (status.kind === 'running') {
    const clock =
      status.runningStartMs !== null ? ` ${formatElapsedClock(nowMs - status.runningStartMs)}` : '';
    return {
      kind: 'running',
      text: `${labels.statusRunning}${clock}`,
      pulse: true,
      hasLiveClock: status.runningStartMs !== null,
    };
  }
  if (status.kind === 'completed') {
    const clock =
      status.completedDurationMs !== null ? ` ${formatElapsedClock(status.completedDurationMs)}` : '';
    return {
      kind: 'completed',
      text: `${labels.statusCompleted}${clock}`,
      pulse: false,
      hasLiveClock: false,
    };
  }
  return {
    kind: 'idle',
    text: labels.statusIdle,
    pulse: false,
    hasLiveClock: false,
  };
}

export function buildCostTileTooltip(
  snap: ConversationTelemetrySnapshot,
  isZh: boolean,
  currency: CurrencyDisplayLike = DEFAULT_CURRENCY_CONFIG
): string {
  const labels = isZh ? ZH_LABELS : EN_LABELS;
  const pricing = resolveModelPricing(snap.modelId, snap.modelLabel);
  const parts: string[] = [];

  if (pricing) {
    const baseRates = isZh
      ? `参考单价（每百万 Token）：入 ${formatRatePerMCurrency(pricing.inputPerM, currency)} / 出 ${formatRatePerMCurrency(pricing.outputPerM, currency)} / 缓存 ${formatRatePerMCurrency(pricing.cacheReadPerM, currency)}`
      : `Ref rates (per 1M): In ${formatRatePerMCurrency(pricing.inputPerM, currency)} / Out ${formatRatePerMCurrency(pricing.outputPerM, currency)} / Cache ${formatRatePerMCurrency(pricing.cacheReadPerM, currency)}`;
    parts.push(baseRates);

    if (pricing.longContext) {
      const lc = pricing.longContext;
      const thK = Math.round(lc.thresholdTokens / 1000);
      const lcRates = isZh
        ? `入 ${formatRatePerMCurrency(lc.inputPerM, currency)} / 出 ${formatRatePerMCurrency(lc.outputPerM, currency)} / 缓存 ${formatRatePerMCurrency(lc.cacheReadPerM, currency)}`
        : `In ${formatRatePerMCurrency(lc.inputPerM, currency)} / Out ${formatRatePerMCurrency(lc.outputPerM, currency)} / Cache ${formatRatePerMCurrency(lc.cacheReadPerM, currency)}`;
      if (snap.longContextRequests > 0) {
        parts.push(
          isZh
            ? `>${thK}K 阶梯价（${lcRates}）命中 ${snap.longContextRequests}/${snap.requestCount} 次`
            : `>${thK}K tier (${lcRates}) hit ${snap.longContextRequests}/${snap.requestCount} reqs`
        );
      } else {
        parts.push(
          isZh
            ? `单次输入 >${thK}K 自动按阶梯价（${lcRates}）计算`
            : `>${thK}K tier (${lcRates}) applies above ${thK}K input`
        );
      }
    }
  }

  if (currency.code === 'cny') {
    const rateText = formatExchangeRate(currency.cnyRate);
    parts.push(isZh ? `按 1 USD = ${rateText} CNY 换算` : `Converted at 1 USD = ${rateText} CNY`);
  }

  if (snap.source === 'memory') {
    parts.push(labels.memorySliceHint);
  }
  parts.push(labels.costEstimateTitle);
  return parts.join(isZh ? '；' : '; ');
}

function buildGridHtml(
  snap: ConversationTelemetrySnapshot,
  labels: UiLabels,
  compact: boolean,
  isZh: boolean,
  currency: CurrencyDisplayLike = DEFAULT_CURRENCY_CONFIG
): string {
  const totalTok = formatTelemetryTokens(snap.totalTokens);
  const tokSub = `${labels.inputShort} ${formatTelemetryTokens(snap.inputTokens)} · ${labels.outputShort} ${formatTelemetryTokens(snap.outputTokens)}`;

  const cacheVal = snap.cacheHitRate !== null ? `${(snap.cacheHitRate * 100).toFixed(1)}%` : '--';
  const cacheLevel = snap.cacheWarn
    ? 'warn'
    : snap.cacheHitRate !== null && snap.cacheHitRate >= 0.7
      ? 'ok'
      : 'neutral';
  const cacheSubParts = [`${labels.cacheReadShort} ${formatTelemetryTokens(snap.cacheReadTokens)}`];
  if (snap.cacheWriteTokens > 0) {
    cacheSubParts.push(`${labels.cacheWriteShort} ${formatTelemetryTokens(snap.cacheWriteTokens)}`);
  }
  const cacheSub = cacheSubParts.join(' · ');

  const rawCost = formatCostUsd(snap.estimatedCostUsd, currency);
  const costVal = rawCost !== '--' && snap.costEstimated ? `≈ ${rawCost}` : rawCost;
  const reqBase = `${snap.requestCount} ${labels.requestsSuffix}`;
  const costSub =
    snap.source === 'memory' ? `${reqBase} · ${labels.recentOnlyShort}` : reqBase;

  const hasLatestPeak =
    snap.latestTps !== null &&
    snap.latestTps !== undefined &&
    snap.peakTps !== null &&
    snap.peakTps !== undefined;
  const primarySpeed = hasLatestPeak ? snap.latestTps! : snap.avgTps;
  const speedLbl = hasLatestPeak ? labels.latestSpeed : labels.avgSpeed;
  const speedVal = primarySpeed !== null ? `${formatTps(primarySpeed)} tok/s` : '--';
  const speedLevel = primarySpeed !== null && primarySpeed >= 80 ? 'ok' : 'neutral';
  let speedSub: string;
  if (hasLatestPeak && snap.avgTps !== null) {
    speedSub = `${labels.avgShort} ${formatTps(snap.avgTps)} · ${labels.peakShort} ${formatTps(snap.peakTps!)}`;
  } else if (snap.peakTps !== null && snap.peakTps !== undefined) {
    speedSub = `${labels.peakShort} ${formatTps(snap.peakTps)} tok/s`;
  } else {
    speedSub = snap.avgTtftSec !== null ? `TTFT ${formatDurationSec(snap.avgTtftSec)}` : 'TTFT --';
  }
  const speedTipParts: string[] = [];
  if (snap.latestTps !== null && snap.latestTps !== undefined) {
    speedTipParts.push(`${labels.latestSpeed} ${snap.latestTps.toFixed(1)} tok/s`);
  }
  if (snap.avgTps !== null) {
    speedTipParts.push(`${labels.avgSpeed} ${snap.avgTps.toFixed(1)} tok/s`);
  }
  if (snap.peakTps !== null && snap.peakTps !== undefined) {
    speedTipParts.push(`${labels.peakShort} ${snap.peakTps.toFixed(1)} tok/s`);
  }
  if (snap.avgTtftSec !== null) {
    speedTipParts.push(`TTFT ${formatDurationSec(snap.avgTtftSec)}`);
  }
  const speedTitleAttr =
    speedTipParts.length > 0 ? ` title="${escHtml(speedTipParts.join(' · '))}"` : '';

  const gridClass = compact ? 'agt-stats-grid agt-stats-grid-compact' : 'agt-stats-grid';
  const costTitleAttr =
    rawCost !== '--' ? ` title="${escHtml(buildCostTileTooltip(snap, isZh, currency))}"` : '';

  return (
    `<div class="${gridClass}">` +
    `<div class="agt-stats-tile">` +
    `<div class="agt-stats-tile-lbl">${escHtml(labels.totalTokens)}</div>` +
    `<div class="agt-stats-tile-val">${escHtml(totalTok)}</div>` +
    `<div class="agt-stats-tile-sub" title="${escHtml(tokSub)}">${escHtml(tokSub)}</div>` +
    `</div>` +
    `<div class="agt-stats-tile">` +
    `<div class="agt-stats-tile-lbl">${escHtml(labels.cacheHit)}</div>` +
    `<div class="agt-stats-tile-val" data-level="${cacheLevel}">${escHtml(cacheVal)}</div>` +
    `<div class="agt-stats-tile-sub" title="${escHtml(cacheSub)}">${escHtml(cacheSub)}</div>` +
    `</div>` +
    `<div class="agt-stats-tile"${costTitleAttr}>` +
    `<div class="agt-stats-tile-lbl">${escHtml(labels.estCost)}</div>` +
    `<div class="agt-stats-tile-val">${escHtml(costVal)}</div>` +
    `<div class="agt-stats-tile-sub" title="${escHtml(costSub)}">${escHtml(costSub)}</div>` +
    `</div>` +
    `<div class="agt-stats-tile"${speedTitleAttr}>` +
    `<div class="agt-stats-tile-lbl">${escHtml(speedLbl)}</div>` +
    `<div class="agt-stats-tile-val" data-level="${speedLevel}">${escHtml(speedVal)}</div>` +
    `<div class="agt-stats-tile-sub" title="${escHtml(speedSub)}">${escHtml(speedSub)}</div>` +
    `</div>` +
    `</div>`
  );
}

let sparkUidSeq = 0;

function formatSparkMeta(sample: SpeedSample): string {
  const parts: string[] = [];
  if (sample.modelId) parts.push(sample.modelId);
  if (sample.timestampMs !== null && sample.timestampMs > 0) {
    const hms = formatClockHms(sample.timestampMs);
    if (hms) parts.push(hms);
  }
  return parts.join(' ');
}

function formatSparkVal(sample: SpeedSample): string {
  return `#${sample.seq} · ${sample.tps.toFixed(1)} tok/s`;
}

/**
 * Renders a lightweight interactive inline SVG sparkline of per-step output throughput.
 * Returns empty string when fewer than 2 valid samples exist.
 */
export function buildSpeedSparklineHtml(
  samples: readonly SpeedSample[] | undefined,
  gradSuffix?: string
): string {
  if (!samples || samples.length < 2) return '';
  const W = 240;
  const H = 52;
  const padX = 6;
  const padTop = 8;
  const padBottom = 6;

  let minV = samples[0].tps;
  let maxV = samples[0].tps;
  for (let i = 1; i < samples.length; i += 1) {
    if (samples[i].tps < minV) minV = samples[i].tps;
    if (samples[i].tps > maxV) maxV = samples[i].tps;
  }
  const low = minV * 0.86;
  const high = maxV * 1.08;
  const span = Math.max(1, high - low);

  const pts = samples.map((s, i) => {
    const x = padX + (i / (samples.length - 1)) * (W - padX * 2);
    const y = padTop + (1 - (s.tps - low) / span) * (H - padTop - padBottom);
    return { x, y, sample: s };
  });

  let lineD = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = Math.max(2, Math.min(H - 2, p1.y + (p2.y - p0.y) / 6));
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = Math.max(2, Math.min(H - 2, p2.y - (p3.y - p1.y) / 6));
    lineD += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }

  const lastPt = pts[pts.length - 1];
  const areaD = `${lineD} L ${lastPt.x.toFixed(1)} ${H} L ${pts[0].x.toFixed(1)} ${H} Z`;
  const gradId = `agt-spark-grad-${gradSuffix ?? ++sparkUidSeq}`;
  const defaultVal = formatSparkVal(lastPt.sample);
  const defaultMeta = formatSparkMeta(lastPt.sample);
  const segW = (W - padX * 2) / (pts.length - 1);

  const hitRects = pts
    .map((p, idx) => {
      const rx = Math.max(0, p.x - segW / 2);
      const rw = Math.min(W - rx, segW);
      return (
        `<rect class="agt-stats-spark-hit" x="${rx.toFixed(1)}" y="0" width="${rw.toFixed(1)}" height="${H}" ` +
        `data-agt-spark-idx="${idx}" data-x="${p.x.toFixed(1)}" data-y="${p.y.toFixed(1)}" ` +
        `data-val="${escHtml(formatSparkVal(p.sample))}" data-meta="${escHtml(formatSparkMeta(p.sample))}" />`
      );
    })
    .join('');

  return (
    `<div class="agt-stats-spark" data-def-x="${lastPt.x.toFixed(1)}" data-def-y="${lastPt.y.toFixed(1)}" ` +
    `data-def-val="${escHtml(defaultVal)}" data-def-meta="${escHtml(defaultMeta)}">` +
    `<div class="agt-stats-spark-head">` +
    `<span class="agt-stats-spark-val">${escHtml(defaultVal)}</span>` +
    `<span class="agt-stats-spark-meta" title="${escHtml(defaultMeta)}">${escHtml(defaultMeta)}</span>` +
    `</div>` +
    `<svg class="agt-stats-spark-svg" viewBox="0 0 ${W} ${H}" aria-hidden="true">` +
    `<defs>` +
    `<linearGradient id="${escHtml(gradId)}" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0%" stop-color="var(--primary, var(--agt-accent))" stop-opacity="0.18" />` +
    `<stop offset="100%" stop-color="var(--primary, var(--agt-accent))" stop-opacity="0.01" />` +
    `</linearGradient>` +
    `</defs>` +
    `<path class="agt-stats-spark-area" d="${areaD}" fill="url(#${escHtml(gradId)})" />` +
    `<path class="agt-stats-spark-line" d="${lineD}" />` +
    `<line class="agt-stats-spark-guide" x1="${lastPt.x.toFixed(1)}" y1="${padTop - 2}" x2="${lastPt.x.toFixed(1)}" y2="${H - padBottom}" />` +
    `<circle class="agt-stats-spark-dot" cx="${lastPt.x.toFixed(1)}" cy="${lastPt.y.toFixed(1)}" r="2.3" />` +
    hitRects +
    `</svg>` +
    `</div>`
  );
}

/**
 * Renders the 3-column model time / tool time / TTFT breakdown strip for Overview.
 */
export function buildDurationStripHtml(
  snap: ConversationTelemetrySnapshot,
  isZh: boolean
): string {
  const modelSec = snap.modelTimeSec ?? 0;
  const toolSec = snap.toolTimeSec ?? 0;
  const ttftSec = snap.avgTtftSec;
  if (modelSec <= 0 && toolSec <= 0 && ttftSec === null) return '';

  const labels = isZh ? ZH_LABELS : EN_LABELS;
  const modelText = formatCompactDurationSec(modelSec, isZh);
  const toolText = formatCompactDurationSec(toolSec, isZh);
  const ttftText = formatCompactDurationSec(ttftSec, isZh);

  return (
    `<div class="agt-stats-durations">` +
    `<div class="agt-stats-dur-col">` +
    `<div class="agt-stats-dur-lbl">${escHtml(labels.modelTime)}</div>` +
    `<div class="agt-stats-dur-val">${escHtml(modelText)}</div>` +
    `</div>` +
    `<div class="agt-stats-dur-col">` +
    `<div class="agt-stats-dur-lbl">${escHtml(labels.toolTime)}</div>` +
    `<div class="agt-stats-dur-val">${escHtml(toolText)}</div>` +
    `</div>` +
    `<div class="agt-stats-dur-col">` +
    `<div class="agt-stats-dur-lbl">${escHtml(labels.ttftLabel)}</div>` +
    `<div class="agt-stats-dur-val">${escHtml(ttftText)}</div>` +
    `</div>` +
    `</div>`
  );
}

function applySparklinePoint(
  sparkEl: HTMLElement,
  x: string,
  y: string,
  val: string,
  meta: string
): void {
  const valEl = sparkEl.querySelector<HTMLElement>('.agt-stats-spark-val');
  const metaEl = sparkEl.querySelector<HTMLElement>('.agt-stats-spark-meta');
  const guideEl = sparkEl.querySelector<SVGLineElement>('.agt-stats-spark-guide');
  const dotEl = sparkEl.querySelector<SVGCircleElement>('.agt-stats-spark-dot');
  if (valEl && valEl.textContent !== val) valEl.textContent = val;
  if (metaEl && metaEl.textContent !== meta) {
    metaEl.textContent = meta;
    metaEl.title = meta;
  }
  if (guideEl) {
    guideEl.setAttribute('x1', x);
    guideEl.setAttribute('x2', x);
  }
  if (dotEl) {
    dotEl.setAttribute('cx', x);
    dotEl.setAttribute('cy', y);
  }
}

function buildOutputBreakdownText(snap: ConversationTelemetrySnapshot, labels: UiLabels): string {
  if (snap.thinkingOutputTokens > 0) {
    return `${labels.thinkShort} ${formatTelemetryTokens(snap.thinkingOutputTokens)} · ${labels.replyShort} ${formatTelemetryTokens(snap.responseOutputTokens)}`;
  }
  if (snap.outputTokens > 0) {
    return `${labels.outputLabel} ${formatTelemetryTokens(snap.outputTokens)}`;
  }
  return '';
}

export function buildStatsMetaHtml(input: {
  snap: ConversationTelemetrySnapshot;
  live: LiveConversationStatus;
  nowMs: number;
  isZh: boolean;
  mode: 'overview' | 'hover';
}): string {
  const { snap, live, nowMs, isZh, mode } = input;
  const labels = isZh ? ZH_LABELS : EN_LABELS;
  const startMs =
    live.runningStartMs ??
    snap.lastUserInputMs ??
    live.lastUserInputMs ??
    snap.startedAtMs ??
    live.createdAtMs;
  const startClock = startMs ? `${labels.startedAtPrefix}${formatClockHms(startMs)}` : '';
  const outputSplit = buildOutputBreakdownText(snap, labels);
  const modelDisplay = snap.modelLabel || snap.modelId || '';
  const outputSplitSpan = outputSplit
    ? `<span class="agt-stats-meta-muted" title="${escHtml(outputSplit)}">${escHtml(outputSplit)}</span>`
    : '';

  const totalSteps = Math.max(live.stepCount || 0, snap.stepCount || 0);
  const totalTurns = snap.turnCount ?? 0;
  const stepsLabelText =
    totalSteps > 0
      ? totalTurns > 0
        ? labels.turnsStepsCount(totalTurns, totalSteps)
        : labels.stepsCount(totalSteps)
      : '';
  const stepsSpan = stepsLabelText
    ? `<span class="agt-stats-meta-muted">${escHtml(stepsLabelText)}</span>`
    : '';

  let row1RightHtml = '';
  let row2RightHtml = '';

  if (mode === 'overview') {
    if (live.isRunning && live.runningStartMs !== null) {
      const elapsedStr = formatLiveText('verbose', nowMs - live.runningStartMs, isZh);
      row1RightHtml =
        `<span class="agt-stats-meta-accent" data-agt-live-elapsed="verbose" data-agt-live-prefix="${escHtml(labels.elapsedPrefix)}">` +
        `${escHtml(`${labels.elapsedPrefix}${elapsedStr}`)}</span>`;
      if (live.waitingCount > 0) {
        row2RightHtml = `<span class="agt-stats-meta-warn">${escHtml(labels.statusWaiting(live.waitingCount))}</span>`;
      } else if (live.backgroundTaskCount > 0) {
        row2RightHtml = `<span class="agt-stats-meta-accent">${escHtml(labels.statusBackground(live.backgroundTaskCount))}</span>`;
      } else {
        row2RightHtml = outputSplitSpan || stepsSpan;
      }
    } else if (live.completedDurationMs !== null) {
      row1RightHtml = `<span class="agt-stats-meta-strong">${escHtml(`${labels.completedDurationPrefix}${formatLiveText('verbose', live.completedDurationMs, isZh)}`)}</span>`;
      row2RightHtml = outputSplitSpan;
    } else {
      row1RightHtml = outputSplitSpan || stepsSpan;
      row2RightHtml = outputSplit ? stepsSpan : '';
    }
  } else {
    if (live.isRunning && live.runningStartMs !== null) {
      const elapsedStr = formatLiveText('verbose', nowMs - live.runningStartMs, isZh);
      row1RightHtml =
        `<span class="agt-stats-meta-accent" data-agt-live-elapsed="verbose" data-agt-live-prefix="${escHtml(labels.elapsedPrefix)}">` +
        `${escHtml(`${labels.elapsedPrefix}${elapsedStr}`)}</span>`;
      row2RightHtml = outputSplitSpan;
    } else {
      row1RightHtml = outputSplitSpan;
      row2RightHtml = stepsSpan;
    }
  }

  const row1Html =
    startClock || row1RightHtml
      ? `<div class="agt-stats-meta-row">` +
        `<div class="agt-stats-meta-left">${escHtml(startClock)}</div>` +
        `<div class="agt-stats-meta-right">${row1RightHtml}</div>` +
        `</div>`
      : '';
  const modelTitleAttr = modelDisplay ? ` title="${escHtml(modelDisplay)}"` : '';
  const row2Html =
    modelDisplay || row2RightHtml
      ? `<div class="agt-stats-meta-row">` +
        `<div class="agt-stats-meta-left agt-stats-model"${modelTitleAttr}>${escHtml(modelDisplay)}</div>` +
        `<div class="agt-stats-meta-right">${row2RightHtml}</div>` +
        `</div>`
      : '';

  return row1Html || row2Html ? `<div class="agt-stats-meta">${row1Html}${row2Html}</div>` : '';
}

function bindLiveElapsedNodes(
  container: HTMLElement,
  runningStartMs: number | null,
  isZh: boolean
): LiveElapsedBinding[] {
  if (runningStartMs === null) return [];
  const out: LiveElapsedBinding[] = [];
  const targets = container.querySelectorAll<HTMLElement>('[data-agt-live-elapsed]');
  for (let i = 0; i < targets.length; i += 1) {
    const el = targets[i];
    if (!el) continue;
    const mode = el.getAttribute('data-agt-live-elapsed') === 'verbose' ? 'verbose' : 'clock';
    const prefix = el.getAttribute('data-agt-live-prefix') ?? '';
    const textNode =
      el.firstChild && el.firstChild.nodeType === 3
        ? (el.firstChild as Text)
        : el.appendChild(document.createTextNode(''));
    const nextText = `${prefix}${formatLiveText(mode, Date.now() - runningStartMs, isZh)}`;
    if (textNode.nodeValue !== nextText) {
      textNode.nodeValue = nextText;
    }
    out.push({ prefix, mode, startMs: runningStartMs, textNode });
  }
  return out;
}

/**
 * Mounts both the right-side Overview bottom telemetry section and the
 * left-side native Hover Card telemetry enhancement.
 */
export function mountSessionStats(
  config: ThemeConfig,
  opts: MountSessionStatsOptions = {}
): SessionStatsHandle {
  let overviewEnabled = config.sidebar.overviewStats;
  const enableHover = config.sidebar.hoverStats;

  const isZh = config.i18n.enabled;
  const labels = isZh ? ZH_LABELS : EN_LABELS;

  let disposed = false;
  let visibilityBound = false;
  let store: HostReduxStore | null = null;
  let unsubscribeStore: (() => void) | null = null;
  let agentMgr: AgentStateManager | null = null;
  let discoverTimer: number | null = null;
  let tickTimer: number | null = null;
  let syncRafId: number | null = null;
  let bodyObserver: MutationObserver | null = null;
  let rpcUnsupportedUntilMs = 0;
  let lastHoveredSidebarCid: string | null = null;

  let lastTrajectoryRef: unknown = undefined;
  let lastSidePanelRef: unknown = undefined;
  let lastConversationRef: unknown = undefined;
  let lastLayoutRef: unknown = undefined;

  const cache = new Map<string, TelemetryCacheEntry>();
  const overviewPanels = new Map<HTMLElement, OverviewPanelBinding>();
  const hoverPopups = new Map<HTMLElement, HoverPopupBinding>();

  const isStale = (): boolean =>
    disposed || (opts.generation !== undefined && globalThis.__AGT_GEN__ !== opts.generation);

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

  const cancelSyncRaf = () => {
    if (syncRafId !== null) {
      window.cancelAnimationFrame(syncRafId);
      syncRafId = null;
    }
  };

  const getStoreState = (): Record<string, unknown> | null => {
    if (!store) return null;
    try {
      const st = store.getState();
      return st && typeof st === 'object' ? st : null;
    } catch {
      return null;
    }
  };

  const getLiveStatus = (cascadeId: string): LiveConversationStatus => {
    const timing = opts.getSidebarTiming?.(cascadeId);
    return extractLiveConversationStatus(getStoreState(), cascadeId, timing);
  };

  const readMemoryFallback = (cascadeId: string): ConversationTelemetrySnapshot | null => {
    if (!agentMgr) {
      agentMgr = findAgentStateManager();
    }
    if (!agentMgr) return null;
    try {
      const provider = agentMgr.peek(cascadeId);
      const state = provider?.getState();
      const trajSlice = state?.trajectorySlice as Record<string, unknown> | undefined;
      const steps = trajSlice?.stepsInSlice;
      const turnCount = Array.isArray(state?.turns) ? state.turns.length : undefined;
      const stepCount =
        typeof trajSlice?.totalStepsLength === 'number' ? trajSlice.totalStepsLength : undefined;
      const fallbackModel = readSelectedModelLabel();
      return buildTelemetryFromMemorySteps(cascadeId, steps, fallbackModel, {
        turnCount,
        stepCount,
      });
    } catch {
      return null;
    }
  };

  const touchCacheEntry = (cid: string, entry: TelemetryCacheEntry) => {
    cache.delete(cid);
    cache.set(cid, entry);
    if (cache.size > MAX_CLIENT_CACHE) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  };

  const requestTelemetry = (cascadeId: string, live: LiveConversationStatus): void => {
    if (isStale() || !cascadeId || document.hidden) return;
    const nowMs = Date.now();
    const existing = cache.get(cascadeId);
    const canCallRpc = isDaemonRpcAvailable() && nowMs >= rpcUnsupportedUntilMs;
    const metaChanged =
      existing &&
      (existing.stepCount !== live.stepCount || existing.lastModifiedMs !== live.lastModifiedMs);
    const rpcJustRecovered = Boolean(existing && !existing.viaRpc && canCallRpc);
    const baseTtlMs =
      live.isRunning || live.kind === 'background' ? RUNNING_CACHE_TTL_MS : IDLE_CACHE_TTL_MS;
    const ttlMs = existing && !existing.lastFetchOk ? FAILED_CACHE_TTL_MS : baseTtlMs;

    if (existing) {
      if (existing.inFlight) return;
      if (!metaChanged && !rpcJustRecovered && nowMs - existing.fetchedAtMs < ttlMs) return;
    }

    if (!canCallRpc) {
      const memSnap = readMemoryFallback(cascadeId);
      const nextEntry: TelemetryCacheEntry = {
        snapshot: memSnap ?? existing?.snapshot ?? null,
        fetchedAtMs: nowMs,
        stepCount: live.stepCount,
        lastModifiedMs: live.lastModifiedMs,
        lastFetchOk: Boolean(memSnap && memSnap.requestCount > 0),
        viaRpc: false,
        consecutiveMisses: memSnap && memSnap.requestCount > 0 ? 0 : (existing?.consecutiveMisses ?? 0) + 1,
        inFlight: null,
      };
      touchCacheEntry(cascadeId, nextEntry);
      if (memSnap) scheduleRenderForCascade(cascadeId);
      return;
    }

    const entry: TelemetryCacheEntry = existing ?? {
      snapshot: readMemoryFallback(cascadeId),
      fetchedAtMs: 0,
      stepCount: live.stepCount,
      lastModifiedMs: live.lastModifiedMs,
      lastFetchOk: false,
      viaRpc: false,
      consecutiveMisses: 0,
      inFlight: null,
    };

    const reqPromise = callDaemon('telemetry.get', { cascadeId }, TELEMETRY_RPC_TIMEOUT_MS)
      .then((res): { snap: ConversationTelemetrySnapshot | null; ok: boolean } => {
        if (isStale()) return { snap: null, ok: false };
        if (res.ok && res.snapshot) {
          if (res.snapshot.requestCount > 0) {
            return { snap: res.snapshot, ok: true };
          }
          const memSnap = readMemoryFallback(cascadeId);
          if (memSnap && memSnap.requestCount > 0) {
            return { snap: memSnap, ok: false };
          }
          // SQLite DB exists with 0 gen_metadata rows; keep retrying briefly if conversation has activity.
          const expectsData = live.isRunning || live.kind === 'background' || live.stepCount > 0;
          return { snap: res.snapshot, ok: !expectsData };
        }
        return { snap: readMemoryFallback(cascadeId), ok: false };
      })
      .catch((err): { snap: ConversationTelemetrySnapshot | null; ok: boolean } => {
        const msg = err instanceof Error ? err.message : String(err);
        if (classifyTelemetryRpcError(msg) === 'unsupported') {
          rpcUnsupportedUntilMs = Date.now() + RPC_UNSUPPORTED_COOLDOWN_MS;
        }
        return { snap: readMemoryFallback(cascadeId), ok: false };
      })
      .then(({ snap, ok }) => {
        if (isStale()) return null;
        const latestLive = getLiveStatus(cascadeId);
        entry.inFlight = null;
        entry.fetchedAtMs = Date.now();
        entry.stepCount = latestLive.stepCount;
        entry.lastModifiedMs = latestLive.lastModifiedMs;
        entry.viaRpc = true;
        const hasMetrics = Boolean(snap && snap.requestCount > 0);
        entry.lastFetchOk = ok && hasMetrics;
        entry.consecutiveMisses = hasMetrics ? 0 : metaChanged ? 1 : entry.consecutiveMisses + 1;
        if (snap && (snap.requestCount > 0 || !entry.snapshot || entry.snapshot.requestCount === 0)) {
          entry.snapshot = snap;
        } else if (entry.snapshot === null) {
          entry.snapshot = null;
        }
        touchCacheEntry(cascadeId, entry);
        scheduleRenderForCascade(cascadeId);
        return entry.snapshot;
      });

    entry.inFlight = reqPromise;
    touchCacheEntry(cascadeId, entry);
  };

  const needsTelemetryRetry = (cascadeId: string): boolean => {
    if (!cascadeId || !isDaemonRpcAvailable() || Date.now() < rpcUnsupportedUntilMs) return false;
    const live = getLiveStatus(cascadeId);
    if (live.isRunning || live.kind === 'background') return true;
    if (live.stepCount <= 0) return false;
    const entry = cache.get(cascadeId);
    if (!entry) return true;
    if (entry.snapshot && entry.snapshot.requestCount > 0) return false;
    return !entry.lastFetchOk && entry.consecutiveMisses < MAX_EMPTY_RETRIES;
  };

  const hasActiveLiveTickers = (): boolean => {
    for (const binding of overviewPanels.values()) {
      if (!binding.sectionEl.isConnected) continue;
      if (binding.liveElapsed.length > 0) return true;
      if (binding.cascadeId && needsTelemetryRetry(binding.cascadeId)) return true;
    }
    for (const binding of hoverPopups.values()) {
      if (!binding.popupEl.isConnected) continue;
      if (binding.liveElapsed.length > 0) return true;
      if (needsTelemetryRetry(binding.cascadeId)) return true;
    }
    return false;
  };

  const syncTickLifecycle = () => {
    if (isStale() || document.hidden || !hasActiveLiveTickers()) {
      stopTickTimer();
      return;
    }
    if (tickTimer === null) {
      tickTimer = window.setInterval(() => {
        if (isStale()) {
          dispose();
          return;
        }
        if (document.hidden || !hasActiveLiveTickers()) {
          stopTickTimer();
          return;
        }
        const nowMs = Date.now();
        for (const binding of overviewPanels.values()) {
          if (!binding.sectionEl.isConnected) continue;
          for (const item of binding.liveElapsed) {
            const nextText = `${item.prefix}${formatLiveText(item.mode, nowMs - item.startMs, isZh)}`;
            if (item.textNode.nodeValue !== nextText) {
              item.textNode.nodeValue = nextText;
            }
          }
          if (binding.cascadeId && needsTelemetryRetry(binding.cascadeId)) {
            requestTelemetry(binding.cascadeId, getLiveStatus(binding.cascadeId));
          }
        }
        for (const binding of hoverPopups.values()) {
          if (!binding.popupEl.isConnected) {
            teardownHoverPopupBinding(binding, false);
            hoverPopups.delete(binding.popupEl);
            continue;
          }
          for (const item of binding.liveElapsed) {
            const nextText = `${item.prefix}${formatLiveText(item.mode, nowMs - item.startMs, isZh)}`;
            if (item.textNode.nodeValue !== nextText) {
              item.textNode.nodeValue = nextText;
            }
          }
          if (needsTelemetryRetry(binding.cascadeId)) {
            requestTelemetry(binding.cascadeId, getLiveStatus(binding.cascadeId));
          }
        }
      }, TICK_INTERVAL_MS);
    }
  };

  const renderOverviewSection = (binding: OverviewPanelBinding) => {
    const { sectionEl, headerBtn, badgeSlotEl, bodyEl } = binding;
    const cid = binding.cascadeId;
    if (!sectionEl.isConnected || !cid) return;

    const live = getLiveStatus(cid);
    requestTelemetry(cid, live);

    const entry = cache.get(cid);
    const snap = entry?.snapshot ?? null;
    const loading = !snap && Boolean(entry?.inFlight);
    const nowMs = Date.now();

    const renderKey = [
      cid,
      binding.collapsed ? 1 : 0,
      snap?.source ?? '',
      snap?.updatedAtMs ?? 0,
      snap?.requestCount ?? -1,
      snap?.turnCount ?? 0,
      snap?.stepCount ?? 0,
      snap?.longContextRequests ?? 0,
      snap?.latestTps !== null && snap?.latestTps !== undefined ? Math.round(snap.latestTps * 10) : -1,
      snap?.peakTps !== null && snap?.peakTps !== undefined ? Math.round(snap.peakTps * 10) : -1,
      snap?.modelTimeSec ?? 0,
      snap?.toolTimeSec ?? 0,
      snap?.speedHistory?.length ?? 0,
      loading ? 1 : 0,
      live.kind,
      live.waitingCount,
      live.backgroundTaskCount,
      live.runningStartMs ?? 0,
      live.completedDurationMs ?? 0,
      live.stepCount,
    ].join('|');

    if (renderKey === binding.lastRenderKey) {
      syncTickLifecycle();
      return;
    }
    binding.lastRenderKey = renderKey;

    const collapsedStr = binding.collapsed ? 'true' : 'false';
    if (sectionEl.getAttribute('data-collapsed') !== collapsedStr) {
      sectionEl.setAttribute('data-collapsed', collapsedStr);
    }
    const expandedStr = binding.collapsed ? 'false' : 'true';
    if (headerBtn.getAttribute('aria-expanded') !== expandedStr) {
      headerBtn.setAttribute('aria-expanded', expandedStr);
    }
    if (bodyEl.hidden !== binding.collapsed) {
      bodyEl.hidden = binding.collapsed;
    }

    const badge = buildStatusBadge(live, labels, nowMs);
    const badgeTextHtml = badge.hasLiveClock
      ? `<span data-agt-live-elapsed="clock" data-agt-live-prefix="${escHtml(`${labels.statusRunning} `)}">${escHtml(badge.text)}</span>`
      : escHtml(badge.text);

    badgeSlotEl.innerHTML =
      `<span class="agt-stats-badge" data-kind="${badge.kind}">` +
      (badge.pulse ? `<span class="agt-stats-badge-dot" aria-hidden="true"></span>` : '') +
      badgeTextHtml +
      `</span>`;

    if (!binding.collapsed) {
      if (snap && snap.requestCount > 0) {
        const nextTitle = snap.source === 'memory' ? labels.memorySliceHint : '';
        if (bodyEl.title !== nextTitle) {
          bodyEl.title = nextTitle;
        }
        const sparkHtml = buildSpeedSparklineHtml(snap.speedHistory);
        const durationHtml = buildDurationStripHtml(snap, isZh);
        const metaHtml = buildStatsMetaHtml({ snap, live, nowMs, isZh, mode: 'overview' });
        bodyEl.innerHTML =
          buildGridHtml(snap, labels, false, isZh, config.currency) + sparkHtml + durationHtml + metaHtml;
      } else {
        if (bodyEl.title !== '') {
          bodyEl.title = '';
        }
        bodyEl.innerHTML =
          `<div class="agt-ov-stats-empty">` +
          escHtml(loading ? labels.loadingHint : labels.emptyHint) +
          `</div>`;
      }
    }

    binding.liveElapsed = bindLiveElapsedNodes(
      sectionEl,
      live.isRunning ? live.runningStartMs : null,
      isZh
    );
    syncTickLifecycle();
  };

  const renderHoverSection = (binding: HoverPopupBinding) => {
    const { popupEl, sectionEl, cascadeId } = binding;
    if (!popupEl.isConnected || !sectionEl.isConnected) return;

    const live = getLiveStatus(cascadeId);
    requestTelemetry(cascadeId, live);

    const entry = cache.get(cascadeId);
    const snap = entry?.snapshot ?? null;
    const loading = !snap && Boolean(entry?.inFlight);
    const nowMs = Date.now();

    const renderKey = [
      cascadeId,
      snap?.source ?? '',
      snap?.updatedAtMs ?? 0,
      snap?.requestCount ?? -1,
      snap?.turnCount ?? 0,
      snap?.stepCount ?? 0,
      snap?.latestTps !== null && snap?.latestTps !== undefined ? Math.round(snap.latestTps * 10) : -1,
      snap?.peakTps !== null && snap?.peakTps !== undefined ? Math.round(snap.peakTps * 10) : -1,
      snap?.longContextRequests ?? 0,
      loading ? 1 : 0,
      live.kind,
      live.waitingCount,
      live.backgroundTaskCount,
      live.runningStartMs ?? 0,
      live.completedDurationMs ?? 0,
      live.stepCount,
      snap?.lastUserMessage ?? '',
    ].join('|');

    if (renderKey === binding.lastRenderKey) {
      syncTickLifecycle();
      return;
    }
    binding.lastRenderKey = renderKey;

    const hasNonIdleStatus = live.kind !== 'idle';
    if (!snap && !loading && !hasNonIdleStatus) {
      sectionEl.setAttribute('data-agt-empty', 'true');
      sectionEl.innerHTML = '';
      binding.liveElapsed = [];
      resetHoverPopupViewportFit(binding);
      syncTickLifecycle();
      return;
    }
    sectionEl.removeAttribute('data-agt-empty');

    const parts: string[] = [];

    if (hasNonIdleStatus) {
      const badge = buildStatusBadge(live, labels, nowMs);
      const startMs = live.runningStartMs ?? live.lastUserInputMs ?? snap?.startedAtMs ?? null;
      const rightInfo =
        live.isRunning && live.runningStartMs !== null
          ? `<span class="agt-hc-status-time" data-agt-live-elapsed="clock" data-agt-live-prefix="">${escHtml(formatElapsedClock(nowMs - live.runningStartMs))}</span>`
          : live.completedDurationMs !== null
            ? `<span class="agt-hc-status-time">${escHtml(formatElapsedClock(live.completedDurationMs))}</span>`
            : startMs
              ? `<span class="agt-hc-status-time">${escHtml(formatClockHms(startMs))}</span>`
              : '';
      const statusLabel =
        live.kind === 'running'
          ? labels.statusRunning
          : badge.text;

      parts.push(
        `<div class="agt-hc-status" data-kind="${badge.kind}">` +
          `<span class="agt-hc-status-left">` +
          (badge.pulse ? `<span class="agt-stats-badge-dot" aria-hidden="true"></span>` : '') +
          `<span>${escHtml(statusLabel)}</span>` +
          `</span>` +
          rightInfo +
          `</div>`
      );
    }

    if (snap && snap.requestCount > 0) {
      parts.push(buildGridHtml(snap, labels, true, isZh, config.currency));

      const metaHtml = buildStatsMetaHtml({ snap, live, nowMs, isZh, mode: 'hover' });
      if (metaHtml) {
        parts.push(metaHtml);
      }

      if (snap.lastUserMessage) {
        parts.push(
          `<div class="agt-hc-quote" title="${escHtml(snap.lastUserMessage)}">${escHtml(snap.lastUserMessage)}</div>`
        );
      }
    } else if (loading) {
      parts.push(`<div class="agt-hc-loading">${escHtml(labels.loadingHint)}</div>`);
    }

    sectionEl.innerHTML = parts.join('');
    binding.liveElapsed = bindLiveElapsedNodes(
      sectionEl,
      live.isRunning ? live.runningStartMs : null,
      isZh
    );
    scheduleHoverPopupViewportFit(binding);
    syncTickLifecycle();
  };

  const scheduleRenderForCascade = (cascadeId: string) => {
    if (isStale()) return;
    for (const binding of overviewPanels.values()) {
      if (binding.cascadeId === cascadeId && binding.sectionEl.isConnected) {
        renderOverviewSection(binding);
      }
    }
    for (const binding of hoverPopups.values()) {
      if (binding.cascadeId === cascadeId && binding.popupEl.isConnected) {
        renderHoverSection(binding);
      }
    }
  };

  const syncOverviewLayoutAttr = (binding: OverviewPanelBinding) => {
    const layout = binding.panelEl.getAttribute('data-layout') === 'cards' ? 'cards' : 'single';
    if (binding.sectionEl.getAttribute('data-layout') !== layout) {
      binding.sectionEl.setAttribute('data-layout', layout);
    }
  };

  const attachSectionToContainer = (binding: OverviewPanelBinding) => {
    syncOverviewLayoutAttr(binding);
    binding.isSyncingDom = true;
    try {
      placeOverviewSection(binding.scrollContainer, binding.sectionEl, 'stats');
    } finally {
      binding.scrollObserver?.takeRecords();
      binding.isSyncingDom = false;
    }
  };

  const detachOverviewSectionDom = (binding: OverviewPanelBinding) => {
    if (!binding.sectionEl.parentElement) return;
    binding.isSyncingDom = true;
    try {
      binding.sectionEl.remove();
    } finally {
      binding.scrollObserver?.takeRecords();
      binding.isSyncingDom = false;
    }
  };

  const teardownOverviewPanelBinding = (binding: OverviewPanelBinding) => {
    binding.scrollObserver?.disconnect();
    binding.scrollObserver = null;
    binding.layoutObserver?.disconnect();
    binding.layoutObserver = null;
    binding.headerBtn.removeEventListener('click', binding.onHeaderClick);
    binding.bodyEl.removeEventListener('mousemove', binding.onBodyPointerMove);
    binding.bodyEl.removeEventListener('click', binding.onBodyPointerMove);
    binding.bodyEl.removeEventListener('mouseleave', binding.onBodyMouseLeave);
    detachOverviewSectionDom(binding);
    binding.cascadeId = null;
    binding.lastRenderKey = '';
    binding.liveElapsed = [];
  };

  const bindScrollObserver = (binding: OverviewPanelBinding) => {
    binding.scrollObserver?.disconnect();
    binding.scrollObserver = null;
    if (typeof MutationObserver !== 'function') return;
    const obs = new MutationObserver(() => {
      if (isStale() || !overviewEnabled || binding.isSyncingDom) return;
      if (!binding.panelEl.isConnected || !binding.scrollContainer.isConnected) {
        scheduleFullSync();
        return;
      }
      if (binding.cascadeId && binding.scrollContainer.lastElementChild !== binding.sectionEl) {
        attachSectionToContainer(binding);
      }
    });
    obs.observe(binding.scrollContainer, { childList: true });
    binding.scrollObserver = obs;
  };

  const syncOverviewPanel = (binding: OverviewPanelBinding) => {
    if (isStale() || !overviewEnabled || !binding.panelEl.isConnected) {
      teardownOverviewPanelBinding(binding);
      overviewPanels.delete(binding.panelEl);
      syncTickLifecycle();
      return;
    }

    const nextContainer = findOverviewScrollContainer(binding.panelEl);
    if (nextContainer !== binding.scrollContainer) {
      binding.scrollContainer = nextContainer;
      bindScrollObserver(binding);
    }

    const cid =
      getOverviewConversationId(binding.panelEl) ??
      findCascadeIdFromElement(binding.panelEl) ??
      getActiveConversationId();
    if (!cid) {
      binding.cascadeId = null;
      binding.lastRenderKey = '';
      binding.liveElapsed = [];
      detachOverviewSectionDom(binding);
      syncTickLifecycle();
      return;
    }

    binding.cascadeId = cid;
    attachSectionToContainer(binding);
    renderOverviewSection(binding);
  };

  const scanOverviewPanels = () => {
    if (!overviewEnabled || isStale()) return;
    const found = document.querySelectorAll<HTMLElement>(SELECTORS.overviewPanel);
    const activeSet = new Set<HTMLElement>();

    for (let i = 0; i < found.length; i += 1) {
      const panelEl = found[i];
      if (!panelEl) continue;
      activeSet.add(panelEl);
      let binding = overviewPanels.get(panelEl);
      if (!binding) {
        const scrollContainer = findOverviewScrollContainer(panelEl);
        const dom = createOverviewSectionDom(labels.cardTitle);
        const onBodyPointerMove = (e: MouseEvent) => {
          const hit = (e.target as Element | null)?.closest<SVGElement>('[data-agt-spark-idx]');
          if (!hit) return;
          const sparkEl = hit.closest<HTMLElement>('.agt-stats-spark');
          if (!sparkEl) return;
          const x = hit.getAttribute('data-x');
          const y = hit.getAttribute('data-y');
          const val = hit.getAttribute('data-val');
          const meta = hit.getAttribute('data-meta') ?? '';
          if (x && y && val) {
            applySparklinePoint(sparkEl, x, y, val, meta);
          }
        };
        const onBodyMouseLeave = () => {
          const sparkEl = dom.bodyEl.querySelector<HTMLElement>('.agt-stats-spark');
          if (!sparkEl) return;
          const x = sparkEl.getAttribute('data-def-x');
          const y = sparkEl.getAttribute('data-def-y');
          const val = sparkEl.getAttribute('data-def-val');
          const meta = sparkEl.getAttribute('data-def-meta') ?? '';
          if (x && y && val) {
            applySparklinePoint(sparkEl, x, y, val, meta);
          }
        };
        const nextBinding: OverviewPanelBinding = {
          panelEl,
          scrollContainer,
          scrollObserver: null,
          layoutObserver: null,
          sectionEl: dom.sectionEl,
          headerBtn: dom.headerBtn,
          badgeSlotEl: dom.badgeSlotEl,
          bodyEl: dom.bodyEl,
          onHeaderClick: () => {
            nextBinding.collapsed = !nextBinding.collapsed;
            renderOverviewSection(nextBinding);
          },
          onBodyPointerMove,
          onBodyMouseLeave,
          cascadeId: null,
          collapsed: false,
          lastRenderKey: '',
          liveElapsed: [],
          isSyncingDom: false,
        };
        dom.headerBtn.addEventListener('click', nextBinding.onHeaderClick);
        dom.bodyEl.addEventListener('mousemove', nextBinding.onBodyPointerMove);
        dom.bodyEl.addEventListener('click', nextBinding.onBodyPointerMove);
        dom.bodyEl.addEventListener('mouseleave', nextBinding.onBodyMouseLeave);
        bindScrollObserver(nextBinding);
        if (typeof MutationObserver === 'function') {
          const layoutObs = new MutationObserver(() => {
            if (isStale() || !overviewEnabled) return;
            syncOverviewLayoutAttr(nextBinding);
          });
          layoutObs.observe(panelEl, { attributes: true, attributeFilter: ['data-layout'] });
          nextBinding.layoutObserver = layoutObs;
        }
        binding = nextBinding;
        overviewPanels.set(panelEl, binding);
      }
      syncOverviewPanel(binding);
    }

    let removed = false;
    for (const [panelEl, binding] of overviewPanels) {
      if (!activeSet.has(panelEl) || !panelEl.isConnected) {
        teardownOverviewPanelBinding(binding);
        overviewPanels.delete(panelEl);
        removed = true;
      }
    }
    if (removed) syncTickLifecycle();
  };

  const resetHoverPopupViewportFit = (binding: HoverPopupBinding) => {
    const { popupEl } = binding;
    if (binding.fitRafId !== null) {
      window.cancelAnimationFrame(binding.fitRafId);
      binding.fitRafId = null;
    }
    try {
      // Only clear inline translate if it still matches what we wrote (never clobber host styles).
      if (binding.appliedTranslate && popupEl.style.translate === binding.appliedTranslate) {
        popupEl.style.translate = '';
      }
      if (popupEl.hasAttribute(HOVER_SCROLL_ATTR)) {
        popupEl.removeAttribute(HOVER_SCROLL_ATTR);
      }
    } catch {
      // Ignore detached or restricted style errors.
    }
    binding.appliedShiftY = 0;
    binding.appliedTranslate = '';
  };

  const syncHoverPopupViewportFit = (binding: HoverPopupBinding) => {
    if (isStale()) return;
    const { popupEl, sectionEl } = binding;
    if (!popupEl.isConnected || !sectionEl.isConnected) return;
    if (sectionEl.getAttribute('data-agt-empty') === 'true') {
      resetHoverPopupViewportFit(binding);
      return;
    }

    const viewportHeight = window.innerHeight;
    if (!Number.isFinite(viewportHeight) || viewportHeight <= HOVER_VIEWPORT_MARGIN_PX * 2) return;

    const currentTranslate = popupEl.style.translate || '';
    // Back off immediately if a future host update owns inline `style.translate` on the popup.
    if (currentTranslate !== '' && currentTranslate !== binding.appliedTranslate) {
      binding.appliedShiftY = 0;
      binding.appliedTranslate = '';
      return;
    }

    const activeShiftY = currentTranslate === binding.appliedTranslate ? binding.appliedShiftY : 0;
    const rect = popupEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const layoutHeight = popupEl.offsetHeight > 0 ? popupEl.offsetHeight : rect.height;
    const nativeTop = rect.top - activeShiftY;
    const fit = computeHoverPopupViewportFit({
      nativeTop,
      height: layoutHeight,
      viewportHeight,
      marginPx: HOVER_VIEWPORT_MARGIN_PX,
    });

    if (fit.shiftY === 0) {
      if (currentTranslate !== '') {
        popupEl.style.translate = '';
      }
      binding.appliedShiftY = 0;
      binding.appliedTranslate = '';
    } else if (fit.shiftY !== activeShiftY || currentTranslate === '') {
      popupEl.style.translate = `0px ${fit.shiftY}px`;
      binding.appliedShiftY = fit.shiftY;
      binding.appliedTranslate = popupEl.style.translate;
    }

    if (fit.scrollable) {
      if (!popupEl.hasAttribute(HOVER_SCROLL_ATTR)) {
        popupEl.setAttribute(HOVER_SCROLL_ATTR, 'true');
      }
    } else if (popupEl.hasAttribute(HOVER_SCROLL_ATTR)) {
      popupEl.removeAttribute(HOVER_SCROLL_ATTR);
    }
  };

  const scheduleHoverPopupViewportFit = (binding: HoverPopupBinding) => {
    if (isStale() || !binding.popupEl.isConnected) return;
    if (binding.fitRafId !== null) return;
    binding.fitRafId = window.requestAnimationFrame(() => {
      binding.fitRafId = null;
      if (isStale()) return;
      syncHoverPopupViewportFit(binding);
    });
  };

  const teardownHoverPopupBinding = (binding: HoverPopupBinding, removeSection: boolean) => {
    resetHoverPopupViewportFit(binding);
    binding.resizeObserver?.disconnect();
    binding.resizeObserver = null;
    binding.positionerObserver?.disconnect();
    binding.positionerObserver = null;
    binding.popupEl.removeEventListener('animationend', binding.onAnimationEnd);
    if (removeSection) {
      binding.sectionEl.remove();
    }
  };

  const attachHoverPopup = (popupEl: HTMLElement) => {
    if (!enableHover || isStale() || !popupEl.isConnected) return;
    const cid =
      findCascadeIdFromElement(popupEl) ??
      findCascadeIdFromElement(popupEl.firstElementChild);
    if (!cid) return;

    const existing = hoverPopups.get(popupEl);
    if (existing && existing.sectionEl.isConnected) {
      if (existing.cascadeId !== cid) {
        existing.cascadeId = cid;
        existing.lastRenderKey = '';
      }
      renderHoverSection(existing);
      scheduleHoverPopupViewportFit(existing);
      return;
    }
    if (existing) {
      teardownHoverPopupBinding(existing, false);
      hoverPopups.delete(popupEl);
    }

    const staleSection = popupEl.querySelector<HTMLDivElement>(HOVER_STATS_SELECTOR);
    const sectionEl = staleSection ?? document.createElement('div');
    sectionEl.className = 'agt-hc-stats';
    sectionEl.setAttribute(HOVER_STATS_ATTR, 'true');
    sectionEl.setAttribute('data-agt-i18n-ignore', 'true');
    if (sectionEl.parentElement !== popupEl) {
      popupEl.appendChild(sectionEl);
    }

    const binding: HoverPopupBinding = {
      popupEl,
      sectionEl,
      cascadeId: cid,
      lastRenderKey: '',
      liveElapsed: [],
      appliedShiftY: 0,
      appliedTranslate: '',
      fitRafId: null,
      resizeObserver: null,
      positionerObserver: null,
      onAnimationEnd: () => scheduleHoverPopupViewportFit(binding),
    };

    // Re-measure cleanly after entrance animations (e.g. animate-slideIn) settle.
    popupEl.addEventListener('animationend', binding.onAnimationEnd);

    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => {
        if (isStale()) return;
        scheduleHoverPopupViewportFit(binding);
      });
      ro.observe(popupEl);
      binding.resizeObserver = ro;
    }

    // Track host repositioning when the same popup node is reused across sidebar rows.
    const positioner = findNearestPositionedAncestor(popupEl);
    if (positioner && typeof MutationObserver === 'function') {
      const po = new MutationObserver(() => {
        if (isStale()) return;
        scheduleHoverPopupViewportFit(binding);
      });
      po.observe(positioner, { attributes: true, attributeFilter: ['style'] });
      binding.positionerObserver = po;
    }

    hoverPopups.set(popupEl, binding);
    renderHoverSection(binding);
    scheduleHoverPopupViewportFit(binding);
  };

  const scanHoverPopupsInNode = (node: Node) => {
    if (!(node instanceof HTMLElement)) return;
    if (node.hasAttribute(HOVER_STATS_ATTR) || node.hasAttribute(OVERVIEW_STATS_ATTR)) return;
    if (node.matches(SELECTORS.hoverCardPopup)) {
      attachHoverPopup(node);
      return;
    }
    const nested = node.querySelectorAll<HTMLElement>(SELECTORS.hoverCardPopup);
    for (let i = 0; i < nested.length; i += 1) {
      const popup = nested[i];
      if (popup) attachHoverPopup(popup);
    }
  };

  const pruneDisconnectedHoverPopups = () => {
    let removed = false;
    for (const [popupEl, binding] of hoverPopups) {
      if (!popupEl.isConnected) {
        teardownHoverPopupBinding(binding, false);
        hoverPopups.delete(popupEl);
        removed = true;
      }
    }
    if (removed) syncTickLifecycle();
  };

  const scheduleFullSync = () => {
    if (isStale() || (!overviewEnabled && !enableHover) || syncRafId !== null) return;
    syncRafId = window.requestAnimationFrame(() => {
      syncRafId = null;
      if (isStale()) return;
      if (overviewEnabled) scanOverviewPanels();
      if (enableHover) {
        pruneDisconnectedHoverPopups();
        const popups = document.querySelectorAll<HTMLElement>(SELECTORS.hoverCardPopup);
        for (let i = 0; i < popups.length; i += 1) {
          const p = popups[i];
          if (p) attachHoverPopup(p);
        }
      }
    });
  };

  const onStoreChange = () => {
    if (isStale()) {
      dispose();
      return;
    }
    const state = getStoreState();
    if (!state) return;
    const trajRef = state.trajectorySummaries;
    const spRef = state.sidePanelV2;
    const convRef = state.conversation;
    const layoutRef = state.multiConvoLayout;
    if (
      trajRef === lastTrajectoryRef &&
      spRef === lastSidePanelRef &&
      convRef === lastConversationRef &&
      layoutRef === lastLayoutRef
    ) {
      return;
    }
    lastTrajectoryRef = trajRef;
    lastSidePanelRef = spRef;
    lastConversationRef = convRef;
    lastLayoutRef = layoutRef;
    scheduleFullSync();
  };

  const ensureStoreAttached = (): boolean => {
    if (store) return true;
    const found = findHostReduxStore();
    if (!found) return false;
    store = found;
    unsubscribeStore = found.subscribe(onStoreChange);
    onStoreChange();
    return true;
  };

  let hoverWarmTimer: number | null = null;
  const clearHoverWarmTimer = () => {
    if (hoverWarmTimer !== null) {
      window.clearTimeout(hoverWarmTimer);
      hoverWarmTimer = null;
    }
  };

  const onPointerOver = (ev: Event) => {
    if (!enableHover || isStale() || document.hidden) return;
    const target = ev.target;
    if (!(target instanceof Element)) return;
    const row = target.closest<HTMLElement>(SELECTORS.sidebarRow);
    const cid = row?.getAttribute('data-cascade-id')?.trim().toLowerCase();
    if (!cid) {
      clearHoverWarmTimer();
      lastHoveredSidebarCid = '';
      return;
    }
    if (cid !== lastHoveredSidebarCid) {
      lastHoveredSidebarCid = cid;
      clearHoverWarmTimer();
      // Debounce hover pre-warm (150ms) so fast pointer sweeps across sidebar rows never burst RPCs.
      hoverWarmTimer = window.setTimeout(() => {
        hoverWarmTimer = null;
        if (!isStale() && !document.hidden && lastHoveredSidebarCid === cid) {
          requestTelemetry(cid, getLiveStatus(cid));
        }
      }, 150);
    }
  };

  const onWindowResize = () => {
    if (isStale()) return;
    for (const binding of hoverPopups.values()) {
      if (binding.popupEl.isConnected) {
        scheduleHoverPopupViewportFit(binding);
      }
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
    scheduleFullSync();
    syncTickLifecycle();
  };

  const startBodyObserver = () => {
    if (!document.body || bodyObserver) return;
    bodyObserver = new MutationObserver((mutations) => {
      if (isStale() || (!overviewEnabled && !enableHover)) return;
      let sawOverviewPanel = false;
      for (let i = 0; i < mutations.length; i += 1) {
        const m = mutations[i];
        if (!m) continue;
        // Skip high-frequency streaming/virtualized mutations inside chat turns and sidebar rows.
        if (
          m.target instanceof Element &&
          m.target.closest('[data-testid="agent-response"], [data-testid="conversation-list-sidebar"]')
        ) {
          continue;
        }
        for (let j = 0; j < m.addedNodes.length; j += 1) {
          const added = m.addedNodes[j];
          if (!(added instanceof HTMLElement)) continue;
          if (
            added.hasAttribute(OVERVIEW_STATS_ATTR) ||
            added.hasAttribute(HOVER_STATS_ATTR) ||
            added.hasAttribute(OVERVIEW_SECTION_ATTR)
          ) {
            continue;
          }
          if (enableHover && added.tagName === 'DIV') {
            scanHoverPopupsInNode(added);
          }
          if (
            overviewEnabled &&
            !sawOverviewPanel &&
            (added.matches(SELECTORS.overviewPanel) ||
              added.matches(SELECTORS.overviewPanelHost) ||
              (added.childElementCount > 0 && Boolean(added.querySelector(SELECTORS.overviewPanel))))
          ) {
            sawOverviewPanel = true;
          }
        }
        if (enableHover && m.removedNodes.length > 0 && hoverPopups.size > 0) {
          pruneDisconnectedHoverPopups();
        }
      }
      if (sawOverviewPanel) {
        scheduleFullSync();
      }
    });
    // Observe portal mounts & pane changes cheaply by watching childList on body and portal roots.
    bodyObserver.observe(document.body, { childList: true, subtree: true });
  };

  const stopIdleWatchersIfInactive = () => {
    if (overviewEnabled || enableHover) return;
    stopDiscoverTimer();
    stopTickTimer();
    clearHoverWarmTimer();
    cancelSyncRaf();
    if (bodyObserver) {
      bodyObserver.disconnect();
      bodyObserver = null;
    }
    if (unsubscribeStore) {
      try {
        unsubscribeStore();
      } catch {
        // Ignore teardown errors.
      }
      unsubscribeStore = null;
    }
    store = null;
  };

  const ensureVisibilityBound = () => {
    if (visibilityBound) return;
    document.addEventListener('visibilitychange', onVisibilityChange);
    visibilityBound = true;
  };

  const tryBootstrap = () => {
    if (isStale()) {
      dispose();
      return;
    }
    if (document.hidden) return;
    if (!overviewEnabled && !enableHover) {
      stopIdleWatchersIfInactive();
      return;
    }
    ensureVisibilityBound();
    const hasStore = ensureStoreAttached();
    startBodyObserver();
    if (overviewEnabled) {
      scanOverviewPanels();
    }
    if (overviewPanels.size > 0 || hoverPopups.size > 0) {
      scheduleFullSync();
    }
    if (hasStore && (!overviewEnabled || overviewPanels.size > 0)) {
      stopDiscoverTimer();
    }
  };

  const setOverviewEnabled = (next: boolean) => {
    if (isStale() || overviewEnabled === next) return;
    overviewEnabled = next;
    if (!overviewEnabled) {
      for (const binding of overviewPanels.values()) {
        teardownOverviewPanelBinding(binding);
      }
      overviewPanels.clear();
      removeOverviewInjected();
      syncTickLifecycle();
      stopIdleWatchersIfInactive();
      return;
    }
    removeOverviewInjected();
    tryBootstrap();
    if (!store || overviewPanels.size === 0) {
      if (discoverTimer === null) {
        discoverTimer = window.setInterval(tryBootstrap, DISCOVER_INTERVAL_MS);
      }
    }
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    overviewEnabled = false;
    stopDiscoverTimer();
    stopTickTimer();
    clearHoverWarmTimer();
    cancelSyncRaf();

    if (bodyObserver) {
      bodyObserver.disconnect();
      bodyObserver = null;
    }
    for (const binding of overviewPanels.values()) {
      teardownOverviewPanelBinding(binding);
    }
    overviewPanels.clear();

    for (const binding of hoverPopups.values()) {
      teardownHoverPopupBinding(binding, true);
    }
    hoverPopups.clear();

    if (unsubscribeStore) {
      try {
        unsubscribeStore();
      } catch {
        // Ignore teardown errors.
      }
      unsubscribeStore = null;
    }
    store = null;
    agentMgr = null;
    cache.clear();

    if (enableHover) {
      document.removeEventListener('pointerover', onPointerOver, true);
      window.removeEventListener('resize', onWindowResize);
    }
    if (visibilityBound) {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      visibilityBound = false;
    }
    if (opts.generation === undefined || globalThis.__AGT_GEN__ === opts.generation) {
      removeAllInjected();
    }
  };

  removeAllInjected();
  if (enableHover) {
    document.addEventListener('pointerover', onPointerOver, true);
    window.addEventListener('resize', onWindowResize, { passive: true });
  }
  if (overviewEnabled || enableHover) {
    tryBootstrap();
    if (!store || (overviewEnabled && overviewPanels.size === 0)) {
      discoverTimer = window.setInterval(tryBootstrap, DISCOVER_INTERVAL_MS);
    }
  }

  return {
    dispose,
    setOverviewEnabled,
    isOverviewEnabled: () => overviewEnabled,
  };
}
