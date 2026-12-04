import type { ThemeConfig } from '../../../shared/core/config.ts';
import {
  resolveUiLocale,
  type I18nDict,
  type TextTranslator,
} from '../../../shared/features/i18n.ts';
import {
  extractTurnProgressSnapshot,
  formatProgressClockTime,
  formatProgressStepDuration,
  formatProgressTurnClock,
  getProgressStrings,
  splitCompactFilePath,
  type PlanStepItem,
  type ProgressStepItem,
  type ProgressStrings,
  type TurnProgressLiveSummary,
  type TurnProgressPhase,
  type TurnProgressSnapshot,
} from '../../../shared/features/progress.ts';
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
export const OVERVIEW_PROGRESS_POPOVER_ID = 'agt-op-popover';
export const MAX_COLLAPSED_STEPS = 5;

const RETRY_DISCOVER_MS = 1_200;
const TICK_INTERVAL_MS = 1_000;
const PCT_ANIM_MS = 300;
const LIST_ANIM_MS = 240;
const LIST_ANIM_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)';
const HOVER_OPEN_DELAY_MS = 220;
const HOVER_CLOSE_DELAY_MS = 80;
const POPOVER_GAP_PX = 10;
const POPOVER_MARGIN_PX = 8;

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

interface StepRowRefs {
  row: HTMLDivElement;
  dot: HTMLSpanElement;
  label: HTMLSpanElement;
  dur: HTMLSpanElement;
}

interface PlanRowRefs {
  row: HTMLDivElement;
  dot: HTMLSpanElement;
  label: HTMLSpanElement;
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
  pctEl: HTMLSpanElement;
  barEl: HTMLDivElement;
  barFillEl: HTMLDivElement;
  planListEl: HTMLDivElement;
  toolsWrapEl: HTMLDivElement;
  listEl: HTMLDivElement;
  expandBtn: HTMLButtonElement;
  footerEl: HTMLDivElement;
  footerCountBtn: HTMLButtonElement;
  footerCountLabelEl: HTMLSpanElement;
  footerCountChevEl: SVGSVGElement;
  footerElapsedEl: HTMLSpanElement;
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

function createProgressDom(strings: ProgressStrings): ProgressDomRefs {
  const root = document.createElement('section');
  root.id = OVERVIEW_PROGRESS_ID;
  root.className = 'agt-op';
  root.setAttribute(OVERVIEW_SECTION_ATTR, 'progress');
  root.setAttribute('data-agt-i18n-ignore', 'true');
  root.setAttribute('aria-label', strings.sectionTitle);

  const headerBtn = document.createElement('button');
  headerBtn.type = 'button';
  headerBtn.className = 'agt-op-head';
  headerBtn.setAttribute('aria-expanded', 'true');

  const titleEl = document.createElement('span');
  titleEl.className = 'agt-op-title text-sm font-medium select-none';
  titleEl.textContent = strings.sectionTitle;

  const badgeEl = document.createElement('span');
  badgeEl.className = 'agt-op-badge';
  badgeEl.textContent = '0';

  const chevronNs = 'http://www.w3.org/2000/svg';
  const chevronEl = document.createElementNS(chevronNs, 'svg');
  chevronEl.setAttribute('class', 'agt-op-chevron');
  chevronEl.setAttribute('width', '16');
  chevronEl.setAttribute('height', '16');
  chevronEl.setAttribute('viewBox', '0 -960 960 960');
  chevronEl.setAttribute('fill', 'currentColor');
  chevronEl.setAttribute('aria-hidden', 'true');
  const chevronPath = document.createElementNS(chevronNs, 'path');
  chevronPath.setAttribute(
    'd',
    'M517.85-480l-184-184L376-706.15L602.15-480L376-253.85L333.85-296l184-184Z'
  );
  chevronEl.appendChild(chevronPath);

  const summaryEl = document.createElement('span');
  summaryEl.className = 'agt-op-summary';
  summaryEl.setAttribute('aria-hidden', 'true');

  const summaryDotEl = document.createElement('span');
  summaryDotEl.className = 'agt-op-summary-dot';
  summaryDotEl.hidden = true;

  const summaryTextEl = document.createElement('span');
  summaryTextEl.className = 'agt-op-summary-text';
  summaryEl.append(summaryDotEl, summaryTextEl);

  headerBtn.append(titleEl, badgeEl, chevronEl, summaryEl);

  const collapseEl = document.createElement('div');
  collapseEl.className = 'agt-op-collapse';
  collapseEl.setAttribute('aria-hidden', 'false');

  const collapseInner = document.createElement('div');
  collapseInner.className = 'agt-op-collapse-inner';

  const bodyEl = document.createElement('div');
  bodyEl.className = 'agt-op-body';

  const heroEl = document.createElement('div');
  heroEl.className = 'agt-op-hero';

  const iconEl = document.createElement('span');
  iconEl.className = 'agt-op-icon';
  iconEl.setAttribute('aria-hidden', 'true');
  iconEl.innerHTML = ICON_LAYERS_HTML;

  const heroMeta = document.createElement('div');
  heroMeta.className = 'agt-op-hero-meta';

  const statusTitleEl = document.createElement('div');
  statusTitleEl.className = 'agt-op-status-title';

  heroMeta.append(statusTitleEl);

  const pctEl = document.createElement('span');
  pctEl.className = 'agt-op-pct text-sm';
  pctEl.hidden = true;

  heroEl.append(iconEl, heroMeta, pctEl);

  const barEl = document.createElement('div');
  barEl.className = 'agt-op-bar';
  barEl.setAttribute('role', 'progressbar');
  barEl.setAttribute('aria-valuemin', '0');
  barEl.setAttribute('aria-valuemax', '100');
  barEl.setAttribute('aria-valuenow', '0');
  barEl.hidden = true;

  const barFillEl = document.createElement('div');
  barFillEl.className = 'agt-op-bar-fill';
  barFillEl.style.width = '0%';
  barEl.appendChild(barFillEl);

  const planListEl = document.createElement('div');
  planListEl.className = 'agt-op-plan-list';
  planListEl.hidden = true;

  const toolsWrapEl = document.createElement('div');
  toolsWrapEl.className = 'agt-op-tools-wrap';
  toolsWrapEl.setAttribute('data-open', 'true');

  const toolsInner = document.createElement('div');
  toolsInner.className = 'agt-op-tools-inner';

  const listEl = document.createElement('div');
  listEl.className = 'agt-op-list';

  const expandBtn = document.createElement('button');
  expandBtn.type = 'button';
  expandBtn.className = 'agt-op-expand text-sm';
  expandBtn.hidden = true;

  toolsInner.append(listEl, expandBtn);
  toolsWrapEl.appendChild(toolsInner);

  const footerEl = document.createElement('div');
  footerEl.className = 'agt-op-footer text-sm';

  const footerCountBtn = document.createElement('button');
  footerCountBtn.type = 'button';
  footerCountBtn.className = 'agt-op-footer-count';
  footerCountBtn.setAttribute('aria-expanded', 'false');

  const footerCountLabelEl = document.createElement('span');
  const footerCountChevEl = document.createElementNS(chevronNs, 'svg');
  footerCountChevEl.setAttribute('class', 'agt-op-footer-chev');
  footerCountChevEl.setAttribute('width', '13');
  footerCountChevEl.setAttribute('height', '13');
  footerCountChevEl.setAttribute('viewBox', '0 0 24 24');
  footerCountChevEl.setAttribute('fill', 'none');
  footerCountChevEl.setAttribute('stroke', 'currentColor');
  footerCountChevEl.setAttribute('stroke-width', '2');
  footerCountChevEl.setAttribute('stroke-linecap', 'round');
  footerCountChevEl.setAttribute('stroke-linejoin', 'round');
  footerCountChevEl.setAttribute('aria-hidden', 'true');
  const footerChevPoly = document.createElementNS(chevronNs, 'polyline');
  footerChevPoly.setAttribute('points', '9 18 15 12 9 6');
  footerCountChevEl.appendChild(footerChevPoly);

  footerCountBtn.append(footerCountLabelEl, footerCountChevEl);

  const footerElapsedEl = document.createElement('span');
  footerElapsedEl.className = 'agt-op-footer-elapsed';

  footerEl.append(footerCountBtn, footerElapsedEl);
  bodyEl.append(heroEl, barEl, planListEl, toolsWrapEl, footerEl);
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
    pctEl,
    barEl,
    barFillEl,
    planListEl,
    toolsWrapEl,
    listEl,
    expandBtn,
    footerEl,
    footerCountBtn,
    footerCountLabelEl,
    footerCountChevEl,
    footerElapsedEl,
  };
}

