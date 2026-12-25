import assert from 'node:assert/strict';
import test from 'node:test';
import {
  OVERVIEW_MENU_ITEM_ATTR,
  findCustomizeMenuGroups,
  mountOverviewMenu,
  type OverviewMenuSectionKey,
} from '../../src/runtime/features/overview/menu.ts';
import {
  buildCostTileTooltip,
  buildDurationStripHtml,
  buildSpeedSparklineHtml,
  buildStatsMetaHtml,
  classifyTelemetryRpcError,
  computeHoverPopupViewportFit,
  mountSessionStats,
} from '../../src/runtime/features/overview/stats.ts';
import {
  findSidebarHoverCardCascadeId,
  OVERVIEW_SECTION_ATTR,
  placeOverviewSection,
} from '../../src/runtime/host/adapter.ts';
import { createTelemetryStore, sharedTelemetryStore } from '../../src/runtime/host/telemetry-store.ts';
import {
  notifyOverlayOpen,
  registerOverlay,
  resetOverlayBus,
} from '../../src/runtime/host/overlay-bus.ts';
import { renderCardHtml } from '../../src/runtime/features/toolbar/render.ts';
import { DEFAULT_CONFIG } from '../../src/shared/core/config.ts';
import type { ConfigPatch } from '../../src/shared/core/rpc.ts';
import type {
  ConversationTelemetrySnapshot,
  LiveConversationStatus,
} from '../../src/shared/features/telemetry.ts';
import {
  formatClockHms,
  resolveModelSpeedCompare,
} from '../../src/shared/features/telemetry.ts';
import {
  handleSparklinePointer,
  resetSparklinePointer,
} from '../../src/shared/ui/sparkline.ts';

test('computeHoverPopupViewportFit stays passive (shiftY=0) when popup already fits inside viewport', () => {
  assert.deepEqual(
    computeHoverPopupViewportFit({ nativeTop: 48, height: 320, viewportHeight: 900 }),
    { shiftY: 0, scrollable: false }
  );
  // Boundary: bottom exactly at viewportHeight - margin (900 - 12 = 888)
  assert.deepEqual(
    computeHoverPopupViewportFit({ nativeTop: 568, height: 320, viewportHeight: 900 }),
    { shiftY: 0, scrollable: false }
  );
});

test('computeHoverPopupViewportFit lifts bottom-overflowing hover popups cleanly into viewport', () => {
  // Popup starts near bottom sidebar row: 720 + 320 = 1040 > 900 - 12 (888) -> shiftY = -152
  assert.deepEqual(
    computeHoverPopupViewportFit({ nativeTop: 720, height: 320, viewportHeight: 900 }),
    { shiftY: -152, scrollable: false }
  );
});

test('computeHoverPopupViewportFit clamps top-overflowing popups down to safe margin', () => {
  assert.deepEqual(
    computeHoverPopupViewportFit({ nativeTop: -4, height: 260, viewportHeight: 900 }),
    { shiftY: 16, scrollable: false }
  );
});

test('computeHoverPopupViewportFit pins top and enables scroll when popup exceeds viewport height', () => {
  // Viewport 360px, safe height 336px, popup 420px starting at 180px -> pin top to 12px (shiftY = -168)
  assert.deepEqual(
    computeHoverPopupViewportFit({ nativeTop: 180, height: 420, viewportHeight: 360 }),
    { shiftY: -168, scrollable: true }
  );
});

test('computeHoverPopupViewportFit degrades safely on invalid or degenerate dimensions', () => {
  assert.deepEqual(
    computeHoverPopupViewportFit({ nativeTop: 100, height: 0, viewportHeight: 900 }),
    { shiftY: 0, scrollable: false }
  );
  assert.deepEqual(
    computeHoverPopupViewportFit({ nativeTop: Number.NaN, height: 300, viewportHeight: 900 }),
    { shiftY: 0, scrollable: false }
  );
  assert.deepEqual(
    computeHoverPopupViewportFit({ nativeTop: 50, height: 200, viewportHeight: 20 }),
    { shiftY: 0, scrollable: false }
  );
});

function makeSnap(overrides: Partial<ConversationTelemetrySnapshot> = {}): ConversationTelemetrySnapshot {
  return {
    cascadeId: 'cid-1',
    source: 'sqlite',
    requestCount: 10,
    totalTokens: 500_000,
    inputTokens: 480_000,
    outputTokens: 20_300,
    responseOutputTokens: 13_400,
    thinkingOutputTokens: 6_900,
    cacheReadTokens: 420_000,
    cacheWriteTokens: 0,
    cacheHitRate: 0.875,
    cacheWarn: false,
    avgTps: 120,
    avgTtftSec: 1.5,
    estimatedCostUsd: 0.42,
    costEstimated: true,
    longContextRequests: 0,
    modelId: 'gemini-4-neon',
    modelLabel: 'Gemini 4 Neon Extra High',
    startedAtMs: 1_764_687_692_000,
    lastUserInputMs: 1_764_687_692_000,
    lastUserMessage: 'hi',
    maxGenIdx: 9,
    updatedAtMs: 1_764_687_700_000,
    ...overrides,
  };
}

function makeLive(overrides: Partial<LiveConversationStatus> = {}): LiveConversationStatus {
  return {
    kind: 'idle',
    isRunning: false,
    waitingCount: 0,
    backgroundTaskCount: 0,
    hasRunningSubagents: false,
    stepCount: 1441,
    runningStartMs: null,
    completedDurationMs: null,
    createdAtMs: 1_764_687_692_000,
    lastUserInputMs: 1_764_687_692_000,
    lastModifiedMs: 1_764_687_700_000,
    ...overrides,
  };
}

