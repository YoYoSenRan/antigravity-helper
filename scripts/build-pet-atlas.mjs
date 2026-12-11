#!/usr/bin/env node
/**
 * Builds the Q-version storybook pet sprite atlas (`assets/pet/pet-atlas.webp`) and
 * compact metadata (`src/shared/features/pet-atlas-meta.ts`) from raw chroma-keyed
 * sprite sheets in `assets/pet/raw/`.
 *
 * Zero external npm dependencies: uses Node built-ins + ffmpeg + cwebp.
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rawDirArg = process.argv.find((a) => a.startsWith('--raw-dir='));
const rawDir = rawDirArg ? path.resolve(rawDirArg.slice(10)) : path.join(rootDir, 'assets', 'pet', 'raw');
const outWebpPath = path.join(rootDir, 'assets', 'pet', 'pet-atlas.webp');
const outMetaPath = path.join(rootDir, 'src', 'shared', 'features', 'pet-atlas-meta.ts');

export const CHAR_ROWS = [
  'clay_base',
  'oat_cat',
  'mist_wisp',
  'slate_bot',
  'mini_cat',
  'mini_wisp',
];
export const CHAR_COLS = 8; // 4x2 source flattened into 1 row of 8 poses
export const CHAR_CELL = 128;
export const PROP_CELL = 64;
export const PROP_COUNT = 16; // 4x4 source flattened into 1 row of 16 props
export const RIG_CELL = 256;
export const RIG_Y = CHAR_ROWS.length * CHAR_CELL + PROP_CELL; // 768 + 64 = 832
export const ATLAS_W = CHAR_COLS * CHAR_CELL; // 1024
export const ATLAS_H = RIG_Y + RIG_CELL * 2; // 832 + 512 = 1344

function probeDimensions(imgPath) {
  const out = execFileSync(
    'ffprobe',
    ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0:s=x', imgPath],
    { encoding: 'utf8' }
  ).trim();
  const [wStr, hStr] = out.split('x');
  const w = Number(wStr);
  const h = Number(hStr);
  if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0) {
    throw new Error(`Unable to probe dimensions of ${imgPath}: "${out}"`);
  }
  return { w, h };
}

function decodeImageRgba(imgPath) {
  const { w, h } = probeDimensions(imgPath);
  const data = execFileSync(
    'ffmpeg',
    ['-v', 'error', '-i', imgPath, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'],
    { maxBuffer: 128 * 1024 * 1024 }
  );
  if (data.length !== w * h * 4) {
    throw new Error(`Decoded RGBA size mismatch for ${imgPath}: expected ${w * h * 4}, got ${data.length}`);
  }
  return { w, h, data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength) };
}

function encodePngFromRgba(w, h, rgba, outPath) {
  const tmpRaw = path.join(os.tmpdir(), `agt-raw-${process.pid}-${Date.now()}.rgba`);
  fs.writeFileSync(tmpRaw, Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength));
  try {
    execFileSync('ffmpeg', [
      '-y',
      '-v', 'error',
      '-f', 'rawvideo',
      '-pix_fmt', 'rgba',
      '-s', `${w}x${h}`,
      '-i', tmpRaw,
      '-frames:v', '1',
      '-pix_fmt', 'rgba',
      outPath,
    ]);
  } finally {
    if (fs.existsSync(tmpRaw)) fs.unlinkSync(tmpRaw);
  }
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Estimates dominant chroma background RGB from image perimeter samples.
 */
function sampleChromaBg(w, h, data) {
  const rs = [];
  const gs = [];
  const bs = [];
  const push = (x, y) => {
    const i = (y * w + x) * 4;
    rs.push(data[i]);
    gs.push(data[i + 1]);
    bs.push(data[i + 2]);
  };
  for (let k = 0; k < 24; k += 1) {
    const fx = Math.floor(((k + 0.5) / 24) * w);
    const fy = Math.floor(((k + 0.5) / 24) * h);
    push(fx, 2);
    push(fx, h - 3);
    push(2, fy);
    push(w - 3, fy);
  }
  rs.sort((a, b) => a - b);
  gs.sort((a, b) => a - b);
  bs.sort((a, b) => a - b);
  const mid = Math.floor(rs.length / 2);
  return { r: rs[mid], g: gs[mid], b: bs[mid] };
}

