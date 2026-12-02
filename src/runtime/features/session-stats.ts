import type { ThemeConfig } from '../../shared/config.ts';
import { formatTps, formatDurationSec } from '../../shared/context.ts';
import { formatElapsedClock } from '../../shared/sidebar.ts';
import {
  buildTelemetryFromMemorySteps,
  extractLiveConversationStatus,
  formatClockHms,
  formatCostUsd,
  formatElapsedVerbose,
  formatTelemetryTokens,
  type ConversationTelemetrySnapshot,
  type LiveConversationStatus,
} from '../../shared/telemetry.ts';
import {
  findAgentStateManager,
  findCascadeIdFromElement,
  findHostReduxStore,
  getActiveConversationId,
  readSelectedModelLabel,
  SELECTORS,
  type AgentStateManager,
  type HostReduxStore,
} from '../host/adapter.ts';
import { callDaemon, isDaemonRpcAvailable } from '../host/rpc.ts';
import type { SidebarTiming } from './sidebar.ts';

export const OVERVIEW_STATS_ATTR = 'data-agt-overview-stats';
export const HOVER_STATS_ATTR = 'data-agt-hover-stats';
const OVERVIEW_STATS_SELECTOR = `[${OVERVIEW_STATS_ATTR}="true"]`;
const HOVER_STATS_SELECTOR = `[${HOVER_STATS_ATTR}="true"]`;

const CARD_GAP_PX = 8;
const CARD_BOTTOM_INSET_PX = 8;
const MIN_AVAILABLE_HEIGHT_PX = 96;
const IDLE_CACHE_TTL_MS = 15_000;
const RUNNING_CACHE_TTL_MS = 4_000;
const RPC_UNSUPPORTED_COOLDOWN_MS = 30_000;
const DISCOVER_INTERVAL_MS = 1_000;
const TICK_INTERVAL_MS = 1_000;
const MAX_CLIENT_CACHE = 48;

export interface MountSessionStatsOptions {
  generation?: number;
  getSidebarTiming?: (cascadeId: string) => SidebarTiming;
}

interface TelemetryCacheEntry {
  snapshot: ConversationTelemetrySnapshot | null;
  fetchedAtMs: number;
  stepCount: number;
  lastModifiedMs: number | null;
  inFlight: Promise<ConversationTelemetrySnapshot | null> | null;
}

interface LiveElapsedBinding {
  prefix: string;
  mode: 'clock' | 'verbose';
  startMs: number;
  textNode: Text;
}

interface OverviewHostBinding {
  hostEl: HTMLElement;
  hostObserver: MutationObserver;
  nativeCard: HTMLElement | null;
  nativeAttrObserver: MutationObserver | null;
  resizeObserver: ResizeObserver | null;
  cardEl: HTMLDivElement | null;
  cascadeId: string | null;
  lastRenderKey: string;
  liveElapsed: LiveElapsedBinding[];
}

