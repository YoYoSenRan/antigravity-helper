import type { QuickActionIcon, ResolvedQuickAction } from '../../shared/actions.ts';
import type { ThemeConfig } from '../../shared/config.ts';
import {
  formatContextPct,
  formatDurationSec,
  formatTokenCount,
  formatTps,
  type ContextSnapshot,
  type LatestInputCacheBreakdown,
  type SessionPerfSnapshot,
} from '../../shared/context.ts';
import {
  buildQuotaBucketKey,
  classifyQuotaLevel,
  computeQuotaBudgetEstimate,
  computeQuotaPacing,
  formatQuotaCountdown,
  formatQuotaDuration,
  formatQuotaResetClock,
  type QuotaBucket,
  type QuotaBudgetEstimate,
  type QuotaGroup,
  type QuotaLevel,
  type QuotaPacing,
  type QuotaUsageSnapshot,
} from '../../shared/quota.ts';
import { shouldShowToolbarUpdateNotice, type UpdateStatusSnapshot } from '../../shared/rpc.ts';
import { formatCostUsd, formatTelemetryTokens } from '../../shared/telemetry.ts';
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
}

function escHtml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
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

function renderQuotaTriggerParts(group: QuotaGroup): string {
  const parts: string[] = [];
  if (group.fiveHour) {
    const b = group.fiveHour;
    const lvl = classifyQuotaLevel(b.pct, b.disabled);
    parts.push(
      `<span class="agt-toolbar-item" data-level="${lvl}"${b.disabled ? ' data-disabled="true"' : ''}>` +
        `<span class="agt-toolbar-lbl">5h</span>` +
        `<span class="agt-toolbar-val">${b.pct}%</span>` +
        `</span>`
    );
  }
  if (group.weekly) {
    const b = group.weekly;
    const lvl = classifyQuotaLevel(b.pct, b.disabled);
    parts.push(
      `<span class="agt-toolbar-item" data-level="${lvl}"${b.disabled ? ' data-disabled="true"' : ''}>` +
        `<span class="agt-toolbar-lbl">7d</span>` +
        `<span class="agt-toolbar-val">${b.pct}%</span>` +
        `</span>`
    );
  }
  return parts.join(`<span class="agt-toolbar-sep" aria-hidden="true">·</span>`);
}

function resolvePrimaryTps(perf: SessionPerfSnapshot): number | null {
  return perf.latestTps ?? perf.avgTps;
}

function formatPerfRateTitle(perf: SessionPerfSnapshot): string {
  const primary = resolvePrimaryTps(perf);
  if (primary === null) return '';
  const parts = [`最近 ${primary.toFixed(1)} tok/s`];
  if (perf.avgTps !== null && perf.rateSamples > 1) {
    parts.push(`近期均速 ${perf.avgTps.toFixed(1)} tok/s`);
  }
  if (perf.avgTtftSec !== null) {
    parts.push(`首字 ${formatDurationSec(perf.avgTtftSec)}`);
  }
  parts.push(`近 ${perf.rateSamples} 次有效输出`);
  return parts.join(' · ');
}

function formatPerfCacheTitle(perf: SessionPerfSnapshot): string {
  if (perf.cacheHitRate === null) return '';
  const pct = (perf.cacheHitRate * 100).toFixed(1);
  const parts = [
    `缓存命中 ${pct}%`,
    `命中 ${formatTokenCount(perf.cacheReadTokens)} / 总输入 ${formatTokenCount(perf.totalInputTokens)}`,
  ];
  if (perf.uncachedInputTokens > 0) {
    parts.push(`新增 ${formatTokenCount(perf.uncachedInputTokens)}`);
  }
  if (perf.cacheWriteTokens > 0) {
    parts.push(`写入 ${formatTokenCount(perf.cacheWriteTokens)}`);
  }
  parts.push(`近 ${perf.cacheRequests} 次请求`);
  return parts.join(' · ');
}

function renderPerfTriggerParts(perf: SessionPerfSnapshot | null): string {
  if (!perf) return '';
  const parts: string[] = [];
  if (perf.cacheHitRate !== null) {
    const pct = Math.round(perf.cacheHitRate * 100);
    parts.push(
      `<span class="agt-toolbar-perf-item"${perf.cacheWarn ? ' data-warn="true"' : ''}>` +
        `<span class="agt-toolbar-lbl">缓存</span>` +
        `<span class="agt-toolbar-val">${pct}%</span>` +
        `</span>`
    );
  }
  const tps = resolvePrimaryTps(perf);
  if (tps !== null) {
    parts.push(
      `<span class="agt-toolbar-perf-item">` +
        `<span class="agt-toolbar-val">${formatTps(tps)}</span>` +
        `<span class="agt-toolbar-lbl">tok/s</span>` +
        `</span>`
    );
  }
  return parts.join(`<span class="agt-toolbar-perf-sep" aria-hidden="true">·</span>`);
}

