const STREAMING_CONTENT_SELECTOR =
  '[data-testid="agent-response"], [data-markdown-root], [data-testid="user-message-content"], .xterm, [data-agt-i18n-ignore="true"], #agt-toolbar-card, #agt-toolbar-btn, #agt-menu, #agt-pet-stage, #agt-ambient-stage, #agt-composer-rim, #agt-overview-progress, #agt-home-seat, #agt-home-popover, #agt-home-tip, #agt-wallpaper-root, #agt-input-assist-toast';
const FLOATING_PORTAL_SELECTOR =
  '[data-base-ui-portal], [data-floating-ui-portal], [data-radix-popper-content-wrapper], [role="tooltip"], [role="listbox"], #a11y-live-announcer';
const SIDEBAR_LIST_SELECTOR = '[data-testid="conversation-list-sidebar"]';
const FLOATING_OR_SIDEBAR_SELECTOR = `${FLOATING_PORTAL_SELECTOR}, ${SIDEBAR_LIST_SELECTOR}`;
const STREAMING_CACHE_MAX_DEPTH = 20;

const LAYOUT_TRANSITION_PROPS = new Set([
  'width',
  'height',
  'transform',
  'left',
  'right',
  'top',
  'bottom',
  'margin-left',
  'margin-right',
  'padding-left',
  'padding-right',
  'flex-basis',
]);

export type BodyChildListListener = (mutations: readonly MutationRecord[]) => void;

export interface SubscribeBodyChildListOptions {
  /** Skip mutations whose target lies inside streaming chat turns (default: true). */
  ignoreStreamingContent?: boolean;
  /** Skip mutations inside the sidebar conversation list or floating body portals (default: false). */
  ignoreFloatingAndSidebar?: boolean;
}

interface SubscriberEntry {
  listener: BodyChildListListener;
  ignoreStreamingContent: boolean;
  ignoreFloatingAndSidebar: boolean;
}

let activeBody: Node | null = null;
let activeObserverCtor: typeof MutationObserver | null = null;
let activeObserver: MutationObserver | null = null;
const subscribers = new Set<SubscriberEntry>();
const streamingSubtreeCache = new WeakSet<Element>();
const floatingOrSidebarSubtreeCache = new WeakSet<Element>();

function isInsideCachedSelector(
  node: Node | null | undefined,
  selector: string,
  cache: WeakSet<Element>
): boolean {
  if (!node || node.nodeType !== 1) return false;
  const el = node as Element;

  let cur: Element | null = el;
  for (let depth = 0; cur && depth < STREAMING_CACHE_MAX_DEPTH; depth += 1) {
    if (cache.has(cur)) {
      if (el.isConnected) cache.add(el);
      return true;
    }
    cur = cur.parentElement;
  }

  if (typeof el.closest !== 'function') return false;
  const hit = el.closest(selector);
  if (!hit) return false;

  if (hit.isConnected) cache.add(hit);
  const docBody = typeof document !== 'undefined' ? document.body : null;
  const docEl = typeof document !== 'undefined' ? document.documentElement : null;
  cur = el;
  for (let depth = 0; cur && cur !== hit && depth < STREAMING_CACHE_MAX_DEPTH; depth += 1) {
    if (cur === docBody || cur === docEl) break;
    if (cur.isConnected) cache.add(cur);
    cur = cur.parentElement;
  }
  return true;
}

function isInsideStreamingContent(node: Node | null | undefined): boolean {
  return isInsideCachedSelector(node, STREAMING_CONTENT_SELECTOR, streamingSubtreeCache);
}

function isInsideFloatingOrSidebar(node: Node | null | undefined): boolean {
  return isInsideCachedSelector(node, FLOATING_OR_SIDEBAR_SELECTOR, floatingOrSidebarSubtreeCache);
}

