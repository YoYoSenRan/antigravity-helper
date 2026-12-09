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
  cacheShort: string;
  perfLatest: string;
  perfAvg: string;
  perfSessionAvg: string;
  perfTtft: string;
  perfRateSamples: string;
  perfSessionRateSamples: string;
  perfCacheHit: string;
  perfCacheRatio: string;
  perfAdded: string;
  perfWrite: string;
  perfCacheRequests: string;
  perfSessionCacheRequests: string;
  ariaContext: string;
  ariaCache: string;
  ariaSpeed: string;
  ariaQuota: string;
  ariaUpdate: string;
  listSep: string;
  sectionSep: string;
  enumSep: string;
  syncLoading: string;
  syncError: string;
  syncCooldown: string;
  syncNever: string;
  syncJustNow: string;
  syncAt: string;
  refreshingTitle: string;
  refreshTitle: string;
  cardAriaLabel: string;
  actRunningCompact: string;
  actRunningDefault: string;
  actRunningCompactTitle: string;
  actRunningDefaultTitle: string;
  actErrorCompact: string;
  actErrorDefault: string;
  actErrorFallbackTitle: string;
  actConfirmFallback: string;
  actConfirmTitle: string;
  quotaDisabledMeta: string;
  quotaFullMeta: string;
  quotaResetIn: string;
  quotaDisabledFallbackTitle: string;
  budgetNoUsage: string;
  budgetNoLocal: string;
  budgetUsedLabel: string;
  budgetFullLabel: string;
  budgetLowThresholdShort: string;
  paceWindowSpent: string;
  paceReqCount: string;
  paceLowThresholdNote: string;
  paceHeadline: string;
  paceUnderMin: string;
  paceIdleKicker: string;
  paceIdlePill: string;
  paceIdleHero: string;
  paceEarlyKicker: string;
  paceLastsKicker: string;
  paceEarlyPill: string;
  paceNearResetPill: string;
  paceMarginPill: string;
  paceResetRemPill: string;
  paceTightRemPill: string;
  paceInDur: string;
  paceCap5h: string;
  paceCap7d: string;
  paceCapMeta: string;
  paceSubEarly: string;
  paceSubTight: string;
  paceSubOk: string;
  paceSubIdle: string;
  paceBurnLabel: string;
  paceRemFullLabel: string;
  paceRemTok: string;
  paceTimeQuotaLabel: string;
  pacePerDay: string;
  pacePerHour: string;
  sharedModelsAria: string;
  sharedModelsKicker: string;
  sharedModelsCount: string;
  sharedModelsTitle: string;
  cachePopSessionTitle: string;
  cachePopRecentTitle: string;
  cachePopHigh: string;
  cachePopLow: string;
  cachePopNormal: string;
  cachePopReused: string;
  cachePopAddedLabel: string;
  cachePopWriteLabel: string;
  cachePopWriteSub: string;
  cachePopLatestReqLabel: string;
  cachePopFreshSub: string;
  cachePopNoteWarn: string;
  speedPopTitle: string;
  speedPopFaster: string;
  speedPopSlower: string;
  speedPopNearAvg: string;
  speedPopLatestMeta: string;
  speedPopSampleSub: string;
  speedPopNoteShort: string;
  speedPopSessionAvgLabel: string;
  speedPopRecentAvgLabel: string;
  speedPopTtftLabel: string;
  ctxCatPctPill: string;
  sparkTitle: string;
  sparkSummary: string;
  sparkSummaryTtft: string;
  ctxTitle: string;
  ctxCompactedChip: string;
  ctxCompactedTitle: string;
  ctxCompactedPendingNote: string;
  ctxSuggestCompact: string;
  ctxWarnHigh: string;
  ctxCatSegTitle: string;
  ctxCatSegTitleDetail: string;
  ctxCatLegendTitle: string;
  ctxRemaining: string;
  window5h: string;
  window7d: string;
  window5hShort: string;
  window7dShort: string;
  currentBadge: string;
  otherPoolsTitle: string;
  otherPoolsCount: string;
  accountBtnTitle: string;
  accountBtnLabel: string;
  updateFailed: string;
  updateAvailableVer: string;
  updateAvailable: string;
  updateCurrentVer: string;
  updateDismiss: string;
  updateApplying: string;
  updateApply: string;
  updateRetry: string;
  updateStageManifest: string;
  updateStageDownload: (ver: string | null, pct: number | null) => string;
  updateStageVerify: string;
  updateStageDeploy: string;
  updateStageDone: (ver: string | null) => string;
  updateStageReloadTimeout: (ver: string | null) => string;
  updateReloadTimeoutMeta: string;
  updateDismissDone: string;
  updateNotesShow: string;
  updateNotesHide: string;
  updateNotesMore: string;
}

