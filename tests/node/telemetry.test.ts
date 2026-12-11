import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { getSqliteFileStatInfo } from '../../src/node/core/sqlite.ts';
import { createConversationTelemetryReader } from '../../src/node/features/telemetry.ts';
import { queryQuotaUsageSql } from '../../src/node/usage/quota.ts';
import { initUsageStoreSchema, USAGE_STORE_SCHEMA_VERSION } from '../../src/node/usage/schema.ts';
import { createUsageStore } from '../../src/node/usage/store.ts';
import { computeQuotaBudgetEstimate } from '../../src/shared/features/quota.ts';
import {
  buildTelemetryFromMemorySteps,
  computeSpeedDeltaPct,
  createTelemetryAccumulator,
  extractLiveConversationStatus,
  finalizeTelemetrySnapshot,
  formatClockHms,
  formatCompactDurationSec,
  formatCostUsd,
  formatElapsedVerbose,
  formatTelemetryTokens,
  ingestGenMetadataRow,
  mergeTimeIntervalsMs,
  parseGenMetadataBlob,
  parseStepMetadataTimestampMs,
  parseStepMetadataTiming,
  parseUserStepPayload,
  resolveModelPricing,
  resolveModelSpeedCompare,
  resolveToolExecutionInterval,
  sumTimeIntervalsSec,
} from '../../src/shared/features/telemetry.ts';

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

function pbVarintField(fieldNum: number, value: number | bigint): Uint8Array {
  return Uint8Array.from([...encodeVarint((fieldNum << 3) | 0), ...encodeVarint(value)]);
}

function pbBytesField(fieldNum: number, payload: Uint8Array): Uint8Array {
  return Uint8Array.from([
    ...encodeVarint((fieldNum << 3) | 2),
    ...encodeVarint(payload.length),
    ...payload,
  ]);
}

