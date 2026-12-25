import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getSettingsNavBtnId,
  mountSettings,
  SETTINGS_NAV_ID,
  SETTINGS_PANE_ID,
} from '../../src/runtime/features/settings/index.ts';
import { mountRpc } from '../../src/runtime/host/rpc.ts';
import type { WallpaperRuntimeSnapshot } from '../../src/runtime/features/wallpaper/index.ts';
import { renderCardHtml, renderTriggerHtml } from '../../src/runtime/features/toolbar/render.ts';
import { DEFAULT_CONFIG, normalizeConfig } from '../../src/shared/core/config.ts';
import {
  RPC_RECV_CALLBACK,
  RPC_SEND_BINDING,
  type RpcResponseEnvelope,
  type UpdateStatusSnapshot,
} from '../../src/shared/core/rpc.ts';
import {
  formatRelativeCheckTime,
  getSettingsStrings,
  isSettingsSectionId,
  resolveSettingsLocale,
  SETTINGS_SECTIONS,
  validateCdpDraft,
} from '../../src/shared/features/settings.ts';

test('resolveSettingsLocale decouples helper UI locale from host translation fallback', () => {
  assert.equal(resolveSettingsLocale(DEFAULT_CONFIG, 'en'), 'zh');

  const enConfig = normalizeConfig({ i18n: { enabled: false } });
  assert.equal(resolveSettingsLocale(enConfig, 'en'), 'en');
  assert.equal(resolveSettingsLocale(enConfig, 'zh-CN'), 'zh');

  const forcedEn = normalizeConfig({ i18n: { enabled: true, locale: 'en' } });
  assert.equal(resolveSettingsLocale(forcedEn, 'zh-CN'), 'en');

  const forcedZh = normalizeConfig({ i18n: { enabled: false, locale: 'zh' } });
  assert.equal(resolveSettingsLocale(forcedZh, 'en'), 'zh');
});

