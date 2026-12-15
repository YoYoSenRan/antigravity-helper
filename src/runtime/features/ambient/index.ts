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
  winter: ['110,192,255', '56,142,228'],
  sakura: ['255,134,196', '224,78,148'],
  ginkgo: ['255,198,64', '214,138,24'],
  fireflies: ['172,242,92', '52,188,108'],
  christmas: ['255,96,104', '58,214,126'],
  lantern: ['255,168,68', '238,76,58'],
  hearth: ['255,148,62', '232,84,28'],
  jellyfish: ['214,134,255', '72,218,242'],
  osmanthus: ['255,210,82', '218,148,28'],
  fireworks: ['255,112,148', '255,218,86'],
  dragonboat: ['74,234,142', '34,168,96'],
  valentine: ['255,104,152', '220,48,96'],
  halloween: ['196,126,255', '255,138,42'],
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
  rose: HTMLCanvasElement[];
  bamboo: HTMLCanvasElement[];
  snowCrystal: HTMLCanvasElement | null;
  osmanthus: HTMLCanvasElement | null;
  crescentMoon: HTMLCanvasElement | null;
  fireflyWarmGlow: HTMLCanvasElement | null;
  fireflyCoolGlow: HTMLCanvasElement | null;
  lanternGoldGlow: HTMLCanvasElement | null;
  lanternRedGlow: HTMLCanvasElement | null;
  microLantern: HTMLCanvasElement | null;
  christmasLightGlows: Array<HTMLCanvasElement | null>;
  hearthGlow: HTMLCanvasElement | null;
  jellyGlows: Array<HTMLCanvasElement | null>;
  halloweenGlows: Array<HTMLCanvasElement | null>;
  fireworkGlows: Array<HTMLCanvasElement | null>;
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
  const tw = max(1, rn(w * dpr));
  const th = max(1, rn(h * dpr));
  if (canvas.width !== tw || canvas.height !== th) {
    canvas.width = tw;
    canvas.height = th;
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
  }
  const ctx = canvas.getContext('2d');
  if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

function releaseCanvas(c: HTMLCanvasElement | null | undefined): void {
  if (c) c.width = c.height = 0;
}
const EMPTY_F32 = new Float32Array(0);

function matchesAnySelector(el: Element | null, selectors: readonly string[]): boolean {
  if (!el) return false;
  for (const sel of selectors) {
    if (el.closest(sel)) return true;
  }
  return false;
}

const CORNER_PALETTES: Readonly<
  Record<AmbientThemeId, readonly [string, string, string, string, string, string]>
> = {
  winter: ['56,148,228', '38,132,216', '30,104,186', '132,204,255', '214,242,255', '234,248,255'],
  sakura: ['236,72,153', '219,39,119', '190,24,93', '255,142,204', '255,204,232', '255,224,242'],
  ginkgo: ['228,142,16', '214,124,10', '186,96,6', '255,196,42', '255,228,74', '254,240,118'],
  fireflies: ['16,176,112', '12,152,92', '224,162,18', '110,245,168', '163,248,142', '254,236,74'],
  christmas: ['224,42,54', '22,156,78', '224,158,16', '255,96,108', '74,238,136', '254,232,74'],
  lantern: ['232,48,38', '228,144,16', '214,56,36', '255,134,58', '255,226,68', '255,102,94'],
  hearth: ['218,78,24', '236,128,28', '186,58,18', '255,132,52', '255,198,86', '255,236,146'],
  jellyfish: ['108,76,226', '202,64,186', '16,162,186', '178,138,255', '255,136,232', '92,242,255'],
  osmanthus: ['224,142,14', '242,168,22', '190,104,10', '255,210,68', '255,240,128', '254,228,74'],
  fireworks: ['228,48,96', '226,156,18', '148,72,226', '255,96,138', '255,228,68', '202,134,255'],
  dragonboat: ['24,156,86', '48,182,102', '204,148,18', '68,238,136', '158,252,196', '254,230,74'],
  valentine: ['214,38,88', '236,84,132', '176,24,68', '255,98,164', '255,176,210', '255,222,238'],
  halloween: ['132,68,214', '228,112,22', '98,48,168', '204,132,255', '255,148,54', '254,230,74'],
};

const CORNER_PTS: Readonly<Record<string, ReadonlyArray<readonly [number, number, number]>>> = {
  winter: [[18, 14, 1.45], [44, 11, 1.15], [26, 36, 1.25], [68, 18, 1.35], [15, 52, 1.1], [50, 34, 1.1]],
  ginkgo: [[38, 12, 1.25], [78, 22, 1.15], [30, 44, 1.1], [60, 34, 1.05]],
  xmas: [[28, 10, 1.3], [46, 23, 1.6], [64, 12, 1.3], [82, 25, 1.6], [100, 14, 1.3], [118, 27, 1.5]],
  lantern: [[24, 12, 1.2], [52, 14, 1.35], [82, 11, 1.1], [16, 40, 1.25], [42, 34, 1.15], [66, 26, 1.05]],
  osmanthus: [[34, 14, 1.2], [64, 26, 1.3], [42, 42, 1.15]],
  fireflies: [[16, 18, 1.7], [38, 14, 1.5], [56, 26, 1.6], [28, 38, 1.35], [74, 16, 1.5], [18, 48, 1.35]],
  fireworks: [[22, 16, 1.45], [52, 14, 1.3], [82, 22, 1.4], [26, 42, 1.25], [62, 34, 1.5], [40, 24, 1.15]],
  halloween: [[24, 16, 1.3], [58, 12, 1.2], [42, 34, 1.35], [78, 26, 1.15], [18, 46, 1.25]],
  dragonboat: [[28, 18, 1.2], [56, 22, 1.3], [76, 30, 1.15], [34, 42, 1.25]],
  valentine: [[24, 14, 1.4], [56, 18, 1.3], [34, 38, 1.35], [76, 28, 1.2], [18, 48, 1.15]],
  hearth: [[20, 14, 1.25], [48, 12, 1.35], [32, 30, 1.2], [68, 20, 1.3], [18, 42, 1.15]],
  jellyfish: [[22, 18, 1.35], [54, 14, 1.25], [38, 36, 1.4], [74, 24, 1.2], [20, 48, 1.3]],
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
  const d = r * 2.2;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x, y - d);
  ctx.quadraticCurveTo(x, y, x + d, y);
  ctx.quadraticCurveTo(x, y, x, y + d);
  ctx.quadraticCurveTo(x, y, x - d, y);
  ctx.quadraticCurveTo(x, y, x, y - d);
  ctx.fill();
}

function drawMiniHeart(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  sz: number,
  color: string
): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, sz * 0.65);
  ctx.bezierCurveTo(-sz * 1.1, -sz * 0.1, -sz * 0.95, -sz * 0.95, 0, -sz * 0.35);
  ctx.bezierCurveTo(sz * 0.95, -sz * 0.95, sz * 1.1, -sz * 0.1, 0, sz * 0.65);
  ctx.fill();
  ctx.restore();
}

function drawMiniBat(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  sz: number,
  flap: number,
  color: string
): void {
  const wy = flap * sz * 0.42;
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, -sz * 0.12);
  ctx.quadraticCurveTo(-sz * 0.45, -sz * 0.55 + wy, -sz, -sz * 0.08 + wy);
  ctx.quadraticCurveTo(-sz * 0.62, sz * 0.12 + wy * 0.4, -sz * 0.35, sz * 0.25);
  ctx.lineTo(0, sz * 0.08);
  ctx.lineTo(sz * 0.35, sz * 0.25);
  ctx.quadraticCurveTo(sz * 0.62, sz * 0.12 + wy * 0.4, sz, -sz * 0.08 + wy);
  ctx.quadraticCurveTo(sz * 0.45, -sz * 0.55 + wy, 0, -sz * 0.12);
  ctx.fill();
  ctx.restore();
}

