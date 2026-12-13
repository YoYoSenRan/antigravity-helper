import { formatCacheHitPct } from './context.ts';
import {
  formatProgressTurnClock,
  type ProgressStepItem,
  type TurnProgressPhase,
  type TurnProgressSnapshot,
} from './progress.ts';
import { METRIC_GAP } from '../ui/text.ts';

export type PetPresetId = 'clay' | 'oat' | 'mist' | 'slate';
export type PetMotionMode = 'dock' | 'walk';
export type PetCompanionMode = 'solo' | 'duo' | 'trio';

export const PET_PRESET_IDS: readonly PetPresetId[] = ['clay', 'oat', 'mist', 'slate'];
export const PET_MOTION_MODES: readonly PetMotionMode[] = ['dock', 'walk'];
export const PET_COMPANION_MODES: readonly PetCompanionMode[] = ['solo', 'duo', 'trio'];

export interface PetConfig {
  enabled: boolean;
  preset: PetPresetId;
  motion: PetMotionMode;
  companions: PetCompanionMode;
  glow: boolean;
  toast: boolean;
  interact: boolean;
  nightEaster: boolean;
}

export const DEFAULT_PET_CONFIG: PetConfig = {
  enabled: true,
  preset: 'clay',
  motion: 'dock',
  companions: 'trio',
  glow: true,
  toast: true,
  interact: true,
  nightEaster: true,
};

const VALID_PRESETS: ReadonlySet<string> = new Set(PET_PRESET_IDS);
const VALID_MOTIONS: ReadonlySet<string> = new Set(PET_MOTION_MODES);
const VALID_COMPANIONS: ReadonlySet<string> = new Set(PET_COMPANION_MODES);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Normalizes untrusted partial JSON into a safe PetConfig with conservative defaults.
 */
export function normalizePetConfig(raw: unknown): PetConfig {
  const obj = isRecord(raw) ? raw : {};

  const rawPreset = typeof obj.preset === 'string' ? obj.preset.trim().toLowerCase() : '';
  const preset: PetPresetId = VALID_PRESETS.has(rawPreset)
    ? (rawPreset as PetPresetId)
    : DEFAULT_PET_CONFIG.preset;

  const rawMotion = typeof obj.motion === 'string' ? obj.motion.trim().toLowerCase() : '';
  const motion: PetMotionMode = VALID_MOTIONS.has(rawMotion)
    ? (rawMotion as PetMotionMode)
    : DEFAULT_PET_CONFIG.motion;

  const rawComp = typeof obj.companions === 'string' ? obj.companions.trim().toLowerCase() : '';
  const companions: PetCompanionMode =
    rawComp === 'side'
      ? 'trio'
      : VALID_COMPANIONS.has(rawComp)
        ? (rawComp as PetCompanionMode)
        : DEFAULT_PET_CONFIG.companions;

  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_PET_CONFIG.enabled,
    preset,
    motion,
    companions,
    glow: typeof obj.glow === 'boolean' ? obj.glow : DEFAULT_PET_CONFIG.glow,
    toast: typeof obj.toast === 'boolean' ? obj.toast : DEFAULT_PET_CONFIG.toast,
    interact: typeof obj.interact === 'boolean' ? obj.interact : DEFAULT_PET_CONFIG.interact,
    nightEaster:
      typeof obj.nightEaster === 'boolean' ? obj.nightEaster : DEFAULT_PET_CONFIG.nightEaster,
  };
}

export type PetMood =
  | 'idle'
  | 'sleep'
  | 'typing'
  | 'thinking'
  | 'streaming'
  | 'tool_read'
  | 'tool_edit'
  | 'tool_cmd'
  | 'tool_web'
  | 'compacting'
  | 'waiting'
  | 'celebrate'
  | 'error';

export type PetToolMood = 'tool_read' | 'tool_edit' | 'tool_cmd' | 'tool_web';

export interface PixelSpriteDef {
  readonly w: number;
  readonly h: number;
  readonly seatDrop: number;
  readonly headX: number;
  readonly headY: number;
  readonly eyePos: ReadonlyArray<readonly [number, number]> | null;
  readonly eyeWidth?: number;
  readonly eyeHeight?: number;
  readonly sleepEyeOffsetY?: number;
  readonly builtInHat?: boolean;
  readonly frames: ReadonlyArray<readonly string[]>;
  readonly hatlessFrames?: ReadonlyArray<readonly string[]>;
  readonly sleepFrame?: readonly string[];
  readonly darkPalette: Readonly<Record<string, string>>;
  readonly lightPalette: Readonly<Record<string, string>>;
  readonly visorEyeColor?: string;
}

export type PetSpriteKey =
  | 'clay_base'
  | 'oat_cat'
  | 'mist_wisp'
  | 'slate_bot'
  | 'mini_cat'
  | 'mini_wisp';

const pal = (s: string): Readonly<Record<string, string>> =>
  Object.fromEntries(s.split(' ').map((kv) => [kv[0], '#' + kv.slice(1)]));

interface PixelGridBuilder {
  readonly g: string[][];
  set: (x: number, y: number, ch: string) => void;
  rect: (x: number, y: number, rw: number, rh: number, ch: string) => void;
  ellipse: (
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    ch: string,
    pred?: (x: number, y: number, dx: number, dy: number) => boolean
  ) => void;
  roundRect: (
    x: number,
    y: number,
    rw: number,
    rh: number,
    r: number,
    ch: string,
    pred?: (x: number, y: number) => boolean
  ) => void;
  tri: (x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, ch: string) => void;
  outline: (ch?: string) => void;
  paste: (src: PixelGridBuilder) => void;
  rows: () => readonly string[];
}

function createPixelGrid(w: number, h: number): PixelGridBuilder {
  const g: string[][] = Array.from({ length: h }, () => Array<string>(w).fill('.'));
  const set = (x: number, y: number, ch: string) => {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix >= 0 && ix < w && iy >= 0 && iy < h) g[iy][ix] = ch;
  };
  const rect = (x: number, y: number, rw: number, rh: number, ch: string) => {
    for (let j = 0; j < rh; j += 1) {
      for (let i = 0; i < rw; i += 1) set(x + i, y + j, ch);
    }
  };
  const ellipse = (
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    ch: string,
    pred?: (x: number, y: number, dx: number, dy: number) => boolean
  ) => {
    for (let y = Math.floor(cy - ry - 1); y <= Math.ceil(cy + ry + 1); y += 1) {
      for (let x = Math.floor(cx - rx - 1); x <= Math.ceil(cx + rx + 1); x += 1) {
        const dx = (x - cx) / rx;
        const dy = (y - cy) / ry;
        if (dx * dx + dy * dy <= 1 && (!pred || pred(x, y, dx, dy))) set(x, y, ch);
      }
    }
  };
  const roundRect = (
    x: number,
    y: number,
    rw: number,
    rh: number,
    r: number,
    ch: string,
    pred?: (x: number, y: number) => boolean
  ) => {
    for (let j = 0; j < rh; j += 1) {
      for (let i = 0; i < rw; i += 1) {
        const px = x + i;
        const py = y + j;
        const cx = i < r ? r : i >= rw - r ? rw - 1 - r : i;
        const cy = j < r ? r : j >= rh - r ? rh - 1 - r : j;
        if (Math.hypot(i - cx, j - cy) <= r + 0.35 && (!pred || pred(px, py))) set(px, py, ch);
      }
    }
  };
  const tri = (x0: number, y0: number, x1: number, y1: number, x2: number, y2: number, ch: string) => {
    const minX = Math.floor(Math.min(x0, x1, x2));
    const maxX = Math.ceil(Math.max(x0, x1, x2));
    const minY = Math.floor(Math.min(y0, y1, y2));
    const maxY = Math.ceil(Math.max(y0, y1, y2));
    const area = (ax: number, ay: number, bx: number, by: number, cx: number, cy: number) =>
      (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    const a = area(x0, y0, x1, y1, x2, y2);
    for (let y = minY; y <= maxY; y += 1) {
      for (let x = minX; x <= maxX; x += 1) {
        const w0 = area(x1, y1, x2, y2, x, y);
        const w1 = area(x2, y2, x0, y0, x, y);
        const w2 = area(x0, y0, x1, y1, x, y);
        if (
          (a >= 0 && w0 >= -0.5 && w1 >= -0.5 && w2 >= -0.5) ||
          (a < 0 && w0 <= 0.5 && w1 <= 0.5 && w2 <= 0.5)
        ) {
          set(x, y, ch);
        }
      }
    }
  };
  const outline = (ch = 'O') => {
    const copy = g.map((r) => r.slice());
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        if (copy[y][x] !== '.') continue;
        if (
          (x + 1 < w && copy[y][x + 1] !== '.' && copy[y][x + 1] !== ch) ||
          (x > 0 && copy[y][x - 1] !== '.' && copy[y][x - 1] !== ch) ||
          (y + 1 < h && copy[y + 1][x] !== '.' && copy[y + 1][x] !== ch) ||
          (y > 0 && copy[y - 1][x] !== '.' && copy[y - 1][x] !== ch)
        ) {
          g[y][x] = ch;
        }
      }
    }
  };
  const paste = (src: PixelGridBuilder) => {
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        if (src.g[y][x] !== '.') g[y][x] = src.g[y][x];
      }
    }
  };
  return { g, set, rect, ellipse, roundRect, tri, outline, paste, rows: () => g.map((r) => r.join('')) };
}

function buildHdOatCat(f = 0, sleep = false): readonly string[] {
  const p = createPixelGrid(36, 32);
  if (sleep) {
    p.ellipse(7.5, 25.5, 4.0, 2.2, 'M');
    p.ellipse(6.5, 24.5, 2.8, 1.3, 'H');
    p.set(5, 25, 'S');
    p.set(7, 26, 'S');
    p.set(9, 25, 'S');
    p.ellipse(17, 24, 10.2, 5.0, 'M', (_x, _y, _dx, dy) => dy < 0.85);
    p.ellipse(16, 21.5, 8.2, 2.7, 'H');
    p.ellipse(15, 20.5, 5.5, 1.3, 'L');
    for (const sx of [11, 14, 17]) {
      p.rect(sx, 20, 2, 3, 'S');
      p.set(sx, 23, 'D');
    }
    p.ellipse(24, 27.8, 2.8, 1.5, 'W');
    p.ellipse(18, 27.8, 2.6, 1.5, 'W');
    p.outline();
    const h = createPixelGrid(36, 32);
    h.tri(13.5, 15, 15, 8.5, 19.8, 13, 'M');
    h.tri(14.8, 14, 15.6, 10.2, 18.4, 13, 'P');
    h.tri(24.5, 13, 28.8, 8.5, 30.2, 15, 'M');
    h.tri(25.8, 13, 28.2, 10.2, 29, 14, 'P');
    h.ellipse(22, 19, 9.2, 6.6, 'M');
    h.ellipse(21.5, 16.6, 7.6, 4.0, 'H');
    h.ellipse(21, 14.6, 5.0, 1.8, 'L');
    h.ellipse(22.5, 22.4, 6.8, 2.8, 'W');
    h.rect(19, 13, 1, 3, 'S');
    h.rect(21, 13, 2, 3, 'S');
    h.rect(24, 13, 1, 3, 'S');
    h.rect(13, 19, 2, 1, 'S');
    h.rect(13, 21, 2, 1, 'S');
    h.rect(29, 19, 2, 1, 'S');
    h.rect(29, 21, 2, 1, 'S');
    h.rect(15, 20, 3, 2, 'B');
    h.rect(26, 20, 3, 2, 'B');
    h.rect(21, 21, 2, 1, 'P');
    h.set(20, 22, 'D');
    h.set(21, 23, 'D');
    h.set(22, 22, 'D');
    h.set(23, 23, 'D');
    h.set(24, 22, 'D');
    h.outline();
    p.paste(h);
    p.rect(18, 26, 8, 1, 'S');
    return p.rows();
  }
  const tailDx = f === 1 ? -1 : f === 3 ? 1 : 0;
  const earDip = f === 2 ? 1 : 0;
  for (let i = 0; i < 10; i += 1) {
    const t = i / 9;
    p.ellipse(
      10 - t * 6.2 + Math.sin(t * 2.5) * 1.4 + tailDx * t,
      22 - t * 10.5,
      1.9,
      1.7,
      i % 3 === 1 ? 'S' : i > 6 ? 'W' : 'M'
    );
  }
  p.outline();
  const b = createPixelGrid(36, 32);
  const lf = f === 1 ? -2 : f === 3 ? 2 : 0;
  const rf = -lf;
  const lLift = f === 1 ? -1 : 0;
  const rLift = f === 3 ? -1 : 0;
  b.roundRect(10 + rf, 24 + rLift, 4, 6, 1.2, 'S');
  b.rect(10 + rf, 28 + rLift, 4, 2, 'H');
  b.roundRect(21 + lf, 24 + lLift, 4, 6, 1.2, 'S');
  b.rect(21 + lf, 28 + lLift, 4, 2, 'H');
  b.ellipse(16.5, 22, 7.6, 5.2, 'M');
  b.ellipse(16, 20, 6.2, 3.0, 'H');
  b.rect(11, 18, 2, 3, 'S');
  b.rect(14, 18, 2, 3, 'S');
  b.ellipse(21.5, 23, 3.4, 3.4, 'W');
  b.roundRect(12 + lf, 24 + lLift, 4, 6, 1.2, 'M');
  b.rect(12 + lf, 28 + lLift, 4, 2, 'W');
  b.roundRect(19 + rf, 24 + rLift, 4, 6, 1.2, 'H');
  b.rect(19 + rf, 28 + rLift, 4, 2, 'W');
  b.outline();
  p.paste(b);
  p.rect(13 + lf, 24 + lLift, 2, 1, 'M');
  p.rect(20 + rf, 24 + rLift, 2, 1, 'H');
  if (f === 0 || f === 2) {
    p.rect(16, 27, 1, 3, 'O');
    p.rect(18, 27, 1, 3, 'O');
  }
  const h = createPixelGrid(36, 32);
  h.tri(13, 11, 14.5, 3.5 + earDip, 19.8, 8.2, 'M');
  h.tri(14.5, 10, 15.3, 5.5 + earDip, 18.2, 8.5, 'P');
  h.set(14, 6 + earDip, 'H');
  h.tri(24, 8.2, 28.5, 3.5 + earDip, 30, 11, 'M');
  h.tri(25.2, 8.5, 27.8, 5.5 + earDip, 28.5, 10, 'P');
  h.ellipse(21.5, 14, 9.6, 7.0, 'M');
  h.ellipse(21, 11.6, 8.0, 4.3, 'H');
  h.ellipse(20.5, 9.2, 5.4, 2.0, 'L');
  h.ellipse(22.2, 17.6, 6.8, 2.8, 'W');
  h.rect(19, 8, 1, 3, 'S');
  h.rect(21, 7, 2, 4, 'S');
  h.rect(24, 8, 1, 3, 'S');
  h.rect(13, 14, 2, 1, 'S');
  h.rect(13, 16, 2, 1, 'S');
  h.rect(29, 14, 2, 1, 'S');
  h.rect(29, 16, 2, 1, 'S');
  h.rect(14, 15, 3, 2, 'B');
  h.rect(26, 15, 3, 2, 'B');
  h.rect(21, 16, 2, 1, 'P');
  h.set(19, 17, 'D');
  h.set(20, 18, 'D');
  h.set(21, 17, 'D');
  h.set(22, 17, 'D');
  h.set(23, 18, 'D');
  h.set(24, 17, 'D');
  h.outline();
  p.paste(h);
  p.rect(18, 22, 7, 1, 'S');
  return p.rows();
}

