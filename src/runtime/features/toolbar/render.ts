import type { QuickActionIcon, ResolvedQuickAction } from '../../../shared/features/actions.ts';
import {
  countChangelogItems,
  flattenChangelogItems,
  getChangelogCategoryLabel,
} from '../../../shared/core/changelog.ts';
import type { ThemeConfig } from '../../../shared/core/config.ts';
import {
  formatCacheHitPct,
  formatContextPct,
  formatDurationSec,
  formatTokenCount,
  formatTps,
  type ContextSnapshot,
  type LatestInputCacheBreakdown,
  type SessionPerfSnapshot,
} from '../../../shared/features/context.ts';
import { formatBudgetCurrency, type CurrencyConfig } from '../../../shared/features/currency.ts';
import { resolveUiLocale, type UiLocale } from '../../../shared/features/i18n.ts';
import {
  buildQuotaBucketKey,
  classifyQuotaLevel,
  computeQuotaBudgetEstimate,
  computeQuotaPacing,
  formatQuotaCountdown,
  formatQuotaDuration,
  formatQuotaPct,
  formatQuotaResetClock,
  normalizeCanonicalModelName,
  QUOTA_PACE_MAX_MARK_PCT,
  QUOTA_PACE_MIN_MARK_PCT,
  type QuotaBucket,
  type QuotaBudgetEstimate,
  type QuotaGroup,
  type QuotaLevel,
  type QuotaPacing,
  type QuotaUsageSnapshot,
} from '../../../shared/features/quota.ts';
import {
  formatUpdateBytes,
  formatUpdateErrorMessage,
  shouldShowToolbarUpdateNotice,
  type UpdateProgressSnapshot,
  type UpdateStatusSnapshot,
} from '../../../shared/core/rpc.ts';
import { buildSpeedSparklineHtml } from '../../../shared/ui/sparkline.ts';
import { METRIC_GAP } from '../../../shared/ui/text.ts';
import {
  formatTelemetryTokens,
  type ConversationTelemetrySnapshot,
} from '../../../shared/features/telemetry.ts';
import type { SyncStatusKind } from './poller.ts';

export const TOOLBAR_BTN_ID = 'agt-toolbar-btn';
export const TOOLBAR_CARD_ID = 'agt-toolbar-card';
export const LEGACY_TOOLBAR_IDS = ['agt-quota', 'agt-quota-trigger', 'agt-quota-tray'] as const;

const MAX_VISIBLE_MODEL_CHIPS = 3;

export type ActionUiPhase = 'idle' | 'confirm' | 'running' | 'error';

export interface ActionUiState {
  phase: ActionUiPhase;
  hint?: string;
  timer: number | null;
}

export type ToolbarUpdatePhase = 'idle' | 'applying' | 'error';

export interface ToolbarUpdateUiState {
  phase: ToolbarUpdatePhase;
  error?: string;
  notesOpen?: boolean;
  progress?: UpdateProgressSnapshot | null;
  reloadTimedOut?: boolean;
}

export interface ToolbarStrings {
  refreshingTitle: string;
  refreshTitle: string;
  cardAriaLabel: string;
  t: readonly string[];
  updateStageDownload: (ver: string | null, pct: number | null) => string;
  updateStageDone: (ver: string | null) => string;
  updateStageReloadTimeout: (ver: string | null) => string;
}

const T_CACHE_SHORT = 0;
const T_PERF_LATEST = 1;
const T_PERF_AVG = 2;
const T_PERF_SESSION_AVG = 3;
const T_PERF_TTFT = 4;
const T_PERF_RATE_SAMPLES = 5;
const T_PERF_SESSION_RATE_SAMPLES = 6;
const T_PERF_CACHE_HIT = 7;
const T_PERF_CACHE_RATIO = 8;
const T_PERF_ADDED = 9;
const T_PERF_WRITE = 10;
const T_PERF_CACHE_REQUESTS = 11;
const T_PERF_SESSION_CACHE_REQUESTS = 12;
const T_ARIA_CONTEXT = 13;
const T_ARIA_CACHE = 14;
const T_ARIA_SPEED = 15;
const T_ARIA_QUOTA = 16;
const T_ARIA_UPDATE = 17;
const T_LIST_SEP = 18;
const T_SECTION_SEP = 19;
const T_ENUM_SEP = 20;
const T_SYNC_LOADING = 21;
const T_SYNC_ERROR = 22;
const T_SYNC_COOLDOWN = 23;
const T_SYNC_NEVER = 24;
const T_SYNC_JUST_NOW = 25;
const T_SYNC_AT = 26;
const T_REFRESHING_TITLE = 27;
const T_REFRESH_TITLE = 28;
const T_CARD_ARIA_LABEL = 29;
const T_ACT_RUNNING_COMPACT = 30;
const T_ACT_RUNNING_DEFAULT = 31;
const T_ACT_RUNNING_COMPACT_TITLE = 32;
const T_ACT_RUNNING_DEFAULT_TITLE = 33;
const T_ACT_ERROR_COMPACT = 34;
const T_ACT_ERROR_DEFAULT = 35;
const T_ACT_ERROR_FALLBACK_TITLE = 36;
const T_ACT_CONFIRM_FALLBACK = 37;
const T_ACT_CONFIRM_TITLE = 38;
const T_QUOTA_DISABLED_META = 39;
const T_QUOTA_FULL_META = 40;
const T_QUOTA_RESET_IN = 41;
const T_QUOTA_DISABLED_FALLBACK_TITLE = 42;
const T_BUDGET_NO_USAGE = 43;
const T_BUDGET_NO_LOCAL = 44;
const T_BUDGET_USED_LABEL = 45;
const T_BUDGET_EST_USED_LABEL = 46;
const T_BUDGET_SWITCH_USED_LABEL = 47;
const T_BUDGET_FULL_LABEL = 48;
const T_BUDGET_PRELIM_FULL_LABEL = 49;
const T_BUDGET_SWITCH_WAITING = 50;
const T_BUDGET_LOW_THRESHOLD_SHORT = 51;
const T_PACE_WINDOW_SPENT = 52;
const T_PACE_REQ_COUNT = 53;
const T_PACE_CAL_REQ_COUNT = 54;
const T_PACE_LOW_THRESHOLD_NOTE = 55;
const T_PACE_SWITCH_WAITING_NOTE = 56;
const T_PACE_PRELIM_FULL_NOTE = 57;
const T_PACE_PRELIM_SWITCH_NOTE = 58;
const T_PACE_CALIBRATED_SWITCH_NOTE = 59;
const T_PACE_HEADLINE = 60;
const T_PACE_UNDER_MIN = 61;
const T_PACE_IDLE_KICKER = 62;
const T_PACE_IDLE_PILL = 63;
const T_PACE_IDLE_HERO = 64;
const T_PACE_EARLY_KICKER = 65;
const T_PACE_LASTS_KICKER = 66;
const T_PACE_EARLY_PILL = 67;
const T_PACE_NEAR_RESET_PILL = 68;
const T_PACE_MARGIN_PILL = 69;
const T_PACE_RESET_REM_PILL = 70;
const T_PACE_TIGHT_REM_PILL = 71;
const T_PACE_IN_DUR = 72;
const T_PACE_CAP5H = 73;
const T_PACE_CAP7D = 74;
const T_PACE_CAP_META = 75;
const T_PACE_SUB_EARLY = 76;
const T_PACE_SUB_TIGHT = 77;
const T_PACE_SUB_OK = 78;
const T_PACE_SUB_IDLE = 79;
const T_PACE_BURN_LABEL = 80;
const T_PACE_REM_FULL_LABEL = 81;
const T_PACE_REM_TOK = 82;
const T_PACE_TIME_QUOTA_LABEL = 83;
const T_PACE_PER_DAY = 84;
const T_PACE_PER_HOUR = 85;
const T_SHARED_MODELS_ARIA = 86;
const T_SHARED_MODELS_KICKER = 87;
const T_SHARED_MODELS_COUNT = 88;
const T_SHARED_MODELS_TITLE = 89;
const T_CACHE_POP_SESSION_TITLE = 90;
const T_CACHE_POP_RECENT_TITLE = 91;
const T_CACHE_POP_HIGH = 92;
const T_CACHE_POP_LOW = 93;
const T_CACHE_POP_NORMAL = 94;
const T_CACHE_POP_REUSED = 95;
const T_CACHE_POP_ADDED_LABEL = 96;
const T_CACHE_POP_WRITE_LABEL = 97;
const T_CACHE_POP_WRITE_SUB = 98;
const T_CACHE_POP_LATEST_REQ_LABEL = 99;
const T_CACHE_POP_FRESH_SUB = 100;
const T_CACHE_POP_NOTE_WARN = 101;
const T_SPEED_POP_TITLE = 102;
const T_SPEED_POP_FASTER = 103;
const T_SPEED_POP_SLOWER = 104;
const T_SPEED_POP_NEAR_AVG = 105;
const T_SPEED_POP_LATEST_META = 106;
const T_SPEED_POP_SAMPLE_SUB = 107;
const T_SPEED_POP_NOTE_SHORT = 108;
const T_SPEED_POP_SESSION_AVG_LABEL = 109;
const T_SPEED_POP_RECENT_AVG_LABEL = 110;
const T_SPEED_POP_TTFT_LABEL = 111;
const T_CTX_CAT_PCT_PILL = 112;
const T_SPARK_TITLE = 113;
const T_SPARK_SUMMARY = 114;
const T_SPARK_SUMMARY_TTFT = 115;
const T_CTX_TITLE = 116;
const T_CTX_COMPACTED_CHIP = 117;
const T_CTX_COMPACTED_TITLE = 118;
const T_CTX_COMPACTED_PENDING_NOTE = 119;
const T_CTX_SUGGEST_COMPACT = 120;
const T_CTX_WARN_HIGH = 121;
const T_CTX_CAT_SEG_TITLE = 122;
const T_CTX_CAT_SEG_TITLE_DETAIL = 123;
const T_CTX_CAT_LEGEND_TITLE = 124;
const T_CTX_REMAINING = 125;
const T_WINDOW5H = 126;
const T_WINDOW7D = 127;
const T_WINDOW5H_SHORT = 128;
const T_WINDOW7D_SHORT = 129;
const T_CURRENT_BADGE = 130;
const T_OTHER_POOLS_TITLE = 131;
const T_OTHER_POOLS_COUNT = 132;
const T_ACCOUNT_BTN_TITLE = 133;
const T_ACCOUNT_BTN_LABEL = 134;
const T_UPDATE_FAILED = 135;
const T_UPDATE_AVAILABLE_VER = 136;
const T_UPDATE_AVAILABLE = 137;
const T_UPDATE_CURRENT_VER = 138;
const T_UPDATE_DISMISS = 139;
const T_UPDATE_APPLYING = 140;
const T_UPDATE_APPLY = 141;
const T_UPDATE_RETRY = 142;
const T_UPDATE_STAGE_MANIFEST = 143;
const T_UPDATE_STAGE_VERIFY = 144;
const T_UPDATE_STAGE_DEPLOY = 145;
const T_UPDATE_RELOAD_TIMEOUT_META = 146;
const T_UPDATE_DISMISS_DONE = 147;
const T_UPDATE_NOTES_SHOW = 148;
const T_UPDATE_NOTES_HIDE = 149;
const T_UPDATE_NOTES_MORE = 150;

