import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_META } from '../shared/meta.ts';
import { normalizeConfig } from '../shared/config.ts';
import { discoverCdpPort, listEligibleTargets } from '../node/bridge.ts';
import {
  ensureCdpLauncher,
  probeAntigravityHostProcesses,
  relaunchAntigravitySafely,
  removeCdpLauncher,
} from '../node/relaunch.ts';
import { ensureConfigFile, loadConfig, loadI18nOverrides, saveConfig } from '../node/store.ts';
import {
  installBackgroundService,
  isDaemonRunning,
  isServiceInstalled,
  probeCdpVersion,
  restartBackgroundService,
  uninstallBackgroundService,
} from '../node/service.ts';
import {
  deployFromDirectory,
  readManifest,
  rollbackBundles,
  verifyDirectoryIntegrity,
} from '../node/manifest.ts';
import {
  isNodeVersionSupported,
  resolvePaths,
  resolveStableNodeExecPath,
} from '../node/paths.ts';
import { runDaemonOneShot, startDaemon } from '../node/runner.ts';
import { applyReleaseUpdate, checkForUpdate } from '../node/updater.ts';

function hasFlag(argv: string[], flag: string): boolean {
  return argv.some((a) => a === flag || a.startsWith(`${flag}=`));
}

function getFlagValue(argv: string[], flag: string): string | null {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === flag && i + 1 < argv.length) return argv[i + 1];
    if (argv[i].startsWith(`${flag}=`)) return argv[i].slice(flag.length + 1);
  }
  return null;
}

function printUsage(): void {
  console.log(`${APP_META.appId} CLI

Usage:
  ${APP_META.appId} <command> [options]

Commands:
  install     Deploy bundles into ~/${APP_META.homeDirName}/runtime and enable background service
              Options: --with-launcher (macOS .app launcher), --no-auto-relaunch, --no-service
  update      Check or apply a SHA-256 verified update from GitHub Releases
              Options: --check, --tag <vX.Y.Z>, --force
  rollback    Restore the previous version from ~/${APP_META.homeDirName}/backup and restart service
  uninstall   Clean injected UI, stop service, and remove runtime files (preserves config.json)
              Options: --purge (also remove config.json and ~/${APP_META.homeDirName})
  relaunch    Safely restart Antigravity with --remote-debugging-port=0 (15s active-chat guard)
              Options: --force, --port <number>
  doctor      Inspect Node version, runtime integrity, service status, and CDP connectivity
  config      Ensure and print active config file path and contents
  start       Run the CDP injection daemon in the foreground (--once / --cleanup-only)
  dev         Watch source files and hot-reinject during local development
`);
}

function assertSupportedNode(): void {
  if (!isNodeVersionSupported(process.versions.node, APP_META.minNodeVersion)) {
    console.error(
      `${APP_META.logPrefix} Node.js >= ${APP_META.minNodeVersion} is required (current: ${process.version}).`
    );
    process.exit(1);
  }
}

