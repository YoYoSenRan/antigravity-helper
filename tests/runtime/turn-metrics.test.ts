import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createTurnMetricsReader } from '../../src/node/features/turn-metrics.ts';
import {
  createTurnMetricsHoverController,
  type TurnPopoverPlacement,
} from '../../src/runtime/features/turn-metrics/hover.ts';
import {
  buildTurnPopoverHtml,
  findToolbarActionRow,
  mountTurnMetrics,
  readToolbarFiberMeta,
  TURN_METRICS_INLINE_CLASS,
  TURN_METRICS_POPOVER_ID,
  TURN_METRICS_TRIGGER_CLASS,
} from '../../src/runtime/features/turn-metrics/index.ts';
import { resetOverlayBus } from '../../src/runtime/host/overlay-bus.ts';
import { DEFAULT_CONFIG, normalizeConfig } from '../../src/shared/core/config.ts';
import { parseRpcRequest } from '../../src/shared/core/rpc.ts';
import { getActiveRuntimeSlices } from '../../src/shared/core/slices.ts';
import {
  buildTurnMetricsFromMemorySteps,
  computeTokenBreakdownPcts,
  extractTurnStepBounds,
  matchTurnMetrics,
  mergeTurnMetricsItems,
  type TurnMetricsItem,
} from '../../src/shared/features/turn-metrics.ts';

function encodeVarint(value: number | bigint): number[] {
  let v = BigInt(value);
  const out: number[] = [];
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    out.push(b);
  } while (v > 0n);
  return out;
}

function pbVarintField(fieldNum: number, value: number | bigint): Uint8Array {
  return Uint8Array.from([...encodeVarint((fieldNum << 3) | 0), ...encodeVarint(value)]);
}

function pbBytesField(fieldNum: number, payload: Uint8Array): Uint8Array {
  return Uint8Array.from([
    ...encodeVarint((fieldNum << 3) | 2),
    ...encodeVarint(payload.length),
    ...payload,
  ]);
}