const TOOLBAR_TEXT_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['Cache', '缓存'],
  ['Latest {0} tok/s', '最近 {0} tok/s'],
  ['Recent avg {0} tok/s', '近期平均速度 {0} tok/s'],
  ['Session avg {0} tok/s', '会话平均速度 {0} tok/s'],
  ['TTFT {0}', '首字延迟 {0}'],
  ['Last {0} outputs', '近 {0} 次有效输出'],
  ['{0} outputs', '共 {0} 次有效输出'],
  ['Cache hit {0}', '缓存命中 {0}'],
  ['Hit {0} / Input {1}', '命中 {0} / 总输入 {1}'],
  ['New {0}', '新增 {0}'],
  ['Write {0}', '写入 {0}'],
  ['Last {0} reqs', '近 {0} 次请求'],
  ['{0} reqs', '共 {0} 次请求'],
  ['Context {0} ({1} / {2})', '上下文 {0}（{1} / {2}）'],
  ['Cache {0}', '缓存 {0}'],
  ['Speed {0} tok/s', '速率 {0} tok/s'],
  ['{0} quota {1}', '{0} 额度 {1}'],
  ['Update available v{0}', '发现新版本 v{0}'],
  [', ', '，'],
  ['; ', '；'],
  [', ', '、'],
  ['Refreshing…', '刷新中…'],
  ['Refresh failed', '刷新失败'],
  ['Just refreshed', '刚刷新过'],
  ['Not synced', '未同步'],
  ['Synced just now', '刚刚同步'],
  ['Synced {0}', '{0} 同步'],
  ['Refreshing quota', '正在刷新额度'],
  ['Refresh quota', '手动刷新额度'],
  ['Context & model quota details', '上下文与模型额度详情'],
  ['Compacting…', '压缩中…'],
  ['Running…', '执行中…'],
  ['Running /compact', '正在执行 /compact'],
  ['Running action', '正在执行操作'],
  ['Compact failed', '压缩失败'],
  ['Action failed', '执行失败'],
  ['Action failed, please retry', '执行失败，请重试'],
  ['Confirm?', '确认执行？'],
  ['Click again to confirm', '再次点击确认执行'],
  ['Weekly limit reached, unavailable', '每周限额已耗尽，暂不可用'],
  ['Full', '已满额'],
  ['Resets in {0}', '{0} 后重置'],
  [
    'Weekly quota exhausted; window unavailable',
    '周限额已耗尽，当前窗口暂不可用',
  ],
  ['No usage in window', '当前窗口暂无消耗'],
  ['No local usage records', '本机暂无消耗记录'],
  ['Used', '已用'],
  ['Est. used', '推算已用'],
  ['Since switch', '切号后'],
  ['Full', '满额'],
  ['Est. full', '初估满额'],
  ['Calibrating after account switch', '切号后等待新消耗校准'],
  ['Calibrating with usage', '使用几次后校准'],
  ['Window usage', '本周期消耗'],
  ['{0} reqs', '{0} 次'],
  ['{0} sampled', '实测 {0} 次'],
  [
    'Sampling usage; full capacity projects after a few uses',
    '实测样本不足，使用几次后自动推算满额',
  ],
  [
    'Isolated from prior account; calibrates after a few uses',
    '切号后已隔离旧账号记录，使用几次后自动校准',
  ],
  [
    'Early estimate from {0}% usage; improves with use',
    '按已用 {0}% 实测初估，继续使用会更准',
  ],
  [
    'Early estimate from {0}% post-switch usage; improves with use',
    '按切号后新增 {0}% 实测初估，继续使用会更准',
  ],
  [
    'Calibrated from {0}% post-switch usage (isolated)',
    '按切号后新增 {0}% 实测校准，已隔离旧账号数据',
  ],
  [`Time left {0}%${METRIC_GAP}Quota left {1}`, `剩余时间 {0}%${METRIC_GAP}剩余额度 {1}`],
  ['<1m', '1 分钟内'],
  ['Runout estimate', '耗尽时间预估'],
  ['Window started', '周期刚开始'],
  ['Too early to project', '暂不预估'],
  ['Est. runout at pace', '按当前速度预计用完'],
  ['Lasts at current pace', '按当前速度可用至'],
  ['{0} early', '早用完 {0}'],
  ['Near reset', '临近重置'],
  ['+{0} margin', '余量约 {0}'],
  ['Est. {0}% at reset', '重置预计剩余 {0}%'],
  ['~{0}% left', '预计仅剩 {0}%'],
  ['in ~{0}', '约 {0} 后'],
  ['>48h', '超过 48 小时'],
  ['>14d', '超过 14 天'],
  ['well past reset', '远超本周期'],
  ['{0}; runs out before reset', '{0}，当前速度撑不到重置'],
  ['{0}; est. ~{1}% left', '{0}，届时预计仅剩 {1}%'],
  ['{0}; est. {1}% left', '{0}，届时预计剩余 {1}%'],
  ['{0}', '{0}'],
  ['Avg burn', '平均消耗'],
  ['Est. left / full', '推算剩余 / 满额'],
  ['~{0} left', '剩余约 {0}'],
  ['Time / Quota left', '剩余时间 / 额度'],
  ['/d', '/天'],
  ['/h', '/小时'],
  ['{0} shared models: {1}', '共享模型共 {0} 个：{1}'],
  ['Shared quota pool', '共享同一额度池'],
  ['{0} models', '{0} 个模型'],
  ['Shared models: {0}', '共享模型：{0}'],
  ['Session Cache Hit', '全会话缓存命中率'],
  ['Recent Cache Hit', '近期缓存命中率'],
  ['High hit', '高命中'],
  ['Low hit', '命中偏低'],
  ['Normal', '正常'],
  ['Reused {0} / {1} input', '已复用 {0} / 总输入 {1}'],
  ['Uncached input', '新增未命中'],
  ['Cache write', '缓存写入'],
  ['Write {0}', '缓存写入 {0}'],
  ['Latest request', '最近 1 次请求'],
  ['+{0} new', '新增 {0}'],
  [
    'Low hit (<50%), often after prefix edits, model switch, or compaction.',
    '命中偏低，前缀变动、切换模型或刚压缩会话易触发重算。',
  ],
  ['Output Throughput', '模型输出速率'],
  ['+{0}% vs avg', '快于平均 +{0}%'],
  ['-{0}% vs avg', '低于平均 -{0}%'],
  ['Near avg', '接近平均'],
  [`tok/s${METRIC_GAP}latest`, `tok/s${METRIC_GAP}最近一次`],
  ['{0} (streamed ≥1s)', '{0}（流式耗时 ≥ 1s）'],
  ['Measured over streamed replies ≥1s', '仅统计流式耗时 ≥ 1s 的有效输出'],
  ['Session avg', '全会话平均速度'],
  ['Recent avg', '近期平均速度'],
  ['Avg TTFT', '平均首字延迟'],
  ['{0}% of window', '占窗口 {0}%'],
  ['Throughput', '近期吞吐走势'],
  [`Avg {0}${METRIC_GAP}Peak {1}`, `平均 {0}${METRIC_GAP}峰值 {1}`],
  [
    `Avg {0}${METRIC_GAP}Peak {1}${METRIC_GAP}TTFT {2}`,
    `平均 {0}${METRIC_GAP}峰值 {1}${METRIC_GAP}首字延迟 {2}`,
  ],
  ['Session Context', '当前会话上下文'],
  ['Compacted ×{0}', '已压缩 {0} 次'],
  ['Compacted {0} time(s) in this session', '本会话已累计压缩 {0} 次'],
  [
    'Compacted since the last response; counts update after the next one.',
    '自上次回复后已压缩，下一次回复后更新计数。',
  ],
  ['Try /compact', '建议 /compact'],
  ['High', '较高'],
  ['{0}: {1} ({2}%)', '{0}：{1}（{2}%）'],
  ['{0}: {1} ({2}%); {3}', '{0}：{1}（{2}%）；{3}'],
  ['{0} ({1}% of window)', '{0}（占窗口 {1}%）'],
  ['Left {0}', '剩余 {0}'],
  ['5h window', '5 小时窗口'],
  ['7d window', '7 天窗口'],
  ['5h', '5 小时'],
  ['7d', '7 天'],
  ['Active', '当前'],
  ['Other Pools', '其他模型池'],
  ['{0} pools', '{0} 组'],
  ['Open Antigravity account & quota settings', '打开 Antigravity 账号与额度设置'],
  ['Account & Quota', '查看账号与额度'],
  ['Update failed', '更新失败'],
  ['Update v{0} available', '发现新版本 v{0}'],
  ['Update available', '发现新版本'],
  ['Current v{0}', '当前 v{0}'],
  ['Skip', '忽略此版本'],
  ['Updating…', '更新中…'],
  ['Update now', '立即更新'],
  ['Retry', '重试'],
  ['Checking manifest…', '正在检查清单…'],
  ['Verifying SHA-256…', '正在解压并校验…'],
  ['Installing & restarting…', '正在部署并重启…'],
  ['Restart daemon or reopen app', '请重启后台服务或重开应用'],
  ['Dismiss', '知道了'],
  ['Notes', '更新内容'],
  ['Hide', '收起'],
  ['+{0} more in Settings', '其余 {0} 项更新详见设置页'],
];

function buildToolbarStrings(zh: boolean): ToolbarStrings {
  const idx = zh ? 1 : 0;
  const t = TOOLBAR_TEXT_PAIRS.map((p) => p[idx]);
  return {
    refreshingTitle: t[T_REFRESHING_TITLE],
    refreshTitle: t[T_REFRESH_TITLE],
    cardAriaLabel: t[T_CARD_ARIA_LABEL],
    t,
    updateStageDownload: (ver, pct) => {
      const label = zh
        ? ver
          ? `下载 v${ver}`
          : '下载更新包'
        : ver
          ? `Downloading v${ver}`
          : 'Downloading update';
      return pct !== null ? (zh ? `${label}（${pct}%）` : `${label} (${pct}%)`) : `${label}…`;
    },
    updateStageDone: (ver) =>
      zh
        ? ver
          ? `已更新至 v${ver}，正在重载…`
          : '已完成更新，正在重载…'
        : ver
          ? `Updated to v${ver}, reloading…`
          : 'Updated, reloading…',
    updateStageReloadTimeout: (ver) =>
      zh
        ? ver
          ? `已更新至 v${ver}，自动重载超时`
          : '已完成更新，自动重载超时'
        : ver
          ? `Updated to v${ver}; reload timed out`
          : 'Updated; reload timed out',
  };
}

const EN_STRINGS: ToolbarStrings = buildToolbarStrings(false);
const ZH_STRINGS: ToolbarStrings = buildToolbarStrings(true);

export function getToolbarStrings(locale: UiLocale): ToolbarStrings {
  return locale === 'zh' ? ZH_STRINGS : EN_STRINGS;
}

function fmt(tpl: string, ...args: ReadonlyArray<string | number>): string {
  return tpl.replace(/\{(\d+)\}/g, (_, i) => String(args[Number(i)] ?? ''));
}

function escHtml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatInlineCodeHtml(value: string): string {
  const parts = String(value || '').split(/`([^`\n]+)`/g);
  return parts
    .map((part, idx) =>
      idx % 2 === 1 ? `<code class="agt-cl-code">${escHtml(part)}</code>` : escHtml(part)
    )
    .join('');
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function getActiveBuckets(group: QuotaGroup): QuotaBucket[] {
  const entries = [group.fiveHour, group.weekly].filter((b): b is QuotaBucket => Boolean(b));
  const enabled = entries.filter((b) => !b.disabled);
  return enabled.length > 0 ? enabled : entries;
}

function getPoolLevel(group: QuotaGroup): QuotaLevel {
  const src = getActiveBuckets(group);
  if (src.length === 0) return 'ok';
  const minPct = src.reduce((min, b) => Math.min(min, b.pct), 100);
  return classifyQuotaLevel(minPct, src.every((b) => b.disabled));
}

function getTightestBucket(group: QuotaGroup): QuotaBucket | null {
  const src = getActiveBuckets(group);
  return src.length > 0 ? src.reduce((tight, b) => (b.pct < tight.pct ? b : tight)) : null;
}

function buildGaugeSvg(pct: number, level: QuotaLevel): string {
  const r = 5.2;
  const c = 2 * Math.PI * r;
  const clamped = Math.max(0, Math.min(100, pct));
  const dash = (clamped / 100) * c;
  return (
    `<svg class="agt-toolbar-gauge" data-level="${level}" viewBox="0 0 14 14" fill="none" aria-hidden="true">` +
    `<circle class="agt-toolbar-gauge-bg" cx="7" cy="7" r="${r}" stroke-width="1.6" />` +
    `<circle class="agt-toolbar-gauge-arc" cx="7" cy="7" r="${r}" stroke-width="1.6" stroke-linecap="round" ` +
    `stroke-dasharray="${dash.toFixed(2)} ${c.toFixed(2)}" />` +
    `</svg>`
  );
}

function buildRefreshSvg(spinning: boolean): string {
  return (
    `<svg class="agt-toolbar-refresh-icon${spinning ? ' is-spinning' : ''}" viewBox="0 0 16 16" fill="none" ` +
    `stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
    `<path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.65" />` +
    `<path d="M13.5 2.75v2.75h-2.75" />` +
    `</svg>`
  );
}

