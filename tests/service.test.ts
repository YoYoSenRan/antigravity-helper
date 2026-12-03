import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { isEligibleAntigravityTarget } from '../src/node/bridge.ts';
import {
  evaluateColdStartDecision,
  findActiveConversationWals,
  generateMacLauncherInfoPlist,
  generateMacLauncherScript,
  isPidAlive,
  parsePosixEtimeSeconds,
  patchLinuxDesktopEntry,
} from '../src/node/relaunch.ts';
import {
  generateLaunchAgentPlist,
  generateSystemdUserUnit,
  generateWindowsVbsLauncher,
  LAUNCH_AGENT_LABEL,
  stopDaemonByPidFile,
} from '../src/node/service.ts';
import {
  isNodeVersionSupported,
  parsePortFileContent,
  resolvePaths,
  resolveStableNodeExecPath,
} from '../src/node/paths.ts';
import { deriveAppIdentity } from '../src/shared/meta.ts';

test('parsePortFileContent extracts valid port from DevToolsActivePort format', () => {
  assert.equal(parsePortFileContent('54321\n/devtools/browser/abc\n'), 54321);
  assert.equal(parsePortFileContent(' 9222 \r\n'), 9222);
  assert.equal(parsePortFileContent('0\n'), null);
  assert.equal(parsePortFileContent('70000\n'), null);
  assert.equal(parsePortFileContent('not-a-port'), null);
});

test('deriveAppIdentity derives consistent directory, service, and launcher identifiers from appId', () => {
  const custom = deriveAppIdentity({ appId: 'my-ag-hud', displayName: 'My AG HUD' });
  assert.equal(custom.homeDirName, '.my-ag-hud');
  assert.equal(custom.runtimeDirName, 'runtime');
  assert.equal(custom.backupDirName, 'backup');
  assert.equal(custom.launchAgentLabel, 'com.my-ag-hud.daemon');
  assert.equal(custom.macLauncherBundleId, 'com.my-ag-hud.launcher');
  assert.equal(custom.linuxServiceName, 'my-ag-hud.service');
  assert.equal(custom.winTaskName, 'MyAgHudDaemon');
  assert.equal(custom.macLogFileName, 'my-ag-hud.log');

  const homeDemo = path.join(path.sep, 'Users', 'demo');
  const paths = resolvePaths(undefined, { homeDir: homeDemo, platform: 'darwin', meta: custom });
  assert.equal(paths.configDir, path.join(homeDemo, '.my-ag-hud'));
  assert.equal(paths.runtimeDir, path.join(homeDemo, '.my-ag-hud', 'runtime'));
  assert.equal(paths.backupDir, path.join(homeDemo, '.my-ag-hud', 'backup'));
  assert.equal(paths.stateDir, path.join(homeDemo, '.my-ag-hud', 'state'));
  assert.equal(
    paths.launchAgentPlist,
    path.join(homeDemo, 'Library', 'LaunchAgents', 'com.my-ag-hud.daemon.plist')
  );

  const winPaths = resolvePaths(undefined, { homeDir: homeDemo, platform: 'win32', meta: custom });
  assert.equal(winPaths.winVbsFile, path.join(winPaths.stateDir, 'MyAgHudDaemon.vbs'));
  assert.notEqual(path.dirname(winPaths.winVbsFile), winPaths.runtimeDir);
  assert.equal(winPaths.logFile, path.join(winPaths.configDir, 'daemon.log'));
  assert.match(winPaths.defaultPortFile, /Antigravity[\\/]DevToolsActivePort$/);
});

test('isNodeVersionSupported and resolveStableNodeExecPath validate version and detect nvm/fnm', () => {
  assert.equal(isNodeVersionSupported('22.13.0', '22.13.0'), true);
  assert.equal(isNodeVersionSupported('24.15.0', '22.13.0'), true);
  assert.equal(isNodeVersionSupported('22.12.9', '22.13.0'), false);
  assert.equal(isNodeVersionSupported('20.19.0', '22.13.0'), false);

  const nvmRes = resolveStableNodeExecPath('/Users/demo/.nvm/versions/node/v24.15.0/bin/node', 'linux');
  assert.equal(nvmRes.isVersionManager, true);
  assert.equal(nvmRes.managerName, 'nvm');
  assert.match(nvmRes.warning || '', /nvm/);

  const sysRes = resolveStableNodeExecPath('/usr/bin/node', 'linux');
  assert.equal(sysRes.isVersionManager, false);
  assert.equal(sysRes.warning, null);
});

