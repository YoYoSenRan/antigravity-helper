import assert from 'node:assert/strict';
import test from 'node:test';
import { computeCoreReloadSignature } from '../../src/node/core/runner.ts';
import { AMBIENT_MENU_ID, AMBIENT_STAGE_ID, mountAmbient } from '../../src/runtime/features/ambient/index.ts';
import { mountRpc } from '../../src/runtime/host/rpc.ts';
import {
  AMBIENT_GROUP_IDS,
  AMBIENT_THEMES,
  AMBIENT_THEME_IDS,
  DEFAULT_AMBIENT_CONFIG,
  getAmbientThemeMeta,
  isAmbientThemeChoice,
  normalizeAmbientConfig,
  resolveAmbientTheme,
  type PetAmbientLinkState,
  type PetLiveSnapshot,
} from '../../src/shared/features/ambient.ts';
import { getActiveRuntimeSlices } from '../../src/shared/core/slices.ts';
import { DEFAULT_CONFIG, normalizeConfig } from '../../src/shared/core/config.ts';
import {
  extractLiveConfigSnapshot,
  mergeConfigPatch,
  RPC_LIVE_CONFIG_EVENT_CALLBACK,
} from '../../src/shared/core/rpc.ts';
import { getSettingsStrings } from '../../src/shared/features/settings.ts';

test('AMBIENT_THEMES registry matches all 13 theme IDs and 3 groups', () => {
  assert.equal(AMBIENT_THEMES.length, 13);
  assert.equal(AMBIENT_THEME_IDS.length, 13);
  assert.deepEqual(
    AMBIENT_THEMES.map((t) => t.id),
    [...AMBIENT_THEME_IDS]
  );

  const groupSet = new Set(AMBIENT_GROUP_IDS);
  const groupCounts: Record<string, number> = {};
  for (const id of AMBIENT_THEME_IDS) {
    const meta = getAmbientThemeMeta(id);
    assert.equal(meta.id, id);
    assert.ok(groupSet.has(meta.group));
    groupCounts[meta.group] = (groupCounts[meta.group] ?? 0) + 1;
    assert.ok(meta.icon.length > 0);
    assert.ok(meta.nameZh.length > 0);
    assert.ok(meta.nameEn.length > 0);
    assert.ok(meta.tagZh.length > 0);
    assert.ok(meta.tagEn.length > 0);
    assert.equal(meta.swatch.length, 2);
  }
  assert.deepEqual(groupCounts, { season: 4, cozy: 2, festival: 7 });
});

test('normalizeAmbientConfig handles valid overrides and invalid/removed fallbacks', () => {
  assert.deepEqual(normalizeAmbientConfig(null), DEFAULT_AMBIENT_CONFIG);
  assert.deepEqual(normalizeAmbientConfig(undefined), DEFAULT_AMBIENT_CONFIG);
  assert.deepEqual(normalizeAmbientConfig('winter'), DEFAULT_AMBIENT_CONFIG);

  const custom = normalizeAmbientConfig({
    enabled: false,
    theme: '  FIREWORKS ',
    corners: false,
    petLink: false,
    hideNativeHoliday: false,
    eventFx: false,
  });
  assert.deepEqual(custom, {
    enabled: false,
    theme: 'fireworks',
    corners: false,
    petLink: false,
    hideNativeHoliday: false,
    eventFx: false,
  });

  const fallback = normalizeAmbientConfig({
    enabled: 'yes',
    theme: 'unknown-theme',
    corners: 1,
    petLink: 'no',
    hideNativeHoliday: null,
    eventFx: 'bad',
  });
  assert.deepEqual(fallback, DEFAULT_AMBIENT_CONFIG);

  // Removed muted themes safely fall back to 'auto'
  for (const removed of ['coffee', 'cyber', 'stardust', 'bubbles', 'rain', 'aurora']) {
    assert.equal(isAmbientThemeChoice(removed), false);
    assert.equal(normalizeAmbientConfig({ theme: removed }).theme, 'auto');
  }

  assert.equal(isAmbientThemeChoice('auto'), true);
  assert.equal(isAmbientThemeChoice('christmas'), true);
  assert.equal(isAmbientThemeChoice('lantern'), true);
  assert.equal(isAmbientThemeChoice('fireworks'), true);
  assert.equal(isAmbientThemeChoice('dragonboat'), true);
  assert.equal(isAmbientThemeChoice('valentine'), true);
  assert.equal(isAmbientThemeChoice('halloween'), true);
  assert.equal(isAmbientThemeChoice('hearth'), true);
  assert.equal(isAmbientThemeChoice('jellyfish'), true);
  assert.equal(isAmbientThemeChoice('invalid'), false);
});

test('resolveAmbientTheme resolves explicit themes and seasonal/festival windows accurately', () => {
  // Explicit choices bypass calendar
  assert.equal(resolveAmbientTheme('halloween', new Date(2026, 1, 17)), 'halloween');
  assert.equal(resolveAmbientTheme('valentine', new Date(2026, 8, 25)), 'valentine');
  assert.equal(resolveAmbientTheme('hearth', new Date(2026, 6, 15)), 'hearth');
  assert.equal(resolveAmbientTheme('jellyfish', new Date(2026, 11, 25)), 'jellyfish');

  // Christmas window (Dec 22 – Dec 26)
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 11, 21)), 'winter');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 11, 22)), 'christmas');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 11, 24)), 'christmas');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 11, 25)), 'christmas');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 11, 26)), 'christmas');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 11, 27)), 'winter');

  // New Year solar window (Dec 31 – Jan 2) -> fireworks
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 11, 30)), 'winter');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 11, 31)), 'fireworks');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 0, 1)), 'fireworks');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 0, 2)), 'fireworks');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 0, 3)), 'winter');

  // Valentine's Day (Feb 13–15 when outside CNY); Lunar New Year 2026 (Feb 17) takes priority from Feb 14
  assert.equal(resolveAmbientTheme('auto', new Date(2025, 1, 14)), 'valentine');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 1, 12)), 'winter');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 1, 13)), 'valentine');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 1, 14)), 'lantern');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 1, 17)), 'lantern');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 2, 3)), 'lantern');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 2, 4)), 'sakura');

  // Dragon Boat 2026 (Jun 19) window: Jun 17 – Jun 21
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 5, 16)), 'fireflies');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 5, 17)), 'dragonboat');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 5, 19)), 'dragonboat');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 5, 21)), 'dragonboat');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 5, 22)), 'fireflies');

  // Qixi 2026 (Aug 19) window: Aug 18 – Aug 20 -> valentine
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 7, 17)), 'fireflies');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 7, 18)), 'valentine');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 7, 19)), 'valentine');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 7, 20)), 'valentine');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 7, 21)), 'fireflies');

  // Mid-Autumn 2026 (Sep 25) window: Sep 23 – Sep 27
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 8, 22)), 'ginkgo');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 8, 23)), 'osmanthus');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 8, 25)), 'osmanthus');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 8, 27)), 'osmanthus');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 8, 28)), 'ginkgo');

  // National Day (Oct 1–3) -> fireworks, yielding to Mid-Autumn when overlapping (2031-10-01)
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 9, 1)), 'fireworks');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 9, 3)), 'fireworks');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 9, 4)), 'ginkgo');
  assert.equal(resolveAmbientTheme('auto', new Date(2031, 9, 1)), 'osmanthus');

  // Halloween window (Oct 29 – Nov 1)
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 9, 28)), 'ginkgo');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 9, 29)), 'halloween');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 9, 31)), 'halloween');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 10, 1)), 'halloween');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 10, 2)), 'ginkgo');

  // Regular seasonal cycle
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 3, 15)), 'sakura');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 6, 15)), 'fireflies');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 9, 15)), 'ginkgo');
  assert.equal(resolveAmbientTheme('auto', new Date(2026, 11, 4)), 'winter');
});