const EN_STRINGS: ToolbarStrings = {
  cacheShort: 'Cache',
  perfLatest: 'Latest {0} tok/s',
  perfAvg: 'Recent avg {0} tok/s',
  perfSessionAvg: 'Session avg {0} tok/s',
  perfTtft: 'TTFT {0}',
  perfRateSamples: 'Last {0} outputs',
  perfSessionRateSamples: '{0} outputs',
  perfCacheHit: 'Cache hit {0}',
  perfCacheRatio: 'Hit {0} / Input {1}',
  perfAdded: 'New {0}',
  perfWrite: 'Write {0}',
  perfCacheRequests: 'Last {0} reqs',
  perfSessionCacheRequests: '{0} reqs',
  ariaContext: 'Context {0} ({1} / {2})',
  ariaCache: 'Cache {0}',
  ariaSpeed: 'Speed {0} tok/s',
  ariaQuota: '{0} quota {1}',
  ariaUpdate: 'Update available v{0}',
  listSep: ', ',
  sectionSep: '; ',
  enumSep: ', ',
  syncLoading: 'Refreshing…',
  syncError: 'Refresh failed',
  syncCooldown: 'Just refreshed',
  syncNever: 'Not synced',
  syncJustNow: 'Synced just now',
  syncAt: 'Synced {0}',
  refreshingTitle: 'Refreshing quota',
  refreshTitle: 'Refresh quota',
  cardAriaLabel: 'Context & model quota details',
  actRunningCompact: 'Compacting…',
  actRunningDefault: 'Running…',
  actRunningCompactTitle: 'Running /compact',
  actRunningDefaultTitle: 'Running action',
  actErrorCompact: 'Compact failed',
  actErrorDefault: 'Action failed',
  actErrorFallbackTitle: 'Action failed, please retry',
  actConfirmFallback: 'Confirm?',
  actConfirmTitle: 'Click again to confirm',
  quotaDisabledMeta: 'Weekly limit reached, unavailable',
  quotaFullMeta: 'Full',
  quotaResetIn: 'Resets in {0}',
  quotaDisabledFallbackTitle: 'Weekly quota exhausted; window unavailable',
  budgetNoUsage: 'No usage in window',
  budgetNoLocal: 'No local usage records',
  budgetUsedLabel: 'Used',
  budgetFullLabel: 'Full',
  budgetLowThresholdShort: 'Used <5%, full not projected',
  paceWindowSpent: 'Window usage',
  paceReqCount: '{0} reqs',
  paceLowThresholdNote: 'Under 5% used; full projects after more usage',
  paceHeadline: `Time left {0}%${METRIC_GAP}Quota left {1}`,
  paceUnderMin: '<1m',
  paceIdleKicker: 'Runout estimate',
  paceIdlePill: 'Window started',
  paceIdleHero: 'Too early to project',
  paceEarlyKicker: 'Est. runout at pace',
  paceLastsKicker: 'Lasts at current pace',
  paceEarlyPill: '{0} early',
  paceNearResetPill: 'Near reset',
  paceMarginPill: '+{0} margin',
  paceResetRemPill: 'Est. {0}% at reset',
  paceTightRemPill: '~{0}% left',
  paceInDur: 'in ~{0}',
  paceCap5h: '>48h',
  paceCap7d: '>14d',
  paceCapMeta: 'well past reset',
  paceSubEarly: '{0}; runs out before reset',
  paceSubTight: '{0}; est. ~{1}% left',
  paceSubOk: '{0}; est. {1}% left',
  paceSubIdle: '{0}',
  paceBurnLabel: 'Avg burn',
  paceRemFullLabel: 'Est. left / full',
  paceRemTok: '~{0} left',
  paceTimeQuotaLabel: 'Time / Quota left',
  pacePerDay: '/d',
  pacePerHour: '/h',
  sharedModelsAria: '{0} shared models: {1}',
  sharedModelsKicker: 'Shared quota pool',
  sharedModelsCount: '{0} models',
  sharedModelsTitle: 'Shared models: {0}',
  cachePopSessionTitle: 'Session Cache Hit',
  cachePopRecentTitle: 'Recent Cache Hit',
  cachePopHigh: 'High hit',
  cachePopLow: 'Low hit',
  cachePopNormal: 'Normal',
  cachePopReused: 'Reused {0} / {1} input',
  cachePopAddedLabel: 'Uncached input',
  cachePopWriteLabel: 'Cache write',
  cachePopWriteSub: 'Write {0}',
  cachePopLatestReqLabel: 'Latest request',
  cachePopFreshSub: '+{0} new',
  cachePopNoteWarn: 'Low hit (<50%), often after prefix edits, model switch, or compaction.',
  speedPopTitle: 'Output Throughput',
  speedPopFaster: '+{0}% vs avg',
  speedPopSlower: '-{0}% vs avg',
  speedPopNearAvg: 'Near avg',
  speedPopLatestMeta: `tok/s${METRIC_GAP}latest`,
  speedPopSampleSub: '{0} (streamed ≥1s)',
  speedPopNoteShort: 'Measured over streamed replies ≥1s',
  speedPopSessionAvgLabel: 'Session avg',
  speedPopRecentAvgLabel: 'Recent avg',
  speedPopTtftLabel: 'Avg TTFT',
  ctxCatPctPill: '{0}% of window',
  sparkTitle: 'Throughput',
  sparkSummary: `Avg {0}${METRIC_GAP}Peak {1}`,
  sparkSummaryTtft: `Avg {0}${METRIC_GAP}Peak {1}${METRIC_GAP}TTFT {2}`,
  ctxTitle: 'Session Context',
  ctxCompactedChip: 'Compacted ×{0}',
  ctxCompactedTitle: 'Compacted {0} time(s) in this session',
  ctxCompactedPendingNote: 'Compacted since the last response; counts update after the next one.',
  ctxSuggestCompact: 'Try /compact',
  ctxWarnHigh: 'High',
  ctxCatSegTitle: '{0}: {1} ({2}%)',
  ctxCatSegTitleDetail: '{0}: {1} ({2}%); {3}',
  ctxCatLegendTitle: '{0} ({1}% of window)',
  ctxRemaining: 'Left {0}',
  window5h: '5h window',
  window7d: '7d window',
  window5hShort: '5h',
  window7dShort: '7d',
  currentBadge: 'Active',
  otherPoolsTitle: 'Other Pools',
  otherPoolsCount: '{0} pools',
  accountBtnTitle: 'Open Antigravity account & quota settings',
  accountBtnLabel: 'Account & Quota',
  updateFailed: 'Update failed',
  updateAvailableVer: 'Update v{0} available',
  updateAvailable: 'Update available',
  updateCurrentVer: 'Current v{0}',
  updateDismiss: 'Skip',
  updateApplying: 'Updating…',
  updateApply: 'Update now',
  updateRetry: 'Retry',
  updateStageManifest: 'Checking manifest…',
  updateStageDownload: (ver, pct) => {
    const label = ver ? `Downloading v${ver}` : 'Downloading update';
    return pct !== null ? `${label} (${pct}%)` : `${label}…`;
  },
  updateStageVerify: 'Verifying SHA-256…',
  updateStageDeploy: 'Installing & restarting…',
  updateStageDone: (ver) => (ver ? `Updated to v${ver}, reloading…` : 'Updated, reloading…'),
  updateStageReloadTimeout: (ver) =>
    ver ? `Updated to v${ver}; reload timed out` : 'Updated; reload timed out',
  updateReloadTimeoutMeta: 'Restart daemon or reopen app',
  updateDismissDone: 'Dismiss',
  updateNotesShow: 'Notes',
  updateNotesHide: 'Hide',
  updateNotesMore: '+{0} more in Settings',
};

