import baseZhCnDict from '../../i18n/zh-CN.json' with { type: 'json' };
import {
  createTextTranslator,
  type I18nDict,
  type TextTranslator,
} from '../../shared/i18n.ts';

export const BASE_ZH_CN_DICT: Readonly<I18nDict> = Object.freeze({ ...baseZhCnDict });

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
  '#agt-op-popover',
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
]);

const BUILTIN_PROJECT_HEADER_LABELS: ReadonlySet<string> = new Set(['Standalone', 'Archived']);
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
const OVERVIEW_CUSTOMIZE_HEADING_RE = /^(?:customize\s+sections|自定义显示模块)$/i;

const THINKING_EFFORT_LABELS: Readonly<Record<string, string>> = {
  Minimal: '极简',
  Low: '低',
  Medium: '中',
  High: '高',
  Extra: '极高',
  'Extra High': '极高',
  Max: '最高',
};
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

function isModelEffortElement(el: Element): boolean {
  if (el.closest('[data-testid="model-selector-trigger"], [data-testid="model-selector-effort-option"]')) {
    return true;
  }
  const prev = el.previousElementSibling;
  if (prev && typeof prev.getAttribute === 'function') {
    return prev.getAttribute('data-testid') === 'model-selector-effort-group';
  }
  return false;
}

function isAutomationScheduleSentence(el: Element): boolean {
  return (
    el.tagName === 'P' &&
    typeof el.querySelector === 'function' &&
    Boolean(el.querySelector('[data-testid="automation-schedule-value"]'))
  );
}

function resolveContextualTranslation(
  raw: string,
  el: Element | null,
  translator: TextTranslator,
  isAttr: boolean
): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (shouldSkipByEntityContext(trimmed, el, isAttr)) return null;

  if (el && typeof el.closest === 'function') {
    if (!isAttr) {
      const effortLabel = THINKING_EFFORT_LABELS[trimmed];
      if (effortLabel && isModelEffortElement(el)) {
        return raw.replace(trimmed, () => effortLabel);
      }
      if (trimmed === 'now' && el.closest(SIDEBAR_NOW_ROW_SELECTOR)) {
        return raw.replace(trimmed, () => '刚刚');
      }
      if (trimmed === 'Runs' && isAutomationScheduleSentence(el)) {
        return raw.replace(trimmed, () => '运行于');
      }
      if (trimmed === 'in' && isAutomationScheduleSentence(el)) {
        return raw.replace(trimmed, () => '位于');
      }
    }
    if (trimmed === 'Plan' && el.closest('[role="dialog"], .settings-modal-container')) {
      return raw.replace(trimmed, () => '订阅方案');
    }
    if (trimmed === 'Default' && el.closest('[data-testid="permissions-default-tag"]')) {
      return raw.replace(trimmed, () => '全局默认');
    }
    if (
      trimmed === 'View' &&
      el.closest('button') &&
      !el.closest('[aria-haspopup], [role="menuitem"], [role="menu"], header')
    ) {
      return raw.replace(trimmed, () => '查看');
    }
    if (
      trimmed === 'New' &&
      !translator.lookupExact(trimmed) &&
      (el.closest('[data-testid="sidecar-new-button"]') ||
        (el.closest('button') &&
          !el.closest(
            '[role="menu"], [role="menuitem"], [role="option"], [data-tooltip-id], [data-testid="customization-new-badge"]'
          )))
    ) {
      return raw.replace(trimmed, () => '新建');
    }
    if (trimmed === 'of' && el.closest('[data-testid="context-usage-panel"]')) {
      return raw.replace(trimmed, () => '/');
    }
    const overviewLabel = OVERVIEW_SECTION_LABELS[trimmed];
    if (
      overviewLabel &&
      ((el.closest('[data-testid="overview-panel"]') && !el.closest(OVERVIEW_ITEM_ROW_SELECTOR)) ||
        isOverviewCustomizeMenuItem(el))
    ) {
      return raw.replace(trimmed, () => overviewLabel);
    }
  }

  return translator.translate(raw);
}

export interface MountI18nOptions {
  baseDict?: Readonly<I18nDict>;
  overrides?: I18nDict;
}

/**
 * Mounts the incremental DOM i18n engine and returns a cleanup function that disconnects
 * observers and restores all modified text nodes and attributes back to English.
 */
