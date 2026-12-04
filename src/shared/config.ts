import {
  DEFAULT_AMBIENT_CONFIG,
  normalizeAmbientConfig,
  type AmbientConfig,
} from './ambient.ts';
import {
  DEFAULT_CURRENCY_CONFIG,
  normalizeCurrencyConfig,
  type CurrencyConfig,
  type DisplayCurrency,
} from './currency.ts';
import {
  DEFAULT_MENU_CONFIG,
  normalizeMenuConfig,
  type MenuConfig,
  type MenuEditorPreference,
} from './file-menu.ts';
import { DEFAULT_PET_CONFIG, normalizePetConfig, type PetConfig } from './pet.ts';
import {
  DEFAULT_WALLPAPER_CONFIG,
  normalizeWallpaperConfig,
  type WallpaperConfig,
} from './wallpaper.ts';

export type { AmbientConfig, CurrencyConfig, DisplayCurrency, MenuConfig, MenuEditorPreference };

export type ThemeMode = 'auto' | 'light' | 'dark';
export type UpdateCheckMode = 'auto' | 'manual';

export const UPDATE_CHECK_MODES: readonly UpdateCheckMode[] = ['auto', 'manual'];

export const AUTO_UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000;

export interface PerfReliefOptions {
  reduceVisualEffects: boolean;
  idleAutoGc: boolean;
}

