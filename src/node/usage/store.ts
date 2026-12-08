import type { HomeAnalyticsRequest, HomeAnalyticsResponse } from '../../shared/features/home.ts';
import type {
  MonitorOverviewRequest,
  MonitorOverviewResponse,
  MonitorRequestsQuery,
  MonitorRequestsResponse,
} from '../../shared/features/monitor.ts';
import type { QuotaUsageQueryWindow, QuotaUsageSnapshot } from '../../shared/features/quota.ts';
import type { ModelSpeedBaselines } from '../../shared/features/telemetry.ts';
import { createUsageDbEngine, type UsageDbEngineOptions } from './db.ts';
import { queryHomeAnalyticsSql } from './home.ts';
import { queryMonitorOverviewSql, queryMonitorRequestsSql } from './monitor.ts';
import { queryQuotaUsageSql } from './quota.ts';
import { queryModelSpeedBaselinesSql } from './speed.ts';

export {
  LOCAL_USAGE_DB_PRAGMAS,
  resolveUsageCacheDbTarget,
  USAGE_STORE_SCHEMA_VERSION,
} from './schema.ts';

export type UsageStoreOptions = UsageDbEngineOptions;

export interface SpeedBaselineQueryOptions {
  /** Maximum ms to wait for cold sync when local usage-cache.db is empty (0 = wait until complete). */
  coldSyncBudgetMs?: number;
}

export interface SpeedBaselineQueryResult {
  ok: boolean;
  baselines: Record<string, ModelSpeedBaselines>;
  pendingSync?: boolean;
  error?: string;
}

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
  queryModelSpeedBaselines(
    models: readonly string[],
    excludeCascadeId: string,
    conversationsDir: string,
    cacheFile?: string,
    nowMs?: number,
    options?: SpeedBaselineQueryOptions
  ): Promise<SpeedBaselineQueryResult>;
  clear(): void;
  close(): void;
}

/**
 * Shared local SQLite incremental usage store backing both Monitor and Home Analytics.
 * Replaces monolithic JSON disk caches with cursor-indexed SQLite tables and SQL pagination/aggregation.
 */
export function createUsageStore(options?: UsageStoreOptions): UsageStore {
  const engine = createUsageDbEngine(options);
  let bgRefreshTimer: ReturnType<typeof setTimeout> | null = null;

  const cancelBgRefresh = () => {
    if (bgRefreshTimer) {
      clearTimeout(bgRefreshTimer);
      bgRefreshTimer = null;
    }
  };

  const scheduleBgRefresh = (conversationsDir: string, cacheFile?: string) => {
    if (bgRefreshTimer) return;
    bgRefreshTimer = setTimeout(() => {
      bgRefreshTimer = null;
      void engine.ensureRefreshed(conversationsDir, cacheFile, false).catch(() => {});
    }, 50);
    bgRefreshTimer.unref?.();
  };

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

    async queryModelSpeedBaselines(
      models: readonly string[],
      excludeCascadeId: string,
      conversationsDir: string,
      cacheFile?: string,
      nowMs = Date.now(),
      options?: SpeedBaselineQueryOptions
    ): Promise<SpeedBaselineQueryResult> {
      const fast = await engine.openForFastRead(conversationsDir, cacheFile);
      if (!fast.ok || !fast.db) {
        return { ok: false, baselines: {}, error: fast.error };
      }

      if (fast.hasData) {
        const baselines = queryModelSpeedBaselinesSql(fast.db, models, excludeCascadeId, nowMs);
        try {
          fast.db.exec('PRAGMA shrink_memory;');
        } catch {}
        if (fast.stale) {
          scheduleBgRefresh(conversationsDir, cacheFile);
        }
        return { ok: true, baselines };
      }

      const budgetMs = options?.coldSyncBudgetMs ?? 0;
      const refreshTask = engine.ensureRefreshed(conversationsDir, cacheFile, false);
      if (budgetMs > 0) {
        let timer: ReturnType<typeof setTimeout> | null = null;
        const raced = await Promise.race([
          refreshTask.then((res) => ({ kind: 'done' as const, res })),
          new Promise<{ kind: 'timeout' }>((resolve) => {
            timer = setTimeout(() => resolve({ kind: 'timeout' }), budgetMs);
            timer.unref?.();
          }),
        ]);
        if (timer) clearTimeout(timer);
        if (raced.kind === 'timeout') {
          void refreshTask.catch(() => {});
          return { ok: true, baselines: {}, pendingSync: true };
        }
        if (!raced.res.ok || !raced.res.db) {
          return { ok: false, baselines: {}, error: raced.res.error };
        }
        const baselines = queryModelSpeedBaselinesSql(raced.res.db, models, excludeCascadeId, nowMs);
        try {
          raced.res.db.exec('PRAGMA shrink_memory;');
        } catch {}
        return { ok: true, baselines };
      }

      const refresh = await refreshTask;
      if (!refresh.ok || !refresh.db) {
        return { ok: false, baselines: {}, error: refresh.error };
      }
      const baselines = queryModelSpeedBaselinesSql(refresh.db, models, excludeCascadeId, nowMs);
      try {
        refresh.db.exec('PRAGMA shrink_memory;');
      } catch {}
      return { ok: true, baselines };
    },

    clear() {
      cancelBgRefresh();
      engine.clear();
    },

    close() {
      cancelBgRefresh();
      engine.close();
    },
  };
}
