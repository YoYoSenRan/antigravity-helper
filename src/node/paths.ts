import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { APP_META, type AppIdentity } from '../shared/meta.ts';
import type { ThemeConfig } from '../shared/config.ts';

export interface ResolvedPaths {
  home: string;
  configDir: string;
  configFile: string;
  i18nOverrideFile: string;
  runtimeDir: string;
  backupDir: string;
  stateDir: string;
  pidFile: string;
  relaunchGuardFile: string;
  updateStateFile: string;
  homeAnalyticsCacheFile: string;
  monitorCacheFile: string;
  wallpaperDir: string;
  wallpaperMetaFile: string;
  conversationsDir: string;
  defaultPortFile: string;
  portFile: string;
  portFileCandidates: string[];
  argvFile: string;
  launchAgentPlist: string;
  linuxServiceFile: string;
  winVbsFile: string;
  macLauncherApp: string;
  logFile: string;
}

export interface ResolvePathOptions {
  homeDir?: string;
  baseDir?: string;
  platform?: NodeJS.Platform;
  meta?: AppIdentity;
}

export interface NodeExecResolution {
  nodePath: string;
  isVersionManager: boolean;
  managerName: string | null;
  warning: string | null;
}

/**
 * Parses the listening port from Chromium/Electron's DevToolsActivePort file.
 */
export function parsePortFileContent(content: string): number | null {
  const firstLine = String(content || '').split(/\r?\n/)[0]?.trim() ?? '';
  const port = Number(firstLine);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  return port;
}

export function parseSemverTuple(raw: string): [number, number, number] | null {
  const m = String(raw || '')
    .trim()
    .replace(/^v/i, '')
    .match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemverTuple(a);
  const pb = parseSemverTuple(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

export function isNodeVersionSupported(
  currentVersion = process.versions.node,
  minVersion = APP_META.minNodeVersion
): boolean {
  const cur = parseSemverTuple(currentVersion);
  const min = parseSemverTuple(minVersion);
  if (!cur || !min) return false;
  return compareSemver(currentVersion, minVersion) >= 0;
}

/**
 * Resolves a stable Node executable path for background services (normalizes Homebrew symlinks
 * on macOS and detects version-manager paths like nvm/fnm/volta that can break after Node upgrades).
 */
export function resolveStableNodeExecPath(
  execPath = process.execPath,
  platform: NodeJS.Platform = process.platform
): NodeExecResolution {
  let nodePath = execPath;
  if (platform === 'darwin') {
    try {
      const realCurrent = fs.realpathSync(execPath);
      for (const candidate of ['/opt/homebrew/bin/node', '/usr/local/bin/node']) {
        if (fs.existsSync(candidate) && fs.realpathSync(candidate) === realCurrent) {
          nodePath = candidate;
          break;
        }
      }
    } catch {
      // Fall back to execPath if realpath lookup fails.
    }
  }

  const managerMatch = nodePath.match(/[\\/](?:\.(nvm|fnm|volta|asdf|mise)|fnm_multishells)[\\/]/i);
  const managerName = managerMatch
    ? (managerMatch[1] || 'fnm').toLowerCase()
    : null;
  const isVersionManager = managerName !== null;
  const warning = isVersionManager
    ? `Node executable is managed by ${managerName} (${nodePath}); after switching or removing this Node version, rerun "${APP_META.appId} install" to refresh the background service.`
    : null;

  return {
    nodePath,
    isVersionManager,
    managerName,
    warning,
  };
}

export function resolvePaths(config?: ThemeConfig, options?: ResolvePathOptions): ResolvedPaths {
  const meta = options?.meta ?? APP_META;
  const platform = options?.platform ?? process.platform;
  const home = options?.homeDir || os.homedir();
  const configDir = options?.baseDir || path.join(home, meta.homeDirName);
  const configFile = path.join(configDir, 'config.json');
  const i18nOverrideFile = path.join(configDir, 'i18n.override.json');
  const runtimeDir = path.join(configDir, meta.runtimeDirName);
  const backupDir = path.join(configDir, meta.backupDirName);
  const stateDir = path.join(configDir, meta.stateDirName);
  const pidFile = path.join(stateDir, 'daemon.pid');
  const relaunchGuardFile = path.join(stateDir, 'relaunch-guard.json');
  const updateStateFile = path.join(stateDir, 'update-state.json');
  const homeAnalyticsCacheFile = path.join(stateDir, 'home-analytics-cache.json');
  const monitorCacheFile = path.join(stateDir, 'monitor-cache.json');
  const wallpaperDir = path.join(configDir, 'wallpaper');
  const wallpaperMetaFile = path.join(wallpaperDir, 'meta.json');
  const conversationsDir = path.join(home, '.gemini', 'antigravity', 'conversations');

  let defaultPortFile: string;
  let defaultPortFileCandidates: string[];
  if (platform === 'darwin') {
    defaultPortFile = path.join(
      home,
      'Library',
      'Application Support',
      'Antigravity',
      'DevToolsActivePort'
    );
    defaultPortFileCandidates = [defaultPortFile];
  } else if (platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    defaultPortFile = path.join(appData, 'Antigravity', 'DevToolsActivePort');
    const localFallback = path.join(localAppData, 'Antigravity', 'DevToolsActivePort');
    defaultPortFileCandidates = Array.from(new Set([defaultPortFile, localFallback]));
  } else {
    const xdgConfig = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
    defaultPortFile = path.join(xdgConfig, 'Antigravity', 'DevToolsActivePort');
    defaultPortFileCandidates = [defaultPortFile];
  }

  const customPortFile = config?.cdp.portFile.trim() || '';
  const portFile = customPortFile || defaultPortFile;
  const portFileCandidates = customPortFile ? [customPortFile] : defaultPortFileCandidates;
  const argvFile = path.join(home, '.antigravity', 'argv.json');
  const launchAgentPlist = path.join(home, 'Library', 'LaunchAgents', meta.launchAgentPlistName);
  const linuxServiceFile = path.join(home, '.config', 'systemd', 'user', meta.linuxServiceName);
  // Keep the Windows VBS launcher in stateDir so atomic runtimeDir swaps during update/rollback never delete it.
  const winVbsFile = path.join(stateDir, meta.winVbsName);
  const macLauncherApp = path.join(home, 'Applications', meta.macLauncherAppName);
  const logFile =
    platform === 'darwin'
      ? path.join(home, 'Library', 'Logs', meta.macLogFileName)
      : path.join(configDir, 'daemon.log');

  return {
    home,
    configDir,
    configFile,
    i18nOverrideFile,
    runtimeDir,
    backupDir,
    stateDir,
    pidFile,
    relaunchGuardFile,
    updateStateFile,
    homeAnalyticsCacheFile,
    monitorCacheFile,
    wallpaperDir,
    wallpaperMetaFile,
    conversationsDir,
    defaultPortFile,
    portFile,
    portFileCandidates,
    argvFile,
    launchAgentPlist,
    linuxServiceFile,
    winVbsFile,
    macLauncherApp,
    logFile,
  };
}
