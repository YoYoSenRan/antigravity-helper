import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const LAUNCH_AGENT_LABEL = 'com.antigravity-theme.daemon';

export interface PlistParams {
  label: string;
  nodePath: string;
  daemonPath: string;
  logPath: string;
  cwd: string;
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
 * Generates the macOS LaunchAgent plist XML for running the theme daemon in the background.
 */
export function generateLaunchAgentPlist(params: PlistParams): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escXml(params.label)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escXml(params.nodePath)}</string>
    <string>${escXml(params.daemonPath)}</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${escXml(params.cwd)}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${escXml(params.logPath)}</string>
  <key>StandardErrorPath</key>
  <string>${escXml(params.logPath)}</string>
</dict>
</plist>
`;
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

export function installLaunchAgent(plistPath: string, params: PlistParams): void {
  if (process.platform !== 'darwin') {
    throw new Error('launchd service installation is only supported on macOS');
  }
  fs.mkdirSync(path.dirname(plistPath), { recursive: true });
  fs.mkdirSync(path.dirname(params.logPath), { recursive: true });
  fs.writeFileSync(plistPath, generateLaunchAgentPlist(params), 'utf8');

  const uid = process.getuid?.();
  if (uid === undefined) return;
  try {
    execFileSync('launchctl', ['bootout', `gui/${uid}`, plistPath], { stdio: 'ignore' });
  } catch {
    // Ignore if not previously loaded.
  }
  execFileSync('launchctl', ['bootstrap', `gui/${uid}`, plistPath], { stdio: 'inherit' });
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

export function relaunchAntigravityWithDebugPort(port = 0): void {
  if (process.platform !== 'darwin') {
    throw new Error('relaunch helper currently targets macOS Antigravity.app');
  }
  const appPath = '/Applications/Antigravity.app';
  if (!fs.existsSync(appPath)) {
    throw new Error(`Antigravity.app not found at ${appPath}`);
  }
  const child = spawn('open', ['-n', '-a', appPath, '--args', `--remote-debugging-port=${port}`], {
    detached: true,
    stdio: 'ignore',
  });
  child.unref();
}