test('config normalization and RPC patch merging preserve ambient settings', () => {
  assert.deepEqual(DEFAULT_CONFIG.ambient, DEFAULT_AMBIENT_CONFIG);
  const patched = mergeConfigPatch(DEFAULT_CONFIG, {
    ambient: { theme: 'jellyfish', corners: false, eventFx: false },
  });
  assert.deepEqual(patched.ambient, {
    enabled: true,
    theme: 'jellyfish',
    corners: false,
    petLink: true,
    hideNativeHoliday: true,
    eventFx: false,
  });

  const normalized = normalizeConfig({ ambient: { enabled: false, theme: 'hearth' } });
  assert.equal(normalized.ambient.enabled, false);
  assert.equal(normalized.ambient.theme, 'hearth');
  assert.equal(normalized.ambient.petLink, true);
  assert.equal(normalized.ambient.eventFx, true);
});

test('Settings strings include full zh and en ambient labels and group names', () => {
  for (const loc of ['zh', 'en'] as const) {
    const s = getSettingsStrings(loc);
    assert.ok(s.sections.ambient.title.length > 0);
    assert.ok(s.ambientEnabledLabel.length > 0);
    assert.ok(s.ambientEventFxLabel.length > 0);
    assert.ok(s.ambientEventFxDesc.length > 0);
    assert.ok(s.ambientAutoDesc('Winter').includes('Winter'));
    for (const gid of AMBIENT_GROUP_IDS) {
      assert.ok(s.ambientGroups[gid].length > 0);
    }
  }
});

test('mountAmbient stays dormant when disabled, renders all 13 themes, syncs pet link and native holiday hide attr, and cleans up on dispose', () => {
  const makeMockCtx = () => {
    const grad = { addColorStop() {} };
    return {
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      shadowColor: '',
      shadowBlur: 0,
      shadowOffsetY: 0,
      scale() {},
      setTransform() {},
      clearRect() {},
      save() {},
      restore() {},
      translate() {},
      rotate() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      ellipse() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      rect() {},
      clip() {},
      fill() {},
      stroke() {},
      fillRect() {},
      strokeRect() {},
      drawImage() {},
      createLinearGradient() {
        return grad;
      },
      createRadialGradient() {
        return grad;
      },
    };
  };

  class MiniEl {
    tagName: string;
    id = '';
    className = '';
    width = 0;
    height = 0;
    parentElement: MiniEl | null = null;
    children: MiniEl[] = [];
    attrs = new Map<string, string>();
    style: {
      values: Map<string, string>;
      setProperty: (k: string, v: string) => void;
      [key: string]: unknown;
    } = {
      values: new Map<string, string>(),
      setProperty(k: string, v: string) {
        this.values.set(k, v);
      },
    };

    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }

    get isConnected(): boolean {
      let cur: MiniEl | null = this;
      while (cur) {
        if (cur === body || cur === docElem) return true;
        cur = cur.parentElement;
      }
      return false;
    }

    get previousElementSibling(): MiniEl | null {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx > 0 ? this.parentElement.children[idx - 1] : null;
    }

    append(...nodes: MiniEl[]): void {
      for (const n of nodes) this.appendChild(n);
    }

    appendChild(child: MiniEl): MiniEl {
      if (child.parentElement) {
        const idx = child.parentElement.children.indexOf(child);
        if (idx >= 0) child.parentElement.children.splice(idx, 1);
      }
      child.parentElement = this;
      this.children.push(child);
      return child;
    }

    remove(): void {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }

    setAttribute(k: string, v: string): void {
      this.attrs.set(k, String(v));
    }

    getAttribute(k: string): string | null {
      return this.attrs.get(k) ?? null;
    }

    removeAttribute(k: string): void {
      this.attrs.delete(k);
    }

    matches(sel: string): boolean {
      if (sel.includes('surface-composer')) return this.className.includes('surface-composer');
      if (sel.includes('agent-input-box')) return this.getAttribute('data-testid') === 'agent-input-box';
      return false;
    }

    closest(sel: string): MiniEl | null {
      let cur: MiniEl | null = this;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }

    querySelector(sel: string): MiniEl | null {
      for (const ch of this.children) {
        if (ch.matches(sel)) return ch;
        const hit = ch.querySelector(sel);
        if (hit) return hit;
      }
      return null;
    }

    querySelectorAll(sel: string): MiniEl[] {
      const out: MiniEl[] = [];
      for (const ch of this.children) {
        if (ch.matches(sel)) out.push(ch);
        out.push(...ch.querySelectorAll(sel));
      }
      return out;
    }

    getBoundingClientRect() {
      if (this === surface) {
        return { left: 100, top: 600, right: 820, bottom: 716, width: 720, height: 116 };
      }
      return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    }

    getContext() {
      return makeMockCtx();
    }

    addEventListener() {}
    removeEventListener() {}
  }

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevHtmlEl = globalThis.HTMLElement;
  const prevMO = globalThis.MutationObserver;
  const prevRO = globalThis.ResizeObserver;
  const prevIO = globalThis.IntersectionObserver;

  const body = new MiniEl('body');
  const box = new MiniEl('div');
  box.setAttribute('data-testid', 'agent-input-box');
  const surface = new MiniEl('div');
  surface.className = 'surface-composer';
  box.append(surface);
  body.append(box);

  const docElem = new MiniEl('html');
  docElem.setAttribute('data-agt-theme', 'dark');

  const findById = (root: MiniEl, id: string): MiniEl | null => {
    if (root.id === id) return root;
    for (const ch of root.children) {
      const hit = findById(ch, id);
      if (hit) return hit;
    }
    return null;
  };

  let moCreated = 0;
  let moDisconnected = 0;
  class FakeMO {
    constructor() {
      moCreated += 1;
    }
    observe() {}
    disconnect() {
      moDisconnected += 1;
    }
  }

  const rafQueue: Array<(t: number) => void> = [];
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const fakeWin = {
    devicePixelRatio: 2,
    innerWidth: 1440,
    innerHeight: 900,
    setTimeout(fn: () => void, ms: number) {
      const id = setTimeout(() => {
        timers.delete(id);
        fn();
      }, ms);
      timers.add(id);
      return id as unknown as number;
    },
    clearTimeout(id: number) {
      timers.delete(id as unknown as ReturnType<typeof setTimeout>);
      clearTimeout(id);
    },
    requestAnimationFrame(fn: (t: number) => void) {
      rafQueue.push(fn);
      return rafQueue.length;
    },
    cancelAnimationFrame() {
      rafQueue.length = 0;
    },
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle() {
      return {
        borderTopLeftRadius: '18px',
        borderTopWidth: '1px',
        backgroundColor: 'rgb(36, 39, 58)',
        getPropertyValue: () => '#c6a0f6',
      };
    },
    matchMedia() {
      return { matches: false };
    },
  };

  const linkHistory: Array<PetAmbientLinkState | null> = [];
  const fakePet = {
    getLiveSnapshot: () => ({
      active: true,
      count: 3,
      trackInset: 18,
      actors: [
        { id: 0 as const, x: 220, y: 0, vx: 15, facing: 1 as const },
        { id: 1 as const, x: 340, y: 0, vx: -12, facing: -1 as const },
        { id: 2 as const, x: 460, y: 0, vx: 10, facing: 1 as const },
      ],
      activity: 'idle' as const,
    }),
    setAmbientLink: (link: PetAmbientLinkState | null) => {
      linkHistory.push(link);
    },
  };

  try {
    (globalThis as unknown as Record<string, unknown>).window = fakeWin;
    (globalThis as unknown as Record<string, unknown>).HTMLElement = MiniEl;
    (globalThis as unknown as Record<string, unknown>).document = {
      body,
      documentElement: docElem,
      hidden: false,
      activeElement: null,
      createElement: (tag: string) => new MiniEl(tag),
      getElementById: (id: string) => findById(body, id),
      querySelector: (sel: string) => body.querySelector(sel),
      querySelectorAll: (sel: string) => body.querySelectorAll(sel),
      addEventListener() {},
      removeEventListener() {},
    };
    (globalThis as unknown as Record<string, unknown>).MutationObserver = FakeMO;
    (globalThis as unknown as Record<string, unknown>).ResizeObserver = undefined;
    (globalThis as unknown as Record<string, unknown>).IntersectionObserver = undefined;

    // 1. Both enabled & eventFx disabled -> strictly dormant, zero DOM, zero native-holiday suppression
    const disabledCfg = normalizeConfig({ ambient: { enabled: false, eventFx: false } });
    const handle = mountAmbient(disabledCfg, { pet: fakePet });
    assert.equal(findById(body, AMBIENT_STAGE_ID), null);
    assert.equal(docElem.getAttribute('data-agt-hide-native-holiday'), null);
    assert.equal(moCreated, 0);

    // 2. Enable -> mounts stage on body, suppresses native holiday overlay, and cycles all 12 themes cleanly
    for (let i = 0; i < AMBIENT_THEME_IDS.length; i += 1) {
      const themeId = AMBIENT_THEME_IDS[i];
      handle.setConfig({
        ...DEFAULT_AMBIENT_CONFIG,
        enabled: true,
        theme: themeId,
      });
      const stage = findById(body, AMBIENT_STAGE_ID);
      assert.ok(stage, `expected ambient stage mounted for ${themeId}`);
      assert.equal(stage.parentElement, body);
      assert.equal(surface.children.length, 0);
      assert.equal(stage.getAttribute('data-anchored'), 'true');
      assert.equal(docElem.getAttribute('data-agt-hide-native-holiday'), 'true');
      assert.equal(linkHistory[linkHistory.length - 1]?.theme, themeId);
      const nextFrame = rafQueue.shift();
      if (nextFrame) {
        nextFrame(1000 + i * 100);
      }
    }

    // 3. Disabling petLink clears pet link; disabling hideNativeHoliday clears html attr
    handle.setConfig({
      ...DEFAULT_AMBIENT_CONFIG,
      enabled: true,
      theme: 'hearth',
      petLink: false,
      hideNativeHoliday: false,
    });
    assert.equal(linkHistory[linkHistory.length - 1], null);
    assert.equal(docElem.getAttribute('data-agt-hide-native-holiday'), null);

    // 4. Live-config RPC broadcast hot-syncs ambient config without remounting and no-ops on identical echo
    const disposeRpc = mountRpc();
    try {
      const liveRecv = (globalThis as Record<string, unknown>)[RPC_LIVE_CONFIG_EVENT_CALLBACK] as
        | ((snap: ReturnType<typeof extractLiveConfigSnapshot>) => void)
        | undefined;
      assert.equal(typeof liveRecv, 'function');
      const liveCfg = normalizeConfig({
        ambient: { enabled: true, theme: 'fireworks', corners: false, petLink: true, hideNativeHoliday: true },
      });
      const prevStage = findById(body, AMBIENT_STAGE_ID);
      const linksBefore = linkHistory.length;
      liveRecv?.(extractLiveConfigSnapshot(liveCfg));
      assert.equal(findById(body, AMBIENT_STAGE_ID), prevStage, 'live broadcast should reuse stage node');
      assert.equal(linkHistory[linkHistory.length - 1]?.theme, 'fireworks');
      assert.ok(linkHistory.length > linksBefore);

      // Identical echo should short-circuit without emitting another pet link sync
      const linksAfterFirst = linkHistory.length;
      liveRecv?.(extractLiveConfigSnapshot(liveCfg));
      assert.equal(linkHistory.length, linksAfterFirst);
    } finally {
      disposeRpc();
    }

    // 5. Dispose -> removes DOM, disconnects all observers, clears attr & pet link
    handle.dispose();
    assert.equal(findById(body, AMBIENT_STAGE_ID), null);
    assert.equal(docElem.getAttribute('data-agt-hide-native-holiday'), null);
    assert.equal(moDisconnected, moCreated);
  } finally {
    for (const id of timers) clearTimeout(id);
    (globalThis as unknown as Record<string, unknown>).document = prevDoc;
    (globalThis as unknown as Record<string, unknown>).window = prevWin;
    (globalThis as unknown as Record<string, unknown>).HTMLElement = prevHtmlEl;
    (globalThis as unknown as Record<string, unknown>).MutationObserver = prevMO;
    (globalThis as unknown as Record<string, unknown>).ResizeObserver = prevRO;
    (globalThis as unknown as Record<string, unknown>).IntersectionObserver = prevIO;
  }
});

