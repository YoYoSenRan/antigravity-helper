import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CONFIG, normalizeConfig } from '../../src/shared/core/config.ts';
import { AMBIENT_THEME_IDS } from '../../src/shared/features/ambient.ts';
import {
  buildComposerRimArchPath,
  COMPOSER_RIM_ID,
  getComposerRimMotion,
  isComposerRimWorkMood,
  mountComposerRim,
  resolveComposerRimPalette,
  setComposerRimPetSignal,
} from '../../src/runtime/features/ambient/rim.ts';

test('resolveComposerRimPalette harmonizes all 13 ambient themes, provides standalone fallback, and preserves waiting/error semantics', () => {
  for (const themeId of AMBIENT_THEME_IDS) {
    const darkStream = resolveComposerRimPalette(themeId, 'streaming', false);
    const lightStream = resolveComposerRimPalette(themeId, 'streaming', true);
    assert.equal(darkStream.mode, 'flow');
    assert.equal(lightStream.mode, 'flow');
    assert.notDeepEqual(
      darkStream.c1,
      lightStream.c1,
      `${themeId} should tune light/dark rim colors separately`
    );

    // Waiting and error keep unmistakable amber / coral semantics even under any ambient theme
    const waiting = resolveComposerRimPalette(themeId, 'waiting', false);
    const err = resolveComposerRimPalette(themeId, 'error', false);
    assert.equal(waiting.mode, 'breathe');
    assert.equal(err.mode, 'alert');
    assert.deepEqual(waiting.c1, [220, 160, 70]);
    assert.deepEqual(err.c1, [217, 107, 107]);
  }

  // Standalone mode (ambient disabled) differentiates work moods cleanly
  assert.equal(resolveComposerRimPalette(null, 'thinking', false).mode, 'sway');
  assert.equal(resolveComposerRimPalette(null, 'streaming', false).mode, 'flow');
  assert.equal(resolveComposerRimPalette(null, 'tool_edit', false).mode, 'sweep');
  assert.equal(resolveComposerRimPalette(null, 'compacting', false).mode, 'converge');
  assert.notDeepEqual(
    resolveComposerRimPalette(null, 'thinking', false).c1,
    resolveComposerRimPalette(null, 'tool_edit', false).c1
  );
  assert.notDeepEqual(
    resolveComposerRimPalette('sakura', 'streaming', false).c1,
    resolveComposerRimPalette(null, 'streaming', false).c1
  );
});

test('buildComposerRimArchPath traces rounded top corners and clamps extreme radii safely', () => {
  const rounded = buildComposerRimArchPath(520, 96, 18);
  assert.equal(rounded.r, 18);
  assert.equal(rounded.archDrop, 36);
  assert.match(rounded.d, /A 18,18 0 0 1 18,0\.5/);
  assert.match(rounded.d, /A 18,18 0 0 1 519\.5,18/);

  // Oversized radius clamps to half height (or max 28)
  const clamped = buildComposerRimArchPath(200, 32, 40);
  assert.equal(clamped.r, 16);
  assert.ok(clamped.archDrop <= 30);

  // Sharp corners degrade cleanly without arc commands
  const sharp = buildComposerRimArchPath(300, 80, 0);
  assert.equal(sharp.r, 0);
  assert.doesNotMatch(sharp.d, /\bA\b/);
});

test('isComposerRimWorkMood stays silent while idle, sleeping, or typing and activates for all work states', () => {
  for (const quiet of ['idle', 'sleep', 'typing'] as const) {
    assert.equal(isComposerRimWorkMood(quiet), false);
  }
  for (const active of [
    'thinking',
    'streaming',
    'tool_read',
    'tool_edit',
    'tool_cmd',
    'tool_web',
    'compacting',
    'waiting',
    'celebrate',
    'error',
  ] as const) {
    assert.equal(isComposerRimWorkMood(active), true);
  }
});