test('generateLaunchAgentPlist, systemd unit, and Windows VBS produce valid templates', () => {
  const xml = generateLaunchAgentPlist({
    label: LAUNCH_AGENT_LABEL,
    nodePath: '/opt/homebrew/bin/node',
    daemonPath: '/Users/demo/.antigravity-helper/runtime/daemon.mjs',
    logPath: '/Users/demo/Library/Logs/antigravity-helper.log',
    cwd: '/Users/demo/.antigravity-helper/runtime',
  });

  assert.match(xml, /<string>com\.antigravity-helper\.daemon<\/string>/);
  assert.match(xml, /<string>\/opt\/homebrew\/bin\/node<\/string>/);
  assert.match(xml, /<string>\/Users\/demo\/\.antigravity-helper\/runtime\/daemon\.mjs<\/string>/);
  assert.match(xml, /<key>KeepAlive<\/key>\s*<true\/>/);

  const unit = generateSystemdUserUnit({
    description: 'Antigravity Helper CDP Daemon',
    nodePath: '/usr/bin/node',
    daemonPath: '/home/demo/.antigravity-helper/runtime/daemon.mjs',
    cwd: '/home/demo/.antigravity-helper/runtime',
  });
  assert.match(unit, /ExecStart="\/usr\/bin\/node" "\/home\/demo\/\.antigravity-helper\/runtime\/daemon\.mjs"/);
  assert.match(unit, /Restart=always/);

  const vbs = generateWindowsVbsLauncher(
    'C:\\Program Files\\nodejs\\node.exe',
    'C:\\Users\\demo\\.antigravity-helper\\runtime\\daemon.mjs'
  );
  assert.match(vbs, /WScript\.Shell/);
  assert.match(vbs, /daemon\.mjs/);
});

test('parsePosixEtimeSeconds parses ps etime formats accurately', () => {
  assert.equal(parsePosixEtimeSeconds('00:08'), 8);
  assert.equal(parsePosixEtimeSeconds('02:15'), 135);
  assert.equal(parsePosixEtimeSeconds('01:02:03'), 3723);
  assert.equal(parsePosixEtimeSeconds('2-00:01:00'), 172860);
  assert.equal(parsePosixEtimeSeconds(''), Infinity);
});

test('evaluateColdStartDecision enforces window, active WAL, cooldown, and flag guards', () => {
  const baseProc = {
    pid: 1001,
    elapsedSec: 5,
    appPath: '/Applications/Antigravity.app',
    exePath: '/Applications/Antigravity.app/Contents/MacOS/Antigravity',
    hasCdpFlag: false,
    hasUpdatedFlag: false,
  };

  assert.equal(
    evaluateColdStartDecision({
      proc: { ...baseProc, hasCdpFlag: true },
      hasActivePort: false,
      hasActiveWal: false,
      guard: {},
      nowMs: 100_000,
    }).action,
    'skip'
  );

  assert.equal(
    evaluateColdStartDecision({
      proc: { ...baseProc, elapsedSec: 15 },
      hasActivePort: false,
      hasActiveWal: false,
      guard: {},
      nowMs: 100_000,
    }).action,
    'exempt'
  );

  assert.equal(
    evaluateColdStartDecision({
      proc: { ...baseProc, elapsedSec: 20, hasUpdatedFlag: true },
      hasActivePort: false,
      hasActiveWal: false,
      guard: {},
      nowMs: 100_000,
    }).action,
    'relaunch'
  );

  assert.equal(
    evaluateColdStartDecision({
      proc: baseProc,
      hasActivePort: false,
      hasActiveWal: true,
      guard: {},
      nowMs: 100_000,
    }).reason,
    'active-wal-write'
  );

  assert.equal(
    evaluateColdStartDecision({
      proc: baseProc,
      hasActivePort: false,
      hasActiveWal: false,
      guard: { lastRelaunchAtMs: 90_000, handledPids: [] },
      nowMs: 100_000,
    }).reason,
    'cooldown-active'
  );

  assert.equal(
    evaluateColdStartDecision({
      proc: baseProc,
      hasActivePort: false,
      hasActiveWal: false,
      guard: { lastRelaunchAtMs: 90_000, lastAttachedAtMs: 95_000, handledPids: [] },
      nowMs: 100_000,
    }).action,
    'relaunch'
  );
});