test('computeCoreReloadSignature excludes hot-synced ambient, pet, privacy, updates, and cdp tweaks', () => {
  const baseSig = computeCoreReloadSignature({
    config: DEFAULT_CONFIG,
    i18nOverrides: {},
    runtimeJs: 'r()',
    cssText: 'body{}',
  });

  const hotChanged = normalizeConfig({
    ambient: { enabled: false, theme: 'fireworks', corners: false, petLink: false, hideNativeHoliday: false },
    pet: {
      enabled: false,
      preset: 'neko',
      motion: 'calm',
      companions: 'off',
      glow: false,
      toast: false,
      interact: false,
      nightEaster: false,
    },
    sidebar: {
      ...DEFAULT_CONFIG.sidebar,
      maskProjectNames: true,
      maskConversationTitles: true,
    },
    updates: { mode: 'manual' },
    cdp: { portFile: '/tmp/custom-port', fallbackPort: 9333, autoRelaunch: false },
  });

  const hotSig = computeCoreReloadSignature({
    config: hotChanged,
    i18nOverrides: {},
    runtimeJs: 'r()',
    cssText: 'body{}',
  });
  assert.equal(hotSig, baseSig, 'hot-synced settings must not force a full runtime reload');

  const structuralSig = computeCoreReloadSignature({
    config: normalizeConfig({ toolbar: { enabled: false } }),
    i18nOverrides: {},
    runtimeJs: 'r()',
    cssText: 'body{}',
  });
  assert.notEqual(structuralSig, baseSig, 'structural feature toggles must still trigger reload');
});

