import type {
  AmbientActivityState,
  PetAmbientLinkState,
  PetLiveSnapshot,
} from '../../../shared/features/ambient.ts';
import { resolveUiLocale, type ThemeConfig } from '../../../shared/core/config.ts';
import {
  classifyPromptReaction,
  derivePetState,
  extractAgentPetSignals,
  getPetPresetMeta,
  isNightHour,
  normalizePetConfig,
  PET_CELEBRATE_WINDOW_MS,
  PET_COMPANION_MODES,
  PET_ERROR_WINDOW_MS,
  PET_MOOD_META,
  PET_PRESET_IDS,
  PET_SLEEP_IDLE_MS,
  PET_TYPING_WINDOW_MS,
  pickPetReactionLine,
  pickPetSlangLine,
  pickRandomPetSkit,
  resolvePetChipStepTarget,
  resolvePetTurnSummaryChip,
  resolvePetWorkChip,
  type PetActorId,
  type PetConfig,
  type PetDerivedState,
  type PetMood,
  type PetSkitId,
  type PetSlangCategory,
  type PetTaskChip,
  type PetUserReactionKind,
} from '../../../shared/features/pet.ts';
import {
  extractTurnProgressSnapshot,
  getContextSummaryHookRemainingMs,
  type ProgressStepState,
  type TurnProgressSnapshot,
} from '../../../shared/features/progress.ts';
import { extractRunningFromStoreState } from '../../../shared/features/sidebar.ts';
import {
  detectHostThemeMode,
  findActiveComposerSurface,
  findAgentStateManager,
  findComposerEditor,
  findHostReduxStore,
  findSplitOverlayTargets,
  getActiveConversationId,
  isComposerCompacting,
  isComposerRunning,
  isDynamicUpperSlotObstructing,
  measureVisibleComposerSurface,
  readContextFromProvider,
  readEditorPlainText,
  SELECTORS,
  type AgentStateManager,
  type AgentStateProvider,
  type HostReduxStore,
} from '../../host/adapter.ts';
import {
  BROWSER_HOLE_BODY_ATTRS,
  createSharedSplitOverlayWatcher,
  hasActiveBrowserHole,
  isRelevantLayoutTransition,
  subscribeBodyChildList,
  subscribeRootAttributes,
  type SplitOverlayWatcher,
} from '../../host/dom-bus.ts';
import { executeQuickAction } from '../../host/executor.ts';
import { callDaemon, isDaemonRpcAvailable, subscribeLiveConfig } from '../../host/rpc.ts';
import { setComposerRimPetSignal } from '../ambient/rim.ts';
import {
  createPetRenderer,
  type PetRenderer,
  type PetRendererEvent,
} from './renderer.ts';

export const PET_STAGE_ID = 'agt-pet-stage';
export const PET_MENU_ID = 'agt-pet-ctx-menu';

const DISCOVER_DEBOUNCE_MS = 180;
const STATE_DEBOUNCE_MS = 200;
const CHIP_SUMMARY_MS = 4_200;
const CHIP_FAIL_FLASH_MS = 2_600;
const HOVER_CAPSULE_DELAY_MS = 150;
const HOVER_CAPSULE_LEAVE_MS = 240;
const TOAST_DEFAULT_MS = 3_100;
const STATUS_BUBBLE_COOLDOWN_MS = 6_500;
const LONG_THINKING_DRAMA_MS = 11_500;
const PASTE_LARGE_MIN_CHARS = 80;
// Physical-first, low-disturbance cadence: silent body micro-social runs every 5-9.5s inside renderer;
// dialogue skits trigger every 26-42s while idle so action leads over text.
const SKIT_MIN_INTERVAL_MS = 26_000;
const SKIT_MAX_INTERVAL_MS = 42_000;
const WORK_BANTER_MIN_MS = 16_000;
const WORK_BANTER_MAX_MS = 26_000;

export interface MountPetOptions {
  generation?: number;
}

export interface PetHandle {
  dispose: () => void;
  setConfig: (next: PetConfig) => void;
  getLiveSnapshot: () => PetLiveSnapshot | null;
  setAmbientLink: (link: PetAmbientLinkState | null) => void;
}

function resolveThemeMode(): 'light' | 'dark' {
  const attr = document.documentElement?.getAttribute('data-agt-theme');
  if (attr === 'light' || attr === 'dark') return attr;
  return detectHostThemeMode();
}

function safeRun<T>(fn: () => T): T | undefined {
  try {
    return fn();
  } catch {
    return undefined;
  }
}

function clampBubbleLeft(x: number, trackW: number, pad = 56): number {
  const safeW = Math.max(pad * 2 + 10, trackW);
  return Math.round(Math.max(pad, Math.min(safeW - pad, x)));
}

function computeBubbleHoldMs(text: string, requestedMs: number): number {
  const readingMs = 2_400 + Math.min(2_000, text.length * 105);
  return Math.max(2_600, requestedMs, Math.min(4_500, readingMs));
}

const CODE_COPY_SYNTAX_RE =
  /(?:=>|;\s*$|\b(?:const|let|var|function|import|export|class|return|async|await|def|fn|pub)\b|\{\s*\n|<\/[a-z]+>)/m;

function buildStageDom(isZh: boolean): {
  stageEl: HTMLDivElement;
  trackEl: HTMLDivElement;
  canvas: HTMLCanvasElement;
  hitboxes: [HTMLDivElement, HTMLDivElement, HTMLDivElement];
  toastEl: HTMLDivElement;
  compactBtn: HTMLButtonElement;
  capsuleEl: HTMLDivElement;
  capsuleDotEl: HTMLSpanElement;
  capsuleTextEl: HTMLSpanElement;
  capsuleActionsEl: HTMLDivElement;
  bubbles: [HTMLDivElement, HTMLDivElement, HTMLDivElement];
} {
  const stageEl = document.createElement('div');
  stageEl.id = PET_STAGE_ID;
  stageEl.setAttribute('data-agt-i18n-ignore', 'true');
  stageEl.setAttribute('data-anchored', 'false');
  stageEl.setAttribute('data-mood', 'idle');
  stageEl.setAttribute('data-interact', 'true');
  stageEl.setAttribute('data-obstructed', 'false');

  const trackEl = document.createElement('div');
  trackEl.className = 'agt-pet-track';

  const canvas = document.createElement('canvas');
  canvas.className = 'agt-pet-canvas';

  const hitboxes: HTMLDivElement[] = [];
  for (let i = 0; i < 3; i += 1) {
    const hb = document.createElement('div');
    hb.className = 'agt-pet-hitbox';
    hb.setAttribute('data-actor', String(i));
    hitboxes.push(hb);
  }

  const toastEl = document.createElement('div');
  toastEl.className = 'agt-pet-toast';

  const compactBtn = document.createElement('button');
  compactBtn.type = 'button';
  compactBtn.className = 'agt-pet-action-bubble';
  compactBtn.textContent = isZh ? '上下文快满，点我压缩' : 'Context high, /compact';

  const capsuleEl = document.createElement('div');
  capsuleEl.className = 'agt-pet-capsule';
  const capsuleStatusEl = document.createElement('span');
  capsuleStatusEl.className = 'agt-pet-capsule-status';
  const capsuleDotEl = document.createElement('span');
  capsuleDotEl.className = 'agt-pet-capsule-dot';
  const capsuleTextEl = document.createElement('span');
  capsuleStatusEl.append(capsuleDotEl, capsuleTextEl);

  const capsuleActionsEl = document.createElement('div');
  capsuleActionsEl.className = 'agt-pet-capsule-actions';
  const quickDefs: ReadonlyArray<{ act: string; glyph: string; title: string }> = [
    { act: 'yarn', glyph: '🧶', title: isZh ? '扔毛线球' : 'Toss yarn ball' },
    { act: 'fish', glyph: '🐟', title: isZh ? '投喂小鱼干' : 'Drop dried fish' },
    { act: 'coffee', glyph: '☕', title: isZh ? '请喝冰美式' : 'Drop iced coffee' },
    { act: 'skit', glyph: '🎭', title: isZh ? '演一段情景剧' : 'Play mini skit' },
  ];
  for (const def of quickDefs) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'agt-pet-quick-btn';
    btn.setAttribute('data-quick-act', def.act);
    btn.setAttribute('title', def.title);
    btn.setAttribute('aria-label', def.title);
    btn.textContent = def.glyph;
    capsuleActionsEl.appendChild(btn);
  }
  capsuleEl.append(capsuleStatusEl, capsuleActionsEl);

  const bubbles: HTMLDivElement[] = [];
  for (let i = 0; i < 3; i += 1) {
    const b = document.createElement('div');
    b.className = 'agt-pet-bubble';
    b.setAttribute('data-actor', String(i));
    b.setAttribute('data-tone', 'normal');
    b.setAttribute('data-visible', 'false');
    bubbles.push(b);
  }

  trackEl.append(canvas, ...hitboxes, toastEl, compactBtn, capsuleEl, ...bubbles);
  stageEl.append(trackEl);

  return {
    stageEl,
    trackEl,
    canvas,
    hitboxes: hitboxes as [HTMLDivElement, HTMLDivElement, HTMLDivElement],
    toastEl,
    compactBtn,
    capsuleEl,
    capsuleDotEl,
    capsuleTextEl,
    capsuleActionsEl,
    bubbles: bubbles as [HTMLDivElement, HTMLDivElement, HTMLDivElement],
  };
}

/**
 * Mounts the full-width independent-actor pixel companion ecosystem on the active composer top border.
 * Completely dormant (zero DOM / zero observers / zero timers) when disabled in config.
 */
