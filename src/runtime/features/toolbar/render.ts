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
  perfLatest: (tps: string) => string;
  perfAvg: (tps: string) => string;
  perfSessionAvg: (tps: string) => string;
  perfTtft: (dur: string) => string;
  perfRateSamples: (n: number) => string;
  perfSessionRateSamples: (n: number) => string;
  perfCacheHit: (pct: string) => string;
  perfCacheRatio: (hit: string, total: string) => string;
  perfAdded: (tok: string) => string;
  perfWrite: (tok: string) => string;
  perfCacheRequests: (n: number) => string;
  perfSessionCacheRequests: (n: number) => string;
  ariaContext: (pct: string, used: string, max: string) => string;
  ariaCache: (pct: string) => string;
  ariaSpeed: (tps: string) => string;
  ariaQuota: (label: string, parts: string) => string;
  ariaUpdate: (ver: string) => string;
  listSep: string;
  sectionSep: string;
  enumSep: string;
  syncLoading: string;
  syncError: string;
  syncCooldown: string;
  syncNever: string;
  syncJustNow: string;
  syncAt: (hhmm: string) => string;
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
  quotaResetIn: (cd: string) => string;
  quotaDisabledFallbackTitle: string;
  budgetNoUsage: string;
  budgetNoLocal: string;
  budgetUsedLabel: string;
  budgetFullLabel: string;
  budgetLowThresholdShort: string;
  paceWindowSpent: string;
  paceReqCount: (n: number) => string;
  paceProjectedFullRem: string;
  paceRemainingParen: (rem: string) => string;
  paceProjectedTokens: string;
  paceProjectedTokensVal: (tok: string, pct: number) => string;
  paceLowThresholdNote: string;
  paceHeadline: (timePct: number, quotaPct: string) => string;
  paceUnderMin: string;
  paceExhaustSub: (eta: string) => string;
  paceTightSub: (pct: number) => string;
  paceTightZeroSub: string;
  paceIdleSub: string;
  paceOkSub: (pct: number) => string;
  sharedModelsAria: (n: number, list: string) => string;
  sharedModelsHead: (n: number) => string;
  sharedModelsTitle: (list: string) => string;
  cachePopSessionTitle: string;
  cachePopRecentTitle: string;
  cachePopRatioLabel: string;
  cachePopAddedLabel: string;
  cachePopWriteLabel: string;
  cachePopLatestReqLabel: string;
  cachePopLatestReqVal: (pct: string, fresh: string) => string;
  cachePopNoteOk: string;
  cachePopNoteWarn: string;
  speedPopTitle: string;
  speedPopLatestLabel: string;
  speedPopSessionAvgLabel: string;
  speedPopRecentAvgLabel: string;
  speedPopTtftLabel: string;
  speedPopNote: string;
  sparkTitle: string;
  sparkSummary: (avg: string, peak: string, ttft: string | null) => string;
  ctxTitle: string;
  ctxCompactedChip: (n: number) => string;
  ctxCompactedTitle: (n: number) => string;
  ctxCompactedPendingNote: string;
  ctxSuggestCompact: string;
  ctxWarnHigh: string;
  ctxCatSegTitle: (label: string, tok: string, pct: string, detail: string) => string;
  ctxCatLegendTitle: (text: string, pct: string) => string;
  ctxRemaining: (rem: string) => string;
  window5h: string;
  window7d: string;
  window5hShort: string;
  window7dShort: string;
  currentBadge: string;
  otherPoolsTitle: string;
  otherPoolsCount: (n: number) => string;
  accountBtnTitle: string;
  accountBtnLabel: string;
  updateFailed: string;
  updateAvailableVer: (v: string) => string;
  updateAvailable: string;
  updateCurrentVer: (v: string) => string;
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
  updateNotesMore: (n: number) => string;
}