function buildHdClayBase(f = 0, sleep = false): readonly string[] {
  const p = createPixelGrid(36, 32);
  const glow = f === 1 ? 'G' : 'A';
  if (sleep) {
    p.rect(17, 10, 2, 4, 'D');
    p.ellipse(18, 9, 2.2, 2.0, glow);
    p.set(17, 8, 'L');
    p.roundRect(7, 14, 22, 15, 6, 'M');
    p.roundRect(8, 15, 20, 7, 4, 'H');
    p.rect(11, 15, 14, 2, 'L');
    p.rect(8, 26, 20, 2, 'S');
    p.rect(10, 28, 16, 1, 'D');
    p.rect(10, 22, 3, 2, 'B');
    p.rect(23, 22, 3, 2, 'B');
    p.rect(16, 23, 4, 1, 'U');
    p.outline();
    return p.rows();
  }
  const lf = f === 1 ? -1 : f === 3 ? 1 : 0;
  p.rect(17, 5, 2, 4, 'D');
  p.ellipse(18, 3.5, 2.4, 2.1, glow);
  p.set(17, 2, 'L');
  p.roundRect(11, 26 + (f === 1 ? -1 : 0), 5, 4, 1.5, 'S');
  p.roundRect(20, 26 + (f === 3 ? -1 : 0), 5, 4, 1.5, 'S');
  p.ellipse(7, 18 + lf, 2.6, 2.2, 'M');
  p.set(6, 17 + lf, 'H');
  p.ellipse(29, 18 - lf, 2.6, 2.2, 'M');
  p.set(29, 17 - lf, 'H');
  p.roundRect(8, 8, 20, 19, 5, 'M');
  p.roundRect(9, 9, 18, 10, 4, 'H');
  p.rect(12, 9, 12, 2, 'L');
  p.rect(9, 24, 18, 2, 'S');
  p.rect(11, 26, 14, 1, 'D');
  p.rect(10, 11, 2, 2, 'L');
  p.rect(10, 18, 3, 2, 'B');
  p.rect(23, 18, 3, 2, 'B');
  p.set(16, 19, 'U');
  p.rect(17, 20, 2, 1, 'U');
  p.set(19, 19, 'U');
  p.outline();
  return p.rows();
}

function buildHdMistWisp(f = 0, sleep = false): readonly string[] {
  const p = createPixelGrid(36, 32);
  if (sleep) {
    p.ellipse(18, 22, 11.5, 7, 'M', (_x, _y, _dx, dy) => dy < 0.85);
    p.tri(15, 16, 18, 11, 21, 16, 'H');
    p.ellipse(17.5, 19.5, 8.8, 3.8, 'H');
    p.ellipse(16.5, 17.5, 5.2, 1.6, 'L');
    p.ellipse(18, 25, 7, 2.6, 'W');
    p.set(18, 17, 'A');
    p.set(17, 18, 'A');
    p.set(19, 18, 'A');
    p.set(18, 19, 'A');
    p.set(18, 18, 'L');
    p.rect(10, 23, 3, 2, 'B');
    p.rect(23, 23, 3, 2, 'B');
    p.outline();
    return p.rows();
  }
  const tipDx = f === 1 ? -1 : f === 3 ? 1 : 0;
  const wave = f === 1 ? 1 : f === 3 ? -1 : 0;
  p.ellipse(7.2, 18 + wave, 2.6, 2.0, 'H');
  p.ellipse(28.8, 18 - wave, 2.6, 2.0, 'H');
  p.tri(13, 10, 18 + tipDx, 2.5, 23, 10, 'H');
  p.ellipse(18, 17, 10.2, 9.0, 'M');
  p.ellipse(17.5, 13.5, 8.2, 5.2, 'H');
  p.ellipse(17, 10, 4.6, 2.2, 'L');
  p.ellipse(12, 26 + (f === 1 ? -1 : 0), 3.0, 2.6, 'S');
  p.ellipse(18, 27 + (f === 2 ? -1 : 0), 3.6, 2.6, 'M');
  p.ellipse(24, 26 + (f === 3 ? -1 : 0), 3.0, 2.6, 'S');
  p.ellipse(18, 22, 6.2, 3.8, 'W');
  p.set(18, 8, 'A');
  p.set(17, 9, 'A');
  p.set(19, 9, 'A');
  p.set(18, 10, 'A');
  p.set(18, 9, 'L');
  p.rect(10, 17, 3, 2, 'B');
  p.rect(23, 17, 3, 2, 'B');
  p.set(17, 18, 'D');
  p.set(18, 19, 'D');
  p.set(19, 18, 'D');
  p.outline();
  return p.rows();
}

function buildHdSlateBot(f = 0, sleep = false): readonly string[] {
  const p = createPixelGrid(36, 32);
  const led = f === 2 ? 'A' : 'C';
  if (sleep) {
    p.rect(17, 9, 2, 3, 'D');
    p.ellipse(18, 8, 2, 1.8, 'S');
    p.roundRect(8, 12, 20, 15, 4, 'M');
    p.roundRect(9, 13, 18, 5, 3, 'H');
    p.rect(12, 13, 12, 1, 'L');
    p.roundRect(10, 15, 16, 8, 2.5, 'V');
    p.rect(11, 16, 4, 1, 'G');
    p.rect(11, 17, 2, 1, 'G');
    p.rect(15, 24, 6, 2, 'D');
    p.roundRect(10, 26, 6, 3, 1, 'S');
    p.roundRect(20, 26, 6, 3, 1, 'S');
    p.outline();
    return p.rows();
  }
  const lf = f === 1 ? -1 : f === 3 ? 1 : 0;
  p.rect(17, 4, 2, 4, 'D');
  p.ellipse(18, 3, 2.2, 2.0, led);
  p.set(17, 2, 'L');
  p.roundRect(11, 25 + (f === 1 ? -1 : 0), 5, 5, 1.2, 'S');
  p.rect(12, 28 + (f === 1 ? -1 : 0), 3, 1, 'C');
  p.roundRect(20, 25 + (f === 3 ? -1 : 0), 5, 5, 1.2, 'S');
  p.rect(21, 28 + (f === 3 ? -1 : 0), 3, 1, 'C');
  p.roundRect(11, 19, 14, 7, 2, 'S');
  p.rect(12, 20, 12, 4, 'M');
  p.rect(16, 21, 4, 2, led);
  p.roundRect(7, 19 + lf, 4, 6, 1.2, 'M');
  p.rect(8, 23 + lf, 2, 2, 'D');
  p.roundRect(25, 19 - lf, 4, 6, 1.2, 'M');
  p.rect(26, 23 - lf, 2, 2, 'D');
  p.roundRect(8, 7, 20, 13, 4, 'M');
  p.roundRect(9, 8, 18, 4, 3, 'H');
  p.rect(12, 8, 12, 1, 'L');
  p.rect(6, 11, 2, 5, 'D');
  p.rect(28, 11, 2, 5, 'D');
  p.roundRect(10, 10, 16, 8, 2.4, 'V');
  p.rect(11, 11, 4, 1, 'G');
  p.rect(11, 12, 2, 1, 'G');
  p.set(23, 16, 'G');
  p.outline();
  return p.rows();
}

function buildHdMiniCat(f = 0, sleep = false): readonly string[] {
  const p = createPixelGrid(32, 28);
  if (sleep) {
    p.ellipse(6.5, 22, 3.2, 1.8, 'M');
    p.set(5, 21, 'W');
    p.set(6, 21, 'W');
    p.ellipse(15, 21, 9.0, 4.5, 'M', (_x, _y, _dx, dy) => dy < 0.85);
    p.ellipse(14.5, 19, 7.0, 2.1, 'H');
    p.ellipse(20, 24.5, 2.8, 1.4, 'W');
    p.ellipse(15, 24.5, 2.4, 1.4, 'W');
    p.outline();
    const h = createPixelGrid(32, 28);
    h.tri(12.5, 13.5, 13.8, 8, 18, 12, 'M');
    h.tri(13.6, 12.6, 14.3, 9.6, 16.8, 12, 'P');
    h.tri(21.8, 12, 25.4, 8, 26.8, 13.5, 'M');
    h.tri(22.8, 12, 24.8, 9.6, 25.6, 12.6, 'P');
    h.ellipse(19.5, 17, 8.0, 5.7, 'M');
    h.ellipse(19, 15, 6.5, 3.3, 'H');
    h.ellipse(19.5, 20, 6.0, 2.5, 'W');
    h.tri(17, 18.5, 19.5, 14.5, 22, 18.5, 'W');
    h.rect(13, 18, 2, 2, 'B');
    h.rect(24, 18, 2, 2, 'B');
    h.rect(19, 19, 2, 1, 'P');
    h.set(18, 20, 'D');
    h.set(19, 21, 'D');
    h.set(20, 21, 'D');
    h.set(21, 20, 'D');
    h.outline();
    p.paste(h);
    return p.rows();
  }
  const tailDx = f === 1 ? -1 : f === 3 ? 1 : 0;
  const earDip = f === 2 ? 1 : 0;
  for (let i = 0; i < 9; i += 1) {
    const t = i / 8;
    p.ellipse(
      9 - t * 5.4 + Math.sin(t * 2.5) * 1.1 + tailDx * t,
      19 - t * 9,
      1.6,
      1.5,
      i > 5 ? 'W' : i % 3 === 1 ? 'D' : 'M'
    );
  }
  p.outline();
  const b = createPixelGrid(32, 28);
  const lf = f === 1 ? -2 : f === 3 ? 2 : 0;
  const rf = -lf;
  const lLift = f === 1 ? -1 : 0;
  const rLift = f === 3 ? -1 : 0;
  b.roundRect(9 + rf, 21 + rLift, 3.5, 5, 1, 'D');
  b.rect(9 + rf, 24 + rLift, 3.5, 2, 'W');
  b.roundRect(18 + lf, 21 + lLift, 3.5, 5, 1, 'D');
  b.rect(18 + lf, 24 + lLift, 3.5, 2, 'W');
  b.ellipse(14.5, 19, 6.4, 4.4, 'M');
  b.ellipse(14, 17.4, 5.2, 2.2, 'H');
  b.ellipse(18.5, 20, 3.0, 3.0, 'W');
  b.roundRect(11 + lf, 21 + lLift, 3.5, 5, 1, 'M');
  b.rect(11 + lf, 24 + lLift, 3.5, 2, 'W');
  b.roundRect(17 + rf, 21 + rLift, 3.5, 5, 1, 'H');
  b.rect(17 + rf, 24 + rLift, 3.5, 2, 'W');
  b.outline();
  p.paste(b);
  const h = createPixelGrid(32, 28);
  h.tri(11.8, 9.5, 13, 3 + earDip, 17.4, 7.5, 'M');
  h.tri(13, 8.8, 13.5, 4.8 + earDip, 16.2, 7.5, 'P');
  h.tri(21.2, 7.5, 25.2, 3 + earDip, 26.4, 9.5, 'M');
  h.tri(22.2, 7.5, 24.6, 4.8 + earDip, 25.3, 8.8, 'P');
  h.ellipse(19.2, 12.5, 8.2, 5.9, 'M');
  h.ellipse(18.8, 10.6, 6.8, 3.5, 'H');
  h.ellipse(19.5, 15.6, 6.0, 2.5, 'W');
  h.tri(17, 14.5, 19.5, 10.5, 22, 14.5, 'W');
  h.rect(13, 14, 2, 2, 'B');
  h.rect(24, 14, 2, 2, 'B');
  h.rect(19, 14, 2, 1, 'P');
  h.set(18, 15, 'D');
  h.set(19, 16, 'D');
  h.set(20, 16, 'D');
  h.set(21, 15, 'D');
  h.outline();
  p.paste(h);
  return p.rows();
}