/**
 * Chroma-keys pure green (or magenta) background using border flood-fill plus enclosed
 * neon-chroma hole keying, followed by boundary-only anti-aliased despill so interior
 * artwork greens/highlights stay 100% intact and exterior edges have zero halo.
 */
function chromaKeyImage(w, h, src) {
  const data = new Uint8Array(src);
  const bg = sampleChromaBg(w, h, data);
  const isGreenKey = bg.g >= bg.r + 50 && bg.g >= bg.b + 50;
  const isMagentaKey = !isGreenKey && bg.r >= bg.g + 50 && bg.b >= bg.g + 50;
  if (!isGreenKey && !isMagentaKey) {
    throw new Error(`Unsupported chroma background RGB(${bg.r},${bg.g},${bg.b}); expected bright green or magenta.`);
  }

  const total = w * h;
  const bgMask = new Uint8Array(total);
  const queue = new Int32Array(total);
  let qHead = 0;
  let qTail = 0;

  const chromaStrength = (r, g, b) =>
    isGreenKey ? g - Math.max(r, b) : Math.min(r, b) - g;

  const isSeedBg = (idx) => {
    const i = idx * 4;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const dom = chromaStrength(r, g, b);
    const dist = Math.hypot(r - bg.r, g - bg.g, b - bg.b);
    return (dom > 32 && (isGreenKey ? g > 105 : r > 105 && b > 105)) || dist < 90;
  };

  const isFloodBg = (idx) => {
    const i = idx * 4;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const maxC = Math.max(r, g, b);
    if (maxC < 78) return false; // Preserve dark outline strictly
    const dom = chromaStrength(r, g, b);
    const dist = Math.hypot(r - bg.r, g - bg.g, b - bg.b);
    return (dom > 24 && (isGreenKey ? g > 92 : r > 92 && b > 92)) || dist < 105;
  };

  const enqueue = (idx) => {
    if (bgMask[idx]) return;
    bgMask[idx] = 1;
    queue[qTail++] = idx;
  };

  // Seed flood-fill from outer border
  for (let x = 0; x < w; x += 1) {
    if (isSeedBg(x)) enqueue(x);
    const bot = (h - 1) * w + x;
    if (isSeedBg(bot)) enqueue(bot);
  }
  for (let y = 0; y < h; y += 1) {
    const left = y * w;
    const right = y * w + (w - 1);
    if (isSeedBg(left)) enqueue(left);
    if (isSeedBg(right)) enqueue(right);
  }

  // Also seed enclosed pure neon chroma holes (e.g. gap between paws/tail/handles)
  for (let idx = 0; idx < total; idx += 1) {
    if (bgMask[idx]) continue;
    const i = idx * 4;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const dom = chromaStrength(r, g, b);
    const dist = Math.hypot(r - bg.r, g - bg.g, b - bg.b);
    if (dist < 62 && dom > 110) {
      enqueue(idx);
    }
  }

  while (qHead < qTail) {
    const cur = queue[qHead++];
    const x = cur % w;
    const y = (cur - x) / w;
    if (x > 0 && !bgMask[cur - 1] && isFloodBg(cur - 1)) enqueue(cur - 1);
    if (x + 1 < w && !bgMask[cur + 1] && isFloodBg(cur + 1)) enqueue(cur + 1);
    if (y > 0 && !bgMask[cur - w] && isFloodBg(cur - w)) enqueue(cur - w);
    if (y + 1 < h && !bgMask[cur + w] && isFloodBg(cur + w)) enqueue(cur + w);
  }

  // Zero out background pixels
  for (let idx = 0; idx < total; idx += 1) {
    if (bgMask[idx]) {
      const i = idx * 4;
      data[i] = 0;
      data[i + 1] = 0;
      data[i + 2] = 0;
      data[i + 3] = 0;
    }
  }

  // Distance field (up to 3px) from background for boundary-only despill & anti-aliasing
  const distFromBg = new Uint8Array(total);
  distFromBg.fill(255);
  qHead = 0;
  qTail = 0;
  for (let idx = 0; idx < total; idx += 1) {
    if (bgMask[idx]) {
      distFromBg[idx] = 0;
      queue[qTail++] = idx;
    }
  }
  while (qHead < qTail) {
    const cur = queue[qHead++];
    const d = distFromBg[cur];
    if (d >= 3) continue;
    const nd = d + 1;
    const x = cur % w;
    const y = (cur - x) / w;
    const tryN = (nIdx) => {
      if (distFromBg[nIdx] > nd) {
        distFromBg[nIdx] = nd;
        queue[qTail++] = nIdx;
      }
    };
    if (x > 0) tryN(cur - 1);
    if (x + 1 < w) tryN(cur + 1);
    if (y > 0) tryN(cur - w);
    if (y + 1 < h) tryN(cur + w);
  }

  // Despill + smooth alpha fringe ONLY on 1-3px exterior silhouette band
  for (let idx = 0; idx < total; idx += 1) {
    const d = distFromBg[idx];
    if (d === 0 || d > 3) continue;
    const i = idx * 4;
    let r = data[i];
    let g = data[i + 1];
    let b = data[i + 2];
    const dom = chromaStrength(r, g, b);
    if (dom > 0) {
      if (isGreenKey) {
        const neutral = Math.round((r + b) * 0.5);
        const cap = d === 1 ? neutral : d === 2 ? Math.round(neutral + dom * 0.15) : Math.round(neutral + dom * 0.35);
        g = Math.min(g, cap);
      } else {
        const cap = d === 1 ? g : Math.round(g + dom * 0.2);
        r = Math.min(r, cap);
        b = Math.min(b, cap);
      }
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;

      if (d === 1) {
        // Compute clean anti-aliased edge transparency from original chroma dominance
        const aScale = clamp(1 - (dom - 6) / 68, 0, 1);
        const nextA = Math.round(data[i + 3] * aScale);
        data[i + 3] = nextA < 20 ? 0 : nextA;
      } else if (d === 2 && dom > 22) {
        const aScale = clamp(1 - (dom - 18) / 76, 0.25, 1);
        data[i + 3] = Math.round(data[i + 3] * aScale);
      }
    }
  }

  return data;
}