interface PopoverDomRefs {
  root: HTMLDivElement;
  dot: HTMLSpanElement;
  title: HTMLDivElement;
  dur: HTMLSpanElement;
  body: HTMLDivElement;
  foot: HTMLDivElement;
}

function createPopoverDom(): PopoverDomRefs {
  const root = document.createElement('div');
  root.id = OVERVIEW_PROGRESS_POPOVER_ID;
  root.className = 'agt-op-popover';
  root.setAttribute('role', 'tooltip');
  root.setAttribute('data-open', 'false');
  root.setAttribute('data-agt-i18n-ignore', 'true');

  const head = document.createElement('div');
  head.className = 'agt-op-pop-head';

  const headMain = document.createElement('div');
  headMain.className = 'agt-op-pop-head-main';

  const dot = document.createElement('span');
  dot.className = 'agt-op-pop-dot';
  dot.setAttribute('aria-hidden', 'true');

  const title = document.createElement('div');
  title.className = 'agt-op-pop-title';

  headMain.append(dot, title);

  const dur = document.createElement('span');
  dur.className = 'agt-op-pop-dur';

  head.append(headMain, dur);

  const body = document.createElement('div');
  body.className = 'agt-op-pop-body';

  const foot = document.createElement('div');
  foot.className = 'agt-op-pop-foot';

  root.append(head, body, foot);
  return { root, dot, title, dur, body, foot };
}

function createPathEl(filePath: string, inlineRange?: string): HTMLSpanElement {
  const wrap = document.createElement('span');
  wrap.className = 'agt-op-pop-path';
  const { dir, file } = splitCompactFilePath(filePath);
  if (dir) {
    const dirEl = document.createElement('span');
    dirEl.className = 'agt-op-pop-path-dir';
    dirEl.textContent = dir;
    wrap.appendChild(dirEl);
  }
  const fileEl = document.createElement('span');
  fileEl.className = 'agt-op-pop-path-file';
  fileEl.textContent = file || filePath;
  wrap.appendChild(fileEl);
  if (inlineRange) {
    const rangeEl = document.createElement('span');
    rangeEl.className = 'agt-op-pop-path-dir';
    rangeEl.textContent = `:${inlineRange}`;
    wrap.appendChild(rangeEl);
  }
  return wrap;
}

function createCommandLineEl(command: string): HTMLDivElement {
  const cmdEl = document.createElement('div');
  cmdEl.className = 'agt-op-pop-cmd';
  const promptEl = document.createElement('span');
  promptEl.className = 'agt-op-pop-cmd-prompt';
  promptEl.setAttribute('aria-hidden', 'true');
  promptEl.textContent = '$ ';
  const textEl = document.createElement('span');
  textEl.textContent = command;
  cmdEl.append(promptEl, textEl);
  return cmdEl;
}

function createCommandWashEl(command: string, outputLines: readonly string[]): HTMLDivElement {
  const wash = document.createElement('div');
  wash.className = 'agt-op-pop-wash agt-op-pop-cmd-wash';
  wash.setAttribute('data-tone', 'neutral');
  const cmdBox = document.createElement('div');
  cmdBox.className = 'agt-op-pop-cmd-box';
  cmdBox.appendChild(createCommandLineEl(command));
  wash.appendChild(cmdBox);

  if (outputLines.length > 0) {
    const out = document.createElement('div');
    out.className = 'agt-op-pop-out';
    for (let i = 0; i < outputLines.length; i += 1) {
      const lineEl = document.createElement('div');
      lineEl.className = 'agt-op-pop-out-line';
      lineEl.textContent = outputLines[i];
      out.appendChild(lineEl);
    }
    wash.appendChild(out);
  }
  return wash;
}

