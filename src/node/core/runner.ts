import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BootPayload } from '../../runtime/index.ts';
import { APP_META } from '../../shared/core/meta.ts';
import type { PerfReliefOptions, ThemeConfig } from '../../shared/core/config.ts';
import type {
  PerfGcRequest,
  PerfGcResult,
  PerfReloadUiRequest,
  PerfReloadUiResult,
} from '../../shared/features/perf.ts';
import {
  extractLiveConfigSnapshot,
  mergeConfigPatch,
  type LiveConfigSnapshot,
  type RpcHandlerMap,
  type UpdateProgressSnapshot,
} from '../../shared/core/rpc.ts';
import {
  getActiveRuntimeSlices,
  isRuntimeSliceName,
  type RuntimeSliceName,
} from '../../shared/core/slices.ts';
import type { WallpaperMeta, WallpaperStateSnapshot } from '../../shared/features/wallpaper.ts';
import { createCdpBridge, runCdpOneShot, type CdpOneShotResult } from './bridge.ts';
import {
  createCurrencyRateCoordinator,
  fetchLiveUsdToCnyRate,
  type CurrencyFetchLike,
  type CurrencyRateCoordinator,
} from '../features/currency.ts';
import {
  createColdStartRelaunchController,
  isPidAlive,
  sendMacDesktopNotification,
} from '../system/relaunch.ts';
import { ensureConfigFile, loadConfig, loadI18nOverrides, saveConfig } from './store.ts';
import {
  isRunningProductionDaemon,
  isServiceInstalled,
  removeDaemonPid,
  restartBackgroundService,
  stopDaemonByPidFile,
  writeDaemonPid,
} from '../system/service.ts';
import {
  isDevLeaseActive,
  readDevLease,
  removeDevStandby,
  writeDevStandby,
  type DevLeaseRecord,
} from '../system/dev-lease.ts';
import { readManifest, rollbackBundles } from '../system/manifest.ts';
import { resolvePaths, type ResolvedPaths } from './paths.ts';
import {
  createConversationTelemetryReader,
  type ConversationTelemetryReader,
} from '../features/telemetry.ts';
import {
  createTurnMetricsReader,
  type TurnMetricsReader,
} from '../features/turn-metrics.ts';
import {
  createActivityPreviewReader,
  type ActivityPreviewReader,
} from '../features/activity.ts';
import {
  createSubagentProgressReader,
  type SubagentProgressReader,
} from '../features/progress.ts';
import { createHomeAnalyticsReader, type HomeAnalyticsReader } from '../usage/home.ts';
import {
  createFileOpsService,
  isBlockedCustomEditorCommand,
  type FileOpsService,
} from '../features/file-ops.ts';
import { savePastedFileAttachment, savePastedTextAttachment } from '../features/paste-cache.ts';
import { createMonitorDataReader, type MonitorDataReader } from '../usage/monitor.ts';
import { createUsageStore, type UsageStore } from '../usage/store.ts';
import {
  createAppPerfCollector,
  type AppPerfCollector,
  type CdpTargetPerfSample,
} from '../features/perf.ts';
import {
  applyReleaseUpdate,
  checkForUpdate,
  createUpdateCoordinator,
  readUpdateState,
  toUpdateStatusSnapshot,
  type FetchLike,
  type UpdateCoordinator,
} from '../system/updater.ts';
import { createWallpaperStore, readWallpaperMetaSync, type WallpaperStore } from '../features/wallpaper.ts';

const MAX_DAEMON_LOG_BYTES = 2 * 1024 * 1024;

/**
 * Appends a single log line to the daemon log file with size-bounded truncation.
 * Used on Windows where wscript/detached launches discard stdout/stderr.
 */
export function appendDaemonLogFile(
  logFile: string,
  line: string,
  maxBytes = MAX_DAEMON_LOG_BYTES
): void {
  if (!logFile) return;
  try {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    const st = fs.statSync(logFile, { throwIfNoEntry: false });
    if (st && st.size >= maxBytes) {
      fs.writeFileSync(logFile, `${line}\n`, 'utf8');
    } else {
      fs.appendFileSync(logFile, `${line}\n`, 'utf8');
    }
  } catch {
    // Best-effort file logging; never interrupt daemon execution.
  }
}

function readTextSafe(filePath: string): string {
  try {
    return fs.existsSync(filePath) ? fs.readFileSync(filePath, 'utf8') : '';
  } catch {
    return '';
  }
}

/**
 * Classifies top-level Antigravity user-data directory watch events so only instance lock and
 * DevTools port file changes trigger an immediate CDP scan.
 */
export function classifyHostDataWatchEvent(
  filename: string | Buffer | null | undefined,
  portFileName = 'DevToolsActivePort'
): 'lock' | 'port' | null {
  if (!filename) return 'lock';
  const name = String(filename);
  if (name === 'SingletonLock' || name === 'lockfile') return 'lock';
  if (name === portFileName || name === 'DevToolsActivePort') return 'port';
  return null;
}

export interface StartDaemonOptions {
  once?: boolean;
  cleanupOnly?: boolean;
  distDir?: string;
  devMode?: boolean;
}

let cachedBundleHashRuntime: string | null = null;
let cachedBundleHashCss: string | null = null;
let cachedBundleHashDigest = '';

function getBundleContentHash(runtimeJs: string, cssText: string): string {
  if (runtimeJs === cachedBundleHashRuntime && cssText === cachedBundleHashCss) {
    return cachedBundleHashDigest;
  }
  cachedBundleHashRuntime = runtimeJs;
  cachedBundleHashCss = cssText;
  cachedBundleHashDigest = crypto
    .createHash('sha256')
    .update(runtimeJs)
    .update('\0')
    .update(cssText)
    .digest('hex');
  return cachedBundleHashDigest;
}

function computeBundleFilesDigest(runtimePath: string, stylesPath: string): string {
  const hash = crypto.createHash('sha256');
  try {
    if (fs.existsSync(runtimePath)) {
      hash.update(fs.readFileSync(runtimePath));
    }
  } catch {
    // Ignore transient unreadable runtime file.
  }
  hash.update('\0');
  try {
    if (fs.existsSync(stylesPath)) {
      hash.update(fs.readFileSync(stylesPath));
    }
  } catch {
    // Ignore missing optional styles bundle.
  }
  return hash.digest('hex');
}

/**
 * Computes a reload hash excluding hot-synced visual, ambient, pet, privacy, perf-relief, and
 * daemon-only config fields so changing them broadcasts live without tearing down the runtime.
 */
