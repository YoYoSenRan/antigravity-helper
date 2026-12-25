import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatTriggerAriaLabel,
  renderCardHtml,
  renderTriggerHtml,
} from '../../src/runtime/features/toolbar/render.ts';
import { DEFAULT_CONFIG } from '../../src/shared/core/config.ts';
import {
  aggregateTokenGroups,
  classifyContextLevel,
  computeModelUsageContextTokens,
  detectCompactedSinceLastCall,
  formatCacheHitPct,
  formatContextPct,
  formatDurationSec,
  formatTokenCount,
  formatTps,
  parseContextSnapshot,
  parseLatestInputCache,
  parseSessionPerfSnapshot,
  resolveSessionPerfWithTelemetry,
} from '../../src/shared/features/context.ts';

test('classifyContextLevel applies 70% warn and 85% low thresholds', () => {
  assert.equal(classifyContextLevel(0), 'ok');
  assert.equal(classifyContextLevel(69), 'ok');
  assert.equal(classifyContextLevel(70), 'warn');
  assert.equal(classifyContextLevel(84), 'warn');
  assert.equal(classifyContextLevel(85), 'low');
  assert.equal(classifyContextLevel(100), 'low');
});

test('formatTokenCount formats tokens cleanly across scales', () => {
  assert.equal(formatTokenCount(566), '566');
  assert.equal(formatTokenCount(1433), '1.4K');
  assert.equal(formatTokenCount(12000), '12K');
  assert.equal(formatTokenCount(188869), '189K');
  assert.equal(formatTokenCount(512000), '512K');
  assert.equal(formatTokenCount(1048576), '1.05M');

  assert.equal(formatCacheHitPct(0), '0%');
  assert.equal(formatCacheHitPct(100), '100%');
  assert.equal(formatCacheHitPct(99.996), '99.99%');
  assert.equal(formatCacheHitPct(0.003), '0.01%');
  assert.equal(formatCacheHitPct(99.486), '99.49%');
  assert.equal(formatCacheHitPct(42), '42.00%');
});

test('computeModelUsageContextTokens sums prompt tokens plus non-thinking output', () => {
  assert.equal(
    computeModelUsageContextTokens({
      inputTokens: '3986',
      cacheReadTokens: '344932',
      cacheWriteTokens: '0',
      outputTokens: '1531',
      thinkingOutputTokens: '321',
      responseOutputTokens: '1210',
    }),
    350128
  );

  // Falls back to output - thinking when responseOutputTokens is absent
  assert.equal(
    computeModelUsageContextTokens({
      inputTokens: 1000,
      cacheReadTokens: 2000,
      cacheWriteTokens: 500,
      outputTokens: 600,
      thinkingOutputTokens: 200,
    }),
    3900
  );

  assert.equal(computeModelUsageContextTokens({}), null);
});

test('aggregateTokenGroups merges 8 raw host groups into 4 ordered buckets', () => {
  const buckets = aggregateTokenGroups([
    { name: 'System Prompt', type: 1, numTokens: 3500 },
    { name: 'Mcp Tools', type: 4, numTokens: 500 },
    { name: 'Subagents', type: 6, numTokens: 2900 },
    { name: 'Skills', type: 5, numTokens: 5200 },
    { name: 'Plugins', type: 9, numTokens: 1600 },
    { name: 'Rules', type: 3, numTokens: 1400 },
    { name: 'Tools', type: 2, numTokens: 11500 },
    { name: 'Chat Messages', type: 7, numTokens: 162000 },
  ]);

  assert.deepEqual(
    buckets.map((b) => [b.key, b.tokens]),
    [
      ['chat', 162000],
      ['tools', 12000],
      ['skills', 9700],
      ['system', 4900],
    ]
  );
  assert.equal(buckets[2].items[0].label, 'Skills');
});

