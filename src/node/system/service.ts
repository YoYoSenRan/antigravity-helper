import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { APP_META, type AppIdentity } from '../../shared/core/meta.ts';
import { isPidAlive, relaunchAntigravitySafely, sleepSync } from './relaunch.ts';
import { resolvePaths, resolveStableNodeExecPath, type ResolvedPaths } from '../core/paths.ts';

export const LAUNCH_AGENT_LABEL = APP_META.launchAgentLabel;

/**
 * Conservative V8 memory flags passed strictly on the daemon's own Node argv (never NODE_OPTIONS)
 * so short-lived SQLite/protobuf allocations scavenge early without affecting child processes or
 * risking OOM on max-size 10 MiB wallpaper uploads.
 */
export const DAEMON_NODE_ARGS = [
  '--max-semi-space-size=2',
  '--max-old-space-size=256',
] as const;

export interface PlistParams {
  label: string;
  nodePath: string;
  daemonPath: string;
  logPath: string;
  cwd: string;
}

export interface SystemdUnitParams {
  description: string;
  nodePath: string;
  daemonPath: string;
  cwd: string;
}

export interface ServiceInstallResult {
  platform: NodeJS.Platform;
  method: 'launchd' | 'systemd-user' | 'schtasks' | 'registry-run' | 'detached' | 'unsupported';
  serviceFile: string | null;
  nodePath: string;
  nodeWarning: string | null;
  restartedInPlace: boolean;
}

function escXml(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Generates the macOS LaunchAgent plist XML for running the helper daemon in the background.
 */
export function generateLaunchAgentPlist(params: PlistParams): string {
  const nodeArgXml = DAEMON_NODE_ARGS.map((arg) => `    <string>${escXml(arg)}</string>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escXml(params.label)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escXml(params.nodePath)}</string>
${nodeArgXml}
    <string>${escXml(params.daemonPath)}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${escXml(params.cwd)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>2</integer>
  <key>StandardOutPath</key>
  <string>${escXml(params.logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${escXml(params.logPath)}</string>
</dict>
</plist>
`;
}

export function generateSystemdUserUnit(params: SystemdUnitParams): string {
  const nodeArgs = DAEMON_NODE_ARGS.join(' ');
  return `[Unit]
Description=${params.description}
After=default.target

[Service]
WorkingDirectory=${params.cwd}
ExecStart="${params.nodePath}" ${nodeArgs} "${params.daemonPath}"
Restart=always
RestartSec=3
KillMode=process

[Install]
WantedBy=default.target
`;
}

export function generateWindowsVbsLauncher(nodePath: string, daemonPath: string): string {
  const nodeArgs = DAEMON_NODE_ARGS.join(' ');
  const cmd = `""${nodePath}"" ${nodeArgs} ""${daemonPath}""`;
  return `\uFEFFSet WshShell = CreateObject("WScript.Shell")\r\nWshShell.Run "${cmd}", 0, False\r\n`;
}

export async function probeCdpVersion(
  port: number
): Promise<{ ok: boolean; browser?: string; error?: string }> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status}` };
    }
    const data = (await res.json()) as { Browser?: string };
    return { ok: true, browser: data.Browser || 'unknown' };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function readDaemonPid(pidFile: string): number | null {
  try {
    if (!fs.existsSync(pidFile)) return null;
    const pid = Number.parseInt(fs.readFileSync(pidFile, 'utf8').trim(), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

export function writeDaemonPid(pidFile: string, pid = process.pid): void {
  fs.mkdirSync(path.dirname(pidFile), { recursive: true });
  fs.writeFileSync(pidFile, `${pid}\n`, 'utf8');
}

export function removeDaemonPid(pidFile: string, expectedPid?: number): void {
  try {
    if (!fs.existsSync(pidFile)) return;
    if (expectedPid !== undefined) {
      const current = readDaemonPid(pidFile);
      if (current !== null && current !== expectedPid) return;
    }
    fs.unlinkSync(pidFile);
  } catch {
    // Ignore pid cleanup failures.
  }
}

export function isDaemonRunning(pidFile: string): { running: boolean; pid: number | null } {
  const pid = readDaemonPid(pidFile);
  if (pid === null) return { running: false, pid: null };
  if (!isPidAlive(pid)) return { running: false, pid };
  return { running: true, pid };
}

export function isPidMatchingCommand(pid: number, pattern: RegExp): boolean {
  try {
    if (process.platform === 'win32') {
      const cmd = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; (Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue).CommandLine`;
      const encoded = Buffer.from(cmd, 'utf16le').toString('base64');
      const res = spawnSync(
        'powershell',
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
        { encoding: 'utf8', timeout: 15000, windowsHide: true }
      );
      if (res.status !== 0) return false;
      return pattern.test(String(res.stdout || ''));
    }
    const res = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], {
      encoding: 'utf8',
      timeout: 2000,
    });
    if (res.status !== 0) return false;
    return pattern.test(String(res.stdout || ''));
  } catch {
    return false;
  }
}

