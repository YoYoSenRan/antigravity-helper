import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP_META, type AppIdentity } from '../../shared/core/meta.ts';
import { resolveGoMemLimitEnv, resolveUiLocale, type ThemeConfig } from '../../shared/core/config.ts';
import type { ResolvedPaths } from '../core/paths.ts';

const POLLUTING_EXACT_ENV_KEYS = new Set([
  'ELECTRON_RUN_AS_NODE',
  'ELECTRON_NO_ATTACH_CONSOLE',
  'ELECTRON_ENABLE_LOGGING',
  'ELECTRON_FORCE_IS_PACKAGED',
  'NODE_OPTIONS',
  'NODE_PATH',
  'NODE_USE_ENV_PROXY',
  'PORT',
]);

const POLLUTING_ENV_PREFIXES = ['ANTIGRAVITY_', 'AGY_', 'ELECTRON_'];

/**
 * Strips sidecar/Electron/Node pollution variables from a parent environment before spawning
 * Antigravity, and optionally injects GOMEMLIMIT/GOGC to cap language_server Go heap growth.
 */
export function buildCleanHostEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  options?: { goMemLimitGb?: number; platform?: NodeJS.Platform }
): NodeJS.ProcessEnv {
  const platform = options?.platform ?? process.platform;
  const clean: NodeJS.ProcessEnv = {};
  for (const [key, val] of Object.entries(baseEnv)) {
    if (val === undefined) continue;
    const upper = key.toUpperCase();
    if (POLLUTING_EXACT_ENV_KEYS.has(upper)) continue;
    if (POLLUTING_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))) continue;
    clean[key] = val;
  }

  const goEnv = resolveGoMemLimitEnv(options?.goMemLimitGb ?? 0);
  if (goEnv) {
    clean.GOMEMLIMIT = goEnv.gomemlimit;
    clean.GOGC = goEnv.gogc;
  }

  if (platform !== 'win32') {
    const curPath = String(clean.PATH || '');
    const sysFallback = '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin';
    if (!curPath) {
      clean.PATH = sysFallback;
    } else if (!curPath.includes('/usr/bin')) {
      clean.PATH = `${curPath}:${sysFallback}`;
    }
  }
  return clean;
}

export interface HostProcessInfo {
  pid: number;
  elapsedSec: number;
  appPath: string;
  exePath: string;
  hasCdpFlag: boolean;
  hasUpdatedFlag: boolean;
}

export interface SystemBootStamp {
  bootId?: string;
  bootTimeSec?: number;
}

export interface RelaunchGuardState extends SystemBootStamp {
  lastRelaunchAtMs?: number;
  lastAttachedAtMs?: number;
  lastOldPid?: number;
  reason?: string;
  handledPids?: number[];
}

const DEFAULT_COLD_START_WINDOW_SEC = 12;
const UPDATED_COLD_START_WINDOW_SEC = 25;
const BOOT_INITIAL_COLD_START_WINDOW_SEC = 30;
const SYSTEM_BOOT_GRACE_UPTIME_SEC = 120;
const BOOT_TIME_TOLERANCE_SEC = 60;

let cachedBootStamp: SystemBootStamp | null = null;

/**
 * Parses the epoch boot timestamp (`sec`) from macOS `sysctl -n kern.boottime`.
 */
export function parseMacBootTimeSec(raw: string): number | null {
  const m = String(raw || '').match(/\bsec\s*=\s*(\d+)/);
  if (!m) return null;
  const sec = Number.parseInt(m[1], 10);
  return Number.isFinite(sec) && sec > 0 ? sec : null;
}

/**
 * Returns the cached boot identity for the current OS session (read once per daemon lifetime so
 * sleep/NTP drift cannot flush guard state while running).
 */
export function getSystemBootStamp(platform: NodeJS.Platform = process.platform): SystemBootStamp {
  if (platform === process.platform && cachedBootStamp) {
    return cachedBootStamp;
  }
  let stamp: SystemBootStamp | null = null;
  if (platform === 'darwin') {
    try {
      const res = spawnSync('sysctl', ['-n', 'kern.boottime'], {
        encoding: 'utf8',
        timeout: 1000,
      });
      const sec = res.status === 0 ? parseMacBootTimeSec(String(res.stdout || '')) : null;
      if (sec !== null) stamp = { bootTimeSec: sec };
    } catch {
      // Fall back to wall clock minus uptime below.
    }
  } else if (platform === 'linux') {
    try {
      const bootId = fs.readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
      if (bootId) stamp = { bootId };
    } catch {
      // Fall back to wall clock minus uptime below.
    }
  }
  if (!stamp) {
    stamp = { bootTimeSec: Math.round(Date.now() / 1000 - os.uptime()) };
  }
  if (platform === process.platform) {
    cachedBootStamp = stamp;
  }
  return stamp;
}

export function isSameBootSession(guard: RelaunchGuardState, current: SystemBootStamp): boolean {
  if (current.bootId) {
    return typeof guard.bootId === 'string' && guard.bootId === current.bootId;
  }
  if (typeof current.bootTimeSec === 'number' && Number.isFinite(current.bootTimeSec)) {
    return (
      typeof guard.bootTimeSec === 'number' &&
      Number.isFinite(guard.bootTimeSec) &&
      Math.abs(guard.bootTimeSec - current.bootTimeSec) <= BOOT_TIME_TOLERANCE_SEC
    );
  }
  return false;
}

/**
 * Drops stale PID/cooldown state persisted before the latest OS reboot and stamps the current boot.
 */
export function normalizeGuardForBoot(
  guard: RelaunchGuardState,
  current: SystemBootStamp
): RelaunchGuardState {
  if (!isSameBootSession(guard, current)) {
    return { ...current };
  }
  return { ...guard, ...current };
}

export function resolveColdStartMaxWindowSec(
  proc: Pick<HostProcessInfo, 'hasUpdatedFlag'>,
  isBootInitialScan = false
): number {
  const base = proc.hasUpdatedFlag ? UPDATED_COLD_START_WINDOW_SEC : DEFAULT_COLD_START_WINDOW_SEC;
  return isBootInitialScan ? Math.max(base, BOOT_INITIAL_COLD_START_WINDOW_SEC) : base;
}

export interface ColdStartDecision {
  action: 'skip' | 'exempt' | 'relaunch';
  reason: string;
  maxWindowSec?: number;
  cooldownMs?: number;
}

export interface ActiveWalFile {
  file: string;
  ageMs: number;
  bytes: number;
}

export interface LauncherSetupResult {
  platform: NodeJS.Platform;
  mode: 'cold-start-relay' | 'mac-launcher-app' | 'linux-desktop' | 'win-lnk' | 'unsupported';
  createdOrPatched: string[];
  removed: string[];
}

export interface SafeRelaunchResult {
  ok: boolean;
  blockedByActiveSession?: boolean;
  activeWals?: ActiveWalFile[];
  stoppedPids: number[];
  launchedTarget: string | null;
  error?: string;
}

const NON_HOST_CMD_RE =
  /--type=|--crashpad|--utility-sub-type=|--import=|sidecar_sdk|--ms-enable-electron-run-as-node/i;

