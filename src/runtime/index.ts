import * as sharedAmbient from '../shared/features/ambient.ts';
import * as sharedConfig from '../shared/core/config.ts';
import type { ThemeConfig } from '../shared/core/config.ts';
import * as sharedContext from '../shared/features/context.ts';
import * as sharedCurrency from '../shared/features/currency.ts';
import * as sharedDigitRoll from '../shared/ui/digit-roll.ts';
import {
  detectRendererPlatform,
  getKnownEditorLabel,
  isKnownEditorId,
  normalizeCustomEditorCommand,
  normalizeMenuEditorPreference,
  tokenizeCommandLine,
} from '../shared/features/file-menu.ts';
import type { I18nDict, TextTranslator } from '../shared/features/i18n.ts';
import * as sharedMeta from '../shared/core/meta.ts';
import { extractTurnProgressSnapshot } from '../shared/features/progress.ts';
import {
  extractLiveConfigSnapshot,
  formatUpdateBytes,
  formatUpdateErrorMessage,
  hasPendingUpdate,
  type UpdateStatusSnapshot,
} from '../shared/core/rpc.ts';
import {
  getActiveRuntimeSlices,
  ON_DEMAND_RUNTIME_SLICE_NAMES,
  RUNTIME_SLICE_NAMES,
  type RuntimeSliceName,
} from '../shared/core/slices.ts';
import * as sharedSidebar from '../shared/features/sidebar.ts';
import {
  DEFAULT_WALLPAPER_CONFIG,
  formatWallpaperBytes,
  getMaxWallpaperBytesForExt,
  isDefaultWallpaperVisualParams,
  normalizeWallpaperConfig,
  resolveAllowedWallpaperExt,
  WALLPAPER_ACCEPT_ATTR,
  WALLPAPER_FITS,
  WALLPAPER_LIMITS,
  WALLPAPER_MIME_BY_EXT,
  WALLPAPER_SCOPES,
  type WallpaperMeta,
} from '../shared/features/wallpaper.ts';
import * as featureComposerRim from './features/composer-rim.ts';
import { mountMenu } from './features/menu/index.ts';
import { mountOverviewCollapseLock } from './features/overview/collapse-lock.ts';
import { mountOverviewMenu } from './features/overview/menu.ts';
import { mountOverviewProgress } from './features/overview/progress.ts';
import { mountSessionStats } from './features/overview/stats.ts';
import { mountSettingsLoader } from './features/settings/loader.ts';
import { mountPrivacyMask, mountSidebar, type SidebarHandle } from './features/sidebar/index.ts';
import { mountOverviewSubagents } from './features/overview/subagents.ts';
import { mountTheme } from './features/theme/index.ts';
import * as hostAdapter from './host/adapter.ts';
import * as hostDomBus from './host/dom-bus.ts';
import * as hostExecutor from './host/executor.ts';
import * as hostOverlayBus from './host/overlay-bus.ts';
import * as hostPerfAccelerators from './host/perf-accelerators.ts';
import * as hostRpc from './host/rpc.ts';
import { resetSharedTelemetryStore } from './host/telemetry-store.ts';
import * as hostWallpaperCache from './host/wallpaper-cache.ts';
import type {
  RuntimeShellApi,
  RuntimeSliceFactory,
  RuntimeSliceHandleMap,
  RuntimeSliceMountContext,
} from './registry.ts';
import { mountToolbar, type ToolbarHandle } from './features/toolbar/index.ts';

export interface BootPayload {
  config: ThemeConfig;
  cssText: string;
  i18nOverrides?: I18nDict;
  updateStatus?: UpdateStatusSnapshot | null;
  wallpaperMedia?: WallpaperMeta | null;
  rpcAvailable?: boolean;
}

const bridgedFileMenu = {
  detectRendererPlatform,
  getKnownEditorLabel,
  isKnownEditorId,
  normalizeCustomEditorCommand,
  normalizeMenuEditorPreference,
  tokenizeCommandLine,
};

const bridgedProgress = {
  extractTurnProgressSnapshot,
};

const bridgedRpc = {
  extractLiveConfigSnapshot,
  formatUpdateBytes,
  formatUpdateErrorMessage,
  hasPendingUpdate,
};

const bridgedWallpaper = {
  DEFAULT_WALLPAPER_CONFIG,
  formatWallpaperBytes,
  getMaxWallpaperBytesForExt,
  isDefaultWallpaperVisualParams,
  normalizeWallpaperConfig,
  resolveAllowedWallpaperExt,
  WALLPAPER_ACCEPT_ATTR,
  WALLPAPER_FITS,
  WALLPAPER_LIMITS,
  WALLPAPER_MIME_BY_EXT,
  WALLPAPER_SCOPES,
};

