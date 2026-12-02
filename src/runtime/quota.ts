import type { ThemeConfig } from '../shared/config.ts';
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
import {
  findCloudCodeService,
  findComposerQuotaMount,
  readSelectedModelLabel,
  tapCloudCodeService,
  type CloudCodeService,
} from './adapter.ts';

const LEGACY_QUOTA_ID = 'agt-quota';
const TRIGGER_ELEMENT_ID = 'agt-quota-trigger';
const TRAY_ELEMENT_ID = 'agt-quota-tray';

const FETCH_INTERVAL_MS = 60_000;
const TICK_INTERVAL_MS = 30_000;
const FORCE_COOLDOWN_MS = 30_000;
const FORCE_POLL_INTERVAL_MS = 180_000;
const WAKE_CACHE_COOLDOWN_MS = 10_000;
const CLICK_FORCE_COOLDOWN_MS = 5_000;
const HOVER_OPEN_DELAY_MS = 35;
const HOVER_BRIDGE_DELAY_MS = 180;
const NARROW_TRAY_BREAKPOINT_PX = 560;
const MAX_VISIBLE_MODEL_CHIPS = 3;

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

function renderTriggerHtml(group: QuotaGroup): string {
  const tight = getTightestBucket(group);
  const overallLevel = tight ? classifyQuotaLevel(tight.pct, tight.disabled) : 'ok';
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

  return (
    buildGaugeSvg(tight?.pct ?? 100, overallLevel) +
    parts.join(`<span class="agt-qt-sep" aria-hidden="true">·</span>`)
  );
}