export function sleepSync(ms: number): void {
  if (!Number.isFinite(ms) || ms <= 0) return;
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.round(ms));
  } catch {
    // Fallback no-op if SharedArrayBuffer is unavailable.
  }
}

export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && typeof err === 'object' && 'code' in err && err.code === 'EPERM');
  }
}

/**
 * Parses POSIX ps `etime` strings ([[DD-]HH:]MM:SS) into elapsed seconds.
 */
export function parsePosixEtimeSeconds(raw: string): number {
  const s = String(raw || '').trim();
  if (!s) return Infinity;
  let days = 0;
  let rest = s;
  const dashIdx = s.indexOf('-');
  if (dashIdx !== -1) {
    days = Number.parseInt(s.slice(0, dashIdx), 10);
    if (!Number.isFinite(days)) return Infinity;
    rest = s.slice(dashIdx + 1);
  }
  const parts = rest.split(':').map((p) => Number.parseInt(p, 10));
  if (parts.some((n) => !Number.isFinite(n))) return Infinity;
  if (parts.length === 3) return days * 86400 + parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return days * 86400 + parts[0] * 60 + parts[1];
  if (parts.length === 1) return days * 86400 + parts[0];
  return Infinity;
}

/**
 * Checks whether any Antigravity conversation WAL was actively written within `windowSec`.
 * Ignores freshly cold-starting processes (< 4s) whose recent WAL mtime comes from the prior shutdown.
 */
export function findActiveConversationWals(
  conversationsDir: string,
  options?: { windowSec?: number; procElapsedSec?: number; nowMs?: number }
): ActiveWalFile[] {
  if (!conversationsDir || !fs.existsSync(conversationsDir)) return [];
  const windowSec = options?.windowSec ?? 15;
  const procElapsedSec = options?.procElapsedSec ?? Infinity;
  const nowMs = options?.nowMs ?? Date.now();

  if (Number.isFinite(procElapsedSec) && procElapsedSec < 4) return [];

  const windowMs = windowSec * 1000;
  const procStartMs = Number.isFinite(procElapsedSec) ? nowMs - procElapsedSec * 1000 : 0;
  const active: ActiveWalFile[] = [];

  try {
    for (const name of fs.readdirSync(conversationsDir)) {
      if (!name.endsWith('.db-wal')) continue;
      const st = fs.statSync(path.join(conversationsDir, name), { throwIfNoEntry: false });
      if (!st || st.size <= 4096) continue;
      const ageMs = nowMs - st.mtimeMs;
      if (ageMs < 0 || ageMs >= windowMs) continue;
      if (procStartMs > 0 && st.mtimeMs <= procStartMs + 2500) continue;
      active.push({ file: name, ageMs: Math.round(ageMs), bytes: st.size });
    }
  } catch {
    // Ignore unreadable conversation directory.
  }

  return active;
}

/**
 * Pure decision function for cold-start CDP auto-relaunch.
 * Only relaunches an unflagged Antigravity host during its initial cold-start window when idle.
 */
export function evaluateColdStartDecision(params: {
  proc: HostProcessInfo | null;
  hasActivePort: boolean;
  hasActiveWal: boolean;
  guard: RelaunchGuardState;
  nowMs?: number;
  isIgnored?: boolean;
  isBootInitialScan?: boolean;
}): ColdStartDecision {
  const {
    proc,
    hasActivePort,
    hasActiveWal,
    guard,
    isIgnored = false,
    isBootInitialScan = false,
  } = params;
  const nowMs = params.nowMs ?? Date.now();

  if (!proc || proc.hasCdpFlag || isIgnored || hasActivePort) {
    return { action: 'skip', reason: 'already-ready-or-ignored' };
  }

  const maxWindowSec = resolveColdStartMaxWindowSec(proc, isBootInitialScan);
  if (!Number.isFinite(proc.elapsedSec) || proc.elapsedSec > maxWindowSec) {
    return { action: 'exempt', reason: 'uptime-exceeded', maxWindowSec };
  }

  if (hasActiveWal) {
    return { action: 'exempt', reason: 'active-wal-write' };
  }

  const handledPids = Array.isArray(guard.handledPids)
    ? guard.handledPids.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : [];
  if (handledPids.includes(proc.pid)) {
    return { action: 'exempt', reason: 'pid-already-handled' };
  }

  const lastAt = Number(guard.lastRelaunchAtMs) || 0;
  const lastAttachedAt = Number(guard.lastAttachedAtMs) || 0;
  const prevSucceeded = lastAt > 0 && lastAttachedAt >= lastAt;
  const cooldownMs = prevSucceeded ? 3_000 : 60_000;

  if (lastAt > 0 && nowMs - lastAt < cooldownMs) {
    return { action: 'exempt', reason: 'cooldown-active', cooldownMs };
  }

  return {
    action: 'relaunch',
    reason: proc.hasUpdatedFlag ? 'cold-start-post-update' : 'cold-start-unflagged',
  };
}

export function findAntigravityAppPath(
  homeDir = os.homedir(),
  platform: NodeJS.Platform = process.platform
): string | null {
  if (platform === 'darwin') {
    const candidates = [
      '/Applications/Antigravity.app',
      path.join(homeDir, 'Applications', 'Antigravity.app'),
    ];
    return candidates.find((p) => fs.existsSync(p)) ?? null;
  }

  if (platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(homeDir, 'AppData', 'Local');
    const progFiles = process.env.ProgramFiles || 'C:\\Program Files';
    const progFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const candidates = [
      path.join(localAppData, 'Programs', 'Antigravity', 'Antigravity.exe'),
      path.join(progFiles, 'Antigravity', 'Antigravity.exe'),
      path.join(progFilesX86, 'Antigravity', 'Antigravity.exe'),
    ];
    return candidates.find((p) => fs.existsSync(p)) ?? null;
  }

  const candidates = [
    '/usr/bin/antigravity',
    '/usr/local/bin/antigravity',
    '/opt/Antigravity/antigravity',
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

function encodePowerShellUtf16(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

function sleepAsync(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
  });
}

function runCommandAsync(
  command: string,
  args: readonly string[],
  options?: { timeout?: number; ignoreStdio?: boolean; windowsHide?: boolean }
): Promise<{ status: number | null; stdout: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (status: number | null, stdout: string) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ status, stdout });
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, [...args], {
        windowsHide: options?.windowsHide ?? true,
        stdio: options?.ignoreStdio ? 'ignore' : ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      finish(null, '');
      return;
    }
    let stdout = '';
    if (!options?.ignoreStdio && child.stdout) {
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (chunk: string) => {
        if (stdout.length < 2 * 1024 * 1024) stdout += chunk;
      });
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGTERM');
      } catch {}
      finish(null, stdout);
    }, options?.timeout ?? 8000);
    timer.unref?.();
    child.once('error', () => finish(null, stdout));
    child.once('close', (code) => finish(code, stdout));
  });
}