/**
 * Finds optimal low-occupancy divider lines near expected grid positions so slightly off-grid
 * AI sprites are never clipped.
 */
function findGridDividers(w, h, rgba, cols, rows) {
  const colCounts = new Int32Array(w);
  const rowCounts = new Int32Array(h);
  for (let y = 0; y < h; y += 1) {
    let rc = 0;
    const rowOff = y * w;
    for (let x = 0; x < w; x += 1) {
      if (rgba[(rowOff + x) * 4 + 3] > 24) {
        colCounts[x] += 1;
        rc += 1;
      }
    }
    rowCounts[y] = rc;
  }

  const pickSplits = (counts, len, parts) => {
    const splits = [0];
    const searchRadius = Math.max(8, Math.floor((len / parts) * 0.14));
    for (let i = 1; i < parts; i += 1) {
      const target = Math.round((i * len) / parts);
      const lo = Math.max(1, target - searchRadius);
      const hi = Math.min(len - 2, target + searchRadius);
      let bestPos = target;
      let bestScore = Infinity;
      for (let p = lo; p <= hi; p += 1) {
        // Small tie-breaker toward the geometric grid center
        const score = counts[p] * 1000 + Math.abs(p - target);
        if (score < bestScore) {
          bestScore = score;
          bestPos = p;
        }
      }
      splits.push(bestPos);
    }
    splits.push(len);
    return splits;
  };

  return {
    xs: pickSplits(colCounts, w, cols),
    ys: pickSplits(rowCounts, h, rows),
  };
}

/**
 * Extracts a cell sub-image and prunes tiny stray dust specks (< 0.5% of main body area)
 * while keeping real nearby parts (floating stars, paws, tails).
 */
