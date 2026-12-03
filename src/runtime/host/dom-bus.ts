const STREAMING_CONTENT_SELECTOR =
  '[data-testid="agent-response"], [data-markdown-root], [data-testid="user-message-content"]';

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
  for (let depth = 0; cur && depth < 6; depth += 1) {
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
  for (let depth = 0; cur && cur !== hit && depth < 6; depth += 1) {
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