function runPowerShellAsync(
  script: string,
  options?: { timeout?: number; ignoreStdio?: boolean }
): Promise<{ status: number | null; stdout: string }> {
  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-EncodedCommand',
    encodePowerShellUtf16(script),
  ];
  return runCommandAsync('powershell', args, {
    timeout: options?.timeout ?? 8000,
    ignoreStdio: options?.ignoreStdio,
    windowsHide: true,
  });
}

function parseProbeOutput(
  stdout: string,
  platform: NodeJS.Platform
): HostProcessInfo[] {
  if (!stdout) return [];
  if (platform === 'darwin') {
    const found: HostProcessInfo[] = [];
    for (const line of stdout.split(/\r?\n/)) {
      const m = line.trim().match(/^(\d+)\s+(\S+)\s+(.+)$/);
      if (!m) continue;
      const pid = Number.parseInt(m[1], 10);
      const etimeRaw = m[2];
      const cmd = m[3];
      if (!pid || NON_HOST_CMD_RE.test(cmd) || /Helper(?:\s|\.|\/)/i.test(cmd)) continue;
      const appMatch = cmd.match(/^(\S.*?\/Antigravity\.app)\/Contents\/MacOS\/Antigravity(?:\s|$)/);
      if (!appMatch) continue;
      const appPath = appMatch[1];
      found.push({
        pid,
        elapsedSec: parsePosixEtimeSeconds(etimeRaw),
        appPath,
        exePath: `${appPath}/Contents/MacOS/Antigravity`,
        hasCdpFlag: /--remote-debugging-port(?:=|\s|$)/.test(cmd),
        hasUpdatedFlag: /--updated(?:\s|$)/.test(cmd),
      });
    }
    return found;
  }
  if (platform === 'linux') {
    const found: HostProcessInfo[] = [];
    for (const line of stdout.split(/\r?\n/)) {
      const m = line.trim().match(/^(\d+)\s+(\S+)\s+(.+)$/);
      if (!m) continue;
      const pid = Number.parseInt(m[1], 10);
      const etimeRaw = m[2];
      const cmd = m[3];
      if (!pid || NON_HOST_CMD_RE.test(cmd) || /daemon\.mjs|cli\.mjs/i.test(cmd)) continue;
      const binMatch = cmd.match(/^(\/\S*\/antigravity)(?:\s|$)/i);
      if (!binMatch) continue;
      found.push({
        pid,
        elapsedSec: parsePosixEtimeSeconds(etimeRaw),
        appPath: '',
        exePath: binMatch[1],
        hasCdpFlag: /--remote-debugging-port(?:=|\s|$)/.test(cmd),
        hasUpdatedFlag: /--updated(?:\s|$)/.test(cmd),
      });
    }
    return found;
  }
  if (platform === 'win32') {
    const trimmed = stdout.trim();
    if (!trimmed) return [];
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const list = Array.isArray(parsed) ? parsed : [parsed];
      return list
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item) => {
          const cmd = String(item.cmd || '');
          return {
            pid: Number(item.pid) || 0,
            elapsedSec: Number.isFinite(Number(item.elapsedSec)) ? Number(item.elapsedSec) : Infinity,
            appPath: '',
            exePath: String(item.exe || ''),
            hasCdpFlag: /--remote-debugging-port(?:=|\s|$)/i.test(cmd),
            hasUpdatedFlag: /--updated(?:\s|$)/i.test(cmd),
          };
        })
        .filter((p) => p.pid > 0);
    } catch {
      return [];
    }
  }
  return [];
}

const WIN_PROBE_HOST_PS_SCRIPT = [
  `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8`,
  `$ErrorActionPreference = 'SilentlyContinue'`,
  `$now = [DateTime]::UtcNow`,
  `$procs = @(Get-CimInstance Win32_Process -Filter "Name = 'Antigravity.exe'" | Where-Object { $_.CommandLine -notmatch '--type=|--crashpad|--utility-sub-type=|--import=|sidecar_sdk|--ms-enable-electron-run-as-node' } | ForEach-Object { $age = if ($_.CreationDate) { [Math]::Max(0, [int][Math]::Round(($now - ([DateTime]$_.CreationDate).ToUniversalTime()).TotalSeconds)) } else { 999999 }; @{ pid = [int]$_.ProcessId; exe = [string]$_.ExecutablePath; cmd = [string]$_.CommandLine; elapsedSec = $age } })`,
  `$procs | ConvertTo-Json -Compress -Depth 3`,
].join('\n');

export async function probeAntigravityHostProcessesAsync(
  platform: NodeJS.Platform = process.platform
): Promise<HostProcessInfo[]> {
  if (platform === 'darwin' || platform === 'linux') {
    const res = await runCommandAsync('ps', ['-axo', 'pid=,etime=,command='], { timeout: 2500 });
    return res.status === 0 ? parseProbeOutput(res.stdout, platform) : [];
  }
  if (platform === 'win32') {
    const r = await runPowerShellAsync(WIN_PROBE_HOST_PS_SCRIPT, { timeout: 5000 });
    return r.status === 0 ? parseProbeOutput(r.stdout, 'win32') : [];
  }
  return [];
}

function runPowerShellSync(
  script: string,
  options?: { timeout?: number; ignoreStdio?: boolean }
): { status: number | null; stdout: string } {
  const args = [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-EncodedCommand',
    encodePowerShellUtf16(script),
  ];
  if (options?.ignoreStdio) {
    const res = spawnSync('powershell', args, {
      windowsHide: true,
      stdio: 'ignore',
      timeout: options.timeout ?? 8000,
    });
    return { status: res.status, stdout: '' };
  }
  const res = spawnSync('powershell', args, {
    windowsHide: true,
    encoding: 'utf8',
    timeout: options?.timeout ?? 8000,
  });
  return { status: res.status, stdout: String(res.stdout || '') };
}