function extractCleanCell(fullW, rgba, x0, y0, x1, y1) {
  const cw = x1 - x0;
  const ch = y1 - y0;
  const cell = new Uint8Array(cw * ch * 4);
  for (let y = 0; y < ch; y += 1) {
    const srcOff = ((y0 + y) * fullW + x0) * 4;
    cell.set(rgba.subarray(srcOff, srcOff + cw * 4), y * cw * 4);
  }

  // Connected component labeling (8-connected) for noise pruning
  const n = cw * ch;
  const label = new Int32Array(n);
  const areas = [0];
  const compBounds = [null];
  const stack = new Int32Array(n);
  let nextLabel = 0;

  for (let idx = 0; idx < n; idx += 1) {
    if (label[idx] !== 0 || cell[idx * 4 + 3] <= 24) continue;
    nextLabel += 1;
    let sp = 0;
    stack[sp++] = idx;
    label[idx] = nextLabel;
    let area = 0;
    let minX = cw;
    let minY = ch;
    let maxX = 0;
    let maxY = 0;

    while (sp > 0) {
      const cur = stack[--sp];
      const cx = cur % cw;
      const cy = (cur - cx) / cw;
      area += 1;
      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;

      for (let dy = -1; dy <= 1; dy += 1) {
        const ny = cy + dy;
        if (ny < 0 || ny >= ch) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dy === 0) continue;
          const nx = cx + dx;
          if (nx < 0 || nx >= cw) continue;
          const nIdx = ny * cw + nx;
          if (label[nIdx] === 0 && cell[nIdx * 4 + 3] > 24) {
            label[nIdx] = nextLabel;
            stack[sp++] = nIdx;
          }
        }
      }
    }
    areas.push(area);
    compBounds.push({ minX, minY, maxX, maxY });
  }

  let mainLabel = 0;
  let mainArea = 0;
  for (let l = 1; l <= nextLabel; l += 1) {
    if (areas[l] > mainArea) {
      mainArea = areas[l];
      mainLabel = l;
    }
  }

  const keep = new Uint8Array(nextLabel + 1);
  if (mainLabel > 0) {
    keep[mainLabel] = 1;
    const mb = compBounds[mainLabel];
    const pad = Math.max(cw, ch) * 0.08;
    for (let l = 1; l <= nextLabel; l += 1) {
      if (l === mainLabel) continue;
      const b = compBounds[l];
      const nearMain =
        b.maxX >= mb.minX - pad &&
        b.minX <= mb.maxX + pad &&
        b.maxY >= mb.minY - pad &&
        b.minY <= mb.maxY + pad;
      if (areas[l] >= Math.max(24, mainArea * 0.008) && nearMain) {
        keep[l] = 1;
      }
    }
  }

  let minX = cw;
  let minY = ch;
  let maxX = -1;
  let maxY = -1;
  let sumX = 0;
  let sumW = 0;

  for (let y = 0; y < ch; y += 1) {
    for (let x = 0; x < cw; x += 1) {
      const idx = y * cw + x;
      const l = label[idx];
      if (l > 0 && !keep[l]) {
        const o = idx * 4;
        cell[o] = 0;
        cell[o + 1] = 0;
        cell[o + 2] = 0;
        cell[o + 3] = 0;
      } else if (cell[idx * 4 + 3] > 24) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        const a = cell[idx * 4 + 3];
        sumX += x * a;
        sumW += a;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return { cw, ch, cell, bbox: { minX: 0, minY: 0, maxX: cw - 1, maxY: ch - 1, w: cw, h: ch, massX: cw / 2 } };
  }

  // Blend bounding-box center (65%) and center-of-mass (35%) so tail wagging never shifts the head noticeably
  const boxCenterX = (minX + maxX) * 0.5;
  const massX = sumW > 0 ? sumX / sumW : boxCenterX;
  const anchorX = boxCenterX * 0.6 + massX * 0.4;

  return {
    cw,
    ch,
    cell,
    bbox: {
      minX,
      minY,
      maxX,
      maxY,
      w: maxX - minX + 1,
      h: maxY - minY + 1,
      massX: anchorX,
    },
  };
}

/**
 * Premultiplied-alpha area-averaged blit from a source sub-rect into a destination canvas.
 */
