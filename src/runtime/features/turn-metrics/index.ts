import type { ThemeConfig } from '../../../shared/core/config.ts';
import { formatCompactCurrency } from '../../../shared/features/currency.ts';
import type { UiLocale } from '../../../shared/features/i18n.ts';
import { parseProtobufTimestampMs } from '../../../shared/features/sidebar.ts';
import {
  buildTurnMetricsFromMemorySteps,
  computeTokenBreakdownPcts,
  extractTurnStepBounds,
  formatTurnCachePct,
  formatTurnDuration,
  formatTurnTokens,
  formatTurnTps,
  getTurnMetricsStrings,
  matchTurnMetrics,
  type ConversationTurnsSnapshot,
  type TurnMetricsItem,
  type TurnMetricsReadResult,
  type TurnMetricsStrings,
  type TurnStepBounds,
} from '../../../shared/features/turn-metrics.ts';
import {
  findCascadeIdFromElement,
  findHostReduxStore,
  getActiveConversationId,
  type HostReduxStore,
} from '../../host/adapter.ts';
import { subscribeBodyChildList } from '../../host/dom-bus.ts';
import { notifyOverlayOpen, registerOverlay } from '../../host/overlay-bus.ts';
import { callDaemon, isDaemonRpcAvailable } from '../../host/rpc.ts';
import { createTurnMetricsHoverController } from './hover.ts';

export const TURN_METRICS_POPOVER_ID = 'agt-tm-popover';
export const TURN_METRICS_INLINE_CLASS = 'agt-tm-inline';
export const TURN_METRICS_TRIGGER_CLASS = 'agt-tm-trigger';

const TOOLBAR_SELECTOR = '[data-testid="cascade-system-message-toolbar"]';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RUNNING_STATUS_CODE = 2;

const MAX_FIBER_DEPTH = 32;
const MAX_CACHE_ENTRIES = 16;
const IDLE_CACHE_TTL_MS = 20_000;
const RUNNING_CACHE_TTL_MS = 3_500;
const MIN_REFETCH_GAP_MS = 1_400;
const FAILED_RETRY_GAP_MS = 2_500;
const POST_FINISH_RECHECK_MS = 1_200;
const MAX_STALE_SQL_RETRIES = 4;
const DOM_SYNC_DEBOUNCE_MS = 70;
const MAX_STORE_BOOT_RETRIES = 20;
const STORE_BOOT_RETRY_MS = 800;

interface FiberLike {
  return?: FiberLike | null;
  memoizedProps?: Record<string, unknown> & {
    steps?: unknown;
    isLatest?: unknown;
    cascadeId?: unknown;
    container?: { steps?: unknown; isLatest?: unknown } | null;
    value?: { cascadeId?: unknown } | null;
  };
}

interface ToolbarFiberMeta {
  cascadeId: string | null;
  steps: unknown[] | null;
  bounds: TurnStepBounds;
  isLatest: boolean;
}

interface CacheEntry {
  snapshot: ConversationTurnsSnapshot | null;
  fetchedAtMs: number;
  stepCount: number;
  lastModifiedMs: number | null;
  wasRunning: boolean;
  lastFetchOk: boolean;
  staleRetries: number;
  inFlight: Promise<void> | null;
}

interface RenderedSlot {
  hostEl: HTMLSpanElement;
  triggerEl: HTMLSpanElement;
  sig: string;
  item: TurnMetricsItem;
  cascadeId: string;
}

export interface MountTurnMetricsOptions {
  generation?: number;
  fetchTurns?: (cascadeId: string) => Promise<TurnMetricsReadResult>;
  isRpcAvailable?: () => boolean;
  findStore?: () => HostReduxStore | null;
  resolveCascadeId?: (el: Element) => string | null;
}

function escHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getReactFiber(el: Element): FiberLike | null {
  const rec = el as unknown as Record<string, unknown>;
  const key = Object.keys(rec).find(
    (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')
  );
  if (!key) return null;
  const node = rec[key];
  return node && typeof node === 'object' ? (node as FiberLike) : null;
}

function normalizeUuid(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  return UUID_RE.test(trimmed) ? trimmed : null;
}

/**
 * Reads per-turn `steps`, step index bounds, `isLatest`, and `cascadeId` from the React Fiber
 * chain of an Antigravity `[data-testid="cascade-system-message-toolbar"]` element.
 */
export function readToolbarFiberMeta(
  toolbarEl: Element,
  resolveCascadeId: (el: Element) => string | null = findCascadeIdFromElement
): ToolbarFiberMeta {
  let steps: unknown[] | null = null;
  let isLatest = false;
  let cascadeId: string | null = null;

  try {
    let fiber = getReactFiber(toolbarEl);
    for (let i = 0; fiber && i < MAX_FIBER_DEPTH; i += 1, fiber = fiber.return ?? null) {
      const p = fiber.memoizedProps;
      if (!p || typeof p !== 'object') continue;
      if (!steps) {
        if (Array.isArray(p.steps) && p.steps.length > 0) {
          steps = p.steps;
          if (p.isLatest === true) isLatest = true;
        } else if (p.container && Array.isArray(p.container.steps) && p.container.steps.length > 0) {
          steps = p.container.steps;
          if (p.container.isLatest === true) isLatest = true;
        }
      }
      if (!cascadeId) {
        cascadeId = normalizeUuid(p.cascadeId) ?? normalizeUuid(p.value?.cascadeId);
      }
      if (steps && cascadeId) break;
    }
  } catch {
    // Ignore transient host Fiber states.
  }

  if (!cascadeId) {
    cascadeId =
      normalizeUuid(resolveCascadeId(toolbarEl)) ?? normalizeUuid(getActiveConversationId());
  }

  const bounds = steps ? extractTurnStepBounds(steps) : { userStepIdx: null, minStepIdx: null, maxStepIdx: null };
  return { cascadeId, steps, bounds, isLatest };
}

/**
 * Locates the flex action row inside `[data-testid="cascade-system-message-toolbar"]` where
 * Copy/Branch/Thumbs buttons and the relative timestamp reside.
 */
export function findToolbarActionRow(toolbarEl: HTMLElement): HTMLElement {
  const volatile = toolbarEl.querySelector<HTMLElement>('[data-screenshot-volatile]');
  if (volatile?.parentElement && toolbarEl.contains(volatile.parentElement)) {
    return volatile.parentElement;
  }
  const btn = toolbarEl.querySelector<HTMLElement>('button[aria-label]');
  if (btn) {
    let cur = btn.parentElement;
    while (cur && cur !== toolbarEl) {
      const cls = typeof cur.className === 'string' ? cur.className : '';
      if (cls.includes('flex-wrap') || cur.parentElement === toolbarEl) {
        return cur;
      }
      cur = cur.parentElement;
    }
  }
  const last = toolbarEl.lastElementChild;
  if (last instanceof HTMLElement && typeof last.className === 'string' && last.className.includes('flex')) {
    return last;
  }
  return toolbarEl;
}

function readLiveSummaryMeta(
  store: HostReduxStore | null,
  cascadeId: string
): { isRunning: boolean; stepCount: number; lastModifiedMs: number | null } {
  const fallback = { isRunning: false, stepCount: 0, lastModifiedMs: null };
  if (!store || !cascadeId) return fallback;
  try {
    const state = store.getState();
    const traj =
      state && typeof state === 'object'
        ? (state.trajectorySummaries as { summaries?: Record<string, Record<string, unknown>> } | undefined)
        : undefined;
    const summary = traj?.summaries?.[cascadeId];
    if (!summary || typeof summary !== 'object') return fallback;
    const rawStep = Number(summary.stepCount);
    return {
      isRunning: Number(summary.status) === RUNNING_STATUS_CODE,
      stepCount: Number.isFinite(rawStep) && rawStep > 0 ? Math.floor(rawStep) : 0,
      lastModifiedMs: parseProtobufTimestampMs(summary.lastModifiedTime),
    };
  } catch {
    return fallback;
  }
}

function isCacheLowWarn(item: TurnMetricsItem): boolean {
  if (item.turnKind === 'compaction') return false;
  if (item.cacheDrop) return true;
  if (item.cacheHitRate === null) return false;
  const promptTok = item.inputTokens + item.cacheReadTokens + item.cacheWriteTokens;
  return promptTok >= 20_000 && item.cacheHitRate < 0.5;
}

function computeCompactionSavedPct(
  before: number | null | undefined,
  after: number | null | undefined
): number | null {
  if (
    before === null ||
    before === undefined ||
    after === null ||
    after === undefined ||
    before <= 0 ||
    after <= 0 ||
    after >= before
  ) {
    return null;
  }
  return Math.max(1, Math.min(99, Math.round(((before - after) / before) * 100)));
}

function buildInlineMetricsHtml(
  item: TurnMetricsItem,
  currency: ThemeConfig['currency'],
  strings: TurnMetricsStrings,
  locale: UiLocale
): { html: string; sig: string } {
  const isZh = locale === 'zh';
  const parts: Array<{ text: string; tone?: 'warn' | 'err' }> = [];

  if (item.turnKind === 'compaction') {
    parts.push({ text: strings.compactionInlineLabel });

    const before =
      typeof item.compactionBeforeTokens === 'number' && item.compactionBeforeTokens > 0
        ? item.compactionBeforeTokens
        : null;
    const after =
      typeof item.compactionAfterTokens === 'number' && item.compactionAfterTokens > 0
        ? item.compactionAfterTokens
        : null;

    if (before !== null && after !== null) {
      parts.push({ text: `${formatTurnTokens(before)} → ${formatTurnTokens(after)}` });
    } else if (before !== null) {
      parts.push({ text: strings.compactionBeforeInline(formatTurnTokens(before)) });
    } else if (item.totalTokens > 0) {
      parts.push({ text: formatTurnTokens(item.totalTokens) });
    }

    if (item.modelTimeSec > 0) {
      parts.push({ text: formatTurnDuration(item.modelTimeSec, isZh) });
    }

    if (item.estimatedCostUsd !== null) {
      const costStr = formatCompactCurrency(item.estimatedCostUsd, currency);
      if (costStr && costStr !== '--') {
        parts.push({ text: `≈${costStr}` });
      }
    }
  } else {
    if (item.totalTokens > 0) {
      parts.push({ text: formatTurnTokens(item.totalTokens) });
    } else if (item.errorCount > 0) {
      parts.push({ text: strings.errorBadge(item.errorCount), tone: 'err' });
    }

    if (item.cacheHitRate !== null) {
      const cacheWarn = isCacheLowWarn(item);
      parts.push({
        text: `${strings.inlineCachePrefix} ${formatTurnCachePct(item.cacheHitRate)}`,
        tone: cacheWarn ? 'warn' : undefined,
      });
    }

    if (item.avgTps !== null) {
      parts.push({ text: `${formatTurnTps(item.avgTps)} ${strings.tpsUnit}` });
    }

    if (item.estimatedCostUsd !== null) {
      const costStr = formatCompactCurrency(item.estimatedCostUsd, currency);
      if (costStr && costStr !== '--') {
        parts.push({ text: `≈${costStr}` });
      }
    }
  }

  if (parts.length === 0) {
    return { html: '', sig: '' };
  }

  const html = parts
    .map((part, idx) => {
      const sep = idx > 0 ? '<span class="agt-tm-sep" aria-hidden="true"></span>' : '';
      const toneAttr = part.tone ? ` data-tone="${part.tone}"` : '';
      return `${sep}<span class="agt-tm-item"${toneAttr}>${escHtml(part.text)}</span>`;
    })
    .join('');

  const sig = [
    item.turnKind ?? '',
    item.compactionCount ?? 0,
    item.compactionBeforeTokens ?? '',
    item.compactionAfterTokens ?? '',
    item.startStepIdx,
    item.endStepIdx,
    item.requestCount,
    item.totalTokens,
    item.outputTokens,
    item.cacheReadTokens,
    item.cacheWriteTokens,
    item.cacheDrop ? 1 : 0,
    item.avgTps ?? '',
    item.peakTps ?? '',
    item.avgTtftSec ?? '',
    item.modelTimeSec,
    item.toolTimeSec,
    item.estimatedCostUsd ?? '',
    item.longContext ? 1 : 0,
    item.errorCount,
    item.modelLabel,
    currency.code,
    currency.cnyRate,
  ].join('|');

  return { html, sig };
}

function buildTokenBreakdownHtml(item: TurnMetricsItem, s: TurnMetricsStrings): string {
  const pcts = computeTokenBreakdownPcts(item);
  const barSegments: string[] = [];
  if (pcts.cachePct > 0) {
    barSegments.push(`<span class="agt-tm-seg-cache" style="width:${pcts.cachePct.toFixed(2)}%"></span>`);
  }
  if (pcts.inputPct > 0) {
    barSegments.push(`<span class="agt-tm-seg-input" style="width:${pcts.inputPct.toFixed(2)}%"></span>`);
  }
  if (pcts.responsePct > 0) {
    barSegments.push(`<span class="agt-tm-seg-resp" style="width:${pcts.responsePct.toFixed(2)}%"></span>`);
  }
  if (pcts.thinkingPct > 0) {
    barSegments.push(`<span class="agt-tm-seg-think" style="width:${pcts.thinkingPct.toFixed(2)}%"></span>`);
  }
  if (barSegments.length === 0) return '';

  const cacheReadStr = formatTurnTokens(item.cacheReadTokens);
  const cacheWriteStr = item.cacheWriteTokens > 0 ? formatTurnTokens(item.cacheWriteTokens) : undefined;
  const inputStr = formatTurnTokens(item.inputTokens);
  const respStr = formatTurnTokens(item.responseOutputTokens);
  const thinkStr = formatTurnTokens(item.thinkingOutputTokens);

  return (
    `<div class="agt-tm-breakdown">` +
      `<div class="agt-tm-bar">${barSegments.join('')}</div>` +
      `<div class="agt-tm-legend">` +
        `<span class="agt-tm-leg"><i class="agt-tm-leg-dot is-cache"></i>${escHtml(s.legendCacheRead(cacheReadStr, cacheWriteStr))}</span>` +
        `<span class="agt-tm-leg"><i class="agt-tm-leg-dot is-input"></i>${escHtml(s.legendInput(inputStr))}</span>` +
        `<span class="agt-tm-leg"><i class="agt-tm-leg-dot is-resp"></i>${escHtml(s.legendResponse(respStr))}</span>` +
        (item.thinkingOutputTokens > 0
          ? `<span class="agt-tm-leg"><i class="agt-tm-leg-dot is-think"></i>${escHtml(s.legendThinking(thinkStr))}</span>`
          : '') +
      `</div>` +
    `</div>`
  );
}

function buildCompactionPopoverHtml(
  item: TurnMetricsItem,
  currency: ThemeConfig['currency'],
  locale: UiLocale,
  s: TurnMetricsStrings
): string {
  const isZh = locale === 'zh';
  const before =
    typeof item.compactionBeforeTokens === 'number' && item.compactionBeforeTokens > 0
      ? item.compactionBeforeTokens
      : null;
  const after =
    typeof item.compactionAfterTokens === 'number' && item.compactionAfterTokens > 0
      ? item.compactionAfterTokens
      : null;
  const savedTokens = before !== null && after !== null && before > after ? before - after : null;
  const savedPct = computeCompactionSavedPct(before, after);

  const badges: string[] = [];
  if (savedPct !== null) {
    badges.push(`<span class="agt-tm-badge" data-tone="ok">${escHtml(s.compactionFreedBadge(savedPct))}</span>`);
  } else {
    badges.push(`<span class="agt-tm-badge" data-tone="primary">${escHtml(s.compactionSummaryBadge)}</span>`);
  }
  if (item.longContext) {
    badges.push(`<span class="agt-tm-badge" data-tone="primary">${escHtml(s.longContextBadge)}</span>`);
  }
  if (item.errorCount > 0) {
    badges.push(`<span class="agt-tm-badge" data-tone="err">${escHtml(s.errorBadge(item.errorCount))}</span>`);
  }

  const totalTokStr = formatTurnTokens(item.totalTokens);
  const beforeValStr = before !== null ? formatTurnTokens(before) : totalTokStr;
  const beforeSubStr =
    item.outputTokens > 0
      ? s.compactionSummaryOutSub(formatTurnTokens(item.outputTokens))
      : s.compactionTotalSub(totalTokStr);

  const afterValStr = after !== null ? formatTurnTokens(after) : s.compactionPendingVal;
  const afterTone = after !== null ? (savedTokens !== null ? 'ok' : '') : 'muted';
  const afterSubStr =
    savedTokens !== null
      ? s.compactionFreedSub(formatTurnTokens(savedTokens))
      : s.compactionTotalSub(totalTokStr);

  const durStr = formatTurnDuration(item.modelTimeSec, isZh);
  const cacheSubStr = s.compactionCacheHitSub(formatTurnCachePct(item.cacheHitRate));

  let costMain = '--';
  let costSub = s.costUnknownSub;
  if (item.estimatedCostUsd !== null) {
    const formatted = formatCompactCurrency(item.estimatedCostUsd, currency);
    if (formatted && formatted !== '--') {
      costMain = `≈${formatted}`;
      costSub = item.longContext ? s.costLongCtxSub : s.compactionCostSub;
    }
  }

  const breakdownHtml = buildTokenBreakdownHtml(item, s);
  const modelsNote =
    item.models && item.models.length > 1
      ? `<div class="agt-tm-models">${escHtml(s.modelsUsedPrefix)}${escHtml(item.models.join(' / '))}</div>`
      : '';

  const footerLeftHtml =
    savedTokens !== null && savedPct !== null
      ? `<span>${escHtml(s.compactionFootFreed(formatTurnTokens(savedTokens), savedPct))}</span>`
      : after === null
        ? `<span>${escHtml(s.compactionFootPending)}</span>`
        : '';
  const footerRightHtml =
    item.totalTokens > 0
      ? `<span class="agt-tm-peak">${escHtml(s.compactionFootTotal(totalTokStr))}</span>`
      : '';
  const footerHtml =
    footerLeftHtml || footerRightHtml
      ? `<div class="agt-tm-foot">${footerLeftHtml}${footerRightHtml}</div>`
      : '';

  return (
    `<div class="agt-tm-head">` +
      `<div class="agt-tm-head-left">` +
        `<span class="agt-tm-title">${escHtml(s.compactionTitle)}</span>` +
        (item.modelLabel ? `<span class="agt-tm-model">${escHtml(item.modelLabel)}</span>` : '') +
      `</div>` +
      `<div class="agt-tm-badges">${badges.join('')}</div>` +
    `</div>` +
    `<div class="agt-tm-kpis">` +
      `<div class="agt-tm-kpi">` +
        `<div class="agt-tm-kpi-lbl">${escHtml(s.kpiCompactionBefore)}</div>` +
        `<div class="agt-tm-kpi-val">${escHtml(beforeValStr)}</div>` +
        `<div class="agt-tm-kpi-sub">${escHtml(beforeSubStr)}</div>` +
      `</div>` +
      `<div class="agt-tm-kpi">` +
        `<div class="agt-tm-kpi-lbl">${escHtml(s.kpiCompactionAfter)}</div>` +
        `<div class="agt-tm-kpi-val"${afterTone ? ` data-tone="${afterTone}"` : ''}>${escHtml(afterValStr)}</div>` +
        `<div class="agt-tm-kpi-sub">${escHtml(afterSubStr)}</div>` +
      `</div>` +
      `<div class="agt-tm-kpi">` +
        `<div class="agt-tm-kpi-lbl">${escHtml(s.kpiCompactionDuration)}</div>` +
        `<div class="agt-tm-kpi-val">${escHtml(durStr)}</div>` +
        `<div class="agt-tm-kpi-sub">${escHtml(cacheSubStr)}</div>` +
      `</div>` +
      `<div class="agt-tm-kpi">` +
        `<div class="agt-tm-kpi-lbl">${escHtml(s.kpiCost)}</div>` +
        `<div class="agt-tm-kpi-val">${escHtml(costMain)}</div>` +
        `<div class="agt-tm-kpi-sub">${escHtml(costSub)}</div>` +
      `</div>` +
    `</div>` +
    breakdownHtml +
    modelsNote +
    footerHtml
  );
}

/**
 * Builds the rich hover/pinned detail popover HTML for a single conversation turn.
 */
export function buildTurnPopoverHtml(
  item: TurnMetricsItem,
  currency: ThemeConfig['currency'],
  locale: UiLocale
): string {
  const s = getTurnMetricsStrings(locale);
  if (item.turnKind === 'compaction') {
    return buildCompactionPopoverHtml(item, currency, locale, s);
  }

  const isZh = locale === 'zh';
  const cacheWarn = isCacheLowWarn(item);
  const cacheTone = item.cacheHitRate === null ? '' : cacheWarn ? 'warn' : 'ok';
  const midTurnCompactions = item.compactionCount ?? 0;

  const badges: string[] = [];
  if (midTurnCompactions > 0) {
    badges.push(
      `<span class="agt-tm-badge" data-tone="primary">${escHtml(s.midTurnCompactedBadge(midTurnCompactions))}</span>`
    );
  }
  if (item.longContext) {
    badges.push(`<span class="agt-tm-badge" data-tone="primary">${escHtml(s.longContextBadge)}</span>`);
  }
  if (item.cacheDrop) {
    badges.push(`<span class="agt-tm-badge" data-tone="warn">${escHtml(s.cacheDropBadge)}</span>`);
  }
  if (item.errorCount > 0) {
    badges.push(`<span class="agt-tm-badge" data-tone="err">${escHtml(s.errorBadge(item.errorCount))}</span>`);
  }
  if (item.requestCount > 0) {
    badges.push(`<span class="agt-tm-badge">${escHtml(s.requestsBadge(item.requestCount))}</span>`);
  }

  const totalTokStr = formatTurnTokens(item.totalTokens);
  const outTokStr = formatTurnTokens(item.outputTokens);
  const cachePctStr = formatTurnCachePct(item.cacheHitRate);
  const cacheReadStr = formatTurnTokens(item.cacheReadTokens);

  const avgTpsStr = formatTurnTps(item.avgTps);
  const ttftStr = formatTurnDuration(item.avgTtftSec, isZh);

  let costMain = '--';
  let costSub = s.costUnknownSub;
  if (item.estimatedCostUsd !== null) {
    const formatted = formatCompactCurrency(item.estimatedCostUsd, currency);
    if (formatted && formatted !== '--') {
      costMain = `≈${formatted}`;
      if (item.longContext) {
        costSub = s.costLongCtxSub;
      } else if (item.requestCount <= 1) {
        costSub = s.costSingleSub;
      } else {
        const avgPerReq = formatCompactCurrency(item.estimatedCostUsd / item.requestCount, currency);
        costSub = s.costAvgSub(avgPerReq);
      }
    }
  }

  const breakdownHtml = buildTokenBreakdownHtml(item, s);

  const totalSec = item.modelTimeSec + item.toolTimeSec;
  const totalDurStr = formatTurnDuration(totalSec, isZh);
  const modelDurStr = formatTurnDuration(item.modelTimeSec, isZh);
  const toolDurStr = item.toolTimeSec > 0 ? formatTurnDuration(item.toolTimeSec, isZh) : null;
  const peakTpsStr = item.peakTps !== null ? formatTurnTps(item.peakTps) : '';

  const modelsNote =
    item.models && item.models.length > 1
      ? `<div class="agt-tm-models">${escHtml(s.modelsUsedPrefix)}${escHtml(item.models.join(' / '))}</div>`
      : '';

  let compactionNoteHtml = '';
  if (midTurnCompactions > 0) {
    const beforeStr =
      typeof item.compactionBeforeTokens === 'number' && item.compactionBeforeTokens > 0
        ? formatTurnTokens(item.compactionBeforeTokens)
        : null;
    const afterStr =
      typeof item.compactionAfterTokens === 'number' && item.compactionAfterTokens > 0
        ? formatTurnTokens(item.compactionAfterTokens)
        : null;
    const savedPct = computeCompactionSavedPct(item.compactionBeforeTokens, item.compactionAfterTokens);
    compactionNoteHtml = `<div class="agt-tm-note">${escHtml(
      s.midTurnCompactionNote(midTurnCompactions, beforeStr, afterStr, savedPct)
    )}</div>`;
  }

  const warnings: string[] = [];
  if (item.cacheDrop) {
    const recomputed = formatTurnTokens(item.cacheDropInputTokens || item.inputTokens);
    warnings.push(`<div class="agt-tm-warn" data-tone="warn">${escHtml(s.cacheDropWarning(recomputed))}</div>`);
  }
  if (item.errorCount > 0) {
    warnings.push(`<div class="agt-tm-warn" data-tone="err">${escHtml(s.errorWarning(item.errorCount))}</div>`);
  }

  const speedValHtml =
    avgTpsStr !== '--'
      ? `${escHtml(avgTpsStr)} <span class="agt-tm-unit">${escHtml(s.tpsUnitShort)}</span>`
      : '--';

  const modelToolWrapped = isZh
    ? `（${escHtml(s.footerModelTool(modelDurStr, toolDurStr))}）`
    : ` (${escHtml(s.footerModelTool(modelDurStr, toolDurStr))})`;
  const footerLeftHtml =
    totalSec > 0
      ? `<span>${escHtml(s.footerTotalDur)} <strong>${escHtml(totalDurStr)}</strong>${modelToolWrapped}</span>`
      : '';
  const footerRightHtml = peakTpsStr
    ? `<span class="agt-tm-peak">${escHtml(s.footerPeakTps(peakTpsStr))}</span>`
    : '';
  const footerHtml =
    footerLeftHtml || footerRightHtml
      ? `<div class="agt-tm-foot">${footerLeftHtml}${footerRightHtml}</div>`
      : '';

  return (
    `<div class="agt-tm-head">` +
      `<div class="agt-tm-head-left">` +
        `<span class="agt-tm-title">${escHtml(s.cardTitle)}</span>` +
        (item.modelLabel ? `<span class="agt-tm-model">${escHtml(item.modelLabel)}</span>` : '') +
      `</div>` +
      `<div class="agt-tm-badges">${badges.join('')}</div>` +
    `</div>` +
    `<div class="agt-tm-kpis">` +
      `<div class="agt-tm-kpi">` +
        `<div class="agt-tm-kpi-lbl">${escHtml(s.kpiTotalTokens)}</div>` +
        `<div class="agt-tm-kpi-val">${escHtml(totalTokStr)}</div>` +
        `<div class="agt-tm-kpi-sub">${escHtml(s.kpiOutputSub(outTokStr))}</div>` +
      `</div>` +
      `<div class="agt-tm-kpi">` +
        `<div class="agt-tm-kpi-lbl">${escHtml(s.kpiCacheHit)}</div>` +
        `<div class="agt-tm-kpi-val"${cacheTone ? ` data-tone="${cacheTone}"` : ''}>${escHtml(cachePctStr)}</div>` +
        `<div class="agt-tm-kpi-sub">${escHtml(s.kpiCacheReadSub(cacheReadStr))}</div>` +
      `</div>` +
      `<div class="agt-tm-kpi">` +
        `<div class="agt-tm-kpi-lbl">${escHtml(s.kpiSpeed)}</div>` +
        `<div class="agt-tm-kpi-val">${speedValHtml}</div>` +
        `<div class="agt-tm-kpi-sub">${escHtml(s.kpiTtftSub(ttftStr))}</div>` +
      `</div>` +
      `<div class="agt-tm-kpi">` +
        `<div class="agt-tm-kpi-lbl">${escHtml(s.kpiCost)}</div>` +
        `<div class="agt-tm-kpi-val">${escHtml(costMain)}</div>` +
        `<div class="agt-tm-kpi-sub">${escHtml(costSub)}</div>` +
      `</div>` +
    `</div>` +
    breakdownHtml +
    modelsNote +
    footerHtml +
    compactionNoteHtml +
    warnings.join('')
  );
}

function positionPopover(
  triggerEl: HTMLElement,
  popEl: HTMLElement,
  lockPlacement = false
): { placementChanged: boolean; top: number; left: number } | null {
  if (typeof triggerEl.getBoundingClientRect !== 'function') return null;
  const r = triggerEl.getBoundingClientRect();
  if (r.width <= 0 && r.height <= 0) return null;

  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;
  const cardW = popEl.offsetWidth || Math.min(428, vw - 24);
  const cardH = popEl.offsetHeight || 216;
  const gap = 8;

  const left = Math.max(12, Math.min(vw - cardW - 12, Math.round(r.left)));
  const prevPlacement = popEl.getAttribute('data-placement');
  const spaceBelow = vh - r.bottom - 12;
  const spaceAbove = r.top - 12;
  const placeTop =
    lockPlacement && (prevPlacement === 'top' || prevPlacement === 'bottom')
      ? prevPlacement === 'top'
      : spaceBelow < cardH + gap && spaceAbove > spaceBelow;
  const top = placeTop
    ? Math.max(12, Math.round(r.top - gap - cardH))
    : Math.max(12, Math.min(vh - cardH - 12, Math.round(r.bottom + gap)));

  const nextPlacement = placeTop ? 'top' : 'bottom';

  popEl.style.left = `${left}px`;
  popEl.style.top = `${top}px`;
  popEl.setAttribute('data-placement', nextPlacement);
  return { placementChanged: prevPlacement !== nextPlacement, top: r.top, left: r.left };
}

function scheduleAnimFrame(fn: () => void): number {
  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    return window.requestAnimationFrame(fn);
  }
  fn();
  return 0;
}