export function probeAntigravityHostProcesses(
  platform: NodeJS.Platform = process.platform
): HostProcessInfo[] {
  if (platform === 'darwin') {
    const res = spawnSync('ps', ['-axo', 'pid=,etime=,command='], {
      encoding: 'utf8',
      timeout: 2500,
    });
    if (res.status !== 0 || !res.stdout) return [];

    const found: HostProcessInfo[] = [];
    for (const line of String(res.stdout).split(/\r?\n/)) {
      const m = line.trim().match(/^(\d+)\s+(\S+)\s+(.+)$/);
      if (!m) continue;
      const pid = Number.parseInt(m[1], 10);
      const etimeRaw = m[2];
      const cmd = m[3];
      if (!pid || NON_HOST_CMD_RE.test(cmd) || /Helper(?:\s|\.|\/)/i.test(cmd)) continue;
      const appMatch = cmd.match(/^(\S.*?\/Antigravity\.app)\/Contents\/MacOS\/Antigravity(?:\s|$)/);
      if (!appMatch) continue;
      const appPath = appMatch[1];
      found.push({
        pid,
        elapsedSec: parsePosixEtimeSeconds(etimeRaw),
        appPath,
        exePath: `${appPath}/Contents/MacOS/Antigravity`,
        hasCdpFlag: /--remote-debugging-port(?:=|\s|$)/.test(cmd),
        hasUpdatedFlag: /--updated(?:\s|$)/.test(cmd),
      });
    }
    return found;
  }

  if (platform === 'linux') {
    const res = spawnSync('ps', ['-axo', 'pid=,etime=,command='], {
      encoding: 'utf8',
      timeout: 2500,
    });
    if (res.status !== 0 || !res.stdout) return [];

    const found: HostProcessInfo[] = [];
    for (const line of String(res.stdout).split(/\r?\n/)) {
      const m = line.trim().match(/^(\d+)\s+(\S+)\s+(.+)$/);
      if (!m) continue;
      const pid = Number.parseInt(m[1], 10);
      const etimeRaw = m[2];
      const cmd = m[3];
      if (!pid || NON_HOST_CMD_RE.test(cmd) || /daemon\.mjs|cli\.mjs/i.test(cmd)) continue;
      const binMatch = cmd.match(/^(\/\S*\/antigravity)(?:\s|$)/i);
      if (!binMatch) continue;
      found.push({
        pid,
        elapsedSec: parsePosixEtimeSeconds(etimeRaw),
        appPath: '',
        exePath: binMatch[1],
        hasCdpFlag: /--remote-debugging-port(?:=|\s|$)/.test(cmd),
        hasUpdatedFlag: /--updated(?:\s|$)/.test(cmd),
      });
    }
    return found;
  }

  if (platform === 'win32') {
    const psScript = [
      `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8`,
      `$ErrorActionPreference = 'SilentlyContinue'`,
      `$now = [DateTime]::UtcNow`,
      `$procs = @(Get-CimInstance Win32_Process -Filter "Name = 'Antigravity.exe'" | Where-Object { $_.CommandLine -notmatch '--type=|--crashpad|--utility-sub-type=|--import=|sidecar_sdk|--ms-enable-electron-run-as-node' } | ForEach-Object { $age = if ($_.CreationDate) { [Math]::Max(0, [int][Math]::Round(($now - ([DateTime]$_.CreationDate).ToUniversalTime()).TotalSeconds)) } else { 999999 }; @{ pid = [int]$_.ProcessId; exe = [string]$_.ExecutablePath; cmd = [string]$_.CommandLine; elapsedSec = $age } })`,
      `$procs | ConvertTo-Json -Compress -Depth 3`,
    ].join('\n');
    const r = runPowerShellSync(psScript, { timeout: 5000 });
    if (r.status !== 0 || !r.stdout?.trim()) return [];
    try {
      const parsed = JSON.parse(r.stdout.trim()) as unknown;
      const list = Array.isArray(parsed) ? parsed : [parsed];
      return list
        .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
        .map((item) => {
          const cmd = String(item.cmd || '');
          return {
            pid: Number(item.pid) || 0,
            elapsedSec: Number.isFinite(Number(item.elapsedSec)) ? Number(item.elapsedSec) : Infinity,
            appPath: '',
            exePath: String(item.exe || ''),
            hasCdpFlag: /--remote-debugging-port(?:=|\s|$)/i.test(cmd),
            hasUpdatedFlag: /--updated(?:\s|$)/i.test(cmd),
          };
        })
        .filter((p) => p.pid > 0);
    } catch {
      return [];
    }
  }

  return [];
}

function escXml(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function generateMacLauncherInfoPlist(params: {
  bundleId: string;
  displayName: string;
  version: string;
  iconBase?: string;
}): string {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>CFBundleExecutable</key>',
    '  <string>launcher</string>',
    '  <key>CFBundleIdentifier</key>',
    `  <string>${escXml(params.bundleId)}</string>`,
    '  <key>CFBundleName</key>',
    `  <string>${escXml(params.displayName)}</string>`,
    '  <key>CFBundleDisplayName</key>',
    `  <string>${escXml(params.displayName)}</string>`,
    '  <key>CFBundlePackageType</key>',
    '  <string>APPL</string>',
    '  <key>CFBundleShortVersionString</key>',
    `  <string>${escXml(params.version)}</string>`,
    ...(params.iconBase
      ? ['  <key>CFBundleIconFile</key>', `  <string>${escXml(params.iconBase)}</string>`]
      : []),
    '  <key>LSUIElement</key>',
    '  <true/>',
    '  <key>NSHighResolutionCapable</key>',
    '  <true/>',
    '</dict>',
    '</plist>',
    '',
  ];
  return lines.join('\n');
}

