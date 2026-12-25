import {
  DEFAULT_AMBIENT_CONFIG,
  normalizeAmbientConfig,
  type AmbientConfig,
} from '../features/ambient.ts';
import {
  DEFAULT_CURRENCY_CONFIG,
  normalizeCurrencyConfig,
  type CurrencyConfig,
  type DisplayCurrency,
} from '../features/currency.ts';
import {
  DEFAULT_MENU_CONFIG,
  normalizeMenuConfig,
  type MenuConfig,
  type MenuEditorPreference,
} from '../features/file-menu.ts';
import {
  DEFAULT_INPUT_ASSIST_CONFIG,
  normalizeInputAssistConfig,
  type InputAssistConfig,
} from '../features/input-assist.ts';
import { DEFAULT_PET_CONFIG, normalizePetConfig, type PetConfig } from '../features/pet.ts';
import {
  DEFAULT_WALLPAPER_CONFIG,
  normalizeWallpaperConfig,
  type WallpaperConfig,
} from '../features/wallpaper.ts';

export type {
  AmbientConfig,
  CurrencyConfig,
  DisplayCurrency,
  InputAssistConfig,
  MenuConfig,
  MenuEditorPreference,
};

export type UiLocale = 'en' | 'zh';
export type UiLocalePreference = 'auto' | UiLocale;

export const UI_LOCALE_PREFERENCES: readonly UiLocalePreference[] = ['auto', 'zh', 'en'];

/**
 * Resolves the active helper UI locale.
 * Explicit `'zh'` / `'en'` overrides everything; `'auto'` follows host `<html lang>` when Chinese
 * or falls back to `config.i18n.enabled` so helper UI stays aligned with the visible app language.
 */
export function resolveUiLocale(
  config: { i18n?: { enabled?: boolean; locale?: UiLocalePreference } } | null | undefined,
  hostLang?: string | null
): UiLocale {
  const pref = config?.i18n?.locale;
  if (pref === 'zh' || pref === 'en') return pref;
  if (config?.i18n?.enabled) return 'zh';
  const raw =
    hostLang !== undefined
      ? hostLang
      : typeof document !== 'undefined'
        ? document.documentElement?.lang
        : undefined;
  return typeof raw === 'string' && /^zh(?:[-_]|$)/i.test(raw.trim()) ? 'zh' : 'en';
}

export type UpdateCheckMode = 'auto' | 'manual';

export const UPDATE_CHECK_MODES: readonly UpdateCheckMode[] = ['auto', 'manual'];
export const GO_MEM_LIMIT_OPTIONS = [0, 2, 3, 4, 6, 8] as const;

export function normalizeGoMemLimitGb(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(16, Math.max(1, Math.round(n)));
}

export function resolveGoMemLimitEnv(
  goMemLimitGb: number
): { gomemlimit: string; gogc: string } | null {
  const gb = normalizeGoMemLimitGb(goMemLimitGb);
  if (gb <= 0) return null;
  return {
    gomemlimit: `${gb}GiB`,
    gogc: '50',
  };
}

export const AUTO_UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000;

export interface PerfReliefOptions {
  idleAutoGc: boolean;
}

export interface ThemeConfig {
  enabled: boolean;
  wallpaper: WallpaperConfig;
  ambient: AmbientConfig;
  pet: PetConfig;
  i18n: {
    enabled: boolean;
    locale: UiLocalePreference;
  };
  currency: CurrencyConfig;
  toolbar: {
    enabled: boolean;
    context: boolean;
    quota: boolean;
    showOtherPools: boolean;
    actions: boolean;
  };
  menu: MenuConfig;
  inputAssist: InputAssistConfig;
  sidebar: {
    enabled: boolean;
    overviewStats: boolean;
    hoverStats: boolean;
    folderDrop: boolean;
    activityView: boolean;
    maskProjectNames: boolean;
    maskConversationTitles: boolean;
  };
  overview: {
    progress: boolean;
  };
  turnMetrics: {
    enabled: boolean;
  };
  home: {
    enabled: boolean;
  };
  monitor: {
    enabled: boolean;
  };
  perf: PerfReliefOptions & {
    enabled: boolean;
  };
  updates: {
    mode: UpdateCheckMode;
  };
  cdp: {
    portFile: string;
    fallbackPort: number;
    autoRelaunch: boolean;
    goMemLimitGb: number;
  };
}

