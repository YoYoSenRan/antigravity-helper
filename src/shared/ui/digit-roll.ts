export type DigitRollDirection = 'up' | 'down';

export interface DigitRollSegment {
  kind: 'static' | 'roll';
  text: string;
  prev?: string;
  direction?: DigitRollDirection;
}

export interface DigitRollPlan {
  direction: DigitRollDirection;
  changedCount: number;
  segments: DigitRollSegment[];
}

export interface ApplyDigitRollOptions {
  /** Resets previous value cache without animating when scope (e.g. cascadeId) switches. */
  scopeKey?: string;
  /** When false, records current values silently without creating roll animations. */
  animate?: boolean;
}

interface CachedRollEntry {
  text: string;
  num: number | null;
}

interface ContainerRollCache {
  scopeKey: string;
  values: Map<string, CachedRollEntry>;
}

const DIGIT_RE = /[0-9]/;
const NUM_TOKEN_RE = /\d[\d,]*(?:\.\d+)?(?:[KMBT](?![a-zA-Z])|%)?/g;
const ROLL_DURATION_MS = 240;
const ROLL_STAGGER_MS = 14;
const ROLL_MAX_STAGGER_MS = 56;
const ROLL_CLEANUP_BUFFER_MS = 90;

const containerCaches = new WeakMap<Element, ContainerRollCache>();
const elementRollTokens = new WeakMap<Element, number>();
const activeRollStates = new WeakMap<Element, { wrap: HTMLElement; targetText: string }>();
let globalRollTokenSeq = 0;

function getFirstChildNode(el: HTMLElement): unknown {
  return 'firstChild' in el ? el.firstChild : (el as unknown as { children?: unknown[] }).children?.[0];
}

function isAsciiDigit(ch: string): boolean {
  return ch.length === 1 && ch >= '0' && ch <= '9';
}

function extractTrailingUnit(text: string): string {
  const m = text.match(/[^0-9.,\s]+$/);
  return m ? m[0] : '';
}

function extractFormatSkeleton(text: string): string {
  return text.replace(/[0-9,]+/g, '#');
}

function extractDigits(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    if (isAsciiDigit(text[i]!)) out += text[i]!;
  }
  return out;
}

function parseScaledTokenNumber(token: string): number | null {
  const m = token.replace(/,/g, '').match(/^(-?\d+(?:\.\d+)?)([KMBT])?%?$/);
  if (!m) return null;
  const base = Number(m[1]);
  if (!Number.isFinite(base)) return null;
  const unit = m[2];
  if (unit === 'K') return base * 1e3;
  if (unit === 'M') return base * 1e6;
  if (unit === 'B') return base * 1e9;
  if (unit === 'T') return base * 1e12;
  return base;
}

interface TokenizedNumbers {
  statics: string[];
  tokens: string[];
}

function tokenizeNumbers(text: string): TokenizedNumbers {
  const statics: string[] = [];
  const tokens: string[] = [];
  let lastIndex = 0;
  NUM_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = NUM_TOKEN_RE.exec(text)) !== null) {
    statics.push(text.slice(lastIndex, match.index));
    tokens.push(match[0]);
    lastIndex = match.index + match[0].length;
  }
  statics.push(text.slice(lastIndex));
  return { statics, tokens };
}

function pushStaticSegment(segments: DigitRollSegment[], text: string): void {
  if (!text) return;
  const last = segments[segments.length - 1];
  if (last && last.kind === 'static') {
    last.text += text;
  } else {
    segments.push({ kind: 'static', text });
  }
}

function appendSingleDiffSegments(
  segments: DigitRollSegment[],
  prevText: string,
  nextText: string,
  direction: DigitRollDirection,
  includeDirection: boolean
): number {
  let changedCount = 0;
  if (prevText === nextText) {
    pushStaticSegment(segments, nextText);
    return 0;
  }

  if (prevText.length === nextText.length) {
    for (let i = 0; i < nextText.length; i += 1) {
      const nextCh = nextText[i]!;
      const prevCh = prevText[i]!;
      if (isAsciiDigit(nextCh) && nextCh !== prevCh) {
        const seg: DigitRollSegment = {
          kind: 'roll',
          text: nextCh,
          prev: isAsciiDigit(prevCh) ? prevCh : '\u00A0',
        };
        if (includeDirection) seg.direction = direction;
        segments.push(seg);
        changedCount += 1;
      } else {
        pushStaticSegment(segments, nextCh);
      }
    }
    return changedCount;
  }

  const sameFormat =
    extractTrailingUnit(prevText) === extractTrailingUnit(nextText) &&
    extractFormatSkeleton(prevText) === extractFormatSkeleton(nextText);
  const prevDigits = sameFormat ? extractDigits(prevText) : '';
  const nextDigits = extractDigits(nextText);
  let digitCursor = 0;
  const digitOffset = prevDigits.length - nextDigits.length;

  for (let i = 0; i < nextText.length; i += 1) {
    const nextCh = nextText[i]!;
    if (!isAsciiDigit(nextCh)) {
      pushStaticSegment(segments, nextCh);
      continue;
    }
    const prevIdx = digitCursor + digitOffset;
    const prevCh =
      sameFormat && prevIdx >= 0 && prevIdx < prevDigits.length ? prevDigits[prevIdx]! : '';
    digitCursor += 1;
    if (prevCh && prevCh === nextCh) {
      pushStaticSegment(segments, nextCh);
    } else {
      const seg: DigitRollSegment = {
        kind: 'roll',
        text: nextCh,
        prev: prevCh || '\u00A0',
      };
      if (includeDirection) seg.direction = direction;
      segments.push(seg);
      changedCount += 1;
    }
  }
  return changedCount;
}

