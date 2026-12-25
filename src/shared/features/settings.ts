import type { AmbientGroupId } from './ambient.ts';
import {
  resolveUiLocale,
  UI_LOCALE_PREFERENCES,
  type DisplayCurrency,
  type ThemeConfig,
  type UiLocale,
  type UiLocalePreference,
  type UpdateCheckMode,
} from '../core/config.ts';
import type { PetCompanionMode, PetMotionMode } from './pet.ts';
import type { WallpaperErrorCode, WallpaperFit, WallpaperScope } from './wallpaper.ts';

export type SettingsLocale = UiLocale;
export type SettingsLocalePreference = UiLocalePreference;

export const SETTINGS_LOCALES: readonly SettingsLocalePreference[] = UI_LOCALE_PREFERENCES;

export const SETTINGS_SECTIONS = [
  'general',
  'privacy',
  'wallpaper',
  'ambient',
  'pet',
  'toolbar',
  'menu',
  'panels',
  'perf',
  'connection',
  'updates',
] as const;

export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number];

export interface SettingsSectionMeta {
  navLabel: string;
  title: string;
  subtitle: string;
}

export function isSettingsSectionId(value: unknown): value is SettingsSectionId {
  return (
    typeof value === 'string' &&
    (SETTINGS_SECTIONS as readonly string[]).includes(value)
  );
}

export interface SettingsStrings {
  navGroupTitle: string;
  sections: Record<SettingsSectionId, SettingsSectionMeta>;
  rpcUnavailableBanner: string;
  savingHint: string;
  savedHint: string;

  languageLabel: string;
  languageDesc: string;
  languages: Record<SettingsLocalePreference, string>;
  i18nFillLabel: string;
  i18nFillDesc: string;
  currencyLabel: string;
  currencyDesc: string;
  currencies: Record<DisplayCurrency, string>;
  currencyRateLabel: string;
  currencyRateDesc: string;
  currencyRateAutoSyncedDesc: (relativeTime: string) => string;
  currencyRateManualDesc: string;
  currencyRateRefreshBtn: string;
  currencyRateRefreshingBtn: string;
  currencyRateFetchFailed: string;
  currencyRateInvalidError: string;

  wallpaperEnabledLabel: string;
  wallpaperEnabledDesc: string;
  wallpaperHoleBadge: string;
  wallpaperDropTitle: string;
  wallpaperDropHint: string;
  wallpaperDropActive: string;
  wallpaperUploadingHint: string;
  wallpaperPreviewBadge: string;
  wallpaperPeekBtn: string;
  wallpaperPreviewBubble: string;
  wallpaperPreviewProse: string;
  wallpaperReplaceBtn: string;
  wallpaperClearBtn: string;
  wallpaperScopeLabel: string;
  wallpaperScopes: Record<WallpaperScope, string>;
  wallpaperScopeDescs: Record<WallpaperScope, string>;
  wallpaperFitLabel: string;
  wallpaperFits: Record<WallpaperFit, string>;
  wallpaperFitDescs: Record<WallpaperFit, string>;
  wallpaperReplyCardLabel: string;
  wallpaperReplyCardDesc: string;
  wallpaperOpacityLabel: string;
  wallpaperBlurLabel: string;
  wallpaperScrimLabel: string;
  wallpaperSurfaceOpacityLabel: string;
  wallpaperSliderHint: string;
  wallpaperResetBtn: string;
  wallpaperPreviewingHint: string;
  wallpaperErrors: Record<WallpaperErrorCode, string>;

  ambientEnabledLabel: string;
  ambientEnabledDesc: string;
  ambientThemeLabel: string;
  ambientAutoLabel: string;
  ambientAutoDesc: (resolvedName: string) => string;
  ambientGroupAll: string;
  ambientGroups: Record<AmbientGroupId, string>;
  ambientCornersLabel: string;
  ambientCornersDesc: string;
  ambientPetLinkLabel: string;
  ambientPetLinkDesc: string;
  ambientHideNativeLabel: string;
  ambientHideNativeDesc: string;
  ambientEventFxLabel: string;
  ambientEventFxDesc: string;

  petEnabledLabel: string;
  petEnabledDesc: string;
  petPresetLabel: string;
  petPresetDesc: string;
  petMotionLabel: string;
  petMotions: Record<PetMotionMode, string>;
  petMotionDescs: Record<PetMotionMode, string>;
  petCompanionsLabel: string;
  petCompanions: Record<PetCompanionMode, string>;
  petCompanionDescs: Record<PetCompanionMode, string>;
  petGlowLabel: string;
  petGlowDesc: string;
  petToastLabel: string;
  petToastDesc: string;
  petInteractLabel: string;
  petInteractDesc: string;
  petNightLabel: string;
  petNightDesc: string;

  secPanelsWorkspace: string;
  secPanelsAnalytics: string;
  toolbarEnabledLabel: string;
  toolbarEnabledDesc: string;
  toolbarContextLabel: string;
  toolbarContextDesc: string;
  toolbarQuotaLabel: string;
  toolbarQuotaDesc: string;
  toolbarOtherPoolsLabel: string;
  toolbarOtherPoolsDesc: string;
  toolbarActionsLabel: string;
  toolbarActionsDesc: string;
  secInputAssist: string;
  inputAssistEnabledLabel: string;
  inputAssistEnabledDesc: string;
  inputAssistImageCompressLabel: string;
  inputAssistImageCompressDesc: string;
  inputAssistPasteCollapseLabel: string;
  inputAssistPasteCollapseDesc: string;
  inputAssistFileLinkLabel: string;
  inputAssistFileLinkDesc: string;
  inputAssistImageBatchLabel: string;
  inputAssistImageBatchDesc: string;
  inputAssistSshParseLabel: string;
  inputAssistSshParseDesc: string;
  menuEnabledLabel: string;
  menuEnabledDesc: string;
  menuFileEnabledLabel: string;
  menuFileEnabledDesc: string;
  menuEditorLabel: string;
  menuEditorDesc: string;
  menuEditorAutoDetected: (label: string) => string;
  menuEditorAutoNone: string;
  menuEditorCustomOption: string;
  menuEditorNotFoundSuffix: string;
  menuEditorRefreshBtn: string;
  menuEditorRefreshingBtn: string;
  menuCustomEditorLabel: string;
  menuCustomEditorDesc: string;
  menuCustomEditorPlaceholder: string;
  menuCustomEditorInvalidError: string;
  menuCustomEditorWinCmdError: string;
  sidebarEnabledLabel: string;
  sidebarEnabledDesc: string;
  sidebarOverviewStatsLabel: string;
  sidebarOverviewStatsDesc: string;
  sidebarHoverStatsLabel: string;
  sidebarHoverStatsDesc: string;
  sidebarFolderDropLabel: string;
  sidebarFolderDropDesc: string;
  sidebarActivityViewLabel: string;
  sidebarActivityViewDesc: string;
  sidebarMaskProjectNamesLabel: string;
  sidebarMaskProjectNamesDesc: string;
  sidebarMaskConversationTitlesLabel: string;
  sidebarMaskConversationTitlesDesc: string;
  overviewProgressLabel: string;
  overviewProgressDesc: string;
  turnMetricsEnabledLabel: string;
  turnMetricsEnabledDesc: string;
  homeEnabledLabel: string;
  homeEnabledDesc: string;
  monitorEnabledLabel: string;
  monitorEnabledDesc: string;
  perfEnabledLabel: string;
  perfEnabledDesc: string;
  perfIdleAutoGcLabel: string;
  perfIdleAutoGcDesc: string;

