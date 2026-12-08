import {
  findOverviewScrollContainer,
  OVERVIEW_SECTION_ATTR,
  SELECTORS,
} from '../../host/adapter.ts';
import { subscribeBodyChildList } from '../../host/dom-bus.ts';

export const OVERVIEW_COLLAPSED_STORAGE_KEY = 'agt:overview:collapsedSections';

const TOP_ACTION_ROW_SELECTOR = '[data-testid^="overview-panel-row-"]';
const ITEM_ROW_SELECTOR =
  '[data-testid="artifact-row"], [data-testid="changed-file-row"], [data-testid^="accumulated-item-"], [data-testid="subagent-node"], [role="listitem"], li';
const USER_GRACE_MS = 300;
const RETRY_VERIFY_MS = 60;
const MIN_RECLICK_INTERVAL_MS = 80;
const LOOP_WINDOW_MS = 1_000;
const LOOP_MAX_CLICKS = 4;
const LOOP_COOLDOWN_MS = 3_000;
const BLOCK_BODY_TAGS = new Set(['DIV', 'UL', 'OL', 'SECTION', 'NAV']);

const CANONICAL_SECTION_KEYS: Readonly<Record<string, string>> = {
  'background tasks': 'background_tasks',
  后台任务: 'background_tasks',
  artifacts: 'artifacts',
  输出产物: 'artifacts',
  生成产物: 'artifacts',
  产物: 'artifacts',
  'modified files': 'modified_files',
  变更文件: 'modified_files',
  'skills used': 'skills_used',
  调用技能: 'skills_used',
  subagents: 'subagents',
  子智能体: 'subagents',
  子代理: 'subagents',
  goals: 'goals',
  任务目标: 'goals',
  documents: 'documents',
  关联文档: 'documents',
  links: 'links',
  关联链接: 'links',
};

export interface NativeOverviewSection {
  sectionEl: HTMLElement;
  headerBtn: HTMLElement;
  key: string;
}

export interface MountOverviewCollapseLockOptions {
  generation?: number;
}

function readStorage(): Set<string> {
  const out = new Set<string>();
  try {
    const raw = window.localStorage?.getItem(OVERVIEW_COLLAPSED_STORAGE_KEY);
    if (!raw) return out;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (k && v) out.add(k);
      }
    }
  } catch {
    // Ignore restricted or malformed storage.
  }
  return out;
}

function writeStorage(keys: ReadonlySet<string>): void {
  try {
    const obj: Record<string, 1> = {};
    for (const k of keys) {
      obj[k] = 1;
    }
    window.localStorage?.setItem(OVERVIEW_COLLAPSED_STORAGE_KEY, JSON.stringify(obj));
  } catch {
    // Ignore quota or restricted storage errors.
  }
}

