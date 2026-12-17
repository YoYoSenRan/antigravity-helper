import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { isEligibleAntigravityTarget } from '../../src/node/core/bridge.ts';
import { classifyHostDataWatchEvent } from '../../src/node/core/runner.ts';
import {
  buildCleanHostEnv,
  createColdStartRelaunchController,
  evaluateColdStartDecision,
  findActiveConversationWals,
  generateMacLauncherInfoPlist,
  generateMacLauncherScript,
  isPidAlive,
  isSameBootSession,
  normalizeGuardForBoot,
  parseMacBootTimeSec,
  parsePosixEtimeSeconds,
  patchLinuxDesktopEntry,
} from '../../src/node/system/relaunch.ts';
import { DEFAULT_CONFIG } from '../../src/shared/core/config.ts';
import {
  acquireDevLease,
  isDevLeaseActive,
  isDevStandbyAcked,
  readDevLease,
  releaseDevLease,
  removeDevStandby,
  waitForDevStandbyAck,
  writeDevStandby,
} from '../../src/node/system/dev-lease.ts';
import {
  DAEMON_NODE_ARGS,
  generateLaunchAgentPlist,
  generateSystemdUserUnit,
  generateWindowsVbsLauncher,
  installLaunchAgent,
  isRunningProductionDaemon,
  LAUNCH_AGENT_LABEL,
  stopDaemonByPidFile,
} from '../../src/node/system/service.ts';
import {
  isNodeVersionSupported,
  parsePortFileContent,
  resolvePaths,
  resolveStableNodeExecPath,
} from '../../src/node/core/paths.ts';
import { deriveAppIdentity } from '../../src/shared/core/meta.ts';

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
  for (const arg of DAEMON_NODE_ARGS) {
    assert.ok(xml.includes(`<string>${arg}</string>`));
  }
  assert.match(xml, /<string>\/Users\/demo\/\.antigravity-helper\/runtime\/daemon\.mjs<\/string>/);
  assert.match(xml, /<key>KeepAlive<\/key>\s*<true\/>/);

  const unit = generateSystemdUserUnit({
    description: 'Antigravity Helper CDP Daemon',
    nodePath: '/usr/bin/node',
    daemonPath: '/home/demo/.antigravity-helper/runtime/daemon.mjs',
    cwd: '/home/demo/.antigravity-helper/runtime',
  });
  const escapedFlags = DAEMON_NODE_ARGS.join(' ').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  assert.match(
    unit,
    new RegExp(`ExecStart="/usr/bin/node" ${escapedFlags} "/home/demo/\\.antigravity-helper/runtime/daemon\\.mjs"`)
  );
  assert.match(unit, /Restart=always/);

  const vbs = generateWindowsVbsLauncher(
    'C:\\Program Files\\nodejs\\node.exe',
    'C:\\Users\\demo\\.antigravity-helper\\runtime\\daemon.mjs'
  );
  assert.match(vbs, /WScript\.Shell/);
  assert.ok(vbs.includes(DAEMON_NODE_ARGS.join(' ')));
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

  assert.equal(
    evaluateColdStartDecision({
      proc: baseProc,
      hasActivePort: false,
      hasActiveWal: false,
      guard: { handledPids: [1001] },
      nowMs: 100_000,
    }).reason,
    'pid-already-handled'
  );

  assert.equal(
    evaluateColdStartDecision({
      proc: { ...baseProc, elapsedSec: 25 },
      hasActivePort: false,
      hasActiveWal: false,
      guard: {},
      nowMs: 100_000,
      isBootInitialScan: true,
    }).action,
    'relaunch'
  );

  assert.equal(
    evaluateColdStartDecision({
      proc: { ...baseProc, elapsedSec: 31 },
      hasActivePort: false,
      hasActiveWal: false,
      guard: {},
      nowMs: 100_000,
      isBootInitialScan: true,
    }).reason,
    'uptime-exceeded'
  );
});

