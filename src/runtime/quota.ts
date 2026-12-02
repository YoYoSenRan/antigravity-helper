import {
  BUILTIN_ACTIONS,
  resolveQuickActions,
  type QuickActionEnv,
  type QuickActionIcon,
  type ResolvedQuickAction,
} from '../shared/actions.ts';
import type { ThemeConfig } from '../shared/config.ts';
import { formatTokenCount, type ContextSnapshot } from '../shared/context-logic.ts';
import {
  classifyQuotaLevel,
  formatQuotaCountdown,
  formatQuotaResetClock,
  hasExpiredQuotaBucket,
  matchActiveQuotaGroupIndex,
  parseQuotaSummary,
  type QuotaBucket,
  type QuotaGroup,
  type QuotaLevel,
} from '../shared/quota-logic.ts';
import { executeQuickAction } from './action-runner.ts';
import {
  findAgentStateManager,
  findCloudCodeService,
  findCommandsService,
  findComposerEditor,
  findComposerQuotaMount,
  findDomTarget,
  getActiveConversationId,
  hasComposerDraft,
  isComposerRunning,
  readContextFromProvider,
  readSelectedModelLabel,
  tapCloudCodeService,
  type AgentStateManager,
  type AgentStateProvider,
  type CloudCodeService,
  type CommandsService,
} from './adapter.ts';

const LEGACY_QUOTA_ID = 'agt-quota';
const TRIGGER_ELEMENT_ID = 'agt-quota-trigger';
const TRAY_ELEMENT_ID = 'agt-quota-tray';

const FETCH_INTERVAL_MIN_MS = 90_000;
const FETCH_INTERVAL_MAX_MS = 160_000;
const TICK_INTERVAL_MS = 30_000;
const FORCE_COOLDOWN_MS = 60_000;
const FORCE_POLL_MIN_MS = 300_000;
const FORCE_POLL_MAX_MS = 540_000;
const EXPIRED_FETCH_MIN_MS = 3_000;
const EXPIRED_FETCH_MAX_MS = 12_000;
const COLD_START_RETRY_MIN_MS = 2_500;
const COLD_START_RETRY_MAX_MS = 4_500;
const MAX_COLD_START_RETRIES = 2;
const WAKE_CACHE_COOLDOWN_MS = 30_000;
const CLICK_FORCE_COOLDOWN_MS = 5_000;
const HOVER_OPEN_DELAY_MS = 35;
const HOVER_BRIDGE_DELAY_MS = 280;
const HOVER_TRANSIT_IDLE_MS = 340;
const CONTEXT_DEBOUNCE_MS = 80;
const NARROW_TRAY_BREAKPOINT_PX = 560;
const MAX_VISIBLE_MODEL_CHIPS = 3;

function randomBetween(minMs: number, maxMs: number): number {
  return minMs + Math.floor(Math.random() * (maxMs - minMs + 1));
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
  const allDisabled = nonDisabled.length === 0;
  return classifyQuotaLevel(minPct, allDisabled);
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
    `<svg class="agt-qt-gauge" data-level="${level}" viewBox="0 0 14 14" fill="none" aria-hidden="true">` +
    `<circle class="agt-qt-gauge-bg" cx="7" cy="7" r="${r}" stroke-width="1.6" />` +
    `<circle class="agt-qt-gauge-arc" cx="7" cy="7" r="${r}" stroke-width="1.6" stroke-linecap="round" ` +
    `stroke-dasharray="${dash.toFixed(2)} ${c.toFixed(2)}" />` +
    `</svg>`
  );
}