async function runDoctor(sourceDistDir: string): Promise<void> {
  const basePaths = resolvePaths();
  const config = loadConfig(basePaths.configFile);
  const paths = resolvePaths(config);
  const nodeOk = isNodeVersionSupported(process.versions.node, APP_META.minNodeVersion);
  const nodeInfo = resolveStableNodeExecPath();

  const runtimeExists = fs.existsSync(paths.runtimeDir);
  const runtimeCheck = runtimeExists ? verifyDirectoryIntegrity(paths.runtimeDir) : null;
  const sourceCheck = verifyDirectoryIntegrity(sourceDistDir);
  const backupManifest = fs.existsSync(paths.backupDir) ? readManifest(paths.backupDir) : null;

  const configExists = fs.existsSync(paths.configFile);
  const serviceInstalled = isServiceInstalled(paths);
  const daemonState = isDaemonRunning(paths.pidFile);
  const hostProcs = probeAntigravityHostProcesses();
  const cdpPort = discoverCdpPort(paths, config);

  let cdpReachable = false;
  let cdpBrowser = '';
  let cdpError = '';
  let eligibleTargets = 0;

  if (cdpPort !== null) {
    const version = await probeCdpVersion(cdpPort);
    if (version.ok) {
      cdpReachable = true;
      cdpBrowser = version.browser || 'unknown';
      const targets = await listEligibleTargets(cdpPort).catch(() => []);
      eligibleTargets = targets.length;
    } else {
      cdpError = version.error || 'unreachable';
    }
  }

  console.log(`=== ${APP_META.appId} doctor ===`);
  console.log(`Node:           ${process.version} (${nodeOk ? 'ok' : `requires >= ${APP_META.minNodeVersion}`})`);
  console.log(`Node path:      ${nodeInfo.nodePath}`);
  if (nodeInfo.warning) {
    console.log(`Node warning:   ${nodeInfo.warning}`);
  }
  console.log(
    `Installed app:  ${paths.runtimeDir} (${
      runtimeCheck
        ? runtimeCheck.ok
          ? `ok, v${runtimeCheck.manifest?.version}`
          : `integrity issues: ${runtimeCheck.issues.map((i) => `${i.file}:${i.status}`).join(', ')}`
        : 'not installed'
    })`
  );
  console.log(
    `Backup:         ${paths.backupDir} (${backupManifest ? `available, v${backupManifest.version}` : 'none'})`
  );
  console.log(
    `Source bundles: ${sourceDistDir} (${sourceCheck.ok ? `ok, v${sourceCheck.manifest?.version}` : 'incomplete or unverified'})`
  );
  console.log(
    `Config file:    ${paths.configFile} (${configExists ? 'exists' : 'using defaults'}, i18n=${config.i18n.enabled}, updates=${config.updates.checkInterval}, autoRelaunch=${config.cdp.autoRelaunch})`
  );
  const overrideExists = fs.existsSync(paths.i18nOverrideFile);
  const overrideCount = overrideExists ? Object.keys(loadI18nOverrides(paths.i18nOverrideFile)).length : 0;
  console.log(
    `i18n overrides: ${paths.i18nOverrideFile} (${overrideExists ? `${overrideCount} entries` : 'none'})`
  );
  console.log(
    `Service:        ${serviceInstalled ? 'installed' : 'not installed'} (daemon ${
      daemonState.running ? `running, pid=${daemonState.pid}` : 'not running'
    })`
  );
  console.log(
    `Host process:   ${
      hostProcs.length > 0
        ? hostProcs
            .map((p) => `pid=${p.pid} age=${p.elapsedSec}s cdpFlag=${p.hasCdpFlag ? 'yes' : 'no'}`)
            .join('; ')
        : 'not detected'
    }`
  );
  console.log(
    `Port file:      ${paths.portFile} (${fs.existsSync(paths.portFile) ? 'exists' : 'missing'})`
  );
  console.log(`CDP port:       ${cdpPort ?? 'none'}`);
  if (cdpPort !== null) {
    console.log(
      `CDP status:     ${
        cdpReachable
          ? `reachable (${cdpBrowser}), eligible page targets=${eligibleTargets}`
          : `unreachable (${cdpError})`
      }`
    );
  }

  const hints: string[] = [];
  if (!nodeOk) {
    hints.push(`Upgrade Node.js to >= ${APP_META.minNodeVersion}.`);
  }
  if (!runtimeCheck?.ok) {
    const cliEntry = path.join(sourceDistDir, 'cli.mjs');
    hints.push(
      `Run "node ${cliEntry} install" (or "curl -fsSL https://raw.githubusercontent.com/${APP_META.githubOwner}/${APP_META.githubRepo}/main/install.mjs | node") to deploy verified bundles.`
    );
  }
  if (!cdpReachable && hostProcs.some((p) => !p.hasCdpFlag)) {
    const installedCli = path.join(paths.runtimeDir, 'cli.mjs');
    hints.push(
      `Antigravity is running without --remote-debugging-port. Quit and reopen Antigravity once, or run "node ${installedCli} relaunch" when no chat turn is active.`
    );
  }
  if (hints.length > 0) {
    console.log('\nNext steps:');
    for (const [idx, hint] of hints.entries()) {
      console.log(`  ${idx + 1}. ${hint}`);
    }
  }
}

