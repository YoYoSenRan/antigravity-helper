import assert from 'node:assert/strict';
import test from 'node:test';
import {
  mountSettings,
  SETTINGS_NAV_BTN_ID,
  SETTINGS_NAV_ID,
  SETTINGS_PANE_ID,
} from '../src/runtime/features/settings.ts';
import { mountRpc } from '../src/runtime/host/rpc.ts';
import { renderCardHtml, renderTriggerHtml } from '../src/runtime/toolbar/render.ts';
import { DEFAULT_CONFIG, normalizeConfig } from '../src/shared/config.ts';
import type { UpdateStatusSnapshot } from '../src/shared/rpc.ts';
import {
  formatRelativeCheckTime,
  getSettingsStrings,
  resolveSettingsLocale,
  validateCdpDraft,
} from '../src/shared/settings.ts';

test('resolveSettingsLocale follows i18n.enabled with English default', () => {
  assert.equal(resolveSettingsLocale(DEFAULT_CONFIG), 'en');

  const zhConfig = normalizeConfig({ i18n: { enabled: true } });
  assert.equal(resolveSettingsLocale(zhConfig), 'zh');
});

test('getSettingsStrings returns complete English and Chinese copy', () => {
  const en = getSettingsStrings('en');
  const zh = getSettingsStrings('zh');

  assert.equal(en.navGroupTitle, 'Plugins');
  assert.equal(en.navItemLabel, 'Antigravity Theme');
  assert.equal(en.themeModes.auto, 'Auto');
  assert.equal(en.wallpaperScopes.chat, 'Conversation');
  assert.equal(en.wallpaperFits.cover, 'Cover');
  assert.equal(en.wallpaperFits.fill, 'Stretch');
  assert.equal(en.wallpaperFits.tile, 'Tile');
  assert.equal(en.wallpaperFits.none, 'Center');
  assert.ok(en.wallpaperErrors['unsupported-format'].length > 0);
  assert.equal(en.updateCheckIntervals['24h'], 'Daily');
  assert.ok(en.updateAvailableBadge('0.4.0').includes('0.4.0'));
  assert.ok(en.statusUpToDate('0.2.0').includes('0.2.0'));
  assert.ok(en.statusUpdateAvailable('0.3.0').includes('0.3.0'));
  assert.ok(en.statusAppliedRestarting('0.3.0').includes('0.3.0'));
  assert.ok(en.statusRolledBack('0.1.0', true).includes('0.1.0'));

  assert.equal(zh.navGroupTitle, '插件');
  assert.equal(zh.navItemLabel, 'Antigravity 主题');
  assert.equal(zh.themeModes.auto, '自动');
  assert.equal(zh.wallpaperScopes.chat, '仅会话区');
  assert.equal(zh.wallpaperFits.cover, '铺满');
  assert.equal(zh.wallpaperFits.fill, '拉伸');
  assert.equal(zh.wallpaperFits.tile, '平铺');
  assert.equal(zh.wallpaperFits.none, '原寸');
  assert.ok(zh.wallpaperErrors['unsupported-format'].length > 0);
  assert.equal(zh.updateCheckIntervals['24h'], '每天');
  assert.ok(zh.updateAvailableBadge('0.4.0').includes('0.4.0'));
  assert.ok(zh.statusUpToDate('0.2.0').includes('0.2.0'));
  assert.ok(zh.statusUpdateAvailable('0.3.0').includes('0.3.0'));
  assert.ok(zh.statusAppliedReloaded('0.3.0').includes('0.3.0'));
  assert.ok(zh.statusRolledBack('0.1.0', false).includes('0.1.0'));

  const now = 1_700_000_000_000;
  assert.equal(formatRelativeCheckTime(null, now, 'zh'), '尚未检查');
  assert.equal(formatRelativeCheckTime(now - 20_000, now, 'zh'), '刚刚');
  assert.equal(formatRelativeCheckTime(now - 12 * 60_000, now, 'zh'), '12 分钟前');
  assert.equal(formatRelativeCheckTime(now - 3 * 3600_000, now, 'en'), '3h ago');
  assert.equal(formatRelativeCheckTime(now - 2 * 86400_000, now, 'en'), '2d ago');
});

test('validateCdpDraft validates port range and detects dirty changes', () => {
  const current = { portFile: '', fallbackPort: 9222, autoRelaunch: true };

  const unchanged = validateCdpDraft(' 9222 ', '   ', current);
  assert.deepEqual(unchanged, { ok: true, fallbackPort: 9222, portFile: '', dirty: false });

  const changedPort = validateCdpDraft('9333', '', current);
  assert.deepEqual(changedPort, { ok: true, fallbackPort: 9333, portFile: '', dirty: true });

  const changedPath = validateCdpDraft('9222', ' /tmp/DevToolsActivePort ', current);
  assert.deepEqual(changedPath, {
    ok: true,
    fallbackPort: 9222,
    portFile: '/tmp/DevToolsActivePort',
    dirty: true,
  });

  for (const bad of ['', '0', '-1', '65536', '9222.5', 'abc']) {
    const res = validateCdpDraft(bad, '', current);
    assert.deepEqual(res, { ok: false, reason: 'invalid_port' }, `expected invalid for "${bad}"`);
  }
});