function extractHeaderLabelText(headerBtn: HTMLElement): string {
  const parts: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      const txt = (node.nodeValue || '').replace(/\s+/g, ' ').trim();
      if (txt && !/^\d+$/.test(txt)) parts.push(txt);
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    if (el.getAttribute('aria-hidden') === 'true') return;
    if (el.tagName === 'SVG' || el.tagName === 'svg') return;
    const childNodes = el.childNodes;
    if (childNodes && childNodes.length > 0) {
      for (let i = 0; i < childNodes.length; i += 1) {
        walk(childNodes[i]!);
      }
    } else {
      const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt && !/^\d+$/.test(txt)) parts.push(txt);
    }
  };
  walk(headerBtn);
  const raw = parts.join(' ').trim() || (headerBtn.textContent || '');
  return raw
    .replace(/(?:\s*\(\d+\)|\s+\d+)\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Resolves a language- and count-independent key for a native Overview collapsible section.
 */
export function resolveNativeOverviewSectionKey(
  sectionEl: HTMLElement,
  headerBtn: HTMLElement
): string | null {
  const label = extractHeaderLabelText(headerBtn);
  const lower = label.toLowerCase();
  const canonical = CANONICAL_SECTION_KEYS[lower] ?? CANONICAL_SECTION_KEYS[label];
  if (canonical) return canonical;

  const tid = sectionEl.getAttribute('data-testid')?.trim();
  if (tid) return `tid:${tid}`;

  if (lower && lower.length <= 48) return `lbl:${lower}`;
  return null;
}

function findHeaderToggleButton(sectionEl: HTMLElement): HTMLElement | null {
  const firstChild = sectionEl.firstElementChild;
  if (!firstChild || !(firstChild instanceof HTMLElement)) return null;

  const isValidHeaderBtn = (el: HTMLElement): boolean => {
    if (el.tagName !== 'BUTTON' && el.getAttribute('role') !== 'button') return false;
    if (el.closest(ITEM_ROW_SELECTOR)) return false;
    return true;
  };

  if (isValidHeaderBtn(firstChild)) {
    return firstChild;
  }

  const headerButtons = Array.from(
    firstChild.querySelectorAll<HTMLElement>('button, [role="button"]')
  ).filter(isValidHeaderBtn);
  if (headerButtons.length === 0) return null;

  const ariaBtn = headerButtons.find(
    (b) => b.hasAttribute('aria-expanded') || b.hasAttribute('data-panel-open')
  );
  if (ariaBtn) return ariaBtn;

  const labeledBtn = headerButtons.find((b) => extractHeaderLabelText(b).length > 0);
  return labeledBtn ?? headerButtons[0] ?? null;
}

/**
 * Resolves a native collapsible section descriptor from a direct child of Overview's scroll container.
 */
export function inspectNativeOverviewSection(sectionEl: Element): NativeOverviewSection | null {
  if (!(sectionEl instanceof HTMLElement)) return null;
  if (sectionEl.hasAttribute(OVERVIEW_SECTION_ATTR)) return null;
  if (sectionEl.querySelector(TOP_ACTION_ROW_SELECTOR)) return null;

  const headerBtn = findHeaderToggleButton(sectionEl);
  if (!headerBtn) return null;

  const key = resolveNativeOverviewSectionKey(sectionEl, headerBtn);
  if (!key) return null;

  return { sectionEl, headerBtn, key };
}

function readExplicitExpandedAttr(el: HTMLElement | null): boolean | null {
  if (!el) return null;
  if (el.hasAttribute('data-ending-style')) return false;
  const aria = el.getAttribute('aria-expanded');
  if (aria === 'true') return true;
  if (aria === 'false') return false;

  const dataState = el.getAttribute('data-state');
  if (dataState === 'open') return true;
  if (dataState === 'closed') return false;

  if (el.hasAttribute('data-panel-open') || el.hasAttribute('data-open')) return true;
  if (el.hasAttribute('data-panel-closed') || el.hasAttribute('data-closed')) return false;
  return null;
}

function isVisibleBodyElement(ch: Element, requireBlockAndNonNumeric: boolean): boolean {
  if (!(ch instanceof HTMLElement)) return false;
  if (
    ch.hidden ||
    ch.hasAttribute('hidden') ||
    ch.hasAttribute('data-closed') ||
    ch.hasAttribute('data-ending-style')
  ) {
    return false;
  }
  if (ch.style?.display === 'none') return false;
  if (requireBlockAndNonNumeric && !BLOCK_BODY_TAGS.has(ch.tagName)) return false;
  if (ch.querySelector(ITEM_ROW_SELECTOR)) return true;
  const txt = (ch.textContent || '').trim();
  if (requireBlockAndNonNumeric) {
    return txt.length > 0 && !/^\d+$/.test(txt);
  }
  return ch.children.length > 0 || txt.length > 0;
}

/**
 * Determines whether a native Overview collapsible section is currently expanded.
 */
export function isNativeOverviewSectionExpanded(
  sectionEl: HTMLElement,
  headerBtn: HTMLElement
): boolean {
  const fromBtn = readExplicitExpandedAttr(headerBtn);
  if (fromBtn !== null) return fromBtn;

  const fromSection = readExplicitExpandedAttr(sectionEl);
  if (fromSection !== null) return fromSection;

  const headerParent =
    headerBtn.parentElement && headerBtn.parentElement !== sectionEl
      ? headerBtn.parentElement
      : null;
  const fromParent = readExplicitExpandedAttr(headerParent);
  if (fromParent !== null) return fromParent;

  // Fallback for React conditional-mount sections: check visible non-header siblings inside sectionEl.
  const headerRoot =
    headerBtn.parentElement === sectionEl ? headerBtn : sectionEl.firstElementChild;
  const children = sectionEl.children;
  for (let i = 0; i < children.length; i += 1) {
    const ch = children[i];
    if (!ch || ch === headerRoot) continue;
    if (isVisibleBodyElement(ch, false)) {
      return true;
    }
  }

  // Fallback when sectionEl wraps both header and body inside a single vertical container.
  if (
    children.length === 1 &&
    headerRoot instanceof HTMLElement &&
    headerRoot !== headerBtn
  ) {
    const cls = typeof headerRoot.className === 'string' ? headerRoot.className : '';
    const isHorizontalHeaderRow = cls.includes('items-center') && !cls.includes('flex-col');
    if (!isHorizontalHeaderRow) {
      let innerHeaderRoot: Element | null = headerBtn;
      while (innerHeaderRoot && innerHeaderRoot.parentElement !== headerRoot) {
        innerHeaderRoot = innerHeaderRoot.parentElement;
      }
      const innerChildren = headerRoot.children;
      for (let i = 0; i < innerChildren.length; i += 1) {
        const ch = innerChildren[i];
        if (!ch || ch === innerHeaderRoot) continue;
        if (isVisibleBodyElement(ch, true)) {
          return true;
        }
      }
    }
  }

  return false;
}

function listNativeOverviewSections(doc: Document): NativeOverviewSection[] {
  const panels = doc.querySelectorAll<HTMLElement>(SELECTORS.overviewPanel);
  const out: NativeOverviewSection[] = [];
  for (let i = 0; i < panels.length; i += 1) {
    const panel = panels[i];
    if (!panel || !panel.isConnected) continue;
    const container = findOverviewScrollContainer(panel);
    const children = container.children;
    for (let j = 0; j < children.length; j += 1) {
      const child = children[j];
      if (!child) continue;
      const info = inspectNativeOverviewSection(child);
      if (info) out.push(info);
    }
  }
  return out;
}

interface LoopGuard {
  windowStartMs: number;
  count: number;
  cooldownUntilMs: number;
  lastClickAtMs: number;
}

/**
 * Remembers user-collapsed native Overview sections (Background Tasks, Artifacts, Modified Files,
 * Skills Used, etc.) in localStorage and re-collapses them if the host auto-expands them.
 */
export function mountOverviewCollapseLock(
  opts: MountOverviewCollapseLockOptions = {}
): () => void {
  let disposed = false;
  let enforceRafId: number | null = null;
  let syntheticClickBtn: HTMLElement | null = null;
  const collapsedKeys = readStorage();
  const userActionAt = new Map<string, number>();
  const loopGuards = new Map<string, LoopGuard>();
  const pendingVerifyByKey = new Map<string, number>();

  const isStale = (): boolean =>
    disposed || (opts.generation !== undefined && globalThis.__AGT_GEN__ !== opts.generation);

  const canAutoCollapse = (key: string, nowMs: number): boolean => {
    const guard = loopGuards.get(key);
    if (!guard) return true;
    if (nowMs < guard.cooldownUntilMs) return false;
    if (nowMs - guard.lastClickAtMs < MIN_RECLICK_INTERVAL_MS) return false;
    if (nowMs - guard.windowStartMs > LOOP_WINDOW_MS) {
      guard.windowStartMs = nowMs;
      guard.count = 0;
      return true;
    }
    if (guard.count >= LOOP_MAX_CLICKS) {
      guard.cooldownUntilMs = nowMs + LOOP_COOLDOWN_MS;
      return false;
    }
    return true;
  };

  const recordAutoCollapse = (key: string, nowMs: number): void => {
    let guard = loopGuards.get(key);
    if (!guard || nowMs - guard.windowStartMs > LOOP_WINDOW_MS) {
      guard = { windowStartMs: nowMs, count: 1, cooldownUntilMs: 0, lastClickAtMs: nowMs };
      loopGuards.set(key, guard);
      return;
    }
    guard.count += 1;
    guard.lastClickAtMs = nowMs;
    if (guard.count >= LOOP_MAX_CLICKS) {
      guard.cooldownUntilMs = nowMs + LOOP_COOLDOWN_MS;
    }
  };

  const enforceCollapsedSections = () => {
    if (isStale() || collapsedKeys.size === 0) return;
    const nowMs = Date.now();
    const sections = listNativeOverviewSections(document);
    for (let i = 0; i < sections.length; i += 1) {
      const sec = sections[i]!;
      if (!collapsedKeys.has(sec.key)) continue;
      if (nowMs - (userActionAt.get(sec.key) ?? 0) < USER_GRACE_MS) continue;
      if (!isNativeOverviewSectionExpanded(sec.sectionEl, sec.headerBtn)) continue;
      if (!canAutoCollapse(sec.key, nowMs)) continue;

      recordAutoCollapse(sec.key, nowMs);
      syntheticClickBtn = sec.headerBtn;
      try {
        sec.headerBtn.click();
      } catch {
        // Ignore transient detached host button errors.
      } finally {
        syntheticClickBtn = null;
      }
    }
  };

  const scheduleEnforce = () => {
    if (isStale() || collapsedKeys.size === 0 || enforceRafId !== null) return;
    enforceRafId = window.requestAnimationFrame(() => {
      enforceRafId = null;
      enforceCollapsedSections();
    });
  };

  const findClickedNativeSection = (target: EventTarget | null): NativeOverviewSection | null => {
    if (!(target instanceof Element)) return null;
    const panel = target.closest<HTMLElement>(SELECTORS.overviewPanel);
    if (!panel) return null;
    const btn = target.closest<HTMLElement>('button, [role="button"]');
    if (!btn || btn.closest(ITEM_ROW_SELECTOR)) return null;

    const container = findOverviewScrollContainer(panel);
    let cur: HTMLElement | null = btn;
    while (cur && cur.parentElement && cur.parentElement !== container) {
      cur = cur.parentElement;
    }
    if (!cur || cur.parentElement !== container) return null;
    const info = inspectNativeOverviewSection(cur);
    if (!info || info.headerBtn !== btn) return null;
    return info;
  };

  const scheduleVerifyTimer = (key: string, delayMs: number, fn: () => void) => {
    const prev = pendingVerifyByKey.get(key);
    if (prev !== undefined) {
      window.clearTimeout(prev);
      pendingVerifyByKey.delete(key);
    }
    const timerId = window.setTimeout(() => {
      if (pendingVerifyByKey.get(key) === timerId) {
        pendingVerifyByKey.delete(key);
      }
      fn();
    }, delayMs);
    pendingVerifyByKey.set(key, timerId);
  };

  const handleUserToggle = (info: NativeOverviewSection) => {
    const { key, sectionEl, headerBtn } = info;
    const beforeExpanded = isNativeOverviewSectionExpanded(sectionEl, headerBtn);
    userActionAt.set(key, Date.now());
    loopGuards.delete(key);

    const commitObservedState = (allowRetry: boolean) => {
      if (isStale()) return;
      const live =
        sectionEl.isConnected && headerBtn.isConnected
          ? info
          : (listNativeOverviewSections(document).find((s) => s.key === key) ?? null);
      if (!live) {
        userActionAt.delete(key);
        return;
      }
      const afterExpanded = isNativeOverviewSectionExpanded(live.sectionEl, live.headerBtn);
      if (afterExpanded === beforeExpanded) {
        if (allowRetry) {
          scheduleVerifyTimer(key, RETRY_VERIFY_MS, () => commitObservedState(false));
        }
        return;
      }
      userActionAt.delete(key);
      if (!afterExpanded) {
        collapsedKeys.add(key);
      } else {
        collapsedKeys.delete(key);
      }
      writeStorage(collapsedKeys);
    };

    scheduleVerifyTimer(key, 0, () => commitObservedState(true));
  };

  const onCaptureClick = (ev: Event) => {
    if (isStale()) return;
    const info = findClickedNativeSection(ev.target);
    if (!info) return;
    if (syntheticClickBtn && info.headerBtn === syntheticClickBtn) return;
    handleUserToggle(info);
  };

  const onCaptureKeydown = (ev: Event) => {
    if (isStale()) return;
    const kev = ev as KeyboardEvent;
    if (kev.key !== 'Enter' && kev.key !== ' ') return;
    const info = findClickedNativeSection(ev.target);
    if (!info || info.headerBtn.tagName === 'BUTTON') return;
    handleUserToggle(info);
  };

  document.addEventListener('click', onCaptureClick, true);
  document.addEventListener('keydown', onCaptureKeydown, true);

  const unsubDom = subscribeBodyChildList(
    (mutations) => {
      if (isStale() || collapsedKeys.size === 0 || enforceRafId !== null) return;
      for (let i = 0; i < mutations.length; i += 1) {
        const m = mutations[i];
        if (!m) continue;
        const target = m.target;
        if (target instanceof Element) {
          if (target.closest(SELECTORS.overviewPanel)) {
            scheduleEnforce();
            return;
          }
          for (let j = 0; j < m.addedNodes.length; j += 1) {
            const n = m.addedNodes[j];
            if (
              n instanceof Element &&
              (n.matches(SELECTORS.overviewPanel) ||
                n.matches(SELECTORS.overviewPanelHost) ||
                (n.childElementCount > 0 && Boolean(n.querySelector(SELECTORS.overviewPanel))))
            ) {
              scheduleEnforce();
              return;
            }
          }
        }
      }
    },
    { ignoreStreamingContent: true, ignoreFloatingAndSidebar: true }
  );

  // Enforce immediately on mount if an overview panel is already open with remembered collapsed sections.
  scheduleEnforce();

  return () => {
    disposed = true;
    document.removeEventListener('click', onCaptureClick, true);
    document.removeEventListener('keydown', onCaptureKeydown, true);
    unsubDom();
    if (enforceRafId !== null) {
      window.cancelAnimationFrame(enforceRafId);
      enforceRafId = null;
    }
    for (const id of pendingVerifyByKey.values()) {
      window.clearTimeout(id);
    }
    pendingVerifyByKey.clear();
  };
}
