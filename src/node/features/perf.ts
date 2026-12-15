import { execFile } from 'node:child_process';
import { readdir, readFile, readlink } from 'node:fs/promises';
import {
  aggregateProcessRows,
  classifyAntigravityProcessRole,
  computeMetricsDelta,
  extractAntigravityProcessPids,
  extractSanitizedProcessLabel,
  parseLsofFdOutput,
  parsePosixProcessList,
  type ParsedProcessRow,
  type PerfBackendSnapshot,
  type PerfClosableWebviewsSummary,
  type PerfDomCounters,
  type PerfGcRequest,
  type PerfGcResult,
  type PerfHeapUsage,
  type PerfProcessTreeSnapshot,
  type PerfReloadUiRequest,
  type PerfReloadUiResult,
  type PidFdSample,
  type RawMetricSample,
} from '../../shared/features/perf.ts';

export interface CdpTargetPerfSample {
  targetId: string;
  domCounters: PerfDomCounters | null;
  heapUsage: PerfHeapUsage | null;
  metrics: Record<string, number> | null;
  closableWebviews?: PerfClosableWebviewsSummary | null;
}

export interface AppPerfCollectorOptions {
  sampleTargetCdp: (targetId?: string) => Promise<CdpTargetPerfSample | null>;
  disableTargetCdp: (targetId?: string) => Promise<void>;
  runTargetGc?: (targetId?: string, req?: PerfGcRequest) => Promise<PerfGcResult>;
  reloadTargetUi?: (targetId?: string, req?: PerfReloadUiRequest) => Promise<PerfReloadUiResult>;
  sampleProcesses?: () => Promise<PerfProcessTreeSnapshot | null>;
  platform?: NodeJS.Platform;
  now?: () => number;
}

export interface AppPerfCollector {
  snapshot(targetId?: string): Promise<PerfBackendSnapshot>;
  stop(targetId?: string): Promise<{ ok: boolean }>;
  gc(targetId?: string, req?: PerfGcRequest): Promise<PerfGcResult>;
  reloadUi(targetId?: string, req?: PerfReloadUiRequest): Promise<PerfReloadUiResult>;
  dispose(): void;
}

const PROCESS_CACHE_TTL_MS = 1_500;
const FD_CACHE_TTL_MS = 6_000;
const AUTO_DISABLE_IDLE_MS = 10_000;
const PS_TIMEOUT_MS = 2_500;
const FD_TIMEOUT_MS = 2_500;

let cachedDarwinFdLimit: number | null = null;
let cachedFdKey = '';
let cachedFdAtMs = 0;
let cachedFdSample: { fdByPid: Map<number, PidFdSample> | null; fdLimit: number | null } | null = null;

