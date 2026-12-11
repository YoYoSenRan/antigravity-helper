import { PET_ATLAS_RIG_CELL, PET_ATLAS_RIG_Y } from '../../../shared/features/pet-atlas-meta.ts';
import type { PetActorExpr } from '../../../shared/features/pet.ts';
import type { PetAtlasDrawable } from './atlas.ts';

/**
 * Modular Live2D-Lite 2D skeletal rig state & 60fps spring-physics renderer for Oat Cat.
 * Uses a compact 32-slot Float64Array for zero-GC 60fps spring integration.
 */
export interface PetRigState {
  readonly v: Float64Array;
}

export interface PetRigFrameInput {
  dt: number;
  tSec: number;
  nowMs: number;
  vx: number;
  vy: number;
  y: number;
  squash: number;
  flipX: boolean;
  expr: PetActorExpr;
  sitPose: boolean;
  isDragged: boolean;
  isWorking: boolean;
  dizzy: boolean;
  alert: boolean;
  overclock: boolean;
  lookX: number;
  lookY: number;
  reducedMotion: boolean;
}

export function createPetRigState(nowMs: number, phaseOffset = 0): PetRigState {
  const v = new Float64Array(32);
  v[16] = phaseOffset;
  v[24] = -1;
  v[25] = nowMs + 1_600 + Math.random() * 2_400;
  v[27] = nowMs + 3_500 + Math.random() * 4_000;
  v[29] = 1;
  return { v };
}

const sp = (v: Float64Array, i: number, t: number, k: number, c: number, dt: number) => {
  const nv = v[i + 1] + ((t - v[i]) * k - v[i + 1] * c) * dt;
  v[i + 1] = nv;
  v[i] += nv * dt;
};
const lr = (v: Float64Array, i: number, t: number, r: number, dt: number) => {
  v[i] += (t - v[i]) * (1 - Math.exp(-r * dt));
};
const cl = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);