export interface ThemeConfig {
  enabled: boolean;
  theme: {
    enabled: boolean;
    mode: ThemeMode;
  };
  wallpaper: WallpaperConfig;
  ambient: AmbientConfig;
  pet: PetConfig;
  i18n: {
    enabled: boolean;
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
  sidebar: {
    enabled: boolean;
    overviewStats: boolean;
    hoverStats: boolean;
    maskProjectNames: boolean;
    maskConversationTitles: boolean;
  };
  overview: {
    progress: boolean;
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
  };
}

export const DEFAULT_CONFIG: ThemeConfig = {
  enabled: true,
  theme: {
    enabled: true,
    mode: 'auto',
  },
  wallpaper: { ...DEFAULT_WALLPAPER_CONFIG },
  ambient: { ...DEFAULT_AMBIENT_CONFIG },
  pet: { ...DEFAULT_PET_CONFIG },
  i18n: {
    enabled: true,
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
  sidebar: {
    enabled: true,
    overviewStats: true,
    hoverStats: true,
    maskProjectNames: false,
    maskConversationTitles: false,
  },
  overview: {
    progress: true,
  },
  home: {
    enabled: true,
  },
  monitor: {
    enabled: true,
  },
  perf: {
    enabled: true,
    reduceVisualEffects: false,
    idleAutoGc: false,
  },
  updates: {
    mode: 'auto',
  },
  cdp: {
    portFile: '',
    fallbackPort: 9222,
    autoRelaunch: true,
  },
};

const VALID_THEME_MODES: ReadonlySet<string> = new Set(['auto', 'light', 'dark']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Normalizes untrusted partial JSON into a complete ThemeConfig with safe defaults.
 */
export function normalizeConfig(raw: unknown): ThemeConfig {
  const obj = isRecord(raw) ? raw : {};
  const rawTheme = isRecord(obj.theme) ? obj.theme : {};
  const rawI18n = isRecord(obj.i18n) ? obj.i18n : {};
  const rawToolbar = isRecord(obj.toolbar) ? obj.toolbar : {};
  const rawSidebar = isRecord(obj.sidebar) ? obj.sidebar : {};
  const rawOverview = isRecord(obj.overview) ? obj.overview : {};
  const rawHome = isRecord(obj.home) ? obj.home : {};
  const rawMonitor = isRecord(obj.monitor) ? obj.monitor : {};
  const rawPerf = isRecord(obj.perf) ? obj.perf : {};
  const rawUpdates = isRecord(obj.updates) ? obj.updates : {};
  const rawCdp = isRecord(obj.cdp) ? obj.cdp : {};

  const rawMode = typeof rawTheme.mode === 'string' ? rawTheme.mode.trim().toLowerCase() : '';
  const mode: ThemeMode = VALID_THEME_MODES.has(rawMode) ? (rawMode as ThemeMode) : DEFAULT_CONFIG.theme.mode;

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

  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_CONFIG.enabled,
    theme: {
      enabled: typeof rawTheme.enabled === 'boolean' ? rawTheme.enabled : DEFAULT_CONFIG.theme.enabled,
      mode,
    },
    wallpaper: normalizeWallpaperConfig(obj.wallpaper),
    ambient: normalizeAmbientConfig(obj.ambient),
    pet: normalizePetConfig(obj.pet),
    i18n: {
      enabled: typeof rawI18n.enabled === 'boolean' ? rawI18n.enabled : DEFAULT_CONFIG.i18n.enabled,
    },
    currency: normalizeCurrencyConfig(obj.currency),
    toolbar: {
      enabled:
        typeof rawToolbar.enabled === 'boolean'
          ? rawToolbar.enabled
          : DEFAULT_CONFIG.toolbar.enabled,
      context:
        typeof rawToolbar.context === 'boolean'
          ? rawToolbar.context
          : DEFAULT_CONFIG.toolbar.context,
      quota:
        typeof rawToolbar.quota === 'boolean' ? rawToolbar.quota : DEFAULT_CONFIG.toolbar.quota,
      showOtherPools:
        typeof rawToolbar.showOtherPools === 'boolean'
          ? rawToolbar.showOtherPools
          : DEFAULT_CONFIG.toolbar.showOtherPools,
      actions:
        typeof rawToolbar.actions === 'boolean'
          ? rawToolbar.actions
          : DEFAULT_CONFIG.toolbar.actions,
    },
    menu: normalizeMenuConfig(obj.menu),
    sidebar: {
      enabled:
        typeof rawSidebar.enabled === 'boolean'
          ? rawSidebar.enabled
          : DEFAULT_CONFIG.sidebar.enabled,
      overviewStats:
        typeof rawSidebar.overviewStats === 'boolean'
          ? rawSidebar.overviewStats
          : DEFAULT_CONFIG.sidebar.overviewStats,
      hoverStats:
        typeof rawSidebar.hoverStats === 'boolean'
          ? rawSidebar.hoverStats
          : DEFAULT_CONFIG.sidebar.hoverStats,
      maskProjectNames:
        typeof rawSidebar.maskProjectNames === 'boolean'
          ? rawSidebar.maskProjectNames
          : DEFAULT_CONFIG.sidebar.maskProjectNames,
      maskConversationTitles:
        typeof rawSidebar.maskConversationTitles === 'boolean'
          ? rawSidebar.maskConversationTitles
          : DEFAULT_CONFIG.sidebar.maskConversationTitles,
    },
    overview: {
      progress:
        typeof rawOverview.progress === 'boolean'
          ? rawOverview.progress
          : DEFAULT_CONFIG.overview.progress,
    },
    home: {
      enabled:
        typeof rawHome.enabled === 'boolean' ? rawHome.enabled : DEFAULT_CONFIG.home.enabled,
    },
    monitor: {
      enabled:
        typeof rawMonitor.enabled === 'boolean'
          ? rawMonitor.enabled
          : DEFAULT_CONFIG.monitor.enabled,
    },
    perf: {
      enabled:
        typeof rawPerf.enabled === 'boolean' ? rawPerf.enabled : DEFAULT_CONFIG.perf.enabled,
      reduceVisualEffects:
        typeof rawPerf.reduceVisualEffects === 'boolean'
          ? rawPerf.reduceVisualEffects
          : DEFAULT_CONFIG.perf.reduceVisualEffects,
      idleAutoGc:
        typeof rawPerf.idleAutoGc === 'boolean'
          ? rawPerf.idleAutoGc
          : DEFAULT_CONFIG.perf.idleAutoGc,
    },
    updates: {
      mode: updateMode,
    },
    cdp: {
      portFile,
      fallbackPort,
      autoRelaunch:
        typeof rawCdp.autoRelaunch === 'boolean'
          ? rawCdp.autoRelaunch
          : DEFAULT_CONFIG.cdp.autoRelaunch,
    },
  };
}
