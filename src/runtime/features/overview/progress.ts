import type { ThemeConfig } from '../../../shared/core/config.ts';
import {
  resolveUiLocale,
  type I18nDict,
  type TextTranslator,
} from '../../../shared/features/i18n.ts';
import {
  buildSubagentProgressSnapshot,
  extractProgressNodeDetail,
  extractTurnProgressSnapshot,
  extractTurnSubagentInvocations,
  formatProgressStepDuration,
  formatProgressTurnClock,
  getContextSummaryHookRemainingMs,
  getProgressStrings,
  type ProgressNodeDetail,
  type ProgressRoundItem,
  type ProgressStepItem,
  type ProgressStrings,
  type ProgressSysEventItem,
  type ProgressTraceEntry,
  type SubagentProgressSnapshot,
  type TurnProgressLiveSummary,
  type TurnProgressSnapshot,
} from '../../../shared/features/progress.ts';
import { parseProtobufTimestampMs } from '../../../shared/features/sidebar.ts';
import { METRIC_GAP } from '../../../shared/ui/text.ts';
import {
  findAgentStateManager,
  findHostReduxStore,
  findOverviewScrollContainer,
  getOverviewConversationId,
  OVERVIEW_SECTION_ATTR,
  placeOverviewSection,
  SELECTORS,
  type AgentStateManager,
  type AgentStateProvider,
  type HostReduxStore,
} from '../../host/adapter.ts';
import { hasActiveBrowserHole, subscribeBodyChildList } from '../../host/dom-bus.ts';
import { notifyOverlayOpen, registerOverlay } from '../../host/overlay-bus.ts';
import { callDaemon, isDaemonRpcAvailable } from '../../host/rpc.ts';
import type { RuntimeShellApi } from '../../registry.ts';

export const OVERVIEW_PROGRESS_ID = 'agt-overview-progress';
export const PROGRESS_CARD_ID = 'agt-op-card';
export const MAX_COLLAPSED_STEPS = 5;

const RETRY_DISCOVER_MS = 1_200;
const TICK_INTERVAL_MS = 1_000;
const LIST_ANIM_MS = 220;
const LIST_ANIM_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
const COPY_FEEDBACK_MS = 1_100;
const LOCATE_FLASH_MS = 700;
const HOVER_OPEN_DELAY_MS = 150;
const HOVER_SWITCH_DELAY_MS = 40;
const HOVER_LEAVE_GRACE_MS = 220;
const CARD_LEAVE_GRACE_MS = 180;
const PROGRAMMATIC_SCROLL_GUARD_MS = 450;
const PROVIDER_SYNC_MIN_INTERVAL_MS = 120;
const SUBAGENT_RPC_POLL_MS = 2_000;
const MAX_SUBAGENT_CARDS = 4;
const MAX_CONCURRENT_SUBAGENT_RPCS = 3;
const SUBAGENT_NODE_SELECTOR = '[data-testid="subagent-node"][data-cascade-id]';

export interface OverviewProgressHandle {
  dispose: () => void;
  setEnabled: (enabled: boolean) => void;
  isEnabled: () => boolean;
}

export interface SubagentCandidateInput {
  cascadeId: string;
  title?: string;
  active: boolean;
  summary?: TurnProgressLiveSummary | null;
}

export interface MountOverviewProgressOptions {
  generation?: number;
  i18nOverrides?: I18nDict;
  getTranslator?: () => TextTranslator | null;
  findPanel?: () => HTMLElement | null;
  resolveProvider?: (panel: HTMLElement) => {
    conversationId: string | null;
    provider: AgentStateProvider | null;
  };
  resolveSubagentProvider?: (cascadeId: string) => AgentStateProvider | null;
  fetchSubagentProgress?: (
    cascadeId: string,
    locale: 'zh' | 'en',
    activeHint: boolean
  ) => Promise<SubagentProgressSnapshot | null>;
  listActiveSubagents?: (parentConversationId: string) => SubagentCandidateInput[];
}

interface RoundRowRefs {
  row: HTMLButtonElement;
  label: HTMLSpanElement;
  meta: HTMLSpanElement;
  dur: HTMLSpanElement;
}

interface StepRowRefs {
  row: HTMLButtonElement;
  icon: HTMLSpanElement;
  main: HTMLSpanElement;
  verb: HTMLSpanElement;
  label: HTMLSpanElement;
  dur: HTMLSpanElement;
}

interface SysRowRefs {
  row: HTMLButtonElement;
  text: HTMLSpanElement;
}

interface CardDomRefs {
  root: HTMLDivElement;
  title: HTMLSpanElement;
  badge: HTMLSpanElement;
  hint: HTMLSpanElement;
  close: HTMLButtonElement;
  kpis: HTMLDivElement;
  err: HTMLDivElement;
  wBox: HTMLDivElement;
  warn: HTMLDivElement;
  ev: HTMLDivElement;
  lines: HTMLDivElement;
  code: HTMLPreElement;
  foot: HTMLDivElement;
  tabs: HTMLSpanElement;
  tOut: HTMLButtonElement;
  tArg: HTMLButtonElement;
  tool: HTMLSpanElement;
  meta: HTMLSpanElement;
  copy: HTMLButtonElement;
}

interface ProgressDomRefs {
  root: HTMLElement;
  head: HTMLButtonElement;
  badge: HTMLSpanElement;
  sum: HTMLSpanElement;
  sumDot: HTMLSpanElement;
  sumTxt: HTMLSpanElement;
  col: HTMLDivElement;
  icon: HTMLSpanElement;
  title: HTMLDivElement;
  split: HTMLDivElement;
  splitLine: HTMLDivElement;
  subs: HTMLDivElement;
  listWrap: HTMLDivElement;
  list: HTMLDivElement;
  listBar: HTMLDivElement;
  expand: HTMLButtonElement;
  back: HTMLButtonElement;
}

interface SubagentCardRefs {
  card: HTMLDivElement;
  head: HTMLButtonElement;
  icon: HTMLSpanElement;
  name: HTMLSpanElement;
  meta: HTMLSpanElement;
  clock: HTMLSpanElement;
  act: HTMLDivElement;
  det: HTMLDivElement;
  split: HTMLDivElement;
  steps: HTMLDivElement;
}

const SVG_BASE = 'viewBox="0 0 24 24" fill="none"';
const SVG_STROKE = `${SVG_BASE} stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"`;
const mkIconSvg = (cls: string, body: string, attrs = SVG_STROKE) =>
  `<svg class="${cls}" ${attrs}>${body}</svg>`;
const SPIN_BODY = (r: number, sw: string, d: string) =>
  `<circle cx="12" cy="12" r="${r}" stroke="currentColor" stroke-opacity="0.22" stroke-width="${sw}"/>` +
  `<path d="${d}" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round"/>`;

const ICON_LAYERS_HTML = (
  [
    ['running', SPIN_BODY(9, '2.1', 'M12 3a9 9 0 0 1 9 9'), SVG_BASE],
    ['done', '<circle cx="12" cy="12" r="9"/><polyline class="agt-op-check-path" points="8.5 12.2 10.9 14.6 15.8 9.6"/>'],
    ['waiting', '<circle cx="12" cy="12" r="9"/><line x1="10" y1="8.8" x2="10" y2="15.2"/><line x1="14" y1="8.8" x2="14" y2="15.2"/>'],
    ['error', '<circle cx="12" cy="12" r="9"/><line x1="9.2" y1="9.2" x2="14.8" y2="14.8"/><line x1="14.8" y1="9.2" x2="9.2" y2="14.8"/>'],
  ] as const
)
  .map(
    ([kind, body, attrs]) =>
      `<span class="agt-op-layer" data-kind="${kind}" aria-hidden="true">${mkIconSvg(kind === 'running' ? 'agt-op-svg agt-op-spin' : 'agt-op-svg', body, attrs)}</span>`
  )
  .join('');

const STEP_ICON_SVGS: Readonly<Record<string, string>> = /*#__PURE__*/ (() => {
  const bodies: Record<string, string> = {
    waiting: '<circle cx="12" cy="12" r="8.5"/><line x1="10" y1="9" x2="10" y2="15"/><line x1="14" y1="9" x2="14" y2="15"/>',
    error: '<circle cx="12" cy="12" r="8.5"/><line x1="9.5" y1="9.5" x2="14.5" y2="14.5"/><line x1="14.5" y1="9.5" x2="9.5" y2="14.5"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    cmd: '<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>',
    read: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><polyline points="14 2 14 8 20 8"/>',
    search: '<circle cx="11" cy="11" r="7"/><line x1="20" y1="20" x2="16.2" y2="16.2"/>',
    web: '<circle cx="12" cy="12" r="8.5"/><line x1="3.5" y1="12" x2="20.5" y2="12"/><path d="M12 3.5a13 13 0 0 1 0 17a13 13 0 0 1 0-17Z"/>',
    agent: '<circle cx="18" cy="6" r="2.5"/><circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><path d="M6 8.5v7M18 8.5a6 6 0 0 1-6 6H8.5"/>',
  };
  const out: Record<string, string> = {
    running: mkIconSvg('agt-op-step-svg agt-op-spin', SPIN_BODY(8.5, '2.2', 'M12 3.5A8.5 8.5 0 0 1 20.5 12'), SVG_BASE),
    generic: mkIconSvg('agt-op-step-svg', '<circle cx="12" cy="12" r="3.2"/>', 'viewBox="0 0 24 24" fill="currentColor"'),
  };
  for (const [k, b] of Object.entries(bodies)) out[k] = mkIconSvg('agt-op-step-svg', b);
  return out;
})();

function resolveStepIconKey(step: ProgressStepItem): string {
  if (step.state === 'running' || step.state === 'waiting' || step.state === 'error') {
    return step.state;
  }
  const tool = (step.toolName || step.popover.toolName || '').toLowerCase();
  if (tool) {
    if (/edit|write|replace|patch|create|save/.test(tool)) return 'edit';
    if (/command|bash|shell|terminal|exec|^run_/.test(tool)) return 'cmd';
    if (/grep|find|search_code|search_files|glob/.test(tool)) return 'search';
    if (/web|url|browser|fetch|http/.test(tool)) return 'web';
    if (/subagent|agent|swarm|workflow|message/.test(tool)) return 'agent';
    if (/read|view|list_dir|outline|code_item|resource/.test(tool)) return 'read';
  }
  const lbl = step.label;
  if (/^(?:已|正在)?(?:编辑|写入|创建|修改)|^(?:Edit|Writ|Creat)/i.test(lbl)) return 'edit';
  if (/^(?:已|正在)?(?:运行|执行)|^(?:Ran|Run|Exec)/i.test(lbl)) return 'cmd';
  if (/^(?:已|正在)?(?:搜索|查找|检索)|^(?:Search|Find|Grep)/i.test(lbl)) return 'search';
  if (/^(?:已|正在)?(?:读取|查看|分析|列出)|^(?:Read|View|Analyz|List)/i.test(lbl)) return 'read';
  if (/^(?:已|正在)?(?:启动|派发|调用子代理)|^(?:Start|Invok).*agent/i.test(lbl)) return 'agent';
  return 'generic';
}

function splitStepVerbAndTarget(
  rawLabel: string,
  state: ProgressStepItem['state']
): { verb: string; target: string } {
  const trimmed = rawLabel.trim();
  if (!trimmed) return { verb: '', target: '' };
  const zhPref = /^(已|正在)([\u4e00-\u9fff]{1,3})\s+(.+)$/.exec(trimmed);
  if (zhPref) {
    const prefix = zhPref[1]!;
    const core = zhPref[2]!;
    return {
      verb: prefix === '已' && state === 'done' ? core : `${prefix}${core}`,
      target: zhPref[3]!.trim(),
    };
  }
  const zhPlain = /^([\u4e00-\u9fff]{2,4})\s+(.+)$/.exec(trimmed);
  if (zhPlain) {
    return { verb: zhPlain[1]!, target: zhPlain[2]!.trim() };
  }
  const en = /^([A-Z][a-z]{2,12})\s+(.+)$/.exec(trimmed);
  if (en) {
    return { verb: en[1]!, target: en[2]!.trim() };
  }
  return { verb: '', target: trimmed };
}

function findVisibleOverviewPanel(): HTMLElement | null {
  try {
    const panels = document.querySelectorAll<HTMLElement>(SELECTORS.overviewPanel);
    if (panels.length === 0) return null;
    if (panels.length === 1) return panels[0] ?? null;
    for (let i = 0; i < panels.length; i += 1) {
      const panel = panels[i]!;
      const rect = panel.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return panel;
    }
    return panels[0] ?? null;
  } catch {
    return null;
  }
}

function setTextIfChanged(el: Element, next: string): void {
  if (el.textContent !== next) {
    el.textContent = next;
  }
}

function setAttrIfChanged(el: Element, name: string, value: string): void {
  if (el.getAttribute(name) !== value) {
    el.setAttribute(name, value);
  }
}

function setHiddenIfChanged(el: HTMLElement, nextHidden: boolean): void {
  if (el.hidden !== nextHidden) {
    el.hidden = nextHidden;
  }
}

function mkEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  attrs?: Record<string, string>,
  hidden?: boolean,
  text?: string
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (tag === 'button') (el as HTMLButtonElement).type = 'button';
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  }
  if (hidden) el.hidden = true;
  if (text !== undefined) el.textContent = text;
  return el;
}

function findAttrUp(node: unknown, boundary: unknown, attr: string): string | null {
  let cur = node as { parentElement?: unknown; getAttribute?: (k: string) => string | null } | null;
  while (cur && cur !== boundary) {
    if (typeof cur.getAttribute === 'function') {
      const val = cur.getAttribute(attr);
      if (val) return val;
    }
    cur = (cur.parentElement ?? null) as typeof cur;
  }
  return null;
}

function syncChildrenOrder(parent: HTMLElement, nodes: readonly HTMLElement[]): void {
  let changed = parent.children.length !== nodes.length;
  for (let i = 0; !changed && i < nodes.length; i += 1) {
    if (parent.children[i] !== nodes[i]) changed = true;
  }
  if (changed) parent.replaceChildren(...nodes);
}

function clearSafeTimeout(timer: ReturnType<typeof globalThis.setTimeout> | number | null): void {
  if (timer === null) return;
  if (typeof window.clearTimeout === 'function') {
    window.clearTimeout(timer as number);
  } else {
    globalThis.clearTimeout(timer as ReturnType<typeof globalThis.setTimeout>);
  }
}

function scheduleSafeTimeout(fn: () => void, ms: number): ReturnType<typeof globalThis.setTimeout> | number {
  return typeof window.setTimeout === 'function' ? window.setTimeout(fn, ms) : globalThis.setTimeout(fn, ms);
}

function containsTarget(root: HTMLElement | null, target: unknown): boolean {
  let cur = target as { parentElement?: unknown; parentNode?: unknown } | null;
  while (cur) {
    if (cur === root) return true;
    cur = (cur.parentElement ?? cur.parentNode ?? null) as typeof cur;
  }
  return false;
}

function subscribeProviderChange(provider: AgentStateProvider, cb: () => void): (() => void) | null {
  if (typeof provider.onDidChange !== 'function') return null;
  try {
    const sub = provider.onDidChange(cb);
    if (typeof sub === 'function') return sub;
    if (sub && typeof sub.dispose === 'function') return () => sub.dispose();
  } catch {
    // Ignore host subscribe errors.
  }
  return null;
}

function safeInvoke(fn: (() => void) | null | undefined): void {
  if (!fn) return;
  try {
    fn();
  } catch {
    // Ignore host teardown errors.
  }
}

function mkSvg(
  tag: 'svg' | 'path' | 'polyline',
  attrs: Record<string, string>
): SVGElement {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

function mkChevSvg(className: string, size: string): SVGSVGElement {
  const svg = mkSvg('svg', {
    class: className,
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '2',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  }) as SVGSVGElement;
  svg.appendChild(mkSvg('polyline', { points: '9 18 15 12 9 6' }));
  return svg;
}

const ARIA_HIDDEN = { 'aria-hidden': 'true' } as const;
const ARIA_COLLAPSED = { 'aria-expanded': 'false' } as const;
const DETAIL_ACT = (a: string) => ({ 'data-agt-detail-act': a });

function mkOp<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  sub: string,
  attrs?: Record<string, string>,
  hidden?: boolean,
  text?: string
): HTMLElementTagNameMap[K] {
  return mkEl(tag, `agt-op-${sub}`, attrs, hidden, text);
}

function createProgressDom(strings: ProgressStrings): ProgressDomRefs {
  const root = mkEl('section', 'agt-op', {
    [OVERVIEW_SECTION_ATTR]: 'progress',
    'data-agt-i18n-ignore': 'true',
    'aria-label': strings.sectionTitle,
  });
  root.id = OVERVIEW_PROGRESS_ID;

  const head = mkOp('button', 'head', { 'aria-expanded': 'true' });
  const titleEl = mkOp('span', 'title text-sm font-medium select-none', undefined, false, strings.sectionTitle);
  const badge = mkOp('span', 'badge', undefined, false, '0');
  const chev = mkSvg('svg', {
    class: 'agt-op-chevron',
    width: '16',
    height: '16',
    viewBox: '0 -960 960 960',
    fill: 'currentColor',
    ...ARIA_HIDDEN,
  });
  chev.appendChild(
    mkSvg('path', { d: 'M517.85-480l-184-184L376-706.15L602.15-480L376-253.85L333.85-296l184-184Z' })
  );

  const sum = mkOp('span', 'summary');
  const sumDot = mkOp('span', 'summary-dot', ARIA_HIDDEN, true);
  const sumTxt = mkOp('span', 'summary-text');
  sum.append(sumDot, sumTxt);
  head.append(titleEl, badge, chev, sum);

  const col = mkOp('div', 'collapse', { 'aria-hidden': 'false' });
  const colInner = mkOp('div', 'collapse-inner');
  const body = mkOp('div', 'body');

  const hero = mkOp('div', 'hero');
  const icon = mkOp('span', 'icon', ARIA_HIDDEN);
  icon.innerHTML = ICON_LAYERS_HTML;
  const heroMeta = mkOp('div', 'hero-meta');
  const title = mkOp('div', 'status-title');
  heroMeta.append(title);
  hero.append(icon, heroMeta);

  const split = mkOp('div', 'split', undefined, true);
  const splitLine = mkOp('div', 'split-line');
  split.append(splitLine);

  const subs = mkOp('div', 'subagents', undefined, true);

  const listWrap = mkOp('div', 'list-wrap', undefined, true);
  const list = mkOp('div', 'list');
  const back = mkOp('button', 'back-bottom', undefined, true, strings.backToBottomAction);
  listWrap.append(list, back);

  const listBar = mkOp('div', 'list-bar', undefined, true);
  const expand = mkOp('button', 'expand text-sm', undefined, true);
  listBar.append(expand);

  body.append(hero, split, subs, listWrap, listBar);
  colInner.appendChild(body);
  col.appendChild(colInner);
  root.append(head, col);

  return { root, head, badge, sum, sumDot, sumTxt, col, icon, title, split, splitLine, subs, listWrap, list, listBar, expand, back };
}

function createSubagentCard(): SubagentCardRefs {
  const s = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    sub: string,
    attrs?: Record<string, string>,
    hidden?: boolean
  ) => mkOp(tag, `sub-${sub}`, attrs, hidden);
  const card = s('div', 'card');
  const head = s('button', 'head', ARIA_COLLAPSED);
  const top = s('div', 'top');
  const icon = mkOp('span', 'icon agt-op-sub-icon', ARIA_HIDDEN);
  icon.innerHTML = ICON_LAYERS_HTML;
  const name = s('span', 'name');
  const meta = s('span', 'meta', undefined, true);
  const clock = s('span', 'clock');
  top.append(icon, name, meta, clock, mkChevSvg('agt-op-sub-chev', '12'));
  const act = s('div', 'action');
  head.append(top, act);
  const det = s('div', 'detail', undefined, true);
  const split = s('div', 'split', undefined, true);
  const steps = s('div', 'steps');
  det.append(split, steps);
  card.append(head, det);
  return { card, head, icon, name, meta, clock, act, det, split, steps };
}

function setRowCardAttrs(row: HTMLElement | null, active: boolean, pinned: boolean): void {
  if (!row) return;
  const a = active ? 'true' : 'false';
  setAttrIfChanged(row, 'aria-expanded', a);
  setAttrIfChanged(row, 'data-card-active', a);
  setAttrIfChanged(row, 'data-card-pinned', pinned ? 'true' : 'false');
}

function positionCardEl(panel: HTMLElement | null, card: HTMLElement, rowEl: HTMLElement | null): void {
  if (!panel || typeof panel.getBoundingClientRect !== 'function' || !card.style) return;
  const vw = window.innerWidth || 1280;
  const vh = window.innerHeight || 800;
  const pRect = panel.getBoundingClientRect();
  const rRect =
    rowEl && typeof rowEl.getBoundingClientRect === 'function' ? rowEl.getBoundingClientRect() : pRect;
  const hasHole = hasActiveBrowserHole();
  const w = card.offsetWidth || Math.min(364, Math.max(240, vw - 24));
  const h = card.offsetHeight || 220;
  const left = hasHole
    ? Math.max(12, Math.min(vw - w - 12, Math.round(pRect.right - w)))
    : Math.max(12, Math.round(pRect.left - 10 - w));
  const top = Math.max(12, Math.min(Math.max(12, vh - h - 12), Math.round(rRect.top - 12)));
  card.style.left = `${left}px`;
  card.style.top = `${top}px`;
}

function fillCardEl(
  c: CardDomRefs,
  d: ProgressNodeDetail,
  strings: ProgressStrings,
  showArgs: boolean
): { hasContent: boolean; copiedText: string } {
  setTextIfChanged(c.title, d.title || strings.sectionTitle);
  const hasBadge = Boolean(d.badge);
  setHiddenIfChanged(c.badge, !hasBadge);
  if (hasBadge) {
    setTextIfChanged(c.badge, d.badge!);
    setAttrIfChanged(c.badge, 'data-tone', d.badgeTone ?? '');
  }

  const hasKpis = Boolean(d.kpis && d.kpis.length > 0);
  setHiddenIfChanged(c.kpis, !hasKpis);
  if (hasKpis) {
    c.kpis.replaceChildren(
      ...d.kpis!.map((k) => {
        const cell = mkEl('div', 'agt-op-card-kpi');
        cell.append(
          mkEl('div', 'agt-op-card-kpi-lbl', undefined, false, k.label),
          mkEl('div', 'agt-op-card-kpi-val', k.tone ? { 'data-tone': k.tone } : undefined, false, k.value)
        );
        return cell;
      })
    );
  }

  const hasErr = Boolean(d.errorMessage || d.errorCode);
  setHiddenIfChanged(c.err, !hasErr);
  if (hasErr) {
    setTextIfChanged(
      c.err,
      d.errorCode && d.errorMessage ? `${d.errorCode}: ${d.errorMessage}` : d.errorCode || d.errorMessage
    );
  }

  const hasWarn = Boolean(d.warnNote);
  const hasEv = Boolean(d.warnEvidence);
  setHiddenIfChanged(c.wBox, !(hasWarn || hasEv));
  setHiddenIfChanged(c.warn, !hasWarn);
  if (hasWarn) {
    const tone = d.warnTone ?? 'warn';
    setAttrIfChanged(c.wBox, 'data-tone', tone);
    setAttrIfChanged(c.warn, 'data-tone', tone);
    setTextIfChanged(c.warn, d.warnNote);
  }
  setHiddenIfChanged(c.ev, !hasEv);
  if (hasEv) setTextIfChanged(c.ev, d.warnEvidence!);

  const displayLines = hasKpis ? d.summaryLines.slice(1) : d.summaryLines;
  const hasLines = displayLines.length > 0;
  setHiddenIfChanged(c.lines, !hasLines);
  if (hasLines) {
    c.lines.replaceChildren(
      ...displayLines.map((line, i) =>
        mkEl('div', i === 0 && !hasKpis ? 'agt-op-card-line' : 'agt-op-card-line is-muted', undefined, false, line)
      )
    );
  }

  const canSwitchTabs = d.hasArgs && d.hasOutput;
  const showingArgs = showArgs && d.hasArgs;
  const codeText = showingArgs ? d.argsJson : d.hasOutput ? d.outputText : d.hasArgs ? d.argsJson : '';
  const copiedText = codeText || d.errorMessage || d.summaryLines.join('\n') || '';

  setHiddenIfChanged(c.code, !codeText);
  if (codeText) setTextIfChanged(c.code, codeText);

  const hasTool = Boolean(d.toolName);
  const showFoot = Boolean(canSwitchTabs || hasTool || d.timingMeta || copiedText);
  setHiddenIfChanged(c.foot, !showFoot);
  if (showFoot) {
    setHiddenIfChanged(c.tabs, !canSwitchTabs);
    if (canSwitchTabs) {
      setAttrIfChanged(c.tOut, 'data-active', showingArgs ? 'false' : 'true');
      setAttrIfChanged(c.tArg, 'data-active', showingArgs ? 'true' : 'false');
    }
    setHiddenIfChanged(c.tool, !hasTool);
    if (hasTool) setTextIfChanged(c.tool, d.toolName!);
    setTextIfChanged(c.meta, d.timingMeta);
    setHiddenIfChanged(c.copy, !copiedText);
  }

  return {
    hasContent: hasKpis || hasErr || hasWarn || hasLines || showFoot || Boolean(codeText),
    copiedText,
  };
}