const EN_STRINGS: ToolbarStrings = {
  cacheShort: 'Cache',
  perfLatest: (tps) => `Latest ${tps} tok/s`,
  perfAvg: (tps) => `Recent avg ${tps} tok/s`,
  perfSessionAvg: (tps) => `Session avg ${tps} tok/s`,
  perfTtft: (dur) => `TTFT ${dur}`,
  perfRateSamples: (n) => `Last ${n} outputs`,
  perfSessionRateSamples: (n) => `${n} outputs`,
  perfCacheHit: (pct) => `Cache hit ${pct}`,
  perfCacheRatio: (hit, total) => `Hit ${hit} / Input ${total}`,
  perfAdded: (tok) => `New ${tok}`,
  perfWrite: (tok) => `Write ${tok}`,
  perfCacheRequests: (n) => `Last ${n} reqs`,
  perfSessionCacheRequests: (n) => `${n} reqs`,
  ariaContext: (pct, used, max) => `Context ${pct} (${used} / ${max})`,
  ariaCache: (pct) => `Cache ${pct}`,
  ariaSpeed: (tps) => `Speed ${tps} tok/s`,
  ariaQuota: (label, parts) => `${label} quota ${parts}`,
  ariaUpdate: (ver) => `Update available v${ver}`,
  listSep: ', ',
  sectionSep: '; ',
  enumSep: ', ',
  syncLoading: 'Refreshing…',
  syncError: 'Refresh failed',
  syncCooldown: 'Just refreshed',
  syncNever: 'Not synced',
  syncJustNow: 'Synced just now',
  syncAt: (hhmm) => `Synced ${hhmm}`,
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
  quotaResetIn: (cd) => `Resets in ${cd}`,
  quotaDisabledFallbackTitle: 'Weekly quota exhausted; window unavailable',
  budgetNoUsage: 'No usage in window',
  budgetNoLocal: 'No local usage records',
  budgetUsedLabel: 'Used',
  budgetFullLabel: 'Full',
  budgetLowThresholdShort: 'Used <5%, full not projected',
  paceWindowSpent: 'Window usage',
  paceReqCount: (n) => `${n.toLocaleString('en-US')} reqs`,
  paceProjectedFullRem: 'Est. full / left',
  paceRemainingParen: (rem) => ` (left ≈${rem})`,
  paceProjectedTokens: 'Est. full tokens',
  paceProjectedTokensVal: (tok, pct) => `≈${tok} (at ${pct}% used)`,
  paceLowThresholdNote: 'Under 5% used; full capacity projects automatically once more is spent',
  paceHeadline: (timePct, quotaPct) => `Time left ${timePct}%${METRIC_GAP}Quota left ${quotaPct}`,
  paceUnderMin: '<1m',
  paceExhaustSub: (eta) => `At current pace, runs out in ~${eta} (before reset)`,
  paceTightSub: (pct) => `At current pace, ~${pct}% left at reset`,
  paceTightZeroSub: 'At current pace, nearly exhausted by reset',
  paceIdleSub: 'Window just started; too early to project',
  paceOkSub: (pct) => `On track through reset, est. ${pct}% left`,
  sharedModelsAria: (n, list) => `${n} shared models: ${list}`,
  sharedModelsHead: (n) => `Shared models (${n})`,
  sharedModelsTitle: (list) => `Shared models: ${list}`,
  cachePopSessionTitle: 'Session Cache Hit',
  cachePopRecentTitle: 'Recent Cache Hit',
  cachePopRatioLabel: 'Hit / Total input',
  cachePopAddedLabel: 'Uncached input',
  cachePopWriteLabel: 'Cache write',
  cachePopLatestReqLabel: 'Latest request',
  cachePopLatestReqVal: (pct, fresh) => `${pct}${METRIC_GAP}+${fresh}`,
  cachePopNoteOk: 'Reuses prior context prefix; higher hits save quota and speed up responses.',
  cachePopNoteWarn: 'Low hit rate (<50%), often after prefix changes, model switches, or compaction.',
  speedPopTitle: 'Output Throughput',
  speedPopLatestLabel: 'Latest',
  speedPopSessionAvgLabel: 'Session avg',
  speedPopRecentAvgLabel: 'Recent avg',
  speedPopTtftLabel: 'Avg TTFT',
  speedPopNote: 'Measured over valid streamed replies (≥1s) for the active model.',
  sparkTitle: 'Throughput',
  sparkSummary: (avg, peak, ttft) =>
    ttft ? `Avg ${avg}${METRIC_GAP}Peak ${peak}${METRIC_GAP}TTFT ${ttft}` : `Avg ${avg}${METRIC_GAP}Peak ${peak}`,
  ctxTitle: 'Session Context',
  ctxCompactedChip: (n) => `Compacted ×${n}`,
  ctxCompactedTitle: (n) => `Compacted ${n} time(s) in this session`,
  ctxCompactedPendingNote: 'Compacted since the last response; counts update after the next one.',
  ctxSuggestCompact: 'Try /compact',
  ctxWarnHigh: 'High',
  ctxCatSegTitle: (label, tok, pct, detail) =>
    `${label}: ${tok} (${pct}%)${detail ? `; ${detail}` : ''}`,
  ctxCatLegendTitle: (text, pct) => `${text} (${pct}% of window)`,
  ctxRemaining: (rem) => `Left ${rem}`,
  window5h: '5h window',
  window7d: '7d window',
  window5hShort: '5h',
  window7dShort: '7d',
  currentBadge: 'Active',
  otherPoolsTitle: 'Other Pools',
  otherPoolsCount: (n) => `${n} pools`,
  accountBtnTitle: 'Open Antigravity account & quota settings',
  accountBtnLabel: 'Account & Quota',
  updateFailed: 'Update failed',
  updateAvailableVer: (v) => `Update v${v} available`,
  updateAvailable: 'Update available',
  updateCurrentVer: (v) => `Current v${v}`,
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
  updateNotesMore: (n) => `+${n} more in Settings`,
};

