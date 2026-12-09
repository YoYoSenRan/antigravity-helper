import type {
  PetAmbientLinkState,
  PetLiveActorSnapshot,
  PetLivePulse,
} from '../../../shared/features/ambient.ts';
import {
  buildPetPresetThumbSvg,
  clampPetWorkAnchor,
  getPetPresetMeta,
  PET_ACTOR_PROFILES,
  PET_SPRITES,
  resolvePetWorkFormation,
  type PetActorExpr,
  type PetActorProp,
  type PetConfig,
  type PetDerivedState,
  type PetFlyingPropKind,
  type PetSkitDef,
  type PetTaskChip,
  type PetSpriteKey,
  type PetToyKind,
  type PetUserReactionKind,
  type PetWorkFormation,
  type PixelSpriteDef,
} from '../../../shared/features/pet.ts';

export const PET_CANVAS_H = 104;
export const PET_FLOOR_OFFSET = 14;
export const PET_HITBOX_W = 42;
export const PET_HITBOX_H = 40;

type ParticleKind =
  | 'heart'
  | 'star'
  | 'sweat'
  | 'zzz'
  | 'steam'
  | 'code'
  | 'spark'
  | 'burst'
  | 'dust'
  | 'note'
  | 'snow'
  | 'crumb';

interface PetParticle {
  kind: ParticleKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
}

type ActorBehavior =
  | 'stand'
  | 'sit'
  | 'wander'
  | 'nap'
  | 'social'
  | 'revenge'
  | 'skit'
  | 'work'
  | 'chase_ball'
  | 'chase_food'
  | 'chase_mouse'
  | 'chase_ambient'
  | 'dragged'
  | 'tossed';

type SocialKind =
  | 'nuzzle'
  | 'highfive'
  | 'poke_nap'
  | 'stare_nod'
  | 'cuddle_nap'
  | 'tag_chase'
  | 'follow_train'
  | 'snowball_play'
  | 'rain_huddle';

interface ActorEntity {
  readonly id: 0 | 1 | 2;
  x: number;
  vx: number;
  y: number;
  vy: number;
  facing: 1 | -1;
  squash: number;
  squashV: number;
  behavior: ActorBehavior;
  targetX: number;
  behaviorUntil: number;
  faceOverride: 1 | -1 | null;
  expr: PetActorExpr;
  exprUntil: number;
  prop: PetActorProp;
  propUntil: number;
  hatless: boolean;
  patUntil: number;
  spinUntil: number;
  knockedUntil: number;
  animPhase: number;
  nextBlinkAt: number;
  blinkUntil: number;
  socialKind: SocialKind | null;
  socialPartner: 0 | 1 | 2 | null;
  socialPhase: number;
  revengeTarget: (0 | 1 | 2) | null;
  revengeAtMs: number;
  slideIn: number;
  lastDustAt: number;
  prevFacing: 1 | -1;
}

interface ToyEntity {
  kind: PetToyKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  spin: number;
  bornAt: number;
  expiresAt: number;
  hitCooldownUntil: number;
  lastHitter: 0 | 1 | 2 | null;
  hits: number;
  eatenBy: (0 | 1 | 2) | null;
  eatUntil: number;
}

interface FlyingProp {
  kind: PetFlyingPropKind;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  x: number;
  y: number;
  t: number;
  dur: number;
  peakY: number;
  targetActor?: 0 | 1 | 2;
  onLand?: 'bonk' | 'spark' | 'snow' | 'catch';
}

interface PaperPlane {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  trail: Array<{ x: number; y: number }>;
}

export type PetMicroDramaKind = 'error' | 'error_recovered' | 'long_thinking' | 'ctx_heavy';

export type PetRendererEvent =
  | { type: 'drag_start'; actor: 0 | 1 | 2 }
  | { type: 'drag_dizzy'; actor: 0 | 1 | 2 }
  | { type: 'toss_hit'; victim: 0 | 1 | 2 }
  | { type: 'toss_revenge'; victim: 0 | 1 | 2; attacker: 0 | 1 | 2 }
  | { type: 'ball_hit'; actor: 0 | 1 | 2 }
  | { type: 'food_win'; winner: 0 | 1 | 2; runnerUp: (0 | 1 | 2) | null }
  | { type: 'tease_pounce'; actor: 0 | 1 | 2 };

export { buildPetPresetThumbSvg };

export interface PetRendererRefs {
  stageEl: HTMLElement;
  trackEl: HTMLElement;
  hitboxes: readonly [HTMLElement, HTMLElement, HTMLElement];
  canvas: HTMLCanvasElement;
  onActorPositions?: (
    positions: readonly [number, number, number],
    heights: readonly [number, number, number],
    trackW: number
  ) => void;
  onEvent?: (ev: PetRendererEvent) => void;
}

export type PetStepBeat = 'start' | 'ok' | 'fail';

export type PetSpeechCallback = (actor: 0 | 1 | 2, text: string, durationMs: number) => void;

export interface PetStageBounds {
  left: number;
  top: number;
  width: number;
}

export interface PetRenderer {
  setConfig: (config: PetConfig) => void;
  setThemeMode: (mode: 'light' | 'dark') => void;
  setDerivedState: (derived: PetDerivedState, latestTps: number | null) => void;
  setObstructed: (obstructed: boolean) => void;
  setVisible: (visible: boolean) => void;
  setPointerPos: (clientX: number, clientY: number, stageBounds?: PetStageBounds) => void;
  syncTrackWidth: (widthHint?: number) => void;
  getActorX: (actor: 0 | 1 | 2) => number;
  getTrackWidth: () => number;
  getLiveActors: () => readonly PetLiveActorSnapshot[];
  getPulse: () => PetLivePulse | null;
  setAmbientLink: (link: PetAmbientLinkState | null) => void;
  startDrag: (actor: 0 | 1 | 2, clientX: number, clientY: number) => void;
  moveDrag: (clientX: number, clientY: number) => boolean;
  endDrag: (cancel?: boolean) => {
    dragged: boolean;
    comboTriggered: boolean;
    wokeUp: boolean;
    patLevel?: 1 | 2 | 3;
    actor: 0 | 1 | 2;
  };
  triggerPat: (actor?: 0 | 1 | 2) => void;
  triggerHoverGreet: (actor: 0 | 1 | 2) => void;
  setTaskChip: (chip: PetTaskChip | null) => void;
  setTaskChipHidden: (hidden: boolean) => void;
  triggerStepBeat: (beat: PetStepBeat) => void;
  triggerTypingTap: (isBackspace?: boolean) => void;
  triggerPasteHop: () => void;
  triggerSendPlane: () => void;
  triggerSlashAlert: () => void;
  triggerBgDoneFlag: () => void;
  setFileDragging: (active: boolean, clientX?: number, stageBounds?: PetStageBounds) => void;
  triggerReaction: (kind: PetUserReactionKind, opts?: { dir?: 1 | -1 }) => void;
  triggerMicroDrama: (kind: PetMicroDramaKind) => void;
  spawnToy: (kind: PetToyKind, dropX?: number) => boolean;
  hasActiveToy: () => boolean;
  playSkit: (skit: PetSkitDef, locale: 'zh' | 'en', onSpeech: PetSpeechCallback) => boolean;
  stopSkit: () => void;
  isSkitPlaying: () => boolean;
  dispose: () => void;
}

interface DrawSpriteOpts {
  flipX?: boolean;
  scaleX?: number;
  scaleY?: number;
  blink?: boolean;
  expr?: PetActorExpr;
  sitPose?: boolean;
  dizzy?: boolean;
  hatless?: boolean;
  overclock?: boolean;
  alert?: boolean;
  lookX?: number;
  lookY?: number;
  shadowY?: number;
  liftAmount?: number;
}

const SPRITE_FRAME_CACHE = new WeakMap<PixelSpriteDef, Map<string, HTMLCanvasElement | null>>();

function getCachedSpriteFrameCanvas(
  sprite: PixelSpriteDef,
  rows: readonly string[],
  palette: Readonly<Record<string, string>>,
  lightMode: boolean,
  pixel: number,
  frameKey: string
): HTMLCanvasElement | null {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return null;
  }
  let map = SPRITE_FRAME_CACHE.get(sprite);
  if (!map) {
    map = new Map<string, HTMLCanvasElement | null>();
    SPRITE_FRAME_CACHE.set(sprite, map);
  }
  const key = `${lightMode ? 1 : 0}:${pixel}:${frameKey}`;
  const hit = map.get(key);
  if (hit !== undefined) return hit;
  try {
    const c = document.createElement('canvas');
    const wPx = sprite.w * pixel;
    const hPx = sprite.h * pixel;
    c.width = wPx;
    c.height = hPx;
    const bctx = c.getContext?.('2d');
    if (!bctx || typeof bctx.fillRect !== 'function') {
      map.set(key, null);
      return null;
    }
    for (let r = 0; r < rows.length; r += 1) {
      const row = rows[r];
      for (let col = 0; col < row.length; col += 1) {
        const ch = row[col];
        if (ch === '.') continue;
        bctx.fillStyle = palette[ch] ?? '#cccccc';
        bctx.fillRect(col * pixel, r * pixel, pixel, pixel);
      }
    }
    map.set(key, c);
    return c;
  } catch {
    map.set(key, null);
    return null;
  }
}

let cachedPetLanternGlow: HTMLCanvasElement | null | undefined;
const cachedPetLanternGroundGlow: {
  dark?: HTMLCanvasElement | null;
  light?: HTMLCanvasElement | null;
} = {};

function getPetLanternGlowSprite(): HTMLCanvasElement | null {
  if (cachedPetLanternGlow !== undefined) return cachedPetLanternGlow;
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    cachedPetLanternGlow = null;
    return null;
  }
  try {
    const c = document.createElement('canvas');
    c.width = 48;
    c.height = 48;
    const gctx = c.getContext?.('2d');
    if (!gctx || typeof gctx.createRadialGradient !== 'function') {
      cachedPetLanternGlow = null;
      return null;
    }
    gctx.scale(2, 2);
    const lg = gctx.createRadialGradient(12, 12, 0.5, 12, 12, 12);
    lg.addColorStop(0, 'rgba(254,240,138,0.72)');
    lg.addColorStop(1, 'rgba(251,146,60,0)');
    gctx.fillStyle = lg;
    gctx.beginPath();
    gctx.arc(12, 12, 12, 0, Math.PI * 2);
    gctx.fill();
    cachedPetLanternGlow = c;
    return c;
  } catch {
    cachedPetLanternGlow = null;
    return null;
  }
}

function getPetLanternGroundGlowSprite(lightMode: boolean): HTMLCanvasElement | null {
  const key = lightMode ? 'light' : 'dark';
  if (cachedPetLanternGroundGlow[key] !== undefined) return cachedPetLanternGroundGlow[key] ?? null;
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
    return null;
  }
  try {
    const c = document.createElement('canvas');
    c.width = 104;
    c.height = 24;
    const gctx = c.getContext?.('2d');
    if (!gctx || typeof gctx.createRadialGradient !== 'function') {
      cachedPetLanternGroundGlow[key] = null;
      return null;
    }
    gctx.scale(2, 2);
    gctx.save();
    gctx.translate(26, 12);
    gctx.scale(1, 0.46);
    const lp = gctx.createRadialGradient(0, 0, 1, 0, 0, 26);
    lp.addColorStop(0, lightMode ? 'rgba(234,88,12,0.22)' : 'rgba(253,224,71,0.34)');
    lp.addColorStop(0.55, lightMode ? 'rgba(234,88,12,0.09)' : 'rgba(253,224,71,0.14)');
    lp.addColorStop(1, 'rgba(253,224,71,0)');
    gctx.fillStyle = lp;
    gctx.beginPath();
    gctx.arc(0, 0, 26, Math.PI, Math.PI * 2);
    gctx.closePath();
    gctx.fill();
    gctx.restore();
    cachedPetLanternGroundGlow[key] = c;
    return c;
  } catch {
    cachedPetLanternGroundGlow[key] = null;
    return null;
  }
}

function drawPetLanternGroundGlow(
  c: CanvasRenderingContext2D,
  cx: number,
  groundY: number,
  dir: 1 | -1,
  liftY: number,
  lightMode: boolean
): void {
  const lx = cx + dir * 16;
  const liftAlpha = Math.max(0.2, 1 - Math.max(0, liftY) / 65);
  const sprite = typeof c.drawImage === 'function' ? getPetLanternGroundGlowSprite(lightMode) : null;
  c.save();
  if (liftAlpha < 0.999) {
    c.globalAlpha = liftAlpha;
  }
  if (sprite) {
    c.drawImage(sprite, lx - 26, groundY - 13, 52, 12);
  } else if (typeof c.createRadialGradient === 'function' && typeof c.ellipse === 'function') {
    const lp = c.createRadialGradient(lx, groundY - 1, 1, lx, groundY - 1, 26);
    lp.addColorStop(0, lightMode ? 'rgba(234,88,12,0.22)' : 'rgba(253,224,71,0.34)');
    lp.addColorStop(0.55, lightMode ? 'rgba(234,88,12,0.09)' : 'rgba(253,224,71,0.14)');
    lp.addColorStop(1, 'rgba(253,224,71,0)');
    c.fillStyle = lp;
    c.beginPath();
    c.ellipse(lx, groundY - 1, 26, 12, 0, Math.PI, Math.PI * 2);
    c.closePath();
    c.fill();
  }
  c.restore();
}

function getHatlessMiniWispRows(rows: readonly string[]): readonly string[] {
  const out = rows.slice();
  if (out.length >= 6) {
    out[0] = '................';
    out[1] = '................';
    out[2] = '................';
    out[3] = '................';
    out[4] = '...OOOOOOOOOO...';
  }
  return out;
}

function drawSprite(
  ctx: CanvasRenderingContext2D,
  sprite: PixelSpriteDef,
  lightMode: boolean,
  cx: number,
  bottomY: number,
  pixel: number,
  frameIdx: number,
  opts: DrawSpriteOpts
): { topY: number } {
  const expr = opts.expr ?? 'normal';
  const useSleepPose = (expr === 'sleep' || Boolean(opts.sitPose)) && Boolean(sprite.sleepFrame);
  const baseRows =
    useSleepPose && sprite.sleepFrame
      ? sprite.sleepFrame
      : sprite.frames[frameIdx % sprite.frames.length];
  const applyHatless = Boolean(opts.hatless) && !useSleepPose && sprite === PET_SPRITES.mini_wisp;
  const rows = applyHatless ? getHatlessMiniWispRows(baseRows) : baseRows;
  const palette = lightMode ? sprite.lightPalette : sprite.darkPalette;
  const wPx = sprite.w * pixel;
  const hPx = sprite.h * pixel;
  const ox = Math.round(cx - wPx / 2);
  const oy = Math.round(bottomY - hPx + sprite.seatDrop * pixel);

  // Two-tier crisp pixel contact shadow along the composer top edge
  if (opts.shadowY !== undefined) {
    const lift = Math.max(0, opts.liftAmount ?? 0);
    const shrink = Math.max(0.32, 1 - lift / 48);
    const widthScale = opts.scaleX ? Math.max(0.85, Math.min(1.2, opts.scaleX)) : 1;
    const outerW = Math.max(6, Math.round(wPx * 0.58 * shrink * widthScale));
    const innerW = Math.max(4, outerW - 4);
    const shadowY = Math.round(opts.shadowY);
    ctx.fillStyle = lightMode
      ? `rgba(28, 36, 52, ${(0.09 * shrink).toFixed(3)})`
      : `rgba(0, 0, 0, ${(0.2 * shrink).toFixed(3)})`;
    ctx.fillRect(Math.round(cx - outerW / 2), shadowY, outerW, 2);
    ctx.fillStyle = lightMode
      ? `rgba(28, 36, 52, ${(0.18 * shrink).toFixed(3)})`
      : `rgba(0, 0, 0, ${(0.38 * shrink).toFixed(3)})`;
    ctx.fillRect(Math.round(cx - innerW / 2), shadowY, innerW, 2);
  }

  ctx.save();
  if (opts.flipX) {
    ctx.translate(Math.round(cx), 0);
    ctx.scale(-1, 1);
    ctx.translate(-Math.round(cx), 0);
  }
  const hasSquash =
    opts.scaleX !== undefined &&
    opts.scaleY !== undefined &&
    (Math.abs(opts.scaleX - 1) > 0.015 || Math.abs(opts.scaleY - 1) > 0.015);
  if (hasSquash && opts.scaleX !== undefined && opts.scaleY !== undefined) {
    ctx.translate(Math.round(cx), Math.round(bottomY));
    ctx.scale(opts.scaleX, opts.scaleY);
    ctx.translate(-Math.round(cx), -Math.round(bottomY));
  }

  const frameKey = useSleepPose
    ? 'sleep'
    : `${applyHatless ? 'h' : ''}${frameIdx % sprite.frames.length}`;
  const cachedFrame =
    typeof ctx.drawImage === 'function'
      ? getCachedSpriteFrameCanvas(sprite, rows, palette, lightMode, pixel, frameKey)
      : null;
  if (cachedFrame) {
    ctx.drawImage(cachedFrame, ox, oy, wPx, hPx);
  } else {
    for (let r = 0; r < rows.length; r += 1) {
      const row = rows[r];
      for (let c = 0; c < row.length; c += 1) {
        const ch = row[c];
        if (ch === '.') continue;
        ctx.fillStyle = palette[ch] ?? '#cccccc';
        ctx.fillRect(ox + c * pixel, oy + r * pixel, pixel, pixel);
      }
    }
  }

  if (sprite.eyePos) {
    const eyeColor = sprite.visorEyeColor ?? (lightMode ? '#222633' : '#181c26');
    const shineColor = sprite.visorEyeColor ? '#d9f4fa' : 'rgba(255,255,255,0.74)';
    const ewCols = sprite.eyeWidth ?? 1;
    const eyeW = ewCols * pixel;
    const eyeH = 2 * pixel;
    const lookX = opts.lookX ?? 0;
    const lookY = opts.lookY ?? 0;
    const sleepOffY = useSleepPose ? (sprite.sleepEyeOffsetY ?? 0) * pixel : 0;

    for (let ei = 0; ei < sprite.eyePos.length; ei += 1) {
      const [ex, ey] = sprite.eyePos[ei];
      const px = ox + ex * pixel;
      const py = oy + ey * pixel + sleepOffY;
      ctx.fillStyle = eyeColor;

      if (expr === 'sleep' || opts.blink) {
        const lineW = ewCols >= 2 ? eyeW : pixel + 1;
        const lineX = ewCols >= 2 ? px : px - 0.5;
        ctx.fillRect(lineX, py + pixel, lineW, Math.max(1.5, Math.round(pixel * 0.65)));
      } else if (expr === 'happy') {
        if (ewCols >= 2) {
          ctx.fillRect(px, py + pixel, 1.5, 1.5);
          ctx.fillRect(px + 1, py + 1, eyeW - 2, 1.5);
          ctx.fillRect(px + eyeW - 1.5, py + pixel, 1.5, 1.5);
        } else {
          ctx.fillRect(px, py + 1, pixel, 1.5);
          ctx.fillRect(px - 1, py + pixel, 1.5, 1.5);
          ctx.fillRect(px + pixel - 0.5, py + pixel, 1.5, 1.5);
        }
      } else if (opts.dizzy || expr === 'dizzy') {
        ctx.fillStyle = '#e06666';
        const d = Math.max(2, pixel);
        ctx.fillRect(px, py, d, d);
        ctx.fillRect(px + eyeW - d, py + eyeH - d, d, d);
        ctx.fillRect(px + eyeW - d, py, d, d);
        ctx.fillRect(px, py + eyeH - d, d, d);
      } else if (expr === 'angry') {
        ctx.fillRect(px, py + 1, eyeW, eyeH - 1);
        ctx.fillStyle = '#e06060';
        const browW = eyeW + 1;
        const slant = ei === 0 ? 0 : 1;
        ctx.fillRect(px - (ei === 0 ? 1 : 0), py - 1 + slant, browW, 1.8);
      } else if (expr === 'smug') {
        // Half-lidded confident squint with sly corner glint
        ctx.fillStyle = eyeColor;
        ctx.fillRect(px - 0.5, py + 1, eyeW + 1, 1.5);
        ctx.fillRect(px + (ewCols >= 2 ? 1 : 0), py + 2.5, Math.max(2, eyeW - 1), 1.5);
        ctx.fillStyle = shineColor;
        ctx.fillRect(px + (ewCols >= 2 ? 1 : 0), py + 2.5, 1, 1);
      } else if (expr === 'shock') {
        ctx.fillStyle = lightMode ? '#f8fafc' : '#eef2f7';
        ctx.fillRect(px - 1, py - 1, eyeW + 2, eyeH + 2);
        ctx.fillStyle = eyeColor;
        ctx.fillRect(px + (ewCols >= 2 ? 1 : 0), py + 1, Math.max(2, eyeW - 2), 2);
      } else {
        const gx = opts.flipX ? -lookX : lookX;
        const exDraw = px + gx;
        const eyDraw = py + lookY;
        ctx.fillRect(exDraw, eyDraw, eyeW, eyeH);
        ctx.fillStyle = shineColor;
        ctx.fillRect(exDraw, eyDraw, 1, 1);
        if (opts.overclock || opts.alert) {
          ctx.fillRect(exDraw + eyeW - 1, eyDraw + eyeH - 1, 1, 1);
        }
      }
    }
  }

  ctx.restore();
  return { topY: oy + (applyHatless ? 4 : sprite.headY) * pixel };
}

type PixBox = readonly [number, number, number, number, string?];

function fillBoxes(c: CanvasRenderingContext2D, ox: number, oy: number, boxes: readonly PixBox[]): void {
  for (const [dx, dy, w, h, col] of boxes) {
    if (col) c.fillStyle = col;
    c.fillRect(ox + dx, oy + dy, w, h);
  }
}