function isFloatingOrPluginOverlayNode(node: Node | null | undefined): boolean {
  if (!node) return false;
  if (node.nodeType === 3 || node.nodeType === 8) return true;
  if (node.nodeType !== 1) return false;
  const el = node as Element;
  if (typeof el.matches === 'function') {
    if (el.matches(FLOATING_OR_SIDEBAR_SELECTOR) || el.matches(STREAMING_CONTENT_SELECTOR)) {
      return true;
    }
  }
  if (typeof el.getAttribute === 'function') {
    if (
      el.getAttribute('data-base-ui-portal') !== null ||
      el.getAttribute('data-floating-ui-portal') !== null ||
      el.getAttribute('data-radix-popper-content-wrapper') !== null ||
      el.getAttribute('data-base-ui-focus-guard') !== null ||
      el.getAttribute('data-agt-i18n-ignore') === 'true'
    ) {
      return true;
    }
    const role = el.getAttribute('role');
    if (role === 'tooltip' || role === 'listbox') return true;
    const id = el.getAttribute('id') || (el as HTMLElement).id || '';
    if (id === 'a11y-live-announcer' || id.startsWith('agt-')) return true;
  }
  return false;
}

function isFloatingOrSidebarMutation(rec: MutationRecord, body: Node | null): boolean {
  const target = rec.target;
  if (body && target === body) {
    const added = rec.addedNodes;
    const removed = rec.removedNodes;
    const addedLen = added?.length ?? 0;
    const removedLen = removed?.length ?? 0;
    if (addedLen + removedLen === 0) return false;
    for (let i = 0; i < addedLen; i += 1) {
      if (!isFloatingOrPluginOverlayNode(added[i])) return false;
    }
    for (let i = 0; i < removedLen; i += 1) {
      if (!isFloatingOrPluginOverlayNode(removed[i])) return false;
    }
    return true;
  }
  return isInsideFloatingOrSidebar(target);
}

/**
 * Returns false for non-layout CSS transitions and transitions originating inside floating portals,
 * plugin overlays, or sidebar-row transforms so composer overlays skip unrelated hover reflows.
 */
export function isRelevantLayoutTransition(e: TransitionEvent | null | undefined): boolean {
  const prop = e?.propertyName ?? '';
  if (prop && !LAYOUT_TRANSITION_PROPS.has(prop)) {
    return false;
  }
  const target = e?.target as Node | null | undefined;
  if (target && target.nodeType === 1) {
    const el = target as Element;
    if (isInsideStreamingContent(el)) {
      return false;
    }
    if (typeof el.closest === 'function') {
      if (el.closest(FLOATING_PORTAL_SELECTOR)) {
        return false;
      }
      if (prop === 'transform' && el.closest(SIDEBAR_LIST_SELECTOR)) {
        return false;
      }
    }
  }
  return true;
}

function disconnectObserver(): void {
  if (activeObserver) {
    try {
      activeObserver.disconnect();
    } catch {
      // Ignore disconnect errors in mocked environments.
    }
    activeObserver = null;
  }
  activeBody = null;
  activeObserverCtor = null;
}

