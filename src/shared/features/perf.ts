import { APP_META } from '../core/meta.ts';
import { METRIC_GAP } from '../ui/text.ts';

export type PerfLocale = 'en' | 'zh';
export type PerfAttribution = 'host' | 'extension' | 'layout' | 'unknown';
export type PerfEventKind = 'loaf' | 'interaction';
export type PerfEventFilter = 'all' | 'severe' | 'host' | 'extension' | 'reflow';
export type PerfTrendMode = 'memory' | 'cpu' | 'fd';
export type PerfHealthTone = 'ok' | 'warn' | 'err';
export type PerfProcessRole =
  | 'renderer'
  | 'language_server'
  | 'main'
  | 'gpu'
  | 'sidecar'
  | 'utility'
  | 'plugin'
  | 'other';
export type PerfProcessLayerId = 'engine' | 'renderer' | 'main' | 'plugin';

export const PERF_PROCESS_LAYER_ORDER: readonly PerfProcessLayerId[] = [
  'engine',
  'renderer',
  'main',
  'plugin',
];

/** Same-origin virtual path appended as sourceURL on injected runtime bundles for Chromium LoAF attribution. */
export const PERF_RUNTIME_SOURCE_PATH = `/__${APP_META.appId}__/runtime.bundle.js`;
export const PERF_LOAF_THRESHOLD_MS = 80;
export const PERF_INTERACTION_THRESHOLD_MS = 120;
export const PERF_SEVERE_BLOCKING_MS = 200;
export const PERF_SEVERE_INTERACTION_MS = 250;
export const PERF_MAX_EVENTS = 200;
export const PERF_MAX_SAMPLES = 60;
export const PERF_POLL_INTERVAL_MS = 2_000;
export const PERF_AUTO_GC_IDLE_MS = 90_000;
export const PERF_AUTO_GC_HEAP_THRESHOLD_BYTES = 512 * 1024 * 1024;
export const PERF_AUTO_GC_COOLDOWN_MS = 15 * 60_000;
// Calibrated for Node 22/24 `ps rss` (~45-50 MB bare process baseline incl. shared binary __TEXT)
// plus ~90 MB active SQLite/CDP working-set headroom, still catching real leaks/rescans immediately.
export const PERF_PLUGIN_HIGH_RSS_BYTES = 140 * 1024 * 1024;
export const PERF_FD_WARN_TOTAL = 4_000;
export const PERF_FD_ERR_TOTAL = 8_000;
export const PERF_FD_WARN_PROC = 2_500;
export const PERF_FD_ERR_PROC = 5_000;

export interface IdleAutoGcCheckInput {
  enabled: boolean;
  rpcAvailable: boolean;
  nowMs: number;
  lastUserActivityMs: number;
  lastAutoGcMs: number;
  usedJsHeapBytes: number | null;
  activeHostSessions: number;
  idleMs?: number;
  heapThresholdBytes?: number;
  cooldownMs?: number;
}

/**
 * Determines whether background idle auto-GC may run safely without interrupting active user or AI work.
 */
export function shouldTriggerIdleAutoGc(input: IdleAutoGcCheckInput): boolean {
  if (!input.enabled || !input.rpcAvailable) return false;
  if (input.activeHostSessions > 0) return false;
  if (input.usedJsHeapBytes === null || !Number.isFinite(input.usedJsHeapBytes)) return false;
  const heapThreshold = input.heapThresholdBytes ?? PERF_AUTO_GC_HEAP_THRESHOLD_BYTES;
  if (input.usedJsHeapBytes < heapThreshold) return false;
  const idleMs = input.idleMs ?? PERF_AUTO_GC_IDLE_MS;
  if (input.nowMs - input.lastUserActivityMs < idleMs) return false;
  const cooldownMs = input.cooldownMs ?? PERF_AUTO_GC_COOLDOWN_MS;
  if (input.lastAutoGcMs > 0 && input.nowMs - input.lastAutoGcMs < cooldownMs) return false;
  return true;
}

export interface PerfScriptDetail {
  invokerType: string;
  invoker: string;
  source: PerfAttribution;
  sourceLabel: string;
  fnName: string;
  durationMs: number;
  forcedLayoutMs: number;
  pauseMs: number;
}

export interface PerfJankEvent {
  id: number;
  timestampMs: number;
  kind: PerfEventKind;
  durationMs: number;
  blockingMs: number;
  renderMs: number;
  styleLayoutMs: number;
  forcedLayoutMs: number;
  inputDelayMs: number;
  hadUiEvent: boolean;
  attribution: PerfAttribution;
  triggerLabel: string;
  severe: boolean;
  scripts: PerfScriptDetail[];
}

export interface PerfProcessRoleSummary {
  role: PerfProcessRole;
  count: number;
  rssBytes: number;
  cpuPct: number;
}

export interface PerfProcessItem {
  pid: number | null;
  role: PerfProcessRole;
  label: string;
  rssBytes: number;
  cpuPct: number;
  fdCount: number | null;
}

export interface PerfProcessLayerSummary {
  layer: PerfProcessLayerId;
  count: number;
  rssBytes: number;
  cpuPct: number;
  fdCount: number | null;
  items: PerfProcessItem[];
}

export interface PidFdSample {
  total: number;
  files: number;
  sockets: number;
  other: number;
}

export interface PerfFdSnapshot {
  supported: boolean;
  total: number;
  limit: number | null;
  maxProcFd: number;
  maxProcRole: PerfProcessRole | null;
  byLayer: Record<PerfProcessLayerId, number>;
  files: number;
  sockets: number;
  other: number;
}

export interface PerfProcessTreeSnapshot {
  supported: boolean;
  totalRssBytes: number;
  totalCpuPct: number;
  processCount: number;
  roles: PerfProcessRoleSummary[];
  layers: PerfProcessLayerSummary[];
  fd: PerfFdSnapshot | null;
}

export interface PerfDomCounters {
  documents: number;
  nodes: number;
  jsEventListeners: number;
}

export interface PerfHeapUsage {
  usedBytes: number;
  totalBytes: number;
  embedderBytes: number;
  backingBytes: number;
}

export interface PerfMetricsDelta {
  windowSec: number;
  mainThreadBusyPct: number | null;
  scriptMs: number;
  layoutMs: number;
  recalcStyleMs: number;
  layoutCount: number;
  recalcStyleCount: number;
}

export interface PerfClosableWebviewsSummary {
  count: number;
  duplicateCount: number;
  externalCount: number;
  localCount: number;
  titles: string[];
}

export interface PerfBackendSnapshot {
  ok: boolean;
  sampledAtMs: number;
  domCounters: PerfDomCounters | null;
  heapUsage: PerfHeapUsage | null;
  metricsDelta: PerfMetricsDelta | null;
  processTree: PerfProcessTreeSnapshot | null;
  closableWebviews?: PerfClosableWebviewsSummary | null;
  error?: string;
}

export interface PerfGcRequest {
  mode?: 'manual' | 'idle';
  includeLocalPreviews?: boolean;
}

export interface PerfGcResult {
  ok: boolean;
  beforeUsedBytes: number | null;
  afterUsedBytes: number | null;
  freedBytes: number | null;
  purgedWebviews?: number;
  dedupedWebviews?: number;
  sweptTargets?: number;
  nodesReclaimed?: number;
  error?: string;
}

export interface PerfReloadUiRequest {
  includeLocalPreviews?: boolean;
}