const ZH_STRINGS: ToolbarStrings = {
  cacheShort: '缓存',
  perfLatest: '最近 {0} tok/s',
  perfAvg: '近期平均速度 {0} tok/s',
  perfSessionAvg: '会话平均速度 {0} tok/s',
  perfTtft: '首字延迟 {0}',
  perfRateSamples: '近 {0} 次有效输出',
  perfSessionRateSamples: '共 {0} 次有效输出',
  perfCacheHit: '缓存命中 {0}',
  perfCacheRatio: '命中 {0} / 总输入 {1}',
  perfAdded: '新增 {0}',
  perfWrite: '写入 {0}',
  perfCacheRequests: '近 {0} 次请求',
  perfSessionCacheRequests: '共 {0} 次请求',
  ariaContext: '上下文 {0}（{1} / {2}）',
  ariaCache: '缓存 {0}',
  ariaSpeed: '速率 {0} tok/s',
  ariaQuota: '{0} 额度 {1}',
  ariaUpdate: '发现新版本 v{0}',
  listSep: '，',
  sectionSep: '；',
  enumSep: '、',
  syncLoading: '刷新中…',
  syncError: '刷新失败',
  syncCooldown: '刚刷新过',
  syncNever: '未同步',
  syncJustNow: '刚刚同步',
  syncAt: '{0} 同步',
  refreshingTitle: '正在刷新额度',
  refreshTitle: '手动刷新额度',
  cardAriaLabel: '上下文与模型额度详情',
  actRunningCompact: '压缩中…',
  actRunningDefault: '执行中…',
  actRunningCompactTitle: '正在执行 /compact',
  actRunningDefaultTitle: '正在执行操作',
  actErrorCompact: '压缩失败',
  actErrorDefault: '执行失败',
  actErrorFallbackTitle: '执行失败，请重试',
  actConfirmFallback: '确认执行？',
  actConfirmTitle: '再次点击确认执行',
  quotaDisabledMeta: '每周限额已耗尽，暂不可用',
  quotaFullMeta: '已满额',
  quotaResetIn: '{0} 后重置',
  quotaDisabledFallbackTitle: '周限额已耗尽，当前窗口暂不可用',
  budgetNoUsage: '当前窗口暂无消耗',
  budgetNoLocal: '本机暂无消耗记录',
  budgetUsedLabel: '已用',
  budgetFullLabel: '满额',
  budgetLowThresholdShort: '已用 <5%，暂不推算满额',
  paceWindowSpent: '本周期消耗',
  paceReqCount: '{0} 次',
  paceLowThresholdNote: '已用不足 5%，消耗更多后自动推算满额',
  paceHeadline: `剩余时间 {0}%${METRIC_GAP}剩余额度 {1}`,
  paceUnderMin: '1 分钟内',
  paceIdleKicker: '耗尽时间预估',
  paceIdlePill: '周期刚开始',
  paceIdleHero: '暂不预估',
  paceEarlyKicker: '按当前速度预计用完',
  paceLastsKicker: '按当前速度可用至',
  paceEarlyPill: '早用完 {0}',
  paceNearResetPill: '临近重置',
  paceMarginPill: '余量约 {0}',
  paceResetRemPill: '重置预计剩余 {0}%',
  paceTightRemPill: '预计仅剩 {0}%',
  paceInDur: '约 {0} 后',
  paceCap5h: '超过 48 小时',
  paceCap7d: '超过 14 天',
  paceCapMeta: '远超本周期',
  paceSubEarly: '{0}，当前速度撑不到重置',
  paceSubTight: '{0}，届时预计仅剩 {1}%',
  paceSubOk: '{0}，届时预计剩余 {1}%',
  paceSubIdle: '{0}',
  paceBurnLabel: '平均消耗',
  paceRemFullLabel: '推算剩余 / 满额',
  paceRemTok: '剩余约 {0}',
  paceTimeQuotaLabel: '剩余时间 / 额度',
  pacePerDay: '/天',
  pacePerHour: '/小时',
  sharedModelsAria: '共享模型共 {0} 个：{1}',
  sharedModelsKicker: '共享同一额度池',
  sharedModelsCount: '{0} 个模型',
  sharedModelsTitle: '共享模型：{0}',
  cachePopSessionTitle: '全会话缓存命中率',
  cachePopRecentTitle: '近期缓存命中率',
  cachePopHigh: '高命中',
  cachePopLow: '命中偏低',
  cachePopNormal: '正常',
  cachePopReused: '已复用 {0} / 总输入 {1}',
  cachePopAddedLabel: '新增未命中',
  cachePopWriteLabel: '缓存写入',
  cachePopWriteSub: '缓存写入 {0}',
  cachePopLatestReqLabel: '最近 1 次请求',
  cachePopFreshSub: '新增 {0}',
  cachePopNoteWarn: '命中偏低，前缀变动、切换模型或刚压缩会话易触发重算。',
  speedPopTitle: '模型输出速率',
  speedPopFaster: '快于平均 +{0}%',
  speedPopSlower: '低于平均 -{0}%',
  speedPopNearAvg: '接近平均',
  speedPopLatestMeta: `tok/s${METRIC_GAP}最近一次`,
  speedPopSampleSub: '{0}（流式耗时 ≥ 1s）',
  speedPopNoteShort: '仅统计流式耗时 ≥ 1s 的有效输出',
  speedPopSessionAvgLabel: '全会话平均速度',
  speedPopRecentAvgLabel: '近期平均速度',
  speedPopTtftLabel: '平均首字延迟',
  ctxCatPctPill: '占窗口 {0}%',
  sparkTitle: '近期吞吐走势',
  sparkSummary: `平均 {0}${METRIC_GAP}峰值 {1}`,
  sparkSummaryTtft: `平均 {0}${METRIC_GAP}峰值 {1}${METRIC_GAP}首字延迟 {2}`,
  ctxTitle: '当前会话上下文',
  ctxCompactedChip: '已压缩 {0} 次',
  ctxCompactedTitle: '本会话已累计压缩 {0} 次',
  ctxCompactedPendingNote: '自上次回复后已压缩，下一次回复后更新计数。',
  ctxSuggestCompact: '建议 /compact',
  ctxWarnHigh: '较高',
  ctxCatSegTitle: '{0}：{1}（{2}%）',
  ctxCatSegTitleDetail: '{0}：{1}（{2}%）；{3}',
  ctxCatLegendTitle: '{0}（占窗口 {1}%）',
  ctxRemaining: '剩余 {0}',
  window5h: '5 小时窗口',
  window7d: '7 天窗口',
  window5hShort: '5 小时',
  window7dShort: '7 天',
  currentBadge: '当前',
  otherPoolsTitle: '其他模型池',
  otherPoolsCount: '{0} 组',
  accountBtnTitle: '打开 Antigravity 账号与额度设置',
  accountBtnLabel: '查看账号与额度',
  updateFailed: '更新失败',
  updateAvailableVer: '发现新版本 v{0}',
  updateAvailable: '发现新版本',
  updateCurrentVer: '当前 v{0}',
  updateDismiss: '忽略此版本',
  updateApplying: '更新中…',
  updateApply: '立即更新',
  updateRetry: '重试',
  updateStageManifest: '正在检查清单…',
  updateStageDownload: (ver, pct) => {
    const label = ver ? `下载 v${ver}` : '下载更新包';
    return pct !== null ? `${label}（${pct}%）` : `${label}…`;
  },
  updateStageVerify: '正在解压并校验…',
  updateStageDeploy: '正在部署并重启…',
  updateStageDone: (ver) => (ver ? `已更新至 v${ver}，正在重载…` : '已完成更新，正在重载…'),
  updateStageReloadTimeout: (ver) =>
    ver ? `已更新至 v${ver}，自动重载超时` : '已完成更新，自动重载超时',
  updateReloadTimeoutMeta: '请重启后台服务或重开应用',
  updateDismissDone: '知道了',
  updateNotesShow: '更新内容',
  updateNotesHide: '收起',
  updateNotesMore: '其余 {0} 项更新详见设置页',
};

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
    [group.weekly, s.window7dShort, '7d'],
    [group.fiveHour, s.window5hShort, '5h'],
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
  const parts = [fmt(s.perfLatest, primary.toFixed(1))];
  if (perf.avgTps !== null && (perf.rateSamples > 1 || (isSession && perf.cacheRequests > 1))) {
    parts.push(fmt(isSession ? s.perfSessionAvg : s.perfAvg, perf.avgTps.toFixed(1)));
  }
  if (perf.avgTtftSec !== null) {
    parts.push(fmt(s.perfTtft, formatDurationSec(perf.avgTtftSec)));
  }
  if (perf.rateSamples > 0) {
    parts.push(fmt(isSession ? s.perfSessionRateSamples : s.perfRateSamples, perf.rateSamples));
  }
  return parts.join(s.listSep);
}