function dispatchMutations(mutations: MutationRecord[]): void {
  if (subscribers.size === 0 || mutations.length === 0) return;

  let nonStreaming: MutationRecord[] | null = null;
  let nonFloatingAll: MutationRecord[] | null = null;
  let nonStreamingAndLayout: MutationRecord[] | null = null;
  const streamMemo = new Map<Node, boolean>();
  const floatMemo = new Map<Node, boolean>();
  const entries = Array.from(subscribers);

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!subscribers.has(entry)) continue;

    let payload: readonly MutationRecord[] = mutations;
    if (entry.ignoreStreamingContent) {
      if (nonStreaming === null) {
        nonStreaming = [];
        for (let m = 0; m < mutations.length; m += 1) {
          const rec = mutations[m];
          if (!rec) continue;
          let hit = streamMemo.get(rec.target);
          if (hit === undefined) {
            hit = isInsideStreamingContent(rec.target);
            streamMemo.set(rec.target, hit);
          }
          if (!hit) nonStreaming.push(rec);
        }
      }
      if (nonStreaming.length === 0) continue;
      if (entry.ignoreFloatingAndSidebar) {
        if (nonStreamingAndLayout === null) {
          nonStreamingAndLayout = [];
          for (let m = 0; m < nonStreaming.length; m += 1) {
            const rec = nonStreaming[m];
            if (!rec) continue;
            let hit: boolean | undefined;
            if (activeBody && rec.target === activeBody) {
              hit = isFloatingOrSidebarMutation(rec, activeBody);
            } else {
              hit = floatMemo.get(rec.target);
              if (hit === undefined) {
                hit = isInsideFloatingOrSidebar(rec.target);
                floatMemo.set(rec.target, hit);
              }
            }
            if (!hit) nonStreamingAndLayout.push(rec);
          }
        }
        if (nonStreamingAndLayout.length === 0) continue;
        payload = nonStreamingAndLayout;
      } else {
        payload = nonStreaming;
      }
    } else if (entry.ignoreFloatingAndSidebar) {
      if (nonFloatingAll === null) {
        nonFloatingAll = [];
        for (let m = 0; m < mutations.length; m += 1) {
          const rec = mutations[m];
          if (!rec) continue;
          let hit: boolean | undefined;
          if (activeBody && rec.target === activeBody) {
            hit = isFloatingOrSidebarMutation(rec, activeBody);
          } else {
            hit = floatMemo.get(rec.target);
            if (hit === undefined) {
              hit = isInsideFloatingOrSidebar(rec.target);
              floatMemo.set(rec.target, hit);
            }
          }
          if (!hit) nonFloatingAll.push(rec);
        }
      }
      if (nonFloatingAll.length === 0) continue;
      payload = nonFloatingAll;
    }

    try {
      entry.listener(payload);
    } catch {
      // Isolate individual subscriber failures so other features stay healthy.
    }
  }
}

function ensureObserverAttached(): void {
  const body = typeof document !== 'undefined' ? document.body : null;
  const ObserverCtor = typeof MutationObserver === 'function' ? MutationObserver : null;

  if (!body || !ObserverCtor) {
    disconnectObserver();
    return;
  }

  if (activeObserver && activeBody === body && activeObserverCtor === ObserverCtor) {
    return;
  }

  disconnectObserver();
  try {
    const observer = new ObserverCtor((mutations) => {
      dispatchMutations(mutations);
    });
    observer.observe(body, { childList: true, subtree: true });
    activeObserver = observer;
    activeBody = body;
    activeObserverCtor = ObserverCtor;
  } catch {
    disconnectObserver();
  }
}

/**
 * Subscribes to `document.body` childList subtree mutations via a single shared MutationObserver.
 * Streaming chat turn mutations are filtered once per batch before fan-out.
 */
export function subscribeBodyChildList(
  listener: BodyChildListListener,
  options?: SubscribeBodyChildListOptions
): () => void {
  const entry: SubscriberEntry = {
    listener,
    ignoreStreamingContent: options?.ignoreStreamingContent !== false,
    ignoreFloatingAndSidebar: options?.ignoreFloatingAndSidebar === true,
  };
  subscribers.add(entry);
  ensureObserverAttached();

  let active = true;
  return () => {
    if (!active) return;
    active = false;
    subscribers.delete(entry);
    if (subscribers.size === 0) {
      disconnectObserver();
    }
  };
}

/**
 * Returns the active subscriber count (primarily for diagnostics and tests).
 */
export function getBodyChildListSubscriberCount(): number {
  return subscribers.size;
}

export const BROWSER_HOLE_BODY_ATTRS = [
  'data-has-browser-hole',
  'data-has-drawer-browser-hole',
  'data-has-three-layer-browser-hole',
] as const;

const ROOT_HTML_ATTR_FILTER = ['class', 'style', 'data-agt-theme', 'data-agt-wallpaper-hole'];
const ROOT_BODY_ATTR_FILTER = ['class', ...BROWSER_HOLE_BODY_ATTRS];
const SPLIT_OVERLAY_ATTR_FILTER = ['data-split-overlaid', 'inert', 'aria-hidden'];