export const DEFAULT_CONFIG: ThemeConfig = {
  enabled: true,
  wallpaper: { ...DEFAULT_WALLPAPER_CONFIG },
  ambient: { ...DEFAULT_AMBIENT_CONFIG },
  pet: { ...DEFAULT_PET_CONFIG },
  i18n: {
    enabled: true,
    locale: 'auto',
  },
  currency: { ...DEFAULT_CURRENCY_CONFIG },
  toolbar: {
    enabled: true,
    context: true,
    quota: true,
    showOtherPools: true,
    actions: true,
  },
  menu: { ...DEFAULT_MENU_CONFIG },
  inputAssist: { ...DEFAULT_INPUT_ASSIST_CONFIG },
  sidebar: {
    enabled: true,
    overviewStats: true,
    hoverStats: true,
    folderDrop: true,
    activityView: true,
    maskProjectNames: false,
    maskConversationTitles: false,
  },
  overview: {
    progress: true,
  },
  turnMetrics: {
    enabled: true,
  },
  home: {
    enabled: true,
  },
  monitor: {
    enabled: true,
  },
  perf: {
    enabled: true,
    idleAutoGc: false,
  },
  updates: {
    mode: 'auto',
  },
  cdp: {
    portFile: '',
    fallbackPort: 9222,
    autoRelaunch: true,
    goMemLimitGb: 0,
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/**
 * Normalizes untrusted partial JSON into a complete ThemeConfig with safe defaults.
 */
export function normalizeConfig(raw: unknown): ThemeConfig {
  const obj = isRecord(raw) ? raw : {};
  const rawI18n = isRecord(obj.i18n) ? obj.i18n : {};
  const rawToolbar = isRecord(obj.toolbar) ? obj.toolbar : {};
  const rawSidebar = isRecord(obj.sidebar) ? obj.sidebar : {};
  const rawOverview = isRecord(obj.overview) ? obj.overview : {};
  const rawTurnMetrics = isRecord(obj.turnMetrics) ? obj.turnMetrics : {};
  const rawHome = isRecord(obj.home) ? obj.home : {};
  const rawMonitor = isRecord(obj.monitor) ? obj.monitor : {};
  const rawPerf = isRecord(obj.perf) ? obj.perf : {};
  const rawUpdates = isRecord(obj.updates) ? obj.updates : {};
  const rawCdp = isRecord(obj.cdp) ? obj.cdp : {};

  const rawUpdateMode =
    typeof rawUpdates.mode === 'string' ? rawUpdates.mode.trim().toLowerCase() : '';
  let updateMode: UpdateCheckMode = DEFAULT_CONFIG.updates.mode;
  if (rawUpdateMode === 'auto' || rawUpdateMode === 'manual') {
    updateMode = rawUpdateMode;
  } else if (rawUpdates.mode === undefined && typeof rawUpdates.checkInterval === 'string') {
    const legacyInterval = rawUpdates.checkInterval.trim().toLowerCase();
    if (legacyInterval === 'off') {
      updateMode = 'manual';
    } else if (legacyInterval === '6h' || legacyInterval === '24h' || legacyInterval === '7d') {
      updateMode = 'auto';
    }
  }

  const rawPort = Number(rawCdp.fallbackPort);
  const fallbackPort =
    Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535
      ? rawPort
      : DEFAULT_CONFIG.cdp.fallbackPort;

  const portFile =
    typeof rawCdp.portFile === 'string' ? rawCdp.portFile.trim() : DEFAULT_CONFIG.cdp.portFile;

  const rawLocale =
    typeof rawI18n.locale === 'string' ? rawI18n.locale.trim().toLowerCase() : '';
  const i18nLocale: UiLocalePreference =
    rawLocale === 'auto' || rawLocale === 'zh' || rawLocale === 'en'
      ? rawLocale
      : DEFAULT_CONFIG.i18n.locale;

  return {
    enabled: boolOr(obj.enabled, DEFAULT_CONFIG.enabled),
    wallpaper: normalizeWallpaperConfig(obj.wallpaper),
    ambient: normalizeAmbientConfig(obj.ambient),
    pet: normalizePetConfig(obj.pet),
    i18n: {
      enabled: boolOr(rawI18n.enabled, DEFAULT_CONFIG.i18n.enabled),
      locale: i18nLocale,
    },
    currency: normalizeCurrencyConfig(obj.currency),
    toolbar: {
      enabled: boolOr(rawToolbar.enabled, DEFAULT_CONFIG.toolbar.enabled),
      context: boolOr(rawToolbar.context, DEFAULT_CONFIG.toolbar.context),
      quota: boolOr(rawToolbar.quota, DEFAULT_CONFIG.toolbar.quota),
      showOtherPools: boolOr(rawToolbar.showOtherPools, DEFAULT_CONFIG.toolbar.showOtherPools),
      actions: boolOr(rawToolbar.actions, DEFAULT_CONFIG.toolbar.actions),
    },
    menu: normalizeMenuConfig(obj.menu),
    inputAssist: normalizeInputAssistConfig(obj.inputAssist),
    sidebar: {
      enabled: boolOr(rawSidebar.enabled, DEFAULT_CONFIG.sidebar.enabled),
      overviewStats: boolOr(rawSidebar.overviewStats, DEFAULT_CONFIG.sidebar.overviewStats),
      hoverStats: boolOr(rawSidebar.hoverStats, DEFAULT_CONFIG.sidebar.hoverStats),
      folderDrop: boolOr(rawSidebar.folderDrop, DEFAULT_CONFIG.sidebar.folderDrop),
      activityView: boolOr(rawSidebar.activityView, DEFAULT_CONFIG.sidebar.activityView),
      maskProjectNames: boolOr(rawSidebar.maskProjectNames, DEFAULT_CONFIG.sidebar.maskProjectNames),
      maskConversationTitles: boolOr(
        rawSidebar.maskConversationTitles,
        DEFAULT_CONFIG.sidebar.maskConversationTitles
      ),
    },
    overview: {
      progress: boolOr(rawOverview.progress, DEFAULT_CONFIG.overview.progress),
    },
    turnMetrics: {
      enabled: boolOr(rawTurnMetrics.enabled, DEFAULT_CONFIG.turnMetrics.enabled),
    },
    home: {
      enabled: boolOr(rawHome.enabled, DEFAULT_CONFIG.home.enabled),
    },
    monitor: {
      enabled: boolOr(rawMonitor.enabled, DEFAULT_CONFIG.monitor.enabled),
    },
    perf: {
      enabled: boolOr(rawPerf.enabled, DEFAULT_CONFIG.perf.enabled),
      idleAutoGc: boolOr(rawPerf.idleAutoGc, DEFAULT_CONFIG.perf.idleAutoGc),
    },
    updates: {
      mode: updateMode,
    },
    cdp: {
      portFile,
      fallbackPort,
      autoRelaunch: boolOr(rawCdp.autoRelaunch, DEFAULT_CONFIG.cdp.autoRelaunch),
      goMemLimitGb: normalizeGoMemLimitGb(rawCdp.goMemLimitGb),
    },
  };
}
