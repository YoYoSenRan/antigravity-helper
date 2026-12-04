import type { HomeAnalyticsRequest, HomeAnalyticsResponse } from '../shared/home.ts';
import { createUsageStore, type UsageStore } from './usage-store.ts';

export interface HomeAnalyticsReaderOptions {
  idleEvictMs?: number;
  store?: UsageStore;
  legacyJsonFiles?: readonly string[];
}

export interface HomeAnalyticsReader {
  getHome(
    req: HomeAnalyticsRequest | undefined,
    conversationsDir: string,
    cacheFile?: string,
    nowMs?: number
  ): Promise<HomeAnalyticsResponse>;
  clear(): void;
}

/**
 * Creates a SQLite-backed home analytics reader backed by the shared incremental usage store.
 * Preserves full API compatibility while pushing period, calendar, hourly, and model aggregations into SQL.
 */
export function createHomeAnalyticsReader(options?: HomeAnalyticsReaderOptions): HomeAnalyticsReader {
  const ownsStore = !options?.store;
  const store =
    options?.store ??
    createUsageStore({
      idleEvictMs: options?.idleEvictMs,
      legacyJsonFiles: options?.legacyJsonFiles,
    });

  return {
    getHome(req, conversationsDir, cacheFile, nowMs) {
      return store.getHomeAnalytics(req, conversationsDir, cacheFile, nowMs);
    },
    clear() {
      if (ownsStore) {
        store.clear();
      }
    },
  };
}
