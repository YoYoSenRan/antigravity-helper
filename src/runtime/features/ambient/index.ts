import {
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
  isComposerSurfaceVisible,
  isDynamicUpperSlotObstructing,
  readEditorPlainText,
  SELECTORS,
} from '../../host/adapter.ts';
import {
  createSharedSplitOverlayWatcher,
  subscribeBodyChildList,
  subscribeRootAttributes,
  type SplitOverlayWatcher,
} from '../../host/dom-bus.ts';
import { subscribeLiveConfig } from '../../host/rpc.ts';

export const AMBIENT_STAGE_ID = 'agt-ambient-stage';
const NATIVE_HOLIDAY_HIDE_ATTR = 'data-agt-hide-native-holiday';

const TOP_BLEED_X = 24;
const TOP_CANVAS_H = 148;
const RIDGE_Y = 120;
const DISCOVER_DEBOUNCE_MS = 180;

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
  lanternGroundGlow: HTMLCanvasElement | null;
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

let cachedReducedMotionQuery: MediaQueryList | null | undefined;
let cachedReducedMotionMatches = false;

function isReducedMotion(): boolean {
  try {
    if (cachedReducedMotionQuery === undefined) {
      if (typeof window.matchMedia === 'function') {
        cachedReducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
        cachedReducedMotionMatches = Boolean(cachedReducedMotionQuery.matches);
        cachedReducedMotionQuery.addEventListener?.('change', (ev) => {
          cachedReducedMotionMatches = Boolean(ev.matches);
        });
      } else {
        cachedReducedMotionQuery = null;
      }
    }
    return cachedReducedMotionQuery ? Boolean(cachedReducedMotionQuery.matches) : cachedReducedMotionMatches;
  } catch {
    return false;
  }
}

function isPerfReliefActive(): boolean {
  return document.documentElement?.getAttribute('data-agt-perf-relief') === 'true';
}