function buildActionIconSvg(icon: QuickActionIcon, phase: ActionUiPhase): string {
  const spinning = phase === 'running';
  const body = spinning
    ? `<path d="M13.5 8a5.5 5.5 0 1 1-2.1-4.32" />`
    : icon === 'compact'
      ? `<path d="M8 2.25v3.75m0 0L5.75 3.75M8 6l2.25-2.25" /><path d="M3 8h10" /><path d="M8 13.75V10m0 0-2.25 2.25M8 10l2.25 2.25" />`
      : `<path d="M8 2.75l1.35 3.9 3.9 1.35-3.9 1.35L8 13.25l-1.35-3.9-3.9-1.35 3.9-1.35L8 2.75z" />`;
  return (
    `<svg class="agt-act-icon${spinning ? ' is-spinning' : ''}" viewBox="0 0 16 16" fill="none" ` +
    `stroke="currentColor" stroke-width="${spinning ? '1.7' : '1.55'}" stroke-linecap="round"${spinning ? '' : ' stroke-linejoin="round"'} aria-hidden="true">` +
    `${body}</svg>`
  );
}

function renderQuotaTriggerParts(group: QuotaGroup, s: ToolbarStrings): string {
  const specs: Array<[QuotaBucket | null, string, string]> = [
    [group.weekly, s.t[T_WINDOW7D_SHORT], '7d'],
    [group.fiveHour, s.t[T_WINDOW5H_SHORT], '5h'],
  ];
  return specs
    .map(([b, lbl, winKey]) => {
      if (!b) return '';
      const lvl = classifyQuotaLevel(b.pct, b.disabled);
      const valPct = Math.max(0, Math.min(100, b.remainingFraction * 100)).toFixed(2);
      return (
        `<span class="agt-toolbar-item" data-level="${lvl}"${b.disabled ? ' data-disabled="true"' : ''}>` +
        `<span class="agt-toolbar-lbl">${escHtml(lbl)}</span>` +
        `<span class="agt-toolbar-val" data-agt-roll-key="tb-bar:quota:${winKey}" data-agt-roll-val="${valPct}">${formatQuotaPct(b.remainingFraction)}</span>` +
        `</span>`
      );
    })
    .join('');
}

function resolvePrimaryTps(perf: SessionPerfSnapshot): number | null {
  return perf.latestTps ?? perf.avgTps;
}

function formatPerfRateTitle(perf: SessionPerfSnapshot, s: ToolbarStrings): string {
  const primary = resolvePrimaryTps(perf);
  if (primary === null) return '';
  const isSession = perf.scope === 'session';
  const parts = [fmt(s.t[T_PERF_LATEST], primary.toFixed(1))];
  if (perf.avgTps !== null && (perf.rateSamples > 1 || (isSession && perf.cacheRequests > 1))) {
    parts.push(fmt(isSession ? s.t[T_PERF_SESSION_AVG] : s.t[T_PERF_AVG], perf.avgTps.toFixed(1)));
  }
  if (perf.avgTtftSec !== null) {
    parts.push(fmt(s.t[T_PERF_TTFT], formatDurationSec(perf.avgTtftSec)));
  }
  if (perf.rateSamples > 0) {
    parts.push(fmt(isSession ? s.t[T_PERF_SESSION_RATE_SAMPLES] : s.t[T_PERF_RATE_SAMPLES], perf.rateSamples));
  }
  return parts.join(s.t[T_LIST_SEP]);
}

function formatPerfCacheTitle(perf: SessionPerfSnapshot, s: ToolbarStrings): string {
  if (perf.cacheHitRate === null) return '';
  const isSession = perf.scope === 'session';
  const pct = formatCacheHitPct(perf.cacheHitRate * 100);
  const parts = [
    fmt(s.t[T_PERF_CACHE_HIT], pct),
    fmt(s.t[T_PERF_CACHE_RATIO], formatTokenCount(perf.cacheReadTokens), formatTokenCount(perf.totalInputTokens)),
  ];
  if (perf.uncachedInputTokens > 0) {
    parts.push(fmt(s.t[T_PERF_ADDED], formatTokenCount(perf.uncachedInputTokens)));
  }
  if (perf.cacheWriteTokens > 0) {
    parts.push(fmt(s.t[T_PERF_WRITE], formatTokenCount(perf.cacheWriteTokens)));
  }
  parts.push(fmt(isSession ? s.t[T_PERF_SESSION_CACHE_REQUESTS] : s.t[T_PERF_CACHE_REQUESTS], perf.cacheRequests));
  return parts.join(s.t[T_LIST_SEP]);
}

function renderPerfTriggerParts(perf: SessionPerfSnapshot | null, s: ToolbarStrings): string {
  if (!perf) return '';
  const parts: string[] = [];
  if (perf.cacheHitRate !== null) {
    const hitPct = perf.cacheHitRate * 100;
    const pct = formatCacheHitPct(hitPct);
    parts.push(
      `<span class="agt-toolbar-perf-item"${perf.cacheWarn ? ' data-warn="true"' : ''}>` +
        `<span class="agt-toolbar-lbl">${escHtml(s.t[T_CACHE_SHORT])}</span>` +
        `<span class="agt-toolbar-val" data-agt-roll-key="tb-bar:cache" data-agt-roll-val="${hitPct.toFixed(2)}">${pct}</span>` +
        `</span>`
    );
  }
  const tps = resolvePrimaryTps(perf);
  if (tps !== null) {
    parts.push(
      `<span class="agt-toolbar-perf-item">` +
        `<span class="agt-toolbar-val" data-agt-roll-key="tb-bar:tps" data-agt-roll-val="${tps.toFixed(2)}">${formatTps(tps)}</span>` +
        `<span class="agt-toolbar-lbl">tok/s</span>` +
        `</span>`
    );
  }
  return parts.join('');
}

type PopTone = 'ok' | 'warn' | 'err' | 'primary' | 'muted';

interface PopCell {
  key: string;
  val: string;
  valMuted?: string;
  sub?: string;
}

function renderPopTop(kickerHtml: string, pill?: string, tone: PopTone = 'muted'): string {
  return (
    `<div class="agt-pop-top">` +
    `<span class="agt-pop-kicker">${kickerHtml}</span>` +
    (pill ? `<span class="agt-pop-pill" data-tone="${tone}">${escHtml(pill)}</span>` : '') +
    `</div>`
  );
}

function renderPopHero(val: string, meta?: string, tone?: PopTone, compact = false): string {
  const toneAttr = tone ? ` data-tone="${tone}"` : '';
  return (
    `<div class="agt-pop-hero">` +
    `<b class="agt-pop-hero-val${compact ? ' is-compact' : ''}"${toneAttr}>${escHtml(val)}</b>` +
    (meta ? `<span class="agt-pop-hero-meta">${escHtml(meta)}</span>` : '') +
    `</div>`
  );
}

function renderPopGrid(cells: readonly PopCell[]): string {
  if (!cells.length) return '';
  const body = cells
    .map(
      (c) =>
        `<div class="agt-pop-cell">` +
        `<div class="agt-pop-ck">${escHtml(c.key)}</div>` +
        `<div class="agt-pop-cv">${escHtml(c.val)}${c.valMuted ? `<span class="agt-pop-cv-muted">${escHtml(c.valMuted)}</span>` : ''}</div>` +
        (c.sub ? `<div class="agt-pop-cs">${escHtml(c.sub)}</div>` : '') +
        `</div>`
    )
    .join('');
  return `<div class="agt-pop-grid" data-cols="${cells.length}">${body}</div>`;
}

function renderCachePopoverHtml(
  perf: SessionPerfSnapshot,
  latestCache: LatestInputCacheBreakdown | null | undefined,
  s: ToolbarStrings
): string {
  const isSession = perf.scope === 'session';
  const title = isSession ? s.t[T_CACHE_POP_SESSION_TITLE] : s.t[T_CACHE_POP_RECENT_TITLE];
  const badge = fmt(isSession ? s.t[T_PERF_SESSION_CACHE_REQUESTS] : s.t[T_PERF_CACHE_REQUESTS], perf.cacheRequests);
  const hitPct = (perf.cacheHitRate ?? 0) * 100;
  const pctStr = formatCacheHitPct(hitPct);
  const tone: PopTone = perf.cacheWarn ? 'warn' : hitPct >= 80 ? 'ok' : 'muted';
  const pill = perf.cacheWarn ? s.t[T_CACHE_POP_LOW] : hitPct >= 80 ? s.t[T_CACHE_POP_HIGH] : s.t[T_CACHE_POP_NORMAL];
  const fillPct = Math.max(0, Math.min(100, hitPct)).toFixed(1);

  const cells: PopCell[] = [];
  const hasLatest = Boolean(latestCache && latestCache.totalTokens > 0);
  if (perf.uncachedInputTokens > 0 || hasLatest) {
    cells.push({
      key: s.t[T_CACHE_POP_ADDED_LABEL],
      val: formatTokenCount(perf.uncachedInputTokens),
      sub:
        hasLatest && perf.cacheWriteTokens > 0
          ? fmt(s.t[T_CACHE_POP_WRITE_SUB], formatTokenCount(perf.cacheWriteTokens))
          : undefined,
    });
  }
  if (hasLatest && latestCache) {
    cells.push({
      key: s.t[T_CACHE_POP_LATEST_REQ_LABEL],
      val: formatCacheHitPct(latestCache.cacheHitPct),
      sub: fmt(s.t[T_CACHE_POP_FRESH_SUB], formatTokenCount(latestCache.freshInputTokens)),
    });
  } else if (perf.cacheWriteTokens > 0) {
    cells.push({
      key: s.t[T_CACHE_POP_WRITE_LABEL],
      val: formatTokenCount(perf.cacheWriteTokens),
    });
  }

  return (
    `<div class="agt-ctx-pop agt-pop" role="tooltip">` +
    `<span class="agt-ctx-pop-arrow" aria-hidden="true"></span>` +
    renderPopTop(escHtml(title), pill, tone) +
    renderPopHero(pctStr, badge, tone === 'muted' ? undefined : tone) +
    `<div class="agt-pop-bar"><div class="agt-pop-bar-fill" data-tone="${tone === 'muted' ? 'primary' : tone}" style="width:${fillPct}%"></div></div>` +
    `<div class="agt-pop-sub">${escHtml(fmt(s.t[T_CACHE_POP_REUSED], formatTokenCount(perf.cacheReadTokens), formatTokenCount(perf.totalInputTokens)))}</div>` +
    renderPopGrid(cells) +
    (perf.cacheWarn ? `<div class="agt-pop-note" data-tone="warn">${escHtml(s.t[T_CACHE_POP_NOTE_WARN])}</div>` : '') +
    `</div>`
  );
}