export interface PerfReloadUiResult {
  ok: boolean;
  purgedWebviews: number;
  reloadedTargets: number;
  error?: string;
}

export interface PerfSamplePoint {
  timestampMs: number;
  totalRssMb: number | null;
  engineRssMb: number | null;
  pluginRssMb: number | null;
  jsHeapMb: number | null;
  embedderMb: number | null;
  busyPct: number | null;
  recalcPerSec: number | null;
  nodes: number | null;
  listeners: number | null;
  fdTotal: number | null;
}

export interface PerfHealthSummary {
  tone: PerfHealthTone;
  statusKey: 'smooth' | 'busy' | 'janky';
  hints: string[];
}

export interface RawMetricSample {
  sampledAtMs: number;
  metrics: Record<string, number>;
}

/**
 * Builds a same-origin virtual sourceURL for injected scripts so Chromium LoAF exposes attribution
 * without issuing any network request.
 */
export function buildRuntimeSourceUrl(targetUrl?: string | null): string | null {
  const raw = String(targetUrl || '').trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.origin || parsed.origin === 'null') return null;
    return `${parsed.origin}${PERF_RUNTIME_SOURCE_PATH}`;
  } catch {
    return null;
  }
}

/**
 * Classifies a LoAF script sourceURL into extension, host, or unknown.
 */
export function classifyScriptSource(sourceURL: string): {
  source: PerfAttribution;
  sourceLabel: string;
} {
  const url = String(sourceURL || '').trim();
  if (!url) {
    return { source: 'unknown', sourceLabel: '' };
  }
  if (url.includes(PERF_RUNTIME_SOURCE_PATH)) {
    return { source: 'extension', sourceLabel: APP_META.appId };
  }
  try {
    const parsed = new URL(url);
    const tail = parsed.pathname.split('/').filter(Boolean).pop() || parsed.hostname || url;
    if (
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'localhost' ||
      parsed.protocol === 'vscode-file:' ||
      parsed.protocol === 'file:'
    ) {
      return { source: 'host', sourceLabel: tail };
    }
    return { source: 'unknown', sourceLabel: tail };
  } catch {
    const tail = url.split('/').filter(Boolean).pop() || url;
    return { source: 'unknown', sourceLabel: tail };
  }
}

/**
 * Attributes a long animation frame to extension, host, layout/reflow, or unknown.
 */
export function classifyLoafEvent(input: {
  durationMs: number;
  renderMs: number;
  styleLayoutMs: number;
  forcedLayoutMs: number;
  scripts: readonly PerfScriptDetail[];
}): PerfAttribution {
  let extMs = 0;
  let hostMs = 0;
  let totalScriptMs = 0;

  for (const s of input.scripts) {
    const dur = Math.max(0, Number.isFinite(s.durationMs) ? s.durationMs : 0);
    totalScriptMs += dur;
    if (s.source === 'extension') extMs += dur;
    else if (s.source === 'host') hostMs += dur;
  }

  if (extMs > 0 && (extMs >= 40 || (totalScriptMs > 0 && extMs / totalScriptMs >= 0.35))) {
    return 'extension';
  }

  const layoutTotal = Math.max(0, input.styleLayoutMs) + Math.max(0, input.forcedLayoutMs);
  if (input.durationMs > 0 && layoutTotal / input.durationMs >= 0.5 && hostMs < input.durationMs * 0.5) {
    return 'layout';
  }

  if (hostMs > 0) return 'host';
  if (extMs > 0) return 'extension';
  if (input.durationMs > 0 && (input.renderMs + input.styleLayoutMs) / input.durationMs >= 0.5) {
    return 'layout';
  }
  return 'unknown';
}

export function filterPerfEvents(
  events: readonly PerfJankEvent[],
  filter: PerfEventFilter
): PerfJankEvent[] {
  if (filter === 'all') return [...events];
  if (filter === 'severe') return events.filter((e) => e.severe);
  if (filter === 'host') return events.filter((e) => e.attribution === 'host');
  if (filter === 'extension') return events.filter((e) => e.attribution === 'extension');
  if (filter === 'reflow') {
    return events.filter((e) => e.forcedLayoutMs > 0 || e.attribution === 'layout');
  }
  return [...events];
}

/**
 * Computes incremental Chromium Performance.getMetrics deltas between two snapshots.
 */
export function computeMetricsDelta(
  prev: RawMetricSample | null,
  cur: RawMetricSample
): PerfMetricsDelta | null {
  if (!prev) return null;
  const dtMs = cur.sampledAtMs - prev.sampledAtMs;
  if (!Number.isFinite(dtMs) || dtMs < 200 || dtMs > 60_000) return null;

  const deltaSec = (key: string): number => {
    const a = prev.metrics[key];
    const b = cur.metrics[key];
    if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
    return Math.max(0, b - a);
  };

  const deltaInt = (key: string): number => Math.round(deltaSec(key));

  const taskSec = deltaSec('TaskDuration');
  const threadSec = deltaSec('ThreadTime');
  const busySourceSec = taskSec > 0 ? taskSec : threadSec;
  const windowSec = dtMs / 1000;
  const busyPct =
    windowSec > 0
      ? Math.max(0, Math.min(100, Math.round((busySourceSec / windowSec) * 1000) / 10))
      : null;

  return {
    windowSec: Math.round(windowSec * 10) / 10,
    mainThreadBusyPct: busyPct,
    scriptMs: Math.round(deltaSec('ScriptDuration') * 1000 * 10) / 10,
    layoutMs: Math.round(deltaSec('LayoutDuration') * 1000 * 10) / 10,
    recalcStyleMs: Math.round(deltaSec('RecalcStyleDuration') * 1000 * 10) / 10,
    layoutCount: deltaInt('LayoutCount'),
    recalcStyleCount: deltaInt('RecalcStyleCount'),
  };
}

const ANTIGRAVITY_PROC_RE = /(?:^|[/\\])antigravity(?:\.app|\.exe|\s|$|[-_])/i;
const TRANSIENT_SHELL_PROC_RE = /(?:\bgrep\b|\bawk\b|\bps\s+-Ao\b|\blsof\b|\bnode\s+-e\b)/i;
const PLUGIN_DAEMON_RE = /antigravity-(?:theme|helper)[^\r\n]*?(?:daemon\.mjs|dist[/\\]daemon|runtime[/\\]daemon)/i;
const EXCLUDED_HELPER_PROC_RE = /antigravity-(?:theme|helper)/i;

export function mapRoleToProcessLayer(role: PerfProcessRole): PerfProcessLayerId {
  if (role === 'language_server' || role === 'sidecar') return 'engine';
  if (role === 'renderer') return 'renderer';
  if (role === 'plugin') return 'plugin';
  return 'main';
}

export function classifyAntigravityProcessRole(
  argsLine: string,
  opts?: { pid?: number; pluginPid?: number }
): PerfProcessRole | null {
  const line = String(argsLine || '').trim();
  if (!line) return null;
  if (TRANSIENT_SHELL_PROC_RE.test(line)) return null;
  if (opts?.pluginPid && opts?.pid && opts.pid === opts.pluginPid) {
    return 'plugin';
  }
  if (PLUGIN_DAEMON_RE.test(line)) {
    return 'plugin';
  }
  if (EXCLUDED_HELPER_PROC_RE.test(line)) return null;
  if (!ANTIGRAVITY_PROC_RE.test(line) && !/language_server/i.test(line)) return null;
  // Guard against unrelated IDE language servers when command does not reference Antigravity.
  if (/language_server/i.test(line) && !/antigravity/i.test(line)) return null;

  if (/--type=renderer/i.test(line)) return 'renderer';
  if (/--type=gpu-process/i.test(line)) return 'gpu';
  if (/language_server/i.test(line)) return 'language_server';
  if (/sidecar/i.test(line)) return 'sidecar';
  if (/--type=utility/i.test(line)) return 'utility';
  if (/--crashpad/i.test(line)) return 'other';
  if (/--type=/i.test(line)) return 'other';
  return 'main';
}

