import assert from 'node:assert/strict';
import test from 'node:test';
import { createQuotaPoller } from '../../src/runtime/features/toolbar/poller.ts';
import {
  formatTriggerAriaLabel,
  renderCardHtml,
  renderTriggerHtml,
} from '../../src/runtime/features/toolbar/render.ts';
import { DEFAULT_CONFIG } from '../../src/shared/core/config.ts';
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
  formatQuotaPct,
  formatQuotaResetClock,
  hasExpiredQuotaBucket,
  matchActiveQuotaGroupIndex,
  parseQuotaBucket,
  parseQuotaResetMs,
  parseQuotaSummary,
} from '../../src/shared/features/quota.ts';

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

  assert.equal(formatQuotaPct(0), '0%');
  assert.equal(formatQuotaPct(1), '100%');
  assert.equal(formatQuotaPct(0.99996), '99.99%');
  assert.equal(formatQuotaPct(0.9996), '99.96%');
  assert.equal(formatQuotaPct(0.00004), '0.01%');
  assert.equal(formatQuotaPct(0.0004), '0.04%');
  assert.equal(formatQuotaPct(0.9464), '94.64%');
  assert.equal(formatQuotaPct(0.946), '94.6%');
  assert.equal(formatQuotaPct(0.87), '87.0%');
  assert.equal(formatQuotaPct(0.0824), '8.24%');

  const triggerGroups = parseQuotaSummary({
    groups: [
      {
        displayName: 'Gemini Models',
        buckets: [
          { window: '5h', remaining: { case: 'remainingFraction', value: 0.8745 } },
          { window: 'weekly', remaining: { case: 'remainingFraction', value: 0.6 } },
        ],
      },
    ],
  });
  const triggerHtml = renderTriggerHtml(triggerGroups[0], null, false, 'zh');
  assert.match(triggerHtml, /7 天<\/span><span class="agt-toolbar-val"[^>]*>60\.0%<\/span>/);
  assert.match(triggerHtml, /5 小时<\/span><span class="agt-toolbar-val"[^>]*>87\.45%<\/span>/);
  const trigger7dIdx = triggerHtml.indexOf('7 天');
  const trigger5hIdx = triggerHtml.indexOf('5 小时');
  assert.ok(
    trigger7dIdx >= 0 && trigger5hIdx > trigger7dIdx,
    '7d quota should render before 5h quota in trigger pill'
  );
  assert.equal(
    formatTriggerAriaLabel(triggerGroups[0], null, null, 'zh'),
    'Gemini 额度 7 天 60.0%，5 小时 87.45%'
  );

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
  // Minute-boundary alignment: 22:34:40 -> next day 05:54:13 stays 7h 20m so wall clock matches 05:54
  const satLate = new Date(2026, 11, 12, 22, 34, 40).getTime();
  const sunMorning = new Date(2026, 11, 13, 5, 54, 13).getTime();
  assert.equal(formatQuotaCountdown(sunMorning, 0.03, satLate), '7h 20m');
  assert.equal(formatQuotaResetClock(sunMorning, 0.03, satLate, 'zh'), '明天 05:54');
  assert.equal(formatQuotaResetClock(sunMorning, 0.03, satLate, 'en'), 'Tomorrow 05:54');
  // Year-end rollover to next calendar day also resolves as Tomorrow
  const dec31Night = new Date(2026, 11, 31, 23, 20, 0).getTime();
  const jan1Early = new Date(2027, 0, 1, 2, 10, 0).getTime();
  assert.equal(formatQuotaResetClock(jan1Early, 0.5, dec31Night, 'zh'), '明天 02:10');
  assert.equal(formatQuotaResetClock(jan1Early, 0.5, dec31Night, 'en'), 'Tomorrow 02:10');

  const baseDay = new Date(2026, 11, 2, 13, 10, 0).getTime();
  const sameDayReset = new Date(2026, 11, 2, 15, 5, 0).getTime();
  const nextDayReset = new Date(2026, 11, 5, 17, 0, 0).getTime(); // Saturday (+3d)
  const nextWeekSameWeekday = new Date(2026, 11, 9, 12, 30, 0).getTime(); // Next Wednesday (6d 23h)
  const overWeekReset = new Date(2026, 11, 12, 17, 0, 0).getTime(); // +10d
  assert.equal(formatQuotaResetClock(null, 0.5, baseDay), '');
  assert.equal(formatQuotaResetClock(sameDayReset, 1, baseDay), '');
  assert.equal(formatQuotaResetClock(sameDayReset, 0.5, baseDay), '15:05');
  assert.equal(formatQuotaResetClock(nextDayReset, 0.5, baseDay), 'Sat 17:00');
  assert.equal(formatQuotaResetClock(nextDayReset, 0.5, baseDay, 'zh'), '周六 17:00');
  assert.equal(formatQuotaResetClock(nextWeekSameWeekday, 0.5, baseDay, 'zh'), '12/9 12:30');
  assert.equal(formatQuotaResetClock(overWeekReset, 0.5, baseDay), '12/12 17:00');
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
  assert.ok(steady.exhaustInMs !== null);
  assert.equal(formatQuotaDuration(steady.exhaustInMs), '1d 1h');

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

  // Mid-cycle tight with positive remaining: 5h window, 2h30m elapsed (50%), 46% used -> tight, 8% left
  const tight = computeQuotaPacing(
    { window: '5h', remainingFraction: 0.54, pct: 54, resetMs: now + 150 * 60_000 },
    now
  );
  assert.ok(tight);
  assert.equal(tight.status, 'tight');
  assert.equal(tight.projectedEndPct, 8);
  assert.ok(tight.exhaustInMs !== null && tight.exhaustInMs > tight.leftMs);
  assert.equal(formatQuotaDuration(tight.exhaustInMs), '2h 56m');

  // Mid-cycle razor-edge burn (1.00 <= paceRatio < 1.053): must be tight (not ok with 0%) and expose ETA before reset
  const razorEdge = computeQuotaPacing(
    { window: '5h', remainingFraction: 0.49, pct: 49, resetMs: now + 150 * 60_000 },
    now
  );
  assert.ok(razorEdge);
  assert.equal(razorEdge.status, 'tight');
  assert.equal(razorEdge.projectedEndPct, 0);
  assert.ok(razorEdge.exhaustInMs !== null && razorEdge.exhaustInMs <= razorEdge.leftMs);
  assert.equal(formatQuotaDuration(razorEdge.exhaustInMs), '2h 24m');

  // Post-reset cold-start on 7d window (3h34m elapsed, 2.15% used): returns idle instead of ok/0%
  const earlyReset7d = computeQuotaPacing(
    { window: 'weekly', remainingFraction: 0.9785, pct: 98, resetMs: now + (7 * DAY - 214 * 60_000) },
    now
  );
  assert.ok(earlyReset7d);
  assert.equal(earlyReset7d.status, 'idle');
  assert.equal(earlyReset7d.exhaustInMs, null);

  // Cold-start right after reset (< 3m elapsed or > 98% time left) returns idle instead of disappearing
  const cold = computeQuotaPacing(
    { window: 'weekly', remainingFraction: 0.95, pct: 95, resetMs: now + (7 * DAY - 2 * 60_000) },
    now
  );
  assert.ok(cold);
  assert.equal(cold.status, 'idle');
  assert.ok(cold.timeLeftPct > 98);

  // Slight clock skew (resetMs up to +2m over span) gracefully falls into idle
  const slightSkew = computeQuotaPacing(
    { window: '5h', remainingFraction: 0.97, pct: 97, resetMs: now + 5 * HOUR + 30_000 },
    now
  );
  assert.ok(slightSkew);
  assert.equal(slightSkew.status, 'idle');

  // Heavy burn early in 7d window (4h elapsed, 8% used) uses 12h damping floor -> exhaust in 5d 18h
  const earlyHeavy7d = computeQuotaPacing(
    { window: 'weekly', remainingFraction: 0.92, pct: 92, resetMs: now + (7 * DAY - 4 * HOUR) },
    now
  );
  assert.ok(earlyHeavy7d);
  assert.equal(earlyHeavy7d.status, 'exhaust');
  assert.ok(earlyHeavy7d.exhaustInMs !== null);
  assert.equal(formatQuotaDuration(earlyHeavy7d.exhaustInMs), '5d 18h');

  // Post-damping low usage (14h elapsed on 7d, 2.15% used) stays calm and positive
  const steadyLow7d = computeQuotaPacing(
    { window: 'weekly', remainingFraction: 0.9785, pct: 98, resetMs: now + (7 * DAY - 14 * HOUR) },
    now
  );
  assert.ok(steadyLow7d);
  assert.equal(steadyLow7d.status, 'ok');
  assert.equal(steadyLow7d.projectedEndPct, 74);

  // Full guard (>= 0.995) returns null
  const tinyUsed = computeQuotaPacing(
    { window: '5h', remainingFraction: 0.996, pct: 100, resetMs: now + 280 * 60_000 },
    now
  );
  assert.equal(tinyUsed, null);

  // Invariant: status === 'ok' must never report projectedEndPct <= 0 across any valid point
  for (const win of ['5h', 'weekly'] as const) {
    const span = win === '5h' ? 5 * HOUR : 7 * DAY;
    for (const fracElapsed of [0.005, 0.02, 0.03, 0.06, 0.1, 0.25, 0.5, 0.75, 0.95]) {
      for (const used of [0.01, 0.02, 0.04, 0.05, 0.06, 0.1, 0.3, 0.5, 0.51, 0.8, 0.95]) {
        const res = computeQuotaPacing(
          { window: win, remainingFraction: 1 - used, pct: Math.round((1 - used) * 100), resetMs: now + span * (1 - fracElapsed) },
          now
        );
        if (res && res.status === 'ok') {
          assert.ok(
            res.projectedEndPct > 0,
            `Unexpected ok with 0% projected end for ${win} elapsed=${fracElapsed} used=${used}`
          );
        }
      }
    }
  }

  // Disabled, full, empty, null reset, expired, imminent (<2%), and severe clock skew all return null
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
  // Severe clock skew (resetMs > now + spanMs + 2m) -> null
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
    { ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: false } },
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
  assert.match(html, /Time left 37%\u2003Quota left 89\.0%/);
  assert.match(html, /Lasts at current pace<\/span><span class="agt-pop-pill" data-tone="ok">Est\. 83% at reset<\/span>/);
  assert.match(html, /in ~1d 1h<\/span>/);
  assert.match(html, /Est\. runout at pace<\/span><span class="agt-pop-pill" data-tone="err">5d 9h early<\/span>/);
  assert.match(html, /in ~16h 35m<\/span>/);
  assert.match(html, /runs out before reset/);
  assert.match(html, /Avg burn<\/div><div class="agt-pop-cv">62\.2%\/d<\/div>/);
  assert.doesNotMatch(html, /[\u4e00-\u9fff]/);
  // Without quotaUsage loaded, no budget sub-rows are rendered
  assert.doesNotMatch(html, /agt-quota-budget/);

  const zhHtml = renderCardHtml(
    groups,
    0,
    'Gemini 4 Neon',
    null,
    { ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: true } },
    now,
    now,
    'idle',
    [],
    [],
    new Map()
  );
  assert.match(zhHtml, /剩余时间 37%\u2003剩余额度 89\.0%/);
  assert.match(zhHtml, /按当前速度可用至<\/span><span class="agt-pop-pill" data-tone="ok">重置预计剩余 83%<\/span>/);
  assert.match(zhHtml, /约 1d 1h 后<\/span>/);
  assert.match(zhHtml, /按当前速度预计用完<\/span><span class="agt-pop-pill" data-tone="err">早用完 5d 9h<\/span>/);
  assert.match(zhHtml, /约 16h 35m 后<\/span>/);
  assert.match(zhHtml, /平均消耗<\/div><div class="agt-pop-cv">62\.2%\/天<\/div>/);
});