function renderSpeedPopoverHtml(perf: SessionPerfSnapshot, primaryTps: number, s: ToolbarStrings): string {
  const isSession = perf.scope === 'session';
  const badge =
    perf.rateSamples > 0
      ? fmt(isSession ? s.t[T_PERF_SESSION_RATE_SAMPLES] : s.t[T_PERF_RATE_SAMPLES], perf.rateSamples)
      : '';
  const hasAvg =
    perf.avgTps !== null &&
    perf.avgTps > 0 &&
    (perf.rateSamples > 1 || (isSession && perf.cacheRequests > 1));

  let pill = badge;
  let pillTone: PopTone = 'muted';
  if (hasAvg && perf.avgTps !== null) {
    const delta = Math.round(((primaryTps - perf.avgTps) / perf.avgTps) * 100);
    if (delta >= 5) {
      pill = fmt(s.t[T_SPEED_POP_FASTER], delta);
      pillTone = 'ok';
    } else if (delta <= -5) {
      pill = fmt(s.t[T_SPEED_POP_SLOWER], Math.abs(delta));
    } else {
      pill = s.t[T_SPEED_POP_NEAR_AVG];
    }
  }

  const cells: PopCell[] = [];
  if (hasAvg && perf.avgTps !== null) {
    cells.push({
      key: isSession ? s.t[T_SPEED_POP_SESSION_AVG_LABEL] : s.t[T_SPEED_POP_RECENT_AVG_LABEL],
      val: `${perf.avgTps.toFixed(1)} tok/s`,
    });
  }
  if (perf.avgTtftSec !== null) {
    cells.push({
      key: s.t[T_SPEED_POP_TTFT_LABEL],
      val: formatDurationSec(perf.avgTtftSec),
    });
  }

  return (
    `<div class="agt-ctx-pop agt-ctx-pop-speed agt-pop" role="tooltip">` +
    `<span class="agt-ctx-pop-arrow" aria-hidden="true"></span>` +
    renderPopTop(escHtml(s.t[T_SPEED_POP_TITLE]), pill, pillTone) +
    renderPopHero(primaryTps.toFixed(1), s.t[T_SPEED_POP_LATEST_META]) +
    `<div class="agt-pop-sub">${escHtml(badge ? fmt(s.t[T_SPEED_POP_SAMPLE_SUB], badge) : s.t[T_SPEED_POP_NOTE_SHORT])}</div>` +
    renderPopGrid(cells) +
    `</div>`
  );
}

function renderContextPerfInline(
  perf: SessionPerfSnapshot | null,
  latestCache: LatestInputCacheBreakdown | null | undefined,
  s: ToolbarStrings
): string {
  if (!perf) return '';
  const parts: string[] = [];
  if (perf.cacheHitRate !== null) {
    const hitPct = perf.cacheHitRate * 100;
    const pct = formatCacheHitPct(hitPct);
    const aria = formatPerfCacheTitle(perf, s);
    const cacheGoodAttr = !perf.cacheWarn && hitPct >= 80 ? ' data-good="true"' : '';
    parts.push(
      `<span class="agt-ctx-perf-item" data-perf-kind="cache"${perf.cacheWarn ? ' data-warn="true"' : ''}${cacheGoodAttr} tabindex="0" aria-label="${escHtml(aria)}">` +
        `<span class="agt-ctx-perf-lbl">${escHtml(s.t[T_CACHE_SHORT])}</span>` +
        `<b class="agt-ctx-perf-val" data-agt-roll-key="tb:perf:cache" data-agt-roll-val="${hitPct.toFixed(2)}">${pct}</b>` +
        renderCachePopoverHtml(perf, latestCache, s) +
        `</span>`
    );
  }
  const tps = resolvePrimaryTps(perf);
  if (tps !== null) {
    const aria = formatPerfRateTitle(perf, s);
    parts.push(
      `<span class="agt-ctx-perf-item" data-perf-kind="speed" tabindex="0" aria-label="${escHtml(aria)}">` +
        `<b class="agt-ctx-perf-val" data-agt-roll-key="tb:perf:tps" data-agt-roll-val="${tps.toFixed(2)}">${formatTps(tps)}</b>` +
        `<span class="agt-ctx-perf-lbl">tok/s</span>` +
        renderSpeedPopoverHtml(perf, tps, s) +
        `</span>`
    );
  }
  if (parts.length === 0) return '';
  return `<span class="agt-ctx-perf">${parts.join('')}</span>`;
}

export function renderTriggerHtml(
  group: QuotaGroup | null,
  context: ContextSnapshot | null,
  hasUpdateNotice = false,
  locale: UiLocale = 'en'
): string {
  const s = getToolbarStrings(locale);
  const dotHtml = hasUpdateNotice
    ? `<span class="agt-toolbar-update-dot" aria-hidden="true"></span>`
    : '';
  if (context) {
    const ctxVal = context.pctExact ?? context.pct;
    const pctLabel = formatContextPct(ctxVal);
    const ctxHtml =
      buildGaugeSvg(context.pct, context.level) +
      `<span class="agt-toolbar-ctx" data-level="${context.level}" data-agt-roll-key="tb-bar:ctx-pct" data-agt-roll-val="${ctxVal.toFixed(2)}">${pctLabel}</span>`;
    const quotaHtml = group
      ? `<span class="agt-toolbar-divider" aria-hidden="true"></span>` +
        `<span class="agt-toolbar-quota">${renderQuotaTriggerParts(group, s)}</span>`
      : '';
    const perfParts = renderPerfTriggerParts(context.perf ?? null, s);
    const perfHtml = perfParts
      ? `<span class="agt-toolbar-divider agt-toolbar-perf-divider" aria-hidden="true"></span>` +
        `<span class="agt-toolbar-perf">${perfParts}</span>`
      : '';
    return ctxHtml + quotaHtml + perfHtml + dotHtml;
  }

  if (!group) return '';
  const tight = getTightestBucket(group);
  const overallLevel = tight ? classifyQuotaLevel(tight.pct, tight.disabled) : 'ok';
  return buildGaugeSvg(tight?.pct ?? 100, overallLevel) + renderQuotaTriggerParts(group, s) + dotHtml;
}

export function formatTriggerAriaLabel(
  group: QuotaGroup | null,
  context: ContextSnapshot | null,
  updateVersion?: string | null,
  locale: UiLocale = 'en'
): string {
  const s = getToolbarStrings(locale);
  const sections: string[] = [];
  if (context) {
    const pctLabel = formatContextPct(context.pctExact ?? context.pct);
    sections.push(
      fmt(s.t[T_ARIA_CONTEXT], pctLabel, formatTokenCount(context.usedTokens), formatTokenCount(context.maxTokens))
    );
    if (context.perf) {
      const perfParts: string[] = [];
      if (context.perf.cacheHitRate !== null) {
        perfParts.push(fmt(s.t[T_ARIA_CACHE], formatCacheHitPct(context.perf.cacheHitRate * 100)));
      }
      const tps = resolvePrimaryTps(context.perf);
      if (tps !== null) {
        perfParts.push(fmt(s.t[T_ARIA_SPEED], formatTps(tps)));
      }
      if (perfParts.length > 0) sections.push(perfParts.join(s.t[T_LIST_SEP]));
    }
  }
  if (group) {
    const parts: string[] = [];
    if (group.weekly) parts.push(`${s.t[T_WINDOW7D_SHORT]} ${formatQuotaPct(group.weekly.remainingFraction)}`);
    if (group.fiveHour) parts.push(`${s.t[T_WINDOW5H_SHORT]} ${formatQuotaPct(group.fiveHour.remainingFraction)}`);
    sections.push(fmt(s.t[T_ARIA_QUOTA], group.shortLabel, parts.join(s.t[T_LIST_SEP])));
  }
  if (updateVersion) {
    sections.push(fmt(s.t[T_ARIA_UPDATE], updateVersion));
  }
  return sections.join(s.t[T_SECTION_SEP]);
}

export function formatSyncStatusText(
  lastFetchAt: number,
  nowMs: number,
  status: SyncStatusKind,
  locale: UiLocale = 'en'
): string {
  const s = getToolbarStrings(locale);
  if (status === 'loading') return s.t[T_SYNC_LOADING];
  if (status === 'error') return s.t[T_SYNC_ERROR];
  if (status === 'cooldown') return s.t[T_SYNC_COOLDOWN];
  if (!lastFetchAt) return s.t[T_SYNC_NEVER];
  if (nowMs - lastFetchAt < 45_000) return s.t[T_SYNC_JUST_NOW];
  const d = new Date(lastFetchAt);
  return fmt(s.t[T_SYNC_AT], `${pad2(d.getHours())}:${pad2(d.getMinutes())}`);
}

function renderSyncControls(
  lastFetchAt: number,
  nowMs: number,
  status: SyncStatusKind,
  locale: UiLocale,
  s: ToolbarStrings
): string {
  const loading = status === 'loading';
  const statusAttr = status === 'idle' ? '' : ` data-status="${status}"`;
  const disabledAttr = loading ? ' disabled aria-busy="true"' : '';
  return (
    `<div class="agt-toolbar-sync">` +
    `<span class="agt-toolbar-sync-lbl"${statusAttr}>${escHtml(formatSyncStatusText(lastFetchAt, nowMs, status, locale))}</span>` +
    `<button type="button" class="agt-toolbar-refresh" data-agt-toolbar-cmd="refresh"${disabledAttr} ` +
    `title="${escHtml(loading ? s.t[T_REFRESHING_TITLE] : s.t[T_REFRESH_TITLE])}" aria-label="${escHtml(s.t[T_REFRESH_TITLE])}">` +
    buildRefreshSvg(loading) +
    `</button>` +
    `</div>`
  );
}

export function renderQuickActionButton(
  item: ResolvedQuickAction,
  uiState: ActionUiState | undefined,
  variant: 'inline' | 'footer',
  locale: UiLocale = 'en'
): string {
  const s = getToolbarStrings(locale);
  const phase: ActionUiPhase = uiState?.phase ?? 'idle';
  const id = item.def.id;
  const busy = phase === 'running';
  const disabled = busy || (phase === 'idle' && !item.state.enabled);

  let labelHtml: string;
  let titleText = item.state.title;
  if (phase === 'running') {
    labelHtml = `<span>${escHtml(id === 'compact' ? s.t[T_ACT_RUNNING_COMPACT] : s.t[T_ACT_RUNNING_DEFAULT])}</span>`;
    titleText = id === 'compact' ? s.t[T_ACT_RUNNING_COMPACT_TITLE] : s.t[T_ACT_RUNNING_DEFAULT_TITLE];
  } else if (phase === 'error') {
    labelHtml = `<span>${escHtml(id === 'compact' ? s.t[T_ACT_ERROR_COMPACT] : s.t[T_ACT_ERROR_DEFAULT])}</span>`;
    titleText = uiState?.hint || s.t[T_ACT_ERROR_FALLBACK_TITLE];
  } else if (phase === 'confirm') {
    labelHtml = `<span>${escHtml(item.state.confirmLabel || s.t[T_ACT_CONFIRM_FALLBACK])}</span>`;
    titleText = s.t[T_ACT_CONFIRM_TITLE];
  } else if (item.state.compactLabel) {
    labelHtml =
      `<span class="agt-act-lbl-full">${escHtml(item.state.label)}</span>` +
      `<span class="agt-act-lbl-short">${escHtml(item.state.compactLabel)}</span>`;
  } else {
    labelHtml = `<span>${escHtml(item.state.label)}</span>`;
  }

  const phaseAttr = phase === 'idle' ? '' : ` data-phase="${phase}"`;
  const disabledAttr = disabled ? ' disabled' : '';
  const busyAttr = phase === 'running' ? ' aria-busy="true"' : '';
  const variantClass = variant === 'footer' ? ' agt-act-btn-footer' : '';

  return (
    `<button type="button" class="agt-act-btn${variantClass}" ` +
    `data-agt-quick-action="${escHtml(id)}" data-tone="${item.state.tone}"${phaseAttr}${disabledAttr}${busyAttr} ` +
    `title="${escHtml(titleText)}" aria-label="${escHtml(titleText || item.state.label)}">` +
    buildActionIconSvg(item.def.icon, phase) +
    labelHtml +
    `</button>`
  );
}

function formatBucketMeta(
  bucket: QuotaBucket,
  nowMs: number,
  locale: UiLocale,
  s: ToolbarStrings
): string {
  if (bucket.disabled) return s.t[T_QUOTA_DISABLED_META];
  if (bucket.remainingFraction >= 1 && bucket.resetMs === null) return s.t[T_QUOTA_FULL_META];
  const cd = formatQuotaCountdown(bucket.resetMs, bucket.remainingFraction, nowMs);
  if (cd === '—') return s.t[T_QUOTA_FULL_META];
  const clock = formatQuotaResetClock(bucket.resetMs, bucket.remainingFraction, nowMs, locale);
  return clock
    ? locale === 'zh'
      ? `${cd}（${clock}）`
      : `${cd} (${clock})`
    : fmt(s.t[T_QUOTA_RESET_IN], cd);
}

