import type { ThemeConfig, ThemeMode } from '../../shared/config.ts';
import type { ConfigPatch, RpcUpdateCheckSummary } from '../../shared/rpc.ts';
import {
  getSettingsStrings,
  resolveSettingsLocale,
  validateCdpDraft,
  type SettingsStrings,
} from '../../shared/settings.ts';
import { callDaemon, isDaemonRpcAvailable } from '../host/rpc.ts';

export const SETTINGS_NAV_ID = 'agt-settings-nav';
export const SETTINGS_NAV_BTN_ID = 'agt-settings-nav-btn';
export const SETTINGS_PANE_ID = 'agt-settings-pane';

interface PersistedSettingsUiState {
  active: boolean;
  scrollTop: number;
  advancedOpen: boolean;
}

declare global {
  var __AGT_SETTINGS_UI_STATE__: PersistedSettingsUiState | undefined;
}

export interface MountSettingsOptions {
  generation?: number;
}

type UpdateBusyPhase = 'idle' | 'checking' | 'applying' | 'rollingBack';

interface SettingsRuntimeState {
  config: ThemeConfig;
  version: string | null;
  backupVersion: string | null;
  metaLoadState: 'idle' | 'loading' | 'loaded' | 'failed';
  saving: boolean;
  saveIndicator: 'idle' | 'saving' | 'saved';
  errorBanner: string;
  updatePhase: UpdateBusyPhase;
  updateCheck: RpcUpdateCheckSummary | null;
  updateStatusText: string;
  updateStatusTone: 'neutral' | 'ok' | 'warn' | 'error';
  advancedOpen: boolean;
  cdpPortDraft: string;
  cdpPathDraft: string;
}

function escHtml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function findRightColumnHost(sidebar: HTMLElement): HTMLElement | null {
  for (let cur: HTMLElement | null = sidebar, depth = 0; cur && depth < 6; cur = cur.parentElement, depth += 1) {
    const parent = cur.parentElement;
    if (!parent) break;
    const siblings = Array.from(parent.children) as HTMLElement[];
    if (siblings.length >= 2) {
      const candidate = siblings.find(
        (el) => el !== cur && el.tagName === 'DIV' && el.getBoundingClientRect().width > 240
      );
      if (candidate) return candidate;
      const fallbackDiv = siblings.find((el) => el !== cur && el.tagName === 'DIV');
      if (fallbackDiv) return fallbackDiv;
    }
  }
  return null;
}

function findSidebarSpacer(scrollArea: Element | null): HTMLElement | null {
  if (!scrollArea) return null;
  for (const child of Array.from(scrollArea.children)) {
    if (String(child.className || '').split(/\s+/).includes('flex-1')) {
      return child as HTMLElement;
    }
  }
  return null;
}

function isSettingsSearchActive(sidebar: HTMLElement): boolean {
  const results = sidebar.querySelector<HTMLElement>('[data-testid="settings-search-results"]');
  if (results && !results.hidden) return true;
  if (sidebar.querySelector('[data-testid="settings-search-empty"]')) return true;
  const input = sidebar.querySelector<HTMLInputElement>('[data-testid="settings-search-input"]');
  return Boolean(input && input.value.trim().length > 0);
}

function renderSwitchHtml(id: string, labelId: string, checked: boolean, disabled: boolean): string {
  return (
    `<button type="button" role="switch" class="agt-s-switch" data-agt-toggle="${escHtml(id)}" ` +
    `aria-checked="${checked ? 'true' : 'false'}" aria-labelledby="${escHtml(labelId)}"${
      disabled ? ' disabled' : ''
    }><span class="agt-s-switch-knob"></span></button>`
  );
}

function renderSwitchRowHtml(opts: {
  key: string;
  label: string;
  desc: string;
  checked: boolean;
  disabled: boolean;
  indent?: boolean;
}): string {
  const labelId = `agt-s-lbl-${opts.key.replace(/[^a-z0-9_-]/gi, '-')}`;
  return (
    `<div class="agt-s-row"${opts.indent ? ' data-indent="true"' : ''}${
      opts.disabled ? ' data-disabled="true"' : ''
    }>` +
    `<div class="agt-s-row-info">` +
    `<span class="agt-s-row-label" id="${labelId}">${escHtml(opts.label)}</span>` +
    `<span class="agt-s-row-desc">${escHtml(opts.desc)}</span>` +
    `</div>` +
    `<div class="agt-s-row-control">${renderSwitchHtml(opts.key, labelId, opts.checked, opts.disabled)}</div>` +
    `</div>`
  );
}

/**
 * Mounts the embedded plugin settings category and panel inside Antigravity's native Settings modal.
 */
