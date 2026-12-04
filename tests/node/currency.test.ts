import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  computeNextCurrencyRefreshDelayMs,
  computeRetryBackoffMs,
  createCurrencyRateCoordinator,
  fetchLiveUsdToCnyRate,
  type CurrencyFetchLike,
} from '../../src/node/features/currency.ts';
import { resolvePaths } from '../../src/node/core/paths.ts';
import { computeCoreReloadSignature, createDaemonRpcHandlers } from '../../src/node/core/runner.ts';
import { buildCostTileTooltip } from '../../src/runtime/features/overview/stats.ts';
import { renderCardHtml } from '../../src/runtime/features/toolbar/render.ts';
import { normalizeConfig, type ThemeConfig } from '../../src/shared/core/config.ts';
import {
  CURRENCY_REFRESH_TTL_MS,
  DEFAULT_CNY_RATE,
  formatBudgetCurrency,
  formatCompactCurrency,
  formatMonitorCurrency,
  formatRatePerMCurrency,
  isSaneRemoteCnyRate,
  normalizeCurrencyConfig,
  shouldAutoRefreshCurrencyRate,
  validateCnyRateDraft,
} from '../../src/shared/features/currency.ts';
import { formatMonitorCost } from '../../src/shared/features/monitor.ts';
import {
  buildQuotaBucketKey,
  parseQuotaSummary,
  type QuotaUsageSnapshot,
} from '../../src/shared/features/quota.ts';
import { isRpcMethod } from '../../src/shared/core/rpc.ts';
import { formatCostUsd, type ConversationTelemetrySnapshot } from '../../src/shared/features/telemetry.ts';

test('normalizeCurrencyConfig and validateCnyRateDraft enforce bounds and defaults', () => {
  assert.deepEqual(normalizeCurrencyConfig(null), {
    code: 'usd',
    cnyRate: DEFAULT_CNY_RATE,
    rateSource: 'auto',
    rateUpdatedAt: null,
  });
  assert.deepEqual(
    normalizeCurrencyConfig({
      code: 'CNY',
      cnyRate: 7.25,
      rateSource: 'manual',
      rateUpdatedAt: 1_700_000_000_000,
    }),
    {
      code: 'cny',
      cnyRate: 7.25,
      rateSource: 'manual',
      rateUpdatedAt: 1_700_000_000_000,
    }
  );
  assert.deepEqual(
    normalizeCurrencyConfig({
      code: 'eur',
      cnyRate: -5,
      rateSource: 'bogus',
      rateUpdatedAt: -10,
    }),
    {
      code: 'usd',
      cnyRate: DEFAULT_CNY_RATE,
      rateSource: 'auto',
      rateUpdatedAt: null,
    }
  );

  const cfg = normalizeConfig({ currency: { code: 'cny', cnyRate: 7.3, rateSource: 'manual' } });
  assert.deepEqual(cfg.currency, {
    code: 'cny',
    cnyRate: 7.3,
    rateSource: 'manual',
    rateUpdatedAt: null,
  });

  assert.equal(isSaneRemoteCnyRate(6.675), true);
  assert.equal(isSaneRemoteCnyRate(0.14), false);
  assert.equal(isSaneRemoteCnyRate(667), false);
  assert.equal(isSaneRemoteCnyRate(Number.NaN), false);

  assert.deepEqual(validateCnyRateDraft(' 7.2 ', 7.2), { ok: true, cnyRate: 7.2, dirty: false });
  assert.deepEqual(validateCnyRateDraft('7.35', 7.2), { ok: true, cnyRate: 7.35, dirty: true });
  for (const bad of ['', '0', '-7.2', '101', '7.12345', 'abc']) {
    assert.deepEqual(validateCnyRateDraft(bad, 7.2), { ok: false, reason: 'invalid_rate' });
  }
});

test('currency formatters convert USD to CNY consistently across compact, monitor, budget, and rates', () => {
  const cny = { code: 'cny' as const, cnyRate: 7.2 };

  assert.equal(formatCompactCurrency(0, cny), '¥0');
  assert.equal(formatCompactCurrency(0.001, cny), '<¥0.01');
  assert.equal(formatCompactCurrency(1, cny), '¥7.20');
  assert.equal(formatCompactCurrency(10, cny), '¥72.00');
  assert.equal(formatCompactCurrency(20, cny), '¥144.0');
  assert.equal(formatCompactCurrency(200, cny), '¥1,440');
  assert.equal(formatCostUsd(1, cny), '¥7.20');

  assert.equal(formatMonitorCurrency(0, false, cny), '¥0.00');
  assert.equal(formatMonitorCurrency(0.001, true, cny), '~<¥0.01');
  assert.equal(formatMonitorCurrency(1.25, false, cny), '¥9.00');
  assert.equal(formatMonitorCost(200, true, cny), '~¥1,440');

  assert.equal(formatBudgetCurrency(10, cny), '¥72.00');
  assert.equal(formatBudgetCurrency(20, cny), '¥144.0');
  assert.equal(formatBudgetCurrency(200, cny), '¥1,440');

  assert.equal(formatRatePerMCurrency(2, cny), '¥14.4');
  assert.equal(formatRatePerMCurrency(0.2, cny), '¥1.44');
});