test('parseContextSnapshot calibrates usage when not compacted and preserves compacted drops', () => {
  const calibrated = parseContextSnapshot(
    {
      estimatedTokensUsed: 350000,
      maxContextTokens: 512000,
      estimatedAfterCompaction: false,
      tokenGroups: [{ name: 'Chat Messages', type: 7, numTokens: 350000 }],
    },
    {
      inputTokens: '5000',
      cacheReadTokens: '360000',
      cacheWriteTokens: '0',
      responseOutputTokens: '1000',
    }
  );
  assert.ok(calibrated);
  assert.equal(calibrated.usedTokens, 366000);
  assert.equal(calibrated.pct, 71);
  assert.equal(calibrated.level, 'warn');
  assert.equal(calibrated.compacted, false);

  // After compaction, stale high modelUsage must never override the compacted low reading
  const postCompact = parseContextSnapshot(
    {
      estimatedTokensUsed: 24500,
      maxContextTokens: 512000,
      estimatedAfterCompaction: true,
      tokenGroups: [{ name: 'Chat Messages', type: 7, numTokens: 24500 }],
    },
    {
      inputTokens: '5000',
      cacheReadTokens: '450000',
      responseOutputTokens: '1000',
    }
  );
  assert.ok(postCompact);
  assert.equal(postCompact.usedTokens, 24500);
  assert.equal(postCompact.pct, 5);
  assert.equal(postCompact.level, 'ok');
  assert.equal(postCompact.compacted, true);

  assert.equal(parseContextSnapshot({ estimatedTokensUsed: 100, maxContextTokens: 0 }), null);
});

function protoTs(sec: number, nanos = 0) {
  return { seconds: String(sec), nanos };
}

test('formatTps and formatDurationSec format values cleanly across scales', () => {
  assert.equal(formatTps(0), '0');
  assert.equal(formatTps(4.84), '4.8');
  assert.equal(formatTps(9.94), '9.9');
  assert.equal(formatTps(10.2), '10');
  assert.equal(formatTps(128.6), '129');
  assert.equal(formatDurationSec(0.45), '0.5s');
  assert.equal(formatDurationSec(5.42), '5.4s');
  assert.equal(formatDurationSec(12.6), '13s');
});

