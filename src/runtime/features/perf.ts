import type { PerfReliefOptions, ThemeConfig } from '../../shared/config.ts';
import { resolveUiLocale } from '../../shared/i18n.ts';
import { APP_META } from '../../shared/meta.ts';
import { extractRunningFromStoreState } from '../../shared/sidebar.ts';
import { findHostReduxStore, findToolbarMount, isComposerRunning, SELECTORS } from '../host/adapter.ts';
import {
  buildSanitizedPerfReport,
  classifyLoafEvent,
  classifyScriptSource,
  evaluateFdHealth,
  evaluatePerfHealth,
  filterPerfEvents,
  formatPerfBytes,
  formatPerfClock,
  formatPerfCount,
  formatPerfMs,
  formatPerfUptime,
  getPerfStrings,
  PERF_AUTO_GC_COOLDOWN_MS,
  PERF_AUTO_GC_HEAP_THRESHOLD_BYTES,
  PERF_AUTO_GC_IDLE_MS,
  PERF_FD_ERR_TOTAL,
  PERF_INTERACTION_THRESHOLD_MS,
  PERF_LOAF_THRESHOLD_MS,
  PERF_MAX_EVENTS,
  PERF_MAX_SAMPLES,
  PERF_PLUGIN_HIGH_RSS_BYTES,
  PERF_POLL_INTERVAL_MS,
  PERF_SEVERE_BLOCKING_MS,
  PERF_SEVERE_INTERACTION_MS,
  shouldTriggerIdleAutoGc,
  type PerfAttribution,
  type PerfBackendSnapshot,
  type PerfEventFilter,
  type PerfJankEvent,
  type PerfLocale,
  type PerfProcessLayerId,
  type PerfProcessLayerSummary,
  type PerfProcessRole,
  type PerfSamplePoint,
  type PerfScriptDetail,
  type PerfStrings,
  type PerfTrendMode,
} from '../../shared/perf.ts';
import { subscribeBodyChildList } from '../host/dom-bus.ts';
import { notifyOverlayOpen, registerOverlay } from '../host/overlay-bus.ts';
import {
  callDaemon,
  emitLocalPerfReliefOptions,
  isDaemonRpcAvailable,
  subscribePerfReliefOptions,
} from '../host/rpc.ts';
import { MONITOR_NAV_BTN_ID } from './monitor.ts';

export const PERF_NAV_BTN_ID = 'agt-perf-nav-btn';
export const PERF_PANE_ID = 'agt-perf-pane';
export const PERF_ACTIVE_ATTR = 'data-agt-perf-active';
export const PERF_NAV_ACTIVE_ATTR = 'data-agt-perf-nav-active';
export const PERF_RELIEF_ATTR = 'data-agt-perf-relief';
const LEGACY_PERF_OFFSCREEN_ATTR = 'data-agt-perf-offscreen';

const AUTO_GC_STORAGE_KEY = 'agt:perf-last-auto-gc:v1';
const AUTO_GC_CHECK_INTERVAL_MS = 60_000;

function readCrossTabAutoGcTs(): number {
  try {
    const raw = Storage.prototype.getItem.call(localStorage, AUTO_GC_STORAGE_KEY);
    const val = Number(raw);
    return Number.isFinite(val) && val > 0 ? val : 0;
  } catch {
    return 0;
  }
}

function writeCrossTabAutoGcTs(ts: number): void {
  try {
    Storage.prototype.setItem.call(localStorage, AUTO_GC_STORAGE_KEY, String(ts));
  } catch {
    // Ignore restricted storage errors.
  }
}

function applyPerfRootAttrs(options: PerfReliefOptions): void {
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  if (!root) return;
  root.removeAttribute(LEGACY_PERF_OFFSCREEN_ATTR);
  if (options.reduceVisualEffects) {
    root.setAttribute(PERF_RELIEF_ATTR, 'true');
  } else {
    root.removeAttribute(PERF_RELIEF_ATTR);
  }
}

/**
 * Synchronizes the root attribute disabling large-surface backdrop-blur layers (preserves GPU animations).
 */
export function mountPerfRelief(enabled: boolean): () => void {
  const root = document.documentElement;
  if (!root) return () => {};
  if (enabled) {
    root.setAttribute(PERF_RELIEF_ATTR, 'true');
  } else {
    root.removeAttribute(PERF_RELIEF_ATTR);
  }
  return () => {
    root.removeAttribute(PERF_RELIEF_ATTR);
  };
}

/**
 * Mounts optional host performance accelerators (large-blur removal and idle auto-GC)
 * with zero-reload live synchronization across windows.
 */
export function mountPerfAccelerators(initial: PerfReliefOptions): () => void {
  let disposed = false;
  let current: PerfReliefOptions = {
    reduceVisualEffects: Boolean(initial.reduceVisualEffects),
    idleAutoGc: Boolean(initial.idleAutoGc),
  };

  let lastUserActivityMs = Date.now();
  let lastLocalAutoGcMs = 0;
  let gcInFlight = false;
  let idleTimer: number | null = null;
  let activityListenersAttached = false;

  const onUserActivity = () => {
    lastUserActivityMs = Date.now();
  };

  const stopIdleGcWatcher = () => {
    if (idleTimer !== null) {
      window.clearInterval(idleTimer);
      idleTimer = null;
    }
    if (activityListenersAttached) {
      activityListenersAttached = false;
      try {
        document.removeEventListener('pointerdown', onUserActivity, true);
        document.removeEventListener('keydown', onUserActivity, true);
      } catch {
        // Ignore teardown failures in mocked environments.
      }
    }
  };

  const runIdleGcCheck = () => {
    if (disposed || gcInFlight || !current.idleAutoGc) return;
    const nowMs = Date.now();
    const heap = readLocalJsHeap();
    const lastAutoGcMs = Math.max(lastLocalAutoGcMs, readCrossTabAutoGcTs());
    if (
      !shouldTriggerIdleAutoGc({
        enabled: current.idleAutoGc,
        rpcAvailable: isDaemonRpcAvailable(),
        nowMs,
        lastUserActivityMs,
        lastAutoGcMs,
        usedJsHeapBytes: heap?.usedBytes ?? null,
        activeHostSessions: countActiveHostSessions(),
        idleMs: PERF_AUTO_GC_IDLE_MS,
        heapThresholdBytes: PERF_AUTO_GC_HEAP_THRESHOLD_BYTES,
        cooldownMs: PERF_AUTO_GC_COOLDOWN_MS,
      })
    ) {
      return;
    }
    gcInFlight = true;
    lastLocalAutoGcMs = nowMs;
    writeCrossTabAutoGcTs(nowMs);
    void callDaemon('perf.gc', undefined, 8_000)
      .catch(() => {})
      .finally(() => {
        gcInFlight = false;
      });
  };

  const syncIdleGcWatcher = () => {
    if (disposed || !current.idleAutoGc) {
      stopIdleGcWatcher();
      return;
    }
    if (!activityListenersAttached && typeof document !== 'undefined') {
      activityListenersAttached = true;
      lastUserActivityMs = Date.now();
      try {
        document.addEventListener('pointerdown', onUserActivity, { capture: true, passive: true });
        document.addEventListener('keydown', onUserActivity, { capture: true, passive: true });
      } catch {
        // Ignore in mocked test environments.
      }
    }
    if (idleTimer === null && typeof window !== 'undefined' && typeof window.setInterval === 'function') {
      idleTimer = window.setInterval(runIdleGcCheck, AUTO_GC_CHECK_INTERVAL_MS);
    }
  };

  const applyOptions = (next: PerfReliefOptions) => {
    if (disposed) return;
    current = {
      reduceVisualEffects: Boolean(next.reduceVisualEffects),
      idleAutoGc: Boolean(next.idleAutoGc),
    };
    applyPerfRootAttrs(current);
    syncIdleGcWatcher();
  };

  applyOptions(current);
  const unsub = subscribePerfReliefOptions((next) => {
    applyOptions(next);
  });

  return () => {
    if (disposed) return;
    disposed = true;
    unsub();
    stopIdleGcWatcher();
    const root = typeof document !== 'undefined' ? document.documentElement : null;
    root?.removeAttribute(PERF_RELIEF_ATTR);
    root?.removeAttribute(LEGACY_PERF_OFFSCREEN_ATTR);
  };
}

function countActiveHostSessions(): number {
  let active = 0;
  try {
    const store = findHostReduxStore();
    if (store) {
      const running = extractRunningFromStoreState(store.getState());
      active = Math.max(active, running.size);
    }
  } catch {
    // Ignore transient store lookup errors.
  }
  try {
    const spinners = document.querySelectorAll(SELECTORS.sidebarSpinner).length;
    active = Math.max(active, spinners);
    const mount = findToolbarMount();
    if (mount?.composerBox && isComposerRunning(mount.composerBox)) {
      active = Math.max(active, 1);
    }
  } catch {
    // Ignore transient DOM errors.
  }
  return active;
}

const SIDEBAR_NAV_SELECTOR = '[data-testid="sidebar-navigation-items"]';
const MAIN_BODY_SELECTOR = '[data-main-content-body="true"]';
const SIDEBAR_ROOT_SELECTOR = '[role="navigation"]';
const CONVERSATION_ROW_SELECTOR = '[data-testid="conversation-row-sidebar"]';
const OBSERVER_DEBOUNCE_MS = 160;
const RPC_TIMEOUT_MS = 6_000;
const MANUAL_SPIN_MIN_MS = 560;

const PASSIVE_POINTER_EVENTS = new Set([
  'pointerover',
  'pointerenter',
  'pointerout',
  'pointerleave',
  'mouseover',
  'mouseenter',
  'mouseout',
  'mouseleave',
  'pointermove',
  'mousemove',
]);

const ROLE_COLOR_MAP: Readonly<Record<PerfProcessRole, string>> = {
  renderer: 'var(--agt-perf-c0)',
  language_server: 'var(--agt-perf-c4)',
  main: 'var(--agt-perf-c5)',
  gpu: 'var(--agt-perf-c2)',
  sidecar: 'var(--agt-perf-c4)',
  utility: 'var(--agt-perf-c5)',
  plugin: 'var(--agt-perf-c1)',
  other: 'var(--agt-perf-c5)',
};

const LAYER_COLOR_MAP: Readonly<Record<PerfProcessLayerId, string>> = {
  engine: 'var(--agt-perf-c4)',
  renderer: 'var(--agt-perf-c0)',
  main: 'var(--agt-perf-c5)',
  plugin: 'var(--agt-perf-c1)',
};

const ICON_PULSE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true">' +
  '<path d="M120-450v-60h158l86-229q6-16 20.5-24.5T416-772q17 0 31.5 9t20.5 25l104 332 54-142q6-15 19.5-23.5T676-580h164v60H676l-86 226q-6 16-20.5 24.5T538-261q-17 0-31.5-9t-20.5-25L382-627l-54 143q-6 16-19.5 25T278-450H120Z" />' +
  '</svg>';

const ICON_REFRESH_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true">' +
  '<path d="M481.54-180q-125.62,0-212.81-87.17T181.54-479.94t87.19-212.83T481.54-780q70.15,0 132.77,31.19t104.15,88.04V-780h60v244.61H533.85v-60h158q-31.62-57.92-87.69-91.27T481.54-720q-100,0-170,70t-70,170t70,170t170,70q77,0 139-44t87-116h63.23Q743.54-302.08 663.5-241.04T481.54-180Z" />' +
  '</svg>';

const ICON_CLOSE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 -960 960 960" fill="currentColor" aria-hidden="true">' +
  '<path d="M480-437.85L277.08-234.92q-8.31,8.31-20.88,8.5t-21.27-8.5T226.23-256t8.69-21.08L437.85-480L234.92-682.92q-8.31-8.31-8.5-20.88t8.5-21.27T256-733.77t21.08,8.69L480-522.15L682.92-725.08q8.31-8.31 20.88-8.5t21.27,8.5T733.77-704t-8.69,21.08L522.15-480L725.08-277.08q8.31,8.31 8.5,20.88t-8.5,21.27T704-226.23t-21.08-8.69L480-437.85Z" />' +
  '</svg>';

const ICON_KPI_JANK_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />' +
  '<line x1="12" y1="9" x2="12" y2="13" />' +
  '<line x1="12" y1="17" x2="12.01" y2="17" />' +
  '</svg>';

const ICON_KPI_BLOCK_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<circle cx="12" cy="12" r="9" />' +
  '<path d="M12 7v5l3 3" />' +
  '</svg>';

const ICON_KPI_MEM_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="4" y="4" width="16" height="16" rx="2" />' +
  '<rect x="9" y="9" width="6" height="6" />' +
  '<path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3" />' +
  '</svg>';