test('renderCardHtml renders cold-start idle, tight depletion clock, ultra-slow cap, and razor-edge ETA', () => {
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
            remaining: { case: 'remainingFraction', value: 0.49 },
            resetTime: { seconds: Math.floor((now + 150 * 60_000) / 1000) },
          },
          {
            window: 'weekly',
            remaining: { case: 'remainingFraction', value: 0.9785 },
            resetTime: { seconds: Math.floor((now + (7 * DAY - 60 * 60_000)) / 1000) },
          },
        ],
      },
      {
        displayName: 'Claude Models',
        buckets: [
          {
            window: 'weekly',
            remaining: { case: 'remainingFraction', value: 0.5541 },
            resetTime: { seconds: Math.floor((now + (3 * DAY + 19 * HOUR)) / 1000) },
          },
          {
            window: '5h',
            remaining: { case: 'remainingFraction', value: 0.9785 },
            resetTime: { seconds: Math.floor((now + (5 * HOUR - 30 * 60_000)) / 1000) },
          },
        ],
      },
    ],
  });

  const zhHtml = renderCardHtml(
    groups,
    0,
    'Gemini 4 Neon',
    null,
    { ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: true } },
    now,
    now,
    'idle',
    [],
    [],
    new Map()
  );
  assert.match(zhHtml, /--agt-pace-x:98\.0%/);
  assert.match(zhHtml, /剩余时间 99%\u2003剩余额度 97\.85%/);
  assert.match(zhHtml, /耗尽时间预估<\/span><span class="agt-pop-pill" data-tone="muted">周期刚开始<\/span>/);
  assert.match(zhHtml, /暂不预估<\/b>/);
  assert.match(zhHtml, /按当前速度预计用完<\/span><span class="agt-pop-pill" data-tone="warn">早用完 5m<\/span>/);
  assert.match(zhHtml, /约 2h 24m 后<\/span>/);
  assert.match(zhHtml, /按当前速度可用至<\/span><span class="agt-pop-pill" data-tone="warn">余量约 4h 41m<\/span>/);
  assert.match(zhHtml, /约 3d 23h 后<\/span>/);
  assert.match(zhHtml, /重置（3d 19h 后），届时预计仅剩 3%/);
  assert.match(zhHtml, /<span class="agt-quota-meter-meta">3d 19h\u2003[^（<]+<\/span>/);
  assert.doesNotMatch(zhHtml, /<span class="agt-quota-meter-meta">[^<]*）<\/span>/);
  assert.doesNotMatch(zhHtml, /预计剩余 0%|预计仅剩 0%/);

  const enHtml = renderCardHtml(
    groups,
    0,
    'Gemini 4 Neon',
    null,
    { ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: false } },
    now,
    now,
    'idle',
    [],
    [],
    new Map()
  );
  assert.match(enHtml, /Runout estimate<\/span><span class="agt-pop-pill" data-tone="muted">Window started<\/span>/);
  assert.match(enHtml, /Too early to project<\/b>/);
  assert.match(enHtml, /Est\. runout at pace<\/span><span class="agt-pop-pill" data-tone="warn">5m early<\/span>/);
  assert.match(enHtml, /in ~2h 24m<\/span>/);
  assert.match(enHtml, /Lasts at current pace<\/span><span class="agt-pop-pill" data-tone="warn">\+4h 41m margin<\/span>/);
  assert.match(enHtml, /in ~3d 23h<\/span>/);
  assert.doesNotMatch(enHtml, /est\. 0% left|~0% left/);

  // Ultra-slow burn (>14d on weekly) caps gracefully without nonsensical far-future dates
  const slowGroups = parseQuotaSummary({
    groups: [
      {
        displayName: 'Gemini Models',
        buckets: [
          {
            window: 'weekly',
            remaining: { case: 'remainingFraction', value: 0.9785 },
            resetTime: { seconds: Math.floor((now + (7 * DAY - 14 * HOUR)) / 1000) },
          },
        ],
      },
    ],
  });
  const slowZh = renderCardHtml(
    slowGroups,
    0,
    'Gemini 4 Neon',
    null,
    { ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: true } },
    now,
    now,
    'idle',
    [],
    [],
    new Map()
  );
  assert.match(slowZh, /超过 14 天<\/b><span class="agt-pop-hero-meta">远超本周期<\/span>/);
  const slowEn = renderCardHtml(
    slowGroups,
    0,
    'Gemini 4 Neon',
    null,
    { ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: false } },
    now,
    now,
    'idle',
    [],
    [],
    new Map()
  );
  assert.match(slowEn, /&gt;14d<\/b><span class="agt-pop-hero-meta">well past reset<\/span>/);
});

