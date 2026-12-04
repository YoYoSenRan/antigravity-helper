import assert from 'node:assert/strict';
import test from 'node:test';
import { renderCardHtml, renderTriggerHtml } from '../src/runtime/toolbar/render.ts';
import { DEFAULT_CONFIG } from '../src/shared/config.ts';
import {
  applyDigitRoll,
  buildDigitRollPlan,
  clearDigitRollCache,
  parseDigitRollNumber,
} from '../src/shared/digit-roll.ts';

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

test('parseDigitRollNumber parses explicit hints and formatted KPI strings', () => {
  assert.equal(parseDigitRollNumber('1020000', '1.02M'), 1_020_000);
  assert.equal(parseDigitRollNumber('', '≈ $1,234.5'), 1234.5);
  assert.equal(parseDigitRollNumber(null, '—'), null);
});

test('applyDigitRoll handles initial snap, live roll, scopeKey reset, perf-relief disable, and plain-text cleanup', async () => {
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

    // 4. Perf relief suppresses animation cleanly
    htmlEl.setAttribute('data-agt-perf-relief', 'true');
    const n4 = mountMetric('15.80M', '15800000');
    applyDigitRoll(container as unknown as Element, { scopeKey: 'c2' });
    assert.equal(n4.querySelectorAll('.agt-roll-wrap').length, 0);
    htmlEl.attrs.delete('data-agt-perf-relief');

    // 5. After animation completes, node restores pure plain text (clean copy-paste & a11y)
    const n5 = mountMetric('16.10M', '16100000');
    applyDigitRoll(container as unknown as Element, { scopeKey: 'c2' });
    assert.equal(n5.querySelectorAll('.agt-roll-wrap').length, 1);
    await new Promise((r) => setTimeout(r, 420));
    assert.equal(n5.querySelectorAll('.agt-roll-wrap').length, 0);
    assert.equal(n5.textContent, '16.10M');

    clearDigitRollCache(container as unknown as Element);
  } finally {
    (globalThis as Record<string, unknown>).document = prevDoc;
    (globalThis as Record<string, unknown>).window = prevWin;
  }
});

test('toolbar floating card exposes digit-roll keys while persistent bottom trigger stays static', () => {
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
    compacted: false,
    compactionCount: 0,
    compactedSinceLastCall: false,
    categories: [
      { key: 'system' as const, label: 'System', tokens: 80_000, items: [] },
      { key: 'chat' as const, label: 'Chat', tokens: 240_000, items: [] },
    ],
    latestInputCache: null,
    perf: null,
  };

  const triggerHtml = renderTriggerHtml(group, ctx, false, 'zh');
  assert.doesNotMatch(triggerHtml, /data-agt-roll-key/);

  const cardHtml = renderCardHtml(
    [group],
    0,
    'Gemini 4 Neon',
    ctx,
    DEFAULT_CONFIG,
    Date.now(),
    Date.now(),
    'idle',
    [],
    [],
    new Map()
  );
  assert.match(cardHtml, /data-agt-roll-key="tb:ctx-pct"/);
  assert.match(cardHtml, /data-agt-roll-key="tb:quota:Gemini:5h"/);
  assert.match(cardHtml, /data-agt-roll-key="tb:quota:Gemini:7d"/);
});