test('session stats tooltip and toolbar quota budget render converted CNY amounts', () => {
  const cny = { code: 'cny' as const, cnyRate: 7.2 };
  const snap: ConversationTelemetrySnapshot = {
    cascadeId: 'conv-1',
    source: 'sqlite',
    modelId: 'gemini-4-neon',
    modelLabel: 'Gemini 4 Neon',
    requestCount: 10,
    longContextRequests: 2,
    inputTokens: 100_000,
    outputTokens: 10_000,
    thinkingOutputTokens: 0,
    responseOutputTokens: 10_000,
    cacheReadTokens: 80_000,
    cacheWriteTokens: 0,
    totalTokens: 110_000,
    cacheHitRate: 0.8,
    cacheWarn: false,
    avgTps: 60,
    avgTtftSec: 1.2,
    estimatedCostUsd: 2.5,
    costEstimated: true,
    startedAtMs: 1_700_000_000_000,
    lastUserInputMs: 1_700_000_050_000,
    lastUserMessage: '',
    maxGenIdx: 9,
    updatedAtMs: 1_700_000_060_000,
  };

  const zhTip = buildCostTileTooltip(snap, true, cny);
  assert.match(zhTip, /输入 ¥14\.4 \/ 输出 ¥86\.4 \/ 缓存 ¥1\.44/);
  assert.match(zhTip, /按 1 USD = 7\.2 CNY 换算/);

  const nowMs = 1_700_000_000_000;
  const groups = parseQuotaSummary({
    groups: [
      {
        displayName: 'Gemini Models',
        description: 'Models within this group: Gemini 4 Neon',
        buckets: [
          {
            window: '5h',
            remaining: { case: 'remainingFraction', value: 0.9 },
            resetTime: { seconds: Math.floor((nowMs + 2 * 3600_000) / 1000) },
          },
        ],
      },
    ],
  });
  const quotaUsage: QuotaUsageSnapshot = {
    buckets: {
      [buildQuotaBucketKey(groups[0], '5h')]: {
        requestCount: 12,
        totalTokens: 170_000_000,
        inputTokens: 150_000_000,
        outputTokens: 20_000_000,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        estimatedCostUsd: 10,
        costEstimated: true,
        costSamples: 12,
        longContextRequests: 0,
      },
    },
    scannedDbCount: 1,
    updatedAtMs: nowMs,
  };
  const cnyConfig = normalizeConfig({ currency: { code: 'cny', cnyRate: 7.2 } });
  const cardHtml = renderCardHtml(
    groups,
    0,
    'Gemini 4 Neon',
    null,
    cnyConfig,
    nowMs,
    nowMs,
    'idle',
    [],
    [],
    new Map(),
    null,
    undefined,
    true,
    quotaUsage
  );
  assert.match(cardHtml, /≈¥72\.00/);
  assert.match(cardHtml, /≈¥720\.0/);
});

test('fetchLiveUsdToCnyRate falls back across providers and rejects corrupted/oversized payloads', async () => {
  const calls: string[] = [];
  const fallbackFetch: CurrencyFetchLike = async (url) => {
    calls.push(url);
    if (url.includes('open.er-api.com')) {
      // Simulate corrupted inverted CNY->USD rate on primary provider
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ result: 'success', rates: { CNY: 0.14 } }),
      };
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ base: 'USD', rates: { CNY: 6.66051 } }),
    };
  };

  const res = await fetchLiveUsdToCnyRate({ fetchImpl: fallbackFetch });
  assert.deepEqual(res, { ok: true, cnyRate: 6.6605, provider: 'frankfurter' });
  assert.equal(calls.length, 2);

  // Oversized response rejected without crashing
  const oversizedFetch: CurrencyFetchLike = async () => ({
    ok: true,
    status: 200,
    headers: { get: (k) => (k.toLowerCase() === 'content-length' ? '999999' : null) },
    text: async () => '{}',
  });
  const failed = await fetchLiveUsdToCnyRate({ fetchImpl: oversizedFetch });
  assert.equal(failed.ok, false);
});

