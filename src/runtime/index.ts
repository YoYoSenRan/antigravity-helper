import { normalizeConfig, type ThemeConfig } from '../shared/config.ts';
import type { I18nDict } from '../shared/i18n.ts';
import type { UpdateStatusSnapshot } from '../shared/rpc.ts';
import type { WallpaperMeta } from '../shared/wallpaper.ts';
import { mountHomePanel } from './features/home.ts';
import { mountI18n } from './features/i18n.ts';
import { mountMenu } from './features/menu.ts';
import { mountUsageMonitor } from './features/monitor.ts';
import { mountOverviewMenu } from './features/overview-menu.ts';
import { mountPet } from './features/pet.ts';
import { mountOverviewProgress } from './features/progress.ts';
import { mountSessionStats } from './features/session-stats.ts';
import { mountSettings } from './features/settings.ts';
import { mountSidebar, type SidebarHandle } from './features/sidebar.ts';
import { mountOverviewSubagents } from './features/subagents.ts';
import { mountTheme } from './features/theme.ts';
import { mountWallpaper } from './features/wallpaper.ts';
import { mountRpc } from './host/rpc.ts';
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
  if (!config.enabled) return;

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

  // Register cleanup immediately so partial failures never orphan earlier modules.
  globalThis.__AGT_CLEANUP__ = runCleanups;
  const initialWallpaperMedia = boot.wallpaperMedia ?? null;
  cleanups.push(
    mountRpc(
      boot.updateStatus ?? null,
      {
        config: config.wallpaper,
        media: initialWallpaperMedia,
      },
      boot.rpcAvailable
    )
  );

  cleanups.push(mountTheme(config, boot.cssText || ''));
  const wallpaperHandle = mountWallpaper(config, {
    generation: gen,
    initialMedia: initialWallpaperMedia,
  });
  cleanups.push(wallpaperHandle.dispose);
  const petHandle = mountPet(config, { generation: gen });
  cleanups.push(petHandle.dispose);
  if (config.i18n.enabled) {
    cleanups.push(mountI18n({ overrides: boot.i18nOverrides }));
  }
  cleanups.push(mountSettings(config, { generation: gen, wallpaper: wallpaperHandle, pet: petHandle }));
  let toolbarHandle: ToolbarHandle | null = null;
  if (
    config.toolbar.enabled &&
    (config.toolbar.context || config.toolbar.quota || config.toolbar.actions)
  ) {
    toolbarHandle = mountToolbar(config, gen);
    cleanups.push(toolbarHandle.dispose);
  }
  if (config.menu.enabled) {
    cleanups.push(
      mountMenu(config, {
        generation: gen,
        onBeforeOpen: () => toolbarHandle?.closeCard(),
      })
    );
  }
  let sidebarHandle: SidebarHandle | null = null;
  if (config.sidebar.enabled) {
    sidebarHandle = mountSidebar(config, { generation: gen });
    cleanups.push(sidebarHandle.dispose);
  }
  const sessionStatsHandle = mountSessionStats(config, {
    generation: gen,
    getSidebarTiming: sidebarHandle?.getTiming,
  });
  cleanups.push(sessionStatsHandle.dispose);

  const overviewProgressHandle = mountOverviewProgress(config, {
    generation: gen,
    i18nOverrides: boot.i18nOverrides,
  });
  cleanups.push(overviewProgressHandle.dispose);

  cleanups.push(mountOverviewSubagents(config, { generation: gen }));

  cleanups.push(
    mountOverviewMenu(config, {
      generation: gen,
      getSectionEnabled: (key) =>
        key === 'progress'
          ? overviewProgressHandle.isEnabled()
          : sessionStatsHandle.isOverviewEnabled(),
      onToggleSection: (key, enabled) => {
        if (key === 'progress') {
          overviewProgressHandle.setEnabled(enabled);
        } else {
          sessionStatsHandle.setOverviewEnabled(enabled);
        }
      },
    })
  );
  if (config.home.enabled) {
    cleanups.push(mountHomePanel(config, { generation: gen }));
  }
  if (config.monitor.enabled) {
    const monitorHandle = mountUsageMonitor(config, { generation: gen });
    cleanups.push(monitorHandle.dispose);
  }
}

main();