const ZH_STRINGS: ToolbarStrings = {
  cacheShort: '缓存',
  perfLatest: (tps) => `最近 ${tps} tok/s`,
  perfAvg: (tps) => `近期平均速度 ${tps} tok/s`,
  perfSessionAvg: (tps) => `会话平均速度 ${tps} tok/s`,
  perfTtft: (dur) => `首字延迟 ${dur}`,
  perfRateSamples: (n) => `近 ${n} 次有效输出`,
  perfSessionRateSamples: (n) => `共 ${n} 次有效输出`,
  perfCacheHit: (pct) => `缓存命中 ${pct}`,
  perfCacheRatio: (hit, total) => `命中 ${hit} / 总输入 ${total}`,
  perfAdded: (tok) => `新增 ${tok}`,
  perfWrite: (tok) => `写入 ${tok}`,
  perfCacheRequests: (n) => `近 ${n} 次请求`,
  perfSessionCacheRequests: (n) => `共 ${n} 次请求`,
  ariaContext: (pct, used, max) => `上下文 ${pct}（${used} / ${max}）`,
  ariaCache: (pct) => `缓存 ${pct}`,
  ariaSpeed: (tps) => `速率 ${tps} tok/s`,
  ariaQuota: (label, parts) => `${label} 额度 ${parts}`,
  ariaUpdate: (ver) => `发现新版本 v${ver}`,
  listSep: '，',
  sectionSep: '；',
  enumSep: '、',
  syncLoading: '刷新中…',
  syncError: '刷新失败',
  syncCooldown: '刚刷新过',
  syncNever: '未同步',
  syncJustNow: '刚刚同步',
  syncAt: (hhmm) => `${hhmm} 同步`,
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
  quotaResetIn: (cd) => `${cd} 后重置`,
  quotaDisabledFallbackTitle: '周限额已耗尽，当前窗口暂不可用',
  budgetNoUsage: '当前窗口暂无消耗',
  budgetNoLocal: '本机暂无消耗记录',
  budgetUsedLabel: '已用',
  budgetFullLabel: '满额',
  budgetLowThresholdShort: '已用 <5%，暂不推算满额',
  paceWindowSpent: '本周期消耗',
  paceReqCount: (n) => `${n.toLocaleString('en-US')} 次`,
  paceProjectedFullRem: '推算满额 / 剩余',
  paceRemainingParen: (rem) => `（剩余 ≈${rem}）`,
  paceProjectedTokens: '推算满额 Token',
  paceProjectedTokensVal: (tok, pct) => `≈${tok}（按已用 ${pct}% 折算）`,
  paceLowThresholdNote: '已用比例低于 5%，待消耗更多后自动推算满额容量',
  paceHeadline: (timePct, quotaPct) => `剩余时间 ${timePct}%${METRIC_GAP}剩余额度 ${quotaPct}`,
  paceUnderMin: '1 分钟内',
  paceExhaustSub: (eta) => `按当前平均速度约 ${eta} 后耗尽（早于重置）`,
  paceTightSub: (pct) => `按当前平均速度重置时预计仅剩 ${pct}%`,
  paceTightZeroSub: '按当前平均速度重置前接近用尽',
  paceIdleSub: '周期刚开始，暂不预估剩余额度',
  paceOkSub: (pct) => `按当前平均速度可撑至重置，预计剩余 ${pct}%`,
  sharedModelsAria: (n, list) => `共享模型共 ${n} 个：${list}`,
  sharedModelsHead: (n) => `共享模型（${n}）`,
  sharedModelsTitle: (list) => `共享模型：${list}`,
  cachePopSessionTitle: '全会话缓存命中率',
  cachePopRecentTitle: '近期缓存命中率',
  cachePopRatioLabel: '命中 / 总输入',
  cachePopAddedLabel: '新增未命中',
  cachePopWriteLabel: '缓存写入',
  cachePopLatestReqLabel: '最近 1 次请求',
  cachePopLatestReqVal: (pct, fresh) => `${pct}${METRIC_GAP}新增 ${fresh}`,
  cachePopNoteOk: '复用历史前缀，命中越高越省额度、响应越快。',
  cachePopNoteWarn: '命中偏低（<50%），可能因前缀变动、切换模型或刚压缩会话触发重算。',
  speedPopTitle: '模型输出速率',
  speedPopLatestLabel: '最近一次',
  speedPopSessionAvgLabel: '全会话平均速度',
  speedPopRecentAvgLabel: '近期平均速度',
  speedPopTtftLabel: '平均首字延迟',
  speedPopNote: '仅统计当前模型流式耗时 ≥ 1s 的有效输出，排除极短工具调用波动。',
  sparkTitle: '近期吞吐走势',
  sparkSummary: (avg, peak, ttft) =>
    ttft ? `平均 ${avg}${METRIC_GAP}峰值 ${peak}${METRIC_GAP}首字延迟 ${ttft}` : `平均 ${avg}${METRIC_GAP}峰值 ${peak}`,
  ctxTitle: '当前会话上下文',
  ctxCompactedChip: (n) => `已压缩 ${n} 次`,
  ctxCompactedTitle: (n) => `本会话已累计压缩 ${n} 次`,
  ctxCompactedPendingNote: '自上次回复后已压缩，下一次回复后更新计数。',
  ctxSuggestCompact: '建议 /compact',
  ctxWarnHigh: '较高',
  ctxCatSegTitle: (label, tok, pct, detail) =>
    `${label}：${tok}（${pct}%）${detail ? `；${detail}` : ''}`,
  ctxCatLegendTitle: (text, pct) => `${text}（占窗口 ${pct}%）`,
  ctxRemaining: (rem) => `剩余 ${rem}`,
  window5h: '5 小时窗口',
  window7d: '7 天窗口',
  window5hShort: '5 小时',
  window7dShort: '7 天',
  currentBadge: '当前',
  otherPoolsTitle: '其他模型池',
  otherPoolsCount: (n) => `${n} 组`,
  accountBtnTitle: '打开 Antigravity 账号与额度设置',
  accountBtnLabel: '查看账号与额度',
  updateFailed: '更新失败',
  updateAvailableVer: (v) => `发现新版本 v${v}`,
  updateAvailable: '发现新版本',
  updateCurrentVer: (v) => `当前 v${v}`,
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
  updateNotesMore: (n) => `其余 ${n} 项更新详见设置页`,
};