  versionLabel: string;
  versionUnknown: string;
  backupPrefix: string;
  noBackup: string;
  lastCheckedPrefix: string;
  neverChecked: string;
  updateCheckModeLabel: string;
  updateCheckModes: Record<UpdateCheckMode, string>;
  updateCheckModeDescs: Record<UpdateCheckMode, string>;
  updateAvailableBadge: (latest: string) => string;
  upToDateBadge: string;
  dismissedToolbarNote: string;
  checkUpdateBtn: string;
  checkingUpdateBtn: string;
  applyUpdateBtn: string;
  applyingUpdateBtn: string;
  retryUpdateBtn: string;
  rollbackBtn: string;
  rollingBackBtn: string;
  updateSteps: readonly [string, string, string, string];
  updateStageManifest: (version: string | null) => string;
  updateStageDownloading: (asset: string | null) => string;
  updateStageVerifying: string;
  updateStageDeploying: string;
  updateStageError: (stepNum: number) => string;
  updateMetricConnecting: string;
  updateMetricDownloadedOnly: (received: string) => string;
  updateMetricVerifying: string;
  updateMetricDone: string;
  updateMetricTimeout: string;
  updateMetricFailed: string;
  statusUpToDate: (version: string) => string;
  statusUpdateAvailable: (latest: string) => string;
  statusAppliedRestarting: (version: string) => string;
  statusAppliedReloaded: (version: string) => string;
  statusReloadTimeout: (version: string) => string;
  statusReloadTimeoutDetail: string;
  statusRolledBack: (version: string, restarting: boolean) => string;

  changelogToggleLabel: string;
  changelogPendingTitle: (latest: string) => string;
  changelogPendingRangeTitle: (from: string, to: string) => string;
  changelogNewBadge: string;
  changelogCurrentBadge: string;
  changelogLoading: string;
  changelogEmpty: string;
  changelogViewGithub: string;

  cdpAutoRelaunchLabel: string;
  cdpAutoRelaunchDesc: string;
  cdpGoMemLimitLabel: string;
  cdpGoMemLimitDesc: string;
  cdpGoMemLimitOff: string;
  cdpGoMemLimitGb: (gb: number) => string;
  cdpFallbackPortLabel: string;
  cdpFallbackPortDesc: string;
  cdpPortFileLabel: string;
  cdpPortFileDesc: string;
  cdpPortFilePlaceholder: string;
  saveCdpBtn: string;
  invalidPortError: string;
}

