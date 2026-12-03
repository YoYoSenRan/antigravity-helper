import { APP_META } from './meta.ts';
import type { ThemeConfig, ThemeMode, UpdateCheckInterval } from './config.ts';
import type { PetCompanionMode, PetMotionMode } from './pet.ts';
import type { WallpaperErrorCode, WallpaperFit, WallpaperScope } from './wallpaper.ts';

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

  secWallpaper: string;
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
  wallpaperOpacityLabel: string;
  wallpaperBlurLabel: string;
  wallpaperScrimLabel: string;
  wallpaperSliderHint: string;
  wallpaperResetBtn: string;
  wallpaperPreviewingHint: string;
  wallpaperErrors: Record<WallpaperErrorCode, string>;

  secPet: string;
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
  sidebarOverviewStatsLabel: string;
  sidebarOverviewStatsDesc: string;
  sidebarHoverStatsLabel: string;
  sidebarHoverStatsDesc: string;
  overviewProgressLabel: string;
  overviewProgressDesc: string;
  homeEnabledLabel: string;
  homeEnabledDesc: string;
  monitorEnabledLabel: string;
  monitorEnabledDesc: string;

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

  secWallpaper: 'Background Image',
  wallpaperEnabledLabel: 'Custom background image',
  wallpaperEnabledDesc:
    'Store a local static image inside the config folder and render it with zero overhead when off.',
  wallpaperHoleBadge: 'Paused for browser view',
  wallpaperDropTitle: 'Click to choose an image, or drag and drop here',
  wallpaperDropHint: 'Supports JPG / PNG / WebP / GIF / AVIF up to 10 MB (GIF up to 8 MB).',
  wallpaperDropActive: 'Release to apply background image',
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
    chat: 'Render inside the main conversation card while keeping the sidebar solid.',
    window: 'Span the entire window with a translucent sidebar overlay.',
  },
  wallpaperFitLabel: 'Image fit',
  wallpaperFits: {
    cover: 'Cover',
    contain: 'Contain',
    fill: 'Stretch',
    tile: 'Tile',
    none: 'Center',
  },
  wallpaperFitDescs: {
    cover: 'Scale proportionally to fill the area and crop excess edges.',
    contain: 'Fit the whole image inside the area using the theme background around it.',
    fill: 'Stretch the image to fill the entire area without preserving aspect ratio.',
    tile: 'Repeat the image at its original size across the area (ideal for textures).',
    none: 'Display the image centered at its original pixel size without scaling.',
  },
  wallpaperOpacityLabel: 'Image opacity',
  wallpaperBlurLabel: 'Background blur',
  wallpaperScrimLabel: 'Readability scrim',
  wallpaperSliderHint: 'Updates live while dragging; saves automatically on release.',
  wallpaperResetBtn: 'Reset defaults',
  wallpaperPreviewingHint: 'Previewing',
  wallpaperErrors: {
    'unsupported-format':
      'Unsupported file format. Only JPG, PNG, WebP, GIF, and AVIF images are allowed.',
    'file-too-large': 'Image exceeds the maximum size limit (10 MB; 8 MB for GIF).',
    'invalid-magic-bytes': 'File signature does not match the image format.',
    'empty-file': 'Selected image file is empty.',
    'decode-failed': 'Failed to decode image. The file may be corrupted.',
    'io-failed': 'Failed to save or read the wallpaper file.',
    'no-media': 'No wallpaper image is currently saved.',
    'symlink-blocked': 'Symbolic links are not allowed for wallpaper storage.',
  },

  secPet: 'Composer Companion',
  petEnabledLabel: 'Pixel companion',
  petEnabledDesc:
    'Show a low-profile muted pixel companion on the composer top edge reflecting live AI states. Zero overhead when off.',
  petPresetLabel: 'Style preset',
  petPresetDesc: 'Matte low-chroma palettes tuned for both light and dark themes.',
  petMotionLabel: 'Movement',
  petMotions: {
    dock: 'Dock right',
    walk: 'Gentle patrol',
  },
  petMotionDescs: {
    dock: 'Stay calmly docked on the right side of the composer top border.',
    walk: 'Stroll slowly along the top border while idle and settle down when active.',
  },
  petCompanionsLabel: 'Squad size',
  petCompanions: {
    solo: '1 pet',
    duo: '2 pets',
    trio: '3 pets',
  },
  petCompanionDescs: {
    solo: 'Keep only the single main companion on the composer border.',
    duo: 'Seat 2 companions side by side with playful banter and mini skits.',
    trio: 'Seat 3 companions side by side on a single low-profile row with lively skits.',
  },
  petGlowLabel: 'Active top-edge whisper glow',
  petGlowDesc: 'Hidden while idle; gently lights up during thinking, streaming, tools, or approval.',
  petToastLabel: 'Memes, mini skits & context prompt',
  petToastDesc: 'Show light meme lines, idle companion skits, and a clickable /compact reminder above 88%.',
  petInteractLabel: 'Gaze tracking & interactions',
  petInteractDesc: 'Subtle 1px gaze follow, click to pat, drag along the top edge, and right-click menu.',
  petNightLabel: 'Late-night coffee easter egg',
  petNightDesc: 'Display a tiny steaming pixel coffee mug while resting late at night.',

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
  sidebarOverviewStatsLabel: 'Overview session stats',
  sidebarOverviewStatsDesc:
    'Show current session telemetry at the bottom of the right Overview panel (tokens, cache hit, cost, speed, and model). Can also be toggled in Customize Sections.',
  sidebarHoverStatsLabel: 'Sidebar hover card stats',
  sidebarHoverStatsDesc:
    'Append session telemetry, live status, and latest prompt preview to the native sidebar hover card.',
  overviewProgressLabel: 'Overview task progress',
  overviewProgressDesc:
    'Show current-turn tool calls, per-step durations, and turn elapsed time inside the Overview panel. Can also be toggled in Customize Sections.',
  homeEnabledLabel: 'Home intensity panel',
  homeEnabledDesc:
    'Show recent local work intensity, 52-week calendar and hourly rhythm heatmaps, and model stability on the Home screen.',
  monitorEnabledLabel: 'Sidebar usage monitor',
  monitorEnabledDesc:
    'Add a Usage Monitor entry below Customizations in the sidebar to inspect per-request latency, cache drops, cost, and 12-week overview.',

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

  secWallpaper: '自定义背景图',
  wallpaperEnabledLabel: '启用背景图',
  wallpaperEnabledDesc: '纯本机读取静态图片并存管至配置目录，关闭时零渲染开销。',
  wallpaperHoleBadge: '内置浏览器避让中',
  wallpaperDropTitle: '点击选择图片，或直接将图片拖到此处',
  wallpaperDropHint: '支持 JPG / PNG / WebP / GIF / AVIF，单张上限 10 MB（GIF 上限 8 MB）。',
  wallpaperDropActive: '松开即可应用背景图',
  wallpaperUploadingHint: '正在处理并保存图片…',
  wallpaperPreviewBadge: '可读性预览',
  wallpaperPeekBtn: '按住看实景',
  wallpaperPreviewBubble: '对比正文与代码块是否清晰',
  wallpaperPreviewProse: '开启护眼遮罩后正文与代码块保持高对比度。',
  wallpaperReplaceBtn: '更换图片',
  wallpaperClearBtn: '清除',
  wallpaperScopeLabel: '显示位置',
  wallpaperScopes: {
    chat: '仅会话区',
    window: '全窗口',
  },
  wallpaperScopeDescs: {
    chat: '仅铺在右侧会话卡片内，左侧导航栏保持原生纯色。',
    window: '铺满整个客户端窗口，左侧栏自动叠加半透明底色。',
  },
  wallpaperFitLabel: '填充方式',
  wallpaperFits: {
    cover: '铺满',
    contain: '完整',
    fill: '拉伸',
    tile: '平铺',
    none: '原寸',
  },
  wallpaperFitDescs: {
    cover: '等比缩放铺满区域，自动裁切多余边缘。',
    contain: '等比完整展示整张图片，留白处透出主题底色。',
    fill: '不保留宽高比，直接拉伸填满整个区域。',
    tile: '按原图尺寸重复平铺，适合无缝纹理或小图案。',
    none: '不做缩放，按原图像素尺寸居中显示。',
  },
  wallpaperOpacityLabel: '图片透明度',
  wallpaperBlurLabel: '背景模糊',
  wallpaperScrimLabel: '护眼遮罩',
  wallpaperSliderHint: '拖动实时生效，松手自动静默保存。',
  wallpaperResetBtn: '恢复默认',
  wallpaperPreviewingHint: '实时预览中',
  wallpaperErrors: {
    'unsupported-format': '不支持的文件格式：仅允许 JPG / PNG / WebP / GIF / AVIF 图片。',
    'file-too-large': '图片体积超出上限（单张上限 10 MB，GIF 上限 8 MB）。',
    'invalid-magic-bytes': '文件头校验未通过，文件实际内容与格式不匹配。',
    'empty-file': '所选图片文件为空。',
    'decode-failed': '图片解码失败，文件可能已损坏。',
    'io-failed': '保存或读取背景图文件失败，请检查目录权限。',
    'no-media': '当前未保存背景图。',
    'symlink-blocked': '出于安全限制，不允许通过符号链接读写背景图。',
  },

  secPet: '输入框电子宠物',
  petEnabledLabel: '启用电子宠物',
  petEnabledDesc:
    '在输入框顶边展示低饱和单层像素宠物，实时映射思考、工具执行、输出速度与后台任务；关闭时零开销。',
  petPresetLabel: '像素风格',
  petPresetDesc: '哑光低饱和配色，兼顾浅色与深色模式，不抢占输入焦点。',
  petMotionLabel: '活动方式',
  petMotions: {
    dock: '固定停靠',
    walk: '顶边巡逻',
  },
  petMotionDescs: {
    dock: '安静停靠在输入框顶边右侧，视觉干扰最低。',
    walk: '待机时沿输入框顶边慢速散步，打字或生成时自动停步干活。',
  },
  petCompanionsLabel: '小队人数',
  petCompanions: {
    solo: '单只',
    duo: '两只',
    trio: '三只',
  },
  petCompanionDescs: {
    solo: '仅在输入框顶边保留一只主宠，最简不打扰。',
    duo: '主宠与小猫水平并排，空闲时会斗嘴互动、不向上重叠。',
    trio: '三只低饱和小宠单层并排，空闲时上演吵架、互吹、摸鱼惊醒等迷你情景剧。',
  },
  petGlowLabel: '活跃态顶边微光',
  petGlowDesc: '待机时完全隐藏，仅在思考、生成、调用工具或等待确认时于顶边局部柔和亮起。',
  petToastLabel: '热词微播报与情景小剧场',
  petToastDesc: '展示网络热词短句、空闲多宠情景互动，并在上下文超过 88% 时提供可点击的 /compact 提醒。',
  petInteractLabel: '眼神追踪与物理互动',
  petInteractDesc: '支持 1px 瞄鼠标指针、单击摸头连击、按住沿顶边拎起拖拽与右键快捷菜单。',
  petNightLabel: '深夜热咖啡彩蛋',
  petNightDesc: '深夜时段小憩打盹时，在宠物身旁放一杯冒淡汽的像素热咖啡。',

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
  sidebarOverviewStatsLabel: '概览面板会话统计',
  sidebarOverviewStatsDesc:
    '在右侧概览面板底部展示当前会话的累计 Token、缓存命中、估算费用、速度与模型信息，也可在「自定义显示模块」中切换。',
  sidebarHoverStatsLabel: '侧边栏悬停卡片增强',
  sidebarHoverStatsDesc:
    '在侧边栏原生悬停卡片底部追加会话运行状态、统计指标与最后一条用户消息预览。',
  overviewProgressLabel: '概览面板任务进度',
  overviewProgressDesc:
    '在右侧概览面板内展示本轮工具调用步骤、单步耗时与总用时，也可在「自定义显示模块」中切换。',
  homeEnabledLabel: '首页工作强度面板',
  homeEnabledDesc:
    '在新建会话首页展示近期本地工作强度、52 周日历与分时节律热力图及模型稳定性。',
  monitorEnabledLabel: '侧边栏用量监控',
  monitorEnabledDesc:
    '在左侧栏「技能与自定义」下方添加「用量监控」入口，查看跨会话请求明细、缓存骤降告警与用量概览。',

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