function pbStringField(fieldNum: number, text: string): Uint8Array {
  return pbBytesField(fieldNum, new TextEncoder().encode(text));
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function makeGenMetadataBlob(opts: {
  modelNum?: number;
  modelId: string;
  modelLabel: string;
  inputTokens: number;
  outputTokens: number;
  responseOutputTokens?: number;
  thinkingOutputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  responseId?: string;
  ttftSec?: number;
  streamSec?: number;
  giantPromptBytes?: number;
  lastStepIndex?: number;
}): Uint8Array {
  const usageParts: Uint8Array[] = [
    pbVarintField(1, opts.modelNum ?? 1535),
    pbVarintField(2, opts.inputTokens),
    pbVarintField(3, opts.outputTokens),
    pbVarintField(6, 24),
  ];
  if (opts.cacheWriteTokens) usageParts.push(pbVarintField(4, opts.cacheWriteTokens));
  if (opts.cacheReadTokens) usageParts.push(pbVarintField(5, opts.cacheReadTokens));
  if (opts.responseId) usageParts.push(pbStringField(7, opts.responseId));
  if (opts.responseOutputTokens !== undefined) {
    usageParts.push(pbVarintField(9, opts.responseOutputTokens));
  }
  if (opts.thinkingOutputTokens !== undefined) {
    usageParts.push(pbVarintField(10, opts.thinkingOutputTokens));
  }
  const usageMsg = concatBytes(...usageParts);

  const chatModelParts: Uint8Array[] = [];
  if (opts.giantPromptBytes) {
    chatModelParts.push(pbBytesField(1, new Uint8Array(opts.giantPromptBytes).fill(65)));
  }
  chatModelParts.push(pbVarintField(3, opts.modelNum ?? 1535));
  chatModelParts.push(pbBytesField(4, usageMsg));
  if (opts.ttftSec !== undefined) {
    const sec = Math.floor(opts.ttftSec);
    const nanos = Math.round((opts.ttftSec - sec) * 1e9);
    chatModelParts.push(pbBytesField(11, concatBytes(pbVarintField(1, sec), pbVarintField(2, nanos))));
  }
  if (opts.streamSec !== undefined) {
    const sec = Math.floor(opts.streamSec);
    const nanos = Math.round((opts.streamSec - sec) * 1e9);
    chatModelParts.push(pbBytesField(12, concatBytes(pbVarintField(1, sec), pbVarintField(2, nanos))));
  }
  chatModelParts.push(pbStringField(19, opts.modelId));
  if (opts.lastStepIndex !== undefined) {
    chatModelParts.push(
      pbBytesField(
        20,
        concatBytes(pbStringField(1, 'last_step_index'), pbStringField(2, String(opts.lastStepIndex)))
      )
    );
  }
  chatModelParts.push(pbStringField(21, opts.modelLabel));

  return pbBytesField(1, concatBytes(...chatModelParts));
}

test('parseGenMetadataBlob decodes usage, durations, model info, and skips large prompt payloads', () => {
  const blob = makeGenMetadataBlob({
    modelNum: 1535,
    modelId: 'gemini-4-neon',
    modelLabel: 'Gemini 4 Neon (XHigh)',
    inputTokens: 25407,
    outputTokens: 3327,
    responseOutputTokens: 573,
    thinkingOutputTokens: 2754,
    cacheReadTokens: 66944,
    responseId: 'resp-001',
    ttftSec: 9.895,
    streamSec: 24.397,
    giantPromptBytes: 80_000,
  });

  const parsed = parseGenMetadataBlob(blob, 202);
  assert.ok(parsed);
  assert.equal(parsed.idx, 202);
  assert.equal(parsed.modelId, 'gemini-4-neon');
  assert.equal(parsed.modelLabel, 'Gemini 4 Neon (XHigh)');
  assert.equal(parsed.inputTokens, 25407);
  assert.equal(parsed.outputTokens, 3327);
  assert.equal(parsed.responseOutputTokens, 573);
  assert.equal(parsed.thinkingOutputTokens, 2754);
  assert.equal(parsed.cacheReadTokens, 66944);
  assert.equal(parsed.dedupKey, 'r:24:resp-001');
  assert.ok(Math.abs((parsed.ttftSec ?? 0) - 9.895) < 0.01);
  assert.ok(Math.abs((parsed.streamSec ?? 0) - 24.397) < 0.01);
});

test('parseUserStepPayload and parseStepMetadataTimestampMs decode real user step wire layout', () => {
  const payload = pbBytesField(
    19,
    pbStringField(2, '  第一行内容\n\n第二行内容   ')
  );
  assert.equal(parseUserStepPayload(payload), '第一行内容 第二行内容');

  const fallbackPayload = pbBytesField(
    19,
    pbBytesField(3, pbStringField(1, '来自 f19.f3.f1 的文本'))
  );
  assert.equal(parseUserStepPayload(fallbackPayload), '来自 f19.f3.f1 的文本');

  const meta = pbBytesField(
    1,
    concatBytes(pbVarintField(1, 1796222744), pbVarintField(2, 500_000_000))
  );
  assert.equal(parseStepMetadataTimestampMs(meta), 1796222744500);
});

test('accumulator deduplicates responses, filters sub-threshold stream durations, and estimates cost', () => {
  const acc = createTelemetryAccumulator();
  const r1 = parseGenMetadataBlob(
    makeGenMetadataBlob({
      modelId: 'gemini-4-neon',
      modelLabel: 'Gemini 4 Neon (XHigh)',
      inputTokens: 100_000,
      outputTokens: 2_000,
      responseOutputTokens: 600,
      thinkingOutputTokens: 1_400,
      cacheReadTokens: 900_000,
      responseId: 'dup-1',
      ttftSec: 4.0,
      streamSec: 10.0,
    }),
    0
  )!;
  const r1Dup = { ...r1, idx: 1 };
  const r2Tiny = parseGenMetadataBlob(
    makeGenMetadataBlob({
      modelId: 'gemini-4-neon',
      modelLabel: 'Gemini 4 Neon (XHigh)',
      inputTokens: 10_000,
      outputTokens: 100,
      responseOutputTokens: 40,
      thinkingOutputTokens: 60,
      cacheReadTokens: 90_000,
      responseId: 'tiny-2',
      ttftSec: 6.0,
      streamSec: 0.0, // Should NOT pollute tok/s
    }),
    2
  )!;

  assert.equal(ingestGenMetadataRow(acc, r1), true);
  assert.equal(ingestGenMetadataRow(acc, r1Dup), false);
  assert.equal(ingestGenMetadataRow(acc, r2Tiny), true);

  const snap = finalizeTelemetrySnapshot(acc, {
    cascadeId: 'cid-1',
    source: 'sqlite',
    startedAtMs: 1_700_000_000_000,
    lastUserInputMs: 1_700_000_010_000,
    lastUserMessage: '你好',
    nowMs: 1_700_000_020_000,
  });

  assert.equal(snap.requestCount, 2);
  assert.equal(snap.inputTokens, 110_000);
  assert.equal(snap.cacheReadTokens, 990_000);
  assert.equal(snap.outputTokens, 2_100);
  assert.equal(snap.totalTokens, 1_102_100);
  assert.ok(Math.abs((snap.cacheHitRate ?? 0) - 0.9) < 1e-6);
  assert.equal(snap.cacheWarn, false);
  assert.equal(snap.avgTps, 200);
  assert.equal(snap.avgTtftSec, 5);
  assert.equal(snap.costEstimated, true);
  assert.equal(snap.longContextRequests, 1);
  // r1 (1.0M total input > 200K -> $4/$18/$0.4): 0.1*4 + 0.9*0.4 + 0.002*18 = 0.796
  // r2Tiny (100K total input <= 200K -> $2/$12/$0.2): 0.01*2 + 0.09*0.2 + 0.0001*12 = 0.0392
  assert.ok(Math.abs((snap.estimatedCostUsd ?? 0) - 0.8352) < 1e-4);
});

test('resolveModelPricing covers Gemini (>200K tiers), Claude, GPT, and returns null for unknown models', () => {
  const neon = resolveModelPricing('gemini-4-neon', 'Gemini 4 Neon (XHigh)');
  assert.equal(neon?.inputPerM, 2.0);
  assert.equal(neon?.longContext?.thresholdTokens, 200_000);
  assert.equal(neon?.longContext?.inputPerM, 4.0);
  assert.equal(neon?.longContext?.outputPerM, 18.0);
  assert.equal(neon?.longContext?.cacheReadPerM, 0.4);

  const pro25 = resolveModelPricing('gemini-2.5-pro', 'Gemini 2.5 Pro');
  assert.equal(pro25?.inputPerM, 1.25);
  assert.equal(pro25?.longContext?.inputPerM, 2.5);
  assert.equal(pro25?.longContext?.outputPerM, 15.0);

  const hydro = resolveModelPricing('gemini-4-hydrogen', 'Gemini 4 Hydrogen (High)');
  assert.equal(hydro?.inputPerM, 0.5);
  assert.equal(hydro?.longContext, undefined);

  assert.equal(resolveModelPricing('claude-opus-5-5-high', 'Claude Opus 5.5 (High)')?.inputPerM, 5.0);
  assert.equal(resolveModelPricing('claude-sonnet-4-5', 'Claude Sonnet 4.5')?.inputPerM, 3.0);
  assert.equal(resolveModelPricing('unknown-model-xyz', ''), null);
});

test('extractLiveConversationStatus prioritizes waiting > background > running > completed > idle', () => {
  const mkState = (summary: Record<string, unknown>) => ({
    trajectorySummaries: { summaries: { 'c-1': summary } },
  });

  assert.equal(
    extractLiveConversationStatus(
      mkState({ status: 2, waitingSteps: [{ idx: 1 }], backgroundTaskCount: 2 }),
      'c-1'
    ).kind,
    'waiting'
  );
  assert.equal(
    extractLiveConversationStatus(
      mkState({ status: 2, waitingSteps: [], backgroundTaskCount: 2 }),
      'c-1'
    ).kind,
    'background'
  );
  assert.equal(
    extractLiveConversationStatus(
      mkState({ status: 2, waitingSteps: [], backgroundTaskCount: 0 }),
      'c-1',
      { runningStartMs: 1000 }
    ).kind,
    'running'
  );
  assert.equal(
    extractLiveConversationStatus(
      mkState({ status: 1, waitingSteps: [], backgroundTaskCount: 0 }),
      'c-1',
      { completedDurationMs: 45_000 }
    ).kind,
    'completed'
  );
  assert.equal(
    extractLiveConversationStatus(
      mkState({ status: 1, waitingSteps: [], backgroundTaskCount: 0 }),
      'c-1'
    ).kind,
    'idle'
  );
});

test('buildTelemetryFromMemorySteps produces a valid memory fallback snapshot', () => {
  const snap = buildTelemetryFromMemorySteps(
    'c-mem',
    [
      {
        metadata: {
          createdAt: { seconds: 1700000000, nanos: 0 },
          viewableAt: { seconds: 1700000003, nanos: 0 },
          finishedGeneratingAt: { seconds: 1700000013, nanos: 0 },
          modelLabel: 'Gemini 4 Neon (High)',
          modelUsage: {
            inputTokens: 1000,
            outputTokens: 1000,
            responseOutputTokens: 300,
            thinkingOutputTokens: 700,
            cacheReadTokens: 9000,
            responseId: 'mem-1',
          },
        },
      },
    ],
    'Gemini 4 Neon (High)'
  );
  assert.ok(snap);
  assert.equal(snap.source, 'memory');
  assert.equal(snap.requestCount, 1);
  assert.equal(snap.avgTps, 100);
  assert.equal(snap.avgTtftSec, 3);
});

test('formatting helpers render tokens, cost, clock, and Chinese verbose durations cleanly', () => {
  assert.equal(formatTelemetryTokens(240_990_000), '240.99M');
  assert.equal(formatTelemetryTokens(7_670_000), '7.67M');
  assert.equal(formatTelemetryTokens(966_300), '966.3K');
  assert.equal(formatTelemetryTokens(820), '820');
  assert.equal(formatCostUsd(72.34), '$72.34');
  assert.equal(formatCostUsd(4.856), '$4.86');
  assert.equal(formatCostUsd(0.004), '<$0.01');
  assert.equal(formatCostUsd(null), '--');
  assert.equal(formatElapsedVerbose(48_000), '48 秒');
  assert.equal(formatElapsedVerbose(1104_000), '18 分 24 秒');
  assert.equal(formatElapsedVerbose(7906_000), '2 小时 11 分 46 秒');
  assert.match(formatClockHms(Date.now()), /^\d{2}:\d{2}:\d{2}$/);
});

test('createConversationTelemetryReader reads SQLite incrementally and validates cascadeId', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-telemetry-test-'));
  const reader = createConversationTelemetryReader();
  const cid = '97a891b8-dec1-449a-ad48-0c20045ae822';
  const dbPath = path.join(dir, `${cid}.db`);

  try {
    // Rejects path traversal / invalid UUID
    const bad = await reader.read('../etc/passwd', dir);
    assert.equal(bad.ok, false);
    assert.equal(bad.snapshot, null);

    // Missing file returns ok with null snapshot
    const missing = await reader.read(cid, dir);
    assert.equal(missing.ok, true);
    assert.equal(missing.snapshot, null);

    // Create realistic SQLite DB with 2 gen_metadata rows + user step
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE gen_metadata (idx integer PRIMARY KEY, data blob, size integer NOT NULL DEFAULT 0);
      CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, metadata blob, step_payload blob);
    `);

    const metaFirst = pbBytesField(
      1,
      concatBytes(pbVarintField(1, 1796200000), pbVarintField(2, 0))
    );
    const userPayload = pbBytesField(19, pbStringField(2, '测试第一条消息'));
    db.prepare('INSERT INTO steps (idx, step_type, metadata, step_payload) VALUES (?, ?, ?, ?)').run(
      0,
      14,
      metaFirst,
      userPayload
    );

    const b0 = makeGenMetadataBlob({
      modelId: 'gemini-4-neon',
      modelLabel: 'Gemini 4 Neon (XHigh)',
      inputTokens: 1000,
      outputTokens: 500,
      cacheReadTokens: 9000,
      responseId: 'r0',
      ttftSec: 2,
      streamSec: 5,
    });
    const b1 = makeGenMetadataBlob({
      modelId: 'gemini-4-neon',
      modelLabel: 'Gemini 4 Neon (XHigh)',
      inputTokens: 2000,
      outputTokens: 1000,
      cacheReadTokens: 18000,
      responseId: 'r1',
      ttftSec: 4,
      streamSec: 10,
    });
    db.prepare('INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, ?)').run(0, b0, b0.length);
    db.prepare('INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, ?)').run(1, b1, b1.length);

    const first = await reader.read(cid, dir);
    assert.equal(first.ok, true);
    assert.ok(first.snapshot);
    assert.equal(first.snapshot.requestCount, 2);
    assert.equal(first.snapshot.inputTokens, 3000);
    assert.equal(first.snapshot.cacheReadTokens, 27000);
    assert.equal(first.snapshot.outputTokens, 1500);
    assert.equal(first.snapshot.lastUserMessage, '测试第一条消息');
    assert.equal(first.snapshot.startedAtMs, 1796200000000);

    // Append row 2 + newer user step and ensure incremental read updates totals cleanly
    const b2 = makeGenMetadataBlob({
      modelId: 'gemini-4-neon',
      modelLabel: 'Gemini 4 Neon (XHigh)',
      inputTokens: 500,
      outputTokens: 500,
      cacheReadTokens: 20000,
      responseId: 'r2',
      ttftSec: 3,
      streamSec: 5,
    });
    db.prepare('INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, ?)').run(2, b2, b2.length);
    db.prepare('INSERT INTO steps (idx, step_type, metadata, step_payload) VALUES (?, ?, ?, ?)').run(
      5,
      14,
      pbBytesField(1, concatBytes(pbVarintField(1, 1796200500), pbVarintField(2, 0))),
      pbBytesField(19, pbStringField(2, '最新一条用户输入'))
    );
    db.close();

    // Bump mtime slightly to guarantee stat signature change on fast filesystems
    const future = new Date(Date.now() + 2000);
    fs.utimesSync(dbPath, future, future);

    const second = await reader.read(cid, dir);
    assert.equal(second.ok, true);
    assert.ok(second.snapshot);
    assert.equal(second.snapshot.requestCount, 3);
    assert.equal(second.snapshot.inputTokens, 3500);
    assert.equal(second.snapshot.cacheReadTokens, 47000);
    assert.equal(second.snapshot.outputTokens, 2000);
    assert.equal(second.snapshot.lastUserMessage, '最新一条用户输入');
  } finally {
    reader.clear();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createConversationTelemetryReader aggregates multi-DB quota usage by time window and model pool', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-quota-usage-test-'));
  const reader = createConversationTelemetryReader();
  try {
    const nowSec = Math.floor(Date.now() / 1000);
    const nowMs = nowSec * 1000;
    const cidA = '11111111-1111-4111-8111-111111111111';
    const cidB = '22222222-2222-4222-8222-222222222222';
    const dbAPath = path.join(dir, `${cidA}.db`);
    const dbBPath = path.join(dir, `${cidB}.db`);

    const initDb = (p: string) => {
      const db = new DatabaseSync(p);
      db.exec(`
        CREATE TABLE gen_metadata (idx integer PRIMARY KEY, data blob, size integer NOT NULL DEFAULT 0);
        CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, metadata blob, step_payload blob);
      `);
      return db;
    };

    const tsMeta = (sec: number) =>
      pbBytesField(1, concatBytes(pbVarintField(1, sec), pbVarintField(2, 0)));

    // DB A: 1 old Gemini row (10h ago), 1 recent Gemini row (1h ago, >200K), 1 recent Claude row (30m ago)
    const dbA = initDb(dbAPath);
    dbA.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(0, 14, tsMeta(nowSec - 10 * 3600));
    dbA.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(1, 14, tsMeta(nowSec - 3600));
    dbA.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(2, 14, tsMeta(nowSec - 1800));

    const oldGem = makeGenMetadataBlob({
      modelId: 'gemini-4-neon',
      modelLabel: 'Gemini 4 Neon (XHigh)',
      inputTokens: 50_000,
      outputTokens: 1_000,
      cacheReadTokens: 50_000,
      responseId: 'a-old',
      lastStepIndex: 0,
    });
    const recentGem = makeGenMetadataBlob({
      modelId: 'gemini-4-neon',
      modelLabel: 'Gemini 4 Neon (XHigh)',
      inputTokens: 50_000,
      outputTokens: 2_000,
      cacheReadTokens: 250_000, // 300K total input -> >200K tier!
      responseId: 'a-gem',
      lastStepIndex: 1,
    });
    const recentClaude = makeGenMetadataBlob({
      modelId: 'claude-opus-5-5-high',
      modelLabel: 'Claude Opus 5.5 (High)',
      inputTokens: 100_000,
      outputTokens: 2_000,
      cacheReadTokens: 100_000,
      responseId: 'a-cla',
      lastStepIndex: 2,
    });
    dbA.prepare('INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, ?)').run(0, oldGem, oldGem.length);
    dbA.prepare('INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, ?)').run(1, recentGem, recentGem.length);
    dbA.prepare('INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, ?)').run(2, recentClaude, recentClaude.length);
    dbA.close();

    // DB B: 1 recent Gemini Hydrogen row (2h ago)
    const dbB = initDb(dbBPath);
    dbB.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(0, 14, tsMeta(nowSec - 2 * 3600));
    const hydro = makeGenMetadataBlob({
      modelId: 'gemini-4-hydrogen',
      modelLabel: 'Gemini 4 Hydrogen (High)',
      inputTokens: 20_000,
      outputTokens: 1_000,
      cacheReadTokens: 80_000,
      responseId: 'b-hydro',
      lastStepIndex: 0,
    });
    dbB.prepare('INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, ?)').run(0, hydro, hydro.length);
    dbB.close();

    const windows = [
      { key: 'gem-5h', pool: 'gemini' as const, startMs: nowMs - 5 * 3600_000, endMs: nowMs + 60_000 },
      { key: 'gem-7d', pool: 'gemini' as const, startMs: nowMs - 7 * 86400_000, endMs: nowMs + 60_000 },
      { key: 'cla-7d', pool: 'third_party' as const, startMs: nowMs - 7 * 86400_000, endMs: nowMs + 60_000 },
    ];

    const res1 = await reader.readQuotaUsage(windows, dir);
    assert.equal(res1.ok, true);
    assert.ok(res1.snapshot);
    assert.equal(res1.snapshot.scannedDbCount, 2);

    // gem-5h excludes oldGem (10h ago), includes recentGem + hydro
    const g5 = res1.snapshot.buckets['gem-5h'];
    assert.equal(g5.requestCount, 2);
    assert.equal(g5.longContextRequests, 1);
    assert.equal(g5.totalTokens, 403_000);
    // recentGem (>200K: 0.05*4 + 0.25*0.4 + 0.002*18 = 0.336) + hydro (0.02*0.5 + 0.08*0.05 + 0.001*3 = 0.017) = 0.353
    assert.ok(Math.abs(g5.estimatedCostUsd - 0.353) < 1e-4);

    // gem-7d includes all 3 Gemini rows
    assert.equal(res1.snapshot.buckets['gem-7d'].requestCount, 3);

    // cla-7d includes only Claude row
    const c7 = res1.snapshot.buckets['cla-7d'];
    assert.equal(c7.requestCount, 1);
    // 0.1*5 + 0.1*0.5 + 0.002*25 = 0.60
    assert.ok(Math.abs(c7.estimatedCostUsd - 0.6) < 1e-4);

    // Warm cache hit returns identical totals
    const res2 = await reader.readQuotaUsage(windows, dir);
    assert.equal(res2.ok, true);
    assert.equal(res2.snapshot?.buckets['gem-5h'].requestCount, 2);

    // Invalid empty windows rejected cleanly
    const bad = await reader.readQuotaUsage([], dir);
    assert.equal(bad.ok, false);
  } finally {
    reader.clear();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('telemetry timing helpers merge parallel tool intervals and format compact durations', () => {
  const pbTs = (sec: number, nanos = 0) =>
    concatBytes(pbVarintField(1, sec), pbVarintField(2, nanos));
  const stepMeta = concatBytes(
    pbBytesField(1, pbTs(1796200000, 0)),
    pbBytesField(7, pbTs(1796200001, 0)),
    pbBytesField(32, pbTs(1796200002, 0)),
    pbBytesField(8, pbTs(1796200007, 500_000_000))
  );
  const timing = parseStepMetadataTiming(stepMeta);
  assert.ok(timing);
  assert.equal(timing.createdAtMs, 1796200000000);
  assert.equal(timing.startedAtMs, 1796200002000);
  assert.equal(timing.completedAtMs, 1796200007500);

  const iv = resolveToolExecutionInterval(timing);
  assert.deepEqual(iv, { startMs: 1796200002000, endMs: 1796200007500 });

  // Overlapping parallel tool calls [1000..6000] and [3000..8000] merge to [1000..8000] (7s), plus [10000..12000] (2s) = 9s
  const merged = mergeTimeIntervalsMs([
    { startMs: 3000, endMs: 8000 },
    { startMs: 10000, endMs: 12000 },
    { startMs: 1000, endMs: 6000 },
  ]);
  assert.equal(merged.length, 2);
  assert.equal(sumTimeIntervalsSec(merged), 9);

  assert.equal(formatCompactDurationSec(1.24, true), '1.2秒');
  assert.equal(formatCompactDurationSec(45.2, true), '45秒');
  assert.equal(formatCompactDurationSec(252, true), '4分12秒');
  assert.equal(formatCompactDurationSec(68, true), '1分08秒');
  assert.equal(formatCompactDurationSec(252, false), '4m 12s');
  assert.equal(formatCompactDurationSec(0, true), '--');
});

test('SQLite telemetry reader computes turnCount, stepCount, peak/latest TPS, speedHistory, modelTimeSec, and merged toolTimeSec', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-telemetry-rich-'));
  const reader = createConversationTelemetryReader();
  const cid = '33333333-3333-4333-8333-333333333333';
  const dbPath = path.join(dir, `${cid}.db`);

  try {
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE gen_metadata (idx integer PRIMARY KEY, data blob, size integer NOT NULL DEFAULT 0);
      CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, metadata blob, step_payload blob);
    `);

    const pbTs = (sec: number) => concatBytes(pbVarintField(1, sec), pbVarintField(2, 0));
    const userMeta = (sec: number) => pbBytesField(1, pbTs(sec));
    const toolMeta = (startSec: number, endSec?: number) => {
      const parts = [pbBytesField(1, pbTs(startSec)), pbBytesField(32, pbTs(startSec))];
      if (endSec !== undefined) parts.push(pbBytesField(8, pbTs(endSec)));
      return concatBytes(...parts);
    };

    // 2 user turns, 2 planner steps, 3 tool steps (two overlapping [1010..1015] & [1012..1018] => 8s, plus 1 pending tool)
    db.prepare('INSERT INTO steps (idx, step_type, metadata, step_payload) VALUES (?, ?, ?, ?)').run(
      0,
      14,
      userMeta(1796201000),
      pbBytesField(19, pbStringField(2, '第一轮'))
    );
    db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(
      1,
      15,
      userMeta(1796201008)
    );
    db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(
      2,
      132,
      toolMeta(1796201010, 1796201015)
    );
    db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(
      3,
      132,
      toolMeta(1796201012, 1796201018)
    );
    db.prepare('INSERT INTO steps (idx, step_type, metadata, step_payload) VALUES (?, ?, ?, ?)').run(
      4,
      14,
      userMeta(1796201020),
      pbBytesField(19, pbStringField(2, '第二轮'))
    );
    db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(
      5,
      15,
      userMeta(1796201032)
    );
    // In-flight tool step without completedAt yet
    db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(
      6,
      132,
      toolMeta(1796201033)
    );

    const g0 = makeGenMetadataBlob({
      modelId: 'gemini-4-neon',
      modelLabel: 'Gemini 4 Neon (XHigh)',
      inputTokens: 1000,
      outputTokens: 600,
      cacheReadTokens: 9000,
      responseId: 'rich-0',
      ttftSec: 2,
      streamSec: 5, // 120 tok/s
      lastStepIndex: 1,
    });
    const g1 = makeGenMetadataBlob({
      modelId: 'gemini-4-neon',
      modelLabel: 'Gemini 4 Neon (XHigh)',
      inputTokens: 1000,
      outputTokens: 800,
      cacheReadTokens: 19000,
      responseId: 'rich-1',
      ttftSec: 3,
      streamSec: 10, // 80 tok/s
      lastStepIndex: 5,
    });
    db.prepare('INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, ?)').run(0, g0, g0.length);
    db.prepare('INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, ?)').run(1, g1, g1.length);

    const r1 = await reader.read(cid, dir);
    assert.equal(r1.ok, true);
    assert.ok(r1.snapshot);
    assert.equal(r1.snapshot.turnCount, 2);
    assert.equal(r1.snapshot.stepCount, 7);
    assert.equal(r1.snapshot.peakTps, 120);
    assert.equal(r1.snapshot.latestTps, 80);
    assert.equal(r1.snapshot.modelTimeSec, 20); // (2+5) + (3+10)
    assert.equal(r1.snapshot.toolTimeSec, 8); // merged [10..15] + [12..18]
    assert.equal(r1.snapshot.speedHistory?.length, 2);
    assert.equal(r1.snapshot.speedHistory?.[0]?.seq, 1);
    assert.equal(r1.snapshot.speedHistory?.[0]?.tps, 120);
    assert.equal(r1.snapshot.speedHistory?.[0]?.timestampMs, 1796201008000);
    assert.equal(r1.snapshot.speedHistory?.[1]?.tps, 80);

    // Complete pending tool step #6 (4 seconds duration) and verify incremental re-check picks it up
    db.prepare('UPDATE steps SET metadata = ? WHERE idx = 6').run(toolMeta(1796201033, 1796201037));
    db.close();
    const future = new Date(Date.now() + 3000);
    fs.utimesSync(dbPath, future, future);

    const r2 = await reader.read(cid, dir);
    assert.equal(r2.ok, true);
    assert.equal(r2.snapshot?.toolTimeSec, 12); // 8s + 4s
    assert.equal(r2.snapshot?.turnCount, 2);
    assert.equal(r2.snapshot?.stepCount, 7);
  } finally {
    reader.clear();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('getSqliteFileStatInfo ignores 0-byte WAL mtime churn and tracks non-empty WAL changes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-wal-sig-test-'));
  const dbPath = path.join(dir, 'sample.db');
  const walPath = `${dbPath}-wal`;
  try {
    fs.writeFileSync(dbPath, Buffer.from('sqlite-placeholder'));
    const oldTime = new Date(Date.now() - 86_400_000);
    fs.utimesSync(dbPath, oldTime, oldTime);

    const baseInfo = getSqliteFileStatInfo(dbPath);
    assert.ok(baseInfo);
    assert.ok(baseInfo.signature.endsWith(':0:0'));

    // Empty 0-byte -wal with a brand-new mtime must NOT invalidate signature or bump mtimeMs.
    fs.writeFileSync(walPath, Buffer.alloc(0));
    const newerTime = new Date(Date.now() + 5_000);
    fs.utimesSync(walPath, newerTime, newerTime);
    const zeroWalInfo = getSqliteFileStatInfo(dbPath);
    assert.ok(zeroWalInfo);
    assert.equal(zeroWalInfo.signature, baseInfo.signature);
    assert.equal(zeroWalInfo.mtimeMs, baseInfo.mtimeMs);

    // Non-empty -wal MUST change signature and advance mtimeMs.
    fs.writeFileSync(walPath, Buffer.alloc(4096, 7));
    fs.utimesSync(walPath, newerTime, newerTime);
    const activeWalInfo = getSqliteFileStatInfo(dbPath);
    assert.ok(activeWalInfo);
    assert.notEqual(activeWalInfo.signature, baseInfo.signature);
    assert.ok(activeWalInfo.mtimeMs > baseInfo.mtimeMs);

    // Truncating -wal back to 0 bytes restores canonical :0:0 and differs from active WAL sig.
    fs.writeFileSync(walPath, Buffer.alloc(0));
    const truncatedInfo = getSqliteFileStatInfo(dbPath);
    assert.ok(truncatedInfo);
    assert.notEqual(truncatedInfo.signature, activeWalInfo.signature);
    assert.equal(truncatedInfo.signature, baseInfo.signature);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('usage sync head-sliced steps.metadata resolves field 1 both within and beyond 64-byte head', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-step-head-test-'));
  const cacheDb = path.join(dir, 'usage-cache.db');
  const cid = '44444444-4444-4444-8444-444444444444';
  const dbPath = path.join(dir, `${cid}.db`);
  const store = createUsageStore({ idleEvictMs: 0 });
  try {
    const nowSec = Math.floor(Date.now() / 1000);
    const tsHeadSec = nowSec - 1800;
    const tsLateSec = nowSec - 600;
    const pbTs = (sec: number) => pbBytesField(1, concatBytes(pbVarintField(1, sec), pbVarintField(2, 0)));
    const bigPad = pbBytesField(4, new Uint8Array(256).fill(65));

    // Step 1: field 1 at offset 0 followed by 256-byte field 4 (fast 64-byte head path).
    const metaFast = concatBytes(pbTs(tsHeadSec), bigPad);
    // Step 2: 256-byte field 4 BEFORE field 1 (forces full-BLOB fallback path).
    const metaFallback = concatBytes(bigPad, pbTs(tsLateSec));

    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, metadata blob, step_payload blob);
      CREATE TABLE gen_metadata (idx integer PRIMARY KEY, data blob, size integer NOT NULL DEFAULT 0);
    `);
    db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(1, 15, metaFast);
    db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)').run(2, 15, metaFallback);

    const g0 = makeGenMetadataBlob({
      modelId: 'gemini-4-neon',
      modelLabel: 'Gemini 4 Neon',
      inputTokens: 10_000,
      outputTokens: 500,
      cacheReadTokens: 20_000,
      responseId: 'head-0',
      lastStepIndex: 1,
    });
    const g1 = makeGenMetadataBlob({
      modelId: 'gemini-4-neon',
      modelLabel: 'Gemini 4 Neon',
      inputTokens: 10_000,
      outputTokens: 500,
      cacheReadTokens: 20_000,
      responseId: 'head-1',
      lastStepIndex: 2,
    });
    db.prepare('INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, ?)').run(0, g0, g0.length);
    db.prepare('INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, ?)').run(1, g1, g1.length);
    db.close();

    const reader = createConversationTelemetryReader({ store });
    const res = await reader.readQuotaUsage(
      [
        {
          key: 'only-late',
          pool: 'gemini',
          startMs: (tsLateSec - 60) * 1000,
          endMs: (tsLateSec + 60) * 1000,
        },
        {
          key: 'both',
          pool: 'gemini',
          startMs: (tsHeadSec - 60) * 1000,
          endMs: (tsLateSec + 60) * 1000,
        },
      ],
      dir,
      cacheDb
    );
    assert.equal(res.ok, true);
    assert.equal(fs.existsSync(cacheDb), true);
    assert.equal(res.snapshot?.buckets['only-late'].requestCount, 1);
    assert.equal(res.snapshot?.buckets['both'].requestCount, 2);
  } finally {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('telemetry reader prunes long stepTsMap cleanly and falls back to SQLite PK lookup on incremental miss', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-step-prune-test-'));
  const reader = createConversationTelemetryReader({ idleEvictMs: 0 });
  const cid = '55555555-5555-4555-8555-555555555555';
  const dbPath = path.join(dir, `${cid}.db`);
  try {
    const baseSec = 1796200000;
    const tsMeta = (sec: number) =>
      pbBytesField(1, concatBytes(pbVarintField(1, sec), pbVarintField(2, 0)));

    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, metadata blob, step_payload blob);
      CREATE TABLE gen_metadata (idx integer PRIMARY KEY, data blob, size integer NOT NULL DEFAULT 0);
    `);
    const insStep = db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)');
    db.exec('BEGIN');
    for (let i = 0; i < 600; i += 1) {
      insStep.run(i, 15, tsMeta(baseSec + i));
    }
    db.exec('COMMIT');

    const g0 = makeGenMetadataBlob({
      modelId: 'gemini-4-neon',
      modelLabel: 'Gemini 4 Neon',
      inputTokens: 1000,
      outputTokens: 500,
      responseId: 'prune-0',
      ttftSec: 1,
      streamSec: 5,
      lastStepIndex: 599,
    });
    db.prepare('INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, ?)').run(0, g0, g0.length);

    const first = await reader.read(cid, dir);
    assert.equal(first.ok, true);
    assert.equal(first.snapshot?.stepCount, 600);
    assert.equal(first.snapshot?.speedHistory?.[0]?.timestampMs, (baseSec + 599) * 1000);

    // Append a new gen_metadata row pointing to step idx=10 (pruned from the 512-entry tail map).
    const g1 = makeGenMetadataBlob({
      modelId: 'gemini-4-neon',
      modelLabel: 'Gemini 4 Neon',
      inputTokens: 1000,
      outputTokens: 600,
      responseId: 'prune-1',
      ttftSec: 1,
      streamSec: 5,
      lastStepIndex: 10,
    });
    db.prepare('INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, ?)').run(1, g1, g1.length);
    db.close();

    const future = new Date(Date.now() + 3000);
    fs.utimesSync(dbPath, future, future);

    const second = await reader.read(cid, dir);
    assert.equal(second.ok, true);
    assert.equal(second.snapshot?.speedHistory?.length, 2);
    assert.equal(second.snapshot?.speedHistory?.[1]?.timestampMs, (baseSec + 10) * 1000);
  } finally {
    reader.clear();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('SQLite telemetry reader computes per-model intra-session trends and same-model 24h/7d/30d/all baselines excluding active conversation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-tel-speed-base-'));
  const cacheDbFile = path.join(dir, 'usage-cache.db');
  const store = createUsageStore({ idleEvictMs: 0 });
  const reader = createConversationTelemetryReader({ store, idleEvictMs: 0 });
  const prevDateNow = Date.now;
  const fixedNowMs = new Date(2026, 5, 15, 14, 12, 0).getTime();
  const nowSec = Math.floor(fixedNowMs / 1000);
  const DAY_SEC = 86_400;

  const writeConvDb = (
    cid: string,
    rows: ReadonlyArray<{
      modelId: string;
      modelLabel: string;
      outputTokens: number;
      streamSec: number;
      ttftSec: number;
      tsSec: number;
      inputTokens?: number;
      cacheReadTokens?: number;
    }>
  ) => {
    const dbPath = path.join(dir, `${cid}.db`);
    const db = new DatabaseSync(dbPath);
    db.exec(
      'CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, step_payload BLOB, metadata BLOB);' +
        'CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB, size INTEGER);'
    );
    const insStep = db.prepare('INSERT INTO steps (idx, step_type, step_payload, metadata) VALUES (?, ?, ?, ?)');
    const insGen = db.prepare('INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, ?)');
    rows.forEach((r, idx) => {
      const meta = pbBytesField(1, concatBytes(pbVarintField(1, r.tsSec), pbVarintField(2, 0)));
      insStep.run(idx, 15, new Uint8Array(), meta);
      const blob = makeGenMetadataBlob({
        modelId: r.modelId,
        modelLabel: r.modelLabel,
        inputTokens: r.inputTokens ?? 1000,
        cacheReadTokens: r.cacheReadTokens ?? 19_000,
        outputTokens: r.outputTokens,
        responseId: `${cid}-r${idx}`,
        ttftSec: r.ttftSec,
        streamSec: r.streamSec,
        lastStepIndex: idx,
      });
      insGen.run(idx, blob, blob.length);
    });
    db.close();
  };

  try {
    Date.now = () => fixedNowMs;
    const oldestCid = '00000000-0000-4000-8000-000000000001';
    const d12Cid = '11111111-1111-4111-8111-111111111111';
    const recentCid = '22222222-2222-4222-8222-222222222222';
    const activeCid = '33333333-3333-4333-8333-333333333333';

    // 45 days ago: 5 Neon calls at 80 tok/s, TTFT 12s (contributes to 'all' only)
    writeConvDb(
      oldestCid,
      Array.from({ length: 5 }, (_, i) => ({
        modelId: 'gemini-4-neon',
        modelLabel: 'Gemini 4 Neon',
        outputTokens: 400,
        streamSec: 5,
        ttftSec: 12,
        tsSec: nowSec - 45 * DAY_SEC + i * 30,
      }))
    );

    // 12 days ago: 5 Neon calls at 100 tok/s, TTFT 10s (contributes to '30d' and 'all')
    writeConvDb(
      d12Cid,
      Array.from({ length: 5 }, (_, i) => ({
        modelId: 'gemini-4-neon',
        modelLabel: 'Gemini 4 Neon',
        outputTokens: 500,
        streamSec: 5,
        ttftSec: 10,
        tsSec: nowSec - 12 * DAY_SEC + i * 30,
      }))
    );

    // 4 hours ago (inside 24h): 5 Neon calls at 160 tok/s, TTFT 6s (contributes to '24h', '7d', '30d', 'all')
    // Plus 2 sparse Opus calls (below MIN_24H=3 and MIN_AGG=5 -> no baseline)
    writeConvDb(recentCid, [
      ...Array.from({ length: 5 }, (_, i) => ({
        modelId: 'gemini-4-neon',
        modelLabel: 'Gemini 4 Neon (High)',
        outputTokens: 800,
        streamSec: 5,
        ttftSec: 6,
        tsSec: nowSec - 4 * 3600 + i * 30,
      })),
      ...Array.from({ length: 2 }, (_, i) => ({
        modelId: 'claude-opus-5-5-high',
        modelLabel: 'Claude Opus 5.5 (High)',
        outputTokens: 600,
        streamSec: 5,
        ttftSec: 3,
        tsSec: nowSec - 4 * 3600 + 300 + i * 30,
      })),
    ]);

    // Active session (today): 3 fast Neon calls (150 tok/s, TTFT 7s), 2 Hydrogen calls (300 tok/s, TTFT 4s),
    // then 3 slower Neon calls (100 tok/s, TTFT 11s) -> tests multi-model filtering & non-overlapping intra split.
    writeConvDb(activeCid, [
      { modelId: 'gemini-4-neon', modelLabel: 'Gemini 4 Neon', inputTokens: 1300, cacheReadTokens: 8700, outputTokens: 750, streamSec: 5, ttftSec: 7, tsSec: nowSec - 600 },
      { modelId: 'gemini-4-neon', modelLabel: 'Gemini 4 Neon', inputTokens: 1300, cacheReadTokens: 8700, outputTokens: 750, streamSec: 5, ttftSec: 7, tsSec: nowSec - 540 },
      { modelId: 'gemini-4-neon', modelLabel: 'Gemini 4 Neon', inputTokens: 1300, cacheReadTokens: 8700, outputTokens: 750, streamSec: 5, ttftSec: 7, tsSec: nowSec - 480 },
      { modelId: 'gemini-4-hydrogen', modelLabel: 'Gemini 4 Hydrogen', inputTokens: 4000, cacheReadTokens: 6000, outputTokens: 1500, streamSec: 5, ttftSec: 4, tsSec: nowSec - 420 },
      { modelId: 'gemini-4-hydrogen', modelLabel: 'Gemini 4 Hydrogen', inputTokens: 4000, cacheReadTokens: 6000, outputTokens: 1500, streamSec: 5, ttftSec: 4, tsSec: nowSec - 360 },
      { modelId: 'gemini-4-neon', modelLabel: 'Gemini 4 Neon', inputTokens: 1300, cacheReadTokens: 8700, outputTokens: 500, streamSec: 5, ttftSec: 11, tsSec: nowSec - 300 },
      { modelId: 'gemini-4-neon', modelLabel: 'Gemini 4 Neon', inputTokens: 1300, cacheReadTokens: 8700, outputTokens: 500, streamSec: 5, ttftSec: 11, tsSec: nowSec - 240 },
      { modelId: 'gemini-4-neon', modelLabel: 'Gemini 4 Neon', inputTokens: 1300, cacheReadTokens: 8700, outputTokens: 500, streamSec: 5, ttftSec: 11, tsSec: nowSec - 180 },
    ]);

    const res = await reader.read(activeCid, dir, cacheDbFile);
    assert.equal(res.ok, true);
    assert.ok(res.snapshot);
    assert.equal(res.snapshot.activeModel, 'Gemini 4 Neon');
    // activeSpeedHistory contains ONLY the 6 Neon points (Hydrogen 300 tok/s excluded)
    assert.equal(res.snapshot.activeSpeedHistory?.length, 6);
    assert.ok(res.snapshot.activeSpeedHistory?.every((s) => s.modelId === 'gemini-4-neon'));

    const neon = res.snapshot.modelSpeeds?.find((m) => m.model === 'Gemini 4 Neon');
    const hydro = res.snapshot.modelSpeeds?.find((m) => m.model === 'Gemini 4 Hydrogen');
    assert.ok(neon);
    assert.ok(hydro);

    // Active Neon session: avg = (2250+1500)/30 = 125 tok/s, avgTtft = 9s
    assert.equal(neon.calls, 6);
    assert.equal(neon.avgTps, 125);
    assert.equal(neon.avgTtftSec, 9);
    // Intra split (6 samples -> first 3 vs last 3, zero overlap): 150 vs 100 tok/s, 7s vs 11s TTFT
    assert.equal(neon.intraFirstHalfTps, 150);
    assert.equal(neon.intraRecentTps, 100);
    assert.equal(neon.intraFirstHalfTtftSec, 7);
    assert.equal(neon.intraRecentTtftSec, 11);

    // Same-model pure time-window baselines exclude activeCid completely:
    // h24 = recentCid (160 tok/s, 6s)
    // d7  = recentCid (160 tok/s, 6s)
    // d30 = recentCid + d12Cid = (4000+2500)/50 = 130 tok/s, TTFT = (30+50)/10 = 8s
    // all = recentCid + d12Cid + oldestCid = (4000+2500+2000)/75 = 113.333 tok/s, TTFT = (30+50+60)/15 = 9.333s
    assert.equal(neon.baselines?.h24?.avgTps, 160);
    assert.equal(neon.baselines?.h24?.avgTtftSec, 6);
    assert.equal(neon.baselines?.h24?.cacheHitRate, 0.95);
    assert.equal(neon.baselines?.d7?.avgTps, 160);
    assert.equal(neon.baselines?.d7?.avgTtftSec, 6);
    assert.equal(neon.baselines?.d7?.cacheHitRate, 0.95);
    assert.equal(neon.baselines?.d30?.avgTps, 130);
    assert.equal(neon.baselines?.d30?.avgTtftSec, 8);
    assert.equal(neon.baselines?.d30?.cacheHitRate, 0.95);
    assert.ok(Math.abs((neon.baselines?.all?.avgTps ?? 0) - 8500 / 75) < 0.01);
    assert.ok(Math.abs((neon.baselines?.all?.avgTtftSec ?? 0) - 140 / 15) < 0.01);
    assert.equal(neon.baselines?.all?.cacheHitRate, 0.95);
    assert.equal(neon.cacheSamples, 6);
    assert.ok(Math.abs((neon.cacheHitRate ?? 0) - 0.87) < 0.0001);

    // Per-dimension speed trends reflect each window's time-bucketed weighted TPS:
    // h24: recentCid (4h ago, 160 tok/s, 5 reqs) + activeCid (today, 125 tok/s, 6 reqs)
    assert.ok(neon.baselines?.h24?.trend && neon.baselines.h24.trend.length === 2);
    assert.equal(neon.baselines.h24.trend[0]?.tps, 160);
    assert.equal(neon.baselines.h24.trend[0]?.n, 5);
    assert.equal(neon.baselines.h24.trend[1]?.tps, 125);
    assert.equal(neon.baselines.h24.trend[1]?.n, 6);
    // d30: d12Cid (12d ago, 100 tok/s, 5 reqs) + today's combined Neon bucket
    assert.ok(neon.baselines?.d30?.trend && neon.baselines.d30.trend.length === 2);
    assert.equal(neon.baselines.d30.trend[0]?.tps, 100);
    assert.equal(neon.baselines.d30.trend[0]?.n, 5);
    assert.equal(neon.baselines.d30.trend[1]?.n, 11);
    // all: oldestCid (45d ago, 80 tok/s) + d12Cid (12d ago, 100 tok/s) + today
    assert.ok(neon.baselines?.all?.trend && neon.baselines.all.trend.length === 3);
    assert.equal(neon.baselines.all.trend[0]?.tps, 80);
    assert.equal(neon.baselines.all.trend[1]?.tps, 100);
    assert.equal(neon.baselines.all.trend[2]?.n, 11);

    // Hydrogen has no other sessions in history -> baselines undefined
    assert.equal(hydro.baselines, undefined);
    assert.equal(hydro.intraFirstHalfTps, null);

    // Verify resolveModelSpeedCompare across all 4 pure time windows (including cache hit pp delta & cold-start gate)
    const cmp24h = resolveModelSpeedCompare(neon, '24h');
    assert.equal(cmp24h.tpsDeltaPct, computeSpeedDeltaPct(125, 160));
    assert.equal(cmp24h.ttftDeltaPct, 50);
    assert.equal(cmp24h.cacheDeltaPp, -8);
    assert.equal(cmp24h.intraSlowPct, 33);

    const coldCmp = resolveModelSpeedCompare({ ...neon, cacheSamples: 5 }, '7d');
    assert.equal(coldCmp.cacheDeltaPp, null);

    const cmp30d = resolveModelSpeedCompare(neon, '30d');
    assert.equal(cmp30d.tpsDeltaPct, -4);
    assert.equal(cmp30d.ttftDeltaPct, 13);

    const cmpAll = resolveModelSpeedCompare(neon, 'all');
    assert.equal(cmpAll.tpsDeltaPct, 10);
    assert.equal(cmpAll.ttftDeltaPct, -4);
  } finally {
    Date.now = prevDateNow;
    reader.clear();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ingestGenMetadataRow rejects >1000 tok/s, buffered thinking flushes, and short post-TTFT bursts', () => {
  const acc = createTelemetryAccumulator();
  // Genuine short fast-TTFT stream (160 tok/s) -> kept cleanly
  ingestGenMetadataRow(acc, {
    idx: 0,
    maxStepIdx: 0,
    modelNum: 1,
    modelId: 'gemini-4-neon',
    modelLabel: 'Gemini 4 Neon',
    inputTokens: 1000,
    outputTokens: 240,
    responseOutputTokens: 200,
    thinkingOutputTokens: 40,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    ttftSec: 1.2,
    streamSec: 1.5,
    dedupKey: 'k0',
    hasError: false,
    errorCode: 0,
    errorMessage: '',
  });

  // Server-buffered thinking flush: 3689 thinking + 45 response over 1.682s after 24.2s TTFT -> 2220.6 tok/s (must be ignored)
  ingestGenMetadataRow(acc, {
    idx: 1,
    maxStepIdx: 1,
    modelNum: 1,
    modelId: 'gemini-4-neon',
    modelLabel: 'Gemini 4 Neon',
    inputTokens: 1000,
    outputTokens: 3734,
    responseOutputTokens: 45,
    thinkingOutputTokens: 3689,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    ttftSec: 24.216,
    streamSec: 1.682,
    dedupKey: 'k1',
    hasError: false,
    errorCode: 0,
    errorMessage: '',
  });

  // Sub-1000 buffered thinking flush: 831 thinking + 26 response over 1.144s after 11.25s TTFT -> 749.3 tok/s (must be ignored)
  ingestGenMetadataRow(acc, {
    idx: 2,
    maxStepIdx: 2,
    modelNum: 1,
    modelId: 'gemini-4-neon',
    modelLabel: 'Gemini 4 Neon',
    inputTokens: 1000,
    outputTokens: 857,
    responseOutputTokens: 26,
    thinkingOutputTokens: 831,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    ttftSec: 11.258,
    streamSec: 1.144,
    dedupKey: 'k2',
    hasError: false,
    errorCode: 0,
    errorMessage: '',
  });

  // Short <2s buffered response/tool burst after long TTFT: 1048 tok over 1.37s after 18.13s TTFT -> 765 tok/s (must be ignored)
  ingestGenMetadataRow(acc, {
    idx: 3,
    maxStepIdx: 3,
    modelNum: 1,
    modelId: 'gemini-4-neon',
    modelLabel: 'Gemini 4 Neon',
    inputTokens: 1000,
    outputTokens: 1048,
    responseOutputTokens: 974,
    thinkingOutputTokens: 74,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    ttftSec: 18.13,
    streamSec: 1.37,
    dedupKey: 'k3',
    hasError: false,
    errorCode: 0,
    errorMessage: '',
  });

  // Genuine sustained 10s streaming output (180 tok/s) -> becomes peakTps and keeps sparkline/peak consistent
  ingestGenMetadataRow(acc, {
    idx: 4,
    maxStepIdx: 4,
    modelNum: 1,
    modelId: 'gemini-4-neon',
    modelLabel: 'Gemini 4 Neon',
    inputTokens: 1000,
    outputTokens: 1800,
    responseOutputTokens: 1000,
    thinkingOutputTokens: 800,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    ttftSec: 6.0,
    streamSec: 10.0,
    dedupKey: 'k4',
    hasError: false,
    errorCode: 0,
    errorMessage: '',
  });

  const snap = finalizeTelemetrySnapshot(acc, {
    cascadeId: 'c1',
    source: 'sqlite',
    startedAtMs: null,
    lastUserInputMs: null,
    lastUserMessage: '',
  });
  assert.equal(snap.peakTps, 180);
  assert.equal(snap.modelSpeeds?.[0]?.peakTps, 180);
  assert.equal(snap.speedHistory?.length, 2);
  assert.equal(Math.max(...(snap.speedHistory ?? []).map((p) => p.tps)), 180);
});

