import {
  getPetPresetMeta,
  PET_SPRITES,
  type PetActorExpr,
  type PetActorProp,
  type PetConfig,
  type PetDerivedState,
  type PetSkitDef,
  type PetSpriteKey,
  type PixelSpriteDef,
} from '../../shared/pet.ts';

export const PET_CANVAS_W = 228;
export const PET_CANVAS_H = 86;
export const PET_ACTOR_CX: readonly [number, number, number] = [178, 122, 70];
export const PET_MAIN_CX = PET_ACTOR_CX[0];

type ParticleKind = 'heart' | 'star' | 'sweat' | 'zzz' | 'steam' | 'code' | 'spark' | 'burst';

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

interface ActorAnimSlot {
  dx: number;
  targetDx: number;
  hopY: number;
  hopVy: number;
  faceOverride: 1 | -1 | null;
  expr: PetActorExpr;
  prop: PetActorProp;
  patUntil: number;
}

/**
 * Generates a crisp static inline SVG thumbnail for a pixel sprite (used in Settings cards).
 */
export function buildPetPresetThumbSvg(spriteKey: PetSpriteKey, lightMode: boolean): string {
  const sp = PET_SPRITES[spriteKey];
  const rows = sp.frames[0];
  const palette = lightMode ? sp.lightPalette : sp.darkPalette;
  const rects: string[] = [];

  for (let r = 0; r < rows.length; r += 1) {
    const row = rows[r];
    for (let c = 0; c < row.length; c += 1) {
      const ch = row[c];
      if (ch === '.') continue;
      const fill = palette[ch];
      if (!fill) continue;
      rects.push(`<rect x="${c}" y="${r}" width="1" height="1" fill="${fill}"/>`);
    }
  }

  if (sp.eyePos) {
    const eyeFill = sp.visorEyeColor ?? (lightMode ? '#232836' : '#181b24');
    for (const [ex, ey] of sp.eyePos) {
      rects.push(`<rect x="${ex}" y="${ey}" width="1" height="2" fill="${eyeFill}"/>`);
    }
  }

  return (
    `<svg class="agt-s-pet-preset-thumb" viewBox="-1 -1 ${sp.w + 2} ${sp.h + 1}" ` +
    `shape-rendering="crispEdges" aria-hidden="true">${rects.join('')}</svg>`
  );
}

export interface PetRendererRefs {
  stageEl: HTMLElement;
  actorEl: HTMLElement;
  glowEl: HTMLElement;
  hitboxEl: HTMLElement;
  canvas: HTMLCanvasElement;
}

export type PetSpeechCallback = (actor: 0 | 1 | 2, text: string, durationMs: number) => void;

export interface PetRenderer {
  setConfig: (config: PetConfig) => void;
  setThemeMode: (mode: 'light' | 'dark') => void;
  setDerivedState: (derived: PetDerivedState, latestTps: number | null) => void;
  setObstructed: (obstructed: boolean) => void;
  setVisible: (visible: boolean) => void;
  setPointerPos: (clientX: number, clientY: number) => void;
  syncTrackWidth: () => void;
  hitTestActor: (clientX: number) => 0 | 1 | 2;
  startDrag: (clientX: number, clientY: number) => void;
  moveDrag: (clientX: number, clientY: number) => boolean;
  endDrag: () => { dragged: boolean; comboTriggered: boolean; actor: 0 | 1 | 2 };
  triggerPat: (actor?: 0 | 1 | 2) => void;
  triggerTypingTap: () => void;
  triggerPasteHop: () => void;
  triggerSlashAlert: () => void;
  triggerBgDoneFlag: () => void;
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
  dizzy?: boolean;
  overclock?: boolean;
  alert?: boolean;
  lookX?: number;
  lookY?: number;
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
  const rows = sprite.frames[frameIdx % sprite.frames.length];
  const palette = lightMode ? sprite.lightPalette : sprite.darkPalette;
  const wPx = sprite.w * pixel;
  const hPx = sprite.h * pixel;
  const ox = Math.round(cx - wPx / 2);
  const oy = Math.round(bottomY - hPx + sprite.seatDrop * pixel);