/**
 * Parses an explicit numeric hint or falls back to extracting a leading decimal value for direction comparison.
 */
export function parseDigitRollNumber(
  rawVal: string | null | undefined,
  fallbackText: string
): number | null {
  if (rawVal !== null && rawVal !== undefined && rawVal.trim() !== '') {
    const n = Number(rawVal);
    if (Number.isFinite(n)) return n;
  }
  const m = fallbackText.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : null;
}

/**
 * Computes minimal per-digit roll segments between two formatted KPI strings.
 * Unchanged digits and non-digit symbols remain static so only changed digits animate.
 */
export function buildDigitRollPlan(
  prevText: string,
  nextText: string,
  prevNum: number | null,
  nextNum: number | null
): DigitRollPlan | null {
  if (!prevText || !nextText || prevText === nextText) return null;
  if (!DIGIT_RE.test(prevText) || !DIGIT_RE.test(nextText)) return null;

  let direction: DigitRollDirection =
    prevNum !== null && nextNum !== null
      ? nextNum >= prevNum
        ? 'up'
        : 'down'
      : nextText >= prevText
        ? 'up'
        : 'down';

  const segments: DigitRollSegment[] = [];
  let changedCount = 0;

  const prevTok = tokenizeNumbers(prevText);
  const nextTok = tokenizeNumbers(nextText);
  const canMultiDiff =
    prevTok.tokens.length >= 2 &&
    prevTok.tokens.length === nextTok.tokens.length &&
    prevTok.statics.length === nextTok.statics.length &&
    prevTok.statics.every((s, idx) => s === nextTok.statics[idx]);

  if (canMultiDiff) {
    let firstChangedDir: DigitRollDirection | null = null;
    for (let i = 0; i < nextTok.tokens.length; i += 1) {
      pushStaticSegment(segments, nextTok.statics[i]!);
      const pToken = prevTok.tokens[i]!;
      const nToken = nextTok.tokens[i]!;
      if (pToken === nToken) {
        pushStaticSegment(segments, nToken);
        continue;
      }
      const pVal = parseScaledTokenNumber(pToken);
      const nVal = parseScaledTokenNumber(nToken);
      const tokDir: DigitRollDirection =
        pVal !== null && nVal !== null
          ? nVal >= pVal
            ? 'up'
            : 'down'
          : nToken >= pToken
            ? 'up'
            : 'down';
      if (firstChangedDir === null) firstChangedDir = tokDir;
      changedCount += appendSingleDiffSegments(segments, pToken, nToken, tokDir, true);
    }
    pushStaticSegment(segments, nextTok.statics[nextTok.statics.length - 1]!);
    if (firstChangedDir !== null && (prevNum === null || nextNum === null)) {
      direction = firstChangedDir;
    }
  } else {
    changedCount = appendSingleDiffSegments(segments, prevText, nextText, direction, false);
  }

  if (changedCount === 0) return null;
  return { direction, changedCount, segments };
}

/**
 * Returns true when reduced motion, host animation suppression, or hidden tab disables digit roll.
 */
export function isDigitRollDisabled(): boolean {
  if (typeof document === 'undefined') return true;
  if (document.hidden) return true;
  const html = document.documentElement;
  if (!html) return true;
  if (html.classList?.contains('no-animations') || document.body?.classList?.contains('no-animations')) {
    return true;
  }
  try {
    if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      return true;
    }
  } catch {
    // Ignore matchMedia errors in minimal environments.
  }
  return false;
}