test('mountComposerRim stays dormant when disabled, anchors rounded arch, smoothly fades in/out, and cleans up on dispose', () => {
  class FakeEl {
    tagName: string;
    id = '';
    className = '';
    children: FakeEl[] = [];
    parentElement: FakeEl | null = null;
    attrs = new Map<string, string>();
    style: Record<string, unknown> & {
      setProperty: (k: string, v: string) => void;
    };
    classList = {
      contains: () => false,
    };
    rect = { left: 100, top: 620, width: 520, height: 92, right: 620, bottom: 712 };

    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
      const props = new Map<string, string>();
      this.style = {
        setProperty(k: string, v: string) {
          props.set(k, v);
          (this as unknown as Record<string, unknown>)[k] = v;
        },
      };
    }

    get isConnected(): boolean {
      let cur: FakeEl | null = this;
      while (cur) {
        if (cur === body || cur === docEl) return true;
        cur = cur.parentElement;
      }
      return false;
    }

    appendChild(child: FakeEl): FakeEl {
      if (child.parentElement) child.remove();
      child.parentElement = this;
      this.children.push(child);
      return child;
    }

    append(...nodes: FakeEl[]): void {
      for (const n of nodes) this.appendChild(n);
    }

    remove(): void {
      if (!this.parentElement) return;
      this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
      this.parentElement = null;
    }

    setAttribute(k: string, v: string): void {
      this.attrs.set(k, v);
      if (k === 'id') this.id = v;
      if (k === 'class') this.className = v;
    }

    getAttribute(k: string): string | null {
      return this.attrs.get(k) ?? null;
    }

    removeAttribute(k: string): void {
      this.attrs.delete(k);
    }

    getBoundingClientRect() {
      return this.rect;
    }

    querySelector(sel: string): FakeEl | null {
      for (const child of this.children) {
        if (sel === '[contenteditable="true"]' && child.getAttribute('contenteditable') === 'true') {
          return child;
        }
        const nested = child.querySelector(sel);
        if (nested) return nested;
      }
      return null;
    }

    querySelectorAll(sel: string): FakeEl[] {
      const out: FakeEl[] = [];
      const walk = (node: FakeEl) => {
        for (const ch of node.children) {
          if (sel === '[contenteditable="true"]' && ch.getAttribute('contenteditable') === 'true') {
            out.push(ch);
          }
          walk(ch);
        }
      };
      walk(this);
      return out;
    }

    closest(sel: string): FakeEl | null {
      let cur: FakeEl | null = this;
      while (cur) {
        if (sel.includes('data-composer-surface') && cur.getAttribute('data-composer-surface') === '1') {
          return cur;
        }
        cur = cur.parentElement;
      }
      return null;
    }
  }

  const docEl = new FakeEl('html');
  docEl.setAttribute('data-agt-theme', 'dark');
  const body = new FakeEl('body');
  docEl.appendChild(body);

  // Build minimal host composer surface matching findActiveComposerSurface heuristics
  const surface = new FakeEl('div');
  surface.className = 'rounded-2xl border bg-card';
  surface.setAttribute('data-composer-surface', '1');
  const editor = new FakeEl('div');
  editor.setAttribute('contenteditable', 'true');
  editor.setAttribute('role', 'textbox');
  editor.rect = { left: 116, top: 636, width: 480, height: 28, right: 596, bottom: 664 };
  surface.appendChild(editor);
  body.appendChild(surface);

  const rafQueue = new Map<number, (ts: number) => void>();
  let nextRafId = 1;
  let nowMs = 1000;

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevElement = globalThis.Element;
  const prevHTMLElement = globalThis.HTMLElement;

  const findById = (root: FakeEl, id: string): FakeEl | null => {
    if (root.id === id) return root;
    for (const ch of root.children) {
      const hit = findById(ch, id);
      if (hit) return hit;
    }
    return null;
  };

  Object.defineProperty(globalThis, 'Element', { value: FakeEl, configurable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeEl, configurable: true });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      documentElement: docEl,
      body,
      hidden: false,
      createElement: (tag: string) => new FakeEl(tag),
      createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
      getElementById: (id: string) => findById(body, id),
      querySelectorAll: (sel: string) => body.querySelectorAll(sel),
      querySelector: (sel: string) => body.querySelector(sel),
      addEventListener() {},
      removeEventListener() {},
    },
  });
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      innerHeight: 900,
      innerWidth: 1440,
      setTimeout,
      clearTimeout,
      requestAnimationFrame: (cb: (ts: number) => void) => {
        const id = nextRafId++;
        rafQueue.set(id, cb);
        return id;
      },
      cancelAnimationFrame: (id: number) => {
        rafQueue.delete(id);
      },
      getComputedStyle: (el: FakeEl) => ({
        display: 'block',
        visibility: 'visible',
        opacity: '1',
        borderTopLeftRadius: el === surface ? '18px' : '0px',
        borderWidth: el === surface ? '1px' : '0px',
        borderTopWidth: el === surface ? '1px' : '0px',
        backgroundColor: el === surface ? 'rgb(28, 31, 40)' : 'rgba(0, 0, 0, 0)',
        overflow: 'visible',
        overflowY: 'visible',
      }),
      matchMedia: () => ({ matches: false }),
      addEventListener() {},
      removeEventListener() {},
    },
  });

  const stepFrames = (count: number, stepMs = 40) => {
    for (let i = 0; i < count; i += 1) {
      nowMs += stepMs;
      const entries = Array.from(rafQueue.entries());
      rafQueue.clear();
      for (const [, cb] of entries) cb(nowMs);
    }
  };

  try {
    setComposerRimPetSignal(null);

    // 1. Disabled config stays completely dormant
    const offCfg = normalizeConfig({ ...DEFAULT_CONFIG, pet: { ...DEFAULT_CONFIG.pet, glow: false } });
    const dormant = mountComposerRim(offCfg);
    assert.equal(findById(body, COMPOSER_RIM_ID), null);
    assert.equal(rafQueue.size, 0);
    dormant.dispose();

    // 2. Enabled config mounts rim, anchors rounded arch, stays idle until work starts
    const onCfg = normalizeConfig({
      ...DEFAULT_CONFIG,
      pet: { ...DEFAULT_CONFIG.pet, enabled: false, glow: true },
      ambient: { ...DEFAULT_CONFIG.ambient, enabled: true, theme: 'sakura' },
    });
    const handle = mountComposerRim(onCfg);
    const stage = findById(body, COMPOSER_RIM_ID);
    assert.ok(stage, 'composer rim stage should mount');
    assert.equal(stage.getAttribute('data-anchored'), 'true');
    assert.equal(stage.getAttribute('data-active'), 'false');
    assert.equal(stage.style['--agt-rim-radius'], '18px');
    assert.equal(getComposerRimMotion(), null);

    // 3. Entering streaming work state smoothly ramps envelope up
    setComposerRimPetSignal({ mood: 'streaming', tps: 120 });
    stepFrames(15, 45);
    assert.equal(stage.getAttribute('data-active'), 'true');
    const live = getComposerRimMotion();
    assert.ok(live && live.active && live.env > 0.5, 'active rim should ramp up smoothly');
    assert.equal(live.mode, 'flow');

    // 4. Switching ambient off hot-switches to standalone mode without tearing down
    handle.setConfig(
      normalizeConfig({
        ...onCfg,
        ambient: { ...onCfg.ambient, enabled: false },
      })
    );
    stepFrames(4, 45);
    assert.equal(stage.getAttribute('data-active'), 'true');

    // 4b. Error pulses both shoulders (second beam lit) instead of a single breathing crest
    setComposerRimPetSignal({ mood: 'error', tps: null });
    const findByClass = (root: FakeEl, cls: string): FakeEl | null => {
      for (const ch of root.children) {
        if (ch.getAttribute('class') === cls) return ch;
        const hit = findByClass(ch, cls);
        if (hit) return hit;
      }
      return null;
    };
    const core2 = findByClass(stage, 'agt-rim-core2');
    assert.ok(core2);
    let maxCore2 = 0;
    for (let i = 0; i < 40; i += 1) {
      stepFrames(1, 45);
      maxCore2 = Math.max(maxCore2, Number(core2.getAttribute('opacity') ?? 0));
    }
    assert.equal(getComposerRimMotion()?.mode, 'alert');
    assert.ok(maxCore2 > 0.2, `error alert must light both shoulders, got core2 opacity ${maxCore2}`);
    setComposerRimPetSignal({ mood: 'streaming', tps: 120 });
    stepFrames(4, 45);

    // 5. Returning to idle fades smoothly back to 0 and halts rAF completely
    setComposerRimPetSignal({ mood: 'idle', tps: null });
    stepFrames(60, 50);
    assert.equal(stage.getAttribute('data-active'), 'false');
    assert.equal(getComposerRimMotion(), null);
    assert.equal(rafQueue.size, 0, 'rAF loop must stop cleanly once faded out to idle');

    // 6. Disabling pet.glow tears down DOM cleanly
    handle.setConfig(offCfg);
    assert.equal(findById(body, COMPOSER_RIM_ID), null);

    handle.dispose();
  } finally {
    setComposerRimPetSignal(null);
    Object.defineProperty(globalThis, 'window', { value: prevWindow, configurable: true });
    Object.defineProperty(globalThis, 'document', { value: prevDocument, configurable: true });
    Object.defineProperty(globalThis, 'Element', { value: prevElement, configurable: true });
    Object.defineProperty(globalThis, 'HTMLElement', { value: prevHTMLElement, configurable: true });
  }
});
