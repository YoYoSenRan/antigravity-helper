export type ThemeMode = 'auto' | 'light' | 'dark';

export interface ThemeConfig {
  enabled: boolean;
  theme: {
    enabled: boolean;
    mode: ThemeMode;
  };
  quota: {
    enabled: boolean;
    showOtherPools: boolean;
  };
  actions: {
    enabled: boolean;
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
  quota: {
    enabled: true,
    showOtherPools: true,
  },
  actions: {
    enabled: true,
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
  const rawQuota = isRecord(obj.quota) ? obj.quota : {};
  const rawActions = isRecord(obj.actions) ? obj.actions : {};
  const rawCdp = isRecord(obj.cdp) ? obj.cdp : {};

  const rawMode = typeof rawTheme.mode === 'string' ? rawTheme.mode.trim().toLowerCase() : '';
  const mode: ThemeMode = VALID_THEME_MODES.has(rawMode) ? (rawMode as ThemeMode) : DEFAULT_CONFIG.theme.mode;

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
    quota: {
      enabled: typeof rawQuota.enabled === 'boolean' ? rawQuota.enabled : DEFAULT_CONFIG.quota.enabled,
      showOtherPools:
        typeof rawQuota.showOtherPools === 'boolean'
          ? rawQuota.showOtherPools
          : DEFAULT_CONFIG.quota.showOtherPools,
    },
    actions: {
      enabled:
        typeof rawActions.enabled === 'boolean' ? rawActions.enabled : DEFAULT_CONFIG.actions.enabled,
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
