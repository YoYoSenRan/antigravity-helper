import type { ThemeConfig } from '../../../shared/core/config.ts';
import {
  extractSubagentRowStatsFromState,
  extractSubagentRowStatsFromTelemetry,
  type SubagentRowStats,
} from '../../../shared/features/subagents.ts';
import type { ConversationTelemetrySnapshot } from '../../../shared/features/telemetry.ts';
import {
  findAgentStateManager,
  SELECTORS,
  type AgentStateManager,
  type AgentStateProvider,
} from '../../host/adapter.ts';
import { subscribeBodyChildList } from '../../host/dom-bus.ts';
import { callDaemon, isDaemonRpcAvailable } from '../../host/rpc.ts';

export const SUBAGENT_META_ATTR = 'data-agt-sub-meta';
export const SUBAGENT_TOOLTIP_ID = 'agt-sub-tooltip';

const SUBAGENT_NODE_SELECTOR = '[data-testid="subagent-node"][data-cascade-id]';
const TELEMETRY_CACHE_TTL_MS = 15_000;
const TOOLTIP_MARGIN_PX = 8;

export interface MountOverviewSubagentsOptions {
  generation?: number;
  findPanel?: () => HTMLElement | null;
  resolveProvider?: (cascadeId: string) => AgentStateProvider | null;
  fetchTelemetry?: (cascadeId: string) => Promise<ConversationTelemetrySnapshot | null>;
}

interface TelemetryCacheEntry {
  stats: SubagentRowStats | null;
  fetchedAt: number;
}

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

function findRowLabelEl(row: HTMLElement): HTMLElement | null {
  const candidates = row.querySelectorAll<HTMLElement>('span');
  for (let i = 0; i < candidates.length; i += 1) {
    const span = candidates[i];
    if (span.closest(`[${SUBAGENT_META_ATTR}]`)) continue;
    if (span.getAttribute('data-testid') === 'subagent-expand') continue;
    if (span.classList.contains('truncate')) return span;
  }
  return null;
}

function getOrCreateMetaEl(row: HTMLElement): {
  wrap: HTMLSpanElement;
  pctEl: HTMLSpanElement;
  modelEl: HTMLSpanElement;
} {
  const existing = row.querySelector<HTMLSpanElement>(`:scope > [${SUBAGENT_META_ATTR}]`);
  if (existing) {
    const pctEl = existing.querySelector<HTMLSpanElement>('.agt-sub-pct')!;
    const modelEl = existing.querySelector<HTMLSpanElement>('.agt-sub-model')!;
    return { wrap: existing, pctEl, modelEl };
  }

  const wrap = document.createElement('span');
  wrap.className = 'agt-sub-meta';
  wrap.setAttribute(SUBAGENT_META_ATTR, '1');
  wrap.setAttribute('data-agt-i18n-ignore', 'true');

  const pctEl = document.createElement('span');
  pctEl.className = 'agt-sub-pct';

  const modelEl = document.createElement('span');
  modelEl.className = 'agt-sub-model';

  wrap.append(pctEl, modelEl);

  const hoverActions = row.querySelector<HTMLElement>(':scope > .agy-hover-actions');
  if (hoverActions) {
    row.insertBefore(wrap, hoverActions);
  } else {
    row.appendChild(wrap);
  }
  return { wrap, pctEl, modelEl };
}

function applyStatsToRow(row: HTMLElement, stats: SubagentRowStats | null): void {
  const existing = row.querySelector<HTMLSpanElement>(`:scope > [${SUBAGENT_META_ATTR}]`);
  if (!stats || (!stats.contextPctText && !stats.modelBadge)) {
    existing?.remove();
    return;
  }

  const { pctEl, modelEl } = getOrCreateMetaEl(row);
  if (stats.contextPctText) {
    if (pctEl.hidden) pctEl.hidden = false;
    if (pctEl.textContent !== stats.contextPctText) pctEl.textContent = stats.contextPctText;
    if (pctEl.getAttribute('data-level') !== stats.contextLevel) {
      pctEl.setAttribute('data-level', stats.contextLevel);
    }
  } else if (!pctEl.hidden) {
    pctEl.hidden = true;
  }

  if (stats.modelBadge) {
    if (modelEl.hidden) modelEl.hidden = false;
    if (modelEl.textContent !== stats.modelBadge) modelEl.textContent = stats.modelBadge;
    if (stats.modelFull && modelEl.title !== stats.modelFull) {
      modelEl.title = stats.modelFull;
    }
  } else if (!modelEl.hidden) {
    modelEl.hidden = true;
  }
}

