import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractSubagentRowStatsFromState,
  extractSubagentRowStatsFromTelemetry,
  formatSubagentModelBadge,
} from '../../src/shared/features/subagents.ts';

test('formatSubagentModelBadge maps common model labels to concise badges', () => {
  assert.equal(formatSubagentModelBadge('Gemini 3.1 Pro (High)'), 'Pro');
  assert.equal(formatSubagentModelBadge('Gemini 3 Flash'), 'Flash');
  assert.equal(formatSubagentModelBadge('Gemini 2.5 Flash-Lite'), 'Lite');
  assert.equal(formatSubagentModelBadge('Claude Opus 4.6 (Thinking)'), 'Opus');
  assert.equal(formatSubagentModelBadge('Claude Sonnet 4.6'), 'Sonnet');
  assert.equal(formatSubagentModelBadge('Claude Haiku 4.5'), 'Haiku');
  assert.equal(formatSubagentModelBadge('GPT-OSS 120B (Medium)'), 'GPT');
  assert.equal(formatSubagentModelBadge(''), '');
});

test('extractSubagentRowStatsFromState extracts context percentage and model badge from in-memory state', () => {
  const stats = extractSubagentRowStatsFromState({
    contextWindowUsage: {
      estimatedTokensUsed: 184_000,
      maxContextTokens: 1_000_000,
    },
    selectedModelLabel: 'Gemini 3.1 Pro (High)',
    trajectorySlice: { stepsInSlice: [] },
  });

  assert.ok(stats);
  assert.equal(stats.contextPctText, '18.4%');
  assert.equal(stats.contextLevel, 'ok');
  assert.equal(stats.modelBadge, 'Pro');
  assert.equal(stats.modelFull, 'Gemini 3.1 Pro (High)');
});

test('extractSubagentRowStatsFromTelemetry extracts model badge when memory state is unavailable', () => {
  const stats = extractSubagentRowStatsFromTelemetry({
    cascadeId: 'sub-1',
    source: 'sqlite',
    requestCount: 3,
    totalTokens: 12_000,
    inputTokens: 9_000,
    outputTokens: 3_000,
    responseOutputTokens: 2_000,
    thinkingOutputTokens: 1_000,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cacheHitRate: null,
    cacheWarn: false,
    avgTps: 60,
    avgTtftSec: 1.2,
    estimatedCostUsd: null,
    costEstimated: false,
    longContextRequests: 0,
    modelId: 'MODEL_PLACEHOLDER_M26',
    modelLabel: 'Claude Sonnet 4.6',
    startedAtMs: 1000,
    lastUserInputMs: 1000,
    lastUserMessage: '',
    maxGenIdx: 2,
    updatedAtMs: 2000,
  });

  assert.ok(stats);
  assert.equal(stats.contextPctText, '');
  assert.equal(stats.modelBadge, 'Sonnet');
  assert.equal(stats.modelFull, 'Claude Sonnet 4.6');
});
