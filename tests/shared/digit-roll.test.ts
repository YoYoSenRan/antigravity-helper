import assert from 'node:assert/strict';
import test from 'node:test';
import { renderCardHtml, renderTriggerHtml } from '../../src/runtime/features/toolbar/render.ts';
import {
  buildDurationStripHtml,
  buildStatsMetaHtml,
} from '../../src/runtime/features/overview/stats.ts';
import { buildQuotaBucketKey } from '../../src/shared/features/quota.ts';
import { buildSpeedSparklineHtml } from '../../src/shared/ui/sparkline.ts';
import { DEFAULT_CONFIG } from '../../src/shared/core/config.ts';
import {
  applyDigitRoll,
  buildDigitRollPlan,
  clearDigitRollCache,
  parseDigitRollNumber,
} from '../../src/shared/ui/digit-roll.ts';

class FakeEl {
  tagName: string;
  className = '';
  attrs = new Map<string, string>();
  style: Record<string, string> = {};
  children: FakeEl[] = [];
  isConnected = true;
  private _text = '';
  classList = {
    contains: (cls: string) => this.className.split(/\s+/).includes(cls),
    add: (cls: string) => {
      if (!this.classList.contains(cls)) {
        this.className = this.className ? `${this.className} ${cls}` : cls;
      }
    },
    remove: (cls: string) => {
      this.className = this.className
        .split(/\s+/)
        .filter((c) => c && c !== cls)
        .join(' ');
    },
  };

  constructor(tagName = 'div') {
    this.tagName = tagName.toUpperCase();
  }

  get textContent(): string {
    if (this.children.length > 0) {
      return this.children.map((c) => c.textContent).join('');
    }
    return this._text;
  }

  set textContent(v: string) {
    this.children = [];
    this._text = String(v ?? '');
  }

  getAttribute(name: string): string | null {
    return this.attrs.has(name) ? this.attrs.get(name)! : null;
  }

  setAttribute(name: string, val: string): void {
    this.attrs.set(name, String(val));
  }

  appendChild(child: FakeEl): FakeEl {
    this.children.push(child);
    return child;
  }