test('queryQuotaUsageSql isolates account switches, aligns fresh calibration, handles A->B->A, and self-heals pre-upgrade pollution', () => {
  const HOUR = 3600_000;
  const DAY = 24 * HOUR;
  const baseNow = 1_796_950_000_000;
  const db = new DatabaseSync(':memory:');
  try {
    // 1. Verify v2 -> v3 in-place schema upgrade preserves usage_events
    initUsageStoreSchema(db);
    db.exec('PRAGMA user_version = 2; DROP TABLE IF EXISTS quota_state; DROP TABLE IF EXISTS quota_segments;');
    const insertEv = db.prepare(`
      INSERT INTO usage_events (
        cascade_id, gen_idx, step_idx, ts_ms, day_key, hour_local, dow_local,
        model_id, model_monitor, model_monitor_lower, model_id_lower, model_home,
        input_tokens, output_tokens, total_tokens, cost_usd, cost_estimated, in_monitor, in_home
      ) VALUES (?, ?, ?, ?, '2026-12-10', 10, 4, 'gemini-4-neon', 'Gemini 4 Neon', 'gemini 4 neon', 'gemini-4-neon', 'Gemini 4 Neon', 1000, 500, ?, ?, 1, 1, 1)
    `);
    let seq = 0;
    const addEvents = (startMs: number, count: number, stepMs: number, costEach: number, tokEach = 200_000) => {
      for (let i = 0; i < count; i += 1) {
        insertEv.run('cid-q', seq, seq, startMs + i * stepMs, tokEach, costEach);
        seq += 1;
      }
    };

    // Account A historical usage over 3 days ($900 across 900 calls, resetA = baseNow + 2d)
    const resetA = baseNow + 2 * DAY;
    const startA = resetA - 7 * DAY;
    addEvents(baseNow - 3 * DAY, 30, 10_000, 30.0, 2_000_000); // $900 pre-switch under A

    initUsageStoreSchema(db);
    assert.equal(Number(db.prepare('PRAGMA user_version').get()?.user_version), USAGE_STORE_SCHEMA_VERSION);
    assert.equal(Number(db.prepare('SELECT COUNT(*) AS c FROM usage_events').get()?.c), 30);

    const keyWeekly = 'gemini:gemini models:weekly';
    // Observe Account A with clean full window (50% used -> $900 / 0.5 = $1,800)
    const snapA1 = queryQuotaUsageSql(
      db,
      [{ key: keyWeekly, pool: 'gemini', startMs: startA, endMs: baseNow, resetMs: resetA, remainingFraction: 0.5 }],
      baseNow,
      { fresh: true, observedAtMs: baseNow }
    );
    assert.equal(snapA1.buckets[keyWeekly].estimatedCostUsd, 900);
    assert.equal(snapA1.buckets[keyWeekly].calibrationMode, undefined);

    // Account A runs 10 more calls ($18, 1% drop -> 0.49) before switching
    const tA2 = baseNow + 10 * 60_000;
    addEvents(baseNow + 60_000, 10, 20_000, 1.8, 300_000);
    queryQuotaUsageSql(
      db,
      [{ key: keyWeekly, pool: 'gemini', startMs: startA, endMs: tA2, resetMs: resetA, remainingFraction: 0.49 }],
      tA2,
      { fresh: true, observedAtMs: tA2 }
    );

    // 2. Switch to Account B (resetB != resetA while resetA has not expired; 42.6% left)
    const tSwitchB = baseNow + 15 * 60_000;
    const resetB = baseNow + 3 * DAY + 5 * HOUR;
    const startB = resetB - 7 * DAY;
    const snapB0 = queryQuotaUsageSql(
      db,
      [{ key: keyWeekly, pool: 'gemini', startMs: startB, endMs: tSwitchB, resetMs: resetB, remainingFraction: 0.426 }],
      tSwitchB,
      { fresh: true, observedAtMs: tSwitchB }
    );
    assert.equal(snapB0.buckets[keyWeekly].calibrationMode, 'incremental');
    assert.equal(snapB0.buckets[keyWeekly].requestCount, 0);
    assert.equal(snapB0.buckets[keyWeekly].estimatedCostUsd, 0);

    // Account B runs 10 calls ($5.40); cached poll (fresh=false) must NOT advance calibratedUsedFraction
    addEvents(tSwitchB + 30_000, 10, 15_000, 0.54, 150_000);
    const tB1Cached = tSwitchB + 4 * 60_000;
    const snapB1Cached = queryQuotaUsageSql(
      db,
      [{ key: keyWeekly, pool: 'gemini', startMs: startB, endMs: tB1Cached, resetMs: resetB, remainingFraction: 0.423 }],
      tB1Cached,
      { fresh: false, observedAtMs: tB1Cached }
    );
    assert.equal(snapB1Cached.buckets[keyWeekly].calibrationMode, 'incremental');
    assert.equal(snapB1Cached.buckets[keyWeekly].calibratedUsedFraction, 0);
    assert.equal(snapB1Cached.buckets[keyWeekly].requestCount, 10);

    // Fresh poll (fresh=true) arrives at tB1Fresh with 0.423 (0.3% drop -> $5.40 / 0.003 = $1,800)
    const tB1Fresh = tSwitchB + 5 * 60_000;
    const snapB1Fresh = queryQuotaUsageSql(
      db,
      [{ key: keyWeekly, pool: 'gemini', startMs: startB, endMs: tB1Fresh, resetMs: resetB, remainingFraction: 0.423 }],
      tB1Fresh,
      { fresh: true, observedAtMs: tB1Fresh }
    );
    const b1Est = computeQuotaBudgetEstimate(
      { window: 'weekly', remainingFraction: 0.423, pct: 42, resetMs: resetB },
      snapB1Fresh.buckets[keyWeekly]
    );
    assert.ok(b1Est);
    assert.equal(b1Est.canEstimateFull, true);
    assert.equal(b1Est.preliminary, true);
    assert.equal(b1Est.incremental, true);
    assert.ok(Math.abs((b1Est.estimatedFullUsd ?? 0) - 1800) < 2);

    // Post-fresh unrefreshed calls ($3.60) + cached poll still at 0.423 must NOT inflate calibratedCostUsd
    addEvents(tB1Fresh + 20_000, 6, 15_000, 0.6, 150_000);
    const tB2Cached = tB1Fresh + 2 * 60_000;
    const snapB2Cached = queryQuotaUsageSql(
      db,
      [{ key: keyWeekly, pool: 'gemini', startMs: startB, endMs: tB2Cached, resetMs: resetB, remainingFraction: 0.423 }],
      tB2Cached,
      { fresh: false, observedAtMs: tB2Cached }
    );
    assert.ok(Math.abs((snapB2Cached.buckets[keyWeekly].calibratedCostUsd ?? 0) - 5.4) < 0.01);

    // 3. Switch back B -> A: Account A excludes Account B's interval and keeps Segment #1's 1% calibration
    const tSwitchBackA = tB2Cached + 2 * 60_000;
    const snapABack = queryQuotaUsageSql(
      db,
      [{ key: keyWeekly, pool: 'gemini', startMs: startA, endMs: tSwitchBackA, resetMs: resetA, remainingFraction: 0.49 }],
      tSwitchBackA,
      { fresh: true, observedAtMs: tSwitchBackA }
    );
    assert.equal(snapABack.buckets[keyWeekly].calibrationMode, 'incremental');
    assert.ok(Math.abs((snapABack.buckets[keyWeekly].calibratedUsedFraction ?? 0) - 0.01) < 1e-6);
    assert.ok(Math.abs((snapABack.buckets[keyWeekly].calibratedCostUsd ?? 0) - 18) < 0.05);

    // 4. Clean fresh 5h window (<5% used) aligns calibration strictly to fresh=true snapshot
    const key5h = 'gemini:gemini models:5h';
    const tFresh5hStart = tSwitchBackA + 30 * 60_000;
    const reset5h = tFresh5hStart + 5 * HOUR;
    addEvents(tFresh5hStart + 60_000, 5, 20_000, 0.42, 100_000); // $2.10 before fresh poll
    const t5hFresh = tFresh5hStart + 4 * 60_000;
    const snap5hFresh = queryQuotaUsageSql(
      db,
      [{ key: key5h, pool: 'gemini', startMs: tFresh5hStart, endMs: t5hFresh, resetMs: reset5h, remainingFraction: 0.997 }],
      t5hFresh,
      { fresh: true, observedAtMs: t5hFresh }
    );
    assert.equal(snap5hFresh.buckets[key5h].calibrationMode, 'full');
    assert.ok(Math.abs((snap5hFresh.buckets[key5h].calibratedCostUsd ?? 0) - 2.1) < 0.01);
    // Add $3.00 AFTER fresh poll and query with cached poll (still 0.997) -> full stays $700, not $1,700
    addEvents(t5hFresh + 20_000, 5, 10_000, 0.6, 100_000);
    const t5hCached = t5hFresh + 2 * 60_000;
    const snap5hCached = queryQuotaUsageSql(
      db,
      [{ key: key5h, pool: 'gemini', startMs: tFresh5hStart, endMs: t5hCached, resetMs: reset5h, remainingFraction: 0.997 }],
      t5hCached,
      { fresh: false, observedAtMs: t5hCached }
    );
    const est5hCached = computeQuotaBudgetEstimate(
      { window: '5h', remainingFraction: 0.997, pct: 100, resetMs: reset5h },
      snap5hCached.buckets[key5h]
    );
    assert.ok(est5hCached && est5hCached.canEstimateFull && est5hCached.preliminary);
    assert.ok(Math.abs((est5hCached.estimatedFullUsd ?? 0) - 700) < 5);

    // 5. Self-healing pre-upgrade pollution guard: fresh DB starts mid-window with polluted full history
    const healDb = new DatabaseSync(':memory:');
    try {
      initUsageStoreSchema(healDb);
      const ins = healDb.prepare(`
        INSERT INTO usage_events (
          cascade_id, gen_idx, step_idx, ts_ms, day_key, hour_local, dow_local,
          model_id, model_monitor, model_monitor_lower, model_id_lower, model_home,
          input_tokens, output_tokens, total_tokens, cost_usd, cost_estimated, in_monitor, in_home
        ) VALUES ('cid-h', ?, ?, ?, '2026-12-10', 10, 4, 'gemini-4-neon', 'Gemini 4 Neon', 'gemini 4 neon', 'gemini-4-neon', 'Gemini 4 Neon', 1000, 500, 200000, ?, 1, 1, 1)
      `);
      const tH0 = baseNow;
      const resetH = tH0 + 3 * DAY;
      const startH = resetH - 7 * DAY;
      // Polluted pre-tracking events totaling $1,790 (implying bogus $2,887 at 62% used)
      for (let i = 0; i < 40; i += 1) ins.run(i, i, tH0 - 2 * DAY + i * 60_000, 44.75);
      queryQuotaUsageSql(
        healDb,
        [{ key: keyWeekly, pool: 'gemini', startMs: startH, endMs: tH0, resetMs: resetH, remainingFraction: 0.38 }],
        tH0,
        { fresh: true, observedAtMs: tH0 }
      );
      // Severe pollution (>2x): self-heals immediately at just 0.3% drop (>=5 calls, $1.95 -> ~$650 full)
      for (let i = 0; i < 6; i += 1) ins.run(100 + i, 100 + i, tH0 + 60_000 + i * 20_000, 0.325);
      const tH1 = tH0 + 4 * 60_000;
      const healed = queryQuotaUsageSql(
        healDb,
        [{ key: keyWeekly, pool: 'gemini', startMs: startH, endMs: tH1, resetMs: resetH, remainingFraction: 0.377 }],
        tH1,
        { fresh: true, observedAtMs: tH1 }
      );
      assert.equal(healed.buckets[keyWeekly].calibrationMode, 'incremental');
      const healedEst = computeQuotaBudgetEstimate(
        { window: 'weekly', remainingFraction: 0.377, pct: 38, resetMs: resetH },
        healed.buckets[keyWeekly]
      );
      assert.ok(healedEst && healedEst.canEstimateFull && healedEst.preliminary);
      assert.ok(Math.abs((healedEst.estimatedFullUsd ?? 0) - 650) < 5);
    } finally {
      healDb.close();
    }
  } finally {
    db.close();
  }
});