function renderQuotaBudgetLine(
  bucket: QuotaBucket,
  budget: QuotaBudgetEstimate | null,
  hasQuotaUsage: boolean,
  currency: CurrencyConfig,
  s: ToolbarStrings,
  rollKey?: string
): string {
  if (!hasQuotaUsage || bucket.disabled) return '';
  if (bucket.remainingFraction >= 1 && !budget) {
    return `<div class="agt-quota-budget"><span class="agt-quota-budget-muted">${escHtml(s.t[T_BUDGET_NO_USAGE])}</span></div>`;
  }
  if (!budget) {
    return `<div class="agt-quota-budget"><span class="agt-quota-budget-muted">${escHtml(s.t[T_BUDGET_NO_LOCAL])}</span></div>`;
  }
  if (budget.incremental && !budget.canEstimateFull && budget.requestCount <= 0) {
    return `<div class="agt-quota-budget"><span class="agt-quota-budget-muted">${escHtml(s.t[T_BUDGET_SWITCH_WAITING])}</span></div>`;
  }
  const approx = budget.costEstimated ? '≈' : '';
  const spentText = `${approx}${formatBudgetCurrency(budget.spentUsd, currency)}`;
  const tokText = formatTelemetryTokens(budget.spentTokens);
  const spentRollAttrs = rollKey
    ? ` data-agt-roll-key="${escHtml(`${rollKey}:spent`)}" data-agt-roll-val="${budget.spentUsd}"`
    : '';
  const tokRollAttrs = rollKey
    ? ` data-agt-roll-key="${escHtml(`${rollKey}:tok`)}" data-agt-roll-val="${budget.spentTokens}"`
    : '';
  const usedLabel = budget.incremental
    ? budget.canEstimateFull
      ? s.t[T_BUDGET_EST_USED_LABEL]
      : s.t[T_BUDGET_SWITCH_USED_LABEL]
    : s.t[T_BUDGET_USED_LABEL];

  const leftSpan =
    `<span class="agt-quota-budget-left">${escHtml(usedLabel)} <b class="agt-quota-budget-val"${spentRollAttrs}>${escHtml(spentText)}</b>` +
    `<span class="agt-quota-budget-tok"${tokRollAttrs}>${escHtml(tokText)}</span></span>`;
  let rightSpan: string;
  if (!budget.canEstimateFull || budget.estimatedFullUsd === null) {
    rightSpan = `<span class="agt-quota-budget-right agt-quota-budget-muted">${escHtml(s.t[T_BUDGET_LOW_THRESHOLD_SHORT])}</span>`;
  } else {
    const fullText = `≈${formatBudgetCurrency(budget.estimatedFullUsd, currency)}`;
    const fullLabel = budget.preliminary ? s.t[T_BUDGET_PRELIM_FULL_LABEL] : s.t[T_BUDGET_FULL_LABEL];
    const fullRollAttrs = rollKey
      ? ` data-agt-roll-key="${escHtml(`${rollKey}:full`)}" data-agt-roll-val="${budget.estimatedFullUsd}"`
      : '';
    rightSpan = `<span class="agt-quota-budget-right">${escHtml(fullLabel)} <b class="agt-quota-budget-val"${fullRollAttrs}>${escHtml(fullText)}</b></span>`;
  }
  return `<div class="agt-quota-budget">${leftSpan}${rightSpan}</div>`;
}

function formatResetLabel(
  bucket: QuotaBucket,
  nowMs: number,
  meta: string,
  locale: UiLocale
): string {
  const cd = formatQuotaCountdown(bucket.resetMs, bucket.remainingFraction, nowMs);
  const clock = formatQuotaResetClock(bucket.resetMs, bucket.remainingFraction, nowMs, locale);
  if (clock && cd !== '—') {
    return locale === 'zh' ? `${clock} 重置（${cd} 后）` : `Resets ${clock} (${cd})`;
  }
  if (clock) return locale === 'zh' ? `${clock} 重置` : `Resets ${clock}`;
  return meta;
}

function renderQuotaPaceOverlay(
  bucket: QuotaBucket,
  pacing: QuotaPacing | null,
  budget: QuotaBudgetEstimate | null,
  nowMs: number,
  meta: string,
  currency: CurrencyConfig,
  locale: UiLocale,
  s: ToolbarStrings
): string {
  if (!pacing && !budget) return '';
  const markPct = pacing
    ? Math.max(QUOTA_PACE_MIN_MARK_PCT, Math.min(QUOTA_PACE_MAX_MARK_PCT, pacing.timeLeftPct))
    : 50;
  const leftStr = pacing ? `${markPct.toFixed(1)}%` : '50%';

  const cells: PopCell[] = [];
  let headHtml = '';
  let noteHtml = '';
  let aria = '';

  const approx = budget?.costEstimated ? '≈' : '';
  const spentText = budget ? `${approx}${formatBudgetCurrency(budget.spentUsd, currency)}` : '';
  const tokText = budget ? formatTelemetryTokens(budget.spentTokens) : '';
  const reqText =
    budget && budget.requestCount > 0
      ? fmt(
          budget.incremental ? s.t[T_PACE_CAL_REQ_COUNT] : s.t[T_PACE_REQ_COUNT],
          budget.requestCount.toLocaleString('en-US')
        )
      : '';
  const hasFullBudget = Boolean(budget && budget.canEstimateFull && budget.estimatedFullUsd !== null);
  const fullNote = (): string => {
    if (!budget || !hasFullBudget) return '';
    const drop = String(budget.calibratedDropPct ?? budget.usedPct);
    if (budget.preliminary) {
      return `<div class="agt-pop-note">${escHtml(fmt(budget.incremental ? s.t[T_PACE_PRELIM_SWITCH_NOTE] : s.t[T_PACE_PRELIM_FULL_NOTE], drop))}</div>`;
    }
    return budget.incremental
      ? `<div class="agt-pop-note">${escHtml(fmt(s.t[T_PACE_CALIBRATED_SWITCH_NOTE], drop))}</div>`
      : '';
  };
  const makeRemFullCell = (): PopCell => {
    const b = budget!;
    const fullStr = `≈${formatBudgetCurrency(b.estimatedFullUsd!, currency)}`;
    const remUsdStr =
      b.estimatedRemainingUsd !== null ? `≈${formatBudgetCurrency(b.estimatedRemainingUsd, currency)}` : fullStr;
    return {
      key: s.t[T_PACE_REM_FULL_LABEL],
      val: remUsdStr,
      valMuted: b.estimatedRemainingUsd !== null ? ` / ${fullStr}` : undefined,
      sub:
        b.estimatedFullTokens !== null
          ? fmt(s.t[T_PACE_REM_TOK], formatTelemetryTokens(Math.max(0, b.estimatedFullTokens * bucket.remainingFraction)))
          : undefined,
    };
  };

  if (pacing) {
    const headlineTimePct = Math.max(1, Math.min(99, Math.round(pacing.timeLeftPct)));
    const remPctLabel = formatQuotaPct(bucket.remainingFraction);
    const headline = fmt(s.t[T_PACE_HEADLINE], headlineTimePct, remPctLabel);
    const resetDesc = formatResetLabel(bucket, nowMs, meta, locale);
    const exhaustInMs = pacing.exhaustInMs;
    const runsOutEarly = exhaustInMs !== null && exhaustInMs <= pacing.leftMs;
    const capMs = bucket.window === '5h' ? 2 * 86_400_000 : 14 * 86_400_000;

    let kicker: string;
    let pill: string;
    let tone: PopTone;
    let heroVal: string;
    let heroMeta = '';
    let sub: string;
    let compactHero = false;

    if (pacing.status === 'idle') {
      kicker = s.t[T_PACE_IDLE_KICKER];
      pill = s.t[T_PACE_IDLE_PILL];
      tone = 'muted';
      heroVal = s.t[T_PACE_IDLE_HERO];
      compactHero = true;
      sub = resetDesc ? fmt(s.t[T_PACE_SUB_IDLE], resetDesc) : '';
    } else if (runsOutEarly && exhaustInMs !== null) {
      kicker = s.t[T_PACE_EARLY_KICKER];
      const earlyMs = pacing.leftMs - exhaustInMs;
      pill = earlyMs >= 60_000 ? fmt(s.t[T_PACE_EARLY_PILL], formatQuotaDuration(earlyMs)) : s.t[T_PACE_NEAR_RESET_PILL];
      tone = pacing.status === 'exhaust' ? 'err' : 'warn';
      if (exhaustInMs < 60_000) {
        heroVal = s.t[T_PACE_UNDER_MIN];
      } else {
        const dur = formatQuotaDuration(exhaustInMs);
        const clock = formatQuotaResetClock(nowMs + exhaustInMs, 0, nowMs, locale);
        heroVal = clock || dur;
        heroMeta = clock ? fmt(s.t[T_PACE_IN_DUR], dur) : '';
      }
      sub = resetDesc ? fmt(s.t[T_PACE_SUB_EARLY], resetDesc) : '';
    } else {
      kicker = s.t[T_PACE_LASTS_KICKER];
      const isTight = pacing.status === 'tight';
      tone = isTight ? 'warn' : 'ok';
      const capped = exhaustInMs !== null && exhaustInMs > capMs;
      if (isTight) {
        const marginMs = exhaustInMs !== null ? exhaustInMs - pacing.leftMs : 0;
        pill =
          marginMs >= 60_000 && !capped
            ? fmt(s.t[T_PACE_MARGIN_PILL], formatQuotaDuration(marginMs))
            : fmt(s.t[T_PACE_TIGHT_REM_PILL], pacing.projectedEndPct);
      } else {
        pill = fmt(s.t[T_PACE_RESET_REM_PILL], pacing.projectedEndPct);
      }
      if (capped) {
        heroVal = bucket.window === '5h' ? s.t[T_PACE_CAP5H] : s.t[T_PACE_CAP7D];
        heroMeta = s.t[T_PACE_CAP_META];
      } else if (exhaustInMs !== null) {
        const dur = formatQuotaDuration(exhaustInMs);
        const clock = formatQuotaResetClock(nowMs + exhaustInMs, 0, nowMs, locale);
        heroVal = clock || dur;
        heroMeta = clock ? fmt(s.t[T_PACE_IN_DUR], dur) : '';
      } else {
        heroVal = remPctLabel;
      }
      sub = resetDesc
        ? fmt(isTight ? s.t[T_PACE_SUB_TIGHT] : s.t[T_PACE_SUB_OK], resetDesc, pacing.projectedEndPct)
        : '';
    }

    headHtml =
      renderPopTop(escHtml(kicker), pill, tone) +
      renderPopHero(heroVal, heroMeta, tone === 'err' || tone === 'warn' ? tone : undefined, compactHero) +
      (sub ? `<div class="agt-pop-sub">${escHtml(sub)}</div>` : '');

    if (pacing.status !== 'idle' && exhaustInMs !== null && exhaustInMs > 0) {
      const isWeekly = bucket.window === 'weekly';
      const unitMs = isWeekly ? 86_400_000 : 3_600_000;
      const unit = isWeekly ? s.t[T_PACE_PER_DAY] : s.t[T_PACE_PER_HOUR];
      const pctRate = (bucket.remainingFraction / exhaustInMs) * unitMs * 100;
      const pctStr =
        pctRate < 0.1 ? '<0.1%' : pctRate >= 100 ? `${Math.round(pctRate)}%` : `${pctRate.toFixed(1)}%`;

      if (hasFullBudget && budget && budget.estimatedRemainingUsd !== null && budget.estimatedRemainingUsd > 0) {
        cells.push({
          key: s.t[T_PACE_BURN_LABEL],
          val: `≈${formatBudgetCurrency((budget.estimatedRemainingUsd / exhaustInMs) * unitMs, currency)}${unit}`,
          sub: `${pctStr}${unit}${METRIC_GAP}${reqText}`,
        });
      } else {
        cells.push({
          key: s.t[T_PACE_BURN_LABEL],
          val: `${pctStr}${unit}`,
          sub: budget ? reqText : undefined,
        });
      }
    }

    if (hasFullBudget) {
      cells.push(makeRemFullCell());
      noteHtml = fullNote();
    } else if (budget && budget.requestCount > 0) {
      cells.push({
        key: s.t[T_PACE_WINDOW_SPENT],
        val: `${spentText}${METRIC_GAP}${tokText}`,
        sub: pacing.status === 'idle' ? reqText : undefined,
      });
      noteHtml = `<div class="agt-pop-note">${escHtml(budget.incremental ? s.t[T_PACE_SWITCH_WAITING_NOTE] : s.t[T_PACE_LOW_THRESHOLD_NOTE])}</div>`;
    } else {
      if (pacing.status !== 'idle') {
        cells.push({
          key: s.t[T_PACE_TIME_QUOTA_LABEL],
          val: `${headlineTimePct}% / ${remPctLabel}`,
        });
      }
      if (budget?.incremental) {
        noteHtml = `<div class="agt-pop-note">${escHtml(s.t[T_PACE_SWITCH_WAITING_NOTE])}</div>`;
      }
    }

    const heroSummary = heroMeta ? `${heroVal} ${heroMeta}` : heroVal;
    aria = sub
      ? `${headline}${s.t[T_LIST_SEP]}${kicker} ${heroSummary}${s.t[T_LIST_SEP]}${sub}`
      : `${headline}${s.t[T_LIST_SEP]}${kicker} ${heroSummary}`;
  } else if (budget) {
    if (budget.requestCount > 0) {
      cells.push({
        key: s.t[T_PACE_WINDOW_SPENT],
        val: `${spentText}${METRIC_GAP}${tokText}`,
        sub: reqText,
      });
    }
    if (hasFullBudget) {
      cells.push(makeRemFullCell());
      noteHtml = fullNote();
    } else {
      noteHtml = `<div class="agt-pop-note">${escHtml(budget.incremental ? s.t[T_PACE_SWITCH_WAITING_NOTE] : s.t[T_PACE_LOW_THRESHOLD_NOTE])}</div>`;
    }
  }

  const gridHtml = renderPopGrid(cells);
  const hitMarkHtml = pacing
    ? `<span class="agt-quota-pace-hit" style="left:${leftStr}" tabindex="0" aria-label="${escHtml(aria)}">` +
      `<span class="agt-quota-pace-mark" data-pace="${pacing.status}"></span>` +
      `</span>`
    : '';

  return (
    hitMarkHtml +
    `<span class="agt-quota-pace-arrow" style="left:${leftStr}" aria-hidden="true"></span>` +
    `<div class="agt-quota-pace-pop agt-pop" style="--agt-pace-x:${leftStr}" role="tooltip">` +
    headHtml +
    gridHtml +
    noteHtml +
    `</div>`
  );
}