export function computeCoreReloadSignature(input: {
  config: ThemeConfig;
  i18nOverrides: Record<string, string>;
  runtimeJs: string;
  cssText: string;
  bundleDigest?: string;
}): string {
  const {
    wallpaper: _ignoredWallpaper,
    ambient: _ignoredAmbient,
    pet: _ignoredPet,
    inputAssist: _ignoredInputAssist,
    updates: _ignoredUpdates,
    cdp: _ignoredCdp,
    sidebar,
    currency,
    perf,
    ...restConfig
  } = input.config;
  const coreConfig = {
    ...restConfig,
    // Privacy blur masks hot-sync via root attributes; only sidebar/stats mount flags require reload.
    sidebar: {
      enabled: sidebar.enabled,
      overviewStats: sidebar.overviewStats,
      hoverStats: sidebar.hoverStats,
    },
    // Ignore non-visual rate sync metadata so unchanged daily syncs never force a full reload.
    currency: { code: currency.code, cnyRate: currency.cnyRate },
    // Only perf.enabled requires mounting/unmounting the sidebar entry; acceleration toggles hot-sync.
    perf: { enabled: perf.enabled },
  };
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(coreConfig))
    .update('\0')
    .update(JSON.stringify(input.i18nOverrides))
    .update('\0')
    .update(input.bundleDigest ?? getBundleContentHash(input.runtimeJs, input.cssText))
    .digest('hex');
}

/**
 * Computes a shell-level reload hash that also excludes hot-mountable feature slices
 * (`home.enabled`, `monitor.enabled`, `perf.enabled`) so toggling them injects/unmounts only
 * the affected slice without tearing down the core shell or closing Settings.
 */
function computeShellReloadSignature(input: {
  config: ThemeConfig;
  i18nOverrides: Record<string, string>;
  runtimeJs: string;
  cssText: string;
  bundleDigest?: string;
}): string {
  return computeCoreReloadSignature({
    ...input,
    config: {
      ...input.config,
      home: { ...input.config.home, enabled: true },
      turnMetrics: { ...input.config.turnMetrics, enabled: true },
      monitor: { ...input.config.monitor, enabled: true },
      perf: { ...input.config.perf, enabled: true },
    },
  });
}

export interface DaemonRpcContext {
  distDir: string;
  getConfig: () => ThemeConfig;
  getPaths: () => ResolvedPaths;
  onConfigUpdated: (nextConfig: ThemeConfig) => void;
  onWallpaperUpdated?: (nextConfig: ThemeConfig, snapshot: WallpaperStateSnapshot) => void;
  onBundleChanged?: () => void;
  onBeforeRuntimeSwap?: () => void;
  onAfterRuntimeSwap?: () => void;
  onUpdateProgress?: (progress: UpdateProgressSnapshot | null) => void;
  scheduleServiceRestart?: () => boolean;
  updateCoordinator?: UpdateCoordinator;
  currencyCoordinator?: CurrencyRateCoordinator;
  currencyFetchImpl?: CurrencyFetchLike;
  telemetryReader?: ConversationTelemetryReader;
  turnMetricsReader?: TurnMetricsReader;
  subagentProgressReader?: SubagentProgressReader;
  activityPreviewReader?: ActivityPreviewReader;
  usageStore?: UsageStore;
  homeAnalyticsReader?: HomeAnalyticsReader;
  monitorDataReader?: MonitorDataReader;
  fileOpsService?: FileOpsService;
  perfCollector?: AppPerfCollector;
  loadSliceTarget?: (
    targetId: string | undefined,
    name: RuntimeSliceName
  ) => Promise<{ ok: boolean; loaded: boolean; error?: string }>;
  wallpaperStore?: WallpaperStore;
  fetchImpl?: FetchLike;
}

/**
 * Creates the daemon-side RPC handler map backing page-initiated settings and update actions.
 */