test('mountAmbient hides stage when chat split pane is overlaid and ignores aux-pane floating composer', () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevHtmlEl = globalThis.HTMLElement;
  const prevMO = globalThis.MutationObserver;
  const prevRO = globalThis.ResizeObserver;
  const prevIO = globalThis.IntersectionObserver;

  const grad = { addColorStop() {} };
  const makeCtx = () => ({
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    shadowColor: '',
    shadowBlur: 0,
    setTransform() {},
    clearRect() {},
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    scale() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    arc() {},
    ellipse() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
      rect() {},
      clip() {},
    fill() {},
    stroke() {},
    fillRect() {},
    strokeRect() {},
    drawImage() {},
    createLinearGradient: () => grad,
    createRadialGradient: () => grad,
  });

  class MiniEl {
    tagName: string;
    id = '';
    className = '';
    width = 0;
    height = 0;
    parentElement: MiniEl | null = null;
    children: MiniEl[] = [];
    attrs = new Map<string, string>();
    classList = { contains: () => false, add() {}, remove() {} };
    style: { setProperty: (k: string, v: string) => void; [k: string]: unknown } = {
      setProperty() {},
    };
    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }
    get isConnected(): boolean {
      let cur: MiniEl | null = this;
      while (cur) {
        if (cur === body || cur === docElem) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    get previousElementSibling(): MiniEl | null {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx > 0 ? this.parentElement.children[idx - 1] : null;
    }
    append(...nodes: MiniEl[]): void {
      for (const n of nodes) this.appendChild(n);
    }
    appendChild(child: MiniEl): MiniEl {
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    remove(): void {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    setAttribute(k: string, v: string): void {
      this.attrs.set(k, String(v));
    }
    getAttribute(k: string): string | null {
      return this.attrs.get(k) ?? null;
    }
    removeAttribute(k: string): void {
      this.attrs.delete(k);
    }
    matches(sel: string): boolean {
      return sel.split(',').some((raw) => {
        const s = raw.trim();
        if (s === '.surface-composer') return this.className.includes('surface-composer');
        if (s === '[data-testid="agent-input-box"]') return this.getAttribute('data-testid') === 'agent-input-box';
        if (s === '[data-split-overlaid="true"]') return this.getAttribute('data-split-overlaid') === 'true';
        if (s === '[data-split-root="true"]') return this.getAttribute('data-split-root') === 'true';
        return false;
      });
    }
    closest(sel: string): MiniEl | null {
      let cur: MiniEl | null = this;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelector(sel: string): MiniEl | null {
      return this.querySelectorAll(sel)[0] ?? null;
    }
    querySelectorAll(sel: string): MiniEl[] {
      const out: MiniEl[] = [];
      const visit = (node: MiniEl) => {
        for (const ch of node.children) {
          if (ch.matches(sel)) out.push(ch);
          visit(ch);
        }
      };
      visit(this);
      return out;
    }
    getBoundingClientRect() {
      return { left: 100, top: 600, right: 820, bottom: 684, width: 720, height: 84 };
    }
    addEventListener() {}
    removeEventListener() {}
    getContext() {
      return makeCtx();
    }
  }

  const body = new MiniEl('body');
  const docElem = new MiniEl('html');
  docElem.setAttribute('data-agt-theme', 'dark');

  const appShell = new MiniEl('div');
  const splitRoot = new MiniEl('div');
  splitRoot.setAttribute('data-split-root', 'true');
  const chatPane = new MiniEl('div');
  const box = new MiniEl('div');
  box.setAttribute('data-testid', 'agent-input-box');
  const surface = new MiniEl('div');
  surface.className = 'surface-composer';
  box.append(surface);
  chatPane.append(box);
  splitRoot.append(chatPane);
  appShell.append(splitRoot);

  const floatingHost = new MiniEl('div');
  floatingHost.setAttribute('data-testid', 'aux-pane-floating-composer-host');
  const floatingPill = new MiniEl('div');
  floatingPill.setAttribute('data-testid', 'aux-pane-floating-composer');
  floatingPill.className = 'agy-floating-composer-pill surface-composer';
  floatingHost.append(floatingPill);
  body.append(appShell, floatingHost);

  const observedCallbacks: Array<{
    cb: (records: Array<{ attributeName: string; target: MiniEl }>) => void;
    targets: Set<MiniEl>;
  }> = [];
  class FakeMO {
    private entry: { cb: (records: Array<{ attributeName: string; target: MiniEl }>) => void; targets: Set<MiniEl> };
    constructor(cb: (records: Array<{ attributeName: string; target: MiniEl }>) => void) {
      this.entry = { cb, targets: new Set() };
      observedCallbacks.push(this.entry);
    }
    observe(target: MiniEl) {
      this.entry.targets.add(target);
    }
    disconnect() {
      this.entry.targets.clear();
    }
  }

  const emitAttr = (target: MiniEl, attributeName: string) => {
    for (const entry of observedCallbacks) {
      if (entry.targets.has(target)) {
        entry.cb([{ attributeName, target }]);
      }
    }
  };

  const findById = (root: MiniEl, id: string): MiniEl | null => {
    if (root.id === id) return root;
    for (const ch of root.children) {
      const hit = findById(ch, id);
      if (hit) return hit;
    }
    return null;
  };

  const timers = new Set<ReturnType<typeof setTimeout>>();
  const fakeWin = {
    devicePixelRatio: 2,
    innerWidth: 1440,
    innerHeight: 900,
    setTimeout(fn: () => void, ms: number) {
      const id = setTimeout(() => {
        timers.delete(id);
        fn();
      }, ms);
      timers.add(id);
      return id as unknown as number;
    },
    clearTimeout(id: number) {
      timers.delete(id as unknown as ReturnType<typeof setTimeout>);
      clearTimeout(id);
    },
    requestAnimationFrame() {
      return 1;
    },
    cancelAnimationFrame() {},
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle() {
      return {
        display: 'flex',
        visibility: 'visible',
        opacity: '1',
        borderTopLeftRadius: '18px',
        borderTopWidth: '1px',
        backgroundColor: 'rgb(36, 39, 58)',
        getPropertyValue: () => '#c6a0f6',
      };
    },
    matchMedia() {
      return { matches: false };
    },
  };

  try {
    (globalThis as unknown as Record<string, unknown>).window = fakeWin;
    (globalThis as unknown as Record<string, unknown>).HTMLElement = MiniEl;
    (globalThis as unknown as Record<string, unknown>).document = {
      body,
      documentElement: docElem,
      hidden: false,
      activeElement: null,
      createElement: (tag: string) => new MiniEl(tag),
      getElementById: (id: string) => findById(body, id),
      querySelector: (sel: string) => body.querySelector(sel),
      querySelectorAll: (sel: string) => body.querySelectorAll(sel),
      addEventListener() {},
      removeEventListener() {},
    };
    (globalThis as unknown as Record<string, unknown>).MutationObserver = FakeMO;
    (globalThis as unknown as Record<string, unknown>).ResizeObserver = undefined;
    (globalThis as unknown as Record<string, unknown>).IntersectionObserver = undefined;

    const handle = mountAmbient(normalizeConfig({ ambient: { enabled: true, theme: 'lantern' } }));
    const stage = findById(body, AMBIENT_STAGE_ID);
    assert.ok(stage);
    assert.equal(stage.getAttribute('data-anchored'), 'true');

    // Opening Antigravity Settings modal marks background with data-base-ui-inert + aria-hidden="true":
    // ambient must stay anchored so users can preview theme switches live on the bottom composer.
    appShell.setAttribute('data-base-ui-inert', '');
    splitRoot.setAttribute('aria-hidden', 'true');
    emitAttr(chatPane, 'aria-hidden');
    assert.equal(
      stage.getAttribute('data-anchored'),
      'true',
      'ambient stage must remain anchored when Base UI modal marks background inert/aria-hidden'
    );
    handle.setConfig({
      enabled: true,
      theme: 'sakura',
      corners: true,
      petLink: true,
      hideNativeHoliday: true,
      eventFx: true,
    });
    assert.equal(stage.getAttribute('data-anchored'), 'true');

    // Maximizing auxiliary pane sets data-split-overlaid="true" -> ambient hides immediately even if modal is open
    chatPane.setAttribute('data-split-overlaid', 'true');
    emitAttr(chatPane, 'data-split-overlaid');
    assert.equal(
      stage.getAttribute('data-anchored'),
      'false',
      'ambient stage must hide immediately when chat split pane is overlaid (never jump to floating pill)'
    );

    // Restoring split view removes data-split-overlaid -> ambient re-anchors immediately
    chatPane.removeAttribute('data-split-overlaid');
    emitAttr(chatPane, 'data-split-overlaid');
    assert.equal(stage.getAttribute('data-anchored'), 'true');

    // Cold-start while Base UI Settings modal is open still mounts and anchors for live preview
    handle.dispose();
    const modalColdHandle = mountAmbient(normalizeConfig({ ambient: { enabled: true, theme: 'winter' } }));
    const modalColdStage = findById(body, AMBIENT_STAGE_ID);
    assert.ok(modalColdStage);
    assert.equal(modalColdStage.getAttribute('data-anchored'), 'true');

    // Non-modal aria-hidden="true" (without data-base-ui-inert) still hides ambient
    appShell.removeAttribute('data-base-ui-inert');
    splitRoot.removeAttribute('aria-hidden');
    chatPane.setAttribute('aria-hidden', 'true');
    emitAttr(chatPane, 'aria-hidden');
    assert.equal(modalColdStage.getAttribute('data-anchored'), 'false');
    chatPane.removeAttribute('aria-hidden');
    emitAttr(chatPane, 'aria-hidden');
    assert.equal(modalColdStage.getAttribute('data-anchored'), 'true');
    modalColdHandle.dispose();

    // Cold-start while already overlaid does not mount/anchor until unmaximized
    chatPane.setAttribute('data-split-overlaid', 'true');
    const coldHandle = mountAmbient(normalizeConfig({ ambient: { enabled: true, theme: 'lantern' } }));
    assert.equal(findById(body, AMBIENT_STAGE_ID), null);
    chatPane.removeAttribute('data-split-overlaid');
    emitAttr(chatPane, 'data-split-overlaid');
    const coldStage = findById(body, AMBIENT_STAGE_ID);
    assert.ok(coldStage);
    assert.equal(coldStage.getAttribute('data-anchored'), 'true');
    coldHandle.dispose();
  } finally {
    for (const id of timers) clearTimeout(id);
    (globalThis as unknown as Record<string, unknown>).document = prevDoc;
    (globalThis as unknown as Record<string, unknown>).window = prevWin;
    (globalThis as unknown as Record<string, unknown>).HTMLElement = prevHtmlEl;
    (globalThis as unknown as Record<string, unknown>).MutationObserver = prevMO;
    (globalThis as unknown as Record<string, unknown>).ResizeObserver = prevRO;
    (globalThis as unknown as Record<string, unknown>).IntersectionObserver = prevIO;
  }
});

test('mountAmbient keeps animating under perf-relief, renders no hover dismiss pill, supports ridge context menu and typing snow shake-off', () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevHtmlEl = globalThis.HTMLElement;
  const prevElem = globalThis.Element;
  const prevMO = globalThis.MutationObserver;
  const prevRO = globalThis.ResizeObserver;
  const prevIO = globalThis.IntersectionObserver;

  let drawCalls = 0;
  let cornerDrawCalls = 0;
  let topRadialGradients = 0;
  const grad = { addColorStop() {} };
  const makeCtx = (kind: 'other' | 'corner' | 'top' = 'other') => {
    const bump = () => {
      drawCalls += 1;
      if (kind === 'corner') cornerDrawCalls += 1;
    };
    return {
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      shadowColor: '',
      shadowBlur: 0,
      shadowOffsetY: 0,
      scale() {},
      setTransform() {},
      clearRect() {},
      save() {},
      restore() {},
      translate() {},
      rotate() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {
        bump();
      },
      ellipse() {
        bump();
      },
      quadraticCurveTo() {},
      bezierCurveTo() {},
      rect() {},
      clip() {},
      fill() {
        bump();
      },
      stroke() {
        bump();
      },
      fillRect() {},
      strokeRect() {},
      drawImage() {
        bump();
      },
      createLinearGradient: () => grad,
      createRadialGradient: () => {
        if (kind === 'top') topRadialGradients += 1;
        return grad;
      },
    };
  };

  type Listener = (ev: unknown) => void;
  class MiniEl {
    tagName: string;
    id = '';
    className = '';
    textContent = '';
    width = 0;
    height = 0;
    parentElement: MiniEl | null = null;
    children: MiniEl[] = [];
    attrs = new Map<string, string>();
    listeners = new Map<string, Listener[]>();
    style: { setProperty: (k: string, v: string) => void; [k: string]: unknown } = {
      setProperty() {},
    };
    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }
    get isConnected(): boolean {
      let cur: MiniEl | null = this;
      while (cur) {
        if (cur === body || cur === docElem) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    get previousElementSibling(): MiniEl | null {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx > 0 ? this.parentElement.children[idx - 1] : null;
    }
    append(...nodes: MiniEl[]): void {
      for (const n of nodes) this.appendChild(n);
    }
    appendChild(child: MiniEl): MiniEl {
      if (child.parentElement) {
        const idx = child.parentElement.children.indexOf(child);
        if (idx >= 0) child.parentElement.children.splice(idx, 1);
      }
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    remove(): void {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    setAttribute(k: string, v: string): void {
      this.attrs.set(k, String(v));
    }
    getAttribute(k: string): string | null {
      return this.attrs.get(k) ?? null;
    }
    removeAttribute(k: string): void {
      this.attrs.delete(k);
    }
    matches(sel: string): boolean {
      return sel.split(',').some((raw) => {
        const s = raw.trim();
        if (s === '.surface-composer') return this.className.includes('surface-composer');
        if (s === '[data-testid="agent-input-box"]') return this.getAttribute('data-testid') === 'agent-input-box';
        if (s === '[contenteditable="true"]') return this.getAttribute('contenteditable') === 'true';
        if (s === '[data-act]') return this.attrs.has('data-act');
        if (s === `#${AMBIENT_MENU_ID}`) return this.id === AMBIENT_MENU_ID;
        if (s === '[data-testid="agt-ambient-ridge-hit"]') {
          return this.getAttribute('data-testid') === 'agt-ambient-ridge-hit';
        }
        if (s === '[data-testid="agt-ambient-dismiss-btn"]') {
          return this.getAttribute('data-testid') === 'agt-ambient-dismiss-btn';
        }
        return false;
      });
    }
    closest(sel: string): MiniEl | null {
      let cur: MiniEl | null = this;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelector(sel: string): MiniEl | null {
      return this.querySelectorAll(sel)[0] ?? null;
    }
    querySelectorAll(sel: string): MiniEl[] {
      const out: MiniEl[] = [];
      const visit = (node: MiniEl) => {
        for (const ch of node.children) {
          if (ch.matches(sel)) out.push(ch);
          visit(ch);
        }
      };
      visit(this);
      return out;
    }
    getBoundingClientRect() {
      if (this === surface) {
        return { left: 100, top: 600, right: 820, bottom: 716, width: 720, height: 116 };
      }
      return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
    }
    getContext() {
      const kind =
        this.parentElement?.className === 'agt-amb-corners'
          ? 'corner'
          : this.className === 'agt-amb-top'
            ? 'top'
            : 'other';
      return makeCtx(kind);
    }
    addEventListener(type: string, fn: Listener) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    removeEventListener(type: string, fn: Listener) {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }
    dispatch(type: string, ev: Record<string, unknown> = {}) {
      const event = {
        target: this,
        preventDefault() {},
        stopPropagation() {},
        ...ev,
      };
      for (const fn of [...(this.listeners.get(type) ?? [])]) {
        fn(event);
      }
    }
  }

  const body = new MiniEl('body');
  const box = new MiniEl('div');
  box.setAttribute('data-testid', 'agent-input-box');
  const surface = new MiniEl('div');
  surface.className = 'surface-composer';
  const editor = new MiniEl('div');
  editor.setAttribute('contenteditable', 'true');
  surface.append(editor);
  box.append(surface);
  body.append(box);

  const docElem = new MiniEl('html');
  docElem.setAttribute('data-agt-theme', 'dark');

  const findById = (root: MiniEl, id: string): MiniEl | null => {
    if (root.id === id) return root;
    for (const ch of root.children) {
      const hit = findById(ch, id);
      if (hit) return hit;
    }
    return null;
  };

  const docListeners = new Map<string, Listener[]>();
  const winListeners = new Map<string, Listener[]>();
  const rafQueue: Array<(t: number) => void> = [];
  const timers = new Set<ReturnType<typeof setTimeout>>();

  const mqlChangeListeners: Listener[] = [];
  const reducedMotionMql = {
    matches: false,
    addEventListener(type: string, fn: Listener) {
      if (type === 'change') mqlChangeListeners.push(fn);
    },
    removeEventListener(type: string, fn: Listener) {
      if (type !== 'change') return;
      const idx = mqlChangeListeners.indexOf(fn);
      if (idx >= 0) mqlChangeListeners.splice(idx, 1);
    },
  };
  const fakeWin = {
    devicePixelRatio: 2,
    innerWidth: 1440,
    innerHeight: 900,
    setTimeout(fn: () => void, ms: number) {
      const id = setTimeout(() => {
        timers.delete(id);
        fn();
      }, ms);
      timers.add(id);
      return id as unknown as number;
    },
    clearTimeout(id: number) {
      timers.delete(id as unknown as ReturnType<typeof setTimeout>);
      clearTimeout(id);
    },
    requestAnimationFrame(fn: (t: number) => void) {
      rafQueue.push(fn);
      return rafQueue.length;
    },
    cancelAnimationFrame() {
      rafQueue.length = 0;
    },
    addEventListener(type: string, fn: Listener) {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener(type: string, fn: Listener) {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    getComputedStyle() {
      return {
        borderTopLeftRadius: '18px',
        borderTopRightRadius: '18px',
        borderBottomLeftRadius: '18px',
        borderTopWidth: '1px',
        backgroundColor: 'rgb(36, 39, 58)',
        getPropertyValue: () => '#c6a0f6',
      };
    },
    matchMedia() {
      return reducedMotionMql;
    },
  };

  try {
    (globalThis as unknown as Record<string, unknown>).window = fakeWin;
    (globalThis as unknown as Record<string, unknown>).Element = MiniEl;
    (globalThis as unknown as Record<string, unknown>).HTMLElement = MiniEl;
    (globalThis as unknown as Record<string, unknown>).document = {
      body,
      documentElement: docElem,
      hidden: false,
      activeElement: null,
      createElement: (tag: string) => new MiniEl(tag),
      getElementById: (id: string) => findById(body, id),
      querySelector: (sel: string) => body.querySelector(sel),
      querySelectorAll: (sel: string) => body.querySelectorAll(sel),
      addEventListener(type: string, fn: Listener) {
        const list = docListeners.get(type) ?? [];
        list.push(fn);
        docListeners.set(type, list);
      },
      removeEventListener(type: string, fn: Listener) {
        const list = docListeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx >= 0) list.splice(idx, 1);
      },
    };
    (globalThis as unknown as Record<string, unknown>).MutationObserver = undefined;
    (globalThis as unknown as Record<string, unknown>).ResizeObserver = undefined;
    (globalThis as unknown as Record<string, unknown>).IntersectionObserver = undefined;

    const handle = mountAmbient(
      normalizeConfig({
        ambient: { enabled: true, theme: 'winter' },
        i18n: { enabled: true },
      })
    );
    const stage = findById(body, AMBIENT_STAGE_ID);
    assert.ok(stage);

    // 1. Under perf-relief, ambient must keep scheduling and rendering animated frames (never freeze)
    assert.ok(rafQueue.length > 0, 'perf-relief must not freeze ambient animation loop');
    const callsBeforeStep = drawCalls;
    const baseNow = performance.now() + 80;
    const initialQueue = rafQueue.splice(0, rafQueue.length);
    for (const fn of initialQueue) fn(baseNow);
    assert.ok(drawCalls > callsBeforeStep, 'animated frame under perf-relief must draw particles & snow');

    // 2. Typing and clearing text triggers snow shake-off & burst cleanly
    editor.textContent = 'hello winter snow';
    editor.dispatch('input');
    editor.textContent = '';
    editor.dispatch('input');
    const afterInputQueue = rafQueue.splice(0, rafQueue.length);
    for (const fn of afterInputQueue) fn(baseNow + 120);
    assert.ok(drawCalls > callsBeforeStep);

    // 2b. Every theme (including previously static-corner themes like ginkgo/winter/sakura/lantern/osmanthus/bubbles/coffee)
    // animates its corner layer dynamically on step frames while reusing the static cache
    let cornerNow = baseNow + 240;
    const orderedThemes = [...AMBIENT_THEME_IDS.slice(1), AMBIENT_THEME_IDS[0]];
    for (const themeId of orderedThemes) {
      handle.setConfig(normalizeAmbientConfig({ enabled: true, theme: themeId, corners: true }));
      const cornerBefore = cornerDrawCalls;
      const stepFns = rafQueue.splice(0, rafQueue.length);
      assert.ok(stepFns.length > 0, `${themeId} must schedule animation frames`);
      for (const fn of stepFns) fn(cornerNow);
      assert.ok(
        cornerDrawCalls > cornerBefore,
        `${themeId} must animate corner canvas dynamically on step frames`
      );
      cornerNow += 80;
    }

    // 2c. Long typing never weakens or fades diagonal corner animations (consistent full strength)
    editor.textContent = 'abcdefghijklmnopqrstuvwxyz123456';
    editor.dispatch('input');
    for (let f = 0; f < 6; f += 1) {
      cornerNow += 80;
      const q = rafQueue.splice(0, rafQueue.length);
      for (const fn of q) fn(cornerNow);
    }
    const cornerCanvasEl = stage.children[0]?.children[0];
    assert.notEqual(cornerCanvasEl?.style.opacity, '0.280');
    assert.notEqual(cornerCanvasEl?.style.opacity, '0.060');
    const cornerWhileTyping = cornerDrawCalls;
    handle.setConfig(normalizeAmbientConfig({ enabled: true, theme: 'ginkgo', corners: true }));
    const topHaloBefore = topRadialGradients;
    cornerNow += 80;
    for (const fn of rafQueue.splice(0, rafQueue.length)) fn(cornerNow);
    assert.ok(
      cornerDrawCalls > cornerWhileTyping,
      'corners remain consistently animated at full strength even with 24+ typed characters'
    );
    assert.equal(
      topRadialGradients,
      topHaloBefore,
      'ambient top stage must not paint a background sky halo behind particles'
    );
    editor.textContent = '';
    editor.dispatch('input');
    handle.setConfig(normalizeAmbientConfig({ enabled: true, theme: 'winter', corners: true }));

    // 2d. Cursor wind binds for every theme (not just fireflies); left-clicking the ridge bursts particles
    assert.ok((docListeners.get('pointermove') ?? []).length > 0, 'pointer field must bind for non-firefly themes');
    const ridgeForPoke = stage.querySelector('[data-testid="agt-ambient-ridge-hit"]');
    assert.ok(ridgeForPoke);
    const quietBefore = drawCalls;
    cornerNow += 80;
    for (const fn of rafQueue.splice(0, rafQueue.length)) fn(cornerNow);
    const quietFrame = drawCalls - quietBefore;
    assert.ok(quietFrame > 0);
    ridgeForPoke.dispatch('click', { button: 0, clientX: 300, clientY: 595 });
    for (const fn of docListeners.get('visibilitychange') ?? []) fn({});
    const pokeBefore = drawCalls;
    cornerNow += 80;
    for (const fn of rafQueue.splice(0, rafQueue.length)) fn(cornerNow);
    assert.ok(drawCalls - pokeBefore >= quietFrame + 10, 'ridge left-click must draw a visible particle burst');
    // Second quick click on ridge triggers big double-click weather swirl & sunbeam
    ridgeForPoke.dispatch('click', { button: 0, clientX: 304, clientY: 595 });
    for (const fn of docListeners.get('visibilitychange') ?? []) fn({});
    const dblBefore = drawCalls;
    cornerNow += 80;
    for (const fn of rafQueue.splice(0, rafQueue.length)) fn(cornerNow);
    assert.ok(drawCalls - dblBefore > quietFrame, 'ridge double-click must trigger celebratory burst and sunbeam');
    // Sweeping pointer across the canopy builds a wake trail ribbon without throwing
    const moveFns = docListeners.get('pointermove') ?? [];
    for (let k = 0; k < 5; k += 1) {
      for (const fn of moveFns) fn({ clientX: 260 + k * 24, clientY: 540 - k * 8 });
    }
    cornerNow += 40;
    for (const fn of rafQueue.splice(0, rafQueue.length)) fn(cornerNow);
    ridgeForPoke.dispatch('click', { button: 2, clientX: 300, clientY: 595 });

    // 3. No floating hover dismiss button should appear above the composer
    assert.equal(stage.querySelector('[data-testid="agt-ambient-dismiss-btn"]'), null);

    // 4. Right-clicking top ridge opens context menu; next-theme cycles theme, hide-ambient disables cleanly
    const ridgeHit = stage.querySelector('[data-testid="agt-ambient-ridge-hit"]');
    assert.ok(ridgeHit);
    ridgeHit.dispatch('contextmenu', { clientX: 300, clientY: 595 });
    const menu = findById(body, AMBIENT_MENU_ID);
    assert.ok(menu);
    assert.equal(menu.getAttribute('data-open'), 'true');
    const nextThemeBtn = menu.children.find((el) => el.getAttribute('data-act') === 'next-theme');
    assert.ok(nextThemeBtn);
    menu.dispatch('click', { target: nextThemeBtn });
    assert.equal(menu.getAttribute('data-open'), 'false');

    // 5. Right-clicking hide-ambient disables seasonal accents while eventFx can stay active independently;
    // disabling both cleans up stage + menu + MediaQueryList listener
    assert.equal(mqlChangeListeners.length, 1, 'active ambient must hold exactly one reduced-motion listener');
    ridgeHit.dispatch('contextmenu', { clientX: 300, clientY: 595 });
    const hideBtn = menu.children.find((el) => el.getAttribute('data-act') === 'hide-ambient');
    assert.ok(hideBtn);
    menu.dispatch('click', { target: hideBtn });
    assert.ok(findById(body, AMBIENT_STAGE_ID), 'eventFx stays mounted independently after hiding seasonal accents');
    assert.equal(ridgeHit.style.display, 'none', 'ridge hit target hides when seasonal accents are off');

    handle.setConfig(normalizeAmbientConfig({ enabled: false, eventFx: false }));
    assert.equal(findById(body, AMBIENT_STAGE_ID), null);
    assert.equal(findById(body, AMBIENT_MENU_ID), null);
    assert.equal(
      mqlChangeListeners.length,
      0,
      'disabling both ambient and eventFx must remove reduced-motion MediaQueryList listener'
    );

    // Re-enabling re-attaches cleanly, and dispose() detaches without leaking
    handle.setConfig(normalizeAmbientConfig({ enabled: true, theme: 'winter', corners: true }));
    assert.equal(mqlChangeListeners.length, 1);
    handle.dispose();
    assert.equal(mqlChangeListeners.length, 0, 'dispose() must remove reduced-motion MediaQueryList listener');
  } finally {
    for (const id of timers) clearTimeout(id);
    (globalThis as unknown as Record<string, unknown>).document = prevDoc;
    (globalThis as unknown as Record<string, unknown>).window = prevWin;
    (globalThis as unknown as Record<string, unknown>).HTMLElement = prevHtmlEl;
    (globalThis as unknown as Record<string, unknown>).Element = prevElem;
    (globalThis as unknown as Record<string, unknown>).MutationObserver = prevMO;
    (globalThis as unknown as Record<string, unknown>).ResizeObserver = prevRO;
    (globalThis as unknown as Record<string, unknown>).IntersectionObserver = prevIO;
  }
});

test('mountAmbient eventFx toggle runs all 7 stage event effects independently of seasonal themes and suppresses them when false', () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevHtmlEl = globalThis.HTMLElement;
  const prevElem = globalThis.Element;
  const prevMO = globalThis.MutationObserver;
  const prevRO = globalThis.ResizeObserver;
  const prevIO = globalThis.IntersectionObserver;

  let strokeCount = 0;
  let fillCount = 0;
  let gradCount = 0;
  let radialGradCount = 0;

  class FxEl {
    tagName: string;
    id = '';
    className = '';
    textContent = '';
    width = 0;
    height = 0;
    parentElement: FxEl | null = null;
    children: FxEl[] = [];
    attrs = new Map<string, string>();
    classList = { contains: () => false, add() {}, remove() {} };
    style: { setProperty: (k: string, v: string) => void; [k: string]: unknown } = {
      setProperty() {},
    };
    rect = { left: 100, top: 600, width: 640, height: 112 };
    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }
    get isConnected(): boolean {
      let cur: FxEl | null = this;
      while (cur) {
        if (cur === body || cur === docElem) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    get previousElementSibling(): FxEl | null {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx > 0 ? this.parentElement.children[idx - 1] : null;
    }
    append(...nodes: FxEl[]): void {
      for (const n of nodes) this.appendChild(n);
    }
    appendChild(child: FxEl): FxEl {
      if (child.parentElement) {
        const idx = child.parentElement.children.indexOf(child);
        if (idx >= 0) child.parentElement.children.splice(idx, 1);
      }
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    remove(): void {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    setAttribute(k: string, v: string): void {
      this.attrs.set(k, String(v));
    }
    getAttribute(k: string): string | null {
      return this.attrs.get(k) ?? null;
    }
    removeAttribute(k: string): void {
      this.attrs.delete(k);
    }
    addEventListener() {}
    removeEventListener() {}
    matches(sel: string): boolean {
      return sel.split(',').some((s) => s.trim() === '.surface-composer' && this.className.includes('surface-composer'));
    }
    closest(sel: string): FxEl | null {
      let cur: FxEl | null = this;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelector(sel: string): FxEl | null {
      for (const ch of this.children) {
        if (ch.matches(sel)) return ch;
        const found = ch.querySelector(sel);
        if (found) return found;
      }
      return null;
    }
    querySelectorAll(sel: string): FxEl[] {
      const out: FxEl[] = [];
      for (const ch of this.children) {
        if (ch.matches(sel)) out.push(ch);
        out.push(...ch.querySelectorAll(sel));
      }
      return out;
    }
    getBoundingClientRect() {
      return {
        ...this.rect,
        right: this.rect.left + this.rect.width,
        bottom: this.rect.top + this.rect.height,
      };
    }
    getContext() {
      return {
        save() {},
        restore() {},
        clearRect() {},
        beginPath() {},
        closePath() {},
        moveTo() {},
        lineTo() {},
        quadraticCurveTo() {},
        bezierCurveTo() {},
        arc() {},
        ellipse() {},
        rect() {},
        clip() {},
        translate() {},
        rotate() {},
        scale() {},
        setTransform() {},
        fillRect() {
          fillCount += 1;
        },
        fill() {
          fillCount += 1;
        },
        stroke() {
          strokeCount += 1;
        },
        drawImage() {},
        createLinearGradient() {
          gradCount += 1;
          return { addColorStop() {} };
        },
        createRadialGradient() {
          gradCount += 1;
          radialGradCount += 1;
          return { addColorStop() {} };
        },
      };
    }
  }

  const findById = (root: FxEl, id: string): FxEl | null => {
    if (root.id === id) return root;
    for (const ch of root.children) {
      const f = findById(ch, id);
      if (f) return f;
    }
    return null;
  };

  const body = new FxEl('body');
  const docElem = new FxEl('html');
  const surface = new FxEl('div');
  surface.className = 'surface-composer';
  surface.rect = { left: 100, top: 600, width: 640, height: 112 };
  body.appendChild(surface);

  const rafQueue: Array<(t: number) => void> = [];
  const timerQueue = new Map<number, () => void>();
  let nextTimerId = 1;

  class FakeMO {
    observe() {}
    disconnect() {}
  }

  let pulseSeq = 0;
  let activePulse: PetLiveSnapshot['pulse'] = null;
  let activeActivity: PetLiveSnapshot['activity'] = 'idle';
  const fakePet = {
    getLiveSnapshot: (): PetLiveSnapshot => ({
      active: true,
      count: 3,
      trackInset: 18,
      actors: [{ id: 0, x: 300, y: 0, vx: 0, facing: -1 }],
      activity: activeActivity,
      pulse: activePulse,
    }),
    setAmbientLink() {},
  };

  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 820,
    devicePixelRatio: 1,
    requestAnimationFrame(cb: (t: number) => void) {
      rafQueue.push(cb);
      return rafQueue.length;
    },
    cancelAnimationFrame() {},
    setTimeout(cb: () => void) {
      const id = nextTimerId++;
      timerQueue.set(id, cb);
      return id;
    },
    clearTimeout(id: number) {
      timerQueue.delete(id);
    },
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle() {
      return {
        display: 'block',
        visibility: 'visible',
        opacity: '1',
        borderTopLeftRadius: '18px',
        borderTopWidth: '1px',
        backgroundColor: 'rgb(24, 28, 38)',
        getPropertyValue: () => '#de7b57',
      };
    },
    matchMedia() {
      return { matches: false };
    },
  };

  try {
    (globalThis as unknown as Record<string, unknown>).window = fakeWin;
    (globalThis as unknown as Record<string, unknown>).HTMLElement = FxEl;
    (globalThis as unknown as Record<string, unknown>).Element = FxEl;
    (globalThis as unknown as Record<string, unknown>).document = {
      body,
      documentElement: docElem,
      hidden: false,
      activeElement: null,
      createElement: (tag: string) => new FxEl(tag),
      getElementById: (id: string) => findById(body, id),
      querySelector: (sel: string) => body.querySelector(sel),
      querySelectorAll: (sel: string) => body.querySelectorAll(sel),
      addEventListener() {},
      removeEventListener() {},
    };
    (globalThis as unknown as Record<string, unknown>).MutationObserver = FakeMO;
    (globalThis as unknown as Record<string, unknown>).ResizeObserver = undefined;
    (globalThis as unknown as Record<string, unknown>).IntersectionObserver = undefined;

    // 0. Slice activation honors eventFx independently of ambient.enabled
    assert.equal(
      getActiveRuntimeSlices(normalizeConfig({ ambient: { enabled: false, eventFx: true } })).includes('ambient'),
      true,
      'ambient slice must load when eventFx is enabled independently'
    );
    assert.equal(
      getActiveRuntimeSlices(normalizeConfig({ ambient: { enabled: false, eventFx: false } })).includes('ambient'),
      false,
      'ambient slice must stay inactive when both ambient.enabled and eventFx are false'
    );

    // 1. Standalone eventFx mode (enabled: false, eventFx: true)
    const handle = mountAmbient(
      normalizeConfig({ ambient: { enabled: false, eventFx: true } }),
      { pet: fakePet }
    );
    const stage = findById(body, AMBIENT_STAGE_ID);
    assert.ok(stage, 'eventFx must mount stage even when seasonal ambient is disabled');

    let now = 1000;
    const pump = (stepMs = 120) => {
      now += stepMs;
      const pendingTimers = Array.from(timerQueue.entries());
      timerQueue.clear();
      for (const [, fn] of pendingTimers) fn();
      for (const fn of rafQueue.splice(0, rafQueue.length)) fn(now);
    };
    // Initial idle frame in eventFx-only mode draws nothing
    strokeCount = 0;
    fillCount = 0;
    gradCount = 0;
    pump(250);
    assert.equal(strokeCount + fillCount + gradCount, 0, 'eventFx-only idle frame must not draw seasonal motes');

    // Trigger all 7 new stage FX pulses + error lightning and confirm each renders strokes/gradients
    const kinds = ['waiting', 'compacting', 'eureka', 'tool_web', 'tool_cmd', 'overclock', 'bg_done', 'fail'] as const;
    for (const kind of kinds) {
      pulseSeq += 1;
      activePulse = { level: 1, x: 300, seq: pulseSeq, kind };
      const before = strokeCount + fillCount + gradCount;
      pump(240);
      pump(80);
      assert.ok(
        strokeCount + fillCount + gradCount > before,
        `expected stage event FX "${kind}" to render primitives in eventFx-only mode`
      );
    }

    // 2. Turning eventFx off suppresses all event effects while seasonal ambient stays off -> unmounts stage
    handle.setConfig(normalizeAmbientConfig({ enabled: false, eventFx: false }));
    assert.equal(findById(body, AMBIENT_STAGE_ID), null);

    // 3. Seasonal ambient on + eventFx off -> stage mounts, error/fail/stage pulses emit zero event radial blooms
    handle.setConfig(normalizeAmbientConfig({ enabled: true, theme: 'sakura', corners: false, eventFx: false }));
    assert.ok(findById(body, AMBIENT_STAGE_ID));
    pump(120);
    const radBefore = radialGradCount;
    activeActivity = 'error';
    pulseSeq += 1;
    activePulse = { level: 1, x: 300, seq: pulseSeq, kind: 'fail' };
    pump(120);
    pulseSeq += 1;
    activePulse = { level: 1, x: 300, seq: pulseSeq, kind: 'waiting' };
    pump(120);
    assert.equal(radialGradCount, radBefore, 'eventFx=false must suppress lightning and stage event bursts');
    handle.dispose();
  } finally {
    timerQueue.clear();
    (globalThis as unknown as Record<string, unknown>).document = prevDoc;
    (globalThis as unknown as Record<string, unknown>).window = prevWin;
    (globalThis as unknown as Record<string, unknown>).HTMLElement = prevHtmlEl;
    (globalThis as unknown as Record<string, unknown>).Element = prevElem;
    (globalThis as unknown as Record<string, unknown>).MutationObserver = prevMO;
    (globalThis as unknown as Record<string, unknown>).ResizeObserver = prevRO;
    (globalThis as unknown as Record<string, unknown>).IntersectionObserver = prevIO;
  }
});