function renderFluidMeter(
  title: string,
  bucket: QuotaBucket,
  nowMs: number,
  budget: QuotaBudgetEstimate | null,
  hasQuotaUsage: boolean,
  currency: CurrencyConfig,
  locale: UiLocale,
  s: ToolbarStrings,
  rollKey?: string
): string {
  const level = classifyQuotaLevel(bucket.pct, bucket.disabled);
  const clampedPct = Math.max(0, Math.min(100, bucket.remainingFraction * 100));
  const pctLabel = formatQuotaPct(bucket.remainingFraction);
  const meta = formatBucketMeta(bucket, nowMs, locale, s);
  const pacing = computeQuotaPacing(bucket, nowMs);
  const paceHtml = renderQuotaPaceOverlay(bucket, pacing, budget, nowMs, meta, currency, locale, s);
  const budgetLineHtml = renderQuotaBudgetLine(
    bucket,
    budget,
    hasQuotaUsage,
    currency,
    s,
    rollKey
  );
  const titleAttr = bucket.disabled
    ? ` title="${escHtml(bucket.disabledReason || s.t[T_QUOTA_DISABLED_FALLBACK_TITLE])}"`
    : '';
  const rollAttrs = rollKey
    ? ` data-agt-roll-key="${escHtml(rollKey)}" data-agt-roll-val="${clampedPct.toFixed(2)}"`
    : '';
  const isImminent =
    !bucket.disabled &&
    bucket.remainingFraction < 0.995 &&
    bucket.resetMs !== null &&
    bucket.resetMs - nowMs <= 30 * 60_000;
  const metaImminentAttr = isImminent ? ' data-imminent="true"' : '';

  return (
    `<div class="agt-quota-meter" data-level="${level}"${bucket.disabled ? ' data-disabled="true"' : ''}${titleAttr}>` +
    `<div class="agt-quota-meter-head">` +
    `<span class="agt-quota-meter-lbl">${escHtml(title)}</span>` +
    `<b class="agt-quota-meter-pct"${rollAttrs}>${pctLabel}</b>` +
    `<span class="agt-quota-meter-meta"${metaImminentAttr}>${escHtml(meta)}</span>` +
    `</div>` +
    `<div class="agt-quota-bar">` +
    `<div class="agt-toolbar-track">` +
    `<div class="agt-quota-fill" style="width:${clampedPct.toFixed(1)}%"></div>` +
    `</div>` +
    paceHtml +
    `</div>` +
    budgetLineHtml +
    `</div>`
  );
}

function isMatchingModelName(candidate: string, activeKey: string): boolean {
  if (!activeKey) return false;
  const key = normalizeCanonicalModelName(candidate).toLowerCase();
  return Boolean(key) && (key === activeKey || key.startsWith(activeKey) || activeKey.startsWith(key));
}

function renderModelFooter(models: string[], s: ToolbarStrings, activeModelLabel = ''): string {
  if (!models.length) {
    return `<div class="agt-quota-models agt-quota-models-empty"></div>`;
  }
  const visible = models.slice(0, MAX_VISIBLE_MODEL_CHIPS);
  const overflow = models.length - visible.length;
  const chips = visible
    .map((m) => `<span class="agt-quota-model-tag" title="${escHtml(m)}">${escHtml(m)}</span>`)
    .join('');
  if (overflow <= 0) {
    return `<div class="agt-quota-models">${chips}</div>`;
  }

  const activeKey = activeModelLabel ? normalizeCanonicalModelName(activeModelLabel).toLowerCase() : '';
  const listItems = models
    .map((m) => {
      const matched = isMatchingModelName(m, activeKey);
      return (
        `<div class="agt-quota-models-pop-item"${matched ? ' data-active="true"' : ''}>` +
        `<span class="agt-quota-models-pop-main">` +
        `<span class="agt-quota-models-dot" aria-hidden="true"></span>` +
        `<span class="agt-quota-models-name">${escHtml(m)}</span>` +
        `</span>` +
        (matched ? `<span class="agt-pop-pill" data-tone="primary">${escHtml(s.t[T_CURRENT_BADGE])}</span>` : '') +
        `</div>`
      );
    })
    .join('');
  const extra =
    `<span class="agt-quota-model-more-wrap">` +
    `<span class="agt-quota-model-tag agt-quota-model-more" tabindex="0" aria-label="${escHtml(fmt(s.t[T_SHARED_MODELS_ARIA], models.length, models.join(s.t[T_ENUM_SEP])))}">+${overflow}</span>` +
    `<span class="agt-quota-models-arrow" aria-hidden="true"></span>` +
    `<div class="agt-quota-models-pop agt-pop" role="tooltip">` +
    renderPopTop(escHtml(s.t[T_SHARED_MODELS_KICKER]), fmt(s.t[T_SHARED_MODELS_COUNT], models.length)) +
    `<div class="agt-quota-models-pop-list">${listItems}</div>` +
    `</div>` +
    `</span>`;
  return `<div class="agt-quota-models">${chips}${extra}</div>`;
}

