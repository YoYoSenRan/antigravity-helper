import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  applyPrivacyMaskAttrs,
  CONVERSATION_MASK_ATTR,
  mountPrivacyMask,
  PROJECT_MASK_ATTR,
} from '../../src/runtime/features/sidebar/index.ts';
import {
  extractLastViewedMs,
  extractRunningFromStoreState,
  extractSummaryModifiedMap,
  formatElapsedClock,
  isRunningSummary,
  parsePersistedCompletedRuns,
  parsePersistedRunStarts,
  parseProtobufTimestampMs,
  reconcileRunningStarts,
  serializePersistedCompletedRuns,
  serializePersistedRunStarts,
} from '../../src/shared/features/sidebar.ts';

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

test('extractRunningFromStoreState, extractSummaryModifiedMap, and extractLastViewedMs read store slices', () => {
  assert.equal(isRunningSummary({ status: 2 }), true);
  assert.equal(isRunningSummary({ status: 1 }), false);
  assert.equal(isRunningSummary(null), false);

  const storeState = {
    conversation: {
      localLastViewedTimes: {
        'cid-idle': 1796201433.717,
      },
    },
    trajectorySummaries: {
      summaries: {
        'cid-idle': {
          status: 1,
          lastUserInputTime: { seconds: '1796200000', nanos: 0 },
          lastModifiedTime: { seconds: '1796200120', nanos: 0 },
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
  };

  const running = extractRunningFromStoreState(storeState);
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

  const modifiedMap = extractSummaryModifiedMap(storeState, ['cid-idle', 'cid-missing']);
  assert.equal(modifiedMap.get('cid-idle'), 1796200120000);
  assert.equal(modifiedMap.has('cid-missing'), false);

  assert.equal(extractLastViewedMs(storeState, 'cid-idle'), 1796201433717);
  assert.equal(extractLastViewedMs(storeState, 'cid-running'), null);
});

test('reconcileRunningStarts handles hydration, live transitions, completion freezing, and resume clearing', () => {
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
  assert.equal(cold.completedChanged, false);
  assert.equal(cold.starts.get('cid-persisted'), now - 45_000);
  assert.equal(cold.starts.get('cid-fresh-cold'), now - 192_000);
  assert.equal(cold.starts.get('cid-stale-wake'), now - 10_000);

  // Live transition: cid-persisted finishes -> freezes duration; cid-stale-wake finishes with lag -> uses lastModifiedMs
  const t2 = now + 20_000;
  const live = reconcileRunningStarts({
    running: new Map([
      ['cid-fresh-cold', { lastUserInputMs: now - 192_000, lastModifiedMs: t2 }],
      ['cid-new-prompt', { lastUserInputMs: t2 - 3_000, lastModifiedMs: t2 - 1_000 }],
      ['cid-bg-wake', { lastUserInputMs: t2 - 900_000, lastModifiedMs: t2 - 1_000 }],
    ]),
    currentStarts: cold.starts,
    currentCompleted: cold.completed,
    summaryModifiedMs: new Map([
      ['cid-persisted', t2 - 1_000], // within 5s lag -> keeps seamless nowMs - startMs (65s)
      ['cid-stale-wake', now + 5_000], // 15s lag -> uses lastModifiedMs - startMs (15s)
    ]),
    isInitialSync: false,
    nowMs: t2,
  });
  assert.equal(live.changed, true);
  assert.equal(live.completedChanged, true);
  assert.equal(live.starts.has('cid-persisted'), false);
  assert.equal(live.starts.get('cid-fresh-cold'), now - 192_000);
  assert.equal(live.starts.get('cid-new-prompt'), t2 - 3_000);
  assert.equal(live.starts.get('cid-bg-wake'), t2);
  assert.deepEqual(live.completed.get('cid-persisted'), {
    durationMs: 65_000,
    completedAtMs: t2,
  });
  assert.deepEqual(live.completed.get('cid-stale-wake'), {
    durationMs: 15_000,
    completedAtMs: t2,
  });

  // Resuming cid-persisted clears its frozen completed duration
  const t3 = t2 + 10_000;
  const resumed = reconcileRunningStarts({
    running: new Map([
      ['cid-fresh-cold', { lastUserInputMs: now - 192_000, lastModifiedMs: t3 }],
      ['cid-new-prompt', { lastUserInputMs: t2 - 3_000, lastModifiedMs: t3 }],
      ['cid-bg-wake', { lastUserInputMs: t2 - 900_000, lastModifiedMs: t3 }],
      ['cid-persisted', { lastUserInputMs: t3 - 1_000, lastModifiedMs: t3 }],
    ]),
    currentStarts: live.starts,
    currentCompleted: live.completed,
    isInitialSync: false,
    nowMs: t3,
  });
  assert.equal(resumed.completedChanged, true);
  assert.equal(resumed.completed.has('cid-persisted'), false);
  assert.equal(resumed.completed.has('cid-stale-wake'), true);
  assert.equal(resumed.starts.get('cid-persisted'), t3 - 1_000);

  // Steady state produces changed = false and completedChanged = false
  const steady = reconcileRunningStarts({
    running: new Map([
      ['cid-fresh-cold', { lastUserInputMs: t3, lastModifiedMs: t3 + 1_000 }],
      ['cid-new-prompt', { lastUserInputMs: t2 - 3_000, lastModifiedMs: t3 + 1_000 }],
      ['cid-bg-wake', { lastUserInputMs: t2 - 900_000, lastModifiedMs: t3 + 1_000 }],
      ['cid-persisted', { lastUserInputMs: t3 - 1_000, lastModifiedMs: t3 + 1_000 }],
    ]),
    currentStarts: resumed.starts,
    currentCompleted: resumed.completed,
    isInitialSync: false,
    nowMs: t3 + 5_000,
  });
  assert.equal(steady.changed, false);
  assert.equal(steady.completedChanged, false);
});

test('persisted run starts and completed durations serialize cleanly and discard malformed or expired records', () => {
  const now = 1_796_201_500_000;
  const rawStarts = serializePersistedRunStarts(
    new Map([
      ['cid-a', now - 12_000],
      ['cid-expired', now - 30 * 3_600_000],
    ])
  );
  const restoredStarts = parsePersistedRunStarts(rawStarts, now);
  assert.equal(restoredStarts.size, 1);
  assert.equal(restoredStarts.get('cid-a'), now - 12_000);
  assert.equal(parsePersistedRunStarts('not-json', now).size, 0);
  assert.equal(parsePersistedRunStarts('[]', now).size, 0);

  const rawCompleted = serializePersistedCompletedRuns(
    new Map([
      ['cid-done', { durationMs: 192_000, completedAtMs: now - 30_000 }],
      ['cid-old', { durationMs: 60_000, completedAtMs: now - 30 * 3_600_000 }],
    ])
  );
  const restoredCompleted = parsePersistedCompletedRuns(rawCompleted, now);
  assert.equal(restoredCompleted.size, 1);
  assert.deepEqual(restoredCompleted.get('cid-done'), {
    durationMs: 192_000,
    completedAtMs: now - 30_000,
  });
  assert.equal(parsePersistedCompletedRuns('{"bad":true}', now).size, 0);
  assert.equal(parsePersistedCompletedRuns('not-json', now).size, 0);
});

test('mountPrivacyMask toggles project and conversation mask attributes independently and cleans up on dispose', () => {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const attrs = new Map<string, string>();
  const mockRoot = {
    setAttribute(k: string, v: string) {
      attrs.set(k, v);
    },
    removeAttribute(k: string) {
      attrs.delete(k);
    },
    getAttribute(k: string) {
      return attrs.get(k) ?? null;
    },
  };
  (globalThis as Record<string, unknown>).document = { documentElement: mockRoot };

  try {
    const disposeProjectsOnly = mountPrivacyMask({
      maskProjectNames: true,
      maskConversationTitles: false,
    });
    assert.equal(mockRoot.getAttribute(PROJECT_MASK_ATTR), 'true');
    assert.equal(mockRoot.getAttribute(CONVERSATION_MASK_ATTR), null);
    disposeProjectsOnly();
    assert.equal(mockRoot.getAttribute(PROJECT_MASK_ATTR), null);
    assert.equal(mockRoot.getAttribute(CONVERSATION_MASK_ATTR), null);

    const disposeConversationsOnly = mountPrivacyMask({
      maskProjectNames: false,
      maskConversationTitles: true,
    });
    assert.equal(mockRoot.getAttribute(PROJECT_MASK_ATTR), null);
    assert.equal(mockRoot.getAttribute(CONVERSATION_MASK_ATTR), 'true');

    applyPrivacyMaskAttrs({ maskProjectNames: true, maskConversationTitles: true });
    assert.equal(mockRoot.getAttribute(PROJECT_MASK_ATTR), 'true');
    assert.equal(mockRoot.getAttribute(CONVERSATION_MASK_ATTR), 'true');

    disposeConversationsOnly();
    assert.equal(mockRoot.getAttribute(PROJECT_MASK_ATTR), null);
    assert.equal(mockRoot.getAttribute(CONVERSATION_MASK_ATTR), null);

    mockRoot.setAttribute(PROJECT_MASK_ATTR, 'true');
    mockRoot.setAttribute(CONVERSATION_MASK_ATTR, 'true');
    const disposeOff = mountPrivacyMask({
      maskProjectNames: false,
      maskConversationTitles: false,
    });
    assert.equal(mockRoot.getAttribute(PROJECT_MASK_ATTR), null);
    assert.equal(mockRoot.getAttribute(CONVERSATION_MASK_ATTR), null);
    disposeOff();
  } finally {
    (globalThis as Record<string, unknown>).document = prevDoc;
  }

  const sidebarCss = fs.readFileSync(
    path.resolve(import.meta.dirname, '../../src/styles/components/sidebar.css'),
    'utf8'
  );
  // Project masking selectors
  assert.match(
    sidebarCss,
    /html\[data-agt-mask-projects='true'\]\s+\[data-testid='settings-sidebar'\][\s\S]*button\[data-testid\^='settings-nav-item-'\]\s+>\s+span/
  );
  assert.match(
    sidebarCss,
    /html\[data-agt-mask-projects='true'\]\s+\[data-testid='settings-nav-item-Account'\]\s+>\s+div/
  );
  assert.match(
    sidebarCss,
    /html\[data-agt-mask-projects='true'\]\s+\[data-testid\^='conversation-row-'\]\s+\[data-project-glyph\]\s+\+\s+span/
  );
  assert.match(
    sidebarCss,
    /html\[data-agt-mask-projects='true'\]\s+\[data-testid='project-selector-trigger'\]:has\(\[data-project-icon\]\)\s+>\s+span\.truncate/
  );
  assert.match(
    sidebarCss,
    /html\[data-agt-mask-projects='true'\]\s+#agt-home-panel\s+\.agt-home-focus-project/
  );
  // Conversation title masking selectors (independent from project masking)
  assert.match(
    sidebarCss,
    /html\[data-agt-mask-conversations='true'\]\s+\[data-testid='conversation-row-sidebar'\]\s+div\s+>\s+span\.truncate/
  );
  assert.match(
    sidebarCss,
    /html\[data-agt-mask-conversations='true'\]\s+\[data-testid='conversation-row-history'\]\s+div\s+>\s+span\.truncate/
  );
  assert.match(
    sidebarCss,
    /html\[data-agt-mask-conversations='true'\]\s+\[data-testid='breadcrumb-segment'\]\[aria-label\^='Conversation:' i\]\s+>\s+span/
  );
  assert.match(
    sidebarCss,
    /html\[data-agt-mask-conversations='true'\]\s+\[data-hover-card-popup\]\s+>\s+div:first-child:not\(\[data-mention-menu\]\)\s+>\s+div\.line-clamp-3/
  );
  assert.match(
    sidebarCss,
    /html\[data-agt-mask-conversations='true'\]\s+#agt-monitor-pane\s+\.agt-mon-session-name/
  );
  assert.match(
    sidebarCss,
    /html\[data-agt-mask-conversations='true'\]\s+#agt-monitor-pane\s+\.agt-mon-drawer-session/
  );
});