function drawActorProp(
  c: CanvasRenderingContext2D,
  prop: PetActorProp,
  cx: number,
  topY: number,
  floorY: number,
  dir: 1 | -1,
  tSec: number,
  lightMode: boolean
) {
  if (!prop) return;
  const r = Math.round;
  if (prop === 'anger') {
    fillBoxes(c, r(cx + 11), r(topY - 10 + Math.sin(tSec * 16) * 1.4), [
      [0, 0, 3, 3, '#e56b6f'], [5, 0, 3, 3], [2, 2, 3, 3], [0, 5, 3, 3], [5, 5, 3, 3],
    ]);
  } else if (prop === 'heart') {
    fillBoxes(c, r(cx + 12), r(topY - 11 + Math.sin(tSec * 7) * 1.6), [
      [-4, 0, 3, 3, '#e87996'], [1, 0, 3, 3], [-3, 2, 6, 3], [-1, 5, 2, 2], [-3, 1, 1.5, 1.5, '#ffd6e2'],
    ]);
  } else if (prop === 'sweat') {
    fillBoxes(c, r(cx + 13), r(topY - 3 + ((tSec * 9) % 5)), [
      [1, 0, 2, 2, '#60a5fa'], [0, 2, 4, 4], [1, 6, 2, 1.5], [1, 2.5, 1, 2, '#e0f2fe'],
    ]);
  } else if (prop === 'coffee') {
    fillBoxes(c, r(cx + dir * 15 - (dir < 0 ? 10 : 0)), r(floorY - 13), [
      [-1, -1, 12, 12, '#241e1a'], [0, 2, 10, 8, '#e5ebf5'], [1, 3, 8, 6, '#8b5e3c'],
      [1, 3, 8, 2, '#d4b08c'], [-1, 0, 12, 2, '#f8fafc'], [6, -4, 2, 4, '#34d399'],
    ]);
  } else if (prop === 'flag') {
    fillBoxes(c, r(cx + 13), r(floorY - 24 + Math.sin(tSec * 11) * 1.8), [
      [0, 0, 2, 12, '#9aa4b8'], [2, 0, 7, 4.8, '#34d399'], [2, 0, 4, 2, '#a7f3d0'],
    ]);
  } else if (prop === 'hat') {
    fillBoxes(c, r(cx - 8), r(topY - 9 + Math.sin(tSec * 10) * 0.8), [
      [6, -2, 4, 2, '#253242'], [2, 0, 12, 8], [0, 5, 16, 4],
      [6, 0, 4, 2, '#f1f5f9'], [3, 2, 10, 4, '#d16b6b'], [1, 6, 14, 2, '#e5a39a'],
    ]);
  } else if (prop === 'shades') {
    const g = Math.floor(tSec * 3) % 2 === 0 ? 0 : 2;
    fillBoxes(c, r(cx - 10), r(topY + 6), [
      [0, 0, 20, 2, '#0f172a'], [1, 1, 8, 5], [11, 1, 8, 5],
      [2 + g, 2, 2, 2, 'rgba(255,255,255,0.85)'], [12 + g, 2, 2, 2],
    ]);
  } else if (prop === 'pot') {
    fillBoxes(c, r(cx - 10), r(topY - 12 + Math.sin(tSec * 6) * 0.8), [
      [2, 2, 16, 8, '#111827'], [0, 8, 20, 3], [5, 0, 10, 2],
      [19, 6, 5, 3, '#374151'], [5, 3, 4, 2, '#6b7280'], [3, 5, 2, 2],
    ]);
  } else if (prop === 'bug') {
    const ls = Math.floor(tSec * 12) % 2;
    fillBoxes(c, r(cx + Math.sin(tSec * 11) * 4 - 6), r(topY - 13 + Math.cos(tSec * 14) * 1.5), [
      [-2, 2 + ls, 2, 2, '#1f2937'], [-2, 6 - ls, 2, 2], [12, 2 - ls, 2, 2], [12, 6 + ls, 2, 2],
      [2, 0, 8, 10], [0, 2, 12, 6], [2, 2, 8, 6, '#ef4444'],
      [5, 2, 2, 6, '#111827'], [3, 4, 2, 2], [7, 4, 2, 2],
    ]);
  } else if (prop === 'keyboard') {
    const kx = r(cx + (dir > 0 ? 11 : -27));
    const ky = r(floorY - 9);
    const activeKey = Math.floor(tSec * 18) % 4;
    fillBoxes(c, kx, ky, [
      [0, 0, 16, 6, lightMode ? '#334155' : '#1e293b'],
      [1, 1, 14, 4, lightMode ? '#cbd5e1' : '#94a3b8'],
    ]);
    for (let k = 0; k < 4; k += 1) {
      c.fillStyle = k === activeKey ? '#38bdf8' : '#334155';
      c.fillRect(kx + 2 + k * 3, ky + 2, 2, 2);
    }
  } else if (prop === 'megaphone') {
    const wave = Math.floor(tSec * 10) % 2;
    const wx = dir > 0 ? 13 + wave * 2 : -4 - wave * 2;
    fillBoxes(c, r(cx + (dir > 0 ? 12 : -22)), r(topY + 2), [
      [0, 2, 10, 4, '#f8fafc'], [dir > 0 ? 7 : 0, 0, 4, 8, '#f59e0b'],
      [dir > 0 ? 2 : 6, 6, 2, 4, '#475569'],
      [wx, 0, 2, 2, '#fbbf24'], [wx + (dir > 0 ? 1 : -1), 3, 2, 2], [wx, 6, 2, 2],
    ]);
  } else if (prop === 'flame') {
    const fl = Math.floor(tSec * 14) % 2;
    fillBoxes(c, r(cx - 5), r(topY - 12), [
      [1, 3, 8, 7, '#ef4444'], [fl ? 2 : 4, 0, 4, 4],
      [2, 4, 6, 5, '#f97316'], [fl ? 4 : 3, 2, 3, 3], [4, 6, 2, 3, '#fde047'],
    ]);
  }
}

function drawToy(
  c: CanvasRenderingContext2D,
  toy: ToyEntity,
  floorY: number,
  nowMs: number,
  lightMode: boolean
) {
  const fade = Math.min(1, Math.max(0, (toy.expiresAt - nowMs) / 900));
  const cx = Math.round(toy.x);
  const cy = Math.round(floorY - toy.y - 5);
  const shrink = Math.max(0.35, 1 - toy.y / 50);

  c.save();
  c.globalAlpha = fade;
  c.fillStyle = lightMode ? 'rgba(28,36,52,0.16)' : 'rgba(0,0,0,0.34)';
  c.fillRect(Math.round(cx - 5 * shrink), Math.round(floorY + 2), Math.round(10 * shrink), 2);

  if (toy.kind === 'yarn') {
    const ph = Math.floor(Math.abs(toy.spin) * 2) % 2;
    fillBoxes(c, cx, cy, [
      [-4, -6, 8, 12, '#472a30'], [-6, -4, 12, 8], [-4, -4, 8, 8, '#cf8692'], [-2, -4, 4, 2, '#e3adb6'],
      [-4, ph === 0 ? 0 : -2, 4, 2, '#a35d6b'], [0, ph === 0 ? -2 : 0, 4, 2],
      [toy.vx >= 0 ? -8 : 6, 2, 2, 2, '#cf8692'],
    ]);
  } else if (toy.kind === 'fish') {
    fillBoxes(c, cx - 7, cy - 2, [
      [2, -2, 8, 8, '#3b2e26'], [0, 0, 12, 4], [10, -2, 4, 8],
      [2, 0, 8, 4, '#d4aa74'], [3, 0, 5, 2, '#e8cba0'], [11, -1, 2, 6, '#b58752'], [3, 1, 2, 2, '#241c17'],
    ]);
  } else {
    fillBoxes(c, cx - 5, cy - 5, [
      [-1, -1, 12, 12, '#2b2420'], [0, 2, 10, 8, '#d8dee8'], [1, 3, 8, 5, '#8b6346'],
      [1, 3, 8, 2, '#c8a684'], [-1, 0, 12, 2, '#f0f3f7'], [5, -4, 2, 4, '#5fb896'],
    ]);
  }
  c.restore();
}

function drawPaperPlanes(c: CanvasRenderingContext2D, planes: readonly PaperPlane[], lightMode: boolean) {
  for (const pl of planes) {
    const fade = Math.max(0, 1 - pl.life / pl.maxLife);
    c.save();
    for (let i = 0; i < pl.trail.length; i += 1) {
      const tr = pl.trail[i];
      c.globalAlpha = fade * ((i + 1) / pl.trail.length) * 0.45;
      c.fillStyle = lightMode ? '#6b85b8' : '#8ea8db';
      c.fillRect(Math.round(tr.x), Math.round(tr.y), 2, 2);
    }
    c.globalAlpha = fade;
    const px = Math.round(pl.x);
    const py = Math.round(pl.y);
    if (pl.vx > 0) {
      c.translate(px, 0);
      c.scale(-1, 1);
      c.translate(-px, 0);
    }
    fillBoxes(c, px, py, [
      [-4, 0, 8, 2, lightMode ? '#4a5d82' : '#d6e0f2'], [-2, -2, 8, 2], [0, -4, 6, 2],
      [0, 2, 4, 2, lightMode ? '#8da5d4' : '#96b0e0'],
    ]);
    c.restore();
  }
}

function drawFlyingProps(c: CanvasRenderingContext2D, props: readonly FlyingProp[], lightMode: boolean) {
  for (const fp of props) {
    const px = Math.round(fp.x);
    const py = Math.round(fp.y);
    const map: Record<PetFlyingPropKind, readonly PixBox[]> = {
      pot: [[-6, -3, 12, 6, '#111827'], [-8, 1, 16, 2], [6, 0, 4, 2, '#4b5563'], [-4, -2, 3, 2, '#9ca3af']],
      hat: [[-5, -3, 10, 6, '#253242'], [-4, -2, 8, 3, '#d16b6b'], [-1, -5, 3, 2, '#f1f5f9']],
      fish: [[-5, -2, 10, 4, '#3b2e26'], [-4, -1, 7, 2, '#e8cba0'], [3, -2, 2, 4, '#b58752']],
      snowball: [[-3, -3, 6, 6, lightMode ? '#64748b' : '#93c5fd'], [-2, -2, 4, 4, '#ffffff']],
      code_block: [[-4, -3, 8, 6, lightMode ? '#0f766e' : '#34d399'], [-2, -1, 4, 2, lightMode ? '#ccfbf1' : '#d1fae5']],
      paper: [[-3, -3, 6, 6, lightMode ? '#cbd5e1' : '#e2e8f0'], [-2, -1, 4, 2, lightMode ? '#64748b' : '#94a3b8']],
    };
    fillBoxes(c, px, py, map[fp.kind]);
  }
}

function drawAmbientActorProps(
  c: CanvasRenderingContext2D,
  id: 0 | 1 | 2,
  cx: number,
  topY: number,
  floorY: number,
  dir: 1 | -1,
  tSec: number,
  nowMs: number,
  lightMode: boolean,
  link: PetAmbientLinkState,
  hasNightCoffee: boolean,
  isIdle: boolean,
  handheldDir: 1 | -1 = dir
): void {
  const theme = link.theme;
  if (!theme) return;
  const r = Math.round;

  if (theme === 'rain') {
    if (id === 0) {
      const ux = r(cx + dir * 2);
      const dy = r(topY - 6);
      fillBoxes(c, ux, dy, [
        [0, -4, 2, Math.max(10, r(floorY - dy - 2)), lightMode ? '#475569' : '#94a3b8'],
        [dir > 0 ? -2 : 2, r(floorY - dy - 6), 2, 2],
        [-14, -2, 30, 4, lightMode ? 'rgba(56,158,218,0.28)' : 'rgba(186,230,253,0.24)'],
        [-12, -6, 26, 4], [-8, -10, 18, 4], [-4, -12, 10, 2],
        [-14, 0, 30, 2, lightMode ? 'rgba(36,138,198,0.82)' : 'rgba(214,238,255,0.85)'],
        [-14, -4, 2, 4], [14, -4, 2, 4], [-10, -8, 4, 2], [8, -8, 4, 2], [-6, -12, 14, 2],
        [-8, -6, 4, 2, 'rgba(255,255,255,0.85)'], [-4, -8, 2, 2],
      ]);
    } else if (id === 2) {
      fillBoxes(c, r(cx), r(topY - 2), [[-8, 0, 16, 2, '#eab308'], [-6, -2, 12, 2], [-4, -2, 4, 2, '#fef08a']]);
    }
    return;
  }

  if (theme === 'lantern') {
    if (id === 0) {
      const lDir = handheldDir;
      const sway = r(Math.sin(tSec * 2.5));
      const hx = r(cx + lDir * 10);
      const hy = r(floorY - 12);
      const tx = r(cx + lDir * 18);
      const ty = r(floorY - 20);
      fillBoxes(c, hx, hy, [
        [0, 0, 2, 2, lightMode ? '#b45309' : '#f59e0b'],
        [lDir * 2, -2, 2, 2], [lDir * 4, -4, 2, 2], [lDir * 6, -6, 2, 2], [tx - hx, ty - hy, 2, 2],
      ]);
      const lanternGlow = typeof c.drawImage === 'function' ? getPetLanternGlowSprite() : null;
      const lx = tx + sway;
      const ly = ty + 6;
      if (lanternGlow) c.drawImage(lanternGlow, lx - 11, ly - 12, 24, 24);
      fillBoxes(c, lx, ly, [
        [0, -4, 2, 2, '#fcd34d'], [-2, -3, 6, 2], [-2, 5, 6, 2],
        [-4, -1, 10, 6, '#dc2626'], [-2, -1, 6, 6, '#f97316'], [0, 1, 2, 2, '#fef08a'], [0, 7, 2, 2, '#ef4444'],
      ]);
    } else {
      fillBoxes(c, r(cx + dir * 4), r(floorY - 8), [[-2, 0, 2, 2, '#dc2626'], [2, 0, 2, 2], [0, 0, 2, 2, '#fcd34d']]);
    }
    return;
  }

  if (theme === 'coffee') {
    if (id === 0 && isIdle && !hasNightCoffee) {
      const step = Math.floor(tSec * 3.5) % 3;
      fillBoxes(c, r(cx + handheldDir * 14 - (handheldDir < 0 ? 8 : 0)), r(floorY - 9), [
        [-1, -1, 10, 9, '#3b2c22'], [0, 0, 8, 7, '#f5f0e6'], [handheldDir > 0 ? 8 : -2, 2, 2, 4, '#d4cbc0'],
        [1, 0, 6, 2, '#784421'],
        [2 + (step === 1 ? 2 : 0), -4 - step * 2, 2, 2, lightMode ? 'rgba(146,72,22,0.48)' : 'rgba(254,243,199,0.62)'],
        [4 - (step === 2 ? 2 : 0), -7 - ((step + 1) % 3) * 2, 2, 2],
      ]);
    } else if (id === 1 && isIdle) {
      fillBoxes(c, r(cx + dir * 13 - (dir < 0 ? 6 : 0)), r(floorY - 6), [
        [0, 0, 6, 6, '#c88d55'], [1, 0, 4, 2, '#f472b6'], [2, 2, 2, 2, lightMode ? '#f8fafc' : '#1e293b'],
      ]);
    }
    return;
  }

  if (theme === 'winter') {
    if (id === 0) {
      const flut = Math.floor(tSec * 3) % 2;
      const tx = -dir * 7;
      fillBoxes(c, r(cx), r(floorY - 9), [
        [-6, 0, 12, 3, lightMode ? '#dc2626' : '#ef4444'], [-2, 0, 4, 3, '#f8fafc'],
        [tx - (dir > 0 ? 3 : 0), 1 + flut, 4, 2, lightMode ? '#dc2626' : '#f87171'],
        [tx - (dir > 0 ? 5 : -2), 2 + flut, 2, 2, '#f8fafc'],
      ]);
    } else if (id === 1) {
      fillBoxes(c, r(cx), r(topY), [[-10, 4, 2, 4, '#93c5fd'], [8, 4, 2, 4], [-8, 0, 16, 2, '#e0f2fe']]);
    } else {
      fillBoxes(c, r(cx), r(topY - 2), [[-1, 0, 2, 2, '#e0f2fe']]);
    }
    return;
  }

  if (theme === 'ginkgo') {
    fillBoxes(c, r(cx + (id === 0 ? -dir * 4 : dir * 4)), r(topY - 2), [
      [-2, -2, 6, 2, lightMode ? '#d97706' : '#facc15'], [-1, 0, 4, 2], [0, 2, 2, 2, lightMode ? '#92400e' : '#eab308'],
    ]);
    return;
  }

  if (theme === 'fireflies') {
    if (id === 0) {
      const fx = r(cx + Math.cos(tSec * 1.9) * 14);
      const fy = r(topY - 6 + Math.sin(tSec * 2.7) * 4);
      c.save();
      c.globalAlpha = (0.55 + 0.45 * Math.sin(tSec * 4.2)) * 0.45;
      fillBoxes(c, fx, fy, [[-2, -2, 6, 6, lightMode ? '#d97706' : '#fde047']]);
      c.globalAlpha = 0.95;
      fillBoxes(c, fx, fy, [[0, 0, 2, 2, '#fef9c3']]);
      c.restore();
    }
    return;
  }

  if (theme === 'christmas') {
    const sway = r(Math.sin(tSec * 2.4 + id * 1.1));
    fillBoxes(c, r(cx), r(topY + 1), [
      [-6, -4, 12, 3, lightMode ? '#dc2626' : '#ef4444'], [-4 - (dir > 0 ? 1 : 0), -7, 9, 3], [-2 - dir * 2, -9, 6, 2],
      [-dir * 5, -8, 3, 2, lightMode ? '#b91c1c' : '#dc2626'],
      [-7, -1, 14, 3, '#f8fafc'], [-7, 1, 14, 1, lightMode ? '#cbd5e1' : '#e2e8f0'],
      [-dir * 7 + sway - 1, -7, 3, 3, '#ffffff'],
    ]);
    return;
  }

  if (theme === 'cyber') {
    if (id === 0) {
      const scanPos = r((0.5 + 0.5 * Math.sin(tSec * 3.0)) * 8);
      fillBoxes(c, r(cx + dir), r(topY + (floorY - topY) * 0.36), [
        [-7, -1, 14, 5, lightMode ? 'rgba(15,23,42,0.82)' : 'rgba(15,23,42,0.9)'],
        [-6, 0, 12, 3, lightMode ? '#0891b2' : '#22d3ee'],
        [-5 + scanPos, 0, 2, 2, lightMode ? '#cffafe' : '#ecfeff'],
      ]);
    } else {
      const blink = Math.floor(tSec * 3 + id) % 2 === 0;
      fillBoxes(c, r(cx + dir * 7), r(topY + 2), [[-1, -1, 4, 4, '#0f172a'], [0, 0, 2, 2, blink ? '#22d3ee' : '#a855f7']]);
    }
    return;
  }

  if (theme === 'stardust') {
    const sx = r(cx + Math.cos(tSec * 1.4 + id) * 2);
    const sy = r(topY - 7 + Math.sin(tSec * 2.2 + id) * 1.5);
    c.save();
    c.globalAlpha = 0.65 + 0.35 * Math.sin(tSec * 3.2 + id);
    if (id === 0) {
      fillBoxes(c, sx, sy, [[0, -3, 2, 8, lightMode ? '#6d28d9' : '#ddd6fe'], [-3, 0, 8, 2], [0, 0, 2, 2, '#ffffff']]);
      c.globalAlpha = 0.72;
      fillBoxes(c, r(cx + Math.cos(tSec * 2.2) * 9), r(topY - 5 + Math.sin(tSec * 2.2) * 2), [[0, 0, 2, 2, lightMode ? '#8b5cf6' : '#c4b5fd']]);
    } else {
      fillBoxes(c, sx, sy, [[0, -1, 2, 4, id === 1 ? '#c4b5fd' : '#93c5fd'], [-1, 0, 4, 2]]);
    }
    c.restore();
    return;
  }

  if (theme === 'aurora') {
    const fl = r(Math.sin(tSec * 3.0 + id) * 1.2);
    if (id === 0) {
      const tx = -dir * 7;
      fillBoxes(c, r(cx), r(floorY - 9), [
        [-6, 0, 12, 3, lightMode ? '#0d9488' : '#2dd4bf'], [-4, 1, 8, 1, lightMode ? '#6366f1' : '#a78bfa'],
        [tx - (dir > 0 ? 3 : 0), 1 + fl, 4, 2, lightMode ? '#0d9488' : '#5eead4'],
        [tx - (dir > 0 ? 5 : -2), 2 + fl, 3, 2, lightMode ? '#6366f1' : '#c4b5fd'],
      ]);
    } else {
      fillBoxes(c, r(cx), r(floorY - 8), [[-4, 0, 8, 2, id === 1 ? '#2dd4bf' : '#a78bfa'], [-1, 0, 2, 2, '#e0f2fe']]);
    }
    return;
  }

  if (theme === 'bubbles') {
    if (id === 0) {
      fillBoxes(c, r(cx + dir), r(topY + 1), [
        [-6, 0, 12, 4, lightMode ? '#0284c7' : '#38bdf8'],
        [-5, 1, 4, 2, lightMode ? '#bae6fd' : '#e0f2fe'], [1, 1, 4, 2],
        [-4, 1, 1, 1, '#ffffff'], [2, 1, 1, 1],
      ]);
    }
    const cycle = (tSec * 0.55 + id * 0.37) % 1;
    const bubAlpha = Math.sin(cycle * Math.PI) * 0.78;
    if (bubAlpha > 0.12 && (id === 0 || cycle < 0.7)) {
      c.save();
      c.globalAlpha = bubAlpha;
      fillBoxes(c, r(cx + dir * 10 + Math.sin(tSec * 3.0 + id) * 2), r(topY - 2 - cycle * 14), [
        [-2, -2, 4, 1, lightMode ? '#0284c7' : '#bae6fd'], [-2, 2, 4, 1], [-2, -1, 1, 3], [1, -1, 1, 3],
        [-1, -1, 1, 1, '#ffffff'],
      ]);
      c.restore();
    }
    return;
  }

  const petalUntil = link.headPetalUntil[id] ?? 0;
  if ((theme === 'sakura' || theme === 'osmanthus') && nowMs < petalUntil) {
    c.save();
    c.globalAlpha = Math.min(1, (petalUntil - nowMs) / 700);
    fillBoxes(
      c,
      r(cx),
      r(topY - 3),
      theme === 'sakura'
        ? [
            [-2, -2, 2, 2, lightMode ? '#f472b6' : '#fbcfe8'], [2, -2, 2, 2], [-2, 0, 6, 2], [0, 2, 2, 2],
            [0, 0, 2, 2, lightMode ? '#db2777' : '#f9a8d4'],
          ]
        : [
            [0, -2, 2, 6, lightMode ? '#d98a14' : '#fcd34d'], [-2, 0, 6, 2],
            [0, 0, 2, 2, lightMode ? '#f59e0b' : '#fef9c3'],
          ]
    );
    c.restore();
  }
}

/**
 * Full-width independent-actor pixel companion renderer with autonomous micro-social life,
 * live AI work choreography, single-actor drag/toss/collision physics, cursor teasing, and toys.
 */