function isAmbientMotionPaused(): boolean {
  return isReducedMotion() || isPerfReliefActive();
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

function drawMicroLantern(
  ctx: CanvasRenderingContext2D,
  x: number,
  topY: number,
  swayRad: number,
  light: boolean,
  sprite?: HTMLCanvasElement | null
): void {
  ctx.save();
  ctx.translate(x, topY);
  ctx.rotate(swayRad);

  if (sprite && typeof ctx.drawImage === 'function') {
    ctx.drawImage(sprite, -22, -6, 44, 44);
  } else {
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
  }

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
  let ambientConfig: AmbientConfig = normalizeAmbientConfig(themeConfig.ambient);
  const getPetBridge = (): AmbientPetBridge | null => opts.getPet?.() ?? opts.pet ?? null;

  const isStale = (): boolean =>
    disposed || (opts.generation !== undefined && globalThis.__AGT_GEN__ !== opts.generation);

  document.getElementById(AMBIENT_STAGE_ID)?.remove();

  let activeRunning = false;
  let stageEl: HTMLDivElement | null = null;
  let cornersWrapEl: HTMLDivElement | null = null;
  let cornerCanvas: HTMLCanvasElement | null = null;
  let topCanvas: HTMLCanvasElement | null = null;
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
  let cw = 640;
  let ch = 108;
  let pw = cw + TOP_BLEED_X * 2;
  const ph = TOP_CANVAS_H;

  let lightMode = resolveThemeMode() === 'light';
  let accentRgb = readAccentRgbTriplet(lightMode);
  let resolvedTheme: AmbientThemeId = resolveAmbientTheme(ambientConfig.theme);
  let lastActivity: AmbientActivityState = 'idle';
  let wasComposerRunning = false;

  let targetGrow = 1;
  let currentGrow = 1;
  let lastTypePuffMs = 0;
  let pointerLocalX = -999;
  let pointerLocalY = -999;
  let pointerActive = false;

  let rafId: number | null = null;
  let paceTimer: number | null = null;
  let rectSyncRafId: number | null = null;
  let themeSyncRafId: number | null = null;
  let discoverTimer: number | null = null;
  let lastFrameMs = 0;
  let lastDrawMs = 0;
  let lastWinterCornerDrawMs = 0;
  let lastComposerCheckMs = 0;
  let cachedComposerRunning = false;
  let lastFootprintSampleMs = 0;
  let lastFireflySyncMs = 0;
  let ginkgoBedCanvas: HTMLCanvasElement | null = null;
  let ginkgoBedCacheKey = '';

  const headPetalUntil: [number, number, number] = [0, 0, 0];
  let lastFireflyTarget: { x: number; y: number } | null = null;

  let unsubBodyDom: (() => void) | null = null;
  let unsubRootAttrs: (() => void) | null = null;
  let splitOverlayWatcher: SplitOverlayWatcher | null = null;
  let surfaceResizeObserver: ResizeObserver | null = null;
  let slotResizeObserver: ResizeObserver | null = null;
  let intersectionObserver: IntersectionObserver | null = null;

  let snowBase: number[] = [];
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
    lanternGroundGlow: null,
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
    const lanternGroundGlow = (() => {
      try {
        const c = document.createElement('canvas');
        c.width = 112;
        c.height = 40;
        const gctx = c.getContext?.('2d');
        if (!gctx || typeof gctx.createRadialGradient !== 'function') return null;
        gctx.scale(2, 2);
        const lp = gctx.createRadialGradient(28, 10, 1, 28, 10, 26);
        lp.addColorStop(0, light ? 'rgba(234,88,12,0.22)' : 'rgba(253,224,71,0.34)');
        lp.addColorStop(1, 'rgba(253,224,71,0)');
        gctx.fillStyle = lp;
        gctx.beginPath();
        gctx.ellipse(28, 10, 26, 9, 0, 0, Math.PI * 2);
        gctx.fill();
        return c;
      } catch {
        return null;
      }
    })();

    ginkgoBedCacheKey = '';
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
      lanternGroundGlow,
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
    snowBase = new Array<number>(pw).fill(0);
    footprints = [];
    for (let x = 0; x < pw; x += 1) {
      const edge = Math.min(1, Math.min(x - TOP_BLEED_X - 6, pw - TOP_BLEED_X - 6 - x) / 34);
      const e = Math.max(0, edge);
      snowBase[x] = (3.8 + Math.sin(x * 0.022) * 1.3 + Math.cos(x * 0.055) * 0.75) * e;
    }

    icicles = [];
    for (let x = TOP_BLEED_X + 24; x < pw - TOP_BLEED_X - 24; x += 64 + Math.round(rand() * 48)) {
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
    grow: number,
    t: number
  ) => {
    const light = lightMode;
    const radius = Math.min(cw * 0.42, 175) * scale * (0.28 + 0.72 * grow);
    if (radius <= 2) return;

    ctx.save();
    ctx.translate(ox, oy);
    ctx.scale(sx, sy);

    const palMap: Record<AmbientThemeId, { h: string; r: string; d: string }> = {
      winter: light
        ? { h: '110,162,218', r: '92,152,216', d: '62,118,182' }
        : { h: '196,224,255', r: '235,246,255', d: '226,240,255' },
      rain: light
        ? { h: '56,158,218', r: '36,138,198', d: '24,116,176' }
        : { h: '148,197,255', r: '196,228,255', d: '214,238,255' },
      sakura: light
        ? { h: '244,114,182', r: '228,88,154', d: '212,64,132' }
        : { h: '249,168,212', r: '252,214,234', d: '253,224,238' },
      ginkgo: light
        ? { h: '224,148,28', r: '206,128,18', d: '184,104,12' }
        : { h: '251,191,36', r: '253,224,71', d: '252,211,77' },
      fireflies: light
        ? { h: '20,168,120', r: '14,148,104', d: '214,154,28' }
        : { h: '134,239,172', r: '167,243,208', d: '253,224,71' },
      lantern: light
        ? { h: '220,56,42', r: '214,136,24', d: '204,64,42' }
        : { h: '251,146,60', r: '253,224,71', d: '248,113,113' },
      cyber: light
        ? { h: '14,138,166', r: '6,162,188', d: '14,118,144' }
        : { h: '56,189,248', r: '103,232,249', d: '125,211,252' },
      stardust: { h: accentRgb, r: accentRgb, d: accentRgb },
      aurora: light
        ? { h: '20,174,156', r: '99,102,241', d: '13,148,136' }
        : { h: '94,234,212', r: '167,139,250', d: '153,246,228' },
      coffee: light
        ? { h: '180,96,36', r: '176,84,24', d: '146,72,22' }
        : { h: '245,194,143', r: '253,222,186', d: '254,243,199' },
      bubbles: light
        ? { h: '36,162,224', r: '124,96,232', d: '14,148,214' }
        : { h: '125,211,252', r: '196,181,253', d: '186,230,253' },
      osmanthus: light
        ? { h: '217,138,20', r: '234,158,28', d: '180,104,12' }
        : { h: '252,211,77', r: '254,240,138', d: '253,224,71' },
    };
    const pal = palMap[resolvedTheme];

    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, radius);
    g.addColorStop(0, `rgba(${pal.h}, ${(0.13 * grow).toFixed(3)})`);
    g.addColorStop(0.45, `rgba(${pal.h}, ${(0.05 * grow).toFixed(3)})`);
    g.addColorStop(1, `rgba(${pal.h}, 0)`);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, radius, radius);

    const rand = mulberry32(scale > 0.7 ? 137 : 419);

    if (resolvedTheme === 'winter') {
      ctx.fillStyle = `rgb(${pal.d})`;
      for (const sp of frostSpecksCache) {
        if (sp.d * scale > radius) continue;
        ctx.globalAlpha = Math.min(0.36, (1 - (sp.d * scale) / radius) * sp.a * grow);
        ctx.fillRect(sp.x * scale, sp.y * scale, sp.sz, sp.sz);
      }
      ctx.strokeStyle = `rgb(${pal.d})`;
      for (let x = 16; x < radius * 0.86; x += 11) {
        const near = 1 - x / (radius * 0.9);
        drawFractalFern(
          ctx,
          Math.round(x * 17),
          x,
          0,
          Math.PI / 2 + (rand() - 0.5) * 0.8,
          (6 + 24 * Math.pow(near, 1.25)) * scale,
          0,
          (0.12 + 0.3 * near) * grow,
          Math.min(1, grow * 1.55)
        );
      }
      for (let y = 16; y < radius * 0.52; y += 11) {
        const near = 1 - y / (radius * 0.62);
        drawFractalFern(
          ctx,
          Math.round(y * 29 + 7),
          0,
          y,
          (rand() - 0.5) * 0.8,
          (6 + 19 * Math.pow(near, 1.25)) * scale,
          0,
          (0.12 + 0.28 * near) * grow,
          Math.min(1, grow * 1.55)
        );
      }
      ctx.globalAlpha = 1;
    } else if (resolvedTheme === 'rain') {
      const targetGroup: 0 | 1 = scale > 0.7 ? 0 : 1;
      for (const d of glassDrops) {
        if (d.group !== targetGroup) continue;
        const dx = d.x * scale;
        const dy = d.y * scale;
        if (dx > radius * 0.94 || dy > radius * 0.84) continue;
        const a = grow * d.alpha;
        if (d.trail > 2) {
          const tg = ctx.createLinearGradient(dx, dy - d.trail, dx, dy);
          tg.addColorStop(0, `rgba(${pal.d}, 0)`);
          tg.addColorStop(1, `rgba(${pal.d}, ${(0.22 * a).toFixed(3)})`);
          ctx.strokeStyle = tg;
          ctx.lineWidth = d.r * 0.68;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(dx, Math.max(4, dy - d.trail));
          ctx.lineTo(dx, dy);
          ctx.stroke();
        }
        ctx.fillStyle = light
          ? `rgba(15,23,42,${(0.14 * a).toFixed(3)})`
          : `rgba(0,0,0,${(0.32 * a).toFixed(3)})`;
        ctx.beginPath();
        ctx.ellipse(dx + 0.4, dy + d.r * 0.45, d.r * 0.95, d.r * 0.85, 0, 0, Math.PI * 2);
        ctx.fill();

        const dg = ctx.createRadialGradient(
          dx - d.r * 0.2,
          dy - d.r * 0.2,
          0.3,
          dx,
          dy,
          d.r * 1.3
        );
        dg.addColorStop(0, `rgba(255,255,255,${(0.45 * a).toFixed(3)})`);
        dg.addColorStop(0.55, `rgba(${pal.h},${(0.24 * a).toFixed(3)})`);
        dg.addColorStop(1, `rgba(${pal.r},${(0.42 * a).toFixed(3)})`);
        ctx.fillStyle = dg;
        ctx.beginPath();
        ctx.ellipse(dx, dy, d.r, d.r * 1.24, 0, 0, Math.PI * 2);
        ctx.fill();

        ctx.strokeStyle = `rgba(255,255,255,${(0.55 * a).toFixed(3)})`;
        ctx.lineWidth = 0.7;
        ctx.beginPath();
        ctx.arc(dx, dy + d.r * 0.15, d.r * 0.78, 0.35, Math.PI - 0.35);
        ctx.stroke();

        ctx.fillStyle = `rgba(255,255,255,${(0.92 * a).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(dx - d.r * 0.32, dy - d.r * 0.4, Math.max(0.7, d.r * 0.34), 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (resolvedTheme === 'sakura') {
      ctx.strokeStyle = light
        ? `rgba(110,48,74,${(0.42 * grow).toFixed(3)})`
        : `rgba(218,162,190,${(0.36 * grow).toFixed(3)})`;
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
      for (const [bx, by, br] of flowers) {
        ctx.fillStyle = `rgba(${pal.h}, ${(0.22 * grow).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(bx, by, br * 1.15, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = `rgba(${pal.d}, ${(0.44 * grow).toFixed(3)})`;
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
        ctx.fillStyle = `rgba(253,224,71, ${(0.75 * grow).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(bx, by, 1.35, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (resolvedTheme === 'ginkgo') {
      const fans = [
        { x: 26 * scale, y: 20 * scale, r: 21 * scale, rot: 0.55, a: 0.28 },
        { x: 64 * scale, y: 15 * scale, r: 16 * scale, rot: 0.92, a: 0.24 },
        { x: 18 * scale, y: 50 * scale, r: 15 * scale, rot: 0.2, a: 0.22 },
        { x: 46 * scale, y: 38 * scale, r: 12 * scale, rot: 0.68, a: 0.18 },
      ];
      for (const f of fans) {
        ctx.save();
        ctx.translate(f.x, f.y);
        ctx.rotate(f.rot);
        ctx.fillStyle = `rgba(${pal.d}, ${(f.a * grow).toFixed(3)})`;
        ctx.strokeStyle = `rgba(${pal.r}, ${((f.a + 0.16) * grow).toFixed(3)})`;
        ctx.lineWidth = 0.85;
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, f.r, -0.78, 0.78);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.globalAlpha = 0.45 * grow;
        for (const va of [-0.55, -0.28, 0, 0.28, 0.55]) {
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(Math.cos(va) * f.r * 0.92, Math.sin(va) * f.r * 0.92);
          ctx.stroke();
        }
        ctx.restore();
      }
    } else if (resolvedTheme === 'cyber') {
      const traces: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
        [
          [6, 11],
          [42, 11],
          [56, 25],
          [116, 25],
        ],
        [
          [6, 18],
          [32, 18],
          [46, 32],
          [96, 32],
        ],
        [
          [6, 25],
          [22, 25],
          [36, 39],
          [72, 39],
        ],
        [
          [24, 4],
          [24, 15],
          [34, 25],
          [34, 64],
        ],
        [
          [48, 4],
          [48, 12],
          [62, 26],
          [62, 52],
        ],
      ];
      ctx.lineJoin = 'round';
      const period = lastActivity === 'streaming' ? 2.4 : lastActivity === 'thinking' ? 3.4 : 6.2;
      traces.forEach((tr, ti) => {
        ctx.strokeStyle = `rgba(${pal.d}, ${(0.28 * grow).toFixed(3)})`;
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        tr.forEach(([px, py], pi) => {
          const x = px * scale;
          const y = py * scale;
          if (pi === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();

        const end = tr[tr.length - 1];
        const vx = end[0] * scale;
        const vy = end[1] * scale;
        ctx.strokeStyle = `rgba(${pal.r}, ${(0.48 * grow).toFixed(3)})`;
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.arc(vx, vy, 2.4 * scale, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = `rgba(${pal.h}, ${(0.35 * grow).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(vx, vy, 0.9 * scale, 0, Math.PI * 2);
        ctx.fill();

        const rp = (t / period + ti * 0.24) % 1;
        if (rp < 0.45) {
          const p = rp / 0.45;
          const si = Math.min(tr.length - 2, Math.floor(p * (tr.length - 1)));
          const st = p * (tr.length - 1) - si;
          const aPt = tr[si];
          const bPt = tr[si + 1];
          const gx = (aPt[0] + (bPt[0] - aPt[0]) * st) * scale;
          const gy = (aPt[1] + (bPt[1] - aPt[1]) * st) * scale;
          const fade = Math.sin(p * Math.PI);
          const pg = ctx.createRadialGradient(gx, gy, 0, gx, gy, 5);
          pg.addColorStop(0, `rgba(${pal.r}, ${(0.75 * fade * grow).toFixed(3)})`);
          pg.addColorStop(1, `rgba(${pal.r}, 0)`);
          ctx.fillStyle = pg;
          ctx.beginPath();
          ctx.arc(gx, gy, 5, 0, Math.PI * 2);
          ctx.fill();
        }
      });
      if (scale > 0.7) {
        ctx.strokeStyle = `rgba(${pal.r}, ${(0.32 * grow).toFixed(3)})`;
        ctx.lineWidth = 0.8;
        ctx.strokeRect(78, 8, 16, 10);
        for (let k = 0; k < 4; k += 1) {
          ctx.fillStyle = `rgba(${pal.r}, ${(0.42 * grow).toFixed(3)})`;
          ctx.fillRect(80 + k * 3.6, 5.5, 1.8, 2.2);
          ctx.fillRect(80 + k * 3.6, 18.2, 1.8, 2.2);
        }
      }
    } else if (resolvedTheme === 'stardust') {
      ctx.strokeStyle = `rgba(${pal.r}, ${(0.22 * grow).toFixed(3)})`;
      ctx.lineWidth = 0.75;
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
      const stars: ReadonlyArray<readonly [number, number, number]> = [
        [26, 16, 1.8],
        [52, 22, 1.3],
        [44, 46, 1.5],
        [82, 18, 1.2],
        [74, 42, 1.6],
        [22, 54, 1.2],
      ];
      ctx.strokeStyle = `rgba(${pal.d}, ${(0.22 * grow).toFixed(3)})`;
      ctx.beginPath();
      ctx.moveTo(26 * scale, 16 * scale);
      ctx.lineTo(52 * scale, 22 * scale);
      ctx.lineTo(74 * scale, 42 * scale);
      ctx.lineTo(44 * scale, 46 * scale);
      ctx.lineTo(26 * scale, 16 * scale);
      ctx.stroke();
      for (const [sx2, sy2, sr] of stars) {
        const tw = 0.65 + 0.35 * Math.sin(t * 2 + sx2);
        ctx.fillStyle = `rgba(${pal.r}, ${(0.72 * tw * grow).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(sx2 * scale, sy2 * scale, sr * scale, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (resolvedTheme === 'lantern') {
      ctx.strokeStyle = `rgba(${pal.r}, ${(0.36 * grow).toFixed(3)})`;
      ctx.lineWidth = 0.95;
      const u = 11 * scale;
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
      for (let i = 0; i < 14; i += 1) {
        ctx.fillStyle = `rgba(${pal.r}, ${(0.48 * grow).toFixed(3)})`;
        ctx.fillRect(10 + rand() * radius * 0.68, 8 + rand() * radius * 0.48, 1.6, 1.6);
      }
    } else if (resolvedTheme === 'osmanthus') {
      ctx.strokeStyle = light
        ? `rgba(110,82,36,${(0.38 * grow).toFixed(3)})`
        : `rgba(210,188,128,${(0.32 * grow).toFixed(3)})`;
      ctx.lineWidth = 1.4 * scale;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(-2, 12);
      ctx.quadraticCurveTo(radius * 0.34, 16, radius * 0.72, 34);
      ctx.stroke();
      ctx.lineWidth = 0.9 * scale;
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
      for (const [cx2, cy2] of clusters) {
        for (let k = 0; k < 5; k += 1) {
          const ox2 = cx2 + (rand() - 0.5) * 14;
          const oy2 = cy2 + (rand() - 0.5) * 10;
          ctx.fillStyle = `rgba(${pal.r}, ${(0.55 * grow).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(ox2, oy2, 1.9, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    } else if (resolvedTheme === 'bubbles') {
      ctx.strokeStyle = `rgba(${pal.d}, ${(0.24 * grow).toFixed(3)})`;
      ctx.lineWidth = 0.85;
      for (let i = 0; i < 5; i += 1) {
        const cx2 = 16 + i * 20 * scale;
        const cy2 = 14 + ((i * 19) % 28) * scale;
        ctx.beginPath();
        ctx.ellipse(
          cx2,
          cy2,
          (11 + (i % 3) * 4) * scale,
          (6 + (i % 2) * 3) * scale,
          0.3 + i * 0.4,
          0,
          Math.PI * 2
        );
        ctx.stroke();
      }
    } else if (resolvedTheme === 'fireflies') {
      ctx.strokeStyle = `rgba(${pal.r}, ${(0.28 * grow).toFixed(3)})`;
      ctx.lineWidth = 1.05;
      for (let i = 0; i < 6; i += 1) {
        const bx = 6 + i * 13 * scale;
        const sw = Math.sin(t * 0.9 + i) * 2.5;
        ctx.beginPath();
        ctx.moveTo(bx, 0);
        ctx.quadraticCurveTo(bx + 7 + sw, 26 * scale, bx - 4 + i * 3.5 + sw, 56 * scale);
        ctx.stroke();
      }
      for (let i = 0; i < 8; i += 1) {
        ctx.fillStyle = `rgba(${pal.d}, ${(0.5 * grow).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(10 + rand() * radius * 0.58, 10 + rand() * radius * 0.42, 1.3, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (resolvedTheme === 'coffee') {
      ctx.strokeStyle = `rgba(${pal.r}, ${(0.22 * grow).toFixed(3)})`;
      ctx.lineWidth = 0.9;
      for (const rr of [20, 34, 52]) {
        ctx.beginPath();
        ctx.arc(6, 6, rr * scale, 0.05, Math.PI * 0.47);
        ctx.stroke();
      }
    } else if (resolvedTheme === 'aurora') {
      for (let k = 0; k < 10; k += 1) {
        const tw = 0.45 + 0.55 * Math.sin(t * 1.8 + k * 1.3);
        ctx.fillStyle = `rgba(${pal.d}, ${(0.55 * tw * grow).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(10 + rand() * radius * 0.72, 10 + rand() * radius * 0.55, 0.9 + rand() * 0.7, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    const rimGrad = ctx.createRadialGradient(0, 0, 0, 0, 0, radius * 0.92);
    rimGrad.addColorStop(0, `rgba(${pal.r}, ${(0.46 * grow).toFixed(3)})`);
    rimGrad.addColorStop(1, `rgba(${pal.r}, 0)`);
    ctx.strokeStyle = rimGrad;
    ctx.lineWidth = 1;
    const rCorner = Math.min(Math.max(8, lastRadius), radius);
    ctx.beginPath();
    ctx.moveTo(radius * 0.9, 0.5);
    ctx.lineTo(rCorner, 0.5);
    ctx.arc(rCorner, rCorner, Math.max(0.5, rCorner - 0.5), -Math.PI / 2, Math.PI, true);
    ctx.lineTo(0.5, radius * 0.9);
    ctx.stroke();

    ctx.restore();
  };

  const drawCorners = (t = 0) => {
    if (!cornerCtx) return;
    cornerCtx.clearRect(0, 0, cw, ch);
    if (!ambientConfig.corners || currentGrow < 0.01) return;
    drawCornerMicroArt(cornerCtx, cw, 0, -1, 1, 1, currentGrow, t);
    drawCornerMicroArt(cornerCtx, 0, ch, 1, -1, 0.45, currentGrow, t);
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
        r: 1.5 + Math.random() * 1.5,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 4.5,
        life: 0,
        maxLife: 0.72 + Math.random() * 0.55,
        shade: Math.floor(Math.random() * 3),
        fw: false,
      });
    }
    if (puffs.length > 64) {
      puffs.splice(0, puffs.length - 64);
    }
  };

  const triggerCelebration = (anchorX?: number) => {
    if (isReducedMotion()) return;
    if (resolvedTheme === 'lantern') {
      const cx = anchorX !== undefined ? Math.max(84, Math.min(pw - 84, anchorX)) : pw * 0.5;
      for (let i = 0; i < 16; i += 1) {
        const a = (i / 16) * Math.PI * 2;
        const spd = 24 + Math.random() * 32;
        puffs.push({
          kind: 'lantern',
          x: cx,
          y: 54,
          vx: Math.cos(a) * spd,
          vy: Math.sin(a) * spd,
          r: 1.5 + Math.random() * 1.2,
          rot: 0,
          vrot: 0,
          life: 0,
          maxLife: 0.85 + Math.random() * 0.3,
          shade: i % 2,
          fw: true,
        });
      }
    } else {
      triggerPuff(16, 1.05, anchorX ?? pw * 0.5);
    }
  };

  const resetThemeVisuals = () => {
    resolvedTheme = resolveAmbientTheme(ambientConfig.theme);
    buildSprites();
    initSculptures();
    motes = [];
    puffs = [];
    ripples = [];
    headPetalUntil[0] = 0;
    headPetalUntil[1] = 0;
    headPetalUntil[2] = 0;
    lastFireflyTarget = null;

    const counts: Record<AmbientThemeId, number> = {
      winter: 22,
      rain: 20,
      sakura: 12,
      ginkgo: 9,
      fireflies: 9,
      lantern: 16,
      cyber: 12,
      stardust: 20,
      aurora: 16,
      coffee: 5,
      bubbles: 9,
      osmanthus: 14,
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
    }
    lastActivity = activity;

    const pace = activity === 'streaming' ? 1.3 : activity === 'thinking' ? 0.8 : 1;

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

      // Fireflies: feed closest firefly track-local position to pets for real eye tracking
      if (resolvedTheme === 'fireflies' && nowPerf - lastFireflySyncMs > 180) {
        lastFireflySyncMs = nowPerf;
        const lead = linkedActors[0];
        const leadCanvasX = lead.x + trackOffset;
        let bestDist = 115;
        let bestTarget: { x: number; y: number } | null = null;
        for (const m of motes) {
          const d = Math.hypot(m.x - leadCanvasX, m.y - (RIDGE_Y - 20));
          if (d < bestDist) {
            bestDist = d;
            bestTarget = { x: m.x - trackOffset, y: Math.max(0, RIDGE_Y - m.y) };
          }
        }
        lastFireflyTarget = bestTarget;
        syncPetLink();
      }
    }

    // --- SCULPTURAL THEME BORDERS ---

    // A. AURORA: Volumetric vertical silk light curtains
    if (resolvedTheme === 'aurora') {
      const cols = 42;
      const span = Math.max(80, pw - TOP_BLEED_X * 2);
      const colW = span / cols + 12;
      if (sprites.auroraStrip) {
        const prevAlpha = ctx.globalAlpha;
        for (let i = 0; i < cols; i += 1) {
          const f = i / (cols - 1);
          const x = TOP_BLEED_X + f * span;
          const edge = Math.sin(f * Math.PI);
          const wave1 = Math.sin(f * 5.2 + t * 0.45) * 14;
          const wave2 = Math.cos(f * 8.4 - t * 0.35) * 7;
          const topY = 38 + wave1 + wave2;
          const curtainH = (56 + Math.sin(f * 11 + t * 0.7) * 14) * edge;
          const shimmer = 0.55 + 0.45 * Math.sin(f * 17 + t * 0.9);
          const aMax = (light ? 0.14 : 0.2) * edge * shimmer;
          ctx.globalAlpha = aMax;
          ctx.drawImage(sprites.auroraStrip, x - 6, topY, colW, curtainH);
        }
        ctx.globalAlpha = prevAlpha;
      } else {
        for (let i = 0; i < cols; i += 1) {
          const f = i / (cols - 1);
          const x = TOP_BLEED_X + f * span;
          const edge = Math.sin(f * Math.PI);
          const wave1 = Math.sin(f * 5.2 + t * 0.45) * 14;
          const wave2 = Math.cos(f * 8.4 - t * 0.35) * 7;
          const topY = 38 + wave1 + wave2;
          const curtainH = (56 + Math.sin(f * 11 + t * 0.7) * 14) * edge;
          const shimmer = 0.55 + 0.45 * Math.sin(f * 17 + t * 0.9);
          const aMax = (light ? 0.14 : 0.2) * edge * shimmer;
          const cg = ctx.createLinearGradient(x, topY, x, topY + curtainH);
          const cTop = light ? '139,92,246' : '167,139,250';
          const cMid = light ? '14,165,233' : '56,189,248';
          const cBot = light ? '16,185,129' : '52,211,153';
          cg.addColorStop(0, `rgba(${cTop}, 0)`);
          cg.addColorStop(0.28, `rgba(${cTop}, ${(aMax * 0.7).toFixed(3)})`);
          cg.addColorStop(0.62, `rgba(${cMid}, ${(aMax * 0.95).toFixed(3)})`);
          cg.addColorStop(0.86, `rgba(${cBot}, ${(aMax * 0.75).toFixed(3)})`);
          cg.addColorStop(1, `rgba(${cBot}, 0)`);
          ctx.fillStyle = cg;
          ctx.fillRect(x - 6, topY, colW, curtainH);
        }
      }
    }

    // B. WINTER: Sculptural white-to-ice-blue snow drift + hanging crystalline micro-icicles
    if (resolvedTheme === 'winter' && snowBase.length === pw) {
      for (let i = footprints.length - 1; i >= 0; i -= 1) {
        footprints[i].age += dt;
        if (footprints[i].age > 6.0) footprints.splice(i, 1);
      }
      for (const ic of icicles) {
        const ig = ctx.createLinearGradient(ic.x, RIDGE_Y, ic.x, RIDGE_Y + ic.len);
        ig.addColorStop(0, light ? 'rgba(186,220,248,0.88)' : 'rgba(232,244,255,0.84)');
        ig.addColorStop(1, light ? 'rgba(110,168,224,0.18)' : 'rgba(196,224,255,0.16)');
        ctx.fillStyle = ig;
        ctx.beginPath();
        ctx.moveTo(ic.x - ic.w * 0.5, RIDGE_Y);
        ctx.lineTo(ic.x + ic.w * 0.5, RIDGE_Y);
        ctx.lineTo(ic.x, RIDGE_Y + ic.len);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.75)';
        ctx.lineWidth = 0.6;
        ctx.beginPath();
        ctx.moveTo(ic.x - ic.w * 0.35, RIDGE_Y + 0.5);
        ctx.lineTo(ic.x, RIDGE_Y + ic.len);
        ctx.stroke();
      }

      const sg = ctx.createLinearGradient(0, RIDGE_Y - 7, 0, RIDGE_Y + 2);
      sg.addColorStop(0, light ? 'rgba(242,249,255,0.98)' : 'rgba(255,255,255,0.97)');
      sg.addColorStop(1, light ? 'rgba(168,204,240,0.94)' : 'rgba(202,222,246,0.94)');
      ctx.fillStyle = sg;
      ctx.beginPath();
      ctx.moveTo(TOP_BLEED_X + 6, RIDGE_Y + 1);
      for (let x = TOP_BLEED_X + 6; x < pw - TOP_BLEED_X - 6; x += 2) {
        let h = snowBase[x];
        for (const fp of footprints) {
          const dx = x - fp.x;
          if (Math.abs(dx) < 6) {
            h = Math.max(
              0.6,
              h - fp.depth * Math.max(0, 1 - fp.age / 6.0) * (1 - Math.abs(dx) / 6)
            );
          }
        }
        ctx.lineTo(x, RIDGE_Y + 0.5 - h);
      }
      ctx.lineTo(pw - TOP_BLEED_X - 6, RIDGE_Y + 1);
      ctx.closePath();
      ctx.fill();
      for (const fp of footprints) {
        const fa = Math.max(0, 1 - fp.age / 6.0) * 0.35;
        ctx.fillStyle = light
          ? `rgba(82,136,196,${fa.toFixed(3)})`
          : `rgba(130,174,224,${fa.toFixed(3)})`;
        ctx.beginPath();
        ctx.ellipse(fp.x, RIDGE_Y - 1.2, 4.2, 1.3, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      if (light) {
        ctx.strokeStyle = 'rgba(92,152,216,0.4)';
        ctx.lineWidth = 0.75;
        ctx.stroke();
      }
    }

    // C. RAIN: Thin glossy water film + 5 swelling hanging eave raindrops
    if (resolvedTheme === 'rain') {
      const film = ctx.createLinearGradient(TOP_BLEED_X + 10, RIDGE_Y, pw - TOP_BLEED_X - 10, RIDGE_Y);
      const fRgb = light ? '56,158,218' : '186,230,253';
      film.addColorStop(0, `rgba(${fRgb}, 0)`);
      film.addColorStop(0.2, `rgba(${fRgb}, 0.34)`);
      film.addColorStop(0.8, `rgba(${fRgb}, 0.34)`);
      film.addColorStop(1, `rgba(${fRgb}, 0)`);
      ctx.fillStyle = film;
      ctx.fillRect(TOP_BLEED_X + 10, RIDGE_Y - 0.5, Math.max(10, pw - TOP_BLEED_X * 2 - 20), 1.4);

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
            for (const lf of leafBed) {
              if (lf.kickedCooldown > 3.6) continue;
              bctx.save();
              bctx.translate(lf.x, lf.y);
              bctx.rotate(lf.rot);
              bctx.shadowColor = light ? 'rgba(120,60,10,0.16)' : 'rgba(0,0,0,0.34)';
              bctx.shadowBlur = 3;
              bctx.shadowOffsetY = 1;
              const sz = 17 * lf.scale;
              bctx.drawImage(sprites.ginkgo[lf.shade % sprites.ginkgo.length], -sz / 2, -sz * 0.65, sz, sz);
              bctx.restore();
            }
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
        for (const lf of leafBed) {
          if (lf.kickedCooldown > 3.6) continue;
          ctx.save();
          ctx.translate(lf.x, lf.y);
          ctx.rotate(lf.rot);
          ctx.shadowColor = light ? 'rgba(120,60,10,0.16)' : 'rgba(0,0,0,0.34)';
          ctx.shadowBlur = 3;
          ctx.shadowOffsetY = 1;
          const sz = 17 * lf.scale;
          ctx.drawImage(sprites.ginkgo[lf.shade % sprites.ginkgo.length], -sz / 2, -sz * 0.65, sz, sz);
          ctx.restore();
        }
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
      const x0 = TOP_BLEED_X + 14;
      const x1 = pw - TOP_BLEED_X - 14;
      const bg = ctx.createLinearGradient(x0, RIDGE_Y, x1, RIDGE_Y);
      bg.addColorStop(0, `rgba(${cRgb}, 0)`);
      bg.addColorStop(0.15, `rgba(${cRgb}, 0.22)`);
      bg.addColorStop(0.85, `rgba(${cRgb}, 0.22)`);
      bg.addColorStop(1, `rgba(${cRgb}, 0)`);
      ctx.fillStyle = bg;
      ctx.fillRect(x0, RIDGE_Y - 0.5, Math.max(10, x1 - x0), 1.1);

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
      const cRgb = light ? '180,96,36' : '253,216,162';
      const x0 = TOP_BLEED_X + 16;
      const x1 = pw - TOP_BLEED_X - 16;
      const lg = ctx.createLinearGradient(x0, RIDGE_Y, x1, RIDGE_Y);
      lg.addColorStop(0, `rgba(${cRgb}, 0)`);
      lg.addColorStop(0.3, `rgba(${cRgb}, 0.28)`);
      lg.addColorStop(0.7, `rgba(${cRgb}, 0.28)`);
      lg.addColorStop(1, `rgba(${cRgb}, 0)`);
      ctx.fillStyle = lg;
      ctx.fillRect(x0, RIDGE_Y - 1, Math.max(10, x1 - x0), 1.5);
    }

    // J. OSMANTHUS: Crescent moon + silken drifting cloud veil
    if (resolvedTheme === 'osmanthus') {
      const mx = pw - TOP_BLEED_X - 48;
      const my = 44;
      const mg = ctx.createRadialGradient(mx, my, 4, mx, my, 40);
      mg.addColorStop(0, light ? 'rgba(234,158,28,0.24)' : 'rgba(254,240,138,0.3)');
      mg.addColorStop(1, 'rgba(254,240,138,0)');
      ctx.fillStyle = mg;
      ctx.beginPath();
      ctx.arc(mx, my, 40, 0, Math.PI * 2);
      ctx.fill();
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

    // K. LANTERN: Two swaying outer-shoulder micro-lanterns + warm ground light pool under main pet
    if (resolvedTheme === 'lantern') {
      drawMicroLantern(ctx, 18, RIDGE_Y + 1, Math.sin(t * 1.4) * 0.065, light, sprites.microLantern);
      drawMicroLantern(
        ctx,
        pw - 18,
        RIDGE_Y + 1,
        Math.sin(t * 1.4 + 1.1) * 0.065,
        light,
        sprites.microLantern
      );
      if (linkedActors.length > 0) {
        const lead = linkedActors[0];
        const lx = lead.x + trackOffset + lead.facing * 16;
        if (sprites.lanternGroundGlow && typeof ctx.drawImage === 'function') {
          ctx.drawImage(sprites.lanternGroundGlow, lx - 28, RIDGE_Y - 11, 56, 20);
        } else {
          const lp = ctx.createRadialGradient(lx, RIDGE_Y - 1, 1, lx, RIDGE_Y - 1, 26);
          lp.addColorStop(0, light ? 'rgba(234,88,12,0.22)' : 'rgba(253,224,71,0.34)');
          lp.addColorStop(1, 'rgba(253,224,71,0)');
          ctx.fillStyle = lp;
          ctx.beginPath();
          ctx.ellipse(lx, RIDGE_Y - 1, 26, 9, 0, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }

    // L. STARDUST / WAITING: Delicate luminous horizon line
    if (resolvedTheme === 'stardust' || activity === 'waiting') {
      const lc = activity === 'waiting' ? (light ? '217,119,6' : '251,191,36') : accentRgb;
      const pa =
        activity === 'waiting' ? 0.24 + 0.14 * Math.sin(t * 3.2) : 0.22 + 0.06 * Math.sin(t * 1.8);
      const x0 = TOP_BLEED_X + 12;
      const x1 = pw - TOP_BLEED_X - 12;
      const lg = ctx.createLinearGradient(x0, RIDGE_Y, x1, RIDGE_Y);
      lg.addColorStop(0, `rgba(${lc}, 0)`);
      lg.addColorStop(0.25, `rgba(${lc}, ${pa.toFixed(3)})`);
      lg.addColorStop(0.75, `rgba(${lc}, ${pa.toFixed(3)})`);
      lg.addColorStop(1, `rgba(${lc}, 0)`);
      ctx.fillStyle = lg;
      ctx.fillRect(x0, RIDGE_Y - 0.8, Math.max(10, x1 - x0), 1.5);
    }

    if (isAmbientMotionPaused()) {
      return;
    }

    // --- LIVING PARTICLES ---
    for (let i = 0; i < motes.length; i += 1) {
      const m = motes[i];
      const da = m.depth === 0 ? 0.5 : 0.94;

      if (resolvedTheme === 'winter') {
        m.x += (m.vx + Math.sin(t * 1.1 + m.ph) * 6) * dt * pace;
        m.y += m.vy * dt * pace;
        m.rot += m.vrot * dt;
        if (m.y >= RIDGE_Y - 2) {
          motes[i] = spawnMote(false);
          continue;
        }
        if (m.x < TOP_BLEED_X) m.x = pw - TOP_BLEED_X;
        if (m.x > pw - TOP_BLEED_X) m.x = TOP_BLEED_X;
        ctx.save();
        ctx.translate(m.x, m.y);
        ctx.globalAlpha = da * Math.min(1, (m.y + 10) / 22);
        if (m.crystal && sprites.snowCrystal) {
          ctx.rotate(m.rot);
          const sz = 13 * m.scale;
          ctx.drawImage(sprites.snowCrystal, -sz / 2, -sz / 2, sz, sz);
        } else {
          ctx.fillStyle = light ? '#6d9ec8' : '#ffffff';
          ctx.beginPath();
          ctx.arc(0, 0, 1.6 * m.scale, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      } else if (resolvedTheme === 'rain') {
        m.x += m.vx * dt * pace;
        m.y += m.vy * dt * pace;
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
        ctx.strokeStyle = light
          ? `rgba(36,138,198,${(0.3 * da).toFixed(3)})`
          : `rgba(204,232,255,${(0.36 * da).toFixed(3)})`;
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
        let caught = false;
        for (const a of linkedActors) {
          const ax = a.x + trackOffset;
          const headY = RIDGE_Y - 28 - a.y;
          if (nowPerf >= headPetalUntil[a.id] && Math.abs(m.x - ax) < 11 && Math.abs(m.y - headY) < 6) {
            headPetalUntil[a.id] = nowPerf + 5_500;
            syncPetLink();
            motes[i] = spawnMote(false);
            caught = true;
            break;
          }
        }
        if (caught) continue;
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
          if (d > 14 && d < 105) {
            m.vx += (dx / d) * 11 * dt;
            m.vy += (dy / d) * 8 * dt;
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
          ctx.strokeStyle = `rgba(${rgb}, ${(0.2 * glow * da).toFixed(3)})`;
          ctx.lineWidth = m.r * 0.7;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(m.trail[0].x, m.trail[0].y);
          for (let k = 1; k < m.trail.length; k += 1) {
            ctx.lineTo(m.trail[k].x, m.trail[k].y);
          }
          ctx.stroke();
        }
        const hr = m.r * (4.2 + glow * 2.2);
        const glowSprite = m.warm ? sprites.fireflyWarmGlow : sprites.fireflyCoolGlow;
        if (glowSprite) {
          const prevAlpha = ctx.globalAlpha;
          ctx.globalAlpha = glow * da;
          ctx.drawImage(glowSprite, m.x - hr, m.y - hr, hr * 2, hr * 2);
          ctx.globalAlpha = prevAlpha;
        } else {
          const rg = ctx.createRadialGradient(m.x, m.y, 0, m.x, m.y, hr);
          rg.addColorStop(0, `rgba(${rgb}, ${(0.82 * glow * da).toFixed(3)})`);
          rg.addColorStop(0.35, `rgba(${rgb}, ${(0.26 * glow * da).toFixed(3)})`);
          rg.addColorStop(1, `rgba(${rgb}, 0)`);
          ctx.fillStyle = rg;
          ctx.beginPath();
          ctx.arc(m.x, m.y, hr, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = `rgba(255,255,244,${(0.95 * glow * da).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(m.x, m.y, m.r * 0.62, 0, Math.PI * 2);
        ctx.fill();
      } else if (resolvedTheme === 'stardust' || resolvedTheme === 'cyber') {
        m.x += (m.vx + Math.sin(t * 1.1 + m.ph) * 4.5) * dt * pace;
        m.y += m.vy * dt * pace;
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
          drawFourPointStar(ctx, m.x, m.y, m.r, `rgba(${rgb}, ${a.toFixed(3)})`);
        } else {
          ctx.fillStyle = `rgba(${rgb}, ${a.toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (resolvedTheme === 'aurora') {
        m.y += m.vy * dt;
        if (m.y < 12) m.y = RIDGE_Y - 24;
        const tw = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * 1.8 + m.ph));
        ctx.fillStyle = light
          ? `rgba(79,70,229,${(0.52 * tw).toFixed(3)})`
          : `rgba(224,242,254,${(0.78 * tw).toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
        ctx.fill();
      } else if (resolvedTheme === 'coffee') {
        m.age += dt;
        if (m.age >= m.maxAge) {
          motes[i] = spawnMote(false);
          continue;
        }
        const p = m.age / m.maxAge;
        const alpha = Math.sin(p * Math.PI);
        const rgb = light ? '146,78,34' : '254,240,218';
        const topY = RIDGE_Y - 14 - p * 74;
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
      } else if (resolvedTheme === 'lantern') {
        m.x += (m.vx + Math.sin(t * 1.2 + m.ph) * 5) * dt * pace;
        m.y += m.vy * dt * pace;
        if (m.y < 12 || m.x < TOP_BLEED_X || m.x > pw - TOP_BLEED_X) {
          motes[i] = spawnMote(false);
          continue;
        }
        const lifeA = Math.sin(Math.min(1, (RIDGE_Y - m.y) / (RIDGE_Y - 12)) * Math.PI);
        const glowSprite = m.gold ? sprites.lanternGoldGlow : sprites.lanternRedGlow;
        const rad = m.r * 3.0;
        if (glowSprite) {
          const prevAlpha = ctx.globalAlpha;
          ctx.globalAlpha = lifeA * da;
          ctx.drawImage(glowSprite, m.x - rad, m.y - rad, rad * 2, rad * 2);
          ctx.globalAlpha = prevAlpha;
        } else {
          const rgb = m.gold
            ? light
              ? '217,119,6'
              : '253,224,71'
            : light
              ? '220,38,38'
              : '251,146,60';
          const rg = ctx.createRadialGradient(m.x, m.y, 0, m.x, m.y, rad);
          rg.addColorStop(0, `rgba(${rgb}, ${(0.78 * lifeA * da).toFixed(3)})`);
          rg.addColorStop(1, `rgba(${rgb}, 0)`);
          ctx.fillStyle = rg;
          ctx.beginPath();
          ctx.arc(m.x, m.y, rad, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (resolvedTheme === 'osmanthus') {
        m.x += (m.vx + Math.sin(t * 1.2 + m.ph) * 7) * dt * pace;
        m.y += m.vy * dt * pace;
        m.rot += m.vrot * dt;
        let caught = false;
        for (const a of linkedActors) {
          const ax = a.x + trackOffset;
          const headY = RIDGE_Y - 28 - a.y;
          if (nowPerf >= headPetalUntil[a.id] && Math.abs(m.x - ax) < 11 && Math.abs(m.y - headY) < 6) {
            headPetalUntil[a.id] = nowPerf + 5_500;
            syncPetLink();
            motes[i] = spawnMote(false);
            caught = true;
            break;
          }
        }
        if (caught) continue;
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
      p.vy += (p.fw ? 34 : 52) * dt;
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
      } else if (p.kind === 'lantern') {
        const cols = light ? ['217,119,6', '220,38,38'] : ['253,224,71', '251,146,60'];
        drawFourPointStar(ctx, p.x, p.y, p.r, `rgba(${cols[p.shade % 2]}, ${a.toFixed(3)})`);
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

  const scheduleNextFrame = (waitMs: number) => {
    if (isStale() || !activeRunning || !stageAnchored || !surfaceInViewport || document.hidden) {
      return;
    }
    if (waitMs >= 16 && typeof window.setTimeout === 'function') {
      if (paceTimer === null && rafId === null) {
        paceTimer = window.setTimeout(() => {
          paceTimer = null;
          if (
            isStale() ||
            !activeRunning ||
            !stageAnchored ||
            !surfaceInViewport ||
            document.hidden ||
            rafId !== null
          ) {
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
    if (isStale() || !activeRunning || !stageAnchored || !surfaceInViewport || document.hidden) {
      return;
    }
    if (isAmbientMotionPaused()) {
      drawCorners(0);
      drawTopLayer(0, 0, getPetBridge()?.getLiveSnapshot() ?? null);
      return;
    }

    const hasBurst =
      puffs.length > 0 ||
      ripples.length > 0 ||
      (resolvedTheme !== 'winter' && Math.abs(targetGrow - currentGrow) > 0.004) ||
      resolvedTheme === 'rain';
    const minInterval = hasBurst ? 16 : 32;

    if (lastDrawMs > 0 && nowMs - lastDrawMs < minInterval) {
      scheduleNextFrame(minInterval - (nowMs - lastDrawMs));
      return;
    }

    const dt = lastFrameMs > 0 ? Math.min(0.05, (nowMs - lastFrameMs) / 1000) : 0.016;
    lastFrameMs = nowMs;
    lastDrawMs = nowMs;
    const t = nowMs / 1000;

    // 1. Update corner micro-art only when animating
    let cornerDirty = false;
    const dg = targetGrow - currentGrow;
    if (Math.abs(dg) > 0.003) {
      currentGrow += dg * Math.min(1, dt * (dg > 0 ? 1.4 : 4.0));
      cornerDirty = true;
    } else if (currentGrow !== targetGrow) {
      currentGrow = targetGrow;
      cornerDirty = true;
    }

    if (ambientConfig.corners) {
      if (resolvedTheme === 'rain') {
        const dropLimitY = Math.max(52, ch - 6);
        for (const d of glassDrops) {
          if (d.slide > 0) {
            d.slide -= dt;
            d.y += 11 * dt;
            d.trail = Math.min(18, d.trail + 9 * dt);
            cornerDirty = true;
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
      } else if (
        resolvedTheme === 'cyber' ||
        resolvedTheme === 'stardust' ||
        resolvedTheme === 'fireflies' ||
        resolvedTheme === 'aurora'
      ) {
        cornerDirty = true;
      }
    }
    if (cornerDirty) {
      if (resolvedTheme !== 'winter' || currentGrow === targetGrow || nowMs - lastWinterCornerDrawMs >= 60) {
        lastWinterCornerDrawMs = nowMs;
        drawCorners(t);
      }
    }

    // 2. Draw sculptural border + living particles + pet links
    drawTopLayer(dt, t, getPetBridge()?.getLiveSnapshot() ?? null);

    scheduleNextFrame(hasBurst ? 0 : minInterval);
  };

  const ensureLoopRunning = () => {
    if (isStale() || !activeRunning || !stageAnchored || !surfaceInViewport || document.hidden) {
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
      rafId = window.requestAnimationFrame(step);
    }
  };

  const setStageAnchored = (anchored: boolean) => {
    if (!stageEl) return;
    stageAnchored = anchored;
    stageEl.setAttribute('data-anchored', anchored ? 'true' : 'false');
    if (anchored) {
      ensureLoopRunning();
    } else {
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
    if (!isComposerSurfaceVisible(el)) {
      if (stageAnchored) setStageAnchored(false);
      syncSplitOverlayWatch(el);
      scheduleDiscover();
      return;
    }

    const r = el.getBoundingClientRect();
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
    try {
      const parsed = parseFloat(window.getComputedStyle(el).borderTopLeftRadius || '18');
      if (Number.isFinite(parsed) && parsed >= 0) {
        nextRadius = Math.min(28, Math.round(parsed));
      }
    } catch {
      // Keep previous radius.
    }

    const posChanged =
      Math.abs(nextLeft - lastLeft) > 0.5 ||
      Math.abs(nextTop - lastTop) > 0.5 ||
      nextRadius !== lastRadius;
    const widthChanged = Math.abs(nextW - lastW) > 0.5;
    const heightChanged = Math.abs(nextH - lastH) > 0.5;
    const sizeChanged = widthChanged || heightChanged;

    if (posChanged || sizeChanged) {
      lastLeft = nextLeft;
      lastTop = nextTop;
      lastW = nextW;
      lastH = nextH;
      lastRadius = nextRadius;
      stageEl.style.left = `${nextLeft}px`;
      stageEl.style.top = `${nextTop}px`;
      stageEl.style.width = `${nextW}px`;
      stageEl.style.height = `${nextH}px`;
      stageEl.style.setProperty('--agt-amb-radius', `${nextRadius}px`);
    }

    if (sizeChanged || !cornerCtx || !topCtx) {
      const needTopInit = widthChanged || !topCtx;
      cw = Math.max(120, nextW);
      ch = Math.max(40, nextH);
      if (sizeChanged || !cornerCtx) {
        cornerCtx = setupCanvas(cornerCanvas, cw, ch);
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
    const txt = readEditorPlainText(currentEditorEl);
    const len = txt.length;
    targetGrow = 1 - Math.min(1, len / 24) * 0.94;
  };

  const onEditorInput = () => {
    if (isStale() || !activeRunning) return;
    const txt = readEditorPlainText(currentEditorEl);
    const len = txt.length;
    targetGrow = 1 - Math.min(1, len / 24) * 0.94;
    const now = performance.now();
    if (len > 0 && now - lastTypePuffMs > 120) {
      lastTypePuffMs = now;
      triggerPuff(4, 0.62);
    }
    ensureLoopRunning();
  };

  const onEditorKeydown = (e: KeyboardEvent) => {
    if (isStale() || !activeRunning || e.isComposing) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const txt = readEditorPlainText(currentEditorEl).trim();
      if (txt.length > 0) {
        targetGrow = 1;
        triggerPuff(14, 1.0);
        ensureLoopRunning();
      }
    }
  };

  const detachEditorListeners = () => {
    if (!currentEditorEl) return;
    currentEditorEl.removeEventListener('input', onEditorInput);
    currentEditorEl.removeEventListener('keydown', onEditorKeydown);
    currentEditorEl = null;
  };

  const onDocClick = (e: MouseEvent) => {
    if (!activeRunning) return;
    const target = e.target instanceof Element ? e.target : null;
    if (matchesAnySelector(target, SELECTORS.sendButtons)) {
      const txt = readEditorPlainText(currentEditorEl).trim();
      if (txt.length > 0) {
        targetGrow = 1;
        triggerPuff(14, 1.0);
        ensureLoopRunning();
      }
    }
  };

  const onPointerMove = (e: PointerEvent) => {
    if (!activeRunning || resolvedTheme !== 'fireflies' || !stageAnchored) {
      pointerActive = false;
      return;
    }
    const lx = e.clientX - (lastLeft - TOP_BLEED_X);
    const ly = e.clientY - (lastTop - RIDGE_Y);
    pointerLocalX = lx;
    pointerLocalY = ly;
    pointerActive = lx >= 0 && lx <= pw && ly >= 0 && ly <= ph;
  };

  const onVisibilityChange = () => {
    if (!activeRunning) return;
    if (document.hidden) {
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

  const LAYOUT_TRANSITION_PROPS = new Set([
    'width',
    'height',
    'transform',
    'left',
    'right',
    'top',
    'bottom',
    'margin-left',
    'margin-right',
    'padding-left',
    'padding-right',
    'flex-basis',
  ]);

  const onDocTransitionEnd = (e: TransitionEvent) => {
    if (!activeRunning) return;
    if (e.propertyName && !LAYOUT_TRANSITION_PROPS.has(e.propertyName)) return;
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
    stageEl.setAttribute('aria-hidden', 'true');

    cornersWrapEl = document.createElement('div');
    cornersWrapEl.className = 'agt-amb-corners';
    cornerCanvas = document.createElement('canvas');
    cornersWrapEl.appendChild(cornerCanvas);
    cornersWrapEl.style.display = ambientConfig.corners ? '' : 'none';

    const topWrap = document.createElement('div');
    topWrap.className = 'agt-amb-top';
    topCanvas = document.createElement('canvas');
    topWrap.appendChild(topCanvas);

    stageEl.append(cornersWrapEl, topWrap);

    lightMode = resolveThemeMode() === 'light';
    resetThemeVisuals();

    document.addEventListener('click', onDocClick);
    document.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('transitionend', onDocTransitionEnd, { passive: true });
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('resize', onWindowResize);

    if (typeof MutationObserver === 'function') {
      if (document.body) {
        unsubBodyDom = subscribeBodyChildList(() => {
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
        });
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
            ensureLoopRunning();
          });
        },
        {
          htmlAttributes: ['data-agt-theme', 'data-agt-perf-relief', 'class', 'style'],
          bodyAttributes: ['class'],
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

    document.removeEventListener('click', onDocClick);
    document.removeEventListener('pointermove', onPointerMove);
    document.removeEventListener('transitionend', onDocTransitionEnd);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('resize', onWindowResize);

    stageEl?.remove();
    stageEl = null;
    cornersWrapEl = null;
    cornerCanvas = null;
    topCanvas = null;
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
