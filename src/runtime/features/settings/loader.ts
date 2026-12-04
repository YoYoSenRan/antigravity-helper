import { subscribeBodyChildList } from '../../host/dom-bus.ts';
import { callDaemon, isDaemonRpcAvailable } from '../../host/rpc.ts';

const SETTINGS_SIDEBAR_SELECTOR = '[data-testid="settings-sidebar"]';
const LOAD_RETRY_BACKOFF_MS = 1_500;
const LOAD_RPC_TIMEOUT_MS = 6_000;

export interface MountSettingsLoaderOptions {
  generation?: number;
  hasSettingsSlice: () => boolean;
  isSettingsMounted: () => boolean;
  mountSettingsSlice: () => boolean;
}

/**
 * Tiny core watcher that keeps the heavy Settings UI out of the initial page payload until
 * the user actually opens Antigravity's Settings modal, then pulls the `settings` slice on demand.
 */
export function mountSettingsLoader(opts: MountSettingsLoaderOptions): () => void {
  let disposed = false;
  let inFlight = false;
  let retryAfterMs = 0;
  let checkTimer: ReturnType<typeof setTimeout> | null = null;
  let unsubBodyDom: (() => void) | null = null;

  const isStale = (): boolean =>
    disposed || (opts.generation !== undefined && globalThis.__AGT_GEN__ !== opts.generation);

  const detachWatcher = (): void => {
    if (checkTimer !== null) {
      clearTimeout(checkTimer);
      checkTimer = null;
    }
    if (unsubBodyDom) {
      unsubBodyDom();
      unsubBodyDom = null;
    }
  };

  const hasSettingsSidebar = (): boolean => {
    try {
      return Boolean(document.querySelector(SETTINGS_SIDEBAR_SELECTOR));
    } catch {
      return false;
    }
  };

  const ensureSettingsLoaded = (): void => {
    if (isStale()) return;
    if (opts.isSettingsMounted()) {
      detachWatcher();
      return;
    }
    if (!hasSettingsSidebar()) return;

    if (opts.hasSettingsSlice()) {
      if (opts.mountSettingsSlice() || opts.isSettingsMounted()) {
        detachWatcher();
      }
      return;
    }

    if (inFlight || Date.now() < retryAfterMs || !isDaemonRpcAvailable()) return;
    inFlight = true;
    void callDaemon('runtime.loadSlice', { name: 'settings' }, LOAD_RPC_TIMEOUT_MS)
      .then((res) => {
        if (isStale()) return;
        if (res?.ok && (opts.isSettingsMounted() || opts.mountSettingsSlice())) {
          detachWatcher();
        } else {
          retryAfterMs = Date.now() + LOAD_RETRY_BACKOFF_MS;
        }
      })
      .catch(() => {
        if (!isStale()) {
          retryAfterMs = Date.now() + LOAD_RETRY_BACKOFF_MS;
        }
      })
      .finally(() => {
        inFlight = false;
      });
  };

  const scheduleCheck = (): void => {
    if (isStale() || checkTimer !== null || opts.isSettingsMounted()) return;
    checkTimer = setTimeout(() => {
      checkTimer = null;
      ensureSettingsLoaded();
    }, 16);
  };

  if (opts.isSettingsMounted()) {
    return () => {
      disposed = true;
    };
  }

  if (typeof document !== 'undefined' && document.body) {
    ensureSettingsLoaded();
    if (!opts.isSettingsMounted()) {
      unsubBodyDom = subscribeBodyChildList((mutations) => {
        if (isStale()) return;
        if (opts.isSettingsMounted()) {
          detachWatcher();
          return;
        }
        for (let i = 0; i < mutations.length; i += 1) {
          const added = mutations[i].addedNodes;
          for (let j = 0; j < added.length; j += 1) {
            if (added[j].nodeType === 1) {
              scheduleCheck();
              return;
            }
          }
        }
      });
    }
  }

  return () => {
    disposed = true;
    detachWatcher();
  };
}
