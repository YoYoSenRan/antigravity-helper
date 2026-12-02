import assert from 'node:assert/strict';
import test from 'node:test';
import { renderCardHtml } from '../src/runtime/toolbar/render.ts';
import { DEFAULT_CONFIG } from '../src/shared/config.ts';
import {
  buildQuotaBucketKey,
  buildQuotaUsageQueryWindows,
  classifyQuotaGroupPool,
  classifyQuotaLevel,
  cleanModelLabel,
  computeQuotaBudgetEstimate,
  computeQuotaPacing,
  doesModelMatchQuotaPool,
  formatQuotaCountdown,
  formatQuotaDuration,
  formatQuotaResetClock,
  hasExpiredQuotaBucket,
  matchActiveQuotaGroupIndex,
  parseQuotaBucket,
  parseQuotaResetMs,
  parseQuotaSummary,
} from '../src/shared/quota.ts';

test('parseQuotaResetMs handles protobuf timestamps and numbers', () => {
  assert.equal(parseQuotaResetMs({ seconds: '1700000000', nanos: 500_000_000 }), 1_700_000_000_500);
  assert.equal(parseQuotaResetMs(1_700_000_123_000), 1_700_000_123_000);
  assert.equal(parseQuotaResetMs({ seconds: 0 }), null);
  assert.equal(parseQuotaResetMs(null), null);
});

test('parseQuotaBucket handles 5h, weekly, clamping, and disabled state', () => {
  const b5h = parseQuotaBucket({
    window: '5h',
    remaining: { case: 'remainingFraction', value: 0.724 },
    resetTime: { seconds: 1_800_000_000, nanos: 0 },
  });
  assert.deepEqual(b5h, {
    window: '5h',
    remainingFraction: 0.724,
    pct: 72,
    resetMs: 1_800_000_000_000,
  });

  const bWeekly = parseQuotaBucket({
    window: 'weekly',
    remaining: { case: 'remainingFraction', value: 1.5 },
    disabled: true,
    description: 'Weekly limit reached',
  });
  assert.equal(bWeekly?.pct, 100);
  assert.equal(bWeekly?.remainingFraction, 1);
  assert.equal(bWeekly?.disabled, true);
  assert.equal(bWeekly?.disabledReason, 'Weekly limit reached');
  assert.equal(parseQuotaBucket({ window: 'monthly' }), null);
});

test('parseQuotaSummary and matchActiveQuotaGroupIndex match pools accurately', () => {
  const groups = parseQuotaSummary({
    response: {
      groups: [
        {
          displayName: 'Gemini Models',
          description: 'Models within this group: Gemini 3 Pro (High), Gemini 3 Flash.',
          buckets: [
            { window: '5h', remaining: { case: 'remainingFraction', value: 0.8 }, resetTime: { seconds: 2_000_000_000 } },
            { window: 'weekly', remaining: { case: 'remainingFraction', value: 0.9 }, resetTime: { seconds: 2_000_500_000 } },
          ],
        },
        {
          displayName: 'Claude and GPT Models',
          description: 'Models within this group: Claude Sonnet 4.5, GPT-5.',
          buckets: [
            { window: '5h', remaining: { case: 'remainingFraction', value: 0.35 }, resetTime: { seconds: 2_000_000_000 } },
            { window: 'weekly', remaining: { case: 'remainingFraction', value: 0.1 }, resetTime: { seconds: 2_000_500_000 } },
          ],
        },
      ],
    },
  });

  assert.equal(groups.length, 2);
  assert.equal(groups[0].shortLabel, 'Gemini');
  assert.equal(groups[1].shortLabel, 'Claude');
  assert.equal(matchActiveQuotaGroupIndex(groups, 'Select model: Gemini 3 Pro (Extra High)'), 0);
  assert.equal(matchActiveQuotaGroupIndex(groups, 'Claude Sonnet 4.5 (Thinking)'), 1);
  assert.equal(cleanModelLabel('Model selector, current: Gemini 3 Flash (Cannot be changed)'), 'Gemini 3 Flash');
});