function buildHdMiniPenguin(f = 0, sleep = false, hatless = false): readonly string[] {
  const p = createPixelGrid(32, 28);
  if (sleep) {
    p.ellipse(16, 20.5, 9.2, 5.5, 'M', (_x, _y, _dx, dy) => dy < 0.85);
    p.ellipse(16, 22, 6.6, 3.5, 'W');
    p.ellipse(16, 15.5, 7.4, 5.0, 'M');
    p.ellipse(16, 16.8, 5.6, 3.5, 'W');
    p.rect(10, 17, 2, 2, 'B');
    p.rect(20, 17, 2, 2, 'B');
    p.rect(14, 17, 4, 1, 'K');
    p.rect(15, 18, 2, 1, 'K');
    p.ellipse(16, 10.2, 7.0, 3.6, 'R', (_x, _y, _dx, dy) => dy < 0.35);
    for (let x = 11; x <= 21; x += 2) p.rect(x, 8, 1, 2, 'T');
    p.roundRect(9, 10, 14, 2, 0.8, 'T');
    p.ellipse(16, 6, 2.2, 1.9, 'W');
    p.outline();
    return p.rows();
  }
  const pomDx = f === 1 ? -1 : f === 3 ? 1 : 0;
  const flap = f === 1 ? -1 : f === 3 ? 1 : 0;
  p.roundRect(10, 24 + (f === 1 ? -1 : 0), 5, 3, 1, 'K');
  p.roundRect(17, 24 + (f === 3 ? -1 : 0), 5, 3, 1, 'K');
  p.ellipse(7.2, 18 + flap, 2.0, 3.4, 'M');
  p.set(6, 19 + flap, 'D');
  p.set(6, 20 + flap, 'D');
  p.ellipse(24.8, 18 - flap, 2.0, 3.4, 'M');
  p.set(26, 19 - flap, 'D');
  p.set(26, 20 - flap, 'D');
  p.ellipse(16, 18.8, 8.2, 7.0, 'M');
  p.ellipse(15.5, hatless ? 13.5 : 14.5, 7.2, hatless ? 5.6 : 5.0, 'H');
  p.ellipse(16, 20, 6.0, 5.0, 'W');
  p.ellipse(13.5, 15, 3.3, 3.2, 'W');
  p.ellipse(18.5, 15, 3.3, 3.2, 'W');
  p.rect(10, 16, 2, 2, 'B');
  p.rect(20, 16, 2, 2, 'B');
  p.rect(14, 16, 4, 1, 'K');
  p.rect(15, 17, 2, 1, 'K');
  if (!hatless) {
    p.ellipse(16, 8.2, 7.4, 4.0, 'R', (_x, _y, _dx, dy) => dy < 0.35);
    for (let x = 10; x <= 22; x += 2) p.rect(x, 6, 1, 2, 'T');
    p.roundRect(8, 8, 16, 2.6, 1.0, 'T');
    for (let x = 9; x <= 23; x += 2) p.set(x, 9, 'R');
    p.ellipse(16 + pomDx, 3.4, 2.3, 2.0, 'W');
  }
  p.outline();
  return p.rows();
}

function buildHdSantaHat(sway = 0): readonly string[] {
  const p = createPixelGrid(19, 13);
  p.tri(6, 8, 11, 2, 16, 8, 'R');
  p.tri(8, 7, 11, 3, 14, 7, 'H');
  p.ellipse(7, 4.2, 2.8, 2.0, 'R');
  p.ellipse(4.5, 5.5, 2.0, 1.6, 'D');
  p.roundRect(5, 8, 12, 3, 1.1, 'W');
  p.rect(6, 10, 10, 1, 'S');
  p.ellipse(2.6, 7.2 + sway, 1.9, 1.9, 'W');
  p.set(2, 8 + sway, 'S');
  p.outline();
  return p.rows();
}

interface PresetSpriteThumbBase {
  readonly w: number;
  readonly h: number;
  readonly seatDrop: number;
  readonly headX: number;
  readonly headY: number;
  readonly eyePos: ReadonlyArray<readonly [number, number]>;
  readonly eyeWidth: number;
  readonly eyeHeight: number;
  readonly sleepEyeOffsetY: number;
  readonly buildFrame: (f: number, sleep: boolean) => readonly string[];
  readonly darkPalette: Readonly<Record<string, string>>;
  readonly lightPalette: Readonly<Record<string, string>>;
  readonly visorEyeColor?: string;
}

const PET_PRESET_SPRITE_BASES: Readonly<
  Record<'clay_base' | 'oat_cat' | 'mist_wisp' | 'slate_bot', PresetSpriteThumbBase>
> = /* @__PURE__ */ (() => ({
  clay_base: {
    w: 36,
    h: 32,
    seatDrop: 2,
    headX: 18,
    headY: 7,
    eyePos: [
      [12, 14],
      [21, 14],
    ],
    eyeWidth: 3,
    eyeHeight: 4,
    sleepEyeOffsetY: 6,
    buildFrame: buildHdClayBase,
    darkPalette: pal('O3e2621 Lf0cdb9 Hdfa892 Mca8b73 Sad6f59 D8a5240 Be595a0 U6e4033 Ae5c378 Gfaebb8'),
    lightPalette: pal('O4b2e28 Lebc4ae Hd89e87 Mc28168 Sa3654e D824b3a Bdd8994 U6e4033 Ad4aa54 Gf5df9c'),
  },
  oat_cat: {
    w: 36,
    h: 32,
    seatDrop: 2,
    headX: 21,
    headY: 7,
    eyePos: [
      [16, 11],
      [24, 11],
    ],
    eyeWidth: 3,
    eyeHeight: 4,
    sleepEyeOffsetY: 6,
    buildFrame: buildHdOatCat,
    darkPalette: pal('O3d302a Lf7f1e6 Hede3d3 Mddd0bc Sbfa990 D8e735a Wfbf8f3 Pe49aa6 Bebaab2'),
    lightPalette: pal('O4a3b34 Lf5efe4 He9dfd0 Md8cab6 Sb59e85 D856a52 Wfdfaf5 Pdc8c9a Be39ca6'),
  },
  mist_wisp: {
    w: 36,
    h: 32,
    seatDrop: 2,
    headX: 18,
    headY: 7,
    eyePos: [
      [12, 13],
      [21, 13],
    ],
    eyeWidth: 3,
    eyeHeight: 4,
    sleepEyeOffsetY: 7,
    buildFrame: buildHdMistWisp,
    darkPalette: pal('O283447 Le6f1fc Hc2d6eb M9ab5d4 S7895b8 D587498 Wedf5fd Ae6b74c Bd9a2bc'),
    lightPalette: pal('O324157 Ldfecfa Hb4cbe3 M89a7ca S6786ac D4b678a Wf4f9fe Ad9a438 Bcf94b1'),
  },
  slate_bot: {
    w: 36,
    h: 32,
    seatDrop: 2,
    headX: 18,
    headY: 6,
    eyePos: [
      [12, 12],
      [21, 12],
    ],
    eyeWidth: 3,
    eyeHeight: 4,
    sleepEyeOffsetY: 5,
    buildFrame: buildHdSlateBot,
    darkPalette: pal('O1e2636 Ldde6f0 Hb5c2d3 M8d9bb0 S68768c D48556a V161e2c G3c5270 C6ed2e2 Af0cb78'),
    lightPalette: pal('O273247 Ld2dce8 Ha7b6c9 M7f8fa6 S5c6b82 D3f4c61 V1a2436 G435c7d C45b5c8 Ad8ae58'),
    visorEyeColor: '#7ce2f2',
  },
}))();

function buildPresetSpriteFromBase(base: PresetSpriteThumbBase): PixelSpriteDef {
  return {
    w: base.w,
    h: base.h,
    seatDrop: base.seatDrop,
    headX: base.headX,
    headY: base.headY,
    eyePos: base.eyePos,
    eyeWidth: base.eyeWidth,
    eyeHeight: base.eyeHeight,
    sleepEyeOffsetY: base.sleepEyeOffsetY,
    frames: [0, 1, 2, 3].map((f) => base.buildFrame(f, false)),
    sleepFrame: base.buildFrame(0, true),
    darkPalette: base.darkPalette,
    lightPalette: base.lightPalette,
    ...(base.visorEyeColor ? { visorEyeColor: base.visorEyeColor } : {}),
  };
}

/**
 * High-density 1px integer-grid pixel sprites (36x32 lead, 32x28 sidekicks, all authored facing right)
 * with hue-shifted outlines, 5-tone shading, 4-frame stride cycles, and loaf sleep poses.
 */
export const PET_SPRITES: Readonly<Record<PetSpriteKey, PixelSpriteDef>> = /* @__PURE__ */ (() => ({
  clay_base: buildPresetSpriteFromBase(PET_PRESET_SPRITE_BASES.clay_base),
  oat_cat: buildPresetSpriteFromBase(PET_PRESET_SPRITE_BASES.oat_cat),
  mist_wisp: buildPresetSpriteFromBase(PET_PRESET_SPRITE_BASES.mist_wisp),
  slate_bot: buildPresetSpriteFromBase(PET_PRESET_SPRITE_BASES.slate_bot),
  mini_cat: {
    w: 32,
    h: 28,
    seatDrop: 2,
    headX: 19,
    headY: 7,
    eyePos: [
      [15, 10],
      [21, 10],
    ],
    eyeWidth: 3,
    eyeHeight: 3,
    sleepEyeOffsetY: 5,
    frames: [0, 1, 2, 3].map((f) => buildHdMiniCat(f, false)),
    sleepFrame: buildHdMiniCat(0, true),
    darkPalette: pal('O2a2938 Hbbb3cf M9990b2 D665c80 Wf5f3fa Pe29fb0 Be8a5b4'),
    lightPalette: pal('O343347 Haea5c4 M8c82a6 D5e5478 Wf9f8fc Pd88fa2 Bdf95a6'),
  },
  mini_wisp: {
    w: 32,
    h: 28,
    seatDrop: 2,
    headX: 16,
    headY: 5,
    eyePos: [
      [11, 12],
      [18, 12],
    ],
    eyeWidth: 3,
    eyeHeight: 3,
    sleepEyeOffsetY: 2,
    builtInHat: true,
    frames: [0, 1, 2, 3].map((f) => buildHdMiniPenguin(f, false, false)),
    hatlessFrames: [0, 1, 2, 3].map((f) => buildHdMiniPenguin(f, false, true)),
    sleepFrame: buildHdMiniPenguin(0, true, false),
    darkPalette: pal('O212f40 Wf4f7fb Rc76c6e Te6a49d H8fb3c4 M6c92a6 D4c6f82 Kf0a648 Be39ea9'),
    lightPalette: pal('O2a3b50 Wf9fbfd Rbd5f61 Tde968f H7ea5b8 M5d8499 D416375 Ke29638 Bd98f9b'),
  },
}))();

/** Crisp 1px-outlined conical Santa hat sprite (19x13, 2-frame swaying pom-pom, authored facing right). */
export const PET_SANTA_HAT_SPRITE: PixelSpriteDef = /* @__PURE__ */ (() => ({
  w: 19,
  h: 13,
  seatDrop: 0,
  headX: 10,
  headY: 0,
  eyePos: null,
  frames: [buildHdSantaHat(0), buildHdSantaHat(1)],
  darkPalette: pal('O3a2525 Rdc2626 Hf87171 D991b1b Wffffff Scbd5e1'),
  lightPalette: pal('O422828 Rcc1f1f Hef4444 D881717 Wffffff Sbac7d8'),
}))();

export interface PetPresetMeta {
  readonly id: PetPresetId;
  readonly sprite: PetSpriteKey;
  readonly labelZh: string;
  readonly subZh: string;
  readonly labelEn: string;
  readonly subEn: string;
}

export const PET_PRESETS: readonly PetPresetMeta[] = [
  {
    id: 'clay',
    sprite: 'clay_base',
    labelZh: '哑光陶土',
    subZh: '柔和珊瑚方块',
    labelEn: 'Matte Clay',
    subEn: 'Soft terracotta buddy',
  },
  {
    id: 'oat',
    sprite: 'oat_cat',
    labelZh: '燕麦小猫',
    subZh: '温润米白奶猫',
    labelEn: 'Oat Cat',
    subEn: 'Warm cream kitten',
  },
  {
    id: 'mist',
    sprite: 'mist_wisp',
    labelZh: '雾霭小灵',
    subZh: '低饱和雾蓝灵',
    labelEn: 'Mist Wisp',
    subEn: 'Quiet slate spirit',
  },
  {
    id: 'slate',
    sprite: 'slate_bot',
    labelZh: '钛灰机甲',
    subZh: '冷静极客面罩',
    labelEn: 'Slate Bot',
    subEn: 'Matte visor droid',
  },
];

export function getPetPresetMeta(preset: PetPresetId): PetPresetMeta {
  return PET_PRESETS.find((p) => p.id === preset) ?? PET_PRESETS[0];
}

export interface PetMoodMeta {
  readonly dot: string;
  readonly badgeZh: string;
  readonly badgeEn: string;
  readonly toastZh: string;
  readonly toastEn: string;
}

const mm = (dot: string, badgeZh: string, badgeEn: string, toastZh = '', toastEn = ''): PetMoodMeta => ({
  dot,
  badgeZh,
  badgeEn,
  toastZh,
  toastEn,
});

export const PET_MOOD_META: Readonly<Record<PetMood, PetMoodMeta>> = /* @__PURE__ */ (() => ({
  idle: mm('#5fb896', '待机中', 'Idle'),
  sleep: mm('#8a94c9', '小憩中', 'Resting'),
  typing: mm('#7c96d6', '倾听输入', 'Listening'),
  thinking: mm('#9a8fd1', '思考中', 'Thinking', '正在梳理方案…', 'Thinking…'),
  streaming: mm('#6ea8c9', '生成中', 'Generating', '开始输出', 'Generating'),
  tool_read: mm('#73a6c7', '检索文件中', 'Reading', '检索代码上下文', 'Inspecting files'),
  tool_edit: mm('#5fb896', '编辑代码中', 'Editing', '编辑代码文件', 'Editing code'),
  tool_cmd: mm('#6db588', '执行命令中', 'Running cmd', '执行终端命令', 'Running command'),
  tool_web: mm('#7c96d6', '调用服务中', 'Calling tool', '调用外部工具', 'Calling tool'),
  compacting: mm('#a88ec9', '整理上下文', 'Compacting', '正在压缩整理上下文', 'Compacting context'),
  waiting: mm('#d4a65a', '等待确认', 'Waiting', '等你确认执行', 'Waiting for approval'),
  celebrate: mm('#5fb896', '已完成', 'Done', '本轮已完成', 'Turn complete'),
  error: mm('#d47a7a', '执行异常', 'Error', '步骤遇到异常', 'Step encountered an error'),
}))();