test('parseSessionPerfSnapshot computes weighted tok/s, TTFT, and cache hit rate', () => {
  const perf = parseSessionPerfSnapshot([
    {
      status: 3,
      metadata: {
        createdAt: protoTs(1000, 0),
        viewableAt: protoTs(1005, 0),
        finishedGeneratingAt: protoTs(1015, 0), // 10s -> 1000 / 10 = 100 tok/s, ttft 5s
        modelUsage: {
          model: 1535,
          apiProvider: 24,
          responseId: 'r1',
          inputTokens: '4000',
          cacheReadTokens: '76000',
          cacheWriteTokens: '0',
          outputTokens: '1000',
          thinkingOutputTokens: '400',
          responseOutputTokens: '600',
        },
      },
    },
    // Duplicate responseId must be ignored
    {
      status: 3,
      metadata: {
        createdAt: protoTs(1000, 0),
        viewableAt: protoTs(1005, 0),
        finishedGeneratingAt: protoTs(1015, 0),
        modelUsage: {
          model: 1535,
          apiProvider: 24,
          responseId: 'r1',
          inputTokens: '4000',
          cacheReadTokens: '76000',
          cacheWriteTokens: '0',
          outputTokens: '1000',
        },
      },
    },
    // Second valid sample: 20s -> 3000 / 20 = 150 tok/s, ttft 7s
    {
      status: 3,
      metadata: {
        createdAt: protoTs(1020, 0),
        viewableAt: protoTs(1027, 0),
        finishedGeneratingAt: protoTs(1047, 0),
        modelUsage: {
          model: 1535,
          apiProvider: 24,
          responseId: 'r2',
          inputTokens: '2000',
          cacheReadTokens: '98000',
          cacheWriteTokens: '0',
          outputTokens: '3000',
        },
      },
    },
    // Short <1s tool burst: included in cache, excluded from rate
    {
      status: 3,
      metadata: {
        createdAt: protoTs(1050, 0),
        viewableAt: protoTs(1056, 0),
        finishedGeneratingAt: protoTs(1056, 20_000_000), // 0.02s
        modelUsage: {
          model: 1535,
          apiProvider: 24,
          responseId: 'r3',
          inputTokens: '2000',
          cacheReadTokens: '18000',
          cacheWriteTokens: '0',
          outputTokens: '150',
        },
      },
    },
    // In-progress step must be excluded completely
    {
      status: 2,
      metadata: {
        createdAt: protoTs(1060, 0),
        viewableAt: protoTs(1062, 0),
        finishedGeneratingAt: protoTs(1064, 0),
        modelUsage: {
          model: 1535,
          apiProvider: 24,
          responseId: 'r4',
          inputTokens: '50000',
          cacheReadTokens: '0',
          outputTokens: '500',
        },
      },
    },
  ]);

  assert.ok(perf);
  // Weighted avg: (1000 + 3000) / (10 + 20) = 133.333...
  assert.ok(perf.avgTps !== null && Math.abs(perf.avgTps - 4000 / 30) < 0.01);
  assert.ok(perf.latestTps !== null && Math.abs(perf.latestTps - 150) < 0.01);
  assert.ok(perf.avgTtftSec !== null && Math.abs(perf.avgTtftSec - 6) < 0.01);
  assert.equal(perf.rateSamples, 2);
  // Cache across r1+r2+r3: read = 76k + 98k + 18k = 192k, total = 80k + 100k + 20k = 200k => 96%
  assert.equal(perf.cacheRequests, 3);
  assert.equal(perf.cacheReadTokens, 192_000);
  assert.equal(perf.totalInputTokens, 200_000);
  assert.equal(perf.uncachedInputTokens, 8_000);
  assert.equal(perf.cacheHitRate, 0.96);
  assert.equal(perf.cacheWarn, false);
});

test('parseSessionPerfSnapshot scopes to latest model and flags low cache hit warning', () => {
  const perf = parseSessionPerfSnapshot([
    // Older Gemini turn should not pollute newer Claude turn
    {
      status: 3,
      metadata: {
        createdAt: protoTs(1000, 0),
        viewableAt: protoTs(1002, 0),
        finishedGeneratingAt: protoTs(1012, 0),
        modelUsage: {
          model: 1535,
          apiProvider: 24,
          responseId: 'old-gemini',
          inputTokens: '1000',
          cacheReadTokens: '199000',
          outputTokens: '2000',
        },
      },
    },
    // Newer Claude turn with cold cache (25% hit on 40k total input => cacheWarn=true)
    {
      status: 3,
      metadata: {
        createdAt: protoTs(1020, 0),
        viewableAt: protoTs(1024, 0),
        finishedGeneratingAt: protoTs(1034, 0),
        modelUsage: {
          model: 2001,
          apiProvider: 26,
          responseId: 'new-claude',
          inputTokens: '30000',
          cacheReadTokens: '10000',
          cacheWriteTokens: '0',
          outputTokens: '900',
        },
      },
    },
  ]);

  assert.ok(perf);
  assert.equal(perf.rateSamples, 1);
  assert.ok(perf.avgTps !== null && Math.abs(perf.avgTps - 90) < 0.01);
  assert.equal(perf.cacheRequests, 1);
  assert.equal(perf.cacheHitRate, 0.25);
  assert.equal(perf.cacheWarn, true);
});