export function updatePetRigState(s: PetRigState, inp: PetRigFrameInput): void {
  const { vx, vy, y, squash, flipX, expr, sitPose, isDragged, isWorking, dizzy, alert, overclock, lookX, lookY, reducedMotion, tSec, nowMs } = inp;
  const v = s.v;
  const dt = cl(inp.dt, 0.001, 0.05);
  const spd = Math.abs(vx);
  const dir = flipX ? -1 : 1;
  const lx = cl(lookX * dir, -1, 1);
  const ly = cl(lookY, -1, 1);
  const slp = expr === 'sleep';
  const shk = dizzy || expr === 'shock' || expr === 'dizzy';
  const hpy = expr === 'happy';
  const air = y > 2.5 || isDragged;

  lr(v, 17, !air && !sitPose && !slp && spd > 2 ? Math.min(1, spd / 24) : 0, 14, dt);
  lr(v, 18, !air && (sitPose || slp) ? 1 : 0, 10, dt);
  lr(v, 19, air ? 1 : 0, 16, dt);
  lr(v, 20, !air && !slp && isWorking ? 1 : 0, 12, dt);
  lr(v, 21, hpy ? 1 : 0, 14, dt);
  lr(v, 22, shk ? 1 : 0, 18, dt);

  if (reducedMotion) {
    v.fill(0, 0, 12);
    v[12] = lx * 0.5;
    v[14] = ly * 0.5;
    v[23] = slp ? 1 : 0;
    return;
  }

  if (spd > 1.5 && !air) v[16] += Math.max(4.5, spd * 0.16) * dt;
  else lr(v, 16, Math.round(v[16] / 3.1416) * 3.1416, 10, dt);

  if (slp || shk || hpy) {
    lr(v, 23, slp ? 1 : 0, slp ? 14 : 18, dt);
    v[24] = -1;
  } else if (v[24] >= 0) {
    v[24] += dt / 0.155;
    if (v[24] >= 1) {
      v[24] = -1;
      v[23] = 0;
      if (v[26]) {
        v[26] = 0;
        v[25] = nowMs + 140;
      } else {
        v[25] = nowMs + 2_200 + Math.random() * 3_400;
        v[26] = Math.random() < 0.22 ? 1 : 0;
      }
    } else {
      const p = v[24];
      v[23] = p < 0.42 ? Math.sin((p / 0.42) * 1.5708) : Math.cos(((p - 0.42) / 0.58) * 1.5708);
    }
  } else {
    lr(v, 23, 0, 20, dt);
    if (nowMs >= v[25]) v[24] = 0;
  }

  if (nowMs >= v[27] && !slp && !shk) {
    v[29] = Math.random() < 0.5 ? -1 : 1;
    v[28] = nowMs + 240;
    v[27] = nowMs + 3_800 + Math.random() * 4_800;
  }
  const tw = nowMs < v[28] ? Math.sin(((v[28] - nowMs) / 240) * 6.2832) * 0.24 : 0;
  const ax = cl((vx - v[30]) / dt, -400, 400);
  const ay = cl((vy - v[31]) / dt, -600, 600);
  v[30] = vx;
  v[31] = vy;

  const [wB, sB, , wkB, hB, shB] = [v[17], v[18], v[19], v[20], v[21], v[22]];
  sp(v, 12, slp ? 0 : lx, 110, 16, dt);
  sp(v, 14, slp ? 0.35 : ly, 110, 16, dt);
  sp(v, 0, lx * 1.4 + wkB * 2.2 - ax * 0.0025 * dir + (isDragged ? Math.sin(tSec * 14) * 1.2 : 0), 140, 16, dt);
  sp(
    v,
    2,
    Math.sin(tSec * (slp ? 1.55 : overclock ? 5.2 : 2.35)) * (slp ? 0.8 : 1.05) +
      sB * 5.2 +
      wkB * (1.6 + Math.sin(tSec * (overclock ? 15 : 10)) * 0.9) -
      hB * Math.abs(Math.sin(tSec * 9.5)) * 2.2 +
      squash * 5.5 +
      ay * 0.003,
    160,
    15,
    dt
  );
  sp(
    v,
    4,
    lx * 0.095 +
      (slp ? 0.07 : 0) +
      wkB * 0.08 +
      hB * Math.sin(tSec * 9) * 0.1 +
      shB * Math.sin(tSec * 28) * 0.06 +
      Math.sin(v[16]) * 0.045 * wB -
      ax * 0.00025 * dir,
    130,
    14,
    dt
  );
  const eIn = -v[3] * 0.012 - vy * 0.0012;
  const eB = shB * -0.52 + (slp ? -0.22 : 0) + (alert ? 0.16 : 0) + hB * 0.12 + wkB * 0.06;
  sp(v, 6, eB + eIn + (v[29] < 0 ? tw : 0), 190, 12, dt);
  sp(v, 8, eB + eIn * 0.92 + (v[29] > 0 ? tw : 0), 180, 11.5, dt);
  sp(
    v,
    10,
    Math.sin(tSec * (hB > 0.3 || wB > 0.3 ? 6.8 : slp ? 1.1 : 2.6)) *
      (hB > 0.3 ? 0.38 : wB > 0.3 ? 0.28 : slp ? 0.07 : 0.18) +
      shB * (0.18 + Math.sin(tSec * 26) * 0.08) -
      sB * 0.35 -
      vx * 0.0016 * dir,
    95,
    9.5,
    dt
  );
}

const TAU = 6.2832;
const pt = (
  c: CanvasRenderingContext2D,
  img: PetAtlasDrawable,
  idx: number,
  x: number,
  y: number,
  w: number,
  h: number,
  au: number,
  av: number,
  rot = 0,
  sx = 1,
  sy = 1
) => {
  c.save();
  c.translate(x, y);
  if (rot) c.rotate(rot);
  if (sx !== 1 || sy !== 1) c.scale(sx, sy);
  c.drawImage(img, (idx & 3) * PET_ATLAS_RIG_CELL, PET_ATLAS_RIG_Y + (idx >> 2) * PET_ATLAS_RIG_CELL, PET_ATLAS_RIG_CELL, PET_ATLAS_RIG_CELL, -w * au, -h * av, w, h);
  c.restore();
};

