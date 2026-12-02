import type { ThemeConfig } from '../../shared/config.ts';
import type { ConfigPatch } from '../../shared/rpc.ts';
import { SELECTORS } from '../host/adapter.ts';
import { callDaemon, isDaemonRpcAvailable } from '../host/rpc.ts';

export const OVERVIEW_MENU_ITEM_ATTR = 'data-agt-overview-menu-item';
const OVERVIEW_MENU_ITEM_SELECTOR = `[${OVERVIEW_MENU_ITEM_ATTR}]`;
const CUSTOMIZE_HEADING_RE = /^(?:customize\s+sections|自定义显示模块)$/i;
const CHECK_ICON_PATH =
  'M382-339.38L727.54-684.92q8.92-8.92 20.88-9.12t21.27,9.12T779-663.54t-9.31,21.38l-362.38,363Q396.46-268.31 382-268.31t-25.31-10.85l-167-167q-8.92-8.92-8.81-21.19t9.42-21.58t21.38-9.31t21.38,9.31L382-339.38Z';

export type OverviewMenuSectionKey = 'progress' | 'stats';

export interface MountOverviewMenuOptions {
  generation?: number;
  getSectionEnabled: (key: OverviewMenuSectionKey) => boolean;
  onToggleSection: (key: OverviewMenuSectionKey, enabled: boolean) => void;
  persistConfigPatch?: (patch: ConfigPatch) => Promise<unknown> | void;
}

interface MenuItemSpec {
  key: OverviewMenuSectionKey;
  label: string;
  toPatch: (enabled: boolean) => ConfigPatch;
}

function hasNativeCheckboxItem(group: HTMLElement): boolean {
  const items = group.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]');
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item && !item.hasAttribute(OVERVIEW_MENU_ITEM_ATTR)) {
      return true;
    }
  }
  return false;
}

function isTriggerOpen(trigger: HTMLElement): boolean {
  return (
    trigger.getAttribute('aria-expanded') === 'true' ||
    trigger.hasAttribute('data-popup-open')
  );
}

/**
 * Resolves all open Antigravity "Customize Sections" menu groups.
 * Primary path uses the trigger's deterministic `aria-controls` link; falls back to
 * matching an open checkbox menu group if a future host update omits `aria-controls`.
 */
export function findCustomizeMenuGroups(doc: Document): HTMLElement[] {
  const groups: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();

  const triggers = doc.querySelectorAll<HTMLElement>(SELECTORS.overviewCustomizeTrigger);
  let hasOpenTrigger = false;

  for (let i = 0; i < triggers.length; i += 1) {
    const trigger = triggers[i];
    if (!trigger) continue;
    if (isTriggerOpen(trigger)) {
      hasOpenTrigger = true;
    }
    const popupId = trigger.getAttribute('aria-controls')?.trim();
    if (!popupId) continue;
    const popup = doc.getElementById(popupId);
    if (!popup || !popup.isConnected) continue;
    if (
      popup.hasAttribute('hidden') ||
      popup.hasAttribute('data-closed') ||
      popup.hasAttribute('data-ending-style')
    ) {
      continue;
    }
    const group = popup.querySelector<HTMLElement>('[role="group"]') ?? popup;
    if (!hasNativeCheckboxItem(group)) continue;
    if (!seen.has(group)) {
      seen.add(group);
      groups.push(group);
    }
  }

  if (groups.length > 0 || !hasOpenTrigger) {
    return groups;
  }

  const portalGroups = doc.querySelectorAll<HTMLElement>('[data-base-ui-portal] [role="group"]');
  const checkboxGroups: HTMLElement[] = [];
  for (let i = 0; i < portalGroups.length; i += 1) {
    const group = portalGroups[i];
    if (!group || !group.isConnected || !hasNativeCheckboxItem(group)) continue;
    checkboxGroups.push(group);
    const heading = group.querySelector<HTMLElement>('[role="presentation"]')?.textContent?.trim() ?? '';
    if (CUSTOMIZE_HEADING_RE.test(heading) && !seen.has(group)) {
      seen.add(group);
      groups.push(group);
    }
  }

  if (groups.length === 0 && checkboxGroups.length === 1) {
    const single = checkboxGroups[0];
    if (single) groups.push(single);
  }

  return groups;
}

function setCheckboxState(el: HTMLElement, checked: boolean): void {
  const nextAria = checked ? 'true' : 'false';
  if (el.getAttribute('aria-checked') !== nextAria) {
    el.setAttribute('aria-checked', nextAria);
  }
  if (checked) {
    if (!el.hasAttribute('data-checked')) el.setAttribute('data-checked', '');
    if (el.hasAttribute('data-unchecked')) el.removeAttribute('data-unchecked');
  } else {
    if (el.hasAttribute('data-checked')) el.removeAttribute('data-checked');
    if (!el.hasAttribute('data-unchecked')) el.setAttribute('data-unchecked', '');
  }
}