  querySelectorAll(selector: string): FakeEl[] {
    const out: FakeEl[] = [];
    const walk = (node: FakeEl) => {
      for (const child of node.children) {
        if (selector === '[data-agt-roll-key]' && child.attrs.has('data-agt-roll-key')) {
          out.push(child);
        } else if (selector.startsWith('.') && child.classList.contains(selector.slice(1))) {
          out.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return out;
  }
}

test('buildDigitRollPlan diffs only changed digits and preserves unchanged prefixes, suffixes, and direction', () => {
  // Same length increment
  const sameLen = buildDigitRollPlan('202.89M', '203.31M', 202.89, 203.31);
  assert.ok(sameLen);
  assert.equal(sameLen.direction, 'up');
  assert.equal(sameLen.changedCount, 3);
  assert.deepEqual(sameLen.segments, [
    { kind: 'static', text: '20' },
    { kind: 'roll', text: '3', prev: '2' },
    { kind: 'static', text: '.' },
    { kind: 'roll', text: '3', prev: '8' },
    { kind: 'roll', text: '1', prev: '9' },
    { kind: 'static', text: 'M' },
  ]);

  // Decrement rolls down
  const down = buildDigitRollPlan('142 tok/s', '128 tok/s', 142, 128);
  assert.ok(down);
  assert.equal(down.direction, 'down');
  assert.equal(down.changedCount, 2);
  assert.deepEqual(down.segments, [
    { kind: 'static', text: '1' },
    { kind: 'roll', text: '2', prev: '4' },
    { kind: 'roll', text: '8', prev: '2' },
    { kind: 'static', text: ' tok/s' },
  ]);

  // Length growth with same unit keeps right-aligned matching trailing digits static
  const grow = buildDigitRollPlan('98', '108', 98, 108);
  assert.ok(grow);
  assert.equal(grow.direction, 'up');
  assert.equal(grow.changedCount, 2);
  assert.deepEqual(grow.segments, [
    { kind: 'roll', text: '1', prev: '\u00A0' },
    { kind: 'roll', text: '0', prev: '9' },
    { kind: 'static', text: '8' },
  ]);

  // Unit jump (K -> M) respects explicit numeric values for direction and avoids mismatched digit reuse
  const unitJump = buildDigitRollPlan('950K', '1.02M', 950_000, 1_020_000);
  assert.ok(unitJump);
  assert.equal(unitJump.direction, 'up');
  assert.equal(unitJump.changedCount, 3);
  assert.equal(unitJump.segments[0]?.prev, '\u00A0');

  // Placeholders & identical text return null
  assert.equal(buildDigitRollPlan('--', '124 tok/s', null, 124), null);
  assert.equal(buildDigitRollPlan('124 tok/s', '--', 124, null), null);
  assert.equal(buildDigitRollPlan('97.68%', '97.68%', 97.68, 97.68), null);
});

test('buildDigitRollPlan handles compound multi-number strings with independent per-token directions and format shifts', () => {
  // Context summary: used goes UP while remaining goes DOWN, max stays static
  const ctxMeta = buildDigitRollPlan(
    '54.8K / 512K · 剩余 457K',
    '55.2K / 512K · 剩余 456K',
    null,
    null
  );
  assert.ok(ctxMeta);
  assert.equal(ctxMeta.changedCount, 3);
  const upSegs = ctxMeta.segments.filter((s) => s.kind === 'roll' && s.direction === 'up');
  const downSegs = ctxMeta.segments.filter((s) => s.kind === 'roll' && s.direction === 'down');
  assert.deepEqual(
    upSegs.map((s) => `${s.prev}->${s.text}`),
    ['4->5', '8->2']
  );
  assert.deepEqual(
    downSegs.map((s) => `${s.prev}->${s.text}`),
    ['7->6']
  );

  // Sparkline header: seq goes UP while speed drops across digit width
  const spark = buildDigitRollPlan('#964 · 147.4 tok/s', '#965 · 98.2 tok/s', 147.4, 98.2);
  assert.ok(spark);
  const sparkUp = spark.segments.filter((s) => s.kind === 'roll' && s.direction === 'up');
  const sparkDown = spark.segments.filter((s) => s.kind === 'roll' && s.direction === 'down');
  assert.deepEqual(
    sparkUp.map((s) => `${s.prev}->${s.text}`),
    ['4->5']
  );
  assert.equal(sparkDown.length, 3);

  // Unit jump inside compound line (K -> M) rolls UP accurately
  const subTok = buildDigitRollPlan('输入 950K · 输出 2.37M', '输入 1.02M · 输出 2.41M', null, null);
  assert.ok(subTok);
  assert.ok(subTok.segments.filter((s) => s.kind === 'roll').every((s) => s.direction === 'up'));

  // Duration unit skeleton shift (59秒 -> 1分02秒) avoids misaligning seconds into minutes
  const durShift = buildDigitRollPlan('59秒', '1分02秒', 59, 62);
  assert.ok(durShift);
  assert.equal(durShift.direction, 'up');
  assert.equal(durShift.changedCount, 3);
  assert.ok(durShift.segments.filter((s) => s.kind === 'roll').every((s) => s.prev === '\u00A0'));
});

test('parseDigitRollNumber parses explicit hints and formatted KPI strings', () => {
  assert.equal(parseDigitRollNumber('1020000', '1.02M'), 1_020_000);
  assert.equal(parseDigitRollNumber('', '≈ $1,234.5'), 1234.5);
  assert.equal(parseDigitRollNumber(null, '—'), null);
});

test('applyDigitRoll handles initial snap, live roll, scopeKey reset, no-animations disable, and plain-text cleanup', async () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const htmlEl = new FakeEl('html');
  const bodyEl = new FakeEl('body');

  (globalThis as Record<string, unknown>).document = {
    hidden: false,
    documentElement: htmlEl,
    body: bodyEl,
    createElement: (tag: string) => new FakeEl(tag),
  };
  (globalThis as Record<string, unknown>).window = {
    matchMedia: () => ({ matches: false }),
  };

  try {
    const container = new FakeEl('div');
    const mountMetric = (text: string, val: string) => {
      container.children = [];
      const node = new FakeEl('div');
      node.setAttribute('data-agt-roll-key', 'stats:tokens');
      node.setAttribute('data-agt-roll-val', val);
      node.textContent = text;
      container.appendChild(node);
      return node;
    };

    // 1. Initial render records baseline silently without animating
    const n1 = mountMetric('202.89M', '202890000');
    applyDigitRoll(container as unknown as Element, { scopeKey: 'c1' });
    assert.equal(n1.querySelectorAll('.agt-roll-wrap').length, 0);
    assert.equal(n1.textContent, '202.89M');

    // 2. Live update within same scope animates only changed digits
    const n2 = mountMetric('203.31M', '203310000');
    applyDigitRoll(container as unknown as Element, { scopeKey: 'c1' });
    assert.equal(n2.querySelectorAll('.agt-roll-wrap').length, 1);
    assert.equal(n2.querySelectorAll('.agt-roll-cell').length, 3);
    assert.equal(n2.querySelectorAll('.agt-roll-up').length, 3);
    assert.equal(n2.querySelectorAll('.agt-roll-old').length, 3);

    // 3. Switching scopeKey (different conversation) snaps without rolling
    const n3 = mountMetric('12.40M', '12400000');
    applyDigitRoll(container as unknown as Element, { scopeKey: 'c2' });
    assert.equal(n3.querySelectorAll('.agt-roll-wrap').length, 0);
    assert.equal(n3.textContent, '12.40M');

    // 4. Host no-animations class suppresses animation cleanly
    htmlEl.classList.add('no-animations');
    const n4 = mountMetric('15.80M', '15800000');
    applyDigitRoll(container as unknown as Element, { scopeKey: 'c2' });
    assert.equal(n4.querySelectorAll('.agt-roll-wrap').length, 0);
    htmlEl.classList.remove('no-animations');

    // 5. After animation completes, node restores pure plain text (clean copy-paste & a11y)
    const n5 = mountMetric('16.10M', '16100000');
    applyDigitRoll(container as unknown as Element, { scopeKey: 'c2' });
    assert.equal(n5.querySelectorAll('.agt-roll-wrap').length, 1);
    await new Promise((r) => setTimeout(r, 420));
    assert.equal(n5.querySelectorAll('.agt-roll-wrap').length, 0);
    assert.equal(n5.textContent, '16.10M');

    // 6. External direct text overwrite (e.g. sparkline hover) is not clobbered by stale cleanup timer
    const n6 = mountMetric('16.50M', '16500000');
    applyDigitRoll(container as unknown as Element, { scopeKey: 'c2' });
    assert.equal(n6.querySelectorAll('.agt-roll-wrap').length, 1);
    n6.textContent = 'hovered-point';
    await new Promise((r) => setTimeout(r, 420));
    assert.equal(n6.textContent, 'hovered-point');

    // 7. Scope switch mid-animation cancels roll wrap and caches clean targetText (never concatenated old+new chars)
    const n7 = mountMetric('40%', '40');
    applyDigitRoll(container as unknown as Element, { scopeKey: 'c3' });
    n7.textContent = '50%';
    n7.setAttribute('data-agt-roll-val', '50');
    applyDigitRoll(container as unknown as Element, { scopeKey: 'c3' });
    assert.equal(n7.querySelectorAll('.agt-roll-wrap').length, 1);
    // Scope changes while .agt-roll-wrap is still mounted inside n7
    applyDigitRoll(container as unknown as Element, { scopeKey: 'c4' });
    assert.equal(n7.querySelectorAll('.agt-roll-wrap').length, 0);
    assert.equal(n7.textContent, '50%');

    clearDigitRollCache(container as unknown as Element);
  } finally {
    (globalThis as Record<string, unknown>).document = prevDoc;
    (globalThis as Record<string, unknown>).window = prevWin;
  }
});

test('toolbar trigger, floating card, sparkline, and session stats expose full digit-roll keys', () => {
  const group = {
    displayName: 'Gemini',
    shortLabel: 'Gemini',
    description: 'Gemini models',
    models: ['Gemini 4 Neon'],
    fiveHour: {
      window: '5h' as const,
      pct: 85,
      remainingFraction: 0.85,
      resetMs: Date.now() + 3600_000,
      disabled: false,
    },
    weekly: {
      window: 'weekly' as const,
      pct: 72,
      remainingFraction: 0.72,
      resetMs: Date.now() + 3 * 86400_000,
      disabled: false,
    },
  };
  const ctx = {
    usedTokens: 320_000,
    maxTokens: 1_000_000,
    remainingTokens: 680_000,
    pct: 32,
    pctExact: 32.4,
    level: 'ok' as const,
    compacted: true,
    compactionCount: 3,
    compactedSinceLastCall: false,
    categories: [
      { key: 'system' as const, label: 'System', tokens: 80_000, items: [] },
      { key: 'chat' as const, label: 'Chat', tokens: 240_000, items: [] },
    ],
    latestInputCache: null,
    perf: {
      avgTps: 138,
      latestTps: 147,
      avgTtftSec: 2.4,
      rateSamples: 10,
      cacheHitRate: 0.9676,
      cacheReadTokens: 967_600,
      totalInputTokens: 1_000_000,
      uncachedInputTokens: 32_400,
      cacheWriteTokens: 0,
      cacheRequests: 12,
      cacheWarn: false,
      scope: 'session' as const,
    },
  };

  const triggerHtml = renderTriggerHtml(group, ctx, false, 'zh');
  assert.match(triggerHtml, /data-agt-roll-key="tb-bar:ctx-pct"/);
  assert.match(triggerHtml, /data-agt-roll-key="tb-bar:quota:5h"/);
  assert.match(triggerHtml, /data-agt-roll-key="tb-bar:quota:7d"/);
  assert.match(triggerHtml, /data-agt-roll-key="tb-bar:cache"/);
  assert.match(triggerHtml, /data-agt-roll-key="tb-bar:tps"/);

  const now = Date.now();
  const sampleTelemetry = {
    cascadeId: 'c1',
    source: 'sqlite' as const,
    requestCount: 40,
    stepCount: 86,
    turnCount: 12,
    inputTokens: 100_000,
    outputTokens: 10_000,
    thinkingOutputTokens: 4_000,
    responseOutputTokens: 6_000,
    cacheReadTokens: 90_000,
    cacheWriteTokens: 0,
    totalTokens: 110_000,
    cacheHitRate: 0.9,
    cacheWarn: false,
    avgTps: 138,
    latestTps: 147,
    peakTps: 210,
    avgTtftSec: 2.1,
    modelTimeSec: 252,
    toolTimeSec: 68,
    estimatedCostUsd: 12.3,
    costEstimated: true,
    longContextRequests: 0,
    modelId: 'gemini-4-neon',
    modelLabel: 'Gemini 4 Neon',
    startedAtMs: now - 600_000,
    lastUserInputMs: now - 10_000,
    lastUserMessage: 'hi',
    maxGenIdx: 39,
    updatedAtMs: now,
    speedHistory: [
      { seq: 1, tps: 120, modelId: 'gemini-4-neon', timestampMs: now - 20_000 },
      { seq: 2, tps: 147.4, modelId: 'gemini-4-neon', timestampMs: now - 10_000 },
    ],
  };

  const cardHtml = renderCardHtml(
    [group],
    0,
    'Gemini 4 Neon',
    ctx,
    DEFAULT_CONFIG,
    now,
    now,
    'idle',
    [],
    [],
    new Map(),
    null,
    undefined,
    true,
    {
      buckets: {
        [buildQuotaBucketKey(group, '5h')]: {
          requestCount: 120,
          inputTokens: 50_000_000,
          outputTokens: 2_000_000,
          cacheReadTokens: 45_000_000,
          cacheWriteTokens: 0,
          totalTokens: 52_000_000,
          estimatedCostUsd: 42.5,
          costSamples: 120,
          costEstimated: true,
          longContextRequests: 5,
        },
      },
      scannedDbCount: 1,
      updatedAtMs: now,
    },
    sampleTelemetry
  );
  assert.match(cardHtml, /data-agt-roll-key="tb:ctx-pct"/);
  assert.match(cardHtml, /data-agt-roll-key="tb:ctx-compactions"/);
  assert.match(cardHtml, /data-agt-roll-key="tb:ctx-meta"/);
  assert.match(cardHtml, /data-agt-roll-key="tb:ctx-meta-narrow"/);
  assert.match(cardHtml, /data-agt-roll-key="tb:cat:chat"/);
  assert.match(cardHtml, /data-agt-roll-key="tb:cat-pct:chat"/);
  assert.match(cardHtml, /data-agt-roll-key="tb:perf:cache"/);
  assert.match(cardHtml, /data-agt-roll-key="tb:perf:tps"/);
  assert.match(cardHtml, /data-agt-roll-key="tb:spark:val"/);
  assert.match(cardHtml, /data-agt-roll-key="tb:spark:meta"/);
  assert.match(cardHtml, /data-agt-roll-key="tb:quota:Gemini:5h"/);
  assert.match(cardHtml, /data-agt-roll-key="tb:quota:Gemini:5h:spent"/);
  assert.match(cardHtml, /data-agt-roll-key="tb:quota:Gemini:5h:tok"/);
  assert.match(cardHtml, /data-agt-roll-key="tb:quota:Gemini:5h:full"/);
  assert.match(cardHtml, /data-agt-roll-key="tb:quota:Gemini:7d"/);

  const durHtml = buildDurationStripHtml(sampleTelemetry, true);
  assert.match(durHtml, /data-agt-roll-key="stats:dur-model"/);
  assert.match(durHtml, /data-agt-roll-key="stats:dur-tool"/);
  assert.match(durHtml, /data-agt-roll-key="stats:dur-ttft"/);

  const metaHtml = buildStatsMetaHtml({
    snap: sampleTelemetry,
    live: {
      kind: 'idle',
      isRunning: false,
      waitingCount: 0,
      backgroundTaskCount: 0,
      hasRunningSubagents: false,
      runningStartMs: null,
      completedDurationMs: null,
      lastUserInputMs: null,
      createdAtMs: null,
      lastModifiedMs: now,
      stepCount: 86,
    },
    nowMs: now,
    isZh: true,
    mode: 'overview',
  });
  assert.match(metaHtml, /data-agt-roll-key="stats:meta-output"/);
  assert.match(metaHtml, /data-agt-roll-key="stats:meta-steps"/);

  const sparkHtml = buildSpeedSparklineHtml(
    [
      { seq: 1, tps: 100, modelId: 'gemini-4-neon', timestampMs: now - 20_000 },
      { seq: 2, tps: 147.4, modelId: 'gemini-4-neon', timestampMs: now - 10_000 },
    ],
    { rollKeyPrefix: 'stats:spark' }
  );
  assert.match(sparkHtml, /data-agt-roll-key="stats:spark:val"/);
  assert.doesNotMatch(sparkHtml, /data-agt-roll-key="stats:spark:meta"/);
});
