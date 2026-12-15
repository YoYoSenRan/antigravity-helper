import type {
  PetAmbientLinkState,
  PetLiveActorSnapshot,
  PetLivePulse,
  PetLivePulseKind,
} from '../../../shared/features/ambient.ts';
import {
  buildPetPresetThumbSvg,
  clampPetWorkAnchor,
  getPetPresetMeta,
  PET_ACTOR_PROFILES,
  PET_SANTA_HAT_SPRITE,
  PET_SPRITES,
  resolvePetWorkFormation,
  type PetActorExpr,
  type PetActorProp,
  type PetConfig,
  type PetDerivedState,
  type PetFlyingPropKind,
  type PetMood,
  type PetSkitDef,
  type PetTaskChip,
  type PetSpriteKey,
  type PetToyKind,
  type PetUserReactionKind,
  type PetWorkFormation,
  type PixelSpriteDef,
} from '../../../shared/features/pet.ts';

const { round: rn, sin, cos, abs, min, max, floor, sign: sgn, PI, exp, pow } = Math;
const rnd = () => Math.random();
const cl = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const nowT = (): number => performance.now();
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
  | 'snowball_play';

interface ActorEntity {
  readonly id: 0 | 1 | 2;
  x: number;
  vx: number;
  y: number;
  vy: number;
  facing: 1 | -1;
  squash: number;
  sqv: number; // squash spring velocity
  b: ActorBehavior; // current behavior state
  tx: number; // target horizontal x
  bu: number; // behaviorUntil timestamp
  fo: 1 | -1 | null; // faceOverride
  expr: PetActorExpr;
  eu: number; // exprUntil timestamp
  prop: PetActorProp;
  pu: number; // propUntil timestamp
  hatless: boolean;
  pat: number; // patUntil timestamp
  spi: number; // spinUntil timestamp
  ku: number; // knockedUntil timestamp
  ap: number; // animPhase offset
  nb: number; // nextBlinkAt timestamp
  bl: number; // blinkUntil timestamp
  sk: SocialKind | null; // socialKind
  sn: 0 | 1 | 2 | null; // socialPartner
  sp: number; // socialPhase
  rt: (0 | 1 | 2) | null; // revengeTarget
  ra: number; // revengeAtMs
  si: number; // slideIn offset
  ld: number; // lastDustAt timestamp
  pf: 1 | -1; // prevFacing
  wp: number; // continuous walkPhase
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
  blinkHalf?: boolean;
  expr?: PetActorExpr;
  sitPose?: boolean;
  dizzy?: boolean;
  hatless?: boolean;
  overclock?: boolean;
  alert?: boolean;
  readingGlasses?: boolean;
  glintStep?: number;
  starry?: boolean;
  focused?: boolean;
  lookX?: number;
  lookY?: number;
  shadowY?: number;
  liftAmount?: number;
}

interface PixelActorBox {
  readonly topY: number;
  readonly headX: number;
  readonly floorY: number;
  readonly builtInHat: boolean;
  readonly eyeY: number;
  readonly eyeSpan: number;
  readonly sleep: boolean;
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

function makeGlowCanvas2x(
  w: number,
  h: number,
  draw: (gctx: CanvasRenderingContext2D) => void
): HTMLCanvasElement | null {
  if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
  try {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const gctx = c.getContext?.('2d');
    if (!gctx || typeof gctx.createRadialGradient !== 'function') return null;
    gctx.scale(2, 2);
    draw(gctx);
    return c;
  } catch {
    return null;
  }
}

function getPetLanternGlowSprite(): HTMLCanvasElement | null {
  if (cachedPetLanternGlow !== undefined) return cachedPetLanternGlow;
  cachedPetLanternGlow = makeGlowCanvas2x(48, 48, (gctx) => {
    const lg = gctx.createRadialGradient(12, 12, 0.5, 12, 12, 12);
    lg.addColorStop(0, 'rgba(254,240,138,0.72)');
    lg.addColorStop(1, 'rgba(251,146,60,0)');
    gctx.fillStyle = lg;
    gctx.beginPath();
    gctx.arc(12, 12, 12, 0, PI * 2);
    gctx.fill();
  });
  return cachedPetLanternGlow;
}

function getPetLanternGroundGlowSprite(lightMode: boolean): HTMLCanvasElement | null {
  const key = lightMode ? 'light' : 'dark';
  if (cachedPetLanternGroundGlow[key] !== undefined) return cachedPetLanternGroundGlow[key] ?? null;
  cachedPetLanternGroundGlow[key] = makeGlowCanvas2x(104, 24, (gctx) => {
    gctx.translate(26, 12);
    gctx.scale(1, 0.46);
    const lp = gctx.createRadialGradient(0, 0, 1, 0, 0, 26);
    lp.addColorStop(0, lightMode ? 'rgba(234,88,12,0.22)' : 'rgba(253,224,71,0.34)');
    lp.addColorStop(0.55, lightMode ? 'rgba(234,88,12,0.09)' : 'rgba(253,224,71,0.14)');
    lp.addColorStop(1, 'rgba(253,224,71,0)');
    gctx.fillStyle = lp;
    gctx.beginPath();
    gctx.arc(0, 0, 26, PI, PI * 2);
    gctx.closePath();
    gctx.fill();
  });
  return cachedPetLanternGroundGlow[key] ?? null;
}

function drawPetLanternGroundGlow(
  c: CanvasRenderingContext2D,
  lx: number,
  groundY: number,
  liftY: number,
  lightMode: boolean
): void {
  const liftAlpha = max(0.2, 1 - max(0, liftY) / 65);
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
    c.ellipse(lx, groundY - 1, 26, 12, 0, PI, PI * 2);
    c.closePath();
    c.fill();
  }
  c.restore();
}

