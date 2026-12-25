import baseZhCnDict from '../../../i18n/zh-CN.json' with { type: 'json' };
import {
  createTextTranslator,
  type I18nDict,
  type TextTranslator,
} from '../../../shared/features/i18n.ts';

export const BASE_ZH_CN_DICT: Readonly<I18nDict> = Object.freeze(baseZhCnDict as I18nDict);

interface TextRecord {
  origRaw: string;
  lastVal: string;
}

declare global {
  var __AGT_I18N_ORIG_TEXT__: WeakMap<Text, TextRecord> | undefined;
}

const CONTAINER_IMMUTABLE_EXCLUDE_SELECTOR = [
  'code',
  'pre',
  'kbd',
  'samp',
  'style',
  'script',
  'noscript',
  '[data-markdown-root]',
  '[data-testid="user-message-content"]',
  '.agy-user-bubble',
  '.monaco-editor',
  '.monaco-diff-editor',
  '.xterm',
  '#agt-toolbar-btn',
  '#agt-toolbar-card',
  '#agt-menu',
  '#agt-settings-nav',
  '#agt-settings-pane',
  '#agt-overview-progress',
  '#agt-home-seat',
  '#agt-home-popover',
  '#agt-home-tip',
  '#agt-monitor-nav-btn',
  '#agt-monitor-pane',
  '#agt-perf-nav-btn',
  '#agt-perf-pane',
  '#agt-quota',
  '#agt-quota-trigger',
  '#agt-quota-tray',
  '[data-agt-i18n-ignore="true"]',
].join(', ');

const TEXT_IMMUTABLE_EXCLUDE_SELECTOR = `textarea, input, ${CONTAINER_IMMUTABLE_EXCLUDE_SELECTOR}`;

const EXTRA_EXCLUDE_SELECTOR = [
  '[contenteditable="true"]',
  '.prose',
  '.markdown',
  '[class*="chat-message"]',
  '[class*="group/file-title"]',
  '[data-testid="conversation-row-sidebar"] a[href^="/c/"]',
  '[data-testid="conversation-row-sidebar"] span.truncate',
  '[data-testid="conversation-row-history"] a[href^="/c/"]',
  '[data-testid="conversation-row-history"] span.truncate',
  '[data-testid="conversation-navigator-turn"]',
  '[data-testid="topic-feed-thread-summary"]',
  '[data-testid="topic-feed-thread-last-reply"]',
].join(', ');

const FULL_EXCLUDE_SELECTOR = `${TEXT_IMMUTABLE_EXCLUDE_SELECTOR}, ${EXTRA_EXCLUDE_SELECTOR}`;
const FORM_ATTR_EXCLUDE_SELECTOR = `${CONTAINER_IMMUTABLE_EXCLUDE_SELECTOR}, ${EXTRA_EXCLUDE_SELECTOR}`;

const PROTECTED_ARIA_SELECTORS = [
  '[data-testid="send-button"]',
  '[data-testid="input-cancel-button"]',
  '[data-testid="model-selector-trigger"]',
  '[data-testid="permissions-selector-trigger"]',
  '[role="combobox"][contenteditable="true"]',
].join(', ');

const PROTECTED_ARIA_EXACT: ReadonlySet<string> = new Set([
  'Cancel',
  'Message input',
  'Send',
  'Send message',
  'Stop generating',
  '取消',
  '消息输入框',
  '发送',
  '发送消息',
  '停止生成',
]);

const BUILTIN_PROJECT_HEADER_LABELS: ReadonlySet<string> = new Set(['Standalone', 'Archived']);
const BUILTIN_THREAD_TITLE_LABELS: ReadonlySet<string> = new Set(['Untitled thread']);
const BUILTIN_BREADCRUMB_LABELS: ReadonlySet<string> = new Set([
  'Standalone',
  'Archived',
  'New Conversation',
  'New conversation',
]);

const OVERVIEW_SECTION_LABELS: Readonly<Record<string, string>> = {
  Goals: '任务目标',
  Documents: '关联文档',
  Links: '关联链接',
};
const OVERVIEW_ITEM_ROW_SELECTOR =
  '[data-testid="artifact-row"], [data-testid="changed-file-row"], [data-testid^="accumulated-item-"], [data-testid^="overview-panel-row-"]';
