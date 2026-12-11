import {
  BUILTIN_ACTIONS,
  resolveQuickActions,
  type QuickActionEnv,
  type QuickActionGroup,
  type ResolvedQuickAction,
} from '../../../shared/features/actions.ts';
import type { ThemeConfig } from '../../../shared/core/config.ts';
import {
  computeRelativePath,
  detectRendererPlatform,
  FILE_SAVE_MAX_BRIDGE_BYTES,
  resolveActiveMenuEditor,
  type DetectedEditorInfo,
  type FileInspectResult,
  type HostPlatform,
  type KnownEditorId,
  type ResolvedMenuEditor,
} from '../../../shared/features/file-menu.ts';
import { resolveUiLocale, type UiLocale } from '../../../shared/features/i18n.ts';
import {
  findAgentStateManager,
  findCommandsService,
  findComposerBoxForTarget,
  findComposerEditor,
  findDomTarget,
  getActiveConversationId,
  getConversationWorkspaceUris,
  hasComposerDraft,
  isComposerCompacting,
  isComposerRunning,
  readContextFromProvider,
  resolveFileContextTarget,
  SELECTORS,
  type AgentStateManager,
  type AgentStateProvider,
  type CommandsService,
  type FileContextTarget,
} from '../../host/adapter.ts';
import { executeQuickAction } from '../../host/executor.ts';
import { notifyOverlayOpen, registerOverlay } from '../../host/overlay-bus.ts';
import { callDaemon, isDaemonRpcAvailable } from '../../host/rpc.ts';
import { TOOLBAR_BTN_ID, TOOLBAR_CARD_ID } from '../toolbar/render.ts';

export const MENU_ELEMENT_ID = 'agt-menu';
const MENU_TOAST_ID = 'agt-menu-toast';

const NATIVE_PROTECTED_SELECTOR = [
  '.file-viewer-root',
  'nav[aria-label="File path breadcrumbs"]',
  '[data-testid="builtin-browser-pane"]',
  '[contenteditable="true"]',
  'textarea',
  'input',
  '[role="textbox"]',
  '[data-testid="conversation-row-sidebar"]',
  '[data-testid="conversation-list-sidebar"]',
  'a[href]',
  '[data-uri^="file://"]',
  '[data-file-uri]',
  'img',
  'pre',
  'code',
  'video',
  'audio',
].join(', ');

const MENU_ERROR_RESET_MS = 2_200;
const MENU_TOAST_DURATION_MS = 2_000;
const EDITOR_PREWARM_DELAY_MS = 350;

type MenuItemPhase = 'idle' | 'confirm' | 'running' | 'error';
type ActiveMenuMode = 'actions' | 'file';
type FileMenuActionId = 'open' | 'editor' | 'reveal' | 'save-as' | 'copy-abs' | 'copy-rel';

interface MenuItemRuntimeState {
  phase: MenuItemPhase;
  hint?: string;
}

interface FileMenuItemSpec {
  id: FileMenuActionId;
  group: 'open' | 'system' | 'copy';
  iconHtml: string;
  label: string;
  title: string;
  disabled: boolean;
}

interface ElectronNativeFileBridge {
  revealInFilePicker?: (uri: string) => Promise<unknown>;
}

interface SaveFilePickerWindow {
  showSaveFilePicker?: (options?: {
    suggestedName?: string;
  }) => Promise<{
    createWritable: () => Promise<{
      write: (data: Uint8Array) => Promise<void>;
      close: () => Promise<void>;
      abort?: () => Promise<void>;
    }>;
  }>;
}

export interface MountMenuOptions {
  generation?: number;
  onBeforeOpen?: () => void;
}

interface MenuStrings {
  ariaLabel: string;
  fileAriaLabel: string;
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
  fileOpen: string;
  fileToggleFolder: string;
  fileRevealDarwin: string;
  fileRevealWin32: string;
  fileRevealLinux: string;
  fileSaveAs: string;
  fileCopyAbs: string;
  fileCopyRel: string;
  fileOutsideWorkspace: string;
  fileDirectoryUnsupported: string;
  fileNotFoundLocal: string;
  fileDaemonOffline: string;
  fileCustomNotSet: string;
  toastCopiedAbs: string;
  toastCopiedRel: string;
  toastCopyFailed: string;
  toastSaved: string;
  toastSaveBusy: string;
  toastSaveFailed: string;
  toastOpenFailed: string;
  toastRevealFailed: string;
}