function createCardDom(strings: ProgressStrings): CardDomRefs {
  const c = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    sub: string,
    attrs?: Record<string, string>,
    hidden?: boolean,
    text?: string
  ) => mkOp(tag, `card-${sub}`, attrs, hidden, text);

  const root = mkOp('div', 'card', {
    'data-agt-detail': 'true',
    'data-agt-i18n-ignore': 'true',
    'data-pinned': 'false',
    role: 'dialog',
    'aria-label': strings.sectionTitle,
  });
  root.id = PROGRESS_CARD_ID;

  const head = c('div', 'head');
  const titleWrap = c('div', 'title-wrap');
  const title = c('span', 'title');
  const badge = c('span', 'badge', undefined, true);
  titleWrap.append(title, badge);
  const hint = c('span', 'hint', undefined, false, strings.pinHint);
  const close = c('button', 'btn agt-op-card-close', DETAIL_ACT('close'), true, strings.unpinAction);
  head.append(titleWrap, hint, close);

  const body = c('div', 'body');
  const kpis = c('div', 'kpis', undefined, true);
  const err = c('div', 'err', undefined, true);
  const wBox = c('div', 'warn-box', undefined, true);
  const warn = c('div', 'warn', undefined, true);
  const ev = c('div', 'evidence', undefined, true);
  wBox.append(warn, ev);
  const lines = c('div', 'lines', undefined, true);
  const code = c('pre', 'code', undefined, true);
  body.append(kpis, err, wBox, lines, code);

  const foot = c('div', 'foot', undefined, true);
  const footL = c('div', 'foot-left');
  const tabs = c('span', 'tabs', undefined, true);
  const tOut = c('button', 'tab', DETAIL_ACT('tab-output'), false, strings.showOutputAction);
  const tArg = c('button', 'tab', DETAIL_ACT('tab-args'), false, strings.showArgsAction);
  tabs.append(tOut, tArg);
  const tool = c('span', 'tool', undefined, true);
  footL.append(tabs, tool);

  const footR = c('div', 'foot-right');
  const meta = c('span', 'meta');
  const copy = c('button', 'btn', DETAIL_ACT('copy'), true, strings.copyAction);
  footR.append(meta, copy);
  foot.append(footL, footR);

  root.append(head, body, foot);
  return { root, title, badge, hint, close, kpis, err, wBox, warn, ev, lines, code, foot, tabs, tOut, tArg, tool, meta, copy };
}

function createRoundRow(): RoundRowRefs {
  const row = mkOp('button', 'round', ARIA_COLLAPSED);
  const label = mkOp('span', 'round-label');
  const meta = mkOp('span', 'round-meta', undefined, true);
  const dur = mkOp('span', 'round-dur text-sm');
  row.append(label, meta, mkOp('span', 'round-rule', ARIA_HIDDEN), dur);
  return { row, label, meta, dur };
}

function createStepRow(): StepRowRefs {
  const row = mkOp('button', 'step', ARIA_COLLAPSED);
  const icon = mkOp('span', 'step-icon', ARIA_HIDDEN);
  const main = mkOp('span', 'step-main text-compact');
  const verb = mkOp('span', 'step-verb', undefined, true);
  const label = mkOp('span', 'step-label');
  main.append(verb, label);
  const dur = mkOp('span', 'step-dur text-sm');
  row.append(icon, main, dur);
  return { row, icon, main, verb, label, dur };
}

function createSysRow(): SysRowRefs {
  const row = mkOp('button', 'sys', ARIA_COLLAPSED);
  const text = mkOp('span', 'sys-text');
  row.append(mkOp('span', 'sys-rule', ARIA_HIDDEN), text, mkOp('span', 'sys-rule', ARIA_HIDDEN));
  return { row, text };
}

