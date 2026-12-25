import {
  detectCompactedSinceLastCall,
  parseContextSnapshot,
  parseSessionPerfSnapshot,
  type ContextSnapshot,
} from '../../shared/features/context.ts';
import {
  detectRendererPlatform,
  parseLocalFileUri,
  type HostPlatform,
  type ParsedLocalFile,
} from '../../shared/features/file-menu.ts';
import type { UiLocale } from '../../shared/features/i18n.ts';
import { getContextSummaryHookRemainingMs } from '../../shared/features/progress.ts';
import { cleanModelLabel } from '../../shared/features/quota.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PATH_UUID_RE = /\/c\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

export const SELECTORS = {
  permissionsTrigger: '[data-testid="permissions-selector-trigger"]',
  composerBox: '[data-testid="agent-input-box"]',
  composerSurface: '.surface-composer',
  composerFooter: '.agy-composer-footer',
  conversationView: '[data-testid="conversation-view"]',
  modelTrigger: '[data-testid="model-selector-trigger"]',
  sidebarList: '[data-testid="conversation-list-sidebar"]',
  sidebarRow: '[data-testid="conversation-row-sidebar"]',
  sidebarRowStatus: '.agy-row-status',
  sidebarSpinner: '[data-testid="status-loading-spinner"]',
  sidebarUnreadDot: '[data-testid="status-unread-dot"]',
  sidebarIdleTime: '[data-screenshot-volatile="true"]',
  overviewPanelHost: '[data-testid="overview-panel-host"]',
  overviewCustomizeTrigger: '[data-testid="overview-panel-customize-trigger"]',
  hoverCardPopup: '[data-hover-card-popup]',
  composerEditors: [
    '[role="combobox"][contenteditable="true"]',
    '[aria-label="Message input"]',
    '[aria-label="消息输入框"]',
    '[contenteditable="true"]',
    'textarea',
  ],
  sendButtons: [
    '[data-testid="send-button"]',
    'button[aria-label*="Send" i]',
    'button[aria-label*="发送"]',
  ],
  cancelButtons: [
    '[data-testid="input-cancel-button"]',
    'button[aria-label^="Cancel"]',
    'button[aria-label*="Stop generating" i]',
    'button[aria-label^="取消"]',
    'button[aria-label*="停止生成"]',
  ],
  agentLoading: '[data-testid="agent-loading"]',
  overviewPanel: '[data-testid="overview-panel"]',
} as const;

const ACTIVE_STEP_STATUSES = new Set<unknown>([
  1,
  2,
  8,
  9,
  'PENDING',
  'RUNNING',
  'GENERATING',
  'WAITING',
]);
const COMPACTING_LOADING_RE = /^(?:compacting|正在压缩|压缩中)/i;

export interface AgentStateProvider {
  getState(): Record<string, unknown> | null | undefined;
  onDidChange?: (listener: () => void) => { dispose(): void } | (() => void) | void;
}

export interface AgentStateManager {
  peek(conversationId: string): AgentStateProvider | null | undefined;
}

export interface HostReduxStore {
  getState(): Record<string, unknown> | null | undefined;
  subscribe(listener: () => void): () => void;
  dispatch?(action: { type: string; payload?: unknown }): unknown;
}

export interface ToolbarMount {
  anchor: HTMLElement;
  parent: HTMLElement;
  composerBox: HTMLElement | null;
}

/**
 * Finds the active composer's permissions trigger (left insertion anchor) and enclosing input box.
 * Prioritizes the focused pane / URL-matched conversation when multiple split panes are visible.
 */
export function findToolbarMount(): ToolbarMount | null {
  try {
    const triggers = Array.from(
      document.querySelectorAll<HTMLElement>(SELECTORS.permissionsTrigger)
    );
    if (triggers.length === 0) return null;
    if (triggers.length === 1) {
      const only = triggers[0]!;
      const parent = only.parentElement;
      if (!parent) return null;
      const box =
        only.closest<HTMLElement>(SELECTORS.composerBox) ??
        only.closest<HTMLElement>(SELECTORS.composerSurface) ??
        only.closest<HTMLElement>(SELECTORS.composerFooter);
      return { anchor: only, parent, composerBox: box };
    }

    const urlCid = window.location?.pathname?.match(PATH_UUID_RE)?.[1]?.toLowerCase() ?? '';
    const activeEl = document.activeElement;

    let bestAnchor: HTMLElement | null = null;
    let bestBox: HTMLElement | null = null;
    let bestScore = -1;

    for (const candidate of triggers) {
      const parent = candidate.parentElement;
      if (!parent) continue;
      const rect = candidate.getBoundingClientRect();
      const visible = rect.width > 0 && rect.height > 0;
      const box =
        candidate.closest<HTMLElement>(SELECTORS.composerBox) ??
        candidate.closest<HTMLElement>(SELECTORS.composerSurface) ??
        candidate.closest<HTMLElement>(SELECTORS.composerFooter);

      let score = visible ? 10 : 0;
      if (visible && !isComposerSurfaceOccluded(candidate)) score += 30;
      if (activeEl && box && box.contains(activeEl)) score += 100;
      if (urlCid) {
        const cid = box?.closest('[data-cascade-id]')?.getAttribute('data-cascade-id')?.trim().toLowerCase();
        if (cid && cid === urlCid) score += 50;
      }
      if (visible && !candidate.closest('[data-pane-unfocused]')) score += 20;

      if (score > bestScore) {
        bestScore = score;
        bestAnchor = candidate;
        bestBox = box;
      }
    }

    if (!bestAnchor || !bestAnchor.parentElement) return null;
    return { anchor: bestAnchor, parent: bestAnchor.parentElement, composerBox: bestBox };
  } catch {
    return null;
  }
}

export interface CloudCodeService {
  retrieveUserQuotaSummary(forceRefresh?: boolean): Promise<unknown>;
}

export interface CommandsService {
  hasHandler?(commandId: string): boolean;
  executeCommand(commandId: string, ...args: unknown[]): unknown;
}

interface HostCore {
  cloudCodeService?: CloudCodeService;
  commandsService?: CommandsService;
}

interface ReactFiberNode {
  return?: ReactFiberNode | null;
  dependencies?: {
    firstContext?: {
      memoizedValue?: unknown;
      next?: unknown;
    } | null;
  } | null;
  memoizedProps?: {
    cascadeId?: unknown;
    inExistingConversation?: unknown;
    isRunning?: unknown;
    isConvoLoading?: unknown;
    isCreatingEnvironment?: unknown;
    sendDisabledReason?: unknown;
    isSignedIn?: unknown;
    hasQuotaOrCredits?: unknown;
    handleSubmit?: unknown;
    slashCommandItems?: unknown;
    panelScope?: { cascadeId?: unknown } | null;
    surface?: unknown;
    value?: Record<string, unknown> & {
      cascadeId?: unknown;
      core?: HostCore;
      store?: unknown;
    };
    ['aria-label']?: string;
    ['data-testid']?: unknown;
  };
}