test('parseSessionPerfSnapshot returns cache-only when all steps are short bursts and null on empty', () => {
  const cacheOnly = parseSessionPerfSnapshot([
    {
      status: 3,
      metadata: {
        createdAt: protoTs(100, 0),
        viewableAt: protoTs(104, 0),
        finishedGeneratingAt: protoTs(104, 50_000_000),
        modelUsage: {
          responseId: 'short-1',
          inputTokens: '1000',
          cacheReadTokens: '9000',
          outputTokens: '120',
        },
      },
    },
  ]);
  assert.ok(cacheOnly);
  assert.equal(cacheOnly.avgTps, null);
  assert.equal(cacheOnly.latestTps, null);
  assert.equal(cacheOnly.rateSamples, 0);
  assert.equal(cacheOnly.cacheHitRate, 0.9);
  assert.equal(cacheOnly.cacheWarn, false);

  assert.equal(parseSessionPerfSnapshot([]), null);
  assert.equal(parseSessionPerfSnapshot(null), null);
});

test('toolbar trigger and card render tok/s and cache hit rate with tooltips and warning state', () => {
  const perf = {
    avgTps: 128.4,
    latestTps: 152.9,
    avgTtftSec: 5.4,
    rateSamples: 12,
    cacheHitRate: 0.42,
    cacheReadTokens: 42_000,
    totalInputTokens: 100_000,
    uncachedInputTokens: 58_000,
    cacheWriteTokens: 0,
    cacheRequests: 15,
    cacheWarn: true,
  };
  const ctx = parseContextSnapshot(
    {
      estimatedTokensUsed: 180_000,
      maxContextTokens: 512_000,
      tokenGroups: [{ name: 'Chat Messages', type: 7, numTokens: 180_000 }],
    },
    undefined,
    perf
  );
  assert.ok(ctx);

  const triggerHtml = renderTriggerHtml(null, ctx, false);
  assert.match(triggerHtml, /agt-toolbar-perf-divider/);
  assert.match(triggerHtml, /data-warn="true".*Cache.*42\.00%.*153<\/span><span class="agt-toolbar-lbl">tok\/s/);
  assert.doesNotMatch(triggerHtml, /[\u4e00-\u9fff]/);

  const aria = formatTriggerAriaLabel(null, ctx, null);
  assert.match(aria, /Cache 42\.00%, Speed 153 tok\/s/);
  assert.doesNotMatch(aria, /[\u4e00-\u9fff]/);

  const enConfig = { ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: false } };
  const cardHtml = renderCardHtml(
    null,
    -1,
    'Gemini 4 Neon',
    ctx,
    enConfig,
    0,
    1_700_000_000_000,
    'idle',
    [],
    [],
    new Map()
  );
  assert.match(cardHtml, /agt-ctx-legend-tail has-perf/);
  assert.match(cardHtml, /Cache<\/span><b class="agt-ctx-perf-val"[^>]*>42\.00%<\/b>.*153<\/b><span class="agt-ctx-perf-lbl">tok\/s/);
  assert.match(cardHtml, /Latest 152\.9 tok\/s, Recent avg 128\.4 tok\/s, TTFT 5\.4s, Last 12 outputs/);
  assert.match(cardHtml, /Cache hit 42\.00%, Hit 42K \/ Input 100K, New 58K, Last 15 reqs/);
  assert.match(cardHtml, /agt-ctx-perf-item" data-perf-kind="cache" data-warn="true"/);
  assert.match(cardHtml, /Recent Cache Hit.*Low hit.*42\.00%.*Last 15 reqs.*Reused 42K \/ 100K input.*Low hit \(&lt;50%\)/);
  assert.match(cardHtml, /Output Throughput.*\+19% vs avg.*152\.9<\/b>.*Last 12 outputs.*128\.4 tok\/s.*5\.4s/);
  assert.match(cardHtml, /agt-ctx-cat-pop agt-pop.*35\.2% of window.*180K<\/b>.*Chat Messages.*100%/);
  assert.doesNotMatch(cardHtml, /agt-ctx-cache/);
  assert.doesNotMatch(cardHtml, /[\u4e00-\u9fff]/);

  const zhConfig = { ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: true } };
  const ctxZh = parseContextSnapshot(
    {
      estimatedTokensUsed: 180_000,
      maxContextTokens: 512_000,
      tokenGroups: [{ name: 'Chat Messages', type: 7, numTokens: 180_000 }],
    },
    undefined,
    perf,
    0,
    'zh'
  );
  assert.ok(ctxZh);
  assert.match(renderTriggerHtml(null, ctxZh, false, 'zh'), /缓存.*42\.00%/);
  assert.match(formatTriggerAriaLabel(null, ctxZh, null, 'zh'), /缓存 42\.00%，速率 153 tok\/s/);
  const zhCardHtml = renderCardHtml(
    null,
    -1,
    'Gemini 4 Neon',
    ctxZh,
    zhConfig,
    0,
    1_700_000_000_000,
    'idle',
    [],
    [],
    new Map()
  );
  assert.match(zhCardHtml, /最近 152\.9 tok\/s，近期平均速度 128\.4 tok\/s，首字延迟 5\.4s，近 12 次有效输出/);
  assert.match(zhCardHtml, /缓存命中 42\.00%，命中 42K \/ 总输入 100K，新增 58K，近 15 次请求/);
  assert.match(zhCardHtml, /近期缓存命中率.*命中偏低.*42\.00%.*近 15 次请求.*已复用 42K \/ 总输入 100K.*命中偏低/);
  assert.match(zhCardHtml, /模型输出速率.*快于平均 \+19%.*152\.9<\/b>.*近 12 次有效输出.*平均首字延迟/);
  assert.match(zhCardHtml, /agt-ctx-cat-pop agt-pop.*占窗口 35\.2%.*180K<\/b>/);

  // Without perf, neither trigger nor card renders perf elements
  const noPerfCtx = parseContextSnapshot({ estimatedTokensUsed: 10_000, maxContextTokens: 512_000 });
  assert.ok(noPerfCtx);
  assert.doesNotMatch(renderTriggerHtml(null, noPerfCtx, false), /agt-toolbar-perf/);
  const noPerfCard = renderCardHtml(
    null,
    -1,
    '',
    noPerfCtx,
    enConfig,
    0,
    1_700_000_000_000,
    'idle',
    [],
    [],
    new Map()
  );
  assert.doesNotMatch(noPerfCard, /agt-ctx-perf/);
  assert.doesNotMatch(noPerfCard, /agt-ctx-legend-tail has-perf/);
});