export function hasActiveBrowserHole(): boolean {
  const body = typeof document !== 'undefined' ? document.body : null;
  if (!body || typeof body.getAttribute !== 'function') return false;
  for (let i = 0; i < BROWSER_HOLE_BODY_ATTRS.length; i += 1) {
    if (body.getAttribute(BROWSER_HOLE_BODY_ATTRS[i]!) === 'true') return true;
  }
  return document.documentElement?.getAttribute('data-agt-wallpaper-hole') === '1';
}

export type RootAttributeListener = (records: readonly MutationRecord[]) => void;

export interface SubscribeRootAttributesOptions {
  htmlAttributes?: readonly string[];
  bodyAttributes?: readonly string[];
}

interface RootAttrSubscriberEntry {
  listener: RootAttributeListener;
  htmlAttrs: ReadonlySet<string> | null;
  bodyAttrs: ReadonlySet<string> | null;
}

let activeRootDocEl: Element | null = null;
let activeRootBody: Element | null = null;
let activeRootObserverCtor: typeof MutationObserver | null = null;
let activeRootObserver: MutationObserver | null = null;
const rootAttrSubscribers = new Set<RootAttrSubscriberEntry>();

function disconnectRootAttrObserver(): void {
  if (activeRootObserver) {
    try {
      activeRootObserver.disconnect();
    } catch {
      // Ignore disconnect errors in mocked environments.
    }
    activeRootObserver = null;
  }
  activeRootDocEl = null;
  activeRootBody = null;
  activeRootObserverCtor = null;
}

function dispatchRootAttrMutations(records: MutationRecord[]): void {
  if (rootAttrSubscribers.size === 0) return;
  const docEl = typeof document !== 'undefined' ? document.documentElement : null;
  const body = typeof document !== 'undefined' ? document.body : null;
  const entries = Array.from(rootAttrSubscribers);

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (!rootAttrSubscribers.has(entry)) continue;

    if (records.length === 0) {
      try {
        entry.listener(records);
      } catch {
        // Isolate subscriber errors.
      }
      continue;
    }

    let matched: MutationRecord[] | null = null;
    for (let r = 0; r < records.length; r += 1) {
      const rec = records[r];
      if (!rec) continue;
      const attr = rec.attributeName ?? '';
      const target = rec.target;
      const hitHtml =
        entry.htmlAttrs !== null &&
        (target === docEl || (target == null && !body)) &&
        (!attr || entry.htmlAttrs.has(attr));
      const hitBody =
        entry.bodyAttrs !== null &&
        body !== null &&
        target === body &&
        (!attr || entry.bodyAttrs.has(attr));
      if (hitHtml || hitBody) {
        if (!matched) matched = [];
        matched.push(rec);
      }
    }

    if (matched && matched.length > 0) {
      try {
        entry.listener(matched);
      } catch {
        // Isolate subscriber errors.
      }
    }
  }
}

function ensureRootAttrObserverAttached(): void {
  const docEl = typeof document !== 'undefined' ? document.documentElement : null;
  const body = typeof document !== 'undefined' ? document.body : null;
  const ObserverCtor = typeof MutationObserver === 'function' ? MutationObserver : null;

  if ((!docEl && !body) || !ObserverCtor) {
    disconnectRootAttrObserver();
    return;
  }

  if (
    activeRootObserver &&
    activeRootDocEl === docEl &&
    activeRootBody === body &&
    activeRootObserverCtor === ObserverCtor
  ) {
    return;
  }

  disconnectRootAttrObserver();
  try {
    const observer = new ObserverCtor((records) => {
      dispatchRootAttrMutations(records);
    });
    if (docEl) {
      observer.observe(docEl, {
        attributes: true,
        attributeFilter: ROOT_HTML_ATTR_FILTER,
      });
    }
    if (body) {
      observer.observe(body, {
        attributes: true,
        attributeFilter: ROOT_BODY_ATTR_FILTER,
      });
    }
    activeRootObserver = observer;
    activeRootDocEl = docEl;
    activeRootBody = body;
    activeRootObserverCtor = ObserverCtor;
  } catch {
    disconnectRootAttrObserver();
  }
}