test('boot stamp parsing and guard normalization flush stale PIDs after reboot', () => {
  assert.equal(
    parseMacBootTimeSec('{ sec = 1797470203, usec = 68847 } Thu Dec 17 09:16:43 2026'),
    1797470203
  );
  assert.equal(parseMacBootTimeSec('invalid'), null);

  assert.equal(isSameBootSession({ bootTimeSec: 1_000_000 }, { bootTimeSec: 1_000_045 }), true);
  assert.equal(isSameBootSession({ bootTimeSec: 1_000_000 }, { bootTimeSec: 1_000_200 }), false);
  assert.equal(isSameBootSession({ bootId: 'abc' }, { bootId: 'abc' }), true);
  assert.equal(isSameBootSession({ bootId: 'abc' }, { bootId: 'def' }), false);

  const stale = {
    bootTimeSec: 1_000_000,
    handledPids: [1258, 2381],
    lastRelaunchAtMs: 999_000,
  };
  assert.deepEqual(normalizeGuardForBoot(stale, { bootTimeSec: 1_005_000 }), {
    bootTimeSec: 1_005_000,
  });
  assert.deepEqual(normalizeGuardForBoot({ handledPids: [1258] }, { bootTimeSec: 1_005_000 }), {
    bootTimeSec: 1_005_000,
  });
  assert.deepEqual(normalizeGuardForBoot(stale, { bootTimeSec: 1_000_010 }), {
    ...stale,
    bootTimeSec: 1_000_010,
  });
});

test('classifyHostDataWatchEvent only passes instance lock and DevTools port filenames', () => {
  assert.equal(classifyHostDataWatchEvent('SingletonLock'), 'lock');
  assert.equal(classifyHostDataWatchEvent('lockfile'), 'lock');
  assert.equal(classifyHostDataWatchEvent('DevToolsActivePort'), 'port');
  assert.equal(classifyHostDataWatchEvent('CustomPort', 'CustomPort'), 'port');
  assert.equal(classifyHostDataWatchEvent(null), 'lock');
  assert.equal(classifyHostDataWatchEvent('Preferences'), null);
  assert.equal(classifyHostDataWatchEvent('DIPS-wal'), null);
});