function prefersReducedMotion(): boolean {
  try {
    return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

type TrajSummariesRec = {
  summaries?: Record<string, unknown>;
  indexes?: { activeSubagentsByParent?: Record<string, unknown> };
};

function getTrajRec(storeState: Record<string, unknown> | null | undefined): TrajSummariesRec | null {
  const traj = storeState?.trajectorySummaries;
  return traj && typeof traj === 'object' ? (traj as TrajSummariesRec) : null;
}

function peekProvider(mgr: AgentStateManager | null, cid: string): AgentStateProvider | null {
  if (!mgr || !cid) return null;
  try {
    return mgr.peek(cid) ?? null;
  } catch {
    return null;
  }
}

function readLiveSummaryFromStore(
  storeState: Record<string, unknown> | null | undefined,
  conversationId: string | null
): TurnProgressLiveSummary | null {
  const trajRec = conversationId ? getTrajRec(storeState) : null;
  if (!trajRec || !conversationId) return null;
  const rawSummary = trajRec.summaries?.[conversationId];
  const subBucket = trajRec.indexes?.activeSubagentsByParent?.[conversationId];
  const hasActiveSubagents = Boolean(
    subBucket && typeof subBucket === 'object' && Object.keys(subBucket as Record<string, unknown>).length > 0
  );
  if ((!rawSummary || typeof rawSummary !== 'object') && !hasActiveSubagents) return null;
  const r = rawSummary && typeof rawSummary === 'object' ? (rawSummary as Record<string, unknown>) : null;
  return {
    status: r?.status,
    notFullyIdle: r?.notFullyIdle,
    killed: r?.killed,
    hasRunningSubagents: r?.hasRunningSubagents,
    hasActiveSubagents,
    waitingSteps: r?.waitingSteps,
    backgroundTaskCount: r?.backgroundTaskCount,
    lastUserInputTime: r?.lastUserInputTime,
    interrupted: r?.interrupted,
  };
}

function formatHeroSingleLine(
  snapshot: TurnProgressSnapshot,
  strings: ProgressStrings
): {
  text: string;
  tooltip: string;
} {
  if (snapshot.phase === 'running') {
    if (snapshot.statusTitle === strings.runningTitle) {
      const text = snapshot.subtitle || snapshot.statusTitle;
      return { text, tooltip: text };
    }
    return {
      text: snapshot.statusTitle,
      tooltip:
        snapshot.subtitle && snapshot.subtitle !== snapshot.statusTitle
          ? `${snapshot.statusTitle} — ${snapshot.subtitle}`
          : snapshot.statusTitle,
    };
  }
  if (
    snapshot.phase === 'waiting' &&
    snapshot.subtitle &&
    snapshot.subtitle !== strings.waitingConfirmSubtitle
  ) {
    const sep = /[\u4e00-\u9fff]/.test(strings.waitingTitle) ? '：' : ': ';
    const text = `${strings.waitingTitle}${sep}${snapshot.subtitle}`;
    return { text, tooltip: text };
  }
  if (snapshot.phase === 'error' && snapshot.subtitle) {
    const sep = /[\u4e00-\u9fff]/.test(snapshot.statusTitle) ? '：' : ': ';
    const text = `${snapshot.statusTitle}${sep}${snapshot.subtitle}`;
    return { text, tooltip: text };
  }
  if (snapshot.phase === 'done' && snapshot.subtitle) {
    return {
      text: snapshot.subtitle,
      tooltip: `${snapshot.statusTitle} — ${snapshot.subtitle}`,
    };
  }
  return {
    text: snapshot.statusTitle,
    tooltip: snapshot.subtitle || snapshot.statusTitle,
  };
}

function readActiveSubagentIdsFromStore(
  storeState: Record<string, unknown> | null | undefined,
  conversationId: string | null
): SubagentCandidateInput[] {
  const trajRec = conversationId ? getTrajRec(storeState) : null;
  const bucket = conversationId ? trajRec?.indexes?.activeSubagentsByParent?.[conversationId] : null;
  if (!trajRec || !bucket || typeof bucket !== 'object') return [];

  const rawIds = Array.isArray(bucket)
    ? bucket.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    : Object.keys(bucket as Record<string, unknown>);
  if (rawIds.length === 0) return [];

  const out: SubagentCandidateInput[] = [];
  for (let i = 0; i < rawIds.length; i += 1) {
    const cid = rawIds[i]!.trim().toLowerCase();
    if (!cid) continue;
    const rawSubSummary = trajRec.summaries?.[rawIds[i]!] ?? trajRec.summaries?.[cid];
    const subRec =
      rawSubSummary && typeof rawSubSummary === 'object'
        ? (rawSubSummary as Record<string, unknown>)
        : null;
    const title =
      (typeof subRec?.summary === 'string' && subRec.summary.trim()) ||
      (typeof subRec?.title === 'string' && subRec.title.trim()) ||
      (typeof subRec?.role === 'string' && subRec.role.trim()) ||
      '';
    out.push({
      cascadeId: cid,
      title,
      active: true,
      summary: subRec
        ? {
            status: subRec.status,
            notFullyIdle: subRec.notFullyIdle,
            killed: subRec.killed,
            waitingSteps: subRec.waitingSteps,
            lastUserInputTime: subRec.lastUserInputTime,
            interrupted: subRec.interrupted,
          }
        : null,
    });
  }
  return out;
}

function readSubagentTitlesFromPanel(panel: HTMLElement | null): Map<string, string> {
  const titles = new Map<string, string>();
  if (!panel) return titles;
  try {
    const rows = panel.querySelectorAll<HTMLElement>(SUBAGENT_NODE_SELECTOR);
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      const cid = row?.getAttribute('data-cascade-id')?.trim().toLowerCase();
      if (!cid || titles.has(cid)) continue;
      const spans = row.querySelectorAll<HTMLElement>('span');
      for (let j = 0; j < spans.length; j += 1) {
        const sp = spans[j];
        if (!sp || sp.getAttribute('data-testid') === 'subagent-expand') continue;
        if (sp.classList.contains('truncate')) {
          const txt = (sp.textContent || '').trim();
          if (txt) {
            titles.set(cid, txt);
            break;
          }
        }
      }
    }
  } catch {
    // Ignore mocked DOM panels without full querySelectorAll support.
  }
  return titles;
}

function formatHeaderStatusPill(
  snapshot: TurnProgressSnapshot,
  strings: ProgressStrings,
  activeSubagentCount: number
): {
  showDot: boolean;
  tone: 'run' | 'warn' | 'ok' | 'err';
  text: string;
} {
  const clock = formatProgressTurnClock(snapshot.elapsedMs);
  if (snapshot.phase === 'waiting') {
    return { showDot: true, tone: 'warn', text: strings.waitingTitle };
  }
  if (snapshot.phase === 'compacting') {
    return { showDot: true, tone: 'warn', text: strings.compactingTitle };
  }
  if (snapshot.phase === 'running') {
    if (activeSubagentCount >= 2) {
      return {
        showDot: true,
        tone: 'run',
        text: strings.subagentsRunningLabel(activeSubagentCount),
      };
    }
    if (activeSubagentCount === 1) {
      const hasMainRunningStep = snapshot.steps.some((st) => st.state === 'running');
      if (!hasMainRunningStep) {
        return {
          showDot: true,
          tone: 'run',
          text: `${strings.waitingSubagentLabel} ${clock}`,
        };
      }
    }
    return { showDot: true, tone: 'run', text: `${strings.runningTitle} ${clock}` };
  }
  if (snapshot.phase === 'error') {
    return { showDot: false, tone: 'err', text: snapshot.statusTitle };
  }
  return {
    showDot: false,
    tone: 'ok',
    text: snapshot.elapsedMs > 0 ? `${strings.doneTitle} ${clock}` : strings.doneTitle,
  };
}

function formatRoundSummary(
  round: ProgressRoundItem,
  strings: ProgressStrings
): { text: string; tone: '' | 'warn' | 'error' } {
  const parts: string[] = [];
  let tone: '' | 'warn' | 'error' = '';

  if (round.state === 'error') {
    tone = 'error';
  }
  if (round.retryCount > 0) {
    parts.push(strings.retryFlag(round.retryCount));
    if (!tone) tone = 'warn';
  }
  if (round.cacheDrop) {
    const reasonText = strings.cacheDropReasons[round.cacheDrop.reason];
    parts.push(strings.cacheDropShort(round.cacheDrop.currPct, reasonText, round.cacheDrop.expected));
    if (!round.cacheDrop.expected && !tone) tone = 'warn';
  }
  if (round.parallelCount >= 2) {
    parts.push(strings.parallelTag(round.parallelCount));
  }
  if (round.stepIds.length === 0) {
    if (round.state === 'running') {
      parts.push(round.hasReplyText ? strings.roundReplyingTag : strings.thinkingTitle);
    } else if (round.hasReplyText) {
      parts.push(strings.roundReplyTag);
    } else if (round.hasThinkingText) {
      parts.push(strings.roundThoughtTag);
    }
  }

  return { text: parts.join(METRIC_GAP), tone };
}

function formatSysLabel(event: ProgressSysEventItem): string {
  const dur = formatProgressStepDuration(event.durationMs);
  return dur ? `${event.label}${METRIC_GAP}${dur}` : event.label;
}

function selectVisibleTimeline(
  timeline: readonly ProgressTraceEntry[],
  expandedAll: boolean
): {
  entries: ProgressTraceEntry[];
  totalLeafCount: number;
  hiddenCount: number;
} {
  let totalLeafCount = 0;
  for (let i = 0; i < timeline.length; i += 1) {
    if (timeline[i].kind !== 'round') totalLeafCount += 1;
  }
  if (totalLeafCount === 0) {
    totalLeafCount = timeline.length;
  }

  const hiddenCount = Math.max(0, totalLeafCount - MAX_COLLAPSED_STEPS);
  if (expandedAll || hiddenCount === 0) {
    return { entries: timeline.slice(), totalLeafCount, hiddenCount };
  }

  const keepRoundIds = new Set<string>();
  const keptIndices = new Set<number>();
  let taken = 0;
  for (let i = timeline.length - 1; i >= 0 && taken < MAX_COLLAPSED_STEPS; i -= 1) {
    const entry = timeline[i];
    if (entry.kind === 'round') {
      if (entry.round.stepIds.length === 0) {
        keptIndices.add(i);
        taken += 1;
      }
      continue;
    }
    keptIndices.add(i);
    taken += 1;
    if (entry.kind === 'step' && entry.step.roundId) {
      keepRoundIds.add(entry.step.roundId);
    }
  }

  const entries: ProgressTraceEntry[] = [];
  for (let i = 0; i < timeline.length; i += 1) {
    const entry = timeline[i];
    if (keptIndices.has(i) || (entry.kind === 'round' && keepRoundIds.has(entry.id))) {
      entries.push(entry);
    }
  }
  return { entries, totalLeafCount, hiddenCount };
}

/**
 * Mounts the live underlying Task Progress section inside Antigravity's Overview panel.
 */
export function mountOverviewProgress(
  config: ThemeConfig,
  opts: MountOverviewProgressOptions = {}
): OverviewProgressHandle {
  let disposed = false;
  let enabled = config.overview.progress;
  let manager: AgentStateManager | null = null;
  let store: HostReduxStore | null = null;
  let unsubscribeStore: (() => void) | null = null;

  let currentPanel: HTMLElement | null = null;
  let currentScrollContainer: HTMLElement | null = null;
  let currentConversationId: string | null = null;
  let currentProvider: AgentStateProvider | null = null;
  let unsubProvider: (() => void) | null = null;

  let unsubBodyDom: (() => void) | null = null;
  let scrollObserver: MutationObserver | null = null;
  let discoverTimer: number | null = null;
  let tickTimer: number | null = null;
  let rafId: number | null = null;
  let syncScheduled = false;
  let providerThrottleTimer: number | null = null;
  let lastProviderSyncAtMs = 0;
  let scrollRafId: number | null = null;
  let scrollAnimSeq = 0;
  let programmaticScrollTop: number | null = null;
  let copyResetTimer: ReturnType<typeof globalThis.setTimeout> | number | null = null;
  let locateResetTimer: ReturnType<typeof globalThis.setTimeout> | number | null = null;
  let hoverOpenTimer: ReturnType<typeof globalThis.setTimeout> | number | null = null;
  let hoverCloseTimer: ReturnType<typeof globalThis.setTimeout> | number | null = null;
  let ignoreScrollUntilMs = 0;
  let isSyncingDom = false;

  let collapsed = false;
  let expandedAll = false;
  let activeCardNodeId: string | null = null;
  let pinnedCardNodeId: string | null = null;
  let isPointerOverCard = false;
  let locateCycleKind: 'cacheDrop' | 'retry' | null = null;
  let locateCycleIdx = -1;
  let locatedNodeId: string | null = null;
  let detailShowingArgs = false;
  let lastCopiedText = '';
  let pinnedToBottom = true;
  let hasRenderedList = false;
  let pendingExpandToggle = false;
  let lastLeafCount = 0;
  let lastTailNodeId = '';
  let lastActiveState = false;

  // Live 1s tick fast-path cache: updates active elapsed + tail running duration in O(1).
  let activeTickDurEl: HTMLSpanElement | null = null;
  let activeTickDurBaseMs: number | null = null;
  let activeTickNodeIsExpanded = false;
  let lastActiveSubagentCount = 0;

  interface SubagentRpcCacheEntry {
    snapshot: SubagentProgressSnapshot | null;
    fetchedAtMs: number;
    activeHint: boolean;
    failed: boolean;
  }

  let subRpcEpoch = 0;
  let lastSplitLineSig = '';
  let cachedSubInvRawState: unknown = Symbol('uninitialized');
  let cachedSubInvList: ReturnType<typeof extractTurnSubagentInvocations> = [];
  const subStepsSigMap = new WeakMap<HTMLElement, string>();

  const locale = resolveUiLocale(config);
  const strings = getProgressStrings(locale);
  const roundPool = new Map<string, RoundRowRefs>();
  const stepPool = new Map<string, StepRowRefs>();
  const sysPool = new Map<string, SysRowRefs>();
  const subagentCardPool = new Map<string, SubagentCardRefs>();
  const subProviderSubs = new Map<string, { provider: AgentStateProvider; unsub: () => void }>();
  const subRpcCache = new Map<string, SubagentRpcCacheEntry>();
  const inflightSubRpc = new Set<string>();
  const expandedSubagentIds = new Set<string>();
  const subTickClocks = new Map<string, { el: HTMLSpanElement; baseMs: number; capturedAtMs: number }>();
  const rowAnimations = new WeakMap<HTMLElement, Animation>();
  const dom = createProgressDom(strings);
  const cardDom = createCardDom(strings);

  const resolveTranslator = (): TextTranslator | null =>
    locale !== 'zh'
      ? null
      : (opts.getTranslator?.() ??
        (globalThis as { __AGT_SHELL__?: RuntimeShellApi }).__AGT_SHELL__?.getI18nTranslator?.() ??
        null);

  const isStale = (): boolean =>
    disposed || (opts.generation !== undefined && globalThis.__AGT_GEN__ !== opts.generation);

  const getRowEl = (nodeId: string): HTMLButtonElement | null =>
    roundPool.get(nodeId)?.row ?? stepPool.get(nodeId)?.row ?? sysPool.get(nodeId)?.row ?? null;

  const clearHoverTimers = () => {
    clearSafeTimeout(hoverOpenTimer);
    clearSafeTimeout(hoverCloseTimer);
    hoverOpenTimer = hoverCloseTimer = null;
  };

  const clearLocateTimer = () => {
    clearSafeTimeout(locateResetTimer);
    locateResetTimer = null;
    if (locatedNodeId) {
      const prevRow = roundPool.get(locatedNodeId)?.row;
      if (prevRow) setAttrIfChanged(prevRow, 'data-located', 'false');
      locatedNodeId = null;
    }
  };

  const startDiscoverTimer = () => {
    if (isStale() || discoverTimer !== null) return;
    discoverTimer = window.setInterval(() => {
      if (isStale()) dispose();
      else syncAll();
    }, RETRY_DISCOVER_MS);
  };

  const stopTickTimer = () => {
    if (tickTimer !== null) {
      window.clearInterval(tickTimer);
      tickTimer = null;
    }
  };

  const syncTickLifecycle = (isActive: boolean) => {
    lastActiveState = isActive;
    if (isStale() || document.hidden || !isActive || !currentPanel?.isConnected) {
      stopTickTimer();
      return;
    }
    if (tickTimer === null) {
      tickTimer = window.setInterval(() => {
        if (isStale()) dispose();
        else if (document.hidden || !lastActiveState || !currentPanel?.isConnected) stopTickTimer();
        else renderCurrentSnapshot(true);
      }, TICK_INTERVAL_MS);
    }
  };

  const cancelScrollRaf = () => {
    scrollAnimSeq += 1;
    if (scrollRafId !== null) {
      window.cancelAnimationFrame(scrollRafId);
      scrollRafId = null;
    }
  };

  const scheduleSync = () => {
    if (isStale() || syncScheduled) return;
    syncScheduled = true;
    const id = window.requestAnimationFrame(() => {
      syncScheduled = false;
      rafId = null;
      if (!isStale()) syncAll();
    });
    if (syncScheduled) rafId = id;
  };

  const scheduleProviderSync = () => {
    if (isStale()) return;
    const now = Date.now();
    const elapsed = now - lastProviderSyncAtMs;
    if (elapsed >= PROVIDER_SYNC_MIN_INTERVAL_MS || typeof window.setTimeout !== 'function') {
      if (providerThrottleTimer !== null) {
        window.clearTimeout(providerThrottleTimer);
        providerThrottleTimer = null;
      }
      lastProviderSyncAtMs = now;
      scheduleSync();
      return;
    }
    if (providerThrottleTimer === null) {
      providerThrottleTimer = window.setTimeout(() => {
        providerThrottleTimer = null;
        if (isStale()) return;
        lastProviderSyncAtMs = Date.now();
        scheduleSync();
      }, Math.max(16, PROVIDER_SYNC_MIN_INTERVAL_MS - elapsed));
    }
  };

  const detachProvider = () => {
    safeInvoke(unsubProvider);
    unsubProvider = null;
    currentProvider = null;
  };

  const detachRootNode = () => {
    closeDetailCard();
    cancelScrollRaf();
    programmaticScrollTop = null;
    hasRenderedList = false;
    activeTickDurEl = null;
    activeTickDurBaseMs = null;
    activeTickNodeIsExpanded = false;
    if (!dom.root.parentElement) return;
    isSyncingDom = true;
    try {
      dom.root.remove();
    } finally {
      scrollObserver?.takeRecords();
      isSyncingDom = false;
    }
  };

  const attachRootToContainer = (panel: HTMLElement, container: HTMLElement) => {
    const layout = panel.getAttribute('data-layout') === 'cards' ? 'cards' : 'single';
    setAttrIfChanged(dom.root, 'data-layout', layout);
    isSyncingDom = true;
    try {
      placeOverviewSection(container, dom.root, 'progress');
    } finally {
      scrollObserver?.takeRecords();
      isSyncingDom = false;
    }
  };

  const scrollListToBottom = (animate: boolean) => {
    const el = dom.list;
    const target = Math.max(0, (el.scrollHeight || 0) - (el.clientHeight || 0));
    if (target <= 0) {
      cancelScrollRaf();
      programmaticScrollTop = null;
      return;
    }
    const startTop = el.scrollTop || 0;
    if (
      !animate ||
      prefersReducedMotion() ||
      Math.abs(target - startTop) < 1 ||
      typeof performance === 'undefined' ||
      typeof performance.now !== 'function'
    ) {
      cancelScrollRaf();
      ignoreScrollUntilMs = Date.now() + PROGRAMMATIC_SCROLL_GUARD_MS;
      el.scrollTop = target;
      programmaticScrollTop = el.scrollTop;
      return;
    }

    cancelScrollRaf();
    const animSeq = scrollAnimSeq;
    const startTime = performance.now();
    let finished = false;
    let inSyncRaf = false;

    const step = () => {
      scrollRafId = null;
      if (isStale() || animSeq !== scrollAnimSeq || !pinnedToBottom) {
        finished = true;
        return;
      }
      const latestTarget = Math.max(0, (el.scrollHeight || 0) - (el.clientHeight || 0));
      const elapsed = performance.now() - startTime;
      const progress = inSyncRaf ? 1 : Math.min(1, elapsed / LIST_ANIM_MS);
      const eased = 1 - Math.pow(1 - progress, 3);
      const nextTop =
        progress >= 1 ? latestTarget : startTop + (latestTarget - startTop) * eased;
      ignoreScrollUntilMs = Date.now() + 180;
      el.scrollTop = nextTop;
      programmaticScrollTop = Math.min(latestTarget, Math.max(0, nextTop));
      if (progress < 1 && Math.abs(latestTarget - nextTop) >= 0.5) {
        scheduleFrame();
      } else {
        finished = true;
      }
    };

    const scheduleFrame = () => {
      inSyncRaf = true;
      const id = window.requestAnimationFrame(step);
      inSyncRaf = false;
      if (!finished && !isStale() && animSeq === scrollAnimSeq && pinnedToBottom) {
        scrollRafId = id;
      }
    };

    scheduleFrame();
  };

  const syncBackBottomVisibility = () => {
    const el = dom.list;
    const hasOverflow = (el.scrollHeight || 0) - (el.clientHeight || 0) > 8;
    const showBack = !collapsed && !dom.list.hidden && !pinnedToBottom && hasOverflow;
    setHiddenIfChanged(dom.back, !showBack);
  };

  const scrollNodeIntoListView = (nodeId: string) => {
    const el = dom.list;
    const row = roundPool.get(nodeId)?.row;
    if (!row || row.parentElement !== el) return;
    cancelScrollRaf();
    const maxScroll = Math.max(0, (el.scrollHeight || 0) - (el.clientHeight || 0));
    if (maxScroll <= 0) {
      syncBackBottomVisibility();
      return;
    }
    const rawTop =
      typeof row.offsetTop === 'number' && typeof el.offsetTop === 'number'
        ? row.offsetTop - el.offsetTop - 4
        : 0;
    const targetTop = Math.max(0, Math.min(maxScroll, rawTop));
    programmaticScrollTop = targetTop;
    ignoreScrollUntilMs = Date.now() + PROGRAMMATIC_SCROLL_GUARD_MS;
    if (typeof el.scrollTo === 'function' && !prefersReducedMotion()) {
      el.scrollTo({ top: targetTop, behavior: 'smooth' });
    } else {
      el.scrollTop = targetTop;
    }
    syncBackBottomVisibility();
  };

  const onUserScrollIntent = () => {
    cancelScrollRaf();
    programmaticScrollTop = null;
    ignoreScrollUntilMs = 0;
  };

  const onListScroll = () => {
    if (scrollRafId !== null || Date.now() < ignoreScrollUntilMs) return;
    const el = dom.list;
    if (
      programmaticScrollTop !== null &&
      Math.abs((el.scrollTop || 0) - programmaticScrollTop) <= 2
    ) {
      programmaticScrollTop = null;
      syncBackBottomVisibility();
      return;
    }
    programmaticScrollTop = null;
    const gapToBottom = (el.scrollHeight || 0) - (el.scrollTop || 0) - (el.clientHeight || 0);
    pinnedToBottom = gapToBottom <= 16;
    syncBackBottomVisibility();
    if (activeCardNodeId) {
      if (pinnedCardNodeId) positionCardEl(currentPanel, cardDom.root, getRowEl(activeCardNodeId));
      else if (!isPointerOverCard) closeDetailCard();
    }
  };

  const closeDetailCard = () => {
    clearHoverTimers();
    isPointerOverCard = false;
    if (!activeCardNodeId && !pinnedCardNodeId && !cardDom.root.parentElement) return;
    const prevId = activeCardNodeId;
    activeCardNodeId = pinnedCardNodeId = null;
    detailShowingArgs = activeTickNodeIsExpanded = false;
    clearSafeTimeout(copyResetTimer);
    copyResetTimer = null;
    if (prevId) setRowCardAttrs(getRowEl(prevId), false, false);
    if (cardDom.root.parentElement) {
      const prevSync = isSyncingDom;
      isSyncingDom = true;
      try {
        cardDom.root.remove();
      } finally {
        isSyncingDom = prevSync;
      }
    }
  };

  const syncCardView = (
    nodeId: string,
    rawState: unknown,
    nowMs: number,
    pin: boolean
  ): boolean => {
    if (isStale() || !enabled || collapsed || !document.body) {
      closeDetailCard();
      return false;
    }
    let roundNumberHint: number | undefined;
    if (lastExtractedSnapshot) {
      for (let i = 0; i < lastExtractedSnapshot.timeline.length; i += 1) {
        const entry = lastExtractedSnapshot.timeline[i];
        if (entry?.kind === 'round' && entry.id === nodeId) {
          roundNumberHint = entry.round.roundNumber;
          break;
        }
      }
    }
    const detail = extractProgressNodeDetail(rawState, nodeId, {
      locale,
      nowMs,
      translator: resolveTranslator(),
      ...(roundNumberHint !== undefined ? { roundNumber: roundNumberHint } : {}),
    });
    if (!detail) {
      closeDetailCard();
      return false;
    }
    const filled = fillCardEl(cardDom, detail, strings, detailShowingArgs);
    lastCopiedText = filled.copiedText;
    if (!filled.hasContent) {
      closeDetailCard();
      return false;
    }
    if (activeCardNodeId && activeCardNodeId !== nodeId) {
      setRowCardAttrs(getRowEl(activeCardNodeId), false, false);
    }
    activeCardNodeId = nodeId;
    if (pin) pinnedCardNodeId = nodeId;
    const isPinned = pinnedCardNodeId === nodeId;
    setAttrIfChanged(cardDom.root, 'data-pinned', isPinned ? 'true' : 'false');
    setHiddenIfChanged(cardDom.hint, isPinned);
    setHiddenIfChanged(cardDom.close, !isPinned);
    const rowEl = getRowEl(nodeId);
    setRowCardAttrs(rowEl, true, isPinned);
    if (cardDom.root.parentElement !== document.body) {
      notifyOverlayOpen('hover-card');
      const prevSync = isSyncingDom;
      isSyncingDom = true;
      try {
        document.body.appendChild(cardDom.root);
      } finally {
        isSyncingDom = prevSync;
      }
    }
    positionCardEl(currentPanel, cardDom.root, rowEl);
    activeTickNodeIsExpanded = Boolean(activeTickDurEl && containsTarget(rowEl, activeTickDurEl));
    return true;
  };

  const renderSignals = (snapshot: TurnProgressSnapshot) => {
    const sig = snapshot.signals;
    const hasHook = Boolean(sig.activeHook && sig.activeHook !== 'context_summary');
    const hasSignals = Boolean(
      sig.cacheDrop ||
        sig.retryCount > 0 ||
        sig.compactionCount > 0 ||
        sig.backgroundCount > 0 ||
        hasHook
    );

    if (!hasSignals) {
      setHiddenIfChanged(dom.split, true);
      if (lastSplitLineSig !== '') {
        lastSplitLineSig = '';
        dom.splitLine.replaceChildren();
      }
      return;
    }

    setHiddenIfChanged(dom.split, false);
    const sigTokens: string[] = [];
    const items: Array<
      | { kind: 'part'; text: string; tone?: 'warn' }
      | { kind: 'jump'; text: string; jump: 'cacheDrop' | 'retry' }
    > = [];
    const pushPart = (text: string, tone?: 'warn') => {
      sigTokens.push(`p:${tone ?? ''}:${text}`);
      items.push({ kind: 'part', text, tone });
    };
    const pushJump = (text: string, jump: 'cacheDrop' | 'retry') => {
      sigTokens.push(`j:${jump}:${text}`);
      items.push({ kind: 'jump', text, jump });
    };

    if (sig.cacheDropRoundIds.length > 0) {
      const ids = sig.cacheDropRoundIds;
      const nums = sig.cacheDropRoundNumbers;
      let label: string;
      if (ids.length === 1) {
        const reasonText = sig.cacheDrop ? strings.cacheDropReasons[sig.cacheDrop.reason] : '';
        label = nums[0] && reasonText ? strings.cacheDropSingleJump(nums[0], reasonText) : strings.cacheDropFlag;
      } else {
        const activeId =
          locateCycleKind === 'cacheDrop' && locateCycleIdx >= 0 && locateCycleIdx < ids.length
            ? ids[ids.length - 1 - locateCycleIdx]
            : null;
        if (activeId && activeCardNodeId === activeId) {
          label = strings.cacheDropCycleFlag(locateCycleIdx + 1, ids.length, nums[nums.length - 1 - locateCycleIdx]);
        } else {
          label = strings.cacheDropMultiFlag(ids.length);
        }
      }
      pushJump(label, 'cacheDrop');
    } else if (sig.cacheDrop) {
      pushPart(strings.cacheDropFlag, 'warn');
    }
    if (sig.retryCount > 0) {
      const ids = sig.retryRoundIds;
      const nums = sig.retryRoundNumbers;
      if (ids.length > 0) {
        const activeId =
          locateCycleKind === 'retry' && locateCycleIdx >= 0 && locateCycleIdx < ids.length
            ? ids[ids.length - 1 - locateCycleIdx]
            : null;
        const label =
          ids.length > 1 && activeId && activeCardNodeId === activeId
            ? strings.retryCycleFlag(locateCycleIdx + 1, ids.length, nums[nums.length - 1 - locateCycleIdx])
            : strings.retryFlag(sig.retryCount);
        pushJump(label, 'retry');
      } else {
        pushPart(strings.retryFlag(sig.retryCount), 'warn');
      }
    }
    if (sig.compactionCount > 0) {
      pushPart(strings.compactedFlag(sig.compactionCount));
    }
    if (sig.backgroundCount > 0) {
      pushPart(strings.backgroundFlag(sig.backgroundCount));
    }
    if (hasHook) {
      pushPart(`Hook ${sig.activeHook}`);
    }

    const nextSplitSig = sigTokens.join('\0');
    if (nextSplitSig !== lastSplitLineSig) {
      lastSplitLineSig = nextSplitSig;
      const lineNodes = items.map((it) =>
        it.kind === 'jump'
          ? mkEl('button', 'agt-op-split-link is-warn', { 'data-agt-split-jump': it.jump }, false, it.text)
          : mkEl(
              'span',
              it.tone ? `agt-op-split-item is-${it.tone}` : 'agt-op-split-item agt-op-split-meta',
              undefined,
              false,
              it.text
            )
      );
      dom.splitLine.replaceChildren(...lineNodes);
    }
  };

  let lastExtractedRawState: unknown = Symbol('uninitialized');
  let lastExtractedLiveSig = '';
  let lastExtractedAtMs = 0;
  let lastExtractedSnapshot: TurnProgressSnapshot | null = null;

  const renderTimelineList = (
    snapshot: TurnProgressSnapshot,
    rawState: unknown,
    nowMs: number
  ): boolean => {
    const { entries, totalLeafCount, hiddenCount } = selectVisibleTimeline(
      snapshot.timeline,
      expandedAll
    );

    const tailEntry = entries.length > 0 ? entries[entries.length - 1] : null;
    const tailId = tailEntry ? tailEntry.id : '';
    const listGrew = totalLeafCount !== lastLeafCount || tailId !== lastTailNodeId;
    lastLeafCount = totalLeafCount;
    lastTailNodeId = tailId;

    const canMeasureFlip =
      listGrew &&
      hasRenderedList &&
      !pendingExpandToggle &&
      !prefersReducedMotion() &&
      Boolean(dom.root.parentElement);

    const prevIds = new Set<string>();
    const prevTops = new Map<string, number>();
    if (canMeasureFlip) {
      const collect = (map: Map<string, { row: HTMLElement }>) => {
        for (const [id, refs] of map) {
          if (refs.row.parentElement === dom.list) {
            prevIds.add(id);
            if (typeof refs.row.getBoundingClientRect === 'function') {
              prevTops.set(id, refs.row.getBoundingClientRect().top);
            }
          }
        }
      };
      collect(roundPool);
      collect(stepPool);
      collect(sysPool);
    }

    const activeRoundIds = new Set<string>();
    const activeStepIds = new Set<string>();
    const activeSysIds = new Set<string>();
    const orderedNodes: HTMLElement[] = [];

    activeTickDurEl = null;
    activeTickDurBaseMs = null;
    activeTickNodeIsExpanded = false;

    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      const isCardActive = activeCardNodeId === entry.id;
      const isCardPinned = pinnedCardNodeId === entry.id;
      let rowEl: HTMLElement;

      if (entry.kind === 'round') {
        const round = entry.round;
        activeRoundIds.add(round.id);
        let refs = roundPool.get(round.id);
        if (!refs) {
          refs = createRoundRow();
          roundPool.set(round.id, refs);
        }
        rowEl = refs.row;
        setAttrIfChanged(refs.row, 'data-state', round.state);
        setAttrIfChanged(refs.row, 'data-located', locatedNodeId === round.id ? 'true' : 'false');
        setTextIfChanged(refs.label, strings.roundLabel(round.roundNumber));
        const summary = formatRoundSummary(round, strings);
        setHiddenIfChanged(refs.meta, !summary.text);
        setTextIfChanged(refs.meta, summary.text);
        setAttrIfChanged(refs.meta, 'data-tone', summary.tone);
        setTextIfChanged(refs.dur, formatProgressStepDuration(round.durationMs));
        if (round.state === 'running' && round.durationMs !== null) {
          activeTickDurEl = refs.dur;
          activeTickDurBaseMs = round.durationMs;
          activeTickNodeIsExpanded = isCardActive;
        }
      } else if (entry.kind === 'step') {
        const step = entry.step;
        activeStepIds.add(step.id);
        let refs = stepPool.get(step.id);
        if (!refs) {
          refs = createStepRow();
          stepPool.set(step.id, refs);
        }
        rowEl = refs.row;
        setAttrIfChanged(refs.row, 'data-step-id', step.id);
        setAttrIfChanged(refs.row, 'data-state', step.state);
        setAttrIfChanged(refs.row, 'data-indented', step.roundId ? 'true' : 'false');
        const iconKey = resolveStepIconKey(step);
        if (refs.icon.getAttribute('data-icon') !== iconKey) {
          refs.icon.setAttribute('data-icon', iconKey);
          refs.icon.innerHTML = STEP_ICON_SVGS[iconKey] ?? STEP_ICON_SVGS.generic;
        }
        const { verb, target } = splitStepVerbAndTarget(step.label, step.state);
        setHiddenIfChanged(refs.verb, !verb);
        if (verb) setTextIfChanged(refs.verb, verb);
        setTextIfChanged(refs.label, target);
        setTextIfChanged(refs.dur, formatProgressStepDuration(step.durationMs));
        if ((step.state === 'running' || step.state === 'waiting') && step.durationMs !== null) {
          activeTickDurEl = refs.dur;
          activeTickDurBaseMs = step.durationMs;
          activeTickNodeIsExpanded = isCardActive;
        }
      } else {
        const event = entry.event;
        activeSysIds.add(event.id);
        let refs = sysPool.get(event.id);
        if (!refs) {
          refs = createSysRow();
          sysPool.set(event.id, refs);
        }
        rowEl = refs.row;
        setAttrIfChanged(refs.row, 'data-kind', event.kind);
        setAttrIfChanged(refs.row, 'data-state', event.state);
        setTextIfChanged(refs.text, formatSysLabel(event));
      }
      setAttrIfChanged(rowEl, 'data-node-id', entry.id);
      setRowCardAttrs(rowEl, isCardActive, isCardPinned);
      orderedNodes.push(rowEl);
    }

    for (const [pool, activeIds] of [
      [roundPool, activeRoundIds],
      [stepPool, activeStepIds],
      [sysPool, activeSysIds],
    ] as const) {
      for (const [id, refs] of pool) {
        if (!activeIds.has(id)) {
          rowAnimations.get(refs.row)?.cancel();
          rowAnimations.delete(refs.row);
          refs.row.remove();
          pool.delete(id);
        }
      }
    }

    syncChildrenOrder(dom.list, orderedNodes);

    if (canMeasureFlip && prevIds.size > 0) {
      const animOpts = { duration: LIST_ANIM_MS, easing: LIST_ANIM_EASING };
      for (let i = 0; i < orderedNodes.length; i += 1) {
        const row = orderedNodes[i];
        if (!row) continue;
        rowAnimations.get(row)?.cancel();
        rowAnimations.delete(row);
      }
      const pendingAnims: Array<{ row: HTMLElement; deltaY: number | null }> = [];
      for (let i = 0; i < orderedNodes.length; i += 1) {
        const row = orderedNodes[i];
        const id = row?.getAttribute?.('data-node-id');
        if (!row || !id || typeof row.animate !== 'function') continue;
        const prevTop = prevTops.get(id);
        if (prevTop !== undefined && typeof row.getBoundingClientRect === 'function') {
          const deltaY = prevTop - row.getBoundingClientRect().top;
          if (Math.abs(deltaY) >= 1 && Math.abs(deltaY) <= 180) pendingAnims.push({ row, deltaY });
        } else if (!prevIds.has(id)) {
          pendingAnims.push({ row, deltaY: null });
        }
      }
      for (let i = 0; i < pendingAnims.length; i += 1) {
        const { row, deltaY } = pendingAnims[i];
        const frames =
          deltaY !== null
            ? [{ transform: `translateY(${deltaY}px)` }, { transform: 'translateY(0)' }]
            : [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'translateY(0)' }];
        rowAnimations.set(row, row.animate(frames, animOpts));
      }
    }

    if (activeCardNodeId) {
      if (
        activeRoundIds.has(activeCardNodeId) ||
        activeStepIds.has(activeCardNodeId) ||
        activeSysIds.has(activeCardNodeId)
      ) {
        syncCardView(activeCardNodeId, rawState, nowMs, Boolean(pinnedCardNodeId));
      } else {
        closeDetailCard();
      }
    }

    hasRenderedList = true;

    if (hiddenCount > 0) {
      setHiddenIfChanged(dom.expand, false);
      setHiddenIfChanged(dom.listBar, false);
      setTextIfChanged(
        dom.expand,
        expandedAll ? strings.collapseSteps : strings.expandAllSteps(totalLeafCount)
      );
    } else {
      setHiddenIfChanged(dom.expand, true);
      setHiddenIfChanged(dom.listBar, true);
    }

    const emptyList = entries.length === 0;
    setHiddenIfChanged(dom.listWrap, emptyList);
    setHiddenIfChanged(dom.list, emptyList);
    return listGrew;
  };

  const clearSubagentSubs = (keepIds?: ReadonlySet<string>) => {
    for (const [id, entry] of subProviderSubs) {
      if (keepIds && keepIds.has(id)) continue;
      safeInvoke(entry.unsub);
      subProviderSubs.delete(id);
    }
  };

  const resetSubagentTracking = () => {
    subRpcEpoch += 1;
    clearSubagentSubs();
    subRpcCache.clear();
    inflightSubRpc.clear();
    expandedSubagentIds.clear();
    subTickClocks.clear();
    lastActiveSubagentCount = 0;
  };

  const triggerSubagentRpcFetch = (subCid: string, activeHint: boolean, nowMs: number) => {
    if (isStale() || !enabled || document.hidden || collapsed || inflightSubRpc.has(subCid)) return;
    if (inflightSubRpc.size >= MAX_CONCURRENT_SUBAGENT_RPCS) return;
    if (!opts.fetchSubagentProgress && !isDaemonRpcAvailable()) return;

    const cached = subRpcCache.get(subCid);
    if (cached) {
      if (cached.failed) {
        if (nowMs - cached.fetchedAtMs < SUBAGENT_RPC_POLL_MS) return;
      } else {
        if (!activeHint && !cached.activeHint) return;
        if (activeHint && nowMs - cached.fetchedAtMs < SUBAGENT_RPC_POLL_MS) return;
      }
    }

    const reqEpoch = subRpcEpoch;
    inflightSubRpc.add(subCid);
    const req: Promise<{ ok: boolean; snapshot: SubagentProgressSnapshot | null }> =
      opts.fetchSubagentProgress
        ? opts
            .fetchSubagentProgress(subCid, locale, activeHint)
            .then((snap) => ({ ok: true, snapshot: snap }))
            .catch(() => ({ ok: false, snapshot: null }))
        : callDaemon('progress.subagent', { cascadeId: subCid, locale, activeHint })
            .then((res) => ({ ok: Boolean(res?.ok), snapshot: res?.ok ? (res.snapshot ?? null) : null }))
            .catch(() => ({ ok: false, snapshot: null }));

    req
      .then((res) => {
        if (isStale() || !enabled || reqEpoch !== subRpcEpoch) return;
        subRpcCache.set(subCid, {
          snapshot: res.snapshot,
          fetchedAtMs: Date.now(),
          activeHint,
          failed: !res.ok,
        });
        scheduleSync();
      })
      .finally(() => {
        if (reqEpoch === subRpcEpoch) {
          inflightSubRpc.delete(subCid);
        }
      });
  };

  const collectTurnSubagents = (
    rawState: unknown,
    storeState: Record<string, unknown> | null | undefined,
    parentIsActive: boolean
  ): Array<{
    cascadeId: string;
    title: string;
    active: boolean;
    summary: TurnProgressLiveSummary | null;
  }> => {
    const byId = new Map<
      string,
      { cascadeId: string; title: string; active: boolean; summary: TurnProgressLiveSummary | null }
    >();

    const activeList =
      opts.listActiveSubagents && currentConversationId
        ? opts.listActiveSubagents(currentConversationId)
        : readActiveSubagentIdsFromStore(storeState, currentConversationId);

    for (let i = 0; i < activeList.length; i += 1) {
      const item = activeList[i]!;
      const cid = item.cascadeId.trim().toLowerCase();
      if (!cid || cid === currentConversationId?.toLowerCase()) continue;
      byId.set(cid, {
        cascadeId: cid,
        title: item.title?.trim() ?? '',
        active: item.active !== false,
        summary: item.summary ?? null,
      });
    }

    if (parentIsActive || byId.size > 0) {
      if (rawState !== cachedSubInvRawState) {
        cachedSubInvRawState = rawState;
        cachedSubInvList = extractTurnSubagentInvocations(rawState);
      }
      const invocations = cachedSubInvList;
      for (let i = 0; i < invocations.length; i += 1) {
        const inv = invocations[i]!;
        if (inv.cascadeId === currentConversationId?.toLowerCase()) continue;
        const existing = byId.get(inv.cascadeId);
        if (existing) {
          if (!existing.title && inv.title) existing.title = inv.title;
        } else if (parentIsActive) {
          byId.set(inv.cascadeId, {
            cascadeId: inv.cascadeId,
            title: inv.title,
            active: false,
            summary: null,
          });
        }
      }
    }

    if (byId.size === 0) return [];
    const domTitles = readSubagentTitlesFromPanel(currentPanel);
    for (const [cid, entry] of byId) {
      if (!entry.title) {
        entry.title = domTitles.get(cid) ?? '';
      }
    }

    const list = Array.from(byId.values());
    list.sort((a, b) => Number(b.active) - Number(a.active));
    return list.slice(0, MAX_SUBAGENT_CARDS);
  };

  const renderSubagents = (
    rawState: unknown,
    storeState: Record<string, unknown> | null | undefined,
    parentIsActive: boolean,
    nowMs: number
  ): number => {
    const entries = collectTurnSubagents(rawState, storeState, parentIsActive);
    subTickClocks.clear();
    if (entries.length === 0) {
      clearSubagentSubs();
      setHiddenIfChanged(dom.subs, true);
      if (dom.subs.children.length > 0) dom.subs.replaceChildren();
      return 0;
    }

    const activeIds = new Set(entries.map((e) => e.cascadeId));
    clearSubagentSubs(activeIds);

    const nodes: HTMLElement[] = [];
    let runningCount = 0;
    const translator = resolveTranslator();

    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i]!;
      const cid = entry.cascadeId;

      let snap: SubagentProgressSnapshot | null = null;
      let snapBaseMs = nowMs;
      const provider = opts.resolveSubagentProvider
        ? opts.resolveSubagentProvider(cid)
        : peekProvider((manager ??= findAgentStateManager()), cid);
      if (provider) {
        const existingSub = subProviderSubs.get(cid);
        if (!existingSub || existingSub.provider !== provider) {
          safeInvoke(existingSub?.unsub);
          subProviderSubs.set(cid, {
            provider,
            unsub: subscribeProviderChange(provider, scheduleProviderSync) ?? (() => {}),
          });
        }
        try {
          snap = buildSubagentProgressSnapshot(cid, provider.getState(), nowMs, {
            locale,
            translator,
            liveSummary: entry.summary,
          });
        } catch {
          snap = null;
        }
      }

      if (!snap) {
        triggerSubagentRpcFetch(cid, entry.active, nowMs);
        const cached = subRpcCache.get(cid);
        if (cached?.snapshot) {
          snap = cached.snapshot;
          snapBaseMs = cached.fetchedAtMs;
        }
      }

      const isSubActive = snap ? snap.isActive : entry.active;
      if (isSubActive) runningCount += 1;

      let ref = subagentCardPool.get(cid);
      if (!ref) {
        ref = createSubagentCard();
        subagentCardPool.set(cid, ref);
      }

      const phase = snap?.phase ?? (entry.active ? 'running' : 'done');
      const isOpen = expandedSubagentIds.has(cid);
      setAttrIfChanged(ref.card, 'data-sub-id', cid);
      setAttrIfChanged(ref.card, 'data-state', phase);
      setAttrIfChanged(ref.head, 'aria-expanded', isOpen ? 'true' : 'false');
      setAttrIfChanged(ref.icon, 'data-phase', phase);

      const displayName =
        entry.title || (locale === 'zh' ? '子代理' : 'Subagent');
      setTextIfChanged(ref.name, displayName);

      const metaParts: string[] = [];
      if (snap?.modelBadge) metaParts.push(snap.modelBadge);
      if (snap && (snap.roundCount > 0 || snap.toolCount > 0)) {
        metaParts.push(strings.roundsToolsBadge(snap.roundCount, snap.toolCount));
      }
      const metaText = metaParts.join(' · ');
      setHiddenIfChanged(ref.meta, !metaText);
      if (metaText) setTextIfChanged(ref.meta, metaText);

      const baseElapsed = snap?.elapsedMs ?? 0;
      const liveElapsed = isSubActive
        ? baseElapsed + Math.max(0, nowMs - snapBaseMs)
        : baseElapsed;
      const clockText = liveElapsed > 0 ? formatProgressTurnClock(liveElapsed) : '';
      setTextIfChanged(ref.clock, clockText);
      if (isSubActive && liveElapsed >= 0) {
        subTickClocks.set(cid, { el: ref.clock, baseMs: baseElapsed, capturedAtMs: snapBaseMs });
      }

      const actionText =
        snap?.headline ||
        (entry.active ? strings.thinkingTitle : strings.doneTitle);
      setTextIfChanged(ref.act, actionText);
      if (ref.act.title !== actionText) ref.act.title = actionText;

      const hasDetail = Boolean(snap && (snap.recentSteps.length > 0 || snap.llmMs > 0 || snap.toolMs > 0));
      setHiddenIfChanged(ref.det, !isOpen || !hasDetail);
      if (isOpen && snap && hasDetail) {
        const splitText = [
          [snap.llmMs, strings.llmTimeLabel],
          [snap.toolMs, strings.toolTimeLabel],
          [snap.waitMs, strings.waitGenericLabel],
        ]
          .filter(([ms]) => (ms as number) >= 100)
          .map(([ms, lbl]) => `${lbl} ${formatProgressStepDuration(ms as number)}`)
          .join(' · ');
        setHiddenIfChanged(ref.split, !splitText);
        if (splitText) setTextIfChanged(ref.split, splitText);

        const stepsSig = snap.recentSteps
          .map((st) => `${st.state}|${st.label}|${formatProgressStepDuration(st.durationMs)}`)
          .join('\0');
        if (subStepsSigMap.get(ref.steps) !== stepsSig) {
          subStepsSigMap.set(ref.steps, stepsSig);
          ref.steps.replaceChildren(
            ...snap.recentSteps.map((st) => {
              const row = mkOp('div', 'sub-step', { 'data-state': st.state });
              const lbl = mkOp('span', 'sub-step-lbl', undefined, false, st.label);
              lbl.title = st.label;
              row.append(
                mkOp('span', 'sub-step-dot', ARIA_HIDDEN),
                lbl,
                mkOp('span', 'sub-step-dur', undefined, false, formatProgressStepDuration(st.durationMs))
              );
              return row;
            })
          );
        }
      }

      nodes.push(ref.card);
    }

    for (const key of Array.from(subagentCardPool.keys())) {
      if (!activeIds.has(key)) subagentCardPool.delete(key);
    }

    setHiddenIfChanged(dom.subs, nodes.length === 0);
    syncChildrenOrder(dom.subs, nodes);
    return runningCount;
  };

  const applySnapshotToDom = (
    snapshot: TurnProgressSnapshot,
    rawState: unknown,
    nowMs: number,
    explicitStoreState?: Record<string, unknown> | null
  ) => {
    if (!currentPanel || !currentScrollContainer) return;
    let storeState: Record<string, unknown> | null | undefined = explicitStoreState;
    if (storeState === undefined && store) {
      try {
        storeState = store.getState();
      } catch {
        storeState = null;
      }
    }

    const wasConnected = Boolean(dom.root.parentElement);
    let listGrew = false;

    isSyncingDom = true;
    try {
      setAttrIfChanged(dom.root, 'data-phase', snapshot.phase);
      setAttrIfChanged(dom.root, 'data-collapsed', collapsed ? 'true' : 'false');
      setAttrIfChanged(dom.root, 'data-expanded', expandedAll ? 'true' : 'false');
      setAttrIfChanged(dom.head, 'aria-expanded', collapsed ? 'false' : 'true');
      setAttrIfChanged(dom.col, 'aria-hidden', collapsed ? 'true' : 'false');
      setAttrIfChanged(dom.icon, 'data-phase', snapshot.phase);

      const badgeText =
        snapshot.roundCount > 0 || snapshot.toolCount > 0
          ? strings.roundsToolsBadge(snapshot.roundCount, snapshot.toolCount)
          : '0';
      setTextIfChanged(dom.badge, badgeText);

      let activeSubagentCount: number;
      if (collapsed) {
        clearSubagentSubs();
        subTickClocks.clear();
        activeSubagentCount = readActiveSubagentIdsFromStore(storeState, currentConversationId).length;
      } else {
        activeSubagentCount = renderSubagents(rawState, storeState, snapshot.isActive, nowMs);
      }
      lastActiveSubagentCount = activeSubagentCount;

      const pill = formatHeaderStatusPill(snapshot, strings, activeSubagentCount);
      setAttrIfChanged(dom.sum, 'data-tone', pill.tone);
      setHiddenIfChanged(dom.sumDot, !pill.showDot);
      setAttrIfChanged(dom.sumDot, 'data-kind', pill.tone === 'warn' ? 'waiting' : 'active');
      setTextIfChanged(dom.sumTxt, pill.text);

      if (!collapsed) {
        const heroLine = formatHeroSingleLine(snapshot, strings);
        setTextIfChanged(dom.title, heroLine.text);
        if (dom.title.title !== heroLine.tooltip) {
          dom.title.title = heroLine.tooltip;
        }

        renderSignals(snapshot);
        listGrew = renderTimelineList(snapshot, rawState, nowMs);
      }
    } finally {
      scrollObserver?.takeRecords();
      isSyncingDom = false;
    }

    attachRootToContainer(currentPanel, currentScrollContainer);
    if (!collapsed && !pinnedCardNodeId) {
      const shouldSnap = !wasConnected || pendingExpandToggle;
      pendingExpandToggle = false;
      if (pinnedToBottom) {
        if (shouldSnap) {
          scrollListToBottom(false);
        } else if (listGrew) {
          scrollListToBottom(true);
        }
      }
      syncBackBottomVisibility();
    } else {
      pendingExpandToggle = false;
      if (!collapsed) syncBackBottomVisibility();
    }
    syncTickLifecycle(snapshot.isActive || lastActiveSubagentCount > 0);
  };

  const renderCurrentSnapshot = (isClockTick = false) => {
    if (isStale() || !enabled) return;
    if (!currentPanel?.isConnected || !currentScrollContainer?.isConnected || !currentProvider) {
      detachRootNode();
      syncTickLifecycle(false);
      return;
    }

    let rawState: Record<string, unknown> | null | undefined;
    try {
      rawState = currentProvider.getState();
    } catch {
      rawState = null;
    }

    let storeState: Record<string, unknown> | null | undefined = null;
    let liveSummary: TurnProgressLiveSummary | null = null;
    if (store && currentConversationId) {
      try {
        storeState = store.getState();
        liveSummary = readLiveSummaryFromStore(storeState, currentConversationId);
      } catch {
        storeState = null;
        liveSummary = null;
      }
    }

    const nowMs = Date.now();
    const serializeWaitingSig = (waiting: unknown): string => {
      if (typeof waiting === 'number' || typeof waiting === 'string') return String(waiting);
      if (Array.isArray(waiting)) {
        return `${waiting.length}:${waiting
          .slice(0, 4)
          .map((w) =>
            w && typeof w === 'object'
              ? String((w as Record<string, unknown>).stepIndex ?? (w as Record<string, unknown>).id ?? '')
              : String(w ?? '')
          )
          .join(',')}`;
      }
      return waiting ? '1' : '';
    };
    const userInputTsSig = liveSummary?.lastUserInputTime
      ? String(parseProtobufTimestampMs(liveSummary.lastUserInputTime) ?? '')
      : '';
    const liveSig = liveSummary
      ? `${liveSummary.status ?? ''}|${liveSummary.notFullyIdle ? 1 : 0}|${liveSummary.killed ? 1 : 0}|${liveSummary.hasRunningSubagents ? 1 : 0}|${liveSummary.hasActiveSubagents ? 1 : 0}|${serializeWaitingSig(liveSummary.waitingSteps)}|${liveSummary.backgroundTaskCount ?? ''}|${userInputTsSig}|${liveSummary.interrupted ? 1 : 0}`
      : '';

    const needsCompactingRefresh =
      getContextSummaryHookRemainingMs(rawState, nowMs) === 0 &&
      lastExtractedSnapshot?.phase !== 'compacting';

    // Zero-allocation 1s tick fast path: updates header pill clock, tail step duration, and active subagent clocks in place.
    if (
      isClockTick &&
      !needsCompactingRefresh &&
      rawState === lastExtractedRawState &&
      liveSig === lastExtractedLiveSig &&
      lastExtractedSnapshot &&
      (lastExtractedSnapshot.isActive || lastActiveSubagentCount > 0) &&
      !activeTickNodeIsExpanded &&
      dom.root.parentElement === currentScrollContainer
    ) {
      const deltaMs = Math.max(0, nowMs - lastExtractedAtMs);
      const tickedSnap: TurnProgressSnapshot = {
        ...lastExtractedSnapshot,
        elapsedMs: lastExtractedSnapshot.elapsedMs + deltaMs,
      };
      const pill = formatHeaderStatusPill(tickedSnap, strings, lastActiveSubagentCount);
      setTextIfChanged(dom.sumTxt, pill.text);
      if (!collapsed) {
        if (activeTickDurEl && activeTickDurBaseMs !== null) {
          setTextIfChanged(
            activeTickDurEl,
            formatProgressStepDuration(activeTickDurBaseMs + deltaMs)
          );
        }
        for (const [subCid, entry] of subTickClocks) {
          const subElapsed = entry.baseMs + Math.max(0, nowMs - entry.capturedAtMs);
          setTextIfChanged(entry.el, formatProgressTurnClock(subElapsed));
          if (!subProviderSubs.has(subCid)) {
            triggerSubagentRpcFetch(subCid, true, nowMs);
          }
        }
        for (const [subCid, cached] of subRpcCache) {
          if (cached.failed && !subProviderSubs.has(subCid)) {
            triggerSubagentRpcFetch(subCid, cached.activeHint, nowMs);
          }
        }
      }
      syncTickLifecycle(true);
      return;
    }

    let snapshot: TurnProgressSnapshot | null;
    if (
      !needsCompactingRefresh &&
      rawState === lastExtractedRawState &&
      liveSig === lastExtractedLiveSig &&
      (!lastExtractedSnapshot?.isActive || nowMs - lastExtractedAtMs < 120)
    ) {
      snapshot = lastExtractedSnapshot;
    } else {
      snapshot = extractTurnProgressSnapshot(rawState, nowMs, {
        locale,
        translator: resolveTranslator(),
        liveSummary,
      });
      lastExtractedRawState = rawState;
      lastExtractedLiveSig = liveSig;
      lastExtractedAtMs = nowMs;
      lastExtractedSnapshot = snapshot;
    }
    if (!snapshot) {
      detachRootNode();
      syncTickLifecycle(false);
      return;
    }

    applySnapshotToDom(snapshot, rawState, nowMs, storeState);
  };

  const ensureProviderBound = (panel: HTMLElement) => {
    let cid: string | null = null;
    let nextProvider: AgentStateProvider | null = null;

    if (opts.resolveProvider) {
      const resolved = opts.resolveProvider(panel);
      cid = resolved.conversationId;
      nextProvider = resolved.provider;
    } else {
      cid = getOverviewConversationId(panel);
      if (!manager) manager = findAgentStateManager();
      nextProvider = cid ? peekProvider(manager, cid) : null;
    }

    if (cid !== currentConversationId) {
      currentConversationId = cid;
      expandedAll = false;
      closeDetailCard();
      locateCycleKind = null;
      locateCycleIdx = -1;
      clearLocateTimer();
      ignoreScrollUntilMs = 0;
      pinnedToBottom = true;
      hasRenderedList = false;
      pendingExpandToggle = false;
      cancelScrollRaf();
      programmaticScrollTop = null;
      lastLeafCount = 0;
      lastTailNodeId = '';
      lastExtractedRawState = Symbol('uninitialized');
      lastExtractedLiveSig = '';
      lastExtractedAtMs = 0;
      lastExtractedSnapshot = null;
      activeTickDurEl = null;
      activeTickDurBaseMs = null;
      activeTickNodeIsExpanded = false;
      resetSubagentTracking();
    }

    if (nextProvider === currentProvider) return;

    detachProvider();
    currentProvider = nextProvider;
    if (nextProvider) {
      unsubProvider = subscribeProviderChange(nextProvider, scheduleProviderSync);
    }
  };

  const ensurePanelAttached = (): boolean => {
    const foundPanel = opts.findPanel ? opts.findPanel() : findVisibleOverviewPanel();
    if (!foundPanel || !foundPanel.isConnected) {
      scrollObserver?.disconnect();
      scrollObserver = null;
      currentPanel = null;
      currentScrollContainer = null;
      detachRootNode();
      syncTickLifecycle(false);
      return false;
    }

    const nextContainer = findOverviewScrollContainer(foundPanel);
    const panelChanged = foundPanel !== currentPanel || nextContainer !== currentScrollContainer;
    currentPanel = foundPanel;
    currentScrollContainer = nextContainer;

    if (panelChanged) {
      scrollObserver?.disconnect();
      scrollObserver = new MutationObserver((mutations) => {
        if (isStale() || isSyncingDom || !enabled) return;
        const relevant =
          !mutations ||
          mutations.length === 0 ||
          mutations.some((m) =>
            [...m.addedNodes, ...m.removedNodes].some(
              (n) => n instanceof HTMLElement && !n.getAttribute(OVERVIEW_SECTION_ATTR)
            )
          );
        if (relevant) scheduleSync();
      });
      // Observe direct children only (no subtree/attributes) to keep our section pinned safely.
      scrollObserver.observe(nextContainer, { childList: true });
    }

    return true;
  };

  const ensureStoreAttached = () => {
    if (store || opts.resolveProvider) return;
    const found = findHostReduxStore(currentPanel);
    if (!found) return;
    store = found;
    let prevConvRef: unknown = undefined;
    let prevSidePanelRef: unknown = undefined;
    let prevCidForSummary: string | null = null;
    let prevSummaryRef: unknown = undefined;
    let prevSubagentRef: unknown = undefined;
    unsubscribeStore = found.subscribe(() => {
      if (isStale()) {
        dispose();
        return;
      }
      try {
        const s = found.getState();
        if (!s || typeof s !== 'object') return;
        const convRef = s.conversation;
        const sidePanelRef = s.sidePanelV2 ?? s.sidePanel;
        const traj = getTrajRec(s);
        const cid = currentConversationId;
        const summaryRef = cid ? traj?.summaries?.[cid] : undefined;
        const subagentRef = cid ? traj?.indexes?.activeSubagentsByParent?.[cid] : undefined;
        const summaryChanged =
          cid !== null &&
          (cid !== prevCidForSummary ||
            summaryRef !== prevSummaryRef ||
            subagentRef !== prevSubagentRef);
        if (convRef !== prevConvRef || sidePanelRef !== prevSidePanelRef || summaryChanged) {
          prevConvRef = convRef;
          prevSidePanelRef = sidePanelRef;
          prevCidForSummary = cid;
          prevSummaryRef = summaryRef;
          prevSubagentRef = subagentRef;
          scheduleSync();
        }
      } catch {
        // Ignore transient store read failures.
      }
    });
  };

  const syncAll = () => {
    if (isStale() || !enabled || document.hidden) return;
    ensureStoreAttached();
    const hasPanel = ensurePanelAttached();
    if (!hasPanel || !currentPanel) {
      if (!manager && !opts.resolveProvider) {
        startDiscoverTimer();
      }
      return;
    }

    ensureProviderBound(currentPanel);
    renderCurrentSnapshot();

    if (currentProvider || opts.resolveProvider) {
      if (discoverTimer !== null) {
        window.clearInterval(discoverTimer);
        discoverTimer = null;
      }
    } else {
      startDiscoverTimer();
    }
  };

  const onSplitLineClick = (e: Event) => {
    if (isStale() || !enabled || collapsed || !lastExtractedSnapshot) return;
    const rawKind = findAttrUp(e?.target, dom.splitLine, 'data-agt-split-jump');
    if (rawKind !== 'cacheDrop' && rawKind !== 'retry') return;
    const kind = rawKind;
    const sig = lastExtractedSnapshot.signals;
    const ids = kind === 'cacheDrop' ? sig.cacheDropRoundIds : sig.retryRoundIds;
    if (ids.length === 0) return;

    if (locateCycleKind === kind && locateCycleIdx >= 0) {
      locateCycleIdx = (locateCycleIdx + 1) % ids.length;
    } else {
      locateCycleKind = kind;
      locateCycleIdx = 0;
    }
    const targetId = ids[ids.length - 1 - locateCycleIdx];
    clearHoverTimers();
    expandedAll = true;
    activeCardNodeId = targetId;
    pinnedCardNodeId = targetId;
    detailShowingArgs = false;
    pinnedToBottom = false;
    setTextIfChanged(cardDom.copy, strings.copyAction);
    clearSafeTimeout(copyResetTimer);
    copyResetTimer = null;
    clearLocateTimer();
    locatedNodeId = targetId;

    applySnapshotToDom(lastExtractedSnapshot, lastExtractedRawState, Date.now());
    scrollNodeIntoListView(targetId);
    positionCardEl(currentPanel, cardDom.root, getRowEl(targetId));

    locateResetTimer = scheduleSafeTimeout(() => {
      locateResetTimer = null;
      if (!isStale() && locatedNodeId === targetId) {
        const row = roundPool.get(targetId)?.row;
        if (row) setAttrIfChanged(row, 'data-located', 'false');
        locatedNodeId = null;
      }
    }, LOCATE_FLASH_MS);
  };

  const resetCycleAndClose = () => {
    locateCycleKind = null;
    locateCycleIdx = -1;
    closeDetailCard();
    if (lastExtractedSnapshot) renderSignals(lastExtractedSnapshot);
  };

  const scheduleCardClose = (ms: number) => {
    clearSafeTimeout(hoverCloseTimer);
    hoverCloseTimer = scheduleSafeTimeout(() => {
      hoverCloseTimer = null;
      if (!isPointerOverCard && !pinnedCardNodeId) closeDetailCard();
    }, ms);
  };

  const openCardFresh = (nodeId: string, pin: boolean) => {
    detailShowingArgs = false;
    setTextIfChanged(cardDom.copy, strings.copyAction);
    clearSafeTimeout(copyResetTimer);
    copyResetTimer = null;
    syncCardView(nodeId, lastExtractedRawState, Date.now(), pin);
  };

  const passive = { passive: true } as const;
  const boundEvents: ReadonlyArray<
    readonly [EventTarget, string, EventListener, AddEventListenerOptions?]
  > = [
    [
      dom.head,
      'click',
      () => {
        collapsed = !collapsed;
        if (collapsed) closeDetailCard();
        else pendingExpandToggle = true;
        renderCurrentSnapshot();
      },
    ],
    [
      dom.expand,
      'click',
      () => {
        expandedAll = !expandedAll;
        if (!expandedAll) {
          locateCycleKind = null;
          locateCycleIdx = -1;
        }
        pinnedToBottom = pendingExpandToggle = true;
        renderCurrentSnapshot();
      },
    ],
    [
      dom.back,
      'click',
      () => {
        if (isStale() || !enabled || collapsed) return;
        pinnedToBottom = true;
        closeDetailCard();
        locateCycleKind = null;
        locateCycleIdx = -1;
        clearLocateTimer();
        if (lastExtractedSnapshot) applySnapshotToDom(lastExtractedSnapshot, lastExtractedRawState, Date.now());
        scrollListToBottom(true);
        syncBackBottomVisibility();
      },
    ],
    [dom.splitLine, 'click', onSplitLineClick],
    [
      dom.subs,
      'click',
      (ev: Event) => {
        if (isStale()) return;
        const rawTarget = ev.target as {
          closest?: (sel: string) => Element | null;
          parentElement?: Element | null;
        } | null;
        const target =
          rawTarget && typeof rawTarget.closest === 'function'
            ? rawTarget
            : rawTarget?.parentElement ?? null;
        const head = target?.closest?.('.agt-op-sub-head');
        const subId = head?.closest?.('.agt-op-sub-card')?.getAttribute('data-sub-id') ?? '';
        if (!subId) return;
        if (expandedSubagentIds.has(subId)) expandedSubagentIds.delete(subId);
        else expandedSubagentIds.add(subId);
        syncAll();
      },
    ],
    [
      dom.list,
      'mouseover',
      (e: Event) => {
        if (isStale() || !enabled || collapsed || pinnedCardNodeId || !lastExtractedSnapshot) return;
        const nodeId = findAttrUp(e?.target, dom.list, 'data-node-id');
        if (!nodeId) return;
        clearSafeTimeout(hoverCloseTimer);
        hoverCloseTimer = null;
        clearSafeTimeout(hoverOpenTimer);
        hoverOpenTimer = null;
        if (nodeId === activeCardNodeId) return;
        hoverOpenTimer = scheduleSafeTimeout(() => {
          hoverOpenTimer = null;
          if (!isStale() && enabled && !collapsed && !pinnedCardNodeId && lastExtractedSnapshot) {
            openCardFresh(nodeId, false);
          }
        }, activeCardNodeId ? HOVER_SWITCH_DELAY_MS : HOVER_OPEN_DELAY_MS);
      },
    ],
    [
      dom.list,
      'mouseleave',
      () => {
        if (pinnedCardNodeId) return;
        clearSafeTimeout(hoverOpenTimer);
        hoverOpenTimer = null;
        if (activeCardNodeId) scheduleCardClose(HOVER_LEAVE_GRACE_MS);
      },
    ],
    [
      dom.list,
      'click',
      (e: Event) => {
        if (isStale() || !enabled || collapsed || !lastExtractedSnapshot) return;
        const nodeId = findAttrUp(e?.target, dom.list, 'data-node-id');
        if (!nodeId) return;
        clearHoverTimers();
        if (pinnedCardNodeId === nodeId) {
          resetCycleAndClose();
          return;
        }
        locateCycleKind = null;
        locateCycleIdx = -1;
        openCardFresh(nodeId, true);
        renderSignals(lastExtractedSnapshot);
      },
    ],
    [dom.list, 'scroll', onListScroll, passive],
    [dom.list, 'wheel', onUserScrollIntent, passive],
    [dom.list, 'touchstart', onUserScrollIntent, passive],
    [dom.list, 'pointerdown', onUserScrollIntent, passive],
    [
      dom.list,
      'transitionend',
      (e: Event) => {
        if ((e as TransitionEvent)?.propertyName === 'max-height' && pinnedToBottom && scrollRafId === null && !pinnedCardNodeId) {
          scrollListToBottom(false);
        }
      },
    ],
    [
      cardDom.root,
      'mouseenter',
      () => {
        isPointerOverCard = true;
        clearSafeTimeout(hoverCloseTimer);
        hoverCloseTimer = null;
      },
    ],
    [
      cardDom.root,
      'mouseleave',
      () => {
        isPointerOverCard = false;
        if (!pinnedCardNodeId && activeCardNodeId) scheduleCardClose(CARD_LEAVE_GRACE_MS);
      },
    ],
    [
      cardDom.root,
      'click',
      (e: Event) => {
        if (isStale() || !enabled) return;
        const act = findAttrUp(e?.target, cardDom.root, 'data-agt-detail-act');
        if (act === 'close') {
          resetCycleAndClose();
        } else if (act === 'tab-output' || act === 'tab-args') {
          const nextArgs = act === 'tab-args';
          if (detailShowingArgs !== nextArgs && activeCardNodeId && lastExtractedSnapshot) {
            detailShowingArgs = nextArgs;
            syncCardView(activeCardNodeId, lastExtractedRawState, Date.now(), Boolean(pinnedCardNodeId));
          }
        } else if (act === 'copy') {
          if (lastCopiedText && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            navigator.clipboard.writeText(lastCopiedText).catch(() => {});
          }
          setTextIfChanged(cardDom.copy, strings.copiedAction);
          clearSafeTimeout(copyResetTimer);
          copyResetTimer = scheduleSafeTimeout(() => {
            copyResetTimer = null;
            if (!isStale()) setTextIfChanged(cardDom.copy, strings.copyAction);
          }, COPY_FEEDBACK_MS);
        }
      },
    ],
    [
      document,
      'keydown',
      (e: Event) => {
        if ((e as KeyboardEvent)?.key === 'Escape' && (activeCardNodeId || pinnedCardNodeId)) resetCycleAndClose();
      },
    ],
    [
      document,
      'pointerdown',
      (e: Event) => {
        if (
          pinnedCardNodeId &&
          !containsTarget(cardDom.root, e?.target) &&
          !containsTarget(dom.list, e?.target) &&
          !containsTarget(dom.splitLine, e?.target)
        ) {
          resetCycleAndClose();
        }
      },
    ],
    [
      document,
      'visibilitychange',
      () => {
        if (isStale()) {
          dispose();
        } else if (document.hidden) {
          closeDetailCard();
          stopTickTimer();
        } else {
          syncAll();
        }
      },
    ],
    [
      window,
      'resize',
      () => {
        if (activeCardNodeId && cardDom.root.parentElement) {
          positionCardEl(currentPanel, cardDom.root, getRowEl(activeCardNodeId));
        }
      },
      passive,
    ],
    [window, 'popstate', () => scheduleSync()],
  ];
  for (let i = 0; i < boundEvents.length; i += 1) {
    const [target, type, fn, evOpts] = boundEvents[i]!;
    target.addEventListener(type, fn, evOpts);
  }
  const unsubOverlay = registerOverlay('hover-card', closeDetailCard);

  const removeStaleNodes = () => {
    const staleRoot = document.getElementById(OVERVIEW_PROGRESS_ID);
    if (staleRoot && staleRoot !== dom.root) staleRoot.remove();
    const staleCard = document.getElementById(PROGRESS_CARD_ID);
    if (staleCard && staleCard !== cardDom.root) staleCard.remove();
  };
  removeStaleNodes();

  let bodyObsTimer: number | null = null;

  const startBodyObserver = () => {
    if (!document.body || unsubBodyDom) return;
    const isSelf = (n: Node) =>
      n instanceof Element && (n.id === OVERVIEW_PROGRESS_ID || n.id === PROGRESS_CARD_ID);
    unsubBodyDom = subscribeBodyChildList((mutations) => {
      if (isStale() || isSyncingDom || !enabled || document.hidden || bodyObsTimer !== null) return;
      const relevant = mutations.some((m) => {
        const t = m?.target;
        if (!(t instanceof Element)) return true;
        if (t.closest(`#${OVERVIEW_PROGRESS_ID}, #${PROGRESS_CARD_ID}, [data-testid="conversation-list-sidebar"]`)) {
          return false;
        }
        const nodes = [...m.addedNodes, ...m.removedNodes];
        return nodes.length === 0 || !nodes.every(isSelf);
      });
      if (!relevant) return;
      bodyObsTimer = window.setTimeout(() => {
        bodyObsTimer = null;
        if (isStale() || isSyncingDom || !enabled || document.hidden) return;
        if (!currentPanel || !currentPanel.isConnected) {
          scheduleSync();
        } else {
          const nextCid = opts.resolveProvider ? null : getOverviewConversationId(currentPanel);
          if (nextCid && nextCid !== currentConversationId) scheduleSync();
        }
      }, 180);
    });
  };

  const stopActiveRuntime = (removeDom: boolean) => {
    closeDetailCard();
    clearSafeTimeout(copyResetTimer);
    copyResetTimer = null;
    clearLocateTimer();
    if (discoverTimer !== null) {
      window.clearInterval(discoverTimer);
      discoverTimer = null;
    }
    stopTickTimer();
    if (bodyObsTimer !== null) {
      window.clearTimeout(bodyObsTimer);
      bodyObsTimer = null;
    }
    syncScheduled = false;
    if (providerThrottleTimer !== null) {
      window.clearTimeout(providerThrottleTimer);
      providerThrottleTimer = null;
    }
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    cancelScrollRaf();
    scrollObserver?.disconnect();
    scrollObserver = null;
    if (unsubBodyDom) {
      unsubBodyDom();
      unsubBodyDom = null;
    }
    detachProvider();
    resetSubagentTracking();
    safeInvoke(unsubscribeStore);
    unsubscribeStore = null;
    store = currentPanel = currentScrollContainer = null;
    if (removeDom) detachRootNode();
  };

  const startActiveRuntime = () => {
    startBodyObserver();
    syncAll();
    if (!currentProvider && !opts.resolveProvider) startDiscoverTimer();
  };

  const setEnabled = (next: boolean) => {
    if (isStale() || enabled === next) return;
    enabled = next;
    if (!enabled) {
      stopActiveRuntime(true);
      return;
    }
    removeStaleNodes();
    startActiveRuntime();
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    enabled = false;
    unsubOverlay();
    stopActiveRuntime(opts.generation === undefined || globalThis.__AGT_GEN__ === opts.generation);
    manager = null;
    for (let i = 0; i < boundEvents.length; i += 1) {
      const [target, type, fn] = boundEvents[i]!;
      target.removeEventListener(type, fn);
    }
    roundPool.clear();
    stepPool.clear();
    sysPool.clear();
    subagentCardPool.clear();
  };

  if (enabled) startActiveRuntime();

  return {
    dispose,
    setEnabled,
    isEnabled: () => enabled,
  };
}
