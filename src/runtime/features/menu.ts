import {
  BUILTIN_ACTIONS,
  resolveQuickActions,
  type QuickActionEnv,
  type QuickActionGroup,
  type ResolvedQuickAction,
} from '../../shared/actions.ts';
import type { ThemeConfig } from '../../shared/config.ts';
import { resolveUiLocale, type UiLocale } from '../../shared/i18n.ts';
import {
  findAgentStateManager,
  findCommandsService,
  findComposerBoxForTarget,
  findComposerEditor,
  findDomTarget,
  getActiveConversationId,
  hasComposerDraft,
  isComposerCompacting,
  isComposerRunning,
  readContextFromProvider,
  SELECTORS,
  type AgentStateManager,
  type AgentStateProvider,
  type CommandsService,
} from '../host/adapter.ts';
import { executeQuickAction } from '../host/executor.ts';
import { TOOLBAR_BTN_ID, TOOLBAR_CARD_ID } from '../toolbar/render.ts';

export const MENU_ELEMENT_ID = 'agt-menu';

const NATIVE_PROTECTED_SELECTOR = [
  '[contenteditable="true"]',
  'textarea',
  'input',
  '[role="textbox"]',
  '[data-testid="conversation-row-sidebar"]',
  '[data-testid="conversation-list-sidebar"]',
  'a[href]',
  'img',
  'pre',
  'code',
  'video',
  'audio',
].join(', ');

const MENU_ERROR_RESET_MS = 2_200;

type MenuItemPhase = 'idle' | 'confirm' | 'running' | 'error';

interface MenuItemRuntimeState {
  phase: MenuItemPhase;
  hint?: string;
}

export interface MountMenuOptions {
  generation?: number;
  onBeforeOpen?: () => void;
}

interface MenuStrings {
  ariaLabel: string;
  confirmFallback: string;
  confirmSub: string;
  confirmTitle: string;
  runningCompact: string;
  runningOpen: string;
  runningPrefill: string;
  runningSend: string;
  errorCompact: string;
  errorOpen: string;
  errorPrefill: string;
  errorSend: string;
  errorFallbackTitle: string;
}

const EN_MENU_STRINGS: MenuStrings = {
  ariaLabel: 'Quick menu',
  confirmFallback: 'Confirm?',
  confirmSub: 'Click again',
  confirmTitle: 'Click again to confirm',
  runningCompact: 'Compacting…',
  runningOpen: 'Opening…',
  runningPrefill: 'Filling…',
  runningSend: 'Sending…',
  errorCompact: 'Compact failed',
  errorOpen: 'Open failed',
  errorPrefill: 'Fill failed',
  errorSend: 'Send failed',
  errorFallbackTitle: 'Action failed',
};

const ZH_MENU_STRINGS: MenuStrings = {
  ariaLabel: '快捷菜单',
  confirmFallback: '确认执行？',
  confirmSub: '再点一次',
  confirmTitle: '再次点击确认执行',
  runningCompact: '压缩中…',
  runningOpen: '打开中…',
  runningPrefill: '填入中…',
  runningSend: '发送中…',
  errorCompact: '压缩失败',
  errorOpen: '打开失败',
  errorPrefill: '填入失败',
  errorSend: '发送失败',
  errorFallbackTitle: '执行失败',
};

function getMenuStrings(locale: UiLocale): MenuStrings {
  return locale === 'zh' ? ZH_MENU_STRINGS : EN_MENU_STRINGS;
}

function escHtml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Checks whether a contextmenu event target should open our custom menu or pass through natively.
 */