const EDIT_TOOL_RE =
  /(?:edit|write|replace|patch|create_file|multi_replace|notebook_edit|delete_file|rename|改写|编辑|写入|创建)/i;
const CMD_TOOL_RE =
  /(?:run_command|command|terminal|shell|bash|exec|spawn|pytest|vitest|npm|pnpm|cargo|运行|执行命令|终端)/i;
const WEB_TOOL_RE =
  /(?:search_web|fetch|http|browser|mcp_|read_url|web|network|subagent|swarm|workflow|联网|浏览器|代理)/i;

/**
 * Maps a raw host tool name or human-readable step label to a compact visual prop category.
 */
export function classifyToolMood(toolName: string, label = ''): PetToolMood {
  const combined = `${toolName} ${label}`.trim();
  if (!combined) return 'tool_read';
  if (CMD_TOOL_RE.test(combined)) return 'tool_cmd';
  if (EDIT_TOOL_RE.test(combined)) return 'tool_edit';
  if (WEB_TOOL_RE.test(combined)) return 'tool_web';
  return 'tool_read';
}

const ACTIVE_STEP_STATUS_NUMS = new Set<number>([1, 2, 8, 9, 11]);
const WAITING_STEP_STATUS_NUM = 9;
const ERROR_STEP_STATUS_NUMS = new Set<number>([6, 7, 12]);
const NON_TOOL_CASES = new Set<string>([
  'userInput',
  'plannerResponse',
  'systemMessage',
  'ephemeralMessage',
  'errorMessage',
  'checkpoint',
]);
const META_TOOLS = new Set<string>(['update_focus', 'update_steps']);

function classifyStepStatus(status: unknown): 'active' | 'waiting' | 'error' | 'done' {
  if (typeof status === 'number' || typeof status === 'bigint') {
    const n = Number(status);
    if (n === WAITING_STEP_STATUS_NUM) return 'waiting';
    if (ACTIVE_STEP_STATUS_NUMS.has(n)) return 'active';
    if (ERROR_STEP_STATUS_NUMS.has(n)) return 'error';
    return 'done';
  }
  if (typeof status === 'string') {
    const u = status.trim().toUpperCase();
    if (u.includes('WAITING')) return 'waiting';
    if (u.includes('RUNNING') || u.includes('PENDING') || u.includes('GENERATING') || u.includes('QUEUED')) {
      return 'active';
    }
    if (u.includes('ERROR') || u.includes('CANCEL') || u.includes('INTERRUPT')) return 'error';
  }
  return 'done';
}

export interface AgentPetSignals {
  activeToolMood: PetToolMood | null;
  activeToolName: string;
  plannerStreamingText: boolean;
  hasWaitingStep: boolean;
  hasActiveStep: boolean;
  backgroundTasks: number;
}

/**
 * Extracts fine-grained active tool and streaming signals from an in-memory AgentState snapshot.
 */
export function extractAgentPetSignals(
  rawState: Record<string, unknown> | null | undefined
): AgentPetSignals {
  const empty: AgentPetSignals = {
    activeToolMood: null,
    activeToolName: '',
    plannerStreamingText: false,
    hasWaitingStep: false,
    hasActiveStep: false,
    backgroundTasks: 0,
  };
  if (!isRecord(rawState)) return empty;

  const bgCommands = Array.isArray(rawState.backgroundCommands) ? rawState.backgroundCommands.length : 0;
  const trajSlice = isRecord(rawState.trajectorySlice) ? rawState.trajectorySlice : null;
  const steps = Array.isArray(trajSlice?.stepsInSlice) ? trajSlice.stepsInSlice : [];

  let lastUserIdx = -1;
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const st = steps[i];
    if (!isRecord(st)) continue;
    const inner = isRecord(st.step) ? st.step : null;
    if (inner?.case === 'userInput') {
      lastUserIdx = i;
      break;
    }
  }

  const startIdx = lastUserIdx >= 0 ? lastUserIdx + 1 : 0;
  let activeToolMood: PetToolMood | null = null;
  let activeToolName = '';
  let plannerStreamingText = false;
  let hasWaitingStep = false;
  let hasActiveStep = false;

  for (let i = startIdx; i < steps.length; i += 1) {
    const st = steps[i];
    if (!isRecord(st)) continue;
    const inner = isRecord(st.step) ? st.step : null;
    const stepCase = typeof inner?.case === 'string' ? inner.case : '';
    const statusKind = classifyStepStatus(st.status);

    if (statusKind === 'waiting') {
      hasWaitingStep = true;
    } else if (statusKind === 'active') {
      hasActiveStep = true;
    }

    if (stepCase === 'plannerResponse' && statusKind === 'active') {
      const val = isRecord(inner?.value) ? inner.value : null;
      const resp =
        (typeof val?.response === 'string' && val.response.trim()) ||
        (typeof val?.modifiedResponse === 'string' && val.modifiedResponse.trim()) ||
        '';
      if (resp.length > 0) {
        plannerStreamingText = true;
      }
      continue;
    }

    if (!NON_TOOL_CASES.has(stepCase) && (statusKind === 'active' || statusKind === 'waiting')) {
      const meta = isRecord(st.metadata) ? st.metadata : null;
      const toolCall = meta && isRecord(meta.toolCall) ? meta.toolCall : null;
      const toolName =
        (typeof toolCall?.name === 'string' && toolCall.name.trim()) ||
        (stepCase === 'mcpTool' && isRecord(inner?.value) && typeof inner.value.toolName === 'string'
          ? inner.value.toolName.trim()
          : '');
      if (toolName && META_TOOLS.has(toolName)) continue;
      activeToolName = toolName || stepCase;
      activeToolMood = classifyToolMood(activeToolName);
    }
  }

  return {
    activeToolMood,
    activeToolName,
    plannerStreamingText,
    hasWaitingStep,
    hasActiveStep,
    backgroundTasks: bgCommands,
  };
}

/**
 * Returns true during late-night coding hours (23:00–05:59 local time).
 */
export function isNightHour(hour: number): boolean {
  return hour >= 23 || hour < 6;
}

export const PET_TYPING_WINDOW_MS = 1_350;
export const PET_CELEBRATE_WINDOW_MS = 2_400;
export const PET_ERROR_WINDOW_MS = 3_800;
export const PET_SLEEP_IDLE_MS = 90_000;
export const PET_CTX_HEAVY_PCT = 75;
export const PET_CTX_COMPACT_PCT = 88;
export const PET_HIGH_CACHE_PCT = 85;
export const PET_OVERCLOCK_TPS = 120;

export interface PetSignalInput {
  config: PetConfig;
  progressPhase: TurnProgressPhase | null;
  progressSubtitle: string;
  isComposerRunning: boolean;
  isCompacting: boolean;
  agentSignals: AgentPetSignals;
  otherRunningSessions: number;
  latestTps: number | null;
  ctxPct: number | null;
  cacheHitPct: number | null;
  msSinceLastType: number;
  msSinceLastActivity: number;
  msSinceLastComplete: number;
  msSinceLastError: number;
  localHour: number;
  obstructed: boolean;
  locale: 'zh' | 'en';
}

export interface PetDerivedState {
  mood: PetMood;
  sidekickCount: number;
  parallelTaskCount: number;
  overclock: boolean;
  ctxHeavy: boolean;
  ctxNeedsCompact: boolean;
  highCache: boolean;
  nightCoffee: boolean;
  capsuleText: string;
  detailLabel: string;
}

/**
 * Pure priority state machine deriving visual mood, companion count, and status copy from live host signals.
 */
export function derivePetState(input: PetSignalInput): PetDerivedState {
  const { config, progressPhase, agentSignals, locale } = input;
  const isZh = locale === 'zh';

  const isRunning =
    input.isComposerRunning ||
    progressPhase === 'running' ||
    agentSignals.hasActiveStep;
  const isWaiting = progressPhase === 'waiting' || agentSignals.hasWaitingStep;
  const isCompacting = input.isCompacting || progressPhase === 'compacting';

  let mood: PetMood;
  if (isCompacting) {
    mood = 'compacting';
  } else if (isWaiting) {
    mood = 'waiting';
  } else if (isRunning && agentSignals.activeToolMood) {
    mood = agentSignals.activeToolMood;
  } else if (isRunning) {
    mood = agentSignals.plannerStreamingText ? 'streaming' : 'thinking';
  } else if (
    (progressPhase === 'error' && input.msSinceLastError < PET_ERROR_WINDOW_MS) ||
    input.msSinceLastError < PET_ERROR_WINDOW_MS
  ) {
    mood = 'error';
  } else if (input.msSinceLastComplete < PET_CELEBRATE_WINDOW_MS) {
    mood = 'celebrate';
  } else if (input.msSinceLastType < PET_TYPING_WINDOW_MS) {
    mood = 'typing';
  } else if (input.msSinceLastActivity >= PET_SLEEP_IDLE_MS) {
    mood = 'sleep';
  } else {
    mood = 'idle';
  }

  const parallelTaskCount = Math.max(0, input.otherRunningSessions + agentSignals.backgroundTasks);
  const sidekickCount = input.obstructed
    ? 0
    : config.companions === 'solo'
      ? 0
      : config.companions === 'duo'
        ? 1
        : 2;

  const overclock =
    mood === 'streaming' &&
    input.latestTps !== null &&
    Number.isFinite(input.latestTps) &&
    input.latestTps >= PET_OVERCLOCK_TPS;

  const ctxHeavy =
    mood !== 'compacting' &&
    input.ctxPct !== null &&
    Number.isFinite(input.ctxPct) &&
    input.ctxPct >= PET_CTX_HEAVY_PCT;

  const ctxNeedsCompact =
    config.toast &&
    !input.obstructed &&
    mood !== 'compacting' &&
    input.ctxPct !== null &&
    Number.isFinite(input.ctxPct) &&
    input.ctxPct >= PET_CTX_COMPACT_PCT;

  const highCache =
    input.cacheHitPct !== null &&
    Number.isFinite(input.cacheHitPct) &&
    input.cacheHitPct >= PET_HIGH_CACHE_PCT &&
    (mood === 'streaming' || mood === 'tool_edit' || mood === 'tool_read');

  const nightCoffee = config.nightEaster && mood === 'sleep' && isNightHour(input.localHour);

  const meta = PET_MOOD_META[mood];
  const baseBadge = isZh ? meta.badgeZh : meta.badgeEn;
  const detailLabel = input.progressSubtitle.trim() || agentSignals.activeToolName.trim();

  const parts: string[] = [
    detailLabel && (mood.startsWith('tool_') || mood === 'waiting')
      ? detailLabel.slice(0, 26)
      : baseBadge,
  ];
  if (
    (mood === 'streaming' || mood === 'celebrate') &&
    input.latestTps !== null &&
    input.latestTps > 0
  ) {
    parts.push(`${Math.round(input.latestTps)} tok/s`);
  }
  if (input.cacheHitPct !== null && input.cacheHitPct >= PET_HIGH_CACHE_PCT) {
    const pctText = formatCacheHitPct(input.cacheHitPct);
    parts.push(isZh ? `缓存 ${pctText}` : `Cache ${pctText}`);
  }
  if (parallelTaskCount > 0) {
    parts.push(
      isZh ? `${parallelTaskCount} 个后台任务` : `${parallelTaskCount} bg task${parallelTaskCount > 1 ? 's' : ''}`
    );
  }

  return {
    mood,
    sidekickCount,
    parallelTaskCount,
    overclock,
    ctxHeavy,
    ctxNeedsCompact,
    highCache,
    nightCoffee,
    capsuleText: parts.join(METRIC_GAP),
    detailLabel,
  };
}

// ===== Meme / Slang Micro-Lines, Actor Personalities & Multi-Pet Interactive Skits =====

export type PetToyKind = 'yarn' | 'fish' | 'coffee';

export interface PetActorProfile {
  readonly actor: 0 | 1 | 2;
  readonly walkSpeed: number;
  readonly chaseSpeed: number;
  readonly foodSpeed: number;
  readonly napBias: number;
}

/**
 * Distinct movement personalities:
 * 0 = Lead companion (steady), 1 = Tuxedo cat (agile & playful), 2 = Beanie penguin (sleepy foodie sprinter).
 */
export const PET_ACTOR_PROFILES: readonly [PetActorProfile, PetActorProfile, PetActorProfile] = [
  { actor: 0, walkSpeed: 38, chaseSpeed: 68, foodSpeed: 72, napBias: 0.14 },
  { actor: 1, walkSpeed: 52, chaseSpeed: 96, foodSpeed: 84, napBias: 0.22 },
  { actor: 2, walkSpeed: 34, chaseSpeed: 64, foodSpeed: 102, napBias: 0.44 },
];

export interface PetWorkFormation {
  readonly anchorX: number;
  readonly dir: 1 | -1;
}

function getWorkFormationMetrics(actorCount: number): {
  frontClear: number;
  backClear: number;
  centerOffset: number;
} {
  if (actorCount <= 1) return { frontClear: 42, backClear: 32, centerOffset: 0 };
  if (actorCount === 2) return { frontClear: 114, backClear: 32, centerOffset: 26 };
  return { frontClear: 126, backClear: 40, centerOffset: 40 };
}

/**
 * Clamps a work formation lead anchor so neither work props nor sidekicks clip the canvas edges.
 */
export function clampPetWorkAnchor(
  anchorX: number,
  dir: 1 | -1,
  actorCount: number,
  trackW: number
): number {
  const safeW = Math.max(120, trackW);
  const count = Math.max(1, Math.min(3, actorCount));
  const { frontClear, backClear } = getWorkFormationMetrics(count);
  const minAnchor = dir < 0 ? frontClear : backClear;
  const maxAnchor = dir < 0 ? safeW - backClear : safeW - frontClear;
  if (minAnchor > maxAnchor) {
    return Math.max(28, Math.min(safeW - 28, Math.round((minAnchor + maxAnchor) / 2)));
  }
  return Math.max(minAnchor, Math.min(maxAnchor, anchorX));
}