test('currency refresh scheduling enforces USD/manual zero-work, clock skew, and exponential backoff', () => {
  const now = 1_700_000_000_000;
  assert.equal(
    computeNextCurrencyRefreshDelayMs({
      currency: { code: 'usd', rateSource: 'auto', rateUpdatedAt: null },
      nowMs: now,
      nextRetryAtMs: 0,
      isStartup: true,
    }),
    null
  );
  assert.equal(
    computeNextCurrencyRefreshDelayMs({
      currency: { code: 'cny', rateSource: 'manual', rateUpdatedAt: null },
      nowMs: now,
      nextRetryAtMs: 0,
      isStartup: false,
    }),
    null
  );
  assert.equal(
    computeNextCurrencyRefreshDelayMs({
      currency: { code: 'cny', rateSource: 'auto', rateUpdatedAt: null },
      nowMs: now,
      nextRetryAtMs: 0,
      isStartup: true,
    }),
    5_000
  );
  // Fresh rate schedules remaining TTL
  assert.equal(
    computeNextCurrencyRefreshDelayMs({
      currency: { code: 'cny', rateSource: 'auto', rateUpdatedAt: now - 3600_000 },
      nowMs: now,
      nextRetryAtMs: 0,
      isStartup: false,
    }),
    CURRENCY_REFRESH_TTL_MS - 3600_000
  );
  // Future timestamp (clock skew) triggers refresh
  assert.equal(
    shouldAutoRefreshCurrencyRate(
      { code: 'cny', rateSource: 'auto', rateUpdatedAt: now + 300_000 },
      now
    ),
    true
  );
  // Exponential backoff doubles and caps at 6h
  assert.equal(computeRetryBackoffMs(1), 15 * 60 * 1000);
  assert.equal(computeRetryBackoffMs(2), 30 * 60 * 1000);
  assert.equal(computeRetryBackoffMs(10), 6 * 60 * 60 * 1000);
});

test('createCurrencyRateCoordinator deduplicates concurrent calls, guards races, and avoids reload on metadata-only updates', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-currency-test-'));
  try {
    const configFile = path.join(tmpDir, 'config.json');
    const paths = { ...resolvePaths(), configFile };
    let currentConfig: ThemeConfig = normalizeConfig({
      currency: { code: 'cny', cnyRate: 7.2, rateSource: 'auto', rateUpdatedAt: null },
    });
    let updatedCount = 0;
    let fetchCalls = 0;
    let releaseFetch!: () => void;

    const slowFetch: CurrencyFetchLike = async () => {
      fetchCalls += 1;
      await new Promise<void>((resolve) => {
        releaseFetch = resolve;
      });
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ result: 'success', rates: { CNY: 6.675 } }),
      };
    };

    let fakeNow = 1_700_000_000_000;
    const coord = createCurrencyRateCoordinator({
      getConfig: () => currentConfig,
      getPaths: () => paths,
      onConfigUpdated: (next) => {
        currentConfig = next;
        updatedCount += 1;
      },
      fetchImpl: slowFetch,
      now: () => fakeNow,
    });

    // 1. Concurrent refreshes share one in-flight network request
    const p1 = coord.refreshNow({ manual: false });
    const p2 = coord.refreshNow({ manual: true });
    assert.equal(fetchCalls, 1);
    releaseFetch();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    assert.equal(r1.currency.cnyRate, 6.675);
    assert.equal(r1.changed, true);
    assert.equal(currentConfig.currency.cnyRate, 6.675);
    assert.equal(currentConfig.currency.rateSource, 'auto');
    assert.equal(currentConfig.currency.rateUpdatedAt, fakeNow);
    assert.equal(updatedCount, 1);

    // 2. Metadata-only timestamp refresh keeps core reload signature identical (zero reload flicker)
    const sigBefore = computeCoreReloadSignature({
      config: currentConfig,
      i18nOverrides: {},
      runtimeJs: 'js',
      cssText: 'css',
    });
    fakeNow += CURRENCY_REFRESH_TTL_MS + 1000;
    const p3 = coord.refreshNow({ manual: false });
    releaseFetch();
    const r3 = await p3;
    assert.equal(r3.ok, true);
    assert.equal(r3.changed, false);
    const sigAfter = computeCoreReloadSignature({
      config: currentConfig,
      i18nOverrides: {},
      runtimeJs: 'js',
      cssText: 'css',
    });
    assert.equal(sigAfter, sigBefore);

    // 3. Race guard: automatic refresh discards result if user switches to manual mid-flight
    const pRace = coord.refreshNow({ manual: false });
    currentConfig = normalizeConfig({
      ...currentConfig,
      currency: { code: 'cny', cnyRate: 7.5, rateSource: 'manual', rateUpdatedAt: fakeNow },
    });
    releaseFetch();
    const raceRes = await pRace;
    assert.equal(raceRes.ok, true);
    assert.equal(raceRes.changed, false);
    assert.equal(currentConfig.currency.cnyRate, 7.5);
    assert.equal(currentConfig.currency.rateSource, 'manual');

    // 4. RPC integration works end-to-end
    assert.equal(isRpcMethod('currency.refreshRate'), true);
    const handlers = createDaemonRpcHandlers({
      distDir: tmpDir,
      getConfig: () => currentConfig,
      getPaths: () => paths,
      currencyCoordinator: coord,
      onConfigUpdated: (next) => {
        currentConfig = next;
      },
    });
    const pRpc = handlers['currency.refreshRate'](undefined);
    releaseFetch();
    const rpcRes = await pRpc;
    assert.equal(rpcRes.ok, true);
    assert.equal(rpcRes.currency.cnyRate, 6.675);
    assert.equal(rpcRes.currency.rateSource, 'auto');

    coord.stop();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
