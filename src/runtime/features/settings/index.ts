import {
  AMBIENT_GROUP_IDS,
  AMBIENT_THEMES,
  getAmbientThemeMeta,
  isAmbientThemeChoice,
  resolveAmbientTheme,
  type AmbientGroupId,
  type AmbientThemeChoice,
  type AmbientThemeId,
} from '../../../shared/features/ambient.ts';
import { escapeHtml as _escHtml } from '../../host/adapter.ts';
const escHtml = _escHtml;
import { subscribeBodyChildList } from '../../host/dom-bus.ts';
import { METRIC_GAP } from '../../../shared/ui/text.ts';
import {
  cleanVersionString,
  getChangelogCategoryLabel,
  mergeChangelogLists,
  type ChangelogRelease,
} from '../../../shared/core/changelog.ts';
import {
  GO_MEM_LIMIT_OPTIONS,
  normalizeConfig,
  normalizeGoMemLimitGb,
  UPDATE_CHECK_MODES,
  type DisplayCurrency,
  type ThemeConfig,
  type UpdateCheckMode,
} from '../../../shared/core/config.ts';
import { APP_META } from '../../../shared/core/meta.ts';
import {
  DISPLAY_CURRENCIES,
  formatExchangeRate,
  isDisplayCurrency,
  shouldAutoRefreshCurrencyRate,
  validateCnyRateDraft,
} from '../../../shared/features/currency.ts';
import {
  detectRendererPlatform,
  getKnownEditorLabel,
  isKnownEditorId,
  normalizeCustomEditorCommand,
  normalizeMenuEditorPreference,
  tokenizeCommandLine,
  type DetectedEditorInfo,
  type MenuEditorPreference,
} from '../../../shared/features/file-menu.ts';
import {
  extractLiveConfigSnapshot,
  formatUpdateBytes,
  formatUpdateErrorMessage,
  hasPendingUpdate,
  type ConfigPatch,
  type UpdateProgressSnapshot,
  type UpdateStatusSnapshot,
} from '../../../shared/core/rpc.ts';
import {
  buildPetPresetThumbSvg,
  PET_COMPANION_MODES,
  PET_MOTION_MODES,
  PET_PRESETS,
  PET_PRESET_IDS,
  type PetCompanionMode,
  type PetMotionMode,
  type PetPresetId,
} from '../../../shared/features/pet.ts';
import {
  formatRelativeCheckTime,
  getSettingsStrings,
  isSettingsSectionId,
  resolveSettingsLocale,
  SETTINGS_LOCALES,
  SETTINGS_SECTIONS,
  validateCdpDraft,
  type SettingsLocale,
  type SettingsLocalePreference,
  type SettingsSectionId,
  type SettingsStrings,
} from '../../../shared/features/settings.ts';
import {
  DEFAULT_WALLPAPER_CONFIG,
  formatWallpaperBytes,
  getMaxWallpaperBytesForExt,
  isDefaultWallpaperVisualParams,
  normalizeWallpaperConfig,
  resolveAllowedWallpaperExt,
  WALLPAPER_ACCEPT_ATTR,
  WALLPAPER_FITS,
  WALLPAPER_LIMITS,
  WALLPAPER_MIME_BY_EXT,
  WALLPAPER_SCOPES,
  type WallpaperConfig,
  type WallpaperErrorCode,
  type WallpaperFit,
  type WallpaperMeta,
  type WallpaperScope,
} from '../../../shared/features/wallpaper.ts';
import {
  callDaemon,
  emitLocalLiveConfig,
  emitLocalPerfReliefOptions,
  emitLocalUpdateProgress,
  emitLocalUpdateStatus,
  emitLocalWallpaperState,
  getLatestUpdateProgress,
  getLatestUpdateStatus,
  getLatestWallpaperState,
  isDaemonRpcAvailable,
  subscribeLiveConfig,
  subscribePerfReliefOptions,
  subscribeUpdateProgress,
  subscribeUpdateStatus,
  subscribeWallpaperState,
} from '../../host/rpc.ts';
import type { RuntimeSliceName } from '../../../shared/core/slices.ts';
import { seedWallpaperBlobCache } from '../../host/wallpaper-cache.ts';
import type { AmbientHandle } from '../ambient/index.ts';
import type { PetHandle } from '../pet/index.ts';
import { applyPrivacyMaskAttrs } from '../sidebar/index.ts';
import type { WallpaperHandle, WallpaperRuntimeSnapshot } from '../wallpaper/index.ts';

export const SETTINGS_NAV_ID = 'agt-settings-nav';
export const SETTINGS_PANE_ID = 'agt-settings-pane';

export function getSettingsNavBtnId(section: SettingsSectionId): string {
  return `agt-settings-nav-btn-${section}`;
}

interface PersistedSettingsUiState {
  activeSection: SettingsSectionId | null;
  scrollTop: number;
  changelogOpen: boolean;
  ambientGroupFilter?: 'all' | AmbientGroupId;
}

declare global {
  var __AGT_SETTINGS_UI_STATE__: PersistedSettingsUiState | undefined;
}

export interface MountSettingsOptions {
  generation?: number;
  wallpaper?: WallpaperHandle | null;
  ambient?: AmbientHandle | null;
  pet?: PetHandle | null;
  getWallpaper?: () => WallpaperHandle | null;
  getAmbient?: () => AmbientHandle | null;
  getPet?: () => PetHandle | null;
  onSliceChange?: (listener: (name: RuntimeSliceName, mounted: boolean) => void) => () => void;
}

type UpdateBusyPhase = 'idle' | 'checking' | 'applying' | 'rollingBack';

interface SettingsRuntimeState {
  config: ThemeConfig;
  version: string | null;
  backupVersion: string | null;
  metaLoadState: 'idle' | 'loading' | 'loaded' | 'failed';
  saveIndicator: 'idle' | 'preview' | 'saving' | 'saved';
  errorBanner: string;
  updatePhase: UpdateBusyPhase;
  updateProgress: UpdateProgressSnapshot | null;
  updateReloadTimedOut: boolean;
  updateStatus: UpdateStatusSnapshot | null;
  updateStatusText: string;
  updateStatusTone: 'neutral' | 'ok' | 'warn' | 'error';
  changelog: ChangelogRelease[];
  changelogOpen: boolean;
  wallpaperMedia: WallpaperMeta | null;
  wallpaperPreviewUrl: string;
  wallpaperTone: 'light' | 'dark';
  wallpaperHole: boolean;
  wallpaperUploading: boolean;
  wallpaperError: string;
  ambientGroupFilter: 'all' | AmbientGroupId;
  cnyRateDraft: string;
  currencyRefreshing: boolean;
  currencyRefreshError: string;
  cdpPortDraft: string;
  cdpPathDraft: string;
  detectedEditors: DetectedEditorInfo[];
  editorsLoaded: boolean;
  editorsRefreshing: boolean;
  customEditorDraft: string;
}

interface PreparedWallpaperUpload {
  filename: string;
  mimeType: string;
  width: number;
  height: number;
  base64: string;
  localBlobUrl: string;
  dataUrl?: string;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const comma = result.indexOf(',');
      if (comma < 0) {
        reject(new Error('Failed to read image data'));
        return;
      }
      resolve(result.slice(comma + 1));
    };
    reader.onerror = () => reject(new Error('Failed to read image file'));
    reader.readAsDataURL(blob);
  });
}

function loadImageDimensions(url: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      if (img.naturalWidth <= 0 || img.naturalHeight <= 0) {
        reject(new Error('Invalid image dimensions'));
        return;
      }
      resolve({ width: img.naturalWidth, height: img.naturalHeight });
    };
    img.onerror = () => reject(new Error('Image decode failed'));
    img.src = url;
  });
}

async function prepareWallpaperUpload(
  file: File
): Promise<{ ok: true; data: PreparedWallpaperUpload } | { ok: false; code: WallpaperErrorCode }> {
  const ext = resolveAllowedWallpaperExt(file.name, file.type);
  if (!ext) {
    return { ok: false, code: 'unsupported-format' };
  }
  if (!file.size || file.size <= 0) {
    return { ok: false, code: 'empty-file' };
  }
  const maxBytes = getMaxWallpaperBytesForExt(ext);
  if (file.size > maxBytes) {
    return { ok: false, code: 'file-too-large' };
  }

  let localBlobUrl = '';
  try {
    localBlobUrl = URL.createObjectURL(file);
    const { width, height } = await loadImageDimensions(localBlobUrl);
    const mimeType = WALLPAPER_MIME_BY_EXT[ext];
    const base64 = await blobToBase64(file);
    const dataUrl =
      file.size <= 4 * 1024 * 1024 ? `data:${mimeType};base64,${base64}` : undefined;

    return {
      ok: true,
      data: {
        filename: file.name,
        mimeType,
        width,
        height,
        base64,
        localBlobUrl,
        dataUrl,
      },
    };
  } catch {
    if (localBlobUrl) {
      try {
        URL.revokeObjectURL(localBlobUrl);
      } catch {}
    }
    return { ok: false, code: 'decode-failed' };
  }
}