/**
 * Resolves a local work anchor and facing/layout direction around the squad's current positions.
 */
export function resolvePetWorkFormation(
  actorXs: readonly number[],
  trackW: number,
  preferredDir: 1 | -1 = -1
): PetWorkFormation {
  const safeW = Math.max(120, trackW);
  const count = Math.max(1, Math.min(3, actorXs.length));
  const { frontClear, centerOffset } = getWorkFormationMetrics(count);

  const leadX = actorXs[0] ?? safeW - 60;
  let sumX = 0;
  for (let i = 0; i < count; i += 1) {
    sumX += actorXs[i] ?? leadX;
  }
  const centroid = sumX / count;

  const minForLeft = frontClear - centerOffset;
  const maxForRight = safeW - (frontClear - centerOffset);

  let dir: 1 | -1;
  if (centroid < minForLeft && centroid <= safeW * 0.5) {
    dir = 1;
  } else if (centroid > maxForRight && centroid >= safeW * 0.5) {
    dir = -1;
  } else if (count >= 2) {
    let sideSum = 0;
    for (let i = 1; i < count; i += 1) {
      sideSum += actorXs[i] ?? leadX;
    }
    const sideAvg = sideSum / (count - 1);
    if (Math.abs(sideAvg - leadX) > 6) {
      dir = sideAvg > leadX ? 1 : -1;
    } else {
      dir = preferredDir;
    }
  } else {
    dir = preferredDir;
  }

  const anchorX = clampPetWorkAnchor(centroid - dir * centerOffset, dir, count, safeW);
  return { anchorX, dir };
}

export type PetActorId = 0 | 1 | 2;

export type PetSlangCategory =
  | 'idle'
  | 'pat'
  | 'pat_grumpy'
  | 'combo'
  | 'thinking'
  | 'long_thinking'
  | 'streaming'
  | 'streaming_overclock'
  | 'tool_read'
  | 'tool_edit'
  | 'tool_cmd'
  | 'tool_web'
  | 'celebrate'
  | 'error'
  | 'error_support'
  | 'error_recovered'
  | 'sleep'
  | 'night_idle'
  | 'bg_done'
  | 'drag'
  | 'drag_dizzy'
  | 'toss_hit'
  | 'toss_revenge'
  | 'toss_apology'
  | 'ball_hit'
  | 'food_win'
  | 'food_miss'
  | 'tease'
  | 'send_plane'
  | 'work_banter'
  | 'ctx_heavy'
  | 'ambient_petal'
  | 'ambient_rain';

interface LocalizedLines {
  readonly zh: readonly string[];
  readonly en: readonly string[];
}

/**
 * Per-actor persona dialogue pools:
 * 0 = Lead buddy (composed-on-the-outside coder who cracks under bugs)
 * 1 = Tuxedo cat (snarky prankster, blame-shifter, tsundere)
 * 2 = Beanie penguin (absurdist foodie, sleepy head, exclusive owner of "咕咕嘎嘎")
 */
const ll = (z: string, e: string): LocalizedLines => ({ zh: z.split('|'), en: e.split('|') });

export const PET_ACTOR_SLANG: Readonly<
  Partial<Record<PetSlangCategory, Readonly<Partial<Record<PetActorId, LocalizedLines>>>>>
> = /* @__PURE__ */ (() => ({
  idle: {
    0: ll("精神状态良好，暂时没疯|表面在发呆，实则在待命|今天也是天选牛马|摸鱼是不可能摸鱼的|正在加载今日份耐心", "Mentally stable (mostly)|Idling professionally|Ready to ship anytime|Loading patience…"),
    1: ll("猫生苦短，建议直接躺平|别看我，看你的报错去|有瓜叫我，干活免谈|今天准备写几个新特性？|这班就非上不可吗", "Life is short, take a nap|Wake me for drama only|Shipping bugs or features?|Too cool to work"),
    2: ll("咕咕嘎嘎，脑子已清空|精神状态遥遥领先！|什么时候开饭，急|只要躺得够平，锅就砸不到我|已进入省电发呆模式", "Quack quack, zero thoughts|Vibing on airplane mode|Snack time yet?|Too flat to blame"),
  },
  pat: {
    0: ll("别薅了，头顶快反光了|情绪价值到位，继续搬砖！|摸头可以，加需求免谈|好好好，勉强原谅你加班|手劲不错，像改需求的狠劲", "Careful, balding soon!|Morale +100, back to work!|Pats yes, scope creep no|Alright, forgiven"),
    1: ll("准你撸三秒，超时收费|猫条没到位，先别乱动手动脚|哼，手法勉强及格吧|别摸秃了，明天还要见猫|再撸一口就咬你鼠标线！", "3 seconds max, human|No treats, no pets!|Hmph… acceptable technique|Watch the whiskers!"),
    2: ll("咕咕嘎嘎！再摸就融化了|别戳肚子，小鱼干要晃出来了|好耶，被老板翻牌了！|摸头可以，顺便投喂一下？|大脑已经完全放空，继续！", "Quack! Melting from pats~|Careful, full of fish!|Yay, boss noticed me!|Pat = snack tax, right?"),
  },
  pat_grumpy: {
    0: ll("谁把我强制开机了？！|刚梦到需求一次过…|起床气加载 99%，你最好有事", "Who force-booted me?!|I was dreaming of green builds…|Grumpy mode 99%"),
    1: ll("哈？！吵猫清梦，你完了！|刚睡着就戳，礼貌吗你！|赔我十根猫条，不然免谈！", "Excuse me?! Nap interrupted!|Ten treats for damages!|Do NOT poke a sleeping cat!"),
    2: ll("咕嘎！！刚梦到十斤小鱼干！|谁断我休眠电源了？！|天塌了吗？没塌我继续睡！", "QUACK!! My dream fish!!|Who unplugged my nap?!|Unless prod is down, zzz…"),
  },
  combo: {
    0: ll("五连击！要被撸出火星子了！|停停停！我要原地起飞了！|这手速不去打音游可惜了！", "5x combo! Catching fire!|Stop, reaching orbit!|Rhythm game pro?!"),
    1: ll("住手！猫毛飞得满屏幕都是！|救命！老板进入狂暴撸猫模式！|再点我就要踩你键盘了！", "Fur everywhere, stahp!|Turbo pet overload!|One more tap and I walk on F12!"),
    2: ll("咕咕嘎嘎涡轮增压起飞！！|五连暴击！鹅要转成电风扇了！|哈哈哈哈好痒！救救企鹅！", "QUACK TURBO LIFTOFF!!|Spinning like a fan!|Tickles!! Help!!"),
  },
  thinking: {
    0: ll("CPU 干冒烟了，别催|让我盘盘逻辑，脑子在转了|先算一卦，看这需求怎么解|大脑超频中，请勿拍打", "CPU smoking, hold on|Mapping out the plan…|Consulting the code oracle|Brain overclocking"),
    1: ll("它正在硬想，先别打扰|这题看着有点费脑细胞|坐等大佬憋个大招出来", "Shh, heavy thinking ahead|Burning serious brain cells|Waiting for the big brain play"),
    2: ll("思考中…鹅的内存快溢出了|它在烧脑，我先帮它发会呆", "My RAM just overflowed|I will stare blankly in support"),
  },
  long_thinking: {
    0: ll("这把是高端局，容我再捋捋|脑壳有点烫，正在极限推演", "High-elo problem, still cooking|Deep dive in progress…"),
    1: ll("想这么久，在算宇宙终极答案？|再想下去天都要亮了喂", "Solving meaning of life?|Wake me when the answer drops"),
    2: ll("等得鹅都要自动关机了…|老板喝口水吧，它还在憋大招", "Almost auto-slept waiting…|Grab water, still cooking"),
  },
  streaming: {
    0: ll("灵感来了，直接开写！|丝滑输出中，别眨眼|这套连招你接好了|思路全通，键盘敲冒烟！", "Ideas flowing, shipping now!|Smooth output incoming|Combo locked in!"),
    1: ll("哦哟，开始疯狂吐字了|这波操作有点东西啊", "Ooh, words flying fast|Okay, kinda impressive"),
    2: ll("好耶！它活过来了！|狂暴输出，我负责在旁边喊 666", "It lives!!|I am just here to cheer!"),
  },
  streaming_overclock: {
    0: ll("手速开挂！键盘已经着火了！|全功率飙车，系好安全带！|这吐字速度，根本刹不住！", "Keyboard literally on fire!|Full turbo, buckle up!|No brakes on this stream!"),
    1: ll("好家伙，开了二倍速是吧？！|太快了，猫眼都要看花了！", "2x speed hack?!|Too fast for cat eyes!"),
    2: ll("咕咕嘎嘎！这速度要起飞啦！|狂暴飙车！毛球要吹飞了！", "QUACK!! Going supersonic!|Hold onto my pom-pom!"),
  },
  tool_read: {
    0: ll("让我康康这坨祖传代码|翻箱倒柜找线索中|逐行鉴赏，看看哪里藏雷|破案第一步：先读源码", "Inspecting ancient scrolls|Hunting for clues…|Reading every single line"),
    1: ll("这注释全靠心电感应啊|放大镜擦亮，准备抓内鬼", "Zero comments, pure telepathy|Detective cat on duty"),
    2: ll("密密麻麻，看得鹅两眼一黑|假装看懂了，先点个头", "So many lines… dizzy…|Nodding like I understand"),
  },
  tool_edit: {
    0: ll("祖传代码动大手术中|手搓神仙代码，别急|这刀下去绝对丝滑，信我|精密缝合中，请勿摇晃", "Open-heart code surgery|Hand-crafting clean diffs|Trust the refactor"),
    1: ll("别把本来能跑的改炸了啊|大胆改！出事就说是特性", "Do not break what worked!|If it breaks, call it a feature"),
    2: ll("噼里啪啦！听着就很厉害|我负责递扳手，修好请吃鱼", "Clack clack! Sounds smart!|Handing over the wrench!"),
  },
  tool_cmd: {
    0: ll("玄学祈祷：全绿！全绿！|跑起来了，心脏骤停三秒|求求了，千万别飘红啊|终端启动，听天由命！", "Praying for all green!|Holding breath for exit 0…|No red logs pls!"),
    1: ll("开盘了！赌一根猫条这把飘红|买定离手，我压一遍过！", "Placing bets on red or green!|One treat says it passes!"),
    2: ll("只要我不看日志就没报错|闭眼祈祷中，咕咕保佑全绿", "No error if I close my eyes|Quack blessing for green CI"),
  },
  tool_web: {
    0: ll("场外摇人中，信号满格|联网查攻略，马上回来|正在呼叫外部支援", "Calling in backup!|Checking the docs online|Signal bars maxed out"),
    1: ll("上网偷师去了，嘘——|去外边打探情报咯", "Gathering secret intel…|Peeking outside the sandbox"),
    2: ll("天线竖起来！滴滴滴！|顺便看看小鱼干打折没", "Antenna up! Beep boop!|Check if fish is on sale too"),
  },
  celebrate: {
    0: ll("拿下！今天又是天选牛马|稳稳落地，深藏功与名|一次过？我甚至有点不习惯|优雅收工，建议直接加鸡腿", "Clean W! Ship it!|First try? Feels illegal|Done and dusted!"),
    1: ll("居然真跑通了，算你有点东西|好耶，可以名正言顺摸鱼了|老板牛哇，这波我吹爆", "Wait, it actually worked?!|Legal slack-off time!|Okay boss, respect"),
    2: ll("收工！奖励自己三条小鱼干|咕咕嘎嘎拿下！精神状态满血|赢麻了！宣布今天提前下班！", "Quack W! Three fish earned!|We won! Clocking out early!"),
  },
  error: {
    0: ll("寄了！红字直接糊脸！|救命！这报错比我命还长|红温预警！先别摔键盘！|翻车了翻车了，马上抢救！", "Welp, wall of red text!|Code red! Save the keyboard!|Crash landing, fixing now!"),
    1: ll("先声明，这行绝对不是我改的|哇哦，喜提大红字一串", "Not my commit, check git blame!|Ooh, spicy red stack trace"),
    2: ll("莫慌，喝口冰美式压压惊|咕嘎！要不咱直接回滚吧…", "Panic-sipping iced coffee|Quack… git revert maybe?"),
  },
  error_support: {
    0: ll("别慌，马上定位根因！|小场面，深呼吸救一下", "Stay calm, tracing root cause!|We can patch this!"),
    1: ll("先声明，这行真不是我写的！|没事，删了重写算新功能|经典红字，建议重启试试", "Check git blame, not me!|Delete it and call it v2|Have you tried turning it off?"),
    2: ll("莫慌！递杯冰美式给你降降温|咕咕嘎嘎，实在不行就回滚吧|天塌不了，先吃口鱼干压压惊", "Emergency iced coffee incoming!|Quack, rollback is always free|Snack first, panic later"),
  },
  error_recovered: {
    0: ll("起死回生！刚才差点写遗书|医学奇迹！居然真救回来了！|就说问题不大吧（擦冷汗）", "Back from the dead!|Absolute miracle fix!|Never doubted us (sweating)"),
    1: ll("我就说能过（假装刚才没溜）|好险，差点要提桶跑路了", "Knew it! (hides packed bag)|Barely dodged disaster"),
    2: ll("咕咕嘎嘎！复活成功！不用跑路啦！|劫后余生，必须加餐庆祝！", "QUACK!! We survived!!|Celebration fish unlocked!"),
  },
  sleep: {
    0: ll("电量耗尽，先充会电…|灵魂已离线，有事请摇人|先眯五分钟，真就五分钟", "Battery 1%, recharging…|Soul offline, ping later|5-minute power nap…"),
    1: ll("猫要午睡，天大的事等会说|已进入静音节能模式…", "Cat nap in progress…|Silent mode active"),
    2: ll("咕咕…小鱼干别跑…Zzz|关机中，梦里什么都有…", "Quack… dream fish… Zzz|Shutting down cleanly…"),
  },
  night_idle: {
    0: ll("凌晨还在肝，你是懂修仙的|头发说它想先去睡了|熬最晚的夜，修最野的 Bug", "Midnight coding cult member|Your pillow misses you|Late-night bug hunting"),
    1: ll("这点了还不睡，比猫还精神？|夜猫子认证，给你颁个熬夜奖", "Still awake? Out-napping a cat|Certified night owl"),
    2: ll("困得鹅都要栽倒了…喝口咖啡撑住|咕咕…凌晨的 Bug 格外嚣张啊", "Barely awake… need espresso…|Midnight bugs hit different"),
  },
  bg_done: {
    0: ll("隔壁线程拿下！双线开花！|后台那位已经提前交卷啦", "Side thread nailed it!|Background task finished!"),
    1: ll("另一边跑完了，快去验收！|后台打工仔已收工，速看", "Other tab finished, go check!|Sidekick clocked out!"),
    2: ll("好耶！后台那把也赢麻了！|叮咚！隔壁任务送达啦", "Ding! Side quest complete!|Double W across tabs!"),
  },
  drag: {
    0: ll("放我下来！我要报警了！|命运的后颈皮被拿捏了！|高空作业！记得买意外险！", "Put me down! Calling HR!|Scruff grabbed! Help!|No harness up here!"),
    1: ll("放肆！敢拎猫的后颈皮？！|快放猫下来，不然挠你窗口！|哇啊！恐高猫要晕了！", "Unhand this cat immediately!|I will scratch the toolbar!|Too high! Abort!"),
    2: ll("咕咕嘎嘎！企鹅不能飞啊！！|救命！被老板空投出去了！|轻点晃，早饭要甩出来啦！", "QUACK! Penguins cannot fly!!|Air-dropped against my will!|Gentle! Full of snacks!"),
  },
  drag_dizzy: {
    0: ll("别摇了…满屏幕都是星星…|这比坐过山车还离谱…", "Stop shaking… seeing stars…|Worse than a roller coaster…"),
    1: ll("猫要吐了…快停下你个魔鬼…|整个世界都在转圈圈…", "Motion sickness… stahp…|Room is spinning…"),
    2: ll("咕嘎…我是谁…我在哪…|摇匀了也没法变成奶昔啊…", "Quack… who am I…|Do not shake the penguin!"),
  },
  toss_hit: {
    0: ll("天降横祸！谁空投队友？！|哎哟！我脑袋不是保龄球！|公报私仇是吧？！", "Incoming buddy missile?!|Not a bowling pin!|Hey! Friendly fire!"),
    1: ll("谁扔的暗器！碰瓷呢？！|好家伙，拿队友当炮弹使？！|猫都要被砸成猫饼了！", "Who threw a coworker at me?!|Flattened like a pancake!|Friendly fire!!"),
    2: ll("咕嘎！哪来的不明飞行物！|哎哟！把我毛球都撞歪了！|干嘛砸鹅！我只是路过的！", "QUACK! UFO impact!!|You crooked my pom-pom!|Innocent bystander down!"),
  },
  toss_revenge: {
    0: ll("礼尚往来！吃我一记铁头功！|还你一下，这下扯平了！", "Payback bonk!|Now we are even!"),
    1: ll("敢砸猫？还你一记猫猫拳！|君子报仇，不过三秒！", "Take this cat boop!|Revenge served warm!"),
    2: ll("咕嘎反击！撞回去！|不许欺负老实鹅，顶你一下！", "Quack counter-attack!|Boink! Back at you!"),
  },
  toss_apology: {
    0: ll("别打别打！是老板扔的我！|冤枉啊，我也是身不由己！", "Hey! The boss threw me!|I was just a projectile!"),
    1: ll("有本事找鼠标去，别撞猫！|我只是颗无辜的炮弹！", "Blame the cursor, not me!|Innocent cannonball here!"),
    2: ll("咕嘎！别打我，我没长翅膀！|冤有头债有主，去找老板！", "Quack! I did not steer!|Take it up with the mouse!"),
  },
  ball_hit: {
    0: ll("看我这记倒挂金钩！|漂亮传球，接稳了！|头球攻门，谁拦得住！", "Bicycle kick!|Clean pass!|Header shot!"),
    1: ll("这球是猫的，谁抢咬谁！|看我猫猫大力抽射！|丝滑停球，国足缺我一个", "Mine! Paws off!|Cat power shot!|Pro striker right here"),
    2: ll("咕咕嘎嘎！看鹅的铁头功！|接住了！差点被球带飞！|别抢别抢，轮到鹅踢了！", "Quack header!|Got it! Almost lifted off!|My turn!"),
  },
  food_win: {
    0: ll("干饭不积极，思想有问题！|真香！血条瞬间回满！|手快有手慢无，拿捏！", "HP restored to 100%!|So good~|Fastest hands win!"),
    1: ll("猫的速度，你们望尘莫及！|炫完了，顺便舔舔爪子|多谢老板赏饭，下次双倍！", "Cat reflexes undefeated!|Delicious, double next time!|Nom nom, mine!"),
    2: ll("干饭王驾到！统统闪开！|咕咕嘎嘎！天下第一干饭鹅！|三秒炫完！还有第二份吗？", "Snack speedrun WR!|QUACK! Champion eater!|Gone in 3 seconds! Encore?"),
  },
  food_miss: {
    0: ll("不是，连口汤都不留啊？！|终究是晚了半步…心碎了|下把一定开加速抢！", "Not even a crumb left?!|Half a step too slow…|Next one is mine!"),
    1: ll("喂！那是猫先看上的！|吃这么快，也不怕噎着！|哼，记仇了，今晚拆家", "Hey, I called dibs!|Slow down, you vacuum!|Remembering this betrayal"),
    2: ll("我的小鱼干！！还我！！|咕嘎…慢了一拍，世界灰暗了|老板再发一份吧求求了…", "MY FISH!! NOOO!!|Quack… dark times…|Boss, drop another pls…"),
  },
  tease: {
    0: ll("鼠标别跑！让我逮住你！|拿我当猫逗呢这是？", "Hold still cursor!|Hey, I am not a kitten!"),
    1: ll("抓到激光点…啊不是，鼠标！|别晃了，猫的猎杀本能醒了！|站住别跑！今天必拿下你！", "Red dot—wait, cursor!|Hunter mode activated!|Almost caught it!"),
    2: ll("咕咕嘎嘎！追不上但很开心！|那是好吃的吗？扑它！", "Quack! No idea why we run!|Is cursor edible?!"),
  },
  send_plane: {
    0: ll("需求已发射，冲鸭！|纸飞机起飞，坐等捷报！|收到指令，全员开工！", "Prompt launched!|Paper plane away!|Copy that, rolling out!"),
    1: ll("又发新活了，猫先精神支持|发射！祝这把一次过", "New task! Moral support ON|Launched! Fingers crossed"),
    2: ll("嗖——飞出去啦！|起飞！希望能早点下班", "Whoosh! Liftoff!|Away it goes!"),
  },
  work_banter: {
    0: ll("稳住稳住，这波能赢|全员专注，拒绝翻车|别急，好饭不怕晚", "Steady now, we got this|Locked in, zero crashes"),
    1: ll("旁边喊加油也算加班吧|我看这波挺稳，先押个赢|辛苦了，我替你摸会鱼", "Cheering counts as overtime|Looking solid from here"),
    2: ll("递杯冰美式，继续冲！|我负责喊 666，干活靠你们|祈祷这把丝滑通关！", "Iced coffee delivery!|Cheering at max volume!"),
  },
  ctx_heavy: {
    0: ll("背包快撑爆了！点我压缩一下！|上下文告急，再聊要失忆啦！", "Backpack bursting! /compact pls!|Context near limit!"),
    1: ll("这包比我还重，快瘦瘦身吧|上下文红线了，救救主宠！", "That pack looks heavy, compact it!|Context redline!"),
    2: ll("推不动啦！快发个 /compact！|内存快撑破了，给它减减负吧！", "Too heavy to push! /compact!|Brain full, trim time!"),
  },
  ambient_petal: {
    0: ll("头顶长花了！别动，挺帅|花瓣精准空投我脑门上", "Direct hit by a petal!|Free floral hat!"),
    1: ll("猫顶落花，颜值又涨十分|哇，有花瓣掉我耳朵上了", "Cat + blossom = 10/10 vibe|Ooh, petal on my ear!"),
    2: ll("咕嘎！头顶这朵能吃吗？|好浪漫，鹅成氛围感担当了", "Quack! Is this flower edible?|Peak aesthetic penguin"),
  },
  ambient_rain: {
    0: ll("还好带了伞，稳得一批|听着雨声敲代码，有点惬意", "Glad I brought the umbrella|Cozy rain-coding vibes"),
    1: ll("猫最讨厌淋雨了，伞往这边歪点！|下雨天最适合窝着睡觉了", "Share that umbrella, no wet fur!|Perfect weather for naps"),
    2: ll("企鹅不怕水，但蹭个伞也行|雨天配冰美式，精神状态绝了", "Waterproof, still sharing!|Rainy day iced coffee mood"),
  },
}))();