test('parseContextSnapshot tracks compactionCount, up-to-2-decimal pctExact, and latest-step cache breakdown', () => {
  assert.equal(formatContextPct(0), '0%');
  assert.equal(formatContextPct(30), '30.0%');
  assert.equal(formatContextPct(29.2), '29.2%');
  assert.equal(formatContextPct(29.17), '29.17%');
  assert.equal(formatContextPct(99.996), '99.99%');
  assert.equal(formatContextPct(0.003), '0.01%');
  assert.equal(formatContextPct(100), '100%');

  const parsedCache = parseLatestInputCache({
    inputTokens: '20500',
    cacheReadTokens: '266200',
    cacheWriteTokens: '0',
  });
  assert.ok(parsedCache);
  assert.equal(parsedCache.cacheReadTokens, 266_200);
  assert.equal(parsedCache.freshInputTokens, 20_500);
  assert.equal(parsedCache.totalTokens, 286_700);
  assert.equal(parsedCache.cacheHitPct, 92.85);

  const snap = parseContextSnapshot(
    {
      estimatedTokensUsed: 286_700,
      maxContextTokens: 983_000,
      estimatedAfterCompaction: false,
      tokenGroups: [
        { name: 'Chat Messages', type: 7, numTokens: 213_000 },
        { name: 'System Prompt', type: 1, numTokens: 32_800 },
      ],
    },
    {
      inputTokens: '20500',
      cacheReadTokens: '266200',
      cacheWriteTokens: '0',
    },
    null,
    3
  );
  assert.ok(snap);
  assert.equal(snap.pctExact, 29.17);
  assert.equal(snap.compactionCount, 3);
  assert.equal(snap.latestInputCache?.cacheHitPct, 92.85);

  const triggerHtml = renderTriggerHtml(null, snap, false);
  assert.match(triggerHtml, /29\.17%/);

  const sampleSessionPerf = {
    avgTps: 120,
    latestTps: 135,
    avgTtftSec: 2.1,
    rateSamples: 8,
    cacheHitRate: 0.9542,
    cacheReadTokens: 954_200,
    totalInputTokens: 1_000_000,
    uncachedInputTokens: 45_800,
    cacheWriteTokens: 0,
    cacheRequests: 12,
    cacheWarn: false,
    scope: 'session' as const,
  };
  const snapWithPerf = { ...snap, perf: sampleSessionPerf };

  const cardHtml = renderCardHtml(
    [
      {
        displayName: 'Gemini',
        shortLabel: 'Gemini',
        description: '',
        models: ['Gemini 4 Neon'],
        fiveHour: { window: '5h', remainingFraction: 0.94, pct: 94, resetMs: null },
        weekly: null,
      },
    ],
    0,
    'Gemini 4 Neon',
    snapWithPerf,
    { ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: false } },
    0,
    1_700_000_000_000,
    'idle',
    [],
    [],
    new Map()
  );
  assert.match(cardHtml, /Compacted ×3/);
  assert.match(cardHtml, /29\.17%/);
  assert.match(cardHtml, /agt-ctx-leg-pct"[^>]*>21\.7%/);
  assert.doesNotMatch(cardHtml, /agt-ctx-cache/);
  assert.match(cardHtml, /Session Cache Hit.*High hit.*95\.42%.*12 reqs/);
  assert.match(cardHtml, /Latest request<\/div><div class="agt-pop-cv">92\.85%<\/div><div class="agt-pop-cs">\+20\.5K new<\/div>/);
  assert.doesNotMatch(cardHtml, /agt-pop-note" data-tone="warn"/);
  assert.match(cardHtml, /data-agt-toolbar-cmd="open-account"/);
  assert.doesNotMatch(cardHtml, /[\u4e00-\u9fff]/);

  const zhCardHtml = renderCardHtml(
    [
      {
        displayName: 'Gemini',
        shortLabel: 'Gemini',
        description: '',
        models: ['Gemini 4 Neon'],
        fiveHour: { window: '5h', remainingFraction: 0.94, pct: 94, resetMs: null },
        weekly: null,
      },
    ],
    0,
    'Gemini 4 Neon',
    snapWithPerf,
    { ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: true } },
    0,
    1_700_000_000_000,
    'idle',
    [],
    [],
    new Map()
  );
  assert.match(zhCardHtml, /已压缩 3 次/);
  assert.doesNotMatch(zhCardHtml, /本步缓存/);
  assert.match(zhCardHtml, /全会话缓存命中率.*高命中.*95\.42%.*共 12 次请求/);
  assert.match(zhCardHtml, /最近 1 次请求<\/div><div class="agt-pop-cv">92\.85%<\/div><div class="agt-pop-cs">新增 20\.5K<\/div>/);

  // Immediately after compaction, stale pre-compaction modelUsage must not leak into latestInputCache
  const compactedSnap = parseContextSnapshot(
    {
      estimatedTokensUsed: 24_000,
      maxContextTokens: 512_000,
      estimatedAfterCompaction: true,
    },
    { inputTokens: '5000', cacheReadTokens: '450000' },
    null,
    0
  );
  assert.ok(compactedSnap);
  assert.equal(compactedSnap.compactionCount, 1);
  assert.equal(compactedSnap.latestInputCache, null);
});