const ell = (c: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number, fill?: string | CanvasGradient, stroke?: string, lw = 1.5) => {
  c.beginPath();
  c.ellipse(x, y, rx, ry, 0, 0, TAU);
  if (fill) {
    c.fillStyle = fill;
    c.fill();
  }
  if (stroke) {
    c.strokeStyle = stroke;
    c.lineWidth = lw;
    c.stroke();
  }
};

const qc = (c: CanvasRenderingContext2D, x0: number, y0: number, cx: number, cy: number, x1: number, y1: number, lw: number) => {
  c.lineWidth = lw;
  c.beginPath();
  c.moveTo(x0, y0);
  c.quadraticCurveTo(cx, cy, x1, y1);
  c.stroke();
};

const ln = (c: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, lw: number) => {
  c.lineWidth = lw;
  c.beginPath();
  c.moveTo(x0, y0);
  c.lineTo(x1, y1);
  c.stroke();
};

function drawFace(c: CanvasRenderingContext2D, v: Float64Array, inp: PetRigFrameInput): void {
  const { expr, dizzy, tSec, reducedMotion, overclock, alert } = inp;
  const [exO, eyO, wkB, blk] = [v[12], v[14], v[20], v[23]];
  const px = exO * 1.35;
  const py = eyO * 0.85;
  const slp = expr === 'sleep';
  const hpy = expr === 'happy';
  const shk = dizzy || expr === 'shock' || expr === 'dizzy';
  const ang = expr === 'angry';
  const smg = expr === 'smug';
  const ink = '#3a2b26';

  c.save();
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.strokeStyle = ink;

  for (let i = 0; i < 2; i += 1) {
    const ex = (i ? 12.1 : -1.4) + px;
    const ey = (i ? 0.6 : 0.8) + py;
    const rx = i ? 3.43 : 3.65;
    const ry = 3.95;

    if (hpy) {
      qc(c, ex - rx * 0.95, ey + 1, ex, ey - 3.3, ex + rx * 0.95, ey + 1, 2.05);
    } else if (slp || blk > 0.88) {
      qc(c, ex - rx * 0.92, ey + 0.2, ex, ey + 2.7, ex + rx * 0.92, ey + 0.1, 1.9);
    } else if (shk) {
      ell(c, ex, ey, rx * 1.12, ry * 1.08, '#fffdf9', ink, 1.55);
      if (dizzy || expr === 'dizzy') {
        c.lineWidth = 1.2;
        c.beginPath();
        for (let k = 0; k <= 14; k += 1) {
          const a = tSec * 7 + k * 0.58;
          const r = k * 0.18;
          if (k === 0) c.moveTo(ex + Math.cos(a) * r, ey + Math.sin(a) * r);
          else c.lineTo(ex + Math.cos(a) * r, ey + Math.sin(a) * r);
        }
        c.stroke();
      } else {
        const jx = reducedMotion ? 0 : Math.sin(tSec * 42 + i * 2) * 0.45;
        const jy = reducedMotion ? 0 : Math.cos(tSec * 37 + i) * 0.45;
        ell(c, ex + exO * 0.9 + jx, ey + eyO * 0.7 + jy, 1.25, 1.25, ink);
      }
    } else {
      const lid = Math.max(blk, smg ? 0.44 : 0);
      const oh = Math.max(0.8, ry * (1 - lid * 0.88));
      const cy = ey + lid * 1.6;
      const gx = ex + exO * 1.55;
      const gy = cy + eyO * 1.15;

      c.save();
      c.beginPath();
      c.ellipse(ex, cy, rx, oh, 0, 0, TAU);
      c.clip();
      c.fillStyle = '#fffaf2';
      c.fillRect(ex - rx - 1, cy - ry - 1, rx * 2 + 2, ry * 2 + 2);
      let iris: string | CanvasGradient = '#33221c';
      if (typeof c.createRadialGradient === 'function') {
        const g = c.createRadialGradient(gx, gy + 1.4, 0.5, gx, gy, rx * 1.15);
        g.addColorStop(0, '#c89b63');
        g.addColorStop(0.45, '#593c2c');
        g.addColorStop(1, '#261a16');
        iris = g;
      }
      ell(c, gx, gy, rx * 0.9, ry * 0.92, iris);
      ell(c, gx, gy - 0.15, rx * 0.52, ry * 0.56, '#1f1512');
      ell(c, gx + 0.2, gy + ry * 0.46, rx * 0.45, ry * 0.22, 'rgba(244,206,146,0.55)');
      const sb = overclock || alert ? 1.18 : 1;
      ell(c, gx - rx * 0.32, gy - ry * 0.34, 1.25 * sb, 1.25 * sb, '#fff');
      ell(c, gx + rx * 0.28, gy + ry * 0.26, 0.62 * sb, 0.62 * sb, 'rgba(255,255,255,0.86)');
      c.restore();

      c.lineWidth = lid > 0.2 ? 1.8 : 1.45;
      c.beginPath();
      c.ellipse(ex, cy, rx, oh, 0, 3.27, 6.16);
      c.stroke();
      if (smg) ln(c, ex - rx - 0.4, cy - oh * 0.65, ex + rx + 0.4, cy - oh * 0.65, 1.6);
    }

    if (ang || (!slp && !hpy && !shk && wkB > 0.35)) {
      const d = i ? -1.2 : 1.2;
      ln(c, ex - 2.6, ey - 5.4 - d, ex + 2.6, ey - 5.4 + d, 1.5);
    } else if (shk) {
      const d = i ? 0.9 : -0.9;
      ln(c, ex - 2.2, ey - 6 - d, ex + 2.2, ey - 6 + d, 1.35);
    }
  }

  const mx = 5.8 + px * 0.25;
  const my = 7 + py * 0.2;
  c.lineWidth = 1.45;
  if (hpy || v[19] > 0.45) {
    c.fillStyle = '#e58796';
    c.beginPath();
    c.moveTo(mx - 3, my - 0.3);
    c.quadraticCurveTo(mx, my + 4.4, mx + 3, my - 0.3);
    c.closePath();
    c.fill();
    c.stroke();
    c.beginPath();
    c.moveTo(mx - 3.3, my - 0.3);
    c.quadraticCurveTo(mx - 1.6, my + 0.8, mx, my - 0.6);
    c.quadraticCurveTo(mx + 1.6, my + 0.8, mx + 3.3, my - 0.3);
    c.stroke();
  } else if (shk) {
    ell(c, mx, my + 1.4, 2.3, 2.5, '#d97886', ink, 1.45);
  } else if (ang || wkB > 0.5) {
    qc(c, mx - 1.8, my + 1, mx, my - 0.2, mx + 1.8, my + 1, 1.45);
  } else {
    c.beginPath();
    c.moveTo(mx - 3.2, my + 0.1);
    c.quadraticCurveTo(mx - 1.5, my + 1.9, mx, my - 0.2);
    c.quadraticCurveTo(mx + 1.5, my + 1.9, mx + 3.2, my + 0.1);
    c.stroke();
  }
  c.restore();
}