function renderContextPerfInline(perf: SessionPerfSnapshot | null): string {
  if (!perf) return '';
  const parts: string[] = [];
  if (perf.cacheHitRate !== null) {
    const pct = Math.round(perf.cacheHitRate * 100);
    const tip = formatPerfCacheTitle(perf);
    parts.push(
      `<span class="agt-ctx-perf-item"${perf.cacheWarn ? ' data-warn="true"' : ''} title="${escHtml(tip)}">` +
        `<span class="agt-ctx-perf-lbl">缓存</span>` +
        `<b class="agt-ctx-perf-val">${pct}%</b>` +
        `</span>`
    );
  }
  const tps = resolvePrimaryTps(perf);
  if (tps !== null) {
    const tip = formatPerfRateTitle(perf);
    parts.push(
      `<span class="agt-ctx-perf-item" title="${escHtml(tip)}">` +
        `<b class="agt-ctx-perf-val">${formatTps(tps)}</b>` +
        `<span class="agt-ctx-perf-lbl">tok/s</span>` +
        `</span>`
    );
  }
  if (parts.length === 0) return '';
  return `<span class="agt-ctx-perf">${parts.join(`<span class="agt-ctx-perf-sep" aria-hidden="true">·</span>`)}</span>`;
}

export function renderTriggerHtml(
  group: QuotaGroup | null,
  context: ContextSnapshot | null,
  hasUpdateNotice = false
): string {
  const dotHtml = hasUpdateNotice
    ? `<span class="agt-toolbar-update-dot" aria-hidden="true"></span>`
    : '';
  if (context) {
    const pctLabel = formatContextPct(context.pctExact ?? context.pct);
    const ctxHtml =
      buildGaugeSvg(context.pct, context.level) +
      `<span class="agt-toolbar-ctx" data-level="${context.level}">${pctLabel}</span>`;
    const quotaHtml = group
      ? `<span class="agt-toolbar-divider" aria-hidden="true"></span>` +
        `<span class="agt-toolbar-quota">${renderQuotaTriggerParts(group)}</span>`
      : '';
    const perfParts = renderPerfTriggerParts(context.perf ?? null);
    const perfHtml = perfParts
      ? `<span class="agt-toolbar-divider agt-toolbar-perf-divider" aria-hidden="true"></span>` +
        `<span class="agt-toolbar-perf">${perfParts}</span>`
      : '';
    return ctxHtml + quotaHtml + perfHtml + dotHtml;
  }

  if (!group) return '';
  const tight = getTightestBucket(group);
  const overallLevel = tight ? classifyQuotaLevel(tight.pct, tight.disabled) : 'ok';
  return buildGaugeSvg(tight?.pct ?? 100, overallLevel) + renderQuotaTriggerParts(group) + dotHtml;
}

export function formatTriggerAriaLabel(
  group: QuotaGroup | null,
  context: ContextSnapshot | null,
  updateVersion?: string | null
): string {
  const sections: string[] = [];
  if (context) {
    const pctLabel = formatContextPct(context.pctExact ?? context.pct);
    sections.push(
      `上下文 ${pctLabel}（${formatTokenCount(context.usedTokens)} / ${formatTokenCount(context.maxTokens)}）`
    );
    if (context.perf) {
      const perfParts: string[] = [];
      if (context.perf.cacheHitRate !== null) {
        perfParts.push(`缓存 ${Math.round(context.perf.cacheHitRate * 100)}%`);
      }
      const tps = resolvePrimaryTps(context.perf);
      if (tps !== null) {
        perfParts.push(`速率 ${formatTps(tps)} tok/s`);
      }
      if (perfParts.length > 0) sections.push(perfParts.join('，'));
    }
  }
  if (group) {
    const parts: string[] = [];
    if (group.fiveHour) parts.push(`5h ${group.fiveHour.pct}%`);
    if (group.weekly) parts.push(`7d ${group.weekly.pct}%`);
    sections.push(`${group.shortLabel} 额度 ${parts.join('，')}`);
  }
  if (updateVersion) {
    sections.push(`发现新版本 v${updateVersion}`);
  }
  return sections.join('；');
}