function pbStringField(fieldNum: number, text: string): Uint8Array {
  return pbBytesField(fieldNum, new TextEncoder().encode(text));
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function pbDuration(sec: number): Uint8Array {
  const whole = Math.floor(sec);
  const nanos = Math.round((sec - whole) * 1_000_000_000);
  const parts: Uint8Array[] = [];
  if (whole > 0) parts.push(pbVarintField(1, whole));
  if (nanos > 0) parts.push(pbVarintField(2, nanos));
  return concatBytes(...parts);
}

function pbTimestampMs(ms: number): Uint8Array {
  const whole = Math.floor(ms / 1000);
  const nanos = Math.round((ms - whole * 1000) * 1_000_000);
  const parts = [pbVarintField(1, whole)];
  if (nanos > 0) parts.push(pbVarintField(2, nanos));
  return concatBytes(...parts);
}

function makeToolMetaBlob(startedMs: number, completedMs: number): Uint8Array {
  return concatBytes(
    pbBytesField(1, pbTimestampMs(startedMs)),
    pbBytesField(32, pbTimestampMs(startedMs)),
    pbBytesField(8, pbTimestampMs(completedMs))
  );
}

function makeGenMetadataBlob(opts: {
  stepIdx: number;
  modelId: string;
  modelLabel: string;
  inputTokens: number;
  outputTokens: number;
  responseOutputTokens?: number;
  thinkingOutputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  ttftSec?: number;
  streamSec?: number;
  responseId?: string;
  errorCode?: number;
}): Uint8Array {
  const usageParts: Uint8Array[] = [
    pbVarintField(2, opts.inputTokens),
    pbVarintField(3, opts.outputTokens),
  ];
  if (opts.cacheWriteTokens) usageParts.push(pbVarintField(4, opts.cacheWriteTokens));
  if (opts.cacheReadTokens) usageParts.push(pbVarintField(5, opts.cacheReadTokens));
  if (opts.responseId) usageParts.push(pbStringField(7, opts.responseId));
  if (opts.responseOutputTokens) usageParts.push(pbVarintField(9, opts.responseOutputTokens));
  if (opts.thinkingOutputTokens) usageParts.push(pbVarintField(10, opts.thinkingOutputTokens));

  const chatParts: Uint8Array[] = [
    pbBytesField(4, concatBytes(...usageParts)),
    pbStringField(19, opts.modelId),
    pbStringField(21, opts.modelLabel),
  ];
  if (opts.ttftSec !== undefined) chatParts.push(pbBytesField(11, pbDuration(opts.ttftSec)));
  if (opts.streamSec !== undefined) chatParts.push(pbBytesField(12, pbDuration(opts.streamSec)));
  if (opts.errorCode) {
    chatParts.push(pbBytesField(17, pbVarintField(5, opts.errorCode)));
  }

  return concatBytes(
    pbBytesField(1, concatBytes(...chatParts)),
    pbVarintField(2, opts.stepIdx)
  );
}

test('turnMetrics config defaults, slice gating, and RPC allowlist', () => {
  assert.equal(DEFAULT_CONFIG.turnMetrics.enabled, true);
  assert.equal(normalizeConfig({}).turnMetrics.enabled, true);
  assert.equal(normalizeConfig({ turnMetrics: { enabled: false } }).turnMetrics.enabled, false);

  const onCfg = normalizeConfig({ turnMetrics: { enabled: true } });
  const offCfg = normalizeConfig({ turnMetrics: { enabled: false } });
  assert.equal(getActiveRuntimeSlices(onCfg).includes('turn-metrics'), true);
  assert.equal(getActiveRuntimeSlices(offCfg).includes('turn-metrics'), false);

  const req = parseRpcRequest(
    JSON.stringify({
      id: 42,
      method: 'telemetry.getTurns',
      params: { cascadeId: '11111111-1111-4111-8111-111111111111' },
    })
  );
  assert.ok(req);
  assert.equal(req.method, 'telemetry.getTurns');
});

test('extractTurnStepBounds, matchTurnMetrics, mergeTurnMetricsItems, and memory fallback', () => {
  const steps = [
    {
      step: { case: 'userInput' },
      metadata: {
        sourceTrajectoryStepInfo: { stepIndex: 10 },
        createdAt: { seconds: 1700000000, nanos: 0 },
      },
    },
    {
      step: { case: 'plannerResponse' },
      metadata: {
        sourceTrajectoryStepInfo: { stepIndex: 11 },
        createdAt: { seconds: 1700000001, nanos: 0 },
        viewableAt: { seconds: 1700000004, nanos: 0 },
        finishedGeneratingAt: { seconds: 1700000014, nanos: 0 },
        modelLabel: 'Gemini 4 Neon (XHigh)',
        modelUsage: {
          inputTokens: 4000,
          outputTokens: 1500,
          responseOutputTokens: 1000,
          thinkingOutputTokens: 500,
          cacheReadTokens: 96000,
          responseId: 'resp-1',
        },
      },
    },
    {
      step: { case: 'generic' },
      metadata: {
        sourceTrajectoryStepInfo: { stepIndex: 12 },
        startedAt: { seconds: 1700000015, nanos: 0 },
        completedAt: { seconds: 1700000018, nanos: 500_000_000 },
      },
    },
  ];

  const bounds = extractTurnStepBounds(steps);
  assert.deepEqual(bounds, { userStepIdx: 10, minStepIdx: 10, maxStepIdx: 12 });

  const memItem = buildTurnMetricsFromMemorySteps(steps);
  assert.ok(memItem);
  assert.equal(memItem.requestCount, 1);
  assert.equal(memItem.totalTokens, 101_500);
  assert.equal(memItem.cacheHitRate, 0.96);
  assert.equal(memItem.avgTps, 150);
  assert.equal(memItem.avgTtftSec, 3);
  assert.equal(memItem.modelTimeSec, 13);
  assert.equal(memItem.toolTimeSec, 3.5);
  assert.equal(memItem.estimatedCostUsd, null);

  const t1: TurnMetricsItem = {
    startStepIdx: 0,
    endStepIdx: 9,
    requestCount: 1,
    inputTokens: 1000,
    outputTokens: 500,
    responseOutputTokens: 400,
    thinkingOutputTokens: 100,
    cacheReadTokens: 9000,
    cacheWriteTokens: 0,
    totalTokens: 10_500,
    cacheHitRate: 0.9,
    cacheDrop: false,
    cacheDropInputTokens: 0,
    avgTps: 100,
    peakTps: 100,
    avgTtftSec: 2,
    modelTimeSec: 7,
    toolTimeSec: 1,
    estimatedCostUsd: 0.05,
    costEstimated: true,
    longContext: false,
    errorCount: 0,
    modelLabel: 'Model A',
    rateOutputTokens: 500,
    rateStreamSec: 5,
    ttftSumSec: 2,
    ttftSamples: 1,
  };
  const t2: TurnMetricsItem = {
    ...t1,
    startStepIdx: 10,
    endStepIdx: 15,
    requestCount: 2,
    inputTokens: 3000,
    outputTokens: 1500,
    responseOutputTokens: 1000,
    thinkingOutputTokens: 500,
    cacheReadTokens: 17_000,
    totalTokens: 21_500,
    cacheHitRate: 0.85,
    cacheDrop: true,
    cacheDropInputTokens: 2500,
    avgTps: 150,
    peakTps: 180,
    avgTtftSec: 4,
    modelTimeSec: 18,
    toolTimeSec: 2.5,
    estimatedCostUsd: 0.12,
    longContext: true,
    modelLabel: 'Model B',
    rateOutputTokens: 1500,
    rateStreamSec: 10,
    ttftSumSec: 8,
    ttftSamples: 2,
  };

  assert.equal(matchTurnMetrics([t1, t2], bounds)?.startStepIdx, 10);
  const merged = matchTurnMetrics([t1, t2], { userStepIdx: 0, minStepIdx: 0, maxStepIdx: 15 });
  assert.ok(merged);
  assert.equal(merged.requestCount, 3);
  assert.equal(merged.totalTokens, 32_000);
  assert.equal(merged.peakTps, 180);
  assert.equal(merged.longContext, true);
  assert.equal(merged.cacheDrop, true);
  assert.deepEqual(merged.models, ['Model A', 'Model B']);
  assert.equal(mergeTurnMetricsItems([t1]).startStepIdx, 0);

  const pcts = computeTokenBreakdownPcts(t2);
  assert.ok(Math.abs(pcts.cachePct + pcts.inputPct + pcts.responsePct + pcts.thinkingPct - 100) < 0.01);
});

test('createTurnMetricsReader aggregates per-turn SQLite metrics, detects cross-turn cache drops, skips /compact, and seals incrementally', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-turn-metrics-'));
  const cascadeId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const dbPath = path.join(tmpDir, `${cascadeId}.db`);
  const reader = createTurnMetricsReader({ idleEvictMs: 0 });

  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB);
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
    `);

    const insStep = db.prepare('INSERT INTO steps (idx, step_type, status, metadata) VALUES (?, ?, ?, ?)');
    const insGm = db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)');

    // Turn 1: steps 0..4 (2 model calls + 2 overlapping tools), high cache hit 95%.
    insStep.run(0, 14, 5, null);
    insStep.run(1, 15, 5, null);
    insStep.run(2, 132, 5, makeToolMetaBlob(1_700_000_000_000, 1_700_000_004_000));
    insStep.run(3, 132, 5, makeToolMetaBlob(1_700_000_002_000, 1_700_000_006_000)); // overlaps -> merged 6s
    insStep.run(4, 15, 5, null);

    insGm.run(
      0,
      makeGenMetadataBlob({
        stepIdx: 1,
        modelId: 'gemini-3-pro',
        modelLabel: 'Gemini 4 Neon (XHigh)',
        inputTokens: 2_500,
        outputTokens: 600,
        responseOutputTokens: 400,
        thinkingOutputTokens: 200,
        cacheReadTokens: 47_500,
        ttftSec: 3.0,
        streamSec: 4.0,
        responseId: 'r0',
      })
    );
    insGm.run(
      1,
      makeGenMetadataBlob({
        stepIdx: 4,
        modelId: 'gemini-3-pro',
        modelLabel: 'Gemini 4 Neon (XHigh)',
        inputTokens: 2_000,
        outputTokens: 1_400,
        responseOutputTokens: 900,
        thinkingOutputTokens: 500,
        cacheReadTokens: 50_000,
        ttftSec: 5.0,
        streamSec: 8.0,
        responseId: 'r1',
      })
    );

    // Empty /compact turn at steps 5..6 (no gen_metadata).
    insStep.run(5, 14, 5, null);
    insStep.run(6, 23, 5, null);

    // Turn 2: steps 7..9 with severe cache drop (prev baseline ~96% -> 20%, input 60k).
    insStep.run(7, 14, 5, null);
    insStep.run(8, 15, 5, null);
    insGm.run(
      2,
      makeGenMetadataBlob({
        stepIdx: 8,
        modelId: 'gemini-3-pro',
        modelLabel: 'Gemini 4 Neon (XHigh)',
        inputTokens: 60_000,
        outputTokens: 1_200,
        responseOutputTokens: 800,
        thinkingOutputTokens: 400,
        cacheReadTokens: 15_000,
        ttftSec: 6.0,
        streamSec: 10.0,
        responseId: 'r2',
      })
    );

    const res1 = await reader.read(cascadeId, tmpDir);
    assert.equal(res1.ok, true);
    assert.ok(res1.snapshot);
    assert.equal(res1.snapshot.turns.length, 2, '/compact turn with 0 requests is omitted');

    const first = res1.snapshot.turns[0]!;
    assert.equal(first.startStepIdx, 0);
    assert.equal(first.endStepIdx, 4);
    assert.equal(first.requestCount, 2);
    assert.equal(first.inputTokens, 4_500);
    assert.equal(first.outputTokens, 2_000);
    assert.equal(first.thinkingOutputTokens, 700);
    assert.equal(first.cacheReadTokens, 97_500);
    assert.equal(first.toolTimeSec, 6);
    assert.equal(first.modelTimeSec, 20);
    assert.equal(first.cacheDrop, false);
    assert.ok(first.estimatedCostUsd !== null && first.estimatedCostUsd > 0);

    const second = res1.snapshot.turns[1]!;
    assert.equal(second.startStepIdx, 7);
    assert.equal(second.endStepIdx, 8);
    assert.equal(second.cacheDrop, true);
    assert.equal(second.cacheDropInputTokens, 60_000);
    assert.equal(second.avgTps, 120);

    // Append Turn 3 and verify incremental refresh seals Turn 2 and adds Turn 3 cleanly.
    insStep.run(9, 14, 5, null);
    insStep.run(10, 15, 5, null);
    insGm.run(
      3,
      makeGenMetadataBlob({
        stepIdx: 10,
        modelId: 'gemini-3-pro',
        modelLabel: 'Gemini 4 Neon (XHigh)',
        inputTokens: 5_000,
        outputTokens: 800,
        cacheReadTokens: 70_000,
        ttftSec: 2.0,
        streamSec: 5.0,
        responseId: 'r3',
        errorCode: 429,
      })
    );

    const res2 = await reader.read(cascadeId, tmpDir);
    assert.equal(res2.ok, true);
    assert.equal(res2.snapshot?.turns.length, 3);
    assert.equal(res2.snapshot?.turns[1]?.cacheDrop, true);
    assert.equal(res2.snapshot?.turns[2]?.startStepIdx, 9);
    assert.equal(res2.snapshot?.turns[2]?.errorCount, 1);

    const invalid = await reader.read('not-a-uuid', tmpDir);
    assert.equal(invalid.ok, false);
    const missing = await reader.read('11111111-2222-4333-8444-555555555555', tmpDir);
    assert.equal(missing.ok, true);
    assert.equal(missing.snapshot, null);
  } finally {
    reader.clear();
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

// Minimal DOM harness for runtime mountTurnMetrics tests.
class MockEl {
  tagName: string;
  id = '';
  className = '';
  hidden = false;
  innerHTML = '';
  children: MockEl[] = [];
  parentElement: MockEl | null = null;
  attrs = new Map<string, string>();
  listeners = new Map<string, Array<(ev: unknown) => void>>();
  style = {
    left: '',
    top: '',
    props: new Map<string, string>(),
    setProperty(k: string, v: string) {
      this.props.set(k, v);
    },
  };
  offsetWidth = 420;
  offsetHeight = 220;

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  get parentNode(): MockEl | null {
    return this.parentElement;
  }

  get isConnected(): boolean {
    let cur: MockEl | null = this;
    while (cur) {
      if (cur.tagName === 'BODY') return true;
      cur = cur.parentElement;
    }
    return false;
  }

  get lastElementChild(): MockEl | null {
    return this.children[this.children.length - 1] ?? null;
  }

  appendChild(child: MockEl): MockEl {
    if (child.parentElement) child.remove();
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  append(...nodes: MockEl[]): void {
    for (const n of nodes) this.appendChild(n);
  }

  remove(): void {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }

  setAttribute(k: string, v: string): void {
    if (k === 'id') this.id = v;
    if (k === 'class') this.className = v;
    this.attrs.set(k, String(v));
  }

  getAttribute(k: string): string | null {
    if (k === 'id') return this.id || null;
    if (k === 'class') return this.className || null;
    return this.attrs.get(k) ?? null;
  }

  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }

  contains(other: unknown): boolean {
    let cur = other as MockEl | null;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  matchesSelector(sel: string): boolean {
    if (sel.startsWith('#')) return this.id === sel.slice(1);
    if (sel.startsWith('.')) return this.className.split(/\s+/).includes(sel.slice(1));
    const attrEq = sel.match(/^\[([^=\]]+)="([^"]+)"\]$/);
    if (attrEq) return this.getAttribute(attrEq[1]!) === attrEq[2]!;
    const attrHas = sel.match(/^\[([^\]]+)\]$/);
    if (attrHas) return this.attrs.has(attrHas[1]!);
    return this.tagName === sel.toUpperCase();
  }

  querySelectorAll(sel: string): MockEl[] {
    const out: MockEl[] = [];
    const walk = (node: MockEl) => {
      for (const ch of node.children) {
        if (ch.matchesSelector(sel)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }

  querySelector(sel: string): MockEl | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  dispatch(type: string, ev: Record<string, unknown> = {}): void {
    const payload = {
      target: this,
      stopPropagation() {},
      preventDefault() {},
      ...ev,
    };
    for (const fn of this.listeners.get(type) ?? []) fn(payload);
  }

  getBoundingClientRect() {
    return { left: 160, top: 200, right: 380, bottom: 224, width: 220, height: 24 };
  }
}

test('mountTurnMetrics injects Style A inline metrics, pins/closes popover cleanly, and removes role="dialog" on close', async () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevMO = globalThis.MutationObserver;
  const prevHTMLElement = globalThis.HTMLElement;

  const body = new MockEl('body');
  const docListeners = new Map<string, Array<(ev: unknown) => void>>();
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();

  const mockDoc = {
    body,
    hidden: false,
    createElement: (tag: string) => new MockEl(tag),
    getElementById: (id: string) => body.querySelector(`#${id}`),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    querySelector: (sel: string) => body.querySelector(sel),
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const list = docListeners.get(type) ?? [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      const list = docListeners.get(type);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
  };

  const mockWin = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      const list = winListeners.get(type);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
  };

  class FakeMO {
    observe() {}
    disconnect() {}
  }

  (globalThis as Record<string, unknown>).document = mockDoc;
  (globalThis as Record<string, unknown>).window = mockWin;
  (globalThis as Record<string, unknown>).MutationObserver = FakeMO;
  (globalThis as Record<string, unknown>).HTMLElement = MockEl;
  resetOverlayBus();

  try {
    const cascadeId = '11111111-2222-4333-8444-555555555555';
    const toolbar = new MockEl('div');
    toolbar.setAttribute('data-testid', 'cascade-system-message-toolbar');
    const actionRow = new MockEl('div');
    actionRow.className = '-mx-1 flex flex-wrap items-center gap-x-1 gap-y-0.5 pt-3';
    const timeSpan = new MockEl('span');
    timeSpan.setAttribute('data-screenshot-volatile', 'true');
    actionRow.appendChild(timeSpan);
    toolbar.appendChild(actionRow);
    body.appendChild(toolbar);

    (toolbar as unknown as Record<string, unknown>).__reactFiber$test = {
      return: {
        memoizedProps: {
          steps: [
            { step: { case: 'userInput' }, metadata: { sourceTrajectoryStepInfo: { stepIndex: 10 } } },
            { step: { case: 'plannerResponse' }, metadata: { sourceTrajectoryStepInfo: { stepIndex: 18 } } },
          ],
          isLatest: true,
        },
        return: {
          memoizedProps: { cascadeId },
        },
      },
    };

    const meta = readToolbarFiberMeta(toolbar as unknown as Element);
    assert.equal(meta.cascadeId, cascadeId);
    assert.deepEqual(meta.bounds, { userStepIdx: 10, minStepIdx: 10, maxStepIdx: 18 });
    assert.equal(findToolbarActionRow(toolbar as unknown as HTMLElement), actionRow as unknown as HTMLElement);

    const turnItem: TurnMetricsItem = {
      startStepIdx: 10,
      endStepIdx: 18,
      requestCount: 4,
      inputTokens: 12_000,
      outputTokens: 3_200,
      responseOutputTokens: 2_000,
      thinkingOutputTokens: 1_200,
      cacheReadTokens: 180_000,
      cacheWriteTokens: 0,
      totalTokens: 195_200,
      cacheHitRate: 0.9375,
      cacheDrop: false,
      cacheDropInputTokens: 0,
      avgTps: 158.4,
      peakTps: 212.5,
      avgTtftSec: 4.2,
      modelTimeSec: 36.5,
      toolTimeSec: 2.1,
      estimatedCostUsd: 0.42,
      costEstimated: true,
      longContext: false,
      errorCount: 0,
      modelLabel: 'Gemini 4 Neon (XHigh)',
    };

    let fetchCount = 0;
    const cfg = normalizeConfig({ i18n: { enabled: true }, turnMetrics: { enabled: true } });
    const dispose = mountTurnMetrics(cfg, {
      isRpcAvailable: () => true,
      findStore: () => null,
      fetchTurns: async (cid) => {
        fetchCount += 1;
        assert.equal(cid, cascadeId);
        return {
          ok: true,
          snapshot: { cascadeId, source: 'sqlite', turns: [turnItem], updatedAtMs: Date.now() },
        };
      },
    });

    await new Promise((r) => setTimeout(r, 30));
    assert.equal(fetchCount, 1);

    const hostEl = actionRow.querySelector(`.${TURN_METRICS_INLINE_CLASS}`);
    assert.ok(hostEl, 'inline turn metrics container mounted inside action row');
    assert.equal(hostEl.getAttribute('data-agt-i18n-ignore'), 'true');
    const triggerEl = hostEl.querySelector(`.${TURN_METRICS_TRIGGER_CLASS}`);
    assert.ok(triggerEl);
    const triggerClasses = triggerEl.className.split(/\s+/);
    assert.ok(
      triggerClasses.includes('text-sm') && triggerClasses.includes('text-muted-foreground'),
      'inline metrics trigger should inherit host text-sm and text-muted-foreground to match timestamp across wallpaper modes'
    );
    assert.equal(triggerEl.getAttribute('title'), null, 'must not attach conflicting native title tooltip');
    assert.match(triggerEl.innerHTML, /195\.2K/);
    assert.match(triggerEl.innerHTML, /93\.8%/);
    assert.match(triggerEl.innerHTML, /158 tok\/s/);
    assert.match(triggerEl.innerHTML, /≈\$0\.42/);

    // Popover is pre-mounted closed with data-open="false", no role="dialog", and inert.
    const popEl = body.querySelector(`#${TURN_METRICS_POPOVER_ID}`);
    assert.ok(popEl);
    assert.equal(popEl.getAttribute('data-open'), 'false');
    assert.equal(popEl.getAttribute('role'), null);
    assert.equal(popEl.getAttribute('inert'), '');

    // Click trigger to pin detail popover.
    triggerEl.dispatch('click');
    assert.equal(popEl.getAttribute('data-open'), 'true');
    assert.equal(popEl.getAttribute('role'), 'dialog');
    assert.equal(popEl.getAttribute('data-pinned'), 'true');
    assert.ok(popEl.style.left.endsWith('px'));
    assert.ok(popEl.style.top.endsWith('px'));
    assert.match(popEl.innerHTML, /4 次请求/);
    assert.match(popEl.innerHTML, /Gemini 4 Neon/);
    assert.match(popEl.innerHTML, /首字延迟 4\.2秒/);
    assert.match(popEl.innerHTML, /峰值 213 tok\/s/);

    // Escape closes popover and strips role="dialog" + restores inert.
    for (const fn of docListeners.get('keydown') ?? []) fn({ key: 'Escape' });
    assert.equal(popEl.getAttribute('data-open'), 'false');
    assert.equal(popEl.getAttribute('role'), null);
    assert.equal(popEl.getAttribute('inert'), '');

    // Hover open -> unrelated pane scrolls & non-moving ancestor scrolls must NOT auto-close popover.
    triggerEl.dispatch('mouseenter');
    await new Promise((r) => setTimeout(r, 55));
    assert.equal(popEl.getAttribute('data-open'), 'true');
    assert.equal(popEl.getAttribute('data-pinned'), 'false');

    const unrelatedPane = new MockEl('div');
    body.appendChild(unrelatedPane);
    for (const fn of winListeners.get('scroll') ?? []) fn({ type: 'scroll', target: unrelatedPane });
    assert.equal(popEl.getAttribute('data-open'), 'true', 'scroll in unrelated pane must not close hover popover');

    for (const fn of winListeners.get('scroll') ?? []) fn({ type: 'scroll', target: popEl });
    assert.equal(popEl.getAttribute('data-open'), 'true', 'scroll inside popover must not close hover popover');

    // Ancestor scroll where trigger stays at same screen coordinates (e.g. streaming below) keeps popover open.
    for (const fn of winListeners.get('scroll') ?? []) fn({ type: 'scroll', target: toolbar });
    assert.equal(popEl.getAttribute('data-open'), 'true', 'ancestor scroll without trigger shift must keep popover open');

    // Ancestor scroll that actually moves trigger away closes unpinned hover popover.
    const origGetRect = triggerEl.getBoundingClientRect.bind(triggerEl);
    triggerEl.getBoundingClientRect = () => ({ left: 160, top: 140, right: 380, bottom: 164, width: 220, height: 24 });
    for (const fn of winListeners.get('scroll') ?? []) fn({ type: 'scroll', target: toolbar });
    assert.equal(popEl.getAttribute('data-open'), 'false', 'ancestor scroll moving trigger must close unpinned popover');
    triggerEl.getBoundingClientRect = origGetRect;

    // English popover formatting check.
    const enHtml = buildTurnPopoverHtml(turnItem, cfg.currency, 'en');
    assert.match(enHtml, /Turn Usage/);
    assert.match(enHtml, /4 reqs/);
    assert.doesNotMatch(enHtml, /（/);

    dispose();
    assert.equal(actionRow.querySelector(`.${TURN_METRICS_INLINE_CLASS}`), null);
    assert.equal(body.querySelector(`#${TURN_METRICS_POPOVER_ID}`), null);
  } finally {
    resetOverlayBus();
    (globalThis as Record<string, unknown>).document = prevDoc;
    (globalThis as Record<string, unknown>).window = prevWin;
    (globalThis as Record<string, unknown>).MutationObserver = prevMO;
    (globalThis as Record<string, unknown>).HTMLElement = prevHTMLElement;
  }
});