export function createPetRenderer(
  refs: PetRendererRefs,
  initialConfig: PetConfig,
  initialTheme: 'light' | 'dark',
  initialDerived: PetDerivedState
): PetRenderer {
  const { stageEl, hitboxes, canvas, onActorPositions, onEvent } = refs;
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  const reducedMotionQuery =
    typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null;

  let disposed = false;
  let config: PetConfig = { ...initialConfig };
  let lightMode = initialTheme === 'light';
  let derived: PetDerivedState = { ...initialDerived };
  let latestTps: number | null = null;
  let obstructed = false;
  let visible = true;

  let trackW = Math.max(240, Math.min(1200, Math.round(stageEl.clientWidth || 680)));
  let trackInitialized = stageEl.clientWidth > 0;

  const nowInit = performance.now();
  const makeActor = (id: 0 | 1 | 2, initX: number): ActorEntity => ({
    id,
    x: initX,
    vx: 0,
    y: 0,
    vy: 0,
    facing: id === 0 ? -1 : 1,
    squash: 0,
    squashV: 0,
    behavior: 'stand',
    targetX: initX,
    behaviorUntil: nowInit + 1_600 + id * 950,
    faceOverride: null,
    expr: 'normal',
    exprUntil: 0,
    prop: null,
    propUntil: 0,
    hatless: false,
    patUntil: 0,
    spinUntil: 0,
    knockedUntil: 0,
    animPhase: id * 1.15,
    nextBlinkAt: nowInit + 1_800 + Math.random() * 2_800,
    blinkUntil: 0,
    socialKind: null,
    socialPartner: null,
    socialPhase: 0,
    revengeTarget: null,
    revengeAtMs: 0,
    slideIn: 0,
    lastDustAt: 0,
    prevFacing: id === 0 ? -1 : 1,
  });

  const actors: [ActorEntity, ActorEntity, ActorEntity] = [
    makeActor(0, trackW - 52),
    makeActor(1, trackW - 108),
    makeActor(2, trackW - 164),
  ];
  let prevSidekicks = derived.sidekickCount;

  // Pointer & cursor tease (cat-wand) tracking
  let mouseLocalX = trackW - 60;
  let mouseLocalY = 40;
  let mouseNear = false;
  let teaseUntilMs = 0;
  let teasePounceCooldown = 0;
  let lastMouseTrackX = 0;
  let lastMouseDir = 0;
  let teaseReversals: number[] = [];
  let teaseTravel = 0;
  // Curious approach toward a cursor resting just above the composer
  let pointerDwellSince = 0;
  let approachReadyAt = 0;
  let lastApproachX = -9_999;
  const greetReadyAt = [0, 0, 0];
  // Agent task chip above the lead pet
  let taskChip: PetTaskChip | null = null;
  let taskChipHidden = false;
  let chipBornAt = 0;
  let chipFitKey = '';
  let chipFitText = '';
  let chipFitW = 0;
  // One-shot highlights mirrored by the ambient layer
  let pulse: PetLivePulse | null = null;
  const emitPulse = (level: 1 | 2, x: number, kind?: 'burst' | 'fail') => {
    pulse = { level, x, seq: (pulse?.seq ?? 0) + 1, kind };
  };

  // Single-actor drag & inertia toss state
  let dragActor: (0 | 1 | 2) | null = null;
  let dragMoved = false;
  let dragStartClientX = 0;
  let dragStartClientY = 0;
  let dragStartActorX = 0;
  let dragLastSampleX = 0;
  let dragLastSampleY = 0;
  let dragLastSampleMs = 0;
  let dragVelX = 0;
  let dragVelY = 0;
  let dragShakeDir = 0;
  let dragShakeStamps: number[] = [];
  let dragDizzyEmitted = false;
  let clickCombo = 0;
  let lastClickMs = 0;

  // Global transient props & toys
  let lightbulbUntil = 0;
  let slashAlertUntil = 0;
  let bgDoneFlagUntil = 0;
  let fileDragActive = false;
  let fileDragX = trackW * 0.5;
  let typingTapCursor = 0;
  let activeToy: ToyEntity | null = null;
  let ambientLink: PetAmbientLinkState | null = null;
  const planes: PaperPlane[] = [];
  const particles: PetParticle[] = [];
  const flyingProps: FlyingProp[] = [];
  let nextAmbientChaseAtMs = nowInit + 3_500;
  let lastLeadThemeSparkAt = 0;

  // Skit & autonomous social scheduling
  let skitActive = false;
  let skitTimers: number[] = [];
  let nextSocialAtMs = nowInit + 5_500 + Math.random() * 4_500;
  let workAnimNextBeat = nowInit + 2_200;
  let workFormation: PetWorkFormation | null = null;
  let reanchorWorkOnLeadLand = false;

  // Render loop & hibernation
  let rafId: number | null = null;
  let paceTimer: number | null = null;
  let wakeTimer: number | null = null;
  let lastFrameMs = nowInit;
  let lastDrawMs = 0;
  let activeUntilMs = nowInit + 2_200;
  const lastReportedPos: [number, number, number] = [-999, -999, -999];
  const lastReportedY: [number, number, number] = [-999, -999, -999];
  const lastHitboxDisplay: [string, string, string] = ['', '', ''];
  const lastHitboxTransform: [string, string, string] = ['', '', ''];

  const isReducedMotion = (): boolean => Boolean(reducedMotionQuery?.matches);
  const activeActorCount = (): number => Math.min(3, 1 + derived.sidekickCount);

  const ensureWorkFormation = (): PetWorkFormation => {
    if (workFormation) return workFormation;
    const count = activeActorCount();
    const xs = actors.slice(0, count).map((a) => a.x);
    workFormation = resolvePetWorkFormation(xs, trackW, actors[0].facing);
    return workFormation;
  };

  const anchorLeadWorkHere = () => {
    const count = activeActorCount();
    const leadX = actors[0].x;
    const dir: 1 | -1 =
      leadX < trackW * 0.35 ? 1 : leadX > trackW * 0.65 ? -1 : actors[0].facing;
    workFormation = {
      anchorX: clampPetWorkAnchor(leadX, dir, count, trackW),
      dir,
    };
  };

  const getLeadPropDir = (): 1 | -1 => {
    if (workFormation) return workFormation.dir;
    return actors[0].x < 48 ? 1 : -1;
  };

  const getPlayBounds = (expanded = false): { minX: number; maxX: number } => {
    const maxX = Math.max(40, trackW - 28);
    if (config.motion === 'dock') {
      if (expanded || skitActive || activeToy !== null || fileDragActive) {
        return {
          minX: Math.max(28, Math.min(trackW - 214, Math.round(trackW * 0.18))),
          maxX,
        };
      }
      return { minX: Math.max(28, trackW - 214), maxX };
    }
    return { minX: 28, maxX };
  };

  const returnDockedActorsIfNeeded = (nowMs: number) => {
    if (config.motion !== 'dock' || skitActive || activeToy !== null || isWorkMood()) return;
    const { minX, maxX } = getPlayBounds(false);
    for (const a of actors) {
      if (a.behavior === 'dragged' || a.behavior === 'tossed' || a.behavior === 'revenge') continue;
      if (a.x < minX) {
        a.targetX = minX + 12 + Math.random() * Math.max(16, maxX - minX - 24);
        a.behavior = 'wander';
        a.behaviorUntil = nowMs + 6_500;
      }
    }
  };

  const resizeCanvas = (force = false, widthHint?: number) => {
    const measured = Math.round(
      widthHint && Number.isFinite(widthHint) && widthHint > 0
        ? widthHint
        : stageEl.clientWidth || 0
    );
    const nextW = Math.max(160, Math.min(1200, measured || trackW));
    const changed = nextW !== trackW;
    trackW = nextW;
    const targetPixW = trackW * dpr;
    const targetPixH = PET_CANVAS_H * dpr;
    if (force || changed || canvas.width !== targetPixW || canvas.height !== targetPixH) {
      canvas.width = targetPixW;
      canvas.height = targetPixH;
      canvas.style.width = `${trackW}px`;
      canvas.style.height = `${PET_CANVAS_H}px`;
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.imageSmoothingEnabled = false;
      }
    }

    if (!trackInitialized && measured > 0) {
      trackInitialized = true;
      actors[0].x = Math.max(28, trackW - 52);
      actors[1].x = Math.max(28, trackW - 108);
      actors[2].x = Math.max(28, trackW - 164);
      for (const a of actors) a.targetX = a.x;
      workFormation = null;
    } else {
      for (const a of actors) {
        a.x = Math.max(28, Math.min(trackW - 28, a.x));
        a.targetX = Math.max(28, Math.min(trackW - 28, a.targetX));
      }
      if (workFormation) {
        workFormation = {
          anchorX: clampPetWorkAnchor(
            workFormation.anchorX,
            workFormation.dir,
            activeActorCount(),
            trackW
          ),
          dir: workFormation.dir,
        };
      }
    }
  };

  const syncHitboxes = () => {
    const count = activeActorCount();
    const posChanged =
      Math.abs(actors[0].x - lastReportedPos[0]) > 0.8 ||
      Math.abs(actors[1].x - lastReportedPos[1]) > 0.8 ||
      Math.abs(actors[2].x - lastReportedPos[2]) > 0.8 ||
      Math.abs(actors[0].y - lastReportedY[0]) > 1.5 ||
      Math.abs(actors[1].y - lastReportedY[1]) > 1.5 ||
      Math.abs(actors[2].y - lastReportedY[2]) > 1.5;

    for (let i = 0; i < 3; i += 1) {
      const hb = hitboxes[i];
      if (i >= count || obstructed) {
        if (lastHitboxDisplay[i] !== 'none') {
          lastHitboxDisplay[i] = 'none';
          hb.style.display = 'none';
        }
        continue;
      }
      if (lastHitboxDisplay[i] !== 'block') {
        lastHitboxDisplay[i] = 'block';
        hb.style.display = 'block';
      }
      const a = actors[i];
      const tx = Math.round(a.x - PET_HITBOX_W / 2);
      const ty = Math.round(-a.y);
      const nextTransform = `translate3d(${tx}px, ${ty}px, 0)`;
      if (lastHitboxTransform[i] !== nextTransform) {
        lastHitboxTransform[i] = nextTransform;
        hb.style.transform = nextTransform;
      }
    }

    if (posChanged && onActorPositions) {
      lastReportedPos[0] = actors[0].x;
      lastReportedPos[1] = actors[1].x;
      lastReportedPos[2] = actors[2].x;
      lastReportedY[0] = actors[0].y;
      lastReportedY[1] = actors[1].y;
      lastReportedY[2] = actors[2].y;
      onActorPositions(
        [actors[0].x, actors[1].x, actors[2].x],
        [actors[0].y, actors[1].y, actors[2].y],
        trackW
      );
    }
  };

  const stopLoops = () => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (paceTimer !== null) {
      window.clearTimeout(paceTimer);
      paceTimer = null;
    }
    if (wakeTimer !== null) {
      window.clearTimeout(wakeTimer);
      wakeTimer = null;
    }
  };

  const clearSkitTimers = () => {
    for (const id of skitTimers) window.clearTimeout(id);
    skitTimers = [];
  };

  const releaseDraggedActor = (dropToGround = false) => {
    const ground = dropToGround || isReducedMotion();
    dragActor = null;
    dragMoved = false;
    let released = false;
    for (const a of actors) {
      if (a.behavior !== 'dragged') continue;
      released = true;
      a.vx = 0;
      a.vy = 0;
      a.behavior = ground ? 'stand' : 'tossed';
      if (ground) a.y = 0;
    }
    if (released) {
      syncHitboxes();
      if (!ground && visible && !document.hidden) wakeActive(2_600);
    }
  };

  const clearTransientExpressions = (a: ActorEntity) => {
    a.faceOverride = null;
    a.expr = 'normal';
    a.exprUntil = 0;
    a.prop = null;
    a.propUntil = 0;
    a.hatless = false;
    a.socialKind = null;
    a.socialPartner = null;
  };

  const stopSkit = () => {
    clearSkitTimers();
    if (!skitActive) return;
    skitActive = false;
    const now = performance.now();
    for (const a of actors) {
      clearTransientExpressions(a);
      if (a.behavior === 'skit') {
        a.behavior = 'stand';
        a.behaviorUntil = now + 1_200 + Math.random() * 1_600;
      }
    }
    returnDockedActorsIfNeeded(now);
    wakeActive(1_200);
  };

  const spawnParticles = (
    kind: ParticleKind,
    count: number,
    originX: number,
    originY = PET_CANVAS_H - 38,
    big = false
  ) => {
    if (isReducedMotion()) return;
    const mutedSparkCols = ['#90a8d6', '#7ebaa0', '#c9a97e', '#b39cd0'];
    for (let i = 0; i < count; i += 1) {
      if (particles.length >= 40) particles.shift();
      const angle = -Math.PI * 0.18 - Math.random() * Math.PI * 0.64;
      const spd =
        kind === 'burst'
          ? 30 + Math.random() * 36
          : kind === 'dust'
            ? 8 + Math.random() * 14
            : kind === 'crumb'
              ? 14 + Math.random() * 18
              : 14 + Math.random() * 20;
      particles.push({
        kind,
        x: originX + (Math.random() - 0.5) * (kind === 'dust' ? 8 : 16),
        y: originY + (Math.random() - 0.5) * (kind === 'dust' ? 3 : 10),
        vx:
          kind === 'zzz' || kind === 'steam' || kind === 'note'
            ? (Math.random() - 0.35) * 6
            : Math.cos(angle) * spd,
        vy:
          kind === 'zzz' || kind === 'steam' || kind === 'note'
            ? -(9 + Math.random() * 6)
            : kind === 'dust'
              ? -(5 + Math.random() * 7)
              : Math.sin(angle) * spd,
        life: 0,
        maxLife:
          kind === 'zzz'
            ? 1.45
            : kind === 'note'
              ? 1.15
              : kind === 'dust'
                ? 0.42 + Math.random() * 0.16
                : kind === 'burst'
                  ? 1.05
                  : 0.82 + Math.random() * 0.3,
        size: big ? 4 : 2,
        color:
          kind === 'heart'
            ? '#e2849b'
            : kind === 'star'
              ? '#e2cb7f'
              : kind === 'sweat'
                ? '#7ea8c7'
                : kind === 'zzz'
                  ? '#959ec9'
                  : kind === 'steam'
                    ? '#9ca6b8'
                    : kind === 'dust'
                      ? lightMode
                        ? '#94a3b8'
                        : '#cbd5e1'
                      : kind === 'snow'
                        ? '#e0f2fe'
                        : kind === 'note'
                          ? '#f5b95b'
                          : kind === 'crumb'
                            ? '#e5b878'
                            : kind === 'code'
                              ? Math.random() > 0.5
                                ? '#75b59a'
                                : '#85a2d6'
                              : mutedSparkCols[Math.floor(Math.random() * mutedSparkCols.length)],
      });
    }
  };

  const launchFlyingProp = (
    kind: PetFlyingPropKind,
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    opts?: { dur?: number; peakY?: number; targetActor?: 0 | 1 | 2; onLand?: FlyingProp['onLand'] }
  ) => {
    if (isReducedMotion()) return;
    if (flyingProps.length >= 6) flyingProps.shift();
    const dist = Math.abs(toX - fromX);
    flyingProps.push({
      kind,
      fromX,
      fromY,
      toX,
      toY,
      x: fromX,
      y: fromY,
      t: 0,
      dur: opts?.dur ?? Math.max(0.32, Math.min(0.62, 0.28 + dist / 460)),
      peakY: opts?.peakY ?? Math.max(24, Math.min(48, 22 + dist * 0.14)),
      targetActor: opts?.targetActor,
      onLand: opts?.onLand,
    });
    wakeActive(1_200);
  };

  const triggerActorSquash = (a: ActorEntity, impulse = 0.22) => {
    if (isReducedMotion()) {
      drawScene(performance.now());
      return;
    }
    a.squashV += impulse * 16;
    wakeActive(1_100);
  };

  const applyVisualVars = () => {
    stageEl.setAttribute('data-mood', derived.mood);
    stageEl.setAttribute('data-interact', String(config.interact));
    stageEl.setAttribute('data-obstructed', String(obstructed));
    syncHitboxes();
  };

  const isWorkMood = (m = derived.mood): boolean =>
    m === 'thinking' ||
    m === 'streaming' ||
    m === 'tool_read' ||
    m === 'tool_edit' ||
    m === 'tool_cmd' ||
    m === 'tool_web' ||
    m === 'compacting' ||
    m === 'waiting' ||
    m === 'celebrate' ||
    m === 'error';

  const hasActivePhysics = (nowMs: number): boolean => {
    const count = activeActorCount();
    for (let i = 0; i < count; i += 1) {
      const a = actors[i];
      if (a.behavior === 'dragged' || a.behavior === 'tossed') return true;
      if (
        a.behavior === 'wander' ||
        a.behavior === 'social' ||
        a.behavior === 'revenge' ||
        a.behavior === 'chase_ball' ||
        a.behavior === 'chase_food' ||
        a.behavior === 'chase_mouse' ||
        a.behavior === 'chase_ambient'
      ) {
        return true;
      }
      if (a.revengeTarget !== null) return true;
      if (a.y > 0.2 || Math.abs(a.vy) > 0.2 || Math.abs(a.vx) > 0.2) return true;
      if (Math.abs(a.squash) > 0.015 || Math.abs(a.squashV) > 0.06) return true;
      if (nowMs < a.patUntil || nowMs < a.spinUntil || nowMs < a.knockedUntil || nowMs < a.blinkUntil) {
        return true;
      }
    }
    return false;
  };

  const needsContinuousLoop = (nowMs: number): boolean => {
    if (disposed || !config.enabled || !visible || document.hidden) return false;
    if (isReducedMotion()) return false;
    if (
      skitActive ||
      activeToy !== null ||
      fileDragActive ||
      planes.length > 0 ||
      particles.length > 0 ||
      flyingProps.length > 0
    ) {
      return true;
    }
    if (dragActor !== null || nowMs < teaseUntilMs) return true;
    if (hasActivePhysics(nowMs)) return true;
    if (derived.mood !== 'idle' && derived.mood !== 'sleep') return true;
    if (nowMs < activeUntilMs || nowMs < bgDoneFlagUntil || nowMs < lightbulbUntil || nowMs < slashAlertUntil) {
      return true;
    }
    return false;
  };

  const scheduleNextWake = () => {
    if (
      disposed ||
      wakeTimer !== null ||
      !config.enabled ||
      !visible ||
      document.hidden ||
      isReducedMotion()
    ) {
      return;
    }
    const now = performance.now();
    let delay = 2_400;
    if (derived.mood === 'sleep') {
      delay = 2_600 + Math.random() * 1_600;
    } else {
      const count = activeActorCount();
      let soonest = now + 2_600;
      for (let i = 0; i < count; i += 1) {
        soonest = Math.min(soonest, actors[i].nextBlinkAt, actors[i].behaviorUntil);
      }
      if (count >= 2 && derived.mood === 'idle') {
        soonest = Math.min(soonest, nextSocialAtMs);
      }
      delay = Math.max(350, Math.min(2_800, soonest - now));
    }

    wakeTimer = window.setTimeout(() => {
      wakeTimer = null;
      if (disposed || !config.enabled || !visible || document.hidden) return;
      if (derived.mood === 'sleep') {
        spawnParticles('zzz', 1, actors[0].x + 12, PET_CANVAS_H - 38);
        if (derived.nightCoffee) {
          spawnParticles('steam', 1, actors[0].x + getLeadPropDir() * 22, PET_CANVAS_H - 22);
        }
      }
      wakeActive(900);
    }, delay);
  };

  // Trigger a rich silent physical micro-social moment between idle companions (every 5-10s)
  const triggerMicroSocial = (nowMs: number) => {
    const count = activeActorCount();
    if (count < 2 || skitActive || activeToy || dragActor !== null || obstructed) return;

    const free = actors
      .slice(0, count)
      .filter((a) => a.behavior === 'stand' || a.behavior === 'sit' || a.behavior === 'wander');
    if (free.length < 2) return;

    const { minX, maxX } = getPlayBounds();
    const theme = ambientLink?.theme ?? null;

    // Theme-aware rain huddle: sidekicks gather cozy under the lead pet's pixel umbrella!
    if (theme === 'rain' && free.some((x) => x.id === 0) && Math.random() < 0.45) {
      const lead = actors[0];
      lead.behavior = 'social';
      lead.socialKind = 'rain_huddle';
      lead.socialPartner = free.find((x) => x.id !== 0)!.id;
      lead.socialPhase = 0;
      lead.targetX = lead.x;
      lead.behaviorUntil = nowMs + 4_600;
      let sideSlot = 1;
      for (const buddy of free) {
        if (buddy.id === 0) continue;
        const offset = sideSlot === 1 ? -16 : 16;
        buddy.behavior = 'social';
        buddy.socialKind = 'rain_huddle';
        buddy.socialPartner = 0;
        buddy.socialPhase = 0;
        buddy.targetX = Math.max(minX, Math.min(maxX, lead.x + offset));
        buddy.behaviorUntil = nowMs + 4_600;
        sideSlot += 1;
      }
      wakeActive(4_800);
      return;
    }

    // Trio follow-the-leader parade when all 3 are free in walk mode (or expanded play)
    if (count === 3 && free.length === 3 && maxX - minX >= 140 && Math.random() < 0.16) {
      const destX =
        actors[0].x > (minX + maxX) * 0.5
          ? minX + 24 + Math.random() * 36
          : maxX - 24 - Math.random() * 36;
      const dir: 1 | -1 = destX >= actors[0].x ? 1 : -1;
      for (let i = 0; i < 3; i += 1) {
        const a = actors[i];
        a.behavior = 'social';
        a.socialKind = 'follow_train';
        a.socialPartner = i === 0 ? 1 : ((i - 1) as 0 | 1);
        a.socialPhase = i;
        a.targetX = Math.max(minX, Math.min(maxX, destX - dir * i * 32));
        a.behaviorUntil = nowMs + 5_200;
      }
      wakeActive(5_400);
      return;
    }

    const aIdx = Math.floor(Math.random() * free.length);
    const a = free[aIdx];
    const others = free.filter((x) => x.id !== a.id);
    const b = others[Math.floor(Math.random() * others.length)];

    const kinds: SocialKind[] = [
      'nuzzle',
      'highfive',
      'poke_nap',
      'stare_nod',
      'cuddle_nap',
      'tag_chase',
      'snowball_play',
    ];
    if (theme === 'winter') kinds.push('snowball_play', 'snowball_play');
    const kind = kinds[Math.floor(Math.random() * kinds.length)];

    const mid = Math.max(minX + 24, Math.min(maxX - 24, (a.x + b.x) * 0.5));
    const aLeft = a.x <= b.x;
    const gap =
      kind === 'cuddle_nap'
        ? 11
        : kind === 'nuzzle'
          ? 14
          : kind === 'snowball_play'
            ? Math.min(54, Math.max(36, Math.round((maxX - minX) * 0.25)))
            : 16;

    a.behavior = 'social';
    b.behavior = 'social';
    a.socialKind = kind;
    b.socialKind = kind;
    a.socialPartner = b.id;
    b.socialPartner = a.id;
    a.socialPhase = 0;
    b.socialPhase = 0;
    a.targetX = Math.max(minX, Math.min(maxX, aLeft ? mid - gap : mid + gap));
    b.targetX = Math.max(minX, Math.min(maxX, aLeft ? mid + gap : mid - gap));
    const dur =
      kind === 'cuddle_nap'
        ? 5_400
        : kind === 'tag_chase'
          ? 5_000
          : kind === 'snowball_play'
            ? 4_400
            : 4_600;
    a.behaviorUntil = nowMs + dur;
    b.behaviorUntil = nowMs + dur;
    wakeActive(dur + 200);
  };

  const updateSocialBehavior = (a: ActorEntity, dt: number, nowMs: number) => {
    const partner = a.socialPartner !== null ? actors[a.socialPartner] : null;
    if (!partner || partner.behavior !== 'social' || nowMs >= a.behaviorUntil) {
      clearTransientExpressions(a);
      a.behavior = 'stand';
      a.behaviorUntil = nowMs + 1_600 + Math.random() * 2_400;
      return;
    }

    const kind = a.socialKind;

    // Follow-the-leader train: lead walks to targetX, followers march behind in sync
    if (kind === 'follow_train') {
      const dx = a.targetX - a.x;
      if (Math.abs(dx) > 2.5) {
        const spd = 62;
        const step = Math.sign(dx) * Math.min(Math.abs(dx), spd * dt);
        a.x += step;
        a.vx = step / Math.max(0.001, dt);
        a.facing = dx >= 0 ? 1 : -1;
        return;
      }
      a.vx = 0;
      if (a.socialPhase === 0) {
        // Parade reached destination: joyful sync hop + note!
        a.socialPhase = 9;
        const count = activeActorCount();
        for (let i = 0; i < count; i += 1) {
          const m = actors[i];
          if (m.behavior !== 'social' || m.socialKind !== 'follow_train') continue;
          m.expr = 'happy';
          m.exprUntil = nowMs + 1_400;
          m.vy = 95 + i * 10;
          m.y = Math.max(m.y, 1);
          m.behaviorUntil = nowMs + 1_400;
        }
        spawnParticles('note', 2, a.x, PET_CANVAS_H - 44);
      }
      return;
    }

    // Playful tag chase after phase 1: runner flees with dust, chaser pursues!
    if (kind === 'tag_chase' && a.socialPhase >= 1) {
      const dx = a.targetX - a.x;
      if (Math.abs(dx) > 3) {
        const spd = PET_ACTOR_PROFILES[a.id].chaseSpeed * (a.socialPhase === 1 ? 1.05 : 1.0);
        const step = Math.sign(dx) * Math.min(Math.abs(dx), spd * dt);
        a.x += step;
        a.vx = step / Math.max(0.001, dt);
        a.facing = dx >= 0 ? 1 : -1;
        return;
      }
      a.vx = 0;
      a.facing = partner.x >= a.x ? 1 : -1;
      if (a.socialPhase === 1 && Math.abs(partner.x - a.x) <= 28) {
        a.socialPhase = 2;
        partner.socialPhase = 2;
        a.expr = 'happy';
        a.exprUntil = nowMs + 1_300;
        partner.expr = 'happy';
        partner.exprUntil = nowMs + 1_300;
        triggerActorSquash(a, 0.2);
        triggerActorSquash(partner, 0.2);
        spawnParticles('heart', 2, (a.x + partner.x) * 0.5, PET_CANVAS_H - 40);
        a.behaviorUntil = nowMs + 1_250;
        partner.behaviorUntil = nowMs + 1_250;
      }
      return;
    }

    const dx = a.targetX - a.x;
    if (Math.abs(dx) > 2.5) {
      const spd = PET_ACTOR_PROFILES[a.id].walkSpeed * 1.15;
      const step = Math.sign(dx) * Math.min(Math.abs(dx), spd * dt);
      a.x += step;
      a.vx = step / Math.max(0.001, dt);
      a.facing = dx >= 0 ? 1 : -1;
      return;
    }

    a.vx = 0;
    a.facing = partner.x >= a.x ? 1 : -1;

    // Rain huddle: sidekicks stay cozy beneath lead's umbrella and hum notes
    if (kind === 'rain_huddle') {
      if (a.socialPhase === 0) {
        a.socialPhase = 1;
        a.expr = 'happy';
        a.exprUntil = nowMs + 2_600;
        triggerActorSquash(a, 0.14);
        if (a.id !== 0) {
          spawnParticles('note', 1, a.x, PET_CANVAS_H - 42);
        }
      }
      return;
    }

    // Only execute the choreography punch once both partners arrive
    const partnerArrived = Math.abs(partner.targetX - partner.x) <= 3;
    if (!partnerArrived || a.socialPhase > 0) return;

    a.socialPhase = 1;
    partner.socialPhase = 1;

    if (kind === 'nuzzle') {
      a.expr = 'happy';
      bExpr(partner, 'happy', nowMs + 1_900);
      a.exprUntil = nowMs + 1_900;
      a.vy = 75;
      a.y = Math.max(a.y, 1);
      partner.vy = 75;
      partner.y = Math.max(partner.y, 1);
      spawnParticles('heart', 2, (a.x + partner.x) * 0.5, PET_CANVAS_H - 42);
      a.behaviorUntil = nowMs + 2_100;
      partner.behaviorUntil = nowMs + 2_100;
    } else if (kind === 'highfive') {
      a.expr = 'happy';
      a.exprUntil = nowMs + 1_700;
      bExpr(partner, 'happy', nowMs + 1_700);
      a.vy = 135;
      a.y = Math.max(a.y, 1);
      partner.vy = 135;
      partner.y = Math.max(partner.y, 1);
      triggerActorSquash(a, -0.2);
      triggerActorSquash(partner, -0.2);
      spawnParticles('star', 4, (a.x + partner.x) * 0.5, PET_CANVAS_H - 46);
      a.behaviorUntil = nowMs + 1_850;
      partner.behaviorUntil = nowMs + 1_850;
    } else if (kind === 'poke_nap') {
      a.expr = 'sleep';
      a.exprUntil = nowMs + 2_600;
      spawnParticles('zzz', 1, a.x + 8, PET_CANVAS_H - 36);
      partner.expr = 'shock';
      partner.exprUntil = nowMs + 1_600;
      partner.prop = 'sweat';
      partner.propUntil = nowMs + 1_500;
      partner.vy = 135;
      partner.y = Math.max(partner.y, 1);
      partner.targetX = Math.max(28, Math.min(trackW - 28, partner.x + (partner.x >= a.x ? 16 : -16)));
      a.behaviorUntil = nowMs + 2_600;
      partner.behaviorUntil = nowMs + 2_100;
    } else if (kind === 'cuddle_nap') {
      // Shoulder-to-shoulder cozy loaf nap with synced gentle Zzz + heart
      a.expr = 'sleep';
      a.exprUntil = nowMs + 3_600;
      partner.expr = 'sleep';
      partner.exprUntil = nowMs + 3_600;
      triggerActorSquash(a, 0.12);
      triggerActorSquash(partner, 0.12);
      spawnParticles('heart', 1, (a.x + partner.x) * 0.5, PET_CANVAS_H - 38);
      spawnParticles('zzz', 1, a.x + 6, PET_CANVAS_H - 36);
      a.behaviorUntil = nowMs + 3_600;
      partner.behaviorUntil = nowMs + 3_600;
    } else if (kind === 'tag_chase') {
      const { minX, maxX } = getPlayBounds();
      const fleeDir = a.x < (minX + maxX) * 0.5 ? 1 : -1;
      const runSpot = Math.max(minX + 16, Math.min(maxX - 16, a.x + fleeDir * 96));
      a.expr = 'smug';
      a.exprUntil = nowMs + 2_200;
      a.vy = 95;
      a.y = Math.max(a.y, 1);
      a.targetX = runSpot;
      partner.expr = 'angry';
      partner.exprUntil = nowMs + 2_200;
      partner.prop = 'anger';
      partner.propUntil = nowMs + 1_500;
      partner.targetX = Math.max(minX + 16, Math.min(maxX - 16, runSpot - fleeDir * 22));
      partner.socialPhase = 2;
      spawnParticles('dust', 3, a.x, PET_CANVAS_H - 16);
      a.behaviorUntil = nowMs + 3_100;
      partner.behaviorUntil = nowMs + 3_100;
    } else if (kind === 'snowball_play') {
      const isSnow = ambientLink?.theme === 'winter';
      a.expr = 'smug';
      a.exprUntil = nowMs + 1_600;
      a.vy = 80;
      a.y = Math.max(a.y, 1);
      launchFlyingProp(
        isSnow ? 'snowball' : 'paper',
        a.x,
        PET_CANVAS_H - 28,
        partner.x,
        PET_CANVAS_H - 28,
        {
          targetActor: partner.id,
          onLand: isSnow ? 'snow' : 'bonk',
        }
      );
      a.behaviorUntil = nowMs + 2_000;
      partner.behaviorUntil = nowMs + 2_000;
    } else {
      triggerActorSquash(a, 0.16);
      triggerActorSquash(partner, 0.16);
      spawnParticles('note', 1, (a.x + partner.x) * 0.5, PET_CANVAS_H - 42);
      a.behaviorUntil = nowMs + 1_750;
      partner.behaviorUntil = nowMs + 1_750;
    }
  };

  function bExpr(a: ActorEntity, expr: PetActorExpr, until: number) {
    a.expr = expr;
    a.exprUntil = until;
  }

  const updateWorkChoreography = (dt: number, nowMs: number) => {
    const count = activeActorCount();
    const mood = derived.mood;
    const { anchorX: anchor, dir: workDir } = ensureWorkFormation();
    const faceLead: 1 | -1 = workDir === 1 ? -1 : 1;

    // Smoothly steer non-dragged / non-tossed actors into a local collaborative work formation
    for (let i = 0; i < count; i += 1) {
      const a = actors[i];
      if (a.behavior === 'dragged' || a.behavior === 'tossed') continue;
      a.behavior = 'work';

      let desiredX = anchor;
      let desiredFace: 1 | -1 = workDir;

      if (mood === 'thinking') {
        // Generous 42px / 82px clearance so lead's handheld lantern never pokes into sidekick 1
        desiredX = i === 0 ? anchor : i === 1 ? anchor + workDir * 42 : anchor + workDir * 82;
        desiredFace = i === 0 ? workDir : faceLead;
      } else if (mood === 'tool_read') {
        if (i === 0) {
          desiredX = anchor;
          desiredFace = workDir;
        } else if (i === 1) {
          // Cat scouts back and forth on the work side searching for clues
          desiredX = anchor + workDir * 78 + Math.sin(nowMs / 1_100) * 32;
          desiredFace = Math.cos(nowMs / 1_100) >= 0 ? 1 : -1;
        } else {
          desiredX = anchor + workDir * 42;
          desiredFace = faceLead;
        }
      } else if (mood === 'tool_edit') {
        if (i === 0) {
          desiredX = anchor;
          desiredFace = workDir;
        } else if (i === 1) {
          // Cat shuttles code blocks toward the lead pet
          const shuttle = Math.sin(nowMs / 850);
          desiredX = anchor + workDir * 64 + shuttle * 24;
          desiredFace = Math.cos(nowMs / 850) >= 0 ? 1 : -1;
        } else {
          desiredX = anchor + workDir * 98;
          desiredFace = faceLead;
          a.prop = 'flag';
          a.propUntil = nowMs + 400;
        }
      } else if (mood === 'tool_cmd') {
        // Gather around the mini terminal at anchor + workDir * 30
        desiredX = i === 0 ? anchor : i === 1 ? anchor + workDir * 58 : anchor + workDir * 92;
        desiredFace = i === 0 ? workDir : faceLead;
      } else if (mood === 'compacting') {
        // Squad squeezes the compacting box at anchor + workDir * 24 from both sides!
        desiredX = i === 0 ? anchor : i === 1 ? anchor + workDir * 54 : anchor + workDir * 88;
        desiredFace = i === 0 ? workDir : faceLead;
      } else if (mood === 'streaming' || mood === 'celebrate') {
        if (count <= 2) {
          desiredX = i === 0 ? anchor : anchor + workDir * 46;
          desiredFace = i === 0 ? workDir : faceLead;
        } else {
          desiredX =
            i === 0
              ? anchor + workDir * 34
              : i === 1
                ? anchor + workDir * 80
                : anchor - workDir * 12;
          desiredFace = i === 1 ? faceLead : workDir;
        }
        if (i > 0) {
          a.prop = mood === 'celebrate' ? 'heart' : 'flag';
          a.propUntil = nowMs + 400;
        }
      } else if (mood === 'error') {
        desiredX = i === 0 ? anchor : i === 1 ? anchor + workDir * 38 : anchor + workDir * 78;
        desiredFace = i === 0 ? workDir : faceLead;
        if (i === 1) {
          a.prop = 'sweat';
          a.propUntil = nowMs + 400;
        }
      } else {
        desiredX = anchor + workDir * (i * 44);
        desiredFace = i === 0 ? workDir : faceLead;
      }

      desiredX = Math.max(28, Math.min(trackW - 28, desiredX));
      const dx = desiredX - a.x;
      if (Math.abs(dx) > 2) {
        const spd = PET_ACTOR_PROFILES[a.id].chaseSpeed * 0.92;
        const step = Math.sign(dx) * Math.min(Math.abs(dx), spd * dt);
        a.x += step;
        a.vx = step / Math.max(0.001, dt);
        a.facing = dx >= 0 ? 1 : -1;
      } else {
        a.vx = 0;
        a.facing = desiredFace;
      }
    }

    // Periodic lively work beats (sidekick cheers, flying code-brick handoffs, scouting finds, prayer hops)
    if (!isReducedMotion() && nowMs >= workAnimNextBeat) {
      workAnimNextBeat = nowMs + (derived.overclock ? 950 : 1_650) + Math.random() * 900;
      if (mood === 'streaming' && count >= 2) {
        const cheerIdx = (Math.floor(nowMs / 1_000) % (count - 1)) + 1;
        const cActor = actors[cheerIdx];
        if (cActor.y <= 0.1) {
          cActor.vy = 95;
          cActor.y = 1;
          spawnParticles('note', 1, cActor.x, PET_CANVAS_H - 42);
        }
      } else if (mood === 'tool_edit' && count >= 2) {
        // Sidekick physically tosses a glowing pixel code block to the lead pet's keyboard!
        const sender = actors[1 + (Math.floor(nowMs / 1_500) % (count - 1))];
        triggerActorSquash(sender, -0.18);
        launchFlyingProp(
          'code_block',
          sender.x,
          PET_CANVAS_H - 26,
          actors[0].x + workDir * 18,
          PET_CANVAS_H - 22,
          { dur: 0.42, peakY: 32, targetActor: 0, onLand: 'spark' }
        );
      } else if (mood === 'tool_read' && count >= 2) {
        // Scouting cat hops with an idea spark and tosses a note to lead
        const scout = actors[1];
        if (scout.y <= 0.1) {
          scout.vy = 85;
          scout.y = 1;
        }
        spawnParticles('star', 2, scout.x, PET_CANVAS_H - 42);
        if (Math.random() < 0.5) {
          launchFlyingProp(
            'paper',
            scout.x,
            PET_CANVAS_H - 28,
            actors[0].x + workDir * 14,
            PET_CANVAS_H - 26,
            { dur: 0.44, peakY: 28, onLand: 'spark' }
          );
        }
      } else if (mood === 'compacting' && count >= 2) {
        const helper = actors[1];
        triggerActorSquash(helper, 0.22);
        triggerActorSquash(actors[0], 0.22);
        launchFlyingProp(
          'paper',
          helper.x,
          PET_CANVAS_H - 28,
          actors[0].x + workDir * 24,
          PET_CANVAS_H - 24,
          { dur: 0.36, peakY: 24, onLand: 'spark' }
        );
      } else if (mood === 'tool_cmd') {
        for (let i = 0; i < count; i += 1) {
          triggerActorSquash(actors[i], 0.12);
        }
        spawnParticles('spark', 1, actors[0].x + workDir * 26, PET_CANVAS_H - 26);
        if (Math.random() < 0.45) {
          spawnParticles('sweat', 1, actors[Math.min(1, count - 1)].x + 8, PET_CANVAS_H - 36);
        }
      } else if (mood === 'thinking' && count >= 2) {
        const helper = actors[1 + Math.floor(Math.random() * (count - 1))];
        triggerActorSquash(helper, 0.14);
        if (Math.random() < 0.35) {
          lightbulbUntil = Math.max(lightbulbUntil, nowMs + 1_400);
          spawnParticles('star', 2, helper.x, PET_CANVAS_H - 42);
        } else if (Math.random() < 0.4) {
          helper.prop = 'coffee';
          helper.propUntil = nowMs + 1_800;
        }
      } else if (mood === 'waiting') {
        const wActor = actors[Math.floor(nowMs / 1_200) % count];
        wActor.vy = 85;
        wActor.y = 1;
      } else if (mood === 'error' && count >= 2) {
        actors[1].vy = 90;
        actors[1].y = 1;
        spawnParticles('steam', 1, actors[0].x, PET_CANVAS_H - 42);
      }
    }
  };

  const updateToyAndChasers = (dt: number, nowMs: number) => {
    const toy = activeToy;
    if (!toy) return;

    // Snack chomp phase: winner happily munches for ~1.1s with pixel crumbs while teammates watch!
    if (toy.eatenBy !== null) {
      const winner = actors[toy.eatenBy];
      toy.x = winner.x + winner.facing * 12;
      toy.y = 2;
      toy.vx = 0;
      toy.vy = 0;
      if (Math.random() < dt * 7) {
        triggerActorSquash(winner, 0.14);
        spawnParticles('crumb', 1, toy.x, PET_CANVAS_H - 22);
      }
      if (nowMs >= toy.eatUntil) {
        activeToy = null;
        workFormation = null;
        winner.behavior = 'stand';
        winner.behaviorUntil = nowMs + 1_600;
        spawnParticles('heart', 3, winner.x, PET_CANVAS_H - 40);
        returnDockedActorsIfNeeded(nowMs);
      }
      return;
    }

    if (nowMs >= toy.expiresAt) {
      activeToy = null;
      workFormation = null;
      for (const a of actors) {
        if (a.behavior === 'chase_ball' || a.behavior === 'chase_food') {
          a.behavior = 'stand';
          a.behaviorUntil = nowMs + 1_200 + Math.random() * 1_400;
        }
      }
      returnDockedActorsIfNeeded(nowMs);
      return;
    }

    // Toy physics
    toy.vy -= 660 * dt;
    toy.x += toy.vx * dt;
    toy.y += toy.vy * dt;
    toy.spin += (toy.vx * dt) / 14;

    if (toy.x < 24) {
      toy.x = 24;
      toy.vx = Math.abs(toy.vx) * 0.72;
    } else if (toy.x > trackW - 24) {
      toy.x = trackW - 24;
      toy.vx = -Math.abs(toy.vx) * 0.72;
    }

    if (toy.y <= 0) {
      toy.y = 0;
      if (Math.abs(toy.vy) > 55) {
        toy.vy = -toy.vy * (toy.kind === 'yarn' ? 0.56 : 0.3);
        spawnParticles('dust', 2, toy.x, PET_CANVAS_H - 14);
      } else {
        toy.vy = 0;
      }
      toy.vx *= Math.exp(-(toy.kind === 'yarn' ? 1.8 : 5.5) * dt);
    }

    if (toy.kind !== 'yarn' && Math.random() < dt * 2.5) {
      spawnParticles('steam', 1, toy.x, PET_CANVAS_H - 24);
    }

    // Actors chase the toy or snack!
    const count = activeActorCount();
    for (let i = 0; i < count; i += 1) {
      const a = actors[i];
      if (a.behavior === 'dragged' || a.behavior === 'tossed' || skitActive) continue;
      a.behavior = toy.kind === 'yarn' ? 'chase_ball' : 'chase_food';

      const dx = toy.x - a.x;
      const profile = PET_ACTOR_PROFILES[a.id];
      const spd = toy.kind === 'yarn' ? profile.chaseSpeed : profile.foodSpeed;
      if (Math.abs(dx) > 6) {
        const step = Math.sign(dx) * Math.min(Math.abs(dx), spd * dt);
        a.x += step;
        a.vx = step / Math.max(0.001, dt);
        a.facing = dx >= 0 ? 1 : -1;
      } else {
        a.vx = 0;
      }

      // Check contact with toy
      if (Math.abs(toy.x - a.x) < 17 && Math.abs(toy.y - a.y) < 22) {
        if (toy.kind === 'yarn') {
          if (nowMs >= toy.hitCooldownUntil && (toy.lastHitter !== a.id || toy.hits === 0 || Math.abs(toy.vx) < 35)) {
            toy.hitCooldownUntil = nowMs + 320;
            const prevHitter = toy.lastHitter;
            toy.lastHitter = a.id;
            toy.hits += 1;
            // Smart rally pass: intentionally arc the yarn ball toward the furthest waiting teammate!
            let passVx = (a.x > trackW * 0.5 ? -1 : 1) * (145 + Math.random() * 75);
            if (count >= 2) {
              let targetBuddy: ActorEntity | null = null;
              let bestDist = 32;
              for (let j = 0; j < count; j += 1) {
                if (j === a.id) continue;
                const d = Math.abs(actors[j].x - a.x);
                if (d > bestDist) {
                  bestDist = d;
                  targetBuddy = actors[j];
                }
              }
              if (targetBuddy) {
                const delta = targetBuddy.x - a.x;
                passVx = Math.sign(delta) * Math.max(120, Math.min(240, Math.abs(delta) * 1.45));
              }
            }
            toy.vx = passVx;
            toy.vy = 180 + Math.random() * 55;
            a.vy = 120;
            a.y = Math.max(a.y, 1);
            a.expr = 'happy';
            a.exprUntil = nowMs + 1_100;
            triggerActorSquash(a, -0.22);
            spawnParticles(
              prevHitter !== null && prevHitter !== a.id ? 'note' : 'star',
              3,
              toy.x,
              PET_CANVAS_H - 28 - toy.y
            );
            if (toy.hits === 1 || (prevHitter !== null && prevHitter !== a.id && toy.hits % 3 === 0)) {
              emitPulse(1, a.x);
              onEvent?.({ type: 'ball_hit', actor: a.id });
            }
          }
        } else {
          // Winner claims the snack and enters a joyful 1.1s chomp phase!
          toy.eatenBy = a.id;
          toy.eatUntil = nowMs + 1_100;
          toy.expiresAt = toy.eatUntil + 100;
          a.expr = 'happy';
          a.exprUntil = nowMs + 2_200;
          a.prop = 'heart';
          a.propUntil = nowMs + 1_900;
          a.vy = 110;
          a.y = Math.max(a.y, 1);
          a.vx = 0;
          triggerActorSquash(a, 0.28);
          spawnParticles('crumb', 4, toy.x, PET_CANVAS_H - 24);
          spawnParticles('heart', 3, a.x, PET_CANVAS_H - 38);

          let runnerUp: (0 | 1 | 2) | null = null;
          let closestDist = Infinity;
          for (let j = 0; j < count; j += 1) {
            if (j === a.id) continue;
            const other = actors[j];
            other.behavior = 'stand';
            other.behaviorUntil = nowMs + 1_800;
            other.facing = a.x >= other.x ? 1 : -1;
            other.expr = 'shock';
            other.exprUntil = nowMs + 1_400;
            other.prop = 'sweat';
            other.propUntil = nowMs + 1_400;
            other.vx = 0;
            const d = Math.abs(other.x - a.x);
            if (d < closestDist) {
              closestDist = d;
              runnerUp = other.id;
            }
          }
          a.behavior = 'stand';
          a.behaviorUntil = nowMs + 2_200;
          emitPulse(2, a.x);
          onEvent?.({ type: 'food_win', winner: a.id, runnerUp });
          return;
        }
      }
    }
  };

  const drawMoodProps = (
    c: CanvasRenderingContext2D,
    cx: number,
    topY: number,
    floorY: number,
    tSec: number,
    nowMs: number,
    dir: 1 | -1
  ) => {
    const p = 2;
    const mood = derived.mood;

    if (nowMs < lightbulbUntil) {
      const lx = Math.round(dir < 0 ? cx + 18 : cx - 22);
      const ly = Math.round(topY - 9 + Math.sin(tSec * 12) * 1.5);
      c.fillStyle = '#d9c37a';
      c.fillRect(lx, ly, p * 2, p * 2);
      c.fillStyle = '#efe5bd';
      c.fillRect(lx + 1, ly - p, p * 2 - 2, p);
      c.fillStyle = '#8b95a8';
      c.fillRect(lx + 1, ly + p * 2, p * 2 - 2, p);
    }

    if (nowMs < slashAlertUntil) {
      const ax = Math.round(dir < 0 ? cx - 22 : cx + 18);
      const ay = Math.round(topY - 4);
      c.fillStyle = '#7c96d6';
      c.fillRect(ax, ay, p, p * 2.5);
      c.fillRect(ax + p, ay - p, p, p);
    }

    if (derived.ctxHeavy) {
      // Unmistakable bulging overload backpack with strap & buckle
      const bx = Math.round(dir < 0 ? cx + 16 : cx - 28);
      const by = Math.round(floorY - 17);
      const pulse = derived.ctxNeedsCompact ? Math.sin(tSec * 7) > 0 : false;
      c.fillStyle = '#241e1a';
      c.fillRect(bx - 1, by - 1, 14, 15);
      c.fillStyle = derived.ctxNeedsCompact ? (pulse ? '#ef4444' : '#d96b6b') : '#d49a4c';
      c.fillRect(bx, by, 12, 13);
      c.fillStyle = derived.ctxNeedsCompact ? '#fca5a5' : '#f3d092';
      c.fillRect(bx + 1, by + 1, 10, 4);
      c.fillStyle = '#fef3c7';
      c.fillRect(bx + 5, by + 5, 2, 3);
      if (Math.sin(tSec * 6) > 0) {
        c.fillStyle = '#60a5fa';
        c.fillRect(
          Math.round(dir < 0 ? cx + 14 : cx - 18),
          Math.round(topY + 1 + ((tSec * 8) % 5)),
          3,
          4
        );
      }
    }

    if (derived.highCache) {
      const sx = Math.round(dir < 0 ? cx + 22 : cx - 24);
      const sy = Math.round(topY - 2 + Math.sin(tSec * 5) * 2);
      c.fillStyle = '#c9b87a';
      c.fillRect(sx, sy - p, p, p * 3);
      c.fillRect(sx - p, sy, p * 3, p);
    }

    if (derived.nightCoffee) {
      const hx = Math.round(dir < 0 ? cx - 24 : cx + 19);
      const hy = Math.round(floorY - 10);
      c.fillStyle = lightMode ? '#c7cedb' : '#bcc5d6';
      c.fillRect(hx, hy, p * 2.5, p * 2.5);
      c.fillStyle = '#7d5a42';
      c.fillRect(hx + 1, hy, p * 2, p * 0.8);
      c.fillStyle = '#8b95a8';
      c.fillRect(dir < 0 ? hx + p * 2.5 : hx - p * 0.8, hy + p * 0.5, p * 0.8, p);
    }

    if (mood === 'thinking') {
      for (let i = 0; i < 3; i += 1) {
        const bounce = Math.sin(tSec * 5 - i * 1.1) > 0.25 ? -2 : 0;
        c.fillStyle = i === 1 ? '#7c96d6' : '#9a8fd1';
        c.fillRect(Math.round(cx - 8 + i * 6), Math.round(topY - 8 + bounce), p, p);
      }
    }

    if (mood === 'tool_read') {
      const mx = Math.round((dir < 0 ? cx - 24 : cx + 19) + Math.sin(tSec * 4.5) * 3);
      const my = Math.round(floorY - 16 + Math.cos(tSec * 4.5) * 1.5);
      c.fillStyle = '#73a6c7';
      c.fillRect(mx, my, p * 2.5, p * 2.5);
      c.fillStyle = lightMode ? '#eef5fb' : '#cadbe8';
      c.fillRect(mx + p * 0.75, my + p * 0.75, p, p);
      c.fillStyle = '#808b9e';
      if (dir < 0) {
        c.fillRect(mx + p * 2.5, my + p * 2.5, p, p);
        c.fillRect(mx + p * 3.3, my + p * 3.3, p, p);
      } else {
        c.fillRect(mx - p, my + p * 2.5, p, p);
        c.fillRect(mx - p * 1.8, my + p * 3.3, p, p);
      }
    }

    if (mood === 'tool_edit') {
      const kx = Math.round(dir < 0 ? cx - 26 : cx + 15);
      const ky = Math.round(floorY - 8);
      c.fillStyle = lightMode ? '#5d687d' : '#3a4354';
      c.fillRect(kx, ky, p * 5.5, p * 1.8);
      c.fillStyle = Math.floor(tSec * 9) % 2 === 0 ? '#6bb596' : '#7c96d6';
      c.fillRect(kx + p, ky + 1, p, 1.5);
      c.fillRect(kx + p * 2.6, ky + 1, p, 1.5);
      c.fillRect(kx + p * 4, ky + 1, p, 1.5);
    }

    if (mood === 'tool_cmd') {
      const tx = Math.round(dir < 0 ? cx - 34 : cx + 22);
      const ty = Math.round(floorY - 18);
      c.fillStyle = '#181e29';
      c.fillRect(tx, ty, p * 6, p * 4.2);
      c.strokeStyle = '#5fb896';
      c.lineWidth = 1;
      c.strokeRect(tx + 0.5, ty + 0.5, p * 6 - 1, p * 4.2 - 1);
      c.fillStyle = '#6db588';
      c.fillRect(tx + p, ty + p, p * 2.6, 1.5);
      if (Math.floor(tSec * 5) % 2 === 0) {
        c.fillRect(tx + p, ty + p * 2.2, p * 1.8, 1.5);
      }
    }

    if (mood === 'tool_web') {
      const phase = Math.floor(tSec * 5) % 3;
      const rx = Math.round(dir < 0 ? cx - 22 : cx + 20);
      const ry = Math.round(topY - 2);
      c.fillStyle = '#7c96d6';
      c.fillRect(rx, ry + p, p, p * 2.5);
      for (let w = 0; w <= phase; w += 1) {
        c.fillStyle = w === 2 ? '#73a6c7' : '#8a94c9';
        c.fillRect(rx - (w + 1) * p, ry - w * p, p, p);
        c.fillRect(rx + (w + 1) * p, ry - w * p, p, p);
      }
    }

    if (mood === 'waiting') {
      const by = Math.round(topY - 11 + Math.abs(Math.sin(tSec * 5)) * -3);
      const bx = Math.round(dir < 0 ? cx - 20 : cx + 15);
      c.fillStyle = '#d4a65a';
      c.fillRect(bx, by, p * 2.5, p * 3.5);
      c.fillStyle = '#1b1d24';
      c.fillRect(bx + p * 0.75, by + 1.5, p, p * 1.5);
      c.fillRect(bx + p * 0.75, by + p * 2.4, p, p * 0.7);
    }

    if (mood === 'compacting') {
      const sq = 0.6 + Math.abs(Math.sin(tSec * 6)) * 0.4;
      const bw = Math.round(p * 5 * sq);
      const bh = Math.round(p * 4 * (1.3 - sq * 0.45));
      const bx = Math.round(cx + dir * 24 - bw / 2);
      const by = Math.round(floorY - bh - 3);
      c.fillStyle = '#9a86ba';
      c.fillRect(bx, by, bw, bh);
      c.fillStyle = '#d9c48c';
      c.fillRect(bx + Math.floor(bw / 2) - 1, by, 2, bh);
    }

    if (nowMs < bgDoneFlagUntil) {
      const fx = Math.round(dir < 0 ? cx + 20 : cx - 22);
      const fy = Math.round(floorY - 20 + Math.sin(tSec * 9) * 1.5);
      c.fillStyle = '#9aa4b8';
      c.fillRect(fx, fy, 1.5, p * 4.5);
      c.fillStyle = '#5fb896';
      c.fillRect(dir < 0 ? fx + 1.5 : fx - p * 2.5, fy, p * 2.5, p * 1.8);
    }
  };

  const drawTaskChip = (c: CanvasRenderingContext2D, cx: number, headTop: number, nowMs: number) => {
    if (!taskChip || taskChipHidden || obstructed) return;
    c.save();
    c.font = '600 11px system-ui, -apple-system, "PingFang SC", sans-serif';
    const fitKey = `${taskChip.text}|${trackW}`;
    if (fitKey !== chipFitKey) {
      chipFitKey = fitKey;
      const maxW = Math.min(260, Math.max(80, trackW - 40));
      let t = taskChip.text;
      if (c.measureText(t).width > maxW) {
        while (t.length > 1 && c.measureText(`${t}…`).width > maxW) t = t.slice(0, -1);
        t = `${t}…`;
      }
      chipFitText = t;
      chipFitW = Math.ceil(c.measureText(t).width);
    }
    const w = chipFitW + 26;
    const h = 20;
    const appear = isReducedMotion() ? 1 : Math.min(1, (nowMs - chipBornAt) / 200);
    const ease = 1 - Math.pow(1 - appear, 3);
    const x = Math.round(Math.max(4, Math.min(trackW - w - 4, cx - w / 2)));
    const y = Math.round(Math.max(3, headTop - h - 13) + (1 - ease) * 5);
    const tone =
      taskChip.tone === 'ok'
        ? lightMode
          ? '#16a34a'
          : '#4ade80'
        : taskChip.tone === 'fail'
          ? lightMode
            ? '#dc2626'
            : '#f87171'
          : lightMode
            ? '#4f6fd8'
            : '#8aa8ff';
    c.globalAlpha = ease;
    c.fillStyle = lightMode ? 'rgba(255,255,255,0.95)' : 'rgba(18,21,31,0.93)';
    c.beginPath();
    c.roundRect(x, y, w, h, 10);
    c.fill();
    c.globalAlpha = ease * 0.65;
    c.strokeStyle = tone;
    c.lineWidth = 1;
    c.stroke();
    const pulseDot = taskChip.tone === 'work' && !isReducedMotion() ? 0.45 + 0.55 * Math.abs(Math.sin(nowMs / 260)) : 1;
    c.globalAlpha = ease * pulseDot;
    c.fillStyle = tone;
    c.beginPath();
    c.arc(x + 10, y + h / 2, 2.6, 0, Math.PI * 2);
    c.fill();
    c.globalAlpha = ease;
    c.fillStyle = lightMode ? '#1f2430' : '#edf0f7';
    c.textBaseline = 'middle';
    c.fillText(chipFitText, x + 17, y + h / 2 + 0.5);
    if (taskChip.progress !== null) {
      const barW = w - 20;
      c.globalAlpha = ease * 0.22;
      c.fillStyle = tone;
      c.fillRect(x + 10, y + h - 3, barW, 1.5);
      c.globalAlpha = ease;
      c.fillRect(x + 10, y + h - 3, barW * Math.max(0, Math.min(1, taskChip.progress)), 1.5);
    }
    c.restore();
  };

  const drawScene = (nowMs: number) => {
    if (!ctx || disposed) return;
    const tSec = nowMs / 1000;
    ctx.clearRect(0, 0, trackW, PET_CANVAS_H);

    const preset = getPetPresetMeta(config.preset);
    const sprites: readonly [PixelSpriteDef, PixelSpriteDef, PixelSpriteDef] = [
      PET_SPRITES[preset.sprite],
      PET_SPRITES.mini_cat,
      PET_SPRITES.mini_wisp,
    ];
    const baseFloorY = PET_CANVAS_H - PET_FLOOR_OFFSET;
    const contactShadowY = baseFloorY + 3;
    const pixel = 2;
    const count = activeActorCount();
    let leadDrawX = actors[0].x;
    let leadTopY = baseFloorY - 32;

    const resolveActorRenderPose = (a: ActorEntity) => {
      const isDragged = a.behavior === 'dragged';
      const isSpinning = nowMs < a.spinUntil;
      const wiggleX = isDragged ? Math.sin(tSec * 22) * 1.8 : 0;
      const drawX = a.x - a.slideIn + wiggleX;
      const flip = isSpinning
        ? Math.floor(tSec * 12) % 2 === 0
        : a.faceOverride !== null
          ? a.faceOverride < 0
          : a.facing < 0;
      return { isDragged, isSpinning, drawX, flip };
    };

    const workPropDir = getLeadPropDir();
    const hasFrontWorkProp =
      derived.mood === 'tool_read' ||
      derived.mood === 'tool_edit' ||
      derived.mood === 'tool_cmd' ||
      derived.mood === 'tool_web' ||
      derived.mood === 'compacting';
    const resolveLeadHandheldDir = (leadFlip: boolean): 1 | -1 => {
      if (hasFrontWorkProp) return workPropDir === 1 ? -1 : 1;
      return leadFlip ? -1 : 1;
    };

    // Draw paper planes behind actors
    if (planes.length > 0) {
      drawPaperPlanes(ctx, planes, lightMode);
    }

    // Ground light pool under main pet's festival lantern (drawn behind actors on same canvas/frame)
    if (ambientLink?.theme === 'lantern') {
      const lead = actors[0];
      const leadPose = resolveActorRenderPose(lead);
      drawPetLanternGroundGlow(
        ctx,
        leadPose.drawX,
        contactShadowY,
        resolveLeadHandheldDir(leadPose.flip),
        lead.y,
        lightMode
      );
    }

    // Draw order: sidekicks back-to-front, dragged actor always on top
    const order: (0 | 1 | 2)[] = [];
    for (let i = count - 1; i >= 0; i -= 1) {
      if (dragActor !== i) order.push(i as 0 | 1 | 2);
    }
    if (dragActor !== null && dragActor < count) {
      order.push(dragActor);
    }

    for (const id of order) {
      const a = actors[id];
      const sp = sprites[id];
      const isGlobalSleep = derived.mood === 'sleep' && a.behavior !== 'dragged' && a.behavior !== 'tossed';
      const { isDragged, drawX, flip } = resolveActorRenderPose(a);
      const isKnocked = nowMs < a.knockedUntil;
      const isBlinking = nowMs < a.blinkUntil;

      const resolvedExpr: PetActorExpr = isDragged
        ? 'shock'
        : nowMs < a.exprUntil
          ? a.expr
          : a.behavior === 'skit' && a.expr !== 'normal'
            ? a.expr
            : nowMs < a.patUntil || derived.mood === 'celebrate'
              ? 'happy'
              : isGlobalSleep || a.behavior === 'nap'
                ? 'sleep'
                : 'normal';

      // Per-actor gaze: look at dragged buddy, active toy, cursor, or composer below
      let lookX = 0;
      let lookY = 0;
      if (resolvedExpr === 'normal' && !isReducedMotion()) {
        if (dragActor !== null && dragActor !== id) {
          const target = actors[dragActor];
          lookX = Math.abs(target.x - a.x) > 10 ? Math.sign(target.x - a.x) : 0;
          lookY = target.y > 10 ? -1 : 0;
        } else if (fileDragActive) {
          lookX = Math.abs(fileDragX - a.x) > 10 ? Math.sign(fileDragX - a.x) : 0;
          lookY = -1;
        } else if (activeToy) {
          lookX = Math.abs(activeToy.x - a.x) > 8 ? Math.sign(activeToy.x - a.x) : 0;
          lookY = activeToy.y > 14 ? -1 : 0;
        } else if (derived.mood === 'typing') {
          lookX = 0;
          lookY = 1;
        } else if (config.interact && (mouseNear || nowMs < teaseUntilMs)) {
          const dx = mouseLocalX - a.x;
          const dy = mouseLocalY - (baseFloorY - a.y - 16);
          lookX = Math.abs(dx) > 8 ? Math.sign(dx) : 0;
          lookY = Math.abs(dy) > 12 ? Math.sign(dy) : 0;
        } else if (ambientLink?.theme === 'fireflies' && ambientLink.fireflyTarget) {
          const dx = ambientLink.fireflyTarget.x - a.x;
          const dy = baseFloorY - ambientLink.fireflyTarget.y - (baseFloorY - a.y - 16);
          lookX = Math.abs(dx) > 12 ? Math.sign(dx) : 0;
          lookY = Math.abs(dy) > 14 ? Math.sign(dy) : 0;
        } else if (ambientLink?.theme === 'bubbles' && ambientLink.bubbleTarget) {
          const dx = ambientLink.bubbleTarget.x - a.x;
          const dy = baseFloorY - ambientLink.bubbleTarget.y - (baseFloorY - a.y - 16);
          lookX = Math.abs(dx) > 10 ? Math.sign(dx) : 0;
          lookY = Math.abs(dy) > 12 ? Math.sign(dy) : -1;
        }
      }

      const movingFast =
        Math.abs(a.vx) > 20 ||
        a.behavior === 'chase_ball' ||
        a.behavior === 'chase_food' ||
        a.behavior === 'chase_mouse' ||
        a.behavior === 'chase_ambient';
      const animHz = isDragged
        ? 9.5
        : movingFast
          ? 7.2
          : skitActive || a.behavior === 'work'
            ? derived.overclock
              ? 6.8
              : 5.2
            : Math.abs(a.vx) > 2
              ? 5.4
              : 1.75;
      const frameIdx = isReducedMotion()
        ? 0
        : Math.floor((tSec + a.animPhase) * animHz) % sp.frames.length;

      const sitPose =
        !isDragged &&
        a.y <= 0.5 &&
        Math.abs(a.vx) <= 2 &&
        (a.behavior === 'sit' ||
          (a.behavior === 'social' &&
            (a.socialKind === 'cuddle_nap' || (a.socialKind === 'rain_huddle' && a.socialPhase > 0))));
      const strideHop =
        !isReducedMotion() && !isDragged && a.y <= 0.1 && Math.abs(a.vx) > 8 && frameIdx % 2 === 1
          ? -1
          : 0;
      const breathe =
        isReducedMotion() || resolvedExpr === 'sleep' || isDragged || a.y > 0.5 || strideHop !== 0
          ? 0
          : derived.mood === 'streaming' || derived.mood === 'celebrate'
            ? Math.round(Math.abs(Math.sin((tSec + a.animPhase) * (derived.overclock ? 8.5 : 5.5))) * -2)
            : Math.round(Math.sin((tSec + a.animPhase) * 2.3) * 0.55);

      const drawY = baseFloorY - a.y + breathe + strideHop;

      const box = drawSprite(ctx, sp, lightMode, drawX, drawY, pixel, frameIdx, {
        flipX: flip,
        scaleX: 1 + a.squash * 0.26,
        scaleY: 1 - a.squash * 0.26,
        blink: isBlinking && resolvedExpr === 'normal',
        expr: resolvedExpr,
        sitPose,
        dizzy: (derived.mood === 'error' && id === 0 && !skitActive) || isKnocked,
        hatless: a.hatless,
        overclock: derived.overclock && id === 0,
        alert:
          (nowMs < slashAlertUntil && id === 0) ||
          a.behavior === 'chase_mouse' ||
          a.behavior === 'chase_ambient' ||
          fileDragActive,
        lookX,
        lookY,
        shadowY: contactShadowY,
        liftAmount: a.y,
      });
      if (id === 0) {
        leadDrawX = drawX;
        leadTopY = box.topY;
      }

      const activeProp = nowMs < a.propUntil ? a.prop : a.behavior === 'skit' ? a.prop : null;
      if (activeProp) {
        drawActorProp(ctx, activeProp, drawX, box.topY, drawY, flip ? -1 : 1, tSec, lightMode);
      } else if (id > 0 && derived.parallelTaskCount >= id && derived.mood !== 'sleep') {
        ctx.fillStyle = id === 1 ? '#7c96d6' : '#5fb896';
        ctx.globalAlpha = 0.55 + (isReducedMotion() ? 0.15 : Math.sin(tSec * 4 + id) * 0.25);
        ctx.fillRect(Math.round(drawX - 1), Math.round(box.topY - 6), 2, 2);
        ctx.globalAlpha = 1;
      }

      if (id === 0) {
        drawMoodProps(ctx, drawX, box.topY, drawY, isReducedMotion() ? 0 : tSec, nowMs, workPropDir);
      }

      if (ambientLink?.theme) {
        drawAmbientActorProps(
          ctx,
          id,
          drawX,
          box.topY,
          drawY,
          flip ? -1 : 1,
          isReducedMotion() ? 0 : tSec,
          nowMs,
          lightMode,
          ambientLink,
          derived.nightCoffee,
          derived.mood === 'idle',
          id === 0 ? resolveLeadHandheldDir(flip) : flip ? -1 : 1
        );
      }
    }

    // Active toy (yarn ball / dried fish / iced coffee)
    if (activeToy) {
      drawToy(ctx, activeToy, baseFloorY, nowMs, lightMode);
    }

    // Parabolic flying pixel props (tossed pots, hats, snowballs, code blocks)
    if (flyingProps.length > 0) {
      drawFlyingProps(ctx, flyingProps, lightMode);
    }

    // Crisp pure-pixel particles
    for (const pt of particles) {
      const alpha = Math.max(0, (1 - pt.life / pt.maxLife) * 0.95);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = pt.color;
      const px = Math.round(pt.x);
      const py = Math.round(pt.y);
      const big = pt.size > 2;
      if (pt.kind === 'heart') {
        if (big) {
          ctx.fillRect(px - 4, py - 2, 3, 2);
          ctx.fillRect(px + 1, py - 2, 3, 2);
          ctx.fillRect(px - 4, py, 8, 2);
          ctx.fillRect(px - 2, py + 2, 4, 2);
          ctx.fillRect(px - 1, py + 4, 2, 1);
        } else {
          ctx.fillRect(px - 3, py - 2, 2, 2);
          ctx.fillRect(px + 1, py - 2, 2, 2);
          ctx.fillRect(px - 3, py, 6, 2);
          ctx.fillRect(px - 1, py + 2, 2, 2);
        }
      } else if (pt.kind === 'star') {
        if (big) {
          ctx.fillRect(px - 1, py - 4, 2, 8);
          ctx.fillRect(px - 4, py - 1, 8, 2);
          ctx.fillRect(px - 2, py - 2, 4, 4);
          ctx.fillStyle = '#fffbeb';
          ctx.fillRect(px - 1, py - 1, 2, 2);
        } else {
          ctx.fillRect(px, py - 2, 2, 6);
          ctx.fillRect(px - 2, py, 6, 2);
        }
      } else if (pt.kind === 'sweat') {
        ctx.fillRect(px, py - 2, 2, 2);
        ctx.fillRect(px - 1, py, 4, 2);
        ctx.fillRect(px, py + 2, 2, 2);
      } else if (pt.kind === 'zzz') {
        // Pure-pixel Z glyph (no blurry fillText)
        const big = pt.life > 0.65;
        if (big) {
          ctx.fillRect(px, py, 6, 2);
          ctx.fillRect(px + 2, py + 2, 2, 2);
          ctx.fillRect(px, py + 4, 6, 2);
        } else {
          ctx.fillRect(px, py, 4, 1);
          ctx.fillRect(px + 2, py + 1, 1, 1);
          ctx.fillRect(px + 1, py + 2, 1, 1);
          ctx.fillRect(px, py + 3, 4, 1);
        }
      } else if (pt.kind === 'code') {
        // Crisp pixel <> chevron
        ctx.fillRect(px - 2, py, 2, 2);
        ctx.fillRect(px, py - 2, 2, 2);
        ctx.fillRect(px, py + 2, 2, 2);
        ctx.fillRect(px + 4, py - 2, 2, 2);
        ctx.fillRect(px + 6, py, 2, 2);
        ctx.fillRect(px + 4, py + 2, 2, 2);
      } else if (pt.kind === 'note') {
        // Crisp pixel eighth-note
        ctx.fillRect(px, py + 2, 3, 2);
        ctx.fillRect(px + 2, py - 3, 2, 6);
        ctx.fillRect(px + 4, py - 3, 2, 2);
      } else if (pt.kind === 'snow') {
        ctx.fillRect(px, py - 2, 2, 6);
        ctx.fillRect(px - 2, py, 6, 2);
      } else if (pt.kind === 'dust') {
        const shrink = pt.life > pt.maxLife * 0.55 ? 2 : 3;
        ctx.fillRect(px - 1, py - 1, shrink, shrink);
      } else {
        ctx.fillRect(px, py, pt.size, pt.size);
      }
    }
    ctx.globalAlpha = 1;
    drawTaskChip(ctx, leadDrawX, leadTopY, nowMs);
  };

  const updatePhysics = (dt: number, nowMs: number) => {
    const count = activeActorCount();
    const { minX, maxX } = getPlayBounds();

    // Sidekick smooth slide-in when squad grows
    if (derived.sidekickCount > prevSidekicks) {
      for (let i = prevSidekicks; i < derived.sidekickCount && i < 2; i += 1) {
        actors[i + 1].slideIn = 18;
      }
    }
    prevSidekicks = derived.sidekickCount;

    // 1. Update toys & chasing
    if (activeToy) {
      updateToyAndChasers(dt, nowMs);
    }

    // 2. Update AI work choreography when active
    const working = isWorkMood();
    if (working && !skitActive && !activeToy) {
      updateWorkChoreography(dt, nowMs);
    }

    // 3. Autonomous idle micro-social scheduler (5-9.5s, physical-first silent interactions)
    if (
      derived.mood === 'idle' &&
      !skitActive &&
      !activeToy &&
      dragActor === null &&
      !obstructed &&
      nowMs >= teaseUntilMs &&
      count >= 2 &&
      nowMs >= nextSocialAtMs
    ) {
      nextSocialAtMs = nowMs + 5_200 + Math.random() * 4_300;
      triggerMicroSocial(nowMs);
    }

    // 3a. Curious approach: an idle pet strolls over to a cursor resting just above the composer
    if (
      config.interact &&
      derived.mood === 'idle' &&
      !skitActive &&
      !activeToy &&
      dragActor === null &&
      !obstructed &&
      nowMs >= teaseUntilMs &&
      pointerDwellSince > 0 &&
      nowMs - pointerDwellSince > 650 &&
      nowMs >= approachReadyAt &&
      Math.abs(mouseLocalX - lastApproachX) > 36 &&
      !isReducedMotion()
    ) {
      approachReadyAt = nowMs + 1_400;
      lastApproachX = mouseLocalX;
      let walker: ActorEntity | null = null;
      let bestDist = 280;
      for (let i = 0; i < count; i += 1) {
        const a = actors[i];
        if (a.behavior !== 'stand' && a.behavior !== 'sit' && a.behavior !== 'wander') continue;
        const d = Math.abs(a.x - mouseLocalX);
        if (d < bestDist) {
          bestDist = d;
          walker = a;
        }
      }
      if (walker && bestDist > 26) {
        walker.targetX = Math.max(minX, Math.min(maxX, mouseLocalX + (walker.x < mouseLocalX ? -22 : 22)));
        walker.behavior = 'wander';
        walker.behaviorUntil = nowMs + 3_000;
        wakeActive(3_200);
      }
    }

    // 3b. Active ambient interaction: idle tuxedo cat (or lead in solo) chases & pounces fireflies/bubbles!
    if (
      derived.mood === 'idle' &&
      !skitActive &&
      !activeToy &&
      dragActor === null &&
      !obstructed &&
      nowMs >= teaseUntilMs &&
      nowMs >= nextAmbientChaseAtMs &&
      !isReducedMotion()
    ) {
      const target =
        ambientLink?.theme === 'fireflies'
          ? ambientLink.fireflyTarget
          : ambientLink?.theme === 'bubbles'
            ? ambientLink.bubbleTarget ?? null
            : null;
      if (target && target.y <= 54) {
        const hunter = actors[count >= 2 ? 1 : 0];
        if (hunter.behavior === 'stand' || hunter.behavior === 'sit' || hunter.behavior === 'wander') {
          const clampedX = Math.max(minX, Math.min(maxX, target.x));
          if (Math.abs(clampedX - target.x) < 42) {
            hunter.behavior = 'chase_ambient';
            hunter.targetX = clampedX;
            hunter.behaviorUntil = nowMs + 2_200;
            nextAmbientChaseAtMs = nowMs + 5_500 + Math.random() * 4_000;
            wakeActive(2_400);
          }
        }
      }
    }

    // 3c. Ambient theme periodic subtle sensory delight (e.g., snow shake-off or cozy coffee steam)
    if (
      derived.mood === 'idle' &&
      !skitActive &&
      !isReducedMotion() &&
      nowMs - lastLeadThemeSparkAt > 7_500
    ) {
      if (ambientLink?.theme === 'winter' && Math.random() < dt * 0.25) {
        lastLeadThemeSparkAt = nowMs;
        const a = actors[Math.floor(Math.random() * count)];
        if (a.y <= 0.1 && a.behavior !== 'dragged') {
          triggerActorSquash(a, 0.22);
          spawnParticles('snow', 3, a.x, PET_CANVAS_H - 30);
        }
      } else if (ambientLink?.theme === 'coffee' && Math.random() < dt * 0.22) {
        lastLeadThemeSparkAt = nowMs;
        spawnParticles('note', 1, actors[0].x, PET_CANVAS_H - 42);
      }
    }

    // 4. Per-actor independent blink, gravity, toss collision, tease, and autonomous wander
    for (let i = 0; i < count; i += 1) {
      const a = actors[i];
      a.slideIn = a.slideIn > 0.2 ? Math.max(0, a.slideIn - 80 * dt) : 0;

      // Independent randomized blink
      if (nowMs >= a.nextBlinkAt) {
        a.blinkUntil = nowMs + 150;
        a.nextBlinkAt = nowMs + 2_500 + Math.random() * 3_100;
      }

      // Spring squash recovery
      a.squashV += (-150 * a.squash - 12 * a.squashV) * dt;
      a.squash += a.squashV * dt;

      if (a.behavior === 'dragged') {
        if (dragActor === i) continue;
        a.behavior = 'tossed';
      }

      // Gravity & vertical bounce for all non-dragged actors
      if (a.y > 0 || a.vy !== 0) {
        const wasFallingFast = a.vy < -110;
        a.vy -= 760 * dt;
        a.y += a.vy * dt;
        if (a.y <= 0) {
          a.y = 0;
          if (Math.abs(a.vy) > 90) {
            a.vy = -a.vy * 0.34;
            triggerActorSquash(a, 0.22);
            if (wasFallingFast) {
              spawnParticles(ambientLink?.theme === 'winter' ? 'snow' : 'dust', 2, a.x, PET_CANVAS_H - 15);
            }
          } else {
            a.vy = 0;
            if (a.behavior === 'tossed') {
              triggerActorSquash(a, 0.12);
              spawnParticles('dust', 2, a.x, PET_CANVAS_H - 15);
            }
          }
        }
      }

      // Subtle sprint & sharp-turn footstep dust puffs
      if (
        a.y <= 0.1 &&
        Math.abs(a.vx) > 58 &&
        nowMs - a.lastDustAt > 260 &&
        a.behavior !== 'tossed'
      ) {
        a.lastDustAt = nowMs;
        spawnParticles(
          ambientLink?.theme === 'winter' ? 'snow' : 'dust',
          1,
          a.x - a.facing * 8,
          PET_CANVAS_H - 15
        );
      }
      if (a.facing !== a.prevFacing && Math.abs(a.vx) > 36 && a.y <= 0.1 && nowMs - a.lastDustAt > 180) {
        a.lastDustAt = nowMs;
        spawnParticles('dust', 2, a.x, PET_CANVAS_H - 15);
      }
      a.prevFacing = a.facing;

      if (a.behavior === 'tossed') {
        a.x += a.vx * dt;
        if (a.x < 24) {
          a.x = 24;
          a.vx = Math.abs(a.vx) * 0.58;
          triggerActorSquash(a, 0.18);
        } else if (a.x > trackW - 24) {
          a.x = trackW - 24;
          a.vx = -Math.abs(a.vx) * 0.58;
          triggerActorSquash(a, 0.18);
        }
        if (a.y <= 0.1) {
          a.vx *= Math.exp(-5.0 * dt);
        }
        if (Math.abs(a.vx) > 15) {
          a.facing = a.vx >= 0 ? 1 : -1;
        }

        // Elastic buddy collision!
        if (Math.abs(a.vx) > 70 || a.vy < -140) {
          for (let j = 0; j < count; j += 1) {
            if (j === i) continue;
            const other = actors[j];
            if (other.behavior === 'dragged') continue;
            if (Math.abs(other.x - a.x) < 24 && Math.abs(other.y - a.y) < 22 && nowMs >= other.knockedUntil) {
              const pushDir = a.vx !== 0 ? Math.sign(a.vx) : other.x >= a.x ? 1 : -1;
              other.behavior = 'tossed';
              other.vx = pushDir * Math.max(115, Math.abs(a.vx) * 0.65);
              other.vy = 125;
              other.y = Math.max(other.y, 2);
              other.expr = 'shock';
              other.exprUntil = nowMs + 1_300;
              other.prop = 'sweat';
              other.propUntil = nowMs + 1_300;
              other.knockedUntil = nowMs + 950;
              other.revengeTarget = a.id;
              other.revengeAtMs = nowMs + 950;
              triggerActorSquash(other, 0.25);

              a.vx = -pushDir * Math.max(45, Math.abs(a.vx) * 0.32);
              a.vy = Math.max(a.vy, 80);
              spawnParticles('star', 4, (a.x + other.x) * 0.5, PET_CANVAS_H - 34);
              emitPulse(1, (a.x + other.x) * 0.5);
              onEvent?.({ type: 'toss_hit', victim: other.id });
              break;
            }
          }
        }

        if (a.y <= 0.1 && Math.abs(a.vx) < 12) {
          a.vx = 0;
          a.behavior = 'stand';
          a.behaviorUntil = nowMs + 1_400 + Math.random() * 1_600;
          if (a.id === 0 && reanchorWorkOnLeadLand) {
            reanchorWorkOnLeadLand = false;
            if (isWorkMood()) {
              anchorLeadWorkHere();
            }
          }
        }
        continue;
      }

      // Skit target steering
      if (a.behavior === 'skit') {
        const dx = a.targetX - a.x;
        if (Math.abs(dx) > 1.5) {
          const spd = 92;
          const step = Math.sign(dx) * Math.min(Math.abs(dx), spd * dt);
          a.x += step;
          a.vx = step / Math.max(0.001, dt);
        } else {
          a.vx = 0;
        }
        continue;
      }

      if (a.behavior === 'work' || a.behavior === 'chase_ball' || a.behavior === 'chase_food') {
        if (!working && a.behavior === 'work') {
          a.behavior = 'stand';
          a.faceOverride = null;
          a.behaviorUntil = nowMs + 1_200 + Math.random() * 1_500;
        }
        continue;
      }

      // File drag-over anticipation: squad runs under the dragged file and looks up excitedly!
      if (fileDragActive && !skitActive) {
        const offset = i === 0 ? 0 : i === 1 ? -32 : 32;
        const target = Math.max(28, Math.min(trackW - 28, fileDragX + offset));
        const dx = target - a.x;
        if (Math.abs(dx) > 4) {
          const spd = PET_ACTOR_PROFILES[a.id].chaseSpeed;
          const step = Math.sign(dx) * Math.min(Math.abs(dx), spd * dt);
          a.x += step;
          a.vx = step / Math.max(0.001, dt);
          a.facing = dx >= 0 ? 1 : -1;
        } else {
          a.vx = 0;
          a.facing = fileDragX >= a.x ? 1 : -1;
        }
        continue;
      }

      // Cursor cat-wand teasing (mainly cat + nearby penguin/lead)
      if (
        config.interact &&
        derived.mood === 'idle' &&
        !skitActive &&
        !activeToy &&
        nowMs < teaseUntilMs &&
        (a.id === 1 || Math.abs(mouseLocalX - a.x) < 150)
      ) {
        a.behavior = 'chase_mouse';
        const target = Math.max(28, Math.min(trackW - 28, mouseLocalX));
        const dx = target - a.x;
        if (Math.abs(dx) > 12) {
          const spd = PET_ACTOR_PROFILES[a.id].chaseSpeed;
          const step = Math.sign(dx) * Math.min(Math.abs(dx), spd * dt);
          a.x += step;
          a.vx = step / Math.max(0.001, dt);
          a.facing = dx >= 0 ? 1 : -1;
        } else {
          a.vx = 0;
          if (a.y <= 0.1 && nowMs >= teasePounceCooldown) {
            teasePounceCooldown = nowMs + 750;
            a.vy = 135;
            a.y = 1;
            a.expr = 'happy';
            a.exprUntil = nowMs + 800;
            spawnParticles('star', 2, a.x, PET_CANVAS_H - 42);
            if (Math.random() < 0.4) {
              onEvent?.({ type: 'tease_pounce', actor: a.id });
            }
          }
        }
        continue;
      } else if (a.behavior === 'chase_mouse') {
        a.behavior = 'stand';
        a.behaviorUntil = nowMs + 1_200;
        a.vx = 0;
      }

      if (a.behavior === 'social') {
        updateSocialBehavior(a, dt, nowMs);
        continue;
      }

      // Playful revenge charge after being hit by a tossed teammate
      if (a.revengeTarget !== null && !skitActive && !activeToy && dragActor === null && !working) {
        const target = actors[a.revengeTarget];
        if (!target || target.id >= count || target.behavior === 'dragged' || nowMs > a.revengeAtMs + 4_500) {
          a.revengeTarget = null;
          if (a.behavior === 'revenge') {
            a.behavior = 'stand';
            a.behaviorUntil = nowMs + 1_400;
          }
        } else if (nowMs >= a.revengeAtMs) {
          a.behavior = 'revenge';
          a.expr = 'angry';
          a.exprUntil = nowMs + 600;
          a.prop = 'anger';
          a.propUntil = nowMs + 600;
          const dx = target.x - a.x;
          if (Math.abs(dx) > 22) {
            const spd = PET_ACTOR_PROFILES[a.id].chaseSpeed * 1.15;
            const step = Math.sign(dx) * Math.min(Math.abs(dx), spd * dt);
            a.x += step;
            a.vx = step / Math.max(0.001, dt);
            a.facing = dx >= 0 ? 1 : -1;
            continue;
          }
          // Contact! Give a comedic payback boink!
          const hitDir: 1 | -1 = dx >= 0 ? 1 : -1;
          a.vx = 0;
          a.revengeTarget = null;
          a.behavior = 'stand';
          a.behaviorUntil = nowMs + 1_800;
          a.expr = 'smug';
          a.exprUntil = nowMs + 1_600;
          a.prop = 'anger';
          a.propUntil = nowMs + 1_100;
          a.vy = 85;
          a.y = Math.max(a.y, 1);

          target.vy = 120;
          target.y = Math.max(target.y, 2);
          target.x = Math.max(28, Math.min(trackW - 28, target.x + hitDir * 14));
          target.expr = 'shock';
          target.exprUntil = nowMs + 1_600;
          target.prop = 'sweat';
          target.propUntil = nowMs + 1_600;
          triggerActorSquash(target, 0.24);
          spawnParticles('star', 4, (a.x + target.x) * 0.5, PET_CANVAS_H - 36);
          onEvent?.({ type: 'toss_revenge', victim: a.id, attacker: target.id });
          continue;
        }
      }

      // Global sleep or typing overrides idle wandering
      if (derived.mood === 'sleep' || derived.mood === 'typing') {
        a.vx = 0;
        a.behavior = derived.mood === 'sleep' ? 'nap' : 'stand';
        continue;
      }

      if (a.behavior === 'chase_ambient') {
        const liveTarget =
          ambientLink?.theme === 'fireflies'
            ? ambientLink.fireflyTarget
            : ambientLink?.theme === 'bubbles'
              ? ambientLink.bubbleTarget ?? null
              : null;
        if (liveTarget) {
          a.targetX = Math.max(minX, Math.min(maxX, liveTarget.x));
        }
        const dx = a.targetX - a.x;
        if (nowMs >= a.behaviorUntil || !liveTarget) {
          a.vx = 0;
          a.behavior = 'stand';
          a.behaviorUntil = nowMs + 1_400 + Math.random() * 1_800;
        } else if (Math.abs(dx) > 10) {
          const spd = PET_ACTOR_PROFILES[a.id].chaseSpeed * 0.92;
          const step = Math.sign(dx) * Math.min(Math.abs(dx), spd * dt);
          a.x += step;
          a.vx = step / Math.max(0.001, dt);
          a.facing = dx >= 0 ? 1 : -1;
        } else {
          a.vx = 0;
          if (a.y <= 0.1) {
            a.vy = 155;
            a.y = 1;
            a.expr = 'happy';
            a.exprUntil = nowMs + 900;
            triggerActorSquash(a, -0.22);
            spawnParticles(ambientLink?.theme === 'bubbles' ? 'spark' : 'star', 3, a.x, PET_CANVAS_H - 42);
            a.behavior = 'stand';
            a.behaviorUntil = nowMs + 1_600;
          }
        }
        continue;
      }

      // Individual autonomous idle life: stand / sit / wander / sleepy penguin nap
      if (a.behavior === 'wander') {
        const dx = a.targetX - a.x;
        if (Math.abs(dx) <= 2.5 || nowMs >= a.behaviorUntil) {
          a.vx = 0;
          a.behavior = Math.random() < 0.38 ? 'sit' : 'stand';
          a.behaviorUntil = nowMs + 2_200 + Math.random() * 2_800;
        } else {
          const spd = PET_ACTOR_PROFILES[a.id].walkSpeed;
          const step = Math.sign(dx) * Math.min(Math.abs(dx), spd * dt);
          a.x += step;
          a.vx = step / Math.max(0.001, dt);
          a.facing = dx >= 0 ? 1 : -1;
        }
      } else if (a.behavior === 'nap') {
        a.vx = 0;
        if (Math.random() < dt * 0.45) {
          spawnParticles('zzz', 1, a.x + 8, PET_CANVAS_H - 36);
        }
        if (nowMs >= a.behaviorUntil) {
          a.behavior = 'sit';
          a.behaviorUntil = nowMs + 1_400 + Math.random() * 1_600;
          triggerActorSquash(a, -0.14);
        }
      } else if (a.behavior === 'sit') {
        a.vx = 0;
        if (nowMs >= a.behaviorUntil && !isReducedMotion()) {
          const roll = Math.random();
          if (roll < 0.3) {
            a.facing = a.facing === 1 ? -1 : 1;
            a.behaviorUntil = nowMs + 1_800 + Math.random() * 2_000;
          } else {
            a.behavior = 'stand';
            a.behaviorUntil = nowMs + 1_100 + Math.random() * 1_400;
            triggerActorSquash(a, -0.1);
          }
        }
      } else {
        a.vx = 0;
        if (nowMs >= a.behaviorUntil && !isReducedMotion()) {
          const roll = Math.random();
          const profile = PET_ACTOR_PROFILES[a.id];
          if (roll < profile.napBias * 0.45) {
            a.behavior = 'nap';
            a.behaviorUntil = nowMs + 4_500 + Math.random() * 3_500;
          } else if (roll < profile.napBias * 0.45 + 0.24) {
            // Cozy awake sitting/loafing posture
            a.behavior = 'sit';
            a.behaviorUntil = nowMs + 3_000 + Math.random() * 2_800;
            triggerActorSquash(a, 0.1);
          } else if (roll < 0.88) {
            // Pick a fresh wander spot that doesn't overlap teammates
            let candidate = minX + Math.random() * Math.max(12, maxX - minX);
            for (let tries = 0; tries < 4; tries += 1) {
              const tooClose = actors
                .slice(0, count)
                .some((o) => o.id !== a.id && Math.abs(o.x - candidate) < 34);
              if (!tooClose) break;
              candidate = minX + Math.random() * Math.max(12, maxX - minX);
            }
            a.targetX = candidate;
            a.behavior = 'wander';
            a.behaviorUntil = nowMs + 6_000;
          } else {
            // Curious look-around in place
            a.facing = a.facing === 1 ? -1 : 1;
            a.behaviorUntil = nowMs + 1_800 + Math.random() * 2_000;
          }
        }
      }
    }

    // 4b. Parabolic flying pixel props integration & landing impacts
    for (let i = flyingProps.length - 1; i >= 0; i -= 1) {
      const fp = flyingProps[i];
      fp.t += dt;
      const u = Math.min(1, fp.t / fp.dur);
      fp.x = fp.fromX + (fp.toX - fp.fromX) * u;
      fp.y = fp.fromY + (fp.toY - fp.fromY) * u - Math.sin(u * Math.PI) * fp.peakY;
      if (u >= 1) {
        flyingProps.splice(i, 1);
        const hitActor = fp.targetActor !== undefined ? actors[fp.targetActor] : null;
        if (fp.onLand === 'snow') {
          spawnParticles('snow', 5, fp.toX, fp.toY);
          if (hitActor) {
            hitActor.expr = 'shock';
            hitActor.exprUntil = nowMs + 1_100;
            hitActor.vy = Math.max(hitActor.vy, 95);
            hitActor.y = Math.max(hitActor.y, 1);
            triggerActorSquash(hitActor, 0.24);
          }
        } else if (fp.onLand === 'bonk') {
          spawnParticles('star', 3, fp.toX, fp.toY);
          if (hitActor) {
            hitActor.expr = 'shock';
            hitActor.exprUntil = nowMs + 950;
            hitActor.vy = Math.max(hitActor.vy, 90);
            hitActor.y = Math.max(hitActor.y, 1);
            triggerActorSquash(hitActor, 0.22);
          }
        } else if (fp.onLand === 'spark') {
          spawnParticles(fp.kind === 'code_block' ? 'code' : 'spark', 2, fp.toX, fp.toY);
          if (hitActor) triggerActorSquash(hitActor, 0.12);
        }
      }
    }

    // 5. Paper planes flight
    for (let i = planes.length - 1; i >= 0; i -= 1) {
      const pl = planes[i];
      pl.life += dt;
      if (pl.life >= pl.maxLife) {
        planes.splice(i, 1);
        continue;
      }
      pl.x += pl.vx * dt;
      pl.y += pl.vy * dt;
      pl.vy -= 42 * dt; // Gentle swoop upward
      pl.trail.push({ x: pl.x + (pl.vx >= 0 ? -5 : 5), y: pl.y + 1 });
      if (pl.trail.length > 10) pl.trail.shift();
    }

    // 6. Passive ambient mood particles
    if (!isReducedMotion()) {
      const leadX = actors[0].x;
      const propDir = getLeadPropDir();
      if (derived.mood === 'streaming' && Math.random() < dt * (derived.overclock ? 3.2 : 1.7)) {
        spawnParticles('spark', 1, leadX, PET_CANVAS_H - 38);
      } else if (derived.mood === 'tool_edit' && Math.random() < dt * 2.4) {
        spawnParticles('code', 1, leadX + propDir * 20, PET_CANVAS_H - 22);
      } else if (derived.mood === 'compacting' && Math.random() < dt * 2.4) {
        spawnParticles('star', 1, leadX + propDir * 22, PET_CANVAS_H - 22);
      }
    }

    // 7. Particle integration
    for (let i = particles.length - 1; i >= 0; i -= 1) {
      const pt = particles[i];
      pt.life += dt;
      if (pt.life >= pt.maxLife) {
        particles.splice(i, 1);
        continue;
      }
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      if (pt.kind === 'burst' || pt.kind === 'sweat' || pt.kind === 'crumb' || pt.kind === 'snow') {
        pt.vy += (pt.kind === 'snow' ? 35 : 75) * dt;
      }
    }

    syncHitboxes();
  };

  const resolveFrameInterval = (): { highPhysics: boolean; frameInterval: number } => {
    const highPhysics =
      dragActor !== null ||
      activeToy !== null ||
      planes.length > 0 ||
      flyingProps.length > 0 ||
      actors.some(
        (a) =>
          a.behavior === 'tossed' ||
          a.behavior === 'chase_mouse' ||
          a.behavior === 'chase_ambient' ||
          a.y > 0.5 ||
          Math.abs(a.squash) > 0.025
      );
    const activeMotion =
      skitActive ||
      actors.some(
        (a) =>
          Math.abs(a.vx) > 2 ||
          a.behavior === 'work' ||
          a.behavior === 'social' ||
          a.behavior === 'revenge'
      );
    const frameInterval = highPhysics ? 24 : activeMotion ? 32 : 68;
    return { highPhysics, frameInterval };
  };

  const loop = (nowMs: number) => {
    rafId = null;
    if (disposed || !config.enabled || !visible || document.hidden) {
      return;
    }

    const { highPhysics, frameInterval } = resolveFrameInterval();
    const sinceDraw = lastDrawMs > 0 ? nowMs - lastDrawMs : frameInterval;

    // Allow one 120Hz VSync frame tolerance so paceTimer wakeups draw on their first rAF instead of spinning an extra empty frame.
    if (sinceDraw + 10 >= frameInterval) {
      const maxDt = highPhysics ? 0.05 : 0.1;
      const dt = Math.min(maxDt, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
      lastFrameMs = nowMs;
      lastDrawMs = nowMs;
      updatePhysics(dt, nowMs);
      drawScene(nowMs);
    }

    if (needsContinuousLoop(nowMs)) {
      const remainingMs =
        lastDrawMs > 0 ? Math.max(0, frameInterval - (nowMs - lastDrawMs)) : frameInterval;
      const usePaceTimer =
        typeof window.setTimeout === 'function' &&
        (highPhysics ? remainingMs >= 20 : remainingMs >= 8);
      if (usePaceTimer) {
        if (paceTimer === null) {
          paceTimer = window.setTimeout(() => {
            paceTimer = null;
            if (disposed || !config.enabled || !visible || document.hidden || rafId !== null) return;
            rafId = window.requestAnimationFrame(loop);
          }, Math.max(10, highPhysics ? remainingMs - 4 : remainingMs));
        }
      } else {
        rafId = window.requestAnimationFrame(loop);
      }
    } else {
      scheduleNextWake();
    }
  };

  const wakeActive = (durationMs = 1_500) => {
    if (disposed || !config.enabled) return;
    if (isReducedMotion()) {
      resizeCanvas();
      syncHitboxes();
      drawScene(performance.now());
      return;
    }
    const now = performance.now();
    activeUntilMs = Math.max(activeUntilMs, now + durationMs);
    if (wakeTimer !== null) {
      window.clearTimeout(wakeTimer);
      wakeTimer = null;
    }
    const { highPhysics, frameInterval } = resolveFrameInterval();
    // Keep the existing paceTimer intact if we are still within its throttle window during normal motion.
    if (
      paceTimer !== null &&
      !highPhysics &&
      lastDrawMs > 0 &&
      now - lastDrawMs + 10 < frameInterval
    ) {
      return;
    }
    if (paceTimer !== null) {
      window.clearTimeout(paceTimer);
      paceTimer = null;
    }
    if (rafId === null && visible && !document.hidden) {
      lastFrameMs = now;
      rafId = window.requestAnimationFrame(loop);
    }
  };

  resizeCanvas(true);
  applyVisualVars();
  drawScene(performance.now());
  wakeActive(1_600);

  return {
    setConfig(next: PetConfig) {
      const prevMotion = config.motion;
      config = { ...next };
      applyVisualVars();
      if (config.motion === 'dock' && prevMotion !== 'dock') {
        const { minX, maxX } = getPlayBounds();
        for (const a of actors) {
          if (a.x < minX) {
            a.targetX = minX + Math.random() * Math.max(20, maxX - minX);
            a.behavior = 'wander';
            a.behaviorUntil = performance.now() + 5_000;
          }
        }
        if (workFormation && workFormation.anchorX < minX) {
          workFormation = {
            anchorX: clampPetWorkAnchor(Math.max(minX, trackW - 60), -1, activeActorCount(), trackW),
            dir: -1,
          };
        }
      } else if (workFormation) {
        workFormation = {
          anchorX: clampPetWorkAnchor(
            workFormation.anchorX,
            workFormation.dir,
            activeActorCount(),
            trackW
          ),
          dir: workFormation.dir,
        };
      }
      if (!config.enabled) {
        releaseDraggedActor(true);
        stopSkit();
        activeToy = null;
        stopLoops();
        return;
      }
      if (!config.interact || (dragActor !== null && dragActor >= activeActorCount())) {
        releaseDraggedActor();
      }
      drawScene(performance.now());
      wakeActive(1_600);
    },

    setThemeMode(mode: 'light' | 'dark') {
      const nextLight = mode === 'light';
      if (nextLight === lightMode) return;
      lightMode = nextLight;
      drawScene(performance.now());
    },

    setDerivedState(next: PetDerivedState, tps: number | null) {
      const prevMood = derived.mood;
      const wasWorking = isWorkMood(prevMood);
      derived = { ...next };
      latestTps = tps;
      const nowWorking = isWorkMood(derived.mood);
      if (!nowWorking) {
        workFormation = null;
        reanchorWorkOnLeadLand = false;
      } else if (!wasWorking || !workFormation) {
        workFormation = null;
        if (!activeToy) {
          ensureWorkFormation();
        }
      } else {
        workFormation = {
          anchorX: clampPetWorkAnchor(
            workFormation.anchorX,
            workFormation.dir,
            activeActorCount(),
            trackW
          ),
          dir: workFormation.dir,
        };
      }
      if (derived.mood !== 'idle' && skitActive) {
        stopSkit();
      }
      applyVisualVars();

      if (prevMood !== derived.mood) {
        const count = activeActorCount();
        const propDir = getLeadPropDir();
        if (prevMood === 'thinking' && derived.mood === 'streaming') {
          lightbulbUntil = performance.now() + 1_300;
          spawnParticles('star', 4, actors[0].x, PET_CANVAS_H - 44);
          triggerActorSquash(actors[0], -0.2);
        } else if (derived.mood === 'celebrate') {
          for (let i = 0; i < count; i += 1) {
            actors[i].vy = 165 + i * 16;
            actors[i].y = 1;
            triggerActorSquash(actors[i], -0.26);
          }
          spawnParticles('burst', 14, actors[0].x, PET_CANVAS_H - 42);
          spawnParticles('star', 2, actors[0].x, PET_CANVAS_H - 52, true);
        } else if (derived.mood === 'compacting') {
          triggerActorSquash(actors[0], 0.24);
          spawnParticles('star', 3, actors[0].x + propDir * 18, PET_CANVAS_H - 32);
        } else if (derived.mood === 'error') {
          triggerActorSquash(actors[0], 0.2);
          spawnParticles('sweat', 2, actors[0].x - propDir * 12, PET_CANVAS_H - 36);
        }
      }
      drawScene(performance.now());
      wakeActive(2_000);
    },

    setObstructed(next: boolean) {
      if (next === obstructed) return;
      obstructed = next;
      if (obstructed) {
        releaseDraggedActor();
        stopSkit();
        activeToy = null;
      }
      applyVisualVars();
      drawScene(performance.now());
    },

    setVisible(next: boolean) {
      if (next === visible) return;
      visible = next;
      if (!visible) {
        releaseDraggedActor(true);
        stopSkit();
        stopLoops();
      } else {
        drawScene(performance.now());
        wakeActive(1_000);
      }
    },

    setPointerPos(clientX: number, clientY: number, stageBounds?: PetStageBounds) {
      if (!config.interact || !visible || document.hidden || isReducedMotion()) return;
      const r =
        stageBounds && stageBounds.width > 0
          ? stageBounds
          : stageEl.getBoundingClientRect();
      if (r.width === 0) return;

      const localX = clientX - r.left;
      const localY = clientY - (r.top - PET_CANVAS_H + 11);
      mouseLocalX = localX;
      mouseLocalY = localY;

      const inNearBand = localX >= -60 && localX <= r.width + 60 && localY >= -110 && localY <= 140;
      if (inNearBand || mouseNear) {
        mouseNear = inNearBand;
        wakeActive(750);
      }
      const inApproachBand = localX >= 0 && localX <= r.width && localY >= 10 && localY <= PET_CANVAS_H + 36;
      if (!inApproachBand) {
        pointerDwellSince = 0;
      } else if (pointerDwellSince === 0) {
        pointerDwellSince = performance.now();
        wakeActive(900);
      }

      // Detect rapid side-to-side cursor wiggle right above the composer border (cat-wand tease!)
      if (
        dragActor === null &&
        derived.mood === 'idle' &&
        !activeToy &&
        !skitActive &&
        localX >= 0 &&
        localX <= r.width &&
        localY >= -40 &&
        localY <= PET_CANVAS_H + 20
      ) {
        const now = performance.now();
        const dx = localX - lastMouseTrackX;
        lastMouseTrackX = localX;
        if (Math.abs(dx) > 4 && Math.abs(dx) < 160) {
          teaseTravel += Math.abs(dx);
          const dir = Math.sign(dx);
          if (lastMouseDir !== 0 && dir !== lastMouseDir) {
            teaseReversals.push(now);
            teaseReversals = teaseReversals.filter((t) => now - t < 1_100);
            if (teaseReversals.length >= 2 && teaseTravel > 60) {
              teaseUntilMs = now + 2_200;
              teaseTravel = 0;
              wakeActive(2_600);
            }
          }
          lastMouseDir = dir;
        }
      } else {
        teaseTravel = 0;
      }
    },

    syncTrackWidth(widthHint?: number) {
      resizeCanvas(false, widthHint);
      syncHitboxes();
      drawScene(performance.now());
    },

    getActorX(actor: 0 | 1 | 2): number {
      return actors[actor].x;
    },

    getTrackWidth(): number {
      return trackW;
    },

    getLiveActors(): readonly PetLiveActorSnapshot[] {
      const count = activeActorCount();
      const out: PetLiveActorSnapshot[] = [];
      for (let i = 0; i < count; i += 1) {
        const a = actors[i];
        out.push({
          id: a.id,
          x: a.x,
          y: a.y,
          vx: a.vx,
          facing: a.facing,
        });
      }
      return out;
    },

    getPulse(): PetLivePulse | null {
      return pulse;
    },

    setAmbientLink(link: PetAmbientLinkState | null) {
      const prevTheme = ambientLink?.theme ?? null;
      const prevPetalSig = ambientLink ? ambientLink.headPetalUntil.join(',') : '';
      const nextPetalSig = link ? link.headPetalUntil.join(',') : '';
      const prevPokeAt = ambientLink?.poke?.at ?? 0;
      ambientLink = link;
      if (disposed || !config.enabled || !visible) return;
      const poke = link?.poke;
      if (poke && poke.at !== prevPokeAt && dragActor === null && !skitActive && !isReducedMotion()) {
        const now = performance.now();
        const count = activeActorCount();
        if (poke.big) {
          // Double-click ridge gust: whole squad jumps and cheers!
          for (let i = 0; i < count; i += 1) {
            const a = actors[i];
            if (a.behavior === 'tossed') continue;
            if (Math.abs(poke.x - a.x) > 6) a.facing = poke.x >= a.x ? 1 : -1;
            a.expr = 'happy';
            a.exprUntil = now + 1_100;
            triggerActorSquash(a, -0.24);
            if (a.y <= 0.1) {
              a.vy = 145 + i * 14;
              a.y = 1;
            }
          }
          spawnParticles('star', 4, Math.max(24, Math.min(trackW - 24, poke.x)), PET_CANVAS_H - 52, true);
          wakeActive(1_800);
        } else {
          // The nearest pet startles toward a ridge click and hops
          let nearest: ActorEntity | null = null;
          let bestDist = 140;
          for (let i = 0; i < count; i += 1) {
            const d = Math.abs(actors[i].x - poke.x);
            if (d < bestDist && actors[i].behavior !== 'tossed') {
              bestDist = d;
              nearest = actors[i];
            }
          }
          if (nearest) {
            if (bestDist > 6) nearest.facing = poke.x >= nearest.x ? 1 : -1;
            nearest.expr = 'shock';
            nearest.exprUntil = now + 650;
            triggerActorSquash(nearest, -0.2);
            if (nearest.y <= 0.1) {
              nearest.vy = 120;
              nearest.y = 1;
            }
            wakeActive(1_400);
          }
        }
      }
      if (prevTheme !== (link?.theme ?? null) || prevPetalSig !== nextPetalSig) {
        if (prevPetalSig !== nextPetalSig && (link?.theme === 'sakura' || link?.theme === 'osmanthus')) {
          const now = performance.now();
          for (let i = 0; i < activeActorCount(); i += 1) {
            if ((link.headPetalUntil[i] ?? 0) > now + 4_500 && actors[i].y <= 0.1) {
              actors[i].expr = 'happy';
              actors[i].exprUntil = now + 1_100;
              triggerActorSquash(actors[i], 0.14);
            }
          }
        }
        drawScene(performance.now());
        wakeActive(700);
      } else if (link?.theme === 'fireflies' || link?.theme === 'bubbles') {
        drawScene(performance.now());
      }
    },

    startDrag(actor: 0 | 1 | 2, clientX: number, clientY: number) {
      if (dragActor !== null) {
        releaseDraggedActor();
      }
      stopSkit();
      if (actor === 0) reanchorWorkOnLeadLand = false;
      actors[actor].revengeTarget = null;
      dragActor = actor;
      dragMoved = false;
      dragStartClientX = clientX;
      dragStartClientY = clientY;
      dragStartActorX = actors[actor].x;
      dragLastSampleX = clientX;
      dragLastSampleY = clientY;
      dragLastSampleMs = performance.now();
      dragVelX = 0;
      dragVelY = 0;
      dragShakeDir = 0;
      dragShakeStamps = [];
      dragDizzyEmitted = false;
      wakeActive(2_600);
    },

    moveDrag(clientX: number, clientY: number): boolean {
      if (dragActor === null) return false;
      const a = actors[dragActor];
      const dxTotal = clientX - dragStartClientX;
      const dyTotal = dragStartClientY - clientY;
      if (!dragMoved && Math.hypot(dxTotal, dyTotal) > 4) {
        dragMoved = true;
        a.behavior = 'dragged';
        a.vx = 0;
        a.vy = 0;
        onEvent?.({ type: 'drag_start', actor: dragActor });
      }
      if (dragMoved) {
        const now = performance.now();
        const dtMs = Math.max(8, now - dragLastSampleMs);
        const stepDx = clientX - dragLastSampleX;
        const instVx = (stepDx / dtMs) * 1000;
        const instVy = ((dragLastSampleY - clientY) / dtMs) * 1000;
        dragVelX = dragVelX * 0.55 + Math.max(-520, Math.min(520, instVx)) * 0.45;
        dragVelY = dragVelY * 0.55 + Math.max(-180, Math.min(280, instVy)) * 0.45;

        // Detect playful mid-air shaking -> dizzy eyes + stars!
        if (Math.abs(stepDx) > 6) {
          const dir = Math.sign(stepDx);
          if (dragShakeDir !== 0 && dir !== dragShakeDir) {
            dragShakeStamps.push(now);
            dragShakeStamps = dragShakeStamps.filter((t) => now - t < 1_050);
            if (dragShakeStamps.length >= 4 && !dragDizzyEmitted) {
              dragDizzyEmitted = true;
              a.expr = 'dizzy';
              a.exprUntil = now + 2_400;
              a.knockedUntil = now + 2_200;
              spawnParticles('star', 5, a.x, PET_CANVAS_H - 42 - a.y);
              onEvent?.({ type: 'drag_dizzy', actor: dragActor });
            }
          }
          dragShakeDir = dir;
        }

        dragLastSampleX = clientX;
        dragLastSampleY = clientY;
        dragLastSampleMs = now;

        a.x = Math.max(24, Math.min(trackW - 24, dragStartActorX + dxTotal));
        a.y = Math.max(0, Math.min(52, dyTotal + 12));
        if (Math.abs(instVx) > 25) a.facing = instVx >= 0 ? 1 : -1;
        syncHitboxes();
        wakeActive(2_000);
      }
      return dragMoved;
    },

    endDrag(cancel = false): {
      dragged: boolean;
      comboTriggered: boolean;
      wokeUp: boolean;
      patLevel?: 1 | 2 | 3;
      actor: 0 | 1 | 2;
    } {
      const hit = dragActor ?? 0;
      if (dragActor === null) return { dragged: false, comboTriggered: false, wokeUp: false, actor: hit };
      const a = actors[hit];
      const wasDragged = dragMoved || a.behavior === 'dragged';
      dragActor = null;
      dragMoved = false;

      if (wasDragged) {
        if (hit === 0 && isWorkMood()) {
          reanchorWorkOnLeadLand = true;
        }
        if (isReducedMotion()) {
          a.behavior = 'stand';
          a.y = 0;
          a.vx = 0;
          a.vy = 0;
          syncHitboxes();
          drawScene(performance.now());
          return { dragged: true, comboTriggered: false, wokeUp: false, actor: hit };
        }
        a.behavior = 'tossed';
        const recent = !cancel && performance.now() - dragLastSampleMs < 90;
        a.vx = recent ? dragVelX : 0;
        a.vy = recent ? Math.max(30, dragVelY * 0.7) : cancel ? 0 : 20;
        wakeActive(2_600);
        return { dragged: true, comboTriggered: false, wokeUp: false, actor: hit };
      }

      if (cancel) {
        return { dragged: false, comboTriggered: false, wokeUp: false, actor: hit };
      }

      const now = performance.now();
      const wasSleeping = a.behavior === 'nap' || derived.mood === 'sleep';
      if (wasSleeping) {
        clickCombo = 0;
        lastClickMs = now;
        a.behavior = 'stand';
        a.behaviorUntil = now + 2_400;
        a.expr = 'angry';
        a.exprUntil = now + 1_750;
        a.prop = 'flame';
        a.propUntil = now + 1_550;
        triggerActorSquash(a, -0.24);
        a.vy = Math.max(a.vy, 165);
        a.y = Math.max(a.y, 2);
        spawnParticles('spark', 4, a.x, PET_CANVAS_H - 40);
        wakeActive(2_200);
        return { dragged: false, comboTriggered: false, wokeUp: true, actor: hit };
      }

      clickCombo = now - lastClickMs < 950 ? clickCombo + 1 : 1;
      lastClickMs = now;
      if (a.behavior === 'sit') a.behavior = 'stand';
      a.patUntil = now + 1_050;
      triggerActorSquash(a, clickCombo >= 3 ? 0.32 : 0.26);
      // Hop height escalates with the combo: ~15px, ~20px, then the 5-hit squad finale
      a.vy = Math.max(a.vy, clickCombo >= 3 ? 175 : clickCombo === 2 ? 160 : 150);
      a.y = Math.max(a.y, 1);
      // Spawn above the head so the hop never buries the sprite under its own hearts
      spawnParticles('heart', 3 + Math.min(3, clickCombo), a.x, PET_CANVAS_H - 52 - a.y);
      spawnParticles('heart', 1, a.x, PET_CANVAS_H - 62 - a.y, true);
      if (clickCombo === 3) {
        a.spinUntil = now + 620;
        spawnParticles('note', 3, a.x, PET_CANVAS_H - 42);
        emitPulse(1, a.x);
      } else if (clickCombo === 4) {
        spawnParticles('star', 4, a.x, PET_CANVAS_H - 44);
      }

      if (clickCombo >= 5) {
        clickCombo = 0;
        const count = activeActorCount();
        for (let i = 0; i < count; i += 1) {
          actors[i].spinUntil = now + 1_200;
          actors[i].vy = 190 + i * 10;
          actors[i].y = 2;
        }
        spawnParticles('burst', 14, a.x, PET_CANVAS_H - 52);
        spawnParticles('star', 2, a.x, PET_CANVAS_H - 64, true);
        emitPulse(2, a.x);
        wakeActive(2_200);
        return { dragged: false, comboTriggered: true, wokeUp: false, patLevel: 3, actor: hit };
      }
      return {
        dragged: false,
        comboTriggered: false,
        wokeUp: false,
        patLevel: clickCombo >= 3 ? 2 : 1,
        actor: hit,
      };
    },

    triggerHoverGreet(actor: 0 | 1 | 2) {
      const a = actors[actor];
      const now = performance.now();
      if (
        disposed ||
        !visible ||
        skitActive ||
        now < greetReadyAt[actor] ||
        a.behavior === 'dragged' ||
        a.behavior === 'tossed'
      ) {
        return;
      }
      greetReadyAt[actor] = now + 1_600;
      if (a.behavior === 'nap' || derived.mood === 'sleep') {
        triggerActorSquash(a, 0.12);
        spawnParticles('zzz', 1, a.x + 8, PET_CANVAS_H - 38);
        return;
      }
      if (!isWorkMood() && Math.abs(mouseLocalX - a.x) > 6) {
        a.facing = mouseLocalX >= a.x ? 1 : -1;
      }
      a.expr = 'happy';
      a.exprUntil = now + 800;
      triggerActorSquash(a, -0.18);
      if (a.y <= 0.1 && !isReducedMotion()) {
        a.vy = 80;
        a.y = 1;
      }
      spawnParticles('heart', 1, a.x, PET_CANVAS_H - 52 - a.y);
      wakeActive(1_200);
    },

    setTaskChip(chip: PetTaskChip | null) {
      const prevText = taskChip?.text ?? '';
      if (
        chip?.text === taskChip?.text &&
        chip?.tone === taskChip?.tone &&
        chip?.progress === taskChip?.progress
      ) {
        return;
      }
      taskChip = chip;
      if (chip && chip.text !== prevText) chipBornAt = performance.now();
      if (disposed || !visible) return;
      drawScene(performance.now());
      wakeActive(400);
    },

    setTaskChipHidden(hidden: boolean) {
      if (hidden === taskChipHidden) return;
      taskChipHidden = hidden;
      if (!disposed && visible) drawScene(performance.now());
    },

    triggerStepBeat(beat: PetStepBeat) {
      const a = actors[0];
      if (disposed || !visible || a.behavior === 'dragged' || a.behavior === 'tossed') return;
      const now = performance.now();
      const count = activeActorCount();
      const headY = PET_CANVAS_H - 52 - a.y;
      if (beat === 'fail') {
        for (let i = 0; i < count; i += 1) {
          const act = actors[i];
          if (act.behavior === 'dragged' || act.behavior === 'tossed') continue;
          act.expr = 'shock';
          act.exprUntil = now + 1_100;
          triggerActorSquash(act, 0.26);
        }
        spawnParticles('sweat', 3, a.x + 10, headY + 10);
        emitPulse(1, a.x, 'fail');
      } else if (beat === 'ok') {
        triggerActorSquash(a, -0.18);
        spawnParticles('spark', 4, a.x, headY);
        if (count >= 2) {
          // Sidekick pitches a glowing code block over to the lead pet on step completion
          const helper = actors[count >= 3 && Math.random() < 0.45 ? 2 : 1];
          if (helper.behavior !== 'dragged' && helper.behavior !== 'tossed') {
            helper.facing = a.x >= helper.x ? 1 : -1;
            triggerActorSquash(helper, -0.16);
            if (Math.abs(helper.x - a.x) > 18) {
              launchFlyingProp('code_block', helper.x, PET_CANVAS_H - 30, a.x, PET_CANVAS_H - 30, {
                dur: 0.36,
                peakY: 28,
                targetActor: 0,
                onLand: 'spark',
              });
            }
          }
        }
      } else {
        triggerActorSquash(a, -0.14);
        if (a.y <= 0.1 && !isReducedMotion()) {
          a.vy = 85;
          a.y = 1;
        }
        if (count >= 2) {
          const helper = actors[1];
          if (helper.behavior !== 'dragged' && helper.behavior !== 'tossed') {
            helper.facing = a.x >= helper.x ? 1 : -1;
            triggerActorSquash(helper, -0.12);
          }
        }
      }
      wakeActive(1_000);
    },

    triggerPat(actor: 0 | 1 | 2 = 0) {
      const a = actors[actor];
      a.patUntil = performance.now() + 950;
      if (a.behavior === 'nap') a.behavior = 'stand';
      triggerActorSquash(a, 0.26);
      a.vy = Math.max(a.vy, 150);
      a.y = Math.max(a.y, 1);
      spawnParticles('heart', 4, a.x, PET_CANVAS_H - 52 - a.y);
      spawnParticles('heart', 1, a.x, PET_CANVAS_H - 62 - a.y, true);
      wakeActive(1_300);
    },

    triggerTypingTap(isBackspace = false) {
      const count = activeActorCount();
      const idx = typingTapCursor % count;
      typingTapCursor += 1;
      const a = actors[idx];
      if (a.behavior === 'dragged' || a.behavior === 'tossed') return;
      if (isBackspace) {
        triggerActorSquash(a, -0.1);
        if (Math.random() < 0.22) {
          spawnParticles('sweat', 1, a.x + 8, PET_CANVAS_H - 38);
        }
      } else {
        triggerActorSquash(a, 0.14);
        if (Math.random() < 0.28 && a.y <= 0.1) {
          a.vy = 52;
          a.y = 1;
        }
      }
      wakeActive(900);
    },

    triggerPasteHop() {
      if (!isReducedMotion()) {
        const count = activeActorCount();
        for (let i = 0; i < count; i += 1) {
          actors[i].vy = 115 + i * 10;
          actors[i].y = 2;
        }
        spawnParticles('star', 4, actors[0].x, PET_CANVAS_H - 40);
      }
      wakeActive(1_400);
    },

    triggerSendPlane() {
      if (isReducedMotion()) return;
      const lead = actors[0];
      const planeDir: 1 | -1 = lead.x < trackW * 0.35 ? 1 : -1;
      planes.push({
        x: lead.x + planeDir * 10,
        y: PET_CANVAS_H - 36,
        vx: planeDir * (135 + Math.random() * 45),
        vy: -32,
        life: 0,
        maxLife: 1.15,
        trail: [],
      });
      const count = activeActorCount();
      for (let i = 0; i < count; i += 1) {
        actors[i].vy = 95;
        actors[i].y = Math.max(actors[i].y, 1);
        actors[i].facing = planeDir;
      }
      spawnParticles('spark', 3, lead.x + planeDir * 12, PET_CANVAS_H - 38);
      wakeActive(1_600);
    },

    triggerSlashAlert() {
      slashAlertUntil = performance.now() + 1_600;
      wakeActive(1_600);
    },

    triggerBgDoneFlag() {
      bgDoneFlagUntil = performance.now() + 2_400;
      triggerActorSquash(actors[0], -0.2);
      spawnParticles('star', 4, actors[0].x + 16, PET_CANVAS_H - 38);
      wakeActive(2_400);
    },

    setFileDragging(active: boolean, clientX?: number, stageBounds?: PetStageBounds) {
      if (disposed || !config.enabled || obstructed) {
        fileDragActive = false;
        return;
      }
      fileDragActive = active;
      if (active) {
        if (clientX !== undefined) {
          const r =
            stageBounds && stageBounds.width > 0
              ? stageBounds
              : stageEl.getBoundingClientRect();
          if (r.width > 0) {
            fileDragX = Math.max(28, Math.min(trackW - 28, clientX - r.left));
          }
        }
        stopSkit();
        wakeActive(2_400);
      } else {
        wakeActive(900);
      }
    },

    triggerReaction(kind: PetUserReactionKind, opts?: { dir?: 1 | -1 }) {
      if (disposed || !config.enabled || obstructed) return;
      const now = performance.now();
      const count = activeActorCount();
      const reduced = isReducedMotion();
      const each = (fn: (a: ActorEntity, i: number) => void) => {
        for (let i = 0; i < count; i += 1) {
          if (actors[i].behavior !== 'dragged') fn(actors[i], i);
        }
      };
      const hop = (a: ActorEntity, vy: number, y = 1) => {
        if (!reduced) {
          a.vy = vy;
          a.y = Math.max(a.y, y);
        }
      };
      const setMood = (a: ActorEntity, expr: PetActorExpr, ms: number, prop?: PetActorProp, pMs = ms) => {
        a.expr = expr;
        a.exprUntil = now + ms;
        if (prop !== undefined) {
          a.prop = prop;
          a.propUntil = prop ? now + pMs : 0;
        }
      };

      if (kind === 'typing_fever') {
        each((a, i) => {
          setMood(a, 'happy', 1_600);
          triggerActorSquash(a, -0.2);
          if (a.y <= 0.1) hop(a, 85 + i * 14);
        });
        spawnParticles('spark', 6, actors[0].x, PET_CANVAS_H - 40);
      } else if (kind === 'hesitate') {
        each((a, i) => {
          a.vx = 0;
          setMood(a, i === 0 ? 'shock' : 'normal', 1_600, 'sweat');
          if (count >= 2 && i > 0) a.facing = actors[0].x >= a.x ? 1 : -1;
          triggerActorSquash(a, 0.14);
        });
        spawnParticles('sweat', 2, actors[0].x + 10, PET_CANVAS_H - 36);
      } else if (kind === 'prompt_praise') {
        each((a, i) => {
          setMood(a, 'happy', 2_200, 'heart', 2_000);
          hop(a, 125 + i * 16, 2);
          triggerActorSquash(a, -0.24);
          spawnParticles('heart', 3, a.x, PET_CANVAS_H - 38);
        });
      } else if (kind === 'prompt_bug') {
        each((a, i) => {
          setMood(a, i === 0 ? 'angry' : 'shock', 1_800, i === 0 ? 'anger' : 'sweat', 1_700);
          hop(a, 95 + i * 10);
        });
        spawnParticles('spark', 4, actors[0].x, PET_CANVAS_H - 42);
      } else if (kind === 'prompt_scold') {
        each((a) => {
          setMood(a, 'shock', 2_000, 'sweat', 1_900);
          triggerActorSquash(a, 0.34);
          hop(a, 60);
          spawnParticles('sweat', 2, a.x + 8, PET_CANVAS_H - 34);
        });
      } else if (kind === 'prompt_summon') {
        const leadX = actors[0].x;
        const summonDir: 1 | -1 = leadX < trackW * 0.35 ? 1 : -1;
        each((a, i) => {
          setMood(a, 'happy', 2_000, 'heart', 1_800);
          if (i > 0) {
            a.behavior = 'wander';
            a.targetX = Math.max(28, Math.min(trackW - 28, leadX + summonDir * i * 32));
            a.behaviorUntil = now + 2_400;
          }
          hop(a, 130 + i * 12, 2);
        });
        spawnParticles('heart', 4, leadX, PET_CANVAS_H - 40);
      } else if (kind === 'file_drag') {
        each((a) => {
          if (a.y <= 0.1) hop(a, 75);
        });
      } else if (kind === 'file_drop') {
        fileDragActive = false;
        each((a, i) => {
          setMood(a, 'happy', 1_900);
          hop(a, 130 + i * 12, 2);
          triggerActorSquash(a, -0.22);
        });
        spawnParticles('burst', 7, fileDragX, PET_CANVAS_H - 42);
      } else if (kind === 'copy_code') {
        each((a, i) => {
          setMood(a, 'happy', 1_900, 'flag');
          hop(a, 120 + i * 10);
          triggerActorSquash(a, -0.2);
        });
        spawnParticles('star', 5, actors[0].x, PET_CANVAS_H - 42);
      } else if (kind === 'stop_brake') {
        stopSkit();
        each((a, i) => {
          const slideDir = a.facing >= 0 ? 1 : -1;
          a.behavior = 'tossed';
          a.vx = slideDir * (135 + i * 18);
          a.vy = 70;
          a.y = 1;
          setMood(a, 'shock', 1_750, 'sweat');
          triggerActorSquash(a, 0.3);
          spawnParticles('dust', 2, a.x - slideDir * 10, PET_CANVAS_H - 16);
        });
      } else if (kind === 'model_switch') {
        each((a, i) => {
          if (!reduced) a.spinUntil = now + 950;
          hop(a, 125 + i * 12, 2);
          setMood(a, 'happy', 1_800);
          spawnParticles('star', 3, a.x, PET_CANVAS_H - 42);
        });
      } else if (kind === 'session_switch') {
        each((a, i) => {
          a.slideIn = 22 + i * 6;
          hop(a, 85);
          setMood(a, 'happy', 1_200);
        });
        spawnParticles('spark', 3, actors[0].x, PET_CANVAS_H - 38);
      } else if (kind === 'fast_scroll') {
        const gustDir = opts?.dir ?? -1;
        each((a, i) => {
          a.behavior = 'tossed';
          a.vx = gustDir * (95 + i * 16);
          a.vy = 60 + i * 12;
          a.y = 1;
          a.knockedUntil = now + 1_100;
          a.prop = 'sweat';
          a.propUntil = now + 1_400;
          spawnParticles('dust', 2, a.x, PET_CANVAS_H - 22);
        });
      } else if (kind === 'welcome_back') {
        const mid = Math.max(84, Math.min(trackW - 84, trackW * 0.65));
        each((a, i) => {
          a.behavior = 'wander';
          a.targetX = Math.max(28, Math.min(trackW - 28, mid + (i - 1) * 36));
          a.behaviorUntil = now + 3_000;
          setMood(a, 'happy', 2_400, i === 2 ? 'flag' : 'heart', 2_200);
          hop(a, 135 + i * 14, 2);
          spawnParticles('heart', 2, a.x, PET_CANVAS_H - 40);
        });
      } else if (kind === 'theme_light' || kind === 'theme_dark') {
        each((a) => {
          if (kind === 'theme_light') {
            a.blinkUntil = now + 650;
            setMood(a, 'shock', 1_200);
          } else {
            setMood(a, 'happy', 1_500);
            spawnParticles('star', 2, a.x, PET_CANVAS_H - 40);
          }
          hop(a, 85);
        });
      } else if (kind === 'break_care') {
        const carrier = actors[count >= 3 ? 2 : 0];
        setMood(carrier, 'happy', 2_600, 'coffee', 3_200);
        if (carrier.id !== 0) {
          carrier.behavior = 'wander';
          carrier.targetX = Math.max(28, Math.min(trackW - 28, actors[0].x - 30));
          carrier.behaviorUntil = now + 3_200;
        }
        hop(carrier, 85);
        spawnParticles('steam', 2, carrier.x + 12, PET_CANVAS_H - 28);
        spawnParticles('heart', 2, carrier.x, PET_CANVAS_H - 42);
      }

      wakeActive(2_600);
    },

    triggerMicroDrama(kind: PetMicroDramaKind) {
      if (disposed || !config.enabled || obstructed) return;
      const now = performance.now();
      const count = activeActorCount();
      const reduced = isReducedMotion();
      const setA = (
        id: 0 | 1 | 2,
        expr: PetActorExpr | null,
        prop: PetActorProp | undefined,
        ms: number,
        vy = 0
      ) => {
        if (id >= count) return;
        const a = actors[id];
        if (a.behavior === 'dragged') return;
        if (expr) {
          a.expr = expr;
          a.exprUntil = now + ms;
        }
        if (prop !== undefined) {
          a.prop = prop;
          a.propUntil = prop ? now + ms - 200 : 0;
        }
        if (vy > 0 && !reduced) {
          a.vy = vy;
          a.y = Math.max(a.y, vy > 120 ? 2 : 1);
        }
      };

      if (kind === 'error') {
        setA(0, 'dizzy', 'flame', 2_600);
        if (actors[0].behavior !== 'dragged') {
          actors[0].knockedUntil = now + 2_200;
          triggerActorSquash(actors[0], 0.28);
          spawnParticles('steam', 3, actors[0].x, PET_CANVAS_H - 42);
        }
        setA(1, 'shock', 'sweat', 2_400, 110);
        setA(2, 'normal', 'coffee', 2_600);
        if (count >= 3) actors[2].facing = actors[0].x >= actors[2].x ? 1 : -1;
      } else if (kind === 'error_recovered') {
        setA(0, 'smug', 'shades', 2_800, 145);
        if (actors[0].behavior !== 'dragged') triggerActorSquash(actors[0], -0.25);
        setA(1, 'happy', 'heart', 2_400, 137);
        setA(2, 'happy', 'flag', 2_400, 149);
        spawnParticles('burst', 9, actors[0].x, PET_CANVAS_H - 44);
      } else if (kind === 'long_thinking') {
        setA(1, 'smug', 'sweat', 2_400);
        if (count >= 2 && actors[1].behavior !== 'dragged') triggerActorSquash(actors[1], 0.14);
        setA(2, null, 'coffee', 2_600, 75);
      } else if (kind === 'ctx_heavy') {
        setA(0, null, 'sweat', 2_600);
        setA(1, null, 'megaphone', 2_400, 95);
      }
      wakeActive(2_800);
    },

    spawnToy(kind: PetToyKind, dropX?: number): boolean {
      if (disposed || !config.enabled || obstructed) return false;
      stopSkit();
      workFormation = null;
      reanchorWorkOnLeadLand = false;
      const now = performance.now();
      const { minX, maxX } = getPlayBounds(true);
      const spawnX =
        dropX !== undefined
          ? Math.max(30, Math.min(trackW - 30, dropX))
          : minX + 24 + Math.random() * Math.max(20, maxX - minX - 48);

      activeToy = {
        kind,
        x: spawnX,
        y: 42,
        vx: kind === 'yarn' ? (Math.random() > 0.5 ? 1 : -1) * (95 + Math.random() * 55) : (Math.random() - 0.5) * 35,
        vy: kind === 'yarn' ? 55 : 25,
        spin: 0,
        bornAt: now,
        expiresAt: now + (kind === 'yarn' ? 11_500 : 12_000),
        hitCooldownUntil: now + 220,
        lastHitter: null,
        hits: 0,
        eatenBy: null,
        eatUntil: 0,
      };
      spawnParticles('star', 3, spawnX, PET_CANVAS_H - 56);
      wakeActive(12_000);
      return true;
    },

    hasActiveToy() {
      return activeToy !== null;
    },

    playSkit(skit: PetSkitDef, locale: 'zh' | 'en', onSpeech: PetSpeechCallback): boolean {
      const count = activeActorCount();
      if (disposed || !config.enabled || count < skit.minActors || obstructed || dragActor !== null || activeToy) {
        return false;
      }
      stopSkit();
      skitActive = true;
      wakeActive(skit.durationMs + 900);

      // Dynamic center anchor with generous wide-stage clearance (expands cleanly even in dock mode)
      let sumX = 0;
      for (let i = 0; i < count; i += 1) sumX += actors[i].x;
      const { minX, maxX } = getPlayBounds(true);
      const low = Math.min(maxX - 40, minX + 74);
      const high = Math.max(low, maxX - 116);
      const rawAnchor = sumX / count;
      const skitAnchor = Math.max(low, Math.min(high, rawAnchor));

      for (let i = 0; i < count; i += 1) {
        actors[i].behavior = 'skit';
        actors[i].targetX = actors[i].x;
        actors[i].hatless = false;
        actors[i].revengeTarget = null;
      }

      let climaxAt = 0;
      for (const cue of skit.cues) {
        if (cue.actor < count) climaxAt = Math.max(climaxAt, cue.atMs);
      }
      for (const cue of skit.cues) {
        if (cue.actor >= count) continue;
        const tid = window.setTimeout(() => {
          if (disposed || !skitActive) return;
          const a = actors[cue.actor];
          a.behavior = 'skit';
          if (cue.dx !== undefined) {
            a.targetX = Math.max(28, Math.min(trackW - 28, skitAnchor + cue.dx));
          }
          if (cue.face !== undefined) a.faceOverride = cue.face;
          if (cue.hatless !== undefined) a.hatless = cue.hatless;
          if (cue.expr !== undefined) {
            a.expr = cue.expr;
            a.exprUntil = performance.now() + (cue.holdMs ?? 2_400) + 400;
          }
          if (cue.prop !== undefined) {
            a.prop = cue.prop;
            a.propUntil = cue.prop ? performance.now() + (cue.holdMs ?? 2_400) + 350 : 0;
          }
          if (cue.hop && !isReducedMotion()) {
            a.vy = cue.hop;
            a.y = Math.max(a.y, 1);
          }
          if (cue.toss && cue.toss.toActor < count) {
            const dest = actors[cue.toss.toActor];
            launchFlyingProp(
              cue.toss.kind,
              a.x,
              PET_CANVAS_H - 34,
              dest.x,
              PET_CANVAS_H - 34,
              { dur: 0.34, peakY: 32, targetActor: cue.toss.toActor, onLand: 'bonk' }
            );
          }
          if (cue.prop === 'heart') {
            spawnParticles('heart', 3, a.x, PET_CANVAS_H - 38);
          } else if (cue.prop === 'sweat') {
            spawnParticles('sweat', 2, a.x + 10, PET_CANVAS_H - 36);
          } else if (cue.prop === 'flame') {
            spawnParticles('spark', 4, a.x, PET_CANVAS_H - 42);
          } else if (cue.expr === 'sleep') {
            spawnParticles('zzz', 1, a.x + 10, PET_CANVAS_H - 36);
          } else if (cue.expr === 'dizzy') {
            spawnParticles('star', 4, a.x, PET_CANVAS_H - 40);
          }
          if (cue.atMs === climaxAt) emitPulse(2, a.x);
          const line = locale === 'zh' ? cue.textZh : cue.textEn;
          if (line) {
            onSpeech(cue.actor, line, cue.holdMs ?? 2_600);
          }
          wakeActive(2_400);
        }, cue.atMs);
        skitTimers.push(tid);
      }

      const endTid = window.setTimeout(() => {
        if (disposed) return;
        stopSkit();
      }, skit.durationMs);
      skitTimers.push(endTid);
      return true;
    },

    stopSkit,

    isSkitPlaying() {
      return skitActive;
    },

    dispose() {
      disposed = true;
      clearSkitTimers();
      stopLoops();
      activeToy = null;
      planes.length = 0;
      particles.length = 0;
      flyingProps.length = 0;
    },
  };
}
