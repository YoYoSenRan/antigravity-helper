import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { normalizeConfig } from '../../src/shared/core/config.ts';
import { HOME_POPOVER_ID, HOME_PROJECT_TRIGGER_ID, mountHomePanel } from '../../src/runtime/features/home/index.ts';
import { MENU_ELEMENT_ID, mountMenu } from '../../src/runtime/features/menu/index.ts';
import { mountToolbar } from '../../src/runtime/features/toolbar/index.ts';
import { TOOLBAR_BTN_ID, TOOLBAR_CARD_ID } from '../../src/runtime/features/toolbar/render.ts';

type Listener = (event: unknown) => void;

class FakeEl {
  readonly tagName: string;
  readonly nodeType = 1;
  id = '';
  className = '';
  type = '';
  disabled = false;
  inert = false;
  hidden = false;
  textContent = '';
  offsetWidth = 240;
  offsetHeight = 160;
  offsetTop = 0;
  scrollTop = 0;
  parentElement: FakeEl | null = null;
  children: FakeEl[] = [];
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Set<Listener>>();
  readonly style: Record<string, string> & {
    removeProperty: (k: string) => void;
    setProperty: (k: string, v: string) => void;
  };
  private _innerHTML = '';

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    const s: Record<string, string> = {};
    this.style = Object.assign(s, {
      removeProperty(k: string) {
        delete s[k];
      },
      setProperty(k: string, v: string) {
        s[k] = v;
      },
    });
  }

  get isConnected(): boolean {
    let cur: FakeEl | null = this;
    while (cur) {
      if (cur.tagName === 'BODY' || cur.tagName === 'HTML') return true;
      cur = cur.parentElement;
    }
    return false;
  }

  get nextSibling(): FakeEl | null {
    if (!this.parentElement) return null;
    const idx = this.parentElement.children.indexOf(this);
    return idx >= 0 ? (this.parentElement.children[idx + 1] ?? null) : null;
  }

  get childElementCount(): number {
    return this.children.length;
  }

  get lastElementChild(): FakeEl | null {
    return this.children[this.children.length - 1] ?? null;
  }

  get innerHTML(): string {
    return this._innerHTML;
  }

  set innerHTML(html: string) {
    this._innerHTML = html;
    this.children = [];
    // Hydrate top-level interactive buttons needed by tests (e.g. #agt-home-project-trigger).
    const btnRe = /<button\b([^>]*)>/gi;
    let m: RegExpExecArray | null;
    while ((m = btnRe.exec(html)) !== null) {
      const btn = new FakeEl('button');
      const attrRe = /([a-zA-Z0-9_-]+)="([^"]*)"/g;
      let am: RegExpExecArray | null;
      while ((am = attrRe.exec(m[1] ?? '')) !== null) {
        const k = am[1] ?? '';
        const v = am[2] ?? '';
        if (k === 'id') btn.id = v;
        else if (k === 'class') btn.className = v;
        else btn.setAttribute(k, v);
      }
      this.appendChild(btn);
    }
  }

  setAttribute(name: string, value: string): void {
    const val = String(value);
    if (name === 'id') this.id = val;
    else if (name === 'class') this.className = val;
    this.attrs.set(name, val);
  }

  getAttribute(name: string): string | null {
    if (name === 'id') return this.id || null;
    if (name === 'class') return this.className || null;
    return this.attrs.get(name) ?? null;
  }

  hasAttribute(name: string): boolean {
    if (name === 'id') return Boolean(this.id);
    if (name === 'class') return Boolean(this.className);
    return this.attrs.has(name);
  }

  removeAttribute(name: string): void {
    if (name === 'id') this.id = '';
    else if (name === 'class') this.className = '';
    this.attrs.delete(name);
  }

  appendChild(child: FakeEl): FakeEl {
    if (child.parentElement) {
      child.remove();
    }
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  insertBefore(child: FakeEl, ref: FakeEl | null): FakeEl {
    if (child.parentElement) {
      child.remove();
    }
    child.parentElement = this;
    const idx = ref ? this.children.indexOf(ref) : -1;
    if (idx >= 0) {
      this.children.splice(idx, 0, child);
    } else {
      this.children.push(child);
    }
    return child;
  }

  remove(): void {
    if (!this.parentElement) return;
    this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
    this.parentElement = null;
  }

  contains(other: unknown): boolean {
    let cur = other as FakeEl | null;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentElement ?? null;
    }
    return false;
  }

  focus(): void {}

  getBoundingClientRect() {
    return {
      left: 120,
      top: 120,
      right: 360,
      bottom: 280,
      width: 240,
      height: 160,
      x: 120,
      y: 120,
    };
  }

  addEventListener(type: string, fn: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: Listener): void {
    this.listeners.get(type)?.delete(fn);
  }

  dispatchEvent(type: string, event: Record<string, unknown> = {}): void {
    const ev = {
      type,
      target: event.target ?? this,
      preventDefault() {},
      stopPropagation() {},
      ...event,
    };
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn(ev);
    }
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

    const attrRe = /\[([^\]=]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g;
    let m: RegExpExecArray | null;
    while ((m = attrRe.exec(rest)) !== null) {
      const key = (m[1] ?? '').trim();
      const expected = m[2] ?? m[3] ?? m[4];
      const actual = this.getAttribute(key);
      if (expected === undefined) {
        if (actual === null) return false;
      } else if (actual !== expected) {
        return false;
      }
    }
    rest = rest.replace(attrRe, '');

    const idRe = /#([a-zA-Z0-9_-]+)/g;
    while ((m = idRe.exec(rest)) !== null) {
      if (this.id !== m[1]) return false;
    }
    rest = rest.replace(idRe, '');

    const clsRe = /\.([a-zA-Z0-9_-]+)/g;
    const classes = this.className.split(/\s+/).filter(Boolean);
    while ((m = clsRe.exec(rest)) !== null) {
      if (!classes.includes(m[1] ?? '')) return false;
    }
    rest = rest.replace(clsRe, '').trim();

    if (rest && rest !== '*' && this.tagName !== rest.toUpperCase()) {
      return false;
    }
    return true;
  }

  closest(selector: string): FakeEl | null {
    let cur: FakeEl | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector: string): FakeEl[] {
    const out: FakeEl[] = [];
    const walk = (node: FakeEl) => {
      for (const ch of node.children) {
        if (ch.matches(selector)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): FakeEl | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function createDomEnv() {
  const html = new FakeEl('html');
  const body = new FakeEl('body');
  html.appendChild(body);

  const docListeners = new Map<string, Set<Listener>>();
  const winListeners = new Map<string, Set<Listener>>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const intervals = new Set<ReturnType<typeof setInterval>>();

  const fakeDoc = {
    body,
    documentElement: html,
    hidden: false,
    activeElement: null as FakeEl | null,
    createElement: (tag: string) => new FakeEl(tag),
    getElementById: (id: string) => body.querySelector(`#${id}`),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener(type: string, fn: Listener) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: Listener) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(type: string, event: Record<string, unknown> = {}) {
      const ev = {
        type,
        target: body,
        preventDefault() {},
        stopPropagation() {},
        ...event,
      };
      for (const fn of [...(docListeners.get(type) ?? [])]) {
        fn(ev);
      }
    },
  };

  const fakeWin = {
    innerWidth: 1440,
    innerHeight: 900,
    location: { pathname: '/' },
    getSelection: () => ({ toString: () => '' }),
    getComputedStyle: () => ({
      display: 'block',
      visibility: 'visible',
      opacity: '1',
      maxWidth: '720px',
    }),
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
    setInterval(fn: () => void, ms: number) {
      const id = setInterval(fn, ms);
      intervals.add(id);
      return id as unknown as number;
    },
    clearInterval(id: number) {
      intervals.delete(id as unknown as ReturnType<typeof setInterval>);
      clearInterval(id);
    },
    requestAnimationFrame() {
      return 1;
    },
    cancelAnimationFrame() {},
    addEventListener(type: string, fn: Listener) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: Listener) {
      winListeners.get(type)?.delete(fn);
    },
  };

  class FakeMO {
    observe() {}
    disconnect() {}
  }

  const prevNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const prev: Record<string, unknown> = {
    window: (globalThis as Record<string, unknown>).window,
    document: (globalThis as Record<string, unknown>).document,
    Element: (globalThis as Record<string, unknown>).Element,
    HTMLElement: (globalThis as Record<string, unknown>).HTMLElement,
    HTMLDivElement: (globalThis as Record<string, unknown>).HTMLDivElement,
    MutationObserver: (globalThis as Record<string, unknown>).MutationObserver,
    ResizeObserver: (globalThis as Record<string, unknown>).ResizeObserver,
    requestAnimationFrame: (globalThis as Record<string, unknown>).requestAnimationFrame,
    cancelAnimationFrame: (globalThis as Record<string, unknown>).cancelAnimationFrame,
  };

  (globalThis as Record<string, unknown>).window = fakeWin;
  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).Element = FakeEl;
  (globalThis as Record<string, unknown>).HTMLElement = FakeEl;
  (globalThis as Record<string, unknown>).HTMLDivElement = FakeEl;
  (globalThis as Record<string, unknown>).MutationObserver = FakeMO;
  (globalThis as Record<string, unknown>).ResizeObserver = undefined;
  (globalThis as Record<string, unknown>).requestAnimationFrame = fakeWin.requestAnimationFrame;
  (globalThis as Record<string, unknown>).cancelAnimationFrame = fakeWin.cancelAnimationFrame;
  Object.defineProperty(globalThis, 'navigator', {
    value: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel' },
    configurable: true,
    writable: true,
  });

  const restore = () => {
    for (const id of timers) clearTimeout(id);
    for (const id of intervals) clearInterval(id);
    for (const [k, v] of Object.entries(prev)) {
      (globalThis as Record<string, unknown>)[k] = v;
    }
    if (prevNavigatorDesc) {
      Object.defineProperty(globalThis, 'navigator', prevNavigatorDesc);
    } else {
      delete (globalThis as Record<string, unknown>).navigator;
    }
  };

  return { body, fakeDoc, fakeWin, restore };
}

