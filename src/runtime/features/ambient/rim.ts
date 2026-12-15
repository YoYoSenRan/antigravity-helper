import {
  normalizeAmbientConfig,
  resolveAmbientTheme,
  type AmbientConfig,
  type AmbientThemeId,
} from '../../../shared/features/ambient.ts';
import type { ThemeConfig } from '../../../shared/core/config.ts';
import { normalizePetConfig, type PetMood } from '../../../shared/features/pet.ts';
import {
  detectHostThemeMode,
  findActiveComposerSurface,
  findAgentStateManager,
  findSplitOverlayTargets,
  getActiveConversationId,
  isComposerCompacting,
  isComposerRunning,
  isComposerSurfaceVisible,
  measureVisibleComposerSurface,
  SELECTORS,
  type AgentStateManager,
  type AgentStateProvider,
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
import { subscribeLiveConfig } from '../../host/rpc.ts';

export const COMPOSER_RIM_ID = 'agt-composer-rim';

export type ComposerRimMood = PetMood;

export type ComposerRimMode = 'flow' | 'sway' | 'sweep' | 'converge' | 'breathe' | 'alert';

export type RgbTriplet = readonly [number, number, number];

export interface ComposerRimPalette {
  readonly c1: RgbTriplet;
  readonly c2: RgbTriplet;
  readonly mode: ComposerRimMode;
}

export interface ComposerRimPetSignal {
  readonly mood: ComposerRimMood;
  readonly tps: number | null;
}

export interface ComposerRimMotionSnapshot {
  readonly active: boolean;
  readonly env: number;
  readonly cx: number;
  readonly width: number;
  readonly mode: ComposerRimMode;
}

export interface ComposerRimHandle {
  setConfig: (next: ThemeConfig) => void;
  dispose: () => void;
}

export interface MountComposerRimOptions {
  generation?: number;
}

interface AmbientRimColors {
  readonly dark1: RgbTriplet;
  readonly dark2: RgbTriplet;
  readonly light1: RgbTriplet;
  readonly light2: RgbTriplet;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const FRAME_MIN_INTERVAL_MS = 33;
const INNER_GLOW_BASE_PX = 240;
const STATE_DEBOUNCE_MS = 85;
const DISCOVER_DEBOUNCE_MS = 180;

// Balanced ("温润") restraint multipliers tuned for both dark/wallpaper and light surfaces.
const LINE_SCALE = 0.88;
const HALO_SCALE = 0.78;
const INNER_SCALE = 0.82;
const RAIL_SCALE = 0.82;

const AMBIENT_RIM_PALETTES: Readonly<Record<AmbientThemeId, AmbientRimColors>> = {
  winter: {
    dark1: [110, 185, 250],
    dark2: [224, 242, 255],
    light1: [56, 132, 212],
    light2: [104, 172, 232],
  },
  sakura: {
    dark1: [244, 124, 184],
    dark2: [255, 210, 234],
    light1: [212, 74, 144],
    light2: [238, 126, 182],
  },
  fireflies: {
    dark1: [112, 214, 132],
    dark2: [248, 232, 110],
    light1: [54, 158, 86],
    light2: [168, 174, 42],
  },
  ginkgo: {
    dark1: [244, 178, 52],
    dark2: [255, 232, 128],
    light1: [198, 128, 24],
    light2: [228, 166, 46],
  },
  hearth: {
    dark1: [248, 118, 48],
    dark2: [255, 212, 108],
    light1: [204, 78, 24],
    light2: [232, 138, 44],
  },
  jellyfish: {
    dark1: [152, 122, 252],
    dark2: [248, 138, 228],
    light1: [104, 78, 214],
    light2: [194, 74, 184],
  },
  christmas: {
    dark1: [248, 82, 92],
    dark2: [74, 224, 132],
    light1: [206, 46, 58],
    light2: [38, 156, 88],
  },
  lantern: {
    dark1: [246, 92, 78],
    dark2: [254, 214, 102],
    light1: [204, 58, 48],
    light2: [218, 148, 36],
  },
  osmanthus: {
    dark1: [242, 186, 68],
    dark2: [255, 238, 152],
    light1: [192, 132, 28],
    light2: [222, 168, 56],
  },
  fireworks: {
    dark1: [252, 88, 136],
    dark2: [255, 222, 102],
    light1: [212, 48, 96],
    light2: [224, 156, 32],
  },
  dragonboat: {
    dark1: [64, 212, 132],
    dark2: [188, 246, 156],
    light1: [32, 152, 88],
    light2: [96, 186, 68],
  },
  valentine: {
    dark1: [246, 76, 128],
    dark2: [255, 184, 212],
    light1: [204, 42, 92],
    light2: [234, 108, 148],
  },
  halloween: {
    dark1: [176, 114, 252],
    dark2: [255, 152, 52],
    light1: [126, 64, 204],
    light2: [218, 104, 22],
  },
};

// Shared singleton bridge so pet and ambient slices communicate with the single mounted rim instance.
let latestPetSignal: ComposerRimPetSignal | null = null;
const petSignalListeners = new Set<(sig: ComposerRimPetSignal | null) => void>();
let liveMotionReader: (() => ComposerRimMotionSnapshot | null) | null = null;

/**
 * Pushes live pet-derived working mood and TPS to the shared composer rim instance.
 * Pass `null` when the pet slice unmounts so the rim seamlessly switches to standalone detection.
 */
export function setComposerRimPetSignal(signal: ComposerRimPetSignal | null): void {
  latestPetSignal = signal;
  for (const fn of Array.from(petSignalListeners)) {
    try {
      fn(signal);
    } catch {
      // Isolate listener errors.
    }
  }
}

/**
 * Reads the current live motion crest of the composer rim (used by ambient particles for subtle harmony).
 */
export function getComposerRimMotion(): ComposerRimMotionSnapshot | null {
  try {
    return liveMotionReader ? liveMotionReader() : null;
  } catch {
    return null;
  }
}

export function isComposerRimWorkMood(mood: ComposerRimMood): boolean {
  return (
    mood === 'thinking' ||
    mood === 'streaming' ||
    mood === 'tool_read' ||
    mood === 'tool_edit' ||
    mood === 'tool_cmd' ||
    mood === 'tool_web' ||
    mood === 'compacting' ||
    mood === 'waiting' ||
    mood === 'celebrate' ||
    mood === 'error'
  );
}

/**
 * Resolves restrained colors and motion mode for the rounded-arch composer glow.
 * Harmonizes with the active ambient theme when enabled, falls back to standalone moonlight glass
 * when ambient is disabled, and preserves amber/coral semantics for waiting and error states.
 */
export function resolveComposerRimPalette(
  ambientTheme: AmbientThemeId | null,
  mood: ComposerRimMood,
  lightMode: boolean
): ComposerRimPalette {
  if (mood === 'waiting') {
    return {
      c1: lightMode ? [201, 130, 24] : [220, 160, 70],
      c2: lightMode ? [224, 160, 56] : [242, 202, 125],
      mode: 'breathe',
    };
  }
  if (mood === 'error') {
    return {
      c1: lightMode ? [196, 69, 69] : [217, 107, 107],
      c2: lightMode ? [214, 96, 96] : [239, 154, 154],
      mode: 'alert',
    };
  }

  const mode: ComposerRimMode =
    mood === 'thinking'
      ? 'sway'
      : mood === 'tool_read' || mood === 'tool_edit' || mood === 'tool_cmd' || mood === 'tool_web'
        ? 'sweep'
        : mood === 'compacting'
          ? 'converge'
          : 'flow';

  if (ambientTheme !== null) {
    const pal = AMBIENT_RIM_PALETTES[ambientTheme];
    return {
      c1: lightMode ? pal.light1 : pal.dark1,
      c2: lightMode ? pal.light2 : pal.dark2,
      mode,
    };
  }

  // Standalone mode (ambient disabled): quiet moonlight glass with muted semantic shifts.
  if (mood === 'thinking') {
    return {
      c1: lightMode ? [83, 108, 184] : [133, 152, 216],
      c2: lightMode ? [110, 138, 209] : [184, 200, 242],
      mode,
    };
  }
  if (mode === 'sweep') {
    return {
      c1: lightMode ? [58, 140, 118] : [106, 181, 159],
      c2: lightMode ? [91, 168, 149] : [168, 220, 208],
      mode,
    };
  }
  if (mood === 'compacting') {
    return {
      c1: lightMode ? [124, 98, 181] : [166, 146, 217],
      c2: lightMode ? [158, 128, 207] : [210, 194, 240],
      mode,
    };
  }
  return {
    c1: lightMode ? [79, 115, 184] : [134, 166, 220],
    c2: lightMode ? [114, 148, 214] : [198, 216, 245],
    mode,
  };
}

/**
 * Builds the top-arch SVG path tracing the composer's top-left corner, top edge, top-right corner,
 * and a soft vertical shoulder drop so moving light bends naturally around rounded corners.
 */
export function buildComposerRimArchPath(
  width: number,
  height: number,
  radius: number
): { d: string; archDrop: number; r: number } {
  const safeW = Math.max(80, Math.round(width));
  const safeH = Math.max(24, Math.round(height));
  const maxR = Math.min(28, Math.floor(safeW / 3), Math.floor(safeH / 2));
  const r = Math.max(0, Math.min(maxR, Math.round(radius)));
  const archDrop = Math.min(Math.max(r + 4, safeH - 2), r + 18);
  const d =
    r > 0
      ? `M 0.5,${archDrop} L 0.5,${r} A ${r},${r} 0 0 1 ${r},0.5 L ${safeW - r},0.5 A ${r},${r} 0 0 1 ${safeW - 0.5},${r} L ${safeW - 0.5},${archDrop}`
      : `M 0.5,${archDrop} L 0.5,0.5 L ${safeW - 0.5},0.5 L ${safeW - 0.5},${archDrop}`;
  return { d, archDrop, r };
}

function mixRgb(a: RgbTriplet, b: RgbTriplet, t: number): RgbTriplet {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

function rgba(rgb: RgbTriplet, a: number): string {
  const clamped = Math.max(0, Math.min(1, a));
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${clamped.toFixed(3)})`;
}

function createSvgNode(tag: string): Element {
  if (typeof document.createElementNS === 'function') {
    return document.createElementNS(SVG_NS, tag);
  }
  return document.createElement(tag);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object';
}

function resolveHostThemeLight(): boolean {
  const attr = document.documentElement?.getAttribute('data-agt-theme');
  if (attr === 'light') return true;
  if (attr === 'dark') return false;
  return detectHostThemeMode() === 'light';
}

let cachedRimReducedMotionMql: MediaQueryList | null | undefined;

function isMotionReduced(): boolean {
  try {
    if (document.documentElement?.classList?.contains('no-animations')) return true;
    if (document.body?.classList?.contains('no-animations')) return true;
    if (cachedRimReducedMotionMql === undefined) {
      cachedRimReducedMotionMql =
        typeof window.matchMedia === 'function'
          ? window.matchMedia('(prefers-reduced-motion: reduce)')
          : null;
    }
    if (cachedRimReducedMotionMql) {
      return Boolean(cachedRimReducedMotionMql.matches);
    }
  } catch {
    // Ignore matchMedia failures in non-browser tests.
  }
  return false;
}

/**
 * Lightweight standalone mood extractor used only when the pet slice is disabled.
 */
function deriveStandaloneMood(
  composerBox: HTMLElement | null,
  provider: AgentStateProvider | null
): ComposerRimMood {
  if (isComposerCompacting(composerBox, provider)) return 'compacting';

  const rawState = provider?.getState?.();
  if (isRecord(rawState)) {
    const slice = isRecord(rawState.trajectorySlice) ? rawState.trajectorySlice : null;
    const steps = Array.isArray(slice?.stepsInSlice) ? slice.stepsInSlice : [];
    let hasWaiting = false;
    let hasRunningTool = false;
    let hasStreamingText = false;
    let hasActiveStep = false;

    for (let i = Math.max(0, steps.length - 16); i < steps.length; i += 1) {
      const step = steps[i];
      if (!isRecord(step)) continue;
      const status = typeof step.status === 'string' ? step.status.toUpperCase() : '';
      if (status.includes('WAITING') || status.includes('PENDING_USER')) {
        hasWaiting = true;
      }
      if (status.includes('RUNNING') || status.includes('GENERATING') || status.includes('IN_PROGRESS')) {
        hasActiveStep = true;
        const type = typeof step.type === 'string' ? step.type.toUpperCase() : '';
        if (type.includes('PLANNER_RESPONSE') || type.includes('RESPONSE')) {
          hasStreamingText = true;
        } else if (type && !type.includes('THINK')) {
          hasRunningTool = true;
        }
      }
    }

    if (hasWaiting) return 'waiting';
    if (hasRunningTool) return 'tool_cmd';
    if (hasStreamingText) return 'streaming';
    if (hasActiveStep) return 'thinking';
  }

  return isComposerRunning(composerBox) ? 'streaming' : 'idle';
}

interface RimDomRefs {
  stageEl: HTMLDivElement;
  svgEl: Element;
  railGradEl: Element;
  beamGradEl: Element;
  beam2GradEl: Element;
  railStops: Element[];
  beamStops: Element[];
  beam2Stops: Element[];
  railPathEl: Element;
  haloPathEl: Element;
  corePathEl: Element;
  core2PathEl: Element;
  innerBaseEl: HTMLDivElement;
  innerGlowEl: HTMLDivElement;
}

function buildRimDom(uid: string): RimDomRefs {
  const stageEl = document.createElement('div');
  stageEl.id = COMPOSER_RIM_ID;
  stageEl.setAttribute('data-agt-i18n-ignore', 'true');
  stageEl.setAttribute('data-anchored', 'false');
  stageEl.setAttribute('data-active', 'false');

  const innerEl = document.createElement('div');
  innerEl.className = 'agt-rim-inner';
  innerEl.setAttribute('aria-hidden', 'true');

  const innerBaseEl = document.createElement('div');
  innerBaseEl.className = 'agt-rim-inner-base';

  const innerGlowEl = document.createElement('div');
  innerGlowEl.className = 'agt-rim-inner-glow';

  innerEl.append(innerBaseEl, innerGlowEl);

  const svgEl = createSvgNode('svg');
  svgEl.setAttribute('class', 'agt-rim-svg');
  svgEl.setAttribute('aria-hidden', 'true');

  const defs = createSvgNode('defs');

  const makeGrad = (id: string, offsets: readonly string[]): { grad: Element; stops: Element[] } => {
    const g = createSvgNode('linearGradient');
    g.setAttribute('id', id);
    g.setAttribute('gradientUnits', 'userSpaceOnUse');
    g.setAttribute('x1', '0');
    g.setAttribute('y1', '0');
    g.setAttribute('x2', '200');
    g.setAttribute('y2', '0');
    const stops: Element[] = [];
    for (const offset of offsets) {
      const stop = createSvgNode('stop');
      stop.setAttribute('offset', offset);
      stop.setAttribute('stop-color', 'rgba(255,255,255,0)');
      stop.setAttribute('stop-opacity', '1');
      g.appendChild(stop);
      stops.push(stop);
    }
    return { grad: g, stops };
  };

  const railG = makeGrad(`${uid}-rail`, ['0%', '10%', '50%', '90%', '100%']);
  const beamG = makeGrad(`${uid}-beam`, ['0%', '24%', '50%', '76%', '100%']);
  const beam2G = makeGrad(`${uid}-beam2`, ['0%', '24%', '50%', '76%', '100%']);
  const railGradEl = railG.grad;
  const beamGradEl = beamG.grad;
  const beam2GradEl = beam2G.grad;
  defs.appendChild(railGradEl);
  defs.appendChild(beamGradEl);
  defs.appendChild(beam2GradEl);
  svgEl.appendChild(defs);

  const makePath = (cls: string, gradId: string, strokeWidth: string): Element => {
    const p = createSvgNode('path');
    p.setAttribute('class', cls);
    p.setAttribute('fill', 'none');
    p.setAttribute('stroke', `url(#${gradId})`);
    p.setAttribute('stroke-width', strokeWidth);
    p.setAttribute('stroke-linecap', 'round');
    return p;
  };

  const railPathEl = makePath('agt-rim-rail', `${uid}-rail`, '1.15');
  const haloPathEl = makePath('agt-rim-halo', `${uid}-beam`, '4.5');
  const corePathEl = makePath('agt-rim-core', `${uid}-beam`, '1.65');
  const core2PathEl = makePath('agt-rim-core2', `${uid}-beam2`, '1.5');
  svgEl.appendChild(railPathEl);
  svgEl.appendChild(haloPathEl);
  svgEl.appendChild(corePathEl);
  svgEl.appendChild(core2PathEl);

  stageEl.append(innerEl, svgEl);

  return {
    stageEl,
    svgEl,
    railGradEl,
    beamGradEl,
    beam2GradEl,
    railStops: railG.stops,
    beamStops: beamG.stops,
    beam2Stops: beam2G.stops,
    railPathEl,
    haloPathEl,
    corePathEl,
    core2PathEl,
    innerBaseEl,
    innerGlowEl,
  };
}

let rimUidSeq = 0;

/**
 * Mounts the unified rounded-arch active border glow along the composer's top contour.
 * Dormant (zero DOM / zero observers / zero rAF) while `pet.glow` is false or while idle.
 * Automatically harmonizes with the active ambient theme when `ambient.enabled` is true.
 */
export function mountComposerRim(
  themeConfig: ThemeConfig,
  opts: MountComposerRimOptions = {}
): ComposerRimHandle {
  let disposed = false;
  let glowEnabled = normalizePetConfig(themeConfig.pet).glow;
  let ambientConfig: AmbientConfig = normalizeAmbientConfig(themeConfig.ambient);

  const isStale = (): boolean =>
    disposed || (opts.generation !== undefined && globalThis.__AGT_GEN__ !== opts.generation);

  document.getElementById(COMPOSER_RIM_ID)?.remove();

  let activeRunning = false;
  let refs: RimDomRefs | null = null;
  let currentComposerBox: HTMLElement | null = null;
  let currentSurfaceEl: HTMLElement | null = null;
  let stageAnchored = false;
  let surfaceInViewport = true;
  let lightMode = resolveHostThemeLight();

  let lastLeft = -999;
  let lastTop = -999;
  let lastW = -999;
  let lastH = -999;
  let lastRadius = 18;
  let currentW = 400;

  let curMood: ComposerRimMood = latestPetSignal?.mood ?? 'idle';
  let curTps: number | null = latestPetSignal?.tps ?? null;
  let activeEnv = 0;
  let phase = 0;
  let curC1: RgbTriplet = [134, 166, 220];
  let curC2: RgbTriplet = [198, 216, 245];
  let lastCx = 200;
  let lastMode: ComposerRimMode = 'flow';
  let reducedStaticPainted = false;

  let cachedAgentMgr: AgentStateManager | null = null;
  let subscribedProvider: AgentStateProvider | null = null;
  let unsubProvider: () => void = () => {};
  let currentCid: string | null = null;

  let unsubBodyDom: (() => void) | null = null;
  let unsubRootAttrs: (() => void) | null = null;
  let splitOverlayWatcher: SplitOverlayWatcher | null = null;
  let surfaceResizeObserver: ResizeObserver | null = null;
  let intersectionObserver: IntersectionObserver | null = null;

  let discoverTimer: number | null = null;
  let stateTimer: number | null = null;
  let rectSyncRafId: number | null = null;
  let loopRafId: number | null = null;
  let lastLoopMs = 0;

  let cachedResolvedAmbientTheme: AmbientThemeId | null = null;
  let cachedAmbientThemeKey = '';
  const resolveActiveAmbientTheme = (): AmbientThemeId | null => {
    if (!ambientConfig.enabled) {
      cachedResolvedAmbientTheme = null;
      cachedAmbientThemeKey = '';
      return null;
    }
    const key = ambientConfig.theme;
    if (key !== cachedAmbientThemeKey || cachedResolvedAmbientTheme === null) {
      cachedAmbientThemeKey = key;
      cachedResolvedAmbientTheme = resolveAmbientTheme(key);
    }
    return cachedResolvedAmbientTheme;
  };

  let paceTimer: number | null = null;
  let lastActiveAttr = 'false';
  let lastPaintMood: ComposerRimMood | null = null;
  let lastRailColorKey = '';
  let lastBeamColorKey = '';
  let lastInnerBaseColorKey = '';
  let lastInnerGlowColorKey = '';
  let lastPalKey = '';
  let cachedPal: ReturnType<typeof resolveComposerRimPalette> | null = null;
  const domWriteCache: string[] = [];
  const setAttrC = (slot: number, el: Element, attr: string, val: string) => {
    if (domWriteCache[slot] !== val) {
      domWriteCache[slot] = val;
      el.setAttribute(attr, val);
    }
  };
  const setOpC = (slot: number, el: HTMLElement, val: string) => {
    if (domWriteCache[slot] !== val) {
      domWriteCache[slot] = val;
      el.style.opacity = val;
    }
  };

  const resetDomWriteCache = () => {
    lastRailColorKey = '';
    lastBeamColorKey = '';
    lastInnerBaseColorKey = '';
    lastInnerGlowColorKey = '';
    domWriteCache.length = 0;
  };

  const stopLoop = () => {
    if (paceTimer !== null) {
      window.clearTimeout(paceTimer);
      paceTimer = null;
    }
    if (loopRafId !== null && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(loopRafId);
    }
    loopRafId = null;
    lastLoopMs = 0;
  };

  const setStopColors = (
    stops: readonly Element[],
    cEdge: RgbTriplet,
    cPeak: RgbTriplet,
    peakAlpha: number,
    midRatio = 0.34
  ) => {
    if (stops.length < 5) return;
    stops[0].setAttribute('stop-color', rgba(cEdge, 0));
    stops[1].setAttribute('stop-color', rgba(cEdge, peakAlpha * midRatio));
    stops[2].setAttribute('stop-color', rgba(cPeak, peakAlpha));
    stops[3].setAttribute('stop-color', rgba(cEdge, peakAlpha * midRatio));
    stops[4].setAttribute('stop-color', rgba(cEdge, 0));
  };

  const paintVisualFrame = (dt: number, staticReduced: boolean) => {
    if (!refs) return;
    const working = glowEnabled && isComposerRimWorkMood(curMood);
    const targetEnv = working ? 1 : 0;

    if (staticReduced) {
      activeEnv = targetEnv;
    } else {
      const rate = working ? 3.8 : 2.7;
      activeEnv += (targetEnv - activeEnv) * Math.min(1, dt * rate);
      if (Math.abs(activeEnv - targetEnv) < 0.002) activeEnv = targetEnv;
    }

    const activeTheme = resolveActiveAmbientTheme();
    const palKey = `${activeTheme ?? ''}|${curMood}|${lightMode ? 1 : 0}`;
    if (!cachedPal || lastPalKey !== palKey) {
      lastPalKey = palKey;
      cachedPal = resolveComposerRimPalette(activeTheme, curMood, lightMode);
    }
    const pal = cachedPal;
    lastMode = pal.mode;

    if (staticReduced || activeEnv < 0.02) {
      curC1 = pal.c1;
      curC2 = pal.c2;
    } else {
      const colorStep = Math.min(1, dt * 5.2);
      if (
        Math.abs(curC1[0] - pal.c1[0]) > 0.25 ||
        Math.abs(curC1[1] - pal.c1[1]) > 0.25 ||
        Math.abs(curC1[2] - pal.c1[2]) > 0.25
      ) {
        curC1 = mixRgb(curC1, pal.c1, colorStep);
      } else {
        curC1 = pal.c1;
      }
      if (
        Math.abs(curC2[0] - pal.c2[0]) > 0.25 ||
        Math.abs(curC2[1] - pal.c2[1]) > 0.25 ||
        Math.abs(curC2[2] - pal.c2[2]) > 0.25
      ) {
        curC2 = mixRgb(curC2, pal.c2, colorStep);
      } else {
        curC2 = pal.c2;
      }
    }

    if (activeEnv <= 0.001) {
      if (lastActiveAttr !== 'false') {
        lastActiveAttr = 'false';
        refs.stageEl.setAttribute('data-active', 'false');
      }
      setOpC(9, refs.innerGlowEl, '0');
      setOpC(8, refs.innerBaseEl, '0');
      return;
    }

    if (lastActiveAttr !== 'true') {
      lastActiveAttr = 'true';
      refs.stageEl.setAttribute('data-active', 'true');
    }

    const env = activeEnv;
    const celebrating = curMood === 'celebrate';
    if (celebrating && lastPaintMood !== 'celebrate') phase = 0;
    lastPaintMood = curMood;
    const sceneScale = (lightMode ? 0.86 : 1) * (celebrating ? 1.25 : 1);
    const w = Math.max(80, currentW);

    if (!staticReduced) {
      const flowSpeed =
        0.24 + (Math.min(240, Math.max(0, curTps ?? 90)) / 240) * 0.14;
      const speed = celebrating
        ? 0.5
        : pal.mode === 'sway'
          ? 0.24
          : pal.mode === 'sweep'
            ? 0.36
            : pal.mode === 'converge'
              ? 0.34
              : pal.mode === 'breathe'
                ? 0.3
                : pal.mode === 'alert'
                  ? 0.44
                  : flowSpeed;
      phase = (phase + dt * speed) % 1;
    }

    const c1Key = `${Math.round(curC1[0])},${Math.round(curC1[1])},${Math.round(curC1[2])}`;
    const c2Key = `${Math.round(curC2[0])},${Math.round(curC2[1])},${Math.round(curC2[2])}`;
    const pairColorKey = `${c1Key}|${c2Key}`;

    // 1. Curved base rail fading softly into left/right rounded corners (memoize stops; drive alpha via opacity).
    const railAlpha = env * (lightMode ? 0.27 : 0.32) * RAIL_SCALE;
    if (lastRailColorKey !== pairColorKey) {
      lastRailColorKey = pairColorKey;
      setStopColors(refs.railStops, curC1, curC2, 1, 0.65);
    }
    setAttrC(0, refs.railPathEl, 'opacity', railAlpha.toFixed(3));

    // 2. Primary / secondary moving filaments with smooth bell-curve shoulder fade.
    let cx = w * 0.5;
    let halfSpan = w * 0.28;
    let beamFade = 0.72;
    let showSecond = false;
    let cx2 = w * 0.5;
    let beamFade2 = 0;

    if (!staticReduced) {
      if (celebrating) {
        // One bright full-width sweep from left to right on completion
        const u = phase;
        cx = w * (0.04 + u * 0.92);
        halfSpan = w * 0.3;
        beamFade = Math.pow(Math.sin(Math.PI * u), 0.8);
      } else if (pal.mode === 'flow' || pal.mode === 'sweep') {
        const u = phase;
        const easedU = u - 0.04 * Math.sin(u * Math.PI * 2);
        cx = w * (0.04 + easedU * 0.92);
        halfSpan = w * (pal.mode === 'sweep' ? 0.2 : 0.25);
        beamFade = Math.pow(Math.sin(Math.PI * u), 1.15);

        if (pal.mode === 'flow') {
          showSecond = true;
          const u2 = (phase + 0.5) % 1;
          const easedU2 = u2 - 0.04 * Math.sin(u2 * Math.PI * 2);
          cx2 = w * (0.04 + easedU2 * 0.92);
          beamFade2 = Math.pow(Math.sin(Math.PI * u2), 1.15) * 0.72;
        }
      } else if (pal.mode === 'sway') {
        const s = 0.5 - 0.5 * Math.cos(phase * Math.PI * 2);
        cx = w * (0.14 + s * 0.72);
        halfSpan = w * 0.24;
        beamFade = 0.72 + 0.28 * Math.sin(s * Math.PI);
      } else if (pal.mode === 'converge') {
        const u = phase;
        const ease = 1 - Math.pow(1 - u, 2.2);
        cx = w * (0.08 + ease * 0.4);
        cx2 = w * (0.92 - ease * 0.4);
        halfSpan = w * (0.2 - ease * 0.06);
        beamFade = Math.sin(Math.PI * u);
        beamFade2 = beamFade;
        showSecond = true;
      } else if (pal.mode === 'alert') {
        // Error: both shoulders pulse together instead of a single breathing crest
        const pulse = Math.pow(0.5 + 0.5 * Math.sin(phase * Math.PI * 4), 2);
        cx = w * 0.2;
        cx2 = w * 0.8;
        halfSpan = w * 0.18;
        beamFade = 0.3 + 0.7 * pulse;
        beamFade2 = beamFade;
        showSecond = true;
      } else {
        const breath = 0.5 - 0.5 * Math.cos(phase * Math.PI * 2);
        cx = w * 0.5;
        halfSpan = w * (0.28 + breath * 0.14);
        beamFade = 0.36 + breath * 0.64;
      }
    }

    lastCx = cx;

    setAttrC(1, refs.beamGradEl, 'x1', (cx - halfSpan).toFixed(1));
    setAttrC(2, refs.beamGradEl, 'x2', (cx + halfSpan).toFixed(1));

    const corePeak = Math.min(0.92, env * beamFade * 0.78 * LINE_SCALE * sceneScale);

    if (lastBeamColorKey !== pairColorKey) {
      lastBeamColorKey = pairColorKey;
      setStopColors(refs.beamStops, curC1, curC2, 1, 0.34);
      setStopColors(refs.beam2Stops, curC1, curC2, 1, 0.34);
    }
    // Alert keeps both shoulders balanced: no halo on the left beam, inner wash centered across the full edge
    const alert = pal.mode === 'alert';
    setAttrC(3, refs.haloPathEl, 'opacity', alert ? '0' : Math.min(0.3, corePeak * 0.36 * HALO_SCALE).toFixed(3));
    setAttrC(4, refs.corePathEl, 'opacity', corePeak.toFixed(3));

    if (showSecond) {
      setAttrC(5, refs.beam2GradEl, 'x1', (cx2 - halfSpan * 0.92).toFixed(1));
      setAttrC(6, refs.beam2GradEl, 'x2', (cx2 + halfSpan * 0.92).toFixed(1));
      const core2Peak = Math.min(0.84, env * beamFade2 * (alert ? 0.78 : 0.72) * LINE_SCALE * sceneScale);
      setAttrC(7, refs.core2PathEl, 'opacity', core2Peak.toFixed(3));
    } else {
      setAttrC(7, refs.core2PathEl, 'opacity', '0');
    }

    // 3. Inner glass rim refraction clipped strictly by composer's rounded corners.
    // Keep gradient colors normalized at alpha=1 and animate opacity/transform on the compositor.
    const baseInnerOp = env * (lightMode ? 0.045 : 0.065) * INNER_SCALE;
    if (lastInnerBaseColorKey !== c1Key) {
      lastInnerBaseColorKey = c1Key;
      refs.innerBaseEl.style.background = `linear-gradient(180deg, ${rgba(curC1, 1)} 0%, ${rgba(curC1, 0)} 100%)`;
    }
    setOpC(8, refs.innerBaseEl, baseInnerOp.toFixed(3));

    const innerPeak = env * beamFade * (lightMode ? 0.15 : 0.2) * INNER_SCALE;
    const glowCx = alert ? w * 0.5 : cx;
    const innerW = Math.max(80, Math.round((alert ? w * 0.46 : halfSpan) * 2.15));
    const scaleX = innerW / INNER_GLOW_BASE_PX;
    const glowTx = `translate3d(${Math.round(glowCx - innerW / 2)}px, 0, 0) scaleX(${scaleX.toFixed(3)})`;
    if (domWriteCache[10] !== glowTx) {
      domWriteCache[10] = glowTx;
      refs.innerGlowEl.style.transform = glowTx;
    }
    if (lastInnerGlowColorKey !== pairColorKey) {
      lastInnerGlowColorKey = pairColorKey;
      refs.innerGlowEl.style.background = `radial-gradient(ellipse 50% 62% at 50% 42%, ${rgba(curC2, 1)} 0%, ${rgba(curC1, 0.42)} 48%, transparent 74%)`;
    }
    setOpC(9, refs.innerGlowEl, innerPeak.toFixed(3));
  };

  const shouldAnimate = (): boolean =>
    activeRunning &&
    !isStale() &&
    glowEnabled &&
    stageAnchored &&
    surfaceInViewport &&
    !document.hidden &&
    !hasActiveBrowserHole() &&
    (isComposerRimWorkMood(curMood) || activeEnv > 0.002);

  const ensureLoop = () => {
    if (!shouldAnimate()) {
      stopLoop();
      if (refs && (!glowEnabled || !isComposerRimWorkMood(curMood)) && activeEnv <= 0.002) {
        activeEnv = 0;
        if (lastActiveAttr !== 'false') {
          lastActiveAttr = 'false';
          refs.stageEl.setAttribute('data-active', 'false');
        }
      }
      return;
    }

    if (isMotionReduced()) {
      stopLoop();
      if (!reducedStaticPainted || activeEnv === 0) {
        paintVisualFrame(0.016, true);
        reducedStaticPainted = true;
      }
      return;
    }
    reducedStaticPainted = false;

    if (loopRafId !== null || paceTimer !== null || typeof window.requestAnimationFrame !== 'function') {
      return;
    }

    const scheduleNext = (waitMs: number) => {
      if (!shouldAnimate()) {
        stopLoop();
        return;
      }
      if (waitMs >= 10 && typeof window.setTimeout === 'function') {
        if (paceTimer === null && loopRafId === null) {
          paceTimer = window.setTimeout(() => {
            paceTimer = null;
            if (shouldAnimate() && loopRafId === null) {
              loopRafId = window.requestAnimationFrame(tick);
            }
          }, waitMs);
        }
        return;
      }
      if (loopRafId === null) {
        loopRafId = window.requestAnimationFrame(tick);
      }
    };

    const tick = (now: number) => {
      loopRafId = null;
      if (!shouldAnimate()) {
        stopLoop();
        return;
      }
      const isFirstFrame = lastLoopMs === 0;
      const elapsed = isFirstFrame ? FRAME_MIN_INTERVAL_MS : now - lastLoopMs;
      if (!isFirstFrame && elapsed + 4 < FRAME_MIN_INTERVAL_MS) {
        scheduleNext(Math.max(10, FRAME_MIN_INTERVAL_MS - elapsed - 4));
        return;
      }
      const dt = isFirstFrame ? 0.025 : Math.min(0.06, elapsed / 1000);
      lastLoopMs = now;
      paintVisualFrame(dt, false);

      if (shouldAnimate()) {
        // Use timer pacing on real 60/120Hz displays (elapsed < 40ms) while preserving direct rAF stepping in unit tests.
        scheduleNext(!isFirstFrame && elapsed < 40 ? FRAME_MIN_INTERVAL_MS - 6 : 0);
      } else {
        stopLoop();
      }
    };
    loopRafId = window.requestAnimationFrame(tick);
  };

  const setStageAnchored = (anchored: boolean) => {
    stageAnchored = anchored;
    refs?.stageEl.setAttribute('data-anchored', anchored ? 'true' : 'false');
    if (!anchored) {
      stopLoop();
    } else {
      ensureLoop();
    }
  };

  const syncStandaloneProvider = () => {
    if (!activeRunning || latestPetSignal !== null) {
      if (subscribedProvider) {
        unsubProvider();
        unsubProvider = () => {};
        subscribedProvider = null;
        currentCid = null;
      }
      return;
    }

    const cid = getActiveConversationId(currentComposerBox);
    if (!cachedAgentMgr) {
      cachedAgentMgr = findAgentStateManager(currentComposerBox);
    }
    const provider = (cachedAgentMgr && cid ? cachedAgentMgr.peek(cid) : null) ?? null;
    if (provider !== subscribedProvider || cid !== currentCid) {
      unsubProvider();
      unsubProvider = () => {};
      subscribedProvider = provider;
      currentCid = cid;
      if (provider && typeof provider.onDidChange === 'function') {
        try {
          const sub = provider.onDidChange(() => {
            scheduleStateSync();
          });
          if (typeof sub === 'function') {
            unsubProvider = sub;
          } else if (sub && typeof sub.dispose === 'function') {
            unsubProvider = () => sub.dispose();
          }
        } catch {
          unsubProvider = () => {};
        }
      }
    }
  };

  const syncLiveMood = () => {
    if (!activeRunning || isStale()) return;

    if (latestPetSignal !== null) {
      syncStandaloneProvider();
      curMood = latestPetSignal.mood;
      curTps = latestPetSignal.tps;
    } else {
      syncStandaloneProvider();
      curMood = deriveStandaloneMood(currentComposerBox, subscribedProvider);
      curTps = null;
    }

    reducedStaticPainted = false;
    ensureLoop();
  };

  const scheduleStateSync = () => {
    if (!activeRunning || stateTimer !== null) return;
    stateTimer = window.setTimeout(() => {
      stateTimer = null;
      syncLiveMood();
    }, STATE_DEBOUNCE_MS);
  };

  const syncStageRect = () => {
    if (isStale() || !activeRunning || !refs) return;
    const el = currentSurfaceEl;
    const measured = measureVisibleComposerSurface(el);
    if (!measured) {
      if (stageAnchored) setStageAnchored(false);
      splitOverlayWatcher?.syncTargets(findSplitOverlayTargets(el));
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

    const nextLeft = Math.round(r.left);
    const nextTop = Math.round(r.top);
    const nextW = Math.round(r.width);
    const nextH = Math.round(r.height);

    let nextRadius = lastRadius;
    const parsed = parseFloat(measured.computedStyle?.borderTopLeftRadius || '18');
    if (Number.isFinite(parsed) && parsed >= 0) {
      nextRadius = Math.min(28, Math.round(parsed));
    }

    const radiusChanged = nextRadius !== lastRadius;
    const posChanged = Math.abs(nextLeft - lastLeft) > 0.5 || Math.abs(nextTop - lastTop) > 0.5;
    const sizeChanged = Math.abs(nextW - lastW) > 0.5 || Math.abs(nextH - lastH) > 0.5;
    const shapeChanged = sizeChanged || radiusChanged;

    if (posChanged || shapeChanged) {
      lastLeft = nextLeft;
      lastTop = nextTop;
      lastW = nextW;
      lastH = nextH;
      lastRadius = nextRadius;
      currentW = Math.max(80, nextW);

      refs.stageEl.style.left = `${nextLeft}px`;
      refs.stageEl.style.top = `${nextTop}px`;
      if (shapeChanged) {
        refs.stageEl.style.width = `${nextW}px`;
        refs.stageEl.style.height = `${nextH}px`;
        refs.stageEl.style.setProperty('--agt-rim-radius', `${nextRadius}px`);

        const { d, archDrop } = buildComposerRimArchPath(nextW, nextH, nextRadius);
        refs.svgEl.setAttribute('viewBox', `0 0 ${nextW} ${archDrop + 6}`);
        if ('style' in refs.svgEl && refs.svgEl.style) {
          (refs.svgEl as HTMLElement).style.height = `${archDrop + 6}px`;
        } else {
          refs.svgEl.setAttribute('height', String(archDrop + 6));
        }
        refs.railPathEl.setAttribute('d', d);
        refs.haloPathEl.setAttribute('d', d);
        refs.corePathEl.setAttribute('d', d);
        refs.core2PathEl.setAttribute('d', d);
        refs.railGradEl.setAttribute('x1', '0');
        refs.railGradEl.setAttribute('x2', String(nextW));
        reducedStaticPainted = false;
      }
    }

    if (!stageAnchored) {
      setStageAnchored(true);
    }
  };

  const scheduleRectSync = () => {
    if (!activeRunning || rectSyncRafId !== null) return;
    if (typeof window.requestAnimationFrame !== 'function') {
      syncStageRect();
      return;
    }
    rectSyncRafId = window.requestAnimationFrame(() => {
      rectSyncRafId = null;
      syncStageRect();
    });
  };

  const bindComposerSurface = (composerBox: HTMLElement | null, surfaceEl: HTMLElement) => {
    if (!refs || !document.body) return;
    if (!refs.stageEl.isConnected) {
      document.body.appendChild(refs.stageEl);
    }
    currentComposerBox = composerBox;
    currentSurfaceEl = surfaceEl;
    cachedAgentMgr = null;

    surfaceResizeObserver?.disconnect();
    surfaceResizeObserver = null;
    if (typeof ResizeObserver === 'function') {
      surfaceResizeObserver = new ResizeObserver(() => {
        scheduleRectSync();
      });
      surfaceResizeObserver.observe(surfaceEl);
      const convView =
        typeof surfaceEl.closest === 'function'
          ? surfaceEl.closest<HTMLElement>(SELECTORS.conversationView)
          : null;
      if (convView && convView !== surfaceEl) surfaceResizeObserver.observe(convView);
      if (document.body) surfaceResizeObserver.observe(document.body);
    }

    intersectionObserver?.disconnect();
    intersectionObserver = null;
    surfaceInViewport = true;
    if (typeof IntersectionObserver === 'function') {
      intersectionObserver = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (!entry) return;
          surfaceInViewport = entry.isIntersecting;
          ensureLoop();
        },
        { threshold: 0.01 }
      );
      intersectionObserver.observe(surfaceEl);
    }

    splitOverlayWatcher?.syncTargets(findSplitOverlayTargets(surfaceEl));
    syncStageRect();
    syncLiveMood();
  };

  const discoverAndBind = () => {
    if (isStale() || !activeRunning) return;
    if (currentSurfaceEl && isComposerSurfaceVisible(currentSurfaceEl)) {
      syncStageRect();
      syncLiveMood();
      return;
    }
    const found = findActiveComposerSurface();
    if (!found) {
      if (stageAnchored) setStageAnchored(false);
      return;
    }
    bindComposerSurface(found.composerBox, found.surfaceEl);
  };

  const scheduleDiscover = () => {
    if (!activeRunning || discoverTimer !== null) return;
    discoverTimer = window.setTimeout(() => {
      discoverTimer = null;
      discoverAndBind();
    }, DISCOVER_DEBOUNCE_MS);
  };

  const onWindowResize = () => scheduleRectSync();
  const onDocTransitionEnd = (e: TransitionEvent) => {
    if (!activeRunning || !isRelevantLayoutTransition(e)) return;
    scheduleRectSync();
  };
  const onVisibilityChange = () => {
    if (document.hidden) {
      stopLoop();
    } else {
      cachedAmbientThemeKey = '';
      scheduleRectSync();
      ensureLoop();
    }
  };
  const onDocClick = () => {
    if (latestPetSignal === null) scheduleStateSync();
  };

  const onPetSignal = (sig: ComposerRimPetSignal | null) => {
    if (!activeRunning) return;
    if (sig !== null) {
      curMood = sig.mood;
      curTps = sig.tps;
      syncStandaloneProvider();
      reducedStaticPainted = false;
      ensureLoop();
    } else {
      scheduleStateSync();
    }
  };

  const startActive = () => {
    if (activeRunning || isStale()) return;
    activeRunning = true;

    rimUidSeq += 1;
    refs = buildRimDom(`agt-rim-${rimUidSeq}`);
    lightMode = resolveHostThemeLight();
    activeEnv = 0;
    reducedStaticPainted = false;

    petSignalListeners.add(onPetSignal);
    liveMotionReader = () => {
      if (!activeRunning || !stageAnchored || activeEnv <= 0.01) return null;
      return {
        active: true,
        env: activeEnv,
        cx: lastCx,
        width: currentW,
        mode: lastMode,
      };
    };

    unsubBodyDom = subscribeBodyChildList(
      () => {
        if (isStale() || !activeRunning) return;
        if (
          !currentSurfaceEl ||
          !currentSurfaceEl.isConnected ||
          !refs?.stageEl.isConnected ||
          !stageAnchored
        ) {
          scheduleDiscover();
        } else {
          scheduleRectSync();
          if (latestPetSignal === null) {
            scheduleStateSync();
          }
        }
      },
      { ignoreFloatingAndSidebar: true }
    );

    unsubRootAttrs = subscribeRootAttributes(
      () => {
        const nextLight = resolveHostThemeLight();
        if (nextLight !== lightMode) {
          lightMode = nextLight;
          lastRailColorKey = '';
          lastBeamColorKey = '';
          lastInnerBaseColorKey = '';
          lastInnerGlowColorKey = '';
          reducedStaticPainted = false;
        }
        ensureLoop();
      },
      {
        htmlAttributes: ['class', 'data-agt-theme', 'data-agt-wallpaper-hole'],
        bodyAttributes: ['class', ...BROWSER_HOLE_BODY_ATTRS],
      }
    );

    splitOverlayWatcher = createSharedSplitOverlayWatcher(() => {
      scheduleDiscover();
    });

    lastActiveAttr = 'false';
    cachedAmbientThemeKey = '';
    resetDomWriteCache();
    window.addEventListener('resize', onWindowResize);
    document.addEventListener('transitionend', onDocTransitionEnd, { passive: true });
    document.addEventListener('visibilitychange', onVisibilityChange);
    document.addEventListener('click', onDocClick);

    discoverAndBind();
  };

  const teardownActive = () => {
    if (!activeRunning) {
      document.getElementById(COMPOSER_RIM_ID)?.remove();
      return;
    }
    activeRunning = false;
    stopLoop();
    petSignalListeners.delete(onPetSignal);
    liveMotionReader = null;

    if (discoverTimer !== null) {
      window.clearTimeout(discoverTimer);
      discoverTimer = null;
    }
    if (stateTimer !== null) {
      window.clearTimeout(stateTimer);
      stateTimer = null;
    }
    if (rectSyncRafId !== null && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(rectSyncRafId);
      rectSyncRafId = null;
    }

    unsubProvider();
    unsubProvider = () => {};
    subscribedProvider = null;
    cachedAgentMgr = null;
    currentCid = null;

    unsubBodyDom?.();
    unsubBodyDom = null;
    unsubRootAttrs?.();
    unsubRootAttrs = null;
    splitOverlayWatcher?.dispose();
    splitOverlayWatcher = null;
    surfaceResizeObserver?.disconnect();
    surfaceResizeObserver = null;
    intersectionObserver?.disconnect();
    intersectionObserver = null;

    window.removeEventListener('resize', onWindowResize);
    document.removeEventListener('transitionend', onDocTransitionEnd);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    document.removeEventListener('click', onDocClick);

    refs?.stageEl.remove();
    refs = null;
    currentComposerBox = null;
    currentSurfaceEl = null;
    stageAnchored = false;
    lastLeft = -999;
    lastTop = -999;
    lastW = -999;
    lastH = -999;
    activeEnv = 0;
  };

  if (glowEnabled) {
    startActive();
  }

  const applyConfig = (next: Partial<Pick<ThemeConfig, 'pet' | 'ambient'>>) => {
    if (isStale()) return;
    const nextGlow = next.pet ? normalizePetConfig(next.pet).glow : glowEnabled;
    const nextAmbient = next.ambient ? normalizeAmbientConfig(next.ambient) : ambientConfig;
    const glowChanged = nextGlow !== glowEnabled;
    const ambientChanged =
      nextAmbient.enabled !== ambientConfig.enabled || nextAmbient.theme !== ambientConfig.theme;

    if (!glowChanged && !ambientChanged) return;

    glowEnabled = nextGlow;
    ambientConfig = nextAmbient;
    cachedAmbientThemeKey = '';

    if (!glowEnabled) {
      teardownActive();
      return;
    }
    if (!activeRunning) {
      startActive();
      return;
    }
    reducedStaticPainted = false;
    ensureLoop();
  };

  const unsubscribeLive = subscribeLiveConfig((snap) => {
    if (!snap) return;
    applyConfig({
      pet: snap.pet,
      ambient: snap.ambient,
    });
  });

  return {
    setConfig(next: ThemeConfig) {
      applyConfig(next);
    },
    dispose() {
      disposed = true;
      unsubscribeLive();
      teardownActive();
    },
  };
}