test('createTurnMetricsHoverController closes immediately when moving away and preserves diagonal safe corridor for bottom and top placements', async () => {
  const prevDoc = globalThis.document;
  const docListeners = new Map<string, Array<(ev: unknown) => void>>();

  const emitPointerMove = (clientX: number, clientY: number) => {
    for (const fn of [...(docListeners.get('pointermove') ?? [])]) {
      fn({ clientX, clientY });
    }
  };

  (globalThis as Record<string, unknown>).document = {
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const list = docListeners.get(type) ?? [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      const list = docListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
  };

  const makeRect = (left: number, top: number, width: number, height: number): DOMRect =>
    ({
      left,
      top,
      right: left + width,
      bottom: top + height,
      width,
      height,
      x: left,
      y: top,
      toJSON: () => ({}),
    }) as DOMRect;

  try {
    let triggerRect = makeRect(260, 200, 200, 22);
    let cardRect = makeRect(260, 230, 448, 220);
    let placement: TurnPopoverPlacement = 'bottom';
    let open = false;
    let pinned = false;
    let activeTrigger: HTMLSpanElement | null = null;

    const triggerEl = {
      parentNode: null,
      getBoundingClientRect: () => triggerRect,
    } as unknown as HTMLSpanElement;
    const cardEl = {
      parentNode: null,
      getBoundingClientRect: () => cardRect,
    } as unknown as HTMLDivElement;

    const hover = createTurnMetricsHoverController({
      getActiveTrigger: () => activeTrigger,
      getCardEl: () => cardEl,
      getPlacement: () => placement,
      isDisposed: () => false,
      isPinned: () => pinned,
      isOpen: () => open,
      openFor: (el) => {
        activeTrigger = el;
        open = true;
      },
      close: () => {
        open = false;
        activeTrigger = null;
      },
    });

    const forceOpen = () => {
      activeTrigger = triggerEl;
      open = true;
    };

    // 1. Placement = bottom: leaving UP (opposite side) closes at 0ms with zero pointermove leak.
    forceOpen();
    hover.onTriggerLeave(triggerEl, { clientX: 350, clientY: 199, relatedTarget: null } as MouseEvent);
    assert.equal(open, false);
    assert.equal((docListeners.get('pointermove') ?? []).length, 0);

    // 2. Placement = bottom: leaving LEFT beyond card envelope closes at 0ms.
    forceOpen();
    hover.onTriggerLeave(triggerEl, { clientX: 252, clientY: 211, relatedTarget: null } as MouseEvent);
    assert.equal(open, false);

    // 3. Placement = bottom: moving diagonally down-right toward far-right of wide card stays open.
    forceOpen();
    hover.onTriggerLeave(triggerEl, { clientX: 460, clientY: 215, relatedTarget: null } as MouseEvent);
    assert.equal(open, true);
    assert.equal((docListeners.get('pointermove') ?? []).length, 1);
    emitPointerMove(520, 220);
    assert.equal(open, true);
    emitPointerMove(600, 226);
    assert.equal(open, true);
    emitPointerMove(640, 232); // inside card -> clears transit
    assert.equal(open, true);
    assert.equal((docListeners.get('pointermove') ?? []).length, 0);

    // 4. Placement = bottom: sliding strictly horizontally right off trigger closes at 0ms.
    forceOpen();
    hover.onTriggerLeave(triggerEl, { clientX: 460, clientY: 212, relatedTarget: null } as MouseEvent);
    assert.equal(open, true);
    emitPointerMove(476, 212);
    assert.equal(open, false);
    assert.equal((docListeners.get('pointermove') ?? []).length, 0);

    // 5. Placement = bottom: advancing toward card then reversing UP (> 8px) closes at 0ms.
    forceOpen();
    hover.onTriggerLeave(triggerEl, { clientX: 460, clientY: 215, relatedTarget: null } as MouseEvent);
    emitPointerMove(480, 226);
    assert.equal(open, true);
    emitPointerMove(480, 217); // reversed 9px upward away from card
    assert.equal(open, false);

    // 6. Placement = bottom: leaving card from bottom/left/right or top outside trigger span closes at 0ms.
    forceOpen();
    hover.onCardLeave({ clientX: 400, clientY: 452, relatedTarget: null } as MouseEvent);
    assert.equal(open, false);
    forceOpen();
    hover.onCardLeave({ clientX: 600, clientY: 229, relatedTarget: null } as MouseEvent);
    assert.equal(open, false);

    // 7. Placement = bottom: leaving card UP toward trigger keeps open across gap; overshooting past trigger closes at 0ms.
    forceOpen();
    hover.onCardLeave({ clientX: 350, clientY: 229, relatedTarget: null } as MouseEvent);
    assert.equal(open, true);
    emitPointerMove(350, 225);
    assert.equal(open, true);
    emitPointerMove(350, 215); // inside trigger
    assert.equal(open, true);
    assert.equal((docListeners.get('pointermove') ?? []).length, 0);

    forceOpen();
    hover.onCardLeave({ clientX: 350, clientY: 160, relatedTarget: null } as MouseEvent); // fast flick overshot trigger
    assert.equal(open, false);

    // 8. Placement = top: card sits above trigger.
    placement = 'top';
    triggerRect = makeRect(260, 680, 200, 22);
    cardRect = makeRect(260, 452, 448, 220);

    // Leaving DOWN (opposite side of top card) closes at 0ms.
    forceOpen();
    hover.onTriggerLeave(triggerEl, { clientX: 350, clientY: 703, relatedTarget: null } as MouseEvent);
    assert.equal(open, false);

    // Leaving UP diagonally toward top card stays open; reversing DOWN closes at 0ms.
    forceOpen();
    hover.onTriggerLeave(triggerEl, { clientX: 460, clientY: 684, relatedTarget: null } as MouseEvent);
    emitPointerMove(520, 678);
    assert.equal(open, true);
    emitPointerMove(520, 687); // reversed 9px downward away from top card
    assert.equal(open, false);

    // Leaving top card from bottom edge toward trigger stays open across gap; leaving top edge closes at 0ms.
    forceOpen();
    hover.onCardLeave({ clientX: 350, clientY: 450, relatedTarget: null } as MouseEvent);
    assert.equal(open, false);
    forceOpen();
    hover.onCardLeave({ clientX: 350, clientY: 673, relatedTarget: null } as MouseEvent);
    assert.equal(open, true);
    emitPointerMove(350, 685); // enters trigger
    assert.equal(open, true);
    assert.equal((docListeners.get('pointermove') ?? []).length, 0);

    // 9. Pinned popover ignores leave events; quick brush across trigger cancels 35ms open timer.
    forceOpen();
    pinned = true;
    hover.onTriggerLeave(triggerEl, { clientX: 350, clientY: 720, relatedTarget: null } as MouseEvent);
    assert.equal(open, true);
    pinned = false;
    open = false;
    activeTrigger = null;

    hover.onTriggerEnter(triggerEl);
    hover.onTriggerLeave(triggerEl, { clientX: 350, clientY: 720, relatedTarget: null } as MouseEvent);
    await new Promise((r) => setTimeout(r, 55));
    assert.equal(open, false, 'leaving before 35ms open delay must cancel open');

    hover.clearAll();
  } finally {
    (globalThis as Record<string, unknown>).document = prevDoc;
  }
});