function createCheckSvg(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('viewBox', '0 -960 960 960');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('class', 'shrink-0');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', CHECK_ICON_PATH);
  svg.appendChild(path);
  return svg;
}

function createMenuSeparator(): HTMLDivElement {
  const sep = document.createElement('div');
  sep.setAttribute('role', 'separator');
  sep.className = 'agt-ov-menu-sep h-px bg-border my-1 -mx-1';
  sep.setAttribute(OVERVIEW_MENU_ITEM_ATTR, 'sep');
  sep.setAttribute('data-agt-i18n-ignore', 'true');
  return sep;
}

function createMenuCheckboxItem(
  spec: MenuItemSpec,
  checked: boolean,
  onActivate: () => void
): HTMLDivElement {
  const item = document.createElement('div');
  item.setAttribute('role', 'menuitemcheckbox');
  item.setAttribute('tabindex', '0');
  item.setAttribute(OVERVIEW_MENU_ITEM_ATTR, spec.key);
  item.setAttribute('data-agt-i18n-ignore', 'true');
  item.className =
    'agt-ov-menu-item agy-overlay-item group w-full pr-2 pl-2 text-left text-compact cursor-pointer outline-none no-focus-ring transition-colors select-none flex items-center rounded-md py-1 gap-1.5 justify-between';

  const labelEl = document.createElement('span');
  labelEl.className = 'min-w-0 flex-1 truncate';
  labelEl.textContent = spec.label;

  const checkSlot = document.createElement('span');
  checkSlot.className = 'agt-ov-menu-check ml-4 flex h-3.5 w-3.5 shrink-0 items-center justify-center';
  checkSlot.setAttribute('aria-hidden', 'true');
  checkSlot.appendChild(createCheckSvg());

  item.append(labelEl, checkSlot);
  setCheckboxState(item, checked);

  item.addEventListener('mousemove', () => {
    if (document.hasFocus?.() && document.activeElement !== item) {
      item.focus({ preventScroll: true });
    }
  });
  item.addEventListener('mouseleave', () => {
    if (document.activeElement === item) {
      item.blur();
    }
  });
  item.addEventListener('click', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    onActivate();
  });
  item.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      ev.stopPropagation();
      onActivate();
    }
  });

  return item;
}

/**
 * Injects Task Progress and Session Stats checkboxes into Antigravity's native
 * Overview "Customize Sections" dropdown menu and persists toggles to config.json.
 */