test('classifyQuotaLevel, expiration detection, and countdown formatting', () => {
  assert.equal(classifyQuotaLevel(80), 'ok');
  assert.equal(classifyQuotaLevel(30), 'warn');
  assert.equal(classifyQuotaLevel(10), 'low');
  assert.equal(classifyQuotaLevel(90, true), 'disabled');

  const groups = parseQuotaSummary({
    groups: [
      {
        displayName: 'Gemini',
        buckets: [{ window: '5h', remaining: { case: 'remainingFraction', value: 0.5 }, resetTime: { seconds: 1000 } }],
      },
    ],
  });
  assert.equal(hasExpiredQuotaBucket(groups, 1_000_001), true);
  assert.equal(hasExpiredQuotaBucket(groups, 999_000), false);

  const now = 1_000_000;
  assert.equal(formatQuotaCountdown(null, 0.5, now), '—');
  assert.equal(formatQuotaCountdown(now + 120_000, 1, now), '—');
  assert.equal(formatQuotaCountdown(now + 30_000, 0.5, now), '0m');
  assert.equal(formatQuotaCountdown(now + 135 * 60_000, 0.5, now), '2h 15m');
  assert.equal(formatQuotaCountdown(now + (3 * 24 + 4) * 3600_000, 0.5, now), '3d 4h');

  const baseDay = new Date(2026, 11, 2, 13, 10, 0).getTime();
  const sameDayReset = new Date(2026, 11, 2, 15, 5, 0).getTime();
  const nextDayReset = new Date(2026, 11, 5, 17, 0, 0).getTime(); // Saturday
  assert.equal(formatQuotaResetClock(null, 0.5, baseDay), '');
  assert.equal(formatQuotaResetClock(sameDayReset, 1, baseDay), '');
  assert.equal(formatQuotaResetClock(sameDayReset, 0.5, baseDay), '15:05');
  assert.equal(formatQuotaResetClock(nextDayReset, 0.5, baseDay), '周六 17:00');
});

test('computeQuotaPacing handles steady, fast-burn, tight, cold-start, and boundary states', () => {
  const HOUR = 3600_000;
  const DAY = 24 * HOUR;
  const now = 1_700_000_000_000;

  // Steady 5h window: 89% left, 1h50m remaining (36.7% time left) -> ok, projected end ~83%
  const steady = computeQuotaPacing(
    { window: '5h', remainingFraction: 0.89, pct: 89, resetMs: now + 110 * 60_000 },
    now
  );
  assert.ok(steady);
  assert.equal(steady.status, 'ok');
  assert.ok(Math.abs(steady.timeLeftPct - (110 / 300) * 100) < 0.01);
  assert.equal(steady.projectedEndPct, 83);
  assert.equal(steady.exhaustInMs, null);

  // Fast-burn weekly window: 43% left, 6d2h remaining (22h elapsed) -> exhaust in ~16h36m
  const fast = computeQuotaPacing(
    { window: 'weekly', remainingFraction: 0.43, pct: 43, resetMs: now + (6 * DAY + 2 * HOUR) },
    now
  );
  assert.ok(fast);
  assert.equal(fast.status, 'exhaust');
  assert.ok(Math.abs(fast.paceRatio - 4.35) < 0.02);
  assert.ok(fast.exhaustInMs !== null);
  assert.equal(formatQuotaDuration(fast.exhaustInMs), '16h 35m');

  // Tight but not exhausting: 5h window, 2h elapsed (40%), 50% used -> paceRatio 1.25 -> exhaust (toZero=2h < 3h*0.95)
  // For tight without early exhaust: 3h elapsed (60%), 52% used? No, pace > 1.18 means used/elapsed > 1.18 => toZero < leftMs unless used < 6% or near boundary.
  // Actually with floor damping: 5h window, 10m elapsed (3.33%), 5.5% used (< 6% exhaust floor, >= 5% tight floor) -> tight!
  const tight = computeQuotaPacing(
    { window: '5h', remainingFraction: 0.945, pct: 95, resetMs: now + 290 * 60_000 },
    now
  );
  assert.ok(tight);
  assert.equal(tight.status, 'tight');
  assert.equal(tight.exhaustInMs, null);

  // Cold-start (< 3m elapsed) returns idle without wild extrapolation, while keeping tick inside [2, 98]
  const cold = computeQuotaPacing(
    { window: 'weekly', remainingFraction: 0.95, pct: 95, resetMs: now + (7 * DAY - 2 * 60_000) },
    now
  );
  // 2m elapsed on 7d is 99.98% time left (> 98% edge threshold) -> hidden
  assert.equal(cold, null);

  // Cold-start inside [2, 98]: 5h window, 2m elapsed -> 99.3% (> 98%) hidden; 7m elapsed with 0.3% used -> idle with tick
  const tinyUsed = computeQuotaPacing(
    { window: '5h', remainingFraction: 0.996, pct: 100, resetMs: now + 280 * 60_000 },
    now
  );
  assert.equal(tinyUsed, null); // >= 0.995 full guard

  // Disabled, full, empty, null reset, expired, and edge (<2% / >98%) all return null
  assert.equal(
    computeQuotaPacing({ window: '5h', remainingFraction: 0.5, pct: 50, resetMs: now + 2 * HOUR, disabled: true }, now),
    null
  );
  assert.equal(
    computeQuotaPacing({ window: '5h', remainingFraction: 1, pct: 100, resetMs: null }, now),
    null
  );
  assert.equal(
    computeQuotaPacing({ window: '5h', remainingFraction: 0, pct: 0, resetMs: now + 2 * HOUR }, now),
    null
  );
  assert.equal(
    computeQuotaPacing({ window: '5h', remainingFraction: 0.5, pct: 50, resetMs: now - 1000 }, now),
    null
  );
  assert.equal(
    computeQuotaPacing({ window: '5h', remainingFraction: 0.5, pct: 50, resetMs: now + 3 * 60_000 }, now),
    null // 1% time left < 2% edge guard
  );
  // Clock skew (resetMs > now + spanMs) clamps to 100% (> 98% edge guard) -> null
  assert.equal(
    computeQuotaPacing({ window: '5h', remainingFraction: 0.5, pct: 50, resetMs: now + 6 * HOUR }, now),
    null
  );
});