const OVERVIEW_CUSTOMIZE_HEADING_RE = /^(?:customize\s+sections|自定义显示模块|自定义分区)$/i;

const SIDEBAR_NOW_ROW_SELECTOR =
  '[data-testid="conversation-row-sidebar"], [data-testid="conversation-row-history"], [data-testid="inbox-row"], time';

const ATTR_NAMES = ['title', 'placeholder', 'aria-label'] as const;
type TranslatableAttr = (typeof ATTR_NAMES)[number];

const ORIG_ATTR_PREFIX = 'data-agt-i18n-orig-';
const ORIG_ATTR_QUERY = ATTR_NAMES.map(
  (name) => `[${ORIG_ATTR_PREFIX}${name}], [${ORIG_ATTR_PREFIX}${name}-last]`
).join(', ');

const OBSERVER_OPTIONS: MutationObserverInit = {
  childList: true,
  subtree: true,
  characterData: true,
  attributes: true,
  attributeFilter: ['title', 'placeholder', 'aria-label'],
};

function getOrigTextMap(): WeakMap<Text, TextRecord> {
  if (!globalThis.__AGT_I18N_ORIG_TEXT__) {
    globalThis.__AGT_I18N_ORIG_TEXT__ = new WeakMap<Text, TextRecord>();
  }
  return globalThis.__AGT_I18N_ORIG_TEXT__;
}

/**
 * Restores all text nodes and attributes modified by the i18n engine back to original English.
 */
export function restoreAllI18nTranslations(root: ParentNode | null = document.body): void {
  if (!root) return;
  const origTextMap = getOrigTextMap();

  try {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const rec = origTextMap.get(node);
      if (rec) {
        if (node.nodeValue === rec.lastVal) {
          node.nodeValue = rec.origRaw;
        }
        origTextMap.delete(node);
      }
    }

    const attrEls = root.querySelectorAll ? root.querySelectorAll(ORIG_ATTR_QUERY) : [];
    for (let i = 0; i < attrEls.length; i += 1) {
      const el = attrEls[i];
      for (const attr of ATTR_NAMES) {
        const origAttr = `${ORIG_ATTR_PREFIX}${attr}`;
        const lastAttr = `${origAttr}-last`;
        if (el.hasAttribute(origAttr) || el.hasAttribute(lastAttr)) {
          const savedOrig = el.getAttribute(origAttr);
          const savedLast = el.getAttribute(lastAttr);
          const cur = el.getAttribute(attr);
          if (savedOrig !== null && (savedLast === null || cur === savedLast)) {
            el.setAttribute(attr, savedOrig);
          }
          el.removeAttribute(origAttr);
          el.removeAttribute(lastAttr);
        }
      }
    }
  } catch {
    // Ignore detached DOM errors during teardown.
  }
}

function shouldSkipByEntityContext(
  trimmed: string,
  el: Element | null,
  isAttr: boolean
): boolean {
  if (!el || typeof el.closest !== 'function') return false;
  const isTruncatedTooltipMirror =
    isAttr && typeof el.textContent === 'string' && el.textContent.trim() === trimmed;

  if (!isAttr || isTruncatedTooltipMirror) {
    if (
      !BUILTIN_PROJECT_HEADER_LABELS.has(trimmed) &&
      el.closest('[data-testid="project-header"]:not([data-project-icon="archived"])')
    ) {
      return true;
    }
    if (el.closest('[data-testid="conversation-group-header"]')) {
      return true;
    }
    if (
      !BUILTIN_THREAD_TITLE_LABELS.has(trimmed) &&
      el.closest('[data-testid="topic-feed-thread-title"]')
    ) {
      return true;
    }
    if (
      !BUILTIN_BREADCRUMB_LABELS.has(trimmed) &&
      el.closest('a[data-testid="breadcrumb-segment"][href*="project="], span[data-testid="breadcrumb-segment"]')
    ) {
      return true;
    }
  }

  // Avoid translating single-word git branches or project names inside selectors.
  if (
    !/\s/.test(trimmed) &&
    el.closest(
      '[data-testid="branch-pill-trigger"], [data-testid="project-branch-picker"], [data-testid="project-selector-trigger"]'
    )
  ) {
    return true;
  }

  return false;
}