export function mountOverviewMenu(
  config: ThemeConfig,
  opts: MountOverviewMenuOptions
): () => void {
  const isZh = config.i18n.enabled;
  const specs: readonly MenuItemSpec[] = [
    {
      key: 'progress',
      label: isZh ? '任务进度' : 'Task Progress',
      toPatch: (enabled) => ({ overview: { progress: enabled } }),
    },
    {
      key: 'stats',
      label: isZh ? '会话统计' : 'Session Stats',
      toPatch: (enabled) => ({ sidebar: { overviewStats: enabled } }),
    },
  ];

  let disposed = false;
  let isSyncingDom = false;
  let syncRafId: number | null = null;
  let bodyObserver: MutationObserver | null = null;

  const isStale = (): boolean =>
    disposed || (opts.generation !== undefined && globalThis.__AGT_GEN__ !== opts.generation);

  const persistPatch = (patch: ConfigPatch) => {
    if (opts.persistConfigPatch) {
      try {
        void Promise.resolve(opts.persistConfigPatch(patch)).catch(() => {
          // Keep live toggle applied even if persistence fails.
        });
      } catch {
        // Ignore synchronous persistence errors.
      }
      return;
    }
    if (!isDaemonRpcAvailable()) return;
    void callDaemon('config.update', patch).catch(() => {
      // Keep live toggle applied for current session if RPC fails transiently.
    });
  };

  const syncCheckedStates = () => {
    const injected = document.querySelectorAll<HTMLElement>(OVERVIEW_MENU_ITEM_SELECTOR);
    for (let i = 0; i < injected.length; i += 1) {
      const el = injected[i];
      if (!el) continue;
      const key = el.getAttribute(OVERVIEW_MENU_ITEM_ATTR);
      if (key === 'progress' || key === 'stats') {
        setCheckboxState(el, opts.getSectionEnabled(key));
      }
    }
  };

  const handleToggle = (spec: MenuItemSpec) => {
    if (isStale()) return;
    const next = !opts.getSectionEnabled(spec.key);
    opts.onToggleSection(spec.key, next);
    syncCheckedStates();
    persistPatch(spec.toPatch(next));
  };

  const attachToGroup = (group: HTMLElement) => {
    isSyncingDom = true;
    try {
      let sep = group.querySelector<HTMLElement>(`[${OVERVIEW_MENU_ITEM_ATTR}="sep"]`);
      if (!sep) {
        sep = createMenuSeparator();
        group.appendChild(sep);
      } else if (sep.parentElement !== group) {
        group.appendChild(sep);
      }

      for (const spec of specs) {
        let item = group.querySelector<HTMLElement>(`[${OVERVIEW_MENU_ITEM_ATTR}="${spec.key}"]`);
        const checked = opts.getSectionEnabled(spec.key);
        if (!item) {
          item = createMenuCheckboxItem(spec, checked, () => handleToggle(spec));
          group.appendChild(item);
        } else {
          setCheckboxState(item, checked);
        }
      }

      // Keep separator and our two items pinned at the bottom in stable order.
      const tailNodes: HTMLElement[] = [sep];
      for (const spec of specs) {
        const item = group.querySelector<HTMLElement>(`[${OVERVIEW_MENU_ITEM_ATTR}="${spec.key}"]`);
        if (item) tailNodes.push(item);
      }
      const children = Array.from(group.children);
      const startIdx = children.length - tailNodes.length;
      let ordered = startIdx >= 0;
      if (ordered) {
        for (let i = 0; i < tailNodes.length; i += 1) {
          if (children[startIdx + i] !== tailNodes[i]) {
            ordered = false;
            break;
          }
        }
      }
      if (!ordered) {
        for (const node of tailNodes) {
          group.appendChild(node);
        }
      }
    } finally {
      bodyObserver?.takeRecords();
      isSyncingDom = false;
    }
  };

  const syncOpenMenus = () => {
    if (isStale()) return;
    const groups = findCustomizeMenuGroups(document);
    for (const group of groups) {
      attachToGroup(group);
    }
  };

  const scheduleSync = () => {
    if (isStale() || syncRafId !== null) return;
    syncRafId = window.requestAnimationFrame(() => {
      syncRafId = null;
      syncOpenMenus();
    });
  };

  const removeAllInjected = () => {
    const nodes = document.querySelectorAll(OVERVIEW_MENU_ITEM_SELECTOR);
    for (let i = 0; i < nodes.length; i += 1) {
      nodes[i]?.remove();
    }
  };

  const onTriggerClick = (ev: Event) => {
    if (isStale()) return;
    const target = ev.target;
    if (target instanceof Element && target.closest(SELECTORS.overviewCustomizeTrigger)) {
      scheduleSync();
    }
  };

  if (document.body && typeof MutationObserver === 'function') {
    bodyObserver = new MutationObserver((mutations) => {
      if (isStale() || isSyncingDom) return;
      for (let i = 0; i < mutations.length; i += 1) {
        const m = mutations[i];
        if (!m) continue;
        if (
          m.target instanceof Element &&
          m.target.closest('[data-testid="agent-response"], [data-testid="conversation-list-sidebar"]')
        ) {
          continue;
        }
        for (let j = 0; j < m.addedNodes.length; j += 1) {
          const added = m.addedNodes[j];
          if (!(added instanceof HTMLElement)) continue;
          if (added.hasAttribute(OVERVIEW_MENU_ITEM_ATTR)) continue;
          if (
            added.hasAttribute('data-base-ui-portal') ||
            added.getAttribute('role') === 'group' ||
            added.getAttribute('role') === 'menu' ||
            (added.childElementCount > 0 && Boolean(added.querySelector('[role="menuitemcheckbox"]')))
          ) {
            scheduleSync();
            return;
          }
        }
      }
    });
    bodyObserver.observe(document.body, { childList: true, subtree: true });
  }

  document.addEventListener('click', onTriggerClick, true);
  // Synchronously attach on boot so config reload while menu is open causes zero flicker.
  syncOpenMenus();

  return () => {
    if (disposed) return;
    disposed = true;
    if (syncRafId !== null) {
      window.cancelAnimationFrame(syncRafId);
      syncRafId = null;
    }
    if (bodyObserver) {
      bodyObserver.disconnect();
      bodyObserver = null;
    }
    document.removeEventListener('click', onTriggerClick, true);
    if (opts.generation === undefined || globalThis.__AGT_GEN__ === opts.generation) {
      removeAllInjected();
    }
  };
}