test('cold-start controller logs skips, notifies once per PID, bypasses backoff on force, and resets guard on reboot', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-relaunch-ctrl-'));
  try {
    const paths = resolvePaths(DEFAULT_CONFIG, { baseDir: tmpDir, platform: 'darwin' });
    fs.mkdirSync(paths.stateDir, { recursive: true });
    fs.writeFileSync(
      paths.relaunchGuardFile,
      JSON.stringify({ bootTimeSec: 1000, handledPids: [2381], lastRelaunchAtMs: Date.now() })
    );

    const logs: string[] = [];
    const notifications: Array<{ title: string; body: string }> = [];
    let probeCalls = 0;
    let procs: Array<{
      pid: number;
      elapsedSec: number;
      appPath: string;
      exePath: string;
      hasCdpFlag: boolean;
      hasUpdatedFlag: boolean;
    }> = [];
    let walActive = false;
    let alive = new Set<number>([2381]);

    const ctrl = createColdStartRelaunchController(
      (msg) => logs.push(msg),
      {
        platform: 'darwin',
        bootStamp: { bootTimeSec: 5000 },
        getSystemUptimeSec: () => 20,
        probeProcesses: async () => {
          probeCalls += 1;
          return procs;
        },
        findActiveWals: () => (walActive ? [{ file: 'conv.db-wal', ageMs: 500, bytes: 8192 }] : []),
        checkPidAlive: (pid) => alive.has(pid),
        notify: (title, body) => notifications.push({ title, body }),
      }
    );

    // 3 empty polls build idleProbeStreak to 3; 4th regular poll is backed off, force poll penetrates.
    await ctrl.maybeRelaunch({ config: DEFAULT_CONFIG, paths, hasReachableCdp: false });
    await ctrl.maybeRelaunch({ config: DEFAULT_CONFIG, paths, hasReachableCdp: false });
    await ctrl.maybeRelaunch({ config: DEFAULT_CONFIG, paths, hasReachableCdp: false });
    await ctrl.maybeRelaunch({ config: DEFAULT_CONFIG, paths, hasReachableCdp: false });
    assert.equal(probeCalls, 3);

    // Reused PID 2381 from previous boot hits active WAL instead of stale pid-already-handled; logs and notifies once.
    walActive = true;
    procs = [
      {
        pid: 2381,
        elapsedSec: 5,
        appPath: '/Applications/Antigravity.app',
        exePath: '/Applications/Antigravity.app/Contents/MacOS/Antigravity',
        hasCdpFlag: false,
        hasUpdatedFlag: false,
      },
    ];
    await ctrl.maybeRelaunch({ config: DEFAULT_CONFIG, paths, hasReachableCdp: false, force: true });
    assert.equal(probeCalls, 4);
    assert.ok(logs.some((l) => l.includes('conversation WAL file(s) were active')));
    assert.ok(!logs.some((l) => l.includes('already handled')));
    assert.equal(notifications.length, 1);

    // Stale guard on disk was replaced with the new bootTimeSec.
    const flushedGuard = JSON.parse(fs.readFileSync(paths.relaunchGuardFile, 'utf8'));
    assert.deepEqual(flushedGuard, { bootTimeSec: 5000 });

    // While PID 2381 remains alive, macOS skips re-probing and never emits duplicate notifications.
    await ctrl.maybeRelaunch({ config: DEFAULT_CONFIG, paths, hasReachableCdp: false, force: true });
    assert.equal(probeCalls, 4);
    assert.equal(notifications.length, 1);

    // After first probe completed, a fresh 25s process exceeds the normal 12s window (no longer boot-initial 30s).
    alive = new Set<number>([3478]);
    walActive = false;
    procs = [{ ...procs[0], pid: 3478, elapsedSec: 25 }];
    await ctrl.maybeRelaunch({ config: DEFAULT_CONFIG, paths, hasReachableCdp: false, force: true });
    assert.equal(probeCalls, 5);
    assert.ok(logs.some((l) => l.includes('PID 3478, uptime 25s, window 12s')));
    assert.equal(notifications.length, 2);

    // Same-boot handled PID logs pid-already-handled and does not emit a notification.
    fs.writeFileSync(
      paths.relaunchGuardFile,
      JSON.stringify({ bootTimeSec: 5000, handledPids: [4001] })
    );
    alive = new Set<number>([4001]);
    procs = [{ ...procs[0], pid: 4001, elapsedSec: 2 }];
    await ctrl.maybeRelaunch({ config: DEFAULT_CONFIG, paths, hasReachableCdp: false, force: true });
    assert.ok(logs.some((l) => l.includes('PID 4001') && l.includes('already handled')));
    assert.equal(notifications.length, 2);

    // Boot-initial scan grants 30s window to a 25s process (checked via active WAL so no real relaunch spawns).
    const bootLogs: string[] = [];
    const bootCtrl = createColdStartRelaunchController(
      (msg) => bootLogs.push(msg),
      {
        platform: 'darwin',
        bootStamp: { bootTimeSec: 5000 },
        getSystemUptimeSec: () => 30,
        probeProcesses: async () => [{ ...procs[0], pid: 5001, elapsedSec: 25 }],
        findActiveWals: () => [{ file: 'boot.db-wal', ageMs: 100, bytes: 8192 }],
        checkPidAlive: () => true,
      }
    );
    await bootCtrl.maybeRelaunch({ config: DEFAULT_CONFIG, paths, hasReachableCdp: false });
    assert.ok(bootLogs.some((l) => l.includes('conversation WAL file(s) were active')));
    assert.ok(!bootLogs.some((l) => l.includes('window 12s')));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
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
  assert.match(script, /unset ELECTRON_RUN_AS_NODE/);
  assert.match(script, /--remote-debugging-port=0/);
  assert.doesNotMatch(script, /GOMEMLIMIT=/);

  const limitedScript = generateMacLauncherScript('/Applications/Antigravity.app', undefined, {
    goMemLimitGb: 4,
  });
  assert.match(limitedScript, /--env "GOMEMLIMIT=4GiB" --env "GOGC=50"/);

  const cleanDefault = buildCleanHostEnv(
    {
      PATH: '/usr/bin',
      HOME: '/Users/tester',
      ELECTRON_RUN_AS_NODE: '1',
      ELECTRON_NO_ATTACH_CONSOLE: '1',
      NODE_OPTIONS: '--max-old-space-size=64',
      ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9999',
      AGY_TOKEN: 'secret',
      PORT: '3000',
    },
    { goMemLimitGb: 0, platform: 'darwin' }
  );
  assert.equal(cleanDefault.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(cleanDefault.NODE_OPTIONS, undefined);
  assert.equal(cleanDefault.ANTIGRAVITY_LS_ADDRESS, undefined);
  assert.equal(cleanDefault.AGY_TOKEN, undefined);
  assert.equal(cleanDefault.PORT, undefined);
  assert.equal(cleanDefault.GOMEMLIMIT, undefined);
  assert.equal(cleanDefault.HOME, '/Users/tester');

  const cleanLimited = buildCleanHostEnv(
    { HOME: '/Users/tester', ELECTRON_RUN_AS_NODE: '1' },
    { goMemLimitGb: 6, platform: 'darwin' }
  );
  assert.equal(cleanLimited.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(cleanLimited.GOMEMLIMIT, '6GiB');
  assert.equal(cleanLimited.GOGC, '50');
  assert.match(String(cleanLimited.PATH || ''), /\/usr\/bin/);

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
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {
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

test('dev lease lifecycle enforces exclusivity, cleans stale/recycled PIDs, and respects tokens', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-dev-lease-'));
  try {
    const leaseFile = path.join(tmpDir, 'dev.lease.json');
    const paths = resolvePaths(undefined, { homeDir: tmpDir, platform: 'darwin' });
    assert.equal(paths.devLeaseFile, path.join(paths.stateDir, 'dev.lease.json'));
    assert.equal(paths.devStandbyFile, path.join(paths.stateDir, 'dev.standby.json'));

    const alive = new Set<number>([41001, 41002]);
    const commands = new Map<number, string>([
      [41001, 'node /repo/scripts/dev.mjs'],
      [41002, 'node /repo/scripts/dev.mjs'],
    ]);
    const isAliveFn = (pid: number) => alive.has(pid);
    const isCmdMatchFn = (pid: number, re: RegExp) => re.test(commands.get(pid) ?? '');

    const first = acquireDevLease(leaseFile, {
      pid: 41001,
      token: 'tok-1',
      cwd: '/repo',
      isPidAliveFn: isAliveFn,
      isPidCommandMatchFn: isCmdMatchFn,
    });
    assert.equal(first.ok, true);
    assert.equal(readDevLease(leaseFile)?.token, 'tok-1');

    // A second concurrent dev instance must fail fast rather than clobbering the active lease.
    const second = acquireDevLease(leaseFile, {
      pid: 41002,
      token: 'tok-2',
      isPidAliveFn: isAliveFn,
      isPidCommandMatchFn: isCmdMatchFn,
    });
    assert.equal(second.ok, false);
    if (!second.ok) {
      assert.equal(second.existing.pid, 41001);
      assert.equal(second.existing.token, 'tok-1');
    }

    // Wrong token must never release someone else's lease.
    assert.equal(releaseDevLease(leaseFile, 'tok-wrong'), false);
    assert.equal(readDevLease(leaseFile)?.token, 'tok-1');

    // Recycled PID running an unrelated command is treated as stale and cleaned up.
    commands.set(41001, '/usr/bin/unrelated-app');
    assert.equal(
      isDevLeaseActive(leaseFile, {
        verifyCommand: true,
        cleanupStale: true,
        isPidAliveFn: isAliveFn,
        isPidCommandMatchFn: isCmdMatchFn,
      }),
      null
    );
    assert.equal(fs.existsSync(leaseFile), false);

    // Dead PID lease is also cleaned up automatically so a new dev instance can acquire immediately.
    const third = acquireDevLease(leaseFile, {
      pid: 41002,
      token: 'tok-3',
      isPidAliveFn: isAliveFn,
      isPidCommandMatchFn: isCmdMatchFn,
    });
    assert.equal(third.ok, true);
    alive.delete(41002);
    assert.equal(
      isDevLeaseActive(leaseFile, {
        verifyCommand: true,
        cleanupStale: true,
        isPidAliveFn: isAliveFn,
        isPidCommandMatchFn: isCmdMatchFn,
      }),
      null
    );
    assert.equal(fs.existsSync(leaseFile), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('waitForDevStandbyAck resolves on async ack, prod exit, and timeout', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-dev-standby-'));
  try {
    const standbyFile = path.join(tmpDir, 'dev.standby.json');
    const lease = { pid: 52001, token: 'tok-ack' };

    // 1. Async ACK written by production daemon after suspending bridge.
    let prodAlive = true;
    const ackTimer = setTimeout(() => {
      writeDevStandby(standbyFile, {
        prodPid: 62001,
        leasePid: lease.pid,
        token: lease.token,
        enteredAt: Date.now(),
      });
    }, 40);
    try {
      const ackRes = await waitForDevStandbyAck({
        standbyFile,
        lease,
        prodPid: 62001,
        timeoutMs: 1000,
        pollIntervalMs: 20,
        isPidAliveFn: (pid) => pid === 62001 && prodAlive,
      });
      assert.equal(ackRes.status, 'acked');
      assert.ok(isDevStandbyAcked(standbyFile, lease, 62001, { isPidAliveFn: () => true }));
    } finally {
      clearTimeout(ackTimer);
    }

    // Removing standby with wrong PID is ignored; matching PID removes it.
    assert.equal(removeDevStandby(standbyFile, 99999), false);
    assert.equal(fs.existsSync(standbyFile), true);
    assert.equal(removeDevStandby(standbyFile, 62001), true);
    assert.equal(fs.existsSync(standbyFile), false);

    // 2. Old production daemon that never acknowledges hits timeout cleanly.
    const timeoutRes = await waitForDevStandbyAck({
      standbyFile,
      lease,
      prodPid: 62002,
      timeoutMs: 80,
      pollIntervalMs: 20,
      isPidAliveFn: () => true,
    });
    assert.equal(timeoutRes.status, 'timeout');

    // 3. Production daemon exiting mid-handshake returns prod-exited instead of timing out.
    let exitingAlive = true;
    const exitTimer = setTimeout(() => {
      exitingAlive = false;
    }, 30);
    try {
      const exitRes = await waitForDevStandbyAck({
        standbyFile,
        lease,
        prodPid: 62003,
        timeoutMs: 1000,
        pollIntervalMs: 20,
        isPidAliveFn: () => exitingAlive,
      });
      assert.equal(exitRes.status, 'prod-exited');
    } finally {
      clearTimeout(exitTimer);
    }

    // 4. isRunningProductionDaemon ignores unrelated process PIDs written into daemon.pid.
    const fakeProc = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {
      stdio: 'ignore',
    });
    try {
      const pidFile = path.join(tmpDir, 'daemon.pid');
      fs.writeFileSync(pidFile, `${fakeProc.pid}\n`, 'utf8');
      assert.equal(isRunningProductionDaemon(pidFile, process.pid).running, false);
    } finally {
      try {
        fakeProc.kill('SIGKILL');
      } catch {}
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('installLaunchAgent restarts asynchronously without bootout when running inside its own LaunchAgent', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-launch-agent-'));
  try {
    const plistPath = path.join(tmpDir, 'LaunchAgents', `${LAUNCH_AGENT_LABEL}.plist`);
    const logPath = path.join(tmpDir, 'Logs', 'antigravity-helper.log');
    const params = {
      label: LAUNCH_AGENT_LABEL,
      nodePath: '/opt/homebrew/bin/node',
      daemonPath: '/Users/demo/.antigravity-helper/runtime/daemon.mjs',
      logPath,
      cwd: '/Users/demo/.antigravity-helper/runtime',
    };

    const detachedCalls: Array<{ command: string; args: readonly string[] }> = [];
    const execCalls: Array<{ file: string; args: readonly string[] }> = [];
    const syncCalls: Array<{ command: string; args: readonly string[] }> = [];

    const restartedInPlace = installLaunchAgent(plistPath, params, {
      platform: 'darwin',
      uid: 501,
      xpcServiceName: LAUNCH_AGENT_LABEL,
      spawnDetached: (command, args) => {
        detachedCalls.push({ command, args });
      },
      execFileSyncImpl: (file, args) => {
        execCalls.push({ file, args });
      },
      spawnSyncImpl: (command, args) => {
        syncCalls.push({ command, args });
        return { status: 0 };
      },
    });

    assert.equal(restartedInPlace, true);
    assert.equal(fs.existsSync(plistPath), true);
    assert.deepEqual(detachedCalls, [
      { command: 'launchctl', args: ['kickstart', '-k', `gui/501/${LAUNCH_AGENT_LABEL}`] },
    ]);
    // Never block synchronously or run bootout inside the LaunchAgent itself.
    assert.equal(execCalls.length, 0);
    assert.equal(syncCalls.length, 0);

    // External caller (e.g. CLI install/update) runs bootout -> bootstrap -> kickstart.
    const externalDetached: Array<{ command: string; args: readonly string[] }> = [];
    const externalExec: Array<{ file: string; args: readonly string[] }> = [];
    const externalSync: Array<{ command: string; args: readonly string[] }> = [];

    const externalInPlace = installLaunchAgent(plistPath, params, {
      platform: 'darwin',
      uid: 501,
      xpcServiceName: '0',
      spawnDetached: (command, args) => {
        externalDetached.push({ command, args });
      },
      execFileSyncImpl: (file, args) => {
        externalExec.push({ file, args });
      },
      spawnSyncImpl: (command, args) => {
        externalSync.push({ command, args });
        return { status: 0 };
      },
    });

    assert.equal(externalInPlace, false);
    assert.equal(externalDetached.length, 0);
    assert.deepEqual(externalExec, [
      { file: 'launchctl', args: ['bootout', 'gui/501', plistPath] },
      { file: 'launchctl', args: ['bootstrap', 'gui/501', plistPath] },
    ]);
    assert.deepEqual(externalSync, [
      { command: 'launchctl', args: ['kickstart', '-k', `gui/501/${LAUNCH_AGENT_LABEL}`] },
    ]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