const ICON_KPI_DOM_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M16 18l6-6-6-6M8 6l-6 6 6 6" />' +
  '</svg>';

export interface MountPerfOptions {
  generation?: number;
  onBeforeOpen?: () => void;
}

export interface AppPerfHandle {
  dispose(): void;
  open(): void;
  close(): void;
  isOpen(): boolean;
}

interface BrowserPerfMemory {
  usedJSHeapSize?: number;
  totalJSHeapSize?: number;
  jsHeapSizeLimit?: number;
}

interface RawLoafScriptEntry {
  invokerType?: unknown;
  invoker?: unknown;
  sourceURL?: unknown;
  sourceFunctionName?: unknown;
  duration?: unknown;
  forcedStyleAndLayoutDuration?: unknown;
  pauseDuration?: unknown;
}

interface RawLoafEntry {
  startTime?: unknown;
  duration?: unknown;
  blockingDuration?: unknown;
  renderStart?: unknown;
  styleAndLayoutStart?: unknown;
  firstUIEventTimestamp?: unknown;
  scripts?: unknown;
}

interface RawEventTimingEntry {
  name?: unknown;
  startTime?: unknown;
  duration?: unknown;
  processingStart?: unknown;
  processingEnd?: unknown;
  interactionId?: unknown;
}

function escapeHtml(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function readLocalJsHeap(): { usedBytes: number; totalBytes: number } | null {
  try {
    const mem = (performance as unknown as { memory?: BrowserPerfMemory }).memory;
    if (!mem || typeof mem.usedJSHeapSize !== 'number') return null;
    return {
      usedBytes: mem.usedJSHeapSize,
      totalBytes: typeof mem.totalJSHeapSize === 'number' ? mem.totalJSHeapSize : mem.usedJSHeapSize,
    };
  } catch {
    return null;
  }
}

function readVisibleDomNodeCount(): number {
  try {
    return document.getElementsByTagName('*').length;
  } catch {
    return 0;
  }
}

function copyTextWithFallback(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).then(
      () => true,
      () => fallbackCopy(text)
    );
  }
  return Promise.resolve(fallbackCopy(text));
}

function fallbackCopy(text: string): boolean {
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    ta.style.pointerEvents = 'none';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

function resolveTriggerLabel(
  scripts: readonly PerfScriptDetail[],
  hadUiEvent: boolean,
  fallback: string
): string {
  if (scripts.length === 0) {
    return hadUiEvent ? 'UI render / style update' : fallback;
  }
  let top = scripts[0];
  for (let i = 1; i < scripts.length; i += 1) {
    if (scripts[i].durationMs > top.durationMs) top = scripts[i];
  }
  const invoker = top.invoker || top.invokerType || fallback;
  if (top.source === 'extension') {
    return `${invoker} (${APP_META.appId})`;
  }
  return invoker;
}

function buildTrendSvg(
  samples: readonly PerfSamplePoint[],
  mode: PerfTrendMode,
  strings: PerfStrings
): string {
  const effectiveSamples =
    mode === 'fd' ? samples.filter((s) => s.fdTotal !== null) : samples;

  if (effectiveSamples.length < 2) {
    const emptyMsg = mode === 'fd' ? strings.trendFdUnavailable : strings.trendWaiting;
    return `<div class="agt-perf-trend-empty">${escapeHtml(emptyMsg)}</div>`;
  }

  const W = 520;
  const H = 104;
  const padX = 6;
  const padTop = 10;
  const padBottom = 10;
  const innerW = W - padX * 2;
  const innerH = H - padTop - padBottom;

  const hasEngineSeries =
    mode === 'memory' && effectiveSamples.some((s) => s.engineRssMb !== null && s.engineRssMb > 0);

  const primaryVals = effectiveSamples.map((s) => {
    if (mode === 'fd') return s.fdTotal ?? 0;
    if (mode === 'cpu') return s.busyPct ?? 0;
    return s.totalRssMb ?? s.jsHeapMb ?? 0;
  });
  const secondaryVals =
    mode === 'memory'
      ? effectiveSamples.map((s) =>
          hasEngineSeries
            ? s.engineRssMb
            : s.totalRssMb !== null && s.jsHeapMb !== null
              ? s.jsHeapMb
              : null
        )
      : effectiveSamples.map(() => null);

  let peakPrimary = 0;
  for (const v of primaryVals) {
    if (v > peakPrimary) peakPrimary = v;
  }

  let maxV = 1;
  if (mode === 'cpu') {
    maxV = Math.max(30, peakPrimary) * 1.15;
    maxV = Math.min(100, maxV);
  } else if (mode === 'fd') {
    maxV = Math.max(200, peakPrimary * 1.18);
  } else {
    maxV = Math.max(100, peakPrimary * 1.15);
  }

  const toPt = (i: number, v: number): [number, number] => {
    const x = padX + (i / (effectiveSamples.length - 1)) * innerW;
    const clamped = Math.max(0, Math.min(maxV, v));
    const y = padTop + (1 - clamped / maxV) * innerH;
    return [x, y];
  };

  const primaryPts = primaryVals.map((v, i) => toPt(i, v));
  const lineD = primaryPts
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)} ${p[1].toFixed(1)}`)
    .join(' ');
  const areaD = `${lineD} L${primaryPts[primaryPts.length - 1][0].toFixed(1)} ${H - padBottom} L${primaryPts[0][0].toFixed(1)} ${H - padBottom} Z`;

  let secondaryPath = '';
  const hasSecondary = secondaryVals.some((v) => v !== null);
  if (hasSecondary) {
    const secParts: string[] = [];
    let started = false;
    for (let i = 0; i < secondaryVals.length; i += 1) {
      const v = secondaryVals[i];
      if (v === null) {
        started = false;
        continue;
      }
      const [x, y] = toPt(i, v);
      secParts.push(`${started ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`);
      started = true;
    }
    if (secParts.length >= 2) {
      secondaryPath = `<path class="agt-perf-trend-line-sec" d="${secParts.join(' ')}" />`;
    }
  }

  const segW = innerW / Math.max(1, effectiveSamples.length - 1);
  const hitRects = effectiveSamples
    .map((s, idx) => {
      const [px, py] = primaryPts[idx];
      const rx = Math.max(0, px - segW / 2);
      const rw = Math.min(W - rx, segW);
      let readout: string;
      if (mode === 'fd') {
        readout = `${formatPerfClock(s.timestampMs)} · ${strings.trendFdSummary(
          formatPerfCount(s.fdTotal),
          formatPerfCount(peakPrimary)
        )}`;
      } else if (mode === 'memory') {
        readout = hasEngineSeries
          ? `${formatPerfClock(s.timestampMs)} · ${strings.trendMemoryEngineSummary(
              s.totalRssMb !== null ? `${s.totalRssMb} MB` : '—',
              s.engineRssMb !== null ? `${s.engineRssMb} MB` : '—'
            )}`
          : `${formatPerfClock(s.timestampMs)} · ${strings.trendMemorySummary(
              s.totalRssMb !== null ? `${s.totalRssMb} MB` : '—',
              s.jsHeapMb !== null ? `${s.jsHeapMb} MB` : '—'
            )}`;
      } else {
        readout = `${formatPerfClock(s.timestampMs)} · ${strings.trendCpuSummary(
          s.busyPct !== null ? `${s.busyPct.toFixed(1)}%` : '—',
          s.recalcPerSec !== null ? `${s.recalcPerSec.toFixed(1)}` : '—'
        )}`;
      }
      return (
        `<rect class="agt-perf-trend-hit" x="${rx.toFixed(1)}" y="0" width="${rw.toFixed(1)}" height="${H}" ` +
        `data-px="${px.toFixed(1)}" data-py="${py.toFixed(1)}" data-tip="${escapeHtml(readout)}" />`
      );
    })
    .join('');

  const lastPt = primaryPts[primaryPts.length - 1];
  const gradId =
    mode === 'memory'
      ? 'agt-perf-grad-mem'
      : mode === 'fd'
        ? 'agt-perf-grad-fd'
        : 'agt-perf-grad-cpu';
  const strokeColor =
    mode === 'memory'
      ? 'var(--agt-perf-c4)'
      : mode === 'fd'
        ? 'var(--agt-perf-c1)'
        : 'var(--agt-perf-c2)';

  return (
    `<svg class="agt-perf-trend-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">` +
    `<defs>` +
    `<linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0%" stop-color="${strokeColor}" stop-opacity="0.22" />` +
    `<stop offset="100%" stop-color="${strokeColor}" stop-opacity="0.01" />` +
    `</linearGradient>` +
    `</defs>` +
    `<line class="agt-perf-trend-grid" x1="${padX}" y1="${padTop}" x2="${W - padX}" y2="${padTop}" />` +
    `<line class="agt-perf-trend-grid" x1="${padX}" y1="${(padTop + H - padBottom) / 2}" x2="${W - padX}" y2="${(padTop + H - padBottom) / 2}" />` +
    `<line class="agt-perf-trend-grid" x1="${padX}" y1="${H - padBottom}" x2="${W - padX}" y2="${H - padBottom}" />` +
    `<path d="${areaD}" fill="url(#${gradId})" />` +
    secondaryPath +
    `<path class="agt-perf-trend-line" d="${lineD}" style="stroke:${strokeColor}" />` +
    `<line class="agt-perf-trend-guide" x1="${lastPt[0].toFixed(1)}" y1="${padTop}" x2="${lastPt[0].toFixed(1)}" y2="${H - padBottom}" style="opacity:0" />` +
    `<circle class="agt-perf-trend-dot" cx="${lastPt[0].toFixed(1)}" cy="${lastPt[1].toFixed(1)}" r="3" style="fill:${strokeColor};opacity:0" />` +
    hitRects +
    `</svg>`
  );
}

/**
 * Mounts the passive LoAF/interaction observer, dedicated sidebar nav entry,
 * and on-demand App Performance dashboard (zero background polling when closed).
 */