function drawMiniJellyfish(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  sz: number,
  ph: number,
  t: number,
  glowSpr: HTMLCanvasElement | null | undefined,
  domeRgb: string,
  rimRgb: string,
  alpha: number
): void {
  const pulse = sin(t * 2.2 + ph);
  const rx = sz * (1.0 - pulse * 0.14);
  const ry = sz * (0.76 + pulse * 0.12);
  drawGlow(ctx, glowSpr, x, y, sz * 2.4, alpha * (0.45 + 0.2 * pulse));
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = rgba(domeRgb, alpha * 0.42);
  ctx.strokeStyle = rgba(rimRgb, alpha * 0.85);
  ctx.lineWidth = max(0.7, sz * 0.11);
  ctx.beginPath();
  ctx.ellipse(0, 0, rx, ry, 0, PI, PI * 2);
  ctx.quadraticCurveTo(rx * 0.45, ry * 0.28, 0, ry * 0.12);
  ctx.quadraticCurveTo(-rx * 0.45, ry * 0.28, -rx, 0);
  ctx.fill();
  ctx.stroke();
  ctx.strokeStyle = rgba('255,255,255', alpha * 0.62);
  ctx.lineWidth = max(0.55, sz * 0.08);
  ctx.beginPath();
  ctx.arc(0, -ry * 0.08, rx * 0.64, PI * 1.18, PI * 1.56);
  ctx.stroke();
  ctx.strokeStyle = rgba(rimRgb, alpha * 0.56);
  ctx.lineWidth = max(0.55, sz * 0.085);
  ctx.lineCap = 'round';
  for (let k = -1; k <= 1; k += 1) {
    const tx0 = k * rx * 0.46;
    const sw = sin(t * 3.1 + ph + k * 1.1) * sz * 0.36;
    const len = sz * (k === 0 ? 1.55 : 1.25);
    ctx.beginPath();
    ctx.moveTo(tx0, ry * 0.12);
    ctx.quadraticCurveTo(tx0 + sw, ry * 0.12 + len * 0.52, tx0 - sw * 0.65, ry * 0.12 + len);
    ctx.stroke();
  }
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
  let cornerTRStaticCanvas: HTMLCanvasElement | null = null;
  let cornerBLStaticCanvas: HTMLCanvasElement | null = null;
  let cornerStaticCacheKey = '';
  let horizonFadeCacheKey = '';
  let horizonFadeGrad: CanvasGradient | null = null;
  let topCanvasHasContent = false;
  let snowWorkHeight = EMPTY_F32;
  let lastSyncedPetLinkSig = '';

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

  let snowHeight = EMPTY_F32;
  let snowCornerDrop = EMPTY_F32;
  let snowEdgeMask = EMPTY_F32;
  let snowInset = 8;
  let icicles: Icicle[] = [];
  let footprints: SnowFootprint[] = [];
  let leafBed: RestingLeaf[] = [];
  let petalBed: RestingPetal[] = [];
  let grassBlades: GrassBlade[] = [];
  let motes: LivingMote[] = [];
  let puffs: PuffParticle[] = [];
  let ripples: WaterRipple[] = [];
  let frostSpecksCache: FrostSpeck[] = [];
  let sprites: SpriteBank = {
    sakura: [], ginkgo: [], rose: [], bamboo: [],
    snowCrystal: null, osmanthus: null, crescentMoon: null,
    fireflyWarmGlow: null, fireflyCoolGlow: null,
    lanternGoldGlow: null, lanternRedGlow: null, microLantern: null,
    christmasLightGlows: [], hearthGlow: null, jellyGlows: [],
    halloweenGlows: [], fireworkGlows: [],
  };

  const hasEventFxActive = () =>
    lightning !== null || sunbeam !== null || stageFx.length > 0 || fxSparks.length > 0;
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
      if (lastSyncedPetLinkSig !== 'null') {
        lastSyncedPetLinkSig = 'null';
        petBridge.setAmbientLink(null);
      }
      return;
    }
    const ft = resolvedTheme === 'fireflies' ? lastFireflyTarget : null;
    const bt = resolvedTheme === 'jellyfish' ? lastBubbleTarget : null;
    const nextSig = `${resolvedTheme}|${headPetalUntil[0]},${headPetalUntil[1]},${headPetalUntil[2]}|${ft ? `${rn(ft.x * 0.5)},${rn(ft.y * 0.5)}` : ''}|${bt ? `${rn(bt.x * 0.5)},${rn(bt.y * 0.5)}` : ''}|${lastPoke ? `${lastPoke.at}:${lastPoke.big ? 1 : 0}` : ''}`;
    if (nextSig === lastSyncedPetLinkSig) return;
    lastSyncedPetLinkSig = nextSig;
    petBridge.setAmbientLink({
      theme: resolvedTheme,
      headPetalUntil: [headPetalUntil[0], headPetalUntil[1], headPetalUntil[2]],
      fireflyTarget: ft,
      bubbleTarget: bt,
      poke: lastPoke,
    });
  };

  const releaseAllSprites = () => {
    for (const [k, v] of Object.entries(sprites)) {
      if (Array.isArray(v)) {
        v.forEach(releaseCanvas);
        (sprites as unknown as Record<string, unknown>)[k] = [];
      } else {
        releaseCanvas(v);
        (sprites as unknown as Record<string, unknown>)[k] = null;
      }
    }
  };

  const releaseCornerStatics = () => {
    releaseCanvas(cornerTRStaticCanvas);
    releaseCanvas(cornerBLStaticCanvas);
    cornerTRStaticCanvas = cornerBLStaticCanvas = null;
    cornerStaticCacheKey = '';
  };

  const clearSculptureData = () => {
    snowHeight = snowCornerDrop = snowEdgeMask = snowWorkHeight = EMPTY_F32;
    icicles = [];
    leafBed = [];
    petalBed = [];
    grassBlades = [];
    releaseCanvas(ginkgoBedCanvas);
    releaseCanvas(winterIcicleCanvas);
    ginkgoBedCanvas = winterIcicleCanvas = null;
    ginkgoBedCacheKey = winterIcicleCacheKey = '';
  };

  const buildSprites = () => {
    const light = lightMode;
    accentRgb = readAccentRgbTriplet(light);
    releaseAllSprites();
    ginkgoBedCacheKey = '';
    winterIcicleCacheKey = '';
    cornerStaticCacheKey = '';
    horizonFadeCacheKey = '';
    horizonFadeGrad = null;
    if (!ambientConfig.enabled) {
      frostSpecksCache = [];
      return;
    }

    const theme = resolvedTheme;
    const mkGlow = (size: number, rgb: string, a0: number, m: number, a1: number): HTMLCanvasElement | null => {
      try {
        const c = document.createElement('canvas');
        c.width = c.height = size;
        const gctx = c.getContext('2d');
        if (!gctx) return null;
        const half = size / 2;
        const rg = gctx.createRadialGradient(half, half, 0, half, half, half);
        rg.addColorStop(0, `rgba(${rgb}, ${a0})`);
        rg.addColorStop(m, `rgba(${rgb}, ${a1})`);
        rg.addColorStop(1, `rgba(${rgb}, 0)`);
        gctx.fillStyle = rg;
        gctx.fillRect(0, 0, size, size);
        return c;
      } catch {
        return null;
      }
    };

    if (theme === 'sakura') {
      const sakPal: ReadonlyArray<readonly [string, string, string]> = light
        ? [
            ['#fbcfe8', '#ec4899', '#9d174d'],
            ['#fce7f3', '#f472b6', '#be185d'],
            ['#fde2f3', '#db2777', '#831843'],
          ]
        : [
            ['#fff0f7', '#ff8ac8', '#e11d74'],
            ['#ffe4f3', '#ff69b4', '#db2777'],
            ['#ffffff', '#ffb3dc', '#f472b6'],
          ];
      sprites.sakura = sakPal.map(([c0, c1, vein]) =>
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
    }

    if (theme === 'ginkgo') {
      const ginkPal: ReadonlyArray<readonly [string, string, string]> = light
        ? [
            ['#fde047', '#eab308', '#854d0e'],
            ['#facc15', '#d97706', '#78350f'],
            ['#fef08a', '#f59e0b', '#92400e'],
          ]
        : [
            ['#fef9c3', '#facc15', '#a16207'],
            ['#fef08a', '#f59e0b', '#92400e'],
            ['#fffbeb', '#fbbf24', '#b45309'],
          ];
      sprites.ginkgo = ginkPal.map(([c0, c1, vein]) =>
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
    }

    if (theme === 'winter' || theme === 'christmas') {
      const snowCol = light ? '#3b82f6' : '#e0f2fe';
      sprites.snowCrystal = makeOffscreen(24, (ctx, s) => {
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
    }

    if (theme === 'osmanthus') {
      sprites.osmanthus = makeOffscreen(20, (ctx, s) => {
        ctx.translate(s / 2, s / 2);
        ctx.fillStyle = light ? '#eab308' : '#fde047';
        for (let i = 0; i < 4; i += 1) {
          ctx.save();
          ctx.rotate((i * PI) / 2);
          ctx.beginPath();
          ctx.ellipse(0, -3.4, 2.2, 3.2, 0, 0, PI * 2);
          ctx.fill();
          ctx.restore();
        }
        ctx.fillStyle = light ? '#f59e0b' : '#ffffff';
        ctx.beginPath();
        ctx.arc(0, 0, 1.3, 0, PI * 2);
        ctx.fill();
      });
      sprites.crescentMoon = makeOffscreen(32, (ctx, s) => {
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
    }

    if (theme === 'fireflies') {
      sprites.fireflyWarmGlow = mkGlow(64, light ? '234,158,12' : '254,236,68', 0.94, 0.38, 0.4);
      sprites.fireflyCoolGlow = mkGlow(64, light ? '16,185,129' : '163,248,62', 0.94, 0.38, 0.4);
    }

    if (theme === 'lantern') {
      sprites.lanternGoldGlow = mkGlow(48, light ? '234,138,10' : '254,228,68', 0.92, 0.42, 0.36);
      sprites.lanternRedGlow = mkGlow(48, light ? '225,38,38' : '255,108,64', 0.92, 0.42, 0.36);
      sprites.microLantern = (() => {
        try {
          return makeOffscreen(44, (ctx) => {
            ctx.translate(22, 6);
            ctx.fillStyle = mkRad(ctx, 0, 12, 1, 0, 12, 20, [
              [0, light ? 'rgba(234,88,12,0.34)' : 'rgba(255,134,54,0.52)'],
              [1, 'rgba(255,134,54,0)'],
            ]);
            ctx.beginPath();
            ctx.arc(0, 12, 20, 0, PI * 2);
            ctx.fill();

            ctx.strokeStyle = light ? '#b45309' : '#fde047';
            ctx.lineWidth = 0.85;
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(0, 5);
            ctx.stroke();

            ctx.fillStyle = light ? '#d97706' : '#fde047';
            ctx.fillRect(-3.4, 4.5, 6.8, 1.7);
            ctx.fillRect(-2.8, 15.8, 5.6, 1.5);

            ctx.fillStyle = mkRad(ctx, 0, 10.5, 0.8, 0, 10.5, 6.8, [
              [0, '#fef9c3'],
              [0.42, '#fb923c'],
              [1, '#dc2626'],
            ]);
            ctx.beginPath();
            ctx.ellipse(0, 10.8, 5.8, 5.4, 0, 0, PI * 2);
            ctx.fill();

            ctx.strokeStyle = 'rgba(254,240,138,0.68)';
            ctx.lineWidth = 0.7;
            ctx.beginPath();
            ctx.ellipse(0, 10.8, 2.6, 5.2, 0, 0, PI * 2);
            ctx.stroke();
          });
        } catch {
          return null;
        }
      })();
    }

    if (theme === 'christmas') {
      sprites.christmasLightGlows = (
        light
          ? ['235,38,52', '234,148,12', '22,184,84', '37,118,246']
          : ['255,78,96', '254,230,68', '64,242,138', '96,192,255']
      ).map((rgb) => mkGlow(44, rgb, 0.96, 0.45, 0.42));
    }

    if (theme === 'valentine') {
      const rosePal: ReadonlyArray<readonly [string, string]> = light
        ? [['#ff3b6b', '#be123c'], ['#fb7185', '#9f1239']]
        : [['#ff9ebb', '#ff2e63'], ['#ff6fa5', '#e11d48']];
      sprites.rose = rosePal.map(([c0, c1]) =>
        makeOffscreen(24, (ctx, s) => {
          ctx.translate(s / 2, s / 2);
          const g = mkRad(ctx, -1.5, -2.5, 0.6, 0, 0, 8.8, [[0, c0], [1, c1]]);
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.moveTo(0, 6.4);
          ctx.bezierCurveTo(-7.6, 2.2, -8.0, -6.0, -1.8, -6.4);
          ctx.quadraticCurveTo(0, -4.5, 1.8, -6.4);
          ctx.bezierCurveTo(8.0, -6.0, 7.6, 2.2, 0, 6.4);
          ctx.fill();
          ctx.strokeStyle = 'rgba(255,255,255,0.45)';
          ctx.lineWidth = 0.7;
          ctx.beginPath();
          ctx.arc(-1.8, -2.5, 2.5, PI * 1.1, PI * 1.7);
          ctx.stroke();
        })
      );
    }

    if (theme === 'dragonboat') {
      const bambooPal: ReadonlyArray<readonly [string, string, string]> = light
        ? [['#22c55e', '#15803d', '#bbf7d0'], ['#4ade80', '#166534', '#dcfce7']]
        : [['#6ee7b7', '#16a34a', '#ecfdf5'], ['#4ade80', '#15803d', '#dcfce7']];
      sprites.bamboo = bambooPal.map(([c0, c1, vein]) =>
        makeOffscreen(28, (ctx, s) => {
          ctx.translate(s / 2, s / 2);
          const g = mkLin(ctx, -12, 0, 12, 0, [[0, c1], [0.5, c0], [1, c1]]);
          ctx.fillStyle = g;
          ctx.beginPath();
          ctx.moveTo(-12, 0);
          ctx.quadraticCurveTo(-2, -5.6, 12, 0);
          ctx.quadraticCurveTo(-2, 5.6, -12, 0);
          ctx.fill();
          ctx.strokeStyle = vein;
          ctx.lineWidth = 0.75;
          ctx.beginPath();
          ctx.moveTo(-10, 0);
          ctx.lineTo(10, 0);
          ctx.stroke();
        })
      );
    }

    if (theme === 'hearth') {
      sprites.hearthGlow = mkGlow(56, light ? '234,94,18' : '255,146,48', 0.96, 0.42, 0.46);
    }

    if (theme === 'jellyfish') {
      sprites.jellyGlows = (light ? ['124,84,242', '214,62,196'] : ['192,132,252', '72,238,255']).map(
        (rgb) => mkGlow(64, rgb, 0.88, 0.42, 0.36)
      );
    }

    if (theme === 'halloween') {
      sprites.halloweenGlows = (
        light ? ['234,118,18', '138,68,218'] : ['255,144,44', '208,132,255']
      ).map((rgb) => mkGlow(56, rgb, 0.94, 0.44, 0.38));
    }

    if (theme === 'fireworks' || theme === 'valentine') {
      sprites.fireworkGlows = (
        light
          ? ['236,48,104', '234,158,16', '152,72,234', '14,165,233']
          : ['255,82,142', '254,232,68', '204,132,255', '64,224,255']
      ).map((rgb) => mkGlow(48, rgb, 0.96, 0.42, 0.4));
    }

    if (theme === 'winter') {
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
    } else {
      frostSpecksCache = [];
    }
  };

  const initSculptures = () => {
    const rand = mulberry32(99);
    const theme = resolvedTheme;
    clearSculptureData();
    footprints = [];
    snowPathDirty = true;
    winterSnowPath = null;
    if (!ambientConfig.enabled) return;

    if (theme === 'winter') {
      const snowSpan = max(2, cw);
      snowHeight = new Float32Array(snowSpan);
      snowCornerDrop = new Float32Array(snowSpan);
      snowEdgeMask = new Float32Array(snowSpan);
      snowWorkHeight = new Float32Array(snowSpan);
      const rWrap = max(12, min(26, lastRadius));
      snowInset = min(14, max(6, rn(rWrap * 0.42)));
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
      const iciclePad = TOP_BLEED_X + rWrap + 6;
      for (let x = iciclePad; x < pw - iciclePad; x += 64 + rn(rand() * 48)) {
        icicles.push({ x, w: 2.8 + rand() * 2.0, len: 5 + rand() * 6.5 });
      }
    } else if (theme === 'ginkgo') {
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
    } else if (theme === 'sakura' || theme === 'osmanthus') {
      for (let i = 0; i < 12; i += 1) {
        petalBed.push({
          x: TOP_BLEED_X + 20 + rand() * max(80, pw - TOP_BLEED_X * 2 - 40),
          y: RIDGE_Y - 0.5 + (rand() - 0.5) * 1.8,
          scale: 0.62 + rand() * 0.3,
          rot: (rand() - 0.5) * 1.6,
          shade: floor(rand() * 3),
        });
      }
    } else if (theme === 'fireflies') {
      for (let x = TOP_BLEED_X + 16; x < pw - TOP_BLEED_X - 16; x += 10 + rn(rand() * 14)) {
        grassBlades.push({
          x,
          h: 7 + rand() * 14,
          lean: (rand() - 0.5) * 8,
          ph: rand() * PI * 2,
          hasDew: rand() < 0.28,
        });
      }
    }
  };

  const spawnMote = (randomY = false, hero = false): LivingMote => {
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
      case 'sakura':
        return {
          ...base,
          y: randomY ? rnd() * RIDGE_Y : -10,
          vx: (8 + rnd() * 8) * ds,
          vy: (10 + rnd() * 10) * ds,
          scale: (0.78 + rnd() * 0.42) * ds,
          vrot: (rnd() - 0.5) * 1.6,
          vflip: 1.4 + rnd() * 1.6,
        };
      case 'ginkgo':
        return {
          ...base,
          y: randomY ? rnd() * RIDGE_Y : -12,
          vx: (4 + rnd() * 6) * ds,
          vy: (10 + rnd() * 9) * ds,
          scale: (0.78 + rnd() * 0.38) * ds,
          vflip: 1.1 + rnd() * 1.3,
        };
      case 'fireflies':
        return {
          ...base,
          y: 26 + rnd() * (RIDGE_Y - 36),
          vx: (rnd() - 0.5) * 11,
          vy: (rnd() - 0.5) * 6,
          r: (1.85 + rnd() * 1.35) * ds,
          warm: rnd() < 0.45,
        };
      case 'lantern':
        return {
          ...base,
          y: randomY ? 18 + rnd() * (RIDGE_Y - 20) : RIDGE_Y,
          vx: (rnd() - 0.5) * 7,
          vy: -(8 + rnd() * 12) * ds,
          r: (1.35 + rnd() * 1.65) * ds,
          gold: rnd() < 0.72,
        };
      case 'christmas':
        return {
          ...base,
          vx: (rnd() - 0.5) * 7,
          vy: (9 + rnd() * 11) * ds,
          scale: (0.52 + rnd() * 0.55) * ds,
          vrot: (rnd() - 0.5) * 1.0,
          crystal: depth === 1 && rnd() < 0.48,
          gold: rnd() < 0.52,
          r: (1.2 + rnd() * 1.3) * ds,
        };
      case 'osmanthus':
        return {
          ...base,
          y: randomY ? rnd() * RIDGE_Y : -8,
          vx: (7 + rnd() * 7) * ds,
          vy: (9 + rnd() * 8) * ds,
          scale: (0.72 + rnd() * 0.38) * ds,
          vrot: (rnd() - 0.5) * 1.6,
        };
      case 'hearth':
        return {
          ...base,
          y: randomY ? 26 + rnd() * (RIDGE_Y - 28) : RIDGE_Y - 1,
          vx: (rnd() - 0.5) * 10,
          vy: -(18 + rnd() * 20) * ds,
          r: (1.3 + rnd() * 1.6) * ds,
          warm: rnd() < 0.65,
        };
      case 'jellyfish':
        return hero
          ? {
              ...base,
              x: TOP_BLEED_X + 44 + rnd() * max(60, pw - TOP_BLEED_X * 2 - 88),
              y: randomY ? 34 + rnd() * (RIDGE_Y - 66) : RIDGE_Y - 20,
              vx: (rnd() - 0.5) * 9,
              vy: -(6.5 + rnd() * 5.5),
              r: 7.4 + rnd() * 3.4,
              depth: 1,
              sparkle: true,
              shade: floor(rnd() * 2),
            }
          : {
              ...base,
              y: randomY ? 20 + rnd() * (RIDGE_Y - 26) : RIDGE_Y - 4,
              vx: (rnd() - 0.5) * 6,
              vy: -(6 + rnd() * 8) * ds,
              r: (1.2 + rnd() * 1.45) * ds,
              shade: floor(rnd() * 2),
            };
      case 'fireworks':
        return hero
          ? {
              ...base,
              x: TOP_BLEED_X + 56 + rnd() * max(80, pw - TOP_BLEED_X * 2 - 112),
              y: 34 + rnd() * 56,
              vx: 0,
              vy: 0,
              r: 24 + rnd() * 16,
              depth: 1,
              sparkle: true,
              age: randomY ? rnd() * 3.4 : 0,
              maxAge: 2.6 + rnd() * 1.3,
              shade: floor(rnd() * 4),
            }
          : {
              ...base,
              y: randomY ? 16 + rnd() * (RIDGE_Y - 22) : RIDGE_Y - 2,
              vx: (rnd() - 0.5) * 7,
              vy: -(7 + rnd() * 10) * ds,
              r: (1.15 + rnd() * 1.45) * ds,
              shade: floor(rnd() * 4),
            };
      case 'dragonboat':
        return {
          ...base,
          y: randomY ? rnd() * RIDGE_Y : -10,
          vx: (7 + rnd() * 8) * ds,
          vy: (9 + rnd() * 8) * ds,
          scale: (0.76 + rnd() * 0.4) * ds,
          vrot: (rnd() - 0.5) * 1.4,
          vflip: 1.1 + rnd() * 1.2,
          sparkle: hero,
        };
      case 'valentine':
        return hero
          ? {
              ...base,
              y: randomY ? 26 + rnd() * (RIDGE_Y - 34) : RIDGE_Y - 4,
              vx: (rnd() - 0.5) * 7,
              vy: -(9 + rnd() * 8),
              r: 3.8 + rnd() * 1.6,
              depth: 1,
              sparkle: true,
            }
          : {
              ...base,
              y: randomY ? rnd() * RIDGE_Y : -10,
              vx: (6 + rnd() * 7) * ds,
              vy: (9 + rnd() * 8) * ds,
              scale: (0.74 + rnd() * 0.4) * ds,
              vrot: (rnd() - 0.5) * 1.5,
              vflip: 1.2 + rnd() * 1.4,
              shade: floor(rnd() * 2),
            };
      case 'halloween':
        return {
          ...base,
          y: randomY ? 22 + rnd() * (RIDGE_Y - 28) : RIDGE_Y - 2,
          vx: (rnd() - 0.5) * 8,
          vy: -(7 + rnd() * 10) * ds,
          r: (1.45 + rnd() * 1.55) * ds,
          warm: rnd() < 0.52,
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

    const tuple = CORNER_PALETTES[resolvedTheme];
    const off = light ? 0 : 3;
    const palH = tuple[off];
    const palR = tuple[off + 1];
    const palD = tuple[off + 2];

    if (drawStatic) {
      ctx.fillStyle = mkRad(ctx, 0, 0, 0, 0, 0, radius, [
        [0, rgba(palH, 0.28)],
        [0.48, rgba(palH, 0.11)],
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
          ctx.globalAlpha = min(0.56, (1 - (sp.d * scale) / radius) * sp.a * 1.45);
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
        drawCornerTwinkles(ctx, CORNER_PTS.winter, t + phaseOff, scale, palR, 0.92, 1.7, true);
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
          ctx.fillStyle = rgba(palH, 0.42);
          fillDot(ctx, bx, by, br * 1.24);
          ctx.fillStyle = rgba(palD, 0.78);
          for (let k = 0; k < 5; k += 1) {
            const a = (k / 5) * PI * 2 + 0.15;
            ctx.beginPath();
            ctx.ellipse(
              bx + cos(a) * br * 0.52,
              by + sin(a) * br * 0.52,
              br * 0.56,
              br * 0.36,
              a,
              0,
              PI * 2
            );
            ctx.fill();
          }
          const glow = 0.7 + 0.3 * sin(t * 1.9 + fi * 1.3 + phaseOff);
          ctx.fillStyle = rgba('253,224,71', 0.96 * glow);
          fillDot(ctx, bx, by, 1.6);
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
          ctx.fillStyle = rgba(palD, fa + 0.16);
          ctx.strokeStyle = rgba(palR, fa + 0.34);
          ctx.lineWidth = 1.05;
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.arc(0, 0, rr, -0.78, 0.78);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.globalAlpha = 0.65;
          for (const va of [-0.55, -0.28, 0, 0.28, 0.55]) {
            ctx.beginPath();
            ctx.moveTo(0, 0);
            ctx.lineTo(cos(va) * rr * 0.92, sin(va) * rr * 0.92);
            ctx.stroke();
          }
          ctx.restore();
        });
        drawCornerTwinkles(ctx, CORNER_PTS.ginkgo, t + phaseOff, scale, palR, 0.92, 1.9, true);
      }
    } else if (resolvedTheme === 'christmas') {
      if (drawStatic) {
        ctx.strokeStyle = rgba(palR, 0.7);
        ctx.lineCap = 'round';
        ctx.lineWidth = 1.85 * scale;
        ctx.beginPath();
        ctx.moveTo(4, 10);
        ctx.quadraticCurveTo(radius * 0.36, 12, radius * 0.78, 28);
        ctx.stroke();
        ctx.lineWidth = 1.25 * scale;
        ctx.beginPath();
        ctx.moveTo(10, 4);
        ctx.quadraticCurveTo(14, radius * 0.28, 30, radius * 0.56);
        ctx.stroke();

        ctx.lineWidth = 1.05 * scale;
        ctx.strokeStyle = rgba(palR, 0.62);
        for (let i = 1; i <= 9; i += 1) {
          const f = i / 10;
          const bx = 4 + f * radius * 0.72;
          const by = 10 + f * f * 18;
          const nLen = (7.5 + (1 - f) * 5.5) * scale;
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.lineTo(bx + nLen * 0.6, by - nLen * 0.65);
          ctx.moveTo(bx, by);
          ctx.lineTo(bx + nLen * 0.3, by + nLen * 0.78);
          ctx.stroke();
        }
        for (const [bx, by, br] of [[20, 15, 3.1], [25.5, 18.5, 2.8], [18, 21.5, 2.7]] as const) {
          const r = br * scale;
          ctx.fillStyle = rgba(palH, 0.98);
          fillDot(ctx, bx * scale, by * scale, r);
          ctx.fillStyle = rgba('255,255,255', 0.85);
          fillDot(ctx, bx * scale - r * 0.32, by * scale - r * 0.32, max(0.6, r * 0.3));
        }
      }
      if (drawDynamic) {
        drawCornerTwinkles(ctx, CORNER_PTS.xmas, t + phaseOff, scale, palD, 0.94, 2.1, true);
      }
    } else if (resolvedTheme === 'lantern') {
      const u = 11 * scale;
      if (drawStatic) {
        ctx.strokeStyle = rgba(palR, 0.68);
        ctx.lineWidth = 1.25;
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
        const pulse = 0.52 + 0.48 * (0.5 + 0.5 * sin(t * 1.5 + phaseOff));
        drawGlow(ctx, sprites.lanternGoldGlow, u * 2.1, u * 2.1, 28 * scale, (light ? 0.3 : 0.48) * pulse);
        drawCornerTwinkles(ctx, CORNER_PTS.lantern, t + phaseOff, scale, palR, 0.92, 2.0, true);
      }
    } else if (resolvedTheme === 'osmanthus') {
      if (drawDynamic) {
        const sway = sin(t * 1.05 + phaseOff) * 0.022;
        ctx.save();
        ctx.translate(-2, 12);
        ctx.rotate(sway);
        ctx.translate(2, -12);
        ctx.strokeStyle = rgba(light ? '120,86,32' : '228,198,128', light ? 0.58 : 0.56);
        ctx.lineWidth = 1.6 * scale;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(-2, 12);
        ctx.quadraticCurveTo(radius * 0.34, 16, radius * 0.72, 34);
        ctx.stroke();
        ctx.lineWidth = 1.05 * scale;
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
            const tw = 0.68 + 0.32 * sin(t * 2.0 + ci * 1.6 + k * 0.95 + phaseOff);
            ctx.fillStyle = rgba(palR, 0.88 * tw);
            fillDot(ctx, ox2, oy2, 2.3);
          }
        });
        ctx.restore();
        drawCornerTwinkles(ctx, CORNER_PTS.osmanthus, t + phaseOff, scale, palR, 0.9, 1.9, true);
      }
    } else if (resolvedTheme === 'fireflies') {
      if (drawDynamic) {
        ctx.strokeStyle = rgba(palH, 0.52);
        ctx.lineWidth = 1.25;
        for (let i = 0; i < 6; i += 1) {
          const bx = 6 + i * 13 * scale;
          const sw = sin(t * 1.0 + i + phaseOff) * 3.0;
          ctx.beginPath();
          ctx.moveTo(bx, 0);
          ctx.quadraticCurveTo(bx + 7 + sw, 26 * scale, bx - 4 + i * 3.5 + sw, 56 * scale);
          ctx.stroke();
        }
        CORNER_PTS.fireflies.forEach(([fx, fy, fr], fi) => {
          const glow = 0.4 + 0.6 * (0.5 + 0.5 * sin(t * 1.8 + fi * 1.5 + phaseOff));
          const px = (fx + sin(t * 0.9 + fi) * 2.2) * scale;
          const py = (fy + cos(t * 0.8 + fi * 1.3) * 1.8) * scale;
          const spr = fi % 2 === 0 ? sprites.fireflyWarmGlow : sprites.fireflyCoolGlow;
          drawGlow(ctx, spr, px, py, fr * 6.0 * scale, glow * 0.94);
          ctx.fillStyle = rgba(palD, 0.96 * glow);
          fillDot(ctx, px, py, fr * scale);
        });
      }
    } else if (resolvedTheme === 'fireworks') {
      if (drawStatic) {
        ctx.strokeStyle = rgba(palR, 0.48);
        ctx.lineWidth = 1.05 * scale;
        for (let k = 0; k < 7; k += 1) {
          const ang = 0.14 + (k / 6) * (PI * 0.42);
          const len = (k % 2 === 0 ? 62 : 44) * scale;
          ctx.beginPath();
          ctx.moveTo(8 * scale, 8 * scale);
          ctx.lineTo(8 * scale + cos(ang) * len, 8 * scale + sin(ang) * len);
          ctx.stroke();
        }
        ctx.strokeStyle = rgba(palH, 0.44);
        ctx.beginPath();
        ctx.arc(8 * scale, 8 * scale, 34 * scale, 0.1, PI * 0.46);
        ctx.stroke();
      }
      if (drawDynamic) {
        const pulse = 0.55 + 0.45 * sin(t * 1.8 + phaseOff);
        drawGlow(ctx, sprites.fireworkGlows[1], 18 * scale, 18 * scale, 28 * scale, (light ? 0.3 : 0.48) * pulse);
        drawCornerTwinkles(ctx, CORNER_PTS.fireworks, t + phaseOff, scale, palR, 0.95, 2.3, true);
        for (let i = 0; i < 3; i += 1) {
          const p = (t * 0.34 + i * 0.33 + phaseOff * 0.1) % 1;
          const ang = 0.22 + i * 0.48;
          const dist = (14 + p * 48) * scale;
          ctx.fillStyle = rgba(i === 0 ? palH : i === 1 ? palR : palD, sin(p * PI) * 0.95);
          fillDot(ctx, (8 + cos(ang) * dist), (8 + sin(ang) * dist + p * p * 10 * scale), 1.75 * scale);
        }
      }
    } else if (resolvedTheme === 'halloween') {
      if (drawStatic) {
        ctx.strokeStyle = rgba(palH, 0.54);
        ctx.lineWidth = 1.0 * scale;
        const rays = 5;
        for (let i = 0; i < rays; i += 1) {
          const ang = 0.1 + (i / (rays - 1)) * (PI * 0.43);
          ctx.beginPath();
          ctx.moveTo(2, 2);
          ctx.lineTo(2 + cos(ang) * 76 * scale, 2 + sin(ang) * 76 * scale);
          ctx.stroke();
        }
        for (const wr of [20, 38, 58]) {
          const rr = wr * scale;
          for (let i = 0; i < rays - 1; i += 1) {
            const a0 = 0.1 + (i / (rays - 1)) * (PI * 0.43);
            const a1 = 0.1 + ((i + 1) / (rays - 1)) * (PI * 0.43);
            const am = (a0 + a1) * 0.5;
            ctx.beginPath();
            ctx.moveTo(2 + cos(a0) * rr, 2 + sin(a0) * rr);
            ctx.quadraticCurveTo(2 + cos(am) * rr * 0.82, 2 + sin(am) * rr * 0.82, 2 + cos(a1) * rr, 2 + sin(a1) * rr);
            ctx.stroke();
          }
        }
      }
      if (drawDynamic) {
        const drop = (12 + 8 * (0.5 + 0.5 * sin(t * 1.4 + phaseOff))) * scale;
        const sx2 = 34 * scale;
        ctx.strokeStyle = rgba(palH, 0.56);
        ctx.lineWidth = 0.85 * scale;
        ctx.beginPath();
        ctx.moveTo(sx2, 16 * scale);
        ctx.lineTo(sx2, 16 * scale + drop);
        ctx.stroke();
        ctx.fillStyle = rgba(light ? '76,29,149' : '241,245,249', 0.92);
        fillDot(ctx, sx2, 16 * scale + drop, 2.4 * scale);
        const flap = sin(t * 7.5 + phaseOff);
        const batX = (58 + sin(t * 1.1 + phaseOff) * 5) * scale;
        const batY = (20 + cos(t * 1.4 + phaseOff) * 2.5) * scale;
        ctx.save();
        ctx.translate(batX, batY);
        ctx.scale(1, sy);
        drawMiniBat(ctx, 0, 0, 8.2 * scale, flap, rgba(palH, 0.88));
        ctx.restore();
        drawCornerTwinkles(ctx, CORNER_PTS.halloween, t + phaseOff, scale, palR, 0.9, 1.9, true);
      }
    } else if (resolvedTheme === 'dragonboat') {
      if (drawStatic) {
        ctx.strokeStyle = rgba(palH, 0.64);
        ctx.lineCap = 'round';
        ctx.lineWidth = 1.8 * scale;
        ctx.beginPath();
        ctx.moveTo(4, 14 * scale);
        ctx.quadraticCurveTo(radius * 0.34, 15 * scale, radius * 0.74, 28 * scale);
        ctx.stroke();
        ctx.lineWidth = 1.3 * scale;
        ctx.beginPath();
        ctx.moveTo(14 * scale, 4);
        ctx.quadraticCurveTo(16 * scale, radius * 0.28, 30 * scale, radius * 0.54);
        ctx.stroke();
        // Five-color silk knot (五彩绳) beads tucked cleanly at the corner
        const silk = ['#ff4d5a', '#fde047', '#22c55e', '#38bdf8', '#ffffff'];
        silk.forEach((col, si) => {
          ctx.fillStyle = col;
          ctx.globalAlpha = 0.94;
          fillDot(ctx, (13 + si * 3.4) * scale, (13 + si * 1.5) * scale, 2.0 * scale);
        });
        ctx.globalAlpha = 1;
      }
      if (drawDynamic) {
        const sw = sin(t * 1.15 + phaseOff) * 0.045;
        const leaves: ReadonlyArray<readonly [number, number, number, number]> = [
          [26, 17, 0.28, 18],
          [44, 21, 0.62, 20],
          [62, 26, 0.16, 17],
          [20, 32, 1.05, 16],
        ];
        for (let i = 0; i < leaves.length; i += 1) {
          const [lx, ly, ang, len] = leaves[i];
          ctx.save();
          ctx.translate(lx * scale, ly * scale);
          ctx.rotate(ang + sw * (i % 2 === 0 ? 1 : -0.8));
          ctx.fillStyle = rgba(i % 2 === 0 ? palH : palR, 0.74);
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.quadraticCurveTo(len * 0.45 * scale, -3.9 * scale, len * scale, 0);
          ctx.quadraticCurveTo(len * 0.45 * scale, 3.9 * scale, 0, 0);
          ctx.fill();
          ctx.restore();
        }
        drawCornerTwinkles(ctx, CORNER_PTS.dragonboat, t + phaseOff, scale, palD, 0.88, 1.7, false);
      }
    } else if (resolvedTheme === 'valentine') {
      if (drawStatic) {
        ctx.strokeStyle = rgba(palH, 0.68);
        ctx.lineCap = 'round';
        ctx.lineWidth = 1.55 * scale;
        ctx.beginPath();
        ctx.moveTo(4, 12 * scale);
        ctx.quadraticCurveTo(radius * 0.36, 14 * scale, radius * 0.76, 30 * scale);
        ctx.moveTo(12 * scale, 4);
        ctx.quadraticCurveTo(15 * scale, radius * 0.28, 28 * scale, radius * 0.54);
        ctx.stroke();
        // Layered rosette silhouette at (20, 18)
        for (let k = 0; k < 5; k += 1) {
          const a = (k / 5) * PI * 2;
          ctx.fillStyle = rgba(k % 2 === 0 ? palH : palR, 0.92);
          fillDot(ctx, (20 + cos(a) * 4.8) * scale, (18 + sin(a) * 4.8) * scale, 4.0 * scale);
        }
        ctx.fillStyle = rgba(palD, 0.98);
        fillDot(ctx, 20 * scale, 18 * scale, 2.6 * scale);
      }
      if (drawDynamic) {
        const p1 = 0.65 + 0.35 * sin(t * 1.8 + phaseOff);
        const h1y = (18 + sin(t * 1.2 + phaseOff) * 2) * scale;
        const h2y = (40 + cos(t * 1.3 + phaseOff) * 2) * scale;
        ctx.save();
        ctx.translate(44 * scale, h1y);
        ctx.scale(1, sy);
        drawMiniHeart(ctx, 0, 0, 4.9 * scale, rgba(palH, 0.95 * p1));
        ctx.restore();
        ctx.save();
        ctx.translate(24 * scale, h2y);
        ctx.scale(1, sy);
        drawMiniHeart(ctx, 0, 0, 4.0 * scale, rgba(palR, 0.9 * (1.2 - p1 * 0.35)));
        ctx.restore();
        drawCornerTwinkles(ctx, CORNER_PTS.valentine, t + phaseOff, scale, palD, 0.94, 1.9, true);
      }
    } else if (resolvedTheme === 'hearth') {
      if (drawStatic) {
        ctx.strokeStyle = rgba(palH, 0.58);
        ctx.lineWidth = 1.35 * scale;
        for (const rr of [18, 34, 52]) {
          ctx.beginPath();
          ctx.arc(5 * scale, 5 * scale, rr * scale, 0.06, PI * 0.46);
          ctx.stroke();
        }
        ctx.strokeStyle = rgba(palR, 0.72);
        ctx.beginPath();
        ctx.moveTo(10 * scale, 10 * scale);
        ctx.quadraticCurveTo(26 * scale, 8 * scale, 32 * scale, 22 * scale);
        ctx.quadraticCurveTo(20 * scale, 28 * scale, 10 * scale, 34 * scale);
        ctx.stroke();
      }
      if (drawDynamic) {
        const pulse = 0.64 + 0.36 * sin(t * 2.1 + phaseOff);
        drawGlow(ctx, sprites.hearthGlow, 16 * scale, 16 * scale, 32 * scale, (light ? 0.36 : 0.58) * pulse);
        for (let i = 0; i < 4; i += 1) {
          const p = (t * 0.3 + i * 0.25 + phaseOff * 0.1) % 1;
          const ex = (14 + i * 14 + sin(t * 2.0 + i * 1.7) * 3.5) * scale;
          const ey = (44 - p * 32) * scale;
          ctx.fillStyle = rgba(i % 2 === 0 ? palR : palD, sin(p * PI) * 0.98);
          fillDot(ctx, ex, ey, (1.75 + (1 - p) * 1.0) * scale);
        }
        drawCornerTwinkles(ctx, CORNER_PTS.hearth, t + phaseOff, scale, palD, 0.92, 2.2, false);
      }
    } else if (resolvedTheme === 'jellyfish') {
      if (drawStatic) {
        ctx.strokeStyle = rgba(palH, 0.48);
        ctx.lineCap = 'round';
        ctx.lineWidth = 1.3 * scale;
        for (let i = 0; i < 4; i += 1) {
          const bx = (10 + i * 15) * scale;
          ctx.beginPath();
          ctx.moveTo(bx, 0);
          ctx.quadraticCurveTo(bx + 8 * scale, 22 * scale, bx - 4 * scale, 48 * scale);
          ctx.stroke();
        }
      }
      if (drawDynamic) {
        const jx = (30 + sin(t * 0.9 + phaseOff) * 4) * scale;
        const jy = (22 + cos(t * 1.1 + phaseOff) * 3) * scale;
        ctx.save();
        ctx.translate(jx, jy);
        ctx.scale(1, sy);
        drawMiniJellyfish(ctx, 0, 0, 7.2 * scale, phaseOff, t, sprites.jellyGlows[0], palH, palD, 0.96);
        ctx.restore();
        drawCornerTwinkles(ctx, CORNER_PTS.jellyfish, t + phaseOff, scale, palR, 0.9, 1.8, false);
      }
    }

    if (drawStatic) {
      const rimGrad = mkRad(ctx, 0, 0, 0, 0, 0, radius * 0.94, [
        [0, rgba(palR, 0.78)],
        [1, `rgba(${palR},0)`],
      ]);
      ctx.strokeStyle = rimGrad;
      ctx.lineWidth = 1.4;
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
    if (!ambientConfig.enabled || !ambientConfig.corners) {
      cornerCtx.clearRect(0, 0, cw, ch);
      return;
    }

    const baseRad = min(cw * 0.42, 175);
    const trW = min(cw, Math.ceil(baseRad) + 6);
    const trH = min(ch, trW);
    const blW = min(cw, Math.ceil(baseRad * 0.62) + 6);
    const blH = min(ch, blW);

    if (typeof cornerCtx.drawImage === 'function') {
      const key = `${resolvedTheme}:${cw}:${ch}:${lightMode ? 1 : 0}:${accentRgb}:${lastTopRightRadius}:${lastBottomLeftRadius}`;
      if (key !== cornerStaticCacheKey || !cornerTRStaticCanvas || !cornerBLStaticCanvas) {
        try {
          if (!cornerTRStaticCanvas) cornerTRStaticCanvas = document.createElement('canvas');
          if (!cornerBLStaticCanvas) cornerBLStaticCanvas = document.createElement('canvas');
          const trCtx = setupCanvas(cornerTRStaticCanvas, trW, trH);
          const blCtx = setupCanvas(cornerBLStaticCanvas, blW, blH);
          if (trCtx && blCtx) {
            trCtx.clearRect(0, 0, trW, trH);
            drawCornerMicroArt(trCtx, trW, 0, -1, 1, 1, 0, lastTopRightRadius, 'static');
            blCtx.clearRect(0, 0, blW, blH);
            drawCornerMicroArt(blCtx, 0, blH, 1, -1, 0.62, 0, lastBottomLeftRadius, 'static');
            cornerStaticCacheKey = key;
          } else {
            releaseCornerStatics();
          }
        } catch {
          releaseCornerStatics();
        }
      }
      if (cornerTRStaticCanvas && cornerBLStaticCanvas && cornerStaticCacheKey === key) {
        cornerCtx.clearRect(cw - trW, 0, trW, trH);
        cornerCtx.clearRect(0, ch - blH, blW, blH);
        cornerCtx.drawImage(cornerTRStaticCanvas, cw - trW, 0, trW, trH);
        cornerCtx.drawImage(cornerBLStaticCanvas, 0, ch - blH, blW, blH);
        drawCornerMicroArt(cornerCtx, cw, 0, -1, 1, 1, t, lastTopRightRadius, 'dynamic');
        drawCornerMicroArt(cornerCtx, 0, ch, 1, -1, 0.62, t, lastBottomLeftRadius, 'dynamic');
        return;
      }
    }

    cornerCtx.clearRect(0, 0, cw, ch);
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
      resolvedTheme === 'fireworks' ||
      resolvedTheme === 'halloween' ||
      resolvedTheme === 'hearth' ||
      resolvedTheme === 'jellyfish' ||
      resolvedTheme === 'fireflies'
    ) {
      const count = resolvedTheme === 'fireworks' ? 32 : resolvedTheme === 'christmas' ? 26 : 24;
      const shadeMod = resolvedTheme === 'fireworks' ? 4 : resolvedTheme === 'christmas' ? 3 : 2;
      for (let i = 0; i < count; i += 1) {
        const a = (i / count) * PI * 2;
        const spd = (resolvedTheme === 'fireworks' ? 44 : 34) + rnd() * 48;
        puffs.push({
          kind: resolvedTheme,
          x: cx,
          y: RIDGE_Y - 76,
          vx: cos(a) * spd,
          vy: sin(a) * spd,
          r: 2.0 + rnd() * 1.5,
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
      if (resolvedTheme === 'dragonboat' || resolvedTheme === 'jellyfish') {
        ripples.push({
          x,
          y: RIDGE_Y - 1,
          r: 2,
          maxR: 15,
          life: 0,
          maxLife: 0.45,
          color:
            resolvedTheme === 'dragonboat'
              ? lightMode
                ? '34,138,84'
                : '134,239,172'
              : lightMode
                ? '124,96,232'
                : '192,132,252',
        });
      }
      for (let i = 0; i < 12; i += 1) {
        const ang = -PI * (0.15 + rnd() * 0.7);
        const spd = 36 + rnd() * 54;
        puffs.push({
          kind: resolvedTheme,
          x: x + (rnd() - 0.5) * 16,
          y: RIDGE_Y - 3,
          vx: cos(ang) * spd,
          vy: sin(ang) * spd,
          r: 1.9 + rnd() * 1.5,
          rot: rnd() * PI * 2,
          vrot: (rnd() - 0.5) * 4,
          life: 0,
          maxLife: 0.8 + rnd() * 0.5,
          shade: i % 4,
          fw: true,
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
      releaseAllSprites();
      frostSpecksCache = [];
      clearSculptureData();
      releaseCornerStatics();
      syncPetLink(true);
      lastDrawMs = 0;
      if (cornerCanvas) {
        releaseCanvas(cornerCanvas);
        cornerCtx = null;
      }
      if (topCtx && topCanvasHasContent) {
        topCtx.clearRect(0, 0, pw, ph);
        topCanvasHasContent = false;
      }
      return;
    }

    buildSprites();
    initSculptures();

    const counts: Record<AmbientThemeId, number> = {
      winter: 42,
      sakura: 20,
      ginkgo: 15,
      fireflies: 16,
      christmas: 26,
      lantern: 22,
      hearth: 28,
      jellyfish: 18,
      osmanthus: 20,
      fireworks: 24,
      dragonboat: 16,
      valentine: 22,
      halloween: 18,
    };
    const heroCount =
      resolvedTheme === 'fireworks' || resolvedTheme === 'jellyfish'
        ? 4
        : resolvedTheme === 'valentine'
          ? 5
          : resolvedTheme === 'dragonboat'
            ? 3
            : 0;
    const n = counts[resolvedTheme];
    for (let i = 0; i < n; i += 1) {
      motes.push(spawnMote(true, i < heroCount));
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

    // Event-FX-only mode with no active effect: avoid clearing an already-empty GPU canvas.
    if (!ambientConfig.enabled && !hasEventFxActive()) {
      if (topCanvasHasContent) {
        ctx.clearRect(0, 0, pw, ph);
        topCanvasHasContent = false;
      }
      return;
    }

    ctx.clearRect(0, 0, pw, ph);
    topCanvasHasContent = true;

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
        } else if (
          resolvedTheme === 'sakura' ||
          resolvedTheme === 'osmanthus' ||
          resolvedTheme === 'valentine' ||
          resolvedTheme === 'dragonboat' ||
          resolvedTheme === 'hearth' ||
          resolvedTheme === 'fireworks' ||
          resolvedTheme === 'halloween'
        ) {
          triggerPuff(3, 0.52, ax, RIDGE_Y - 2);
        } else if (resolvedTheme === 'jellyfish') {
          ripples.push({
            x: ax,
            y: RIDGE_Y - 1,
            r: 2,
            maxR: 12,
            life: 0,
            maxLife: 0.36,
            color: light ? '124,96,232' : '192,132,252',
          });
          triggerPuff(2, 0.42, ax, RIDGE_Y - 2);
        } else if (resolvedTheme === 'ginkgo') {
          triggerPuff(3, 0.55, ax, RIDGE_Y - 2);
        } else if (resolvedTheme === 'christmas') {
          triggerPuff(3, 0.48, ax, RIDGE_Y - 2);
        }
      }

      // Fireflies / Jellyfish: feed closest ambient mote to pets for gaze tracking & playful pouncing
      if (
        (resolvedTheme === 'fireflies' || resolvedTheme === 'jellyfish') &&
        nowPerf - lastFireflySyncMs > 180
      ) {
        lastFireflySyncMs = nowPerf;
        const hunter = linkedActors[1] ?? linkedActors[0];
        const hunterCanvasX = hunter.x + trackOffset;
        let bestDist = resolvedTheme === 'fireflies' ? 125 : 115;
        let bestTarget: { x: number; y: number } | null = null;
        for (const m of motes) {
          if (resolvedTheme === 'jellyfish' && !m.sparkle) continue;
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
          let heights = snowHeight;
          if (hasFootprints) {
            if (snowWorkHeight.length !== snowHeight.length) {
              snowWorkHeight = new Float32Array(snowHeight.length);
            }
            snowWorkHeight.set(snowHeight);
            for (const fp of footprints) {
              const decay = max(0, 1 - fp.age / 6.0);
              if (decay <= 0) continue;
              const centerIdx = fp.x - TOP_BLEED_X;
              const lo = max(startIdx, floor(centerIdx - 6));
              const hi = min(endIdx, Math.ceil(centerIdx + 6));
              const startParity = (lo - startIdx) & 1;
              for (let idx = lo + startParity; idx <= hi; idx += 2) {
                const dx = abs(idx - centerIdx);
                if (dx < 6) {
                  snowWorkHeight[idx] = max(
                    0.35,
                    snowWorkHeight[idx] - fp.depth * decay * (1 - dx / 6)
                  );
                }
              }
            }
            heights = snowWorkHeight;
          }
          target.moveTo(TOP_BLEED_X + startIdx, RIDGE_Y + snowCornerDrop[startIdx] + 0.7);
          for (let idx = startIdx; idx <= endIdx; idx += 2) {
            target.lineTo(TOP_BLEED_X + idx, RIDGE_Y + snowCornerDrop[idx] - heights[idx]);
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
      const gKey = `${pw}:${pad}:${rgb}:${stop}`;
      if (!horizonFadeGrad || horizonFadeCacheKey !== gKey) {
        horizonFadeGrad = mkLin(ctx, x0, RIDGE_Y, x1, RIDGE_Y, [
          [0, `rgba(${rgb}, 0)`],
          [stop, `rgb(${rgb})`],
          [1 - stop, `rgb(${rgb})`],
          [1, `rgba(${rgb}, 0)`],
        ]);
        horizonFadeCacheKey = gKey;
      }
      const prevAlpha = ctx.globalAlpha;
      ctx.globalAlpha = prevAlpha * alpha;
      ctx.fillStyle = horizonFadeGrad;
      ctx.fillRect(x0, RIDGE_Y + yOff, max(10, x1 - x0), h);
      ctx.globalAlpha = prevAlpha;
    };

    // D. GINKGO: Rich layered golden leaf bed nestled along composer top edge (cached in a compact ridge strip to avoid full-canvas VRAM + per-frame shadowBlur)
    if (resolvedTheme === 'ginkgo' && sprites.ginkgo.length > 0) {
      const stripTop = RIDGE_Y - 18;
      const stripH = 34;
      const drawLeaves = (targetCtx: CanvasRenderingContext2D, yOffset: number) => {
        for (const lf of leafBed) {
          if (lf.kickedCooldown > 3.6) continue;
          targetCtx.save();
          targetCtx.translate(lf.x, lf.y - yOffset);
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
          const bctx = setupCanvas(ginkgoBedCanvas, pw, stripH);
          if (bctx) {
            bctx.clearRect(0, 0, pw, stripH);
            drawLeaves(bctx, stripTop);
            ginkgoBedCacheKey = mask;
          } else {
            ginkgoBedCanvas = null;
          }
        } catch {
          ginkgoBedCanvas = null;
        }
      }
      if (ginkgoBedCanvas && ginkgoBedCacheKey === mask) {
        ctx.drawImage(ginkgoBedCanvas, 0, stripTop, pw, stripH);
      } else {
        drawLeaves(ctx, 0);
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

    // F. FIREFLIES: Lush emerald grass blades + glistening dew pearls
    if (resolvedTheme === 'fireflies') {
      drawHorizonFade(16, light ? '16,176,112' : '110,245,168', 0.26, 0.24, -1, 1.4);
      for (const gb of grassBlades) {
        const sw = sin(t * 1.1 + gb.ph) * 2.4;
        const tipX = gb.x + gb.lean + sw;
        const tipY = RIDGE_Y - gb.h;
        ctx.strokeStyle = light ? 'rgba(16,156,96,0.52)' : 'rgba(92,232,158,0.54)';
        ctx.lineWidth = 1.25;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(gb.x, RIDGE_Y + 0.5);
        ctx.quadraticCurveTo(gb.x + gb.lean * 0.4 + sw * 0.4, RIDGE_Y - gb.h * 0.55, tipX, tipY);
        ctx.stroke();
        if (gb.hasDew) {
          ctx.fillStyle = light ? 'rgba(255,255,255,0.92)' : 'rgba(220,252,231,0.92)';
          ctx.beginPath();
          ctx.arc(tipX, tipY, 1.5, 0, PI * 2);
          ctx.fill();
        }
      }
    }

    // J. OSMANTHUS: Glowing crescent moon + silken drifting cloud veil
    if (resolvedTheme === 'osmanthus') {
      drawHorizonFade(18, light ? '224,142,14' : '255,212,72', 0.26, 0.26, -1, 1.5);
      const mx = pw - TOP_BLEED_X - 48;
      const my = 44;
      ctx.fillStyle = mkRad(ctx, mx, my, 4, mx, my, 46, [
        [0, light ? 'rgba(234,158,28,0.34)' : 'rgba(254,240,138,0.46)'],
        [1, 'rgba(254,240,138,0)'],
      ]);
      fillDot(ctx, mx, my, 46);
      if (sprites.crescentMoon) {
        ctx.drawImage(sprites.crescentMoon, mx - 17, my - 17, 34, 34);
      }
      const cx2 = mx - 14 + sin(t * 0.28) * 14;
      const clRgb = light ? '148,163,184' : '241,245,249';
      ctx.fillStyle = mkLin(ctx, cx2 - 34, my + 10, cx2 + 34, my + 10, [
        [0, `rgba(${clRgb}, 0)`],
        [0.5, `rgba(${clRgb}, 0.28)`],
        [1, `rgba(${clRgb}, 0)`],
      ]);
      ctx.beginPath();
      ctx.ellipse(cx2, my + 10, 34, 4.5, 0, 0, PI * 2);
      ctx.fill();
    }

    // K. LANTERN: Two swaying outer-shoulder micro-lanterns (main pet ground light pool lives on pet canvas)
    if (resolvedTheme === 'lantern') {
      drawHorizonFade(18, light ? '232,48,38' : '255,148,58', 0.28, 0.26, -1, 1.5);
      drawMicroLantern(ctx, 18, RIDGE_Y + 1, sin(t * 1.4) * 0.065, sprites.microLantern);
      drawMicroLantern(ctx, pw - 18, RIDGE_Y + 1, sin(t * 1.4 + 1.1) * 0.065, sprites.microLantern);
    }

    // K2. CHRISTMAS: Evergreen pine garland wire + vivid glowing multi-color fairy lights
    if (resolvedTheme === 'christmas') {
      const x0 = TOP_BLEED_X + 18;
      const x1 = pw - TOP_BLEED_X - 18;
      const span = max(40, x1 - x0);
      const swags = max(3, rn(span / 135));
      const swagW = span / swags;
      const bulbColors = light
        ? ['#e11d48', '#ea580c', '#16a34a', '#2563eb']
        : ['#ff4d6d', '#fde047', '#4ade80', '#60a5fa'];

      ctx.strokeStyle = light ? 'rgba(22,128,61,0.68)' : 'rgba(74,238,136,0.55)';
      ctx.lineWidth = 1.55;
      ctx.beginPath();
      for (let sIdx = 0; sIdx < swags; sIdx += 1) {
        const sx = x0 + sIdx * swagW;
        const ex = sx + swagW;
        const mx = (sx + ex) * 0.5;
        ctx.moveTo(sx, RIDGE_Y + 0.5);
        ctx.quadraticCurveTo(mx, RIDGE_Y + 9, ex, RIDGE_Y + 0.5);
      }
      ctx.stroke();

      let bulbIdx = 0;
      for (let sIdx = 0; sIdx < swags; sIdx += 1) {
        const sx = x0 + sIdx * swagW;
        for (let k = 1; k <= 3; k += 1) {
          const u = k / 4;
          const bx = sx + u * swagW;
          const by = RIDGE_Y + 0.5 + 4 * u * (1 - u) * 8.5;
          const pulse = 0.55 + 0.45 * (0.5 + 0.5 * sin(t * 2.1 + bulbIdx * 1.35));
          const cIdx = bulbIdx % bulbColors.length;
          drawGlow(ctx, sprites.christmasLightGlows[cIdx], bx, by, 14, pulse * (light ? 0.65 : 0.96));
          ctx.fillStyle = bulbColors[cIdx];
          ctx.globalAlpha = 0.8 + 0.2 * pulse;
          ctx.beginPath();
          ctx.ellipse(bx, by + 1.3, 2.3, 3.0, 0, 0, PI * 2);
          ctx.fill();
          ctx.fillStyle = 'rgba(255,255,255,0.85)';
          fillDot(ctx, bx - 0.6, by + 0.5, 0.75);
          ctx.globalAlpha = 1;
          bulbIdx += 1;
        }
      }
    }

    // K3. FIREWORKS: Rich festive night-horizon shimmer
    if (resolvedTheme === 'fireworks') {
      drawHorizonFade(18, light ? '228,48,96' : '255,186,92', 0.3 + 0.06 * sin(t * 1.9), 0.28, -1, 1.6);
    }

    // K4. HALLOWEEN: Vivid violet twilight mist, two ridge-clipped glowing pumpkins, and gliding micro-bats
    if (resolvedTheme === 'halloween') {
      drawHorizonFade(24, light ? '132,68,214' : '196,132,255', 0.32 + 0.06 * sin(t * 1.3), 0.26, -1, 1.6);
      const pxCoords = [TOP_BLEED_X + 26, pw - TOP_BLEED_X - 26];
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, pw, RIDGE_Y);
      ctx.clip();
      for (let pi = 0; pi < pxCoords.length; pi += 1) {
        const px = pxCoords[pi];
        const py = RIDGE_Y - 7;
        const flick = 0.76 + 0.24 * sin(t * 5.2 + pi * 2.1);
        drawGlow(ctx, sprites.halloweenGlows[0], px, py, 26, (light ? 0.46 : 0.72) * flick);
        // Sculpted pumpkin ribs strictly above RIDGE_Y
        ctx.fillStyle = light ? '#c2410c' : '#ea580c';
        ctx.beginPath();
        ctx.ellipse(px - 3.8, py, 4.7, 6.2, 0, 0, PI * 2);
        ctx.ellipse(px + 3.8, py, 4.7, 6.2, 0, 0, PI * 2);
        ctx.fill();
        ctx.fillStyle = light ? '#f97316' : '#ff7b1c';
        ctx.beginPath();
        ctx.ellipse(px, py, 4.8, 6.6, 0, 0, PI * 2);
        ctx.fill();
        // Green stem
        ctx.strokeStyle = light ? '#15803d' : '#4ade80';
        ctx.lineWidth = 1.8;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(px, py - 6.6);
        ctx.quadraticCurveTo(px + 1.5, py - 9.8, px + 3.2, py - 9.0);
        ctx.stroke();
        // Candlelit carved eyes & grin
        ctx.fillStyle = rgba('254,240,138', 0.85 + 0.15 * flick);
        ctx.beginPath();
        ctx.moveTo(px - 3.6, py - 1.2);
        ctx.lineTo(px - 1.9, py - 3.2);
        ctx.lineTo(px - 0.8, py - 1.2);
        ctx.moveTo(px + 3.6, py - 1.2);
        ctx.lineTo(px + 1.9, py - 3.2);
        ctx.lineTo(px + 0.8, py - 1.2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(px, py + 0.6, 2.9, 0.2, PI - 0.2);
        ctx.fill();
      }
      ctx.restore();
      // Two softly gliding micro-bats across the upper canopy
      const span = max(120, pw - TOP_BLEED_X * 2 - 40);
      for (let bi = 0; bi < 2; bi += 1) {
        const prog = ((t * (0.045 + bi * 0.014) + bi * 0.53) % 1);
        const bx = TOP_BLEED_X + 20 + (bi === 0 ? prog : 1 - prog) * span;
        const by = 34 + bi * 22 + sin(t * 1.9 + bi * 2.4) * 8;
        drawMiniBat(
          ctx,
          bx,
          by,
          8.4 - bi * 1.1,
          sin(t * 8.5 + bi * 1.9),
          rgba(light ? '107,33,168' : '216,180,254', light ? 0.72 : 0.84)
        );
      }
    }

    // K5. DRAGONBOAT: Vibrant jade river shimmer + fuller swaying bamboo sprigs on both shoulders
    if (resolvedTheme === 'dragonboat') {
      const x0 = TOP_BLEED_X + 10;
      const x1 = pw - TOP_BLEED_X - 10;
      drawHorizonFade(16, light ? '24,156,86' : '74,238,146', 0.28, 0.25, -1, 1.5);
      ctx.strokeStyle = rgba(light ? '24,156,86' : '158,252,196', 0.5);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (let x = x0 + 6; x <= x1 - 6; x += 10) {
        const yy = RIDGE_Y - 1.2 + sin(x * 0.032 + t * 1.35) * 1.5;
        if (x === x0 + 6) ctx.moveTo(x, yy);
        else ctx.lineTo(x, yy);
      }
      ctx.stroke();
      for (const side of [-1, 1] as const) {
        const sx = side < 0 ? TOP_BLEED_X + 10 : pw - TOP_BLEED_X - 10;
        const sw = sin(t * 1.2 + side) * 3.8;
        ctx.save();
        ctx.strokeStyle = rgba(light ? '21,128,61' : '74,238,136', 0.68);
        ctx.lineWidth = 1.75;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(sx, RIDGE_Y);
        ctx.quadraticCurveTo(sx - side * 9 + sw * 0.4, RIDGE_Y - 28, sx - side * 22 + sw, RIDGE_Y - 54);
        ctx.stroke();
        ctx.fillStyle = rgba(light ? '22,163,74' : '110,245,168', 0.72);
        for (let k = 0; k < 3; k += 1) {
          const lx = sx - side * (9 + k * 5.5) + sw * (0.35 + k * 0.25);
          const ly = RIDGE_Y - 21 - k * 13;
          ctx.save();
          ctx.translate(lx, ly);
          ctx.rotate(-side * (0.45 + k * 0.22) + sw * 0.02);
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.quadraticCurveTo(-side * 8.5, -3.5, -side * 18, 0);
          ctx.quadraticCurveTo(-side * 8.5, 3.5, 0, 0);
          ctx.fill();
          ctx.restore();
        }
        ctx.restore();
      }
    }

    // K6. VALENTINE: Luminous velvet-rose horizon light
    if (resolvedTheme === 'valentine') {
      drawHorizonFade(18, light ? '214,38,88' : '255,104,162', 0.3 + 0.05 * sin(t * 1.6), 0.26, -1, 1.6);
    }

    // K7. HEARTH: Clipped lush warm flickering firelight hugging the ridge
    if (resolvedTheme === 'hearth') {
      const flk = 0.05 * sin(t * 4.8) + 0.03 * sin(t * 8.3);
      drawHorizonFade(26, light ? '218,78,24' : '255,138,48', 0.38 + flk, 0.34, -1.2, 1.8);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, pw, RIDGE_Y);
      ctx.clip();
      const midX = pw * 0.5 + sin(t * 1.4) * 20;
      drawGlow(ctx, sprites.hearthGlow, midX, RIDGE_Y - 2, 92, (light ? 0.3 : 0.48) + flk);
      drawGlow(ctx, sprites.hearthGlow, midX - 96, RIDGE_Y - 2, 56, (light ? 0.16 : 0.26) + flk * 0.6);
      drawGlow(ctx, sprites.hearthGlow, midX + 96, RIDGE_Y - 2, 56, (light ? 0.16 : 0.26) + flk * 0.6);
      ctx.restore();
    }

    // K8. JELLYFISH: Radiant deep-sea bioluminescent horizon haze
    if (resolvedTheme === 'jellyfish') {
      drawHorizonFade(24, light ? '108,76,226' : '192,132,252', 0.3 + 0.05 * sin(t * 1.4), 0.26, -1, 1.5);
    }

    // L. WAITING: Luminous horizon pulse when rounded composer rim is off
    if (activity === 'waiting' && !rimGlowEnabled) {
      drawHorizonFade(12, light ? '217,119,6' : '251,191,36', 0.24 + 0.14 * sin(t * 3.2), 0.25, -0.8, 1.5);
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
          ctx.fillStyle = light ? '#3b82f6' : '#ffffff';
          fillDot(ctx, 0, 0, 1.75 * m.scale);
        }
        ctx.restore();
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
          m.r * (5.0 + glow * 2.6),
          glow * da
        );
        ctx.fillStyle = rgba('255,255,244', 0.98 * glow * da);
        fillDot(ctx, m.x, m.y, m.r * 0.72);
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
          const tw = 0.62 + 0.38 * sin(t * 2.4 + m.ph);
          drawFourPointStar(ctx, m.x, m.y, m.r * 1.15, rgba(light ? '234,148,12' : '254,230,68', da * fade * tw));
        } else {
          ctx.save();
          ctx.translate(m.x, m.y);
          ctx.globalAlpha = da * fade;
          if (m.crystal && sprites.snowCrystal) {
            ctx.rotate(m.rot);
            const sz = 13.5 * m.scale;
            ctx.drawImage(sprites.snowCrystal, -sz / 2, -sz / 2, sz, sz);
          } else {
            ctx.fillStyle = light ? '#3b82f6' : '#ffffff';
            fillDot(ctx, 0, 0, 1.65 * m.scale);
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
        drawGlow(ctx, m.gold ? sprites.lanternGoldGlow : sprites.lanternRedGlow, m.x, m.y, m.r * 3.8, lifeA * da);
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
          const sz = 13.5 * m.scale;
          ctx.drawImage(sprites.osmanthus, -sz / 2, -sz / 2, sz, sz);
          ctx.restore();
        }
      } else if (resolvedTheme === 'hearth') {
        m.x += (m.vx + sin(t * 2.3 + m.ph) * 10) * dt * pace;
        m.y += m.vy * dt * pace;
        nudgeMote(m, 180);
        if (m.y < 14 || m.x < TOP_BLEED_X || m.x > pw - TOP_BLEED_X) {
          motes[i] = spawnMote(false);
          continue;
        }
        const prog = min(1, max(0, (RIDGE_Y - m.y) / (RIDGE_Y - 14)));
        const lifeA = sin(prog * PI);
        drawGlow(ctx, sprites.hearthGlow, m.x, m.y, m.r * 4.0, lifeA * da * 0.96);
        ctx.fillStyle = rgba(
          prog < 0.44
            ? light
              ? '234,88,12'
              : '255,245,158'
            : light
              ? '217,70,12'
              : '255,152,52',
          lifeA * da
        );
        fillDot(ctx, m.x, m.y, m.r * (1.2 - prog * 0.45));
      } else if (resolvedTheme === 'jellyfish') {
        if (m.sparkle) {
          const pulseBoost = 0.5 + 0.5 * sin(t * 2.2 + m.ph);
          m.x += (m.vx + sin(t * 0.85 + m.ph) * 6) * dt * pace;
          m.y += m.vy * (0.65 + pulseBoost * 0.7) * dt * pace;
          nudgeMote(m, 140);
          if (m.y < 22 || m.x < TOP_BLEED_X + 16 || m.x > pw - TOP_BLEED_X - 16) {
            motes[i] = spawnMote(false, true);
            continue;
          }
          const fade = sin(min(1, max(0, (RIDGE_Y - 12 - m.y) / (RIDGE_Y - 34))) * PI);
          const domeRgb =
            m.shade === 0
              ? light
                ? '124,84,242'
                : '204,158,255'
              : light
                ? '214,62,196'
                : '255,138,234';
          const rimRgb = m.shade === 0 ? (light ? '14,165,233' : '92,244,255') : (light ? '225,29,116' : '255,172,226');
          drawMiniJellyfish(
            ctx,
            m.x,
            m.y,
            m.r,
            m.ph,
            t,
            sprites.jellyGlows[m.shade % 2],
            domeRgb,
            rimRgb,
            min(1, fade * 1.05)
          );
        } else {
          m.x += (m.vx + sin(t * 1.1 + m.ph) * 4) * dt * pace;
          m.y += m.vy * dt * pace;
          nudgeMote(m, 150);
          if (m.y < 16 || m.x < TOP_BLEED_X || m.x > pw - TOP_BLEED_X) {
            motes[i] = spawnMote(false, false);
            continue;
          }
          const fade = sin(min(1, (RIDGE_Y - m.y) / (RIDGE_Y - 16)) * PI);
          const tw = 0.62 + 0.38 * sin(t * 2.5 + m.ph);
          drawGlow(ctx, sprites.jellyGlows[m.shade % 2], m.x, m.y, m.r * 3.8, fade * tw * da * 0.85);
          ctx.fillStyle = rgba(
            m.shade === 0 ? (light ? '14,165,233' : '92,244,255') : light ? '192,38,211' : '255,168,255',
            fade * tw * da
          );
          fillDot(ctx, m.x, m.y, m.r * 1.1);
        }
      } else if (resolvedTheme === 'fireworks') {
        if (m.sparkle) {
          m.age += dt * pace;
          if (m.age >= m.maxAge) {
            motes[i] = spawnMote(false, true);
            continue;
          }
          const u = m.age / m.maxAge;
          const fwPal = light
            ? ['236,48,104', '234,158,16', '152,72,234', '14,165,233']
            : ['255,82,142', '254,232,68', '204,132,255', '64,224,255'];
          const rgb = fwPal[m.shade % 4];
          if (u < 0.26) {
            // Rising firework streak
            const ru = u / 0.26;
            const ease = 1 - pow(1 - ru, 2);
            const ry = RIDGE_Y - (RIDGE_Y - m.y) * ease;
            const tailY = min(RIDGE_Y, ry + 18 * (1 - ru * 0.45));
            ctx.strokeStyle = rgba(light ? '234,158,16' : '254,232,68', 0.84 * (1 - ru * 0.2));
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.moveTo(m.x, tailY);
            ctx.lineTo(m.x, ry);
            ctx.stroke();
            drawGlow(ctx, sprites.fireworkGlows[1], m.x, ry, 10, 0.9);
          } else {
            // Vivid 12-ray chrysanthemum bloom
            const bu = (u - 0.26) / 0.74;
            const expR = m.r * (1 - pow(1 - bu, 2.2));
            const fade = max(0, 1 - pow(bu, 1.45));
            const droop = bu * bu * 18;
            drawGlow(ctx, sprites.fireworkGlows[m.shade % 4], m.x, m.y, expR * 1.05, fade * 0.68);
            const rays = 12;
            for (let k = 0; k < rays; k += 1) {
              const ang = (k / rays) * PI * 2 + m.ph;
              const sx2 = m.x + cos(ang) * expR;
              const sy2 = m.y + sin(ang) * expR + droop;
              const tx2 = m.x + cos(ang) * expR * 0.54;
              const ty2 = m.y + sin(ang) * expR * 0.54 + droop * 0.52;
              const tw = 0.7 + 0.3 * sin(t * 9 + k * 1.7 + m.ph);
              ctx.strokeStyle = rgba(rgb, fade * 0.92 * tw);
              ctx.lineWidth = 1.35;
              ctx.beginPath();
              ctx.moveTo(tx2, ty2);
              ctx.lineTo(sx2, sy2);
              ctx.stroke();
              drawFourPointStar(ctx, sx2, sy2, 1.6 * (0.72 + 0.28 * (1 - bu)), rgba(k % 3 === 0 ? '255,255,255' : rgb, fade * tw));
            }
          }
        } else {
          m.x += (m.vx + sin(t * 1.4 + m.ph) * 5) * dt * pace;
          m.y += m.vy * dt * pace;
          nudgeMote(m, 160);
          if (m.y < 14 || m.x < TOP_BLEED_X || m.x > pw - TOP_BLEED_X) {
            motes[i] = spawnMote(false, false);
            continue;
          }
          const fade = sin(min(1, (RIDGE_Y - m.y) / (RIDGE_Y - 14)) * PI);
          const tw = 0.62 + 0.38 * sin(t * 3.0 + m.ph);
          const cols = light
            ? ['236,48,104', '234,158,16', '152,72,234', '14,165,233']
            : ['255,82,142', '254,232,68', '204,132,255', '64,224,255'];
          drawFourPointStar(ctx, m.x, m.y, m.r * 1.15, rgba(cols[m.shade % 4], fade * tw * da));
        }
      } else if (resolvedTheme === 'dragonboat') {
        m.x += (m.vx + sin(t * 1.15 + m.ph) * 8) * dt * pace;
        m.y += m.vy * dt * pace;
        m.rot += m.vrot * dt;
        m.flip += m.vflip * dt;
        if (nudgeMote(m, 220) > 0) m.rot += 3 * gust * dt;
        if (m.y >= RIDGE_Y - 0.5) {
          motes[i] = spawnMote(false, m.sparkle);
          continue;
        }
        if (m.x > pw - TOP_BLEED_X) m.x = TOP_BLEED_X + 4;
        const fade = min(1, (m.y + 10) / 22);
        if (m.sparkle) {
          const tw = 0.65 + 0.35 * sin(t * 2.4 + m.ph);
          ctx.fillStyle = rgba(light ? '22,163,74' : '220,252,231', da * fade * tw);
          fillDot(ctx, m.x, m.y, 1.8);
        } else if (sprites.bamboo.length > 0) {
          ctx.save();
          ctx.translate(m.x, m.y);
          ctx.rotate(m.rot);
          ctx.scale(1, 0.45 + 0.55 * abs(cos(m.flip)));
          ctx.globalAlpha = da * fade;
          const sz = 20 * m.scale;
          ctx.drawImage(sprites.bamboo[m.shade % sprites.bamboo.length], -sz / 2, -sz / 2, sz, sz);
          ctx.restore();
        }
      } else if (resolvedTheme === 'valentine') {
        if (m.sparkle) {
          m.x += (m.vx + sin(t * 1.3 + m.ph) * 6) * dt * pace;
          m.y += m.vy * dt * pace;
          nudgeMote(m, 160);
          if (m.y < 16 || m.x < TOP_BLEED_X || m.x > pw - TOP_BLEED_X) {
            motes[i] = spawnMote(false, true);
            continue;
          }
          const fade = sin(min(1, (RIDGE_Y - m.y) / (RIDGE_Y - 16)) * PI);
          drawGlow(ctx, sprites.fireworkGlows[0], m.x, m.y, m.r * 3.0, fade * 0.48);
          drawMiniHeart(ctx, m.x, m.y, m.r, rgba(light ? '225,29,72' : '255,142,192', fade * 0.96));
        } else {
          m.x += (m.vx + sin(t * 1.1 + m.ph) * 8) * dt * pace;
          m.y += m.vy * dt * pace;
          m.rot += m.vrot * dt;
          m.flip += m.vflip * dt;
          if (nudgeMote(m, 230) > 0) m.rot += 3 * gust * dt;
          if (tryCatchHeadPetal(m, i)) continue;
          if (m.y >= RIDGE_Y - 0.5) {
            motes[i] = spawnMote(false, false);
            continue;
          }
          if (m.x > pw - TOP_BLEED_X) m.x = TOP_BLEED_X + 4;
          if (sprites.rose.length > 0) {
            ctx.save();
            ctx.translate(m.x, m.y);
            ctx.rotate(m.rot);
            ctx.scale(1, 0.42 + 0.58 * abs(cos(m.flip)));
            ctx.globalAlpha = da * min(1, (m.y + 10) / 22);
            const sz = 16.5 * m.scale;
            ctx.drawImage(sprites.rose[m.shade % sprites.rose.length], -sz / 2, -sz / 2, sz, sz);
            ctx.restore();
          }
        }
      } else if (resolvedTheme === 'halloween') {
        m.x += (m.vx + sin(t * 1.3 + m.ph) * 7) * dt * pace;
        m.y += m.vy * dt * pace;
        nudgeMote(m, 170);
        if (m.y < 16 || m.x < TOP_BLEED_X || m.x > pw - TOP_BLEED_X) {
          motes[i] = spawnMote(false);
          continue;
        }
        const fade = sin(min(1, (RIDGE_Y - m.y) / (RIDGE_Y - 16)) * PI);
        const tw = 0.65 + 0.35 * sin(t * 2.6 + m.ph);
        drawGlow(ctx, sprites.halloweenGlows[m.warm ? 0 : 1], m.x, m.y, m.r * 3.8, fade * tw * da * 0.94);
        ctx.fillStyle = rgba(
          m.warm ? (light ? '234,88,12' : '255,192,102') : light ? '138,43,226' : '226,176,255',
          fade * tw * da
        );
        fillDot(ctx, m.x, m.y, m.r * 0.85);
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
      p.vy += (p.kind === 'hearth' ? -18 : p.fw ? 34 : 52) * dt;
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
      } else if (p.kind === 'valentine' && sprites.rose.length > 0) {
        if (p.shade === 2) {
          drawMiniHeart(ctx, p.x, p.y, 3.6, rgba(light ? '225,29,72' : '255,142,192', a));
        } else {
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rot);
          ctx.drawImage(sprites.rose[p.shade % sprites.rose.length], -7, -7, 14, 14);
        }
      } else if (p.kind === 'dragonboat' && sprites.bamboo.length > 0) {
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.drawImage(sprites.bamboo[p.shade % sprites.bamboo.length], -8, -8, 16, 16);
      } else if (p.kind === 'osmanthus' && sprites.osmanthus) {
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.drawImage(sprites.osmanthus, -5.5, -5.5, 11, 11);
      } else if (p.kind === 'winter' && p.fw && sprites.snowCrystal) {
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        const sz = 10 + p.r * 2;
        ctx.drawImage(sprites.snowCrystal, -sz / 2, -sz / 2, sz, sz);
      } else if (p.kind === 'lantern') {
        const cols = light ? ['234,138,10', '225,38,38'] : ['254,228,68', '255,108,64'];
        drawFourPointStar(ctx, p.x, p.y, p.r, `rgba(${cols[p.shade % 2]}, ${a.toFixed(3)})`);
      } else if (p.kind === 'christmas' || p.kind === 'fireworks') {
        const cols =
          p.kind === 'fireworks'
            ? light
              ? ['236,48,104', '234,158,16', '152,72,234', '14,165,233']
              : ['255,82,142', '254,232,68', '204,132,255', '64,224,255']
            : light
              ? ['235,38,52', '234,148,12', '22,184,84']
              : ['255,78,96', '254,230,68', '64,242,138'];
        drawFourPointStar(ctx, p.x, p.y, p.r, `rgba(${cols[p.shade % cols.length]}, ${a.toFixed(3)})`);
      } else if (p.kind === 'hearth') {
        drawGlow(ctx, sprites.hearthGlow, p.x, p.y, p.r * 3.0, a * 0.85);
        ctx.fillStyle = rgba(light ? '234,94,18' : '255,242,142', a);
        fillDot(ctx, p.x, p.y, p.r * 0.95);
      } else if (p.fw && (p.kind === 'fireflies' || p.kind === 'halloween' || p.kind === 'jellyfish')) {
        const fwCols: Readonly<Record<string, readonly [string, string]>> = {
          fireflies: light ? ['234,158,12', '16,185,129'] : ['254,236,68', '163,248,62'],
          halloween: light ? ['138,43,226', '234,88,12'] : ['208,132,255', '255,144,44'],
          jellyfish: light ? ['124,84,242', '14,165,233'] : ['255,138,234', '92,244,255'],
        };
        const pair = fwCols[p.kind];
        drawFourPointStar(ctx, p.x, p.y, p.r, `rgba(${pair[p.shade % 2]}, ${a.toFixed(3)})`);
      } else {
        ctx.fillStyle = p.kind === 'winter' ? (light ? '#3b82f6' : '#ffffff') : `rgb(${accentRgb})`;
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

    // Event-FX-only idle mode: poll triggers via timer without scheduling rAF or repainting an empty canvas.
    const hasEventFx = hasEventFxActive();
    if (!ambientConfig.enabled && !hasEventFx) {
      lastFrameMs = lastDrawMs = nowMs;
      drawTopLayer(0, nowMs / 1000, getPetBridge()?.getLiveSnapshot() ?? null);
      if (hasEventFxActive()) {
        scheduleNextFrame(32);
      } else if (typeof window.setTimeout === 'function') {
        if (paceTimer === null && rafId === null) {
          paceTimer = window.setTimeout(() => {
            paceTimer = null;
            if (canRunLoop() && rafId === null) step(performance.now());
          }, 220);
        }
      } else {
        scheduleNextFrame(220);
      }
      return;
    }

    const hasInteractiveBurst = ripples.length > 0 || wakeTrail.length > 0 || hasEventFx;
    const minInterval = !ambientConfig.enabled || hasInteractiveBurst ? 32 : 42;

    if (lastDrawMs > 0 && nowMs - lastDrawMs + 6 < minInterval) {
      scheduleNextFrame(minInterval - (nowMs - lastDrawMs));
      return;
    }

    const dt =
      lastFrameMs > 0 ? max(0, min(0.06, (nowMs - lastFrameMs) / 1000)) : 0.032;
    lastFrameMs = nowMs;
    lastDrawMs = nowMs;
    const t = nowMs / 1000;

    // 1. Update corner micro-art (~12.5 FPS steady cadence)
    if (ambientConfig.enabled && ambientConfig.corners) {
      if (lastCornerDrawMs === 0 || nowMs - lastCornerDrawMs >= 80) {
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

    if (sizeChanged) {
      cw = max(120, nextW);
      ch = max(40, nextH);
    }

    const cornersVisible = ambientConfig.enabled && ambientConfig.corners;
    const needCornerInit = cornersVisible && (sizeChanged || radiusChanged || !cornerCtx);
    const needTopInit = widthChanged || !topCtx;
    const needWinterRadiusRebuild =
      ambientConfig.enabled && resolvedTheme === 'winter' && radiusChanged && !needTopInit;

    if (!cornersVisible && cornerCanvas) {
      releaseCanvas(cornerCanvas);
      cornerCtx = null;
      releaseCornerStatics();
    }

    if (needCornerInit || needTopInit || needWinterRadiusRebuild) {
      cw = max(120, nextW);
      ch = max(40, nextH);
      if (needCornerInit) {
        cornerStaticCacheKey = '';
        if (sizeChanged || !cornerCtx) {
          cornerCtx = setupCanvas(cornerCanvas, cw, ch);
        }
      }
      if (needTopInit) {
        pw = cw + TOP_BLEED_X * 2;
        topCtx = setupCanvas(topCanvas, pw, ph);
        ginkgoBedCacheKey = '';
        horizonFadeCacheKey = '';
        horizonFadeGrad = null;
        initSculptures();
      } else if (needWinterRadiusRebuild) {
        initSculptures();
      }
      lastDrawMs = 0;
      if (needCornerInit) drawCorners(0);
      if ((needTopInit || needWinterRadiusRebuild) && topCtx) {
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
    const inBounds = lx >= 0 && lx <= pw && ly >= 0 && ly <= ph;
    if (!inBounds && !pointerActive) return;
    const now = performance.now();
    const sinceMs = now - lastPointerMs;
    pointerSpeed =
      pointerActive && sinceMs > 0 && sinceMs < 200
        ? pointerSpeed * 0.6 + (hypot(lx - pointerLocalX, ly - pointerLocalY) / sinceMs) * 400
        : 0;
    lastPointerMs = now;
    pointerLocalX = lx;
    pointerLocalY = ly;
    pointerActive = inBounds;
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
        (records) => {
          if (isStale() || !activeRunning) return;
          const themeOrStyleChanged =
            !records ||
            records.length === 0 ||
            records.some(
              (r) =>
                r.attributeName === 'data-agt-theme' ||
                r.attributeName === 'class' ||
                r.attributeName === 'style'
            );
          if (!themeOrStyleChanged) {
            if (canRunLoop()) {
              ensureLoopRunning();
            } else {
              stopLoop();
            }
            return;
          }
          if (themeSyncRafId !== null) return;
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
    clearSculptureData();
    winterSnowPath = null;
    snowPathDirty = true;
    winterSnowGrad = null;
    winterSnowGradCtx = null;
    releaseCornerStatics();
    horizonFadeCacheKey = '';
    horizonFadeGrad = null;
    topCanvasHasContent = false;
    lastSyncedPetLinkSig = '';
    releaseAllSprites();
    frostSpecksCache = [];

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
    releaseCanvas(cornerCanvas);
    releaseCanvas(topCanvas);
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
    if (ambientConfig.enabled && ambientConfig.corners && cornerCanvas && !cornerCtx && cw > 0 && ch > 0) {
      cornerCtx = setupCanvas(cornerCanvas, cw, ch);
      cornerStaticCacheKey = '';
    } else if ((!ambientConfig.enabled || !ambientConfig.corners) && cornerCanvas) {
      releaseCanvas(cornerCanvas);
      cornerCtx = null;
      releaseCornerStatics();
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