function isPidDaemonProcess(pid: number): boolean {
  return isPidMatchingCommand(pid, /daemon\.mjs/i);
}

export function isRunningProductionDaemon(
  pidFile: string,
  excludePid = process.pid
): { running: boolean; pid: number | null } {
  const pid = readDaemonPid(pidFile);
  if (pid === null || pid === excludePid) return { running: false, pid: null };
  if (!isPidAlive(pid)) return { running: false, pid };
  if (!isPidDaemonProcess(pid)) return { running: false, pid: null };
  return { running: true, pid };
}

export function stopDaemonByPidFile(pidFile: string, excludePid = process.pid): boolean {
  const pid = readDaemonPid(pidFile);
  if (pid === null || pid === excludePid) return false;
  if (!isPidAlive(pid)) {
    removeDaemonPid(pidFile, pid);
    return false;
  }
  if (!isPidDaemonProcess(pid)) {
    // Stale PID file pointing to a recycled unrelated OS process; clean up file without killing it.
    removeDaemonPid(pidFile, pid);
    return false;
  }

  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // Ignore already stopped process.
  }
  for (let i = 0; i < 20 && isPidAlive(pid); i += 1) {
    sleepSync(100);
  }
  if (isPidAlive(pid)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Ignore kill errors.
    }
    for (let i = 0; i < 10 && isPidAlive(pid); i += 1) {
      sleepSync(80);
    }
  }
  removeDaemonPid(pidFile, pid);
  return true;
}

export interface InstallLaunchAgentDeps {
  platform?: NodeJS.Platform;
  uid?: number;
  xpcServiceName?: string;
  spawnDetached?: (command: string, args: readonly string[]) => void;
  execFileSyncImpl?: (
    file: string,
    args: readonly string[],
    options?: { stdio?: 'ignore' | 'inherit' }
  ) => void;
  spawnSyncImpl?: (
    command: string,
    args: readonly string[],
    options?: { stdio?: 'ignore' | 'inherit'; timeout?: number }
  ) => { status: number | null };
}

function spawnDetachedIgnore(command: string, args: readonly string[]): void {
  const child = spawn(command, [...args], {
    detached: true,
    stdio: 'ignore',
  });
  child.on('error', () => {
    // Fallback exit in runner handles service respawn if launchctl fails to spawn.
  });
  child.unref();
}