export function getToolbarStrings(locale: UiLocale): ToolbarStrings {
  return locale === 'zh' ? ZH_STRINGS : EN_STRINGS;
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

function getPoolLevel(group: QuotaGroup): QuotaLevel {
  const entries: QuotaBucket[] = [];
  if (group.fiveHour) entries.push(group.fiveHour);
  if (group.weekly) entries.push(group.weekly);
  if (entries.length === 0) return 'ok';
  const nonDisabled = entries.filter((b) => !b.disabled);
  const src = nonDisabled.length > 0 ? nonDisabled : entries;
  const minPct = src.reduce((min, b) => Math.min(min, b.pct), 100);
  return classifyQuotaLevel(minPct, nonDisabled.length === 0);
}

function getTightestBucket(group: QuotaGroup): QuotaBucket | null {
  const entries: QuotaBucket[] = [];
  if (group.fiveHour) entries.push(group.fiveHour);
  if (group.weekly) entries.push(group.weekly);
  if (entries.length === 0) return null;
  const nonDisabled = entries.filter((b) => !b.disabled);
  const src = nonDisabled.length > 0 ? nonDisabled : entries;
  return src.reduce((tight, b) => (b.pct < tight.pct ? b : tight));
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
  if (phase === 'running') {
    return (
      `<svg class="agt-act-icon is-spinning" viewBox="0 0 16 16" fill="none" ` +
      `stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">` +
      `<path d="M13.5 8a5.5 5.5 0 1 1-2.1-4.32" />` +
      `</svg>`
    );
  }
  if (icon === 'compact') {
    return (
      `<svg class="agt-act-icon" viewBox="0 0 16 16" fill="none" ` +
      `stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
      `<path d="M8 2.25v3.75m0 0L5.75 3.75M8 6l2.25-2.25" />` +
      `<path d="M3 8h10" />` +
      `<path d="M8 13.75V10m0 0-2.25 2.25M8 10l2.25 2.25" />` +
      `</svg>`
    );
  }
  return (
    `<svg class="agt-act-icon" viewBox="0 0 16 16" fill="none" ` +
    `stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
    `<path d="M8 2.75l1.35 3.9 3.9 1.35-3.9 1.35L8 13.25l-1.35-3.9-3.9-1.35 3.9-1.35L8 2.75z" />` +
    `</svg>`
  );
}

function renderQuotaTriggerParts(group: QuotaGroup, s: ToolbarStrings): string {
  const parts: string[] = [];
  if (group.fiveHour) {
    const b = group.fiveHour;
    const lvl = classifyQuotaLevel(b.pct, b.disabled);
    const valPct = Math.max(0, Math.min(100, b.remainingFraction * 100)).toFixed(2);
    parts.push(
      `<span class="agt-toolbar-item" data-level="${lvl}"${b.disabled ? ' data-disabled="true"' : ''}>` +
        `<span class="agt-toolbar-lbl">${escHtml(s.window5hShort)}</span>` +
        `<span class="agt-toolbar-val" data-agt-roll-key="tb-bar:quota:5h" data-agt-roll-val="${valPct}">${formatQuotaPct(b.remainingFraction)}</span>` +
        `</span>`
    );
  }
  if (group.weekly) {
    const b = group.weekly;
    const lvl = classifyQuotaLevel(b.pct, b.disabled);
    const valPct = Math.max(0, Math.min(100, b.remainingFraction * 100)).toFixed(2);
    parts.push(
      `<span class="agt-toolbar-item" data-level="${lvl}"${b.disabled ? ' data-disabled="true"' : ''}>` +
        `<span class="agt-toolbar-lbl">${escHtml(s.window7dShort)}</span>` +
        `<span class="agt-toolbar-val" data-agt-roll-key="tb-bar:quota:7d" data-agt-roll-val="${valPct}">${formatQuotaPct(b.remainingFraction)}</span>` +
        `</span>`
    );
  }
  return parts.join('');
}

function resolvePrimaryTps(perf: SessionPerfSnapshot): number | null {
  return perf.latestTps ?? perf.avgTps;
}

function formatPerfRateTitle(perf: SessionPerfSnapshot, s: ToolbarStrings): string {
  const primary = resolvePrimaryTps(perf);
  if (primary === null) return '';
  const isSession = perf.scope === 'session';
  const parts = [s.perfLatest(primary.toFixed(1))];
  if (perf.avgTps !== null && (perf.rateSamples > 1 || (isSession && perf.cacheRequests > 1))) {
    parts.push(isSession ? s.perfSessionAvg(perf.avgTps.toFixed(1)) : s.perfAvg(perf.avgTps.toFixed(1)));
  }
  if (perf.avgTtftSec !== null) {
    parts.push(s.perfTtft(formatDurationSec(perf.avgTtftSec)));
  }
  if (perf.rateSamples > 0) {
    parts.push(
      isSession ? s.perfSessionRateSamples(perf.rateSamples) : s.perfRateSamples(perf.rateSamples)
    );
  }
  return parts.join(s.listSep);
}

function formatPerfCacheTitle(perf: SessionPerfSnapshot, s: ToolbarStrings): string {
  if (perf.cacheHitRate === null) return '';
  const isSession = perf.scope === 'session';
  const pct = formatCacheHitPct(perf.cacheHitRate * 100);
  const parts = [
    s.perfCacheHit(pct),
    s.perfCacheRatio(formatTokenCount(perf.cacheReadTokens), formatTokenCount(perf.totalInputTokens)),
  ];
  if (perf.uncachedInputTokens > 0) {
    parts.push(s.perfAdded(formatTokenCount(perf.uncachedInputTokens)));
  }
  if (perf.cacheWriteTokens > 0) {
    parts.push(s.perfWrite(formatTokenCount(perf.cacheWriteTokens)));
  }
  parts.push(
    isSession
      ? s.perfSessionCacheRequests(perf.cacheRequests)
      : s.perfCacheRequests(perf.cacheRequests)
  );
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

function renderCachePopoverHtml(
  perf: SessionPerfSnapshot,
  latestCache: LatestInputCacheBreakdown | null | undefined,
  s: ToolbarStrings
): string {
  const isSession = perf.scope === 'session';
  const title = isSession ? s.cachePopSessionTitle : s.cachePopRecentTitle;
  const badge = isSession
    ? s.perfSessionCacheRequests(perf.cacheRequests)
    : s.perfCacheRequests(perf.cacheRequests);
  const ratioText = `${formatTokenCount(perf.cacheReadTokens)} / ${formatTokenCount(perf.totalInputTokens)}`;

  const rows: string[] = [
    `<div class="agt-ctx-pop-row">` +
      `<span class="agt-ctx-pop-rk">${escHtml(s.cachePopRatioLabel)}</span>` +
      `<span class="agt-ctx-pop-rv agt-ctx-pop-rv-strong">${escHtml(ratioText)}</span>` +
      `</div>`,
  ];
  if (perf.uncachedInputTokens > 0) {
    rows.push(
      `<div class="agt-ctx-pop-row">` +
        `<span class="agt-ctx-pop-rk">${escHtml(s.cachePopAddedLabel)}</span>` +
        `<span class="agt-ctx-pop-rv">${escHtml(formatTokenCount(perf.uncachedInputTokens))}</span>` +
        `</div>`
    );
  }
  if (perf.cacheWriteTokens > 0) {
    rows.push(
      `<div class="agt-ctx-pop-row">` +
        `<span class="agt-ctx-pop-rk">${escHtml(s.cachePopWriteLabel)}</span>` +
        `<span class="agt-ctx-pop-rv">${escHtml(formatTokenCount(perf.cacheWriteTokens))}</span>` +
        `</div>`
    );
  }
  if (latestCache && latestCache.totalTokens > 0) {
    const latestPct = formatCacheHitPct(latestCache.cacheHitPct);
    const latestFresh = formatTokenCount(latestCache.freshInputTokens);
    rows.push(
      `<div class="agt-ctx-pop-row">` +
        `<span class="agt-ctx-pop-rk">${escHtml(s.cachePopLatestReqLabel)}</span>` +
        `<span class="agt-ctx-pop-rv">${escHtml(s.cachePopLatestReqVal(latestPct, latestFresh))}</span>` +
        `</div>`
    );
  }

  const toneAttr = perf.cacheWarn ? ' data-tone="warn"' : '';
  const note = perf.cacheWarn ? s.cachePopNoteWarn : s.cachePopNoteOk;

  return (
    `<div class="agt-ctx-pop" role="tooltip">` +
    `<span class="agt-ctx-pop-arrow" aria-hidden="true"></span>` +
    `<div class="agt-ctx-pop-head">` +
    `<span class="agt-ctx-pop-title">${escHtml(title)}</span>` +
    `<span class="agt-ctx-pop-badge"${toneAttr}>${escHtml(badge)}</span>` +
    `</div>` +
    `<div class="agt-ctx-pop-rows">${rows.join('')}</div>` +
    `<div class="agt-ctx-pop-note"${toneAttr}>${escHtml(note)}</div>` +
    `</div>`
  );
}

function renderSpeedPopoverHtml(perf: SessionPerfSnapshot, primaryTps: number, s: ToolbarStrings): string {
  const isSession = perf.scope === 'session';
  const badge =
    perf.rateSamples > 0
      ? isSession
        ? s.perfSessionRateSamples(perf.rateSamples)
        : s.perfRateSamples(perf.rateSamples)
      : '';

  const rows: string[] = [
    `<div class="agt-ctx-pop-row">` +
      `<span class="agt-ctx-pop-rk">${escHtml(s.speedPopLatestLabel)}</span>` +
      `<span class="agt-ctx-pop-rv agt-ctx-pop-rv-strong">${escHtml(`${primaryTps.toFixed(1)} tok/s`)}</span>` +
      `</div>`,
  ];
  if (perf.avgTps !== null && (perf.rateSamples > 1 || (isSession && perf.cacheRequests > 1))) {
    const avgLabel = isSession ? s.speedPopSessionAvgLabel : s.speedPopRecentAvgLabel;
    rows.push(
      `<div class="agt-ctx-pop-row">` +
        `<span class="agt-ctx-pop-rk">${escHtml(avgLabel)}</span>` +
        `<span class="agt-ctx-pop-rv">${escHtml(`${perf.avgTps.toFixed(1)} tok/s`)}</span>` +
        `</div>`
    );
  }
  if (perf.avgTtftSec !== null) {
    rows.push(
      `<div class="agt-ctx-pop-row">` +
        `<span class="agt-ctx-pop-rk">${escHtml(s.speedPopTtftLabel)}</span>` +
        `<span class="agt-ctx-pop-rv">${escHtml(formatDurationSec(perf.avgTtftSec))}</span>` +
        `</div>`
    );
  }

  return (
    `<div class="agt-ctx-pop agt-ctx-pop-speed" role="tooltip">` +
    `<span class="agt-ctx-pop-arrow" aria-hidden="true"></span>` +
    `<div class="agt-ctx-pop-head">` +
    `<span class="agt-ctx-pop-title">${escHtml(s.speedPopTitle)}</span>` +
    (badge ? `<span class="agt-ctx-pop-badge">${escHtml(badge)}</span>` : '') +
    `</div>` +
    `<div class="agt-ctx-pop-rows">${rows.join('')}</div>` +
    `<div class="agt-ctx-pop-note">${escHtml(s.speedPopNote)}</div>` +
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
      s.ariaContext(pctLabel, formatTokenCount(context.usedTokens), formatTokenCount(context.maxTokens))
    );
    if (context.perf) {
      const perfParts: string[] = [];
      if (context.perf.cacheHitRate !== null) {
        perfParts.push(s.ariaCache(formatCacheHitPct(context.perf.cacheHitRate * 100)));
      }
      const tps = resolvePrimaryTps(context.perf);
      if (tps !== null) {
        perfParts.push(s.ariaSpeed(formatTps(tps)));
      }
      if (perfParts.length > 0) sections.push(perfParts.join(s.listSep));
    }
  }
  if (group) {
    const parts: string[] = [];
    if (group.fiveHour) parts.push(`${s.window5hShort} ${formatQuotaPct(group.fiveHour.remainingFraction)}`);
    if (group.weekly) parts.push(`${s.window7dShort} ${formatQuotaPct(group.weekly.remainingFraction)}`);
    sections.push(s.ariaQuota(group.shortLabel, parts.join(s.listSep)));
  }
  if (updateVersion) {
    sections.push(s.ariaUpdate(updateVersion));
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
  return s.syncAt(`${pad2(d.getHours())}:${pad2(d.getMinutes())}`);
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
    : s.quotaResetIn(cd);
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

  if (!budget.canEstimateFull || budget.estimatedFullUsd === null) {
    return (
      `<div class="agt-quota-budget">` +
      `<span class="agt-quota-budget-left">${escHtml(s.budgetUsedLabel)} <b class="agt-quota-budget-val"${spentRollAttrs}>${escHtml(spentText)}</b>` +
      `<span class="agt-quota-budget-tok"${tokRollAttrs}>${escHtml(tokText)}</span></span>` +
      `<span class="agt-quota-budget-right agt-quota-budget-muted">${escHtml(s.budgetLowThresholdShort)}</span>` +
      `</div>`
    );
  }

  const fullText = `≈${formatBudgetCurrency(budget.estimatedFullUsd, currency)}`;
  const fullRollAttrs = rollKey
    ? ` data-agt-roll-key="${escHtml(`${rollKey}:full`)}" data-agt-roll-val="${budget.estimatedFullUsd}"`
    : '';
  return (
    `<div class="agt-quota-budget">` +
    `<span class="agt-quota-budget-left">${escHtml(s.budgetUsedLabel)} <b class="agt-quota-budget-val"${spentRollAttrs}>${escHtml(spentText)}</b>` +
    `<span class="agt-quota-budget-tok"${tokRollAttrs}>${escHtml(tokText)}</span></span>` +
    `<span class="agt-quota-budget-right">${escHtml(s.budgetFullLabel)} <b class="agt-quota-budget-val"${fullRollAttrs}>${escHtml(fullText)}</b></span>` +
    `</div>`
  );
}

function renderQuotaPaceBudgetDetails(
  budget: QuotaBudgetEstimate | null,
  currency: CurrencyConfig,
  s: ToolbarStrings
): string {
  if (!budget) return '';
  const approx = budget.costEstimated ? '≈' : '';
  const spentText = `${approx}${formatBudgetCurrency(budget.spentUsd, currency)}`;
  const tokText = formatTelemetryTokens(budget.spentTokens);
  const reqText = s.paceReqCount(budget.requestCount);

  const rows: string[] = [
    `<div class="agt-quota-pace-row">` +
      `<span class="agt-quota-pace-rk">${escHtml(s.paceWindowSpent)}</span>` +
      `<span class="agt-quota-pace-rv">${escHtml(`${spentText}${METRIC_GAP}${tokText}${METRIC_GAP}${reqText}`)}</span>` +
      `</div>`,
  ];

  if (budget.canEstimateFull && budget.estimatedFullUsd !== null) {
    const fullStr = `≈${formatBudgetCurrency(budget.estimatedFullUsd, currency)}`;
    const remStr =
      budget.estimatedRemainingUsd !== null
        ? s.paceRemainingParen(formatBudgetCurrency(budget.estimatedRemainingUsd, currency))
        : '';
    rows.push(
      `<div class="agt-quota-pace-row">` +
        `<span class="agt-quota-pace-rk">${escHtml(s.paceProjectedFullRem)}</span>` +
        `<b class="agt-quota-pace-rv">${escHtml(`${fullStr}${remStr}`)}</b>` +
        `</div>`
    );
    if (budget.estimatedFullTokens !== null) {
      rows.push(
        `<div class="agt-quota-pace-row">` +
          `<span class="agt-quota-pace-rk">${escHtml(s.paceProjectedTokens)}</span>` +
          `<span class="agt-quota-pace-rv">${escHtml(
            s.paceProjectedTokensVal(formatTelemetryTokens(budget.estimatedFullTokens), budget.usedPct)
          )}</span>` +
          `</div>`
      );
    }
  } else {
    rows.push(
      `<div class="agt-quota-pace-note">${escHtml(s.paceLowThresholdNote)}</div>`
    );
  }

  return `<div class="agt-quota-pace-budget">${rows.join('')}</div>`;
}

function renderQuotaPaceOverlay(
  bucket: QuotaBucket,
  pacing: QuotaPacing | null,
  budget: QuotaBudgetEstimate | null,
  currency: CurrencyConfig,
  s: ToolbarStrings
): string {
  if (!pacing && !budget) return '';
  const markPct = pacing
    ? Math.max(QUOTA_PACE_MIN_MARK_PCT, Math.min(QUOTA_PACE_MAX_MARK_PCT, pacing.timeLeftPct))
    : 50;
  const leftStr = pacing ? `${markPct.toFixed(1)}%` : '50%';
  let paceHeadHtml = '';
  let aria = '';

  if (pacing) {
    const headlineTimePct = Math.max(1, Math.min(99, Math.round(pacing.timeLeftPct)));
    const headline = s.paceHeadline(
      headlineTimePct,
      formatQuotaPct(bucket.remainingFraction)
    );
    let sub: string;
    if (pacing.status === 'exhaust') {
      const eta =
        pacing.exhaustInMs !== null && pacing.exhaustInMs >= 60_000
          ? formatQuotaDuration(pacing.exhaustInMs)
          : s.paceUnderMin;
      sub = s.paceExhaustSub(eta);
    } else if (pacing.status === 'tight') {
      sub = pacing.projectedEndPct > 0 ? s.paceTightSub(pacing.projectedEndPct) : s.paceTightZeroSub;
    } else if (pacing.status === 'idle') {
      sub = s.paceIdleSub;
    } else {
      sub = s.paceOkSub(pacing.projectedEndPct);
    }
    aria = `${headline}${s.listSep}${sub}`;
    paceHeadHtml =
      `<div class="agt-quota-pace-head">${escHtml(headline)}</div>` +
      `<div class="agt-quota-pace-sub">${escHtml(sub)}</div>`;
  }

  const budgetHtml = renderQuotaPaceBudgetDetails(budget, currency, s);
  const hitMarkHtml = pacing
    ? `<span class="agt-quota-pace-hit" style="left:${leftStr}" tabindex="0" aria-label="${escHtml(aria)}">` +
      `<span class="agt-quota-pace-mark" data-pace="${pacing.status}"></span>` +
      `</span>`
    : '';

  return (
    hitMarkHtml +
    `<span class="agt-quota-pace-arrow" style="left:${leftStr}" aria-hidden="true"></span>` +
    `<div class="agt-quota-pace-pop" style="--agt-pace-x:${leftStr}" role="tooltip">` +
    paceHeadHtml +
    budgetHtml +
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
  const paceHtml = renderQuotaPaceOverlay(bucket, pacing, budget, currency, s);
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

function renderModelFooter(models: string[], s: ToolbarStrings): string {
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

  const listItems = models
    .map((m) => `<div class="agt-quota-models-pop-item">${escHtml(m)}</div>`)
    .join('');
  const extra =
    `<span class="agt-quota-model-more-wrap">` +
    `<span class="agt-quota-model-tag agt-quota-model-more" tabindex="0" aria-label="${escHtml(s.sharedModelsAria(models.length, models.join(s.enumSep)))}">+${overflow}</span>` +
    `<span class="agt-quota-models-arrow" aria-hidden="true"></span>` +
    `<div class="agt-quota-models-pop" role="tooltip">` +
    `<div class="agt-quota-models-pop-head">${escHtml(s.sharedModelsHead(models.length))}</div>` +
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
      `<span class="agt-ctx-chip" data-kind="compacted" data-agt-roll-key="tb:ctx-compactions" data-agt-roll-val="${compactionCount}" title="${escHtml(s.ctxCompactedTitle(compactionCount))}">${escHtml(s.ctxCompactedChip(compactionCount))}</span>`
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
            const tip = s.ctxCatSegTitle(cat.label, formatTokenCount(cat.tokens), catPct, detail);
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
      const tip = s.ctxCatLegendTitle(detail || cat.label, catPct);
      return (
        `<span class="agt-ctx-leg-item" data-cat-row="${cat.key}" title="${escHtml(tip)}">` +
        `<span class="agt-ctx-leg-dot" data-cat="${cat.key}"></span>` +
        `<span class="agt-ctx-leg-lbl">${escHtml(cat.label)}</span>` +
        `<b class="agt-ctx-leg-val" data-agt-roll-key="tb:cat:${cat.key}" data-agt-roll-val="${cat.tokens}">${escHtml(formatTokenCount(cat.tokens))}</b>` +
        `<span class="agt-ctx-leg-pct" data-agt-roll-key="tb:cat-pct:${cat.key}" data-agt-roll-val="${catPct}">${catPct}%</span>` +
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

  const summaryMeta = `${narrowMeta}${METRIC_GAP}${s.ctxRemaining(formatTokenCount(context.remainingTokens))}`;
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
      summaryMeta: s.sparkSummary(avgVal, peakVal, ttftVal),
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
  const h5 = group.fiveHour;
  const d7 = group.weekly;
  const h5Lvl = h5 ? classifyQuotaLevel(h5.pct, h5.disabled) : 'ok';
  const d7Lvl = d7 ? classifyQuotaLevel(d7.pct, d7.disabled) : 'ok';
  const titleHint =
    group.models.length > 0
      ? ` title="${escHtml(s.sharedModelsTitle(group.models.join(s.enumSep)))}"`
      : '';

  const numParts: string[] = [];
  if (h5) {
    const valPct = Math.max(0, Math.min(100, h5.remainingFraction * 100)).toFixed(2);
    numParts.push(
      `<span class="agt-quota-pstat" data-level="${h5Lvl}"${h5.disabled ? ' data-disabled="true"' : ''}>` +
        `<span>${escHtml(s.window5hShort)}</span><b data-agt-roll-key="${escHtml(`tb:quota:${group.shortLabel}:5h`)}" data-agt-roll-val="${valPct}">${formatQuotaPct(h5.remainingFraction)}</b>` +
        `</span>`
    );
  }
  if (d7) {
    const valPct = Math.max(0, Math.min(100, d7.remainingFraction * 100)).toFixed(2);
    numParts.push(
      `<span class="agt-quota-pstat" data-level="${d7Lvl}"${d7.disabled ? ' data-disabled="true"' : ''}>` +
        `<span>${escHtml(s.window7dShort)}</span><b data-agt-roll-key="${escHtml(`tb:quota:${group.shortLabel}:7d`)}" data-agt-roll-val="${valPct}">${formatQuotaPct(d7.remainingFraction)}</b>` +
        `</span>`
    );
  }

  const barParts: string[] = [];
  if (h5) {
    const w = Math.max(0, Math.min(100, h5.remainingFraction * 100));
    barParts.push(
      `<div class="agt-quota-mini-track" data-level="${h5Lvl}"${h5.disabled ? ' data-disabled="true"' : ''}>` +
        `<div class="agt-quota-mini-fill" style="width:${w.toFixed(1)}%"></div>` +
        `</div>`
    );
  }
  if (d7) {
    const w = Math.max(0, Math.min(100, d7.remainingFraction * 100));
    barParts.push(
      `<div class="agt-quota-mini-track" data-level="${d7Lvl}"${d7.disabled ? ' data-disabled="true"' : ''}>` +
        `<div class="agt-quota-mini-fill" style="width:${w.toFixed(1)}%"></div>` +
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
      : '') +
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
      renderModelFooter(active.models, s) +
      `</div>` +
      `</div>` +
      renderAccountShortcutRow(s)
    );
  }

  const leftCol =
    `<div class="agt-quota-col agt-quota-col-left" data-active="true">` +
    `<div class="agt-quota-col-head">` +
    `<div class="agt-quota-head-left">` +
    `<span class="agt-quota-dot" data-level="${activeLvl}"></span>` +
    `<span class="agt-toolbar-title">${escHtml(active.shortLabel)}</span>` +
    `<span class="agt-quota-badge">${escHtml(s.currentBadge)}</span>` +
    `</div>` +
    (modelLabel ? `<span class="agt-quota-model" title="${escHtml(modelLabel)}">${escHtml(modelLabel)}</span>` : '') +
    `</div>` +
    `<div class="agt-quota-col-body">` +
    `<div class="agt-quota-meters">${activeMeters}</div>` +
    renderModelFooter(active.models, s) +
    `</div>` +
    `</div>`;

  if (others.length === 1) {
    // Keep host pool order fixed so columns never swap when switching models; only the badge moves.
    const renderPoolCol = (group: QuotaGroup, side: 'left' | 'right', isActive: boolean): string => {
      const lvl = getPoolLevel(group);
      const meters = renderGroupMeters(group);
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
        renderModelFooter(group.models, s) +
        `</div>` +
        `</div>`
      );
    };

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
    `<span class="agt-quota-count">${escHtml(s.otherPoolsCount(others.length))}</span>` +
    `</div>` +
    (showSyncControls ? renderSyncControls(lastFetchAt, nowMs, syncStatus, locale, s) : '') +
    `</div>` +
    `<div class="agt-quota-col-body">` +
    `<div class="agt-quota-pool-stack">${others.map((g) => renderCompactPoolRow(g, nowMs, s)).join('')}</div>` +
    `</div>` +
    `</div>`;

  return `<div class="agt-quota-grid">${leftCol}${rightCol}</div>${renderAccountShortcutRow(s)}`;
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

  if (hasError) {
    return {
      tone: 'error',
      pulse: false,
      titleText: updateUi?.error || s.updateFailed,
      metaText: '',
      barPct: prog?.barPct ?? 40,
      showBar: Boolean(prog),
    };
  }

  if (prog && (applying || prog.stage === 'done')) {
    const targetVer = prog.targetVersion || latest;
    if (prog.stage === 'manifest') {
      return {
        tone: 'running',
        pulse: true,
        titleText: s.updateStageManifest,
        metaText: '',
        barPct: null,
        showBar: true,
      };
    }
    if (prog.stage === 'downloading') {
      const metaText =
        prog.totalBytes && prog.totalBytes > 0
          ? `${formatUpdateBytes(prog.receivedBytes)} / ${formatUpdateBytes(prog.totalBytes)}`
          : prog.receivedBytes > 0
            ? formatUpdateBytes(prog.receivedBytes)
            : '';
      return {
        tone: 'running',
        pulse: true,
        titleText: s.updateStageDownload(targetVer, prog.downloadPct),
        metaText,
        barPct: prog.barPct,
        showBar: true,
      };
    }
    if (prog.stage === 'verifying') {
      return {
        tone: 'running',
        pulse: true,
        titleText: s.updateStageVerify,
        metaText: 'SHA-256',
        barPct: prog.barPct ?? 88,
        showBar: true,
      };
    }
    if (prog.stage === 'deploying') {
      return {
        tone: 'running',
        pulse: true,
        titleText: s.updateStageDeploy,
        metaText: `${prog.barPct ?? 96}%`,
        barPct: prog.barPct ?? 96,
        showBar: true,
      };
    }
    if (prog.stage === 'done') {
      if (updateUi?.reloadTimedOut) {
        return {
          tone: 'error',
          pulse: false,
          titleText: s.updateStageReloadTimeout(targetVer),
          metaText: s.updateReloadTimeoutMeta,
          barPct: 100,
          showBar: true,
        };
      }
      return {
        tone: 'done',
        pulse: false,
        titleText: s.updateStageDone(targetVer),
        metaText: '100%',
        barPct: 100,
        showBar: true,
      };
    }
  }

  if (applying) {
    return {
      tone: 'running',
      pulse: true,
      titleText: s.updateStageManifest,
      metaText: '',
      barPct: null,
      showBar: true,
    };
  }

  if (prog?.stage === 'error') {
    return {
      tone: 'error',
      pulse: false,
      titleText: formatUpdateErrorMessage(prog.error, locale, 'apply'),
      metaText: '',
      barPct: prog.barPct ?? 40,
      showBar: true,
    };
  }

  return {
    tone: 'idle',
    pulse: false,
    titleText: latest ? s.updateAvailableVer(latest) : s.updateAvailable,
    metaText: current ? s.updateCurrentVer(current) : '',
    barPct: null,
    showBar: false,
  };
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
        ? `<div class="agt-update-notes-more">${escHtml(s.updateNotesMore(remainingCount))}</div>`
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
