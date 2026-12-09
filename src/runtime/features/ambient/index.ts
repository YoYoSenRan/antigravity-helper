import {
  AMBIENT_THEME_IDS,
  getAmbientThemeMeta,
  normalizeAmbientConfig,
  resolveAmbientTheme,
  type AmbientActivityState,
  type AmbientConfig,
  type AmbientThemeId,
  type PetAmbientLinkState,
  type PetLiveSnapshot,
} from '../../../shared/features/ambient.ts';
import type { ThemeConfig } from '../../../shared/core/config.ts';
import {
  detectHostThemeMode,
  findActiveComposerSurface,
  findComposerEditor,
  findSplitOverlayTargets,
  isComposerRunning,
  isDynamicUpperSlotObstructing,
  measureVisibleComposerSurface,
  readEditorPlainText,
  SELECTORS,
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
import { callDaemon, isDaemonRpcAvailable, subscribeLiveConfig } from '../../host/rpc.ts';
import { getComposerRimMotion } from './rim.ts';

export const AMBIENT_STAGE_ID = 'agt-ambient-stage';
export const AMBIENT_MENU_ID = 'agt-amb-ctx-menu';
const NATIVE_HOLIDAY_HIDE_ATTR = 'data-agt-hide-native-holiday';

const TOP_BLEED_X = 24;
const TOP_CANVAS_H = 204;
const RIDGE_Y = 172;
const SNOW_MAX_DEPTH = 5.8;
const MAX_PUFFS = 88;
const DISCOVER_DEBOUNCE_MS = 180;

interface WakePoint {
  x: number;
  y: number;
  life: number;
}

interface LightningBolt {
  x: number;
  pts: Array<readonly [number, number]>;
  forks: Array<readonly [number, number, number, number]>;
  life: number;
  maxLife: number;
}

interface SunbeamEvent {
  x: number;
  life: number;
  maxLife: number;
}

const THEME_CANOPY_RGB: Readonly<Record<AmbientThemeId, readonly [string, string]>> = {
  winter: ['147,197,253', '96,158,218'],
  rain: ['125,186,232', '56,142,196'],
  sakura: ['244,168,200', '214,112,158'],
  ginkgo: ['242,192,92', '196,136,44'],
  fireflies: ['190,224,116', '78,156,74'],
  christmas: ['248,180,120', '196,92,84'],
  lantern: ['251,182,92', '212,96,68'],
  cyber: ['103,232,249', '14,148,176'],
  stardust: ['178,162,246', '104,88,188'],
  aurora: ['110,222,202', '64,146,162'],
  coffee: ['234,186,138', '166,108,62'],
  bubbles: ['156,214,248', '56,146,204'],
  osmanthus: ['246,204,110', '196,144,52'],
};

export interface AmbientPetBridge {
  getLiveSnapshot: () => PetLiveSnapshot | null;
  setAmbientLink: (link: PetAmbientLinkState | null) => void;
}

export interface MountAmbientOptions {
  generation?: number;
  pet?: AmbientPetBridge | null;
  getPet?: () => AmbientPetBridge | null;
}

export interface AmbientHandle {
  dispose: () => void;
  setConfig: (next: AmbientConfig) => void;
}

interface FrostSpeck {
  x: number;
  y: number;
  d: number;
  a: number;
  sz: number;
}

interface Icicle {
  x: number;
  w: number;
  len: number;
}

interface SnowFootprint {
  x: number;
  depth: number;
  age: number;
}

interface EaveDrop {
  x: number;
  swelling: number;
  rate: number;
  falling: boolean;
  y: number;
  vy: number;
}

interface GlassDrop {
  group: 0 | 1;
  x: number;
  y: number;
  r: number;
  trail: number;
  alpha: number;
  pause: number;
  slide: number;
}

interface RestingLeaf {
  x: number;
  y: number;
  scale: number;
  rot: number;
  shade: number;
  kickedCooldown: number;
}

interface RestingPetal {
  x: number;
  y: number;
  scale: number;
  rot: number;
  shade: number;
}

interface GrassBlade {
  x: number;
  h: number;
  lean: number;
  ph: number;
  hasDew: boolean;
}

interface LivingMote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  scale: number;
  rot: number;
  vrot: number;
  flip: number;
  vflip: number;
  r: number;
  len: number;
  shade: number;
  depth: 0 | 1;
  ph: number;
  alpha: number;
  crystal: boolean;
  sparkle: boolean;
  warm: boolean;
  gold: boolean;
  age: number;
  maxAge: number;
  amp: number;
  freq: number;
  trail: Array<{ x: number; y: number }>;
}

interface PuffParticle {
  kind: AmbientThemeId;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  rot: number;
  vrot: number;
  life: number;
  maxLife: number;
  shade: number;
  fw: boolean;
}

interface WaterRipple {
  x: number;
  y: number;
  r: number;
  maxR: number;
  life: number;
  maxLife: number;
  color: string;
}

interface SpriteBank {
  sakura: HTMLCanvasElement[];
  ginkgo: HTMLCanvasElement[];
  snowCrystal: HTMLCanvasElement | null;
  bubble: HTMLCanvasElement | null;
  osmanthus: HTMLCanvasElement | null;
  crescentMoon: HTMLCanvasElement | null;
  auroraStrip: HTMLCanvasElement | null;
  fireflyWarmGlow: HTMLCanvasElement | null;
  fireflyCoolGlow: HTMLCanvasElement | null;
  lanternGoldGlow: HTMLCanvasElement | null;
  lanternRedGlow: HTMLCanvasElement | null;
  microLantern: HTMLCanvasElement | null;
  christmasLightGlows: Array<HTMLCanvasElement | null>;
  rainDrop: HTMLCanvasElement | null;
  cyberPulseGlow: HTMLCanvasElement | null;
}

function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 1831565813) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function resolveThemeMode(): 'light' | 'dark' {
  const attr = document.documentElement?.getAttribute('data-agt-theme');
  if (attr === 'light' || attr === 'dark') return attr;
  return detectHostThemeMode();
}

let activeReducedMotionQuery: MediaQueryList | null = null;
const reducedMotionSubscribers = new Set<() => void>();

function onReducedMotionChange(): void {
  for (const cb of Array.from(reducedMotionSubscribers)) {
    try {
      cb();
    } catch {}
  }
}

function attachReducedMotionQuery(): void {
  if (activeReducedMotionQuery) return;
  try {
    if (typeof window.matchMedia === 'function') {
      const mql = window.matchMedia('(prefers-reduced-motion: reduce)');
      mql.addEventListener?.('change', onReducedMotionChange);
      activeReducedMotionQuery = mql;
    }
  } catch {
    activeReducedMotionQuery = null;
  }
}

function detachReducedMotionQuery(): void {
  const mql = activeReducedMotionQuery;
  activeReducedMotionQuery = null;
  if (!mql) return;
  try {
    mql.removeEventListener?.('change', onReducedMotionChange);
  } catch {}
}

function subscribeReducedMotionChange(cb: () => void): () => void {
  if (reducedMotionSubscribers.size === 0) {
    attachReducedMotionQuery();
  }
  reducedMotionSubscribers.add(cb);
  return () => {
    if (!reducedMotionSubscribers.delete(cb)) return;
    if (reducedMotionSubscribers.size === 0) {
      detachReducedMotionQuery();
    }
  };
}

function isReducedMotion(): boolean {
  if (activeReducedMotionQuery) {
    return Boolean(activeReducedMotionQuery.matches);
  }
  try {
    if (typeof window.matchMedia === 'function') {
      return Boolean(window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }
  } catch {}
  return false;
}

function isAmbientMotionPaused(): boolean {
  return isReducedMotion();
}

function parseCssColorToRgbTriplet(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;
  const rgbMatch = s.match(/rgba?\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})/i);
  if (rgbMatch) {
    return `${rgbMatch[1]},${rgbMatch[2]},${rgbMatch[3]}`;
  }
  const hex = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hex) {
    const h = hex[1];
    if (h.length === 3) {
      const r = parseInt(h[0] + h[0], 16);
      const g = parseInt(h[1] + h[1], 16);
      const b = parseInt(h[2] + h[2], 16);
      return `${r},${g},${b}`;
    }
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    return `${r},${g},${b}`;
  }
  return null;
}

function readAccentRgbTriplet(light: boolean): string {
  const fallback = light ? '124,58,237' : '198,160,246';
  try {
    if (typeof window.getComputedStyle !== 'function' || !document.documentElement) return fallback;
    const cs = window.getComputedStyle(document.documentElement);
    for (const prop of ['--agt-accent', '--primary']) {
      const parsed = parseCssColorToRgbTriplet(cs.getPropertyValue(prop));
      if (parsed) return parsed;
    }
  } catch {
    // Ignore detached style lookups.
  }
  return fallback;
}

function makeOffscreen(
  size: number,
  drawFn: (ctx: CanvasRenderingContext2D, size: number) => void
): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = size * 2;
  c.height = size * 2;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.scale(2, 2);
    drawFn(ctx, size);
  }
  return c;
}

function setupCanvas(
  canvas: HTMLCanvasElement,
  w: number,
  h: number
): CanvasRenderingContext2D | null {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.max(1, Math.round(w * dpr));
  canvas.height = Math.max(1, Math.round(h * dpr));
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  const ctx = canvas.getContext('2d');
  if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

function matchesAnySelector(el: Element | null, selectors: readonly string[]): boolean {
  if (!el) return false;
  for (const sel of selectors) {
    if (el.closest(sel)) return true;
  }
  return false;
}

const CORNER_PALETTES: Readonly<
  Record<Exclude<AmbientThemeId, 'stardust'>, readonly [string, string, string, string, string, string]>
> = {
  winter: ['110,162,218', '92,152,216', '62,118,182', '196,224,255', '235,246,255', '226,240,255'],
  rain: ['56,158,218', '36,138,198', '24,116,176', '148,197,255', '196,228,255', '214,238,255'],
  sakura: ['244,114,182', '228,88,154', '212,64,132', '249,168,212', '252,214,234', '253,224,238'],
  ginkgo: ['224,148,28', '206,128,18', '184,104,12', '251,191,36', '253,224,71', '252,211,77'],
  fireflies: ['20,168,120', '14,148,104', '214,154,28', '134,239,172', '167,243,208', '253,224,71'],
  christmas: ['196,52,52', '34,134,76', '204,142,24', '248,113,113', '74,222,128', '253,224,71'],
  lantern: ['220,56,42', '214,136,24', '204,64,42', '251,146,60', '253,224,71', '248,113,113'],
  cyber: ['14,138,166', '6,162,188', '14,118,144', '56,189,248', '103,232,249', '125,211,252'],
  aurora: ['20,174,156', '99,102,241', '13,148,136', '94,234,212', '167,139,250', '153,246,228'],
  coffee: ['180,96,36', '176,84,24', '146,72,22', '245,194,143', '253,222,186', '254,243,199'],
  bubbles: ['36,162,224', '124,96,232', '14,148,214', '125,211,252', '196,181,253', '186,230,253'],
  osmanthus: ['217,138,20', '234,158,28', '180,104,12', '252,211,77', '254,240,138', '253,224,71'],
};

const CYBER_TRACES: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
  [[6, 11], [42, 11], [56, 25], [116, 25]],
  [[6, 18], [32, 18], [46, 32], [96, 32]],
  [[6, 25], [22, 25], [36, 39], [72, 39]],
  [[24, 4], [24, 15], [34, 25], [34, 64]],
  [[48, 4], [48, 12], [62, 26], [62, 52]],
];

const CORNER_PTS: Readonly<Record<string, ReadonlyArray<readonly [number, number, number]>>> = {
  winter: [[18, 14, 1.35], [44, 11, 1.05], [26, 36, 1.15], [68, 18, 1.25], [15, 52, 1.0], [50, 34, 1.0]],
  ginkgo: [[38, 12, 1.15], [78, 22, 1.05], [30, 44, 1.0], [60, 34, 0.95]],
  starMaj: [[26, 16, 1.35], [74, 42, 1.2], [44, 46, 1.1]],
  starMin: [[52, 22, 1.4], [82, 18, 1.3], [22, 54, 1.3]],
  xmas: [[28, 10, 1.15], [46, 23, 1.45], [64, 12, 1.15], [82, 25, 1.45], [100, 14, 1.15], [118, 27, 1.35]],
  lantern: [[24, 12, 1.1], [52, 14, 1.25], [82, 11, 1.0], [16, 40, 1.15], [42, 34, 1.05], [66, 26, 0.95]],
  osmanthus: [[34, 14, 1.05], [64, 26, 1.15], [42, 42, 1.0]],
  fireflies: [[16, 18, 1.5], [38, 14, 1.3], [56, 26, 1.4], [28, 38, 1.2], [74, 16, 1.35], [18, 48, 1.2]],
  aurMaj: [[20, 14, 1.2], [56, 22, 1.1], [32, 38, 1.0]],
  aurMin: [[42, 12, 1.2], [76, 16, 1.15], [16, 46, 1.1], [62, 36, 1.05], [92, 24, 1.1]],
};

const rgba = (rgb: string, a: number): string => `rgba(${rgb},${a.toFixed(3)})`;

function fillDot(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

function drawGlow(
  ctx: CanvasRenderingContext2D,
  spr: HTMLCanvasElement | null | undefined,
  cx: number,
  cy: number,
  r: number,
  alpha: number
): void {
  if (!spr) return;
  const prev = ctx.globalAlpha;
  ctx.globalAlpha = alpha;
  ctx.drawImage(spr, cx - r, cy - r, r * 2, r * 2);
  ctx.globalAlpha = prev;
}

function drawFourPointStar(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  color: string
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, -r * 2.2);
  ctx.quadraticCurveTo(0, 0, r * 2.2, 0);
  ctx.quadraticCurveTo(0, 0, 0, r * 2.2);
  ctx.quadraticCurveTo(0, 0, -r * 2.2, 0);
  ctx.quadraticCurveTo(0, 0, 0, -r * 2.2);
  ctx.fill();
  ctx.restore();
}

function drawCornerTwinkles(
  ctx: CanvasRenderingContext2D,
  pts: ReadonlyArray<readonly [number, number, number]>,
  t: number,
  scale: number,
  rgb: string,
  baseAlpha: number,
  speed: number,
  star: boolean
): void {
  for (let i = 0; i < pts.length; i += 1) {
    const [x, y, r] = pts[i];
    const tw = 0.42 + 0.58 * Math.sin(t * speed + i * 1.7 + x * 0.08);
    const col = rgba(rgb, baseAlpha * tw);
    if (star) {
      drawFourPointStar(ctx, x * scale, y * scale, r * scale, col);
    } else {
      ctx.fillStyle = col;
      fillDot(ctx, x * scale, y * scale, r * scale);
    }
  }
}

function drawMicroLantern(
  ctx: CanvasRenderingContext2D,
  x: number,
  topY: number,
  swayRad: number,
  sprite?: HTMLCanvasElement | null
): void {
  if (!sprite || typeof ctx.drawImage !== 'function') return;
  ctx.save();
  ctx.translate(x, topY);
  ctx.rotate(swayRad);
  ctx.drawImage(sprite, -22, -6, 44, 44);
  ctx.strokeStyle = '#ef4444';
  ctx.lineWidth = 1.1;
  ctx.beginPath();
  ctx.moveTo(0, 17.2);
  ctx.quadraticCurveTo(swayRad * 8, 21, swayRad * 14, 24.5);
  ctx.stroke();
  ctx.restore();
}

function drawFractalFern(
  ctx: CanvasRenderingContext2D,
  seed: number,
  x: number,
  y: number,
  ang: number,
  len: number,
  depth: number,
  alpha: number,
  progress: number
): void {
  if (progress <= 0 || len < 2.2) return;
  const rand = mulberry32(seed);
  const segs = Math.max(3, Math.round(len / 4.2));
  const stepLen = len / segs;
  let px = x;
  let py = y;
  let curAng = ang;
  for (let i = 1; i <= segs; i += 1) {
    curAng += (rand() - 0.5) * 0.16;
    const t = i / segs;
    const prevT = (i - 1) / segs;
    const r1 = rand();
    const r2 = rand();
    const nx = px + Math.cos(curAng) * stepLen;
    const ny = py + Math.sin(curAng) * stepLen;
    if (prevT < progress) {
      const frac = Math.min(1, (progress - prevT) * segs);
      ctx.globalAlpha = Math.max(0, Math.min(1, alpha * (1 - t * 0.68)));
      ctx.lineWidth = Math.max(0.45, (1.05 - depth * 0.28) * (1 - t * 0.42));
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px + (nx - px) * frac, py + (ny - py) * frac);
      ctx.stroke();
      if ((depth < 1 || (depth < 2 && len > 12)) && i < segs && frac >= 1) {
        const subLen = len * 0.36 * (1 - t * 0.78) * (0.7 + r1 * 0.6);
        const subProg = Math.min(1, ((progress - t) / (1 - t + 0.001)) * 1.15);
        const subSeed = (seed * 31 + i * 7) % 2147483000;
        drawFractalFern(ctx, subSeed + 1, nx, ny, curAng + 0.94, subLen, depth + 1, alpha * 0.8, subProg);
        drawFractalFern(
          ctx,
          subSeed + 2,
          nx,
          ny,
          curAng - 0.94,
          subLen * (0.6 + r2 * 0.6),
          depth + 1,
          alpha * 0.8,
          subProg
        );
      }
    }
    px = nx;
    py = ny;
  }
}

/**
 * Mounts the dual-layer high-craft composer ambient & seasonal overlay with optional pixel pet linkage.
 * Completely dormant (zero DOM / zero observers / zero timers) when disabled in config.
 */