test('quota pool classification, window derivation, progressive calibration, and post-switch rendering', () => {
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
            remaining: { case: 'remainingFraction', value: 0.999 }, // 0.1% used (<0.2% min threshold)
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
  // Full Claude 5h bucket (100%) is excluded; 3 active buckets remain (including 99.9% weekly)
  assert.equal(windows.length, 3);
  assert.equal(windows[0]?.pool, 'gemini');
  assert.equal(windows[0]?.key, buildQuotaBucketKey(groups[0], '5h'));
  assert.equal(windows[0]?.endMs, now);
  assert.equal(windows[0]?.startMs, (groups[0].fiveHour!.resetMs as number) - 5 * HOUR);
  assert.equal(windows[0]?.remainingFraction, 0.9);
  assert.equal(windows[0]?.resetMs, groups[0].fiveHour!.resetMs);

  // >=1.5% used projects stable full and remaining budget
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
  assert.equal(est5h.preliminary, false);
  assert.ok(Math.abs((est5h.estimatedFullUsd ?? 0) - 946) < 0.5);
  assert.ok(Math.abs((est5h.estimatedRemainingUsd ?? 0) - 851.4) < 0.5);

  // <0.2% used hides projected full capacity
  const estLow = computeQuotaBudgetEstimate(groups[0].weekly!, {
    requestCount: 5,
    totalTokens: 3_200_000,
    inputTokens: 100_000,
    outputTokens: 20_000,
    cacheReadTokens: 3_080_000,
    cacheWriteTokens: 0,
    estimatedCostUsd: 1.85,
    costSamples: 5,
    costEstimated: true,
    longContextRequests: 0,
  });
  assert.ok(estLow);
  assert.equal(estLow.canEstimateFull, false);
  assert.equal(estLow.estimatedFullUsd, null);

  // <3 samples hides projected full capacity even if drop >=0.2% (guards small pools like Claude)
  const estFewSamples = computeQuotaBudgetEstimate(groups[1].weekly!, {
    requestCount: 2,
    totalTokens: 500_000,
    inputTokens: 50_000,
    outputTokens: 10_000,
    cacheReadTokens: 440_000,
    cacheWriteTokens: 0,
    estimatedCostUsd: 0.4,
    costSamples: 2,
    costEstimated: true,
    longContextRequests: 0,
    calibrationMode: 'incremental',
    calibratedUsedFraction: 0.006,
    calibratedCostUsd: 0.4,
    calibratedTokens: 500_000,
    calibratedSamples: 2,
  });
  assert.ok(estFewSamples);
  assert.equal(estFewSamples.canEstimateFull, false);

  // Post-switch incremental calibration (>=0.2% drop, >=3 samples) -> preliminary (<1.5%)
  const estIncPrelim = computeQuotaBudgetEstimate(groups[1].weekly!, {
    requestCount: 14,
    totalTokens: 3_000_000,
    inputTokens: 300_000,
    outputTokens: 60_000,
    cacheReadTokens: 2_640_000,
    cacheWriteTokens: 0,
    estimatedCostUsd: 3.6,
    costSamples: 14,
    costEstimated: true,
    longContextRequests: 0,
    calibrationMode: 'incremental',
    calibratedUsedFraction: 0.004,
    calibratedCostUsd: 3.2,
    calibratedTokens: 2_800_000,
    calibratedSamples: 12,
  });
  assert.ok(estIncPrelim);
  assert.equal(estIncPrelim.canEstimateFull, true);
  assert.equal(estIncPrelim.preliminary, true);
  assert.equal(estIncPrelim.incremental, true);
  assert.equal(estIncPrelim.calibratedDropPct, 0.4);
  assert.equal(estIncPrelim.requestCount, 12);
  assert.ok(Math.abs((estIncPrelim.estimatedFullUsd ?? 0) - 800) < 0.5);
  assert.ok(Math.abs((estIncPrelim.estimatedRemainingUsd ?? 0) - 648) < 0.5);
  assert.ok(Math.abs(estIncPrelim.spentUsd - 152) < 0.5);

  // Render Plan A sub-rows and hover popover budget details (EN)
  const enConfig = { ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: false } };
  const html = renderCardHtml(
    groups,
    0,
    'Gemini 4 Neon',
    null,
    enConfig,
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
          requestCount: 5,
          totalTokens: 3_200_000,
          inputTokens: 100_000,
          outputTokens: 20_000,
          cacheReadTokens: 3_080_000,
          cacheWriteTokens: 0,
          estimatedCostUsd: 1.85,
          costSamples: 5,
          costEstimated: true,
          longContextRequests: 0,
        },
      },
      scannedDbCount: 2,
      updatedAtMs: now,
    }
  );
  assert.match(html, /Used <b class="agt-quota-budget-val"[^>]*>≈\$94\.60<\/b>.*170M/);
  assert.match(html, /Full <b class="agt-quota-budget-val"[^>]*>≈\$946\.0<\/b>/);
  assert.match(html, /Calibrating with usage/);
  assert.match(html, /No usage in window/);
  assert.match(html, /Est\. left \/ full<\/div><div class="agt-pop-cv">≈\$851\.4<span class="agt-pop-cv-muted"> \/ ≈\$946\.0<\/span><\/div><div class="agt-pop-cs">~1\.53B left<\/div>/);
  assert.match(html, /Avg burn<\/div><div class="agt-pop-cv">≈\$23\.65\/h<\/div><div class="agt-pop-cs">2\.5%\/h\u2003781 reqs<\/div>/);
  assert.doesNotMatch(html, /[\u4e00-\u9fff]/);

  // Render Chinese post-switch waiting and preliminary incremental states
  const zhSwitchHtml = renderCardHtml(
    groups,
    0,
    'Gemini 4 Neon',
    null,
    { ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: true } },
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
          requestCount: 0,
          totalTokens: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          estimatedCostUsd: 0,
          costSamples: 0,
          costEstimated: false,
          longContextRequests: 0,
          calibrationMode: 'incremental',
          calibratedUsedFraction: 0,
          calibratedCostUsd: 0,
          calibratedTokens: 0,
          calibratedSamples: 0,
        },
        [buildQuotaBucketKey(groups[1], 'weekly')]: {
          requestCount: 14,
          totalTokens: 3_000_000,
          inputTokens: 300_000,
          outputTokens: 60_000,
          cacheReadTokens: 2_640_000,
          cacheWriteTokens: 0,
          estimatedCostUsd: 3.6,
          costSamples: 14,
          costEstimated: true,
          longContextRequests: 0,
          calibrationMode: 'incremental',
          calibratedUsedFraction: 0.004,
          calibratedCostUsd: 3.2,
          calibratedTokens: 2_800_000,
          calibratedSamples: 12,
        },
      },
      scannedDbCount: 2,
      updatedAtMs: now,
    }
  );
  assert.match(zhSwitchHtml, /切号后等待新消耗校准/);
  assert.match(zhSwitchHtml, /切号后已隔离旧账号记录，使用几次后自动校准/);
  assert.match(zhSwitchHtml, /推算已用 <b class="agt-quota-budget-val"[^>]*>≈\$152\.0<\/b>/);
  assert.match(zhSwitchHtml, /初估满额 <b class="agt-quota-budget-val"[^>]*>≈\$800\.0<\/b>/);
  assert.match(zhSwitchHtml, /实测 12 次/);
  assert.match(zhSwitchHtml, /按切号后新增 0\.4% 实测初估，继续使用会更准/);

  // Overflow model chip (+N) renders unified popover listing all models and highlighting active model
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
    enConfig,
    now,
    now,
    'idle',
    [],
    [],
    new Map()
  );
  assert.match(modelsHtml, /agt-quota-model-more-wrap/);
  assert.match(modelsHtml, /\+3<\/span>/);
  assert.match(modelsHtml, /Shared quota pool<\/span><span class="agt-pop-pill" data-tone="muted">6 models<\/span>/);
  assert.match(modelsHtml, /agt-quota-models-pop-item" data-active="true">.*Gemini 4 Neon.*Active<\/span>/);
  assert.doesNotMatch(modelsHtml, /[\u4e00-\u9fff]/);
  const popItems = modelsHtml.match(/agt-quota-models-pop-item/g) ?? [];
  assert.equal(popItems.length, 6);
  assert.match(modelsHtml, /Gemini 2\.5 Pro<\/span>/);

  const modelsHtmlZh = renderCardHtml(
    manyModelGroups,
    0,
    'Gemini 4 Neon',
    null,
    { ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: true } },
    now,
    now,
    'idle',
    [],
    [],
    new Map()
  );
  assert.match(modelsHtmlZh, /共享同一额度池<\/span><span class="agt-pop-pill" data-tone="muted">6 个模型<\/span>/);
  assert.match(modelsHtmlZh, /agt-quota-models-pop-item" data-active="true">.*Gemini 4 Neon.*当前<\/span>/);
});