test('closed #agt-menu removes role="menu" so host pointer drag guards are never blocked', () => {
  const { body, fakeDoc, restore } = createDomEnv();
  try {
    const conv = new FakeEl('div');
    conv.setAttribute('data-testid', 'conversation-view');
    const pill = new FakeEl('button');
    pill.setAttribute('data-uri', 'file:///Users/macos/proj/src/app.ts');
    conv.appendChild(pill);
    const outside = new FakeEl('div');
    body.appendChild(conv);
    body.appendChild(outside);

    const dispose = mountMenu(normalizeConfig({ menu: { enabled: true, fileMenu: true } }));
    try {
      assert.equal(fakeDoc.querySelector('[role="menu"]'), null);

      // Open via right-click on file pill
      fakeDoc.dispatchEvent('contextmenu', {
        target: pill,
        clientX: 200,
        clientY: 200,
        shiftKey: false,
      });
      const menuEl = fakeDoc.getElementById(MENU_ELEMENT_ID);
      assert.ok(menuEl, 'expected #agt-menu to mount on first right-click');
      assert.equal(menuEl.getAttribute('data-open'), 'true');
      assert.equal(menuEl.getAttribute('aria-hidden'), 'false');
      assert.equal(menuEl.getAttribute('role'), 'menu');
      assert.equal(menuEl.inert, false);
      assert.equal(fakeDoc.querySelector('[role="menu"]'), menuEl);

      // Dismiss via outside mousedown -> role="menu" must be removed immediately
      fakeDoc.dispatchEvent('mousedown', { target: outside });
      assert.equal(menuEl.getAttribute('data-open'), 'false');
      assert.equal(menuEl.getAttribute('aria-hidden'), 'true');
      assert.equal(menuEl.getAttribute('role'), null);
      assert.equal(menuEl.inert, true);
      assert.equal(fakeDoc.querySelector('[role="menu"]'), null);

      // Re-open -> role="menu" restored; Escape dismiss -> removed again
      fakeDoc.dispatchEvent('contextmenu', {
        target: pill,
        clientX: 220,
        clientY: 220,
        shiftKey: false,
      });
      assert.equal(menuEl.getAttribute('role'), 'menu');
      fakeDoc.dispatchEvent('keydown', { key: 'Escape' });
      assert.equal(menuEl.getAttribute('role'), null);
      assert.equal(fakeDoc.querySelector('[role="menu"]'), null);
    } finally {
      dispose();
    }
  } finally {
    restore();
  }
});

