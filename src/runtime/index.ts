import { normalizeConfig, type ThemeConfig } from '../shared/config.ts';
import type { I18nDict } from '../shared/i18n.ts';
import { extractLiveConfigSnapshot, type UpdateStatusSnapshot } from '../shared/rpc.ts';
import type { WallpaperMeta } from '../shared/wallpaper.ts';
import { mountAmbient } from './features/ambient.ts';
import { mountHomePanel } from './features/home.ts';
import { mountI18n } from './features/i18n.ts';
import { mountMenu } from './features/menu.ts';
import { mountUsageMonitor, type MonitorHandle } from './features/monitor.ts';
import { mountAppPerf, mountPerfAccelerators, type AppPerfHandle } from './features/perf.ts';
import { mountOverviewMenu } from './features/overview-menu.ts';
import { mountPet } from './features/pet.ts';
import { mountOverviewProgress } from './features/progress.ts';
import { mountSessionStats } from './features/session-stats.ts';
import { mountSettings } from './features/settings.ts';
import { mountPrivacyMask, mountSidebar, type SidebarHandle } from './features/sidebar.ts';
import { mountOverviewSubagents } from './features/subagents.ts';
import { mountTheme } from './features/theme.ts';
import { clearWallpaperBlobCache, mountWallpaper } from './features/wallpaper.ts';
import { resetOverlayBus } from './host/overlay-bus.ts';
import { mountRpc } from './host/rpc.ts';
import { resetSharedTelemetryStore } from './host/telemetry-store.ts';
import { mountToolbar, type ToolbarHandle } from './toolbar/index.ts';

export interface BootPayload {
  config: ThemeConfig;
  cssText: string;
  i18nOverrides?: I18nDict;
  updateStatus?: UpdateStatusSnapshot | null;
  wallpaperMedia?: WallpaperMeta | null;
  rpcAvailable?: boolean;
}

declare global {
  var __AGT_BOOT__: BootPayload | undefined;
  var __AGT_CLEANUP__: (() => void) | undefined;
  var __AGT_GEN__: number | undefined;
}

function main(): void {
  // Tear down previous instance BEFORE advancing generation so its dispose() cleans up its own DOM nodes.
  try {
    globalThis.__AGT_CLEANUP__?.();
  } catch {
    // Ignore cleanup failures from stale instances.
  }
  globalThis.__AGT_CLEANUP__ = undefined;

  const gen = (globalThis.__AGT_GEN__ ?? 0) + 1;
  globalThis.__AGT_GEN__ = gen;

  const boot = globalThis.__AGT_BOOT__;
  if (!boot) return;

  const config = normalizeConfig(boot.config);
  if (!config.enabled) {
    clearWallpaperBlobCache();
    resetSharedTelemetryStore();
    resetOverlayBus();
    return;
  }

  const cleanups: Array<() => void> = [];
  const runCleanups = () => {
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
    }
  };

  const safeMount = <T>(fn: () => T): T | null => {
    try {
      return fn();
    } catch {
      // Isolate individual feature failures so Settings and other modules stay functional.
      return null;
    }
  };

  // Register cleanup immediately so partial failures never orphan earlier modules.
  globalThis.__AGT_CLEANUP__ = runCleanups;
  const initialWallpaperMedia = boot.wallpaperMedia ?? null;
  const rpcDispose = safeMount(() =>
    mountRpc(
      boot.updateStatus ?? null,
      {
        config: config.wallpaper,
        media: initialWallpaperMedia,
      },
      boot.rpcAvailable,
      {
        reduceVisualEffects: config.perf.reduceVisualEffects,
        idleAutoGc: config.perf.idleAutoGc,
      },
      extractLiveConfigSnapshot(config)
    )
  );
  if (rpcDispose) cleanups.push(rpcDispose);
  resetSharedTelemetryStore();
  cleanups.push(resetSharedTelemetryStore);
  resetOverlayBus();
  cleanups.push(resetOverlayBus);

  const themeDispose = safeMount(() => mountTheme(config, boot.cssText || ''));
  if (themeDispose) cleanups.push(themeDispose);

  const wallpaperHandle = safeMount(() =>
    mountWallpaper(config, {
      generation: gen,
      initialMedia: initialWallpaperMedia,
    })
  );
  if (wallpaperHandle) cleanups.push(wallpaperHandle.dispose);

  const petHandle = safeMount(() => mountPet(config, { generation: gen }));
  if (petHandle) cleanups.push(petHandle.dispose);

  const ambientHandle = safeMount(() =>
    mountAmbient(config, { generation: gen, pet: petHandle })
  );
  if (ambientHandle) cleanups.push(ambientHandle.dispose);

  if (config.i18n.enabled) {
    const i18nDispose = safeMount(() => mountI18n({ overrides: boot.i18nOverrides }));
    if (i18nDispose) cleanups.push(i18nDispose);
  }

  const settingsDispose = safeMount(() =>
    mountSettings(config, {
      generation: gen,
      wallpaper: wallpaperHandle,
      ambient: ambientHandle,
      pet: petHandle,
    })
  );
  if (settingsDispose) cleanups.push(settingsDispose);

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
    mountPerfAccelerators({
      reduceVisualEffects: config.perf.reduceVisualEffects,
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
    })
  );
  if (overviewProgressHandle) cleanups.push(overviewProgressHandle.dispose);

  const subagentsDispose = safeMount(() => mountOverviewSubagents(config, { generation: gen }));
  if (subagentsDispose) cleanups.push(subagentsDispose);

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
  if (config.home.enabled) {
    const homeDispose = safeMount(() => mountHomePanel(config, { generation: gen }));
    if (homeDispose) cleanups.push(homeDispose);
  }
  let monitorHandle: MonitorHandle | null = null;
  let perfHandle: AppPerfHandle | null = null;
  if (config.monitor.enabled) {
    monitorHandle = safeMount(() =>
      mountUsageMonitor(config, {
        generation: gen,
        onBeforeOpen: () => perfHandle?.close(),
      })
    );
    if (monitorHandle) cleanups.push(monitorHandle.dispose);
  }
  if (config.perf.enabled) {
    perfHandle = safeMount(() =>
      mountAppPerf(config, {
        generation: gen,
        onBeforeOpen: () => monitorHandle?.close(),
      })
    );
    if (perfHandle) cleanups.push(perfHandle.dispose);
  }
}

main();
