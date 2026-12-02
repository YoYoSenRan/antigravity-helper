import type { ThemeConfig } from '../../shared/config.ts';
import {
  derivePetState,
  extractAgentPetSignals,
  getPetPresetMeta,
  normalizePetConfig,
  PET_CELEBRATE_WINDOW_MS,
  PET_ERROR_WINDOW_MS,
  PET_MOOD_META,
  PET_PRESET_IDS,
  PET_SLEEP_IDLE_MS,
  PET_TYPING_WINDOW_MS,
  type PetConfig,
  type PetDerivedState,
  type PetMood,
} from '../../shared/pet.ts';
import { extractTurnProgressSnapshot } from '../../shared/progress.ts';
import { extractRunningFromStoreState } from '../../shared/sidebar.ts';
import {
  detectHostThemeMode,
  findAgentStateManager,
  findComposerEditor,
  findHostReduxStore,
  findToolbarMount,
  getActiveConversationId,
  isComposerCompacting,
  isComposerRunning,
  readContextFromProvider,
  readEditorPlainText,
  SELECTORS,
  type AgentStateManager,
  type AgentStateProvider,
  type HostReduxStore,
} from '../host/adapter.ts';
import { executeQuickAction } from '../host/executor.ts';
import { callDaemon, isDaemonRpcAvailable } from '../host/rpc.ts';
import { createPetRenderer, type PetRenderer } from './pet-renderer.ts';

export const PET_STAGE_ID = 'agt-pet-stage';
export const PET_MENU_ID = 'agt-pet-ctx-menu';

const DISCOVER_DEBOUNCE_MS = 180;
const STATE_DEBOUNCE_MS = 70;
const HOVER_CAPSULE_DELAY_MS = 360;
const TOAST_DEFAULT_MS = 1_750;

export interface MountPetOptions {
  generation?: number;
}

export interface PetHandle {
  dispose: () => void;
  setConfig: (next: PetConfig) => void;
}

function resolveThemeMode(): 'light' | 'dark' {
  const attr = document.documentElement?.getAttribute('data-agt-theme');
  if (attr === 'light' || attr === 'dark') return attr;
  return detectHostThemeMode();
}