  ctx.save();
  if (opts.flipX) {
    ctx.translate(Math.round(cx), 0);
    ctx.scale(-1, 1);
    ctx.translate(-Math.round(cx), 0);
  }
  if (opts.scaleX !== undefined && opts.scaleY !== undefined) {
    ctx.translate(Math.round(cx), Math.round(bottomY));
    ctx.scale(opts.scaleX, opts.scaleY);
    ctx.translate(-Math.round(cx), -Math.round(bottomY));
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

  if (sprite.eyePos) {
    const eyeColor = sprite.visorEyeColor ?? (lightMode ? '#232836' : '#181b24');
    const lookX = opts.lookX ?? 0;
    const lookY = opts.lookY ?? 0;
    const expr = opts.expr ?? 'normal';

    for (let ei = 0; ei < sprite.eyePos.length; ei += 1) {
      const [ex, ey] = sprite.eyePos[ei];
      const px = ox + ex * pixel;
      const py = oy + ey * pixel;
      ctx.fillStyle = eyeColor;

      if (expr === 'sleep' || opts.blink) {
        ctx.fillRect(px, py + pixel, pixel * 2, Math.max(1.5, Math.round(pixel * 0.5)));
      } else if (expr === 'happy') {
        ctx.fillRect(px, py + Math.round(pixel * 0.45), pixel, Math.round(pixel * 0.6));
        ctx.fillRect(px + pixel, py, pixel, Math.round(pixel * 0.6));
      } else if (opts.dizzy) {
        ctx.fillStyle = '#c96f6f';
        ctx.fillRect(px, py, pixel, pixel);
        ctx.fillRect(px + pixel, py + pixel, pixel, pixel);
        ctx.fillRect(px + pixel, py, pixel, pixel);
        ctx.fillRect(px, py + pixel, pixel, pixel);
      } else if (expr === 'angry') {
        // Slanted angry pixel brow + focused eye
        ctx.fillRect(px, py + pixel * 0.5, pixel, pixel * 1.4);
        ctx.fillStyle = '#c76c6c';
        const slantY = ei === 0 ? 0 : pixel * 0.35;
        ctx.fillRect(px - (ei === 0 ? 1 : 0), py - pixel * 0.4 + slantY, pixel * 1.6, 1.5);
      } else if (expr === 'shock') {
        ctx.fillStyle = lightMode ? '#f8fafc' : '#eef2f7';
        ctx.fillRect(px - 1, py - 1, pixel + 2, pixel * 2 + 1);
        ctx.fillStyle = eyeColor;
        ctx.fillRect(px, py + 1, pixel, pixel);
      } else {
        const gx = opts.flipX ? -lookX : lookX;
        ctx.fillRect(px + gx, py + lookY, pixel, pixel * 1.8);
        if (opts.overclock || opts.alert) {
          ctx.fillStyle = 'rgba(255,255,255,0.75)';
          ctx.fillRect(px + gx, py + lookY, 1, 1);
        }
      }
    }
  }

  ctx.restore();
  return { topY: oy + sprite.headY * pixel };
}

function drawActorProp(
  c: CanvasRenderingContext2D,
  prop: PetActorProp,
  cx: number,
  topY: number,
  floorY: number,
  tSec: number,
  lightMode: boolean
) {
  if (!prop) return;
  const p = 2;
  if (prop === 'anger') {
    // Muted coral pixel anger mark 💢
    const ax = Math.round(cx + 12);
    const ay = Math.round(topY - 6 + Math.sin(tSec * 14) * 1);
    c.fillStyle = '#cf7878';
    c.fillRect(ax, ay, p, p);
    c.fillRect(ax + p * 2, ay, p, p);
    c.fillRect(ax + p, ay + p, p, p);
    c.fillRect(ax, ay + p * 2, p, p);
    c.fillRect(ax + p * 2, ay + p * 2, p, p);
  } else if (prop === 'heart') {
    const hx = Math.round(cx + 12);
    const hy = Math.round(topY - 7 + Math.sin(tSec * 6) * 1.2);
    c.fillStyle = '#cc8896';
    c.fillRect(hx - 2, hy, 2, 2);
    c.fillRect(hx + 1, hy, 2, 2);
    c.fillRect(hx - 1, hy + 2, 3, 2);
  } else if (prop === 'sweat') {
    const sx = Math.round(cx + 12);
    const sy = Math.round(topY + 1 + ((tSec * 7) % 4));
    c.fillStyle = '#7ea8c7';
    c.fillRect(sx, sy, p, p * 1.4);
  } else if (prop === 'coffee') {
    const kx = Math.round(cx + 14);
    const ky = Math.round(floorY - 9);
    c.fillStyle = lightMode ? '#c7cedb' : '#bcc5d6';
    c.fillRect(kx, ky, p * 2.2, p * 2.2);
    c.fillStyle = '#7d5a42';
    c.fillRect(kx + 1, ky, p * 1.6, p * 0.7);
  } else if (prop === 'flag') {
    const fx = Math.round(cx + 12);
    const fy = Math.round(floorY - 18 + Math.sin(tSec * 9) * 1.2);
    c.fillStyle = '#9aa4b8';
    c.fillRect(fx, fy, 1.5, p * 4);
    c.fillStyle = '#5fb896';
    c.fillRect(fx + 1.5, fy, p * 2.2, p * 1.6);
  }
}

/**
 * Creates a self-contained low-overhead Canvas renderer supporting 1–3 horizontal companions and skits.
 * Hibernates completely at 0fps while idle/hidden and runs at ~11fps when active.
 */
export function createPetRenderer(
  refs: PetRendererRefs,
  initialConfig: PetConfig,
  initialTheme: 'light' | 'dark',
  initialDerived: PetDerivedState
): PetRenderer {
  const { stageEl, actorEl, glowEl, hitboxEl, canvas } = refs;
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = PET_CANVAS_W * dpr;
  canvas.height = PET_CANVAS_H * dpr;
  if (ctx) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;
  }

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

  let petX = 0;
  let velX = 0;
  let facing = 1;
  let walkTargetX = 0;
  let walkPauseUntil = 0;
  let trackInitialized = false;

  let mouseX = 0;
  let mouseY = 0;
  let mouseNear = false;

  let dragging = false;
  let dragMoved = false;
  let dragActor: 0 | 1 | 2 = 0;
  let dragStartMouseX = 0;
  let dragStartMouseY = 0;
  let dragStartPetX = 0;
  let liftY = 0;
  let liftVy = 0;

  let squash = 0;
  let squashV = 0;
  let spinUntil = 0;
  let clickCombo = 0;
  let lastClickMs = 0;
  let lightbulbUntil = 0;
  let slashAlertUntil = 0;
  let bgDoneFlagUntil = 0;
  let blinkUntilMs = 0;

  const actorSlots: [ActorAnimSlot, ActorAnimSlot, ActorAnimSlot] = [
    { dx: 0, targetDx: 0, hopY: 0, hopVy: 0, faceOverride: null, expr: 'normal', prop: null, patUntil: 0 },
    { dx: 0, targetDx: 0, hopY: 0, hopVy: 0, faceOverride: null, expr: 'normal', prop: null, patUntil: 0 },
    { dx: 0, targetDx: 0, hopY: 0, hopVy: 0, faceOverride: null, expr: 'normal', prop: null, patUntil: 0 },
  ];

  const sidekickSlide = [0, 0];
  let prevSidekicks = derived.sidekickCount;
  const particles: PetParticle[] = [];