test('closed #agt-toolbar-card omits role="dialog" until opened and removes it on close', () => {
  const { body, fakeDoc, restore } = createDomEnv();
  try {
    const cid = '11111111-1111-1111-1111-111111111111';
    const pane = new FakeEl('div');
    pane.setAttribute('data-cascade-id', cid);
    const composer = new FakeEl('div');
    composer.setAttribute('data-testid', 'agent-input-box');
    const footer = new FakeEl('div');
    const permTrigger = new FakeEl('button');
    permTrigger.setAttribute('data-testid', 'permissions-selector-trigger');
    footer.appendChild(permTrigger);
    composer.appendChild(footer);
    pane.appendChild(composer);
    body.appendChild(pane);

    const fakeProvider = {
      getState: () => ({
        contextWindowUsage: { estimatedTokensUsed: 14_000, maxContextTokens: 200_000 },
        trajectorySlice: { stepsInSlice: [] },
      }),
      onDidChange: () => () => {},
    };
    (composer as unknown as Record<string, unknown>).__reactFiber$test = {
      memoizedProps: {
        value: {
          agentStateManager: {
            peek: (id: string) => (id.toLowerCase() === cid ? fakeProvider : null),
            acquire: () => fakeProvider,
          },
        },
      },
      return: null,
    };

    const handle = mountToolbar(
      normalizeConfig({ toolbar: { enabled: true, quota: false, context: true } })
    );
    try {
      const triggerEl = fakeDoc.getElementById(TOOLBAR_BTN_ID);
      const cardEl = fakeDoc.getElementById(TOOLBAR_CARD_ID);
      assert.ok(triggerEl, 'expected #agt-toolbar-btn to mount');
      assert.ok(cardEl, 'expected #agt-toolbar-card to mount');

      // Initial closed state: no lingering role="dialog"
      assert.equal(cardEl.getAttribute('data-open'), 'false');
      assert.equal(cardEl.getAttribute('role'), null);
      assert.equal(cardEl.inert, true);
      assert.equal(fakeDoc.querySelector('[role="dialog"]'), null);

      // Click trigger -> opens card with role="dialog"
      triggerEl.dispatchEvent('click');
      assert.equal(cardEl.getAttribute('data-open'), 'true');
      assert.equal(cardEl.getAttribute('role'), 'dialog');
      assert.equal(cardEl.inert, false);
      assert.equal(fakeDoc.querySelector('[role="dialog"]'), cardEl);

      // Close card -> role="dialog" removed
      handle.closeCard();
      assert.equal(cardEl.getAttribute('data-open'), 'false');
      assert.equal(cardEl.getAttribute('role'), null);
      assert.equal(cardEl.inert, true);
      assert.equal(fakeDoc.querySelector('[role="dialog"]'), null);
    } finally {
      handle.dispose();
    }
  } finally {
    restore();
  }
});