test('renderCardHtml renders pacing tick and tooltip only for eligible quota buckets', () => {
  const HOUR = 3600_000;
  const DAY = 24 * HOUR;
  const now = 1_700_000_000_000;
  const groups = parseQuotaSummary({
    groups: [
      {
        displayName: 'Gemini Models',
        buckets: [
          {
            window: '5h',
            remaining: { case: 'remainingFraction', value: 0.89 },
            resetTime: { seconds: Math.floor((now + 110 * 60_000) / 1000) },
          },
          {
            window: 'weekly',
            remaining: { case: 'remainingFraction', value: 0.43 },
            resetTime: { seconds: Math.floor((now + 6 * DAY + 2 * HOUR) / 1000) },
          },
        ],
      },
      {
        displayName: 'Claude and GPT Models',
        buckets: [
          { window: '5h', remaining: { case: 'remainingFraction', value: 1 } },
          { window: 'weekly', remaining: { case: 'remainingFraction', value: 1 } },
        ],
      },
    ],
  });

  const html = renderCardHtml(
    groups,
    0,
    'Gemini 4 Neon',
    null,
    DEFAULT_CONFIG,
    now,
    now,
    'idle',
    [],
    [],
    new Map()
  );

  // Two eligible Gemini buckets emit 2 pacing ticks; full Claude buckets emit 0
  const tickMatches = html.match(/agt-quota-pace-mark/g) ?? [];
  assert.equal(tickMatches.length, 2);
  assert.match(html, /--agt-pace-x:36\.7%/);
  assert.doesNotMatch(html, /agt-quota-pace-badge|节奏充裕|消耗偏快|消耗略快|刚起步/);
  assert.match(html, /剩余时间 37% · 剩余额度 89%/);
  assert.match(html, /预计剩 83%/);
  assert.match(html, /按当前均速约 16h 35m 后耗尽（早于重置）/);
  // Without quotaUsage loaded, no budget sub-rows are rendered
  assert.doesNotMatch(html, /agt-quota-budget/);
});