function blitResampled(srcW, srcH, src, srcRect, dstW, dstH, dst, dstRect) {
  const { sx, sy, sw, sh } = srcRect;
  const { dx, dy, dw, dh } = dstRect;
  const scaleX = sw / dw;
  const scaleY = sh / dh;

  for (let ty = 0; ty < dh; ty += 1) {
    const outY = dy + ty;
    if (outY < 0 || outY >= dstH) continue;
    const fy0 = sy + ty * scaleY;
    const fy1 = sy + (ty + 1) * scaleY;
    const iy0 = Math.max(0, Math.floor(fy0));
    const iy1 = Math.min(srcH - 1, Math.ceil(fy1) - 1);

    for (let tx = 0; tx < dw; tx += 1) {
      const outX = dx + tx;
      if (outX < 0 || outX >= dstW) continue;
      const fx0 = sx + tx * scaleX;
      const fx1 = sx + (tx + 1) * scaleX;
      const ix0 = Math.max(0, Math.floor(fx0));
      const ix1 = Math.min(srcW - 1, Math.ceil(fx1) - 1);

      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;
      let accArea = 0;

      for (let py = iy0; py <= iy1; py += 1) {
        const wy = Math.min(fy1, py + 1) - Math.max(fy0, py);
        if (wy <= 0) continue;
        const rowOff = py * srcW;
        for (let px = ix0; px <= ix1; px += 1) {
          const wx = Math.min(fx1, px + 1) - Math.max(fx0, px);
          if (wx <= 0) continue;
          const area = wx * wy;
          const si = (rowOff + px) * 4;
          const a = src[si + 3] / 255;
          accR += src[si] * a * area;
          accG += src[si + 1] * a * area;
          accB += src[si + 2] * a * area;
          accA += a * area;
          accArea += area;
        }
      }

      if (accArea <= 0 || accA <= 1e-4) continue;
      const outA = clamp(accA / accArea, 0, 1);
      const o = (outY * dstW + outX) * 4;
      dst[o] = clamp(Math.round(accR / accA), 0, 255);
      dst[o + 1] = clamp(Math.round(accG / accA), 0, 255);
      dst[o + 2] = clamp(Math.round(accB / accA), 0, 255);
      dst[o + 3] = clamp(Math.round(outA * 255), 0, 255);
    }
  }
}

/**
 * Generates a dark/light dual-backdrop visual QA sheet for quick manual/agent inspection.
 */
function writeQaPreview(atlasW, atlasH, atlas, qaPath) {
  const halfH = atlasH;
  const outW = atlasW;
  const outH = halfH * 2;
  const out = new Uint8Array(outW * outH * 4);

  const compositeOver = (dstYOffset, bgR, bgG, bgB, lineR, lineG, lineB) => {
    for (let y = 0; y < atlasH; y += 1) {
      const isFloorLine =
        y < CHAR_ROWS.length * CHAR_CELL && y % CHAR_CELL === 120;
      for (let x = 0; x < atlasW; x += 1) {
        const si = (y * atlasW + x) * 4;
        const di = ((dstYOffset + y) * outW + x) * 4;
        const a = atlas[si + 3] / 255;
        const br = isFloorLine ? lineR : bgR;
        const bg = isFloorLine ? lineG : bgG;
        const bb = isFloorLine ? lineB : bgB;
        out[di] = Math.round(atlas[si] * a + br * (1 - a));
        out[di + 1] = Math.round(atlas[si + 1] * a + bg * (1 - a));
        out[di + 2] = Math.round(atlas[si + 2] * a + bb * (1 - a));
        out[di + 3] = 255;
      }
    }
  };

  compositeOver(0, 24, 28, 38, 220, 80, 90);
  compositeOver(halfH, 244, 246, 250, 220, 80, 90);
  fs.mkdirSync(path.dirname(qaPath), { recursive: true });
  encodePngFromRgba(outW, outH, out, qaPath);
}

