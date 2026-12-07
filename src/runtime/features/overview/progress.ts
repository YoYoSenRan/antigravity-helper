import type { ThemeConfig } from '../../../shared/core/config.ts';
import {
  resolveUiLocale,
  type I18nDict,
  type TextTranslator,
} from '../../../shared/features/i18n.ts';
import {
  extractProgressNodeDetail,
  extractTurnProgressSnapshot,
  formatProgressStepDuration,
  formatProgressTurnClock,
  getProgressStrings,
  type PlanStepItem,
  type ProgressNodeDetail,
  type ProgressRoundItem,
  type ProgressStepItem,
  type ProgressStrings,
  type ProgressSysEventItem,
  type ProgressTraceEntry,
  type TurnProgressLiveSummary,
  type TurnProgressSnapshot,
} from '../../../shared/features/progress.ts';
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
import { subscribeBodyChildList } from '../../host/dom-bus.ts';
import type { RuntimeShellApi } from '../../registry.ts';

export const OVERVIEW_PROGRESS_ID = 'agt-overview-progress';
export const MAX_COLLAPSED_STEPS = 5;

const RETRY_DISCOVER_MS = 1_200;
const TICK_INTERVAL_MS = 1_000;
const LIST_ANIM_MS = 220;
const LIST_ANIM_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
const COPY_FEEDBACK_MS = 1_100;
const LOCATE_FLASH_MS = 700;
const PROGRAMMATIC_SCROLL_GUARD_MS = 450;
const PROVIDER_SYNC_MIN_INTERVAL_MS = 120;

export interface OverviewProgressHandle {
  dispose: () => void;
  setEnabled: (enabled: boolean) => void;
  isEnabled: () => boolean;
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
}

interface RoundRowRefs {
  row: HTMLButtonElement;
  label: HTMLSpanElement;
  meta: HTMLSpanElement;
  dur: HTMLSpanElement;
}

interface StepRowRefs {
  row: HTMLButtonElement;
  dot: HTMLSpanElement;
  main: HTMLSpanElement;
  tool: HTMLSpanElement;
  label: HTMLSpanElement;
  dur: HTMLSpanElement;
}

interface SysRowRefs {
  row: HTMLButtonElement;
  text: HTMLSpanElement;
}

interface PlanRowRefs {
  row: HTMLDivElement;
  dot: HTMLSpanElement;
  label: HTMLSpanElement;
}

interface DetailDomRefs {
  root: HTMLDivElement;
  errEl: HTMLDivElement;
  warnEl: HTMLDivElement;
  warnEvidenceEl: HTMLDivElement;
  warnSepEl: HTMLDivElement;
  linesEl: HTMLDivElement;
  metaRow: HTMLDivElement;
  metaText: HTMLSpanElement;
  toggleArgsBtn: HTMLButtonElement;
  copyBtn: HTMLButtonElement;
  codeEl: HTMLPreElement;
}

interface ProgressDomRefs {
  root: HTMLElement;
  headerBtn: HTMLButtonElement;
  badgeEl: HTMLSpanElement;
  chevronEl: SVGSVGElement;
  summaryEl: HTMLSpanElement;
  summaryDotEl: HTMLSpanElement;
  summaryTextEl: HTMLSpanElement;
  collapseEl: HTMLDivElement;
  bodyEl: HTMLDivElement;
  iconEl: HTMLSpanElement;
  statusTitleEl: HTMLDivElement;
  heroClockEl: HTMLSpanElement;
  splitEl: HTMLDivElement;
  splitLlmEl: HTMLDivElement;
  splitToolEl: HTMLDivElement;
  splitWaitEl: HTMLDivElement;
  splitLineEl: HTMLDivElement;
  listEl: HTMLDivElement;
  listBarEl: HTMLDivElement;
  expandBtn: HTMLButtonElement;
  backBottomBtn: HTMLButtonElement;
  footerEl: HTMLDivElement;
  footerCountBtn: HTMLButtonElement;
  footerCountLabelEl: HTMLSpanElement;
  footerCountChevEl: SVGSVGElement;
  footerElapsedEl: HTMLSpanElement;
  planWrapEl: HTMLDivElement;
  barEl: HTMLDivElement;
  barFillEl: HTMLDivElement;
  planListEl: HTMLDivElement;
}

const ICON_LAYERS_HTML =
  `<span class="agt-op-layer" data-kind="dots" aria-hidden="true">` +
  `<span class="agt-op-dots">` +
  `<span style="animation-delay:0s"></span>` +
  `<span style="animation-delay:-1.05s"></span>` +
  `<span style="animation-delay:-0.35s"></span>` +
  `<span style="animation-delay:-0.7s"></span>` +
  `</span>` +
  `</span>` +
  `<span class="agt-op-layer" data-kind="done" aria-hidden="true">` +
  `<svg class="agt-op-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" ` +
  `stroke-linecap="round" stroke-linejoin="round">` +
  `<polyline class="agt-op-check-path" points="20 6 9 17 4 12" />` +
  `</svg>` +
  `</span>` +
  `<span class="agt-op-layer" data-kind="waiting" aria-hidden="true">` +
  `<svg class="agt-op-svg-pause" viewBox="0 0 24 24" fill="currentColor">` +
  `<rect x="6" y="5" width="4" height="14" rx="1.5" />` +
  `<rect x="14" y="5" width="4" height="14" rx="1.5" />` +
  `</svg>` +
  `</span>` +
  `<span class="agt-op-layer" data-kind="error" aria-hidden="true">` +
  `<svg class="agt-op-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" ` +
  `stroke-linecap="round">` +
  `<line x1="18" y1="6" x2="6" y2="18" />` +
  `<line x1="6" y1="6" x2="18" y2="18" />` +
  `</svg>` +
  `</span>`;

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
  hidden?: boolean
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (tag === 'button') (el as HTMLButtonElement).type = 'button';
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  }
  if (hidden) el.hidden = true;
  return el;
}