const EN_MENU_STRINGS: MenuStrings = {
  ariaLabel: 'Quick menu',
  fileAriaLabel: 'File actions',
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
  fileOpen: 'Open',
  fileToggleFolder: 'Expand / Collapse',
  fileRevealDarwin: 'Reveal in Finder',
  fileRevealWin32: 'Show in File Explorer',
  fileRevealLinux: 'Show in File Manager',
  fileSaveAs: 'Save As…',
  fileCopyAbs: 'Copy Absolute Path',
  fileCopyRel: 'Copy Relative Path',
  fileOutsideWorkspace: 'File is outside the current workspace',
  fileDirectoryUnsupported: 'Folders cannot be saved as a single file',
  fileNotFoundLocal: 'File not found on local disk',
  fileDaemonOffline: 'Helper daemon is disconnected',
  fileCustomNotSet: 'Configure a custom editor command in Settings first',
  toastCopiedAbs: 'Absolute path copied',
  toastCopiedRel: 'Relative path copied',
  toastCopyFailed: 'Failed to copy path',
  toastSaved: 'File saved',
  toastSaveBusy: 'A save dialog is already open',
  toastSaveFailed: 'Save failed',
  toastOpenFailed: 'Failed to open in editor',
  toastRevealFailed: 'Failed to reveal file',
};

