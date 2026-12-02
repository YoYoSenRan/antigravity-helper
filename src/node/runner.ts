import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BootPayload } from '../runtime/index.ts';
import { APP_META } from '../shared/meta.ts';
import type { ThemeConfig } from '../shared/config.ts';
import { mergeConfigPatch, type RpcHandlerMap } from '../shared/rpc.ts';
import type { WallpaperStateSnapshot } from '../shared/wallpaper.ts';
import { createCdpBridge, runCdpOneShot, type CdpOneShotResult } from './bridge.ts';
import { createColdStartRelaunchController } from './relaunch.ts';
import { ensureConfigFile, loadConfig, loadI18nOverrides, saveConfig } from './store.ts';
import {
  isServiceInstalled,
  removeDaemonPid,
  restartBackgroundService,
  stopDaemonByPidFile,
  writeDaemonPid,
} from './service.ts';
import { readManifest, rollbackBundles } from './manifest.ts';
import { resolvePaths, type ResolvedPaths } from './paths.ts';
import {
  createConversationTelemetryReader,
  type ConversationTelemetryReader,
} from './telemetry.ts';
import { createHomeAnalyticsReader, type HomeAnalyticsReader } from './analytics.ts';
import { createMonitorDataReader, type MonitorDataReader } from './monitor.ts';
import {
  applyReleaseUpdate,
  checkForUpdate,
  createUpdateCoordinator,
  readUpdateState,
  toUpdateStatusSnapshot,
  type FetchLike,
  type UpdateCoordinator,
} from './updater.ts';
import { createWallpaperStore, readWallpaperMetaSync, type WallpaperStore } from './wallpaper.ts';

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

/**
 * Computes a reload hash excluding wallpaper settings so wallpaper tweaks use lightweight broadcast
 * instead of tearing down and re-evaluating the entire runtime bundle.
 */
export function computeCoreReloadSignature(input: {
  config: ThemeConfig;
  i18nOverrides: Record<string, string>;
  runtimeJs: string;
  cssText: string;
}): string {
  const { wallpaper: _ignoredWallpaper, ...coreConfig } = input.config;
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(coreConfig))
    .update('\0')
    .update(JSON.stringify(input.i18nOverrides))
    .update('\0')
    .update(input.runtimeJs)
    .update('\0')
    .update(input.cssText)
    .digest('hex');
}

export interface DaemonRpcContext {
  distDir: string;
  getConfig: () => ThemeConfig;
  getPaths: () => ResolvedPaths;
  onConfigUpdated: (nextConfig: ThemeConfig) => void;
  onWallpaperUpdated?: (nextConfig: ThemeConfig, snapshot: WallpaperStateSnapshot) => void;
  onBundleChanged?: () => void;
  scheduleServiceRestart?: () => boolean;
  updateCoordinator?: UpdateCoordinator;
  telemetryReader?: ConversationTelemetryReader;
  homeAnalyticsReader?: HomeAnalyticsReader;
  monitorDataReader?: MonitorDataReader;
  wallpaperStore?: WallpaperStore;
  fetchImpl?: FetchLike;
}

/**
 * Creates the daemon-side RPC handler map backing page-initiated settings and update actions.
 */
