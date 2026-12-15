import {
  BUILTIN_ACTIONS,
  resolveQuickActions,
  type QuickActionEnv,
} from '../../../shared/features/actions.ts';
import type { ThemeConfig } from '../../../shared/core/config.ts';
import {
  resolveSessionPerfWithTelemetry,
  type ContextSnapshot,
} from '../../../shared/features/context.ts';
import { resolveUiLocale } from '../../../shared/features/i18n.ts';
import { applyDigitRoll, isDigitRollDisabled } from '../../../shared/ui/digit-roll.ts';
import {
  buildQuotaUsageQueryWindows,
  matchActiveQuotaGroupIndex,
  type QuotaUsageSnapshot,
} from '../../../shared/features/quota.ts';
import {
  formatUpdateErrorMessage,
  shouldShowToolbarUpdateNotice,
  type UpdateProgressSnapshot,
  type UpdateStatusSnapshot,
} from '../../../shared/core/rpc.ts';
import { handleSparklinePointer, resetSparklinePointer } from '../../../shared/ui/sparkline.ts';
import type { ConversationTelemetrySnapshot } from '../../../shared/features/telemetry.ts';
import {
  findAgentStateManager,
  findCommandsService,
  findComposerEditor,
  findDomTarget,
  findToolbarMount,
  getActiveConversationId,
  hasComposerDraft,
  isComposerCompacting,
  isComposerRunning,
  openAccountSettingsScreen,
  readContextFromProvider,
  readHostAccountFingerprint,
  readSelectedModelLabel,
  type AgentStateManager,
  type AgentStateProvider,
  type CommandsService,
} from '../../host/adapter.ts';
import { subscribeBodyChildList } from '../../host/dom-bus.ts';
import { executeQuickAction } from '../../host/executor.ts';
import { notifyOverlayOpen, registerOverlay } from '../../host/overlay-bus.ts';
import {
  callDaemon,
  emitLocalUpdateProgress,
  emitLocalUpdateStatus,
  getLatestUpdateProgress,
  getLatestUpdateStatus,
  isDaemonRpcAvailable,
  subscribeUpdateProgress,
  subscribeUpdateStatus,
} from '../../host/rpc.ts';
import { sharedTelemetryStore } from '../../host/telemetry-store.ts';
import { createHoverController } from './hover.ts';
import { createQuotaPoller, type SyncStatusKind } from './poller.ts';
import {
  formatSyncStatusText,
  formatTriggerAriaLabel,
  getToolbarStrings,
  LEGACY_TOOLBAR_IDS,
  renderCardHtml,
  renderQuickActionButton,
  renderTriggerHtml,
  resolveToolbarUpdateProgressView,
  TOOLBAR_BTN_ID,
  TOOLBAR_CARD_ID,
  type ActionUiState,
  type ToolbarUpdateUiState,
} from './render.ts';

const TICK_INTERVAL_MS = 30_000;
const CONTEXT_DEBOUNCE_MS = 80;
const NARROW_CARD_BREAKPOINT_PX = 560;
const ACTION_CONFIRM_TIMEOUT_MS = 3_200;
const ACTION_ERROR_HINT_MS = 2_600;
const QUOTA_USAGE_CACHE_TTL_MS = 20_000;
const QUOTA_USAGE_RPC_TIMEOUT_MS = 10_000;
const QUOTA_USAGE_UNSUPPORTED_COOLDOWN_MS = 30_000;
const TELEMETRY_RETRY_DELAY_MS = 1_500;
const MAX_TELEMETRY_LAG_RETRIES = 2;
const SUB_POPOVER_HOVER_SEL =
  '.agt-quota-bar:hover,.agt-ctx-perf-item:hover,.agt-ctx-leg-item[data-cat-row]:hover,.agt-quota-model-more-wrap:hover,.agt-ctx-spark:hover';

function isSubPopoverHovered(cardEl: HTMLElement): boolean {
  try {
    return Boolean(cardEl.querySelector(SUB_POPOVER_HOVER_SEL));
  } catch {
    return false;
  }
}

function readProviderStepCount(provider: AgentStateProvider | null): number {
  if (!provider) return 0;
  try {
    const state = provider.getState();
    const trajSlice = state?.trajectorySlice as Record<string, unknown> | undefined;
    const total = trajSlice?.totalStepsLength;
    return typeof total === 'number' && Number.isFinite(total) && total > 0
      ? Math.floor(total)
      : 0;
  } catch {
    return 0;
  }
}

function contextSignature(
  cid: string | null,
  ctx: ContextSnapshot | null,
  compacting: boolean,
  telemetry: ConversationTelemetrySnapshot | null = null
): string {
  const sparkSig =
    telemetry?.speedHistory && telemetry.speedHistory.length >= 2
      ? `${telemetry.speedHistory.length}:${telemetry.speedHistory[telemetry.speedHistory.length - 1]?.seq ?? 0}`
      : '0';
  if (!ctx) return `${cid ?? ''}|none|${compacting ? 1 : 0}|${sparkSig}`;
  const cats = ctx.categories.map((c) => `${c.key}:${c.tokens}`).join(',');
  const perf = ctx.perf
    ? `${ctx.perf.scope ?? 'recent'}:${ctx.perf.rateSamples}:${ctx.perf.avgTps !== null ? Math.round(ctx.perf.avgTps * 10) : '-'}:${ctx.perf.latestTps !== null ? Math.round(ctx.perf.latestTps * 10) : '-'}:${ctx.perf.cacheRequests}:${ctx.perf.cacheReadTokens}/${ctx.perf.totalInputTokens}:${ctx.perf.cacheWriteTokens}`
    : 'none';
  const latestCache = ctx.latestInputCache
    ? `${ctx.latestInputCache.cacheReadTokens}/${ctx.latestInputCache.freshInputTokens}`
    : 'none';
  return `${cid ?? ''}|${ctx.usedTokens}/${ctx.maxTokens}|${ctx.compacted ? 1 : 0}:${ctx.compactionCount ?? 0}|${compacting ? 1 : 0}|${cats}|${latestCache}|${perf}|${sparkSig}`;
}

export interface ToolbarHandle {
  dispose: () => void;
  closeCard: () => void;
}

/**
 * Mounts the composer toolbar pill (context + quota summary) and floating detail card.
 */