test('buildStatsMetaHtml places start time & model on left, thinking/reply & steps on right', () => {
  const snap = makeSnap();
  const live = makeLive();
  const expectedClock = `最近提问 ${formatClockHms(snap.startedAtMs!)}`;
  const html = buildStatsMetaHtml({ snap, live, nowMs: 1_764_687_720_000, isZh: true, mode: 'overview' });

  const rows = [...html.matchAll(/<div class="agt-stats-meta-left[^"]*"[^>]*>(.*?)<\/div><div class="agt-stats-meta-right">(.*?)<\/div>/g)];
  assert.equal(rows.length, 2);
  assert.equal(rows[0]?.[1], expectedClock);
  assert.match(rows[0]?.[2] ?? '', /思考 6\.9K\u2003回答 13\.4K/);
  assert.equal(rows[1]?.[1], 'Gemini 4 Neon Extra High');
  assert.match(rows[1]?.[2] ?? '', /共 1441 步/);

  const fallbackHtml = buildStatsMetaHtml({
    snap: makeSnap({ lastUserInputMs: null }),
    live: makeLive({ lastUserInputMs: null }),
    nowMs: 1_764_687_720_000,
    isZh: true,
    mode: 'overview',
  });
  assert.match(fallbackHtml, new RegExp(`开始于 ${formatClockHms(snap.startedAtMs!)}`));
});

test('buildStatsMetaHtml keeps running elapsed & breakdown on right and falls back to 输出 when no thinking tokens', () => {
  const startMs = 1_764_687_692_000;
  const snap = makeSnap({ thinkingOutputTokens: 0, outputTokens: 13_400, responseOutputTokens: 13_400 });
  const live = makeLive({ kind: 'running', isRunning: true, runningStartMs: startMs });
  const html = buildStatsMetaHtml({ snap, live, nowMs: startMs + 18_000, isZh: true, mode: 'hover' });

  const rows = [...html.matchAll(/<div class="agt-stats-meta-left[^"]*"[^>]*>(.*?)<\/div><div class="agt-stats-meta-right">(.*?)<\/div>/g)];
  assert.equal(rows.length, 2);
  assert.equal(rows[0]?.[1], `本轮开始 ${formatClockHms(startMs)}`);
  assert.match(rows[0]?.[2] ?? '', /已运行 18 秒/);
  assert.equal(rows[1]?.[1], 'Gemini 4 Neon Extra High');
  assert.match(rows[1]?.[2] ?? '', /输出 13\.4K/);
});

test('classifyTelemetryRpcError separates legacy unsupported daemons from transient timeouts', () => {
  assert.equal(classifyTelemetryRpcError('Invalid or unsupported RPC request'), 'unsupported');
  assert.equal(classifyTelemetryRpcError('Unknown method telemetry.get'), 'unsupported');
  assert.equal(classifyTelemetryRpcError('Daemon RPC timeout (5000ms): telemetry.get'), 'transient');
  assert.equal(classifyTelemetryRpcError('Daemon RPC bridge is unavailable for "telemetry.get"'), 'transient');
  assert.equal(classifyTelemetryRpcError('SQLITE_BUSY: database is locked'), 'transient');
});

test('buildCostTileTooltip details base rates, >200K tier hits, and memory-slice fallback', () => {
  const tieredZh = buildCostTileTooltip(
    makeSnap({ requestCount: 595, longContextRequests: 374, source: 'sqlite' }),
    true
  );
  assert.match(tieredZh, /输入 \$2 \/ 输出 \$12 \/ 缓存 \$0\.2/);
  assert.match(tieredZh, />200K 阶梯价（输入 \$4 \/ 输出 \$18 \/ 缓存 \$0\.4）命中 374\/595 次/);
  assert.doesNotMatch(tieredZh, /内存切片/);

  const memEn = buildCostTileTooltip(
    makeSnap({ requestCount: 22, longContextRequests: 0, source: 'memory' }),
    false
  );
  assert.match(memEn, /In \$2 \/ Out \$12 \/ Cache \$0\.2/);
  assert.match(memEn, />200K tier \(In \$4 \/ Out \$18 \/ Cache \$0\.4\) applies/);
  assert.match(memEn, /In-memory slice only/);
});

test('buildSpeedSparklineHtml, buildDurationStripHtml, and buildStatsMetaHtml render new Plan A metrics', () => {
  // Fewer than 2 speed samples omits sparkline cleanly
  assert.equal(buildSpeedSparklineHtml([]), '');
  assert.equal(
    buildSpeedSparklineHtml([{ seq: 1, tps: 60, modelId: 'gemini-4-neon', timestampMs: 1_764_687_692_000 }]),
    ''
  );

  const spark = buildSpeedSparklineHtml(
    [
      { seq: 1, tps: 52.4, modelId: 'gemini-4-neon', timestampMs: 1_764_687_692_000 },
      { seq: 2, tps: 112.6, modelId: 'gemini-4-neon', timestampMs: 1_764_687_712_000 },
      { seq: 3, tps: 63.2, modelId: 'gemini-4-neon', timestampMs: 1_764_687_732_000 },
    ],
    't1'
  );
  assert.match(spark, /agt-stats-spark/);
  assert.match(spark, /#3\u200363\.2 tok\/s/);
  assert.match(spark, /gemini-4-neon/);
  assert.match(spark, /data-agt-spark-idx="1"[^>]*data-val="#2\u2003112\.6 tok\/s"/);

  const durHtml = buildDurationStripHtml(
    makeSnap({ modelTimeSec: 252, toolTimeSec: 68, avgTtftSec: 1.2 }),
    true
  );
  assert.match(durHtml, /模型用时/);
  assert.match(durHtml, /4分12秒/);
  assert.match(durHtml, /工具用时/);
  assert.match(durHtml, /1分08秒/);
  assert.match(durHtml, /首字延迟/);
  assert.match(durHtml, /1\.2秒/);

  assert.equal(
    buildDurationStripHtml(makeSnap({ modelTimeSec: 0, toolTimeSec: 0, avgTtftSec: null }), true),
    ''
  );

  const metaWithTurns = buildStatsMetaHtml({
    snap: makeSnap({ turnCount: 12, stepCount: 86 }),
    live: makeLive({ stepCount: 86 }),
    nowMs: 1_764_687_720_000,
    isZh: true,
    mode: 'hover',
  });
  assert.match(metaWithTurns, /12 轮 \/ 86 步/);
});

class MockDomNode {
  tagName: string;
  id = '';
  className = '';
  parentElement: MockDomNode | null = null;
  children: MockDomNode[] = [];
  attrs = new Map<string, string>();
  listeners = new Map<string, Array<(ev: unknown) => void>>();
  textContent = '';

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  get childElementCount(): number {
    return this.children.length;
  }

  get isConnected(): boolean {
    let cur: MockDomNode | null = this;
    while (cur) {
      if (cur.tagName === 'BODY') return true;
      cur = cur.parentElement;
    }
    return false;
  }

  get lastElementChild(): MockDomNode | null {
    return this.children.length > 0 ? this.children[this.children.length - 1] : null;
  }

  get nextElementSibling(): MockDomNode | null {
    if (!this.parentElement) return null;
    const idx = this.parentElement.children.indexOf(this);
    return idx >= 0 && idx + 1 < this.parentElement.children.length
      ? this.parentElement.children[idx + 1]
      : null;
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name);
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value));
    if (name === 'id') this.id = String(value);
    if (name === 'class') this.className = String(value);
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  append(...nodes: MockDomNode[]): void {
    for (const n of nodes) this.appendChild(n);
  }

  appendChild(child: MockDomNode): MockDomNode {
    if (child.parentElement) child.remove();
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  insertBefore(child: MockDomNode, ref: MockDomNode | null): MockDomNode {
    if (!ref) return this.appendChild(child);
    if (child.parentElement) child.remove();
    const idx = this.children.indexOf(ref);
    child.parentElement = this;
    if (idx >= 0) {
      this.children.splice(idx, 0, child);
    } else {
      this.children.push(child);
    }
    return child;
  }

  remove(): void {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  dispatch(type: string, ev: Record<string, unknown> = {}): void {
    const event = {
      preventDefault() {},
      stopPropagation() {},
      ...ev,
    };
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn(event);
    }
  }

  focus(): void {}
  blur(): void {}

  matchesSelector(sel: string): boolean {
    const trimmed = sel.trim();
    const attrEq = trimmed.match(/^\[([^=\]]+)="([^"]*)"\]$/);
    if (attrEq) {
      return this.getAttribute(attrEq[1]!) === attrEq[2];
    }
    const attrPresence = trimmed.match(/^\[([^=\]]+)\]$/);
    if (attrPresence) {
      return this.hasAttribute(attrPresence[1]!);
    }
    return false;
  }

  querySelectorAll(selector: string): MockDomNode[] {
    const out: MockDomNode[] = [];
    const walk = (node: MockDomNode) => {
      for (const c of node.children) {
        if (matchesCompound(c, selector)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): MockDomNode | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  closest(selector: string): MockDomNode | null {
    let cur: MockDomNode | null = this;
    while (cur) {
      if (matchesCompound(cur, selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
}

function matchesCompound(node: MockDomNode, selector: string): boolean {
  const parts = selector.trim().split(/\s+/);
  if (parts.length === 1) {
    return node.matchesSelector(parts[0]!);
  }
  if (!node.matchesSelector(parts[parts.length - 1]!)) return false;
  let cur = node.parentElement;
  let idx = parts.length - 2;
  while (cur && idx >= 0) {
    if (cur.matchesSelector(parts[idx]!)) idx -= 1;
    cur = cur.parentElement;
  }
  return idx < 0;
}

test('placeOverviewSection keeps deterministic bottom order: native -> progress -> stats', () => {
  const origHTMLElement = globalThis.HTMLElement;
  Object.assign(globalThis, { HTMLElement: MockDomNode });
  try {
    const container = new MockDomNode('div');
    const native1 = new MockDomNode('section');
    const native2 = new MockDomNode('section');
    const progress = new MockDomNode('section');
    const stats = new MockDomNode('section');
    container.append(native1);

    // Stats mounts first, then progress inserts directly before stats.
    assert.equal(placeOverviewSection(container as unknown as HTMLElement, stats as unknown as HTMLElement, 'stats'), true);
    assert.equal(placeOverviewSection(container as unknown as HTMLElement, progress as unknown as HTMLElement, 'progress'), true);
    assert.deepEqual(container.children, [native1, progress, stats]);
    assert.equal(progress.getAttribute(OVERVIEW_SECTION_ATTR), 'progress');
    assert.equal(stats.getAttribute(OVERVIEW_SECTION_ATTR), 'stats');

    // Repeated placement is a no-op (prevents MutationObserver ping-pong).
    assert.equal(placeOverviewSection(container as unknown as HTMLElement, progress as unknown as HTMLElement, 'progress'), false);
    assert.equal(placeOverviewSection(container as unknown as HTMLElement, stats as unknown as HTMLElement, 'stats'), false);

    // Host appends a new native section at the end -> re-placing stats then progress restores order.
    container.append(native2);
    assert.equal(placeOverviewSection(container as unknown as HTMLElement, stats as unknown as HTMLElement, 'stats'), true);
    assert.equal(placeOverviewSection(container as unknown as HTMLElement, progress as unknown as HTMLElement, 'progress'), true);
    assert.deepEqual(container.children, [native1, native2, progress, stats]);
  } finally {
    Object.assign(globalThis, { HTMLElement: origHTMLElement });
  }
});

test('mountOverviewMenu injects progress and stats checkboxes into Customize Sections and syncs toggles', () => {
  const orig = {
    document: globalThis.document,
    window: globalThis.window,
    HTMLElement: globalThis.HTMLElement,
    Element: globalThis.Element,
    MutationObserver: globalThis.MutationObserver,
  };

  const body = new MockDomNode('body');

  // Native Overview trigger linked via aria-controls to Customize Sections popup
  const trigger = new MockDomNode('button');
  trigger.setAttribute('data-testid', 'overview-panel-customize-trigger');
  trigger.setAttribute('aria-expanded', 'true');
  trigger.setAttribute('aria-controls', 'customize-popup-1');
  body.append(trigger);

  const portal = new MockDomNode('div');
  portal.setAttribute('data-base-ui-portal', '');
  const popup = new MockDomNode('div');
  popup.setAttribute('id', 'customize-popup-1');
  const group = new MockDomNode('div');
  group.setAttribute('role', 'group');
  const heading = new MockDomNode('div');
  heading.setAttribute('role', 'presentation');
  heading.textContent = '自定义显示模块';
  const nativeItem = new MockDomNode('div');
  nativeItem.setAttribute('role', 'menuitemcheckbox');
  nativeItem.setAttribute('aria-checked', 'true');
  nativeItem.textContent = '调用技能';
  group.append(heading, nativeItem);
  popup.append(group);
  portal.append(popup);
  body.append(portal);

  // Unrelated popup (must NOT be touched)
  const otherPortal = new MockDomNode('div');
  otherPortal.setAttribute('data-base-ui-portal', '');
  const otherGroup = new MockDomNode('div');
  otherGroup.setAttribute('role', 'group');
  const otherItem = new MockDomNode('div');
  otherItem.setAttribute('role', 'menuitemcheckbox');
  otherItem.textContent = 'Other Toggle';
  otherGroup.append(otherItem);
  otherPortal.append(otherGroup);
  body.append(otherPortal);

  const fakeDoc = {
    body,
    activeElement: null,
    hasFocus: () => true,
    createElement: (tag: string) => new MockDomNode(tag),
    createElementNS: (_ns: string, tag: string) => new MockDomNode(tag),
    getElementById: (id: string) => {
      const all = body.querySelectorAll(`[id="${id}"]`);
      return all[0] ?? null;
    },
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const fakeWin = {
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
  };

  class FakeObserver {
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }

  Object.assign(globalThis, {
    document: fakeDoc,
    window: fakeWin,
    HTMLElement: MockDomNode,
    Element: MockDomNode,
    MutationObserver: FakeObserver,
  });

  try {
    const matchedGroups = findCustomizeMenuGroups(fakeDoc as unknown as Document);
    assert.equal(matchedGroups.length, 1);
    assert.equal(matchedGroups[0], group as unknown as HTMLElement);

    // Fallback heading match must also recognize Antigravity's native Chinese "自定义分区" heading
    trigger.removeAttribute('aria-controls');
    heading.textContent = '自定义分区';
    const fallbackGroups = findCustomizeMenuGroups(fakeDoc as unknown as Document);
    assert.equal(fallbackGroups.length, 1);
    assert.equal(fallbackGroups[0], group as unknown as HTMLElement);
    trigger.setAttribute('aria-controls', 'customize-popup-1');
    heading.textContent = '自定义显示模块';

    const state: Record<OverviewMenuSectionKey, boolean> = {
      progress: true,
      stats: false,
    };
    const patches: ConfigPatch[] = [];

    const dispose = mountOverviewMenu(
      { ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: true } },
      {
        getSectionEnabled: (key) => state[key],
        onToggleSection: (key, enabled) => {
          state[key] = enabled;
        },
        persistConfigPatch: (patch) => {
          patches.push(patch);
        },
      }
    );

    const sep = group.querySelector(`[${OVERVIEW_MENU_ITEM_ATTR}="sep"]`);
    const progressItem = group.querySelector(`[${OVERVIEW_MENU_ITEM_ATTR}="progress"]`);
    const statsItem = group.querySelector(`[${OVERVIEW_MENU_ITEM_ATTR}="stats"]`);

    assert.ok(sep, 'separator injected');
    assert.ok(progressItem, 'progress checkbox injected');
    assert.ok(statsItem, 'stats checkbox injected');
    assert.equal(otherGroup.querySelector(`[${OVERVIEW_MENU_ITEM_ATTR}]`), null, 'unrelated menu untouched');

    assert.equal(progressItem.getAttribute('aria-checked'), 'true');
    assert.equal(progressItem.hasAttribute('data-checked'), true);
    assert.equal(statsItem.getAttribute('aria-checked'), 'false');
    assert.equal(statsItem.hasAttribute('data-unchecked'), true);

    // Clicking stats toggles it on and emits config patch
    statsItem.dispatch('click');
    assert.equal(state.stats, true);
    assert.equal(statsItem.getAttribute('aria-checked'), 'true');
    assert.equal(statsItem.hasAttribute('data-checked'), true);
    assert.deepEqual(patches[0], { sidebar: { overviewStats: true } });

    // Keyboard Enter on progress toggles it off and emits config patch
    progressItem.dispatch('keydown', { key: 'Enter' });
    assert.equal(state.progress, false);
    assert.equal(progressItem.getAttribute('aria-checked'), 'false');
    assert.equal(progressItem.hasAttribute('data-unchecked'), true);
    assert.deepEqual(patches[1], { overview: { progress: false } });

    dispose();
    assert.equal(group.querySelector(`[${OVERVIEW_MENU_ITEM_ATTR}]`), null, 'dispose cleans injected menu items');
  } finally {
    Object.assign(globalThis, orig);
  }
});

test('createTelemetryStore deduplicates concurrent RPCs across consumers, refreshes on step change/force, and ignores stale resets', async () => {
  let nowMs = 1_000_000;
  let fetchCount = 0;
  let deferredResolve:
    | ((v: { ok: boolean; snapshot: ConversationTelemetrySnapshot | null }) => void)
    | null = null;

  const makeSnap = (
    requestCount: number,
    cacheReadTokens: number,
    inputTokens: number,
    stepCount: number
  ): ConversationTelemetrySnapshot => ({
    cascadeId: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    source: 'sqlite',
    requestCount,
    turnCount: 3,
    stepCount,
    totalTokens: cacheReadTokens + inputTokens + 5_000,
    inputTokens,
    outputTokens: 5_000,
    responseOutputTokens: 3_000,
    thinkingOutputTokens: 2_000,
    cacheReadTokens,
    cacheWriteTokens: 0,
    cacheHitRate: cacheReadTokens / (cacheReadTokens + inputTokens),
    cacheWarn: false,
    avgTps: 138,
    peakTps: 240,
    latestTps: 137.5,
    speedHistory: [{ seq: requestCount, tps: 137.5, modelId: 'gemini-4-neon', timestampMs: nowMs }],
    avgTtftSec: 8.6,
    modelTimeSec: 60,
    toolTimeSec: 20,
    estimatedCostUsd: 1.5,
    costEstimated: true,
    longContextRequests: 0,
    modelId: 'gemini-4-neon',
    modelLabel: 'Gemini 4 Neon',
    startedAtMs: nowMs - 10_000,
    lastUserInputMs: nowMs - 1_000,
    lastUserMessage: 'hi',
    maxGenIdx: requestCount - 1,
    updatedAtMs: nowMs,
  });

  const store = createTelemetryStore({
    now: () => nowMs,
    isHidden: () => false,
    isRpcAvailable: () => true,
    readStoreState: () => ({
      trajectorySummaries: {
        summaries: {
          'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee': {
            status: 0,
            stepCount: 10,
            lastModifiedTime: { seconds: 1_700_000_000 },
          },
        },
      },
    }),
    readMemoryFallback: () => null,
    fetchTelemetry: () => {
      fetchCount += 1;
      return new Promise((resolve) => {
        deferredResolve = resolve;
      });
    },
  });

  const notificationsA: number[] = [];
  const notificationsB: number[] = [];
  const unsubA = store.subscribe((cid, entry) => {
    if (cid === 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee') {
      notificationsA.push(entry.snapshot?.requestCount ?? 0);
    }
  });
  const unsubB = store.subscribe((cid, entry) => {
    if (cid === 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee') {
      notificationsB.push(entry.snapshot?.requestCount ?? 0);
    }
  });

  // Two callers (mixed casing) request concurrently -> exactly 1 RPC
  store.request('AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE', { isRunning: false, stepCount: 10 });
  store.request('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', { isRunning: false });
  assert.equal(fetchCount, 1);

  const firstInFlight = store.getEntry('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')?.inFlight;
  assert.ok(firstInFlight);
  deferredResolve!({ ok: true, snapshot: makeSnap(20, 980_000, 20_000, 10) });
  await firstInFlight;

  assert.deepEqual(notificationsA, [20]);
  assert.deepEqual(notificationsB, [20]);
  assert.equal(store.getSnapshot('AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE')?.requestCount, 20);

  // Within idle TTL with unchanged metadata -> no second RPC even if toolbar omits lastModifiedMs
  nowMs += 2_000;
  store.request('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', { isRunning: false, stepCount: 10 });
  assert.equal(fetchCount, 1);

  // New step from provider -> immediate refresh
  store.request('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', { isRunning: false, stepCount: 11 });
  assert.equal(fetchCount, 2);
  const secondInFlight = store.getEntry('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')?.inFlight;
  assert.ok(secondInFlight);
  deferredResolve!({ ok: true, snapshot: makeSnap(21, 1_050_000, 22_000, 10) });
  await secondInFlight;
  assert.equal(store.getSnapshot('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')?.requestCount, 21);

  // Force refresh bypasses idle TTL (used for bounded WAL flush lag retry)
  store.request('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', { isRunning: false, stepCount: 11, force: true });
  assert.equal(fetchCount, 3);
  const thirdInFlight = store.getEntry('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee')?.inFlight;
  assert.ok(thirdInFlight);

  // Reset mid-flight discards stale resolution and clears listeners/cache
  store.reset();
  deferredResolve!({ ok: true, snapshot: makeSnap(22, 1_100_000, 23_000, 11) });
  await thirdInFlight;
  assert.equal(store.getSnapshot('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee'), null);
  assert.deepEqual(notificationsA, [20, 21]);

  unsubA();
  unsubB();
});

test('findSidebarHoverCardCascadeId matches only sidebar conversation hover cards', () => {
  type FakeFiber = {
    memoizedProps?: Record<string, unknown>;
    dependencies?: { firstContext?: { memoizedValue?: unknown; next?: unknown } | null } | null;
    return?: FakeFiber | null;
  };

  const makePopup = (
    chain: FakeFiber[],
    opts?: { childTestIds?: string[] }
  ): Element => {
    for (let i = 0; i < chain.length - 1; i += 1) {
      chain[i]!.return = chain[i + 1]!;
    }
    const childTestIds = new Set(opts?.childTestIds ?? []);
    const el: Record<string, unknown> = {
      querySelector(sel: string) {
        for (const id of childTestIds) {
          if (sel.includes(`"${id}"`)) return {};
        }
        return null;
      },
      __reactFiber$test: chain[0] ?? null,
    };
    return el as unknown as Element;
  };

  const cid = '9A1E400B-C8F6-4344-AE7B-8DB9C8624412';

  // 1. Sidebar conversation hover card (pgd/ugd) under conversation-list-sidebar -> matches
  const sidebarPopup = makePopup([
    { memoizedProps: {} }, // div[data-hover-card-popup]
    { memoizedProps: {} }, // HoverCardPopup wrapper
    { memoizedProps: { cascadeId: cid } }, // pgd / ugd
    { memoizedProps: { cascadeId: cid } }, // sidebar row memo wrapper
    { memoizedProps: { 'data-testid': 'conversation-list-sidebar' } },
  ]);
  assert.equal(findSidebarHoverCardCascadeId(sidebarPopup), cid.toLowerCase());

  // 2. Left-rail conversation navigator turn hover card (with rendered card child) -> rejected
  const navWithChild = makePopup(
    [
      { memoizedProps: {} },
      { memoizedProps: { 'data-testid': 'conversation-navigator' } },
      { memoizedProps: { cascadeId: cid } },
      { memoizedProps: { 'data-testid': 'conversation-view', 'data-cascade-id': cid } },
    ],
    { childTestIds: ['conversation-navigator-card'] }
  );
  assert.equal(findSidebarHoverCardCascadeId(navWithChild), null);

  // 3. Left-rail conversation navigator popup mid-mount (before child renders) -> rejected
  const navMidMount = makePopup([
    { memoizedProps: {} },
    { memoizedProps: { 'data-testid': 'conversation-navigator' } },
    { memoizedProps: { cascadeId: cid } },
    { memoizedProps: { 'data-testid': 'conversation-view' } },
  ]);
  assert.equal(findSidebarHoverCardCascadeId(navMidMount), null);

  // 4. Generic hover card inside conversation view inheriting Context cascadeId -> rejected
  const convoContextPopup = makePopup([
    { memoizedProps: {} },
    {
      memoizedProps: {},
      dependencies: { firstContext: { memoizedValue: { cascadeId: cid }, next: null } },
    },
    { memoizedProps: { value: { cascadeId: cid } } },
    { memoizedProps: { 'data-testid': 'conversation-view' } },
  ]);
  assert.equal(findSidebarHoverCardCascadeId(convoContextPopup), null);

  // 5. Tooltip hover card triggered from a button inside a sidebar row -> rejected
  const innerRowTooltip = makePopup([
    { memoizedProps: {} },
    { memoizedProps: { 'data-testid': 'conversation-row-sidebar' } },
    { memoizedProps: { cascadeId: cid } },
    { memoizedProps: { 'data-testid': 'conversation-list-sidebar' } },
  ]);
  assert.equal(findSidebarHoverCardCascadeId(innerRowTooltip), null);

  // 6. Coordinator agent sidebar hover card (no cascadeId) -> rejected
  const agentSidebarPopup = makePopup([
    { memoizedProps: {} },
    { memoizedProps: { agent: { id: 'a1' } } },
    { memoizedProps: { 'data-testid': 'conversation-list-sidebar' } },
  ]);
  assert.equal(findSidebarHoverCardCascadeId(agentSidebarPopup), null);

  // 7. Running-items popup -> rejected
  const runningItemsPopup = makePopup(
    [{ memoizedProps: { cascadeId: cid } }],
    { childTestIds: ['running-items-card'] }
  );
  assert.equal(findSidebarHoverCardCascadeId(runningItemsPopup), null);
});

test('compact speed sparkline renders inside toolbar card while preserving stacked 5h/7d quota meters', () => {
  const samples = [
    { seq: 1, tps: 118.4, modelId: 'gemini-4-neon', timestampMs: 1_796_201_000_000 },
    { seq: 2, tps: 159.0, modelId: 'gemini-4-neon', timestampMs: 1_796_201_060_000 },
  ];
  const compactSpark = buildSpeedSparklineHtml(samples, {
    compact: true,
    title: '近期吞吐走势',
    summaryMeta: '平均 139\u2003峰值 159',
    className: 'agt-toolbar-spark',
  });
  assert.ok(compactSpark.includes('agt-stats-spark-compact'));
  assert.ok(compactSpark.includes('agt-toolbar-spark'));
  assert.ok(compactSpark.includes('preserveAspectRatio="none"'));
  assert.ok(compactSpark.includes('class="agt-stats-spark-dot"'));
  assert.ok(compactSpark.includes('data-def-x="100.000%"'));
  assert.ok(compactSpark.includes('近期吞吐走势'));
  assert.ok(compactSpark.includes('#2\u2003159.0 tok/s'));
  assert.equal(buildSpeedSparklineHtml(samples.slice(0, 1), { compact: true }), '');

  const html = renderCardHtml(
    [
      {
        displayName: 'Gemini',
        shortLabel: 'Gemini',
        description: 'Gemini models',
        models: ['Gemini 4 Neon'],
        fiveHour: {
          window: '5h',
          pct: 97,
          remainingFraction: 0.97,
          resetMs: Date.now() + 4 * 3600_000,
          disabled: false,
        },
        weekly: {
          window: 'weekly',
          pct: 85,
          remainingFraction: 0.85,
          resetMs: Date.now() + 5 * 86_400_000,
          disabled: false,
        },
      },
    ],
    0,
    'Gemini 4 Neon',
    {
      usedTokens: 201_000,
      maxTokens: 512_000,
      remainingTokens: 311_000,
      pct: 39,
      pctExact: 39.3,
      level: 'ok',
      compacted: false,
      categories: [],
    },
    { ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: true } },
    Date.now(),
    Date.now(),
    'idle',
    [],
    [],
    new Map(),
    null,
    undefined,
    true,
    null,
    {
      cascadeId: 'c1',
      source: 'sqlite',
      updatedAtMs: Date.now(),
      requestCount: 2,
      totalTokens: 500_000,
      inputTokens: 120_000,
      outputTokens: 12_000,
      thinkingOutputTokens: 4_000,
      responseOutputTokens: 8_000,
      cacheReadTokens: 368_000,
      cacheWriteTokens: 0,
      cacheHitRate: 0.95,
      cacheWarn: false,
      longContextRequests: 0,
      maxGenIdx: 2,
      estimatedCostUsd: 1.2,
      costEstimated: true,
      avgTps: 138.7,
      latestTps: 159.0,
      peakTps: 159.0,
      avgTtftSec: 6.6,
      modelTimeSec: 120,
      toolTimeSec: 30,
      speedHistory: samples,
      startedAtMs: null,
      lastUserInputMs: null,
      modelId: 'gemini-4-neon',
      modelLabel: 'Gemini 4 Neon',
      lastUserMessage: '',
    }
  );
  assert.ok(html.includes('agt-toolbar-spark'));
  assert.ok(html.includes('近期吞吐走势'));
  assert.ok(html.includes('平均 139\u2003峰值 159\u2003首字延迟 6.6s'));
  // 5h & 7d stacked full-width meters preserved intact
  assert.ok(html.includes('5 小时窗口'));
  assert.ok(html.includes('7 天窗口'));
  assert.equal((html.match(/class="agt-quota-meter"/g) ?? []).length, 2);
});

test('overlay-bus enforces mutual exclusion across floating cards and side drawers without reentrancy', () => {
  resetOverlayBus();
  const closed: string[] = [];
  const uToolbar = registerOverlay('toolbar-card', () => closed.push('toolbar-card'));
  const uHover = registerOverlay('hover-card', () => closed.push('hover-card'));
  const uPerf = registerOverlay('perf-drawer', () => closed.push('perf-drawer'));
  const uMonitor = registerOverlay('monitor-drawer', () => closed.push('monitor-drawer'));
  const uMenu = registerOverlay('menu', () => closed.push('menu'));

  // Opening a side drawer dismisses toolbar card, hover card, menu, and the other drawer
  notifyOverlayOpen('perf-drawer');
  assert.deepEqual(closed.sort(), ['hover-card', 'menu', 'monitor-drawer', 'toolbar-card']);

  // Opening toolbar card dismisses hover card, drawers, and menu (but never itself)
  closed.length = 0;
  notifyOverlayOpen('toolbar-card');
  assert.deepEqual(closed.sort(), ['hover-card', 'menu', 'monitor-drawer', 'perf-drawer']);

  // Opening hover card dismisses toolbar card and drawers
  closed.length = 0;
  notifyOverlayOpen('hover-card');
  assert.deepEqual(closed.sort(), ['menu', 'monitor-drawer', 'perf-drawer', 'toolbar-card']);

  // Opening full-pane view dismisses floating cards and menu
  closed.length = 0;
  notifyOverlayOpen('full-pane');
  assert.deepEqual(closed.sort(), ['hover-card', 'menu', 'toolbar-card']);

  // Cleanup removes handlers cleanly
  uToolbar();
  uHover();
  uPerf();
  uMonitor();
  uMenu();
  closed.length = 0;
  notifyOverlayOpen('toolbar-card');
  assert.equal(closed.length, 0);
  resetOverlayBus();
});

test('buildSpeedSparklineHtml renders dashed reference line, custom hover metadata, and preserves warn meta tone', () => {
  const samples = [
    { seq: 1, tps: 112.0, modelId: 'gemini-4-neon', timestampMs: 1_764_687_692_000 },
    { seq: 2, tps: 124.5, modelId: 'gemini-4-neon', timestampMs: 1_764_687_712_000 },
    { seq: 3, tps: 108.4, modelId: 'gemini-4-neon', timestampMs: 1_764_687_732_000 },
  ];
  const html = buildSpeedSparklineHtml(samples, {
    gradSuffix: 'ref1',
    referenceTps: 135.0,
    defaultValText: '最近 108.4 tok/s',
    summaryMeta: '近5次慢 16%',
    summaryMetaTone: 'warn',
    formatPointMeta: (s) => `比近7日慢 ${Math.round(((135 - s.tps) / 135) * 100)}%`,
  });
  assert.match(html, /<line class="agt-stats-spark-ref" x1="0" y1="[0-9.]+" x2="240" y2="[0-9.]+" \/>/);
  assert.match(html, /最近 108\.4 tok\/s/);
  assert.match(html, /data-def-tone="warn"/);
  assert.match(html, /data-tone="warn"[^>]*>近5次慢 16%</);
  assert.match(html, /data-meta="比近7日慢 17%"/);

  // Verify pointer hover clears warn tone and mouseleave restores default warn tone
  const valEl = { textContent: '最近 108.4 tok/s' };
  const metaAttrs = new Map<string, string>([['data-tone', 'warn']]);
  const metaEl = {
    textContent: '近5次慢 16%',
    title: '近5次慢 16%',
    setAttribute: (k: string, v: string) => metaAttrs.set(k, v),
    removeAttribute: (k: string) => metaAttrs.delete(k),
  };
  const guideEl = { style: { left: '100%' } };
  const dotEl = { style: { left: '100%', top: '80%' } };
  const sparkEl = {
    getAttribute: (k: string) =>
      ({
        'data-def-x': '100%',
        'data-def-y': '80%',
        'data-def-val': '最近 108.4 tok/s',
        'data-def-meta': '近5次慢 16%',
        'data-def-tone': 'warn',
      })[k] ?? null,
    querySelector: (sel: string) => {
      if (sel === '.agt-stats-spark-val') return valEl;
      if (sel === '.agt-stats-spark-meta') return metaEl;
      if (sel === '.agt-stats-spark-guide') return guideEl;
      if (sel === '.agt-stats-spark-dot') return dotEl;
      return null;
    },
  };
  const hitEl = {
    closest: (sel: string) => (sel === '.agt-stats-spark-hit' ? hitEl : sel === '.agt-stats-spark' ? sparkEl : null),
    getAttribute: (k: string) =>
      ({
        'data-x': '50%',
        'data-y': '40%',
        'data-val': '#2\u2003124.5 tok/s',
        'data-meta': '比近7日慢 8%',
      })[k] ?? null,
  };
  handleSparklinePointer({ target: hitEl } as unknown as MouseEvent);
  assert.equal(valEl.textContent, '#2\u2003124.5 tok/s');
  assert.equal(metaEl.textContent, '比近7日慢 8%');
  assert.equal(metaAttrs.has('data-tone'), false);

  resetSparklinePointer({
    querySelectorAll: () => [sparkEl],
  } as unknown as ParentNode);
  assert.equal(valEl.textContent, '最近 108.4 tok/s');
  assert.equal(metaEl.textContent, '近5次慢 16%');
  assert.equal(metaAttrs.get('data-tone'), 'warn');
});

test('duration strip and meta multi-model split reflect active speed comparison dimension cleanly', () => {
  const snap = makeSnap({
    activeModel: 'Gemini 4 Neon',
    modelLabel: 'Gemini 4 Neon',
    modelTimeSec: 156,
    toolTimeSec: 48,
    avgTtftSec: 6.8,
    modelSpeeds: [
      {
        model: 'Gemini 4 Neon',
        calls: 131,
        avgTps: 115.1,
        peakTps: 214.6,
        latestTps: 128.4,
        avgTtftSec: 10.8,
        rateSamples: 120,
        ttftSamples: 131,
        intraRecentTps: 109.4,
        intraFirstHalfTps: 141.6,
        intraRecentTtftSec: 11.4,
        intraFirstHalfTtftSec: 7.4,
        baselines: {
          h24: { avgTps: 136.4, avgTtftSec: 8.1, rateSamples: 120, ttftSamples: 130 },
          d7: { avgTps: 135.0, avgTtftSec: 8.4, rateSamples: 800, ttftSamples: 900 },
          d30: { avgTps: 132.9, avgTtftSec: 8.6, rateSamples: 1400, ttftSamples: 1500 },
          all: { avgTps: 132.4, avgTtftSec: 8.4, rateSamples: 2000, ttftSamples: 2200 },
        },
      },
      {
        model: 'Gemini 4 Hydrogen',
        calls: 63,
        avgTps: 289.3,
        peakTps: 368.0,
        latestTps: 294.2,
        avgTtftSec: 3.6,
        rateSamples: 60,
        ttftSamples: 63,
        intraRecentTps: 296.4,
        intraFirstHalfTps: 282.6,
        intraRecentTtftSec: 3.5,
        intraFirstHalfTtftSec: 3.7,
        baselines: {
          d7: { avgTps: 265.9, avgTtftSec: 4.5, rateSamples: 400, ttftSamples: 420 },
        },
      },
    ],
  });

  // 7d duration strip uses active Neon TTFT (10.8s vs 8.4s -> 慢 29%) instead of mixed 6.8s
  const dur7d = buildDurationStripHtml(snap, true, '7d');
  assert.match(dur7d, /11秒/);
  assert.match(dur7d, /data-tone="warn">慢 29%</);
  assert.doesNotMatch(dur7d, /\bTTFT\b|·/);

  // 24h dimension switches TTFT baseline to 8.1s (10.8s vs 8.1s -> 慢 33%)
  const dur24h = buildDurationStripHtml(snap, true, '24h');
  assert.match(dur24h, /data-tone="warn">慢 33%</);

  // Equal displayed TTFT (10.8s -> 11秒 vs 11.4s -> 11秒) suppresses contradictory badge
  const durEqualDisplay = buildDurationStripHtml(
    makeSnap({
      activeModel: 'Gemini 4 Neon',
      modelSpeeds: [
        {
          ...snap.modelSpeeds![0],
          baselines: {
            h24: { avgTps: 112.0, avgTtftSec: 11.4, rateSamples: 80, ttftSamples: 80 },
          },
        },
      ],
    }),
    true,
    '24h'
  );
  assert.doesNotMatch(durEqualDisplay, /agt-stats-dur-cmp/);

  // Distinct sub-deadband TTFT values emit ok-soft / warn-soft tones
  const durSoft = buildDurationStripHtml(
    makeSnap({
      activeModel: 'Gemini 4 Neon',
      modelSpeeds: [
        {
          ...snap.modelSpeeds![0],
          avgTtftSec: 8.4,
          baselines: {
            h24: { avgTps: 112.0, avgTtftSec: 8.9, rateSamples: 80, ttftSamples: 80 },
            d7: { avgTps: 118.0, avgTtftSec: 7.9, rateSamples: 80, ttftSamples: 80 },
          },
        },
      ],
    }),
    true,
    '24h'
  );
  assert.match(durSoft, /data-tone="ok-soft">快 6%</);
  const durWarnSoft = buildDurationStripHtml(
    makeSnap({
      activeModel: 'Gemini 4 Neon',
      modelSpeeds: [
        {
          ...snap.modelSpeeds![0],
          avgTtftSec: 8.4,
          baselines: {
            d7: { avgTps: 118.0, avgTtftSec: 7.9, rateSamples: 80, ttftSamples: 80 },
          },
        },
      ],
    }),
    true,
    '7d'
  );
  assert.match(durWarnSoft, /data-tone="warn-soft">慢 6%</);

  // Collapsed meta shows '+1 模型' toggle; expanded meta shows flat per-model breakdown
  const metaClosed = buildStatsMetaHtml({
    snap,
    live: makeLive(),
    nowMs: 1_764_687_720_000,
    isZh: true,
    mode: 'overview',
    dim: '7d',
    splitOpen: false,
  });
  assert.match(metaClosed, /data-agt-model-split-toggle="true"/);
  assert.match(metaClosed, /\+1 模型/);
  assert.doesNotMatch(metaClosed, /agt-stats-model-split-row/);

  const metaOpen = buildStatsMetaHtml({
    snap,
    live: makeLive(),
    nowMs: 1_764_687_720_000,
    isZh: true,
    mode: 'overview',
    dim: '7d',
    splitOpen: true,
  });
  assert.match(metaOpen, />收起</);
  assert.match(metaOpen, /Gemini 4 Neon \(131\)/);
  assert.match(metaOpen, /data-tone="warn">慢 15%</);
  assert.match(metaOpen, /Gemini 4 Hydrogen \(63\)/);
  assert.match(metaOpen, /data-tone="ok">快 9%</);
  assert.match(metaOpen, /data-tone="ok">快 20%</);

  // Guard check: resolveModelSpeedCompare returns clean fallback when 24h baseline is absent
  const sparseCompare = resolveModelSpeedCompare(snap.modelSpeeds![1], '24h');
  assert.equal(sparseCompare.curTps, 289.3);
  assert.equal(sparseCompare.baseTps, null);
  assert.equal(sparseCompare.tpsDeltaPct, null);
});

test('mountSessionStats renders explicit speed dimension tabs, switches baselines on click, persists dim, and toggles multi-model split', () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevHtmlEl = globalThis.HTMLElement;
  const prevEl = globalThis.Element;
  const prevObs = globalThis.MutationObserver;
  const prevGetEntry = sharedTelemetryStore.getEntry;
  const prevRequest = sharedTelemetryStore.request;
  const prevNeedsRetry = sharedTelemetryStore.needsRetry;
  const prevSubscribe = sharedTelemetryStore.subscribe;

  class StatsEl extends MockDomNode {
    hidden = false;
    title = '';
    private _innerHtml = '';
    style: Record<string, string> = {};

    get innerHTML() {
      return this._innerHtml;
    }
    set innerHTML(val: string) {
      this._innerHtml = String(val);
    }
    get classList() {
      return {
        contains: (token: string) => this.className.split(/\s+/).includes(token),
      };
    }
    override append(...nodes: Array<MockDomNode | string>) {
      for (const n of nodes) {
        if (typeof n !== 'string') this.appendChild(n);
      }
    }
    removeAttribute(name: string) {
      this.attrs.delete(name);
    }
    dispatchClick(target: unknown) {
      for (const fn of this.listeners.get('click') ?? []) {
        fn({ target });
      }
    }
  }

  const cid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const body = new StatsEl('body');
  const panel = new StatsEl('div');
  panel.setAttribute('data-overview-panel', 'true');
  panel.setAttribute('data-layout', 'cards');
  panel.setAttribute('data-cascade-id', cid);
  const scrollWrap = new StatsEl('div');
  scrollWrap.className = 'overflow-y-auto';
  panel.appendChild(scrollWrap);
  body.appendChild(panel);

  const storage = new Map<string, string>();
  const snap = makeSnap({
    cascadeId: cid,
    cacheReadTokens: 437_510_000,
    activeModel: 'Gemini 4 Neon',
    modelLabel: 'Gemini 4 Neon',
    avgTps: 155.0,
    latestTps: 128.4,
    peakTps: 368.0,
    avgTtftSec: 6.8,
    modelTimeSec: 156,
    toolTimeSec: 48,
    speedHistory: [
      { seq: 1, tps: 145.0, modelId: 'gemini-4-neon', timestampMs: 1_764_687_690_000 },
      { seq: 2, tps: 290.0, modelId: 'gemini-4-hydrogen', timestampMs: 1_764_687_700_000 },
      { seq: 3, tps: 108.4, modelId: 'gemini-4-neon', timestampMs: 1_764_687_710_000 },
    ],
    activeSpeedHistory: [
      { seq: 1, tps: 145.0, modelId: 'gemini-4-neon', timestampMs: 1_764_687_690_000 },
      { seq: 3, tps: 108.4, modelId: 'gemini-4-neon', timestampMs: 1_764_687_710_000 },
    ],
    modelSpeeds: [
      {
        model: 'Gemini 4 Neon',
        calls: 120,
        avgTps: 115.1,
        peakTps: 214.6,
        latestTps: 108.4,
        avgTtftSec: 10.8,
        rateSamples: 110,
        ttftSamples: 120,
        cacheHitRate: 0.869,
        cacheSamples: 120,
        intraRecentTps: 109.4,
        intraFirstHalfTps: 141.6,
        intraRecentTtftSec: 11.4,
        intraFirstHalfTtftSec: 7.4,
        baselines: {
          h24: { avgTps: 121.2, avgTtftSec: 8.1, rateSamples: 120, ttftSamples: 130, cacheHitRate: 0.88, cacheSamples: 130 },
          d7: { avgTps: 135.0, avgTtftSec: 8.4, rateSamples: 800, ttftSamples: 900, cacheHitRate: 0.949, cacheSamples: 900 },
          d30: { avgTps: 132.9, avgTtftSec: 8.6, rateSamples: 1400, ttftSamples: 1500, cacheHitRate: 0.84, cacheSamples: 1500 },
          all: { avgTps: 115.1, avgTtftSec: 8.4, rateSamples: 2000, ttftSamples: 2200, cacheHitRate: 0.869, cacheSamples: 2200 },
        },
      },
      {
        model: 'Gemini 4 Hydrogen',
        calls: 40,
        avgTps: 289.3,
        peakTps: 368.0,
        latestTps: 290.0,
        avgTtftSec: 3.6,
        rateSamples: 38,
        ttftSamples: 40,
        intraRecentTps: null,
        intraFirstHalfTps: null,
        intraRecentTtftSec: null,
        intraFirstHalfTtftSec: null,
        baselines: {
          d7: { avgTps: 265.9, avgTtftSec: 4.5, rateSamples: 400, ttftSamples: 420 },
        },
      },
    ],
  });

  const fakeDoc = {
    hidden: false,
    body,
    documentElement: body,
    createElement: (tag: string) => new StatsEl(tag),
    createElementNS: (_ns: string, tag: string) => new StatsEl(tag),
    createTextNode: (t: string) => ({ nodeType: 3, nodeValue: t }),
    querySelector: (sel: string) => body.querySelectorAll(sel)[0] ?? null,
    querySelectorAll: (sel: string) => {
      if (sel.includes('overview-panel') || sel.includes('data-overview-panel')) return [panel];
      return body.querySelectorAll(sel);
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const fakeWin = {
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, v),
    },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
    getComputedStyle: () => ({ position: 'static' }),
  };

  class FakeObs {
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }

  Object.assign(globalThis, {
    document: fakeDoc,
    window: fakeWin,
    HTMLElement: StatsEl,
    Element: StatsEl,
    MutationObserver: FakeObs,
  });

  (sharedTelemetryStore as unknown as Record<string, unknown>).getEntry = () => ({
    snapshot: snap,
    fetchedAtMs: Date.now(),
    stepCount: 20,
    lastModifiedMs: null,
    lastFetchOk: true,
    viaRpc: true,
    consecutiveMisses: 0,
    inFlight: null,
  });
  (sharedTelemetryStore as unknown as Record<string, unknown>).request = () => {};
  (sharedTelemetryStore as unknown as Record<string, unknown>).needsRetry = () => false;
  (sharedTelemetryStore as unknown as Record<string, unknown>).subscribe = () => () => {};

  try {
    const handle = mountSessionStats({
      ...DEFAULT_CONFIG,
      i18n: { ...DEFAULT_CONFIG.i18n, enabled: true },
      sidebar: { ...DEFAULT_CONFIG.sidebar, overviewStats: true, hoverStats: false },
    });

    const sectionEl = scrollWrap.children.find(
      (c) => c.getAttribute('data-agt-overview-stats') === 'true'
    ) as StatsEl | undefined;
    assert.ok(sectionEl, 'overview stats section mounted');
    const bodyEl = sectionEl.children.find((c) => c.className === 'agt-ov-stats-body') as StatsEl;
    assert.ok(bodyEl, 'overview stats body rendered');

    // Default 7d dimension: Neon 115.1 vs 135 -> 慢 15% (warn), TTFT 慢 29% (warn), cache 86.9% vs 94.9% -> 低 8.0% (warn, neutral value color)
    assert.match(bodyEl.innerHTML, /未缓存 /);
    assert.match(bodyEl.innerHTML, /总 Token .*：缓存读取 437\.51M，未缓存 /);
    assert.match(bodyEl.innerHTML, /生成速度/);
    assert.match(bodyEl.innerHTML, /data-tone="warn">慢 15%</);
    assert.match(bodyEl.innerHTML, /115\.1 tok\/s/);
    assert.match(bodyEl.innerHTML, /历史 135/);
    assert.match(bodyEl.innerHTML, /data-tone="warn">低 8\.0%</);
    assert.match(bodyEl.innerHTML, /data-tone="warn">慢 29%</);
    assert.match(bodyEl.innerHTML, /data-level="neutral" data-agt-roll-key="stats:cache"/);
    assert.match(bodyEl.innerHTML, /历史 94\.9% 命中 438M/);
    assert.match(bodyEl.innerHTML, /近7天历史 94\.90%，低 8\.0 个百分点，缓存读取 437\.51M/);
    assert.match(bodyEl.innerHTML, />历史对比</);
    assert.match(bodyEl.innerHTML, /data-agt-speed-dim="7d" aria-pressed="true"/);
    assert.match(bodyEl.innerHTML, /近7天 135 近期变慢 23%/);
    assert.match(bodyEl.innerHTML, /agt-stats-spark-ref/);
    assert.match(bodyEl.innerHTML, /\+1 模型/);
    // Multi-model sparkline filters to active Neon samples (no 290.0 Hydrogen spike)
    assert.doesNotMatch(bodyEl.innerHTML, /290\.0 tok\/s/);

    // Switch dimension to '24h' (近24小时) -> 115.1 vs 121.2 (慢 5%, warn-soft), TTFT 10.8 vs 8.1 (慢 33%, warn), cache 86.9% vs 88.0% (低 1.1%, warn-soft, neutral value color)
    bodyEl.dispatchClick({
      closest: (sel: string) =>
        sel === '[data-agt-speed-dim]' ? { getAttribute: () => '24h' } : null,
    });
    assert.equal(storage.get('agt:stats:speedDim'), '24h');
    assert.match(bodyEl.innerHTML, /生成速度/);
    assert.match(bodyEl.innerHTML, /115\.1 tok\/s/);
    assert.match(bodyEl.innerHTML, /历史 121/);
    assert.match(bodyEl.innerHTML, /data-tone="warn-soft">慢 5%</);
    assert.match(bodyEl.innerHTML, /data-tone="warn">慢 33%</);
    assert.match(bodyEl.innerHTML, /data-tone="warn-soft">低 1\.1%</);
    assert.match(bodyEl.innerHTML, /近24小时历史 88\.00%，低 1\.1 个百分点/);
    assert.match(bodyEl.innerHTML, /data-level="neutral" data-agt-roll-key="stats:cache"/);
    assert.match(bodyEl.innerHTML, /历史 88\.0% 命中 438M/);
    assert.match(bodyEl.innerHTML, /近24小时 121 近期变慢 23%/);
    assert.match(bodyEl.innerHTML, /data-agt-speed-dim="24h" aria-pressed="true"/);

    // Switch dimension to 'all' (全部) -> 115.1 vs 115.1 (0%, 持平), cache 86.9% vs 86.9% (0.0%, 持平)
    bodyEl.dispatchClick({
      closest: (sel: string) =>
        sel === '[data-agt-speed-dim]' ? { getAttribute: () => 'all' } : null,
    });
    assert.equal(storage.get('agt:stats:speedDim'), 'all');
    assert.equal((bodyEl.innerHTML.match(/data-tone="muted">持平</g) ?? []).length, 2);
    assert.match(bodyEl.innerHTML, /全部历史 86\.90%，与历史持平/);
    assert.match(bodyEl.innerHTML, /data-level="neutral" data-agt-roll-key="stats:cache"/);

    // Switch dimension to '30d' (近30天) -> 115.1 vs 133 (慢 13%, warn), TTFT 慢 26% (warn), cache 86.9% vs 84.0% (高 2.9%, ok, neutral value color)
    bodyEl.dispatchClick({
      closest: (sel: string) =>
        sel === '[data-agt-speed-dim]' ? { getAttribute: () => '30d' } : null,
    });
    assert.equal(storage.get('agt:stats:speedDim'), '30d');
    assert.match(bodyEl.innerHTML, /历史 133/);
    assert.match(bodyEl.innerHTML, /data-tone="warn">慢 13%</);
    assert.match(bodyEl.innerHTML, /data-tone="warn">慢 26%</);
    assert.match(bodyEl.innerHTML, /data-tone="ok">高 2\.9%</);
    assert.match(bodyEl.innerHTML, /data-level="neutral" data-agt-roll-key="stats:cache"/);
    assert.match(bodyEl.innerHTML, /历史 84\.0% 命中 438M/);

    // Expand '+1 模型' multi-model split
    bodyEl.dispatchClick({
      closest: (sel: string) =>
        sel === '[data-agt-model-split-toggle]' ? { getAttribute: () => 'true' } : null,
    });
    assert.match(bodyEl.innerHTML, />收起</);
    assert.match(bodyEl.innerHTML, /Gemini 4 Hydrogen \(40\)/);

    handle.dispose();
  } finally {
    (sharedTelemetryStore as unknown as Record<string, unknown>).getEntry = prevGetEntry;
    (sharedTelemetryStore as unknown as Record<string, unknown>).request = prevRequest;
    (sharedTelemetryStore as unknown as Record<string, unknown>).needsRetry = prevNeedsRetry;
    (sharedTelemetryStore as unknown as Record<string, unknown>).subscribe = prevSubscribe;
    Object.assign(globalThis, {
      document: prevDoc,
      window: prevWin,
      HTMLElement: prevHtmlEl,
      Element: prevEl,
      MutationObserver: prevObs,
    });
  }
});

test('mountSessionStats redraws sparkline curve and header to match selected time dimension trend', () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevHtmlEl = globalThis.HTMLElement;
  const prevEl = globalThis.Element;
  const prevObs = globalThis.MutationObserver;
  const prevGetEntry = sharedTelemetryStore.getEntry;
  const prevRequest = sharedTelemetryStore.request;
  const prevNeedsRetry = sharedTelemetryStore.needsRetry;
  const prevSubscribe = sharedTelemetryStore.subscribe;

  class TrendEl extends MockDomNode {
    hidden = false;
    title = '';
    private _innerHtml = '';
    style: Record<string, string> = {};
    get innerHTML() {
      return this._innerHtml;
    }
    set innerHTML(val: string) {
      this._innerHtml = String(val);
    }
    get classList() {
      return { contains: (token: string) => this.className.split(/\s+/).includes(token) };
    }
    override append(...nodes: Array<MockDomNode | string>) {
      for (const n of nodes) if (typeof n !== 'string') this.appendChild(n);
    }
    removeAttribute(name: string) {
      this.attrs.delete(name);
    }
    dispatchClick(target: unknown) {
      for (const fn of this.listeners.get('click') ?? []) fn({ target });
    }
  }

  const cid = 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const body = new TrendEl('body');
  const panel = new TrendEl('div');
  panel.setAttribute('data-overview-panel', 'true');
  panel.setAttribute('data-layout', 'cards');
  panel.setAttribute('data-cascade-id', cid);
  const scrollWrap = new TrendEl('div');
  scrollWrap.className = 'overflow-y-auto';
  panel.appendChild(scrollWrap);
  body.appendChild(panel);

  const storage = new Map<string, string>();
  const baseMs = Date.UTC(2026, 11, 10, 12, 0, 0);
  const snap = makeSnap({
    cascadeId: cid,
    activeModel: 'Gemini 4 Neon',
    modelLabel: 'Gemini 4 Neon',
    avgTps: 144,
    modelSpeeds: [
      {
        model: 'Gemini 4 Neon',
        calls: 80,
        avgTps: 144,
        peakTps: 263,
        latestTps: 165.4,
        avgTtftSec: 8.4,
        rateSamples: 80,
        ttftSamples: 80,
        cacheHitRate: 0.968,
        cacheSamples: 80,
        intraRecentTps: 145,
        intraFirstHalfTps: 144,
        intraRecentTtftSec: 8.4,
        intraFirstHalfTtftSec: 8.4,
        baselines: {
          h24: {
            avgTps: 161,
            avgTtftSec: 7.5,
            rateSamples: 90,
            ttftSamples: 90,
            cacheHitRate: 0.97,
            cacheSamples: 90,
            trend: [
              { tsMs: baseMs - 6 * 3_600_000, tps: 171.2, n: 12 },
              { tsMs: baseMs - 3 * 3_600_000, tps: 158.4, n: 18 },
              { tsMs: baseMs, tps: 163.5, n: 9 },
            ],
          },
          d7: {
            avgTps: 152,
            avgTtftSec: 7.9,
            rateSamples: 500,
            ttftSamples: 500,
            cacheHitRate: 0.96,
            cacheSamples: 500,
            trend: [
              { tsMs: baseMs - 5 * 86_400_000, tps: 141.3, n: 45 },
              { tsMs: baseMs - 2 * 86_400_000, tps: 156.7, n: 62 },
              { tsMs: baseMs, tps: 149.8, n: 33 },
            ],
          },
          d30: {
            avgTps: 138,
            avgTtftSec: 8.8,
            rateSamples: 1200,
            ttftSamples: 1200,
            cacheHitRate: 0.95,
            cacheSamples: 1200,
            trend: [
              { tsMs: baseMs - 20 * 86_400_000, tps: 122.6, n: 110 },
              { tsMs: baseMs - 10 * 86_400_000, tps: 139.4, n: 140 },
            ],
          },
        },
      },
    ],
  });

  const fakeDoc = {
    hidden: false,
    body,
    documentElement: body,
    createElement: (tag: string) => new TrendEl(tag),
    createElementNS: (_ns: string, tag: string) => new TrendEl(tag),
    createTextNode: (t: string) => ({ nodeType: 3, nodeValue: t }),
    querySelector: (sel: string) => body.querySelectorAll(sel)[0] ?? null,
    querySelectorAll: (sel: string) =>
      sel.includes('overview-panel') || sel.includes('data-overview-panel')
        ? [panel]
        : body.querySelectorAll(sel),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const fakeWin = {
    localStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => storage.set(k, v),
    },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
    getComputedStyle: () => ({ position: 'static' }),
  };
  class FakeObs {
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }

  Object.assign(globalThis, {
    document: fakeDoc,
    window: fakeWin,
    HTMLElement: TrendEl,
    Element: TrendEl,
    MutationObserver: FakeObs,
  });
  (sharedTelemetryStore as unknown as Record<string, unknown>).getEntry = () => ({
    snapshot: snap,
    fetchedAtMs: Date.now(),
    stepCount: 20,
    lastModifiedMs: null,
    lastFetchOk: true,
    viaRpc: true,
    consecutiveMisses: 0,
    inFlight: null,
  });
  (sharedTelemetryStore as unknown as Record<string, unknown>).request = () => {};
  (sharedTelemetryStore as unknown as Record<string, unknown>).needsRetry = () => false;
  (sharedTelemetryStore as unknown as Record<string, unknown>).subscribe = () => () => {};

  try {
    const handle = mountSessionStats({
      ...DEFAULT_CONFIG,
      i18n: { ...DEFAULT_CONFIG.i18n, enabled: true },
      sidebar: { ...DEFAULT_CONFIG.sidebar, overviewStats: true, hoverStats: false },
    });
    const sectionEl = scrollWrap.children.find(
      (c) => c.getAttribute('data-agt-overview-stats') === 'true'
    ) as TrendEl;
    const bodyEl = sectionEl.children.find((c) => c.className === 'agt-ov-stats-body') as TrendEl;

    // Default 7d trend renders separate title + numeric roll value + 当前 144 reference label
    assert.match(bodyEl.innerHTML, /<span class="agt-stats-spark-title">近7天速度<\/span><span class="agt-stats-spark-val" data-agt-roll-key="stats:spark:val" data-agt-roll-val="152\.0">152 tok\/s<\/span>/);
    assert.match(bodyEl.innerHTML, /当前 144/);
    assert.match(bodyEl.innerHTML, /data-val="141\.3 tok\/s"/);
    assert.match(bodyEl.innerHTML, /45次/);
    assert.doesNotMatch(bodyEl.innerHTML, /171\.2 tok\/s/);

    // Switch to 24h -> sparkline redraws to 24h trend series
    bodyEl.dispatchClick({
      closest: (sel: string) =>
        sel === '[data-agt-speed-dim]' ? { getAttribute: () => '24h' } : null,
    });
    assert.match(bodyEl.innerHTML, /<span class="agt-stats-spark-title">近24小时速度<\/span><span class="agt-stats-spark-val" data-agt-roll-key="stats:spark:val" data-agt-roll-val="161\.0">161 tok\/s<\/span>/);
    assert.match(bodyEl.innerHTML, /data-val="171\.2 tok\/s"/);
    assert.match(bodyEl.innerHTML, /12次/);
    assert.doesNotMatch(bodyEl.innerHTML, /141\.3 tok\/s/);

    // Switch to 30d -> sparkline redraws to 30d daily trend series
    bodyEl.dispatchClick({
      closest: (sel: string) =>
        sel === '[data-agt-speed-dim]' ? { getAttribute: () => '30d' } : null,
    });
    assert.match(bodyEl.innerHTML, /<span class="agt-stats-spark-title">近30天速度<\/span><span class="agt-stats-spark-val" data-agt-roll-key="stats:spark:val" data-agt-roll-val="138\.0">138 tok\/s<\/span>/);
    assert.match(bodyEl.innerHTML, /data-val="122\.6 tok\/s"/);
    assert.match(bodyEl.innerHTML, /110次/);
    assert.doesNotMatch(bodyEl.innerHTML, /171\.2 tok\/s/);

    handle.dispose();
  } finally {
    (sharedTelemetryStore as unknown as Record<string, unknown>).getEntry = prevGetEntry;
    (sharedTelemetryStore as unknown as Record<string, unknown>).request = prevRequest;
    (sharedTelemetryStore as unknown as Record<string, unknown>).needsRetry = prevNeedsRetry;
    (sharedTelemetryStore as unknown as Record<string, unknown>).subscribe = prevSubscribe;
    Object.assign(globalThis, {
      document: prevDoc,
      window: prevWin,
      HTMLElement: prevHtmlEl,
      Element: prevEl,
      MutationObserver: prevObs,
    });
  }
});

test('mountSessionStats scheduleFullSync does not dismiss toolbar-card when hover popup is already attached or suppressed', () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevHtmlEl = globalThis.HTMLElement;
  const prevEl = globalThis.Element;
  const prevObs = globalThis.MutationObserver;
  const prevGetEntry = sharedTelemetryStore.getEntry;
  const prevRequest = sharedTelemetryStore.request;
  const prevNeedsRetry = sharedTelemetryStore.needsRetry;
  const prevSubscribe = sharedTelemetryStore.subscribe;
  resetOverlayBus();

  const cid = '22222222-3333-4444-8555-666666666666';
  const listeners: Array<() => void> = [];
  let stateObj = {
    trajectorySummaries: { summaries: { [cid]: { status: 2, stepCount: 10 } } },
    sidePanelV2: {},
    conversation: {},
    multiConvoLayout: {},
  };
  const fakeStore = {
    getState: () => stateObj,
    subscribe: (fn: () => void) => {
      listeners.push(fn);
      return () => {
        const i = listeners.indexOf(fn);
        if (i >= 0) listeners.splice(i, 1);
      };
    },
  };

  class StubEl {
    tagName: string;
    className = '';
    innerHTML = '';
    hidden = false;
    style: Record<string, string> = {};
    parentElement: StubEl | null = null;
    children: StubEl[] = [];
    attrs = new Map<string, string>();
    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }
    get isConnected(): boolean {
      return true;
    }
    setAttribute(k: string, v: string) {
      this.attrs.set(k, v);
    }
    getAttribute(k: string) {
      return this.attrs.get(k) ?? null;
    }
    hasAttribute(k: string) {
      return this.attrs.has(k);
    }
    removeAttribute(k: string) {
      this.attrs.delete(k);
    }
    appendChild(child: StubEl) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    remove() {
      if (!this.parentElement) return;
      const i = this.parentElement.children.indexOf(this);
      if (i >= 0) this.parentElement.children.splice(i, 1);
      this.parentElement = null;
    }
    querySelector(sel: string): StubEl | null {
      for (const ch of this.children) {
        if (sel.includes('data-agt-hover-stats') && ch.hasAttribute('data-agt-hover-stats')) return ch;
      }
      return null;
    }
    querySelectorAll() {
      return [];
    }
    matches(sel: string) {
      return sel === '[data-hover-card-popup]' && this.hasAttribute('data-hover-card-popup');
    }
    addEventListener() {}
    removeEventListener() {}
    getBoundingClientRect() {
      return { left: 100, top: 100, right: 340, bottom: 260, width: 240, height: 160 };
    }
  }

  const popupEl = new StubEl('div');
  popupEl.setAttribute('data-hover-card-popup', '');
  (popupEl as unknown as Record<string, unknown>).__reactFiber$test = {
    memoizedProps: { cascadeId: cid },
    return: {
      memoizedProps: { 'data-testid': 'conversation-list-sidebar' },
    },
  };

  const rootEl = new StubEl('div');
  (rootEl as unknown as Record<string, unknown>).__reactFiber$root = {
    memoizedProps: { value: { store: fakeStore } },
  };
  const body = new StubEl('body');
  body.appendChild(rootEl);
  body.appendChild(popupEl);

  const fakeDoc = {
    hidden: false,
    body,
    documentElement: new StubEl('html'),
    getElementById: (id: string) => (id === 'root' ? rootEl : null),
    createElement: (tag: string) => new StubEl(tag),
    querySelectorAll: (sel: string) => (sel === '[data-hover-card-popup]' ? [popupEl] : []),
    querySelector: (sel: string) => (sel.includes('conversation-row-sidebar') ? rootEl : null),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const fakeWin = {
    innerHeight: 800,
    innerWidth: 1200,
    addEventListener: () => {},
    removeEventListener: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: () => 1,
    clearTimeout: () => {},
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
    getComputedStyle: () => ({ position: 'static' }),
  };
  class FakeObs {
    observe() {}
    disconnect() {}
  }

  Object.assign(globalThis, {
    document: fakeDoc,
    window: fakeWin,
    HTMLElement: StubEl,
    Element: StubEl,
    MutationObserver: FakeObs,
  });
  (sharedTelemetryStore as unknown as Record<string, unknown>).getEntry = () => null;
  (sharedTelemetryStore as unknown as Record<string, unknown>).request = () => {};
  (sharedTelemetryStore as unknown as Record<string, unknown>).needsRetry = () => false;
  (sharedTelemetryStore as unknown as Record<string, unknown>).subscribe = () => () => {};

  let toolbarClosedCount = 0;
  const unsubToolbar = registerOverlay('toolbar-card', () => {
    toolbarClosedCount += 1;
  });

  try {
    const handle = mountSessionStats({
      ...DEFAULT_CONFIG,
      sidebar: { ...DEFAULT_CONFIG.sidebar, overviewStats: false, hoverStats: true },
    });

    // Initial attachment of visible sidebar hover popup notifies overlay bus once.
    assert.equal(toolbarClosedCount, 1);

    // Opening toolbar-card suppresses the existing sidebar hover popup.
    notifyOverlayOpen('toolbar-card');
    assert.equal(popupEl.getAttribute('data-agt-hc-suppressed'), 'true');

    // Subsequent Redux store updates must NOT unsuppress or re-notify overlay-bus to kill toolbar-card.
    toolbarClosedCount = 0;
    stateObj = {
      ...stateObj,
      trajectorySummaries: { summaries: { [cid]: { status: 2, stepCount: 11 } } },
    };
    for (const fn of listeners) fn();
    assert.equal(toolbarClosedCount, 0, 'Redux tick must not dismiss open toolbar-card');
    assert.equal(popupEl.getAttribute('data-agt-hc-suppressed'), 'true');

    handle.dispose();
  } finally {
    unsubToolbar();
    resetOverlayBus();
    (sharedTelemetryStore as unknown as Record<string, unknown>).getEntry = prevGetEntry;
    (sharedTelemetryStore as unknown as Record<string, unknown>).request = prevRequest;
    (sharedTelemetryStore as unknown as Record<string, unknown>).needsRetry = prevNeedsRetry;
    (sharedTelemetryStore as unknown as Record<string, unknown>).subscribe = prevSubscribe;
    Object.assign(globalThis, {
      document: prevDoc,
      window: prevWin,
      HTMLElement: prevHtmlEl,
      Element: prevEl,
      MutationObserver: prevObs,
    });
  }
});

test('session stats audit regressions: neutral cache val, stable multi-model cache rate, equal-display flat, zh TTFT unit, waiting meta, and non-dup completed hover', () => {
  // 1. Waiting status keeps thinking/reply breakdown in meta row 2 instead of duplicating header badge.
  const waitingMeta = buildStatsMetaHtml({
    snap: makeSnap(),
    live: makeLive({ kind: 'waiting', isRunning: true, waitingCount: 1, runningStartMs: 1_764_687_692_000 }),
    nowMs: 1_764_687_720_000,
    isZh: true,
    mode: 'overview',
  });
  assert.match(waitingMeta, /思考 6\.9K\u2003回答 13\.4K/);
  assert.doesNotMatch(waitingMeta, /待确认/);

  // 2. Overview & hover card UI checks: equal-display speed -> 持平, Chinese TTFT unit -> 秒,
  //    stable multi-model cache rate when dim has no baseline, 99.96% base -> 99.9%, completed hover no duplicate clock.
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevHtmlEl = globalThis.HTMLElement;
  const prevEl = globalThis.Element;
  const prevObs = globalThis.MutationObserver;
  const prevGetEntry = sharedTelemetryStore.getEntry;
  const prevRequest = sharedTelemetryStore.request;
  const prevNeedsRetry = sharedTelemetryStore.needsRetry;
  const prevSubscribe = sharedTelemetryStore.subscribe;

  class AuditEl extends MockDomNode {
    hidden = false;
    title = '';
    private _innerHtml = '';
    style: Record<string, string> = {};
    get innerHTML() { return this._innerHtml; }
    set innerHTML(val: string) { this._innerHtml = String(val); }
    get classList() { return { contains: (tok: string) => this.className.split(/\s+/).includes(tok) }; }
    override append(...nodes: Array<MockDomNode | string>) {
      for (const n of nodes) if (typeof n !== 'string') this.appendChild(n);
    }
    removeAttribute(name: string) { this.attrs.delete(name); }
    dispatchClick(target: unknown) {
      for (const fn of this.listeners.get('click') ?? []) fn({ target });
    }
  }

  const cid = '99999999-aaaa-4bbb-8ccc-dddddddddddd';
  const body = new AuditEl('body');
  const rootEl = new AuditEl('div');
  rootEl.id = 'root';
  (rootEl as unknown as Record<string, unknown>).__reactFiber$test = {
    memoizedProps: {
      value: {
        store: {
          getState: () => ({ trajectorySummaries: { summaries: { [cid]: { status: 1, stepCount: 10 } } } }),
          subscribe: () => () => {},
          dispatch: () => {},
        },
      },
    },
  };
  body.appendChild(rootEl);
  const panel = new AuditEl('div');
  panel.setAttribute('data-overview-panel', 'true');
  panel.setAttribute('data-cascade-id', cid);
  const scrollWrap = new AuditEl('div');
  scrollWrap.className = 'overflow-y-auto';
  panel.appendChild(scrollWrap);
  body.appendChild(panel);

  const popup = new AuditEl('div');
  popup.setAttribute('data-hover-card-popup', '');
  (popup as unknown as Record<string, unknown>).__reactFiber$test = {
    memoizedProps: { cascadeId: cid },
    return: {
      memoizedProps: { 'data-testid': 'conversation-list-sidebar' },
    },
  };
  body.appendChild(popup);

  const storage = new Map<string, string>([['agt:stats:speedDim', '7d']]);
  const snap = makeSnap({
    cascadeId: cid,
    cacheHitRate: 0.72,
    cacheWarn: false,
    activeModel: 'Gemini 4 Neon',
    modelSpeeds: [
      {
        model: 'Gemini 4 Neon',
        calls: 20,
        avgTps: 158.4,
        peakTps: 210,
        latestTps: 160,
        avgTtftSec: 8.4,
        rateSamples: 20,
        ttftSamples: 20,
        cacheHitRate: 0.96,
        cacheSamples: 20,
        intraRecentTps: null,
        intraFirstHalfTps: null,
        intraRecentTtftSec: null,
        intraFirstHalfTtftSec: null,
        baselines: {
          // 7d: 158.4 vs 157.6 -> both display 158 -> must show 持平, NOT 快 1%; baseCache 99.96% -> 99.9%
          d7: { avgTps: 157.6, avgTtftSec: 8.4, rateSamples: 100, ttftSamples: 100, cacheHitRate: 0.9996, cacheSamples: 100 },
          // 24h intentionally missing -> activeModel cacheHitRate (96.00%) must NOT jump to snap.cacheHitRate (72.00%)!
        },
      },
    ],
  });

  Object.assign(globalThis, {
    document: {
      hidden: false,
      body,
      documentElement: body,
      createElement: (tag: string) => new AuditEl(tag),
      createElementNS: (_ns: string, tag: string) => new AuditEl(tag),
      createTextNode: (t: string) => ({ nodeType: 3, nodeValue: t }),
      getElementById: (id: string) => (id === 'root' ? rootEl : null),
      querySelector: (sel: string) =>
        sel.includes('conversation-row-sidebar') ? rootEl : body.querySelectorAll(sel)[0] ?? null,
      querySelectorAll: (sel: string) => {
        if (sel.includes('overview-panel')) return [panel];
        if (sel.includes('hover-card-popup')) return [popup];
        return body.querySelectorAll(sel);
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    window: {
      innerHeight: 900,
      localStorage: { getItem: (k: string) => storage.get(k) ?? null, setItem: (k: string, v: string) => storage.set(k, v) },
      setInterval: () => 1,
      clearInterval: () => {},
      setTimeout: () => 1,
      clearTimeout: () => {},
      requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
      cancelAnimationFrame: () => {},
      getComputedStyle: () => ({ position: 'static' }),
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    HTMLElement: AuditEl,
    Element: AuditEl,
    MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
  });

  (sharedTelemetryStore as unknown as Record<string, unknown>).getEntry = () => ({ snapshot: snap, inFlight: null });
  (sharedTelemetryStore as unknown as Record<string, unknown>).request = () => {};
  (sharedTelemetryStore as unknown as Record<string, unknown>).needsRetry = () => false;
  (sharedTelemetryStore as unknown as Record<string, unknown>).subscribe = () => () => {};

  try {
    const handle = mountSessionStats(
      {
        ...DEFAULT_CONFIG,
        i18n: { ...DEFAULT_CONFIG.i18n, enabled: true },
        sidebar: { ...DEFAULT_CONFIG.sidebar, overviewStats: true, hoverStats: true },
      },
      { getSidebarTiming: () => ({ runningStartMs: null, completedDurationMs: 42_000 }) }
    );
    const sec = scrollWrap.children.find((c) => c.getAttribute('data-agt-overview-stats') === 'true') as AuditEl;
    const bodyEl = sec.children.find((c) => c.className === 'agt-ov-stats-body') as AuditEl;

    // 158.4 vs 157.6 both display 158 -> badge must be 持平 (not 快 1%), Chinese TTFT tooltip uses 秒 (not s), 99.96% -> 99.9%
    assert.match(bodyEl.innerHTML, /158 tok\/s/);
    assert.match(bodyEl.innerHTML, /历史 158/);
    assert.match(bodyEl.innerHTML, /data-tone="muted">持平</);
    assert.doesNotMatch(bodyEl.innerHTML, /快 1%/);
    assert.match(bodyEl.innerHTML, /首字延迟 8\.4秒/);
    assert.doesNotMatch(bodyEl.innerHTML, /首字延迟 8\.4s/);
    assert.match(bodyEl.innerHTML, /历史 99\.9%/);
    assert.doesNotMatch(bodyEl.innerHTML, /历史 100\.0%/);
    assert.match(bodyEl.innerHTML, /96\.00%/);

    // Switch to 24h (no baseline): main cache value must stay 96.00% (never jump to 72.00%)
    bodyEl.dispatchClick({
      closest: (sel: string) => (sel === '[data-agt-speed-dim]' ? { getAttribute: () => '24h' } : null),
    });
    assert.match(bodyEl.innerHTML, /96\.00%/);
    assert.doesNotMatch(bodyEl.innerHTML, /72\.00%/);
    assert.match(bodyEl.innerHTML, /暂无近24小时历史/);

    // Completed hover card renders 00:42 once (not "已完成 00:42" + "00:42")
    const hcSec = popup.children.find((c) => c.getAttribute('data-agt-hover-stats') === 'true') as AuditEl;
    assert.ok(hcSec, 'hover stats section attached');
    assert.match(hcSec.innerHTML, /<span>已完成<\/span>/);
    assert.equal((hcSec.innerHTML.match(/00:42/g) ?? []).length, 1);

    handle.dispose();
  } finally {
    (sharedTelemetryStore as unknown as Record<string, unknown>).getEntry = prevGetEntry;
    (sharedTelemetryStore as unknown as Record<string, unknown>).request = prevRequest;
    (sharedTelemetryStore as unknown as Record<string, unknown>).needsRetry = prevNeedsRetry;
    (sharedTelemetryStore as unknown as Record<string, unknown>).subscribe = prevSubscribe;
    Object.assign(globalThis, {
      document: prevDoc,
      window: prevWin,
      HTMLElement: prevHtmlEl,
      Element: prevEl,
      MutationObserver: prevObs,
    });
  }
});
