import type { HomeAnalyticsRequest, HomeAnalyticsResponse } from '../../shared/features/home.ts';
import type {
  MonitorOverviewRequest,
  MonitorOverviewResponse,
  MonitorRequestsQuery,
  MonitorRequestsResponse,
} from '../../shared/features/monitor.ts';
import type { QuotaUsageQueryWindow, QuotaUsageSnapshot } from '../../shared/features/quota.ts';
import { createUsageDbEngine, type UsageDbEngineOptions } from './db.ts';
import { queryHomeAnalyticsSql } from './home.ts';
import { queryMonitorOverviewSql, queryMonitorRequestsSql } from './monitor.ts';
import { queryQuotaUsageSql } from './quota.ts';

export {
  LOCAL_USAGE_DB_PRAGMAS,
  resolveUsageCacheDbTarget,
  USAGE_STORE_SCHEMA_VERSION,
} from './schema.ts';

export type UsageStoreOptions = UsageDbEngineOptions;

export interface UsageStore {
  queryMonitorRequests(
    query: (MonitorRequestsQuery & { force?: boolean }) | undefined,
    conversationsDir: string,
    cacheFile?: string,
    nowMs?: number
  ): Promise<MonitorRequestsResponse>;
  getMonitorOverview(
    req: (MonitorOverviewRequest & { force?: boolean }) | undefined,
    conversationsDir: string,
    cacheFile?: string,
    nowMs?: number
  ): Promise<MonitorOverviewResponse>;
  getHomeAnalytics(
    req: HomeAnalyticsRequest | undefined,
    conversationsDir: string,
    cacheFile?: string,
    nowMs?: number
  ): Promise<HomeAnalyticsResponse>;
  queryQuotaUsage(
    windows: readonly QuotaUsageQueryWindow[],
    conversationsDir: string,
    cacheFile?: string,
    nowMs?: number
  ): Promise<{ ok: boolean; snapshot: QuotaUsageSnapshot | null; error?: string }>;
  clear(): void;
  close(): void;
}

/**
 * Shared local SQLite incremental usage store backing both Monitor and Home Analytics.
 * Replaces monolithic JSON disk caches with cursor-indexed SQLite tables and SQL pagination/aggregation.
 */
export function createUsageStore(options?: UsageStoreOptions): UsageStore {
  const engine = createUsageDbEngine(options);

  return {
    async queryMonitorRequests(
      query: (MonitorRequestsQuery & { force?: boolean }) | undefined,
      conversationsDir: string,
      cacheFile?: string,
      nowMs = Date.now()
    ): Promise<MonitorRequestsResponse> {
      const refresh = await engine.ensureRefreshed(conversationsDir, cacheFile, Boolean(query?.force));
      if (!refresh.ok || !refresh.db) {
        return { ok: false, snapshot: null, error: refresh.error };
      }
      const snapshot = queryMonitorRequestsSql(refresh.db, query, nowMs);
      try {
        refresh.db.exec('PRAGMA shrink_memory;');
      } catch {}
      return { ok: true, snapshot };
    },

    async getMonitorOverview(
      req: (MonitorOverviewRequest & { force?: boolean }) | undefined,
      conversationsDir: string,
      cacheFile?: string,
      nowMs = Date.now()
    ): Promise<MonitorOverviewResponse> {
      const refresh = await engine.ensureRefreshed(conversationsDir, cacheFile, Boolean(req?.force));
      if (!refresh.ok || !refresh.db) {
        return { ok: false, snapshot: null, error: refresh.error };
      }
      const snapshot = queryMonitorOverviewSql(refresh.db, req?.range, nowMs);
      try {
        refresh.db.exec('PRAGMA shrink_memory;');
      } catch {}
      return { ok: true, snapshot };
    },

    async getHomeAnalytics(
      req: HomeAnalyticsRequest | undefined,
      conversationsDir: string,
      cacheFile?: string,
      nowMs = Date.now()
    ): Promise<HomeAnalyticsResponse> {
      const refresh = await engine.ensureRefreshed(conversationsDir, cacheFile, false);
      if (!refresh.ok || !refresh.db) {
        return { ok: false, snapshot: null, error: refresh.error };
      }
      const snapshot = queryHomeAnalyticsSql(refresh.db, req, nowMs);
      try {
        refresh.db.exec('PRAGMA shrink_memory;');
      } catch {}
      return { ok: true, snapshot };
    },

    async queryQuotaUsage(
      windows: readonly QuotaUsageQueryWindow[],
      conversationsDir: string,
      cacheFile?: string,
      nowMs = Date.now()
    ): Promise<{ ok: boolean; snapshot: QuotaUsageSnapshot | null; error?: string }> {
      const refresh = await engine.ensureRefreshed(conversationsDir, cacheFile, false);
      if (!refresh.ok || !refresh.db) {
        return { ok: false, snapshot: null, error: refresh.error };
      }
      const snapshot = queryQuotaUsageSql(refresh.db, windows, nowMs);
      try {
        refresh.db.exec('PRAGMA shrink_memory;');
      } catch {}
      return { ok: true, snapshot };
    },

    clear() {
      engine.clear();
    },

    close() {
      engine.close();
    },
  };
}