function mountRollAnimation(el: HTMLElement, nextText: string, plan: DigitRollPlan): void {
  const token = ++globalRollTokenSeq;
  elementRollTokens.set(el, token);

  const wrap = document.createElement('span');
  wrap.className = 'agt-roll-wrap';

  let rollingIndex = 0;
  let lastDelayMs = 0;

  for (let i = 0; i < plan.segments.length; i += 1) {
    const seg = plan.segments[i]!;
    if (seg.kind === 'static') {
      const st = document.createElement('span');
      st.className = 'agt-roll-static';
      st.textContent = seg.text;
      wrap.appendChild(st);
      continue;
    }

    const segDir = seg.direction ?? plan.direction;
    const animClass = segDir === 'up' ? 'agt-roll-up' : 'agt-roll-down';

    const cell = document.createElement('span');
    cell.className = 'agt-roll-cell';

    const track = document.createElement('span');
    track.className = `agt-roll-track ${animClass}`;
    const delayMs = Math.min(ROLL_MAX_STAGGER_MS, rollingIndex * ROLL_STAGGER_MS);
    if (delayMs > 0) {
      track.style.animationDelay = `${delayMs}ms`;
    }
    lastDelayMs = delayMs;
    rollingIndex += 1;

    const firstChar = document.createElement('span');
    firstChar.className = 'agt-roll-char';
    const secondChar = document.createElement('span');
    secondChar.className = 'agt-roll-char';

    if (segDir === 'up') {
      firstChar.textContent = seg.prev ?? '\u00A0';
      firstChar.setAttribute('aria-hidden', 'true');
      firstChar.classList.add('agt-roll-old');
      secondChar.textContent = seg.text;
    } else {
      firstChar.textContent = seg.text;
      secondChar.textContent = seg.prev ?? '\u00A0';
      secondChar.setAttribute('aria-hidden', 'true');
      secondChar.classList.add('agt-roll-old');
    }

    track.appendChild(firstChar);
    track.appendChild(secondChar);
    cell.appendChild(track);
    wrap.appendChild(cell);
  }

  el.textContent = '';
  el.appendChild(wrap);
  activeRollStates.set(el, { wrap, targetText: nextText });

  // Restore pure plain text right after animation completes so copy-paste and a11y stay clean.
  const restorePlainText = () => {
    if (!el.isConnected || elementRollTokens.get(el) !== token) return;
    if (getFirstChildNode(el) !== wrap) return;
    activeRollStates.delete(el);
    el.textContent = nextText;
  };

  setTimeout(restorePlainText, ROLL_DURATION_MS + lastDelayMs + ROLL_CLEANUP_BUFFER_MS);
}

/**
 * Diffs all `[data-agt-roll-key]` KPI nodes inside `container` against their last rendered values
 * and plays a subtle per-digit mechanical roll on changed digits only.
 */
export function applyDigitRoll(
  container: Element | null | undefined,
  opts: ApplyDigitRollOptions = {}
): void {
  if (!container || typeof container.querySelectorAll !== 'function') return;

  const scopeKey = opts.scopeKey ?? '';
  const nodes = container.querySelectorAll<HTMLElement>('[data-agt-roll-key]');
  let cache = containerCaches.get(container);
  const scopeChanged = Boolean(cache && cache.scopeKey !== scopeKey);
  if (!cache || scopeChanged) {
    cache = { scopeKey, values: new Map() };
    containerCaches.set(container, cache);
  }

  const canAnimate = opts.animate !== false && !scopeChanged && !isDigitRollDisabled();

  for (let i = 0; i < nodes.length; i += 1) {
    const el = nodes[i];
    if (!el) continue;
    const key = el.getAttribute('data-agt-roll-key');
    if (!key) continue;

    const activeRoll = activeRollStates.get(el);
    const hasInFlightWrap = Boolean(activeRoll && getFirstChildNode(el) === activeRoll.wrap);
    if (activeRoll && !hasInFlightWrap) {
      // Caller already overwrote DOM content; invalidate any pending cleanup timer.
      activeRollStates.delete(el);
      elementRollTokens.set(el, ++globalRollTokenSeq);
    }

    const nextText = hasInFlightWrap ? activeRoll!.targetText : (el.textContent ?? '').trim();
    if (hasInFlightWrap && !canAnimate) {
      activeRollStates.delete(el);
      elementRollTokens.set(el, ++globalRollTokenSeq);
      el.textContent = nextText;
    }

    const nextNum = parseDigitRollNumber(el.getAttribute('data-agt-roll-val'), nextText);
    const prev = cache.values.get(key);
    cache.values.set(key, { text: nextText, num: nextNum });

    if (!canAnimate || !prev) continue;
    const plan = buildDigitRollPlan(prev.text, nextText, prev.num, nextNum);
    if (!plan) continue;
    mountRollAnimation(el, nextText, plan);
  }
}

/**
 * Clears cached values for a container (e.g. on dispose).
 */
export function clearDigitRollCache(container: Element | null | undefined): void {
  if (container) containerCaches.delete(container);
}