const EN_STRINGS: SettingsStrings = {
  navGroupTitle: 'Helper',
  sections: {
    general: {
      navLabel: 'General',
      title: 'General',
      subtitle:
        'Configure helper language, missing translation fallback, display currency, and exchange rate.',
    },
    privacy: {
      navLabel: 'Privacy',
      title: 'Privacy',
      subtitle: 'Blur project names, account details, and conversation titles on screen.',
    },
    wallpaper: {
      navLabel: 'Wallpaper',
      title: 'Wallpaper',
      subtitle: 'Use a local image as the background and fine-tune fit, reply cards, and opacity.',
    },
    ambient: {
      navLabel: 'Ambient',
      title: 'Ambient',
      subtitle: 'Customize seasonal and festival accents, corner details, and active border glow.',
    },
    pet: {
      navLabel: 'Desk Pet',
      title: 'Desk Pet',
      subtitle: 'Keep pixel pets on the composer border reacting to live AI activity.',
    },
    toolbar: {
      navLabel: 'Toolbar',
      title: 'Toolbar',
      subtitle: 'Manage the composer status capsule, context usage, quota, and quick actions.',
    },
    menu: {
      navLabel: 'Context Menu',
      title: 'Context Menu',
      subtitle: 'Configure conversation and file right-click menus and external editor integration.',
    },
    panels: {
      navLabel: 'Panels',
      title: 'Panels',
      subtitle: 'Toggle sidebar timers, hover cards, Overview metrics, Home activity, and call logs.',
    },
    perf: {
      navLabel: 'Performance',
      title: 'Performance',
      subtitle: 'Manage the performance monitor and idle memory cleanup.',
    },
    connection: {
      navLabel: 'Connection',
      title: 'Connection',
      subtitle: 'Configure automatic CDP debug port relaunch, fallback port, and port file path.',
    },
    updates: {
      navLabel: 'Updates',
      title: 'Updates',
      subtitle: 'Check for updates, install or roll back versions, and read release notes.',
    },
  },
  rpcUnavailableBanner:
    'Disconnected from the helper daemon. Restart the background process to save changes.',
  savingHint: 'Saving…',
  savedHint: 'Saved',

  languageLabel: 'Helper language',
  languageDesc: 'Choose display language for helper panels, toolbar, and tips. Defaults to the app language.',
  languages: {
    auto: 'Follow app',
    zh: '简体中文',
    en: 'English',
  },
  i18nFillLabel: 'Fill missing Chinese',
  i18nFillDesc:
    'Translate remaining untranslated English UI without overwriting native Chinese. Customize terms in i18n.override.json.',
  currencyLabel: 'Display currency',
  currencyDesc:
    'Choose the currency used for estimated costs across session stats, quota budget, and session call logs.',
  currencies: {
    usd: 'USD ($)',
    cny: 'CNY (¥)',
  },
  currencyRateLabel: 'USD to CNY rate',
  currencyRateDesc: 'Auto-syncs live reference rate every 24h (default 7.2).',
  currencyRateAutoSyncedDesc: (relativeTime) => `Auto live rate, updated ${relativeTime}`,
  currencyRateManualDesc: 'Manual rate, click Refresh to sync live rate.',
  currencyRateRefreshBtn: 'Refresh',
  currencyRateRefreshingBtn: 'Syncing…',
  currencyRateFetchFailed: 'Failed to fetch live rate; keeping current value.',
  currencyRateInvalidError: 'Rate must be a number between 0.01 and 100 (up to 4 decimals).',

  wallpaperEnabledLabel: 'Custom wallpaper',
  wallpaperEnabledDesc: 'Use a local image as the app background.',
  wallpaperHoleBadge: 'Paused for browser view',
  wallpaperDropTitle: 'Click to choose an image, or drag and drop here',
  wallpaperDropHint: 'Supports JPG / PNG / WebP / GIF / AVIF up to 10 MB (GIF up to 8 MB).',
  wallpaperDropActive: 'Release to apply wallpaper',
  wallpaperUploadingHint: 'Processing and saving image…',
  wallpaperPreviewBadge: 'Readability preview',
  wallpaperPeekBtn: 'Hold to peek',
  wallpaperPreviewBubble: 'Check chat & code legibility',
  wallpaperPreviewProse: 'Adaptive scrim keeps prose and code blocks clear.',
  wallpaperReplaceBtn: 'Replace',
  wallpaperClearBtn: 'Clear',
  wallpaperScopeLabel: 'Display area',
  wallpaperScopes: {
    chat: 'Conversation',
    window: 'Full window',
  },
  wallpaperScopeDescs: {
    chat: 'Show only inside the conversation pane while keeping side panels solid.',
    window: 'Span the full window with unified translucent panels.',
  },
  wallpaperFitLabel: 'Image fit',
  wallpaperFits: {
    cover: 'Cover',
    contain: 'Contain',
    fill: 'Stretch',
    tile: 'Tile',
    none: 'Original',
  },
  wallpaperFitDescs: {
    cover: 'Scale to fill the area and crop excess edges.',
    contain: 'Show the full image with theme background filling extra space.',
    fill: 'Stretch the image to fill the entire area.',
    tile: 'Repeat at original size across the area.',
    none: 'Center at original pixel size without scaling.',
  },
  wallpaperReplyCardLabel: 'AI reply cards',
  wallpaperReplyCardDesc:
    'Place each AI reply on a light translucent card for readability while keeping margins clear.',
  wallpaperOpacityLabel: 'Opacity',
  wallpaperBlurLabel: 'Blur',
  wallpaperScrimLabel: 'Readability scrim',
  wallpaperSurfaceOpacityLabel: 'Panel opacity',
  wallpaperSliderHint: 'Updates live while dragging; saves on release.',
  wallpaperResetBtn: 'Reset',
  wallpaperPreviewingHint: 'Previewing',
  wallpaperErrors: {
    'unsupported-format':
      'Unsupported format. Only JPG, PNG, WebP, GIF, and AVIF images are allowed.',
    'file-too-large': 'Image exceeds the size limit (10 MB; 8 MB for GIF).',
    'invalid-magic-bytes': 'File content does not match the image format.',
    'empty-file': 'Selected image file is empty.',
    'decode-failed': 'Failed to decode image. The file may be corrupted.',
    'io-failed': 'Failed to save or read the wallpaper file.',
    'no-media': 'No wallpaper is currently saved.',
    'symlink-blocked': 'Symbolic links are not allowed for wallpaper files.',
  },

  ambientEnabledLabel: 'Enable ambient accents',
  ambientEnabledDesc: 'Show subtle seasonal or festival accents along the composer border.',
  ambientThemeLabel: 'Style',
  ambientAutoLabel: 'Auto by season & festival',
  ambientAutoDesc: (resolvedName) =>
    resolvedName
      ? `Updates with the calendar (Current: ${resolvedName})`
      : 'Switch automatically for seasons and major festivals.',
  ambientGroupAll: 'All',
  ambientGroups: {
    season: 'Seasons',
    cozy: 'Cozy',
    festival: 'Festivals',
  },
  ambientCornersLabel: 'Corner details',
  ambientCornersDesc: 'Add subtle animated diagonal corner accents inside the composer.',
  ambientPetLinkLabel: 'Desk pet reactions',
  ambientPetLinkDesc: 'Let desk pets react to every theme with hats, umbrellas, lanterns, or footprints.',
  ambientHideNativeLabel: 'Hide native winter snow',
  ambientHideNativeDesc: 'Hide Antigravity’s built-in snow and frost overlay while enabled.',
  ambientEventFxLabel: 'Status event effects',
  ambientEventFxDesc:
    'Short stage effects for errors, approvals, compacting, web search, commands, and completions; independent of ambient themes.',

  petEnabledLabel: 'Enable desk pet',
  petEnabledDesc: 'Show a quiet pixel pet on the composer border reflecting live AI state.',
  petPresetLabel: 'Style',
  petPresetDesc: 'Muted palettes tuned for both light and dark themes.',
  petMotionLabel: 'Movement',
  petMotions: {
    dock: 'Dock right',
    walk: 'Patrol',
  },
  petMotionDescs: {
    dock: 'Stay docked on the right side of the composer border.',
    walk: 'Stroll along the border when idle and pause while working.',
  },
  petCompanionsLabel: 'Count',
  petCompanions: {
    solo: '1',
    duo: '2',
    trio: '3',
  },
  petCompanionDescs: {
    solo: 'Keep a single pet on the composer border.',
    duo: 'Show 2 pets side by side with idle banter.',
    trio: 'Show 3 pets side by side with idle mini skits.',
  },
  petGlowLabel: 'Active border glow',
  petGlowDesc:
    'Subtle glow curving along the composer top corners while active; harmonizes with ambient themes when enabled.',
  petToastLabel: 'Bubbles & compact reminder',
  petToastDesc: 'Show status bubbles and a clickable /compact reminder above 88% context.',
  petInteractLabel: 'Pointer tracking & interactions',
  petInteractDesc: 'Gaze follow, click to pat, drag along the border, and right-click menu.',
  petNightLabel: 'Late-night coffee',
  petNightDesc: 'Show a steaming pixel coffee mug while resting late at night.',

  secPanelsWorkspace: 'Sidebar & Overview',
  secPanelsAnalytics: 'Home & Logs',
  toolbarEnabledLabel: 'Composer toolbar',
  toolbarEnabledDesc: 'Show the status capsule and hover details card beside the composer.',
  toolbarContextLabel: 'Context usage',
  toolbarContextDesc: 'Display context occupancy, remaining capacity, and token breakdown.',
  toolbarQuotaLabel: 'Model quota (7d / 5h)',
  toolbarQuotaDesc: 'Show 7-day and 5-hour remaining quota with reset countdowns.',
  toolbarOtherPoolsLabel: 'Other model pools',
  toolbarOtherPoolsDesc: 'Include non-active model quota pools in the hover card.',
  toolbarActionsLabel: 'Quick actions',
  toolbarActionsDesc: 'Show quick buttons such as one-click /compact inside the card.',
  secInputAssist: 'Input & Paste Assist',
  inputAssistEnabledLabel: 'Enable input & paste assist',
  inputAssistEnabledDesc:
    'Optimize pasting large images, long text, non-image attachments, and SSH commands.',
  inputAssistImageCompressLabel: 'High-clarity image compression (>1 MB)',
  inputAssistImageCompressDesc:
    'Compress pasted or dropped images above 1 MB in-browser while keeping native vision upload intact.',
  inputAssistPasteCollapseLabel: 'Save long pasted text to local file',
  inputAssistPasteCollapseDesc:
    'Auto-save pasted text over 2,000 characters to a local file and insert its path to prevent context overflow.',
  inputAssistFileLinkLabel: 'Convert large & media files to local paths',
  inputAssistFileLinkDesc:
    'Insert local paths for videos, audio, PDFs, spreadsheets, archives, or non-image files over 2 MB.',
  inputAssistImageBatchLabel: 'Convert >9 batch images to absolute paths',
  inputAssistImageBatchDesc:
    'When pasting or dropping more than 9 images at once, insert their local paths instead of uploading all.',
  inputAssistSshParseLabel: 'Extract target from SSH commands',
  inputAssistSshParseDesc:
    'Automatically extract user@host:port when pasting a full ssh command into a remote host field.',
  menuEnabledLabel: 'Right-click quick menu',
  menuEnabledDesc: 'Open a compact action menu on the toolbar and blank conversation areas.',
  menuFileEnabledLabel: 'File context menu',
  menuFileEnabledDesc:
    'Right-click file links, changed files, local artifacts, and file tree items to open, reveal, save, or copy paths.',
  menuEditorLabel: 'External editor',
  menuEditorDesc:
    'Primary editor shown in the file context menu; auto-discovers installed editors by default.',
  menuEditorAutoDetected: (label) => `Auto (${label})`,
  menuEditorAutoNone: 'Auto (Default App)',
  menuEditorCustomOption: 'Custom command',
  menuEditorNotFoundSuffix: ' (Not found)',
  menuEditorRefreshBtn: 'Rescan',
  menuEditorRefreshingBtn: 'Scanning…',
  menuCustomEditorLabel: 'Custom editor command',
  menuCustomEditorDesc:
    'Executable path or command; supports optional {path} and {line} placeholders.',
  menuCustomEditorPlaceholder: 'e.g. /Applications/Cursor.app or nvim +{line} {path}',
  menuCustomEditorInvalidError: 'Unclosed quotes or invalid syntax in custom command.',
  menuCustomEditorWinCmdError: 'Specify the .exe binary directly instead of a .cmd/.bat script.',
  sidebarEnabledLabel: 'Working timer',
  sidebarEnabledDesc: 'Show live elapsed time while running and freeze it until viewed.',
  sidebarHoverStatsLabel: 'Hover card details',
  sidebarHoverStatsDesc: 'Add status, session metrics, and latest message preview to sidebar hover cards.',
  sidebarFolderDropLabel: 'Drag folders to add projects',
  sidebarFolderDropDesc: 'Drop local folders or files onto the left sidebar to create or locate projects.',
  sidebarActivityViewLabel: 'Active sessions & activity view',
  sidebarActivityViewDesc: 'Add an Active Sessions status row below App Performance with hover menu and click-to-toggle list.',
  sidebarMaskProjectNamesLabel: 'Blur project names',
  sidebarMaskProjectNamesDesc:
    'Blur project names (sidebar, breadcrumb, pickers, Home, Settings) and account info.',
  sidebarMaskConversationTitlesLabel: 'Blur conversation titles',
  sidebarMaskConversationTitlesDesc:
    'Blur conversation titles in the sidebar, history list, breadcrumb, hover cards, and call logs.',
  overviewProgressLabel: 'Task progress',
  overviewProgressDesc: 'Show current-turn tool steps and durations in the right Overview panel.',
  sidebarOverviewStatsLabel: 'Session stats',
  sidebarOverviewStatsDesc: 'Show total tokens, cache hit rate, speed, and estimated cost in Overview.',
  turnMetricsEnabledLabel: 'Per-turn usage',
  turnMetricsEnabledDesc: 'Show per-turn tokens, cache hit rate, speed, and estimated cost on each AI reply toolbar with hover detail cards.',
  homeEnabledLabel: 'Home activity panel',
  homeEnabledDesc: 'Show local activity heatmaps and model trends on the New Conversation page.',
  monitorEnabledLabel: 'Session call logs',
  monitorEnabledDesc: 'Add a sidebar entry to inspect cross-session requests, cache drops, and cost.',
  perfEnabledLabel: 'App performance monitor',
  perfEnabledDesc:
    'Add a sidebar entry to inspect UI jank, forced reflows, DOM growth, and process memory on demand.',
  perfIdleAutoGcLabel: 'Idle automatic garbage collection',
  perfIdleAutoGcDesc:
    'Trigger low-frequency memory cleanup only when no AI turn is running, the user is idle, and JS heap exceeds 512 MB (15 min cooldown).',

  versionLabel: 'Installed version',
  versionUnknown: 'Development build',
  backupPrefix: 'Backup',
  noBackup: 'No backup',
  lastCheckedPrefix: 'Last checked',
  neverChecked: 'Never',
  updateCheckModeLabel: 'Check for updates',
  updateCheckModes: {
    auto: 'Auto',
    manual: 'Manual',
  },
  updateCheckModeDescs: {
    auto: 'Check silently on launch and every 30 minutes, notifying only.',
    manual: 'Disable background auto-checks; check when opening Settings or manually.',
  },
  updateAvailableBadge: (latest) => `v${latest} available`,
  upToDateBadge: 'Up to date',
  dismissedToolbarNote: 'Dismissed in toolbar, still available here',
  checkUpdateBtn: 'Check for updates',
  checkingUpdateBtn: 'Checking…',
  applyUpdateBtn: 'Update now',
  applyingUpdateBtn: 'Updating…',
  retryUpdateBtn: 'Retry update',
  rollbackBtn: 'Rollback',
  rollingBackBtn: 'Rolling back…',
  updateSteps: ['Check manifest', 'Download package', 'Extract & verify', 'Deploy & restart'],
  updateStageManifest: (version) =>
    version ? `Fetching v${version} release manifest…` : 'Fetching release manifest…',
  updateStageDownloading: (asset) =>
    asset ? `Downloading update package (${asset})` : 'Downloading update bundles',
  updateStageVerifying: 'Extracting & verifying SHA-256…',
  updateStageDeploying: 'Backing up & deploying runtime…',
  updateStageError: (stepNum) => `Update interrupted (step ${stepNum} failed)`,
  updateMetricConnecting: 'Connecting to GitHub',
  updateMetricDownloadedOnly: (received) => `Downloaded ${received}`,
  updateMetricVerifying: 'SHA-256 verify',
  updateMetricDone: 'Done 100%',
  updateMetricTimeout: 'Timed out',
  updateMetricFailed: 'Interrupted',
  statusUpToDate: (version) => `Up to date (v${version}).`,
  statusUpdateAvailable: (latest) => `New version v${latest} is available.`,
  statusAppliedRestarting: (version) => `Updated to v${version}. Restarting daemon…`,
  statusAppliedReloaded: (version) => `Updated to v${version} and reloaded.`,
  statusReloadTimeout: (version) =>
    version
      ? `Updated to v${version}, but daemon reload timed out.`
      : 'Updated, but daemon reload timed out.',
  statusReloadTimeoutDetail:
    'Restart the background service (e.g. run "antigravity-helper install") or reopen Antigravity.',
  statusRolledBack: (version, restarting) =>
    restarting
      ? `Rolled back to v${version}. Restarting daemon…`
      : `Rolled back to v${version}.`,

  changelogToggleLabel: 'Release notes',
  changelogPendingTitle: (latest) => `What's new in v${latest}`,
  changelogPendingRangeTitle: (from, to) => `Changes from v${from} to v${to}`,
  changelogNewBadge: 'New',
  changelogCurrentBadge: 'Current',
  changelogLoading: 'Loading release notes…',
  changelogEmpty: 'No release notes bundled in this build.',
  changelogViewGithub: 'All releases on GitHub',

  cdpAutoRelaunchLabel: 'Auto-enable debug port on launch',
  cdpAutoRelaunchDesc:
    'Relaunch once on cold starts without a debug port when no chat is running.',
  cdpGoMemLimitLabel: 'Core engine memory cap (GOMEMLIMIT)',
  cdpGoMemLimitDesc:
    'Inject a Go soft heap limit for language_server when relaunching Antigravity (applies on next launch).',
  cdpGoMemLimitOff: 'Off',
  cdpGoMemLimitGb: (gb) => `${gb} GB`,
  cdpFallbackPortLabel: 'Fallback debug port',
  cdpFallbackPortDesc: 'Port used when DevToolsActivePort cannot be found (1–65535).',
  cdpPortFileLabel: 'Custom port file path',
  cdpPortFileDesc: 'Optional path to DevToolsActivePort. Leave blank for the default location.',
  cdpPortFilePlaceholder: 'System default',
  saveCdpBtn: 'Save',
  invalidPortError: 'Fallback port must be an integer between 1 and 65535.',
};

