import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aggregateTokenGroups,
  classifyContextLevel,
  computeModelUsageContextTokens,
  formatTokenCount,
  parseContextSnapshot,
} from '../src/shared/context-logic.ts';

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
  assert.equal(formatTokenCount(1433), '1.4k');
  assert.equal(formatTokenCount(12000), '12k');
  assert.equal(formatTokenCount(188869), '189k');
  assert.equal(formatTokenCount(512000), '512k');
  assert.equal(formatTokenCount(1048576), '1.05M');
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