function fillStepPopoverDom(
  pop: PopoverDomRefs,
  item: ProgressStepItem,
  strings: ProgressStrings
): void {
  const p = item.popover;
  setAttrIfChanged(pop.root, 'data-state', item.state);
  setTextIfChanged(pop.title, item.label);

  const durText = formatProgressStepDuration(item.durationMs);
  setTextIfChanged(pop.dur, durText);
  pop.dur.hidden = !durText;

  const bodyNodes: HTMLElement[] = [];
  const hasDiff = (p.diffAdded ?? 0) > 0 || (p.diffRemoved ?? 0) > 0;

  if (item.state === 'error' && (p.errorMessage || p.errorCode)) {
    const errWash = document.createElement('div');
    errWash.className = 'agt-op-pop-wash';
    errWash.setAttribute('data-tone', 'error');
    const errText = document.createElement('div');
    errText.className = 'agt-op-pop-err-text';
    if (p.errorCode) {
      const codeEl = document.createElement('span');
      codeEl.className = 'agt-op-pop-err-code';
      codeEl.textContent = p.errorCode;
      errText.appendChild(codeEl);
    }
    if (p.errorMessage) {
      const msgEl = document.createElement('span');
      msgEl.className = 'agt-op-pop-err-msg';
      msgEl.textContent = p.errorMessage;
      errText.appendChild(msgEl);
    }
    errWash.appendChild(errText);
    bodyNodes.push(errWash);

    if (p.filePath) {
      const subPath = document.createElement('div');
      subPath.className = 'agt-op-pop-subpath';
      subPath.appendChild(createPathEl(p.filePath, p.lineRange || undefined));
      bodyNodes.push(subPath);
    } else if (p.command) {
      bodyNodes.push(createCommandWashEl(p.command, p.outputLines));
    }
  } else if (item.state === 'waiting' && (p.command || p.note)) {
    const warnWash = document.createElement('div');
    warnWash.className = 'agt-op-pop-wash agt-op-pop-warn-wash';
    warnWash.setAttribute('data-tone', 'waiting');
    if (p.command) {
      warnWash.appendChild(createCommandLineEl(p.command));
    }
    if (p.note) {
      const noteEl = document.createElement('div');
      noteEl.className = 'agt-op-pop-note';
      noteEl.textContent = p.note;
      warnWash.appendChild(noteEl);
    }
    bodyNodes.push(warnWash);
  } else if (p.command) {
    bodyNodes.push(createCommandWashEl(p.command, p.outputLines));
  } else if (p.filePath && hasDiff) {
    const fileWash = document.createElement('div');
    fileWash.className = 'agt-op-pop-wash agt-op-pop-file-row';
    fileWash.setAttribute('data-tone', 'neutral');
    const pathBox = document.createElement('div');
    pathBox.className = 'agt-op-pop-file-main';
    pathBox.appendChild(createPathEl(p.filePath, p.lineRange || undefined));

    const diffEl = document.createElement('span');
    diffEl.className = 'agt-op-pop-diff';
    if ((p.diffAdded ?? 0) > 0) {
      const addEl = document.createElement('span');
      addEl.className = 'agt-op-pop-diff-add';
      addEl.textContent = `+${p.diffAdded}`;
      diffEl.appendChild(addEl);
    }
    if ((p.diffRemoved ?? 0) > 0) {
      const delEl = document.createElement('span');
      delEl.className = 'agt-op-pop-diff-del';
      delEl.textContent = `−${p.diffRemoved}`;
      diffEl.appendChild(delEl);
    }
    fileWash.append(pathBox, diffEl);
    bodyNodes.push(fileWash);
  } else if (p.filePath) {
    const fileWash = document.createElement('div');
    fileWash.className = 'agt-op-pop-wash agt-op-pop-file-row';
    fileWash.setAttribute('data-tone', 'neutral');
    const pathBox = document.createElement('div');
    pathBox.className = 'agt-op-pop-file-main';
    pathBox.appendChild(createPathEl(p.filePath));
    fileWash.appendChild(pathBox);
    if (p.lineRange) {
      const rangeEl = document.createElement('span');
      rangeEl.className = 'agt-op-pop-range';
      rangeEl.textContent = `L${p.lineRange}`;
      fileWash.appendChild(rangeEl);
    }
    bodyNodes.push(fileWash);
  } else if (p.note) {
    const noteWash = document.createElement('div');
    noteWash.className = 'agt-op-pop-wash';
    noteWash.setAttribute('data-tone', 'neutral');
    const noteEl = document.createElement('div');
    noteEl.className = 'agt-op-pop-note';
    noteEl.textContent = p.note;
    noteWash.appendChild(noteEl);
    bodyNodes.push(noteWash);
  }

  pop.body.replaceChildren(...bodyNodes);
  pop.body.hidden = bodyNodes.length === 0;

  const leftParts: HTMLElement[] = [];
  if (item.state === 'error') {
    const el = document.createElement('span');
    el.className = 'agt-op-pop-state';
    el.setAttribute('data-tone', 'error');
    el.textContent = strings.stepStateError;
    leftParts.push(el);
  } else if (item.state === 'waiting') {
    const el = document.createElement('span');
    el.className = 'agt-op-pop-state';
    el.setAttribute('data-tone', 'waiting');
    el.textContent = strings.stepStateWaiting;
    leftParts.push(el);
  } else if (item.state === 'running') {
    const el = document.createElement('span');
    el.className = 'agt-op-pop-state';
    el.setAttribute('data-tone', 'running');
    el.textContent = strings.stepStateRunning;
    leftParts.push(el);
  }

  if (p.toolName) {
    const el = document.createElement('span');
    el.className = 'agt-op-pop-tool';
    el.textContent = p.toolName;
    leftParts.push(el);
  }
  if (p.cwd) {
    const el = document.createElement('span');
    el.className = 'agt-op-pop-cwd';
    el.textContent = p.cwd;
    leftParts.push(el);
  }
  if (p.exitCode !== null && p.exitCode !== 0) {
    const el = document.createElement('span');
    el.className = 'agt-op-pop-exit';
    el.setAttribute('data-tone', 'error');
    el.textContent = `exit ${p.exitCode}`;
    leftParts.push(el);
  }

  const timeText = formatProgressClockTime(p.startedAtMs);
  const footNodes: HTMLElement[] = [];
  if (leftParts.length > 0) {
    const leftWrap = document.createElement('span');
    leftWrap.className = 'agt-op-pop-foot-left';
    for (let i = 0; i < leftParts.length; i += 1) {
      if (i > 0) {
        const sep = document.createElement('span');
        sep.className = 'agt-op-pop-sep';
        sep.setAttribute('aria-hidden', 'true');
        sep.textContent = '·';
        leftWrap.appendChild(sep);
      }
      leftWrap.appendChild(leftParts[i]);
    }
    footNodes.push(leftWrap);
  }
  if (timeText) {
    const timeEl = document.createElement('span');
    timeEl.className = 'agt-op-pop-time';
    timeEl.textContent = timeText;
    footNodes.push(timeEl);
  }

  pop.foot.replaceChildren(...footNodes);
  pop.foot.hidden = footNodes.length === 0;
}