function formatPerfCacheTitle(perf: SessionPerfSnapshot, s: ToolbarStrings): string {
  if (perf.cacheHitRate === null) return '';
  const isSession = perf.scope === 'session';
  const pct = formatCacheHitPct(perf.cacheHitRate * 100);
  const parts = [
    fmt(s.perfCacheHit, pct),
    fmt(s.perfCacheRatio, formatTokenCount(perf.cacheReadTokens), formatTokenCount(perf.totalInputTokens)),
  ];
  if (perf.uncachedInputTokens > 0) {
    parts.push(fmt(s.perfAdded, formatTokenCount(perf.uncachedInputTokens)));
  }
  if (perf.cacheWriteTokens > 0) {
    parts.push(fmt(s.perfWrite, formatTokenCount(perf.cacheWriteTokens)));
  }
  parts.push(fmt(isSession ? s.perfSessionCacheRequests : s.perfCacheRequests, perf.cacheRequests));
  return parts.join(s.listSep);
}

function renderPerfTriggerParts(perf: SessionPerfSnapshot | null, s: ToolbarStrings): string {
  if (!perf) return '';
  const parts: string[] = [];
  if (perf.cacheHitRate !== null) {
    const hitPct = perf.cacheHitRate * 100;
    const pct = formatCacheHitPct(hitPct);
    parts.push(
      `<span class="agt-toolbar-perf-item"${perf.cacheWarn ? ' data-warn="true"' : ''}>` +
        `<span class="agt-toolbar-lbl">${escHtml(s.cacheShort)}</span>` +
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
  const title = isSession ? s.cachePopSessionTitle : s.cachePopRecentTitle;
  const badge = fmt(isSession ? s.perfSessionCacheRequests : s.perfCacheRequests, perf.cacheRequests);
  const hitPct = (perf.cacheHitRate ?? 0) * 100;
  const pctStr = formatCacheHitPct(hitPct);
  const tone: PopTone = perf.cacheWarn ? 'warn' : hitPct >= 80 ? 'ok' : 'muted';
  const pill = perf.cacheWarn ? s.cachePopLow : hitPct >= 80 ? s.cachePopHigh : s.cachePopNormal;
  const fillPct = Math.max(0, Math.min(100, hitPct)).toFixed(1);

  const cells: PopCell[] = [];
  const hasLatest = Boolean(latestCache && latestCache.totalTokens > 0);
  if (perf.uncachedInputTokens > 0 || hasLatest) {
    cells.push({
      key: s.cachePopAddedLabel,
      val: formatTokenCount(perf.uncachedInputTokens),
      sub:
        hasLatest && perf.cacheWriteTokens > 0
          ? fmt(s.cachePopWriteSub, formatTokenCount(perf.cacheWriteTokens))
          : undefined,
    });
  }
  if (hasLatest && latestCache) {
    cells.push({
      key: s.cachePopLatestReqLabel,
      val: formatCacheHitPct(latestCache.cacheHitPct),
      sub: fmt(s.cachePopFreshSub, formatTokenCount(latestCache.freshInputTokens)),
    });
  } else if (perf.cacheWriteTokens > 0) {
    cells.push({
      key: s.cachePopWriteLabel,
      val: formatTokenCount(perf.cacheWriteTokens),
    });
  }

  return (
    `<div class="agt-ctx-pop agt-pop" role="tooltip">` +
    `<span class="agt-ctx-pop-arrow" aria-hidden="true"></span>` +
    renderPopTop(escHtml(title), pill, tone) +
    renderPopHero(pctStr, badge, tone === 'muted' ? undefined : tone) +
    `<div class="agt-pop-bar"><div class="agt-pop-bar-fill" data-tone="${tone === 'muted' ? 'primary' : tone}" style="width:${fillPct}%"></div></div>` +
    `<div class="agt-pop-sub">${escHtml(fmt(s.cachePopReused, formatTokenCount(perf.cacheReadTokens), formatTokenCount(perf.totalInputTokens)))}</div>` +
    renderPopGrid(cells) +
    (perf.cacheWarn ? `<div class="agt-pop-note" data-tone="warn">${escHtml(s.cachePopNoteWarn)}</div>` : '') +
    `</div>`
  );
}

function renderSpeedPopoverHtml(perf: SessionPerfSnapshot, primaryTps: number, s: ToolbarStrings): string {
  const isSession = perf.scope === 'session';
  const badge =
    perf.rateSamples > 0
      ? fmt(isSession ? s.perfSessionRateSamples : s.perfRateSamples, perf.rateSamples)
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
      pill = fmt(s.speedPopFaster, delta);
      pillTone = 'ok';
    } else if (delta <= -5) {
      pill = fmt(s.speedPopSlower, Math.abs(delta));
    } else {
      pill = s.speedPopNearAvg;
    }
  }

  const cells: PopCell[] = [];
  if (hasAvg && perf.avgTps !== null) {
    cells.push({
      key: isSession ? s.speedPopSessionAvgLabel : s.speedPopRecentAvgLabel,
      val: `${perf.avgTps.toFixed(1)} tok/s`,
    });
  }
  if (perf.avgTtftSec !== null) {
    cells.push({
      key: s.speedPopTtftLabel,
      val: formatDurationSec(perf.avgTtftSec),
    });
  }

  return (
    `<div class="agt-ctx-pop agt-ctx-pop-speed agt-pop" role="tooltip">` +
    `<span class="agt-ctx-pop-arrow" aria-hidden="true"></span>` +
    renderPopTop(escHtml(s.speedPopTitle), pill, pillTone) +
    renderPopHero(primaryTps.toFixed(1), s.speedPopLatestMeta) +
    `<div class="agt-pop-sub">${escHtml(badge ? fmt(s.speedPopSampleSub, badge) : s.speedPopNoteShort)}</div>` +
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
        `<span class="agt-ctx-perf-lbl">${escHtml(s.cacheShort)}</span>` +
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
      fmt(s.ariaContext, pctLabel, formatTokenCount(context.usedTokens), formatTokenCount(context.maxTokens))
    );
    if (context.perf) {
      const perfParts: string[] = [];
      if (context.perf.cacheHitRate !== null) {
        perfParts.push(fmt(s.ariaCache, formatCacheHitPct(context.perf.cacheHitRate * 100)));
      }
      const tps = resolvePrimaryTps(context.perf);
      if (tps !== null) {
        perfParts.push(fmt(s.ariaSpeed, formatTps(tps)));
      }
      if (perfParts.length > 0) sections.push(perfParts.join(s.listSep));
    }
  }
  if (group) {
    const parts: string[] = [];
    if (group.weekly) parts.push(`${s.window7dShort} ${formatQuotaPct(group.weekly.remainingFraction)}`);
    if (group.fiveHour) parts.push(`${s.window5hShort} ${formatQuotaPct(group.fiveHour.remainingFraction)}`);
    sections.push(fmt(s.ariaQuota, group.shortLabel, parts.join(s.listSep)));
  }
  if (updateVersion) {
    sections.push(fmt(s.ariaUpdate, updateVersion));
  }
  return sections.join(s.sectionSep);
}