const ZH_STRINGS: SettingsStrings = {
  navGroupTitle: '助手',
  sections: {
    general: {
      navLabel: '通用',
      title: '通用',
      subtitle: '设置助手语言、英文补全、费用币种与参考汇率。',
    },
    privacy: {
      navLabel: '隐私打码',
      title: '隐私打码',
      subtitle: '模糊界面中的项目名称、账号信息与会话标题，方便截图与录屏。',
    },
    wallpaper: {
      navLabel: '背景壁纸',
      title: '背景壁纸',
      subtitle: '使用本地图片作为背景，调节填充方式、回复卡片与视觉透明度。',
    },
    ambient: {
      navLabel: '节日氛围',
      title: '节日氛围',
      subtitle: '自定义输入框边缘的季节与节日装饰、边角细节及活跃态微光。',
    },
    pet: {
      navLabel: '电子宠物',
      title: '电子宠物',
      subtitle: '在输入框顶边养一只实时反馈状态的像素电子宠物。',
    },
    toolbar: {
      navLabel: '底部工具条',
      title: '底部工具条',
      subtitle: '管理输入框底栏胶囊、上下文占用、模型额度与快捷操作。',
    },
    menu: {
      navLabel: '右键菜单',
      title: '右键菜单',
      subtitle: '管理会话右键、文件右键菜单以及打开本地文件的外部编辑器。',
    },
    panels: {
      navLabel: '界面面板',
      title: '界面面板',
      subtitle: '控制侧边栏计时、悬停详情卡片、右侧概览、首页工作强度与请求日志。',
    },
    perf: {
      navLabel: '性能优化',
      title: '性能优化',
      subtitle: '管理性能诊断入口与空闲自动内存回收。',
    },
    connection: {
      navLabel: '调试连接',
      title: '调试连接',
      subtitle: '配置客户端调试端口（CDP）自动启用、备用端口与端口文件路径。',
    },
    updates: {
      navLabel: '版本更新',
      title: '版本更新',
      subtitle: '查看当前版本、检查与安装更新、回滚备份或浏览更新日志。',
    },
  },
  rpcUnavailableBanner: '与后台服务连接已断开，请重启助手进程后再保存修改。',
  savingHint: '正在保存…',
  savedHint: '已保存',

  languageLabel: '助手语言',
  languageDesc: '控制助手面板、工具条与提示的显示语言，默认跟随客户端。',
  languages: {
    auto: '跟随客户端',
    zh: '简体中文',
    en: 'English',
  },
  i18nFillLabel: '补全未翻译英文',
  i18nFillDesc:
    '自动翻译客户端尚未汉化的英文界面，不覆盖官方中文，可在 i18n.override.json 中自定义词条。',
  currencyLabel: '费用币种',
  currencyDesc: '设置会话统计、底栏配额与请求日志中估算费用的显示币种。',
  currencies: {
    usd: '美元 ($)',
    cny: '人民币 (¥)',
  },
  currencyRateLabel: '美元兑人民币汇率',
  currencyRateDesc: '自动汇率，每 24 小时同步实时参考汇率（默认 7.2）。',
  currencyRateAutoSyncedDesc: (relativeTime) => `自动汇率，上次同步：${relativeTime}`,
  currencyRateManualDesc: '手动汇率，点击刷新可恢复同步实时汇率。',
  currencyRateRefreshBtn: '刷新',
  currencyRateRefreshingBtn: '刷新中…',
  currencyRateFetchFailed: '实时汇率获取失败，已保留当前汇率。',
  currencyRateInvalidError: '汇率须为 0.01 到 100 之间的数字（最多 4 位小数）。',

  wallpaperEnabledLabel: '自定义背景图',
  wallpaperEnabledDesc: '使用本地图片作为客户端背景。',
  wallpaperHoleBadge: '内置浏览器避让中',
  wallpaperDropTitle: '点击选择图片，或直接拖到此处',
  wallpaperDropHint: '支持 JPG / PNG / WebP / GIF / AVIF，上限 10 MB（GIF 8 MB）。',
  wallpaperDropActive: '松开即可应用背景图',
  wallpaperUploadingHint: '正在处理并保存图片…',
  wallpaperPreviewBadge: '可读性预览',
  wallpaperPeekBtn: '按住看实景',
  wallpaperPreviewBubble: '对比正文与代码块清晰度',
  wallpaperPreviewProse: '调节遮罩让正文与代码块保持清晰对比。',
  wallpaperReplaceBtn: '更换图片',
  wallpaperClearBtn: '清除',
  wallpaperScopeLabel: '显示范围',
  wallpaperScopes: {
    chat: '仅会话区',
    window: '全窗口',
  },
  wallpaperScopeDescs: {
    chat: '仅显示在会话区内，侧边栏与辅面板保持纯色。',
    window: '铺满整个窗口，侧边栏与辅面板随面板浓度联动半透明。',
  },
  wallpaperFitLabel: '填充方式',
  wallpaperFits: {
    cover: '铺满',
    contain: '完整',
    fill: '拉伸',
    tile: '平铺',
    none: '原尺寸',
  },
  wallpaperFitDescs: {
    cover: '等比缩放铺满区域，裁切多余边缘。',
    contain: '完整展示整张图片，留白处透出主题底色。',
    fill: '直接拉伸填满整个区域。',
    tile: '按原图尺寸重复平铺，适合纹理图案。',
    none: '不做缩放，按原尺寸居中显示。',
  },
  wallpaperReplyCardLabel: 'AI 回复卡片',
  wallpaperReplyCardDesc: '为每条 AI 回复叠加轻透卡片底板，提升正文可读性并保留四周原图。',
  wallpaperOpacityLabel: '图片透明度',
  wallpaperBlurLabel: '背景模糊',
  wallpaperScrimLabel: '护眼遮罩',
  wallpaperSurfaceOpacityLabel: '面板浓度',
  wallpaperSliderHint: '拖动实时预览，松手自动保存。',
  wallpaperResetBtn: '恢复默认',
  wallpaperPreviewingHint: '实时预览中',
  wallpaperErrors: {
    'unsupported-format': '不支持的图片格式，仅支持 JPG / PNG / WebP / GIF / AVIF。',
    'file-too-large': '图片体积超出上限（上限 10 MB，GIF 8 MB）。',
    'invalid-magic-bytes': '文件内容与图片格式不匹配。',
    'empty-file': '所选图片文件为空。',
    'decode-failed': '图片解码失败，文件可能已损坏。',
    'io-failed': '保存或读取背景图失败，请检查目录权限。',
    'no-media': '当前未保存背景图。',
    'symlink-blocked': '出于安全限制，不允许使用符号链接图片。',
  },

  ambientEnabledLabel: '启用节日氛围',
  ambientEnabledDesc: '在输入框边缘显示轻量季节与节日装饰，不影响阅读与输入。',
  ambientThemeLabel: '氛围风格',
  ambientAutoLabel: '按季节与节日自动切换',
  ambientAutoDesc: (resolvedName) =>
    resolvedName
      ? `随季节与各大节日自动切换，当前：${resolvedName}`
      : '随季节与各大节日自动切换。',
  ambientGroupAll: '全部',
  ambientGroups: {
    season: '四季',
    cozy: '日常',
    festival: '节日',
  },
  ambientCornersLabel: '边角装饰',
  ambientCornersDesc: '在输入框对角叠加带轻动效的细部装饰。',
  ambientPetLinkLabel: '电子宠物联动',
  ambientPetLinkDesc: '让电子宠物按当前氛围切换道具与互动，如圣诞帽、撑伞、提灯或踩雪。',
  ambientHideNativeLabel: '隐藏原生冬日特效',
  ambientHideNativeDesc: '开启时自动隐藏应用自带的雪花与冰霜层，避免重叠。',
  ambientEventFxLabel: '状态事件特效',
  ambientEventFxDesc:
    '在报错、等待审批、压缩、联网、跑命令、超频与完成时触发短时舞台特效，可独立于节日氛围开关。',

  petEnabledLabel: '启用电子宠物',
  petEnabledDesc: '在输入框顶边显示低饱和像素电子宠物，实时反馈运行状态。',
  petPresetLabel: '外观风格',
  petPresetDesc: '兼顾浅色与深色主题的哑光配色。',
  petMotionLabel: '活动方式',
  petMotions: {
    dock: '固定停靠',
    walk: '顶边巡逻',
  },
  petMotionDescs: {
    dock: '安静停靠在输入框顶边右侧。',
    walk: '空闲时沿顶边慢速巡逻，开始工作时自动停下。',
  },
  petCompanionsLabel: '宠物数量',
  petCompanions: {
    solo: '1 只',
    duo: '2 只',
    trio: '3 只',
  },
  petCompanionDescs: {
    solo: '仅保留一只电子宠物，简洁不打扰。',
    duo: '两只电子宠物并排，空闲时会轻度互动。',
    trio: '三只电子宠物并排，空闲时触发迷你情景互动。',
  },
  petGlowLabel: '活跃态微光',
  petGlowDesc: '工作时沿输入框圆角顶边柔和流动；开启节日氛围时自动融入当前风格，未开启则呈现独立微光。',
  petToastLabel: '气泡与压缩提醒',
  petToastDesc: '展示状态短句与互动气泡，上下文高于 88% 时提示压缩。',
  petInteractLabel: '指针追踪与互动',
  petInteractDesc: '支持目光跟随、点击互动、顶边拖动与右键菜单。',
  petNightLabel: '深夜咖啡彩蛋',
  petNightDesc: '深夜打盹时在电子宠物身旁放一杯冒热气的像素咖啡。',

  secPanelsWorkspace: '侧边栏与概览',
  secPanelsAnalytics: '首页与日志',
  toolbarEnabledLabel: '底栏工具条',
  toolbarEnabledDesc: '在输入框底栏展示紧凑摘要胶囊与悬浮详情卡。',
  toolbarContextLabel: '上下文占用',
  toolbarContextDesc: '显示当前会话占用率、剩余容量与 Token 构成。',
  toolbarQuotaLabel: '模型额度（7 天 / 5 小时）',
  toolbarQuotaDesc: '显示 7 天与 5 小时剩余额度及重置倒计时。',
  toolbarOtherPoolsLabel: '其他模型池',
  toolbarOtherPoolsDesc: '在悬浮详情卡中同时展示非当前模型的配额池。',
  toolbarActionsLabel: '快捷操作',
  toolbarActionsDesc: '在卡片内提供一键 /compact 等常用操作。',
  secInputAssist: '输入粘贴增强',
  inputAssistEnabledLabel: '启用粘贴与输入增强',
  inputAssistEnabledDesc: '优化聊天输入框粘贴大图、超长文本、大文件与 SSH 命令时的体验。',
  inputAssistImageCompressLabel: '大图无感高清压缩',
  inputAssistImageCompressDesc:
    '粘贴或拖入超过 1 MB 的图片时自动高清缩放压缩，保留原生识图体验并加速响应。',
  inputAssistPasteCollapseLabel: '超长文本转本地文件',
  inputAssistPasteCollapseDesc:
    '粘贴超过 2000 字的文本或日志时自动保存为本地文件并插入路径，防止撑爆上下文。',
  inputAssistFileLinkLabel: '大文件与音视频转路径',
  inputAssistFileLinkDesc:
    '粘贴或拖入视频、音频、文档、压缩包或超过 2 MB 的非图片文件时直接插入本地路径。',
  inputAssistImageBatchLabel: '批量多图转绝对路径',
  inputAssistImageBatchDesc:
    '单次粘贴或拖入超过 9 张图片时自动转为本机绝对路径，避免多图占满上下文。',
  inputAssistSshParseLabel: 'SSH 命令自动提取地址',
  inputAssistSshParseDesc: '在远程主机输入框粘贴完整 ssh 命令时自动提取 user@host:port。',
  menuEnabledLabel: '右键快捷菜单',
  menuEnabledDesc: '在工具条与会话空白区域右键呼出快捷操作菜单。',
  menuFileEnabledLabel: '文件右键菜单',
  menuFileEnabledDesc:
    '在会话文件链接、变更文件卡片、本地 Artifact 与文件树上右键呼出文件操作菜单。',
  menuEditorLabel: '外部编辑器',
  menuEditorDesc: '文件右键菜单中用于打开本地文件的主编辑器，默认自动发现本机已安装应用。',
  menuEditorAutoDetected: (label) => `自动发现（${label}）`,
  menuEditorAutoNone: '自动发现（系统默认应用）',
  menuEditorCustomOption: '自定义命令',
  menuEditorNotFoundSuffix: '（未检测到）',
  menuEditorRefreshBtn: '重新检测',
  menuEditorRefreshingBtn: '检测中…',
  menuCustomEditorLabel: '自定义编辑器命令',
  menuCustomEditorDesc: '填写可执行路径或命令，可选 {path} 与 {line} 占位符，留空默认追加文件路径。',
  menuCustomEditorPlaceholder: '例如：/Applications/Cursor.app 或 nvim +{line} {path}',
  menuCustomEditorInvalidError: '命令格式有误（请检查引号是否闭合）。',
  menuCustomEditorWinCmdError: 'Windows 下请直接填写 .exe 路径，不要使用 .cmd/.bat 脚本。',
  sidebarEnabledLabel: '工作时长计时',
  sidebarEnabledDesc: '运行中实时计时，完成后保留耗时直到查看已读。',
  sidebarHoverStatsLabel: '悬停详情卡片',
  sidebarHoverStatsDesc: '在侧边栏悬停卡片底部追加状态、统计与最新消息预览。',
  sidebarFolderDropLabel: '拖拽文件夹添加项目',
  sidebarFolderDropDesc: '将本地文件夹或文件拖入左侧栏即可静默添加项目，已存在自动定位。',
  sidebarActivityViewLabel: '活跃会话与活动视图',
  sidebarActivityViewDesc: '在左侧栏性能诊断下方显示活跃状态，悬停弹出悬浮菜单，单击或按 ⌥⌘U 切换完整列表。',
  sidebarMaskProjectNamesLabel: '项目名打码',
  sidebarMaskProjectNamesDesc:
    '模糊侧边栏、顶部面包屑、选择器、首页与设置中的项目名及左下角账号信息。',
  sidebarMaskConversationTitlesLabel: '会话标题打码',
  sidebarMaskConversationTitlesDesc:
    '模糊侧边栏、历史列表、顶部面包屑、悬停卡片与请求日志中的会话标题。',
  overviewProgressLabel: '任务进度',
  overviewProgressDesc: '在右侧概览展示本轮工具调用步骤与耗时。',
  sidebarOverviewStatsLabel: '会话统计',
  sidebarOverviewStatsDesc: '在右侧概览展示累计 Token、缓存命中、速度与估算费用。',
  turnMetricsEnabledLabel: '单轮对话消耗',
  turnMetricsEnabledDesc: '在每条 AI 回复操作栏后展示本轮 Token、缓存命中、速度与估算费用，悬停查看完整详情。',
  homeEnabledLabel: '首页工作强度',
  homeEnabledDesc: '在新建会话首页展示活跃热力图与模型趋势。',
  monitorEnabledLabel: '请求日志',
  monitorEnabledDesc: '在左侧栏添加入口，查看跨会话请求明细与缓存骤降。',
  perfEnabledLabel: '性能诊断',
  perfEnabledDesc: '在左侧栏添加入口，被动捕获卡顿长帧并按需查看进程内存、DOM 增长与归因。',
  perfIdleAutoGcLabel: '空闲自动内存回收',
  perfIdleAutoGcDesc: '仅在无运行中对话、用户空闲且 JS 堆超过 512 MB 时后台低频回收内存（至少间隔 15 分钟）。',

  versionLabel: '当前版本',
  versionUnknown: '本地开发版',
  backupPrefix: '上一版本备份',
  noBackup: '暂无备份',
  lastCheckedPrefix: '上次检查',
  neverChecked: '尚未检查',
  updateCheckModeLabel: '检查更新方式',
  updateCheckModes: {
    auto: '自动',
    manual: '手动',
  },
  updateCheckModeDescs: {
    auto: '启动时及每 30 分钟后台静默检查，仅提示不自动安装。',
    manual: '关闭后台自动提醒，仅在打开设置或手动点击时检查。',
  },
  updateAvailableBadge: (latest) => `发现 v${latest}`,
  upToDateBadge: '已是最新',
  dismissedToolbarNote: '底栏已忽略，仍可在此更新',
  checkUpdateBtn: '检查更新',
  checkingUpdateBtn: '检查中…',
  applyUpdateBtn: '立即更新',
  applyingUpdateBtn: '更新中…',
  retryUpdateBtn: '重试更新',
  rollbackBtn: '回滚版本',
  rollingBackBtn: '回滚中…',
  updateSteps: ['检查清单', '下载压缩包', '解压与校验', '部署并重启'],
  updateStageManifest: (version) =>
    version ? `正在获取 v${version} 版本清单与校验值…` : '正在获取版本清单与校验值…',
  updateStageDownloading: (asset) =>
    asset ? `正在下载更新包（${asset}）` : '正在下载更新产物',
  updateStageVerifying: '正在内存中解压并校验 SHA-256…',
  updateStageDeploying: '正在备份旧版并替换运行时文件…',
  updateStageError: (stepNum) => `更新中断（第 ${stepNum} 步失败）`,
  updateMetricConnecting: '连接 GitHub Releases',
  updateMetricDownloadedOnly: (received) => `已下载 ${received}`,
  updateMetricVerifying: 'SHA-256 校验',
  updateMetricDone: '已完成 100%',
  updateMetricTimeout: '重启超时',
  updateMetricFailed: '已中断',
  statusUpToDate: (version) => `已是最新版本（v${version}）。`,
  statusUpdateAvailable: (latest) => `发现新版本 v${latest}。`,
  statusAppliedRestarting: (version) => `已更新至 v${version}，正在重启后台服务…`,
  statusAppliedReloaded: (version) => `已更新至 v${version} 并完成重载。`,
  statusReloadTimeout: (version) =>
    version
      ? `已更新至 v${version}，但后台服务重启超时。`
      : '已完成更新，但后台服务重启超时。',
  statusReloadTimeoutDetail:
    '请重新启动后台服务（如执行 antigravity-helper install）或重新打开 Antigravity。',
  statusRolledBack: (version, restarting) =>
    restarting ? `已回滚至 v${version}，正在重启后台服务…` : `已回滚至 v${version}。`,

  changelogToggleLabel: '更新日志',
  changelogPendingTitle: (latest) => `v${latest} 更新内容`,
  changelogPendingRangeTitle: (from, to) => `v${from} → v${to} 更新内容`,
  changelogNewBadge: '新版本',
  changelogCurrentBadge: '当前',
  changelogLoading: '正在加载更新日志…',
  changelogEmpty: '当前构建未附带更新日志。',
  changelogViewGithub: '查看 GitHub 全部发布',

  cdpAutoRelaunchLabel: '启动时自动启用调试端口',
  cdpAutoRelaunchDesc: '客户端启动未带调试端口且无活跃会话时，自动重启一次建立连接。',
  cdpGoMemLimitLabel: '核心引擎内存上限',
  cdpGoMemLimitDesc:
    '冷启动或重启客户端时为 language_server 注入 Go 软内存上限，减缓长时内存增长（下次重启生效）。',
  cdpGoMemLimitOff: '不限制',
  cdpGoMemLimitGb: (gb) => `${gb} GB`,
  cdpFallbackPortLabel: '备用调试端口',
  cdpFallbackPortDesc: '无法读取 DevToolsActivePort 时的备用端口（1–65535）。',
  cdpPortFileLabel: '自定义端口文件路径',
  cdpPortFileDesc: '可选 DevToolsActivePort 文件路径，留空使用系统默认位置。',
  cdpPortFilePlaceholder: '系统默认路径',
  saveCdpBtn: '保存',
  invalidPortError: '备用端口必须为 1 到 65535 之间的整数。',
};

