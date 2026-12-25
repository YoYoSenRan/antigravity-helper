import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createMonitorDataReader } from '../../src/node/usage/monitor.ts';
import { initUsageStoreSchema, USAGE_STORE_SCHEMA_VERSION } from '../../src/node/usage/schema.ts';
import { resolvePaths } from '../../src/node/core/paths.ts';
import { createDaemonRpcHandlers } from '../../src/node/core/runner.ts';
import { DEFAULT_CONFIG, normalizeConfig, resolveUiLocale } from '../../src/shared/core/config.ts';
import {
  aggregateMonitorOverview,
  annotateConversationCacheDrops,
  buildSortedEventIndex,
  computeCacheHitRate,
  computeMonitorConcurrencyFromEvents,
  computeSafeMonitorTps,
  detectCacheDrop,
  detectMonitorModelBrand,
  extractMonitorModelSubLabel,
  formatMonitorCost,
  formatMonitorRelativeTime,
  formatMonitorTokens,
  getMonitorStrings,
  mergeMonitorActiveSec,
  MONITOR_HEATMAP_DAYS,
  MONITOR_MAX_PAGE_SIZE,
  queryMonitorRequests,
  sweepMaxConcurrency,
  type MonitorConversationRecord,
  type MonitorStoredEvent,
} from '../../src/shared/features/monitor.ts';
import { isRpcMethod, parseRpcRequest } from '../../src/shared/core/rpc.ts';
import { getSettingsStrings } from '../../src/shared/features/settings.ts';

function encodeVarint(value: number | bigint): number[] {
  let v = BigInt(value);
  const out: number[] = [];
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) b |= 0x80;
    out.push(b);
  } while (v > 0n);
  return out;
}

function pbVarint(fieldNum: number, value: number | bigint): Uint8Array {
  return Uint8Array.from([...encodeVarint((fieldNum << 3) | 0), ...encodeVarint(value)]);
}

function pbBytes(fieldNum: number, payload: Uint8Array): Uint8Array {
  return Uint8Array.from([
    ...encodeVarint((fieldNum << 3) | 2),
    ...encodeVarint(payload.length),
    ...payload,
  ]);
}