/**
 * Subscribes to filtered attribute mutations on `document.documentElement` and `document.body`
 * via a single shared MutationObserver (used by theme, ambient, and pet palette sync).
 */
export function subscribeRootAttributes(
  listener: RootAttributeListener,
  options?: SubscribeRootAttributesOptions
): () => void {
  const htmlList = options?.htmlAttributes;
  const bodyList = options?.bodyAttributes;
  const entry: RootAttrSubscriberEntry = {
    listener,
    htmlAttrs: htmlList ? (htmlList.length > 0 ? new Set(htmlList) : null) : new Set(ROOT_HTML_ATTR_FILTER),
    bodyAttrs: bodyList ? (bodyList.length > 0 ? new Set(bodyList) : null) : new Set(ROOT_BODY_ATTR_FILTER),
  };
  rootAttrSubscribers.add(entry);
  ensureRootAttrObserverAttached();

  let active = true;
  return () => {
    if (!active) return;
    active = false;
    rootAttrSubscribers.delete(entry);
    if (rootAttrSubscribers.size === 0) {
      disconnectRootAttrObserver();
    }
  };
}

export function getRootAttributeSubscriberCount(): number {
  return rootAttrSubscribers.size;
}

export interface SplitOverlayWatcher {
  syncTargets: (targets: readonly HTMLElement[]) => void;
  dispose: () => void;
}

let activeSplitObserver: MutationObserver | null = null;
let activeSplitObserverCtor: typeof MutationObserver | null = null;
let observedSplitTargets = new WeakSet<HTMLElement>();
const splitOverlayListeners = new Set<() => void>();

function disconnectSplitOverlayObserver(): void {
  if (activeSplitObserver) {
    try {
      activeSplitObserver.disconnect();
    } catch {
      // Ignore disconnect errors in mocked environments.
    }
    activeSplitObserver = null;
  }
  activeSplitObserverCtor = null;
  observedSplitTargets = new WeakSet<HTMLElement>();
}

function ensureSplitOverlayObserver(): MutationObserver | null {
  const ObserverCtor = typeof MutationObserver === 'function' ? MutationObserver : null;
  if (!ObserverCtor) {
    disconnectSplitOverlayObserver();
    return null;
  }
  if (activeSplitObserver && activeSplitObserverCtor === ObserverCtor) {
    return activeSplitObserver;
  }
  disconnectSplitOverlayObserver();
  try {
    const observer = new ObserverCtor(() => {
      for (const listener of Array.from(splitOverlayListeners)) {
        if (!splitOverlayListeners.has(listener)) continue;
        try {
          listener();
        } catch {
          // Isolate listener failures.
        }
      }
    });
    activeSplitObserver = observer;
    activeSplitObserverCtor = ObserverCtor;
    return observer;
  } catch {
    disconnectSplitOverlayObserver();
    return null;
  }
}

/**
 * Lazily shares one MutationObserver across composer overlays watching split-pane occlusion attributes.
 * Instantiates zero observers in single-pane layouts where no split overlay targets exist.
 */
export function createSharedSplitOverlayWatcher(listener: () => void): SplitOverlayWatcher {
  splitOverlayListeners.add(listener);
  let active = true;
  return {
    syncTargets(targets) {
      if (!active || targets.length === 0) return;
      const observer = ensureSplitOverlayObserver();
      if (!observer) return;
      for (let i = 0; i < targets.length; i += 1) {
        const target = targets[i];
        if (!target || observedSplitTargets.has(target)) continue;
        observedSplitTargets.add(target);
        try {
          observer.observe(target, {
            attributes: true,
            attributeFilter: SPLIT_OVERLAY_ATTR_FILTER,
          });
        } catch {
          // Ignore transient observer attach errors.
        }
      }
    },
    dispose() {
      if (!active) return;
      active = false;
      splitOverlayListeners.delete(listener);
      if (splitOverlayListeners.size === 0) {
        disconnectSplitOverlayObserver();
      }
    },
  };
}