test('mountSettings avoids MutationObserver self-trigger loops and preserves anchor before spacer', () => {
  class MiniEl {
    nodeType = 1;
    tagName: string;
    id = '';
    className = '';
    textContent = '';
    innerHTML = '';
    scrollTop = 0;
    parentElement: MiniEl | null = null;
    children: MiniEl[] = [];
    attrs = new Map<string, string>();
    listeners = new Map<string, Array<(e: unknown) => void>>();
    private _hidden = false;
    hiddenWrites = 0;
    insertBeforeCalls = 0;
    width = 200;

    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }

    get isConnected(): boolean {
      let cur: MiniEl | null = this;
      while (cur) {
        if (cur.tagName === 'BODY') return true;
        cur = cur.parentElement;
      }
      return false;
    }

    get hidden(): boolean {
      return this._hidden;
    }

    set hidden(v: boolean) {
      this.hiddenWrites += 1;
      this._hidden = Boolean(v);
      // Simulate Chromium firing attribute MutationObserver synchronously on any hidden write
      for (const obs of observers) {
        if (obs.target && (obs.target === this || obs.target.contains(this))) {
          obs.trigger([{ type: 'attributes', target: this }]);
        }
      }
    }

    get firstElementChild(): MiniEl | null {
      return this.children[0] ?? null;
    }

    get nextElementSibling(): MiniEl | null {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx >= 0 ? (this.parentElement.children[idx + 1] ?? null) : null;
    }

    contains(node: MiniEl | null): boolean {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    }

    appendChild(child: MiniEl): MiniEl {
      if (child.parentElement) child.remove();
      child.parentElement = this;
      this.children.push(child);
      return child;
    }

    insertBefore(child: MiniEl, ref: MiniEl | null): MiniEl {
      this.insertBeforeCalls += 1;
      if (child.parentElement) child.remove();
      child.parentElement = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, child);
      else this.children.push(child);
      return child;
    }

    remove(): void {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }

    getAttribute(k: string): string | null {
      return this.attrs.get(k) ?? null;
    }

    setAttribute(k: string, v: string): void {
      this.attrs.set(k, String(v));
    }

    removeAttribute(k: string): void {
      this.attrs.delete(k);
    }

    hasAttribute(k: string): boolean {
      return this.attrs.has(k);
    }

    getBoundingClientRect() {
      return { width: this.width, height: 600 };
    }

    addEventListener(type: string, fn: (e: unknown) => void): void {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }

    removeEventListener(type: string, fn: (e: unknown) => void): void {
      const list = this.listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }

    querySelector(sel: string): MiniEl | null {
      if (sel === '[data-testid="settings-sidebar"]') {
        return findByPred(this, (el) => el.getAttribute('data-testid') === 'settings-sidebar');
      }
      if (sel === '[data-testid="settings-search-results"]') {
        return findByPred(this, (el) => el.getAttribute('data-testid') === 'settings-search-results');
      }
      if (sel === '[data-testid="settings-search-empty"]') return null;
      if (sel === '[data-testid="settings-search-input"]') return null;
      if (sel === '.agt-s-nav-heading' || sel === `#${SETTINGS_NAV_BTN_ID}`) return null;
      return null;
    }
  }

  const findByPred = (root: MiniEl, pred: (el: MiniEl) => boolean): MiniEl | null => {
    for (const ch of root.children) {
      if (pred(ch)) return ch;
      const hit = findByPred(ch, pred);
      if (hit) return hit;
    }
    return null;
  };

  const observers: MockObs[] = [];
  let rafQueue: Array<() => void> = [];

  class MockObs {
    cb: (muts: Array<{ type: string; target: MiniEl }>) => void;
    target: MiniEl | null = null;
    constructor(cb: (muts: Array<{ type: string; target: MiniEl }>) => void) {
      this.cb = cb;
      observers.push(this);
    }
    observe(target: MiniEl) {
      this.target = target;
    }
    disconnect() {
      this.target = null;
    }
    trigger(muts: Array<{ type: string; target: MiniEl }>) {
      if (this.target) this.cb(muts);
    }
  }

  const flushRafs = () => {
    let guard = 0;
    while (rafQueue.length > 0) {
      guard += 1;
      assert.ok(guard < 10, 'rAF loop exceeded safety bound (self-trigger regression)');
      const batch = rafQueue.splice(0, rafQueue.length);
      for (const fn of batch) fn();
    }
  };

  const body = new MiniEl('BODY');
  const modalSplit = new MiniEl('DIV');
  const leftCol = new MiniEl('DIV');
  const rightCol = new MiniEl('DIV');
  rightCol.width = 800;
  const sidebar = new MiniEl('DIV');
  sidebar.setAttribute('data-testid', 'settings-sidebar');
  const scrollArea = new MiniEl('DIV');
  const searchResults = new MiniEl('UL');
  searchResults.setAttribute('data-testid', 'settings-search-results');
  searchResults.hidden = true;
  const spacer = new MiniEl('DIV');
  spacer.className = 'flex-1';

  body.appendChild(modalSplit);
  modalSplit.appendChild(leftCol);
  modalSplit.appendChild(rightCol);
  leftCol.appendChild(sidebar);
  sidebar.appendChild(scrollArea);
  scrollArea.appendChild(searchResults);
  scrollArea.appendChild(spacer);

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevObs = globalThis.MutationObserver;
  const prevState = globalThis.__AGT_SETTINGS_UI_STATE__;

  try {
    globalThis.__AGT_SETTINGS_UI_STATE__ = undefined;
    (globalThis as Record<string, unknown>).MutationObserver = MockObs;
    (globalThis as Record<string, unknown>).window = {
      requestAnimationFrame(fn: () => void) {
        rafQueue.push(fn);
        return rafQueue.length;
      },
      cancelAnimationFrame() {},
    };
    (globalThis as Record<string, unknown>).document = {
      body,
      createElement: (tag: string) => new MiniEl(tag),
      getElementById: (id: string) => findByPred(body, (el) => el.id === id),
      querySelector: (sel: string) => body.querySelector(sel),
    };

    const cleanup = mountSettings(DEFAULT_CONFIG);
    const nav = findByPred(body, (el) => el.id === SETTINGS_NAV_ID);
    const pane = findByPred(body, (el) => el.id === SETTINGS_PANE_ID);

    assert.ok(nav, 'settings nav should mount into sidebar');
    assert.ok(pane, 'settings pane should mount into right column');
    assert.equal(nav.nextElementSibling, spacer);
    assert.equal(nav.hidden, false);
    assert.equal(nav.hiddenWrites, 0, 'mounting should not perform redundant hidden writes');

    // Simulate search opening: searchResults becomes visible
    searchResults.hidden = false;
    flushRafs();
    assert.equal(nav.hidden, true);
    assert.equal(nav.hiddenWrites, 1, 'should write hidden exactly once without self-triggering');

    // Simulate search clearing + React inserting native group before spacer (pushing nav away)
    searchResults.hidden = true;
    const restoredGroup = new MiniEl('DIV');
    scrollArea.insertBefore(restoredGroup, spacer);
    for (const obs of observers) {
      if (obs.target === scrollArea) {
        obs.trigger([{ type: 'childList', target: scrollArea }]);
      }
    }
    flushRafs();
    assert.equal(nav.hidden, false);
    assert.equal(nav.nextElementSibling, spacer, 'nav should re-anchor right before spacer');
    assert.equal(nav.hiddenWrites, 2);

    cleanup();
    assert.equal(findByPred(body, (el) => el.id === SETTINGS_NAV_ID), null);
    assert.equal(findByPred(body, (el) => el.id === SETTINGS_PANE_ID), null);
  } finally {
    (globalThis as Record<string, unknown>).document = prevDoc;
    (globalThis as Record<string, unknown>).window = prevWin;
    (globalThis as Record<string, unknown>).MutationObserver = prevObs;
    globalThis.__AGT_SETTINGS_UI_STATE__ = prevState;
  }
});