test('createQuotaPoller backs off on errors, deduplicates wake bursts, and caps expired-bucket retries', async () => {
  const g = globalThis as Record<string, unknown>;
  const prevDoc = g.document;
  const prevWin = g.window;
  const prevStorage = g.localStorage;
  const prevStorageClass = g.Storage;

  const storageMap = new Map<string, string>();
  class MockStorage {
    getItem(k: string) {
      return storageMap.get(k) ?? null;
    }
    setItem(k: string, v: string) {
      storageMap.set(k, String(v));
    }
  }
  const mockStorage = new MockStorage();

  let fetchCalls: boolean[] = [];
  let behavior: 'reject' | 'expired' = 'reject';
  const expiredResetSec = Math.floor((Date.now() - 60_000) / 1000);
  const mockSvc = {
    retrieveUserQuotaSummary: async (force?: boolean) => {
      fetchCalls.push(Boolean(force));
      if (behavior === 'reject') {
        throw new Error('upstream 503');
      }
      return {
        groups: [
          {
            displayName: 'Gemini Models',
            buckets: [
              {
                window: '5h',
                remaining: { case: 'remainingFraction', value: 0.5 },
                resetTime: { seconds: expiredResetSec },
              },
            ],
          },
        ],
      };
    },
  };

  const fakeAnchor = {
    __reactFiber$test: {
      memoizedProps: { value: { core: { cloudCodeService: mockSvc } } },
    },
  };

  g.Storage = MockStorage;
  g.localStorage = mockStorage;
  g.document = {
    hidden: false,
    querySelector: () => fakeAnchor,
  };
  g.window = {
    setTimeout: (fn: (...args: unknown[]) => void, ms?: number) => setTimeout(fn, ms) as unknown as number,
    clearTimeout: (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
  };

  let disposed = false;
  const poller = createQuotaPoller({
    isDisposed: () => disposed,
    onDataChange: () => {},
    onLiveSyncStatus: () => {},
  });

  try {
    // 1. Failing fetch activates backoff so repeated ensureInitialFetch / onTick calls do not hammer the host API
    poller.ensureInitialFetch();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(fetchCalls.length, 1);

    poller.ensureInitialFetch();
    poller.onTick();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(fetchCalls.length, 1);

    // 2. Wake burst (visibilitychange + focus within WAKE_DEDUP_MS) is deduplicated
    poller.dispose();
    disposed = false;
    fetchCalls = [];
    storageMap.clear();
    behavior = 'expired';

    const poller2 = createQuotaPoller({
      isDisposed: () => disposed,
      onDataChange: () => {},
      onLiveSyncStatus: () => {},
    });
    try {
      poller2.onWake(true);
      poller2.onWake(true);
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(fetchCalls.length, 1);
      assert.equal(poller2.getGroups()?.length, 1);
    } finally {
      disposed = true;
      poller2.dispose();
    }
    // 3. Account-switch resetMs jump on a non-forced response triggers immediate force=true anchor fetch
    disposed = false;
    fetchCalls = [];
    storageMap.clear();
    const nowSec = Math.floor(Date.now() / 1000);
    let activeResetSec = nowSec + 3 * 86_400;
    const switchSvc = {
      retrieveUserQuotaSummary: async (force?: boolean) => {
        fetchCalls.push(Boolean(force));
        return {
          groups: [
            {
              displayName: 'Gemini Models',
              buckets: [
                {
                  window: 'weekly',
                  remaining: { case: 'remainingFraction', value: 0.45 },
                  resetTime: { seconds: activeResetSec },
                },
              ],
            },
          ],
        };
      },
    };
    (fakeAnchor.__reactFiber$test.memoizedProps.value.core as { cloudCodeService: typeof switchSvc }).cloudCodeService =
      switchSvc;
    const poller3 = createQuotaPoller({
      isDisposed: () => disposed,
      onDataChange: () => {},
      onLiveSyncStatus: () => {},
    });
    try {
      poller3.ensureInitialFetch();
      await new Promise((r) => setTimeout(r, 20));
      assert.deepEqual(fetchCalls, [false]);
      assert.equal(poller3.getLastFreshFetchAt(), 0);

      // Simulate host-triggered cached call after switching to another account with a different weekly reset time
      activeResetSec = nowSec + 5 * 86_400;
      await switchSvc.retrieveUserQuotaSummary(false);
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(fetchCalls[fetchCalls.length - 1], true, 'account switch discontinuity should trigger fresh force=true fetch');
      assert.ok(poller3.getLastFreshFetchAt() > 0);
    } finally {
      disposed = true;
      poller3.dispose();
    }
  } finally {
    disposed = true;
    poller.dispose();
    if (prevDoc === undefined) delete g.document;
    else g.document = prevDoc;
    if (prevWin === undefined) delete g.window;
    else g.window = prevWin;
    if (prevStorage === undefined) delete g.localStorage;
    else g.localStorage = prevStorage;
    if (prevStorageClass === undefined) delete g.Storage;
    else g.Storage = prevStorageClass;
  }
});

test('renderCardHtml emits active pool, pace status, imminent reset, cache quality, and compaction dot markers', () => {
  const HOUR = 3600_000;
  const DAY = 24 * HOUR;
  const now = 1_764_700_000_000;
  const groups = parseQuotaSummary({
    groups: [
      {
        displayName: 'Gemini Models',
        buckets: [
          {
            window: '5h',
            remaining: { case: 'remainingFraction', value: 0.75 },
            resetTime: { seconds: Math.floor((now + 12 * 60_000) / 1000) }, // 12m -> imminent
          },
          {
            window: 'weekly',
            remaining: { case: 'remainingFraction', value: 0.43 },
            resetTime: { seconds: Math.floor((now + 6 * DAY + 2 * HOUR) / 1000) }, // exhaust pace
          },
        ],
      },
      {
        displayName: 'Claude Models',
        buckets: [
          { window: '5h', remaining: { case: 'remainingFraction', value: 1 } },
          {
            window: 'weekly',
            remaining: { case: 'remainingFraction', value: 0.85 },
            resetTime: { seconds: Math.floor((now + 4 * DAY) / 1000) }, // ok pace
          },
        ],
      },
    ],
  });

  const html = renderCardHtml(
    groups,
    0,
    'Gemini 4 Neon',
    {
      usedTokens: 34_800,
      maxTokens: 512_000,
      remainingTokens: 477_200,
      pct: 7,
      pctExact: 6.79,
      level: 'ok',
      compacted: true,
      compactionCount: 10,
      compactedSinceLastCall: true,
      categories: [
        { key: 'chat', label: '对话', tokens: 7_100, items: [] },
        { key: 'tools', label: '工具/MCP', tokens: 12_800, items: [] },
      ],
      perf: {
        scope: 'session',
        latestTps: 127,
        avgTps: 131,
        avgTtftSec: 9.6,
        rateSamples: 12,
        cacheHitRate: 0.9743,
        cacheReadTokens: 97_430,
        totalInputTokens: 100_000,
        uncachedInputTokens: 2_570,
        cacheWriteTokens: 0,
        cacheRequests: 12,
        cacheWarn: false,
      },
    },
    DEFAULT_CONFIG,
    now,
    now,
    'idle',
    [],
    [],
    new Map()
  );

  assert.match(html, /agt-quota-col agt-quota-col-left" data-active="true"/);
  assert.match(html, /agt-quota-col agt-quota-col-right" data-active="false"/);
  const meter7dIdx = html.indexOf('7 天窗口');
  const meter5hIdx = html.indexOf('5 小时窗口');
  assert.ok(
    meter7dIdx >= 0 && meter5hIdx > meter7dIdx,
    '7d meter should render before 5h meter in quota card'
  );
  assert.match(html, /agt-quota-pace-mark" data-pace="exhaust"/);
  assert.match(html, /agt-quota-pace-mark" data-pace="ok"/);
  assert.match(html, /agt-quota-meter-meta" data-imminent="true">12m/);
  assert.match(html, /data-perf-kind="cache" data-good="true"/);
  assert.match(html, /agt-ctx-pending-note"><span class="agt-ctx-pending-dot"/);
});