test('resolveSessionPerfWithTelemetry unifies toolbar cache and rate metrics with full SQLite telemetry', () => {
  const memoryPerf = {
    avgTps: 140.2,
    latestTps: 137.5,
    avgTtftSec: 6.1,
    rateSamples: 10,
    cacheHitRate: 0.991,
    cacheReadTokens: 4_400_000,
    totalInputTokens: 4_440_000,
    uncachedInputTokens: 40_000,
    cacheWriteTokens: 0,
    cacheRequests: 12,
    cacheWarn: false,
    scope: 'recent' as const,
  };

  // Null or empty telemetry keeps memory slice perf untouched
  assert.equal(resolveSessionPerfWithTelemetry(memoryPerf, null), memoryPerf);
  assert.equal(
    resolveSessionPerfWithTelemetry(memoryPerf, {
      source: 'sqlite',
      requestCount: 0,
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      cacheHitRate: null,
      cacheWarn: false,
      avgTps: null,
      latestTps: null,
      avgTtftSec: null,
    }),
    memoryPerf
  );

  // Full SQLite telemetry overrides memory slice and marks scope as 'session'
  const unified = resolveSessionPerfWithTelemetry(memoryPerf, {
    source: 'sqlite',
    requestCount: 134,
    inputTokens: 647_100,
    cacheReadTokens: 31_920_000,
    cacheWriteTokens: 0,
    cacheHitRate: 31_920_000 / (31_920_000 + 647_100),
    cacheWarn: false,
    avgTps: 138.0,
    latestTps: 137.5,
    avgTtftSec: 8.6,
    speedHistory: [
      { seq: 91 },
      { seq: 92 },
    ],
  });
  assert.ok(unified);
  assert.equal(unified.scope, 'session');
  assert.equal(unified.cacheRequests, 134);
  assert.equal(unified.rateSamples, 92);
  assert.equal(unified.cacheReadTokens, 31_920_000);
  assert.equal(unified.totalInputTokens, 32_567_100);
  assert.equal(unified.uncachedInputTokens, 647_100);
  assert.equal(formatCacheHitPct((unified.cacheHitRate ?? 0) * 100), '98.01%');

  const ctx = parseContextSnapshot(
    {
      estimatedTokensUsed: 449_000,
      maxContextTokens: 512_000,
      tokenGroups: [{ name: 'Chat Messages', type: 7, numTokens: 424_000 }],
    },
    undefined,
    unified,
    0,
    'zh'
  );
  assert.ok(ctx);

  const triggerZh = renderTriggerHtml(null, ctx, false, 'zh');
  assert.match(triggerZh, /缓存.*98\.01%.*138<\/span><span class="agt-toolbar-lbl">tok\/s/);
  assert.match(formatTriggerAriaLabel(null, ctx, null, 'zh'), /缓存 98\.01%，速率 138 tok\/s/);

  const cardZh = renderCardHtml(
    null,
    -1,
    'Gemini 4 Neon',
    ctx,
    { ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: true } },
    0,
    1_700_000_000_000,
    'idle',
    [],
    [],
    new Map()
  );
  assert.match(cardZh, /缓存<\/span><b class="agt-ctx-perf-val"[^>]*>98\.01%<\/b>/);
  assert.match(cardZh, /缓存命中 98\.01%，命中 31\.9M \/ 总输入 32\.6M，新增 647K，共 134 次请求/);
  assert.match(cardZh, /最近 137\.5 tok\/s，会话平均速度 138\.0 tok\/s，首字延迟 8\.6s，共 92 次有效输出/);

  const cardEn = renderCardHtml(
    null,
    -1,
    'Gemini 4 Neon',
    ctx,
    { ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: false } },
    0,
    1_700_000_000_000,
    'idle',
    [],
    [],
    new Map()
  );
  assert.match(cardEn, /Cache hit 98\.01%, Hit 31\.9M \/ Input 32\.6M, New 647K, 134 reqs/);
  assert.match(cardEn, /Latest 137\.5 tok\/s, Session avg 138\.0 tok\/s, TTFT 8\.6s, 92 outputs/);
});

