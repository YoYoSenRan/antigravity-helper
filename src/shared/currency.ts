export const DISPLAY_CURRENCIES = ['usd', 'cny'] as const;

export type DisplayCurrency = (typeof DISPLAY_CURRENCIES)[number];

export const CURRENCY_RATE_SOURCES = ['auto', 'manual'] as const;

export type CurrencyRateSource = (typeof CURRENCY_RATE_SOURCES)[number];

export interface CurrencyConfig {
  code: DisplayCurrency;
  /** Exchange rate expressed as CNY per 1 USD (used when code === 'cny'). */
  cnyRate: number;
  /** Whether cnyRate is automatically synced or manually pinned by the user. */
  rateSource: CurrencyRateSource;
  /** Epoch ms when an automatic live rate sync last succeeded, or null if never synced. */
  rateUpdatedAt: number | null;
}

export type CurrencyDisplayLike = Pick<CurrencyConfig, 'code' | 'cnyRate'>;

export const DEFAULT_CNY_RATE = 7.2;
export const MIN_CNY_RATE = 0.01;
export const MAX_CNY_RATE = 100;
/** Sanity bounds applied strictly to remote auto-fetched USD->CNY rates to reject inverted or corrupted payloads. */
export const REMOTE_CNY_RATE_MIN = 3;
export const REMOTE_CNY_RATE_MAX = 15;
export const CURRENCY_REFRESH_TTL_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_CURRENCY_CONFIG: CurrencyConfig = {
  code: 'usd',
  cnyRate: DEFAULT_CNY_RATE,
  rateSource: 'auto',
  rateUpdatedAt: null,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function roundExchangeRate(rate: number): number {
  return Math.round(rate * 10_000) / 10_000;
}

export function isDisplayCurrency(value: unknown): value is DisplayCurrency {
  return (
    typeof value === 'string' &&
    (DISPLAY_CURRENCIES as readonly string[]).includes(value)
  );
}

export function isCurrencyRateSource(value: unknown): value is CurrencyRateSource {
  return (
    typeof value === 'string' &&
    (CURRENCY_RATE_SOURCES as readonly string[]).includes(value)
  );
}

export function isSaneRemoteCnyRate(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= REMOTE_CNY_RATE_MIN &&
    value <= REMOTE_CNY_RATE_MAX
  );
}

export function shouldAutoRefreshCurrencyRate(
  currency: Pick<CurrencyConfig, 'code' | 'rateSource' | 'rateUpdatedAt'>,
  nowMs: number,
  ttlMs = CURRENCY_REFRESH_TTL_MS
): boolean {
  if (currency.code !== 'cny' || currency.rateSource !== 'auto') return false;
  if (currency.rateUpdatedAt === null) return true;
  if (currency.rateUpdatedAt > nowMs + 60_000) return true;
  return nowMs - currency.rateUpdatedAt >= ttlMs;
}

export function normalizeCurrencyConfig(raw: unknown): CurrencyConfig {
  const obj = isRecord(raw) ? raw : {};
  const rawCode = typeof obj.code === 'string' ? obj.code.trim().toLowerCase() : '';
  const code: DisplayCurrency = isDisplayCurrency(rawCode)
    ? rawCode
    : DEFAULT_CURRENCY_CONFIG.code;

  const rawRate = Number(obj.cnyRate);
  const cnyRate =
    Number.isFinite(rawRate) && rawRate >= MIN_CNY_RATE && rawRate <= MAX_CNY_RATE
      ? roundExchangeRate(rawRate)
      : DEFAULT_CURRENCY_CONFIG.cnyRate;

  const rawSource = typeof obj.rateSource === 'string' ? obj.rateSource.trim().toLowerCase() : '';
  const rateSource: CurrencyRateSource = isCurrencyRateSource(rawSource)
    ? rawSource
    : DEFAULT_CURRENCY_CONFIG.rateSource;

  const rawUpdated =
    typeof obj.rateUpdatedAt === 'number' &&
    Number.isFinite(obj.rateUpdatedAt) &&
    obj.rateUpdatedAt > 0
      ? Math.trunc(obj.rateUpdatedAt)
      : null;

  return { code, cnyRate, rateSource, rateUpdatedAt: rawUpdated };
}

export function resolveCurrencySymbol(code: DisplayCurrency): '$' | '¥' {
  return code === 'cny' ? '¥' : '$';
}

export function formatExchangeRate(rate: number): string {
  if (!Number.isFinite(rate) || rate <= 0) return String(DEFAULT_CNY_RATE);
  return roundExchangeRate(rate)
    .toFixed(4)
    .replace(/0+$/, '')
    .replace(/\.$/, '');
}