function isVisibleEl(el: HTMLElement | null): el is HTMLElement {
  if (!el || !el.isConnected) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

function findActiveComposerSurface(): {
  composerBox: HTMLElement | null;
  surfaceEl: HTMLElement;
} | null {
  const mount = findToolbarMount();
  if (mount?.composerBox && mount.composerBox.isConnected) {
    const surface =
      mount.composerBox.matches(SELECTORS.composerSurface)
        ? mount.composerBox
        : mount.composerBox.querySelector<HTMLElement>(SELECTORS.composerSurface) ??
          mount.composerBox.closest<HTMLElement>(SELECTORS.composerSurface);
    if (surface && isVisibleEl(surface)) {
      return { composerBox: mount.composerBox, surfaceEl: surface };
    }
  }

  try {
    const surfaces = Array.from(document.querySelectorAll<HTMLElement>(SELECTORS.composerSurface));
    for (const surface of surfaces) {
      if (isVisibleEl(surface)) {
        const box = surface.closest<HTMLElement>(SELECTORS.composerBox) ?? surface;
        return { composerBox: box, surfaceEl: surface };
      }
    }
  } catch {
    // Ignore transient DOM states.
  }
  return null;
}

function buildStageDom(isZh: boolean): {
  stageEl: HTMLDivElement;
  actorEl: HTMLDivElement;
  glowEl: HTMLDivElement;
  canvas: HTMLCanvasElement;
  hitboxEl: HTMLDivElement;
  toastEl: HTMLDivElement;
  compactBtn: HTMLButtonElement;
  capsuleEl: HTMLDivElement;
  capsuleDotEl: HTMLSpanElement;
  capsuleTextEl: HTMLSpanElement;
} {
  const stageEl = document.createElement('div');
  stageEl.id = PET_STAGE_ID;
  stageEl.setAttribute('data-agt-i18n-ignore', 'true');
  stageEl.setAttribute('data-mood', 'idle');
  stageEl.setAttribute('data-glow', 'true');
  stageEl.setAttribute('data-interact', 'true');
  stageEl.setAttribute('data-obstructed', 'false');

  const beamEl = document.createElement('div');
  beamEl.className = 'agt-pet-beam';
  beamEl.setAttribute('aria-hidden', 'true');

  const actorEl = document.createElement('div');
  actorEl.className = 'agt-pet-actor';

  const glowEl = document.createElement('div');
  glowEl.className = 'agt-pet-glow';
  glowEl.setAttribute('aria-hidden', 'true');

  const canvas = document.createElement('canvas');
  canvas.className = 'agt-pet-canvas';

  const hitboxEl = document.createElement('div');
  hitboxEl.className = 'agt-pet-hitbox';

  const toastEl = document.createElement('div');
  toastEl.className = 'agt-pet-toast';

  const compactBtn = document.createElement('button');
  compactBtn.type = 'button';
  compactBtn.className = 'agt-pet-action-bubble';
  compactBtn.textContent = isZh ? '上下文快满 · 点我压缩' : 'Context high · /compact';

  const capsuleEl = document.createElement('div');
  capsuleEl.className = 'agt-pet-capsule';
  const capsuleDotEl = document.createElement('span');
  capsuleDotEl.className = 'agt-pet-capsule-dot';
  const capsuleTextEl = document.createElement('span');
  capsuleEl.append(capsuleDotEl, capsuleTextEl);

  actorEl.append(glowEl, canvas, hitboxEl, toastEl, compactBtn, capsuleEl);
  stageEl.append(beamEl, actorEl);

  return {
    stageEl,
    actorEl,
    glowEl,
    canvas,
    hitboxEl,
    toastEl,
    compactBtn,
    capsuleEl,
    capsuleDotEl,
    capsuleTextEl,
  };
}

/**
 * Mounts the low-profile muted pixel companion on the active composer top border.
 * Completely dormant (zero DOM / zero observers / zero timers) when disabled in config.
 */
export function mountPet(themeConfig: ThemeConfig, opts: MountPetOptions = {}): PetHandle {
  let disposed = false;
  let petConfig: PetConfig = normalizePetConfig(themeConfig.pet);
  const locale: 'zh' | 'en' = themeConfig.i18n.enabled ? 'zh' : 'en';
  const isZh = locale === 'zh';

  const isStale = (): boolean =>
    disposed || (opts.generation !== undefined && globalThis.__AGT_GEN__ !== opts.generation);

  document.getElementById(PET_STAGE_ID)?.remove();
  document.getElementById(PET_MENU_ID)?.remove();

  // Active runtime state (all torn down cleanly when disabled or disposed)
  let activeRunning = false;
  let stageRefs: ReturnType<typeof buildStageDom> | null = null;
  let menuEl: HTMLDivElement | null = null;
  let renderer: PetRenderer | null = null;

  let currentComposerBox: HTMLElement | null = null;
  let currentSurfaceEl: HTMLElement | null = null;
  let currentEditorEl: HTMLElement | null = null;
  let currentUpperSlotEl: HTMLElement | null = null;
  let currentCid: string | null = null;

  let cachedAgentMgr: AgentStateManager | null = null;
  let subscribedProvider: AgentStateProvider | null = null;
  let unsubProvider: () => void = () => {};

  let hostStore: HostReduxStore | null = null;
  let unsubStore: () => void = () => {};

  let domObserver: MutationObserver | null = null;
  let themeObserver: MutationObserver | null = null;
  let surfaceResizeObserver: ResizeObserver | null = null;
  let slotResizeObserver: ResizeObserver | null = null;
  let intersectionObserver: IntersectionObserver | null = null;

  let discoverTimer: number | null = null;
  let stateTimer: number | null = null;
  let windowBoundaryTimer: number | null = null;
  let toastTimer: number | null = null;
  let hoverTimer: number | null = null;

  let obstructed = false;
  let hovering = false;
  let dragging = false;
  let forceSleepUntil = 0;
  let lastTypeAt = 0;
  let lastActivityAt = Date.now();
  let lastCompleteAt = 0;
  let lastErrorAt = 0;
  let wasTurnActive = false;
  let lastOtherRunning = 0;
  let lastMood: PetMood = 'idle';
  let lastStateSig = '';
  let lastDerived: PetDerivedState | null = null;

  const clearTimer = (id: number | null): null => {
    if (id !== null) window.clearTimeout(id);
    return null;
  };

  const closeMenu = () => {
    if (menuEl) {
      menuEl.setAttribute('data-open', 'false');
    }
  };

  const showToast = (text: string, durationMs = TOAST_DEFAULT_MS) => {
    if (!stageRefs || !petConfig.toast || !text || obstructed) return;
    if (stageRefs.compactBtn.getAttribute('data-visible') === 'true') return;
    stageRefs.toastEl.textContent = text;
    stageRefs.toastEl.setAttribute('data-visible', 'true');
    toastTimer = clearTimer(toastTimer);
    toastTimer = window.setTimeout(() => {
      toastTimer = null;
      stageRefs?.toastEl.setAttribute('data-visible', 'false');
    }, durationMs);
  };

  const persistPetPatch = (patch: Partial<PetConfig>) => {
    petConfig = normalizePetConfig({ ...petConfig, ...patch });
    renderer?.setConfig(petConfig);
    if (!petConfig.toast && stageRefs) {
      stageRefs.toastEl.setAttribute('data-visible', 'false');
      stageRefs.compactBtn.setAttribute('data-visible', 'false');
    }
    scheduleStateSync();
    if (isDaemonRpcAvailable()) {
      void callDaemon('config.update', { pet: patch }).catch(() => {});
    }
  };

  const detachEditorListeners = () => {
    if (!currentEditorEl) return;
    currentEditorEl.removeEventListener('input', onEditorInput);
    currentEditorEl.removeEventListener('paste', onEditorPaste);
    currentEditorEl = null;
  };

  const detachProvider = () => {
    try {
      unsubProvider();
    } catch {
      // Ignore host cleanup errors.
    }
    unsubProvider = () => {};
    subscribedProvider = null;
  };

  const onEditorInput = () => {
    if (isStale() || !activeRunning) return;
    const now = Date.now();
    lastTypeAt = now;
    lastActivityAt = now;
    forceSleepUntil = 0;
    const txt = readEditorPlainText(currentEditorEl);
    if (txt.startsWith('/')) {
      renderer?.triggerSlashAlert();
    }
    renderer?.triggerTypingTap();
    scheduleStateSync();
  };

  const onEditorPaste = () => {
    if (isStale() || !activeRunning) return;
    const now = Date.now();
    lastTypeAt = now;
    lastActivityAt = now;
    forceSleepUntil = 0;
    renderer?.triggerPasteHop();
    showToast(isZh ? '收到粘贴内容' : 'Pasted content', 1_200);
    scheduleStateSync();
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!activeRunning || !petConfig.interact) return;
    renderer?.setPointerPos(e.clientX, e.clientY);
  };

  const onDocClick = (e: MouseEvent) => {
    if (!menuEl || menuEl.getAttribute('data-open') !== 'true') return;
    const target = e.target instanceof Node ? e.target : null;
    if (!target || !menuEl.contains(target)) {
      closeMenu();
    }
  };

  const onDocKeydown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') closeMenu();
  };

  const onVisibilityChange = () => {
    if (!activeRunning) return;
    renderer?.setVisible(!document.hidden);
    if (!document.hidden) scheduleStateSync();
  };

  const onWindowResize = () => {
    if (!activeRunning) return;
    renderer?.syncTrackWidth();
  };

  const scheduleBoundaryCheck = (nowMs: number, mood: PetMood) => {
    windowBoundaryTimer = clearTimer(windowBoundaryTimer);
    if (!activeRunning || document.hidden) return;

    let nextDelay: number | null = null;
    if (mood === 'typing') {
      nextDelay = Math.max(80, PET_TYPING_WINDOW_MS - (nowMs - lastTypeAt) + 40);
    } else if (mood === 'celebrate') {
      nextDelay = Math.max(80, PET_CELEBRATE_WINDOW_MS - (nowMs - lastCompleteAt) + 40);
    } else if (mood === 'error') {
      nextDelay = Math.max(80, PET_ERROR_WINDOW_MS - (nowMs - lastErrorAt) + 40);
    } else if (mood === 'idle') {
      const rem = PET_SLEEP_IDLE_MS - (nowMs - lastActivityAt);
      if (rem > 0) nextDelay = rem + 120;
    }

    if (nextDelay !== null) {
      windowBoundaryTimer = window.setTimeout(() => {
        windowBoundaryTimer = null;
        if (!isStale() && activeRunning) syncLiveState();
      }, nextDelay);
    }
  };

  const readOtherRunningCount = (activeCid: string | null): number => {
    if (!hostStore) {
      hostStore = findHostReduxStore(currentComposerBox);
      if (hostStore) {
        try {
          unsubStore = hostStore.subscribe(() => {
            if (!isStale() && activeRunning) scheduleStateSync();
          });
        } catch {
          unsubStore = () => {};
        }
      }
    }
    if (!hostStore) return 0;
    try {
      const running = extractRunningFromStoreState(hostStore.getState());
      let count = 0;
      const normActive = activeCid ? activeCid.toLowerCase() : '';
      for (const cid of running.keys()) {
        if (cid.toLowerCase() !== normActive) count += 1;
      }
      return count;
    } catch {
      return 0;
    }
  };

  const syncLiveState = () => {
    if (isStale() || !activeRunning || !stageRefs || !renderer) return;

    const nowMs = Date.now();
    const cid = getActiveConversationId(currentComposerBox);
    if (cid !== currentCid) {
      currentCid = cid;
      wasTurnActive = false;
      detachProvider();
    }

    if (cid && !subscribedProvider) {
      if (!cachedAgentMgr) {
        cachedAgentMgr = findAgentStateManager(currentComposerBox);
      }
      const provider = cachedAgentMgr?.peek(cid) ?? null;
      if (provider) {
        subscribedProvider = provider;
        try {
          const disp = provider.onDidChange?.(() => {
            if (!isStale() && activeRunning) scheduleStateSync();
          });
          if (typeof disp === 'function') {
            unsubProvider = disp;
          } else if (disp && typeof disp.dispose === 'function') {
            unsubProvider = () => disp.dispose();
          }
        } catch {
          unsubProvider = () => {};
        }
      }
    }

    const rawState = subscribedProvider?.getState?.() ?? null;
    const progress = extractTurnProgressSnapshot(rawState, nowMs);
    const agentSignals = extractAgentPetSignals(rawState);
    const ctxSnap = subscribedProvider ? readContextFromProvider(subscribedProvider) : null;
    const composerRunning = isComposerRunning(currentComposerBox);
    const compacting = isComposerCompacting(currentComposerBox, subscribedProvider);

    const turnNowActive =
      composerRunning ||
      compacting ||
      progress?.phase === 'running' ||
      progress?.phase === 'waiting' ||
      progress?.phase === 'compacting' ||
      agentSignals.hasActiveStep ||
      agentSignals.hasWaitingStep;

    if (turnNowActive) {
      lastActivityAt = nowMs;
      forceSleepUntil = 0;
    } else if (wasTurnActive) {
      lastActivityAt = nowMs;
      if (progress?.phase === 'error') {
        lastErrorAt = nowMs;
      } else {
        lastCompleteAt = nowMs;
      }
    }
    wasTurnActive = turnNowActive;

    const otherRunning = readOtherRunningCount(cid);
    if (otherRunning < lastOtherRunning) {
      renderer.triggerBgDoneFlag();
      showToast(isZh ? '后台会话已完成' : 'Background session done', 2_200);
    }
    lastOtherRunning = otherRunning;

    const effectiveIdleMs =
      nowMs < forceSleepUntil ? PET_SLEEP_IDLE_MS + 1_000 : nowMs - lastActivityAt;

    const ctxPct = ctxSnap ? (ctxSnap.pctExact ?? ctxSnap.pct) : null;
    const cacheHitPct =
      ctxSnap?.latestInputCache?.cacheHitPct ??
      (ctxSnap?.perf?.cacheHitRate !== null && ctxSnap?.perf?.cacheHitRate !== undefined
        ? ctxSnap.perf.cacheHitRate * 100
        : null);
    const latestTps = ctxSnap?.perf?.latestTps ?? ctxSnap?.perf?.avgTps ?? null;

    const derived = derivePetState({
      config: petConfig,
      progressPhase: progress?.phase ?? null,
      progressSubtitle: progress?.subtitle ?? '',
      isComposerRunning: composerRunning,
      isCompacting: compacting,
      agentSignals,
      otherRunningSessions: otherRunning,
      latestTps,
      ctxPct,
      cacheHitPct,
      msSinceLastType: nowMs - lastTypeAt,
      msSinceLastActivity: effectiveIdleMs,
      msSinceLastComplete: nowMs - lastCompleteAt,
      msSinceLastError: nowMs - lastErrorAt,
      localHour: new Date(nowMs).getHours(),
      obstructed,
      locale,
    });

    const tpsBucket = latestTps !== null ? Math.round(latestTps / 15) : -1;
    const sig = [
      derived.mood,
      derived.sidekickCount,
      derived.overclock ? 1 : 0,
      derived.ctxHeavy ? 1 : 0,
      derived.ctxNeedsCompact ? 1 : 0,
      derived.highCache ? 1 : 0,
      derived.nightCoffee ? 1 : 0,
      derived.capsuleText,
      tpsBucket,
      obstructed ? 1 : 0,
    ].join('|');

    if (sig !== lastStateSig) {
      lastStateSig = sig;
      const prevMood = lastMood;
      lastMood = derived.mood;
      lastDerived = derived;

      renderer.setDerivedState(derived, latestTps);
      stageRefs.capsuleDotEl.style.background = PET_MOOD_META[derived.mood].dot;
      stageRefs.capsuleTextEl.textContent = derived.capsuleText;
      stageRefs.compactBtn.setAttribute('data-visible', derived.ctxNeedsCompact ? 'true' : 'false');
      if (derived.ctxNeedsCompact) {
        stageRefs.toastEl.setAttribute('data-visible', 'false');
      }

      if (prevMood !== derived.mood) {
        const meta = PET_MOOD_META[derived.mood];
        const fallbackToast = isZh ? meta.toastZh : meta.toastEn;
        if (derived.mood.startsWith('tool_') && derived.detailLabel) {
          showToast(derived.detailLabel.slice(0, 26));
        } else if (fallbackToast) {
          showToast(fallbackToast);
        }
      }
    }

    scheduleBoundaryCheck(nowMs, derived.mood);
  };

  const scheduleStateSync = () => {
    if (!activeRunning || stateTimer !== null) return;
    stateTimer = window.setTimeout(() => {
      stateTimer = null;
      syncLiveState();
    }, STATE_DEBOUNCE_MS);
  };

  const bindComposerSurface = (composerBox: HTMLElement | null, surfaceEl: HTMLElement) => {
    if (!stageRefs || !renderer) return;

    const surfaceChanged = surfaceEl !== currentSurfaceEl || !stageRefs.stageEl.isConnected;
    currentComposerBox = composerBox;

    if (surfaceChanged) {
      currentSurfaceEl = surfaceEl;
      surfaceEl.appendChild(stageRefs.stageEl);

      surfaceResizeObserver?.disconnect();
      if (typeof ResizeObserver === 'function') {
        surfaceResizeObserver = new ResizeObserver(() => {
          if (!isStale() && activeRunning) renderer?.syncTrackWidth();
        });
        surfaceResizeObserver.observe(surfaceEl);
      }

      // Watch native .hidden-if-empty upper slot above .surface-composer to duck gracefully
      slotResizeObserver?.disconnect();
      const prevSib = surfaceEl.previousElementSibling;
      currentUpperSlotEl = prevSib instanceof HTMLElement ? prevSib : null;
      const checkUpperSlot = () => {
        const h = currentUpperSlotEl ? currentUpperSlotEl.getBoundingClientRect().height : 0;
        const nextObs = h > 2;
        if (nextObs !== obstructed) {
          obstructed = nextObs;
          renderer?.setObstructed(obstructed);
          if (obstructed && stageRefs) {
            stageRefs.capsuleEl.setAttribute('data-visible', 'false');
          }
          scheduleStateSync();
        }
      };
      if (currentUpperSlotEl && typeof ResizeObserver === 'function') {
        slotResizeObserver = new ResizeObserver(checkUpperSlot);
        slotResizeObserver.observe(currentUpperSlotEl);
      }
      checkUpperSlot();

      intersectionObserver?.disconnect();
      if (typeof IntersectionObserver === 'function') {
        intersectionObserver = new IntersectionObserver(
          (entries) => {
            const entry = entries[0];
            if (!entry) return;
            renderer?.setVisible(entry.isIntersecting && !document.hidden);
          },
          { threshold: 0.01 }
        );
        intersectionObserver.observe(surfaceEl);
      }

      renderer.syncTrackWidth();
    }

    const editor = findComposerEditor(composerBox);
    if (editor !== currentEditorEl) {
      detachEditorListeners();
      if (editor) {
        currentEditorEl = editor;
        editor.addEventListener('input', onEditorInput);
        editor.addEventListener('paste', onEditorPaste);
      }
    }

    scheduleStateSync();
  };

  const ensureMounted = () => {
    if (isStale() || !activeRunning) return;
    const found = findActiveComposerSurface();
    if (!found) return;
    bindComposerSurface(found.composerBox, found.surfaceEl);
  };

  const scheduleDiscover = () => {
    if (!activeRunning || discoverTimer !== null) return;
    discoverTimer = window.setTimeout(() => {
      discoverTimer = null;
      ensureMounted();
    }, DISCOVER_DEBOUNCE_MS);
  };

  const renderMenuItems = () => {
    if (!menuEl) return;
    const items: Array<{ act: string; label: string; glyph: string } | 'sep'> = [
      { act: 'pet', label: isZh ? '摸摸头' : 'Pat head', glyph: '♥' },
      { act: 'cycle-preset', label: isZh ? '切换下一套配色' : 'Next style preset', glyph: '↻' },
      {
        act: 'toggle-motion',
        label:
          petConfig.motion === 'dock'
            ? isZh
              ? '切换到顶边巡逻'
              : 'Enable gentle patrol'
            : isZh
              ? '切换回固定停靠'
              : 'Dock to right',
        glyph: '⇄',
      },
      {
        act: 'toggle-companions',
        label:
          petConfig.companions === 'side'
            ? isZh
              ? '仅显示单只主宠'
              : 'Main companion only'
            : isZh
              ? '开启身旁并行小伴'
              : 'Show side companions',
        glyph: '•',
      },
      'sep',
      {
        act: 'toggle-glow',
        label: petConfig.glow
          ? isZh
            ? '关闭活跃态微光'
            : 'Disable active glow'
          : isZh
            ? '开启活跃态微光'
            : 'Enable active glow',
        glyph: '✦',
      },
      { act: 'sleep', label: isZh ? '让它小憩一下' : 'Let it rest', glyph: 'zZ' },
    ];

    menuEl.innerHTML = items
      .map((item) => {
        if (item === 'sep') return '<div class="agt-pet-ctx-sep"></div>';
        return `<button type="button" class="agt-pet-ctx-item" data-act="${item.act}"><span>${item.label}</span><span>${item.glyph}</span></button>`;
      })
      .join('');
  };

  const startActive = () => {
    if (activeRunning || isStale()) return;
    activeRunning = true;

    stageRefs = buildStageDom(isZh);
    const initDerived = derivePetState({
      config: petConfig,
      progressPhase: null,
      progressSubtitle: '',
      isComposerRunning: false,
      isCompacting: false,
      agentSignals: {
        activeToolMood: null,
        activeToolName: '',
        plannerStreamingText: false,
        hasWaitingStep: false,
        hasActiveStep: false,
        backgroundTasks: 0,
      },
      otherRunningSessions: 0,
      latestTps: null,
      ctxPct: null,
      cacheHitPct: null,
      msSinceLastType: PET_TYPING_WINDOW_MS + 1,
      msSinceLastActivity: 0,
      msSinceLastComplete: PET_CELEBRATE_WINDOW_MS + 1,
      msSinceLastError: PET_ERROR_WINDOW_MS + 1,
      localHour: new Date().getHours(),
      obstructed: false,
      locale,
    });
    lastDerived = initDerived;

    renderer = createPetRenderer(
      {
        stageEl: stageRefs.stageEl,
        actorEl: stageRefs.actorEl,
        glowEl: stageRefs.glowEl,
        canvas: stageRefs.canvas,
      },
      petConfig,
      resolveThemeMode(),
      initDerived
    );

    menuEl = document.createElement('div');
    menuEl.id = PET_MENU_ID;
    menuEl.className = 'agt-pet-ctx-menu';
    menuEl.setAttribute('data-agt-i18n-ignore', 'true');
    menuEl.setAttribute('data-open', 'false');
    menuEl.addEventListener('click', (e) => {
      const target = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-act]') : null;
      if (!target) return;
      const act = target.getAttribute('data-act');
      closeMenu();
      if (act === 'pet') {
        lastActivityAt = Date.now();
        forceSleepUntil = 0;
        renderer?.triggerPat();
      } else if (act === 'cycle-preset') {
        const idx = PET_PRESET_IDS.indexOf(petConfig.preset);
        const nextPreset = PET_PRESET_IDS[(idx + 1) % PET_PRESET_IDS.length];
        persistPetPatch({ preset: nextPreset });
        const meta = getPetPresetMeta(nextPreset);
        showToast(isZh ? `风格：${meta.labelZh}` : `Style: ${meta.labelEn}`);
      } else if (act === 'toggle-motion') {
        persistPetPatch({ motion: petConfig.motion === 'dock' ? 'walk' : 'dock' });
      } else if (act === 'toggle-companions') {
        persistPetPatch({ companions: petConfig.companions === 'side' ? 'solo' : 'side' });
      } else if (act === 'toggle-glow') {
        persistPetPatch({ glow: !petConfig.glow });
      } else if (act === 'sleep') {
        forceSleepUntil = Date.now() + 180_000;
        syncLiveState();
      }
    });
    document.body?.appendChild(menuEl);

    const { hitboxEl, capsuleEl, compactBtn } = stageRefs;

    hitboxEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !petConfig.interact) return;
      e.preventDefault();
      e.stopPropagation();
      closeMenu();
      dragging = true;
      hitboxEl.setAttribute('data-dragging', 'true');
      capsuleEl.setAttribute('data-visible', 'false');
      try {
        hitboxEl.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic events without active pointer capture.
      }
      renderer?.startDrag(e.clientX, e.clientY);
    });

    hitboxEl.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      renderer?.moveDrag(e.clientX, e.clientY);
    });

    const finishPointer = (e: PointerEvent) => {
      if (!dragging) return;
      dragging = false;
      hitboxEl.setAttribute('data-dragging', 'false');
      try {
        if (hitboxEl.hasPointerCapture(e.pointerId)) {
          hitboxEl.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore pointer release errors.
      }
      const res = renderer?.endDrag();
      lastActivityAt = Date.now();
      forceSleepUntil = 0;
      if (res?.comboTriggered) {
        showToast(isZh ? '摸头 5 连击达成' : '5x pat combo!', 1_800);
      }
      scheduleStateSync();
    };
    hitboxEl.addEventListener('pointerup', finishPointer);
    hitboxEl.addEventListener('pointercancel', finishPointer);

    hitboxEl.addEventListener('pointerenter', () => {
      hovering = true;
      hoverTimer = clearTimer(hoverTimer);
      hoverTimer = window.setTimeout(() => {
        hoverTimer = null;
        if (
          hovering &&
          !dragging &&
          !obstructed &&
          stageRefs &&
          stageRefs.compactBtn.getAttribute('data-visible') !== 'true'
        ) {
          if (lastDerived) {
            stageRefs.capsuleTextEl.textContent = lastDerived.capsuleText;
          }
          stageRefs.capsuleEl.setAttribute('data-visible', 'true');
        }
      }, HOVER_CAPSULE_DELAY_MS);
    });

    hitboxEl.addEventListener('pointerleave', () => {
      hovering = false;
      hoverTimer = clearTimer(hoverTimer);
      stageRefs?.capsuleEl.setAttribute('data-visible', 'false');
    });

    hitboxEl.addEventListener('contextmenu', (e) => {
      if (!petConfig.interact || !menuEl) return;
      e.preventDefault();
      e.stopPropagation();
      capsuleEl.setAttribute('data-visible', 'false');
      renderMenuItems();
      const left = Math.max(8, Math.min(window.innerWidth - 196, e.clientX));
      const top = Math.max(8, Math.min(window.innerHeight - 230, e.clientY));
      menuEl.style.left = `${left}px`;
      menuEl.style.top = `${top}px`;
      menuEl.setAttribute('data-open', 'true');
    });

    compactBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      compactBtn.setAttribute('data-visible', 'false');
      void executeQuickAction(
        {
          id: 'pet-compact-prefill',
          icon: 'compact',
          placements: ['toolbar-context'],
          closeOnRun: false,
          kind: { type: 'slash-command', command: '/compact', mode: 'prefill' },
          isSupported: () => true,
          evaluate: () => ({
            visible: true,
            enabled: true,
            label: '/compact',
            title: '/compact',
            tone: 'subtle',
          }),
        },
        { composerBox: currentComposerBox }
      ).then((res) => {
        if (res.ok) {
          showToast(isZh ? '已预填 /compact，按回车发送' : 'Filled /compact — press Enter', 2_000);
        }
      });
    });

    document.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onDocKeydown);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('resize', onWindowResize);

    if (typeof MutationObserver === 'function') {
      domObserver = new MutationObserver(() => {
        if (isStale() || !activeRunning) return;
        if (!currentSurfaceEl || !currentSurfaceEl.isConnected || !stageRefs?.stageEl.isConnected) {
          scheduleDiscover();
        }
      });
      if (document.body) {
        domObserver.observe(document.body, { childList: true, subtree: true });
      }

      themeObserver = new MutationObserver(() => {
        if (!isStale() && activeRunning) {
          renderer?.setThemeMode(resolveThemeMode());
        }
      });
      if (document.documentElement) {
        themeObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['data-agt-theme', 'class', 'style'],
        });
      }
      if (document.body) {
        themeObserver.observe(document.body, {
          attributes: true,
          attributeFilter: ['class'],
        });
      }
    }

    ensureMounted();
  };

  const teardownActive = () => {
    if (!activeRunning) return;
    activeRunning = false;

    discoverTimer = clearTimer(discoverTimer);
    stateTimer = clearTimer(stateTimer);
    windowBoundaryTimer = clearTimer(windowBoundaryTimer);
    toastTimer = clearTimer(toastTimer);
    hoverTimer = clearTimer(hoverTimer);

    domObserver?.disconnect();
    domObserver = null;
    themeObserver?.disconnect();
    themeObserver = null;
    surfaceResizeObserver?.disconnect();
    surfaceResizeObserver = null;
    slotResizeObserver?.disconnect();
    slotResizeObserver = null;
    intersectionObserver?.disconnect();
    intersectionObserver = null;

    detachEditorListeners();
    detachProvider();
    try {
      unsubStore();
    } catch {
      // Ignore host store cleanup errors.
    }
    unsubStore = () => {};
    hostStore = null;

    document.removeEventListener('pointermove', onPointerMove);
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('keydown', onDocKeydown);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('resize', onWindowResize);

    renderer?.dispose();
    renderer = null;
    stageRefs?.stageEl.remove();
    stageRefs = null;
    menuEl?.remove();
    menuEl = null;

    currentComposerBox = null;
    currentSurfaceEl = null;
    currentUpperSlotEl = null;
    currentCid = null;
    obstructed = false;
    hovering = false;
    dragging = false;
    lastStateSig = '';
    lastDerived = null;
  };

  if (petConfig.enabled) {
    startActive();
  }

  return {
    setConfig(next: PetConfig) {
      if (isStale()) return;
      petConfig = normalizePetConfig(next);
      if (!petConfig.enabled) {
        teardownActive();
        return;
      }
      if (!activeRunning) {
        startActive();
        return;
      }
      renderer?.setConfig(petConfig);
      if (!petConfig.toast && stageRefs) {
        stageRefs.toastEl.setAttribute('data-visible', 'false');
        stageRefs.compactBtn.setAttribute('data-visible', 'false');
      }
      scheduleStateSync();
    },

    dispose() {
      disposed = true;
      teardownActive();
    },
  };
}