function renderContextSection(
  context: ContextSnapshot,
  hasQuotaBelow: boolean,
  lastFetchAt: number,
  nowMs: number,
  syncStatus: SyncStatusKind,
  inlineActions: readonly ResolvedQuickAction[],
  actionUiStates: ReadonlyMap<string, ActionUiState>,
  locale: UiLocale,
  s: ToolbarStrings,
  telemetry?: ConversationTelemetrySnapshot | null
): string {
  const inlineActionsHtml = inlineActions
    .map((item) => renderQuickActionButton(item, actionUiStates.get(item.def.id), 'inline', locale))
    .join('');

  const compactionCount = context.compactionCount ?? (context.compacted ? 1 : 0);
  const statusChips: string[] = [];
  if (compactionCount > 0) {
    statusChips.push(
      `<span class="agt-ctx-chip" data-kind="compacted" data-agt-roll-key="tb:ctx-compactions" data-agt-roll-val="${compactionCount}" title="${escHtml(fmt(s.t[T_CTX_COMPACTED_TITLE], compactionCount))}">${escHtml(fmt(s.t[T_CTX_COMPACTED_CHIP], compactionCount))}</span>`
    );
  }
  if (inlineActions.length === 0) {
    if (context.level === 'low') {
      statusChips.push(`<span class="agt-ctx-chip" data-kind="low">${escHtml(s.t[T_CTX_SUGGEST_COMPACT])}</span>`);
    } else if (context.level === 'warn' && compactionCount === 0) {
      statusChips.push(`<span class="agt-ctx-chip" data-kind="warn">${escHtml(s.t[T_CTX_WARN_HIGH])}</span>`);
    }
  }
  const statusChip = statusChips.join('');

  const exactWidth =
    context.usedTokens > 0
      ? Math.max(2, Math.min(100, (context.usedTokens / context.maxTokens) * 100))
      : 0;
  const pctLabel = formatContextPct(context.pctExact ?? context.pct);

  const stackSegs =
    context.categories.length > 0
      ? context.categories
          .map((cat) => {
            const catPct = ((cat.tokens / context.maxTokens) * 100).toFixed(1);
            const detail = cat.items
              .map((it) => `${it.label} ${formatTokenCount(it.tokens)}`)
              .join(s.t[T_LIST_SEP]);
            const tip = detail
              ? fmt(s.t[T_CTX_CAT_SEG_TITLE_DETAIL], cat.label, formatTokenCount(cat.tokens), catPct, detail)
              : fmt(s.t[T_CTX_CAT_SEG_TITLE], cat.label, formatTokenCount(cat.tokens), catPct);
            return `<span class="agt-ctx-seg" data-cat="${cat.key}" style="flex-grow:${cat.tokens}" title="${escHtml(tip)}"></span>`;
          })
          .join('')
      : `<span class="agt-ctx-seg" data-cat="chat" style="flex-grow:1"></span>`;

  const narrowMeta = `${formatTokenCount(context.usedTokens)} / ${formatTokenCount(context.maxTokens)}`;
  const legendItems = context.categories
    .map((cat) => {
      const catPct = ((cat.tokens / context.maxTokens) * 100).toFixed(1);
      const detail = cat.items
        .map((it) => `${it.label} ${formatTokenCount(it.tokens)}`)
        .join(s.t[T_LIST_SEP]);
      const tip = fmt(s.t[T_CTX_CAT_LEGEND_TITLE], detail || cat.label, catPct);
      const breakdownHtml =
        cat.items.length > 0
          ? `<div class="agt-ctx-cat-items">` +
            cat.items
              .map((it) => {
                const share = cat.tokens > 0 ? Math.max(0, Math.min(100, Math.round((it.tokens / cat.tokens) * 100))) : 0;
                return (
                  `<div class="agt-ctx-cat-it">` +
                  `<div class="agt-ctx-cat-it-row">` +
                  `<span class="agt-ctx-cat-it-lbl">${escHtml(it.label)}</span>` +
                  `<span class="agt-ctx-cat-it-val">${escHtml(formatTokenCount(it.tokens))}<span class="agt-pop-cv-muted"> (${share}%)</span></span>` +
                  `</div>` +
                  `<div class="agt-pop-bar"><div class="agt-pop-bar-fill" data-cat="${cat.key}" style="width:${share}%"></div></div>` +
                  `</div>`
                );
              })
              .join('') +
            `</div>`
          : '';
      const catPopHtml =
        `<div class="agt-ctx-cat-pop agt-pop" role="tooltip">` +
        `<span class="agt-ctx-cat-arrow" aria-hidden="true"></span>` +
        renderPopTop(
          `<span class="agt-ctx-leg-dot" data-cat="${cat.key}"></span>${escHtml(cat.label)}`,
          fmt(s.t[T_CTX_CAT_PCT_PILL], catPct)
        ) +
        renderPopHero(formatTokenCount(cat.tokens), 'tokens') +
        breakdownHtml +
        `</div>`;
      return (
        `<span class="agt-ctx-leg-item" data-cat-row="${cat.key}" tabindex="0" aria-label="${escHtml(tip)}">` +
        `<span class="agt-ctx-leg-dot" data-cat="${cat.key}"></span>` +
        `<span class="agt-ctx-leg-lbl">${escHtml(cat.label)}</span>` +
        `<b class="agt-ctx-leg-val" data-agt-roll-key="tb:cat:${cat.key}" data-agt-roll-val="${cat.tokens}">${escHtml(formatTokenCount(cat.tokens))}</b>` +
        `<span class="agt-ctx-leg-pct" data-agt-roll-key="tb:cat-pct:${cat.key}" data-agt-roll-val="${catPct}">${catPct}%</span>` +
        catPopHtml +
        `</span>`
      );
    })
    .join('');

  const perfInlineHtml = renderContextPerfInline(
    context.perf ?? null,
    context.latestInputCache,
    s
  );
  const legendTailHtml =
    `<span class="agt-ctx-legend-tail${perfInlineHtml ? ' has-perf' : ''}">` +
    perfInlineHtml +
    `<span class="agt-ctx-meta-narrow" data-agt-roll-key="tb:ctx-meta-narrow">${escHtml(narrowMeta)}</span>` +
    `</span>`;

  const legendHtml =
    `<div class="agt-ctx-legend">` +
    legendItems +
    legendTailHtml +
    `</div>`;

  const summaryMeta = `${narrowMeta}${METRIC_GAP}${fmt(s.t[T_CTX_REMAINING], formatTokenCount(context.remainingTokens))}`;
  const syncHtml = hasQuotaBelow ? renderSyncControls(lastFetchAt, nowMs, syncStatus, locale, s) : '';
  const actionsWrapHtml = inlineActionsHtml
    ? `<div class="agt-ctx-actions">${inlineActionsHtml}</div>`
    : '';
  const rightSepHtml =
    actionsWrapHtml && syncHtml
      ? `<span class="agt-ctx-right-sep" aria-hidden="true"></span>`
      : '';
  const rightHtml =
    actionsWrapHtml || syncHtml
      ? `<div class="agt-ctx-right">${actionsWrapHtml}${rightSepHtml}${syncHtml}</div>`
      : '';

  const pendingCompactionNoteHtml = context.compactedSinceLastCall
    ? `<div class="agt-ctx-pending-note"><span class="agt-ctx-pending-dot" aria-hidden="true"></span><span>${escHtml(s.t[T_CTX_COMPACTED_PENDING_NOTE])}</span></div>`
    : '';

  let sparkHtml = '';
  if (telemetry?.speedHistory && telemetry.speedHistory.length >= 2) {
    const avgVal = telemetry.avgTps !== null ? formatTps(telemetry.avgTps) : '--';
    const peakVal =
      telemetry.peakTps !== null && telemetry.peakTps !== undefined
        ? formatTps(telemetry.peakTps)
        : '--';
    const ttftVal = telemetry.avgTtftSec !== null ? formatDurationSec(telemetry.avgTtftSec) : null;
    sparkHtml = buildSpeedSparklineHtml(telemetry.speedHistory, {
      compact: true,
      title: s.t[T_SPARK_TITLE],
      summaryMeta: ttftVal ? fmt(s.t[T_SPARK_SUMMARY_TTFT], avgVal, peakVal, ttftVal) : fmt(s.t[T_SPARK_SUMMARY], avgVal, peakVal),
      className: 'agt-toolbar-spark',
      gradSuffix: 'tb-speed',
      rollKeyPrefix: 'tb:spark',
    });
  }

  return (
    `<div class="agt-ctx${hasQuotaBelow ? ' has-divider' : ''}">` +
    `<div class="agt-ctx-head">` +
    `<div class="agt-ctx-left">` +
    `<span class="agt-toolbar-title">${escHtml(s.t[T_CTX_TITLE])}</span>` +
    `<b class="agt-ctx-pct" data-level="${context.level}" data-agt-roll-key="tb:ctx-pct" data-agt-roll-val="${(context.pctExact ?? context.pct).toFixed(2)}">${pctLabel}</b>` +
    statusChip +
    `<span class="agt-ctx-meta" data-agt-roll-key="tb:ctx-meta">${escHtml(summaryMeta)}</span>` +
    `</div>` +
    rightHtml +
    `</div>` +
    `<div class="agt-toolbar-track">` +
    `<div class="agt-ctx-stack" style="width:${exactWidth.toFixed(1)}%">${stackSegs}</div>` +
    `</div>` +
    legendHtml +
    sparkHtml +
    pendingCompactionNoteHtml +
    `</div>`
  );
}

function renderCompactPoolRow(group: QuotaGroup, nowMs: number, s: ToolbarStrings): string {
  const poolLvl = getPoolLevel(group);
  const titleHint =
    group.models.length > 0
      ? ` title="${escHtml(fmt(s.t[T_SHARED_MODELS_TITLE], group.models.join(s.t[T_ENUM_SEP])))}"`
      : '';

  const numParts: string[] = [];
  const barParts: string[] = [];
  const specs: Array<[QuotaBucket | null, string, string]> = [
    [group.weekly, s.t[T_WINDOW7D_SHORT], '7d'],
    [group.fiveHour, s.t[T_WINDOW5H_SHORT], '5h'],
  ];
  for (const [b, lbl, winKey] of specs) {
    if (!b) continue;
    const lvl = classifyQuotaLevel(b.pct, b.disabled);
    const pct = Math.max(0, Math.min(100, b.remainingFraction * 100));
    const dis = b.disabled ? ' data-disabled="true"' : '';
    numParts.push(
      `<span class="agt-quota-pstat" data-level="${lvl}"${dis}>` +
        `<span>${escHtml(lbl)}</span><b data-agt-roll-key="${escHtml(`tb:quota:${group.shortLabel}:${winKey}`)}" data-agt-roll-val="${pct.toFixed(2)}">${formatQuotaPct(b.remainingFraction)}</b>` +
        `</span>`
    );
    barParts.push(
      `<div class="agt-quota-mini-track" data-level="${lvl}"${dis}>` +
        `<div class="agt-quota-mini-fill" style="width:${pct.toFixed(1)}%"></div>` +
        `</div>`
    );
  }

  const tight = getTightestBucket(group);
  const cd = tight ? formatQuotaCountdown(tight.resetMs, tight.remainingFraction, nowMs) : '—';
  const cdHtml = cd !== '—' ? `<span class="agt-quota-pcd">${escHtml(cd)}</span>` : '';

  return (
    `<div class="agt-quota-pool-row"${titleHint}>` +
    `<div class="agt-quota-pool-top">` +
    `<span class="agt-quota-pool-name">` +
    `<span class="agt-quota-dot agt-quota-dot-sm" data-level="${poolLvl}"></span>` +
    `<span class="agt-quota-pool-label">${escHtml(group.shortLabel)}</span>` +
    `</span>` +
    `<span class="agt-quota-pool-nums">${numParts.join('')}${cdHtml}</span>` +
    `</div>` +
    `<div class="agt-quota-mini-bars" data-count="${barParts.length}">${barParts.join('')}</div>` +
    `</div>`
  );
}

function resolveBucketBudget(
  group: QuotaGroup,
  bucket: QuotaBucket | null,
  quotaUsage: QuotaUsageSnapshot | null | undefined
): QuotaBudgetEstimate | null {
  if (!bucket || !quotaUsage) return null;
  const key = buildQuotaBucketKey(group, bucket.window);
  return computeQuotaBudgetEstimate(bucket, quotaUsage.buckets[key] ?? null);
}