async function runInstall(sourceDistDir: string, argv: string[]): Promise<void> {
  assertSupportedNode();
  const withMacLauncher = hasFlag(argv, '--with-launcher');
  const noAutoRelaunch = hasFlag(argv, '--no-auto-relaunch');
  const noService = hasFlag(argv, '--no-service');

  const basePaths = resolvePaths();
  const cfg = ensureConfigFile(basePaths.configFile);
  if (noAutoRelaunch && cfg.cdp.autoRelaunch) {
    cfg.cdp.autoRelaunch = false;
    saveConfig(basePaths.configFile, cfg);
  }
  const paths = resolvePaths(cfg);

  const deployRes = deployFromDirectory(sourceDistDir, paths.runtimeDir, paths.backupDir);
  const launcherRes = ensureCdpLauncher(paths, {
    withMacLauncher,
    version: deployRes.version,
  });

  const serviceRes = noService
    ? null
    : installBackgroundService(paths, {
        daemonPath: path.join(paths.runtimeDir, 'daemon.mjs'),
        cwd: paths.runtimeDir,
      });

  let oneShot = null;
  if (!serviceRes || serviceRes.method === 'unsupported') {
    oneShot = await runDaemonOneShot({ distDir: paths.runtimeDir }).catch(() => null);
  }

  const hostProcs = probeAntigravityHostProcesses();
  const unflaggedHost = hostProcs.some((p) => !p.hasCdpFlag);

  console.log(`${APP_META.logPrefix} Installed v${deployRes.version} -> ${paths.runtimeDir}`);
  if (deployRes.backupCreated) {
    console.log(
      `${APP_META.logPrefix} Previous version (${deployRes.previousVersion ?? 'unknown'}) backed up -> ${paths.backupDir}`
    );
  }
  console.log(`${APP_META.logPrefix} Config:   ${paths.configFile}`);
  if (serviceRes) {
    console.log(
      `${APP_META.logPrefix} Service:  ${serviceRes.method} (${serviceRes.serviceFile || 'none'})`
    );
    if (serviceRes.nodeWarning) {
      console.log(`[WARN] ${serviceRes.nodeWarning}`);
    }
  }
  if (launcherRes.mode === 'mac-launcher-app' && launcherRes.createdOrPatched.length > 0) {
    console.log(`${APP_META.logPrefix} Launcher: ${launcherRes.createdOrPatched[0]}`);
  } else if (launcherRes.mode === 'cold-start-relay' && process.platform === 'darwin') {
    console.log(
      `${APP_META.logPrefix} macOS mode: single-icon cold-start CDP relay (${cfg.cdp.autoRelaunch ? 'enabled' : 'disabled'}; pass --with-launcher to create a separate .app launcher)`
    );
  } else if (launcherRes.createdOrPatched.length > 0) {
    console.log(
      `${APP_META.logPrefix} Launchers updated: ${launcherRes.createdOrPatched.length}`
    );
  }

  if (oneShot?.reachable) {
    console.log(
      `${APP_META.logPrefix} Live CDP: injected into ${oneShot.affectedCount}/${oneShot.targetCount} target(s)`
    );
  } else if (unflaggedHost) {
    console.log(
      `${APP_META.logPrefix} Note: Antigravity is currently running without --remote-debugging-port. Quit and reopen Antigravity once (or run "${APP_META.appId} relaunch" when idle) to activate immediately.`
    );
  }
}

async function runUpdate(argv: string[]): Promise<void> {
  assertSupportedNode();
  const checkOnly = hasFlag(argv, '--check');
  const force = hasFlag(argv, '--force');
  const tag = getFlagValue(argv, '--tag');
  const paths = resolvePaths(loadConfig(resolvePaths().configFile));

  if (checkOnly) {
    const check = await checkForUpdate({ paths, tag });
    if (!check.ok) {
      console.error(`${APP_META.logPrefix} ${check.error}`);
      process.exit(1);
    }
    console.log(`Current version: ${check.currentVersion ?? 'not installed'}`);
    console.log(`Latest version:  ${check.latestVersion}`);
    console.log(
      `Status:          ${
        check.updateAvailable || check.hashChanged ? 'update available' : 'up to date'
      }`
    );
    console.log(`Release URL:     ${check.releaseUrl}`);
    return;
  }

  const res = await applyReleaseUpdate({ paths, tag, force });
  if (!res.ok) {
    console.error(`${APP_META.logPrefix} ${res.error || res.message}`);
    process.exit(1);
  }
  console.log(`${APP_META.logPrefix} ${res.message}`);
  if (!res.applied) return;

  const restarted = restartBackgroundService(paths, {
    daemonPath: path.join(paths.runtimeDir, 'daemon.mjs'),
    cwd: paths.runtimeDir,
  });
  if (!restarted || restarted.method === 'unsupported') {
    const oneShot = await runDaemonOneShot({ distDir: paths.runtimeDir }).catch(() => null);
    if (oneShot?.reachable) {
      console.log(
        `${APP_META.logPrefix} Live CDP reloaded (${oneShot.affectedCount}/${oneShot.targetCount} target(s))`
      );
    }
  }
}

async function runRollback(): Promise<void> {
  const paths = resolvePaths(loadConfig(resolvePaths().configFile));
  const res = rollbackBundles(paths.runtimeDir, paths.backupDir);
  console.log(
    `${APP_META.logPrefix} Rolled back runtime to v${res.restoredVersion}${res.replacedVersion ? ` (previous v${res.replacedVersion} moved to backup/)` : ''}`
  );
  const restarted = restartBackgroundService(paths, {
    daemonPath: path.join(paths.runtimeDir, 'daemon.mjs'),
    cwd: paths.runtimeDir,
  });
  if (!restarted || restarted.method === 'unsupported') {
    const oneShot = await runDaemonOneShot({ distDir: paths.runtimeDir }).catch(() => null);
    if (oneShot?.reachable) {
      console.log(
        `${APP_META.logPrefix} Live CDP reloaded (${oneShot.affectedCount}/${oneShot.targetCount} target(s))`
      );
    }
  }
}