export function mountI18n(options?: MountI18nOptions): () => void {
  const translator = createTextTranslator(options?.baseDict ?? BASE_ZH_CN_DICT, options?.overrides);
  const origTextMap = getOrigTextMap();
  const immutableTextExclCache = new WeakMap<Element, true>();
  const immutableContainerExclCache = new WeakMap<Element, true>();

  let observer: MutationObserver | null = null;
  let disposed = false;
  let isMutatingDom = false;
  let pending = false;
  let rafId: number | null = null;
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let dclHandler: (() => void) | null = null;
  const dirtyRoots = new Set<Node>();
  const dirtyAttrEls = new Set<Element>();

  // Per-node mutation rate circuit breaker: prevents host-vs-i18n ping-pong loops.
  const MAX_MUTATIONS_PER_WINDOW = 6;
  const MUTATION_WINDOW_MS = 1_000;
  const nodeChurnMap = new WeakMap<Node, { count: number; windowStart: number; tripped: boolean }>();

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

  const findCachedExcludedAncestor = (
    el: Element,
    cache: WeakMap<Element, true>
  ): boolean => {
    let cur: Element | null = el;
    for (let depth = 0; cur && depth < 6; depth += 1) {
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
    for (let depth = 0; cur && cur !== hit && depth < 6; depth += 1) {
      if (cur.isConnected) cache.set(cur, true);
      cur = cur.parentElement;
    }
  };

  const isExcludedElement = (el: Element | null, batchSafeSet?: Set<Element>): boolean => {
    if (!el || el.nodeType !== 1) return true;
    if (findCachedExcludedAncestor(el, immutableTextExclCache)) return true;
    if (batchSafeSet && batchSafeSet.has(el)) return false;
    const hit = el.closest(TEXT_IMMUTABLE_EXCLUDE_SELECTOR);
    if (hit) {
      cacheExcludedPath(el, hit, immutableTextExclCache);
      return true;
    }
    if (el.closest(EXTRA_EXCLUDE_SELECTOR)) {
      return true;
    }
    if (batchSafeSet) batchSafeSet.add(el);
    return false;
  };

  const canTranslateElementAttrs = (el: Element | null, batchSafeSet?: Set<Element>): boolean => {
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
    return !isExcludedElement(el, batchSafeSet);
  };

  const translateSingleAttr = (el: Element, attrName: TranslatableAttr): void => {
    const cur = el.getAttribute(attrName);
    const origAttr = `${ORIG_ATTR_PREFIX}${attrName}`;
    const lastAttr = `${origAttr}-last`;

    if (!cur) {
      if (el.hasAttribute(origAttr)) el.removeAttribute(origAttr);
      if (el.hasAttribute(lastAttr)) el.removeAttribute(lastAttr);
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

    const nextVal = resolveContextualTranslation(cur, el, translator, true);
    if (nextVal !== null && nextVal !== cur) {
      if (!allowNodeMutation(el)) return;
      isMutatingDom = true;
      try {
        if (savedOrig !== cur) el.setAttribute(origAttr, cur);
        if (savedLast !== nextVal) el.setAttribute(lastAttr, nextVal);
        el.setAttribute(attrName, nextVal);
      } finally {
        isMutatingDom = false;
      }
    } else if (nextVal === null && (savedOrig !== null || savedLast !== null)) {
      el.removeAttribute(origAttr);
      el.removeAttribute(lastAttr);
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

    const nextVal = resolveContextualTranslation(cur, node.parentElement, translator, false);
    if (nextVal !== null) {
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
    } else if (rec) {
      origTextMap.delete(node);
    }
  };

  const walkerFilter: NodeFilter = {
    acceptNode(node: Node): number {
      if (node.nodeType === 1) {
        const el = node as Element;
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

  const scanRoot = (root: Node | null = document.body): void => {
    if (!root || disposed) return;
    if (root.nodeType === 3) {
      const textNode = root as Text;
      if (textNode.parentElement && !isExcludedElement(textNode.parentElement)) {
        translateTextNode(textNode);
      }
      return;
    }
    if (root.nodeType !== 1) return;

    const el = root as Element;
    if (isExcludedElement(el)) {
      if ((el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') && canTranslateElementAttrs(el)) {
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
    if (disposed || (dirtyRoots.size === 0 && dirtyAttrEls.size === 0)) return;

    try {
      if (dirtyAttrEls.size > 0) {
        const attrsBatch = Array.from(dirtyAttrEls);
        dirtyAttrEls.clear();
        const batchSafeSet = new Set<Element>();
        for (let i = 0; i < attrsBatch.length; i += 1) {
          const el = attrsBatch[i];
          if (!el || !el.isConnected) continue;
          if (canTranslateElementAttrs(el, batchSafeSet)) {
            translateElementAttrs(el);
          }
        }
      }

      if (dirtyRoots.size === 0) return;

      if (dirtyRoots.size > 200) {
        dirtyRoots.clear();
        scanRoot(document.body);
        return;
      }

      const roots = Array.from(dirtyRoots);
      const rootSet = new Set<Node>(roots);
      dirtyRoots.clear();

      for (let i = 0; i < roots.length; i += 1) {
        const r = roots[i];
        if (!r || !r.isConnected) continue;
        let covered = false;
        for (let p = r.parentNode; p; p = p.parentNode) {
          if (rootSet.has(p)) {
            covered = true;
            break;
          }
        }
        if (!covered) {
          scanRoot(r);
        }
      }
    } finally {
      // Discard mutations produced by our own translation pass so observer never self-triggers.
      observer?.takeRecords?.();
    }
  };

  const scheduleFlush = (): void => {
    if (disposed || pending) return;
    pending = true;
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(flushTranslations);
    }
    fallbackTimer = setTimeout(flushTranslations, 80);
  };

  const startObserving = (): void => {
    if (disposed || !document.body) return;
    scanRoot(document.body);

    observer = new MutationObserver((mutations) => {
      if (disposed || isMutatingDom) return;
      const batchSafeSet = new Set<Element>();
      for (let i = 0; i < mutations.length; i += 1) {
        const m = mutations[i];
        if (m.type === 'characterData') {
          const target = m.target as Text;
          if (target.parentElement && !isExcludedElement(target.parentElement, batchSafeSet)) {
            dirtyRoots.add(target);
          }
        } else if (m.type === 'attributes') {
          const target = m.target;
          if (target.nodeType === 1 && canTranslateElementAttrs(target as Element, batchSafeSet)) {
            dirtyAttrEls.add(target as Element);
          }
        } else if (m.type === 'childList' && m.addedNodes.length > 0) {
          if (m.target.nodeType === 1 && isExcludedElement(m.target as Element, batchSafeSet)) {
            continue;
          }
          for (let j = 0; j < m.addedNodes.length; j += 1) {
            const added = m.addedNodes[j];
            if (added.nodeType === 1 || added.nodeType === 3) {
              dirtyRoots.add(added);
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
    restoreAllI18nTranslations(document.body);
  };
}
