import { normalizeConfig, type ThemeConfig } from '../shared/config.ts';
import { mountQuota } from './quota.ts';
import { mountTheme } from './theme.ts';

export interface BootPayload {
  config: ThemeConfig;
  cssText: string;
}

declare global {
  var __AGT_BOOT__: BootPayload | undefined;
  var __AGT_CLEANUP__: (() => void) | undefined;
}

function main(): void {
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
  if (config.theme.enabled) {
    cleanups.push(mountTheme(config, boot.cssText || ''));
  }
  if (config.quota.enabled) {
    cleanups.push(mountQuota(config));
  }

  globalThis.__AGT_CLEANUP__ = () => {
    for (let i = cleanups.length - 1; i >= 0; i--) {
      try {
        cleanups[i]();
      } catch {
        // Ensure all remaining cleanups run.
      }
    }
    globalThis.__AGT_CLEANUP__ = undefined;
  };
}

main();