function isOverviewCustomizeMenuItem(el: Element): boolean {
  if (!el.closest('[role="menuitemcheckbox"]')) return false;
  const group = el.closest('[role="group"]');
  if (!group || typeof group.querySelector !== 'function') return false;
  const heading = group.querySelector('[role="presentation"]')?.textContent?.trim() ?? '';
  return OVERVIEW_CUSTOMIZE_HEADING_RE.test(heading);
}

function isAutomationScheduleSentence(el: Element): boolean {
  return (
    el.tagName === 'P' &&
    typeof el.querySelector === 'function' &&
    Boolean(el.querySelector('[data-testid="automation-schedule-value"]'))
  );
}

const NUMERIC_UNIT_SUFFIX_ZH: Readonly<Record<string, string>> = {
  subagent: '个子 Agent',
  subagents: '个子 Agent',
  question: '个问题',
  questions: '个问题',
  selected: '项已选',
  timer: '个计时器',
  timers: '个计时器',
};

function isPrecededByNumberText(textNode: Text | undefined): boolean {
  const prev = textNode?.previousSibling;
  return Boolean(prev && prev.nodeType === 3 && /^\s*\d+\s*$/.test(prev.nodeValue ?? ''));
}

function resolveContextualTranslation(
  raw: string,
  el: Element | null,
  translator: TextTranslator,
  isAttr: boolean,
  textNode?: Text
): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let candidate: string | null = null;

  if (!isAttr && textNode && Object.prototype.hasOwnProperty.call(NUMERIC_UNIT_SUFFIX_ZH, trimmed.toLowerCase())) {
    if (isPrecededByNumberText(textNode)) {
      candidate = raw.replace(trimmed, () => NUMERIC_UNIT_SUFFIX_ZH[trimmed.toLowerCase()]!);
    }
  }

  if (candidate === null && el && typeof el.closest === 'function') {
    if (!isAttr) {
      if (trimmed === 'now' && el.closest(SIDEBAR_NOW_ROW_SELECTOR)) {
        candidate = raw.replace(trimmed, () => '刚刚');
      } else if (trimmed === 'Runs' && isAutomationScheduleSentence(el)) {
        candidate = raw.replace(trimmed, () => '运行于');
      } else if (trimmed === 'in' && isAutomationScheduleSentence(el)) {
        candidate = raw.replace(trimmed, () => '位于');
      }
    }
    if (candidate === null) {
      if (trimmed === 'Plan' && el.closest('[role="dialog"], .settings-modal-container')) {
        candidate = raw.replace(trimmed, () => '订阅方案');
      } else if (trimmed === 'Default' && el.closest('[data-testid="permissions-default-tag"]')) {
        candidate = raw.replace(trimmed, () => '全局默认');
      } else if (
        trimmed === 'View' &&
        el.closest('button') &&
        !el.closest('[aria-haspopup], [role="menuitem"], [role="menu"], header')
      ) {
        candidate = raw.replace(trimmed, () => '查看');
      } else if (
        trimmed === 'New' &&
        !translator.lookupExact(trimmed) &&
        (el.closest('[data-testid="sidecar-new-button"]') ||
          (el.closest('button') &&
            !el.closest(
              '[role="menu"], [role="menuitem"], [role="option"], [data-tooltip-id], [data-testid="customization-new-badge"]'
            )))
      ) {
        candidate = raw.replace(trimmed, () => '新建');
      } else if (trimmed === 'of' && el.closest('[data-testid="context-usage-panel"]')) {
        candidate = raw.replace(trimmed, () => '/');
      } else if (
        trimmed === 'Plugins' &&
        el.closest('[data-testid="plugins-button"], [data-testid="sidebar-navigation-items"]')
      ) {
        candidate = raw.replace(trimmed, () => '插件管理');
      } else {
        const overviewLabel = OVERVIEW_SECTION_LABELS[trimmed];
        if (
          overviewLabel &&
          ((el.closest('[data-testid="overview-panel"]') && !el.closest(OVERVIEW_ITEM_ROW_SELECTOR)) ||
            isOverviewCustomizeMenuItem(el))
        ) {
          candidate = raw.replace(trimmed, () => overviewLabel);
        }
      }
    }
  }

  if (candidate === null) {
    candidate = translator.translate(raw);
  }
  if (candidate === null) return null;
  if (shouldSkipByEntityContext(trimmed, el, isAttr)) return null;
  return candidate;
}