export function extractSanitizedProcessLabel(argsLine: string, role: PerfProcessRole): string {
  const line = String(argsLine || '');
  if (role === 'language_server') {
    const m = line.match(/(language_server[a-z0-9_-]*)/i);
    return m ? m[1] : 'language_server';
  }
  if (role === 'sidecar') return 'sidecar';
  if (role === 'renderer') return 'Renderer';
  if (role === 'gpu') return 'GPU Process';
  if (role === 'utility') return 'Utility Process';
  if (role === 'plugin') return `${APP_META.appId} daemon`;
  if (role === 'main') return 'Antigravity Main';
  if (/crashpad/i.test(line)) return 'Crashpad';
  return 'Helper';
}

export interface ParsedProcessRow {
  pid?: number | null;
  role: PerfProcessRole;
  label?: string;
  rssBytes: number;
  cpuPct: number;
  fdCount?: number | null;
}

export interface ParsePosixProcessOptions {
  pluginPid?: number;
  fdByPid?: ReadonlyMap<number, PidFdSample> | null;
  fdLimit?: number | null;
}

const FD_FILE_TYPES = new Set(['REG', 'DIR', 'VREG', 'VDIR', 'FIFO']);
const FD_SOCKET_TYPES = new Set(['IPV4', 'IPV6', 'UNIX', 'PIPE', 'KQUEUE', 'SYSTM', 'NPOLICY', 'SOCK']);

/**
 * Parses `lsof -nP -p <pids> -F pft` output into per-PID numeric file descriptor counts.
 * Ignores non-numeric descriptors such as `cwd`, `txt`, and `mem` memory mappings.
 */
export function parseLsofFdOutput(stdout: string): Map<number, PidFdSample> {
  const byPid = new Map<number, PidFdSample>();
  const lines = String(stdout || '').split(/\r?\n/);
  let curPid: number | null = null;
  let curFdNumeric = false;

  const ensureSample = (pid: number): PidFdSample => {
    let s = byPid.get(pid);
    if (!s) {
      s = { total: 0, files: 0, sockets: 0, other: 0 };
      byPid.set(pid, s);
    }
    return s;
  };

  for (const rawLine of lines) {
    if (!rawLine) continue;
    const prefix = rawLine[0];
    const value = rawLine.slice(1).trim();
    if (prefix === 'p') {
      const pid = Number(value);
      curPid = Number.isInteger(pid) && pid > 0 ? pid : null;
      curFdNumeric = false;
      if (curPid !== null) ensureSample(curPid);
    } else if (prefix === 'f') {
      curFdNumeric = /^\d+$/.test(value);
    } else if (prefix === 't' && curPid !== null && curFdNumeric) {
      const sample = ensureSample(curPid);
      sample.total += 1;
      const upper = value.toUpperCase();
      if (FD_FILE_TYPES.has(upper)) {
        sample.files += 1;
      } else if (FD_SOCKET_TYPES.has(upper)) {
        sample.sockets += 1;
      } else {
        sample.other += 1;
      }
      curFdNumeric = false;
    }
  }

  return byPid;
}

/**
 * Extracts all matched Antigravity + helper daemon PIDs from `ps -Ao pid,ppid,%cpu,rss,args`
 * without truncating per-layer display items, ensuring full FD aggregation accuracy.
 */
export function extractAntigravityProcessPids(stdout: string, pluginPid?: number): number[] {
  const pids: number[] = [];
  const seen = new Set<number>();
  const lines = String(stdout || '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^(\d+)\s+(\d+)\s+([0-9]+(?:\.[0-9]+)?)\s+(\d+)\s+(.+)$/);
    if (!match) continue;
    const pid = Number(match[1]);
    if (!Number.isInteger(pid) || pid <= 0 || seen.has(pid)) continue;
    const role = classifyAntigravityProcessRole(match[5], { pid, pluginPid });
    if (!role) continue;
    seen.add(pid);
    pids.push(pid);
  }
  return pids;
}

/**
 * Parses `ps -Ao pid,ppid,%cpu,rss,args` output into aggregated Antigravity process roles,
 * four-layer attribution, and optional per-PID file descriptor telemetry.
 */
export function parsePosixProcessList(
  stdout: string,
  opts?: ParsePosixProcessOptions
): PerfProcessTreeSnapshot {
  const rows: ParsedProcessRow[] = [];
  const lines = String(stdout || '').split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = line.match(/^(\d+)\s+(\d+)\s+([0-9]+(?:\.[0-9]+)?)\s+(\d+)\s+(.+)$/);
    if (!match) continue;
    const pid = Number(match[1]);
    const cpuPct = Number(match[3]);
    const rssKb = Number(match[4]);
    const args = match[5];
    if (!Number.isFinite(cpuPct) || !Number.isFinite(rssKb)) continue;
    const role = classifyAntigravityProcessRole(args, { pid, pluginPid: opts?.pluginPid });
    if (!role) continue;
    const fdSample = opts?.fdByPid?.get(pid) ?? null;
    rows.push({
      pid: Number.isInteger(pid) && pid > 0 ? pid : null,
      role,
      label: extractSanitizedProcessLabel(args, role),
      rssBytes: Math.max(0, Math.round(rssKb * 1024)),
      cpuPct: Math.max(0, cpuPct),
      fdCount: fdSample ? fdSample.total : null,
    });
  }

  return aggregateProcessRows(rows, true, {
    fdByPid: opts?.fdByPid ?? null,
    fdLimit: opts?.fdLimit ?? null,
  });
}

const MAX_LAYER_ITEMS = 6;

