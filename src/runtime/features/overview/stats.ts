import { subscribeBodyChildList } from '../../host/dom-bus.ts';
import { notifyOverlayOpen, registerOverlay } from '../../host/overlay-bus.ts';
import { resolveUiLocale, type ThemeConfig } from '../../../shared/core/config.ts';
import { formatCacheHitPct, formatTps } from '../../../shared/features/context.ts';
import {
  DEFAULT_CURRENCY_CONFIG,
  formatExchangeRate,
  formatRatePerMCurrency,
  type CurrencyDisplayLike,
} from '../../../shared/features/currency.ts';
import { formatElapsedClock } from '../../../shared/features/sidebar.ts';
import { applyDigitRoll } from '../../../shared/ui/digit-roll.ts';
import {
  buildSpeedSparklineHtml,
  handleSparklinePointer,
  resetSparklinePointer,
} from '../../../shared/ui/sparkline.ts';
import { METRIC_GAP } from '../../../shared/ui/text.ts';
import {
  CACHE_HIT_DEADBAND_PP,
  computeSpeedDeltaPct,
  extractLiveConversationStatus,
  formatClockHms,
  formatCompactDurationSec,
  formatCostUsd,
  formatElapsedVerbose,
  formatTelemetryTokens,
  MIN_CACHE_COMPARE_SAMPLES,
  normalizeSpeedCompareDim,
  resolveModelPricing,
  resolveModelSpeedCompare,
  SPEED_COMPARE_DIMS,
  SPEED_DELTA_DEADBAND_PCT,
  TTFT_FASTER_THRESHOLD_PCT,
  TTFT_SLOWER_THRESHOLD_PCT,
  type ConversationTelemetrySnapshot,
  type LiveConversationStatus,
  type ModelSpeedComparison,
  type ResolvedModelSpeedCompare,
  type SpeedCompareDim,
} from '../../../shared/features/telemetry.ts';
import {
  escapeHtml as escHtml,
  findCascadeIdFromElement,
  findHostReduxStore,
  findOverviewScrollContainer,
  findSidebarHoverCardCascadeId,
  getActiveConversationId,
  getOverviewConversationId,
  OVERVIEW_SECTION_ATTR,
  placeOverviewSection,
  SELECTORS,
  type HostReduxStore,
} from '../../host/adapter.ts';
import { classifyTelemetryRpcError, sharedTelemetryStore } from '../../host/telemetry-store.ts';
import type { SidebarTiming } from '../sidebar/index.ts';

export { buildSpeedSparklineHtml, classifyTelemetryRpcError };

export const OVERVIEW_STATS_ATTR = 'data-agt-overview-stats';
export const HOVER_STATS_ATTR = 'data-agt-hover-stats';
export const HOVER_SCROLL_ATTR = 'data-agt-hc-scroll';
export const HOVER_SUPPRESSED_ATTR = 'data-agt-hc-suppressed';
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
const DISCOVER_INTERVAL_MS = 1_000;
const TICK_INTERVAL_MS = 1_000;
const SPEED_DIM_STORAGE_KEY = 'agt:stats:speedDim';

function loadStoredSpeedDim(): SpeedCompareDim {
  try {
    return normalizeSpeedCompareDim(window.localStorage.getItem(SPEED_DIM_STORAGE_KEY));
  } catch {
    return '7d';
  }
}