function createStepRow(): StepRowRefs {
  const row = document.createElement('div');
  row.className = 'agt-op-step';

  const dot = document.createElement('span');
  dot.className = 'agt-op-step-dot';
  dot.setAttribute('aria-hidden', 'true');

  const label = document.createElement('span');
  label.className = 'agt-op-step-label text-compact';

  const dur = document.createElement('span');
  dur.className = 'agt-op-step-dur text-sm';

  row.append(dot, label, dur);
  return { row, dot, label, dur };
}

function createPlanRow(): PlanRowRefs {
  const row = document.createElement('div');
  row.className = 'agt-op-plan-step';

  const dot = document.createElement('span');
  dot.className = 'agt-op-plan-dot';
  dot.setAttribute('aria-hidden', 'true');

  const label = document.createElement('span');
  label.className = 'agt-op-plan-label text-compact';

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
    subBucket && typeof subBucket === 'object' && Object.keys(subBucket as Record<string, unknown>).length > 0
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
    const text = `${strings.waitingTitle} · ${snapshot.subtitle}`;
    return { text, tooltip: text };
  }
  if (snapshot.phase === 'error' && snapshot.subtitle) {
    const text = `${snapshot.statusTitle} · ${snapshot.subtitle}`;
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
    text: snapshot.elapsedMs > 0 ? `${strings.doneTitle} · ${clock}` : strings.doneTitle,
  };
}