test('getSettingsStrings returns complete English and Chinese copy', () => {
  const en = getSettingsStrings('en');
  const zh = getSettingsStrings('zh');

  assert.equal(en.navGroupTitle, 'Helper');
  assert.equal(en.sections.general.navLabel, 'General');
  assert.equal(en.sections.privacy.navLabel, 'Privacy');
  assert.equal(en.sections.wallpaper.navLabel, 'Wallpaper');
  assert.equal(en.sections.ambient.navLabel, 'Ambient');
  assert.equal(en.sections.pet.navLabel, 'Desk Pet');
  assert.equal(en.sections.toolbar.navLabel, 'Toolbar');
  assert.equal(en.sections.menu.navLabel, 'Context Menu');
  assert.equal(en.sections.panels.navLabel, 'Panels');
  assert.equal(en.sections.perf.navLabel, 'Performance');
  assert.equal(en.sections.connection.navLabel, 'Connection');
  assert.equal(en.sections.updates.navLabel, 'Updates');
  assert.equal(en.languageLabel, 'Helper language');
  assert.equal(en.languages.auto, 'Follow app');
  assert.equal(en.languages.zh, '简体中文');
  assert.equal(en.languages.en, 'English');
  assert.equal(en.i18nFillLabel, 'Fill missing Chinese');
  assert.ok(en.i18nFillDesc.length > 0);
  assert.ok(en.secPanelsWorkspace.length > 0);
  assert.ok(en.secPanelsAnalytics.length > 0);
  for (const id of SETTINGS_SECTIONS) {
    assert.equal(isSettingsSectionId(id), true);
    assert.equal(en.sections[id].title, en.sections[id].navLabel);
    assert.ok(en.sections[id].subtitle.length > 0);
    assert.doesNotMatch(
      `${en.sections[id].navLabel}${en.sections[id].subtitle}`,
      /[\u4e00-\u9fff]/
    );
  }
  assert.equal(isSettingsSectionId('theme'), false);
  assert.equal(isSettingsSectionId('unknown'), false);
  assert.equal(en.wallpaperScopes.chat, 'Conversation');
  assert.equal(en.wallpaperFits.cover, 'Cover');
  assert.equal(en.wallpaperFits.fill, 'Stretch');
  assert.equal(en.wallpaperFits.tile, 'Tile');
  assert.equal(en.wallpaperFits.none, 'Original');
  assert.equal(en.wallpaperReplyCardLabel, 'AI reply cards');
  assert.ok(en.wallpaperErrors['unsupported-format'].length > 0);
  assert.equal(en.updateCheckModes.auto, 'Auto');
  assert.equal(en.updateCheckModes.manual, 'Manual');
  assert.ok(en.updateAvailableBadge('0.4.0').includes('0.4.0'));
  assert.ok(en.statusUpToDate('0.2.0').includes('0.2.0'));
  assert.ok(en.statusUpdateAvailable('0.3.0').includes('0.3.0'));
  assert.ok(en.statusAppliedRestarting('0.3.0').includes('0.3.0'));
  assert.ok(en.statusReloadTimeout('0.3.0').includes('0.3.0'));
  assert.ok(en.statusReloadTimeoutDetail.length > 0);
  assert.ok(en.updateMetricTimeout.length > 0);
  assert.ok(en.statusRolledBack('0.1.0', true).includes('0.1.0'));
  assert.ok(en.sidebarMaskProjectNamesLabel.length > 0);
  assert.ok(en.sidebarMaskProjectNamesDesc.length > 0);
  assert.ok(en.sidebarMaskConversationTitlesLabel.length > 0);
  assert.ok(en.sidebarMaskConversationTitlesDesc.length > 0);

  assert.equal(zh.navGroupTitle, '助手');
  assert.equal(zh.sections.general.navLabel, '通用');
  assert.equal(zh.sections.privacy.navLabel, '隐私打码');
  assert.equal(zh.sections.wallpaper.navLabel, '背景壁纸');
  assert.equal(zh.sections.ambient.navLabel, '节日氛围');
  assert.equal(zh.sections.pet.navLabel, '电子宠物');
  assert.equal(zh.sections.toolbar.navLabel, '底部工具条');
  assert.equal(zh.sections.menu.navLabel, '右键菜单');
  assert.equal(zh.sections.panels.navLabel, '界面面板');
  assert.equal(zh.sections.perf.navLabel, '性能优化');
  assert.equal(zh.sections.connection.navLabel, '调试连接');
  assert.equal(zh.sections.updates.navLabel, '版本更新');
  assert.equal(zh.languageLabel, '助手语言');
  assert.equal(zh.languages.auto, '跟随客户端');
  assert.equal(zh.languages.zh, '简体中文');
  assert.equal(zh.languages.en, 'English');
  assert.equal(zh.i18nFillLabel, '补全未翻译英文');
  assert.ok(zh.i18nFillDesc.length > 0);
  assert.equal(zh.secPanelsWorkspace, '侧边栏与概览');
  assert.equal(zh.secPanelsAnalytics, '首页与日志');
  for (const id of SETTINGS_SECTIONS) {
    assert.equal(zh.sections[id].title, zh.sections[id].navLabel);
    assert.ok(zh.sections[id].subtitle.length > 0);
  }
  assert.equal(zh.wallpaperScopes.chat, '仅会话区');
  assert.equal(zh.wallpaperFits.cover, '铺满');
  assert.equal(zh.wallpaperFits.fill, '拉伸');
  assert.equal(zh.wallpaperFits.tile, '平铺');
  assert.equal(zh.wallpaperFits.none, '原尺寸');
  assert.equal(zh.wallpaperReplyCardLabel, 'AI 回复卡片');
  assert.ok(zh.wallpaperErrors['unsupported-format'].length > 0);
  assert.equal(zh.updateCheckModes.auto, '自动');
  assert.equal(zh.updateCheckModes.manual, '手动');
  assert.ok(zh.updateAvailableBadge('0.4.0').includes('0.4.0'));
  assert.ok(zh.statusUpToDate('0.2.0').includes('0.2.0'));
  assert.ok(zh.statusUpdateAvailable('0.3.0').includes('0.3.0'));
  assert.ok(zh.statusAppliedReloaded('0.3.0').includes('0.3.0'));
  assert.ok(zh.statusRolledBack('0.1.0', false).includes('0.1.0'));
  assert.ok(zh.sidebarMaskProjectNamesLabel.length > 0);
  assert.ok(zh.sidebarMaskProjectNamesDesc.length > 0);
  assert.ok(zh.sidebarMaskConversationTitlesLabel.length > 0);
  assert.ok(zh.sidebarMaskConversationTitlesDesc.length > 0);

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
      return {
        left: 200,
        top: 100,
        right: 200 + this.width,
        bottom: 700,
        width: this.width,
        height: 600,
      };
    }

    get clientWidth(): number {
      return this.width;
    }

    get scrollLeft(): number {
      return 0;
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
      return null;
    }

    closest(sel: string): MiniEl | null {
      let cur: MiniEl | null = this;
      while (cur) {
        if (sel === `#${SETTINGS_NAV_ID}` && cur.id === SETTINGS_NAV_ID) return cur;
        if (sel === '[data-agt-toggle]' && cur.hasAttribute('data-agt-toggle')) {
          return cur;
        }
        if (sel === '[data-agt-lang-trigger]' && cur.getAttribute('data-agt-lang-trigger') === 'true') {
          return cur;
        }
        if (sel === '[data-agt-lang-option]' && cur.hasAttribute('data-agt-lang-option')) {
          return cur;
        }
        if (
          sel === '[data-agt-currency-trigger]' &&
          cur.getAttribute('data-agt-currency-trigger') === 'true'
        ) {
          return cur;
        }
        if (sel === '[data-agt-currency-option]' && cur.hasAttribute('data-agt-currency-option')) {
          return cur;
        }
        if (sel.includes('button') && cur.tagName === 'BUTTON') return cur;
        cur = cur.parentElement;
      }
      return null;
    }

    click(): void {
      const ev = {
        target: this,
        preventDefault() {},
        stopPropagation() {},
      };
      for (const fn of this.listeners.get('click') ?? []) {
        fn(ev);
      }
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
  const prevEl = globalThis.Element;
  const prevState = globalThis.__AGT_SETTINGS_UI_STATE__;
  const prevRpcSend = (globalThis as Record<string, unknown>)[RPC_SEND_BINDING];
  const sentRpcPayloads: Array<{ method?: string; params?: unknown }> = [];

  try {
    globalThis.__AGT_SETTINGS_UI_STATE__ = undefined;
    (globalThis as Record<string, unknown>)[RPC_SEND_BINDING] = (raw: string) => {
      try {
        sentRpcPayloads.push(JSON.parse(raw));
      } catch {
        // ignore
      }
    };
    (globalThis as Record<string, unknown>).Element = MiniEl;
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

    const disposeRpc = mountRpc(null, null, true);
    const zhCfg = normalizeConfig({ i18n: { enabled: true } });
    const cleanup = mountSettings(zhCfg);
    const nav = findByPred(body, (el) => el.id === SETTINGS_NAV_ID);
    const pane = findByPred(body, (el) => el.id === SETTINGS_PANE_ID);

    assert.ok(nav, 'settings nav should mount into sidebar');
    assert.ok(pane, 'settings pane should mount into right column');
    pane.width = 700;
    assert.equal(nav.nextElementSibling, spacer);
    assert.equal(nav.hidden, false);
    assert.equal(nav.hiddenWrites, 0, 'mounting should not perform redundant hidden writes');

    const heading = findByPred(nav, (el) => el.className === 'agt-s-nav-heading');
    assert.equal(heading?.textContent, '助手');
    assert.equal(nav.children.length, 2, 'nav should render a single heading and flat button list');

    const navBtnMap = new Map<string, MiniEl>();
    const navBtns = SETTINGS_SECTIONS.map((section) => {
      const btn = findByPred(nav, (el) => el.id === getSettingsNavBtnId(section));
      assert.ok(btn, `nav button for ${section} should exist`);
      assert.equal(btn.getAttribute('data-agt-section'), section);
      const hasDot = Boolean(findByPred(btn, (el) => el.className === 'agt-s-nav-dot'));
      assert.equal(hasDot, section === 'updates', 'update dot should live only on updates nav item');
      navBtnMap.set(section, btn);
      return { section, btn };
    });

    // Click general section -> renders language and currency only (no wallpaper)
    navBtnMap.get('general')!.click();
    assert.equal(rightCol.getAttribute('data-agt-settings-active'), 'true');
    assert.equal(pane.getAttribute('data-visible'), 'true');
    assert.equal(pane.getAttribute('data-agt-section'), 'general');
    assert.equal(navBtns[0].btn.getAttribute('data-active'), 'true');
    assert.equal(navBtns[1].btn.getAttribute('data-active'), 'false');
    assert.doesNotMatch(pane.innerHTML, /data-agt-toggle="wallpaper\.enabled"/);
    assert.match(pane.innerHTML, /data-agt-lang-trigger="true"/);
    assert.match(pane.innerHTML, /data-agt-currency-trigger="true"/);
    assert.match(pane.innerHTML, /美元 \(\$\)/);
    assert.doesNotMatch(pane.innerHTML, /id="agt-s-cny-rate"/);
    assert.match(pane.innerHTML, /跟随客户端/);
    assert.match(pane.innerHTML, /data-agt-toggle="i18n\.enabled"/);
    assert.doesNotMatch(pane.innerHTML, /data-agt-toggle="ambient\.enabled"/);
    assert.doesNotMatch(pane.innerHTML, /data-agt-toggle="pet\.enabled"/);

    // Clicking currency trigger opens USD/CNY dropdown
    const fakeCurrencyTrigger = new MiniEl('BUTTON');
    fakeCurrencyTrigger.setAttribute('data-agt-currency-trigger', 'true');
    fakeCurrencyTrigger.getBoundingClientRect = () => ({
      left: 740,
      top: 380,
      right: 852,
      bottom: 410,
      width: 112,
      height: 30,
    });
    for (const fn of pane.listeners.get('click') ?? []) {
      fn({ target: fakeCurrencyTrigger, preventDefault() {}, stopPropagation() {} });
    }
    assert.match(pane.innerHTML, /id="agt-s-currency-menu"/);
    assert.match(pane.innerHTML, /data-agt-currency-option="usd"[^>]*aria-selected="true"/);
    assert.match(pane.innerHTML, /data-agt-currency-option="cny"[^>]*aria-selected="false"/);
    assert.match(pane.innerHTML, /人民币 \(¥\)/);

    // Clicking language trigger opens dropdown with both 简体中文 and English positioned relative to pane
    const fakeTrigger = new MiniEl('BUTTON');
    fakeTrigger.setAttribute('data-agt-lang-trigger', 'true');
    fakeTrigger.getBoundingClientRect = () => ({
      left: 740,
      top: 320,
      right: 852,
      bottom: 350,
      width: 112,
      height: 30,
    });
    for (const fn of pane.listeners.get('click') ?? []) {
      fn({ target: fakeTrigger, preventDefault() {}, stopPropagation() {} });
    }
    assert.match(pane.innerHTML, /id="agt-s-lang-menu"/);
    assert.match(pane.innerHTML, /data-agt-lang-option="auto"[^>]*aria-selected="true"/);
    assert.match(pane.innerHTML, /data-agt-lang-option="zh"[^>]*aria-selected="false"/);
    assert.match(pane.innerHTML, /data-agt-lang-option="en"[^>]*aria-selected="false"/);
    assert.match(pane.innerHTML, />English</);
    assert.match(pane.innerHTML, /data-agt-toggle="i18n\.enabled"/);
    // Relative to pane (left=200, top=100): left = 852 - 200 - 132 = 520, top = 350 - 100 + 6 = 256
    assert.match(pane.innerHTML, /style="left:520px;top:256px;min-width:132px;"/);

    // Selecting English closes menu, updates nav heading & labels, and dispatches config.update { i18n: { locale: 'en' } }
    const fakeEnOption = new MiniEl('BUTTON');
    fakeEnOption.setAttribute('data-agt-lang-option', 'en');
    for (const fn of pane.listeners.get('click') ?? []) {
      fn({ target: fakeEnOption, preventDefault() {}, stopPropagation() {} });
    }
    assert.doesNotMatch(pane.innerHTML, /id="agt-s-lang-menu"/);
    assert.equal(heading?.textContent, 'Helper');
    assert.equal(
      findByPred(navBtnMap.get('general')!, (c) => c.className === 'agt-s-nav-label')?.textContent,
      'General'
    );
    assert.ok(
      sentRpcPayloads.some(
        (p) =>
          p.method === 'config.update' &&
          JSON.stringify(p.params) === JSON.stringify({ i18n: { locale: 'en' } })
      ),
      'selecting English should dispatch i18n.locale="en"'
    );

    // Toggling missing-Chinese translation dispatches i18n.enabled=false independently of helper UI locale
    const fakeI18nToggle = new MiniEl('BUTTON');
    fakeI18nToggle.setAttribute('data-agt-toggle', 'i18n.enabled');
    for (const fn of pane.listeners.get('click') ?? []) {
      fn({ target: fakeI18nToggle, preventDefault() {}, stopPropagation() {} });
    }
    assert.ok(
      sentRpcPayloads.some(
        (p) =>
          p.method === 'config.update' &&
          JSON.stringify(p.params) === JSON.stringify({ i18n: { enabled: false } })
      ),
      'toggling i18n.enabled should dispatch i18n.enabled=false independently'
    );

    // Switch to privacy -> renders privacy masking toggles only (no performance items)
    pane.scrollTop = 240;
    navBtnMap.get('privacy')!.click();
    assert.equal(pane.scrollTop, 0);
    assert.equal(pane.getAttribute('data-agt-section'), 'privacy');
    assert.match(pane.innerHTML, /data-agt-toggle="sidebar\.maskProjectNames"/);
    assert.match(pane.innerHTML, /data-agt-toggle="sidebar\.maskConversationTitles"/);
    assert.doesNotMatch(pane.innerHTML, /data-agt-toggle="perf\.enabled"/);

    // Switch to wallpaper -> renders wallpaper settings only
    navBtnMap.get('wallpaper')!.click();
    assert.equal(pane.getAttribute('data-agt-section'), 'wallpaper');
    assert.match(pane.innerHTML, /data-agt-toggle="wallpaper\.enabled"/);
    assert.doesNotMatch(pane.innerHTML, /data-agt-lang-trigger="true"/);

    // Switch to ambient -> renders ambient accents + border glow (without pet main switch)
    navBtnMap.get('ambient')!.click();
    assert.equal(pane.getAttribute('data-agt-section'), 'ambient');
    assert.match(pane.innerHTML, /data-agt-toggle="ambient\.enabled"/);
    assert.match(pane.innerHTML, /data-agt-toggle="pet\.glow"/);
    assert.doesNotMatch(pane.innerHTML, /data-agt-toggle="pet\.enabled"/);
    assert.doesNotMatch(pane.innerHTML, /data-agt-toggle="wallpaper\.enabled"/);

    // Switch to pet -> renders desk pet controls only
    navBtnMap.get('pet')!.click();
    assert.equal(pane.getAttribute('data-agt-section'), 'pet');
    assert.match(pane.innerHTML, /data-agt-toggle="pet\.enabled"/);
    assert.doesNotMatch(pane.innerHTML, /data-agt-toggle="ambient\.enabled"/);

    // Switch to toolbar -> renders Composer Toolbar only (without context menu)
    navBtnMap.get('toolbar')!.click();
    assert.equal(pane.getAttribute('data-agt-section'), 'toolbar');
    assert.match(pane.innerHTML, /data-agt-toggle="toolbar\.enabled"/);
    assert.doesNotMatch(pane.innerHTML, /data-agt-toggle="menu\.enabled"/);
    assert.doesNotMatch(pane.innerHTML, /data-agt-toggle="sidebar\.enabled"/);

    // Switch to menu -> renders Context Menu + external editor selector and queries installed editors
    navBtnMap.get('menu')!.click();
    assert.equal(pane.getAttribute('data-agt-section'), 'menu');
    assert.match(pane.innerHTML, /data-agt-toggle="menu\.enabled"/);
    assert.match(pane.innerHTML, /data-agt-toggle="menu\.fileMenu"/);
    assert.match(pane.innerHTML, /data-agt-editor-trigger="true"/);
    assert.doesNotMatch(pane.innerHTML, /data-agt-toggle="toolbar\.enabled"/);
    assert.ok(
      sentRpcPayloads.some((p) => p.method === 'file.listEditors'),
      'opening Context Menu section should probe installed editors'
    );

    // Switch to panels -> renders Sidebar & Overview + Home & Logs cards (without performance or privacy items)
    navBtnMap.get('panels')!.click();
    assert.equal(pane.getAttribute('data-agt-section'), 'panels');
    assert.match(pane.innerHTML, /Sidebar &amp; Overview/);
    assert.match(pane.innerHTML, /Home &amp; Logs/);
    assert.match(pane.innerHTML, /data-agt-toggle="sidebar\.enabled"/);
    assert.match(pane.innerHTML, /data-agt-toggle="overview\.progress"/);
    assert.match(pane.innerHTML, /data-agt-toggle="home\.enabled"/);
    assert.match(pane.innerHTML, /data-agt-toggle="monitor\.enabled"/);
    assert.doesNotMatch(pane.innerHTML, /data-agt-toggle="perf\.enabled"/);
    assert.doesNotMatch(pane.innerHTML, /data-agt-toggle="toolbar\.enabled"/);
    assert.doesNotMatch(pane.innerHTML, /data-agt-toggle="sidebar\.maskProjectNames"/);
    assert.doesNotMatch(pane.innerHTML, /data-agt-toggle="sidebar\.maskConversationTitles"/);

    // Switch to perf -> renders performance monitor and idle auto-GC only (without privacy masking)
    navBtnMap.get('perf')!.click();
    assert.equal(pane.getAttribute('data-agt-section'), 'perf');
    assert.match(pane.innerHTML, /data-agt-toggle="perf\.enabled"/);
    assert.doesNotMatch(pane.innerHTML, /data-agt-toggle="perf\.reduceVisualEffects"/);
    assert.match(pane.innerHTML, /data-agt-toggle="perf\.idleAutoGc"/);
    assert.doesNotMatch(pane.innerHTML, /data-agt-toggle="sidebar\.maskProjectNames"/);

    // Switch to connection -> renders CDP controls directly without collapse toggle
    navBtnMap.get('connection')!.click();
    assert.equal(pane.getAttribute('data-agt-section'), 'connection');
    assert.match(pane.innerHTML, /data-agt-toggle="cdp\.autoRelaunch"/);
    assert.match(pane.innerHTML, /id="agt-s-cdp-port"/);
    assert.match(pane.innerHTML, /id="agt-s-cdp-path"/);
    assert.match(pane.innerHTML, /data-agt-cmd="save-cdp"/);

    // Switch to updates -> renders version, auto/manual mode, and changelog toggle (no CDP advanced toggle)
    navBtnMap.get('updates')!.click();
    assert.equal(pane.getAttribute('data-agt-section'), 'updates');
    assert.match(pane.innerHTML, /data-agt-cmd="update\.check"/);
    assert.match(pane.innerHTML, /data-agt-update-mode="auto"/);
    assert.match(pane.innerHTML, /data-agt-update-mode="manual"/);
    assert.match(pane.innerHTML, /data-agt-cmd="toggle-changelog"/);
    assert.doesNotMatch(pane.innerHTML, /data-agt-cmd="toggle-advanced"/);
    assert.ok(
      sentRpcPayloads.some(
        (p) =>
          p.method === 'update.check' &&
          JSON.stringify(p.params) === JSON.stringify({ silent: true })
      ),
      'opening Settings modal should trigger a silent update.check RPC'
    );

    // Clicking a native sidebar button deactivates helper settings pane
    const nativeBtn = new MiniEl('BUTTON');
    scrollArea.insertBefore(nativeBtn, nav);
    for (const fn of sidebar.listeners.get('click') ?? []) {
      fn({ target: nativeBtn });
    }
    assert.equal(rightCol.getAttribute('data-agt-settings-active'), null);
    assert.equal(pane.getAttribute('data-visible'), 'false');
    assert.equal(navBtnMap.get('updates')!.getAttribute('data-active'), 'false');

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
    disposeRpc();
    assert.equal(findByPred(body, (el) => el.id === SETTINGS_NAV_ID), null);
    assert.equal(findByPred(body, (el) => el.id === SETTINGS_PANE_ID), null);
  } finally {
    (globalThis as Record<string, unknown>).document = prevDoc;
    (globalThis as Record<string, unknown>).window = prevWin;
    (globalThis as Record<string, unknown>).MutationObserver = prevObs;
    (globalThis as Record<string, unknown>).Element = prevEl;
    (globalThis as Record<string, unknown>)[RPC_SEND_BINDING] = prevRpcSend;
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

  // Reloading (stage === 'done') hides dismiss/apply action buttons.
  const appliedStatus: UpdateStatusSnapshot = {
    currentVersion: '0.12.0',
    latestVersion: '0.12.0',
    updateAvailable: false,
    hashChanged: false,
    releaseUrl: 'https://github.com/YoYoSenRan/antigravity-helper/releases/latest',
    checkedAt: 1_700_000_000_000,
    dismissedVersion: null,
  };
  const doneProgress = {
    stage: 'done' as const,
    stepIndex: 4 as const,
    targetVersion: '0.12.0',
    assetName: null,
    barPct: 100,
    downloadPct: 100,
    receivedBytes: 0,
    totalBytes: null,
    updatedAt: 1_700_000_000_000,
  };
  const cardReloading = renderCardHtml(
    null,
    -1,
    '',
    ctx,
    { ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: true } },
    0,
    1_700_000_000_000,
    'idle',
    [],
    [],
    new Map(),
    appliedStatus,
    { phase: 'idle', progress: doneProgress },
    true
  );
  assert.match(cardReloading, /agt-update-bar" data-tone="done"/);
  assert.match(cardReloading, /已更新至 v0\.12\.0，正在重载/);
  assert.doesNotMatch(cardReloading, /agt-update-actions/);
  assert.doesNotMatch(cardReloading, /data-agt-toolbar-cmd="update-apply"/);
  assert.doesNotMatch(cardReloading, /data-agt-toolbar-cmd="update-dismiss"/);

  // Timed-out reload surfaces warning tone + recovery copy + single clear button.
  const cardReloadTimeout = renderCardHtml(
    null,
    -1,
    '',
    ctx,
    { ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: true } },
    0,
    1_700_000_000_000,
    'idle',
    [],
    [],
    new Map(),
    appliedStatus,
    { phase: 'idle', progress: doneProgress, reloadTimedOut: true },
    true
  );
  assert.match(cardReloadTimeout, /agt-update-bar" data-tone="error"/);
  assert.match(cardReloadTimeout, /自动重载超时/);
  assert.match(cardReloadTimeout, /data-agt-toolbar-cmd="update-clear-done"/);
  assert.doesNotMatch(cardReloadTimeout, /data-agt-toolbar-cmd="update-apply"/);
  assert.doesNotMatch(cardReloadTimeout, /data-agt-toolbar-cmd="update-dismiss"/);

  // mountRpc seeds cached status and cleans up cleanly
  const disposeRpc = mountRpc(dismissed);
  disposeRpc();
});

test('mountSettings updates ambient switches, theme cards, and group filter in place without dimming or pane rebuilds', async () => {
  class FakeEl {
    tagName: string;
    id = '';
    className = '';
    textContent = '';
    private _innerHTML = '';
    innerHtmlWrites = 0;
    scrollTop = 0;
    hidden = false;
    disabled = false;
    parentElement: FakeEl | null = null;
    children: FakeEl[] = [];
    attrs = new Map<string, string>();
    listeners = new Map<string, Array<(e: unknown) => void>>();

    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }

    get innerHTML(): string {
      return this._innerHTML;
    }

    set innerHTML(val: string) {
      this._innerHTML = val;
      this.innerHtmlWrites += 1;
    }

    get isConnected(): boolean {
      let cur: FakeEl | null = this;
      while (cur) {
        if (cur === body) return true;
        cur = cur.parentElement;
      }
      return false;
    }

    get firstElementChild(): FakeEl | null {
      return this.children[0] ?? null;
    }

    get nextElementSibling(): FakeEl | null {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx >= 0 ? (this.parentElement.children[idx + 1] ?? null) : null;
    }

    appendChild(child: FakeEl): FakeEl {
      child.parentElement = this;
      this.children.push(child);
      return child;
    }

    insertBefore(child: FakeEl, ref: FakeEl | null): FakeEl {
      const idx = ref ? this.children.indexOf(ref) : -1;
      child.parentElement = this;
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

    setAttribute(k: string, v: string): void {
      this.attrs.set(k, String(v));
    }

    getAttribute(k: string): string | null {
      return this.attrs.get(k) ?? null;
    }

    removeAttribute(k: string): void {
      this.attrs.delete(k);
    }

    hasAttribute(k: string): boolean {
      return this.attrs.has(k);
    }

    getBoundingClientRect() {
      return { left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 };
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

    querySelector(sel: string): FakeEl | null {
      if (sel === '[data-testid="settings-sidebar"]') return sidebar;
      if (sel === '.agt-s-save-pill') return savePill;
      if (sel === '.agt-s-amb-grid') return ambGrid;
      if (sel === '[data-agt-toggle="ambient.corners"]') return cornersSwitch;
      if (sel === '[data-agt-toggle="ambient.auto"]') return autoSwitch;
      return null;
    }

    querySelectorAll(sel: string): FakeEl[] {
      if (sel === '[data-agt-amb-theme]') return [winterCard, fireworksCard];
      if (sel === '[data-agt-amb-group]') return [allTab, festivalTab];
      return [];
    }

    closest(sel: string): FakeEl | null {
      if (sel === '[data-agt-amb-theme]' && this.hasAttribute('data-agt-amb-theme')) return this;
      if (sel === '[data-agt-amb-group]' && this.hasAttribute('data-agt-amb-group')) return this;
      if (sel === '[data-agt-toggle]' && this.hasAttribute('data-agt-toggle')) return this;
      return null;
    }

    click(): void {
      const ev = { target: this, preventDefault() {}, stopPropagation() {} };
      for (const fn of this.listeners.get('click') ?? []) fn(ev);
    }
  }

  const body = new FakeEl('BODY');
  const modalSplit = new FakeEl('DIV');
  const leftCol = new FakeEl('DIV');
  const rightCol = new FakeEl('DIV');
  const sidebar = new FakeEl('DIV');
  sidebar.setAttribute('data-testid', 'settings-sidebar');
  const scrollArea = new FakeEl('DIV');
  const spacer = new FakeEl('DIV');
  spacer.className = 'flex-1';
  body.appendChild(modalSplit);
  modalSplit.appendChild(leftCol);
  modalSplit.appendChild(rightCol);
  leftCol.appendChild(sidebar);
  sidebar.appendChild(scrollArea);
  scrollArea.appendChild(spacer);

  const savePill = new FakeEl('SPAN');
  const ambGrid = new FakeEl('DIV');
  const allTab = new FakeEl('BUTTON');
  allTab.setAttribute('data-agt-amb-group', 'all');
  allTab.setAttribute('data-active', 'true');
  const festivalTab = new FakeEl('BUTTON');
  festivalTab.setAttribute('data-agt-amb-group', 'festival');
  festivalTab.setAttribute('data-active', 'false');
  const autoSwitch = new FakeEl('BUTTON');
  autoSwitch.setAttribute('data-agt-toggle', 'ambient.auto');
  autoSwitch.setAttribute('aria-checked', 'true');
  const winterCard = new FakeEl('BUTTON');
  winterCard.setAttribute('data-agt-amb-theme', 'winter');
  winterCard.setAttribute('aria-checked', 'false');
  winterCard.setAttribute('data-auto-active', 'true');
  const fireworksCard = new FakeEl('BUTTON');
  fireworksCard.setAttribute('data-agt-amb-theme', 'fireworks');
  fireworksCard.setAttribute('aria-checked', 'false');
  const cornersSwitch = new FakeEl('BUTTON');
  cornersSwitch.setAttribute('data-agt-toggle', 'ambient.corners');
  cornersSwitch.setAttribute('aria-checked', 'true');

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevObs = globalThis.MutationObserver;
  const prevEl = globalThis.Element;
  const prevState = globalThis.__AGT_SETTINGS_UI_STATE__;
  const prevRpcSend = (globalThis as Record<string, unknown>)[RPC_SEND_BINDING];
  const sentReqs: Array<{ id: number; method: string; params?: unknown }> = [];
  const ambientConfigs: Array<ReturnType<typeof normalizeConfig>['ambient']> = [];
  let wallpaperSubscriber: ((snap: WallpaperRuntimeSnapshot) => void) | null = null;
  const emitWallpaperSnap = (snap: WallpaperRuntimeSnapshot) => {
    wallpaperSubscriber?.(snap);
  };

  class NoopObs {
    observe() {}
    disconnect() {}
  }

  let cleanup: (() => void) | null = null;
  let disposeRpc: (() => void) | null = null;
  try {
    globalThis.__AGT_SETTINGS_UI_STATE__ = undefined;
    (globalThis as Record<string, unknown>)[RPC_SEND_BINDING] = (raw: string) => {
      sentReqs.push(JSON.parse(raw));
    };
    (globalThis as Record<string, unknown>).Element = FakeEl;
    (globalThis as Record<string, unknown>).MutationObserver = NoopObs;
    (globalThis as Record<string, unknown>).window = {
      requestAnimationFrame(fn: () => void) {
        fn();
        return 1;
      },
      cancelAnimationFrame() {},
    };
    (globalThis as Record<string, unknown>).document = {
      body,
      documentElement: new FakeEl('HTML'),
      createElement: (tag: string) => new FakeEl(tag),
      getElementById: (id: string) => {
        const search = (el: FakeEl): FakeEl | null => {
          if (el.id === id) return el;
          for (const ch of el.children) {
            const hit = search(ch);
            if (hit) return hit;
          }
          return null;
        };
        return search(body);
      },
      querySelector: (sel: string) => body.querySelector(sel),
    };

    disposeRpc = mountRpc(null, null, true);
    cleanup = mountSettings(DEFAULT_CONFIG, {
      ambient: {
        setConfig(next) {
          ambientConfigs.push({ ...next });
        },
        dispose() {},
      },
      wallpaper: {
        getSnapshot: () => ({
          config: DEFAULT_CONFIG.wallpaper,
          media: null,
          previewUrl: '',
          tone: 'dark',
          holeActive: false,
          effectiveScope: 'chat',
          renderError: null,
        }),
        subscribe(fn) {
          wallpaperSubscriber = fn;
          return () => {
            wallpaperSubscriber = null;
          };
        },
        preview() {},
        applySnapshot() {},
        setModalPeek: () => false,
        canPeekModal: () => false,
        dispose() {},
      },
    });

    const ambientNavBtn = scrollArea.children
      .flatMap((c) => c.children)
      .flatMap((c) => c.children)
      .find((el) => el.id === getSettingsNavBtnId('ambient'));
    const pane = rightCol.children.find((el) => el.id === SETTINGS_PANE_ID);
    assert.ok(ambientNavBtn && pane);

    // Open Ambient tab -> single initial render
    ambientNavBtn.click();
    const writesAfterOpen = pane.innerHtmlWrites;
    assert.equal(writesAfterOpen, 1);

    // 1. Switching ambient category tab updates tab active state & grid only (0 full pane rebuilds)
    for (const fn of pane.listeners.get('click') ?? []) {
      fn({ target: festivalTab, preventDefault() {}, stopPropagation() {} });
    }
    assert.equal(pane.innerHtmlWrites, writesAfterOpen);
    assert.equal(festivalTab.getAttribute('data-active'), 'true');
    assert.equal(allTab.getAttribute('data-active'), 'false');
    assert.equal(ambGrid.innerHtmlWrites, 1);
    const savedUiState = (globalThis as { __AGT_SETTINGS_UI_STATE__?: { ambientGroupFilter?: string } })
      .__AGT_SETTINGS_UI_STATE__;
    assert.equal(savedUiState?.ambientGroupFilter, 'festival');

    // 2. Rapid back-to-back ambient theme clicks stay non-blocking, update in place (0 pane rebuilds), and resolve cleanly
    for (const fn of pane.listeners.get('click') ?? []) {
      fn({ target: winterCard, preventDefault() {}, stopPropagation() {} });
    }
    for (const fn of pane.listeners.get('click') ?? []) {
      fn({ target: fireworksCard, preventDefault() {}, stopPropagation() {} });
    }
    assert.equal(pane.innerHtmlWrites, writesAfterOpen, 'theme card clicks must not rebuild pane innerHTML');
    assert.equal(fireworksCard.getAttribute('aria-checked'), 'true');
    assert.equal(winterCard.getAttribute('aria-checked'), 'false');
    assert.equal(autoSwitch.getAttribute('aria-checked'), 'false');
    assert.equal(winterCard.getAttribute('data-auto-active'), null);
    assert.equal(savePill.getAttribute('data-state'), 'saving');
    assert.deepEqual(
      ambientConfigs.map((c) => c.theme),
      ['winter', 'fireworks']
    );

    const updateReqs = sentReqs.filter((r) => r.method === 'config.update');
    assert.equal(updateReqs.length, 2, 'rapid clicks must both dispatch without saving lock');

    // Resolve first (stale) and second (latest) config.update responses
    const recv = (globalThis as Record<string, unknown>)[RPC_RECV_CALLBACK] as (
      env: RpcResponseEnvelope
    ) => void;
    recv({
      id: updateReqs[0].id,
      ok: true,
      data: { config: normalizeConfig({ ambient: { theme: 'winter' } }) },
    });
    recv({
      id: updateReqs[1].id,
      ok: true,
      data: { config: normalizeConfig({ ambient: { theme: 'fireworks' } }) },
    });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(pane.innerHtmlWrites, writesAfterOpen, 'matching server response must not rebuild pane');
    assert.equal(savePill.getAttribute('data-state'), 'saved');
    assert.equal(ambientConfigs[ambientConfigs.length - 1]?.theme, 'fireworks');

    // 2b. Toggling ambient.auto switch ON and back OFF restores last manual theme in place (0 pane rebuilds)
    for (const fn of pane.listeners.get('click') ?? []) {
      fn({ target: autoSwitch, preventDefault() {}, stopPropagation() {} });
    }
    assert.equal(pane.innerHtmlWrites, writesAfterOpen);
    assert.equal(autoSwitch.getAttribute('aria-checked'), 'true');
    assert.equal(fireworksCard.getAttribute('aria-checked'), 'false');
    assert.equal(ambientConfigs[ambientConfigs.length - 1]?.theme, 'auto');

    for (const fn of pane.listeners.get('click') ?? []) {
      fn({ target: autoSwitch, preventDefault() {}, stopPropagation() {} });
    }
    assert.equal(pane.innerHtmlWrites, writesAfterOpen);
    assert.equal(autoSwitch.getAttribute('aria-checked'), 'false');
    assert.equal(fireworksCard.getAttribute('aria-checked'), 'true');
    assert.equal(ambientConfigs[ambientConfigs.length - 1]?.theme, 'fireworks');

    // 3. Toggling ambient.corners updates switch aria-checked in place (0 pane rebuilds)
    for (const fn of pane.listeners.get('click') ?? []) {
      fn({ target: cornersSwitch, preventDefault() {}, stopPropagation() {} });
    }
    assert.equal(pane.innerHtmlWrites, writesAfterOpen);
    assert.equal(cornersSwitch.getAttribute('aria-checked'), 'false');

    // 4. Unchanged wallpaper tone notification must NOT rebuild the pet/ambient pane
    emitWallpaperSnap({
      config: DEFAULT_CONFIG.wallpaper,
      media: null,
      previewUrl: '',
      tone: 'dark',
      holeActive: false,
      effectiveScope: 'chat',
      renderError: null,
    });
    assert.equal(pane.innerHtmlWrites, writesAfterOpen);
  } finally {
    cleanup?.();
    disposeRpc?.();
    (globalThis as Record<string, unknown>).document = prevDoc;
    (globalThis as Record<string, unknown>).window = prevWin;
    (globalThis as Record<string, unknown>).MutationObserver = prevObs;
    (globalThis as Record<string, unknown>).Element = prevEl;
    (globalThis as Record<string, unknown>)[RPC_SEND_BINDING] = prevRpcSend;
    globalThis.__AGT_SETTINGS_UI_STATE__ = prevState;
  }
});