function renderAccountShortcutRow(s: ToolbarStrings): string {
  return (
    `<div class="agt-quota-account-row">` +
    `<button type="button" class="agt-quota-account-btn" data-agt-toolbar-cmd="open-account" title="${escHtml(s.t[T_ACCOUNT_BTN_TITLE])}">` +
    `<span>${escHtml(s.t[T_ACCOUNT_BTN_LABEL])}</span>` +
    `<svg class="agt-quota-account-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
    `<path d="M6.25 4.25 10 8l-3.75 3.75" />` +
    `</svg>` +
    `</button>` +
    `</div>`
  );
}

function renderQuotaSection(
  groups: QuotaGroup[],
  activeIdx: number,
  modelLabel: string,
  config: ThemeConfig,
  showSyncControls: boolean,
  lastFetchAt: number,
  nowMs: number,
  syncStatus: SyncStatusKind,
  locale: UiLocale,
  s: ToolbarStrings,
  quotaUsage?: QuotaUsageSnapshot | null
): string {
  const active = groups[activeIdx];
  const activeLvl = getPoolLevel(active);
  const others = config.toolbar.showOtherPools ? groups.filter((_, i) => i !== activeIdx) : [];
  const hasQuotaUsage = Boolean(quotaUsage);

  const renderGroupMeters = (group: QuotaGroup): string =>
    (group.weekly
      ? renderFluidMeter(
          s.t[T_WINDOW7D],
          group.weekly,
          nowMs,
          resolveBucketBudget(group, group.weekly, quotaUsage),
          hasQuotaUsage,
          config.currency,
          locale,
          s,
          `tb:quota:${group.shortLabel}:7d`
        )
      : '') +
    (group.fiveHour
      ? renderFluidMeter(
          s.t[T_WINDOW5H],
          group.fiveHour,
          nowMs,
          resolveBucketBudget(group, group.fiveHour, quotaUsage),
          hasQuotaUsage,
          config.currency,
          locale,
          s,
          `tb:quota:${group.shortLabel}:5h`
        )
      : '');

  const activeMeters = renderGroupMeters(active);

  if (others.length === 0) {
    return (
      `<div class="agt-quota-single" data-active="true">` +
      `<div class="agt-quota-col-head">` +
      `<div class="agt-quota-head-left">` +
      `<span class="agt-quota-dot" data-level="${activeLvl}"></span>` +
      `<span class="agt-toolbar-title">${escHtml(active.shortLabel)}</span>` +
      `<span class="agt-quota-badge">${escHtml(s.t[T_CURRENT_BADGE])}</span>` +
      (modelLabel ? `<span class="agt-quota-model" title="${escHtml(modelLabel)}">${escHtml(modelLabel)}</span>` : '') +
      `</div>` +
      (showSyncControls ? renderSyncControls(lastFetchAt, nowMs, syncStatus, locale, s) : '') +
      `</div>` +
      `<div class="agt-quota-col-body">` +
      `<div class="agt-quota-meters agt-quota-meters-pair">${activeMeters}</div>` +
      renderModelFooter(active.models, s, modelLabel) +
      `</div>` +
      `</div>` +
      renderAccountShortcutRow(s)
    );
  }

  const renderPoolCol = (group: QuotaGroup, side: 'left' | 'right', isActive: boolean): string => {
    const lvl = isActive ? activeLvl : getPoolLevel(group);
    const meters = isActive ? activeMeters : renderGroupMeters(group);
    const headRight =
      isActive && modelLabel
        ? `<span class="agt-quota-model" title="${escHtml(modelLabel)}">${escHtml(modelLabel)}</span>`
        : side === 'right' && showSyncControls
          ? renderSyncControls(lastFetchAt, nowMs, syncStatus, locale, s)
          : '';
    return (
      `<div class="agt-quota-col agt-quota-col-${side}" data-active="${isActive ? 'true' : 'false'}">` +
      `<div class="agt-quota-col-head">` +
      `<div class="agt-quota-head-left">` +
      `<span class="agt-quota-dot" data-level="${lvl}"></span>` +
      `<span class="agt-toolbar-title">${escHtml(group.shortLabel)}</span>` +
      (isActive ? `<span class="agt-quota-badge">${escHtml(s.t[T_CURRENT_BADGE])}</span>` : '') +
      `</div>` +
      headRight +
      `</div>` +
      `<div class="agt-quota-col-body">` +
      `<div class="agt-quota-meters">${meters}</div>` +
      renderModelFooter(group.models, s, isActive ? modelLabel : '') +
      `</div>` +
      `</div>`
    );
  };

  if (others.length === 1) {
    // Keep host pool order fixed so columns never swap when switching models; only the badge moves.
    const [first, second] = activeIdx < groups.indexOf(others[0]) ? [active, others[0]] : [others[0], active];
    return (
      `<div class="agt-quota-grid">` +
      renderPoolCol(first, 'left', first === active) +
      renderPoolCol(second, 'right', second === active) +
      `</div>` +
      renderAccountShortcutRow(s)
    );
  }

  const rightCol =
    `<div class="agt-quota-col agt-quota-col-right" data-active="false">` +
    `<div class="agt-quota-col-head">` +
    `<div class="agt-quota-head-left">` +
    `<span class="agt-toolbar-title">${escHtml(s.t[T_OTHER_POOLS_TITLE])}</span>` +
    `<span class="agt-quota-count">${escHtml(fmt(s.t[T_OTHER_POOLS_COUNT], others.length))}</span>` +
    `</div>` +
    (showSyncControls ? renderSyncControls(lastFetchAt, nowMs, syncStatus, locale, s) : '') +
    `</div>` +
    `<div class="agt-quota-col-body">` +
    `<div class="agt-quota-pool-stack">${others.map((g) => renderCompactPoolRow(g, nowMs, s)).join('')}</div>` +
    `</div>` +
    `</div>`;

  return `<div class="agt-quota-grid">${renderPoolCol(active, 'left', true)}${rightCol}</div>${renderAccountShortcutRow(s)}`;
}

const MAX_TOOLBAR_UPDATE_NOTES = 5;

export interface ToolbarUpdateProgressView {
  tone: 'idle' | 'running' | 'done' | 'error';
  pulse: boolean;
  titleText: string;
  metaText: string;
  barPct: number | null;
  showBar: boolean;
}

export function resolveToolbarUpdateProgressView(
  updateStatus: UpdateStatusSnapshot,
  updateUi: ToolbarUpdateUiState | undefined,
  locale: UiLocale,
  s: ToolbarStrings
): ToolbarUpdateProgressView {
  const latest = updateStatus.latestVersion;
  const current = updateStatus.currentVersion;
  const prog = updateUi?.progress ?? null;
  const applying = updateUi?.phase === 'applying';
  const hasError = updateUi?.phase === 'error' && Boolean(updateUi.error);

  const mk = (
    tone: ToolbarUpdateProgressView['tone'],
    titleText: string,
    barPct: number | null = null,
    metaText = '',
    showBar = true
  ): ToolbarUpdateProgressView => ({
    tone,
    pulse: tone === 'running',
    titleText,
    metaText,
    barPct,
    showBar,
  });

  if (hasError) {
    return mk('error', updateUi?.error || s.t[T_UPDATE_FAILED], prog?.barPct ?? 40, '', Boolean(prog));
  }

  if (prog && (applying || prog.stage === 'done')) {
    const targetVer = prog.targetVersion || latest;
    if (prog.stage === 'manifest') return mk('running', s.t[T_UPDATE_STAGE_MANIFEST]);
    if (prog.stage === 'downloading') {
      const metaText =
        prog.totalBytes && prog.totalBytes > 0
          ? `${formatUpdateBytes(prog.receivedBytes)} / ${formatUpdateBytes(prog.totalBytes)}`
          : prog.receivedBytes > 0
            ? formatUpdateBytes(prog.receivedBytes)
            : '';
      return mk('running', s.updateStageDownload(targetVer, prog.downloadPct), prog.barPct, metaText);
    }
    if (prog.stage === 'verifying') return mk('running', s.t[T_UPDATE_STAGE_VERIFY], prog.barPct ?? 88, 'SHA-256');
    if (prog.stage === 'deploying') {
      const pct = prog.barPct ?? 96;
      return mk('running', s.t[T_UPDATE_STAGE_DEPLOY], pct, `${pct}%`);
    }
    if (prog.stage === 'done') {
      return updateUi?.reloadTimedOut
        ? mk('error', s.updateStageReloadTimeout(targetVer), 100, s.t[T_UPDATE_RELOAD_TIMEOUT_META])
        : mk('done', s.updateStageDone(targetVer), 100, '100%');
    }
  }

  if (applying) return mk('running', s.t[T_UPDATE_STAGE_MANIFEST]);
  if (prog?.stage === 'error') {
    return mk('error', formatUpdateErrorMessage(prog.error, locale, 'apply'), prog.barPct ?? 40);
  }
  return mk(
    'idle',
    latest ? fmt(s.t[T_UPDATE_AVAILABLE_VER], latest) : s.t[T_UPDATE_AVAILABLE],
    null,
    current ? fmt(s.t[T_UPDATE_CURRENT_VER], current) : '',
    false
  );
}

function renderUpdateBanner(
  updateStatus: UpdateStatusSnapshot | null | undefined,
  updateUi: ToolbarUpdateUiState | undefined,
  rpcAvailable: boolean,
  locale: UiLocale,
  s: ToolbarStrings
): string {
  const prog = updateUi?.progress ?? null;
  const activeProg =
    prog !== null &&
    (prog.stage === 'manifest' ||
      prog.stage === 'downloading' ||
      prog.stage === 'verifying' ||
      prog.stage === 'deploying' ||
      prog.stage === 'done');
  if (!updateStatus || (!shouldShowToolbarUpdateNotice(updateStatus) && !activeProg)) return '';

  const applying = updateUi?.phase === 'applying';
  const view = resolveToolbarUpdateProgressView(updateStatus, updateUi, locale, s);
  const isDone = prog?.stage === 'done' && !updateUi?.reloadTimedOut;
  const isReloadTimedOut = prog?.stage === 'done' && Boolean(updateUi?.reloadTimedOut);
  const hasError = view.tone === 'error' && !isReloadTimedOut;
  const curMeta = view.metaText
    ? `<span class="agt-update-cur">${escHtml(view.metaText)}</span>`
    : '';
  const disabledAttr = applying || !rpcAvailable ? ' disabled' : '';

  const pendingReleases =
    !hasError && !isDone && !isReloadTimedOut ? (updateStatus.releaseNotes ?? []) : [];
  const totalNotesCount = countChangelogItems(pendingReleases);
  const hasNotes = totalNotesCount > 0;
  const notesOpen = hasNotes && Boolean(updateUi?.notesOpen);
  const visibleItems = notesOpen
    ? flattenChangelogItems(pendingReleases, MAX_TOOLBAR_UPDATE_NOTES)
    : [];
  const multiVersion = pendingReleases.length > 1;
  const remainingCount = Math.max(0, totalNotesCount - visibleItems.length);

  const notesBtnHtml = hasNotes
    ? `<button type="button" class="agt-update-btn" data-agt-toolbar-cmd="update-notes" aria-expanded="${
        notesOpen ? 'true' : 'false'
      }">${escHtml(notesOpen ? s.t[T_UPDATE_NOTES_HIDE] : s.t[T_UPDATE_NOTES_SHOW])}</button>`
    : '';

  const notesBodyHtml = notesOpen
    ? `<div class="agt-update-notes">` +
      `<ul class="agt-update-notes-list">` +
      visibleItems
        .map(
          (item) =>
            `<li class="agt-update-notes-item">` +
            `<span class="agt-update-notes-cat" data-cat="${item.category}">${escHtml(
              getChangelogCategoryLabel(item.category, locale)
            )}</span>` +
            `<span class="agt-update-notes-text">${
              multiVersion
                ? `<span class="agt-update-notes-ver">v${escHtml(item.version)}</span> `
                : ''
            }${formatInlineCodeHtml(item.text)}</span>` +
            `</li>`
        )
        .join('') +
      `</ul>` +
      (remainingCount > 0
        ? `<div class="agt-update-notes-more">${escHtml(fmt(s.t[T_UPDATE_NOTES_MORE], remainingCount))}</div>`
        : '') +
      `</div>`
    : '';

  const progressTrackHtml = view.showBar
    ? `<div class="agt-update-progress-track" data-agt-toolbar-update-progress="true" data-tone="${view.tone}" role="progressbar" aria-valuemin="0" aria-valuemax="100"${
        view.barPct !== null ? ` aria-valuenow="${Math.round(view.barPct)}"` : ''
      }>` +
      `<div class="agt-update-progress-fill" data-indeterminate="${view.barPct === null ? 'true' : 'false'}"${
        view.barPct !== null
          ? ` style="width:${Math.max(0, Math.min(100, view.barPct))}%"`
          : ''
      }></div>` +
      `</div>`
    : '';

  const primaryLabel = applying ? s.t[T_UPDATE_APPLYING] : hasError ? s.t[T_UPDATE_RETRY] : s.t[T_UPDATE_APPLY];
  const barToneAttr =
    view.tone === 'error'
      ? ' data-tone="error"'
      : view.tone === 'done'
        ? ' data-tone="done"'
        : '';

  const actionsHtml = isDone
    ? ''
    : isReloadTimedOut
      ? `<div class="agt-update-actions">` +
        `<button type="button" class="agt-update-btn" data-agt-toolbar-cmd="update-clear-done">${escHtml(
          s.t[T_UPDATE_DISMISS_DONE]
        )}</button>` +
        `</div>`
      : `<div class="agt-update-actions">` +
        notesBtnHtml +
        `<button type="button" class="agt-update-btn" data-agt-toolbar-cmd="update-dismiss"${disabledAttr}>${escHtml(s.t[T_UPDATE_DISMISS])}</button>` +
        `<button type="button" class="agt-update-btn" data-variant="primary" data-agt-toolbar-cmd="update-apply"${disabledAttr}>${escHtml(
          primaryLabel
        )}</button>` +
        `</div>`;

  return (
    `<div class="agt-update-wrap">` +
    `<div class="agt-update-bar"${barToneAttr}>` +
    `<div class="agt-update-info">` +
    `<span class="agt-update-dot" data-pulse="${view.pulse ? 'true' : 'false'}" aria-hidden="true"></span>` +
    `<span class="agt-update-text" title="${escHtml(view.titleText)}">${escHtml(view.titleText)}</span>` +
    curMeta +
    `</div>` +
    actionsHtml +
    `</div>` +
    progressTrackHtml +
    notesBodyHtml +
    `</div>`
  );
}

export function renderCardHtml(
  groups: QuotaGroup[] | null,
  activeIdx: number,
  modelLabel: string,
  context: ContextSnapshot | null,
  config: ThemeConfig,
  lastFetchAt: number,
  nowMs: number,
  syncStatus: SyncStatusKind,
  inlineActions: readonly ResolvedQuickAction[],
  footerActions: readonly ResolvedQuickAction[],
  actionUiStates: ReadonlyMap<string, ActionUiState>,
  updateStatus?: UpdateStatusSnapshot | null,
  updateUi?: ToolbarUpdateUiState,
  rpcAvailable = true,
  quotaUsage?: QuotaUsageSnapshot | null,
  telemetry?: ConversationTelemetrySnapshot | null
): string {
  const locale = resolveUiLocale(config);
  const s = getToolbarStrings(locale);
  const hasQuota = Boolean(groups && groups.length > 0 && groups[activeIdx]);
  const ctxHtml = context
    ? renderContextSection(
        context,
        hasQuota,
        lastFetchAt,
        nowMs,
        syncStatus,
        inlineActions,
        actionUiStates,
        locale,
        s,
        telemetry
      )
    : '';
  const quotaHtml = hasQuota
    ? renderQuotaSection(
        groups!,
        activeIdx,
        modelLabel,
        config,
        !context,
        lastFetchAt,
        nowMs,
        syncStatus,
        locale,
        s,
        quotaUsage
      )
    : '';
  const footerHtml =
    footerActions.length > 0
      ? `<div class="agt-act-bar">` +
        footerActions
          .map((item) => renderQuickActionButton(item, actionUiStates.get(item.def.id), 'footer', locale))
          .join('') +
        `</div>`
      : '';
  const updateHtml = renderUpdateBanner(updateStatus, updateUi, rpcAvailable, locale, s);
  return ctxHtml + quotaHtml + footerHtml + updateHtml;
}