export function formatSyncStatusText(
  lastFetchAt: number,
  nowMs: number,
  status: SyncStatusKind
): string {
  if (status === 'loading') return '刷新中…';
  if (status === 'error') return '刷新失败';
  if (status === 'cooldown') return '刚刷新过';
  if (!lastFetchAt) return '未同步';
  if (nowMs - lastFetchAt < 45_000) return '刚刚同步';
  const d = new Date(lastFetchAt);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())} 同步`;
}

function renderSyncControls(lastFetchAt: number, nowMs: number, status: SyncStatusKind): string {
  const loading = status === 'loading';
  const statusAttr = status === 'idle' ? '' : ` data-status="${status}"`;
  const disabledAttr = loading ? ' disabled aria-busy="true"' : '';
  return (
    `<div class="agt-toolbar-sync">` +
    `<span class="agt-toolbar-sync-lbl"${statusAttr}>${escHtml(formatSyncStatusText(lastFetchAt, nowMs, status))}</span>` +
    `<button type="button" class="agt-toolbar-refresh" data-agt-toolbar-cmd="refresh"${disabledAttr} ` +
    `title="${loading ? '正在刷新额度' : '手动刷新额度'}" aria-label="手动刷新额度">` +
    buildRefreshSvg(loading) +
    `</button>` +
    `</div>`
  );
}

export function renderQuickActionButton(
  item: ResolvedQuickAction,
  uiState: ActionUiState | undefined,
  variant: 'inline' | 'footer'
): string {
  const phase: ActionUiPhase = uiState?.phase ?? 'idle';
  const id = item.def.id;
  const busy = phase === 'running';
  const disabled = busy || (phase === 'idle' && !item.state.enabled);

  let labelHtml: string;
  let titleText = item.state.title;
  if (phase === 'running') {
    labelHtml = `<span>${id === 'compact' ? '压缩中…' : '执行中…'}</span>`;
    titleText = id === 'compact' ? '正在执行 /compact' : '正在执行操作';
  } else if (phase === 'error') {
    labelHtml = `<span>${id === 'compact' ? '压缩失败' : '执行失败'}</span>`;
    titleText = uiState?.hint || '执行失败，请重试';
  } else if (phase === 'confirm') {
    labelHtml = `<span>${escHtml(item.state.confirmLabel || '确认执行？')}</span>`;
    titleText = '再次点击确认执行';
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

function formatBucketMeta(bucket: QuotaBucket, nowMs: number): string {
  if (bucket.disabled) return '周限耗尽 · 暂不可用';
  if (bucket.remainingFraction >= 1 && bucket.resetMs === null) return '已满额';
  const cd = formatQuotaCountdown(bucket.resetMs, bucket.remainingFraction, nowMs);
  if (cd === '—') return '已满额';
  const clock = formatQuotaResetClock(bucket.resetMs, bucket.remainingFraction, nowMs);
  return clock ? `${cd} · ${clock}` : `${cd} 后重置`;
}

function formatBudgetUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd < 0) return '--';
  if (usd >= 1000) return `$${Math.round(usd).toLocaleString('en-US')}`;
  if (usd >= 100) return `$${Math.round(usd)}`;
  return formatCostUsd(usd);
}

function renderQuotaBudgetLine(
  bucket: QuotaBucket,
  budget: QuotaBudgetEstimate | null,
  hasQuotaUsage: boolean
): string {
  if (!hasQuotaUsage || bucket.disabled) return '';
  if (bucket.remainingFraction >= 0.995 && !budget) {
    return `<div class="agt-quota-budget"><span class="agt-quota-budget-muted">本窗暂无消耗</span></div>`;
  }
  if (!budget) {
    return `<div class="agt-quota-budget"><span class="agt-quota-budget-muted">本机暂无消耗记录</span></div>`;
  }
  const approx = budget.costEstimated ? '≈' : '';
  const spentText = `${approx}${formatBudgetUsd(budget.spentUsd)}`;
  const tokText = formatTelemetryTokens(budget.spentTokens);

  if (!budget.canEstimateFull || budget.estimatedFullUsd === null) {
    return (
      `<div class="agt-quota-budget">` +
      `<span class="agt-quota-budget-left">已用 <b class="agt-quota-budget-val">${escHtml(spentText)}</b>` +
      `<span class="agt-quota-budget-dot" aria-hidden="true">·</span>${escHtml(tokText)}</span>` +
      `<span class="agt-quota-budget-right agt-quota-budget-muted">已用 &lt;5%，暂不推算满额</span>` +
      `</div>`
    );
  }

  const fullText = `≈${formatBudgetUsd(budget.estimatedFullUsd)}`;
  return (
    `<div class="agt-quota-budget">` +
    `<span class="agt-quota-budget-left">已用 <b class="agt-quota-budget-val">${escHtml(spentText)}</b>` +
    `<span class="agt-quota-budget-dot" aria-hidden="true">·</span>${escHtml(tokText)}</span>` +
    `<span class="agt-quota-budget-right">满额 <b class="agt-quota-budget-val">${escHtml(fullText)}</b></span>` +
    `</div>`
  );
}

function renderQuotaPaceBudgetDetails(budget: QuotaBudgetEstimate | null): string {
  if (!budget) return '';
  const approx = budget.costEstimated ? '≈' : '';
  const spentText = `${approx}${formatBudgetUsd(budget.spentUsd)}`;
  const tokText = formatTelemetryTokens(budget.spentTokens);
  const reqText = `${budget.requestCount.toLocaleString('en-US')} 次`;

  const rows: string[] = [
    `<div class="agt-quota-pace-row">` +
      `<span class="agt-quota-pace-rk">本周期消耗</span>` +
      `<span class="agt-quota-pace-rv">${escHtml(`${spentText} · ${tokText} · ${reqText}`)}</span>` +
      `</div>`,
  ];

  if (budget.canEstimateFull && budget.estimatedFullUsd !== null) {
    const fullStr = `≈${formatBudgetUsd(budget.estimatedFullUsd)}`;
    const remStr =
      budget.estimatedRemainingUsd !== null
        ? `（剩 ≈${formatBudgetUsd(budget.estimatedRemainingUsd)}）`
        : '';
    rows.push(
      `<div class="agt-quota-pace-row">` +
        `<span class="agt-quota-pace-rk">推算满额 / 剩余</span>` +
        `<b class="agt-quota-pace-rv">${escHtml(`${fullStr}${remStr}`)}</b>` +
        `</div>`
    );
    if (budget.estimatedFullTokens !== null) {
      rows.push(
        `<div class="agt-quota-pace-row">` +
          `<span class="agt-quota-pace-rk">推算满额 Token</span>` +
          `<span class="agt-quota-pace-rv">${escHtml(`≈${formatTelemetryTokens(budget.estimatedFullTokens)}（按已用 ${budget.usedPct}% 折算）`)}</span>` +
          `</div>`
      );
    }
  } else {
    rows.push(
      `<div class="agt-quota-pace-note">已用比例低于 5%，待消耗更多后自动推算满额容量</div>`
    );
  }

  return `<div class="agt-quota-pace-budget">${rows.join('')}</div>`;
}

function renderQuotaPaceOverlay(
  bucket: QuotaBucket,
  pacing: QuotaPacing | null,
  budget: QuotaBudgetEstimate | null
): string {
  if (!pacing && !budget) return '';
  const leftStr = pacing ? `${pacing.timeLeftPct.toFixed(1)}%` : '50%';
  let paceHeadHtml = '';
  let aria = '';

  if (pacing) {
    const headline = `剩余时间 ${Math.round(pacing.timeLeftPct)}% · 剩余额度 ${bucket.pct}%`;
    let badge: string;
    let sub: string;
    if (pacing.status === 'exhaust') {
      const eta =
        pacing.exhaustInMs !== null && pacing.exhaustInMs >= 60_000
          ? formatQuotaDuration(pacing.exhaustInMs)
          : '1 分钟内';
      badge = `消耗偏快 ${pacing.paceRatio.toFixed(1)}×`;
      sub = `按当前均速约 ${eta} 后耗尽（早于重置）`;
    } else if (pacing.status === 'tight') {
      badge = `消耗略快 ${pacing.paceRatio.toFixed(1)}×`;
      sub = `按当前均速重置时预计仅剩 ${pacing.projectedEndPct}%`;
    } else if (pacing.status === 'idle') {
      badge = '刚起步';
      sub = '周期刚开始，暂不预估耗尽时间';
    } else {
      badge = '节奏充裕';
      sub = `按当前均速可撑至重置，预计剩 ${pacing.projectedEndPct}%`;
    }
    aria = `${headline}，${badge}，${sub}`;
    paceHeadHtml =
      `<div class="agt-quota-pace-top">` +
      `<span class="agt-quota-pace-head">${escHtml(headline)}</span>` +
      `<span class="agt-quota-pace-badge" data-status="${pacing.status}">${escHtml(badge)}</span>` +
      `</div>` +
      `<div class="agt-quota-pace-sub">${escHtml(sub)}</div>`;
  }

  const budgetHtml = renderQuotaPaceBudgetDetails(budget);
  const hitMarkHtml = pacing
    ? `<span class="agt-quota-pace-hit" style="left:${leftStr}" tabindex="0" aria-label="${escHtml(aria)}">` +
      `<span class="agt-quota-pace-mark"></span>` +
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
  hasQuotaUsage: boolean
): string {
  const level = classifyQuotaLevel(bucket.pct, bucket.disabled);
  const clamped = Math.max(0, Math.min(100, bucket.pct));
  const meta = formatBucketMeta(bucket, nowMs);
  const pacing = computeQuotaPacing(bucket, nowMs);
  const paceHtml = renderQuotaPaceOverlay(bucket, pacing, budget);
  const budgetLineHtml = renderQuotaBudgetLine(bucket, budget, hasQuotaUsage);
  const titleAttr = bucket.disabled
    ? ` title="${escHtml(bucket.disabledReason || '周限额已耗尽，当前窗口暂不可用')}"`
    : '';

  return (
    `<div class="agt-quota-meter" data-level="${level}"${bucket.disabled ? ' data-disabled="true"' : ''}${titleAttr}>` +
    `<div class="agt-quota-meter-head">` +
    `<span class="agt-quota-meter-lbl">${escHtml(title)}</span>` +
    `<b class="agt-quota-meter-pct">${bucket.pct}%</b>` +
    `<span class="agt-quota-meter-meta">${escHtml(meta)}</span>` +
    `</div>` +
    `<div class="agt-quota-bar">` +
    `<div class="agt-toolbar-track">` +
    `<div class="agt-quota-fill" style="width:${clamped}%"></div>` +
    `</div>` +
    paceHtml +
    `</div>` +
    budgetLineHtml +
    `</div>`
  );
}

function renderModelFooter(models: string[]): string {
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
    `<span class="agt-quota-model-tag agt-quota-model-more" tabindex="0" aria-label="${escHtml(`共享模型共 ${models.length} 个：${models.join('、')}`)}">+${overflow}</span>` +
    `<span class="agt-quota-models-arrow" aria-hidden="true"></span>` +
    `<div class="agt-quota-models-pop" role="tooltip">` +
    `<div class="agt-quota-models-pop-head">共享模型 · ${models.length}</div>` +
    `<div class="agt-quota-models-pop-list">${listItems}</div>` +
    `</div>` +
    `</span>`;
  return `<div class="agt-quota-models">${chips}${extra}</div>`;
}

function renderLatestInputCacheBar(cache: LatestInputCacheBreakdown | null | undefined): string {
  if (!cache || cache.totalTokens <= 0) return '';
  const hitPct = Math.max(0, Math.min(100, cache.cacheHitPct));
  const freshPct = Math.max(0, Math.round((100 - hitPct) * 10) / 10);
  const freshTitle =
    cache.cacheWriteTokens > 0
      ? `本步新增输入 ${formatTokenCount(cache.freshInputTokens)}（含缓存写入 ${formatTokenCount(cache.cacheWriteTokens)}）`
      : `本步新增输入 ${formatTokenCount(cache.freshInputTokens)}`;

  return (
    `<div class="agt-ctx-cache">` +
    `<div class="agt-ctx-cache-head">` +
    `<span class="agt-ctx-cache-title">本步输入缓存复用</span>` +
    `<span class="agt-ctx-cache-total">最近请求 ${escHtml(formatTokenCount(cache.totalTokens))}</span>` +
    `</div>` +
    `<div class="agt-toolbar-track agt-ctx-cache-track">` +
    (hitPct > 0
      ? `<span class="agt-ctx-cache-seg" data-kind="hit" style="width:${hitPct.toFixed(1)}%"></span>`
      : '') +
    (freshPct > 0
      ? `<span class="agt-ctx-cache-seg" data-kind="fresh" style="width:${freshPct.toFixed(1)}%"></span>`
      : '') +
    `</div>` +
    `<div class="agt-ctx-cache-meta">` +
    `<span class="agt-ctx-cache-item" title="本步缓存复用 ${escHtml(formatTokenCount(cache.cacheReadTokens))}（${hitPct.toFixed(1)}%）">` +
    `<span class="agt-ctx-leg-dot agt-ctx-cache-dot" data-kind="hit"></span>` +
    `<span class="agt-ctx-leg-lbl">缓存复用</span>` +
    `<b class="agt-ctx-leg-val">${escHtml(formatTokenCount(cache.cacheReadTokens))}</b>` +
    `<span class="agt-ctx-leg-pct">${hitPct.toFixed(1)}%</span>` +
    `</span>` +
    `<span class="agt-ctx-cache-item" title="${escHtml(freshTitle)}">` +
    `<span class="agt-ctx-leg-dot agt-ctx-cache-dot" data-kind="fresh"></span>` +
    `<span class="agt-ctx-leg-lbl">本步新增输入</span>` +
    `<b class="agt-ctx-leg-val">${escHtml(formatTokenCount(cache.freshInputTokens))}</b>` +
    `<span class="agt-ctx-leg-pct">${freshPct.toFixed(1)}%</span>` +
    `</span>` +
    `</div>` +
    `</div>`
  );
}

function renderContextSection(
  context: ContextSnapshot,
  hasQuotaBelow: boolean,
  lastFetchAt: number,
  nowMs: number,
  syncStatus: SyncStatusKind,
  inlineActions: readonly ResolvedQuickAction[],
  actionUiStates: ReadonlyMap<string, ActionUiState>
): string {
  const inlineActionsHtml = inlineActions
    .map((item) => renderQuickActionButton(item, actionUiStates.get(item.def.id), 'inline'))
    .join('');

  const compactionCount = context.compactionCount ?? (context.compacted ? 1 : 0);
  const statusChips: string[] = [];
  if (compactionCount > 0) {
    statusChips.push(
      `<span class="agt-ctx-chip" data-kind="compacted" title="本会话已累计压缩 ${compactionCount} 次">已压缩 ${compactionCount} 次</span>`
    );
  }
  if (inlineActions.length === 0) {
    if (context.level === 'low') {
      statusChips.push(`<span class="agt-ctx-chip" data-kind="low">建议 /compact</span>`);
    } else if (context.level === 'warn' && compactionCount === 0) {
      statusChips.push(`<span class="agt-ctx-chip" data-kind="warn">较高</span>`);
    }
  }
  const statusChip = statusChips.join('');

  const exactWidth =
    context.usedTokens > 0
      ? Math.max(2, Math.min(100, (context.usedTokens / context.maxTokens) * 100))
      : 0;
  const pctLabel = formatContextPct(context.pctExact ?? context.pct);
  const remainingPct = Math.max(
    0,
    Math.min(100, Math.round((context.remainingTokens / context.maxTokens) * 1000) / 10)
  );

  const stackSegs =
    context.categories.length > 0
      ? context.categories
          .map((cat) => {
            const catPct = ((cat.tokens / context.maxTokens) * 100).toFixed(1);
            const detail = cat.items
              .map((it) => `${it.label} ${formatTokenCount(it.tokens)}`)
              .join(' · ');
            const tip = `${cat.label}：${formatTokenCount(cat.tokens)}（${catPct}%）${detail ? ` · ${detail}` : ''}`;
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
        .join(' · ');
      const tip = detail ? `${detail}（占窗口 ${catPct}%）` : `${cat.label}（占窗口 ${catPct}%）`;
      return (
        `<span class="agt-ctx-leg-item" data-cat-row="${cat.key}" title="${escHtml(tip)}">` +
        `<span class="agt-ctx-leg-dot" data-cat="${cat.key}"></span>` +
        `<span class="agt-ctx-leg-lbl">${escHtml(cat.label)}</span>` +
        `<b class="agt-ctx-leg-val">${escHtml(formatTokenCount(cat.tokens))}</b>` +
        `<span class="agt-ctx-leg-pct">${catPct}%</span>` +
        `</span>`
      );
    })
    .join('');

  const remainingLegendHtml =
    context.categories.length > 0
      ? `<span class="agt-ctx-leg-item agt-ctx-leg-rem" title="剩余可用窗口 ${escHtml(formatTokenCount(context.remainingTokens))}（${remainingPct.toFixed(1)}%）">` +
        `<span class="agt-ctx-leg-dot agt-ctx-leg-dot-rem" aria-hidden="true"></span>` +
        `<span class="agt-ctx-leg-lbl">剩余</span>` +
        `<b class="agt-ctx-leg-val">${escHtml(formatTokenCount(context.remainingTokens))}</b>` +
        `<span class="agt-ctx-leg-pct">${remainingPct.toFixed(1)}%</span>` +
        `</span>`
      : '';

  const perfInlineHtml = renderContextPerfInline(context.perf ?? null);
  const legendTailHtml =
    `<span class="agt-ctx-legend-tail${perfInlineHtml ? ' has-perf' : ''}">` +
    perfInlineHtml +
    `<span class="agt-ctx-meta-narrow">${escHtml(narrowMeta)}</span>` +
    `</span>`;

  const legendHtml =
    `<div class="agt-ctx-legend">` +
    legendItems +
    remainingLegendHtml +
    legendTailHtml +
    `</div>`;

  const cacheBarHtml = renderLatestInputCacheBar(context.latestInputCache);
  const summaryMeta = `${narrowMeta} · 剩余 ${formatTokenCount(context.remainingTokens)}`;
  const syncHtml = hasQuotaBelow ? renderSyncControls(lastFetchAt, nowMs, syncStatus) : '';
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

  return (
    `<div class="agt-ctx${hasQuotaBelow ? ' has-divider' : ''}">` +
    `<div class="agt-ctx-head">` +
    `<div class="agt-ctx-left">` +
    `<span class="agt-toolbar-title">当前会话上下文</span>` +
    `<b class="agt-ctx-pct" data-level="${context.level}">${pctLabel}</b>` +
    statusChip +
    `<span class="agt-ctx-meta">${escHtml(summaryMeta)}</span>` +
    `</div>` +
    rightHtml +
    `</div>` +
    `<div class="agt-toolbar-track">` +
    `<div class="agt-ctx-stack" style="width:${exactWidth.toFixed(1)}%">${stackSegs}</div>` +
    `</div>` +
    legendHtml +
    cacheBarHtml +
    `</div>`
  );
}

function renderCompactPoolRow(group: QuotaGroup, nowMs: number): string {
  const poolLvl = getPoolLevel(group);
  const h5 = group.fiveHour;
  const d7 = group.weekly;
  const h5Lvl = h5 ? classifyQuotaLevel(h5.pct, h5.disabled) : 'ok';
  const d7Lvl = d7 ? classifyQuotaLevel(d7.pct, d7.disabled) : 'ok';
  const titleHint = group.models.length > 0 ? ` title="共享模型：${escHtml(group.models.join('、'))}"` : '';

  const numParts: string[] = [];
  if (h5) {
    numParts.push(
      `<span class="agt-quota-pstat" data-level="${h5Lvl}"${h5.disabled ? ' data-disabled="true"' : ''}>` +
        `<span>5h</span><b>${h5.pct}%</b>` +
        `</span>`
    );
  }
  if (d7) {
    numParts.push(
      `<span class="agt-quota-pstat" data-level="${d7Lvl}"${d7.disabled ? ' data-disabled="true"' : ''}>` +
        `<span>7d</span><b>${d7.pct}%</b>` +
        `</span>`
    );
  }

  const barParts: string[] = [];
  if (h5) {
    const w = Math.max(0, Math.min(100, h5.pct));
    barParts.push(
      `<div class="agt-quota-mini-track" data-level="${h5Lvl}"${h5.disabled ? ' data-disabled="true"' : ''}>` +
        `<div class="agt-quota-mini-fill" style="width:${w}%"></div>` +
        `</div>`
    );
  }
  if (d7) {
    const w = Math.max(0, Math.min(100, d7.pct));
    barParts.push(
      `<div class="agt-quota-mini-track" data-level="${d7Lvl}"${d7.disabled ? ' data-disabled="true"' : ''}>` +
        `<div class="agt-quota-mini-fill" style="width:${w}%"></div>` +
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

function renderAccountShortcutRow(): string {
  return (
    `<div class="agt-quota-account-row">` +
    `<button type="button" class="agt-quota-account-btn" data-agt-toolbar-cmd="open-account" title="打开 Antigravity 账号与额度设置">` +
    `<span>查看账号与额度</span>` +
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
  quotaUsage?: QuotaUsageSnapshot | null
): string {
  const active = groups[activeIdx];
  const activeLvl = getPoolLevel(active);
  const others = config.toolbar.showOtherPools ? groups.filter((_, i) => i !== activeIdx) : [];
  const hasQuotaUsage = Boolean(quotaUsage);

  const renderGroupMeters = (group: QuotaGroup): string =>
    (group.fiveHour
      ? renderFluidMeter(
          '5h 窗口',
          group.fiveHour,
          nowMs,
          resolveBucketBudget(group, group.fiveHour, quotaUsage),
          hasQuotaUsage
        )
      : '') +
    (group.weekly
      ? renderFluidMeter(
          '7d 窗口',
          group.weekly,
          nowMs,
          resolveBucketBudget(group, group.weekly, quotaUsage),
          hasQuotaUsage
        )
      : '');

  const activeMeters = renderGroupMeters(active);

  if (others.length === 0) {
    return (
      `<div class="agt-quota-single">` +
      `<div class="agt-quota-col-head">` +
      `<div class="agt-quota-head-left">` +
      `<span class="agt-quota-dot" data-level="${activeLvl}"></span>` +
      `<span class="agt-toolbar-title">${escHtml(active.shortLabel)}</span>` +
      `<span class="agt-quota-badge">当前</span>` +
      (modelLabel ? `<span class="agt-quota-model" title="${escHtml(modelLabel)}">${escHtml(modelLabel)}</span>` : '') +
      `</div>` +
      (showSyncControls ? renderSyncControls(lastFetchAt, nowMs, syncStatus) : '') +
      `</div>` +
      `<div class="agt-quota-col-body">` +
      `<div class="agt-quota-meters agt-quota-meters-pair">${activeMeters}</div>` +
      renderModelFooter(active.models) +
      `</div>` +
      `</div>` +
      renderAccountShortcutRow()
    );
  }

  const leftCol =
    `<div class="agt-quota-col agt-quota-col-left">` +
    `<div class="agt-quota-col-head">` +
    `<div class="agt-quota-head-left">` +
    `<span class="agt-quota-dot" data-level="${activeLvl}"></span>` +
    `<span class="agt-toolbar-title">${escHtml(active.shortLabel)}</span>` +
    `<span class="agt-quota-badge">当前</span>` +
    `</div>` +
    (modelLabel ? `<span class="agt-quota-model" title="${escHtml(modelLabel)}">${escHtml(modelLabel)}</span>` : '') +
    `</div>` +
    `<div class="agt-quota-col-body">` +
    `<div class="agt-quota-meters">${activeMeters}</div>` +
    renderModelFooter(active.models) +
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
            ? renderSyncControls(lastFetchAt, nowMs, syncStatus)
            : '';
      return (
        `<div class="agt-quota-col agt-quota-col-${side}">` +
        `<div class="agt-quota-col-head">` +
        `<div class="agt-quota-head-left">` +
        `<span class="agt-quota-dot" data-level="${lvl}"></span>` +
        `<span class="agt-toolbar-title">${escHtml(group.shortLabel)}</span>` +
        (isActive ? `<span class="agt-quota-badge">当前</span>` : '') +
        `</div>` +
        headRight +
        `</div>` +
        `<div class="agt-quota-col-body">` +
        `<div class="agt-quota-meters">${meters}</div>` +
        renderModelFooter(group.models) +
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
      renderAccountShortcutRow()
    );
  }

  const rightCol =
    `<div class="agt-quota-col agt-quota-col-right">` +
    `<div class="agt-quota-col-head">` +
    `<div class="agt-quota-head-left">` +
    `<span class="agt-toolbar-title">其他模型池</span>` +
    `<span class="agt-quota-count">${others.length} 组</span>` +
    `</div>` +
    (showSyncControls ? renderSyncControls(lastFetchAt, nowMs, syncStatus) : '') +
    `</div>` +
    `<div class="agt-quota-col-body">` +
    `<div class="agt-quota-pool-stack">${others.map((g) => renderCompactPoolRow(g, nowMs)).join('')}</div>` +
    `</div>` +
    `</div>`;

  return `<div class="agt-quota-grid">${leftCol}${rightCol}</div>${renderAccountShortcutRow()}`;
}

function renderUpdateBanner(
  updateStatus: UpdateStatusSnapshot | null | undefined,
  updateUi: ToolbarUpdateUiState | undefined,
  rpcAvailable: boolean
): string {
  if (!shouldShowToolbarUpdateNotice(updateStatus) || !updateStatus) return '';
  const latest = updateStatus.latestVersion;
  const current = updateStatus.currentVersion;
  const applying = updateUi?.phase === 'applying';
  const hasError = updateUi?.phase === 'error' && Boolean(updateUi.error);
  const titleText = hasError
    ? updateUi?.error || '更新失败'
    : latest
      ? `发现新版本 v${latest}`
      : '发现新版本';
  const curMeta =
    !hasError && current
      ? `<span class="agt-update-cur">当前 v${escHtml(current)}</span>`
      : '';
  const disabledAttr = applying || !rpcAvailable ? ' disabled' : '';

  return (
    `<div class="agt-update-bar"${hasError ? ' data-tone="error"' : ''}>` +
    `<div class="agt-update-info">` +
    `<span class="agt-update-dot" aria-hidden="true"></span>` +
    `<span class="agt-update-text" title="${escHtml(titleText)}">${escHtml(titleText)}</span>` +
    curMeta +
    `</div>` +
    `<div class="agt-update-actions">` +
    `<button type="button" class="agt-update-btn" data-agt-toolbar-cmd="update-dismiss"${disabledAttr}>忽略此版</button>` +
    `<button type="button" class="agt-update-btn" data-variant="primary" data-agt-toolbar-cmd="update-apply"${disabledAttr}>${
      applying ? '更新中…' : '立即更新'
    }</button>` +
    `</div>` +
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
  quotaUsage?: QuotaUsageSnapshot | null
): string {
  const hasQuota = Boolean(groups && groups.length > 0 && groups[activeIdx]);
  const ctxHtml = context
    ? renderContextSection(
        context,
        hasQuota,
        lastFetchAt,
        nowMs,
        syncStatus,
        inlineActions,
        actionUiStates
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
        quotaUsage
      )
    : '';
  const footerHtml =
    footerActions.length > 0
      ? `<div class="agt-act-bar">` +
        footerActions
          .map((item) => renderQuickActionButton(item, actionUiStates.get(item.def.id), 'footer'))
          .join('') +
        `</div>`
      : '';
  const updateHtml = renderUpdateBanner(updateStatus, updateUi, rpcAvailable);
  return ctxHtml + quotaHtml + footerHtml + updateHtml;
}
