import assert from 'node:assert/strict';
import test from 'node:test';
import {
  inspectNativeOverviewSection,
  isNativeOverviewSectionExpanded,
  mountOverviewCollapseLock,
  OVERVIEW_COLLAPSED_STORAGE_KEY,
  resolveNativeOverviewSectionKey,
} from '../../src/runtime/features/overview/collapse.ts';
import { OVERVIEW_SECTION_ATTR } from '../../src/runtime/host/adapter.ts';
import { getBodyChildListSubscriberCount } from '../../src/runtime/host/dom-bus.ts';

class MockTextNode {
  readonly nodeType = 3;
  nodeValue: string;
  parentElement: MockEl | null = null;

  constructor(value: string) {
    this.nodeValue = value;
  }

  get textContent(): string {
    return this.nodeValue;
  }
}

class MockEl {
  readonly nodeType = 1;
  readonly tagName: string;
  parentElement: MockEl | null = null;
  readonly childNodes: Array<MockEl | MockTextNode> = [];
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  readonly style: Record<string, string> = {};
  hidden = false;
  clickCount = 0;
  private onNativeClick: (() => void) | null = null;
  private rootDoc: MockDoc | null = null;

  constructor(tag: string, doc: MockDoc | null = null) {
    this.tagName = tag.toUpperCase();
    this.rootDoc = doc;
  }

  setDoc(doc: MockDoc): void {
    this.rootDoc = doc;
    for (const ch of this.childNodes) {
      if (ch instanceof MockEl) ch.setDoc(doc);
    }
  }

  get isConnected(): boolean {
    let cur: MockEl | null = this;
    while (cur) {
      if (cur.tagName === 'BODY') return true;
      cur = cur.parentElement;
    }
    return false;
  }

  get className(): string {
    return this.attrs.get('class') ?? '';
  }

  set className(val: string) {
    this.attrs.set('class', val);
  }

  get classList() {
    return {
      contains: (cls: string) => this.className.split(/\s+/).includes(cls),
    };
  }

  get children(): MockEl[] {
    return this.childNodes.filter((n): n is MockEl => n instanceof MockEl);
  }

  get firstElementChild(): MockEl | null {
    return this.children[0] ?? null;
  }

  get textContent(): string {
    return this.childNodes.map((n) => n.textContent).join('');
  }

  set textContent(val: string) {
    this.childNodes.length = 0;
    if (val) {
      const t = new MockTextNode(val);
      t.parentElement = this;
      this.childNodes.push(t);
    }
  }

  append(...nodes: Array<MockEl | MockTextNode | string>): void {
    for (const raw of nodes) {
      const node = typeof raw === 'string' ? new MockTextNode(raw) : raw;
      if (node.parentElement) {
        const idx = node.parentElement.childNodes.indexOf(node);
        if (idx >= 0) node.parentElement.childNodes.splice(idx, 1);
      }
      node.parentElement = this;
      if (node instanceof MockEl && this.rootDoc) node.setDoc(this.rootDoc);
      this.childNodes.push(node);
    }
  }