function buildDefaultSlangLines(): Readonly<Record<PetSlangCategory, LocalizedLines>> {
  const pick: Partial<Record<PetSlangCategory, PetActorId>> = {
    long_thinking: 1,
    error_support: 1,
    food_win: 2,
    food_miss: 2,
    tease: 1,
  };
  const out = {} as Record<PetSlangCategory, LocalizedLines>;
  for (const [k, pool] of Object.entries(PET_ACTOR_SLANG) as Array<[PetSlangCategory, Partial<Record<PetActorId, LocalizedLines>>]>) {
    out[k] = pool[pick[k] ?? 0]!;
  }
  out.idle = {
    zh: [...PET_ACTOR_SLANG.idle![0]!.zh, ...PET_ACTOR_SLANG.idle![2]!.zh],
    en: [...PET_ACTOR_SLANG.idle![0]!.en, ...PET_ACTOR_SLANG.idle![2]!.en],
  };
  out.work_banter = {
    zh: [...PET_ACTOR_SLANG.work_banter![0]!.zh, ...PET_ACTOR_SLANG.work_banter![1]!.zh],
    en: [...PET_ACTOR_SLANG.work_banter![0]!.en, ...PET_ACTOR_SLANG.work_banter![1]!.en],
  };
  return out;
}

export const PET_SLANG_LINES: Readonly<Record<PetSlangCategory, LocalizedLines>> =
  /* @__PURE__ */ buildDefaultSlangLines();

/**
 * Picks a persona-matched meme/slang micro-line for the given category, actor, and locale
 * without repeating the immediate last line.
 */
export function pickPetSlangLine(
  category: PetSlangCategory,
  locale: 'zh' | 'en',
  seed = Math.random(),
  avoid = '',
  actor?: PetActorId
): string {
  const actorPool = actor !== undefined ? PET_ACTOR_SLANG[category]?.[actor]?.[locale] : undefined;
  const pool = actorPool && actorPool.length > 0 ? actorPool : PET_SLANG_LINES[category][locale];
  if (pool.length === 0) return '';
  if (pool.length === 1) return pool[0];
  const idx = Math.floor(Math.abs(seed) * pool.length) % pool.length;
  const candidate = pool[idx];
  if (candidate === avoid) {
    return pool[(idx + 1) % pool.length];
  }
  return candidate;
}

export type PetSkitId =
  | 'hat_steal'
  | 'pass_pot'
  | 'fake_busy'
  | 'bug_chase'
  | 'bet_build'
  | 'hype_twist'
  | 'wake_prank'
  | 'imitate_boss'
  | 'coffee_sos'
  | 'nudge_duel'
  | 'fish_heist'
  | 'highfive_fail';

export type PetActorExpr = 'normal' | 'happy' | 'angry' | 'shock' | 'sleep' | 'smug' | 'dizzy';
export type PetActorProp =
  | 'anger'
  | 'heart'
  | 'sweat'
  | 'coffee'
  | 'flag'
  | 'hat'
  | 'shades'
  | 'pot'
  | 'bug'
  | 'keyboard'
  | 'megaphone'
  | 'flame'
  | null;

export type PetFlyingPropKind = 'pot' | 'hat' | 'fish' | 'snowball' | 'paper' | 'code_block';

export interface PetSkitCue {
  /** Milliseconds from skit start */
  readonly atMs: number;
  /** 0 = main pet, 1 = tuxedo cat, 2 = beanie penguin */
  readonly actor: PetActorId;
  /** Offset in CSS px relative to the skit's dynamic stage anchor */
  readonly dx?: number;
  /** Upward hop impulse (px/s) */
  readonly hop?: number;
  /** Optional facing override: 1 right, -1 left */
  readonly face?: 1 | -1;
  readonly expr?: PetActorExpr;
  readonly prop?: PetActorProp;
  /** Temporarily renders penguin without its red beanie during hat-stealing gags */
  readonly hatless?: boolean;
  /** Launches a physical parabolic pixel prop from this actor toward a teammate */
  readonly toss?: { readonly kind: PetFlyingPropKind; readonly toActor: PetActorId };
  readonly textZh?: string;
  readonly textEn?: string;
  readonly holdMs?: number;
}

export interface PetSkitDef {
  readonly id: PetSkitId;
  readonly minActors: 2 | 3;
  readonly durationMs: number;
  readonly cues: readonly PetSkitCue[];
}

function sc(
  atMs: number,
  actor: PetActorId,
  dx: number,
  face: 1 | -1,
  expr: PetActorExpr,
  prop: PetActorProp,
  textZh?: string,
  textEn?: string,
  holdMs?: number,
  hop?: number,
  hatless?: boolean,
  toss?: PetSkitCue['toss']
): PetSkitCue {
  const cue: {
    atMs: number;
    actor: PetActorId;
    dx: number;
    face: 1 | -1;
    expr: PetActorExpr;
    prop: PetActorProp;
    textZh?: string;
    textEn?: string;
    holdMs?: number;
    hop?: number;
    hatless?: boolean;
    toss?: PetSkitCue['toss'];
  } = { atMs, actor, dx, face, expr, prop };
  if (textZh !== undefined) cue.textZh = textZh;
  if (textEn !== undefined) cue.textEn = textEn;
  if (holdMs !== undefined) cue.holdMs = holdMs;
  if (hop !== undefined) cue.hop = hop;
  if (hatless !== undefined) cue.hatless = hatless;
  if (toss !== undefined) cue.toss = toss;
  return cue;
}