test('findActiveConversationWals detects recent WAL writes and ignores brand-new cold starts', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-wal-test-'));
  try {
    const walPath = path.join(tmpDir, 'conv-1.db-wal');
    fs.writeFileSync(walPath, Buffer.alloc(8192, 1));
    const nowMs = Date.now() + 1000;

    const detected = findActiveConversationWals(tmpDir, {
      windowSec: 15,
      procElapsedSec: 30,
      nowMs,
    });
    assert.equal(detected.length, 1);
    assert.equal(detected[0].file, 'conv-1.db-wal');

    const ignoredCold = findActiveConversationWals(tmpDir, {
      windowSec: 15,
      procElapsedSec: 2,
      nowMs,
    });
    assert.equal(ignoredCold.length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('macOS launcher and Linux desktop patch generators include CDP flag and marker', () => {
  const plist = generateMacLauncherInfoPlist({
    bundleId: 'com.antigravity-helper.launcher',
    displayName: 'Antigravity (Antigravity Helper)',
    version: '0.1.0',
    iconBase: 'icon',
  });
  assert.match(plist, /com\.antigravity-helper\.launcher/);
  assert.match(plist, /<key>LSUIElement<\/key>\s*<true\/>/);

  const script = generateMacLauncherScript('/Applications/Antigravity.app');
  assert.match(script, /--remote-debugging-port=0/);

  const desktop = patchLinuxDesktopEntry('[Desktop Entry]\nName=Antigravity\nExec=/usr/bin/antigravity %F\n');
  assert.match(desktop, /# X-AntigravityHelper=1/);
  assert.match(desktop, /Exec=\/usr\/bin\/antigravity %F --remote-debugging-port=0/);
  // Idempotent when patched twice
  const desktopTwice = patchLinuxDesktopEntry(desktop);
  assert.equal(desktopTwice, desktop);
});

test('isEligibleAntigravityTarget accepts Antigravity host pages and rejects browser tabs and splash screens', () => {
  assert.equal(
    isEligibleAntigravityTarget({
      id: '1',
      type: 'page',
      title: 'General Greeting - antigravity-helper - Antigravity',
      url: 'https://127.0.0.1:62273/c/d1590c2f-fcd3-4d43-bcbf-1c2c23cc4a91',
      webSocketDebuggerUrl: 'ws://127.0.0.1:62267/devtools/page/1',
    }),
    true
  );

  assert.equal(
    isEligibleAntigravityTarget({
      id: '2',
      type: 'page',
      title: 'Local Admin Dashboard',
      url: 'http://localhost:5566/dashboard',
      webSocketDebuggerUrl: 'ws://127.0.0.1:62267/devtools/page/2',
    }),
    false
  );

  assert.equal(
    isEligibleAntigravityTarget({
      id: '3',
      type: 'page',
      title: 'Antigravity Docs - Antigravity',
      url: 'https://antigravity.example.com/docs',
      webSocketDebuggerUrl: 'ws://127.0.0.1:62267/devtools/page/3',
    }),
    false
  );

  assert.equal(
    isEligibleAntigravityTarget({
      id: '4',
      type: 'page',
      title: 'data:text/html,<!doctype html>',
      url: 'data:text/html,<!doctype html>',
      webSocketDebuggerUrl: 'ws://127.0.0.1:62267/devtools/page/4',
    }),
    false
  );

  assert.equal(
    isEligibleAntigravityTarget({
      id: '5',
      type: 'page',
      title: 'Launchpad - Antigravity',
      url: 'https://127.0.0.1:62273/',
      webSocketDebuggerUrl: 'ws://127.0.0.1:62267/devtools/page/5',
    }),
    false
  );
});

test('stopDaemonByPidFile refuses to kill unrelated recycled PIDs and removes stale pid file', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-pid-guard-'));
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], {
    stdio: 'ignore',
  });
  try {
    assert.ok(child.pid && child.pid > 0);
    const pidFile = path.join(tmpDir, 'daemon.pid');
    fs.writeFileSync(pidFile, `${child.pid}\n`, 'utf8');

    const killed = stopDaemonByPidFile(pidFile, process.pid);
    assert.equal(killed, false);
    assert.equal(isPidAlive(child.pid), true);
    assert.equal(fs.existsSync(pidFile), false);
  } finally {
    try {
      child.kill('SIGKILL');
    } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
