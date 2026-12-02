import os from 'node:os';
import path from 'node:path';
import type { ThemeConfig } from '../shared/config.ts';

export interface ResolvedPaths {
  home: string;
  configDir: string;
  configFile: string;
  defaultPortFile: string;
  portFile: string;
  argvFile: string;
  launchAgentPlist: string;
  logFile: string;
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

export function resolvePaths(config?: ThemeConfig): ResolvedPaths {
  const home = os.homedir();
  const configDir = path.join(home, '.antigravity-theme');
  const configFile = path.join(configDir, 'config.json');

  let defaultPortFile: string;
  if (process.platform === 'darwin') {
    defaultPortFile = path.join(
      home,
      'Library',
      'Application Support',
      'Antigravity',
      'DevToolsActivePort'
    );
  } else if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    defaultPortFile = path.join(appData, 'Antigravity', 'DevToolsActivePort');
  } else {
    const xdgConfig = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
    defaultPortFile = path.join(xdgConfig, 'Antigravity', 'DevToolsActivePort');
  }

  const customPortFile = config?.cdp.portFile.trim() || '';
  const portFile = customPortFile || defaultPortFile;
  const argvFile = path.join(home, '.antigravity', 'argv.json');
  const launchAgentPlist = path.join(
    home,
    'Library',
    'LaunchAgents',
    'com.antigravity-theme.daemon.plist'
  );
  const logFile =
    process.platform === 'darwin'
      ? path.join(home, 'Library', 'Logs', 'antigravity-theme.log')
      : path.join(configDir, 'daemon.log');

  return {
    home,
    configDir,
    configFile,
    defaultPortFile,
    portFile,
    argvFile,
    launchAgentPlist,
    logFile,
  };
}