export function mountAmbient(
  themeConfig: ThemeConfig,
  opts: MountAmbientOptions = {}
): AmbientHandle {
  let disposed = false;
  const isZh = Boolean(themeConfig.i18n?.enabled);
  let ambientConfig: AmbientConfig = normalizeAmbientConfig(themeConfig.ambient);
  let rimGlowEnabled = Boolean(themeConfig.pet?.glow ?? true);
  let lastRimSparkleMs = 0;
  const getPetBridge = (): AmbientPetBridge | null => opts.getPet?.() ?? opts.pet ?? null;

  const isStale = (): boolean =>
    disposed || (opts.generation !== undefined && globalThis.__AGT_GEN__ !== opts.generation);

  document.getElementById(AMBIENT_STAGE_ID)?.remove();
  document.getElementById(AMBIENT_MENU_ID)?.remove();

  let activeRunning = false;
  let stageEl: HTMLDivElement | null = null;
  let cornersWrapEl: HTMLDivElement | null = null;
  let cornerCanvas: HTMLCanvasElement | null = null;
  let topCanvas: HTMLCanvasElement | null = null;
  let ridgeHitEl: HTMLDivElement | null = null;
  let menuEl: HTMLDivElement | null = null;
  let menuOpen = false;
  let cornerCtx: CanvasRenderingContext2D | null = null;
  let topCtx: CanvasRenderingContext2D | null = null;

  let currentComposerBox: HTMLElement | null = null;
  let currentSurfaceEl: HTMLElement | null = null;
  let currentEditorEl: HTMLElement | null = null;
  let currentUpperSlotEl: HTMLElement | null = null;
  let upperSlotBaselineH = 0;

  let stageAnchored = false;
  let surfaceInViewport = true;
  let obstructed = false;
  let lastLeft = -999;
  let lastTop = -999;
  let lastW = -999;
  let lastH = -999;
  let lastRadius = 18;
  let lastTopRightRadius = 18;
  let lastBottomLeftRadius = 18;
  let cw = 640;
  let ch = 108;
  let pw = cw + TOP_BLEED_X * 2;
  const ph = TOP_CANVAS_H;

  let lightMode = resolveThemeMode() === 'light';
  let accentRgb = readAccentRgbTriplet(lightMode);
  let resolvedTheme: AmbientThemeId = resolveAmbientTheme(ambientConfig.theme);
  let lastActivity: AmbientActivityState = 'idle';
  let wasComposerRunning = false;

  let lastEditorTextLen = 0;
  let lastTypePuffMs = 0;
  let lastClearBurstMs = 0;
  let pointerLocalX = -999;
  let pointerLocalY = -999;
  let pointerActive = false;
  let pointerSpeed = 0;
  let lastPointerMs = 0;
  let lastWakePuffMs = 0;
  let lastRidgeClickMs = 0;
  let lastRidgeClickX = -999;
  let lastPoke: { x: number; at: number; big?: boolean } | null = null;
  let lastPulseSeq = -1;
  let errorShiverUntil = 0;
  let workIntensity = 0;
  let localWorkSec = 0;
  let lastEmberMs = 0;
  let secondBurstAt = 0;
  let secondBurstX = 0;
  let cachedHour = new Date().getHours();
  let lastHourCheckMs = 0;
  const wakeTrail: WakePoint[] = [];
  let lightning: LightningBolt | null = null;
  let sunbeam: SunbeamEvent | null = null;

  let rafId: number | null = null;
  let paceTimer: number | null = null;
  let rectSyncRafId: number | null = null;
  let themeSyncRafId: number | null = null;
  let discoverTimer: number | null = null;
  let lastFrameMs = 0;
  let lastDrawMs = 0;
  let lastComposerCheckMs = 0;
  let cachedComposerRunning = false;
  let lastFootprintSampleMs = 0;
  let lastFireflySyncMs = 0;
  let ginkgoBedCanvas: HTMLCanvasElement | null = null;
  let ginkgoBedCacheKey = '';
  let winterIcicleCanvas: HTMLCanvasElement | null = null;
  let winterIcicleCacheKey = '';
  let winterSnowPath: Path2D | null = null;
  let snowPathDirty = true;
  let winterSnowGrad: CanvasGradient | null = null;
  let winterSnowGradCtx: CanvasRenderingContext2D | null = null;
  let winterSnowGradLight = false;
  let cornerStaticCanvas: HTMLCanvasElement | null = null;
  let cornerStaticCacheKey = '';

  const headPetalUntil: [number, number, number] = [0, 0, 0];
  const prevActorY: [number, number, number] = [0, 0, 0];
  let lastFireflyTarget: { x: number; y: number } | null = null;
  let lastBubbleTarget: { x: number; y: number } | null = null;

  let unsubBodyDom: (() => void) | null = null;
  let unsubRootAttrs: (() => void) | null = null;
  let splitOverlayWatcher: SplitOverlayWatcher | null = null;
  let surfaceResizeObserver: ResizeObserver | null = null;
  let slotResizeObserver: ResizeObserver | null = null;
  let intersectionObserver: IntersectionObserver | null = null;

  let snowHeight = new Float32Array(0);
  let snowCornerDrop = new Float32Array(0);
  let snowEdgeMask = new Float32Array(0);
  let snowInset = 8;
  let icicles: Icicle[] = [];
  let footprints: SnowFootprint[] = [];
  let eaveDrops: EaveDrop[] = [];
  let glassDrops: GlassDrop[] = [];
  let leafBed: RestingLeaf[] = [];
  let petalBed: RestingPetal[] = [];
  let grassBlades: GrassBlade[] = [];
  let motes: LivingMote[] = [];
  let puffs: PuffParticle[] = [];
  let ripples: WaterRipple[] = [];
  let frostSpecksCache: FrostSpeck[] = [];
  let sprites: SpriteBank = {
    sakura: [],
    ginkgo: [],
    snowCrystal: null,
    bubble: null,
    osmanthus: null,
    crescentMoon: null,
    auroraStrip: null,
    fireflyWarmGlow: null,
    fireflyCoolGlow: null,
    lanternGoldGlow: null,
    lanternRedGlow: null,
    microLantern: null,
    christmasLightGlows: [],
    rainDrop: null,
    cyberPulseGlow: null,
  };

  const syncNativeHolidayAttr = () => {
    const root = document.documentElement;
    if (!root) return;
    if (!disposed && ambientConfig.enabled && ambientConfig.hideNativeHoliday) {
      root.setAttribute(NATIVE_HOLIDAY_HIDE_ATTR, 'true');
    } else {
      root.removeAttribute(NATIVE_HOLIDAY_HIDE_ATTR);
    }
  };

  const syncPetLink = (forceNull = false) => {
    const petBridge = getPetBridge();
    if (!petBridge) return;
    if (forceNull || !activeRunning || !ambientConfig.enabled || !ambientConfig.petLink) {
      petBridge.setAmbientLink(null);
      return;
    }
    petBridge.setAmbientLink({
      theme: resolvedTheme,
      headPetalUntil: [headPetalUntil[0], headPetalUntil[1], headPetalUntil[2]],
      fireflyTarget: resolvedTheme === 'fireflies' ? lastFireflyTarget : null,
      bubbleTarget: resolvedTheme === 'bubbles' ? lastBubbleTarget : null,
      poke: lastPoke,
    });
  };

  const buildSprites = () => {
    const light = lightMode;
    accentRgb = readAccentRgbTriplet(light);

    const sakPal: ReadonlyArray<readonly [string, string, string]> = light
      ? [
          ['#fde4f0', '#f49ac1', '#c25184'],
          ['#fff0f7', '#ee85b5', '#b33f75'],
          ['#fce7f3', '#f7b2d1', '#c76290'],
        ]
      : [
          ['#fff5fa', '#fbd0e4', '#e08ab3'],
          ['#ffe8f3', '#f5b0d0', '#d16d9c'],
          ['#ffffff', '#fde1ee', '#ea9cc1'],
        ];
    const sakura = sakPal.map(([c0, c1, vein]) =>
      makeOffscreen(24, (ctx, s) => {
        ctx.translate(s / 2, s / 2);
        const g = ctx.createRadialGradient(0, 3, 1, 0, 0, 9.5);
        g.addColorStop(0, c0);
        g.addColorStop(0.65, c1);
        g.addColorStop(1, c1);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(0, 8.2);
        ctx.bezierCurveTo(7.4, 4, 8.4, -5, 2.2, -8);
        ctx.lineTo(0, -5.2);
        ctx.lineTo(-2.2, -8);
        ctx.bezierCurveTo(-8.4, -5, -7.4, 4, 0, 8.2);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = vein;
        ctx.globalAlpha = 0.3;
        ctx.lineWidth = 0.7;
        ctx.beginPath();
        ctx.moveTo(0, 7.2);
        ctx.quadraticCurveTo(0.8, 0, 0, -4.4);
        ctx.stroke();
      })
    );

    const ginkPal: ReadonlyArray<readonly [string, string, string]> = light
      ? [
          ['#f7d154', '#d98a1c', '#8a4c08'],
          ['#fbbf24', '#c97212', '#7a3f06'],
          ['#fde073', '#e09e24', '#8f550d'],
        ]
      : [
          ['#fef08a', '#e8a828', '#995c0c'],
          ['#fde047', '#d98a1c', '#854d0e'],
          ['#fef3c7', '#f5b832', '#9c6212'],
        ];
    const ginkgo = ginkPal.map(([c0, c1, vein]) =>
      makeOffscreen(28, (ctx, s) => {
        ctx.translate(s / 2, s * 0.68);
        ctx.strokeStyle = vein;
        ctx.lineWidth = 1.05;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.quadraticCurveTo(1.1, 4.5, 0.3, 7.5);
        ctx.stroke();
        const g = ctx.createRadialGradient(0, -2, 1, 0, -6, 13);
        g.addColorStop(0, c0);
        g.addColorStop(1, c1);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.quadraticCurveTo(-8.5, -4, -10.5, -10.5);
        ctx.quadraticCurveTo(-5, -14, -1.2, -11.6);
        ctx.lineTo(0, -7);
        ctx.lineTo(1.2, -11.6);
        ctx.quadraticCurveTo(5, -14, 10.5, -10.5);
        ctx.quadraticCurveTo(8.5, -4, 0, 0);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = vein;
        ctx.globalAlpha = 0.32;
        ctx.lineWidth = 0.6;
        for (const ang of [-0.58, -0.28, 0, 0.28, 0.58]) {
          ctx.beginPath();
          ctx.moveTo(0, -1);
          ctx.lineTo(Math.sin(ang) * 10, -Math.cos(ang) * 11);
          ctx.stroke();
        }
      })
    );

    const snowCol = light ? '#5a94ca' : '#f0f7ff';
    const snowCrystal = makeOffscreen(24, (ctx, s) => {
      ctx.translate(s / 2, s / 2);
      ctx.strokeStyle = snowCol;
      ctx.lineCap = 'round';
      for (let i = 0; i < 6; i += 1) {
        ctx.save();
        ctx.rotate((i * Math.PI) / 3);
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(0, -8.5);
        ctx.stroke();
        ctx.lineWidth = 0.8;
        ctx.beginPath();
        ctx.moveTo(0, -4.4);
        ctx.lineTo(-2.4, -6.3);
        ctx.moveTo(0, -4.4);
        ctx.lineTo(2.4, -6.3);
        ctx.moveTo(0, -6.7);
        ctx.lineTo(-1.4, -8);
        ctx.moveTo(0, -6.7);
        ctx.lineTo(1.4, -8);
        ctx.stroke();
        ctx.restore();
      }
      ctx.fillStyle = snowCol;
      ctx.beginPath();
      ctx.arc(0, 0, 1.2, 0, Math.PI * 2);
      ctx.fill();
    });

    const bubble = makeOffscreen(28, (ctx, s) => {
      const cx = s / 2;
      const cy = s / 2;
      const r = 10.5;
      const rim = ctx.createRadialGradient(cx, cy, r * 0.58, cx, cy, r);
      rim.addColorStop(0, 'rgba(186,230,253,0.02)');
      rim.addColorStop(0.78, light ? 'rgba(56,189,248,0.14)' : 'rgba(125,211,252,0.14)');
      rim.addColorStop(0.92, light ? 'rgba(139,92,246,0.32)' : 'rgba(216,180,254,0.34)');
      rim.addColorStop(1, light ? 'rgba(14,165,233,0.48)' : 'rgba(186,230,253,0.52)');
      ctx.fillStyle = rim;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.88)';
      ctx.lineWidth = 1.4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(cx, cy, r - 2.2, Math.PI * 1.12, Math.PI * 1.45);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.82)';
      ctx.beginPath();
      ctx.arc(cx - 3.6, cy - 4.8, 1.1, 0, Math.PI * 2);
      ctx.fill();
    });

    const osmanthus = makeOffscreen(20, (ctx, s) => {
      ctx.translate(s / 2, s / 2);
      ctx.fillStyle = light ? '#d98a14' : '#fcd34d';
      for (let i = 0; i < 4; i += 1) {
        ctx.save();
        ctx.rotate((i * Math.PI) / 2);
        ctx.beginPath();
        ctx.ellipse(0, -3.2, 2.0, 3.0, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.fillStyle = light ? '#f59e0b' : '#fef9c3';
      ctx.beginPath();
      ctx.arc(0, 0, 1.3, 0, Math.PI * 2);
      ctx.fill();
    });

    const crescentMoon = makeOffscreen(32, (ctx, s) => {
      const c = s / 2;
      ctx.fillStyle = light ? 'rgba(217,138,20,0.88)' : 'rgba(254,249,195,0.96)';
      ctx.beginPath();
      ctx.arc(c, c, 12.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.beginPath();
      ctx.arc(c + 5.2, c - 3.6, 11, 0, Math.PI * 2);
      ctx.fill();
    });

    const makeRadialGlowSprite = (
      size: number,
      rgb: string,
      stops: ReadonlyArray<readonly [number, number]>
    ): HTMLCanvasElement | null => {
      try {
        const c = document.createElement('canvas');
        c.width = size;
        c.height = size;
        const gctx = c.getContext('2d');
        if (!gctx) return null;
        const half = size / 2;
        const rg = gctx.createRadialGradient(half, half, 0, half, half, half);
        for (const [offset, alpha] of stops) {
          rg.addColorStop(offset, `rgba(${rgb}, ${alpha})`);
        }
        gctx.fillStyle = rg;
        gctx.fillRect(0, 0, size, size);
        return c;
      } catch {
        return null;
      }
    };

    const auroraStrip = (() => {
      try {
        const c = document.createElement('canvas');
        c.width = 2;
        c.height = 128;
        const actx = c.getContext('2d');
        if (!actx) return null;
        const cTop = light ? '139,92,246' : '167,139,250';
        const cMid = light ? '14,165,233' : '56,189,248';
        const cBot = light ? '16,185,129' : '52,211,153';
        const cg = actx.createLinearGradient(0, 0, 0, 128);
        cg.addColorStop(0, `rgba(${cTop}, 0)`);
        cg.addColorStop(0.28, `rgba(${cTop}, 0.7)`);
        cg.addColorStop(0.62, `rgba(${cMid}, 0.95)`);
        cg.addColorStop(0.86, `rgba(${cBot}, 0.75)`);
        cg.addColorStop(1, `rgba(${cBot}, 0)`);
        actx.fillStyle = cg;
        actx.fillRect(0, 0, 2, 128);
        return c;
      } catch {
        return null;
      }
    })();

    const fireflyWarmGlow = makeRadialGlowSprite(
      64,
      light ? '214,142,20' : '253,224,71',
      [
        [0, 0.82],
        [0.35, 0.26],
        [1, 0],
      ]
    );
    const fireflyCoolGlow = makeRadialGlowSprite(
      64,
      light ? '16,174,116' : '163,230,53',
      [
        [0, 0.82],
        [0.35, 0.26],
        [1, 0],
      ]
    );
    const lanternGoldGlow = makeRadialGlowSprite(
      48,
      light ? '217,119,6' : '253,224,71',
      [
        [0, 0.78],
        [1, 0],
      ]
    );
    const lanternRedGlow = makeRadialGlowSprite(
      48,
      light ? '220,38,38' : '251,146,60',
      [
        [0, 0.78],
        [1, 0],
      ]
    );
    const microLantern = (() => {
      try {
        return makeOffscreen(44, (ctx) => {
          ctx.translate(22, 6);
          const hg = ctx.createRadialGradient(0, 12, 1, 0, 12, 18);
          hg.addColorStop(0, light ? 'rgba(234,88,12,0.22)' : 'rgba(251,146,60,0.34)');
          hg.addColorStop(1, 'rgba(251,146,60,0)');
          ctx.fillStyle = hg;
          ctx.beginPath();
          ctx.arc(0, 12, 18, 0, Math.PI * 2);
          ctx.fill();

          ctx.strokeStyle = light ? '#b45309' : '#fcd34d';
          ctx.lineWidth = 0.8;
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(0, 5);
          ctx.stroke();

          ctx.fillStyle = light ? '#d97706' : '#fcd34d';
          ctx.fillRect(-3.2, 4.5, 6.4, 1.6);
          ctx.fillRect(-2.6, 15.8, 5.2, 1.4);

          const bg = ctx.createRadialGradient(0, 10.5, 0.8, 0, 10.5, 6.5);
          bg.addColorStop(0, '#fef08a');
          bg.addColorStop(0.45, '#f97316');
          bg.addColorStop(1, '#b91c1c');
          ctx.fillStyle = bg;
          ctx.beginPath();
          ctx.ellipse(0, 10.8, 5.6, 5.2, 0, 0, Math.PI * 2);
          ctx.fill();

          ctx.strokeStyle = 'rgba(254,240,138,0.55)';
          ctx.lineWidth = 0.65;
          ctx.beginPath();
          ctx.ellipse(0, 10.8, 2.5, 5.1, 0, 0, Math.PI * 2);
          ctx.stroke();
        });
      } catch {
        return null;
      }
    })();

    const christmasLightGlows = (
      light
        ? ['220,38,38', '217,119,6', '22,163,74', '37,99,235']
        : ['248,113,113', '253,224,71', '74,222,128', '147,197,253']
    ).map((rgb) =>
      makeRadialGlowSprite(36, rgb, [
        [0, 0.85],
        [0.45, 0.28],
        [1, 0],
      ])
    );

    const rainDrop = (() => {
      try {
        return makeOffscreen(24, (ctx) => {
          const cx = 12;
          const cy = 11.5;
          const r = 5.5;
          const hRgb = light ? '56,158,218' : '148,197,255';
          const rRgb = light ? '36,138,198' : '196,228,255';
          ctx.fillStyle = light ? 'rgba(15,23,42,0.14)' : 'rgba(0,0,0,0.32)';
          ctx.beginPath();
          ctx.ellipse(cx + 0.5, cy + r * 0.45, r * 0.95, r * 0.85, 0, 0, Math.PI * 2);
          ctx.fill();
          const dg = ctx.createRadialGradient(cx - r * 0.2, cy - r * 0.2, 0.4, cx, cy, r * 1.3);
          dg.addColorStop(0, 'rgba(255,255,255,0.45)');
          dg.addColorStop(0.55, `rgba(${hRgb},0.24)`);
          dg.addColorStop(1, `rgba(${rRgb},0.42)`);
          ctx.fillStyle = dg;
          ctx.beginPath();
          ctx.ellipse(cx, cy, r, r * 1.24, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = 'rgba(255,255,255,0.55)';
          ctx.lineWidth = 0.85;
          ctx.beginPath();
          ctx.arc(cx, cy + r * 0.15, r * 0.78, 0.35, Math.PI - 0.35);
          ctx.stroke();
          ctx.fillStyle = 'rgba(255,255,255,0.92)';
          ctx.beginPath();
          ctx.arc(cx - r * 0.32, cy - r * 0.4, r * 0.34, 0, Math.PI * 2);
          ctx.fill();
        });
      } catch {
        return null;
      }
    })();

    const cyberPulseGlow = makeRadialGlowSprite(24, light ? '6,162,188' : '103,232,249', [
      [0, 0.78],
      [1, 0],
    ]);

    ginkgoBedCacheKey = '';
    winterIcicleCacheKey = '';
    cornerStaticCacheKey = '';
    sprites = {
      sakura,
      ginkgo,
      snowCrystal,
      bubble,
      osmanthus,
      crescentMoon,
      auroraStrip,
      fireflyWarmGlow,
      fireflyCoolGlow,
      lanternGoldGlow,
      lanternRedGlow,
      microLantern,
      christmasLightGlows,
      rainDrop,
      cyberPulseGlow,
    };

    if (frostSpecksCache.length === 0) {
      const rand = mulberry32(42);
      const list: FrostSpeck[] = [];
      for (let i = 0; i < 1100; i += 1) {
        const dist = Math.pow(rand(), 1.72) * 175;
        const ang = rand() * Math.PI * 0.5;
        list.push({
          x: Math.cos(ang) * dist,
          y: Math.sin(ang) * dist,
          d: dist,
          a: 0.06 + rand() * 0.3,
          sz: rand() < 0.09 ? 1.4 : 0.85,
        });
      }
      frostSpecksCache = list;
    }
  };

  const initSculptures = () => {
    const rand = mulberry32(99);
    const snowSpan = Math.max(2, cw);
    snowHeight = new Float32Array(snowSpan);
    snowCornerDrop = new Float32Array(snowSpan);
    snowEdgeMask = new Float32Array(snowSpan);
    const rWrap = Math.max(12, Math.min(26, lastRadius));
    snowInset = Math.min(14, Math.max(6, Math.round(rWrap * 0.42)));
    footprints = [];
    snowPathDirty = true;
    winterSnowPath = null;
    winterIcicleCacheKey = '';
    for (let i = 0; i < snowSpan; i += 1) {
      const distEdge = Math.min(i, snowSpan - 1 - i);
      const edgeFactor = Math.max(0, Math.min(1, (distEdge - snowInset) / 22));
      snowEdgeMask[i] = edgeFactor;
      const wave =
        1.8 +
        Math.sin(i * 0.045 + 1) * 1.1 +
        Math.sin(i * 0.13 + 4) * 0.7 +
        Math.sin(i * 0.31) * 0.4;
      snowHeight[i] = Math.max(0.35, wave) * edgeFactor;
      if (distEdge >= rWrap) {
        snowCornerDrop[i] = 0;
      } else {
        const dx = rWrap - distEdge;
        snowCornerDrop[i] = rWrap - Math.sqrt(Math.max(0, rWrap * rWrap - dx * dx));
      }
    }

    icicles = [];
    const iciclePad = TOP_BLEED_X + rWrap + 6;
    for (let x = iciclePad; x < pw - iciclePad; x += 64 + Math.round(rand() * 48)) {
      icicles.push({ x, w: 2.8 + rand() * 2.0, len: 5 + rand() * 6.5 });
    }

    eaveDrops = [];
    const eaveSpan = Math.max(80, pw - TOP_BLEED_X * 2 - 96);
    for (let i = 0; i < 5; i += 1) {
      eaveDrops.push({
        x: TOP_BLEED_X + 48 + i * (eaveSpan / 4) + (rand() - 0.5) * 28,
        swelling: rand(),
        rate: 0.14 + rand() * 0.14,
        falling: false,
        y: RIDGE_Y + 2,
        vy: 0,
      });
    }

    glassDrops = [];
    const maxDropY = Math.max(40, ch - 16);
    for (const group of [0, 1] as const) {
      const cnt = group === 0 ? 10 : 5;
      for (let i = 0; i < cnt; i += 1) {
        glassDrops.push({
          group,
          x: 12 + rand() * 118,
          y: 8 + rand() * maxDropY,
          r: 1.5 + rand() * 2.0,
          trail: 2 + rand() * 10,
          alpha: 0.6 + rand() * 0.35,
          pause: 1.8 + rand() * 5,
          slide: 0,
        });
      }
    }

    leafBed = [];
    for (let x = TOP_BLEED_X + 18; x < pw - TOP_BLEED_X - 18; x += 15 + Math.round(rand() * 11)) {
      leafBed.push({
        x: x + (rand() - 0.5) * 6,
        y: RIDGE_Y + (rand() - 0.5) * 2.2,
        scale: 0.62 + rand() * 0.36,
        rot: (rand() - 0.5) * 1.4,
        shade: Math.floor(rand() * 3),
        kickedCooldown: 0,
      });
    }

    petalBed = [];
    for (let i = 0; i < 12; i += 1) {
      petalBed.push({
        x: TOP_BLEED_X + 20 + rand() * Math.max(80, pw - TOP_BLEED_X * 2 - 40),
        y: RIDGE_Y - 0.5 + (rand() - 0.5) * 1.8,
        scale: 0.62 + rand() * 0.3,
        rot: (rand() - 0.5) * 1.6,
        shade: Math.floor(rand() * 3),
      });
    }

    grassBlades = [];
    for (let x = TOP_BLEED_X + 16; x < pw - TOP_BLEED_X - 16; x += 10 + Math.round(rand() * 14)) {
      grassBlades.push({
        x,
        h: 7 + rand() * 14,
        lean: (rand() - 0.5) * 8,
        ph: rand() * Math.PI * 2,
        hasDew: rand() < 0.28,
      });
    }
  };

  const spawnMote = (randomY = false): LivingMote => {
    const pad = TOP_BLEED_X + 10;
    const x = pad + Math.random() * Math.max(60, pw - pad * 2);
    const depth: 0 | 1 = Math.random() < 0.38 ? 0 : 1;
    const ds = depth === 0 ? 0.68 : 1;
    const base: LivingMote = {
      x,
      y: randomY ? Math.random() * RIDGE_Y : -8,
      vx: 0,
      vy: 10 * ds,
      scale: 0.7 * ds,
      rot: Math.random() * Math.PI * 2,
      vrot: 0,
      flip: Math.random() * Math.PI * 2,
      vflip: 1.2,
      r: 1.4 * ds,
      len: 10 * ds,
      shade: Math.floor(Math.random() * 3),
      depth,
      ph: Math.random() * Math.PI * 2,
      alpha: 0.6,
      crystal: false,
      sparkle: false,
      warm: false,
      gold: true,
      age: 0,
      maxAge: 5.5,
      amp: 12,
      freq: 1.5,
      trail: [],
    };

    switch (resolvedTheme) {
      case 'winter':
        return {
          ...base,
          vx: (Math.random() - 0.5) * 8,
          vy: (11 + Math.random() * 13) * ds,
          scale: (0.45 + Math.random() * 0.55) * ds,
          vrot: (Math.random() - 0.5) * 1.1,
          crystal: depth === 1 && Math.random() < 0.58,
        };
      case 'rain':
        return {
          ...base,
          y: randomY ? Math.random() * RIDGE_Y : -16 - Math.random() * 26,
          vx: -20 * ds,
          vy: (155 + Math.random() * 65) * ds,
          len: (9 + Math.random() * 9) * ds,
        };
      case 'sakura':
        return {
          ...base,
          y: randomY ? Math.random() * RIDGE_Y : -10,
          vx: (8 + Math.random() * 8) * ds,
          vy: (10 + Math.random() * 10) * ds,
          scale: (0.7 + Math.random() * 0.38) * ds,
          vrot: (Math.random() - 0.5) * 1.6,
          vflip: 1.4 + Math.random() * 1.6,
        };
      case 'ginkgo':
        return {
          ...base,
          y: randomY ? Math.random() * RIDGE_Y : -12,
          vx: (4 + Math.random() * 6) * ds,
          vy: (10 + Math.random() * 9) * ds,
          scale: (0.72 + Math.random() * 0.34) * ds,
          vflip: 1.1 + Math.random() * 1.3,
        };
      case 'fireflies':
        return {
          ...base,
          y: 26 + Math.random() * (RIDGE_Y - 36),
          vx: (Math.random() - 0.5) * 11,
          vy: (Math.random() - 0.5) * 6,
          r: (1.6 + Math.random() * 1.1) * ds,
          warm: Math.random() < 0.45,
        };
      case 'lantern':
        return {
          ...base,
          y: randomY ? 18 + Math.random() * (RIDGE_Y - 20) : RIDGE_Y,
          vx: (Math.random() - 0.5) * 7,
          vy: -(8 + Math.random() * 12) * ds,
          r: (1.1 + Math.random() * 1.4) * ds,
          gold: Math.random() < 0.78,
        };
      case 'cyber':
        return {
          ...base,
          y: randomY ? 20 + Math.random() * (RIDGE_Y - 22) : RIDGE_Y,
          vy: -(8 + Math.random() * 10) * ds,
          r: 1.1 + Math.random() * 0.8,
        };
      case 'stardust':
        return {
          ...base,
          y: randomY ? 16 + Math.random() * (RIDGE_Y - 16) : RIDGE_Y,
          vx: (Math.random() - 0.5) * 5,
          vy: -(8 + Math.random() * 12) * ds,
          r: (0.95 + Math.random() * 1.4) * ds,
          sparkle: depth === 1 && Math.random() < 0.35,
          alpha: 0.45 + Math.random() * 0.45,
        };
      case 'aurora':
        return {
          ...base,
          y: 12 + Math.random() * (RIDGE_Y - 26),
          vy: -(1.5 + Math.random() * 2.5),
          r: 0.75 + Math.random() * 1.0,
        };
      case 'coffee':
        return {
          ...base,
          x: TOP_BLEED_X + 46 + Math.random() * Math.max(80, pw - TOP_BLEED_X * 2 - 92),
          age: randomY ? Math.random() * 5.5 : 0,
          maxAge: 5.2 + Math.random() * 2.8,
          amp: 10 + Math.random() * 10,
          freq: 1.4 + Math.random() * 0.7,
        };
      case 'bubbles':
        return {
          ...base,
          y: randomY ? 24 + Math.random() * (RIDGE_Y - 26) : RIDGE_Y - 2,
          vx: (Math.random() - 0.5) * 6,
          vy: -(10 + Math.random() * 11) * ds,
          r: (4.2 + Math.random() * 4.8) * ds,
        };
      case 'christmas':
        return {
          ...base,
          vx: (Math.random() - 0.5) * 7,
          vy: (9 + Math.random() * 11) * ds,
          scale: (0.45 + Math.random() * 0.5) * ds,
          vrot: (Math.random() - 0.5) * 1.0,
          crystal: depth === 1 && Math.random() < 0.42,
          gold: Math.random() < 0.45,
          r: (1.0 + Math.random() * 1.1) * ds,
        };
      case 'osmanthus':
        return {
          ...base,
          y: randomY ? Math.random() * RIDGE_Y : -8,
          vx: (7 + Math.random() * 7) * ds,
          vy: (9 + Math.random() * 8) * ds,
          scale: (0.6 + Math.random() * 0.35) * ds,
          vrot: (Math.random() - 0.5) * 1.6,
        };
    }
  };

  const drawCornerMicroArt = (
    ctx: CanvasRenderingContext2D,
    ox: number,
    oy: number,
    sx: number,
    sy: number,
    scale: number,
    t: number,
    cornerRadius: number,
    pass: 'all' | 'static' | 'dynamic' = 'all'
  ) => {
    const light = lightMode;
    const radius = Math.min(cw * 0.42, 175) * scale;
    if (radius <= 2) return;
    const drawStatic = pass !== 'dynamic';
    const drawDynamic = pass !== 'static';

    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(sx, sy);

    let palH = accentRgb;
    let palR = accentRgb;
    let palD = accentRgb;
    if (resolvedTheme !== 'stardust') {
      const tuple = CORNER_PALETTES[resolvedTheme];
      const off = light ? 0 : 3;
      palH = tuple[off];
      palR = tuple[off + 1];
      palD = tuple[off + 2];
    }

    if (drawStatic) {
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
      g.addColorStop(0, rgba(palH, 0.18));
      g.addColorStop(0.48, rgba(palH, 0.07));
      g.addColorStop(1, `rgba(${palH},0)`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, radius, radius);
    }

    const phaseOff = scale > 0.7 ? 0 : 1.5;
    const rand = mulberry32(scale > 0.7 ? 137 : 419);
    const rCorner = Math.min(Math.max(8, cornerRadius), radius);

    if (resolvedTheme === 'winter') {
      if (drawStatic) {
        ctx.fillStyle = `rgb(${palD})`;
        for (const sp of frostSpecksCache) {
          if (sp.d * scale > radius) continue;
          ctx.globalAlpha = Math.min(0.42, (1 - (sp.d * scale) / radius) * sp.a * 1.15);
          ctx.fillRect(sp.x * scale, sp.y * scale, sp.sz, sp.sz);
        }
        ctx.strokeStyle = `rgb(${palD})`;
        const startEdge = Math.max(12, Math.round(rCorner - 2));
        for (let x = startEdge; x < radius * 0.86; x += 11) {
          const near = 1 - x / (radius * 0.9);
          drawFractalFern(
            ctx,
            Math.round(x * 17),
            x,
            0,
            Math.PI / 2 + (rand() - 0.5) * 0.8,
            (6 + 24 * Math.pow(near, 1.25)) * scale,
            0,
            0.14 + 0.34 * near,
            1
          );
        }
        for (let y = startEdge; y < radius * 0.52; y += 11) {
          const near = 1 - y / (radius * 0.62);
          drawFractalFern(
            ctx,
            Math.round(y * 29 + 7),
            0,
            y,
            (rand() - 0.5) * 0.8,
            (6 + 19 * Math.pow(near, 1.25)) * scale,
            0,
            0.14 + 0.32 * near,
            1
          );
        }
        for (let k = 0; k < 2; k += 1) {
          const arcAng = Math.PI + ((k + 0.5) / 2) * (Math.PI / 2);
          const fx = rCorner + Math.cos(arcAng) * rCorner;
          const fy = rCorner + Math.sin(arcAng) * rCorner;
          drawFractalFern(
            ctx,
            701 + k * 53 + (scale > 0.7 ? 0 : 19),
            fx,
            fy,
            arcAng + Math.PI + (rand() - 0.5) * 0.4,
            (14 + 10 * rand()) * scale,
            0,
            0.38,
            1
          );
        }
        ctx.globalAlpha = 1;
      }
      if (drawDynamic) {
        drawCornerTwinkles(ctx, CORNER_PTS.winter, t + phaseOff, scale, palR, 0.78, 1.7, true);
      }
    } else if (resolvedTheme === 'rain') {
      if (drawDynamic) {
        const targetGroup: 0 | 1 = scale > 0.7 ? 0 : 1;
        for (const d of glassDrops) {
          if (d.group !== targetGroup) continue;
          const dx = d.x * scale;
          const dy = d.y * scale;
          if (dx > radius * 0.94 || dy > radius * 0.84) continue;
          const a = Math.min(1, d.alpha * 1.15);
          if (d.trail > 2) {
            ctx.strokeStyle = rgba(palD, 0.22 * a);
            ctx.lineWidth = d.r * 0.72;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(dx, Math.max(4, dy - d.trail));
            ctx.lineTo(dx, dy);
            ctx.stroke();
          }
          if (sprites.rainDrop) {
            const sprSz = (d.r / 5.5) * 24;
            const prevAlpha = ctx.globalAlpha;
            ctx.globalAlpha = a;
            ctx.drawImage(sprites.rainDrop, dx - sprSz * 0.5, dy - sprSz * 0.48, sprSz, sprSz);
            ctx.globalAlpha = prevAlpha;
          }
        }
      }
    } else if (resolvedTheme === 'sakura') {
      if (drawDynamic) {
        const sway = Math.sin(t * 0.95 + phaseOff) * 0.024;
        ctx.save();
        ctx.translate(-2, 10);
        ctx.rotate(sway);
        ctx.translate(2, -10);
        ctx.strokeStyle = rgba(light ? '110,48,74' : '218,162,190', light ? 0.5 : 0.46);
        ctx.lineCap = 'round';
        ctx.lineWidth = 1.8 * scale;
        ctx.beginPath();
        ctx.moveTo(-2, 10);
        ctx.bezierCurveTo(radius * 0.25, 11, radius * 0.48, 22, radius * 0.82, 38);
        ctx.stroke();
        ctx.lineWidth = 1.15 * scale;
        ctx.beginPath();
        ctx.moveTo(radius * 0.22, 14);
        ctx.quadraticCurveTo(radius * 0.34, 34, radius * 0.38, 56 * scale);
        ctx.moveTo(radius * 0.48, 24);
        ctx.quadraticCurveTo(radius * 0.62, 16, radius * 0.78, 12);
        ctx.stroke();

        const flowers: ReadonlyArray<readonly [number, number, number]> = [
          [radius * 0.18, 13, 6.2],
          [radius * 0.41, 22, 7.2],
          [radius * 0.68, 34, 5.4],
          [radius * 0.36, 46 * scale, 5.6],
          [radius * 0.66, 15, 4.8],
          [18, 28, 4.6],
          [radius * 0.54, 27, 4.4],
        ];
        flowers.forEach(([bx, by, br], fi) => {
          ctx.fillStyle = rgba(palH, 0.28);
          fillDot(ctx, bx, by, br * 1.18);
          ctx.fillStyle = rgba(palD, 0.58);
          for (let k = 0; k < 5; k += 1) {
            const a = (k / 5) * Math.PI * 2 + 0.15;
            ctx.beginPath();
            ctx.ellipse(
              bx + Math.cos(a) * br * 0.52,
              by + Math.sin(a) * br * 0.52,
              br * 0.54,
              br * 0.34,
              a,
              0,
              Math.PI * 2
            );
            ctx.fill();
          }
          const glow = 0.65 + 0.35 * Math.sin(t * 1.9 + fi * 1.3 + phaseOff);
          ctx.fillStyle = rgba('253,224,71', 0.88 * glow);
          fillDot(ctx, bx, by, 1.45);
        });
        ctx.restore();
        drawCornerTwinkles(
          ctx,
          [
            [36 + Math.sin(t * 0.8 + phaseOff) * 3, 28 + Math.cos(t * 0.7) * 2.5, 1.1],
            [72 + Math.cos(t * 0.75 + phaseOff) * 3, 20 + Math.sin(t * 0.85) * 2.5, 1.0],
            [24 + Math.sin(t * 0.9 + 1) * 2.5, 48 + Math.cos(t * 0.75) * 2, 0.95],
          ],
          t + phaseOff,
          scale,
          palR,
          0.74,
          1.8,
          true
        );
      }
    } else if (resolvedTheme === 'ginkgo') {
      if (drawDynamic) {
        const fans: ReadonlyArray<readonly [number, number, number, number, number]> = [
          [26, 20, 22, 0.55, 0.44],
          [64, 15, 17, 0.92, 0.38],
          [18, 50, 16, 0.2, 0.36],
          [48, 39, 13, 0.68, 0.32],
        ];
        fans.forEach(([fx, fy, fr, frot, fa], fi) => {
          const rr = fr * scale;
          ctx.save();
          ctx.translate(fx * scale, fy * scale);
          ctx.rotate(frot + Math.sin(t * 1.15 + fi * 1.35 + phaseOff) * 0.065);
          ctx.fillStyle = rgba(palD, fa);
          ctx.strokeStyle = rgba(palR, fa + 0.22);
          ctx.lineWidth = 0.95;
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.arc(0, 0, rr, -0.78, 0.78);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.globalAlpha = 0.52;
          for (const va of [-0.55, -0.28, 0, 0.28, 0.55]) {
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(Math.cos(va) * rr * 0.92, Math.sin(va) * rr * 0.92);
            ctx.stroke();
          }
          ctx.restore();
        });
        drawCornerTwinkles(ctx, CORNER_PTS.ginkgo, t + phaseOff, scale, palR, 0.78, 1.9, true);
      }
    } else if (resolvedTheme === 'cyber') {
      ctx.lineJoin = 'round';
      const period = lastActivity === 'streaming' ? 2.4 : lastActivity === 'thinking' ? 3.4 : 6.2;
      CYBER_TRACES.forEach((tr, ti) => {
        if (drawStatic) {
          ctx.strokeStyle = rgba(palD, 0.38);
          ctx.lineWidth = 0.95;
          ctx.beginPath();
          tr.forEach(([px, py], pi) => {
            if (pi === 0) ctx.moveTo(px * scale, py * scale);
            else ctx.lineTo(px * scale, py * scale);
          });
          ctx.stroke();

          const end = tr[tr.length - 1];
          const vx = end[0] * scale;
          const vy = end[1] * scale;
          ctx.strokeStyle = rgba(palR, 0.58);
          ctx.lineWidth = 0.95;
          ctx.beginPath();
          ctx.arc(vx, vy, 2.4 * scale, 0, Math.PI * 2);
          ctx.stroke();
          ctx.fillStyle = rgba(palH, 0.44);
          fillDot(ctx, vx, vy, 0.95 * scale);
        }

        if (drawDynamic) {
          const rp = (t / period + ti * 0.24) % 1;
          if (rp < 0.45 && sprites.cyberPulseGlow) {
            const p = rp / 0.45;
            const si = Math.min(tr.length - 2, Math.floor(p * (tr.length - 1)));
            const st = p * (tr.length - 1) - si;
            const aPt = tr[si];
            const bPt = tr[si + 1];
            const gx = (aPt[0] + (bPt[0] - aPt[0]) * st) * scale;
            const gy = (aPt[1] + (bPt[1] - aPt[1]) * st) * scale;
            drawGlow(ctx, sprites.cyberPulseGlow, gx, gy, 6, Math.sin(p * Math.PI));
          }
        }
      });
      if (drawStatic && scale > 0.7) {
        ctx.strokeStyle = rgba(palR, 0.42);
        ctx.lineWidth = 0.85;
        ctx.strokeRect(78, 8, 16, 10);
        ctx.fillStyle = rgba(palR, 0.52);
        for (let k = 0; k < 4; k += 1) {
          ctx.fillRect(80 + k * 3.6, 5.5, 1.8, 2.2);
          ctx.fillRect(80 + k * 3.6, 18.2, 1.8, 2.2);
        }
      }
    } else if (resolvedTheme === 'stardust') {
      if (drawStatic) {
        ctx.strokeStyle = rgba(palR, 0.3);
        ctx.lineWidth = 0.8;
        for (const rr of [34, 68, 104]) {
          ctx.beginPath();
          ctx.arc(0, 0, rr * scale, 0.04, Math.PI * 0.48);
          ctx.stroke();
        }
        for (let deg = 6; deg <= 84; deg += 6) {
          const rad = (deg * Math.PI) / 180;
          const r0 = 65 * scale;
          const r1 = (deg % 18 === 0 ? 72 : 69) * scale;
          ctx.beginPath();
          ctx.moveTo(Math.cos(rad) * r0, Math.sin(rad) * r0);
          ctx.lineTo(Math.cos(rad) * r1, Math.sin(rad) * r1);
          ctx.stroke();
        }
        ctx.strokeStyle = rgba(palD, 0.3);
        ctx.beginPath();
        ctx.moveTo(26 * scale, 16 * scale);
        ctx.lineTo(52 * scale, 22 * scale);
        ctx.lineTo(74 * scale, 42 * scale);
        ctx.lineTo(44 * scale, 46 * scale);
        ctx.closePath();
        ctx.stroke();
      }
      if (drawDynamic) {
        drawCornerTwinkles(ctx, CORNER_PTS.starMaj, t + phaseOff, scale, palR, 0.84, 2.0, true);
        drawCornerTwinkles(ctx, CORNER_PTS.starMin, t + phaseOff + 0.9, scale, palR, 0.76, 2.2, false);
      }
    } else if (resolvedTheme === 'christmas') {
      if (drawStatic) {
        ctx.strokeStyle = rgba(palR, 0.52);
        ctx.lineCap = 'round';
        ctx.lineWidth = 1.65 * scale;
        ctx.beginPath();
        ctx.moveTo(4, 10);
        ctx.quadraticCurveTo(radius * 0.36, 12, radius * 0.78, 28);
        ctx.stroke();
        ctx.lineWidth = 1.1 * scale;
        ctx.beginPath();
        ctx.moveTo(10, 4);
        ctx.quadraticCurveTo(14, radius * 0.28, 30, radius * 0.56);
        ctx.stroke();

        ctx.lineWidth = 0.9 * scale;
        ctx.strokeStyle = rgba(palR, 0.44);
        for (let i = 1; i <= 9; i += 1) {
          const f = i / 10;
          const bx = 4 + f * radius * 0.72;
          const by = 10 + f * f * 18;
          const nLen = (7 + (1 - f) * 5) * scale;
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.lineTo(bx + nLen * 0.6, by - nLen * 0.65);
          ctx.moveTo(bx, by);
          ctx.lineTo(bx + nLen * 0.3, by + nLen * 0.78);
          ctx.stroke();
        }
        for (const [bx, by, br] of [[20, 15, 2.7], [25.5, 18.5, 2.4], [18, 21.5, 2.3]] as const) {
          const r = br * scale;
          ctx.fillStyle = rgba(palH, 0.92);
          fillDot(ctx, bx * scale, by * scale, r);
          ctx.fillStyle = rgba('255,255,255', 0.78);
          fillDot(ctx, bx * scale - r * 0.32, by * scale - r * 0.32, Math.max(0.6, r * 0.28));
        }
      }
      if (drawDynamic) {
        drawCornerTwinkles(ctx, CORNER_PTS.xmas, t + phaseOff, scale, palD, 0.78, 2.1, true);
      }
    } else if (resolvedTheme === 'lantern') {
      const u = 11 * scale;
      if (drawStatic) {
        ctx.strokeStyle = rgba(palR, 0.5);
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(u * 6.5, u * 0.9);
        ctx.lineTo(u * 0.9, u * 0.9);
        ctx.lineTo(u * 0.9, u * 4.6);
        ctx.moveTo(u * 5.0, u * 1.55);
        ctx.lineTo(u * 1.55, u * 1.55);
        ctx.lineTo(u * 1.55, u * 3.5);
        ctx.lineTo(u * 2.8, u * 3.5);
        ctx.lineTo(u * 2.8, u * 2.35);
        ctx.lineTo(u * 2.15, u * 2.35);
        ctx.stroke();
      }
      if (drawDynamic) {
        const pulse = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(t * 1.5 + phaseOff));
        drawGlow(ctx, sprites.lanternGoldGlow, u * 2.1, u * 2.1, 24 * scale, (light ? 0.22 : 0.34) * pulse);
        drawCornerTwinkles(ctx, CORNER_PTS.lantern, t + phaseOff, scale, palR, 0.78, 2.0, true);
      }
    } else if (resolvedTheme === 'osmanthus') {
      if (drawDynamic) {
        const sway = Math.sin(t * 1.05 + phaseOff) * 0.022;
        ctx.save();
        ctx.translate(-2, 12);
        ctx.rotate(sway);
        ctx.translate(2, -12);
        ctx.strokeStyle = rgba(light ? '110,82,36' : '210,188,128', light ? 0.48 : 0.44);
        ctx.lineWidth = 1.45 * scale;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-2, 12);
        ctx.quadraticCurveTo(radius * 0.34, 16, radius * 0.72, 34);
        ctx.stroke();
        ctx.lineWidth = 0.95 * scale;
        ctx.beginPath();
        ctx.moveTo(radius * 0.28, 17);
        ctx.quadraticCurveTo(radius * 0.36, 32, radius * 0.42, 46 * scale);
        ctx.stroke();
        const clusters: ReadonlyArray<readonly [number, number]> = [
          [radius * 0.22, 15],
          [radius * 0.44, 23],
          [radius * 0.64, 31],
          [radius * 0.38, 38 * scale],
        ];
        clusters.forEach(([cx2, cy2], ci) => {
          for (let k = 0; k < 5; k += 1) {
            const ox2 = cx2 + (rand() - 0.5) * 14;
            const oy2 = cy2 + (rand() - 0.5) * 10;
            const tw = 0.62 + 0.38 * Math.sin(t * 2.0 + ci * 1.6 + k * 0.95 + phaseOff);
            ctx.fillStyle = rgba(palR, 0.72 * tw);
            fillDot(ctx, ox2, oy2, 2.0);
          }
        });
        ctx.restore();
        drawCornerTwinkles(ctx, CORNER_PTS.osmanthus, t + phaseOff, scale, palR, 0.74, 1.9, true);
      }
    } else if (resolvedTheme === 'bubbles') {
      if (drawDynamic) {
        ctx.lineWidth = 0.95;
        for (let i = 0; i < 5; i += 1) {
          const cx2 = (18 + i * 20 + Math.sin(t * 0.95 + i * 1.3 + phaseOff) * 2.6) * scale;
          const cy2 = (14 + ((i * 19) % 28) + Math.cos(t * 0.8 + i * 1.7 + phaseOff) * 2.0) * scale;
          const rx = (11 + (i % 3) * 4) * scale;
          const ry = (6 + (i % 2) * 3) * scale;
          const rot = 0.3 + i * 0.4 + Math.sin(t * 0.7 + i) * 0.08;
          const pulse = 0.72 + 0.28 * Math.sin(t * 1.5 + i * 1.4);
          ctx.strokeStyle = rgba(palD, 0.38 * pulse);
          ctx.beginPath();
          ctx.ellipse(cx2, cy2, rx, ry, rot, 0, Math.PI * 2);
          ctx.stroke();
          ctx.strokeStyle = rgba('255,255,255', 0.46 * pulse);
          ctx.beginPath();
          ctx.ellipse(cx2, cy2, rx * 0.76, ry * 0.76, rot, Math.PI * 1.05, Math.PI * 1.52);
          ctx.stroke();
        }
      }
    } else if (resolvedTheme === 'fireflies') {
      if (drawDynamic) {
        ctx.strokeStyle = rgba(palR, 0.38);
        ctx.lineWidth = 1.1;
        for (let i = 0; i < 6; i += 1) {
          const bx = 6 + i * 13 * scale;
          const sw = Math.sin(t * 1.0 + i + phaseOff) * 3.0;
          ctx.beginPath();
          ctx.moveTo(bx, 0);
          ctx.quadraticCurveTo(bx + 7 + sw, 26 * scale, bx - 4 + i * 3.5 + sw, 56 * scale);
          ctx.stroke();
        }
        CORNER_PTS.fireflies.forEach(([fx, fy, fr], fi) => {
          const glow = 0.32 + 0.68 * (0.5 + 0.5 * Math.sin(t * 1.8 + fi * 1.5 + phaseOff));
          const px = (fx + Math.sin(t * 0.9 + fi) * 2.2) * scale;
          const py = (fy + Math.cos(t * 0.8 + fi * 1.3) * 1.8) * scale;
          const spr = fi % 2 === 0 ? sprites.fireflyWarmGlow : sprites.fireflyCoolGlow;
          drawGlow(ctx, spr, px, py, fr * 5.2 * scale, glow * 0.78);
          ctx.fillStyle = rgba(palD, 0.88 * glow);
          fillDot(ctx, px, py, fr * scale);
        });
      }
    } else if (resolvedTheme === 'coffee') {
      if (drawStatic) {
        ctx.strokeStyle = rgba(palR, 0.24);
        ctx.lineWidth = 0.95;
        for (const rr of [20, 34, 52]) {
          ctx.beginPath();
          ctx.arc(6, 6, rr * scale, 0.05, Math.PI * 0.47);
          ctx.stroke();
        }
      }
      if (drawDynamic) {
        [20, 34, 52].forEach((rr, ri) => {
          const pulse = 0.5 + 0.5 * Math.sin(t * 1.35 - ri * 1.05 + phaseOff);
          ctx.strokeStyle = rgba(palD, 0.32 * pulse);
          ctx.lineWidth = 1.3;
          ctx.beginPath();
          ctx.arc(6, 6, rr * scale, 0.06, Math.PI * 0.46);
          ctx.stroke();
        });
        ctx.lineCap = 'round';
        for (let w = 0; w < 2; w += 1) {
          const p = (t * 0.22 + w * 0.5 + phaseOff * 0.1) % 1;
          const bx = (22 + w * 22) * scale;
          const by = (14 + w * 10 + p * 18) * scale;
          ctx.strokeStyle = rgba(palD, Math.sin(p * Math.PI) * 0.26);
          ctx.lineWidth = 1.8 * scale;
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.quadraticCurveTo(
            bx + Math.sin(t * 1.5 + w) * 6 * scale,
            by + 11 * scale,
            bx + (w === 0 ? 4 : -4) * scale,
            by + 22 * scale
          );
          ctx.stroke();
        }
      }
    } else if (resolvedTheme === 'aurora') {
      if (drawDynamic) {
        for (let r = 0; r < 2; r += 1) {
          const wave = Math.sin(t * 1.1 + r * 2.0 + phaseOff);
          ctx.strokeStyle = rgba(r === 0 ? palH : palR, 0.22 + 0.12 * (0.5 + 0.5 * wave));
          ctx.lineWidth = (5.5 - r * 1.8) * scale;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo((6 + r * 8) * scale, (34 + r * 16 + wave * 3) * scale);
          ctx.quadraticCurveTo(
            (38 + r * 10) * scale,
            (24 + r * 12 - wave * 5) * scale,
            (86 + r * 14) * scale,
            (10 + r * 8 + wave * 3) * scale
          );
          ctx.stroke();
        }
        drawCornerTwinkles(ctx, CORNER_PTS.aurMaj, t + phaseOff, scale, palD, 0.78, 1.8, true);
        drawCornerTwinkles(ctx, CORNER_PTS.aurMin, t + phaseOff + 1.1, scale, palD, 0.7, 2.0, false);
      }
    }

    if (drawStatic) {
      const rimGrad = ctx.createRadialGradient(0, 0, 0, 0, 0, radius * 0.92);
      rimGrad.addColorStop(0, rgba(palR, 0.58));
      rimGrad.addColorStop(1, `rgba(${palR},0)`);
      ctx.strokeStyle = rimGrad;
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      ctx.moveTo(radius * 0.9, 0.5);
      ctx.lineTo(rCorner, 0.5);
      ctx.arc(rCorner, rCorner, Math.max(0.5, rCorner - 0.5), -Math.PI / 2, Math.PI, true);
      ctx.lineTo(0.5, radius * 0.9);
      ctx.stroke();
    }

    ctx.restore();
  };

  const drawCorners = (t = 0) => {
    if (!cornerCtx) return;
    cornerCtx.clearRect(0, 0, cw, ch);
    if (!ambientConfig.corners) return;

    if (typeof cornerCtx.drawImage === 'function') {
      const key = `${resolvedTheme}:${cw}:${ch}:${lightMode ? 1 : 0}:${accentRgb}:${lastTopRightRadius}:${lastBottomLeftRadius}`;
      if (key !== cornerStaticCacheKey || !cornerStaticCanvas) {
        try {
          if (!cornerStaticCanvas) {
            cornerStaticCanvas = document.createElement('canvas');
          }
          const sctx = setupCanvas(cornerStaticCanvas, cw, ch);
          if (sctx) {
            sctx.clearRect(0, 0, cw, ch);
            drawCornerMicroArt(sctx, cw, 0, -1, 1, 1, 0, lastTopRightRadius, 'static');
            drawCornerMicroArt(sctx, 0, ch, 1, -1, 0.62, 0, lastBottomLeftRadius, 'static');
            cornerStaticCacheKey = key;
          } else {
            cornerStaticCanvas = null;
          }
        } catch {
          cornerStaticCanvas = null;
        }
      }
      if (cornerStaticCanvas && cornerStaticCacheKey === key) {
        cornerCtx.drawImage(cornerStaticCanvas, 0, 0, cw, ch);
        drawCornerMicroArt(cornerCtx, cw, 0, -1, 1, 1, t, lastTopRightRadius, 'dynamic');
        drawCornerMicroArt(cornerCtx, 0, ch, 1, -1, 0.62, t, lastBottomLeftRadius, 'dynamic');
        return;
      }
    }

    drawCornerMicroArt(cornerCtx, cw, 0, -1, 1, 1, t, lastTopRightRadius, 'all');
    drawCornerMicroArt(cornerCtx, 0, ch, 1, -1, 0.62, t, lastBottomLeftRadius, 'all');
  };

  const triggerPuff = (
    count: number,
    strength = 1,
    originX: number | null = null,
    originY: number = RIDGE_Y - 2
  ) => {
    if (isReducedMotion()) return;
    for (let i = 0; i < count; i += 1) {
      const x =
        originX !== null
          ? originX + (Math.random() - 0.5) * 42
          : TOP_BLEED_X + 20 + Math.random() * Math.max(60, pw - TOP_BLEED_X * 2 - 40);
      const ang = -Math.PI * (0.18 + Math.random() * 0.64);
      const spd = (28 + Math.random() * 48) * strength;
      puffs.push({
        kind: resolvedTheme,
        x,
        y: originY,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        r: 2 + Math.random() * 1.6,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 4.5,
        life: 0,
        maxLife: 0.72 + Math.random() * 0.55,
        shade: Math.floor(Math.random() * 3),
        fw: false,
      });
    }
    if (puffs.length > MAX_PUFFS) {
      puffs.splice(0, puffs.length - MAX_PUFFS);
    }
  };

  const shakeWinterSnow = (puffCount: number, retainRatio: number, strength = 0.82) => {
    if (snowHeight.length > 24) {
      for (let i = 0; i < snowHeight.length; i += 1) {
        snowHeight[i] *= retainRatio;
      }
      snowPathDirty = true;
    }
    if (isReducedMotion()) return;
    const margin = Math.min(20, Math.floor(snowHeight.length * 0.12));
    const usable = Math.max(1, snowHeight.length - margin * 2);
    for (let i = 0; i < puffCount; i += 1) {
      const col = margin + Math.floor(Math.random() * usable);
      const dropY = col < snowCornerDrop.length ? snowCornerDrop[col] : 0;
      const ang = -Math.PI * (0.16 + Math.random() * 0.68);
      const spd = (18 + Math.random() * 44) * strength;
      puffs.push({
        kind: 'winter',
        x: TOP_BLEED_X + col,
        y: RIDGE_Y + dropY - 2,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        r: 0.9 + Math.random() * 1.4,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 3.5,
        life: 0,
        maxLife: 0.68 + Math.random() * 0.55,
        shade: i % 3,
        fw: false,
      });
    }
    if (puffs.length > MAX_PUFFS) {
      puffs.splice(0, puffs.length - MAX_PUFFS);
    }
  };

  const triggerCelebration = (anchorX?: number) => {
    if (isReducedMotion()) return;
    const cx = anchorX !== undefined ? Math.max(84, Math.min(pw - 84, anchorX)) : pw * 0.5;
    if (
      resolvedTheme === 'lantern' ||
      resolvedTheme === 'christmas' ||
      resolvedTheme === 'stardust' ||
      resolvedTheme === 'aurora' ||
      resolvedTheme === 'cyber' ||
      resolvedTheme === 'fireflies' ||
      resolvedTheme === 'coffee'
    ) {
      const count = resolvedTheme === 'christmas' ? 26 : 24;
      const shadeMod = resolvedTheme === 'christmas' ? 3 : 2;
      for (let i = 0; i < count; i += 1) {
        const a = (i / count) * Math.PI * 2;
        const spd = 32 + Math.random() * 46;
        puffs.push({
          kind: resolvedTheme,
          x: cx,
          y: RIDGE_Y - 76,
          vx: Math.cos(a) * spd,
          vy: Math.sin(a) * spd,
          r: 1.8 + Math.random() * 1.4,
          rot: 0,
          vrot: (Math.random() - 0.5) * 3,
          life: 0,
          maxLife: 1 + Math.random() * 0.4,
          shade: i % shadeMod,
          fw: true,
        });
      }
    } else if (resolvedTheme === 'winter') {
      shakeWinterSnow(14, 0.82, 1);
      for (let i = 0; i < 18; i += 1) {
        const a = (i / 18) * Math.PI * 2;
        const spd = 30 + Math.random() * 38;
        puffs.push({
          kind: 'winter',
          x: cx,
          y: RIDGE_Y - 72,
          vx: Math.cos(a) * spd,
          vy: Math.sin(a) * spd,
          r: 1.5 + Math.random() * 1.0,
          rot: Math.random() * Math.PI * 2,
          vrot: (Math.random() - 0.5) * 2.5,
          life: 0,
          maxLife: 0.95 + Math.random() * 0.3,
          shade: i % 3,
          fw: true,
        });
      }
    } else if (resolvedTheme === 'bubbles') {
      for (let i = 0; i < 16; i += 1) {
        puffs.push({
          kind: 'bubbles',
          x: cx + (Math.random() - 0.5) * 110,
          y: RIDGE_Y - 4,
          vx: (Math.random() - 0.5) * 24,
          vy: -(34 + Math.random() * 36),
          r: 4.5 + Math.random() * 4.5,
          rot: 0,
          vrot: 0,
          life: 0,
          maxLife: 1.05 + Math.random() * 0.35,
          shade: i % 3,
          fw: true,
        });
      }
      for (let k = -1; k <= 1; k += 1) {
        ripples.push({
          x: Math.max(TOP_BLEED_X + 20, Math.min(pw - TOP_BLEED_X - 20, cx + k * 34)),
          y: RIDGE_Y - 1,
          r: 2,
          maxR: 13,
          life: 0,
          maxLife: 0.45,
          color: lightMode ? '14,165,233' : '186,230,253',
        });
      }
    } else if (resolvedTheme === 'rain') {
      triggerPuff(20, 1.15, cx);
      for (let k = -2; k <= 2; k += 1) {
        ripples.push({
          x: Math.max(TOP_BLEED_X + 20, Math.min(pw - TOP_BLEED_X - 20, cx + k * 28)),
          y: RIDGE_Y - 0.5,
          r: 1.4,
          maxR: 10.5,
          life: 0,
          maxLife: 0.38,
          color: lightMode ? '36,138,198' : '196,228,255',
        });
      }
    } else {
      triggerPuff(24, 1.2, cx);
    }
    if (puffs.length > MAX_PUFFS) {
      puffs.splice(0, puffs.length - MAX_PUFFS);
    }
  };

  // Procedural branching lightning arc on agent error or tool failure, plus radial gust on nearby motes
  const triggerLightning = (anchorX: number, mini = false) => {
    if (isReducedMotion()) return;
    const x = Math.max(TOP_BLEED_X + 36, Math.min(pw - TOP_BLEED_X - 36, anchorX));
    const topY = Math.max(6, RIDGE_Y - (mini ? 108 : 156));
    const segs = mini ? 8 : 11;
    const pts: Array<readonly [number, number]> = [[x + (Math.random() - 0.5) * 34, topY]];
    const forks: Array<readonly [number, number, number, number]> = [];
    for (let i = 1; i < segs; i += 1) {
      const u = i / segs;
      const jitter = (1 - Math.abs(u - 0.5) * 1.4) * (mini ? 22 : 34);
      const px = pts[0][0] + (x - pts[0][0]) * u + (Math.random() - 0.5) * jitter;
      const py = topY + (RIDGE_Y - 2 - topY) * u;
      pts.push([px, py]);
      if (i === 3 || (!mini && (i === 5 || i === 7))) {
        const dir = i % 2 === 0 ? 1 : -1;
        forks.push([px, py, px + dir * (14 + Math.random() * 18), py + 12 + Math.random() * 14]);
      }
    }
    pts.push([x, RIDGE_Y - 2]);
    lightning = { x, pts, forks, life: 0, maxLife: mini ? 0.42 : 0.56 };
    for (const m of motes) {
      const dx = m.x - x;
      const d = Math.abs(dx);
      if (d < 170) {
        const dir = dx >= 0 ? 1 : -1;
        m.x += dir * (1 - d / 170) * (mini ? 14 : 24);
      }
    }
  };

  const triggerSunbeam = (anchorX: number) => {
    if (isReducedMotion()) return;
    const x = Math.max(TOP_BLEED_X + 48, Math.min(pw - TOP_BLEED_X - 48, anchorX));
    sunbeam = { x, life: 0, maxLife: 1.9 };
  };

  // Left-click on the ridge strip: local theme burst; quick double-click unleashes a weather swirl & full-squad cheer
  const pokeRidge = (x: number) => {
    if (isReducedMotion()) return;
    const now = performance.now();
    const isBig = now - lastRidgeClickMs < 380 && Math.abs(x - lastRidgeClickX) < 84;
    lastRidgeClickMs = isBig ? 0 : now;
    lastRidgeClickX = x;
    if (isBig) {
      triggerCelebration(x);
      triggerSunbeam(x);
      for (const m of motes) {
        const dx = m.x - x;
        const d = Math.abs(dx);
        if (d < 220) {
          m.x += (dx >= 0 ? 1 : -1) * (1 - d / 220) * 28;
          m.y = Math.max(12, m.y - (1 - d / 220) * 22);
        }
      }
    } else {
      if (resolvedTheme === 'winter') shakeWinterSnow(8, 0.9, 0.9);
      if (resolvedTheme === 'rain' || resolvedTheme === 'bubbles') {
        ripples.push({
          x,
          y: RIDGE_Y - 1,
          r: 2,
          maxR: 15,
          life: 0,
          maxLife: 0.45,
          color: lightMode ? '36,138,198' : '196,228,255',
        });
      }
      const bubbles = resolvedTheme === 'bubbles';
      for (let i = 0; i < 12; i += 1) {
        const ang = -Math.PI * (0.15 + Math.random() * 0.7);
        const spd = 36 + Math.random() * 54;
        puffs.push({
          kind: resolvedTheme,
          x: x + (Math.random() - 0.5) * 16,
          y: RIDGE_Y - 3,
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          r: bubbles ? 3.5 + Math.random() * 3.5 : 1.8 + Math.random() * 1.4,
          rot: Math.random() * Math.PI * 2,
          vrot: (Math.random() - 0.5) * 4,
          life: 0,
          maxLife: 0.8 + Math.random() * 0.5,
          shade: i % 3,
          fw: resolvedTheme !== 'rain',
        });
      }
      if (puffs.length > MAX_PUFFS) {
        puffs.splice(0, puffs.length - MAX_PUFFS);
      }
    }
    const trackInset = getPetBridge()?.getLiveSnapshot()?.trackInset ?? 18;
    lastPoke = { x: x - trackInset - TOP_BLEED_X, at: now, big: isBig || undefined };
    syncPetLink();
  };

  const resetThemeVisuals = () => {
    resolvedTheme = resolveAmbientTheme(ambientConfig.theme);
    syncPointerMoveBinding();
    buildSprites();
    initSculptures();
    motes = [];
    puffs = [];
    ripples = [];
    wakeTrail.length = 0;
    lightning = null;
    sunbeam = null;
    secondBurstAt = 0;
    headPetalUntil[0] = 0;
    headPetalUntil[1] = 0;
    headPetalUntil[2] = 0;
    prevActorY[0] = 0;
    prevActorY[1] = 0;
    prevActorY[2] = 0;
    lastFireflyTarget = null;
    lastBubbleTarget = null;

    const counts: Record<AmbientThemeId, number> = {
      winter: 40,
      rain: 26,
      sakura: 16,
      ginkgo: 12,
      fireflies: 13,
      christmas: 24,
      lantern: 20,
      cyber: 16,
      stardust: 26,
      aurora: 20,
      coffee: 6,
      bubbles: 12,
      osmanthus: 18,
    };
    const n = counts[resolvedTheme];
    for (let i = 0; i < n; i += 1) {
      motes.push(spawnMote(true));
    }
    syncPetLink();
    lastDrawMs = 0;
    drawCorners(0);
    if (topCtx) {
      const nowSec = typeof performance !== 'undefined' ? performance.now() * 0.001 : 0;
      drawTopLayer(0, nowSec, getPetBridge()?.getLiveSnapshot() ?? null);
    }
  };

  const drawTopLayer = (dt: number, t: number, petSnap: PetLiveSnapshot | null) => {
    if (!topCtx) return;
    const ctx = topCtx;
    ctx.clearRect(0, 0, pw, ph);
    const light = lightMode;
    const nowPerf = performance.now();
    const linkedActors =
      ambientConfig.petLink && petSnap && petSnap.active ? petSnap.actors : [];
    const trackOffset = (petSnap?.trackInset ?? 18) + TOP_BLEED_X;

    // Derive live activity state from pet snapshot (or standalone composer running detection)
    let activity: AmbientActivityState = 'idle';
    if (petSnap && petSnap.active) {
      activity = petSnap.activity;
    } else {
      if (nowPerf - lastComposerCheckMs >= 250) {
        lastComposerCheckMs = nowPerf;
        cachedComposerRunning = isComposerRunning(currentComposerBox);
      }
      const running = cachedComposerRunning;
      if (running) {
        activity = 'streaming';
      } else if (wasComposerRunning) {
        activity = 'celebrate';
      }
      wasComposerRunning = running;
    }
    if (activity === 'celebrate' && lastActivity !== 'celebrate') {
      const leadX = linkedActors[0] ? linkedActors[0].x + trackOffset : pw * 0.5;
      triggerCelebration(leadX);
      triggerSunbeam(leadX);
      secondBurstAt = nowPerf + 260;
      secondBurstX = leadX + (leadX > pw * 0.5 ? -80 : 80);
    } else if (activity === 'error' && lastActivity !== 'error') {
      const leadX = linkedActors[0] ? linkedActors[0].x + trackOffset : pw * 0.5;
      errorShiverUntil = nowPerf + 750;
      triggerLightning(leadX, false);
      triggerPuff(12, 1.0, leadX);
    }
    lastActivity = activity;
    if (secondBurstAt > 0 && nowPerf >= secondBurstAt) {
      secondBurstAt = 0;
      triggerCelebration(secondBurstX);
    }

    // Mirror pet highlights (combo, toy win, skit climax, step failure) once per event
    const pulse = linkedActors.length > 0 ? petSnap?.pulse : null;
    if (lastPulseSeq === -1) {
      if (linkedActors.length > 0) lastPulseSeq = pulse?.seq ?? 0;
    } else if (pulse && pulse.seq !== lastPulseSeq) {
      lastPulseSeq = pulse.seq;
      const px = pulse.x + trackOffset;
      if (pulse.kind === 'fail') {
        errorShiverUntil = nowPerf + 520;
        triggerLightning(px, true);
        triggerPuff(8, 0.85, px);
      } else if (pulse.level === 2) {
        triggerCelebration(px);
        triggerSunbeam(px);
      } else {
        triggerPuff(10, 0.95, px);
      }
    }

    // Smooth turn-duration weather intensity ramp (rises over ~20s while agent works, eases back on idle)
    const isWorking = activity === 'streaming' || activity === 'thinking';
    if (isWorking) {
      localWorkSec = petSnap?.turnElapsedSec ? Math.max(localWorkSec, petSnap.turnElapsedSec) : localWorkSec + dt;
    } else {
      localWorkSec = 0;
    }
    const targetIntensity = isWorking ? Math.min(1, 0.28 + localWorkSec / 20) : 0;
    workIntensity += (targetIntensity - workIntensity) * Math.min(1, dt * (targetIntensity > workIntensity ? 0.9 : 1.8));
    if (nowPerf - lastHourCheckMs > 60_000) {
      lastHourCheckMs = nowPerf;
      cachedHour = new Date().getHours();
    }

    const pace =
      activity === 'streaming'
        ? 1.3 + workIntensity * 0.45
        : activity === 'thinking'
          ? 0.8 + workIntensity * 0.25
          : activity === 'waiting'
            ? 0.25
            : activity === 'sleep'
              ? 0.5
              : 1;

    // --- ATMOSPHERIC SKY CANOPY (clipped strictly above RIDGE_Y so light never bleeds inside the composer) ---
    const canopyRgb = THEME_CANOPY_RGB[resolvedTheme][light ? 1 : 0];
    const todRgb =
      cachedHour >= 5 && cachedHour <= 7
        ? light
          ? '226,144,126'
          : '244,182,158'
        : cachedHour >= 17 && cachedHour <= 19
          ? light
            ? '206,128,112'
            : '228,162,138'
          : canopyRgb;
    const veilAlpha = (light ? 0.04 : 0.06) + workIntensity * (light ? 0.05 : 0.09);
    const hasSkyOverlay = veilAlpha > 0.01 || activity === 'waiting' || sunbeam !== null;
    if (hasSkyOverlay && pw > 80) {
      ctx.save();
      if (typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
        ctx.beginPath();
        ctx.rect(0, 0, pw, RIDGE_Y);
        ctx.clip();
      }

      if (veilAlpha > 0.01) {
        const rx = pw * 0.46;
        const ry = 88 + workIntensity * 34;
        ctx.save();
        ctx.translate(pw * 0.5, RIDGE_Y);
        ctx.scale(1, ry / rx);
        const vg = ctx.createRadialGradient(0, 0, rx * 0.06, 0, 0, rx);
        vg.addColorStop(0, rgba(workIntensity > 0.25 ? canopyRgb : todRgb, veilAlpha));
        vg.addColorStop(0.55, rgba(canopyRgb, veilAlpha * 0.4));
        vg.addColorStop(1, rgba(canopyRgb, 0));
        ctx.fillStyle = vg;
        ctx.fillRect(-rx, -rx, rx * 2, rx);
        ctx.restore();
      }

      // Waiting: soft feathered amber radial domes breathing along the ridge (zero hard edges)
      if (activity === 'waiting') {
        const waitPulse = 0.5 + 0.5 * Math.sin(t * 2.6);
        const waitRgb = light ? '217,119,6' : '251,191,36';
        const wAlpha = (light ? 0.09 : 0.13) + waitPulse * 0.08;
        for (const f of [0.28, 0.72]) {
          const bx = TOP_BLEED_X + (pw - TOP_BLEED_X * 2) * f;
          const wrx = 86;
          const wry = 74 + waitPulse * 14;
          ctx.save();
          ctx.translate(bx, RIDGE_Y);
          ctx.scale(1, wry / wrx);
          const bg = ctx.createRadialGradient(0, 0, 4, 0, 0, wrx);
          bg.addColorStop(0, rgba(waitRgb, wAlpha));
          bg.addColorStop(0.45, rgba(waitRgb, wAlpha * 0.36));
          bg.addColorStop(1, rgba(waitRgb, 0));
          ctx.fillStyle = bg;
          ctx.fillRect(-wrx, -wrx, wrx * 2, wrx);
          ctx.restore();
        }
      }

      // Celebrate: soft feathered radial light rays fanning upward from behind the pets
      if (sunbeam && !isAmbientMotionPaused()) {
        sunbeam.life += dt;
        if (sunbeam.life >= sunbeam.maxLife) {
          sunbeam = null;
        } else {
          const u = sunbeam.life / sunbeam.maxLife;
          const env = u < 0.22 ? u / 0.22 : Math.pow(1 - (u - 0.22) / 0.78, 1.35);
          const sbAlpha = env * (light ? 0.12 : 0.16);
          const sbRgb = light ? '217,158,52' : '253,230,138';
          ctx.save();
          ctx.translate(sunbeam.x, RIDGE_Y);
          if (!light) ctx.globalCompositeOperation = 'lighter';
          for (const [ang, rx, ry] of [
            [-0.36 + u * 0.09, 26, 150],
            [0.02 + u * 0.04, 34, 172],
            [0.36 - u * 0.07, 26, 146],
          ] as const) {
            ctx.save();
            ctx.rotate(ang);
            ctx.scale(rx / ry, 1);
            const sg = ctx.createRadialGradient(0, -ry * 0.12, 4, 0, -ry * 0.12, ry);
            sg.addColorStop(0, rgba(sbRgb, sbAlpha));
            sg.addColorStop(0.45, rgba(canopyRgb, sbAlpha * 0.42));
            sg.addColorStop(1, rgba(sbRgb, 0));
            ctx.fillStyle = sg;
            ctx.fillRect(-ry, -ry * 1.12, ry * 2, ry * 2);
            ctx.restore();
          }
          ctx.restore();
        }
      }
      ctx.restore();
    }

    // --- Pet ↔ Environment physics hooks ---
    if (linkedActors.length > 0 && dt > 0) {
      // Winter footprints + movement dust
      if (resolvedTheme === 'winter' && nowPerf - lastFootprintSampleMs > 360) {
        lastFootprintSampleMs = nowPerf;
        for (const a of linkedActors) {
          if (a.y <= 1 && (Math.abs(a.vx) > 4 || Math.random() < 0.35)) {
            const ax = a.x + trackOffset;
            footprints.push({ x: ax, depth: 2.5, age: 0 });
            if (Math.abs(a.vx) > 45 && Math.random() < 0.4) {
              triggerPuff(3, 0.45, ax, RIDGE_Y - 2);
            }
          }
        }
        if (footprints.length > 24) footprints.splice(0, footprints.length - 24);
      }

      // Ginkgo: walking through layered leaf bed gently kicks up 1–2 veined leaves
      if (resolvedTheme === 'ginkgo') {
        for (const leaf of leafBed) {
          if (leaf.kickedCooldown > 0) {
            leaf.kickedCooldown = Math.max(0, leaf.kickedCooldown - dt);
            continue;
          }
          for (const a of linkedActors) {
            if (a.y > 4 || Math.abs(a.vx) < 2) continue;
            const ax = a.x + trackOffset;
            if (Math.abs(leaf.x - ax) < 8 && Math.random() < 0.35) {
              leaf.kickedCooldown = 4.5;
              puffs.push({
                kind: 'ginkgo',
                x: leaf.x,
                y: RIDGE_Y - 2,
                vx: a.facing * (18 + Math.random() * 18),
                vy: -(22 + Math.random() * 18),
                r: leaf.scale,
                rot: leaf.rot,
                vrot: (Math.random() - 0.5) * 4.5,
                life: 0,
                maxLife: 0.85,
                shade: leaf.shade,
                fw: false,
              });
              break;
            }
          }
        }
      }

      // Landing impact reactions across all ambient themes when any pet touches down after a hop/toss
      for (const a of linkedActors) {
        const landed = prevActorY[a.id] > 4 && a.y <= 1;
        prevActorY[a.id] = a.y;
        if (!landed) continue;
        const ax = a.x + trackOffset;
        if (resolvedTheme === 'winter') {
          footprints.push({ x: ax, depth: 3.2, age: 0 });
          triggerPuff(4, 0.56, ax, RIDGE_Y - 2);
        } else if (resolvedTheme === 'rain') {
          ripples.push({
            x: ax,
            y: RIDGE_Y - 0.5,
            r: 1.5,
            maxR: 11,
            life: 0,
            maxLife: 0.36,
            color: light ? '36,138,198' : '196,228,255',
          });
        } else if (resolvedTheme === 'sakura' || resolvedTheme === 'osmanthus') {
          triggerPuff(3, 0.52, ax, RIDGE_Y - 2);
        } else if (resolvedTheme === 'bubbles') {
          ripples.push({
            x: ax,
            y: RIDGE_Y - 1,
            r: 2,
            maxR: 12,
            life: 0,
            maxLife: 0.36,
            color: light ? '14,165,233' : '186,230,253',
          });
          triggerPuff(2, 0.42, ax, RIDGE_Y - 2);
        } else if (resolvedTheme === 'ginkgo') {
          triggerPuff(3, 0.55, ax, RIDGE_Y - 2);
        }
      }

      // Fireflies / Bubbles: feed closest ambient mote to pets for gaze tracking & playful pouncing
      if (
        (resolvedTheme === 'fireflies' || resolvedTheme === 'bubbles') &&
        nowPerf - lastFireflySyncMs > 180
      ) {
        lastFireflySyncMs = nowPerf;
        const hunter = linkedActors[1] ?? linkedActors[0];
        const hunterCanvasX = hunter.x + trackOffset;
        let bestDist = resolvedTheme === 'fireflies' ? 125 : 110;
        let bestTarget: { x: number; y: number } | null = null;
        for (const m of motes) {
          if (resolvedTheme === 'bubbles' && m.y < RIDGE_Y - 56) continue;
          const d = Math.hypot(m.x - hunterCanvasX, m.y - (RIDGE_Y - 20));
          if (d < bestDist) {
            bestDist = d;
            bestTarget = { x: m.x - trackOffset, y: Math.max(0, RIDGE_Y - m.y) };
          }
        }
        if (resolvedTheme === 'fireflies') {
          lastFireflyTarget = bestTarget;
        } else {
          lastBubbleTarget = bestTarget;
        }
        syncPetLink();
      }
    }

    // --- SCULPTURAL THEME BORDERS ---

    // A. AURORA: Volumetric vertical silk light curtains
    if (resolvedTheme === 'aurora' && sprites.auroraStrip) {
      const cols = 28;
      const span = Math.max(80, pw - TOP_BLEED_X * 2);
      const colW = span / cols + 16;
      const prevAlpha = ctx.globalAlpha;
      for (let i = 0; i < cols; i += 1) {
        const f = i / (cols - 1);
        const x = TOP_BLEED_X + f * span;
        const edge = Math.sin(f * Math.PI);
        const wave1 = Math.sin(f * 5.2 + t * 0.45) * 14;
        const wave2 = Math.cos(f * 8.4 - t * 0.35) * 7;
        const topY = RIDGE_Y - 122 + wave1 + wave2;
        const curtainH = (74 + Math.sin(f * 11 + t * 0.7) * 18) * edge * (1 + workIntensity * 0.35);
        const shimmer = 0.55 + 0.45 * Math.sin(f * 17 + t * 0.9);
        ctx.globalAlpha = (light ? 0.16 : 0.24) * edge * shimmer * (1 + workIntensity * 0.25);
        ctx.drawImage(sprites.auroraStrip, x - 8, topY, colW, curtainH);
      }
      ctx.globalAlpha = prevAlpha;
    }

    // B. WINTER: Sculptural rounded-corner snow drift (cached Path2D + gradient) + cached offscreen micro-icicles
    if (resolvedTheme === 'winter' && snowHeight.length > 24) {
      for (let i = footprints.length - 1; i >= 0; i -= 1) {
        footprints[i].age += dt;
        if (footprints[i].age > 6.0) {
          footprints.splice(i, 1);
          snowPathDirty = true;
        }
      }
      if (icicles.length > 0) {
        const icH = 16;
        const icKey = `${pw}:${light ? 1 : 0}:${lastRadius}:${icicles.length}`;
        if (icKey !== winterIcicleCacheKey || !winterIcicleCanvas) {
          try {
            if (!winterIcicleCanvas) winterIcicleCanvas = document.createElement('canvas');
            const ictx = setupCanvas(winterIcicleCanvas, pw, icH);
            if (ictx) {
              ictx.clearRect(0, 0, pw, icH);
              for (const ic of icicles) {
                const ig = ictx.createLinearGradient(ic.x, 0, ic.x, ic.len);
                ig.addColorStop(0, light ? 'rgba(186,220,248,0.88)' : 'rgba(232,244,255,0.84)');
                ig.addColorStop(1, light ? 'rgba(110,168,224,0.18)' : 'rgba(196,224,255,0.16)');
                ictx.fillStyle = ig;
                ictx.beginPath();
                ictx.moveTo(ic.x - ic.w * 0.5, 0);
                ictx.lineTo(ic.x + ic.w * 0.5, 0);
                ictx.lineTo(ic.x, ic.len);
                ictx.closePath();
                ictx.fill();
                ictx.strokeStyle = 'rgba(255,255,255,0.75)';
                ictx.lineWidth = 0.6;
                ictx.beginPath();
                ictx.moveTo(ic.x - ic.w * 0.35, 0.5);
                ictx.lineTo(ic.x, ic.len);
                ictx.stroke();
              }
              winterIcicleCacheKey = icKey;
            } else {
              winterIcicleCanvas = null;
            }
          } catch {
            winterIcicleCanvas = null;
          }
        }
        if (winterIcicleCanvas && winterIcicleCacheKey === icKey) {
          ctx.drawImage(winterIcicleCanvas, 0, RIDGE_Y, pw, icH);
        }
      }

      const startIdx = snowInset;
      const endIdx = snowHeight.length - 1 - snowInset;
      if (endIdx > startIdx + 4) {
        if (!winterSnowGrad || winterSnowGradCtx !== ctx || winterSnowGradLight !== light) {
          const sg = ctx.createLinearGradient(0, RIDGE_Y - 7, 0, RIDGE_Y + 4);
          sg.addColorStop(0, light ? 'rgba(242,249,255,0.98)' : 'rgba(255,255,255,0.98)');
          sg.addColorStop(1, light ? 'rgba(168,204,240,0.94)' : 'rgba(206,224,246,0.95)');
          winterSnowGrad = sg;
          winterSnowGradCtx = ctx;
          winterSnowGradLight = light;
        }
        ctx.fillStyle = winterSnowGrad;

        const hasFootprints = footprints.length > 0;
        const traceSnowProfile = (target: Path2D | CanvasRenderingContext2D) => {
          target.moveTo(TOP_BLEED_X + startIdx, RIDGE_Y + snowCornerDrop[startIdx] + 0.7);
          for (let idx = startIdx; idx <= endIdx; idx += 2) {
            const worldX = TOP_BLEED_X + idx;
            let h = snowHeight[idx];
            if (hasFootprints) {
              for (const fp of footprints) {
                const dx = worldX - fp.x;
                if (Math.abs(dx) < 6) {
                  h = Math.max(
                    0.35,
                    h - fp.depth * Math.max(0, 1 - fp.age / 6.0) * (1 - Math.abs(dx) / 6)
                  );
                }
              }
            }
            target.lineTo(worldX, RIDGE_Y + snowCornerDrop[idx] - h);
          }
          target.lineTo(TOP_BLEED_X + endIdx, RIDGE_Y + snowCornerDrop[endIdx] + 0.7);
          for (let idx = endIdx; idx >= startIdx; idx -= 2) {
            target.lineTo(TOP_BLEED_X + idx, RIDGE_Y + snowCornerDrop[idx] + 0.7);
          }
          target.closePath();
        };

        if (typeof Path2D === 'function') {
          if (snowPathDirty || hasFootprints || !winterSnowPath) {
            const nextPath = new Path2D();
            traceSnowProfile(nextPath);
            winterSnowPath = nextPath;
            snowPathDirty = false;
          }
          ctx.fill(winterSnowPath);
          if (light) {
            ctx.strokeStyle = 'rgba(92,152,216,0.4)';
            ctx.lineWidth = 0.75;
            ctx.stroke(winterSnowPath);
          }
        } else {
          ctx.beginPath();
          traceSnowProfile(ctx);
          ctx.fill();
          if (light) {
            ctx.strokeStyle = 'rgba(92,152,216,0.4)';
            ctx.lineWidth = 0.75;
            ctx.stroke();
          }
        }
      }
      for (const fp of footprints) {
        const fpCol = Math.max(0, Math.min(snowCornerDrop.length - 1, Math.round(fp.x - TOP_BLEED_X)));
        const fa = Math.max(0, 1 - fp.age / 6.0) * 0.35;
        ctx.fillStyle = light
          ? `rgba(82,136,196,${fa.toFixed(3)})`
          : `rgba(130,174,224,${fa.toFixed(3)})`;
        ctx.beginPath();
        ctx.ellipse(fp.x, RIDGE_Y + snowCornerDrop[fpCol] - 1.2, 4.2, 1.3, 0, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    const drawHorizonFade = (
      pad: number,
      rgb: string,
      alpha: number,
      stop: number,
      yOff: number,
      h: number
    ) => {
      const x0 = TOP_BLEED_X + pad;
      const x1 = pw - TOP_BLEED_X - pad;
      const g = ctx.createLinearGradient(x0, RIDGE_Y, x1, RIDGE_Y);
      const mid = `rgba(${rgb}, ${alpha.toFixed(3)})`;
      g.addColorStop(0, `rgba(${rgb}, 0)`);
      g.addColorStop(stop, mid);
      g.addColorStop(1 - stop, mid);
      g.addColorStop(1, `rgba(${rgb}, 0)`);
      ctx.fillStyle = g;
      ctx.fillRect(x0, RIDGE_Y + yOff, Math.max(10, x1 - x0), h);
    };

    // C. RAIN: Thin glossy water film + 5 swelling hanging eave raindrops
    if (resolvedTheme === 'rain') {
      drawHorizonFade(10, light ? '56,158,218' : '186,230,253', 0.34, 0.2, -0.5, 1.4);

      for (const ed of eaveDrops) {
        if (!ed.falling) {
          ed.swelling += ed.rate * dt * pace;
          const r = 1.1 + ed.swelling * 1.9;
          const hangY = RIDGE_Y + 0.5 + ed.swelling * 3.8;
          ctx.fillStyle = light ? 'rgba(56,158,218,0.45)' : 'rgba(196,228,255,0.52)';
          ctx.beginPath();
          ctx.moveTo(ed.x - r * 0.8, RIDGE_Y);
          ctx.quadraticCurveTo(ed.x - r, hangY, ed.x, hangY + r * 0.9);
          ctx.quadraticCurveTo(ed.x + r, hangY, ed.x + r * 0.8, RIDGE_Y);
          ctx.closePath();
          ctx.fill();
          ctx.fillStyle = 'rgba(255,255,255,0.88)';
          ctx.beginPath();
          ctx.arc(ed.x - r * 0.25, hangY - r * 0.1, Math.max(0.6, r * 0.28), 0, Math.PI * 2);
          ctx.fill();
          if (ed.swelling >= 1) {
            ed.falling = true;
            ed.y = hangY + r;
            ed.vy = 26;
          }
        } else {
          ed.vy += 260 * dt;
          ed.y += ed.vy * dt;
          const dropA = Math.max(0, 1 - (ed.y - RIDGE_Y) / 16);
          ctx.fillStyle = light
            ? `rgba(56,158,218,${(0.55 * dropA).toFixed(3)})`
            : `rgba(214,238,255,${(0.68 * dropA).toFixed(3)})`;
          ctx.beginPath();
          ctx.ellipse(ed.x, ed.y, 1.3, 2.5, 0, 0, Math.PI * 2);
          ctx.fill();
          if (ed.y > RIDGE_Y + 16) {
            ed.falling = false;
            ed.swelling = 0;
          }
        }
      }
    }

    // D. GINKGO: Rich layered golden leaf bed nestled along composer top edge (cached offscreen to avoid per-frame shadowBlur)
    if (resolvedTheme === 'ginkgo' && sprites.ginkgo.length > 0) {
      const drawLeaves = (targetCtx: CanvasRenderingContext2D) => {
        for (const lf of leafBed) {
          if (lf.kickedCooldown > 3.6) continue;
          targetCtx.save();
          targetCtx.translate(lf.x, lf.y);
          targetCtx.rotate(lf.rot);
          targetCtx.shadowColor = light ? 'rgba(120,60,10,0.16)' : 'rgba(0,0,0,0.34)';
          targetCtx.shadowBlur = 3;
          targetCtx.shadowOffsetY = 1;
          const sz = 17 * lf.scale;
          targetCtx.drawImage(sprites.ginkgo[lf.shade % sprites.ginkgo.length], -sz / 2, -sz * 0.65, sz, sz);
          targetCtx.restore();
        }
      };
      let mask = `${pw}:${light ? 1 : 0}:${leafBed.length}:`;
      for (let i = 0; i < leafBed.length; i += 1) {
        mask += leafBed[i].kickedCooldown > 3.6 ? '0' : '1';
      }
      if (mask !== ginkgoBedCacheKey || !ginkgoBedCanvas) {
        try {
          if (!ginkgoBedCanvas) {
            ginkgoBedCanvas = document.createElement('canvas');
          }
          const bctx = setupCanvas(ginkgoBedCanvas, pw, ph);
          if (bctx) {
            bctx.clearRect(0, 0, pw, ph);
            drawLeaves(bctx);
            ginkgoBedCacheKey = mask;
          } else {
            ginkgoBedCanvas = null;
          }
        } catch {
          ginkgoBedCanvas = null;
        }
      }
      if (ginkgoBedCanvas && ginkgoBedCacheKey === mask) {
        ctx.drawImage(ginkgoBedCanvas, 0, 0, pw, ph);
      } else {
        drawLeaves(ctx);
      }
    }

    // E. SAKURA / OSMANTHUS: Delicate resting petals along ridge
    if (resolvedTheme === 'sakura' || resolvedTheme === 'osmanthus') {
      for (const pt of petalBed) {
        ctx.save();
        ctx.translate(pt.x, pt.y);
        ctx.rotate(pt.rot);
        ctx.globalAlpha = 0.88;
        if (resolvedTheme === 'sakura' && sprites.sakura.length > 0) {
          const sz = 13 * pt.scale;
          ctx.drawImage(sprites.sakura[pt.shade % sprites.sakura.length], -sz / 2, -sz / 2, sz, sz);
        } else if (sprites.osmanthus) {
          const sz = 10 * pt.scale;
          ctx.drawImage(sprites.osmanthus, -sz / 2, -sz / 2, sz, sz);
        }
        ctx.restore();
      }
    }

    // F. FIREFLIES: Delicate nocturnal grass blades + glistening dew pearls
    if (resolvedTheme === 'fireflies') {
      for (const gb of grassBlades) {
        const sw = Math.sin(t * 1.1 + gb.ph) * 2.4;
        const tipX = gb.x + gb.lean + sw;
        const tipY = RIDGE_Y - gb.h;
        ctx.strokeStyle = light ? 'rgba(20,130,96,0.34)' : 'rgba(104,194,148,0.34)';
        ctx.lineWidth = 1.1;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(gb.x, RIDGE_Y + 0.5);
        ctx.quadraticCurveTo(gb.x + gb.lean * 0.4 + sw * 0.4, RIDGE_Y - gb.h * 0.55, tipX, tipY);
        ctx.stroke();
        if (gb.hasDew) {
          ctx.fillStyle = light ? 'rgba(255,255,255,0.85)' : 'rgba(218,248,236,0.8)';
          ctx.beginPath();
          ctx.arc(tipX, tipY, 1.35, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // G. CYBER: Static precision PCB optical guide rail + calibrated micro-ticks (no distracting horizontal sweep)
    if (resolvedTheme === 'cyber') {
      const cRgb = light ? '14,138,166' : '103,232,249';
      drawHorizonFade(14, cRgb, 0.22, 0.15, -0.5, 1.1);
      const x0 = TOP_BLEED_X + 14;
      const x1 = pw - TOP_BLEED_X - 14;

      let tickIdx = 0;
      for (let x = x0 + 20; x < x1 - 20; x += 24) {
        const major = tickIdx % 5 === 0;
        ctx.fillStyle = `rgba(${cRgb}, ${major ? 0.32 : 0.2})`;
        ctx.fillRect(x, RIDGE_Y - (major ? 3.5 : 2.2), 1, major ? 3 : 1.8);
        tickIdx += 1;
      }
    }

    // H. BUBBLES: Dual translucent glass micro-waves + crisp white foam crest line
    if (resolvedTheme === 'bubbles') {
      const x0 = TOP_BLEED_X + 4;
      const x1 = pw - TOP_BLEED_X - 4;
      const span = Math.max(20, x1 - x0);
      const layers = light
        ? [
            { rgb: '56,189,248', a: 0.22, amp: 2.8, sp: 1.0, off: 0 },
            { rgb: '14,165,233', a: 0.16, amp: 2.2, sp: -0.75, off: 2.1 },
          ]
        : [
            { rgb: '125,211,252', a: 0.22, amp: 2.8, sp: 1.0, off: 0 },
            { rgb: '196,181,253', a: 0.15, amp: 2.2, sp: -0.75, off: 2.1 },
          ];
      for (const l of layers) {
        ctx.fillStyle = `rgba(${l.rgb}, ${l.a})`;
        ctx.beginPath();
        ctx.moveTo(x0, RIDGE_Y + 1);
        for (let x = x0; x <= x1; x += 8) {
          const ef = Math.sin(((x - x0) / span) * Math.PI);
          const yy = RIDGE_Y - (2.4 + Math.sin(x * 0.032 + t * l.sp + l.off) * l.amp) * ef;
          ctx.lineTo(x, yy);
        }
        ctx.lineTo(x1, RIDGE_Y + 1);
        ctx.closePath();
        ctx.fill();
      }
      ctx.strokeStyle = light ? 'rgba(255,255,255,0.75)' : 'rgba(224,242,254,0.58)';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      for (let x = x0 + 6; x <= x1 - 6; x += 8) {
        const ef = Math.sin(((x - x0) / span) * Math.PI);
        const yy = RIDGE_Y - (2.6 + Math.sin(x * 0.032 + t) * 2.8) * ef;
        if (x === x0 + 6) ctx.moveTo(x, yy);
        else ctx.lineTo(x, yy);
      }
      ctx.stroke();
    }

    // I. COFFEE: Warm tungsten desk-lamp rim light
    if (resolvedTheme === 'coffee') {
      drawHorizonFade(16, light ? '180,96,36' : '253,216,162', 0.28, 0.3, -1, 1.5);
    }

    // J. OSMANTHUS: Crescent moon + silken drifting cloud veil
    if (resolvedTheme === 'osmanthus') {
      const mx = pw - TOP_BLEED_X - 48;
      const my = 44;
      const mg = ctx.createRadialGradient(mx, my, 4, mx, my, 40);
      mg.addColorStop(0, light ? 'rgba(234,158,28,0.24)' : 'rgba(254,240,138,0.3)');
      mg.addColorStop(1, 'rgba(254,240,138,0)');
      ctx.fillStyle = mg;
      fillDot(ctx, mx, my, 40);
      if (sprites.crescentMoon) {
        ctx.drawImage(sprites.crescentMoon, mx - 16, my - 16, 32, 32);
      }
      const cx2 = mx - 14 + Math.sin(t * 0.28) * 14;
      const clg = ctx.createLinearGradient(cx2 - 34, my + 10, cx2 + 34, my + 10);
      const clRgb = light ? '148,163,184' : '226,232,240';
      clg.addColorStop(0, `rgba(${clRgb}, 0)`);
      clg.addColorStop(0.5, `rgba(${clRgb}, 0.22)`);
      clg.addColorStop(1, `rgba(${clRgb}, 0)`);
      ctx.fillStyle = clg;
      ctx.beginPath();
      ctx.ellipse(cx2, my + 10, 34, 4.5, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // K. LANTERN: Two swaying outer-shoulder micro-lanterns (main pet ground light pool lives on pet canvas)
    if (resolvedTheme === 'lantern') {
      drawMicroLantern(ctx, 18, RIDGE_Y + 1, Math.sin(t * 1.4) * 0.065, sprites.microLantern);
      drawMicroLantern(ctx, pw - 18, RIDGE_Y + 1, Math.sin(t * 1.4 + 1.1) * 0.065, sprites.microLantern);
    }

    // K2. CHRISTMAS: Evergreen pine garland wire + gently pulsing warm fairy lights
    if (resolvedTheme === 'christmas') {
      const x0 = TOP_BLEED_X + 18;
      const x1 = pw - TOP_BLEED_X - 18;
      const span = Math.max(40, x1 - x0);
      const swags = Math.max(3, Math.round(span / 135));
      const swagW = span / swags;
      const bulbColors = light
        ? ['#dc2626', '#d97706', '#16a34a', '#2563eb']
        : ['#f87171', '#fde047', '#4ade80', '#93c5fd'];

      ctx.strokeStyle = light ? 'rgba(22,101,52,0.5)' : 'rgba(74,222,128,0.34)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (let sIdx = 0; sIdx < swags; sIdx += 1) {
        const sx = x0 + sIdx * swagW;
        const ex = sx + swagW;
        const mx = (sx + ex) * 0.5;
        ctx.moveTo(sx, RIDGE_Y + 0.5);
        ctx.quadraticCurveTo(mx, RIDGE_Y + 8.5, ex, RIDGE_Y + 0.5);
      }
      ctx.stroke();

      let bulbIdx = 0;
      for (let sIdx = 0; sIdx < swags; sIdx += 1) {
        const sx = x0 + sIdx * swagW;
        for (let k = 1; k <= 3; k += 1) {
          const u = k / 4;
          const bx = sx + u * swagW;
          const by = RIDGE_Y + 0.5 + 4 * u * (1 - u) * 8;
          const pulse = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(t * 2.1 + bulbIdx * 1.35));
          const cIdx = bulbIdx % bulbColors.length;
          drawGlow(ctx, sprites.christmasLightGlows[cIdx], bx, by, 9, pulse * (light ? 0.45 : 0.72));
          ctx.fillStyle = bulbColors[cIdx];
          ctx.globalAlpha = 0.65 + 0.35 * pulse;
          ctx.beginPath();
          ctx.ellipse(bx, by + 1.2, 1.7, 2.3, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.globalAlpha = 1;
          bulbIdx += 1;
        }
      }
    }

    // L. STARDUST / WAITING: Delicate luminous horizon line (waiting defers to rounded composer rim when enabled)
    if (resolvedTheme === 'stardust' || (activity === 'waiting' && !rimGlowEnabled)) {
      const lc = activity === 'waiting' ? (light ? '217,119,6' : '251,191,36') : accentRgb;
      const pa =
        activity === 'waiting' ? 0.24 + 0.14 * Math.sin(t * 3.2) : 0.22 + 0.06 * Math.sin(t * 1.8);
      drawHorizonFade(12, lc, pa, 0.25, -0.8, 1.5);
    }

    if (isAmbientMotionPaused()) {
      return;
    }

    // Gentle crest-aligned micro-particles synced with the active rounded rim glow
    if (rimGlowEnabled && dt > 0 && puffs.length < 18 && nowPerf - lastRimSparkleMs >= 520) {
      const rim = getComposerRimMotion();
      if (rim && rim.active && rim.env > 0.14) {
        lastRimSparkleMs = nowPerf;
        const crestX = Math.max(
          TOP_BLEED_X + 26,
          Math.min(pw - TOP_BLEED_X - 26, TOP_BLEED_X + rim.cx)
        );
        triggerPuff(1, 0.34, crestX, RIDGE_Y - 2);
      }
    }

    // Deep-work rising micro-embers along the ridge when agent intensity builds up
    if (workIntensity > 0.38 && dt > 0 && puffs.length < 30 && nowPerf - lastEmberMs >= 420) {
      lastEmberMs = nowPerf;
      const ex = TOP_BLEED_X + 24 + Math.random() * Math.max(60, pw - TOP_BLEED_X * 2 - 48);
      triggerPuff(1, 0.52 + workIntensity * 0.25, ex, RIDGE_Y - 2);
    }

    const tryCatchHeadPetal = (m: LivingMote, idx: number): boolean => {
      for (const a of linkedActors) {
        const ax = a.x + trackOffset;
        const headY = RIDGE_Y - 28 - a.y;
        if (nowPerf >= headPetalUntil[a.id] && Math.abs(m.x - ax) < 11 && Math.abs(m.y - headY) < 6) {
          headPetalUntil[a.id] = nowPerf + 5_500;
          syncPetLink();
          motes[idx] = spawnMote(false);
          return true;
        }
      }
      return false;
    };

    // Mote field: cursor wind (harder when it sweeps fast) and brief error shiver (never pulls falling motes toward pets)
    pointerSpeed *= Math.exp(-dt * 4);
    const gust = pointerActive ? Math.min(1.2, 0.4 + pointerSpeed / 700) : 0;
    const shiver = nowPerf < errorShiverUntil;
    const nudgeMote = (m: LivingMote, k: number): number => {
      if (shiver) m.x += Math.sin(t * 55 + m.ph * 7) * 0.9;
      if (gust === 0) return 0;
      const dx = m.x - pointerLocalX;
      const dy = m.y - pointerLocalY;
      const d2 = dx * dx + dy * dy;
      if (d2 >= 8_100 || d2 < 1) return 0;
      const d = Math.sqrt(d2);
      const f = 1 - d / 90;
      const push = f * f * k * gust * dt;
      m.x += (dx / d) * push;
      m.y += (dy / d) * push * 0.7;
      return d;
    };

    // --- LIVING PARTICLES ---
    for (let i = 0; i < motes.length; i += 1) {
      const m = motes[i];
      const da = m.depth === 0 ? 0.62 : 0.96;

      if (resolvedTheme === 'winter') {
        const prevY = m.y;
        m.x += (m.vx + Math.sin(t * 1.1 + m.ph) * 6) * dt * pace;
        m.y += m.vy * dt * pace;
        m.rot += m.vrot * dt;
        nudgeMote(m, 220);
        if (m.x < TOP_BLEED_X - 8) m.x = pw - TOP_BLEED_X + 8;
        if (m.x > pw - TOP_BLEED_X + 8) m.x = TOP_BLEED_X - 8;

        const col = Math.round(m.x - TOP_BLEED_X);
        if (col > snowInset && col < snowHeight.length - snowInset) {
          const surfaceY = RIDGE_Y + snowCornerDrop[col] - snowHeight[col];
          if (prevY < surfaceY && m.y >= surfaceY) {
            const weight = (m.crystal ? 0.36 : 0.24) * m.scale;
            for (let d = -5; d <= 5; d += 1) {
              const idx = col + d;
              if (idx >= 0 && idx < snowHeight.length) {
                const cap = SNOW_MAX_DEPTH * snowEdgeMask[idx];
                const nextH = Math.min(cap, snowHeight[idx] + weight * Math.exp(-(d * d) / 8));
                if (nextH > snowHeight[idx]) {
                  snowHeight[idx] = nextH;
                  snowPathDirty = true;
                }
              }
            }
            motes[i] = spawnMote(false);
            continue;
          }
        }
        if (m.y >= RIDGE_Y + 24) {
          motes[i] = spawnMote(false);
          continue;
        }
        const bottomFade = m.y > RIDGE_Y + 4 ? Math.max(0, 1 - (m.y - (RIDGE_Y + 4)) / 18) : 1;
        ctx.save();
        ctx.translate(m.x, m.y);
        ctx.globalAlpha = da * Math.min(1, (m.y + 10) / 22) * bottomFade;
        if (m.crystal && sprites.snowCrystal) {
          ctx.rotate(m.rot);
          const sz = 13 * m.scale;
          ctx.drawImage(sprites.snowCrystal, -sz / 2, -sz / 2, sz, sz);
        } else {
          ctx.fillStyle = light ? '#6d9ec8' : '#ffffff';
          fillDot(ctx, 0, 0, 1.6 * m.scale);
        }
        ctx.restore();
      } else if (resolvedTheme === 'rain') {
        m.x += m.vx * dt * pace;
        m.y += m.vy * dt * pace;
        nudgeMote(m, 120);
        // Bounce off main pet's transparent dome umbrella!
        if (linkedActors.length > 0) {
          const lead = linkedActors[0];
          const ux = lead.x + trackOffset + lead.facing * 4;
          const uy = RIDGE_Y - 36 - lead.y;
          if (Math.abs(m.x - ux) < 16 && m.y >= uy - 14 && m.y <= uy) {
            ripples.push({
              x: m.x,
              y: uy - 12,
              r: 1,
              maxR: 5.5,
              life: 0,
              maxLife: 0.24,
              color: light ? '36,138,198' : '224,242,254',
            });
            motes[i] = spawnMote(false);
            continue;
          }
        }
        if (m.y >= RIDGE_Y) {
          if (
            m.depth === 1 &&
            m.x > TOP_BLEED_X + 8 &&
            m.x < pw - TOP_BLEED_X - 8 &&
            Math.random() < 0.52
          ) {
            ripples.push({
              x: m.x,
              y: RIDGE_Y - 0.5,
              r: 1.1,
              maxR: 6.8,
              life: 0,
              maxLife: 0.28,
              color: light ? '36,138,198' : '196,228,255',
            });
          }
          motes[i] = spawnMote(false);
          continue;
        }
        if (m.x < TOP_BLEED_X) m.x = pw - TOP_BLEED_X;
        ctx.strokeStyle = rgba(light ? '36,138,198' : '204,232,255', (light ? 0.3 : 0.36) * da);
        ctx.lineWidth = m.depth === 1 ? 0.95 : 0.65;
        ctx.beginPath();
        ctx.moveTo(m.x, m.y);
        ctx.lineTo(m.x - m.vx * 0.042, m.y - m.len);
        ctx.stroke();
      } else if (resolvedTheme === 'sakura') {
        m.x += (m.vx + Math.sin(t * 1.2 + m.ph) * 10) * dt * pace;
        m.y += m.vy * dt * pace;
        m.rot += m.vrot * dt;
        m.flip += m.vflip * dt;
        if (nudgeMote(m, 220) > 0) m.rot += 3 * gust * dt;
        if (tryCatchHeadPetal(m, i)) continue;
        if (m.y >= RIDGE_Y - 0.5) {
          motes[i] = spawnMote(false);
          continue;
        }
        if (m.x > pw - TOP_BLEED_X) m.x = TOP_BLEED_X + 4;
        if (sprites.sakura.length > 0) {
          ctx.save();
          ctx.translate(m.x, m.y);
          ctx.rotate(m.rot);
          ctx.scale(Math.max(0.22, Math.abs(Math.cos(m.flip))) * m.scale, m.scale);
          ctx.globalAlpha = da * Math.min(1, (m.y + 12) / 28);
          ctx.drawImage(sprites.sakura[m.shade % sprites.sakura.length], -8, -8, 16, 16);
          ctx.restore();
        }
      } else if (resolvedTheme === 'ginkgo') {
        const sw = Math.sin(t * 1.5 + m.ph);
        m.x += (m.vx + sw * 17) * dt * pace;
        m.y += m.vy * dt * pace;
        m.flip += m.vflip * dt;
        nudgeMote(m, 220);
        if (m.y >= RIDGE_Y - 0.5) {
          motes[i] = spawnMote(false);
          continue;
        }
        if (m.x > pw - TOP_BLEED_X) m.x = TOP_BLEED_X + 4;
        if (sprites.ginkgo.length > 0) {
          ctx.save();
          ctx.translate(m.x, m.y);
          ctx.rotate(sw * 0.6);
          ctx.scale(Math.max(0.32, Math.abs(Math.cos(m.flip))) * m.scale, m.scale);
          ctx.globalAlpha = da * Math.min(1, (m.y + 12) / 28);
          ctx.drawImage(sprites.ginkgo[m.shade % sprites.ginkgo.length], -9.5, -9.5, 19, 19);
          ctx.restore();
        }
      } else if (resolvedTheme === 'fireflies') {
        m.vx += Math.sin(t * 0.8 + m.ph) * 6 * dt;
        m.vy += Math.cos(t * 0.9 + m.ph * 1.2) * 4.2 * dt;
        if (pointerActive) {
          const dx = pointerLocalX - m.x;
          const dy = pointerLocalY - m.y;
          const d = Math.hypot(dx, dy);
          if (d > 14 && d < 130) {
            m.vx += (dx / d) * 38 * dt;
            m.vy += (dy / d) * 28 * dt;
          }
        }
        // Playful dodge when a jumping pet pounces close to a firefly!
        for (const a of linkedActors) {
          if (a.y <= 3) continue;
          const ax = a.x + trackOffset;
          const ay = RIDGE_Y - 20 - a.y;
          const pd = Math.hypot(m.x - ax, m.y - ay);
          if (pd < 20) {
            m.vx += (m.x >= ax ? 1 : -1) * 42;
            m.vy = Math.min(m.vy, -46);
            triggerPuff(2, 0.45, m.x, m.y);
            break;
          }
        }
        m.vx *= 0.985;
        m.vy *= 0.985;
        m.x += m.vx * dt;
        m.y += m.vy * dt;
        if (m.x < TOP_BLEED_X + 8) {
          m.x = TOP_BLEED_X + 8;
          m.vx = Math.abs(m.vx);
        }
        if (m.x > pw - TOP_BLEED_X - 8) {
          m.x = pw - TOP_BLEED_X - 8;
          m.vx = -Math.abs(m.vx);
        }
        if (m.y < 22) {
          m.y = 22;
          m.vy = Math.abs(m.vy);
        }
        if (m.y > RIDGE_Y - 14) {
          m.y = RIDGE_Y - 14;
          m.vy = -Math.abs(m.vy);
        }
        m.trail.push({ x: m.x, y: m.y });
        if (m.trail.length > 6) m.trail.shift();

        const glow =
          0.25 +
          0.75 *
            Math.pow(
              0.5 + 0.5 * Math.sin(t * (activity === 'thinking' ? 2.6 : 1.5) + m.ph),
              1.4
            );
        const rgb = m.warm
          ? light
            ? '214,142,20'
            : '253,224,71'
          : light
            ? '16,174,116'
            : '163,230,53';
        if (m.trail.length > 2) {
          ctx.strokeStyle = rgba(rgb, 0.2 * glow * da);
          ctx.lineWidth = m.r * 0.7;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(m.trail[0].x, m.trail[0].y);
          for (let k = 1; k < m.trail.length; k += 1) {
            ctx.lineTo(m.trail[k].x, m.trail[k].y);
          }
          ctx.stroke();
        }
        drawGlow(
          ctx,
          m.warm ? sprites.fireflyWarmGlow : sprites.fireflyCoolGlow,
          m.x,
          m.y,
          m.r * (4.2 + glow * 2.2),
          glow * da
        );
        ctx.fillStyle = rgba('255,255,244', 0.95 * glow * da);
        fillDot(ctx, m.x, m.y, m.r * 0.62);
      } else if (resolvedTheme === 'stardust' || resolvedTheme === 'cyber') {
        m.x += (m.vx + Math.sin(t * 1.1 + m.ph) * 4.5) * dt * pace;
        m.y += m.vy * dt * pace;
        nudgeMote(m, 160);
        if (m.y < 14 || m.x < TOP_BLEED_X || m.x > pw - TOP_BLEED_X) {
          motes[i] = spawnMote(false);
          continue;
        }
        const lifeA = Math.sin(Math.min(1, (RIDGE_Y - m.y) / (RIDGE_Y - 14)) * Math.PI);
        const tw = 0.55 + 0.45 * Math.sin(t * 2.2 + m.ph);
        const a = Math.max(0, Math.min(1, m.alpha * lifeA * tw * da));
        const rgb =
          resolvedTheme === 'cyber' ? (light ? '14,138,166' : '103,232,249') : accentRgb;
        if (m.sparkle) {
          drawFourPointStar(ctx, m.x, m.y, m.r, rgba(rgb, a));
        } else {
          ctx.fillStyle = rgba(rgb, a);
          fillDot(ctx, m.x, m.y, m.r);
        }
      } else if (resolvedTheme === 'aurora') {
        m.y += m.vy * dt;
        if (m.y < 12) m.y = RIDGE_Y - 24;
        const tw = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * 1.8 + m.ph));
        ctx.fillStyle = rgba(light ? '79,70,229' : '224,242,254', (light ? 0.52 : 0.78) * tw);
        fillDot(ctx, m.x, m.y, m.r);
      } else if (resolvedTheme === 'coffee') {
        m.age += dt;
        if (m.age >= m.maxAge) {
          motes[i] = spawnMote(false);
          continue;
        }
        const p = m.age / m.maxAge;
        nudgeMote(m, 90);
        const alpha = Math.sin(p * Math.PI);
        const rgb = light ? '146,78,34' : '254,240,218';
        const topY = RIDGE_Y - 18 - p * 105;
        const passes: ReadonlyArray<readonly [number, number]> = [
          [9, 0.045],
          [4, 0.085],
          [1.4, 0.14],
        ];
        for (const [wPass, aPass] of passes) {
          ctx.strokeStyle = `rgba(${rgb}, ${(alpha * aPass).toFixed(3)})`;
          ctx.lineWidth = wPass * (0.7 + p * 0.5);
          ctx.lineCap = 'round';
          ctx.beginPath();
          for (let k = 0; k <= 10; k += 1) {
            const f = k / 10;
            const yy = RIDGE_Y - 4 - f * (RIDGE_Y - 4 - topY);
            const xx = m.x + Math.sin(f * 3.6 + t * m.freq + m.ph) * m.amp * f;
            if (k === 0) ctx.moveTo(xx, yy);
            else ctx.lineTo(xx, yy);
          }
          ctx.stroke();
        }
      } else if (resolvedTheme === 'bubbles') {
        m.x += (m.vx + Math.sin(t * 1.2 + m.ph) * 6) * dt * pace;
        m.y += m.vy * dt * pace;
        nudgeMote(m, 0);
        // Pop gently into an iridescent ripple when brushing past a linked desk pet
        let poppedByPet = false;
        for (const a of linkedActors) {
          const ax = a.x + trackOffset;
          const ay = RIDGE_Y - 18 - a.y;
          if (Math.abs(m.x - ax) < 15 && Math.abs(m.y - ay) < 14) {
            ripples.push({
              x: m.x,
              y: m.y,
              r: Math.max(2, m.r * 0.7),
              maxR: m.r * 2.1,
              life: 0,
              maxLife: 0.32,
              color: light ? '14,165,233' : '186,230,253',
            });
            triggerPuff(2, 0.36, m.x, m.y);
            motes[i] = spawnMote(false);
            poppedByPet = true;
            break;
          }
        }
        if (poppedByPet) continue;
        // A cursor brushing a bubble pops it
        if (pointerActive && Math.hypot(m.x - pointerLocalX, m.y - pointerLocalY) < m.r + 7) {
          ripples.push({
            x: m.x,
            y: m.y,
            r: Math.max(2, m.r * 0.7),
            maxR: m.r * 2.4,
            life: 0,
            maxLife: 0.34,
            color: light ? '14,165,233' : '186,230,253',
          });
          triggerPuff(3, 0.42, m.x, m.y);
          motes[i] = spawnMote(false);
          continue;
        }
        if (m.y < 18) {
          motes[i] = spawnMote(false);
          continue;
        }
        if (sprites.bubble) {
          const fade = Math.sin(Math.min(1, (RIDGE_Y - m.y) / (RIDGE_Y - 18)) * Math.PI);
          ctx.save();
          ctx.globalAlpha = da * fade;
          ctx.drawImage(sprites.bubble, m.x - m.r, m.y - m.r, m.r * 2, m.r * 2);
          ctx.restore();
        }
      } else if (resolvedTheme === 'christmas') {
        m.x += (m.vx + Math.sin(t * 1.0 + m.ph) * 5) * dt * pace;
        m.y += m.vy * dt * pace;
        m.rot += m.vrot * dt;
        nudgeMote(m, 220);
        if (m.y >= RIDGE_Y - 1) {
          motes[i] = spawnMote(false);
          continue;
        }
        if (m.x < TOP_BLEED_X) m.x = pw - TOP_BLEED_X;
        if (m.x > pw - TOP_BLEED_X) m.x = TOP_BLEED_X;
        const fade = Math.min(1, (m.y + 10) / 22);
        if (m.gold) {
          const tw = 0.55 + 0.45 * Math.sin(t * 2.4 + m.ph);
          drawFourPointStar(ctx, m.x, m.y, m.r, rgba(light ? '217,119,6' : '253,224,71', da * fade * tw));
        } else {
          ctx.save();
          ctx.translate(m.x, m.y);
          ctx.globalAlpha = da * fade;
          if (m.crystal && sprites.snowCrystal) {
            ctx.rotate(m.rot);
            const sz = 12 * m.scale;
            ctx.drawImage(sprites.snowCrystal, -sz / 2, -sz / 2, sz, sz);
          } else {
            ctx.fillStyle = light ? '#6d9ec8' : '#ffffff';
            fillDot(ctx, 0, 0, 1.45 * m.scale);
          }
          ctx.restore();
        }
      } else if (resolvedTheme === 'lantern') {
        m.x += (m.vx + Math.sin(t * 1.2 + m.ph) * 5) * dt * pace;
        m.y += m.vy * dt * pace;
        nudgeMote(m, 160);
        if (m.y < 12 || m.x < TOP_BLEED_X || m.x > pw - TOP_BLEED_X) {
          motes[i] = spawnMote(false);
          continue;
        }
        const lifeA = Math.sin(Math.min(1, (RIDGE_Y - m.y) / (RIDGE_Y - 12)) * Math.PI);
        drawGlow(ctx, m.gold ? sprites.lanternGoldGlow : sprites.lanternRedGlow, m.x, m.y, m.r * 3.0, lifeA * da);
      } else if (resolvedTheme === 'osmanthus') {
        m.x += (m.vx + Math.sin(t * 1.2 + m.ph) * 7) * dt * pace;
        m.y += m.vy * dt * pace;
        m.rot += m.vrot * dt;
        if (nudgeMote(m, 220) > 0) m.rot += 3 * gust * dt;
        if (tryCatchHeadPetal(m, i)) continue;
        if (m.y >= RIDGE_Y - 0.5) {
          motes[i] = spawnMote(false);
          continue;
        }
        if (m.x > pw - TOP_BLEED_X) m.x = TOP_BLEED_X + 4;
        if (sprites.osmanthus) {
          ctx.save();
          ctx.translate(m.x, m.y);
          ctx.rotate(m.rot);
          ctx.globalAlpha = da * Math.min(1, (m.y + 10) / 22);
          const sz = 11 * m.scale;
          ctx.drawImage(sprites.osmanthus, -sz / 2, -sz / 2, sz, sz);
          ctx.restore();
        }
      }
    }

    // Water ripples
    for (let i = ripples.length - 1; i >= 0; i -= 1) {
      const rp = ripples[i];
      rp.life += dt;
      if (rp.life >= rp.maxLife) {
        ripples.splice(i, 1);
        continue;
      }
      const p = rp.life / rp.maxLife;
      const curR = rp.r + (rp.maxR - rp.r) * p;
      ctx.strokeStyle = `rgba(${rp.color}, ${(0.5 * (1 - p)).toFixed(3)})`;
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.ellipse(rp.x, rp.y, curR, curR * 0.34, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Puffs
    for (let i = puffs.length - 1; i >= 0; i -= 1) {
      const p = puffs[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        puffs.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy += (p.kind === 'bubbles' && p.fw ? -14 : p.fw ? 34 : 52) * dt;
      p.vx *= 0.975;
      p.rot += p.vrot * dt;
      const a = Math.max(0, 1 - p.life / p.maxLife);
      ctx.save();
      ctx.globalAlpha = a;
      if (p.kind === 'sakura' && sprites.sakura.length > 0) {
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.drawImage(sprites.sakura[p.shade % sprites.sakura.length], -7, -7, 14, 14);
      } else if (p.kind === 'ginkgo' && sprites.ginkgo.length > 0) {
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.drawImage(sprites.ginkgo[p.shade % sprites.ginkgo.length], -8, -8, 16, 16);
      } else if (p.kind === 'osmanthus' && sprites.osmanthus) {
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.drawImage(sprites.osmanthus, -5, -5, 10, 10);
      } else if (p.kind === 'winter' && p.fw && sprites.snowCrystal) {
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        const sz = 10 + p.r * 2;
        ctx.drawImage(sprites.snowCrystal, -sz / 2, -sz / 2, sz, sz);
      } else if (p.kind === 'bubbles' && p.fw && sprites.bubble) {
        ctx.drawImage(sprites.bubble, p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);
      } else if (p.kind === 'lantern') {
        const cols = light ? ['217,119,6', '220,38,38'] : ['253,224,71', '251,146,60'];
        drawFourPointStar(ctx, p.x, p.y, p.r, `rgba(${cols[p.shade % 2]}, ${a.toFixed(3)})`);
      } else if (p.kind === 'christmas') {
        const cols = light
          ? ['220,38,38', '217,119,6', '22,163,74']
          : ['248,113,113', '253,224,71', '74,222,128'];
        drawFourPointStar(ctx, p.x, p.y, p.r, `rgba(${cols[p.shade % 3]}, ${a.toFixed(3)})`);
      } else if (
        p.fw &&
        (p.kind === 'aurora' ||
          p.kind === 'cyber' ||
          p.kind === 'stardust' ||
          p.kind === 'fireflies' ||
          p.kind === 'coffee')
      ) {
        const fwCols: Readonly<Record<string, readonly [string, string]>> = {
          aurora: light ? ['20,174,156', '99,102,241'] : ['94,234,212', '167,139,250'],
          cyber: light ? ['14,138,166', '6,182,212'] : ['103,232,249', '56,189,248'],
          stardust: [accentRgb, light ? '99,102,241' : '224,231,255'],
          fireflies: light ? ['214,142,20', '16,174,116'] : ['253,224,71', '163,230,53'],
          coffee: light ? ['180,96,36', '217,119,6'] : ['253,222,186', '254,240,138'],
        };
        const pair = fwCols[p.kind];
        drawFourPointStar(ctx, p.x, p.y, p.r, `rgba(${pair[p.shade % 2]}, ${a.toFixed(3)})`);
      } else {
        const col =
          p.kind === 'winter'
            ? light
              ? '#5a94ca'
              : '#ffffff'
            : p.kind === 'rain' || p.kind === 'bubbles'
              ? light
                ? '#248ac6'
                : '#bae6fd'
              : `rgb(${accentRgb})`;
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // Tactile cursor wind wake ribbon across the canopy
    if (wakeTrail.length > 0) {
      for (let i = wakeTrail.length - 1; i >= 0; i -= 1) {
        wakeTrail[i].life += dt;
        if (wakeTrail[i].life >= 0.36) wakeTrail.splice(i, 1);
      }
      if (wakeTrail.length >= 2) {
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (let i = 1; i < wakeTrail.length; i += 1) {
          const prev = wakeTrail[i - 1];
          const curr = wakeTrail[i];
          const fade = Math.max(0, 1 - curr.life / 0.36) * (i / wakeTrail.length);
          ctx.strokeStyle = rgba(canopyRgb, fade * (light ? 0.34 : 0.44));
          ctx.lineWidth = 0.8 + fade * 2.8;
          ctx.beginPath();
          ctx.moveTo(prev.x, prev.y);
          ctx.lineTo(curr.x, curr.y);
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // Procedural branching lightning arc + additive impact flash on error/failure
    if (lightning) {
      lightning.life += dt;
      if (lightning.life >= lightning.maxLife) {
        lightning = null;
      } else {
        const u = lightning.life / lightning.maxLife;
        const flick = u < 0.25 ? 1 : u < 0.38 ? 0.48 : Math.max(0, 1 - (u - 0.38) / 0.62);
        const boltRgb = light ? '220,38,38' : '251,146,160';
        ctx.save();
        if (typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
          ctx.beginPath();
          ctx.rect(0, 0, pw, RIDGE_Y);
          ctx.clip();
        }
        if (!light) ctx.globalCompositeOperation = 'lighter';
        const flashR = Math.min(125, Math.max(48, Math.min(lightning.x - 2, pw - lightning.x - 2)));
        const fg = ctx.createRadialGradient(lightning.x, RIDGE_Y - 12, 3, lightning.x, RIDGE_Y - 12, flashR);
        fg.addColorStop(0, rgba('254,226,226', 0.36 * flick));
        fg.addColorStop(0.4, rgba(boltRgb, 0.22 * flick));
        fg.addColorStop(1, rgba(boltRgb, 0));
        ctx.fillStyle = fg;
        ctx.fillRect(lightning.x - flashR, 0, flashR * 2, RIDGE_Y);
        const traceBolt = () => {
          ctx.beginPath();
          const pts = lightning!.pts;
          ctx.moveTo(pts[0][0], pts[0][1]);
          for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i][0], pts[i][1]);
          for (const [x1, y1, x2, y2] of lightning!.forks) {
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
          }
        };
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        traceBolt();
        ctx.strokeStyle = rgba(boltRgb, 0.52 * flick);
        ctx.lineWidth = 6.5;
        ctx.stroke();
        traceBolt();
        ctx.strokeStyle = rgba('254,240,138', 0.72 * flick);
        ctx.lineWidth = 2.6;
        ctx.stroke();
        traceBolt();
        ctx.strokeStyle = rgba('255,255,255', 0.98 * flick);
        ctx.lineWidth = 1.2;
        ctx.stroke();
        ctx.restore();
      }
    }
  };

  const stopLoop = () => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (paceTimer !== null) {
      window.clearTimeout(paceTimer);
      paceTimer = null;
    }
  };

  let lastCornerDrawMs = 0;
  let pointerMoveBound = false;
  let unsubReducedMotion: (() => void) | null = null;

  const canRunLoop = (): boolean =>
    !isStale() &&
    activeRunning &&
    stageAnchored &&
    surfaceInViewport &&
    !document.hidden &&
    !hasActiveBrowserHole();

  const scheduleNextFrame = (waitMs: number) => {
    if (!canRunLoop()) {
      return;
    }
    if (waitMs >= 16 && typeof window.setTimeout === 'function') {
      if (paceTimer === null && rafId === null) {
        paceTimer = window.setTimeout(() => {
          paceTimer = null;
          if (!canRunLoop() || rafId !== null) {
            return;
          }
          rafId = window.requestAnimationFrame(step);
        }, Math.max(8, waitMs - 6));
      }
      return;
    }
    if (rafId === null) {
      rafId = window.requestAnimationFrame(step);
    }
  };

  const step = (nowMs: number) => {
    rafId = null;
    if (!canRunLoop()) {
      return;
    }
    if (isAmbientMotionPaused()) {
      drawCorners(0);
      drawTopLayer(0, 0, getPetBridge()?.getLiveSnapshot() ?? null);
      return;
    }

    const hasInteractiveBurst =
      ripples.length > 0 ||
      wakeTrail.length > 0 ||
      lightning !== null ||
      sunbeam !== null ||
      resolvedTheme === 'rain';
    // Cap ambient cadence to ~24 FPS steady / ~31 FPS burst (never lock to 60 FPS on continuous rim sparkles).
    const minInterval = hasInteractiveBurst ? 32 : 42;

    if (lastDrawMs > 0 && nowMs - lastDrawMs + 6 < minInterval) {
      scheduleNextFrame(minInterval - (nowMs - lastDrawMs));
      return;
    }

    const dt =
      lastFrameMs > 0 ? Math.max(0, Math.min(0.06, (nowMs - lastFrameMs) / 1000)) : 0.032;
    lastFrameMs = nowMs;
    lastDrawMs = nowMs;
    const t = nowMs / 1000;

    // 1. Update corner micro-art (~12.5 FPS for twinkle themes, full cadence for rain slides)
    if (ambientConfig.corners) {
      const cornerInterval = resolvedTheme === 'rain' ? 32 : 80;
      if (resolvedTheme === 'rain') {
        const dropLimitY = Math.max(52, ch - 6);
        for (const d of glassDrops) {
          if (d.slide > 0) {
            d.slide -= dt;
            d.y += 11 * dt;
            d.trail = Math.min(18, d.trail + 9 * dt);
            if (d.y > dropLimitY) {
              d.y = 8;
              d.x = 12 + Math.random() * 116;
              d.trail = 1.5;
              d.slide = 0;
              d.pause = 2.5 + Math.random() * 5;
            }
          } else {
            d.pause -= dt;
            if (d.pause <= 0) {
              d.slide = 0.7 + Math.random() * 1.1;
              d.pause = 3 + Math.random() * 5;
            }
          }
        }
      }
      if (lastCornerDrawMs === 0 || nowMs - lastCornerDrawMs >= cornerInterval) {
        lastCornerDrawMs = nowMs;
        drawCorners(t);
      }
    }

    // 2. Draw sculptural border + living particles + pet links
    drawTopLayer(dt, t, getPetBridge()?.getLiveSnapshot() ?? null);

    scheduleNextFrame(minInterval);
  };

  const ensureLoopRunning = () => {
    if (!canRunLoop()) {
      stopLoop();
      return;
    }
    if (isAmbientMotionPaused()) {
      stopLoop();
      drawCorners(0);
      drawTopLayer(0, 0, getPetBridge()?.getLiveSnapshot() ?? null);
      return;
    }
    if (paceTimer !== null) {
      window.clearTimeout(paceTimer);
      paceTimer = null;
    }
    if (rafId === null) {
      lastFrameMs = performance.now();
      lastDrawMs = 0;
      lastCornerDrawMs = 0;
      rafId = window.requestAnimationFrame(step);
    }
  };

  const closeMenu = () => {
    if (!menuOpen) return;
    menuOpen = false;
    menuEl?.setAttribute('data-open', 'false');
  };

  const setStageAnchored = (anchored: boolean) => {
    if (!stageEl) return;
    stageAnchored = anchored;
    stageEl.setAttribute('data-anchored', anchored ? 'true' : 'false');
    if (anchored) {
      ensureLoopRunning();
    } else {
      closeMenu();
      stopLoop();
    }
  };

  const syncSplitOverlayWatch = (surfaceEl: HTMLElement | null) => {
    if (!splitOverlayWatcher) return;
    splitOverlayWatcher.syncTargets(findSplitOverlayTargets(surfaceEl));
  };

  const syncStageRect = () => {
    if (isStale() || !activeRunning || !stageEl || !cornerCanvas || !topCanvas) return;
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

    const nextLeft = Math.round(r.left);
    const nextTop = Math.round(r.top);
    const nextW = Math.round(r.width);
    const nextH = Math.round(r.height);
    const parseCorner = (raw: string | undefined, fallback: number): number => {
      const p = parseFloat(raw || '');
      return Number.isFinite(p) && p >= 0 ? Math.min(28, Math.round(p)) : fallback;
    };
    const nextRadius = parseCorner(measured.computedStyle?.borderTopLeftRadius, lastRadius);
    const nextTopRightRadius = parseCorner(
      measured.computedStyle?.borderTopRightRadius,
      nextRadius
    );
    const nextBottomLeftRadius = parseCorner(
      measured.computedStyle?.borderBottomLeftRadius,
      nextRadius
    );

    const radiusChanged =
      nextRadius !== lastRadius ||
      nextTopRightRadius !== lastTopRightRadius ||
      nextBottomLeftRadius !== lastBottomLeftRadius;
    const posChanged =
      Math.abs(nextLeft - lastLeft) > 0.5 ||
      Math.abs(nextTop - lastTop) > 0.5 ||
      radiusChanged;
    const widthChanged = Math.abs(nextW - lastW) > 0.5;
    const heightChanged = Math.abs(nextH - lastH) > 0.5;
    const sizeChanged = widthChanged || heightChanged;

    if (posChanged || sizeChanged) {
      lastLeft = nextLeft;
      lastTop = nextTop;
      lastW = nextW;
      lastH = nextH;
      lastRadius = nextRadius;
      lastTopRightRadius = nextTopRightRadius;
      lastBottomLeftRadius = nextBottomLeftRadius;
      stageEl.style.left = `${nextLeft}px`;
      stageEl.style.top = `${nextTop}px`;
      stageEl.style.width = `${nextW}px`;
      stageEl.style.height = `${nextH}px`;
      stageEl.style.setProperty('--agt-amb-radius', `${nextRadius}px`);
    }

    if (sizeChanged || radiusChanged || !cornerCtx || !topCtx) {
      const needTopInit = widthChanged || radiusChanged || !topCtx;
      cw = Math.max(120, nextW);
      ch = Math.max(40, nextH);
      if (sizeChanged || radiusChanged || !cornerCtx) {
        cornerStaticCacheKey = '';
        if (sizeChanged || !cornerCtx) {
          cornerCtx = setupCanvas(cornerCanvas, cw, ch);
        }
      }
      if (needTopInit) {
        pw = cw + TOP_BLEED_X * 2;
        topCtx = setupCanvas(topCanvas, pw, ph);
        ginkgoBedCacheKey = '';
        initSculptures();
      }
      lastDrawMs = 0;
      drawCorners(0);
      if (needTopInit && topCtx) {
        const nowSec = typeof performance !== 'undefined' ? performance.now() * 0.001 : 0;
        drawTopLayer(0, nowSec, getPetBridge()?.getLiveSnapshot() ?? null);
      }
    }

    if (!stageAnchored) {
      setStageAnchored(true);
    }
  };

  const scheduleRectSync = () => {
    if (!activeRunning || rectSyncRafId !== null) return;
    rectSyncRafId = window.requestAnimationFrame(() => {
      rectSyncRafId = null;
      try {
        syncStageRect();
      } catch {
        // Ignore transient layout errors.
      }
    });
  };

  const updateEditorTextState = () => {
    lastEditorTextLen = readEditorPlainText(currentEditorEl).length;
  };

  const triggerClearOrSendBurst = () => {
    const now = performance.now();
    if (now - lastClearBurstMs < 180) return;
    lastClearBurstMs = now;
    if (resolvedTheme === 'winter') {
      shakeWinterSnow(22, 0.04, 1.0);
    } else {
      triggerPuff(14, 1.0);
    }
    ensureLoopRunning();
  };

  const onEditorInput = () => {
    if (isStale() || !activeRunning) return;
    const len = readEditorPlainText(currentEditorEl).length;
    const prevLen = lastEditorTextLen;
    lastEditorTextLen = len;

    const now = performance.now();
    if (len === 0 && prevLen >= 2) {
      triggerClearOrSendBurst();
      return;
    }
    if (len > 0 && now - lastTypePuffMs > 90) {
      lastTypePuffMs = now;
      if (resolvedTheme === 'winter') {
        shakeWinterSnow(5, 0.74, 0.68);
      } else {
        triggerPuff(4, 0.62);
      }
    }
    ensureLoopRunning();
  };

  const onEditorKeydown = (e: KeyboardEvent) => {
    if (isStale() || !activeRunning || e.isComposing) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.altKey) {
      const txt = readEditorPlainText(currentEditorEl).trim();
      if (txt.length > 0) {
        triggerClearOrSendBurst();
      }
    }
  };

  const detachEditorListeners = () => {
    if (!currentEditorEl) return;
    currentEditorEl.removeEventListener('input', onEditorInput);
    currentEditorEl.removeEventListener('keydown', onEditorKeydown);
    currentEditorEl = null;
    lastEditorTextLen = 0;
  };

  const persistAmbientPatch = (patch: Partial<AmbientConfig>) => {
    const next = normalizeAmbientConfig({ ...ambientConfig, ...patch });
    applyConfig(next);
    if (isDaemonRpcAvailable()) {
      void callDaemon('config.update', { ambient: patch }).catch(() => {});
    }
  };

  const renderContextMenu = () => {
    if (!menuEl) return;
    while (menuEl.children.length > 0) {
      menuEl.children[0]?.remove();
    }
    const meta = getAmbientThemeMeta(resolvedTheme);
    const curName = isZh ? meta.nameZh : meta.nameEn;

    const addItem = (act: string, label: string, sub?: string) => {
      if (!menuEl) return;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'agt-amb-ctx-item';
      btn.setAttribute('data-act', act);
      const lblSpan = document.createElement('span');
      lblSpan.textContent = label;
      btn.appendChild(lblSpan);
      if (sub) {
        const subSpan = document.createElement('span');
        subSpan.className = 'agt-amb-ctx-sub';
        subSpan.textContent = sub;
        btn.appendChild(subSpan);
      }
      menuEl.appendChild(btn);
    };

    addItem('next-theme', isZh ? '切换下一个风格' : 'Next ambient style', curName);
    addItem(
      'toggle-corners',
      ambientConfig.corners
        ? isZh
          ? '隐藏边角装饰'
          : 'Hide corner accents'
        : isZh
          ? '显示边角装饰'
          : 'Show corner accents'
    );
    const sep = document.createElement('div');
    sep.className = 'agt-amb-ctx-sep';
    menuEl.appendChild(sep);
    addItem('hide-ambient', isZh ? '隐藏节日氛围' : 'Hide ambient accents');
  };

  const openMenu = (clientX: number, clientY: number) => {
    if (!menuEl || !activeRunning || !stageAnchored) return;
    if (!menuEl.isConnected && document.body) {
      document.body.appendChild(menuEl);
    }
    renderContextMenu();
    const viewW = window.innerWidth || 1280;
    const viewH = window.innerHeight || 800;
    const estW = 196;
    const estH = 114;
    const left = Math.max(8, Math.min(viewW - estW - 8, Math.round(clientX)));
    const top = Math.max(8, Math.min(viewH - estH - 8, Math.round(clientY)));
    menuEl.style.left = `${left}px`;
    menuEl.style.top = `${top}px`;
    menuOpen = true;
    menuEl.setAttribute('data-open', 'true');
  };

  const onDocClick = (e: MouseEvent) => {
    if (!activeRunning) return;
    const target = e.target instanceof Element ? e.target : null;
    if (menuOpen && !target?.closest(`#${AMBIENT_MENU_ID}`)) {
      closeMenu();
    }
    if (matchesAnySelector(target, SELECTORS.sendButtons)) {
      const txt = readEditorPlainText(currentEditorEl).trim();
      if (txt.length > 0) {
        triggerClearOrSendBurst();
      }
    }
  };

  const onDocKeydown = (e: KeyboardEvent) => {
    if (menuOpen && e.key === 'Escape') {
      closeMenu();
    }
  };

  const onWindowBlur = () => {
    pointerActive = false;
    closeMenu();
  };

  const syncPointerMoveBinding = () => {
    const needPointer = activeRunning;
    if (needPointer && !pointerMoveBound) {
      document.addEventListener('pointermove', onPointerMove, { passive: true });
      pointerMoveBound = true;
    } else if (!needPointer && pointerMoveBound) {
      document.removeEventListener('pointermove', onPointerMove);
      pointerMoveBound = false;
      pointerActive = false;
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!activeRunning || !stageAnchored) {
      pointerActive = false;
      return;
    }
    const lx = e.clientX - (lastLeft - TOP_BLEED_X);
    const ly = e.clientY - (lastTop - RIDGE_Y);
    const now = performance.now();
    const sinceMs = now - lastPointerMs;
    pointerSpeed =
      pointerActive && sinceMs > 0 && sinceMs < 200
        ? pointerSpeed * 0.6 + (Math.hypot(lx - pointerLocalX, ly - pointerLocalY) / sinceMs) * 400
        : 0;
    lastPointerMs = now;
    pointerLocalX = lx;
    pointerLocalY = ly;
    pointerActive = lx >= 0 && lx <= pw && ly >= 0 && ly <= ph;
    if (pointerActive && !isReducedMotion()) {
      const last = wakeTrail[wakeTrail.length - 1];
      if (!last || Math.hypot(lx - last.x, ly - last.y) >= 6) {
        wakeTrail.push({ x: lx, y: ly, life: 0 });
        if (wakeTrail.length > 14) wakeTrail.shift();
      }
      if (pointerSpeed > 280 && now - lastWakePuffMs > 85 && puffs.length < 44) {
        lastWakePuffMs = now;
        triggerPuff(1, 0.48, lx, ly);
      }
    }
  };

  const onVisibilityChange = () => {
    if (!activeRunning) return;
    if (document.hidden) {
      closeMenu();
      stopLoop();
      return;
    }
    // Check calendar rollover when returning in 'auto' mode
    if (ambientConfig.theme === 'auto') {
      const nextTheme = resolveAmbientTheme('auto');
      if (nextTheme !== resolvedTheme) {
        resetThemeVisuals();
      }
    }
    scheduleRectSync();
    ensureLoopRunning();
  };

  const onWindowResize = () => {
    if (activeRunning) scheduleRectSync();
  };

  const onDocTransitionEnd = (e: TransitionEvent) => {
    if (!activeRunning || !isRelevantLayoutTransition(e)) return;
    scheduleRectSync();
  };

  const bindComposerSurface = (composerBox: HTMLElement | null, surfaceEl: HTMLElement) => {
    if (!stageEl) return;
    if (!stageEl.isConnected && document.body) {
      document.body.appendChild(stageEl);
    }

    const surfaceChanged = surfaceEl !== currentSurfaceEl;
    currentComposerBox = composerBox;

    if (surfaceChanged) {
      currentSurfaceEl = surfaceEl;
      surfaceInViewport = true;
      lastLeft = -999;
      lastTop = -999;
      lastW = -999;
      lastH = -999;

      surfaceResizeObserver?.disconnect();
      if (typeof ResizeObserver === 'function') {
        surfaceResizeObserver = new ResizeObserver(() => {
          if (!isStale() && activeRunning) scheduleRectSync();
        });
        surfaceResizeObserver.observe(surfaceEl);
        const convView = surfaceEl.closest<HTMLElement>(SELECTORS.conversationView);
        if (convView && convView !== surfaceEl) surfaceResizeObserver.observe(convView);
        if (document.body) surfaceResizeObserver.observe(document.body);
      }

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
          stageEl?.setAttribute('data-obstructed', obstructed ? 'true' : 'false');
          if (obstructed) {
            closeMenu();
          }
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
            if (surfaceInViewport) {
              scheduleRectSync();
              ensureLoopRunning();
            } else {
              stopLoop();
            }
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
        editor.addEventListener('keydown', onEditorKeydown);
        updateEditorTextState();
      }
    }
  };

  const ensureMounted = () => {
    if (isStale() || !activeRunning) return;
    try {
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
    } catch {
      // Ignore transient host DOM states.
    }
  };

  const scheduleDiscover = () => {
    if (!activeRunning || discoverTimer !== null) return;
    discoverTimer = window.setTimeout(() => {
      discoverTimer = null;
      ensureMounted();
    }, DISCOVER_DEBOUNCE_MS);
  };

  const startActive = () => {
    if (activeRunning || isStale()) return;
    activeRunning = true;
    syncNativeHolidayAttr();

    stageEl = document.createElement('div');
    stageEl.id = AMBIENT_STAGE_ID;
    stageEl.setAttribute('data-agt-i18n-ignore', 'true');
    stageEl.setAttribute('data-anchored', 'false');
    stageEl.setAttribute('data-obstructed', 'false');

    cornersWrapEl = document.createElement('div');
    cornersWrapEl.className = 'agt-amb-corners';
    cornersWrapEl.setAttribute('aria-hidden', 'true');
    cornerCanvas = document.createElement('canvas');
    cornersWrapEl.appendChild(cornerCanvas);
    cornersWrapEl.style.display = ambientConfig.corners ? '' : 'none';

    const topWrap = document.createElement('div');
    topWrap.className = 'agt-amb-top';
    topWrap.setAttribute('aria-hidden', 'true');
    topCanvas = document.createElement('canvas');
    topWrap.appendChild(topCanvas);

    ridgeHitEl = document.createElement('div');
    ridgeHitEl.className = 'agt-amb-ridge-hit';
    ridgeHitEl.setAttribute('data-testid', 'agt-ambient-ridge-hit');
    ridgeHitEl.addEventListener('contextmenu', (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      openMenu(e.clientX, e.clientY);
    });
    ridgeHitEl.addEventListener('click', (e: MouseEvent) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      pokeRidge(e.clientX - (lastLeft - TOP_BLEED_X));
    });

    stageEl.append(cornersWrapEl, topWrap, ridgeHitEl);

    menuEl = document.createElement('div');
    menuEl.id = AMBIENT_MENU_ID;
    menuEl.className = 'agt-amb-ctx-menu';
    menuEl.setAttribute('data-agt-i18n-ignore', 'true');
    menuEl.setAttribute('data-open', 'false');
    menuEl.addEventListener('click', (e: MouseEvent) => {
      const target =
        e.target instanceof Element ? e.target.closest<HTMLElement>('[data-act]') : null;
      if (!target) return;
      e.preventDefault();
      e.stopPropagation();
      const act = target.getAttribute('data-act');
      closeMenu();
      if (act === 'next-theme') {
        const idx = AMBIENT_THEME_IDS.indexOf(resolvedTheme);
        const nextTheme = AMBIENT_THEME_IDS[(idx + 1) % AMBIENT_THEME_IDS.length];
        persistAmbientPatch({ theme: nextTheme });
      } else if (act === 'toggle-corners') {
        persistAmbientPatch({ corners: !ambientConfig.corners });
      } else if (act === 'hide-ambient') {
        persistAmbientPatch({ enabled: false });
      }
    });

    lightMode = resolveThemeMode() === 'light';
    resetThemeVisuals();

    document.addEventListener('click', onDocClick);
    document.addEventListener('keydown', onDocKeydown);
    unsubReducedMotion = subscribeReducedMotionChange(() => {
      if (!isStale() && activeRunning) {
        ensureLoopRunning();
      }
    });
    syncPointerMoveBinding();
    document.addEventListener('transitionend', onDocTransitionEnd, { passive: true });
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('resize', onWindowResize);
    window.addEventListener('blur', onWindowBlur);

    if (typeof MutationObserver === 'function') {
      if (document.body) {
        unsubBodyDom = subscribeBodyChildList(
          () => {
            if (isStale() || !activeRunning) return;
            if (
              !currentSurfaceEl ||
              !currentSurfaceEl.isConnected ||
              !stageEl?.isConnected ||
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
          if (isStale() || !activeRunning || themeSyncRafId !== null) return;
          themeSyncRafId = window.requestAnimationFrame(() => {
            themeSyncRafId = null;
            if (isStale() || !activeRunning) return;
            const nextLight = resolveThemeMode() === 'light';
            const nextAccent = readAccentRgbTriplet(nextLight);
            if (nextLight !== lightMode || nextAccent !== accentRgb) {
              lightMode = nextLight;
              accentRgb = nextAccent;
              buildSprites();
              drawCorners(0);
              if (isAmbientMotionPaused()) {
                drawTopLayer(0, 0, getPetBridge()?.getLiveSnapshot() ?? null);
              }
            }
            if (canRunLoop()) {
              ensureLoopRunning();
            } else {
              stopLoop();
            }
          });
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
    if (!activeRunning) {
      syncNativeHolidayAttr();
      syncPetLink(true);
      return;
    }
    activeRunning = false;

    stopLoop();
    if (discoverTimer !== null) {
      window.clearTimeout(discoverTimer);
      discoverTimer = null;
    }
    if (rectSyncRafId !== null) {
      window.cancelAnimationFrame(rectSyncRafId);
      rectSyncRafId = null;
    }
    if (themeSyncRafId !== null) {
      window.cancelAnimationFrame(themeSyncRafId);
      themeSyncRafId = null;
    }
    ginkgoBedCanvas = null;
    ginkgoBedCacheKey = '';
    winterIcicleCanvas = null;
    winterIcicleCacheKey = '';
    winterSnowPath = null;
    snowPathDirty = true;
    winterSnowGrad = null;
    winterSnowGradCtx = null;
    cornerStaticCanvas = null;
    cornerStaticCacheKey = '';

    unsubBodyDom?.();
    unsubBodyDom = null;
    unsubRootAttrs?.();
    unsubRootAttrs = null;
    unsubReducedMotion?.();
    unsubReducedMotion = null;
    splitOverlayWatcher?.dispose();
    splitOverlayWatcher = null;
    surfaceResizeObserver?.disconnect();
    surfaceResizeObserver = null;
    slotResizeObserver?.disconnect();
    slotResizeObserver = null;
    intersectionObserver?.disconnect();
    intersectionObserver = null;
    detachEditorListeners();

    document.removeEventListener('click', onDocClick);
    document.removeEventListener('keydown', onDocKeydown);
    syncPointerMoveBinding();
    document.removeEventListener('transitionend', onDocTransitionEnd);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('resize', onWindowResize);
    window.removeEventListener('blur', onWindowBlur);

    closeMenu();
    menuEl?.remove();
    menuEl = null;
    stageEl?.remove();
    stageEl = null;
    cornersWrapEl = null;
    cornerCanvas = null;
    topCanvas = null;
    ridgeHitEl = null;
    cornerCtx = null;
    topCtx = null;

    currentComposerBox = null;
    currentSurfaceEl = null;
    currentUpperSlotEl = null;
    stageAnchored = false;
    obstructed = false;
    lastLeft = -999;
    lastTop = -999;
    lastW = -999;
    lastH = -999;
    motes = [];
    puffs = [];
    ripples = [];
    wakeTrail.length = 0;
    lightning = null;
    sunbeam = null;
    secondBurstAt = 0;
    footprints = [];

    syncNativeHolidayAttr();
    syncPetLink(true);
  };

  syncNativeHolidayAttr();
  if (ambientConfig.enabled) {
    startActive();
  }

  const applyConfig = (next: AmbientConfig) => {
    if (isStale()) return;
    const normalized = normalizeAmbientConfig(next);
    if (
      normalized.enabled === ambientConfig.enabled &&
      normalized.theme === ambientConfig.theme &&
      normalized.corners === ambientConfig.corners &&
      normalized.petLink === ambientConfig.petLink &&
      normalized.hideNativeHoliday === ambientConfig.hideNativeHoliday
    ) {
      return;
    }
    const prevThemeChoice = ambientConfig.theme;
    const prevResolved = resolvedTheme;
    ambientConfig = normalized;
    syncNativeHolidayAttr();

    if (!ambientConfig.enabled) {
      teardownActive();
      return;
    }
    if (!activeRunning) {
      startActive();
      return;
    }

    if (cornersWrapEl) {
      cornersWrapEl.style.display = ambientConfig.corners ? '' : 'none';
    }

    const nextResolved = resolveAmbientTheme(ambientConfig.theme);
    if (nextResolved !== prevResolved || ambientConfig.theme !== prevThemeChoice) {
      resetThemeVisuals();
    } else {
      drawCorners(0);
      syncPetLink();
    }
    ensureLoopRunning();
  };

  const unsubscribeLive = subscribeLiveConfig((snap) => {
    if (snap?.pet && typeof snap.pet.glow === 'boolean') {
      rimGlowEnabled = snap.pet.glow;
    }
    if (snap?.ambient) {
      applyConfig(snap.ambient);
    }
  });

  return {
    setConfig: applyConfig,

    dispose() {
      disposed = true;
      unsubscribeLive();
      teardownActive();
      document.documentElement?.removeAttribute(NATIVE_HOLIDAY_HIDE_ATTR);
    },
  };
}