function mkSvg(
  tag: 'svg' | 'path' | 'polyline',
  attrs: Record<string, string>
): SVGElement {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

function createProgressDom(strings: ProgressStrings): ProgressDomRefs {
  const root = mkEl('section', 'agt-op', {
    [OVERVIEW_SECTION_ATTR]: 'progress',
    'data-agt-i18n-ignore': 'true',
    'aria-label': strings.sectionTitle,
  });
  root.id = OVERVIEW_PROGRESS_ID;

  const headerBtn = mkEl('button', 'agt-op-head', { 'aria-expanded': 'true' });
  const titleEl = mkEl('span', 'agt-op-title text-sm font-medium select-none');
  titleEl.textContent = strings.sectionTitle;
  const badgeEl = mkEl('span', 'agt-op-badge');
  badgeEl.textContent = '0';

  const chevronEl = mkSvg('svg', {
    class: 'agt-op-chevron',
    width: '16',
    height: '16',
    viewBox: '0 -960 960 960',
    fill: 'currentColor',
    'aria-hidden': 'true',
  }) as SVGSVGElement;
  chevronEl.appendChild(
    mkSvg('path', { d: 'M517.85-480l-184-184L376-706.15L602.15-480L376-253.85L333.85-296l184-184Z' })
  );

  const summaryEl = mkEl('span', 'agt-op-summary', { 'aria-hidden': 'true' });
  const summaryDotEl = mkEl('span', 'agt-op-summary-dot', undefined, true);
  const summaryTextEl = mkEl('span', 'agt-op-summary-text');
  summaryEl.append(summaryDotEl, summaryTextEl);
  headerBtn.append(titleEl, badgeEl, chevronEl, summaryEl);

  const collapseEl = mkEl('div', 'agt-op-collapse', { 'aria-hidden': 'false' });
  const collapseInner = mkEl('div', 'agt-op-collapse-inner');
  const bodyEl = mkEl('div', 'agt-op-body');

  const heroEl = mkEl('div', 'agt-op-hero');
  const iconEl = mkEl('span', 'agt-op-icon', { 'aria-hidden': 'true' });
  iconEl.innerHTML = ICON_LAYERS_HTML;
  const heroMeta = mkEl('div', 'agt-op-hero-meta');
  const statusTitleEl = mkEl('div', 'agt-op-status-title');
  heroMeta.append(statusTitleEl);
  const heroClockEl = mkEl('span', 'agt-op-hero-clock text-sm');
  heroEl.append(iconEl, heroMeta, heroClockEl);

  const splitEl = mkEl('div', 'agt-op-split', undefined, true);
  const splitTrack = mkEl('div', 'agt-op-split-track');
  const splitLlmEl = mkEl('div', 'agt-op-split-seg', { 'data-kind': 'llm' });
  const splitToolEl = mkEl('div', 'agt-op-split-seg', { 'data-kind': 'tool' });
  const splitWaitEl = mkEl('div', 'agt-op-split-seg', { 'data-kind': 'wait' });
  splitTrack.append(splitLlmEl, splitToolEl, splitWaitEl);
  const splitLineEl = mkEl('div', 'agt-op-split-line');
  splitEl.append(splitTrack, splitLineEl);

  const listEl = mkEl('div', 'agt-op-list');
  const listBarEl = mkEl('div', 'agt-op-list-bar', undefined, true);
  const expandBtn = mkEl('button', 'agt-op-expand text-sm', undefined, true);
  const backBottomBtn = mkEl('button', 'agt-op-back-bottom text-sm', undefined, true);
  backBottomBtn.textContent = strings.backToBottomAction;
  listBarEl.append(expandBtn, backBottomBtn);

  const footerEl = mkEl('div', 'agt-op-footer text-sm');
  const footerCountBtn = mkEl('button', 'agt-op-footer-count', { 'aria-expanded': 'false' });
  const footerCountLabelEl = mkEl('span', '');
  const footerCountChevEl = mkSvg('svg', {
    class: 'agt-op-footer-chev',
    width: '13',
    height: '13',
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '2',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  }) as SVGSVGElement;
  footerCountChevEl.appendChild(mkSvg('polyline', { points: '9 18 15 12 9 6' }));
  footerCountBtn.append(footerCountLabelEl, footerCountChevEl);
  const footerElapsedEl = mkEl('span', 'agt-op-footer-elapsed');
  footerEl.append(footerCountBtn, footerElapsedEl);

  const planWrapEl = mkEl('div', 'agt-op-plan-wrap', { 'data-open': 'false' }, true);
  const planInner = mkEl('div', 'agt-op-plan-inner');
  const barEl = mkEl('div', 'agt-op-bar', {
    role: 'progressbar',
    'aria-valuemin': '0',
    'aria-valuemax': '100',
    'aria-valuenow': '0',
  });
  const barFillEl = mkEl('div', 'agt-op-bar-fill');
  barFillEl.style.width = '0%';
  barEl.appendChild(barFillEl);
  const planListEl = mkEl('div', 'agt-op-plan-list');
  planInner.append(barEl, planListEl);
  planWrapEl.appendChild(planInner);

  bodyEl.append(heroEl, splitEl, listEl, listBarEl, footerEl, planWrapEl);
  collapseInner.appendChild(bodyEl);
  collapseEl.appendChild(collapseInner);
  root.append(headerBtn, collapseEl);

  return {
    root,
    headerBtn,
    badgeEl,
    chevronEl,
    summaryEl,
    summaryDotEl,
    summaryTextEl,
    collapseEl,
    bodyEl,
    iconEl,
    statusTitleEl,
    heroClockEl,
    splitEl,
    splitLlmEl,
    splitToolEl,
    splitWaitEl,
    splitLineEl,
    listEl,
    listBarEl,
    expandBtn,
    backBottomBtn,
    footerEl,
    footerCountBtn,
    footerCountLabelEl,
    footerCountChevEl,
    footerElapsedEl,
    planWrapEl,
    barEl,
    barFillEl,
    planListEl,
  };
}

function createDetailDom(strings: ProgressStrings): DetailDomRefs {
  const root = mkEl('div', 'agt-op-detail', { 'data-agt-detail': 'true' });
  const errEl = mkEl('div', 'agt-op-detail-err', undefined, true);
  const warnEl = mkEl('div', 'agt-op-detail-warn', undefined, true);
  const warnEvidenceEl = mkEl('div', 'agt-op-detail-evidence', undefined, true);
  const warnSepEl = mkEl('div', 'agt-op-detail-sep', { 'aria-hidden': 'true' }, true);
  const linesEl = mkEl('div', 'agt-op-detail-lines', undefined, true);
  const metaRow = mkEl('div', 'agt-op-detail-meta', undefined, true);
  const metaText = mkEl('span', 'agt-op-detail-meta-text');
  const actions = mkEl('span', 'agt-op-detail-actions');
  const toggleArgsBtn = mkEl('button', 'agt-op-detail-act', { 'data-agt-detail-act': 'toggle-args' }, true);
  toggleArgsBtn.textContent = strings.showArgsAction;
  const copyBtn = mkEl('button', 'agt-op-detail-act', { 'data-agt-detail-act': 'copy' }, true);
  copyBtn.textContent = strings.copyAction;
  actions.append(toggleArgsBtn, copyBtn);
  metaRow.append(metaText, actions);
  const codeEl = mkEl('pre', 'agt-op-detail-code', undefined, true);
  root.append(errEl, warnEl, warnEvidenceEl, warnSepEl, linesEl, metaRow, codeEl);
  return {
    root,
    errEl,
    warnEl,
    warnEvidenceEl,
    warnSepEl,
    linesEl,
    metaRow,
    metaText,
    toggleArgsBtn,
    copyBtn,
    codeEl,
  };
}

function createRoundRow(): RoundRowRefs {
  const row = mkEl('button', 'agt-op-round', { 'aria-expanded': 'false' });
  const label = mkEl('span', 'agt-op-round-label');
  const meta = mkEl('span', 'agt-op-round-meta');
  const dur = mkEl('span', 'agt-op-round-dur text-sm');
  row.append(label, meta, dur);
  return { row, label, meta, dur };
}

function createStepRow(): StepRowRefs {
  const row = mkEl('button', 'agt-op-step', { 'aria-expanded': 'false' });
  const dot = mkEl('span', 'agt-op-step-dot', { 'aria-hidden': 'true' });
  const main = mkEl('span', 'agt-op-step-main text-compact');
  const tool = mkEl('span', 'agt-op-step-tool', undefined, true);
  const label = mkEl('span', 'agt-op-step-label');
  main.append(tool, label);
  const dur = mkEl('span', 'agt-op-step-dur text-sm');
  row.append(dot, main, dur);
  return { row, dot, main, tool, label, dur };
}

function createSysRow(): SysRowRefs {
  const row = mkEl('button', 'agt-op-sys', { 'aria-expanded': 'false' });
  const ruleL = mkEl('span', 'agt-op-sys-rule', { 'aria-hidden': 'true' });
  const text = mkEl('span', 'agt-op-sys-text');
  const ruleR = mkEl('span', 'agt-op-sys-rule', { 'aria-hidden': 'true' });
  row.append(ruleL, text, ruleR);
  return { row, text };
}

function createPlanRow(): PlanRowRefs {
  const row = mkEl('div', 'agt-op-plan-step');
  const dot = mkEl('span', 'agt-op-plan-dot', { 'aria-hidden': 'true' });
  const label = mkEl('span', 'agt-op-plan-label text-compact');
  row.append(dot, label);
  return { row, dot, label };
}

function readLiveSummaryFromStore(
  storeState: Record<string, unknown> | null | undefined,
  conversationId: string | null
): TurnProgressLiveSummary | null {
  if (!storeState || !conversationId) return null;
  const traj = storeState.trajectorySummaries;
  if (!traj || typeof traj !== 'object') return null;
  const trajRec = traj as {
    summaries?: Record<string, unknown>;
    indexes?: { activeSubagentsByParent?: Record<string, unknown> };
  };
  const rawSummary = trajRec.summaries?.[conversationId];
  const subBucket = trajRec.indexes?.activeSubagentsByParent?.[conversationId];
  const hasActiveSubagents = Boolean(
    subBucket &&
      typeof subBucket === 'object' &&
      Object.keys(subBucket as Record<string, unknown>).length > 0
  );
  if ((!rawSummary || typeof rawSummary !== 'object') && !hasActiveSubagents) {
    return null;
  }
  const summaryRec =
    rawSummary && typeof rawSummary === 'object' ? (rawSummary as Record<string, unknown>) : null;
  return {
    status: summaryRec?.status,
    notFullyIdle: summaryRec?.notFullyIdle,
    killed: summaryRec?.killed,
    hasRunningSubagents: summaryRec?.hasRunningSubagents,
    hasActiveSubagents,
    waitingSteps: summaryRec?.waitingSteps,
    backgroundTaskCount: summaryRec?.backgroundTaskCount,
    lastUserInputTime: summaryRec?.lastUserInputTime,
    interrupted: summaryRec?.interrupted,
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
    const isPriorityStatus =
      snapshot.statusTitle !== strings.runningTitle &&
      snapshot.statusTitle !== strings.thinkingTitle &&
      snapshot.statusTitle !== snapshot.plan?.activeTitle;
    if (isPriorityStatus) {
      return {
        text: snapshot.statusTitle,
        tooltip: snapshot.subtitle
          ? `${snapshot.statusTitle} — ${snapshot.subtitle}`
          : snapshot.statusTitle,
      };
    }

    // Prefer real live underlying tool execution over echoing plan checklist title.
    let activeToolLabel = '';
    for (let i = snapshot.steps.length - 1; i >= 0; i -= 1) {
      if (snapshot.steps[i].state === 'running') {
        activeToolLabel = snapshot.steps[i].label;
        break;
      }
    }
    if (activeToolLabel) {
      return { text: activeToolLabel, tooltip: activeToolLabel };
    }

    if (snapshot.plan?.activeTitle) {
      return {
        text: snapshot.plan.activeTitle,
        tooltip: snapshot.subtitle
          ? `${snapshot.plan.activeTitle} — ${snapshot.subtitle}`
          : snapshot.plan.activeTitle,
      };
    }
    const text = snapshot.subtitle || snapshot.statusTitle;
    return { text, tooltip: text };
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
  return {
    text: snapshot.statusTitle,
    tooltip: snapshot.subtitle || snapshot.statusTitle,
  };
}

function formatCollapsedSummary(
  snapshot: TurnProgressSnapshot,
  strings: ProgressStrings
): {
  showDot: boolean;
  dotKind: 'active' | 'waiting';
  text: string;
} {
  const clock = formatProgressTurnClock(snapshot.elapsedMs);
  if (snapshot.phase === 'waiting') {
    return { showDot: true, dotKind: 'waiting', text: strings.waitingTitle };
  }
  if (snapshot.phase === 'running' || snapshot.phase === 'compacting') {
    return { showDot: true, dotKind: 'active', text: clock };
  }
  if (snapshot.phase === 'error') {
    return { showDot: false, dotKind: 'active', text: snapshot.statusTitle };
  }
  return {
    showDot: false,
    dotKind: 'active',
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
  } else if (round.cacheHitPct !== null) {
    parts.push(strings.cacheHitLabel(round.cacheHitPct));
  }
  if (round.parallelCount >= 2) {
    parts.push(strings.parallelTag(round.parallelCount));
  }

  return { text: parts.join(METRIC_GAP), tone };
}

function formatSysLabel(event: ProgressSysEventItem): string {
  const dur = formatProgressStepDuration(event.durationMs);
  return dur ? `${event.label}${METRIC_GAP}${dur}` : event.label;
}

function shouldShowStepToolPrefix(step: ProgressStepItem): boolean {
  const tool = step.toolName || step.popover.toolName;
  if (!tool || tool === 'generic') return false;
  const lowerLabel = step.label.toLowerCase();
  const lowerTool = tool.toLowerCase();
  if (lowerLabel === lowerTool || lowerLabel.startsWith(`${lowerTool} `) || lowerLabel.startsWith(`${lowerTool}:`)) {
    return false;
  }
  return true;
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

function findNodeIdTarget(
  node: unknown,
  boundary: unknown
): {
  nodeId: string | null;
  detailAct: string | null;
} {
  let cur = node as { parentElement?: unknown; getAttribute?: (k: string) => string | null } | null;
  while (cur && cur !== boundary) {
    if (typeof cur.getAttribute === 'function') {
      const act = cur.getAttribute('data-agt-detail-act');
      if (act) return { nodeId: null, detailAct: act };
      const id = cur.getAttribute('data-node-id');
      if (id) return { nodeId: id, detailAct: null };
    }
    cur = (cur.parentElement ?? null) as typeof cur;
  }
  return { nodeId: null, detailAct: null };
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
  let ignoreScrollUntilMs = 0;
  let isSyncingDom = false;

  let collapsed = false;
  let expandedAll = false;
  let planDrawerOpen = false;
  let expandedNodeId: string | null = null;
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
  let hasPlan = false;

  // Live 1s tick fast-path cache: updates active elapsed + tail running duration in O(1).
  let activeTickDurEl: HTMLSpanElement | null = null;
  let activeTickDurBaseMs: number | null = null;
  let activeTickNodeIsExpanded = false;

  const locale = resolveUiLocale(config);
  const strings = getProgressStrings(locale);
  const roundPool = new Map<string, RoundRowRefs>();
  const stepPool = new Map<string, StepRowRefs>();
  const sysPool = new Map<string, SysRowRefs>();
  const planRowPool = new Map<string, PlanRowRefs>();
  const rowAnimations = new WeakMap<HTMLElement, Animation>();
  const dom = createProgressDom(strings);
  const detailDom = createDetailDom(strings);

  const resolveTranslator = (): TextTranslator | null => {
    if (locale !== 'zh') return null;
    const explicit = opts.getTranslator?.();
    if (explicit) return explicit;
    const shell = (globalThis as { __AGT_SHELL__?: RuntimeShellApi }).__AGT_SHELL__;
    return shell?.getI18nTranslator?.() ?? null;
  };

  const isStale = (): boolean =>
    disposed || (opts.generation !== undefined && globalThis.__AGT_GEN__ !== opts.generation);

  const clearCopyTimer = () => {
    if (copyResetTimer !== null) {
      if (typeof window.clearTimeout === 'function') {
        window.clearTimeout(copyResetTimer as number);
      } else {
        globalThis.clearTimeout(copyResetTimer as ReturnType<typeof globalThis.setTimeout>);
      }
      copyResetTimer = null;
    }
  };

  const clearLocateTimer = () => {
    if (locateResetTimer !== null) {
      if (typeof window.clearTimeout === 'function') {
        window.clearTimeout(locateResetTimer as number);
      } else {
        globalThis.clearTimeout(locateResetTimer as ReturnType<typeof globalThis.setTimeout>);
      }
      locateResetTimer = null;
    }
    if (locatedNodeId) {
      const prevRow = roundPool.get(locatedNodeId)?.row;
      if (prevRow) setAttrIfChanged(prevRow, 'data-located', 'false');
      locatedNodeId = null;
    }
  };

  const stopDiscoverTimer = () => {
    if (discoverTimer !== null) {
      window.clearInterval(discoverTimer);
      discoverTimer = null;
    }
  };

  const startDiscoverTimer = () => {
    if (isStale() || discoverTimer !== null) return;
    discoverTimer = window.setInterval(() => {
      if (isStale()) {
        dispose();
        return;
      }
      syncAll();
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
        if (isStale()) {
          dispose();
          return;
        }
        if (document.hidden || !lastActiveState || !currentPanel?.isConnected) {
          stopTickTimer();
          return;
        }
        renderCurrentSnapshot(true);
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

  const cancelRaf = () => {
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
  };

  const scheduleSync = () => {
    if (isStale() || syncScheduled) return;
    syncScheduled = true;
    const id = window.requestAnimationFrame(() => {
      syncScheduled = false;
      rafId = null;
      if (isStale()) return;
      syncAll();
    });
    if (syncScheduled) {
      rafId = id;
    }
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

  const prefersReducedMotion = (): boolean => {
    try {
      return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
    } catch {
      return false;
    }
  };

  const disconnectScrollObserver = () => {
    if (scrollObserver) {
      scrollObserver.disconnect();
      scrollObserver = null;
    }
  };

  const detachProvider = () => {
    if (unsubProvider) {
      try {
        unsubProvider();
      } catch {
        // Ignore host listener cleanup errors.
      }
      unsubProvider = null;
    }
    currentProvider = null;
  };

  const detachRootNode = () => {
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
    const el = dom.listEl;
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
      el.scrollTop = nextTop;
      programmaticScrollTop = el.scrollTop;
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
    const el = dom.listEl;
    const hasOverflow = (el.scrollHeight || 0) - (el.clientHeight || 0) > 8;
    const showBack = !collapsed && !dom.listEl.hidden && !pinnedToBottom && hasOverflow;
    setHiddenIfChanged(dom.backBottomBtn, !showBack);
    setHiddenIfChanged(dom.listBarEl, dom.expandBtn.hidden && dom.backBottomBtn.hidden);
  };

  const scrollNodeIntoListView = (nodeId: string) => {
    const el = dom.listEl;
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
    const el = dom.listEl;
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
  };

  const onListTransitionEnd = (e: Event) => {
    if ((e as TransitionEvent)?.propertyName !== 'max-height') return;
    if (pinnedToBottom && scrollRafId === null && !expandedNodeId) {
      scrollListToBottom(false);
    }
  };

  const renderPlanList = (items: readonly PlanStepItem[]) => {
    const activeKeys = new Set<string>();
    const orderedNodes: HTMLElement[] = [];

    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      activeKeys.add(item.key);
      let refs = planRowPool.get(item.key);
      if (!refs) {
        refs = createPlanRow();
        planRowPool.set(item.key, refs);
      }
      setAttrIfChanged(refs.row, 'data-state', item.status);
      setTextIfChanged(refs.label, item.title);
      if (refs.row.title !== item.title) {
        refs.row.title = item.title;
      }
      orderedNodes.push(refs.row);
    }

    for (const [key, refs] of planRowPool) {
      if (!activeKeys.has(key)) {
        refs.row.remove();
        planRowPool.delete(key);
      }
    }

    let needsReorder = dom.planListEl.children.length !== orderedNodes.length;
    if (!needsReorder) {
      for (let i = 0; i < orderedNodes.length; i += 1) {
        if (dom.planListEl.children[i] !== orderedNodes[i]) {
          needsReorder = true;
          break;
        }
      }
    }
    if (needsReorder) {
      dom.planListEl.replaceChildren(...orderedNodes);
    }
  };

  const fillDetailDom = (detail: ProgressNodeDetail): boolean => {
    const hasErr = Boolean(detail.errorMessage || detail.errorCode);
    setHiddenIfChanged(detailDom.errEl, !hasErr);
    if (hasErr) {
      const errText = detail.errorCode && detail.errorMessage
        ? `${detail.errorCode}: ${detail.errorMessage}`
        : detail.errorCode || detail.errorMessage;
      setTextIfChanged(detailDom.errEl, errText);
    }

    const hasWarn = Boolean(detail.warnNote);
    setHiddenIfChanged(detailDom.warnEl, !hasWarn);
    if (hasWarn) {
      setAttrIfChanged(detailDom.warnEl, 'data-tone', detail.warnTone ?? 'warn');
      setTextIfChanged(detailDom.warnEl, detail.warnNote);
    }

    const hasEvidence = Boolean(detail.warnEvidence);
    setHiddenIfChanged(detailDom.warnEvidenceEl, !hasEvidence);
    if (hasEvidence) {
      setTextIfChanged(detailDom.warnEvidenceEl, detail.warnEvidence!);
    }

    const hasLines = detail.summaryLines.length > 0;
    setHiddenIfChanged(detailDom.warnSepEl, !((hasWarn || hasEvidence || hasErr) && hasLines));
    setHiddenIfChanged(detailDom.linesEl, !hasLines);
    if (hasLines) {
      const lineNodes: HTMLDivElement[] = [];
      for (let i = 0; i < detail.summaryLines.length; i += 1) {
        const div = document.createElement('div');
        div.className = i === 0 ? 'agt-op-detail-line' : 'agt-op-detail-line is-muted';
        div.textContent = detail.summaryLines[i];
        lineNodes.push(div);
      }
      detailDom.linesEl.replaceChildren(...lineNodes);
    }

    const canToggleArgs = detail.hasArgs && (detail.hasOutput || detail.kind === 'step');
    const showingArgs = detailShowingArgs && detail.hasArgs;
    const codeText = showingArgs
      ? detail.argsJson
      : detail.hasOutput
        ? detail.outputText
        : detail.hasArgs
          ? detail.argsJson
          : '';
    lastCopiedText = codeText || detail.errorMessage || detail.summaryLines.join('\n') || '';

    const showMetaRow = Boolean(detail.timingMeta || canToggleArgs || lastCopiedText);
    setHiddenIfChanged(detailDom.metaRow, !showMetaRow);
    if (showMetaRow) {
      setTextIfChanged(detailDom.metaText, detail.timingMeta);
      setHiddenIfChanged(detailDom.toggleArgsBtn, !canToggleArgs);
      if (canToggleArgs) {
        setTextIfChanged(
          detailDom.toggleArgsBtn,
          showingArgs ? strings.showOutputAction : strings.showArgsAction
        );
      }
      setHiddenIfChanged(detailDom.copyBtn, !lastCopiedText);
    }

    setHiddenIfChanged(detailDom.codeEl, !codeText);
    if (codeText) {
      setTextIfChanged(detailDom.codeEl, codeText);
    }

    return hasErr || hasWarn || hasLines || showMetaRow || Boolean(codeText);
  };

  const renderTimingSplit = (snapshot: TurnProgressSnapshot) => {
    const { llmMs, toolMs, waitMs, waitKind } = snapshot.timing;
    const totalMs = llmMs + toolMs + waitMs;
    const sig = snapshot.signals;
    const hasExtra = Boolean(
      sig.cacheDrop ||
        sig.retryCount > 0 ||
        sig.compactionCount > 0 ||
        sig.backgroundCount > 0 ||
        sig.activeHook
    );

    if (totalMs <= 0 && !hasExtra) {
      setHiddenIfChanged(dom.splitEl, true);
      return;
    }

    setHiddenIfChanged(dom.splitEl, false);
    const llmPct = totalMs > 0 ? Math.round((llmMs / totalMs) * 100) : 0;
    const toolPct = totalMs > 0 ? Math.round((toolMs / totalMs) * 100) : 0;
    const waitPct = totalMs > 0 ? Math.max(0, 100 - llmPct - toolPct) : 0;

    const llmW = `${llmPct}%`;
    const toolW = `${toolPct}%`;
    const waitW = `${waitPct}%`;
    if (dom.splitLlmEl.style.width !== llmW) dom.splitLlmEl.style.width = llmW;
    if (dom.splitToolEl.style.width !== toolW) dom.splitToolEl.style.width = toolW;
    if (dom.splitWaitEl.style.width !== waitW) dom.splitWaitEl.style.width = waitW;

    const lineNodes: HTMLElement[] = [];
    const pushPart = (text: string, tone?: 'warn') => {
      const span = document.createElement('span');
      span.className = tone ? `agt-op-split-item is-${tone}` : 'agt-op-split-item';
      span.textContent = text;
      lineNodes.push(span);
    };
    const pushJump = (text: string, kind: 'cacheDrop' | 'retry') => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'agt-op-split-link is-warn';
      btn.setAttribute('data-agt-split-jump', kind);
      btn.textContent = text;
      lineNodes.push(btn);
    };

    if (llmMs > 0) {
      pushPart(`${strings.llmTimeLabel} ${formatProgressStepDuration(llmMs)}`);
    }
    if (toolMs > 0) {
      pushPart(`${strings.toolTimeLabel} ${formatProgressStepDuration(toolMs)}`);
    }
    if (waitMs > 0) {
      const waitLabel =
        waitKind === 'compacting'
          ? strings.waitCompactLabel
          : waitKind === 'waiting'
            ? strings.waitApprovalLabel
            : strings.waitGenericLabel;
      pushPart(`${waitLabel} ${formatProgressStepDuration(waitMs)}`);
    }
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
        if (activeId && expandedNodeId === activeId) {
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
          ids.length > 1 && activeId && expandedNodeId === activeId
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
    if (sig.activeHook && sig.activeHook !== 'context_summary') {
      pushPart(`Hook ${sig.activeHook}`);
    }

    dom.splitLineEl.replaceChildren(...lineNodes);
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
      !expandedNodeId &&
      !prefersReducedMotion() &&
      Boolean(dom.root.parentElement);

    const prevIds = new Set<string>();
    const prevTops = new Map<string, number>();
    if (canMeasureFlip) {
      const collect = (map: Map<string, { row: HTMLElement }>) => {
        for (const [id, refs] of map) {
          if (refs.row.parentElement === dom.listEl) {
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
    let expandedFound = false;

    activeTickDurEl = null;
    activeTickDurBaseMs = null;
    activeTickNodeIsExpanded = false;

    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      const isExpanded = expandedNodeId === entry.id;

      if (entry.kind === 'round') {
        const round = entry.round;
        activeRoundIds.add(round.id);
        let refs = roundPool.get(round.id);
        if (!refs) {
          refs = createRoundRow();
          roundPool.set(round.id, refs);
        }
        setAttrIfChanged(refs.row, 'data-node-id', round.id);
        setAttrIfChanged(refs.row, 'data-state', round.state);
        setAttrIfChanged(refs.row, 'data-located', locatedNodeId === round.id ? 'true' : 'false');
        setAttrIfChanged(refs.row, 'aria-expanded', isExpanded ? 'true' : 'false');
        setTextIfChanged(refs.label, strings.roundLabel(round.roundNumber));

        const summary = formatRoundSummary(round, strings);
        setTextIfChanged(refs.meta, summary.text);
        setAttrIfChanged(refs.meta, 'data-tone', summary.tone);
        setTextIfChanged(refs.dur, formatProgressStepDuration(round.durationMs));
        orderedNodes.push(refs.row);

        if (round.state === 'running' && round.durationMs !== null) {
          activeTickDurEl = refs.dur;
          activeTickDurBaseMs = round.durationMs;
          activeTickNodeIsExpanded = isExpanded;
        }
      } else if (entry.kind === 'step') {
        const step = entry.step;
        activeStepIds.add(step.id);
        let refs = stepPool.get(step.id);
        if (!refs) {
          refs = createStepRow();
          stepPool.set(step.id, refs);
        }
        setAttrIfChanged(refs.row, 'data-node-id', step.id);
        setAttrIfChanged(refs.row, 'data-step-id', step.id);
        setAttrIfChanged(refs.row, 'data-state', step.state);
        setAttrIfChanged(refs.row, 'data-indented', step.roundId ? 'true' : 'false');
        setAttrIfChanged(refs.row, 'aria-expanded', isExpanded ? 'true' : 'false');

        const showTool = shouldShowStepToolPrefix(step);
        setHiddenIfChanged(refs.tool, !showTool);
        if (showTool) {
          setTextIfChanged(refs.tool, step.toolName || step.popover.toolName);
        }
        setTextIfChanged(refs.label, step.label);
        setTextIfChanged(refs.dur, formatProgressStepDuration(step.durationMs));
        orderedNodes.push(refs.row);

        if ((step.state === 'running' || step.state === 'waiting') && step.durationMs !== null) {
          activeTickDurEl = refs.dur;
          activeTickDurBaseMs = step.durationMs;
          activeTickNodeIsExpanded = isExpanded;
        }
      } else {
        const event = entry.event;
        activeSysIds.add(event.id);
        let refs = sysPool.get(event.id);
        if (!refs) {
          refs = createSysRow();
          sysPool.set(event.id, refs);
        }
        setAttrIfChanged(refs.row, 'data-node-id', event.id);
        setAttrIfChanged(refs.row, 'data-kind', event.kind);
        setAttrIfChanged(refs.row, 'data-state', event.state);
        setAttrIfChanged(refs.row, 'aria-expanded', isExpanded ? 'true' : 'false');
        setTextIfChanged(refs.text, formatSysLabel(event));
        orderedNodes.push(refs.row);
      }

      if (isExpanded) {
        expandedFound = true;
        const detail = extractProgressNodeDetail(rawState, entry.id, { locale, nowMs });
        if (detail && fillDetailDom(detail)) {
          setAttrIfChanged(
            detailDom.root,
            'data-indented',
            entry.kind === 'step' && entry.step.roundId ? 'true' : 'false'
          );
          orderedNodes.push(detailDom.root);
        }
      }
    }

    if (expandedNodeId && !expandedFound) {
      expandedNodeId = null;
      detailShowingArgs = false;
    }

    const prunePool = (pool: Map<string, { row: HTMLElement }>, activeIds: Set<string>) => {
      for (const [id, refs] of pool) {
        if (!activeIds.has(id)) {
          rowAnimations.get(refs.row)?.cancel();
          rowAnimations.delete(refs.row);
          refs.row.remove();
          pool.delete(id);
        }
      }
    };
    prunePool(roundPool, activeRoundIds);
    prunePool(stepPool, activeStepIds);
    prunePool(sysPool, activeSysIds);

    let needsReorder = dom.listEl.children.length !== orderedNodes.length;
    if (!needsReorder) {
      for (let i = 0; i < orderedNodes.length; i += 1) {
        if (dom.listEl.children[i] !== orderedNodes[i]) {
          needsReorder = true;
          break;
        }
      }
    }
    if (needsReorder) {
      dom.listEl.replaceChildren(...orderedNodes);
    }

    if (canMeasureFlip && prevIds.size > 0) {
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
          if (Math.abs(deltaY) >= 1 && Math.abs(deltaY) <= 180) {
            pendingAnims.push({ row, deltaY });
          }
        } else if (!prevIds.has(id)) {
          pendingAnims.push({ row, deltaY: null });
        }
      }
      for (let i = 0; i < pendingAnims.length; i += 1) {
        const { row, deltaY } = pendingAnims[i];
        const anim =
          deltaY !== null
            ? row.animate(
                [{ transform: `translateY(${deltaY}px)` }, { transform: 'translateY(0)' }],
                { duration: LIST_ANIM_MS, easing: LIST_ANIM_EASING }
              )
            : row.animate(
                [
                  { opacity: 0, transform: 'translateY(8px)' },
                  { opacity: 1, transform: 'translateY(0)' },
                ],
                { duration: LIST_ANIM_MS, easing: LIST_ANIM_EASING }
              );
        rowAnimations.set(row, anim);
      }
    }

    hasRenderedList = true;

    if (hiddenCount > 0) {
      setHiddenIfChanged(dom.expandBtn, false);
      setTextIfChanged(
        dom.expandBtn,
        expandedAll ? strings.collapseSteps : strings.expandAllSteps(totalLeafCount)
      );
    } else {
      setHiddenIfChanged(dom.expandBtn, true);
    }

    setHiddenIfChanged(dom.listEl, entries.length === 0);
    syncBackBottomVisibility();
    return listGrew;
  };

  const applySnapshotToDom = (
    snapshot: TurnProgressSnapshot,
    rawState: unknown,
    nowMs: number
  ) => {
    if (!currentPanel || !currentScrollContainer) return;

    const wasConnected = Boolean(dom.root.parentElement);
    const plan = snapshot.plan;
    hasPlan = Boolean(plan && plan.totalCount > 0);
    const hasTimeline = snapshot.timeline.length > 0;
    const planOpen = hasPlan && (planDrawerOpen || !hasTimeline);
    let listGrew = false;

    isSyncingDom = true;
    try {
      setAttrIfChanged(dom.root, 'data-phase', snapshot.phase);
      setAttrIfChanged(dom.root, 'data-collapsed', collapsed ? 'true' : 'false');
      setAttrIfChanged(dom.root, 'data-expanded', expandedAll ? 'true' : 'false');
      setAttrIfChanged(dom.headerBtn, 'aria-expanded', collapsed ? 'false' : 'true');
      setAttrIfChanged(dom.collapseEl, 'aria-hidden', collapsed ? 'true' : 'false');
      setAttrIfChanged(dom.iconEl, 'data-phase', snapshot.phase);

      let badgeText: string;
      if (snapshot.roundCount > 0 || snapshot.toolCount > 0) {
        badgeText = strings.roundsToolsBadge(snapshot.roundCount, snapshot.toolCount);
      } else if (hasPlan && plan) {
        badgeText = `${plan.completedCount}/${plan.totalCount}`;
      } else {
        badgeText = '0';
      }
      setTextIfChanged(dom.badgeEl, badgeText);

      const summary = formatCollapsedSummary(snapshot, strings);
      setHiddenIfChanged(dom.summaryDotEl, !summary.showDot);
      setAttrIfChanged(dom.summaryDotEl, 'data-kind', summary.dotKind);
      setTextIfChanged(dom.summaryTextEl, summary.text);

      if (!collapsed) {
        const heroLine = formatHeroSingleLine(snapshot, strings);
        setTextIfChanged(dom.statusTitleEl, heroLine.text);
        if (dom.statusTitleEl.title !== heroLine.tooltip) {
          dom.statusTitleEl.title = heroLine.tooltip;
        }

        const clockText = formatProgressTurnClock(snapshot.elapsedMs);
        setTextIfChanged(dom.heroClockEl, clockText);

        renderTimingSplit(snapshot);
        listGrew = renderTimelineList(snapshot, rawState, nowMs);

        const canTogglePlan = hasPlan && hasTimeline;
        setAttrIfChanged(dom.footerCountBtn, 'data-interactive', canTogglePlan ? 'true' : 'false');
        setAttrIfChanged(
          dom.footerCountBtn,
          'aria-expanded',
          canTogglePlan && planDrawerOpen ? 'true' : 'false'
        );
        dom.footerCountBtn.disabled = !canTogglePlan;
        if (dom.footerCountChevEl.style.display !== (canTogglePlan ? '' : 'none')) {
          dom.footerCountChevEl.style.display = canTogglePlan ? '' : 'none';
        }

        if (hasPlan && plan) {
          setTextIfChanged(
            dom.footerCountLabelEl,
            strings.planFooterLabel(plan.completedCount, plan.totalCount)
          );
          setTextIfChanged(
            dom.footerElapsedEl,
            snapshot.toolCount > 0
              ? strings.footerTools(snapshot.toolCount, snapshot.failedCount)
              : strings.footerElapsed(clockText)
          );
        } else {
          setTextIfChanged(
            dom.footerCountLabelEl,
            strings.footerTools(snapshot.toolCount, snapshot.failedCount)
          );
          setTextIfChanged(dom.footerElapsedEl, strings.footerElapsed(clockText));
        }

        setHiddenIfChanged(dom.planWrapEl, !hasPlan);
        setAttrIfChanged(dom.planWrapEl, 'data-open', planOpen ? 'true' : 'false');
        setAttrIfChanged(dom.planWrapEl, 'aria-hidden', planOpen ? 'false' : 'true');
        if (hasPlan && plan && planOpen) {
          setAttrIfChanged(dom.barEl, 'aria-valuenow', String(plan.pct));
          setAttrIfChanged(
            dom.barEl,
            'data-state',
            snapshot.phase === 'done' || plan.pct >= 100
              ? 'done'
              : plan.pct <= 0
                ? 'empty'
                : snapshot.isActive
                  ? 'running'
                  : 'idle'
          );
          const nextWidth = `${plan.pct}%`;
          if (dom.barFillEl.style.width !== nextWidth) {
            dom.barFillEl.style.width = nextWidth;
          }
          renderPlanList(plan.items);
        }
      }
    } finally {
      scrollObserver?.takeRecords();
      isSyncingDom = false;
    }

    attachRootToContainer(currentPanel, currentScrollContainer);
    if (!collapsed && !expandedNodeId) {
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
    syncTickLifecycle(snapshot.isActive);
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

    let liveSummary: TurnProgressLiveSummary | null = null;
    if (store && currentConversationId) {
      try {
        liveSummary = readLiveSummaryFromStore(store.getState(), currentConversationId);
      } catch {
        liveSummary = null;
      }
    }

    const nowMs = Date.now();
    const liveSig = liveSummary
      ? `${liveSummary.status ?? ''}|${liveSummary.notFullyIdle ? 1 : 0}|${liveSummary.killed ? 1 : 0}|${liveSummary.hasRunningSubagents ? 1 : 0}|${liveSummary.hasActiveSubagents ? 1 : 0}|${liveSummary.waitingSteps ?? ''}|${liveSummary.backgroundTaskCount ?? ''}|${liveSummary.lastUserInputTime ?? ''}|${liveSummary.interrupted ? 1 : 0}`
      : '';

    // Zero-allocation 1s tick fast path: updates active clock + running tail step duration in place.
    if (
      isClockTick &&
      rawState === lastExtractedRawState &&
      liveSig === lastExtractedLiveSig &&
      lastExtractedSnapshot &&
      lastExtractedSnapshot.isActive &&
      !collapsed &&
      !activeTickNodeIsExpanded &&
      dom.root.parentElement === currentScrollContainer
    ) {
      const deltaMs = Math.max(0, nowMs - lastExtractedAtMs);
      const clock = formatProgressTurnClock(lastExtractedSnapshot.elapsedMs + deltaMs);
      setTextIfChanged(dom.heroClockEl, clock);
      if (!hasPlan || lastExtractedSnapshot.toolCount === 0) {
        setTextIfChanged(dom.footerElapsedEl, strings.footerElapsed(clock));
      }
      if (activeTickDurEl && activeTickDurBaseMs !== null) {
        setTextIfChanged(
          activeTickDurEl,
          formatProgressStepDuration(activeTickDurBaseMs + deltaMs)
        );
      }
      syncTickLifecycle(true);
      return;
    }

    let snapshot: TurnProgressSnapshot | null;
    if (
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

    applySnapshotToDom(snapshot, rawState, nowMs);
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
      if (!manager) {
        manager = findAgentStateManager();
      }
      if (manager && cid) {
        try {
          nextProvider = manager.peek(cid) ?? null;
        } catch {
          nextProvider = null;
        }
      }
    }

    if (cid !== currentConversationId) {
      currentConversationId = cid;
      expandedAll = false;
      planDrawerOpen = false;
      expandedNodeId = null;
      locateCycleKind = null;
      locateCycleIdx = -1;
      clearLocateTimer();
      ignoreScrollUntilMs = 0;
      detailShowingArgs = false;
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
    }

    if (nextProvider === currentProvider) return;

    detachProvider();
    currentProvider = nextProvider;
    if (nextProvider && typeof nextProvider.onDidChange === 'function') {
      try {
        const sub = nextProvider.onDidChange(() => {
          scheduleProviderSync();
        });
        if (typeof sub === 'function') {
          unsubProvider = sub;
        } else if (sub && typeof sub.dispose === 'function') {
          unsubProvider = () => sub.dispose();
        }
      } catch {
        unsubProvider = null;
      }
    }
  };

  const ensurePanelAttached = (): boolean => {
    const foundPanel = opts.findPanel ? opts.findPanel() : findVisibleOverviewPanel();
    if (!foundPanel || !foundPanel.isConnected) {
      disconnectScrollObserver();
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
      disconnectScrollObserver();
      scrollObserver = new MutationObserver((mutations) => {
        if (isStale() || isSyncingDom || !enabled) return;
        let relevant = !mutations || mutations.length === 0;
        if (!relevant) {
          for (const m of mutations) {
            for (const n of Array.from(m.addedNodes)) {
              if (n instanceof HTMLElement && !n.getAttribute(OVERVIEW_SECTION_ATTR)) {
                relevant = true;
                break;
              }
            }
            if (relevant) break;
            for (const n of Array.from(m.removedNodes)) {
              if (n instanceof HTMLElement && !n.getAttribute(OVERVIEW_SECTION_ATTR)) {
                relevant = true;
                break;
              }
            }
            if (relevant) break;
          }
        }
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
        const traj = s.trajectorySummaries as
          | {
              summaries?: Record<string, unknown>;
              indexes?: { activeSubagentsByParent?: Record<string, unknown> };
            }
          | undefined;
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
      stopDiscoverTimer();
    } else {
      startDiscoverTimer();
    }
  };

  const onHeaderClick = () => {
    collapsed = !collapsed;
    if (!collapsed) pendingExpandToggle = true;
    renderCurrentSnapshot();
  };

  const onFooterCountClick = () => {
    if (!hasPlan) return;
    planDrawerOpen = !planDrawerOpen;
    renderCurrentSnapshot();
  };

  const onExpandClick = () => {
    expandedAll = !expandedAll;
    if (!expandedAll) {
      locateCycleKind = null;
      locateCycleIdx = -1;
    }
    pinnedToBottom = true;
    pendingExpandToggle = true;
    renderCurrentSnapshot();
  };

  const onBackBottomClick = () => {
    if (isStale() || !enabled || collapsed) return;
    pinnedToBottom = true;
    expandedNodeId = null;
    detailShowingArgs = false;
    locateCycleKind = null;
    locateCycleIdx = -1;
    clearLocateTimer();
    if (lastExtractedSnapshot) {
      applySnapshotToDom(lastExtractedSnapshot, lastExtractedRawState, Date.now());
    }
    scrollListToBottom(true);
    syncBackBottomVisibility();
  };

  const onSplitLineClick = (e: Event) => {
    if (isStale() || !enabled || collapsed || !lastExtractedSnapshot) return;
    let cur = e?.target as { parentElement?: unknown; getAttribute?: (k: string) => string | null } | null;
    let kind: 'cacheDrop' | 'retry' | null = null;
    while (cur && cur !== dom.splitLineEl) {
      if (typeof cur.getAttribute === 'function') {
        const attr = cur.getAttribute('data-agt-split-jump');
        if (attr === 'cacheDrop' || attr === 'retry') {
          kind = attr;
          break;
        }
      }
      cur = (cur.parentElement ?? null) as typeof cur;
    }
    if (!kind) return;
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
    expandedAll = true;
    expandedNodeId = targetId;
    detailShowingArgs = false;
    pinnedToBottom = false;
    setTextIfChanged(detailDom.copyBtn, strings.copyAction);
    clearCopyTimer();
    clearLocateTimer();
    locatedNodeId = targetId;

    applySnapshotToDom(lastExtractedSnapshot, lastExtractedRawState, Date.now());
    scrollNodeIntoListView(targetId);

    const schedule =
      typeof window.setTimeout === 'function' ? window.setTimeout : globalThis.setTimeout;
    locateResetTimer = schedule(() => {
      locateResetTimer = null;
      if (!isStale() && locatedNodeId === targetId) {
        const row = roundPool.get(targetId)?.row;
        if (row) setAttrIfChanged(row, 'data-located', 'false');
        locatedNodeId = null;
      }
    }, LOCATE_FLASH_MS);
  };

  const onListClick = (e: Event) => {
    if (isStale() || !enabled || collapsed) return;
    const { nodeId, detailAct } = findNodeIdTarget(e?.target, dom.listEl);
    if (detailAct === 'toggle-args') {
      detailShowingArgs = !detailShowingArgs;
      if (lastExtractedSnapshot) {
        applySnapshotToDom(lastExtractedSnapshot, lastExtractedRawState, Date.now());
      }
      return;
    }
    if (detailAct === 'copy') {
      if (lastCopiedText && typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(lastCopiedText).catch(() => {});
      }
      setTextIfChanged(detailDom.copyBtn, strings.copiedAction);
      clearCopyTimer();
      const schedule =
        typeof window.setTimeout === 'function' ? window.setTimeout : globalThis.setTimeout;
      copyResetTimer = schedule(() => {
        copyResetTimer = null;
        if (!isStale()) {
          setTextIfChanged(detailDom.copyBtn, strings.copyAction);
        }
      }, COPY_FEEDBACK_MS);
      return;
    }
    if (!nodeId) return;

    if (expandedNodeId === nodeId) {
      expandedNodeId = null;
      detailShowingArgs = false;
      locateCycleKind = null;
      locateCycleIdx = -1;
    } else {
      expandedNodeId = nodeId;
      detailShowingArgs = false;
      locateCycleKind = null;
      locateCycleIdx = -1;
      setTextIfChanged(detailDom.copyBtn, strings.copyAction);
      clearCopyTimer();
    }
    if (lastExtractedSnapshot) {
      applySnapshotToDom(lastExtractedSnapshot, lastExtractedRawState, Date.now());
    }
  };

  const onVisibilityChange = () => {
    if (isStale()) {
      dispose();
      return;
    }
    if (document.hidden) {
      stopTickTimer();
      return;
    }
    syncAll();
  };

  const onPopState = () => {
    scheduleSync();
  };

  dom.headerBtn.addEventListener('click', onHeaderClick);
  dom.footerCountBtn.addEventListener('click', onFooterCountClick);
  dom.expandBtn.addEventListener('click', onExpandClick);
  dom.backBottomBtn.addEventListener('click', onBackBottomClick);
  dom.splitLineEl.addEventListener('click', onSplitLineClick);
  dom.listEl.addEventListener('click', onListClick);
  dom.listEl.addEventListener('scroll', onListScroll, { passive: true });
  dom.listEl.addEventListener('wheel', onUserScrollIntent, { passive: true });
  dom.listEl.addEventListener('touchstart', onUserScrollIntent, { passive: true });
  dom.listEl.addEventListener('pointerdown', onUserScrollIntent, { passive: true });
  dom.listEl.addEventListener('transitionend', onListTransitionEnd);
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('popstate', onPopState);

  const staleExisting = document.getElementById(OVERVIEW_PROGRESS_ID);
  if (staleExisting && staleExisting !== dom.root) {
    staleExisting.remove();
  }

  let bodyObsTimer: number | null = null;
  const clearBodyObsTimer = () => {
    if (bodyObsTimer !== null) {
      window.clearTimeout(bodyObsTimer);
      bodyObsTimer = null;
    }
  };

  const startBodyObserver = () => {
    if (!document.body || unsubBodyDom) return;
    unsubBodyDom = subscribeBodyChildList((mutations) => {
      if (isStale() || isSyncingDom || !enabled || document.hidden) return;
      let relevant = false;
      for (let i = 0; i < mutations.length; i += 1) {
        const m = mutations[i];
        const t = m?.target;
        if (!(t instanceof Element)) {
          relevant = true;
          break;
        }
        if (
          t.closest(
            `#${OVERVIEW_PROGRESS_ID}, [data-testid="conversation-list-sidebar"]`
          )
        ) {
          continue;
        }
        let onlySelf = m.addedNodes.length + m.removedNodes.length > 0;
        for (let j = 0; onlySelf && j < m.addedNodes.length; j += 1) {
          const n = m.addedNodes[j];
          if (!(n instanceof Element) || n.id !== OVERVIEW_PROGRESS_ID) {
            onlySelf = false;
          }
        }
        for (let j = 0; onlySelf && j < m.removedNodes.length; j += 1) {
          const n = m.removedNodes[j];
          if (!(n instanceof Element) || n.id !== OVERVIEW_PROGRESS_ID) {
            onlySelf = false;
          }
        }
        if (onlySelf) continue;
        relevant = true;
        break;
      }
      if (!relevant || bodyObsTimer !== null) return;
      bodyObsTimer = window.setTimeout(() => {
        bodyObsTimer = null;
        if (isStale() || isSyncingDom || !enabled || document.hidden) return;
        if (!currentPanel || !currentPanel.isConnected) {
          scheduleSync();
        } else {
          const nextCid = opts.resolveProvider ? null : getOverviewConversationId(currentPanel);
          if (nextCid && nextCid !== currentConversationId) {
            scheduleSync();
          }
        }
      }, 180);
    });
  };

  const stopActiveRuntime = (removeDom: boolean) => {
    clearCopyTimer();
    clearLocateTimer();
    stopDiscoverTimer();
    stopTickTimer();
    clearBodyObsTimer();
    cancelRaf();
    disconnectScrollObserver();
    if (unsubBodyDom) {
      unsubBodyDom();
      unsubBodyDom = null;
    }
    detachProvider();
    if (unsubscribeStore) {
      try {
        unsubscribeStore();
      } catch {
        // Ignore store unsubscribe failures.
      }
      unsubscribeStore = null;
    }
    store = null;
    currentPanel = null;
    currentScrollContainer = null;
    if (removeDom) {
      detachRootNode();
    }
  };

  const setEnabled = (next: boolean) => {
    if (isStale() || enabled === next) return;
    enabled = next;
    if (!enabled) {
      stopActiveRuntime(true);
      return;
    }
    const stale = document.getElementById(OVERVIEW_PROGRESS_ID);
    if (stale && stale !== dom.root) {
      stale.remove();
    }
    startBodyObserver();
    syncAll();
    if (!currentProvider && !opts.resolveProvider) {
      startDiscoverTimer();
    }
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    enabled = false;
    stopActiveRuntime(opts.generation === undefined || globalThis.__AGT_GEN__ === opts.generation);
    manager = null;
    dom.headerBtn.removeEventListener('click', onHeaderClick);
    dom.footerCountBtn.removeEventListener('click', onFooterCountClick);
    dom.expandBtn.removeEventListener('click', onExpandClick);
    dom.backBottomBtn.removeEventListener('click', onBackBottomClick);
    dom.splitLineEl.removeEventListener('click', onSplitLineClick);
    dom.listEl.removeEventListener('click', onListClick);
    dom.listEl.removeEventListener('scroll', onListScroll);
    dom.listEl.removeEventListener('wheel', onUserScrollIntent);
    dom.listEl.removeEventListener('touchstart', onUserScrollIntent);
    dom.listEl.removeEventListener('pointerdown', onUserScrollIntent);
    dom.listEl.removeEventListener('transitionend', onListTransitionEnd);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('popstate', onPopState);
    roundPool.clear();
    stepPool.clear();
    sysPool.clear();
    planRowPool.clear();
  };

  if (enabled) {
    startBodyObserver();
    syncAll();
    if (!currentProvider && !opts.resolveProvider) {
      startDiscoverTimer();
    }
  }

  return {
    dispose,
    setEnabled,
    isEnabled: () => enabled,
  };
}
