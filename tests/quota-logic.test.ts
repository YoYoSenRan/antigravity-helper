import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyQuotaLevel,
  cleanModelLabel,
  formatQuotaCountdown,
  formatQuotaResetClock,
  hasExpiredQuotaBucket,
  matchActiveQuotaGroupIndex,
  parseQuotaBucket,
  parseQuotaResetMs,
  parseQuotaSummary,
} from '../src/shared/quota-logic.ts';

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