/**
 * Mounts the live Task Progress section at the bottom of Antigravity's native Overview panel.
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
  let pctRafId: number | null = null;
  let scrollRafId: number | null = null;
  let scrollAnimSeq = 0;
  let programmaticScrollTop: number | null = null;
  let isSyncingDom = false;

  let collapsed = false;
  let expandedAll = false;
  let toolsDrawerOpen = false;
  let pinnedToBottom = true;
  let hasRenderedSteps = false;
  let pendingExpandToggle = false;
  let lastStepCount = 0;
  let lastTailStepId = '';
  let lastActiveState = false;
  let hasPlanMode = false;
  let displayedPct: number | null = null;
  let targetPct: number | null = null;

  const locale = resolveUiLocale(config);
  const strings = getProgressStrings(locale);
  const rowPool = new Map<string, StepRowRefs>();
  const rowAnimations = new WeakMap<HTMLElement, Animation>();
  const planRowPool = new Map<string, PlanRowRefs>();
  const visibleStepById = new Map<string, ProgressStepItem>();
  const dom = createProgressDom(strings);
  const popoverDom = createPopoverDom();
  const resolveTranslator = (): TextTranslator | null => {
    if (locale !== 'zh') return null;
    const explicit = opts.getTranslator?.();
    if (explicit) return explicit;
    const shell = (globalThis as { __AGT_SHELL__?: RuntimeShellApi }).__AGT_SHELL__;
    return shell?.getI18nTranslator?.() ?? null;
  };

  type TimerHandle = number | ReturnType<typeof globalThis.setTimeout>;
  let hoveredStepId: string | null = null;
  let popoverOpen = false;
  let hoverOpenTimer: TimerHandle | null = null;
  let hoverCloseTimer: TimerHandle | null = null;

  const scheduleTimeout = (fn: () => void, ms: number): TimerHandle =>
    typeof window.setTimeout === 'function' ? window.setTimeout(fn, ms) : globalThis.setTimeout(fn, ms);

  const cancelTimeout = (id: TimerHandle) => {
    if (typeof window.clearTimeout === 'function') {
      window.clearTimeout(id as number);
    } else {
      globalThis.clearTimeout(id as ReturnType<typeof globalThis.setTimeout>);
    }
  };

  const clearHoverTimers = () => {
    if (hoverOpenTimer !== null) {
      cancelTimeout(hoverOpenTimer);
      hoverOpenTimer = null;
    }
    if (hoverCloseTimer !== null) {
      cancelTimeout(hoverCloseTimer);
      hoverCloseTimer = null;
    }
  };

  const hidePopover = (removeFromDom = false) => {
    clearHoverTimers();
    hoveredStepId = null;
    popoverOpen = false;
    setAttrIfChanged(popoverDom.root, 'data-open', 'false');
    if (removeFromDom && popoverDom.root.parentElement) {
      isSyncingDom = true;
      try {
        popoverDom.root.remove();
      } finally {
        isSyncingDom = false;
      }
    }
  };

  const positionPopover = (rowEl: HTMLElement) => {
    if (typeof rowEl.getBoundingClientRect !== 'function') return;
    const rowRect = rowEl.getBoundingClientRect();
    const panelRect =
      currentPanel && typeof currentPanel.getBoundingClientRect === 'function'
        ? currentPanel.getBoundingClientRect()
        : null;
    const popRect =
      typeof popoverDom.root.getBoundingClientRect === 'function'
        ? popoverDom.root.getBoundingClientRect()
        : { width: 304, height: 112 };

    const popW = popRect.width || 304;
    const popH = popRect.height || 112;
    const vw = typeof window.innerWidth === 'number' && window.innerWidth > 0 ? window.innerWidth : 1280;
    const vh = typeof window.innerHeight === 'number' && window.innerHeight > 0 ? window.innerHeight : 800;

    const anchorLeft = panelRect && panelRect.width > 0 ? Math.min(rowRect.left, panelRect.left) : rowRect.left;
    const anchorRight = panelRect && panelRect.width > 0 ? Math.max(rowRect.right, panelRect.right) : rowRect.right;

    let left = anchorLeft - popW - POPOVER_GAP_PX;
    let top = rowRect.top - 8;
    let side: 'left' | 'right' | 'top' = 'left';

    if (left < POPOVER_MARGIN_PX) {
      const rightCandidate = anchorRight + POPOVER_GAP_PX;
      if (rightCandidate + popW <= vw - POPOVER_MARGIN_PX) {
        left = rightCandidate;
        side = 'right';
      } else {
        left = Math.max(POPOVER_MARGIN_PX, Math.min(rowRect.left, vw - popW - POPOVER_MARGIN_PX));
        const aboveTop = rowRect.top - popH - 6;
        top = aboveTop >= POPOVER_MARGIN_PX ? aboveTop : rowRect.bottom + 6;
        side = 'top';
      }
    }

    top = Math.max(POPOVER_MARGIN_PX, Math.min(top, vh - popH - POPOVER_MARGIN_PX));
    setAttrIfChanged(popoverDom.root, 'data-side', side);
    popoverDom.root.style.left = `${Math.round(left)}px`;
    popoverDom.root.style.top = `${Math.round(top)}px`;
  };

  const showPopoverForStep = (stepId: string, rowEl: HTMLElement) => {
    if (isStale() || !enabled || collapsed) return;
    const item = visibleStepById.get(stepId);
    if (!item || rowEl.parentElement !== dom.listEl) {
      hidePopover(false);
      return;
    }

    if (!popoverDom.root.parentElement && document.body) {
      isSyncingDom = true;
      try {
        document.body.appendChild(popoverDom.root);
      } finally {
        isSyncingDom = false;
      }
    }

    fillStepPopoverDom(popoverDom, item, strings);
    hoveredStepId = stepId;
    popoverOpen = true;
    positionPopover(rowEl);
    setAttrIfChanged(popoverDom.root, 'data-open', 'true');
  };

  const findStepRow = (node: unknown): HTMLElement | null => {
    let cur = node as { parentElement?: unknown; getAttribute?: (k: string) => string | null } | null;
    while (cur && cur !== (dom.listEl as unknown)) {
      if (typeof cur.getAttribute === 'function' && cur.getAttribute('data-step-id')) {
        return cur as unknown as HTMLElement;
      }
      cur = (cur.parentElement ?? null) as typeof cur;
    }
    return null;
  };

  const onListMouseOver = (e: Event) => {
    if (isStale() || !enabled || collapsed) return;
    const row = findStepRow((e as MouseEvent)?.target);
    const stepId = row?.getAttribute('data-step-id') ?? null;
    if (!row || !stepId) return;

    if (hoverCloseTimer !== null) {
      cancelTimeout(hoverCloseTimer);
      hoverCloseTimer = null;
    }
    if (popoverOpen && hoveredStepId === stepId) return;

    if (hoverOpenTimer !== null) {
      cancelTimeout(hoverOpenTimer);
      hoverOpenTimer = null;
    }

    if (popoverOpen) {
      showPopoverForStep(stepId, row);
      return;
    }

    hoverOpenTimer = scheduleTimeout(() => {
      hoverOpenTimer = null;
      showPopoverForStep(stepId, row);
    }, HOVER_OPEN_DELAY_MS);
  };

  const onListMouseOut = (e: Event) => {
    const related = (e as MouseEvent)?.relatedTarget;
    if (related && findStepRow(related)) return;

    if (hoverOpenTimer !== null) {
      cancelTimeout(hoverOpenTimer);
      hoverOpenTimer = null;
    }
    if (!popoverOpen) return;

    if (hoverCloseTimer !== null) {
      cancelTimeout(hoverCloseTimer);
    }
    hoverCloseTimer = scheduleTimeout(() => {
      hoverCloseTimer = null;
      hidePopover(false);
    }, HOVER_CLOSE_DELAY_MS);
  };

  const onWindowDismissPopover = () => {
    if (popoverOpen || hoverOpenTimer !== null) {
      hidePopover(false);
    }
  };

  const isStale = (): boolean =>
    disposed || (opts.generation !== undefined && globalThis.__AGT_GEN__ !== opts.generation);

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
    if (pctRafId !== null) {
      window.cancelAnimationFrame(pctRafId);
      pctRafId = null;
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

  const PROVIDER_SYNC_MIN_INTERVAL_MS = 120;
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

  const updateAnimatedPct = (nextPct: number) => {
    if (targetPct === nextPct && displayedPct === nextPct) return;
    targetPct = nextPct;

    if (
      displayedPct === null ||
      prefersReducedMotion() ||
      typeof performance === 'undefined' ||
      typeof performance.now !== 'function'
    ) {
      displayedPct = nextPct;
      setTextIfChanged(dom.pctEl, `${nextPct}%`);
      return;
    }

    if (pctRafId !== null) {
      window.cancelAnimationFrame(pctRafId);
      pctRafId = null;
    }

    const startVal = displayedPct;
    const diff = nextPct - startVal;
    if (diff === 0) {
      setTextIfChanged(dom.pctEl, `${nextPct}%`);
      return;
    }

    const startTime = performance.now();
    let syncGuard = 0;
    const step = () => {
      pctRafId = null;
      if (isStale() || targetPct !== nextPct) return;
      const elapsed = performance.now() - startTime;
      syncGuard += 1;
      // Guard against synchronous test rAF stubs where elapsed stays ~0ms.
      const progress = elapsed <= 0 && syncGuard >= 2 ? 1 : Math.min(1, elapsed / PCT_ANIM_MS);
      const eased = 1 - Math.pow(1 - progress, 3);
      displayedPct = Math.round(startVal + diff * eased);
      setTextIfChanged(dom.pctEl, `${displayedPct}%`);
      if (progress < 1) {
        pctRafId = window.requestAnimationFrame(step);
      } else {
        displayedPct = nextPct;
        setTextIfChanged(dom.pctEl, `${nextPct}%`);
      }
    };
    pctRafId = window.requestAnimationFrame(step);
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
    hidePopover(false);
    cancelScrollRaf();
    programmaticScrollTop = null;
    hasRenderedSteps = false;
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

  const syncListScrollFade = () => {
    const el = dom.listEl;
    const scrollHeight = el.scrollHeight || 0;
    const clientHeight = el.clientHeight || 0;
    const scrollTop = el.scrollTop || 0;
    const overflow = scrollHeight - clientHeight > 2;
    const hasTop = overflow && scrollTop > 2;
    const hasBottom = overflow && scrollHeight - scrollTop - clientHeight > 2;
    setAttrIfChanged(el, 'data-fade-top', hasTop ? 'true' : 'false');
    setAttrIfChanged(el, 'data-fade-bottom', hasBottom ? 'true' : 'false');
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
      syncListScrollFade();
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
      syncListScrollFade();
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

  const onUserScrollIntent = () => {
    hidePopover(false);
    cancelScrollRaf();
    programmaticScrollTop = null;
  };

  const onListScroll = () => {
    if (popoverOpen || hoverOpenTimer !== null) {
      hidePopover(false);
    }
    if (scrollRafId !== null) {
      syncListScrollFade();
      return;
    }
    const el = dom.listEl;
    if (
      programmaticScrollTop !== null &&
      Math.abs((el.scrollTop || 0) - programmaticScrollTop) <= 2
    ) {
      programmaticScrollTop = null;
      syncListScrollFade();
      return;
    }
    programmaticScrollTop = null;
    const gapToBottom = (el.scrollHeight || 0) - (el.scrollTop || 0) - (el.clientHeight || 0);
    pinnedToBottom = gapToBottom <= 16;
    syncListScrollFade();
  };

  const onListTransitionEnd = (e: Event) => {
    if ((e as TransitionEvent)?.propertyName !== 'max-height') return;
    if (pinnedToBottom && scrollRafId === null) {
      scrollListToBottom(false);
    } else {
      syncListScrollFade();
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

  const renderStepList = (steps: readonly ProgressStepItem[]): boolean => {
    const hiddenCount = Math.max(0, steps.length - MAX_COLLAPSED_STEPS);
    const visibleSteps =
      expandedAll || hiddenCount === 0
        ? steps
        : steps.slice(steps.length - MAX_COLLAPSED_STEPS);

    const tailStepId = visibleSteps.length > 0 ? visibleSteps[visibleSteps.length - 1].id : '';
    const stepsGrew = steps.length !== lastStepCount || tailStepId !== lastTailStepId;
    lastStepCount = steps.length;
    lastTailStepId = tailStepId;

    const canMeasureFlip =
      stepsGrew &&
      hasRenderedSteps &&
      !pendingExpandToggle &&
      !prefersReducedMotion() &&
      Boolean(dom.root.parentElement);

    const prevIds = new Set<string>();
    const prevTops = new Map<string, number>();
    if (canMeasureFlip) {
      for (const [id, refs] of rowPool) {
        if (refs.row.parentElement === dom.listEl) {
          prevIds.add(id);
          if (typeof refs.row.getBoundingClientRect === 'function') {
            prevTops.set(id, refs.row.getBoundingClientRect().top);
          }
        }
      }
    }

    const activeIds = new Set<string>();
    const orderedNodes: HTMLElement[] = [];
    visibleStepById.clear();

    for (let i = 0; i < visibleSteps.length; i += 1) {
      const item = visibleSteps[i];
      activeIds.add(item.id);
      visibleStepById.set(item.id, item);
      let refs = rowPool.get(item.id);
      if (!refs) {
        refs = createStepRow();
        rowPool.set(item.id, refs);
      }
      setAttrIfChanged(refs.row, 'data-step-id', item.id);
      setAttrIfChanged(refs.row, 'data-state', item.state);
      setTextIfChanged(refs.label, item.label);
      if (refs.row.title) {
        refs.row.title = '';
      }
      setTextIfChanged(refs.dur, formatProgressStepDuration(item.durationMs));
      orderedNodes.push(refs.row);
    }

    for (const [id, refs] of rowPool) {
      if (!activeIds.has(id)) {
        rowAnimations.get(refs.row)?.cancel();
        rowAnimations.delete(refs.row);
        refs.row.remove();
        rowPool.delete(id);
      }
    }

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
      // Phase 1: cancel existing animations so post-layout rects are measured cleanly.
      for (let i = 0; i < orderedNodes.length; i += 1) {
        const row = orderedNodes[i];
        if (!row) continue;
        rowAnimations.get(row)?.cancel();
        rowAnimations.delete(row);
      }
      // Phase 2 (pure reads): collect all post-layout tops before creating any animations.
      const pendingAnims: Array<{ row: HTMLElement; deltaY: number | null }> = [];
      for (let i = 0; i < visibleSteps.length; i += 1) {
        const item = visibleSteps[i];
        const row = orderedNodes[i];
        if (!row || typeof row.animate !== 'function') continue;
        const prevTop = prevTops.get(item.id);
        if (prevTop !== undefined && typeof row.getBoundingClientRect === 'function') {
          const deltaY = prevTop - row.getBoundingClientRect().top;
          if (Math.abs(deltaY) >= 1 && Math.abs(deltaY) <= 180) {
            pendingAnims.push({ row, deltaY });
          }
        } else if (!prevIds.has(item.id)) {
          pendingAnims.push({ row, deltaY: null });
        }
      }
      // Phase 3 (pure writes): trigger FLIP animations without triggering interleaved reflows.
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
                  { opacity: 0, transform: 'translateY(10px)' },
                  { opacity: 1, transform: 'translateY(0)' },
                ],
                { duration: LIST_ANIM_MS, easing: LIST_ANIM_EASING }
              );
        rowAnimations.set(row, anim);
      }
    }

    hasRenderedSteps = true;

    if (hiddenCount > 0) {
      if (dom.expandBtn.hidden) dom.expandBtn.hidden = false;
      setTextIfChanged(
        dom.expandBtn,
        expandedAll ? strings.collapseSteps : strings.expandAllSteps(steps.length)
      );
    } else if (!dom.expandBtn.hidden) {
      dom.expandBtn.hidden = true;
    }

    if (popoverOpen && hoveredStepId) {
      const liveItem = visibleStepById.get(hoveredStepId);
      const liveRow = rowPool.get(hoveredStepId)?.row;
      if (liveItem && liveRow && liveRow.parentElement === dom.listEl) {
        fillStepPopoverDom(popoverDom, liveItem, strings);
        positionPopover(liveRow);
      } else {
        hidePopover(false);
      }
    }

    return stepsGrew;
  };

  const applySnapshotToDom = (snapshot: TurnProgressSnapshot) => {
    if (!currentPanel || !currentScrollContainer) return;

    const wasConnected = Boolean(dom.root.parentElement);
    const plan = snapshot.plan;
    const isPlanMode = Boolean(plan && plan.totalCount > 0);
    hasPlanMode = isPlanMode;
    let stepsGrew = false;

    isSyncingDom = true;
    try {
      setAttrIfChanged(dom.root, 'data-phase', snapshot.phase);
      setAttrIfChanged(dom.root, 'data-mode', isPlanMode ? 'plan' : 'tools');
      setAttrIfChanged(dom.root, 'data-collapsed', collapsed ? 'true' : 'false');
      setAttrIfChanged(dom.root, 'data-expanded', expandedAll ? 'true' : 'false');
      setAttrIfChanged(dom.headerBtn, 'aria-expanded', collapsed ? 'false' : 'true');
      setAttrIfChanged(dom.collapseEl, 'aria-hidden', collapsed ? 'true' : 'false');
      setAttrIfChanged(dom.iconEl, 'data-phase', snapshot.phase);

      const badgeText =
        isPlanMode && plan ? `${plan.completedCount}/${plan.totalCount}` : String(snapshot.toolCount);
      setTextIfChanged(dom.badgeEl, badgeText);

      const summary = formatCollapsedSummary(snapshot, strings);
      if (dom.summaryDotEl.hidden !== !summary.showDot) {
        dom.summaryDotEl.hidden = !summary.showDot;
      }
      setAttrIfChanged(dom.summaryDotEl, 'data-kind', summary.dotKind);
      setTextIfChanged(dom.summaryTextEl, summary.text);

      if (!collapsed) {
        const heroLine = formatHeroSingleLine(snapshot, strings);
        setTextIfChanged(dom.statusTitleEl, heroLine.text);
        if (dom.statusTitleEl.title !== heroLine.tooltip) {
          dom.statusTitleEl.title = heroLine.tooltip;
        }

        if (isPlanMode && plan) {
          if (dom.pctEl.hidden) dom.pctEl.hidden = false;
          if (dom.barEl.hidden) dom.barEl.hidden = false;
          if (dom.planListEl.hidden) dom.planListEl.hidden = false;
          updateAnimatedPct(plan.pct);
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
        } else {
          if (!dom.pctEl.hidden) dom.pctEl.hidden = true;
          if (!dom.barEl.hidden) dom.barEl.hidden = true;
          if (!dom.planListEl.hidden) dom.planListEl.hidden = true;
          displayedPct = null;
          targetPct = null;
        }

        const hasToolSteps = snapshot.toolCount > 0;
        const toolsOpen = (!isPlanMode && hasToolSteps) || (isPlanMode && toolsDrawerOpen && hasToolSteps);
        if (dom.toolsWrapEl.hidden !== !hasToolSteps) {
          dom.toolsWrapEl.hidden = !hasToolSteps;
        }
        setAttrIfChanged(dom.toolsWrapEl, 'data-open', toolsOpen ? 'true' : 'false');
        setAttrIfChanged(dom.toolsWrapEl, 'aria-hidden', toolsOpen ? 'false' : 'true');

        if (toolsOpen || !isPlanMode) {
          stepsGrew = renderStepList(snapshot.steps);
        }

        const canToggleTools = isPlanMode && snapshot.toolCount > 0;
        setAttrIfChanged(dom.footerCountBtn, 'data-interactive', canToggleTools ? 'true' : 'false');
        setAttrIfChanged(dom.footerCountBtn, 'aria-expanded', canToggleTools && toolsDrawerOpen ? 'true' : 'false');
        dom.footerCountBtn.disabled = !canToggleTools;
        if (dom.footerCountChevEl.style.display !== (canToggleTools ? '' : 'none')) {
          dom.footerCountChevEl.style.display = canToggleTools ? '' : 'none';
        }

        const countText = strings.footerTools(snapshot.toolCount, snapshot.failedCount);
        setTextIfChanged(dom.footerCountLabelEl, countText);
        setTextIfChanged(
          dom.footerElapsedEl,
          strings.footerElapsed(formatProgressTurnClock(snapshot.elapsedMs))
        );
      }
    } finally {
      scrollObserver?.takeRecords();
      isSyncingDom = false;
    }

    attachRootToContainer(currentPanel, currentScrollContainer);
    if (!collapsed) {
      const shouldSnap = !wasConnected || pendingExpandToggle;
      pendingExpandToggle = false;
      if (pinnedToBottom) {
        if (shouldSnap) {
          scrollListToBottom(false);
        } else if (stepsGrew) {
          scrollListToBottom(true);
        } else if (scrollRafId === null) {
          const maxScroll = Math.max(
            0,
            (dom.listEl.scrollHeight || 0) - (dom.listEl.clientHeight || 0)
          );
          if (maxScroll > 0 && Math.abs((dom.listEl.scrollTop || 0) - maxScroll) > 1) {
            scrollListToBottom(false);
          }
        }
      }
      syncListScrollFade();
    } else {
      pendingExpandToggle = false;
    }
    syncTickLifecycle(snapshot.isActive);
  };

  let lastExtractedRawState: unknown = Symbol('uninitialized');
  let lastExtractedLiveSig = '';
  let lastExtractedAtMs = 0;
  let lastExtractedSnapshot: TurnProgressSnapshot | null = null;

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

    // Fast path strictly for 1s active clock ticks when provider state & live summary have not changed:
    // update footer elapsed text in place without re-extracting steps or touching layout/scroll metrics.
    if (
      isClockTick &&
      rawState === lastExtractedRawState &&
      liveSig === lastExtractedLiveSig &&
      lastExtractedSnapshot &&
      lastExtractedSnapshot.isActive &&
      hasPlanMode &&
      !toolsDrawerOpen &&
      !collapsed &&
      !popoverOpen &&
      dom.root.parentElement === currentScrollContainer
    ) {
      const elapsedMs = lastExtractedSnapshot.elapsedMs + Math.max(0, nowMs - lastExtractedAtMs);
      setTextIfChanged(dom.footerElapsedEl, strings.footerElapsed(formatProgressTurnClock(elapsedMs)));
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

    applySnapshotToDom(snapshot);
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
      hidePopover(false);
      currentConversationId = cid;
      expandedAll = false;
      toolsDrawerOpen = false;
      pinnedToBottom = true;
      hasRenderedSteps = false;
      pendingExpandToggle = false;
      cancelScrollRaf();
      programmaticScrollTop = null;
      lastStepCount = 0;
      lastTailStepId = '';
      lastExtractedRawState = Symbol('uninitialized');
      lastExtractedLiveSig = '';
      lastExtractedAtMs = 0;
      lastExtractedSnapshot = null;
      displayedPct = null;
      targetPct = null;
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
    hidePopover(false);
    collapsed = !collapsed;
    if (!collapsed) pendingExpandToggle = true;
    renderCurrentSnapshot();
  };

  const onFooterCountClick = () => {
    if (!hasPlanMode) return;
    hidePopover(false);
    toolsDrawerOpen = !toolsDrawerOpen;
    if (toolsDrawerOpen) pendingExpandToggle = true;
    renderCurrentSnapshot();
  };

  const onExpandClick = () => {
    hidePopover(false);
    expandedAll = !expandedAll;
    pinnedToBottom = true;
    pendingExpandToggle = true;
    renderCurrentSnapshot();
  };

  const onVisibilityChange = () => {
    if (isStale()) {
      dispose();
      return;
    }
    if (document.hidden) {
      hidePopover(false);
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
  dom.listEl.addEventListener('scroll', onListScroll, { passive: true });
  dom.listEl.addEventListener('wheel', onUserScrollIntent, { passive: true });
  dom.listEl.addEventListener('touchstart', onUserScrollIntent, { passive: true });
  dom.listEl.addEventListener('pointerdown', onUserScrollIntent, { passive: true });
  dom.listEl.addEventListener('mouseover', onListMouseOver);
  dom.listEl.addEventListener('mouseout', onListMouseOut);
  dom.listEl.addEventListener('transitionend', onListTransitionEnd);
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('popstate', onPopState);
  window.addEventListener('resize', onWindowDismissPopover);
  window.addEventListener('blur', onWindowDismissPopover);

  const staleExisting = document.getElementById(OVERVIEW_PROGRESS_ID);
  if (staleExisting && staleExisting !== dom.root) {
    staleExisting.remove();
  }
  const stalePopover = document.getElementById(OVERVIEW_PROGRESS_POPOVER_ID);
  if (stalePopover && stalePopover !== popoverDom.root) {
    stalePopover.remove();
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
            `#${OVERVIEW_PROGRESS_ID}, #${OVERVIEW_PROGRESS_POPOVER_ID}, [data-testid="conversation-list-sidebar"]`
          )
        ) {
          continue;
        }
        let onlySelf = m.addedNodes.length + m.removedNodes.length > 0;
        for (let j = 0; onlySelf && j < m.addedNodes.length; j += 1) {
          const n = m.addedNodes[j];
          if (!(n instanceof Element) || (n.id !== OVERVIEW_PROGRESS_ID && n.id !== OVERVIEW_PROGRESS_POPOVER_ID)) {
            onlySelf = false;
          }
        }
        for (let j = 0; onlySelf && j < m.removedNodes.length; j += 1) {
          const n = m.removedNodes[j];
          if (!(n instanceof Element) || (n.id !== OVERVIEW_PROGRESS_ID && n.id !== OVERVIEW_PROGRESS_POPOVER_ID)) {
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
    hidePopover(removeDom);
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
    const stalePop = document.getElementById(OVERVIEW_PROGRESS_POPOVER_ID);
    if (stalePop && stalePop !== popoverDom.root) {
      stalePop.remove();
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
    dom.listEl.removeEventListener('scroll', onListScroll);
    dom.listEl.removeEventListener('wheel', onUserScrollIntent);
    dom.listEl.removeEventListener('touchstart', onUserScrollIntent);
    dom.listEl.removeEventListener('pointerdown', onUserScrollIntent);
    dom.listEl.removeEventListener('mouseover', onListMouseOver);
    dom.listEl.removeEventListener('mouseout', onListMouseOut);
    dom.listEl.removeEventListener('transitionend', onListTransitionEnd);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('popstate', onPopState);
    window.removeEventListener('resize', onWindowDismissPopover);
    window.removeEventListener('blur', onWindowDismissPopover);
    visibleStepById.clear();
    rowPool.clear();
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
