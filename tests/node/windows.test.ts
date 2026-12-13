import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { discoverCdpPort, resolveActivePortFile } from '../../src/node/core/bridge.ts';
import {
  buildManifestFromDir,
  deployFromMemoryBuffers,
  rollbackBundles,
} from '../../src/node/system/manifest.ts';
import { resolvePaths } from '../../src/node/core/paths.ts';
import {
  ensureCdpLauncher,
  isPidAlive,
  probeAntigravityHostProcesses,
  removeCdpLauncher,
  sleepSync,
} from '../../src/node/system/relaunch.ts';
import { appendDaemonLogFile } from '../../src/node/core/runner.ts';
import {
  generateWindowsVbsLauncher,
  inspectServiceStatus,
  stopDaemonByPidFile,
} from '../../src/node/system/service.ts';
import { DEFAULT_CONFIG } from '../../src/shared/core/config.ts';
import { APP_BUNDLE_FILES, APP_META, deriveAppIdentity, type AppBundleFileName } from '../../src/shared/core/meta.ts';

function makeDummyBundleBuffers(version: string): {
  manifest: ReturnType<typeof buildManifestFromDir>;
  buffers: Record<AppBundleFileName, Buffer>;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-win-bundle-'));
  try {
    const buffers = {} as Record<AppBundleFileName, Buffer>;
    for (const name of APP_BUNDLE_FILES) {
      const content =
        name === 'daemon.mjs'
          ? `// v${version}\nsetTimeout(() => {}, 30_000);\n`
          : `/* ${name} v${version} */\n`;
      const buf = Buffer.from(content, 'utf8');
      fs.writeFileSync(path.join(dir, name), buf);
      buffers[name] = buf;
    }
    const manifest = buildManifestFromDir(dir, { version });
    return { manifest, buffers };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function waitUntil(predicate: () => boolean, timeoutMs = 8000, stepMs = 80): boolean {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    sleepSync(stepMs);
  }
  return predicate();
}

test('Windows VBS launcher lives in stateDir and survives runtime deploy and rollback swaps', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-win-vbs-state-'));
  try {
    const paths = resolvePaths(undefined, {
      homeDir: root,
      baseDir: path.join(root, '.antigravity-helper'),
      platform: 'win32',
    });
    assert.equal(path.dirname(paths.winVbsFile), paths.stateDir);
    assert.notEqual(path.dirname(paths.winVbsFile), paths.runtimeDir);

    fs.mkdirSync(path.dirname(paths.winVbsFile), { recursive: true });
    fs.writeFileSync(
      paths.winVbsFile,
      generateWindowsVbsLauncher(
        'C:\\Program Files\\nodejs\\node.exe',
        path.join(paths.runtimeDir, 'daemon.mjs')
      ),
      'utf16le'
    );

    const v1 = makeDummyBundleBuffers('1.0.0');
    deployFromMemoryBuffers(v1.manifest, v1.buffers, paths.runtimeDir, paths.backupDir);
    assert.equal(fs.existsSync(paths.winVbsFile), true);

    const v2 = makeDummyBundleBuffers('2.0.0');
    deployFromMemoryBuffers(v2.manifest, v2.buffers, paths.runtimeDir, paths.backupDir);
    assert.equal(fs.existsSync(paths.winVbsFile), true);

    rollbackBundles(paths.runtimeDir, paths.backupDir);
    assert.equal(fs.existsSync(paths.winVbsFile), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test('appendDaemonLogFile creates parent directories, appends lines, and truncates over maxBytes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-log-test-'));
  try {
    const logFile = path.join(root, 'nested', 'daemon.log');
    appendDaemonLogFile(logFile, 'first-line', 64);
    appendDaemonLogFile(logFile, 'second-line', 64);
    const initial = fs.readFileSync(logFile, 'utf8');
    assert.match(initial, /first-line/);
    assert.match(initial, /second-line/);

    appendDaemonLogFile(logFile, 'x'.repeat(80), 64);
    appendDaemonLogFile(logFile, 'after-rotate', 64);
    const rotated = fs.readFileSync(logFile, 'utf8');
    assert.equal(rotated, 'after-rotate\n');
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test('stopDaemonByPidFile identifies and stops a real daemon.mjs process and removes pid file', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-stop-daemon-'));
  const scriptPath = path.join(root, 'daemon.mjs');
  const pidFile = path.join(root, 'daemon.pid');
  fs.writeFileSync(scriptPath, 'setTimeout(() => {}, 30000);\n', 'utf8');

  // Spawn via a short-lived launcher so the daemon is reparented (no POSIX zombie blocking sync reap).
  const launcherCode = [
    `const { spawn } = require('node:child_process');`,
    `const c = spawn(process.execPath, [${JSON.stringify(scriptPath)}], { detached: true, stdio: 'ignore', windowsHide: true });`,
    `c.unref();`,
    `process.stdout.write(String(c.pid));`,
  ].join(' ');
  const launch = spawnSync(process.execPath, ['-e', launcherCode], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
  });
  assert.equal(launch.status, 0, launch.stderr);
  const daemonPid = Number.parseInt(String(launch.stdout || '').trim(), 10);
  assert.ok(Number.isInteger(daemonPid) && daemonPid > 0);

  try {
    assert.equal(isPidAlive(daemonPid), true);
    fs.writeFileSync(pidFile, `${daemonPid}\n`, 'utf8');

    const stopped = stopDaemonByPidFile(pidFile, process.pid);
    assert.equal(stopped, true);
    assert.equal(isPidAlive(daemonPid), false);
    assert.equal(fs.existsSync(pidFile), false);
  } finally {
    try {
      if (isPidAlive(daemonPid)) {
        process.kill(daemonPid, 'SIGKILL');
        for (let i = 0; i < 40 && isPidAlive(daemonPid); i += 1) sleepSync(50);
      }
    } catch {}
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('resolveActivePortFile and discoverCdpPort probe both AppData and LocalAppData on win32 and honor custom portFile', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-win-port-'));
  const prevAppData = process.env.APPDATA;
  const prevLocalAppData = process.env.LOCALAPPDATA;
  try {
    const roaming = path.join(root, 'AppData', 'Roaming');
    const local = path.join(root, 'AppData', 'Local');
    process.env.APPDATA = roaming;
    process.env.LOCALAPPDATA = local;

    const paths = resolvePaths(undefined, { homeDir: root, platform: 'win32' });
    const roamingPortFile = path.join(roaming, 'Antigravity', 'DevToolsActivePort');
    const localPortFile = path.join(local, 'Antigravity', 'DevToolsActivePort');
    assert.deepEqual(paths.portFileCandidates, [roamingPortFile, localPortFile]);

    // Fallback to LocalAppData when Roaming port file does not exist.
    fs.mkdirSync(path.dirname(localPortFile), { recursive: true });
    fs.writeFileSync(localPortFile, '51234\n/devtools/browser/local\n', 'utf8');
    assert.deepEqual(resolveActivePortFile(paths), { file: localPortFile, port: 51234 });
    assert.equal(discoverCdpPort(paths, DEFAULT_CONFIG), 51234);

    // When both exist, pick the newer file by mtime.
    fs.mkdirSync(path.dirname(roamingPortFile), { recursive: true });
    fs.writeFileSync(roamingPortFile, '59876\n/devtools/browser/roaming\n', 'utf8');
    const nowSec = Math.floor(Date.now() / 1000);
    fs.utimesSync(localPortFile, nowSec - 60, nowSec - 60);
    fs.utimesSync(roamingPortFile, nowSec, nowSec);
    assert.deepEqual(resolveActivePortFile(paths), { file: roamingPortFile, port: 59876 });
    assert.equal(discoverCdpPort(paths, DEFAULT_CONFIG), 59876);

    // Explicit custom portFile disables multi-candidate scanning.
    const customPortFile = path.join(root, 'custom-port');
    const customCfg = {
      ...DEFAULT_CONFIG,
      cdp: { ...DEFAULT_CONFIG.cdp, portFile: customPortFile, fallbackPort: 9444 },
    };
    const customPaths = resolvePaths(customCfg, { homeDir: root, platform: 'win32' });
    assert.deepEqual(customPaths.portFileCandidates, [customPortFile]);
    assert.equal(resolveActivePortFile(customPaths), null);
    assert.equal(discoverCdpPort(customPaths, customCfg), 9444);
  } finally {
    if (prevAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = prevAppData;
    if (prevLocalAppData === undefined) delete process.env.LOCALAPPDATA;
    else process.env.LOCALAPPDATA = prevLocalAppData;
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

test(
  'Windows integration: inspectServiceStatus detects missing autostart entries when only VBS exists',
  { skip: process.platform !== 'win32' },
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-win-svc-status-'));
    try {
      const testMeta = deriveAppIdentity({
        appId: `agt-ci-probe-${process.pid}`,
        displayName: 'AGT CI Probe',
      });
      const paths = resolvePaths(undefined, {
        homeDir: root,
        baseDir: path.join(root, '.agt'),
        platform: 'win32',
        meta: testMeta,
      });

      const emptyStatus = inspectServiceStatus(paths, testMeta);
      assert.equal(emptyStatus.installed, false);
      assert.equal(emptyStatus.method, 'none');

      fs.mkdirSync(path.dirname(paths.winVbsFile), { recursive: true });
      fs.writeFileSync(
        paths.winVbsFile,
        generateWindowsVbsLauncher(process.execPath, path.join(paths.runtimeDir, 'daemon.mjs')),
        'utf16le'
      );
      const vbsOnlyStatus = inspectServiceStatus(paths, testMeta);
      assert.equal(vbsOnlyStatus.installed, false);
      assert.equal(vbsOnlyStatus.method, 'vbs-only');
      assert.match(vbsOnlyStatus.detail || '', /antivirus/i);
    } finally {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  }
);

test(
  'Windows integration: ensureCdpLauncher and removeCdpLauncher patch, keep idempotent, and restore .lnk shortcuts',
  { skip: process.platform !== 'win32' },
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-win-lnk-space '));
    try {
      const stagingDir = path.join(root, 'staging');
      const lnkDir = path.join(root, '中文 快捷方式');
      fs.mkdirSync(stagingDir, { recursive: true });
      fs.mkdirSync(lnkDir, { recursive: true });
      const fakeAgExe = path.join(root, 'Antigravity.exe');
      const fakeOtherExe = path.join(root, 'OtherApp.exe');
      fs.writeFileSync(fakeAgExe, '');
      fs.writeFileSync(fakeOtherExe, '');

      const stagedPlain = path.join(stagingDir, 'Antigravity.lnk');
      const stagedArgs = path.join(stagingDir, 'Antigravity Work.lnk');
      const stagedOther = path.join(stagingDir, 'Other.lnk');

      const esc = (s: string) => s.replace(/'/g, "''");
      const runPs = (script: string) =>
        spawnSync(
          'powershell',
          [
            '-NoProfile',
            '-NonInteractive',
            '-ExecutionPolicy',
            'Bypass',
            '-EncodedCommand',
            Buffer.from(script, 'utf16le').toString('base64'),
          ],
          { windowsHide: true, encoding: 'utf8', timeout: 15000 }
        );

      // Create .lnk fixtures in an ASCII path (WScript.Shell creation is ANSI-codepage bound),
      // then move them into a Unicode + space directory to verify cross-locale patching/cleanup.
      const setupPs = [
        `$wsh = New-Object -ComObject WScript.Shell`,
        `$s1 = $wsh.CreateShortcut('${esc(stagedPlain)}'); $s1.TargetPath = '${esc(fakeAgExe)}'; $s1.Arguments = ''; $s1.Save()`,
        `$s2 = $wsh.CreateShortcut('${esc(stagedArgs)}'); $s2.TargetPath = '${esc(fakeAgExe)}'; $s2.Arguments = '--profile=work'; $s2.Save()`,
        `$s3 = $wsh.CreateShortcut('${esc(stagedOther)}'); $s3.TargetPath = '${esc(fakeOtherExe)}'; $s3.Arguments = '--keep'; $s3.Save()`,
      ].join('\n');
      const setupRes = runPs(setupPs);
      assert.equal(setupRes.status, 0, setupRes.stderr);

      const agPlainLnk = path.join(lnkDir, 'Antigravity.lnk');
      const agArgsLnk = path.join(lnkDir, 'Antigravity Work.lnk');
      const otherLnk = path.join(lnkDir, 'Other.lnk');
      fs.renameSync(stagedPlain, agPlainLnk);
      fs.renameSync(stagedArgs, agArgsLnk);
      fs.renameSync(stagedOther, otherLnk);

      const readLnkArgs = (lnkPath: string): string => {
        const dir = path.dirname(lnkPath);
        const name = path.basename(lnkPath);
        const res = runPs(
          [
            `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8`,
            `$sh = New-Object -ComObject Shell.Application`,
            `$sh.NameSpace('${esc(dir)}').ParseName('${esc(name)}').GetLink.Arguments`,
          ].join('\n')
        );
        assert.equal(res.status, 0, res.stderr);
        return String(res.stdout || '').trim();
      };

      const paths = resolvePaths(undefined, { homeDir: root, baseDir: path.join(root, '.agt') });
      const first = ensureCdpLauncher(paths, { winShortcutDirs: [lnkDir] });
      assert.equal(first.mode, 'win-lnk');
      assert.equal(first.createdOrPatched.length, 2);
      assert.equal(readLnkArgs(agPlainLnk), '--remote-debugging-port=0');
      assert.equal(readLnkArgs(agArgsLnk), '--profile=work --remote-debugging-port=0');
      assert.equal(readLnkArgs(otherLnk), '--keep');

      // Second call must be idempotent.
      const second = ensureCdpLauncher(paths, { winShortcutDirs: [lnkDir] });
      assert.equal(second.createdOrPatched.length, 0);

      // Uninstall cleanup must strip only the debug port flag and report cleaned shortcuts.
      const removed = removeCdpLauncher(paths, APP_META, { winShortcutDirs: [lnkDir] });
      assert.equal(removed.length, 2);
      assert.equal(readLnkArgs(agPlainLnk), '');
      assert.equal(readLnkArgs(agArgsLnk), '--profile=work');
      assert.equal(readLnkArgs(otherLnk), '--keep');
    } finally {
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  }
);

test(
  'Windows integration: UTF-16LE VBS launches daemon.mjs in Unicode/space path, writes log, and stops cleanly',
  { skip: process.platform !== 'win32' },
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-win-vbs-中文 '));
    const paths = resolvePaths(undefined, {
      homeDir: root,
      baseDir: path.join(root, '.antigravity-helper'),
      platform: 'win32',
    });
    fs.mkdirSync(paths.runtimeDir, { recursive: true });
    fs.mkdirSync(paths.stateDir, { recursive: true });

    const daemonPath = path.join(paths.runtimeDir, 'daemon.mjs');
    const daemonScript = [
      `import fs from 'node:fs';`,
      `fs.writeFileSync(${JSON.stringify(paths.pidFile)}, String(process.pid) + '\\n', 'utf8');`,
      `fs.appendFileSync(${JSON.stringify(paths.logFile)}, 'vbs-started:' + process.pid + '\\n', 'utf8');`,
      `setTimeout(() => {}, 30000);`,
    ].join('\n');
    fs.writeFileSync(daemonPath, daemonScript, 'utf8');
    fs.writeFileSync(
      paths.winVbsFile,
      generateWindowsVbsLauncher(process.execPath, daemonPath),
      'utf16le'
    );

    let spawnedPid: number | null = null;
    try {
      const launch = spawnSync('wscript.exe', ['//B', '//NoLogo', paths.winVbsFile], {
        windowsHide: true,
        timeout: 8000,
      });
      assert.equal(launch.status, 0);

      const ready = waitUntil(
        () => fs.existsSync(paths.pidFile) && fs.existsSync(paths.logFile),
        8000
      );
      assert.equal(ready, true, 'VBS launcher should start node daemon and produce pid/log files');

      spawnedPid = Number.parseInt(fs.readFileSync(paths.pidFile, 'utf8').trim(), 10);
      assert.ok(Number.isInteger(spawnedPid) && spawnedPid > 0);
      assert.equal(isPidAlive(spawnedPid), true);
      assert.match(fs.readFileSync(paths.logFile, 'utf8'), new RegExp(`vbs-started:${spawnedPid}`));

      const stopped = stopDaemonByPidFile(paths.pidFile, process.pid);
      assert.equal(stopped, true);
      assert.equal(isPidAlive(spawnedPid), false);
      assert.equal(fs.existsSync(paths.pidFile), false);
    } finally {
      if (spawnedPid && isPidAlive(spawnedPid)) {
        try {
          process.kill(spawnedPid, 'SIGKILL');
          for (let i = 0; i < 40 && isPidAlive(spawnedPid); i += 1) sleepSync(50);
        } catch {}
      }
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
);

function waitWithTimeout(promise: Promise<void>, timeoutMs: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, timeoutMs);
    timer.unref?.();
    void promise.finally(() => {
      clearTimeout(timer);
      resolve();
    });
  });
}

test(
  'Windows integration: runtimeDir swaps succeed while daemon runs with cwd=configDir, and doctor/probe execute cleanly',
  { skip: process.platform !== 'win32' },
  async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-win-swap-'));
    const paths = resolvePaths(undefined, {
      homeDir: root,
      baseDir: path.join(root, '.antigravity-helper'),
      platform: 'win32',
    });

    const v1 = makeDummyBundleBuffers('1.0.0');
    deployFromMemoryBuffers(v1.manifest, v1.buffers, paths.runtimeDir, paths.backupDir);

    const child = spawn(process.execPath, [path.join(paths.runtimeDir, 'daemon.mjs')], {
      cwd: paths.configDir,
      stdio: 'ignore',
      windowsHide: true,
    });
    let childClosedFlag = false;
    const childClosed = new Promise<void>((resolve) => {
      const done = () => {
        childClosedFlag = true;
        resolve();
      };
      child.once('close', done);
      child.once('error', done);
    });
    try {
      assert.ok(child.pid && child.pid > 0);
      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.equal(childClosedFlag, false);

      const v2 = makeDummyBundleBuffers('2.0.0');
      const upgraded = deployFromMemoryBuffers(
        v2.manifest,
        v2.buffers,
        paths.runtimeDir,
        paths.backupDir
      );
      assert.equal(upgraded.version, '2.0.0');
      assert.equal(upgraded.backupCreated, true);

      const rolled = rollbackBundles(paths.runtimeDir, paths.backupDir);
      assert.equal(rolled.restoredVersion, '1.0.0');

      const procs = probeAntigravityHostProcesses('win32');
      assert.equal(Array.isArray(procs), true);

      const cliDist = path.resolve(process.cwd(), 'dist', 'cli.mjs');
      if (fs.existsSync(cliDist)) {
        const cliHome = path.join(root, 'cli-home');
        fs.mkdirSync(cliHome, { recursive: true });
        const env = {
          ...process.env,
          USERPROFILE: cliHome,
          HOME: cliHome,
          APPDATA: path.join(cliHome, 'AppData', 'Roaming'),
          LOCALAPPDATA: path.join(cliHome, 'AppData', 'Local'),
        };

        const install = spawnSync(
          process.execPath,
          [cliDist, 'install', '--no-service', '--lang', 'en'],
          {
            env,
            encoding: 'utf8',
            windowsHide: true,
            timeout: 20_000,
          }
        );
        assert.equal(install.status, 0, install.stderr);
        assert.match(install.stdout, /Installed v/);

        const installedCli = path.join(cliHome, APP_META.homeDirName, 'runtime', 'cli.mjs');
        assert.equal(fs.existsSync(installedCli), true);

        const doctor = spawnSync(process.execPath, [installedCli, 'doctor', '--lang', 'en'], {
          env,
          encoding: 'utf8',
          windowsHide: true,
          timeout: 15_000,
        });
        assert.equal(doctor.status, 0, doctor.stderr);
        assert.match(doctor.stdout, /Platform:\s+win32/);
        assert.match(doctor.stdout, /Log file:/);
        assert.match(doctor.stdout, /Host app:/);

        const uninstall = spawnSync(process.execPath, [cliDist, 'uninstall', '--purge'], {
          env,
          encoding: 'utf8',
          windowsHide: true,
          timeout: 20_000,
        });
        assert.equal(uninstall.status, 0, uninstall.stderr);
        assert.equal(fs.existsSync(path.join(cliHome, APP_META.homeDirName)), false);
      }
    } finally {
      try {
        if (!childClosedFlag && child.exitCode === null && child.signalCode === null) {
          child.kill('SIGKILL');
        }
      } catch {}
      await waitWithTimeout(childClosed, 5_000);
      if (process.platform === 'win32' && child.pid && isPidAlive(child.pid)) {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          timeout: 10_000,
        });
        await waitWithTimeout(childClosed, 3_000);
      }
      await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 });
    }
  }
);