function formatInlineCodeHtml(value: string): string {
  const parts = String(value || '').split(/`([^`\n]+)`/g);
  return parts
    .map((part, idx) =>
      idx % 2 === 1 ? `<code class="agt-cl-code">${escHtml(part)}</code>` : escHtml(part)
    )
    .join('');
}

function safeGithubReleaseHref(rawUrl: string | null | undefined): string {
  const trimmed = String(rawUrl || '').trim();
  if (/^https:\/\/github\.com\//i.test(trimmed)) return trimmed;
  return APP_META.releaseDownloadBaseUrl;
}

function isActiveUpdateProgress(progress: UpdateProgressSnapshot | null): boolean {
  if (!progress) return false;
  return (
    progress.stage === 'manifest' ||
    progress.stage === 'downloading' ||
    progress.stage === 'verifying' ||
    progress.stage === 'deploying'
  );
}

interface SettingsUpdateProgressView {
  tone: 'running' | 'done' | 'error';
  pulse: boolean;
  title: string;
  metric: string;
  barPct: number | null;
  stepIndex: 0 | 1 | 2 | 3 | 4;
  errorDetail: string;
}

function buildSettingsUpdateProgressView(
  progress: UpdateProgressSnapshot,
  locale: SettingsLocale,
  s: SettingsStrings,
  doneOverrideText: string,
  reloadTimedOut = false
): SettingsUpdateProgressView {
  if (progress.stage === 'manifest') {
    return {
      tone: 'running',
      pulse: true,
      title: s.updateStageManifest(progress.targetVersion),
      metric: s.updateMetricConnecting,
      barPct: null,
      stepIndex: 0,
      errorDetail: '',
    };
  }
  if (progress.stage === 'downloading') {
    const metric =
      progress.totalBytes && progress.totalBytes > 0
        ? `${formatUpdateBytes(progress.receivedBytes)} / ${formatUpdateBytes(progress.totalBytes)}${METRIC_GAP}${progress.downloadPct ?? 0}%`
        : progress.receivedBytes > 0
          ? s.updateMetricDownloadedOnly(formatUpdateBytes(progress.receivedBytes))
          : s.updateMetricConnecting;
    return {
      tone: 'running',
      pulse: true,
      title: s.updateStageDownloading(progress.assetName),
      metric,
      barPct: progress.barPct,
      stepIndex: 1,
      errorDetail: '',
    };
  }
  if (progress.stage === 'verifying') {
    const metric =
      progress.receivedBytes > 0
        ? `${formatUpdateBytes(progress.receivedBytes)}${METRIC_GAP}${s.updateMetricVerifying}`
        : s.updateMetricVerifying;
    return {
      tone: 'running',
      pulse: true,
      title: s.updateStageVerifying,
      metric,
      barPct: progress.barPct ?? 88,
      stepIndex: 2,
      errorDetail: '',
    };
  }
  if (progress.stage === 'deploying') {
    const pct = progress.barPct ?? 96;
    return {
      tone: 'running',
      pulse: true,
      title: s.updateStageDeploying,
      metric: `${pct}%`,
      barPct: pct,
      stepIndex: 3,
      errorDetail: '',
    };
  }
  if (progress.stage === 'done') {
    if (reloadTimedOut) {
      return {
        tone: 'error',
        pulse: false,
        title: s.statusReloadTimeout(progress.targetVersion || ''),
        metric: s.updateMetricTimeout,
        barPct: 100,
        stepIndex: 3,
        errorDetail: s.statusReloadTimeoutDetail,
      };
    }
    return {
      tone: 'done',
      pulse: false,
      title: doneOverrideText || s.statusAppliedReloaded(progress.targetVersion || ''),
      metric: s.updateMetricDone,
      barPct: 100,
      stepIndex: 4,
      errorDetail: '',
    };
  }
  const stepNum = Math.min(4, progress.stepIndex + 1);
  const failedMetric =
    progress.stepIndex === 1 && progress.receivedBytes > 0 && progress.totalBytes
      ? `${formatUpdateBytes(progress.receivedBytes)} / ${formatUpdateBytes(progress.totalBytes)}${METRIC_GAP}${s.updateMetricFailed}`
      : s.updateMetricFailed;
  return {
    tone: 'error',
    pulse: false,
    title: s.updateStageError(stepNum),
    metric: failedMetric,
    barPct: progress.barPct ?? (progress.stepIndex === 0 ? 16 : 40),
    stepIndex: progress.stepIndex,
    errorDetail: formatUpdateErrorMessage(progress.error, locale, 'apply'),
  };
}

function renderSettingsUpdateStepsHtml(
  s: SettingsStrings,
  stepIndex: 0 | 1 | 2 | 3 | 4,
  tone: 'running' | 'done' | 'error'
): string {
  return s.updateSteps
    .map((label, i) => {
      let stepState: 'pending' | 'active' | 'done' | 'error' = 'pending';
      let icon = '○';
      if (tone === 'done' || i < stepIndex) {
        stepState = 'done';
        icon = '✓';
      } else if (i === stepIndex && tone === 'error') {
        stepState = 'error';
        icon = '✕';
      } else if (i === stepIndex) {
        stepState = 'active';
        icon = '●';
      }
      const sep =
        i < s.updateSteps.length - 1
          ? '<span class="agt-s-up-step-sep" aria-hidden="true">›</span>'
          : '';
      return (
        `<span class="agt-s-up-step" data-state="${stepState}">` +
        `<span aria-hidden="true">${icon}</span>` +
        `<span>${escHtml(label)}</span>` +
        `</span>${sep}`
      );
    })
    .join('');
}

function renderSettingsUpdateProgressHtml(
  progress: UpdateProgressSnapshot,
  locale: SettingsLocale,
  s: SettingsStrings,
  doneOverrideText: string,
  reloadTimedOut = false
): string {
  const v = buildSettingsUpdateProgressView(
    progress,
    locale,
    s,
    doneOverrideText,
    reloadTimedOut
  );
  const indet = v.barPct === null;
  const widthStyle = indet ? '' : ` style="width:${Math.max(0, Math.min(100, v.barPct ?? 0))}%"`;
  const ariaNow = indet ? '' : ` aria-valuenow="${Math.round(v.barPct ?? 0)}"`;
  const errHtml = v.errorDetail
    ? `<div class="agt-s-up-prog-err">${escHtml(v.errorDetail)}</div>`
    : '';
  return (
    `<div class="agt-s-up-prog" data-agt-update-progress="true" data-tone="${v.tone}">` +
    `<div class="agt-s-up-prog-head">` +
    `<div class="agt-s-up-prog-title-wrap">` +
    `<span class="agt-s-up-prog-dot" data-pulse="${v.pulse ? 'true' : 'false'}" aria-hidden="true"></span>` +
    `<span class="agt-s-up-prog-title" title="${escHtml(v.title)}">${escHtml(v.title)}</span>` +
    `</div>` +
    `<span class="agt-s-up-prog-metric">${escHtml(v.metric)}</span>` +
    `</div>` +
    `<div class="agt-s-up-prog-track" role="progressbar" aria-valuemin="0" aria-valuemax="100"${ariaNow}>` +
    `<div class="agt-s-up-prog-fill" data-indeterminate="${indet ? 'true' : 'false'}"${widthStyle}>` +
    `<span class="agt-s-up-prog-sheen" aria-hidden="true"></span>` +
    `</div>` +
    `</div>` +
    `<div class="agt-s-up-steps">${renderSettingsUpdateStepsHtml(s, v.stepIndex, v.tone)}</div>` +
    errHtml +
    `</div>`
  );
}

function renderChangelogReleaseBlockHtml(
  rel: ChangelogRelease,
  options: {
    locale: SettingsLocale;
    badge?: { text: string; tone: 'new' | 'current' } | null;
    compact?: boolean;
  }
): string {
  const itemsHtml = rel.sections
    .flatMap((sec) =>
      sec.items.map(
        (item) =>
          `<li class="agt-s-cl-item">` +
          `<span class="agt-s-cl-cat" data-cat="${sec.category}">${escHtml(
            getChangelogCategoryLabel(sec.category, options.locale)
          )}</span>` +
          `<span class="agt-s-cl-text">${formatInlineCodeHtml(item)}</span>` +
          `</li>`
      )
    )
    .join('');
  if (!itemsHtml) return '';

  const badgeHtml = options.badge
    ? `<span class="agt-s-cl-badge" data-tone="${options.badge.tone}">${escHtml(
        options.badge.text
      )}</span>`
    : '';
  const dateHtml = rel.date
    ? `<span class="agt-s-cl-date">${escHtml(rel.date)}</span>`
    : '';

  return (
    `<div class="agt-s-cl-release${options.compact ? ' is-compact' : ''}">` +
    `<div class="agt-s-cl-rel-head">` +
    `<div class="agt-s-cl-rel-title">` +
    `<span class="agt-s-cl-ver">v${escHtml(rel.version)}</span>` +
    badgeHtml +
    `</div>` +
    dateHtml +
    `</div>` +
    `<ul class="agt-s-cl-list">${itemsHtml}</ul>` +
    `</div>`
  );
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

const AMBIENT_ICON_PATHS: Readonly<Record<AmbientThemeId, string>> = {
  winter:
    '<path d="M8 2v12M2.8 5l10.4 6M13.2 5L2.8 11M6.4 3.4L8 5l1.6-1.6M6.4 12.6L8 11l1.6 1.6"/>',
  sakura:
    '<path d="M8 2.3c1.3 0 2 1.2 1.6 2.3 1.1-.4 2.4.2 2.7 1.4.4 1.2-.3 2.3-1.4 2.4.8.9.7 2.2-.3 3-1 .7-2.2.4-2.6-.7-.4 1.1-1.6 1.4-2.6.7-1-.8-1.1-2.1-.3-3-1.1-.1-1.8-1.2-1.4-2.4.3-1.2 1.6-1.8 2.7-1.4C6 3.5 6.7 2.3 8 2.3z"/>' +
    '<circle cx="8" cy="7.8" r="1.1" fill="currentColor" stroke="none"/>',
  fireflies:
    '<path d="M7 3c.3 2.4 1.2 3.3 3.6 3.6-2.4.3-3.3 1.2-3.6 3.6-.3-2.4-1.2-3.3-3.6-3.6C5.8 6.3 6.7 5.4 7 3z"/>' +
    '<circle cx="12.5" cy="4.2" r="0.9" fill="currentColor" stroke="none"/>' +
    '<circle cx="11.6" cy="11.8" r="1.1"/>',
  ginkgo:
    '<path d="M8 13.6V9.6M8 9.8C5.2 9.4 3 7.3 2.8 4.4c1.6-.6 3.4-.4 4.6.8L8 6.3l.6-1.1c1.2-1.2 3-1.4 4.6-.8-.2 2.9-2.4 5-5.2 5.4z"/>',
  hearth:
    '<path d="M8 2.4c1.6 1.8 3.2 3.6 3.2 6a3.2 3.2 0 1 1-6.4 0c0-1.4.7-2.6 1.4-3.6.2 1 .8 1.5 1.3 1.7-.3-1.5-.1-2.9.5-4.1z"/>' +
    '<path d="M4.2 13.6h7.6"/>',
  jellyfish:
    '<path d="M3.4 8.2a4.6 4.6 0 0 1 9.2 0c-1.5.7-3.1.2-4.6.2s-3.1.5-4.6-.2z"/>' +
    '<path d="M5.4 9.8c-.4 1.4.4 2.6 0 3.8M8 9.8c0 1.5.5 2.5 0 4M10.6 9.8c.4 1.4-.4 2.6 0 3.8"/>',
  christmas:
    '<path d="M8 2.1l2.8 3.6H9.3l2.5 3.2H9.6l2.6 3.3H3.8l2.6-3.3H4.2l2.5-3.2H5.2L8 2.1z"/>' +
    '<path d="M8 12.2v1.8"/>',
  lantern:
    '<path d="M8 1.8v1.6M5.2 3.4h5.6M5.2 10.2h5.6M6 3.4C3.2 4.6 3.2 9 6 10.2M10 3.4C12.8 4.6 12.8 9 10 10.2M8 3.4v6.8M8 10.2v3.6"/>',
  osmanthus:
    '<path d="M11.6 10.4A4.8 4.8 0 0 1 6.2 4.2a4.8 4.8 0 1 0 5.4 6.2z"/>' +
    '<circle cx="11.8" cy="4.4" r="0.9" fill="currentColor" stroke="none"/>' +
    '<circle cx="13" cy="6.2" r="0.65" fill="currentColor" stroke="none"/>',
  fireworks:
    '<path d="M8 2.2v3M8 10.8v3M2.2 8h3M10.8 8h3M4 4l2.1 2.1M9.9 9.9L12 12M12 4l-2.1 2.1M6.1 9.9L4 12"/>' +
    '<circle cx="8" cy="8" r="1.2" fill="currentColor" stroke="none"/>',
  dragonboat:
    '<path d="M7.2 2.2v11.6M5.8 6h2.8M5.8 10.4h2.8"/>' +
    '<path d="M7.4 5.4c1.8-1.4 3.8-1.5 5.4-.5-1 1.6-2.8 2.3-5.4 1.5"/>' +
    '<path d="M7 9.6c-1.8-1.2-3.6-1.1-4.8 0 1 1.4 2.6 1.8 4.8 1"/>',
  valentine:
    '<path d="M8 13.4C4.2 10.8 2.4 8.7 2.4 6.2a3.1 3.1 0 0 1 5.6-1.8 3.1 3.1 0 0 1 5.6 1.8c0 2.5-1.8 4.6-5.6 7.2z"/>',
  halloween:
    '<path d="M8 4.2V2.4c0-.5.6-.8 1.2-.5"/>' +
    '<path d="M5.4 4.6C3 4.8 2.2 7 2.2 9.2c0 2.4 1.5 4.2 3.8 4.2h4c2.3 0 3.8-1.8 3.8-4.2 0-2.2-.8-4.4-3.2-4.6-.9-.1-1.7.2-2.6.2s-1.7-.3-2.6-.2z"/>' +
    '<path d="M8 4.8v8.6"/>',
};

function renderAmbientIconSvg(id: AmbientThemeId): string {
  return (
    `<svg class="agt-s-amb-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" ` +
    `stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
    `${AMBIENT_ICON_PATHS[id]}</svg>`
  );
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
  const getWallpaper = (): WallpaperHandle | null => opts.getWallpaper?.() ?? opts.wallpaper ?? null;
  const getAmbient = (): AmbientHandle | null => opts.getAmbient?.() ?? opts.ambient ?? null;
  const getPet = (): PetHandle | null => opts.getPet?.() ?? opts.pet ?? null;
  const persisted = globalThis.__AGT_SETTINGS_UI_STATE__;
  const initialUpdateStatus = getLatestUpdateStatus();
  const initialUpdateProgress = getLatestUpdateProgress();
  const initialWpSnap = getWallpaper()?.getSnapshot() ?? null;
  const initialRpcWp = getLatestWallpaperState();
  const seededConfig = structuredClone(initialConfig);
  if (initialWpSnap?.config) {
    seededConfig.wallpaper = normalizeWallpaperConfig(initialWpSnap.config);
  } else if (initialRpcWp?.config) {
    seededConfig.wallpaper = normalizeWallpaperConfig(initialRpcWp.config);
  }
  const persistedAmbGroup = persisted?.ambientGroupFilter;
  const initialAmbientGroupFilter: 'all' | AmbientGroupId =
    persistedAmbGroup === 'all' ||
    (typeof persistedAmbGroup === 'string' &&
      (AMBIENT_GROUP_IDS as readonly string[]).includes(persistedAmbGroup))
      ? (persistedAmbGroup as 'all' | AmbientGroupId)
      : 'all';
  const state: SettingsRuntimeState = {
    config: seededConfig,
    version: initialUpdateStatus?.currentVersion ?? null,
    backupVersion: null,
    metaLoadState: 'idle',
    saveIndicator: 'idle',
    errorBanner: '',
    updatePhase: isActiveUpdateProgress(initialUpdateProgress) ? 'applying' : 'idle',
    updateProgress: initialUpdateProgress,
    updateReloadTimedOut: false,
    updateStatus: initialUpdateStatus,
    updateStatusText: '',
    updateStatusTone: 'neutral',
    changelog: [],
    changelogOpen: Boolean(persisted?.changelogOpen),
    wallpaperMedia: initialWpSnap?.media ?? initialRpcWp?.media ?? null,
    wallpaperPreviewUrl: initialWpSnap?.previewUrl ?? '',
    wallpaperTone: initialWpSnap?.tone ?? 'dark',
    wallpaperHole: initialWpSnap?.holeActive ?? false,
    wallpaperUploading: false,
    wallpaperError: '',
    ambientGroupFilter: initialAmbientGroupFilter,
    cnyRateDraft: formatExchangeRate(seededConfig.currency.cnyRate),
    currencyRefreshing: false,
    currencyRefreshError: '',
    cdpPortDraft: String(initialConfig.cdp.fallbackPort),
    cdpPathDraft: initialConfig.cdp.portFile,
    detectedEditors: [],
    editorsLoaded: false,
    editorsRefreshing: false,
    customEditorDraft: seededConfig.menu.customEditorCommand,
  };

  let disposed = false;
  let activeSection: SettingsSectionId | null = null;
  let openSelectMenu: 'language' | 'currency' | 'editor' | null = null;
  let selectMenuStyle = '';
  let selectMenuDir: 'down' | 'up' = 'down';
  let isDraggingWallpaperSlider = false;
  let configOpSeq = 0;
  let configPendingOps = 0;
  let lastConfirmedConfig = structuredClone(seededConfig);
  let lastManualAmbientTheme: AmbientThemeId | null =
    seededConfig.ambient.theme !== 'auto' ? seededConfig.ambient.theme : null;
  let currencyRefreshSeq = 0;
  let editorScanSeq = 0;
  let wallpaperOpSeq = 0;
  let wallpaperPendingOps = 0;
  let wallpaperSliderTimer: ReturnType<typeof setTimeout> | null = null;
  let wpFileInput: HTMLInputElement | null = null;
  let currentSidebar: HTMLElement | null = null;
  let currentRightCol: HTMLElement | null = null;
  let currentSearchInput: HTMLInputElement | null = null;
  let navEl: HTMLDivElement | null = null;
  let navHeadingEl: HTMLElement | null = null;
  let navUpdateDotEl: HTMLElement | null = null;
  const navButtons = new Map<SettingsSectionId, HTMLButtonElement>();
  const navLabels = new Map<SettingsSectionId, HTMLElement>();
  let paneEl: HTMLDivElement | null = null;
  let unsubBodyDom: (() => void) | null = null;
  let sidebarObserver: MutationObserver | null = null;
  let searchResultsObserver: MutationObserver | null = null;
  let sidebarClickHandler: ((e: MouseEvent) => void) | null = null;
  let searchInputHandler: (() => void) | null = null;
  let syncTimer: ReturnType<typeof setTimeout> | null = null;
  let syncRafId: number | null = null;
  let savedPillTimer: ReturnType<typeof setTimeout> | null = null;
  let updateReloadTimer: ReturnType<typeof setTimeout> | null = null;
  const UPDATE_RELOAD_TIMEOUT_MS = 15_000;

  const isStale = (): boolean =>
    disposed || (opts.generation !== undefined && globalThis.__AGT_GEN__ !== opts.generation);

  const getStrings = (): SettingsStrings => getSettingsStrings(resolveSettingsLocale(state.config));

  const clearUpdateReloadTimer = () => {
    if (updateReloadTimer !== null) {
      clearTimeout(updateReloadTimer);
      updateReloadTimer = null;
    }
  };

  const scheduleUpdateReloadTimeout = (versionHint?: string | null) => {
    clearUpdateReloadTimer();
    updateReloadTimer = setTimeout(() => {
      updateReloadTimer = null;
      if (isStale()) return;
      if (state.updateProgress?.stage === 'done') {
        state.updateReloadTimedOut = true;
      } else if (state.updateStatusTone === 'ok') {
        const curStrings = getStrings();
        state.updateStatusText = `${curStrings.statusReloadTimeout(
          versionHint || state.version || ''
        )} ${curStrings.statusReloadTimeoutDetail}`;
        state.updateStatusTone = 'error';
      } else {
        return;
      }
      if (activeSection === 'updates' && !isDraggingWallpaperSlider) {
        renderPane();
      }
    }, UPDATE_RELOAD_TIMEOUT_MS);
  };

  const persistUiState = () => {
    globalThis.__AGT_SETTINGS_UI_STATE__ = {
      activeSection: activeSection && currentSidebar?.isConnected ? activeSection : null,
      scrollTop: paneEl ? paneEl.scrollTop : 0,
      changelogOpen: state.changelogOpen,
      ambientGroupFilter: state.ambientGroupFilter,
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
    if (navHeadingEl && navHeadingEl.textContent !== s.navGroupTitle) {
      navHeadingEl.textContent = s.navGroupTitle;
    }
    const pendingUpdate = hasPendingUpdate(state.updateStatus);
    const latest = state.updateStatus?.latestVersion;
    const updateTitle = pendingUpdate && latest ? s.updateAvailableBadge(latest) : '';

    for (const section of SETTINGS_SECTIONS) {
      const btn = navButtons.get(section);
      const labelEl = navLabels.get(section);
      const nextLabel = s.sections[section].navLabel;
      if (labelEl && labelEl.textContent !== nextLabel) {
        labelEl.textContent = nextLabel;
      }
      if (btn) {
        const isCurrent = activeSection === section;
        btn.setAttribute('data-active', isCurrent ? 'true' : 'false');
        if (isCurrent) {
          btn.setAttribute('aria-current', 'page');
        } else {
          btn.removeAttribute('aria-current');
        }
        if (section === 'updates') {
          if (btn.title !== updateTitle) {
            btn.title = updateTitle;
          }
        }
      }
    }
    if (navUpdateDotEl && navUpdateDotEl.hidden !== !pendingUpdate) {
      navUpdateDotEl.hidden = !pendingUpdate;
    }
  };

  const renderAmbientThemeCardsHtml = (
    locale: SettingsLocale,
    ambCfg: ThemeConfig['ambient'],
    ambSubDisabled: boolean
  ): string => {
    const isAuto = ambCfg.theme === 'auto';
    const autoResolvedId = isAuto ? resolveAmbientTheme('auto') : null;
    const visibleThemes =
      state.ambientGroupFilter === 'all'
        ? AMBIENT_THEMES
        : AMBIENT_THEMES.filter((t) => t.group === state.ambientGroupFilter);
    return visibleThemes
      .map((meta) => {
        const selected = ambCfg.theme === meta.id;
        const autoActive = isAuto && autoResolvedId === meta.id;
        const name = locale === 'zh' ? meta.nameZh : meta.nameEn;
        const tip = locale === 'zh' ? meta.tagZh : meta.tagEn;
        return (
          `<button type="button" role="radio" class="agt-s-amb-tile" data-agt-amb-theme="${meta.id}" ` +
          `aria-checked="${selected ? 'true' : 'false'}"` +
          `${autoActive ? ' data-auto-active="true"' : ''}` +
          ` title="${escHtml(tip)}"${ambSubDisabled ? ' disabled' : ''}>` +
          renderAmbientIconSvg(meta.id) +
          `<span class="agt-s-amb-name">${escHtml(name)}</span>` +
          `<span class="agt-s-amb-dot" style="--agt-amb-dot:${meta.swatch[0]}" aria-hidden="true"></span>` +
          `</button>`
        );
      })
      .join('');
  };

  const renderPane = (options: { resetScroll?: boolean } = {}) => {
    if (!paneEl || !activeSection) return;
    const scrollBefore = paneEl.scrollTop;
    const s = getStrings();
    const cfg = state.config;
    const locale = resolveSettingsLocale(cfg);
    const rpcOk = isDaemonRpcAvailable();
    const controlsDisabled = !rpcOk;
    const sectionMeta = s.sections[activeSection];

    const savePillText =
      state.saveIndicator === 'preview'
        ? s.wallpaperPreviewingHint
        : state.saveIndicator === 'saving'
          ? s.savingHint
          : state.saveIndicator === 'saved'
            ? s.savedHint
            : '';

    const renderGeneralBody = (): { body: string; overlay: string } => {
      const checkSvg =
        `<svg class="agt-s-select-check" viewBox="0 0 16 16" fill="none" aria-hidden="true">` +
        `<path d="M3.5 8.25L6.5 11.25L12.5 4.75" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>` +
        `</svg>`;
      const chevronSvg =
        `<svg class="agt-s-select-chevron" viewBox="0 0 16 16" fill="none" aria-hidden="true">` +
        `<path d="M4.5 6.25L8 9.75l3.5-3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>` +
        `</svg>`;

      const langMenuOpen = openSelectMenu === 'language' && !controlsDisabled;
      const currencyMenuOpen = openSelectMenu === 'currency' && !controlsDisabled;

      const langOptionsHtml = SETTINGS_LOCALES.map((loc) => {
        const selected = cfg.i18n.locale === loc;
        return (
          `<button type="button" role="option" class="agt-s-select-opt" data-agt-lang-option="${loc}" ` +
          `aria-selected="${selected ? 'true' : 'false'}">` +
          `<span class="agt-s-select-opt-label">${escHtml(s.languages[loc])}</span>` +
          (selected ? checkSvg : '') +
          `</button>`
        );
      }).join('');

      const currencyOptionsHtml = DISPLAY_CURRENCIES.map((code) => {
        const selected = cfg.currency.code === code;
        return (
          `<button type="button" role="option" class="agt-s-select-opt" data-agt-currency-option="${code}" ` +
          `aria-selected="${selected ? 'true' : 'false'}">` +
          `<span class="agt-s-select-opt-label">${escHtml(s.currencies[code])}</span>` +
          (selected ? checkSvg : '') +
          `</button>`
        );
      }).join('');

      const overlay = langMenuOpen
        ? `<div id="agt-s-lang-menu" class="agt-s-select-menu" role="listbox" ` +
          `aria-labelledby="agt-s-lbl-language" data-dir="${selectMenuDir}"${
            selectMenuStyle ? ` style="${escHtml(selectMenuStyle)}"` : ''
          }>${langOptionsHtml}</div>`
        : currencyMenuOpen
          ? `<div id="agt-s-currency-menu" class="agt-s-select-menu" role="listbox" ` +
            `aria-labelledby="agt-s-lbl-currency" data-dir="${selectMenuDir}"${
              selectMenuStyle ? ` style="${escHtml(selectMenuStyle)}"` : ''
            }>${currencyOptionsHtml}</div>`
          : '';

      const rateValidation = validateCnyRateDraft(state.cnyRateDraft, cfg.currency.cnyRate);
      const rateDisabled = controlsDisabled || state.currencyRefreshing;
      const rateCanSave = !rateDisabled && rateValidation.ok && rateValidation.dirty;
      const rateBaseDesc =
        cfg.currency.rateSource === 'manual'
          ? s.currencyRateManualDesc
          : cfg.currency.rateUpdatedAt !== null
            ? s.currencyRateAutoSyncedDesc(
                formatRelativeCheckTime(cfg.currency.rateUpdatedAt, Date.now(), locale)
              )
            : s.currencyRateDesc;
      const rateDescText = !rateValidation.ok
        ? s.currencyRateInvalidError
        : state.currencyRefreshError || rateBaseDesc;
      const rateDescIsErr = !rateValidation.ok || Boolean(state.currencyRefreshError);
      const cnyRateRowHtml =
        cfg.currency.code === 'cny'
          ? `<div class="agt-s-row agt-s-row-wrap" data-indent="true"${rateDisabled ? ' data-disabled="true"' : ''}>` +
            `<div class="agt-s-row-info">` +
            `<label class="agt-s-row-label" for="agt-s-cny-rate">${escHtml(s.currencyRateLabel)}</label>` +
            `<span class="agt-s-row-desc${rateDescIsErr ? ' agt-s-field-err' : ''}" data-agt-rate-desc="true" data-default-desc="${escHtml(
              rateBaseDesc
            )}">${escHtml(rateDescText)}</span>` +
            `</div>` +
            `<div class="agt-s-row-control agt-s-rate-wrap">` +
            `<span class="agt-s-rate-prefix">1 USD =</span>` +
            `<input id="agt-s-cny-rate" class="agt-s-input agt-s-input-rate" type="text" inputmode="decimal" value="${escHtml(
              state.cnyRateDraft
            )}"${rateDisabled ? ' disabled' : ''} />` +
            `<span class="agt-s-rate-suffix">CNY</span>` +
            `<button type="button" class="agt-s-btn" data-agt-cmd="refresh-cny-rate"${
              rateDisabled ? ' disabled' : ''
            }>${escHtml(
              state.currencyRefreshing ? s.currencyRateRefreshingBtn : s.currencyRateRefreshBtn
            )}</button>` +
            `<button type="button" class="agt-s-btn" data-variant="primary" data-agt-cmd="save-cny-rate"${
              rateCanSave ? '' : ' disabled'
            }>${escHtml(s.saveCdpBtn)}</button>` +
            `</div>` +
            `</div>`
          : '';

      const body =
        `<section class="agt-s-section">` +
        `<div class="agt-s-card">` +
        `<div class="agt-s-row"${controlsDisabled ? ' data-disabled="true"' : ''}>` +
        `<div class="agt-s-row-info">` +
        `<span class="agt-s-row-label" id="agt-s-lbl-language">${escHtml(s.languageLabel)}</span>` +
        `<span class="agt-s-row-desc">${escHtml(s.languageDesc)}</span>` +
        `</div>` +
        `<div class="agt-s-row-control">` +
        `<button type="button" role="combobox" class="agt-s-select-btn" data-agt-lang-trigger="true" ` +
        `aria-haspopup="listbox" aria-expanded="${langMenuOpen ? 'true' : 'false'}" ` +
        `aria-controls="agt-s-lang-menu" aria-labelledby="agt-s-lbl-language"${
          controlsDisabled ? ' disabled' : ''
        }>` +
        `<span class="agt-s-select-value">${escHtml(s.languages[cfg.i18n.locale])}</span>` +
        chevronSvg +
        `</button>` +
        `</div>` +
        `</div>` +
        renderSwitchRowHtml({
          key: 'i18n.enabled',
          label: s.i18nFillLabel,
          desc: s.i18nFillDesc,
          checked: cfg.i18n.enabled,
          disabled: controlsDisabled,
        }) +
        `<div class="agt-s-row"${controlsDisabled ? ' data-disabled="true"' : ''}>` +
        `<div class="agt-s-row-info">` +
        `<span class="agt-s-row-label" id="agt-s-lbl-currency">${escHtml(s.currencyLabel)}</span>` +
        `<span class="agt-s-row-desc">${escHtml(s.currencyDesc)}</span>` +
        `</div>` +
        `<div class="agt-s-row-control">` +
        `<button type="button" role="combobox" class="agt-s-select-btn" data-agt-currency-trigger="true" ` +
        `aria-haspopup="listbox" aria-expanded="${currencyMenuOpen ? 'true' : 'false'}" ` +
        `aria-controls="agt-s-currency-menu" aria-labelledby="agt-s-lbl-currency"${
          controlsDisabled ? ' disabled' : ''
        }>` +
        `<span class="agt-s-select-value">${escHtml(s.currencies[cfg.currency.code])}</span>` +
        chevronSvg +
        `</button>` +
        `</div>` +
        `</div>` +
        cnyRateRowHtml +
        `</div>` +
        `</section>`;

      return { body, overlay };
    };

    const renderWallpaperBody = (): { headerBadge: string; body: string } => {
      const wpCfg = cfg.wallpaper;
      const wpMedia = state.wallpaperMedia;
      const wpSubDisabled = controlsDisabled || state.wallpaperUploading || !wpMedia;
      const wpOpacityPct = Math.round(wpCfg.opacity * 100);
      const wpScrimPct = Math.round(wpCfg.scrim * 100);
      const wpSurfacePct = Math.round(wpCfg.surfaceOpacity * 100);
      const wpPreviewStyle =
        `--agt-wp-opacity:${wpCfg.opacity};` +
        `--agt-wp-filter:${wpCfg.blurPx > 0 ? `blur(${wpCfg.blurPx}px)` : 'none'};` +
        `--agt-wp-fit:${wpCfg.fit === 'tile' ? 'cover' : wpCfg.fit};` +
        `--agt-wp-scrim:${wpCfg.scrim};` +
        `--agt-wp-preview-surface:${wpSurfacePct}%;`;
      const wpPreviewTileStyle =
        wpCfg.fit === 'tile' && state.wallpaperPreviewUrl
          ? `background-image:url('${escHtml(state.wallpaperPreviewUrl.replace(/['\\]/g, '\\$&'))}');`
          : '';
      const wpCanPeek = Boolean(getWallpaper()?.canPeekModal(paneEl));
      const wpIsDefault = isDefaultWallpaperVisualParams(wpCfg);
      const wpMetaSummary = wpMedia
        ? [
            wpMedia.width && wpMedia.height ? `${wpMedia.width} × ${wpMedia.height}` : '',
            formatWallpaperBytes(wpMedia.bytes),
          ]
            .filter(Boolean)
            .join(METRIC_GAP)
        : '';

      const wpScopeButtons = WALLPAPER_SCOPES.map((scope) => {
        const selected = wpCfg.scope === scope;
        return (
          `<button type="button" role="radio" class="agt-s-seg-btn" data-agt-wp-scope="${scope}" ` +
          `aria-checked="${selected ? 'true' : 'false'}"${wpSubDisabled ? ' disabled' : ''}>` +
          `${escHtml(s.wallpaperScopes[scope])}</button>`
        );
      }).join('');

      const wpFitButtons = WALLPAPER_FITS.map((fit) => {
        const selected = wpCfg.fit === fit;
        return (
          `<button type="button" role="radio" class="agt-s-seg-btn" data-agt-wp-fit="${fit}" ` +
          `aria-checked="${selected ? 'true' : 'false'}"${wpSubDisabled ? ' disabled' : ''}>` +
          `${escHtml(s.wallpaperFits[fit])}</button>`
        );
      }).join('');

      const headerBadge =
        wpCfg.enabled && wpMedia && state.wallpaperHole
          ? `<span class="agt-s-update-pill" data-tone="warn">${escHtml(s.wallpaperHoleBadge)}</span>`
          : '';

      const wpInnerHtml = wpCfg.enabled
        ? `<div class="agt-s-wp-block">` +
          (wpMedia
            ? `<div class="agt-s-wp-preview agt-s-wp-drop-target" data-tone="${state.wallpaperTone}" data-fit="${wpCfg.fit}" data-card="${wpCfg.replyCard ? '1' : '0'}" data-drag="false" style="${wpPreviewStyle}">` +
              (state.wallpaperPreviewUrl
                ? `<img class="agt-s-wp-preview-img" src="${escHtml(state.wallpaperPreviewUrl)}" alt="" draggable="false" />` +
                  `<div class="agt-s-wp-preview-tile" aria-hidden="true"${
                    wpPreviewTileStyle ? ` style="${wpPreviewTileStyle}"` : ''
                  }></div>`
                : '') +
              `<div class="agt-s-wp-preview-scrim" aria-hidden="true"></div>` +
              `<div class="agt-s-wp-preview-content">` +
              `<div class="agt-s-wp-preview-top">` +
              `<span class="agt-s-wp-preview-badge">${escHtml(s.wallpaperPreviewBadge)}</span>` +
              (wpCanPeek
                ? `<button type="button" class="agt-s-btn agt-s-wp-peek-btn" data-agt-cmd="wp-peek">${escHtml(
                    s.wallpaperPeekBtn
                  )}</button>`
                : '') +
              `</div>` +
              `<div class="agt-s-wp-preview-mock">` +
              `<div class="agt-s-wp-mock-bubble-row"><span class="agt-s-wp-mock-bubble">${escHtml(
                s.wallpaperPreviewBubble
              )}</span></div>` +
              `<div class="agt-s-wp-mock-prose">${escHtml(s.wallpaperPreviewProse)}</div>` +
              `<div class="agt-s-wp-mock-code">const opacity = ${wpCfg.opacity.toFixed(2)};</div>` +
              `</div>` +
              `</div>` +
              `</div>` +
              `<div class="agt-s-wp-filebar">` +
              `<div class="agt-s-wp-filemeta">` +
              `<span class="agt-s-wp-filename">${escHtml(wpMedia.filename)}</span>` +
              `<span class="agt-s-wp-filesub">${escHtml(
                state.wallpaperUploading ? s.wallpaperUploadingHint : wpMetaSummary
              )}</span>` +
              `</div>` +
              `<div class="agt-s-row-control">` +
              `<button type="button" class="agt-s-btn" data-agt-cmd="wp-pick"${
                controlsDisabled || state.wallpaperUploading ? ' disabled' : ''
              }>${escHtml(s.wallpaperReplaceBtn)}</button>` +
              `<button type="button" class="agt-s-btn agt-s-btn-ghost" data-agt-cmd="wp-clear"${
                controlsDisabled || state.wallpaperUploading ? ' disabled' : ''
              }>${escHtml(s.wallpaperClearBtn)}</button>` +
              `</div>` +
              `</div>`
            : `<div class="agt-s-wp-dropzone agt-s-wp-drop-target" data-agt-cmd="wp-pick" data-drag="false" role="button" tabindex="0"${
                controlsDisabled || state.wallpaperUploading ? ' data-disabled="true"' : ''
              }>` +
              `<span class="agt-s-wp-drop-title">${escHtml(
                state.wallpaperUploading ? s.wallpaperUploadingHint : s.wallpaperDropTitle
              )}</span>` +
              `<span class="agt-s-wp-drop-hint" data-default-hint="${escHtml(s.wallpaperDropHint)}" data-drag-hint="${escHtml(
                s.wallpaperDropActive
              )}">${escHtml(s.wallpaperDropHint)}</span>` +
              `</div>`) +
          (state.wallpaperError
            ? `<div class="agt-s-wp-error">${escHtml(state.wallpaperError)}</div>`
            : '') +
          `</div>` +
          `<div class="agt-s-row"${wpSubDisabled ? ' data-disabled="true"' : ''}>` +
          `<div class="agt-s-row-info">` +
          `<span class="agt-s-row-label" id="agt-s-lbl-wp-scope">${escHtml(s.wallpaperScopeLabel)}</span>` +
          `<span class="agt-s-row-desc">${escHtml(s.wallpaperScopeDescs[wpCfg.scope])}</span>` +
          `</div>` +
          `<div class="agt-s-row-control"><div class="agt-s-seg" role="radiogroup" aria-labelledby="agt-s-lbl-wp-scope">${wpScopeButtons}</div></div>` +
          `</div>` +
          `<div class="agt-s-row agt-s-row-wrap"${wpSubDisabled ? ' data-disabled="true"' : ''}>` +
          `<div class="agt-s-row-info">` +
          `<span class="agt-s-row-label" id="agt-s-lbl-wp-fit">${escHtml(s.wallpaperFitLabel)}</span>` +
          `<span class="agt-s-row-desc">${escHtml(s.wallpaperFitDescs[wpCfg.fit])}</span>` +
          `</div>` +
          `<div class="agt-s-row-control"><div class="agt-s-seg" role="radiogroup" aria-labelledby="agt-s-lbl-wp-fit">${wpFitButtons}</div></div>` +
          `</div>` +
          renderSwitchRowHtml({
            key: 'wallpaper.replyCard',
            label: s.wallpaperReplyCardLabel,
            desc: s.wallpaperReplyCardDesc,
            checked: wpCfg.replyCard,
            disabled: wpSubDisabled,
          }) +
          `<div class="agt-s-wp-sliders"${wpSubDisabled ? ' data-disabled="true"' : ''}>` +
          `<div class="agt-s-wp-slider-item">` +
          `<div class="agt-s-wp-slider-head">` +
          `<label class="agt-s-row-label" for="agt-s-wp-opacity">${escHtml(s.wallpaperOpacityLabel)}</label>` +
          `<span class="agt-s-wp-slider-val" data-agt-wp-val="opacity">${wpOpacityPct}%</span>` +
          `</div>` +
          `<input id="agt-s-wp-opacity" class="agt-s-range" type="range" data-agt-wp-slider="opacity" min="${Math.round(
            WALLPAPER_LIMITS.opacityMin * 100
          )}" max="${Math.round(WALLPAPER_LIMITS.opacityMax * 100)}" step="1" value="${wpOpacityPct}"${
            wpSubDisabled ? ' disabled' : ''
          } />` +
          `</div>` +
          `<div class="agt-s-wp-slider-item">` +
          `<div class="agt-s-wp-slider-head">` +
          `<label class="agt-s-row-label" for="agt-s-wp-blur">${escHtml(s.wallpaperBlurLabel)}</label>` +
          `<span class="agt-s-wp-slider-val" data-agt-wp-val="blurPx">${wpCfg.blurPx}px</span>` +
          `</div>` +
          `<input id="agt-s-wp-blur" class="agt-s-range" type="range" data-agt-wp-slider="blurPx" min="${WALLPAPER_LIMITS.blurMin}" max="${WALLPAPER_LIMITS.blurMax}" step="1" value="${wpCfg.blurPx}"${
            wpSubDisabled ? ' disabled' : ''
          } />` +
          `</div>` +
          `<div class="agt-s-wp-slider-item">` +
          `<div class="agt-s-wp-slider-head">` +
          `<label class="agt-s-row-label" for="agt-s-wp-scrim">${escHtml(s.wallpaperScrimLabel)}</label>` +
          `<span class="agt-s-wp-slider-val" data-agt-wp-val="scrim">${wpScrimPct}%</span>` +
          `</div>` +
          `<input id="agt-s-wp-scrim" class="agt-s-range" type="range" data-agt-wp-slider="scrim" min="${Math.round(
            WALLPAPER_LIMITS.scrimMin * 100
          )}" max="${Math.round(WALLPAPER_LIMITS.scrimMax * 100)}" step="1" value="${wpScrimPct}"${
            wpSubDisabled ? ' disabled' : ''
          } />` +
          `</div>` +
          `<div class="agt-s-wp-slider-item">` +
          `<div class="agt-s-wp-slider-head">` +
          `<label class="agt-s-row-label" for="agt-s-wp-surface-opacity">${escHtml(s.wallpaperSurfaceOpacityLabel)}</label>` +
          `<span class="agt-s-wp-slider-val" data-agt-wp-val="surfaceOpacity">${wpSurfacePct}%</span>` +
          `</div>` +
          `<input id="agt-s-wp-surface-opacity" class="agt-s-range" type="range" data-agt-wp-slider="surfaceOpacity" min="${Math.round(
            WALLPAPER_LIMITS.surfaceOpacityMin * 100
          )}" max="${Math.round(WALLPAPER_LIMITS.surfaceOpacityMax * 100)}" step="1" value="${wpSurfacePct}"${
            wpSubDisabled ? ' disabled' : ''
          } />` +
          `</div>` +
          `<div class="agt-s-wp-slider-footer">` +
          `<span class="agt-s-row-desc">${escHtml(s.wallpaperSliderHint)}</span>` +
          `<button type="button" class="agt-s-btn agt-s-btn-ghost" data-agt-cmd="wp-reset"${
            wpSubDisabled || wpIsDefault ? ' disabled' : ''
          }>${escHtml(s.wallpaperResetBtn)}</button>` +
          `</div>` +
          `</div>`
        : '';

      const body =
        `<section class="agt-s-section">` +
        `<div class="agt-s-card">` +
        renderSwitchRowHtml({
          key: 'wallpaper.enabled',
          label: s.wallpaperEnabledLabel,
          desc: s.wallpaperEnabledDesc,
          checked: wpCfg.enabled,
          disabled: controlsDisabled || state.wallpaperUploading,
        }) +
        wpInnerHtml +
        (!wpCfg.enabled && state.wallpaperError
          ? `<div class="agt-s-wp-error-row"><div class="agt-s-wp-error">${escHtml(state.wallpaperError)}</div></div>`
          : '') +
        `</div>` +
        `</section>`;

      return { headerBadge, body };
    };

    const renderAmbientBody = (): string => {
      const ambCfg = cfg.ambient;
      const ambSubDisabled = controlsDisabled || !ambCfg.enabled;
      const autoResolvedMeta = getAmbientThemeMeta(resolveAmbientTheme('auto'));
      const autoResolvedName =
        locale === 'zh' ? autoResolvedMeta.nameZh : autoResolvedMeta.nameEn;

      const groupTabs: Array<{ id: 'all' | AmbientGroupId; label: string }> = [
        { id: 'all', label: s.ambientGroupAll },
        ...AMBIENT_GROUP_IDS.map((gid) => ({ id: gid, label: s.ambientGroups[gid] })),
      ];
      const groupTabsHtml = groupTabs
        .map((tab) => {
          const active = state.ambientGroupFilter === tab.id;
          return (
            `<button type="button" class="agt-s-amb-tab" data-agt-amb-group="${tab.id}" ` +
            `data-active="${active ? 'true' : 'false'}"${ambSubDisabled ? ' disabled' : ''}>` +
            `${escHtml(tab.label)}</button>`
          );
        })
        .join('');

      const isAuto = ambCfg.theme === 'auto';
      const themeCardsHtml = renderAmbientThemeCardsHtml(locale, ambCfg, ambSubDisabled);

      const ambInnerHtml = ambCfg.enabled
        ? `<div class="agt-s-amb-body">` +
          renderSwitchRowHtml({
            key: 'ambient.auto',
            label: s.ambientAutoLabel,
            desc: s.ambientAutoDesc(isAuto ? autoResolvedName : ''),
            checked: isAuto,
            disabled: ambSubDisabled,
          }) +
          `<div class="agt-s-amb-picker"${ambSubDisabled ? ' data-disabled="true"' : ''}>` +
          `<div class="agt-s-amb-head">` +
          `<span class="agt-s-row-label" id="agt-s-lbl-amb-theme">${escHtml(s.ambientThemeLabel)}</span>` +
          `<div class="agt-s-amb-tabs" role="tablist">${groupTabsHtml}</div>` +
          `</div>` +
          `<div class="agt-s-amb-grid" role="radiogroup" aria-labelledby="agt-s-lbl-amb-theme" data-auto="${
            isAuto ? 'true' : 'false'
          }">${themeCardsHtml}</div>` +
          `</div>` +
          renderSwitchRowHtml({
            key: 'ambient.corners',
            label: s.ambientCornersLabel,
            desc: s.ambientCornersDesc,
            checked: ambCfg.corners,
            disabled: ambSubDisabled,
          }) +
          renderSwitchRowHtml({
            key: 'ambient.petLink',
            label: s.ambientPetLinkLabel,
            desc: s.ambientPetLinkDesc,
            checked: ambCfg.petLink,
            disabled: ambSubDisabled,
          }) +
          renderSwitchRowHtml({
            key: 'ambient.hideNativeHoliday',
            label: s.ambientHideNativeLabel,
            desc: s.ambientHideNativeDesc,
            checked: ambCfg.hideNativeHoliday,
            disabled: ambSubDisabled,
          }) +
          `</div>`
        : '';

      return (
        `<section class="agt-s-section">` +
        `<div class="agt-s-card">` +
        renderSwitchRowHtml({
          key: 'ambient.enabled',
          label: s.ambientEnabledLabel,
          desc: s.ambientEnabledDesc,
          checked: ambCfg.enabled,
          disabled: controlsDisabled,
        }) +
        ambInnerHtml +
        renderSwitchRowHtml({
          key: 'ambient.eventFx',
          label: s.ambientEventFxLabel,
          desc: s.ambientEventFxDesc,
          checked: ambCfg.eventFx,
          disabled: controlsDisabled,
        }) +
        renderSwitchRowHtml({
          key: 'pet.glow',
          label: s.petGlowLabel,
          desc: s.petGlowDesc,
          checked: cfg.pet.glow,
          disabled: controlsDisabled,
        }) +
        `</div>` +
        `</section>`
      );
    };

    const renderPetBody = (): string => {
      const petCfg = cfg.pet;
      const petSubDisabled = controlsDisabled || !petCfg.enabled;
      const petThumbLight =
        document.documentElement?.getAttribute('data-agt-theme') === 'light' ||
        state.wallpaperTone === 'light';
      const petPresetCards = PET_PRESETS.map((preset) => {
        const selected = petCfg.preset === preset.id;
        const name = locale === 'zh' ? preset.labelZh : preset.labelEn;
        const sub = locale === 'zh' ? preset.subZh : preset.subEn;
        return (
          `<button type="button" role="radio" class="agt-s-pet-preset-btn" data-agt-pet-preset="${preset.id}" ` +
          `aria-checked="${selected ? 'true' : 'false'}"${petSubDisabled ? ' disabled' : ''}>` +
          buildPetPresetThumbSvg(preset.sprite, petThumbLight) +
          `<span class="agt-s-pet-preset-meta">` +
          `<span class="agt-s-pet-preset-name">${escHtml(name)}</span>` +
          `<span class="agt-s-pet-preset-sub">${escHtml(sub)}</span>` +
          `</span>` +
          `</button>`
        );
      }).join('');
      const petMotionButtons = PET_MOTION_MODES.map((motion) => {
        const selected = petCfg.motion === motion;
        return (
          `<button type="button" role="radio" class="agt-s-seg-btn" data-agt-pet-motion="${motion}" ` +
          `aria-checked="${selected ? 'true' : 'false'}"${petSubDisabled ? ' disabled' : ''}>` +
          `${escHtml(s.petMotions[motion])}</button>`
        );
      }).join('');
      const petCompanionButtons = PET_COMPANION_MODES.map((comp) => {
        const selected = petCfg.companions === comp;
        return (
          `<button type="button" role="radio" class="agt-s-seg-btn" data-agt-pet-companions="${comp}" ` +
          `aria-checked="${selected ? 'true' : 'false'}"${petSubDisabled ? ' disabled' : ''}>` +
          `${escHtml(s.petCompanions[comp])}</button>`
        );
      }).join('');
      const petInnerHtml = petCfg.enabled
        ? `<div class="agt-s-pet-body">` +
          `<div class="agt-s-pet-presets-row"${petSubDisabled ? ' data-disabled="true"' : ''}>` +
          `<div class="agt-s-row-info">` +
          `<span class="agt-s-row-label" id="agt-s-lbl-pet-preset">${escHtml(s.petPresetLabel)}</span>` +
          `<span class="agt-s-row-desc">${escHtml(s.petPresetDesc)}</span>` +
          `</div>` +
          `<div class="agt-s-pet-presets-grid" role="radiogroup" aria-labelledby="agt-s-lbl-pet-preset">${petPresetCards}</div>` +
          `</div>` +
          `<div class="agt-s-row"${petSubDisabled ? ' data-disabled="true"' : ''}>` +
          `<div class="agt-s-row-info">` +
          `<span class="agt-s-row-label" id="agt-s-lbl-pet-motion">${escHtml(s.petMotionLabel)}</span>` +
          `<span class="agt-s-row-desc">${escHtml(s.petMotionDescs[petCfg.motion])}</span>` +
          `</div>` +
          `<div class="agt-s-row-control"><div class="agt-s-seg" role="radiogroup" aria-labelledby="agt-s-lbl-pet-motion">${petMotionButtons}</div></div>` +
          `</div>` +
          `<div class="agt-s-row"${petSubDisabled ? ' data-disabled="true"' : ''}>` +
          `<div class="agt-s-row-info">` +
          `<span class="agt-s-row-label" id="agt-s-lbl-pet-comp">${escHtml(s.petCompanionsLabel)}</span>` +
          `<span class="agt-s-row-desc">${escHtml(s.petCompanionDescs[petCfg.companions])}</span>` +
          `</div>` +
          `<div class="agt-s-row-control"><div class="agt-s-seg" role="radiogroup" aria-labelledby="agt-s-lbl-pet-comp">${petCompanionButtons}</div></div>` +
          `</div>` +
          renderSwitchRowHtml({
            key: 'pet.toast',
            label: s.petToastLabel,
            desc: s.petToastDesc,
            checked: petCfg.toast,
            disabled: petSubDisabled,
            indent: true,
          }) +
          renderSwitchRowHtml({
            key: 'pet.interact',
            label: s.petInteractLabel,
            desc: s.petInteractDesc,
            checked: petCfg.interact,
            disabled: petSubDisabled,
            indent: true,
          }) +
          renderSwitchRowHtml({
            key: 'pet.nightEaster',
            label: s.petNightLabel,
            desc: s.petNightDesc,
            checked: petCfg.nightEaster,
            disabled: petSubDisabled,
            indent: true,
          }) +
          `</div>`
        : '';

      return (
        `<section class="agt-s-section">` +
        `<div class="agt-s-card">` +
        renderSwitchRowHtml({
          key: 'pet.enabled',
          label: s.petEnabledLabel,
          desc: s.petEnabledDesc,
          checked: petCfg.enabled,
          disabled: controlsDisabled,
        }) +
        petInnerHtml +
        `</div>` +
        `</section>`
      );
    };

    const renderToolbarBody = (): string => {
      const toolbarSubDisabled = controlsDisabled || !cfg.toolbar.enabled;
      const otherPoolsDisabled = toolbarSubDisabled || !cfg.toolbar.quota;

      return (
        `<section class="agt-s-section">` +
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
        `</div>` +
        `</section>` +
        `<section class="agt-s-section">` +
        `<h3 class="agt-s-section-title">${escHtml(s.secInputAssist)}</h3>` +
        `<div class="agt-s-card">` +
        renderSwitchRowHtml({
          key: 'inputAssist.enabled',
          label: s.inputAssistEnabledLabel,
          desc: s.inputAssistEnabledDesc,
          checked: cfg.inputAssist.enabled,
          disabled: controlsDisabled,
        }) +
        renderSwitchRowHtml({
          key: 'inputAssist.imageCompress',
          label: s.inputAssistImageCompressLabel,
          desc: s.inputAssistImageCompressDesc,
          checked: cfg.inputAssist.imageCompress,
          disabled: controlsDisabled || !cfg.inputAssist.enabled,
          indent: true,
        }) +
        renderSwitchRowHtml({
          key: 'inputAssist.pasteCollapse',
          label: s.inputAssistPasteCollapseLabel,
          desc: s.inputAssistPasteCollapseDesc,
          checked: cfg.inputAssist.pasteCollapse,
          disabled: controlsDisabled || !cfg.inputAssist.enabled,
          indent: true,
        }) +
        renderSwitchRowHtml({
          key: 'inputAssist.fileLinkPaste',
          label: s.inputAssistFileLinkLabel,
          desc: s.inputAssistFileLinkDesc,
          checked: cfg.inputAssist.fileLinkPaste,
          disabled: controlsDisabled || !cfg.inputAssist.enabled,
          indent: true,
        }) +
        renderSwitchRowHtml({
          key: 'inputAssist.imageBatchToPath',
          label: s.inputAssistImageBatchLabel,
          desc: s.inputAssistImageBatchDesc,
          checked: cfg.inputAssist.imageBatchToPath,
          disabled: controlsDisabled || !cfg.inputAssist.enabled,
          indent: true,
        }) +
        renderSwitchRowHtml({
          key: 'inputAssist.sshPasteParse',
          label: s.inputAssistSshParseLabel,
          desc: s.inputAssistSshParseDesc,
          checked: cfg.inputAssist.sshPasteParse,
          disabled: controlsDisabled || !cfg.inputAssist.enabled,
          indent: true,
        }) +
        `</div>` +
        `</section>`
      );
    };

    const renderMenuBody = (): { body: string; overlay: string } => {
      const fileMenuDisabled = controlsDisabled || !cfg.menu.enabled;
      const editorRowDisabled = fileMenuDisabled || !cfg.menu.fileMenu;
      const editorMenuOpen = openSelectMenu === 'editor' && !editorRowDisabled;

      const checkSvg =
        `<svg class="agt-s-select-check" viewBox="0 0 16 16" fill="none" aria-hidden="true">` +
        `<path d="M3.5 8.25L6.5 11.25L12.5 4.75" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>` +
        `</svg>`;
      const chevronSvg =
        `<svg class="agt-s-select-chevron" viewBox="0 0 16 16" fill="none" aria-hidden="true">` +
        `<path d="M4.5 6.25L8 9.75l3.5-3.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>` +
        `</svg>`;

      const autoEditorLabel = state.detectedEditors[0]
        ? s.menuEditorAutoDetected(state.detectedEditors[0].label)
        : s.menuEditorAutoNone;

      const editorOptions: Array<{ value: MenuEditorPreference; label: string }> = [
        { value: 'auto', label: autoEditorLabel },
      ];
      for (const ed of state.detectedEditors) {
        editorOptions.push({ value: ed.id, label: ed.label });
      }
      if (
        cfg.menu.editor !== 'auto' &&
        cfg.menu.editor !== 'custom' &&
        !editorOptions.some((o) => o.value === cfg.menu.editor)
      ) {
        const missingLabel = isKnownEditorId(cfg.menu.editor)
          ? `${getKnownEditorLabel(cfg.menu.editor)}${s.menuEditorNotFoundSuffix}`
          : cfg.menu.editor;
        editorOptions.push({ value: cfg.menu.editor, label: missingLabel });
      }
      editorOptions.push({ value: 'custom', label: s.menuEditorCustomOption });

      const currentEditorOpt =
        editorOptions.find((o) => o.value === cfg.menu.editor) ?? editorOptions[0];

      const editorOptionsHtml = editorOptions
        .map((opt) => {
          const selected = cfg.menu.editor === opt.value;
          return (
            `<button type="button" role="option" class="agt-s-select-opt" data-agt-editor-option="${escHtml(
              opt.value
            )}" aria-selected="${selected ? 'true' : 'false'}">` +
            `<span class="agt-s-select-opt-label">${escHtml(opt.label)}</span>` +
            (selected ? checkSvg : '') +
            `</button>`
          );
        })
        .join('');

      const editorOverlay = editorMenuOpen
        ? `<div id="agt-s-editor-menu" class="agt-s-select-menu" role="listbox" ` +
          `aria-labelledby="agt-s-lbl-menu-editor" data-dir="${selectMenuDir}"${
            selectMenuStyle ? ` style="${escHtml(selectMenuStyle)}"` : ''
          }>${editorOptionsHtml}</div>`
        : '';

      const validateCustomEditorDraft = (
        draft: string
      ): { ok: boolean; normalized: string; dirty: boolean; error: string } => {
        const normalized = normalizeCustomEditorCommand(draft);
        const dirty = normalized !== cfg.menu.customEditorCommand;
        if (!normalized) return { ok: true, normalized, dirty, error: '' };
        const tokens = tokenizeCommandLine(normalized);
        if (!tokens || !tokens[0]) {
          return { ok: false, normalized, dirty, error: s.menuCustomEditorInvalidError };
        }
        if (detectRendererPlatform() === 'win32' && /\.(?:cmd|bat)$/i.test(tokens[0])) {
          return { ok: false, normalized, dirty, error: s.menuCustomEditorWinCmdError };
        }
        return { ok: true, normalized, dirty, error: '' };
      };

      const customCheck = validateCustomEditorDraft(state.customEditorDraft);
      const customCanSave = !editorRowDisabled && customCheck.ok && customCheck.dirty;

      const customRowHtml =
        cfg.menu.editor === 'custom'
          ? `<div class="agt-s-row agt-s-row-wrap" data-indent="true"${
              editorRowDisabled ? ' data-disabled="true"' : ''
            }>` +
            `<div class="agt-s-row-info">` +
            `<label class="agt-s-row-label" for="agt-s-custom-editor">${escHtml(
              s.menuCustomEditorLabel
            )}</label>` +
            `<span class="agt-s-row-desc${customCheck.ok ? '' : ' agt-s-field-err'}" data-agt-custom-editor-desc="true" data-default-desc="${escHtml(
              s.menuCustomEditorDesc
            )}">${escHtml(customCheck.ok ? s.menuCustomEditorDesc : customCheck.error)}</span>` +
            `</div>` +
            `<div class="agt-s-row-control agt-s-custom-editor-wrap">` +
            `<input id="agt-s-custom-editor" class="agt-s-input agt-s-input-path" type="text" placeholder="${escHtml(
              s.menuCustomEditorPlaceholder
            )}" value="${escHtml(state.customEditorDraft)}"${
              editorRowDisabled ? ' disabled' : ''
            } />` +
            `<button type="button" class="agt-s-btn" data-variant="primary" data-agt-cmd="save-custom-editor"${
              customCanSave ? '' : ' disabled'
            }>${escHtml(s.saveCdpBtn)}</button>` +
            `</div>` +
            `</div>`
          : '';

      const menuEditorRowsHtml =
        `<div class="agt-s-row agt-s-row-wrap" data-indent="true"${
          editorRowDisabled ? ' data-disabled="true"' : ''
        }>` +
        `<div class="agt-s-row-info">` +
        `<span class="agt-s-row-label" id="agt-s-lbl-menu-editor">${escHtml(s.menuEditorLabel)}</span>` +
        `<span class="agt-s-row-desc">${escHtml(s.menuEditorDesc)}</span>` +
        `</div>` +
        `<div class="agt-s-row-control agt-s-editor-wrap">` +
        `<button type="button" role="combobox" class="agt-s-select-btn agt-s-editor-select-btn" ` +
        `data-agt-editor-trigger="true" aria-labelledby="agt-s-lbl-menu-editor" ` +
        `aria-haspopup="listbox" aria-expanded="${editorMenuOpen ? 'true' : 'false'}" ` +
        `aria-controls="agt-s-editor-menu"${editorRowDisabled ? ' disabled' : ''}>` +
        `<span class="agt-s-select-value">${escHtml(currentEditorOpt.label)}</span>` +
        chevronSvg +
        `</button>` +
        `<button type="button" class="agt-s-btn" data-agt-cmd="refresh-editors"${
          editorRowDisabled || state.editorsRefreshing ? ' disabled' : ''
        }>${escHtml(
          state.editorsRefreshing ? s.menuEditorRefreshingBtn : s.menuEditorRefreshBtn
        )}</button>` +
        `</div>` +
        `</div>` +
        customRowHtml;

      const body =
        `<section class="agt-s-section">` +
        `<div class="agt-s-card">` +
        renderSwitchRowHtml({
          key: 'menu.enabled',
          label: s.menuEnabledLabel,
          desc: s.menuEnabledDesc,
          checked: cfg.menu.enabled,
          disabled: controlsDisabled,
        }) +
        renderSwitchRowHtml({
          key: 'menu.fileMenu',
          label: s.menuFileEnabledLabel,
          desc: s.menuFileEnabledDesc,
          checked: cfg.menu.fileMenu,
          disabled: fileMenuDisabled,
          indent: true,
        }) +
        menuEditorRowsHtml +
        `</div>` +
        `</section>`;

      return { body, overlay: editorOverlay };
    };

    const renderPanelsBody = (): string => {
      return (
        `<section class="agt-s-section">` +
        `<h3 class="agt-s-section-title">${escHtml(s.secPanelsWorkspace)}</h3>` +
        `<div class="agt-s-card">` +
        renderSwitchRowHtml({
          key: 'sidebar.enabled',
          label: s.sidebarEnabledLabel,
          desc: s.sidebarEnabledDesc,
          checked: cfg.sidebar.enabled,
          disabled: controlsDisabled,
        }) +
        renderSwitchRowHtml({
          key: 'sidebar.hoverStats',
          label: s.sidebarHoverStatsLabel,
          desc: s.sidebarHoverStatsDesc,
          checked: cfg.sidebar.hoverStats,
          disabled: controlsDisabled,
        }) +
        renderSwitchRowHtml({
          key: 'sidebar.folderDrop',
          label: s.sidebarFolderDropLabel,
          desc: s.sidebarFolderDropDesc,
          checked: cfg.sidebar.folderDrop,
          disabled: controlsDisabled,
        }) +
        renderSwitchRowHtml({
          key: 'sidebar.activityView',
          label: s.sidebarActivityViewLabel,
          desc: s.sidebarActivityViewDesc,
          checked: cfg.sidebar.activityView,
          disabled: controlsDisabled,
        }) +
        renderSwitchRowHtml({
          key: 'overview.progress',
          label: s.overviewProgressLabel,
          desc: s.overviewProgressDesc,
          checked: cfg.overview.progress,
          disabled: controlsDisabled,
        }) +
        renderSwitchRowHtml({
          key: 'sidebar.overviewStats',
          label: s.sidebarOverviewStatsLabel,
          desc: s.sidebarOverviewStatsDesc,
          checked: cfg.sidebar.overviewStats,
          disabled: controlsDisabled,
        }) +
        renderSwitchRowHtml({
          key: 'turnMetrics.enabled',
          label: s.turnMetricsEnabledLabel,
          desc: s.turnMetricsEnabledDesc,
          checked: cfg.turnMetrics.enabled,
          disabled: controlsDisabled,
        }) +
        `</div>` +
        `</section>` +
        `<section class="agt-s-section">` +
        `<h3 class="agt-s-section-title">${escHtml(s.secPanelsAnalytics)}</h3>` +
        `<div class="agt-s-card">` +
        renderSwitchRowHtml({
          key: 'home.enabled',
          label: s.homeEnabledLabel,
          desc: s.homeEnabledDesc,
          checked: cfg.home.enabled,
          disabled: controlsDisabled,
        }) +
        renderSwitchRowHtml({
          key: 'monitor.enabled',
          label: s.monitorEnabledLabel,
          desc: s.monitorEnabledDesc,
          checked: cfg.monitor.enabled,
          disabled: controlsDisabled,
        }) +
        `</div>` +
        `</section>`
      );
    };

    const renderPrivacyBody = (): string => {
      return (
        `<section class="agt-s-section">` +
        `<div class="agt-s-card">` +
        renderSwitchRowHtml({
          key: 'sidebar.maskProjectNames',
          label: s.sidebarMaskProjectNamesLabel,
          desc: s.sidebarMaskProjectNamesDesc,
          checked: cfg.sidebar.maskProjectNames,
          disabled: controlsDisabled,
        }) +
        renderSwitchRowHtml({
          key: 'sidebar.maskConversationTitles',
          label: s.sidebarMaskConversationTitlesLabel,
          desc: s.sidebarMaskConversationTitlesDesc,
          checked: cfg.sidebar.maskConversationTitles,
          disabled: controlsDisabled,
        }) +
        `</div>` +
        `</section>`
      );
    };

    const renderPerfBody = (): string => {
      return (
        `<section class="agt-s-section">` +
        `<div class="agt-s-card">` +
        renderSwitchRowHtml({
          key: 'perf.enabled',
          label: s.perfEnabledLabel,
          desc: s.perfEnabledDesc,
          checked: cfg.perf.enabled,
          disabled: controlsDisabled,
        }) +
        renderSwitchRowHtml({
          key: 'perf.idleAutoGc',
          label: s.perfIdleAutoGcLabel,
          desc: s.perfIdleAutoGcDesc,
          checked: cfg.perf.idleAutoGc,
          disabled: controlsDisabled,
        }) +
        `</div>` +
        `</section>`
      );
    };

    const renderConnectionBody = (): string => {
      const cdpValidation = validateCdpDraft(state.cdpPortDraft, state.cdpPathDraft, cfg.cdp);
      const cdpCanSave = !controlsDisabled && cdpValidation.ok && cdpValidation.dirty;
      const goLimitButtons = GO_MEM_LIMIT_OPTIONS.map((gb) => {
        const selected = cfg.cdp.goMemLimitGb === gb;
        const label = gb === 0 ? s.cdpGoMemLimitOff : s.cdpGoMemLimitGb(gb);
        return (
          `<button type="button" role="radio" class="agt-s-seg-btn" data-agt-go-mem-limit="${gb}" ` +
          `aria-checked="${selected ? 'true' : 'false'}"${controlsDisabled ? ' disabled' : ''}>` +
          `${escHtml(label)}</button>`
        );
      }).join('');

      return (
        `<section class="agt-s-section">` +
        `<div class="agt-s-card">` +
        renderSwitchRowHtml({
          key: 'cdp.autoRelaunch',
          label: s.cdpAutoRelaunchLabel,
          desc: s.cdpAutoRelaunchDesc,
          checked: cfg.cdp.autoRelaunch,
          disabled: controlsDisabled,
        }) +
        `<div class="agt-s-row agt-s-row-wrap"${controlsDisabled ? ' data-disabled="true"' : ''}>` +
        `<div class="agt-s-row-info">` +
        `<span class="agt-s-row-label" id="agt-s-lbl-go-mem">${escHtml(s.cdpGoMemLimitLabel)}</span>` +
        `<span class="agt-s-row-desc">${escHtml(s.cdpGoMemLimitDesc)}</span>` +
        `</div>` +
        `<div class="agt-s-row-control">` +
        `<div class="agt-s-seg" role="radiogroup" aria-labelledby="agt-s-lbl-go-mem">${goLimitButtons}</div>` +
        `</div>` +
        `</div>` +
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
        `</div>` +
        `</section>`
      );
    };

    const renderUpdatesBody = (): { headerBadge: string; body: string } => {
      const updateBusy = state.updatePhase !== 'idle';

      const versionDisplay = state.version ? `v${state.version}` : s.versionUnknown;
      const backupDisplay = state.backupVersion
        ? `${s.backupPrefix}: v${state.backupVersion}`
        : s.noBackup;
      const pendingUpdate = hasPendingUpdate(state.updateStatus);
      const latestVer = state.updateStatus?.latestVersion ?? null;
      const showApplyBtn = pendingUpdate;
      const lastCheckedLabel = `${s.lastCheckedPrefix}: ${formatRelativeCheckTime(
        state.updateStatus?.checkedAt ?? null,
        Date.now(),
        locale
      )}`;
      const versionMetaDisplay = `${lastCheckedLabel}${METRIC_GAP}${backupDisplay}`;
      const isDismissedInToolbar = Boolean(
        pendingUpdate &&
          latestVer &&
          state.updateStatus?.dismissedVersion === latestVer
      );

      const modeButtons = UPDATE_CHECK_MODES.map((mode) => {
        const selected = cfg.updates.mode === mode;
        return (
          `<button type="button" role="radio" class="agt-s-seg-btn" data-agt-update-mode="${mode}" ` +
          `aria-checked="${selected ? 'true' : 'false'}"${controlsDisabled ? ' disabled' : ''}>` +
          `${escHtml(s.updateCheckModes[mode])}</button>`
        );
      }).join('');

      const sectionUpdatePillHtml =
        pendingUpdate && latestVer
          ? `<span class="agt-s-update-pill" data-tone="update"><span class="agt-s-dot" aria-hidden="true"></span>${escHtml(
              s.updateAvailableBadge(latestVer)
            )}</span>`
          : state.updateStatus?.checkedAt && !pendingUpdate
            ? `<span class="agt-s-update-pill" data-tone="ok">${escHtml(s.upToDateBadge)}</span>`
            : '';

      const effectiveStatusText =
        state.updateStatusText ||
        (pendingUpdate && latestVer ? s.statusUpdateAvailable(latestVer) : '');
      const effectiveStatusTone = state.updateStatusText
        ? state.updateStatusTone
        : pendingUpdate
          ? 'warn'
          : 'neutral';

      const checkBtnLabel =
        state.updatePhase === 'checking' ? s.checkingUpdateBtn : s.checkUpdateBtn;
      const applyBtnLabel =
        state.updatePhase === 'applying'
          ? s.applyingUpdateBtn
          : state.updateProgress?.stage === 'error'
            ? s.retryUpdateBtn
            : s.applyUpdateBtn;
      const rollbackBtnLabel =
        state.updatePhase === 'rollingBack' ? s.rollingBackBtn : s.rollbackBtn;
      const updateProgressHtml = state.updateProgress
        ? renderSettingsUpdateProgressHtml(
            state.updateProgress,
            locale,
            s,
            state.updateStatusTone === 'ok' ? state.updateStatusText : '',
            state.updateReloadTimedOut
          )
        : '';

      const pendingNotes = pendingUpdate ? (state.updateStatus?.releaseNotes ?? []) : [];
      const pendingReleaseHref = safeGithubReleaseHref(state.updateStatus?.releaseUrl);
      const pendingNotesHeading =
        pendingNotes.length > 1 && state.version && latestVer
          ? s.changelogPendingRangeTitle(state.version, latestVer)
          : s.changelogPendingTitle(latestVer || pendingNotes[0]?.version || '');

      const pendingNotesHtml =
        pendingNotes.length > 0
          ? `<div class="agt-s-cl-pending">` +
            `<div class="agt-s-cl-pending-head">` +
            `<span class="agt-s-cl-pending-title">${escHtml(pendingNotesHeading)}</span>` +
            `<a class="agt-s-cl-link" href="${escHtml(pendingReleaseHref)}" target="_blank" rel="noopener noreferrer">${escHtml(
              s.changelogViewGithub
            )} ↗</a>` +
            `</div>` +
            `<div class="agt-s-cl-pending-body">` +
            pendingNotes
              .map((rel) =>
                renderChangelogReleaseBlockHtml(rel, {
                  locale,
                  badge: { text: s.changelogNewBadge, tone: 'new' },
                  compact: true,
                })
              )
              .join('') +
            `</div>` +
            `</div>`
          : '';

      const mergedHistory = mergeChangelogLists(pendingNotes, state.changelog);
      const pendingVersionSet = new Set(pendingNotes.map((r) => cleanVersionString(r.version)));
      const installedClean = state.version ? cleanVersionString(state.version) : null;

      const changelogHistoryBodyHtml = state.changelogOpen
        ? `<div class="agt-s-card agt-s-cl-card">` +
          (mergedHistory.length > 0
            ? `<div class="agt-s-cl-scroll">` +
              mergedHistory
                .map((rel) => {
                  const cleanVer = cleanVersionString(rel.version);
                  const badge = pendingVersionSet.has(cleanVer)
                    ? { text: s.changelogNewBadge, tone: 'new' as const }
                    : installedClean && cleanVer === installedClean
                      ? { text: s.changelogCurrentBadge, tone: 'current' as const }
                      : null;
                  return renderChangelogReleaseBlockHtml(rel, { locale, badge });
                })
                .join('') +
              `</div>`
            : `<div class="agt-s-cl-empty">${escHtml(
                rpcOk && (state.metaLoadState === 'idle' || state.metaLoadState === 'loading')
                  ? s.changelogLoading
                  : s.changelogEmpty
              )}</div>`) +
          `<div class="agt-s-cl-foot">` +
          `<a class="agt-s-cl-link" href="${escHtml(
            APP_META.releaseDownloadBaseUrl
          )}" target="_blank" rel="noopener noreferrer">${escHtml(s.changelogViewGithub)} ↗</a>` +
          `</div>` +
          `</div>`
        : '';

      const body =
        `<section class="agt-s-section">` +
        `<div class="agt-s-card">` +
        `<div class="agt-s-row">` +
        `<div class="agt-s-row-info">` +
        `<div class="agt-s-ver-line">` +
        `<span class="agt-s-row-label">${escHtml(s.versionLabel)}</span>` +
        `<span class="agt-s-badge">${escHtml(versionDisplay)}</span>` +
        (pendingUpdate && latestVer
          ? `<span class="agt-s-ver-arrow">→ v${escHtml(latestVer)}</span>`
          : '') +
        `</div>` +
        `<span class="agt-s-row-desc">${escHtml(versionMetaDisplay)}</span>` +
        `</div>` +
        `<div class="agt-s-row-control">` +
        (showApplyBtn
          ? `<button type="button" class="agt-s-btn" data-variant="primary" data-agt-cmd="update.apply"${
              !rpcOk || updateBusy ? ' disabled' : ''
            }>${escHtml(applyBtnLabel)}</button>`
          : '') +
        `<button type="button" class="agt-s-btn" data-agt-cmd="update.check"${
          !rpcOk || updateBusy ? ' disabled' : ''
        }>${escHtml(checkBtnLabel)}</button>` +
        (state.backupVersion
          ? `<button type="button" class="agt-s-btn" data-agt-cmd="update.rollback"${
              !rpcOk || updateBusy ? ' disabled' : ''
            }>${escHtml(rollbackBtnLabel)}</button>`
          : '') +
        `</div>` +
        `</div>` +
        `<div class="agt-s-row"${controlsDisabled ? ' data-disabled="true"' : ''}>` +
        `<div class="agt-s-row-info">` +
        `<span class="agt-s-row-label" id="agt-s-lbl-update-mode">${escHtml(
          s.updateCheckModeLabel
        )}</span>` +
        `<span class="agt-s-row-desc">${escHtml(
          s.updateCheckModeDescs[cfg.updates.mode]
        )}</span>` +
        `</div>` +
        `<div class="agt-s-row-control"><div class="agt-s-seg" role="radiogroup" aria-labelledby="agt-s-lbl-update-mode">${modeButtons}</div></div>` +
        `</div>` +
        (updateProgressHtml
          ? updateProgressHtml
          : effectiveStatusText
            ? `<div class="agt-s-status" data-tone="${effectiveStatusTone}">` +
              `<span>${escHtml(effectiveStatusText)}</span>` +
              (isDismissedInToolbar
                ? `<span class="agt-s-status-note">${escHtml(s.dismissedToolbarNote)}</span>`
                : '') +
              `</div>`
            : '') +
        pendingNotesHtml +
        `</div>` +
        `</section>` +
        `<div class="agt-s-advanced-wrap">` +
        `<button type="button" class="agt-s-advanced-btn" data-agt-cmd="toggle-changelog" aria-expanded="${
          state.changelogOpen ? 'true' : 'false'
        }">` +
        `<span>${escHtml(s.changelogToggleLabel)}</span>` +
        `<svg class="agt-s-chevron" viewBox="0 0 16 16" fill="none" aria-hidden="true">` +
        `<path d="M6 4l4 4-4 4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>` +
        `</svg>` +
        `</button>` +
        changelogHistoryBodyHtml +
        `</div>`;

      return { headerBadge: sectionUpdatePillHtml, body };
    };

    let headerBadgeHtml = '';
    let bodyHtml = '';
    let overlayHtml = '';
    switch (activeSection) {
      case 'general': {
        const general = renderGeneralBody();
        bodyHtml = general.body;
        overlayHtml = general.overlay;
        break;
      }
      case 'privacy':
        bodyHtml = renderPrivacyBody();
        break;
      case 'wallpaper': {
        const wallpaper = renderWallpaperBody();
        headerBadgeHtml = wallpaper.headerBadge;
        bodyHtml = wallpaper.body;
        break;
      }
      case 'ambient':
        bodyHtml = renderAmbientBody();
        break;
      case 'pet':
        bodyHtml = renderPetBody();
        break;
      case 'toolbar':
        bodyHtml = renderToolbarBody();
        break;
      case 'menu': {
        const menu = renderMenuBody();
        bodyHtml = menu.body;
        overlayHtml = menu.overlay;
        break;
      }
      case 'panels':
        bodyHtml = renderPanelsBody();
        break;
      case 'perf':
        bodyHtml = renderPerfBody();
        break;
      case 'connection':
        bodyHtml = renderConnectionBody();
        break;
      case 'updates': {
        const updates = renderUpdatesBody();
        headerBadgeHtml = updates.headerBadge;
        bodyHtml = updates.body;
        break;
      }
    }

    paneEl.innerHTML =
      `<div class="agt-s-container">` +
      `<div class="agt-s-header">` +
      `<div class="agt-s-header-row">` +
      `<div class="agt-s-header-title-wrap">` +
      `<h2 class="agt-s-title">${escHtml(sectionMeta.title)}</h2>` +
      headerBadgeHtml +
      `</div>` +
      `<span class="agt-s-save-pill" data-state="${state.saveIndicator}">${escHtml(savePillText)}</span>` +
      `</div>` +
      `<p class="agt-s-subtitle">${escHtml(sectionMeta.subtitle)}</p>` +
      `</div>` +
      (!rpcOk ? `<div class="agt-s-banner">${escHtml(s.rpcUnavailableBanner)}</div>` : '') +
      (state.errorBanner
        ? `<div class="agt-s-banner" data-tone="error">${escHtml(state.errorBanner)}</div>`
        : '') +
      bodyHtml +
      `</div>` +
      overlayHtml;

    const nextScrollTop = options.resetScroll ? 0 : scrollBefore;
    if (nextScrollTop > 0 || scrollBefore > 0) {
      paneEl.scrollTop = nextScrollTop;
    }
  };

  const positionSelectMenu = (trigger: HTMLElement | null) => {
    selectMenuDir = 'down';
    selectMenuStyle = '';
    if (!trigger || !paneEl) return;
    try {
      const paneRect = paneEl.getBoundingClientRect();
      const rect = trigger.getBoundingClientRect();
      if (
        !Number.isFinite(paneRect.left) ||
        !Number.isFinite(paneRect.top) ||
        !Number.isFinite(paneRect.bottom) ||
        !Number.isFinite(rect.right) ||
        !Number.isFinite(rect.bottom) ||
        !Number.isFinite(rect.top) ||
        !Number.isFinite(rect.width)
      ) {
        return;
      }
      const menuW = Math.max(Math.round(rect.width), 132);
      const paneW = paneEl.clientWidth > 0 ? paneEl.clientWidth : Math.round(paneRect.width || 640);
      const scrollLeft = paneEl.scrollLeft || 0;
      const scrollTop = paneEl.scrollTop || 0;
      const rawLeft = Math.round(rect.right - paneRect.left + scrollLeft - menuW);
      const left = Math.max(8, Math.min(Math.max(8, paneW - menuW - 8), rawLeft));
      const spaceBelow = paneRect.bottom - rect.bottom;
      const spaceAbove = rect.top - paneRect.top;
      if (spaceBelow < 96 && spaceAbove > 96) {
        selectMenuDir = 'up';
        const top = Math.max(8, Math.round(rect.top - paneRect.top + scrollTop - 6));
        selectMenuStyle = `left:${left}px;top:${top}px;min-width:${menuW}px;`;
      } else {
        selectMenuDir = 'down';
        const top = Math.max(8, Math.round(rect.bottom - paneRect.top + scrollTop + 6));
        selectMenuStyle = `left:${left}px;top:${top}px;min-width:${menuW}px;`;
      }
    } catch {
      selectMenuStyle = '';
    }
  };

  const closeSelectMenu = (options: { rerender?: boolean; focusTrigger?: boolean } = {}) => {
    const prevMenu = openSelectMenu;
    if (!prevMenu) return;
    openSelectMenu = null;
    if (options.rerender !== false && (activeSection === 'general' || activeSection === 'menu')) {
      renderPane();
      if (options.focusTrigger) {
        const triggerSel =
          prevMenu === 'currency'
            ? '[data-agt-currency-trigger]'
            : prevMenu === 'editor'
              ? '[data-agt-editor-trigger]'
              : '[data-agt-lang-trigger]';
        paneEl?.querySelector<HTMLButtonElement>(triggerSel)?.focus();
      }
    }
  };

  const loadDetectedEditors = async (force = false) => {
    if (!isDaemonRpcAvailable()) return;
    if (!force && (state.editorsLoaded || state.editorsRefreshing)) return;
    const seq = ++editorScanSeq;
    state.editorsRefreshing = true;
    if (activeSection === 'menu') renderPane();
    try {
      const res = await callDaemon('file.listEditors', force ? { force: true } : undefined);
      if (isStale() || seq !== editorScanSeq) return;
      state.detectedEditors = Array.isArray(res?.editors) ? res.editors : [];
      state.editorsLoaded = true;
    } catch {
      // Leave previous list intact if daemon RPC fails transiently.
    } finally {
      if (!isStale() && seq === editorScanSeq) {
        state.editorsRefreshing = false;
        if (activeSection === 'menu') renderPane();
      }
    }
  };

  const applyActiveSection = (
    next: SettingsSectionId | null,
    options: { resetScroll?: boolean } = {}
  ) => {
    const prev = activeSection;
    if (prev !== next) {
      openSelectMenu = null;
    }
    if (prev !== next && (prev === 'wallpaper' || next === null)) {
      getWallpaper()?.setModalPeek(false);
      isDraggingWallpaperSlider = false;
    }
    activeSection = next;
    const isOpen = next !== null;
    if (currentRightCol) {
      if (isOpen) currentRightCol.setAttribute('data-agt-settings-active', 'true');
      else currentRightCol.removeAttribute('data-agt-settings-active');
    }
    if (currentSidebar) {
      if (isOpen) currentSidebar.setAttribute('data-agt-settings-nav-active', 'true');
      else currentSidebar.removeAttribute('data-agt-settings-nav-active');
    }
    if (paneEl) {
      paneEl.setAttribute('data-visible', isOpen ? 'true' : 'false');
      if (next) paneEl.setAttribute('data-agt-section', next);
      else paneEl.removeAttribute('data-agt-section');
    }
    if (isOpen) {
      renderPane({ resetScroll: options.resetScroll });
      if (next === 'menu' && !state.editorsLoaded && !state.editorsRefreshing) {
        void loadDetectedEditors(false);
      }
    }
    renderNav();
    persistUiState();
  };

  let silentUpdateCheckInFlight = false;
  const updateStatusSignature = (st: UpdateStatusSnapshot | null): string =>
    st
      ? `${st.currentVersion ?? ''}|${st.latestVersion ?? ''}|${st.updateAvailable ? 1 : 0}|${st.hashChanged ? 1 : 0}|${st.checkedAt ?? ''}|${st.dismissedVersion ?? ''}|${st.releaseNotes?.length ?? 0}`
      : '';

  const triggerSilentUpdateCheck = () => {
    if (silentUpdateCheckInFlight || state.updatePhase !== 'idle' || !isDaemonRpcAvailable()) return;
    silentUpdateCheckInFlight = true;
    void callDaemon('update.check', { silent: true })
      .then((res) => {
        if (isStale() || !res.ok || state.updatePhase !== 'idle') return;
        const nextStatus: UpdateStatusSnapshot = {
          currentVersion: res.currentVersion,
          latestVersion: res.latestVersion,
          updateAvailable: res.updateAvailable,
          hashChanged: res.hashChanged,
          releaseUrl: res.releaseUrl,
          checkedAt: res.checkedAt,
          dismissedVersion: res.dismissedVersion,
          ...(res.releaseNotes?.length ? { releaseNotes: res.releaseNotes } : {}),
        };
        const prevSig = updateStatusSignature(state.updateStatus);
        const nextSig = updateStatusSignature(nextStatus);
        if (res.currentVersion) state.version = res.currentVersion;
        if (nextSig === prevSig) return;
        state.updateStatus = nextStatus;
        emitLocalUpdateStatus(nextStatus);
        renderNav();
        if (activeSection === 'updates') {
          renderPane();
        }
      })
      .catch(() => {
        // Silent checks never surface transient network errors in the Settings UI.
      })
      .finally(() => {
        silentUpdateCheckInFlight = false;
      });
  };

  const loadRemoteMetadata = async (allowRetry = false) => {
    if (!isDaemonRpcAvailable()) return;
    if (state.metaLoadState === 'loading' || state.metaLoadState === 'loaded') return;
    if (state.metaLoadState === 'failed' && !allowRetry) return;
    const startConfigSeq = configOpSeq;
    const startWpSeq = wallpaperOpSeq;
    state.metaLoadState = 'loading';
    try {
      const res = await callDaemon('config.get');
      if (isStale()) return;
      state.metaLoadState = 'loaded';
      const remoteCfg = normalizeConfig(res.config);
      const prevConfigJson = JSON.stringify(state.config);
      const prevWpSig = `${JSON.stringify(state.config.wallpaper)}\0${state.wallpaperMedia?.hash ?? ''}`;
      const prevMetaSig = `${state.version ?? ''}|${state.backupVersion ?? ''}|${updateStatusSignature(
        state.updateStatus
      )}|${state.changelog.length}`;
      const canSyncCore = configOpSeq === startConfigSeq && configPendingOps === 0;
      const canSyncWp =
        wallpaperOpSeq === startWpSeq && wallpaperPendingOps === 0 && !state.wallpaperUploading;
      if (canSyncCore) {
        const preservedWp = canSyncWp ? remoteCfg.wallpaper : state.config.wallpaper;
        state.config = { ...remoteCfg, wallpaper: preservedWp };
        lastConfirmedConfig = structuredClone(state.config);
        state.cnyRateDraft = formatExchangeRate(state.config.currency.cnyRate);
        state.cdpPortDraft = String(state.config.cdp.fallbackPort);
        state.cdpPathDraft = state.config.cdp.portFile;
        state.customEditorDraft = state.config.menu.customEditorCommand;
      } else if (canSyncWp) {
        state.config.wallpaper = remoteCfg.wallpaper;
        lastConfirmedConfig.wallpaper = structuredClone(remoteCfg.wallpaper);
      }
      state.version = res.version;
      state.backupVersion = res.backupVersion;
      state.updateStatus = res.updateStatus;
      state.changelog = Array.isArray(res.changelog) ? res.changelog : [];
      const nextMetaSig = `${state.version ?? ''}|${state.backupVersion ?? ''}|${updateStatusSignature(
        state.updateStatus
      )}|${state.changelog.length}`;
      const statusChanged =
        updateStatusSignature(res.updateStatus) !== updateStatusSignature(getLatestUpdateStatus());
      if (statusChanged) {
        emitLocalUpdateStatus(res.updateStatus);
      }
      let wpChanged = false;
      if (canSyncWp) {
        state.wallpaperMedia = res.wallpaperMedia ?? null;
        const nextWpSig = `${JSON.stringify(state.config.wallpaper)}\0${state.wallpaperMedia?.hash ?? ''}`;
        wpChanged = nextWpSig !== prevWpSig;
        if (wpChanged) {
          emitLocalWallpaperState({
            config: state.config.wallpaper,
            media: state.wallpaperMedia,
          });
        }
      }
      const configChanged = JSON.stringify(state.config) !== prevConfigJson;
      const metaChanged = nextMetaSig !== prevMetaSig;
      if (configChanged || metaChanged) {
        renderNav();
      }
      if (
        configChanged ||
        (activeSection === 'updates' && metaChanged) ||
        (activeSection === 'wallpaper' && wpChanged)
      ) {
        renderPane();
      }
    } catch {
      if (!isStale()) {
        // Stay in 'failed' state so we never auto-loop requests; only explicit user click retries.
        state.metaLoadState = 'failed';
      }
    }
  };

  const updateToggleInPlace = (key: string, checked: boolean): boolean => {
    if (!paneEl || typeof paneEl.querySelector !== 'function') return false;
    const btn = paneEl.querySelector<HTMLButtonElement>(`[data-agt-toggle="${key}"]`);
    if (!btn) return false;
    btn.setAttribute('aria-checked', checked ? 'true' : 'false');
    return true;
  };

  const updateRadioGroupInPlace = (
    attr: string,
    activeVal: string,
    descUpdate?: { labelId: string; text: string }
  ): boolean => {
    if (!paneEl || typeof paneEl.querySelectorAll !== 'function') return false;
    const btns = paneEl.querySelectorAll<HTMLButtonElement>(`[${attr}]`);
    if (!btns || btns.length === 0) return false;
    for (const btn of Array.from(btns)) {
      btn.setAttribute('aria-checked', btn.getAttribute(attr) === activeVal ? 'true' : 'false');
    }
    if (descUpdate && typeof paneEl.querySelector === 'function') {
      const labelEl = paneEl.querySelector<HTMLElement>(`#${descUpdate.labelId}`);
      const descEl = labelEl?.parentElement?.querySelector<HTMLElement>('.agt-s-row-desc');
      if (descEl) descEl.textContent = descUpdate.text;
    }
    return true;
  };

  const updateAmbientThemeSelectionInPlace = (choice: AmbientThemeChoice): boolean => {
    if (!paneEl || typeof paneEl.querySelectorAll !== 'function') return false;
    const btns = paneEl.querySelectorAll<HTMLButtonElement>('[data-agt-amb-theme]');
    if (!btns || btns.length === 0) return false;
    const isAuto = choice === 'auto';
    const autoResolvedId = isAuto ? resolveAmbientTheme('auto') : null;
    for (const btn of Array.from(btns)) {
      const id = btn.getAttribute('data-agt-amb-theme');
      btn.setAttribute('aria-checked', !isAuto && id === choice ? 'true' : 'false');
      if (isAuto && id === autoResolvedId) {
        btn.setAttribute('data-auto-active', 'true');
      } else {
        btn.removeAttribute('data-auto-active');
      }
    }
    if (typeof paneEl.querySelector === 'function') {
      const grid = paneEl.querySelector<HTMLElement>('.agt-s-amb-grid');
      grid?.setAttribute('data-auto', isAuto ? 'true' : 'false');
      const autoSwitch = paneEl.querySelector<HTMLButtonElement>('[data-agt-toggle="ambient.auto"]');
      autoSwitch?.setAttribute('aria-checked', isAuto ? 'true' : 'false');
      const autoLabel = paneEl.querySelector<HTMLElement>('#agt-s-lbl-ambient-auto');
      const autoDesc = autoLabel?.parentElement?.querySelector<HTMLElement>('.agt-s-row-desc');
      if (autoDesc) {
        const locale = resolveSettingsLocale(state.config);
        const resolvedMeta = autoResolvedId ? getAmbientThemeMeta(autoResolvedId) : null;
        const resolvedName = resolvedMeta
          ? locale === 'zh'
            ? resolvedMeta.nameZh
            : resolvedMeta.nameEn
          : '';
        autoDesc.textContent = getStrings().ambientAutoDesc(isAuto ? resolvedName : '');
      }
    }
    return true;
  };

  const updateAmbientGroupInPlace = (): boolean => {
    if (
      !paneEl ||
      typeof paneEl.querySelector !== 'function' ||
      typeof paneEl.querySelectorAll !== 'function'
    ) {
      return false;
    }
    const grid = paneEl.querySelector<HTMLElement>('.agt-s-amb-grid');
    const tabs = paneEl.querySelectorAll<HTMLButtonElement>('[data-agt-amb-group]');
    if (!grid || !tabs || tabs.length === 0) return false;
    for (const tab of Array.from(tabs)) {
      tab.setAttribute(
        'data-active',
        tab.getAttribute('data-agt-amb-group') === state.ambientGroupFilter ? 'true' : 'false'
      );
    }
    const locale = resolveSettingsLocale(state.config);
    const disabled = !isDaemonRpcAvailable() || !state.config.ambient.enabled;
    grid.innerHTML = renderAmbientThemeCardsHtml(locale, state.config.ambient, disabled);
    return true;
  };

  const updateSavePillOnly = () => {
    const pill = paneEl?.querySelector<HTMLElement>('.agt-s-save-pill');
    if (!pill) return;
    const s = getStrings();
    pill.setAttribute('data-state', state.saveIndicator);
    pill.textContent =
      state.saveIndicator === 'preview'
        ? s.wallpaperPreviewingHint
        : state.saveIndicator === 'saving'
          ? s.savingHint
          : state.saveIndicator === 'saved'
            ? s.savedHint
            : '';
  };

  const scheduleSavedPillClear = () => {
    clearSavedPillTimer();
    savedPillTimer = setTimeout(() => {
      savedPillTimer = null;
      if (isStale()) return;
      state.saveIndicator = 'idle';
      updateSavePillOnly();
    }, 1500);
  };

  const updateWallpaperMiniPreviewInPlace = () => {
    if (!paneEl) return;
    const wp = state.config.wallpaper;
    const opacityPct = Math.round(wp.opacity * 100);
    const scrimPct = Math.round(wp.scrim * 100);
    const surfacePct = Math.round(wp.surfaceOpacity * 100);

    const previewEl = paneEl.querySelector<HTMLElement>('.agt-s-wp-preview');
    if (previewEl) {
      previewEl.setAttribute('data-fit', wp.fit);
      previewEl.setAttribute('data-card', wp.replyCard ? '1' : '0');
      previewEl.style.setProperty('--agt-wp-opacity', String(wp.opacity));
      previewEl.style.setProperty('--agt-wp-filter', wp.blurPx > 0 ? `blur(${wp.blurPx}px)` : 'none');
      previewEl.style.setProperty('--agt-wp-fit', wp.fit === 'tile' ? 'cover' : wp.fit);
      previewEl.style.setProperty('--agt-wp-scrim', String(wp.scrim));
      previewEl.style.setProperty('--agt-wp-preview-surface', `${surfacePct}%`);
      const tileEl = previewEl.querySelector<HTMLElement>('.agt-s-wp-preview-tile');
      if (tileEl) {
        tileEl.style.backgroundImage =
          wp.fit === 'tile' && state.wallpaperPreviewUrl
            ? `url("${state.wallpaperPreviewUrl.replace(/["\\]/g, '\\$&')}")`
            : '';
      }
    }
    const opVal = paneEl.querySelector<HTMLElement>('[data-agt-wp-val="opacity"]');
    if (opVal) opVal.textContent = `${opacityPct}%`;
    const blurVal = paneEl.querySelector<HTMLElement>('[data-agt-wp-val="blurPx"]');
    if (blurVal) blurVal.textContent = `${wp.blurPx}px`;
    const scrimVal = paneEl.querySelector<HTMLElement>('[data-agt-wp-val="scrim"]');
    if (scrimVal) scrimVal.textContent = `${scrimPct}%`;
    const surfaceVal = paneEl.querySelector<HTMLElement>('[data-agt-wp-val="surfaceOpacity"]');
    if (surfaceVal) surfaceVal.textContent = `${surfacePct}%`;
    const codeMock = paneEl.querySelector<HTMLElement>('.agt-s-wp-mock-code');
    if (codeMock) codeMock.textContent = `const opacity = ${wp.opacity.toFixed(2)};`;

    const resetBtn = paneEl.querySelector<HTMLButtonElement>('[data-agt-cmd="wp-reset"]');
    if (resetBtn) {
      resetBtn.disabled =
        !isDaemonRpcAvailable() ||
        state.wallpaperUploading ||
        !state.wallpaperMedia ||
        isDefaultWallpaperVisualParams(wp);
    }
  };

  const submitWallpaperPatch = async (
    patch: Partial<WallpaperConfig>,
    options: { silentRerender?: boolean } = {}
  ) => {
    if (!isDaemonRpcAvailable()) return;
    const seq = ++wallpaperOpSeq;
    wallpaperPendingOps += 1;
    const prevWp = { ...state.config.wallpaper };
    state.config.wallpaper = normalizeWallpaperConfig({ ...state.config.wallpaper, ...patch });
    const optimisticWpJson = JSON.stringify(state.config.wallpaper);
    const hadError = Boolean(state.wallpaperError);
    state.wallpaperError = '';
    state.saveIndicator = 'saving';
    clearSavedPillTimer();
    getWallpaper()?.preview(state.config.wallpaper);

    if (options.silentRerender && !hadError) {
      updateSavePillOnly();
      updateWallpaperMiniPreviewInPlace();
    } else {
      renderPane();
    }

    try {
      const snapshot = await callDaemon('wallpaper.update', patch);
      if (isStale() || seq !== wallpaperOpSeq) return;
      const confirmedWp = normalizeWallpaperConfig(snapshot.config);
      const prevMediaHash = state.wallpaperMedia?.hash ?? '';
      const nextMediaHash = snapshot.media?.hash ?? '';
      const changedFromOptimistic =
        JSON.stringify(confirmedWp) !== optimisticWpJson || nextMediaHash !== prevMediaHash;
      state.config.wallpaper = confirmedWp;
      lastConfirmedConfig.wallpaper = structuredClone(confirmedWp);
      state.wallpaperMedia = snapshot.media;
      getWallpaper()?.applySnapshot(snapshot);
      state.saveIndicator = 'saved';
      if (changedFromOptimistic) {
        renderPane();
      } else {
        updateSavePillOnly();
        updateWallpaperMiniPreviewInPlace();
      }
      scheduleSavedPillClear();
    } catch (err) {
      if (isStale() || seq !== wallpaperOpSeq) return;
      state.config.wallpaper = prevWp;
      getWallpaper()?.preview(prevWp);
      state.saveIndicator = 'idle';
      state.wallpaperError = err instanceof Error ? err.message : String(err);
      renderPane();
    } finally {
      wallpaperPendingOps = Math.max(0, wallpaperPendingOps - 1);
    }
  };

  const handleWallpaperFile = async (file: File) => {
    if (!isDaemonRpcAvailable() || state.wallpaperUploading) return;
    const s = getStrings();
    const seq = ++wallpaperOpSeq;
    wallpaperPendingOps += 1;
    state.wallpaperUploading = true;
    state.wallpaperError = '';
    state.saveIndicator = 'saving';
    clearSavedPillTimer();
    renderPane();

    let localBlobUrl = '';
    try {
      const prepared = await prepareWallpaperUpload(file);
      if (isStale() || seq !== wallpaperOpSeq) {
        if (prepared.ok) URL.revokeObjectURL(prepared.data.localBlobUrl);
        return;
      }
      if (!prepared.ok) {
        state.wallpaperUploading = false;
        state.saveIndicator = 'idle';
        state.wallpaperError = s.wallpaperErrors[prepared.code] || s.wallpaperErrors['decode-failed'];
        renderPane();
        return;
      }
      localBlobUrl = prepared.data.localBlobUrl;

      const res = await callDaemon('wallpaper.upload', {
        filename: prepared.data.filename,
        mimeType: prepared.data.mimeType,
        width: prepared.data.width,
        height: prepared.data.height,
        base64: prepared.data.base64,
      });
      if (isStale() || seq !== wallpaperOpSeq) {
        URL.revokeObjectURL(localBlobUrl);
        return;
      }
      state.wallpaperUploading = false;
      if (!res.ok) {
        URL.revokeObjectURL(localBlobUrl);
        state.saveIndicator = 'idle';
        state.wallpaperError = s.wallpaperErrors[res.code] || res.error || s.wallpaperErrors['io-failed'];
        renderPane();
        return;
      }

      if (res.snapshot.media) {
        seedWallpaperBlobCache(
          res.snapshot.media.hash,
          localBlobUrl,
          res.snapshot.media.mimeType,
          prepared.data.dataUrl
        );
        state.wallpaperPreviewUrl = localBlobUrl;
      } else {
        URL.revokeObjectURL(localBlobUrl);
      }
      localBlobUrl = '';

      state.config.wallpaper = normalizeWallpaperConfig(res.snapshot.config);
      state.wallpaperMedia = res.snapshot.media;
      state.wallpaperError = '';
      getWallpaper()?.applySnapshot(res.snapshot);
      state.saveIndicator = 'saved';
      renderPane();
      scheduleSavedPillClear();
    } catch (err) {
      if (localBlobUrl) {
        try {
          URL.revokeObjectURL(localBlobUrl);
        } catch {}
      }
      if (isStale() || seq !== wallpaperOpSeq) return;
      state.wallpaperUploading = false;
      state.saveIndicator = 'idle';
      state.wallpaperError = err instanceof Error ? err.message : s.wallpaperErrors['io-failed'];
      renderPane();
    } finally {
      wallpaperPendingOps = Math.max(0, wallpaperPendingOps - 1);
    }
  };

  const handleWallpaperClear = async () => {
    if (!isDaemonRpcAvailable() || state.wallpaperUploading) return;
    const seq = ++wallpaperOpSeq;
    wallpaperPendingOps += 1;
    state.wallpaperUploading = true;
    state.wallpaperError = '';
    state.saveIndicator = 'saving';
    clearSavedPillTimer();
    renderPane();

    try {
      const snapshot = await callDaemon('wallpaper.clear');
      if (isStale() || seq !== wallpaperOpSeq) return;
      state.wallpaperUploading = false;
      state.config.wallpaper = normalizeWallpaperConfig(snapshot.config);
      state.wallpaperMedia = null;
      state.wallpaperPreviewUrl = '';
      getWallpaper()?.applySnapshot(snapshot);
      state.saveIndicator = 'saved';
      renderPane();
      scheduleSavedPillClear();
    } catch (err) {
      if (isStale() || seq !== wallpaperOpSeq) return;
      state.wallpaperUploading = false;
      state.saveIndicator = 'idle';
      state.wallpaperError = err instanceof Error ? err.message : String(err);
      renderPane();
    } finally {
      wallpaperPendingOps = Math.max(0, wallpaperPendingOps - 1);
    }
  };

  const openWallpaperFilePicker = () => {
    if (!isDaemonRpcAvailable() || state.wallpaperUploading || isStale()) return;
    if (!wpFileInput || !wpFileInput.isConnected) {
      document.getElementById('agt-wp-file-input')?.remove();
      const input = document.createElement('input');
      input.id = 'agt-wp-file-input';
      input.type = 'file';
      input.className = 'agt-s-wp-file-input';
      input.accept = WALLPAPER_ACCEPT_ATTR;
      input.tabIndex = -1;
      input.setAttribute('aria-hidden', 'true');
      input.setAttribute('data-agt-i18n-ignore', 'true');
      input.addEventListener('change', () => {
        if (isStale()) return;
        const file = input.files?.[0];
        if (file) {
          void handleWallpaperFile(file);
        }
      });
      document.body?.appendChild(input);
      wpFileInput = input;
    }
    wpFileInput.value = '';
    wpFileInput.click();
  };

  const handleCurrencyRateRefresh = async (showSavedPill: boolean) => {
    if (state.currencyRefreshing || !isDaemonRpcAvailable()) return;
    const seq = ++currencyRefreshSeq;
    state.currencyRefreshing = true;
    state.currencyRefreshError = '';
    renderPane();

    try {
      const res = await callDaemon('currency.refreshRate', undefined);
      if (isStale() || seq !== currencyRefreshSeq) return;
      state.currencyRefreshing = false;
      state.config.currency = res.currency;
      state.cnyRateDraft = formatExchangeRate(res.currency.cnyRate);
      if (!res.ok) {
        state.currencyRefreshError = getStrings().currencyRateFetchFailed;
      } else {
        state.currencyRefreshError = '';
        if (showSavedPill) {
          state.saveIndicator = 'saved';
          scheduleSavedPillClear();
        }
      }
      renderPane();
    } catch {
      if (isStale() || seq !== currencyRefreshSeq) return;
      state.currencyRefreshing = false;
      state.currencyRefreshError = getStrings().currencyRateFetchFailed;
      renderPane();
    }
  };

  const submitConfigPatch = async (
    patch: ConfigPatch,
    options: { silentRerender?: boolean } = {}
  ) => {
    if (!isDaemonRpcAvailable()) return;
    const seq = ++configOpSeq;
    configPendingOps += 1;
    const optimisticJson = JSON.stringify(state.config);
    const hadErrorBanner = Boolean(state.errorBanner);
    state.saveIndicator = 'saving';
    state.errorBanner = '';
    clearSavedPillTimer();
    persistUiState();
    if (options.silentRerender && !hadErrorBanner) {
      updateSavePillOnly();
    } else {
      if (patch.i18n !== undefined) {
        renderNav();
      }
      renderPane();
    }

    try {
      const res = await callDaemon('config.update', patch);
      if (isStale()) return;
      const confirmed = normalizeConfig(res.config);
      if (seq !== configOpSeq) return;
      lastConfirmedConfig = structuredClone(confirmed);
      const needsSyncRender = JSON.stringify(confirmed) !== optimisticJson;
      state.config = confirmed;
      getAmbient()?.setConfig(state.config.ambient);
      getPet()?.setConfig(state.config.pet);
      applyPrivacyMaskAttrs({
        maskProjectNames: state.config.sidebar.maskProjectNames,
        maskConversationTitles: state.config.sidebar.maskConversationTitles,
      });
      emitLocalPerfReliefOptions({
        idleAutoGc: state.config.perf.idleAutoGc,
      });
      emitLocalLiveConfig(extractLiveConfigSnapshot(state.config));
      if (needsSyncRender || patch.currency !== undefined) {
        state.cnyRateDraft = formatExchangeRate(state.config.currency.cnyRate);
      }
      if (needsSyncRender || patch.cdp?.fallbackPort !== undefined) {
        state.cdpPortDraft = String(state.config.cdp.fallbackPort);
      }
      if (needsSyncRender || patch.cdp?.portFile !== undefined) {
        state.cdpPathDraft = state.config.cdp.portFile;
      }
      if (needsSyncRender || patch.menu?.customEditorCommand !== undefined) {
        state.customEditorDraft = state.config.menu.customEditorCommand;
      }
      state.saveIndicator = 'saved';
      renderNav();
      if (needsSyncRender) {
        renderPane();
      } else {
        updateSavePillOnly();
      }
      scheduleSavedPillClear();
      if (
        patch.currency?.code === 'cny' &&
        shouldAutoRefreshCurrencyRate(state.config.currency, Date.now())
      ) {
        void handleCurrencyRateRefresh(false);
      }
    } catch (err) {
      if (isStale() || seq !== configOpSeq) return;
      state.config = structuredClone(lastConfirmedConfig);
      getAmbient()?.setConfig(state.config.ambient);
      getPet()?.setConfig(state.config.pet);
      applyPrivacyMaskAttrs({
        maskProjectNames: state.config.sidebar.maskProjectNames,
        maskConversationTitles: state.config.sidebar.maskConversationTitles,
      });
      emitLocalPerfReliefOptions({
        idleAutoGc: state.config.perf.idleAutoGc,
      });
      emitLocalLiveConfig(extractLiveConfigSnapshot(state.config));
      state.cnyRateDraft = formatExchangeRate(state.config.currency.cnyRate);
      state.cdpPortDraft = String(state.config.cdp.fallbackPort);
      state.cdpPathDraft = state.config.cdp.portFile;
      state.customEditorDraft = state.config.menu.customEditorCommand;
      state.saveIndicator = 'idle';
      state.errorBanner = err instanceof Error ? err.message : String(err);
      renderNav();
      renderPane();
    } finally {
      configPendingOps = Math.max(0, configPendingOps - 1);
    }
  };

  const handleToggleKey = (key: string) => {
    const cfg = state.config;
    switch (key) {
      case 'i18n.enabled':
        cfg.i18n.enabled = !cfg.i18n.enabled;
        renderNav();
        void submitConfigPatch({ i18n: { enabled: cfg.i18n.enabled } });
        return;
      case 'wallpaper.enabled':
        void submitWallpaperPatch({ enabled: !cfg.wallpaper.enabled });
        return;
      case 'wallpaper.replyCard': {
        const nextVal = !cfg.wallpaper.replyCard;
        const patched = updateToggleInPlace(key, nextVal);
        void submitWallpaperPatch({ replyCard: nextVal }, { silentRerender: patched });
        return;
      }
      case 'ambient.enabled':
        cfg.ambient.enabled = !cfg.ambient.enabled;
        getAmbient()?.setConfig(cfg.ambient);
        void submitConfigPatch({ ambient: { enabled: cfg.ambient.enabled } });
        return;
      case 'ambient.auto': {
        const nextTheme: AmbientThemeChoice =
          cfg.ambient.theme === 'auto'
            ? (lastManualAmbientTheme ?? resolveAmbientTheme('auto'))
            : 'auto';
        if (cfg.ambient.theme !== 'auto') {
          lastManualAmbientTheme = cfg.ambient.theme;
        }
        cfg.ambient.theme = nextTheme;
        getAmbient()?.setConfig(cfg.ambient);
        const patched = updateAmbientThemeSelectionInPlace(nextTheme);
        void submitConfigPatch({ ambient: { theme: nextTheme } }, { silentRerender: patched });
        return;
      }
      case 'ambient.corners': {
        cfg.ambient.corners = !cfg.ambient.corners;
        getAmbient()?.setConfig(cfg.ambient);
        const patched = updateToggleInPlace(key, cfg.ambient.corners);
        void submitConfigPatch({ ambient: { corners: cfg.ambient.corners } }, { silentRerender: patched });
        return;
      }
      case 'ambient.petLink': {
        cfg.ambient.petLink = !cfg.ambient.petLink;
        getAmbient()?.setConfig(cfg.ambient);
        const patched = updateToggleInPlace(key, cfg.ambient.petLink);
        void submitConfigPatch({ ambient: { petLink: cfg.ambient.petLink } }, { silentRerender: patched });
        return;
      }
      case 'ambient.hideNativeHoliday': {
        cfg.ambient.hideNativeHoliday = !cfg.ambient.hideNativeHoliday;
        getAmbient()?.setConfig(cfg.ambient);
        const patched = updateToggleInPlace(key, cfg.ambient.hideNativeHoliday);
        void submitConfigPatch(
          { ambient: { hideNativeHoliday: cfg.ambient.hideNativeHoliday } },
          { silentRerender: patched }
        );
        return;
      }
      case 'ambient.eventFx': {
        cfg.ambient.eventFx = !cfg.ambient.eventFx;
        getAmbient()?.setConfig(cfg.ambient);
        const patched = updateToggleInPlace(key, cfg.ambient.eventFx);
        void submitConfigPatch(
          { ambient: { eventFx: cfg.ambient.eventFx } },
          { silentRerender: patched }
        );
        return;
      }
      case 'pet.enabled':
        cfg.pet.enabled = !cfg.pet.enabled;
        getPet()?.setConfig(cfg.pet);
        void submitConfigPatch({ pet: { enabled: cfg.pet.enabled } });
        return;
      case 'pet.glow': {
        cfg.pet.glow = !cfg.pet.glow;
        getPet()?.setConfig(cfg.pet);
        const patched = updateToggleInPlace(key, cfg.pet.glow);
        void submitConfigPatch({ pet: { glow: cfg.pet.glow } }, { silentRerender: patched });
        return;
      }
      case 'pet.toast': {
        cfg.pet.toast = !cfg.pet.toast;
        getPet()?.setConfig(cfg.pet);
        const patched = updateToggleInPlace(key, cfg.pet.toast);
        void submitConfigPatch({ pet: { toast: cfg.pet.toast } }, { silentRerender: patched });
        return;
      }
      case 'pet.interact': {
        cfg.pet.interact = !cfg.pet.interact;
        getPet()?.setConfig(cfg.pet);
        const patched = updateToggleInPlace(key, cfg.pet.interact);
        void submitConfigPatch({ pet: { interact: cfg.pet.interact } }, { silentRerender: patched });
        return;
      }
      case 'pet.nightEaster': {
        cfg.pet.nightEaster = !cfg.pet.nightEaster;
        getPet()?.setConfig(cfg.pet);
        const patched = updateToggleInPlace(key, cfg.pet.nightEaster);
        void submitConfigPatch({ pet: { nightEaster: cfg.pet.nightEaster } }, { silentRerender: patched });
        return;
      }
      case 'toolbar.enabled':
        cfg.toolbar.enabled = !cfg.toolbar.enabled;
        void submitConfigPatch({ toolbar: { enabled: cfg.toolbar.enabled } });
        return;
      case 'toolbar.context': {
        cfg.toolbar.context = !cfg.toolbar.context;
        const patched = updateToggleInPlace(key, cfg.toolbar.context);
        void submitConfigPatch({ toolbar: { context: cfg.toolbar.context } }, { silentRerender: patched });
        return;
      }
      case 'toolbar.quota':
        cfg.toolbar.quota = !cfg.toolbar.quota;
        void submitConfigPatch({ toolbar: { quota: cfg.toolbar.quota } });
        return;
      case 'toolbar.showOtherPools': {
        cfg.toolbar.showOtherPools = !cfg.toolbar.showOtherPools;
        const patched = updateToggleInPlace(key, cfg.toolbar.showOtherPools);
        void submitConfigPatch(
          { toolbar: { showOtherPools: cfg.toolbar.showOtherPools } },
          { silentRerender: patched }
        );
        return;
      }
      case 'toolbar.actions': {
        cfg.toolbar.actions = !cfg.toolbar.actions;
        const patched = updateToggleInPlace(key, cfg.toolbar.actions);
        void submitConfigPatch({ toolbar: { actions: cfg.toolbar.actions } }, { silentRerender: patched });
        return;
      }
      case 'inputAssist.enabled':
        cfg.inputAssist.enabled = !cfg.inputAssist.enabled;
        void submitConfigPatch({ inputAssist: { enabled: cfg.inputAssist.enabled } });
        return;
      case 'inputAssist.imageCompress': {
        cfg.inputAssist.imageCompress = !cfg.inputAssist.imageCompress;
        const patched = updateToggleInPlace(key, cfg.inputAssist.imageCompress);
        void submitConfigPatch(
          { inputAssist: { imageCompress: cfg.inputAssist.imageCompress } },
          { silentRerender: patched }
        );
        return;
      }
      case 'inputAssist.pasteCollapse': {
        cfg.inputAssist.pasteCollapse = !cfg.inputAssist.pasteCollapse;
        const patched = updateToggleInPlace(key, cfg.inputAssist.pasteCollapse);
        void submitConfigPatch(
          { inputAssist: { pasteCollapse: cfg.inputAssist.pasteCollapse } },
          { silentRerender: patched }
        );
        return;
      }
      case 'inputAssist.fileLinkPaste': {
        cfg.inputAssist.fileLinkPaste = !cfg.inputAssist.fileLinkPaste;
        const patched = updateToggleInPlace(key, cfg.inputAssist.fileLinkPaste);
        void submitConfigPatch(
          { inputAssist: { fileLinkPaste: cfg.inputAssist.fileLinkPaste } },
          { silentRerender: patched }
        );
        return;
      }
      case 'inputAssist.imageBatchToPath': {
        cfg.inputAssist.imageBatchToPath = !cfg.inputAssist.imageBatchToPath;
        const patched = updateToggleInPlace(key, cfg.inputAssist.imageBatchToPath);
        void submitConfigPatch(
          { inputAssist: { imageBatchToPath: cfg.inputAssist.imageBatchToPath } },
          { silentRerender: patched }
        );
        return;
      }
      case 'inputAssist.sshPasteParse': {
        cfg.inputAssist.sshPasteParse = !cfg.inputAssist.sshPasteParse;
        const patched = updateToggleInPlace(key, cfg.inputAssist.sshPasteParse);
        void submitConfigPatch(
          { inputAssist: { sshPasteParse: cfg.inputAssist.sshPasteParse } },
          { silentRerender: patched }
        );
        return;
      }
      case 'menu.enabled':
        cfg.menu.enabled = !cfg.menu.enabled;
        void submitConfigPatch({ menu: { enabled: cfg.menu.enabled } });
        return;
      case 'menu.fileMenu':
        cfg.menu.fileMenu = !cfg.menu.fileMenu;
        void submitConfigPatch({ menu: { fileMenu: cfg.menu.fileMenu } });
        return;
      case 'sidebar.enabled': {
        cfg.sidebar.enabled = !cfg.sidebar.enabled;
        const patched = updateToggleInPlace(key, cfg.sidebar.enabled);
        void submitConfigPatch({ sidebar: { enabled: cfg.sidebar.enabled } }, { silentRerender: patched });
        return;
      }
      case 'overview.progress': {
        cfg.overview.progress = !cfg.overview.progress;
        const patched = updateToggleInPlace(key, cfg.overview.progress);
        void submitConfigPatch({ overview: { progress: cfg.overview.progress } }, { silentRerender: patched });
        return;
      }
      case 'home.enabled': {
        cfg.home.enabled = !cfg.home.enabled;
        const patched = updateToggleInPlace(key, cfg.home.enabled);
        void submitConfigPatch({ home: { enabled: cfg.home.enabled } }, { silentRerender: patched });
        return;
      }
      case 'monitor.enabled': {
        cfg.monitor.enabled = !cfg.monitor.enabled;
        const patched = updateToggleInPlace(key, cfg.monitor.enabled);
        void submitConfigPatch({ monitor: { enabled: cfg.monitor.enabled } }, { silentRerender: patched });
        return;
      }
      case 'perf.enabled': {
        cfg.perf.enabled = !cfg.perf.enabled;
        const patched = updateToggleInPlace(key, cfg.perf.enabled);
        void submitConfigPatch({ perf: { enabled: cfg.perf.enabled } }, { silentRerender: patched });
        return;
      }
      case 'perf.idleAutoGc': {
        cfg.perf.idleAutoGc = !cfg.perf.idleAutoGc;
        emitLocalPerfReliefOptions({
          idleAutoGc: cfg.perf.idleAutoGc,
        });
        const patched = updateToggleInPlace(key, cfg.perf.idleAutoGc);
        void submitConfigPatch({ perf: { idleAutoGc: cfg.perf.idleAutoGc } }, { silentRerender: patched });
        return;
      }
      case 'sidebar.overviewStats': {
        cfg.sidebar.overviewStats = !cfg.sidebar.overviewStats;
        const patched = updateToggleInPlace(key, cfg.sidebar.overviewStats);
        void submitConfigPatch(
          { sidebar: { overviewStats: cfg.sidebar.overviewStats } },
          { silentRerender: patched }
        );
        return;
      }
      case 'sidebar.hoverStats': {
        cfg.sidebar.hoverStats = !cfg.sidebar.hoverStats;
        const patched = updateToggleInPlace(key, cfg.sidebar.hoverStats);
        void submitConfigPatch({ sidebar: { hoverStats: cfg.sidebar.hoverStats } }, { silentRerender: patched });
        return;
      }
      case 'sidebar.folderDrop': {
        cfg.sidebar.folderDrop = !cfg.sidebar.folderDrop;
        const patched = updateToggleInPlace(key, cfg.sidebar.folderDrop);
        void submitConfigPatch({ sidebar: { folderDrop: cfg.sidebar.folderDrop } }, { silentRerender: patched });
        return;
      }
      case 'sidebar.activityView': {
        cfg.sidebar.activityView = !cfg.sidebar.activityView;
        const patched = updateToggleInPlace(key, cfg.sidebar.activityView);
        void submitConfigPatch({ sidebar: { activityView: cfg.sidebar.activityView } }, { silentRerender: patched });
        return;
      }
      case 'turnMetrics.enabled': {
        cfg.turnMetrics.enabled = !cfg.turnMetrics.enabled;
        const patched = updateToggleInPlace(key, cfg.turnMetrics.enabled);
        void submitConfigPatch({ turnMetrics: { enabled: cfg.turnMetrics.enabled } }, { silentRerender: patched });
        return;
      }
      case 'sidebar.maskProjectNames': {
        cfg.sidebar.maskProjectNames = !cfg.sidebar.maskProjectNames;
        applyPrivacyMaskAttrs({
          maskProjectNames: cfg.sidebar.maskProjectNames,
          maskConversationTitles: cfg.sidebar.maskConversationTitles,
        });
        const patched = updateToggleInPlace(key, cfg.sidebar.maskProjectNames);
        void submitConfigPatch(
          { sidebar: { maskProjectNames: cfg.sidebar.maskProjectNames } },
          { silentRerender: patched }
        );
        return;
      }
      case 'sidebar.maskConversationTitles': {
        cfg.sidebar.maskConversationTitles = !cfg.sidebar.maskConversationTitles;
        applyPrivacyMaskAttrs({
          maskProjectNames: cfg.sidebar.maskProjectNames,
          maskConversationTitles: cfg.sidebar.maskConversationTitles,
        });
        const patched = updateToggleInPlace(key, cfg.sidebar.maskConversationTitles);
        void submitConfigPatch(
          { sidebar: { maskConversationTitles: cfg.sidebar.maskConversationTitles } },
          { silentRerender: patched }
        );
        return;
      }
      case 'cdp.autoRelaunch': {
        cfg.cdp.autoRelaunch = !cfg.cdp.autoRelaunch;
        const patched = updateToggleInPlace(key, cfg.cdp.autoRelaunch);
        void submitConfigPatch({ cdp: { autoRelaunch: cfg.cdp.autoRelaunch } }, { silentRerender: patched });
        return;
      }
      default:
        return;
    }
  };

  const handleUpdateCommand = async (cmd: 'update.check' | 'update.apply' | 'update.rollback') => {
    if (state.updatePhase !== 'idle' || !isDaemonRpcAvailable()) return;
    const locale = resolveSettingsLocale(state.config);
    const s = getStrings();
    state.errorBanner = '';

    if (cmd === 'update.check') {
      clearUpdateReloadTimer();
      state.updateReloadTimedOut = false;
      state.updatePhase = 'checking';
      state.updateProgress = null;
      emitLocalUpdateProgress(null);
      state.updateStatusText = '';
      renderPane();
      try {
        const res = await callDaemon('update.check', undefined);
        if (isStale()) return;
        state.updatePhase = 'idle';
        if (res.currentVersion) state.version = res.currentVersion;
        if (!res.ok) {
          state.updateStatusText = formatUpdateErrorMessage(res.error, locale, 'check');
          state.updateStatusTone = 'error';
        } else {
          const nextStatus: UpdateStatusSnapshot = {
            currentVersion: res.currentVersion,
            latestVersion: res.latestVersion,
            updateAvailable: res.updateAvailable,
            hashChanged: res.hashChanged,
            releaseUrl: res.releaseUrl,
            checkedAt: res.checkedAt,
            dismissedVersion: res.dismissedVersion,
            ...(res.releaseNotes?.length ? { releaseNotes: res.releaseNotes } : {}),
          };
          state.updateStatus = nextStatus;
          emitLocalUpdateStatus(nextStatus);
          if (res.updateAvailable || res.hashChanged) {
            state.updateStatusText = s.statusUpdateAvailable(res.latestVersion || 'latest');
            state.updateStatusTone = 'warn';
          } else {
            state.updateStatusText = s.statusUpToDate(res.currentVersion || res.latestVersion || '');
            state.updateStatusTone = 'ok';
          }
        }
        renderNav();
        renderPane();
      } catch (err) {
        if (isStale()) return;
        state.updatePhase = 'idle';
        state.updateStatusText = formatUpdateErrorMessage(
          err instanceof Error ? err.message : String(err),
          locale,
          'check'
        );
        state.updateStatusTone = 'error';
        renderPane();
      }
      return;
    }

    if (cmd === 'update.apply') {
      clearUpdateReloadTimer();
      state.updateReloadTimedOut = false;
      state.updatePhase = 'applying';
      state.updateStatusText = '';
      state.updateStatusTone = 'neutral';
      const initialProg: UpdateProgressSnapshot = {
        stage: 'manifest',
        stepIndex: 0,
        targetVersion: state.updateStatus?.latestVersion ?? null,
        assetName: null,
        barPct: null,
        downloadPct: null,
        receivedBytes: 0,
        totalBytes: null,
        updatedAt: Date.now(),
      };
      state.updateProgress = initialProg;
      emitLocalUpdateProgress(initialProg);
      renderPane();
      try {
        const res = await callDaemon('update.apply', undefined);
        if (isStale()) return;
        state.updatePhase = 'idle';
        if (!res.ok) {
          const errRaw = res.error || res.message;
          state.updateStatusText = formatUpdateErrorMessage(errRaw, locale, 'apply');
          state.updateStatusTone = 'error';
          if (state.updateProgress?.stage !== 'error') {
            const prevStep = state.updateProgress?.stepIndex ?? 1;
            const errProg: UpdateProgressSnapshot = {
              ...(state.updateProgress ?? initialProg),
              stage: 'error',
              stepIndex: prevStep > 3 ? 3 : prevStep,
              barPct: state.updateProgress?.barPct ?? 35,
              error: errRaw,
              updatedAt: Date.now(),
            };
            state.updateProgress = errProg;
            emitLocalUpdateProgress(errProg);
          }
        } else if (!res.applied) {
          state.updateProgress = null;
          emitLocalUpdateProgress(null);
          if (res.version) state.version = res.version;
          state.updateStatusText = s.statusUpToDate(res.version || state.version || '');
          state.updateStatusTone = 'ok';
        } else {
          if (res.version) state.version = res.version;
          if (res.backupCreated && res.previousVersion) state.backupVersion = res.previousVersion;
          const clearedStatus: UpdateStatusSnapshot = {
            currentVersion: res.version ?? state.version,
            latestVersion: res.version ?? state.updateStatus?.latestVersion ?? null,
            updateAvailable: false,
            hashChanged: false,
            releaseUrl: state.updateStatus?.releaseUrl ?? '',
            checkedAt: state.updateStatus?.checkedAt ?? Date.now(),
            dismissedVersion: null,
          };
          state.updateStatus = clearedStatus;
          emitLocalUpdateStatus(clearedStatus);
          state.updateStatusText = res.restarting
            ? s.statusAppliedRestarting(res.version || '')
            : s.statusAppliedReloaded(res.version || '');
          state.updateStatusTone = 'ok';
          const doneProg: UpdateProgressSnapshot = {
            ...(state.updateProgress ?? initialProg),
            stage: 'done',
            stepIndex: 4,
            targetVersion: res.version ?? state.version,
            barPct: 100,
            downloadPct: 100,
            error: undefined,
            updatedAt: Date.now(),
          };
          state.updateProgress = doneProg;
          state.updateReloadTimedOut = false;
          emitLocalUpdateProgress(doneProg);
          if (res.restarting) {
            scheduleUpdateReloadTimeout(res.version ?? state.version);
          } else {
            state.metaLoadState = 'idle';
            void loadRemoteMetadata(true);
          }
        }
        renderNav();
        renderPane();
      } catch (err) {
        if (isStale()) return;
        const errRaw = err instanceof Error ? err.message : String(err);
        state.updatePhase = 'idle';
        state.updateStatusText = formatUpdateErrorMessage(errRaw, locale, 'apply');
        state.updateStatusTone = 'error';
        const prevStep = state.updateProgress?.stepIndex ?? 1;
        const errProg: UpdateProgressSnapshot = {
          ...(state.updateProgress ?? initialProg),
          stage: 'error',
          stepIndex: prevStep > 3 ? 3 : prevStep,
          barPct: state.updateProgress?.barPct ?? 35,
          error: errRaw,
          updatedAt: Date.now(),
        };
        state.updateProgress = errProg;
        emitLocalUpdateProgress(errProg);
        renderPane();
      }
      return;
    }

    clearUpdateReloadTimer();
    state.updateReloadTimedOut = false;
    state.updatePhase = 'rollingBack';
    state.updateProgress = null;
    emitLocalUpdateProgress(null);
    renderPane();
    try {
      const res = await callDaemon('update.rollback');
      if (isStale()) return;
      state.updatePhase = 'idle';
      if (!res.ok) {
        state.updateStatusText = formatUpdateErrorMessage(res.error, locale, 'rollback');
        state.updateStatusTone = 'error';
      } else {
        if (res.restoredVersion) state.version = res.restoredVersion;
        if (res.replacedVersion) state.backupVersion = res.replacedVersion;
        state.updateStatusText = s.statusRolledBack(res.restoredVersion || '', res.restarting);
        state.updateStatusTone = 'ok';
        if (res.restarting) {
          scheduleUpdateReloadTimeout(res.restoredVersion || state.version);
        } else {
          state.metaLoadState = 'idle';
          void loadRemoteMetadata(true);
        }
      }
      renderPane();
    } catch (err) {
      if (isStale()) return;
      state.updatePhase = 'idle';
      state.updateStatusText = formatUpdateErrorMessage(
        err instanceof Error ? err.message : String(err),
        locale,
        'rollback'
      );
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

      const langTrigger = target.closest<HTMLButtonElement>('[data-agt-lang-trigger]');
      if (langTrigger && !langTrigger.disabled) {
        if (openSelectMenu === 'language') {
          closeSelectMenu();
        } else {
          positionSelectMenu(langTrigger);
          openSelectMenu = 'language';
          renderPane();
        }
        return;
      }

      const langOpt = target.closest<HTMLButtonElement>('[data-agt-lang-option]');
      if (langOpt && !langOpt.disabled) {
        const nextLocale = langOpt.getAttribute('data-agt-lang-option') as SettingsLocalePreference;
        openSelectMenu = null;
        if (nextLocale === 'auto' || nextLocale === 'zh' || nextLocale === 'en') {
          if (nextLocale !== state.config.i18n.locale) {
            state.config.i18n.locale = nextLocale;
            renderNav();
            void submitConfigPatch({ i18n: { locale: nextLocale } });
          } else {
            renderPane();
          }
        } else {
          renderPane();
        }
        return;
      }

      const currencyTrigger = target.closest<HTMLButtonElement>('[data-agt-currency-trigger]');
      if (currencyTrigger && !currencyTrigger.disabled) {
        if (openSelectMenu === 'currency') {
          closeSelectMenu();
        } else {
          positionSelectMenu(currencyTrigger);
          openSelectMenu = 'currency';
          renderPane();
        }
        return;
      }

      const currencyOpt = target.closest<HTMLButtonElement>('[data-agt-currency-option]');
      if (currencyOpt && !currencyOpt.disabled) {
        const nextCode = currencyOpt.getAttribute('data-agt-currency-option');
        openSelectMenu = null;
        if (isDisplayCurrency(nextCode) && nextCode !== state.config.currency.code) {
          state.config.currency.code = nextCode as DisplayCurrency;
          void submitConfigPatch({ currency: { code: nextCode } });
        } else {
          renderPane();
        }
        return;
      }

      const editorTrigger = target.closest<HTMLButtonElement>('[data-agt-editor-trigger]');
      if (editorTrigger && !editorTrigger.disabled) {
        if (openSelectMenu === 'editor') {
          closeSelectMenu();
        } else {
          positionSelectMenu(editorTrigger);
          openSelectMenu = 'editor';
          renderPane();
        }
        return;
      }

      const editorOpt = target.closest<HTMLButtonElement>('[data-agt-editor-option]');
      if (editorOpt && !editorOpt.disabled) {
        const nextEditor = normalizeMenuEditorPreference(
          editorOpt.getAttribute('data-agt-editor-option')
        );
        openSelectMenu = null;
        if (nextEditor !== state.config.menu.editor) {
          state.config.menu.editor = nextEditor;
          void submitConfigPatch({ menu: { editor: nextEditor } });
        } else {
          renderPane();
        }
        return;
      }

      const updateModeBtn = target.closest<HTMLButtonElement>('[data-agt-update-mode]');
      if (updateModeBtn && !updateModeBtn.disabled) {
        const mode = updateModeBtn.getAttribute('data-agt-update-mode') as UpdateCheckMode;
        if (
          (UPDATE_CHECK_MODES as readonly string[]).includes(mode) &&
          mode !== state.config.updates.mode
        ) {
          state.config.updates.mode = mode;
          const patched = updateRadioGroupInPlace('data-agt-update-mode', mode, {
            labelId: 'agt-s-lbl-update-mode',
            text: getStrings().updateCheckModeDescs[mode],
          });
          void submitConfigPatch({ updates: { mode } }, { silentRerender: patched });
        }
        return;
      }

      const wpScopeBtn = target.closest<HTMLButtonElement>('[data-agt-wp-scope]');
      if (wpScopeBtn && !wpScopeBtn.disabled) {
        const scope = wpScopeBtn.getAttribute('data-agt-wp-scope') as WallpaperScope;
        if ((WALLPAPER_SCOPES as readonly string[]).includes(scope) && scope !== state.config.wallpaper.scope) {
          const patched = updateRadioGroupInPlace('data-agt-wp-scope', scope, {
            labelId: 'agt-s-lbl-wp-scope',
            text: getStrings().wallpaperScopeDescs[scope],
          });
          void submitWallpaperPatch({ scope }, { silentRerender: patched });
        }
        return;
      }

      const wpFitBtn = target.closest<HTMLButtonElement>('[data-agt-wp-fit]');
      if (wpFitBtn && !wpFitBtn.disabled) {
        const fit = wpFitBtn.getAttribute('data-agt-wp-fit') as WallpaperFit;
        if ((WALLPAPER_FITS as readonly string[]).includes(fit) && fit !== state.config.wallpaper.fit) {
          const patched = updateRadioGroupInPlace('data-agt-wp-fit', fit, {
            labelId: 'agt-s-lbl-wp-fit',
            text: getStrings().wallpaperFitDescs[fit],
          });
          void submitWallpaperPatch({ fit }, { silentRerender: patched });
        }
        return;
      }

      const ambGroupBtn = target.closest<HTMLButtonElement>('[data-agt-amb-group]');
      if (ambGroupBtn && !ambGroupBtn.disabled) {
        const gid = ambGroupBtn.getAttribute('data-agt-amb-group');
        if (gid === 'all' || (AMBIENT_GROUP_IDS as readonly string[]).includes(gid || '')) {
          if (state.ambientGroupFilter !== gid) {
            state.ambientGroupFilter = gid as 'all' | AmbientGroupId;
            persistUiState();
            if (!updateAmbientGroupInPlace()) {
              renderPane();
            }
          }
        }
        return;
      }

      const ambThemeBtn = target.closest<HTMLButtonElement>('[data-agt-amb-theme]');
      if (ambThemeBtn && !ambThemeBtn.disabled) {
        const nextTheme = ambThemeBtn.getAttribute('data-agt-amb-theme');
        if (isAmbientThemeChoice(nextTheme) && nextTheme !== state.config.ambient.theme) {
          if (nextTheme !== 'auto') {
            lastManualAmbientTheme = nextTheme;
          }
          state.config.ambient.theme = nextTheme;
          getAmbient()?.setConfig(state.config.ambient);
          const patched = updateAmbientThemeSelectionInPlace(nextTheme);
          void submitConfigPatch({ ambient: { theme: nextTheme } }, { silentRerender: patched });
        }
        return;
      }

      const petPresetBtn = target.closest<HTMLButtonElement>('[data-agt-pet-preset]');
      if (petPresetBtn && !petPresetBtn.disabled) {
        const preset = petPresetBtn.getAttribute('data-agt-pet-preset') as PetPresetId;
        if ((PET_PRESET_IDS as readonly string[]).includes(preset) && preset !== state.config.pet.preset) {
          state.config.pet.preset = preset;
          getPet()?.setConfig(state.config.pet);
          const patched = updateRadioGroupInPlace('data-agt-pet-preset', preset);
          void submitConfigPatch({ pet: { preset } }, { silentRerender: patched });
        }
        return;
      }

      const petMotionBtn = target.closest<HTMLButtonElement>('[data-agt-pet-motion]');
      if (petMotionBtn && !petMotionBtn.disabled) {
        const motion = petMotionBtn.getAttribute('data-agt-pet-motion') as PetMotionMode;
        if ((PET_MOTION_MODES as readonly string[]).includes(motion) && motion !== state.config.pet.motion) {
          state.config.pet.motion = motion;
          getPet()?.setConfig(state.config.pet);
          const patched = updateRadioGroupInPlace('data-agt-pet-motion', motion, {
            labelId: 'agt-s-lbl-pet-motion',
            text: getStrings().petMotionDescs[motion],
          });
          void submitConfigPatch({ pet: { motion } }, { silentRerender: patched });
        }
        return;
      }

      const petCompBtn = target.closest<HTMLButtonElement>('[data-agt-pet-companions]');
      if (petCompBtn && !petCompBtn.disabled) {
        const companions = petCompBtn.getAttribute('data-agt-pet-companions') as PetCompanionMode;
        if (
          (PET_COMPANION_MODES as readonly string[]).includes(companions) &&
          companions !== state.config.pet.companions
        ) {
          state.config.pet.companions = companions;
          getPet()?.setConfig(state.config.pet);
          const patched = updateRadioGroupInPlace('data-agt-pet-companions', companions, {
            labelId: 'agt-s-lbl-pet-comp',
            text: getStrings().petCompanionDescs[companions],
          });
          void submitConfigPatch({ pet: { companions } }, { silentRerender: patched });
        }
        return;
      }

      const goMemBtn = target.closest<HTMLButtonElement>('[data-agt-go-mem-limit]');
      if (goMemBtn && !goMemBtn.disabled) {
        const nextGb = normalizeGoMemLimitGb(goMemBtn.getAttribute('data-agt-go-mem-limit'));
        if (nextGb !== state.config.cdp.goMemLimitGb) {
          state.config.cdp.goMemLimitGb = nextGb;
          const patched = updateRadioGroupInPlace('data-agt-go-mem-limit', String(nextGb));
          void submitConfigPatch({ cdp: { goMemLimitGb: nextGb } }, { silentRerender: patched });
        }
        return;
      }

      const cmdBtn = target.closest<HTMLElement>('[data-agt-cmd]');
      if (cmdBtn && !(cmdBtn as HTMLButtonElement).disabled && cmdBtn.getAttribute('data-disabled') !== 'true') {
        const cmd = cmdBtn.getAttribute('data-agt-cmd');
        if (cmd === 'wp-pick') {
          openWallpaperFilePicker();
          return;
        }
        if (cmd === 'wp-clear') {
          void handleWallpaperClear();
          return;
        }
        if (cmd === 'wp-reset') {
          void submitWallpaperPatch({
            fit: DEFAULT_WALLPAPER_CONFIG.fit,
            opacity: DEFAULT_WALLPAPER_CONFIG.opacity,
            blurPx: DEFAULT_WALLPAPER_CONFIG.blurPx,
            scrim: DEFAULT_WALLPAPER_CONFIG.scrim,
            replyCard: DEFAULT_WALLPAPER_CONFIG.replyCard,
            surfaceOpacity: DEFAULT_WALLPAPER_CONFIG.surfaceOpacity,
          });
          return;
        }
        if (cmd === 'toggle-changelog') {
          state.changelogOpen = !state.changelogOpen;
          persistUiState();
          renderPane();
        } else if (cmd === 'refresh-cny-rate') {
          void handleCurrencyRateRefresh(true);
        } else if (cmd === 'save-cny-rate') {
          const check = validateCnyRateDraft(state.cnyRateDraft, state.config.currency.cnyRate);
          if (check.ok && check.dirty) {
            state.config.currency.cnyRate = check.cnyRate;
            state.config.currency.rateSource = 'manual';
            state.cnyRateDraft = formatExchangeRate(check.cnyRate);
            state.currencyRefreshError = '';
            void submitConfigPatch({ currency: { cnyRate: check.cnyRate, rateSource: 'manual' } });
          }
        } else if (cmd === 'refresh-editors') {
          void loadDetectedEditors(true);
        } else if (cmd === 'save-custom-editor') {
          const nextCmd = normalizeCustomEditorCommand(state.customEditorDraft);
          const tokens = nextCmd ? tokenizeCommandLine(nextCmd) : [];
          const winCmdBlocked =
            Boolean(tokens?.[0]) &&
            detectRendererPlatform() === 'win32' &&
            /\.(?:cmd|bat)$/i.test(tokens![0]);
          if (tokens && !winCmdBlocked && nextCmd !== state.config.menu.customEditorCommand) {
            state.config.menu.customEditorCommand = nextCmd;
            state.customEditorDraft = nextCmd;
            void submitConfigPatch({ menu: { customEditorCommand: nextCmd } });
          }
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

    el.addEventListener('pointerdown', (e) => {
      const target = e.target instanceof Element ? e.target : null;
      if (!target) return;
      const peekBtn = target.closest<HTMLButtonElement>('[data-agt-cmd="wp-peek"]');
      if (peekBtn && !peekBtn.disabled) {
        e.preventDefault();
        e.stopPropagation();
        getWallpaper()?.setModalPeek(true, paneEl);
        return;
      }
      if (target.closest('[data-agt-wp-slider]')) {
        isDraggingWallpaperSlider = true;
      }
    });

    el.addEventListener('keydown', (e) => {
      const target = e.target instanceof Element ? e.target : null;
      if (!target) return;
      if ((e.key === 'Enter' || e.key === ' ') && target.matches('.agt-s-wp-dropzone')) {
        e.preventDefault();
        openWallpaperFilePicker();
        return;
      }
      if (e.key === 'Enter' && target instanceof HTMLInputElement && target.id === 'agt-s-cny-rate') {
        e.preventDefault();
        const check = validateCnyRateDraft(state.cnyRateDraft, state.config.currency.cnyRate);
        if (
          check.ok &&
          check.dirty &&
          isDaemonRpcAvailable() &&
          !state.currencyRefreshing
        ) {
          state.config.currency.cnyRate = check.cnyRate;
          state.config.currency.rateSource = 'manual';
          state.cnyRateDraft = formatExchangeRate(check.cnyRate);
          state.currencyRefreshError = '';
          void submitConfigPatch({ currency: { cnyRate: check.cnyRate, rateSource: 'manual' } });
        }
        return;
      }
      const langTrigger = target.closest<HTMLButtonElement>('[data-agt-lang-trigger]');
      if (langTrigger && !langTrigger.disabled && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        if (openSelectMenu !== 'language') {
          positionSelectMenu(langTrigger);
          openSelectMenu = 'language';
          renderPane();
          paneEl?.querySelector<HTMLButtonElement>('[data-agt-lang-option][aria-selected="true"]')?.focus();
        }
        return;
      }
      const currencyTrigger = target.closest<HTMLButtonElement>('[data-agt-currency-trigger]');
      if (currencyTrigger && !currencyTrigger.disabled && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        if (openSelectMenu !== 'currency') {
          positionSelectMenu(currencyTrigger);
          openSelectMenu = 'currency';
          renderPane();
          paneEl
            ?.querySelector<HTMLButtonElement>('[data-agt-currency-option][aria-selected="true"]')
            ?.focus();
        }
        return;
      }
      if (e.key === 'Enter' && target instanceof HTMLInputElement && target.id === 'agt-s-custom-editor') {
        e.preventDefault();
        const nextCmd = normalizeCustomEditorCommand(state.customEditorDraft);
        const tokens = nextCmd ? tokenizeCommandLine(nextCmd) : [];
        const winCmdBlocked =
          Boolean(tokens?.[0]) &&
          detectRendererPlatform() === 'win32' &&
          /\.(?:cmd|bat)$/i.test(tokens![0]);
        if (
          tokens &&
          !winCmdBlocked &&
          nextCmd !== state.config.menu.customEditorCommand &&
          isDaemonRpcAvailable()
        ) {
          state.config.menu.customEditorCommand = nextCmd;
          state.customEditorDraft = nextCmd;
          void submitConfigPatch({ menu: { customEditorCommand: nextCmd } });
        }
        return;
      }
      const editorTrigger = target.closest<HTMLButtonElement>('[data-agt-editor-trigger]');
      if (editorTrigger && !editorTrigger.disabled && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        e.preventDefault();
        if (openSelectMenu !== 'editor') {
          positionSelectMenu(editorTrigger);
          openSelectMenu = 'editor';
          renderPane();
          paneEl
            ?.querySelector<HTMLButtonElement>('[data-agt-editor-option][aria-selected="true"]')
            ?.focus();
        }
        return;
      }
      if (openSelectMenu && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
        const optSel =
          openSelectMenu === 'currency'
            ? '[data-agt-currency-option]'
            : openSelectMenu === 'editor'
              ? '[data-agt-editor-option]'
              : '[data-agt-lang-option]';
        const opt = target.closest<HTMLButtonElement>(optSel);
        if (opt) {
          e.preventDefault();
          const opts = Array.from(paneEl?.querySelectorAll<HTMLButtonElement>(optSel) ?? []);
          const idx = opts.indexOf(opt);
          if (opts.length > 0 && idx >= 0) {
            const nextIdx = (idx + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length;
            opts[nextIdx]?.focus();
          }
        }
      }
    });

    el.addEventListener('input', (e) => {
      const target = e.target;
      if (!(target instanceof HTMLInputElement)) return;
      const sliderKey = target.getAttribute('data-agt-wp-slider');
      if (
        sliderKey === 'opacity' ||
        sliderKey === 'blurPx' ||
        sliderKey === 'scrim' ||
        sliderKey === 'surfaceOpacity'
      ) {
        const raw = Number(target.value);
        if (!Number.isFinite(raw)) return;
        const patch: Partial<WallpaperConfig> =
          sliderKey === 'blurPx'
            ? { blurPx: Math.round(raw) }
            : sliderKey === 'opacity'
              ? { opacity: Math.round(raw) / 100 }
              : sliderKey === 'scrim'
                ? { scrim: Math.round(raw) / 100 }
                : { surfaceOpacity: Math.round(raw) / 100 };
        state.config.wallpaper = normalizeWallpaperConfig({ ...state.config.wallpaper, ...patch });
        state.saveIndicator = 'preview';
        clearSavedPillTimer();
        updateSavePillOnly();
        updateWallpaperMiniPreviewInPlace();
        getWallpaper()?.preview(patch);
        return;
      }

      if (target.id === 'agt-s-cny-rate') {
        state.cnyRateDraft = target.value;
        state.currencyRefreshError = '';
        const s = getStrings();
        const check = validateCnyRateDraft(state.cnyRateDraft, state.config.currency.cnyRate);
        const descEl = el.querySelector<HTMLElement>('[data-agt-rate-desc]');
        const saveBtn = el.querySelector<HTMLButtonElement>('[data-agt-cmd="save-cny-rate"]');
        if (descEl) {
          const baseDesc = descEl.getAttribute('data-default-desc') || s.currencyRateDesc;
          descEl.textContent = check.ok ? baseDesc : s.currencyRateInvalidError;
          descEl.className = check.ok ? 'agt-s-row-desc' : 'agt-s-row-desc agt-s-field-err';
        }
        if (saveBtn) {
          saveBtn.disabled =
            !isDaemonRpcAvailable() ||
            state.currencyRefreshing ||
            !check.ok ||
            !check.dirty;
        }
        return;
      }

      if (target.id === 'agt-s-custom-editor') {
        state.customEditorDraft = target.value;
        const s = getStrings();
        const nextCmd = normalizeCustomEditorCommand(state.customEditorDraft);
        const tokens = nextCmd ? tokenizeCommandLine(nextCmd) : [];
        const winCmdBlocked =
          Boolean(tokens?.[0]) &&
          detectRendererPlatform() === 'win32' &&
          /\.(?:cmd|bat)$/i.test(tokens![0]);
        const valid = Boolean(tokens) && !winCmdBlocked;
        const errText = !tokens
          ? s.menuCustomEditorInvalidError
          : winCmdBlocked
            ? s.menuCustomEditorWinCmdError
            : '';
        const descEl = el.querySelector<HTMLElement>('[data-agt-custom-editor-desc]');
        if (descEl) {
          const baseDesc = descEl.getAttribute('data-default-desc') || s.menuCustomEditorDesc;
          descEl.textContent = valid ? baseDesc : errText;
          descEl.className = valid ? 'agt-s-row-desc' : 'agt-s-row-desc agt-s-field-err';
        }
        const saveBtn = el.querySelector<HTMLButtonElement>('[data-agt-cmd="save-custom-editor"]');
        if (saveBtn) {
          saveBtn.disabled =
            !isDaemonRpcAvailable() ||
            !state.config.menu.enabled ||
            !state.config.menu.fileMenu ||
            !valid ||
            nextCmd === state.config.menu.customEditorCommand;
        }
        return;
      }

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
        saveBtn.disabled = !isDaemonRpcAvailable() || !check.ok || !check.dirty;
      }
    });

    el.addEventListener('change', (e) => {
      const target = e.target;
      if (!(target instanceof HTMLInputElement)) return;
      const sliderKey = target.getAttribute('data-agt-wp-slider');
      if (
        sliderKey === 'opacity' ||
        sliderKey === 'blurPx' ||
        sliderKey === 'scrim' ||
        sliderKey === 'surfaceOpacity'
      ) {
        isDraggingWallpaperSlider = false;
        if (wallpaperSliderTimer !== null) clearTimeout(wallpaperSliderTimer);
        wallpaperSliderTimer = setTimeout(() => {
          wallpaperSliderTimer = null;
          if (isStale()) return;
          const wp = state.config.wallpaper;
          void submitWallpaperPatch(
            {
              opacity: wp.opacity,
              blurPx: wp.blurPx,
              scrim: wp.scrim,
              surfaceOpacity: wp.surfaceOpacity,
            },
            { silentRerender: true }
          );
        }, 120);
      }
    });

    const setDropHighlight = (zone: HTMLElement | null, active: boolean) => {
      if (!zone) return;
      zone.setAttribute('data-drag', active ? 'true' : 'false');
      const hint = zone.querySelector<HTMLElement>('.agt-s-wp-drop-hint');
      if (hint) {
        const nextText = active
          ? hint.getAttribute('data-drag-hint')
          : hint.getAttribute('data-default-hint');
        if (nextText) hint.textContent = nextText;
      }
    };

    el.addEventListener('dragover', (e) => {
      const target = e.target instanceof Element ? e.target : null;
      const zone = target?.closest<HTMLElement>('.agt-s-wp-drop-target') ?? null;
      if (!zone) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      setDropHighlight(zone, true);
    });

    el.addEventListener('dragleave', (e) => {
      const target = e.target instanceof Element ? e.target : null;
      const zone = target?.closest<HTMLElement>('.agt-s-wp-drop-target') ?? null;
      if (!zone) return;
      const related = e.relatedTarget instanceof Node ? e.relatedTarget : null;
      if (related && zone.contains(related)) return;
      setDropHighlight(zone, false);
    });

    el.addEventListener('drop', (e) => {
      const target = e.target instanceof Element ? e.target : null;
      const zone = target?.closest<HTMLElement>('.agt-s-wp-drop-target') ?? null;
      if (!zone) return;
      e.preventDefault();
      setDropHighlight(zone, false);
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        void handleWallpaperFile(file);
      }
    });

    let scrollPersistTimer: number | null = null;
    el.addEventListener(
      'scroll',
      () => {
        if (openSelectMenu) closeSelectMenu();
        if (activeSection !== null && scrollPersistTimer === null) {
          scrollPersistTimer = window.setTimeout(() => {
            scrollPersistTimer = null;
            if (activeSection !== null) persistUiState();
          }, 150);
        }
      },
      { passive: true }
    );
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
    getWallpaper()?.setModalPeek(false);
    isDraggingWallpaperSlider = false;
    openSelectMenu = null;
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
    navHeadingEl = null;
    navUpdateDotEl = null;
    navButtons.clear();
    navLabels.clear();
    if (paneEl) {
      paneEl.remove();
      paneEl = null;
    }
    currentSidebar = null;
    currentRightCol = null;
    activeSection = null;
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
    const pendingUpdate = hasPendingUpdate(state.updateStatus);
    const latestVer = state.updateStatus?.latestVersion;
    const updateTitle = pendingUpdate && latestVer ? s.updateAvailableBadge(latestVer) : '';

    navEl = document.createElement('div');
    navEl.id = SETTINGS_NAV_ID;
    navEl.className = 'agt-s-nav-group';
    navEl.setAttribute('data-agt-i18n-ignore', 'true');

    const headingEl = document.createElement('h2');
    headingEl.className = 'agt-s-nav-heading';
    headingEl.textContent = s.navGroupTitle;
    navEl.appendChild(headingEl);
    navHeadingEl = headingEl;

    const listEl = document.createElement('div');
    listEl.className = 'agt-s-nav-list';
    navEl.appendChild(listEl);

    for (const section of SETTINGS_SECTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = getSettingsNavBtnId(section);
      btn.className = 'agt-s-nav-btn';
      btn.setAttribute('data-agt-section', section);
      btn.setAttribute('data-active', 'false');
      if (section === 'updates' && updateTitle) {
        btn.title = updateTitle;
      }

      const labelEl = document.createElement('span');
      labelEl.className = 'agt-s-nav-label';
      labelEl.textContent = s.sections[section].navLabel;
      btn.appendChild(labelEl);
      navLabels.set(section, labelEl);

      if (section === 'updates') {
        const dotEl = document.createElement('span');
        dotEl.className = 'agt-s-nav-dot';
        dotEl.setAttribute('aria-hidden', 'true');
        dotEl.hidden = !pendingUpdate;
        btn.appendChild(dotEl);
        navUpdateDotEl = dotEl;
      }

      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const isSwitching = activeSection !== section;
        applyActiveSection(section, { resetScroll: isSwitching });
        void loadRemoteMetadata(true);
      });

      listEl.appendChild(btn);
      navButtons.set(section, btn);
    }

    scrollArea.insertBefore(navEl, spacer);

    paneEl = document.createElement('div');
    paneEl.id = SETTINGS_PANE_ID;
    paneEl.className = 'agt-s-pane';
    paneEl.setAttribute('data-agt-i18n-ignore', 'true');
    paneEl.setAttribute('data-visible', 'false');
    attachPaneEvents(paneEl);
    rightCol.appendChild(paneEl);

    sidebarClickHandler = (e: MouseEvent) => {
      if (activeSection === null) return;
      const target = e.target instanceof Element ? e.target : null;
      if (!target || target.closest(`#${SETTINGS_NAV_ID}`)) return;
      if (target.closest('button, [role="option"], [role="button"]')) {
        applyActiveSection(null);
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

    // Restore active section seamlessly across hot-reinjection
    const saved = globalThis.__AGT_SETTINGS_UI_STATE__;
    const restoredSection = isSettingsSectionId(saved?.activeSection) ? saved.activeSection : null;
    if (restoredSection) {
      applyActiveSection(restoredSection);
      if (paneEl && saved && saved.scrollTop > 0) {
        paneEl.scrollTop = saved.scrollTop;
      }
      void loadRemoteMetadata(false);
    }

    // Silently refresh update status whenever the Settings modal opens (60s daemon cooldown).
    triggerSilentUpdateCheck();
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
          globalThis.__AGT_SETTINGS_UI_STATE__.activeSection = null;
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

  const patchUpdateProgressDom = (): boolean => {
    if (!paneEl || activeSection !== 'updates' || !state.updateProgress) return false;
    const box = paneEl.querySelector<HTMLElement>('[data-agt-update-progress]');
    if (!box) return false;
    const locale = resolveSettingsLocale(state.config);
    const s = getStrings();
    const v = buildSettingsUpdateProgressView(
      state.updateProgress,
      locale,
      s,
      state.updateStatusTone === 'ok' ? state.updateStatusText : '',
      state.updateReloadTimedOut
    );
    box.setAttribute('data-tone', v.tone);
    const dot = box.querySelector<HTMLElement>('.agt-s-up-prog-dot');
    if (dot) dot.setAttribute('data-pulse', v.pulse ? 'true' : 'false');
    const titleEl = box.querySelector<HTMLElement>('.agt-s-up-prog-title');
    if (titleEl) {
      titleEl.textContent = v.title;
      titleEl.title = v.title;
    }
    const metricEl = box.querySelector<HTMLElement>('.agt-s-up-prog-metric');
    if (metricEl) metricEl.textContent = v.metric;
    const trackEl = box.querySelector<HTMLElement>('.agt-s-up-prog-track');
    const fillEl = box.querySelector<HTMLElement>('.agt-s-up-prog-fill');
    const indet = v.barPct === null;
    if (trackEl) {
      if (indet) trackEl.removeAttribute('aria-valuenow');
      else trackEl.setAttribute('aria-valuenow', String(Math.round(v.barPct ?? 0)));
    }
    if (fillEl) {
      fillEl.setAttribute('data-indeterminate', indet ? 'true' : 'false');
      fillEl.style.width = indet ? '' : `${Math.max(0, Math.min(100, v.barPct ?? 0))}%`;
    }
    const stepsEl = box.querySelector<HTMLElement>('.agt-s-up-steps');
    if (stepsEl) {
      stepsEl.innerHTML = renderSettingsUpdateStepsHtml(s, v.stepIndex, v.tone);
    }
    const existingErr = box.querySelector<HTMLElement>('.agt-s-up-prog-err');
    if (v.errorDetail) {
      if (existingErr) {
        existingErr.textContent = v.errorDetail;
      } else {
        const el = document.createElement('div');
        el.className = 'agt-s-up-prog-err';
        el.textContent = v.errorDetail;
        box.appendChild(el);
      }
    } else {
      existingErr?.remove();
    }
    return true;
  };

  const unsubscribeUpdateProgress = subscribeUpdateProgress((nextProgress) => {
    if (isStale()) return;
    const prevActive = isActiveUpdateProgress(state.updateProgress);
    const nextActive = isActiveUpdateProgress(nextProgress);
    state.updateProgress = nextProgress;
    if (nextProgress?.stage === 'done') {
      state.updateReloadTimedOut = false;
      scheduleUpdateReloadTimeout(nextProgress.targetVersion ?? state.version);
    } else {
      clearUpdateReloadTimer();
      state.updateReloadTimedOut = false;
    }
    if (nextActive) {
      state.updatePhase = 'applying';
    } else if (state.updatePhase === 'applying' && nextProgress && (nextProgress.stage === 'error' || nextProgress.stage === 'done')) {
      state.updatePhase = 'idle';
    }
    if (activeSection === 'updates' && !isDraggingWallpaperSlider) {
      if (prevActive && nextActive && patchUpdateProgressDom()) {
        return;
      }
      renderPane();
    }
  });
  if (initialUpdateProgress?.stage === 'done') {
    scheduleUpdateReloadTimeout(initialUpdateProgress.targetVersion ?? state.version);
  }

  const unsubscribeUpdate = subscribeUpdateStatus((nextStatus) => {
    if (isStale()) return;
    state.updateStatus = nextStatus;
    if (nextStatus?.currentVersion) {
      state.version = nextStatus.currentVersion;
    }
    if (!hasPendingUpdate(nextStatus) && state.updateStatusTone === 'warn') {
      state.updateStatusText = '';
      state.updateStatusTone = 'neutral';
    }
    renderNav();
    if (activeSection === 'updates' && !isDraggingWallpaperSlider) {
      renderPane();
    }
  });

  const applyWallpaperRuntimeSnap = (snap: WallpaperRuntimeSnapshot) => {
    if (isStale()) return;
    const prevTone = state.wallpaperTone;
    const prevHole = state.wallpaperHole;
    const prevError = state.wallpaperError;
    state.wallpaperTone = snap.tone;
    state.wallpaperHole = snap.holeActive;
    if (snap.renderError) {
      const s = getStrings();
      state.wallpaperError = s.wallpaperErrors[snap.renderError] || s.wallpaperErrors['decode-failed'];
    }
    if (wallpaperPendingOps > 0 || state.wallpaperUploading) return;
    const prevMediaHash = state.wallpaperMedia?.hash ?? '';
    const prevPreviewUrl = state.wallpaperPreviewUrl;
    const prevWpJson = JSON.stringify(state.config.wallpaper);
    state.wallpaperMedia = snap.media;
    state.wallpaperPreviewUrl = snap.previewUrl;
    if (!isDraggingWallpaperSlider) {
      const nextWp = normalizeWallpaperConfig(snap.config);
      const nextWpJson = JSON.stringify(nextWp);
      state.config.wallpaper = nextWp;
      const nextMediaHash = snap.media?.hash ?? '';
      const themeVisualChanged =
        nextWpJson !== prevWpJson ||
        nextMediaHash !== prevMediaHash ||
        snap.previewUrl !== prevPreviewUrl ||
        snap.tone !== prevTone ||
        snap.holeActive !== prevHole ||
        state.wallpaperError !== prevError;
      if (activeSection === 'wallpaper' && themeVisualChanged) {
        renderPane();
      } else if (activeSection === 'pet' && snap.tone !== prevTone) {
        renderPane();
      }
    }
  };

  let unsubscribeWallpaper: () => void = () => {};
  const bindWallpaperSubscription = () => {
    unsubscribeWallpaper();
    const wpHandle = getWallpaper();
    if (wpHandle) {
      applyWallpaperRuntimeSnap(wpHandle.getSnapshot());
      unsubscribeWallpaper = wpHandle.subscribe(applyWallpaperRuntimeSnap);
    } else {
      unsubscribeWallpaper = subscribeWallpaperState((snap) => {
        if (isStale()) return;
        if (wallpaperPendingOps > 0 || state.wallpaperUploading) return;
        const prevMediaHash = state.wallpaperMedia?.hash ?? '';
        const prevWpJson = JSON.stringify(state.config.wallpaper);
        state.wallpaperMedia = snap.media;
        if (!isDraggingWallpaperSlider) {
          const nextWp = normalizeWallpaperConfig(snap.config);
          const nextWpJson = JSON.stringify(nextWp);
          state.config.wallpaper = nextWp;
          if (
            activeSection === 'wallpaper' &&
            (nextWpJson !== prevWpJson || (snap.media?.hash ?? '') !== prevMediaHash)
          ) {
            renderPane();
          }
        }
      });
    }
  };
  bindWallpaperSubscription();
  const unsubscribeSliceChange = opts.onSliceChange
    ? opts.onSliceChange((name) => {
        if (name === 'wallpaper') {
          bindWallpaperSubscription();
        }
      })
    : () => {};

  const unsubscribePerfRelief = subscribePerfReliefOptions((nextPerf) => {
    if (isStale() || configPendingOps > 0) return;
    const nextIdleGc = Boolean(nextPerf.idleAutoGc);
    if (state.config.perf.idleAutoGc === nextIdleGc) {
      return;
    }
    state.config.perf = {
      ...state.config.perf,
      idleAutoGc: nextIdleGc,
    };
    lastConfirmedConfig.perf = { ...state.config.perf };
    if (activeSection === 'perf') {
      renderPane();
    }
  });

  const unsubscribeLiveConfig = subscribeLiveConfig((snap) => {
    if (isStale() || configPendingOps > 0 || !snap) return;
    const ambientChanged = JSON.stringify(state.config.ambient) !== JSON.stringify(snap.ambient);
    const petChanged = JSON.stringify(state.config.pet) !== JSON.stringify(snap.pet);
    const inputAssistChanged =
      JSON.stringify(state.config.inputAssist) !== JSON.stringify(snap.inputAssist);
    const privacyChanged =
      state.config.sidebar.maskProjectNames !== snap.privacyMask.maskProjectNames ||
      state.config.sidebar.maskConversationTitles !== snap.privacyMask.maskConversationTitles;
    const updatesChanged = JSON.stringify(state.config.updates) !== JSON.stringify(snap.updates);
    const cdpChanged = JSON.stringify(state.config.cdp) !== JSON.stringify(snap.cdp);
    if (
      !ambientChanged &&
      !petChanged &&
      !inputAssistChanged &&
      !privacyChanged &&
      !updatesChanged &&
      !cdpChanged
    ) {
      return;
    }
    if (ambientChanged) {
      state.config.ambient = { ...snap.ambient };
      lastConfirmedConfig.ambient = { ...snap.ambient };
    }
    if (petChanged) {
      state.config.pet = { ...snap.pet };
      lastConfirmedConfig.pet = { ...snap.pet };
    }
    if (inputAssistChanged) {
      state.config.inputAssist = { ...snap.inputAssist };
      lastConfirmedConfig.inputAssist = { ...snap.inputAssist };
    }
    if (privacyChanged) {
      state.config.sidebar.maskProjectNames = snap.privacyMask.maskProjectNames;
      state.config.sidebar.maskConversationTitles = snap.privacyMask.maskConversationTitles;
      lastConfirmedConfig.sidebar.maskProjectNames = snap.privacyMask.maskProjectNames;
      lastConfirmedConfig.sidebar.maskConversationTitles = snap.privacyMask.maskConversationTitles;
    }
    if (updatesChanged) {
      state.config.updates = { ...snap.updates };
      lastConfirmedConfig.updates = { ...snap.updates };
    }
    if (cdpChanged) {
      state.config.cdp = { ...snap.cdp };
      lastConfirmedConfig.cdp = { ...snap.cdp };
      state.cdpPortDraft = String(snap.cdp.fallbackPort);
      state.cdpPathDraft = snap.cdp.portFile;
    }
    if (
      (activeSection === 'ambient' && (ambientChanged || petChanged)) ||
      (activeSection === 'pet' && petChanged) ||
      (activeSection === 'toolbar' && inputAssistChanged) ||
      (activeSection === 'privacy' && privacyChanged) ||
      (activeSection === 'connection' && cdpChanged) ||
      (activeSection === 'updates' && updatesChanged)
    ) {
      renderPane();
    }
  });

  const onWindowPointerRelease = () => {
    isDraggingWallpaperSlider = false;
  };
  const onDocumentPointerDown = (e: Event) => {
    if (!openSelectMenu) return;
    const target = e.target instanceof Element ? e.target : null;
    if (
      target?.closest(
        '[data-agt-lang-trigger], #agt-s-lang-menu, [data-agt-currency-trigger], #agt-s-currency-menu, [data-agt-editor-trigger], #agt-s-editor-menu'
      )
    ) {
      return;
    }
    closeSelectMenu();
  };
  const onDocumentKeyDown = (e: KeyboardEvent) => {
    if (!openSelectMenu) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeSelectMenu({ focusTrigger: true });
    }
  };
  const onWindowResize = () => {
    if (openSelectMenu) closeSelectMenu();
  };
  try {
    window.addEventListener?.('pointerup', onWindowPointerRelease);
    window.addEventListener?.('pointercancel', onWindowPointerRelease);
    window.addEventListener?.('resize', onWindowResize);
    document.addEventListener?.('pointerdown', onDocumentPointerDown, true);
    document.addEventListener?.('keydown', onDocumentKeyDown, true);
  } catch {
    // Ignore in mocked test environments.
  }

  if (document.body) {
    checkAndSyncModal();
    unsubBodyDom = subscribeBodyChildList((mutations) => {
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
  }

  return () => {
    // Preserve active tab & scroll position if the Settings modal is still open during hot-reload.
    persistUiState();
    disposed = true;
    unsubscribeUpdate();
    unsubscribeUpdateProgress();
    unsubscribeSliceChange();
    unsubscribeWallpaper();
    unsubscribePerfRelief();
    unsubscribeLiveConfig();
    clearSavedPillTimer();
    clearUpdateReloadTimer();
    if (wallpaperSliderTimer !== null) {
      clearTimeout(wallpaperSliderTimer);
      wallpaperSliderTimer = null;
    }
    if (wpFileInput) {
      wpFileInput.remove();
      wpFileInput = null;
    }
    try {
      window.removeEventListener?.('pointerup', onWindowPointerRelease);
      window.removeEventListener?.('pointercancel', onWindowPointerRelease);
      window.removeEventListener?.('resize', onWindowResize);
      document.removeEventListener?.('pointerdown', onDocumentPointerDown, true);
      document.removeEventListener?.('keydown', onDocumentKeyDown, true);
    } catch {
      // Ignore in mocked test environments.
    }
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
    if (unsubBodyDom) {
      unsubBodyDom();
      unsubBodyDom = null;
    }
    detachFromModal();
  };
}
