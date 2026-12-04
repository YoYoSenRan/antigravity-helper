import type {
  MonitorOverviewRequest,
  MonitorOverviewResponse,
  MonitorRequestsQuery,
  MonitorRequestsResponse,
} from '../shared/monitor.ts';
import { createUsageStore, type UsageStore } from './usage-store.ts';

export interface MonitorDataReaderOptions {
  idleEvictMs?: number;
  store?: UsageStore;
  legacyJsonFiles?: readonly string[];
}

export interface MonitorDataReader {
  queryRequests(
    query: (MonitorRequestsQuery & { force?: boolean }) | undefined,
    conversationsDir: string,
    cacheFile?: string,
    nowMs?: number
  ): Promise<MonitorRequestsResponse>;
  getOverview(
    req: (MonitorOverviewRequest & { force?: boolean }) | undefined,
    conversationsDir: string,
    cacheFile?: string,
    nowMs?: number
  ): Promise<MonitorOverviewResponse>;
  clear(): void;
}

/**
 * Creates a SQLite-backed monitor data reader backed by the shared incremental usage store.
 * Preserves full API compatibility while pushing filtering, aggregation, and pagination into SQL.
 */
export function createMonitorDataReader(options?: MonitorDataReaderOptions): MonitorDataReader {
  const ownsStore = !options?.store;
  const store =
    options?.store ??
    createUsageStore({
      idleEvictMs: options?.idleEvictMs,
      legacyJsonFiles: options?.legacyJsonFiles,
    });

  return {
    queryRequests(query, conversationsDir, cacheFile, nowMs) {
      return store.queryMonitorRequests(query, conversationsDir, cacheFile, nowMs);
    },
    getOverview(req, conversationsDir, cacheFile, nowMs) {
      return store.getMonitorOverview(req, conversationsDir, cacheFile, nowMs);
    },
    clear() {
      if (ownsStore) {
        store.clear();
      }
    },
  };
}
