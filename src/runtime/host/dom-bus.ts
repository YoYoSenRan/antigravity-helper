const STREAMING_CONTENT_SELECTOR =
  '[data-testid="agent-response"], [data-markdown-root], [data-testid="user-message-content"], [data-agt-i18n-ignore="true"], #agt-toolbar-card, #agt-toolbar-btn, #agt-menu, #agt-pet-stage, #agt-ambient-stage, #agt-composer-rim, #agt-overview-progress, #agt-op-popover, #agt-home-seat, #agt-home-popover, #agt-home-tip, #agt-wallpaper-root';
const STREAMING_CACHE_MAX_DEPTH = 20;

export type BodyChildListListener = (mutations: readonly MutationRecord[]) => void;

export interface SubscribeBodyChildListOptions {
  /** Skip mutations whose target lies inside streaming chat turns (default: true). */
  ignoreStreamingContent?: boolean;
}

interface SubscriberEntry {
  listener: BodyChildListListener;
  ignoreStreamingContent: boolean;
}

let activeBody: Node | null = null;
let activeObserverCtor: typeof MutationObserver | null = null;
let activeObserver: MutationObserver | null = null;
const subscribers = new Set<SubscriberEntry>();
const streamingSubtreeCache = new WeakSet<Element>();

function isInsideStreamingContent(node: Node | null | undefined): boolean {
  if (!node || node.nodeType !== 1) return false;
  const el = node as Element;

  let cur: Element | null = el;
  for (let depth = 0; cur && depth < STREAMING_CACHE_MAX_DEPTH; depth += 1) {
    if (streamingSubtreeCache.has(cur)) {
      if (el.isConnected) streamingSubtreeCache.add(el);
      return true;
    }
    cur = cur.parentElement;
  }

  if (typeof el.closest !== 'function') return false;
  const hit = el.closest(STREAMING_CONTENT_SELECTOR);
  if (!hit) return false;

  if (hit.isConnected) streamingSubtreeCache.add(hit);
  cur = el;
  for (let depth = 0; cur && cur !== hit && depth < STREAMING_CACHE_MAX_DEPTH; depth += 1) {
    if (cur.isConnected) streamingSubtreeCache.add(cur);
    cur = cur.parentElement;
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
          if (rec && !isInsideStreamingContent(rec.target)) {
            nonStreaming.push(rec);
          }
        }
      }
      if (nonStreaming.length === 0) continue;
      payload = nonStreaming;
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

const ROOT_HTML_ATTR_FILTER = ['class', 'style', 'data-agt-theme', 'data-agt-perf-relief'];
const ROOT_BODY_ATTR_FILTER = ['class'];
const SPLIT_OVERLAY_ATTR_FILTER = ['data-split-overlaid', 'inert', 'aria-hidden'];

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