export function createDaemonRpcHandlers(ctx: DaemonRpcContext): RpcHandlerMap {
  const telemetryReader = ctx.telemetryReader ?? createConversationTelemetryReader();
  const homeAnalyticsReader = ctx.homeAnalyticsReader ?? createHomeAnalyticsReader();
  const monitorDataReader = ctx.monitorDataReader ?? createMonitorDataReader();
  const wallpaperStore = ctx.wallpaperStore ?? createWallpaperStore();
  return {
    'config.get': () => {
      const paths = ctx.getPaths();
      const installed = readManifest(paths.runtimeDir) ?? readManifest(ctx.distDir);
      const backup = readManifest(paths.backupDir);
      const updateStatus = ctx.updateCoordinator
        ? ctx.updateCoordinator.getSnapshot()
        : toUpdateStatusSnapshot(
            readUpdateState(paths.updateStateFile),
            readManifest(paths.runtimeDir)?.version ?? null
          );
      return {
        config: ctx.getConfig(),
        version: installed?.version ?? null,
        backupVersion: backup?.version ?? null,
        updateStatus,
        wallpaperMedia: wallpaperStore.readMeta(paths),
      };
    },

    'config.update': (patch) => {
      const paths = ctx.getPaths();
      const next = mergeConfigPatch(ctx.getConfig(), patch);
      saveConfig(paths.configFile, next);
      ctx.onConfigUpdated(next);
      return { config: next };
    },

    'wallpaper.update': (patch) => {
      const paths = ctx.getPaths();
      const next = mergeConfigPatch(ctx.getConfig(), { wallpaper: patch });
      saveConfig(paths.configFile, next);
      const snapshot: WallpaperStateSnapshot = {
        config: next.wallpaper,
        media: wallpaperStore.readMeta(paths),
      };
      if (ctx.onWallpaperUpdated) {
        ctx.onWallpaperUpdated(next, snapshot);
      } else {
        ctx.onConfigUpdated(next);
      }
      return snapshot;
    },

    'wallpaper.upload': async (params) => {
      const paths = ctx.getPaths();
      const saved = await wallpaperStore.saveUpload(paths, params);
      if (!saved.ok) {
        return saved;
      }
      const cur = ctx.getConfig();
      const next = cur.wallpaper.enabled
        ? cur
        : mergeConfigPatch(cur, { wallpaper: { enabled: true } });
      if (next !== cur) {
        saveConfig(paths.configFile, next);
      }
      const snapshot: WallpaperStateSnapshot = {
        config: next.wallpaper,
        media: saved.meta,
      };
      if (ctx.onWallpaperUpdated) {
        ctx.onWallpaperUpdated(next, snapshot);
      } else if (next !== cur) {
        ctx.onConfigUpdated(next);
      }
      return { ok: true, snapshot };
    },

    'wallpaper.clear': async () => {
      const paths = ctx.getPaths();
      await wallpaperStore.clear(paths);
      const cur = ctx.getConfig();
      const snapshot: WallpaperStateSnapshot = {
        config: cur.wallpaper,
        media: null,
      };
      ctx.onWallpaperUpdated?.(cur, snapshot);
      return snapshot;
    },

    'wallpaper.getMedia': async (params) => {
      return wallpaperStore.readMediaBase64(ctx.getPaths(), params?.expectedHash);
    },

    'update.check': async (params) => {
      if (ctx.updateCoordinator) {
        const res = await ctx.updateCoordinator.checkNow({
          tag: params?.tag,
          source: 'manual',
        });
        return {
          ok: res.ok,
          currentVersion: res.currentVersion,
          latestVersion: res.latestVersion,
          updateAvailable: res.updateAvailable,
          hashChanged: res.hashChanged,
          releaseUrl: res.releaseUrl,
          checkedAt: res.checkedAt,
          dismissedVersion: res.dismissedVersion,
          error: res.error,
        };
      }
      const res = await checkForUpdate({
        paths: ctx.getPaths(),
        tag: params?.tag,
        fetchImpl: ctx.fetchImpl,
      });
      return {
        ok: res.ok,
        currentVersion: res.currentVersion,
        latestVersion: res.latestVersion,
        updateAvailable: res.updateAvailable,
        hashChanged: res.hashChanged,
        releaseUrl: res.releaseUrl,
        checkedAt: res.ok ? Date.now() : null,
        dismissedVersion: null,
        error: res.error,
      };
    },

    'update.apply': async (params) => {
      const res = await applyReleaseUpdate({
        paths: ctx.getPaths(),
        tag: params?.tag,
        force: params?.force,
        fetchImpl: ctx.fetchImpl,
      });
      let restarting = false;
      if (res.ok && res.applied) {
        ctx.updateCoordinator?.recordApplied(res.version);
        restarting = ctx.scheduleServiceRestart ? ctx.scheduleServiceRestart() : false;
        if (!restarting) {
          ctx.onBundleChanged?.();
        }
      }
      return {
        ok: res.ok,
        applied: res.applied,
        currentVersion: res.currentVersion,
        version: res.version,
        previousVersion: res.previousVersion,
        backupCreated: res.backupCreated,
        restarting,
        message: res.message,
        error: res.error,
      };
    },

    'update.rollback': () => {
      try {
        const paths = ctx.getPaths();
        const res = rollbackBundles(paths.runtimeDir, paths.backupDir);
        ctx.updateCoordinator?.recordRolledBack(res.restoredVersion);
        const restarting = ctx.scheduleServiceRestart ? ctx.scheduleServiceRestart() : false;
        if (!restarting) {
          ctx.onBundleChanged?.();
        }
        return {
          ok: true,
          restoredVersion: res.restoredVersion,
          replacedVersion: res.replacedVersion,
          restarting,
        };
      } catch (err) {
        return {
          ok: false,
          restoredVersion: null,
          replacedVersion: null,
          restarting: false,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    'update.dismiss': (params) => {
      const updateStatus = ctx.updateCoordinator
        ? ctx.updateCoordinator.dismiss(params?.version)
        : null;
      return { updateStatus };
    },

    'telemetry.get': async (params) => {
      const cascadeId =
        params && typeof params === 'object' && typeof params.cascadeId === 'string'
          ? params.cascadeId
          : '';
      return telemetryReader.read(cascadeId, ctx.getPaths().conversationsDir);
    },

    'telemetry.quotaUsage': async (params) => {
      const windows =
        params && typeof params === 'object' && Array.isArray(params.windows)
          ? params.windows
          : [];
      return telemetryReader.readQuotaUsage(windows, ctx.getPaths().conversationsDir);
    },

    'analytics.getHome': async (params) => {
      const paths = ctx.getPaths();
      return homeAnalyticsReader.getHome(
        params,
        paths.conversationsDir,
        paths.homeAnalyticsCacheFile
      );
    },

    'monitor.queryRequests': async (params) => {
      const paths = ctx.getPaths();
      return monitorDataReader.queryRequests(
        params,
        paths.conversationsDir,
        paths.monitorCacheFile
      );
    },

    'monitor.getOverview': async (params) => {
      const paths = ctx.getPaths();
      return monitorDataReader.getOverview(
        params,
        paths.conversationsDir,
        paths.monitorCacheFile
      );
    },
  };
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

  const updateStatus = toUpdateStatusSnapshot(
    readUpdateState(currentPaths.updateStateFile),
    readManifest(currentPaths.runtimeDir)?.version ?? null
  );
  const wallpaperMedia = readWallpaperMetaSync(currentPaths);

  return runCdpOneShot({
    paths: currentPaths,
    config: currentConfig,
    mode: 'inject',
    payload: {
      boot: {
        config: currentConfig,
        cssText,
        i18nOverrides,
        updateStatus,
        wallpaperMedia,
        rpcAvailable: false,
      } satisfies BootPayload,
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

  let reloadTimer: ReturnType<typeof setTimeout> | null = null;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  let scheduleReload = (_reason: string) => {};
  let broadcastUpdate = (_status: ReturnType<UpdateCoordinator['getSnapshot']>) => {};
  let syncWallpaperLive = (_snapshot: WallpaperStateSnapshot) => {};

  const wallpaperStore = createWallpaperStore();

  const updateCoordinator = createUpdateCoordinator({
    getConfig: () => currentConfig,
    getPaths: () => currentPaths,
    log,
    onStatusChanged: (status) => {
      broadcastUpdate(status);
    },
  });

  const computeReloadSignature = () =>
    computeCoreReloadSignature({
      config: currentConfig,
      i18nOverrides,
      runtimeJs,
      cssText,
    });

  const computeWallpaperSignature = (snapshot: WallpaperStateSnapshot) =>
    `${JSON.stringify(snapshot.config)}\0${snapshot.media?.hash ?? ''}`;

  let lastReloadSig = computeReloadSignature();
  let lastWallpaperSig = computeWallpaperSignature({
    config: currentConfig.wallpaper,
    media: wallpaperStore.readMeta(currentPaths),
  });

  const rpcHandlers = createDaemonRpcHandlers({
    distDir,
    getConfig: () => currentConfig,
    getPaths: () => currentPaths,
    updateCoordinator,
    wallpaperStore,
    onConfigUpdated: (nextConfig) => {
      currentConfig = nextConfig;
      currentPaths = resolvePaths(currentConfig);
      updateCoordinator.reschedule();
      scheduleReload('rpc:config.update');
    },
    onWallpaperUpdated: (nextConfig, snapshot) => {
      currentConfig = nextConfig;
      currentPaths = resolvePaths(currentConfig);
      lastWallpaperSig = computeWallpaperSignature(snapshot);
      syncWallpaperLive(snapshot);
    },
    onBundleChanged: () => {
      if (path.resolve(distDir) === path.resolve(currentPaths.runtimeDir)) {
        scheduleReload('rpc:bundle-changed');
      }
    },
    scheduleServiceRestart: () => {
      if (!isServiceInstalled(currentPaths)) return false;
      if (restartTimer) clearTimeout(restartTimer);
      restartTimer = setTimeout(() => {
        restartTimer = null;
        log('Restarting background service after RPC update/rollback...');
        restartBackgroundService(currentPaths, {
          daemonPath: path.join(currentPaths.runtimeDir, 'daemon.mjs'),
          cwd: currentPaths.runtimeDir,
        });
      }, 150);
      return true;
    },
  });

  const bridge = createCdpBridge({
    getPayload: () => ({
      boot: {
        config: currentConfig,
        cssText,
        i18nOverrides,
        updateStatus: updateCoordinator.getSnapshot(),
        wallpaperMedia: wallpaperStore.readMeta(currentPaths),
        rpcAvailable: true,
      } satisfies BootPayload,
      runtimeJs,
    }),
    getPaths: () => currentPaths,
    getConfig: () => currentConfig,
    log,
    rpcHandlers,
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

  broadcastUpdate = (status) => {
    void bridge.broadcastUpdateStatus(status);
  };

  syncWallpaperLive = (snapshot) => {
    void bridge.refreshNewDocumentScripts();
    void bridge.broadcastWallpaperState(snapshot);
  };

  scheduleReload = (reason: string) => {
    if (reloadTimer) clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      reloadTimer = null;
      currentConfig = loadConfig(currentPaths.configFile);
      currentPaths = resolvePaths(currentConfig);
      updateCoordinator.reschedule();
      runtimeJs = readTextSafe(runtimePath) || runtimeJs;
      cssText = readTextSafe(stylesPath);
      i18nOverrides = loadI18nOverrides(currentPaths.i18nOverrideFile);
      const nextSig = computeReloadSignature();
      const nextWallpaperSnapshot: WallpaperStateSnapshot = {
        config: currentConfig.wallpaper,
        media: wallpaperStore.readMeta(currentPaths),
      };
      const nextWallpaperSig = computeWallpaperSignature(nextWallpaperSnapshot);

      if (nextSig !== lastReloadSig) {
        lastReloadSig = nextSig;
        lastWallpaperSig = nextWallpaperSig;
        log(`Reloading (${reason}) across ${bridge.attachedCount()} target(s)`);
        void bridge.reloadAll();
        return;
      }

      if (nextWallpaperSig !== lastWallpaperSig) {
        lastWallpaperSig = nextWallpaperSig;
        log(`Syncing wallpaper (${reason}) across ${bridge.attachedCount()} target(s)`);
        syncWallpaperLive(nextWallpaperSnapshot);
      }
    }, 120);
  };

  bridge.start();
  updateCoordinator.start();
  log(`Daemon started (pid: ${process.pid}, config: ${currentPaths.configFile})`);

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
    updateCoordinator.stop();
    if (reloadTimer) clearTimeout(reloadTimer);
    if (restartTimer) clearTimeout(restartTimer);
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