function cancelAnimFrame(id: number): void {
  if (id && typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
    window.cancelAnimationFrame(id);
  }
}

function containsNode(root: Node | null, target: unknown): boolean {
  if (!root || !target) return false;
  let cur = target as { parentNode?: unknown } | null;
  while (cur) {
    if (cur === root) return true;
    cur = (cur.parentNode ?? null) as typeof cur;
  }
  return false;
}

/**
 * Mounts inline per-turn usage metrics and hover/click-to-pin detail cards onto Antigravity's
 * assistant response toolbars (`[data-testid="cascade-system-message-toolbar"]`).
 */
export function mountTurnMetrics(
  config: ThemeConfig,
  opts: MountTurnMetricsOptions = {}
): () => void {
  if (!config.turnMetrics?.enabled || typeof document === 'undefined') {
    return () => {};
  }

  const locale: UiLocale = config.i18n.enabled ? 'zh' : 'en';
  const strings = getTurnMetricsStrings(locale);
  const fetchTurnsFn =
    opts.fetchTurns ?? ((cascadeId: string) => callDaemon('telemetry.getTurns', { cascadeId }, 5_000));
  const isRpcAvailableFn = opts.isRpcAvailable ?? isDaemonRpcAvailable;
  const findStoreFn = opts.findStore ?? findHostReduxStore;
  const resolveCascadeIdFn = opts.resolveCascadeId ?? findCascadeIdFromElement;

  let disposed = false;
  let hostStore: HostReduxStore | null = null;
  let unsubStore: (() => void) | null = null;
  let storeBootTimer: ReturnType<typeof setTimeout> | null = null;
  let storeBootAttempts = 0;
  let syncTimer: ReturnType<typeof setTimeout> | null = null;
  let postFinishTimer: ReturnType<typeof setTimeout> | null = null;
  let scrollRaf = 0;

  const turnsCache = new Map<string, CacheEntry>();
  const fiberMetaCache = new WeakMap<HTMLElement, ToolbarFiberMeta>();
  const slotByToolbar = new WeakMap<HTMLElement, RenderedSlot>();
  const slotByTrigger = new WeakMap<HTMLElement, RenderedSlot>();
  const mountedHosts = new Set<HTMLElement>();

  let popEl: HTMLDivElement | null = null;
  let popOpen = false;
  let globalListenersBound = false;
  let activeTrigger: HTMLSpanElement | null = null;
  let activePinned = false;
  let activeSig = '';
  let anchorTop = 0;
  let anchorLeft = 0;

  const isStale = (): boolean =>
    disposed || (opts.generation !== undefined && globalThis.__AGT_GEN__ !== opts.generation);

  const clearOpenRafs = () => {
    if (scrollRaf) {
      cancelAnimFrame(scrollRaf);
      scrollRaf = 0;
    }
  };

  const hover = createTurnMetricsHoverController({
    getActiveTrigger: () => activeTrigger,
    getCardEl: () => popEl,
    getPlacement: () => (popEl?.getAttribute('data-placement') === 'top' ? 'top' : 'bottom'),
    isDisposed: isStale,
    isPinned: () => activePinned,
    isOpen: () => popOpen,
    openFor: (triggerEl) => openPopoverFor(triggerEl, false),
    close: () => closePopover(),
  });

  const onDocMouseDown = (ev: MouseEvent) => {
    if (!popEl || !popOpen) return;
    if (containsNode(popEl, ev.target) || (activeTrigger && containsNode(activeTrigger, ev.target))) {
      return;
    }
    closePopover();
  };

  const onDocKeyDown = (ev: KeyboardEvent) => {
    if (ev.key === 'Escape' && popEl && popOpen) {
      closePopover();
    }
  };

  const onWindowScrollOrResize = (ev?: Event) => {
    if (!popEl || !popOpen || !activeTrigger) return;
    if (!activeTrigger.isConnected) {
      closePopover();
      return;
    }
    if (ev?.type === 'scroll') {
      const scrollTarget = ev.target;
      if (containsNode(popEl, scrollTarget)) return;
      const isRootTarget =
        scrollTarget === window ||
        scrollTarget === document ||
        scrollTarget === document.documentElement ||
        scrollTarget === document.body;
      if (scrollTarget && !isRootTarget && !containsNode(scrollTarget as Node, activeTrigger)) {
        // Ignore scrolls in unrelated panes (overview progress, terminal, sidebar, background tabs).
        return;
      }
      if (typeof activeTrigger.getBoundingClientRect === 'function') {
        const cur = activeTrigger.getBoundingClientRect();
        if (Math.abs(cur.top - anchorTop) < 2 && Math.abs(cur.left - anchorLeft) < 2) {
          return;
        }
      }
    }
    if (!activePinned) {
      closePopover();
      return;
    }
    if (scrollRaf) return;
    scrollRaf = scheduleAnimFrame(() => {
      scrollRaf = 0;
      if (!popEl || !popOpen || !activeTrigger || !activeTrigger.isConnected) return;
      const r = activeTrigger.getBoundingClientRect();
      if (r.bottom < 0 || r.top > (window.innerHeight || 800)) {
        closePopover();
        return;
      }
      const pos = positionPopover(activeTrigger, popEl);
      if (pos) {
        anchorTop = pos.top;
        anchorLeft = pos.left;
      }
    });
  };

  const bindGlobalPopoverListeners = () => {
    if (globalListenersBound) return;
    globalListenersBound = true;
    document.addEventListener('mousedown', onDocMouseDown, true);
    document.addEventListener('keydown', onDocKeyDown, true);
    window.addEventListener('scroll', onWindowScrollOrResize, { capture: true, passive: true });
    window.addEventListener('resize', onWindowScrollOrResize, { passive: true });
  };

  const unbindGlobalPopoverListeners = () => {
    if (!globalListenersBound) return;
    globalListenersBound = false;
    document.removeEventListener('mousedown', onDocMouseDown, true);
    document.removeEventListener('keydown', onDocKeyDown, true);
    window.removeEventListener('scroll', onWindowScrollOrResize, true);
    window.removeEventListener('resize', onWindowScrollOrResize);
  };

  const ensurePopoverEl = (): HTMLDivElement => {
    if (popEl && popEl.isConnected) return popEl;
    const existing = document.getElementById(TURN_METRICS_POPOVER_ID);
    if (existing && existing !== popEl) existing.remove();

    const el = document.createElement('div');
    el.id = TURN_METRICS_POPOVER_ID;
    el.className = 'agt-tm-popover';
    el.setAttribute('data-agt-i18n-ignore', 'true');
    el.setAttribute('data-placement', 'bottom');
    el.setAttribute('data-open', 'false');
    el.setAttribute('aria-hidden', 'true');
    el.setAttribute('inert', '');
    el.addEventListener('mouseenter', hover.onCardEnter);
    el.addEventListener('mouseleave', hover.onCardLeave);
    document.body?.appendChild(el);
    popEl = el;
    return el;
  };

  const closePopover = () => {
    hover.clearAll();
    clearOpenRafs();
    unbindGlobalPopoverListeners();
    if (activeTrigger) {
      activeTrigger.setAttribute('aria-expanded', 'false');
      activeTrigger.removeAttribute('data-open');
      activeTrigger = null;
    }
    popOpen = false;
    activePinned = false;
    if (popEl) {
      popEl.setAttribute('data-open', 'false');
      popEl.setAttribute('aria-hidden', 'true');
      popEl.removeAttribute('role');
      popEl.removeAttribute('aria-label');
      popEl.removeAttribute('data-pinned');
      popEl.setAttribute('inert', '');
    }
  };

  const openPopoverFor = (triggerEl: HTMLSpanElement, pinned: boolean) => {
    if (isStale() || !triggerEl.isConnected) return;
    const slot = slotByTrigger.get(triggerEl);
    if (!slot) return;

    hover.clearAll();
    clearOpenRafs();
    if (activeTrigger && activeTrigger !== triggerEl) {
      activeTrigger.setAttribute('aria-expanded', 'false');
      activeTrigger.removeAttribute('data-open');
    }

    const wasMounted = Boolean(popEl && popEl.isConnected);
    const card = ensurePopoverEl();
    const wasOpen = popOpen;
    if (!wasOpen) {
      notifyOverlayOpen('hover-card');
    }

    activeTrigger = triggerEl;
    activePinned = pinned;
    popOpen = true;
    triggerEl.setAttribute('aria-expanded', 'true');
    triggerEl.setAttribute('data-open', 'true');

    if (activeSig !== slot.sig) {
      card.innerHTML = buildTurnPopoverHtml(slot.item, config.currency, locale);
      activeSig = slot.sig;
    }

    const pos = positionPopover(triggerEl, card);
    if (pos) {
      anchorTop = pos.top;
      anchorLeft = pos.left;
    }
    if (!wasOpen && (!wasMounted || Boolean(pos?.placementChanged))) {
      // Commit starting translateY(±8px) opacity:0 state before flipping data-open="true" (matches toolbar card).
      void card.offsetWidth;
    }

    card.removeAttribute('inert');
    card.setAttribute('role', 'dialog');
    card.setAttribute(
      'aria-label',
      slot.item.turnKind === 'compaction' ? strings.compactionTitle : strings.cardTitle
    );
    card.setAttribute('aria-hidden', 'false');
    card.setAttribute('data-pinned', pinned ? 'true' : 'false');
    card.setAttribute('data-open', 'true');
    bindGlobalPopoverListeners();
  };

  const touchCache = (cid: string, entry: CacheEntry) => {
    turnsCache.delete(cid);
    turnsCache.set(cid, entry);
    if (turnsCache.size > MAX_CACHE_ENTRIES) {
      const oldest = turnsCache.keys().next().value;
      if (oldest !== undefined) turnsCache.delete(oldest);
    }
  };

  const requestTurnsFetch = (
    cascadeId: string,
    live: { isRunning: boolean; stepCount: number; lastModifiedMs: number | null },
    expectedMaxStepIdx: number,
    force = false
  ) => {
    if (isStale() || !cascadeId || !isRpcAvailableFn()) return;
    const nowMs = Date.now();
    const existing = turnsCache.get(cascadeId);
    if (existing?.inFlight) return;

    const metaChanged = Boolean(
      existing &&
        (existing.stepCount !== live.stepCount ||
          existing.lastModifiedMs !== live.lastModifiedMs ||
          (existing.wasRunning && !live.isRunning))
    );
    const justFinished = Boolean(existing && existing.wasRunning && !live.isRunning);

    if (existing && !force) {
      const elapsed = nowMs - existing.fetchedAtMs;
      const ttl = existing.lastFetchOk
        ? live.isRunning
          ? RUNNING_CACHE_TTL_MS
          : IDLE_CACHE_TTL_MS
        : FAILED_RETRY_GAP_MS;
      if (!metaChanged && elapsed < ttl) return;
      if (metaChanged && !justFinished && elapsed < MIN_REFETCH_GAP_MS) return;
    }

    const entry: CacheEntry = existing ?? {
      snapshot: null,
      fetchedAtMs: 0,
      stepCount: live.stepCount,
      lastModifiedMs: live.lastModifiedMs,
      wasRunning: live.isRunning,
      lastFetchOk: false,
      staleRetries: 0,
      inFlight: null,
    };

    const reqStepCount = live.stepCount;
    const reqLastMod = live.lastModifiedMs;
    const reqRunning = live.isRunning;

    const task = fetchTurnsFn(cascadeId)
      .then((res) => {
        if (isStale()) return;
        entry.inFlight = null;
        entry.fetchedAtMs = Date.now();
        entry.stepCount = reqStepCount;
        entry.lastModifiedMs = reqLastMod;
        entry.wasRunning = reqRunning;
        if (res && res.ok && res.snapshot) {
          entry.snapshot = res.snapshot;
          const snapTurns = res.snapshot.turns;
          const snapMaxStep =
            snapTurns.length > 0 ? snapTurns[snapTurns.length - 1]!.endStepIdx : -1;
          const behindDom = expectedMaxStepIdx >= 0 && snapMaxStep < expectedMaxStepIdx;
          if (behindDom && entry.staleRetries < MAX_STALE_SQL_RETRIES) {
            entry.staleRetries += 1;
            entry.lastFetchOk = false;
            if (postFinishTimer === null) {
              postFinishTimer = setTimeout(() => {
                postFinishTimer = null;
                if (isStale()) return;
                scheduleSync(0);
              }, POST_FINISH_RECHECK_MS);
            }
          } else {
            entry.staleRetries = 0;
            entry.lastFetchOk = true;
          }
        } else {
          entry.lastFetchOk = false;
        }
        touchCache(cascadeId, entry);
        scheduleSync(0);
      })
      .catch(() => {
        if (isStale()) return;
        entry.inFlight = null;
        entry.fetchedAtMs = Date.now();
        entry.wasRunning = reqRunning;
        entry.lastFetchOk = false;
        touchCache(cascadeId, entry);
      });

    entry.inFlight = task;
    touchCache(cascadeId, entry);

    if (justFinished && postFinishTimer === null) {
      postFinishTimer = setTimeout(() => {
        postFinishTimer = null;
        if (isStale()) return;
        const latestLive = readLiveSummaryMeta(hostStore, cascadeId);
        requestTurnsFetch(cascadeId, latestLive, expectedMaxStepIdx, true);
      }, POST_FINISH_RECHECK_MS);
    }
  };

  const removeHostForToolbar = (toolbarEl: HTMLElement) => {
    const slot = slotByToolbar.get(toolbarEl);
    if (!slot) return;
    if (activeTrigger === slot.triggerEl) {
      closePopover();
    }
    mountedHosts.delete(slot.hostEl);
    slot.hostEl.remove();
    slotByToolbar.delete(toolbarEl);
  };

  const renderToolbarSlot = (
    toolbarEl: HTMLElement,
    cascadeId: string,
    item: TurnMetricsItem
  ) => {
    const { html, sig } = buildInlineMetricsHtml(item, config.currency, strings, locale);
    if (!html) {
      removeHostForToolbar(toolbarEl);
      return;
    }

    const triggerLabel =
      item.turnKind === 'compaction' ? strings.compactionTriggerAriaLabel : strings.triggerAriaLabel;
    const actionRow = findToolbarActionRow(toolbarEl);
    const existing = slotByToolbar.get(toolbarEl);
    if (existing && existing.hostEl.isConnected && existing.hostEl.parentElement === actionRow) {
      existing.item = item;
      existing.cascadeId = cascadeId;
      if (existing.sig !== sig) {
        existing.sig = sig;
        existing.triggerEl.setAttribute('aria-label', triggerLabel);
        existing.triggerEl.innerHTML = html;
        if (activeTrigger === existing.triggerEl && popEl && popOpen) {
          popEl.setAttribute(
            'aria-label',
            item.turnKind === 'compaction' ? strings.compactionTitle : strings.cardTitle
          );
          popEl.innerHTML = buildTurnPopoverHtml(item, config.currency, locale);
          activeSig = sig;
          scheduleAnimFrame(() => {
            if (popEl && popOpen && activeTrigger === existing.triggerEl) {
              const pos = positionPopover(existing.triggerEl, popEl, true);
              if (pos) {
                anchorTop = pos.top;
                anchorLeft = pos.left;
              }
            }
          });
        }
      }
      return;
    }

    if (existing) {
      mountedHosts.delete(existing.hostEl);
      existing.hostEl.remove();
    }

    // Remove any orphaned stale host left behind inside actionRow (e.g. after hot reload).
    const staleHost = actionRow.querySelector<HTMLElement>(`.${TURN_METRICS_INLINE_CLASS}`);
    if (staleHost) {
      mountedHosts.delete(staleHost);
      staleHost.remove();
    }

    const hostEl = document.createElement('span');
    hostEl.className = `${TURN_METRICS_INLINE_CLASS} text-muted-foreground`;
    hostEl.setAttribute('data-agt-i18n-ignore', 'true');

    const vline = document.createElement('span');
    vline.className = 'agt-tm-vline';
    vline.setAttribute('aria-hidden', 'true');

    const triggerEl = document.createElement('span');
    triggerEl.className = `${TURN_METRICS_TRIGGER_CLASS} text-sm text-muted-foreground select-none`;
    triggerEl.setAttribute('role', 'button');
    triggerEl.setAttribute('tabindex', '0');
    triggerEl.setAttribute('aria-expanded', 'false');
    triggerEl.setAttribute('aria-label', triggerLabel);
    triggerEl.innerHTML = html;

    triggerEl.addEventListener('mouseenter', () => hover.onTriggerEnter(triggerEl));
    triggerEl.addEventListener('mouseleave', (ev) => hover.onTriggerLeave(triggerEl, ev));
    triggerEl.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (activeTrigger === triggerEl && activePinned && popOpen) {
        closePopover();
      } else {
        openPopoverFor(triggerEl, true);
      }
    });
    triggerEl.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        ev.stopPropagation();
        if (activeTrigger === triggerEl && activePinned && popOpen) {
          closePopover();
        } else {
          openPopoverFor(triggerEl, true);
        }
      } else if (ev.key === 'Escape' && activeTrigger === triggerEl) {
        ev.stopPropagation();
        closePopover();
      }
    });

    hostEl.append(vline, triggerEl);
    actionRow.appendChild(hostEl);
    mountedHosts.add(hostEl);

    const slot: RenderedSlot = { hostEl, triggerEl, sig, item, cascadeId };
    slotByToolbar.set(toolbarEl, slot);
    slotByTrigger.set(triggerEl, slot);
  };

  const syncAllToolbars = () => {
    if (isStale()) return;
    if (typeof document.hidden === 'boolean' && document.hidden) return;

    // Clean up disconnected mounted hosts from virtualized turns.
    for (const h of Array.from(mountedHosts)) {
      if (!h.isConnected) {
        mountedHosts.delete(h);
      }
    }
    if (activeTrigger && !activeTrigger.isConnected) {
      closePopover();
    }

    const toolbars = document.querySelectorAll<HTMLElement>(TOOLBAR_SELECTOR);
    if (toolbars.length === 0) return;

    const seenCascadeIds = new Map<string, number>();

    for (let i = 0; i < toolbars.length; i += 1) {
      const toolbarEl = toolbars[i]!;
      if (!toolbarEl.isConnected) continue;

      let meta = fiberMetaCache.get(toolbarEl);
      if (!meta || meta.isLatest) {
        meta = readToolbarFiberMeta(toolbarEl, resolveCascadeIdFn);
        if (!meta.isLatest && meta.cascadeId && meta.bounds.maxStepIdx !== null) {
          fiberMetaCache.set(toolbarEl, meta);
        }
      }
      if (!meta.cascadeId) continue;

      const cid = meta.cascadeId;
      const prevMax = seenCascadeIds.get(cid) ?? -1;
      if (meta.bounds.maxStepIdx !== null && meta.bounds.maxStepIdx > prevMax) {
        seenCascadeIds.set(cid, meta.bounds.maxStepIdx);
      } else if (!seenCascadeIds.has(cid)) {
        seenCascadeIds.set(cid, prevMax);
      }

      const cached = turnsCache.get(cid);
      const turns = cached?.snapshot?.turns ?? null;
      let matched = turns ? matchTurnMetrics(turns, meta.bounds) : null;
      if (!matched && meta.steps) {
        matched = buildTurnMetricsFromMemorySteps(meta.steps);
      }

      if (matched) {
        renderToolbarSlot(toolbarEl, cid, matched);
      } else {
        removeHostForToolbar(toolbarEl);
      }
    }

    for (const [cid, maxDomStepIdx] of seenCascadeIds.entries()) {
      const live = readLiveSummaryMeta(hostStore, cid);
      const cached = turnsCache.get(cid);
      const cachedTurns = cached?.snapshot?.turns;
      const cachedMaxStep =
        cachedTurns && cachedTurns.length > 0
          ? cachedTurns[cachedTurns.length - 1]!.endStepIdx
          : -1;
      const needsNewTurnFetch =
        maxDomStepIdx >= 0 &&
        cached &&
        !cached.inFlight &&
        maxDomStepIdx > cachedMaxStep &&
        cached.staleRetries < MAX_STALE_SQL_RETRIES;
      const forceGapOk = Boolean(
        needsNewTurnFetch && Date.now() - cached!.fetchedAtMs >= MIN_REFETCH_GAP_MS
      );
      requestTurnsFetch(cid, live, maxDomStepIdx, forceGapOk);
    }
  };

  const scheduleSync = (delayMs = DOM_SYNC_DEBOUNCE_MS) => {
    if (isStale()) return;
    if (syncTimer !== null) {
      if (delayMs > 0) return;
      clearTimeout(syncTimer);
    }
    syncTimer = setTimeout(() => {
      syncTimer = null;
      syncAllToolbars();
    }, delayMs);
  };

  const attachHostStore = () => {
    if (isStale() || hostStore) return;
    const found = findStoreFn();
    if (found) {
      hostStore = found;
      let lastSummariesRef: unknown = null;
      try {
        lastSummariesRef = found.getState()?.trajectorySummaries;
      } catch {
        // Ignore transient store read error.
      }
      unsubStore = found.subscribe(() => {
        if (isStale()) return;
        try {
          const nextSummaries = hostStore?.getState()?.trajectorySummaries;
          if (nextSummaries === lastSummariesRef) return;
          lastSummariesRef = nextSummaries;
          scheduleSync(120);
        } catch {
          // Ignore transient store errors.
        }
      });
      scheduleSync(0);
      return;
    }

    if (storeBootAttempts < MAX_STORE_BOOT_RETRIES) {
      storeBootAttempts += 1;
      storeBootTimer = setTimeout(() => {
        storeBootTimer = null;
        attachHostStore();
      }, STORE_BOOT_RETRY_MS);
    }
  };

  const unsubOverlay = registerOverlay('hover-card', closePopover);
  const unsubDom = subscribeBodyChildList(
    () => {
      scheduleSync();
    },
    { ignoreStreamingContent: true, ignoreFloatingAndSidebar: true }
  );

  const onVisibilityChange = () => {
    if (isStale()) return;
    if (!document.hidden) scheduleSync(100);
  };

  document.addEventListener('visibilitychange', onVisibilityChange);

  // Pre-mount closed popover portal so the very first hover animates immediately like toolbar card.
  ensurePopoverEl();
  attachHostStore();
  scheduleSync(0);

  return () => {
    disposed = true;
    hover.clearAll();
    clearOpenRafs();
    if (syncTimer !== null) {
      clearTimeout(syncTimer);
      syncTimer = null;
    }
    if (postFinishTimer !== null) {
      clearTimeout(postFinishTimer);
      postFinishTimer = null;
    }
    if (storeBootTimer !== null) {
      clearTimeout(storeBootTimer);
      storeBootTimer = null;
    }
    unsubOverlay();
    unsubDom();
    if (unsubStore) {
      try {
        unsubStore();
      } catch {
        // Ignore store unsubscribe errors.
      }
      unsubStore = null;
    }
    document.removeEventListener('visibilitychange', onVisibilityChange);
    closePopover();
    if (popEl) {
      popEl.remove();
      popEl = null;
    }
    for (const h of Array.from(mountedHosts)) {
      h.remove();
    }
    mountedHosts.clear();
    turnsCache.clear();
  };
}