test('aggregateTokenGroups maps WORKFLOWS (8) and FLOWS (10) into skills bucket', () => {
  const zh = aggregateTokenGroups(
    [
      { name: 'Workflows', type: 8, numTokens: 1200 },
      { name: 'Flows', type: 10, numTokens: 800 },
    ],
    'zh'
  );
  assert.equal(zh.length, 1);
  assert.equal(zh[0].key, 'skills');
  assert.equal(zh[0].tokens, 2000);
  assert.deepEqual(
    zh[0].items.map((it) => [it.label, it.tokens]),
    [
      ['工作流', 1200],
      ['自动化流', 800],
    ]
  );

  const en = aggregateTokenGroups(
    [
      { name: '', type: 8, numTokens: 500 },
      { name: '', type: 10, numTokens: 300 },
    ],
    'en'
  );
  assert.deepEqual(
    en[0].items.map((it) => it.label),
    ['Workflows', 'Flows']
  );
});

test('detectCompactedSinceLastCall mirrors host checkpoint scan and skips stale calibration', () => {
  assert.equal(
    detectCompactedSinceLastCall(
      [
        {
          type: 23,
          status: 3,
          metadata: { sourceTrajectoryStepInfo: { stepIndex: 10 } },
          step: { case: 'checkpoint', value: { intentOnly: false } },
        },
      ],
      12
    ),
    false
  );

  assert.equal(
    detectCompactedSinceLastCall(
      [
        {
          type: 23,
          status: 3,
          metadata: { sourceTrajectoryStepInfo: { stepIndex: 15 } },
          step: { case: 'checkpoint', value: { intentOnly: true } },
        },
      ],
      12
    ),
    false
  );

  assert.equal(
    detectCompactedSinceLastCall(
      [
        {
          type: 23,
          status: 2,
          metadata: { sourceTrajectoryStepInfo: { stepIndex: 15 } },
          step: { case: 'checkpoint', value: { intentOnly: false } },
        },
      ],
      12
    ),
    false
  );

  assert.equal(
    detectCompactedSinceLastCall(
      [
        {
          type: 23,
          status: 3,
          metadata: { sourceTrajectoryStepInfo: { stepIndex: 12 } },
          step: { case: 'checkpoint', value: { intentOnly: false } },
        },
      ],
      12
    ),
    true
  );

  const pendingSnap = parseContextSnapshot(
    {
      estimatedTokensUsed: 42_000,
      maxContextTokens: 512_000,
      estimatedAfterCompaction: false,
      tokenGroups: [{ name: 'Chat Messages', type: 7, numTokens: 42_000 }],
    },
    {
      inputTokens: '5000',
      cacheReadTokens: '420000',
      responseOutputTokens: '1200',
    },
    null,
    1,
    'zh',
    true
  );
  assert.ok(pendingSnap);
  assert.equal(pendingSnap.usedTokens, 42_000);
  assert.equal(pendingSnap.compactedSinceLastCall, true);
  assert.equal(pendingSnap.latestInputCache, null);

  const cardZh = renderCardHtml(
    null,
    -1,
    'Gemini 4 Neon',
    pendingSnap,
    { ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: true } },
    0,
    1_700_000_000_000,
    'idle',
    [],
    [],
    new Map()
  );
  assert.match(
    cardZh,
    /agt-ctx-pending-note"><span class="agt-ctx-pending-dot" aria-hidden="true"><\/span><span>自上次回复后已压缩，下一次回复后更新计数。<\/span><\/div>/
  );

  const cardEn = renderCardHtml(
    null,
    -1,
    'Gemini 4 Neon',
    pendingSnap,
    { ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: false } },
    0,
    1_700_000_000_000,
    'idle',
    [],
    [],
    new Map()
  );
  assert.match(
    cardEn,
    /agt-ctx-pending-note"><span class="agt-ctx-pending-dot" aria-hidden="true"><\/span><span>Compacted since the last response; counts update after the next one\.<\/span><\/div>/
  );
});