const ZH_MENU_STRINGS: MenuStrings = {
  ariaLabel: '快捷菜单',
  fileAriaLabel: '文件操作菜单',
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
  fileOpen: '打开',
  fileToggleFolder: '展开 / 折叠',
  fileRevealDarwin: '在访达中显示',
  fileRevealWin32: '在资源管理器中打开',
  fileRevealLinux: '在文件管理器中显示',
  fileSaveAs: '另存为...',
  fileCopyAbs: '复制绝对路径',
  fileCopyRel: '复制相对路径',
  fileOutsideWorkspace: '该文件不在当前工作区内',
  fileDirectoryUnsupported: '目录不支持另存为单个文件',
  fileNotFoundLocal: '本机磁盘未找到该文件',
  fileDaemonOffline: '助手后台未连接，暂不可用',
  fileCustomNotSet: '请先在设置中填写自定义编辑器命令',
  toastCopiedAbs: '已复制绝对路径',
  toastCopiedRel: '已复制相对路径',
  toastCopyFailed: '复制路径失败',
  toastSaved: '文件已保存',
  toastSaveBusy: '已有保存窗口正在打开',
  toastSaveFailed: '另存为失败',
  toastOpenFailed: '外部编辑器打开失败',
  toastRevealFailed: '打开所在目录失败',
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

const ICON_OPEN =
  '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="2" y="2.5" width="12" height="11" rx="2"/>' +
  '<line x1="6.25" y1="2.5" x2="6.25" y2="13.5"/>' +
  '</svg>';

const ICON_FOLDER =
  '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h2.9c.45 0 .87.2 1.15.55l.65.8c.28.35.7.55 1.15.55H12.5A1.5 1.5 0 0 1 14 6.4v5.1A1.5 1.5 0 0 1 12.5 13h-9A1.5 1.5 0 0 1 2 11.5v-7Z"/>' +
  '</svg>';

const ICON_SAVE =
  '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M8 2.5v7.25"/>' +
  '<path d="M5.25 7.25 8 10l2.75-2.75"/>' +
  '<path d="M2.5 10.75v1.5A1.25 1.25 0 0 0 3.75 13.5h8.5a1.25 1.25 0 0 0 1.25-1.25v-1.5"/>' +
  '</svg>';

const ICON_COPY =
  '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/>' +
  '<path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5"/>' +
  '</svg>';

const ICON_VSCODE =
  '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" aria-hidden="true">' +
  '<path d="M11.75 1.6 14.3 2.85a.65.65 0 0 1 .35.58v9.14a.65.65 0 0 1-.35.58l-2.55 1.25a.65.65 0 0 1-.73-.11L5.95 9.65l-2.6 2a.48.48 0 0 1-.62-.02l-.9-.8a.48.48 0 0 1 0-.72L4.2 8 1.83 5.89a.48.48 0 0 1 0-.72l.9-.8a.48.48 0 0 1 .62-.02l2.6 2 5.07-4.64a.65.65 0 0 1 .73-.11Zm-.45 3.1L7.62 8l3.68 3.3V4.7Z" fill="#23A9F2"/>' +
  '</svg>';

const ICON_VSCODE_INSIDERS =
  '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" aria-hidden="true">' +
  '<path d="M11.75 1.6 14.3 2.85a.65.65 0 0 1 .35.58v9.14a.65.65 0 0 1-.35.58l-2.55 1.25a.65.65 0 0 1-.73-.11L5.95 9.65l-2.6 2a.48.48 0 0 1-.62-.02l-.9-.8a.48.48 0 0 1 0-.72L4.2 8 1.83 5.89a.48.48 0 0 1 0-.72l.9-.8a.48.48 0 0 1 .62-.02l2.6 2 5.07-4.64a.65.65 0 0 1 .73-.11Zm-.45 3.1L7.62 8l3.68 3.3V4.7Z" fill="#22C55E"/>' +
  '</svg>';

const ICON_EDITOR_GENERIC =
  '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M5.5 5 2.5 8l3 3"/>' +
  '<path d="M10.5 5 13.5 8l-3 3"/>' +
  '<path d="M9 3.5 7 12.5"/>' +
  '</svg>';

const ICON_EXTERNAL_APP =
  '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M9.5 2.5h4v4"/>' +
  '<path d="M13.5 2.5 7.5 8.5"/>' +
  '<path d="M12.5 9.25v2.75A1.5 1.5 0 0 1 11 13.5H4A1.5 1.5 0 0 1 2.5 12V5A1.5 1.5 0 0 1 4 3.5h2.75"/>' +
  '</svg>';

function getEditorIconHtml(id: KnownEditorId | 'custom' | 'system'): string {
  if (id === 'vscode') return ICON_VSCODE;
  if (id === 'vscode-insiders') return ICON_VSCODE_INSIDERS;
  if (id === 'system') return ICON_EXTERNAL_APP;
  return ICON_EDITOR_GENERIC;
}

function getRevealLabel(platform: HostPlatform, s: MenuStrings): string {
  if (platform === 'darwin') return s.fileRevealDarwin;
  if (platform === 'win32') return s.fileRevealWin32;
  return s.fileRevealLinux;
}

function fallbackCopyText(text: string): boolean {
  try {
    if (!document.body) return false;
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function copyTextWithFallback(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).then(
      () => true,
      () => fallbackCopyText(text)
    );
  }
  return Promise.resolve(fallbackCopyText(text));
}

function decodeBase64ToBytes(base64: string): Uint8Array {
  const binary = window.atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function isSavePickerFallbackError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return true;
  const name = 'name' in err ? String(err.name) : '';
  if (name === 'AbortError') return false;
  return (
    name === 'NotAllowedError' ||
    name === 'SecurityError' ||
    name === 'NotSupportedError' ||
    name === 'TypeError'
  );
}

/**
 * Checks whether a contextmenu event target should open our custom menu or pass through natively.
 */
export function resolveMenuTriggerZone(
  target: Node | null,
  shiftKey: boolean,
  hasTextSelection: boolean
): 'toolbar' | 'conversation' | 'file' | null {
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

  if (resolveFileContextTarget(el)) {
    return 'file';
  }

  if (el.closest(NATIVE_PROTECTED_SELECTOR)) return null;

  const overlay = el.closest('[role="menu"], [role="listbox"], [role="dialog"]');
  if (overlay && overlay.id !== TOOLBAR_CARD_ID) return null;

  if (el.closest(SELECTORS.conversationView) || el.closest(SELECTORS.composerBox)) {
    return 'conversation';
  }
  return null;
}

/**
 * Mounts the context-aware right-click menu supporting both file links/cards/tree items
 * and general toolbar/conversation quick actions.
 */
export function mountMenu(config: ThemeConfig, opts: MountMenuOptions = {}): () => void {
  const locale = resolveUiLocale(config);
  const strings = getMenuStrings(locale);
  const platform = detectRendererPlatform();

  let disposed = false;
  let isOpen = false;
  let activeMode: ActiveMenuMode = 'actions';
  let activeIndex = -1;
  let openSeq = 0;
  let activeComposerBox: HTMLElement | null = null;
  let activeFileTarget: FileContextTarget | null = null;
  let activeFileRelPath: string | null = null;
  let activeFileInspect: FileInspectResult | null = null;
  let cachedAgentMgr: AgentStateManager | null = null;
  let cachedCommandsService: CommandsService | null = null;
  let resolvedActions: ResolvedQuickAction[] = [];
  let resolvedFileItems: FileMenuItemSpec[] = [];
  let itemStates = new Map<string, MenuItemRuntimeState>();
  let transientTimer: number | null = null;
  let toastTimer: number | null = null;
  let prewarmTimer: number | null = null;
  let ownedMenuEl: HTMLDivElement | null = null;
  let ownedToastEl: HTMLDivElement | null = null;

  let detectedEditors: DetectedEditorInfo[] = [];
  let editorsLoaded = false;
  let editorsLoading: Promise<void> | null = null;
  let saveInFlight = false;
  let savePickerUnsupported = false;

  document.getElementById(MENU_ELEMENT_ID)?.remove();
  document.getElementById(MENU_TOAST_ID)?.remove();

  const isStaleGeneration = (): boolean =>
    opts.generation !== undefined && globalThis.__AGT_GEN__ !== opts.generation;

  const isBusy = (): boolean => {
    if (activeMode === 'file') return false;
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

  const clearToastTimer = () => {
    if (toastTimer !== null) {
      window.clearTimeout(toastTimer);
      toastTimer = null;
    }
  };

  const showToast = (message: string, tone: 'ok' | 'error' = 'ok') => {
    if (disposed || isStaleGeneration() || !document.body) return;
    clearToastTimer();
    let toastEl = ownedToastEl;
    if (!toastEl || !toastEl.isConnected) {
      document.getElementById(MENU_TOAST_ID)?.remove();
      toastEl = document.createElement('div');
      toastEl.id = MENU_TOAST_ID;
      toastEl.className = 'agt-menu-toast';
      toastEl.setAttribute('role', 'status');
      toastEl.setAttribute('aria-live', 'polite');
      toastEl.setAttribute('data-agt-i18n-ignore', 'true');
      document.body.appendChild(toastEl);
      ownedToastEl = toastEl;
    }
    toastEl.textContent = message;
    toastEl.setAttribute('data-tone', tone);
    toastEl.setAttribute('data-open', 'true');
    toastTimer = window.setTimeout(() => {
      toastTimer = null;
      if (ownedToastEl && ownedToastEl.isConnected) {
        ownedToastEl.setAttribute('data-open', 'false');
      }
    }, MENU_TOAST_DURATION_MS);
  };

  const ensureEditorsLoaded = (force = false): Promise<void> => {
    if (!isDaemonRpcAvailable()) return Promise.resolve();
    if (!force && editorsLoaded) return Promise.resolve();
    if (editorsLoading) return editorsLoading;

    editorsLoading = callDaemon('file.listEditors', force ? { force: true } : undefined)
      .then((res) => {
        if (disposed || isStaleGeneration()) return;
        if (res && Array.isArray(res.editors)) {
          detectedEditors = res.editors;
          editorsLoaded = true;
          if (isOpen && activeMode === 'file') {
            const menuEl = document.getElementById(MENU_ELEMENT_ID) as HTMLDivElement | null;
            if (menuEl) {
              rebuildFileItems();
              patchFileMenuContent(menuEl);
            }
          }
        }
      })
      .catch(() => {
        // Ignore transient RPC failures during warm-up.
      })
      .finally(() => {
        editorsLoading = null;
      });

    return editorsLoading;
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
      if (!itemId || btn?.disabled) return;
      if (activeMode === 'file') {
        handleFileItemClick(itemId as FileMenuActionId);
      } else {
        void handleActionItemClick(itemId);
      }
    });
    document.body.appendChild(menuEl);
    ownedMenuEl = menuEl;
    return menuEl;
  };

  const getEnabledButtons = (menuEl: HTMLElement): HTMLButtonElement[] =>
    Array.from(menuEl.querySelectorAll<HTMLButtonElement>('.agt-menu-item:not(:disabled)'));

  const syncActiveHighlight = (menuEl: HTMLElement) => {
    const btns = getEnabledButtons(menuEl);
    for (let i = 0; i < btns.length; i += 1) {
      if (i === activeIndex) {
        btns[i].setAttribute('data-active', 'true');
      } else {
        btns[i].removeAttribute('data-active');
      }
    }
  };

  const renderActionMenuContent = (menuEl: HTMLDivElement) => {
    menuEl.setAttribute('data-mode', 'actions');
    menuEl.setAttribute('aria-label', strings.ariaLabel);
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
      syncActiveHighlight(menuEl);
    }
  };

  const rebuildFileItems = () => {
    const target = activeFileTarget;
    if (!target) {
      resolvedFileItems = [];
      return;
    }

    const rpcReady = isDaemonRpcAvailable();
    const inspected = activeFileInspect;
    const confirmedMissing = Boolean(inspected && inspected.ok && !inspected.exists);
    const isDir = target.isDirectory || Boolean(inspected && inspected.isDirectory);
    const isNonRegular = Boolean(
      inspected && inspected.ok && inspected.exists && !inspected.isFile && !inspected.isDirectory
    );
    const resolvedEditor: ResolvedMenuEditor = resolveActiveMenuEditor(
      config.menu,
      detectedEditors,
      locale
    );

    const editorDisabled =
      !rpcReady || confirmedMissing || (resolvedEditor.mode === 'custom' && !resolvedEditor.installed);
    const editorTitle = !rpcReady
      ? strings.fileDaemonOffline
      : confirmedMissing
        ? strings.fileNotFoundLocal
        : resolvedEditor.mode === 'custom' && !resolvedEditor.installed
          ? strings.fileCustomNotSet
          : target.parsed.absPath;

    const nativeRevealAvailable = Boolean(
      (window as unknown as { electronNative?: ElectronNativeFileBridge }).electronNative
        ?.revealInFilePicker
    );
    const revealDisabled = confirmedMissing || (!nativeRevealAvailable && !rpcReady);
    const revealLabel = getRevealLabel(platform, strings);
    const revealTitle = confirmedMissing
      ? strings.fileNotFoundLocal
      : !nativeRevealAvailable && !rpcReady
        ? strings.fileDaemonOffline
        : target.parsed.absPath;

    const saveDisabled = !rpcReady || confirmedMissing || isDir || isNonRegular;
    const saveTitle = isDir
      ? strings.fileDirectoryUnsupported
      : confirmedMissing
        ? strings.fileNotFoundLocal
        : !rpcReady
          ? strings.fileDaemonOffline
          : target.parsed.fileName;

    const relDisabled = !activeFileRelPath;
    const relTitle = activeFileRelPath ?? strings.fileOutsideWorkspace;

    resolvedFileItems = [
      {
        id: 'open',
        group: 'open',
        iconHtml: ICON_OPEN,
        label: isDir && target.kind === 'file-tree' ? strings.fileToggleFolder : strings.fileOpen,
        title: target.parsed.absPath,
        disabled: !target.openEl.isConnected,
      },
      {
        id: 'editor',
        group: 'open',
        iconHtml: getEditorIconHtml(resolvedEditor.id),
        label: resolvedEditor.label,
        title: editorTitle,
        disabled: editorDisabled,
      },
      {
        id: 'reveal',
        group: 'system',
        iconHtml: ICON_FOLDER,
        label: revealLabel,
        title: revealTitle,
        disabled: revealDisabled,
      },
      {
        id: 'save-as',
        group: 'system',
        iconHtml: ICON_SAVE,
        label: strings.fileSaveAs,
        title: saveTitle,
        disabled: saveDisabled,
      },
      {
        id: 'copy-abs',
        group: 'copy',
        iconHtml: ICON_COPY,
        label: strings.fileCopyAbs,
        title: target.parsed.absPath,
        disabled: false,
      },
      {
        id: 'copy-rel',
        group: 'copy',
        iconHtml: ICON_COPY,
        label: strings.fileCopyRel,
        title: relTitle,
        disabled: relDisabled,
      },
    ];
  };

  const renderFileMenuContent = (menuEl: HTMLDivElement) => {
    menuEl.setAttribute('data-mode', 'file');
    menuEl.setAttribute('aria-label', strings.fileAriaLabel);
    const parts: string[] = [];
    let lastGroup: FileMenuItemSpec['group'] | undefined;

    for (const item of resolvedFileItems) {
      if (parts.length > 0 && lastGroup && item.group !== lastGroup) {
        parts.push('<div class="agt-menu-sep" role="separator"></div>');
      }
      lastGroup = item.group;

      const disabledAttr = item.disabled ? ' disabled' : '';
      parts.push(
        `<button type="button" class="agt-menu-item agt-menu-file-item" role="menuitem" ` +
          `data-agt-menu-item="${escHtml(item.id)}"${disabledAttr} ` +
          `title="${escHtml(item.title)}">` +
          `<span class="agt-menu-icon">${item.iconHtml}</span>` +
          `<span class="agt-menu-label">${escHtml(item.label)}</span>` +
          `</button>`
      );
    }

    menuEl.innerHTML = parts.join('');
    if (activeIndex >= 0) {
      syncActiveHighlight(menuEl);
    }
  };

  /**
   * Patches existing file menu buttons in-place after async editor discovery or file.inspect
   * so pointer hover and active mouse clicks are never swallowed by DOM replacement.
   */
  const patchFileMenuContent = (menuEl: HTMLDivElement) => {
    if (menuEl.getAttribute('data-mode') !== 'file') {
      renderFileMenuContent(menuEl);
      return;
    }
    for (const item of resolvedFileItems) {
      const btn = menuEl.querySelector<HTMLButtonElement>(
        `[data-agt-menu-item="${CSS.escape(item.id)}"]`
      );
      if (!btn) {
        renderFileMenuContent(menuEl);
        return;
      }
      if (btn.disabled !== item.disabled) {
        btn.disabled = item.disabled;
      }
      if (btn.title !== item.title) {
        btn.title = item.title;
      }
      const lblEl = btn.querySelector<HTMLElement>('.agt-menu-label');
      if (lblEl && lblEl.textContent !== item.label) {
        lblEl.textContent = item.label;
      }
      const iconEl = btn.querySelector<HTMLElement>('.agt-menu-icon');
      if (iconEl && iconEl.innerHTML !== item.iconHtml) {
        iconEl.innerHTML = item.iconHtml;
      }
    }
    if (activeIndex >= 0) {
      const btns = getEnabledButtons(menuEl);
      if (activeIndex >= btns.length) activeIndex = btns.length - 1;
      syncActiveHighlight(menuEl);
    }
  };

  const close = () => {
    if (!isOpen) return;
    isOpen = false;
    openSeq += 1;
    activeIndex = -1;
    activeComposerBox = null;
    activeFileTarget = null;
    activeFileRelPath = null;
    activeFileInspect = null;
    clearTransientTimer();
    itemStates.clear();
    const menuEl = document.getElementById(MENU_ELEMENT_ID) as HTMLDivElement | null;
    if (menuEl) {
      menuEl.inert = true;
      menuEl.removeAttribute('role');
      menuEl.setAttribute('aria-hidden', 'true');
      menuEl.setAttribute('data-open', 'false');
    }
  };

  const positionMenu = (menuEl: HTMLDivElement, clientX: number, clientY: number, preferUp: boolean) => {
    menuEl.style.left = '-9999px';
    menuEl.style.top = '-9999px';
    menuEl.inert = false;
    menuEl.setAttribute('role', 'menu');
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

  const runNativeSaveFallback = async (absPath: string, suggestedName: string): Promise<void> => {
    try {
      const res = await callDaemon('file.saveAsNative', {
        path: absPath,
        suggestedName,
      });
      if (disposed || isStaleGeneration()) return;
      if (res.ok) {
        if (!res.cancelled) {
          showToast(strings.toastSaved, 'ok');
        }
      } else if (res.code === 'BUSY') {
        showToast(strings.toastSaveBusy, 'error');
      } else {
        showToast(res.error ? `${strings.toastSaveFailed}：${res.error}` : strings.toastSaveFailed, 'error');
      }
    } catch {
      if (!disposed && !isStaleGeneration()) {
        showToast(strings.toastSaveFailed, 'error');
      }
    }
  };

  const triggerSaveAs = (absPath: string, fileName: string, knownSize: number | null) => {
    if (saveInFlight) {
      showToast(strings.toastSaveBusy, 'error');
      return;
    }
    if (!isDaemonRpcAvailable()) {
      showToast(strings.fileDaemonOffline, 'error');
      return;
    }

    const pickerFn = (window as unknown as SaveFilePickerWindow).showSaveFilePicker;
    const canTryPicker =
      !savePickerUnsupported &&
      typeof pickerFn === 'function' &&
      (knownSize === null || knownSize <= FILE_SAVE_MAX_BRIDGE_BYTES);

    saveInFlight = true;

    if (!canTryPicker) {
      void runNativeSaveFallback(absPath, fileName).finally(() => {
        saveInFlight = false;
      });
      return;
    }

    // Invoke showSaveFilePicker synchronously inside the click gesture before any await.
    let pickerPromise: ReturnType<NonNullable<SaveFilePickerWindow['showSaveFilePicker']>>;
    try {
      pickerPromise = pickerFn.call(window, { suggestedName: fileName });
    } catch (err) {
      if (isSavePickerFallbackError(err)) {
        savePickerUnsupported = true;
        void runNativeSaveFallback(absPath, fileName).finally(() => {
          saveInFlight = false;
        });
      } else {
        saveInFlight = false;
      }
      return;
    }

    void (async () => {
      try {
        const handle = await pickerPromise;
        const readRes = await callDaemon('file.readForSave', { path: absPath });
        if (!readRes.ok || !readRes.base64) {
          if (readRes.code === 'TOO_LARGE') {
            await runNativeSaveFallback(absPath, fileName);
            return;
          }
          showToast(
            readRes.error ? `${strings.toastSaveFailed}：${readRes.error}` : strings.toastSaveFailed,
            'error'
          );
          return;
        }
        const bytes = decodeBase64ToBytes(readRes.base64);
        const writable = await handle.createWritable();
        try {
          await writable.write(bytes);
          await writable.close();
          showToast(strings.toastSaved, 'ok');
        } catch (writeErr) {
          try {
            await writable.abort?.();
          } catch {
            // Ignore abort failure.
          }
          throw writeErr;
        }
      } catch (err) {
        if (err && typeof err === 'object' && 'name' in err && String(err.name) === 'AbortError') {
          return;
        }
        if (isSavePickerFallbackError(err)) {
          savePickerUnsupported = true;
          await runNativeSaveFallback(absPath, fileName);
          return;
        }
        showToast(strings.toastSaveFailed, 'error');
      } finally {
        saveInFlight = false;
      }
    })();
  };

  const handleFileItemClick = (itemId: FileMenuActionId) => {
    if (disposed || isStaleGeneration() || !isOpen) return;
    const target = activeFileTarget;
    if (!target) {
      close();
      return;
    }

    const { parsed, openEl } = target;
    const relPath = activeFileRelPath;
    const inspected = activeFileInspect;

    // Close immediately so external apps / OS save dialogs never lock the menu on screen.
    close();

    if (itemId === 'open') {
      if (openEl.isConnected) {
        try {
          openEl.click();
        } catch {
          showToast(strings.toastOpenFailed, 'error');
        }
      }
      return;
    }

    if (itemId === 'editor') {
      if (!isDaemonRpcAvailable()) {
        showToast(strings.fileDaemonOffline, 'error');
        return;
      }
      void callDaemon('file.openInEditor', {
        path: parsed.absPath,
        line: parsed.line,
        editor: config.menu.editor,
        customCommand: config.menu.customEditorCommand,
      })
        .then((res) => {
          if (disposed || isStaleGeneration()) return;
          if (!res.ok) {
            showToast(res.error ? `${strings.toastOpenFailed}：${res.error}` : strings.toastOpenFailed, 'error');
          }
        })
        .catch(() => {
          if (!disposed && !isStaleGeneration()) {
            showToast(strings.toastOpenFailed, 'error');
          }
        });
      return;
    }

    if (itemId === 'reveal') {
      const revealNative = (
        window as unknown as { electronNative?: ElectronNativeFileBridge }
      ).electronNative?.revealInFilePicker;

      const fallbackDaemonReveal = () => {
        if (!isDaemonRpcAvailable()) {
          showToast(strings.toastRevealFailed, 'error');
          return;
        }
        void callDaemon('file.reveal', { path: parsed.absPath })
          .then((res) => {
            if (!disposed && !isStaleGeneration() && !res.ok) {
              showToast(strings.toastRevealFailed, 'error');
            }
          })
          .catch(() => {
            if (!disposed && !isStaleGeneration()) {
              showToast(strings.toastRevealFailed, 'error');
            }
          });
      };

      if (typeof revealNative === 'function') {
        void Promise.resolve(revealNative(parsed.cleanUri)).catch(() => {
          fallbackDaemonReveal();
        });
      } else {
        fallbackDaemonReveal();
      }
      return;
    }

    if (itemId === 'save-as') {
      const knownSize = inspected && inspected.ok && inspected.isFile ? inspected.size : null;
      triggerSaveAs(parsed.absPath, parsed.fileName, knownSize);
      return;
    }

    if (itemId === 'copy-abs') {
      void copyTextWithFallback(parsed.absPath).then((ok) => {
        showToast(ok ? strings.toastCopiedAbs : strings.toastCopyFailed, ok ? 'ok' : 'error');
      });
      return;
    }

    if (itemId === 'copy-rel' && relPath) {
      void copyTextWithFallback(relPath).then((ok) => {
        showToast(ok ? strings.toastCopiedRel : strings.toastCopyFailed, ok ? 'ok' : 'error');
      });
    }
  };

  const handleActionItemClick = async (itemId: string): Promise<void> => {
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
      renderActionMenuContent(menuEl);
      return;
    }

    const cur = itemStates.get(itemId);
    if (availability.confirmRequired && cur?.phase !== 'confirm') {
      itemStates.set(itemId, { phase: 'confirm' });
      renderActionMenuContent(menuEl);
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
      renderActionMenuContent(menuEl);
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
    renderActionMenuContent(menuEl);
    transientTimer = window.setTimeout(() => {
      transientTimer = null;
      if (!disposed && isOpen) {
        itemStates.delete(itemId);
        renderActionMenuContent(menuEl);
      }
    }, MENU_ERROR_RESET_MS);
  };

  const openFileMenu = (e: MouseEvent, fileTarget: FileContextTarget) => {
    e.preventDefault();
    e.stopPropagation();

    notifyOverlayOpen('menu');
    opts.onBeforeOpen?.();
    clearTransientTimer();
    itemStates.clear();
    openSeq += 1;
    const seq = openSeq;

    activeMode = 'file';
    activeIndex = -1;
    activeComposerBox = null;
    activeFileTarget = fileTarget;
    activeFileInspect = null;

    const workspaceUris = [
      ...fileTarget.workspaceUris,
      ...getConversationWorkspaceUris(fileTarget.targetEl),
    ];
    activeFileRelPath = computeRelativePath(fileTarget.parsed.absPath, workspaceUris);

    rebuildFileItems();
    const menuEl = ensureMenuElement();
    if (!menuEl) return;
    renderFileMenuContent(menuEl);
    positionMenu(menuEl, e.clientX, e.clientY, false);
    isOpen = true;

    if (isDaemonRpcAvailable()) {
      if (!editorsLoaded) {
        void ensureEditorsLoaded(false);
      }
      void callDaemon('file.inspect', { path: fileTarget.parsed.absPath })
        .then((res) => {
          if (disposed || isStaleGeneration() || !isOpen || activeMode !== 'file' || seq !== openSeq) {
            return;
          }
          activeFileInspect = res;
          rebuildFileItems();
          const curEl = document.getElementById(MENU_ELEMENT_ID) as HTMLDivElement | null;
          if (curEl) patchFileMenuContent(curEl);
        })
        .catch(() => {
          // Keep optimistic actions enabled if inspect fails transiently.
        });
    }
  };

  const onContextMenu = (e: MouseEvent) => {
    if (isStaleGeneration()) {
      dispose();
      return;
    }
    if (disposed || !config.menu.enabled) return;

    const hasSel = Boolean(window.getSelection()?.toString().trim().length);
    const targetNode = e.target as Node | null;
    const zone = resolveMenuTriggerZone(targetNode, e.shiftKey, hasSel);
    if (!zone) {
      if (isOpen && !isBusy()) close();
      return;
    }

    if (zone === 'file') {
      if (!config.menu.fileMenu) {
        if (isOpen && !isBusy()) close();
        return;
      }
      const fileTarget = resolveFileContextTarget(targetNode, platform);
      if (!fileTarget) {
        if (isOpen && !isBusy()) close();
        return;
      }
      openFileMenu(e, fileTarget);
      return;
    }

    const composerBox = findComposerBoxForTarget(targetNode);
    const env = buildEnv(composerBox);
    const actions = resolveQuickActions(BUILTIN_ACTIONS, env, 'context-menu');
    if (actions.length === 0) {
      return;
    }

    e.preventDefault();
    e.stopPropagation();

    notifyOverlayOpen('menu');
    opts.onBeforeOpen?.();
    clearTransientTimer();
    itemStates.clear();
    openSeq += 1;
    activeMode = 'actions';
    activeIndex = -1;
    activeComposerBox = composerBox;
    activeFileTarget = null;
    activeFileRelPath = null;
    activeFileInspect = null;
    resolvedActions = actions;

    const menuEl = ensureMenuElement();
    if (!menuEl) return;
    renderActionMenuContent(menuEl);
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
      syncActiveHighlight(menuEl);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      activeIndex = (activeIndex - 1 + btns.length) % btns.length;
      syncActiveHighlight(menuEl);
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

  const onScrollDismiss = (e: Event) => {
    if (isStaleGeneration()) {
      dispose();
      return;
    }
    if (!isOpen || isBusy()) return;
    const menuEl = document.getElementById(MENU_ELEMENT_ID);
    const scrollTarget = e.target;
    if (scrollTarget instanceof Node && menuEl?.contains(scrollTarget)) return;
    // Ignore unrelated background pane scrolls (e.g. streaming terminal/sidebar).
    const anchorEl = activeMode === 'file' ? activeFileTarget?.targetEl : activeComposerBox;
    if (
      anchorEl &&
      scrollTarget instanceof Node &&
      scrollTarget !== document &&
      scrollTarget !== document.documentElement &&
      scrollTarget !== document.body &&
      !scrollTarget.contains(anchorEl)
    ) {
      return;
    }
    close();
  };

  const unsubMenuOverlay = registerOverlay('menu', () => {
    if (isOpen && !isBusy()) close();
  });

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    unsubMenuOverlay();
    isOpen = false;
    openSeq += 1;
    activeComposerBox = null;
    activeFileTarget = null;
    activeFileRelPath = null;
    activeFileInspect = null;
    clearTransientTimer();
    clearToastTimer();
    if (prewarmTimer !== null) {
      window.clearTimeout(prewarmTimer);
      prewarmTimer = null;
    }
    itemStates.clear();
    document.removeEventListener('contextmenu', onContextMenu, true);
    document.removeEventListener('mousedown', onDocMouseDown, true);
    document.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('blur', onDismissEvent);
    window.removeEventListener('resize', onDismissEvent);
    window.removeEventListener('popstate', onDismissEvent);
    window.removeEventListener('scroll', onScrollDismiss, true);
    ownedMenuEl?.remove();
    ownedMenuEl = null;
    ownedToastEl?.remove();
    ownedToastEl = null;
    if (!isStaleGeneration()) {
      document.getElementById(MENU_ELEMENT_ID)?.remove();
      document.getElementById(MENU_TOAST_ID)?.remove();
    }
  };

  try {
    document.addEventListener('contextmenu', onContextMenu, true);
    document.addEventListener('mousedown', onDocMouseDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onDismissEvent);
    window.addEventListener('resize', onDismissEvent);
    window.addEventListener('popstate', onDismissEvent);
    window.addEventListener('scroll', onScrollDismiss, true);

    if (config.menu.enabled && config.menu.fileMenu) {
      prewarmTimer = window.setTimeout(() => {
        prewarmTimer = null;
        if (!disposed && !isStaleGeneration()) {
          void ensureEditorsLoaded(false);
        }
      }, EDITOR_PREWARM_DELAY_MS);
    }
  } catch (err) {
    dispose();
    throw err;
  }

  return dispose;
}