  let skitActive = false;
  let skitTimers: number[] = [];

  let rafId: number | null = null;
  let idleBlinkTimer: number | null = null;
  let lastFrameMs = performance.now();
  let lastDrawMs = 0;
  let activeUntilMs = performance.now() + 1_200;

  const isReducedMotion = (): boolean => Boolean(reducedMotionQuery?.matches);

  const getTrackMetrics = () => {
    const stageW = stageEl.clientWidth || 680;
    const minX = -20;
    const maxX = Math.max(minX, stageW - PET_CANVAS_W + 18);
    const dockX = Math.max(minX, stageW - PET_CANVAS_W + 10);
    return { minX, maxX, dockX };
  };

  const syncHitboxBounds = () => {
    const count = 1 + derived.sidekickCount;
    const width = count === 1 ? 52 : count === 2 ? 106 : 158;
    hitboxEl.style.width = `${width}px`;
  };

  const stopLoops = () => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (idleBlinkTimer !== null) {
      window.clearTimeout(idleBlinkTimer);
      idleBlinkTimer = null;
    }
  };

  const clearSkitTimers = () => {
    for (const id of skitTimers) window.clearTimeout(id);
    skitTimers = [];
  };

  const resetActorSlots = () => {
    for (const slot of actorSlots) {
      slot.targetDx = 0;
      slot.faceOverride = null;
      slot.expr = 'normal';
      slot.prop = null;
    }
  };

  const stopSkit = () => {
    clearSkitTimers();
    if (!skitActive) return;
    skitActive = false;
    resetActorSlots();
    wakeActive(600);
  };

  const spawnParticles = (
    kind: ParticleKind,
    count: number,
    originX = PET_MAIN_CX,
    originY = PET_CANVAS_H - 36
  ) => {
    if (isReducedMotion()) return;
    const mutedSparkCols = ['#90a8d6', '#7ebaa0', '#c9a97e', '#b39cd0'];
    for (let i = 0; i < count; i += 1) {
      if (particles.length >= 12) particles.shift();
      const angle = -Math.PI * 0.2 - Math.random() * Math.PI * 0.6;
      const spd = kind === 'burst' ? 16 + Math.random() * 24 : 8 + Math.random() * 14;
      particles.push({
        kind,
        x: originX + (Math.random() - 0.5) * 18,
        y: originY + (Math.random() - 0.5) * 10,
        vx: kind === 'zzz' || kind === 'steam' ? (Math.random() - 0.3) * 4 : Math.cos(angle) * spd,
        vy: kind === 'zzz' || kind === 'steam' ? -(8 + Math.random() * 6) : Math.sin(angle) * spd,
        life: 0,
        maxLife:
          kind === 'zzz' ? 1.45 : kind === 'burst' ? 0.85 : 0.65 + Math.random() * 0.25,
        size: 2,
        color:
          kind === 'heart'
            ? '#cc8896'
            : kind === 'star'
              ? '#d4be7d'
              : kind === 'sweat'
                ? '#7ea8c7'
                : kind === 'zzz'
                  ? '#959ec9'
                  : kind === 'steam'
                    ? '#9ca6b8'
                    : kind === 'code'
                      ? Math.random() > 0.5
                        ? '#75b59a'
                        : '#85a2d6'
                      : mutedSparkCols[Math.floor(Math.random() * mutedSparkCols.length)],
      });
    }
  };

  const triggerSquash = (impulse = 0.22) => {
    if (isReducedMotion()) {
      drawScene(performance.now());
      return;
    }
    squashV += impulse * 16;
    wakeActive(1_100);
  };

  const applyVisualVars = () => {
    const presetMeta = getPetPresetMeta(config.preset);
    glowEl.style.setProperty('--agt-pet-glow', presetMeta.glow);
    stageEl.setAttribute('data-mood', derived.mood);
    stageEl.setAttribute('data-glow', String(config.glow));
    stageEl.setAttribute('data-interact', String(config.interact));
    stageEl.setAttribute('data-obstructed', String(obstructed));
    const tpsVal = latestTps ?? 80;
    const beamSec = Math.max(1.2, 3.0 - (Math.min(240, tpsVal) / 240) * 1.5);
    stageEl.style.setProperty('--agt-pet-beam-speed', `${beamSec.toFixed(2)}s`);
    syncHitboxBounds();
  };

  const hasActiveSlotPhysics = (nowMs: number): boolean => {
    for (const s of actorSlots) {
      if (Math.abs(s.dx - s.targetDx) > 0.3 || s.hopY > 0.2 || Math.abs(s.hopVy) > 0.2) return true;
      if (nowMs < s.patUntil) return true;
    }
    return false;
  };

  const needsContinuousLoop = (nowMs: number): boolean => {
    if (disposed || !config.enabled || !visible || document.hidden) return false;
    if (isReducedMotion()) return false;
    if (skitActive || hasActiveSlotPhysics(nowMs)) return true;
    if (dragging || liftY > 0.2 || Math.abs(liftVy) > 0.2) return true;
    if (Math.abs(squash) > 0.01 || Math.abs(squashV) > 0.05) return true;
    if (particles.length > 0) return true;
    if (config.motion === 'walk' && derived.mood === 'idle') return true;
    if (derived.mood !== 'idle' && derived.mood !== 'sleep') return true;
    if (nowMs < activeUntilMs || nowMs < spinUntil) return true;
    if (nowMs < bgDoneFlagUntil || nowMs < lightbulbUntil || nowMs < slashAlertUntil) return true;
    return false;
  };

  const scheduleIdleBlink = () => {
    if (
      disposed ||
      idleBlinkTimer !== null ||
      !config.enabled ||
      !visible ||
      document.hidden ||
      isReducedMotion()
    ) {
      return;
    }
    idleBlinkTimer = window.setTimeout(() => {
      idleBlinkTimer = null;
      if (disposed || !config.enabled || !visible || document.hidden) return;
      blinkUntilMs = performance.now() + 160;
      if (derived.mood === 'sleep') {
        spawnParticles('zzz', 1, PET_MAIN_CX + 12, PET_CANVAS_H - 36);
        if (derived.nightCoffee) {
          spawnParticles('steam', 1, PET_MAIN_CX - 22, PET_CANVAS_H - 22);
        }
      }
      wakeActive(580);
    }, 2_600 + Math.random() * 2_000);
  };

  const drawMoodProps = (
    c: CanvasRenderingContext2D,
    cx: number,
    topY: number,
    floorY: number,
    tSec: number,
    nowMs: number
  ) => {
    const p = 2;
    const mood = derived.mood;

    if (nowMs < lightbulbUntil) {
      const lx = Math.round(cx + 18);
      const ly = Math.round(topY - 9 + Math.sin(tSec * 12) * 1.5);
      c.fillStyle = '#d9c37a';
      c.fillRect(lx, ly, p * 2, p * 2);
      c.fillStyle = '#efe5bd';
      c.fillRect(lx + 1, ly - p, p * 2 - 2, p);
      c.fillStyle = '#8b95a8';
      c.fillRect(lx + 1, ly + p * 2, p * 2 - 2, p);
    }

    if (nowMs < slashAlertUntil) {
      const ax = Math.round(cx - 22);
      const ay = Math.round(topY - 4);
      c.fillStyle = '#7c96d6';
      c.fillRect(ax, ay, p, p * 2.5);
      c.fillRect(ax + p, ay - p, p, p);
    }

    if (derived.ctxHeavy) {
      const bx = Math.round(cx + 18);
      const by = Math.round(floorY - 14);
      c.fillStyle = derived.ctxNeedsCompact ? '#c77777' : '#c7a063';
      c.fillRect(bx, by, p * 2.5, p * 3);
      c.fillStyle = 'rgba(255,255,255,0.45)';
      c.fillRect(bx + p * 0.75, by + p, p, p);
      if (Math.sin(tSec * 5) > 0) {
        c.fillStyle = '#7ea8c7';
        c.fillRect(Math.round(cx + 16), Math.round(topY + 3 + ((tSec * 7) % 5)), p, p * 1.3);
      }
    }

    if (derived.highCache) {
      const sx = Math.round(cx + 22);
      const sy = Math.round(topY - 2 + Math.sin(tSec * 5) * 2);
      c.fillStyle = '#c9b87a';
      c.fillRect(sx, sy - p, p, p * 3);
      c.fillRect(sx - p, sy, p * 3, p);
    }

    if (derived.nightCoffee) {
      const hx = Math.round(cx - 24);
      const hy = Math.round(floorY - 10);
      c.fillStyle = lightMode ? '#c7cedb' : '#bcc5d6';
      c.fillRect(hx, hy, p * 2.5, p * 2.5);
      c.fillStyle = '#7d5a42';
      c.fillRect(hx + 1, hy, p * 2, p * 0.8);
      c.fillStyle = '#8b95a8';
      c.fillRect(hx + p * 2.5, hy + p * 0.5, p * 0.8, p);
    }

    if (mood === 'thinking') {
      for (let i = 0; i < 3; i += 1) {
        const bounce = Math.sin(tSec * 5 - i * 1.1) > 0.25 ? -2 : 0;
        c.fillStyle = i === 1 ? '#7c96d6' : '#9a8fd1';
        c.fillRect(Math.round(cx - 8 + i * 6), Math.round(topY - 8 + bounce), p, p);
      }
    }

    if (mood === 'tool_read') {
      const mx = Math.round(cx - 24 + Math.sin(tSec * 4.5) * 3);
      const my = Math.round(floorY - 16 + Math.cos(tSec * 4.5) * 1.5);
      c.fillStyle = '#73a6c7';
      c.fillRect(mx, my, p * 2.5, p * 2.5);
      c.fillStyle = lightMode ? '#eef5fb' : '#cadbe8';
      c.fillRect(mx + p * 0.75, my + p * 0.75, p, p);
      c.fillStyle = '#808b9e';
      c.fillRect(mx + p * 2.5, my + p * 2.5, p, p);
      c.fillRect(mx + p * 3.3, my + p * 3.3, p, p);
    }

    if (mood === 'tool_edit') {
      const kx = Math.round(cx - 26);
      const ky = Math.round(floorY - 8);
      c.fillStyle = lightMode ? '#5d687d' : '#3a4354';
      c.fillRect(kx, ky, p * 5.5, p * 1.8);
      c.fillStyle = Math.floor(tSec * 9) % 2 === 0 ? '#6bb596' : '#7c96d6';
      c.fillRect(kx + p, ky + 1, p, 1.5);
      c.fillRect(kx + p * 2.6, ky + 1, p, 1.5);
      c.fillRect(kx + p * 4, ky + 1, p, 1.5);
    }

    if (mood === 'tool_cmd') {
      const tx = Math.round(cx - 30);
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
      const rx = Math.round(cx - 22);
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
      const bx = Math.round(cx - 20);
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
      const bx = Math.round(cx - 24 - bw / 2);
      const by = Math.round(floorY - bh - 3);
      c.fillStyle = '#9a86ba';
      c.fillRect(bx, by, bw, bh);
      c.fillStyle = '#d9c48c';
      c.fillRect(bx + Math.floor(bw / 2) - 1, by, 2, bh);
    }

    if (nowMs < bgDoneFlagUntil) {
      const fx = Math.round(cx + 20);
      const fy = Math.round(floorY - 20 + Math.sin(tSec * 9) * 1.5);
      c.fillStyle = '#9aa4b8';
      c.fillRect(fx, fy, 1.5, p * 4.5);
      c.fillStyle = '#5fb896';
      c.fillRect(fx + 1.5, fy, p * 2.5, p * 1.8);
    }
  };

  const drawScene = (nowMs: number) => {
    if (!ctx || disposed) return;
    const tSec = nowMs / 1000;
    ctx.clearRect(0, 0, PET_CANVAS_W, PET_CANVAS_H);

    const preset = getPetPresetMeta(config.preset);
    const mainSprite = PET_SPRITES[preset.sprite];
    const baseFloorY = PET_CANVAS_H - 14;
    const mainFloorY = baseFloorY - liftY - actorSlots[0].hopY;
    const pSize = 2.5;

    let lookX = 0;
    let lookY = 0;
    if (config.interact && mouseNear && derived.mood !== 'sleep' && !skitActive && !isReducedMotion()) {
      const rect = actorEl.getBoundingClientRect();
      const dx = mouseX - (rect.left + PET_MAIN_CX);
      const dy = mouseY - (rect.top + mainFloorY - 16);
      lookX = Math.abs(dx) > 16 ? Math.sign(dx) : 0;
      lookY = Math.abs(dy) > 20 ? Math.sign(dy) : 0;
    } else if (derived.mood === 'typing') {
      lookX = -1;
      lookY = 1;
    }

    const isBlinking = nowMs < blinkUntilMs;
    const isSpinning = nowMs < spinUntil;
    const isDizzy = derived.mood === 'error';

    const animHz =
      dragging
        ? 9
        : skitActive
          ? 6
          : derived.mood === 'streaming'
            ? derived.overclock
              ? 6.5
              : 4.5
            : derived.mood === 'celebrate'
              ? 6.5
              : derived.mood === 'typing' || derived.mood.startsWith('tool_')
                ? 5
                : derived.mood === 'compacting'
                  ? 5.5
                  : Math.abs(velX) > 0.15
                    ? 5
                    : 1.4;
    const frameIdx = isReducedMotion() ? 0 : Math.floor(tSec * animHz) % 2;

    // 1. Draw up to 2 side-by-side mini companions (index 1 = left-1 cat, index 2 = left-2 wisp)
    const sidekickSprites: readonly [PixelSpriteDef, PixelSpriteDef] = [
      PET_SPRITES.mini_cat,
      PET_SPRITES.mini_wisp,
    ];
    for (let idx = 1; idx <= derived.sidekickCount && idx <= 2; idx += 1) {
      const slot = actorSlots[idx];
      const sp = sidekickSprites[idx - 1];
      const bob = isReducedMotion() ? 0 : Math.sin(tSec * 2.8 + idx * 1.4) * 0.9;
      const sx = PET_ACTOR_CX[idx] + slot.dx - sidekickSlide[idx - 1];
      const sy = baseFloorY - slot.hopY + bob;

      const slotExpr: PetActorExpr =
        slot.expr !== 'normal'
          ? slot.expr
          : nowMs < slot.patUntil || derived.mood === 'celebrate'
            ? 'happy'
            : derived.mood === 'sleep'
              ? 'sleep'
              : 'normal';

      ctx.globalAlpha = 0.92;
      const sBox = drawSprite(ctx, sp, lightMode, sx, sy, 2.1, frameIdx + idx, {
        flipX: slot.faceOverride !== null ? slot.faceOverride < 0 : false,
        blink: isBlinking && slotExpr === 'normal',
        expr: slotExpr,
        dizzy: isDizzy && !skitActive,
        lookX: slotExpr === 'normal' ? lookX : 0,
        lookY: slotExpr === 'normal' ? lookY : 0,
      });

      if (slot.prop) {
        drawActorProp(ctx, slot.prop, sx, sBox.topY, sy, tSec, lightMode);
      } else if (derived.parallelTaskCount >= idx && derived.mood !== 'sleep') {
        // Subtle indicator dot when this sidekick also represents an active background task
        ctx.fillStyle = idx === 1 ? '#7c96d6' : '#5fb896';
        ctx.globalAlpha = 0.45 + (isReducedMotion() ? 0.15 : Math.sin(tSec * 4 + idx) * 0.25);
        ctx.fillRect(Math.round(sx - 1), Math.round(sy - 21), 2, 2);
      }
      ctx.globalAlpha = 1;
    }

    // 2. Draw main companion (index 0)
    const mainSlot = actorSlots[0];
    const breathe = isReducedMotion()
      ? 0
      : derived.mood === 'sleep'
        ? Math.sin(tSec * 1.8) * 0.6
        : derived.mood === 'streaming' || derived.mood === 'celebrate'
          ? Math.abs(Math.sin(tSec * (derived.overclock ? 8.5 : 5.5))) * -2.2
          : Math.sin(tSec * 2.6) * 0.7;

    const mainExpr: PetActorExpr =
      mainSlot.expr !== 'normal'
        ? mainSlot.expr
        : nowMs < mainSlot.patUntil || derived.mood === 'celebrate'
          ? 'happy'
          : derived.mood === 'sleep'
            ? 'sleep'
            : 'normal';

    const sx = 1 + squash * 0.18;
    const sy = 1 - squash * 0.18;
    const mainFlip = isSpinning
      ? Math.floor(tSec * 12) % 2 === 0
      : mainSlot.faceOverride !== null
        ? mainSlot.faceOverride < 0
        : facing < 0;
    const drawX = PET_MAIN_CX + mainSlot.dx + (dragging ? Math.sin(tSec * 18) * 1.8 : 0);

    const box = drawSprite(ctx, mainSprite, lightMode, drawX, mainFloorY + breathe, pSize, frameIdx, {
      flipX: mainFlip,
      scaleX: sx,
      scaleY: sy,
      blink: isBlinking && mainExpr === 'normal',
      expr: mainExpr,
      dizzy: isDizzy && !skitActive,
      overclock: derived.overclock,
      alert: nowMs < slashAlertUntil,
      lookX: mainExpr === 'normal' ? lookX : 0,
      lookY: mainExpr === 'normal' ? lookY : 0,
    });

    if (mainSlot.prop) {
      drawActorProp(ctx, mainSlot.prop, drawX, box.topY, mainFloorY, tSec, lightMode);
    }
    drawMoodProps(ctx, drawX, box.topY, mainFloorY, isReducedMotion() ? 0 : tSec, nowMs);

    // 3. Soft muted particles
    for (const pt of particles) {
      const alpha = Math.max(0, (1 - pt.life / pt.maxLife) * 0.72);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = pt.color;
      const px = Math.round(pt.x);
      const py = Math.round(pt.y);
      if (pt.kind === 'heart') {
        ctx.fillRect(px - 2, py - 1, 2, 2);
        ctx.fillRect(px + 1, py - 1, 2, 2);
        ctx.fillRect(px - 1, py + 1, 3, 2);
      } else if (pt.kind === 'zzz') {
        ctx.font = 'bold 8px monospace';
        ctx.fillText(pt.life > 0.7 ? 'Z' : 'z', px, py);
      } else if (pt.kind === 'code') {
        ctx.font = 'bold 8px monospace';
        ctx.fillText(Math.floor(pt.x) % 2 === 0 ? '{}' : '<>', px, py);
      } else {
        ctx.fillRect(px, py, pt.size, pt.size);
      }
    }
    ctx.globalAlpha = 1;
  };

  const updatePhysics = (dt: number, nowMs: number) => {
    const { minX, maxX, dockX } = getTrackMetrics();
    if (!trackInitialized) {
      petX = dockX;
      walkTargetX = Math.max(minX + 24, dockX - 160);
      trackInitialized = true;
    }

    if (!dragging) {
      if (config.motion === 'dock' || derived.mood !== 'idle' || skitActive || isReducedMotion()) {
        const target = config.motion === 'dock' ? dockX : petX;
        const clamped = Math.max(minX, Math.min(maxX, target));
        const dx = clamped - petX;
        if (Math.abs(dx) > 0.5) {
          velX = dx * Math.min(1, dt * 8);
          petX += velX;
        } else {
          velX = 0;
          if (config.motion === 'dock') facing = 1;
        }
      } else {
        if (nowMs > walkPauseUntil) {
          const dx = walkTargetX - petX;
          if (Math.abs(dx) < 6) {
            velX = 0;
            walkPauseUntil = nowMs + 1_800 + Math.random() * 2_600;
            walkTargetX = minX + 24 + Math.random() * Math.max(10, maxX - minX - 48);
          } else {
            const dir = Math.sign(dx);
            facing = dir;
            velX = dir * 28 * dt;
            petX = Math.max(minX, Math.min(maxX, petX + velX));
          }
        } else {
          velX = 0;
        }
      }
    }

    if (!dragging && (liftY > 0 || liftVy !== 0)) {
      liftVy -= 720 * dt;
      liftY += liftVy * dt;
      if (liftY <= 0) {
        liftY = 0;
        if (Math.abs(liftVy) > 85) {
          liftVy = -liftVy * 0.34;
          triggerSquash(0.2);
        } else {
          liftVy = 0;
          triggerSquash(0.1);
        }
      }
    }

    // Per-actor skit slide & gravity hop physics
    for (const slot of actorSlots) {
      const ddx = slot.targetDx - slot.dx;
      if (Math.abs(ddx) > 0.15) {
        slot.dx += ddx * Math.min(1, dt * 11);
      } else {
        slot.dx = slot.targetDx;
      }

      if (slot.hopY > 0 || slot.hopVy !== 0) {
        slot.hopVy -= 560 * dt;
        slot.hopY += slot.hopVy * dt;
        if (slot.hopY <= 0) {
          slot.hopY = 0;
          slot.hopVy = 0;
        }
      }
    }

    squashV += (-145 * squash - 12 * squashV) * dt;
    squash += squashV * dt;

    if (derived.sidekickCount > prevSidekicks) {
      for (let i = prevSidekicks; i < derived.sidekickCount && i < 2; i += 1) {
        sidekickSlide[i] = 16;
      }
    }
    prevSidekicks = derived.sidekickCount;
    for (let i = 0; i < 2; i += 1) {
      sidekickSlide[i] = sidekickSlide[i] > 0.2 ? Math.max(0, sidekickSlide[i] - 75 * dt) : 0;
    }

    if (!isReducedMotion()) {
      if (derived.mood === 'streaming' && Math.random() < dt * (derived.overclock ? 3.0 : 1.6)) {
        spawnParticles('spark', 1, PET_MAIN_CX, PET_CANVAS_H - 36);
      } else if (derived.mood === 'tool_edit' && Math.random() < dt * 2.2) {
        spawnParticles('code', 1, PET_MAIN_CX - 20, PET_CANVAS_H - 18);
      } else if (derived.mood === 'compacting' && Math.random() < dt * 2.4) {
        spawnParticles('star', 1, PET_MAIN_CX - 22, PET_CANVAS_H - 20);
      }
    }

    for (let i = particles.length - 1; i >= 0; i -= 1) {
      const pt = particles[i];
      pt.life += dt;
      if (pt.life >= pt.maxLife) {
        particles.splice(i, 1);
        continue;
      }
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      if (pt.kind === 'burst' || pt.kind === 'sweat') {
        pt.vy += 65 * dt;
      }
    }

    actorEl.style.transform = `translate3d(${petX.toFixed(1)}px, 0, 0)`;
  };

  const loop = (nowMs: number) => {
    rafId = null;
    if (disposed || !config.enabled || !visible || document.hidden) {
      return;
    }

    const dt = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
    lastFrameMs = nowMs;

    const highPhysics =
      dragging ||
      liftY > 0.5 ||
      Math.abs(squash) > 0.02 ||
      actorSlots.some((s) => s.hopY > 0.5) ||
      (config.motion === 'walk' && Math.abs(velX) > 0.1);
    const frameInterval = highPhysics ? 24 : 90;

    updatePhysics(dt, nowMs);

    if (nowMs - lastDrawMs >= frameInterval) {
      lastDrawMs = nowMs;
      drawScene(nowMs);
    }

    if (needsContinuousLoop(nowMs)) {
      rafId = window.requestAnimationFrame(loop);
    } else {
      scheduleIdleBlink();
    }
  };

  const wakeActive = (durationMs = 1_400) => {
    if (disposed || !config.enabled) return;
    if (isReducedMotion()) {
      const { dockX } = getTrackMetrics();
      petX = dockX;
      actorEl.style.transform = `translate3d(${petX.toFixed(1)}px, 0, 0)`;
      drawScene(performance.now());
      return;
    }
    activeUntilMs = Math.max(activeUntilMs, performance.now() + durationMs);
    if (idleBlinkTimer !== null) {
      window.clearTimeout(idleBlinkTimer);
      idleBlinkTimer = null;
    }
    if (rafId === null && visible && !document.hidden) {
      lastFrameMs = performance.now();
      rafId = window.requestAnimationFrame(loop);
    }
  };

  const hitTestActor = (clientX: number): 0 | 1 | 2 => {
    const rect = actorEl.getBoundingClientRect();
    const localX = clientX - rect.left;
    const count = 1 + derived.sidekickCount;
    let best: 0 | 1 | 2 = 0;
    let bestDist = Infinity;
    for (let i = 0; i < count && i < 3; i += 1) {
      const d = Math.abs(localX - (PET_ACTOR_CX[i] + actorSlots[i].dx));
      if (d < bestDist) {
        bestDist = d;
        best = i as 0 | 1 | 2;
      }
    }
    return best;
  };

  applyVisualVars();
  const initMetrics = getTrackMetrics();
  petX = initMetrics.dockX;
  walkTargetX = Math.max(initMetrics.minX + 24, initMetrics.dockX - 160);
  trackInitialized = stageEl.clientWidth > 0;
  actorEl.style.transform = `translate3d(${petX.toFixed(1)}px, 0, 0)`;
  drawScene(performance.now());
  wakeActive(1_200);

  return {
    setConfig(next: PetConfig) {
      const prevMotion = config.motion;
      config = { ...next };
      applyVisualVars();
      if (config.motion === 'walk' && prevMotion !== 'walk') {
        const { minX } = getTrackMetrics();
        walkTargetX = minX + 48;
        walkPauseUntil = 0;
      }
      if (!config.enabled) {
        stopSkit();
        stopLoops();
        return;
      }
      drawScene(performance.now());
      wakeActive(1_400);
    },

    setThemeMode(mode: 'light' | 'dark') {
      const nextLight = mode === 'light';
      if (nextLight === lightMode) return;
      lightMode = nextLight;
      drawScene(performance.now());
    },

    setDerivedState(next: PetDerivedState, tps: number | null) {
      const prevMood = derived.mood;
      derived = { ...next };
      latestTps = tps;
      if (derived.mood !== 'idle' && skitActive) {
        stopSkit();
      }
      applyVisualVars();

      if (prevMood !== derived.mood) {
        if (prevMood === 'thinking' && derived.mood === 'streaming') {
          lightbulbUntil = performance.now() + 1_300;
          spawnParticles('star', 3, PET_MAIN_CX, PET_CANVAS_H - 42);
          triggerSquash(-0.18);
        } else if (derived.mood === 'celebrate') {
          triggerSquash(-0.26);
          spawnParticles('burst', 6, PET_MAIN_CX, PET_CANVAS_H - 40);
          for (let i = 1; i <= derived.sidekickCount && i <= 2; i += 1) {
            actorSlots[i].hopVy = 90 + i * 15;
            actorSlots[i].hopY = 1;
          }
        } else if (derived.mood === 'compacting') {
          triggerSquash(0.22);
          spawnParticles('star', 3, PET_MAIN_CX - 18, PET_CANVAS_H - 30);
        } else if (derived.mood === 'error') {
          triggerSquash(0.18);
          spawnParticles('sweat', 2, PET_MAIN_CX + 12, PET_CANVAS_H - 34);
        }
      }
      drawScene(performance.now());
      wakeActive(1_800);
    },

    setObstructed(next: boolean) {
      if (next === obstructed) return;
      obstructed = next;
      if (obstructed) stopSkit();
      applyVisualVars();
      drawScene(performance.now());
    },

    setVisible(next: boolean) {
      if (next === visible) return;
      visible = next;
      if (!visible) {
        stopSkit();
        stopLoops();
      } else {
        drawScene(performance.now());
        wakeActive(900);
      }
    },

    setPointerPos(clientX: number, clientY: number) {
      if (!config.interact || !visible || document.hidden || isReducedMotion()) return;
      mouseX = clientX;
      mouseY = clientY;
      const r = actorEl.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return;
      const dist = Math.hypot(clientX - (r.left + PET_MAIN_CX), clientY - (r.top + PET_CANVAS_H - 28));
      const nextNear = dist < 240;
      if (nextNear || mouseNear) {
        mouseNear = nextNear;
        wakeActive(650);
      }
    },

    syncTrackWidth() {
      const { minX, maxX, dockX } = getTrackMetrics();
      if (stageEl.clientWidth > 0) trackInitialized = true;
      petX = config.motion === 'dock' ? dockX : Math.max(minX, Math.min(maxX, petX));
      actorEl.style.transform = `translate3d(${petX.toFixed(1)}px, 0, 0)`;
      drawScene(performance.now());
    },

    hitTestActor,

    startDrag(clientX: number, clientY: number) {
      stopSkit();
      dragging = true;
      dragMoved = false;
      dragActor = hitTestActor(clientX);
      dragStartMouseX = clientX;
      dragStartMouseY = clientY;
      dragStartPetX = petX;
      wakeActive(2_400);
    },

    moveDrag(clientX: number, clientY: number): boolean {
      if (!dragging) return false;
      const dx = clientX - dragStartMouseX;
      const dy = dragStartMouseY - clientY;
      if (Math.hypot(dx, dy) > 4) dragMoved = true;
      if (dragMoved) {
        const { minX, maxX } = getTrackMetrics();
        petX = Math.max(minX, Math.min(maxX, dragStartPetX + dx));
        liftY = Math.max(0, Math.min(44, dy + 10));
        liftVy = 0;
      }
      return dragMoved;
    },

    endDrag(): { dragged: boolean; comboTriggered: boolean; actor: 0 | 1 | 2 } {
      const hit = dragActor;
      if (!dragging) return { dragged: false, comboTriggered: false, actor: hit };
      dragging = false;
      if (dragMoved) {
        walkTargetX = petX;
        walkPauseUntil = performance.now() + 2_500;
        wakeActive(2_000);
        return { dragged: true, comboTriggered: false, actor: hit };
      }

      const now = performance.now();
      clickCombo = now - lastClickMs < 900 ? clickCombo + 1 : 1;
      lastClickMs = now;
      actorSlots[hit].patUntil = now + 950;
      if (hit === 0) {
        triggerSquash(0.24);
      } else {
        actorSlots[hit].hopVy = 115;
        actorSlots[hit].hopY = 1;
        wakeActive(1_200);
      }
      spawnParticles('heart', 3, PET_ACTOR_CX[hit], PET_CANVAS_H - 36);

      if (clickCombo >= 5) {
        clickCombo = 0;
        spinUntil = now + 1_200;
        liftVy = 155;
        liftY = 2;
        for (let i = 1; i <= derived.sidekickCount && i <= 2; i += 1) {
          actorSlots[i].hopVy = 135;
          actorSlots[i].hopY = 1;
        }
        spawnParticles('burst', 8, PET_MAIN_CX, PET_CANVAS_H - 38);
        wakeActive(2_000);
        return { dragged: false, comboTriggered: true, actor: hit };
      }
      return { dragged: false, comboTriggered: false, actor: hit };
    },

    triggerPat(actor: 0 | 1 | 2 = 0) {
      actorSlots[actor].patUntil = performance.now() + 950;
      if (actor === 0) {
        triggerSquash(0.24);
      } else {
        actorSlots[actor].hopVy = 115;
        actorSlots[actor].hopY = 1;
        wakeActive(1_200);
      }
      spawnParticles('heart', 3, PET_ACTOR_CX[actor], PET_CANVAS_H - 36);
    },

    triggerTypingTap() {
      triggerSquash(0.06);
    },

    triggerPasteHop() {
      if (!isReducedMotion()) {
        liftVy = 120;
        liftY = 2;
        spawnParticles('star', 3, PET_MAIN_CX, PET_CANVAS_H - 36);
      }
      wakeActive(1_200);
    },

    triggerSlashAlert() {
      slashAlertUntil = performance.now() + 1_600;
      wakeActive(1_600);
    },

    triggerBgDoneFlag() {
      bgDoneFlagUntil = performance.now() + 2_400;
      triggerSquash(-0.18);
      spawnParticles('star', 4, PET_MAIN_CX + 16, PET_CANVAS_H - 36);
      wakeActive(2_400);
    },

    playSkit(skit: PetSkitDef, locale: 'zh' | 'en', onSpeech: PetSpeechCallback): boolean {
      const activeCount = 1 + derived.sidekickCount;
      if (disposed || !config.enabled || activeCount < skit.minActors || obstructed || dragging) {
        return false;
      }
      stopSkit();
      skitActive = true;
      wakeActive(skit.durationMs + 800);

      for (const cue of skit.cues) {
        if (cue.actor >= activeCount) continue;
        const tid = window.setTimeout(() => {
          if (disposed || !skitActive) return;
          const slot = actorSlots[cue.actor];
          if (cue.dx !== undefined) slot.targetDx = cue.dx;
          if (cue.face !== undefined) slot.faceOverride = cue.face;
          if (cue.expr !== undefined) slot.expr = cue.expr;
          if (cue.prop !== undefined) slot.prop = cue.prop;
          if (cue.hop && !isReducedMotion()) {
            slot.hopVy = cue.hop;
            slot.hopY = 1;
          }
          if (cue.prop === 'heart') {
            spawnParticles('heart', 2, PET_ACTOR_CX[cue.actor] + slot.dx, PET_CANVAS_H - 34);
          } else if (cue.prop === 'sweat') {
            spawnParticles('sweat', 1, PET_ACTOR_CX[cue.actor] + slot.dx + 10, PET_CANVAS_H - 32);
          } else if (cue.expr === 'sleep') {
            spawnParticles('zzz', 1, PET_ACTOR_CX[cue.actor] + 10, PET_CANVAS_H - 32);
          }
          const line = locale === 'zh' ? cue.textZh : cue.textEn;
          if (line) {
            onSpeech(cue.actor, line, cue.holdMs ?? 1_550);
          }
          wakeActive(1_600);
        }, cue.atMs);
        skitTimers.push(tid);
      }

      const endTid = window.setTimeout(() => {
        if (disposed) return;
        skitActive = false;
        resetActorSlots();
        wakeActive(700);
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
      particles.length = 0;
    },
  };
}