/**
 * Visual-first choreographed multi-pet skits with physical props, chases, and comedic punchlines.
 */
export const PET_SKITS: readonly PetSkitDef[] = /* @__PURE__ */ (() => [
  {
    id: 'hat_steal',
    minActors: 3,
    durationMs: 10_200,
    cues: [
      sc(0, 2, -56, 1, 'normal', null, undefined, undefined, undefined, undefined, false),
      sc(60, 1, -32, -1, 'smug', null),
      sc(120, 0, 54, -1, 'normal', null),
      sc(520, 2, -56, 1, 'shock', 'flame', undefined, undefined, undefined, 120, true, { kind: 'hat', toActor: 1 }),
      sc(540, 1, 18, 1, 'smug', 'hat', '帽子不错，猫征用了！', 'Nice beanie, mine now!', 2_800, 110),
      sc(2_250, 2, -8, 1, 'angry', 'flame', '还我毛球！我要变秃鹅了！', 'Give it back! Bald alert!', 2_900, 135, true),
      sc(2_450, 1, 78, -1, 'smug', 'hat', undefined, undefined, undefined, 90),
      sc(4_350, 1, 82, -1, 'smug', 'hat', '抓不到我吧，略略略~', 'Too slow, catch me!', 2_500, 80),
      sc(5_480, 1, 82, -1, 'shock', null, undefined, undefined, undefined, 90, undefined, { kind: 'hat', toActor: 2 }),
      sc(5_750, 2, 64, 1, 'angry', 'flame', '咕咕嘎嘎！敢动鹅的本体！', 'QUACK! Nobody touches the pom!', 2_900, 145, false),
      sc(5_820, 1, 96, 1, 'dizzy', 'sweat', undefined, undefined, undefined, 130),
      sc(7_600, 0, 10, 1, 'normal', 'sweat', '每天都在演猫和企鹅…', 'Tom & Penguin every day…', 2_600),
    ],
  },
  {
    id: 'pass_pot',
    minActors: 3,
    durationMs: 9_800,
    cues: [
      sc(0, 0, 44, -1, 'angry', 'pot', '线上炸了！这口黑锅谁背？', 'Prod broke! Who takes the blame?', 2_900, 95),
      sc(120, 1, -2, 1, 'shock', null),
      sc(180, 2, -54, 1, 'normal', null),
      sc(1_850, 0, 24, -1, 'angry', null, undefined, undefined, undefined, undefined, undefined, { kind: 'pot', toActor: 1 }),
      sc(2_140, 1, -14, -1, 'shock', 'pot', '锅太大！我只是路过的猫！', 'Not me! Just passing through!', 2_800, 125),
      sc(4_120, 1, -26, -1, 'smug', null, undefined, undefined, undefined, undefined, undefined, { kind: 'pot', toActor: 2 }),
      sc(4_400, 2, -64, 1, 'sleep', 'shades', '只要我睡得够快，锅就追不上我', 'Too asleep to blame…', 3_100, undefined, undefined, { kind: 'pot', toActor: 0 }),
      sc(6_850, 0, 36, -1, 'dizzy', 'pot', '行吧，终究是我扛下了所有…', 'Fine, I will fix it myself…', 2_900, 75),
    ],
  },
  {
    id: 'fake_busy',
    minActors: 2,
    durationMs: 9_200,
    cues: [
      sc(0, 1, -18, 1, 'smug', 'shades', '今天先战略性摸一会鱼', 'Strategic slacking mode ON', 2_800),
      sc(1_550, 2, -64, 1, 'sleep', null, '赞成，已进入精神离职…', 'Agreed, mentally offline…', 2_700),
      sc(3_650, 0, 48, -1, 'shock', 'megaphone', '警报！老板切回窗口了！', 'ALERT! Boss is looking!', 2_800, 120),
      sc(5_150, 1, -18, 1, 'shock', 'keyboard', '我在重构核心架构！', 'Refactoring core engine!', 2_900, 150),
      sc(5_950, 2, -64, 1, 'shock', 'keyboard', '我在给代码敲电子木鱼！', 'Blessing the build!', 2_900, 145),
    ],
  },
  {
    id: 'bug_chase',
    minActors: 3,
    durationMs: 9_600,
    cues: [
      sc(0, 1, -10, 1, 'shock', 'bug', '快看！抓到一只野生的 Bug！', 'Whoa! A wild bug appeared!', 2_800, 95),
      sc(1_950, 0, 24, -1, 'smug', null, '别怕，看我单手按死它', 'Easy, watch me squash it', 2_700, 85),
      sc(3_950, 1, -44, 1, 'smug', null),
      sc(4_000, 0, 64, 1, 'shock', 'bug', '救命它咬我！快删库跑路！', 'IT BIT ME! Burn the repo!', 3_000, 155),
      sc(6_450, 2, -4, 1, 'smug', 'shades', '莫慌，写进文档就叫特性', 'Document it, now it is a feature', 3_000),
    ],
  },
  {
    id: 'bet_build',
    minActors: 3,
    durationMs: 9_600,
    cues: [
      sc(0, 1, -14, 1, 'smug', null, '开盘了！下把构建绿不绿？', 'Place bets! Will CI pass?', 2_700, 80),
      sc(1_900, 2, -60, 1, 'happy', 'flag', '押三条小鱼干：必须一遍过！', 'Three fish on first-try green!', 2_800, 105),
      sc(3_850, 0, 42, -1, 'smug', 'shades', '别猜了，我写的码能出错？', 'My code? Flawless.', 2_600, 90),
      sc(5_900, 0, 42, -1, 'shock', 'sweat', '…等下，刚才少写个分号', '…wait, missed a semicolon', 2_800, 60),
      sc(7_250, 2, -48, 1, 'angry', 'flame', '黑幕！快退我小鱼干！', 'Rigged! Refund my fish!', 2_500, 135),
      sc(7_300, 1, -8, 1, 'shock', 'sweat', undefined, undefined, undefined, 115),
    ],
  },
  {
    id: 'hype_twist',
    minActors: 2,
    durationMs: 9_000,
    cues: [
      sc(0, 1, -20, 1, 'happy', 'heart', '刚才那波操作，属实降维打击', 'That last move was pure genius', 2_800, 90),
      sc(1_900, 2, -64, 1, 'happy', 'flag', '建议直接写进教科书！', 'Put it in a textbook!', 2_600, 105),
      sc(3_750, 0, 36, -1, 'smug', 'shades', '低调，也就发挥了三成实力', 'Humble flex, barely tried', 2_700, 95),
      sc(5_750, 1, -20, 1, 'smug', null, '我夸的是老板，没夸你', 'I meant the boss, not you', 2_800),
      sc(7_100, 0, 36, -1, 'shock', 'sweat', '……当我刚才没说话', '…pretend I said nothing', 2_400),
    ],
  },
  {
    id: 'wake_prank',
    minActors: 3,
    durationMs: 9_200,
    cues: [
      sc(0, 2, -52, 1, 'sleep', null, '咕咕…十斤小鱼干…Zzz', 'Quack… ten pounds of fish…', 2_600),
      sc(1_850, 1, -22, -1, 'smug', 'megaphone', '醒醒！老板发年终奖了！', 'Wake up! Bonus time!', 2_700, 75),
      sc(3_650, 2, -52, 1, 'shock', null, '哪呢哪呢？！鹅醒了！', 'WHERE?! I am awake!!', 2_600, 165),
      sc(5_450, 1, 18, -1, 'smug', null, '骗你的，快帮我看报错', 'Jk, help me read logs', 2_700),
      sc(6_850, 2, -8, 1, 'angry', 'flame', '今天不是你进医院就是我进锅！', 'You have chosen chaos!!', 2_700, 145),
      sc(7_000, 1, 64, 1, 'shock', 'sweat', undefined, undefined, undefined, 110),
    ],
  },
  {
    id: 'imitate_boss',
    minActors: 2,
    durationMs: 8_600,
    cues: [
      sc(0, 1, -16, 1, 'smug', 'megaphone', '咳咳，这需求很简单，五分钟吧', 'Quick 5-minute tweak, easy', 3_000, 80),
      sc(2_350, 0, 36, -1, 'shock', 'sweat', '哥别演了，我 PTSD 犯了', 'Stop, triggering my PTSD!', 2_900, 115),
      sc(4_750, 2, -62, 1, 'happy', 'flag', '收到！马上连夜画大饼！', 'On it! Baking huge promises!', 3_000, 110),
    ],
  },
  {
    id: 'coffee_sos',
    minActors: 3,
    durationMs: 9_200,
    cues: [
      sc(0, 0, 42, -1, 'dizzy', 'sweat', '不行了，血条只剩 1%…', 'HP at 1%… fading out…', 2_800),
      sc(2_050, 2, 12, 1, 'happy', 'coffee', '急救物资到！冰美式续命！', 'Medic! Iced coffee IV!', 2_800, 100),
      sc(4_250, 0, 42, -1, 'happy', 'flame', '复活！还能再写十个模块！', 'REVIVED! Ten more modules!', 2_900, 155),
      sc(6_450, 1, -44, 1, 'smug', null, '真好哄，一杯咖啡就满血', 'One cup and totally wired', 2_700),
    ],
  },
  {
    id: 'nudge_duel',
    minActors: 2,
    durationMs: 8_600,
    cues: [
      sc(0, 0, 14, -1, 'normal', null),
      sc(120, 1, 4, 1, 'smug', null, '地板好凉，借我靠一下', 'Floor is cold, scoot over', 2_600),
      sc(1_550, 0, 52, -1, 'shock', 'sweat', '这叫靠？这是物理冲撞！', 'That was a body slam!', 2_800, 125),
      sc(3_750, 1, 24, 1, 'happy', 'heart', '哎呀，猫能有什么坏心思', 'Just a harmless little cat~', 2_800, 70),
      sc(5_850, 0, 44, -1, 'happy', 'heart', '下不为例，挤扁了算工伤', 'Fine, filing workers comp', 2_700),
    ],
  },
  {
    id: 'fish_heist',
    minActors: 3,
    durationMs: 9_000,
    cues: [
      sc(0, 2, -62, -1, 'smug', 'heart', '趁它俩发呆，偷偷炫口鱼干', 'Secret snack while they idle~', 2_800),
      sc(2_050, 1, -32, -1, 'angry', 'flame', '好家伙，背着猫吃独食？！', 'Snacking behind my back?!', 2_800, 125),
      sc(4_100, 2, -10, 1, 'shock', 'sweat', '咕咕嘎嘎！这是我的精神食粮！', 'QUACK! Emotional support fish!', 2_800, 150, undefined, { kind: 'fish', toActor: 0 }),
      sc(6_250, 0, 44, -1, 'smug', null, '见者有份，交一半保护费', 'Squad tax: split it in half', 2_700, 80),
    ],
  },
  {
    id: 'highfive_fail',
    minActors: 2,
    durationMs: 8_800,
    cues: [
      sc(0, 0, 30, -1, 'happy', null, '这波稳了，来个击掌！', 'Nailed it! High five!', 2_600, 90),
      sc(1_850, 1, -16, -1, 'smug', 'shades', '太幼稚，高冷猫不玩这个', 'Too cool for high fives', 2_700),
      sc(3_750, 0, 30, -1, 'shock', 'sweat', '……气氛突然凝固', '…awkward silence…', 2_500),
      sc(5_350, 2, 4, 1, 'happy', 'heart', '我来！咕咕嘎嘎拍一个！', 'I got you! QUACK FIVE!', 2_800, 155),
      sc(5_450, 0, 30, -1, 'happy', 'heart', undefined, undefined, undefined, 155),
    ],
  },
])();

export function pickRandomPetSkit(
  actorCount: number,
  seed = Math.random(),
  avoidId?: PetSkitId | null
): PetSkitDef | null {
  const eligible = PET_SKITS.filter((s) => s.minActors <= actorCount);
  if (eligible.length === 0) return null;
  if (eligible.length === 1) return eligible[0];
  const idx = Math.floor(Math.abs(seed) * eligible.length) % eligible.length;
  const pick = eligible[idx];
  if (avoidId && pick.id === avoidId) {
    return eligible[(idx + 1) % eligible.length];
  }
  return pick;
}

// ===== Context-Aware User-Action Reaction Scenarios =====

export type PetUserReactionKind =
  | 'typing_fever'
  | 'hesitate'
  | 'prompt_bug'
  | 'prompt_praise'
  | 'prompt_scold'
  | 'prompt_summon'
  | 'file_drag'
  | 'file_drop'
  | 'copy_code'
  | 'stop_brake'
  | 'model_switch'
  | 'session_switch'
  | 'fast_scroll'
  | 'welcome_back'
  | 'theme_light'
  | 'theme_dark'
  | 'break_care';

export interface PromptReactionMatch {
  readonly reaction: 'prompt_bug' | 'prompt_praise' | 'prompt_scold' | 'prompt_summon';
  readonly autoToy?: PetToyKind;
}

