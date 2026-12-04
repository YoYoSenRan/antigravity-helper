import type { ThemeConfig } from '../../shared/core/config.ts';
import {
  CURRENCY_REFRESH_TTL_MS,
  isSaneRemoteCnyRate,
  roundExchangeRate,
  shouldAutoRefreshCurrencyRate,
  type CurrencyConfig,
} from '../../shared/features/currency.ts';
import { APP_META } from '../../shared/core/meta.ts';
import { mergeConfigPatch, type RpcCurrencyRefreshResult } from '../../shared/core/rpc.ts';
import type { ResolvedPaths } from '../core/paths.ts';
import { saveConfig } from '../core/store.ts';

export type CurrencyRateProviderId = 'er-api' | 'frankfurter';

export type CurrencyFetchLike = (
  input: string,
  init?: RequestInit
) => Promise<{
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
  text(): Promise<string>;
}>;

interface ProviderSpec {
  id: CurrencyRateProviderId;
  url: string;
  extractCnyRate: (payload: unknown) => number | null;
}

const DEFAULT_TIMEOUT_MS = 5_000;
const MAX_RESPONSE_BYTES = 262_144;
const STARTUP_REFRESH_DELAY_MS = 5_000;
const INTERACTIVE_AUTO_DELAY_MS = 300;
const BASE_RETRY_BACKOFF_MS = 15 * 60 * 1000;
const MAX_RETRY_BACKOFF_MS = 6 * 60 * 60 * 1000;
const MAX_TIMER_DELAY_MS = 24 * 60 * 60 * 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

const PROVIDERS: readonly ProviderSpec[] = [
  {
    id: 'er-api',
    url: 'https://open.er-api.com/v6/latest/USD',
    extractCnyRate: (payload) => {
      if (!isRecord(payload) || payload.result !== 'success') return null;
      const rates = payload.rates;
      if (!isRecord(rates)) return null;
      return typeof rates.CNY === 'number' ? rates.CNY : null;
    },
  },
  {
    id: 'frankfurter',
    url: 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=CNY',
    extractCnyRate: (payload) => {
      if (!isRecord(payload)) return null;
      const rates = payload.rates;
      if (!isRecord(rates)) return null;
      return typeof rates.CNY === 'number' ? rates.CNY : null;
    },
  },
];

export type FetchLiveRateResult =
  | {
      ok: true;
      cnyRate: number;
      provider: CurrencyRateProviderId;
    }
  | {
      ok: false;
      error: string;
    };

/**
 * Fetches live USD -> CNY reference rate with primary -> fallback degradation, timeout,
 * payload size guard, and strict numeric sanity bounds.
 */