export function mountPet(themeConfig: ThemeConfig, opts: MountPetOptions = {}): PetHandle {
  let disposed = false;
  let petConfig: PetConfig = normalizePetConfig(themeConfig.pet);
  const locale: 'zh' | 'en' = resolveUiLocale(themeConfig);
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
  let upperSlotBaselineH = 0;
  let currentCid: string | null = null;
  let stageAnchored = false;
  let surfaceInViewport = true;
  let lastStageLeft = -999;
  let lastStageTop = -999;
  let lastStageW = -999;
  let lastTrackInset = 18;
  let pendingAmbientLink: PetAmbientLinkState | null = null;
  let rectSyncRafId: number | null = null;

  let cachedAgentMgr: AgentStateManager | null = null;
  let subscribedProvider: AgentStateProvider | null = null;
  let unsubProvider: () => void = () => {};

  let hostStore: HostReduxStore | null = null;
  let unsubStore: () => void = () => {};

  let unsubBodyDom: (() => void) | null = null;
  let unsubRootAttrs: (() => void) | null = null;
  let splitOverlayWatcher: SplitOverlayWatcher | null = null;
  let surfaceResizeObserver: ResizeObserver | null = null;
  let slotResizeObserver: ResizeObserver | null = null;
  let intersectionObserver: IntersectionObserver | null = null;

  let discoverTimer: number | null = null;
  let stateTimer: number | null = null;
  let windowBoundaryTimer: number | null = null;
  let toastTimer: number | null = null;
  let hoverTimer: number | null = null;
  let hoverLeaveTimer: number | null = null;
  let idleSkitTimer: number | null = null;
  let workBanterTimer: number | null = null;
  let fileDragResetTimer: number | null = null;
  let breakCareTimer: number | null = null;
  let foodMissTimer: number | null = null;
  let dramaFollowupTimer: number | null = null;
  let longThinkingTimer: number | null = null;
  let revengeApologyTimer: number | null = null;
  const bubbleTimers: [number | null, number | null, number | null] = [null, null, null];
  type BubbleSource = 'skit' | 'reaction' | 'status';
  type BubbleTone = 'normal' | 'hype' | 'warn' | 'skit';
  const bubbleSources: [BubbleSource | null, BubbleSource | null, BubbleSource | null] = [
    null,
    null,
    null,
  ];
  const bubbleLockedUntil: [number, number, number] = [0, 0, 0];

  let obstructed = false;
  let hoveringActor: PetActorId | null = null;
  let capsuleAnchorActor: PetActorId = 0;
  let hoveringCapsule = false;
  let activeDrag: {
    actor: PetActorId;
    hitboxEl: HTMLDivElement;
    pointerId: number;
  } | null = null;
  let dragWindowListenersAttached = false;
  let forceSleepUntil = 0;
  let compactDismissedUntil = 0;
  let lastTypeAt = 0;
  let lastActivityAt = Date.now();
  let lastCompleteAt = 0;
  let lastErrorAt = 0;
  let lastErrorDramaAt = 0;
  let longThinkingFiredThisTurn = false;
  let lastStatusBubbleAt = 0;
  let lastCtxHeavyShoutAt = 0;
  let prevCtxNeedsCompact = false;
  let lastAmbientPetalShoutAt = 0;
  let prevHeadPetals: [number, number, number] = [0, 0, 0];
  let wasTurnActive = false;
  let lastOtherRunning = 0;
  let lastMood: PetMood = 'idle';
  let lastStateSig = '';
  // Agent avatar: live task chip and per-step beats on the lead pet
  let chipStepStates = new Map<string, ProgressStepState>();
  let chipTurnActive = false;
  let chipHoldUntil = 0;
  let chipHoldTimer: number | null = null;
  let lastDerived: PetDerivedState | null = null;
  let lastSkitId: PetSkitId | null = null;
  let lastSlangLine = '';
  let lastEventSpeechAt = 0;

  // Context-aware user-action sensor state & cooldowns
  const reactionCooldowns = new Map<PetUserReactionKind, number>();
  let lastReactionAnyAt = 0;
  let lastReactionLine = '';
  let typeBurstStamps: number[] = [];
  let backspaceBurstStamps: number[] = [];
  let lastDraftLen = 0;
  let lastSendAt = 0;
  let fileDragActive = false;
  let wheelBurstSum = 0;
  let wheelBurstWindowStart = 0;
  let awaySinceMs = 0;
  let lastThemeMode: 'light' | 'dark' = resolveThemeMode();
  let lastModelLabel = '';
  let sessionActiveStartMs = Date.now();
  let lastBreakCareAt = 0;

  const actorPositions: [number, number, number] = [620, 564, 508];
  const actorHeights: [number, number, number] = [0, 0, 0];
  let cachedTrackW = 680;

  const clearTimer = (id: number | null): null => {
    if (id !== null) window.clearTimeout(id);
    return null;
  };

  const closeMenu = () => {
    if (menuEl) {
      menuEl.setAttribute('data-open', 'false');
    }
  };

  const lastOverlayPos = new WeakMap<HTMLElement, { left: string; bottom: string }>();

  const setOverlayStyleIfChanged = (el: HTMLElement, left: string, bottom?: string) => {
    const prev = lastOverlayPos.get(el);
    if (!prev || prev.left !== left) {
      el.style.left = left;
    }
    if (bottom !== undefined && (!prev || prev.bottom !== bottom)) {
      el.style.bottom = bottom;
    }
    lastOverlayPos.set(el, {
      left,
      bottom: bottom ?? prev?.bottom ?? '',
    });
  };

  const lastOverlayHalfW = new WeakMap<HTMLElement, { text: string; measured: number }>();

  const estimateHalfW = (el: HTMLElement, minHalf = 52): number => {
    const text = el.textContent ?? '';
    const cached = lastOverlayHalfW.get(el);
    if (cached && cached.text === text && cached.measured > 0) {
      return Math.max(minHalf, Math.ceil(cached.measured / 2) + 6);
    }
    const measured = typeof el.offsetWidth === 'number' && el.offsetWidth > 0 ? el.offsetWidth : 0;
    if (measured > 0) {
      lastOverlayHalfW.set(el, { text, measured });
      return Math.max(minHalf, Math.ceil(measured / 2) + 6);
    }
    const len = text.length;
    return Math.max(minHalf, Math.ceil((len * 11 + 18) / 2) + 4);
  };

  const positionOverlayAtActor = (el: HTMLElement, actor: 0 | 1 | 2, minHalf = 68): number => {
    const pad = estimateHalfW(el, minHalf);
    const left = clampBubbleLeft(actorPositions[actor], cachedTrackW, pad);
    setOverlayStyleIfChanged(el, `${left}px`);
    return left;
  };

  const layoutVisibleBubbles = () => {
    if (!stageRefs) return;

    // Phase 1 (DOM reads only): measure all visible overlays before any style writes to avoid layout thrashing.
    const compactVisible = stageRefs.compactBtn.getAttribute('data-visible') === 'true';
    const toastVisible = stageRefs.toastEl.getAttribute('data-visible') === 'true';
    const capsuleVisible = stageRefs.capsuleEl.getAttribute('data-visible') === 'true';
    const bubbleVisible: [boolean, boolean, boolean] = [
      stageRefs.bubbles[0].getAttribute('data-visible') === 'true',
      stageRefs.bubbles[1].getAttribute('data-visible') === 'true',
      stageRefs.bubbles[2].getAttribute('data-visible') === 'true',
    ];
    renderer?.setTaskChipHidden(bubbleVisible[0] || capsuleVisible || compactVisible);
    if (
      !compactVisible &&
      !toastVisible &&
      !capsuleVisible &&
      !bubbleVisible[0] &&
      !bubbleVisible[1] &&
      !bubbleVisible[2]
    ) {
      return;
    }

    const compactHalfW = compactVisible ? estimateHalfW(stageRefs.compactBtn, 76) : 0;
    const toastHalfW = toastVisible ? estimateHalfW(stageRefs.toastEl, 64) : 0;
    const bubbleHalfW: [number, number, number] = [
      bubbleVisible[0] ? estimateHalfW(stageRefs.bubbles[0], 48) : 0,
      bubbleVisible[1] ? estimateHalfW(stageRefs.bubbles[1], 48) : 0,
      bubbleVisible[2] ? estimateHalfW(stageRefs.bubbles[2], 48) : 0,
    ];
    const capsuleHalfW = capsuleVisible ? estimateHalfW(stageRefs.capsuleEl, 76) : 0;

    // Phase 2 (pure layout math + DOM writes only): resolve overlaps and write changed styles.
    const placed: Array<{ x: number; halfW: number; bottom: number }> = [];

    if (compactVisible) {
      const x = clampBubbleLeft(actorPositions[0], cachedTrackW, compactHalfW);
      setOverlayStyleIfChanged(stageRefs.compactBtn, `${x}px`, '54px');
      placed.push({ x, halfW: compactHalfW, bottom: 54 });
    }
    if (toastVisible) {
      const x = clampBubbleLeft(actorPositions[0], cachedTrackW, toastHalfW);
      let bottom = 54;
      for (const p of placed) {
        if (Math.abs(p.x - x) < p.halfW + toastHalfW + 8 && Math.abs(p.bottom - bottom) < 28) {
          bottom = p.bottom + 30;
        }
      }
      setOverlayStyleIfChanged(stageRefs.toastEl, `${x}px`, `${bottom}px`);
      placed.push({ x, halfW: toastHalfW, bottom });
    }

    for (let i = 0; i < 3; i += 1) {
      if (!bubbleVisible[i]) continue;
      const b = stageRefs.bubbles[i];
      const halfW = bubbleHalfW[i];
      const x = clampBubbleLeft(actorPositions[i], cachedTrackW, halfW);
      const liftY = actorHeights[i] > 6 ? Math.round(actorHeights[i]) : 0;
      let bottom = (i === 0 ? 52 : 48) + liftY;
      for (const p of placed) {
        if (Math.abs(p.x - x) < p.halfW + halfW + 8 && Math.abs(p.bottom - bottom) < 28) {
          bottom = p.bottom + 30;
        }
      }
      setOverlayStyleIfChanged(b, `${x}px`, `${bottom}px`);
      placed.push({ x, halfW, bottom });
    }

    if (capsuleVisible && !hoveringCapsule) {
      const targetActor = hoveringActor ?? capsuleAnchorActor;
      const x = clampBubbleLeft(actorPositions[targetActor], cachedTrackW, capsuleHalfW);
      const liftY = actorHeights[targetActor] > 6 ? Math.round(actorHeights[targetActor]) : 0;
      let bottom = 56 + liftY;
      for (const p of placed) {
        if (Math.abs(p.x - x) < p.halfW + capsuleHalfW + 8 && Math.abs(p.bottom - bottom) < 30) {
          bottom = p.bottom + 32;
        }
      }
      setOverlayStyleIfChanged(stageRefs.capsuleEl, `${x}px`, `${bottom}px`);
    }
  };

  const hideBubble = (actor: 0 | 1 | 2) => {
    bubbleTimers[actor] = clearTimer(bubbleTimers[actor]);
    bubbleSources[actor] = null;
    bubbleLockedUntil[actor] = 0;
    stageRefs?.bubbles[actor].setAttribute('data-visible', 'false');
  };

  const hideAllBubbles = () => {
    for (let i = 0; i < 3; i += 1) {
      hideBubble(i as 0 | 1 | 2);
    }
  };

  const hideSkitBubbles = () => {
    for (let i = 0; i < 3; i += 1) {
      if (bubbleSources[i] === 'skit') {
        hideBubble(i as 0 | 1 | 2);
      }
    }
    layoutVisibleBubbles();
  };

  const showActorBubble = (
    actor: PetActorId,
    text: string,
    durationMs = TOAST_DEFAULT_MS,
    source: BubbleSource = 'reaction',
    tone: BubbleTone = 'normal'
  ) => {
    if (!stageRefs || !petConfig.toast || !text || obstructed) return;
    const now = Date.now();
    // Respect reading lock so low-priority AI mood flaps never wipe out a just-shown reaction or message
    if (
      source === 'status' &&
      now < bubbleLockedUntil[actor] &&
      stageRefs.bubbles[actor].getAttribute('data-visible') === 'true'
    ) {
      return;
    }
    if (
      source === 'status' &&
      actor === 0 &&
      (chipTurnActive || stageRefs.compactBtn.getAttribute('data-visible') === 'true')
    ) {
      return;
    }

    const holdMs = computeBubbleHoldMs(text, durationMs);
    const el = stageRefs.bubbles[actor];
    el.textContent = text;
    el.setAttribute('data-tone', tone);
    el.setAttribute('data-visible', 'true');
    bubbleSources[actor] = source;
    bubbleLockedUntil[actor] =
      now +
      (source === 'reaction'
        ? Math.min(2_600, holdMs - 400)
        : source === 'skit'
          ? Math.min(1_500, holdMs - 300)
          : 1_800);
    layoutVisibleBubbles();
    bubbleTimers[actor] = clearTimer(bubbleTimers[actor]);
    bubbleTimers[actor] = window.setTimeout(() => {
      bubbleTimers[actor] = null;
      bubbleSources[actor] = null;
      bubbleLockedUntil[actor] = 0;
      stageRefs?.bubbles[actor].setAttribute('data-visible', 'false');
      layoutVisibleBubbles();
    }, holdMs);
  };

  const showSlang = (
    actor: PetActorId,
    category: PetSlangCategory,
    durationMs = TOAST_DEFAULT_MS,
    source: BubbleSource = 'reaction',
    tone: BubbleTone = 'normal'
  ) => {
    const line = pickPetSlangLine(category, locale, Math.random(), lastSlangLine, actor);
    if (!line) return;
    lastSlangLine = line;
    showActorBubble(actor, line, durationMs, source, tone);
  };

  const handleRendererEvent = (ev: PetRendererEvent) => {
    if (!activeRunning || !petConfig.toast || obstructed) return;
    const now = Date.now();
    if (ev.type === 'drag_start') {
      if (now - lastEventSpeechAt < 2_800) return;
      lastEventSpeechAt = now;
      showSlang(ev.actor, 'drag', 2_600, 'reaction');
    } else if (ev.type === 'drag_dizzy') {
      lastEventSpeechAt = now;
      showSlang(ev.actor, 'drag_dizzy', 3_000, 'reaction', 'warn');
    } else if (ev.type === 'toss_hit') {
      lastEventSpeechAt = now;
      showSlang(ev.victim, 'toss_hit', 2_900, 'reaction', 'warn');
    } else if (ev.type === 'toss_revenge') {
      lastEventSpeechAt = now;
      showSlang(ev.victim, 'toss_revenge', 2_800, 'reaction', 'hype');
      const culprit = ev.attacker;
      revengeApologyTimer = clearTimer(revengeApologyTimer);
      revengeApologyTimer = window.setTimeout(() => {
        revengeApologyTimer = null;
        if (!isStale() && activeRunning) {
          showSlang(culprit, 'toss_apology', 2_900, 'reaction');
        }
      }, 780);
    } else if (ev.type === 'ball_hit') {
      if (now - lastEventSpeechAt < 4_500) return;
      lastEventSpeechAt = now;
      showSlang(ev.actor, 'ball_hit', 2_300, 'reaction');
    } else if (ev.type === 'food_win') {
      lastEventSpeechAt = now;
      showSlang(ev.winner, 'food_win', 2_900, 'reaction', 'hype');
      if (ev.runnerUp !== null) {
        const missActor = ev.runnerUp;
        foodMissTimer = clearTimer(foodMissTimer);
        foodMissTimer = window.setTimeout(() => {
          foodMissTimer = null;
          if (!isStale() && activeRunning) {
            showSlang(missActor, 'food_miss', 2_700, 'reaction');
          }
        }, 520);
      }
    } else if (ev.type === 'tease_pounce') {
      if (now - lastEventSpeechAt < 5_000) return;
      lastEventSpeechAt = now;
      showSlang(ev.actor, 'tease', 2_300, 'reaction');
    }
  };

  const stopActiveSkit = () => {
    if (!renderer?.isSkitPlaying()) return;
    renderer.stopSkit();
    hideSkitBubbles();
  };

  const triggerNextSkit = (manual = false): boolean => {
    if (!activeRunning || !renderer || !stageRefs || obstructed || activeDrag !== null || document.hidden) {
      return false;
    }
    if (!manual && (!petConfig.toast || lastMood !== 'idle' || renderer.hasActiveToy())) {
      return false;
    }
    const actorCount = 1 + (lastDerived?.sidekickCount ?? 0);
    if (actorCount < 2) {
      if (manual) {
        renderer.triggerPat(0);
        showSlang(0, 'idle', 2_600, 'reaction');
      }
      return false;
    }
    const skit = pickRandomPetSkit(actorCount, Math.random(), lastSkitId);
    if (!skit) return false;
    lastSkitId = skit.id;
    stageRefs.toastEl.setAttribute('data-visible', 'false');
    stageRefs.capsuleEl.setAttribute('data-visible', 'false');
    return renderer.playSkit(skit, locale, (actor, text, dur) => {
      showActorBubble(actor, text, dur, 'skit', 'skit');
    });
  };

  const scheduleIdleSkit = () => {
    idleSkitTimer = clearTimer(idleSkitTimer);
    if (!activeRunning || !petConfig.toast || obstructed || document.hidden || lastMood !== 'idle') {
      return;
    }
    const delay =
      SKIT_MIN_INTERVAL_MS + Math.random() * (SKIT_MAX_INTERVAL_MS - SKIT_MIN_INTERVAL_MS);
    idleSkitTimer = window.setTimeout(() => {
      idleSkitTimer = null;
      if (isStale() || !activeRunning || document.hidden || obstructed || lastMood !== 'idle') {
        return;
      }
      const actorCount = 1 + (lastDerived?.sidekickCount ?? 0);
      const isNight = petConfig.nightEaster && isNightHour(new Date().getHours());
      if (actorCount >= 2 && !renderer?.hasActiveToy()) {
        if (isNight && Math.random() < 0.28) {
          const speaker = Math.floor(Math.random() * actorCount) as PetActorId;
          showSlang(speaker, 'night_idle', 3_200, 'status');
        } else {
          triggerNextSkit(false);
        }
      } else if (petConfig.toast && !renderer?.hasActiveToy()) {
        showSlang(0, isNight && Math.random() < 0.55 ? 'night_idle' : 'idle', 3_100, 'status');
      }
      scheduleIdleSkit();
    }, delay);
  };

  const isLongWorkMood = (m: PetMood): boolean =>
    m === 'thinking' ||
    m === 'streaming' ||
    m === 'tool_read' ||
    m === 'tool_edit' ||
    m === 'tool_cmd' ||
    m === 'tool_web';

  const scheduleWorkBanter = () => {
    workBanterTimer = clearTimer(workBanterTimer);
    if (!activeRunning || !petConfig.toast || obstructed || document.hidden || !isLongWorkMood(lastMood)) {
      return;
    }
    const delay =
      WORK_BANTER_MIN_MS + Math.random() * (WORK_BANTER_MAX_MS - WORK_BANTER_MIN_MS);
    workBanterTimer = window.setTimeout(() => {
      workBanterTimer = null;
      if (isStale() || !activeRunning || document.hidden || obstructed || !isLongWorkMood(lastMood)) {
        return;
      }
      const actorCount = 1 + (lastDerived?.sidekickCount ?? 0);
      const speaker: PetActorId =
        actorCount >= 2 ? ((1 + Math.floor(Math.random() * (actorCount - 1))) as 1 | 2) : 0;
      let cat: PetSlangCategory;
      if (lastMood === 'thinking') {
        cat = longThinkingFiredThisTurn ? 'long_thinking' : 'thinking';
      } else if (lastMood === 'streaming') {
        cat = lastDerived?.overclock ? 'streaming_overclock' : 'streaming';
      } else if (Math.random() < 0.8) {
        cat = lastMood as PetSlangCategory;
      } else {
        cat = 'work_banter';
      }
      showSlang(speaker, cat, 3_200, 'status');
      scheduleWorkBanter();
    }, delay);
  };

  const showToast = (text: string, durationMs = TOAST_DEFAULT_MS) => {
    if (!stageRefs || !petConfig.toast || !text || obstructed) return;
    if (stageRefs.compactBtn.getAttribute('data-visible') === 'true') return;
    stageRefs.toastEl.textContent = text;
    positionOverlayAtActor(stageRefs.toastEl, 0, 72);
    stageRefs.toastEl.setAttribute('data-visible', 'true');
    toastTimer = clearTimer(toastTimer);
    toastTimer = window.setTimeout(() => {
      toastTimer = null;
      stageRefs?.toastEl.setAttribute('data-visible', 'false');
    }, durationMs);
  };

  const persistPetPatch = (patch: Partial<PetConfig>) => {
    petConfig = normalizePetConfig({ ...petConfig, ...patch });
    cancelDragIfConfigInvalid();
    renderer?.setConfig(petConfig);
    if (!petConfig.toast && stageRefs) {
      stopActiveSkit();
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
    currentEditorEl.removeEventListener('keydown', onEditorKeydown);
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

  const REACTION_COOLDOWNS: Readonly<Record<PetUserReactionKind, number>> = {
    typing_fever: 18_000,
    hesitate: 20_000,
    prompt_bug: 14_000,
    prompt_praise: 12_000,
    prompt_scold: 14_000,
    prompt_summon: 12_000,
    file_drag: 8_000,
    file_drop: 4_000,
    copy_code: 16_000,
    stop_brake: 6_000,
    model_switch: 6_000,
    session_switch: 8_000,
    fast_scroll: 24_000,
    welcome_back: 180_000,
    theme_light: 6_000,
    theme_dark: 6_000,
    break_care: 3_600_000,
  };

  const fireUserReaction = (
    kind: PetUserReactionKind,
    opts?: {
      actor?: 0 | 1 | 2;
      dir?: 1 | -1;
      urgent?: boolean;
      durationMs?: number;
      speak?: boolean;
    }
  ): boolean => {
    if (!activeRunning || !renderer || obstructed || document.hidden) return false;
    const now = Date.now();
    const until = reactionCooldowns.get(kind) ?? 0;
    if (now < until) return false;
    if (!opts?.urgent && now - lastReactionAnyAt < 2_800) return false;

    reactionCooldowns.set(kind, now + REACTION_COOLDOWNS[kind]);
    lastReactionAnyAt = now;
    lastActivityAt = now;
    forceSleepUntil = 0;

    renderer.triggerReaction(kind, { dir: opts?.dir });
    if (opts?.speak !== false && petConfig.toast) {
      const count = 1 + (lastDerived?.sidekickCount ?? 0);
      let speaker: 0 | 1 | 2 = opts?.actor ?? 0;
      if (opts?.actor === undefined) {
        if (kind === 'break_care') {
          speaker = count >= 3 ? 2 : 0;
        } else if (kind === 'prompt_summon' || kind === 'hesitate' || kind === 'typing_fever') {
          speaker = count >= 2 ? 1 : 0;
        } else if (kind === 'fast_scroll') {
          speaker = count >= 3 ? 2 : count >= 2 ? 1 : 0;
        } else {
          speaker = 0;
        }
      }
      if (speaker >= count) speaker = 0;
      const line = pickPetReactionLine(kind, locale, Math.random(), lastReactionLine);
      if (line) {
        lastReactionLine = line;
        const tone: BubbleTone =
          kind === 'prompt_praise' || kind === 'copy_code' || kind === 'model_switch' || kind === 'file_drop'
            ? 'hype'
            : kind === 'prompt_scold' || kind === 'stop_brake' || kind === 'prompt_bug'
              ? 'warn'
              : 'normal';
        showActorBubble(speaker, line, opts?.durationMs ?? 3_200, 'reaction', tone);
      }
    }
    return true;
  };

  const handleUserSend = (rawText: string) => {
    const now = Date.now();
    if (now - lastSendAt < 350) return;
    const txt = rawText.trim();
    if (!txt) return;

    lastSendAt = now;
    lastDraftLen = 0;
    lastActivityAt = now;
    forceSleepUntil = 0;
    typeBurstStamps = [];
    backspaceBurstStamps = [];

    renderer?.triggerSendPlane();
    const match = classifyPromptReaction(txt);
    if (match) {
      if (match.autoToy) {
        renderer?.spawnToy(match.autoToy);
      }
      fireUserReaction(match.reaction, { urgent: true, durationMs: 3_100 });
    } else if (Math.random() < 0.4) {
      showSlang(0, 'send_plane', 2_200, 'reaction');
    }
  };

  const onEditorInput = () => {
    if (isStale() || !activeRunning) return;
    const now = Date.now();
    lastTypeAt = now;
    lastActivityAt = now;
    forceSleepUntil = 0;
    stopActiveSkit();

    const txt = readEditorPlainText(currentEditorEl);
    const nextLen = txt.length;
    if (txt.startsWith('/')) {
      renderer?.triggerSlashAlert();
    }

    // Detect clearing a substantial draft all at once (not immediately after sending)
    if (lastDraftLen >= 35 && nextLen <= 2 && now - lastSendAt > 900) {
      fireUserReaction('hesitate', { durationMs: 2_900 });
    } else if (nextLen > lastDraftLen) {
      typeBurstStamps.push(now);
      typeBurstStamps = typeBurstStamps.filter((t) => now - t < 2_200);
      if (typeBurstStamps.length >= 18) {
        typeBurstStamps = [];
        fireUserReaction('typing_fever', { durationMs: 2_800 });
      }
    }
    lastDraftLen = nextLen;

    renderer?.triggerTypingTap(false);
    scheduleStateSync();
  };

  const onEditorKeydown = (e: KeyboardEvent) => {
    if (isStale() || !activeRunning || e.isComposing) return;
    if (e.key === 'Backspace') {
      const now = Date.now();
      backspaceBurstStamps.push(now);
      backspaceBurstStamps = backspaceBurstStamps.filter((t) => now - t < 2_500);
      if (backspaceBurstStamps.length >= 8) {
        backspaceBurstStamps = [];
        fireUserReaction('hesitate', { durationMs: 2_900 });
      }
      renderer?.triggerTypingTap(true);
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const txt = readEditorPlainText(currentEditorEl);
      if (txt.trim().length > 0) {
        handleUserSend(txt);
      }
    }
  };

  const onEditorPaste = (e: Event) => {
    if (isStale() || !activeRunning) return;
    const now = Date.now();
    lastTypeAt = now;
    lastActivityAt = now;
    forceSleepUntil = 0;
    stopActiveSkit();
    renderer?.triggerPasteHop();
    const clipLen =
      typeof (e as ClipboardEvent).clipboardData?.getData === 'function'
        ? ((e as ClipboardEvent).clipboardData?.getData('text') ?? '').trim().length
        : 0;
    if (clipLen >= PASTE_LARGE_MIN_CHARS) {
      showActorBubble(
        0,
        isZh ? '空投一大坨素材，全员接住！' : 'Huge paste drop! Catch it!',
        3_000,
        'reaction',
        'hype'
      );
    }
    scheduleStateSync();
  };

  let pointerRafId: number | null = null;
  let pendingPointerX = 0;
  let pendingPointerY = 0;

  const getCachedStageBounds = () =>
    stageAnchored && lastStageW > 0
      ? { left: lastStageLeft, top: lastStageTop, width: lastStageW }
      : undefined;

  const onPointerMove = (e: PointerEvent) => {
    if (!activeRunning || !petConfig.interact) return;
    pendingPointerX = e.clientX;
    pendingPointerY = e.clientY;
    if (pointerRafId !== null) return;
    pointerRafId = window.requestAnimationFrame(() => {
      pointerRafId = null;
      if (!isStale() && activeRunning && petConfig.interact) {
        renderer?.setPointerPos(pendingPointerX, pendingPointerY, getCachedStageBounds());
      }
    });
  };

  const matchesAnySelector = (el: Element | null, selectors: readonly string[]): boolean => {
    if (!el) return false;
    for (const sel of selectors) {
      if (el.closest(sel)) return true;
    }
    return false;
  };

  const onDocClick = (e: MouseEvent) => {
    const target = e.target instanceof Element ? e.target : null;
    if (menuEl && menuEl.getAttribute('data-open') === 'true') {
      if (!target || !menuEl.contains(target)) {
        closeMenu();
      }
    }
    if (!activeRunning || !target) return;

    // Observe mouse click on native Send button (complements Enter key)
    if (matchesAnySelector(target, SELECTORS.sendButtons)) {
      const txt = readEditorPlainText(currentEditorEl);
      if (txt.trim().length > 0) {
        handleUserSend(txt);
      }
      return;
    }

    // Observe clicking Stop/Cancel button while AI is running -> comedic squad emergency brake!
    if (matchesAnySelector(target, SELECTORS.cancelButtons)) {
      fireUserReaction('stop_brake', { urgent: true, durationMs: 2_800 });
    }
  };

  const onDocKeydown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      if (activeDrag) endActiveDrag(false);
      closeMenu();
      if (activeRunning && (wasTurnActive || isComposerRunning(currentComposerBox))) {
        fireUserReaction('stop_brake', { urgent: true, durationMs: 2_800 });
      }
    }
  };

  const isSelectionInsideCode = (sel: Selection, selText: string): boolean => {
    const nodeToEl = (node: Node | null): Element | null => {
      if (!node) return null;
      if (node instanceof Element) return node;
      return node.parentElement ?? null;
    };
    const anchorEl = nodeToEl(sel.anchorNode);
    const focusEl = nodeToEl(sel.focusNode);
    // Copying draft text from the user's own composer is never "code adopted"
    if (
      (anchorEl && (currentEditorEl?.contains(anchorEl) || currentComposerBox?.contains(anchorEl))) ||
      (focusEl && (currentEditorEl?.contains(focusEl) || currentComposerBox?.contains(focusEl)))
    ) {
      return false;
    }
    const codeSel = 'pre, code, [data-testid*="code"], .code-block, .monaco-editor';
    if (anchorEl?.closest(codeSel) || focusEl?.closest(codeSel)) {
      return true;
    }
    return CODE_COPY_SYNTAX_RE.test(selText);
  };

  const onDocCopy = () => {
    if (isStale() || !activeRunning || obstructed) return;
    const sel = window.getSelection?.();
    if (!sel) return;
    const selText = sel.toString().trim();
    if (selText.length >= 12 && isSelectionInsideCode(sel, selText)) {
      fireUserReaction('copy_code', { durationMs: 3_000 });
    }
  };

  const hasDragFiles = (e: DragEvent): boolean => {
    const types = e.dataTransfer?.types;
    if (!types) return false;
    return Array.from(types).includes('Files');
  };

  const resetFileDrag = () => {
    fileDragResetTimer = clearTimer(fileDragResetTimer);
    if (!fileDragActive) return;
    fileDragActive = false;
    renderer?.setFileDragging(false);
  };

  const onWindowDragOver = (e: DragEvent) => {
    if (isStale() || !activeRunning || !hasDragFiles(e)) return;
    const wasActive = fileDragActive;
    fileDragActive = true;
    renderer?.setFileDragging(true, e.clientX, getCachedStageBounds());
    if (!wasActive) {
      fireUserReaction('file_drag', { urgent: true, durationMs: 2_600 });
    }
    fileDragResetTimer = clearTimer(fileDragResetTimer);
    fileDragResetTimer = window.setTimeout(resetFileDrag, 450);
  };

  const onWindowDrop = (e: DragEvent) => {
    if (isStale() || !activeRunning) return;
    const droppedFiles = (e.dataTransfer?.files?.length ?? 0) > 0 || fileDragActive;
    resetFileDrag();
    if (droppedFiles) {
      fireUserReaction('file_drop', { urgent: true, durationMs: 2_800 });
    }
  };

  let cachedConvViewEl: HTMLElement | null = null;
  let cachedModelTriggerEl: HTMLElement | null = null;
  let lastSummariesRef: unknown = Symbol('uninitialized');
  let lastOtherRunningCid: string | null = null;
  let lastOtherRunningCached = 0;

  const onDocWheel = (e: WheelEvent) => {
    if (isStale() || !activeRunning || obstructed || activeDrag !== null) return;
    const target = e.target instanceof Element ? e.target : null;
    if (!target) return;
    const inConv =
      cachedConvViewEl && cachedConvViewEl.isConnected
        ? cachedConvViewEl.contains(target)
        : Boolean(target.closest(SELECTORS.conversationView));
    if (!inConv) return;
    const now = Date.now();
    if (now - wheelBurstWindowStart > 800) {
      wheelBurstWindowStart = now;
      wheelBurstSum = 0;
    }
    wheelBurstSum += Math.abs(e.deltaY);
    if (wheelBurstSum >= 1_850) {
      wheelBurstSum = 0;
      const dir: 1 | -1 = e.deltaY >= 0 ? -1 : 1;
      fireUserReaction('fast_scroll', { dir, durationMs: 2_800 });
    }
  };

  const handleReturnFromAway = () => {
    if (awaySinceMs <= 0) return;
    const awayMs = Date.now() - awaySinceMs;
    awaySinceMs = 0;
    if (awayMs >= 180_000) {
      fireUserReaction('welcome_back', { urgent: true, durationMs: 3_200 });
    }
  };

  const syncRendererVisibility = () => {
    renderer?.setVisible(
      surfaceInViewport && stageAnchored && !document.hidden && !hasActiveBrowserHole()
    );
  };

  const onWindowBlur = () => {
    if (!activeRunning) return;
    if (activeDrag) endActiveDrag(false);
    if (awaySinceMs === 0) awaySinceMs = Date.now();
  };

  const onWindowFocus = () => {
    if (!activeRunning || document.hidden) return;
    handleReturnFromAway();
  };

  const onVisibilityChange = () => {
    if (!activeRunning) return;
    if (document.hidden && activeDrag) endActiveDrag(false);
    syncRendererVisibility();
    if (document.hidden) {
      if (awaySinceMs === 0) awaySinceMs = Date.now();
      stopActiveSkit();
      resetFileDrag();
      idleSkitTimer = clearTimer(idleSkitTimer);
      workBanterTimer = clearTimer(workBanterTimer);
    } else {
      handleReturnFromAway();
      scheduleRectSync();
      scheduleStateSync();
    }
  };

  const scheduleBreakCareCheck = () => {
    breakCareTimer = clearTimer(breakCareTimer);
    if (!activeRunning) return;
    breakCareTimer = window.setTimeout(() => {
      breakCareTimer = null;
      if (isStale() || !activeRunning) return;
      const now = Date.now();
      const continuousActive = now - sessionActiveStartMs >= 45 * 60_000;
      const recentlyInteracted = now - lastActivityAt < 10 * 60_000;
      if (
        continuousActive &&
        recentlyInteracted &&
        !document.hidden &&
        lastMood === 'idle' &&
        now - lastBreakCareAt >= 60 * 60_000
      ) {
        lastBreakCareAt = now;
        sessionActiveStartMs = now;
        fireUserReaction('break_care', { durationMs: 2_800 });
      }
      scheduleBreakCareCheck();
    }, 300_000);
  };

  const onWindowResize = () => {
    if (!activeRunning) return;
    scheduleRectSync();
  };

  const onDocTransitionEnd = (e: TransitionEvent) => {
    if (!activeRunning || !isRelevantLayoutTransition(e)) return;
    scheduleRectSync();
  };

  const scheduleBoundaryCheck = (
    nowMs: number,
    mood: PetMood,
    compactHookRemainingMs: number | null = null
  ) => {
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

    if (compactHookRemainingMs !== null && compactHookRemainingMs > 0) {
      const hookDelay = Math.max(80, compactHookRemainingMs + 40);
      nextDelay = nextDelay === null ? hookDelay : Math.min(nextDelay, hookDelay);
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
            if (isStale() || !activeRunning) return;
            try {
              const st = hostStore?.getState() as { trajectorySummaries?: unknown } | undefined;
              const sum = st?.trajectorySummaries;
              if (sum !== undefined && sum === lastSummariesRef) return;
            } catch {
              // Fall through to sync.
            }
            scheduleStateSync();
          });
        } catch {
          unsubStore = () => {};
        }
      }
    }
    if (!hostStore) return 0;
    try {
      const state = hostStore.getState();
      const sum = (state as { trajectorySummaries?: unknown } | undefined)?.trajectorySummaries;
      if (sum !== undefined && sum === lastSummariesRef && activeCid === lastOtherRunningCid) {
        return lastOtherRunningCached;
      }
      const running = extractRunningFromStoreState(state);
      let count = 0;
      const normActive = activeCid ? activeCid.toLowerCase() : '';
      for (const cid of running.keys()) {
        if (cid.toLowerCase() !== normActive) count += 1;
      }
      lastSummariesRef = sum;
      lastOtherRunningCid = activeCid;
      lastOtherRunningCached = count;
      return count;
    } catch {
      return 0;
    }
  };

  let lastParsedRawState: unknown = Symbol('uninitialized');
  let lastParsedCompactHookPending = false;
  let lastParsedProgress: ReturnType<typeof extractTurnProgressSnapshot> = null;
  let lastParsedSignals: ReturnType<typeof extractAgentPetSignals> | null = null;

  const syncLiveState = () => {
    if (isStale() || !activeRunning || !stageRefs || !renderer) return;

    const nowMs = Date.now();
    const cid = getActiveConversationId(currentComposerBox);
    if (cid !== currentCid) {
      const prevCid = currentCid;
      currentCid = cid;
      wasTurnActive = false;
      lastModelLabel = '';
      detachProvider();
      if (prevCid && cid) {
        fireUserReaction('session_switch', { durationMs: 2_600 });
      }
    }

    // Detect model switch via composer model trigger label (only within the same session)
    if (!cachedModelTriggerEl || !cachedModelTriggerEl.isConnected) {
      cachedModelTriggerEl =
        currentComposerBox?.querySelector<HTMLElement>(SELECTORS.modelTrigger) ?? null;
    }
    const modelTrigger = cachedModelTriggerEl;
    const modelText = modelTrigger?.textContent?.trim() ?? '';
    if (modelText) {
      if (lastModelLabel && modelText !== lastModelLabel) {
        fireUserReaction('model_switch', { urgent: true, durationMs: 2_900 });
      }
      lastModelLabel = modelText;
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
    const compactHookRemainingMs = getContextSummaryHookRemainingMs(rawState, nowMs);
    const compactHookPending = compactHookRemainingMs !== null && compactHookRemainingMs > 0;
    if (rawState !== lastParsedRawState || (lastParsedCompactHookPending && !compactHookPending)) {
      lastParsedRawState = rawState;
      lastParsedCompactHookPending = compactHookPending;
      lastParsedProgress = extractTurnProgressSnapshot(rawState, nowMs, { includeTrace: false });
      lastParsedSignals = extractAgentPetSignals(rawState);
    }
    const progress = lastParsedProgress;
    const agentSignals = lastParsedSignals ?? extractAgentPetSignals(rawState);
    const ctxSnap = subscribedProvider ? readContextFromProvider(subscribedProvider, locale) : null;
    const composerRunning = isComposerRunning(currentComposerBox);
    const compacting = isComposerCompacting(currentComposerBox, subscribedProvider, nowMs);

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
      longThinkingFiredThisTurn = false;
      longThinkingTimer = clearTimer(longThinkingTimer);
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
      showSlang(0, 'bg_done', 2_200);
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
    syncTaskChip(progress, derived.mood, turnNowActive);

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
      composerRunning ? 1 : 0,
      obstructed ? 1 : 0,
    ].join('|');

    if (sig !== lastStateSig) {
      lastStateSig = sig;
      const prevMood = lastMood;
      lastMood = derived.mood;
      lastDerived = derived;

      renderer.setDerivedState(derived, latestTps);
      setComposerRimPetSignal({ mood: derived.mood, tps: latestTps });
      stageRefs.capsuleDotEl.style.background = PET_MOOD_META[derived.mood].dot;
      stageRefs.capsuleTextEl.textContent = derived.capsuleText;
      const showCompactBtn = derived.ctxNeedsCompact && nowMs >= compactDismissedUntil;
      if (showCompactBtn) {
        positionOverlayAtActor(stageRefs.compactBtn, 0, 82);
        stageRefs.toastEl.setAttribute('data-visible', 'false');
        stageRefs.compactBtn.title = composerRunning
          ? isZh
            ? '会话运行中：点击先预填 /compact'
            : 'Session running: click to prefill /compact'
          : isZh
            ? '点击直接执行 /compact'
            : 'Click to run /compact';
      }
      stageRefs.compactBtn.setAttribute('data-visible', showCompactBtn ? 'true' : 'false');

      // First-cross context heavy callout from a sidekick
      if (showCompactBtn && !prevCtxNeedsCompact && nowMs - lastCtxHeavyShoutAt > 300_000) {
        lastCtxHeavyShoutAt = nowMs;
        renderer.triggerMicroDrama('ctx_heavy');
        const actorCount = 1 + derived.sidekickCount;
        if (actorCount >= 2) {
          showSlang(actorCount >= 3 ? 2 : 1, 'ctx_heavy', 3_500, 'reaction', 'warn');
        }
      }
      prevCtxNeedsCompact = showCompactBtn;

      if (prevMood !== derived.mood) {
        if (derived.mood !== 'idle') {
          stopActiveSkit();
        }
        if (derived.mood !== 'thinking') {
          longThinkingTimer = clearTimer(longThinkingTimer);
        }
        const meta = PET_MOOD_META[derived.mood];
        const fallbackToast = isZh ? meta.toastZh : meta.toastEn;
        const actorCount = 1 + derived.sidekickCount;

        if (derived.mood === 'error') {
          lastErrorDramaAt = nowMs;
          lastStatusBubbleAt = nowMs;
          renderer.triggerMicroDrama('error');
          showSlang(0, 'error', 3_400, 'reaction', 'warn');
          if (actorCount >= 2) {
            const supportActor: PetActorId = actorCount >= 3 && Math.random() < 0.5 ? 2 : 1;
            dramaFollowupTimer = clearTimer(dramaFollowupTimer);
            dramaFollowupTimer = window.setTimeout(() => {
              dramaFollowupTimer = null;
              if (!isStale() && activeRunning) {
                showSlang(supportActor, 'error_support', 3_200, 'reaction');
              }
            }, 950);
          }
        } else if (derived.mood === 'celebrate') {
          lastStatusBubbleAt = nowMs;
          const recoveredFromErr = lastErrorDramaAt > 0 && nowMs - lastErrorDramaAt < 600_000;
          if (recoveredFromErr) {
            lastErrorDramaAt = 0;
            renderer.triggerMicroDrama('error_recovered');
            showSlang(0, 'error_recovered', 3_500, 'reaction', 'hype');
            if (actorCount >= 2) {
              const hypeActor: PetActorId = actorCount >= 3 && Math.random() < 0.5 ? 2 : 1;
              dramaFollowupTimer = clearTimer(dramaFollowupTimer);
              dramaFollowupTimer = window.setTimeout(() => {
                dramaFollowupTimer = null;
                if (!isStale() && activeRunning) {
                  showSlang(hypeActor, 'error_recovered', 3_200, 'reaction', 'hype');
                }
              }, 1_050);
            }
          } else {
            showSlang(0, 'celebrate', 3_200, 'status', 'hype');
          }
        } else if (
          derived.mood === 'streaming' ||
          derived.mood === 'thinking' ||
          derived.mood.startsWith('tool_')
        ) {
          // Anti-spam throttle for rapid work-phase transitions
          const canSpeakWork = nowMs - lastStatusBubbleAt >= STATUS_BUBBLE_COOLDOWN_MS;
          if (canSpeakWork) {
            lastStatusBubbleAt = nowMs;
            if (derived.mood === 'streaming') {
              showSlang(
                0,
                derived.overclock ? 'streaming_overclock' : 'streaming',
                3_000,
                'status',
                derived.overclock ? 'hype' : 'normal'
              );
            } else if (derived.mood === 'thinking') {
              showSlang(0, 'thinking', 3_000, 'status');
            } else if (derived.detailLabel && Math.random() < 0.35) {
              showActorBubble(0, derived.detailLabel.slice(0, 22), 2_900, 'status');
            } else {
              showSlang(0, derived.mood as PetSlangCategory, 3_000, 'status');
            }
          }
          if (derived.mood === 'thinking' && !longThinkingFiredThisTurn && longThinkingTimer === null) {
            longThinkingTimer = window.setTimeout(() => {
              longThinkingTimer = null;
              if (isStale() || !activeRunning || document.hidden || obstructed || lastMood !== 'thinking') {
                return;
              }
              longThinkingFiredThisTurn = true;
              renderer?.triggerMicroDrama('long_thinking');
              const cnt = 1 + (lastDerived?.sidekickCount ?? 0);
              const speaker: PetActorId = cnt >= 2 ? (cnt >= 3 && Math.random() < 0.45 ? 2 : 1) : 0;
              showSlang(speaker, 'long_thinking', 3_400, 'reaction');
            }, LONG_THINKING_DRAMA_MS);
          }
        } else if (fallbackToast) {
          showToast(fallbackToast, 2_900);
        }
      }
    }

    if (derived.mood === 'idle') {
      workBanterTimer = clearTimer(workBanterTimer);
      if (idleSkitTimer === null && !renderer.isSkitPlaying()) {
        scheduleIdleSkit();
      }
    } else if (isLongWorkMood(derived.mood)) {
      idleSkitTimer = clearTimer(idleSkitTimer);
      if (workBanterTimer === null) {
        scheduleWorkBanter();
      }
    } else {
      idleSkitTimer = clearTimer(idleSkitTimer);
      workBanterTimer = clearTimer(workBanterTimer);
    }

    scheduleBoundaryCheck(nowMs, derived.mood, compactHookRemainingMs);
  };

  const holdTaskChip = (chip: PetTaskChip, ms: number) => {
    chipHoldUntil = Date.now() + ms;
    renderer?.setTaskChip(chip);
    chipHoldTimer = clearTimer(chipHoldTimer);
    chipHoldTimer = window.setTimeout(() => {
      chipHoldTimer = null;
      chipHoldUntil = 0;
      scheduleStateSync();
    }, ms);
  };

  const syncTaskChip = (progress: TurnProgressSnapshot | null, mood: PetMood, turnActive: boolean) => {
    if (!renderer) return;
    if (!petConfig.toast || obstructed) {
      chipTurnActive = turnActive;
      renderer.setTaskChip(null);
      return;
    }
    const now = Date.now();
    if (turnActive && progress) {
      if (!chipTurnActive) chipStepStates = new Map();
      let beat: 'start' | 'ok' | 'fail' | null = null;
      for (const st of progress.steps) {
        const prev = chipStepStates.get(st.id);
        if (prev === undefined && st.state === 'running') {
          beat = beat ?? 'start';
        } else if (prev === 'running' && st.state === 'done') {
          beat = beat === 'fail' ? 'fail' : 'ok';
        } else if (prev !== 'error' && st.state === 'error') {
          beat = 'fail';
          holdTaskChip(
            { text: `${isZh ? '失败' : 'Failed'} · ${resolvePetChipStepTarget(st).target}`, tone: 'fail', progress: null },
            CHIP_FAIL_FLASH_MS
          );
        }
        chipStepStates.set(st.id, st.state);
      }
      if (beat && chipTurnActive) renderer.triggerStepBeat(beat);
    } else if (chipTurnActive && progress && progress.toolCount + progress.roundCount > 0) {
      holdTaskChip(resolvePetTurnSummaryChip(progress, isZh), CHIP_SUMMARY_MS);
    }
    chipTurnActive = turnActive;
    if (now < chipHoldUntil) return;
    renderer.setTaskChip(turnActive && progress ? resolvePetWorkChip(progress, mood, isZh) : null);
  };

  const scheduleStateSync = () => {
    if (!activeRunning || stateTimer !== null) return;
    stateTimer = window.setTimeout(() => {
      stateTimer = null;
      safeRun(syncLiveState);
    }, STATE_DEBOUNCE_MS);
  };

  const setDragWindowListeners = (attach: boolean) => {
    if (dragWindowListenersAttached === attach) return;
    dragWindowListenersAttached = attach;
    const fn = attach ? window.addEventListener : window.removeEventListener;
    fn.call(window, 'pointermove', onDragPointerMove as EventListener, true);
    fn.call(window, 'pointerup', onDragPointerUp as EventListener, true);
    fn.call(window, 'pointercancel', onDragPointerCancel as EventListener, true);
    fn.call(window, 'mouseup', onDragMouseUp as EventListener, true);
  };

  const cancelDragIfConfigInvalid = () => {
    if (!activeDrag) return;
    const maxCount = petConfig.companions === 'solo' ? 1 : petConfig.companions === 'duo' ? 2 : 3;
    if (!petConfig.interact || activeDrag.actor >= maxCount) {
      endActiveDrag(false);
    }
  };

  const endActiveDrag = (triggerPat = true, releaseCapture = true) => {
    if (!activeDrag) return;
    const drag = activeDrag;
    activeDrag = null;
    setDragWindowListeners(false);
    drag.hitboxEl.setAttribute('data-dragging', 'false');
    if (releaseCapture) {
      try {
        if (drag.hitboxEl.hasPointerCapture?.(drag.pointerId)) {
          drag.hitboxEl.releasePointerCapture(drag.pointerId);
        }
      } catch {
        // Ignore pointer release errors.
      }
    }
    const res = renderer?.endDrag(!triggerPat);
    lastActivityAt = Date.now();
    forceSleepUntil = 0;
    if (triggerPat && res && !res.dragged) {
      const now = Date.now();
      if (res.wokeUp) {
        lastEventSpeechAt = now;
        showSlang(res.actor, 'pat_grumpy', 3_000, 'reaction', 'warn');
      } else if (res.comboTriggered) {
        lastEventSpeechAt = now;
        showSlang(res.actor, 'combo', 3_100, 'reaction', 'hype');
      } else if (res.patLevel === 2 || now - lastEventSpeechAt >= 4_000) {
        lastEventSpeechAt = now;
        showSlang(res.actor, 'pat', 2_600, 'reaction');
      }
    }
    scheduleStateSync();
  };

  const onDragPointerMove = (e: PointerEvent) => {
    if (!activeDrag || (typeof e.pointerId === 'number' && e.pointerId !== activeDrag.pointerId)) return;
    const pt = e.pointerType;
    if ((pt === 'mouse' || pt === 'pen' || !pt) && typeof e.buttons === 'number' && (e.buttons & 1) === 0) {
      endActiveDrag(false);
      return;
    }
    renderer?.moveDrag(e.clientX, e.clientY);
  };

  const onDragPointerUp = (e: PointerEvent) => {
    if (!activeDrag || (typeof e.pointerId === 'number' && e.pointerId !== activeDrag.pointerId)) return;
    endActiveDrag(true);
  };

  const onDragPointerCancel = (e: PointerEvent) => {
    if (!activeDrag || (typeof e.pointerId === 'number' && e.pointerId !== activeDrag.pointerId)) return;
    endActiveDrag(false);
  };

  const onDragMouseUp = (e: MouseEvent) => {
    if (!activeDrag || e.button !== 0) return;
    endActiveDrag(true);
  };

  const setStageAnchored = (anchored: boolean) => {
    if (!stageRefs) return;
    stageAnchored = anchored;
    stageRefs.stageEl.setAttribute('data-anchored', anchored ? 'true' : 'false');
    if (!anchored) {
      if (activeDrag) endActiveDrag(false);
      stopActiveSkit();
      stageRefs.capsuleEl.setAttribute('data-visible', 'false');
      stageRefs.compactBtn.setAttribute('data-visible', 'false');
      stageRefs.toastEl.setAttribute('data-visible', 'false');
      menuEl?.setAttribute('data-open', 'false');
      syncRendererVisibility();
    } else {
      syncRendererVisibility();
    }
  };

  const syncSplitOverlayWatch = (surfaceEl: HTMLElement | null) => {
    if (!splitOverlayWatcher) return;
    splitOverlayWatcher.syncTargets(findSplitOverlayTargets(surfaceEl));
  };

  const syncStageRect = () => {
    if (isStale() || !activeRunning || !stageRefs || !renderer) return;
    const el = currentSurfaceEl;
    const measured = measureVisibleComposerSurface(el);
    if (!measured) {
      if (stageAnchored) setStageAnchored(false);
      syncSplitOverlayWatch(el);
      scheduleDiscover();
      return;
    }

    const r = measured.rect;
    const viewH = window.innerHeight || 900;
    const rightEdge = typeof r.right === 'number' ? r.right : r.left + r.width;
    const valid =
      r.width >= 120 &&
      r.height >= 24 &&
      r.top >= 32 &&
      r.top <= viewH + 12 &&
      rightEdge > 40;

    if (!valid) {
      if (stageAnchored) setStageAnchored(false);
      return;
    }

    const inset = r.width >= 260 ? 18 : 8;
    lastTrackInset = inset;
    const nextLeft = Math.round(r.left + inset);
    const nextTop = Math.round(r.top);
    const nextW = Math.max(120, Math.round(r.width - inset * 2));

    const posChanged =
      Math.abs(nextLeft - lastStageLeft) > 0.5 || Math.abs(nextTop - lastStageTop) > 0.5;
    const widthChanged = Math.abs(nextW - lastStageW) > 0.5;

    if (posChanged || widthChanged) {
      lastStageLeft = nextLeft;
      lastStageTop = nextTop;
      lastStageW = nextW;
      stageRefs.stageEl.style.left = `${nextLeft}px`;
      stageRefs.stageEl.style.top = `${nextTop}px`;
      if (widthChanged) {
        stageRefs.stageEl.style.width = `${nextW}px`;
        cachedTrackW = nextW;
        renderer.syncTrackWidth(nextW);
      }
      layoutVisibleBubbles();
    }

    if (!stageAnchored) {
      setStageAnchored(true);
    }
  };

  const scheduleRectSync = () => {
    if (!activeRunning || rectSyncRafId !== null) return;
    rectSyncRafId = window.requestAnimationFrame(() => {
      rectSyncRafId = null;
      safeRun(syncStageRect);
    });
  };

  const bindComposerSurface = (composerBox: HTMLElement | null, surfaceEl: HTMLElement) => {
    if (!stageRefs || !renderer) return;

    // Mount stage on document.body (zero DOM intrusion into React composer subtree; immune to overflow:hidden)
    if (!stageRefs.stageEl.isConnected && document.body) {
      document.body.appendChild(stageRefs.stageEl);
    }

    const surfaceChanged = surfaceEl !== currentSurfaceEl;
    currentComposerBox = composerBox;

    if (surfaceChanged) {
      currentSurfaceEl = surfaceEl;
      cachedAgentMgr = null;
      cachedModelTriggerEl = null;
      surfaceInViewport = true;
      lastStageLeft = -999;
      lastStageTop = -999;
      lastStageW = -999;

      const convView =
        typeof surfaceEl.closest === 'function'
          ? surfaceEl.closest<HTMLElement>(SELECTORS.conversationView)
          : null;
      cachedConvViewEl = convView;

      surfaceResizeObserver?.disconnect();
      if (typeof ResizeObserver === 'function') {
        surfaceResizeObserver = new ResizeObserver(() => {
          if (!isStale() && activeRunning) {
            scheduleRectSync();
          }
        });
        surfaceResizeObserver.observe(surfaceEl);
        if (convView && convView !== surfaceEl) surfaceResizeObserver.observe(convView);
        if (document.body) surfaceResizeObserver.observe(document.body);
      }

      // Future-proof obstruction detection: native .hidden-if-empty slot or dynamic expansion above baseline
      slotResizeObserver?.disconnect();
      const prevSib = surfaceEl.previousElementSibling;
      currentUpperSlotEl = prevSib instanceof HTMLElement ? prevSib : null;
      upperSlotBaselineH = currentUpperSlotEl
        ? currentUpperSlotEl.getBoundingClientRect().height
        : 0;
      const checkUpperSlot = () => {
        const nextObs = isDynamicUpperSlotObstructing(currentUpperSlotEl, upperSlotBaselineH);
        if (nextObs !== obstructed) {
          obstructed = nextObs;
          if (obstructed && activeDrag) endActiveDrag(false);
          renderer?.setObstructed(obstructed);
          if (obstructed && stageRefs) {
            stageRefs.capsuleEl.setAttribute('data-visible', 'false');
          }
          scheduleStateSync();
        }
        scheduleRectSync();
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
            surfaceInViewport = entry.isIntersecting;
            if (!surfaceInViewport && activeDrag) endActiveDrag(false);
            syncRendererVisibility();
            if (surfaceInViewport) scheduleRectSync();
          },
          { threshold: 0.01 }
        );
        intersectionObserver.observe(surfaceEl);
      }
    }

    syncSplitOverlayWatch(surfaceEl);
    syncStageRect();

    const editor = findComposerEditor(composerBox ?? surfaceEl);
    if (editor !== currentEditorEl) {
      detachEditorListeners();
      if (editor) {
        currentEditorEl = editor;
        editor.addEventListener('input', onEditorInput);
        editor.addEventListener('paste', onEditorPaste);
        editor.addEventListener('keydown', onEditorKeydown);
      }
    }

    scheduleStateSync();
  };

  const ensureMounted = () => {
    if (isStale() || !activeRunning) return;
    safeRun(() => {
      const found = findActiveComposerSurface();
      if (!found) {
        currentSurfaceEl = null;
        currentComposerBox = null;
        detachEditorListeners();
        setStageAnchored(false);
        syncSplitOverlayWatch(null);
        return;
      }
      bindComposerSurface(found.composerBox, found.surfaceEl);
    });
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
    const squadLabel =
      petConfig.companions === 'solo'
        ? isZh
          ? '小队人数：单只 → 两只'
          : 'Squad: 1 → 2 pets'
        : petConfig.companions === 'duo'
          ? isZh
            ? '小队人数：两只 → 三只'
            : 'Squad: 2 → 3 pets'
          : isZh
            ? '小队人数：三只 → 单只'
            : 'Squad: 3 → 1 pet';
    const items: Array<{ act: string; label: string; glyph: string } | 'sep'> = [
      { act: 'toy-yarn', label: isZh ? '扔毛线球一起玩' : 'Toss yarn ball', glyph: '●' },
      { act: 'toy-fish', label: isZh ? '投喂小鱼干' : 'Drop fish snack', glyph: '✦' },
      { act: 'toy-coffee', label: isZh ? '请喝冰美式' : 'Drop iced coffee', glyph: '☕' },
      { act: 'skit', label: isZh ? '看它们演一段情景剧' : 'Play mini skit', glyph: '💬' },
      { act: 'pet', label: isZh ? '摸摸头' : 'Pat head', glyph: '♥' },
      'sep',
      { act: 'cycle-preset', label: isZh ? '切换下一套风格' : 'Next style preset', glyph: '↻' },
      {
        act: 'toggle-motion',
        label:
          petConfig.motion === 'dock'
            ? isZh
              ? '切换到全宽巡逻'
              : 'Enable full patrol'
            : isZh
              ? '切换回右侧停靠'
              : 'Dock to right',
        glyph: '⇄',
      },
      {
        act: 'cycle-companions',
        label: squadLabel,
        glyph: '•••',
      },
      {
        act: 'toggle-glow',
        label: petConfig.glow
          ? isZh
            ? '关闭活跃态微光'
            : 'Disable border glow'
          : isZh
            ? '开启活跃态微光'
            : 'Enable border glow',
        glyph: '〰',
      },
      { act: 'sleep', label: isZh ? '让小队小憩一下' : 'Let squad rest', glyph: 'zZ' },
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
        trackEl: stageRefs.trackEl,
        hitboxes: stageRefs.hitboxes,
        canvas: stageRefs.canvas,
        onActorPositions: (pos, heights, w) => {
          actorPositions[0] = pos[0];
          actorPositions[1] = pos[1];
          actorPositions[2] = pos[2];
          actorHeights[0] = heights[0];
          actorHeights[1] = heights[1];
          actorHeights[2] = heights[2];
          cachedTrackW = w;
          layoutVisibleBubbles();
        },
        onEvent: handleRendererEvent,
      },
      petConfig,
      resolveThemeMode(),
      initDerived
    );
    if (pendingAmbientLink) {
      renderer.setAmbientLink(pendingAmbientLink);
    }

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
      if (act === 'toy-yarn') {
        lastActivityAt = Date.now();
        forceSleepUntil = 0;
        renderer?.spawnToy('yarn');
      } else if (act === 'toy-fish') {
        lastActivityAt = Date.now();
        forceSleepUntil = 0;
        renderer?.spawnToy('fish');
      } else if (act === 'toy-coffee') {
        lastActivityAt = Date.now();
        forceSleepUntil = 0;
        renderer?.spawnToy('coffee');
      } else if (act === 'pet') {
        lastActivityAt = Date.now();
        forceSleepUntil = 0;
        renderer?.triggerPat(0);
        showSlang(0, 'pat', 2_600, 'reaction');
      } else if (act === 'skit') {
        lastActivityAt = Date.now();
        forceSleepUntil = 0;
        triggerNextSkit(true);
      } else if (act === 'cycle-preset') {
        const idx = PET_PRESET_IDS.indexOf(petConfig.preset);
        const nextPreset = PET_PRESET_IDS[(idx + 1) % PET_PRESET_IDS.length];
        persistPetPatch({ preset: nextPreset });
        const meta = getPetPresetMeta(nextPreset);
        showToast(isZh ? `风格：${meta.labelZh}` : `Style: ${meta.labelEn}`);
      } else if (act === 'toggle-motion') {
        persistPetPatch({ motion: petConfig.motion === 'dock' ? 'walk' : 'dock' });
      } else if (act === 'cycle-companions') {
        const idx = PET_COMPANION_MODES.indexOf(petConfig.companions);
        const nextComp = PET_COMPANION_MODES[(idx + 1) % PET_COMPANION_MODES.length];
        persistPetPatch({ companions: nextComp });
      } else if (act === 'toggle-glow') {
        persistPetPatch({ glow: !petConfig.glow });
      } else if (act === 'sleep') {
        stopActiveSkit();
        forceSleepUntil = Date.now() + 180_000;
        syncLiveState();
      }
    });
    document.body?.appendChild(menuEl);

    const { hitboxes, capsuleEl, compactBtn } = stageRefs;

    const scheduleCapsuleClose = () => {
      hoverLeaveTimer = clearTimer(hoverLeaveTimer);
      hoverLeaveTimer = window.setTimeout(() => {
        hoverLeaveTimer = null;
        if (hoveringActor === null && !hoveringCapsule) {
          stageRefs?.capsuleEl.setAttribute('data-visible', 'false');
        }
      }, HOVER_CAPSULE_LEAVE_MS);
    };

    capsuleEl.addEventListener('pointerenter', () => {
      hoveringCapsule = true;
      hoverLeaveTimer = clearTimer(hoverLeaveTimer);
    });
    capsuleEl.addEventListener('pointerleave', () => {
      hoveringCapsule = false;
      scheduleCapsuleClose();
    });
    capsuleEl.addEventListener('click', (e) => {
      const target =
        e.target instanceof Element ? e.target.closest<HTMLElement>('[data-quick-act]') : null;
      if (!target || !petConfig.interact) return;
      e.preventDefault();
      e.stopPropagation();
      const act = target.getAttribute('data-quick-act');
      hoveringCapsule = false;
      hoveringActor = null;
      hoverTimer = clearTimer(hoverTimer);
      hoverLeaveTimer = clearTimer(hoverLeaveTimer);
      capsuleEl.setAttribute('data-visible', 'false');
      lastActivityAt = Date.now();
      forceSleepUntil = 0;
      if (act === 'yarn' || act === 'fish' || act === 'coffee') {
        renderer?.spawnToy(act);
      } else if (act === 'skit') {
        triggerNextSkit(true);
      }
    });

    hitboxes.forEach((hitboxEl, idx) => {
      const actorId = idx as 0 | 1 | 2;

      hitboxEl.addEventListener('pointerdown', (e) => {
        if (e.button !== 0 || !petConfig.interact) return;
        e.preventDefault();
        e.stopPropagation();
        if (activeDrag) endActiveDrag(false);
        closeMenu();
        const pointerId = typeof e.pointerId === 'number' ? e.pointerId : 0;
        activeDrag = { actor: actorId, hitboxEl, pointerId };
        setDragWindowListeners(true);
        hoveringCapsule = false;
        hoverTimer = clearTimer(hoverTimer);
        hoverLeaveTimer = clearTimer(hoverLeaveTimer);
        hitboxEl.setAttribute('data-dragging', 'true');
        capsuleEl.setAttribute('data-visible', 'false');
        try {
          hitboxEl.setPointerCapture?.(pointerId);
        } catch {
          // Ignore synthetic events without active pointer capture.
        }
        renderer?.startDrag(actorId, e.clientX, e.clientY);
      });

      hitboxEl.addEventListener('lostpointercapture', (e) => {
        if (!activeDrag || activeDrag.hitboxEl !== hitboxEl) return;
        if (typeof e.pointerId === 'number' && e.pointerId !== activeDrag.pointerId) return;
        endActiveDrag(false, false);
      });

      hitboxEl.addEventListener('pointerenter', () => {
        hoveringActor = actorId;
        capsuleAnchorActor = actorId;
        if (petConfig.interact && activeDrag === null && !obstructed) {
          renderer?.triggerHoverGreet(actorId);
        }
        hoverLeaveTimer = clearTimer(hoverLeaveTimer);
        hoverTimer = clearTimer(hoverTimer);
        hoverTimer = window.setTimeout(() => {
          hoverTimer = null;
          if (
            (hoveringActor !== null || hoveringCapsule) &&
            activeDrag === null &&
            !obstructed &&
            stageRefs &&
            stageRefs.compactBtn.getAttribute('data-visible') !== 'true'
          ) {
            if (lastDerived) {
              stageRefs.capsuleTextEl.textContent = lastDerived.capsuleText;
            }
            stageRefs.capsuleEl.setAttribute('data-visible', 'true');
            layoutVisibleBubbles();
          }
        }, HOVER_CAPSULE_DELAY_MS);
      });

      hitboxEl.addEventListener('pointerleave', () => {
        if (hoveringActor === actorId) hoveringActor = null;
        hoverTimer = clearTimer(hoverTimer);
        scheduleCapsuleClose();
      });

      hitboxEl.addEventListener('contextmenu', (e) => {
        if (!petConfig.interact || !menuEl) return;
        if (activeDrag) endActiveDrag(false);
        e.preventDefault();
        e.stopPropagation();
        capsuleEl.setAttribute('data-visible', 'false');
        renderMenuItems();
        menuEl.setAttribute('data-open', 'true');
        const menuW = Math.max(196, menuEl.offsetWidth || 204);
        const menuH = Math.max(320, menuEl.offsetHeight || 356);
        const left = Math.max(8, Math.min(window.innerWidth - menuW - 8, e.clientX));
        const top = Math.max(8, Math.min(window.innerHeight - menuH - 8, e.clientY));
        menuEl.style.left = `${left}px`;
        menuEl.style.top = `${top}px`;
      });
    });

    let compactActionInFlight = false;
    compactBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (compactActionInFlight) return;
      compactDismissedUntil = Date.now() + 30_000;
      compactBtn.setAttribute('data-visible', 'false');

      if (isComposerCompacting(currentComposerBox, subscribedProvider)) {
        showToast(
          isZh ? '会话正在压缩，请稍候' : 'Conversation is compacting, please wait',
          2_000
        );
        return;
      }

      const mode: 'send' | 'prefill' = isComposerRunning(currentComposerBox) ? 'prefill' : 'send';
      compactActionInFlight = true;
      void executeQuickAction(
        {
          id: mode === 'send' ? 'pet-compact-send' : 'pet-compact-prefill',
          icon: 'compact',
          placements: ['toolbar-context'],
          closeOnRun: false,
          kind: { type: 'slash-command', command: 'compact', mode },
          isSupported: () => true,
          evaluate: () => ({
            visible: true,
            enabled: true,
            label: '/compact',
            title: '/compact',
            tone: 'subtle',
          }),
        },
        { composerBox: currentComposerBox, locale }
      )
        .then((res) => {
          if (isStale() || !activeRunning) return;
          if (res.ok) {
            if (mode === 'send') {
              showToast(isZh ? '已发送 /compact' : 'Sent /compact', 1_800);
              scheduleStateSync();
            } else {
              showToast(
                isZh ? '运行中已预填 /compact，按回车发送' : 'Filled /compact — press Enter',
                2_000
              );
            }
          } else if (res.reason) {
            showToast(res.reason, 2_200);
          }
        })
        .finally(() => {
          compactActionInFlight = false;
        });
    });

    document.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onDocKeydown);
    document.addEventListener('copy', onDocCopy);
    document.addEventListener('wheel', onDocWheel, { passive: true });
    document.addEventListener('transitionend', onDocTransitionEnd, { passive: true });
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('resize', onWindowResize);
    window.addEventListener('dragover', onWindowDragOver, { passive: true });
    window.addEventListener('drop', onWindowDrop, { passive: true });
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('focus', onWindowFocus);
    lastThemeMode = resolveThemeMode();
    sessionActiveStartMs = Date.now();
    scheduleBreakCareCheck();

    if (typeof MutationObserver === 'function') {
      if (document.body) {
        unsubBodyDom = subscribeBodyChildList(
          () => {
            if (isStale() || !activeRunning) return;
            if (
              !currentSurfaceEl ||
              !currentSurfaceEl.isConnected ||
              !stageRefs?.stageEl.isConnected ||
              !stageAnchored
            ) {
              scheduleDiscover();
            } else {
              scheduleRectSync();
            }
          },
          { ignoreFloatingAndSidebar: true }
        );
      }

      unsubRootAttrs = subscribeRootAttributes(
        () => {
          if (isStale() || !activeRunning) return;
          syncRendererVisibility();
          const nextMode = resolveThemeMode();
          renderer?.setThemeMode(nextMode);
          if (nextMode !== lastThemeMode) {
            lastThemeMode = nextMode;
            fireUserReaction(nextMode === 'light' ? 'theme_light' : 'theme_dark', {
              durationMs: 2_800,
            });
          }
        },
        {
          htmlAttributes: ['data-agt-theme', 'class', 'style', 'data-agt-wallpaper-hole'],
          bodyAttributes: ['class', ...BROWSER_HOLE_BODY_ATTRS],
        }
      );

      splitOverlayWatcher = createSharedSplitOverlayWatcher(() => {
        if (isStale() || !activeRunning) return;
        if (!currentSurfaceEl || !currentSurfaceEl.isConnected || !stageAnchored) {
          ensureMounted();
        } else {
          syncStageRect();
        }
      });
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
    hoverLeaveTimer = clearTimer(hoverLeaveTimer);
    idleSkitTimer = clearTimer(idleSkitTimer);
    workBanterTimer = clearTimer(workBanterTimer);
    fileDragResetTimer = clearTimer(fileDragResetTimer);
    chipHoldTimer = clearTimer(chipHoldTimer);
    chipHoldUntil = 0;
    chipTurnActive = false;
    breakCareTimer = clearTimer(breakCareTimer);
    foodMissTimer = clearTimer(foodMissTimer);
    dramaFollowupTimer = clearTimer(dramaFollowupTimer);
    longThinkingTimer = clearTimer(longThinkingTimer);
    revengeApologyTimer = clearTimer(revengeApologyTimer);
    if (rectSyncRafId !== null) {
      window.cancelAnimationFrame(rectSyncRafId);
      rectSyncRafId = null;
    }
    if (pointerRafId !== null) {
      window.cancelAnimationFrame(pointerRafId);
      pointerRafId = null;
    }
    lastParsedRawState = Symbol('uninitialized');
    lastParsedCompactHookPending = false;
    lastParsedProgress = null;
    lastParsedSignals = null;
    fileDragActive = false;
    stageAnchored = false;
    lastStageLeft = -999;
    lastStageTop = -999;
    lastStageW = -999;
    hideAllBubbles();

    unsubBodyDom?.();
    unsubBodyDom = null;
    unsubRootAttrs?.();
    unsubRootAttrs = null;
    splitOverlayWatcher?.dispose();
    splitOverlayWatcher = null;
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

    setDragWindowListeners(false);
    activeDrag = null;
    document.removeEventListener('pointermove', onPointerMove);
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('keydown', onDocKeydown);
    document.removeEventListener('copy', onDocCopy);
    document.removeEventListener('wheel', onDocWheel);
    document.removeEventListener('transitionend', onDocTransitionEnd);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('resize', onWindowResize);
    window.removeEventListener('dragover', onWindowDragOver);
    window.removeEventListener('drop', onWindowDrop);
    window.removeEventListener('blur', onWindowBlur);
    window.removeEventListener('focus', onWindowFocus);

    renderer?.dispose();
    renderer = null;
    setComposerRimPetSignal(null);
    stageRefs?.stageEl.remove();
    stageRefs = null;
    menuEl?.remove();
    menuEl = null;

    currentComposerBox = null;
    currentSurfaceEl = null;
    currentUpperSlotEl = null;
    cachedAgentMgr = null;
    cachedConvViewEl = null;
    cachedModelTriggerEl = null;
    chipStepStates.clear();
    lastSummariesRef = Symbol('uninitialized');
    lastOtherRunningCid = null;
    lastOtherRunningCached = 0;
    currentCid = null;
    obstructed = false;
    hoveringActor = null;
    hoveringCapsule = false;
    activeDrag = null;
    lastStateSig = '';
    lastDerived = null;
    prevCtxNeedsCompact = false;
    longThinkingFiredThisTurn = false;
  };

  if (petConfig.enabled) {
    startActive();
  }

  const applyConfig = (next: PetConfig) => {
    if (isStale()) return;
    const normalized = normalizePetConfig(next);
    if (
      normalized.enabled === petConfig.enabled &&
      normalized.preset === petConfig.preset &&
      normalized.motion === petConfig.motion &&
      normalized.companions === petConfig.companions &&
      normalized.glow === petConfig.glow &&
      normalized.toast === petConfig.toast &&
      normalized.interact === petConfig.interact &&
      normalized.nightEaster === petConfig.nightEaster
    ) {
      return;
    }
    petConfig = normalized;
    if (!petConfig.enabled) {
      teardownActive();
      return;
    }
    if (!activeRunning) {
      startActive();
      return;
    }
    cancelDragIfConfigInvalid();
    renderer?.setConfig(petConfig);
    if (!petConfig.toast && stageRefs) {
      stopActiveSkit();
      idleSkitTimer = clearTimer(idleSkitTimer);
      workBanterTimer = clearTimer(workBanterTimer);
      stageRefs.toastEl.setAttribute('data-visible', 'false');
      stageRefs.compactBtn.setAttribute('data-visible', 'false');
    }
    scheduleStateSync();
  };

  const unsubscribeLive = subscribeLiveConfig((snap) => {
    if (snap?.pet) {
      applyConfig(snap.pet);
    }
  });

  return {
    setConfig: applyConfig,

    getLiveSnapshot(): PetLiveSnapshot | null {
      if (isStale() || !activeRunning || !stageAnchored || !renderer) return null;
      const actors = renderer.getLiveActors();
      const activity: AmbientActivityState =
        lastMood === 'thinking'
          ? 'thinking'
          : lastMood === 'streaming' ||
              lastMood === 'tool_read' ||
              lastMood === 'tool_edit' ||
              lastMood === 'tool_cmd' ||
              lastMood === 'tool_web' ||
              lastMood === 'compacting'
            ? 'streaming'
            : lastMood === 'waiting'
              ? 'waiting'
              : lastMood === 'celebrate'
                ? 'celebrate'
                : lastMood === 'error'
                  ? 'error'
                  : lastMood === 'sleep'
                    ? 'sleep'
                    : 'idle';
      return {
        active: true,
        count: actors.length,
        trackInset: lastTrackInset,
        actors,
        activity,
        pulse: renderer.getPulse(),
        turnElapsedSec:
          wasTurnActive && lastParsedProgress ? Math.max(0, lastParsedProgress.elapsedMs / 1000) : 0,
      };
    },

    setAmbientLink(link: PetAmbientLinkState | null) {
      pendingAmbientLink = link;
      renderer?.setAmbientLink(link);
      if (!activeRunning || !petConfig.toast || obstructed || document.hidden || !link) return;
      const now = Date.now();
      const theme = link.theme ?? null;

      if (
        (theme === 'sakura' || theme === 'osmanthus' || theme === 'valentine') &&
        (lastMood === 'idle' || lastMood === 'typing') &&
        now - lastAmbientPetalShoutAt > 90_000
      ) {
        const cnt = 1 + (lastDerived?.sidekickCount ?? 0);
        for (let i = 0; i < cnt; i += 1) {
          const curUntil = link.headPetalUntil[i] ?? 0;
          if (curUntil > prevHeadPetals[i] && curUntil > 0) {
            lastAmbientPetalShoutAt = now;
            showSlang(i as PetActorId, 'ambient_petal', 3_100, 'status');
            break;
          }
        }
      }
      prevHeadPetals = [
        link.headPetalUntil[0] ?? 0,
        link.headPetalUntil[1] ?? 0,
        link.headPetalUntil[2] ?? 0,
      ];
    },

    dispose() {
      disposed = true;
      unsubscribeLive();
      teardownActive();
    },
  };
}