interface HoverPopupBinding {
  popupEl: HTMLElement;
  sectionEl: HTMLDivElement;
  cascadeId: string;
  lastRenderKey: string;
  liveElapsed: LiveElapsedBinding[];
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
  avgSpeed: string;
  thinkShort: string;
  replyShort: string;
  statusRunning: string;
  statusWaiting: (n: number) => string;
  statusBackground: (n: number) => string;
  statusCompleted: string;
  statusIdle: string;
  elapsedPrefix: string;
  completedDurationPrefix: string;
  startedAtPrefix: string;
  stepsCount: (n: number) => string;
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
  avgSpeed: '平均速度',
  thinkShort: '思',
  replyShort: '答',
  statusRunning: '运行中',
  statusWaiting: (n) => (n > 0 ? `待确认 (${n})` : '待确认'),
  statusBackground: (n) => (n > 0 ? `后台任务 (${n})` : '后台任务'),
  statusCompleted: '已完成',
  statusIdle: '空闲',
  elapsedPrefix: '已执行 ',
  completedDurationPrefix: '本次耗时 ',
  startedAtPrefix: '开始于 ',
  stepsCount: (n) => `共 ${n} 步`,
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
  avgSpeed: 'Avg Speed',
  thinkShort: 'Think',
  replyShort: 'Reply',
  statusRunning: 'Running',
  statusWaiting: (n) => (n > 0 ? `Waiting (${n})` : 'Waiting'),
  statusBackground: (n) => (n > 0 ? `Background (${n})` : 'Background'),
  statusCompleted: 'Done',
  statusIdle: 'Idle',
  elapsedPrefix: 'Elapsed ',
  completedDurationPrefix: 'Last run ',
  startedAtPrefix: 'Started ',
  stepsCount: (n) => `${n} steps`,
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

function removeAllInjected(): void {
  const nodes = document.querySelectorAll(`${OVERVIEW_STATS_SELECTOR}, ${HOVER_STATS_SELECTOR}`);
  for (let i = 0; i < nodes.length; i += 1) {
    nodes[i]?.remove();
  }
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

function buildGridHtml(
  snap: ConversationTelemetrySnapshot,
  labels: UiLabels,
  compact: boolean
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

  const rawCost = formatCostUsd(snap.estimatedCostUsd);
  const costVal = rawCost !== '--' && snap.costEstimated ? `≈ ${rawCost}` : rawCost;
  const costSub = `${snap.requestCount} ${labels.requestsSuffix}`;

  const speedVal = snap.avgTps !== null ? `${formatTps(snap.avgTps)} tok/s` : '--';
  const speedLevel = snap.avgTps !== null && snap.avgTps >= 80 ? 'ok' : 'neutral';
  const ttftSub =
    snap.avgTtftSec !== null ? `TTFT ${formatDurationSec(snap.avgTtftSec)}` : 'TTFT --';

  const gridClass = compact ? 'agt-stats-grid agt-stats-grid-compact' : 'agt-stats-grid';
  const costTitleAttr =
    rawCost !== '--' ? ` title="${escHtml(labels.costEstimateTitle)}"` : '';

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
    `<div class="agt-stats-tile">` +
    `<div class="agt-stats-tile-lbl">${escHtml(labels.avgSpeed)}</div>` +
    `<div class="agt-stats-tile-val" data-level="${speedLevel}">${escHtml(speedVal)}</div>` +
    `<div class="agt-stats-tile-sub">${escHtml(ttftSub)}</div>` +
    `</div>` +
    `</div>`
  );
}

function buildOutputBreakdownText(snap: ConversationTelemetrySnapshot, labels: UiLabels): string {
  if (snap.thinkingOutputTokens > 0) {
    return `${labels.thinkShort} ${formatTelemetryTokens(snap.thinkingOutputTokens)} · ${labels.replyShort} ${formatTelemetryTokens(snap.responseOutputTokens)}`;
  }
  if (snap.outputTokens > 0) {
    return `${labels.outputShort} ${formatTelemetryTokens(snap.outputTokens)}`;
  }
  return '';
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
 * Mounts both the right-side synchronized Overview companion telemetry card and the
 * left-side native Hover Card telemetry enhancement.
 */
export function mountSessionStats(
  config: ThemeConfig,
  opts: MountSessionStatsOptions = {}
): () => void {
  const enableOverview = config.sidebar.overviewStats;
  const enableHover = config.sidebar.hoverStats;
  if (!enableOverview && !enableHover) return () => {};

  const isZh = config.i18n.enabled;
  const labels = isZh ? ZH_LABELS : EN_LABELS;

  let disposed = false;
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
  const overviewHosts = new Map<HTMLElement, OverviewHostBinding>();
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
      const fallbackModel = readSelectedModelLabel();
      return buildTelemetryFromMemorySteps(cascadeId, steps, fallbackModel);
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
    if (isStale() || !cascadeId) return;
    const nowMs = Date.now();
    const existing = cache.get(cascadeId);
    const ttlMs = live.isRunning || live.kind === 'background' ? RUNNING_CACHE_TTL_MS : IDLE_CACHE_TTL_MS;
    const metaChanged =
      existing &&
      (existing.stepCount !== live.stepCount || existing.lastModifiedMs !== live.lastModifiedMs);

    if (existing) {
      if (existing.inFlight) return;
      if (!metaChanged && nowMs - existing.fetchedAtMs < ttlMs) return;
    }

    const canCallRpc = isDaemonRpcAvailable() && nowMs >= rpcUnsupportedUntilMs;
    if (!canCallRpc) {
      const memSnap = readMemoryFallback(cascadeId);
      const nextEntry: TelemetryCacheEntry = {
        snapshot: memSnap ?? existing?.snapshot ?? null,
        fetchedAtMs: nowMs,
        stepCount: live.stepCount,
        lastModifiedMs: live.lastModifiedMs,
        inFlight: null,
      };
      touchCacheEntry(cascadeId, nextEntry);
      if (memSnap) scheduleRenderForCascade(cascadeId);
      return;
    }

    const entry: TelemetryCacheEntry = existing ?? {
      snapshot: null,
      fetchedAtMs: 0,
      stepCount: live.stepCount,
      lastModifiedMs: live.lastModifiedMs,
      inFlight: null,
    };

    const reqPromise = callDaemon('telemetry.get', { cascadeId })
      .then((res) => {
        if (isStale()) return null;
        if (res.ok && res.snapshot) {
          return res.snapshot;
        }
        return readMemoryFallback(cascadeId);
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (/unsupported|invalid/i.test(msg)) {
          rpcUnsupportedUntilMs = Date.now() + RPC_UNSUPPORTED_COOLDOWN_MS;
        }
        return readMemoryFallback(cascadeId);
      })
      .then((snap) => {
        if (isStale()) return null;
        entry.inFlight = null;
        entry.fetchedAtMs = Date.now();
        entry.stepCount = live.stepCount;
        entry.lastModifiedMs = live.lastModifiedMs;
        if (snap) {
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

  const hasActiveLiveTickers = (): boolean => {
    for (const binding of overviewHosts.values()) {
      if (binding.cardEl?.isConnected && binding.liveElapsed.length > 0) return true;
    }
    for (const binding of hoverPopups.values()) {
      if (binding.popupEl.isConnected && binding.liveElapsed.length > 0) return true;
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
        for (const binding of overviewHosts.values()) {
          if (!binding.cardEl?.isConnected) continue;
          for (const item of binding.liveElapsed) {
            const nextText = `${item.prefix}${formatLiveText(item.mode, nowMs - item.startMs, isZh)}`;
            if (item.textNode.nodeValue !== nextText) {
              item.textNode.nodeValue = nextText;
            }
          }
          if (binding.cascadeId) {
            const live = getLiveStatus(binding.cascadeId);
            if (live.isRunning || live.kind === 'background') {
              requestTelemetry(binding.cascadeId, live);
            }
          }
        }
        for (const binding of hoverPopups.values()) {
          if (!binding.popupEl.isConnected) {
            hoverPopups.delete(binding.popupEl);
            continue;
          }
          for (const item of binding.liveElapsed) {
            const nextText = `${item.prefix}${formatLiveText(item.mode, nowMs - item.startMs, isZh)}`;
            if (item.textNode.nodeValue !== nextText) {
              item.textNode.nodeValue = nextText;
            }
          }
        }
      }, TICK_INTERVAL_MS);
    }
  };

  const renderOverviewCard = (binding: OverviewHostBinding) => {
    const cardEl = binding.cardEl;
    const cid = binding.cascadeId;
    if (!cardEl || !cardEl.isConnected || !cid) return;

    const live = getLiveStatus(cid);
    requestTelemetry(cid, live);

    const entry = cache.get(cid);
    const snap = entry?.snapshot ?? null;
    const loading = !snap && Boolean(entry?.inFlight);
    const nowMs = Date.now();

    const renderKey = [
      cid,
      snap?.updatedAtMs ?? 0,
      snap?.requestCount ?? -1,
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

    const badge = buildStatusBadge(live, labels, nowMs);
    const badgeTextHtml = badge.hasLiveClock
      ? `<span data-agt-live-elapsed="clock" data-agt-live-prefix="${escHtml(`${labels.statusRunning} `)}">${escHtml(badge.text)}</span>`
      : escHtml(badge.text);

    const headerHtml =
      `<div class="agt-ov-stats-header">` +
      `<div class="agt-ov-stats-header-inner">` +
      `<span class="agt-ov-stats-title text-sm font-medium select-none">${escHtml(labels.cardTitle)}</span>` +
      `<span class="agt-stats-badge" data-kind="${badge.kind}">` +
      (badge.pulse ? `<span class="agt-stats-badge-dot" aria-hidden="true"></span>` : '') +
      badgeTextHtml +
      `</span>` +
      `</div>` +
      `</div>`;

    let bodyHtml: string;
    if (snap && snap.requestCount > 0) {
      const startMs =
        live.runningStartMs ?? snap.lastUserInputMs ?? live.lastUserInputMs ?? snap.startedAtMs ?? live.createdAtMs;
      const startClock = startMs ? `${labels.startedAtPrefix}${formatClockHms(startMs)}` : '';
      const outputSplit = buildOutputBreakdownText(snap, labels);
      const modelDisplay = snap.modelLabel || snap.modelId || '';

      let row1LeftHtml = '';
      let row2LeftHtml = '';

      if (live.isRunning && live.runningStartMs !== null) {
        const elapsedStr = formatLiveText('verbose', nowMs - live.runningStartMs, isZh);
        row1LeftHtml =
          `<span class="agt-stats-meta-accent" data-agt-live-elapsed="verbose" data-agt-live-prefix="${escHtml(labels.elapsedPrefix)}">` +
          `${escHtml(`${labels.elapsedPrefix}${elapsedStr}`)}</span>`;
        if (live.waitingCount > 0) {
          row2LeftHtml = `<span class="agt-stats-meta-warn">${escHtml(labels.statusWaiting(live.waitingCount))}</span>`;
        } else if (live.backgroundTaskCount > 0) {
          row2LeftHtml = `<span class="agt-stats-meta-accent">${escHtml(labels.statusBackground(live.backgroundTaskCount))}</span>`;
        } else {
          row2LeftHtml = outputSplit
            ? `<span class="agt-stats-meta-muted">${escHtml(outputSplit)}</span>`
            : live.stepCount > 0
              ? `<span class="agt-stats-meta-muted">${escHtml(labels.stepsCount(live.stepCount))}</span>`
              : '';
        }
      } else if (live.completedDurationMs !== null) {
        row1LeftHtml = `<span class="agt-stats-meta-strong">${escHtml(`${labels.completedDurationPrefix}${formatLiveText('verbose', live.completedDurationMs, isZh)}`)}</span>`;
        row2LeftHtml = outputSplit
          ? `<span class="agt-stats-meta-muted">${escHtml(outputSplit)}</span>`
          : '';
      } else {
        row1LeftHtml = outputSplit
          ? `<span class="agt-stats-meta-muted">${escHtml(outputSplit)}</span>`
          : live.stepCount > 0
            ? `<span class="agt-stats-meta-muted">${escHtml(labels.stepsCount(live.stepCount))}</span>`
            : '';
        row2LeftHtml =
          live.stepCount > 0 && outputSplit
            ? `<span class="agt-stats-meta-muted">${escHtml(labels.stepsCount(live.stepCount))}</span>`
            : '';
      }

      const sliceHintAttr =
        snap.source === 'memory' ? ` title="${escHtml(labels.memorySliceHint)}"` : '';
      const row1Html =
        row1LeftHtml || startClock
          ? `<div class="agt-stats-meta-row">` +
            `<div class="agt-stats-meta-left">${row1LeftHtml}</div>` +
            `<div class="agt-stats-meta-right">${escHtml(startClock)}</div>` +
            `</div>`
          : '';
      const row2Html =
        row2LeftHtml || modelDisplay
          ? `<div class="agt-stats-meta-row">` +
            `<div class="agt-stats-meta-left">${row2LeftHtml}</div>` +
            `<div class="agt-stats-meta-right agt-stats-model" title="${escHtml(modelDisplay)}">${escHtml(modelDisplay)}</div>` +
            `</div>`
          : '';

      bodyHtml =
        `<div class="agt-ov-stats-body"${sliceHintAttr}>` +
        buildGridHtml(snap, labels, false) +
        (row1Html || row2Html ? `<div class="agt-stats-meta">${row1Html}${row2Html}</div>` : '') +
        `</div>`;
    } else {
      bodyHtml =
        `<div class="agt-ov-stats-empty">` +
        escHtml(loading ? labels.loadingHint : labels.emptyHint) +
        `</div>`;
    }

    cardEl.innerHTML = headerHtml + bodyHtml;
    binding.liveElapsed = bindLiveElapsedNodes(cardEl, live.isRunning ? live.runningStartMs : null, isZh);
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
      snap?.updatedAtMs ?? 0,
      snap?.requestCount ?? -1,
      loading ? 1 : 0,
      live.kind,
      live.waitingCount,
      live.backgroundTaskCount,
      live.runningStartMs ?? 0,
      live.completedDurationMs ?? 0,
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
      parts.push(buildGridHtml(snap, labels, true));

      const outputSplit = buildOutputBreakdownText(snap, labels);
      const startMs =
        live.runningStartMs ?? snap.lastUserInputMs ?? live.lastUserInputMs ?? snap.startedAtMs ?? live.createdAtMs;
      const startClock = startMs ? `${labels.startedAtPrefix}${formatClockHms(startMs)}` : '';
      const modelDisplay = snap.modelLabel || snap.modelId || '';

      const metaRows: string[] = [];
      if (live.isRunning && live.runningStartMs !== null) {
        const elapsedStr = formatLiveText('verbose', nowMs - live.runningStartMs, isZh);
        metaRows.push(
          `<div class="agt-stats-meta-row">` +
            `<div class="agt-stats-meta-left"><span class="agt-stats-meta-accent" data-agt-live-elapsed="verbose" data-agt-live-prefix="${escHtml(labels.elapsedPrefix)}">${escHtml(`${labels.elapsedPrefix}${elapsedStr}`)}</span></div>` +
            `<div class="agt-stats-meta-right">${escHtml(startClock)}</div>` +
            `</div>`
        );
      } else if (startClock || outputSplit) {
        metaRows.push(
          `<div class="agt-stats-meta-row">` +
            `<div class="agt-stats-meta-left"><span class="agt-stats-meta-muted">${escHtml(outputSplit || startClock)}</span></div>` +
            `<div class="agt-stats-meta-right">${escHtml(outputSplit ? startClock : '')}</div>` +
            `</div>`
        );
      }

      if (modelDisplay || (live.isRunning && outputSplit)) {
        metaRows.push(
          `<div class="agt-stats-meta-row">` +
            `<div class="agt-stats-meta-left"><span class="agt-stats-meta-muted">${escHtml(live.isRunning ? outputSplit : live.stepCount > 0 ? labels.stepsCount(live.stepCount) : '')}</span></div>` +
            `<div class="agt-stats-meta-right agt-stats-model" title="${escHtml(modelDisplay)}">${escHtml(modelDisplay)}</div>` +
            `</div>`
        );
      }

      if (metaRows.length > 0) {
        parts.push(`<div class="agt-stats-meta">${metaRows.join('')}</div>`);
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
    syncTickLifecycle();
  };

  const scheduleRenderForCascade = (cascadeId: string) => {
    if (isStale()) return;
    for (const binding of overviewHosts.values()) {
      if (binding.cascadeId === cascadeId && binding.cardEl?.isConnected) {
        renderOverviewCard(binding);
      }
    }
    for (const binding of hoverPopups.values()) {
      if (binding.cascadeId === cascadeId && binding.popupEl.isConnected) {
        renderHoverSection(binding);
      }
    }
  };

  const syncOverviewGeometry = (binding: OverviewHostBinding) => {
    const { hostEl, nativeCard, cardEl } = binding;
    if (!nativeCard || !cardEl || !nativeCard.isConnected || !cardEl.isConnected) return;

    const testid = nativeCard.getAttribute('data-testid') || '';
    const isOverlay = testid === 'overview-panel-host-overlay';
    const mode = isOverlay
      ? 'overlay'
      : testid === 'overview-panel-host-sibling'
        ? 'sibling'
        : 'gutter';

    if (cardEl.getAttribute('data-agt-mode') !== mode) {
      cardEl.setAttribute('data-agt-mode', mode);
    }
    // Keep narrow overlay open if user clicks/selects text inside our companion card.
    if (isOverlay) {
      if (!cardEl.hasAttribute('data-base-ui-portal')) {
        cardEl.setAttribute('data-base-ui-portal', '');
      }
    } else if (cardEl.hasAttribute('data-base-ui-portal')) {
      cardEl.removeAttribute('data-base-ui-portal');
    }

    // Mirror host enter/exit transition attributes for 1:1 synchronized 400ms animation.
    for (const attr of ['data-starting-style', 'data-ending-style', 'data-instant']) {
      if (nativeCard.hasAttribute(attr)) {
        if (!cardEl.hasAttribute(attr)) cardEl.setAttribute(attr, nativeCard.getAttribute(attr) ?? '');
      } else if (cardEl.hasAttribute(attr)) {
        cardEl.removeAttribute(attr);
      }
    }

    const width = nativeCard.offsetWidth;
    const top = nativeCard.offsetTop + nativeCard.offsetHeight + CARD_GAP_PX;
    const availHeight = hostEl.clientHeight - top - CARD_BOTTOM_INSET_PX;

    if (width <= 0 || availHeight < MIN_AVAILABLE_HEIGHT_PX) {
      cardEl.setAttribute('data-agt-tight', 'true');
      return;
    }

    cardEl.removeAttribute('data-agt-tight');
    cardEl.style.width = `${width}px`;
    cardEl.style.maxWidth = 'calc(100% - 16px)';
    cardEl.style.top = `${top}px`;
    cardEl.style.maxHeight = `${Math.floor(availHeight)}px`;

    const nativeMarginRight = nativeCard.style.marginRight;
    if (cardEl.style.marginRight !== nativeMarginRight) {
      cardEl.style.marginRight = nativeMarginRight;
    }
  };

  const detachOverviewCard = (binding: OverviewHostBinding) => {
    binding.nativeAttrObserver?.disconnect();
    binding.nativeAttrObserver = null;
    binding.resizeObserver?.disconnect();
    binding.resizeObserver = null;
    binding.cardEl?.remove();
    binding.cardEl = null;
    binding.nativeCard = null;
    binding.cascadeId = null;
    binding.lastRenderKey = '';
    binding.liveElapsed = [];
    syncTickLifecycle();
  };

  const findDirectNativeOverviewCard = (hostEl: HTMLElement): HTMLElement | null => {
    for (let i = 0; i < hostEl.children.length; i += 1) {
      const child = hostEl.children[i];
      if (child instanceof HTMLElement && child.matches(SELECTORS.overviewPanelCard)) {
        return child;
      }
    }
    return null;
  };

  const syncOverviewHost = (binding: OverviewHostBinding) => {
    if (isStale() || !binding.hostEl.isConnected) {
      detachOverviewCard(binding);
      binding.hostObserver.disconnect();
      overviewHosts.delete(binding.hostEl);
      return;
    }

    const nativeCard = findDirectNativeOverviewCard(binding.hostEl);
    if (!nativeCard) {
      if (binding.cardEl || binding.nativeCard) {
        detachOverviewCard(binding);
      }
      return;
    }

    const cid =
      findCascadeIdFromElement(nativeCard) ??
      findCascadeIdFromElement(binding.hostEl) ??
      getActiveConversationId();
    if (!cid) {
      if (binding.cardEl) detachOverviewCard(binding);
      return;
    }

    const nativeChanged = binding.nativeCard !== nativeCard;
    if (nativeChanged || !binding.cardEl || !binding.cardEl.isConnected) {
      detachOverviewCard(binding);
      binding.nativeCard = nativeCard;

      const cardEl = document.createElement('div');
      cardEl.className =
        'agt-ov-stats animate-overview-panel origin-top-right absolute right-2 flex flex-col overflow-hidden rounded-xl border border-border bg-card';
      cardEl.setAttribute(OVERVIEW_STATS_ATTR, 'true');
      cardEl.setAttribute('data-agt-i18n-ignore', 'true');
      binding.cardEl = cardEl;

      binding.hostEl.insertBefore(cardEl, nativeCard.nextSibling);

      const attrObs = new MutationObserver(() => {
        if (isStale()) return;
        syncOverviewGeometry(binding);
      });
      attrObs.observe(nativeCard, {
        attributes: true,
        attributeFilter: [
          'data-starting-style',
          'data-ending-style',
          'data-instant',
          'data-testid',
          'style',
        ],
      });
      binding.nativeAttrObserver = attrObs;

      if (typeof ResizeObserver === 'function') {
        const ro = new ResizeObserver(() => {
          if (isStale()) return;
          syncOverviewGeometry(binding);
        });
        ro.observe(nativeCard);
        ro.observe(binding.hostEl);
        binding.resizeObserver = ro;
      }
    }

    binding.cascadeId = cid;
    syncOverviewGeometry(binding);
    renderOverviewCard(binding);
  };

  const scanOverviewHosts = () => {
    if (!enableOverview || isStale()) return;
    const found = document.querySelectorAll<HTMLElement>(SELECTORS.overviewPanelHost);
    const activeSet = new Set<HTMLElement>();

    for (let i = 0; i < found.length; i += 1) {
      const hostEl = found[i];
      if (!hostEl) continue;
      activeSet.add(hostEl);
      let binding = overviewHosts.get(hostEl);
      if (!binding) {
        const hostObserver = new MutationObserver((mutations) => {
          if (isStale()) return;
          // Ignore mutations caused solely by inserting/removing our own card.
          let relevant = false;
          for (const m of mutations) {
            for (const n of m.addedNodes) {
              if (n instanceof HTMLElement && !n.hasAttribute(OVERVIEW_STATS_ATTR)) relevant = true;
            }
            for (const n of m.removedNodes) {
              if (n instanceof HTMLElement && !n.hasAttribute(OVERVIEW_STATS_ATTR)) relevant = true;
            }
          }
          if (relevant) syncOverviewHost(binding!);
        });
        hostObserver.observe(hostEl, { childList: true });
        binding = {
          hostEl,
          hostObserver,
          nativeCard: null,
          nativeAttrObserver: null,
          resizeObserver: null,
          cardEl: null,
          cascadeId: null,
          lastRenderKey: '',
          liveElapsed: [],
        };
        overviewHosts.set(hostEl, binding);
      }
      syncOverviewHost(binding);
    }

    for (const [hostEl, binding] of overviewHosts) {
      if (!activeSet.has(hostEl) || !hostEl.isConnected) {
        detachOverviewCard(binding);
        binding.hostObserver.disconnect();
        overviewHosts.delete(hostEl);
      }
    }
  };

  const attachHoverPopup = (popupEl: HTMLElement) => {
    if (!enableHover || isStale() || !popupEl.isConnected) return;
    const cid = findCascadeIdFromElement(popupEl);
    if (!cid) return;

    const existing = hoverPopups.get(popupEl);
    if (existing && existing.sectionEl.isConnected) {
      if (existing.cascadeId !== cid) {
        existing.cascadeId = cid;
        existing.lastRenderKey = '';
      }
      renderHoverSection(existing);
      return;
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
    };
    hoverPopups.set(popupEl, binding);
    renderHoverSection(binding);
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
    for (const [popupEl] of hoverPopups) {
      if (!popupEl.isConnected) {
        hoverPopups.delete(popupEl);
        removed = true;
      }
    }
    if (removed) syncTickLifecycle();
  };

  const scheduleFullSync = () => {
    if (isStale() || syncRafId !== null) return;
    syncRafId = window.requestAnimationFrame(() => {
      syncRafId = null;
      if (isStale()) return;
      if (enableOverview) scanOverviewHosts();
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

  const onPointerOver = (ev: Event) => {
    if (!enableHover || isStale()) return;
    const target = ev.target;
    if (!(target instanceof Element)) return;
    const row = target.closest<HTMLElement>(SELECTORS.sidebarRow);
    const cid = row?.getAttribute('data-cascade-id')?.trim().toLowerCase();
    if (cid && cid !== lastHoveredSidebarCid) {
      lastHoveredSidebarCid = cid;
      // Pre-warm cache while hover delay (~300ms) counts down so popup renders instantaneously.
      requestTelemetry(cid, getLiveStatus(cid));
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
      if (isStale()) return;
      let sawOverviewHost = false;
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
          if (!(added instanceof HTMLElement) || added.tagName !== 'DIV') continue;
          if (added.hasAttribute(OVERVIEW_STATS_ATTR) || added.hasAttribute(HOVER_STATS_ATTR)) {
            continue;
          }
          if (enableHover) {
            scanHoverPopupsInNode(added);
          }
          if (
            enableOverview &&
            !sawOverviewHost &&
            (added.matches(SELECTORS.overviewPanelHost) ||
              (added.childElementCount > 0 && Boolean(added.querySelector(SELECTORS.overviewPanelHost))))
          ) {
            sawOverviewHost = true;
          }
        }
        if (enableHover && m.removedNodes.length > 0 && hoverPopups.size > 0) {
          pruneDisconnectedHoverPopups();
        }
      }
      if (sawOverviewHost) {
        scheduleFullSync();
      }
    });
    // Observe portal mounts & pane changes cheaply by watching childList on body and portal roots.
    bodyObserver.observe(document.body, { childList: true, subtree: true });
  };

  const tryBootstrap = () => {
    if (isStale()) {
      dispose();
      return;
    }
    const hasStore = ensureStoreAttached();
    startBodyObserver();
    scheduleFullSync();
    if (hasStore && (!enableOverview || overviewHosts.size > 0)) {
      stopDiscoverTimer();
    }
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    stopDiscoverTimer();
    stopTickTimer();
    cancelSyncRaf();

    if (bodyObserver) {
      bodyObserver.disconnect();
      bodyObserver = null;
    }
    for (const binding of overviewHosts.values()) {
      detachOverviewCard(binding);
      binding.hostObserver.disconnect();
    }
    overviewHosts.clear();

    for (const binding of hoverPopups.values()) {
      binding.sectionEl.remove();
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

    document.removeEventListener('pointerover', onPointerOver, true);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    if (opts.generation === undefined || globalThis.__AGT_GEN__ === opts.generation) {
      removeAllInjected();
    }
  };

  removeAllInjected();
  if (enableHover) {
    document.addEventListener('pointerover', onPointerOver, true);
  }
  document.addEventListener('visibilitychange', onVisibilityChange);
  tryBootstrap();
  if (!store || (enableOverview && overviewHosts.size === 0)) {
    discoverTimer = window.setInterval(tryBootstrap, DISCOVER_INTERVAL_MS);
  }

  return dispose;
}
