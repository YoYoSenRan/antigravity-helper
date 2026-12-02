import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BootPayload } from '../runtime/index.ts';
import { APP_META } from '../shared/app-meta.ts';
import { createCdpBridge, runCdpOneShot, type CdpOneShotResult } from './cdp-bridge.ts';
import { createColdStartRelaunchController } from './cdp-relaunch.ts';
import { ensureConfigFile, loadConfig, loadI18nOverrides } from './config-store.ts';
import { removeDaemonPid, stopDaemonByPidFile, writeDaemonPid } from './launcher.ts';
import { resolvePaths } from './paths.ts';

function readTextSafe(filePath: string): string {
  try {
    return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  } catch {
    return '';
  }
}

export interface StartDaemonOptions {
  once?: boolean;
  cleanupOnly?: boolean;
  distDir?: string;
}

export async function runDaemonOneShot(options?: {
  cleanupOnly?: boolean;
  distDir?: string;
}): Promise<CdpOneShotResult> {
  const distDir = options?.distDir || path.dirname(fileURLToPath(import.meta.url));
  const currentConfig = loadConfig(resolvePaths().configFile);
  const currentPaths = resolvePaths(currentConfig);

  if (options?.cleanupOnly) {
    return runCdpOneShot({
      paths: currentPaths,
      config: currentConfig,
      mode: 'cleanup',
    });
  }

  const runtimePath = path.join(distDir, 'runtime.bundle.js');
  const stylesPath = path.join(distDir, 'styles.bundle.css');
  const runtimeJs = readTextSafe(runtimePath);
  const cssText = readTextSafe(stylesPath);
  const i18nOverrides = loadI18nOverrides(currentPaths.i18nOverrideFile);
  if (!runtimeJs) {
    throw new Error(`${APP_META.logPrefix} Missing ${runtimePath}. Run "pnpm build" first.`);
  }

  return runCdpOneShot({
    paths: currentPaths,
    config: currentConfig,
    mode: 'inject',
    payload: {
      boot: { config: currentConfig, cssText, i18nOverrides } satisfies BootPayload,
      runtimeJs,
    },
  });
}

export function startDaemon(options?: StartDaemonOptions): void {
  const distDir = options?.distDir || path.dirname(fileURLToPath(import.meta.url));

  if (options?.cleanupOnly || options?.once) {
    void runDaemonOneShot({ cleanupOnly: options.cleanupOnly, distDir })
      .then((res) => {
        if (options.cleanupOnly) {
          console.log(
            `${APP_META.logPrefix} Cleanup complete (reachable=${res.reachable}, cleaned=${res.affectedCount}/${res.targetCount})`
          );
        } else {
          console.log(
            `${APP_META.logPrefix} One-shot inject complete (reachable=${res.reachable}, injected=${res.affectedCount}/${res.targetCount})`
          );
        }
      })
      .catch((err) => {
        console.error(err instanceof Error ? err.message : String(err));
        process.exit(1);
      });
    return;
  }

  const runtimePath = path.join(distDir, 'runtime.bundle.js');
  const stylesPath = path.join(distDir, 'styles.bundle.css');

  let currentPaths = resolvePaths();
  let currentConfig = ensureConfigFile(currentPaths.configFile);
  currentPaths = resolvePaths(currentConfig);

  let runtimeJs = readTextSafe(runtimePath);
  let cssText = readTextSafe(stylesPath);
  let i18nOverrides = loadI18nOverrides(currentPaths.i18nOverrideFile);

  if (!runtimeJs) {
    console.error(`${APP_META.logPrefix} Missing ${runtimePath}. Run "pnpm build" first.`);
    process.exit(1);
  }

  const log = (msg: string) => {
    const ts = new Date().toISOString();
    console.log(`[${ts}] ${APP_META.logPrefix} ${msg}`);
  };

  stopDaemonByPidFile(currentPaths.pidFile, process.pid);
  writeDaemonPid(currentPaths.pidFile, process.pid);

  const relaunchCtrl = createColdStartRelaunchController(log);

  const bridge = createCdpBridge({
    getPayload: () => ({
      boot: { config: currentConfig, cssText, i18nOverrides } satisfies BootPayload,
      runtimeJs,
    }),
    getPaths: () => currentPaths,
    getConfig: () => currentConfig,
    log,
    onAttached: () => {
      relaunchCtrl.markCdpAttached(currentPaths.relaunchGuardFile);
    },
    onScanComplete: ({ portReachable }) => {
      if (!portReachable) {
        relaunchCtrl.maybeRelaunch({
          config: currentConfig,
          paths: currentPaths,
          hasReachableCdp: false,
        });
      }
    },
  });

  bridge.start();
  log(`Daemon started (pid: ${process.pid}, config: ${currentPaths.configFile})`);

  let reloadTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleReload = (reason: string) => {
    if (reloadTimer) clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      reloadTimer = null;
      currentConfig = loadConfig(currentPaths.configFile);
      currentPaths = resolvePaths(currentConfig);
      runtimeJs = readTextSafe(runtimePath) || runtimeJs;
      cssText = readTextSafe(stylesPath);
      i18nOverrides = loadI18nOverrides(currentPaths.i18nOverrideFile);
      log(`Reloading (${reason}) across ${bridge.attachedCount()} target(s)`);
      void bridge.reloadAll();
    }, 120);
  };

  const watchers: fs.FSWatcher[] = [];
  const watchTarget = (targetPath: string, reason: string) => {
    const dir = path.dirname(targetPath);
    const base = path.basename(targetPath);
    if (!fs.existsSync(dir)) return;
    try {
      const watcher = fs.watch(dir, (_event, filename) => {
        if (!filename || filename === base) {
          scheduleReload(reason);
        }
      });
      watchers.push(watcher);
    } catch {
      // Ignore watch failures on unsupported filesystems.
    }
  };

  watchTarget(runtimePath, 'runtime.bundle.js');
  watchTarget(stylesPath, 'styles.bundle.css');
  watchTarget(currentPaths.configFile, 'config.json');
  watchTarget(currentPaths.i18nOverrideFile, 'i18n.override.json');

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (reloadTimer) clearTimeout(reloadTimer);
    for (const w of watchers) {
      try {
        w.close();
      } catch {}
    }
    log('Stopping daemon and cleaning up injected UI...');
    await bridge.stop();
    removeDaemonPid(currentPaths.pidFile, process.pid);
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

export function startDaemonFromArgv(argv = process.argv.slice(2)): void {
  const once = argv.includes('--once');
  const cleanupOnly = argv.includes('--cleanup-only');
  startDaemon({ once, cleanupOnly });
}