export function resolveSettingsLocale(
  config: ThemeConfig,
  hostLang?: string | null
): SettingsLocale {
  return resolveUiLocale(config, hostLang);
}

export function getSettingsStrings(locale: SettingsLocale): SettingsStrings {
  return locale === 'zh' ? ZH_STRINGS : EN_STRINGS;
}

export function formatRelativeCheckTime(
  checkedAt: number | null,
  nowMs: number,
  locale: SettingsLocale
): string {
  if (!checkedAt || !Number.isFinite(checkedAt)) {
    return locale === 'zh' ? ZH_STRINGS.neverChecked : EN_STRINGS.neverChecked;
  }
  const diffSec = Math.max(0, Math.floor((nowMs - checkedAt) / 1000));
  if (diffSec < 60) {
    return locale === 'zh' ? '刚刚' : 'just now';
  }
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) {
    return locale === 'zh' ? `${diffMin} 分钟前` : `${diffMin}m ago`;
  }
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) {
    return locale === 'zh' ? `${diffHours} 小时前` : `${diffHours}h ago`;
  }
  const diffDays = Math.floor(diffHours / 24);
  return locale === 'zh' ? `${diffDays} 天前` : `${diffDays}d ago`;
}

export interface CdpDraftValidation {
  ok: true;
  fallbackPort: number;
  portFile: string;
  dirty: boolean;
}

export interface CdpDraftError {
  ok: false;
  reason: 'invalid_port';
}

/**
 * Validates user-edited CDP port and portFile inputs against current ThemeConfig.
 */
export function validateCdpDraft(
  fallbackPortRaw: string,
  portFileRaw: string,
  current: Pick<ThemeConfig['cdp'], 'fallbackPort' | 'portFile'>
): CdpDraftValidation | CdpDraftError {
  const trimmedPort = String(fallbackPortRaw || '').trim();
  if (!/^\d+$/.test(trimmedPort)) {
    return { ok: false, reason: 'invalid_port' };
  }
  const fallbackPort = Number(trimmedPort);
  if (!Number.isInteger(fallbackPort) || fallbackPort <= 0 || fallbackPort > 65535) {
    return { ok: false, reason: 'invalid_port' };
  }
  const portFile = String(portFileRaw || '').trim();
  const dirty = fallbackPort !== current.fallbackPort || portFile !== current.portFile;
  return { ok: true, fallbackPort, portFile, dirty };
}