export async function fetchLiveUsdToCnyRate(options?: {
  fetchImpl?: CurrencyFetchLike;
  timeoutMs?: number;
  maxResponseBytes?: number;
}): Promise<FetchLiveRateResult> {
  const fetchImpl: CurrencyFetchLike =
    options?.fetchImpl ?? (globalThis.fetch as unknown as CurrencyFetchLike);
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxResponseBytes = options?.maxResponseBytes ?? MAX_RESPONSE_BYTES;
  const errors: string[] = [];

  for (const provider of PROVIDERS) {
    try {
      const res = await fetchImpl(provider.url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': `${APP_META.appId}-currency`,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        errors.push(`${provider.id}: HTTP ${res.status}`);
        continue;
      }
      const contentLengthHeader = res.headers?.get('content-length');
      if (contentLengthHeader) {
        const declared = Number(contentLengthHeader);
        if (Number.isFinite(declared) && declared > maxResponseBytes) {
          errors.push(`${provider.id}: payload too large (${declared} bytes)`);
          continue;
        }
      }
      const rawText = await res.text();
      if (rawText.length > maxResponseBytes) {
        errors.push(`${provider.id}: response exceeded ${maxResponseBytes} bytes`);
        continue;
      }
      const parsed = JSON.parse(rawText) as unknown;
      const candidate = provider.extractCnyRate(parsed);
      if (!isSaneRemoteCnyRate(candidate)) {
        errors.push(`${provider.id}: invalid CNY rate (${String(candidate)})`);
        continue;
      }
      return {
        ok: true,
        cnyRate: roundExchangeRate(candidate),
        provider: provider.id,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      errors.push(`${provider.id}: ${message}`);
    }
  }

  return {
    ok: false,
    error: errors.join('; ') || 'All exchange rate providers failed',
  };
}

export function computeRetryBackoffMs(consecutiveFailures: number): number {
  if (!Number.isFinite(consecutiveFailures) || consecutiveFailures <= 0) return 0;
  const exp = Math.min(6, Math.max(0, Math.floor(consecutiveFailures) - 1));
  return Math.min(MAX_RETRY_BACKOFF_MS, BASE_RETRY_BACKOFF_MS * 2 ** exp);
}

export function computeNextCurrencyRefreshDelayMs(params: {
  currency: Pick<CurrencyConfig, 'code' | 'rateSource' | 'rateUpdatedAt'>;
  nowMs: number;
  nextRetryAtMs: number;
  isStartup: boolean;
  ttlMs?: number;
}): number | null {
  const { currency, nowMs, nextRetryAtMs, isStartup } = params;
  const ttlMs = params.ttlMs ?? CURRENCY_REFRESH_TTL_MS;
  if (currency.code !== 'cny' || currency.rateSource !== 'auto') {
    return null;
  }
  if (nextRetryAtMs > nowMs) {
    return Math.min(MAX_TIMER_DELAY_MS, Math.max(1_000, nextRetryAtMs - nowMs));
  }
  if (shouldAutoRefreshCurrencyRate(currency, nowMs, ttlMs)) {
    return isStartup ? STARTUP_REFRESH_DELAY_MS : INTERACTIVE_AUTO_DELAY_MS;
  }
  const elapsed = Math.max(0, nowMs - (currency.rateUpdatedAt ?? nowMs));
  return Math.min(MAX_TIMER_DELAY_MS, Math.max(1_000, ttlMs - elapsed));
}

export interface CurrencyRateCoordinator {
  start(): void;
  stop(): void;
  reschedule(): void;
  refreshNow(options?: { manual?: boolean }): Promise<RpcCurrencyRefreshResult>;
}

export interface CreateCurrencyRateCoordinatorOptions {
  getConfig: () => ThemeConfig;
  getPaths: () => ResolvedPaths;
  onConfigUpdated: (nextConfig: ThemeConfig) => void;
  log?: (message: string) => void;
  fetchImpl?: CurrencyFetchLike;
  now?: () => number;
  timeoutMs?: number;
  ttlMs?: number;
}

/**
 * Coordinates zero-idle live USD -> CNY exchange rate syncing with in-flight deduplication,
 * race-safe config merging, exponential error backoff, and zero work while in USD or manual mode.
 */
export function createCurrencyRateCoordinator(
  options: CreateCurrencyRateCoordinatorOptions
): CurrencyRateCoordinator {
  const nowFn = options.now ?? (() => Date.now());
  const log = options.log ?? (() => {});
  const ttlMs = options.ttlMs ?? CURRENCY_REFRESH_TTL_MS;

  let started = false;
  let stopped = false;
  let hasScheduledOnce = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let consecutiveFailures = 0;
  let nextRetryAtMs = 0;

  let inFlight: Promise<RpcCurrencyRefreshResult> | null = null;
  let inFlightManual = false;

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const scheduleNext = (isStartup: boolean) => {
    clearTimer();
    if (!started || stopped || inFlight) return;
    const delayMs = computeNextCurrencyRefreshDelayMs({
      currency: options.getConfig().currency,
      nowMs: nowFn(),
      nextRetryAtMs,
      isStartup,
      ttlMs,
    });
    if (delayMs === null) return;
    timer = setTimeout(() => {
      timer = null;
      if (stopped) return;
      void refreshNow({ manual: false });
    }, delayMs);
    timer.unref?.();
  };

  const refreshNow = (reqOpts?: { manual?: boolean }): Promise<RpcCurrencyRefreshResult> => {
    const manual = Boolean(reqOpts?.manual);
    if (stopped) {
      return Promise.resolve({
        ok: false,
        currency: options.getConfig().currency,
        provider: null,
        changed: false,
        error: 'Currency coordinator is stopped.',
      });
    }

    if (inFlight) {
      if (manual) inFlightManual = true;
      return inFlight;
    }

    clearTimer();
    inFlightManual = manual;

    const run = (async (): Promise<RpcCurrencyRefreshResult> => {
      try {
        const fetched = await fetchLiveUsdToCnyRate({
          fetchImpl: options.fetchImpl,
          timeoutMs: options.timeoutMs,
        });
        if (stopped) {
          return {
            ok: false,
            currency: options.getConfig().currency,
            provider: null,
            changed: false,
            error: 'Currency coordinator stopped during refresh.',
          };
        }

        const nowMs = nowFn();
        const latestConfig = options.getConfig();
        const wasManual = inFlightManual;

        if (!fetched.ok) {
          consecutiveFailures += 1;
          nextRetryAtMs = nowMs + computeRetryBackoffMs(consecutiveFailures);
          log(`Currency rate refresh failed: ${fetched.error}`);
          return {
            ok: false,
            currency: latestConfig.currency,
            provider: null,
            changed: false,
            error: fetched.error,
          };
        }

        consecutiveFailures = 0;
        nextRetryAtMs = 0;

        // Race guard: if an automatic refresh finished after the user switched to USD or pinned a manual rate,
        // discard the result so we never overwrite explicit user intent.
        if (
          !wasManual &&
          (latestConfig.currency.code !== 'cny' || latestConfig.currency.rateSource !== 'auto')
        ) {
          return {
            ok: true,
            currency: latestConfig.currency,
            provider: fetched.provider,
            changed: false,
          };
        }

        const changed =
          Math.abs(fetched.cnyRate - roundExchangeRate(latestConfig.currency.cnyRate)) > 1e-6;
        const nextConfig = mergeConfigPatch(latestConfig, {
          currency: {
            cnyRate: fetched.cnyRate,
            rateSource: 'auto',
            rateUpdatedAt: nowMs,
          },
        });
        saveConfig(options.getPaths().configFile, nextConfig);
        options.onConfigUpdated(nextConfig);

        log(
          `Synced USD/CNY rate ${fetched.cnyRate} via ${fetched.provider} (changed=${changed})`
        );

        return {
          ok: true,
          currency: nextConfig.currency,
          provider: fetched.provider,
          changed,
        };
      } finally {
        inFlight = null;
        inFlightManual = false;
        if (started && !stopped) {
          scheduleNext(false);
        }
      }
    })();

    inFlight = run;
    return run;
  };

  return {
    start() {
      if (started) return;
      stopped = false;
      started = true;
      const isStartup = !hasScheduledOnce;
      hasScheduledOnce = true;
      scheduleNext(isStartup);
    },
    stop() {
      stopped = true;
      started = false;
      clearTimer();
    },
    reschedule() {
      if (!started || stopped) return;
      const cur = options.getConfig().currency;
      if (cur.code !== 'cny' || cur.rateSource !== 'auto') {
        clearTimer();
        return;
      }
      scheduleNext(false);
    },
    refreshNow,
  };
}