const CODE_SNIPPET_NOISE_RE = /(?:```|=>|\b(?:const|let|var|function|import|return)\b|\{[^{}]*;)/;
const DEV_SPEC_NOISE_RE =
  /(?:按钮|样式|组件|接口|参数|字段|页面|路由|配置|校验|判断|如果|当.{0,6}时|返回|状态码|逻辑|功能|需求|电子宠物|对话|交互|文案|优化|修改|调整|加上|新增|实现|重构|设计)/;
const NEGATION_NOISE_RE = /(?:不够|不好|不太|不怎么|别|不要|没那么|不是太)/;
const BUG_DESIGN_NOISE_RE = /(?:加个|加上|新增|展示|显示|设计|处理|兜底|补充|弹窗).{0,6}(?:报错|异常|失败|提示)/;

const PROMPT_TOY_YARN_RE = /(?:毛线球|扔个?球|玩球|yarn\s*ball)/i;
const PROMPT_TOY_FISH_RE = /(?:小鱼干|猫条|喂鱼干|fish\s*snack)/i;
const PROMPT_TOY_COFFEE_RE = /(?:冰美式|来杯咖啡|喝杯?咖啡|续命咖啡|iced\s*coffee)/i;
const PROMPT_SUMMON_RE = /(?:小猫|猫猫|企鹅|小鹅|咕咕嘎嘎|摸摸头|贴贴|干饭王|小宠物|出来玩|表演一个|演一段)/i;
const PROMPT_PRAISE_RE =
  /(?:谢谢|感谢|太棒|真棒|真香|真好看|超好看|太好看|真可爱|好可爱|牛逼|牛哇|牛啊|厉害|完美|真不错|太强|干得漂亮|超喜欢|\b(?:thanks|thank you|awesome|great job|nice work|good job|perfect|love it)\b)/i;
const PROMPT_SCOLD_RE =
  /(?:重写|重来|重做|搞错了|全错了|不对啊|不对呀|不太对|这个不对|太慢了|好慢|怎么又|无语了|太丑了|笨死了|什么鬼|牛头不对马嘴|\b(?:wrong|redo|too slow|broken again|fix this mess)\b)/i;
const PROMPT_BUG_RE =
  /(?:修一下|修个?\s*bug|排查|报错|异常|崩溃|不生效|挂了|卡死|怎么回事|\b(?:bug|error|crash|exception|broken|debug)\b)/i;

/**
 * Pure local regex classifier for user prompt flavor easter eggs (never persists or sends prompt text).
 * Guards against matching ordinary engineering specs, code snippets, or meta-discussion as emotional prompts.
 */
export function classifyPromptReaction(rawText: string): PromptReactionMatch | null {
  const text = rawText.trim();
  if (text.length < 2) return null;
  const looksLikeCode = CODE_SNIPPET_NOISE_RE.test(text);

  if (!looksLikeCode && text.length <= 64) {
    if (PROMPT_TOY_YARN_RE.test(text)) {
      return { reaction: 'prompt_summon', autoToy: 'yarn' };
    }
    if (PROMPT_TOY_FISH_RE.test(text)) {
      return { reaction: 'prompt_summon', autoToy: 'fish' };
    }
    if (PROMPT_TOY_COFFEE_RE.test(text)) {
      return { reaction: 'prompt_summon', autoToy: 'coffee' };
    }
  }

  const hasDevSpecContext = DEV_SPEC_NOISE_RE.test(text);

  if (!looksLikeCode && !hasDevSpecContext && text.length <= 36 && PROMPT_SUMMON_RE.test(text)) {
    return { reaction: 'prompt_summon' };
  }

  if (
    !looksLikeCode &&
    !hasDevSpecContext &&
    !NEGATION_NOISE_RE.test(text) &&
    text.length <= 28 &&
    PROMPT_PRAISE_RE.test(text)
  ) {
    return { reaction: 'prompt_praise' };
  }

  if (
    !looksLikeCode &&
    !hasDevSpecContext &&
    text.length <= 36 &&
    PROMPT_SCOLD_RE.test(text)
  ) {
    return { reaction: 'prompt_scold' };
  }

  if (!BUG_DESIGN_NOISE_RE.test(text) && PROMPT_BUG_RE.test(text)) {
    return { reaction: 'prompt_bug' };
  }

  return null;
}

export const PET_REACTION_LINES: Readonly<Record<PetUserReactionKind, LocalizedLines>> = /* @__PURE__ */ (() => ({
  typing_fever: ll("这手速！键盘要冒火星子了！|哒哒哒起飞！像极了赶上线！|老板开狂暴打字模式了！|键盘：我做错了什么要这么敲我", "Blazing WPM!|Keyboard on fire!|Typing overdrive!"),
  hesitate: ll("写了又删，在斟酌史诗级措辞？|刚才那句挺好的，别纠结啦|没事慢慢组织语言，不催~|疯狂撤回中，像极了发微信给甲方", "Second thoughts?|Take your time~|Drafting carefully…"),
  prompt_bug: ll("捉虫小队全员一级戒备！|放大镜就位，看看谁在捣鬼！|出 Bug 了？莫慌，马上开查！|侦探模式启动，先抓真凶！", "Bug squad roll out!|Hunt that bug!|Debug mode ON!"),
  prompt_praise: ll("被夸了！今天干活都有劲了！|情绪价值拉满！嘴角压不住了！|好耶！老板满意就是最大排面！|收到好评，继续卷起来！", "Yay! Praised!|Morale maxed out~|Best boss ever!"),
  prompt_scold: ll("滑跪认错！马上回炉重造！|别红温！这就给您重新整！|已老实，立刻端正态度返工！|收到批评，马上把锅背好重来！", "Oops, my bad!|Redoing ASAP!|Sweating bullets, fixing now!"),
  prompt_summon: ll("叫我呢？！全员火速抢镜！|听见暗号啦！空降报到！|来了来了，老板有何指示？|是谁在点名小队？！", "You called?!|Present and ready!|Squad reporting in!"),
  file_drag: ll("空投物资来啦？全员接住！|抬头！天上掉新文件了！|哇，有新情报要投喂！", "Incoming drop!|I will catch it!|Ooh, new files!"),
  file_drop: ll("稳稳接住！拆包开干！|空投签收成功，开始研读！|物资入库，马上安排！", "Caught it! On it!|Package received!|Got the files!"),
  copy_code: ll("代码被采纳啦！成就感拉满！|复制即认可，这波稳稳落地！|喜提 Ctrl+C，直接上生产！|好耶，终于不是白写的代码！", "Code adopted! W!|Clean copy!|Shipped to clipboard!"),
  stop_brake: ll("急刹！吱——差点飞出去！|收到！全员原地拉手刹！|紧急迫降！方向盘锁死了！|停停停！差点刹不住车！", "Full brakes!|Whoa, stopping!|Emergency halt!"),
  model_switch: ll("换新引擎啦！战力升级！|全员换装，新大脑已上线！|引擎轰鸣！看看新模型有多猛！", "New engine online!|Power-up!|Fresh model ready!"),
  session_switch: ll("切换新战场！瞬移报到！|传送成功，看看这边什么活~|新会话加载，小队已就位！", "New thread, new vibe!|Teleported in!|Fresh workspace!"),
  fast_scroll: ll("慢点滑！鹅要晕车了！|风好大！毛球差点吹飞！|开启考古模式，翻这么远？", "Whoa, getting dizzy!|Hold onto my hat!|Speed scrolling!"),
  welcome_back: ll("老板回来啦！茶都温着呢！|刚才差点以为你要放我们下班了|欢迎回归工位，继续开卷！|终于回来了，小队差点睡着", "Welcome back!|Missed you!|Ready when you are!"),
  theme_light: ll("好亮！谁把闪光弹扔过来了！|开灯模式！墨镜快递给我！|天亮了，全员精神抖擞！", "Flashbang! So bright!|Daytime mode!|Sunny vibes!"),
  theme_dark: ll("暗黑模式真香，眼睛瞬间得救！|切回夜战模式，专业感拉满！|护眼暗色，适合继续修仙~", "Cozy dark mode~|Night ops active!|Easy on the eyes!"),
  break_care: ll("连肝好久啦，喝口水伸个懒腰 ☕|颈椎发来抗议，快起来活动两分钟~|续杯水歇口气，代码跑不掉的！", "Hydration check! ☕|Quick stretch break~|Refill your coffee!"),
}))();

export function pickPetReactionLine(
  kind: PetUserReactionKind,
  locale: 'zh' | 'en',
  seed = Math.random(),
  avoid = ''
): string {
  const pool = PET_REACTION_LINES[kind][locale];
  if (pool.length === 0) return '';
  if (pool.length === 1) return pool[0];
  const idx = Math.floor(Math.abs(seed) * pool.length) % pool.length;
  const candidate = pool[idx];
  if (candidate === avoid) {
    return pool[(idx + 1) % pool.length];
  }
  return candidate;
}

/**
 * Generates a crisp run-length-merged inline SVG thumbnail for an HD pixel preset sprite (Settings cards).
 */
export function buildPetPresetThumbSvg(spriteKey: PetSpriteKey, lightMode: boolean): string {
  const base =
    spriteKey in PET_PRESET_SPRITE_BASES
      ? PET_PRESET_SPRITE_BASES[spriteKey as keyof typeof PET_PRESET_SPRITE_BASES]
      : null;
  if (!base) return '';
  const rows = base.buildFrame(0, false);
  const palette = lightMode ? base.lightPalette : base.darkPalette;
  const rects: string[] = [];

  for (let r = 0; r < rows.length; r += 1) {
    const row = rows[r];
    let c = 0;
    while (c < row.length) {
      const ch = row[c];
      if (ch === '.') {
        c += 1;
        continue;
      }
      let end = c + 1;
      while (end < row.length && row[end] === ch) end += 1;
      const fill = palette[ch];
      if (fill) {
        rects.push(`<rect x="${c}" y="${r}" width="${end - c}" height="1" fill="${fill}"/>`);
      }
      c = end;
    }
  }

  if (base.eyePos) {
    const eyeFill = base.visorEyeColor ?? '#241c1a';
    const ew = base.eyeWidth;
    const eh = base.eyeHeight;
    const shineFill = base.visorEyeColor ? '#e8fbff' : '#ffffff';
    for (const [ex, ey] of base.eyePos) {
      rects.push(`<rect x="${ex}" y="${ey}" width="${ew}" height="${eh}" fill="${eyeFill}"/>`);
      if (!base.visorEyeColor) {
        rects.push(`<rect x="${ex}" y="${ey + eh - 1}" width="${ew}" height="1" fill="#5c4030"/>`);
      }
      rects.push(`<rect x="${ex}" y="${ey}" width="1" height="1" fill="${shineFill}"/>`);
      if (eh >= 4) {
        rects.push(
          `<rect x="${ex + ew - 1}" y="${ey + eh - 2}" width="1" height="1" fill="rgba(255,255,255,0.68)"/>`
        );
      }
    }
  }

  return (
    `<svg class="agt-s-pet-preset-thumb" viewBox="-1 -2 ${base.w + 2} ${base.h + 3}" ` +
    `shape-rendering="crispEdges" aria-hidden="true">${rects.join('')}</svg>`
  );
}


/** Live agent status shown on a chip above the lead pet. */
export interface PetTaskChip {
  readonly text: string;
  readonly tone: 'work' | 'ok' | 'fail';
  readonly progress: number | null;
}

// Verb shown before the step target (file, command, query) on the lead pet's task chip
const PET_CHIP_VERBS: Readonly<Partial<Record<PetMood, readonly [string, string]>>> = {
  tool_read: ['读取', 'Reading'],
  tool_edit: ['编辑', 'Editing'],
  tool_cmd: ['运行', 'Running'],
  tool_web: ['查阅', 'Browsing'],
  thinking: ['思考中', 'Thinking'],
  streaming: ['回复中', 'Replying'],
  compacting: ['整理上下文', 'Compacting'],
  waiting: ['等待确认', 'Needs approval'],
};

/**
 * Short target for a progress step: file basename, first command line, or the step label (`raw=false`).
 */
export function resolvePetChipStepTarget(step: ProgressStepItem): { target: string; raw: boolean } {
  const file = step.popover.filePath.trim();
  if (file) return { target: file.split(/[\\/]/).pop() || file, raw: true };
  const cmd = step.popover.command.split('\n')[0].trim();
  if (cmd) return { target: cmd, raw: true };
  return { target: step.label, raw: false };
}

/**
 * Chip naming what the agent is doing right now, with plan progress when the turn has a task list.
 */
export function resolvePetWorkChip(progress: TurnProgressSnapshot, mood: PetMood, isZh: boolean): PetTaskChip {
  let current: ProgressStepItem | null = null;
  for (let i = progress.steps.length - 1; i >= 0; i -= 1) {
    const st = progress.steps[i];
    if (st.state === 'running' || st.state === 'waiting') {
      current = st;
      break;
    }
  }
  const verbs = PET_CHIP_VERBS[mood];
  const verb = verbs ? verbs[isZh ? 0 : 1] : isZh ? '处理中' : 'Working';
  let text = verb;
  if (current) {
    const { target, raw } = resolvePetChipStepTarget(current);
    text = raw || mood === 'waiting' ? `${verb} ${target}` : target;
  } else if (progress.roundCount > 1) {
    text = isZh ? `${verb} · 第 ${progress.roundCount} 轮` : `${verb} · round ${progress.roundCount}`;
  }
  const plan = progress.plan && progress.plan.totalCount > 0 ? progress.plan : null;
  if (plan) text += ` · ${plan.completedCount}/${plan.totalCount}`;
  return { text, tone: 'work', progress: plan ? plan.completedCount / plan.totalCount : null };
}

/**
 * End-of-turn chip: step count and wall time on success, the error subtitle on failure.
 */
export function resolvePetTurnSummaryChip(progress: TurnProgressSnapshot, isZh: boolean): PetTaskChip {
  if (progress.phase === 'error') {
    return {
      text: `${isZh ? '出错' : 'Error'} · ${progress.subtitle || progress.statusTitle}`,
      tone: 'fail',
      progress: null,
    };
  }
  const clock = formatProgressTurnClock(progress.elapsedMs);
  const failed = progress.failedCount;
  const text = isZh
    ? `完成 · ${progress.toolCount} 步 · ${clock}${failed > 0 ? ` · ${failed} 失败` : ''}`
    : `Done · ${progress.toolCount} steps · ${clock}${failed > 0 ? ` · ${failed} failed` : ''}`;
  return { text, tone: 'ok', progress: null };
}
