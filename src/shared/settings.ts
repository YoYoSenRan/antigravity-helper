import { APP_META } from './meta.ts';
import type { ThemeConfig, ThemeMode, UpdateCheckInterval } from './config.ts';

export type SettingsLocale = 'en' | 'zh';

export interface SettingsStrings {
  navGroupTitle: string;
  navItemLabel: string;
  pageTitle: string;
  pageSubtitle: string;
  rpcUnavailableBanner: string;
  savingHint: string;
  savedHint: string;

  secAppearance: string;
  themeEnabledLabel: string;
  themeEnabledDesc: string;
  themeModeLabel: string;
  themeModeDesc: string;
  themeModes: Record<ThemeMode, string>;
  i18nEnabledLabel: string;
  i18nEnabledDesc: string;

  secToolbarMenu: string;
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
  menuEnabledLabel: string;
  menuEnabledDesc: string;
  sidebarEnabledLabel: string;
  sidebarEnabledDesc: string;
  overviewProgressLabel: string;
  overviewProgressDesc: string;

  secUpdates: string;
  versionLabel: string;
  versionUnknown: string;
  backupPrefix: string;
  noBackup: string;
  lastCheckedPrefix: string;
  neverChecked: string;
  updateCheckIntervalLabel: string;
  updateCheckIntervals: Record<UpdateCheckInterval, string>;
  updateCheckIntervalDescs: Record<UpdateCheckInterval, string>;
  updateAvailableBadge: (latest: string) => string;
  upToDateBadge: string;
  dismissedToolbarNote: string;
  checkUpdateBtn: string;
  checkingUpdateBtn: string;
  applyUpdateBtn: string;
  applyingUpdateBtn: string;
  rollbackBtn: string;
  rollingBackBtn: string;
  statusUpToDate: (version: string) => string;
  statusUpdateAvailable: (latest: string) => string;
  statusAppliedRestarting: (version: string) => string;
  statusAppliedReloaded: (version: string) => string;
  statusRolledBack: (version: string, restarting: boolean) => string;

  advancedToggleLabel: string;
  cdpAutoRelaunchLabel: string;
  cdpAutoRelaunchDesc: string;
  cdpFallbackPortLabel: string;
  cdpFallbackPortDesc: string;
  cdpPortFileLabel: string;
  cdpPortFileDesc: string;
  cdpPortFilePlaceholder: string;
  saveCdpBtn: string;
  invalidPortError: string;
}