function saveStoredSpeedDim(dim: SpeedCompareDim): void {
  try {
    window.localStorage.setItem(SPEED_DIM_STORAGE_KEY, dim);
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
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
  onBodyClick: (e: MouseEvent) => void;
  onBodyMouseLeave: () => void;
  cascadeId: string | null;
  collapsed: boolean;
  splitOpen: boolean;
  lastRenderKey: string;
  lastBadgeKey: string;
  lastBodyKey: string;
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
  fitTimerId: number | null;
  resizeObserver: ResizeObserver | null;
  positionerObserver: MutationObserver | null;
  onAnimationEnd: () => void;
  onPointerMove: (e: MouseEvent) => void;
  onMouseLeave: () => void;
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
  genSpeed: string;
  latestShort: string;
  avgShort: string;
  peakShort: string;
  baseShort: string;
  speedCompareLabel: string;
  dimLabels: Record<SpeedCompareDim, string>;
  speedFlat: string;
  hideModelSplit: string;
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
  turnStartedPrefix: string;
  lastPromptPrefix: string;
  stepsCount: (n: number) => string;
  turnsStepsCount: (turns: number, steps: number) => string;
  emptyHint: string;
  loadingHint: string;
  costEstimateTitle: string;
  memorySliceHint: string;
}

function getUiLabels(isZh: boolean): UiLabels {
  const t = (zh: string, en: string) => (isZh ? zh : en);
  return {
    cardTitle: t('会话统计', 'Session Stats'),
    totalTokens: t('总 Token', 'Total Tokens'),
    inputShort: t('未缓存', 'Uncached'),
    outputShort: t('输出', 'Out'),
    cacheHit: t('缓存命中', 'Cache Hit'),
    cacheReadShort: t('命中', 'Hit'),
    cacheWriteShort: t('写入', 'Write'),
    estCost: t('估算费用', 'Est. Cost'),
    requestsSuffix: t('次请求', 'reqs'),
    recentOnlyShort: t('近期记录', 'recent'),
    avgSpeed: t('平均速度', 'Avg Speed'),
    latestSpeed: t('最近速度', 'Latest Speed'),
    genSpeed: t('生成速度', 'Gen Speed'),
    latestShort: t('最近速度', 'Latest'),
    avgShort: t('平均', 'Avg'),
    peakShort: t('峰值', 'Peak'),
    baseShort: t('历史', 'History'),
    speedCompareLabel: t('历史对比', 'History'),
    dimLabels: {
      '24h': t('近24小时', '24h'),
      '7d': t('近7天', '7d'),
      '30d': t('近30天', '30d'),
      all: t('全部', 'All'),
    },
    speedFlat: t('持平', 'Flat'),
    hideModelSplit: t('收起', 'Hide'),
    modelTime: t('模型用时', 'Model'),
    toolTime: t('工具用时', 'Tools'),
    ttftLabel: t('首字延迟', 'TTFT'),
    thinkShort: t('思考', 'Think'),
    replyShort: t('回答', 'Reply'),
    outputLabel: t('输出', 'Output'),
    statusRunning: t('运行中', 'Running'),
    statusWaiting: (n) => (isZh ? (n > 0 ? `待确认 ${n} 项` : '待确认') : n > 0 ? `Waiting (${n})` : 'Waiting'),
    statusBackground: (n) => (isZh ? (n > 0 ? `后台 ${n} 项` : '后台任务') : n > 0 ? `Background (${n})` : 'Background'),
    statusCompleted: t('已完成', 'Done'),
    statusIdle: t('空闲', 'Idle'),
    elapsedPrefix: t('已运行 ', 'Elapsed '),
    completedDurationPrefix: t('上轮耗时 ', 'Last run '),
    startedAtPrefix: t('开始于 ', 'Started '),
    turnStartedPrefix: t('本轮开始 ', 'Turn '),
    lastPromptPrefix: t('最近提问 ', 'Last prompt '),
    stepsCount: (n) => (isZh ? `共 ${n} 步` : `${n} steps`),
    turnsStepsCount: (turns, steps) => (isZh ? `${turns} 轮 / ${steps} 步` : `${turns}t / ${steps} steps`),
    emptyHint: t('暂无会话统计', 'No session stats yet'),
    loadingHint: t('加载会话统计…', 'Loading session stats…'),
    costEstimateTitle: t('按模型参考单价估算，非官方账单', 'Estimated from reference model rates, not an official bill'),
    memorySliceHint: t('仅含近期内存记录，重启后台服务后可读取完整统计', 'In-memory slice only; restart daemon for full totals'),
  };
}

const ZH_LABELS = getUiLabels(true);
const EN_LABELS = getUiLabels(false);

function formatLiveText(mode: 'clock' | 'verbose', elapsedMs: number, isZh: boolean): string {
  if (mode === 'verbose' && isZh) return formatElapsedVerbose(elapsedMs);
  return formatElapsedClock(elapsedMs);
}

function findNearestPositionedAncestor(el: HTMLElement, maxDepth = 3): HTMLElement | null {
  let cur: HTMLElement | null = el.parentElement;
  for (let depth = 0; cur && depth < maxDepth; depth += 1, cur = cur.parentElement) {
    if (cur === document.body || cur === document.documentElement) break;
    const inlinePos = cur.style?.position;
    if (inlinePos === 'fixed' || inlinePos === 'absolute') return cur;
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
      ? `参考单价（每百万 Token）：输入 ${formatRatePerMCurrency(pricing.inputPerM, currency)} / 输出 ${formatRatePerMCurrency(pricing.outputPerM, currency)} / 缓存 ${formatRatePerMCurrency(pricing.cacheReadPerM, currency)}`
      : `Ref rates (per 1M): In ${formatRatePerMCurrency(pricing.inputPerM, currency)} / Out ${formatRatePerMCurrency(pricing.outputPerM, currency)} / Cache ${formatRatePerMCurrency(pricing.cacheReadPerM, currency)}`;
    parts.push(baseRates);

    if (pricing.longContext) {
      const lc = pricing.longContext;
      const thK = Math.round(lc.thresholdTokens / 1000);
      const lcRates = isZh
        ? `输入 ${formatRatePerMCurrency(lc.inputPerM, currency)} / 输出 ${formatRatePerMCurrency(lc.outputPerM, currency)} / 缓存 ${formatRatePerMCurrency(lc.cacheReadPerM, currency)}`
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

function getActiveModelSpeed(snap: ConversationTelemetrySnapshot): ModelSpeedComparison | null {
  if (!snap.modelSpeeds || snap.modelSpeeds.length === 0) return null;
  if (snap.activeModel) {
    const matched = snap.modelSpeeds.find((m) => m.model === snap.activeModel);
    if (matched) return matched;
  }
  return snap.modelSpeeds[0] ?? null;
}

type CompareTone = 'ok' | 'ok-soft' | 'warn-soft' | 'warn' | 'muted';

function resolveCompareTone(better: boolean, strong: boolean): CompareTone {
  return better ? (strong ? 'ok' : 'ok-soft') : strong ? 'warn' : 'warn-soft';
}

function resolveDisplaySpeedDelta(resolved: ResolvedModelSpeedCompare | null): number | null {
  if (!resolved) return null;
  if (
    resolved.curTps !== null &&
    resolved.baseTps !== null &&
    formatTps(resolved.curTps) === formatTps(resolved.baseTps)
  ) {
    return 0;
  }
  return resolved.tpsDeltaPct;
}

function resolveDisplayTtftDelta(
  resolved: ResolvedModelSpeedCompare | null,
  isZh: boolean
): number | null {
  if (!resolved) return null;
  if (
    resolved.curTtftSec !== null &&
    resolved.baseTtftSec !== null &&
    formatCompactDurationSec(resolved.curTtftSec, isZh) ===
      formatCompactDurationSec(resolved.baseTtftSec, isZh)
  ) {
    return 0;
  }
  return resolved.ttftDeltaPct;
}

function formatSpeedCompareBadge(
  pct: number | null,
  isZh: boolean,
  labels: UiLabels
): { text: string; tone: CompareTone } | null {
  if (pct === null) return null;
  if (pct === 0) return { text: labels.speedFlat, tone: 'muted' };
  const abs = Math.abs(pct);
  return {
    text: pct > 0 ? (isZh ? `快 ${pct}%` : `+${pct}%`) : isZh ? `慢 ${abs}%` : `-${abs}%`,
    tone: resolveCompareTone(pct > 0, abs >= SPEED_DELTA_DEADBAND_PCT),
  };
}

function formatCacheCompareBadge(
  deltaPp: number | null,
  isZh: boolean,
  labels: UiLabels
): { text: string; tone: CompareTone } | null {
  if (deltaPp === null) return null;
  const abs = Math.abs(deltaPp);
  if (abs < 0.05) return { text: labels.speedFlat, tone: 'muted' };
  const absText = abs >= 10 ? `${Math.round(abs)}%` : `${abs.toFixed(1)}%`;
  return {
    text:
      deltaPp > 0
        ? isZh
          ? `高 ${absText}`
          : `+${absText}`
        : isZh
          ? `低 ${absText}`
          : `-${absText}`,
    tone: resolveCompareTone(deltaPp > 0, abs >= CACHE_HIT_DEADBAND_PP),
  };
}

function formatTtftCompareBadge(
  pct: number | null,
  isZh: boolean
): { text: string; tone: CompareTone } | null {
  if (pct === null || pct === 0) return null;
  const faster = pct < 0;
  const abs = Math.abs(pct);
  return {
    text: faster ? (isZh ? `快 ${abs}%` : `-${abs}%`) : isZh ? `慢 ${abs}%` : `+${abs}%`,
    tone: resolveCompareTone(
      faster,
      faster ? pct <= TTFT_FASTER_THRESHOLD_PCT : pct >= TTFT_SLOWER_THRESHOLD_PCT
    ),
  };
}

function formatDimInsufficient(dimLabel: string, isZh: boolean): string {
  return isZh ? `暂无${dimLabel}历史` : `No ${dimLabel} history`;
}

function formatCompactSubTokens(tokens: number): string {
  const n = Math.max(0, Math.round(Number(tokens) || 0));
  if (n >= 1_000_000_000) {
    const b = n / 1_000_000_000;
    return `${b >= 100 ? b.toFixed(0) : b >= 10 ? b.toFixed(1).replace(/\.0$/, '') : b.toFixed(2).replace(/\.?0+$/, '')}B`;
  }
  if (n >= 100_000_000) {
    return `${Math.round(n / 1_000_000)}M`;
  }
  if (n >= 1_000_000) {
    return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  }
  return formatTelemetryTokens(n);
}

function shortSpeedModelName(name: string): string {
  const s = String(name || '').trim();
  return s.replace(/^Gemini\s+\d+(?:\.\d+)?\s+/i, '').trim() || s;
}

const r10 = (v: number | null | undefined): number => (v != null ? Math.round(v * 10) : -1);

function dimDesc(key: SpeedCompareDim, labels: UiLabels, isZh: boolean): string {
  const lbl = labels.dimLabels[key];
  return isZh
    ? `对比同模型${lbl}历史均值（不含当前会话）与速度走势`
    : `Same-model ${key === 'all' ? 'all-time' : `trailing ${lbl}`} avg (excl. current) & speed trend`;
}

function buildCompareSparklineHtml(
  snap: ConversationTelemetrySnapshot,
  activeModel: ModelSpeedComparison | null,
  resolvedSpeed: ResolvedModelSpeedCompare | null,
  dim: SpeedCompareDim,
  labels: UiLabels,
  isZh: boolean,
  compact: boolean,
  underDimBar: boolean
): string {
  const dimLabel = labels.dimLabels[dim];
  const baseTps = resolvedSpeed?.baseTps ?? null;
  const multiPrefix =
    !compact && snap.modelSpeeds && snap.modelSpeeds.length > 1 && activeModel
      ? `${shortSpeedModelName(activeModel.model)} `
      : '';
  const slowPct = !compact ? resolvedSpeed?.intraSlowPct : null;
  const slowText = slowPct ? (isZh ? `近期变慢 ${slowPct}%` : `Slowing -${slowPct}%`) : '';
  const dimTrend = resolvedSpeed?.trend;
  if (dimTrend && dimTrend.length >= 2) {
    const curTps = resolvedSpeed?.curTps ?? null;
    const valNum = baseTps !== null ? formatTps(baseTps) : dimTrend[dimTrend.length - 1]!.tps.toFixed(1);
    const spanMs = dimTrend[dimTrend.length - 1]!.tsMs - dimTrend[0]!.tsMs;
    const sameDay = spanMs >= 0 && spanMs < 86_400_000;
    return buildSpeedSparklineHtml(
      dimTrend.map((p) => ({ seq: p.n, tps: p.tps, modelId: '', timestampMs: p.tsMs })),
      {
        compact,
        rollKeyPrefix: 'stats:spark',
        className: underDimBar ? 'agt-stats-spark-under-dim' : undefined,
        referenceTps: curTps,
        title: isZh ? `${dimLabel}速度` : dimLabel,
        defaultValText: `${valNum} tok/s`,
        defaultValNum: baseTps,
        summaryMeta:
          slowText ||
          (curTps !== null ? `${multiPrefix}${isZh ? '当前' : 'Curr'} ${formatTps(curTps)}` : undefined),
        summaryMetaTone: slowPct ? 'warn' : '',
        formatPointVal: (s) => `${s.tps.toFixed(1)} tok/s`,
        formatPointMeta: (s) => {
          let t = '';
          if (s.timestampMs) {
            const hm = formatClockHms(s.timestampMs).slice(0, 5);
            if (dim === '24h') t = hm;
            else {
              const d = new Date(s.timestampMs);
              const md = `${d.getMonth() + 1}/${d.getDate()}`;
              t = dim === '7d' || sameDay ? `${md} ${hm}` : md;
            }
          }
          return [t, `${s.seq}${isZh ? '次' : ' reqs'}`].filter(Boolean).join(METRIC_GAP);
        },
      }
    );
  }

  const sessionSamples =
    snap.activeSpeedHistory && snap.activeSpeedHistory.length >= 2
      ? snap.activeSpeedHistory
      : snap.speedHistory;
  const lastPt = sessionSamples?.[sessionSamples.length - 1];
  const baseTpsStr = baseTps !== null ? formatTps(baseTps) : '';
  const summaryMeta = slowText
    ? baseTps !== null
      ? `${dimLabel} ${baseTpsStr}${METRIC_GAP}${slowText}`
      : slowText
    : baseTps !== null
      ? `${multiPrefix}${dimLabel} ${baseTpsStr}`
      : !compact && activeModel
        ? formatDimInsufficient(dimLabel, isZh)
        : undefined;
  return buildSpeedSparklineHtml(sessionSamples, {
    compact,
    rollKeyPrefix: 'stats:spark',
    className: underDimBar ? 'agt-stats-spark-under-dim' : undefined,
    referenceTps: baseTps,
    title: !compact && lastPt ? labels.latestShort : undefined,
    defaultValText: !compact && lastPt ? `${lastPt.tps.toFixed(1)} tok/s` : undefined,
    summaryMeta,
    summaryMetaTone: slowPct ? 'warn' : '',
    formatPointMeta:
      !compact && baseTps !== null
        ? (sample) => {
            const pct = computeSpeedDeltaPct(sample.tps, baseTps);
            const cmp =
              pct === null
                ? ''
                : pct > 0
                  ? isZh
                    ? `比${dimLabel}快 ${pct}%`
                    : `vs ${dimLabel} +${pct}%`
                  : pct < 0
                    ? isZh
                      ? `比${dimLabel}慢 ${Math.abs(pct)}%`
                      : `vs ${dimLabel} -${Math.abs(pct)}%`
                    : isZh
                      ? `与${dimLabel}持平`
                      : `on par with ${dimLabel}`;
            const hm = sample.timestampMs ? formatClockHms(sample.timestampMs).slice(0, 5) : '';
            return [cmp, hm].filter(Boolean).join(METRIC_GAP);
          }
        : undefined,
  });
}

function buildSpeedDimBarHtml(
  activeModel: ModelSpeedComparison | null,
  dim: SpeedCompareDim,
  labels: UiLabels,
  isZh: boolean
): string {
  if (
    !activeModel ||
    (activeModel.rateSamples === 0 &&
      activeModel.ttftSamples === 0 &&
      (activeModel.cacheSamples ?? 0) < MIN_CACHE_COMPARE_SAMPLES)
  ) {
    return '';
  }
  const tabsHtml = SPEED_COMPARE_DIMS.map((key) => {
    const resolved = resolveModelSpeedCompare(activeModel, key);
    const isEmpty =
      resolved.baseTps === null &&
      resolved.baseTtftSec === null &&
      resolved.baseCacheHitRate === null;
    return (
      `<button type="button" class="agt-stats-dim-tab" data-agt-speed-dim="${key}" ` +
      `aria-pressed="${key === dim ? 'true' : 'false'}" ` +
      `data-empty="${isEmpty ? 'true' : 'false'}" ` +
      `title="${escHtml(dimDesc(key, labels, isZh))}">${escHtml(labels.dimLabels[key])}</button>`
    );
  }).join('');
  return (
    `<div class="agt-stats-dim-bar">` +
    `<span class="agt-stats-dim-lbl">${escHtml(labels.speedCompareLabel)}</span>` +
    `<div class="agt-stats-dim-tabs" role="group" aria-label="${escHtml(labels.speedCompareLabel)}">${tabsHtml}</div>` +
    `</div>`
  );
}

function buildGridHtml(
  snap: ConversationTelemetrySnapshot,
  labels: UiLabels,
  compact: boolean,
  isZh: boolean,
  currency: CurrencyDisplayLike = DEFAULT_CURRENCY_CONFIG,
  dim: SpeedCompareDim = '7d',
  activeModel: ModelSpeedComparison | null = getActiveModelSpeed(snap),
  resolvedSpeed: ResolvedModelSpeedCompare | null = activeModel
    ? resolveModelSpeedCompare(activeModel, dim)
    : null
): string {
  const totalTok = formatTelemetryTokens(snap.totalTokens);
  const tokSub = `${labels.inputShort} ${formatCompactSubTokens(snap.inputTokens)}${METRIC_GAP}${labels.outputShort} ${formatCompactSubTokens(snap.outputTokens)}`;
  const tokTipParts: string[] = [];
  if (snap.cacheReadTokens > 0) {
    tokTipParts.push(`${isZh ? '缓存读取' : 'Cache read'} ${formatTelemetryTokens(snap.cacheReadTokens)}`);
  }
  tokTipParts.push(
    `${labels.inputShort} ${formatTelemetryTokens(snap.inputTokens)}`,
    `${labels.outputShort} ${formatTelemetryTokens(snap.outputTokens)}`
  );
  if (snap.cacheWriteTokens > 0) {
    tokTipParts.push(`${isZh ? '缓存写入' : 'Cache write'} ${formatTelemetryTokens(snap.cacheWriteTokens)}`);
  }
  const tokTitleAttr = ` title="${escHtml(
    isZh
      ? `${labels.totalTokens} ${totalTok}：${tokTipParts.join('，')}`
      : `${labels.totalTokens} ${totalTok}: ${tokTipParts.join(', ')}`
  )}"`;

  const dimLabel = labels.dimLabels[dim];
  const cacheBadge = resolvedSpeed
    ? formatCacheCompareBadge(resolvedSpeed.cacheDeltaPp, isZh, labels)
    : null;
  const hasCacheCompare = Boolean(
    activeModel &&
      resolvedSpeed &&
      cacheBadge &&
      resolvedSpeed.curCacheHitRate !== null &&
      resolvedSpeed.baseCacheHitRate !== null
  );
  const primaryCacheRate =
    activeModel && activeModel.cacheHitRate !== undefined && activeModel.cacheHitRate !== null
      ? activeModel.cacheHitRate
      : snap.cacheHitRate;
  const cacheVal = primaryCacheRate !== null ? formatCacheHitPct(primaryCacheRate * 100) : '--';
  const totalPromptTokens = snap.inputTokens + snap.cacheReadTokens + snap.cacheWriteTokens;
  const isCacheLowWarn =
    activeModel && activeModel.cacheHitRate !== undefined && activeModel.cacheHitRate !== null
      ? totalPromptTokens >= 20_000 && primaryCacheRate !== null && primaryCacheRate < 0.5
      : snap.cacheWarn;
  const cacheLevel = isCacheLowWarn ? 'warn' : 'neutral';
  let cacheSub: string;
  const cacheTipParts: string[] = [];
  if (hasCacheCompare) {
    const baseRatePct = resolvedSpeed!.baseCacheHitRate! * 100;
    const roundedBase = Math.round(baseRatePct * 10) / 10;
    const baseSubPct =
      baseRatePct >= 100
        ? '100%'
        : baseRatePct <= 0
          ? '0%'
          : roundedBase >= 100
            ? '99.9%'
            : roundedBase <= 0
              ? '0.1%'
              : `${roundedBase.toFixed(1)}%`;
    const baseTipPct = formatCacheHitPct(baseRatePct);
    const deltaPp = resolvedSpeed!.cacheDeltaPp!;
    cacheSub = `${labels.baseShort} ${baseSubPct}${METRIC_GAP}${labels.cacheReadShort} ${formatCompactSubTokens(snap.cacheReadTokens)}`;
    const dirText =
      Math.abs(deltaPp) < 0.05
        ? isZh
          ? '与历史持平'
          : 'on par with history'
        : deltaPp > 0
          ? isZh
            ? `高 ${deltaPp.toFixed(1)} 个百分点`
            : `+${deltaPp.toFixed(1)} pp`
          : isZh
            ? `低 ${Math.abs(deltaPp).toFixed(1)} 个百分点`
            : `-${Math.abs(deltaPp).toFixed(1)} pp`;
    cacheTipParts.push(
      isZh
        ? `${activeModel!.model} ${labels.cacheHit} ${cacheVal}`
        : `${activeModel!.model}: ${labels.cacheHit} ${cacheVal}`,
      isZh ? `${dimLabel}历史 ${baseTipPct}` : `${dimLabel} ${baseTipPct}`,
      dirText,
      `${isZh ? '缓存读取' : 'Cache read'} ${formatTelemetryTokens(snap.cacheReadTokens)}`
    );
    if (snap.cacheWriteTokens > 0) {
      cacheTipParts.push(`${isZh ? '缓存写入' : 'Cache write'} ${formatTelemetryTokens(snap.cacheWriteTokens)}`);
    }
  } else {
    const cacheSubParts = [`${labels.cacheReadShort} ${formatTelemetryTokens(snap.cacheReadTokens)}`];
    if (snap.cacheWriteTokens > 0) {
      cacheSubParts.push(`${labels.cacheWriteShort} ${formatTelemetryTokens(snap.cacheWriteTokens)}`);
    }
    cacheSub = cacheSubParts.join(METRIC_GAP);
    if (primaryCacheRate !== null) {
      if (activeModel) {
        cacheTipParts.push(
          isZh
            ? `${activeModel.model} ${labels.cacheHit} ${cacheVal}`
            : `${activeModel.model}: ${labels.cacheHit} ${cacheVal}`
        );
      }
      cacheTipParts.push(cacheSub);
      const cacheSamples = activeModel?.cacheSamples ?? activeModel?.calls ?? snap.requestCount;
      if (activeModel && cacheSamples < MIN_CACHE_COMPARE_SAMPLES) {
        cacheTipParts.push(
          isZh
            ? `当前 ${cacheSamples} 次请求，满 ${MIN_CACHE_COMPARE_SAMPLES} 次后参与历史对比`
            : `${cacheSamples} reqs so far; compares at ${MIN_CACHE_COMPARE_SAMPLES}+ reqs`
        );
      } else if (activeModel && resolvedSpeed && resolvedSpeed.baseCacheHitRate === null) {
        cacheTipParts.push(formatDimInsufficient(dimLabel, isZh));
      }
    }
  }
  const cacheTitleAttr =
    cacheTipParts.length > 0 ? ` title="${escHtml(cacheTipParts.join(isZh ? '，' : ', '))}"` : '';
  const cacheBadgeHtml = cacheBadge
    ? `<span class="agt-stats-tile-cmp" data-tone="${cacheBadge.tone}">${escHtml(cacheBadge.text)}</span>`
    : '';

  const rawCost = formatCostUsd(snap.estimatedCostUsd, currency);
  const costVal = rawCost !== '--' && snap.costEstimated ? `≈ ${rawCost}` : rawCost;
  const reqBase = `${snap.requestCount} ${labels.requestsSuffix}`;
  const costSub =
    snap.source === 'memory' ? `${reqBase}${METRIC_GAP}${labels.recentOnlyShort}` : reqBase;

  const speedBadge = formatSpeedCompareBadge(resolveDisplaySpeedDelta(resolvedSpeed), isZh, labels);
  let speedLbl: string;
  let primarySpeed: number | null;
  let speedSub: string;
  const speedTipParts: string[] = [];

  if (activeModel && resolvedSpeed) {
    speedLbl = labels.genSpeed;
    primarySpeed = resolvedSpeed.curTps;
    const peakTps = activeModel.peakTps ?? snap.peakTps ?? null;
    if (resolvedSpeed.baseTps !== null) {
      const basePart = `${labels.baseShort} ${formatTps(resolvedSpeed.baseTps)}`;
      speedSub =
        peakTps !== null
          ? `${basePart}${METRIC_GAP}${labels.peakShort} ${formatTps(peakTps)}`
          : basePart;
    } else {
      const noBasePart = isZh ? '暂无历史' : 'No history';
      speedSub =
        peakTps !== null
          ? `${noBasePart}${METRIC_GAP}${labels.peakShort} ${formatTps(peakTps)}`
          : noBasePart;
    }
    if (primarySpeed !== null) {
      speedTipParts.push(
        isZh
          ? `${activeModel.model} ${speedLbl} ${primarySpeed.toFixed(1)} tok/s`
          : `${activeModel.model}: ${speedLbl} ${primarySpeed.toFixed(1)} tok/s`
      );
    }
    if (resolvedSpeed.baseTps !== null) {
      speedTipParts.push(
        isZh
          ? `${dimLabel}历史 ${resolvedSpeed.baseTps.toFixed(1)} tok/s`
          : `${dimLabel} ${resolvedSpeed.baseTps.toFixed(1)} tok/s`
      );
    } else {
      speedTipParts.push(dimDesc(dim, labels, isZh));
    }
    if (activeModel.latestTps !== null) {
      speedTipParts.push(`${labels.latestSpeed} ${activeModel.latestTps.toFixed(1)} tok/s`);
    }
    if (peakTps !== null) {
      speedTipParts.push(`${labels.peakShort} ${peakTps.toFixed(1)} tok/s`);
    }
    if (resolvedSpeed.curTtftSec !== null) {
      speedTipParts.push(`${labels.ttftLabel} ${formatCompactDurationSec(resolvedSpeed.curTtftSec, isZh)}`);
    }
  } else {
    const hasLatestPeak =
      snap.latestTps !== null &&
      snap.latestTps !== undefined &&
      snap.peakTps !== null &&
      snap.peakTps !== undefined;
    primarySpeed = hasLatestPeak ? snap.latestTps! : snap.avgTps;
    speedLbl = hasLatestPeak ? labels.latestSpeed : labels.avgSpeed;
    if (hasLatestPeak && snap.avgTps !== null) {
      speedSub = `${labels.avgShort} ${formatTps(snap.avgTps)}${METRIC_GAP}${labels.peakShort} ${formatTps(snap.peakTps!)}`;
    } else if (snap.peakTps !== null && snap.peakTps !== undefined) {
      speedSub = `${labels.peakShort} ${formatTps(snap.peakTps)} tok/s`;
    } else {
      speedSub =
        snap.avgTtftSec !== null
          ? `${labels.ttftLabel} ${formatCompactDurationSec(snap.avgTtftSec, isZh)}`
          : `${labels.ttftLabel} --`;
    }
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
      speedTipParts.push(`${labels.ttftLabel} ${formatCompactDurationSec(snap.avgTtftSec, isZh)}`);
    }
  }

  const speedVal = primarySpeed !== null ? `${formatTps(primarySpeed)} tok/s` : '--';
  const speedTitleAttr =
    speedTipParts.length > 0 ? ` title="${escHtml(speedTipParts.join(isZh ? '，' : ', '))}"` : '';
  const speedBadgeHtml = speedBadge
    ? `<span class="agt-stats-tile-cmp" data-tone="${speedBadge.tone}">${escHtml(speedBadge.text)}</span>`
    : '';

  const gridClass = compact ? 'agt-stats-grid agt-stats-grid-compact' : 'agt-stats-grid';
  const costTitleAttr =
    rawCost !== '--' ? ` title="${escHtml(buildCostTileTooltip(snap, isZh, currency))}"` : '';

  const renderTile = (
    titleAttr: string,
    lbl: string,
    val: string,
    sub: string,
    rollKey: string,
    rollVal: string | number,
    opts?: { badgeHtml?: string; level?: string; subRollVal?: number }
  ): string => {
    const lvl = opts?.level ? ` data-level="${opts.level}"` : '';
    const subRoll = opts?.subRollVal !== undefined ? ` data-agt-roll-val="${opts.subRollVal}"` : '';
    return (
      `<div class="agt-stats-tile"${titleAttr}>` +
      `<div class="agt-stats-tile-top"><span class="agt-stats-tile-lbl">${escHtml(lbl)}</span>${opts?.badgeHtml ?? ''}</div>` +
      `<div class="agt-stats-tile-val"${lvl} data-agt-roll-key="stats:${rollKey}" data-agt-roll-val="${rollVal}">${escHtml(val)}</div>` +
      `<div class="agt-stats-tile-sub" data-agt-roll-key="stats:sub-${rollKey}"${subRoll} title="${escHtml(sub)}">${escHtml(sub)}</div>` +
      `</div>`
    );
  };

  return (
    `<div class="${gridClass}">` +
    renderTile(tokTitleAttr, labels.totalTokens, totalTok, tokSub, 'tokens', snap.totalTokens) +
    renderTile(
      cacheTitleAttr,
      labels.cacheHit,
      cacheVal,
      cacheSub,
      'cache',
      primaryCacheRate !== null ? primaryCacheRate : '',
      { badgeHtml: cacheBadgeHtml, level: cacheLevel }
    ) +
    renderTile(
      costTitleAttr,
      labels.estCost,
      costVal,
      costSub,
      'cost',
      snap.estimatedCostUsd !== null ? snap.estimatedCostUsd : '',
      { subRollVal: snap.requestCount }
    ) +
    renderTile(
      speedTitleAttr,
      speedLbl,
      speedVal,
      speedSub,
      'speed',
      primarySpeed !== null ? primarySpeed : '',
      { badgeHtml: speedBadgeHtml }
    ) +
    `</div>`
  );
}

/**
 * Renders the 3-column model time / tool time / TTFT breakdown strip for Overview.
 */
export function buildDurationStripHtml(
  snap: ConversationTelemetrySnapshot,
  isZh: boolean,
  dim: SpeedCompareDim = '7d'
): string {
  const activeModel = getActiveModelSpeed(snap);
  const resolved = activeModel ? resolveModelSpeedCompare(activeModel, dim) : null;
  const modelSec = snap.modelTimeSec ?? 0;
  const toolSec = snap.toolTimeSec ?? 0;
  const ttftSec = resolved ? resolved.curTtftSec : snap.avgTtftSec;
  if (modelSec <= 0 && toolSec <= 0 && ttftSec === null) return '';

  const labels = isZh ? ZH_LABELS : EN_LABELS;
  const modelText = formatCompactDurationSec(modelSec, isZh);
  const toolText = formatCompactDurationSec(toolSec, isZh);
  const ttftText = formatCompactDurationSec(ttftSec, isZh);
  const baseTtftText =
    resolved && resolved.baseTtftSec !== null
      ? formatCompactDurationSec(resolved.baseTtftSec, isZh)
      : null;
  const ttftBadge = formatTtftCompareBadge(resolveDisplayTtftDelta(resolved, isZh), isZh);
  const ttftCmpHtml = ttftBadge
    ? `<span class="agt-stats-dur-cmp" data-tone="${ttftBadge.tone}">${escHtml(ttftBadge.text)}</span>`
    : '';
  const ttftTitleAttr =
    resolved && ttftSec !== null
      ? baseTtftText !== null
        ? ` title="${escHtml(
            isZh
              ? `${labels.ttftLabel} ${ttftText}，${labels.dimLabels[dim]}历史 ${baseTtftText}`
              : `${labels.ttftLabel} ${ttftText}, vs ${labels.dimLabels[dim]} ${baseTtftText}`
          )}"`
        : ` title="${escHtml(formatDimInsufficient(labels.dimLabels[dim], isZh))}"`
      : '';

  return (
    `<div class="agt-stats-durations">` +
    `<div class="agt-stats-dur-col">` +
    `<div class="agt-stats-dur-lbl">${escHtml(labels.modelTime)}</div>` +
    `<div class="agt-stats-dur-val" data-agt-roll-key="stats:dur-model" data-agt-roll-val="${modelSec}">${escHtml(modelText)}</div>` +
    `</div>` +
    `<div class="agt-stats-dur-col">` +
    `<div class="agt-stats-dur-lbl">${escHtml(labels.toolTime)}</div>` +
    `<div class="agt-stats-dur-val" data-agt-roll-key="stats:dur-tool" data-agt-roll-val="${toolSec}">${escHtml(toolText)}</div>` +
    `</div>` +
    `<div class="agt-stats-dur-col"${ttftTitleAttr}>` +
    `<div class="agt-stats-dur-lbl">${escHtml(labels.ttftLabel)}</div>` +
    `<div class="agt-stats-dur-val agt-stats-dur-val-inline"><span data-agt-roll-key="stats:dur-ttft" data-agt-roll-val="${ttftSec !== null ? ttftSec : ''}">${escHtml(ttftText)}</span>${ttftCmpHtml}</div>` +
    `</div>` +
    `</div>`
  );
}

function buildOutputBreakdownText(snap: ConversationTelemetrySnapshot, labels: UiLabels): string {
  if (snap.thinkingOutputTokens > 0) {
    return `${labels.thinkShort} ${formatTelemetryTokens(snap.thinkingOutputTokens)}${METRIC_GAP}${labels.replyShort} ${formatTelemetryTokens(snap.responseOutputTokens)}`;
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
  dim?: SpeedCompareDim;
  splitOpen?: boolean;
}): string {
  const { snap, live, nowMs, isZh, mode } = input;
  const dim = input.dim ?? '7d';
  const splitOpen = Boolean(input.splitOpen);
  const labels = isZh ? ZH_LABELS : EN_LABELS;
  const lastPromptMs = snap.lastUserInputMs ?? live.lastUserInputMs;
  const startPrefix =
    live.isRunning && live.runningStartMs !== null
      ? labels.turnStartedPrefix
      : lastPromptMs !== null
        ? labels.lastPromptPrefix
        : labels.startedAtPrefix;
  const startMs =
    (live.isRunning ? live.runningStartMs : null) ??
    lastPromptMs ??
    snap.startedAtMs ??
    live.createdAtMs;
  const startClock = startMs ? `${startPrefix}${formatClockHms(startMs)}` : '';
  const outputSplit = buildOutputBreakdownText(snap, labels);
  const modelDisplay = snap.activeModel || snap.modelLabel || snap.modelId || '';
  const extraModelCount =
    mode === 'overview' && snap.modelSpeeds && snap.modelSpeeds.length > 1
      ? snap.modelSpeeds.length - 1
      : 0;
  const outputSplitSpan = outputSplit
    ? `<span class="agt-stats-meta-muted" data-agt-roll-key="stats:meta-output" title="${escHtml(outputSplit)}">${escHtml(outputSplit)}</span>`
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
    ? `<span class="agt-stats-meta-muted" data-agt-roll-key="stats:meta-steps" data-agt-roll-val="${totalSteps}">${escHtml(stepsLabelText)}</span>`
    : '';

  let row1RightHtml = '';
  let row2RightHtml = '';

  if (live.isRunning && live.runningStartMs !== null) {
    const elapsedStr = formatLiveText('verbose', nowMs - live.runningStartMs, isZh);
    row1RightHtml =
      `<span class="agt-stats-meta-accent" data-agt-live-elapsed="verbose" data-agt-live-prefix="${escHtml(labels.elapsedPrefix)}">` +
      `${escHtml(`${labels.elapsedPrefix}${elapsedStr}`)}</span>`;
    row2RightHtml = outputSplitSpan || stepsSpan;
  } else if (mode === 'overview' && live.completedDurationMs !== null) {
    row1RightHtml = `<span class="agt-stats-meta-strong">${escHtml(`${labels.completedDurationPrefix}${formatLiveText('verbose', live.completedDurationMs, isZh)}`)}</span>`;
    row2RightHtml = outputSplitSpan || stepsSpan;
  } else {
    row1RightHtml = outputSplitSpan || stepsSpan;
    row2RightHtml = outputSplit ? stepsSpan : '';
  }

  const row1Html =
    startClock || row1RightHtml
      ? `<div class="agt-stats-meta-row">` +
        `<div class="agt-stats-meta-left">${escHtml(startClock)}</div>` +
        `<div class="agt-stats-meta-right">${row1RightHtml}</div>` +
        `</div>`
      : '';
  const modelTitleAttr = modelDisplay ? ` title="${escHtml(modelDisplay)}"` : '';
  const modelLeftHtml =
    extraModelCount > 0
      ? `<div class="agt-stats-meta-left">` +
        `<span class="agt-stats-model"${modelTitleAttr}>${escHtml(modelDisplay)}</span>` +
        `${METRIC_GAP}` +
        `<button type="button" class="agt-stats-inline-link" data-agt-model-split-toggle="true" aria-expanded="${splitOpen ? 'true' : 'false'}">` +
        `${escHtml(
          splitOpen
            ? labels.hideModelSplit
            : isZh
              ? `+${extraModelCount} 模型`
              : `+${extraModelCount} model${extraModelCount > 1 ? 's' : ''}`
        )}` +
        `</button></div>`
      : `<div class="agt-stats-meta-left agt-stats-model"${modelTitleAttr}>${escHtml(modelDisplay)}</div>`;
  const row2Html =
    modelDisplay || row2RightHtml
      ? `<div class="agt-stats-meta-row">` +
        modelLeftHtml +
        `<div class="agt-stats-meta-right">${row2RightHtml}</div>` +
        `</div>`
      : '';

  const splitRowsHtml =
    extraModelCount > 0 && splitOpen && snap.modelSpeeds
      ? `<div class="agt-stats-model-split">` +
        snap.modelSpeeds
          .map((m) => {
            const resolved = resolveModelSpeedCompare(m, dim);
            const sb = formatSpeedCompareBadge(resolveDisplaySpeedDelta(resolved), isZh, labels);
            const tb = formatTtftCompareBadge(resolveDisplayTtftDelta(resolved, isZh), isZh);
            const curTtftText =
              resolved.curTtftSec !== null
                ? formatCompactDurationSec(resolved.curTtftSec, isZh)
                : null;
            const tpsStr = resolved.curTps !== null ? formatTps(resolved.curTps) : '--';
            const sbHtml = sb
              ? ` <span class="agt-stats-split-cmp" data-tone="${sb.tone}">${escHtml(sb.text)}</span>`
              : '';
            const ttftStr =
              curTtftText !== null
                ? `${METRIC_GAP}${labels.ttftLabel} ${curTtftText}` +
                  (tb
                    ? ` <span class="agt-stats-split-cmp" data-tone="${tb.tone}">${escHtml(tb.text)}</span>`
                    : '')
                : '';
            const fullName = `${m.model} (${m.calls})`;
            return (
              `<div class="agt-stats-model-split-row">` +
              `<span class="agt-stats-model-split-name" title="${escHtml(fullName)}">${escHtml(fullName)}</span>` +
              `<span class="agt-stats-model-split-stat">${escHtml(tpsStr)}${sbHtml}${ttftStr}</span>` +
              `</div>`
            );
          })
          .join('') +
        `</div>`
      : '';

  return row1Html || row2Html ? `<div class="agt-stats-meta">${row1Html}${row2Html}${splitRowsHtml}</div>` : '';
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

  const isZh = resolveUiLocale(config) === 'zh';
  const labels = isZh ? ZH_LABELS : EN_LABELS;

  let disposed = false;
  let visibilityBound = false;
  let store: HostReduxStore | null = null;
  let unsubscribeStore: (() => void) | null = null;
  let discoverTimer: number | null = null;
  let tickTimer: number | null = null;
  let syncRafId: number | null = null;
  let unsubBodyDom: (() => void) | null = null;
  let unsubTelemetry: (() => void) | null = null;
  let lastHoveredSidebarCid: string | null = null;

  let lastTrajectoryRef: unknown = undefined;
  let lastSidePanelRef: unknown = undefined;
  let lastConversationRef: unknown = undefined;
  let lastLayoutRef: unknown = undefined;

  const overviewPanels = new Map<HTMLElement, OverviewPanelBinding>();
  const hoverPopups = new Map<HTMLElement, HoverPopupBinding>();
  let selectedSpeedDim: SpeedCompareDim = loadStoredSpeedDim();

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

  const requestTelemetry = (cascadeId: string, live: LiveConversationStatus): void => {
    if (isStale() || !cascadeId || document.hidden) return;
    sharedTelemetryStore.request(cascadeId, live);
  };

  const needsTelemetryRetry = (cascadeId: string): boolean => {
    if (!cascadeId) return false;
    return sharedTelemetryStore.needsRetry(cascadeId, getLiveStatus(cascadeId));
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
        const tickItems = (items: LiveElapsedBinding[], cid: string | null) => {
          for (const item of items) {
            const nextText = `${item.prefix}${formatLiveText(item.mode, nowMs - item.startMs, isZh)}`;
            if (item.textNode.nodeValue !== nextText) item.textNode.nodeValue = nextText;
          }
          if (cid && needsTelemetryRetry(cid)) requestTelemetry(cid, getLiveStatus(cid));
        };
        for (const binding of overviewPanels.values()) {
          if (binding.sectionEl.isConnected) tickItems(binding.liveElapsed, binding.cascadeId);
        }
        for (const binding of hoverPopups.values()) {
          if (!binding.popupEl.isConnected) {
            teardownHoverPopupBinding(binding, false);
            hoverPopups.delete(binding.popupEl);
            continue;
          }
          tickItems(binding.liveElapsed, binding.cascadeId);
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

    const entry = sharedTelemetryStore.getEntry(cid);
    const snap = entry?.snapshot ?? null;
    const loading = !snap && Boolean(entry?.inFlight);
    const nowMs = Date.now();

    const badge = buildStatusBadge(live, labels, nowMs);
    const badgeKey = [
      badge.kind,
      badge.pulse ? 1 : 0,
      badge.hasLiveClock ? 1 : 0,
      badge.hasLiveClock ? labels.statusRunning : badge.text,
      live.runningStartMs ?? 0,
    ].join('|');

    const activeModel = snap ? getActiveModelSpeed(snap) : null;
    const resolvedSpeed = activeModel
      ? resolveModelSpeedCompare(activeModel, selectedSpeedDim)
      : null;
    const sparkSamples =
      snap?.activeSpeedHistory && snap.activeSpeedHistory.length >= 2
        ? snap.activeSpeedHistory
        : snap?.speedHistory;
    const lastSpeedPoint =
      sparkSamples && sparkSamples.length > 0 ? sparkSamples[sparkSamples.length - 1] : null;
    const modelSpeedKey = snap?.modelSpeeds
      ? snap.modelSpeeds
          .map((m) => {
            const c = resolveModelSpeedCompare(m, selectedSpeedDim);
            const t = c.trend;
            const ts = t && t.length > 1 ? `${t.length}:${t[0]!.tsMs}:${t[t.length - 1]!.tps}` : '';
            const b = m.baselines;
            const dm = (b?.h24 ? 1 : 0) | (b?.d7 ? 2 : 0) | (b?.d30 ? 4 : 0) | (b?.all ? 8 : 0);
            return `${m.model}:${m.calls}:${dm}:${r10(c.curTps)}:${r10(c.baseTps)}:${r10(c.curTtftSec)}:${r10(c.baseTtftSec)}:${c.curCacheHitRate != null ? Math.round(c.curCacheHitRate * 1000) : -1}:${c.baseCacheHitRate != null ? Math.round(c.baseCacheHitRate * 1000) : -1}:${c.cacheDeltaPp ?? 'n'}:${c.intraSlowPct ?? 0}:${ts}`;
          })
          .join(',')
      : '';
    const bodyKey = binding.collapsed
      ? 'collapsed'
      : [
          cid,
          selectedSpeedDim,
          binding.splitOpen ? 1 : 0,
          snap?.source ?? '',
          snap?.totalTokens ?? 0,
          snap?.inputTokens ?? 0,
          snap?.outputTokens ?? 0,
          snap?.thinkingOutputTokens ?? 0,
          snap?.responseOutputTokens ?? 0,
          snap?.cacheReadTokens ?? 0,
          snap?.cacheWriteTokens ?? 0,
          snap?.requestCount ?? -1,
          snap?.turnCount ?? 0,
          snap?.stepCount ?? 0,
          snap?.longContextRequests ?? 0,
          r10(snap?.latestTps),
          r10(snap?.avgTps),
          r10(snap?.peakTps),
          r10(snap?.avgTtftSec),
          snap?.modelTimeSec ?? 0,
          snap?.toolTimeSec ?? 0,
          snap?.estimatedCostUsd != null ? Math.round(snap.estimatedCostUsd * 10000) : -1,
          snap?.activeModel ?? snap?.modelLabel ?? snap?.modelId ?? '',
          modelSpeedKey,
          sparkSamples?.length ?? 0,
          lastSpeedPoint?.seq ?? 0,
          snap?.lastUserInputMs ?? 0,
          snap?.startedAtMs ?? 0,
          loading ? 1 : 0,
          live.kind,
          live.isRunning ? 1 : 0,
          live.waitingCount,
          live.backgroundTaskCount,
          live.runningStartMs ?? 0,
          live.completedDurationMs ?? 0,
          live.lastUserInputMs ?? 0,
        ].join('|');

    const totalStepsNow = Math.max(live.stepCount || 0, snap?.stepCount || 0);
    const renderKey = `${binding.collapsed ? 1 : 0}|${badgeKey}|${bodyKey}|${totalStepsNow}`;

    if (renderKey === binding.lastRenderKey) {
      syncTickLifecycle();
      return;
    }
    const onlyStepsChanged =
      !binding.collapsed &&
      badgeKey === binding.lastBadgeKey &&
      bodyKey === binding.lastBodyKey &&
      Boolean(snap && snap.requestCount > 0);
    binding.lastRenderKey = renderKey;

    if (onlyStepsChanged && snap) {
      const stepsEl = bodyEl.querySelector<HTMLElement>('[data-agt-roll-key="stats:meta-steps"]');
      if (stepsEl && totalStepsNow > 0) {
        const t = snap.turnCount ?? 0;
        stepsEl.setAttribute('data-agt-roll-val', String(totalStepsNow));
        stepsEl.textContent = t > 0 ? labels.turnsStepsCount(t, totalStepsNow) : labels.stepsCount(totalStepsNow);
        applyDigitRoll(stepsEl, { scopeKey: cid });
        syncTickLifecycle();
        return;
      }
      if (!stepsEl && buildOutputBreakdownText(snap, labels) && live.isRunning) {
        syncTickLifecycle();
        return;
      }
      binding.lastBodyKey = '';
    }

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

    let domRebuilt = false;
    if (badgeKey !== binding.lastBadgeKey) {
      binding.lastBadgeKey = badgeKey;
      const badgeTextHtml = badge.hasLiveClock
        ? `<span data-agt-live-elapsed="clock" data-agt-live-prefix="${escHtml(`${labels.statusRunning} `)}">${escHtml(badge.text)}</span>`
        : escHtml(badge.text);

      badgeSlotEl.innerHTML =
        `<span class="agt-stats-badge" data-kind="${badge.kind}">` +
        (badge.pulse ? `<span class="agt-stats-badge-dot" aria-hidden="true"></span>` : '') +
        badgeTextHtml +
        `</span>`;
      domRebuilt = true;
    }

    if (!binding.collapsed && bodyKey !== binding.lastBodyKey) {
      binding.lastBodyKey = bodyKey;
      if (snap && snap.requestCount > 0) {
        const nextTitle = snap.source === 'memory' ? labels.memorySliceHint : '';
        if (bodyEl.title !== nextTitle) {
          bodyEl.title = nextTitle;
        }
        const dimBarHtml = buildSpeedDimBarHtml(activeModel, selectedSpeedDim, labels, isZh);
        const sparkHtml = buildCompareSparklineHtml(
          snap,
          activeModel,
          resolvedSpeed,
          selectedSpeedDim,
          labels,
          isZh,
          false,
          Boolean(dimBarHtml)
        );
        const durationHtml = buildDurationStripHtml(snap, isZh, selectedSpeedDim);
        const metaHtml = buildStatsMetaHtml({
          snap,
          live,
          nowMs,
          isZh,
          mode: 'overview',
          dim: selectedSpeedDim,
          splitOpen: binding.splitOpen,
        });
        bodyEl.innerHTML =
          buildGridHtml(
            snap,
            labels,
            false,
            isZh,
            config.currency,
            selectedSpeedDim,
            activeModel,
            resolvedSpeed
          ) +
          dimBarHtml +
          sparkHtml +
          durationHtml +
          metaHtml;
        applyDigitRoll(bodyEl, { scopeKey: cid });
      } else {
        if (bodyEl.title !== '') {
          bodyEl.title = '';
        }
        bodyEl.innerHTML =
          `<div class="agt-ov-stats-empty">` +
          escHtml(loading ? labels.loadingHint : labels.emptyHint) +
          `</div>`;
      }
      domRebuilt = true;
    } else if (binding.collapsed) {
      binding.lastBodyKey = bodyKey;
    }

    if (domRebuilt || binding.liveElapsed.length === 0) {
      binding.liveElapsed = bindLiveElapsedNodes(
        sectionEl,
        live.isRunning ? live.runningStartMs : null,
        isZh
      );
    }
    syncTickLifecycle();
  };

  const renderHoverSection = (binding: HoverPopupBinding) => {
    const { popupEl, sectionEl, cascadeId } = binding;
    if (!popupEl.isConnected || !sectionEl.isConnected) return;

    const live = getLiveStatus(cascadeId);
    requestTelemetry(cascadeId, live);

    const entry = sharedTelemetryStore.getEntry(cascadeId);
    const snap = entry?.snapshot ?? null;
    const loading = !snap && Boolean(entry?.inFlight);
    const nowMs = Date.now();

    const hoverActiveModel = snap ? getActiveModelSpeed(snap) : null;
    const hoverResolved = hoverActiveModel
      ? resolveModelSpeedCompare(hoverActiveModel, selectedSpeedDim)
      : null;
    const hoverSamples =
      snap?.activeSpeedHistory && snap.activeSpeedHistory.length >= 2
        ? snap.activeSpeedHistory
        : snap?.speedHistory;

    const hTrend = hoverResolved?.trend;
    const renderKey = [
      cascadeId,
      selectedSpeedDim,
      snap?.source ?? '',
      snap?.updatedAtMs ?? 0,
      snap?.requestCount ?? -1,
      snap?.turnCount ?? 0,
      snap?.stepCount ?? 0,
      r10(snap?.latestTps),
      r10(snap?.peakTps),
      r10(hoverResolved?.curTps),
      r10(hoverResolved?.baseTps),
      hoverResolved?.baseCacheHitRate != null ? Math.round(hoverResolved.baseCacheHitRate * 1000) : -1,
      hoverResolved?.cacheDeltaPp ?? 'n',
      hTrend && hTrend.length > 1 ? `${hTrend.length}:${hTrend[0]!.tsMs}:${hTrend[hTrend.length - 1]!.tps}` : '',
      snap?.longContextRequests ?? 0,
      hoverSamples?.length ?? 0,
      hoverSamples?.[hoverSamples.length - 1]?.seq ?? 0,
      loading ? 1 : 0,
      live.kind,
      live.isRunning ? 1 : 0,
      live.waitingCount,
      live.backgroundTaskCount,
      live.runningStartMs ?? 0,
      live.completedDurationMs ?? 0,
      live.lastUserInputMs ?? 0,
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
          : live.kind === 'completed'
            ? labels.statusCompleted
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
      parts.push(
        buildGridHtml(
          snap,
          labels,
          true,
          isZh,
          config.currency,
          selectedSpeedDim,
          hoverActiveModel,
          hoverResolved
        )
      );

      const sparkHtml = buildCompareSparklineHtml(
        snap,
        hoverActiveModel,
        hoverResolved,
        selectedSpeedDim,
        labels,
        isZh,
        true,
        false
      );
      if (sparkHtml) {
        parts.push(sparkHtml);
      }

      const metaHtml = buildStatsMetaHtml({
        snap,
        live,
        nowMs,
        isZh,
        mode: 'hover',
        dim: selectedSpeedDim,
      });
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
    applyDigitRoll(sectionEl, { scopeKey: cascadeId });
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
    const targetCid = cascadeId.trim().toLowerCase();
    for (const binding of overviewPanels.values()) {
      if (
        binding.cascadeId &&
        binding.cascadeId.trim().toLowerCase() === targetCid &&
        binding.sectionEl.isConnected
      ) {
        renderOverviewSection(binding);
      }
    }
    for (const binding of hoverPopups.values()) {
      if (binding.cascadeId.trim().toLowerCase() === targetCid && binding.popupEl.isConnected) {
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
    binding.bodyEl.removeEventListener('click', binding.onBodyClick);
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
      binding.lastBadgeKey = '';
      binding.lastBodyKey = '';
      binding.liveElapsed = [];
      detachOverviewSectionDom(binding);
      syncTickLifecycle();
      return;
    }

    if (binding.cascadeId !== cid) {
      binding.splitOpen = false;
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
        const onBodyPointerMove = (e: MouseEvent) => handleSparklinePointer(e);
        const onBodyMouseLeave = () => resetSparklinePointer(dom.bodyEl);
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
          onBodyClick: (e: MouseEvent) => {
            const target = e.target as Element | null;
            const dimBtn = target?.closest?.('[data-agt-speed-dim]') as HTMLElement | null;
            if (dimBtn) {
              const nextDim = normalizeSpeedCompareDim(dimBtn.getAttribute('data-agt-speed-dim'));
              if (nextDim !== selectedSpeedDim) {
                selectedSpeedDim = nextDim;
                saveStoredSpeedDim(nextDim);
                for (const b of overviewPanels.values()) {
                  if (b.sectionEl.isConnected) renderOverviewSection(b);
                }
                for (const h of hoverPopups.values()) {
                  if (h.popupEl.isConnected) renderHoverSection(h);
                }
              }
              return;
            }
            const splitBtn = target?.closest?.('[data-agt-model-split-toggle]') as HTMLElement | null;
            if (splitBtn) {
              nextBinding.splitOpen = !nextBinding.splitOpen;
              renderOverviewSection(nextBinding);
              return;
            }
            handleSparklinePointer(e);
          },
          onBodyMouseLeave,
          cascadeId: null,
          collapsed: false,
          splitOpen: false,
          lastRenderKey: '',
          lastBadgeKey: '',
          lastBodyKey: '',
          liveElapsed: [],
          isSyncingDom: false,
        };
        dom.headerBtn.addEventListener('click', nextBinding.onHeaderClick);
        dom.bodyEl.addEventListener('mousemove', nextBinding.onBodyPointerMove);
        dom.bodyEl.addEventListener('click', nextBinding.onBodyClick);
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

  const cancelScheduledHoverFit = (binding: HoverPopupBinding) => {
    if (binding.fitRafId !== null) {
      window.cancelAnimationFrame(binding.fitRafId);
      binding.fitRafId = null;
    }
    if (binding.fitTimerId !== null) {
      window.clearTimeout(binding.fitTimerId);
      binding.fitTimerId = null;
    }
  };

  const resetHoverPopupViewportFit = (binding: HoverPopupBinding) => {
    const { popupEl } = binding;
    cancelScheduledHoverFit(binding);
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
    if (binding.fitRafId !== null || binding.fitTimerId !== null) return;
    // Defer measurement until right after the current frame finishes layout/paint so we never force
    // synchronous style+layout on a dirty frame (ResizeObserver already handles size changes pre-paint).
    binding.fitRafId = window.requestAnimationFrame(() => {
      binding.fitRafId = null;
      if (isStale() || !binding.popupEl.isConnected) return;
      binding.fitTimerId = window.setTimeout(() => {
        binding.fitTimerId = null;
        if (isStale()) return;
        syncHoverPopupViewportFit(binding);
      }, 0);
    });
  };

  const teardownHoverPopupBinding = (binding: HoverPopupBinding, removeSection: boolean) => {
    resetHoverPopupViewportFit(binding);
    binding.popupEl.removeAttribute(HOVER_SUPPRESSED_ATTR);
    binding.resizeObserver?.disconnect();
    binding.resizeObserver = null;
    binding.positionerObserver?.disconnect();
    binding.positionerObserver = null;
    binding.popupEl.removeEventListener('animationend', binding.onAnimationEnd);
    binding.sectionEl.removeEventListener('mousemove', binding.onPointerMove);
    binding.sectionEl.removeEventListener('click', binding.onPointerMove);
    binding.sectionEl.removeEventListener('mouseleave', binding.onMouseLeave);
    if (removeSection) {
      binding.sectionEl.remove();
    }
  };

  const isHoverPopupVisible = (popupEl: HTMLElement): boolean => {
    if (!popupEl.isConnected || popupEl.hidden) return false;
    if (
      popupEl.hasAttribute('data-closed') ||
      popupEl.getAttribute('data-state') === 'closed' ||
      popupEl.getAttribute('aria-hidden') === 'true'
    ) {
      return false;
    }
    return true;
  };

  const attachHoverPopup = (popupEl: HTMLElement, fromMutation = false) => {
    if (!enableHover || isStale() || !popupEl.isConnected) return;
    const cid = findSidebarHoverCardCascadeId(popupEl);
    if (!cid) {
      const existing = hoverPopups.get(popupEl);
      if (existing) {
        teardownHoverPopupBinding(existing, true);
        hoverPopups.delete(popupEl);
        syncTickLifecycle();
      } else {
        popupEl.querySelector<HTMLDivElement>(HOVER_STATS_SELECTOR)?.remove();
        popupEl.removeAttribute(HOVER_SCROLL_ATTR);
        popupEl.removeAttribute(HOVER_SUPPRESSED_ATTR);
      }
      return;
    }

    const visible = isHoverPopupVisible(popupEl);
    const existing = hoverPopups.get(popupEl);
    if (existing && existing.sectionEl.isConnected) {
      const switchedRow = existing.cascadeId !== cid;
      if (!fromMutation && !switchedRow && popupEl.hasAttribute(HOVER_SUPPRESSED_ATTR)) {
        return;
      }
      if (visible && (fromMutation || switchedRow)) {
        popupEl.removeAttribute(HOVER_SUPPRESSED_ATTR);
        notifyOverlayOpen('hover-card');
      }
      if (switchedRow) {
        existing.cascadeId = cid;
        existing.lastRenderKey = '';
      }
      renderHoverSection(existing);
      scheduleHoverPopupViewportFit(existing);
      return;
    }

    if (!visible) return;
    popupEl.removeAttribute(HOVER_SUPPRESSED_ATTR);
    notifyOverlayOpen('hover-card');

    if (existing) {
      teardownHoverPopupBinding(existing, false);
      hoverPopups.delete(popupEl);
    }

    // Probe positioner ancestor before mutating popupEl so any fallback getComputedStyle avoids self-inflicted style invalidation.
    const positioner = findNearestPositionedAncestor(popupEl);

    const staleSection = popupEl.querySelector<HTMLDivElement>(HOVER_STATS_SELECTOR);
    const sectionEl = staleSection ?? document.createElement('div');
    sectionEl.className = 'agt-hc-stats';
    sectionEl.setAttribute(HOVER_STATS_ATTR, 'true');
    sectionEl.setAttribute('data-agt-i18n-ignore', 'true');
    if (sectionEl.parentElement !== popupEl) {
      popupEl.appendChild(sectionEl);
    }

    const onPointerMove = (e: MouseEvent) => handleSparklinePointer(e);
    const onMouseLeave = () => resetSparklinePointer(sectionEl);

    const binding: HoverPopupBinding = {
      popupEl,
      sectionEl,
      cascadeId: cid,
      lastRenderKey: '',
      liveElapsed: [],
      appliedShiftY: 0,
      appliedTranslate: '',
      fitRafId: null,
      fitTimerId: null,
      resizeObserver: null,
      positionerObserver: null,
      onAnimationEnd: () => scheduleHoverPopupViewportFit(binding),
      onPointerMove,
      onMouseLeave,
    };

    // Re-measure cleanly after entrance animations (e.g. animate-slideIn) settle.
    popupEl.addEventListener('animationend', binding.onAnimationEnd);
    sectionEl.addEventListener('mousemove', onPointerMove);
    sectionEl.addEventListener('click', onPointerMove);
    sectionEl.addEventListener('mouseleave', onMouseLeave);

    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => {
        if (isStale()) return;
        // ResizeObserver runs right after natural layout and before paint (zero forced reflow).
        cancelScheduledHoverFit(binding);
        syncHoverPopupViewportFit(binding);
      });
      ro.observe(popupEl);
      binding.resizeObserver = ro;
    }

    // Track host repositioning when the same popup node is reused across sidebar rows.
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
    if (!binding.resizeObserver) {
      scheduleHoverPopupViewportFit(binding);
    }
  };

  const scanHoverPopupsInNode = (node: Node, seenPopups?: Set<HTMLElement>) => {
    if (!(node instanceof HTMLElement)) return;
    if (node.hasAttribute(HOVER_STATS_ATTR) || node.hasAttribute(OVERVIEW_STATS_ATTR)) return;
    if (node.matches(SELECTORS.hoverCardPopup)) {
      if (seenPopups) {
        if (seenPopups.has(node)) return;
        seenPopups.add(node);
      }
      attachHoverPopup(node, true);
      return;
    }
    const nested = node.querySelectorAll<HTMLElement>(SELECTORS.hoverCardPopup);
    for (let i = 0; i < nested.length; i += 1) {
      const popup = nested[i];
      if (!popup) continue;
      if (seenPopups) {
        if (seenPopups.has(popup)) continue;
        seenPopups.add(popup);
      }
      attachHoverPopup(popup, true);
    }
  };

  const pendingHoverScanNodes = new Set<HTMLElement>();
  let hoverScanRafId: number | null = null;

  const cancelHoverScanRaf = () => {
    if (hoverScanRafId !== null) {
      window.cancelAnimationFrame(hoverScanRafId);
      hoverScanRafId = null;
    }
    pendingHoverScanNodes.clear();
  };

  const flushPendingHoverScans = () => {
    hoverScanRafId = null;
    if (isStale() || !enableHover) {
      pendingHoverScanNodes.clear();
      return;
    }
    if (hoverPopups.size > 0) {
      pruneDisconnectedHoverPopups();
    }
    if (pendingHoverScanNodes.size === 0) return;
    const nodes = Array.from(pendingHoverScanNodes);
    pendingHoverScanNodes.clear();
    const seenPopups = new Set<HTMLElement>();
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!node || !node.isConnected) continue;
      scanHoverPopupsInNode(node, seenPopups);
    }
  };

  const scheduleHoverScan = (node: HTMLElement) => {
    if (!enableHover || isStale()) return;
    pendingHoverScanNodes.add(node);
    if (hoverScanRafId !== null) return;
    if (typeof window.requestAnimationFrame !== 'function') {
      flushPendingHoverScans();
      return;
    }
    hoverScanRafId = window.requestAnimationFrame(flushPendingHoverScans);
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
    const onlyTrajChanged =
      trajRef !== lastTrajectoryRef &&
      spRef === lastSidePanelRef &&
      convRef === lastConversationRef &&
      layoutRef === lastLayoutRef;
    const prevTraj = lastTrajectoryRef as Record<string, unknown> | null | undefined;
    lastTrajectoryRef = trajRef;
    lastSidePanelRef = spRef;
    lastConversationRef = convRef;
    lastLayoutRef = layoutRef;
    if (onlyTrajChanged && prevTraj && trajRef && typeof trajRef === 'object' && overviewPanels.size > 0) {
      const nextTraj = trajRef as Record<string, unknown>;
      const touched = (iter: Iterable<{ cascadeId: string | null }>) => {
        for (const b of iter) if (b.cascadeId && prevTraj[b.cascadeId] !== nextTraj[b.cascadeId]) return true;
        return false;
      };
      if (!touched(overviewPanels.values()) && !touched(hoverPopups.values())) return;
    }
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
    if (!document.body || unsubBodyDom) return;
    unsubBodyDom = subscribeBodyChildList((mutations) => {
      if (isStale() || (!overviewEnabled && !enableHover)) return;
      let sawOverviewPanel = false;
      for (let i = 0; i < mutations.length; i += 1) {
        const m = mutations[i];
        if (!m) continue;
        // Skip high-frequency virtualized mutations inside sidebar rows (streaming turns are already filtered by dom-bus).
        if (
          m.target instanceof Element &&
          m.target.closest('[data-testid="conversation-list-sidebar"]')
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
            scheduleHoverScan(added);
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
  };

  const stopIdleWatchersIfInactive = () => {
    if (overviewEnabled || enableHover) return;
    stopDiscoverTimer();
    stopTickTimer();
    clearHoverWarmTimer();
    cancelSyncRaf();
    cancelHoverScanRaf();
    if (unsubBodyDom) {
      unsubBodyDom();
      unsubBodyDom = null;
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
    if (
      hasStore &&
      (!overviewEnabled || overviewPanels.size > 0 || Boolean(unsubBodyDom))
    ) {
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
    if (!store || (overviewPanels.size === 0 && !unsubBodyDom)) {
      if (discoverTimer === null) {
        discoverTimer = window.setInterval(tryBootstrap, DISCOVER_INTERVAL_MS);
      }
    }
  };

  let unsubHoverOverlay: (() => void) | null = null;
  if (enableHover) {
    unsubHoverOverlay = registerOverlay('hover-card', () => {
      for (const popupEl of hoverPopups.keys()) {
        if (popupEl.isConnected) {
          popupEl.setAttribute(HOVER_SUPPRESSED_ATTR, 'true');
        }
      }
    });
  }

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    overviewEnabled = false;
    unsubHoverOverlay?.();
    unsubHoverOverlay = null;
    stopDiscoverTimer();
    stopTickTimer();
    clearHoverWarmTimer();
    cancelSyncRaf();
    cancelHoverScanRaf();

    if (unsubBodyDom) {
      unsubBodyDom();
      unsubBodyDom = null;
    }
    if (unsubTelemetry) {
      unsubTelemetry();
      unsubTelemetry = null;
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
  unsubTelemetry = sharedTelemetryStore.subscribe((cid) => {
    if (!isStale()) {
      scheduleRenderForCascade(cid);
    }
  });
  if (enableHover) {
    document.addEventListener('pointerover', onPointerOver, true);
    window.addEventListener('resize', onWindowResize, { passive: true });
  }
  if (overviewEnabled || enableHover) {
    tryBootstrap();
    if (!store || (!unsubBodyDom && overviewEnabled && overviewPanels.size === 0)) {
      discoverTimer = window.setInterval(tryBootstrap, DISCOVER_INTERVAL_MS);
    }
  }

  return {
    dispose,
    setOverviewEnabled,
    isOverviewEnabled: () => overviewEnabled,
  };
}