/**
 * Enhances Antigravity's native Overview Subagents rows with single-line context % + model badge
 * and an unclipped fixed tooltip displaying the full title when truncated.
 */
export function mountOverviewSubagents(
  _config: ThemeConfig,
  opts: MountOverviewSubagentsOptions = {}
): () => void {
  let disposed = false;
  let manager: AgentStateManager | null = null;
  let unsubBodyDom: (() => void) | null = null;
  let rafId: number | null = null;
  let syncScheduled = false;
  let isSyncing = false;
  let hoveredRow: HTMLElement | null = null;

  const providerSubs = new Map<string, { provider: AgentStateProvider; unsub: () => void }>();
  const telemetryCache = new Map<string, TelemetryCacheEntry>();
  const inflightTelemetry = new Set<string>();

  const tooltipEl = document.createElement('div');
  tooltipEl.id = SUBAGENT_TOOLTIP_ID;
  tooltipEl.className = 'agt-sub-tooltip';
  tooltipEl.setAttribute('role', 'tooltip');
  tooltipEl.setAttribute('data-open', 'false');
  tooltipEl.setAttribute('data-agt-i18n-ignore', 'true');

  const isStale = (): boolean =>
    disposed || (opts.generation !== undefined && globalThis.__AGT_GEN__ !== opts.generation);

  const cancelRaf = () => {
    syncScheduled = false;
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const scheduleSync = () => {
    if (isStale() || syncScheduled) return;
    syncScheduled = true;
    const id = window.requestAnimationFrame(() => {
      syncScheduled = false;
      rafId = null;
      if (isStale()) return;
      syncAll();
    });
    if (syncScheduled) {
      rafId = id;
    }
  };

  const hideTooltip = () => {
    hoveredRow = null;
    if (tooltipEl.getAttribute('data-open') !== 'false') {
      tooltipEl.setAttribute('data-open', 'false');
    }
  };

  const showTooltipForRow = (row: HTMLElement) => {
    const labelEl = findRowLabelEl(row);
    const fullText = (labelEl?.textContent || '').trim();
    if (!fullText || !labelEl) {
      hideTooltip();
      return;
    }

    const isTruncated = labelEl.scrollWidth > labelEl.clientWidth + 1;
    if (!isTruncated) {
      hideTooltip();
      return;
    }

    const rect = row.getBoundingClientRect();
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;

    if (!tooltipEl.isConnected && document.body) {
      document.body.appendChild(tooltipEl);
    }

    if (tooltipEl.textContent !== fullText) {
      tooltipEl.textContent = fullText;
    }

    hoveredRow = row;

    tooltipEl.style.left = '0px';
    tooltipEl.style.top = '0px';
    tooltipEl.setAttribute('data-open', 'true');

    const tipRect = tooltipEl.getBoundingClientRect();
    const tipW = tipRect.width || 240;
    const tipH = tipRect.height || 30;

    let left = rect.left + 4;
    if (left + tipW + TOOLTIP_MARGIN_PX > vw) {
      left = Math.max(TOOLTIP_MARGIN_PX, vw - tipW - TOOLTIP_MARGIN_PX);
    }
    let top = rect.bottom + 5;
    if (top + tipH + TOOLTIP_MARGIN_PX > vh) {
      top = Math.max(TOOLTIP_MARGIN_PX, rect.top - tipH - 5);
    }

    tooltipEl.style.left = `${Math.round(left)}px`;
    tooltipEl.style.top = `${Math.round(top)}px`;
  };

  const onPointerOver = (ev: Event) => {
    const target = ev.target;
    if (!(target instanceof Element)) return;
    const row = target.closest<HTMLElement>(SUBAGENT_NODE_SELECTOR);
    if (!row || !row.closest(SELECTORS.overviewPanel)) {
      if (hoveredRow) hideTooltip();
      return;
    }
    if (row !== hoveredRow) {
      showTooltipForRow(row);
    }
  };

  const onPointerOut = (ev: Event) => {
    if (!hoveredRow) return;
    const related = (ev as MouseEvent).relatedTarget;
    if (related instanceof Node && hoveredRow.contains(related)) return;
    hideTooltip();
  };

  const onFocusIn = (ev: Event) => {
    const target = ev.target;
    if (!(target instanceof Element)) return;
    const row = target.closest<HTMLElement>(SUBAGENT_NODE_SELECTOR);
    if (row && row.closest(SELECTORS.overviewPanel)) {
      showTooltipForRow(row);
    }
  };

  const onFocusOut = (ev: Event) => {
    if (!hoveredRow) return;
    const related = (ev as FocusEvent).relatedTarget;
    if (related instanceof Node && hoveredRow.contains(related)) return;
    hideTooltip();
  };

  let lastManagerMissAt = 0;
  const MAX_TELEMETRY_CACHE_ENTRIES = 64;
  const MAX_CONCURRENT_TELEMETRY_RPCS = 4;

  const ensureManagerForPass = (): AgentStateManager | null => {
    if (manager) return manager;
    const now = Date.now();
    if (lastManagerMissAt > 0 && now - lastManagerMissAt < 2_000) return null;
    manager = findAgentStateManager();
    if (!manager) lastManagerMissAt = now;
    return manager;
  };

  const resolveProvider = (
    cascadeId: string,
    passManager: AgentStateManager | null
  ): AgentStateProvider | null => {
    if (opts.resolveProvider) return opts.resolveProvider(cascadeId);
    if (!passManager) return null;
    try {
      return passManager.peek(cascadeId) ?? null;
    } catch {
      return null;
    }
  };

  const fetchFallbackTelemetry = (cascadeId: string) => {
    if (document.hidden || inflightTelemetry.has(cascadeId)) return;
    if (inflightTelemetry.size >= MAX_CONCURRENT_TELEMETRY_RPCS) return;
    const cached = telemetryCache.get(cascadeId);
    if (cached && Date.now() - cached.fetchedAt < TELEMETRY_CACHE_TTL_MS) return;
    if (!opts.fetchTelemetry && !isDaemonRpcAvailable()) return;

    inflightTelemetry.add(cascadeId);
    const req = opts.fetchTelemetry
      ? opts.fetchTelemetry(cascadeId)
      : callDaemon('telemetry.get', { cascadeId })
          .then((res) => res?.snapshot ?? null)
          .catch(() => null);

    req
      .then((snap) => {
        if (isStale()) return;
        const stats = extractSubagentRowStatsFromTelemetry(snap);
        telemetryCache.delete(cascadeId);
        telemetryCache.set(cascadeId, { stats, fetchedAt: Date.now() });
        while (telemetryCache.size > MAX_TELEMETRY_CACHE_ENTRIES) {
          const oldest = telemetryCache.keys().next().value;
          if (!oldest) break;
          telemetryCache.delete(oldest);
        }
        if (stats) scheduleSync();
      })
      .finally(() => {
        inflightTelemetry.delete(cascadeId);
      });
  };

  const lastRowStateRef = new Map<string, { rawState: unknown; stats: SubagentRowStats | null }>();

  const syncProviderSubscriptions = (activeIds: Set<string>) => {
    for (const [id, entry] of providerSubs) {
      if (!activeIds.has(id)) {
        try {
          entry.unsub();
        } catch {
          // Ignore host unsubscribe errors.
        }
        providerSubs.delete(id);
        lastRowStateRef.delete(id);
      }
    }
  };

  const syncAll = () => {
    if (isStale()) return;
    const panel = opts.findPanel ? opts.findPanel() : findVisibleOverviewPanel();
    if (!panel || !panel.isConnected) {
      syncProviderSubscriptions(new Set());
      hideTooltip();
      return;
    }

    const rows = Array.from(panel.querySelectorAll<HTMLElement>(SUBAGENT_NODE_SELECTOR));
    const activeIds = new Set<string>();

    const passManager = opts.resolveProvider ? null : ensureManagerForPass();
    isSyncing = true;
    try {
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i];
        const cid = row.getAttribute('data-cascade-id')?.trim();
        if (!cid) continue;
        activeIds.add(cid);

        const provider = resolveProvider(cid, passManager);
        if (provider) {
          const existingSub = providerSubs.get(cid);
          if (!existingSub || existingSub.provider !== provider) {
            if (existingSub) {
              try {
                existingSub.unsub();
              } catch {
                // Ignore cleanup failure.
              }
            }
            let unsub = () => {};
            if (typeof provider.onDidChange === 'function') {
              try {
                const sub = provider.onDidChange(() => scheduleSync());
                if (typeof sub === 'function') unsub = sub;
                else if (sub && typeof sub.dispose === 'function') unsub = () => sub.dispose();
              } catch {
                // Ignore subscription error.
              }
            }
            providerSubs.set(cid, { provider, unsub });
          }

          let rawState: Record<string, unknown> | null | undefined;
          try {
            rawState = provider.getState();
          } catch {
            rawState = null;
          }
          const prevMemo = lastRowStateRef.get(cid);
          let memStats: SubagentRowStats | null;
          if (prevMemo && prevMemo.rawState === rawState) {
            memStats = prevMemo.stats;
          } else {
            memStats = extractSubagentRowStatsFromState(rawState);
            lastRowStateRef.set(cid, { rawState, stats: memStats });
          }
          if (memStats) {
            applyStatsToRow(row, memStats);
            continue;
          }
        }

        const cached = telemetryCache.get(cid);
        applyStatsToRow(row, cached?.stats ?? null);
        fetchFallbackTelemetry(cid);
      }
    } finally {
      isSyncing = false;
    }

    syncProviderSubscriptions(activeIds);
    if (hoveredRow && !hoveredRow.isConnected) {
      hideTooltip();
    }
  };

  const staleTip = document.getElementById(SUBAGENT_TOOLTIP_ID);
  if (staleTip && staleTip !== tooltipEl) {
    staleTip.remove();
  }

  const onWindowScroll = (ev: Event) => {
    if (!hoveredRow) return;
    const t = ev.target;
    if (
      t instanceof Node &&
      t !== document &&
      t !== document.documentElement &&
      t !== document.body &&
      !t.contains(hoveredRow)
    ) {
      return;
    }
    hideTooltip();
  };

  document.addEventListener('pointerover', onPointerOver, true);
  document.addEventListener('pointerout', onPointerOut, true);
  document.addEventListener('focusin', onFocusIn, true);
  document.addEventListener('focusout', onFocusOut, true);
  window.addEventListener('scroll', onWindowScroll, true);
  window.addEventListener('blur', hideTooltip);

  if (document.body) {
    unsubBodyDom = subscribeBodyChildList((mutations) => {
      if (isStale() || isSyncing) return;
      for (let i = 0; i < mutations.length; i += 1) {
        const m = mutations[i];
        const target = m.target;
        if (target instanceof Element) {
          if (
            target.id === SUBAGENT_TOOLTIP_ID ||
            target.closest(
              `[${SUBAGENT_META_ATTR}], #agt-overview-progress, [data-agt-overview-stats]`
            )
          ) {
            continue;
          }
          // Ignore self-injected meta badges added or removed inside subagent rows.
          let onlySelfMeta = m.addedNodes.length + m.removedNodes.length > 0;
          for (let j = 0; onlySelfMeta && j < m.addedNodes.length; j += 1) {
            const n = m.addedNodes[j];
            if (!(n instanceof Element) || (!n.hasAttribute(SUBAGENT_META_ATTR) && n.id !== SUBAGENT_TOOLTIP_ID)) {
              onlySelfMeta = false;
            }
          }
          for (let j = 0; onlySelfMeta && j < m.removedNodes.length; j += 1) {
            const n = m.removedNodes[j];
            if (!(n instanceof Element) || (!n.hasAttribute(SUBAGENT_META_ATTR) && n.id !== SUBAGENT_TOOLTIP_ID)) {
              onlySelfMeta = false;
            }
          }
          if (onlySelfMeta) continue;
          if (target.closest(SELECTORS.overviewPanel)) {
            scheduleSync();
            return;
          }
          const touchesOverview = (nodes: NodeList): boolean => {
            for (let j = 0; j < nodes.length; j += 1) {
              const node = nodes[j];
              if (
                node instanceof Element &&
                (node.matches(SELECTORS.overviewPanel) ||
                  node.matches(SELECTORS.overviewPanelHost) ||
                  (node.childElementCount > 0 && Boolean(node.querySelector(SELECTORS.overviewPanel))))
              ) {
                return true;
              }
            }
            return false;
          };
          if (
            (m.addedNodes.length > 0 && touchesOverview(m.addedNodes)) ||
            (m.removedNodes.length > 0 && touchesOverview(m.removedNodes))
          ) {
            scheduleSync();
            return;
          }
        }
      }
    });
  }

  syncAll();

  return () => {
    if (disposed) return;
    disposed = true;
    cancelRaf();
    if (unsubBodyDom) {
      unsubBodyDom();
      unsubBodyDom = null;
    }
    syncProviderSubscriptions(new Set());
    document.removeEventListener('pointerover', onPointerOver, true);
    document.removeEventListener('pointerout', onPointerOut, true);
    document.removeEventListener('focusin', onFocusIn, true);
    document.removeEventListener('focusout', onFocusOut, true);
    window.removeEventListener('scroll', onWindowScroll, true);
    window.removeEventListener('blur', hideTooltip);

    if (opts.generation === undefined || globalThis.__AGT_GEN__ === opts.generation) {
      tooltipEl.remove();
      try {
        document
          .querySelectorAll(`[${SUBAGENT_META_ATTR}]`)
          .forEach((node) => node.remove());
      } catch {
        // Ignore teardown errors in non-DOM test environments.
      }
    }
    telemetryCache.clear();
    inflightTelemetry.clear();
    manager = null;
  };
}