function runExecFile(
  cmd: string,
  args: string[],
  timeoutMs = PS_TIMEOUT_MS,
  maxBuffer = 4 * 1024 * 1024
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      cmd,
      args,
      { timeout: timeoutMs, maxBuffer, windowsHide: true },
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

async function readDarwinFdLimit(): Promise<number | null> {
  if (cachedDarwinFdLimit !== null) return cachedDarwinFdLimit;
  try {
    const out = await runExecFile('sysctl', ['-n', 'kern.maxfilesperproc'], 1_000, 64 * 1024);
    const n = Number(out.trim());
    if (Number.isFinite(n) && n > 0) {
      cachedDarwinFdLimit = Math.round(n);
      return cachedDarwinFdLimit;
    }
    return null;
  } catch {
    return null;
  }
}

async function sampleDarwinFdCounts(
  pids: readonly number[]
): Promise<{ fdByPid: Map<number, PidFdSample> | null; fdLimit: number | null }> {
  if (pids.length === 0) {
    return { fdByPid: null, fdLimit: null };
  }
  const [lsofResult, fdLimit] = await Promise.all([
    runExecFile(
      'lsof',
      ['-nP', '-a', '-d', '0-2147483647', '-p', pids.join(','), '-F', 'pft'],
      FD_TIMEOUT_MS,
      16 * 1024 * 1024
    )
      .then((out) => parseLsofFdOutput(out))
      .catch(() => null),
    readDarwinFdLimit(),
  ]);
  return { fdByPid: lsofResult, fdLimit };
}

async function sampleLinuxFdCounts(
  pids: readonly number[]
): Promise<{ fdByPid: Map<number, PidFdSample> | null; fdLimit: number | null }> {
  if (pids.length === 0) {
    return { fdByPid: null, fdLimit: null };
  }
  const fdByPid = new Map<number, PidFdSample>();
  let fdLimit: number | null = null;

  await Promise.all(
    pids.map(async (pid) => {
      try {
        const entries = await readdir(`/proc/${pid}/fd`);
        const sample: PidFdSample = { total: entries.length, files: 0, sockets: 0, other: 0 };
        const maxInspect = Math.min(entries.length, 512);
        const batchSize = 32;
        for (let i = 0; i < maxInspect; i += batchSize) {
          await Promise.all(
            entries.slice(i, Math.min(maxInspect, i + batchSize)).map(async (entry) => {
              try {
                const target = await readlink(`/proc/${pid}/fd/${entry}`);
                if (
                  target.startsWith('socket:') ||
                  target.startsWith('pipe:') ||
                  target.startsWith('anon_inode:')
                ) {
                  sample.sockets += 1;
                } else if (target.startsWith('/')) {
                  sample.files += 1;
                } else {
                  sample.other += 1;
                }
              } catch {
                sample.other += 1;
              }
            })
          );
        }
        if (entries.length > maxInspect) {
          sample.other += entries.length - maxInspect;
        }
        fdByPid.set(pid, sample);

        if (fdLimit === null) {
          try {
            const limits = await readFile(`/proc/${pid}/limits`, 'utf8');
            const m = limits.match(/^Max open files\s+(\d+)/m);
            if (m) {
              const n = Number(m[1]);
              if (Number.isFinite(n) && n > 0) fdLimit = Math.round(n);
            }
          } catch {
            // Ignore unreadable limits file.
          }
        }
      } catch {
        // Process exited or lacks permission; skip cleanly.
      }
    })
  );

  return { fdByPid: fdByPid.size > 0 ? fdByPid : null, fdLimit };
}

async function sampleOsProcessTree(platform: NodeJS.Platform): Promise<PerfProcessTreeSnapshot> {
  if (platform === 'darwin' || platform === 'linux') {
    try {
      const stdout = await runExecFile('ps', ['-Ao', 'pid,ppid,%cpu,rss,args']);
      const pids = extractAntigravityProcessPids(stdout, process.pid);
      if (pids.length === 0) {
        return parsePosixProcessList(stdout, { pluginPid: process.pid });
      }

      const pidKey = `${platform}:${pids.slice().sort((a, b) => a - b).join(',')}`;
      const nowMs = Date.now();
      let fdResult: { fdByPid: Map<number, PidFdSample> | null; fdLimit: number | null };
      if (cachedFdSample && cachedFdKey === pidKey && nowMs - cachedFdAtMs < FD_CACHE_TTL_MS) {
        fdResult = cachedFdSample;
      } else {
        fdResult =
          platform === 'darwin'
            ? await sampleDarwinFdCounts(pids)
            : await sampleLinuxFdCounts(pids);
        cachedFdKey = pidKey;
        cachedFdAtMs = Date.now();
        cachedFdSample = fdResult;
      }
      return parsePosixProcessList(stdout, {
        pluginPid: process.pid,
        fdByPid: fdResult.fdByPid,
        fdLimit: fdResult.fdLimit,
      });
    } catch {
      return aggregateProcessRows([], false);
    }
  }

  if (platform === 'win32') {
    try {
      const selfPid = process.pid;
      const script =
        `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -eq ${selfPid} -or $_.Name -match "Antigravity|language_server" -or $_.CommandLine -match "Antigravity" } | ` +
        'Select-Object ProcessId,WorkingSetSize,HandleCount,CommandLine | ConvertTo-Json -Compress';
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
        const rec = item as {
          ProcessId?: unknown;
          WorkingSetSize?: unknown;
          HandleCount?: unknown;
          CommandLine?: unknown;
        };
        const pid = Number(rec.ProcessId);
        const cmd = typeof rec.CommandLine === 'string' ? rec.CommandLine : '';
        const role = classifyAntigravityProcessRole(cmd, {
          pid: Number.isInteger(pid) && pid > 0 ? pid : undefined,
          pluginPid: selfPid,
        });
        if (!role) continue;
        const rss = Number(rec.WorkingSetSize);
        const handles = Number(rec.HandleCount);
        rows.push({
          pid: Number.isInteger(pid) && pid > 0 ? pid : null,
          role,
          label: extractSanitizedProcessLabel(cmd, role),
          rssBytes: Number.isFinite(rss) && rss > 0 ? Math.round(rss) : 0,
          cpuPct: 0,
          fdCount: Number.isFinite(handles) && handles >= 0 ? Math.round(handles) : null,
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
  let reloadInFlight = false;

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
        closableWebviews: cdpSample?.closableWebviews ?? null,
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

    async gc(targetId?: string, req?: PerfGcRequest): Promise<PerfGcResult> {
      if (!options.runTargetGc) {
        return {
          ok: false,
          beforeUsedBytes: null,
          afterUsedBytes: null,
          freedBytes: null,
          error: 'GC is unavailable',
        };
      }
      if (gcInFlight || reloadInFlight) {
        return {
          ok: false,
          beforeUsedBytes: null,
          afterUsedBytes: null,
          freedBytes: null,
          error: reloadInFlight ? 'UI reload already in progress' : 'GC already in progress',
        };
      }
      gcInFlight = true;
      try {
        return await options.runTargetGc(targetId, req);
      } finally {
        gcInFlight = false;
      }
    },

    async reloadUi(targetId?: string, req?: PerfReloadUiRequest): Promise<PerfReloadUiResult> {
      if (!options.reloadTargetUi) {
        return {
          ok: false,
          purgedWebviews: 0,
          reloadedTargets: 0,
          error: 'UI reload is unavailable',
        };
      }
      if (reloadInFlight || gcInFlight) {
        return {
          ok: false,
          purgedWebviews: 0,
          reloadedTargets: 0,
          error: reloadInFlight ? 'UI reload already in progress' : 'GC already in progress',
        };
      }
      reloadInFlight = true;
      try {
        return await options.reloadTargetUi(targetId, req);
      } finally {
        reloadInFlight = false;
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