export function mountToolbar(config: ThemeConfig, generation?: number): ToolbarHandle {
  const locale = resolveUiLocale(config);
  const toolbarStrings = getToolbarStrings(locale);
  let disposed = false;
  let cachedCommandsService: CommandsService | null = null;
  let cachedAgentMgr: AgentStateManager | null = null;
  let lastAgentMgrProbeAt = 0;
  let subscribedProvider: AgentStateProvider | null = null;
  let unsubscribeProvider: () => void = () => {};

  const isActiveProgress = (prog: UpdateProgressSnapshot | null | undefined): boolean =>
    Boolean(
      prog &&
        (prog.stage === 'manifest' ||
          prog.stage === 'downloading' ||
          prog.stage === 'verifying' ||
          prog.stage === 'deploying')
    );

  const actionUiStates = new Map<string, ActionUiState>();
  let updateStatus: UpdateStatusSnapshot | null = getLatestUpdateStatus();
  const initialUpdateProg = getLatestUpdateProgress();
  let updateUi: ToolbarUpdateUiState = isActiveProgress(initialUpdateProg)
    ? { phase: 'applying', progress: initialUpdateProg }
    : { phase: 'idle', progress: initialUpdateProg };
  const UPDATE_RELOAD_TIMEOUT_MS = 15_000;
  let updateErrTimer: number | null = null;
  let updateReloadTimer: number | null = null;
  const clearUpdateReloadTimer = () => {
    if (updateReloadTimer !== null) {
      window.clearTimeout(updateReloadTimer);
      updateReloadTimer = null;
    }
  };
  const scheduleUpdateReloadTimeout = () => {
    clearUpdateReloadTimer();
    updateReloadTimer = window.setTimeout(() => {
      updateReloadTimer = null;
      if (isInactive() || updateUi.progress?.stage !== 'done' || updateUi.reloadTimedOut) return;
      updateUi = { ...updateUi, reloadTimedOut: true };
      render();
    }, UPDATE_RELOAD_TIMEOUT_MS);
  };
  let lastActionEnvSig = '';
  let lastContext: ContextSnapshot | null = null;
  let lastTelemetry: ConversationTelemetrySnapshot | null = null;
  let lastContextSig = '';
  let lastModelLabel = '';
  let lastQuotaUsage: QuotaUsageSnapshot | null = null;
  let lastQuotaUsageSig = '';
  let lastQuotaUsageFetchedAt = 0;
  let quotaUsageInFlight: Promise<void> | null = null;
  let inFlightFreshAt = 0;
  let pendingFreshQuotaSync = false;
  let lastSyncedFreshAt = 0;
  let lastSyncedAccountKey = '';
  let quotaUsageUnsupportedUntilMs = 0;
  let lastTriggerEl: HTMLButtonElement | null = null;
  let lastTriggerHtml = '';
  let lastTriggerScopeKey = '';
  let lastCardEl: HTMLDivElement | null = null;
  let lastCardHtml = '';
  let lastCardScopeKey = '';
  let isOpen = false;
  let isPinned = false;
  let cardDirty = true;

  let currentComposerBox: HTMLElement | null = null;
  let composerResizeObserver: ResizeObserver | null = null;

  let obsTimer: number | null = null;
  let clickTimer: number | null = null;
  let ctxTimer: number | null = null;
  let tickTimer: number | null = null;
  let telemetryRetryTimer: number | null = null;
  let activeCid = '';
  let lastTelemetryLagKey = '';
  let telemetryLagAttempts = 0;

  const isStaleGeneration = (): boolean =>
    generation !== undefined && globalThis.__AGT_GEN__ !== generation;

  const isInactive = (): boolean => disposed || isStaleGeneration();

  for (const legacyId of LEGACY_TOOLBAR_IDS) {
    document.getElementById(legacyId)?.remove();
  }
  document.getElementById(TOOLBAR_BTN_ID)?.remove();
  document.getElementById(TOOLBAR_CARD_ID)?.remove();

  const clearActionTimer = (id: string) => {
    const cur = actionUiStates.get(id);
    if (cur && cur.timer !== null) {
      window.clearTimeout(cur.timer);
      cur.timer = null;
    }
  };

  const clearAllActionTimers = () => {
    for (const state of actionUiStates.values()) {
      if (state.timer !== null) {
        window.clearTimeout(state.timer);
        state.timer = null;
      }
    }
    actionUiStates.clear();
  };

  const hasBusyAction = (): boolean => {
    if (updateUi.phase === 'applying') return true;
    for (const state of actionUiStates.values()) {
      if (state.phase === 'running') return true;
    }
    return false;
  };

  const detachContextProvider = () => {
    try {
      unsubscribeProvider();
    } catch {
      // Ignore host dispose errors.
    }
    unsubscribeProvider = () => {};
    subscribedProvider = null;
  };

  const scheduleContextRefresh = () => {
    if (disposed || !config.toolbar.context || ctxTimer !== null) return;
    ctxTimer = window.setTimeout(() => {
      ctxTimer = null;
      if (disposed || document.hidden) return;
      if (syncContextFromHost(currentComposerBox)) {
        render();
      }
    }, CONTEXT_DEBOUNCE_MS);
  };

  const clearTelemetryRetryTimer = () => {
    if (telemetryRetryTimer !== null) {
      window.clearTimeout(telemetryRetryTimer);
      telemetryRetryTimer = null;
    }
  };

  const scheduleTelemetryRetryIfNeeded = (
    cid: string,
    running: boolean,
    stepCount: number
  ) => {
    if (isInactive() || document.hidden || !config.toolbar.context || !cid) return;
    if (telemetryRetryTimer !== null) return;

    const needsBaseRetry = sharedTelemetryStore.needsRetry(cid, {
      isRunning: running,
      stepCount,
    });
    const snap = sharedTelemetryStore.getSnapshot(cid);
    const stepLagged = Boolean(
      snap && snap.source === 'sqlite' && stepCount > 0 && (snap.stepCount ?? 0) < stepCount
    );
    let allowLagRetry = false;
    if (stepLagged) {
      const lagKey = `${cid}:${stepCount}`;
      if (lagKey !== lastTelemetryLagKey) {
        lastTelemetryLagKey = lagKey;
        telemetryLagAttempts = 0;
      }
      allowLagRetry = telemetryLagAttempts < MAX_TELEMETRY_LAG_RETRIES;
    }

    if (!needsBaseRetry && !allowLagRetry) return;

    telemetryRetryTimer = window.setTimeout(() => {
      telemetryRetryTimer = null;
      if (isInactive() || document.hidden || activeCid !== cid) return;
      if (allowLagRetry) {
        telemetryLagAttempts += 1;
      }
      const box = currentComposerBox?.isConnected
        ? currentComposerBox
        : (findToolbarMount()?.composerBox ?? null);
      sharedTelemetryStore.request(cid, {
        isRunning: isComposerRunning(box),
        stepCount: readProviderStepCount(subscribedProvider),
        force: allowLagRetry,
      });
    }, TELEMETRY_RETRY_DELAY_MS);
  };

  const syncContextFromHost = (
    composerBox: HTMLElement | null,
    syncOpts?: { skipTelemetryRequest?: boolean }
  ): boolean => {
    if (!config.toolbar.context) {
      activeCid = '';
      clearTelemetryRetryTimer();
      lastTelemetry = null;
      if (lastContext !== null) {
        detachContextProvider();
        lastContext = null;
        lastContextSig = '';
        return true;
      }
      return false;
    }

    const cid = getActiveConversationId(composerBox);
    if (!cid) {
      activeCid = '';
      clearTelemetryRetryTimer();
      detachContextProvider();
      lastTelemetry = null;
      const nextSig = contextSignature(null, null, false, null);
      if (nextSig !== lastContextSig) {
        lastContextSig = nextSig;
        lastContext = null;
        return true;
      }
      return false;
    }

    const normalizedCid = cid.trim().toLowerCase();
    if (normalizedCid !== activeCid) {
      activeCid = normalizedCid;
      lastTelemetryLagKey = '';
      telemetryLagAttempts = 0;
      clearTelemetryRetryTimer();
    }

    const nowMs = Date.now();
    let refreshedThisCall = false;
    if (!cachedAgentMgr && nowMs - lastAgentMgrProbeAt >= 1_500) {
      lastAgentMgrProbeAt = nowMs;
      cachedAgentMgr = findAgentStateManager(composerBox);
      refreshedThisCall = true;
    }

    let provider: AgentStateProvider | null = null;
    if (cachedAgentMgr) {
      try {
        provider =
          cachedAgentMgr.peek(cid) ?? cachedAgentMgr.peek(cid.toLowerCase()) ?? null;
      } catch {
        cachedAgentMgr = null;
      }
    }
    if (!provider && !refreshedThisCall && nowMs - lastAgentMgrProbeAt >= 2_000) {
      lastAgentMgrProbeAt = nowMs;
      const refreshedMgr = findAgentStateManager(composerBox);
      if (refreshedMgr && refreshedMgr !== cachedAgentMgr) {
        cachedAgentMgr = refreshedMgr;
        try {
          provider =
            refreshedMgr.peek(cid) ?? refreshedMgr.peek(cid.toLowerCase()) ?? null;
        } catch {
          cachedAgentMgr = null;
        }
      }
    }

    if (provider !== subscribedProvider) {
      detachContextProvider();
      subscribedProvider = provider;
      if (provider && typeof provider.onDidChange === 'function') {
        try {
          const disposable = provider.onDidChange(() => {
            if (!disposed) scheduleContextRefresh();
          });
          if (typeof disposable === 'function') {
            unsubscribeProvider = disposable;
          } else if (disposable && typeof disposable.dispose === 'function') {
            unsubscribeProvider = () => disposable.dispose();
          }
        } catch {
          // Ignore if host provider rejects external listeners.
        }
      }
    }

    const running = isComposerRunning(composerBox);
    const liveStepCount = readProviderStepCount(provider);
    if (!syncOpts?.skipTelemetryRequest) {
      sharedTelemetryStore.request(normalizedCid, {
        isRunning: running,
        stepCount: liveStepCount,
      });
    }

    const memoryCtx = provider ? readContextFromProvider(provider, locale) : null;
    const telemetrySnap = sharedTelemetryStore.getSnapshot(normalizedCid);
    const nextCtx = memoryCtx
      ? (() => {
          const resolvedPerf = resolveSessionPerfWithTelemetry(
            memoryCtx.perf ?? null,
            telemetrySnap
          );
          return resolvedPerf === memoryCtx.perf ? memoryCtx : { ...memoryCtx, perf: resolvedPerf };
        })()
      : null;

    scheduleTelemetryRetryIfNeeded(normalizedCid, running, liveStepCount);

    const nextCompacting = isComposerCompacting(composerBox, provider);
    const nextSig = contextSignature(cid, nextCtx, nextCompacting, telemetrySnap);
    if (nextSig !== lastContextSig) {
      lastContextSig = nextSig;
      lastContext = nextCtx;
      lastTelemetry = telemetrySnap;
      return true;
    }
    lastTelemetry = telemetrySnap;
    return false;
  };

  const resolveCommandsService = (): CommandsService | null => {
    if (cachedCommandsService && typeof cachedCommandsService.executeCommand === 'function') {
      return cachedCommandsService;
    }
    const svc = findCommandsService();
    if (svc) cachedCommandsService = svc;
    return svc;
  };

  const buildActionEnv = (composerBox: HTMLElement | null): QuickActionEnv => {
    const editor = findComposerEditor(composerBox);
    return {
      context: lastContext,
      locale,
      hasComposer: Boolean(composerBox && composerBox.isConnected),
      hasEditor: Boolean(editor),
      hasDraft: hasComposerDraft(composerBox, editor),
      isRunning: isComposerRunning(composerBox),
      isCompacting: isComposerCompacting(composerBox, subscribedProvider),
      hasDomTarget: (selectors) => Boolean(findDomTarget(selectors)),
      hasHostCommand: (commandId) => {
        const svc = resolveCommandsService();
        if (!svc) return false;
        return typeof svc.hasHandler === 'function' ? svc.hasHandler(commandId) : true;
      },
    };
  };

  const flashSyncLabel = () => {
    if (disposed || !isOpen || isDigitRollDisabled()) return;
    const cardEl = document.getElementById(TOOLBAR_CARD_ID);
    const lbl = cardEl?.querySelector<HTMLElement>('.agt-toolbar-sync-lbl');
    if (!lbl) return;
    lbl.classList.remove('is-synced');
    void lbl.offsetWidth;
    lbl.classList.add('is-synced');
    lbl.addEventListener(
      'animationend',
      () => {
        lbl.classList.remove('is-synced');
      },
      { once: true }
    );
  };

  const applyLiveSyncStatus = (status: SyncStatusKind) => {
    const cardEl = document.getElementById(TOOLBAR_CARD_ID);
    if (!cardEl) return;
    const lbl = cardEl.querySelector<HTMLElement>('.agt-toolbar-sync-lbl');
    const btn = cardEl.querySelector<HTMLButtonElement>('.agt-toolbar-refresh');
    const icon = cardEl.querySelector<SVGElement>('.agt-toolbar-refresh-icon');
    const loading = status === 'loading';
    if (lbl) {
      lbl.textContent = formatSyncStatusText(
        poller?.getLastFetchAt() ?? 0,
        Date.now(),
        status,
        locale
      );
      if (status === 'idle') lbl.removeAttribute('data-status');
      else lbl.setAttribute('data-status', status);
    }
    if (btn) {
      btn.disabled = loading;
      btn.title = loading ? toolbarStrings.refreshingTitle : toolbarStrings.refreshTitle;
      if (loading) btn.setAttribute('aria-busy', 'true');
      else btn.removeAttribute('aria-busy');
    }
    if (icon) {
      icon.classList.toggle('is-spinning', loading);
    }
    lastCardHtml = '';
  };

  const refreshQuotaUsage = (force = false): void => {
    if (disposed || !config.toolbar.quota || !isDaemonRpcAvailable()) return;
    const nowMs = Date.now();
    if (nowMs < quotaUsageUnsupportedUntilMs) return;
    const groups = poller?.getGroups() ?? null;
    if (!groups || groups.length === 0) return;

    const observedAtMs = poller?.getLastFetchAt() || nowMs;
    const lastFreshAt = poller?.getLastFreshFetchAt() || 0;
    const fresh = lastFreshAt > 0 && lastFreshAt === observedAtMs && lastFreshAt > lastSyncedFreshAt;
    const accountKey = readHostAccountFingerprint();
    const windows = buildQuotaUsageQueryWindows(groups, nowMs);
    const sig = `${accountKey}|${fresh ? 1 : 0}|${windows.map((w) => `${w.key}:${Math.floor(w.startMs / 60_000)}:${Math.round((w.remainingFraction ?? 1) * 10000)}`).join('|')}`;
    if (windows.length === 0) {
      if (!lastQuotaUsage || lastQuotaUsageSig !== '') {
        lastQuotaUsage = { buckets: {}, scannedDbCount: 0, updatedAtMs: nowMs };
        lastQuotaUsageSig = '';
        lastQuotaUsageFetchedAt = nowMs;
        render();
      }
      return;
    }

    const freshPending = fresh;
    const accountChanged = Boolean(
      accountKey && lastSyncedAccountKey && accountKey !== lastSyncedAccountKey
    );
    if (
      !force &&
      !freshPending &&
      !accountChanged &&
      lastQuotaUsage &&
      sig === lastQuotaUsageSig &&
      nowMs - lastQuotaUsageFetchedAt < QUOTA_USAGE_CACHE_TTL_MS
    ) {
      return;
    }
    if (quotaUsageInFlight) {
      if ((freshPending && lastFreshAt > inFlightFreshAt) || accountChanged || force) {
        pendingFreshQuotaSync = true;
      }
      return;
    }

    inFlightFreshAt = fresh ? lastFreshAt : 0;
    const req = callDaemon(
      'telemetry.quotaUsage',
      {
        windows,
        fresh,
        observedAtMs,
        ...(accountKey ? { accountKey } : {}),
      },
      QUOTA_USAGE_RPC_TIMEOUT_MS
    )
      .then((res) => {
        if (disposed || isStaleGeneration()) return;
        if (res.ok && res.snapshot) {
          lastQuotaUsage = res.snapshot;
          lastQuotaUsageSig = sig;
          lastQuotaUsageFetchedAt = Date.now();
          if (fresh) lastSyncedFreshAt = Math.max(lastSyncedFreshAt, lastFreshAt);
          if (accountKey) lastSyncedAccountKey = accountKey;
          render();
        } else if (res.error && /unsupported|unknown method|invalid/i.test(res.error)) {
          quotaUsageUnsupportedUntilMs = Date.now() + QUOTA_USAGE_UNSUPPORTED_COOLDOWN_MS;
        }
      })
      .catch((err) => {
        if (disposed) return;
        const msg = err instanceof Error ? err.message : String(err);
        if (/unsupported|unknown method/i.test(msg)) {
          quotaUsageUnsupportedUntilMs = Date.now() + QUOTA_USAGE_UNSUPPORTED_COOLDOWN_MS;
        }
      })
      .finally(() => {
        if (quotaUsageInFlight === req) {
          quotaUsageInFlight = null;
          inFlightFreshAt = 0;
          if (pendingFreshQuotaSync && !disposed) {
            pendingFreshQuotaSync = false;
            refreshQuotaUsage(true);
          }
        }
      });
    quotaUsageInFlight = req;
  };

  const poller = config.toolbar.quota
    ? createQuotaPoller({
        isDisposed: isInactive,
        onDataChange: () => {
          render();
          const obs = poller?.getLastFetchAt() ?? 0;
          const isFresh = obs > 0 && poller?.getLastFreshFetchAt() === obs;
          const acc = readHostAccountFingerprint();
          if (isOpen || isFresh || (acc && lastSyncedAccountKey && acc !== lastSyncedAccountKey)) {
            refreshQuotaUsage(isFresh);
          }
        },
        onLiveSyncStatus: applyLiveSyncStatus,
        onBeforeManualRefresh: () => syncContextFromHost(currentComposerBox),
      })
    : null;

  const positionCard = () => {
    if (!isOpen) return;
    const cardEl = document.getElementById(TOOLBAR_CARD_ID) as HTMLDivElement | null;
    const triggerEl = document.getElementById(TOOLBAR_BTN_ID) as HTMLButtonElement | null;
    if (!cardEl || !triggerEl) return;

    const refEl =
      currentComposerBox && currentComposerBox.isConnected ? currentComposerBox : triggerEl;
    const rect = refEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const viewportPad = 12;
    const maxW = Math.max(280, window.innerWidth - viewportPad * 2);
    const width = Math.min(Math.max(rect.width, 320), maxW);
    const left = Math.max(viewportPad, Math.min(rect.left, window.innerWidth - viewportPad - width));
    const minCardHeight = 160;
    const rawBottom = Math.max(viewportPad, window.innerHeight - rect.top + 8);
    const maxBottom = Math.max(viewportPad, window.innerHeight - viewportPad - minCardHeight);
    const bottom = Math.min(rawBottom, maxBottom);
    const maxHeight = Math.max(minCardHeight, window.innerHeight - bottom - viewportPad);

    const st = cardEl.style;
    const setPx = (k: 'left' | 'width' | 'bottom' | 'maxHeight', v: number) => {
      const p = `${Math.round(v)}px`;
      if (st[k] !== p) st[k] = p;
    };
    const setAttr = (k: string, v: string) => {
      if (cardEl.getAttribute(k) !== v) cardEl.setAttribute(k, v);
    };
    setPx('left', left);
    setPx('width', width);
    setPx('bottom', bottom);
    setPx('maxHeight', maxHeight);
    setAttr('data-narrow', String(width < NARROW_CARD_BREAKPOINT_PX));
    const last = cardEl.lastElementChild as HTMLElement | null;
    const scrollable = Boolean(last && last.offsetTop + last.offsetHeight + 16 > maxHeight);
    setAttr('data-scrollable', String(scrollable));
    if (!scrollable && cardEl.scrollTop) cardEl.scrollTop = 0;
  };

  const resetConfirmActions = () => {
    let changed = false;
    for (const [id, state] of actionUiStates) {
      if (state.phase === 'confirm') {
        if (state.timer !== null) window.clearTimeout(state.timer);
        actionUiStates.delete(id);
        changed = true;
      }
    }
    if (changed && !disposed) {
      render();
    }
  };

  const setOpen = (next: boolean) => {
    if (disposed) return;
    isOpen = next;
    let didRender = false;
    if (next) {
      notifyOverlayOpen('toolbar-card');
      const ctxChanged = syncContextFromHost(currentComposerBox);
      if (cardDirty || ctxChanged || config.toolbar.actions) {
        render();
        didRender = true;
      }
      refreshQuotaUsage(false);
      poller?.requestFreshIfDue(120_000);
    } else {
      hover.clearTransit();
      resetConfirmActions();
    }
    const triggerEl = document.getElementById(TOOLBAR_BTN_ID);
    const cardEl = document.getElementById(TOOLBAR_CARD_ID) as HTMLDivElement | null;
    if (next && !didRender) positionCard();
    triggerEl?.setAttribute('aria-expanded', String(next));
    triggerEl?.setAttribute('data-open', String(next));
    if (cardEl) {
      cardEl.inert = !next;
      if (next) {
        cardEl.setAttribute('role', 'dialog');
      } else {
        cardEl.removeAttribute('role');
      }
      cardEl.setAttribute('aria-hidden', String(!next));
      cardEl.setAttribute('data-open', String(next));
    }
  };

  const hover = createHoverController({
    getTriggerEl: () => document.getElementById(TOOLBAR_BTN_ID),
    getCardEl: () => document.getElementById(TOOLBAR_CARD_ID),
    isDisposed: isInactive,
    isPinned: () => isPinned,
    isOpen: () => isOpen,
    isBusy: () => hasBusyAction(),
    setOpen,
  });

  const observeComposerBox = (box: HTMLElement | null) => {
    if (box === currentComposerBox) return;
    composerResizeObserver?.disconnect();
    composerResizeObserver = null;
    currentComposerBox = box;
    if (box && typeof ResizeObserver !== 'undefined') {
      composerResizeObserver = new ResizeObserver(() => {
        if (!disposed) positionCard();
      });
      composerResizeObserver.observe(box);
    }
  };

  const patchLiveActionButton = (actionId: string) => {
    const cardEl = document.getElementById(TOOLBAR_CARD_ID);
    if (!cardEl) return;
    const existing = cardEl.querySelector<HTMLButtonElement>(
      `[data-agt-quick-action="${actionId}"]`
    );
    if (!existing) return;
    const def = BUILTIN_ACTIONS.find((a) => a.id === actionId);
    if (!def) return;
    const env = buildActionEnv(currentComposerBox);
    const placement = def.placements.includes('toolbar-footer')
      ? 'toolbar-footer'
      : 'toolbar-context';
    const state = def.evaluate(env, placement);
    const uiState = actionUiStates.get(actionId);
    const variant = placement === 'toolbar-footer' ? 'footer' : 'inline';
    const tmp = document.createElement('div');
    tmp.innerHTML = renderQuickActionButton({ def, state }, uiState, variant, locale);
    const nextBtn = tmp.firstElementChild;
    if (nextBtn) {
      existing.replaceWith(nextBtn);
      lastCardHtml = '';
    }
  };

  const handleQuickActionClick = async (actionId: string): Promise<void> => {
    if (disposed || !config.toolbar.actions) return;
    const def = BUILTIN_ACTIONS.find((a) => a.id === actionId);
    if (!def) return;

    const existingUi = actionUiStates.get(actionId);
    if (existingUi && existingUi.phase === 'running') {
      return;
    }

    const mount = findToolbarMount();
    if (mount) {
      observeComposerBox(mount.composerBox);
      syncContextFromHost(mount.composerBox);
    }
    const env = buildActionEnv(currentComposerBox);
    if (!def.isSupported(env)) {
      render();
      return;
    }
    const availability = def.evaluate(env, def.placements.includes('toolbar-footer') ? 'toolbar-footer' : 'toolbar-context');
    if (!availability.visible || !availability.enabled) {
      render();
      return;
    }

    if (availability.confirmRequired && existingUi?.phase !== 'confirm') {
      clearActionTimer(actionId);
      const timer = window.setTimeout(() => {
        if (disposed) return;
        const cur = actionUiStates.get(actionId);
        if (cur?.phase === 'confirm') {
          actionUiStates.delete(actionId);
          render();
        }
      }, ACTION_CONFIRM_TIMEOUT_MS);
      actionUiStates.set(actionId, { phase: 'confirm', timer });
      patchLiveActionButton(actionId);
      return;
    }

    clearActionTimer(actionId);
    actionUiStates.set(actionId, { phase: 'running', timer: null });
    patchLiveActionButton(actionId);

    let result: { ok: boolean; reason?: string };
    try {
      result = await executeQuickAction(def, {
        composerBox: currentComposerBox,
        getCommandsService: resolveCommandsService,
        locale,
      });
    } catch (err) {
      result = { ok: false, reason: err instanceof Error ? err.message : String(err) };
    }
    if (disposed) return;

    if (result.ok) {
      actionUiStates.delete(actionId);
      if (def.closeOnRun) {
        isPinned = false;
        hover.clearAll();
        setOpen(false);
        findComposerEditor(currentComposerBox)?.focus({ preventScroll: true });
      }
      render();
      return;
    }

    const timer = window.setTimeout(() => {
      if (disposed) return;
      const cur = actionUiStates.get(actionId);
      if (cur?.phase === 'error') {
        actionUiStates.delete(actionId);
        render();
      }
    }, ACTION_ERROR_HINT_MS);
    actionUiStates.set(actionId, { phase: 'error', hint: result.reason, timer });
    patchLiveActionButton(actionId);
  };

  const handleToolbarUpdateDismiss = async (): Promise<void> => {
    if (disposed || updateUi.phase === 'applying' || !updateStatus) return;
    const targetVer = updateStatus.latestVersion;
    if (targetVer) {
      updateStatus = { ...updateStatus, dismissedVersion: targetVer };
      emitLocalUpdateStatus(updateStatus);
      render();
    }
    if (!isDaemonRpcAvailable()) return;
    try {
      const res = await callDaemon('update.dismiss', { version: targetVer ?? undefined });
      if (disposed) return;
      if (res.updateStatus) {
        updateStatus = res.updateStatus;
        emitLocalUpdateStatus(res.updateStatus);
        render();
      }
    } catch {
      // Keep optimistic local dismissal if RPC fails transiently.
    }
  };

  const handleToolbarUpdateApply = async (): Promise<void> => {
    if (disposed || updateUi.phase === 'applying' || !isDaemonRpcAvailable()) return;
    if (updateErrTimer !== null) {
      window.clearTimeout(updateErrTimer);
      updateErrTimer = null;
    }
    clearUpdateReloadTimer();
    const initialProg: UpdateProgressSnapshot = {
      stage: 'manifest',
      stepIndex: 0,
      targetVersion: updateStatus?.latestVersion ?? null,
      assetName: null,
      barPct: null,
      downloadPct: null,
      receivedBytes: 0,
      totalBytes: null,
      updatedAt: Date.now(),
    };
    updateUi = {
      ...updateUi,
      phase: 'applying',
      error: undefined,
      progress: initialProg,
      reloadTimedOut: false,
    };
    emitLocalUpdateProgress(initialProg);
    render();
    try {
      const res = await callDaemon('update.apply', undefined);
      if (disposed) return;
      if (res.ok) {
        const doneProg: UpdateProgressSnapshot | null = res.applied
          ? {
              ...(updateUi.progress ?? initialProg),
              stage: 'done',
              stepIndex: 4,
              targetVersion: res.version ?? updateStatus?.latestVersion ?? null,
              barPct: 100,
              downloadPct: 100,
              error: undefined,
              updatedAt: Date.now(),
            }
          : null;
        updateUi = { phase: 'idle', progress: doneProg, reloadTimedOut: false };
        if (doneProg) {
          scheduleUpdateReloadTimeout();
        } else {
          clearUpdateReloadTimer();
        }
        emitLocalUpdateProgress(doneProg);
        const cleared: UpdateStatusSnapshot = {
          currentVersion: res.version ?? updateStatus?.currentVersion ?? null,
          latestVersion: res.version ?? updateStatus?.latestVersion ?? null,
          updateAvailable: false,
          hashChanged: false,
          releaseUrl: updateStatus?.releaseUrl ?? '',
          checkedAt: updateStatus?.checkedAt ?? Date.now(),
          dismissedVersion: null,
        };
        updateStatus = cleared;
        emitLocalUpdateStatus(cleared);
        render();
        return;
      }
      const errRaw = res.error || res.message;
      const errStep: 0 | 1 | 2 | 3 =
        (updateUi.progress?.stepIndex ?? 1) > 3
          ? 3
          : ((updateUi.progress?.stepIndex ?? 1) as 0 | 1 | 2 | 3);
      const errProg: UpdateProgressSnapshot = {
        ...(updateUi.progress ?? initialProg),
        stage: 'error',
        stepIndex: errStep,
        barPct: updateUi.progress?.barPct ?? 40,
        error: errRaw,
        updatedAt: Date.now(),
      };
      updateUi = {
        ...updateUi,
        phase: 'error',
        error: formatUpdateErrorMessage(errRaw, locale, 'apply'),
        progress: errProg,
      };
      emitLocalUpdateProgress(errProg);
      render();
      updateErrTimer = window.setTimeout(() => {
        updateErrTimer = null;
        if (!disposed && updateUi.phase === 'error') {
          updateUi = { ...updateUi, phase: 'idle', error: undefined, progress: null };
          render();
        }
      }, 8_000);
    } catch (err) {
      if (disposed) return;
      const errRaw = err instanceof Error ? err.message : String(err);
      const errStep: 0 | 1 | 2 | 3 =
        (updateUi.progress?.stepIndex ?? 1) > 3
          ? 3
          : ((updateUi.progress?.stepIndex ?? 1) as 0 | 1 | 2 | 3);
      const errProg: UpdateProgressSnapshot = {
        ...(updateUi.progress ?? initialProg),
        stage: 'error',
        stepIndex: errStep,
        barPct: updateUi.progress?.barPct ?? 40,
        error: errRaw,
        updatedAt: Date.now(),
      };
      updateUi = {
        ...updateUi,
        phase: 'error',
        error: formatUpdateErrorMessage(errRaw, locale, 'apply'),
        progress: errProg,
      };
      emitLocalUpdateProgress(errProg);
      render();
      updateErrTimer = window.setTimeout(() => {
        updateErrTimer = null;
        if (!disposed && updateUi.phase === 'error') {
          updateUi = { ...updateUi, phase: 'idle', error: undefined, progress: null };
          render();
        }
      }, 8_000);
    }
  };

  const ensureElements = (
    knownMount?: ReturnType<typeof findToolbarMount>
  ): { triggerEl: HTMLButtonElement; cardEl: HTMLDivElement } | null => {
    const mount = knownMount !== undefined ? knownMount : findToolbarMount();
    if (!mount) {
      observeComposerBox(null);
      isPinned = false;
      hover.clearAll();
      setOpen(false);
      document.getElementById(TOOLBAR_BTN_ID)?.remove();
      return null;
    }

    observeComposerBox(mount.composerBox);

    let triggerEl = document.getElementById(TOOLBAR_BTN_ID) as HTMLButtonElement | null;
    if (!triggerEl) {
      triggerEl = document.createElement('button');
      triggerEl.id = TOOLBAR_BTN_ID;
      triggerEl.type = 'button';
      triggerEl.className = 'agt-toolbar-btn';
      triggerEl.setAttribute('data-agt-i18n-ignore', 'true');
      triggerEl.setAttribute('aria-controls', TOOLBAR_CARD_ID);
      triggerEl.setAttribute('aria-expanded', String(isOpen));
      triggerEl.setAttribute('data-open', String(isOpen));
      triggerEl.addEventListener('mouseenter', hover.scheduleOpen);
      triggerEl.addEventListener('mouseleave', hover.onTriggerLeave);
      triggerEl.addEventListener('click', (e) => {
        e.stopPropagation();
        if (disposed) return;
        hover.clearAll();
        if (isPinned) {
          isPinned = false;
          setOpen(false);
        } else {
          isPinned = true;
          setOpen(true);
        }
      });
    }

    if (triggerEl.parentElement !== mount.parent) {
      mount.parent.insertBefore(triggerEl, mount.anchor);
    }

    let cardEl = document.getElementById(TOOLBAR_CARD_ID) as HTMLDivElement | null;
    if (!cardEl && document.body) {
      cardEl = document.createElement('div');
      cardEl.id = TOOLBAR_CARD_ID;
      cardEl.className = 'agt-toolbar-card';
      cardEl.setAttribute('data-agt-i18n-ignore', 'true');
      if (isOpen) {
        cardEl.setAttribute('role', 'dialog');
      }
      cardEl.setAttribute('aria-label', toolbarStrings.cardAriaLabel);
      cardEl.setAttribute('aria-hidden', String(!isOpen));
      cardEl.setAttribute('data-open', String(isOpen));
      cardEl.inert = !isOpen;
      cardEl.addEventListener('mouseenter', hover.scheduleOpen);
      cardEl.addEventListener('mouseleave', hover.onCardLeave);
      cardEl.addEventListener('click', (e) => {
        e.stopPropagation();
        const target = e.target as HTMLElement | null;
        const toolbarCmd = target
          ?.closest<HTMLElement>('[data-agt-toolbar-cmd]')
          ?.getAttribute('data-agt-toolbar-cmd');
        if (toolbarCmd === 'refresh') {
          void poller
            ?.manualRefresh()
            .then(() => {
              if (!disposed && poller.getSyncStatus() === 'idle') {
                flashSyncLabel();
              }
            })
            .finally(() => {
              if (!disposed) refreshQuotaUsage(true);
            });
          return;
        }
        if (toolbarCmd === 'update-notes') {
          updateUi = { ...updateUi, notesOpen: !updateUi.notesOpen };
          render();
          return;
        }
        if (toolbarCmd === 'update-dismiss') {
          void handleToolbarUpdateDismiss();
          return;
        }
        if (toolbarCmd === 'update-clear-done') {
          clearUpdateReloadTimer();
          updateUi = { phase: 'idle', progress: null, reloadTimedOut: false };
          emitLocalUpdateProgress(null);
          render();
          return;
        }
        if (toolbarCmd === 'update-apply') {
          void handleToolbarUpdateApply();
          return;
        }
        if (toolbarCmd === 'open-account') {
          isPinned = false;
          hover.clearAll();
          setOpen(false);
          openAccountSettingsScreen();
          return;
        }
        const actionBtn = target?.closest<HTMLElement>('[data-agt-quick-action]');
        const actionId = actionBtn?.getAttribute('data-agt-quick-action');
        if (actionId) {
          void handleQuickActionClick(actionId);
          return;
        }
        handleSparklinePointer(e);
      });
      cardEl.addEventListener('mousemove', (e) => {
        handleSparklinePointer(e);
      });
      cardEl.addEventListener('mouseover', (e) => {
        if (cardDirty && isOpen && cardEl && !isSubPopoverHovered(cardEl)) {
          render({ skipContextSync: true });
        }
        const targetEl = e.target as HTMLElement | null;
        const catTarget = targetEl?.closest<HTMLElement>('[data-cat-row], .agt-ctx-seg[data-cat]');
        const ctxEl = cardEl?.querySelector<HTMLElement>('.agt-ctx');
        if (!ctxEl) return;
        const cat = catTarget?.getAttribute('data-cat-row') ?? catTarget?.getAttribute('data-cat');
        if (cat) {
          if (ctxEl.getAttribute('data-active-cat') !== cat) {
            ctxEl.setAttribute('data-active-cat', cat);
          }
        } else if (ctxEl.hasAttribute('data-active-cat')) {
          ctxEl.removeAttribute('data-active-cat');
        }
      });
      cardEl.addEventListener('mouseleave', () => {
        cardEl?.querySelector<HTMLElement>('.agt-ctx')?.removeAttribute('data-active-cat');
        resetSparklinePointer(cardEl);
      });
      document.body.appendChild(cardEl);
    }

    if (!cardEl) return null;
    return { triggerEl, cardEl };
  };

  const render = (opts?: {
    mount?: ReturnType<typeof findToolbarMount>;
    skipContextSync?: boolean;
  }) => {
    if (isStaleGeneration()) {
      dispose();
      return;
    }
    if (disposed) return;
    const mount = opts?.mount !== undefined ? opts.mount : findToolbarMount();
    if (mount) {
      observeComposerBox(mount.composerBox);
      if (!opts?.skipContextSync) {
        syncContextFromHost(mount.composerBox);
      }
    }

    const groups = poller?.getGroups() ?? null;
    const hasGroups = Boolean(groups && groups.length > 0);
    if (!hasGroups && !lastContext) {
      document.getElementById(TOOLBAR_BTN_ID)?.remove();
      document.getElementById(TOOLBAR_CARD_ID)?.remove();
      lastTriggerEl = null;
      lastTriggerHtml = '';
      lastCardEl = null;
      lastCardHtml = '';
      return;
    }

    const modelLabel = readSelectedModelLabel(mount?.composerBox ?? currentComposerBox);
    lastModelLabel = modelLabel;
    const activeIdx = hasGroups ? Math.max(0, matchActiveQuotaGroupIndex(groups!, modelLabel)) : -1;
    const activeGroup = hasGroups && activeIdx >= 0 ? (groups![activeIdx] ?? null) : null;

    const els = ensureElements(mount);
    if (!els) return;

    const nowMs = Date.now();
    const showUpdateNotice = shouldShowToolbarUpdateNotice(updateStatus);
    const nextAriaLabel = formatTriggerAriaLabel(
      activeGroup,
      lastContext,
      showUpdateNotice ? updateStatus?.latestVersion : null,
      locale
    );
    if (els.triggerEl.getAttribute('aria-label') !== nextAriaLabel) {
      els.triggerEl.setAttribute('aria-label', nextAriaLabel);
    }
    const nextTriggerHtml = renderTriggerHtml(activeGroup, lastContext, showUpdateNotice, locale);
    const triggerElChanged = els.triggerEl !== lastTriggerEl;
    if (triggerElChanged || nextTriggerHtml !== lastTriggerHtml) {
      const sameScope = !triggerElChanged && activeCid === lastTriggerScopeKey;
      const prevArcDash = sameScope
        ? els.triggerEl.querySelector('.agt-toolbar-gauge-arc')?.getAttribute('stroke-dasharray') ??
          null
        : null;
      els.triggerEl.innerHTML = nextTriggerHtml;
      lastTriggerEl = els.triggerEl;
      lastTriggerHtml = nextTriggerHtml;
      lastTriggerScopeKey = activeCid;
      applyDigitRoll(els.triggerEl, { scopeKey: activeCid });
      if (prevArcDash && !isDigitRollDisabled()) {
        const nextArc = els.triggerEl.querySelector<SVGElement>('.agt-toolbar-gauge-arc');
        const nextArcDash = nextArc?.getAttribute('stroke-dasharray') ?? null;
        if (
          nextArc &&
          nextArcDash &&
          prevArcDash !== nextArcDash &&
          typeof nextArc.animate === 'function'
        ) {
          nextArc.animate(
            [{ strokeDasharray: prevArcDash }, { strokeDasharray: nextArcDash }],
            { duration: 260, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }
          );
        }
      }
    } else if (activeCid !== lastTriggerScopeKey) {
      lastTriggerScopeKey = activeCid;
      applyDigitRoll(els.triggerEl, { scopeKey: activeCid, animate: false });
    }
    const hasBusyQuickAction = Array.from(actionUiStates.values()).some(
      (st) => st.phase === 'running'
    );
    if (!(poller?.isManualRefreshing() ?? false) && !hasBusyQuickAction) {
      if (!isOpen || isSubPopoverHovered(els.cardEl)) {
        cardDirty = true;
      } else {
        cardDirty = false;
        const actionEnv = config.toolbar.actions
          ? buildActionEnv(mount?.composerBox ?? currentComposerBox)
          : null;
        lastActionEnvSig = actionEnv
          ? `${actionEnv.hasEditor ? 1 : 0}|${actionEnv.hasDraft ? 1 : 0}|${actionEnv.isRunning ? 1 : 0}|${actionEnv.isCompacting ? 1 : 0}`
          : '';
        const inlineActions = actionEnv
          ? resolveQuickActions(BUILTIN_ACTIONS, actionEnv, 'toolbar-context')
          : [];
        const footerActions = actionEnv
          ? resolveQuickActions(BUILTIN_ACTIONS, actionEnv, 'toolbar-footer')
          : [];
        const wasVisible = els.cardEl.getAttribute('data-open') === 'true';
        const nextCardHtml = renderCardHtml(
          groups,
          activeIdx,
          modelLabel,
          lastContext,
          config,
          poller?.getLastFetchAt() ?? 0,
          nowMs,
          poller?.getSyncStatus() ?? 'idle',
          inlineActions,
          footerActions,
          actionUiStates,
          updateStatus,
          updateUi,
          isDaemonRpcAvailable(),
          lastQuotaUsage,
          lastTelemetry
        );
        if (els.cardEl !== lastCardEl || nextCardHtml !== lastCardHtml) {
          els.cardEl.innerHTML = nextCardHtml;
          lastCardEl = els.cardEl;
          lastCardHtml = nextCardHtml;
          lastCardScopeKey = activeCid;
          applyDigitRoll(els.cardEl, {
            scopeKey: activeCid,
            animate: wasVisible,
          });
        } else if (activeCid !== lastCardScopeKey) {
          lastCardScopeKey = activeCid;
          applyDigitRoll(els.cardEl, {
            scopeKey: activeCid,
            animate: false,
          });
        }
      }
    }
    if (isOpen) positionCard();
  };

  const checkDomAndModel = () => {
    if (isStaleGeneration()) {
      dispose();
      return;
    }
    if (disposed || document.hidden) return;
    const mount = findToolbarMount();
    const ctxChanged = syncContextFromHost(mount?.composerBox ?? null);
    poller?.ensureInitialFetch();

    const hasGroups = Boolean(poller?.getGroups()?.length);
    if (!hasGroups && !lastContext) return;

    const triggerEl = document.getElementById(TOOLBAR_BTN_ID);
    const needsRemount = Boolean(
      (mount && (!triggerEl || triggerEl.parentElement !== mount.parent)) ||
        (!mount && triggerEl)
    );
    const curModel = readSelectedModelLabel(mount?.composerBox ?? currentComposerBox);
    let actionEnvChanged = false;
    if (isOpen && config.toolbar.actions && !hasBusyAction()) {
      const box = mount?.composerBox ?? currentComposerBox;
      const editor = findComposerEditor(box);
      const nextSig = `${editor ? 1 : 0}|${hasComposerDraft(box, editor) ? 1 : 0}|${isComposerRunning(box) ? 1 : 0}|${isComposerCompacting(box, subscribedProvider) ? 1 : 0}`;
      actionEnvChanged = nextSig !== lastActionEnvSig;
    }
    if (needsRemount || ctxChanged || actionEnvChanged || (curModel && curModel !== lastModelLabel)) {
      render({ mount, skipContextSync: true });
    } else if (isOpen) {
      positionCard();
    }
  };

  let unsubBodyDom: (() => void) | null = null;
  const onBodyDomMutate = () => {
    if (isStaleGeneration()) {
      dispose();
      return;
    }
    if (disposed || obsTimer !== null) return;
    obsTimer = window.setTimeout(() => {
      obsTimer = null;
      checkDomAndModel();
    }, 250);
  };

  const onWake = () => {
    if (isStaleGeneration()) {
      dispose();
      return;
    }
    if (disposed || document.hidden) return;
    const mount = findToolbarMount();
    const ctxChanged = syncContextFromHost(mount?.composerBox ?? null);
    if (poller) {
      poller.onWake(ctxChanged);
    } else if (ctxChanged) {
      render();
    }
  };

  const onDocClick = (e: MouseEvent) => {
    if (isStaleGeneration()) {
      dispose();
      return;
    }
    if (disposed) return;
    const target = e.target as Node | null;
    const triggerEl = document.getElementById(TOOLBAR_BTN_ID);
    const cardEl = document.getElementById(TOOLBAR_CARD_ID);
    if (
      !hasBusyAction() &&
      (isPinned || isOpen) &&
      target &&
      !triggerEl?.contains(target) &&
      !cardEl?.contains(target)
    ) {
      isPinned = false;
      hover.clearAll();
      setOpen(false);
    }

    if (clickTimer !== null) window.clearTimeout(clickTimer);
    clickTimer = window.setTimeout(() => {
      clickTimer = null;
      checkDomAndModel();
    }, 120);
  };

  const onPopState = () => {
    if (isStaleGeneration()) {
      dispose();
      return;
    }
    if (disposed) return;
    isPinned = false;
    hover.clearAll();
    setOpen(false);
    if (clickTimer !== null) window.clearTimeout(clickTimer);
    clickTimer = window.setTimeout(() => {
      clickTimer = null;
      checkDomAndModel();
    }, 120);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (isStaleGeneration()) {
      dispose();
      return;
    }
    if (e.key === 'Escape' && (isOpen || isPinned)) {
      const cardEl = document.getElementById(TOOLBAR_CARD_ID);
      const triggerEl = document.getElementById(TOOLBAR_BTN_ID) as HTMLButtonElement | null;
      const focusInsideCard = Boolean(
        cardEl && document.activeElement && cardEl.contains(document.activeElement)
      );
      isPinned = false;
      hover.clearAll();
      setOpen(false);
      if (focusInsideCard) {
        triggerEl?.focus({ preventScroll: true });
      }
    }
  };

  const onWindowBlur = () => {
    if (isStaleGeneration()) {
      dispose();
      return;
    }
    if (disposed || isPinned || !isOpen) return;
    hover.clearAll();
    setOpen(false);
  };

  let viewportRafId: number | null = null;
  const onViewportChange = (ev?: Event) => {
    if (isStaleGeneration()) {
      dispose();
      return;
    }
    if (disposed || !isOpen || viewportRafId !== null) return;
    if (ev && ev.type === 'scroll') {
      const target = ev.target;
      if (
        target instanceof Node &&
        target !== document &&
        target !== document.documentElement &&
        target !== document.body &&
        currentComposerBox &&
        !target.contains(currentComposerBox)
      ) {
        return;
      }
    }
    viewportRafId = window.requestAnimationFrame(() => {
      viewportRafId = null;
      if (!disposed && !isStaleGeneration() && isOpen) {
        positionCard();
      }
    });
  };

  const patchToolbarUpdateProgressDom = (): boolean => {
    if (!isOpen || !updateStatus) return false;
    const cardEl = document.getElementById(TOOLBAR_CARD_ID);
    if (!cardEl) return false;
    const trackEl = cardEl.querySelector<HTMLElement>('[data-agt-toolbar-update-progress]');
    const barEl = cardEl.querySelector<HTMLElement>('.agt-update-bar');
    if (!trackEl || !barEl) return false;
    const view = resolveToolbarUpdateProgressView(updateStatus, updateUi, locale, toolbarStrings);
    const textEl = barEl.querySelector<HTMLElement>('.agt-update-text');
    if (textEl) {
      textEl.textContent = view.titleText;
      textEl.title = view.titleText;
    }
    const infoEl = barEl.querySelector<HTMLElement>('.agt-update-info');
    let curEl = barEl.querySelector<HTMLElement>('.agt-update-cur');
    if (view.metaText) {
      if (!curEl && infoEl) {
        curEl = document.createElement('span');
        curEl.className = 'agt-update-cur';
        infoEl.appendChild(curEl);
      }
      if (curEl) curEl.textContent = view.metaText;
    } else {
      curEl?.remove();
    }
    const dotEl = barEl.querySelector<HTMLElement>('.agt-update-dot');
    if (dotEl) dotEl.setAttribute('data-pulse', view.pulse ? 'true' : 'false');
    trackEl.setAttribute('data-tone', view.tone);
    const fillEl = trackEl.querySelector<HTMLElement>('.agt-update-progress-fill');
    const indet = view.barPct === null;
    if (indet) trackEl.removeAttribute('aria-valuenow');
    else trackEl.setAttribute('aria-valuenow', String(Math.round(view.barPct ?? 0)));
    if (fillEl) {
      fillEl.setAttribute('data-indeterminate', indet ? 'true' : 'false');
      fillEl.style.width = indet ? '' : `${Math.max(0, Math.min(100, view.barPct ?? 0))}%`;
    }
    lastCardHtml = '';
    return true;
  };

  const unsubscribeUpdateProgress = subscribeUpdateProgress((nextProgress) => {
    if (isInactive()) return;
    const prevActive = isActiveProgress(updateUi.progress);
    const nextActive = isActiveProgress(nextProgress);
    if (nextActive) {
      clearUpdateReloadTimer();
      updateUi = {
        ...updateUi,
        phase: 'applying',
        error: undefined,
        progress: nextProgress,
        reloadTimedOut: false,
      };
    } else if (nextProgress?.stage === 'error') {
      clearUpdateReloadTimer();
      updateUi = {
        ...updateUi,
        phase: 'error',
        error: formatUpdateErrorMessage(nextProgress.error, locale, 'apply'),
        progress: nextProgress,
        reloadTimedOut: false,
      };
    } else if (nextProgress?.stage === 'done') {
      updateUi = {
        ...updateUi,
        phase: 'idle',
        error: undefined,
        progress: nextProgress,
        reloadTimedOut: false,
      };
      scheduleUpdateReloadTimeout();
    } else {
      clearUpdateReloadTimer();
      updateUi = {
        ...updateUi,
        phase: 'idle',
        error: undefined,
        progress: null,
        reloadTimedOut: false,
      };
    }
    if (prevActive && nextActive && patchToolbarUpdateProgressDom()) {
      return;
    }
    render();
  });

  const unsubscribeUpdate = subscribeUpdateStatus((nextStatus) => {
    if (isInactive()) return;
    const prevLatest = updateStatus?.latestVersion ?? null;
    updateStatus = nextStatus;
    if (!shouldShowToolbarUpdateNotice(nextStatus)) {
      if (updateUi.progress?.stage !== 'done') {
        updateUi = { phase: 'idle', progress: null };
      }
    } else if (prevLatest !== (nextStatus?.latestVersion ?? null)) {
      updateUi = { ...updateUi, notesOpen: false };
    }
    render();
  });

  const unsubscribeTelemetry = config.toolbar.context
    ? sharedTelemetryStore.subscribe((cid) => {
        if (isInactive() || document.hidden || !activeCid || cid !== activeCid) return;
        const box = currentComposerBox?.isConnected
          ? currentComposerBox
          : (findToolbarMount()?.composerBox ?? null);
        if (syncContextFromHost(box, { skipTelemetryRequest: true })) {
          render();
        }
      })
    : () => {};

  const closeCardNow = () => {
    if (disposed || (!isOpen && !isPinned)) return;
    isPinned = false;
    hover.clearAll();
    setOpen(false);
  };

  const unsubToolbarOverlay = registerOverlay('toolbar-card', closeCardNow);

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    unsubToolbarOverlay();
    unsubscribeUpdate();
    unsubscribeUpdateProgress();
    unsubscribeTelemetry();
    poller?.dispose();
    detachContextProvider();
    clearTelemetryRetryTimer();
    unsubBodyDom?.();
    unsubBodyDom = null;
    composerResizeObserver?.disconnect();
    composerResizeObserver = null;
    hover.clearAll();
    clearAllActionTimers();
    if (updateErrTimer !== null) {
      window.clearTimeout(updateErrTimer);
      updateErrTimer = null;
    }
    clearUpdateReloadTimer();
    if (tickTimer !== null) {
      window.clearInterval(tickTimer);
      tickTimer = null;
    }
    if (obsTimer !== null) window.clearTimeout(obsTimer);
    if (clickTimer !== null) window.clearTimeout(clickTimer);
    if (ctxTimer !== null) window.clearTimeout(ctxTimer);
    if (viewportRafId !== null) {
      window.cancelAnimationFrame(viewportRafId);
      viewportRafId = null;
    }
    document.removeEventListener('visibilitychange', onWake);
    window.removeEventListener('focus', onWake);
    window.removeEventListener('blur', onWindowBlur);
    document.removeEventListener('click', onDocClick, true);
    window.removeEventListener('popstate', onPopState);
    document.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('resize', onViewportChange);
    window.removeEventListener('scroll', onViewportChange, true);
    for (const legacyId of LEGACY_TOOLBAR_IDS) {
      document.getElementById(legacyId)?.remove();
    }
    if (!isStaleGeneration()) {
      document.getElementById(TOOLBAR_BTN_ID)?.remove();
      document.getElementById(TOOLBAR_CARD_ID)?.remove();
    }
    lastTriggerEl = null;
    lastTriggerHtml = '';
    lastCardEl = null;
    lastCardHtml = '';
  };

  try {
    if (document.body) {
      unsubBodyDom = subscribeBodyChildList(onBodyDomMutate, {
        ignoreFloatingAndSidebar: true,
      });
    }
    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('focus', onWake);
    window.addEventListener('blur', onWindowBlur);
    document.addEventListener('click', onDocClick, true);
    window.addEventListener('popstate', onPopState);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('scroll', onViewportChange, { capture: true, passive: true });

    tickTimer = window.setInterval(() => {
      if (isStaleGeneration()) {
        dispose();
        return;
      }
      if (disposed || document.hidden) return;
      const mount = findToolbarMount();
      syncContextFromHost(mount?.composerBox ?? null);
      if (!poller?.getGroups()?.length && !lastContext) return;
      render();
      poller?.onTick();
    }, TICK_INTERVAL_MS);

    const initialMount = findToolbarMount();
    if (initialMount && syncContextFromHost(initialMount.composerBox)) {
      render();
    }
    if (initialUpdateProg?.stage === 'done') {
      scheduleUpdateReloadTimeout();
    }
    poller?.start();
  } catch (err) {
    dispose();
    throw err;
  }

  return {
    dispose,
    closeCard: closeCardNow,
  };
}