function drawPixelFrame(
  ctx: CanvasRenderingContext2D,
  sprite: PixelSpriteDef,
  rows: readonly string[],
  palette: Readonly<Record<string, string>>,
  lightMode: boolean,
  ox: number,
  oy: number,
  pixel: number,
  frameKey: string
): void {
  const wPx = sprite.w * pixel;
  const hPx = sprite.h * pixel;
  const cached =
    typeof ctx.drawImage === 'function'
      ? getCachedSpriteFrameCanvas(sprite, rows, palette, lightMode, pixel, frameKey)
      : null;
  if (cached) {
    ctx.drawImage(cached, ox, oy, wPx, hPx);
    return;
  }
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

function drawSprite(
  ctx: CanvasRenderingContext2D,
  sprite: PixelSpriteDef,
  lightMode: boolean,
  cx: number,
  bottomY: number,
  pixel: number,
  frameIdx: number,
  opts: DrawSpriteOpts
): PixelActorBox {
  const expr = opts.expr ?? 'normal';
  const useSleepPose = (expr === 'sleep' || Boolean(opts.sitPose)) && Boolean(sprite.sleepFrame);
  const applyHatless = Boolean(opts.hatless) && !useSleepPose && Boolean(sprite.hatlessFrames?.length);
  const rows =
    useSleepPose && sprite.sleepFrame
      ? sprite.sleepFrame
      : applyHatless && sprite.hatlessFrames
        ? sprite.hatlessFrames[frameIdx % sprite.hatlessFrames.length]
        : sprite.frames[frameIdx % sprite.frames.length];
  const palette = lightMode ? sprite.lightPalette : sprite.darkPalette;
  const wPx = sprite.w * pixel;
  const hPx = sprite.h * pixel;
  const ox = rn(cx - wPx / 2);
  const oy = rn(bottomY - hPx + sprite.seatDrop * pixel);
  // All HD pixel sprites are authored facing right (flipX=true mirrors left)
  const renderFlipX = Boolean(opts.flipX);

  // Two-tier crisp 1px pixel contact shadow along the composer top edge
  if (opts.shadowY !== undefined) {
    const lift = max(0, opts.liftAmount ?? 0);
    const shrink = max(0.32, 1 - lift / 48);
    const widthScale = opts.scaleX ? cl(opts.scaleX, 0.85, 1.2) : 1;
    const outerW = max(8, rn(wPx * (useSleepPose ? 0.68 : 0.56) * shrink * widthScale));
    const innerW = max(4, outerW - 4 * pixel);
    const shadowY = rn(opts.shadowY);
    ctx.fillStyle = lightMode
      ? `rgba(28, 36, 52, ${(0.09 * shrink).toFixed(3)})`
      : `rgba(0, 0, 0, ${(0.22 * shrink).toFixed(3)})`;
    ctx.fillRect(rn(cx - outerW / 2), shadowY, outerW, max(2, pixel * 2));
    ctx.fillStyle = lightMode
      ? `rgba(28, 36, 52, ${(0.18 * shrink).toFixed(3)})`
      : `rgba(0, 0, 0, ${(0.38 * shrink).toFixed(3)})`;
    ctx.fillRect(rn(cx - innerW / 2), shadowY, innerW, max(2, pixel * 2));
  }

  ctx.save();
  if (renderFlipX) {
    ctx.translate(rn(cx), 0);
    ctx.scale(-1, 1);
    ctx.translate(-rn(cx), 0);
  }
  const hasSquash =
    opts.scaleX !== undefined &&
    opts.scaleY !== undefined &&
    (abs(opts.scaleX - 1) > 0.02 || abs(opts.scaleY - 1) > 0.02);
  if (hasSquash && opts.scaleX !== undefined && opts.scaleY !== undefined) {
    ctx.translate(rn(cx), rn(bottomY));
    ctx.scale(opts.scaleX, opts.scaleY);
    ctx.translate(-rn(cx), -rn(bottomY));
  }

  const frameKey = useSleepPose
    ? 'sleep'
    : `${applyHatless ? 'h' : ''}${frameIdx % sprite.frames.length}`;
  drawPixelFrame(ctx, sprite, rows, palette, lightMode, ox, oy, pixel, frameKey);

  const sleepDropRows = useSleepPose ? (sprite.sleepEyeOffsetY ?? 2) : 0;
  const ewCols = sprite.eyeWidth ?? 4;
  const ehCols = sprite.eyeHeight ?? 5;
  if (sprite.eyePos) {
    const eyeColor = sprite.visorEyeColor ?? '#1c1514';
    const shineColor = sprite.visorEyeColor ? '#e8fbff' : '#ffffff';
    const eyeW = ewCols * pixel;
    const eyeH = ehCols * pixel;
    const sh = ewCols >= 4 ? 2 * pixel : pixel;
    const lookX = opts.lookX ?? 0;
    const lookY = opts.lookY ?? 0;
    const sleepOffY = sleepDropRows * pixel;

    for (let ei = 0; ei < sprite.eyePos.length; ei += 1) {
      const [ex, ey] = sprite.eyePos[ei];
      const px = ox + ex * pixel;
      const py = oy + ey * pixel + sleepOffY;

      if (expr === 'sleep' || (opts.blink && !opts.blinkHalf)) {
        fillBoxes(ctx, px, py, [[0, rn(eyeH * 0.45), eyeW, max(pixel, rn(sh * 0.8)), eyeColor]]);
      } else if (opts.blinkHalf) {
        fillBoxes(ctx, px, py, [
          [0, pixel, eyeW, max(pixel, eyeH - 2 * pixel), eyeColor],
          [0, pixel, sh, pixel, shineColor],
        ]);
      } else if (opts.starry) {
        const sc = sprite.visorEyeColor ? '#fde047' : eyeColor;
        const midX = rn((eyeW - sh) / 2);
        const midY = rn((eyeH - sh) / 2);
        fillBoxes(ctx, px, py, [
          [midX, 0, sh, eyeH, sc],
          [0, midY, eyeW, sh, sc],
          [midX, midY, sh, sh, shineColor],
        ]);
      } else if (expr === 'happy') {
        fillBoxes(ctx, px, py, [
          [pixel, pixel, max(pixel, eyeW - 2 * pixel), sh, eyeColor],
          [0, pixel + sh, pixel, pixel],
          [eyeW - pixel, pixel + sh, pixel, pixel],
        ]);
      } else if (opts.dizzy || expr === 'dizzy') {
        const c = sprite.visorEyeColor ? '#f87171' : eyeColor;
        fillBoxes(ctx, px, py, [
          [0, 0, sh, sh, c],
          [eyeW - sh, 0, sh, sh],
          [pixel, pixel, max(pixel, eyeW - 2 * pixel), max(pixel, eyeH - 2 * pixel)],
          [0, eyeH - sh, sh, sh],
          [eyeW - sh, eyeH - sh, sh, sh],
        ]);
      } else if (expr === 'angry') {
        const tilt = ei === 0 ? 0 : 1;
        fillBoxes(ctx, px, py, [
          [0, pixel, eyeW, max(pixel, eyeH - pixel), eyeColor],
          [0, tilt * pixel, eyeW, pixel, '#e06060'],
          [ei === 0 ? eyeW - pixel : 0, (1 - tilt) * pixel, pixel, pixel],
        ]);
      } else if (expr === 'smug') {
        fillBoxes(ctx, px, py, [
          [-pixel, pixel, eyeW + 2 * pixel, sh, eyeColor],
          [0, pixel + sh, eyeW, max(pixel, eyeH - pixel - sh)],
          [pixel, pixel + sh, pixel, pixel, shineColor],
        ]);
      } else if (expr === 'shock') {
        fillBoxes(ctx, px, py, [
          [-pixel, -pixel, eyeW + 2 * pixel, eyeH + 2 * pixel, '#1c1514'],
          [0, 0, eyeW, eyeH, lightMode ? '#f8fafc' : '#eef2f7'],
          [pixel, pixel, max(pixel, eyeW - 2 * pixel), max(pixel, eyeH - 2 * pixel), eyeColor],
        ]);
      } else {
        const gx = renderFlipX ? -lookX : lookX;
        const dx = gx > 0 ? pixel : gx < 0 ? -pixel : 0;
        const dy = lookY > 0 ? pixel : 0;
        const boxes: PixBox[] = [[dx, dy, eyeW, eyeH, eyeColor]];
        if (opts.focused) {
          boxes.push([
            dx + (ei === 0 ? pixel : 0),
            dy - pixel,
            max(pixel, eyeW - pixel),
            pixel,
            sprite.visorEyeColor ?? '#351c16',
          ]);
        }
        const hx = dx + (gx < 0 ? 0 : max(0, eyeW - sh));
        const hy = dy;
        boxes.push([hx, hy, sh, sh, opts.overclock || opts.alert ? '#fef08a' : shineColor]);
        fillBoxes(ctx, px, py, boxes);
      }
    }

    // Crisp dark-rimmed 16-bit pixel reading glasses with sweeping white lens glare
    if (opts.readingGlasses && !useSleepPose && sprite.eyePos.length >= 2) {
      const [lx, ly] = sprite.eyePos[0];
      const [rx] = sprite.eyePos[1];
      const rim = '#1e293b';
      const glass = 'rgba(186, 230, 253, 0.36)';
      const gx1 = ox + (lx - 2) * pixel;
      const gx2 = ox + (rx - 2) * pixel;
      const gy = oy + (ly - 2) * pixel;
      const fw = (ewCols + 4) * pixel;
      const fh = (ehCols + 3) * pixel;
      const glint = (opts.glintStep ?? 0) % 14;
      for (const gx of [gx1, gx2]) {
        fillBoxes(ctx, gx, gy, [
          [0, 0, fw, pixel, rim],
          [0, fh - pixel, fw, pixel, rim],
          [0, 0, pixel, fh, rim],
          [fw - pixel, 0, pixel, fh, rim],
          [pixel, pixel, fw - 2 * pixel, fh - 2 * pixel, glass],
        ]);
        if (glint < 3) {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(gx + (1 + glint * 2) * pixel, gy + pixel, sh, sh);
        }
      }
      const bridgeX = gx1 + fw;
      const bridgeW = gx2 - bridgeX;
      if (bridgeW > 0) {
        ctx.fillStyle = rim;
        ctx.fillRect(bridgeX, gy + 2 * pixel, bridgeW, pixel * 2);
      }
    }
  }

  ctx.restore();
  const topY = oy + ((applyHatless ? 8 : sprite.headY) + sleepDropRows) * pixel;
  const localHeadDx = (sprite.headX - sprite.w / 2) * pixel;
  const headDx = renderFlipX ? -localHeadDx : localHeadDx;
  const eyeY = oy + ((sprite.eyePos?.[0]?.[1] ?? sprite.headY + 5) + sleepDropRows) * pixel;
  const eyeSpan =
    sprite.eyePos && sprite.eyePos.length >= 2
      ? (sprite.eyePos[1][0] + ewCols - sprite.eyePos[0][0]) * pixel
      : 12 * pixel;
  return {
    topY,
    headX: rn(cx + headDx),
    floorY: rn(bottomY),
    builtInHat: Boolean(sprite.builtInHat) && !applyHatless,
    eyeY,
    eyeSpan,
    sleep: useSleepPose,
  };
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
  box: PixelActorBox,
  cx: number,
  dir: 1 | -1,
  tSec: number,
  lightMode: boolean
) {
  if (!prop) return;
  const { topY, headX, floorY, eyeY, eyeSpan } = box;
  const r = rn;
  if (prop === 'anger') {
    fillBoxes(c, r(headX + 10), r(topY - 9 + sin(tSec * 16) * 1.4), [
      [0, 0, 3, 3, '#e56b6f'], [5, 0, 3, 3], [2, 2, 3, 3], [0, 5, 3, 3], [5, 5, 3, 3],
      [1, 1, 1, 1, '#fecaca'], [6, 1, 1, 1],
    ]);
  } else if (prop === 'heart') {
    fillBoxes(c, r(headX + 11), r(topY - 10 + sin(tSec * 7) * 1.6), [
      [-4, 0, 3, 3, '#9f1239'], [1, 0, 3, 3], [-3, 2, 6, 3], [-1, 5, 2, 2],
      [-3, 1, 2, 2, '#f472b6'], [1, 1, 2, 2], [-2, 2, 4, 2], [-1, 4, 2, 1], [-3, 1, 1, 1, '#ffe4e6'],
    ]);
  } else if (prop === 'sweat') {
    fillBoxes(c, r(headX + 12), r(topY - 2 + ((tSec * 9) % 5)), [
      [1, 0, 2, 1, '#1d4ed8'], [0, 1, 4, 5], [1, 6, 2, 1],
      [1, 1, 2, 5, '#60a5fa'], [1, 2, 1, 2, '#e0f2fe'],
    ]);
  } else if (prop === 'coffee') {
    drawPxCoffee(c, r(cx + dir * 15 - (dir < 0 ? 10 : 0)), r(floorY - 13), '#34d399');
  } else if (prop === 'flag') {
    fillBoxes(c, r(cx + 13), r(floorY - 24 + sin(tSec * 11) * 1.8), [
      [0, 0, 1, 13, '#64748b'], [1, 0, 8, 6, '#14532d'], [2, 1, 6, 4, '#34d399'], [2, 1, 3, 2, '#a7f3d0'],
    ]);
  } else if (prop === 'hat') {
    fillBoxes(c, r(headX - 8), r(topY - 7 + sin(tSec * 10) * 0.8), [
      [6, -2, 4, 3, '#212f40'], [2, 0, 12, 8], [0, 5, 16, 4],
      [7, -1, 2, 2, '#f4f7fb'], [3, 1, 10, 4, '#c76c6e'], [5, 1, 1, 4, '#e6a49d'], [9, 1, 1, 4],
      [1, 6, 14, 2, '#e6a49d'], [3, 6, 2, 1, '#c76c6e'], [7, 6, 2, 1], [11, 6, 2, 1],
    ]);
  } else if (prop === 'shades') {
    const g = floor(tSec * 3) % 2 === 0 ? 0 : 1;
    const sw = max(13, eyeSpan + 2);
    const lw = rn((sw - 3) / 2);
    fillBoxes(c, r(headX - sw / 2), r(eyeY - 1), [
      [0, 0, sw, 2, '#0f172a'], [1, 1, lw, 5], [sw - 1 - lw, 1, lw, 5],
      [2 + g, 2, 2, 1, 'rgba(255,255,255,0.85)'], [sw - lw + g, 2, 2, 1],
    ]);
  } else if (prop === 'pot') {
    fillBoxes(c, r(headX - 10), r(topY - 11 + sin(tSec * 6) * 0.8), [
      [2, 2, 16, 8, '#111827'], [0, 8, 20, 3], [5, 0, 10, 2],
      [19, 6, 5, 3, '#374151'], [4, 3, 5, 2, '#6b7280'], [3, 5, 2, 2],
    ]);
  } else if (prop === 'bug') {
    const ls = floor(tSec * 12) % 2;
    fillBoxes(c, r(headX + sin(tSec * 11) * 4 - 6), r(topY - 13 + cos(tSec * 14) * 1.5), [
      [-1, 2 + ls, 2, 1, '#1f2937'], [-1, 6 - ls, 2, 1], [11, 2 - ls, 2, 1], [11, 6 + ls, 2, 1],
      [2, 0, 8, 10], [1, 2, 10, 6], [2, 2, 8, 6, '#ef4444'],
      [5, 2, 2, 6, '#111827'], [3, 4, 2, 2], [7, 4, 2, 2], [3, 2, 1, 1, '#fca5a5'],
    ]);
  } else if (prop === 'keyboard') {
    const kx = r(cx + (dir > 0 ? 12 : -27));
    const ky = r(floorY - 7);
    const activeKey = floor(tSec * 16) % 4;
    fillBoxes(c, kx, ky, [
      [0, 0, 15, 6, lightMode ? '#334155' : '#1e293b'],
      [1, 1, 13, 4, lightMode ? '#cbd5e1' : '#94a3b8'],
    ]);
    for (let k = 0; k < 4; k += 1) {
      c.fillStyle = k === activeKey ? '#38bdf8' : '#334155';
      c.fillRect(kx + 2 + k * 3, ky + 2, 2, 2);
    }
  } else if (prop === 'megaphone') {
    const wave = floor(tSec * 10) % 2;
    const wx = dir > 0 ? 12 + wave * 2 : -3 - wave * 2;
    fillBoxes(c, r(cx + (dir > 0 ? 13 : -22)), r(topY + 3), [
      [0, 2, 10, 4, '#334155'], [1, 3, 8, 2, '#f8fafc'],
      [dir > 0 ? 7 : 0, 0, 4, 8, '#f59e0b'], [dir > 0 ? 8 : 1, 1, 2, 6, '#fde68a'],
      [dir > 0 ? 2 : 6, 6, 2, 4, '#475569'],
      [wx, 0, 2, 2, '#fbbf24'], [wx + (dir > 0 ? 1 : -1), 3, 2, 2], [wx, 6, 2, 2],
    ]);
  } else if (prop === 'flame') {
    const fl = floor(tSec * 14) % 2;
    fillBoxes(c, r(headX - 5), r(topY - 11), [
      [1, 3, 8, 7, '#b91c1c'], [2, 3, 6, 6, '#ef4444'], [fl ? 2 : 4, 0, 4, 4],
      [3, 4, 4, 5, '#f97316'], [fl ? 4 : 3, 2, 2, 3], [4, 6, 2, 3, '#fde047'],
    ]);
  }
}

function drawSteamingMug(c: CanvasRenderingContext2D, ox: number, oy: number, step: number) {
  fillBoxes(c, ox, oy, [
    [0, 0, 10, 10, '#334155'],
    [2, 2, 6, 6, '#f8fafc'],
    [2, 2, 6, 2, '#78350f'],
    [10, 2, 3, 2, '#475569'],
    [11, 4, 2, 2, '#475569'],
    [10, 6, 3, 2, '#475569'],
    [3 + (step === 1 ? 2 : 0), -3 - step * 2, 2, 2, '#cbd5e1'],
    [6 - (step === 2 ? 2 : 0), -6 - ((step + 1) % 3) * 2, 2, 2, '#94a3b8'],
  ]);
}

function drawSidekickWorkProp(
  c: CanvasRenderingContext2D,
  id: 1 | 2,
  mood: PetMood,
  box: PixelActorBox,
  cx: number,
  dir: 1 | -1,
  tSec: number,
  leadX: number
) {
  const r = rn;
  const f = floor(tSec * 8);
  const sideX = (w: number) => r(dir > 0 ? cx + 15 : cx - 15 - w);
  const toLeadDir: 1 | -1 = leadX >= cx ? 1 : -1;

  if (id === 2) {
    // Left Wingman (Beanie Penguin Pip): magnifying glass / coffee / traffic light / fire extinguisher
    if (mood === 'thinking' || mood === 'tool_read') {
      const gx = r(cx + toLeadDir * 16 + sin(tSec * 4.5) * 2 - 5);
      const gy = r(box.topY + 4);
      fillBoxes(c, gx, gy, [
        [0, 0, 10, 10, '#334155'],
        [2, 2, 6, 6, '#bae6fd'],
        [2, 2, 2, 2, '#ffffff'],
        [toLeadDir > 0 ? -2 : 8, 10, 4, 4, '#92400e'],
      ]);
    } else if (mood === 'tool_edit' || mood === 'streaming' || mood === 'sleep') {
      const mx = r(mood === 'sleep' ? cx - 24 : cx + toLeadDir * 16 - (toLeadDir < 0 ? 11 : 0));
      drawSteamingMug(c, mx, r(box.floorY - 11), floor(f / 3) % 3);
    } else if (mood === 'tool_cmd' || mood === 'tool_web') {
      const tx = r(cx + toLeadDir * 16 - 3);
      const ph = f % 6;
      fillBoxes(c, tx, r(box.floorY - 24), [
        [2, 12, 2, 12, '#475569'],
        [0, 0, 6, 14, '#1e293b'],
        [2, 2, 2, 2, ph < 2 ? '#ef4444' : '#450a0a'],
        [2, 6, 2, 2, ph >= 2 && ph < 4 ? '#fbbf24' : '#451a03'],
        [2, 10, 2, 2, ph >= 4 ? '#34d399' : '#064e3b'],
      ]);
    } else if (mood === 'error') {
      // Iconic red pixel fire extinguisher spraying white foam toward Boss!
      const ex = r(cx + toLeadDir * 15 - (toLeadDir < 0 ? 8 : 0));
      const ey = r(box.floorY - 15);
      const spray1 = toLeadDir * (12 + (f % 6) * 2);
      const spray2 = toLeadDir * (18 + ((f + 3) % 7) * 2);
      fillBoxes(c, ex, ey, [
        [0, 2, 8, 14, '#7f1d1d'],
        [2, 4, 4, 10, '#ef4444'],
        [2, 0, 4, 2, '#94a3b8'],
        [toLeadDir > 0 ? 6 : -4, 2, 6, 2, '#1e293b'],
        [spray1, (f % 2) * -2, 6, 4, '#f1f5f9'],
        [spray2, (f % 2) * 2 - 2, 4, 4, '#cbd5e1'],
      ]);
    }
    return;
  }

  // Right Wingman (Lavender Cat Mochi): handbook / glowing { } code block / wrench / alert / '?' sign
  if (mood === 'thinking' || mood === 'tool_read') {
    const bx = sideX(12);
    fillBoxes(c, bx, r(box.floorY - 12), [
      [0, 0, 12, 10, '#475569'],
      [2, 2, 4, 6, '#f8fafc'],
      [6, 2, 4, 6, '#e2e8f0'],
      ...(f % 4 < 2 ? ([[2, 4, 3, 2, '#60a5fa']] as PixBox[]) : []),
    ]);
  } else if (mood === 'tool_edit' || mood === 'streaming') {
    const by = r(box.topY - 16 + (f % 4 < 2 ? 0 : 2));
    fillBoxes(c, r(box.headX - 9), by, [
      [0, 0, 18, 12, '#1e293b'],
      [2, 2, 14, 8, '#0f172a'],
      [4, 4, 2, 4, '#67e8f9'],
      [8, 4, 2, 2, '#c084fc'],
      [12, 4, 2, 4, '#67e8f9'],
    ]);
  } else if (mood === 'tool_cmd' || mood === 'tool_web') {
    const wx = sideX(8);
    const wy = r(box.topY - 4 + (f % 4 < 2 ? 0 : 2));
    fillBoxes(c, wx, wy, [
      [2, 2, 4, 12, '#cbd5e1'],
      [0, 0, 8, 4, '#94a3b8'],
      [2, 0, 4, 2, '#0f172a'],
    ]);
  } else if (mood === 'error') {
    fillBoxes(c, r(box.headX - 2), r(box.topY - 14), [
      [0, 0, 4, 6, '#f87171'],
      [0, 8, 4, 2, '#f87171'],
      [10, 4, 4, 6, '#38bdf8'],
    ]);
  } else if (mood === 'waiting') {
    const qy = r(box.topY - 16 + (f % 4 < 2 ? 0 : 2));
    fillBoxes(c, r(box.headX - 5), qy, [
      [4, 10, 2, 6, '#78350f'],
      [0, 0, 10, 10, '#f59e0b'],
      [2, 2, 6, 2, '#1e1b18'],
      [6, 4, 2, 2, '#1e1b18'],
      [4, 6, 2, 2, '#1e1b18'],
    ]);
  }
}

function drawPxCoffee(c: CanvasRenderingContext2D, ox: number, oy: number, straw: string) {
  fillBoxes(c, ox, oy, [
    [-1, -1, 12, 12, '#241e1a'], [0, 2, 10, 8, '#e5ebf5'], [1, 3, 8, 6, '#8b5e3c'],
    [1, 3, 8, 2, '#d4b08c'], [-1, 0, 12, 2, '#f8fafc'], [6, -4, 2, 4, straw],
  ]);
}

function drawToy(
  c: CanvasRenderingContext2D,
  toy: ToyEntity,
  floorY: number,
  nowMs: number,
  lightMode: boolean
) {
  const fade = min(1, max(0, (toy.expiresAt - nowMs) / 900));
  const cx = rn(toy.x);
  const cy = rn(floorY - toy.y - 5);
  const shrink = max(0.35, 1 - toy.y / 50);

  c.save();
  c.globalAlpha = fade;
  c.fillStyle = lightMode ? 'rgba(28,36,52,0.16)' : 'rgba(0,0,0,0.34)';
  c.fillRect(rn(cx - 5 * shrink), rn(floorY + 2), rn(10 * shrink), 2);

  if (toy.kind === 'yarn') {
    const ph = floor(abs(toy.spin) * 2) % 2;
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
    drawPxCoffee(c, cx - 5, cy - 5, '#5fb896');
  }
  c.restore();
}

function drawPaperPlanes(c: CanvasRenderingContext2D, planes: readonly PaperPlane[], lightMode: boolean) {
  for (const pl of planes) {
    const fade = max(0, 1 - pl.life / pl.maxLife);
    c.save();
    for (let i = 0; i < pl.trail.length; i += 1) {
      const tr = pl.trail[i];
      c.globalAlpha = fade * ((i + 1) / pl.trail.length) * 0.45;
      c.fillStyle = lightMode ? '#6b85b8' : '#8ea8db';
      c.fillRect(rn(tr.x), rn(tr.y), 2, 2);
    }
    c.globalAlpha = fade;
    const px = rn(pl.x);
    const py = rn(pl.y);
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

const FLYING_PROP_BOXES: Readonly<Record<PetFlyingPropKind, readonly PixBox[]>> = {
  pot: [[-6, -3, 12, 6, '#111827'], [-8, 1, 16, 2], [6, 0, 4, 2, '#4b5563'], [-4, -2, 3, 2, '#9ca3af']],
  hat: [[-5, -3, 10, 6, '#253242'], [-4, -2, 8, 3, '#d16b6b'], [-1, -5, 3, 2, '#f1f5f9']],
  fish: [[-5, -2, 10, 4, '#3b2e26'], [-4, -1, 7, 2, '#e8cba0'], [3, -2, 2, 4, '#b58752']],
  snowball: [[-3, -3, 6, 6, '#93c5fd'], [-2, -2, 4, 4, '#ffffff']],
  code_block: [[-4, -3, 8, 6, '#34d399'], [-2, -1, 4, 2, '#d1fae5']],
  paper: [[-3, -3, 6, 6, '#e2e8f0'], [-2, -1, 4, 2, '#94a3b8']],
};
const FLYING_PROP_LIGHT: Readonly<Partial<Record<PetFlyingPropKind, readonly PixBox[]>>> = {
  snowball: [[-3, -3, 6, 6, '#64748b'], [-2, -2, 4, 4, '#ffffff']],
  code_block: [[-4, -3, 8, 6, '#0f766e'], [-2, -1, 4, 2, '#ccfbf1']],
  paper: [[-3, -3, 6, 6, '#cbd5e1'], [-2, -1, 4, 2, '#64748b']],
};

function drawFlyingProps(
  c: CanvasRenderingContext2D,
  props: readonly FlyingProp[],
  lightMode: boolean
) {
  for (const fp of props) {
    fillBoxes(c, rn(fp.x), rn(fp.y), (lightMode && FLYING_PROP_LIGHT[fp.kind]) || FLYING_PROP_BOXES[fp.kind]);
  }
}

function drawAmbientActorProps(
  c: CanvasRenderingContext2D,
  id: 0 | 1 | 2,
  box: PixelActorBox,
  cx: number,
  dir: 1 | -1,
  tSec: number,
  nowMs: number,
  lightMode: boolean,
  link: PetAmbientLinkState,
  _hasNightCoffee: boolean,
  _isIdle: boolean,
  handheldDir: 1 | -1 = dir,
  activeProp: PetActorProp = null
): void {
  const theme = link.theme;
  if (!theme) return;
  const { topY, headX, floorY, builtInHat, sleep } = box;
  const headBusy = activeProp === 'hat' || activeProp === 'pot';
  const r = rn;
  const lm = (a: string, b: string): string => (lightMode ? a : b);
  const bx = (x: number, y: number, list: readonly PixBox[]) => fillBoxes(c, r(x), r(y), list);
  const neckY = floorY - (sleep ? 8 : 9);
  const pxScarf = (outlineCol: string, c1: string, c2: string, tip: string, flut: number) => {
    const tx = -dir * 8;
    bx(headX, neckY, [
      [-7, 0, 14, 4, outlineCol],
      [-6, 1, 12, 2, c1],
      [-4, 1, 2, 2, c2],
      [2, 1, 2, 2, c2],
      [tx - 2, 2 + flut, 4, 3, outlineCol],
      [tx - 1, 2 + flut, 2, 2, c1],
      [tx - 1, 4 + flut, 2, 1, tip],
    ]);
  };

  if (theme === 'lantern') {
    if (id === 0) {
      const d = handheldDir;
      const sw = r(sin(tSec * 2.5));
      const poleX = r(cx + d * 12);
      const poleY = r(floorY - 13);
      const lx = r(cx + d * 20) + sw;
      const ly = r(floorY - 16);
      bx(poleX, poleY, [
        [0, 0, 2, 1, '#b45309'],
        [d * 2, -2, 2, 2, '#d97706'],
        [d * 4, -4, 3, 1, '#f59e0b'],
      ]);
      const g = typeof c.drawImage === 'function' ? getPetLanternGlowSprite() : null;
      if (g) c.drawImage(g, lx - 10, ly - 9, 24, 24);
      bx(lx, ly, [
        [-2, -1, 4, 1, '#f59e0b'],
        [-3, 0, 6, 6, '#7f1d1d'],
        [-2, 1, 4, 4, '#ef4444'],
        [-1, 2, 2, 2, '#fde047'],
        [-2, 6, 4, 1, '#f59e0b'],
        [-1, 7, 2, 2, '#dc2626'],
      ]);
    } else {
      bx(headX, neckY + 1, [
        [-3, 0, 7, 3, '#7f1d1d'],
        [-2, 1, 2, 1, '#ef4444'],
        [1, 1, 2, 1, '#ef4444'],
        [0, 1, 1, 1, '#facc15'],
      ]);
    }
    return;
  }

  if (theme === 'winter') {
    if (id === 0) {
      pxScarf('#3d2525', lm('#dc2626', '#ef4444'), '#f8fafc', '#f8fafc', floor(tSec * 2.8) % 2);
    } else if (id === 1 && !headBusy) {
      bx(headX, topY - 1, [
        [-9, 3, 3, 5, '#1e3a5f'], [-8, 4, 2, 3, '#93c5fd'],
        [6, 3, 3, 5, '#1e3a5f'], [6, 4, 2, 3, '#93c5fd'],
        [-7, 0, 14, 2, '#e0f2fe'],
      ]);
    } else if (!headBusy) {
      bx(headX, topY - 3, [[-1, 0, 3, 1, '#e0f2fe'], [0, -1, 1, 3]]);
    }
    return;
  }

  if (theme === 'ginkgo') {
    if (!headBusy) {
      bx(headX + (id === 0 ? -dir * 3 : dir * 3), topY - 3, [
        [-3, -2, 7, 4, '#78350f'],
        [-2, -2, 5, 2, lm('#d97706', '#facc15')],
        [-1, 0, 3, 1, '#fef08a'],
        [0, 1, 1, 2, '#92400e'],
      ]);
    }
    return;
  }

  if (theme === 'fireflies') {
    if (id === 0) {
      const fx = headX + cos(tSec * 1.9) * 14;
      const fy = topY - 6 + sin(tSec * 2.7) * 4;
      c.save();
      c.globalAlpha = (0.55 + 0.45 * sin(tSec * 4.2)) * 0.42;
      bx(fx, fy, [[-2, -2, 5, 5, lm('#d97706', '#fde047')]]);
      c.globalAlpha = 0.95;
      bx(fx, fy, [[0, 0, 2, 2, '#fef9c3']]);
      c.restore();
    }
    return;
  }

  if (theme === 'christmas') {
    if (builtInHat) {
      // Penguin wears a knit beanie: add 1px-outlined festive scarf + gold bell + beanie holly sprig
      pxScarf('#212f40', lm('#dc2626', '#ef4444'), lm('#15803d', '#22c55e'), '#facc15', floor(tSec * 2.5) % 2);
      bx(headX, neckY + 2, [[-1, 0, 2, 2, '#facc15'], [-1, 0, 1, 1, '#fef9c3']]);
      if (!headBusy) {
        const hx = headX - dir * 5;
        bx(hx, topY + 2, [
          [-2, 0, 4, 3, '#14532d'],
          [-1, 0, 3, 2, lm('#15803d', '#22c55e')],
          [1, 1, 2, 2, '#ef4444'],
          [1, 1, 1, 1, '#fca5a5'],
        ]);
      }
      return;
    }
    if (headBusy) return;
    const hatFrame = floor(tSec * 2.4 + id * 0.7) & 1;
    const hatRows = PET_SANTA_HAT_SPRITE.frames[hatFrame];
    const hatPal = lightMode ? PET_SANTA_HAT_SPRITE.lightPalette : PET_SANTA_HAT_SPRITE.darkPalette;
    c.save();
    if (dir < 0) {
      c.translate(headX, 0);
      c.scale(-1, 1);
      c.translate(-headX, 0);
    }
    drawPixelFrame(
      c,
      PET_SANTA_HAT_SPRITE,
      hatRows,
      hatPal,
      lightMode,
      r(headX - 10),
      r(topY - (sleep ? 10 : 9)),
      1,
      `sh${hatFrame}`
    );
    c.restore();
    return;
  }

  if (theme === 'fireworks') {
    if (id === 0) {
      const d = handheldDir;
      const sx = r(cx + d * 19);
      const sy = r(floorY - 21);
      bx(cx + d * 11, floorY - 12, [
        [0, 0, 2, 1, '#94a3b8'],
        [d * 2, -2, 2, 2, '#cbd5e1'],
        [d * 4, -5, 2, 3, '#e2e8f0'],
        [d * 6, -7, 2, 2, '#f8fafc'],
      ]);
      const g = typeof c.drawImage === 'function' ? getPetLanternGlowSprite() : null;
      if (g) c.drawImage(g, sx - 10, sy - 10, 20, 20);
      const ph = floor(tSec * 8) % 3;
      const spCol = ph === 0 ? '#fde047' : ph === 1 ? '#fb7185' : '#ffffff';
      bx(sx, sy, [
        [-1, -1, 3, 3, '#ffffff'],
        [0, -4 + (ph === 1 ? 1 : 0), 1, 2, spCol],
        [0, 3 - (ph === 2 ? 1 : 0), 1, 2, spCol],
        [-4 + (ph === 2 ? 1 : 0), 0, 2, 1, '#fde047'],
        [3 - (ph === 0 ? 1 : 0), 0, 2, 1, '#fde047'],
        [-3, -3, 1, 1, ph === 0 ? '#fb7185' : '#c084fc'],
        [3, -3, 1, 1, ph === 1 ? '#fde047' : '#fb7185'],
      ]);
    } else if (!headBusy) {
      const tw = floor(tSec * 5 + id) % 2;
      bx(headX, topY - 4, [
        [0, -2, 1, 5, tw ? '#fde047' : '#fb7185'],
        [-2, 0, 5, 1],
        [0, 0, 1, 1, '#ffffff'],
      ]);
    }
    return;
  }

  if (theme === 'halloween') {
    if (builtInHat) {
      pxScarf('#1e1b4b', lm('#6d28d9', '#7c3aed'), '#f97316', '#fde047', floor(tSec * 2.5) % 2);
      return;
    }
    if (!headBusy) {
      const tipX = dir > 0 ? -3 : 0;
      bx(headX, topY, [
        [-10, -2, 20, 3, '#1e1b4b'],
        [-9, -1, 18, 1, lm('#5b21b6', '#6d28d9')],
        [-7, -5, 14, 3, '#1e1b4b'],
        [-6, -4, 12, 2, '#f97316'],
        [-1, -4, 3, 2, '#fde047'],
        [-5, -8, 10, 3, '#1e1b4b'],
        [-4, -7, 8, 2, lm('#5b21b6', '#7c3aed')],
        [-3, -10, 6, 2, '#1e1b4b'],
        [-2, -10, 4, 2, lm('#5b21b6', '#7c3aed')],
        [tipX, -12, 3, 2, '#1e1b4b'],
        [tipX + 1, -11, 1, 1, '#a78bfa'],
      ]);
    }
    return;
  }

  if (theme === 'dragonboat') {
    if (builtInHat) {
      pxScarf('#14532d', lm('#15803d', '#22c55e'), '#fde047', '#ef4444', floor(tSec * 2.4) % 2);
      return;
    }
    if (!headBusy) {
      const tasX = -dir * 10;
      const flut = floor(tSec * 3.2 + id) % 2;
      bx(headX, topY, [
        [-11, -1, 22, 2, '#14532d'],
        [-10, -1, 20, 1, lm('#16a34a', '#4ade80')],
        [-8, -3, 16, 2, '#14532d'],
        [-7, -3, 14, 1, lm('#22c55e', '#86efac')],
        [-5, -5, 10, 2, '#14532d'],
        [-4, -5, 8, 1, lm('#16a34a', '#4ade80')],
        [-2, -7, 4, 2, '#14532d'],
        [-1, -6, 2, 1, '#fde047'],
        [tasX, 1, 2, 3 + flut, '#ef4444'],
        [tasX, 1, 2, 1, '#fde047'],
      ]);
    }
    return;
  }

  if (theme === 'hearth') {
    if (id === 0) {
      const d = handheldDir;
      const mx = r(cx + d * 18);
      const my = r(floorY - 17);
      const st = floor(tSec * 3.2) % 3;
      bx(cx + d * 11, floorY - 10, [
        [0, 0, 2, 1, '#78350f'],
        [d * 2, -2, 2, 2, '#92400e'],
        [d * 4, -4, 2, 2, '#b45309'],
      ]);
      bx(mx, my, [
        [-3, -2, 6, 5, '#451a03'],
        [-2, -1, 4, 3, '#fffbeb'],
        [d > 0 ? 1 : -2, -1, 1, 3, '#d97706'],
        [0, -4 - st * 2, 2, 1, lm('rgba(180,83,9,0.48)', 'rgba(254,243,199,0.68)')],
      ]);
    } else {
      pxScarf('#431407', lm('#c2410c', '#ea580c'), '#fbbf24', '#fef3c7', floor(tSec * 2.6 + id) % 2);
    }
    return;
  }

  if (theme === 'jellyfish') {
    const jx = headX + sin(tSec * 1.6 + id * 1.4) * 3;
    const jy = topY - (id === 0 ? 11 : 9) + sin(tSec * 2.4 + id) * 2;
    const wv = floor(tSec * 4 + id) % 2;
    c.save();
    c.globalAlpha = 0.88;
    if (id === 0) {
      bx(jx, jy, [
        [-4, -2, 8, 3, lm('#6d28d9', '#a78bfa')],
        [-3, -4, 6, 2, lm('#c026d3', '#f0abfc')],
        [-2, -3, 2, 1, '#ffffff'],
        [-3 + wv, 1, 1, 3, '#67e8f9'],
        [0, 1, 1, 4, '#f0abfc'],
        [2 - wv, 1, 1, 3, '#67e8f9'],
      ]);
    } else {
      bx(jx, jy, [
        [-3, -2, 6, 2, lm('#7c3aed', '#c4b5fd')],
        [-2, -3, 4, 1, '#f0abfc'],
        [-1, -2, 1, 1, '#ffffff'],
        [-2 + wv, 0, 1, 2, '#67e8f9'],
        [1 - wv, 0, 1, 2, '#67e8f9'],
      ]);
    }
    c.restore();
    return;
  }

  if (theme === 'valentine') {
    if (builtInHat) {
      bx(headX, neckY + 1, [
        [-4, 0, 9, 4, '#4c0519'],
        [-3, 1, 3, 2, lm('#be123c', '#f43f5e')],
        [1, 1, 3, 2, lm('#be123c', '#f43f5e')],
        [0, 1, 1, 2, '#fde047'],
      ]);
    } else if (!headBusy) {
      bx(headX + dir * 4, topY - 2, [
        [-4, -2, 9, 4, '#4c0519'],
        [-3, -1, 3, 2, lm('#be123c', '#f43f5e')],
        [1, -1, 3, 2, lm('#be123c', '#f43f5e')],
        [0, -1, 1, 2, '#fde047'],
        [-2, -1, 1, 1, '#fda4af'],
        [2, -1, 1, 1, '#fda4af'],
      ]);
    }
    if (id === 0) {
      const cyc = (tSec * 0.45) % 1;
      const al = sin(cyc * PI) * 0.85;
      if (al > 0.14) {
        c.save();
        c.globalAlpha = al;
        bx(headX - dir * 8 + sin(tSec * 2.5) * 2, topY - 6 - cyc * 10, [
          [-2, -1, 2, 1, '#f43f5e'],
          [1, -1, 2, 1, '#f43f5e'],
          [-2, 0, 5, 1, '#fb7185'],
          [-1, 1, 3, 1, '#f43f5e'],
          [0, 2, 1, 1, '#be123c'],
        ]);
        c.restore();
      }
    }
  }

  const until = link.headPetalUntil[id] ?? 0;
  if ((theme === 'sakura' || theme === 'osmanthus' || theme === 'valentine') && nowMs < until && !headBusy) {
    c.save();
    c.globalAlpha = min(1, (until - nowMs) / 700);
    bx(
      headX,
      topY - 3,
      theme === 'sakura'
        ? [
            [-3, 0, 6, 4, '#9d174d'],
            [-2, -1, 4, 1, lm('#f472b6', '#fbcfe8')],
            [-3, 1, 6, 2, '#f9a8d4'],
            [-2, 3, 4, 1, '#f472b6'],
            [-1, 1, 2, 1, '#fef08a'],
          ]
        : theme === 'valentine'
          ? [
              [-3, -1, 6, 4, '#881337'],
              [-2, -1, 4, 2, lm('#e11d48', '#fb7185')],
              [-1, 1, 2, 2, '#be123c'],
              [-1, -1, 1, 1, '#ffe4e6'],
            ]
          : [
              [-2, -1, 5, 5, '#92400e'],
              [0, -2, 1, 7, lm('#d98a14', '#fcd34d')],
              [-2, 1, 5, 1],
              [0, 1, 1, 1, '#fef9c3'],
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
  const dpr = min(window.devicePixelRatio || 1, 3);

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

  let trackW = cl(rn(stageEl.clientWidth || 680), 240, 1200);
  let trackInitialized = stageEl.clientWidth > 0;

  const nowInit = nowT();
  const makeActor = (id: 0 | 1 | 2, initX: number): ActorEntity => ({
    id,
    x: initX,
    vx: 0,
    y: 0,
    vy: 0,
    facing: id === 0 ? -1 : 1,
    squash: 0,
    sqv: 0,
    b: 'stand',
    tx: initX,
    bu: nowInit + 1_600 + id * 950,
    fo: null,
    expr: 'normal',
    eu: 0,
    prop: null,
    pu: 0,
    hatless: false,
    pat: 0,
    spi: 0,
    ku: 0,
    ap: id * 1.15,
    nb: nowInit + 1_800 + rnd() * 2_800,
    bl: 0,
    sk: null,
    sn: null,
    sp: 0,
    rt: null,
    ra: 0,
    si: 0,
    ld: 0,
    pf: id === 0 ? -1 : 1,
    wp: id * 1.15,
  });

  const actors: [ActorEntity, ActorEntity, ActorEntity] = [
    makeActor(0, trackW - 102),
    makeActor(1, trackW - 34),
    makeActor(2, trackW - 170),
  ];
  const lastActorHeadGeo: [
    { headDx: number; headH: number } | null,
    { headDx: number; headH: number } | null,
    { headDx: number; headH: number } | null,
  ] = [null, null, null];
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
  const emitPulse = (level: 1 | 2, x: number, kind?: PetLivePulseKind) => {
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
  let nextSocialAtMs = nowInit + 5_500 + rnd() * 4_500;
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
  const activeActorCount = (): number => min(3, 1 + derived.sidekickCount);
  const clX = (x: number) => cl(x, 28, trackW - 28);

  const clampWork = (x: number, dir: 1 | -1) => {
    workFormation = { anchorX: clampPetWorkAnchor(x, dir, activeActorCount(), trackW), dir };
  };

  const ensureWorkFormation = (): PetWorkFormation => {
    if (workFormation) return workFormation;
    const count = activeActorCount();
    workFormation = resolvePetWorkFormation(actors.slice(0, count).map((a) => a.x), trackW, actors[0].facing);
    return workFormation;
  };

  const anchorLeadWorkHere = () => {
    const leadX = actors[0].x;
    clampWork(leadX, leadX < trackW * 0.35 ? 1 : leadX > trackW * 0.65 ? -1 : actors[0].facing);
  };

  const getLeadPropDir = (): 1 | -1 => {
    if (workFormation) return workFormation.dir;
    return actors[0].x < 48 ? 1 : -1;
  };

  const getPlayBounds = (expanded = false): { minX: number; maxX: number } => {
    const maxX = max(40, trackW - 28);
    if (config.motion === 'dock') {
      if (expanded || skitActive || activeToy !== null || fileDragActive) {
        return {
          minX: cl(rn(trackW * 0.18), 28, trackW - 214),
          maxX,
        };
      }
      return { minX: max(28, trackW - 214), maxX };
    }
    return { minX: 28, maxX };
  };

  const returnDockedActorsIfNeeded = (nowMs: number) => {
    if (config.motion !== 'dock' || skitActive || activeToy !== null || isWorkMood()) return;
    const { minX, maxX } = getPlayBounds(false);
    for (const a of actors) {
      if (a.b === 'dragged' || a.b === 'tossed' || a.b === 'revenge') continue;
      if (a.x < minX) {
        a.tx = minX + 12 + rnd() * max(16, maxX - minX - 24);
        a.b = 'wander';
        a.bu = nowMs + 6_500;
      }
    }
  };

  const resizeCanvas = (force = false, widthHint?: number) => {
    const measured = rn(
      widthHint && Number.isFinite(widthHint) && widthHint > 0
        ? widthHint
        : stageEl.clientWidth || 0
    );
    const nextW = cl(measured || trackW, 160, 1200);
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
      actors[0].x = max(28, trackW - 102);
      actors[1].x = max(28, trackW - 34);
      actors[2].x = max(28, trackW - 170);
      for (const a of actors) a.tx = a.x;
      workFormation = null;
    } else {
      for (const a of actors) {
        a.x = clX(a.x);
        a.tx = clX(a.tx);
      }
      if (workFormation) clampWork(workFormation.anchorX, workFormation.dir);
    }
  };

  const syncHitboxes = () => {
    const count = activeActorCount();
    const posChanged =
      abs(actors[0].x - lastReportedPos[0]) > 0.8 ||
      abs(actors[1].x - lastReportedPos[1]) > 0.8 ||
      abs(actors[2].x - lastReportedPos[2]) > 0.8 ||
      abs(actors[0].y - lastReportedY[0]) > 1.5 ||
      abs(actors[1].y - lastReportedY[1]) > 1.5 ||
      abs(actors[2].y - lastReportedY[2]) > 1.5;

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
      const tx = rn(a.x - PET_HITBOX_W / 2);
      const ty = rn(-a.y);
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
      if (a.b !== 'dragged') continue;
      released = true;
      a.vx = 0;
      a.vy = 0;
      a.b = ground ? 'stand' : 'tossed';
      if (ground) a.y = 0;
    }
    if (released) {
      syncHitboxes();
      if (!ground && visible && !document.hidden) wakeActive(2_600);
    }
  };

  const clearTransientExpressions = (a: ActorEntity) => {
    a.fo = null;
    a.expr = 'normal';
    a.eu = 0;
    a.prop = null;
    a.pu = 0;
    a.hatless = false;
    a.sk = null;
    a.sn = null;
  };

  const stopSkit = () => {
    clearSkitTimers();
    if (!skitActive) return;
    skitActive = false;
    const now = nowT();
    for (const a of actors) {
      clearTransientExpressions(a);
      if (a.b === 'skit') {
        a.b = 'stand';
        a.bu = now + 1_200 + rnd() * 1_600;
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
    const cols: Partial<Record<ParticleKind, string>> = {
      heart: '#e2849b', star: '#e2cb7f', sweat: '#7ea8c7', zzz: '#959ec9',
      steam: '#9ca6b8', dust: lightMode ? '#94a3b8' : '#cbd5e1', snow: '#e0f2fe',
      note: '#f5b95b', crumb: '#e5b878',
    };
    const sparks = ['#de7b57', '#fbbf24', '#34d399', '#60a5fa', '#f472b6'];
    const drift = kind === 'zzz' || kind === 'steam' || kind === 'note';
    for (let i = 0; i < count; i += 1) {
      if (particles.length >= 40) particles.shift();
      const angle = -PI * 0.18 - rnd() * PI * 0.64;
      const spd = kind === 'burst' ? 30 + rnd() * 36 : kind === 'dust' ? 8 + rnd() * 14 : 14 + rnd() * (kind === 'crumb' ? 18 : 20);
      particles.push({
        kind,
        x: originX + (rnd() - 0.5) * (kind === 'dust' ? 8 : 16),
        y: originY + (rnd() - 0.5) * (kind === 'dust' ? 3 : 10),
        vx: drift ? (rnd() - 0.35) * 6 : cos(angle) * spd,
        vy: drift ? -(9 + rnd() * 6) : kind === 'dust' ? -(5 + rnd() * 7) : sin(angle) * spd,
        life: 0,
        maxLife: kind === 'zzz' ? 1.45 : kind === 'note' ? 1.15 : kind === 'dust' ? 0.42 + rnd() * 0.16 : kind === 'burst' ? 1.05 : 0.82 + rnd() * 0.3,
        size: big ? 4 : 2,
        color: cols[kind] ?? (kind === 'code' ? (rnd() > 0.5 ? '#75b59a' : '#85a2d6') : sparks[floor(rnd() * 5)]),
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
    const dist = abs(toX - fromX);
    flyingProps.push({
      kind,
      fromX,
      fromY,
      toX,
      toY,
      x: fromX,
      y: fromY,
      t: 0,
      dur: opts?.dur ?? cl(0.28 + dist / 460, 0.32, 0.62),
      peakY: opts?.peakY ?? cl(22 + dist * 0.14, 24, 48),
      targetActor: opts?.targetActor,
      onLand: opts?.onLand,
    });
    wakeActive(1_200);
  };

  const triggerActorSquash = (a: ActorEntity, impulse = 0.22) => {
    if (isReducedMotion()) {
      drawScene(nowT());
      return;
    }
    a.sqv += impulse * 16;
    wakeActive(1_100);
  };

  const applyVisualVars = () => {
    stageEl.setAttribute('data-mood', derived.mood);
    stageEl.setAttribute('data-interact', String(config.interact));
    stageEl.setAttribute('data-obstructed', String(obstructed));
    syncHitboxes();
  };

  const isWorkMood = (m = derived.mood): boolean => m !== 'idle' && m !== 'sleep' && m !== 'typing';

  const hasActivePhysics = (nowMs: number): boolean => {
    const count = activeActorCount();
    for (let i = 0; i < count; i += 1) {
      const a = actors[i];
      if (a.b !== 'stand' && a.b !== 'sit' && a.b !== 'nap' && a.b !== 'work' && a.b !== 'skit') {
        return true;
      }
      if (
        a.rt !== null ||
        a.y > 0.2 ||
        abs(a.vy) > 0.2 ||
        abs(a.vx) > 0.2 ||
        abs(a.squash) > 0.015 ||
        abs(a.sqv) > 0.06 ||
        nowMs < a.pat ||
        nowMs < a.spi ||
        nowMs < a.ku ||
        nowMs < a.bl
      ) {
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
    const now = nowT();
    let delay = 2_400;
    if (derived.mood === 'sleep') {
      delay = 2_600 + rnd() * 1_600;
    } else {
      const count = activeActorCount();
      let soonest = now + 2_600;
      for (let i = 0; i < count; i += 1) {
        soonest = min(soonest, actors[i].nb, actors[i].bu);
      }
      if (count >= 2 && derived.mood === 'idle') {
        soonest = min(soonest, nextSocialAtMs);
      }
      delay = cl(soonest - now, 350, 2_800);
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

    const free = actors.slice(0, count).filter(isFree);
    if (free.length < 2) return;

    const { minX, maxX } = getPlayBounds();

    // Trio follow-the-leader parade when all 3 are free in walk mode (or expanded play)
    if (count === 3 && free.length === 3 && maxX - minX >= 140 && rnd() < 0.16) {
      const destX =
        actors[0].x > (minX + maxX) * 0.5
          ? minX + 24 + rnd() * 36
          : maxX - 24 - rnd() * 36;
      const dir: 1 | -1 = destX >= actors[0].x ? 1 : -1;
      for (let i = 0; i < 3; i += 1) {
        const a = actors[i];
        a.b = 'social';
        a.sk = 'follow_train';
        a.sn = i === 0 ? 1 : ((i - 1) as 0 | 1);
        a.sp = i;
        a.tx = cl(destX - dir * i * 32, minX, maxX);
        a.bu = nowMs + 5_200;
      }
      wakeActive(5_400);
      return;
    }

    const aIdx = floor(rnd() * free.length);
    const a = free[aIdx];
    const others = free.filter((x) => x.id !== a.id);
    const b = others[floor(rnd() * others.length)];

    const kinds: SocialKind[] = [
      'nuzzle',
      'highfive',
      'poke_nap',
      'stare_nod',
      'cuddle_nap',
      'tag_chase',
      'snowball_play',
    ];
    if (ambientLink?.theme === 'winter') kinds.push('snowball_play', 'snowball_play');
    const kind = kinds[floor(rnd() * kinds.length)];

    const mid = cl((a.x + b.x) * 0.5, minX + 24, maxX - 24);
    const aLeft = a.x <= b.x;
    const gap =
      kind === 'cuddle_nap'
        ? 11
        : kind === 'nuzzle'
          ? 14
          : kind === 'snowball_play'
            ? min(54, max(36, rn((maxX - minX) * 0.25)))
            : 16;

    a.b = 'social';
    b.b = 'social';
    a.sk = kind;
    b.sk = kind;
    a.sn = b.id;
    b.sn = a.id;
    a.sp = 0;
    b.sp = 0;
    a.tx = cl(aLeft ? mid - gap : mid + gap, minX, maxX);
    b.tx = cl(aLeft ? mid + gap : mid - gap, minX, maxX);
    const dur =
      kind === 'cuddle_nap'
        ? 5_400
        : kind === 'tag_chase'
          ? 5_000
          : kind === 'snowball_play'
            ? 4_400
            : 4_600;
    a.bu = nowMs + dur;
    b.bu = nowMs + dur;
    wakeActive(dur + 200);
  };

  const isHeld = (a: ActorEntity) => a.b === 'dragged' || a.b === 'tossed';
  const isFree = (a: ActorEntity) => a.b === 'stand' || a.b === 'sit' || a.b === 'wander';
  const decayVx = (a: ActorEntity, dt: number) => {
    a.vx *= exp(-16 * dt);
    if (abs(a.vx) < 0.6) a.vx = 0;
  };
  const stepX = (a: ActorEntity, target: number, spd: number, dt: number, eps: number, face = true): boolean => {
    const dx = target - a.x;
    const dist = abs(dx);
    if (dist > eps) {
      const targetVx = sgn(dx) * min(spd, max(10, dist * 3.4));
      a.vx += (targetVx - a.vx) * (1 - exp(-11 * dt));
      const step = a.vx * dt;
      if (sgn(dx) * step >= dist) {
        a.x = target;
        a.vx *= 0.35;
      } else {
        a.x += step;
      }
      if (face && dist > 3) a.facing = dx >= 0 ? 1 : -1;
      return true;
    }
    decayVx(a, dt);
    return false;
  };
  const hopA = (a: ActorEntity, vy: number, minY = 1) => {
    a.vy = vy;
    a.y = max(a.y, minY);
  };
  const moodA = (a: ActorEntity, expr: PetActorExpr, until: number, prop?: PetActorProp, propUntil?: number) => {
    a.expr = expr;
    a.eu = until;
    if (prop !== undefined) {
      a.prop = prop;
      a.pu = propUntil ?? until;
    }
  };

  const updateSocialBehavior = (a: ActorEntity, dt: number, nowMs: number) => {
    const partner = a.sn !== null ? actors[a.sn] : null;
    if (!partner || partner.b !== 'social' || nowMs >= a.bu) {
      clearTransientExpressions(a);
      a.b = 'stand';
      a.bu = nowMs + 1_600 + rnd() * 2_400;
      return;
    }

    const kind = a.sk;
    if (kind === 'follow_train') {
      if (stepX(a, a.tx, 62, dt, 2.5)) return;
      if (a.sp === 0) {
        a.sp = 9;
        for (let i = 0; i < activeActorCount(); i += 1) {
          const m = actors[i];
          if (m.b !== 'social' || m.sk !== 'follow_train') continue;
          moodA(m, 'happy', nowMs + 1_400);
          hopA(m, 95 + i * 10);
          m.bu = nowMs + 1_400;
        }
        spawnParticles('note', 2, a.x, PET_CANVAS_H - 44);
      }
      return;
    }

    if (kind === 'tag_chase' && a.sp >= 1) {
      if (stepX(a, a.tx, PET_ACTOR_PROFILES[a.id].chaseSpeed * (a.sp === 1 ? 1.05 : 1), dt, 3)) return;
      a.facing = partner.x >= a.x ? 1 : -1;
      if (a.sp === 1 && abs(partner.x - a.x) <= 28) {
        a.sp = partner.sp = 2;
        moodA(a, 'happy', nowMs + 1_300);
        moodA(partner, 'happy', nowMs + 1_300);
        triggerActorSquash(a, 0.2);
        triggerActorSquash(partner, 0.2);
        spawnParticles('heart', 2, (a.x + partner.x) * 0.5, PET_CANVAS_H - 40);
        a.bu = partner.bu = nowMs + 1_250;
      }
      return;
    }

    if (stepX(a, a.tx, PET_ACTOR_PROFILES[a.id].walkSpeed * 1.15, dt, 2.5)) return;
    a.facing = partner.x >= a.x ? 1 : -1;

    if (abs(partner.tx - partner.x) > 3 || a.sp > 0) return;
    a.sp = partner.sp = 1;
    const midX = (a.x + partner.x) * 0.5;

    if (kind === 'nuzzle' || kind === 'highfive') {
      const hi = kind === 'highfive';
      const dur = hi ? 1_700 : 1_900;
      moodA(a, 'happy', nowMs + dur);
      moodA(partner, 'happy', nowMs + dur);
      hopA(a, hi ? 135 : 75);
      hopA(partner, hi ? 135 : 75);
      if (hi) {
        triggerActorSquash(a, -0.2);
        triggerActorSquash(partner, -0.2);
      }
      spawnParticles(hi ? 'star' : 'heart', hi ? 4 : 2, midX, PET_CANVAS_H - (hi ? 46 : 42));
      a.bu = partner.bu = nowMs + (hi ? 1_850 : 2_100);
    } else if (kind === 'poke_nap') {
      moodA(a, 'sleep', nowMs + 2_600);
      spawnParticles('zzz', 1, a.x + 8, PET_CANVAS_H - 36);
      moodA(partner, 'shock', nowMs + 1_600, 'sweat', nowMs + 1_500);
      hopA(partner, 135);
      partner.tx = clX(partner.x + (partner.x >= a.x ? 16 : -16));
      a.bu = nowMs + 2_600;
      partner.bu = nowMs + 2_100;
    } else if (kind === 'cuddle_nap') {
      moodA(a, 'sleep', nowMs + 3_600);
      moodA(partner, 'sleep', nowMs + 3_600);
      triggerActorSquash(a, 0.12);
      triggerActorSquash(partner, 0.12);
      spawnParticles('heart', 1, midX, PET_CANVAS_H - 38);
      spawnParticles('zzz', 1, a.x + 6, PET_CANVAS_H - 36);
      a.bu = partner.bu = nowMs + 3_600;
    } else if (kind === 'tag_chase') {
      const { minX, maxX } = getPlayBounds();
      const fleeDir = a.x < (minX + maxX) * 0.5 ? 1 : -1;
      const runSpot = cl(a.x + fleeDir * 96, minX + 16, maxX - 16);
      moodA(a, 'smug', nowMs + 2_200);
      hopA(a, 95);
      a.tx = runSpot;
      moodA(partner, 'angry', nowMs + 2_200, 'anger', nowMs + 1_500);
      partner.tx = cl(runSpot - fleeDir * 22, minX + 16, maxX - 16);
      partner.sp = 2;
      spawnParticles('dust', 3, a.x, PET_CANVAS_H - 16);
      a.bu = partner.bu = nowMs + 3_100;
    } else if (kind === 'snowball_play') {
      const isSnow = ambientLink?.theme === 'winter';
      moodA(a, 'smug', nowMs + 1_600);
      hopA(a, 80);
      launchFlyingProp(isSnow ? 'snowball' : 'paper', a.x, PET_CANVAS_H - 28, partner.x, PET_CANVAS_H - 28, {
        targetActor: partner.id,
        onLand: isSnow ? 'snow' : 'bonk',
      });
      a.bu = partner.bu = nowMs + 2_000;
    } else {
      triggerActorSquash(a, 0.16);
      triggerActorSquash(partner, 0.16);
      spawnParticles('note', 1, midX, PET_CANVAS_H - 42);
      a.bu = partner.bu = nowMs + 1_750;
    }
  };

  const updateWorkChoreography = (dt: number, nowMs: number) => {
    const count = activeActorCount();
    const mood = derived.mood;
    const { anchorX: anchor, dir: workDir } = ensureWorkFormation();
    const faceLead: 1 | -1 = workDir === 1 ? -1 : 1;

    // Smoothly steer non-dragged / non-tossed actors into a Boss-centered collaborative squad formation
    for (let i = 0; i < count; i += 1) {
      const a = actors[i];
      if (isHeld(a)) continue;
      a.b = 'work';

      let desiredX = anchor + workDir * (i * 50);
      let desiredFace: 1 | -1 = i === 0 ? workDir : faceLead;

      if (count >= 3) {
        // Boss centered with guaranteed flank clearance so Pip & Mochi never squash into track edges
        const frontGap = mood === 'tool_edit' || mood === 'streaming' || mood === 'error' ? 68 : 64;
        const backGap = 54;
        const leftNeed = workDir === -1 ? frontGap : backGap;
        const rightNeed = workDir === -1 ? backGap : frontGap;
        const leadAnchor =
          trackW >= 56 + leftNeed + rightNeed
            ? cl(anchor, 28 + leftNeed, trackW - 28 - rightNeed)
            : clX(anchor);
        desiredX = leadAnchor + (i === 0 ? 0 : i === 2 ? workDir * frontGap : -workDir * backGap);
        desiredFace = i === 0 ? workDir : i === 2 ? faceLead : workDir;
        if (mood === 'tool_read' && i === 1) {
          desiredX += sin(nowMs / 1_100) * 10;
          desiredFace = cos(nowMs / 1_100) >= 0 ? 1 : -1;
        }
      } else if (count === 2) {
        desiredX = anchor + workDir * (i === 0 ? 0 : 58);
        desiredFace = i === 0 ? workDir : faceLead;
      }

      desiredX = clX(desiredX);
      const patrol = i === 1 && mood === 'tool_read';
      if (!stepX(a, desiredX, patrol ? 44 : PET_ACTOR_PROFILES[a.id].chaseSpeed * 0.92, dt, patrol ? 0.6 : 2)) {
        a.facing = desiredFace;
      }
    }

    // Periodic lively work beats (sidekick cheers, flying code-brick handoffs, scouting finds, confetti)
    if (!isReducedMotion() && nowMs >= workAnimNextBeat) {
      workAnimNextBeat = nowMs + (derived.overclock ? 950 : 1_650) + rnd() * 900;
      if (mood === 'celebrate') {
        for (let i = 0; i < count; i += 1) {
          if (actors[i].y <= 0.1) hopA(actors[i], 115 + i * 12);
          spawnParticles('burst', 5, actors[i].x, PET_CANVAS_H - 46);
        }
      } else if (mood === 'streaming' && count >= 2) {
        const cActor = actors[(floor(nowMs / 1_000) % (count - 1)) + 1];
        if (cActor.y <= 0.1) {
          hopA(cActor, 95);
          spawnParticles('note', 1, cActor.x, PET_CANVAS_H - 42);
        }
      } else if (mood === 'tool_edit' && count >= 2) {
        // Sidekick physically tosses a glowing pixel code block to the lead pet's keyboard!
        const sender = actors[1];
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
        const scout = actors[1];
        if (scout.y <= 0.1) hopA(scout, 85);
        spawnParticles('star', 2, scout.x, PET_CANVAS_H - 42);
        if (rnd() < 0.5) {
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
      } else if (mood === 'thinking' && count >= 2) {
        const helper = actors[1 + floor(rnd() * (count - 1))];
        triggerActorSquash(helper, 0.14);
        if (rnd() < 0.35) {
          lightbulbUntil = max(lightbulbUntil, nowMs + 1_400);
          spawnParticles('star', 2, helper.x, PET_CANVAS_H - 42);
        }
      } else if (mood === 'waiting') {
        hopA(actors[floor(nowMs / 1_200) % count], 85);
      } else if (mood === 'error' && count >= 2) {
        hopA(actors[1], 90);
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
      if (rnd() < dt * 7) {
        triggerActorSquash(winner, 0.14);
        spawnParticles('crumb', 1, toy.x, PET_CANVAS_H - 22);
      }
      if (nowMs >= toy.eatUntil) {
        activeToy = null;
        workFormation = null;
        winner.b = 'stand';
        winner.bu = nowMs + 1_600;
        spawnParticles('heart', 3, winner.x, PET_CANVAS_H - 40);
        returnDockedActorsIfNeeded(nowMs);
      }
      return;
    }

    if (nowMs >= toy.expiresAt) {
      activeToy = null;
      workFormation = null;
      for (const a of actors) {
        if (a.b === 'chase_ball' || a.b === 'chase_food') {
          a.b = 'stand';
          a.bu = nowMs + 1_200 + rnd() * 1_400;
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
      toy.vx = abs(toy.vx) * 0.72;
    } else if (toy.x > trackW - 24) {
      toy.x = trackW - 24;
      toy.vx = -abs(toy.vx) * 0.72;
    }

    if (toy.y <= 0) {
      toy.y = 0;
      if (abs(toy.vy) > 55) {
        toy.vy = -toy.vy * (toy.kind === 'yarn' ? 0.56 : 0.3);
        spawnParticles('dust', 2, toy.x, PET_CANVAS_H - 14);
      } else {
        toy.vy = 0;
      }
      toy.vx *= exp(-(toy.kind === 'yarn' ? 1.8 : 5.5) * dt);
    }

    if (toy.kind !== 'yarn' && rnd() < dt * 2.5) {
      spawnParticles('steam', 1, toy.x, PET_CANVAS_H - 24);
    }

    // Actors chase the toy or snack!
    const count = activeActorCount();
    for (let i = 0; i < count; i += 1) {
      const a = actors[i];
      if (isHeld(a) || skitActive) continue;
      a.b = toy.kind === 'yarn' ? 'chase_ball' : 'chase_food';

      const profile = PET_ACTOR_PROFILES[a.id];
      stepX(a, toy.x, toy.kind === 'yarn' ? profile.chaseSpeed : profile.foodSpeed, dt, 6);

      // Check contact with toy
      if (abs(toy.x - a.x) < 17 && abs(toy.y - a.y) < 22) {
        if (toy.kind === 'yarn') {
          if (nowMs >= toy.hitCooldownUntil && (toy.lastHitter !== a.id || toy.hits === 0 || abs(toy.vx) < 35)) {
            toy.hitCooldownUntil = nowMs + 320;
            const prevHitter = toy.lastHitter;
            toy.lastHitter = a.id;
            toy.hits += 1;
            let passVx = (a.x > trackW * 0.5 ? -1 : 1) * (145 + rnd() * 75);
            if (count >= 2) {
              let targetBuddy: ActorEntity | null = null;
              let bestDist = 32;
              for (let j = 0; j < count; j += 1) {
                if (j === a.id) continue;
                const d = abs(actors[j].x - a.x);
                if (d > bestDist) {
                  bestDist = d;
                  targetBuddy = actors[j];
                }
              }
              if (targetBuddy) {
                const delta = targetBuddy.x - a.x;
                passVx = sgn(delta) * cl(abs(delta) * 1.45, 120, 240);
              }
            }
            toy.vx = passVx;
            toy.vy = 180 + rnd() * 55;
            hopA(a, 120);
            moodA(a, 'happy', nowMs + 1_100);
            triggerActorSquash(a, -0.22);
            spawnParticles(prevHitter !== null && prevHitter !== a.id ? 'note' : 'star', 3, toy.x, PET_CANVAS_H - 28 - toy.y);
            if (toy.hits === 1 || (prevHitter !== null && prevHitter !== a.id && toy.hits % 3 === 0)) {
              emitPulse(1, a.x);
              onEvent?.({ type: 'ball_hit', actor: a.id });
            }
          }
        } else {
          toy.eatenBy = a.id;
          toy.eatUntil = nowMs + 1_100;
          toy.expiresAt = toy.eatUntil + 100;
          moodA(a, 'happy', nowMs + 2_200, 'heart', nowMs + 1_900);
          hopA(a, 110);
          a.vx = 0;
          triggerActorSquash(a, 0.28);
          spawnParticles('crumb', 4, toy.x, PET_CANVAS_H - 24);
          spawnParticles('heart', 3, a.x, PET_CANVAS_H - 38);

          let runnerUp: (0 | 1 | 2) | null = null;
          let closestDist = Infinity;
          for (let j = 0; j < count; j += 1) {
            if (j === a.id) continue;
            const other = actors[j];
            other.b = 'stand';
            other.bu = nowMs + 1_800;
            other.facing = a.x >= other.x ? 1 : -1;
            moodA(other, 'shock', nowMs + 1_400, 'sweat');
            other.vx = 0;
            const d = abs(other.x - a.x);
            if (d < closestDist) {
              closestDist = d;
              runnerUp = other.id;
            }
          }
          a.b = 'stand';
          a.bu = nowMs + 2_200;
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
    const r = rn;
    const mood = derived.mood;

    if (nowMs < lightbulbUntil) {
      fillBoxes(c, r(dir < 0 ? cx + 18 : cx - 22), r(topY - 9 + sin(tSec * 12) * 1.5), [
        [0, 0, 4, 4, '#d9c37a'], [1, -2, 2, 2, '#efe5bd'], [1, 4, 2, 2, '#8b95a8'],
      ]);
    }
    if (nowMs < slashAlertUntil) {
      fillBoxes(c, r(dir < 0 ? cx - 22 : cx + 18), r(topY - 4), [
        [0, 0, 2, 5, '#7c96d6'], [2, -2, 2, 2],
      ]);
    }
    if (derived.ctxHeavy) {
      const pulse = derived.ctxNeedsCompact && sin(tSec * 7) > 0;
      fillBoxes(c, r(dir < 0 ? cx + 16 : cx - 28), r(floorY - 17), [
        [-1, -1, 14, 15, '#241e1a'],
        [0, 0, 12, 13, derived.ctxNeedsCompact ? (pulse ? '#ef4444' : '#d96b6b') : '#d49a4c'],
        [1, 1, 10, 4, derived.ctxNeedsCompact ? '#fca5a5' : '#f3d092'],
        [5, 5, 2, 3, '#fef3c7'],
      ]);
      if (sin(tSec * 6) > 0) {
        fillBoxes(c, r(dir < 0 ? cx + 14 : cx - 18), r(topY + 1 + ((tSec * 8) % 5)), [[0, 0, 3, 4, '#60a5fa']]);
      }
    }
    if (derived.highCache) {
      fillBoxes(c, r(dir < 0 ? cx + 22 : cx - 24), r(topY - 2 + sin(tSec * 5) * 2), [
        [0, -2, 2, 6, '#c9b87a'], [-2, 0, 6, 2],
      ]);
    }
    if (derived.nightCoffee || (mood === 'sleep' && activeActorCount() === 1)) {
      drawSteamingMug(c, r(dir < 0 ? cx - 32 : cx + 21), r(floorY - 11), floor(tSec * 2.5) % 3);
    }
    const f = floor(tSec * 8);
    if (mood === 'thinking' || mood === 'tool_read') {
      // Glowing pixel code tablet + 3 pulsing thought orbs above Boss
      const px0 = r(dir < 0 ? cx - 33 : cx + 19);
      const sc = f % 3;
      fillBoxes(c, px0, r(floorY - 22), [
        [0, 0, 14, 18, '#334155'],
        [2, 2, 10, 14, '#0f172a'],
        [4, 4, sc === 2 ? 5 : 7, 2, '#67e8f9'],
        [4, 8, sc === 0 ? 5 : 7, 2, '#a78bfa'],
        [4, 12, sc === 1 ? 4 : 7, 2, '#34d399'],
      ]);
      const idx = floor(f / 3) % 3;
      for (let i = 0; i < 3; i += 1) {
        fillBoxes(c, r(cx - 8 + i * 7), r(topY - 8 - i * 3), [
          [0, 0, 4, 4, idx === i ? '#67e8f9' : '#64748b'],
        ]);
      }
    }
    if (mood === 'tool_edit' || mood === 'streaming') {
      // Crisp 16-bit miniature monitor + mechanical keyboard with live syntax lines & key flash
      const mx = r(dir < 0 ? cx - 36 : cx + 18);
      const sh = f % 4;
      fillBoxes(c, mx, r(floorY - 20), [
        [0, 0, 18, 14, '#475569'],
        [2, 2, 14, 10, '#0f172a'],
        [4, 4, 4 + (sh % 2) * 2, 2, '#34d399'],
        [10, 4, 4, 2, '#60a5fa'],
        [4, 6, 8 - (sh % 2) * 2, 2, '#c084fc'],
        [4, 8, 4 + ((sh + 1) % 2) * 2, 2, '#fbbf24'],
        ...(f % 2 === 0 ? ([[12, 8, 2, 2, '#f8fafc']] as PixBox[]) : []),
        // Keyboard base + active tapped keycap
        [0, 14, 22, 6, '#1e293b'],
        [2, 14, 18, 2, '#64748b'],
        [4 + ((f * 3) % 14), 14, 4, 2, '#67e8f9'],
      ]);
      if (f % 3 === 0) {
        fillBoxes(c, mx + 6 + (f % 8), r(floorY - 25 - (f % 4)), [[0, 0, 2, 2, '#5eead4']]);
      }
    }
    if (mood === 'tool_cmd' || mood === 'tool_web') {
      // Rotating 2-phase metallic pixel gear with cyan core + golden sparks
      const gx = r(dir < 0 ? cx - 28 : cx + 28);
      const gy = r(floorY - 18);
      const alt = floor(f / 2) % 2;
      fillBoxes(c, gx, gy, [
        [-4, -4, 10, 10, '#94a3b8'],
        [-2, -2, 6, 6, '#1e293b'],
        [0, 0, 2, 2, '#38bdf8'],
        ...(alt === 0
          ? ([
              [-2, -6, 6, 2, '#e2e8f0'],
              [-2, 6, 6, 2, '#94a3b8'],
              [-6, -2, 2, 6, '#e2e8f0'],
              [6, -2, 2, 6, '#94a3b8'],
            ] as PixBox[])
          : ([
              [-6, -6, 4, 4, '#e2e8f0'],
              [4, -6, 4, 4, '#e2e8f0'],
              [-6, 4, 4, 4, '#94a3b8'],
              [4, 4, 4, 4, '#94a3b8'],
            ] as PixBox[])),
        [6 + (f % 4), -8, 2, 2, '#fbbf24'],
      ]);
    }
    if (mood === 'error') {
      // Orbiting pixel dizzy stars + crisp crimson [!] alert badge
      const ang = tSec * 4.2;
      const s1x = r(cx + cos(ang) * 14);
      const s1y = r(topY - 7 + sin(ang) * 3);
      const s2x = r(cx + cos(ang + PI) * 14);
      const s2y = r(topY - 7 + sin(ang + PI) * 3);
      fillBoxes(c, s1x, s1y, [
        [0, -2, 2, 6, '#fbbf24'],
        [-2, 0, 6, 2, '#fbbf24'],
        [0, 0, 2, 2, '#fef3c7'],
      ]);
      fillBoxes(c, s2x, s2y, [
        [0, -2, 2, 6, '#f87171'],
        [-2, 0, 6, 2, '#f87171'],
      ]);
      fillBoxes(c, r(dir < 0 ? cx + 18 : cx - 28), r(topY - 6), [
        [0, 0, 10, 16, '#7f1d1d'],
        [2, 2, 6, 12, '#ef4444'],
        [4, 4, 2, 4, '#ffffff'],
        [4, 10, 2, 2, '#ffffff'],
      ]);
    }
    if (mood === 'waiting') {
      // Crisp glowing amber [!] approval baton with pulsing attention ticks
      const sx = r(dir < 0 ? cx + 16 : cx - 28);
      const sy = r(topY - 14 + abs(sin(tSec * 5)) * -4);
      fillBoxes(c, sx, sy, [
        [6, 14, 2, 6, '#92400e'],
        [0, 0, 14, 16, '#78350f'],
        [2, 2, 10, 12, '#f59e0b'],
        [2, 2, 10, 2, '#fde68a'],
        [6, 4, 2, 6, '#1e1b18'],
        [6, 12, 2, 2, '#1e1b18'],
        ...(f % 4 < 2
          ? ([
              [-4, 4, 2, 2, '#fbbf24'],
              [16, 4, 2, 2, '#fbbf24'],
              [6, -4, 2, 2, '#fbbf24'],
            ] as PixBox[])
          : []),
      ]);
    }
    if (mood === 'compacting') {
      const sq = 0.6 + abs(sin(tSec * 6)) * 0.4;
      const bw = r(10 * sq);
      const bh = r(8 * (1.3 - sq * 0.45));
      fillBoxes(c, r(cx + dir * 24 - bw / 2), r(floorY - bh - 3), [
        [0, 0, bw, bh, '#9a86ba'], [floor(bw / 2) - 1, 0, 2, bh, '#d9c48c'],
      ]);
    }
    if (nowMs < bgDoneFlagUntil) {
      fillBoxes(c, r(dir < 0 ? cx + 20 : cx - 22), r(floorY - 20 + sin(tSec * 9) * 1.5), [
        [0, 0, 1.5, 9, '#9aa4b8'], [dir < 0 ? 1.5 : -5, 0, 5, 3.6, '#5fb896'],
      ]);
    }
  };

  const drawTaskChip = (c: CanvasRenderingContext2D, cx: number, headTop: number, nowMs: number) => {
    if (!taskChip || taskChipHidden || obstructed) return;
    c.save();
    c.font = '600 11px system-ui, -apple-system, "PingFang SC", sans-serif';
    const fitKey = `${taskChip.text}|${trackW}`;
    if (fitKey !== chipFitKey) {
      chipFitKey = fitKey;
      const maxW = min(260, max(80, trackW - 40));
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
    const appear = isReducedMotion() ? 1 : min(1, (nowMs - chipBornAt) / 200);
    const ease = 1 - pow(1 - appear, 3);
    const x = rn(cl(cx - w / 2, 4, trackW - w - 4));
    const y = rn(max(3, headTop - h - 13) + (1 - ease) * 5);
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
    const pulseDot = taskChip.tone === 'work' && !isReducedMotion() ? 0.45 + 0.55 * abs(sin(nowMs / 260)) : 1;
    c.globalAlpha = ease * pulseDot;
    c.fillStyle = tone;
    c.beginPath();
    c.arc(x + 10, y + h / 2, 2.6, 0, PI * 2);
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
      c.fillRect(x + 10, y + h - 3, barW * cl(taskChip.progress, 0, 1), 1.5);
    }
    c.restore();
  };

  const drawScene = (nowMs: number) => {
    if (!ctx || disposed) return;
    const tSec = nowMs / 1000;
    ctx.clearRect(0, 0, trackW, PET_CANVAS_H);

    const preset = getPetPresetMeta(config.preset);
    const spriteKeys: readonly [PetSpriteKey, PetSpriteKey, PetSpriteKey] = [
      preset.sprite,
      'mini_cat',
      'mini_wisp',
    ];
    const sprites: readonly [PixelSpriteDef, PixelSpriteDef, PixelSpriteDef] = [
      PET_SPRITES[spriteKeys[0]],
      PET_SPRITES[spriteKeys[1]],
      PET_SPRITES[spriteKeys[2]],
    ];
    const baseFloorY = PET_CANVAS_H - PET_FLOOR_OFFSET;
    const contactShadowY = baseFloorY + 2;
    const pixel = 1;
    const count = activeActorCount();
    let leadDrawX = actors[0].x;
    let leadTopY = baseFloorY - 32;

    const resolveActorRenderPose = (a: ActorEntity) => {
      const isDragged = a.b === 'dragged';
      const isSpinning = nowMs < a.spi;
      const wiggleX = isDragged ? sin(tSec * 16) * 1.4 : 0;
      const drawX = a.x - a.si + wiggleX;
      const flip = isSpinning
        ? floor(tSec * 10) % 2 === 0
        : a.fo !== null
          ? a.fo < 0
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
      const lDir = resolveLeadHandheldDir(leadPose.flip);
      drawPetLanternGroundGlow(ctx, leadPose.drawX + lDir * 16, contactShadowY, lead.y, lightMode);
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
      const isGlobalSleep = derived.mood === 'sleep' && a.b !== 'dragged' && a.b !== 'tossed';
      const { isDragged, drawX, flip } = resolveActorRenderPose(a);
      const isKnocked = nowMs < a.ku;
      const blinkRem = a.bl - nowMs;
      const isBlinking = blinkRem > 0;
      const isBlinkHalf = blinkRem > 125 || (blinkRem > 0 && blinkRem < 35);

      const resolvedExpr: PetActorExpr = isDragged
        ? 'shock'
        : nowMs < a.eu
          ? a.expr
          : a.b === 'skit' && a.expr !== 'normal'
            ? a.expr
            : nowMs < a.pat || derived.mood === 'celebrate'
              ? 'happy'
              : isGlobalSleep || a.b === 'nap'
                ? 'sleep'
                : 'normal';

      // Per-actor crisp 1px gaze
      let lookX = 0;
      let lookY = 0;
      const setGaze = (dx: number, dy: number, tx: number, ty: number, defY = 0) => {
        lookX = abs(dx) > tx ? sgn(dx) : 0;
        lookY = abs(dy) > ty ? sgn(dy) : defY;
      };
      if (resolvedExpr === 'normal' && !isReducedMotion()) {
        if (dragActor !== null && dragActor !== id) {
          const t = actors[dragActor];
          setGaze(t.x - a.x, -t.y, 10, 10);
        } else if (fileDragActive) {
          setGaze(fileDragX - a.x, -42, 10, 1, -1);
        } else if (activeToy) {
          setGaze(activeToy.x - a.x, 10 - activeToy.y, 8, 14);
          lookY = activeToy.y > 14 ? -1 : 0;
        } else if (derived.mood === 'typing') {
          lookY = 1;
        } else if (config.interact && (mouseNear || nowMs < teaseUntilMs)) {
          setGaze(mouseLocalX - a.x, mouseLocalY - (baseFloorY - a.y - 26), 8, 12);
        } else if (ambientLink?.theme === 'fireflies' && ambientLink.fireflyTarget) {
          setGaze(ambientLink.fireflyTarget.x - a.x, -ambientLink.fireflyTarget.y + a.y + 22, 12, 14);
        } else if (ambientLink?.theme === 'jellyfish' && ambientLink.bubbleTarget) {
          setGaze(ambientLink.bubbleTarget.x - a.x, -ambientLink.bubbleTarget.y + a.y + 22, 10, 12, -1);
        }
      }

      const idleHz = isDragged
        ? 8.5
        : skitActive || a.b === 'work'
          ? derived.overclock
            ? 6.4
            : 4.8
          : 1.75;
      const frameIdx = isReducedMotion()
        ? 0
        : abs(a.vx) > 2 && !isDragged && a.y <= 0.5
          ? floor(a.wp / (PI * 0.5)) & 3
          : floor((tSec + a.ap) * idleHz) % sp.frames.length;

      const sitPose =
        !isDragged &&
        a.y <= 0.5 &&
        abs(a.vx) <= 2 &&
        (a.b === 'sit' || (a.b === 'social' && a.sk === 'cuddle_nap'));
      const strideHop =
        !isReducedMotion() && !isDragged && a.y <= 0.1 && abs(a.vx) > 6 && frameIdx % 2 === 1
          ? -1
          : 0;
      const excited = derived.mood === 'streaming' || derived.mood === 'celebrate';
      const breathe =
        isReducedMotion() || resolvedExpr === 'sleep' || isDragged || a.y > 0.5 || strideHop !== 0
          ? 0
          : excited
            ? rn(abs(sin((tSec + a.ap) * (derived.overclock ? 8.5 : 5.5))) * -2)
            : sin((tSec + a.ap) * 2.2) > 0.72
              ? -1
              : 0;
      const drawY = baseFloorY - a.y + breathe + strideHop;

      const box = drawSprite(ctx, sp, lightMode, drawX, drawY, pixel, frameIdx, {
        flipX: flip,
        scaleX: 1 + a.squash * 0.24,
        scaleY: 1 - a.squash * 0.24,
        blink: isBlinking && resolvedExpr === 'normal',
        blinkHalf: isBlinkHalf && resolvedExpr === 'normal',
        expr: resolvedExpr,
        sitPose,
        dizzy: (derived.mood === 'error' && id === 0 && !skitActive) || isKnocked,
        hatless: a.hatless,
        overclock: derived.overclock && id === 0,
        readingGlasses:
          id === 0 &&
          !skitActive &&
          !isDragged &&
          (derived.mood === 'thinking' || derived.mood === 'tool_read'),
        glintStep: isReducedMotion() ? 0 : floor(tSec * 9),
        starry: derived.mood === 'celebrate' && !skitActive && !isDragged,
        focused:
          id === 0 &&
          !skitActive &&
          !isDragged &&
          (derived.mood === 'tool_edit' || derived.mood === 'streaming'),
        alert:
          (nowMs < slashAlertUntil && id === 0) ||
          a.b === 'chase_mouse' ||
          a.b === 'chase_ambient' ||
          fileDragActive,
        lookX,
        lookY,
        shadowY: contactShadowY,
        liftAmount: a.y,
      });
      const headDx = box.headX - drawX;
      const headH = max(14, baseFloorY - a.y - box.topY);
      const prevGeo = lastActorHeadGeo[id];
      if (prevGeo) {
        prevGeo.headDx = headDx;
        prevGeo.headH = headH;
      } else {
        lastActorHeadGeo[id] = { headDx, headH };
      }
      if (id === 0) {
        leadDrawX = box.headX;
        leadTopY = box.topY;
      }

      const activeProp = nowMs < a.pu ? a.prop : a.b === 'skit' ? a.prop : null;
      if (activeProp) {
        drawActorProp(ctx, activeProp, box, drawX, flip ? -1 : 1, tSec, lightMode);
      } else if (
        id > 0 &&
        !skitActive &&
        !activeToy &&
        !isDragged &&
        derived.mood !== 'idle' &&
        derived.mood !== 'typing' &&
        derived.mood !== 'celebrate'
      ) {
        drawSidekickWorkProp(
          ctx,
          id as 1 | 2,
          derived.mood,
          box,
          drawX,
          flip ? -1 : 1,
          isReducedMotion() ? 0 : tSec,
          actors[0].x
        );
      } else if (id > 0 && derived.parallelTaskCount >= id && derived.mood !== 'sleep') {
        ctx.fillStyle = id === 1 ? '#7c96d6' : '#5fb896';
        ctx.globalAlpha = 0.55 + (isReducedMotion() ? 0.15 : sin(tSec * 4 + id) * 0.25);
        ctx.fillRect(rn(box.headX - 1), rn(box.topY - 6), 2, 2);
        ctx.globalAlpha = 1;
      }

      if (id === 0) {
        drawMoodProps(ctx, drawX, box.topY, box.floorY, isReducedMotion() ? 0 : tSec, nowMs, workPropDir);
      }

      if (ambientLink?.theme) {
        drawAmbientActorProps(
          ctx,
          id,
          box,
          drawX,
          flip ? -1 : 1,
          isReducedMotion() ? 0 : tSec,
          nowMs,
          lightMode,
          ambientLink,
          derived.nightCoffee,
          derived.mood === 'idle',
          id === 0 ? resolveLeadHandheldDir(flip) : flip ? -1 : 1,
          activeProp
        );
      }
    }

    // Active toy (yarn ball / dried fish / iced coffee)
    if (activeToy) {
      drawToy(ctx, activeToy, baseFloorY, nowMs, lightMode);
    }

    // Parabolic flying props (tossed pots, hats, fish, snowballs, code blocks)
    if (flyingProps.length > 0) {
      drawFlyingProps(ctx, flyingProps, lightMode);
    }

    for (const pt of particles) {
      ctx.globalAlpha = max(0, (1 - pt.life / pt.maxLife) * 0.95);
      ctx.fillStyle = pt.color;
      const px = rn(pt.x);
      const py = rn(pt.y);
      const big = pt.size > 2;
      if (pt.kind === 'heart') {
        fillBoxes(
          ctx,
          px,
          py,
          big
            ? [[-4, -2, 3, 2], [1, -2, 3, 2], [-4, 0, 8, 2], [-2, 2, 4, 2], [-1, 4, 2, 1]]
            : [[-3, -2, 2, 2], [1, -2, 2, 2], [-3, 0, 6, 2], [-1, 2, 2, 2]]
        );
      } else if (pt.kind === 'star') {
        fillBoxes(
          ctx,
          px,
          py,
          big
            ? [[-1, -4, 2, 8], [-4, -1, 8, 2], [-2, -2, 4, 4], [-1, -1, 2, 2, '#fffbeb']]
            : [[0, -2, 2, 6], [-2, 0, 6, 2]]
        );
      } else if (pt.kind === 'sweat') {
        fillBoxes(ctx, px, py, [[0, -2, 2, 2], [-1, 0, 4, 2], [0, 2, 2, 2]]);
      } else if (pt.kind === 'zzz') {
        fillBoxes(
          ctx,
          px,
          py,
          pt.life > 0.65
            ? [[0, 0, 6, 2], [2, 2, 2, 2], [0, 4, 6, 2]]
            : [[0, 0, 4, 1], [2, 1, 1, 1], [1, 2, 1, 1], [0, 3, 4, 1]]
        );
      } else if (pt.kind === 'code') {
        fillBoxes(ctx, px, py, [[-2, 0, 2, 2], [0, -2, 2, 2], [0, 2, 2, 2], [4, -2, 2, 2], [6, 0, 2, 2], [4, 2, 2, 2]]);
      } else if (pt.kind === 'note') {
        fillBoxes(ctx, px, py, [[0, 2, 3, 2], [2, -3, 2, 6], [4, -3, 2, 2]]);
      } else if (pt.kind === 'snow') {
        fillBoxes(ctx, px, py, [[0, -2, 2, 6], [-2, 0, 6, 2]]);
      } else if (pt.kind === 'dust') {
        const s = pt.life > pt.maxLife * 0.55 ? 2 : 3;
        ctx.fillRect(px - 1, py - 1, s, s);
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
        actors[i + 1].si = 18;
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
      nextSocialAtMs = nowMs + 5_200 + rnd() * 4_300;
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
      abs(mouseLocalX - lastApproachX) > 36 &&
      !isReducedMotion()
    ) {
      approachReadyAt = nowMs + 1_400;
      lastApproachX = mouseLocalX;
      let walker: ActorEntity | null = null;
      let bestDist = 280;
      for (let i = 0; i < count; i += 1) {
        const a = actors[i];
        if (!isFree(a)) continue;
        const d = abs(a.x - mouseLocalX);
        if (d < bestDist) {
          bestDist = d;
          walker = a;
        }
      }
      if (walker && bestDist > 26) {
        walker.tx = cl(mouseLocalX + (walker.x < mouseLocalX ? -22 : 22), minX, maxX);
        walker.b = 'wander';
        walker.bu = nowMs + 3_000;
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
          : ambientLink?.theme === 'jellyfish'
            ? ambientLink.bubbleTarget ?? null
            : null;
      if (target && target.y <= 54) {
        const hunter = actors[count >= 2 ? 1 : 0];
        if (isFree(hunter)) {
          const clampedX = cl(target.x, minX, maxX);
          if (abs(clampedX - target.x) < 42) {
            hunter.b = 'chase_ambient';
            hunter.tx = clampedX;
            hunter.bu = nowMs + 2_200;
            nextAmbientChaseAtMs = nowMs + 5_500 + rnd() * 4_000;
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
      if (ambientLink?.theme === 'winter' && rnd() < dt * 0.25) {
        lastLeadThemeSparkAt = nowMs;
        const a = actors[floor(rnd() * count)];
        if (a.y <= 0.1 && a.b !== 'dragged') {
          triggerActorSquash(a, 0.22);
          spawnParticles('snow', 3, a.x, PET_CANVAS_H - 30);
        }
      } else if (ambientLink?.theme === 'hearth' && rnd() < dt * 0.22) {
        lastLeadThemeSparkAt = nowMs;
        spawnParticles('note', 1, actors[0].x, PET_CANVAS_H - 42);
      }
    }

    // 4. Per-actor independent blink, gravity, toss collision, tease, and autonomous wander
    for (let i = 0; i < count; i += 1) {
      const a = actors[i];
      a.si = a.si > 0.2 ? max(0, a.si - 80 * dt) : 0;

      // Continuous velocity-matched walk phase (zero phase jumps on speed changes)
      const grounded = a.y <= 0.5 && a.b !== 'dragged';
      const curSpd = abs(a.vx);
      if (grounded && curSpd > 1.5 && !isReducedMotion()) {
        a.wp += max(5.2, curSpd * 0.22) * dt;
      } else {
        a.wp = rn(a.wp / PI) * PI;
      }

      // Independent randomized blink (160ms with half-lid transition)
      if (nowMs >= a.nb) {
        a.bl = nowMs + 160;
        a.nb = nowMs + 2_500 + rnd() * 3_100;
      }

      // Spring squash recovery
      a.sqv += (-150 * a.squash - 12 * a.sqv) * dt;
      a.squash += a.sqv * dt;

      if (a.b === 'dragged') {
        if (dragActor === i) continue;
        a.b = 'tossed';
      }

      // Gravity & vertical bounce for all non-dragged actors
      if (a.y > 0 || a.vy !== 0) {
        const impactVy = a.vy;
        a.vy -= 760 * dt;
        a.y += a.vy * dt;
        if (a.y <= 0) {
          a.y = 0;
          if (abs(a.vy) > 105) {
            a.vy = -a.vy * 0.32;
            triggerActorSquash(a, cl(abs(impactVy) / 520, 0.18, 0.34));
            if (impactVy < -110) {
              spawnParticles(ambientLink?.theme === 'winter' ? 'snow' : 'dust', 2, a.x, PET_CANVAS_H - 15);
            }
          } else {
            if (impactVy < -35) {
              triggerActorSquash(a, cl(abs(impactVy) / 520, 0.1, 0.2));
            }
            a.vy = 0;
            if (a.b === 'tossed') {
              spawnParticles('dust', 2, a.x, PET_CANVAS_H - 15);
            }
          }
        }
      }

      // Subtle sprint & sharp-turn footstep dust puffs
      if (
        a.y <= 0.1 &&
        abs(a.vx) > 58 &&
        nowMs - a.ld > 260 &&
        a.b !== 'tossed'
      ) {
        a.ld = nowMs;
        spawnParticles(
          ambientLink?.theme === 'winter' ? 'snow' : 'dust',
          1,
          a.x - a.facing * 8,
          PET_CANVAS_H - 15
        );
      }
      if (a.facing !== a.pf && a.y <= 0.1) {
        triggerActorSquash(a, 0.1);
        if (abs(a.vx) > 36 && nowMs - a.ld > 180) {
          a.ld = nowMs;
          spawnParticles('dust', 2, a.x, PET_CANVAS_H - 15);
        }
      }
      a.pf = a.facing;

      if (a.b === 'tossed') {
        a.x += a.vx * dt;
        if (a.x < 24) {
          a.x = 24;
          a.vx = abs(a.vx) * 0.58;
          triggerActorSquash(a, 0.18);
        } else if (a.x > trackW - 24) {
          a.x = trackW - 24;
          a.vx = -abs(a.vx) * 0.58;
          triggerActorSquash(a, 0.18);
        }
        if (a.y <= 0.1) {
          a.vx *= exp(-5.0 * dt);
        }
        if (abs(a.vx) > 15) {
          a.facing = a.vx >= 0 ? 1 : -1;
        }

        // Elastic buddy collision!
        if (abs(a.vx) > 70 || a.vy < -140) {
          for (let j = 0; j < count; j += 1) {
            if (j === i) continue;
            const other = actors[j];
            if (other.b === 'dragged') continue;
            if (abs(other.x - a.x) < 24 && abs(other.y - a.y) < 22 && nowMs >= other.ku) {
              const pushDir = a.vx !== 0 ? sgn(a.vx) : other.x >= a.x ? 1 : -1;
              other.b = 'tossed';
              other.vx = pushDir * max(115, abs(a.vx) * 0.65);
              other.vy = 125;
              other.y = max(other.y, 2);
              other.expr = 'shock';
              other.eu = nowMs + 1_300;
              other.prop = 'sweat';
              other.pu = nowMs + 1_300;
              other.ku = nowMs + 950;
              other.rt = a.id;
              other.ra = nowMs + 950;
              triggerActorSquash(other, 0.25);

              a.vx = -pushDir * max(45, abs(a.vx) * 0.32);
              a.vy = max(a.vy, 80);
              spawnParticles('star', 4, (a.x + other.x) * 0.5, PET_CANVAS_H - 34);
              emitPulse(1, (a.x + other.x) * 0.5);
              onEvent?.({ type: 'toss_hit', victim: other.id });
              break;
            }
          }
        }

        if (a.y <= 0.1 && abs(a.vx) < 12) {
          a.vx = 0;
          a.b = 'stand';
          a.bu = nowMs + 1_400 + rnd() * 1_600;
          if (a.id === 0 && reanchorWorkOnLeadLand) {
            reanchorWorkOnLeadLand = false;
            if (isWorkMood()) {
              anchorLeadWorkHere();
            }
          }
        }
        continue;
      }

      if (a.b === 'skit') {
        stepX(a, a.tx, 92, dt, 1.5, false);
        continue;
      }

      if (a.b === 'work' || a.b === 'chase_ball' || a.b === 'chase_food') {
        if (!working && a.b === 'work') {
          a.b = 'stand';
          a.fo = null;
          a.bu = nowMs + 1_200 + rnd() * 1_500;
        }
        continue;
      }

      if (fileDragActive && !skitActive) {
        const target = clX(fileDragX + (i === 0 ? 0 : i === 1 ? -32 : 32));
        if (!stepX(a, target, PET_ACTOR_PROFILES[a.id].chaseSpeed, dt, 4)) {
          a.facing = fileDragX >= a.x ? 1 : -1;
        }
        continue;
      }

      if (
        config.interact &&
        derived.mood === 'idle' &&
        !skitActive &&
        !activeToy &&
        nowMs < teaseUntilMs &&
        (a.id === 1 || abs(mouseLocalX - a.x) < 150)
      ) {
        a.b = 'chase_mouse';
        const target = clX(mouseLocalX);
        if (!stepX(a, target, PET_ACTOR_PROFILES[a.id].chaseSpeed, dt, 12)) {
          if (a.y <= 0.1 && nowMs >= teasePounceCooldown) {
            teasePounceCooldown = nowMs + 750;
            hopA(a, 135);
            moodA(a, 'happy', nowMs + 800);
            spawnParticles('star', 2, a.x, PET_CANVAS_H - 42);
            if (rnd() < 0.4) onEvent?.({ type: 'tease_pounce', actor: a.id });
          }
        }
        continue;
      } else if (a.b === 'chase_mouse') {
        a.b = 'stand';
        a.bu = nowMs + 1_200;
        a.vx = 0;
      }

      if (a.b === 'social') {
        updateSocialBehavior(a, dt, nowMs);
        continue;
      }

      if (a.rt !== null && !skitActive && !activeToy && dragActor === null && !working) {
        const target = actors[a.rt];
        if (!target || target.id >= count || target.b === 'dragged' || nowMs > a.ra + 4_500) {
          a.rt = null;
          if (a.b === 'revenge') {
            a.b = 'stand';
            a.bu = nowMs + 1_400;
          }
        } else if (nowMs >= a.ra) {
          a.b = 'revenge';
          moodA(a, 'angry', nowMs + 600, 'anger');
          if (stepX(a, target.x, PET_ACTOR_PROFILES[a.id].chaseSpeed * 1.15, dt, 22)) continue;
          const hitDir: 1 | -1 = target.x >= a.x ? 1 : -1;
          a.rt = null;
          a.b = 'stand';
          a.bu = nowMs + 1_800;
          moodA(a, 'smug', nowMs + 1_600, 'anger', nowMs + 1_100);
          hopA(a, 85);
          hopA(target, 120, 2);
          target.x = clX(target.x + hitDir * 14);
          moodA(target, 'shock', nowMs + 1_600, 'sweat');
          triggerActorSquash(target, 0.24);
          spawnParticles('star', 4, (a.x + target.x) * 0.5, PET_CANVAS_H - 36);
          onEvent?.({ type: 'toss_revenge', victim: a.id, attacker: target.id });
          continue;
        }
      }

      if (derived.mood === 'sleep' || derived.mood === 'typing') {
        decayVx(a, dt);
        a.b = derived.mood === 'sleep' ? 'nap' : 'stand';
        continue;
      }

      if (a.b === 'chase_ambient') {
        const liveTarget =
          ambientLink?.theme === 'fireflies'
            ? ambientLink.fireflyTarget
            : ambientLink?.theme === 'jellyfish'
              ? ambientLink.bubbleTarget ?? null
              : null;
        if (liveTarget) a.tx = cl(liveTarget.x, minX, maxX);
        if (nowMs >= a.bu || !liveTarget) {
          a.vx = 0;
          a.b = 'stand';
          a.bu = nowMs + 1_400 + rnd() * 1_800;
        } else if (!stepX(a, a.tx, PET_ACTOR_PROFILES[a.id].chaseSpeed * 0.92, dt, 10) && a.y <= 0.1) {
          hopA(a, 155);
          moodA(a, 'happy', nowMs + 900);
          triggerActorSquash(a, -0.22);
          spawnParticles(ambientLink?.theme === 'jellyfish' ? 'spark' : 'star', 3, a.x, PET_CANVAS_H - 42);
          a.b = 'stand';
          a.bu = nowMs + 1_600;
        }
        continue;
      }

      // Individual autonomous idle life: stand / sit / wander / sleepy penguin nap
      if (a.b === 'wander') {
        if (!stepX(a, a.tx, PET_ACTOR_PROFILES[a.id].walkSpeed, dt, 2.5) || nowMs >= a.bu) {
          a.b = rnd() < 0.38 ? 'sit' : 'stand';
          a.bu = nowMs + 2_200 + rnd() * 2_800;
        }
      } else if (a.b === 'nap') {
        decayVx(a, dt);
        if (rnd() < dt * 0.45) {
          spawnParticles('zzz', 1, a.x + 8, PET_CANVAS_H - 36);
        }
        if (nowMs >= a.bu) {
          a.b = 'sit';
          a.bu = nowMs + 1_400 + rnd() * 1_600;
          triggerActorSquash(a, -0.14);
        }
      } else if (a.b === 'sit') {
        decayVx(a, dt);
        if (nowMs >= a.bu && !isReducedMotion()) {
          const roll = rnd();
          if (roll < 0.3) {
            a.facing = a.facing === 1 ? -1 : 1;
            a.bu = nowMs + 1_800 + rnd() * 2_000;
          } else {
            a.b = 'stand';
            a.bu = nowMs + 1_100 + rnd() * 1_400;
            triggerActorSquash(a, -0.1);
          }
        }
      } else {
        decayVx(a, dt);
        if (nowMs >= a.bu && !isReducedMotion()) {
          const roll = rnd();
          const profile = PET_ACTOR_PROFILES[a.id];
          if (roll < profile.napBias * 0.45) {
            a.b = 'nap';
            a.bu = nowMs + 4_500 + rnd() * 3_500;
          } else if (roll < profile.napBias * 0.45 + 0.24) {
            // Cozy awake sitting/loafing posture
            a.b = 'sit';
            a.bu = nowMs + 3_000 + rnd() * 2_800;
            triggerActorSquash(a, 0.1);
          } else if (roll < 0.88) {
            // Pick a fresh wander spot that doesn't overlap teammates
            let candidate = minX + rnd() * max(12, maxX - minX);
            for (let tries = 0; tries < 4; tries += 1) {
              let tooClose = false;
              for (let j = 0; j < count; j += 1) {
                const o = actors[j];
                if (o.id !== a.id && abs(o.x - candidate) < 34) {
                  tooClose = true;
                  break;
                }
              }
              if (!tooClose) break;
              candidate = minX + rnd() * max(12, maxX - minX);
            }
            a.tx = candidate;
            a.b = 'wander';
            a.bu = nowMs + 6_000;
          } else {
            // Curious look-around in place
            a.facing = a.facing === 1 ? -1 : 1;
            a.bu = nowMs + 1_800 + rnd() * 2_000;
          }
        }
      }
    }

    // 4b. Parabolic flying pixel props integration & landing impacts
    for (let i = flyingProps.length - 1; i >= 0; i -= 1) {
      const fp = flyingProps[i];
      fp.t += dt;
      const u = min(1, fp.t / fp.dur);
      fp.x = fp.fromX + (fp.toX - fp.fromX) * u;
      fp.y = fp.fromY + (fp.toY - fp.fromY) * u - sin(u * PI) * fp.peakY;
      if (u >= 1) {
        flyingProps.splice(i, 1);
        const hitActor = fp.targetActor !== undefined ? actors[fp.targetActor] : null;
        if (fp.onLand === 'snow' || fp.onLand === 'bonk') {
          const isSn = fp.onLand === 'snow';
          spawnParticles(isSn ? 'snow' : 'star', isSn ? 5 : 3, fp.toX, fp.toY);
          if (hitActor) {
            moodA(hitActor, 'shock', nowMs + (isSn ? 1_100 : 950));
            hopA(hitActor, max(hitActor.vy, isSn ? 95 : 90));
            triggerActorSquash(hitActor, isSn ? 0.24 : 0.22);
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
      if (derived.mood === 'streaming' && rnd() < dt * (derived.overclock ? 3.2 : 1.7)) {
        spawnParticles('spark', 1, leadX, PET_CANVAS_H - 38);
      } else if (derived.mood === 'tool_edit' && rnd() < dt * 2.4) {
        spawnParticles('code', 1, leadX + propDir * 20, PET_CANVAS_H - 22);
      } else if (derived.mood === 'compacting' && rnd() < dt * 2.4) {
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
    let highPhysics =
      dragActor !== null ||
      activeToy !== null ||
      planes.length > 0 ||
      flyingProps.length > 0;
    let activeMotion = skitActive;
    for (let i = 0; i < actors.length; i += 1) {
      const a = actors[i];
      if (
        !highPhysics &&
        (a.b === 'tossed' ||
          a.b === 'chase_mouse' ||
          a.b === 'chase_ambient' ||
          a.y > 0.5 ||
          abs(a.squash) > 0.025)
      ) {
        highPhysics = true;
      }
      if (
        !activeMotion &&
        (abs(a.vx) > 2 || a.b === 'work' || a.b === 'social' || a.b === 'revenge')
      ) {
        activeMotion = true;
      }
    }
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
      const dt = min(maxDt, max(0.001, (nowMs - lastFrameMs) / 1000));
      lastFrameMs = nowMs;
      lastDrawMs = nowMs;
      updatePhysics(dt, nowMs);
      drawScene(nowMs);
    }

    if (needsContinuousLoop(nowMs)) {
      const remainingMs =
        lastDrawMs > 0 ? max(0, frameInterval - (nowMs - lastDrawMs)) : frameInterval;
      const usePaceTimer =
        typeof window.setTimeout === 'function' &&
        (highPhysics ? remainingMs >= 20 : remainingMs >= 8);
      if (usePaceTimer) {
        if (paceTimer === null) {
          paceTimer = window.setTimeout(() => {
            paceTimer = null;
            if (disposed || !config.enabled || !visible || document.hidden || rafId !== null) return;
            rafId = window.requestAnimationFrame(loop);
          }, max(10, highPhysics ? remainingMs - 4 : remainingMs));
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
      drawScene(nowT());
      return;
    }
    const now = nowT();
    activeUntilMs = max(activeUntilMs, now + durationMs);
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
  drawScene(nowT());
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
            a.tx = minX + rnd() * max(20, maxX - minX);
            a.b = 'wander';
            a.bu = nowT() + 5_000;
          }
        }
        if (workFormation && workFormation.anchorX < minX) {
          clampWork(max(minX, trackW - 60), -1);
        }
      } else if (workFormation) {
        clampWork(workFormation.anchorX, workFormation.dir);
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
      drawScene(nowT());
      wakeActive(1_600);
    },

    setThemeMode(mode: 'light' | 'dark') {
      const nextLight = mode === 'light';
      if (nextLight === lightMode) return;
      lightMode = nextLight;
      drawScene(nowT());
    },

    setDerivedState(next: PetDerivedState, tps: number | null) {
      const prevMood = derived.mood;
      const prevBoost = derived.overclock || derived.highCache;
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
        clampWork(workFormation.anchorX, workFormation.dir);
      }
      if (derived.mood !== 'idle' && skitActive) {
        stopSkit();
      }
      applyVisualVars();

      if (prevMood !== derived.mood) {
        const count = activeActorCount();
        const propDir = getLeadPropDir();
        if (prevMood === 'thinking' && derived.mood === 'streaming') {
          lightbulbUntil = nowT() + 1_300;
          spawnParticles('star', 4, actors[0].x, PET_CANVAS_H - 44);
          triggerActorSquash(actors[0], -0.2);
          emitPulse(1, actors[0].x, 'eureka');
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
          emitPulse(1, actors[0].x, 'compacting');
        } else if (derived.mood === 'waiting' || derived.mood === 'tool_web' || derived.mood === 'tool_cmd') {
          emitPulse(1, actors[0].x, derived.mood);
        } else if (derived.mood === 'error') {
          triggerActorSquash(actors[0], 0.2);
          spawnParticles('sweat', 2, actors[0].x - propDir * 12, PET_CANVAS_H - 36);
        }
      }
      if (!prevBoost && (derived.overclock || derived.highCache)) {
        emitPulse(1, actors[0].x, 'overclock');
      }
      drawScene(nowT());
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
      drawScene(nowT());
    },

    setVisible(next: boolean) {
      if (next === visible) return;
      visible = next;
      if (!visible) {
        releaseDraggedActor(true);
        stopSkit();
        stopLoops();
      } else {
        drawScene(nowT());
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
      const nearChanged = inNearBand !== mouseNear;
      if (inNearBand || mouseNear) {
        mouseNear = inNearBand;
        if (derived.mood !== 'sleep' && derived.mood !== 'typing') {
          wakeActive(nearChanged ? 750 : 450);
        }
      }
      const inApproachBand = localX >= 0 && localX <= r.width && localY >= 10 && localY <= PET_CANVAS_H + 36;
      if (!inApproachBand) {
        pointerDwellSince = 0;
      } else if (pointerDwellSince === 0) {
        pointerDwellSince = nowT();
        if (derived.mood !== 'sleep') {
          wakeActive(900);
        }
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
        const now = nowT();
        const dx = localX - lastMouseTrackX;
        lastMouseTrackX = localX;
        if (abs(dx) > 4 && abs(dx) < 160) {
          teaseTravel += abs(dx);
          const dir = sgn(dx);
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
      drawScene(nowT());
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
        const geo = lastActorHeadGeo[i];
        out.push({
          id: a.id,
          x: a.x,
          y: a.y,
          vx: a.vx,
          facing: a.facing,
          ...(geo ? { headDx: geo.headDx, headH: geo.headH } : {}),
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
      const pickTarget = (l: PetAmbientLinkState | null) =>
        (l?.theme === 'fireflies' ? l.fireflyTarget : l?.theme === 'jellyfish' ? l.bubbleTarget : null) ?? null;
      const prevT = pickTarget(ambientLink);
      const nextT = pickTarget(link);
      const targetChanged =
        (prevT === null) !== (nextT === null) ||
        (prevT !== null && nextT !== null && (abs(prevT.x - nextT.x) >= 2 || abs(prevT.y - nextT.y) >= 2));
      ambientLink = link;
      if (disposed || !config.enabled || !visible) return;
      const poke = link?.poke;
      if (poke && poke.at !== prevPokeAt && dragActor === null && !skitActive && !isReducedMotion()) {
        const now = nowT();
        const count = activeActorCount();
        if (poke.big) {
          // Double-click ridge gust: whole squad jumps and cheers!
          for (let i = 0; i < count; i += 1) {
            const a = actors[i];
            if (a.b === 'tossed') continue;
            if (abs(poke.x - a.x) > 6) a.facing = poke.x >= a.x ? 1 : -1;
            a.expr = 'happy';
            a.eu = now + 1_100;
            triggerActorSquash(a, -0.24);
            if (a.y <= 0.1) {
              a.vy = 145 + i * 14;
              a.y = 1;
            }
          }
          spawnParticles('star', 4, cl(poke.x, 24, trackW - 24), PET_CANVAS_H - 52, true);
          wakeActive(1_800);
        } else {
          // The nearest pet startles toward a ridge click and hops
          let nearest: ActorEntity | null = null;
          let bestDist = 140;
          for (let i = 0; i < count; i += 1) {
            const d = abs(actors[i].x - poke.x);
            if (d < bestDist && actors[i].b !== 'tossed') {
              bestDist = d;
              nearest = actors[i];
            }
          }
          if (nearest) {
            if (bestDist > 6) nearest.facing = poke.x >= nearest.x ? 1 : -1;
            nearest.expr = 'shock';
            nearest.eu = now + 650;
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
        if (
          prevPetalSig !== nextPetalSig &&
          (link?.theme === 'sakura' || link?.theme === 'osmanthus' || link?.theme === 'valentine')
        ) {
          const now = nowT();
          for (let i = 0; i < activeActorCount(); i += 1) {
            if ((link.headPetalUntil[i] ?? 0) > now + 4_500 && actors[i].y <= 0.1) {
              actors[i].expr = 'happy';
              actors[i].eu = now + 1_100;
              triggerActorSquash(actors[i], 0.14);
            }
          }
        }
        drawScene(nowT());
        wakeActive(700);
      } else if (
        targetChanged &&
        derived.mood !== 'sleep' &&
        rafId === null &&
        (link?.theme === 'fireflies' || link?.theme === 'jellyfish')
      ) {
        drawScene(nowT());
      }
    },

    startDrag(actor: 0 | 1 | 2, clientX: number, clientY: number) {
      if (dragActor !== null) {
        releaseDraggedActor();
      }
      stopSkit();
      if (actor === 0) reanchorWorkOnLeadLand = false;
      actors[actor].rt = null;
      dragActor = actor;
      dragMoved = false;
      dragStartClientX = clientX;
      dragStartClientY = clientY;
      dragStartActorX = actors[actor].x;
      dragLastSampleX = clientX;
      dragLastSampleY = clientY;
      dragLastSampleMs = nowT();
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
        a.b = 'dragged';
        a.vx = 0;
        a.vy = 0;
        onEvent?.({ type: 'drag_start', actor: dragActor });
      }
      if (dragMoved) {
        const now = nowT();
        const dtMs = max(8, now - dragLastSampleMs);
        const stepDx = clientX - dragLastSampleX;
        const instVx = (stepDx / dtMs) * 1000;
        const instVy = ((dragLastSampleY - clientY) / dtMs) * 1000;
        dragVelX = dragVelX * 0.55 + cl(instVx, -520, 520) * 0.45;
        dragVelY = dragVelY * 0.55 + cl(instVy, -180, 280) * 0.45;

        // Detect playful mid-air shaking -> dizzy eyes + stars!
        if (abs(stepDx) > 6) {
          const dir = sgn(stepDx);
          if (dragShakeDir !== 0 && dir !== dragShakeDir) {
            dragShakeStamps.push(now);
            dragShakeStamps = dragShakeStamps.filter((t) => now - t < 1_050);
            if (dragShakeStamps.length >= 4 && !dragDizzyEmitted) {
              dragDizzyEmitted = true;
              a.expr = 'dizzy';
              a.eu = now + 2_400;
              a.ku = now + 2_200;
              spawnParticles('star', 5, a.x, PET_CANVAS_H - 42 - a.y);
              onEvent?.({ type: 'drag_dizzy', actor: dragActor });
            }
          }
          dragShakeDir = dir;
        }

        dragLastSampleX = clientX;
        dragLastSampleY = clientY;
        dragLastSampleMs = now;

        a.x = cl(dragStartActorX + dxTotal, 24, trackW - 24);
        a.y = cl(dyTotal + 12, 0, 52);
        if (abs(instVx) > 25) a.facing = instVx >= 0 ? 1 : -1;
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
      const wasDragged = dragMoved || a.b === 'dragged';
      dragActor = null;
      dragMoved = false;

      if (wasDragged) {
        if (hit === 0 && isWorkMood()) {
          reanchorWorkOnLeadLand = true;
        }
        if (isReducedMotion()) {
          a.b = 'stand';
          a.y = 0;
          a.vx = 0;
          a.vy = 0;
          syncHitboxes();
          drawScene(nowT());
          return { dragged: true, comboTriggered: false, wokeUp: false, actor: hit };
        }
        a.b = 'tossed';
        const recent = !cancel && nowT() - dragLastSampleMs < 90;
        a.vx = recent ? dragVelX : 0;
        a.vy = recent ? max(30, dragVelY * 0.7) : cancel ? 0 : 20;
        wakeActive(2_600);
        return { dragged: true, comboTriggered: false, wokeUp: false, actor: hit };
      }

      if (cancel) {
        return { dragged: false, comboTriggered: false, wokeUp: false, actor: hit };
      }

      const now = nowT();
      if (a.b === 'nap' || derived.mood === 'sleep') {
        clickCombo = 0;
        lastClickMs = now;
        a.b = 'stand';
        a.bu = now + 2_400;
        moodA(a, 'angry', now + 1_750, 'flame', now + 1_550);
        triggerActorSquash(a, -0.24);
        hopA(a, max(a.vy, 165), 2);
        spawnParticles('spark', 4, a.x, PET_CANVAS_H - 40);
        wakeActive(2_200);
        return { dragged: false, comboTriggered: false, wokeUp: true, actor: hit };
      }

      clickCombo = now - lastClickMs < 950 ? clickCombo + 1 : 1;
      lastClickMs = now;
      if (a.b === 'sit') a.b = 'stand';
      if (a.b === 'stand') a.bu = max(a.bu, now + 2_400);
      a.pat = now + 1_050;
      triggerActorSquash(a, clickCombo >= 3 ? 0.32 : 0.26);
      hopA(a, max(a.vy, clickCombo >= 3 ? 175 : clickCombo === 2 ? 160 : 150));
      spawnParticles('heart', 3 + min(3, clickCombo), a.x, PET_CANVAS_H - 52 - a.y);
      spawnParticles('heart', 1, a.x, PET_CANVAS_H - 62 - a.y, true);
      if (clickCombo === 3) {
        a.spi = now + 620;
        spawnParticles('note', 3, a.x, PET_CANVAS_H - 42);
        emitPulse(1, a.x);
      } else if (clickCombo === 4) {
        spawnParticles('star', 4, a.x, PET_CANVAS_H - 44);
      }

      if (clickCombo >= 5) {
        clickCombo = 0;
        for (let i = 0; i < activeActorCount(); i += 1) {
          actors[i].spi = now + 1_200;
          hopA(actors[i], 190 + i * 10, 2);
        }
        spawnParticles('burst', 14, a.x, PET_CANVAS_H - 52);
        spawnParticles('star', 2, a.x, PET_CANVAS_H - 64, true);
        emitPulse(2, a.x);
        wakeActive(2_200);
        return { dragged: false, comboTriggered: true, wokeUp: false, patLevel: 3, actor: hit };
      }
      return { dragged: false, comboTriggered: false, wokeUp: false, patLevel: clickCombo >= 3 ? 2 : 1, actor: hit };
    },

    triggerHoverGreet(actor: 0 | 1 | 2) {
      const a = actors[actor];
      const now = nowT();
      if (disposed || !visible || skitActive || now < greetReadyAt[actor] || isHeld(a)) return;
      greetReadyAt[actor] = now + 1_600;
      if (a.b === 'nap' || derived.mood === 'sleep') {
        triggerActorSquash(a, 0.12);
        spawnParticles('zzz', 1, a.x + 8, PET_CANVAS_H - 38);
        return;
      }
      if (!isWorkMood() && abs(mouseLocalX - a.x) > 6) a.facing = mouseLocalX >= a.x ? 1 : -1;
      moodA(a, 'happy', now + 800);
      triggerActorSquash(a, -0.18);
      if (a.y <= 0.1 && !isReducedMotion()) hopA(a, 80);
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
      if (chip && chip.text !== prevText) chipBornAt = nowT();
      if (disposed || !visible) return;
      drawScene(nowT());
      wakeActive(400);
    },

    setTaskChipHidden(hidden: boolean) {
      if (hidden === taskChipHidden) return;
      taskChipHidden = hidden;
      if (!disposed && visible) drawScene(nowT());
    },

    triggerStepBeat(beat: PetStepBeat) {
      const a = actors[0];
      if (disposed || !visible || isHeld(a)) return;
      const now = nowT();
      const count = activeActorCount();
      const headY = PET_CANVAS_H - 52 - a.y;
      if (beat === 'fail') {
        for (let i = 0; i < count; i += 1) {
          const act = actors[i];
          if (isHeld(act)) continue;
          act.expr = 'shock';
          act.eu = now + 1_100;
          triggerActorSquash(act, 0.26);
        }
        spawnParticles('sweat', 3, a.x + 10, headY + 10);
        emitPulse(1, a.x, 'fail');
      } else if (beat === 'ok') {
        triggerActorSquash(a, -0.18);
        spawnParticles('spark', 4, a.x, headY);
        if (count >= 2) {
          // Sidekick pitches a glowing code block over to the lead pet on step completion
          const helper = actors[count >= 3 && rnd() < 0.45 ? 2 : 1];
          if (!isHeld(helper)) {
            helper.facing = a.x >= helper.x ? 1 : -1;
            triggerActorSquash(helper, -0.16);
            if (abs(helper.x - a.x) > 18) {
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
          if (!isHeld(helper)) {
            helper.facing = a.x >= helper.x ? 1 : -1;
            triggerActorSquash(helper, -0.12);
          }
        }
      }
      wakeActive(1_000);
    },

    triggerPat(actor: 0 | 1 | 2 = 0) {
      const a = actors[actor];
      a.pat = nowT() + 950;
      if (a.b === 'nap') a.b = 'stand';
      triggerActorSquash(a, 0.26);
      a.vy = max(a.vy, 150);
      a.y = max(a.y, 1);
      spawnParticles('heart', 4, a.x, PET_CANVAS_H - 52 - a.y);
      spawnParticles('heart', 1, a.x, PET_CANVAS_H - 62 - a.y, true);
      wakeActive(1_300);
    },

    triggerTypingTap(isBackspace = false) {
      const count = activeActorCount();
      const idx = typingTapCursor % count;
      typingTapCursor += 1;
      const a = actors[idx];
      if (isHeld(a)) return;
      if (isBackspace) {
        triggerActorSquash(a, -0.1);
        if (rnd() < 0.22) {
          spawnParticles('sweat', 1, a.x + 8, PET_CANVAS_H - 38);
        }
      } else {
        triggerActorSquash(a, 0.14);
        if (rnd() < 0.28 && a.y <= 0.1) {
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
        vx: planeDir * (135 + rnd() * 45),
        vy: -32,
        life: 0,
        maxLife: 1.15,
        trail: [],
      });
      const count = activeActorCount();
      for (let i = 0; i < count; i += 1) {
        actors[i].vy = 95;
        actors[i].y = max(actors[i].y, 1);
        actors[i].facing = planeDir;
      }
      spawnParticles('spark', 3, lead.x + planeDir * 12, PET_CANVAS_H - 38);
      wakeActive(1_600);
    },

    triggerSlashAlert() {
      slashAlertUntil = nowT() + 1_600;
      wakeActive(1_600);
    },

    triggerBgDoneFlag() {
      bgDoneFlagUntil = nowT() + 2_400;
      triggerActorSquash(actors[0], -0.2);
      spawnParticles('star', 4, actors[0].x + 16, PET_CANVAS_H - 38);
      emitPulse(1, actors[0].x, 'bg_done');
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
            fileDragX = clX(clientX - r.left);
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
      const now = nowT();
      const count = activeActorCount();
      const reduced = isReducedMotion();
      const each = (fn: (a: ActorEntity, i: number) => void) => {
        for (let i = 0; i < count; i += 1) {
          if (actors[i].b !== 'dragged') fn(actors[i], i);
        }
      };
      const hop = (a: ActorEntity, vy: number, y = 1) => {
        if (!reduced) hopA(a, vy, y);
      };
      const setMood = (a: ActorEntity, expr: PetActorExpr, ms: number, prop?: PetActorProp, pMs = ms) => {
        moodA(a, expr, now + ms, prop, prop ? now + pMs : 0);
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
            a.b = 'wander';
            a.tx = clX(leadX + summonDir * i * 32);
            a.bu = now + 2_400;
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
          a.b = 'tossed';
          a.vx = slideDir * (135 + i * 18);
          a.vy = 70;
          a.y = 1;
          setMood(a, 'shock', 1_750, 'sweat');
          triggerActorSquash(a, 0.3);
          spawnParticles('dust', 2, a.x - slideDir * 10, PET_CANVAS_H - 16);
        });
      } else if (kind === 'model_switch') {
        each((a, i) => {
          if (!reduced) a.spi = now + 950;
          hop(a, 125 + i * 12, 2);
          setMood(a, 'happy', 1_800);
          spawnParticles('star', 3, a.x, PET_CANVAS_H - 42);
        });
      } else if (kind === 'session_switch') {
        each((a, i) => {
          a.si = 22 + i * 6;
          hop(a, 85);
          setMood(a, 'happy', 1_200);
        });
        spawnParticles('spark', 3, actors[0].x, PET_CANVAS_H - 38);
      } else if (kind === 'fast_scroll') {
        const gustDir = opts?.dir ?? -1;
        each((a, i) => {
          a.b = 'tossed';
          a.vx = gustDir * (95 + i * 16);
          a.vy = 60 + i * 12;
          a.y = 1;
          a.ku = now + 1_100;
          a.prop = 'sweat';
          a.pu = now + 1_400;
          spawnParticles('dust', 2, a.x, PET_CANVAS_H - 22);
        });
      } else if (kind === 'welcome_back') {
        const mid = cl(trackW * 0.65, 84, trackW - 84);
        each((a, i) => {
          a.b = 'wander';
          a.tx = clX(mid + (i - 1) * 36);
          a.bu = now + 3_000;
          setMood(a, 'happy', 2_400, i === 2 ? 'flag' : 'heart', 2_200);
          hop(a, 135 + i * 14, 2);
          spawnParticles('heart', 2, a.x, PET_CANVAS_H - 40);
        });
      } else if (kind === 'theme_light' || kind === 'theme_dark') {
        each((a) => {
          if (kind === 'theme_light') {
            a.bl = now + 650;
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
          carrier.b = 'wander';
          carrier.tx = clX(actors[0].x - 30);
          carrier.bu = now + 3_200;
        }
        hop(carrier, 85);
        spawnParticles('steam', 2, carrier.x + 12, PET_CANVAS_H - 28);
        spawnParticles('heart', 2, carrier.x, PET_CANVAS_H - 42);
      }

      wakeActive(2_600);
    },

    triggerMicroDrama(kind: PetMicroDramaKind) {
      if (disposed || !config.enabled || obstructed) return;
      const now = nowT();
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
        if (a.b === 'dragged') return;
        if (expr) {
          a.expr = expr;
          a.eu = now + ms;
        }
        if (prop !== undefined) {
          a.prop = prop;
          a.pu = prop ? now + ms - 200 : 0;
        }
        if (vy > 0 && !reduced) {
          a.vy = vy;
          a.y = max(a.y, vy > 120 ? 2 : 1);
        }
      };

      if (kind === 'error') {
        setA(0, 'dizzy', undefined, 2_600);
        if (actors[0].b !== 'dragged') {
          actors[0].ku = now + 2_200;
          triggerActorSquash(actors[0], 0.28);
          spawnParticles('steam', 3, actors[0].x, PET_CANVAS_H - 42);
        }
        setA(1, 'shock', undefined, 2_400, 110);
        setA(2, 'normal', undefined, 2_600, 75);
        if (count >= 3) actors[2].facing = actors[0].x >= actors[2].x ? 1 : -1;
      } else if (kind === 'error_recovered') {
        setA(0, 'smug', 'shades', 2_800, 145);
        if (actors[0].b !== 'dragged') triggerActorSquash(actors[0], -0.25);
        setA(1, 'happy', 'heart', 2_400, 137);
        setA(2, 'happy', 'flag', 2_400, 149);
        spawnParticles('burst', 9, actors[0].x, PET_CANVAS_H - 44);
      } else if (kind === 'long_thinking') {
        setA(1, 'smug', 'sweat', 2_400);
        if (count >= 2 && actors[1].b !== 'dragged') triggerActorSquash(actors[1], 0.14);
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
      const now = nowT();
      const { minX, maxX } = getPlayBounds(true);
      const spawnX =
        dropX !== undefined
          ? cl(dropX, 30, trackW - 30)
          : minX + 24 + rnd() * max(20, maxX - minX - 48);

      activeToy = {
        kind,
        x: spawnX,
        y: 42,
        vx: kind === 'yarn' ? (rnd() > 0.5 ? 1 : -1) * (95 + rnd() * 55) : (rnd() - 0.5) * 35,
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
      const low = min(maxX - 40, minX + 74);
      const high = max(low, maxX - 116);
      const rawAnchor = sumX / count;
      const skitAnchor = cl(rawAnchor, low, high);

      for (let i = 0; i < count; i += 1) {
        actors[i].b = 'skit';
        actors[i].tx = actors[i].x;
        actors[i].hatless = false;
        actors[i].rt = null;
      }

      let climaxAt = 0;
      for (const cue of skit.cues) {
        if (cue.actor < count) climaxAt = max(climaxAt, cue.atMs);
      }
      for (const cue of skit.cues) {
        if (cue.actor >= count) continue;
        const tid = window.setTimeout(() => {
          if (disposed || !skitActive) return;
          const a = actors[cue.actor];
          a.b = 'skit';
          if (cue.dx !== undefined) {
            a.tx = clX(skitAnchor + cue.dx);
          }
          if (cue.face !== undefined) a.fo = cue.face;
          if (cue.hatless !== undefined) a.hatless = cue.hatless;
          if (cue.expr !== undefined) {
            a.expr = cue.expr;
            a.eu = nowT() + (cue.holdMs ?? 2_400) + 400;
          }
          if (cue.prop !== undefined) {
            a.prop = cue.prop;
            a.pu = cue.prop ? nowT() + (cue.holdMs ?? 2_400) + 350 : 0;
          }
          if (cue.hop && !isReducedMotion()) {
            a.vy = cue.hop;
            a.y = max(a.y, 1);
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
      if (canvas.width !== 0) canvas.width = 0;
      if (canvas.height !== 0) canvas.height = 0;
    },
  };
}