const EN_STRINGS: SettingsStrings = {
  navGroupTitle: 'Plugins',
  navItemLabel: APP_META.displayName,
  pageTitle: APP_META.displayName,
  pageSubtitle: 'Configure theme sync, localization, composer toolbar, and background updates.',
  rpcUnavailableBanner:
    'Live settings bridge is unavailable. Restart the background daemon or dev server to save changes from this panel.',
  savingHint: 'Saving…',
  savedHint: 'Saved',

  secAppearance: 'Appearance & Language',
  themeEnabledLabel: 'Theme sync',
  themeEnabledDesc: 'Sync injected UI tokens with Antigravity and system appearance.',
  themeModeLabel: 'Color mode',
  themeModeDesc: 'Choose whether injected components follow the host theme or stay fixed.',
  themeModes: {
    auto: 'Auto',
    light: 'Light',
    dark: 'Dark',
  },
  i18nEnabledLabel: 'Chinese interface',
  i18nEnabledDesc:
    'Translate Antigravity UI into Simplified Chinese locally. Supports overrides in i18n.override.json.',

  secToolbarMenu: 'Toolbar & Context Menu',
  toolbarEnabledLabel: 'Composer toolbar',
  toolbarEnabledDesc: 'Show the compact status capsule and hover details card beside the composer.',
  toolbarContextLabel: 'Context usage',
  toolbarContextDesc: 'Display current conversation context occupancy and token breakdown.',
  toolbarQuotaLabel: 'Model quota (5h / 7d)',
  toolbarQuotaDesc: 'Show remaining 5-hour and 7-day quota windows with reset countdowns.',
  toolbarOtherPoolsLabel: 'Other model pools',
  toolbarOtherPoolsDesc: 'Include secondary model pools inside the hover details card.',
  toolbarActionsLabel: 'Quick actions',
  toolbarActionsDesc: 'Show quick actions such as one-click /compact inside the toolbar card.',
  menuEnabledLabel: 'Right-click quick menu',
  menuEnabledDesc: 'Enable the custom quick action menu on the toolbar and safe conversation areas.',
  sidebarEnabledLabel: 'Sidebar working timer',
  sidebarEnabledDesc:
    'Show live elapsed time (MM:SS) beside the working spinner and keep it frozen beside the unread dot until viewed.',
  overviewProgressLabel: 'Overview task progress',
  overviewProgressDesc:
    'Show current-turn tool calls, per-step durations, and turn elapsed time at the bottom of the Overview panel.',

  secUpdates: 'Version & Updates',
  versionLabel: 'Installed version',
  versionUnknown: 'Development build',
  backupPrefix: 'Backup',
  noBackup: 'No backup available',
  lastCheckedPrefix: 'Last checked',
  neverChecked: 'Not checked yet',
  updateCheckIntervalLabel: 'Automatic update checks',
  updateCheckIntervals: {
    off: 'Off',
    '6h': '6h',
    '24h': 'Daily',
    '7d': 'Weekly',
  },
  updateCheckIntervalDescs: {
    off: 'Only check GitHub Releases when you click Check for updates.',
    '6h': 'Silently check for new releases every 6 hours (notify only).',
    '24h': 'Silently check for new releases every 24 hours (notify only).',
    '7d': 'Silently check for new releases once a week (notify only).',
  },
  updateAvailableBadge: (latest) => `v${latest} available`,
  upToDateBadge: 'Up to date',
  dismissedToolbarNote: 'Dismissed in toolbar · still available here',
  checkUpdateBtn: 'Check for updates',
  checkingUpdateBtn: 'Checking…',
  applyUpdateBtn: 'Update now',
  applyingUpdateBtn: 'Updating…',
  rollbackBtn: 'Rollback',
  rollingBackBtn: 'Rolling back…',
  statusUpToDate: (version) => `Up to date (v${version}).`,
  statusUpdateAvailable: (latest) => `New version v${latest} is available.`,
  statusAppliedRestarting: (version) => `Updated to v${version}. Restarting daemon…`,
  statusAppliedReloaded: (version) => `Updated to v${version} and reloaded.`,
  statusRolledBack: (version, restarting) =>
    restarting
      ? `Rolled back to v${version}. Restarting daemon…`
      : `Rolled back to v${version}.`,

  advancedToggleLabel: 'Advanced',
  cdpAutoRelaunchLabel: 'Auto-relaunch with CDP',
  cdpAutoRelaunchDesc:
    'Automatically relay --remote-debugging-port on macOS cold starts when no chat turn is active.',
  cdpFallbackPortLabel: 'Fallback CDP port',
  cdpFallbackPortDesc: 'Port used when DevToolsActivePort cannot be found (1–65535).',
  cdpPortFileLabel: 'Custom port file',
  cdpPortFileDesc: 'Optional path to DevToolsActivePort. Leave blank to use the default location.',
  cdpPortFilePlaceholder: 'System default',
  saveCdpBtn: 'Save',
  invalidPortError: 'Fallback port must be an integer between 1 and 65535.',
};

