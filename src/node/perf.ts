import { execFile } from 'node:child_process';
import {
  aggregateProcessRows,
  classifyAntigravityProcessRole,
  computeMetricsDelta,
  parsePosixProcessList,
  type ParsedProcessRow,
  type PerfBackendSnapshot,
  type PerfDomCounters,
  type PerfGcResult,
  type PerfHeapUsage,
  type PerfProcessTreeSnapshot,
  type RawMetricSample,
} from '../shared/perf.ts';

export interface CdpTargetPerfSample {
  targetId: string;
  domCounters: PerfDomCounters | null;
  heapUsage: PerfHeapUsage | null;
  metrics: Record<string, number> | null;
}

export interface AppPerfCollectorOptions {
  sampleTargetCdp: (targetId?: string) => Promise<CdpTargetPerfSample | null>;
  disableTargetCdp: (targetId?: string) => Promise<void>;
  runTargetGc?: (targetId?: string) => Promise<PerfGcResult>;
  sampleProcesses?: () => Promise<PerfProcessTreeSnapshot | null>;
  platform?: NodeJS.Platform;
  now?: () => number;
}

export interface AppPerfCollector {
  snapshot(targetId?: string): Promise<PerfBackendSnapshot>;
  stop(targetId?: string): Promise<{ ok: boolean }>;
  gc(targetId?: string): Promise<PerfGcResult>;
  dispose(): void;
}

const PROCESS_CACHE_TTL_MS = 1_500;
const AUTO_DISABLE_IDLE_MS = 10_000;
const PS_TIMEOUT_MS = 2_500;

function runExecFile(cmd: string, args: string[], timeoutMs = PS_TIMEOUT_MS): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
      (err, stdout) => {
        if (err) {
          reject(err);
          return;
        }
        resolve(String(stdout || ''));
      }
    );
  });
}

async function sampleOsProcessTree(platform: NodeJS.Platform): Promise<PerfProcessTreeSnapshot> {
  if (platform === 'darwin' || platform === 'linux') {
    try {
      const stdout = await runExecFile('ps', ['-Ao', 'pid,ppid,%cpu,rss,args']);
      return parsePosixProcessList(stdout);
    } catch {
      return aggregateProcessRows([], false);
    }
  }

  if (platform === 'win32') {
    try {
      const script =
        'Get-CimInstance Win32_Process | Where-Object { $_.Name -match "Antigravity|language_server" -or $_.CommandLine -match "Antigravity" } | ' +
        'Select-Object WorkingSetSize,CommandLine | ConvertTo-Json -Compress';
      const stdout = await runExecFile('powershell.exe', [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        script,
      ]);
      const raw = stdout.trim();
      if (!raw) return aggregateProcessRows([], true);
      const parsed = JSON.parse(raw) as unknown;
      const list = Array.isArray(parsed) ? parsed : [parsed];
      const rows: ParsedProcessRow[] = [];
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as { WorkingSetSize?: unknown; CommandLine?: unknown };
        const cmd = typeof rec.CommandLine === 'string' ? rec.CommandLine : '';
        const role = classifyAntigravityProcessRole(cmd);
        if (!role) continue;
        const rss = Number(rec.WorkingSetSize);
        rows.push({
          role,
          rssBytes: Number.isFinite(rss) && rss > 0 ? Math.round(rss) : 0,
          cpuPct: 0,
        });
      }
      return aggregateProcessRows(rows, true);
    } catch {
      return aggregateProcessRows([], false);
    }
  }

  return aggregateProcessRows([], false);
}

/**
 * On-demand daemon collector for Chromium CDP DOM/heap/perf deltas and OS process tree metrics.
 * Guarantees automatic CDP Performance.disable cleanup if the renderer stops polling unexpectedly.
 */
