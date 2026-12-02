import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { isEligibleAntigravityTarget } from '../src/daemon/cdp-bridge.ts';
import {
  evaluateColdStartDecision,
  findActiveConversationWals,
  generateMacLauncherInfoPlist,
  generateMacLauncherScript,
  parsePosixEtimeSeconds,
  patchLinuxDesktopEntry,
} from '../src/daemon/cdp-relaunch.ts';
import {
  generateLaunchAgentPlist,
  generateSystemdUserUnit,
  generateWindowsVbsLauncher,
  LAUNCH_AGENT_LABEL,
} from '../src/daemon/launcher.ts';
import {
  isNodeVersionSupported,
  parsePortFileContent,
  resolvePaths,
  resolveStableNodeExecPath,
} from '../src/daemon/paths.ts';
import { deriveAppIdentity } from '../src/shared/app-meta.ts';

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

  const paths = resolvePaths(undefined, { homeDir: '/Users/demo', platform: 'darwin', meta: custom });
  assert.equal(paths.configDir, '/Users/demo/.my-ag-hud');
  assert.equal(paths.runtimeDir, '/Users/demo/.my-ag-hud/runtime');
  assert.equal(paths.backupDir, '/Users/demo/.my-ag-hud/backup');
  assert.equal(paths.stateDir, '/Users/demo/.my-ag-hud/state');
  assert.equal(paths.launchAgentPlist, '/Users/demo/Library/LaunchAgents/com.my-ag-hud.daemon.plist');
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
    daemonPath: '/Users/demo/.antigravity-theme/runtime/daemon.mjs',
    logPath: '/Users/demo/Library/Logs/antigravity-theme.log',
    cwd: '/Users/demo/.antigravity-theme/runtime',
  });

  assert.match(xml, /<string>com\.antigravity-theme\.daemon<\/string>/);
  assert.match(xml, /<string>\/opt\/homebrew\/bin\/node<\/string>/);
  assert.match(xml, /<string>\/Users\/demo\/\.antigravity-theme\/runtime\/daemon\.mjs<\/string>/);
  assert.match(xml, /<key>KeepAlive<\/key>\s*<true\/>/);

  const unit = generateSystemdUserUnit({
    description: 'Antigravity Theme CDP Daemon',
    nodePath: '/usr/bin/node',
    daemonPath: '/home/demo/.antigravity-theme/runtime/daemon.mjs',
    cwd: '/home/demo/.antigravity-theme/runtime',
  });
  assert.match(unit, /ExecStart="\/usr\/bin\/node" "\/home\/demo\/\.antigravity-theme\/runtime\/daemon\.mjs"/);
  assert.match(unit, /Restart=always/);

  const vbs = generateWindowsVbsLauncher(
    'C:\\Program Files\\nodejs\\node.exe',
    'C:\\Users\\demo\\.antigravity-theme\\runtime\\daemon.mjs'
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
    bundleId: 'com.antigravity-theme.launcher',
    displayName: 'Antigravity (Antigravity Theme)',
    version: '0.1.0',
    iconBase: 'icon',
  });
  assert.match(plist, /com\.antigravity-theme\.launcher/);
  assert.match(plist, /<key>LSUIElement<\/key>\s*<true\/>/);

  const script = generateMacLauncherScript('/Applications/Antigravity.app');
  assert.match(script, /--remote-debugging-port=0/);

  const desktop = patchLinuxDesktopEntry('[Desktop Entry]\nName=Antigravity\nExec=/usr/bin/antigravity %F\n');
  assert.match(desktop, /# X-AntigravityTheme=1/);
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
      title: 'General Greeting - antigravity-theme - Antigravity',
      url: 'https://127.0.0.1:62273/c/d1590c2f-fcd3-4d43-bcbf-1c2c23cc4a91',
      webSocketDebuggerUrl: 'ws://127.0.0.1:62267/devtools/page/1',
    }),
    true
  );

  assert.equal(
    isEligibleAntigravityTarget({
      id: '2',
      type: 'page',
      title: '心选企业管理后台',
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