function pbString(fieldNum: number, text: string): Uint8Array {
  return pbBytes(fieldNum, Buffer.from(text, 'utf8'));
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((s, c) => s + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function makeStepMetaBlob(epochMs: number): Uint8Array {
  const sec = Math.floor(epochMs / 1000);
  const tsMsg = pbVarint(1, sec);
  return pbBytes(1, tsMsg);
}

function makeGenMetaBlob(opts: {
  model: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite?: number;
  maxStepIdx: number;
  ttftSec?: number;
  streamSec?: number;
}): Uint8Array {
  const usage = concatBytes(
    pbVarint(2, opts.input),
    pbVarint(3, opts.output),
    ...(opts.cacheWrite ? [pbVarint(4, opts.cacheWrite)] : []),
    pbVarint(5, opts.cacheRead)
  );
  const chatModelChunks: Uint8Array[] = [
    pbBytes(4, usage),
    pbString(19, opts.model),
  ];
  if (opts.ttftSec !== undefined) {
    chatModelChunks.push(pbBytes(11, pbVarint(1, Math.round(opts.ttftSec))));
  }
  if (opts.streamSec !== undefined) {
    chatModelChunks.push(pbBytes(12, pbVarint(1, Math.round(opts.streamSec))));
  }
  return concatBytes(
    pbBytes(1, concatBytes(...chatModelChunks)),
    pbVarint(2, opts.maxStepIdx)
  );
}

function makeStoredEvent(overrides: Partial<MonitorStoredEvent> = {}): MonitorStoredEvent {
  return {
    genIdx: 0,
    stepIdx: 1,
    ts: Date.UTC(2026, 11, 2, 12, 0, 0),
    modelId: 'gemini-4-neon',
    model: 'Gemini 4 Neon',
    input: 4_000,
    output: 1_000,
    responseOutput: 600,
    thinkingOutput: 400,
    cacheRead: 100_000,
    cacheWrite: 1_000,
    hitRate: null,
    prevHitRate: null,
    cacheDrop: false,
    tps: 90,
    ttftSec: 1.0,
    streamSec: 11.1,
    costUsd: 0.05,
    costEstimated: false,
    longContext: false,
    hasError: false,
    ...overrides,
  };
}

test('computeCacheHitRate & detectCacheDrop ignore cold-start prompts and flag real collapses', () => {
  assert.equal(computeCacheHitRate(0, 0, 0), null);
  assert.ok(Math.abs((computeCacheHitRate(5_000, 95_000, 0) ?? 0) - 0.95) < 1e-6);

  assert.equal(detectCacheDrop(0.96, 0.02, 120_000), true);
  assert.equal(detectCacheDrop(0.96, 0.85, 20_000), false);
  assert.equal(detectCacheDrop(0.96, 0.05, 2_000), false);
  assert.equal(detectCacheDrop(0.3, 0.05, 50_000), false);

  const events = annotateConversationCacheDrops([
    // Cold start small prompt (< 4K) should NOT seed baseline
    makeStoredEvent({ genIdx: 0, input: 1_200, cacheRead: 0, cacheWrite: 0 }),
    // Warm high-hit request seeds baseline (~95.2%)
    makeStoredEvent({ genIdx: 1, input: 5_000, cacheRead: 100_000, cacheWrite: 0 }),
    // Error call should NOT flag drop or overwrite baseline
    makeStoredEvent({ genIdx: 2, input: 10_000, cacheRead: 0, cacheWrite: 0, hasError: true }),
    // Switching to a different model should NOT trigger false cache drop
    makeStoredEvent({
      genIdx: 3,
      model: 'Claude Opus 4.6',
      modelId: 'claude-opus-4-6',
      input: 40_000,
      cacheRead: 0,
      cacheWrite: 0,
    }),
    // True cache collapse on original model (prev baseline still ~95.2%, now ~1.9% with 100K input)
    makeStoredEvent({ genIdx: 4, input: 100_000, cacheRead: 2_000, cacheWrite: 0 }),
  ]);

  assert.equal(events[0].cacheDrop, false);
  assert.equal(events[1].cacheDrop, false);
  assert.equal(events[2].cacheDrop, false);
  assert.equal(events[3].cacheDrop, false);
  assert.equal(events[4].cacheDrop, true);
  assert.ok((events[4].prevHitRate ?? 0) > 0.94);
  assert.ok((events[4].hitRate ?? 1) < 0.03);
});

test('queryMonitorRequests supports server-side filtering, title search, dropOnly, and page clamping', () => {
  const nowMs = Date.UTC(2026, 11, 3, 1, 0, 0);
  const recA: MonitorConversationRecord = {
    cascadeId: 'aaaaaaaa-1111-2222-3333-444444444444',
    signature: '1:1:0:0',
    dedupCutoffStepIdx: -1,
    createdAtMs: nowMs - 3_600_000,
    lastActiveMs: nowMs - 60_000,
    fallbackTitle: 'theme polish',
    isSubagent: false,
    events: annotateConversationCacheDrops([
      makeStoredEvent({
        genIdx: 0,
        ts: nowMs - 300_000,
        model: 'Gemini 4 Neon',
        input: 4_000,
        cacheRead: 120_000,
        costUsd: 0.05,
      }),
      makeStoredEvent({
        genIdx: 1,
        ts: nowMs - 60_000,
        model: 'Gemini 4 Neon',
        input: 150_000,
        cacheRead: 2_000,
        costUsd: 1.24,
      }),
    ]),
  };

  const recB: MonitorConversationRecord = {
    cascadeId: 'bbbbbbbb-1111-2222-3333-444444444444',
    signature: '2:2:0:0',
    dedupCutoffStepIdx: -1,
    createdAtMs: nowMs - 7_200_000,
    lastActiveMs: nowMs - 120_000,
    fallbackTitle: 'deploy guide',
    isSubagent: false,
    events: annotateConversationCacheDrops([
      makeStoredEvent({
        genIdx: 0,
        ts: nowMs - 120_000,
        model: 'Claude Opus 4.6',
        input: 3_000,
        cacheRead: 80_000,
        costUsd: 0.09,
      }),
    ]),
  };

  const records = [recA, recB];
  const index = buildSortedEventIndex(records);

  const allSnap = queryMonitorRequests(records, index, { page: 1, pageSize: 500 }, nowMs);
  assert.equal(allSnap.pageSize, MONITOR_MAX_PAGE_SIZE);
  assert.equal(allSnap.summary.totalCount, 3);
  assert.equal(allSnap.totalDropCountAll, 1);
  assert.deepEqual(allSnap.models, ['Claude Opus 4.6', 'Gemini 4 Neon']);
  // Ordered newest first
  assert.equal(allSnap.rows[0].timestampMs, nowMs - 60_000);
  assert.equal(allSnap.rows[0].cacheDrop, true);

  // Filter by dropOnly
  const dropSnap = queryMonitorRequests(records, index, { dropOnly: true }, nowMs);
  assert.equal(dropSnap.rows.length, 1);
  assert.equal(dropSnap.rows[0].cascadeId, recA.cascadeId);
  assert.equal(dropSnap.summary.totalCostUsd, 1.24);

  // Search via host Redux sessionTitles map
  const titleSnap = queryMonitorRequests(
    records,
    index,
    {
      search: '自定义主题',
      sessionTitles: { [recA.cascadeId]: '自定义主题开发' },
    },
    nowMs
  );
  assert.equal(titleSnap.rows.length, 2);
  assert.equal(titleSnap.rows.every((r) => r.cascadeId === recA.cascadeId), true);
});

test('aggregateMonitorOverview computes 84-day heatmap, model shares, delta, and worst drop', () => {
  const nowMs = Date.UTC(2026, 11, 3, 12, 0, 0);
  const dayMs = 24 * 60 * 60 * 1_000;
  const rec: MonitorConversationRecord = {
    cascadeId: 'cccccccc-1111-2222-3333-444444444444',
    signature: '1:1:0:0',
    dedupCutoffStepIdx: -1,
    createdAtMs: nowMs - 10 * dayMs,
    lastActiveMs: nowMs - 1_000,
    fallbackTitle: 'overview check',
    isSubagent: false,
    events: annotateConversationCacheDrops([
      // Previous 7d window (10 days ago)
      makeStoredEvent({
        genIdx: 0,
        ts: nowMs - 10 * dayMs,
        model: 'Gemini 4 Carbon',
        input: 5_000,
        cacheRead: 45_000,
        output: 1_000,
        tps: 80,
        costUsd: 0.03,
      }),
      // Current 7d window
      makeStoredEvent({
        genIdx: 1,
        ts: nowMs - 2 * dayMs,
        model: 'Gemini 4 Neon',
        input: 4_000,
        cacheRead: 96_000,
        output: 2_000,
        tps: 95,
        costUsd: 0.06,
      }),
      makeStoredEvent({
        genIdx: 2,
        ts: nowMs - 1_000,
        model: 'Gemini 4 Neon',
        input: 120_000,
        cacheRead: 1_000,
        output: 2_000,
        tps: 110,
        costUsd: 1.15,
      }),
    ]),
  };

  const index = buildSortedEventIndex([rec]);
  const ov = aggregateMonitorOverview([rec], index, '7d', nowMs);

  assert.equal(ov.heatmap.length, MONITOR_HEATMAP_DAYS);
  assert.equal(ov.summary.calls, 2);
  assert.equal(ov.summary.dropCount, 1);
  assert.equal(ov.summary.peakTps, 110);
  assert.ok((ov.summary.tokenDeltaPct ?? 0) > 0);
  assert.equal(ov.worstDrop.count, 1);
  assert.equal(ov.worstDrop.maxRecomputedInput, 120_000);
  assert.equal(ov.worstDrop.maxDropCostUsd, 1.15);
  assert.equal(ov.sparkline.length, 2);
  // Chronological order for sparkline
  assert.equal(ov.sparkline[0].tps, 95);
  assert.equal(ov.sparkline[1].tps, 110);
  assert.equal(ov.models[0].model, 'Gemini 4 Neon');
  assert.equal(ov.models[0].sharePct, 100);
});

test('createMonitorDataReader parses SQLite DBs incrementally, persists disk cache, and exposes RPC', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-monitor-test-'));
  const convDir = path.join(tmpDir, 'conversations');
  const legacyJsonFile = path.join(tmpDir, 'monitor-cache.json');
  const cacheDbFile = path.join(tmpDir, 'usage-cache.db');
  fs.mkdirSync(convDir, { recursive: true });
  fs.writeFileSync(legacyJsonFile, JSON.stringify({ schemaVersion: 2, records: {} }), 'utf8');

  const cid = '12345678-1234-4234-8234-123456789abc';
  const dbPath = path.join(convDir, `${cid}.db`);
  const baseMs = Date.UTC(2026, 11, 3, 0, 30, 0);

  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB, step_payload BLOB);
    CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
  `);
  const userPayload = pbBytes(19, pbString(2, '帮我优化一下用量监控性能'));
  db.prepare('INSERT INTO steps (idx, step_type, metadata, step_payload) VALUES (?, ?, ?, ?)').run(
    1,
    14,
    makeStepMetaBlob(baseMs),
    userPayload
  );
  db.prepare('INSERT INTO steps (idx, step_type, metadata, step_payload) VALUES (?, ?, ?, ?)').run(
    2,
    15,
    makeStepMetaBlob(baseMs + 5_000),
    null
  );
  db.prepare('INSERT INTO steps (idx, step_type, metadata, step_payload) VALUES (?, ?, ?, ?)').run(
    4,
    15,
    makeStepMetaBlob(baseMs + 20_000),
    null
  );
  db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
    0,
    makeGenMetaBlob({
      model: 'gemini-4-neon',
      input: 4_000,
      output: 1_200,
      cacheRead: 116_000,
      maxStepIdx: 2,
      ttftSec: 1,
      streamSec: 12,
    })
  );
  db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
    1,
    makeGenMetaBlob({
      model: 'gemini-4-neon',
      input: 140_000,
      output: 2_000,
      cacheRead: 2_000,
      maxStepIdx: 4,
      ttftSec: 2,
      streamSec: 20,
    })
  );
  db.close();

  try {
    const reader = createMonitorDataReader();
    const res1 = await reader.queryRequests({ force: true }, convDir, legacyJsonFile, baseMs + 60_000);
    assert.equal(res1.ok, true);
    assert.ok(res1.snapshot);
    assert.equal(res1.snapshot.rows.length, 2);
    assert.equal(res1.snapshot.totalDropCountAll, 1);
    assert.equal(res1.snapshot.rows[0].cacheDrop, true);
    assert.equal(res1.snapshot.rows[0].fallbackTitle, '帮我优化一下用量监控性能');
    assert.equal(fs.existsSync(cacheDbFile), true);
    assert.equal(fs.existsSync(legacyJsonFile), false);

    // Reloading into a fresh reader hits SQLite disk cache cleanly
    const reader2 = createMonitorDataReader();
    const ov = await reader2.getOverview({ range: 'all', force: true }, convDir, cacheDbFile, baseMs + 60_000);
    assert.equal(ov.ok, true);
    assert.equal(ov.snapshot?.summary.calls, 2);
    assert.equal(ov.snapshot?.summary.dropCount, 1);

    // Verify RPC contract and daemon handler integration
    assert.equal(isRpcMethod('monitor.queryRequests'), true);
    assert.equal(isRpcMethod('monitor.getOverview'), true);
    assert.ok(parseRpcRequest(JSON.stringify({ id: 1, method: 'monitor.queryRequests' })));

    const paths = resolvePaths(DEFAULT_CONFIG, { baseDir: tmpDir });
    const handlers = createDaemonRpcHandlers({
      distDir: tmpDir,
      getConfig: () => DEFAULT_CONFIG,
      getPaths: () => ({ ...paths, conversationsDir: convDir, usageCacheDbFile: cacheDbFile }),
      onConfigUpdated: () => {},
      monitorDataReader: reader2,
    });
    const rpcRes = await handlers['monitor.queryRequests']({ dropOnly: true });
    assert.equal(rpcRes.ok, true);
    assert.equal(rpcRes.snapshot?.rows.length, 1);
    reader.clear();
    reader2.clear();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('config normalization, rate/span guards, formatting helpers, and settings copy include monitor', () => {
  assert.equal(DEFAULT_CONFIG.monitor.enabled, true);
  assert.equal(normalizeConfig({ monitor: { enabled: false } }).monitor.enabled, false);
  assert.equal(normalizeConfig({}).monitor.enabled, true);

  // Sub-1s bursts and >1000 tok/s buffered flushes must be rejected
  assert.equal(computeSafeMonitorTps(90, 0.00065), null);
  assert.equal(computeSafeMonitorTps(907, 0.18), null);
  assert.equal(computeSafeMonitorTps(3457, 1.59), null);
  assert.equal(computeSafeMonitorTps(1269, 7.51), 169);

  // Overlapping active intervals merge without double-counting parallel calls
  assert.equal(
    mergeMonitorActiveSec([
      [100, 120],
      [110, 135],
      [200, 210],
    ]),
    45
  );

  assert.equal(formatMonitorTokens(3_000), '3.0K');
  assert.equal(formatMonitorTokens(156_400), '156.4K');
  assert.equal(formatMonitorCost(1.24, false), '$1.24');
  assert.equal(formatMonitorCost(2476.3, true), '~$2,476');
  assert.equal(formatMonitorCost(0.002, true), '~<$0.01');
  assert.ok(getSettingsStrings('zh').monitorEnabledLabel.length > 0);
  assert.ok(getSettingsStrings('en').monitorEnabledLabel.length > 0);

  // UI locale supports explicit override, host <html lang> detection, and i18n.enabled fallback
  assert.equal(resolveUiLocale(DEFAULT_CONFIG, 'en'), 'zh');
  assert.equal(resolveUiLocale({ i18n: { enabled: false, locale: 'auto' } }, 'en'), 'en');
  assert.equal(resolveUiLocale({ i18n: { enabled: false, locale: 'auto' } }, 'zh-CN'), 'zh');
  assert.equal(resolveUiLocale({ i18n: { enabled: true, locale: 'en' } }, 'zh-CN'), 'en');
  assert.equal(resolveUiLocale({ i18n: { enabled: false, locale: 'zh' } }, 'en'), 'zh');
  assert.equal(resolveUiLocale({ i18n: { enabled: true } }, 'en'), 'zh');
  const zhMonitor = getMonitorStrings('zh');
  assert.equal(zhMonitor.navLabel, '请求日志');
  assert.equal(zhMonitor.pageTitle, '请求日志');
  const enMonitor = getMonitorStrings('en');
  assert.equal(enMonitor.navLabel, 'Session Call Logs');
  assert.equal(enMonitor.pageTitle, 'Session Call Logs');
  assert.doesNotMatch(
    `${enMonitor.navLabel} ${enMonitor.pageTitle} ${enMonitor.clearSearch} ${enMonitor.colTotalTokens} ${enMonitor.colCacheHit} ${enMonitor.colOutput} ${enMonitor.colSpeed} ${enMonitor.colTtft} ${enMonitor.colCost} ${enMonitor.colStatus} ${enMonitor.statusOk} ${enMonitor.statusErr} ${enMonitor.cacheDropHint('92%', '0%')}`,
    /[\u4e00-\u9fff]/
  );

  // Compact table formatting helpers (relative time, model brand & sub-label)
  const sampleNow = new Date(2026, 11, 4, 15, 30, 0).getTime();
  assert.equal(formatMonitorRelativeTime(sampleNow - 15_000, sampleNow, zhMonitor), '刚刚');
  assert.equal(formatMonitorRelativeTime(sampleNow - 180_000, sampleNow, zhMonitor), '3 分钟前');
  assert.equal(formatMonitorRelativeTime(sampleNow - 7_200_000, sampleNow, enMonitor), '2h ago');
  assert.equal(
    formatMonitorRelativeTime(new Date(2026, 11, 2, 10, 0, 0).getTime(), sampleNow, zhMonitor),
    '12/02'
  );
  assert.equal(detectMonitorModelBrand('Gemini 4 Neon'), 'gemini');
  assert.equal(detectMonitorModelBrand('Claude Opus 4.6'), 'claude');
  assert.equal(detectMonitorModelBrand('GPT-5 Codex'), 'openai');
  assert.equal(detectMonitorModelBrand('Custom Local Model'), 'other');
  assert.equal(
    extractMonitorModelSubLabel(
      { modelId: 'gemini-4-neon-xhigh', isSubagent: false, thinkingOutputTokens: 0, longContext: false },
      zhMonitor
    ),
    'XHigh'
  );
  assert.equal(
    extractMonitorModelSubLabel(
      { modelId: 'claude-opus-4-6', isSubagent: true, thinkingOutputTokens: 200, longContext: false },
      zhMonitor
    ),
    '子代理'
  );
  assert.equal(
    extractMonitorModelSubLabel(
      { modelId: 'gemini-4-neon', isSubagent: false, thinkingOutputTokens: 120, longContext: false },
      zhMonitor
    ),
    'Thinking'
  );
  assert.equal(
    extractMonitorModelSubLabel(
      { modelId: 'gemini-4-neon', isSubagent: false, thinkingOutputTokens: 0, longContext: false },
      enMonitor
    ),
    'Main'
  );
});

test('sweepMaxConcurrency and monitor concurrency metrics compute RPM, active in-flight, and range peaks', () => {
  // Back-to-back intervals tie-break end before start => peak 1; overlapping => peak 3
  assert.equal(
    sweepMaxConcurrency([
      [1_000, 2_000],
      [2_000, 3_000],
    ]),
    1
  );
  assert.equal(
    sweepMaxConcurrency([
      [1_000, 5_000],
      [2_000, 4_000],
      [3_000, 6_000],
    ]),
    3
  );

  const nowMs = 1_765_000_000_000;
  const events = [
    // Two overlapping requests right now inside the last 1m
    { ts: nowMs - 8_000, ttftSec: 2, streamSec: 8 },
    { ts: nowMs - 6_000, ttftSec: 1, streamSec: 7 },
    // One finished request 30s ago inside the last 1m
    { ts: nowMs - 30_000, ttftSec: 1, streamSec: 2 },
    // Two older requests inside the last 5m
    { ts: nowMs - 150_000, ttftSec: 1, streamSec: 3 },
    { ts: nowMs - 200_000, ttftSec: 1, streamSec: 3 },
    // Burst of 4 overlapping requests 2 hours ago (drives range peak RPM & concurrency)
    { ts: nowMs - 7_200_000, ttftSec: 2, streamSec: 10 },
    { ts: nowMs - 7_199_000, ttftSec: 2, streamSec: 10 },
    { ts: nowMs - 7_198_000, ttftSec: 2, streamSec: 10 },
    { ts: nowMs - 7_197_000, ttftSec: 2, streamSec: 10 },
  ];

  const conc = computeMonitorConcurrencyFromEvents(events, nowMs - 86_400_000, nowMs, 0);
  assert.equal(conc.rpm1m, 3);
  assert.equal(conc.rpm5mAvg, 1);
  assert.equal(conc.activeNow, 2);
  assert.equal(conc.peakConcurrency1m, 2);
  assert.equal(conc.peakRpm, 4);
  assert.equal(conc.peakConcurrency, 4);

  // Live host running count overrides lower SQLite activeNow
  const concWithLive = computeMonitorConcurrencyFromEvents(events, nowMs - 86_400_000, nowMs, 5);
  assert.equal(concWithLive.activeNow, 5);
  assert.equal(concWithLive.peakConcurrency1m, 5);
});

test('SQLite monitor queryRequests scopes concurrency metrics to active model/session filters', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-mon-conc-filter-'));
  const convDir = path.join(tmpDir, 'conversations');
  const cacheDbFile = path.join(tmpDir, 'usage-cache.db');
  fs.mkdirSync(convDir, { recursive: true });

  const cid = '22345678-1234-4234-8234-123456789abc';
  const dbPath = path.join(convDir, `${cid}.db`);
  const nowMs = Date.UTC(2026, 11, 8, 12, 0, 0);
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB, step_payload BLOB);
    CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
  `);
  db.prepare('INSERT INTO steps (idx, step_type, metadata, step_payload) VALUES (?, ?, ?, ?)').run(
    1,
    15,
    makeStepMetaBlob(nowMs - 10_000),
    null
  );
  db.prepare('INSERT INTO steps (idx, step_type, metadata, step_payload) VALUES (?, ?, ?, ?)').run(
    2,
    15,
    makeStepMetaBlob(nowMs - 8_000),
    null
  );
  db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
    0,
    makeGenMetaBlob({
      model: 'gemini-4-neon',
      input: 1_000,
      output: 500,
      cacheRead: 10_000,
      maxStepIdx: 1,
      ttftSec: 1,
      streamSec: 12,
    })
  );
  db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
    1,
    makeGenMetaBlob({
      model: 'claude-opus-4-6',
      input: 1_000,
      output: 500,
      cacheRead: 10_000,
      maxStepIdx: 2,
      ttftSec: 1,
      streamSec: 12,
    })
  );
  db.close();

  try {
    const reader = createMonitorDataReader();
    const allRes = await reader.queryRequests({ force: true }, convDir, cacheDbFile, nowMs);
    assert.equal(allRes.ok, true);
    assert.equal(allRes.snapshot?.concurrency?.rpm1m, 2);

    const geminiOnly = await reader.queryRequests(
      { model: 'gemini-4-neon' },
      convDir,
      cacheDbFile,
      nowMs
    );
    assert.equal(geminiOnly.ok, true);
    assert.equal(geminiOnly.snapshot?.rows.length, 1);
    assert.equal(geminiOnly.snapshot?.concurrency?.rpm1m, 1);
    assert.equal(geminiOnly.snapshot?.concurrency?.peakRpm, 1);
    assert.equal(geminiOnly.snapshot?.concurrency?.activeNow, 1);
    reader.clear();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('usage store schema upgrades v1 -> v2 in place preserving rows and indexes Monitor filters cleanly', () => {
  const db = new DatabaseSync(':memory:');
  try {
    // Seed a legacy v1 schema matching production columns and v1 indexes (without full sort suffixes)
    db.exec(`
      CREATE TABLE usage_events (
        cascade_id TEXT NOT NULL,
        gen_idx INTEGER NOT NULL,
        step_idx INTEGER NOT NULL,
        ts_ms INTEGER NOT NULL,
        day_key TEXT NOT NULL,
        hour_local INTEGER NOT NULL,
        dow_local INTEGER NOT NULL,
        dedup_key TEXT NOT NULL DEFAULT '',
        model_id TEXT NOT NULL DEFAULT '',
        model_monitor TEXT NOT NULL DEFAULT '',
        model_monitor_lower TEXT NOT NULL DEFAULT '',
        model_id_lower TEXT NOT NULL DEFAULT '',
        model_home TEXT NOT NULL DEFAULT '',
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        response_output_tokens INTEGER NOT NULL DEFAULT 0,
        thinking_output_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        hit_rate REAL,
        prev_hit_rate REAL,
        cache_drop INTEGER NOT NULL DEFAULT 0,
        tps REAL,
        ttft_sec REAL,
        stream_sec REAL,
        monitor_dur_sec REAL NOT NULL DEFAULT 0,
        home_dur_sec REAL NOT NULL DEFAULT 0,
        cost_usd REAL,
        cost_estimated INTEGER NOT NULL DEFAULT 0,
        long_context INTEGER NOT NULL DEFAULT 0,
        has_error INTEGER NOT NULL DEFAULT 0,
        in_monitor INTEGER NOT NULL DEFAULT 1,
        in_home INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (cascade_id, gen_idx)
      );
      CREATE INDEX idx_ue_mon_model_ts ON usage_events(in_monitor, model_monitor, ts_ms DESC);
      CREATE INDEX idx_ue_mon_drop_ts ON usage_events(in_monitor, cache_drop, ts_ms DESC) WHERE in_monitor = 1 AND cache_drop = 1;
      CREATE INDEX idx_ue_mon_err_ts ON usage_events(in_monitor, has_error, ts_ms DESC) WHERE in_monitor = 1 AND has_error = 1;
      CREATE INDEX idx_ue_conv_ts ON usage_events(in_monitor, cascade_id, ts_ms DESC);
      PRAGMA user_version = 1;
    `);
    db.prepare(
      `INSERT INTO usage_events (
        cascade_id, gen_idx, step_idx, ts_ms, day_key, hour_local, dow_local,
        model_id, model_monitor, model_monitor_lower, model_id_lower, model_home,
        input_tokens, output_tokens, cache_read_tokens, total_tokens, cache_drop, has_error, in_monitor, in_home
      ) VALUES (
        'cid-1', 0, 1, 1796000000000, '2026-12-01', 10, 2,
        'gemini-4-neon', 'Gemini 4 Neon', 'gemini 4 neon', 'gemini-4-neon', 'Gemini 4 Neon',
        1000, 200, 5000, 6200, 1, 0, 1, 1
      )`
    ).run();

    // Upgrading v1 -> v2 must keep existing rows intact without forcing full resync
    initUsageStoreSchema(db as unknown as Parameters<typeof initUsageStoreSchema>[0]);
    assert.equal(db.prepare('PRAGMA user_version').get()?.user_version, USAGE_STORE_SCHEMA_VERSION);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM usage_events').get()?.n, 1);

    const planOf = (sql: string, ...args: unknown[]) =>
      db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...(args as Array<string | number>))
        .map((r) => String(r.detail || ''))
        .join(' | ');

    const dropPlan = planOf(
      `SELECT * FROM usage_events WHERE in_monitor = 1 AND cache_drop = 1
       ORDER BY ts_ms DESC, gen_idx DESC, cascade_id ASC LIMIT 50`
    );
    assert.match(dropPlan, /idx_ue_mon_drop_ts/);
    assert.doesNotMatch(dropPlan, /TEMP B-TREE/i);

    const modelPlan = planOf(
      `SELECT * FROM usage_events WHERE in_monitor = 1 AND model_monitor = ?
       ORDER BY ts_ms DESC, gen_idx DESC, cascade_id ASC LIMIT 50`,
      'Gemini 4 Neon'
    );
    assert.match(modelPlan, /idx_ue_mon_model_ts/);
    assert.doesNotMatch(modelPlan, /TEMP B-TREE/i);

    const convPlan = planOf(
      `SELECT * FROM usage_events WHERE in_monitor = 1 AND cascade_id = ?
       ORDER BY ts_ms DESC, gen_idx DESC LIMIT 50`,
      'cid-1'
    );
    assert.match(convPlan, /idx_ue_conv_ts/);
    assert.doesNotMatch(convPlan, /TEMP B-TREE/i);
  } finally {
    db.close();
  }
});

test('monitor 84-day heatmap produces 84 distinct contiguous local calendar dayKeys across DST month boundaries', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-mon-dst-'));
  const convDir = path.join(tmpDir, 'conversations');
  const cacheDbFile = path.join(tmpDir, 'usage-cache.db');
  fs.mkdirSync(convDir, { recursive: true });
  try {
    const reader = createMonitorDataReader();
    // Mid-April covers March spring-forward DST in US/EU zones; mid-November covers fall-back DST
    for (const nowMs of [new Date(2026, 3, 15, 0, 30, 0).getTime(), new Date(2026, 10, 15, 0, 30, 0).getTime()]) {
      const ov = await reader.getOverview({ range: 'all', force: true }, convDir, cacheDbFile, nowMs);
      assert.equal(ov.ok, true);
      const days = ov.snapshot?.heatmap ?? [];
      assert.equal(days.length, MONITOR_HEATMAP_DAYS);
      const uniqueKeys = new Set(days.map((d) => d.dayKey));
      assert.equal(uniqueKeys.size, MONITOR_HEATMAP_DAYS, 'heatmap must not duplicate or skip days across DST');
    }
    reader.clear();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
