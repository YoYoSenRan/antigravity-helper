import { formatClockHms, type SpeedSample } from '../features/telemetry.ts';
import { METRIC_GAP } from './text.ts';

function escHtml(s: string): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

let sparkUidSeq = 0;

function formatSparkMeta(sample: SpeedSample): string {
  const parts: string[] = [];
  if (sample.modelId) parts.push(sample.modelId);
  if (sample.timestampMs !== null && sample.timestampMs > 0) {
    const hms = formatClockHms(sample.timestampMs);
    if (hms) parts.push(hms);
  }
  return parts.join(' ');
}

function formatSparkVal(sample: SpeedSample): string {
  return `#${sample.seq}${METRIC_GAP}${sample.tps.toFixed(1)} tok/s`;
}

export interface SpeedSparklineOptions {
  gradSuffix?: string;
  compact?: boolean;
  title?: string;
  summaryMeta?: string;
  summaryMetaTone?: 'warn' | '';
  defaultValText?: string;
  defaultValNum?: number | null;
  referenceTps?: number | null;
  formatPointVal?: (sample: SpeedSample) => string;
  formatPointMeta?: (sample: SpeedSample) => string;
  className?: string;
  rollKeyPrefix?: string;
}

/**
 * Renders a lightweight interactive inline SVG sparkline of per-step output throughput.
 * Returns empty string when fewer than 2 valid samples exist.
 */
export function buildSpeedSparklineHtml(
  samples: readonly SpeedSample[] | undefined,
  gradSuffixOrOpts?: string | SpeedSparklineOptions
): string {
  if (!samples || samples.length < 2) return '';
  const opts: SpeedSparklineOptions =
    typeof gradSuffixOrOpts === 'string'
      ? { gradSuffix: gradSuffixOrOpts }
      : (gradSuffixOrOpts ?? {});

  const compact = Boolean(opts.compact);
  const W = 240;
  const H = compact ? 40 : 52;
  const padTop = compact ? 6 : 8;
  const padBottom = compact ? 5 : 6;

  const refTps =
    typeof opts.referenceTps === 'number' &&
    Number.isFinite(opts.referenceTps) &&
    opts.referenceTps > 0
      ? opts.referenceTps
      : null;

  let minV = samples[0].tps;
  let maxV = samples[0].tps;
  for (let i = 1; i < samples.length; i += 1) {
    if (samples[i].tps < minV) minV = samples[i].tps;
    if (samples[i].tps > maxV) maxV = samples[i].tps;
  }
  if (refTps !== null) {
    if (refTps < minV) minV = refTps;
    if (refTps > maxV) maxV = refTps;
  }
  const low = minV * 0.86;
  const high = maxV * 1.08;
  const span = Math.max(1, high - low);
  const yOf = (v: number) => padTop + (1 - (v - low) / span) * (H - padTop - padBottom);

  const pts = samples.map((s, i) => {
    const x = (i / (samples.length - 1)) * W;
    const y = yOf(s.tps);
    const xPct = `${((x / W) * 100).toFixed(3)}%`;
    const yPct = `${((y / H) * 100).toFixed(3)}%`;
    return { x, y, xPct, yPct, sample: s };
  });

  let lineD = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = Math.max(2, Math.min(H - 2, p1.y + (p2.y - p0.y) / 6));
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = Math.max(2, Math.min(H - 2, p2.y - (p3.y - p1.y) / 6));
    lineD += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }

  const lastPt = pts[pts.length - 1];
  const areaD = `${lineD} L ${lastPt.x.toFixed(1)} ${H} L ${pts[0].x.toFixed(1)} ${H} Z`;
  const gradId = `agt-spark-grad-${opts.gradSuffix ?? ++sparkUidSeq}`;
  const defaultVal = opts.defaultValText || formatSparkVal(lastPt.sample);
  const defaultMeta = opts.summaryMeta || formatSparkMeta(lastPt.sample);
  const defaultTone = opts.summaryMetaTone || '';
  const refLineHtml =
    refTps !== null
      ? `<line class="agt-stats-spark-ref" x1="0" y1="${yOf(refTps).toFixed(1)}" x2="${W}" y2="${yOf(refTps).toFixed(1)}" />`
      : '';

  const hitRects = pts
    .map((p, idx) => {
      const rx = idx === 0 ? 0 : (pts[idx - 1].x + p.x) / 2;
      const right = idx === pts.length - 1 ? W : (p.x + pts[idx + 1].x) / 2;
      const rw = Math.max(0.5, right - rx);
      const ptVal = opts.formatPointVal ? opts.formatPointVal(p.sample) : formatSparkVal(p.sample);
      const ptMeta = opts.formatPointMeta ? opts.formatPointMeta(p.sample) : formatSparkMeta(p.sample);
      return (
        `<rect class="agt-stats-spark-hit" x="${rx.toFixed(2)}" y="0" width="${rw.toFixed(2)}" height="${H}" ` +
        `data-agt-spark-idx="${idx}" data-x="${p.xPct}" data-y="${p.yPct}" ` +
        `data-val="${escHtml(ptVal)}" data-meta="${escHtml(ptMeta)}" />`
      );
    })
    .join('');

  const cls = [
    'agt-stats-spark',
    compact ? 'agt-stats-spark-compact' : '',
    opts.className ?? '',
  ]
    .filter(Boolean)
    .join(' ');
  const titleHtml = opts.title
    ? `<span class="agt-stats-spark-title">${escHtml(opts.title)}</span>`
    : '';
  const rollValNum =
    typeof opts.defaultValNum === 'number' && Number.isFinite(opts.defaultValNum)
      ? opts.defaultValNum
      : lastPt.sample.tps;
  const valRollAttrs = opts.rollKeyPrefix
    ? ` data-agt-roll-key="${escHtml(`${opts.rollKeyPrefix}:val`)}" data-agt-roll-val="${rollValNum.toFixed(1)}"`
    : '';
  const metaRollAttrs =
    opts.rollKeyPrefix && opts.summaryMeta
      ? ` data-agt-roll-key="${escHtml(`${opts.rollKeyPrefix}:meta`)}"`
      : '';

  const defToneAttr = defaultTone ? ` data-def-tone="${escHtml(defaultTone)}"` : '';
  const metaToneAttr = defaultTone ? ` data-tone="${escHtml(defaultTone)}"` : '';

  return (
    `<div class="${cls}" data-def-x="${lastPt.xPct}" data-def-y="${lastPt.yPct}" ` +
    `data-def-val="${escHtml(defaultVal)}" data-def-meta="${escHtml(defaultMeta)}"${defToneAttr}>` +
    `<div class="agt-stats-spark-head">` +
    `<span class="agt-stats-spark-left">${titleHtml}<span class="agt-stats-spark-val"${valRollAttrs}>${escHtml(defaultVal)}</span></span>` +
    `<span class="agt-stats-spark-meta"${metaRollAttrs}${metaToneAttr} title="${escHtml(defaultMeta)}">${escHtml(defaultMeta)}</span>` +
    `</div>` +
    `<div class="agt-stats-spark-plot">` +
    `<svg class="agt-stats-spark-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">` +
    `<defs>` +
    `<linearGradient id="${escHtml(gradId)}" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0%" stop-color="var(--primary, var(--agt-accent))" stop-opacity="0.18" />` +
    `<stop offset="100%" stop-color="var(--primary, var(--agt-accent))" stop-opacity="0.01" />` +
    `</linearGradient>` +
    `</defs>` +
    `<path class="agt-stats-spark-area" d="${areaD}" fill="url(#${escHtml(gradId)})" />` +
    refLineHtml +
    `<path class="agt-stats-spark-line" d="${lineD}" />` +
    hitRects +
    `</svg>` +
    `<span class="agt-stats-spark-guide" style="left:${lastPt.xPct};" aria-hidden="true"></span>` +
    `<span class="agt-stats-spark-dot" style="left:${lastPt.xPct};top:${lastPt.yPct};" aria-hidden="true"></span>` +
    `</div>` +
    `</div>`
  );
}