export function formatSyncStatusText(
  lastFetchAt: number,
  nowMs: number,
  status: SyncStatusKind,
  locale: UiLocale = 'en'
): string {
  const s = getToolbarStrings(locale);
  if (status === 'loading') return s.syncLoading;
  if (status === 'error') return s.syncError;
  if (status === 'cooldown') return s.syncCooldown;
  if (!lastFetchAt) return s.syncNever;
  if (nowMs - lastFetchAt < 45_000) return s.syncJustNow;
  const d = new Date(lastFetchAt);
  return fmt(s.syncAt, `${pad2(d.getHours())}:${pad2(d.getMinutes())}`);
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
    `title="${escHtml(loading ? s.refreshingTitle : s.refreshTitle)}" aria-label="${escHtml(s.refreshTitle)}">` +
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
    labelHtml = `<span>${escHtml(id === 'compact' ? s.actRunningCompact : s.actRunningDefault)}</span>`;
    titleText = id === 'compact' ? s.actRunningCompactTitle : s.actRunningDefaultTitle;
  } else if (phase === 'error') {
    labelHtml = `<span>${escHtml(id === 'compact' ? s.actErrorCompact : s.actErrorDefault)}</span>`;
    titleText = uiState?.hint || s.actErrorFallbackTitle;
  } else if (phase === 'confirm') {
    labelHtml = `<span>${escHtml(item.state.confirmLabel || s.actConfirmFallback)}</span>`;
    titleText = s.actConfirmTitle;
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
  if (bucket.disabled) return s.quotaDisabledMeta;
  if (bucket.remainingFraction >= 1 && bucket.resetMs === null) return s.quotaFullMeta;
  const cd = formatQuotaCountdown(bucket.resetMs, bucket.remainingFraction, nowMs);
  if (cd === '—') return s.quotaFullMeta;
  const clock = formatQuotaResetClock(bucket.resetMs, bucket.remainingFraction, nowMs, locale);
  return clock
    ? locale === 'zh'
      ? `${cd}（${clock}）`
      : `${cd} (${clock})`
    : fmt(s.quotaResetIn, cd);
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
  if (bucket.remainingFraction >= 0.995 && !budget) {
    return `<div class="agt-quota-budget"><span class="agt-quota-budget-muted">${escHtml(s.budgetNoUsage)}</span></div>`;
  }
  if (!budget) {
    return `<div class="agt-quota-budget"><span class="agt-quota-budget-muted">${escHtml(s.budgetNoLocal)}</span></div>`;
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

  const leftSpan =
    `<span class="agt-quota-budget-left">${escHtml(s.budgetUsedLabel)} <b class="agt-quota-budget-val"${spentRollAttrs}>${escHtml(spentText)}</b>` +
    `<span class="agt-quota-budget-tok"${tokRollAttrs}>${escHtml(tokText)}</span></span>`;
  let rightSpan: string;
  if (!budget.canEstimateFull || budget.estimatedFullUsd === null) {
    rightSpan = `<span class="agt-quota-budget-right agt-quota-budget-muted">${escHtml(s.budgetLowThresholdShort)}</span>`;
  } else {
    const fullText = `≈${formatBudgetCurrency(budget.estimatedFullUsd, currency)}`;
    const fullRollAttrs = rollKey
      ? ` data-agt-roll-key="${escHtml(`${rollKey}:full`)}" data-agt-roll-val="${budget.estimatedFullUsd}"`
      : '';
    rightSpan = `<span class="agt-quota-budget-right">${escHtml(s.budgetFullLabel)} <b class="agt-quota-budget-val"${fullRollAttrs}>${escHtml(fullText)}</b></span>`;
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
  const reqText = budget ? fmt(s.paceReqCount, budget.requestCount.toLocaleString('en-US')) : '';
  const hasFullBudget = Boolean(budget && budget.canEstimateFull && budget.estimatedFullUsd !== null);
  const makeRemFullCell = (): PopCell => {
    const b = budget!;
    const fullStr = `≈${formatBudgetCurrency(b.estimatedFullUsd!, currency)}`;
    const remUsdStr =
      b.estimatedRemainingUsd !== null ? `≈${formatBudgetCurrency(b.estimatedRemainingUsd, currency)}` : fullStr;
    return {
      key: s.paceRemFullLabel,
      val: remUsdStr,
      valMuted: b.estimatedRemainingUsd !== null ? ` / ${fullStr}` : undefined,
      sub:
        b.estimatedFullTokens !== null
          ? fmt(s.paceRemTok, formatTelemetryTokens(Math.max(0, b.estimatedFullTokens - b.spentTokens)))
          : undefined,
    };
  };

  if (pacing) {
    const headlineTimePct = Math.max(1, Math.min(99, Math.round(pacing.timeLeftPct)));
    const remPctLabel = formatQuotaPct(bucket.remainingFraction);
    const headline = fmt(s.paceHeadline, headlineTimePct, remPctLabel);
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
      kicker = s.paceIdleKicker;
      pill = s.paceIdlePill;
      tone = 'muted';
      heroVal = s.paceIdleHero;
      compactHero = true;
      sub = resetDesc ? fmt(s.paceSubIdle, resetDesc) : '';
    } else if (runsOutEarly && exhaustInMs !== null) {
      kicker = s.paceEarlyKicker;
      const earlyMs = pacing.leftMs - exhaustInMs;
      pill = earlyMs >= 60_000 ? fmt(s.paceEarlyPill, formatQuotaDuration(earlyMs)) : s.paceNearResetPill;
      tone = pacing.status === 'exhaust' ? 'err' : 'warn';
      if (exhaustInMs < 60_000) {
        heroVal = s.paceUnderMin;
      } else {
        const dur = formatQuotaDuration(exhaustInMs);
        const clock = formatQuotaResetClock(nowMs + exhaustInMs, 0, nowMs, locale);
        heroVal = clock || dur;
        heroMeta = clock ? fmt(s.paceInDur, dur) : '';
      }
      sub = resetDesc ? fmt(s.paceSubEarly, resetDesc) : '';
    } else {
      kicker = s.paceLastsKicker;
      const isTight = pacing.status === 'tight';
      tone = isTight ? 'warn' : 'ok';
      const capped = exhaustInMs !== null && exhaustInMs > capMs;
      if (isTight) {
        const marginMs = exhaustInMs !== null ? exhaustInMs - pacing.leftMs : 0;
        pill =
          marginMs >= 60_000 && !capped
            ? fmt(s.paceMarginPill, formatQuotaDuration(marginMs))
            : fmt(s.paceTightRemPill, pacing.projectedEndPct);
      } else {
        pill = fmt(s.paceResetRemPill, pacing.projectedEndPct);
      }
      if (capped) {
        heroVal = bucket.window === '5h' ? s.paceCap5h : s.paceCap7d;
        heroMeta = s.paceCapMeta;
      } else if (exhaustInMs !== null) {
        const dur = formatQuotaDuration(exhaustInMs);
        const clock = formatQuotaResetClock(nowMs + exhaustInMs, 0, nowMs, locale);
        heroVal = clock || dur;
        heroMeta = clock ? fmt(s.paceInDur, dur) : '';
      } else {
        heroVal = remPctLabel;
      }
      sub = resetDesc
        ? fmt(isTight ? s.paceSubTight : s.paceSubOk, resetDesc, pacing.projectedEndPct)
        : '';
    }

    headHtml =
      renderPopTop(escHtml(kicker), pill, tone) +
      renderPopHero(heroVal, heroMeta, tone === 'err' || tone === 'warn' ? tone : undefined, compactHero) +
      (sub ? `<div class="agt-pop-sub">${escHtml(sub)}</div>` : '');

    if (pacing.status !== 'idle' && exhaustInMs !== null && exhaustInMs > 0) {
      const isWeekly = bucket.window === 'weekly';
      const unitMs = isWeekly ? 86_400_000 : 3_600_000;
      const unit = isWeekly ? s.pacePerDay : s.pacePerHour;
      const pctRate = (bucket.remainingFraction / exhaustInMs) * unitMs * 100;
      const pctStr =
        pctRate < 0.1 ? '<0.1%' : pctRate >= 100 ? `${Math.round(pctRate)}%` : `${pctRate.toFixed(1)}%`;

      if (hasFullBudget && budget && budget.estimatedRemainingUsd !== null && budget.estimatedRemainingUsd > 0) {
        cells.push({
          key: s.paceBurnLabel,
          val: `≈${formatBudgetCurrency((budget.estimatedRemainingUsd / exhaustInMs) * unitMs, currency)}${unit}`,
          sub: `${pctStr}${unit}${METRIC_GAP}${reqText}`,
        });
      } else {
        cells.push({
          key: s.paceBurnLabel,
          val: `${pctStr}${unit}`,
          sub: budget ? reqText : undefined,
        });
      }
    }

    if (hasFullBudget) {
      cells.push(makeRemFullCell());
    } else if (budget) {
      cells.push({
        key: s.paceWindowSpent,
        val: `${spentText}${METRIC_GAP}${tokText}`,
        sub: pacing.status === 'idle' ? reqText : undefined,
      });
      noteHtml = `<div class="agt-pop-note">${escHtml(s.paceLowThresholdNote)}</div>`;
    } else if (pacing.status !== 'idle') {
      cells.push({
        key: s.paceTimeQuotaLabel,
        val: `${headlineTimePct}% / ${remPctLabel}`,
      });
    }

    const heroSummary = heroMeta ? `${heroVal} ${heroMeta}` : heroVal;
    aria = sub
      ? `${headline}${s.listSep}${kicker} ${heroSummary}${s.listSep}${sub}`
      : `${headline}${s.listSep}${kicker} ${heroSummary}`;
  } else if (budget) {
    cells.push({
      key: s.paceWindowSpent,
      val: `${spentText}${METRIC_GAP}${tokText}`,
      sub: reqText,
    });
    if (hasFullBudget) {
      cells.push(makeRemFullCell());
    } else {
      noteHtml = `<div class="agt-pop-note">${escHtml(s.paceLowThresholdNote)}</div>`;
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
    ? ` title="${escHtml(bucket.disabledReason || s.quotaDisabledFallbackTitle)}"`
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
        (matched ? `<span class="agt-pop-pill" data-tone="primary">${escHtml(s.currentBadge)}</span>` : '') +
        `</div>`
      );
    })
    .join('');
  const extra =
    `<span class="agt-quota-model-more-wrap">` +
    `<span class="agt-quota-model-tag agt-quota-model-more" tabindex="0" aria-label="${escHtml(fmt(s.sharedModelsAria, models.length, models.join(s.enumSep)))}">+${overflow}</span>` +
    `<span class="agt-quota-models-arrow" aria-hidden="true"></span>` +
    `<div class="agt-quota-models-pop agt-pop" role="tooltip">` +
    renderPopTop(escHtml(s.sharedModelsKicker), fmt(s.sharedModelsCount, models.length)) +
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
      `<span class="agt-ctx-chip" data-kind="compacted" data-agt-roll-key="tb:ctx-compactions" data-agt-roll-val="${compactionCount}" title="${escHtml(fmt(s.ctxCompactedTitle, compactionCount))}">${escHtml(fmt(s.ctxCompactedChip, compactionCount))}</span>`
    );
  }
  if (inlineActions.length === 0) {
    if (context.level === 'low') {
      statusChips.push(`<span class="agt-ctx-chip" data-kind="low">${escHtml(s.ctxSuggestCompact)}</span>`);
    } else if (context.level === 'warn' && compactionCount === 0) {
      statusChips.push(`<span class="agt-ctx-chip" data-kind="warn">${escHtml(s.ctxWarnHigh)}</span>`);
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
              .join(s.listSep);
            const tip = detail
              ? fmt(s.ctxCatSegTitleDetail, cat.label, formatTokenCount(cat.tokens), catPct, detail)
              : fmt(s.ctxCatSegTitle, cat.label, formatTokenCount(cat.tokens), catPct);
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
        .join(s.listSep);
      const tip = fmt(s.ctxCatLegendTitle, detail || cat.label, catPct);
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
          fmt(s.ctxCatPctPill, catPct)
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

  const summaryMeta = `${narrowMeta}${METRIC_GAP}${fmt(s.ctxRemaining, formatTokenCount(context.remainingTokens))}`;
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
    ? `<div class="agt-ctx-pending-note"><span class="agt-ctx-pending-dot" aria-hidden="true"></span><span>${escHtml(s.ctxCompactedPendingNote)}</span></div>`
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
      title: s.sparkTitle,
      summaryMeta: ttftVal ? fmt(s.sparkSummaryTtft, avgVal, peakVal, ttftVal) : fmt(s.sparkSummary, avgVal, peakVal),
      className: 'agt-toolbar-spark',
      gradSuffix: 'tb-speed',
      rollKeyPrefix: 'tb:spark',
    });
  }

  return (
    `<div class="agt-ctx${hasQuotaBelow ? ' has-divider' : ''}">` +
    `<div class="agt-ctx-head">` +
    `<div class="agt-ctx-left">` +
    `<span class="agt-toolbar-title">${escHtml(s.ctxTitle)}</span>` +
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
      ? ` title="${escHtml(fmt(s.sharedModelsTitle, group.models.join(s.enumSep)))}"`
      : '';

  const numParts: string[] = [];
  const barParts: string[] = [];
  const specs: Array<[QuotaBucket | null, string, string]> = [
    [group.weekly, s.window7dShort, '7d'],
    [group.fiveHour, s.window5hShort, '5h'],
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
    `<button type="button" class="agt-quota-account-btn" data-agt-toolbar-cmd="open-account" title="${escHtml(s.accountBtnTitle)}">` +
    `<span>${escHtml(s.accountBtnLabel)}</span>` +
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
          s.window7d,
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
          s.window5h,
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
      `<span class="agt-quota-badge">${escHtml(s.currentBadge)}</span>` +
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
      (isActive ? `<span class="agt-quota-badge">${escHtml(s.currentBadge)}</span>` : '') +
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
    `<span class="agt-toolbar-title">${escHtml(s.otherPoolsTitle)}</span>` +
    `<span class="agt-quota-count">${escHtml(fmt(s.otherPoolsCount, others.length))}</span>` +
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
    return mk('error', updateUi?.error || s.updateFailed, prog?.barPct ?? 40, '', Boolean(prog));
  }

  if (prog && (applying || prog.stage === 'done')) {
    const targetVer = prog.targetVersion || latest;
    if (prog.stage === 'manifest') return mk('running', s.updateStageManifest);
    if (prog.stage === 'downloading') {
      const metaText =
        prog.totalBytes && prog.totalBytes > 0
          ? `${formatUpdateBytes(prog.receivedBytes)} / ${formatUpdateBytes(prog.totalBytes)}`
          : prog.receivedBytes > 0
            ? formatUpdateBytes(prog.receivedBytes)
            : '';
      return mk('running', s.updateStageDownload(targetVer, prog.downloadPct), prog.barPct, metaText);
    }
    if (prog.stage === 'verifying') return mk('running', s.updateStageVerify, prog.barPct ?? 88, 'SHA-256');
    if (prog.stage === 'deploying') {
      const pct = prog.barPct ?? 96;
      return mk('running', s.updateStageDeploy, pct, `${pct}%`);
    }
    if (prog.stage === 'done') {
      return updateUi?.reloadTimedOut
        ? mk('error', s.updateStageReloadTimeout(targetVer), 100, s.updateReloadTimeoutMeta)
        : mk('done', s.updateStageDone(targetVer), 100, '100%');
    }
  }

  if (applying) return mk('running', s.updateStageManifest);
  if (prog?.stage === 'error') {
    return mk('error', formatUpdateErrorMessage(prog.error, locale, 'apply'), prog.barPct ?? 40);
  }
  return mk(
    'idle',
    latest ? fmt(s.updateAvailableVer, latest) : s.updateAvailable,
    null,
    current ? fmt(s.updateCurrentVer, current) : '',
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
      }">${escHtml(notesOpen ? s.updateNotesHide : s.updateNotesShow)}</button>`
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
        ? `<div class="agt-update-notes-more">${escHtml(fmt(s.updateNotesMore, remainingCount))}</div>`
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

  const primaryLabel = applying ? s.updateApplying : hasError ? s.updateRetry : s.updateApply;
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
          s.updateDismissDone
        )}</button>` +
        `</div>`
      : `<div class="agt-update-actions">` +
        notesBtnHtml +
        `<button type="button" class="agt-update-btn" data-agt-toolbar-cmd="update-dismiss"${disabledAttr}>${escHtml(s.updateDismiss)}</button>` +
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
