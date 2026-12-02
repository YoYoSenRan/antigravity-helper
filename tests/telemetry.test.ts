import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createConversationTelemetryReader } from '../src/node/telemetry.ts';
import {
  buildTelemetryFromMemorySteps,
  createTelemetryAccumulator,
  extractLiveConversationStatus,
  finalizeTelemetrySnapshot,
  formatClockHms,
  formatCostUsd,
  formatElapsedVerbose,
  formatTelemetryTokens,
  ingestGenMetadataRow,
  parseGenMetadataBlob,
  parseStepMetadataTimestampMs,
  parseUserStepPayload,
  resolveModelPricing,
} from '../src/shared/telemetry.ts';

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
  // 0.11M * $2 + 0.99M * $0.2 + 0.0021M * $12 = 0.22 + 0.198 + 0.0252 = 0.4432
  assert.ok(Math.abs((snap.estimatedCostUsd ?? 0) - 0.4432) < 1e-4);
});

test('resolveModelPricing covers Gemini, Claude, GPT, and returns null for unknown models', () => {
  assert.equal(resolveModelPricing('gemini-4-neon', 'Gemini 4 Neon (XHigh)')?.inputPerM, 2.0);
  assert.equal(resolveModelPricing('gemini-4-hydrogen', 'Gemini 4 Hydrogen (High)')?.inputPerM, 0.5);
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
  assert.equal(formatCostUsd(72.34), '$72.3');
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