test('#agt-toolbar-card toggles data-scrollable only when flow content exceeds maxHeight', () => {
  const { body, fakeDoc, restore } = createDomEnv();
  try {
    const cid = '22222222-2222-2222-2222-222222222222';
    const pane = new FakeEl('div');
    pane.setAttribute('data-cascade-id', cid);
    const composer = new FakeEl('div');
    composer.setAttribute('data-testid', 'agent-input-box');
    composer.getBoundingClientRect = () => ({
      left: 120,
      top: 680,
      right: 760,
      bottom: 740,
      width: 640,
      height: 60,
      x: 120,
      y: 680,
    });
    const footer = new FakeEl('div');
    const permTrigger = new FakeEl('button');
    permTrigger.setAttribute('data-testid', 'permissions-selector-trigger');
    footer.appendChild(permTrigger);
    composer.appendChild(footer);
    pane.appendChild(composer);
    body.appendChild(pane);

    const fakeProvider = {
      getState: () => ({
        contextWindowUsage: { estimatedTokensUsed: 14_000, maxContextTokens: 200_000 },
        trajectorySlice: { stepsInSlice: [] },
      }),
      onDidChange: () => () => {},
    };
    (composer as unknown as Record<string, unknown>).__reactFiber$test = {
      memoizedProps: {
        value: {
          agentStateManager: {
            peek: (id: string) => (id.toLowerCase() === cid ? fakeProvider : null),
            acquire: () => fakeProvider,
          },
        },
      },
      return: null,
    };

    const handle = mountToolbar(
      normalizeConfig({ toolbar: { enabled: true, quota: false, context: true } })
    );
    try {
      const triggerEl = fakeDoc.getElementById(TOOLBAR_BTN_ID);
      const cardEl = fakeDoc.getElementById(TOOLBAR_CARD_ID);
      assert.ok(triggerEl && cardEl);

      // Normal height: flow child ends well within maxHeight -> non-scrollable (overflow: visible)
      const normalFlow = new FakeEl('div');
      normalFlow.offsetTop = 180;
      normalFlow.offsetHeight = 60;
      cardEl.appendChild(normalFlow);
      triggerEl.dispatchEvent('click');
      assert.equal(cardEl.getAttribute('data-scrollable'), 'false');

      // Cramped height: flow child exceeds maxHeight -> scrollable (overflow-y: auto)
      handle.closeCard();
      const tallFlow = new FakeEl('div');
      tallFlow.offsetTop = 820;
      tallFlow.offsetHeight = 140;
      cardEl.appendChild(tallFlow);
      cardEl.scrollTop = 48;
      triggerEl.dispatchEvent('click');
      assert.equal(cardEl.getAttribute('data-scrollable'), 'true');
      assert.equal(cardEl.scrollTop, 48);

      // Returning to normal height clears data-scrollable and resets scrollTop
      handle.closeCard();
      tallFlow.offsetTop = 120;
      tallFlow.offsetHeight = 40;
      triggerEl.dispatchEvent('click');
      assert.equal(cardEl.getAttribute('data-scrollable'), 'false');
      assert.equal(cardEl.scrollTop, 0);
    } finally {
      handle.dispose();
    }

    const toolbarCss = fs.readFileSync(
      path.resolve(process.cwd(), 'src/styles/components/toolbar.css'),
      'utf8'
    );
    assert.match(toolbarCss, /\.agt-toolbar-card\s*\{[^}]*overflow:\s*visible;/);
    assert.match(toolbarCss, /\.agt-toolbar-card\[data-scrollable='true'\]\s*\{[^}]*overflow-y:\s*auto;/);
    assert.match(toolbarCss, /:where\(\.agt-toolbar-card\[data-scrollable='true'\]\)[^{]*\.agt-quota-pace-pop\s*\{[^}]*top:\s*calc\(100%\s*\+\s*9px\);/);
  } finally {
    restore();
  }
});

test('closed #agt-home-popover omits role="listbox" and marks itself inert', () => {
  const { body, fakeDoc, restore } = createDomEnv();
  try {
    const home = new FakeEl('div');
    home.className = 'agy-home';
    const stage = new FakeEl('div');
    const greeting = new FakeEl('div');
    greeting.setAttribute('data-testid', 'home-greeting');
    stage.appendChild(greeting);
    home.appendChild(stage);
    body.appendChild(home);

    const dispose = mountHomePanel(normalizeConfig({ home: { enabled: true } }));
    try {
      assert.equal(fakeDoc.querySelector('[role="listbox"]'), null);

      const trigger = fakeDoc.getElementById(HOME_PROJECT_TRIGGER_ID);
      const panel = trigger?.closest('#agt-home-panel');
      assert.ok(trigger, 'expected #agt-home-project-trigger to render');
      assert.ok(panel, 'expected #agt-home-panel to mount');

      // Open project filter popover
      panel.dispatchEvent('click', { target: trigger });
      const popover = fakeDoc.getElementById(HOME_POPOVER_ID);
      assert.ok(popover, 'expected #agt-home-popover to mount on open');
      assert.equal(popover.getAttribute('data-open'), 'true');
      assert.equal(popover.getAttribute('role'), 'listbox');
      assert.equal(popover.inert, false);
      assert.equal(fakeDoc.querySelector('[role="listbox"]'), popover);

      // Toggle closed -> role="listbox" removed and inert=true
      panel.dispatchEvent('click', { target: trigger });
      assert.equal(popover.getAttribute('data-open'), 'false');
      assert.equal(popover.getAttribute('role'), null);
      assert.equal(popover.inert, true);
      assert.equal(fakeDoc.querySelector('[role="listbox"]'), null);

      // Re-open and close via Escape
      panel.dispatchEvent('click', { target: trigger });
      assert.equal(popover.getAttribute('role'), 'listbox');
      fakeDoc.dispatchEvent('keydown', { key: 'Escape' });
      assert.equal(popover.getAttribute('role'), null);
      assert.equal(popover.inert, true);
      assert.equal(fakeDoc.querySelector('[role="listbox"]'), null);
    } finally {
      dispose();
    }
  } finally {
    restore();
  }
});