export function createAppPerfCollector(options: AppPerfCollectorOptions): AppPerfCollector {
  const platform = options.platform ?? process.platform;
  const nowFn = options.now ?? (() => Date.now());
  const sampleProcessesFn = options.sampleProcesses ?? (() => sampleOsProcessTree(platform));

  const prevMetricSamples = new Map<string, RawMetricSample>();
  const idleTimers = new Map<string, ReturnType<typeof setTimeout>>();

  let cachedProcTree: PerfProcessTreeSnapshot | null = null;
  let cachedProcAtMs = 0;
  let inFlightProc: Promise<PerfProcessTreeSnapshot | null> | null = null;
  let gcInFlight = false;

  const clearIdleTimer = (key: string): void => {
    const t = idleTimers.get(key);
    if (t) {
      clearTimeout(t);
      idleTimers.delete(key);
    }
  };

  const armIdleDisable = (targetId: string): void => {
    clearIdleTimer(targetId);
    const timer = setTimeout(() => {
      idleTimers.delete(targetId);
      prevMetricSamples.delete(targetId);
      void options.disableTargetCdp(targetId).catch(() => {});
    }, AUTO_DISABLE_IDLE_MS);
    if (typeof timer.unref === 'function') timer.unref();
    idleTimers.set(targetId, timer);
  };

  const readProcessTreeCached = async (nowMs: number): Promise<PerfProcessTreeSnapshot | null> => {
    if (cachedProcTree && nowMs - cachedProcAtMs < PROCESS_CACHE_TTL_MS) {
      return cachedProcTree;
    }
    if (!inFlightProc) {
      inFlightProc = sampleProcessesFn()
        .then((snap) => {
          cachedProcTree = snap;
          cachedProcAtMs = nowFn();
          return snap;
        })
        .catch(() => aggregateProcessRows([], false))
        .finally(() => {
          inFlightProc = null;
        });
    }
    return inFlightProc;
  };

  return {
    async snapshot(targetId?: string): Promise<PerfBackendSnapshot> {
      const sampledAtMs = nowFn();
      const [cdpSample, procTree] = await Promise.all([
        options.sampleTargetCdp(targetId).catch(() => null),
        readProcessTreeCached(sampledAtMs),
      ]);

      let metricsDelta = null;
      if (cdpSample) {
        const key = cdpSample.targetId || targetId || '__default__';
        armIdleDisable(key);
        if (cdpSample.metrics) {
          const curSample: RawMetricSample = { sampledAtMs, metrics: cdpSample.metrics };
          metricsDelta = computeMetricsDelta(prevMetricSamples.get(key) ?? null, curSample);
          prevMetricSamples.set(key, curSample);
        }
      }

      const ok = Boolean(cdpSample || procTree?.supported);
      return {
        ok,
        sampledAtMs,
        domCounters: cdpSample?.domCounters ?? null,
        heapUsage: cdpSample?.heapUsage ?? null,
        metricsDelta,
        processTree: procTree,
        ...(ok ? {} : { error: 'Performance metrics unavailable' }),
      };
    },

    async stop(targetId?: string): Promise<{ ok: boolean }> {
      if (targetId) {
        clearIdleTimer(targetId);
        prevMetricSamples.delete(targetId);
      } else {
        for (const key of Array.from(idleTimers.keys())) {
          clearIdleTimer(key);
        }
        prevMetricSamples.clear();
      }
      await options.disableTargetCdp(targetId).catch(() => {});
      return { ok: true };
    },

    async gc(targetId?: string): Promise<PerfGcResult> {
      if (!options.runTargetGc) {
        return {
          ok: false,
          beforeUsedBytes: null,
          afterUsedBytes: null,
          freedBytes: null,
          error: 'GC is unavailable',
        };
      }
      if (gcInFlight) {
        return {
          ok: false,
          beforeUsedBytes: null,
          afterUsedBytes: null,
          freedBytes: null,
          error: 'GC already in progress',
        };
      }
      gcInFlight = true;
      try {
        return await options.runTargetGc(targetId);
      } finally {
        gcInFlight = false;
      }
    },

    dispose(): void {
      for (const key of Array.from(idleTimers.keys())) {
        clearIdleTimer(key);
      }
      prevMetricSamples.clear();
    },
  };
}
