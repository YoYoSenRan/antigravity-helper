import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BootPayload } from '../runtime/index.ts';
import { createCdpBridge } from './cdp-bridge.ts';
import { ensureConfigFile, loadConfig } from './config-store.ts';
import { resolvePaths } from './paths.ts';

function readTextSafe(filePath: string): string {
  try {
    return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  } catch {
    return '';
  }
}

export function startDaemon(): void {
  const distDir = path.dirname(fileURLToPath(import.meta.url));
  const runtimePath = path.join(distDir, 'runtime.bundle.js');
  const stylesPath = path.join(distDir, 'styles.bundle.css');

  let currentPaths = resolvePaths();
  let currentConfig = ensureConfigFile(currentPaths.configFile);
  currentPaths = resolvePaths(currentConfig);

  let runtimeJs = readTextSafe(runtimePath);
  let cssText = readTextSafe(stylesPath);

  if (!runtimeJs) {
    console.error(`[antigravity-theme] Missing ${runtimePath}. Run "pnpm build" first.`);
    process.exit(1);
  }

  const log = (msg: string) => {
    const ts = new Date().toISOString();
    console.log(`[${ts}] ${msg}`);
  };

  const bridge = createCdpBridge({
    getPayload: () => ({
      boot: { config: currentConfig, cssText } satisfies BootPayload,
      runtimeJs,
    }),
    getPaths: () => currentPaths,
    getConfig: () => currentConfig,
    log,
  });

  bridge.start();
  log(`Daemon started (config: ${currentPaths.configFile})`);

  let reloadTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleReload = (reason: string) => {
    if (reloadTimer) clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      reloadTimer = null;
      currentConfig = loadConfig(currentPaths.configFile);
      currentPaths = resolvePaths(currentConfig);
      runtimeJs = readTextSafe(runtimePath) || runtimeJs;
      cssText = readTextSafe(stylesPath);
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
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}