function buildRefreshSvg(spinning: boolean): string {
  return (
    `<svg class="agt-q-refresh-icon${spinning ? ' is-spinning' : ''}" viewBox="0 0 16 16" fill="none" ` +
    `stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
    `<path d="M13.5 8a5.5 5.5 0 1 1-1.4-3.65" />` +
    `<path d="M13.5 2.75v2.75h-2.75" />` +
    `</svg>`
  );
}

function renderQuotaTriggerParts(group: QuotaGroup): string {
  const parts: string[] = [];
  if (group.fiveHour) {
    const b = group.fiveHour;
    const lvl = classifyQuotaLevel(b.pct, b.disabled);
    parts.push(
      `<span class="agt-qt-item" data-level="${lvl}"${b.disabled ? ' data-disabled="true"' : ''}>` +
        `<span class="agt-qt-lbl">5h</span>` +
        `<span class="agt-qt-val">${b.pct}%</span>` +
        `</span>`
    );
  }
  if (group.weekly) {
    const b = group.weekly;
    const lvl = classifyQuotaLevel(b.pct, b.disabled);
    parts.push(
      `<span class="agt-qt-item" data-level="${lvl}"${b.disabled ? ' data-disabled="true"' : ''}>` +
        `<span class="agt-qt-lbl">7d</span>` +
        `<span class="agt-qt-val">${b.pct}%</span>` +
        `</span>`
    );
  }
  return parts.join(`<span class="agt-qt-sep" aria-hidden="true">·</span>`);
}

function renderTriggerHtml(group: QuotaGroup | null, context: ContextSnapshot | null): string {
  if (context) {
    const ctxHtml =
      buildGaugeSvg(context.pct, context.level) +
      `<span class="agt-qt-ctx" data-level="${context.level}">${context.pct}%</span>`;
    if (!group) return ctxHtml;
    const quotaHtml = renderQuotaTriggerParts(group);
    return (
      ctxHtml +
      `<span class="agt-qt-divider" aria-hidden="true"></span>` +
      `<span class="agt-qt-quota">${quotaHtml}</span>`
    );
  }

  if (!group) return '';
  const tight = getTightestBucket(group);
  const overallLevel = tight ? classifyQuotaLevel(tight.pct, tight.disabled) : 'ok';
  return buildGaugeSvg(tight?.pct ?? 100, overallLevel) + renderQuotaTriggerParts(group);
}

function formatTriggerAriaLabel(group: QuotaGroup | null, context: ContextSnapshot | null): string {
  const sections: string[] = [];
  if (context) {
    sections.push(
      `上下文 ${context.pct}%（${formatTokenCount(context.usedTokens)} / ${formatTokenCount(context.maxTokens)}）`
    );
  }
  if (group) {
    const parts: string[] = [];
    if (group.fiveHour) parts.push(`5h ${group.fiveHour.pct}%`);
    if (group.weekly) parts.push(`7d ${group.weekly.pct}%`);
    sections.push(`${group.shortLabel} 额度 ${parts.join('，')}`);
  }
  return sections.join('；');
}

function formatSyncLabel(lastFetchAt: number, nowMs: number): string {
  if (!lastFetchAt) return '未同步';
  if (nowMs - lastFetchAt < 45_000) return '刚刚同步';
  const d = new Date(lastFetchAt);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())} 同步`;
}

function formatBucketMeta(bucket: QuotaBucket, nowMs: number): string {
  if (bucket.disabled) return '周限耗尽 · 暂不可用';
  if (bucket.remainingFraction >= 1 && bucket.resetMs === null) return '已满额';
  const cd = formatQuotaCountdown(bucket.resetMs, bucket.remainingFraction, nowMs);
  if (cd === '—') return '已满额';
  const clock = formatQuotaResetClock(bucket.resetMs, bucket.remainingFraction, nowMs);
  return clock ? `${cd} · ${clock}` : `${cd} 后重置`;
}

function renderFluidMeter(title: string, bucket: QuotaBucket, nowMs: number): string {
  const level = classifyQuotaLevel(bucket.pct, bucket.disabled);
  const clamped = Math.max(0, Math.min(100, bucket.pct));
  const meta = formatBucketMeta(bucket, nowMs);
  const titleAttr = bucket.disabled
    ? ` title="${escHtml(bucket.disabledReason || '周限额已耗尽，当前窗口暂不可用')}"`
    : '';

  return (
    `<div class="agt-q-meter" data-level="${level}"${bucket.disabled ? ' data-disabled="true"' : ''}${titleAttr}>` +
    `<div class="agt-q-meter-head">` +
    `<span class="agt-q-meter-lbl">${escHtml(title)}</span>` +
    `<b class="agt-q-meter-pct">${bucket.pct}%</b>` +
    `<span class="agt-q-meter-meta">${escHtml(meta)}</span>` +
    `</div>` +
    `<div class="agt-q-track">` +
    `<div class="agt-q-fill" style="width:${clamped}%"></div>` +
    `</div>` +
    `</div>`
  );
}

function renderModelFooter(models: string[]): string {
  if (!models.length) {
    return `<div class="agt-q-models agt-q-models-empty"></div>`;
  }
  const visible = models.slice(0, MAX_VISIBLE_MODEL_CHIPS);
  const overflow = models.length - visible.length;
  const fullTitle = escHtml(models.join('、'));
  const chips = visible
    .map((m) => `<span class="agt-q-model-tag" title="${escHtml(m)}">${escHtml(m)}</span>`)
    .join('');
  const extra =
    overflow > 0
      ? `<span class="agt-q-model-tag agt-q-model-more" title="${fullTitle}">+${overflow}</span>`
      : '';
  return `<div class="agt-q-models" title="${fullTitle}">${chips}${extra}</div>`;
}

type SyncStatusKind = 'idle' | 'loading' | 'error' | 'cooldown';
type FetchOutcome = 'ok' | 'error' | 'skipped';
type ActionUiPhase = 'idle' | 'confirm' | 'running' | 'sent' | 'error';

interface ActionUiState {
  phase: ActionUiPhase;
  hint?: string;
  timer: number | null;
}

const MIN_MANUAL_SPIN_MS = 350;
const ERROR_HINT_DURATION_MS = 2_500;
const COOLDOWN_HINT_DURATION_MS = 1_800;
const ACTION_CONFIRM_TIMEOUT_MS = 3_200;
const ACTION_MIN_SPIN_MS = 220;
const ACTION_SENT_CLOSE_MS = 450;
const ACTION_ERROR_HINT_MS = 2_600;

function buildActionIconSvg(icon: QuickActionIcon, phase: ActionUiPhase): string {
  if (phase === 'running') {
    return (
      `<svg class="agt-q-act-icon is-spinning" viewBox="0 0 16 16" fill="none" ` +
      `stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true">` +
      `<path d="M13.5 8a5.5 5.5 0 1 1-2.1-4.32" />` +
      `</svg>`
    );
  }
  if (phase === 'sent') {
    return (
      `<svg class="agt-q-act-icon" viewBox="0 0 16 16" fill="none" ` +
      `stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
      `<path d="M3.5 8.5L6.5 11.5L12.5 5" />` +
      `</svg>`
    );
  }
  if (icon === 'compact') {
    return (
      `<svg class="agt-q-act-icon" viewBox="0 0 16 16" fill="none" ` +
      `stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
      `<path d="M8 2.25v3.75m0 0L5.75 3.75M8 6l2.25-2.25" />` +
      `<path d="M3 8h10" />` +
      `<path d="M8 13.75V10m0 0-2.25 2.25M8 10l2.25 2.25" />` +
      `</svg>`
    );
  }
  return (
    `<svg class="agt-q-act-icon" viewBox="0 0 16 16" fill="none" ` +
    `stroke="currentColor" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
    `<path d="M8 2.75l1.35 3.9 3.9 1.35-3.9 1.35L8 13.25l-1.35-3.9-3.9-1.35 3.9-1.35L8 2.75z" />` +
    `</svg>`
  );
}

function renderQuickActionButton(
  item: ResolvedQuickAction,
  uiState: ActionUiState | undefined,
  variant: 'inline' | 'footer'
): string {
  const phase: ActionUiPhase = uiState?.phase ?? 'idle';
  const id = item.def.id;
  const busy = phase === 'running' || phase === 'sent';
  const disabled = busy || (phase === 'idle' && !item.state.enabled);

  let labelHtml: string;
  let titleText = item.state.title;
  if (phase === 'running') {
    labelHtml = `<span>${id === 'compact' ? '压缩中…' : '执行中…'}</span>`;
    titleText = id === 'compact' ? '正在执行 /compact' : '正在执行操作';
  } else if (phase === 'sent') {
    labelHtml = `<span>已发送</span>`;
    titleText = id === 'compact' ? '已提交压缩指令' : '已执行';
  } else if (phase === 'error') {
    labelHtml = `<span>${id === 'compact' ? '压缩失败' : '执行失败'}</span>`;
    titleText = uiState?.hint || '执行失败，请重试';
  } else if (phase === 'confirm') {
    labelHtml = `<span>${escHtml(item.state.confirmLabel || '确认执行？')}</span>`;
    titleText = '再次点击确认执行';
  } else if (item.state.compactLabel) {
    labelHtml =
      `<span class="agt-q-act-lbl-full">${escHtml(item.state.label)}</span>` +
      `<span class="agt-q-act-lbl-short">${escHtml(item.state.compactLabel)}</span>`;
  } else {
    labelHtml = `<span>${escHtml(item.state.label)}</span>`;
  }

  const phaseAttr = phase === 'idle' ? '' : ` data-phase="${phase}"`;
  const disabledAttr = disabled ? ' disabled' : '';
  const busyAttr = phase === 'running' ? ' aria-busy="true"' : '';
  const variantClass = variant === 'footer' ? ' agt-q-act-btn-footer' : '';

  return (
    `<button type="button" class="agt-q-act-btn${variantClass}" ` +
    `data-agt-quick-action="${escHtml(id)}" data-tone="${item.state.tone}"${phaseAttr}${disabledAttr}${busyAttr} ` +
    `title="${escHtml(titleText)}" aria-label="${escHtml(titleText || item.state.label)}">` +
    buildActionIconSvg(item.def.icon, phase) +
    labelHtml +
    `</button>`
  );
}

function formatSyncStatusText(lastFetchAt: number, nowMs: number, status: SyncStatusKind): string {
  if (status === 'loading') return '刷新中…';
  if (status === 'error') return '刷新失败';
  if (status === 'cooldown') return '刚刷新过';
  return formatSyncLabel(lastFetchAt, nowMs);
}

function renderSyncControls(lastFetchAt: number, nowMs: number, status: SyncStatusKind): string {
  const loading = status === 'loading';
  const statusAttr = status === 'idle' ? '' : ` data-status="${status}"`;
  const disabledAttr = loading ? ' disabled aria-busy="true"' : '';
  return (
    `<div class="agt-q-sync">` +
    `<span class="agt-q-sync-lbl"${statusAttr}>${escHtml(formatSyncStatusText(lastFetchAt, nowMs, status))}</span>` +
    `<button type="button" class="agt-q-refresh-btn" data-agt-action="refresh"${disabledAttr} ` +
    `title="${loading ? '正在刷新额度' : '手动刷新额度'}" aria-label="手动刷新额度">` +
    buildRefreshSvg(loading) +
    `</button>` +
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

  let statusChip = '';
  if (context.compacted) {
    statusChip = `<span class="agt-q-ctx-chip" data-kind="compacted">已压缩</span>`;
  } else if (inlineActions.length === 0) {
    statusChip =
      context.level === 'low'
        ? `<span class="agt-q-ctx-chip" data-kind="low">建议 /compact</span>`
        : context.level === 'warn'
          ? `<span class="agt-q-ctx-chip" data-kind="warn">较高</span>`
          : '';
  }

  const exactWidth =
    context.usedTokens > 0
      ? Math.max(2, Math.min(100, (context.usedTokens / context.maxTokens) * 100))
      : 0;

  const stackSegs =
    context.categories.length > 0
      ? context.categories
          .map((cat) => {
            const detail = cat.items
              .map((it) => `${it.label} ${formatTokenCount(it.tokens)}`)
              .join(' · ');
            const tip = `${cat.label}：${formatTokenCount(cat.tokens)}${detail ? `（${detail}）` : ''}`;
            return `<span class="agt-q-ctx-seg" data-cat="${cat.key}" style="flex-grow:${cat.tokens}" title="${escHtml(tip)}"></span>`;
          })
          .join('')
      : `<span class="agt-q-ctx-seg" data-cat="chat" style="flex-grow:1"></span>`;

  const narrowMeta = `${formatTokenCount(context.usedTokens)} / ${formatTokenCount(context.maxTokens)}`;
  const legendItems = context.categories
    .map((cat) => {
      const detail = cat.items
        .map((it) => `${it.label} ${formatTokenCount(it.tokens)}`)
        .join(' · ');
      return (
        `<span class="agt-q-ctx-leg-item" title="${escHtml(detail || cat.label)}">` +
        `<span class="agt-q-ctx-leg-dot" data-cat="${cat.key}"></span>` +
        `<span class="agt-q-ctx-leg-lbl">${escHtml(cat.label)}</span>` +
        `<b class="agt-q-ctx-leg-val">${escHtml(formatTokenCount(cat.tokens))}</b>` +
        `</span>`
      );
    })
    .join('');

  const legendHtml =
    `<div class="agt-q-ctx-legend">` +
    legendItems +
    `<span class="agt-q-ctx-meta-narrow">${escHtml(narrowMeta)}</span>` +
    `</div>`;

  const summaryMeta = `${narrowMeta} · 剩余 ${formatTokenCount(context.remainingTokens)}`;

  return (
    `<div class="agt-q-ctx${hasQuotaBelow ? ' has-divider' : ''}">` +
    `<div class="agt-q-ctx-head">` +
    `<div class="agt-q-ctx-left">` +
    `<span class="agt-q-title">当前会话上下文</span>` +
    `<b class="agt-q-ctx-pct" data-level="${context.level}">${context.pct}%</b>` +
    statusChip +
    inlineActionsHtml +
    `<span class="agt-q-ctx-meta">${escHtml(summaryMeta)}</span>` +
    `</div>` +
    (hasQuotaBelow ? renderSyncControls(lastFetchAt, nowMs, syncStatus) : '') +
    `</div>` +
    `<div class="agt-q-track">` +
    `<div class="agt-q-ctx-stack" style="width:${exactWidth.toFixed(1)}%">${stackSegs}</div>` +
    `</div>` +
    legendHtml +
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
      `<span class="agt-q-pstat" data-level="${h5Lvl}"${h5.disabled ? ' data-disabled="true"' : ''}>` +
        `<span>5h</span><b>${h5.pct}%</b>` +
        `</span>`
    );
  }
  if (d7) {
    numParts.push(
      `<span class="agt-q-pstat" data-level="${d7Lvl}"${d7.disabled ? ' data-disabled="true"' : ''}>` +
        `<span>7d</span><b>${d7.pct}%</b>` +
        `</span>`
    );
  }

  const barParts: string[] = [];
  if (h5) {
    const w = Math.max(0, Math.min(100, h5.pct));
    barParts.push(
      `<div class="agt-q-mini-track" data-level="${h5Lvl}"${h5.disabled ? ' data-disabled="true"' : ''}>` +
        `<div class="agt-q-mini-fill" style="width:${w}%"></div>` +
        `</div>`
    );
  }
  if (d7) {
    const w = Math.max(0, Math.min(100, d7.pct));
    barParts.push(
      `<div class="agt-q-mini-track" data-level="${d7Lvl}"${d7.disabled ? ' data-disabled="true"' : ''}>` +
        `<div class="agt-q-mini-fill" style="width:${w}%"></div>` +
        `</div>`
    );
  }

  const tight = getTightestBucket(group);
  const cd = tight ? formatQuotaCountdown(tight.resetMs, tight.remainingFraction, nowMs) : '—';
  const cdHtml = cd !== '—' ? `<span class="agt-q-pcd">${escHtml(cd)}</span>` : '';

  return (
    `<div class="agt-q-pool-row"${titleHint}>` +
    `<div class="agt-q-pool-top">` +
    `<span class="agt-q-pool-name">` +
    `<span class="agt-q-dot agt-q-dot-sm" data-level="${poolLvl}"></span>` +
    `<span class="agt-q-pool-label">${escHtml(group.shortLabel)}</span>` +
    `</span>` +
    `<span class="agt-q-pool-nums">${numParts.join('')}${cdHtml}</span>` +
    `</div>` +
    `<div class="agt-q-mini-bars" data-count="${barParts.length}">${barParts.join('')}</div>` +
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
  syncStatus: SyncStatusKind
): string {
  const active = groups[activeIdx];
  const activeLvl = getPoolLevel(active);
  const others = config.quota.showOtherPools ? groups.filter((_, i) => i !== activeIdx) : [];

  const activeMeters =
    (active.fiveHour ? renderFluidMeter('5h 窗口', active.fiveHour, nowMs) : '') +
    (active.weekly ? renderFluidMeter('7d 窗口', active.weekly, nowMs) : '');

  if (others.length === 0) {
    return (
      `<div class="agt-q-single">` +
      `<div class="agt-q-col-head">` +
      `<div class="agt-q-head-left">` +
      `<span class="agt-q-dot" data-level="${activeLvl}"></span>` +
      `<span class="agt-q-title">${escHtml(active.shortLabel)}</span>` +
      `<span class="agt-q-badge">当前</span>` +
      (modelLabel ? `<span class="agt-q-model" title="${escHtml(modelLabel)}">${escHtml(modelLabel)}</span>` : '') +
      `</div>` +
      (showSyncControls ? renderSyncControls(lastFetchAt, nowMs, syncStatus) : '') +
      `</div>` +
      `<div class="agt-q-col-body">` +
      `<div class="agt-q-meters agt-q-meters-pair">${activeMeters}</div>` +
      renderModelFooter(active.models) +
      `</div>` +
      `</div>`
    );
  }

  const leftCol =
    `<div class="agt-q-col agt-q-col-left">` +
    `<div class="agt-q-col-head">` +
    `<div class="agt-q-head-left">` +
    `<span class="agt-q-dot" data-level="${activeLvl}"></span>` +
    `<span class="agt-q-title">${escHtml(active.shortLabel)}</span>` +
    `<span class="agt-q-badge">当前</span>` +
    `</div>` +
    (modelLabel ? `<span class="agt-q-model" title="${escHtml(modelLabel)}">${escHtml(modelLabel)}</span>` : '') +
    `</div>` +
    `<div class="agt-q-col-body">` +
    `<div class="agt-q-meters">${activeMeters}</div>` +
    renderModelFooter(active.models) +
    `</div>` +
    `</div>`;

  if (others.length === 1) {
    const other = others[0];
    const otherLvl = getPoolLevel(other);
    const otherMeters =
      (other.fiveHour ? renderFluidMeter('5h 窗口', other.fiveHour, nowMs) : '') +
      (other.weekly ? renderFluidMeter('7d 窗口', other.weekly, nowMs) : '');

    const rightHeadRight = showSyncControls
      ? renderSyncControls(lastFetchAt, nowMs, syncStatus)
      : `<span class="agt-q-pool-tag">其他池</span>`;

    const rightCol =
      `<div class="agt-q-col agt-q-col-right">` +
      `<div class="agt-q-col-head">` +
      `<div class="agt-q-head-left">` +
      `<span class="agt-q-dot" data-level="${otherLvl}"></span>` +
      `<span class="agt-q-title">${escHtml(other.shortLabel)}</span>` +
      `</div>` +
      rightHeadRight +
      `</div>` +
      `<div class="agt-q-col-body">` +
      `<div class="agt-q-meters">${otherMeters}</div>` +
      renderModelFooter(other.models) +
      `</div>` +
      `</div>`;

    return `<div class="agt-q-grid">${leftCol}${rightCol}</div>`;
  }

  const rightCol =
    `<div class="agt-q-col agt-q-col-right">` +
    `<div class="agt-q-col-head">` +
    `<div class="agt-q-head-left">` +
    `<span class="agt-q-title">其他模型池</span>` +
    `<span class="agt-q-count">${others.length} 组</span>` +
    `</div>` +
    (showSyncControls ? renderSyncControls(lastFetchAt, nowMs, syncStatus) : '') +
    `</div>` +
    `<div class="agt-q-col-body">` +
    `<div class="agt-q-pool-stack">${others.map((g) => renderCompactPoolRow(g, nowMs)).join('')}</div>` +
    `</div>` +
    `</div>`;

  return `<div class="agt-q-grid">${leftCol}${rightCol}</div>`;
}

function renderTrayHtml(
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
  actionUiStates: ReadonlyMap<string, ActionUiState>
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
        syncStatus
      )
    : '';
  const footerHtml =
    footerActions.length > 0
      ? `<div class="agt-q-actions-bar">` +
        footerActions
          .map((item) => renderQuickActionButton(item, actionUiStates.get(item.def.id), 'footer'))
          .join('') +
        `</div>`
      : '';
  return ctxHtml + quotaHtml + footerHtml;
}

function contextSignature(cid: string | null, ctx: ContextSnapshot | null): string {
  if (!ctx) return `${cid ?? ''}|none`;
  const cats = ctx.categories.map((c) => `${c.key}:${c.tokens}`).join(',');
  return `${cid ?? ''}|${ctx.usedTokens}/${ctx.maxTokens}|${ctx.compacted ? 1 : 0}|${cats}`;
}

/**
 * Mounts the unified composer toolbar trigger (context + 5h/7d quota) and floating detail card.
 */
export function mountQuota(config: ThemeConfig): () => void {
  let disposed = false;
  let cachedService: CloudCodeService | null = null;
  let cachedCommandsService: CommandsService | null = null;
  let untapFn: () => void = () => {};
  let cachedAgentMgr: AgentStateManager | null = null;
  let subscribedProvider: AgentStateProvider | null = null;
  let unsubscribeProvider: () => void = () => {};
  const actionUiStates = new Map<string, ActionUiState>();
  let lastActionEnvSig = '';

  let internalFetchDepth = 0;
  let fetchInFlight = false;
  let inFlightPromise: Promise<FetchOutcome> | null = null;
  let pendingForce = false;
  let pendingManual = false;
  let lastFetchAt = 0;
  let lastForceFetchAt = 0;
  let lastRealForceFetchAt = 0;
  let nextForceIntervalMs = randomBetween(FORCE_POLL_MIN_MS, FORCE_POLL_MAX_MS);
  let lastGroups: QuotaGroup[] | null = null;
  let lastContext: ContextSnapshot | null = null;
  let lastContextSig = '';
  let lastModelLabel = '';
  let isOpen = false;
  let isPinned = false;
  let isManualRefreshing = false;
  let syncStatus: SyncStatusKind = 'idle';

  let currentComposerBox: HTMLElement | null = null;
  let composerResizeObserver: ResizeObserver | null = null;

  let obsTimer: number | null = null;
  let clickTimer: number | null = null;
  let ctxTimer: number | null = null;
  let fetchTimer: number | null = null;
  let expiredFetchTimer: number | null = null;
  let coldStartTimer: number | null = null;
  let coldStartRetries = 0;
  let hoverOpenTimer: number | null = null;
  let hoverCloseTimer: number | null = null;
  let stopHoverTransit: (() => void) | null = null;
  let statusHintTimer: number | null = null;

  document.getElementById(LEGACY_QUOTA_ID)?.remove();

  const clearHoverTransit = () => {
    if (stopHoverTransit) {
      stopHoverTransit();
      stopHoverTransit = null;
    }
  };

  const clearHoverTimers = () => {
    clearHoverTransit();
    if (hoverOpenTimer !== null) {
      window.clearTimeout(hoverOpenTimer);
      hoverOpenTimer = null;
    }
    if (hoverCloseTimer !== null) {
      window.clearTimeout(hoverCloseTimer);
      hoverCloseTimer = null;
    }
  };

  const detachContextProvider = () => {
    try {
      unsubscribeProvider();
    } catch {
      // Ignore host dispose errors.
    }
    unsubscribeProvider = () => {};
    subscribedProvider = null;
  };

  const scheduleContextRefresh = () => {
    if (disposed || ctxTimer !== null) return;
    ctxTimer = window.setTimeout(() => {
      ctxTimer = null;
      if (disposed || document.hidden) return;
      if (syncContextFromHost(currentComposerBox)) {
        render();
      }
    }, CONTEXT_DEBOUNCE_MS);
  };

  const syncContextFromHost = (composerBox: HTMLElement | null): boolean => {
    const cid = getActiveConversationId(composerBox);
    if (!cid) {
      detachContextProvider();
      const nextSig = contextSignature(null, null);
      if (nextSig !== lastContextSig) {
        lastContextSig = nextSig;
        lastContext = null;
        return true;
      }
      return false;
    }

    if (!cachedAgentMgr) {
      cachedAgentMgr = findAgentStateManager(composerBox);
    }

    let provider: AgentStateProvider | null = null;
    if (cachedAgentMgr) {
      try {
        provider =
          cachedAgentMgr.peek(cid) ?? cachedAgentMgr.peek(cid.toLowerCase()) ?? null;
      } catch {
        cachedAgentMgr = null;
      }
    }
    if (!provider) {
      // Self-heal if host rebuilt its React root and replaced the AgentStateManager instance
      const refreshedMgr = findAgentStateManager(composerBox);
      if (refreshedMgr && refreshedMgr !== cachedAgentMgr) {
        cachedAgentMgr = refreshedMgr;
        try {
          provider =
            refreshedMgr.peek(cid) ?? refreshedMgr.peek(cid.toLowerCase()) ?? null;
        } catch {
          cachedAgentMgr = null;
        }
      }
    }

    if (provider !== subscribedProvider) {
      detachContextProvider();
      subscribedProvider = provider;
      if (provider && typeof provider.onDidChange === 'function') {
        try {
          const disposable = provider.onDidChange(() => {
            if (!disposed) scheduleContextRefresh();
          });
          if (typeof disposable === 'function') {
            unsubscribeProvider = disposable;
          } else if (disposable && typeof disposable.dispose === 'function') {
            unsubscribeProvider = () => disposable.dispose();
          }
        } catch {
          // Ignore if host provider rejects external listeners.
        }
      }
    }

    const nextCtx = provider ? readContextFromProvider(provider) : null;
    const nextSig = contextSignature(cid, nextCtx);
    if (nextSig !== lastContextSig) {
      lastContextSig = nextSig;
      lastContext = nextCtx;
      return true;
    }
    return false;
  };

  const positionTray = () => {
    const trayEl = document.getElementById(TRAY_ELEMENT_ID) as HTMLDivElement | null;
    const triggerEl = document.getElementById(TRIGGER_ELEMENT_ID) as HTMLButtonElement | null;
    if (!trayEl || !triggerEl) return;

    const refEl =
      currentComposerBox && currentComposerBox.isConnected ? currentComposerBox : triggerEl;
    const rect = refEl.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const viewportPad = 12;
    const maxW = Math.max(280, window.innerWidth - viewportPad * 2);
    const width = Math.min(Math.max(rect.width, 320), maxW);
    const left = Math.max(viewportPad, Math.min(rect.left, window.innerWidth - viewportPad - width));
    const minTrayHeight = 160;
    const rawBottom = Math.max(viewportPad, window.innerHeight - rect.top + 8);
    const maxBottom = Math.max(viewportPad, window.innerHeight - viewportPad - minTrayHeight);
    const bottom = Math.min(rawBottom, maxBottom);
    const maxHeight = Math.max(minTrayHeight, window.innerHeight - bottom - viewportPad);

    const nextLeft = `${Math.round(left)}px`;
    const nextWidth = `${Math.round(width)}px`;
    const nextBottom = `${Math.round(bottom)}px`;
    const nextMaxHeight = `${Math.round(maxHeight)}px`;
    const nextNarrow = width < NARROW_TRAY_BREAKPOINT_PX ? 'true' : 'false';

    if (trayEl.style.left !== nextLeft) trayEl.style.left = nextLeft;
    if (trayEl.style.width !== nextWidth) trayEl.style.width = nextWidth;
    if (trayEl.style.bottom !== nextBottom) trayEl.style.bottom = nextBottom;
    if (trayEl.style.maxHeight !== nextMaxHeight) trayEl.style.maxHeight = nextMaxHeight;
    if (trayEl.getAttribute('data-narrow') !== nextNarrow) {
      trayEl.setAttribute('data-narrow', nextNarrow);
    }
  };

  const clearActionTimer = (id: string) => {
    const cur = actionUiStates.get(id);
    if (cur && cur.timer !== null) {
      window.clearTimeout(cur.timer);
      cur.timer = null;
    }
  };

  const clearAllActionTimers = () => {
    for (const state of actionUiStates.values()) {
      if (state.timer !== null) {
        window.clearTimeout(state.timer);
        state.timer = null;
      }
    }
    actionUiStates.clear();
  };

  const hasBusyAction = (): boolean => {
    for (const state of actionUiStates.values()) {
      if (state.phase === 'running' || state.phase === 'sent') return true;
    }
    return false;
  };

  const resetConfirmActions = () => {
    let changed = false;
    for (const [id, state] of actionUiStates) {
      if (state.phase === 'confirm') {
        if (state.timer !== null) window.clearTimeout(state.timer);
        actionUiStates.delete(id);
        changed = true;
      }
    }
    if (changed && !disposed) {
      render();
    }
  };

  const resolveCommandsService = (): CommandsService | null => {
    if (cachedCommandsService && typeof cachedCommandsService.executeCommand === 'function') {
      return cachedCommandsService;
    }
    const svc = findCommandsService();
    if (svc) cachedCommandsService = svc;
    return svc;
  };

  const buildActionEnv = (composerBox: HTMLElement | null): QuickActionEnv => {
    const editor = findComposerEditor(composerBox);
    return {
      context: lastContext,
      hasComposer: Boolean(composerBox && composerBox.isConnected),
      hasEditor: Boolean(editor),
      hasDraft: hasComposerDraft(composerBox, editor),
      isRunning: isComposerRunning(composerBox),
      hasDomTarget: (selectors) => Boolean(findDomTarget(selectors)),
      hasHostCommand: (commandId) => {
        const svc = resolveCommandsService();
        if (!svc) return false;
        return typeof svc.hasHandler === 'function' ? svc.hasHandler(commandId) : true;
      },
    };
  };

  const setOpen = (next: boolean) => {
    if (disposed) return;
    if (next) {
      const ctxChanged = syncContextFromHost(currentComposerBox);
      if (ctxChanged || config.actions.enabled) {
        render();
      }
    } else {
      clearHoverTransit();
      resetConfirmActions();
    }
    isOpen = next;
    const triggerEl = document.getElementById(TRIGGER_ELEMENT_ID);
    const trayEl = document.getElementById(TRAY_ELEMENT_ID) as HTMLDivElement | null;
    if (next) positionTray();
    triggerEl?.setAttribute('aria-expanded', String(next));
    triggerEl?.setAttribute('data-open', String(next));
    if (trayEl) {
      trayEl.inert = !next;
      trayEl.setAttribute('aria-hidden', String(!next));
      trayEl.setAttribute('data-open', String(next));
    }
  };

  const scheduleHoverOpen = () => {
    if (disposed || isPinned) return;
    clearHoverTransit();
    if (hoverCloseTimer !== null) {
      window.clearTimeout(hoverCloseTimer);
      hoverCloseTimer = null;
    }
    if (isOpen || hoverOpenTimer !== null) return;
    hoverOpenTimer = window.setTimeout(() => {
      hoverOpenTimer = null;
      setOpen(true);
    }, HOVER_OPEN_DELAY_MS);
  };

  const scheduleHoverClose = (delayMs: number) => {
    if (disposed || isPinned) return;
    clearHoverTransit();
    if (hoverOpenTimer !== null) {
      window.clearTimeout(hoverOpenTimer);
      hoverOpenTimer = null;
    }
    if (hoverCloseTimer !== null) {
      window.clearTimeout(hoverCloseTimer);
      hoverCloseTimer = null;
    }
    if (!isOpen) return;
    if (delayMs <= 0) {
      setOpen(false);
      return;
    }
    hoverCloseTimer = window.setTimeout(() => {
      hoverCloseTimer = null;
      setOpen(false);
    }, delayMs);
  };

  const startTriggerToTrayTransit = (
    leaveX: number,
    leaveY: number,
    triggerRect: DOMRect,
    trayRect: DOMRect
  ) => {
    clearHoverTransit();
    let highestY = leaveY;

    const resetIdleClose = () => {
      if (hoverCloseTimer !== null) window.clearTimeout(hoverCloseTimer);
      hoverCloseTimer = window.setTimeout(() => {
        hoverCloseTimer = null;
        clearHoverTransit();
        if (!disposed && !isPinned && isOpen) setOpen(false);
      }, HOVER_TRANSIT_IDLE_MS);
    };

    const onPointerMove = (ev: PointerEvent) => {
      if (disposed || isPinned || !isOpen) {
        clearHoverTransit();
        return;
      }

      const trayEl = document.getElementById(TRAY_ELEMENT_ID);
      const triggerEl = document.getElementById(TRIGGER_ELEMENT_ID);
      const liveTray = trayEl?.getBoundingClientRect() ?? trayRect;
      const liveTrigger = triggerEl?.getBoundingClientRect() ?? triggerRect;
      const x = ev.clientX;
      const y = ev.clientY;

      const insideTray =
        x >= liveTray.left - 2 &&
        x <= liveTray.right + 2 &&
        y >= liveTray.top - 2 &&
        y <= liveTray.bottom + 4;
      const insideTrigger =
        x >= liveTrigger.left &&
        x <= liveTrigger.right &&
        y >= liveTrigger.top &&
        y <= liveTrigger.bottom;
      if (insideTray || insideTrigger) {
        clearHoverTimers();
        return;
      }

      const outOfBounds =
        y > liveTrigger.bottom + 4 ||
        x < liveTray.left - 16 ||
        x > liveTray.right + 16;
      const reversedDownward = y > highestY + 12;
      const sidewaysToolbarSlide = Math.abs(x - leaveX) >= 24 && y >= leaveY - 3;

      if (outOfBounds || reversedDownward || sidewaysToolbarSlide) {
        scheduleHoverClose(0);
        return;
      }

      if (y < highestY - 1) {
        highestY = y;
        resetIdleClose();
      }
    };

    document.addEventListener('pointermove', onPointerMove, { passive: true });
    stopHoverTransit = () => {
      document.removeEventListener('pointermove', onPointerMove);
    };
    resetIdleClose();
  };

  const onTriggerMouseLeave = (e: MouseEvent) => {
    if (disposed || isPinned) return;
    if (!isOpen) {
      clearHoverTimers();
      return;
    }
    const trayEl = document.getElementById(TRAY_ELEMENT_ID);
    const next = e.relatedTarget as Node | null;
    if (next && trayEl?.contains(next)) {
      clearHoverTimers();
      return;
    }

    const triggerEl = e.currentTarget as HTMLElement | null;
    const triggerRect = triggerEl?.getBoundingClientRect();
    const trayRect = trayEl?.getBoundingClientRect();
    if (!triggerRect || !trayRect) {
      scheduleHoverClose(0);
      return;
    }

    // Immediate close only when clearly exiting downward or outside the tray's horizontal span
    if (
      e.clientY >= triggerRect.bottom - 2 ||
      e.clientX < trayRect.left - 12 ||
      e.clientX > trayRect.right + 12
    ) {
      scheduleHoverClose(0);
      return;
    }

    startTriggerToTrayTransit(e.clientX, e.clientY, triggerRect, trayRect);
  };

  const onTrayMouseLeave = (e: MouseEvent) => {
    if (disposed || isPinned || hasBusyAction()) return;
    const triggerEl = document.getElementById(TRIGGER_ELEMENT_ID);
    const next = e.relatedTarget as Node | null;
    if (next && triggerEl?.contains(next)) return;

    const trayEl = e.currentTarget as HTMLElement | null;
    const trayRect = trayEl?.getBoundingClientRect();
    const triggerRect = triggerEl?.getBoundingClientRect();
    const movingDownToTrigger = Boolean(
      trayRect &&
        triggerRect &&
        e.clientY >= trayRect.bottom - 4 &&
        e.clientX >= triggerRect.left - 24 &&
        e.clientX <= triggerRect.right + 24
    );
    scheduleHoverClose(movingDownToTrigger ? HOVER_BRIDGE_DELAY_MS : 0);
  };

  const observeComposerBox = (box: HTMLElement | null) => {
    if (box === currentComposerBox) return;
    composerResizeObserver?.disconnect();
    composerResizeObserver = null;
    currentComposerBox = box;
    if (box && typeof ResizeObserver !== 'undefined') {
      composerResizeObserver = new ResizeObserver(() => {
        if (!disposed) positionTray();
      });
      composerResizeObserver.observe(box);
    }
  };

  const ensureElements = (): { triggerEl: HTMLButtonElement; trayEl: HTMLDivElement } | null => {
    const mount = findComposerQuotaMount();
    if (!mount) {
      observeComposerBox(null);
      isPinned = false;
      clearHoverTimers();
      setOpen(false);
      document.getElementById(TRIGGER_ELEMENT_ID)?.remove();
      return null;
    }

    observeComposerBox(mount.composerBox);

    let triggerEl = document.getElementById(TRIGGER_ELEMENT_ID) as HTMLButtonElement | null;
    if (!triggerEl) {
      triggerEl = document.createElement('button');
      triggerEl.id = TRIGGER_ELEMENT_ID;
      triggerEl.type = 'button';
      triggerEl.className = 'agt-q-trigger';
      triggerEl.setAttribute('aria-controls', TRAY_ELEMENT_ID);
      triggerEl.setAttribute('aria-expanded', String(isOpen));
      triggerEl.setAttribute('data-open', String(isOpen));
      triggerEl.addEventListener('mouseenter', scheduleHoverOpen);
      triggerEl.addEventListener('mouseleave', onTriggerMouseLeave);
      triggerEl.addEventListener('click', (e) => {
        e.stopPropagation();
        if (disposed) return;
        clearHoverTimers();
        if (isPinned) {
          isPinned = false;
          setOpen(false);
        } else {
          isPinned = true;
          setOpen(true);
        }
      });
    }

    if (triggerEl.parentElement !== mount.parent || triggerEl.nextElementSibling !== mount.anchor) {
      mount.parent.insertBefore(triggerEl, mount.anchor);
    }

    let trayEl = document.getElementById(TRAY_ELEMENT_ID) as HTMLDivElement | null;
    if (!trayEl && document.body) {
      trayEl = document.createElement('div');
      trayEl.id = TRAY_ELEMENT_ID;
      trayEl.className = 'agt-q-tray';
      trayEl.setAttribute('role', 'dialog');
      trayEl.setAttribute('aria-label', '上下文与模型额度详情');
      trayEl.setAttribute('aria-hidden', String(!isOpen));
      trayEl.setAttribute('data-open', String(isOpen));
      trayEl.inert = !isOpen;
      trayEl.addEventListener('mouseenter', scheduleHoverOpen);
      trayEl.addEventListener('mouseleave', onTrayMouseLeave);
      trayEl.addEventListener('click', (e) => {
        e.stopPropagation();
        const target = e.target as HTMLElement | null;
        if (target?.closest('[data-agt-action="refresh"]')) {
          void handleManualRefresh();
          return;
        }
        const actionBtn = target?.closest<HTMLElement>('[data-agt-quick-action]');
        const actionId = actionBtn?.getAttribute('data-agt-quick-action');
        if (actionId) {
          void handleQuickActionClick(actionId);
        }
      });
      document.body.appendChild(trayEl);
    }

    if (!trayEl) return null;
    return { triggerEl, trayEl };
  };

  const applyLiveSyncStatus = (status: SyncStatusKind) => {
    syncStatus = status;
    const trayEl = document.getElementById(TRAY_ELEMENT_ID);
    if (!trayEl) return;
    const lbl = trayEl.querySelector<HTMLElement>('.agt-q-sync-lbl');
    const btn = trayEl.querySelector<HTMLButtonElement>('.agt-q-refresh-btn');
    const icon = trayEl.querySelector<SVGElement>('.agt-q-refresh-icon');
    const loading = status === 'loading';
    if (lbl) {
      lbl.textContent = formatSyncStatusText(lastFetchAt, Date.now(), status);
      if (status === 'idle') lbl.removeAttribute('data-status');
      else lbl.setAttribute('data-status', status);
    }
    if (btn) {
      btn.disabled = loading;
      btn.title = loading ? '正在刷新额度' : '手动刷新额度';
      if (loading) btn.setAttribute('aria-busy', 'true');
      else btn.removeAttribute('aria-busy');
    }
    if (icon) {
      icon.classList.toggle('is-spinning', loading);
    }
  };

  const setTransientSyncStatus = (status: 'error' | 'cooldown', durationMs: number) => {
    if (statusHintTimer !== null) window.clearTimeout(statusHintTimer);
    applyLiveSyncStatus(status);
    statusHintTimer = window.setTimeout(() => {
      statusHintTimer = null;
      if (!disposed && !isManualRefreshing && syncStatus === status) {
        applyLiveSyncStatus('idle');
      }
    }, durationMs);
  };

  const handleManualRefresh = async (): Promise<void> => {
    if (disposed || isManualRefreshing) return;
    const ctxChanged = syncContextFromHost(currentComposerBox);

    const now = Date.now();
    if (lastRealForceFetchAt > 0 && now - lastRealForceFetchAt < CLICK_FORCE_COOLDOWN_MS) {
      if (ctxChanged) render();
      setTransientSyncStatus('cooldown', COOLDOWN_HINT_DURATION_MS);
      return;
    }

    if (statusHintTimer !== null) {
      window.clearTimeout(statusHintTimer);
      statusHintTimer = null;
    }

    isManualRefreshing = true;
    applyLiveSyncStatus('loading');
    const startedAt = Date.now();
    let outcome: FetchOutcome = 'error';

    try {
      if (inFlightPromise) {
        await inFlightPromise;
      }
      if (disposed) return;
      outcome = await fetchQuota(true, { manual: true });
    } catch {
      outcome = 'error';
    }

    const elapsed = Date.now() - startedAt;
    if (!disposed && elapsed < MIN_MANUAL_SPIN_MS) {
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, MIN_MANUAL_SPIN_MS - elapsed);
      });
    }
    if (disposed) return;

    isManualRefreshing = false;
    if (outcome === 'error') {
      syncStatus = 'error';
      render();
      setTransientSyncStatus('error', ERROR_HINT_DURATION_MS);
    } else if (outcome === 'skipped') {
      syncStatus = 'cooldown';
      render();
      setTransientSyncStatus('cooldown', COOLDOWN_HINT_DURATION_MS);
    } else {
      syncStatus = 'idle';
      render();
    }
  };

  const patchLiveActionButton = (actionId: string) => {
    const trayEl = document.getElementById(TRAY_ELEMENT_ID);
    if (!trayEl) return;
    const existing = trayEl.querySelector<HTMLButtonElement>(
      `[data-agt-quick-action="${actionId}"]`
    );
    if (!existing) return;
    const def = BUILTIN_ACTIONS.find((a) => a.id === actionId);
    if (!def) return;
    const env = buildActionEnv(currentComposerBox);
    const state = def.evaluate(env);
    const uiState = actionUiStates.get(actionId);
    const variant = def.placement === 'tray-footer' ? 'footer' : 'inline';
    const tmp = document.createElement('div');
    tmp.innerHTML = renderQuickActionButton({ def, state }, uiState, variant);
    const nextBtn = tmp.firstElementChild;
    if (nextBtn) {
      existing.replaceWith(nextBtn);
    }
  };

  const handleQuickActionClick = async (actionId: string): Promise<void> => {
    if (disposed || !config.actions.enabled) return;
    const def = BUILTIN_ACTIONS.find((a) => a.id === actionId);
    if (!def) return;

    const existingUi = actionUiStates.get(actionId);
    if (existingUi && (existingUi.phase === 'running' || existingUi.phase === 'sent')) {
      return;
    }

    const mount = findComposerQuotaMount();
    if (mount) {
      observeComposerBox(mount.composerBox);
      syncContextFromHost(mount.composerBox);
    }
    const env = buildActionEnv(currentComposerBox);
    if (!def.isSupported(env)) {
      render();
      return;
    }
    const availability = def.evaluate(env);
    if (!availability.visible || !availability.enabled) {
      render();
      return;
    }

    if (availability.confirmRequired && existingUi?.phase !== 'confirm') {
      clearActionTimer(actionId);
      const timer = window.setTimeout(() => {
        if (disposed) return;
        const cur = actionUiStates.get(actionId);
        if (cur?.phase === 'confirm') {
          actionUiStates.delete(actionId);
          render();
        }
      }, ACTION_CONFIRM_TIMEOUT_MS);
      actionUiStates.set(actionId, { phase: 'confirm', timer });
      patchLiveActionButton(actionId);
      return;
    }

    clearActionTimer(actionId);
    actionUiStates.set(actionId, { phase: 'running', timer: null });
    patchLiveActionButton(actionId);
    const startedAt = Date.now();

    const result = await executeQuickAction(def, {
      composerBox: currentComposerBox,
      getCommandsService: resolveCommandsService,
    });

    const elapsed = Date.now() - startedAt;
    if (!disposed && elapsed < ACTION_MIN_SPIN_MS) {
      await new Promise<void>((resolve) => {
        window.setTimeout(resolve, ACTION_MIN_SPIN_MS - elapsed);
      });
    }
    if (disposed) return;

    if (result.ok) {
      const timer = window.setTimeout(() => {
        if (disposed) return;
        actionUiStates.delete(actionId);
        if (def.closeOnRun) {
          isPinned = false;
          clearHoverTimers();
          setOpen(false);
          findComposerEditor(currentComposerBox)?.focus({ preventScroll: true });
        }
        render();
      }, ACTION_SENT_CLOSE_MS);
      actionUiStates.set(actionId, { phase: 'sent', timer });
      patchLiveActionButton(actionId);
      return;
    }

    const timer = window.setTimeout(() => {
      if (disposed) return;
      const cur = actionUiStates.get(actionId);
      if (cur?.phase === 'error') {
        actionUiStates.delete(actionId);
        render();
      }
    }, ACTION_ERROR_HINT_MS);
    actionUiStates.set(actionId, { phase: 'error', hint: result.reason, timer });
    patchLiveActionButton(actionId);
  };

  const render = () => {
    if (disposed) return;
    const mount = findComposerQuotaMount();
    if (mount) {
      observeComposerBox(mount.composerBox);
      syncContextFromHost(mount.composerBox);
    }

    const hasGroups = Boolean(lastGroups && lastGroups.length > 0);
    if (!hasGroups && !lastContext) {
      document.getElementById(TRIGGER_ELEMENT_ID)?.remove();
      document.getElementById(TRAY_ELEMENT_ID)?.remove();
      return;
    }

    const modelLabel = readSelectedModelLabel(mount?.composerBox ?? currentComposerBox);
    lastModelLabel = modelLabel;
    const activeIdx = hasGroups ? Math.max(0, matchActiveQuotaGroupIndex(lastGroups!, modelLabel)) : -1;
    const activeGroup = hasGroups && activeIdx >= 0 ? (lastGroups![activeIdx] ?? null) : null;

    const els = ensureElements();
    if (!els) return;

    const nowMs = Date.now();
    els.triggerEl.setAttribute('aria-label', formatTriggerAriaLabel(activeGroup, lastContext));
    els.triggerEl.innerHTML = renderTriggerHtml(activeGroup, lastContext);
    // Avoid rebuilding tray DOM mid-manual-refresh or active quick action so spinner animations never jump
    if (!isManualRefreshing && !hasBusyAction()) {
      const actionEnv = config.actions.enabled
        ? buildActionEnv(mount?.composerBox ?? currentComposerBox)
        : null;
      lastActionEnvSig = actionEnv
        ? `${actionEnv.hasEditor ? 1 : 0}|${actionEnv.hasDraft ? 1 : 0}|${actionEnv.isRunning ? 1 : 0}`
        : '';
      const inlineActions = actionEnv
        ? resolveQuickActions(BUILTIN_ACTIONS, actionEnv, 'context-inline')
        : [];
      const footerActions = actionEnv
        ? resolveQuickActions(BUILTIN_ACTIONS, actionEnv, 'tray-footer')
        : [];
      els.trayEl.innerHTML = renderTrayHtml(
        lastGroups,
        activeIdx,
        modelLabel,
        lastContext,
        config,
        lastFetchAt,
        nowMs,
        syncStatus,
        inlineActions,
        footerActions,
        actionUiStates
      );
    }
    positionTray();
  };

  const applyResponse = (raw: unknown, nowMs: number) => {
    if (disposed) return;
    const parsed = parseQuotaSummary(raw);
    lastFetchAt = nowMs;
    if (parsed.length > 0) {
      lastGroups = parsed;
      if (coldStartTimer !== null) {
        window.clearTimeout(coldStartTimer);
        coldStartTimer = null;
      }
      if (!isManualRefreshing) render();
    }
  };

  const markForceCompleted = (nowMs: number, realForce: boolean) => {
    lastForceFetchAt = nowMs;
    if (realForce) lastRealForceFetchAt = nowMs;
    nextForceIntervalMs = randomBetween(FORCE_POLL_MIN_MS, FORCE_POLL_MAX_MS);
    if (expiredFetchTimer !== null) {
      window.clearTimeout(expiredFetchTimer);
      expiredFetchTimer = null;
    }
  };

  const resolveService = (): CloudCodeService | null => {
    if (cachedService && typeof cachedService.retrieveUserQuotaSummary === 'function') {
      return cachedService;
    }
    const svc = findCloudCodeService();
    if (!svc) return null;
    cachedService = svc;
    untapFn();
    untapFn = tapCloudCodeService(
      svc,
      (res, forced) => {
        if (disposed) return;
        const now = Date.now();
        if (forced) markForceCompleted(now, true);
        applyResponse(res, now);
      },
      () => internalFetchDepth > 0
    );
    return svc;
  };

  const fetchQuota = async (force = false, opts?: { manual?: boolean }): Promise<FetchOutcome> => {
    if (disposed || document.hidden) return 'skipped';
    const manual = Boolean(opts?.manual);
    const nowBefore = Date.now();

    if (force && !manual && lastForceFetchAt > 0 && nowBefore - lastForceFetchAt < FORCE_COOLDOWN_MS) {
      if (lastGroups && nowBefore - lastFetchAt < WAKE_CACHE_COOLDOWN_MS) return 'skipped';
      return fetchQuota(false);
    }
    if (force && manual && lastRealForceFetchAt > 0 && nowBefore - lastRealForceFetchAt < CLICK_FORCE_COOLDOWN_MS) {
      return 'skipped';
    }
    if (fetchInFlight) {
      if (force) {
        pendingForce = true;
        if (manual) pendingManual = true;
      }
      return 'skipped';
    }

    const svc = resolveService();
    if (!svc) return manual ? 'error' : 'skipped';

    fetchInFlight = true;
    const run = (async (): Promise<FetchOutcome> => {
      try {
        internalFetchDepth++;
        let req: Promise<unknown>;
        try {
          req = svc.retrieveUserQuotaSummary(force);
        } finally {
          internalFetchDepth--;
        }
        const res = await req;
        if (disposed) return 'skipped';
        const now = Date.now();
        if (force) markForceCompleted(now, true);
        applyResponse(res, now);
        if (!force && lastForceFetchAt === 0 && lastGroups?.length && !hasExpiredQuotaBucket(lastGroups, now)) {
          // Initial host cache already has fresh non-expired quota; defer next auto force fetch
          // to the normal random window without blocking manual clicks.
          markForceCompleted(now, false);
        }
        return 'ok';
      } catch {
        cachedService = null;
        untapFn();
        untapFn = () => {};
        return 'error';
      } finally {
        fetchInFlight = false;
        inFlightPromise = null;
      }
    })();

    inFlightPromise = run;
    const outcome = await run;

    if (!disposed && !document.hidden && pendingForce) {
      const nextManual = pendingManual;
      pendingForce = false;
      pendingManual = false;
      void fetchQuota(true, nextManual ? { manual: true } : undefined);
    }

    return outcome;
  };

  const checkDomAndModel = () => {
    if (disposed || document.hidden) return;
    const mount = findComposerQuotaMount();
    const ctxChanged = syncContextFromHost(mount?.composerBox ?? null);

    if ((!lastGroups || lastGroups.length === 0) && !fetchInFlight && Date.now() - lastFetchAt >= 5000) {
      void fetchQuota(false);
    }
    if (!lastGroups?.length && !lastContext) return;

    const triggerEl = document.getElementById(TRIGGER_ELEMENT_ID);
    const needsRemount = Boolean(
      (mount && (!triggerEl || triggerEl.parentElement !== mount.parent || triggerEl.nextElementSibling !== mount.anchor)) ||
        (!mount && triggerEl)
    );
    const curModel = readSelectedModelLabel(mount?.composerBox ?? currentComposerBox);
    let actionEnvChanged = false;
    if (isOpen && config.actions.enabled && !hasBusyAction()) {
      const box = mount?.composerBox ?? currentComposerBox;
      const editor = findComposerEditor(box);
      const nextSig = `${editor ? 1 : 0}|${hasComposerDraft(box, editor) ? 1 : 0}|${isComposerRunning(box) ? 1 : 0}`;
      actionEnvChanged = nextSig !== lastActionEnvSig;
    }
    if (needsRemount || ctxChanged || actionEnvChanged || (curModel && curModel !== lastModelLabel)) {
      render();
    } else if (isOpen) {
      positionTray();
    }
  };

  const observer = new MutationObserver(() => {
    if (disposed || obsTimer !== null) return;
    obsTimer = window.setTimeout(() => {
      obsTimer = null;
      checkDomAndModel();
    }, 250);
  });
  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
  }

  const onWake = () => {
    if (disposed || document.hidden) return;
    const mount = findComposerQuotaMount();
    const ctxChanged = syncContextFromHost(mount?.composerBox ?? null);
    const now = Date.now();
    const forceDue =
      !lastGroups ||
      hasExpiredQuotaBucket(lastGroups, now) ||
      now - lastForceFetchAt >= nextForceIntervalMs;
    if (forceDue) {
      if (ctxChanged) render();
      void fetchQuota(true);
    } else if (now - lastFetchAt >= WAKE_CACHE_COOLDOWN_MS) {
      if (ctxChanged) render();
      void fetchQuota(false);
    } else {
      render();
    }
  };

  const onDocClick = (e: MouseEvent) => {
    if (disposed) return;
    const target = e.target as Node | null;
    const triggerEl = document.getElementById(TRIGGER_ELEMENT_ID);
    const trayEl = document.getElementById(TRAY_ELEMENT_ID);
    if (
      !hasBusyAction() &&
      (isPinned || isOpen) &&
      target &&
      !triggerEl?.contains(target) &&
      !trayEl?.contains(target)
    ) {
      isPinned = false;
      clearHoverTimers();
      setOpen(false);
    }

    if (clickTimer !== null) window.clearTimeout(clickTimer);
    clickTimer = window.setTimeout(() => {
      clickTimer = null;
      checkDomAndModel();
    }, 120);
  };

  const onPopState = () => {
    if (disposed) return;
    isPinned = false;
    clearHoverTimers();
    setOpen(false);
    if (clickTimer !== null) window.clearTimeout(clickTimer);
    clickTimer = window.setTimeout(() => {
      clickTimer = null;
      checkDomAndModel();
    }, 120);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && (isOpen || isPinned)) {
      const trayEl = document.getElementById(TRAY_ELEMENT_ID);
      const triggerEl = document.getElementById(TRIGGER_ELEMENT_ID) as HTMLButtonElement | null;
      const focusInsideTray = Boolean(
        trayEl && document.activeElement && trayEl.contains(document.activeElement)
      );
      isPinned = false;
      clearHoverTimers();
      setOpen(false);
      if (focusInsideTray) {
        triggerEl?.focus({ preventScroll: true });
      }
    }
  };

  const onWindowBlur = () => {
    if (disposed || isPinned || !isOpen) return;
    clearHoverTimers();
    setOpen(false);
  };

  const onViewportChange = () => {
    if (!disposed) positionTray();
  };

  document.addEventListener('visibilitychange', onWake);
  window.addEventListener('focus', onWake);
  window.addEventListener('blur', onWindowBlur);
  document.addEventListener('click', onDocClick, true);
  window.addEventListener('popstate', onPopState);
  document.addEventListener('keydown', onKeyDown);
  window.addEventListener('resize', onViewportChange);
  window.addEventListener('scroll', onViewportChange, true);

  const scheduleNextFetch = () => {
    if (disposed) return;
    if (fetchTimer !== null) window.clearTimeout(fetchTimer);
    fetchTimer = window.setTimeout(() => {
      fetchTimer = null;
      if (disposed) return;
      if (!document.hidden) {
        const now = Date.now();
        const needForce =
          !lastGroups ||
          hasExpiredQuotaBucket(lastGroups, now) ||
          now - lastForceFetchAt >= nextForceIntervalMs;
        void fetchQuota(needForce);
      }
      scheduleNextFetch();
    }, randomBetween(FETCH_INTERVAL_MIN_MS, FETCH_INTERVAL_MAX_MS));
  };

  scheduleNextFetch();

  const tickTimer = window.setInterval(() => {
    if (disposed || document.hidden) return;
    const mount = findComposerQuotaMount();
    syncContextFromHost(mount?.composerBox ?? null);
    if (!lastGroups?.length && !lastContext) return;
    render();
    if (lastGroups?.length) {
      const now = Date.now();
      if (
        hasExpiredQuotaBucket(lastGroups, now) &&
        now - lastForceFetchAt >= FORCE_COOLDOWN_MS &&
        expiredFetchTimer === null
      ) {
        expiredFetchTimer = window.setTimeout(() => {
          expiredFetchTimer = null;
          if (!disposed && !document.hidden) void fetchQuota(true);
        }, randomBetween(EXPIRED_FETCH_MIN_MS, EXPIRED_FETCH_MAX_MS));
      }
    }
  }, TICK_INTERVAL_MS);

  // Initial synchronous context render + async quota fetch with bounded cold-start retry
  const initialMount = findComposerQuotaMount();
  if (initialMount && syncContextFromHost(initialMount.composerBox)) {
    render();
  }
  const runInitialFetch = () => {
    void fetchQuota(false).then(() => {
      if (disposed || lastGroups?.length || coldStartRetries >= MAX_COLD_START_RETRIES) return;
      coldStartRetries++;
      coldStartTimer = window.setTimeout(() => {
        coldStartTimer = null;
        if (!disposed && !document.hidden && !lastGroups?.length) {
          runInitialFetch();
        }
      }, randomBetween(COLD_START_RETRY_MIN_MS, COLD_START_RETRY_MAX_MS));
    });
  };
  runInitialFetch();

  return () => {
    disposed = true;
    untapFn();
    detachContextProvider();
    observer.disconnect();
    composerResizeObserver?.disconnect();
    composerResizeObserver = null;
    clearHoverTimers();
    clearAllActionTimers();
    if (fetchTimer !== null) window.clearTimeout(fetchTimer);
    if (expiredFetchTimer !== null) window.clearTimeout(expiredFetchTimer);
    if (coldStartTimer !== null) window.clearTimeout(coldStartTimer);
    window.clearInterval(tickTimer);
    if (obsTimer !== null) window.clearTimeout(obsTimer);
    if (clickTimer !== null) window.clearTimeout(clickTimer);
    if (ctxTimer !== null) window.clearTimeout(ctxTimer);
    if (statusHintTimer !== null) window.clearTimeout(statusHintTimer);
    document.removeEventListener('visibilitychange', onWake);
    window.removeEventListener('focus', onWake);
    window.removeEventListener('blur', onWindowBlur);
    document.removeEventListener('click', onDocClick, true);
    window.removeEventListener('popstate', onPopState);
    document.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('resize', onViewportChange);
    window.removeEventListener('scroll', onViewportChange, true);
    document.getElementById(LEGACY_QUOTA_ID)?.remove();
    document.getElementById(TRIGGER_ELEMENT_ID)?.remove();
    document.getElementById(TRAY_ELEMENT_ID)?.remove();
  };
}
