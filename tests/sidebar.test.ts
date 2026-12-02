import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractRunningFromStoreState,
  formatElapsedClock,
  isRunningSummary,
  parsePersistedRunStarts,
  parseProtobufTimestampMs,
  reconcileRunningStarts,
  serializePersistedRunStarts,
} from '../src/shared/sidebar.ts';

test('formatElapsedClock formats MM:SS below one hour and H:MM:SS at or above one hour', () => {
  assert.equal(formatElapsedClock(-5000), '00:00');
  assert.equal(formatElapsedClock(Number.NaN), '00:00');
  assert.equal(formatElapsedClock(0), '00:00');
  assert.equal(formatElapsedClock(999), '00:00');
  assert.equal(formatElapsedClock(5_000), '00:05');
  assert.equal(formatElapsedClock(59_999), '00:59');
  assert.equal(formatElapsedClock(60_000), '01:00');
  assert.equal(formatElapsedClock(192_000), '03:12');
  assert.equal(formatElapsedClock(3_599_000), '59:59');
  assert.equal(formatElapsedClock(3_600_000), '1:00:00');
  assert.equal(formatElapsedClock(3_792_000), '1:03:12');
  assert.equal(formatElapsedClock(45_296_000), '12:34:56');
});

test('parseProtobufTimestampMs handles protobuf objects, numbers, and ISO strings', () => {
  assert.equal(parseProtobufTimestampMs({ seconds: '1796201352', nanos: 500_000_000 }), 1796201352500);
  assert.equal(parseProtobufTimestampMs({ seconds: 1796201352, nanos: 0 }), 1796201352000);
  assert.equal(parseProtobufTimestampMs({ seconds: 1796201352n }), 1796201352000);
  assert.equal(parseProtobufTimestampMs(1796201352), 1796201352000);
  assert.equal(parseProtobufTimestampMs(1796201352500), 1796201352500);
  assert.equal(parseProtobufTimestampMs('1796201352'), 1796201352000);
  assert.equal(parseProtobufTimestampMs('2026-12-02T08:49:12.000Z'), Date.parse('2026-12-02T08:49:12.000Z'));
  assert.equal(parseProtobufTimestampMs(null), null);
  assert.equal(parseProtobufTimestampMs({}), null);
  assert.equal(parseProtobufTimestampMs({ seconds: '0' }), null);
  assert.equal(parseProtobufTimestampMs('not-a-date'), null);
});

test('extractRunningFromStoreState selects only status=2 summaries and active index entries', () => {
  assert.equal(isRunningSummary({ status: 2 }), true);
  assert.equal(isRunningSummary({ status: 1 }), false);
  assert.equal(isRunningSummary(null), false);

  const running = extractRunningFromStoreState({
    trajectorySummaries: {
      summaries: {
        'cid-idle': {
          status: 1,
          lastUserInputTime: { seconds: '1796200000', nanos: 0 },
        },
        'cid-running': {
          status: 2,
          lastUserInputTime: { seconds: '1796201352', nanos: 0 },
          lastModifiedTime: { seconds: '1796201400', nanos: 0 },
        },
      },
      indexes: {
        active: {
          'cid-running': true,
          'cid-index-only': true,
          'cid-inactive-flag': false,
        },
      },
    },
  });

  assert.equal(running.size, 2);
  assert.equal(running.has('cid-idle'), false);
  assert.deepEqual(running.get('cid-running'), {
    lastUserInputMs: 1796201352000,
    lastModifiedMs: 1796201400000,
  });
  assert.deepEqual(running.get('cid-index-only'), {
    lastUserInputMs: null,
    lastModifiedMs: null,
  });
});

test('reconcileRunningStarts handles initial hydration, live transitions, background wakes, and cleanup', () => {
  const now = 1_796_201_500_000;

  // Cold start: prefers persisted timestamp, then reasonable lastUserInputTime
  const cold = reconcileRunningStarts({
    running: new Map([
      ['cid-persisted', { lastUserInputMs: now - 300_000, lastModifiedMs: now - 1_000 }],
      ['cid-fresh-cold', { lastUserInputMs: now - 192_000, lastModifiedMs: now - 2_000 }],
      ['cid-stale-wake', { lastUserInputMs: now - 8 * 3_600_000, lastModifiedMs: now - 10_000 }],
    ]),
    currentStarts: new Map(),
    persistedStarts: new Map([['cid-persisted', now - 45_000]]),
    isInitialSync: true,
    nowMs: now,
  });
  assert.equal(cold.changed, true);
  assert.equal(cold.starts.get('cid-persisted'), now - 45_000);
  assert.equal(cold.starts.get('cid-fresh-cold'), now - 192_000);
  assert.equal(cold.starts.get('cid-stale-wake'), now - 10_000);

  // Live transition: user prompt within 15s aligns to lastUserInputMs; old input wakes start at nowMs
  const t2 = now + 20_000;
  const live = reconcileRunningStarts({
    running: new Map([
      ['cid-fresh-cold', { lastUserInputMs: now - 192_000, lastModifiedMs: t2 }],
      ['cid-new-prompt', { lastUserInputMs: t2 - 3_000, lastModifiedMs: t2 - 1_000 }],
      ['cid-bg-wake', { lastUserInputMs: t2 - 900_000, lastModifiedMs: t2 - 1_000 }],
    ]),
    currentStarts: cold.starts,
    isInitialSync: false,
    nowMs: t2,
  });
  assert.equal(live.changed, true);
  assert.equal(live.starts.has('cid-persisted'), false);
  assert.equal(live.starts.get('cid-fresh-cold'), now - 192_000);
  assert.equal(live.starts.get('cid-new-prompt'), t2 - 3_000);
  assert.equal(live.starts.get('cid-bg-wake'), t2);

  // Steady state produces changed = false
  const steady = reconcileRunningStarts({
    running: new Map([
      ['cid-fresh-cold', { lastUserInputMs: t2, lastModifiedMs: t2 + 1_000 }],
      ['cid-new-prompt', { lastUserInputMs: t2 - 3_000, lastModifiedMs: t2 + 1_000 }],
      ['cid-bg-wake', { lastUserInputMs: t2 - 900_000, lastModifiedMs: t2 + 1_000 }],
    ]),
    currentStarts: live.starts,
    isInitialSync: false,
    nowMs: t2 + 5_000,
  });
  assert.equal(steady.changed, false);
  assert.equal(steady.starts.get('cid-fresh-cold'), now - 192_000);
});

test('persisted run starts serialize cleanly and discard malformed or expired records', () => {
  const now = 1_796_201_500_000;
  const raw = serializePersistedRunStarts(
    new Map([
      ['cid-a', now - 12_000],
      ['cid-expired', now - 30 * 3_600_000],
    ])
  );
  const restored = parsePersistedRunStarts(raw, now);
  assert.equal(restored.size, 1);
  assert.equal(restored.get('cid-a'), now - 12_000);
  assert.equal(parsePersistedRunStarts('not-json', now).size, 0);
  assert.equal(parsePersistedRunStarts('[]', now).size, 0);
});