export function escapeHtml(raw: string): string {
  return String(raw ?? '').replace(/[&<>"']/g, (ch) =>
    ch === '&' ? '&amp;' : ch === '<' ? '&lt;' : ch === '>' ? '&gt;' : ch === '"' ? '&quot;' : '&#39;'
  );
}

let cachedFiberKey = '';

export function getReactFiber(el: Element): ReactFiberNode | null {
  const rec = el as unknown as Record<string, unknown>;
  if (cachedFiberKey && cachedFiberKey in rec) {
    const node = rec[cachedFiberKey];
    return node && typeof node === 'object' ? (node as ReactFiberNode) : null;
  }
  const key = Object.keys(rec).find(
    (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')
  );
  if (!key) return null;
  cachedFiberKey = key;
  const node = rec[key];
  return node && typeof node === 'object' ? (node as ReactFiberNode) : null;
}

interface HostLookupCache<T> {
  doc: Document | null;
  ref: T | null;
  missAt: number;
}
const coreCache: HostLookupCache<HostCore> = { doc: null, ref: null, missAt: 0 };
const reduxCache: HostLookupCache<HostReduxStore> = { doc: null, ref: null, missAt: 0 };
const mgrCache: HostLookupCache<AgentStateManager> = { doc: null, ref: null, missAt: 0 };

function cachedHostLookup<T>(
  slot: HostLookupCache<T>,
  allowMissCooldown: boolean,
  isValid: (v: T) => boolean,
  scan: () => T | null
): T | null {
  try {
    if (slot.doc === document && slot.ref && isValid(slot.ref)) return slot.ref;
    if (allowMissCooldown && slot.doc === document && Date.now() - slot.missAt < 1500) return null;
    const hit = scan();
    slot.doc = document;
    slot.ref = hit;
    if (!hit) slot.missAt = Date.now();
    return hit;
  } catch {
    return null;
  }
}

function collectBodySample(limit = 300): Element[] {
  const out: Element[] = [];
  if (!document.body) return out;
  if (typeof document.createTreeWalker === 'function') {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    while (out.length < limit && walker.nextNode()) {
      out.push(walker.currentNode as Element);
    }
    return out;
  }
  const els = document.querySelectorAll('body *');
  const max = Math.min(els.length, limit);
  for (let i = 0; i < max; i++) {
    const el = els[i];
    if (el) out.push(el);
  }
  return out;
}

function findHostCore(): HostCore | null {
  return cachedHostLookup(coreCache, true, () => true, () => {
    const priority: Element[] = [];
    for (const sel of [
      SELECTORS.conversationView,
      SELECTORS.sidebarRow,
      SELECTORS.sidebarList,
      SELECTORS.composerBox,
    ]) {
      const hit = document.querySelector(sel);
      if (hit) priority.push(hit);
    }
    const scanList = (els: readonly Element[]): HostCore | null => {
      for (const el of els) {
        let fiber = getReactFiber(el);
        for (let i = 0; fiber && i < 120; i++, fiber = fiber.return ?? null) {
          const core = fiber.memoizedProps?.value?.core;
          if (core && typeof core === 'object') return core;
        }
      }
      return null;
    };
    return scanList(priority) ?? scanList(collectBodySample(300));
  });
}

/**
 * Locates Antigravity's native cloudCodeService by walking React Fiber contexts.
 */
export function findCloudCodeService(): CloudCodeService | null {
  const svc = findHostCore()?.cloudCodeService;
  return svc && typeof svc.retrieveUserQuotaSummary === 'function' ? svc : null;
}

/**
 * Locates Antigravity's native commandsService for fallback host-command actions.
 */
export function findCommandsService(): CommandsService | null {
  const svc = findHostCore()?.commandsService;
  return svc && typeof svc.executeCommand === 'function' ? svc : null;
}

function isElementVisible(el: HTMLElement): boolean {
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

/**
 * Locates the editable input element inside the active composer using semantic selectors.
 */
export function findComposerEditor(composerBox?: HTMLElement | null): HTMLElement | null {
  if (!composerBox || !composerBox.isConnected) return null;
  try {
    for (const selector of SELECTORS.composerEditors) {
      const el = composerBox.querySelector<HTMLElement>(selector);
      if (el && isElementVisible(el)) return el;
    }
  } catch {
    // Ignore transient DOM errors.
  }
  return null;
}

/**
 * Reads plain user-authored text from a contenteditable or textarea composer editor.
 */
export function readEditorPlainText(editor: HTMLElement | null): string {
  if (!editor) return '';
  const raw =
    editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement
      ? editor.value
      : editor.textContent || '';
  return raw.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
}

/**
 * Returns true when the active composer contains unsent text or non-button attachments.
 */
export function hasComposerDraft(
  composerBox?: HTMLElement | null,
  editor?: HTMLElement | null
): boolean {
  const targetEditor = editor ?? findComposerEditor(composerBox);
  if (readEditorPlainText(targetEditor).length > 0) return true;
  if (targetEditor?.querySelector('[data-lexical-decorator="true"]')) return true;
  if (!composerBox || !composerBox.isConnected) return false;

  try {
    const media = composerBox.querySelectorAll<HTMLElement>(
      '[data-testid*="attachment"], [data-testid*="media"], img'
    );
    for (const el of media) {
      if (el.closest('button')) continue;
      if (isElementVisible(el)) return true;
    }
  } catch {
    // Ignore malformed selectors or detached nodes.
  }
  return false;
}

/**
 * Detects whether the active composer is currently running via stable DOM cancel controls.
 */
export function isComposerRunning(composerBox?: HTMLElement | null): boolean {
  if (!composerBox || !composerBox.isConnected) return false;
  try {
    for (const selector of SELECTORS.cancelButtons) {
      const el = composerBox.querySelector<HTMLElement>(selector);
      if (el && isElementVisible(el)) return true;
    }
  } catch {
    // Ignore transient DOM errors.
  }
  return false;
}

/**
 * Detects whether the host AgentStateProvider is actively compacting the conversation.
 */
export function isProviderCompacting(
  provider: AgentStateProvider | null | undefined,
  nowMs = Date.now()
): boolean {
  if (!provider) return false;
  try {
    const state = provider.getState();
    if (!state || typeof state !== 'object') return false;

    if (getContextSummaryHookRemainingMs(state, nowMs) === 0) {
      return true;
    }

    const trajSlice = state.trajectorySlice as { stepsInSlice?: unknown } | null | undefined;
    const steps = Array.isArray(trajSlice?.stepsInSlice) ? trajSlice.stepsInSlice : null;
    if (steps && steps.length > 0) {
      const last = steps[steps.length - 1] as
        | { step?: { case?: unknown; value?: { intentOnly?: unknown } }; status?: unknown }
        | null
        | undefined;
      if (
        last?.step?.case === 'checkpoint' &&
        last.step.value?.intentOnly !== true &&
        ACTIVE_STEP_STATUSES.has(last.status)
      ) {
        return true;
      }
    }
  } catch {
    // Ignore transient host state errors.
  }
  return false;
}

/**
 * Detects whether the active conversation is currently compacting via AgentStateProvider or host loading status.
 */
export function isComposerCompacting(
  composerBox?: HTMLElement | null,
  provider?: AgentStateProvider | null,
  nowMs = Date.now()
): boolean {
  if (isProviderCompacting(provider, nowMs)) return true;
  if (!composerBox || !composerBox.isConnected) return false;
  try {
    const scope =
      composerBox.closest<HTMLElement>('[data-cascade-id]') ??
      composerBox.closest<HTMLElement>(SELECTORS.conversationView);
    if (!scope) return false;
    const loadingEl = scope.querySelector<HTMLElement>(SELECTORS.agentLoading);
    if (loadingEl && isElementVisible(loadingEl)) {
      const text = (loadingEl.textContent || '').trim();
      if (COMPACTING_LOADING_RE.test(text)) return true;
    }
  } catch {
    // Ignore transient DOM errors.
  }
  return false;
}

/**
 * Finds the active composer's submit button using semantic selectors.
 */
export function findSendButton(composerBox?: HTMLElement | null): HTMLButtonElement | null {
  if (!composerBox || !composerBox.isConnected) return null;
  try {
    for (const selector of SELECTORS.sendButtons) {
      const el = composerBox.querySelector<HTMLButtonElement>(selector);
      if (el && isElementVisible(el)) return el;
    }
  } catch {
    // Ignore transient DOM errors.
  }
  return null;
}

/**
 * Resolves the enclosing composer box for a DOM event target (preserves split-pane isolation).
 */
export function findComposerBoxForTarget(target: Node | null): HTMLElement | null {
  try {
    const el = target instanceof Element ? target : target?.parentElement ?? null;
    if (el) {
      const direct = el.closest<HTMLElement>(SELECTORS.composerBox);
      if (direct && isElementVisible(direct)) return direct;

      const scopedRoot =
        el.closest<HTMLElement>('[data-cascade-id]') ??
        el.closest<HTMLElement>(SELECTORS.conversationView);
      const scopedBox = scopedRoot?.querySelector<HTMLElement>(SELECTORS.composerBox);
      if (scopedBox && isElementVisible(scopedBox)) return scopedBox;
    }
    return findToolbarMount()?.composerBox ?? null;
  } catch {
    return null;
  }
}

/**
 * Finds the first visible element matching any selector in the priority list.
 */
export function findDomTarget(
  selectors: readonly string[],
  scope: ParentNode = document
): HTMLElement | null {
  try {
    for (const selector of selectors) {
      const el = scope.querySelector<HTMLElement>(selector);
      if (el && isElementVisible(el)) return el;
    }
  } catch {
    // Ignore invalid selectors.
  }
  return null;
}

/**
 * Passively taps host-initiated retrieveUserQuotaSummary calls and returns an untap cleanup.
 */
export function tapCloudCodeService(
  svc: CloudCodeService,
  onResult: (res: unknown, forced: boolean) => void,
  isInternal: () => boolean
): () => void {
  const hadOwnProp = Object.prototype.hasOwnProperty.call(svc, 'retrieveUserQuotaSummary');
  const desc = hadOwnProp ? Object.getOwnPropertyDescriptor(svc, 'retrieveUserQuotaSummary') : null;
  if (desc && (!desc.writable || !desc.configurable)) {
    return () => {};
  }
  if (!hadOwnProp && !Object.isExtensible(svc)) {
    return () => {};
  }

  const orig = svc.retrieveUserQuotaSummary;
  let active = true;

  const wrapper: CloudCodeService['retrieveUserQuotaSummary'] = function (
    this: unknown,
    forceRefresh?: boolean
  ) {
    const promise = orig.apply(this, arguments as unknown as [boolean?]);
    if (active && !isInternal() && promise && typeof promise.then === 'function') {
      promise.then(
        (res) => {
          if (active) onResult(res, forceRefresh === true);
        },
        () => {}
      );
    }
    return promise;
  };

  try {
    svc.retrieveUserQuotaSummary = wrapper;
  } catch {
    return () => {};
  }

  return () => {
    active = false;
    try {
      if (svc.retrieveUserQuotaSummary === wrapper) {
        if (hadOwnProp) {
          svc.retrieveUserQuotaSummary = orig;
        } else {
          delete (svc as unknown as Record<string, unknown>).retrieveUserQuotaSummary;
        }
      }
    } catch {
      // Ignore cleanup errors if host already disposed the service object.
    }
  };
}

/**
 * Reads the currently selected model name from the active composer's model selector button.
 */
export function readSelectedModelLabel(composerBox?: HTMLElement | null): string {
  try {
    const el =
      composerBox?.querySelector(SELECTORS.modelTrigger) ??
      document.querySelector(SELECTORS.modelTrigger);
    if (!el) return '';

    const dataLabel = el.getAttribute('data-model-label');
    if (dataLabel) {
      const cleaned = cleanModelLabel(dataLabel);
      if (cleaned) return cleaned;
    }

    let fiber = getReactFiber(el);
    for (let i = 0; i < 6 && fiber; i++, fiber = fiber.return ?? null) {
      const aria = fiber.memoizedProps?.['aria-label'];
      if (typeof aria === 'string' && /^(?:Select model|Model(?:\s+selector)?)(?:,\s*current)?:/i.test(aria)) {
        const cleaned = cleanModelLabel(aria);
        if (cleaned) return cleaned;
      }
    }

    const origAria = el.getAttribute('data-ag-orig-aria-label') ?? el.getAttribute('aria-label');
    if (origAria) {
      const cleaned = cleanModelLabel(origAria);
      if (cleaned) return cleaned;
    }

    return cleanModelLabel(el.textContent || (el as HTMLElement).innerText || '');
  } catch {
    return '';
  }
}

function isAgentStateManager(value: unknown): value is AgentStateManager {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  if (typeof rec.peek !== 'function') return false;
  return (
    typeof rec._acquire === 'function' ||
    typeof rec.acquire === 'function' ||
    typeof rec.getAgentStates === 'function'
  );
}

function isHostReduxStore(value: unknown): value is HostReduxStore {
  if (!value || typeof value !== 'object') return false;
  const rec = value as Record<string, unknown>;
  if (typeof rec.getState !== 'function' || typeof rec.subscribe !== 'function') return false;
  try {
    const state = (rec.getState as () => unknown)();
    return Boolean(
      state &&
        typeof state === 'object' &&
        'trajectorySummaries' in (state as Record<string, unknown>)
    );
  } catch {
    return false;
  }
}

/**
 * Locates Antigravity's in-memory Redux store containing trajectorySummaries via React Fiber contexts.
 */
export function findHostReduxStore(anchor?: Element | null): HostReduxStore | null {
  return cachedHostLookup(reduxCache, !anchor, isHostReduxStore, () => {
    const priority: Element[] = [];
    if (anchor) priority.push(anchor);
    for (const sel of [SELECTORS.sidebarRow, SELECTORS.sidebarList, SELECTORS.conversationView]) {
      const el = document.querySelector(sel);
      if (el && el !== anchor) priority.push(el);
    }
    const seen = new Set<unknown>();
    const check = (val: unknown): HostReduxStore | null => {
      if (!val || typeof val !== 'object' || seen.has(val)) return null;
      seen.add(val);
      if (isHostReduxStore(val)) return val;
      const s = (val as { store?: unknown }).store;
      if (s && !seen.has(s)) {
        seen.add(s);
        if (isHostReduxStore(s)) return s;
      }
      return null;
    };
    const scanList = (els: readonly Element[]): HostReduxStore | null => {
      for (const el of els) {
        let fiber = getReactFiber(el);
        for (let i = 0; fiber && i < 120; i++, fiber = fiber.return ?? null) {
          const hit = check(fiber.memoizedProps?.value);
          if (hit) return hit;
          let dep = fiber.dependencies?.firstContext as
            | { memoizedValue?: unknown; next?: unknown }
            | null
            | undefined;
          for (let d = 0; dep && d < 20; d++) {
            const dh = check(dep.memoizedValue);
            if (dh) return dh;
            dep = dep.next as { memoizedValue?: unknown; next?: unknown } | null | undefined;
          }
        }
      }
      return null;
    };
    return scanList(priority) ?? scanList(collectBodySample(300));
  });
}

/**
 * Resolves the conversation UUID bound to a specific DOM element (such as an overview panel host)
 * by checking data attributes and walking its React Fiber return chain.
 */
export function findCascadeIdFromElement(el: Element | null | undefined): string | null {
  if (!el) return null;
  try {
    const attr =
      el.getAttribute('data-cascade-id')?.trim() ||
      el.closest('[data-cascade-id]')?.getAttribute('data-cascade-id')?.trim() ||
      '';
    if (attr && UUID_RE.test(attr)) return attr.toLowerCase();

    let fiber = getReactFiber(el);
    for (let i = 0; fiber && i < 60; i++, fiber = fiber.return ?? null) {
      const cid =
        fiber.memoizedProps?.cascadeId ??
        fiber.memoizedProps?.panelScope?.cascadeId ??
        fiber.memoizedProps?.value?.cascadeId;
      if (typeof cid === 'string' && UUID_RE.test(cid.trim())) {
        return cid.trim().toLowerCase();
      }
      let dep = fiber.dependencies?.firstContext as
        | { memoizedValue?: unknown; next?: unknown }
        | null
        | undefined;
      for (let d = 0; dep && d < 12; d++) {
        const val = dep.memoizedValue as { cascadeId?: unknown } | null | undefined;
        if (val && typeof val === 'object' && typeof val.cascadeId === 'string') {
          const trimmed = val.cascadeId.trim();
          if (UUID_RE.test(trimmed)) return trimmed.toLowerCase();
        }
        dep = dep.next as { memoizedValue?: unknown; next?: unknown } | null | undefined;
      }
    }
  } catch {
    // Ignore transient DOM/Fiber states.
  }
  return null;
}

const NON_SIDEBAR_HOVER_CARD_SELECTOR = [
  '[data-testid="conversation-navigator-card"]',
  '[data-testid="running-items-card"]',
  '[data-testid="ask-question-option-hover-card"]',
  '[data-testid="settings-app-version-card"]',
  '[data-mention-menu]',
].join(', ');

const NON_SIDEBAR_HOVER_ANCESTOR_TESTIDS = new Set([
  'conversation-view',
  'conversation-navigator',
  'conversation-row-sidebar',
]);

/**
 * Resolves the conversation UUID only when `popupEl` belongs to a sidebar conversation hover card.
 * Other host popups (turn navigator, running items, ask-question options, LSP hover, sandbox info)
 * share `[data-hover-card-popup]` and can sit under a conversation view Context.
 */
export function findSidebarHoverCardCascadeId(
  popupEl: Element | null | undefined
): string | null {
  if (!popupEl) return null;
  try {
    if (
      typeof popupEl.querySelector === 'function' &&
      popupEl.querySelector(NON_SIDEBAR_HOVER_CARD_SELECTOR)
    ) {
      return null;
    }

    let fiber = getReactFiber(popupEl);
    let directCascadeId: string | null = null;
    let inSidebarList = false;

    for (let i = 0; fiber && i < 80; i++, fiber = fiber.return ?? null) {
      const props = fiber.memoizedProps;
      const testId = typeof props?.['data-testid'] === 'string' ? props['data-testid'] : '';
      if (testId && NON_SIDEBAR_HOVER_ANCESTOR_TESTIDS.has(testId)) {
        return null;
      }

      if (!directCascadeId && typeof props?.cascadeId === 'string') {
        const trimmed = props.cascadeId.trim();
        if (UUID_RE.test(trimmed)) {
          directCascadeId = trimmed.toLowerCase();
        }
      }

      if (testId === 'conversation-list-sidebar' || props?.surface === 'sidebar') {
        inSidebarList = true;
        if (directCascadeId) return directCascadeId;
      }
    }

    return inSidebarList ? directCascadeId : null;
  } catch {
    // Ignore transient DOM/Fiber states.
  }
  return null;
}

/**
 * Resolves the active conversation UUID bound to the visible composer (never picks background tabs).
 */
export function getActiveConversationId(composerBox?: HTMLElement | null): string | null {
  try {
    const domAttr = composerBox?.closest('[data-cascade-id]')?.getAttribute('data-cascade-id')?.trim();
    if (domAttr && UUID_RE.test(domAttr)) return domAttr;

    if (composerBox) {
      let fiber = getReactFiber(composerBox);
      for (let i = 0; fiber && i < 100; i++, fiber = fiber.return ?? null) {
        const cid = fiber.memoizedProps?.value?.cascadeId ?? fiber.memoizedProps?.cascadeId;
        if (typeof cid === 'string' && UUID_RE.test(cid.trim())) {
          return cid.trim();
        }
      }
    }

    const fromPath = window.location?.pathname?.match(PATH_UUID_RE)?.[1];
    if (fromPath && UUID_RE.test(fromPath)) return fromPath;
  } catch {
    // Ignore transient DOM states during route switches.
  }
  return null;
}

/**
 * Resolves the conversation UUID bound to a specific Overview panel element.
 */
export function getOverviewConversationId(panelEl?: Element | null): string | null {
  return (
    findCascadeIdFromElement(panelEl) ??
    getActiveConversationId(findToolbarMount()?.composerBox ?? null)
  );
}

/**
 * Locates Antigravity's in-memory AgentStateManager via React Fiber contexts (zero RPC/network).
 */
export function findAgentStateManager(composerBox?: HTMLElement | null): AgentStateManager | null {
  return cachedHostLookup(mgrCache, !composerBox, isAgentStateManager, () => {
    const priority: Element[] = [];
    if (composerBox) priority.push(composerBox);
    const conv = document.querySelector(SELECTORS.conversationView);
    if (conv && conv !== composerBox) priority.push(conv);
    const seen = new Set<unknown>();
    const check = (val: unknown): AgentStateManager | null => {
      if (!val || typeof val !== 'object' || seen.has(val)) return null;
      seen.add(val);
      if (isAgentStateManager(val)) return val;
      for (const nested of Object.values(val as Record<string, unknown>)) {
        if (isAgentStateManager(nested)) return nested;
      }
      return null;
    };
    const scanList = (els: readonly Element[]): AgentStateManager | null => {
      for (const el of els) {
        let fiber = getReactFiber(el);
        for (let i = 0; fiber && i < 120; i++, fiber = fiber.return ?? null) {
          const hit = check(fiber.memoizedProps?.value);
          if (hit) return hit;
          let dep = fiber.dependencies?.firstContext as
            | { memoizedValue?: unknown; next?: unknown }
            | null
            | undefined;
          for (let d = 0; dep && d < 16; d++) {
            const dh = check(dep.memoizedValue);
            if (dh) return dh;
            dep = dep.next as { memoizedValue?: unknown; next?: unknown } | null | undefined;
          }
        }
      }
      return null;
    };
    return scanList(priority) ?? scanList(collectBodySample(300));
  });
}

export interface ComposerDirectSlashSubmitter {
  cascadeId: string;
  submit: () => Promise<void>;
}

/**
 * Resolves Antigravity's native AgentInputBox `handleSubmit` callback and matching slash command
 * metadata from the composer's React Fiber chain so `send`-mode slash commands bypass editor input.
 */
export function findComposerDirectSlashSubmitter(
  composerBox: HTMLElement | null | undefined,
  command: string,
  editor?: HTMLElement | null
): ComposerDirectSlashSubmitter | null {
  const targetCmd = String(command || '').trim().replace(/^\/+/, '').toLowerCase();
  if (!targetCmd) return null;

  const anchors: Element[] = [];
  if (composerBox) anchors.push(composerBox);
  if (editor && editor !== composerBox) anchors.push(editor);
  if (anchors.length === 0) return null;

  try {
    for (const el of anchors) {
      let fiber = getReactFiber(el);
      for (let i = 0; fiber && i < 40; i++, fiber = fiber.return ?? null) {
        const props = fiber.memoizedProps;
        if (!props) continue;
        if (typeof props.handleSubmit !== 'function') continue;
        if (!Array.isArray(props.slashCommandItems)) continue;
        if (typeof props.cascadeId !== 'string') continue;

        const cascadeId = props.cascadeId.trim();
        if (!UUID_RE.test(cascadeId)) continue;
        if (props.inExistingConversation !== true) continue;

        // Respect the host composer's own send guards; return null to let standard error/fallback run.
        if (
          props.isRunning === true ||
          props.isConvoLoading === true ||
          props.isCreatingEnvironment === true ||
          Boolean(props.sendDisabledReason) ||
          props.isSignedIn === false ||
          props.hasQuotaOrCredits === false
        ) {
          return null;
        }

        let matchedInfo: Record<string, unknown> | null = null;
        for (const rawItem of props.slashCommandItems) {
          if (!rawItem || typeof rawItem !== 'object') continue;
          const info = (rawItem as { info?: unknown }).info;
          if (!info || typeof info !== 'object') continue;
          const infoRec = info as Record<string, unknown>;
          const rawName =
            typeof infoRec.name === 'string'
              ? infoRec.name.trim().replace(/^\/+/, '').toLowerCase()
              : '';
          if (rawName !== targetCmd) continue;
          if (
            typeof infoRec.$typeName === 'string' &&
            !infoRec.$typeName.endsWith('.SlashCommandInfo')
          ) {
            continue;
          }
          matchedInfo = infoRec;
          break;
        }

        if (!matchedInfo) return null;

        const rawTypeName = typeof matchedInfo.$typeName === 'string' ? matchedInfo.$typeName : '';
        const dotIdx = rawTypeName.lastIndexOf('.');
        const pkg = dotIdx > 0 ? rawTypeName.slice(0, dotIdx) : 'exa.codeium_common_pb';
        const items = [
          {
            $typeName: `${pkg}.TextOrScopeItem`,
            chunk: {
              case: 'item',
              value: {
                $typeName: `${pkg}.ContextScopeItem`,
                scopeItem: {
                  case: 'slashCommand',
                  value: {
                    $typeName: `${pkg}.SlashCommandScopeItem`,
                    info: matchedInfo,
                    argumentValues: {},
                  },
                },
              },
            },
          },
        ];

        const handleSubmit = props.handleSubmit as (
          items: unknown[],
          selectedMedia: unknown[],
          clearEditor: () => void
        ) => unknown;

        return {
          cascadeId,
          submit: async () => {
            await handleSubmit(items, [], () => {});
          },
        };
      }
    }
  } catch {
    // Host Fiber shape unavailable; caller will fall back to silent DOM simulation.
  }

  return null;
}

interface CachedProviderContextEntry {
  stepsRef: unknown;
  stepsLen: number;
  cwuRef: unknown;
  compactedLen: number;
  locale: UiLocale;
  snapshot: ContextSnapshot | null;
}

const providerContextCache = new WeakMap<object, CachedProviderContextEntry>();

/**
 * Reads the current conversation's ContextSnapshot synchronously from an in-memory AgentStateProvider.
 * Shares parsed snapshots across toolbar, pet, and menu subscribers via WeakMap keyed on raw state object.
 */
export function readContextFromProvider(
  provider: AgentStateProvider,
  locale: UiLocale = 'en'
): ContextSnapshot | null {
  try {
    const state = provider.getState();
    if (!state || typeof state !== 'object') return null;

    const trajSlice = state.trajectorySlice as Record<string, unknown> | undefined;
    const steps = Array.isArray(trajSlice?.stepsInSlice) ? trajSlice.stepsInSlice : [];
    const compactionCount = Array.isArray(state.compactedAtStepIndices)
      ? state.compactedAtStepIndices.length
      : 0;

    const cached = providerContextCache.get(provider);
    if (
      cached &&
      cached.stepsRef === steps &&
      cached.stepsLen === steps.length &&
      cached.cwuRef === state.contextWindowUsage &&
      cached.compactedLen === compactionCount &&
      cached.locale === locale
    ) {
      return cached.snapshot;
    }

    let latestUsage: unknown = undefined;
    for (let i = steps.length - 1; i >= 0; i--) {
      const step = steps[i] as { metadata?: { modelUsage?: unknown } } | null | undefined;
      if (step?.metadata?.modelUsage) {
        latestUsage = step.metadata.modelUsage;
        break;
      }
    }

    const perf = parseSessionPerfSnapshot(steps);
    const rawCwu =
      state.contextWindowUsage && typeof state.contextWindowUsage === 'object'
        ? (state.contextWindowUsage as Record<string, unknown>)
        : null;
    const compactedSinceLastCall = detectCompactedSinceLastCall(steps, rawCwu?.lastStepIndex);
    const snapshot = parseContextSnapshot(
      state.contextWindowUsage,
      latestUsage,
      perf,
      compactionCount,
      locale,
      compactedSinceLastCall
    );
    providerContextCache.set(provider, {
      stepsRef: steps,
      stepsLen: steps.length,
      cwuRef: state.contextWindowUsage,
      compactedLen: compactionCount,
      locale,
      snapshot,
    });
    return snapshot;
  } catch {
    return null;
  }
}

/**
 * Returns an opaque local FNV-1a hash of the signed-in account identifier from host Redux state
 * (never exposes raw email/ID; returns empty string when unavailable).
 */
export function readHostAccountFingerprint(): string {
  try {
    const state = findHostReduxStore()?.getState?.();
    if (!state || typeof state !== 'object') return '';
    let raw = '';
    for (const k of ['auth', 'account', 'user', 'userStatus', 'session', 'profile', 'cloudCode']) {
      const s = state[k] as Record<string, unknown> | undefined;
      if (!s || typeof s !== 'object') continue;
      for (const f of ['email', 'userEmail', 'accountEmail', 'accountId', 'userId', 'sub']) {
        const v = s[f];
        if (typeof v === 'string' && v.trim()) {
          raw = v.trim().toLowerCase();
          break;
        }
      }
      if (raw) break;
    }
    if (!raw) return '';
    let h = 0x811c9dc5;
    for (let i = 0; i < raw.length; i += 1) {
      h ^= raw.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return `a${(h >>> 0).toString(16).padStart(8, '0')}`;
  } catch {
    return '';
  }
}

/**
 * Opens Antigravity's native Account & Quota settings screen via host Redux & commandsService.
 */
export function openAccountSettingsScreen(): boolean {
  try {
    const store = findHostReduxStore();
    const cmds = findCommandsService();
    const dispatchAccount = () => {
      if (store && typeof store.dispatch === 'function') {
        store.dispatch({ type: 'settingsScreen/setActiveScreen', payload: 'Account' });
      }
    };
    if (cmds && typeof cmds.executeCommand === 'function') {
      dispatchAccount();
      cmds.executeCommand('settings.open');
      // Re-assert Account tab on next tick in case settings.open initializes to General.
      window.setTimeout(() => {
        try {
          dispatchAccount();
        } catch {
          // Ignore transient host state errors.
        }
      }, 0);
      return true;
    }
    const settingsBtn = document.querySelector<HTMLElement>('[data-testid="settings-button"]');
    if (settingsBtn) {
      dispatchAccount();
      settingsBtn.click();
      window.setTimeout(() => {
        try {
          dispatchAccount();
        } catch {
          // Ignore transient host state errors.
        }
      }, 0);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Detects whether the host window is currently using light or dark mode.
 */
export function detectHostThemeMode(): 'light' | 'dark' {
  const body = document.body;
  if (body) {
    if (
      body.classList.contains('dark') ||
      body.classList.contains('theme-dark') ||
      body.classList.contains('dark-theme')
    ) {
      return 'dark';
    }
    if (
      body.classList.contains('light') ||
      body.classList.contains('theme-light') ||
      body.classList.contains('light-theme')
    ) {
      return 'light';
    }
  }

  try {
    const stored = Storage.prototype.getItem.call(localStorage, 'theme-mode');
    if (stored === 'dark' || stored === 'light') return stored;
  } catch {
    // localStorage may be unavailable in restricted contexts.
  }

  if (document.documentElement?.style.colorScheme === 'dark') {
    return 'dark';
  }
  if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}

export const OVERVIEW_SECTION_ATTR = 'data-agt-overview-section';
export type OverviewSectionSlot = 'progress' | 'stats';

/**
 * Resolves the scrollable section container inside Antigravity's native Overview panel.
 */
export function findOverviewScrollContainer(panel: HTMLElement): HTMLElement {
  for (const child of Array.from(panel.children)) {
    if (child instanceof HTMLElement && child.classList.contains('overflow-y-auto')) {
      return child;
    }
  }
  const last = panel.lastElementChild;
  return last instanceof HTMLElement ? last : panel;
}

/**
 * Places an injected Overview section in deterministic bottom order:
 * native sections -> progress -> stats.
 * Returns true only when the DOM was actually modified.
 */
export function placeOverviewSection(
  container: HTMLElement,
  node: HTMLElement,
  slot: OverviewSectionSlot
): boolean {
  if (node.getAttribute(OVERVIEW_SECTION_ATTR) !== slot) {
    node.setAttribute(OVERVIEW_SECTION_ATTR, slot);
  }
  if (slot === 'progress') {
    let statsAnchor: HTMLElement | null = null;
    for (const child of Array.from(container.children)) {
      if (
        child instanceof HTMLElement &&
        child !== node &&
        child.getAttribute(OVERVIEW_SECTION_ATTR) === 'stats'
      ) {
        statsAnchor = child;
        break;
      }
    }
    if (statsAnchor) {
      if (node.parentElement === container && node.nextElementSibling === statsAnchor) {
        return false;
      }
      container.insertBefore(node, statsAnchor);
      return true;
    }
  }
  if (node.parentElement === container && container.lastElementChild === node) {
    return false;
  }
  container.appendChild(node);
  return true;
}

export type FileContextTargetKind = 'file-pill' | 'file-title' | 'artifact' | 'file-tree';

export interface FileContextTarget {
  kind: FileContextTargetKind;
  parsed: ParsedLocalFile;
  targetEl: HTMLElement;
  openEl: HTMLElement;
  isDirectory: boolean;
  workspaceUris: string[];
}

const FILE_CONTEXT_PROTECTED_SELECTOR = [
  '.file-viewer-root',
  'nav[aria-label="File path breadcrumbs"]',
  'nav[aria-label="面包屑导航"]',
  'nav[aria-label="文件路径面包屑导航"]',
  '[data-testid="builtin-browser-pane"]',
  '[data-testid="conversation-row-sidebar"]',
  '[data-testid="conversation-list-sidebar"]',
  '[contenteditable="true"]',
  'textarea',
  'input',
  '[role="textbox"]',
  'img',
  'video',
  'audio',
  'pre',
].join(', ');

function collectWorkspaceUrisFromFiber(el: Element | null): string[] {
  if (!el) return [];
  const uris: string[] = [];
  const push = (val: unknown) => {
    if (typeof val === 'string' && val.trim() && !uris.includes(val.trim())) {
      uris.push(val.trim());
    }
  };
  try {
    let fiber = getReactFiber(el);
    for (let i = 0; fiber && i < 8; i += 1, fiber = fiber.return ?? null) {
      const p = fiber.memoizedProps as Record<string, unknown> | undefined;
      if (!p) continue;
      push(p.workspaceUri);
      if (Array.isArray(p.workspaceUris)) {
        for (const u of p.workspaceUris) push(u);
      }
      if (uris.length > 0) break;
    }
  } catch {
    // Ignore transient fiber access errors.
  }
  return uris;
}

function isNestedInteractiveButton(el: Element, container: HTMLElement): boolean {
  const btn = el.closest('button');
  return Boolean(btn && btn !== container && container.contains(btn));
}

/**
 * Resolves a right-click target to a local file/directory entry across Antigravity surfaces:
 * conversation file pills, changed-files / diff FileTitle rows, local artifact cards/rows,
 * and Overview/sidebar file tree items. Always yields to native web/bookmark/viewer menus.
 */
export function resolveFileContextTarget(
  target: Node | null,
  platform: HostPlatform = detectRendererPlatform()
): FileContextTarget | null {
  try {
    const el = target instanceof Element ? target : target?.parentElement ?? null;
    if (!el) return null;
    if (el.closest(FILE_CONTEXT_PROTECTED_SELECTOR)) return null;

    const overlay = el.closest('[role="menu"], [role="listbox"], [role="dialog"]');
    if (overlay) return null;

    // 1. Native <a href="...">: handle local file:// anchors and immediately yield web links.
    const anchor = el.closest<HTMLAnchorElement>('a[href]');
    if (anchor) {
      const href = anchor.getAttribute('href') || '';
      const parsed = parseLocalFileUri(href, platform);
      if (!parsed) return null;
      return {
        kind: 'file-pill',
        parsed,
        targetEl: anchor,
        openEl: anchor,
        isDirectory: false,
        workspaceUris: collectWorkspaceUrisFromFiber(anchor),
      };
    }

    // 2. Pure-DOM inline file pills: [data-uri^="file://"]
    const uriEl = el.closest<HTMLElement>('[data-uri]');
    if (uriEl) {
      const rawUri = uriEl.getAttribute('data-uri') || '';
      const parsed = parseLocalFileUri(rawUri, platform);
      if (parsed) {
        return {
          kind: 'file-pill',
          parsed,
          targetEl: uriEl,
          openEl: uriEl,
          isDirectory: false,
          workspaceUris: collectWorkspaceUrisFromFiber(uriEl),
        };
      }
      // Non-file data-uri (e.g. slashCommand:, http://): do not fall through into an artifact card.
      return null;
    }

    // 3. Pure-DOM FileTitle rows: changed-files-card-file, Diff headers, Overview changed files.
    const fileTitleEl = el.closest<HTMLElement>('[data-file-uri]');
    if (fileTitleEl && !isNestedInteractiveButton(el, fileTitleEl)) {
      const rawUri = fileTitleEl.getAttribute('data-file-uri') || '';
      const parsed = parseLocalFileUri(rawUri, platform);
      if (parsed) {
        const openEl =
          fileTitleEl.getAttribute('role') === 'button'
            ? fileTitleEl
            : fileTitleEl.querySelector<HTMLElement>('[data-testid="file-title-name"]') ?? fileTitleEl;
        return {
          kind: 'file-title',
          parsed,
          targetEl: fileTitleEl,
          openEl,
          isDirectory: false,
          workspaceUris: collectWorkspaceUrisFromFiber(fileTitleEl),
        };
      }
    }

    // 4. Local Artifact cards and Overview artifact rows (yields web/bookmark artifacts to native menu).
    // Protect standalone inline <code> outside explicit file links/titles.
    if (el.closest('code')) return null;

    const artEl = el.closest<HTMLElement>(
      '[data-testid="artifact-card"], [data-testid="artifact-row"]'
    );
    if (artEl && !isNestedInteractiveButton(el, artEl)) {
      let fiber = getReactFiber(artEl);
      let candidateUri = '';
      for (let i = 0; fiber && i < 10; i += 1, fiber = fiber.return ?? null) {
        const p = fiber.memoizedProps as Record<string, unknown> | undefined;
        if (!p) continue;
        const targetRec =
          p.target && typeof p.target === 'object' ? (p.target as Record<string, unknown>) : null;
        if (
          p.bookmarkUri ||
          p.targetUrl ||
          targetRec?.isBookmarkCard === true ||
          targetRec?.targetUrl
        ) {
          return null;
        }
        if (typeof p.href === 'string' && /^https?:\/\//i.test(p.href)) {
          return null;
        }
        if (!candidateUri) {
          const artObj =
            p.artifact && typeof p.artifact === 'object'
              ? (p.artifact as Record<string, unknown>)
              : null;
          const raw =
            (typeof p.uri === 'string' && p.uri) ||
            (typeof p.fileUri === 'string' && p.fileUri) ||
            (typeof artObj?.uri === 'string' && artObj.uri) ||
            (typeof artObj?.sourceUri === 'string' && artObj.sourceUri) ||
            '';
          if (raw) candidateUri = raw;
        }
      }
      if (candidateUri) {
        const parsed = parseLocalFileUri(candidateUri, platform);
        if (parsed) {
          return {
            kind: 'artifact',
            parsed,
            targetEl: artEl,
            openEl: artEl,
            isDirectory: false,
            workspaceUris: [],
          };
        }
      }
    }

    // 5. File tree nodes ([role="tree"] [role="treeitem"]).
    const treeItemEl = el.closest<HTMLElement>('[role="tree"] [role="treeitem"]');
    if (treeItemEl) {
      let fiber = getReactFiber(treeItemEl);
      for (let i = 0; fiber && i < 6; i += 1, fiber = fiber.return ?? null) {
        const p = fiber.memoizedProps as Record<string, unknown> | undefined;
        const entry =
          p?.entry && typeof p.entry === 'object' ? (p.entry as Record<string, unknown>) : null;
        if (entry && typeof entry.uri === 'string') {
          const parsed = parseLocalFileUri(entry.uri, platform);
          if (parsed) {
            const isDirectory =
              entry.fileType === 2 || treeItemEl.hasAttribute('aria-expanded');
            return {
              kind: 'file-tree',
              parsed,
              targetEl: treeItemEl,
              openEl: treeItemEl,
              isDirectory,
              workspaceUris: [],
            };
          }
          break;
        }
      }
    }
  } catch {
    // Never break native contextmenu propagation on unexpected host DOM/Fiber changes.
  }
  return null;
}

/**
 * Reads local workspace root URIs for the conversation enclosing `target` (or active route).
 */
export function getConversationWorkspaceUris(target?: Node | null): string[] {
  const result: string[] = [];
  const push = (val: unknown) => {
    if (typeof val === 'string' && val.trim() && !result.includes(val.trim())) {
      result.push(val.trim());
    }
  };

  try {
    const el = target instanceof Element ? target : target?.parentElement ?? null;
    for (const uri of collectWorkspaceUrisFromFiber(el)) {
      push(uri);
    }

    const cid =
      findCascadeIdFromElement(el) ??
      getActiveConversationId(findComposerBoxForTarget(target ?? null));
    if (!cid) return result;

    const store = findHostReduxStore();
    const state = store?.getState?.();
    if (!state || typeof state !== 'object') return result;

    const ts = state.trajectorySummaries as
      | {
          summaries?: Record<string, Record<string, unknown>>;
          externalSummaries?: Record<string, Record<string, unknown>>;
        }
      | undefined;

    const entry =
      ts?.summaries?.[cid] ??
      ts?.summaries?.[cid.toLowerCase()] ??
      ts?.externalSummaries?.[cid] ??
      ts?.externalSummaries?.[cid.toLowerCase()];

    if (entry && typeof entry === 'object') {
      const workspaces = entry.workspaces;
      if (Array.isArray(workspaces)) {
        for (const ws of workspaces) {
          if (ws && typeof ws === 'object') {
            push((ws as Record<string, unknown>).workspaceFolderAbsoluteUri);
            push((ws as Record<string, unknown>).gitRootAbsoluteUri);
          }
        }
      }
      const meta = entry.trajectoryMetadata as Record<string, unknown> | undefined;
      if (meta && typeof meta === 'object') {
        if (Array.isArray(meta.workspaceUris)) {
          for (const u of meta.workspaceUris) push(u);
        }
        if (Array.isArray(meta.workspaces)) {
          for (const ws of meta.workspaces) {
            if (ws && typeof ws === 'object') {
              push((ws as Record<string, unknown>).workspaceFolderAbsoluteUri);
            }
          }
        }
      }
    }
  } catch {
    // Ignore transient host store errors.
  }
  return result;
}

/**
 * Checks whether an element lies inside an overlaid split pane, inert/hidden subtree,
 * or the auxiliary-pane floating composer (where Antigravity disables seasonal/composer overlays).
 * Exempts Base UI modal background isolation (`data-base-ui-inert`) so opening Settings keeps
 * visible bottom composer overlays anchored for live preview.
 */
export function isComposerSurfaceOccluded(el: Element | null | undefined): boolean {
  let ariaOrInertOccluded = false;
  let cur: Element | null | undefined = el;
  while (cur) {
    if (typeof cur.getAttribute === 'function') {
      if (cur.getAttribute('data-split-overlaid') === 'true') {
        return true;
      }
      const testId = cur.getAttribute('data-testid');
      if (
        testId === 'aux-pane-floating-composer-host' ||
        testId === 'aux-pane-floating-composer'
      ) {
        return true;
      }
      if (cur.getAttribute('data-base-ui-inert') !== null) {
        ariaOrInertOccluded = false;
      } else if (
        cur.getAttribute('aria-hidden') === 'true' ||
        cur.getAttribute('inert') !== null
      ) {
        ariaOrInertOccluded = true;
      }
    }
    cur = cur.parentElement;
  }
  return ariaOrInertOccluded;
}

export interface ComposerSurfaceMeasure {
  rect: DOMRect;
  computedStyle: CSSStyleDeclaration | null;
}

interface ComposerSurfaceFrameCacheEntry {
  frameTime: number;
  result: ComposerSurfaceMeasure | null;
}

const composerSurfaceFrameCache = new WeakMap<HTMLElement, ComposerSurfaceFrameCacheEntry>();

function readCurrentAnimationFrameTime(): number | null {
  if (typeof document === 'undefined') return null;
  const currentTime = (document as Document & { timeline?: { currentTime?: unknown } }).timeline
    ?.currentTime;
  return typeof currentTime === 'number' && Number.isFinite(currentTime) ? currentTime : null;
}

/**
 * Single-pass visibility check + geometry/style measurement for a composer surface.
 * Shares measurements across overlays invoked in the same animation frame via document.timeline.currentTime
 * to prevent interleaved forced layouts when multiple stages sync on the same frame.
 */
export function measureVisibleComposerSurface(
  el: HTMLElement | null | undefined
): ComposerSurfaceMeasure | null {
  if (!el || !el.isConnected) return null;
  if (isComposerSurfaceOccluded(el)) return null;
  const frameTime = readCurrentAnimationFrameTime();
  if (frameTime !== null) {
    const cached = composerSurfaceFrameCache.get(el);
    if (cached && cached.frameTime === frameTime) {
      return cached.result;
    }
  }
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    if (frameTime !== null) {
      composerSurfaceFrameCache.set(el, { frameTime, result: null });
    }
    return null;
  }
  let computedStyle: CSSStyleDeclaration | null = null;
  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    try {
      const cs = window.getComputedStyle(el);
      if (
        cs &&
        (cs.display === 'none' ||
          cs.visibility === 'hidden' ||
          cs.visibility === 'collapse' ||
          cs.opacity === '0')
      ) {
        if (frameTime !== null) {
          composerSurfaceFrameCache.set(el, { frameTime, result: null });
        }
        return null;
      }
      computedStyle = cs ?? null;
    } catch {
      // Ignore transient style errors.
    }
  }
  const result: ComposerSurfaceMeasure = { rect, computedStyle };
  if (frameTime !== null) {
    composerSurfaceFrameCache.set(el, { frameTime, result });
  }
  return result;
}

/**
 * Checks whether a composer surface element is connected, unoccluded, visually shown,
 * and has a non-empty layout box.
 */
export function isComposerSurfaceVisible(el: HTMLElement | null | undefined): el is HTMLElement {
  return measureVisibleComposerSurface(el) !== null;
}

/**
 * Returns split-pane wrapper elements whose `data-split-overlaid` / `inert` / `aria-hidden`
 * attributes can cover or restore the composer without unmounting or resizing it.
 */
export function findSplitOverlayTargets(el?: HTMLElement | null): HTMLElement[] {
  const seen = new Set<HTMLElement>();
  const docBody = typeof document !== 'undefined' ? document.body : null;
  const docElem = typeof document !== 'undefined' ? document.documentElement : null;
  const push = (node: HTMLElement | null | undefined) => {
    if (node && node !== docBody && node !== docElem) {
      seen.add(node);
    }
  };

  let cur: HTMLElement | null = el?.parentElement ?? null;
  while (cur && cur !== docBody && cur !== docElem) {
    const parent = cur.parentElement;
    if (
      cur.getAttribute?.('data-split-overlaid') !== null ||
      parent?.getAttribute?.('data-split-root') === 'true'
    ) {
      push(cur);
    }
    cur = parent;
  }

  if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
    try {
      for (const node of Array.from(
        document.querySelectorAll<HTMLElement>('[data-split-overlaid="true"], [data-split-root="true"]')
      )) {
        if (node.getAttribute?.('data-split-overlaid') === 'true') {
          push(node);
        }
        if (node.getAttribute?.('data-split-root') === 'true') {
          for (const ch of Array.from(node.children)) {
            if (ch instanceof HTMLElement && ch.getAttribute?.('data-split-sash') !== 'true') {
              push(ch);
            }
          }
        }
      }
    } catch {
      // Ignore selector errors in minimal DOM environments.
    }
  }
  return Array.from(seen);
}

function hasComposerFrame(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect();
  if (r.width < 220 || r.height < 36 || r.height > 360) return false;
  if (typeof window.getComputedStyle !== 'function') return true;
  try {
    const cs = window.getComputedStyle(el);
    const radius = parseFloat(cs.borderTopLeftRadius || '0');
    const borderTop = parseFloat(cs.borderTopWidth || '0');
    const bg = cs.backgroundColor || '';
    const hasBg = bg !== '' && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)';
    return radius >= 6 || borderTop >= 0.5 || hasBg;
  } catch {
    return true;
  }
}

export interface ActiveComposerSurface {
  composerBox: HTMLElement | null;
  surfaceEl: HTMLElement;
}

/**
 * Multi-tier resilient composer anchor discovery shared across composer-attached visual modules.
 */
export function findActiveComposerSurface(): ActiveComposerSurface | null {
  try {
    const mount = findToolbarMount();
    if (mount?.composerBox && mount.composerBox.isConnected) {
      const surface = mount.composerBox.matches(SELECTORS.composerSurface)
        ? mount.composerBox
        : (mount.composerBox.querySelector<HTMLElement>(SELECTORS.composerSurface) ??
          mount.composerBox.closest<HTMLElement>(SELECTORS.composerSurface));
      if (surface && isComposerSurfaceVisible(surface)) {
        return { composerBox: mount.composerBox, surfaceEl: surface };
      }
      if (isComposerSurfaceVisible(mount.composerBox) && hasComposerFrame(mount.composerBox)) {
        return { composerBox: mount.composerBox, surfaceEl: mount.composerBox };
      }
    }
  } catch {
    // Ignore transient DOM states.
  }

  try {
    const surfaces = Array.from(document.querySelectorAll<HTMLElement>(SELECTORS.composerSurface));
    for (const surface of surfaces) {
      if (isComposerSurfaceVisible(surface)) {
        const box = surface.closest<HTMLElement>(SELECTORS.composerBox) ?? surface;
        return { composerBox: box, surfaceEl: surface };
      }
    }
  } catch {
    // Ignore transient DOM states.
  }

  try {
    const boxes = Array.from(document.querySelectorAll<HTMLElement>(SELECTORS.composerBox));
    for (const box of boxes) {
      if (isComposerSurfaceVisible(box)) {
        return { composerBox: box, surfaceEl: box };
      }
    }
  } catch {
    // Ignore transient DOM states.
  }

  try {
    const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const candidates: HTMLElement[] = [];
    for (const sel of SELECTORS.composerEditors) {
      for (const el of Array.from(document.querySelectorAll<HTMLElement>(sel))) {
        if (!isComposerSurfaceVisible(el)) continue;
        if (
          el.closest(
            '#agt-settings-modal, #agt-pet-stage, #agt-pet-ctx-menu, #agt-ambient-stage, #agt-amb-ctx-menu'
          )
        ) {
          continue;
        }
        if (activeEl && (el === activeEl || el.contains(activeEl))) {
          candidates.unshift(el);
        } else {
          candidates.push(el);
        }
      }
    }
    for (const editor of candidates) {
      let cur: HTMLElement | null = editor;
      for (let depth = 0; depth < 6 && cur && cur !== document.body; depth += 1) {
        if (isComposerSurfaceVisible(cur) && hasComposerFrame(cur)) {
          const box = cur.closest<HTMLElement>(SELECTORS.composerBox) ?? cur;
          return { composerBox: box, surfaceEl: cur };
        }
        cur = cur.parentElement;
      }
    }
  } catch {
    // Ignore transient DOM states.
  }

  return null;
}

/**
 * Checks whether the collapsible approval / queue slot directly above the composer is expanded.
 */
export function isDynamicUpperSlotObstructing(
  el: HTMLElement | null,
  baselineHeight: number
): boolean {
  if (!el || !el.isConnected) return false;
  const h = el.getBoundingClientRect().height;
  const cls = typeof el.className === 'string' ? el.className : '';
  if (cls.includes('hidden-if-empty')) {
    return h > 4;
  }
  if (h <= Math.max(24, baselineHeight + 20) || h > 420) {
    return false;
  }
  try {
    return Boolean(el.querySelector('button, [role="alert"], [role="status"]'));
  } catch {
    return false;
  }
}