function resolveRawSheetPath(name) {
  for (const ext of ['.png', '.jpg', '.jpeg', '.webp']) {
    const candidate = path.join(rawDir, `${name}${ext}`);
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(`Missing raw sprite sheet for "${name}" in ${rawDir}`);
}

function main() {
  const qaOutArg = process.argv.find((a) => a.startsWith('--qa='));
  const qaOutPath = qaOutArg ? qaOutArg.slice(5) : null;

  const atlas = new Uint8Array(ATLAS_W * ATLAS_H * 4);
  const headTopRatios = [];

  for (let rowIdx = 0; rowIdx < CHAR_ROWS.length; rowIdx += 1) {
    const name = CHAR_ROWS[rowIdx];
    const sheetPath = resolveRawSheetPath(name);
    const { w, h, data } = decodeImageRgba(sheetPath);
    const keyed = chromaKeyImage(w, h, data);
    const { xs, ys } = findGridDividers(w, h, keyed, 4, 2);

    const cells = [];
    for (let gy = 0; gy < 2; gy += 1) {
      for (let gx = 0; gx < 4; gx += 1) {
        cells.push(extractCleanCell(w, keyed, xs[gx], ys[gy], xs[gx + 1], ys[gy + 1]));
      }
    }

    // Unified scale across standing poses (indices 0,1,2,5,6,7) so head size stays locked
    const standHeights = [0, 1, 2, 5, 6, 7].map((i) => cells[i].bbox.h).sort((a, b) => a - b);
    const standWidths = cells.map((c) => c.bbox.w).sort((a, b) => a - b);
    const refH = standHeights[Math.floor(standHeights.length / 2)] || 1;
    const maxW = standWidths[standWidths.length - 1] || 1;
    const targetH = 104; // Leaves 16px head breathing room + 8px bottom margin inside 128px cell
    const unifiedScale = Math.min(targetH / refH, 114 / maxW);

    let idleTopY = 16;
    for (let col = 0; col < CHAR_COLS; col += 1) {
      const c = cells[col];
      // Prevent extreme poses from overflowing cell while preserving consistent proportion
      const poseScale = Math.min(unifiedScale, 116 / Math.max(1, c.bbox.h), 118 / Math.max(1, c.bbox.w));
      const dw = Math.max(1, Math.round(c.bbox.w * poseScale));
      const dh = Math.max(1, Math.round(c.bbox.h * poseScale));
      const anchorOffsetX = Math.round((c.bbox.massX - c.bbox.minX) * poseScale);
      const footY = col === 4 ? 116 : 120; // Slight lift on jump pose
      const dx = col * CHAR_CELL + clamp(Math.round(CHAR_CELL / 2 - anchorOffsetX), 4, CHAR_CELL - dw - 4);
      const dy = rowIdx * CHAR_CELL + clamp(footY - dh, 4, CHAR_CELL - dh - 4);

      if (col === 0) {
        idleTopY = dy - rowIdx * CHAR_CELL;
      }

      blitResampled(
        c.cw,
        c.ch,
        c.cell,
        { sx: c.bbox.minX, sy: c.bbox.minY, sw: c.bbox.w, sh: c.bbox.h },
        ATLAS_W,
        ATLAS_H,
        atlas,
        { dx, dy, dw, dh }
      );
    }

    headTopRatios.push(Number((idleTopY / CHAR_CELL).toFixed(3)));
    console.log(`[pet-atlas] packed ${name} (${w}x${h} -> row ${rowIdx}, headTopRatio=${headTopRatios[rowIdx]})`);
  }

  // Pack 16 props into the bottom 1024x64 strip
  const propsPath = resolveRawSheetPath('props');
  {
    const { w, h, data } = decodeImageRgba(propsPath);
    const keyed = chromaKeyImage(w, h, data);
    const { xs, ys } = findGridDividers(w, h, keyed, 4, 4);
    const propRowY = CHAR_ROWS.length * CHAR_CELL;
    let idx = 0;
    for (let gy = 0; gy < 4; gy += 1) {
      for (let gx = 0; gx < 4; gx += 1) {
        const c = extractCleanCell(w, keyed, xs[gx], ys[gy], xs[gx + 1], ys[gy + 1]);
        const scale = Math.min(54 / Math.max(1, c.bbox.w), 54 / Math.max(1, c.bbox.h));
        const dw = Math.max(1, Math.round(c.bbox.w * scale));
        const dh = Math.max(1, Math.round(c.bbox.h * scale));
        const dx = idx * PROP_CELL + Math.round((PROP_CELL - dw) / 2);
        const dy = propRowY + Math.round((PROP_CELL - dh) / 2);
        blitResampled(
          c.cw,
          c.ch,
          c.cell,
          { sx: c.bbox.minX, sy: c.bbox.minY, sw: c.bbox.w, sh: c.bbox.h },
          ATLAS_W,
          ATLAS_H,
          atlas,
          { dx, dy, dw, dh }
        );
        idx += 1;
      }
    }
    console.log(`[pet-atlas] packed props (${w}x${h} -> 16x${PROP_CELL}px)`);
  }

  // Pack 8 high-res (256x256) modular Live2D-Lite rig parts for oat_cat at y=RIG_Y (4x2)
  const rigPath = resolveRawSheetPath('oat_rig');
  {
    const { w, h, data } = decodeImageRgba(rigPath);
    const keyed = chromaKeyImage(w, h, data);
    const { xs, ys } = findGridDividers(w, h, keyed, 4, 2);
    let idx = 0;
    for (let gy = 0; gy < 2; gy += 1) {
      for (let gx = 0; gx < 4; gx += 1) {
        const c = extractCleanCell(w, keyed, xs[gx], ys[gy], xs[gx + 1], ys[gy + 1]);
        const scale = Math.min(236 / Math.max(1, c.bbox.w), 236 / Math.max(1, c.bbox.h));
        const dw = Math.max(1, Math.round(c.bbox.w * scale));
        const dh = Math.max(1, Math.round(c.bbox.h * scale));
        const ox = Math.round((RIG_CELL - dw) / 2);
        const oy = Math.round((RIG_CELL - dh) / 2);
        const dx = gx * RIG_CELL + ox;
        const dy = RIG_Y + gy * RIG_CELL + oy;
        blitResampled(
          c.cw,
          c.ch,
          c.cell,
          { sx: c.bbox.minX, sy: c.bbox.minY, sw: c.bbox.w, sh: c.bbox.h },
          ATLAS_W,
          ATLAS_H,
          atlas,
          { dx, dy, dw, dh }
        );
        console.log(
          `[pet-atlas] rig part ${idx}: dstBox=(${ox},${oy},${dw}x${dh}) aspect=${(dw / dh).toFixed(3)}`
        );
        idx += 1;
      }
    }
    console.log(`[pet-atlas] packed oat_rig (${w}x${h} -> 8x${RIG_CELL}px at y=${RIG_Y})`);
  }

  // Encode lossless intermediate PNG -> compact transparent WebP
  const tmpPng = path.join(os.tmpdir(), `agt-pet-atlas-${process.pid}.png`);
  try {
    encodePngFromRgba(ATLAS_W, ATLAS_H, atlas, tmpPng);
    fs.mkdirSync(path.dirname(outWebpPath), { recursive: true });
    execFileSync(
      'cwebp',
      ['-quiet', '-q', '82', '-alpha_q', '92', '-m', '6', tmpPng, '-o', outWebpPath]
    );
  } finally {
    if (fs.existsSync(tmpPng)) fs.unlinkSync(tmpPng);
  }

  const webpBuf = fs.readFileSync(outWebpPath);
  const hash = crypto.createHash('sha256').update(webpBuf).digest('hex').slice(0, 16);

  // Emit ultra-compact shared metadata (no pixel data, only grid layout + hash)
  const metaSrc = `// Auto-generated by scripts/build-pet-atlas.mjs. Do not edit manually.
export const PET_ATLAS_W = ${ATLAS_W};
export const PET_ATLAS_H = ${ATLAS_H};
export const PET_ATLAS_CHAR_CELL = ${CHAR_CELL};
export const PET_ATLAS_CHAR_FOOT_RATIO = ${(120 / CHAR_CELL).toFixed(4)};
export const PET_ATLAS_PROP_CELL = ${PROP_CELL};
export const PET_ATLAS_PROP_Y = ${CHAR_ROWS.length * CHAR_CELL};
export const PET_ATLAS_RIG_CELL = ${RIG_CELL};
export const PET_ATLAS_RIG_Y = ${RIG_Y};
export const PET_ATLAS_HASH = '${hash}';
export const PET_ATLAS_HEAD_TOP: readonly number[] = [${headTopRatios.join(', ')}];
`;
  fs.writeFileSync(outMetaPath, metaSrc, 'utf8');

  if (qaOutPath) {
    writeQaPreview(ATLAS_W, ATLAS_H, atlas, qaOutPath);
    console.log(`[pet-atlas] QA preview written to ${qaOutPath}`);
  }

  console.log(
    `[pet-atlas] built ${path.relative(rootDir, outWebpPath)} ` +
      `(${ATLAS_W}x${ATLAS_H}, ${(webpBuf.byteLength / 1024).toFixed(1)} KiB, hash=${hash})`
  );
}

main();