export function aggregateProcessRows(
  rows: readonly ParsedProcessRow[],
  supported: boolean,
  fdOpts?: { fdByPid?: ReadonlyMap<number, PidFdSample> | null; fdLimit?: number | null }
): PerfProcessTreeSnapshot {
  const byRole = new Map<PerfProcessRole, PerfProcessRoleSummary>();
  const byLayer = new Map<PerfProcessLayerId, PerfProcessLayerSummary>();
  for (const layerId of PERF_PROCESS_LAYER_ORDER) {
    byLayer.set(layerId, {
      layer: layerId,
      count: 0,
      rssBytes: 0,
      cpuPct: 0,
      fdCount: null,
      items: [],
    });
  }

  let totalRssBytes = 0;
  let totalCpuPct = 0;

  let hasAnyFd = false;
  let fdTotal = 0;
  let fdFiles = 0;
  let fdSockets = 0;
  let fdOther = 0;
  let maxProcFd = 0;
  let maxProcRole: PerfProcessRole | null = null;
  const fdByLayer: Record<PerfProcessLayerId, number> = {
    engine: 0,
    renderer: 0,
    main: 0,
    plugin: 0,
  };

  for (const row of rows) {
    const rss = Math.max(0, Number.isFinite(row.rssBytes) ? row.rssBytes : 0);
    const cpu = Math.max(0, Number.isFinite(row.cpuPct) ? row.cpuPct : 0);
    const pid = typeof row.pid === 'number' && Number.isInteger(row.pid) && row.pid > 0 ? row.pid : null;
    const pidFd = pid !== null ? (fdOpts?.fdByPid?.get(pid) ?? null) : null;
    const rowFdCount =
      typeof row.fdCount === 'number' && Number.isFinite(row.fdCount) && row.fdCount >= 0
        ? Math.round(row.fdCount)
        : pidFd
          ? pidFd.total
          : null;

    totalRssBytes += rss;
    totalCpuPct += cpu;

    const existing = byRole.get(row.role);
    if (existing) {
      existing.count += 1;
      existing.rssBytes += rss;
      existing.cpuPct = Math.round((existing.cpuPct + cpu) * 10) / 10;
    } else {
      byRole.set(row.role, {
        role: row.role,
        count: 1,
        rssBytes: rss,
        cpuPct: Math.round(cpu * 10) / 10,
      });
    }

    const layerId = mapRoleToProcessLayer(row.role);
    const layer = byLayer.get(layerId)!;
    layer.count += 1;
    layer.rssBytes += rss;
    layer.cpuPct = Math.round((layer.cpuPct + cpu) * 10) / 10;
    layer.items.push({
      pid,
      role: row.role,
      label: row.label || extractSanitizedProcessLabel('', row.role),
      rssBytes: rss,
      cpuPct: Math.round(cpu * 10) / 10,
      fdCount: rowFdCount,
    });

    if (rowFdCount !== null) {
      hasAnyFd = true;
      layer.fdCount = (layer.fdCount ?? 0) + rowFdCount;
      fdByLayer[layerId] += rowFdCount;
      fdTotal += rowFdCount;
      if (pidFd) {
        fdFiles += pidFd.files;
        fdSockets += pidFd.sockets;
        fdOther += pidFd.other;
      } else {
        fdOther += rowFdCount;
      }
      if (rowFdCount > maxProcFd) {
        maxProcFd = rowFdCount;
        maxProcRole = row.role;
      }
    }
  }

  const roles = Array.from(byRole.values()).sort((a, b) => b.rssBytes - a.rssBytes);
  const layers = PERF_PROCESS_LAYER_ORDER.map((id) => {
    const l = byLayer.get(id)!;
    l.items.sort((a, b) => b.rssBytes - a.rssBytes);
    if (l.items.length > MAX_LAYER_ITEMS) {
      l.items = l.items.slice(0, MAX_LAYER_ITEMS);
    }
    return l;
  });

  const limitRaw = fdOpts?.fdLimit;
  const fdLimit =
    typeof limitRaw === 'number' && Number.isFinite(limitRaw) && limitRaw > 0
      ? Math.round(limitRaw)
      : null;

  const fd: PerfFdSnapshot | null = hasAnyFd
    ? {
        supported: true,
        total: fdTotal,
        limit: fdLimit,
        maxProcFd,
        maxProcRole,
        byLayer: fdByLayer,
        files: fdFiles,
        sockets: fdSockets,
        other: fdOther,
      }
    : null;

  return {
    supported,
    totalRssBytes,
    totalCpuPct: Math.round(totalCpuPct * 10) / 10,
    processCount: rows.length,
    roles,
    layers,
    fd,
  };
}

export function evaluateFdHealth(fd: PerfFdSnapshot | null | undefined): PerfHealthTone {
  if (!fd || !fd.supported) return 'ok';
  const ratio = fd.limit && fd.limit > 0 ? fd.maxProcFd / fd.limit : 0;
  if (fd.total >= PERF_FD_ERR_TOTAL || fd.maxProcFd >= PERF_FD_ERR_PROC || ratio >= 0.85) {
    return 'err';
  }
  if (fd.total >= PERF_FD_WARN_TOTAL || fd.maxProcFd >= PERF_FD_WARN_PROC || ratio >= 0.7) {
    return 'warn';
  }
  return 'ok';
}

export function evaluatePerfHealth(input: {
  events: readonly PerfJankEvent[];
  nowMs: number;
  domNodes: number | null;
  visibleDomNodes: number | null;
  listeners: number | null;
  totalRssBytes: number | null;
  jsHeapUsedBytes: number | null;
  pluginRssBytes?: number | null;
  fd?: PerfFdSnapshot | null;
  busyPct: number | null;
  strings: PerfStrings;
}): PerfHealthSummary {
  const recentWindowMs = 60_000;
  let recentCount = 0;
  let recentSevere = 0;
  let extCount = 0;
  let reflowCount = 0;

  for (const e of input.events) {
    if (input.nowMs - e.timestampMs <= recentWindowMs) {
      recentCount += 1;
      if (e.severe) recentSevere += 1;
    }
    if (e.attribution === 'extension') extCount += 1;
    if (e.forcedLayoutMs >= 20) reflowCount += 1;
  }

  const hints: string[] = [];
  const fdTone = evaluateFdHealth(input.fd);
  if (fdTone !== 'ok' && input.fd) {
    hints.push(input.strings.hintHighFd(input.fd.total, input.fd.maxProcFd));
  }
  if (
    input.pluginRssBytes !== null &&
    input.pluginRssBytes !== undefined &&
    input.pluginRssBytes >= PERF_PLUGIN_HIGH_RSS_BYTES
  ) {
    hints.push(input.strings.hintHighPluginRss(formatPerfBytes(input.pluginRssBytes)));
  }
  if (
    input.domNodes !== null &&
    input.visibleDomNodes !== null &&
    input.domNodes >= 15_000 &&
    input.domNodes > input.visibleDomNodes * 4
  ) {
    hints.push(input.strings.hintDetachedDom(input.domNodes, input.visibleDomNodes));
  }
  if (input.listeners !== null && input.listeners >= 8_000) {
    hints.push(input.strings.hintHighListeners(input.listeners));
  }
  if (input.totalRssBytes !== null && input.totalRssBytes >= 3 * 1024 * 1024 * 1024) {
    hints.push(input.strings.hintHighRss(formatPerfBytes(input.totalRssBytes)));
  } else if (input.jsHeapUsedBytes !== null && input.jsHeapUsedBytes >= 700 * 1024 * 1024) {
    hints.push(input.strings.hintHighHeap(formatPerfBytes(input.jsHeapUsedBytes)));
  }
  if (extCount >= 2) {
    hints.push(input.strings.hintExtensionJank(extCount));
  } else if (reflowCount >= 3) {
    hints.push(input.strings.hintForcedReflow(reflowCount));
  }

  let tone: PerfHealthTone = 'ok';
  let statusKey: 'smooth' | 'busy' | 'janky' = 'smooth';
  if (recentSevere >= 2 || fdTone === 'err' || (input.busyPct !== null && input.busyPct >= 65)) {
    tone = 'err';
    statusKey = 'janky';
  } else if (
    recentSevere >= 1 ||
    recentCount >= 4 ||
    (input.busyPct !== null && input.busyPct >= 35) ||
    hints.length > 0
  ) {
    tone = 'warn';
    statusKey = 'busy';
  }

  return { tone, statusKey, hints };
}