export function mountAppPerf(config: ThemeConfig, opts: MountPerfOptions = {}): AppPerfHandle {
  const locale: PerfLocale = resolveUiLocale(config);
  const strings = getPerfStrings(locale);

  let disposed = false;
  let isOpen = false;
  let isPaused = false;
  let perfOpts: PerfReliefOptions = {
    reduceVisualEffects: Boolean(config.perf.reduceVisualEffects),
    idleAutoGc: Boolean(config.perf.idleAutoGc),
  };
  let liteModeEnabled = perfOpts.reduceVisualEffects;
  let gcRunning = false;
  let reloadArmed = false;
  let isTableHovered = false;
  let pendingTableRefresh = false;
  let trendMode: PerfTrendMode = 'memory';
  let activeFilter: PerfEventFilter = 'all';
  let selectedEventId: number | null = null;
  let expandedLayerId: PerfProcessLayerId | null = null;

  const mountedWallMs = Date.now();
  let nextEventId = 1;
  const interactionIndex = new Map<number, number>();

  let events: PerfJankEvent[] = [];
  let samples: PerfSamplePoint[] = [];
  let latestBackend: PerfBackendSnapshot | null = null;
  let latestVisibleDomNodes = readVisibleDomNodeCount();
  let lastRpcError = false;

  let navBtn: HTMLButtonElement | null = null;
  let paneEl: HTMLElement | null = null;
  let activeBodyHost: HTMLElement | null = null;
  let activeSidebarHost: HTMLElement | null = null;

  let unsubBodyDom: (() => void) | null = null;
  let domObserverTimer: number | null = null;
  let pollTimer: number | null = null;
  let copyResetTimer: number | null = null;
  let gcResetTimer: number | null = null;
  let reloadResetTimer: number | null = null;
  let sampleInFlight = false;
  let sampleSeq = 0;
  let manualSpinActive = false;
  let manualSpinStartedAt = 0;
  let manualSpinTimer: number | null = null;
  let manualSpinSeq = 0;
  let loafObserver: PerformanceObserver | null = null;
  let eventObserver: PerformanceObserver | null = null;

  const isStale = (): boolean =>
    disposed || (opts.generation !== undefined && globalThis.__AGT_GEN__ !== opts.generation);

  const getEl = <T extends HTMLElement = HTMLElement>(key: string): T | null =>
    paneEl?.querySelector<T>(`[data-perf-el="${key}"]`) ?? null;

  const updateNavVisualState = (): void => {
    if (navBtn) {
      navBtn.setAttribute('data-active', String(isOpen));
      if (isOpen) navBtn.setAttribute('aria-current', 'page');
      else navBtn.removeAttribute('aria-current');
    }
  };

  const pushEvent = (
    ev: PerfJankEvent,
    interactionId = 0
  ): void => {
    // Deduplicate multi-phase browser Event Timing entries (pointerdown/pointerup/click) sharing an interactionId.
    if (ev.kind === 'interaction') {
      if (interactionId > 0 && interactionIndex.has(interactionId)) {
        const existingId = interactionIndex.get(interactionId);
        const existing = events.find((x) => x.id === existingId);
        if (existing) {
          if (ev.durationMs > existing.durationMs) {
            existing.durationMs = ev.durationMs;
            existing.blockingMs = ev.blockingMs;
            existing.renderMs = ev.renderMs;
            existing.inputDelayMs = Math.max(existing.inputDelayMs, ev.inputDelayMs);
            existing.triggerLabel = ev.triggerLabel;
            if (ev.severe && !existing.severe) {
              existing.severe = true;
            }
          }
          return;
        }
      }
      // Deduplicate an interaction entry that overlaps an already-recorded LoAF UI frame within 60ms.
      const dup = events.some(
        (x) =>
          x.kind === 'loaf' &&
          x.hadUiEvent &&
          Math.abs(x.timestampMs - ev.timestampMs) <= 60
      );
      if (dup) return;
      if (interactionId > 0) {
        interactionIndex.set(interactionId, ev.id);
        if (interactionIndex.size > PERF_MAX_EVENTS * 2) {
          const firstKey = interactionIndex.keys().next().value;
          if (firstKey !== undefined) interactionIndex.delete(firstKey);
        }
      }
    }

    events.unshift(ev);
    if (events.length > PERF_MAX_EVENTS) {
      events.length = PERF_MAX_EVENTS;
    }

    if (isOpen && !isPaused) {
      renderHeaderAndKpis();
      renderFilterCounts();
      if (isTableHovered || selectedEventId !== null) {
        pendingTableRefresh = true;
        renderFrozenHint();
      } else {
        renderEventsTable();
      }
    }
  };

  const startPassiveObservers = (): void => {
    if (typeof PerformanceObserver !== 'function') return;
    const supported = Array.isArray(PerformanceObserver.supportedEntryTypes)
      ? PerformanceObserver.supportedEntryTypes
      : [];

    const timeOrigin =
      typeof performance !== 'undefined' && Number.isFinite(performance.timeOrigin)
        ? performance.timeOrigin
        : Date.now();

    if (supported.includes('long-animation-frame')) {
      try {
        loafObserver = new PerformanceObserver((list) => {
          if (isStale()) return;
          for (const raw of list.getEntries()) {
            const entry = raw as unknown as RawLoafEntry;
            const durationMs = Math.round(Number(entry.duration) || 0);
            if (durationMs < PERF_LOAF_THRESHOLD_MS) continue;
            const startTime = Number(entry.startTime) || 0;
            const blockingMs = Math.max(0, Math.round(Number(entry.blockingDuration) || 0));
            const renderStart = Number(entry.renderStart) || 0;
            const styleStart = Number(entry.styleAndLayoutStart) || 0;
            const renderMs =
              renderStart > 0 ? Math.max(0, Math.round(startTime + durationMs - renderStart)) : 0;
            const styleLayoutMs =
              styleStart > 0 ? Math.max(0, Math.round(startTime + durationMs - styleStart)) : 0;
            const hadUiEvent = (Number(entry.firstUIEventTimestamp) || 0) > 0;

            const rawScripts = Array.isArray(entry.scripts) ? (entry.scripts as RawLoafScriptEntry[]) : [];
            let forcedLayoutMs = 0;
            const scripts: PerfScriptDetail[] = [];
            for (const s of rawScripts) {
              const sDur = Math.max(0, Math.round(Number(s?.duration) || 0));
              const sForced = Math.max(0, Math.round(Number(s?.forcedStyleAndLayoutDuration) || 0));
              const sPause = Math.max(0, Math.round(Number(s?.pauseDuration) || 0));
              forcedLayoutMs += sForced;
              const srcUrl = typeof s?.sourceURL === 'string' ? s.sourceURL : '';
              const classified = classifyScriptSource(srcUrl);
              scripts.push({
                invokerType: typeof s?.invokerType === 'string' ? s.invokerType : '',
                invoker: typeof s?.invoker === 'string' ? s.invoker.slice(0, 100) : '',
                source: classified.source,
                sourceLabel: classified.sourceLabel,
                fnName: typeof s?.sourceFunctionName === 'string' ? s.sourceFunctionName.slice(0, 60) : '',
                durationMs: sDur,
                forcedLayoutMs: sForced,
                pauseMs: sPause,
              });
            }
            scripts.sort((a, b) => b.durationMs - a.durationMs);

            const attribution = classifyLoafEvent({
              durationMs,
              renderMs,
              styleLayoutMs,
              forcedLayoutMs,
              scripts,
            });
            const severe = blockingMs >= PERF_SEVERE_BLOCKING_MS || durationMs >= 300;

            pushEvent({
              id: nextEventId++,
              timestampMs: Math.round(timeOrigin + startTime),
              kind: 'loaf',
              durationMs,
              blockingMs,
              renderMs,
              styleLayoutMs,
              forcedLayoutMs,
              inputDelayMs: 0,
              hadUiEvent,
              attribution,
              triggerLabel: resolveTriggerLabel(scripts, hadUiEvent, 'Animation frame'),
              severe,
              scripts: scripts.slice(0, 8),
            });
          }
        });
        loafObserver.observe({ type: 'long-animation-frame', buffered: true });
      } catch {
        loafObserver = null;
      }
    }

    if (supported.includes('event')) {
      try {
        eventObserver = new PerformanceObserver((list) => {
          if (isStale()) return;
          for (const raw of list.getEntries()) {
            const entry = raw as unknown as RawEventTimingEntry;
            const name = typeof entry.name === 'string' ? entry.name : '';
            if (!name || PASSIVE_POINTER_EVENTS.has(name)) continue;
            const interactionId = Number(entry.interactionId) || 0;
            if (interactionId <= 0 && name !== 'click' && name !== 'keydown' && name !== 'input') {
              continue;
            }
            const durationMs = Math.round(Number(entry.duration) || 0);
            if (durationMs < PERF_INTERACTION_THRESHOLD_MS) continue;
            const startTime = Number(entry.startTime) || 0;
            const procStart = Number(entry.processingStart) || startTime;
            const procEnd = Number(entry.processingEnd) || procStart;
            const inputDelayMs = Math.max(0, Math.round(procStart - startTime));
            const procMs = Math.max(0, Math.round(procEnd - procStart));
            const renderMs = Math.max(0, durationMs - inputDelayMs - procMs);
            const blockingMs = Math.max(0, durationMs - 50);

            pushEvent(
              {
                id: nextEventId++,
                timestampMs: Math.round(timeOrigin + startTime),
                kind: 'interaction',
                durationMs,
                blockingMs,
                renderMs,
                styleLayoutMs: 0,
                forcedLayoutMs: 0,
                inputDelayMs,
                hadUiEvent: true,
                attribution: 'host',
                triggerLabel: `UI ${name} (${inputDelayMs}ms queue)`,
                severe: durationMs >= PERF_SEVERE_INTERACTION_MS,
                scripts: [],
              },
              interactionId
            );
          }
        });
        eventObserver.observe({
          type: 'event',
          buffered: true,
          durationThreshold: PERF_INTERACTION_THRESHOLD_MS,
        } as PerformanceObserverInit);
      } catch {
        eventObserver = null;
      }
    }
  };

  const stopBackendSampling = (): void => {
    if (pollTimer !== null) {
      window.clearInterval(pollTimer);
      pollTimer = null;
    }
    if (isDaemonRpcAvailable()) {
      void callDaemon('perf.stop', undefined, 3_000).catch(() => {});
    }
  };

  const clearManualSpin = (): void => {
    manualSpinSeq += 1;
    manualSpinActive = false;
    if (manualSpinTimer !== null) {
      window.clearTimeout(manualSpinTimer);
      manualSpinTimer = null;
    }
    paneEl?.querySelector<Element>('[data-perf-action="refresh"] svg')?.classList.remove('agt-perf-spin');
  };

  const startManualSpin = (): number => {
    const seq = ++manualSpinSeq;
    manualSpinActive = true;
    manualSpinStartedAt = Date.now();
    if (manualSpinTimer !== null) {
      window.clearTimeout(manualSpinTimer);
      manualSpinTimer = null;
    }
    paneEl?.querySelector<Element>('[data-perf-action="refresh"] svg')?.classList.add('agt-perf-spin');
    return seq;
  };

  const stopManualSpin = (seq?: number): void => {
    if (!manualSpinActive) return;
    if (seq !== undefined && seq !== manualSpinSeq) return;
    const targetSeq = manualSpinSeq;
    const remaining = MANUAL_SPIN_MIN_MS - (Date.now() - manualSpinStartedAt);
    if (remaining <= 0) {
      clearManualSpin();
      return;
    }
    if (manualSpinTimer !== null) {
      window.clearTimeout(manualSpinTimer);
    }
    manualSpinTimer = window.setTimeout(() => {
      manualSpinTimer = null;
      if (isStale() || targetSeq !== manualSpinSeq) return;
      clearManualSpin();
    }, remaining);
  };

  const runSampleOnce = async (manual = false): Promise<void> => {
    if (isStale() || !isOpen) return;
    if (sampleInFlight) {
      if (manual) startManualSpin();
      return;
    }
    sampleInFlight = true;
    const mySeq = ++sampleSeq;
    const spinSeq = manual ? startManualSpin() : null;

    try {
      latestVisibleDomNodes = readVisibleDomNodeCount();
      let snap: PerfBackendSnapshot | null = null;
      if (isDaemonRpcAvailable()) {
        try {
          snap = await callDaemon('perf.snapshot', undefined, RPC_TIMEOUT_MS);
          lastRpcError = !snap?.ok;
        } catch {
          lastRpcError = true;
          snap = null;
        }
      } else {
        lastRpcError = true;
      }

      if (isStale() || mySeq !== sampleSeq) return;
      if (snap) {
        latestBackend = snap;
      }

      const localHeap = readLocalJsHeap();
      const jsHeapBytes = latestBackend?.heapUsage?.usedBytes ?? localHeap?.usedBytes ?? null;
      const embedderBytes = latestBackend?.heapUsage?.embedderBytes ?? null;
      const totalRssBytes =
        latestBackend?.processTree?.supported && latestBackend.processTree.totalRssBytes > 0
          ? latestBackend.processTree.totalRssBytes
          : null;
      const layers = latestBackend?.processTree?.layers ?? [];
      const engineLayer = layers.find((l) => l.layer === 'engine');
      const pluginLayer = layers.find((l) => l.layer === 'plugin');
      const engineRssMb =
        engineLayer && engineLayer.rssBytes > 0 ? Math.round(engineLayer.rssBytes / 1048576) : null;
      const pluginRssMb =
        pluginLayer && pluginLayer.rssBytes > 0 ? Math.round(pluginLayer.rssBytes / 1048576) : null;
      const fdTotal = latestBackend?.processTree?.fd?.supported
        ? latestBackend.processTree.fd.total
        : null;
      const delta = latestBackend?.metricsDelta ?? null;
      const recalcPerSec =
        delta && delta.windowSec > 0
          ? Math.round((delta.recalcStyleCount / delta.windowSec) * 10) / 10
          : null;

      samples.push({
        timestampMs: Date.now(),
        totalRssMb: totalRssBytes !== null ? Math.round(totalRssBytes / 1048576) : null,
        engineRssMb,
        pluginRssMb,
        jsHeapMb: jsHeapBytes !== null ? Math.round(jsHeapBytes / 1048576) : null,
        embedderMb: embedderBytes !== null ? Math.round(embedderBytes / 1048576) : null,
        busyPct: delta?.mainThreadBusyPct ?? null,
        recalcPerSec,
        nodes: latestBackend?.domCounters?.nodes ?? null,
        listeners: latestBackend?.domCounters?.jsEventListeners ?? null,
        fdTotal,
      });
      if (samples.length > PERF_MAX_SAMPLES) {
        samples.splice(0, samples.length - PERF_MAX_SAMPLES);
      }

      if (isOpen) {
        renderAll();
      }
    } finally {
      sampleInFlight = false;
      if (spinSeq !== null) {
        stopManualSpin(spinSeq);
      } else if (manualSpinActive) {
        stopManualSpin();
      }
    }
  };

  const startLivePolling = (): void => {
    if (isStale() || !isOpen || isPaused || document.hidden) return;
    if (pollTimer === null) {
      pollTimer = window.setInterval(() => {
        if (isStale() || !isOpen || isPaused || document.hidden) {
          stopBackendSampling();
          return;
        }
        void runSampleOnce();
      }, PERF_POLL_INTERVAL_MS);
    }
    void runSampleOnce();
  };

  const renderStatusStrip = (): void => {
    const dot = getEl('live-dot');
    const lbl = getEl('live-label');
    const pauseBtn = getEl<HTMLButtonElement>('pause-btn');
    if (dot && lbl) {
      if (isPaused) {
        dot.setAttribute('data-state', 'paused');
        lbl.textContent = strings.samplingPaused;
      } else if (lastRpcError || !isDaemonRpcAvailable()) {
        dot.setAttribute('data-state', 'offline');
        lbl.textContent = strings.samplingOffline;
      } else {
        dot.setAttribute('data-state', 'live');
        lbl.textContent = strings.samplingLive;
      }
    }
    if (pauseBtn) {
      pauseBtn.textContent = isPaused ? strings.btnResume : strings.btnPause;
      pauseBtn.setAttribute('data-active', String(isPaused));
    }
  };

  const renderHeaderAndKpis = (): void => {
    const localHeap = readLocalJsHeap();
    const domNodes = latestBackend?.domCounters?.nodes ?? null;
    const listeners = latestBackend?.domCounters?.jsEventListeners ?? null;
    const procTree = latestBackend?.processTree;
    const totalRssBytes =
      procTree?.supported && procTree.totalRssBytes > 0 ? procTree.totalRssBytes : null;
    const layers = procTree?.layers ?? [];
    const engineLayer = layers.find((l) => l.layer === 'engine');
    const rendererLayer = layers.find((l) => l.layer === 'renderer');
    const pluginLayer = layers.find((l) => l.layer === 'plugin');
    const pluginRssBytes = pluginLayer && pluginLayer.rssBytes > 0 ? pluginLayer.rssBytes : null;
    const fdSnap = procTree?.fd?.supported ? procTree.fd : null;
    const fdTone = evaluateFdHealth(fdSnap);
    const jsHeapBytes = latestBackend?.heapUsage?.usedBytes ?? localHeap?.usedBytes ?? null;
    const embedderBytes = latestBackend?.heapUsage?.embedderBytes ?? null;
    const busyPct = latestBackend?.metricsDelta?.mainThreadBusyPct ?? null;

    const health = evaluatePerfHealth({
      events,
      nowMs: Date.now(),
      domNodes,
      visibleDomNodes: latestVisibleDomNodes,
      listeners,
      totalRssBytes,
      jsHeapUsedBytes: jsHeapBytes,
      pluginRssBytes,
      fd: fdSnap,
      busyPct,
      strings,
    });

    const healthEl = getEl('health-pill');
    if (healthEl) {
      healthEl.className = `agt-perf-health agt-perf-tone-${health.tone}`;
      healthEl.textContent = strings.statusLabels[health.statusKey];
    }

    const uptimeEl = getEl('uptime-text');
    if (uptimeEl) {
      uptimeEl.textContent = formatPerfUptime(Date.now() - mountedWallMs, locale);
    }

    let hostCount = 0;
    let extCount = 0;
    let layoutCount = 0;
    let severeCount = 0;
    let peakBlocking = 0;
    let peakReflow = 0;
    for (const e of events) {
      if (e.attribution === 'host') hostCount += 1;
      else if (e.attribution === 'extension') extCount += 1;
      else if (e.attribution === 'layout') layoutCount += 1;
      if (e.severe) severeCount += 1;
      if (e.blockingMs > peakBlocking) peakBlocking = e.blockingMs;
      if (e.forcedLayoutMs > peakReflow) peakReflow = e.forcedLayoutMs;
    }

    const kpiBand = getEl('kpi-band');
    if (kpiBand) {
      const jankState = severeCount >= 3 ? 'err' : events.length >= 10 || severeCount > 0 ? 'warn' : '';
      const jankTone =
        jankState === 'err' ? 'agt-perf-val-err' : jankState === 'warn' ? 'agt-perf-val-warn' : '';
      const peakState =
        peakBlocking >= 500 ? 'err' : peakBlocking >= PERF_SEVERE_BLOCKING_MS ? 'warn' : '';
      const peakTone =
        peakState === 'err' ? 'agt-perf-val-err' : peakState === 'warn' ? 'agt-perf-val-warn' : '';
      const memMain = totalRssBytes !== null ? formatPerfBytes(totalRssBytes) : formatPerfBytes(jsHeapBytes);
      const hasLayerSummary = totalRssBytes !== null && layers.some((l) => l.count > 0);
      const enginePct =
        totalRssBytes && engineLayer ? Math.round((engineLayer.rssBytes / totalRssBytes) * 100) : 0;
      const rendererPct =
        totalRssBytes && rendererLayer
          ? Math.round((rendererLayer.rssBytes / totalRssBytes) * 100)
          : 0;
      const memSub = hasLayerSummary
        ? strings.kpiMemoryLayersSub(
            enginePct,
            rendererPct,
            pluginRssBytes !== null ? formatPerfBytes(pluginRssBytes) : '—'
          )
        : totalRssBytes !== null
          ? strings.kpiMemorySub(formatPerfBytes(jsHeapBytes), formatPerfBytes(embedderBytes))
          : strings.kpiMemoryJsOnlySub(
              formatPerfBytes(latestBackend?.heapUsage?.totalBytes ?? localHeap?.totalBytes ?? null)
            );
      const memTitle =
        totalRssBytes !== null
          ? `${memSub} · ${strings.kpiMemorySub(formatPerfBytes(jsHeapBytes), formatPerfBytes(embedderBytes))}`
          : memSub;
      const domLabel = fdSnap ? strings.kpiDomFd : strings.kpiDom;
      const domMain =
        domNodes !== null ? formatPerfCount(domNodes) : formatPerfCount(latestVisibleDomNodes);
      const domSub =
        domNodes !== null
          ? fdSnap
            ? strings.kpiDomFdSub(
                formatPerfCount(latestVisibleDomNodes),
                formatPerfCount(listeners),
                formatPerfCount(fdSnap.maxProcFd)
              )
            : strings.kpiDomSub(formatPerfCount(latestVisibleDomNodes), formatPerfCount(listeners))
          : strings.kpiDomLocalSub;
      const fdPill = fdSnap
        ? `<span class="agt-perf-pill ${
            fdTone === 'err'
              ? 'agt-perf-pill-err'
              : fdTone === 'warn'
                ? 'agt-perf-pill-warn'
                : 'agt-perf-pill-ok'
          }">FD ${escapeHtml(formatPerfCount(fdSnap.total))}</span>`
        : '';
      const domState =
        fdTone === 'err'
          ? 'err'
          : fdTone === 'warn' || (domNodes !== null && domNodes >= 25_000)
            ? 'warn'
            : '';
      const domTone =
        domState === 'err' ? 'agt-perf-val-err' : domState === 'warn' ? 'agt-perf-val-warn' : '';

      const severePill =
        severeCount > 0
          ? `<span class="agt-perf-pill ${severeCount >= 3 ? 'agt-perf-pill-err' : 'agt-perf-pill-warn'}">${escapeHtml(
              `${strings.filterLabels.severe} ${severeCount}`
            )}</span>`
          : '';
      const cpuPill =
        latestBackend?.processTree?.supported && Number.isFinite(latestBackend.processTree.totalCpuPct)
          ? `<span class="agt-perf-pill agt-perf-pill-neutral">CPU ${latestBackend.processTree.totalCpuPct.toFixed(1)}%</span>`
          : '';
      const jankSub = strings.kpiJankSub(hostCount, extCount, layoutCount);

      kpiBand.innerHTML =
        `<div class="agt-perf-kpi">` +
        `<div class="agt-perf-kpi-top">` +
        `<span class="agt-perf-kpi-lbl-wrap"><span class="agt-perf-kpi-icon"${jankState ? ` data-state="${jankState}"` : ''}>${ICON_KPI_JANK_SVG}</span><span class="agt-perf-kpi-lbl">${escapeHtml(strings.kpiJank)}</span></span>` +
        severePill +
        `</div>` +
        `<div class="agt-perf-kpi-val ${jankTone}">${events.length}</div>` +
        `<div class="agt-perf-kpi-sub" title="${escapeHtml(jankSub)}">${escapeHtml(jankSub)}</div>` +
        `</div>` +
        `<div class="agt-perf-kpi">` +
        `<div class="agt-perf-kpi-top">` +
        `<span class="agt-perf-kpi-lbl-wrap"><span class="agt-perf-kpi-icon"${peakState ? ` data-state="${peakState}"` : ''}>${ICON_KPI_BLOCK_SVG}</span><span class="agt-perf-kpi-lbl">${escapeHtml(strings.kpiPeakBlocking)}</span></span>` +
        `</div>` +
        `<div class="agt-perf-kpi-val ${peakTone}">${peakBlocking > 0 ? escapeHtml(formatPerfMs(peakBlocking)) : '0 ms'}</div>` +
        `<div class="agt-perf-kpi-sub">${escapeHtml(strings.kpiPeakBlockingSub(peakReflow, severeCount))}</div>` +
        `</div>` +
        `<div class="agt-perf-kpi">` +
        `<div class="agt-perf-kpi-top">` +
        `<span class="agt-perf-kpi-lbl-wrap"><span class="agt-perf-kpi-icon">${ICON_KPI_MEM_SVG}</span><span class="agt-perf-kpi-lbl">${escapeHtml(strings.kpiMemory)}</span></span>` +
        cpuPill +
        `</div>` +
        `<div class="agt-perf-kpi-val">${escapeHtml(memMain)}</div>` +
        `<div class="agt-perf-kpi-sub" title="${escapeHtml(memTitle)}">${escapeHtml(memSub)}</div>` +
        `</div>` +
        `<div class="agt-perf-kpi">` +
        `<div class="agt-perf-kpi-top">` +
        `<span class="agt-perf-kpi-lbl-wrap"><span class="agt-perf-kpi-icon"${domState ? ` data-state="${domState}"` : ''}>${ICON_KPI_DOM_SVG}</span><span class="agt-perf-kpi-lbl">${escapeHtml(domLabel)}</span></span>` +
        fdPill +
        `</div>` +
        `<div class="agt-perf-kpi-val ${domTone}">${escapeHtml(domMain)}</div>` +
        `<div class="agt-perf-kpi-sub" title="${escapeHtml(domSub)}">${escapeHtml(domSub)}</div>` +
        `</div>`;
    }

    const hintEl = getEl('hint-banner');
    if (hintEl) {
      const highHeapForAutoGc =
        jsHeapBytes !== null && jsHeapBytes >= PERF_AUTO_GC_HEAP_THRESHOLD_BYTES;
      const suggestAutoGc = !perfOpts.idleAutoGc && highHeapForAutoGc;

      if (health.hints.length > 0) {
        const hintText = health.hints[0];
        hintEl.hidden = false;
        const ctaHtml = suggestAutoGc
          ? `<button type="button" class="agt-perf-hint-cta" data-perf-action="enable-idle-gc">${escapeHtml(strings.hintEnableAutoGcCta)}</button>`
          : '';
        hintEl.innerHTML =
          `<span class="agt-perf-chip-warn">${escapeHtml(strings.hintBannerTag)}</span>` +
          `<span class="agt-perf-hint-text" title="${escapeHtml(hintText)}">${escapeHtml(hintText)}</span>` +
          ctaHtml;
      } else if (lastRpcError || !isDaemonRpcAvailable()) {
        hintEl.hidden = false;
        hintEl.innerHTML =
          `<span class="agt-perf-chip-muted">${escapeHtml(strings.hintBannerTag)}</span>` +
          `<span class="agt-perf-hint-text">${escapeHtml(strings.rpcOfflineHint)}</span>`;
      } else {
        hintEl.hidden = true;
      }
    }
  };

  const buildDefaultTrendSummary = (): string => {
    const last = samples[samples.length - 1];
    if (!last) return strings.trendWaiting;
    if (trendMode === 'fd') {
      const fdPoints = samples.filter((s) => s.fdTotal !== null);
      if (fdPoints.length === 0) return strings.fdUnavailable;
      let peak = 0;
      for (const s of fdPoints) {
        if ((s.fdTotal ?? 0) > peak) peak = s.fdTotal ?? 0;
      }
      return strings.trendFdSummary(
        formatPerfCount(fdPoints[fdPoints.length - 1]?.fdTotal ?? null),
        formatPerfCount(peak)
      );
    }
    if (trendMode === 'memory') {
      if (last.engineRssMb !== null) {
        return strings.trendMemoryEngineSummary(
          last.totalRssMb !== null ? `${last.totalRssMb} MB` : '—',
          `${last.engineRssMb} MB`
        );
      }
      return strings.trendMemorySummary(
        last.totalRssMb !== null ? `${last.totalRssMb} MB` : '—',
        last.jsHeapMb !== null ? `${last.jsHeapMb} MB` : '—'
      );
    }
    return strings.trendCpuSummary(
      last.busyPct !== null ? `${last.busyPct.toFixed(1)}%` : '—',
      last.recalcPerSec !== null ? `${last.recalcPerSec.toFixed(1)}` : '—'
    );
  };

  const renderTrendAndProcesses = (): void => {
    const trendSummary = getEl('trend-summary');
    const trendWrap = getEl('trend-wrap');
    if (trendSummary) {
      const def = buildDefaultTrendSummary();
      trendSummary.textContent = def;
      trendSummary.setAttribute('data-default', def);
    }
    if (trendWrap) {
      trendWrap.innerHTML = buildTrendSvg(samples, trendMode, strings);
    }

    const modeBtns = paneEl?.querySelectorAll<HTMLButtonElement>('[data-perf-trend]');
    modeBtns?.forEach((b) => {
      const active = b.getAttribute('data-perf-trend') === trendMode;
      b.setAttribute('data-active', String(active));
      b.setAttribute('aria-selected', String(active));
    });

    const procTitle = getEl('proc-title');
    const procMeta = getEl('proc-meta');
    const procTotal = getEl('proc-total');
    const procList = getEl('proc-list');
    if (!procList) return;

    const procTree = latestBackend?.processTree;
    const heap = latestBackend?.heapUsage;
    const localHeap = readLocalJsHeap();
    const layers: PerfProcessLayerSummary[] = procTree?.layers ?? [];
    const hasLayers = Boolean(procTree && procTree.supported && layers.some((l) => l.count > 0));

    if (procTree && procTree.supported && hasLayers) {
      if (procTitle) procTitle.textContent = strings.processTitle;
      if (procMeta) procMeta.textContent = strings.processMeta(procTree.processCount, procTree.totalCpuPct);
      if (procTotal) procTotal.textContent = formatPerfBytes(procTree.totalRssBytes);

      const totalRss = Math.max(1, procTree.totalRssBytes);
      const stackSegs = layers
        .filter((l) => l.rssBytes > 0)
        .map((l) => {
          const pct = Math.max(1.8, (l.rssBytes / totalRss) * 100);
          const color =
            l.layer === 'plugin' && l.rssBytes >= PERF_PLUGIN_HIGH_RSS_BYTES
              ? 'var(--agt-perf-warn)'
              : LAYER_COLOR_MAP[l.layer];
          const tip = `${strings.layerLabels[l.layer]} ${formatPerfBytes(l.rssBytes)} (${Math.round(
            (l.rssBytes / totalRss) * 100
          )}%)`;
          return `<span class="agt-perf-stack-seg" style="width:${pct.toFixed(1)}%;background:${color}" title="${escapeHtml(tip)}"></span>`;
        })
        .join('');

      const layerRows = layers
        .filter((l) => l.count > 0 || l.layer === 'plugin')
        .map((l) => {
          const pctNum = procTree.totalRssBytes > 0 ? Math.round((l.rssBytes / totalRss) * 1000) / 10 : 0;
          const isPluginHigh = l.layer === 'plugin' && l.rssBytes >= PERF_PLUGIN_HIGH_RSS_BYTES;
          const color = isPluginHigh ? 'var(--agt-perf-warn)' : LAYER_COLOR_MAP[l.layer];
          const isExpanded = expandedLayerId === l.layer && l.items.length > 0;
          const canExpand = l.items.length > 0;
          const countTag = l.count > 0 ? `×${l.count}` : '';

          const badgeHtml =
            l.layer === 'plugin' && l.count > 0
              ? `<span class="agt-perf-layer-badge ${
                  isPluginHigh ? 'agt-perf-pill-warn' : 'agt-perf-pill-ok'
                }">${escapeHtml(isPluginHigh ? strings.pluginBadgeHigh : strings.pluginBadgeOk)}</span>`
              : '';

          let subLeft = strings.layerSubs[l.layer];
          if (l.layer === 'renderer') {
            const jsUsed = heap?.usedBytes ?? localHeap?.usedBytes ?? null;
            const blinkUsed = heap?.embedderBytes ?? null;
            if (jsUsed !== null) {
              subLeft = strings.kpiMemorySub(formatPerfBytes(jsUsed), formatPerfBytes(blinkUsed));
            }
          }
          const subRightParts = [`CPU ${l.cpuPct.toFixed(1)}%`];
          if (l.fdCount !== null) {
            subRightParts.push(`FD ${formatPerfCount(l.fdCount)}`);
          }

          const childrenHtml = isExpanded
            ? `<div class="agt-perf-layer-children">` +
              l.items
                .map((item) => {
                  const pidStr = item.pid !== null ? `PID ${item.pid}` : '';
                  const fdStr = item.fdCount !== null ? `FD ${formatPerfCount(item.fdCount)}` : '';
                  const metaParts = [pidStr, `CPU ${item.cpuPct.toFixed(1)}%`, fdStr].filter(Boolean);
                  return (
                    `<div class="agt-perf-layer-child">` +
                    `<span class="agt-perf-layer-child-name" title="${escapeHtml(item.label)}">${escapeHtml(item.label)}</span>` +
                    `<span class="agt-perf-layer-child-meta">${escapeHtml(metaParts.join(' · '))}</span>` +
                    `<strong class="agt-perf-layer-child-rss">${escapeHtml(formatPerfBytes(item.rssBytes))}</strong>` +
                    `</div>`
                  );
                })
                .join('') +
              `</div>`
            : '';

          return (
            `<div class="agt-perf-layer-row" data-perf-layer="${l.layer}" data-expanded="${String(
              isExpanded
            )}" data-expandable="${String(canExpand)}" role="button" tabindex="0" aria-expanded="${String(
              isExpanded
            )}">` +
            `<div class="agt-perf-layer-top">` +
            `<span class="agt-perf-proc-name"><span class="agt-perf-dot" style="background:${color}"></span><span class="agt-perf-layer-title">${escapeHtml(
              strings.layerLabels[l.layer]
            )}</span>${countTag ? `<span class="agt-perf-proc-cnt">${escapeHtml(countTag)}</span>` : ''}${badgeHtml}</span>` +
            `<span class="agt-perf-proc-vals"><strong>${escapeHtml(
              l.count > 0 ? formatPerfBytes(l.rssBytes) : '—'
            )}</strong> · ${pctNum.toFixed(pctNum < 10 && pctNum > 0 ? 1 : 0)}%${
              canExpand ? `<span class="agt-perf-layer-chev" aria-hidden="true">${isExpanded ? '▾' : '▸'}</span>` : ''
            }</span>` +
            `</div>` +
            `<div class="agt-perf-layer-sub">` +
            `<span class="agt-perf-layer-sub-left" title="${escapeHtml(subLeft)}">${escapeHtml(subLeft)}</span>` +
            `<span class="agt-perf-layer-sub-right">${escapeHtml(subRightParts.join(' · '))}</span>` +
            `</div>` +
            childrenHtml +
            `</div>`
          );
        })
        .join('');

      const fdSnap = procTree.fd?.supported ? procTree.fd : null;
      let fdHtml = '';
      if (fdSnap) {
        const fdTone = evaluateFdHealth(fdSnap);
        const fdPillCls =
          fdTone === 'err'
            ? 'agt-perf-pill-err'
            : fdTone === 'warn'
              ? 'agt-perf-pill-warn'
              : 'agt-perf-pill-ok';
        const fdBarColor =
          fdTone === 'err'
            ? 'var(--agt-perf-err)'
            : fdTone === 'warn'
              ? 'var(--agt-perf-warn)'
              : 'var(--agt-perf-ok)';
        const barPct =
          fdSnap.limit && fdSnap.limit > 0 && fdSnap.limit <= 200_000
            ? Math.max(3, Math.min(100, Math.round((fdSnap.maxProcFd / fdSnap.limit) * 1000) / 10))
            : Math.max(3, Math.min(100, Math.round((fdSnap.total / PERF_FD_ERR_TOTAL) * 1000) / 10));
        const partsStr = strings.fdPartsSummary(
          formatPerfCount(fdSnap.files),
          formatPerfCount(fdSnap.sockets),
          formatPerfCount(fdSnap.other)
        );
        const limitStr = fdSnap.limit ? strings.fdLimitMeta(formatPerfCount(fdSnap.limit)) : '';

        fdHtml =
          `<div class="agt-perf-fd-box">` +
          `<div class="agt-perf-fd-head">` +
          `<span class="agt-perf-fd-title-wrap"><span class="agt-perf-fd-title">${escapeHtml(
            strings.fdTitle
          )}</span><span class="agt-perf-pill ${fdPillCls}">${escapeHtml(
            strings.fdStatusLabels[fdTone]
          )}</span></span>` +
          `<span class="agt-perf-fd-val">${escapeHtml(
            strings.fdTotalMeta(formatPerfCount(fdSnap.total), formatPerfCount(fdSnap.maxProcFd))
          )}</span>` +
          `</div>` +
          `<div class="agt-perf-bar-track"><div class="agt-perf-bar-fill" style="width:${barPct}%;background:${fdBarColor}"></div></div>` +
          `<div class="agt-perf-fd-sub">` +
          `<span class="agt-perf-fd-parts" title="${escapeHtml(partsStr)}">${escapeHtml(partsStr)}</span>` +
          (limitStr ? `<span class="agt-perf-fd-limit">${escapeHtml(limitStr)}</span>` : '') +
          `</div>` +
          `</div>`;
      }

      procList.innerHTML =
        `<div class="agt-perf-stack-proc" aria-hidden="true">${stackSegs}</div>` +
        `<div class="agt-perf-layers-wrap">${layerRows}</div>` +
        fdHtml;
      return;
    }

    // Fallback: Renderer heap breakdown when OS process tree is unavailable
    if (procTitle) procTitle.textContent = strings.processFallbackTitle;
    if (procMeta) procMeta.textContent = strings.processFallbackMeta;
    if (procTotal) procTotal.textContent = '';

    const parts: Array<{ label: string; bytes: number; color: string }> = [];
    if (heap) {
      const reserve = Math.max(0, heap.totalBytes - heap.usedBytes);
      parts.push(
        { label: strings.heapPartLabels.v8Used, bytes: heap.usedBytes, color: 'var(--agt-perf-c0)' },
        { label: strings.heapPartLabels.embedder, bytes: heap.embedderBytes, color: 'var(--agt-perf-c1)' },
        { label: strings.heapPartLabels.backing, bytes: heap.backingBytes, color: 'var(--agt-perf-c2)' },
        { label: strings.heapPartLabels.v8Reserve, bytes: reserve, color: 'var(--agt-perf-c5)' }
      );
    } else if (localHeap) {
      const reserve = Math.max(0, localHeap.totalBytes - localHeap.usedBytes);
      parts.push(
        { label: strings.heapPartLabels.v8Used, bytes: localHeap.usedBytes, color: 'var(--agt-perf-c0)' },
        { label: strings.heapPartLabels.v8Reserve, bytes: reserve, color: 'var(--agt-perf-c5)' }
      );
    }

    const validParts = parts.filter((p) => p.bytes > 0);
    if (validParts.length === 0) {
      procList.innerHTML = `<div class="agt-perf-proc-empty">${escapeHtml(strings.processEmpty)}</div>`;
      return;
    }

    const total = Math.max(1, validParts.reduce((acc, p) => acc + p.bytes, 0));
    procList.innerHTML = validParts
      .map((p) => {
        const share = Math.max(2, Math.round((p.bytes / total) * 100));
        return (
          `<div class="agt-perf-proc-row">` +
          `<div class="agt-perf-proc-top">` +
          `<span class="agt-perf-proc-name"><span class="agt-perf-dot" style="background:${p.color}"></span>${escapeHtml(p.label)}</span>` +
          `<span class="agt-perf-proc-vals"><strong>${escapeHtml(formatPerfBytes(p.bytes))}</strong> · ${share}%</span>` +
          `</div>` +
          `<div class="agt-perf-bar-track"><div class="agt-perf-bar-fill" style="width:${share}%;background:${p.color}"></div></div>` +
          `</div>`
        );
      })
      .join('');
  };

  const renderFilterCounts = (): void => {
    const filterBtns = paneEl?.querySelectorAll<HTMLButtonElement>('[data-perf-filter]');
    filterBtns?.forEach((btn) => {
      const f = btn.getAttribute('data-perf-filter') as PerfEventFilter;
      btn.setAttribute('data-active', String(f === activeFilter));
    });
    const filtered = filterPerfEvents(events, activeFilter);
    const countEl = getEl('events-count');
    if (countEl) {
      countEl.textContent = strings.eventsCount(filtered.length, events.length);
    }
  };

  const renderFrozenHint = (): void => {
    const el = getEl('frozen-hint');
    if (!el) return;
    el.hidden = !pendingTableRefresh;
  };

  const attrBadgeClass = (attr: PerfAttribution): string => {
    if (attr === 'extension') return 'agt-perf-chip-warn';
    if (attr === 'layout') return 'agt-perf-chip-accent';
    if (attr === 'host') return 'agt-perf-chip-neutral';
    return 'agt-perf-chip-muted';
  };

  const renderEventsTable = (): void => {
    pendingTableRefresh = false;
    renderFrozenHint();
    renderFilterCounts();

    const tbody = getEl('tbody');
    const stateEl = getEl('table-state');
    if (!tbody || !stateEl) return;

    const filtered = filterPerfEvents(events, activeFilter);
    if (filtered.length === 0) {
      tbody.innerHTML = '';
      stateEl.hidden = false;
      stateEl.textContent = events.length === 0 ? strings.emptySmooth : strings.emptyFiltered;
      return;
    }

    stateEl.hidden = true;
    tbody.innerHTML = filtered
      .map((ev) => {
        const selected = ev.id === selectedEventId;
        const blockCls =
          ev.blockingMs >= 500
            ? 'agt-perf-val-err'
            : ev.blockingMs >= PERF_SEVERE_BLOCKING_MS
              ? 'agt-perf-val-warn'
              : '';
        return (
          `<tr class="agt-perf-tr" data-perf-event-id="${ev.id}" data-severe="${String(ev.severe)}" data-selected="${String(selected)}">` +
          `<td class="agt-perf-td-muted">${escapeHtml(formatPerfClock(ev.timestampMs))}</td>` +
          `<td><span class="${attrBadgeClass(ev.attribution)}">${escapeHtml(strings.attrLabels[ev.attribution])}</span></td>` +
          `<td class="agt-perf-td-secondary">${escapeHtml(strings.kindLabels[ev.kind])}</td>` +
          `<td class="agt-perf-num agt-perf-strong">${escapeHtml(formatPerfMs(ev.durationMs))}</td>` +
          `<td class="agt-perf-num ${blockCls}">${escapeHtml(formatPerfMs(ev.blockingMs))}</td>` +
          `<td class="agt-perf-num agt-perf-td-secondary">${ev.forcedLayoutMs > 0 ? escapeHtml(formatPerfMs(ev.forcedLayoutMs)) : '—'}</td>` +
          `<td class="agt-perf-td-trigger" title="${escapeHtml(ev.triggerLabel)}">${escapeHtml(ev.triggerLabel)}</td>` +
          `</tr>`
        );
      })
      .join('');
  };

  const openDrawer = (ev: PerfJankEvent): void => {
    notifyOverlayOpen('perf-drawer');
    selectedEventId = ev.id;
    renderEventsTable();

    const mask = getEl('drawer-mask');
    const drawer = getEl('drawer');
    const titleEl = getEl('drawer-title');
    const subEl = getEl('drawer-sub');
    const bodyEl = getEl('drawer-body');
    if (!mask || !drawer || !titleEl || !subEl || !bodyEl) return;

    titleEl.textContent = `${strings.kindLabels[ev.kind]} · ${formatPerfMs(ev.durationMs)}`;
    subEl.textContent = `${formatPerfClock(ev.timestampMs)} · ${strings.attrLabels[ev.attribution]}`;

    const total = Math.max(1, ev.durationMs);
    const totalScriptMs = ev.scripts.reduce((acc, s) => acc + s.durationMs, 0);
    const reflowMs = Math.min(total, ev.forcedLayoutMs);
    const pureScriptMs = Math.max(0, Math.min(total - reflowMs, totalScriptMs - reflowMs));
    const renderMs = Math.max(0, Math.min(total - reflowMs - pureScriptMs, ev.renderMs));
    const otherMs = Math.max(0, total - reflowMs - pureScriptMs - renderMs);

    const pct = (v: number) => `${Math.max(0, Math.round((v / total) * 1000) / 10)}%`;

    const scriptsHtml =
      ev.scripts.length === 0
        ? `<div class="agt-perf-drawer-empty">${escapeHtml(strings.drawerNoScripts)}</div>`
        : `<div class="agt-perf-script-list">` +
          ev.scripts
            .map((s) => {
              const name = s.invoker || s.invokerType || 'script';
              const metaParts = [s.invokerType, s.sourceLabel, s.fnName ? `fn:${s.fnName}` : ''].filter(Boolean);
              const forcedStr = s.forcedLayoutMs > 0 ? ` · ${strings.colReflow} ${s.forcedLayoutMs}ms` : '';
              return (
                `<div class="agt-perf-script-item">` +
                `<div class="agt-perf-script-top">` +
                `<span class="agt-perf-script-name" title="${escapeHtml(name)}">${escapeHtml(name)}</span>` +
                `<span class="${attrBadgeClass(s.source)}">${escapeHtml(strings.attrLabels[s.source])}</span>` +
                `</div>` +
                `<div class="agt-perf-script-meta">` +
                `<span title="${escapeHtml(metaParts.join(' · '))}">${escapeHtml(metaParts.join(' · ') || '—')}</span>` +
                `<strong>${escapeHtml(formatPerfMs(s.durationMs))}${escapeHtml(forcedStr)}</strong>` +
                `</div>` +
                `</div>`
              );
            })
            .join('') +
          `</div>`;

    bodyEl.innerHTML =
      `<div class="agt-perf-drawer-grid">` +
      `<div class="agt-perf-drawer-cell"><span>${escapeHtml(strings.drawerMetrics.duration)}</span><strong>${escapeHtml(formatPerfMs(ev.durationMs))}</strong></div>` +
      `<div class="agt-perf-drawer-cell"><span>${escapeHtml(strings.drawerMetrics.blocking)}</span><strong class="${ev.severe ? 'agt-perf-val-warn' : ''}">${escapeHtml(formatPerfMs(ev.blockingMs))}</strong></div>` +
      `<div class="agt-perf-drawer-cell"><span>${escapeHtml(strings.drawerMetrics.forcedLayout)}</span><strong>${escapeHtml(formatPerfMs(ev.forcedLayoutMs))}</strong></div>` +
      `<div class="agt-perf-drawer-cell"><span>${escapeHtml(strings.drawerMetrics.render)}</span><strong>${escapeHtml(formatPerfMs(ev.renderMs))}</strong></div>` +
      `<div class="agt-perf-drawer-cell"><span>${escapeHtml(strings.drawerMetrics.inputDelay)}</span><strong>${ev.inputDelayMs > 0 ? escapeHtml(formatPerfMs(ev.inputDelayMs)) : '—'}</strong></div>` +
      `<div class="agt-perf-drawer-cell"><span>${escapeHtml(strings.drawerMetrics.attribution)}</span><strong>${escapeHtml(strings.attrLabels[ev.attribution])}</strong></div>` +
      `</div>` +
      `<div class="agt-perf-drawer-sec">` +
      `<div class="agt-perf-drawer-sec-title">${escapeHtml(strings.drawerBreakdownTitle)}</div>` +
      `<div class="agt-perf-stack-bar">` +
      (pureScriptMs > 0 ? `<span style="width:${pct(pureScriptMs)};background:var(--agt-perf-c0)"></span>` : '') +
      (reflowMs > 0 ? `<span style="width:${pct(reflowMs)};background:var(--agt-perf-c3)"></span>` : '') +
      (renderMs > 0 ? `<span style="width:${pct(renderMs)};background:var(--agt-perf-c2)"></span>` : '') +
      (otherMs > 0 ? `<span style="width:${pct(otherMs)};background:var(--agt-perf-c5)"></span>` : '') +
      `</div>` +
      `<div class="agt-perf-stack-legend">` +
      `<span><i style="background:var(--agt-perf-c0)"></i>${escapeHtml(strings.drawerScriptPart)} ${escapeHtml(formatPerfMs(pureScriptMs))}</span>` +
      `<span><i style="background:var(--agt-perf-c3)"></i>${escapeHtml(strings.drawerReflowPart)} ${escapeHtml(formatPerfMs(reflowMs))}</span>` +
      `<span><i style="background:var(--agt-perf-c2)"></i>${escapeHtml(strings.drawerRenderPart)} ${escapeHtml(formatPerfMs(renderMs))}</span>` +
      `<span><i style="background:var(--agt-perf-c5)"></i>${escapeHtml(strings.drawerOtherPart)} ${escapeHtml(formatPerfMs(otherMs))}</span>` +
      `</div>` +
      `</div>` +
      `<div class="agt-perf-drawer-sec">` +
      `<div class="agt-perf-drawer-sec-title">${escapeHtml(strings.drawerScriptsTitle)}</div>` +
      scriptsHtml +
      `</div>` +
      `<div class="agt-perf-drawer-sec">` +
      `<div class="agt-perf-drawer-sec-title">${escapeHtml(strings.drawerAdviceTitle)}</div>` +
      `<div class="agt-perf-drawer-advice">${escapeHtml(strings.drawerAdvice[ev.attribution])}</div>` +
      `</div>`;

    mask.hidden = false;
    drawer.setAttribute('data-open', 'true');
  };

  const closeDrawer = (): void => {
    const hadSelection = selectedEventId !== null;
    selectedEventId = null;
    const mask = getEl('drawer-mask');
    const drawer = getEl('drawer');
    if (mask) mask.hidden = true;
    drawer?.setAttribute('data-open', 'false');
    if (hadSelection && isOpen) {
      renderEventsTable();
    }
  };

  const renderAll = (): void => {
    if (!paneEl || !isOpen) return;
    renderStatusStrip();
    renderHeaderAndKpis();
    renderTrendAndProcesses();
    if (!isTableHovered && selectedEventId === null) {
      renderEventsTable();
    } else {
      renderFilterCounts();
      renderFrozenHint();
    }
  };

  const buildPaneShell = (): HTMLElement => {
    const pane = document.createElement('section');
    pane.id = PERF_PANE_ID;
    pane.className = 'agt-perf-pane';
    pane.setAttribute('data-agt-i18n-ignore', 'true');
    pane.setAttribute('role', 'region');
    pane.setAttribute('aria-label', strings.pageTitle);
    pane.hidden = true;

    const filterOrder: PerfEventFilter[] = ['all', 'severe', 'host', 'extension', 'reflow'];
    const filterHtml = filterOrder
      .map(
        (f) =>
          `<button type="button" class="agt-perf-filter-btn" data-perf-filter="${f}" data-active="${String(
            f === activeFilter
          )}">${escapeHtml(strings.filterLabels[f])}</button>`
      )
      .join('');

    pane.innerHTML =
      `<div class="agt-perf-shell">` +
      `<header class="agt-perf-head">` +
      `<div class="agt-perf-head-left">` +
      `<h1 class="agt-perf-title">${escapeHtml(strings.pageTitle)}</h1>` +
      `<span class="agt-perf-health agt-perf-tone-ok" data-perf-el="health-pill">${escapeHtml(strings.statusLabels.smooth)}</span>` +
      `<span class="agt-perf-subtitle" data-perf-el="uptime-text"></span>` +
      `</div>` +
      `<div class="agt-perf-head-right">` +
      `<span class="agt-perf-live-wrap"><span class="agt-perf-live-dot" data-perf-el="live-dot" data-state="live"></span><span data-perf-el="live-label">${escapeHtml(strings.samplingLive)}</span></span>` +
      `<button type="button" class="agt-perf-ghost-btn" data-perf-action="refresh" title="${escapeHtml(strings.refreshTitle)}" aria-label="${escapeHtml(strings.refreshTitle)}">${ICON_REFRESH_SVG}</button>` +
      `<button type="button" class="agt-perf-ghost-btn" data-perf-action="close" title="${escapeHtml(strings.closeTitle)}" aria-label="${escapeHtml(strings.closeTitle)}">${ICON_CLOSE_SVG}</button>` +
      `</div>` +
      `</header>` +
      `<div class="agt-perf-subbar">` +
      `<div class="agt-perf-subbar-left">` +
      `<button type="button" class="agt-perf-ctrl" data-perf-action="toggle-pause" data-perf-el="pause-btn">${escapeHtml(strings.btnPause)}</button>` +
      `<button type="button" class="agt-perf-ctrl" data-perf-action="clear">${escapeHtml(strings.btnClear)}</button>` +
      `</div>` +
      `<div class="agt-perf-subbar-right">` +
      `<button type="button" class="agt-perf-ctrl" data-perf-action="toggle-lite" data-perf-el="lite-btn" data-active="${String(
        liteModeEnabled
      )}" title="${escapeHtml(strings.btnLiteModeTitle)}">${escapeHtml(strings.btnLiteMode)}</button>` +
      `<button type="button" class="agt-perf-ctrl" data-perf-action="run-gc" data-perf-el="gc-btn">${escapeHtml(strings.btnGc)}</button>` +
      `<button type="button" class="agt-perf-ctrl" data-perf-action="safe-reload" data-perf-el="reload-btn">${escapeHtml(strings.btnReload)}</button>` +
      `<button type="button" class="agt-perf-ctrl agt-perf-ctrl-primary" data-perf-action="copy-report" data-perf-el="copy-btn">${escapeHtml(strings.btnCopyReport)}</button>` +
      `</div>` +
      `</div>` +
      `<div class="agt-perf-kpi-band" data-perf-el="kpi-band"></div>` +
      `<div class="agt-perf-body">` +
      `<div class="agt-perf-mid-grid">` +
      `<div class="agt-perf-card agt-perf-mid-col">` +
      `<div class="agt-perf-sec-head">` +
      `<div class="agt-perf-sec-left">` +
      `<span class="agt-perf-sec-title">${escapeHtml(strings.trendTitle)}</span>` +
      `<span class="agt-perf-sec-meta" data-perf-el="trend-summary">${escapeHtml(strings.trendWaiting)}</span>` +
      `</div>` +
      `<div class="agt-perf-seg" role="tablist">` +
      `<button type="button" role="tab" class="agt-perf-seg-btn" data-perf-trend="memory" data-active="true" aria-selected="true">${escapeHtml(strings.trendMemoryTab)}</button>` +
      `<button type="button" role="tab" class="agt-perf-seg-btn" data-perf-trend="cpu" data-active="false" aria-selected="false">${escapeHtml(strings.trendCpuTab)}</button>` +
      `<button type="button" role="tab" class="agt-perf-seg-btn" data-perf-trend="fd" data-active="false" aria-selected="false">${escapeHtml(strings.trendFdTab)}</button>` +
      `</div>` +
      `</div>` +
      `<div class="agt-perf-trend-wrap" data-perf-el="trend-wrap"></div>` +
      `<div class="agt-perf-hint-banner" data-perf-el="hint-banner" hidden></div>` +
      `</div>` +
      `<div class="agt-perf-card agt-perf-mid-col">` +
      `<div class="agt-perf-sec-head">` +
      `<div class="agt-perf-sec-left">` +
      `<span class="agt-perf-sec-title" data-perf-el="proc-title">${escapeHtml(strings.processTitle)}</span>` +
      `<span class="agt-perf-sec-meta" data-perf-el="proc-meta"></span>` +
      `</div>` +
      `<span class="agt-perf-proc-total" data-perf-el="proc-total"></span>` +
      `</div>` +
      `<div class="agt-perf-proc-list" data-perf-el="proc-list"></div>` +
      `</div>` +
      `</div>` +
      `<div class="agt-perf-card agt-perf-events-card">` +
      `<div class="agt-perf-events-head">` +
      `<div class="agt-perf-filter-group">${filterHtml}</div>` +
      `<div class="agt-perf-events-meta">` +
      `<span class="agt-perf-frozen-hint" data-perf-el="frozen-hint" hidden>${escapeHtml(strings.eventsFrozenHint)}</span>` +
      `<span data-perf-el="events-count"></span>` +
      `</div>` +
      `</div>` +
      `<div class="agt-perf-table-wrap" data-perf-el="table-wrap">` +
      `<table class="agt-perf-table">` +
      `<colgroup>` +
      `<col class="agt-pcol-time" />` +
      `<col class="agt-pcol-src" />` +
      `<col class="agt-pcol-kind" />` +
      `<col class="agt-pcol-num" />` +
      `<col class="agt-pcol-num" />` +
      `<col class="agt-pcol-num" />` +
      `<col class="agt-pcol-trigger" />` +
      `</colgroup>` +
      `<thead><tr>` +
      `<th>${escapeHtml(strings.colTime)}</th>` +
      `<th>${escapeHtml(strings.colSource)}</th>` +
      `<th>${escapeHtml(strings.colKind)}</th>` +
      `<th class="agt-perf-num">${escapeHtml(strings.colDuration)}</th>` +
      `<th class="agt-perf-num">${escapeHtml(strings.colBlocking)}</th>` +
      `<th class="agt-perf-num">${escapeHtml(strings.colReflow)}</th>` +
      `<th>${escapeHtml(strings.colTrigger)}</th>` +
      `</tr></thead>` +
      `<tbody data-perf-el="tbody"></tbody>` +
      `</table>` +
      `<div class="agt-perf-state" data-perf-el="table-state" hidden></div>` +
      `</div>` +
      `</div>` +
      `</div>` +
      `<div class="agt-perf-drawer-mask" data-perf-el="drawer-mask" data-perf-action="close-drawer" hidden></div>` +
      `<aside class="agt-perf-drawer" data-perf-el="drawer" data-open="false" aria-label="${escapeHtml(strings.drawerTitle)}">` +
      `<div class="agt-perf-drawer-head">` +
      `<div><div class="agt-perf-drawer-title" data-perf-el="drawer-title"></div><div class="agt-perf-drawer-sub" data-perf-el="drawer-sub"></div></div>` +
      `<button type="button" class="agt-perf-ghost-btn" data-perf-action="close-drawer" title="${escapeHtml(strings.drawerClose)}" aria-label="${escapeHtml(strings.drawerClose)}">${ICON_CLOSE_SVG}</button>` +
      `</div>` +
      `<div class="agt-perf-drawer-body" data-perf-el="drawer-body"></div>` +
      `</aside>` +
      `</div>`;

    pane.addEventListener('click', (ev) => {
      const target = ev.target instanceof Element ? ev.target : null;
      if (!target) return;

      const actionEl = target.closest<HTMLElement>('[data-perf-action]');
      if (actionEl) {
        const action = actionEl.getAttribute('data-perf-action');
        if (action === 'close') {
          closePerf();
        } else if (action === 'refresh') {
          void runSampleOnce(true);
        } else if (action === 'toggle-pause') {
          isPaused = !isPaused;
          if (isPaused) {
            stopBackendSampling();
          } else {
            startLivePolling();
          }
          renderStatusStrip();
          if (!isPaused && pendingTableRefresh && !isTableHovered && selectedEventId === null) {
            renderEventsTable();
          }
        } else if (action === 'clear') {
          events = [];
          samples = [];
          interactionIndex.clear();
          closeDrawer();
          renderAll();
        } else if (action === 'toggle-lite') {
          perfOpts = { ...perfOpts, reduceVisualEffects: !perfOpts.reduceVisualEffects };
          liteModeEnabled = perfOpts.reduceVisualEffects;
          applyPerfRootAttrs(perfOpts);
          emitLocalPerfReliefOptions(perfOpts);
          const liteBtn = getEl<HTMLButtonElement>('lite-btn');
          liteBtn?.setAttribute('data-active', String(liteModeEnabled));
          if (isDaemonRpcAvailable()) {
            void callDaemon('config.update', {
              perf: { reduceVisualEffects: liteModeEnabled },
            }).catch(() => {});
          }
        } else if (action === 'enable-idle-gc') {
          if (!perfOpts.idleAutoGc) {
            perfOpts = { ...perfOpts, idleAutoGc: true };
            emitLocalPerfReliefOptions(perfOpts);
            renderHeaderAndKpis();
            if (isDaemonRpcAvailable()) {
              void callDaemon('config.update', {
                perf: { idleAutoGc: true },
              }).catch(() => {});
            }
          }
        } else if (action === 'run-gc') {
          if (gcRunning) return;
          const gcBtn = getEl<HTMLButtonElement>('gc-btn');
          if (!isDaemonRpcAvailable()) {
            if (gcBtn) {
              gcBtn.textContent = strings.btnGcOffline;
              gcBtn.setAttribute('data-warn', 'true');
              if (gcResetTimer !== null) window.clearTimeout(gcResetTimer);
              gcResetTimer = window.setTimeout(() => {
                gcResetTimer = null;
                if (isStale()) return;
                gcBtn.textContent = strings.btnGc;
                gcBtn.removeAttribute('data-warn');
              }, 2200);
            }
            return;
          }
          gcRunning = true;
          if (gcBtn) {
            gcBtn.disabled = true;
            gcBtn.textContent = strings.btnGcRunning;
          }
          void callDaemon('perf.gc', undefined, 8_000)
            .then((res) => {
              if (isStale()) return;
              if (gcBtn) {
                gcBtn.disabled = false;
                if (res.ok && res.freedBytes !== null && res.freedBytes >= 1024 * 1024) {
                  gcBtn.textContent = strings.btnGcFreed(formatPerfBytes(res.freedBytes));
                  gcBtn.setAttribute('data-copied', 'true');
                } else if (res.ok) {
                  gcBtn.textContent = strings.btnGcDone;
                  gcBtn.setAttribute('data-copied', 'true');
                } else {
                  gcBtn.textContent = strings.btnGcOffline;
                  gcBtn.setAttribute('data-warn', 'true');
                }
                if (gcResetTimer !== null) window.clearTimeout(gcResetTimer);
                gcResetTimer = window.setTimeout(() => {
                  gcResetTimer = null;
                  if (isStale()) return;
                  gcBtn.textContent = strings.btnGc;
                  gcBtn.removeAttribute('data-copied');
                  gcBtn.removeAttribute('data-warn');
                }, 2400);
              }
              void runSampleOnce();
            })
            .catch(() => {
              if (isStale()) return;
              if (gcBtn) {
                gcBtn.disabled = false;
                gcBtn.textContent = strings.btnGcOffline;
                gcBtn.setAttribute('data-warn', 'true');
                if (gcResetTimer !== null) window.clearTimeout(gcResetTimer);
                gcResetTimer = window.setTimeout(() => {
                  gcResetTimer = null;
                  if (isStale()) return;
                  gcBtn.textContent = strings.btnGc;
                  gcBtn.removeAttribute('data-warn');
                }, 2200);
              }
            })
            .finally(() => {
              gcRunning = false;
            });
        } else if (action === 'safe-reload') {
          const reloadBtn = getEl<HTMLButtonElement>('reload-btn');
          const activeCount = countActiveHostSessions();
          if (activeCount > 0) {
            reloadArmed = false;
            if (reloadBtn) {
              reloadBtn.removeAttribute('data-armed');
              reloadBtn.setAttribute('data-warn', 'true');
              reloadBtn.textContent = strings.btnReloadBlocked(activeCount);
              if (reloadResetTimer !== null) window.clearTimeout(reloadResetTimer);
              reloadResetTimer = window.setTimeout(() => {
                reloadResetTimer = null;
                if (isStale()) return;
                reloadBtn.removeAttribute('data-warn');
                reloadBtn.textContent = strings.btnReload;
              }, 2600);
            }
            return;
          }
          if (!reloadArmed) {
            reloadArmed = true;
            if (reloadBtn) {
              reloadBtn.setAttribute('data-armed', 'true');
              reloadBtn.textContent = strings.btnReloadConfirm;
              if (reloadResetTimer !== null) window.clearTimeout(reloadResetTimer);
              reloadResetTimer = window.setTimeout(() => {
                reloadResetTimer = null;
                reloadArmed = false;
                if (isStale()) return;
                reloadBtn.removeAttribute('data-armed');
                reloadBtn.textContent = strings.btnReload;
              }, 3200);
            }
            return;
          }
          reloadArmed = false;
          if (reloadResetTimer !== null) {
            window.clearTimeout(reloadResetTimer);
            reloadResetTimer = null;
          }
          stopBackendSampling();
          window.location.reload();
        } else if (action === 'copy-report') {
          const text = buildSanitizedPerfReport({
            capturedAtIso: new Date().toISOString(),
            uptimeSec: (Date.now() - mountedWallMs) / 1000,
            visibleDomNodes: latestVisibleDomNodes,
            backend: latestBackend,
            events,
          });
          void copyTextWithFallback(text).then((copied) => {
            if (!copied || isStale()) return;
            const btn = getEl<HTMLButtonElement>('copy-btn');
            if (!btn) return;
            btn.textContent = strings.btnCopied;
            btn.setAttribute('data-copied', 'true');
            if (copyResetTimer !== null) window.clearTimeout(copyResetTimer);
            copyResetTimer = window.setTimeout(() => {
              copyResetTimer = null;
              if (isStale()) return;
              btn.textContent = strings.btnCopyReport;
              btn.removeAttribute('data-copied');
            }, 1600);
          });
        } else if (action === 'close-drawer') {
          closeDrawer();
        }
        return;
      }

      const trendBtn = target.closest<HTMLButtonElement>('[data-perf-trend]');
      if (trendBtn) {
        const nextMode = trendBtn.getAttribute('data-perf-trend') as PerfTrendMode;
        if (nextMode === 'memory' || nextMode === 'cpu' || nextMode === 'fd') {
          trendMode = nextMode;
          renderTrendAndProcesses();
        }
        return;
      }

      const layerRow = target.closest<HTMLElement>('[data-perf-layer]');
      if (layerRow && layerRow.getAttribute('data-expandable') === 'true') {
        const lid = layerRow.getAttribute('data-perf-layer') as PerfProcessLayerId;
        expandedLayerId = expandedLayerId === lid ? null : lid;
        renderTrendAndProcesses();
        return;
      }

      const filterBtn = target.closest<HTMLButtonElement>('[data-perf-filter]');
      if (filterBtn) {
        const nextFilter = filterBtn.getAttribute('data-perf-filter') as PerfEventFilter;
        activeFilter = nextFilter;
        renderEventsTable();
        return;
      }

      const rowEl = target.closest<HTMLElement>('[data-perf-event-id]');
      if (rowEl) {
        const id = Number(rowEl.getAttribute('data-perf-event-id'));
        const found = events.find((e) => e.id === id);
        if (found) openDrawer(found);
      }
    });

    pane.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Enter' && ev.key !== ' ') return;
      const target = ev.target instanceof Element ? ev.target : null;
      const layerRow = target?.closest<HTMLElement>('[data-perf-layer]');
      if (layerRow && layerRow.getAttribute('data-expandable') === 'true') {
        ev.preventDefault();
        const lid = layerRow.getAttribute('data-perf-layer') as PerfProcessLayerId;
        expandedLayerId = expandedLayerId === lid ? null : lid;
        renderTrendAndProcesses();
      }
    });

    const tableWrap = pane.querySelector<HTMLElement>('[data-perf-el="table-wrap"]');
    tableWrap?.addEventListener('mouseenter', () => {
      isTableHovered = true;
    });
    tableWrap?.addEventListener('mouseleave', () => {
      isTableHovered = false;
      if (pendingTableRefresh && isOpen && !isPaused && selectedEventId === null) {
        renderEventsTable();
      }
    });

    const trendWrap = pane.querySelector<HTMLElement>('[data-perf-el="trend-wrap"]');
    trendWrap?.addEventListener('mousemove', (ev) => {
      const target = ev.target instanceof Element ? ev.target : null;
      const hit = target?.closest<SVGElement>('.agt-perf-trend-hit');
      if (!hit) return;
      const px = hit.getAttribute('data-px');
      const py = hit.getAttribute('data-py');
      const tip = hit.getAttribute('data-tip');
      const guide = trendWrap.querySelector<SVGLineElement>('.agt-perf-trend-guide');
      const dot = trendWrap.querySelector<SVGCircleElement>('.agt-perf-trend-dot');
      const summaryEl = getEl('trend-summary');
      if (guide && px) {
        guide.setAttribute('x1', px);
        guide.setAttribute('x2', px);
        guide.style.opacity = '1';
      }
      if (dot && px && py) {
        dot.setAttribute('cx', px);
        dot.setAttribute('cy', py);
        dot.style.opacity = '1';
      }
      if (summaryEl && tip) {
        summaryEl.textContent = tip;
      }
    });
    trendWrap?.addEventListener('mouseleave', () => {
      const guide = trendWrap.querySelector<SVGLineElement>('.agt-perf-trend-guide');
      const dot = trendWrap.querySelector<SVGCircleElement>('.agt-perf-trend-dot');
      const summaryEl = getEl('trend-summary');
      if (guide) guide.style.opacity = '0';
      if (dot) dot.style.opacity = '0';
      if (summaryEl) {
        summaryEl.textContent = summaryEl.getAttribute('data-default') || buildDefaultTrendSummary();
      }
    });

    return pane;
  };

  const findSidebarNavContainer = (): HTMLElement | null =>
    document.querySelector<HTMLElement>(SIDEBAR_NAV_SELECTOR);

  const findMainBodyHost = (): HTMLElement | null =>
    document.querySelector<HTMLElement>(MAIN_BODY_SELECTOR);

  const syncNavGeometryFromSibling = (navContainer: HTMLElement, btn: HTMLButtonElement): void => {
    try {
      const sibling =
        navContainer.querySelector<HTMLElement>('[data-testid="automations-button"]') ??
        navContainer.querySelector<HTMLElement>('a[href*="/customizations"]') ??
        navContainer.querySelector<HTMLElement>('[data-testid="plugins-button"]');
      if (!sibling || sibling === btn) return;
      const cs = window.getComputedStyle(sibling);
      if (cs.padding) btn.style.setProperty('--agt-perf-nav-pad', cs.padding);
      if (cs.gap) btn.style.setProperty('--agt-perf-nav-gap', cs.gap);
      if (cs.borderRadius) btn.style.setProperty('--agt-perf-nav-radius', cs.borderRadius);
      if (cs.fontWeight) btn.style.setProperty('--agt-perf-nav-weight', cs.fontWeight);
    } catch {
      // Fall back to host-matched defaults.
    }
  };

  const placeNavButton = (navContainer: HTMLElement, btn: HTMLButtonElement): void => {
    const monitorBtn = navContainer.querySelector<HTMLElement>(`#${MONITOR_NAV_BTN_ID}`);
    if (monitorBtn && monitorBtn.parentElement === navContainer) {
      if (monitorBtn.nextSibling !== btn) {
        navContainer.insertBefore(btn, monitorBtn.nextSibling);
      }
      return;
    }
    if (btn.parentElement !== navContainer) {
      navContainer.appendChild(btn);
    }
  };

  const ensureNavButton = (): void => {
    if (isStale()) return;
    const navContainer = findSidebarNavContainer();
    if (!navContainer) return;

    const existing = navContainer.querySelector<HTMLButtonElement>(`#${PERF_NAV_BTN_ID}`);
    if (existing && existing === navBtn) {
      placeNavButton(navContainer, existing);
      syncNavGeometryFromSibling(navContainer, existing);
      updateNavVisualState();
      return;
    }

    const staleBtn = document.getElementById(PERF_NAV_BTN_ID);
    if (staleBtn && staleBtn !== navBtn) {
      staleBtn.remove();
    }

    const btn = document.createElement('button');
    btn.id = PERF_NAV_BTN_ID;
    btn.type = 'button';
    btn.className = 'agt-perf-nav-btn';
    btn.setAttribute('data-agt-i18n-ignore', 'true');
    btn.setAttribute('title', strings.navLabel);
    btn.setAttribute('aria-label', strings.navLabel);
    btn.setAttribute('data-active', String(isOpen));
    btn.innerHTML =
      `<span class="agt-perf-nav-icon">${ICON_PULSE_SVG}</span>` +
      `<span class="agt-perf-nav-label">${escapeHtml(strings.navLabel)}</span>`;
    btn.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      if (isOpen) {
        void runSampleOnce();
      } else {
        openPerf();
      }
    });

    placeNavButton(navContainer, btn);
    syncNavGeometryFromSibling(navContainer, btn);
    navBtn = btn;
    updateNavVisualState();
  };

  const openPerf = (): void => {
    if (isStale()) return;
    notifyOverlayOpen('full-pane');
    opts.onBeforeOpen?.();
    const bodyHost = findMainBodyHost();
    if (!bodyHost) return;

    if (!paneEl) {
      paneEl = buildPaneShell();
    }
    if (paneEl.parentElement !== bodyHost) {
      bodyHost.appendChild(paneEl);
    }

    if (activeBodyHost && activeBodyHost !== bodyHost) {
      activeBodyHost.removeAttribute(PERF_ACTIVE_ATTR);
    }
    activeBodyHost = bodyHost;
    bodyHost.setAttribute(PERF_ACTIVE_ATTR, 'true');

    const navContainer = findSidebarNavContainer();
    const sidebarHost =
      navContainer?.closest<HTMLElement>(SIDEBAR_ROOT_SELECTOR) ?? navContainer?.parentElement ?? null;
    if (activeSidebarHost && activeSidebarHost !== sidebarHost) {
      activeSidebarHost.removeAttribute(PERF_NAV_ACTIVE_ATTR);
    }
    activeSidebarHost = sidebarHost;
    sidebarHost?.setAttribute(PERF_NAV_ACTIVE_ATTR, 'true');

    paneEl.hidden = false;
    isOpen = true;
    updateNavVisualState();
    renderAll();
    if (!isPaused) {
      startLivePolling();
    }
  };

  const closePerf = (): void => {
    if (!isOpen && !activeBodyHost && !activeSidebarHost) return;
    isOpen = false;
    sampleSeq += 1;
    clearManualSpin();
    stopBackendSampling();
    closeDrawer();
    if (paneEl) {
      paneEl.hidden = true;
    }
    if (activeBodyHost) {
      activeBodyHost.removeAttribute(PERF_ACTIVE_ATTR);
      activeBodyHost = null;
    }
    if (activeSidebarHost) {
      activeSidebarHost.removeAttribute(PERF_NAV_ACTIVE_ATTR);
      activeSidebarHost = null;
    }
    updateNavVisualState();
  };

  const onDocumentClickCapture = (ev: MouseEvent): void => {
    if (!isOpen || isStale()) return;
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target) return;
    if (target.closest(`#${PERF_NAV_BTN_ID}`) || target.closest(`#${PERF_PANE_ID}`)) {
      return;
    }
    if (
      target.closest(`${SIDEBAR_NAV_SELECTOR} a, ${SIDEBAR_NAV_SELECTOR} button`) ||
      target.closest(CONVERSATION_ROW_SELECTOR) ||
      target.closest('[data-testid="conversation-list-sidebar"] a')
    ) {
      closePerf();
    }
  };

  const onDocumentKeyDown = (ev: KeyboardEvent): void => {
    if (!isOpen || isStale() || ev.key !== 'Escape') return;
    if (selectedEventId !== null) {
      ev.stopPropagation();
      closeDrawer();
    }
  };

  const onVisibilityChange = (): void => {
    if (isStale() || !isOpen) return;
    if (document.hidden) {
      stopBackendSampling();
    } else if (!isPaused) {
      startLivePolling();
    }
  };

  const onHistoryNavigate = (): void => {
    if (isOpen) closePerf();
  };

  const scheduleNavSync = (): void => {
    if (isStale() || domObserverTimer !== null) return;
    domObserverTimer = window.setTimeout(() => {
      domObserverTimer = null;
      if (!isStale()) ensureNavButton();
    }, OBSERVER_DEBOUNCE_MS);
  };

  startPassiveObservers();
  ensureNavButton();

  if (typeof MutationObserver === 'function' && document.body) {
    unsubBodyDom = subscribeBodyChildList((mutations) => {
      if (isStale()) return;
      if (navBtn && navBtn.isConnected) return;
      for (const m of mutations) {
        if (m.target instanceof Element && m.target.closest(`#${PERF_PANE_ID}`)) continue;
        if (m.addedNodes.length > 0) {
          scheduleNavSync();
          return;
        }
      }
    });
  }

  const unsubPerfDrawerOverlay = registerOverlay('perf-drawer', () => {
    if (selectedEventId !== null) closeDrawer();
  });

  const unsubPerfOpts = subscribePerfReliefOptions((next) => {
    if (isStale()) return;
    perfOpts = {
      reduceVisualEffects: Boolean(next.reduceVisualEffects),
      idleAutoGc: Boolean(next.idleAutoGc),
    };
    liteModeEnabled = perfOpts.reduceVisualEffects;
    const liteBtn = getEl<HTMLButtonElement>('lite-btn');
    liteBtn?.setAttribute('data-active', String(liteModeEnabled));
    if (isOpen) {
      renderHeaderAndKpis();
    }
  });

  document.addEventListener('click', onDocumentClickCapture, true);
  document.addEventListener('keydown', onDocumentKeyDown, true);
  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('popstate', onHistoryNavigate);
  window.addEventListener('hashchange', onHistoryNavigate);

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    closePerf();
    clearManualSpin();
    if (domObserverTimer !== null) {
      window.clearTimeout(domObserverTimer);
      domObserverTimer = null;
    }
    if (copyResetTimer !== null) {
      window.clearTimeout(copyResetTimer);
      copyResetTimer = null;
    }
    if (gcResetTimer !== null) {
      window.clearTimeout(gcResetTimer);
      gcResetTimer = null;
    }
    if (reloadResetTimer !== null) {
      window.clearTimeout(reloadResetTimer);
      reloadResetTimer = null;
    }
    loafObserver?.disconnect();
    loafObserver = null;
    eventObserver?.disconnect();
    eventObserver = null;
    unsubPerfDrawerOverlay();
    unsubPerfOpts();
    unsubBodyDom?.();
    unsubBodyDom = null;
    document.removeEventListener('click', onDocumentClickCapture, true);
    document.removeEventListener('keydown', onDocumentKeyDown, true);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('popstate', onHistoryNavigate);
    window.removeEventListener('hashchange', onHistoryNavigate);
    navBtn?.remove();
    navBtn = null;
    paneEl?.remove();
    paneEl = null;
    events = [];
    samples = [];
    interactionIndex.clear();
    latestBackend = null;
  };

  return {
    dispose,
    open: openPerf,
    close: closePerf,
    isOpen: () => isOpen,
  };
}