declare global {
  var __AGT_BOOT__: BootPayload | undefined;
  var __AGT_CLEANUP__: (() => void) | undefined;
  var __AGT_GEN__: number | undefined;
  var __AGT_HOST_MODS__:
    | {
        adapter: typeof hostAdapter;
        domBus: typeof hostDomBus;
        executor: typeof hostExecutor;
        overlayBus: typeof hostOverlayBus;
        perfAccelerators: typeof hostPerfAccelerators;
        rpc: typeof hostRpc;
        wallpaperCache: typeof hostWallpaperCache;
        composerRim: typeof featureComposerRim;
        sharedAmbient: typeof sharedAmbient;
        sharedConfig: typeof sharedConfig;
        sharedContext: typeof sharedContext;
        sharedCurrency: typeof sharedCurrency;
        sharedDigitRoll: typeof sharedDigitRoll;
        sharedFileMenu: typeof bridgedFileMenu;
        sharedMeta: typeof sharedMeta;
        sharedProgress: typeof bridgedProgress;
        sharedRpc: typeof bridgedRpc;
        sharedSidebar: typeof sharedSidebar;
        sharedWallpaper: typeof bridgedWallpaper;
      }
    | undefined;
}

const SLICE_UNMOUNT_ORDER: readonly RuntimeSliceName[] = [
  'settings',
  'perf',
  'monitor',
  'home',
  'input-assist',
  'ambient',
  'pet',
  'wallpaper',
  'i18n',
];

function isSubframeWindow(): boolean {
  try {
    return typeof window !== 'undefined' && window.top != null && window.self !== window.top;
  } catch {
    return true;
  }
}

