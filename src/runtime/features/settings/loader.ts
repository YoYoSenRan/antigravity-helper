import { subscribeBodyChildList } from '../../host/dom-bus.ts';
import { callDaemon, isDaemonRpcAvailable } from '../../host/rpc.ts';

const SETTINGS_SIDEBAR_SELECTOR = '[data-testid="settings-sidebar"]';
const LOAD_RETRY_BACKOFF_MS = 1_500;
const LOAD_RPC_TIMEOUT_MS = 6_000;
const MAX_LOAD_RETRIES = 5;

export interface MountSettingsLoaderOptions {
  generation?: number;
  retryBackoffMs?: number;
  hasSettingsSlice: () => boolean;
  isSettingsMounted: () => boolean;
  mountSettingsSlice: () => boolean;
}

/**
 * Tiny core watcher that keeps the heavy Settings UI out of the initial page payload until
 * the user actually opens Antigravity's Settings modal, then pulls the `settings` slice on demand.
 */
export function mountSettingsLoader(opts: MountSettingsLoaderOptions): () => void {
  const retryBackoffMs = opts.retryBackoffMs ?? LOAD_RETRY_BACKOFF_MS;
  let disposed = false;
  let inFlight = false;
  let retryAfterMs = 0;
  let retries = 0;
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

  const scheduleCheck = (delayMs = 16): void => {
    if (isStale() || checkTimer !== null || opts.isSettingsMounted()) return;
    checkTimer = setTimeout(() => {
      checkTimer = null;
      ensureSettingsLoaded();
    }, delayMs);
  };

  const onLoadFailed = (): void => {
    if (isStale()) return;
    retries += 1;
    retryAfterMs = Date.now() + retryBackoffMs;
    if (retries < MAX_LOAD_RETRIES && hasSettingsSidebar()) {
      scheduleCheck(retryBackoffMs);
    }
  };

  const ensureSettingsLoaded = (): void => {
    if (isStale()) return;
    if (opts.isSettingsMounted()) {
      detachWatcher();
      return;
    }
    if (!hasSettingsSidebar()) {
      retries = 0;
      return;
    }

    if (opts.hasSettingsSlice()) {
      if (opts.mountSettingsSlice() || opts.isSettingsMounted()) {
        detachWatcher();
      }
      return;
    }

    if (inFlight || !isDaemonRpcAvailable()) return;
    const waitMs = retryAfterMs - Date.now();
    if (waitMs > 0) {
      if (retries < MAX_LOAD_RETRIES) scheduleCheck(waitMs);
      return;
    }
    inFlight = true;
    void callDaemon('runtime.loadSlice', { name: 'settings' }, LOAD_RPC_TIMEOUT_MS)
      .then((res) => {
        inFlight = false;
        if (isStale()) return;
        if (res?.ok && (opts.isSettingsMounted() || opts.mountSettingsSlice())) {
          detachWatcher();
        } else {
          onLoadFailed();
        }
      })
      .catch(() => {
        inFlight = false;
        onLoadFailed();
      });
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
              if (!inFlight && checkTimer === null && Date.now() >= retryAfterMs) {
                retries = 0;
              }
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