async function runUninstall(argv: string[]): Promise<void> {
  const purge = hasFlag(argv, '--purge');
  const paths = resolvePaths(loadConfig(resolvePaths().configFile));

  const cleanupRes = await runDaemonOneShot({ cleanupOnly: true }).catch(() => null);
  uninstallBackgroundService(paths);
  const removedLaunchers = removeCdpLauncher(paths);

  for (const dir of [paths.runtimeDir, paths.backupDir, paths.stateDir]) {
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  if (purge && fs.existsSync(paths.configDir)) {
    fs.rmSync(paths.configDir, { recursive: true, force: true });
  }

  console.log(`${APP_META.logPrefix} Uninstalled background service and runtime files.`);
  if (cleanupRes?.reachable) {
    console.log(
      `${APP_META.logPrefix} Restored live Antigravity pages (${cleanupRes.affectedCount}/${cleanupRes.targetCount}).`
    );
  }
  if (removedLaunchers.length > 0) {
    console.log(`${APP_META.logPrefix} Removed launcher(s): ${removedLaunchers.join(', ')}`);
  }
  if (purge) {
    console.log(`${APP_META.logPrefix} Purged config directory: ${paths.configDir}`);
  } else if (fs.existsSync(paths.configFile)) {
    console.log(`${APP_META.logPrefix} Config preserved at: ${paths.configFile} (pass --purge to remove)`);
  }
}

function runRelaunch(argv: string[]): void {
  const force = hasFlag(argv, '--force');
  const rawPort = getFlagValue(argv, '--port');
  const port = rawPort !== null ? Number(rawPort) : 0;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`${APP_META.logPrefix} Invalid --port value: ${rawPort}`);
    process.exit(1);
  }

  const paths = resolvePaths(loadConfig(resolvePaths().configFile));
  const res = relaunchAntigravitySafely({ paths, force, port });
  if (!res.ok) {
    console.error(`${APP_META.logPrefix} ${res.error}`);
    process.exit(res.blockedByActiveSession ? 2 : 1);
  }

  console.log(
    `${APP_META.logPrefix} Relaunched ${res.launchedTarget} with --remote-debugging-port=${port}${
      res.stoppedPids.length > 0 ? ` (stopped PIDs: ${res.stoppedPids.join(', ')})` : ''
    }`
  );
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const cmd = (argv[0] || 'doctor').trim().toLowerCase();
  const cmdArgs = argv.slice(1);
  const distDir = path.dirname(fileURLToPath(import.meta.url));
  const projectRoot = path.resolve(distDir, '..');

  switch (cmd) {
    case 'start': {
      assertSupportedNode();
      startDaemon({
        once: hasFlag(cmdArgs, '--once'),
        cleanupOnly: hasFlag(cmdArgs, '--cleanup-only'),
        distDir,
      });
      return;
    }
    case 'dev': {
      const devScript = path.join(projectRoot, 'scripts', 'dev.mjs');
      if (!fs.existsSync(devScript)) {
        console.error(`${APP_META.logPrefix} "dev" is only available inside the source repository.`);
        process.exit(1);
      }
      const child = spawn(process.execPath, [devScript], { stdio: 'inherit' });
      child.on('exit', (code) => process.exit(code ?? 0));
      return;
    }
    case 'doctor': {
      await runDoctor(distDir);
      return;
    }
    case 'config': {
      const paths = resolvePaths();
      const cfg = ensureConfigFile(paths.configFile);
      saveConfig(paths.configFile, normalizeConfig(cfg));
      console.log(`Config path: ${paths.configFile}`);
      console.log(JSON.stringify(cfg, null, 2));
      return;
    }
    case 'install': {
      await runInstall(distDir, cmdArgs);
      return;
    }
    case 'update': {
      await runUpdate(cmdArgs);
      return;
    }
    case 'rollback': {
      await runRollback();
      return;
    }
    case 'uninstall': {
      await runUninstall(cmdArgs);
      return;
    }
    case 'relaunch': {
      runRelaunch(cmdArgs);
      return;
    }
    case '-h':
    case '--help':
    case 'help': {
      printUsage();
      return;
    }
    default: {
      console.error(`Unknown command: ${cmd}`);
      printUsage();
      process.exit(1);
    }
  }
}

void main();