export function createDaemonRpcHandlers(ctx: DaemonRpcContext): RpcHandlerMap {
  const initialPaths = ctx.getPaths();
  const sharedUsageStore =
    ctx.usageStore ??
    (!ctx.telemetryReader || !ctx.homeAnalyticsReader || !ctx.monitorDataReader
      ? createUsageStore({
          legacyJsonFiles: [initialPaths.monitorCacheFile, initialPaths.homeAnalyticsCacheFile],
        })
      : undefined);
  const telemetryReader =
    ctx.telemetryReader ?? createConversationTelemetryReader({ store: sharedUsageStore });
  const turnMetricsReader = ctx.turnMetricsReader ?? createTurnMetricsReader();
  const subagentProgressReader = ctx.subagentProgressReader ?? createSubagentProgressReader();
  const activityPreviewReader = ctx.activityPreviewReader ?? createActivityPreviewReader();
  const homeAnalyticsReader =
    ctx.homeAnalyticsReader ?? createHomeAnalyticsReader({ store: sharedUsageStore });
  const monitorDataReader =
    ctx.monitorDataReader ?? createMonitorDataReader({ store: sharedUsageStore });
  const fileOpsService = ctx.fileOpsService ?? createFileOpsService();
  const wallpaperStore = ctx.wallpaperStore ?? createWallpaperStore();
  let updateMutationInFlight = false;
  return {
    'config.get': () => {
      const paths = ctx.getPaths();
      const runtimeManifest = readManifest(paths.runtimeDir);
      const distManifest =
        path.resolve(ctx.distDir) === path.resolve(paths.runtimeDir)
          ? runtimeManifest
          : readManifest(ctx.distDir);
      const installed = runtimeManifest ?? distManifest;
      const backup = readManifest(paths.backupDir);
      const changelog = installed?.changelog?.length
        ? installed.changelog
        : (distManifest?.changelog ?? []);
      const updateStatus = ctx.updateCoordinator
        ? ctx.updateCoordinator.getSnapshot()
        : toUpdateStatusSnapshot(
            readUpdateState(paths.updateStateFile),
            runtimeManifest?.version ?? null
          );
      return {
        config: ctx.getConfig(),
        version: installed?.version ?? null,
        backupVersion: backup?.version ?? null,
        updateStatus,
        changelog,
        wallpaperMedia: wallpaperStore.readMeta(paths),
      };
    },

    'config.update': (patch) => {
      if (
        patch &&
        typeof patch === 'object' &&
        patch.menu &&
        typeof patch.menu === 'object' &&
        typeof patch.menu.customEditorCommand === 'string' &&
        isBlockedCustomEditorCommand(
          patch.menu.customEditorCommand,
          process.platform === 'darwin' ? 'darwin' : process.platform === 'win32' ? 'win32' : 'linux'
        )
      ) {
        throw new Error('Shells and script interpreters are blocked as custom editor commands for safety');
      }
      const paths = ctx.getPaths();
      const next = mergeConfigPatch(ctx.getConfig(), patch);
      saveConfig(paths.configFile, next);
      ctx.onConfigUpdated(next);
      return { config: next };
    },

    'currency.refreshRate': async () => {
      if (ctx.currencyCoordinator) {
        return ctx.currencyCoordinator.refreshNow({ manual: true });
      }
      const fetched = await fetchLiveUsdToCnyRate({ fetchImpl: ctx.currencyFetchImpl });
      const cur = ctx.getConfig();
      if (!fetched.ok) {
        return {
          ok: false,
          currency: cur.currency,
          provider: null,
          changed: false,
          error: fetched.error,
        };
      }
      const changed = Math.abs(fetched.cnyRate - cur.currency.cnyRate) > 1e-6;
      const next = mergeConfigPatch(cur, {
        currency: {
          cnyRate: fetched.cnyRate,
          rateSource: 'auto',
          rateUpdatedAt: Date.now(),
        },
      });
      saveConfig(ctx.getPaths().configFile, next);
      ctx.onConfigUpdated(next);
      return {
        ok: true,
        currency: next.currency,
        provider: fetched.provider,
        changed,
      };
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
      const source = params?.silent ? 'silent' : 'manual';
      if (ctx.updateCoordinator) {
        const res = await ctx.updateCoordinator.checkNow({
          tag: params?.tag,
          source,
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
          ...(res.releaseNotes.length > 0 ? { releaseNotes: res.releaseNotes } : {}),
          error: res.error,
        };
      }
      const res = await checkForUpdate({
        paths: ctx.getPaths(),
        tag: params?.tag,
        preferLightweight: source === 'silent',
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
        ...(res.releaseNotes.length > 0 ? { releaseNotes: res.releaseNotes } : {}),
        error: res.error,
      };
    },

    'update.apply': async (params) => {
      if (updateMutationInFlight) {
        return {
          ok: false,
          applied: false,
          currentVersion: readManifest(ctx.getPaths().runtimeDir)?.version ?? null,
          version: null,
          previousVersion: null,
          backupCreated: false,
          restarting: false,
          message: 'Another update or rollback operation is already in progress.',
          error: 'Update operation already in progress',
        };
      }
      updateMutationInFlight = true;
      let restarting = false;
      ctx.onBeforeRuntimeSwap?.();
      try {
        const res = await applyReleaseUpdate({
          paths: ctx.getPaths(),
          tag: params?.tag,
          force: params?.force,
          fetchImpl: ctx.fetchImpl,
          onProgress: ctx.onUpdateProgress,
        });
        if (res.ok && !res.applied) {
          ctx.onUpdateProgress?.(null);
        }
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
      } finally {
        updateMutationInFlight = false;
        if (!restarting) {
          ctx.onAfterRuntimeSwap?.();
        }
      }
    },

    'update.rollback': () => {
      if (updateMutationInFlight) {
        return {
          ok: false,
          restoredVersion: null,
          replacedVersion: null,
          restarting: false,
          error: 'Another update or rollback operation is already in progress.',
        };
      }
      updateMutationInFlight = true;
      let restarting = false;
      ctx.onBeforeRuntimeSwap?.();
      try {
        const paths = ctx.getPaths();
        const res = rollbackBundles(paths.runtimeDir, paths.backupDir);
        ctx.updateCoordinator?.recordRolledBack(res.restoredVersion);
        restarting = ctx.scheduleServiceRestart ? ctx.scheduleServiceRestart() : false;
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
      } finally {
        updateMutationInFlight = false;
        if (!restarting) {
          ctx.onAfterRuntimeSwap?.();
        }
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
      const paths = ctx.getPaths();
      return telemetryReader.read(cascadeId, paths.conversationsDir, paths.usageCacheDbFile);
    },

    'telemetry.getTurns': async (params) => {
      const cascadeId =
        params && typeof params === 'object' && typeof params.cascadeId === 'string'
          ? params.cascadeId
          : '';
      const paths = ctx.getPaths();
      return turnMetricsReader.read(cascadeId, paths.conversationsDir);
    },

    'telemetry.quotaUsage': async (params) => {
      const windows =
        params && typeof params === 'object' && Array.isArray(params.windows)
          ? params.windows
          : [];
      const paths = ctx.getPaths();
      return telemetryReader.readQuotaUsage(
        windows,
        paths.conversationsDir,
        paths.usageCacheDbFile,
        params && typeof params === 'object'
          ? {
              fresh: params.fresh === true,
              observedAtMs: typeof params.observedAtMs === 'number' ? params.observedAtMs : undefined,
              accountKey: typeof params.accountKey === 'string' ? params.accountKey : undefined,
            }
          : undefined
      );
    },

    'progress.subagent': async (params) => {
      const cascadeId =
        params && typeof params === 'object' && typeof params.cascadeId === 'string'
          ? params.cascadeId
          : '';
      const locale =
        params && typeof params === 'object' && params.locale === 'en' ? 'en' : 'zh';
      const activeHint = Boolean(params && typeof params === 'object' && params.activeHint);
      const paths = ctx.getPaths();
      return subagentProgressReader.read(cascadeId, paths.conversationsDir, locale, activeHint);
    },

    'activity.previews': async (params) => {
      const cascadeIds =
        params && typeof params === 'object' && Array.isArray(params.cascadeIds)
          ? params.cascadeIds.filter((id): id is string => typeof id === 'string')
          : [];
      const paths = ctx.getPaths();
      return activityPreviewReader.readBatch(cascadeIds, paths.conversationsDir);
    },

    'analytics.getHome': async (params) => {
      const paths = ctx.getPaths();
      return homeAnalyticsReader.getHome(
        params,
        paths.conversationsDir,
        paths.usageCacheDbFile || paths.homeAnalyticsCacheFile
      );
    },

    'monitor.queryRequests': async (params) => {
      const paths = ctx.getPaths();
      return monitorDataReader.queryRequests(
        params,
        paths.conversationsDir,
        paths.usageCacheDbFile || paths.monitorCacheFile
      );
    },

    'monitor.getOverview': async (params) => {
      const paths = ctx.getPaths();
      return monitorDataReader.getOverview(
        params,
        paths.conversationsDir,
        paths.usageCacheDbFile || paths.monitorCacheFile
      );
    },

    'perf.snapshot': async (_params, meta) => {
      if (!ctx.perfCollector) {
        return {
          ok: false,
          sampledAtMs: Date.now(),
          domCounters: null,
          heapUsage: null,
          metricsDelta: null,
          processTree: null,
          error: 'Performance collector unavailable',
        };
      }
      return ctx.perfCollector.snapshot(meta?.targetId);
    },

    'perf.stop': async (_params, meta) => {
      if (!ctx.perfCollector) return { ok: true };
      return ctx.perfCollector.stop(meta?.targetId);
    },

    'perf.gc': async (params, meta) => {
      if (!ctx.perfCollector) {
        return {
          ok: false,
          beforeUsedBytes: null,
          afterUsedBytes: null,
          freedBytes: null,
          error: 'Performance collector unavailable',
        };
      }
      return ctx.perfCollector.gc(meta?.targetId, params);
    },

    'perf.reloadUi': async (params, meta) => {
      if (!ctx.perfCollector) {
        return {
          ok: false,
          purgedWebviews: 0,
          reloadedTargets: 0,
          error: 'Performance collector unavailable',
        };
      }
      return ctx.perfCollector.reloadUi(meta?.targetId, params);
    },

    'input.saveTextAttachment': async (params) => {
      const paths = ctx.getPaths();
      return savePastedTextAttachment(paths.stateDir, params);
    },

    'input.saveFileAttachment': async (params) => {
      const paths = ctx.getPaths();
      return savePastedFileAttachment(paths.stateDir, params);
    },

    'runtime.loadSlice': async (params, meta) => {
      const name = params && typeof params === 'object' ? params.name : undefined;
      if (!isRuntimeSliceName(name)) {
        return { ok: false, loaded: false, error: 'Invalid runtime slice name' };
      }
      if (!ctx.loadSliceTarget) {
        return { ok: false, loaded: false, error: 'Bridge slice loader unavailable' };
      }
      return ctx.loadSliceTarget(meta?.targetId, name);
    },

    'file.listEditors': async (params) => {
      return fileOpsService.listEditors(
        params && typeof params === 'object' ? { force: params.force === true } : undefined
      );
    },

    'file.inspect': async (params) => {
      const filePath = params && typeof params === 'object' ? params.path : '';
      return fileOpsService.inspectFile(filePath);
    },

    'file.inspectDirs': async (params) => {
      const paths = params && typeof params === 'object' && Array.isArray(params.paths) ? params.paths : [];
      return fileOpsService.inspectDirs(paths);
    },

    'file.openInEditor': async (params) => {
      if (!params || typeof params !== 'object') {
        return { ok: false, error: 'Missing file open request' };
      }
      // Always source custom editor command from trusted server-side config rather than RPC params.
      const trustedCustomCommand = ctx.getConfig().menu.customEditorCommand;
      return fileOpsService.openInEditor({
        ...params,
        customCommand: trustedCustomCommand,
      });
    },

    'file.reveal': async (params) => {
      const filePath = params && typeof params === 'object' ? params.path : '';
      return fileOpsService.revealInFileManager(filePath);
    },

    'file.readForSave': async (params) => {
      const filePath = params && typeof params === 'object' ? params.path : '';
      return fileOpsService.readForSave(filePath);
    },

    'file.saveAsNative': async (params) => {
      const filePath = params && typeof params === 'object' ? params.path : '';
      const suggestedName =
        params && typeof params === 'object' && typeof params.suggestedName === 'string'
          ? params.suggestedName
          : undefined;
      return fileOpsService.saveAsNative(filePath, suggestedName);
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

  const readFileStatSig = (filePath: string): string => {
    try {
      const st = fs.statSync(filePath);
      return `${st.mtimeMs}:${st.size}`;
    } catch {
      return '';
    }
  };

  let runtimeStatSig = readFileStatSig(runtimePath);
  let stylesStatSig = readFileStatSig(stylesPath);
  let configStatSig = readFileStatSig(currentPaths.configFile);
  let i18nOverrideStatSig = readFileStatSig(currentPaths.i18nOverrideFile);
  let i18nOverrides = loadI18nOverrides(currentPaths.i18nOverrideFile);

  if (!runtimeStatSig || runtimeStatSig.endsWith(':0')) {
    console.error(`${APP_META.logPrefix} Missing ${runtimePath}. Run "pnpm build" first.`);
    process.exit(1);
  }
  let bundleDigest = computeBundleFilesDigest(runtimePath, stylesPath);

  const log = (msg: string) => {
    const ts = new Date().toISOString();
    const line = `[${ts}] ${APP_META.logPrefix} ${msg}`;
    console.log(line);
    if (process.platform === 'win32') {
      appendDaemonLogFile(currentPaths.logFile, line);
    }
  };

  const devMode = options?.devMode === true;
  if (!devMode) {
    stopDaemonByPidFile(currentPaths.pidFile, process.pid);
    writeDaemonPid(currentPaths.pidFile, process.pid);
  }

  const relaunchCtrl = createColdStartRelaunchController(log, {
    notify: !devMode && process.platform === 'darwin' ? sendMacDesktopNotification : undefined,
  });

  let reloadTimer: ReturnType<typeof setTimeout> | null = null;
  let refreshNewDocTimer: ReturnType<typeof setTimeout> | null = null;
  let restartTimer: ReturnType<typeof setTimeout> | null = null;
  let restartFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  let standbyPollTimer: ReturnType<typeof setInterval> | null = null;
  let shuttingDown = false;
  let standbyMode = false;
  let restartingForUpdate = false;
  let activeDevLease: DevLeaseRecord | null = null;
  let verifiedDevLeaseKey: string | null = null;
  let standbyTransitionChain: Promise<void> = Promise.resolve();
  let distWatcher: fs.FSWatcher | null = null;
  let stateWatcher: fs.FSWatcher | null = null;
  let hostDataWatcher: fs.FSWatcher | null = null;
  let hostDataWatchDir: string | null = null;
  let hostDataWatchTimer: ReturnType<typeof setTimeout> | null = null;
  let hostDataWatchPendingForce = false;
  let scheduleReload = (_reason: string) => {};
  let broadcastUpdate = (_status: ReturnType<UpdateCoordinator['getSnapshot']>) => {};
  let syncWallpaperLive = (_snapshot: WallpaperStateSnapshot) => {};
  let syncPerfReliefLive = (_options: PerfReliefOptions) => {};
  let syncLiveConfigLive = (_snapshot: LiveConfigSnapshot) => {};
  let syncSlicesLive = (_nextConfig: ThemeConfig, _media?: WallpaperMeta | null) => {};
  let samplePerfTargetFn = async (_targetId?: string): Promise<CdpTargetPerfSample | null> => null;
  let disablePerfTargetFn = async (_targetId?: string): Promise<void> => {};
  let runPerfGcTargetFn = async (
    _targetId?: string,
    _req?: PerfGcRequest
  ): Promise<PerfGcResult> => ({
    ok: false,
    beforeUsedBytes: null,
    afterUsedBytes: null,
    freedBytes: null,
    error: 'Bridge not initialized',
  });
  let reloadUiTargetFn = async (
    _targetId?: string,
    _req?: PerfReloadUiRequest
  ): Promise<PerfReloadUiResult> => ({
    ok: false,
    purgedWebviews: 0,
    reloadedTargets: 0,
    error: 'Bridge not initialized',
  });
  let loadSliceTargetFn = async (
    _targetId: string | undefined,
    _name: RuntimeSliceName
  ): Promise<{ ok: boolean; loaded: boolean; error?: string }> => ({
    ok: false,
    loaded: false,
    error: 'Bridge not initialized',
  });
  let stopDistWatcher = () => {};
  let startDistWatcher = () => {};
  let stopHostDataWatcher = () => {};
  let startHostDataWatcher = () => {};

  const wallpaperStore = createWallpaperStore();
  const usageStore = createUsageStore({
    legacyJsonFiles: [currentPaths.monitorCacheFile, currentPaths.homeAnalyticsCacheFile],
  });
  const telemetryReader = createConversationTelemetryReader({ store: usageStore });
  const turnMetricsReader = createTurnMetricsReader();
  const subagentProgressReader = createSubagentProgressReader();
  const activityPreviewReader = createActivityPreviewReader();
  const perfCollector = createAppPerfCollector({
    sampleTargetCdp: (targetId) => samplePerfTargetFn(targetId),
    disableTargetCdp: (targetId) => disablePerfTargetFn(targetId),
    runTargetGc: (targetId, req) => runPerfGcTargetFn(targetId, req),
    reloadTargetUi: (targetId, req) => reloadUiTargetFn(targetId, req),
  });

  const updateCoordinator = createUpdateCoordinator({
    getConfig: () => currentConfig,
    getPaths: () => currentPaths,
    log,
    onStatusChanged: (status) => {
      broadcastUpdate(status);
    },
  });

  const currencyCoordinator = createCurrencyRateCoordinator({
    getConfig: () => currentConfig,
    getPaths: () => currentPaths,
    log,
    onConfigUpdated: (nextConfig) => {
      currentConfig = nextConfig;
      scheduleReload('currency:rate-sync');
    },
  });

  const computeReloadSignature = () =>
    computeShellReloadSignature({
      config: currentConfig,
      i18nOverrides,
      runtimeJs: '',
      cssText: '',
      bundleDigest,
    });

  const computeActiveSliceSignature = (cfg: ThemeConfig) =>
    getActiveRuntimeSlices(cfg).join(',');

  const computeWallpaperSignature = (snapshot: WallpaperStateSnapshot) =>
    `${JSON.stringify(snapshot.config)}\0${snapshot.media?.hash ?? ''}`;

  const extractPerfRelief = (cfg: ThemeConfig): PerfReliefOptions => ({
    idleAutoGc: Boolean(cfg.perf.idleAutoGc),
  });

  const computePerfReliefSignature = (opts: PerfReliefOptions) => (opts.idleAutoGc ? '1' : '0');

  const computeLiveConfigSignature = (snapshot: LiveConfigSnapshot) => JSON.stringify(snapshot);

  let lastReloadSig = computeReloadSignature();
  let lastActiveSliceSig = computeActiveSliceSignature(currentConfig);
  let lastWallpaperSig = computeWallpaperSignature({
    config: currentConfig.wallpaper,
    media: wallpaperStore.readMeta(currentPaths),
  });
  let lastPerfReliefSig = computePerfReliefSignature(extractPerfRelief(currentConfig));
  let lastLiveConfigSig = computeLiveConfigSignature(extractLiveConfigSnapshot(currentConfig));

  const rpcHandlers = createDaemonRpcHandlers({
    distDir,
    getConfig: () => currentConfig,
    getPaths: () => currentPaths,
    updateCoordinator,
    currencyCoordinator,
    wallpaperStore,
    telemetryReader,
    turnMetricsReader,
    subagentProgressReader,
    activityPreviewReader,
    usageStore,
    perfCollector,
    loadSliceTarget: (targetId, name) => loadSliceTargetFn(targetId, name),
    onConfigUpdated: (nextConfig) => {
      currentConfig = nextConfig;
      currentPaths = resolvePaths(currentConfig);
      configStatSig = readFileStatSig(currentPaths.configFile);
      if (!currentConfig.enabled) {
        stopHostDataWatcher();
      }
      updateCoordinator.reschedule();
      currencyCoordinator.reschedule();
      const nextSig = computeReloadSignature();
      if (nextSig === lastReloadSig) {
        const nextWallpaperSnapshot: WallpaperStateSnapshot = {
          config: currentConfig.wallpaper,
          media: wallpaperStore.readMeta(currentPaths),
        };
        const nextActiveSliceSig = computeActiveSliceSignature(currentConfig);
        if (nextActiveSliceSig !== lastActiveSliceSig) {
          lastActiveSliceSig = nextActiveSliceSig;
          syncSlicesLive(currentConfig, nextWallpaperSnapshot.media);
        }
        const nextWallpaperSig = computeWallpaperSignature(nextWallpaperSnapshot);
        if (nextWallpaperSig !== lastWallpaperSig) {
          lastWallpaperSig = nextWallpaperSig;
          syncWallpaperLive(nextWallpaperSnapshot);
        }
        const nextPerfRelief = extractPerfRelief(currentConfig);
        const nextPerfSig = computePerfReliefSignature(nextPerfRelief);
        if (nextPerfSig !== lastPerfReliefSig) {
          lastPerfReliefSig = nextPerfSig;
          syncPerfReliefLive(nextPerfRelief);
        }
        const nextLiveConfig = extractLiveConfigSnapshot(currentConfig);
        const nextLiveSig = computeLiveConfigSignature(nextLiveConfig);
        if (nextLiveSig !== lastLiveConfigSig) {
          lastLiveConfigSig = nextLiveSig;
          syncLiveConfigLive(nextLiveConfig);
        }
        return;
      }
      scheduleReload('rpc:config.update');
    },
    onWallpaperUpdated: (nextConfig, snapshot) => {
      currentConfig = nextConfig;
      currentPaths = resolvePaths(currentConfig);
      configStatSig = readFileStatSig(currentPaths.configFile);
      lastWallpaperSig = computeWallpaperSignature(snapshot);
      const nextActiveSliceSig = computeActiveSliceSignature(currentConfig);
      if (nextActiveSliceSig !== lastActiveSliceSig) {
        lastActiveSliceSig = nextActiveSliceSig;
        syncSlicesLive(currentConfig, snapshot.media);
      }
      syncWallpaperLive(snapshot);
    },
    onBundleChanged: () => {
      if (path.resolve(distDir) === path.resolve(currentPaths.runtimeDir)) {
        scheduleReload('rpc:bundle-changed');
      }
    },
    onBeforeRuntimeSwap: () => {
      if (path.resolve(distDir) === path.resolve(currentPaths.runtimeDir)) {
        stopDistWatcher();
      }
    },
    onAfterRuntimeSwap: () => {
      if (path.resolve(distDir) === path.resolve(currentPaths.runtimeDir)) {
        startDistWatcher();
      }
    },
    onUpdateProgress: (progress) => {
      void bridge.broadcastUpdateProgress(progress);
    },
    scheduleServiceRestart: () => {
      if (devMode || !isServiceInstalled(currentPaths)) return false;
      restartingForUpdate = true;
      if (restartTimer) clearTimeout(restartTimer);
      restartTimer = setTimeout(() => {
        restartTimer = null;
        log('Restarting background service after RPC update/rollback...');
        try {
          const res = restartBackgroundService(currentPaths, {
            daemonPath: path.join(currentPaths.runtimeDir, 'daemon.mjs'),
            cwd: currentPaths.runtimeDir,
          });
          if (res?.restartedInPlace) {
            if (restartFallbackTimer) clearTimeout(restartFallbackTimer);
            restartFallbackTimer = setTimeout(() => {
              restartFallbackTimer = null;
              if (!shuttingDown) {
                log(
                  'In-place service restart did not terminate daemon in time; exiting for service manager respawn...'
                );
                void shutdown();
              }
            }, 1500);
            restartFallbackTimer.unref?.();
          }
        } catch (err) {
          restartingForUpdate = false;
          log(
            `Background service restart failed: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }, 150);
      return true;
    },
  });

  const textCache = new Map<string, { sig: string; text: string }>();
  let textCacheEvictTimer: ReturnType<typeof setTimeout> | null = null;
  const readBundleTextCached = (filePath: string): string => {
    try {
      const st = fs.statSync(filePath, { throwIfNoEntry: false });
      if (!st || !st.isFile()) {
        textCache.delete(filePath);
        return '';
      }
      const sig = `${Math.trunc(st.mtimeMs)}:${st.size}`;
      const hit = textCache.get(filePath);
      if (hit && hit.sig === sig) {
        if (textCacheEvictTimer) clearTimeout(textCacheEvictTimer);
        textCacheEvictTimer = setTimeout(() => {
          textCache.clear();
          textCacheEvictTimer = null;
        }, 15_000);
        textCacheEvictTimer.unref?.();
        return hit.text;
      }
      const text = fs.readFileSync(filePath, 'utf8');
      textCache.set(filePath, { sig, text });
      if (textCacheEvictTimer) clearTimeout(textCacheEvictTimer);
      textCacheEvictTimer = setTimeout(() => {
        textCache.clear();
        textCacheEvictTimer = null;
      }, 15_000);
      textCacheEvictTimer.unref?.();
      return text;
    } catch {
      return '';
    }
  };

  const bridge = createCdpBridge({
    getPayload: () => ({
      boot: {
        config: currentConfig,
        cssText: readBundleTextCached(stylesPath),
        i18nOverrides,
        updateStatus: updateCoordinator.getSnapshot(),
        wallpaperMedia: wallpaperStore.readMeta(currentPaths),
        rpcAvailable: true,
      } satisfies BootPayload,
      runtimeJs: readBundleTextCached(runtimePath),
    }),
    getPaths: () => currentPaths,
    getConfig: () => currentConfig,
    log,
    rpcHandlers,
    onAttached: () => {
      relaunchCtrl.markCdpAttached(currentPaths.relaunchGuardFile);
      updateCoordinator.notifyClientAttached();
    },
    onScanComplete: ({ portReachable, forceRelaunchProbe }) => {
      if (portReachable || !currentConfig.enabled) {
        stopHostDataWatcher();
        return;
      }
      startHostDataWatcher();
      void relaunchCtrl.maybeRelaunch({
        config: currentConfig,
        paths: currentPaths,
        hasReachableCdp: false,
        force: forceRelaunchProbe,
      });
    },
  });

  broadcastUpdate = (status) => {
    void bridge.broadcastUpdateStatus(status);
  };

  const scheduleRefreshNewDocumentScripts = () => {
    if (shuttingDown || standbyMode) return;
    if (refreshNewDocTimer) clearTimeout(refreshNewDocTimer);
    refreshNewDocTimer = setTimeout(() => {
      refreshNewDocTimer = null;
      if (!shuttingDown && !standbyMode) {
        void bridge.refreshNewDocumentScripts();
      }
    }, 1_000);
    refreshNewDocTimer.unref?.();
  };

  syncWallpaperLive = (snapshot) => {
    scheduleRefreshNewDocumentScripts();
    void bridge.broadcastWallpaperState(snapshot);
  };

  syncPerfReliefLive = (options) => {
    scheduleRefreshNewDocumentScripts();
    void bridge.broadcastPerfRelief(options);
  };

  syncLiveConfigLive = (snapshot) => {
    scheduleRefreshNewDocumentScripts();
    void bridge.broadcastLiveConfig(snapshot);
  };

  syncSlicesLive = (nextConfig, media) => {
    if (refreshNewDocTimer) {
      clearTimeout(refreshNewDocTimer);
      refreshNewDocTimer = null;
    }
    if (!shuttingDown) {
      void bridge.refreshNewDocumentScripts();
    }
    void bridge.syncSlices(nextConfig, media);
  };

  samplePerfTargetFn = (targetId) => bridge.samplePerfTarget(targetId);
  disablePerfTargetFn = (targetId) => bridge.disablePerfTarget(targetId);
  runPerfGcTargetFn = (targetId, req) => bridge.runPerfGcTarget(targetId, req);
  reloadUiTargetFn = (targetId, req) => bridge.reloadUiTarget(targetId, req);
  loadSliceTargetFn = (targetId, name) => bridge.loadSliceTarget(targetId, name);

  let pendingReloadReason: string | null = null;
  let pendingReloadForce = false;

  scheduleReload = (reason: string) => {
    if (shuttingDown || standbyMode) return;
    if (reason !== 'config.json') {
      pendingReloadForce = true;
      pendingReloadReason = reason;
    } else if (!pendingReloadReason) {
      pendingReloadReason = reason;
    }
    if (reloadTimer) clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      reloadTimer = null;
      const effectiveReason = pendingReloadReason ?? reason;
      const forceReload = pendingReloadForce;
      pendingReloadReason = null;
      pendingReloadForce = false;
      if (shuttingDown || standbyMode) return;
      const nextConfigStat = readFileStatSig(currentPaths.configFile);
      const nextRuntimeStat = readFileStatSig(runtimePath);
      const nextStylesStat = readFileStatSig(stylesPath);
      const nextI18nStat = readFileStatSig(currentPaths.i18nOverrideFile);

      if (
        !forceReload &&
        effectiveReason === 'config.json' &&
        nextConfigStat === configStatSig &&
        nextRuntimeStat === runtimeStatSig &&
        nextStylesStat === stylesStatSig &&
        nextI18nStat === i18nOverrideStatSig &&
        computeReloadSignature() === lastReloadSig
      ) {
        return;
      }

      if (
        nextConfigStat !== configStatSig ||
        effectiveReason === 'rpc:config.update' ||
        effectiveReason === 'currency:rate-sync'
      ) {
        configStatSig = nextConfigStat;
        currentConfig = loadConfig(currentPaths.configFile);
        currentPaths = resolvePaths(currentConfig);
        if (!currentConfig.enabled) {
          stopHostDataWatcher();
        }
        updateCoordinator.reschedule();
        currencyCoordinator.reschedule();
      }
      if (nextRuntimeStat !== runtimeStatSig || nextStylesStat !== stylesStatSig) {
        if (nextRuntimeStat && !nextRuntimeStat.endsWith(':0')) {
          runtimeStatSig = nextRuntimeStat;
          stylesStatSig = nextStylesStat;
          bundleDigest = computeBundleFilesDigest(runtimePath, stylesPath);
        }
      }
      if (nextI18nStat !== i18nOverrideStatSig) {
        i18nOverrideStatSig = nextI18nStat;
        i18nOverrides = loadI18nOverrides(currentPaths.i18nOverrideFile);
      }

      const nextSig = computeReloadSignature();
      const nextActiveSliceSig = computeActiveSliceSignature(currentConfig);
      const nextWallpaperSnapshot: WallpaperStateSnapshot = {
        config: currentConfig.wallpaper,
        media: wallpaperStore.readMeta(currentPaths),
      };
      const nextWallpaperSig = computeWallpaperSignature(nextWallpaperSnapshot);
      const nextPerfRelief = extractPerfRelief(currentConfig);
      const nextPerfReliefSig = computePerfReliefSignature(nextPerfRelief);
      const nextLiveConfig = extractLiveConfigSnapshot(currentConfig);
      const nextLiveConfigSig = computeLiveConfigSignature(nextLiveConfig);

      if (nextSig !== lastReloadSig) {
        if (refreshNewDocTimer) {
          clearTimeout(refreshNewDocTimer);
          refreshNewDocTimer = null;
        }
        lastReloadSig = nextSig;
        lastActiveSliceSig = nextActiveSliceSig;
        lastWallpaperSig = nextWallpaperSig;
        lastPerfReliefSig = nextPerfReliefSig;
        lastLiveConfigSig = nextLiveConfigSig;
        log(`Reloading (${reason}) across ${bridge.attachedCount()} target(s)`);
        void bridge.reloadAll();
        return;
      }

      if (nextActiveSliceSig !== lastActiveSliceSig) {
        lastActiveSliceSig = nextActiveSliceSig;
        log(`Syncing feature slices (${reason}) across ${bridge.attachedCount()} target(s)`);
        syncSlicesLive(currentConfig, nextWallpaperSnapshot.media);
      }

      if (nextWallpaperSig !== lastWallpaperSig) {
        lastWallpaperSig = nextWallpaperSig;
        log(`Syncing wallpaper (${reason}) across ${bridge.attachedCount()} target(s)`);
        syncWallpaperLive(nextWallpaperSnapshot);
      }

      if (nextPerfReliefSig !== lastPerfReliefSig) {
        lastPerfReliefSig = nextPerfReliefSig;
        log(`Syncing perf accelerators (${reason}) across ${bridge.attachedCount()} target(s)`);
        syncPerfReliefLive(nextPerfRelief);
      }

      if (nextLiveConfigSig !== lastLiveConfigSig) {
        lastLiveConfigSig = nextLiveConfigSig;
        log(`Syncing live config (${reason}) across ${bridge.attachedCount()} target(s)`);
        syncLiveConfigLive(nextLiveConfig);
      }
    }, 120);
  };

  const configWatchers: fs.FSWatcher[] = [];
  const watchDirFiles = (
    dir: string,
    fileReasons: Record<string, string>,
    onError?: () => void
  ): fs.FSWatcher | null => {
    if (shuttingDown || !fs.existsSync(dir)) return null;
    try {
      const watcher = fs.watch(dir, (_event, filename) => {
        if (!filename) {
          scheduleReload(Object.values(fileReasons)[0] ?? 'change');
          return;
        }
        const reason = fileReasons[String(filename)];
        if (reason) {
          scheduleReload(reason);
        }
      });
      watcher.on('error', (err) => {
        log(`Watch error (${dir}): ${err instanceof Error ? err.message : String(err)}`);
        try {
          watcher.close();
        } catch {}
        onError?.();
      });
      return watcher;
    } catch {
      // Ignore watch failures on unsupported filesystems.
      return null;
    }
  };

  stopHostDataWatcher = () => {
    if (hostDataWatchTimer) {
      clearTimeout(hostDataWatchTimer);
      hostDataWatchTimer = null;
    }
    hostDataWatchPendingForce = false;
    hostDataWatchDir = null;
    if (!hostDataWatcher) return;
    const active = hostDataWatcher;
    hostDataWatcher = null;
    try {
      active.close();
    } catch {}
  };

  startHostDataWatcher = () => {
    if (shuttingDown || standbyMode || !currentConfig.enabled) return;
    const dir = path.dirname(currentPaths.defaultPortFile);
    if (hostDataWatcher && hostDataWatchDir === dir) return;
    stopHostDataWatcher();
    if (!dir || !fs.existsSync(dir)) return;
    try {
      const watcher = fs.watch(dir, (_event, filename) => {
        if (shuttingDown || standbyMode) return;
        const kind = classifyHostDataWatchEvent(filename, path.basename(currentPaths.portFile));
        if (!kind) return;
        if (kind === 'lock') {
          hostDataWatchPendingForce = true;
        }
        if (hostDataWatchTimer) clearTimeout(hostDataWatchTimer);
        hostDataWatchTimer = setTimeout(() => {
          hostDataWatchTimer = null;
          const forceRelaunchProbe = hostDataWatchPendingForce;
          hostDataWatchPendingForce = false;
          if (!shuttingDown && !standbyMode) {
            bridge.triggerScan({ forceRelaunchProbe });
          }
        }, 150);
        hostDataWatchTimer.unref?.();
      });
      watcher.on('error', () => {
        stopHostDataWatcher();
      });
      hostDataWatcher = watcher;
      hostDataWatchDir = dir;
    } catch {
      // Fall back to periodic CDP bridge polling when watching user-data dir is unsupported.
      stopHostDataWatcher();
    }
  };

  stopDistWatcher = () => {
    if (!distWatcher) return;
    const active = distWatcher;
    distWatcher = null;
    try {
      active.close();
    } catch {}
  };

  startDistWatcher = () => {
    stopDistWatcher();
    if (shuttingDown || standbyMode) return;
    const watcher = watchDirFiles(
      distDir,
      {
        [path.basename(runtimePath)]: 'runtime.bundle.js',
        [path.basename(stylesPath)]: 'styles.bundle.css',
      },
      () => {
        distWatcher = null;
      }
    );
    distWatcher = watcher;
  };

  // Merge config watchers by directory so each directory holds at most one fs.watch handle.
  const configFilesByDir = new Map<string, Record<string, string>>();
  const registerConfigWatch = (targetPath: string, reason: string) => {
    const dir = path.dirname(targetPath);
    const map = configFilesByDir.get(dir) ?? {};
    map[path.basename(targetPath)] = reason;
    configFilesByDir.set(dir, map);
  };
  registerConfigWatch(currentPaths.configFile, 'config.json');
  registerConfigWatch(currentPaths.i18nOverrideFile, 'i18n.override.json');
  for (const [dir, fileReasons] of configFilesByDir.entries()) {
    const watcher = watchDirFiles(dir, fileReasons);
    if (watcher) configWatchers.push(watcher);
  }

  const refreshDiskState = () => {
    currentConfig = loadConfig(currentPaths.configFile);
    currentPaths = resolvePaths(currentConfig);
    configStatSig = readFileStatSig(currentPaths.configFile);
    runtimeStatSig = readFileStatSig(runtimePath);
    stylesStatSig = readFileStatSig(stylesPath);
    i18nOverrideStatSig = readFileStatSig(currentPaths.i18nOverrideFile);
    bundleDigest = computeBundleFilesDigest(runtimePath, stylesPath);
    i18nOverrides = loadI18nOverrides(currentPaths.i18nOverrideFile);
    lastReloadSig = computeReloadSignature();
    lastActiveSliceSig = computeActiveSliceSignature(currentConfig);
    lastWallpaperSig = computeWallpaperSignature({
      config: currentConfig.wallpaper,
      media: wallpaperStore.readMeta(currentPaths),
    });
    lastPerfReliefSig = computePerfReliefSignature(extractPerfRelief(currentConfig));
    lastLiveConfigSig = computeLiveConfigSignature(extractLiveConfigSnapshot(currentConfig));
  };

  const checkActiveDevLease = (): DevLeaseRecord | null => {
    const raw = readDevLease(currentPaths.devLeaseFile);
    if (!raw) {
      verifiedDevLeaseKey = null;
      return null;
    }
    const key = `${raw.pid}:${raw.token}`;
    const active = isDevLeaseActive(currentPaths.devLeaseFile, {
      preloadedLease: raw,
      verifyCommand: verifiedDevLeaseKey !== key,
      cleanupStale: true,
    });
    if (!active) {
      verifiedDevLeaseKey = null;
      return null;
    }
    verifiedDevLeaseKey = key;
    return active;
  };

  const enterStandby = async (lease: DevLeaseRecord) => {
    standbyMode = true;
    activeDevLease = lease;
    if (reloadTimer) {
      clearTimeout(reloadTimer);
      reloadTimer = null;
    }
    if (refreshNewDocTimer) {
      clearTimeout(refreshNewDocTimer);
      refreshNewDocTimer = null;
    }
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
    if (restartFallbackTimer) {
      clearTimeout(restartFallbackTimer);
      restartFallbackTimer = null;
    }
    updateCoordinator.stop();
    currencyCoordinator.stop();
    stopDistWatcher();
    stopHostDataWatcher();
    await bridge.suspend();
    perfCollector.dispose();
    telemetryReader.clear();
    turnMetricsReader.clear();
    subagentProgressReader.clear();
    activityPreviewReader.clear();
    usageStore.close();
    if (shuttingDown) return;
    writeDevStandby(currentPaths.devStandbyFile, {
      prodPid: process.pid,
      leasePid: lease.pid,
      token: lease.token,
      enteredAt: Date.now(),
    });
    log(`Entered standby for dev session (devPid: ${lease.pid})`);
  };

  const resumeFromStandby = () => {
    removeDevStandby(currentPaths.devStandbyFile, process.pid);
    refreshDiskState();
    standbyMode = false;
    activeDevLease = null;
    startDistWatcher();
    updateCoordinator.start();
    currencyCoordinator.start();
    bridge.resume();
    log('Dev session ended; resumed production daemon');
  };

  const scheduleStandbyReconcile = () => {
    if (devMode || shuttingDown) return;
    standbyTransitionChain = standbyTransitionChain
      .then(async () => {
        if (shuttingDown) return;
        const lease = checkActiveDevLease();
        if (lease) {
          if (!standbyMode) {
            await enterStandby(lease);
          } else if (activeDevLease?.token !== lease.token || activeDevLease?.pid !== lease.pid) {
            activeDevLease = lease;
            writeDevStandby(currentPaths.devStandbyFile, {
              prodPid: process.pid,
              leasePid: lease.pid,
              token: lease.token,
              enteredAt: Date.now(),
            });
            log(`Updated standby lease ack for dev session (devPid: ${lease.pid})`);
          }
        } else if (standbyMode) {
          resumeFromStandby();
        }
      })
      .catch((err) => {
        log(`Standby reconcile error: ${err instanceof Error ? err.message : String(err)}`);
      });
  };

  const initialDevLease = devMode ? null : checkActiveDevLease();
  if (initialDevLease) {
    standbyMode = true;
    activeDevLease = initialDevLease;
    writeDevStandby(currentPaths.devStandbyFile, {
      prodPid: process.pid,
      leasePid: initialDevLease.pid,
      token: initialDevLease.token,
      enteredAt: Date.now(),
    });
    log(`Daemon started in standby for dev session (pid: ${process.pid}, devPid: ${initialDevLease.pid})`);
  } else {
    if (!devMode) {
      removeDevStandby(currentPaths.devStandbyFile);
    }
    bridge.start();
    updateCoordinator.start();
    currencyCoordinator.start();
    startDistWatcher();
    log(
      `Daemon started${devMode ? ' [dev]' : ''} (pid: ${process.pid}, config: ${currentPaths.configFile})`
    );
  }

  let devLeaseGuardTimer: ReturnType<typeof setInterval> | null = null;
  if (devMode) {
    const initialOwnerLease = readDevLease(currentPaths.devLeaseFile);
    if (initialOwnerLease && initialOwnerLease.pid === process.ppid) {
      devLeaseGuardTimer = setInterval(() => {
        if (shuttingDown) return;
        const current = readDevLease(currentPaths.devLeaseFile);
        const ownerDead = !isPidAlive(initialOwnerLease.pid);
        const leaseLost =
          !current ||
          current.pid !== initialOwnerLease.pid ||
          current.token !== initialOwnerLease.token;
        if (ownerDead || leaseLost) {
          log(
            ownerDead
              ? `Dev parent process (${initialOwnerLease.pid}) exited; stopping orphaned dev daemon...`
              : 'Dev lease released or replaced; stopping dev daemon...'
          );
          void shutdown();
        }
      }, 2_000);
      devLeaseGuardTimer.unref?.();
    }
  } else {
    try {
      fs.mkdirSync(currentPaths.stateDir, { recursive: true });
      const leaseFileName = path.basename(currentPaths.devLeaseFile);
      stateWatcher = fs.watch(currentPaths.stateDir, (_event, filename) => {
        if (!filename || String(filename) === leaseFileName) {
          scheduleStandbyReconcile();
        }
      });
      stateWatcher.on('error', () => {
        try {
          stateWatcher?.close();
        } catch {}
        stateWatcher = null;
      });
    } catch {
      // Fall back to periodic standby poll below.
    }
    let lastStandbyPollAtMs = 0;
    standbyPollTimer = setInterval(() => {
      const nowMs = Date.now();
      // When fs.watch is healthy and daemon is active (not in standby), back off fallback polling to 15s.
      if (!standbyMode && stateWatcher !== null && nowMs - lastStandbyPollAtMs < 15_000) {
        return;
      }
      lastStandbyPollAtMs = nowMs;
      scheduleStandbyReconcile();
    }, 1000);
  }

  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    if (devLeaseGuardTimer) {
      clearInterval(devLeaseGuardTimer);
      devLeaseGuardTimer = null;
    }
    if (standbyPollTimer) {
      clearInterval(standbyPollTimer);
      standbyPollTimer = null;
    }
    try {
      stateWatcher?.close();
    } catch {}
    stateWatcher = null;
    updateCoordinator.stop();
    currencyCoordinator.stop();
    perfCollector.dispose();
    telemetryReader.clear();
    turnMetricsReader.clear();
    subagentProgressReader.clear();
    activityPreviewReader.clear();
    usageStore.close();
    if (reloadTimer) clearTimeout(reloadTimer);
    if (refreshNewDocTimer) clearTimeout(refreshNewDocTimer);
    if (restartTimer) clearTimeout(restartTimer);
    if (restartFallbackTimer) {
      clearTimeout(restartFallbackTimer);
      restartFallbackTimer = null;
    }
    stopDistWatcher();
    stopHostDataWatcher();
    for (const w of configWatchers) {
      try {
        w.close();
      } catch {}
    }
    if (!devMode) {
      removeDevStandby(currentPaths.devStandbyFile, process.pid);
    }
    const preserveDom = devMode
      ? Boolean(
          isDevLeaseActive(currentPaths.devLeaseFile, { verifyCommand: false }) ||
            isRunningProductionDaemon(currentPaths.pidFile, process.pid).running
        )
      : standbyMode || restartingForUpdate;
    log(
      preserveDom
        ? 'Stopping daemon and preserving UI for handoff...'
        : 'Stopping daemon and cleaning up injected UI...'
    );
    await bridge.stop({ preserveDom });
    if (!devMode) {
      removeDaemonPid(currentPaths.pidFile, process.pid);
    }
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

export function startDaemonFromArgv(argv = process.argv.slice(2)): void {
  const once = argv.includes('--once');
  const cleanupOnly = argv.includes('--cleanup-only');
  const devMode = argv.includes('--dev');
  startDaemon({ once, cleanupOnly, devMode });
}