export function installLaunchAgent(
  plistPath: string,
  params: PlistParams,
  deps?: InstallLaunchAgentDeps
): boolean {
  const platform = deps?.platform ?? process.platform;
  if (platform !== 'darwin') {
    throw new Error('launchd service installation is only supported on macOS');
  }
  fs.mkdirSync(path.dirname(plistPath), { recursive: true });
  fs.mkdirSync(path.dirname(params.logPath), { recursive: true });
  fs.writeFileSync(plistPath, generateLaunchAgentPlist(params), 'utf8');

  const uid = deps?.uid ?? process.getuid?.();
  if (uid === undefined) return false;

  const xpcName = deps?.xpcServiceName ?? process.env.XPC_SERVICE_NAME;
  const runningInsideSelf = String(xpcName || '').trim() === params.label;
  if (runningInsideSelf) {
    // Never run `launchctl kickstart -k` synchronously or fall through to `bootout`
    // from inside the LaunchAgent itself: synchronous wait blocks SIGTERM delivery and
    // `bootout` unloads the service before `bootstrap` can run.
    const spawnDetachedFn = deps?.spawnDetached ?? spawnDetachedIgnore;
    spawnDetachedFn('launchctl', ['kickstart', '-k', `gui/${uid}/${params.label}`]);
    return true;
  }

  const execFileSyncFn =
    deps?.execFileSyncImpl ??
    ((file, args, options) => {
      execFileSync(file, [...args], options);
    });
  const spawnSyncFn =
    deps?.spawnSyncImpl ??
    ((command, args, options) => spawnSync(command, [...args], options));

  try {
    execFileSyncFn('launchctl', ['bootout', `gui/${uid}`, plistPath], { stdio: 'ignore' });
  } catch {
    // Ignore if not previously loaded.
  }
  execFileSyncFn('launchctl', ['bootstrap', `gui/${uid}`, plistPath], { stdio: 'inherit' });
  spawnSyncFn('launchctl', ['kickstart', '-k', `gui/${uid}/${params.label}`], {
    stdio: 'ignore',
    timeout: 5000,
  });
  return false;
}

export function uninstallLaunchAgent(plistPath: string): void {
  if (process.platform !== 'darwin') {
    throw new Error('launchd service uninstallation is only supported on macOS');
  }
  const uid = process.getuid?.();
  if (uid !== undefined && fs.existsSync(plistPath)) {
    try {
      execFileSync('launchctl', ['bootout', `gui/${uid}`, plistPath], { stdio: 'ignore' });
    } catch {
      // Ignore if not currently loaded.
    }
  }
  if (fs.existsSync(plistPath)) {
    fs.unlinkSync(plistPath);
  }
}