const ZH_STRINGS: SettingsStrings = {
  navGroupTitle: '插件',
  navItemLabel: 'Antigravity 主题',
  pageTitle: 'Antigravity 主题',
  pageSubtitle: '配置主题同步、中文界面、输入框底栏工具条与后台更新。',
  rpcUnavailableBanner:
    '当前后台服务未启用双向设置通道，请重启后台服务或 dev 进程后再从面板保存修改。',
  savingHint: '正在保存…',
  savedHint: '已保存',

  secAppearance: '外观与语言',
  themeEnabledLabel: '主题同步',
  themeEnabledDesc: '使注入的界面组件自动同步客户端与系统深浅色令牌。',
  themeModeLabel: '配色模式',
  themeModeDesc: '选择组件跟随宿主外观，或固定为浅色 / 深色模式。',
  themeModes: {
    auto: '自动',
    light: '浅色',
    dark: '深色',
  },
  i18nEnabledLabel: '中文界面翻译',
  i18nEnabledDesc: '在本地将 Antigravity 主界面翻译为简体中文，支持 i18n.override.json 自定义覆写。',

  secToolbarMenu: '底栏与快捷菜单',
  toolbarEnabledLabel: '输入框底栏工具条',
  toolbarEnabledDesc: '在输入框底栏展示紧凑摘要胶囊与悬浮详情卡片。',
  toolbarContextLabel: '会话上下文占用',
  toolbarContextDesc: '显示当前会话的上下文占用率、剩余容量与 Token 构成。',
  toolbarQuotaLabel: '模型额度（5h / 7d）',
  toolbarQuotaDesc: '显示 5 小时与 7 天剩余额度及重置倒计时。',
  toolbarOtherPoolsLabel: '显示其他模型池',
  toolbarOtherPoolsDesc: '在悬浮详情卡片中同时展示非当前模型的其他配额池。',
  toolbarActionsLabel: '快捷操作',
  toolbarActionsDesc: '在面板中提供一键 /compact 压缩等快捷操作按钮。',
  menuEnabledLabel: '右键快捷菜单',
  menuEnabledDesc: '在工具条及安全对话区域启用轻量右键快捷操作菜单。',
  sidebarEnabledLabel: '侧边栏工作时长',
  sidebarEnabledDesc:
    '在工作动画旁实时计时（如 03:12），完成后在未读圆点旁定格显示，查看已读或悬停时自动隐藏。',
  overviewProgressLabel: '概览面板任务进度',
  overviewProgressDesc:
    '在右侧概览面板底部展示本轮工具调用步骤、单步耗时与总用时。',

  secUpdates: '版本与更新',
  versionLabel: '当前版本',
  versionUnknown: '本地开发版',
  backupPrefix: '上一版备份',
  noBackup: '暂无可用备份',
  lastCheckedPrefix: '上次检查',
  neverChecked: '尚未检查',
  updateCheckIntervalLabel: '自动检查更新',
  updateCheckIntervals: {
    off: '关闭',
    '6h': '6小时',
    '24h': '每天',
    '7d': '每周',
  },
  updateCheckIntervalDescs: {
    off: '已关闭自动检查，仅在手动点击时联网检测。',
    '6h': '每 6 小时静默检查一次新版本，仅提示不自动安装。',
    '24h': '每 24 小时静默检查一次新版本，仅提示不自动安装。',
    '7d': '每 7 天静默检查一次新版本，仅提示不自动安装。',
  },
  updateAvailableBadge: (latest) => `发现 v${latest}`,
  upToDateBadge: '已是最新',
  dismissedToolbarNote: '底栏已忽略，仍可在此更新',
  checkUpdateBtn: '检查更新',
  checkingUpdateBtn: '检查中…',
  applyUpdateBtn: '立即更新',
  applyingUpdateBtn: '更新中…',
  rollbackBtn: '回滚版本',
  rollingBackBtn: '回滚中…',
  statusUpToDate: (version) => `已是最新版本（v${version}）。`,
  statusUpdateAvailable: (latest) => `发现新版本 v${latest}。`,
  statusAppliedRestarting: (version) => `已更新至 v${version}，正在重启后台服务…`,
  statusAppliedReloaded: (version) => `已更新至 v${version} 并完成重载。`,
  statusRolledBack: (version, restarting) =>
    restarting ? `已回滚至 v${version}，正在重启后台服务…` : `已回滚至 v${version}。`,

  advancedToggleLabel: '高级设置',
  cdpAutoRelaunchLabel: '冷启动自动补参',
  cdpAutoRelaunchDesc: 'macOS 冷启动未携带调试端口且无活跃会话时，自动平滑补参重启一次。',
  cdpFallbackPortLabel: '回退调试端口',
  cdpFallbackPortDesc: '无法读取 DevToolsActivePort 时的备用端口（1–65535）。',
  cdpPortFileLabel: '自定义端口文件路径',
  cdpPortFileDesc: '可选 DevToolsActivePort 文件路径，留空则使用系统默认位置。',
  cdpPortFilePlaceholder: '系统默认路径',
  saveCdpBtn: '保存',
  invalidPortError: '回退端口必须为 1 到 65535 之间的整数。',
};

export function resolveSettingsLocale(config: ThemeConfig): SettingsLocale {
  return config.i18n.enabled ? 'zh' : 'en';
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
  current: ThemeConfig['cdp']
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