export interface MountI18nOptions {
  baseDict?: Readonly<I18nDict>;
  overrides?: I18nDict;
  onTranslatorReady?: (translator: TextTranslator | null) => void;
}

/**
 * Mounts the incremental DOM i18n engine and returns a cleanup function that disconnects
 * observers and restores all modified text nodes and attributes back to English.
 */
export function mountI18n(options?: MountI18nOptions): () => void {
  const translator = createTextTranslator(options?.baseDict ?? BASE_ZH_CN_DICT, options?.overrides);
  options?.onTranslatorReady?.(translator);
  const origTextMap = getOrigTextMap();
  const immutableTextExclCache = new WeakMap<Element, true>();
  const immutableContainerExclCache = new WeakMap<Element, true>();
  const missTextMap = new WeakMap<Text, { raw: string; parent: Element | null }>();
  const missAttrMap = new WeakMap<Element, Partial<Record<TranslatableAttr, string>>>();

  let observer: MutationObserver | null = null;
  let disposed = false;
  let isMutatingDom = false;
  let pending = false;
  let rafId: number | null = null;
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let dclHandler: (() => void) | null = null;
  const dirtyRoots = new Set<Node>();
  const dirtyAttrEls = new Set<Element>();
  let pendingRootQueue: Node[] = [];
  let pendingRootQueueIdx = 0;
  const FLUSH_TIME_BUDGET_MS = 6;

  // Per-node mutation rate circuit breaker: prevents host-vs-i18n ping-pong loops.
  const MAX_MUTATIONS_PER_WINDOW = 6;
  const MUTATION_WINDOW_MS = 1_000;
  const nodeChurnMap = new WeakMap<Node, { count: number; windowStart: number; tripped: boolean }>();

  const isNodeCircuitTripped = (node: Node): boolean => Boolean(nodeChurnMap.get(node)?.tripped);

  const allowNodeMutation = (node: Node): boolean => {
    const now = Date.now();
    const rec = nodeChurnMap.get(node);
    if (!rec) {
      nodeChurnMap.set(node, { count: 1, windowStart: now, tripped: false });
      return true;
    }
    if (rec.tripped) return false;
    if (now - rec.windowStart > MUTATION_WINDOW_MS) {
      rec.count = 1;
      rec.windowStart = now;
      return true;
    }
    rec.count += 1;
    if (rec.count > MAX_MUTATIONS_PER_WINDOW) {
      rec.tripped = true;
      return false;
    }
    return true;
  };

  const EXCLUDE_CACHE_MAX_DEPTH = 24;

  const findCachedExcludedAncestor = (
    el: Element,
    cache: WeakMap<Element, true>
  ): boolean => {
    let cur: Element | null = el;
    for (let depth = 0; cur && depth < EXCLUDE_CACHE_MAX_DEPTH; depth += 1) {
      if (cache.get(cur) === true) {
        if (el.isConnected) cache.set(el, true);
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  };

  const cacheExcludedPath = (
    el: Element,
    hit: Element,
    cache: WeakMap<Element, true>
  ): void => {
    if (hit.isConnected) cache.set(hit, true);
    let cur: Element | null = el;
    for (let depth = 0; cur && cur !== hit && depth < EXCLUDE_CACHE_MAX_DEPTH; depth += 1) {
      if (cur.isConnected) cache.set(cur, true);
      cur = cur.parentElement;
    }
  };

  const isExcludedElement = (
    el: Element | null,
    batchSafeSet?: Set<Element>,
    batchExclSet?: Set<Element>
  ): boolean => {
    if (!el || el.nodeType !== 1) return true;
    if (findCachedExcludedAncestor(el, immutableTextExclCache)) return true;
    if (batchExclSet && batchExclSet.has(el)) return true;
    if (batchSafeSet && batchSafeSet.has(el)) return false;
    const hit = el.closest(TEXT_IMMUTABLE_EXCLUDE_SELECTOR);
    if (hit) {
      cacheExcludedPath(el, hit, immutableTextExclCache);
      return true;
    }
    const extraHit = el.closest(EXTRA_EXCLUDE_SELECTOR);
    if (extraHit) {
      if (batchExclSet) {
        let cur: Element | null = el;
        for (let d = 0; cur && d < EXCLUDE_CACHE_MAX_DEPTH; d += 1) {
          batchExclSet.add(cur);
          if (cur === extraHit) break;
          cur = cur.parentElement;
        }
      }
      return true;
    }
    if (batchSafeSet) {
      let cur: Element | null = el;
      const body = document.body;
      for (let d = 0; cur && cur !== body && d < 12; d += 1) {
        batchSafeSet.add(cur);
        cur = cur.parentElement;
      }
    }
    return false;
  };

  const canTranslateElementAttrs = (
    el: Element | null,
    batchSafeSet?: Set<Element>,
    batchExclSet?: Set<Element>
  ): boolean => {
    if (!el || el.nodeType !== 1) return false;
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      if (findCachedExcludedAncestor(el, immutableContainerExclCache)) return false;
      const hit = el.closest(CONTAINER_IMMUTABLE_EXCLUDE_SELECTOR);
      if (hit) {
        cacheExcludedPath(el, hit, immutableContainerExclCache);
        return false;
      }
      return !el.closest(EXTRA_EXCLUDE_SELECTOR);
    }
    return !isExcludedElement(el, batchSafeSet, batchExclSet);
  };

  const translateSingleAttr = (el: Element, attrName: TranslatableAttr): void => {
    const cur = el.getAttribute(attrName);
    const origAttr = `${ORIG_ATTR_PREFIX}${attrName}`;
    const lastAttr = `${origAttr}-last`;

    if (!cur) {
      if (el.hasAttribute(origAttr)) el.removeAttribute(origAttr);
      if (el.hasAttribute(lastAttr)) el.removeAttribute(lastAttr);
      const missRec = missAttrMap.get(el);
      if (missRec) delete missRec[attrName];
      return;
    }

    if (attrName === 'aria-label') {
      const trimmedCur = cur.trim();
      if (
        PROTECTED_ARIA_EXACT.has(trimmedCur) ||
        (typeof el.matches === 'function' && el.matches(PROTECTED_ARIA_SELECTORS))
      ) {
        return;
      }
    }

    const savedOrig = el.getAttribute(origAttr);
    const savedLast = el.getAttribute(lastAttr);
    if (savedOrig !== null && savedLast === cur) {
      return;
    }
    if (savedOrig === null && savedLast === null && missAttrMap.get(el)?.[attrName] === cur) {
      return;
    }
    if (isNodeCircuitTripped(el)) return;

    const nextVal = resolveContextualTranslation(cur, el, translator, true);
    if (nextVal !== null && nextVal !== cur) {
      if (!allowNodeMutation(el)) return;
      const missRec = missAttrMap.get(el);
      if (missRec) delete missRec[attrName];
      isMutatingDom = true;
      try {
        if (savedOrig !== cur) el.setAttribute(origAttr, cur);
        if (savedLast !== nextVal) el.setAttribute(lastAttr, nextVal);
        el.setAttribute(attrName, nextVal);
      } finally {
        isMutatingDom = false;
      }
    } else if (nextVal === null) {
      if (savedOrig !== null || savedLast !== null) {
        el.removeAttribute(origAttr);
        el.removeAttribute(lastAttr);
      }
      let missRec = missAttrMap.get(el);
      if (!missRec) {
        missRec = {};
        missAttrMap.set(el, missRec);
      }
      missRec[attrName] = cur;
    }
  };

  const translateElementAttrs = (el: Element): void => {
    if (el.hasAttribute('title')) translateSingleAttr(el, 'title');
    if (el.hasAttribute('placeholder')) translateSingleAttr(el, 'placeholder');
    if (el.hasAttribute('aria-label')) translateSingleAttr(el, 'aria-label');
  };

  const translateTextNode = (node: Text): void => {
    const cur = node.nodeValue;
    if (!cur) return;
    const rec = origTextMap.get(node);
    if (rec && rec.lastVal === cur) return;
    const parent = node.parentElement;
    const prevMiss = missTextMap.get(node);
    if (!rec && prevMiss && prevMiss.raw === cur && prevMiss.parent === parent) return;
    if (isNodeCircuitTripped(node)) return;

    const nextVal = resolveContextualTranslation(cur, parent, translator, false, node);
    if (nextVal !== null) {
      missTextMap.delete(node);
      if (node.nodeValue !== nextVal) {
        if (!allowNodeMutation(node)) return;
        isMutatingDom = true;
        try {
          origTextMap.set(node, { origRaw: cur, lastVal: nextVal });
          node.nodeValue = nextVal;
        } finally {
          isMutatingDom = false;
        }
      } else {
        origTextMap.set(node, { origRaw: cur, lastVal: nextVal });
      }
    } else {
      if (rec) origTextMap.delete(node);
      missTextMap.set(node, { raw: cur, parent });
    }
  };

  const walkerFilter: NodeFilter = {
    acceptNode(node: Node): number {
      if (node.nodeType === 1) {
        const el = node as Element;
        if (immutableTextExclCache.get(el) === true) {
          if (
            (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') &&
            canTranslateElementAttrs(el)
          ) {
            translateElementAttrs(el);
          }
          return NodeFilter.FILTER_REJECT;
        }
        if (typeof el.matches === 'function' && el.matches(FULL_EXCLUDE_SELECTOR)) {
          if (el.isConnected && el.matches(TEXT_IMMUTABLE_EXCLUDE_SELECTOR)) {
            immutableTextExclCache.set(el, true);
          }
          if (
            (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') &&
            canTranslateElementAttrs(el)
          ) {
            translateElementAttrs(el);
          }
          return NodeFilter.FILTER_REJECT;
        }
        translateElementAttrs(el);
        return NodeFilter.FILTER_SKIP;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  };

  const scanRoot = (
    root: Node | null = document.body,
    batchSafeSet?: Set<Element>,
    batchExclSet?: Set<Element>
  ): void => {
    if (!root || disposed) return;
    if (root.nodeType === 3) {
      const textNode = root as Text;
      if (
        textNode.parentElement &&
        !isExcludedElement(textNode.parentElement, batchSafeSet, batchExclSet)
      ) {
        translateTextNode(textNode);
      }
      return;
    }
    if (root.nodeType !== 1) return;

    const el = root as Element;
    if (isExcludedElement(el, batchSafeSet, batchExclSet)) {
      if (
        (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') &&
        canTranslateElementAttrs(el, batchSafeSet, batchExclSet)
      ) {
        translateElementAttrs(el);
      }
      return;
    }

    translateElementAttrs(el);
    const walker = document.createTreeWalker(
      el,
      NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
      walkerFilter
    );
    while (walker.nextNode()) {
      translateTextNode(walker.currentNode as Text);
    }
  };

  const clearScheduledFlush = (): void => {
    pending = false;
    if (rafId !== null) {
      try {
        cancelAnimationFrame(rafId);
      } catch {
        // Ignore missing rAF cancellation in test environments.
      }
      rafId = null;
    }
    if (fallbackTimer !== null) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
  };

  const flushTranslations = (): void => {
    clearScheduledFlush();
    const hasQueuedRoots = pendingRootQueueIdx < pendingRootQueue.length;
    if (disposed || (!hasQueuedRoots && dirtyRoots.size === 0 && dirtyAttrEls.size === 0)) return;

    const readNowMs = (): number =>
      typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();
    const startMs = readNowMs();

    try {
      const batchSafeSet = new Set<Element>();
      const batchExclSet = new Set<Element>();
      if (dirtyAttrEls.size > 0) {
        const attrsBatch = Array.from(dirtyAttrEls);
        dirtyAttrEls.clear();
        for (let i = 0; i < attrsBatch.length; i += 1) {
          const el = attrsBatch[i];
          if (!el || !el.isConnected) continue;
          if (canTranslateElementAttrs(el, batchSafeSet, batchExclSet)) {
            translateElementAttrs(el);
          }
        }
      }

      if (dirtyRoots.size > 0) {
        const incoming = Array.from(dirtyRoots);
        const rootSet = new Set<Node>(incoming);
        dirtyRoots.clear();

        if (pendingRootQueueIdx < pendingRootQueue.length) {
          for (let i = pendingRootQueueIdx; i < pendingRootQueue.length; i += 1) {
            const q = pendingRootQueue[i];
            if (q && q.isConnected) rootSet.add(q);
          }
        }

        const deduped: Node[] = [];
        for (const r of rootSet) {
          if (!r || !r.isConnected) continue;
          let covered = false;
          for (let p = r.parentNode; p; p = p.parentNode) {
            if (rootSet.has(p)) {
              covered = true;
              break;
            }
          }
          if (!covered) {
            deduped.push(r);
          }
        }
        pendingRootQueue = deduped;
        pendingRootQueueIdx = 0;
      }

      let processed = 0;
      while (pendingRootQueueIdx < pendingRootQueue.length) {
        const r = pendingRootQueue[pendingRootQueueIdx];
        pendingRootQueueIdx += 1;
        if (!r || !r.isConnected) continue;
        scanRoot(r, batchSafeSet, batchExclSet);
        processed += 1;
        if (
          pendingRootQueueIdx < pendingRootQueue.length &&
          processed >= 1 &&
          readNowMs() - startMs >= FLUSH_TIME_BUDGET_MS
        ) {
          break;
        }
      }

      if (pendingRootQueueIdx >= pendingRootQueue.length) {
        pendingRootQueue = [];
        pendingRootQueueIdx = 0;
      }
    } finally {
      // Discard mutations produced by our own translation pass so observer never self-triggers.
      observer?.takeRecords?.();
    }

    if (!disposed && (pendingRootQueueIdx < pendingRootQueue.length || dirtyRoots.size > 0 || dirtyAttrEls.size > 0)) {
      scheduleFlush();
    }
  };

  const scheduleFlush = (): void => {
    if (disposed || pending) return;
    pending = true;
    if (typeof requestAnimationFrame === 'function' && !document.hidden) {
      rafId = requestAnimationFrame(flushTranslations);
    } else {
      fallbackTimer = setTimeout(flushTranslations, 80);
    }
  };

  const startObserving = (): void => {
    if (disposed || !document.body) return;
    scanRoot(document.body);

    observer = new MutationObserver((mutations) => {
      if (disposed || isMutatingDom) return;
      const batchSafeSet = new Set<Element>();
      const batchExclSet = new Set<Element>();
      for (let i = 0; i < mutations.length; i += 1) {
        const m = mutations[i];
        if (m.type === 'characterData') {
          const target = m.target as Text;
          if (target.parentElement && !isExcludedElement(target.parentElement, batchSafeSet, batchExclSet)) {
            dirtyRoots.add(target);
          }
        } else if (m.type === 'attributes') {
          const target = m.target;
          if (target.nodeType === 1 && canTranslateElementAttrs(target as Element, batchSafeSet, batchExclSet)) {
            dirtyAttrEls.add(target as Element);
          }
        } else if (m.type === 'childList' && m.addedNodes.length > 0) {
          if (m.target.nodeType === 1 && isExcludedElement(m.target as Element, batchSafeSet, batchExclSet)) {
            continue;
          }
          for (let j = 0; j < m.addedNodes.length; j += 1) {
            const added = m.addedNodes[j];
            if (added.nodeType === 3) {
              dirtyRoots.add(added);
            } else if (added.nodeType === 1) {
              const addedEl = added as Element;
              if (
                !isExcludedElement(addedEl, batchSafeSet, batchExclSet) ||
                ((addedEl.tagName === 'INPUT' || addedEl.tagName === 'TEXTAREA') &&
                  canTranslateElementAttrs(addedEl, batchSafeSet, batchExclSet))
              ) {
                dirtyRoots.add(addedEl);
              }
            }
          }
        }
      }
      if (dirtyRoots.size > 0 || dirtyAttrEls.size > 0) {
        scheduleFlush();
      }
    });

    observer.observe(document.body, OBSERVER_OPTIONS);
  };

  if (document.body) {
    startObserving();
  } else {
    dclHandler = () => {
      dclHandler = null;
      startObserving();
    };
    window.addEventListener('DOMContentLoaded', dclHandler, { once: true });
  }

  return () => {
    disposed = true;
    clearScheduledFlush();
    dirtyRoots.clear();
    dirtyAttrEls.clear();
    pendingRootQueue = [];
    pendingRootQueueIdx = 0;
    if (dclHandler) {
      window.removeEventListener('DOMContentLoaded', dclHandler);
      dclHandler = null;
    }
    if (observer) {
      try {
        observer.disconnect();
      } catch {
        // Ignore observer disconnect errors.
      }
      observer = null;
    }
    options?.onTranslatorReady?.(null);
    restoreAllI18nTranslations(document.body);
  };
}