export function resolveMenuTriggerZone(
  target: Node | null,
  shiftKey: boolean,
  hasTextSelection: boolean
): 'toolbar' | 'conversation' | null {
  if (shiftKey) return null;
  const el = target instanceof Element ? target : target?.parentElement ?? null;
  if (!el) return null;

  if (el.closest(`#${MENU_ELEMENT_ID}`)) return null;
  if (el.closest(`#${TOOLBAR_BTN_ID}`)) return 'toolbar';
  if (el.closest(`#${TOOLBAR_CARD_ID}`)) {
    if (hasTextSelection) return null;
    return 'toolbar';
  }

  if (hasTextSelection) return null;
  if (el.closest(NATIVE_PROTECTED_SELECTOR)) return null;

  const overlay = el.closest('[role="menu"], [role="listbox"], [role="dialog"]');
  if (overlay && overlay.id !== TOOLBAR_CARD_ID) return null;

  if (el.closest(SELECTORS.conversationView) || el.closest(SELECTORS.composerBox)) {
    return 'conversation';
  }
  return null;
}

/**
 * Mounts the minimalist right-click context menu shared across toolbar and safe conversation areas.
 */
export function mountMenu(config: ThemeConfig, opts: MountMenuOptions = {}): () => void {
  const locale = resolveUiLocale(config);
  const strings = getMenuStrings(locale);
  let disposed = false;
  let isOpen = false;
  let activeIndex = -1;
  let activeComposerBox: HTMLElement | null = null;
  let cachedAgentMgr: AgentStateManager | null = null;
  let cachedCommandsService: CommandsService | null = null;
  let resolvedActions: ResolvedQuickAction[] = [];
  let itemStates = new Map<string, MenuItemRuntimeState>();
  let transientTimer: number | null = null;
  let ownedMenuEl: HTMLDivElement | null = null;

  document.getElementById(MENU_ELEMENT_ID)?.remove();

  const isStaleGeneration = (): boolean =>
    opts.generation !== undefined && globalThis.__AGT_GEN__ !== opts.generation;

  const isBusy = (): boolean => {
    for (const st of itemStates.values()) {
      if (st.phase === 'running') return true;
    }
    return false;
  };

  const clearTransientTimer = () => {
    if (transientTimer !== null) {
      window.clearTimeout(transientTimer);
      transientTimer = null;
    }
  };

  const resolveCommandsService = (): CommandsService | null => {
    if (cachedCommandsService && typeof cachedCommandsService.executeCommand === 'function') {
      return cachedCommandsService;
    }
    const svc = findCommandsService();
    if (svc) cachedCommandsService = svc;
    return svc;
  };

  const resolveAgentProvider = (composerBox: HTMLElement | null): AgentStateProvider | null => {
    const cid = getActiveConversationId(composerBox);
    if (!cid) return null;
    if (!cachedAgentMgr) {
      cachedAgentMgr = findAgentStateManager(composerBox);
    }
    let provider: AgentStateProvider | null = null;
    if (cachedAgentMgr) {
      try {
        provider = cachedAgentMgr.peek(cid) ?? cachedAgentMgr.peek(cid.toLowerCase()) ?? null;
      } catch {
        cachedAgentMgr = null;
      }
    }
    if (!provider) {
      const refreshed = findAgentStateManager(composerBox);
      if (refreshed && refreshed !== cachedAgentMgr) {
        cachedAgentMgr = refreshed;
        try {
          provider = refreshed.peek(cid) ?? refreshed.peek(cid.toLowerCase()) ?? null;
        } catch {
          cachedAgentMgr = null;
        }
      }
    }
    return provider;
  };

  const buildEnv = (composerBox: HTMLElement | null): QuickActionEnv => {
    const editor = findComposerEditor(composerBox);
    const provider = resolveAgentProvider(composerBox);
    return {
      context: provider ? readContextFromProvider(provider, locale) : null,
      locale,
      hasComposer: Boolean(composerBox && composerBox.isConnected),
      hasEditor: Boolean(editor),
      hasDraft: hasComposerDraft(composerBox, editor),
      isRunning: isComposerRunning(composerBox),
      isCompacting: isComposerCompacting(composerBox, provider),
      hasDomTarget: (selectors) => Boolean(findDomTarget(selectors)),
      hasHostCommand: (commandId) => {
        const svc = resolveCommandsService();
        if (!svc) return false;
        return typeof svc.hasHandler === 'function' ? svc.hasHandler(commandId) : true;
      },
    };
  };

  const ensureMenuElement = (): HTMLDivElement | null => {
    if (!document.body) return null;
    if (ownedMenuEl && ownedMenuEl.isConnected) return ownedMenuEl;

    document.getElementById(MENU_ELEMENT_ID)?.remove();
    const menuEl = document.createElement('div');
    menuEl.id = MENU_ELEMENT_ID;
    menuEl.className = 'agt-menu';
    menuEl.setAttribute('data-agt-i18n-ignore', 'true');
    menuEl.setAttribute('role', 'menu');
    menuEl.setAttribute('aria-label', strings.ariaLabel);
    menuEl.setAttribute('aria-hidden', 'true');
    menuEl.setAttribute('data-open', 'false');
    menuEl.inert = true;
    menuEl.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    menuEl.addEventListener('click', (e) => {
      e.stopPropagation();
      const btn = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-agt-menu-item]');
      const itemId = btn?.getAttribute('data-agt-menu-item');
      if (itemId && !btn?.disabled) {
        void handleItemClick(itemId);
      }
    });
    document.body.appendChild(menuEl);
    ownedMenuEl = menuEl;
    return menuEl;
  };

  const getEnabledButtons = (menuEl: HTMLElement): HTMLButtonElement[] =>
    Array.from(menuEl.querySelectorAll<HTMLButtonElement>('.agt-menu-item:not(:disabled)'));

  const renderMenuContent = (menuEl: HTMLDivElement) => {
    const parts: string[] = [];
    let lastGroup: QuickActionGroup | undefined;

    for (const item of resolvedActions) {
      if (parts.length > 0 && item.def.group && lastGroup && item.def.group !== lastGroup) {
        parts.push('<div class="agt-menu-sep" role="separator"></div>');
      }
      lastGroup = item.def.group;

      const rt = itemStates.get(item.def.id);
      const phase: MenuItemPhase = rt?.phase ?? 'idle';
      const busy = phase === 'running';
      const disabled = busy || (phase === 'idle' && !item.state.enabled);

      let label = item.state.label;
      let sub = item.state.subLabel || '';
      let title = item.state.title;

      const isPrefill =
        (item.def.kind.type === 'slash-command' || item.def.kind.type === 'prompt-snippet') &&
        item.def.kind.mode === 'prefill';
      const isOpenAction =
        item.def.kind.type === 'host-command' || item.def.kind.type === 'dom-click';

      if (phase === 'confirm') {
        label = item.state.confirmLabel || strings.confirmFallback;
        sub = strings.confirmSub;
        title = strings.confirmTitle;
      } else if (phase === 'running') {
        label =
          item.def.id === 'compact'
            ? strings.runningCompact
            : isOpenAction
              ? strings.runningOpen
              : isPrefill
                ? strings.runningPrefill
                : strings.runningSend;
        sub = '';
        title = label;
      } else if (phase === 'error') {
        label =
          item.def.id === 'compact'
            ? strings.errorCompact
            : isOpenAction
              ? strings.errorOpen
              : isPrefill
                ? strings.errorPrefill
                : strings.errorSend;
        sub = rt?.hint || '';
        title = rt?.hint || strings.errorFallbackTitle;
      }

      const phaseAttr = phase === 'idle' ? '' : ` data-phase="${phase}"`;
      const disabledAttr = disabled ? ' disabled' : '';
      const subHtml = sub ? `<span class="agt-menu-sub">${escHtml(sub)}</span>` : '';

      parts.push(
        `<button type="button" class="agt-menu-item" role="menuitem" ` +
          `data-agt-menu-item="${escHtml(item.def.id)}"${phaseAttr}${disabledAttr} ` +
          `title="${escHtml(title)}">` +
          `<span class="agt-menu-label">${escHtml(label)}</span>` +
          subHtml +
          `</button>`
      );
    }

    menuEl.innerHTML = parts.join('');
    if (activeIndex >= 0) {
      const btns = getEnabledButtons(menuEl);
      if (btns[activeIndex]) {
        btns[activeIndex].setAttribute('data-active', 'true');
      }
    }
  };

  const close = () => {
    if (!isOpen) return;
    isOpen = false;
    activeIndex = -1;
    activeComposerBox = null;
    clearTransientTimer();
    itemStates.clear();
    const menuEl = document.getElementById(MENU_ELEMENT_ID) as HTMLDivElement | null;
    if (menuEl) {
      menuEl.inert = true;
      menuEl.setAttribute('aria-hidden', 'true');
      menuEl.setAttribute('data-open', 'false');
    }
  };

  const positionMenu = (menuEl: HTMLDivElement, clientX: number, clientY: number, preferUp: boolean) => {
    menuEl.style.left = '-9999px';
    menuEl.style.top = '-9999px';
    menuEl.inert = false;
    menuEl.setAttribute('aria-hidden', 'false');
    menuEl.setAttribute('data-open', 'true');

    const rect = menuEl.getBoundingClientRect();
    const pad = 10;

    let left = clientX;
    if (left + rect.width > window.innerWidth - pad) {
      left = Math.max(pad, clientX - rect.width);
    }
    left = Math.max(pad, Math.min(left, window.innerWidth - rect.width - pad));

    let top = preferUp ? clientY - rect.height - 6 : clientY;
    let dir: 'up' | 'down' = preferUp ? 'up' : 'down';
    if (!preferUp && top + rect.height > window.innerHeight - pad) {
      top = clientY - rect.height;
      dir = 'up';
    }
    if (preferUp && top < pad) {
      top = clientY + 6;
      dir = 'down';
    }
    top = Math.max(pad, Math.min(top, window.innerHeight - rect.height - pad));

    menuEl.setAttribute('data-dir', dir);
    menuEl.style.left = `${Math.round(left)}px`;
    menuEl.style.top = `${Math.round(top)}px`;
  };

  const handleItemClick = async (itemId: string): Promise<void> => {
    if (disposed || isStaleGeneration() || !isOpen || isBusy()) return;
    const menuEl = document.getElementById(MENU_ELEMENT_ID) as HTMLDivElement | null;
    if (!menuEl) return;

    const found = resolvedActions.find((a) => a.def.id === itemId);
    if (!found) return;
    const { def } = found;

    const env = buildEnv(activeComposerBox);
    if (!def.isSupported(env)) {
      close();
      return;
    }
    const availability = def.evaluate(env, 'context-menu');
    if (!availability.visible || !availability.enabled) {
      resolvedActions = resolveQuickActions(BUILTIN_ACTIONS, env, 'context-menu');
      renderMenuContent(menuEl);
      return;
    }

    const cur = itemStates.get(itemId);
    if (availability.confirmRequired && cur?.phase !== 'confirm') {
      itemStates.set(itemId, { phase: 'confirm' });
      renderMenuContent(menuEl);
      return;
    }

    const isPrefill =
      (def.kind.type === 'slash-command' || def.kind.type === 'prompt-snippet') &&
      def.kind.mode === 'prefill';

    clearTransientTimer();
    itemStates.set(itemId, { phase: 'running' });
    const clickedBtn = menuEl.querySelector<HTMLButtonElement>(
      `[data-agt-menu-item="${CSS.escape(itemId)}"]`
    );
    if (clickedBtn) {
      const runningLabel =
        itemId === 'compact'
          ? strings.runningCompact
          : def.kind.type === 'host-command' || def.kind.type === 'dom-click'
            ? strings.runningOpen
            : isPrefill
              ? strings.runningPrefill
              : strings.runningSend;
      clickedBtn.disabled = true;
      clickedBtn.setAttribute('data-phase', 'running');
      clickedBtn.title = runningLabel;
      const lblEl = clickedBtn.querySelector<HTMLElement>('.agt-menu-label');
      if (lblEl) lblEl.textContent = runningLabel;
      clickedBtn.querySelector('.agt-menu-sub')?.remove();
    } else {
      renderMenuContent(menuEl);
    }

    const targetBox = activeComposerBox;
    let result: { ok: boolean; reason?: string };
    try {
      result = await executeQuickAction(def, {
        composerBox: targetBox,
        getCommandsService: resolveCommandsService,
        locale,
      });
    } catch (err) {
      result = { ok: false, reason: err instanceof Error ? err.message : String(err) };
    }
    if (disposed || !isOpen) {
      itemStates.delete(itemId);
      return;
    }

    if (result.ok) {
      close();
      if (isPrefill || def.closeOnRun) {
        findComposerEditor(targetBox)?.focus({ preventScroll: true });
      }
      return;
    }

    itemStates.set(itemId, { phase: 'error', hint: result.reason });
    renderMenuContent(menuEl);
    transientTimer = window.setTimeout(() => {
      transientTimer = null;
      if (!disposed && isOpen) {
        itemStates.delete(itemId);
        renderMenuContent(menuEl);
      }
    }, MENU_ERROR_RESET_MS);
  };

  const onContextMenu = (e: MouseEvent) => {
    if (isStaleGeneration()) {
      dispose();
      return;
    }
    if (disposed || !config.menu.enabled) return;

    const hasSel = Boolean(window.getSelection()?.toString().trim().length);
    const zone = resolveMenuTriggerZone(e.target as Node | null, e.shiftKey, hasSel);
    if (!zone) {
      if (isOpen && !isBusy()) close();
      return;
    }

    const composerBox = findComposerBoxForTarget(e.target as Node | null);
    const env = buildEnv(composerBox);
    const actions = resolveQuickActions(BUILTIN_ACTIONS, env, 'context-menu');
    if (actions.length === 0) {
      return;
    }

    e.preventDefault();
    e.stopPropagation();

    opts.onBeforeOpen?.();
    clearTransientTimer();
    itemStates.clear();
    activeIndex = -1;
    activeComposerBox = composerBox;
    resolvedActions = actions;

    const menuEl = ensureMenuElement();
    if (!menuEl) return;
    renderMenuContent(menuEl);
    positionMenu(menuEl, e.clientX, e.clientY, zone === 'toolbar');
    isOpen = true;
  };

  const onDocMouseDown = (e: MouseEvent) => {
    if (isStaleGeneration()) {
      dispose();
      return;
    }
    if (!isOpen || isBusy()) return;
    const menuEl = document.getElementById(MENU_ELEMENT_ID);
    const target = e.target as Node | null;
    if (target && menuEl?.contains(target)) return;
    close();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (isStaleGeneration()) {
      dispose();
      return;
    }
    if (!isOpen) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (isBusy()) return;
    const menuEl = document.getElementById(MENU_ELEMENT_ID) as HTMLDivElement | null;
    if (!menuEl) return;
    const btns = getEnabledButtons(menuEl);
    if (btns.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      activeIndex = (activeIndex + 1) % btns.length;
      renderMenuContent(menuEl);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeIndex = (activeIndex - 1 + btns.length) % btns.length;
      renderMenuContent(menuEl);
    } else if ((e.key === 'Enter' || e.key === ' ') && activeIndex >= 0 && btns[activeIndex]) {
      e.preventDefault();
      btns[activeIndex].click();
    }
  };

  const onDismissEvent = () => {
    if (isStaleGeneration()) {
      dispose();
      return;
    }
    if (isOpen && !isBusy()) close();
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    isOpen = false;
    clearTransientTimer();
    itemStates.clear();
    document.removeEventListener('contextmenu', onContextMenu, true);
    document.removeEventListener('mousedown', onDocMouseDown, true);
    document.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('blur', onDismissEvent);
    window.removeEventListener('resize', onDismissEvent);
    window.removeEventListener('popstate', onDismissEvent);
    window.removeEventListener('scroll', onDismissEvent, true);
    ownedMenuEl?.remove();
    ownedMenuEl = null;
    if (!isStaleGeneration()) {
      document.getElementById(MENU_ELEMENT_ID)?.remove();
    }
  };

  try {
    document.addEventListener('contextmenu', onContextMenu, true);
    document.addEventListener('mousedown', onDocMouseDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onDismissEvent);
    window.addEventListener('resize', onDismissEvent);
    window.addEventListener('popstate', onDismissEvent);
    window.addEventListener('scroll', onDismissEvent, true);
  } catch (err) {
    dispose();
    throw err;
  }

  return dispose;
}