function createRuntimeShell(): void {
  if (isSubframeWindow()) return;

  // Tear down previous instance BEFORE advancing generation so its dispose() cleans up its own DOM nodes.
  try {
    globalThis.__AGT_CLEANUP__?.();
  } catch {
    // Ignore cleanup failures from stale instances.
  }
  globalThis.__AGT_CLEANUP__ = undefined;
  globalThis.__AGT_SHELL__ = undefined;
  globalThis.__AGT_HOST_MODS__ = undefined;

  const gen = (globalThis.__AGT_GEN__ ?? 0) + 1;
  globalThis.__AGT_GEN__ = gen;

  const boot = globalThis.__AGT_BOOT__;
  if (!boot) return;

  let activeConfig = sharedConfig.normalizeConfig(boot.config);
  if (!activeConfig.enabled) {
    hostWallpaperCache.clearWallpaperBlobCache();
    resetSharedTelemetryStore();
    hostOverlayBus.resetOverlayBus();
    return;
  }

  globalThis.__AGT_HOST_MODS__ = {
    adapter: hostAdapter,
    domBus: hostDomBus,
    executor: hostExecutor,
    overlayBus: hostOverlayBus,
    perfAccelerators: hostPerfAccelerators,
    rpc: hostRpc,
    wallpaperCache: hostWallpaperCache,
    composerRim: featureComposerRim,
    sharedAmbient,
    sharedConfig,
    sharedContext,
    sharedCurrency,
    sharedDigitRoll,
    sharedFileMenu: bridgedFileMenu,
    sharedMeta,
    sharedProgress: bridgedProgress,
    sharedRpc: bridgedRpc,
    sharedSidebar,
    sharedWallpaper: bridgedWallpaper,
  };

  let activeWallpaperMedia: WallpaperMeta | null = boot.wallpaperMedia ?? null;
  let activeI18nTranslator: TextTranslator | null = null;
  let booted = false;
  let disposed = false;

  const cleanups: Array<() => void> = [];
  let composerRimHandle: featureComposerRim.ComposerRimHandle | null = null;
  const factories = new Map<RuntimeSliceName, RuntimeSliceFactory<RuntimeSliceName>>();
  const handles: Partial<RuntimeSliceHandleMap> = {};
  const sliceChangeListeners = new Set<(name: RuntimeSliceName, mounted: boolean) => void>();

  const safeMount = <T>(fn: () => T): T | null => {
    try {
      return fn();
    } catch {
      // Isolate individual feature failures so Settings and other modules stay functional.
      return null;
    }
  };

  const notifySliceChange = (name: RuntimeSliceName, mounted: boolean) => {
    for (const listener of Array.from(sliceChangeListeners)) {
      try {
        listener(name, mounted);
      } catch {
        // Isolate subscriber errors.
      }
    }
  };

  const getSliceHandle = <K extends RuntimeSliceName>(name: K): RuntimeSliceHandleMap[K] | null =>
    (handles[name] as RuntimeSliceHandleMap[K] | undefined) ?? null;

  const makeSliceContext = (): RuntimeSliceMountContext => ({
    config: activeConfig,
    generation: gen,
    i18nOverrides: boot.i18nOverrides,
    initialWallpaperMedia: activeWallpaperMedia,
    getHandle: getSliceHandle,
    onSliceChange: (listener) => {
      sliceChangeListeners.add(listener);
      return () => {
        sliceChangeListeners.delete(listener);
      };
    },
    setI18nTranslator: (translator) => {
      activeI18nTranslator = translator;
    },
  });

  const unmountSlice = (name: RuntimeSliceName): void => {
    const existing = handles[name];
    if (!existing) return;
    delete handles[name];
    if (name === 'i18n') {
      activeI18nTranslator = null;
    }
    try {
      existing.dispose();
    } catch {
      // Isolate individual slice teardown errors.
    }
    notifySliceChange(name, false);
  };

  const mountSlice = (
    name: RuntimeSliceName,
    nextConfig?: ThemeConfig,
    wallpaperMedia?: WallpaperMeta | null
  ): boolean => {
    if (disposed) return false;
    if (nextConfig) {
      activeConfig = sharedConfig.normalizeConfig(nextConfig);
    }
    if (wallpaperMedia !== undefined) {
      activeWallpaperMedia = wallpaperMedia;
    }
    if (handles[name]) return true;
    const factory = factories.get(name);
    if (!factory) return false;
    const mounted = safeMount(() => factory(makeSliceContext()));
    if (!mounted) return false;
    (handles as Record<RuntimeSliceName, unknown>)[name] = mounted;
    notifySliceChange(name, true);
    return true;
  };

  const syncSlices = (nextConfig: ThemeConfig, wallpaperMedia?: WallpaperMeta | null): void => {
    if (disposed) return;
    activeConfig = sharedConfig.normalizeConfig(nextConfig);
    if (wallpaperMedia !== undefined) {
      activeWallpaperMedia = wallpaperMedia;
    }
    composerRimHandle?.setConfig(activeConfig);
    const desired = new Set<RuntimeSliceName>(getActiveRuntimeSlices(activeConfig));
    for (const name of SLICE_UNMOUNT_ORDER) {
      if (!ON_DEMAND_RUNTIME_SLICE_NAMES.has(name) && !desired.has(name) && handles[name]) {
        unmountSlice(name);
      }
    }
    for (const name of RUNTIME_SLICE_NAMES) {
      if (desired.has(name) && !handles[name] && factories.has(name)) {
        mountSlice(name);
      }
    }
  };

  const runCleanups = () => {
    if (disposed) return;
    disposed = true;
    for (const name of SLICE_UNMOUNT_ORDER) {
      unmountSlice(name);
    }
    sliceChangeListeners.clear();
    factories.clear();
    activeI18nTranslator = null;
    for (let i = cleanups.length - 1; i >= 0; i--) {
      try {
        cleanups[i]();
      } catch {
        // Ensure all remaining cleanups run.
      }
    }
    cleanups.length = 0;
    if (globalThis.__AGT_GEN__ === gen) {
      globalThis.__AGT_CLEANUP__ = undefined;
      globalThis.__AGT_SHELL__ = undefined;
      globalThis.__AGT_HOST_MODS__ = undefined;
    }
  };

  const bootShell = () => {
    if (booted || disposed) return;
    booted = true;

    // Register cleanup immediately so partial failures never orphan earlier modules.
    globalThis.__AGT_CLEANUP__ = runCleanups;
    const config = activeConfig;
    const rpcDispose = safeMount(() =>
      hostRpc.mountRpc(
        boot.updateStatus ?? null,
        {
          config: config.wallpaper,
          media: activeWallpaperMedia,
        },
        boot.rpcAvailable,
        {
          idleAutoGc: config.perf.idleAutoGc,
        },
        extractLiveConfigSnapshot(config)
      )
    );
    if (rpcDispose) cleanups.push(rpcDispose);
    resetSharedTelemetryStore();
    cleanups.push(resetSharedTelemetryStore);
    hostOverlayBus.resetOverlayBus();
    cleanups.push(hostOverlayBus.resetOverlayBus);

    const themeDispose = safeMount(() => mountTheme(boot.cssText || ''));
    if (themeDispose) cleanups.push(themeDispose);

    composerRimHandle = safeMount(() =>
      featureComposerRim.mountComposerRim(config, { generation: gen })
    );
    if (composerRimHandle) cleanups.push(composerRimHandle.dispose);

    if (config.wallpaper.enabled) mountSlice('wallpaper');
    if (config.pet.enabled) mountSlice('pet');
    if (config.ambient.enabled) mountSlice('ambient');
    if (config.i18n.enabled) mountSlice('i18n');

    const settingsLoaderDispose = safeMount(() =>
      mountSettingsLoader({
        generation: gen,
        hasSettingsSlice: () => factories.has('settings'),
        isSettingsMounted: () => Boolean(handles.settings),
        mountSettingsSlice: () => mountSlice('settings'),
      })
    );
    if (settingsLoaderDispose) cleanups.push(settingsLoaderDispose);

    let toolbarHandle: ToolbarHandle | null = null;
    if (
      config.toolbar.enabled &&
      (config.toolbar.context || config.toolbar.quota || config.toolbar.actions)
    ) {
      toolbarHandle = safeMount(() => mountToolbar(config, gen));
      if (toolbarHandle) cleanups.push(toolbarHandle.dispose);
    }
    if (config.menu.enabled) {
      const menuDispose = safeMount(() =>
        mountMenu(config, {
          generation: gen,
          onBeforeOpen: () => toolbarHandle?.closeCard(),
        })
      );
      if (menuDispose) cleanups.push(menuDispose);
    }
    const maskDispose = safeMount(() =>
      mountPrivacyMask({
        maskProjectNames: config.sidebar.maskProjectNames,
        maskConversationTitles: config.sidebar.maskConversationTitles,
      })
    );
    if (maskDispose) cleanups.push(maskDispose);
    const perfAcceleratorsDispose = safeMount(() =>
      hostPerfAccelerators.mountPerfAccelerators({
        idleAutoGc: config.perf.idleAutoGc,
      })
    );
    if (perfAcceleratorsDispose) cleanups.push(perfAcceleratorsDispose);

    let sidebarHandle: SidebarHandle | null = null;
    if (config.sidebar.enabled) {
      sidebarHandle = safeMount(() => mountSidebar(config, { generation: gen }));
      if (sidebarHandle) cleanups.push(sidebarHandle.dispose);
    }
    const sessionStatsHandle = safeMount(() =>
      mountSessionStats(config, {
        generation: gen,
        getSidebarTiming: sidebarHandle?.getTiming,
      })
    );
    if (sessionStatsHandle) cleanups.push(sessionStatsHandle.dispose);

    const overviewProgressHandle = safeMount(() =>
      mountOverviewProgress(config, {
        generation: gen,
        i18nOverrides: boot.i18nOverrides,
        getTranslator: () => activeI18nTranslator,
      })
    );
    if (overviewProgressHandle) cleanups.push(overviewProgressHandle.dispose);

    const subagentsDispose = safeMount(() => mountOverviewSubagents(config, { generation: gen }));
    if (subagentsDispose) cleanups.push(subagentsDispose);

    const overviewCollapseLockDispose = safeMount(() =>
      mountOverviewCollapseLock({ generation: gen })
    );
    if (overviewCollapseLockDispose) cleanups.push(overviewCollapseLockDispose);

    if (overviewProgressHandle || sessionStatsHandle) {
      const overviewMenuDispose = safeMount(() =>
        mountOverviewMenu(config, {
          generation: gen,
          getSectionEnabled: (key) =>
            key === 'progress'
              ? (overviewProgressHandle?.isEnabled() ?? false)
              : (sessionStatsHandle?.isOverviewEnabled() ?? false),
          onToggleSection: (key, enabled) => {
            if (key === 'progress') {
              overviewProgressHandle?.setEnabled(enabled);
            } else {
              sessionStatsHandle?.setOverviewEnabled(enabled);
            }
          },
        })
      );
      if (overviewMenuDispose) cleanups.push(overviewMenuDispose);
    }

    if (config.inputAssist.enabled) mountSlice('input-assist');
    if (config.home.enabled) mountSlice('home');
    if (config.monitor.enabled) mountSlice('monitor');
    if (config.perf.enabled) mountSlice('perf');
  };

  const shell: RuntimeShellApi = {
    generation: gen,
    registerSlice(name, factory) {
      if (disposed) return;
      factories.set(name, factory as RuntimeSliceFactory<RuntimeSliceName>);
    },
    hasSlice(name) {
      return factories.has(name);
    },
    isSliceMounted(name) {
      return Boolean(handles[name]);
    },
    getSliceHandle,
    getI18nTranslator() {
      return activeI18nTranslator;
    },
    mountSlice,
    unmountSlice,
    syncSlices,
    onSliceChange(listener) {
      sliceChangeListeners.add(listener);
      return () => {
        sliceChangeListeners.delete(listener);
      };
    },
    boot: bootShell,
  };

  globalThis.__AGT_SHELL__ = shell;
  globalThis.__AGT_CLEANUP__ = runCleanups;
}

createRuntimeShell();
