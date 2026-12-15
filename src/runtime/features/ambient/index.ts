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

const { round: rn, sin, cos, abs, min, max, floor, hypot, exp, pow, PI } = Math;
const rnd = () => Math.random();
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

type StageFxKind =
  | 'waiting'
  | 'compacting'
  | 'eureka'
  | 'tool_web'
  | 'tool_cmd'
  | 'overclock'
  | 'bg_done';

interface StageFxItem {
  kind: StageFxKind;
  x: number;
  life: number;
  maxLife: number;
  popped?: boolean;
  lines?: Array<readonly [number, number, number, number, boolean]>;
}

interface FxSpark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  col: string;
  star?: boolean;
}

function mkRad(
  c: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  r0: number,
  x1: number,
  y1: number,
  r1: number,
  stops: ReadonlyArray<readonly [number, string]>
): CanvasGradient {
  const g = c.createRadialGradient(x0, y0, r0, x1, y1, r1);
  for (const [o, col] of stops) g.addColorStop(o, col);
  return g;
}

function mkLin(
  c: CanvasRenderingContext2D,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  stops: ReadonlyArray<readonly [number, string]>
): CanvasGradient {
  const g = c.createLinearGradient(x0, y0, x1, y1);
  for (const [o, col] of stops) g.addColorStop(o, col);
  return g;
}

const STAGE_FX_META: Readonly<
  Record<StageFxKind, readonly [number, string, string, string, string]>