export function formatPerfBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${Math.round(bytes / (1024 * 1024))} MB`;
  }
  if (bytes >= 1024) {
    return `${Math.round(bytes / 1024)} KB`;
  }
  return `${Math.round(bytes)} B`;
}

export function formatPerfMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
  if (ms >= 1000) return `${(ms / 1000).toFixed(2)} s`;
  return `${Math.round(ms)} ms`;
}

export function formatPerfCount(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  if (n >= 10_000) return `${(n / 1000).toFixed(1)}K`;
  return Math.round(n).toLocaleString('en-US');
}

export function formatPerfClock(tsMs: number): string {
  if (!Number.isFinite(tsMs) || tsMs <= 0) return '—';
  const d = new Date(tsMs);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function formatPerfUptime(ms: number, locale: PerfLocale): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (locale === 'zh') {
    if (h > 0) return `已观测 ${h} 小时 ${m} 分`;
    if (m > 0) return `已观测 ${m} 分钟`;
    return `已观测 ${sec} 秒`;
  }
  if (h > 0) return `Watching ${h}h ${m}m`;
  if (m > 0) return `Watching ${m}m`;
  return `Watching ${sec}s`;
}

/**
 * Produces a sanitized JSON diagnostic report free of project names, paths, and conversation titles.
 */
export function buildSanitizedPerfReport(input: {
  capturedAtIso: string;
  uptimeSec: number;
  visibleDomNodes: number;
  backend: PerfBackendSnapshot | null;
  events: readonly PerfJankEvent[];
}): string {
  const counts = { total: input.events.length, severe: 0, host: 0, extension: 0, layout: 0, unknown: 0 };
  let maxBlockingMs = 0;
  let maxDurationMs = 0;
  for (const e of input.events) {
    if (e.severe) counts.severe += 1;
    counts[e.attribution] += 1;
    if (e.blockingMs > maxBlockingMs) maxBlockingMs = e.blockingMs;
    if (e.durationMs > maxDurationMs) maxDurationMs = e.durationMs;
  }

  const payload = {
    schema: `${APP_META.appId}.perf-report.v1`,
    capturedAt: input.capturedAtIso,
    uptimeSec: Math.round(input.uptimeSec),
    summary: {
      ...counts,
      maxDurationMs: Math.round(maxDurationMs),
      maxBlockingMs: Math.round(maxBlockingMs),
      visibleDomNodes: input.visibleDomNodes,
    },
    domCounters: input.backend?.domCounters ?? null,
    heapUsageMb: input.backend?.heapUsage
      ? {
          used: Math.round(input.backend.heapUsage.usedBytes / 1048576),
          total: Math.round(input.backend.heapUsage.totalBytes / 1048576),
          embedder: Math.round(input.backend.heapUsage.embedderBytes / 1048576),
          backing: Math.round(input.backend.heapUsage.backingBytes / 1048576),
        }
      : null,
    metricsDelta: input.backend?.metricsDelta ?? null,
    processTree: input.backend?.processTree
      ? {
          supported: input.backend.processTree.supported,
          totalRssMb: Math.round(input.backend.processTree.totalRssBytes / 1048576),
          totalCpuPct: input.backend.processTree.totalCpuPct,
          processCount: input.backend.processTree.processCount,
          roles: input.backend.processTree.roles.map((r) => ({
            role: r.role,
            count: r.count,
            rssMb: Math.round(r.rssBytes / 1048576),
            cpuPct: r.cpuPct,
          })),
          layers: input.backend.processTree.layers.map((l) => ({
            layer: l.layer,
            count: l.count,
            rssMb: Math.round(l.rssBytes / 1048576),
            cpuPct: l.cpuPct,
            fdCount: l.fdCount,
          })),
          fd: input.backend.processTree.fd
            ? {
                total: input.backend.processTree.fd.total,
                limit: input.backend.processTree.fd.limit,
                maxProcFd: input.backend.processTree.fd.maxProcFd,
                maxProcRole: input.backend.processTree.fd.maxProcRole,
                byLayer: input.backend.processTree.fd.byLayer,
                files: input.backend.processTree.fd.files,
                sockets: input.backend.processTree.fd.sockets,
                other: input.backend.processTree.fd.other,
              }
            : null,
        }
      : null,
    topJankEvents: [...input.events]
      .sort((a, b) => b.blockingMs - a.blockingMs || b.durationMs - a.durationMs)
      .slice(0, 15)
      .map((e) => ({
        time: formatPerfClock(e.timestampMs),
        kind: e.kind,
        attribution: e.attribution,
        durationMs: e.durationMs,
        blockingMs: e.blockingMs,
        forcedLayoutMs: e.forcedLayoutMs,
        renderMs: e.renderMs,
        trigger: e.triggerLabel,
      })),
  };

  return JSON.stringify(payload, null, 2);
}

export interface PerfStrings {
  navLabel: string;
  pageTitle: string;
  statusLabels: Record<'smooth' | 'busy' | 'janky', string>;
  samplingLive: string;
  samplingPaused: string;
  samplingOffline: string;
  btnPause: string;
  btnResume: string;
  btnClear: string;
  btnCopyReport: string;
  btnCopied: string;
  btnGc: string;
  btnGcTitle: string;
  btnGcRunning: string;
  btnGcFreed: (freed: string) => string;
  btnGcPurged: (purgedCount: number, freed: string | null) => string;
  btnGcDone: string;
  btnGcOffline: string;
  btnReload: string;
  btnReloadTitle: string;
  btnReloadRunning: string;
  btnReloadConfirm: string;
  btnReloadBlocked: (activeCount: number) => string;
  refreshTitle: string;
  closeTitle: string;

  kpiJank: string;
  kpiJankSub: (host: number, ext: number, layout: number) => string;
  kpiPeakBlocking: string;
  kpiPeakBlockingSub: (reflowMs: number, severeCount: number) => string;
  kpiMemory: string;
  kpiMemorySub: (jsHeap: string, embedder: string) => string;
  kpiMemoryLayersSub: (enginePct: number, rendererPct: number, pluginRss: string) => string;
  kpiMemoryJsOnlySub: (totalHeap: string) => string;
  kpiDom: string;
  kpiDomFd: string;
  kpiDomSub: (visible: string, listeners: string) => string;
  kpiDomFdSub: (visible: string, listeners: string, maxProcFd: string) => string;
  kpiDomLocalSub: string;

  trendTitle: string;
  trendMemoryTab: string;
  trendCpuTab: string;
  trendFdTab: string;
  trendWaiting: string;
  trendMemorySummary: (rss: string, heap: string) => string;
  trendMemoryEngineSummary: (rss: string, engineRss: string) => string;
  trendCpuSummary: (busyPct: string, recalcRate: string) => string;
  trendFdSummary: (total: string, peak: string) => string;
  trendFdUnavailable: string;

  processTitle: string;
  processMeta: (count: number, cpuPct: number) => string;
  processFallbackTitle: string;
  processFallbackMeta: string;
  processEmpty: string;
  roleLabels: Record<PerfProcessRole, string>;
  layerLabels: Record<PerfProcessLayerId, string>;
  layerSubs: Record<PerfProcessLayerId, string>;
  fdTitle: string;
  fdShortLabel: string;
  fdStatusLabels: Record<PerfHealthTone, string>;
  fdTotalMeta: (total: string, maxProc: string) => string;
  fdPartsSummary: (files: string, sockets: string, other: string) => string;
  fdLimitMeta: (limit: string) => string;
  fdUnavailable: string;
  heapPartLabels: {
    v8Used: string;
    embedder: string;
    backing: string;
    v8Reserve: string;
  };

  filterLabels: Record<PerfEventFilter, string>;
  eventsCount: (shown: number, total: number) => string;
  eventsFrozenHint: string;

  colTime: string;
  colSource: string;
  colKind: string;
  colDuration: string;
  colBlocking: string;
  colReflow: string;
  colTrigger: string;

  attrLabels: Record<PerfAttribution, string>;
  kindLabels: Record<PerfEventKind, string>;

  emptySmooth: string;
  emptyFiltered: string;
  rpcOfflineHint: string;

  drawerTitle: string;
  drawerClose: string;
  drawerBreakdownTitle: string;
  drawerScriptPart: string;
  drawerReflowPart: string;
  drawerRenderPart: string;
  drawerOtherPart: string;
  drawerScriptsTitle: string;
  drawerNoScripts: string;
  drawerAdviceTitle: string;
  drawerMetrics: {
    duration: string;
    blocking: string;
    forcedLayout: string;
    render: string;
    inputDelay: string;
    attribution: string;
  };
  drawerAdvice: Record<PerfAttribution, string>;

  hintBannerTag: string;
  hintDetachedDom: (allNodes: number, visibleNodes: number) => string;
  hintHighListeners: (listeners: number) => string;
  hintHighRss: (rss: string) => string;
  hintHighHeap: (heap: string) => string;
  hintHighPluginRss: (rss: string) => string;
  hintHighFd: (total: number, maxProc: number) => string;
  hintExtensionJank: (count: number) => string;
  hintForcedReflow: (count: number) => string;
  hintZombieWebviews: (count: number, duplicateCount: number) => string;
  hintEnableAutoGcCta: string;
}

function buildEnPerfStrings(): PerfStrings {
  return {
  navLabel: 'App Performance',
  pageTitle: 'App Performance',
  statusLabels: {
    smooth: 'Smooth',
    busy: 'Elevated',
    janky: 'Janky',
  },
  samplingLive: 'Live sampling (2s)',
  samplingPaused: 'Sampling paused',
  samplingOffline: 'Local mode (daemon unavailable)',
  btnPause: 'Pause',
  btnResume: 'Resume',
  btnClear: 'Clear',
  btnCopyReport: 'Copy report',
  btnCopied: 'Copied',
  btnGc: 'Silent purge',
  btnGcTitle:
    'Purge idle embedded webviews, deduplicate repeated previews, and run Chromium memory pressure sweep + V8 GC without reloading',
  btnGcRunning: 'Purging…',
  btnGcFreed: (freed) => `Freed ${freed}`,
  btnGcPurged: (purged, freed) =>
    freed ? `Purged ${purged} webview(s), freed ${freed}` : `Purged ${purged} webview(s)`,
  btnGcDone: 'Memory swept',
  btnGcOffline: 'Daemon offline',
  btnReload: 'Reload UI',
  btnReloadTitle:
    'Close background webviews and hard-reload the UI renderer to reclaim GPU/Skia cache while keeping language_server running',
  btnReloadRunning: 'Reloading…',
  btnReloadConfirm: 'Click again to reload',
  btnReloadBlocked: (n) => (n > 0 ? `Blocked (${n} active)` : 'Blocked (active turn)'),
  refreshTitle: 'Sample now',
  closeTitle: 'Close',

  kpiJank: 'Captured jank',
  kpiJankSub: (host, ext, layout) => `Host ${host}${METRIC_GAP}Ext ${ext}${METRIC_GAP}Layout ${layout}`,
  kpiPeakBlocking: 'Peak blocking',
  kpiPeakBlockingSub: (reflowMs, severe) =>
    severe > 0
      ? `${severe} severe (>200ms)${METRIC_GAP}Reflow ${reflowMs} ms`
      : `Max forced reflow ${reflowMs} ms`,
  kpiMemory: 'App memory (RSS)',
  kpiMemorySub: (jsHeap, embedder) => `JS heap ${jsHeap}${METRIC_GAP}Blink ${embedder}`,
  kpiMemoryLayersSub: (enginePct, rendererPct, pluginRss) =>
    `Engine ${enginePct}%${METRIC_GAP}Renderer ${rendererPct}%${METRIC_GAP}Helper ${pluginRss}`,
  kpiMemoryJsOnlySub: (totalHeap) => `V8 heap allocated ${totalHeap}`,
  kpiDom: 'DOM & listeners',
  kpiDomFd: 'DOM & open FDs',
  kpiDomSub: (visible, listeners) => `Visible ${visible}${METRIC_GAP}${listeners} listeners`,
  kpiDomFdSub: (visible, listeners, maxProcFd) =>
    `Visible ${visible}${METRIC_GAP}${listeners} listeners${METRIC_GAP}Peak proc ${maxProcFd} FD`,
  kpiDomLocalSub: 'Visible DOM nodes (connect daemon for detached count)',

  trendTitle: 'Live trend (2 min)',
  trendMemoryTab: 'Memory',
  trendCpuTab: 'Main thread',
  trendFdTab: 'Open FDs',
  trendWaiting: 'Collecting live samples…',
  trendMemorySummary: (rss, heap) => `RSS ${rss}${METRIC_GAP}JS heap ${heap}`,
  trendMemoryEngineSummary: (rss, engineRss) => `Total ${rss}${METRIC_GAP}Core engine ${engineRss}`,
  trendCpuSummary: (busyPct, recalcRate) => `Busy ${busyPct}${METRIC_GAP}Style ${recalcRate}/s`,
  trendFdSummary: (total, peak) => `Open ${total} FDs${METRIC_GAP}Peak ${peak}`,
  trendFdUnavailable: 'FD telemetry unavailable on current platform or waiting for samples…',

  processTitle: '4-layer process attribution',
  processMeta: (count, cpuPct) => `${count} procs${METRIC_GAP}CPU ${cpuPct.toFixed(1)}%`,
  processFallbackTitle: 'Renderer heap breakdown',
  processFallbackMeta: 'OS process tree unavailable',
  processEmpty: 'Waiting for first process snapshot…',
  roleLabels: {
    renderer: 'Renderer',
    language_server: 'Language Server',
    main: 'Main Process',
    gpu: 'GPU Process',
    sidecar: 'Sidecar',
    utility: 'Utility',
    plugin: 'Helper Daemon',
    other: 'Other',
  },
  layerLabels: {
    engine: 'Core Engine',
    renderer: 'Renderer Windows',
    main: 'Main & GPU',
    plugin: 'Helper Daemon',
  },
  layerSubs: {
    engine: 'language_server + sidecar',
    renderer: 'Electron UI windows & webviews',
    main: 'Electron main, GPU & utility',
    plugin: `${APP_META.appId} local daemon`,
  },
  fdTitle: 'Open File Descriptors (FD)',
  fdShortLabel: 'FD',
  fdStatusLabels: {
    ok: 'Healthy',
    warn: 'Elevated',
    err: 'Critical',
  },
  fdTotalMeta: (total, maxProc) => `${total} total${METRIC_GAP}max proc ${maxProc}`,
  fdPartsSummary: (files, sockets, other) => `Files/DB ${files}${METRIC_GAP}Sockets/Pipes ${sockets}${METRIC_GAP}Other ${other}`,
  fdLimitMeta: (limit) => `Per-proc limit ${limit}`,
  fdUnavailable: 'Open file count unavailable',
  heapPartLabels: {
    v8Used: 'V8 JS Heap Used',
    embedder: 'Blink Embedder (DOM)',
    backing: 'ArrayBuffers',
    v8Reserve: 'V8 Heap Reserve',
  },

  filterLabels: {
    all: 'All',
    severe: 'Severe (>200ms)',
    host: 'Host',
    extension: 'Extension',
    reflow: 'Reflow',
  },
  eventsCount: (shown, total) => (shown === total ? `${total} events` : `${shown} / ${total} events`),
  eventsFrozenHint: 'List paused while inspecting',

  colTime: 'Time',
  colSource: 'Source',
  colKind: 'Type',
  colDuration: 'Duration',
  colBlocking: 'Blocking',
  colReflow: 'Reflow',
  colTrigger: 'Trigger & invoker',

  attrLabels: {
    host: 'Host',
    extension: 'Extension',
    layout: 'Layout',
    unknown: 'Unknown',
  },
  kindLabels: {
    loaf: 'Long frame',
    interaction: 'Slow input',
  },

  emptySmooth: 'Running smoothly — no >80ms jank captured in this session.',
  emptyFiltered: 'No events match the current filter.',
  rpcOfflineHint: 'Background daemon bridge unavailable; showing in-page metrics only.',

  drawerTitle: 'Frame breakdown',
  drawerClose: 'Close',
  drawerBreakdownTitle: 'Time composition',
  drawerScriptPart: 'Script',
  drawerReflowPart: 'Forced reflow',
  drawerRenderPart: 'Style & paint',
  drawerOtherPart: 'Other',
  drawerScriptsTitle: 'Attributed scripts',
  drawerNoScripts: 'No script stack reported for this frame (likely style, layout, or GC).',
  drawerAdviceTitle: 'Diagnostic hint',
  drawerMetrics: {
    duration: 'Total duration',
    blocking: 'Blocking time',
    forcedLayout: 'Forced reflow',
    render: 'Render & paint',
    inputDelay: 'Input delay',
    attribution: 'Attribution',
  },
  drawerAdvice: {
    host: 'Triggered inside Antigravity host scripts (commonly WebSocket updates or large view transitions). Reloading long-lived windows can help if frequent.',
    extension: `Attributed to ${APP_META.displayName} runtime. Try toggling wallpaper blur, Chinese i18n, or pixel companion in Settings to isolate.`,
    layout:
      'Dominated by style recalculation or synchronous layout reflow. Check whether full-window wallpaper blur or very long transcripts are active.',
    unknown:
      'Could not map to a named script (possibly browser GC, cross-origin frame, or native compositor stall).',
  },

  hintBannerTag: 'Diagnostic',
  hintDetachedDom: (allNodes, visibleNodes) =>
    `Total Blink nodes (${formatPerfCount(allNodes)}) far exceed visible DOM (${formatPerfCount(visibleNodes)}); long sessions may accumulate detached nodes.`,
  hintHighListeners: (listeners) =>
    `Event listener count is elevated (${formatPerfCount(listeners)}); consider reloading the window if UI feels sluggish.`,
  hintHighRss: (rss) =>
    `Total Antigravity memory reached ${rss}; closing idle tabs or restarting may reclaim memory.`,
  hintHighHeap: (heap) =>
    `Renderer JS heap reached ${heap}; reloading the window can release retained session state.`,
  hintHighPluginRss: (rss) =>
    `${APP_META.displayName} daemon memory reached ${rss} (above ${formatPerfBytes(PERF_PLUGIN_HIGH_RSS_BYTES)} budget); check if a full usage scan just ran.`,
  hintHighFd: (total, maxProc) =>
    `Open file descriptors are elevated (${formatPerfCount(total)} total, peak single process ${formatPerfCount(maxProc)}); check for unclosed session handles.`,
  hintExtensionJank: (count) =>
    `${count} jank frames were attributed to ${APP_META.displayName}; check Settings if you notice stutter.`,
  hintForcedReflow: (count) =>
    `${count} frames contained heavy forced synchronous layout reflow.`,
  hintZombieWebviews: (count, dupCount) =>
    dupCount > 0
      ? `${count} background embedded webview(s) active (${dupCount} duplicate); run Silent purge to reclaim GPU & DOM memory.`
      : `${count} background embedded webview(s) active; run Silent purge to reclaim memory without reloading.`,
  hintEnableAutoGcCta: 'Enable idle GC',
  };
}

function buildZhPerfStrings(): PerfStrings {
  return {
  navLabel: '应用性能诊断',
  pageTitle: '应用性能诊断',
  statusLabels: {
    smooth: '流畅',
    busy: '偏忙',
    janky: '出现卡顿',
  },
  samplingLive: '实时采样（2s）',
  samplingPaused: '已暂停采样',
  samplingOffline: '离线降级（未连接后台服务）',
  btnPause: '暂停',
  btnResume: '继续',
  btnClear: '清空',
  btnCopyReport: '复制诊断报告',
  btnCopied: '已复制',
  btnGc: '无感释放',
  btnGcTitle: '清理后台僵尸网页、去重重复预览并触发多轮内存压力清扫，不刷新界面且不中断对话',
  btnGcRunning: '清理中…',
  btnGcFreed: (freed) => `已释放 ${freed}`,
  btnGcPurged: (purged, freed) =>
    freed ? `清理 ${purged} 个网页并释放 ${freed}` : `已清理 ${purged} 个后台网页`,
  btnGcDone: '已完成无感释放',
  btnGcOffline: '未连接后台',
  btnReload: '重载界面',
  btnReloadTitle: '先清理后台网页再重载当前窗口以释放图形与渲染缓存，后台语言服务保持运行',
  btnReloadRunning: '重载中…',
  btnReloadConfirm: '再次点击重载',
  btnReloadBlocked: (n) => (n > 0 ? `拦截：${n} 个会话运行中` : '拦截：存在活跃会话'),
  refreshTitle: '立即采样',
  closeTitle: '关闭',

  kpiJank: '近期卡顿',
  kpiJankSub: (host, ext, layout) => `宿主 ${host}${METRIC_GAP}扩展 ${ext}${METRIC_GAP}布局 ${layout}`,
  kpiPeakBlocking: '峰值阻塞',
  kpiPeakBlockingSub: (reflowMs, severe) =>
    severe > 0
      ? `严重卡顿 ${severe} 次${METRIC_GAP}强制重排 ${reflowMs} ms`
      : `最高强制重排 ${reflowMs} ms`,
  kpiMemory: '应用物理内存',
  kpiMemorySub: (jsHeap, embedder) => `JS 堆 ${jsHeap}${METRIC_GAP}Blink ${embedder}`,
  kpiMemoryLayersSub: (enginePct, rendererPct, pluginRss) =>
    `引擎 ${enginePct}%${METRIC_GAP}渲染 ${rendererPct}%${METRIC_GAP}插件 ${pluginRss}`,
  kpiMemoryJsOnlySub: (totalHeap) => `V8 已分配堆 ${totalHeap}`,
  kpiDom: 'DOM 与监听器',
  kpiDomFd: 'DOM 与文件句柄',
  kpiDomSub: (visible, listeners) => `可见 ${visible}${METRIC_GAP}${listeners} 监听`,
  kpiDomFdSub: (visible, listeners, maxProcFd) =>
    `可见 ${visible}${METRIC_GAP}${listeners} 监听${METRIC_GAP}单进程最高 ${maxProcFd} 个文件句柄`,
  kpiDomLocalSub: '仅统计可见 DOM（连接后台后显示全量离屏节点）',

  trendTitle: '实时趋势（约 2 分钟）',
  trendMemoryTab: '内存',
  trendCpuTab: '主线程',
  trendFdTab: '文件句柄',
  trendWaiting: '正在采集实时样本…',
  trendMemorySummary: (rss, heap) => `整机 ${rss}${METRIC_GAP}JS 堆 ${heap}`,
  trendMemoryEngineSummary: (rss, engineRss) => `总内存 ${rss}${METRIC_GAP}核心引擎 ${engineRss}`,
  trendCpuSummary: (busyPct, recalcRate) => `忙碌 ${busyPct}${METRIC_GAP}样式重算 ${recalcRate}/s`,
  trendFdSummary: (total, peak) => `已打开 ${total} 个句柄${METRIC_GAP}峰值 ${peak}`,
  trendFdUnavailable: '当前环境暂未获取到文件句柄样本，或正在采集首帧…',

  processTitle: '四层进程归因',
  processMeta: (count, cpuPct) => `${count} 个进程${METRIC_GAP}CPU ${cpuPct.toFixed(1)}%`,
  processFallbackTitle: '渲染进程内存构成',
  processFallbackMeta: '当前环境未提供系统进程列表',
  processEmpty: '等待首次进程快照…',
  roleLabels: {
    renderer: '渲染进程 (Renderer)',
    language_server: '语言服务',
    main: '主进程 (Main)',
    gpu: '图形进程 (GPU)',
    sidecar: 'Sidecar 进程',
    utility: '辅助进程 (Utility)',
    plugin: '本插件守护进程',
    other: '其他进程',
  },
  layerLabels: {
    engine: '核心引擎',
    renderer: '渲染窗口',
    main: '主程序与图形',
    plugin: '本插件守护',
  },
  layerSubs: {
    engine: 'language_server + sidecar',
    renderer: 'Electron 界面窗口与内嵌视图',
    main: 'Electron 主程序、GPU 与辅助进程',
    plugin: `${APP_META.appId} 本地守护进程`,
  },
  fdTitle: '文件打开数',
  fdShortLabel: '文件句柄',
  fdStatusLabels: {
    ok: '正常',
    warn: '偏高',
    err: '告急',
  },
  fdTotalMeta: (total, maxProc) => `共 ${total}${METRIC_GAP}单进程最高 ${maxProc}`,
  fdPartsSummary: (files, sockets, other) => `文件/库 ${files}${METRIC_GAP}套接字/管道 ${sockets}${METRIC_GAP}其他 ${other}`,
  fdLimitMeta: (limit) => `系统单进程上限 ${limit}`,
  fdUnavailable: '当前环境未提供句柄数',
  heapPartLabels: {
    v8Used: 'V8 JS 堆已用',
    embedder: 'Blink 引擎对象 (DOM)',
    backing: 'ArrayBuffer 缓冲',
    v8Reserve: 'V8 堆预留空间',
  },

  filterLabels: {
    all: '全部',
    severe: '严重 >200ms',
    host: '仅宿主',
    extension: '仅本扩展',
    reflow: '含重排',
  },
  eventsCount: (shown, total) => (shown === total ? `共 ${total} 条` : `显示 ${shown} / ${total} 条`),
  eventsFrozenHint: '查看期间已暂缓列表刷新',

  colTime: '时间',
  colSource: '归属',
  colKind: '类型',
  colDuration: '总耗时',
  colBlocking: '阻塞',
  colReflow: '重排',
  colTrigger: '触发源与回调',

  attrLabels: {
    host: '宿主',
    extension: '本扩展',
    layout: '布局',
    unknown: '未知',
  },
  kindLabels: {
    loaf: '长帧',
    interaction: '慢交互',
  },

  emptySmooth: '当前运行流畅，本次尚未捕获超过 80ms 的界面卡顿。',
  emptyFiltered: '当前筛选条件下暂无卡顿记录。',
  rpcOfflineHint: '后台守护通道暂不可用，当前仅展示页面内卡顿与堆内存指标。',

  drawerTitle: '卡顿帧拆解',
  drawerClose: '关闭',
  drawerBreakdownTitle: '耗时构成',
  drawerScriptPart: '脚本执行',
  drawerReflowPart: '强制重排',
  drawerRenderPart: '样式与绘制',
  drawerOtherPart: '其他开销',
  drawerScriptsTitle: '关联触发脚本',
  drawerNoScripts: '该帧未上报具名脚本，通常由样式计算、布局或垃圾回收触发。',
  drawerAdviceTitle: '排查建议',
  drawerMetrics: {
    duration: '总耗时',
    blocking: '阻塞时长',
    forcedLayout: '强制重排',
    render: '样式与绘制',
    inputDelay: '输入延迟',
    attribution: '归属来源',
  },
  drawerAdvice: {
    host: '卡顿来自 Antigravity 原生脚本（常见于流式消息更新或长会话切换），若持续发卡可尝试重载窗口。',
    extension: `卡顿归因于 ${APP_META.displayName} 注入脚本，可在设置页排查自定义壁纸模糊、中文翻译或像素宠物开关。`,
    layout:
      '该帧主要消耗在样式重算或强制同步重排，可排查是否开启全窗口壁纸模糊或当前对话历史过长。',
    unknown: '未定位到具名脚本，可能由浏览器垃圾回收、跨源帧或底层合成阻塞引起。',
  },

  hintBannerTag: '诊断提示',
  hintDetachedDom: (allNodes, visibleNodes) =>
    `全量 Blink 节点数（${formatPerfCount(allNodes)}）显著高于当前可见 DOM（${formatPerfCount(visibleNodes)}），长时运行可能累积离屏节点。`,
  hintHighListeners: (listeners) =>
    `事件监听器数量偏高（${formatPerfCount(listeners)}），若体感变慢建议重载窗口释放。`,
  hintHighRss: (rss) => `Antigravity 整机内存占用已达 ${rss}，关闭闲置标签或重启可释放内存。`,
  hintHighHeap: (heap) => `渲染进程 JS 堆已达 ${heap}，重载窗口可清理常驻会话缓存。`,
  hintHighPluginRss: (rss) =>
    `本插件守护进程当前占 ${rss}（超过 ${formatPerfBytes(PERF_PLUGIN_HIGH_RSS_BYTES)} 提醒线），可检查是否刚触发全量调用日志扫描。`,
  hintHighFd: (total, maxProc) =>
    `文件打开数偏高（总计 ${formatPerfCount(total)}，单进程最高 ${formatPerfCount(maxProc)}），建议排查未释放会话或文件句柄。`,
  hintExtensionJank: (count) =>
    `检测到 ${count} 次卡顿归因于本扩展脚本，可按需在设置页关闭部分视觉特效验证。`,
  hintForcedReflow: (count) => `捕获到 ${count} 次较重的强制同步重排，可能影响滚动与点击跟手度。`,
  hintZombieWebviews: (count, dupCount) =>
    dupCount > 0
      ? `后台驻留 ${count} 个内嵌网页（含 ${dupCount} 个重复副本），点击无感释放可回收显存与离屏节点。`
      : `后台驻留 ${count} 个内嵌网页，点击无感释放可在不中断会话的前提下回收内存。`,
  hintEnableAutoGcCta: '开启空闲回收',
  };
}

let cachedEnPerfStrings: PerfStrings | null = null;
let cachedZhPerfStrings: PerfStrings | null = null;

export function getPerfStrings(locale: PerfLocale): PerfStrings {
  if (locale === 'zh') {
    return (cachedZhPerfStrings ??= buildZhPerfStrings());
  }
  return (cachedEnPerfStrings ??= buildEnPerfStrings());
}