function formatTriggerAriaLabel(group: QuotaGroup): string {
  const parts: string[] = [];
  if (group.fiveHour) parts.push(`5h ${group.fiveHour.pct}%`);
  if (group.weekly) parts.push(`7d ${group.weekly.pct}%`);
  return `额度概览 ${group.shortLabel}：${parts.join('，')}`;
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

function renderSyncControls(lastFetchAt: number, nowMs: number, refreshing: boolean): string {
  return (
    `<div class="agt-q-sync">` +
    `<span class="agt-q-sync-lbl">${escHtml(formatSyncLabel(lastFetchAt, nowMs))}</span>` +
    `<button type="button" class="agt-q-refresh-btn" data-agt-action="refresh" ` +
    `title="手动刷新额度" aria-label="手动刷新额度">` +
    buildRefreshSvg(refreshing) +
    `</button>` +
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

function renderTrayHtml(
  groups: QuotaGroup[],
  activeIdx: number,
  modelLabel: string,
  config: ThemeConfig,
  lastFetchAt: number,
  nowMs: number,
  refreshing: boolean
): string {
  const active = groups[activeIdx];
  const activeLvl = getPoolLevel(active);
  const others = config.quota.showOtherPools ? groups.filter((_, i) => i !== activeIdx) : [];

  const activeMeters =
    (active.fiveHour ? renderFluidMeter('5h 窗口', active.fiveHour, nowMs) : '') +
    (active.weekly ? renderFluidMeter('7d 窗口', active.weekly, nowMs) : '');

  // Single-pool view (only 1 group returned or showOtherPools=false)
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
      renderSyncControls(lastFetchAt, nowMs, refreshing) +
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

  // Symmetric 2-pool layout (Left active pool mirrors Right other pool baseline-for-baseline)
  if (others.length === 1) {
    const other = others[0];
    const otherLvl = getPoolLevel(other);
    const otherMeters =
      (other.fiveHour ? renderFluidMeter('5h 窗口', other.fiveHour, nowMs) : '') +
      (other.weekly ? renderFluidMeter('7d 窗口', other.weekly, nowMs) : '');

    const rightCol =
      `<div class="agt-q-col agt-q-col-right">` +
      `<div class="agt-q-col-head">` +
      `<div class="agt-q-head-left">` +
      `<span class="agt-q-dot" data-level="${otherLvl}"></span>` +
      `<span class="agt-q-title">${escHtml(other.shortLabel)}</span>` +
      `</div>` +
      renderSyncControls(lastFetchAt, nowMs, refreshing) +
      `</div>` +
      `<div class="agt-q-col-body">` +
      `<div class="agt-q-meters">${otherMeters}</div>` +
      renderModelFooter(other.models) +
      `</div>` +
      `</div>`;

    return `<div class="agt-q-grid">${leftCol}${rightCol}</div>`;
  }

  // Multi-pool layout (3+ groups: Right column stretches evenly between top & bottom baselines)
  const rightCol =
    `<div class="agt-q-col agt-q-col-right">` +
    `<div class="agt-q-col-head">` +
    `<div class="agt-q-head-left">` +
    `<span class="agt-q-title">其他模型池</span>` +
    `<span class="agt-q-count">${others.length} 组</span>` +
    `</div>` +
    renderSyncControls(lastFetchAt, nowMs, refreshing) +
    `</div>` +
    `<div class="agt-q-col-body">` +
    `<div class="agt-q-pool-stack">${others.map((g) => renderCompactPoolRow(g, nowMs)).join('')}</div>` +
    `</div>` +
    `</div>`;

  return `<div class="agt-q-grid">${leftCol}${rightCol}</div>`;
}

/**
 * Mounts the composer toolbar quota trigger (left of Turbo) and composer-aligned floating detail card.
 */
export function mountQuota(config: ThemeConfig): () => void {
  let disposed = false;
  let cachedService: CloudCodeService | null = null;
  let untapFn: () => void = () => {};
  let internalFetchDepth = 0;
  let fetchInFlight = false;
  let pendingForce = false;
  let pendingManual = false;
  let hasDoneInitialForce = false;
  let lastFetchAt = 0;
  let lastForceFetchAt = 0;
  let lastGroups: QuotaGroup[] | null = null;
  let lastModelLabel = '';
  let isOpen = false;
  let isPinned = false;
  let isManualRefreshing = false;

  let currentComposerBox: HTMLElement | null = null;
  let composerResizeObserver: ResizeObserver | null = null;

  let obsTimer: number | null = null;
  let clickTimer: number | null = null;
  let hoverOpenTimer: number | null = null;
  let hoverCloseTimer: number | null = null;
  let spinResetTimer: number | null = null;

  // Clean up any legacy sidebar card from earlier builds
  document.getElementById(LEGACY_QUOTA_ID)?.remove();

  const clearHoverTimers = () => {
    if (hoverOpenTimer !== null) {
      window.clearTimeout(hoverOpenTimer);
      hoverOpenTimer = null;
    }
    if (hoverCloseTimer !== null) {
      window.clearTimeout(hoverCloseTimer);
      hoverCloseTimer = null;
    }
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
    const bottom = Math.max(viewportPad, window.innerHeight - rect.top + 8);

    const nextLeft = `${Math.round(left)}px`;
    const nextWidth = `${Math.round(width)}px`;
    const nextBottom = `${Math.round(bottom)}px`;
    const nextNarrow = width < NARROW_TRAY_BREAKPOINT_PX ? 'true' : 'false';

    if (trayEl.style.left !== nextLeft) trayEl.style.left = nextLeft;
    if (trayEl.style.width !== nextWidth) trayEl.style.width = nextWidth;
    if (trayEl.style.bottom !== nextBottom) trayEl.style.bottom = nextBottom;
    if (trayEl.getAttribute('data-narrow') !== nextNarrow) {
      trayEl.setAttribute('data-narrow', nextNarrow);
    }
  };

  const setOpen = (next: boolean) => {
    if (disposed) return;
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

  const onTriggerMouseLeave = (e: MouseEvent) => {
    if (disposed || isPinned) return;
    const trayEl = document.getElementById(TRAY_ELEMENT_ID);
    const next = e.relatedTarget as Node | null;
    if (next && trayEl?.contains(next)) return;

    const triggerEl = e.currentTarget as HTMLElement | null;
    const triggerRect = triggerEl?.getBoundingClientRect();
    const movingUpTowardTray = Boolean(triggerRect && e.clientY <= triggerRect.top + 4);
    scheduleHoverClose(movingUpTowardTray ? HOVER_BRIDGE_DELAY_MS : 0);
  };

  const onTrayMouseLeave = (e: MouseEvent) => {
    if (disposed || isPinned) return;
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
      trayEl.setAttribute('aria-label', '模型额度详情');
      trayEl.setAttribute('aria-hidden', String(!isOpen));
      trayEl.setAttribute('data-open', String(isOpen));
      trayEl.inert = !isOpen;
      trayEl.addEventListener('mouseenter', scheduleHoverOpen);
      trayEl.addEventListener('mouseleave', onTrayMouseLeave);
      trayEl.addEventListener('click', (e) => {
        e.stopPropagation();
        const target = e.target as HTMLElement | null;
        if (target?.closest('[data-agt-action="refresh"]')) {
          if (disposed) return;
          isManualRefreshing = true;
          render();
          if (spinResetTimer !== null) window.clearTimeout(spinResetTimer);
          spinResetTimer = window.setTimeout(() => {
            spinResetTimer = null;
            isManualRefreshing = false;
            render();
          }, 560);
          void fetchQuota(true, { manual: true });
        }
      });
      document.body.appendChild(trayEl);
    }

    if (!trayEl) return null;
    return { triggerEl, trayEl };
  };

  const render = () => {
    if (disposed) return;
    if (!lastGroups || lastGroups.length === 0) {
      document.getElementById(TRIGGER_ELEMENT_ID)?.remove();
      document.getElementById(TRAY_ELEMENT_ID)?.remove();
      return;
    }

    const modelLabel = readSelectedModelLabel();
    lastModelLabel = modelLabel;
    const activeIdx = Math.max(0, matchActiveQuotaGroupIndex(lastGroups, modelLabel));
    const activeGroup = lastGroups[activeIdx];
    if (!activeGroup) return;

    const els = ensureElements();
    if (!els) return;

    const nowMs = Date.now();
    els.triggerEl.setAttribute('aria-label', formatTriggerAriaLabel(activeGroup));
    els.triggerEl.innerHTML = renderTriggerHtml(activeGroup);
    els.trayEl.innerHTML = renderTrayHtml(
      lastGroups,
      activeIdx,
      modelLabel,
      config,
      lastFetchAt,
      nowMs,
      isManualRefreshing
    );
    positionTray();
  };

  const applyResponse = (raw: unknown, nowMs: number) => {
    if (disposed) return;
    const parsed = parseQuotaSummary(raw);
    lastFetchAt = nowMs;
    if (parsed.length > 0) {
      lastGroups = parsed;
      render();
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
        if (forced) {
          lastForceFetchAt = now;
          hasDoneInitialForce = true;
        }
        applyResponse(res, now);
      },
      () => internalFetchDepth > 0
    );
    return svc;
  };

  const fetchQuota = async (force = false, opts?: { manual?: boolean }): Promise<void> => {
    if (disposed || document.hidden) return;
    const manual = Boolean(opts?.manual);
    const nowBefore = Date.now();

    if (force && !manual && lastForceFetchAt > 0 && nowBefore - lastForceFetchAt < FORCE_COOLDOWN_MS) {
      if (lastGroups && nowBefore - lastFetchAt < WAKE_CACHE_COOLDOWN_MS) return;
      return fetchQuota(false);
    }
    if (force && manual && lastForceFetchAt > 0 && nowBefore - lastForceFetchAt < CLICK_FORCE_COOLDOWN_MS) {
      return;
    }
    if (fetchInFlight) {
      if (force) {
        pendingForce = true;
        if (manual) pendingManual = true;
      }
      return;
    }

    const svc = resolveService();
    if (!svc) return;

    fetchInFlight = true;
    let shouldFollowUpForce = false;
    let fetchOk = false;

    try {
      internalFetchDepth++;
      let req: Promise<unknown>;
      try {
        req = svc.retrieveUserQuotaSummary(force);
      } finally {
        internalFetchDepth--;
      }
      const res = await req;
      if (disposed) return;
      fetchOk = true;
      const now = Date.now();
      if (force) {
        lastForceFetchAt = now;
        hasDoneInitialForce = true;
      }
      applyResponse(res, now);
      if (!force && !hasDoneInitialForce) {
        hasDoneInitialForce = true;
        shouldFollowUpForce = true;
      }
    } catch {
      cachedService = null;
      untapFn();
      untapFn = () => {};
    } finally {
      fetchInFlight = false;
    }

    if (!disposed && !document.hidden) {
      if (pendingForce) {
        const nextManual = pendingManual;
        pendingForce = false;
        pendingManual = false;
        void fetchQuota(true, nextManual ? { manual: true } : undefined);
      } else if (shouldFollowUpForce && fetchOk) {
        void fetchQuota(true);
      }
    }
  };

  const checkDomAndModel = () => {
    if (disposed || document.hidden) return;
    if (!lastGroups || lastGroups.length === 0) {
      if (!fetchInFlight && Date.now() - lastFetchAt >= 5000) {
        void fetchQuota(false);
      }
      return;
    }
    const mount = findComposerQuotaMount();
    const triggerEl = document.getElementById(TRIGGER_ELEMENT_ID);
    const needsRemount = Boolean(
      (mount && (!triggerEl || triggerEl.parentElement !== mount.parent || triggerEl.nextElementSibling !== mount.anchor)) ||
        (!mount && triggerEl)
    );
    const curModel = readSelectedModelLabel();
    if (needsRemount || (curModel && curModel !== lastModelLabel)) {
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
    const now = Date.now();
    if (!lastGroups || hasExpiredQuotaBucket(lastGroups, now) || now - lastForceFetchAt >= FORCE_COOLDOWN_MS) {
      void fetchQuota(true);
    } else if (now - lastFetchAt >= WAKE_CACHE_COOLDOWN_MS) {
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
      isPinned = false;
      clearHoverTimers();
      setOpen(false);
    }
  };

  const onViewportChange = () => {
    if (!disposed) positionTray();
  };

  document.addEventListener('visibilitychange', onWake);
  window.addEventListener('focus', onWake);
  document.addEventListener('click', onDocClick, true);
  window.addEventListener('popstate', onPopState);
  document.addEventListener('keydown', onKeyDown);
  window.addEventListener('resize', onViewportChange);
  window.addEventListener('scroll', onViewportChange, true);

  const fetchTimer = window.setInterval(() => {
    if (disposed || document.hidden) return;
    const now = Date.now();
    const needForce =
      !lastGroups ||
      hasExpiredQuotaBucket(lastGroups, now) ||
      now - lastForceFetchAt >= FORCE_POLL_INTERVAL_MS;
    void fetchQuota(needForce);
  }, FETCH_INTERVAL_MS);

  const tickTimer = window.setInterval(() => {
    if (disposed || document.hidden || !lastGroups?.length) return;
    render();
    const now = Date.now();
    if (hasExpiredQuotaBucket(lastGroups, now) && now - lastForceFetchAt >= FORCE_COOLDOWN_MS) {
      void fetchQuota(true);
    }
  }, TICK_INTERVAL_MS);

  void fetchQuota(false);

  return () => {
    disposed = true;
    untapFn();
    observer.disconnect();
    composerResizeObserver?.disconnect();
    composerResizeObserver = null;
    clearHoverTimers();
    window.clearInterval(fetchTimer);
    window.clearInterval(tickTimer);
    if (obsTimer !== null) window.clearTimeout(obsTimer);
    if (clickTimer !== null) window.clearTimeout(clickTimer);
    if (spinResetTimer !== null) window.clearTimeout(spinResetTimer);
    document.removeEventListener('visibilitychange', onWake);
    window.removeEventListener('focus', onWake);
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