test('toolbar render helpers show update dot and banner only while undismissed', () => {
  const pending: UpdateStatusSnapshot = {
    currentVersion: '0.3.0',
    latestVersion: '0.4.0',
    updateAvailable: true,
    hashChanged: false,
    releaseUrl: 'https://example.com/releases/latest',
    checkedAt: 1_700_000_000_000,
    dismissedVersion: null,
  };
  const dismissed: UpdateStatusSnapshot = { ...pending, dismissedVersion: '0.4.0' };
  const ctx = {
    usedTokens: 200_000,
    maxTokens: 512_000,
    remainingTokens: 312_000,
    pct: 39,
    level: 'ok' as const,
    compacted: false,
    categories: [],
  };

  assert.match(renderTriggerHtml(null, ctx, true), /agt-toolbar-update-dot/);
  assert.doesNotMatch(renderTriggerHtml(null, ctx, false), /agt-toolbar-update-dot/);

  const cardWithNotice = renderCardHtml(
    null,
    -1,
    '',
    ctx,
    DEFAULT_CONFIG,
    0,
    1_700_000_000_000,
    'idle',
    [],
    [],
    new Map(),
    pending,
    { phase: 'idle' },
    true
  );
  assert.match(cardWithNotice, /agt-update-bar/);
  assert.match(cardWithNotice, /v0\.4\.0/);
  assert.match(cardWithNotice, /data-agt-toolbar-cmd="update-apply"/);
  assert.match(cardWithNotice, /data-agt-toolbar-cmd="update-dismiss"/);

  const cardDismissed = renderCardHtml(
    null,
    -1,
    '',
    ctx,
    DEFAULT_CONFIG,
    0,
    1_700_000_000_000,
    'idle',
    [],
    [],
    new Map(),
    dismissed,
    { phase: 'idle' },
    true
  );
  assert.doesNotMatch(cardDismissed, /agt-update-bar/);

  // mountRpc seeds cached status and cleans up cleanly
  const disposeRpc = mountRpc(dismissed);
  disposeRpc();
});