export function generateMacLauncherScript(
  appPath: string,
  meta: AppIdentity = APP_META,
  options?: { goMemLimitGb?: number }
): string {
  const escaped = appPath.replace(/(["\\$`])/g, '\\$1');
  const goEnv = resolveGoMemLimitEnv(options?.goMemLimitGb ?? 0);
  const envFlags = goEnv ? ` --env "GOMEMLIMIT=${goEnv.gomemlimit}" --env "GOGC=${goEnv.gogc}"` : '';
  return [
    '#!/bin/sh',
    `# Managed by ${meta.appId}`,
    'unset ELECTRON_RUN_AS_NODE NODE_OPTIONS NODE_PATH NODE_USE_ENV_PROXY',
    `exec /usr/bin/open -a "${escaped}"${envFlags} --args --remote-debugging-port=0 "$@"`,
    '',
  ].join('\n');
}

export function patchLinuxDesktopEntry(content: string, meta: AppIdentity = APP_META): string {
  let next = content.replace(/^(Exec=.*)$/gm, (line) =>
    /--remote-debugging-port/.test(line) ? line : `${line} --remote-debugging-port=0`
  );
  if (!next.includes(meta.linuxDesktopMarker)) {
    next = `${meta.linuxDesktopMarker}\n${next}`;
  }
  return next;
}

function buildWinShortcutDirsPsExpr(overrideDirs?: string[]): string {
  if (overrideDirs && overrideDirs.length > 0) {
    const literals = overrideDirs
      .filter((d) => typeof d === 'string' && d.trim().length > 0)
      .map((d) => `  '${d.replace(/'/g, "''")}'`);
    return [`$dirs = @(`, ...literals, `) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }`].join(
      '\n'
    );
  }
  return [
    `$dirs = @(`,
    `  [Environment]::GetFolderPath('Desktop'),`,
    `  [Environment]::GetFolderPath('CommonDesktopDirectory'),`,
    `  (Join-Path $env:APPDATA 'Microsoft\\Windows\\Start Menu\\Programs'),`,
    `  (Join-Path $env:ProgramData 'Microsoft\\Windows\\Start Menu\\Programs'),`,
    `  (Join-Path $env:APPDATA 'Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar')`,
    `) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }`,
  ].join('\n');
}

function parsePsStringListJson(rawStdout: string | null | undefined): string[] {
  try {
    const parsed = JSON.parse(String(rawStdout || '').trim() || '[]') as unknown;
    return Array.isArray(parsed) ? parsed.map(String) : parsed ? [String(parsed)] : [];
  } catch {
    return [];
  }
}

export function ensureCdpLauncher(
  paths: ResolvedPaths,
  options?: {
    withMacLauncher?: boolean;
    version?: string;
    meta?: AppIdentity;
    winShortcutDirs?: string[];
    goMemLimitGb?: number;
  }
): LauncherSetupResult {
  const meta = options?.meta ?? APP_META;
  const platform = process.platform;

  if (platform === 'darwin') {
    if (!options?.withMacLauncher) {
      const removed = removeCdpLauncher(paths, meta);
      return { platform, mode: 'cold-start-relay', createdOrPatched: [], removed };
    }

    const srcApp = findAntigravityAppPath(paths.home, 'darwin');
    if (!srcApp) {
      return { platform, mode: 'mac-launcher-app', createdOrPatched: [], removed: [] };
    }

    const destApp = paths.macLauncherApp;
    const contentsDir = path.join(destApp, 'Contents');
    const macosDir = path.join(contentsDir, 'MacOS');
    const resDir = path.join(contentsDir, 'Resources');
    fs.mkdirSync(macosDir, { recursive: true });
    fs.mkdirSync(resDir, { recursive: true });

    let iconBase = '';
    const srcResDir = path.join(srcApp, 'Contents', 'Resources');
    if (fs.existsSync(srcResDir)) {
      const icns =
        ['icon.icns', 'electron.icns'].find((n) => fs.existsSync(path.join(srcResDir, n))) ||
        fs.readdirSync(srcResDir).find((n) => n.endsWith('.icns')) ||
        '';
      if (icns) {
        fs.copyFileSync(path.join(srcResDir, icns), path.join(resDir, 'icon.icns'));
        iconBase = 'icon';
      }
    }

    const displayName = paths.macLauncherApp.endsWith('.app')
      ? path.basename(paths.macLauncherApp, '.app')
      : `Antigravity (${meta.displayName})`;
    fs.writeFileSync(
      path.join(contentsDir, 'Info.plist'),
      generateMacLauncherInfoPlist({
        bundleId: meta.macLauncherBundleId,
        displayName,
        version: options?.version || '0.1.0',
        iconBase: iconBase || undefined,
      }),
      'utf8'
    );

    const binPath = path.join(macosDir, 'launcher');
    fs.writeFileSync(
      binPath,
      generateMacLauncherScript(srcApp, meta, { goMemLimitGb: options?.goMemLimitGb }),
      {
        encoding: 'utf8',
        mode: 0o755,
      }
    );
    fs.chmodSync(binPath, 0o755);

    const lsregister =
      '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
    if (fs.existsSync(lsregister)) {
      spawnSync(lsregister, ['-f', destApp], { stdio: 'ignore', timeout: 4000 });
    }

    return { platform, mode: 'mac-launcher-app', createdOrPatched: [destApp], removed: [] };
  }

  if (platform === 'linux') {
    const userApps = path.join(paths.home, '.local', 'share', 'applications');
    const sysDesktop = '/usr/share/applications/antigravity.desktop';
    const userDesktop = path.join(userApps, 'antigravity.desktop');
    const src = fs.existsSync(userDesktop) ? userDesktop : sysDesktop;
    if (!fs.existsSync(src)) {
      return { platform, mode: 'linux-desktop', createdOrPatched: [], removed: [] };
    }
    const patched = patchLinuxDesktopEntry(fs.readFileSync(src, 'utf8'), meta);
    fs.mkdirSync(userApps, { recursive: true });
    fs.writeFileSync(userDesktop, patched, 'utf8');
    return { platform, mode: 'linux-desktop', createdOrPatched: [userDesktop], removed: [] };
  }

  if (platform === 'win32') {
    const psPatch = [
      `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8`,
      `$ErrorActionPreference = 'SilentlyContinue'`,
      `$shell = New-Object -ComObject Shell.Application`,
      `$wsh = New-Object -ComObject WScript.Shell`,
      buildWinShortcutDirsPsExpr(options?.winShortcutDirs),
      `$patched = @()`,
      `foreach ($d in $dirs) {`,
      `  Get-ChildItem -LiteralPath $d -Filter '*.lnk' -Recurse -ErrorAction SilentlyContinue | ForEach-Object {`,
      `    try {`,
      `      $link = $null`,
      `      $target = ''`,
      `      try {`,
      `        $folder = $shell.NameSpace($_.DirectoryName)`,
      `        $item = if ($folder) { $folder.ParseName($_.Name) } else { $null }`,
      `        if ($item) { $link = $item.GetLink; $target = [string]$link.Path }`,
      `      } catch {}`,
      `      if (-not $target) {`,
      `        $link = $wsh.CreateShortcut($_.FullName)`,
      `        $target = [string]$link.TargetPath`,
      `      }`,
      `      if ([IO.Path]::GetFileName($target) -ieq 'Antigravity.exe') {`,
      `        $a = [string]$link.Arguments`,
      `        if ($a -notmatch '--remote-debugging-port') {`,
      `          $link.Arguments = if ($a.Trim()) { "$($a.Trim()) --remote-debugging-port=0" } else { '--remote-debugging-port=0' }`,
      `          $link.Save()`,
      `          $patched += $_.FullName`,
      `        }`,
      `      }`,
      `    } catch {}`,
      `  }`,
      `}`,
      `$patched | ConvertTo-Json -Compress`,
    ].join('\n');
    const r = runPowerShellSync(psPatch, { timeout: 8000 });
    const patched = parsePsStringListJson(r.stdout);
    return { platform, mode: 'win-lnk', createdOrPatched: patched, removed: [] };
  }

  return { platform, mode: 'unsupported', createdOrPatched: [], removed: [] };
}

export function removeCdpLauncher(
  paths: ResolvedPaths,
  meta: AppIdentity = APP_META,
  options?: { winShortcutDirs?: string[] }
): string[] {
  const platform = process.platform;
  const removed: string[] = [];

  if (platform === 'darwin') {
    const appPath = paths.macLauncherApp;
    const plistPath = path.join(appPath, 'Contents', 'Info.plist');
    if (fs.existsSync(plistPath)) {
      try {
        const xml = fs.readFileSync(plistPath, 'utf8');
        if (xml.includes(meta.macLauncherBundleId)) {
          const lsregister =
            '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
          if (fs.existsSync(lsregister)) {
            spawnSync(lsregister, ['-u', appPath], { stdio: 'ignore', timeout: 4000 });
          }
          fs.rmSync(appPath, { recursive: true, force: true });
          removed.push(appPath);
        }
      } catch {
        // Ignore launcher cleanup failure.
      }
    }
    return removed;
  }

  if (platform === 'linux') {
    const userDesktop = path.join(
      paths.home,
      '.local',
      'share',
      'applications',
      'antigravity.desktop'
    );
    if (fs.existsSync(userDesktop)) {
      try {
        const raw = fs.readFileSync(userDesktop, 'utf8');
        if (raw.includes(meta.linuxDesktopMarker)) {
          fs.unlinkSync(userDesktop);
          removed.push(userDesktop);
        }
      } catch {
        // Ignore cleanup failure.
      }
    }
    return removed;
  }

  if (platform === 'win32') {
    const psClean = [
      `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8`,
      `$ErrorActionPreference = 'SilentlyContinue'`,
      `$shell = New-Object -ComObject Shell.Application`,
      `$wsh = New-Object -ComObject WScript.Shell`,
      buildWinShortcutDirsPsExpr(options?.winShortcutDirs),
      `$cleaned = @()`,
      `foreach ($d in $dirs) {`,
      `  Get-ChildItem -LiteralPath $d -Filter '*.lnk' -Recurse -ErrorAction SilentlyContinue | ForEach-Object {`,
      `    try {`,
      `      $link = $null`,
      `      $target = ''`,
      `      try {`,
      `        $folder = $shell.NameSpace($_.DirectoryName)`,
      `        $item = if ($folder) { $folder.ParseName($_.Name) } else { $null }`,
      `        if ($item) { $link = $item.GetLink; $target = [string]$link.Path }`,
      `      } catch {}`,
      `      if (-not $target) {`,
      `        $link = $wsh.CreateShortcut($_.FullName)`,
      `        $target = [string]$link.TargetPath`,
      `      }`,
      `      if ([IO.Path]::GetFileName($target) -ieq 'Antigravity.exe') {`,
      `        $orig = [string]$link.Arguments`,
      `        $clean = ($orig -replace '(^|\\s)--remote-debugging-port(=\\d+)?(\\s|$)', ' ').Trim()`,
      `        if ($clean -ne $orig.Trim()) {`,
      `          $link.Arguments = $clean`,
      `          $link.Save()`,
      `          $cleaned += $_.FullName`,
      `        }`,
      `      }`,
      `    } catch {}`,
      `  }`,
      `}`,
      `$cleaned | ConvertTo-Json -Compress`,
    ].join('\n');
    const r = runPowerShellSync(psClean, { timeout: 8000 });
    removed.push(...parsePsStringListJson(r.stdout));
    return removed;
  }

  return removed;
}

function readGuardFile(guardFile: string): RelaunchGuardState {
  try {
    if (!fs.existsSync(guardFile)) return {};
    return JSON.parse(fs.readFileSync(guardFile, 'utf8')) as RelaunchGuardState;
  } catch {
    return {};
  }
}

function writeGuardFile(guardFile: string, state: RelaunchGuardState): void {
  try {
    fs.mkdirSync(path.dirname(guardFile), { recursive: true });
    fs.writeFileSync(guardFile, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  } catch {
    // Ignore non-fatal guard persistence errors.
  }
}

function readGuardForBoot(guardFile: string, bootStamp: SystemBootStamp): RelaunchGuardState {
  const raw = readGuardFile(guardFile);
  if (isSameBootSession(raw, bootStamp)) {
    return raw;
  }
  const clean: RelaunchGuardState = { ...bootStamp };
  if (Object.keys(raw).length > 0) {
    writeGuardFile(guardFile, clean);
  }
  return clean;
}

async function stopHostProcessAsync(
  proc: HostProcessInfo,
  platform: NodeJS.Platform
): Promise<void> {
  if (platform === 'darwin' && proc.appPath) {
    const quitRes = await runCommandAsync(
      'osascript',
      [
        '-e',
        'on run argv',
        '-e',
        'tell application (item 1 of argv) to quit',
        '-e',
        'end run',
        '--',
        proc.appPath,
      ],
      { ignoreStdio: true, timeout: 1500 }
    );
    if (quitRes.status === 0) {
      for (let i = 0; i < 25 && isPidAlive(proc.pid); i += 1) await sleepAsync(100);
    }
  } else if (platform === 'win32') {
    const stopPs = `$gp = Get-Process -Id ${proc.pid} -ErrorAction SilentlyContinue; if ($gp) { [void]$gp.CloseMainWindow(); if (-not $gp.WaitForExit(4000)) { Stop-Process -Id ${proc.pid} -Force -ErrorAction SilentlyContinue } }`;
    await runPowerShellAsync(stopPs, { timeout: 7000, ignoreStdio: true });
  }

  if (isPidAlive(proc.pid)) {
    try {
      process.kill(proc.pid, 'SIGTERM');
    } catch {
      // Ignore already exited process.
    }
    for (let i = 0; i < 35 && isPidAlive(proc.pid); i += 1) await sleepAsync(100);
  }

  if (isPidAlive(proc.pid) && platform !== 'win32') {
    try {
      process.kill(proc.pid, 'SIGKILL');
    } catch {
      // Ignore already exited process.
    }
    for (let i = 0; i < 15 && isPidAlive(proc.pid); i += 1) await sleepAsync(80);
  }
}

async function waitForHostExitAndLockReleaseAsync(
  pids: number[],
  platform: NodeJS.Platform
): Promise<void> {
  if (pids.length === 0) return;
  for (let i = 0; i < 15 && pids.some((pid) => isPidAlive(pid)); i += 1) {
    await sleepAsync(100);
  }
  await sleepAsync(platform === 'win32' ? 650 : 220);
}

function stopHostProcess(proc: HostProcessInfo, platform: NodeJS.Platform): void {
  if (platform === 'darwin' && proc.appPath) {
    const quitRes = spawnSync(
      'osascript',
      [
        '-e',
        'on run argv',
        '-e',
        'tell application (item 1 of argv) to quit',
        '-e',
        'end run',
        '--',
        proc.appPath,
      ],
      {
        stdio: 'ignore',
        timeout: 1500,
      }
    );
    if (quitRes.status === 0) {
      for (let i = 0; i < 25 && isPidAlive(proc.pid); i += 1) sleepSync(100);
    }
  } else if (platform === 'win32') {
    const stopPs = `$gp = Get-Process -Id ${proc.pid} -ErrorAction SilentlyContinue; if ($gp) { [void]$gp.CloseMainWindow(); if (-not $gp.WaitForExit(4000)) { Stop-Process -Id ${proc.pid} -Force -ErrorAction SilentlyContinue } }`;
    runPowerShellSync(stopPs, { timeout: 7000, ignoreStdio: true });
  }

  if (isPidAlive(proc.pid)) {
    try {
      process.kill(proc.pid, 'SIGTERM');
    } catch {
      // Ignore already exited process.
    }
    for (let i = 0; i < 35 && isPidAlive(proc.pid); i += 1) sleepSync(100);
  }

  if (isPidAlive(proc.pid) && platform !== 'win32') {
    try {
      process.kill(proc.pid, 'SIGKILL');
    } catch {
      // Ignore already exited process.
    }
    for (let i = 0; i < 15 && isPidAlive(proc.pid); i += 1) sleepSync(80);
  }
}

function waitForHostExitAndLockRelease(pids: number[], platform: NodeJS.Platform): void {
  if (pids.length === 0) return;
  for (let i = 0; i < 15 && pids.some((pid) => isPidAlive(pid)); i += 1) {
    sleepSync(100);
  }
  // Windows Electron child processes and SingletonLock handles take longer to release than POSIX.
  sleepSync(platform === 'win32' ? 650 : 220);
}

function launchHostWithDebugPort(
  target: { appPath: string; exePath: string },
  port: number,
  platform: NodeJS.Platform,
  options?: { goMemLimitGb?: number }
): boolean {
  const goMemLimitGb = options?.goMemLimitGb ?? 0;
  const cleanEnv = buildCleanHostEnv(process.env, { goMemLimitGb, platform });
  const goEnv = resolveGoMemLimitEnv(goMemLimitGb);

  if (platform === 'darwin' && target.appPath) {
    const args = ['-n', '-a', target.appPath];
    if (goEnv) {
      args.push('--env', `GOMEMLIMIT=${goEnv.gomemlimit}`, '--env', `GOGC=${goEnv.gogc}`);
    }
    args.push('--args', `--remote-debugging-port=${port}`);
    const res = spawnSync('/usr/bin/open', args, {
      stdio: 'ignore',
      timeout: 5000,
      env: cleanEnv,
    });
    return res.status === 0;
  }

  if (target.exePath) {
    const child = spawn(target.exePath, [`--remote-debugging-port=${port}`], {
      detached: true,
      stdio: 'ignore',
      windowsHide: false,
      env: cleanEnv,
    });
    child.unref();
    return true;
  }

  return false;
}

export function relaunchAntigravitySafely(options: {
  paths: ResolvedPaths;
  force?: boolean;
  port?: number;
  platform?: NodeJS.Platform;
  goMemLimitGb?: number;
}): SafeRelaunchResult {
  const platform = options.platform ?? process.platform;
  const port = options.port ?? 0;

  if (!options.force) {
    const activeWals = findActiveConversationWals(options.paths.conversationsDir, { windowSec: 15 });
    if (activeWals.length > 0) {
      return {
        ok: false,
        blockedByActiveSession: true,
        activeWals,
        stoppedPids: [],
        launchedTarget: null,
        error:
          'Active Antigravity conversation detected within the last 15s. Wait for the turn to finish or pass --force.',
      };
    }
  }

  const running = probeAntigravityHostProcesses(platform);
  const bootStamp = getSystemBootStamp(platform);
  const prevGuard = readGuardForBoot(options.paths.relaunchGuardFile, bootStamp);
  const prevHandled = Array.isArray(prevGuard.handledPids) ? prevGuard.handledPids : [];
  writeGuardFile(options.paths.relaunchGuardFile, {
    ...prevGuard,
    ...bootStamp,
    lastRelaunchAtMs: Date.now(),
    reason: 'manual-relaunch',
    handledPids: Array.from(new Set([...prevHandled.slice(-15), ...running.map((p) => p.pid)])),
  });

  let target = running[0]
    ? { appPath: running[0].appPath, exePath: running[0].exePath }
    : null;
  if (!target) {
    const discovered = findAntigravityAppPath(options.paths.home, platform);
    if (!discovered) {
      return {
        ok: false,
        stoppedPids: [],
        launchedTarget: null,
        error: 'Antigravity desktop application not found on this machine.',
      };
    }
    target =
      platform === 'darwin'
        ? { appPath: discovered, exePath: '' }
        : { appPath: '', exePath: discovered };
  }

  for (const proc of running) {
    stopHostProcess(proc, platform);
  }

  // Wait for stopped host PIDs and Electron SingletonLock release before relaunching.
  waitForHostExitAndLockRelease(
    running.map((p) => p.pid),
    platform
  );

  const launched = launchHostWithDebugPort(target, port, platform, {
    goMemLimitGb: options.goMemLimitGb,
  });
  return {
    ok: launched,
    stoppedPids: running.map((p) => p.pid),
    launchedTarget: target.appPath || target.exePath || null,
    error: launched ? undefined : 'Failed to launch Antigravity with --remote-debugging-port.',
  };
}

/**
 * Best-effort macOS desktop notification via `osascript` argv binding (never blocks the caller).
 */
export function sendMacDesktopNotification(title: string, body: string): void {
  if (process.platform !== 'darwin' || !title || !body) return;
  try {
    const child = spawn(
      'osascript',
      [
        '-e',
        'on run argv',
        '-e',
        'display notification (item 1 of argv) with title (item 2 of argv)',
        '-e',
        'end run',
        '--',
        body,
        title,
      ],
      { detached: true, stdio: 'ignore' }
    );
    child.on('error', () => {});
    child.unref();
  } catch {
    // Ignore notification spawn errors.
  }
}

export interface ColdStartRelaunchController {
  maybeRelaunch: (params: {
    config: ThemeConfig;
    paths: ResolvedPaths;
    hasReachableCdp: boolean;
    force?: boolean;
  }) => Promise<boolean>;
  markCdpAttached: (guardFile: string) => void;
}

export interface ColdStartRelaunchControllerOptions {
  platform?: NodeJS.Platform;
  bootStamp?: SystemBootStamp;
  getSystemUptimeSec?: () => number;
  probeProcesses?: () => Promise<HostProcessInfo[]>;
  findActiveWals?: (conversationsDir: string, procElapsedSec: number) => ActiveWalFile[];
  checkPidAlive?: (pid: number) => boolean;
  notify?: (title: string, body: string) => void;
}

export function createColdStartRelaunchController(
  log: (message: string) => void = () => {},
  options?: ColdStartRelaunchControllerOptions
): ColdStartRelaunchController {
  const platform = options?.platform ?? process.platform;
  const bootStamp = options?.bootStamp ?? getSystemBootStamp(platform);
  const getSystemUptimeSec = options?.getSystemUptimeSec ?? (() => os.uptime());
  const probeProcesses = options?.probeProcesses ?? (() => probeAntigravityHostProcessesAsync(platform));
  const findActiveWals =
    options?.findActiveWals ??
    ((conversationsDir, procElapsedSec) =>
      findActiveConversationWals(conversationsDir, { windowSec: 15, procElapsedSec }));
  const checkPidAlive = options?.checkPidAlive ?? isPidAlive;
  const notify = options?.notify;

  const ignoredPids = new Set<number>();
  const notifiedPids = new Set<number>();
  const startedNearSystemBoot = getSystemUptimeSec() < SYSTEM_BOOT_GRACE_UPTIME_SEC;
  let completedFirstProbe = false;
  let relaunching = false;
  let lastProbeAtMs = 0;
  let idleProbeStreak = 0;
  // Leave a 200ms margin below multiples of the 3s bridge scan tick so minor timer jitter never slips a full tick.
  const probeBackoffMs = platform === 'win32' ? 14_800 : 5_800;

  const pruneDead = () => {
    for (const pid of ignoredPids) {
      if (!checkPidAlive(pid)) ignoredPids.delete(pid);
    }
    for (const pid of notifiedPids) {
      if (!checkPidAlive(pid)) notifiedPids.delete(pid);
    }
  };

  const notifyOnce = (pid: number, zh: boolean, kind: 'active' | 'failed') => {
    if (!notify || notifiedPids.has(pid)) return;
    notifiedPids.add(pid);
    const body =
      kind === 'failed'
        ? zh
          ? '自动重启 Antigravity 失败，请手动重新打开应用以启用助手。'
          : 'Failed to relaunch Antigravity automatically. Please reopen it manually to enable the helper.'
        : zh
          ? '检测到 Antigravity 正在使用中，已跳过自动重启。空闲后请手动重开应用以启用助手。'
          : 'Skipped auto-relaunch to protect an active session. Restart Antigravity when idle to enable the helper.';
    notify(APP_META.displayName, body);
  };

  return {
    markCdpAttached(guardFile: string) {
      idleProbeStreak = 0;
      completedFirstProbe = true;
      const guard = readGuardForBoot(guardFile, bootStamp);
      const lastRelaunchAtMs = Number(guard.lastRelaunchAtMs) || 0;
      const lastAttachedAtMs = Number(guard.lastAttachedAtMs) || 0;
      if (lastRelaunchAtMs > 0 && lastAttachedAtMs < lastRelaunchAtMs) {
        writeGuardFile(guardFile, {
          ...guard,
          ...bootStamp,
          lastAttachedAtMs: Date.now(),
        });
      }
    },

    async maybeRelaunch({ config, paths, hasReachableCdp, force = false }) {
      if (relaunching || !config.enabled || !config.cdp.autoRelaunch || hasReachableCdp) {
        return false;
      }

      const nowMs = Date.now();
      pruneDead();
      if (ignoredPids.size > 0) {
        // On macOS, any live exempted host PID blocks `osascript` relaunch unconditionally — skip spawning `ps`.
        if (platform === 'darwin') {
          return false;
        }
        if (!force && nowMs - lastProbeAtMs < 60_000) {
          return false;
        }
      } else if (!force && idleProbeStreak >= 3 && nowMs - lastProbeAtMs < probeBackoffMs) {
        return false;
      }
      lastProbeAtMs = nowMs;

      const isBootInitialScan =
        startedNearSystemBoot &&
        !completedFirstProbe &&
        getSystemUptimeSec() < SYSTEM_BOOT_GRACE_UPTIME_SEC;
      const zh = resolveUiLocale(config) === 'zh';

      relaunching = true;
      try {
        const procs = await probeProcesses();
        completedFirstProbe = true;
        if (procs.length === 0) {
          idleProbeStreak += 1;
          return false;
        }

        // On macOS, `osascript tell application ... to quit` terminates all instances of the bundle.
        // Never trigger it if any host process is already exempted/running beyond the cold-start window.
        const hasProtectedHost = procs.some(
          (p) =>
            p.hasCdpFlag ||
            ignoredPids.has(p.pid) ||
            p.elapsedSec > resolveColdStartMaxWindowSec(p, isBootInitialScan)
        );

        for (const proc of procs) {
          if (proc.hasCdpFlag || ignoredPids.has(proc.pid)) {
            continue;
          }
          const maxWindowSec = resolveColdStartMaxWindowSec(proc, isBootInitialScan);
          if (!Number.isFinite(proc.elapsedSec) || proc.elapsedSec > maxWindowSec) {
            ignoredPids.add(proc.pid);
            log(
              `Detected Antigravity (PID ${proc.pid}, uptime ${proc.elapsedSec}s, window ${maxWindowSec}s) without --remote-debugging-port; skipping auto-relaunch to protect active session.`
            );
            notifyOnce(proc.pid, zh, 'active');
            continue;
          }
          if (platform === 'darwin' && hasProtectedHost) {
            ignoredPids.add(proc.pid);
            log(
              `Detected Antigravity (PID ${proc.pid}, uptime ${proc.elapsedSec}s) alongside an existing host process; skipping auto-relaunch.`
            );
            continue;
          }

          const activeWals = findActiveWals(paths.conversationsDir, proc.elapsedSec);
          const guard = readGuardForBoot(paths.relaunchGuardFile, bootStamp);
          const decision = evaluateColdStartDecision({
            proc,
            hasActivePort: hasReachableCdp,
            hasActiveWal: activeWals.length > 0,
            guard,
            isIgnored: false,
            isBootInitialScan,
          });

          if (decision.action === 'skip') continue;
          if (decision.action === 'exempt') {
            ignoredPids.add(proc.pid);
            if (decision.reason === 'uptime-exceeded') {
              log(
                `Detected Antigravity (PID ${proc.pid}, uptime ${proc.elapsedSec}s, window ${maxWindowSec}s) without --remote-debugging-port; skipping auto-relaunch to protect active session.`
              );
              notifyOnce(proc.pid, zh, 'active');
            } else if (decision.reason === 'active-wal-write') {
              const sample = activeWals
                .slice(0, 3)
                .map((w) => w.file)
                .join(', ');
              log(
                `Detected Antigravity (PID ${proc.pid}, uptime ${proc.elapsedSec}s) without --remote-debugging-port while ${activeWals.length} conversation WAL file(s) were active (${sample}); skipping auto-relaunch.`
              );
              notifyOnce(proc.pid, zh, 'active');
            } else if (decision.reason === 'pid-already-handled') {
              log(
                `Detected Antigravity (PID ${proc.pid}, uptime ${proc.elapsedSec}s) already handled during this boot session; skipping auto-relaunch.`
              );
            } else if (decision.reason === 'cooldown-active') {
              const cooldownSec = Math.round((decision.cooldownMs ?? 0) / 1000);
              log(
                `Detected Antigravity (PID ${proc.pid}, uptime ${proc.elapsedSec}s) during ${cooldownSec}s relaunch cooldown; skipping auto-relaunch.`
              );
            }
            continue;
          }

          idleProbeStreak = 0;
          ignoredPids.add(proc.pid);
          const prevHandled = Array.isArray(guard.handledPids) ? guard.handledPids : [];
          writeGuardFile(paths.relaunchGuardFile, {
            ...bootStamp,
            lastRelaunchAtMs: Date.now(),
            lastOldPid: proc.pid,
            reason: decision.reason,
            handledPids: Array.from(new Set([...prevHandled.slice(-15), proc.pid])),
          });

          await stopHostProcessAsync(proc, platform);
          await waitForHostExitAndLockReleaseAsync([proc.pid], platform);
          const launched = launchHostWithDebugPort(
            { appPath: proc.appPath, exePath: proc.exePath },
            0,
            platform,
            { goMemLimitGb: config.cdp.goMemLimitGb }
          );
          if (launched) {
            const goEnv = resolveGoMemLimitEnv(config.cdp.goMemLimitGb);
            const limitHint = goEnv ? ` (GOMEMLIMIT=${goEnv.gomemlimit}, GOGC=${goEnv.gogc})` : '';
            log(
              `Cold-start relaunched Antigravity (old PID ${proc.pid}, age ${proc.elapsedSec}s) with --remote-debugging-port=0${limitHint}`
            );
          } else {
            log(
              `Failed to relaunch Antigravity (old PID ${proc.pid}, age ${proc.elapsedSec}s) with --remote-debugging-port=0.`
            );
            notifyOnce(proc.pid, zh, 'failed');
          }
          return launched;
        }

        idleProbeStreak += 1;
        return false;
      } finally {
        relaunching = false;
      }
    },
  };
}