> = {
  waiting: [1.45, '217,119,6', '251,191,36', '245,158,11', '254,243,199'],
  compacting: [1.55, '124,58,237', '167,139,250', '8,145,178', '103,232,249'],
  eureka: [1.05, '217,119,6', '253,224,71', '245,158,11', '255,251,235'],
  tool_web: [1.35, '2,132,199', '34,211,238', '14,165,233', '207,250,254'],
  tool_cmd: [0.95, '3,105,161', '56,189,248', '2,132,199', '224,242,254'],
  overclock: [1.15, '217,119,6', '251,191,36', '234,88,12', '251,146,60'],
  bg_done: [1.35, '5,150,105', '52,211,153', '16,185,129', '209,250,229'],
};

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
  const dpr = min(2, window.devicePixelRatio || 1);
  canvas.width = max(1, rn(w * dpr));
  canvas.height = max(1, rn(h * dpr));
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
  ctx.arc(x, y, r, 0, PI * 2);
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
    const tw = 0.42 + 0.58 * sin(t * speed + i * 1.7 + x * 0.08);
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
  const segs = max(3, rn(len / 4.2));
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
    const nx = px + cos(curAng) * stepLen;
    const ny = py + sin(curAng) * stepLen;
    if (prevT < progress) {
      const frac = min(1, (progress - prevT) * segs);
      ctx.globalAlpha = max(0, min(1, alpha * (1 - t * 0.68)));
      ctx.lineWidth = max(0.45, (1.05 - depth * 0.28) * (1 - t * 0.42));
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(px + (nx - px) * frac, py + (ny - py) * frac);
      ctx.stroke();
      if ((depth < 1 || (depth < 2 && len > 12)) && i < segs && frac >= 1) {
        const subLen = len * 0.36 * (1 - t * 0.78) * (0.7 + r1 * 0.6);
        const subProg = min(1, ((progress - t) / (1 - t + 0.001)) * 1.15);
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
  const wakeTrail: WakePoint[] = [];
  let lightning: LightningBolt | null = null;
  let sunbeam: SunbeamEvent | null = null;
  const stageFx: StageFxItem[] = [];
  const fxSparks: FxSpark[] = [];
  const lastStageFxAt: Partial<Record<StageFxKind, number>> = {};
  let lastWaitingFxMs = -1e9;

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
        ctx.fillStyle = mkRad(ctx, 0, 3, 1, 0, 0, 9.5, [[0, c0], [0.65, c1], [1, c1]]);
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
        ctx.fillStyle = mkRad(ctx, 0, -2, 1, 0, -6, 13, [[0, c0], [1, c1]]);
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
          ctx.lineTo(sin(ang) * 10, -cos(ang) * 11);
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
        ctx.rotate((i * PI) / 3);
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
      ctx.arc(0, 0, 1.2, 0, PI * 2);
      ctx.fill();
    });

    const bubble = makeOffscreen(28, (ctx, s) => {
      const cx = s / 2;
      const cy = s / 2;
      const r = 10.5;
      ctx.fillStyle = mkRad(ctx, cx, cy, r * 0.58, cx, cy, r, [
        [0, 'rgba(186,230,253,0.02)'],
        [0.78, light ? 'rgba(56,189,248,0.14)' : 'rgba(125,211,252,0.14)'],
        [0.92, light ? 'rgba(139,92,246,0.32)' : 'rgba(216,180,254,0.34)'],
        [1, light ? 'rgba(14,165,233,0.48)' : 'rgba(186,230,253,0.52)'],
      ]);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.88)';
      ctx.lineWidth = 1.4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(cx, cy, r - 2.2, PI * 1.12, PI * 1.45);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.82)';
      ctx.beginPath();
      ctx.arc(cx - 3.6, cy - 4.8, 1.1, 0, PI * 2);
      ctx.fill();
    });

    const osmanthus = makeOffscreen(20, (ctx, s) => {
      ctx.translate(s / 2, s / 2);
      ctx.fillStyle = light ? '#d98a14' : '#fcd34d';
      for (let i = 0; i < 4; i += 1) {
        ctx.save();
        ctx.rotate((i * PI) / 2);
        ctx.beginPath();
        ctx.ellipse(0, -3.2, 2.0, 3.0, 0, 0, PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.fillStyle = light ? '#f59e0b' : '#fef9c3';
      ctx.beginPath();
      ctx.arc(0, 0, 1.3, 0, PI * 2);
      ctx.fill();
    });

    const crescentMoon = makeOffscreen(32, (ctx, s) => {
      const c = s / 2;
      ctx.fillStyle = light ? 'rgba(217,138,20,0.88)' : 'rgba(254,249,195,0.96)';
      ctx.beginPath();
      ctx.arc(c, c, 12.5, 0, PI * 2);
      ctx.fill();
      ctx.globalCompositeOperation = 'destination-out';
      ctx.beginPath();
      ctx.arc(c + 5.2, c - 3.6, 11, 0, PI * 2);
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
        const cg = mkLin(actx, 0, 0, 0, 128, [
          [0, `rgba(${cTop}, 0)`],
          [0.28, `rgba(${cTop}, 0.7)`],
          [0.62, `rgba(${cMid}, 0.95)`],
          [0.86, `rgba(${cBot}, 0.75)`],
          [1, `rgba(${cBot}, 0)`],
        ]);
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
          ctx.fillStyle = mkRad(ctx, 0, 12, 1, 0, 12, 18, [
            [0, light ? 'rgba(234,88,12,0.22)' : 'rgba(251,146,60,0.34)'],
            [1, 'rgba(251,146,60,0)'],
          ]);
          ctx.beginPath();
          ctx.arc(0, 12, 18, 0, PI * 2);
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

          ctx.fillStyle = mkRad(ctx, 0, 10.5, 0.8, 0, 10.5, 6.5, [
            [0, '#fef08a'],
            [0.45, '#f97316'],
            [1, '#b91c1c'],
          ]);
          ctx.beginPath();
          ctx.ellipse(0, 10.8, 5.6, 5.2, 0, 0, PI * 2);
          ctx.fill();

          ctx.strokeStyle = 'rgba(254,240,138,0.55)';
          ctx.lineWidth = 0.65;
          ctx.beginPath();
          ctx.ellipse(0, 10.8, 2.5, 5.1, 0, 0, PI * 2);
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
          ctx.ellipse(cx + 0.5, cy + r * 0.45, r * 0.95, r * 0.85, 0, 0, PI * 2);
          ctx.fill();
          ctx.fillStyle = mkRad(ctx, cx - r * 0.2, cy - r * 0.2, 0.4, cx, cy, r * 1.3, [
            [0, 'rgba(255,255,255,0.45)'],
            [0.55, `rgba(${hRgb},0.24)`],
            [1, `rgba(${rRgb},0.42)`],
          ]);
          ctx.beginPath();
          ctx.ellipse(cx, cy, r, r * 1.24, 0, 0, PI * 2);
          ctx.fill();
          ctx.strokeStyle = 'rgba(255,255,255,0.55)';
          ctx.lineWidth = 0.85;
          ctx.beginPath();
          ctx.arc(cx, cy + r * 0.15, r * 0.78, 0.35, PI - 0.35);
          ctx.stroke();
          ctx.fillStyle = 'rgba(255,255,255,0.92)';
          ctx.beginPath();
          ctx.arc(cx - r * 0.32, cy - r * 0.4, r * 0.34, 0, PI * 2);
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
        const dist = pow(rand(), 1.72) * 175;
        const ang = rand() * PI * 0.5;
        list.push({
          x: cos(ang) * dist,
          y: sin(ang) * dist,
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
    const snowSpan = max(2, cw);
    snowHeight = new Float32Array(snowSpan);
    snowCornerDrop = new Float32Array(snowSpan);
    snowEdgeMask = new Float32Array(snowSpan);
    const rWrap = max(12, min(26, lastRadius));
    snowInset = min(14, max(6, rn(rWrap * 0.42)));
    footprints = [];
    snowPathDirty = true;
    winterSnowPath = null;
    winterIcicleCacheKey = '';
    for (let i = 0; i < snowSpan; i += 1) {
      const distEdge = min(i, snowSpan - 1 - i);
      const edgeFactor = max(0, min(1, (distEdge - snowInset) / 22));
      snowEdgeMask[i] = edgeFactor;
      const wave =
        1.8 +
        sin(i * 0.045 + 1) * 1.1 +
        sin(i * 0.13 + 4) * 0.7 +
        sin(i * 0.31) * 0.4;
      snowHeight[i] = max(0.35, wave) * edgeFactor;
      if (distEdge >= rWrap) {
        snowCornerDrop[i] = 0;
      } else {
        const dx = rWrap - distEdge;
        snowCornerDrop[i] = rWrap - Math.sqrt(max(0, rWrap * rWrap - dx * dx));
      }
    }

    icicles = [];
    const iciclePad = TOP_BLEED_X + rWrap + 6;
    for (let x = iciclePad; x < pw - iciclePad; x += 64 + rn(rand() * 48)) {
      icicles.push({ x, w: 2.8 + rand() * 2.0, len: 5 + rand() * 6.5 });
    }

    eaveDrops = [];
    const eaveSpan = max(80, pw - TOP_BLEED_X * 2 - 96);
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
    const maxDropY = max(40, ch - 16);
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
    for (let x = TOP_BLEED_X + 18; x < pw - TOP_BLEED_X - 18; x += 15 + rn(rand() * 11)) {
      leafBed.push({
        x: x + (rand() - 0.5) * 6,
        y: RIDGE_Y + (rand() - 0.5) * 2.2,
        scale: 0.62 + rand() * 0.36,
        rot: (rand() - 0.5) * 1.4,
        shade: floor(rand() * 3),
        kickedCooldown: 0,
      });
    }

    petalBed = [];
    for (let i = 0; i < 12; i += 1) {
      petalBed.push({
        x: TOP_BLEED_X + 20 + rand() * max(80, pw - TOP_BLEED_X * 2 - 40),
        y: RIDGE_Y - 0.5 + (rand() - 0.5) * 1.8,
        scale: 0.62 + rand() * 0.3,
        rot: (rand() - 0.5) * 1.6,
        shade: floor(rand() * 3),
      });
    }

    grassBlades = [];
    for (let x = TOP_BLEED_X + 16; x < pw - TOP_BLEED_X - 16; x += 10 + rn(rand() * 14)) {
      grassBlades.push({
        x,
        h: 7 + rand() * 14,
        lean: (rand() - 0.5) * 8,
        ph: rand() * PI * 2,
        hasDew: rand() < 0.28,
      });
    }
  };

  const spawnMote = (randomY = false): LivingMote => {
    const pad = TOP_BLEED_X + 10;
    const x = pad + rnd() * max(60, pw - pad * 2);
    const depth: 0 | 1 = rnd() < 0.38 ? 0 : 1;
    const ds = depth === 0 ? 0.68 : 1;
    const base: LivingMote = {
      x,
      y: randomY ? rnd() * RIDGE_Y : -8,
      vx: 0,
      vy: 10 * ds,
      scale: 0.7 * ds,
      rot: rnd() * PI * 2,
      vrot: 0,
      flip: rnd() * PI * 2,
      vflip: 1.2,
      r: 1.4 * ds,
      len: 10 * ds,
      shade: floor(rnd() * 3),
      depth,
      ph: rnd() * PI * 2,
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
          vx: (rnd() - 0.5) * 8,
          vy: (11 + rnd() * 13) * ds,
          scale: (0.45 + rnd() * 0.55) * ds,
          vrot: (rnd() - 0.5) * 1.1,
          crystal: depth === 1 && rnd() < 0.58,
        };
      case 'rain':
        return {
          ...base,
          y: randomY ? rnd() * RIDGE_Y : -16 - rnd() * 26,
          vx: -20 * ds,
          vy: (155 + rnd() * 65) * ds,
          len: (9 + rnd() * 9) * ds,
        };
      case 'sakura':
        return {
          ...base,
          y: randomY ? rnd() * RIDGE_Y : -10,
          vx: (8 + rnd() * 8) * ds,
          vy: (10 + rnd() * 10) * ds,
          scale: (0.7 + rnd() * 0.38) * ds,
          vrot: (rnd() - 0.5) * 1.6,
          vflip: 1.4 + rnd() * 1.6,
        };
      case 'ginkgo':
        return {
          ...base,
          y: randomY ? rnd() * RIDGE_Y : -12,
          vx: (4 + rnd() * 6) * ds,
          vy: (10 + rnd() * 9) * ds,
          scale: (0.72 + rnd() * 0.34) * ds,
          vflip: 1.1 + rnd() * 1.3,
        };
      case 'fireflies':
        return {
          ...base,
          y: 26 + rnd() * (RIDGE_Y - 36),
          vx: (rnd() - 0.5) * 11,
          vy: (rnd() - 0.5) * 6,
          r: (1.6 + rnd() * 1.1) * ds,
          warm: rnd() < 0.45,
        };
      case 'lantern':
        return {
          ...base,
          y: randomY ? 18 + rnd() * (RIDGE_Y - 20) : RIDGE_Y,
          vx: (rnd() - 0.5) * 7,
          vy: -(8 + rnd() * 12) * ds,
          r: (1.1 + rnd() * 1.4) * ds,
          gold: rnd() < 0.78,
        };
      case 'cyber':
        return {
          ...base,
          y: randomY ? 20 + rnd() * (RIDGE_Y - 22) : RIDGE_Y,
          vy: -(8 + rnd() * 10) * ds,
          r: 1.1 + rnd() * 0.8,
        };
      case 'stardust':
        return {
          ...base,
          y: randomY ? 16 + rnd() * (RIDGE_Y - 16) : RIDGE_Y,
          vx: (rnd() - 0.5) * 5,
          vy: -(8 + rnd() * 12) * ds,
          r: (0.95 + rnd() * 1.4) * ds,
          sparkle: depth === 1 && rnd() < 0.35,
          alpha: 0.45 + rnd() * 0.45,
        };
      case 'aurora':
        return {
          ...base,
          y: 12 + rnd() * (RIDGE_Y - 26),
          vy: -(1.5 + rnd() * 2.5),
          r: 0.75 + rnd() * 1.0,
        };
      case 'coffee':
        return {
          ...base,
          x: TOP_BLEED_X + 46 + rnd() * max(80, pw - TOP_BLEED_X * 2 - 92),
          age: randomY ? rnd() * 5.5 : 0,
          maxAge: 5.2 + rnd() * 2.8,
          amp: 10 + rnd() * 10,
          freq: 1.4 + rnd() * 0.7,
        };
      case 'bubbles':
        return {
          ...base,
          y: randomY ? 24 + rnd() * (RIDGE_Y - 26) : RIDGE_Y - 2,
          vx: (rnd() - 0.5) * 6,
          vy: -(10 + rnd() * 11) * ds,
          r: (4.2 + rnd() * 4.8) * ds,
        };
      case 'christmas':
        return {
          ...base,
          vx: (rnd() - 0.5) * 7,
          vy: (9 + rnd() * 11) * ds,
          scale: (0.45 + rnd() * 0.5) * ds,
          vrot: (rnd() - 0.5) * 1.0,
          crystal: depth === 1 && rnd() < 0.42,
          gold: rnd() < 0.45,
          r: (1.0 + rnd() * 1.1) * ds,
        };
      case 'osmanthus':
        return {
          ...base,
          y: randomY ? rnd() * RIDGE_Y : -8,
          vx: (7 + rnd() * 7) * ds,
          vy: (9 + rnd() * 8) * ds,
          scale: (0.6 + rnd() * 0.35) * ds,
          vrot: (rnd() - 0.5) * 1.6,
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
    const radius = min(cw * 0.42, 175) * scale;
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
      ctx.fillStyle = mkRad(ctx, 0, 0, 0, 0, 0, radius, [
        [0, rgba(palH, 0.18)],
        [0.48, rgba(palH, 0.07)],
        [1, `rgba(${palH},0)`],
      ]);
      ctx.fillRect(0, 0, radius, radius);
    }

    const phaseOff = scale > 0.7 ? 0 : 1.5;
    const rand = mulberry32(scale > 0.7 ? 137 : 419);
    const rCorner = min(max(8, cornerRadius), radius);

    if (resolvedTheme === 'winter') {
      if (drawStatic) {
        ctx.fillStyle = `rgb(${palD})`;
        for (const sp of frostSpecksCache) {
          if (sp.d * scale > radius) continue;
          ctx.globalAlpha = min(0.42, (1 - (sp.d * scale) / radius) * sp.a * 1.15);
          ctx.fillRect(sp.x * scale, sp.y * scale, sp.sz, sp.sz);
        }
        ctx.strokeStyle = `rgb(${palD})`;
        const startEdge = max(12, rn(rCorner - 2));
        for (let x = startEdge; x < radius * 0.86; x += 11) {
          const near = 1 - x / (radius * 0.9);
          drawFractalFern(
            ctx,
            rn(x * 17),
            x,
            0,
            PI / 2 + (rand() - 0.5) * 0.8,
            (6 + 24 * pow(near, 1.25)) * scale,
            0,
            0.14 + 0.34 * near,
            1
          );
        }
        for (let y = startEdge; y < radius * 0.52; y += 11) {
          const near = 1 - y / (radius * 0.62);
          drawFractalFern(
            ctx,
            rn(y * 29 + 7),
            0,
            y,
            (rand() - 0.5) * 0.8,
            (6 + 19 * pow(near, 1.25)) * scale,
            0,
            0.14 + 0.32 * near,
            1
          );
        }
        for (let k = 0; k < 2; k += 1) {
          const arcAng = PI + ((k + 0.5) / 2) * (PI / 2);
          const fx = rCorner + cos(arcAng) * rCorner;
          const fy = rCorner + sin(arcAng) * rCorner;
          drawFractalFern(
            ctx,
            701 + k * 53 + (scale > 0.7 ? 0 : 19),
            fx,
            fy,
            arcAng + PI + (rand() - 0.5) * 0.4,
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
          const a = min(1, d.alpha * 1.15);
          if (d.trail > 2) {
            ctx.strokeStyle = rgba(palD, 0.22 * a);
            ctx.lineWidth = d.r * 0.72;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(dx, max(4, dy - d.trail));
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
        const sway = sin(t * 0.95 + phaseOff) * 0.024;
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
            const a = (k / 5) * PI * 2 + 0.15;
            ctx.beginPath();
            ctx.ellipse(
              bx + cos(a) * br * 0.52,
              by + sin(a) * br * 0.52,
              br * 0.54,
              br * 0.34,
              a,
              0,
              PI * 2
            );
            ctx.fill();
          }
          const glow = 0.65 + 0.35 * sin(t * 1.9 + fi * 1.3 + phaseOff);
          ctx.fillStyle = rgba('253,224,71', 0.88 * glow);
          fillDot(ctx, bx, by, 1.45);
        });
        ctx.restore();
        drawCornerTwinkles(
          ctx,
          [
            [36 + sin(t * 0.8 + phaseOff) * 3, 28 + cos(t * 0.7) * 2.5, 1.1],
            [72 + cos(t * 0.75 + phaseOff) * 3, 20 + sin(t * 0.85) * 2.5, 1.0],
            [24 + sin(t * 0.9 + 1) * 2.5, 48 + cos(t * 0.75) * 2, 0.95],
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
          ctx.rotate(frot + sin(t * 1.15 + fi * 1.35 + phaseOff) * 0.065);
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
            ctx.lineTo(cos(va) * rr * 0.92, sin(va) * rr * 0.92);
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
          ctx.arc(vx, vy, 2.4 * scale, 0, PI * 2);
          ctx.stroke();
          ctx.fillStyle = rgba(palH, 0.44);
          fillDot(ctx, vx, vy, 0.95 * scale);
        }

        if (drawDynamic) {
          const rp = (t / period + ti * 0.24) % 1;
          if (rp < 0.45 && sprites.cyberPulseGlow) {
            const p = rp / 0.45;
            const si = min(tr.length - 2, floor(p * (tr.length - 1)));
            const st = p * (tr.length - 1) - si;
            const aPt = tr[si];
            const bPt = tr[si + 1];
            const gx = (aPt[0] + (bPt[0] - aPt[0]) * st) * scale;
            const gy = (aPt[1] + (bPt[1] - aPt[1]) * st) * scale;
            drawGlow(ctx, sprites.cyberPulseGlow, gx, gy, 6, sin(p * PI));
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
          ctx.arc(0, 0, rr * scale, 0.04, PI * 0.48);
          ctx.stroke();
        }
        for (let deg = 6; deg <= 84; deg += 6) {
          const rad = (deg * PI) / 180;
          const r0 = 65 * scale;
          const r1 = (deg % 18 === 0 ? 72 : 69) * scale;
          ctx.beginPath();
          ctx.moveTo(cos(rad) * r0, sin(rad) * r0);
          ctx.lineTo(cos(rad) * r1, sin(rad) * r1);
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
          fillDot(ctx, bx * scale - r * 0.32, by * scale - r * 0.32, max(0.6, r * 0.28));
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
        const pulse = 0.45 + 0.55 * (0.5 + 0.5 * sin(t * 1.5 + phaseOff));
        drawGlow(ctx, sprites.lanternGoldGlow, u * 2.1, u * 2.1, 24 * scale, (light ? 0.22 : 0.34) * pulse);
        drawCornerTwinkles(ctx, CORNER_PTS.lantern, t + phaseOff, scale, palR, 0.78, 2.0, true);
      }
    } else if (resolvedTheme === 'osmanthus') {
      if (drawDynamic) {
        const sway = sin(t * 1.05 + phaseOff) * 0.022;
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
            const tw = 0.62 + 0.38 * sin(t * 2.0 + ci * 1.6 + k * 0.95 + phaseOff);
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
          const cx2 = (18 + i * 20 + sin(t * 0.95 + i * 1.3 + phaseOff) * 2.6) * scale;
          const cy2 = (14 + ((i * 19) % 28) + cos(t * 0.8 + i * 1.7 + phaseOff) * 2.0) * scale;
          const rx = (11 + (i % 3) * 4) * scale;
          const ry = (6 + (i % 2) * 3) * scale;
          const rot = 0.3 + i * 0.4 + sin(t * 0.7 + i) * 0.08;
          const pulse = 0.72 + 0.28 * sin(t * 1.5 + i * 1.4);
          ctx.strokeStyle = rgba(palD, 0.38 * pulse);
          ctx.beginPath();
          ctx.ellipse(cx2, cy2, rx, ry, rot, 0, PI * 2);
          ctx.stroke();
          ctx.strokeStyle = rgba('255,255,255', 0.46 * pulse);
          ctx.beginPath();
          ctx.ellipse(cx2, cy2, rx * 0.76, ry * 0.76, rot, PI * 1.05, PI * 1.52);
          ctx.stroke();
        }
      }
    } else if (resolvedTheme === 'fireflies') {
      if (drawDynamic) {
        ctx.strokeStyle = rgba(palR, 0.38);
        ctx.lineWidth = 1.1;
        for (let i = 0; i < 6; i += 1) {
          const bx = 6 + i * 13 * scale;
          const sw = sin(t * 1.0 + i + phaseOff) * 3.0;
          ctx.beginPath();
          ctx.moveTo(bx, 0);
          ctx.quadraticCurveTo(bx + 7 + sw, 26 * scale, bx - 4 + i * 3.5 + sw, 56 * scale);
          ctx.stroke();
        }
        CORNER_PTS.fireflies.forEach(([fx, fy, fr], fi) => {
          const glow = 0.32 + 0.68 * (0.5 + 0.5 * sin(t * 1.8 + fi * 1.5 + phaseOff));
          const px = (fx + sin(t * 0.9 + fi) * 2.2) * scale;
          const py = (fy + cos(t * 0.8 + fi * 1.3) * 1.8) * scale;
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
          ctx.arc(6, 6, rr * scale, 0.05, PI * 0.47);
          ctx.stroke();
        }
      }
      if (drawDynamic) {
        [20, 34, 52].forEach((rr, ri) => {
          const pulse = 0.5 + 0.5 * sin(t * 1.35 - ri * 1.05 + phaseOff);
          ctx.strokeStyle = rgba(palD, 0.32 * pulse);
          ctx.lineWidth = 1.3;
          ctx.beginPath();
          ctx.arc(6, 6, rr * scale, 0.06, PI * 0.46);
          ctx.stroke();
        });
        ctx.lineCap = 'round';
        for (let w = 0; w < 2; w += 1) {
          const p = (t * 0.22 + w * 0.5 + phaseOff * 0.1) % 1;
          const bx = (22 + w * 22) * scale;
          const by = (14 + w * 10 + p * 18) * scale;
          ctx.strokeStyle = rgba(palD, sin(p * PI) * 0.26);
          ctx.lineWidth = 1.8 * scale;
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.quadraticCurveTo(
            bx + sin(t * 1.5 + w) * 6 * scale,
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
          const wave = sin(t * 1.1 + r * 2.0 + phaseOff);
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
      const rimGrad = mkRad(ctx, 0, 0, 0, 0, 0, radius * 0.92, [
        [0, rgba(palR, 0.58)],
        [1, `rgba(${palR},0)`],
      ]);
      ctx.strokeStyle = rimGrad;
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      ctx.moveTo(radius * 0.9, 0.5);
      ctx.lineTo(rCorner, 0.5);
      ctx.arc(rCorner, rCorner, max(0.5, rCorner - 0.5), -PI / 2, PI, true);
      ctx.lineTo(0.5, radius * 0.9);
      ctx.stroke();
    }

    ctx.restore();
  };

  const drawCorners = (t = 0) => {
    if (!cornerCtx) return;
    cornerCtx.clearRect(0, 0, cw, ch);
    if (!ambientConfig.enabled || !ambientConfig.corners) return;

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
          ? originX + (rnd() - 0.5) * 42
          : TOP_BLEED_X + 20 + rnd() * max(60, pw - TOP_BLEED_X * 2 - 40);
      const ang = -PI * (0.18 + rnd() * 0.64);
      const spd = (28 + rnd() * 48) * strength;
      puffs.push({
        kind: resolvedTheme,
        x,
        y: originY,
        vx: cos(ang) * spd,
        vy: sin(ang) * spd,
        r: 2 + rnd() * 1.6,
        rot: rnd() * PI * 2,
        vrot: (rnd() - 0.5) * 4.5,
        life: 0,
        maxLife: 0.72 + rnd() * 0.55,
        shade: floor(rnd() * 3),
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
    const margin = min(20, floor(snowHeight.length * 0.12));
    const usable = max(1, snowHeight.length - margin * 2);
    for (let i = 0; i < puffCount; i += 1) {
      const col = margin + floor(rnd() * usable);
      const dropY = col < snowCornerDrop.length ? snowCornerDrop[col] : 0;
      const ang = -PI * (0.16 + rnd() * 0.68);
      const spd = (18 + rnd() * 44) * strength;
      puffs.push({
        kind: 'winter',
        x: TOP_BLEED_X + col,
        y: RIDGE_Y + dropY - 2,
        vx: cos(ang) * spd,
        vy: sin(ang) * spd,
        r: 0.9 + rnd() * 1.4,
        rot: rnd() * PI * 2,
        vrot: (rnd() - 0.5) * 3.5,
        life: 0,
        maxLife: 0.68 + rnd() * 0.55,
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
    const cx = anchorX !== undefined ? max(84, min(pw - 84, anchorX)) : pw * 0.5;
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
        const a = (i / count) * PI * 2;
        const spd = 32 + rnd() * 46;
        puffs.push({
          kind: resolvedTheme,
          x: cx,
          y: RIDGE_Y - 76,
          vx: cos(a) * spd,
          vy: sin(a) * spd,
          r: 1.8 + rnd() * 1.4,
          rot: 0,
          vrot: (rnd() - 0.5) * 3,
          life: 0,
          maxLife: 1 + rnd() * 0.4,
          shade: i % shadeMod,
          fw: true,
        });
      }
    } else if (resolvedTheme === 'winter') {
      shakeWinterSnow(14, 0.82, 1);
      for (let i = 0; i < 18; i += 1) {
        const a = (i / 18) * PI * 2;
        const spd = 30 + rnd() * 38;
        puffs.push({
          kind: 'winter',
          x: cx,
          y: RIDGE_Y - 72,
          vx: cos(a) * spd,
          vy: sin(a) * spd,
          r: 1.5 + rnd() * 1.0,
          rot: rnd() * PI * 2,
          vrot: (rnd() - 0.5) * 2.5,
          life: 0,
          maxLife: 0.95 + rnd() * 0.3,
          shade: i % 3,
          fw: true,
        });
      }
    } else if (resolvedTheme === 'bubbles') {
      for (let i = 0; i < 16; i += 1) {
        puffs.push({
          kind: 'bubbles',
          x: cx + (rnd() - 0.5) * 110,
          y: RIDGE_Y - 4,
          vx: (rnd() - 0.5) * 24,
          vy: -(34 + rnd() * 36),
          r: 4.5 + rnd() * 4.5,
          rot: 0,
          vrot: 0,
          life: 0,
          maxLife: 1.05 + rnd() * 0.35,
          shade: i % 3,
          fw: true,
        });
      }
      for (let k = -1; k <= 1; k += 1) {
        ripples.push({
          x: max(TOP_BLEED_X + 20, min(pw - TOP_BLEED_X - 20, cx + k * 34)),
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
          x: max(TOP_BLEED_X + 20, min(pw - TOP_BLEED_X - 20, cx + k * 28)),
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
    if (!ambientConfig.eventFx || isReducedMotion()) return;
    const x = max(TOP_BLEED_X + 36, min(pw - TOP_BLEED_X - 36, anchorX));
    const topY = max(6, RIDGE_Y - (mini ? 108 : 156));
    const segs = mini ? 8 : 11;
    const pts: Array<readonly [number, number]> = [[x + (rnd() - 0.5) * 34, topY]];
    const forks: Array<readonly [number, number, number, number]> = [];
    for (let i = 1; i < segs; i += 1) {
      const u = i / segs;
      const jitter = (1 - abs(u - 0.5) * 1.4) * (mini ? 22 : 34);
      const px = pts[0][0] + (x - pts[0][0]) * u + (rnd() - 0.5) * jitter;
      const py = topY + (RIDGE_Y - 2 - topY) * u;
      pts.push([px, py]);
      if (i === 3 || (!mini && (i === 5 || i === 7))) {
        const dir = i % 2 === 0 ? 1 : -1;
        forks.push([px, py, px + dir * (14 + rnd() * 18), py + 12 + rnd() * 14]);
      }
    }
    pts.push([x, RIDGE_Y - 2]);
    lightning = { x, pts, forks, life: 0, maxLife: mini ? 0.42 : 0.56 };
    pushMotesRadial(x, RIDGE_Y, 170, mini ? 14 : 24);
  };

  const triggerSunbeam = (anchorX: number) => {
    if (!ambientConfig.eventFx || isReducedMotion()) return;
    const x = max(TOP_BLEED_X + 48, min(pw - TOP_BLEED_X - 48, anchorX));
    sunbeam = { x, life: 0, maxLife: 1.9 };
  };

  const pushMotesRadial = (cx: number, cy: number, radius: number, strength: number) => {
    for (const m of motes) {
      const dx = m.x - cx;
      const d = abs(dx);
      if (d < radius) {
        const k = (1 - d / radius) * strength;
        m.x += (dx >= 0 ? 1 : -1) * k;
        m.y = max(10, m.y - (m.y > cy ? 0 : k * 0.45));
      }
    }
  };

  const pushFxSparks = (
    count: number,
    ox: number,
    oy: number,
    spdLo: number,
    spdHi: number,
    cols: readonly string[],
    star = false,
    lifeBase = 0.44
  ) => {
    for (let i = 0; i < count; i += 1) {
      if (fxSparks.length >= 36) fxSparks.shift();
      const ang = -PI * (0.08 + rnd() * 0.84);
      const spd = spdLo + rnd() * (spdHi - spdLo);
      fxSparks.push({
        x: ox + (rnd() - 0.5) * 14,
        y: oy,
        vx: cos(ang) * spd,
        vy: sin(ang) * spd,
        life: 0,
        maxLife: lifeBase + rnd() * 0.28,
        col: cols[i % cols.length],
        star,
      });
    }
  };

  const triggerStageFx = (kind: StageFxKind, anchorX: number) => {
    if (!ambientConfig.eventFx || isReducedMotion()) return;
    const now = performance.now();
    const prevAt = lastStageFxAt[kind];
    if (prevAt !== undefined && now - prevAt < (kind === 'waiting' ? 4_600 : 2_000)) return;
    lastStageFxAt[kind] = now;
    if (kind === 'waiting') lastWaitingFxMs = now;
    const x = max(TOP_BLEED_X + 40, min(pw - TOP_BLEED_X - 40, anchorX));
    const item: StageFxItem = { kind, x, life: 0, maxLife: STAGE_FX_META[kind][0] };
    if (kind === 'tool_cmd') {
      pushMotesRadial(x, RIDGE_Y - 12, 165, 22);
      pushFxSparks(12, x, RIDGE_Y - 10, 72, 178, ['#38bdf8', '#e0f2fe', '#fde047']);
    } else if (kind === 'eureka') {
      pushFxSparks(9, x, RIDGE_Y - 46, 32, 82, ['#fde68a', '#ffffff'], true, 0.52);
    } else if (kind === 'overclock') {
      item.lines = Array.from({ length: 6 }, (_, i) => [
        RIDGE_Y - 12 - i * 16 - rnd() * 7,
        52 + rnd() * 68,
        rnd() * 40,
        235 + rnd() * 145,
        i % 3 === 0,
      ]);
    }
    if (stageFx.length >= 2) stageFx.shift();
    stageFx.push(item);
  };

  // Left-click on the ridge strip: local theme burst; quick double-click unleashes a weather swirl & full-squad cheer
  const pokeRidge = (x: number) => {
    if (isReducedMotion()) return;
    const now = performance.now();
    const isBig = now - lastRidgeClickMs < 380 && abs(x - lastRidgeClickX) < 84;
    lastRidgeClickMs = isBig ? 0 : now;
    lastRidgeClickX = x;
    if (isBig) {
      triggerCelebration(x);
      triggerSunbeam(x);
      for (const m of motes) {
        const dx = m.x - x;
        const d = abs(dx);
        if (d < 220) {
          m.x += (dx >= 0 ? 1 : -1) * (1 - d / 220) * 28;
          m.y = max(12, m.y - (1 - d / 220) * 22);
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
        const ang = -PI * (0.15 + rnd() * 0.7);
        const spd = 36 + rnd() * 54;
        puffs.push({
          kind: resolvedTheme,
          x: x + (rnd() - 0.5) * 16,
          y: RIDGE_Y - 3,
          vx: cos(ang) * spd,
          vy: sin(ang) * spd,
          r: bubbles ? 3.5 + rnd() * 3.5 : 1.8 + rnd() * 1.4,
          rot: rnd() * PI * 2,
          vrot: (rnd() - 0.5) * 4,
          life: 0,
          maxLife: 0.8 + rnd() * 0.5,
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
    motes = [];
    puffs = [];
    ripples = [];
    wakeTrail.length = 0;
    lightning = null;
    sunbeam = null;
    stageFx.length = 0;
    fxSparks.length = 0;
    secondBurstAt = 0;
    headPetalUntil[0] = 0;
    headPetalUntil[1] = 0;
    headPetalUntil[2] = 0;
    prevActorY[0] = 0;
    prevActorY[1] = 0;
    prevActorY[2] = 0;
    lastFireflyTarget = null;
    lastBubbleTarget = null;

    if (!ambientConfig.enabled) {
      syncPetLink(true);
      lastDrawMs = 0;
      drawCorners(0);
      if (topCtx) topCtx.clearRect(0, 0, pw, ph);
      return;
    }

    buildSprites();
    initSculptures();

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

  const drawEventFxOverlay = (c: CanvasRenderingContext2D, dt: number, light: boolean) => {
    if (
      !ambientConfig.eventFx ||
      isAmbientMotionPaused() ||
      pw <= 80 ||
      (!lightning && stageFx.length === 0 && fxSparks.length === 0)
    ) {
      return;
    }
    c.save();
    if (typeof c.rect === 'function' && typeof c.clip === 'function') {
      c.beginPath();
      c.rect(0, 0, pw, RIDGE_Y);
      c.clip();
    }
    if (!light) c.globalCompositeOperation = 'lighter';

    function bloom(cx: number, cy: number, r: number, c0: string, a0: number, c1: string, a1: number) {
      c.fillStyle = mkRad(c, cx, cy, 2, cx, cy, r, [
        [0, rgba(c0, a0)],
        [0.42, rgba(c1, a1)],
        [1, rgba(c1, 0)],
      ]);
      c.fillRect(cx - r, cy - r, r * 2, r * 2);
    }
    function st(col: string | CanvasGradient, lw: number) {
      c.strokeStyle = col;
      c.lineWidth = lw;
      c.stroke();
    }
    function ring(x: number, y: number, rx: number, ry: number, col: string, lw: number, a0 = 0, a1 = PI * 2) {
      c.beginPath();
      c.ellipse(x, y, rx, ry, 0, a0, a1);
      st(col, lw);
    }
    function gSeg(x0: number, y0: number, x1: number, y1: number, rgb: string, a: number, lw: number) {
      c.beginPath();
      c.moveTo(x0, y0);
      c.lineTo(x1, y1);
      st(
        mkLin(c, x0, y0, x1, y1, [
          [0, rgba(rgb, 0)],
          [0.68, rgba(rgb, a)],
          [1, rgba('255,255,255', min(1, a * 1.45))],
        ]),
        lw
      );
    }

    c.lineCap = 'round';
    c.lineJoin = 'round';

    for (let idx = stageFx.length - 1; idx >= 0; idx -= 1) {
      const f = stageFx[idx];
      f.life += dt;
      if (f.life >= f.maxLife) {
        stageFx.splice(idx, 1);
        continue;
      }
      const u = f.life / f.maxLife;
      const ax = f.x;
      const pm = STAGE_FX_META[f.kind];
      const c1 = pm[light ? 1 : 2];
      const c2 = pm[light ? 3 : 4];

      if (f.kind === 'waiting' || f.kind === 'tool_web') {
        const isWeb = f.kind === 'tool_web';
        const ox = isWeb ? ax : ax + 8;
        const oy = isWeb ? RIDGE_Y - 38 : RIDGE_Y - 26;
        if (isWeb) {
          for (const m of motes) {
            if (abs(m.x - ox) < 95 && m.y < oy) m.y -= 18 * dt;
          }
        }
        const env = sin(u * PI);
        bloom(ox, isWeb ? oy - 32 : oy, isWeb ? 86 : 54, c2, 0.3 * env, c1, 0.13 * env);
        const stepD = isWeb ? 0.18 : 0.2;
        for (let i = 0; i < 3; i += 1) {
          const lu = (u - i * stepD) / (1 - i * stepD);
          if (lu <= 0 || lu >= 1) continue;
          const ease = 1 - pow(1 - lu, isWeb ? 1.8 : 2.2);
          const r = (isWeb ? 18 : 14) + ease * (isWeb ? 94 : 112);
          const a = isWeb ? sin(lu * PI) : (1 - lu) * min(1, lu * 6);
          const sp = isWeb ? 0.52 + ease * 0.18 : PI * 0.44;
          const a0 = -PI / 2 - sp;
          const a1 = -PI / 2 + sp;
          ring(ox, oy, r, r, rgba(c1, (light ? 0.37 : 0.44) * a), 6.2 * (1 - lu * 0.4), a0, a1);
          ring(ox, oy, r, r, rgba(c2, (light ? 0.84 : 0.94) * a), 1.9, a0 + 0.04, a1 - 0.04);
          if (isWeb) {
            c.fillStyle = rgba('255,255,255', 0.9 * a);
            for (let k = -1; k <= 1; k += 1) {
              const ang = -PI / 2 + k * sp * 0.56 + sin(lu * 6 + i) * 0.08;
              c.fillRect(rn(ox + cos(ang) * r) - 1, rn(oy + sin(ang) * r) - 1, 3, 3);
            }
          }
        }
      } else if (f.kind === 'compacting') {
        const cy = RIDGE_Y - 56;
        if (u < 0.72) {
          const p = u / 0.72;
          const pullR = 144 * (1 - p * p * 0.72);
          const env = min(1, p * 4) * (1 - max(0, (p - 0.85) / 0.15));
          for (const m of motes) {
            const dx = ax - m.x;
            const dy = cy - m.y;
            const d = hypot(dx, dy);
            if (d < 170 && d > 8) {
              const pull = ((1 - d / 170) * 185 * dt) / d;
              m.x += (dx * 0.75 - dy * 0.65) * pull;
              m.y += (dy * 0.75 + dx * 0.65) * pull;
            }
          }
          bloom(ax, cy, 24 + (1 - p) * 44, '255,255,255', 0.52 * p, c2, 0.28 * env);
          for (let a = 0; a < 5; a += 1) {
            const base = (a / 5) * PI * 2 + p * 6.5;
            c.beginPath();
            for (let s = 0; s <= 16; s += 1) {
              const su = s / 16;
              const r = pullR * su;
              const ang = base + su * 2.1;
              if (s === 0) c.moveTo(ax + cos(ang) * r, cy + sin(ang) * r * 0.62);
              else c.lineTo(ax + cos(ang) * r, cy + sin(ang) * r * 0.62);
            }
            st(rgba(a % 2 === 0 ? c1 : c2, (light ? 0.52 : 0.62) * env), 2.5 * (1 - p * 0.35));
          }
        } else {
          if (!f.popped) {
            f.popped = true;
            pushFxSparks(9, ax, cy, 38, 86, ['#67e8f9', '#e9d5ff'], true, 0.38);
          }
          const ru = (u - 0.72) / 0.28;
          const al = 1 - ru;
          const rx = 8 + (1 - pow(1 - ru, 2.6)) * 54;
          bloom(ax, cy, 34 * (1 - ru * 0.4), '255,255,255', 0.9 * al, c2, 0.5 * al);
          ring(ax, cy, rx, rx * 0.65, rgba(c2, 0.78 * al), 2.2 * (1 - ru * 0.6));
        }
      } else if (f.kind === 'eureka') {
        const cy = RIDGE_Y - 56;
        const pop = u < 0.18 ? u / 0.18 : 1;
        const fade = u < 0.24 ? 1 : pow(1 - (u - 0.24) / 0.76, 1.5);
        bloom(ax, cy, 38 * (0.65 + pop * 0.35), c2, 0.72 * fade, c1, 0.28 * fade);
        const rr = 8 + (1 - pow(1 - u, 2.5)) * 66;
        ring(ax, cy, rr, rr, rgba(c1, 0.56 * fade), 1.8 * (1 - u * 0.55));
        const rH = (48 + pop * 34) * (1 - u * 0.32);
        const rV = (30 + pop * 22) * (1 - u * 0.32);
        for (const [lx, ly, w, rot, col] of [
          [rH, rV, 2.3 * fade, 0, rgba(c1, 0.48 * fade)],
          [rH * 0.92, rV * 0.92, fade, 0, rgba('255,255,255', 0.98 * fade)],
          [rV * 0.65, rV * 0.65, 0.85 * fade, PI / 4, rgba(c2, 0.72 * fade)],
        ] as const) {
          c.save();
          c.translate(ax, cy);
          c.rotate(rot);
          c.fillStyle = col;
          c.beginPath();
          c.moveTo(0, -ly);
          c.quadraticCurveTo(w, -w, lx, 0);
          c.quadraticCurveTo(w, w, 0, ly);
          c.quadraticCurveTo(-w, w, -lx, 0);
          c.quadraticCurveTo(-w, -w, 0, -ly);
          c.fill();
          c.restore();
        }
      } else if (f.kind === 'tool_cmd') {
        const oy = RIDGE_Y - 2;
        const ease = 1 - pow(1 - u, 2.7);
        const fade = pow(1 - u, 1.25);
        bloom(ax, oy - 8, 92 * (0.4 + ease * 0.6), c2, 0.54 * fade, c1, 0.26 * fade);
        ring(ax, oy, 20 + ease * 146, 14 + ease * 60, rgba(c1, 0.5 * fade), 7 * (1 - u * 0.6), PI, PI * 2);
        st(rgba(c2, 0.94 * fade), 2 * (1 - u * 0.4));
        if (u > 0.14) {
          const u2 = (u - 0.14) / 0.86;
          const e2 = 1 - pow(1 - u2, 2.2);
          ring(ax, oy, 12 + e2 * 94, 8 + e2 * 36, rgba('253,224,71', 0.6 * (1 - u2)), 1.6, PI, PI * 2);
        }
      } else if (f.kind === 'overclock') {
        const cyan = light ? '2,132,199' : '56,189,248';
        const env = u < 0.18 ? u / 0.18 : pow(1 - (u - 0.18) / 0.82, 1.25);
        for (const [sy, len, off, spd, isWarm] of f.lines ?? []) {
          const sx = ax - 138 - off + u * spd;
          gSeg(sx - len, sy, sx, sy, isWarm ? c2 : cyan, 0.55 * env, isWarm ? 2.2 : 1.5);
        }
        const p0x = max(TOP_BLEED_X + 14, ax - 190);
        const p1x = min(pw - TOP_BLEED_X - 14, ax + 168);
        const hT = min(1, u * 1.35);
        const tT = max(0, hT - 0.34);
        if (hT > tT) {
          let hx = 0;
          let hy = 0;
          let tx = 0;
          let ty = 0;
          c.beginPath();
          for (let i = 0; i <= 12; i += 1) {
            const s = tT + (hT - tT) * (i / 12);
            const iv = 1 - s;
            const px = iv * iv * p0x + 2 * iv * s * (ax - 12) + s * s * p1x;
            const py = RIDGE_Y - (iv * iv * 108 + 2 * iv * s * 96 + s * s * 38);
            if (i === 0) {
              tx = px;
              ty = py;
              c.moveTo(px, py);
            } else {
              c.lineTo(px, py);
            }
            hx = px;
            hy = py;
          }
          st(
            mkLin(c, tx, ty, hx, hy, [
              [0, rgba(c1, 0)],
              [0.65, rgba(c1, 0.72 * env)],
              [1, rgba('255,255,255', 0.98 * env)],
            ]),
            3.2
          );
          bloom(hx, hy, 16, '255,255,255', 0.92 * env, c1, 0.52 * env);
        }
      } else if (f.kind === 'bg_done') {
        const sx = max(TOP_BLEED_X + 18, ax - 236);
        const ex = ax + 8;
        const ey = RIDGE_Y - 36;
        if (u < 0.42) {
          const ease = 1 - pow(1 - u / 0.42, 1.5);
          const tail = max(0, ease - 0.38);
          const hx = sx + (ex - sx) * ease;
          const hy = 12 + (ey - 12) * ease - sin(ease * PI) * 18;
          gSeg(sx + (ex - sx) * tail, 12 + (ey - 12) * tail - sin(tail * PI) * 18, hx, hy, c1, 0.72, 4);
          bloom(hx, hy, 17, '255,255,255', 0.95, c1, 0.52);
        } else {
          if (!f.popped) {
            f.popped = true;
            pushMotesRadial(ex, ey, 140, 16);
            pushFxSparks(11, ex, ey, 36, 98, ['#34d399', '#d1fae5'], true, 0.56);
          }
          const lu = (u - 0.42) / 0.58;
          const fade = pow(1 - lu, 1.3);
          bloom(ex, ey, 60 * (0.45 + (1 - pow(1 - lu, 2.3)) * 0.55), c2, 0.6 * fade, c1, 0.26 * fade);
          for (let k = 0; k < 2; k += 1) {
            const ru = (lu - k * 0.16) / (1 - k * 0.16);
            if (ru <= 0 || ru >= 1) continue;
            const rr = 10 + (1 - pow(1 - ru, 2.2)) * 76;
            ring(ex, ey, rr, rr, rgba(k === 0 ? c1 : c2, 0.7 * (1 - ru)), k === 0 ? 2.4 : 1.4);
          }
        }
      }
    }

    for (let i = fxSparks.length - 1; i >= 0; i -= 1) {
      const sp = fxSparks[i];
      sp.life += dt;
      if (sp.life >= sp.maxLife) {
        fxSparks.splice(i, 1);
        continue;
      }
      sp.x += sp.vx * dt;
      sp.y += sp.vy * dt;
      sp.vy += (sp.star ? 35 : 210) * dt;
      sp.vx *= pow(0.45, dt);
      c.save();
      c.globalAlpha = 1 - sp.life / sp.maxLife;
      if (sp.star) {
        c.fillStyle = sp.col;
        const sx = rn(sp.x);
        const sy = rn(sp.y);
        c.fillRect(sx - 2, sy, 5, 1);
        c.fillRect(sx, sy - 2, 1, 5);
      } else {
        c.beginPath();
        c.moveTo(sp.x, sp.y);
        c.lineTo(sp.x - sp.vx * 0.032, sp.y - sp.vy * 0.032);
        st(sp.col, 1.6);
      }
      c.restore();
    }

    if (lightning) {
      lightning.life += dt;
      if (lightning.life >= lightning.maxLife) {
        lightning = null;
      } else {
        const u = lightning.life / lightning.maxLife;
        const flick = u < 0.25 ? 1 : u < 0.38 ? 0.48 : max(0, 1 - (u - 0.38) / 0.62);
        const boltRgb = light ? '220,38,38' : '251,146,160';
        bloom(
          lightning.x,
          RIDGE_Y - 12,
          min(125, max(48, min(lightning.x - 2, pw - lightning.x - 2))),
          '254,226,226',
          0.36 * flick,
          boltRgb,
          0.22 * flick
        );
        c.beginPath();
        const pts = lightning.pts;
        c.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i += 1) c.lineTo(pts[i][0], pts[i][1]);
        for (const [x1, y1, x2, y2] of lightning.forks) {
          c.moveTo(x1, y1);
          c.lineTo(x2, y2);
        }
        st(rgba(boltRgb, 0.52 * flick), 6.5);
        st(rgba('254,240,138', 0.72 * flick), 2.6);
        st(rgba('255,255,255', 0.98 * flick), 1.2);
      }
    }
    c.restore();
  };

  const drawTopLayer = (dt: number, t: number, petSnap: PetLiveSnapshot | null) => {
    if (!topCtx) return;
    const ctx = topCtx;
    ctx.clearRect(0, 0, pw, ph);
    const light = lightMode;
    const nowPerf = performance.now();
    const snapActors = petSnap && petSnap.active ? petSnap.actors : [];
    const linkedActors =
      ambientConfig.enabled && ambientConfig.petLink ? snapActors : [];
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
    const leadX = snapActors[0] ? snapActors[0].x + trackOffset : pw * 0.5;
    if (activity === 'celebrate' && lastActivity !== 'celebrate') {
      if (ambientConfig.enabled) {
        triggerCelebration(leadX);
        secondBurstAt = nowPerf + 260;
        secondBurstX = leadX + (leadX > pw * 0.5 ? -80 : 80);
      }
      if (ambientConfig.eventFx) triggerSunbeam(leadX);
    } else if (activity === 'error' && lastActivity !== 'error') {
      if (ambientConfig.enabled) {
        errorShiverUntil = nowPerf + 750;
        triggerPuff(12, 1.0, leadX);
      }
      if (ambientConfig.eventFx) triggerLightning(leadX, false);
    } else if (
      activity === 'waiting' &&
      ambientConfig.eventFx &&
      (lastActivity !== 'waiting' || nowPerf - lastWaitingFxMs >= 5_500)
    ) {
      triggerStageFx('waiting', leadX);
    }
    lastActivity = activity;
    if (secondBurstAt > 0 && nowPerf >= secondBurstAt) {
      secondBurstAt = 0;
      if (ambientConfig.enabled) triggerCelebration(secondBurstX);
    }

    // Mirror pet highlights & state-event pulses once per event
    const pulse = petSnap && petSnap.active ? petSnap.pulse : null;
    if (lastPulseSeq === -1) {
      if (petSnap && petSnap.active) lastPulseSeq = pulse?.seq ?? 0;
    } else if (pulse && pulse.seq !== lastPulseSeq) {
      lastPulseSeq = pulse.seq;
      const px = pulse.x + trackOffset;
      if (pulse.kind === 'fail') {
        if (ambientConfig.enabled) {
          errorShiverUntil = nowPerf + 520;
          triggerPuff(8, 0.85, px);
        }
        if (ambientConfig.eventFx) triggerLightning(px, true);
      } else if (pulse.kind && pulse.kind in STAGE_FX_META) {
        if (ambientConfig.eventFx) triggerStageFx(pulse.kind as StageFxKind, px);
      } else if (pulse.level === 2) {
        if (ambientConfig.enabled && ambientConfig.petLink) triggerCelebration(px);
        if (ambientConfig.eventFx) triggerSunbeam(px);
      } else if (ambientConfig.enabled && ambientConfig.petLink) {
        triggerPuff(10, 0.95, px);
      }
    }

    // Smooth turn-duration weather intensity ramp (rises over ~20s while agent works, eases back on idle)
    const isWorking = activity === 'streaming' || activity === 'thinking';
    if (isWorking) {
      localWorkSec = petSnap?.turnElapsedSec ? max(localWorkSec, petSnap.turnElapsedSec) : localWorkSec + dt;
    } else {
      localWorkSec = 0;
    }
    const targetIntensity = isWorking ? min(1, 0.28 + localWorkSec / 20) : 0;
    workIntensity += (targetIntensity - workIntensity) * min(1, dt * (targetIntensity > workIntensity ? 0.9 : 1.8));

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

    const canopyRgb = THEME_CANOPY_RGB[resolvedTheme][light ? 1 : 0];
    // Celebrate: soft feathered radial light rays fanning upward from behind the pets (clipped above RIDGE_Y)
    if (ambientConfig.eventFx && sunbeam && !isAmbientMotionPaused() && pw > 80) {
      sunbeam.life += dt;
      if (sunbeam.life >= sunbeam.maxLife) {
        sunbeam = null;
      } else {
        ctx.save();
        if (typeof ctx.rect === 'function' && typeof ctx.clip === 'function') {
          ctx.beginPath();
          ctx.rect(0, 0, pw, RIDGE_Y);
          ctx.clip();
        }
        const u = sunbeam.life / sunbeam.maxLife;
        const env = u < 0.22 ? u / 0.22 : pow(1 - (u - 0.22) / 0.78, 1.35);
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
          ctx.fillStyle = mkRad(ctx, 0, -ry * 0.12, 4, 0, -ry * 0.12, ry, [
            [0, rgba(sbRgb, sbAlpha)],
            [0.45, rgba(canopyRgb, sbAlpha * 0.42)],
            [1, rgba(sbRgb, 0)],
          ]);
          ctx.fillRect(-ry, -ry * 1.12, ry * 2, ry * 2);
          ctx.restore();
        }
        ctx.restore();
        ctx.restore();
      }
    }

    // Event-FX-only mode: skip all seasonal theme sculptures, motes, and pet props
    if (!ambientConfig.enabled) {
      drawEventFxOverlay(ctx, dt, light);
      return;
    }

    // --- Pet ↔ Environment physics hooks ---
    if (linkedActors.length > 0 && dt > 0) {
      // Winter footprints + movement dust
      if (resolvedTheme === 'winter' && nowPerf - lastFootprintSampleMs > 360) {
        lastFootprintSampleMs = nowPerf;
        for (const a of linkedActors) {
          if (a.y <= 1 && (abs(a.vx) > 4 || rnd() < 0.35)) {
            const ax = a.x + trackOffset;
            footprints.push({ x: ax, depth: 2.5, age: 0 });
            if (abs(a.vx) > 45 && rnd() < 0.4) {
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
            leaf.kickedCooldown = max(0, leaf.kickedCooldown - dt);
            continue;
          }
          for (const a of linkedActors) {
            if (a.y > 4 || abs(a.vx) < 2) continue;
            const ax = a.x + trackOffset;
            if (abs(leaf.x - ax) < 8 && rnd() < 0.35) {
              leaf.kickedCooldown = 4.5;
              puffs.push({
                kind: 'ginkgo',
                x: leaf.x,
                y: RIDGE_Y - 2,
                vx: a.facing * (18 + rnd() * 18),
                vy: -(22 + rnd() * 18),
                r: leaf.scale,
                rot: leaf.rot,
                vrot: (rnd() - 0.5) * 4.5,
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
        } else if (resolvedTheme === 'christmas') {
          triggerPuff(3, 0.48, ax, RIDGE_Y - 2);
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
          const d = hypot(m.x - hunterCanvasX, m.y - (RIDGE_Y - 20));
          if (d < bestDist) {
            bestDist = d;
            bestTarget = { x: m.x - trackOffset, y: max(0, RIDGE_Y - m.y) };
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
      const span = max(80, pw - TOP_BLEED_X * 2);
      const colW = span / cols + 16;
      const prevAlpha = ctx.globalAlpha;
      for (let i = 0; i < cols; i += 1) {
        const f = i / (cols - 1);
        const x = TOP_BLEED_X + f * span;
        const edge = sin(f * PI);
        const wave1 = sin(f * 5.2 + t * 0.45) * 14;
        const wave2 = cos(f * 8.4 - t * 0.35) * 7;
        const topY = RIDGE_Y - 122 + wave1 + wave2;
        const curtainH = (74 + sin(f * 11 + t * 0.7) * 18) * edge * (1 + workIntensity * 0.35);
        const shimmer = 0.55 + 0.45 * sin(f * 17 + t * 0.9);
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
                ictx.fillStyle = mkLin(ictx, ic.x, 0, ic.x, ic.len, [
                  [0, light ? 'rgba(186,220,248,0.88)' : 'rgba(232,244,255,0.84)'],
                  [1, light ? 'rgba(110,168,224,0.18)' : 'rgba(196,224,255,0.16)'],
                ]);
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
          winterSnowGrad = mkLin(ctx, 0, RIDGE_Y - 7, 0, RIDGE_Y + 4, [
            [0, light ? 'rgba(242,249,255,0.98)' : 'rgba(255,255,255,0.98)'],
            [1, light ? 'rgba(168,204,240,0.94)' : 'rgba(206,224,246,0.95)'],
          ]);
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
                if (abs(dx) < 6) {
                  h = max(
                    0.35,
                    h - fp.depth * max(0, 1 - fp.age / 6.0) * (1 - abs(dx) / 6)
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
        const fpCol = max(0, min(snowCornerDrop.length - 1, rn(fp.x - TOP_BLEED_X)));
        const fa = max(0, 1 - fp.age / 6.0) * 0.35;
        ctx.fillStyle = light
          ? `rgba(82,136,196,${fa.toFixed(3)})`
          : `rgba(130,174,224,${fa.toFixed(3)})`;
        ctx.beginPath();
        ctx.ellipse(fp.x, RIDGE_Y + snowCornerDrop[fpCol] - 1.2, 4.2, 1.3, 0, 0, PI * 2);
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
      const mid = `rgba(${rgb}, ${alpha.toFixed(3)})`;
      const g = mkLin(ctx, x0, RIDGE_Y, x1, RIDGE_Y, [
        [0, `rgba(${rgb}, 0)`],
        [stop, mid],
        [1 - stop, mid],
        [1, `rgba(${rgb}, 0)`],
      ]);
      ctx.fillStyle = g;
      ctx.fillRect(x0, RIDGE_Y + yOff, max(10, x1 - x0), h);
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
          ctx.arc(ed.x - r * 0.25, hangY - r * 0.1, max(0.6, r * 0.28), 0, PI * 2);
          ctx.fill();
          if (ed.swelling >= 1) {
            ed.falling = true;
            ed.y = hangY + r;
            ed.vy = 26;
          }
        } else {
          ed.vy += 260 * dt;
          ed.y += ed.vy * dt;
          const dropA = max(0, 1 - (ed.y - RIDGE_Y) / 16);
          ctx.fillStyle = light
            ? `rgba(56,158,218,${(0.55 * dropA).toFixed(3)})`
            : `rgba(214,238,255,${(0.68 * dropA).toFixed(3)})`;
          ctx.beginPath();
          ctx.ellipse(ed.x, ed.y, 1.3, 2.5, 0, 0, PI * 2);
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
        const sw = sin(t * 1.1 + gb.ph) * 2.4;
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
          ctx.arc(tipX, tipY, 1.35, 0, PI * 2);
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
      const span = max(20, x1 - x0);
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
          const ef = sin(((x - x0) / span) * PI);
          const yy = RIDGE_Y - (2.4 + sin(x * 0.032 + t * l.sp + l.off) * l.amp) * ef;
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
        const ef = sin(((x - x0) / span) * PI);
        const yy = RIDGE_Y - (2.6 + sin(x * 0.032 + t) * 2.8) * ef;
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
      ctx.fillStyle = mkRad(ctx, mx, my, 4, mx, my, 40, [
        [0, light ? 'rgba(234,158,28,0.24)' : 'rgba(254,240,138,0.3)'],
        [1, 'rgba(254,240,138,0)'],
      ]);
      fillDot(ctx, mx, my, 40);
      if (sprites.crescentMoon) {
        ctx.drawImage(sprites.crescentMoon, mx - 16, my - 16, 32, 32);
      }
      const cx2 = mx - 14 + sin(t * 0.28) * 14;
      const clRgb = light ? '148,163,184' : '226,232,240';
      ctx.fillStyle = mkLin(ctx, cx2 - 34, my + 10, cx2 + 34, my + 10, [
        [0, `rgba(${clRgb}, 0)`],
        [0.5, `rgba(${clRgb}, 0.22)`],
        [1, `rgba(${clRgb}, 0)`],
      ]);
      ctx.beginPath();
      ctx.ellipse(cx2, my + 10, 34, 4.5, 0, 0, PI * 2);
      ctx.fill();
    }

    // K. LANTERN: Two swaying outer-shoulder micro-lanterns (main pet ground light pool lives on pet canvas)
    if (resolvedTheme === 'lantern') {
      drawMicroLantern(ctx, 18, RIDGE_Y + 1, sin(t * 1.4) * 0.065, sprites.microLantern);
      drawMicroLantern(ctx, pw - 18, RIDGE_Y + 1, sin(t * 1.4 + 1.1) * 0.065, sprites.microLantern);
    }

    // K2. CHRISTMAS: Evergreen pine garland wire + gently pulsing warm fairy lights
    if (resolvedTheme === 'christmas') {
      const x0 = TOP_BLEED_X + 18;
      const x1 = pw - TOP_BLEED_X - 18;
      const span = max(40, x1 - x0);
      const swags = max(3, rn(span / 135));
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
          const pulse = 0.45 + 0.55 * (0.5 + 0.5 * sin(t * 2.1 + bulbIdx * 1.35));
          const cIdx = bulbIdx % bulbColors.length;
          drawGlow(ctx, sprites.christmasLightGlows[cIdx], bx, by, 9, pulse * (light ? 0.45 : 0.72));
          ctx.fillStyle = bulbColors[cIdx];
          ctx.globalAlpha = 0.65 + 0.35 * pulse;
          ctx.beginPath();
          ctx.ellipse(bx, by + 1.2, 1.7, 2.3, 0, 0, PI * 2);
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
        activity === 'waiting' ? 0.24 + 0.14 * sin(t * 3.2) : 0.22 + 0.06 * sin(t * 1.8);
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
        const crestX = max(
          TOP_BLEED_X + 26,
          min(pw - TOP_BLEED_X - 26, TOP_BLEED_X + rim.cx)
        );
        triggerPuff(1, 0.34, crestX, RIDGE_Y - 2);
      }
    }

    // Deep-work rising micro-embers along the ridge when agent intensity builds up
    if (workIntensity > 0.38 && dt > 0 && puffs.length < 30 && nowPerf - lastEmberMs >= 420) {
      lastEmberMs = nowPerf;
      const ex = TOP_BLEED_X + 24 + rnd() * max(60, pw - TOP_BLEED_X * 2 - 48);
      triggerPuff(1, 0.52 + workIntensity * 0.25, ex, RIDGE_Y - 2);
    }

    const tryCatchHeadPetal = (m: LivingMote, idx: number): boolean => {
      for (const a of linkedActors) {
        const ax = a.x + trackOffset + (a.headDx ?? 0);
        const headY = RIDGE_Y - (a.headH ?? (a.id === 0 ? 41 : 33)) - a.y;
        if (nowPerf >= headPetalUntil[a.id] && abs(m.x - ax) < 12 && abs(m.y - headY) < 7) {
          headPetalUntil[a.id] = nowPerf + 5_500;
          syncPetLink();
          motes[idx] = spawnMote(false);
          return true;
        }
      }
      return false;
    };

    // Mote field: cursor wind (harder when it sweeps fast) and brief error shiver (never pulls falling motes toward pets)
    pointerSpeed *= exp(-dt * 4);
    const gust = pointerActive ? min(1.2, 0.4 + pointerSpeed / 700) : 0;
    const shiver = nowPerf < errorShiverUntil;
    const nudgeMote = (m: LivingMote, k: number): number => {
      if (shiver) m.x += sin(t * 55 + m.ph * 7) * 0.9;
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
        m.x += (m.vx + sin(t * 1.1 + m.ph) * 6) * dt * pace;
        m.y += m.vy * dt * pace;
        m.rot += m.vrot * dt;
        nudgeMote(m, 220);
        if (m.x < TOP_BLEED_X - 8) m.x = pw - TOP_BLEED_X + 8;
        if (m.x > pw - TOP_BLEED_X + 8) m.x = TOP_BLEED_X - 8;

        const col = rn(m.x - TOP_BLEED_X);
        if (col > snowInset && col < snowHeight.length - snowInset) {
          const surfaceY = RIDGE_Y + snowCornerDrop[col] - snowHeight[col];
          if (prevY < surfaceY && m.y >= surfaceY) {
            const weight = (m.crystal ? 0.36 : 0.24) * m.scale;
            for (let d = -5; d <= 5; d += 1) {
              const idx = col + d;
              if (idx >= 0 && idx < snowHeight.length) {
                const cap = SNOW_MAX_DEPTH * snowEdgeMask[idx];
                const nextH = min(cap, snowHeight[idx] + weight * exp(-(d * d) / 8));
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
        const bottomFade = m.y > RIDGE_Y + 4 ? max(0, 1 - (m.y - (RIDGE_Y + 4)) / 18) : 1;
        ctx.save();
        ctx.translate(m.x, m.y);
        ctx.globalAlpha = da * min(1, (m.y + 10) / 22) * bottomFade;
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
        // Bounce off main pet's umbrella canopy using live head height & facing offset
        if (linkedActors.length > 0) {
          const lead = linkedActors[0];
          const ux = lead.x + trackOffset + (lead.headDx ?? lead.facing * 3) + lead.facing * 3;
          const uy = RIDGE_Y - (lead.headH ?? 41) - 10 - lead.y;
          if (abs(m.x - ux) < 17 && m.y >= uy - 12 && m.y <= uy + 2) {
            ripples.push({
              x: m.x,
              y: uy - 7,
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
            rnd() < 0.52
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
        m.x += (m.vx + sin(t * 1.2 + m.ph) * 10) * dt * pace;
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
          ctx.scale(max(0.22, abs(cos(m.flip))) * m.scale, m.scale);
          ctx.globalAlpha = da * min(1, (m.y + 12) / 28);
          ctx.drawImage(sprites.sakura[m.shade % sprites.sakura.length], -8, -8, 16, 16);
          ctx.restore();
        }
      } else if (resolvedTheme === 'ginkgo') {
        const sw = sin(t * 1.5 + m.ph);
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
          ctx.scale(max(0.32, abs(cos(m.flip))) * m.scale, m.scale);
          ctx.globalAlpha = da * min(1, (m.y + 12) / 28);
          ctx.drawImage(sprites.ginkgo[m.shade % sprites.ginkgo.length], -9.5, -9.5, 19, 19);
          ctx.restore();
        }
      } else if (resolvedTheme === 'fireflies') {
        m.vx += sin(t * 0.8 + m.ph) * 6 * dt;
        m.vy += cos(t * 0.9 + m.ph * 1.2) * 4.2 * dt;
        if (pointerActive) {
          const dx = pointerLocalX - m.x;
          const dy = pointerLocalY - m.y;
          const d = hypot(dx, dy);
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
          const pd = hypot(m.x - ax, m.y - ay);
          if (pd < 20) {
            m.vx += (m.x >= ax ? 1 : -1) * 42;
            m.vy = min(m.vy, -46);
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
          m.vx = abs(m.vx);
        }
        if (m.x > pw - TOP_BLEED_X - 8) {
          m.x = pw - TOP_BLEED_X - 8;
          m.vx = -abs(m.vx);
        }
        if (m.y < 22) {
          m.y = 22;
          m.vy = abs(m.vy);
        }
        if (m.y > RIDGE_Y - 14) {
          m.y = RIDGE_Y - 14;
          m.vy = -abs(m.vy);
        }
        m.trail.push({ x: m.x, y: m.y });
        if (m.trail.length > 6) m.trail.shift();

        const glow =
          0.25 +
          0.75 *
            pow(
              0.5 + 0.5 * sin(t * (activity === 'thinking' ? 2.6 : 1.5) + m.ph),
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
        m.x += (m.vx + sin(t * 1.1 + m.ph) * 4.5) * dt * pace;
        m.y += m.vy * dt * pace;
        nudgeMote(m, 160);
        if (m.y < 14 || m.x < TOP_BLEED_X || m.x > pw - TOP_BLEED_X) {
          motes[i] = spawnMote(false);
          continue;
        }
        const lifeA = sin(min(1, (RIDGE_Y - m.y) / (RIDGE_Y - 14)) * PI);
        const tw = 0.55 + 0.45 * sin(t * 2.2 + m.ph);
        const a = max(0, min(1, m.alpha * lifeA * tw * da));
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
        const tw = 0.35 + 0.65 * (0.5 + 0.5 * sin(t * 1.8 + m.ph));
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
        const alpha = sin(p * PI);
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
            const xx = m.x + sin(f * 3.6 + t * m.freq + m.ph) * m.amp * f;
            if (k === 0) ctx.moveTo(xx, yy);
            else ctx.lineTo(xx, yy);
          }
          ctx.stroke();
        }
      } else if (resolvedTheme === 'bubbles') {
        m.x += (m.vx + sin(t * 1.2 + m.ph) * 6) * dt * pace;
        m.y += m.vy * dt * pace;
        nudgeMote(m, 0);
        // Pop gently into an iridescent ripple when brushing past a linked desk pet
        let poppedByPet = false;
        for (const a of linkedActors) {
          const ax = a.x + trackOffset + (a.headDx ?? 0) * 0.5;
          const ay = RIDGE_Y - (a.headH ?? 36) * 0.55 - a.y;
          if (abs(m.x - ax) < 15 && abs(m.y - ay) < 15) {
            ripples.push({
              x: m.x,
              y: m.y,
              r: max(2, m.r * 0.7),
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
        if (pointerActive && hypot(m.x - pointerLocalX, m.y - pointerLocalY) < m.r + 7) {
          ripples.push({
            x: m.x,
            y: m.y,
            r: max(2, m.r * 0.7),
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
          const fade = sin(min(1, (RIDGE_Y - m.y) / (RIDGE_Y - 18)) * PI);
          ctx.save();
          ctx.globalAlpha = da * fade;
          ctx.drawImage(sprites.bubble, m.x - m.r, m.y - m.r, m.r * 2, m.r * 2);
          ctx.restore();
        }
      } else if (resolvedTheme === 'christmas') {
        m.x += (m.vx + sin(t * 1.0 + m.ph) * 5) * dt * pace;
        m.y += m.vy * dt * pace;
        m.rot += m.vrot * dt;
        nudgeMote(m, 220);
        if (m.y >= RIDGE_Y - 1) {
          motes[i] = spawnMote(false);
          continue;
        }
        if (m.x < TOP_BLEED_X) m.x = pw - TOP_BLEED_X;
        if (m.x > pw - TOP_BLEED_X) m.x = TOP_BLEED_X;
        const fade = min(1, (m.y + 10) / 22);
        if (m.gold) {
          const tw = 0.55 + 0.45 * sin(t * 2.4 + m.ph);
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
        m.x += (m.vx + sin(t * 1.2 + m.ph) * 5) * dt * pace;
        m.y += m.vy * dt * pace;
        nudgeMote(m, 160);
        if (m.y < 12 || m.x < TOP_BLEED_X || m.x > pw - TOP_BLEED_X) {
          motes[i] = spawnMote(false);
          continue;
        }
        const lifeA = sin(min(1, (RIDGE_Y - m.y) / (RIDGE_Y - 12)) * PI);
        drawGlow(ctx, m.gold ? sprites.lanternGoldGlow : sprites.lanternRedGlow, m.x, m.y, m.r * 3.0, lifeA * da);
      } else if (resolvedTheme === 'osmanthus') {
        m.x += (m.vx + sin(t * 1.2 + m.ph) * 7) * dt * pace;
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
          ctx.globalAlpha = da * min(1, (m.y + 10) / 22);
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
      ctx.ellipse(rp.x, rp.y, curR, curR * 0.34, 0, 0, PI * 2);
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
      const a = max(0, 1 - p.life / p.maxLife);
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
        ctx.arc(p.x, p.y, p.r, 0, PI * 2);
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
          const fade = max(0, 1 - curr.life / 0.36) * (i / wakeTrail.length);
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

    drawEventFxOverlay(ctx, dt, light);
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
        }, max(8, waitMs - 6));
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

    const hasEventFx =
      lightning !== null || sunbeam !== null || stageFx.length > 0 || fxSparks.length > 0;
    const hasInteractiveBurst =
      ripples.length > 0 || wakeTrail.length > 0 || hasEventFx || resolvedTheme === 'rain';
    // Cap ambient cadence to ~24 FPS steady / ~31 FPS burst; event-FX-only mode idles at 5 FPS until a burst fires.
    const minInterval = !ambientConfig.enabled
      ? hasEventFx
        ? 32
        : 200
      : hasInteractiveBurst
        ? 32
        : 42;

    if (lastDrawMs > 0 && nowMs - lastDrawMs + 6 < minInterval) {
      scheduleNextFrame(minInterval - (nowMs - lastDrawMs));
      return;
    }

    const dt =
      lastFrameMs > 0 ? max(0, min(0.06, (nowMs - lastFrameMs) / 1000)) : 0.032;
    lastFrameMs = nowMs;
    lastDrawMs = nowMs;
    const t = nowMs / 1000;

    // 1. Update corner micro-art (~12.5 FPS for twinkle themes, full cadence for rain slides)
    if (ambientConfig.enabled && ambientConfig.corners) {
      const cornerInterval = resolvedTheme === 'rain' ? 32 : 80;
      if (resolvedTheme === 'rain') {
        const dropLimitY = max(52, ch - 6);
        for (const d of glassDrops) {
          if (d.slide > 0) {
            d.slide -= dt;
            d.y += 11 * dt;
            d.trail = min(18, d.trail + 9 * dt);
            if (d.y > dropLimitY) {
              d.y = 8;
              d.x = 12 + rnd() * 116;
              d.trail = 1.5;
              d.slide = 0;
              d.pause = 2.5 + rnd() * 5;
            }
          } else {
            d.pause -= dt;
            if (d.pause <= 0) {
              d.slide = 0.7 + rnd() * 1.1;
              d.pause = 3 + rnd() * 5;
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

    const nextLeft = rn(r.left);
    const nextTop = rn(r.top);
    const nextW = rn(r.width);
    const nextH = rn(r.height);
    const parseCorner = (raw: string | undefined, fallback: number): number => {
      const p = parseFloat(raw || '');
      return Number.isFinite(p) && p >= 0 ? min(28, rn(p)) : fallback;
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
      abs(nextLeft - lastLeft) > 0.5 ||
      abs(nextTop - lastTop) > 0.5 ||
      radiusChanged;
    const widthChanged = abs(nextW - lastW) > 0.5;
    const heightChanged = abs(nextH - lastH) > 0.5;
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
      cw = max(120, nextW);
      ch = max(40, nextH);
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
    if (!ambientConfig.enabled) return;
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
    if (isStale() || !activeRunning || !ambientConfig.enabled) return;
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
    if (isStale() || !activeRunning || !ambientConfig.enabled || e.isComposing) return;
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
    const left = max(8, min(viewW - estW - 8, rn(clientX)));
    const top = max(8, min(viewH - estH - 8, rn(clientY)));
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
    const needPointer = activeRunning && ambientConfig.enabled;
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
        ? pointerSpeed * 0.6 + (hypot(lx - pointerLocalX, ly - pointerLocalY) / sinceMs) * 400
        : 0;
    lastPointerMs = now;
    pointerLocalX = lx;
    pointerLocalY = ly;
    pointerActive = lx >= 0 && lx <= pw && ly >= 0 && ly <= ph;
    if (pointerActive && !isReducedMotion()) {
      const last = wakeTrail[wakeTrail.length - 1];
      if (!last || hypot(lx - last.x, ly - last.y) >= 6) {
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
    cornersWrapEl.style.display = ambientConfig.enabled && ambientConfig.corners ? '' : 'none';

    const topWrap = document.createElement('div');
    topWrap.className = 'agt-amb-top';
    topWrap.setAttribute('aria-hidden', 'true');
    topCanvas = document.createElement('canvas');
    topWrap.appendChild(topCanvas);

    ridgeHitEl = document.createElement('div');
    ridgeHitEl.className = 'agt-amb-ridge-hit';
    ridgeHitEl.setAttribute('data-testid', 'agt-ambient-ridge-hit');
    ridgeHitEl.style.display = ambientConfig.enabled ? '' : 'none';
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
    stageFx.length = 0;
    fxSparks.length = 0;
    secondBurstAt = 0;
    footprints = [];

    syncNativeHolidayAttr();
    syncPetLink(true);
  };

  syncNativeHolidayAttr();
  if (ambientConfig.enabled || ambientConfig.eventFx) {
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
      normalized.hideNativeHoliday === ambientConfig.hideNativeHoliday &&
      normalized.eventFx === ambientConfig.eventFx
    ) {
      return;
    }
    const prevEnabled = ambientConfig.enabled;
    const prevThemeChoice = ambientConfig.theme;
    const prevResolved = resolvedTheme;
    ambientConfig = normalized;
    syncNativeHolidayAttr();

    if (!ambientConfig.enabled && !ambientConfig.eventFx) {
      teardownActive();
      return;
    }
    if (!activeRunning) {
      startActive();
      return;
    }

    if (!ambientConfig.eventFx) {
      lightning = null;
      sunbeam = null;
      stageFx.length = 0;
      fxSparks.length = 0;
      secondBurstAt = 0;
    }

    if (cornersWrapEl) {
      cornersWrapEl.style.display = ambientConfig.enabled && ambientConfig.corners ? '' : 'none';
    }
    if (ridgeHitEl) {
      ridgeHitEl.style.display = ambientConfig.enabled ? '' : 'none';
    }
    syncPointerMoveBinding();

    const nextResolved = resolveAmbientTheme(ambientConfig.theme);
    if (
      ambientConfig.enabled !== prevEnabled ||
      (ambientConfig.enabled && (nextResolved !== prevResolved || ambientConfig.theme !== prevThemeChoice))
    ) {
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
