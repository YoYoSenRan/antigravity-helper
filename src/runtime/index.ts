import { normalizeConfig, type ThemeConfig } from '../shared/config.ts';
import type { I18nDict } from '../shared/i18n.ts';
import { mountI18n } from './i18n.ts';
import { mountTheme } from './theme.ts';
import { mountToolbar } from './toolbar/index.ts';

export interface BootPayload {
  config: ThemeConfig;
  cssText: string;
  i18nOverrides?: I18nDict;
}

declare global {
  var __AGT_BOOT__: BootPayload | undefined;
  var __AGT_CLEANUP__: (() => void) | undefined;
  var __AGT_GEN__: number | undefined;
}

function main(): void {
  const gen = (globalThis.__AGT_GEN__ ?? 0) + 1;
  globalThis.__AGT_GEN__ = gen;

  // Always tear down previous instance cleanly so hot-reinjection stays idempotent.
  try {
    globalThis.__AGT_CLEANUP__?.();
  } catch {
    // Ignore cleanup failures from stale instances.
  }
  globalThis.__AGT_CLEANUP__ = undefined;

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

  if (config.theme.enabled) {
    cleanups.push(mountTheme(config, boot.cssText || ''));
  }
  if (config.i18n.enabled) {
    cleanups.push(mountI18n({ overrides: boot.i18nOverrides }));
  }
  if (
    config.toolbar.enabled &&
    (config.toolbar.context || config.toolbar.quota || config.toolbar.actions)
  ) {
    cleanups.push(mountToolbar(config, gen));
  }
}

main();
