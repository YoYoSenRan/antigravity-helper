import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { getActivityStrings } from '../../src/shared/features/activity.ts';
import { getHomeStrings } from '../../src/shared/features/home.ts';
import { getMonitorStrings } from '../../src/shared/features/monitor.ts';
import { getPerfStrings } from '../../src/shared/features/perf.ts';
import { getProgressStrings } from '../../src/shared/features/progress.ts';
import { getSettingsStrings } from '../../src/shared/features/settings.ts';
import { getTurnMetricsStrings } from '../../src/shared/features/turn-metrics.ts';
import { getToolbarStrings } from '../../src/runtime/features/toolbar/render.ts';
import { buildDurationStripHtml } from '../../src/runtime/features/overview/stats.ts';

function collectStrings(value: unknown, prefix = '', out: Array<{ key: string; text: string }> = []): Array<{ key: string; text: string }> {
  if (typeof value === 'string') {
    out.push({ key: prefix, text: value });
    return out;
  }
  if (typeof value === 'function') {
    const arity = value.length;
    const sampleArgs = Array.from({ length: Math.max(arity, 1) }, (_, idx) => {
      if (prefix.includes('Day') || prefix.includes('day')) return '2026-12-05';
      if (prefix.includes('Pct') || prefix.includes('Count') || prefix.includes('Steps') || prefix.includes('Hour')) return 5;
      return idx === 0 ? '120' : '240';
    });
    try {
      const rendered = (value as (...args: unknown[]) => unknown)(...sampleArgs);
      if (typeof rendered === 'string') {
        out.push({ key: `${prefix}()`, text: rendered });
      }
    } catch {
      // Skip template functions requiring structured context objects (checked explicitly below).
    }
    return out;
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) => collectStrings(item, `${prefix}[${idx}]`, out));
    return out;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      collectStrings(v, prefix ? `${prefix}.${k}` : k, out);
    }
  }
  return out;
}

const FORBIDDEN_ZH_ABBREV_PATTERNS: ReadonlyArray<{ label: string; re: RegExp }> = [
  { label: 'TTFT', re: /\bTTFT\b/ },
  { label: 'RSS', re: /\bRSS\b/ },
  { label: 'FD', re: /\bFD\b/ },
  { label: 'GC', re: /\bGC\b/ },
  { label: 'LangServer', re: /\bLangServer\b/ },
  { label: '5h/7d', re: /\b(5h|7d)\b/ },
  { label: '单字简写「均/峰/答/出/入」', re: /(?:^|[·（(\s])(?:均|峰|答|出|入)\s|\b均\d|预计剩\s|（剩\s/ },
  { label: '压缩词简写', re: /(?<!平)均速(?!度)|本窗|周限耗尽|忽略此版(?!本)|原寸|上一版备份|缓存读(?!取)|缓存写(?!入)|新输入|日均\s/ },
  { label: '点号分隔符「·」', re: /·/ },
];

test('zh-CN plugin UI copy avoids shorthand words and raw technical abbreviations', () => {
  const dictionaries = [
    { name: 'toolbar', dict: getToolbarStrings('zh') },
    { name: 'monitor', dict: getMonitorStrings('zh') },
    { name: 'perf', dict: getPerfStrings('zh') },
    { name: 'home', dict: getHomeStrings('zh') },
    { name: 'progress', dict: getProgressStrings('zh') },
    { name: 'activity', dict: getActivityStrings('zh') },
    { name: 'turnMetrics', dict: getTurnMetricsStrings('zh') },
    { name: 'settings', dict: getSettingsStrings('zh') },
  ];

  const violations: string[] = [];
  for (const { name, dict } of dictionaries) {
    for (const entry of collectStrings(dict, name)) {
      for (const rule of FORBIDDEN_ZH_ABBREV_PATTERNS) {
        if (rule.re.test(entry.text)) {
          violations.push(`${entry.key} matched ${rule.label}: ${JSON.stringify(entry.text)}`);
        }
      }
    }
  }

  assert.deepEqual(violations, []);
});

test('localized renderers do not hardcode raw TTFT or FD labels in Chinese UI', () => {
  const durationHtml = buildDurationStripHtml(
    {
      cascadeId: 'c1',
      source: 'sqlite',
      updatedAtMs: Date.now(),
      requestCount: 1,
      totalTokens: 12_000,
      inputTokens: 10_000,
      outputTokens: 2_000,
      thinkingOutputTokens: 500,
      responseOutputTokens: 1_500,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      cacheHitRate: 0,
      cacheWarn: false,
      longContextRequests: 0,
      maxGenIdx: 1,
      estimatedCostUsd: 0.05,
      costEstimated: true,
      avgTps: 120,
      latestTps: null,
      peakTps: null,
      avgTtftSec: 2.4,
      modelTimeSec: 12,
      toolTimeSec: 3,
      speedHistory: [],
      startedAtMs: null,
      lastUserInputMs: null,
      modelId: 'gemini-4-neon',
      modelLabel: 'Gemini 4 Neon',
      lastUserMessage: '',
    },
    true
  );
  assert.match(durationHtml, /首字延迟/);
  assert.doesNotMatch(durationHtml, /\bTTFT\b/);

  const statsSrc = fs.readFileSync(
    path.resolve(import.meta.dirname, '../../src/runtime/features/overview/stats.ts'),
    'utf8'
  );
  assert.doesNotMatch(statsSrc, /`TTFT |'TTFT --'/);

  const monitorSrc = fs.readFileSync(
    path.resolve(import.meta.dirname, '../../src/runtime/features/monitor/index.ts'),
    'utf8'
  );
  assert.doesNotMatch(monitorSrc, /`TTFT /);

  const perfSrc = fs.readFileSync(
    path.resolve(import.meta.dirname, '../../src/runtime/features/perf/index.ts'),
    'utf8'
  );
  assert.doesNotMatch(perfSrc, /`FD |">FD /);
});