export function mountSettings(initialConfig: ThemeConfig, opts: MountSettingsOptions = {}): () => void {
  const persisted = globalThis.__AGT_SETTINGS_UI_STATE__;
  const state: SettingsRuntimeState = {
    config: structuredClone(initialConfig),
    version: null,
    backupVersion: null,
    metaLoadState: 'idle',
    saving: false,
    saveIndicator: 'idle',
    errorBanner: '',
    updatePhase: 'idle',
    updateCheck: null,
    updateStatusText: '',
    updateStatusTone: 'neutral',
    advancedOpen: Boolean(persisted?.advancedOpen),
    cdpPortDraft: String(initialConfig.cdp.fallbackPort),
    cdpPathDraft: initialConfig.cdp.portFile,
  };

  let disposed = false;
  let isActive = false;
  let currentSidebar: HTMLElement | null = null;
  let currentRightCol: HTMLElement | null = null;
  let currentSearchInput: HTMLInputElement | null = null;
  let navEl: HTMLDivElement | null = null;
  let paneEl: HTMLDivElement | null = null;
  let bodyObserver: MutationObserver | null = null;
  let sidebarObserver: MutationObserver | null = null;
  let searchResultsObserver: MutationObserver | null = null;
  let sidebarClickHandler: ((e: MouseEvent) => void) | null = null;
  let searchInputHandler: (() => void) | null = null;
  let syncTimer: ReturnType<typeof setTimeout> | null = null;
  let syncRafId: number | null = null;
  let savedPillTimer: ReturnType<typeof setTimeout> | null = null;

  const isStale = (): boolean =>
    disposed || (opts.generation !== undefined && globalThis.__AGT_GEN__ !== opts.generation);

  const getStrings = (): SettingsStrings => getSettingsStrings(resolveSettingsLocale(state.config));

  const persistUiState = () => {
    globalThis.__AGT_SETTINGS_UI_STATE__ = {
      active: isActive && Boolean(currentSidebar?.isConnected),
      scrollTop: paneEl ? paneEl.scrollTop : 0,
      advancedOpen: state.advancedOpen,
    };
  };

  const clearSavedPillTimer = () => {
    if (savedPillTimer !== null) {
      clearTimeout(savedPillTimer);
      savedPillTimer = null;
    }
  };

  const renderNav = () => {
    if (!navEl) return;
    const s = getStrings();
    const heading = navEl.querySelector<HTMLElement>('.agt-s-nav-heading');
    const btn = navEl.querySelector<HTMLButtonElement>(`#${SETTINGS_NAV_BTN_ID}`);
    if (heading && heading.textContent !== s.navGroupTitle) {
      heading.textContent = s.navGroupTitle;
    }
    if (btn) {
      if (btn.textContent !== s.navItemLabel) btn.textContent = s.navItemLabel;
      btn.setAttribute('data-active', isActive ? 'true' : 'false');
    }
  };

  const renderPane = () => {
    if (!paneEl) return;
    const scrollBefore = paneEl.scrollTop;
    const s = getStrings();
    const cfg = state.config;
    const rpcOk = isDaemonRpcAvailable();
    const controlsDisabled = !rpcOk || state.saving;
    const themeModeDisabled = controlsDisabled || !cfg.theme.enabled;
    const toolbarSubDisabled = controlsDisabled || !cfg.toolbar.enabled;
    const otherPoolsDisabled = toolbarSubDisabled || !cfg.toolbar.quota;
    const updateBusy = state.updatePhase !== 'idle';

    const cdpValidation = validateCdpDraft(state.cdpPortDraft, state.cdpPathDraft, cfg.cdp);
    const cdpCanSave = !controlsDisabled && cdpValidation.ok && cdpValidation.dirty;

    const modeButtons = (['auto', 'light', 'dark'] as const)
      .map((mode) => {
        const selected = cfg.theme.mode === mode;
        return (
          `<button type="button" role="radio" class="agt-s-seg-btn" data-agt-theme-mode="${mode}" ` +
          `aria-checked="${selected ? 'true' : 'false'}"${themeModeDisabled ? ' disabled' : ''}>` +
          `${escHtml(s.themeModes[mode])}</button>`
        );
      })
      .join('');

    const versionDisplay = state.version ? `v${state.version}` : s.versionUnknown;
    const backupDisplay = state.backupVersion
      ? `${s.backupPrefix}: v${state.backupVersion}`
      : s.noBackup;
    const showApplyBtn = Boolean(
      state.updateCheck?.ok && (state.updateCheck.updateAvailable || state.updateCheck.hashChanged)
    );

    const checkBtnLabel =
      state.updatePhase === 'checking' ? s.checkingUpdateBtn : s.checkUpdateBtn;
    const applyBtnLabel =
      state.updatePhase === 'applying' ? s.applyingUpdateBtn : s.applyUpdateBtn;
    const rollbackBtnLabel =
      state.updatePhase === 'rollingBack' ? s.rollingBackBtn : s.rollbackBtn;

    const savePillText =
      state.saveIndicator === 'saving'
        ? s.savingHint
        : state.saveIndicator === 'saved'
          ? s.savedHint
          : '';

    paneEl.innerHTML =
      `<div class="agt-s-container">` +
      `<div class="agt-s-header">` +
      `<div class="agt-s-header-row">` +
      `<h2 class="agt-s-title">${escHtml(s.pageTitle)}</h2>` +
      `<span class="agt-s-save-pill" data-state="${state.saveIndicator}">${escHtml(savePillText)}</span>` +
      `</div>` +
      `<p class="agt-s-subtitle">${escHtml(s.pageSubtitle)}</p>` +
      `</div>` +
      (!rpcOk ? `<div class="agt-s-banner">${escHtml(s.rpcUnavailableBanner)}</div>` : '') +
      (state.errorBanner
        ? `<div class="agt-s-banner" data-tone="error">${escHtml(state.errorBanner)}</div>`
        : '') +
      // Section 1: Appearance & Language
      `<section class="agt-s-section">` +
      `<h3 class="agt-s-section-title">${escHtml(s.secAppearance)}</h3>` +
      `<div class="agt-s-card">` +
      renderSwitchRowHtml({
        key: 'theme.enabled',
        label: s.themeEnabledLabel,
        desc: s.themeEnabledDesc,
        checked: cfg.theme.enabled,
        disabled: controlsDisabled,
      }) +
      `<div class="agt-s-row"${themeModeDisabled ? ' data-disabled="true"' : ''}>` +
      `<div class="agt-s-row-info">` +
      `<span class="agt-s-row-label" id="agt-s-lbl-theme-mode">${escHtml(s.themeModeLabel)}</span>` +
      `<span class="agt-s-row-desc">${escHtml(s.themeModeDesc)}</span>` +
      `</div>` +
      `<div class="agt-s-row-control"><div class="agt-s-seg" role="radiogroup" aria-labelledby="agt-s-lbl-theme-mode">${modeButtons}</div></div>` +
      `</div>` +
      renderSwitchRowHtml({
        key: 'i18n.enabled',
        label: s.i18nEnabledLabel,
        desc: s.i18nEnabledDesc,
        checked: cfg.i18n.enabled,
        disabled: controlsDisabled,
      }) +
      `</div>` +
      `</section>` +
      // Section 2: Toolbar & Menu
      `<section class="agt-s-section">` +
      `<h3 class="agt-s-section-title">${escHtml(s.secToolbarMenu)}</h3>` +
      `<div class="agt-s-card">` +
      renderSwitchRowHtml({
        key: 'toolbar.enabled',
        label: s.toolbarEnabledLabel,
        desc: s.toolbarEnabledDesc,
        checked: cfg.toolbar.enabled,
        disabled: controlsDisabled,
      }) +
      renderSwitchRowHtml({
        key: 'toolbar.context',
        label: s.toolbarContextLabel,
        desc: s.toolbarContextDesc,
        checked: cfg.toolbar.context,
        disabled: toolbarSubDisabled,
        indent: true,
      }) +
      renderSwitchRowHtml({
        key: 'toolbar.quota',
        label: s.toolbarQuotaLabel,
        desc: s.toolbarQuotaDesc,
        checked: cfg.toolbar.quota,
        disabled: toolbarSubDisabled,
        indent: true,
      }) +
      renderSwitchRowHtml({
        key: 'toolbar.showOtherPools',
        label: s.toolbarOtherPoolsLabel,
        desc: s.toolbarOtherPoolsDesc,
        checked: cfg.toolbar.showOtherPools,
        disabled: otherPoolsDisabled,
        indent: true,
      }) +
      renderSwitchRowHtml({
        key: 'toolbar.actions',
        label: s.toolbarActionsLabel,
        desc: s.toolbarActionsDesc,
        checked: cfg.toolbar.actions,
        disabled: toolbarSubDisabled,
        indent: true,
      }) +
      renderSwitchRowHtml({
        key: 'menu.enabled',
        label: s.menuEnabledLabel,
        desc: s.menuEnabledDesc,
        checked: cfg.menu.enabled,
        disabled: controlsDisabled,
      }) +
      renderSwitchRowHtml({
        key: 'sidebar.enabled',
        label: s.sidebarEnabledLabel,
        desc: s.sidebarEnabledDesc,
        checked: cfg.sidebar.enabled,
        disabled: controlsDisabled,
      }) +
      `</div>` +
      `</section>` +
      // Section 3: Version & Updates
      `<section class="agt-s-section">` +
      `<h3 class="agt-s-section-title">${escHtml(s.secUpdates)}</h3>` +
      `<div class="agt-s-card">` +
      `<div class="agt-s-row">` +
      `<div class="agt-s-row-info">` +
      `<span class="agt-s-row-label">${escHtml(s.versionLabel)}</span>` +
      `<span class="agt-s-row-desc">${escHtml(backupDisplay)}</span>` +
      `</div>` +
      `<div class="agt-s-row-control">` +
      `<span class="agt-s-badge">${escHtml(versionDisplay)}</span>` +
      `<button type="button" class="agt-s-btn" data-agt-cmd="update.check"${
        !rpcOk || updateBusy ? ' disabled' : ''
      }>${escHtml(checkBtnLabel)}</button>` +
      (showApplyBtn
        ? `<button type="button" class="agt-s-btn" data-variant="primary" data-agt-cmd="update.apply"${
            !rpcOk || updateBusy ? ' disabled' : ''
          }>${escHtml(applyBtnLabel)}</button>`
        : '') +
      (state.backupVersion
        ? `<button type="button" class="agt-s-btn" data-agt-cmd="update.rollback"${
            !rpcOk || updateBusy ? ' disabled' : ''
          }>${escHtml(rollbackBtnLabel)}</button>`
        : '') +
      `</div>` +
      `</div>` +
      (state.updateStatusText
        ? `<div class="agt-s-status" data-tone="${state.updateStatusTone}">${escHtml(
            state.updateStatusText
          )}</div>`
        : '') +
      `</div>` +
      `</section>` +
      // Collapsible Advanced CDP Section
      `<div class="agt-s-advanced-wrap">` +
      `<button type="button" class="agt-s-advanced-btn" data-agt-cmd="toggle-advanced" aria-expanded="${
        state.advancedOpen ? 'true' : 'false'
      }">` +
      `<span>${escHtml(s.advancedToggleLabel)}</span>` +
      `<svg class="agt-s-chevron" viewBox="0 0 16 16" fill="none" aria-hidden="true">` +
      `<path d="M6 4l4 4-4 4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>` +
      `</svg>` +
      `</button>` +
      (state.advancedOpen
        ? `<div class="agt-s-card">` +
          renderSwitchRowHtml({
            key: 'cdp.autoRelaunch',
            label: s.cdpAutoRelaunchLabel,
            desc: s.cdpAutoRelaunchDesc,
            checked: cfg.cdp.autoRelaunch,
            disabled: controlsDisabled,
          }) +
          `<div class="agt-s-row"${controlsDisabled ? ' data-disabled="true"' : ''}>` +
          `<div class="agt-s-row-info">` +
          `<label class="agt-s-row-label" for="agt-s-cdp-port">${escHtml(s.cdpFallbackPortLabel)}</label>` +
          `<span class="agt-s-row-desc">${escHtml(s.cdpFallbackPortDesc)}</span>` +
          `</div>` +
          `<div class="agt-s-row-control">` +
          `<input id="agt-s-cdp-port" class="agt-s-input agt-s-input-port" type="text" inputmode="numeric" value="${escHtml(
            state.cdpPortDraft
          )}"${controlsDisabled ? ' disabled' : ''} />` +
          `</div>` +
          `</div>` +
          `<div class="agt-s-row"${controlsDisabled ? ' data-disabled="true"' : ''}>` +
          `<div class="agt-s-row-info">` +
          `<label class="agt-s-row-label" for="agt-s-cdp-path">${escHtml(s.cdpPortFileLabel)}</label>` +
          `<span class="agt-s-row-desc">${escHtml(s.cdpPortFileDesc)}</span>` +
          `</div>` +
          `<div class="agt-s-row-control">` +
          `<input id="agt-s-cdp-path" class="agt-s-input agt-s-input-path" type="text" placeholder="${escHtml(
            s.cdpPortFilePlaceholder
          )}" value="${escHtml(state.cdpPathDraft)}"${controlsDisabled ? ' disabled' : ''} />` +
          `</div>` +
          `</div>` +
          `<div class="agt-s-cdp-footer">` +
          `<span class="agt-s-field-err">${
            !cdpValidation.ok ? escHtml(s.invalidPortError) : ''
          }</span>` +
          `<button type="button" class="agt-s-btn" data-variant="primary" data-agt-cmd="save-cdp"${
            cdpCanSave ? '' : ' disabled'
          }>${escHtml(s.saveCdpBtn)}</button>` +
          `</div>` +
          `</div>`
        : '') +
      `</div>` +
      `</div>`;

    paneEl.scrollTop = scrollBefore;
  };

  const applyActiveVisualState = (active: boolean) => {
    isActive = active;
    if (currentRightCol) {
      if (active) currentRightCol.setAttribute('data-agt-settings-active', 'true');
      else currentRightCol.removeAttribute('data-agt-settings-active');
    }
    if (currentSidebar) {
      if (active) currentSidebar.setAttribute('data-agt-settings-nav-active', 'true');
      else currentSidebar.removeAttribute('data-agt-settings-nav-active');
    }
    if (paneEl) {
      paneEl.setAttribute('data-visible', active ? 'true' : 'false');
    }
    renderNav();
    persistUiState();
  };

  const loadRemoteMetadata = async (allowRetry = false) => {
    if (!isDaemonRpcAvailable()) return;
    if (state.metaLoadState === 'loading' || state.metaLoadState === 'loaded') return;
    if (state.metaLoadState === 'failed' && !allowRetry) return;
    state.metaLoadState = 'loading';
    try {
      const res = await callDaemon('config.get');
      if (isStale()) return;
      state.metaLoadState = 'loaded';
      state.config = res.config;
      state.version = res.version;
      state.backupVersion = res.backupVersion;
      state.cdpPortDraft = String(res.config.cdp.fallbackPort);
      state.cdpPathDraft = res.config.cdp.portFile;
      renderNav();
      renderPane();
    } catch {
      if (!isStale()) {
        // Stay in 'failed' state so we never auto-loop requests; only explicit user click retries.
        state.metaLoadState = 'failed';
      }
    }
  };

  const updateSavePillOnly = () => {
    const pill = paneEl?.querySelector<HTMLElement>('.agt-s-save-pill');
    if (!pill) return;
    const s = getStrings();
    pill.setAttribute('data-state', state.saveIndicator);
    pill.textContent =
      state.saveIndicator === 'saving'
        ? s.savingHint
        : state.saveIndicator === 'saved'
          ? s.savedHint
          : '';
  };

  const submitConfigPatch = async (patch: ConfigPatch) => {
    if (state.saving || !isDaemonRpcAvailable()) return;
    const prevConfig = structuredClone(state.config);
    state.saving = true;
    state.saveIndicator = 'saving';
    state.errorBanner = '';
    clearSavedPillTimer();
    persistUiState();
    renderPane();

    try {
      const res = await callDaemon('config.update', patch);
      if (isStale()) return;
      state.config = res.config;
      state.cdpPortDraft = String(res.config.cdp.fallbackPort);
      state.cdpPathDraft = res.config.cdp.portFile;
      state.saving = false;
      state.saveIndicator = 'saved';
      renderNav();
      renderPane();
      savedPillTimer = setTimeout(() => {
        savedPillTimer = null;
        if (isStale()) return;
        state.saveIndicator = 'idle';
        updateSavePillOnly();
      }, 1500);
    } catch (err) {
      if (isStale()) return;
      state.config = prevConfig;
      state.saving = false;
      state.saveIndicator = 'idle';
      state.errorBanner = err instanceof Error ? err.message : String(err);
      renderPane();
    }
  };

  const handleToggleKey = (key: string) => {
    const cfg = state.config;
    switch (key) {
      case 'theme.enabled':
        cfg.theme.enabled = !cfg.theme.enabled;
        void submitConfigPatch({ theme: { enabled: cfg.theme.enabled } });
        return;
      case 'i18n.enabled':
        cfg.i18n.enabled = !cfg.i18n.enabled;
        void submitConfigPatch({ i18n: { enabled: cfg.i18n.enabled } });
        return;
      case 'toolbar.enabled':
        cfg.toolbar.enabled = !cfg.toolbar.enabled;
        void submitConfigPatch({ toolbar: { enabled: cfg.toolbar.enabled } });
        return;
      case 'toolbar.context':
        cfg.toolbar.context = !cfg.toolbar.context;
        void submitConfigPatch({ toolbar: { context: cfg.toolbar.context } });
        return;
      case 'toolbar.quota':
        cfg.toolbar.quota = !cfg.toolbar.quota;
        void submitConfigPatch({ toolbar: { quota: cfg.toolbar.quota } });
        return;
      case 'toolbar.showOtherPools':
        cfg.toolbar.showOtherPools = !cfg.toolbar.showOtherPools;
        void submitConfigPatch({ toolbar: { showOtherPools: cfg.toolbar.showOtherPools } });
        return;
      case 'toolbar.actions':
        cfg.toolbar.actions = !cfg.toolbar.actions;
        void submitConfigPatch({ toolbar: { actions: cfg.toolbar.actions } });
        return;
      case 'menu.enabled':
        cfg.menu.enabled = !cfg.menu.enabled;
        void submitConfigPatch({ menu: { enabled: cfg.menu.enabled } });
        return;
      case 'sidebar.enabled':
        cfg.sidebar.enabled = !cfg.sidebar.enabled;
        void submitConfigPatch({ sidebar: { enabled: cfg.sidebar.enabled } });
        return;
      case 'cdp.autoRelaunch':
        cfg.cdp.autoRelaunch = !cfg.cdp.autoRelaunch;
        void submitConfigPatch({ cdp: { autoRelaunch: cfg.cdp.autoRelaunch } });
        return;
      default:
        return;
    }
  };

  const handleUpdateCommand = async (cmd: 'update.check' | 'update.apply' | 'update.rollback') => {
    if (state.updatePhase !== 'idle' || !isDaemonRpcAvailable()) return;
    const s = getStrings();
    state.errorBanner = '';

    if (cmd === 'update.check') {
      state.updatePhase = 'checking';
      state.updateStatusText = '';
      renderPane();
      try {
        const res = await callDaemon('update.check', undefined);
        if (isStale()) return;
        state.updatePhase = 'idle';
        state.updateCheck = res;
        if (res.currentVersion) state.version = res.currentVersion;
        if (!res.ok) {
          state.updateStatusText = res.error || 'Update check failed.';
          state.updateStatusTone = 'error';
        } else if (res.updateAvailable || res.hashChanged) {
          state.updateStatusText = s.statusUpdateAvailable(res.latestVersion || 'latest');
          state.updateStatusTone = 'warn';
        } else {
          state.updateStatusText = s.statusUpToDate(res.currentVersion || res.latestVersion || '');
          state.updateStatusTone = 'ok';
        }
        renderPane();
      } catch (err) {
        if (isStale()) return;
        state.updatePhase = 'idle';
        state.updateStatusText = err instanceof Error ? err.message : String(err);
        state.updateStatusTone = 'error';
        renderPane();
      }
      return;
    }

    if (cmd === 'update.apply') {
      state.updatePhase = 'applying';
      renderPane();
      try {
        const res = await callDaemon('update.apply', undefined);
        if (isStale()) return;
        state.updatePhase = 'idle';
        if (!res.ok) {
          state.updateStatusText = res.error || res.message;
          state.updateStatusTone = 'error';
        } else {
          if (res.version) state.version = res.version;
          if (res.backupCreated && res.previousVersion) state.backupVersion = res.previousVersion;
          state.updateCheck = null;
          state.updateStatusText = res.restarting
            ? s.statusAppliedRestarting(res.version || '')
            : s.statusAppliedReloaded(res.version || '');
          state.updateStatusTone = 'ok';
        }
        renderPane();
      } catch (err) {
        if (isStale()) return;
        state.updatePhase = 'idle';
        state.updateStatusText = err instanceof Error ? err.message : String(err);
        state.updateStatusTone = 'error';
        renderPane();
      }
      return;
    }

    state.updatePhase = 'rollingBack';
    renderPane();
    try {
      const res = await callDaemon('update.rollback');
      if (isStale()) return;
      state.updatePhase = 'idle';
      if (!res.ok) {
        state.updateStatusText = res.error || 'Rollback failed.';
        state.updateStatusTone = 'error';
      } else {
        if (res.restoredVersion) state.version = res.restoredVersion;
        if (res.replacedVersion) state.backupVersion = res.replacedVersion;
        state.updateStatusText = s.statusRolledBack(res.restoredVersion || '', res.restarting);
        state.updateStatusTone = 'ok';
      }
      renderPane();
    } catch (err) {
      if (isStale()) return;
      state.updatePhase = 'idle';
      state.updateStatusText = err instanceof Error ? err.message : String(err);
      state.updateStatusTone = 'error';
      renderPane();
    }
  };

  const attachPaneEvents = (el: HTMLDivElement) => {
    el.addEventListener('click', (e) => {
      const target = e.target instanceof Element ? e.target : null;
      if (!target) return;

      const toggleBtn = target.closest<HTMLButtonElement>('[data-agt-toggle]');
      if (toggleBtn && !toggleBtn.disabled) {
        handleToggleKey(toggleBtn.getAttribute('data-agt-toggle') || '');
        return;
      }

      const modeBtn = target.closest<HTMLButtonElement>('[data-agt-theme-mode]');
      if (modeBtn && !modeBtn.disabled) {
        const mode = modeBtn.getAttribute('data-agt-theme-mode') as ThemeMode;
        if (mode !== state.config.theme.mode) {
          state.config.theme.mode = mode;
          void submitConfigPatch({ theme: { mode } });
        }
        return;
      }

      const cmdBtn = target.closest<HTMLButtonElement>('[data-agt-cmd]');
      if (cmdBtn && !cmdBtn.disabled) {
        const cmd = cmdBtn.getAttribute('data-agt-cmd');
        if (cmd === 'toggle-advanced') {
          state.advancedOpen = !state.advancedOpen;
          persistUiState();
          renderPane();
        } else if (cmd === 'save-cdp') {
          const check = validateCdpDraft(state.cdpPortDraft, state.cdpPathDraft, state.config.cdp);
          if (check.ok && check.dirty) {
            state.config.cdp.fallbackPort = check.fallbackPort;
            state.config.cdp.portFile = check.portFile;
            void submitConfigPatch({
              cdp: { fallbackPort: check.fallbackPort, portFile: check.portFile },
            });
          }
        } else if (cmd === 'update.check' || cmd === 'update.apply' || cmd === 'update.rollback') {
          void handleUpdateCommand(cmd);
        }
      }
    });

    el.addEventListener('input', (e) => {
      const target = e.target;
      if (!(target instanceof HTMLInputElement)) return;
      if (target.id === 'agt-s-cdp-port') {
        state.cdpPortDraft = target.value;
      } else if (target.id === 'agt-s-cdp-path') {
        state.cdpPathDraft = target.value;
      } else {
        return;
      }
      const s = getStrings();
      const check = validateCdpDraft(state.cdpPortDraft, state.cdpPathDraft, state.config.cdp);
      const errEl = el.querySelector<HTMLElement>('.agt-s-field-err');
      const saveBtn = el.querySelector<HTMLButtonElement>('[data-agt-cmd="save-cdp"]');
      if (errEl) errEl.textContent = check.ok ? '' : s.invalidPortError;
      if (saveBtn) {
        saveBtn.disabled = !isDaemonRpcAvailable() || state.saving || !check.ok || !check.dirty;
      }
    });

    el.addEventListener('scroll', () => {
      if (isActive) persistUiState();
    });
  };

  let isSyncingSidebar = false;

  const syncSidebarPositionAndVisibility = () => {
    if (isSyncingSidebar || !currentSidebar || !navEl) return;
    isSyncingSidebar = true;
    try {
      const scrollArea = currentSidebar.firstElementChild;
      const spacer = findSidebarSpacer(scrollArea);
      const searching = isSettingsSearchActive(currentSidebar);
      if (navEl.hidden !== searching) {
        navEl.hidden = searching;
      }
      if (!searching && scrollArea && spacer && navEl.nextElementSibling !== spacer) {
        scrollArea.insertBefore(navEl, spacer);
      }
    } finally {
      isSyncingSidebar = false;
    }
  };

  const detachFromModal = () => {
    if (sidebarObserver) {
      sidebarObserver.disconnect();
      sidebarObserver = null;
    }
    if (searchResultsObserver) {
      searchResultsObserver.disconnect();
      searchResultsObserver = null;
    }
    if (currentSearchInput && searchInputHandler) {
      currentSearchInput.removeEventListener('input', searchInputHandler);
      searchInputHandler = null;
      currentSearchInput = null;
    }
    if (currentSidebar && sidebarClickHandler) {
      currentSidebar.removeEventListener('click', sidebarClickHandler, true);
      sidebarClickHandler = null;
    }
    if (currentRightCol) {
      currentRightCol.removeAttribute('data-agt-settings-active');
    }
    if (currentSidebar) {
      currentSidebar.removeAttribute('data-agt-settings-nav-active');
    }
    if (navEl) {
      navEl.remove();
      navEl = null;
    }
    if (paneEl) {
      paneEl.remove();
      paneEl = null;
    }
    currentSidebar = null;
    currentRightCol = null;
    isActive = false;
  };

  const ensureMountedInSidebar = (sidebar: HTMLElement) => {
    const rightCol = findRightColumnHost(sidebar);
    const scrollArea = sidebar.firstElementChild;
    const spacer = findSidebarSpacer(scrollArea);
    if (!rightCol || !scrollArea || !spacer) return;

    if (currentSidebar === sidebar && navEl?.isConnected && paneEl?.isConnected) {
      syncSidebarPositionAndVisibility();
      return;
    }

    detachFromModal();
    currentSidebar = sidebar;
    currentRightCol = rightCol;

    // Remove any stale orphaned nodes from prior instances
    document.getElementById(SETTINGS_NAV_ID)?.remove();
    document.getElementById(SETTINGS_PANE_ID)?.remove();

    const s = getStrings();
    navEl = document.createElement('div');
    navEl.id = SETTINGS_NAV_ID;
    navEl.className = 'agt-s-nav-group';
    navEl.setAttribute('data-agt-i18n-ignore', 'true');
    navEl.innerHTML =
      `<h2 class="agt-s-nav-heading">${escHtml(s.navGroupTitle)}</h2>` +
      `<div class="agt-s-nav-item-wrap">` +
      `<button type="button" id="${SETTINGS_NAV_BTN_ID}" class="agt-s-nav-btn" data-active="false">${escHtml(
        s.navItemLabel
      )}</button>` +
      `</div>`;

    const navBtn = navEl.querySelector<HTMLButtonElement>(`#${SETTINGS_NAV_BTN_ID}`);
    navBtn?.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      renderPane();
      applyActiveVisualState(true);
      void loadRemoteMetadata(true);
    });

    scrollArea.insertBefore(navEl, spacer);

    paneEl = document.createElement('div');
    paneEl.id = SETTINGS_PANE_ID;
    paneEl.className = 'agt-s-pane';
    paneEl.setAttribute('data-agt-i18n-ignore', 'true');
    paneEl.setAttribute('data-visible', 'false');
    attachPaneEvents(paneEl);
    rightCol.appendChild(paneEl);

    sidebarClickHandler = (e: MouseEvent) => {
      if (!isActive) return;
      const target = e.target instanceof Element ? e.target : null;
      if (!target || target.closest(`#${SETTINGS_NAV_ID}`)) return;
      if (target.closest('button, [role="option"], [role="button"]')) {
        applyActiveVisualState(false);
      }
    };
    sidebar.addEventListener('click', sidebarClickHandler, true);

    // Observe only direct childList mutations on scrollArea (no subtree, no attributes) to avoid self-triggers.
    sidebarObserver = new MutationObserver((mutations) => {
      if (isStale() || isSyncingSidebar) return;
      for (let i = 0; i < mutations.length; i += 1) {
        const m = mutations[i];
        if (m.target === scrollArea) {
          scheduleSidebarSync();
          return;
        }
      }
    });
    sidebarObserver.observe(scrollArea, { childList: true });

    // Observe search state narrowly on the search results element and search input only.
    const searchResultsEl = sidebar.querySelector<HTMLElement>('[data-testid="settings-search-results"]');
    if (searchResultsEl) {
      searchResultsObserver = new MutationObserver(() => {
        if (isStale() || isSyncingSidebar) return;
        scheduleSidebarSync();
      });
      searchResultsObserver.observe(searchResultsEl, {
        attributes: true,
        attributeFilter: ['hidden'],
      });
    }
    const searchInputEl = sidebar.querySelector<HTMLInputElement>('[data-testid="settings-search-input"]');
    if (searchInputEl) {
      currentSearchInput = searchInputEl;
      searchInputHandler = () => {
        if (!isStale()) scheduleSidebarSync();
      };
      searchInputEl.addEventListener('input', searchInputHandler);
    }

    syncSidebarPositionAndVisibility();

    // Restore active state seamlessly across hot-reinjection
    const saved = globalThis.__AGT_SETTINGS_UI_STATE__;
    if (saved?.active) {
      renderPane();
      applyActiveVisualState(true);
      if (paneEl && saved.scrollTop > 0) {
        paneEl.scrollTop = saved.scrollTop;
      }
      void loadRemoteMetadata(false);
    }
  };

  const checkAndSyncModal = () => {
    if (isStale()) return;
    if (currentSidebar && currentSidebar.isConnected && navEl?.isConnected && paneEl?.isConnected) {
      syncSidebarPositionAndVisibility();
      return;
    }
    const sidebar = document.querySelector<HTMLElement>('[data-testid="settings-sidebar"]');
    if (!sidebar) {
      if (currentSidebar) {
        detachFromModal();
        if (globalThis.__AGT_SETTINGS_UI_STATE__) {
          globalThis.__AGT_SETTINGS_UI_STATE__.active = false;
        }
      }
      return;
    }
    ensureMountedInSidebar(sidebar);
  };

  const scheduleSidebarSync = () => {
    if (disposed || syncRafId !== null) return;
    syncRafId = window.requestAnimationFrame(() => {
      syncRafId = null;
      syncSidebarPositionAndVisibility();
    });
  };

  const scheduleModalCheck = () => {
    if (disposed || syncTimer !== null) return;
    syncTimer = setTimeout(() => {
      syncTimer = null;
      checkAndSyncModal();
    }, 100);
  };

  if (document.body) {
    checkAndSyncModal();
    bodyObserver = new MutationObserver((mutations) => {
      if (isStale() || isSyncingSidebar) return;
      // Fast-path: while modal is open and still connected, ignore all chat/streaming DOM churn.
      if (currentSidebar) {
        if (!currentSidebar.isConnected) {
          scheduleModalCheck();
        }
        return;
      }
      // Modal is not mounted yet: only schedule a debounced check when element nodes are added.
      for (let i = 0; i < mutations.length; i += 1) {
        const added = mutations[i].addedNodes;
        for (let j = 0; j < added.length; j += 1) {
          if (added[j].nodeType === 1) {
            scheduleModalCheck();
            return;
          }
        }
      }
    });
    bodyObserver.observe(document.body, { childList: true, subtree: true });
  }

  return () => {
    // Preserve active tab & scroll position if the Settings modal is still open during hot-reload.
    persistUiState();
    disposed = true;
    clearSavedPillTimer();
    if (syncTimer !== null) {
      clearTimeout(syncTimer);
      syncTimer = null;
    }
    if (syncRafId !== null) {
      try {
        window.cancelAnimationFrame(syncRafId);
      } catch {
        // Ignore cancellation errors in mocked environments.
      }
      syncRafId = null;
    }
    if (bodyObserver) {
      bodyObserver.disconnect();
      bodyObserver = null;
    }
    detachFromModal();
  };
}