export function drawRiggedOatCat(
  ctx: CanvasRenderingContext2D,
  img: PetAtlasDrawable,
  rig: PetRigState,
  inp: PetRigFrameInput,
  cx: number,
  bottomY: number,
  lightMode: boolean,
  shadowY?: number
): { topY: number } {
  const v = rig.v;
  const sc = 0.7;
  const [wB, sB, aB, wkB, hB, shB] = [v[17], v[18], v[19], v[20], v[21], v[22]];

  if (shadowY !== undefined) {
    const sh = Math.max(0.32, 1 - Math.max(0, inp.y) / 56);
    const rx = Math.max(6, (18 + sB * 4.5) * sc * sh * cl(1 + inp.squash * 0.26, 0.86, 1.22));
    const col = lightMode ? `rgba(28,36,52,${(0.14 * sh).toFixed(3)})` : `rgba(0,0,0,${(0.34 * sh).toFixed(3)})`;
    if (typeof ctx.ellipse === 'function') ell(ctx, cx, shadowY + 0.5, rx, Math.max(1.4, 3 * sh), col);
    else {
      ctx.fillStyle = col;
      ctx.fillRect(Math.round(cx - rx), Math.round(shadowY), Math.round(rx * 2), 2);
    }
  }

  const sS = Math.sin(v[16]);
  const raise = Math.max(hB, aB, shB);
  const br = inp.reducedMotion ? 0 : Math.sin(inp.tSec * 2.35) * 0.022;
  const ty = -17 - Math.abs(sS) * 2.2 * wB + sB * 7.2;
  const stA = sS * 0.42 * wB;
  const lA = Math.max(0, Math.cos(v[16])) * 1.9 * wB;
  const lB = Math.max(0, -Math.cos(v[16])) * 1.9 * wB;
  const sH = 1 - sB * 0.68;

  ctx.save();
  ctx.imageSmoothingEnabled = true;
  if ('imageSmoothingQuality' in ctx) ctx.imageSmoothingQuality = 'high';
  ctx.translate(cx, bottomY);
  if (inp.flipX) ctx.scale(-1, 1);
  ctx.scale(sc * (1 + inp.squash * 0.22 + br), sc * (1 - inp.squash * 0.22 - br * 0.8));

  pt(ctx, img, 0, -15.2, ty - 1, 28, 28, 0.76, 0.86, v[10]);
  pt(ctx, img, 2, -11.2, ty + 2.5, 18.5, 18.5 * sH, 0.5, 0.16, -stA + aB * 0.32 + sB * 0.55);
  if (raise > 0.35) {
    pt(ctx, img, 7, 13.5, ty - 3.8, 16.5, 16.5, 0.26, 0.86, 0.34 + Math.sin(inp.tSec * 12) * 0.16 * hB - shB * 0.18);
  } else {
    pt(ctx, img, 3, 9.2, ty + 2.5 - lB, 18, 18 * sH, 0.5, 0.16, stA - wkB * 0.75 + wkB * Math.sin(inp.tSec * 18) * 0.34 - sB * 0.65);
  }
  pt(ctx, img, 1, -2, ty, 35, 35, 0.5, 0.52, wkB * 0.1 - aB * 0.16 - hB * 0.1 + sS * 0.03 * wB, 1 + sB * 0.14, 1 - sB * 0.14);
  pt(ctx, img, 2, -7.8, ty + 3 - lB, 19, 19 * sH, 0.5, 0.16, stA + aB * 0.26 + sB * 0.7);
  ell(ctx, -7.8, ty + 2.4 - lB, 4.6, 2.8, '#ddd4c7');
  if (raise > 0.35) {
    pt(ctx, img, 7, 4.5, ty - 2.6, 16.5, 16.5, 0.28, 0.86, -0.18 + Math.sin(inp.tSec * 12 + 1.4) * 0.18 * hB - shB * 0.16);
  } else {
    pt(ctx, img, 3, 4.5, ty + 2.8 - lA, 18.5, 18.5 * sH, 0.5, 0.16, -stA - wkB * 0.85 + wkB * Math.cos(inp.tSec * 18) * 0.34 - sB * 0.75);
    ell(ctx, 4.8, ty + 2.2 - lA, 4.2, 2.6, '#efe8de');
  }

  const hy = ty - 17.5 + v[2];
  ctx.save();
  ctx.translate(4.2 + v[0], hy);
  ctx.rotate(v[4]);
  pt(ctx, img, 5, -11 - v[12] * 1.1, -10.8 - v[14] * 0.6, 19, 19, 0.64, 0.82, v[6]);
  pt(ctx, img, 6, 11.5 - v[12] * 0.9, -11.2 - v[14] * 0.6, 18.5, 18.5, 0.36, 0.82, -v[8]);
  pt(ctx, img, 4, 0, 0, 44, 44, 0.5, 0.5);
  drawFace(ctx, v, inp);
  ctx.restore();
  ctx.restore();

  return { topY: bottomY + (hy - 25) * sc };
}