test('quota pool classification, window derivation, and budget projection enforce >=5% threshold', () => {
  const HOUR = 3600_000;
  const DAY = 24 * HOUR;
  const now = 1_764_700_000_000;
  const groups = parseQuotaSummary({
    groups: [
      {
        displayName: 'Gemini Models',
        description: 'Models within this group: Gemini 4 Neon, Gemini 4 Hydrogen',
        buckets: [
          {
            window: '5h',
            remaining: { case: 'remainingFraction', value: 0.9 },
            resetTime: { seconds: Math.floor((now + HOUR) / 1000) },
          },
          {
            window: 'weekly',
            remaining: { case: 'remainingFraction', value: 0.97 }, // 3% used (<5%)
            resetTime: { seconds: Math.floor((now + 6 * DAY) / 1000) },
          },
        ],
      },
      {
        displayName: 'Claude and GPT Models',
        description: 'Models within this group: Claude Opus 5.5, GPT-5',
        buckets: [
          { window: '5h', remaining: { case: 'remainingFraction', value: 1 } },
          {
            window: 'weekly',
            remaining: { case: 'remainingFraction', value: 0.81 },
            resetTime: { seconds: Math.floor((now + 6 * DAY) / 1000) },
          },
        ],
      },
    ],
  });

  assert.equal(classifyQuotaGroupPool(groups[0]), 'gemini');
  assert.equal(classifyQuotaGroupPool(groups[1]), 'third_party');
  assert.equal(doesModelMatchQuotaPool('gemini-4-neon', 'Gemini 4 Neon', 'gemini'), true);
  assert.equal(doesModelMatchQuotaPool('claude-opus-5-5', 'Claude Opus 5.5', 'gemini'), false);
  assert.equal(doesModelMatchQuotaPool('claude-opus-5-5', 'Claude Opus 5.5', 'third_party'), true);
  assert.equal(doesModelMatchQuotaPool('gpt-5', 'GPT-5', 'third_party'), true);

  const windows = buildQuotaUsageQueryWindows(groups, now);
  // Full Claude 5h bucket is excluded; 3 active buckets remain
  assert.equal(windows.length, 3);
  assert.equal(windows[0]?.pool, 'gemini');
  assert.equal(windows[0]?.key, buildQuotaBucketKey(groups[0], '5h'));
  assert.equal(windows[0]?.endMs, now);
  assert.equal(windows[0]?.startMs, (groups[0].fiveHour!.resetMs as number) - 5 * HOUR);

  // >=5% used projects full and remaining budget
  const est5h = computeQuotaBudgetEstimate(groups[0].fiveHour!, {
    requestCount: 781,
    totalTokens: 170_000_000,
    inputTokens: 5_700_000,
    outputTokens: 1_200_000,
    cacheReadTokens: 163_100_000,
    cacheWriteTokens: 0,
    estimatedCostUsd: 94.6,
    costSamples: 781,
    costEstimated: true,
    longContextRequests: 333,
  });
  assert.ok(est5h);
  assert.equal(est5h.canEstimateFull, true);
  assert.ok(Math.abs((est5h.estimatedFullUsd ?? 0) - 946) < 0.5);
  assert.ok(Math.abs((est5h.estimatedRemainingUsd ?? 0) - 851.4) < 0.5);

  // <5% used hides projected full capacity
  const estLow = computeQuotaBudgetEstimate(groups[0].weekly!, {
    requestCount: 140,
    totalTokens: 34_200_000,
    inputTokens: 1_000_000,
    outputTokens: 200_000,
    cacheReadTokens: 33_000_000,
    cacheWriteTokens: 0,
    estimatedCostUsd: 18.5,
    costSamples: 140,
    costEstimated: true,
    longContextRequests: 10,
  });
  assert.ok(estLow);
  assert.equal(estLow.canEstimateFull, false);
  assert.equal(estLow.estimatedFullUsd, null);

  // Render Plan A sub-rows and hover popover budget details
  const html = renderCardHtml(
    groups,
    0,
    'Gemini 4 Neon',
    null,
    DEFAULT_CONFIG,
    now,
    now,
    'idle',
    [],
    [],
    new Map(),
    null,
    undefined,
    true,
    {
      buckets: {
        [buildQuotaBucketKey(groups[0], '5h')]: {
          requestCount: 781,
          totalTokens: 170_000_000,
          inputTokens: 5_700_000,
          outputTokens: 1_200_000,
          cacheReadTokens: 163_100_000,
          cacheWriteTokens: 0,
          estimatedCostUsd: 94.6,
          costSamples: 781,
          costEstimated: true,
          longContextRequests: 333,
        },
        [buildQuotaBucketKey(groups[0], 'weekly')]: {
          requestCount: 140,
          totalTokens: 34_200_000,
          inputTokens: 1_000_000,
          outputTokens: 200_000,
          cacheReadTokens: 33_000_000,
          cacheWriteTokens: 0,
          estimatedCostUsd: 18.5,
          costSamples: 140,
          costEstimated: true,
          longContextRequests: 10,
        },
      },
      scannedDbCount: 2,
      updatedAtMs: now,
    }
  );
  assert.match(html, /已用 <b class="agt-quota-budget-val">≈\$94\.6<\/b>.*170M/);
  assert.match(html, /满额 <b class="agt-quota-budget-val">≈\$946<\/b>/);
  assert.match(html, /已用 &lt;5%，暂不推算满额/);
  assert.match(html, /本窗暂无消耗/);
  assert.match(html, /推算满额 \/ 剩余/);
  assert.match(html, /≈\$946（剩 ≈\$851）/);

  // Overflow model chip (+N) renders a vertical popover listing all models in the pool
  const manyModelGroups = parseQuotaSummary({
    groups: [
      {
        displayName: 'Gemini Models',
        description:
          'Models within this group: Gemini 4 Neon, Gemini 4 Carbon, Gemini 4 Hydrogen, Gemini 3.1 Pro, Gemini 3 Flash, Gemini 2.5 Pro',
        buckets: [{ window: '5h', remaining: { case: 'remainingFraction', value: 0.9 } }],
      },
    ],
  });
  const modelsHtml = renderCardHtml(
    manyModelGroups,
    0,
    'Gemini 4 Neon',
    null,
    DEFAULT_CONFIG,
    now,
    now,
    'idle',
    [],
    [],
    new Map()
  );
  assert.match(modelsHtml, /agt-quota-model-more-wrap/);
  assert.match(modelsHtml, /\+3<\/span>/);
  assert.match(modelsHtml, /共享模型 · 6/);
  const popItems = modelsHtml.match(/agt-quota-models-pop-item/g) ?? [];
  assert.equal(popItems.length, 6);
  assert.match(modelsHtml, /Gemini 2\.5 Pro<\/div>/);
});