export function convertUsdAmount(
  usd: number,
  currency: CurrencyDisplayLike = DEFAULT_CURRENCY_CONFIG
): number {
  if (currency.code !== 'cny') return usd;
  const rate =
    Number.isFinite(currency.cnyRate) && currency.cnyRate >= MIN_CNY_RATE
      ? currency.cnyRate
      : DEFAULT_CNY_RATE;
  return usd * rate;
}

/**
 * Formats a USD-denominated cost into the active display currency using compact card style
 * (e.g. $72.3, $4.86, <$0.01, ¥520.6, ¥34.9, --).
 */
export function formatCompactCurrency(
  usd: number | null,
  currency: CurrencyDisplayLike = DEFAULT_CURRENCY_CONFIG
): string {
  if (usd === null || !Number.isFinite(usd) || usd < 0) return '--';
  const sym = resolveCurrencySymbol(currency.code);
  const val = convertUsdAmount(usd, currency);
  if (val === 0) return `${sym}0`;
  if (val < 0.01) return `<${sym}0.01`;
  if (val < 10) return `${sym}${val.toFixed(2)}`;
  if (val < 1000) return `${sym}${val.toFixed(1)}`;
  return `${sym}${Math.round(val).toLocaleString('en-US')}`;
}

/**
 * Formats a USD-denominated cost into the active display currency using Usage Monitor table/KPI style
 * (e.g. $1.24, ~$2,476, ~<$0.01, ~¥17,829, —).
 */
export function formatMonitorCurrency(
  costUsd: number | null,
  estimated = false,
  currency: CurrencyDisplayLike = DEFAULT_CURRENCY_CONFIG
): string {
  if (costUsd === null || !Number.isFinite(costUsd)) return '—';
  const prefix = estimated ? '~' : '';
  const sym = resolveCurrencySymbol(currency.code);
  const val = convertUsdAmount(costUsd, currency);
  if (val === 0) return `${prefix}${sym}0.00`;
  if (val < 0.01) return `${prefix}<${sym}0.01`;
  if (val >= 1_000) return `${prefix}${sym}${Math.round(val).toLocaleString('en-US')}`;
  if (val >= 100) return `${prefix}${sym}${val.toFixed(1)}`;
  return `${prefix}${sym}${val.toFixed(2)}`;
}

/**
 * Formats a USD-denominated quota budget estimate concisely for the composer toolbar card.
 */
export function formatBudgetCurrency(
  usd: number,
  currency: CurrencyDisplayLike = DEFAULT_CURRENCY_CONFIG
): string {
  if (!Number.isFinite(usd) || usd < 0) return '--';
  const sym = resolveCurrencySymbol(currency.code);
  const val = convertUsdAmount(usd, currency);
  if (val >= 1_000) return `${sym}${Math.round(val).toLocaleString('en-US')}`;
  if (val >= 100) return `${sym}${Math.round(val)}`;
  return formatCompactCurrency(usd, currency);
}

/**
 * Formats a per-1M-token USD reference rate into the active display currency for tooltips.
 */
export function formatRatePerMCurrency(
  usdPerM: number,
  currency: CurrencyDisplayLike = DEFAULT_CURRENCY_CONFIG
): string {
  const sym = resolveCurrencySymbol(currency.code);
  const val = convertUsdAmount(usdPerM, currency);
  const formatted = Number.isInteger(val)
    ? String(val)
    : val
        .toFixed(currency.code === 'cny' ? 2 : 4)
        .replace(/0+$/, '')
        .replace(/\.$/, '');
  return `${sym}${formatted}`;
}

export interface CnyRateValidation {
  ok: true;
  cnyRate: number;
  dirty: boolean;
}

export interface CnyRateValidationError {
  ok: false;
  reason: 'invalid_rate';
}

export function validateCnyRateDraft(
  raw: string,
  currentRate: number
): CnyRateValidation | CnyRateValidationError {
  const trimmed = String(raw || '').trim();
  if (!/^\d+(?:\.\d{1,4})?$/.test(trimmed)) {
    return { ok: false, reason: 'invalid_rate' };
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < MIN_CNY_RATE || parsed > MAX_CNY_RATE) {
    return { ok: false, reason: 'invalid_rate' };
  }
  const cnyRate = roundExchangeRate(parsed);
  return {
    ok: true,
    cnyRate,
    dirty: Math.abs(cnyRate - roundExchangeRate(currentRate)) > 1e-6,
  };
}