const lastHoveredSparkKey = new WeakMap<HTMLElement, string>();

function applySparklinePoint(
  sparkEl: HTMLElement,
  x: string,
  y: string,
  val: string,
  meta: string,
  tone = ''
): void {
  const key = `${x}|${y}|${val}|${meta}|${tone}`;
  if (lastHoveredSparkKey.get(sparkEl) === key) return;
  lastHoveredSparkKey.set(sparkEl, key);
  const valEl = sparkEl.querySelector<HTMLElement>('.agt-stats-spark-val');
  const metaEl = sparkEl.querySelector<HTMLElement>('.agt-stats-spark-meta');
  const guideEl = sparkEl.querySelector<HTMLElement>('.agt-stats-spark-guide');
  const dotEl = sparkEl.querySelector<HTMLElement>('.agt-stats-spark-dot');
  if (valEl && valEl.textContent !== val) valEl.textContent = val;
  if (metaEl) {
    if (metaEl.textContent !== meta) {
      metaEl.textContent = meta;
      metaEl.title = meta;
    }
    if (tone) {
      if (metaEl.getAttribute?.('data-tone') !== tone) {
        metaEl.setAttribute('data-tone', tone);
      }
    } else if (metaEl.hasAttribute ? metaEl.hasAttribute('data-tone') : true) {
      metaEl.removeAttribute('data-tone');
    }
  }
  if (guideEl && guideEl.style.left !== x) {
    guideEl.style.left = x;
  }
  if (dotEl) {
    if (dotEl.style.left !== x) dotEl.style.left = x;
    if (dotEl.style.top !== y) dotEl.style.top = y;
  }
}

export function handleSparklinePointer(e: MouseEvent): void {
  const target = e.target as Element | null;
  const hit = target?.closest?.('.agt-stats-spark-hit') as SVGRectElement | null;
  if (!hit) return;
  const sparkEl = hit.closest('.agt-stats-spark') as HTMLElement | null;
  if (!sparkEl) return;
  const x = hit.getAttribute('data-x');
  const y = hit.getAttribute('data-y');
  const val = hit.getAttribute('data-val');
  const meta = hit.getAttribute('data-meta') ?? '';
  if (x && y && val) {
    applySparklinePoint(sparkEl, x, y, val, meta, '');
  }
}

export function resetSparklinePointer(container: ParentNode | null): void {
  if (!container) return;
  const sparks = container.querySelectorAll<HTMLElement>('.agt-stats-spark');
  for (let i = 0; i < sparks.length; i += 1) {
    const sparkEl = sparks[i];
    if (!sparkEl) continue;
    const x = sparkEl.getAttribute('data-def-x');
    const y = sparkEl.getAttribute('data-def-y');
    const val = sparkEl.getAttribute('data-def-val');
    const meta = sparkEl.getAttribute('data-def-meta') ?? '';
    const tone = sparkEl.getAttribute('data-def-tone') ?? '';
    if (x && y && val) {
      applySparklinePoint(sparkEl, x, y, val, meta, tone);
    }
  }
}