export function installBackgroundService(
  paths: ResolvedPaths,
  options?: { daemonPath?: string; cwd?: string; meta?: AppIdentity }
): ServiceInstallResult {
  const meta = options?.meta ?? APP_META;
  const daemonPath = options?.daemonPath || path.join(paths.runtimeDir, 'daemon.mjs');
  const cwd = options?.cwd || paths.runtimeDir;
  const nodeInfo = resolveStableNodeExecPath();
  const platform = process.platform;

  if (platform === 'darwin') {
    const restartedInPlace = installLaunchAgent(paths.launchAgentPlist, {
      label: meta.launchAgentLabel,
      nodePath: nodeInfo.nodePath,
      daemonPath,
      logPath: paths.logFile,
      cwd,
    });
    return {
      platform,
      method: 'launchd',
      serviceFile: paths.launchAgentPlist,
      nodePath: nodeInfo.nodePath,
      nodeWarning: nodeInfo.warning,
      restartedInPlace,
    };
  }

  if (platform === 'linux') {
    fs.mkdirSync(path.dirname(paths.linuxServiceFile), { recursive: true });
    fs.writeFileSync(
      paths.linuxServiceFile,
      generateSystemdUserUnit({
        description: `${meta.displayName} CDP Daemon`,
        nodePath: nodeInfo.nodePath,
        daemonPath,
        cwd,
      }),
      'utf8'
    );
    spawnSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' });
    const enableRes = spawnSync(
      'systemctl',
      ['--user', 'enable', '--now', meta.linuxServiceName],
      { stdio: 'ignore' }
    );
    if (enableRes.status === 0) {
      spawnSync('systemctl', ['--user', 'restart', '--no-block', meta.linuxServiceName], {
        stdio: 'ignore',
        timeout: 5000,
      });
      return {
        platform,
        method: 'systemd-user',
        serviceFile: paths.linuxServiceFile,
        nodePath: nodeInfo.nodePath,
        nodeWarning: nodeInfo.warning,
        restartedInPlace: false,
      };
    }

    stopDaemonByPidFile(paths.pidFile);
    const child = spawn(nodeInfo.nodePath, [...DAEMON_NODE_ARGS, daemonPath], {
      cwd,
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    return {
      platform,
      method: 'detached',
      serviceFile: paths.linuxServiceFile,
      nodePath: nodeInfo.nodePath,
      nodeWarning: nodeInfo.warning,
      restartedInPlace: false,
    };
  }

  if (platform === 'win32') {
    stopDaemonByPidFile(paths.pidFile);
    fs.mkdirSync(path.dirname(paths.winVbsFile), { recursive: true });
    fs.writeFileSync(
      paths.winVbsFile,
      generateWindowsVbsLauncher(nodeInfo.nodePath, daemonPath),
      'utf16le'
    );

    const createRes = spawnSync(
      'schtasks',
      [
        '/Create',
        '/TN',
        meta.winTaskName,
        '/SC',
        'ONLOGON',
        '/TR',
        `wscript.exe //B //NoLogo "${paths.winVbsFile}"`,
        '/F',
      ],
      { stdio: 'ignore', windowsHide: true }
    );

    let method: ServiceInstallResult['method'] = 'detached';
    let started = false;
    if (createRes.status === 0) {
      method = 'schtasks';
      const runRes = spawnSync('schtasks', ['/Run', '/TN', meta.winTaskName], {
        stdio: 'ignore',
        windowsHide: true,
      });
      started = runRes.status === 0;
    } else {
      const regRes = spawnSync(
        'reg',
        [
          'add',
          'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
          '/v',
          meta.winTaskName,
          '/t',
          'REG_SZ',
          '/d',
          `wscript.exe //B //NoLogo "${paths.winVbsFile}"`,
          '/f',
        ],
        { stdio: 'ignore', windowsHide: true }
      );
      if (regRes.status === 0) method = 'registry-run';
    }

    if (!started) {
      // Never lock runtimeDir as cwd on Windows, otherwise update/rollback renameSync fails with EBUSY/EPERM.
      const winCwd = paths.configDir;
      fs.mkdirSync(winCwd, { recursive: true });
      const child = spawn(nodeInfo.nodePath, [...DAEMON_NODE_ARGS, daemonPath], {
        cwd: winCwd,
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
    }

    return {
      platform,
      method,
      serviceFile: paths.winVbsFile,
      nodePath: nodeInfo.nodePath,
      nodeWarning: nodeInfo.warning,
      restartedInPlace: false,
    };
  }

  return {
    platform,
    method: 'unsupported',
    serviceFile: null,
    nodePath: nodeInfo.nodePath,
    nodeWarning: nodeInfo.warning,
    restartedInPlace: false,
  };
}

export interface ServiceStatusReport {
  installed: boolean;
  method: 'launchd' | 'systemd-user' | 'schtasks' | 'registry-run' | 'vbs-only' | 'none';
  detail: string | null;
}

export function isServiceInstalled(paths: ResolvedPaths): boolean {
  if (process.platform === 'darwin') return fs.existsSync(paths.launchAgentPlist);
  if (process.platform === 'linux') return fs.existsSync(paths.linuxServiceFile);
  if (process.platform === 'win32') return fs.existsSync(paths.winVbsFile);
  return false;
}

/**
 * Inspects real OS autostart registration for diagnostic reporting (`doctor`).
 * On Windows, checks both the VBS launcher file and live schtasks / HKCU Run entries
 * so antivirus quarantine or missing task registrations are surfaced clearly.
 */
export function inspectServiceStatus(
  paths: ResolvedPaths,
  meta: AppIdentity = APP_META
): ServiceStatusReport {
  if (process.platform === 'darwin') {
    const ok = fs.existsSync(paths.launchAgentPlist);
    return { installed: ok, method: ok ? 'launchd' : 'none', detail: ok ? 'launchd' : null };
  }
  if (process.platform === 'linux') {
    const ok = fs.existsSync(paths.linuxServiceFile);
    return {
      installed: ok,
      method: ok ? 'systemd-user' : 'none',
      detail: ok ? 'systemd-user' : null,
    };
  }
  if (process.platform === 'win32') {
    const vbsExists = fs.existsSync(paths.winVbsFile);
    const schtaskRes = spawnSync('schtasks', ['/Query', '/TN', meta.winTaskName], {
      stdio: 'ignore',
      windowsHide: true,
      timeout: 4000,
    });
    const schtaskOk = schtaskRes.status === 0;
    const regRes = spawnSync(
      'reg',
      [
        'query',
        'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
        '/v',
        meta.winTaskName,
      ],
      { stdio: 'ignore', windowsHide: true, timeout: 4000 }
    );
    const regOk = regRes.status === 0;

    if (vbsExists && (schtaskOk || regOk)) {
      const regLabel =
        schtaskOk && regOk ? 'schtasks+registry-run' : schtaskOk ? 'schtasks' : 'registry-run';
      return {
        installed: true,
        method: schtaskOk ? 'schtasks' : 'registry-run',
        detail: `${regLabel}, vbs=ok`,
      };
    }
    if (vbsExists) {
      return {
        installed: false,
        method: 'vbs-only',
        detail: 'vbs exists, autostart task/registry missing (check antivirus or rerun install)',
      };
    }
    if (schtaskOk || regOk) {
      return {
        installed: false,
        method: schtaskOk ? 'schtasks' : 'registry-run',
        detail: 'autostart entry exists, vbs launcher missing (check antivirus or rerun install)',
      };
    }
    return { installed: false, method: 'none', detail: null };
  }
  return { installed: false, method: 'none', detail: null };
}

export function restartBackgroundService(
  paths: ResolvedPaths,
  options?: { daemonPath?: string; cwd?: string; meta?: AppIdentity }
): ServiceInstallResult | null {
  if (!isServiceInstalled(paths)) return null;
  return installBackgroundService(paths, options);
}

export function uninstallBackgroundService(
  paths: ResolvedPaths,
  meta: AppIdentity = APP_META
): void {
  if (process.platform === 'darwin') {
    uninstallLaunchAgent(paths.launchAgentPlist);
  } else if (process.platform === 'linux') {
    spawnSync('systemctl', ['--user', 'disable', '--now', meta.linuxServiceName], {
      stdio: 'ignore',
    });
    if (fs.existsSync(paths.linuxServiceFile)) {
      fs.unlinkSync(paths.linuxServiceFile);
    }
    spawnSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' });
  } else if (process.platform === 'win32') {
    spawnSync('schtasks', ['/End', '/TN', meta.winTaskName], {
      stdio: 'ignore',
      windowsHide: true,
    });
    spawnSync('schtasks', ['/Delete', '/TN', meta.winTaskName, '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    spawnSync(
      'reg',
      [
        'delete',
        'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
        '/v',
        meta.winTaskName,
        '/f',
      ],
      { stdio: 'ignore', windowsHide: true }
    );
    if (fs.existsSync(paths.winVbsFile)) {
      fs.unlinkSync(paths.winVbsFile);
    }
  }

  stopDaemonByPidFile(paths.pidFile);
}

export function relaunchAntigravityWithDebugPort(
  port = 0,
  force = false,
  goMemLimitGb?: number
): void {
  const result = relaunchAntigravitySafely({
    paths: resolvePaths(),
    port,
    force,
    goMemLimitGb,
  });
  if (!result.ok) {
    throw new Error(result.error || 'Failed to relaunch Antigravity');
  }
}
