import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { discoverCdpPort, listEligibleTargets } from '../daemon/cdp-bridge.ts';
import { ensureConfigFile, loadConfig, saveConfig } from '../daemon/config-store.ts';
import { startDaemon } from '../daemon/runner.ts';
import {
  installLaunchAgent,
  LAUNCH_AGENT_LABEL,
  probeCdpVersion,
  relaunchAntigravityWithDebugPort,
  uninstallLaunchAgent,
} from '../daemon/launcher.ts';
import { resolvePaths } from '../daemon/paths.ts';
import { normalizeConfig } from '../shared/config.ts';

function printUsage(): void {
  console.log(`antigravity-theme CLI

Usage:
  node dist/cli.mjs <command>

Commands:
  start       Run the CDP injection daemon in the foreground
  doctor      Inspect Node version, bundles, config, CDP port, and LaunchAgent status
  config      Ensure and print the active config file path and contents
  install     Install and start the macOS LaunchAgent background daemon
  uninstall   Stop and remove the macOS LaunchAgent background daemon
  relaunch    Launch Antigravity.app with --remote-debugging-port=0
`);
}

async function runDoctor(distDir: string): Promise<void> {
  const paths = resolvePaths();
  const config = loadConfig(resolvePaths().configFile);
  const effectivePaths = resolvePaths(config);
  const cdpPort = discoverCdpPort(effectivePaths, config);

  const runtimeExists = fs.existsSync(path.join(distDir, 'runtime.bundle.js'));
  const stylesExists = fs.existsSync(path.join(distDir, 'styles.bundle.css'));
  const daemonExists = fs.existsSync(path.join(distDir, 'daemon.mjs'));
  const configExists = fs.existsSync(effectivePaths.configFile);
  const plistExists = fs.existsSync(effectivePaths.launchAgentPlist);

  console.log('=== antigravity-theme doctor ===');
  console.log(`Node:        ${process.version}`);
  console.log(`Dist dir:    ${distDir}`);
  console.log(
    `Bundles:     runtime=${runtimeExists ? 'ok' : 'missing'}, styles=${stylesExists ? 'ok' : 'missing'}, daemon=${daemonExists ? 'ok' : 'missing'}`
  );
  console.log(`Config file: ${effectivePaths.configFile} (${configExists ? 'exists' : 'not yet created; using defaults'})`);
  console.log(`Port file:   ${effectivePaths.portFile} (${fs.existsSync(effectivePaths.portFile) ? 'exists' : 'missing'})`);
  console.log(`LaunchAgent: ${effectivePaths.launchAgentPlist} (${plistExists ? 'installed' : 'not installed'})`);
  console.log(`CDP port:    ${cdpPort ?? 'none'}`);

  if (cdpPort !== null) {
    const version = await probeCdpVersion(cdpPort);
    if (version.ok) {
      const targets = await listEligibleTargets(cdpPort).catch(() => []);
      console.log(`CDP status:  reachable (${version.browser}), eligible page targets=${targets.length}`);
    } else {
      console.log(`CDP status:  unreachable (${version.error})`);
    }
  }
}

async function main(): Promise<void> {
  const cmd = (process.argv[2] || 'doctor').trim().toLowerCase();
  const distDir = path.dirname(fileURLToPath(import.meta.url));
  const projectRoot = path.resolve(distDir, '..');

  switch (cmd) {
    case 'start': {
      startDaemon();
      return;
    }
    case 'dev': {
      const devScript = path.join(projectRoot, 'scripts', 'dev.mjs');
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
      const paths = resolvePaths();
      ensureConfigFile(paths.configFile);
      installLaunchAgent(paths.launchAgentPlist, {
        label: LAUNCH_AGENT_LABEL,
        nodePath: process.execPath,
        daemonPath: path.join(distDir, 'daemon.mjs'),
        logPath: paths.logFile,
        cwd: projectRoot,
      });
      console.log(`Installed LaunchAgent: ${paths.launchAgentPlist}`);
      return;
    }
    case 'uninstall': {
      const paths = resolvePaths();
      uninstallLaunchAgent(paths.launchAgentPlist);
      console.log(`Uninstalled LaunchAgent: ${paths.launchAgentPlist}`);
      return;
    }
    case 'relaunch': {
      relaunchAntigravityWithDebugPort(0);
      console.log('Launched Antigravity.app with --remote-debugging-port=0');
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