  removeChild(node: MockEl | MockTextNode): void {
    const idx = this.childNodes.indexOf(node);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      node.parentElement = null;
    }
  }

  remove(): void {
    this.parentElement?.removeChild(this);
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attrs.has(name) ? (this.attrs.get(name) ?? null) : null;
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  setClickHandler(fn: () => void): void {
    this.onNativeClick = fn;
  }

  matches(selector: string): boolean {
    return selector
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .some((part) => this.matchesSingle(part));
  }

  private matchesSingle(sel: string): boolean {
    let rest = sel.trim();
    if (!rest) return false;
    const tagMatch = rest.match(/^([a-zA-Z][a-zA-Z0-9-]*)/);
    if (tagMatch) {
      if (this.tagName !== tagMatch[1]!.toUpperCase()) return false;
      rest = rest.slice(tagMatch[0].length);
    }
    while (rest.length > 0) {
      const attrMatch = rest.match(/^\[([a-zA-Z0-9_-]+)(?:(\^?=)"([^"]*)")?\]/);
      if (attrMatch) {
        const [, attr, op, expected] = attrMatch;
        const actual = this.getAttribute(attr!);
        if (!op) {
          if (actual === null) return false;
        } else if (op === '=') {
          if (actual !== expected) return false;
        } else if (op === '^=') {
          if (actual === null || !actual.startsWith(expected!)) return false;
        }
        rest = rest.slice(attrMatch[0].length);
        continue;
      }
      const classMatch = rest.match(/^\.([a-zA-Z0-9_-]+)/);
      if (classMatch) {
        if (!this.classList.contains(classMatch[1]!)) return false;
        rest = rest.slice(classMatch[0].length);
        continue;
      }
      return false;
    }
    return true;
  }

  closest(selector: string): MockEl | null {
    let cur: MockEl | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector: string): MockEl[] {
    const out: MockEl[] = [];
    const walk = (el: MockEl) => {
      for (const ch of el.children) {
        if (ch.matches(selector)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): MockEl | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  click(): void {
    this.clickCount += 1;
    // Mirror DOM event flow: capture on document runs BEFORE target handler.
    this.rootDoc?.dispatchCapture('click', { target: this });
    this.onNativeClick?.();
  }
}

class MockDoc {
  readonly body: MockEl;
  readonly captureListeners = new Map<string, Set<(ev: unknown) => void>>();

  constructor() {
    this.body = new MockEl('body', this);
  }

  querySelectorAll(sel: string): MockEl[] {
    return this.body.querySelectorAll(sel);
  }

  querySelector(sel: string): MockEl | null {
    return this.body.querySelector(sel);
  }

  addEventListener(type: string, fn: (ev: unknown) => void, capture?: boolean): void {
    if (!capture) return;
    let set = this.captureListeners.get(type);
    if (!set) {
      set = new Set();
      this.captureListeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void, capture?: boolean): void {
    if (!capture) return;
    this.captureListeners.get(type)?.delete(fn);
  }

  dispatchCapture(type: string, ev: unknown): void {
    const set = this.captureListeners.get(type);
    if (!set) return;
    for (const fn of Array.from(set)) {
      fn(ev);
    }
  }
}

interface MockEnv {
  doc: MockDoc;
  storage: Map<string, string>;
  flushRaf: () => void;
  emitMutations: (records: Array<{ target: MockEl; addedNodes?: MockEl[]; removedNodes?: MockEl[] }>) => void;
  restore: () => void;
}

function createMockEnv(initialStorage: Record<string, string> = {}): MockEnv {
  const orig = {
    document: globalThis.document,
    window: globalThis.window,
    HTMLElement: globalThis.HTMLElement,
    Element: globalThis.Element,
    MutationObserver: globalThis.MutationObserver,
  };

  const doc = new MockDoc();
  const storage = new Map<string, string>(Object.entries(initialStorage));
  const rafQueue = new Map<number, () => void>();
  let nextRafId = 1;
  const observers: Array<{ cb: (records: MutationRecord[]) => void }> = [];

  class FakeObserver {
    private cb: (records: MutationRecord[]) => void;
    constructor(cb: (records: MutationRecord[]) => void) {
      this.cb = cb;
      observers.push({ cb });
    }
    observe() {}
    disconnect() {
      const idx = observers.findIndex((o) => o.cb === this.cb);
      if (idx >= 0) observers.splice(idx, 1);
    }
    takeRecords() {
      return [];
    }
  }

  const fakeWin = {
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => {
        storage.set(k, String(v));
      },
      removeItem: (k: string) => {
        storage.delete(k);
      },
    },
    requestAnimationFrame: (cb: () => void) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      rafQueue.delete(id);
    },
    setTimeout: (fn: () => void, ms?: number) =>
      globalThis.setTimeout(fn, ms) as unknown as number,
    clearTimeout: (id: number) => {
      globalThis.clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
    },
  };

  Object.assign(globalThis, {
    document: doc,
    window: fakeWin,
    HTMLElement: MockEl,
    Element: MockEl,
    MutationObserver: FakeObserver,
  });

  return {
    doc,
    storage,
    flushRaf: () => {
      const entries = Array.from(rafQueue.entries());
      rafQueue.clear();
      for (const [, cb] of entries) {
        cb();
      }
    },
    emitMutations: (records) => {
      const payload = records.map(
        (r) =>
          ({
            type: 'childList',
            target: r.target,
            addedNodes: r.addedNodes ?? [],
            removedNodes: r.removedNodes ?? [],
          }) as unknown as MutationRecord
      );
      for (const obs of Array.from(observers)) {
        obs.cb(payload);
      }
    },
    restore: () => {
      Object.assign(globalThis, orig);
    },
  };
}

function buildOverviewPanel(doc: MockDoc): { panel: MockEl; scrollContainer: MockEl } {
  const panel = new MockEl('div', doc);
  panel.setAttribute('data-testid', 'overview-panel');
  const scrollContainer = new MockEl('div', doc);
  scrollContainer.className = 'flex flex-col overflow-y-auto divide-y';
  panel.append(scrollContainer);
  doc.body.append(panel);
  return { panel, scrollContainer };
}

interface MockCollapsibleSection {
  sectionEl: MockEl;
  headerBtn: MockEl;
  setExpanded: (expanded: boolean) => void;
  isExpanded: () => boolean;
}

function addNativeSection(
  doc: MockDoc,
  scrollContainer: MockEl,
  opts: {
    label: string;
    count: number;
    expanded: boolean;
    mode?: 'aria' | 'conditional' | 'stubborn';
    testId?: string;
    delayMs?: number;
  }
): MockCollapsibleSection {
  const mode = opts.mode ?? 'aria';
  const sectionEl = new MockEl('div', doc);
  sectionEl.className = 'p-1';
  if (opts.testId) sectionEl.setAttribute('data-testid', opts.testId);

  const headerBtn = new MockEl('button', doc);
  const labelSpan = new MockEl('span', doc);
  labelSpan.textContent = opts.label;
  const countSpan = new MockEl('span', doc);
  countSpan.textContent = String(opts.count);
  headerBtn.append(labelSpan, countSpan);
  sectionEl.append(headerBtn);

  let expanded = opts.expanded;
  let bodyEl: MockEl | null = null;

  const syncDom = () => {
    if (mode === 'aria' || mode === 'stubborn') {
      headerBtn.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    }
    if (expanded) {
      if (!bodyEl) {
        bodyEl = new MockEl('div', doc);
        const item = new MockEl('div', doc);
        item.setAttribute('data-testid', 'artifact-row');
        const itemBtn = new MockEl('button', doc);
        itemBtn.textContent = 'Item 1';
        item.append(itemBtn);
        bodyEl.append(item);
        sectionEl.append(bodyEl);
      }
    } else if (bodyEl) {
      bodyEl.remove();
      bodyEl = null;
    }
  };

  syncDom();

  headerBtn.setClickHandler(() => {
    if (mode === 'stubborn') return;
    const apply = () => {
      expanded = !expanded;
      syncDom();
    };
    if (opts.delayMs && opts.delayMs > 0) {
      globalThis.setTimeout(apply, opts.delayMs);
    } else {
      apply();
    }
  });

  scrollContainer.append(sectionEl);
  return {
    sectionEl,
    headerBtn,
    setExpanded: (next: boolean) => {
      expanded = next;
      syncDom();
    },
    isExpanded: () => expanded,
  };
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => globalThis.setTimeout(resolve, ms));
}

test('resolveNativeOverviewSectionKey normalizes bilingual labels, counts, SVGs, and fallbacks', () => {
  const env = createMockEnv();
  try {
    const makeBtn = (parts: Array<{ tag: string; text: string; attrs?: Record<string, string> }>) => {
      const btn = new MockEl('button', env.doc);
      for (const p of parts) {
        const el = new MockEl(p.tag, env.doc);
        if (p.attrs) {
          for (const [k, v] of Object.entries(p.attrs)) el.setAttribute(k, v);
        }
        el.textContent = p.text;
        btn.append(el);
      }
      return btn as unknown as HTMLElement;
    };

    const sec = new MockEl('div', env.doc) as unknown as HTMLElement;

    assert.equal(
      resolveNativeOverviewSectionKey(
        sec,
        makeBtn([
          { tag: 'svg', text: 'icon' },
          { tag: 'span', text: 'Background Tasks' },
          { tag: 'span', text: '28' },
        ])
      ),
      'background_tasks'
    );
    assert.equal(
      resolveNativeOverviewSectionKey(
        sec,
        makeBtn([
          { tag: 'span', text: '后台任务' },
          { tag: 'span', text: '28' },
        ])
      ),
      'background_tasks'
    );
    assert.equal(
      resolveNativeOverviewSectionKey(
        sec,
        makeBtn([
          { tag: 'span', text: '输出产物' },
          { tag: 'span', text: '9' },
        ])
      ),
      'artifacts'
    );
    assert.equal(
      resolveNativeOverviewSectionKey(sec, makeBtn([{ tag: 'span', text: 'Artifacts (9)' }])),
      'artifacts'
    );
    assert.equal(
      resolveNativeOverviewSectionKey(
        sec,
        makeBtn([
          { tag: 'span', text: '变更文件' },
          { tag: 'span', text: '5' },
        ])
      ),
      'modified_files'
    );
    assert.equal(
      resolveNativeOverviewSectionKey(
        sec,
        makeBtn([
          { tag: 'span', text: '调用技能' },
          { tag: 'span', text: '4' },
        ])
      ),
      'skills_used'
    );

    const singleTextBtn = new MockEl('button', env.doc);
    singleTextBtn.textContent = 'Background Tasks 12';
    assert.equal(
      resolveNativeOverviewSectionKey(sec, singleTextBtn as unknown as HTMLElement),
      'background_tasks'
    );

    const customSec = new MockEl('div', env.doc);
    customSec.setAttribute('data-testid', 'overview-accumulated-section-custom');
    assert.equal(
      resolveNativeOverviewSectionKey(
        customSec as unknown as HTMLElement,
        makeBtn([{ tag: 'span', text: 'Custom Group' }])
      ),
      'tid:overview-accumulated-section-custom'
    );

    const labelFallbackBtn = makeBtn([{ tag: 'span', text: 'Deploy Logs' }]);
    assert.equal(resolveNativeOverviewSectionKey(sec, labelFallbackBtn), 'lbl:deploy logs');
  } finally {
    env.restore();
  }
});

test('inspectNativeOverviewSection ignores plugin sections and top action rows, and detects expanded state variants', () => {
  const env = createMockEnv();
  try {
    const { scrollContainer } = buildOverviewPanel(env.doc);

    // Top action row group must be ignored
    const topActions = new MockEl('div', env.doc);
    const reviewBtn = new MockEl('button', env.doc);
    reviewBtn.setAttribute('data-testid', 'overview-panel-row-review');
    reviewBtn.textContent = '代码审查';
    topActions.append(reviewBtn);
    scrollContainer.append(topActions);
    assert.equal(inspectNativeOverviewSection(topActions as unknown as Element), null);

    // Plugin injected section must be ignored
    const pluginSec = new MockEl('section', env.doc);
    pluginSec.setAttribute(OVERVIEW_SECTION_ATTR, 'progress');
    const pluginBtn = new MockEl('button', env.doc);
    pluginBtn.textContent = '任务进度';
    pluginSec.append(pluginBtn);
    scrollContainer.append(pluginSec);
    assert.equal(inspectNativeOverviewSection(pluginSec as unknown as Element), null);

    // Collapsed horizontal header row (single child wrapping button + numeric pill) must report false
    const horizSec = new MockEl('div', env.doc);
    const horizRow = new MockEl('div', env.doc);
    horizRow.className = 'flex items-center justify-between';
    const horizBtn = new MockEl('button', env.doc);
    horizBtn.textContent = '后台任务';
    const horizPill = new MockEl('span', env.doc);
    horizPill.textContent = '28';
    horizRow.append(horizBtn, horizPill);
    horizSec.append(horizRow);
    scrollContainer.append(horizSec);
    assert.equal(
      isNativeOverviewSectionExpanded(
        horizSec as unknown as HTMLElement,
        horizBtn as unknown as HTMLElement
      ),
      false
    );

    // Single vertical wrapper holding header button + expanded body div must report true
    const vertSec = new MockEl('div', env.doc);
    const vertWrap = new MockEl('div', env.doc);
    vertWrap.className = 'flex flex-col';
    const vertBtn = new MockEl('button', env.doc);
    vertBtn.textContent = '变更文件';
    const vertBody = new MockEl('div', env.doc);
    vertBody.textContent = 'src/runtime/index.ts';
    vertWrap.append(vertBtn, vertBody);
    vertSec.append(vertWrap);
    scrollContainer.append(vertSec);
    assert.equal(
      isNativeOverviewSectionExpanded(
        vertSec as unknown as HTMLElement,
        vertBtn as unknown as HTMLElement
      ),
      true
    );

    // Radix data-state attribute support
    const radixSec = new MockEl('div', env.doc);
    const radixBtn = new MockEl('button', env.doc);
    radixBtn.setAttribute('data-state', 'closed');
    radixBtn.textContent = '输出产物';
    radixSec.append(radixBtn);
    assert.equal(
      isNativeOverviewSectionExpanded(
        radixSec as unknown as HTMLElement,
        radixBtn as unknown as HTMLElement
      ),
      false
    );
    radixBtn.setAttribute('data-state', 'open');
    assert.equal(
      isNativeOverviewSectionExpanded(
        radixSec as unknown as HTMLElement,
        radixBtn as unknown as HTMLElement
      ),
      true
    );
  } finally {
    env.restore();
  }
});

test('mountOverviewCollapseLock remembers collapsed sections, re-collapses host auto-expansions, and honors manual expand', async () => {
  const env = createMockEnv();
  let dispose: (() => void) | null = null;
  let dispose2: (() => void) | null = null;
  try {
    const { scrollContainer } = buildOverviewPanel(env.doc);
    const bgTasks = addNativeSection(env.doc, scrollContainer, {
      label: '后台任务',
      count: 28,
      expanded: true,
      mode: 'aria',
    });
    const artifacts = addNativeSection(env.doc, scrollContainer, {
      label: '输出产物',
      count: 9,
      expanded: true,
      mode: 'conditional',
    });

    dispose = mountOverviewCollapseLock();
    env.flushRaf();

    // 1. User manually collapses 后台任务
    bgTasks.headerBtn.click();
    assert.equal(bgTasks.isExpanded(), false);
    await waitMs(15);

    assert.equal(
      env.storage.get(OVERVIEW_COLLAPSED_STORAGE_KEY),
      JSON.stringify({ background_tasks: 1 })
    );

    // 2. Clicking an item row button inside expanded 输出产物 must NOT lock or toggle it
    const artifactItemBtn = artifacts.sectionEl
      .querySelector('[data-testid="artifact-row"]')
      ?.querySelector('button');
    assert.ok(artifactItemBtn);
    artifactItemBtn.click();
    await waitMs(15);
    assert.equal(
      env.storage.get(OVERVIEW_COLLAPSED_STORAGE_KEY),
      JSON.stringify({ background_tasks: 1 })
    );

    // 3. Host auto-expands 后台任务 (simulating new background task arriving)
    bgTasks.setExpanded(true);
    assert.equal(bgTasks.isExpanded(), true);
    env.emitMutations([{ target: bgTasks.sectionEl }]);
    env.flushRaf();

    assert.equal(bgTasks.isExpanded(), false, 'remembered collapsed section must be re-collapsed');
    assert.equal(artifacts.isExpanded(), true, 'uncollapsed section must stay expanded');

    // 4. User manually expands 后台任务 -> lock is cleared and future mutations leave it open
    bgTasks.headerBtn.click();
    assert.equal(bgTasks.isExpanded(), true);
    await waitMs(15);
    assert.equal(env.storage.get(OVERVIEW_COLLAPSED_STORAGE_KEY), JSON.stringify({}));

    env.emitMutations([{ target: bgTasks.sectionEl }]);
    env.flushRaf();
    assert.equal(bgTasks.isExpanded(), true, 'manually expanded section must stay expanded');

    // 5. User collapses conditional-mount section 输出产物 (no aria-expanded) and host remounts panel
    artifacts.headerBtn.click();
    assert.equal(artifacts.isExpanded(), false);
    await waitMs(15);
    assert.equal(
      env.storage.get(OVERVIEW_COLLAPSED_STORAGE_KEY),
      JSON.stringify({ artifacts: 1 })
    );

    dispose();
    dispose = null;
    assert.equal(getBodyChildListSubscriberCount(), 0);

    // Simulate reload / panel re-open where host defaults 输出产物 to expanded
    artifacts.setExpanded(true);
    dispose2 = mountOverviewCollapseLock();
    env.flushRaf();
    assert.equal(artifacts.isExpanded(), false, 'persisted collapsed state re-applies on mount');

    dispose2();
    dispose2 = null;
    assert.equal(getBodyChildListSubscriberCount(), 0);
  } finally {
    dispose?.();
    dispose2?.();
    env.restore();
  }
});

test('mountOverviewCollapseLock captures delayed React state commit via retry and trips circuit breaker on stubborn host', async () => {
  const env = createMockEnv();
  let dispose: (() => void) | null = null;
  try {
    const { scrollContainer } = buildOverviewPanel(env.doc);
    const delayed = addNativeSection(env.doc, scrollContainer, {
      label: '变更文件',
      count: 5,
      expanded: true,
      mode: 'aria',
      delayMs: 20,
    });
    const stubborn = addNativeSection(env.doc, scrollContainer, {
      label: '调用技能',
      count: 4,
      expanded: true,
      mode: 'stubborn',
    });

    // Pre-seed skills_used as collapsed to test stubborn breaker
    env.storage.set(OVERVIEW_COLLAPSED_STORAGE_KEY, JSON.stringify({ skills_used: 1 }));

    dispose = mountOverviewCollapseLock();

    // Delayed user click on 变更文件 commits 20ms later (caught by 60ms retry)
    delayed.headerBtn.click();
    await waitMs(95);
    assert.equal(delayed.isExpanded(), false);
    const stored = JSON.parse(env.storage.get(OVERVIEW_COLLAPSED_STORAGE_KEY) ?? '{}');
    assert.equal(stored.modified_files, 1);

    // Intervening mutation while an async collapse is still committing must not double-click and re-open it.
    const clicksBeforeAsync = delayed.headerBtn.clickCount;
    delayed.setExpanded(true);
    env.emitMutations([{ target: delayed.sectionEl }]);
    env.flushRaf();
    assert.equal(delayed.headerBtn.clickCount, clicksBeforeAsync + 1, 'triggers one auto-collapse click');
    // Immediate follow-up mutation inside 80ms cooldown does not re-click before React commits
    env.emitMutations([{ target: delayed.sectionEl }]);
    env.flushRaf();
    assert.equal(
      delayed.headerBtn.clickCount,
      clicksBeforeAsync + 1,
      'skips rapid re-click while async collapse commit is in flight'
    );
    await waitMs(40);
    assert.equal(delayed.isExpanded(), false, 'delayed section settles collapsed without reopening');

    // Stubborn host ignores clicks -> breaker stops clicking after 4 attempts within 1s
    const origDateNow = Date.now;
    let fakeNow = origDateNow() + 200;
    Date.now = () => fakeNow;
    try {
      for (let i = 0; i < 10; i += 1) {
        env.emitMutations([{ target: stubborn.sectionEl }]);
        env.flushRaf();
        fakeNow += 95;
      }
    } finally {
      Date.now = origDateNow;
    }
    assert.equal(stubborn.headerBtn.clickCount, 4, 'circuit breaker caps auto-collapse retries');

    dispose();
    dispose = null;
    assert.equal(getBodyChildListSubscriberCount(), 0);
  } finally {
    dispose?.();
    env.restore();
  }
});
