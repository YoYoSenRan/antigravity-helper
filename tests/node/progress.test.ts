import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import {
  createSubagentProgressReader,
  parseStepToolCallFromMeta,
} from '../../src/node/features/progress.ts';

function encodeVarint(value: number): number[] {
  const out: number[] = [];
  let n = value >>> 0;
  while (n >= 0x80) {
    out.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  out.push(n);
  return out;
}

function encodeVarintBig(value: number): number[] {
  const out: number[] = [];
  let n = BigInt(Math.max(0, Math.trunc(value)));
  while (n >= 0x80n) {
    out.push(Number((n & 0x7fn) | 0x80n));
    n >>= 7n;
  }
  out.push(Number(n));
  return out;
}

function encodeFieldBytes(field: number, payload: Uint8Array): Uint8Array {
  const tag = encodeVarint((field << 3) | 2);
  const len = encodeVarint(payload.length);
  const out = new Uint8Array(tag.length + len.length + payload.length);
  out.set(tag, 0);
  out.set(len, tag.length);
  out.set(payload, tag.length + len.length);
  return out;
}

function encodeFieldString(field: number, str: string): Uint8Array {
  return encodeFieldBytes(field, new TextEncoder().encode(str));
}

function encodeFieldVarint(field: number, val: number): Uint8Array {
  const tag = encodeVarint((field << 3) | 0);
  const num = encodeVarintBig(val);
  return new Uint8Array([...tag, ...num]);
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function encodeTimestamp(sec: number): Uint8Array {
  return encodeFieldVarint(1, sec);
}

function encodeToolMeta(opts: {
  createdSec: number;
  startedSec?: number;
  completedSec?: number;
  toolName?: string;
  argsJson?: string;
}): Uint8Array {
  const parts: Uint8Array[] = [encodeFieldBytes(1, encodeTimestamp(opts.createdSec))];
  if (opts.toolName) {
    const tcParts = [
      encodeFieldString(1, 'call_1'),
      encodeFieldString(2, opts.toolName),
      ...(opts.argsJson ? [encodeFieldString(3, opts.argsJson)] : []),
    ];
    parts.push(encodeFieldBytes(4, concatBytes(tcParts)));
  }
  if (opts.startedSec !== undefined) {
    parts.push(encodeFieldBytes(6, encodeTimestamp(opts.startedSec)));
  }
  if (opts.completedSec !== undefined) {
    parts.push(encodeFieldBytes(8, encodeTimestamp(opts.completedSec)));
  }
  return concatBytes(parts);
}

test('parseStepToolCallFromMeta decodes normal and oversized truncated tool arguments safely', () => {
  const normalMeta = encodeToolMeta({
    createdSec: 1_796_700_000,
    toolName: 'run_command',
    argsJson: JSON.stringify({ CommandLine: 'pnpm test', toolSummary: 'Verify test suite' }),
  });
  const parsed = parseStepToolCallFromMeta(normalMeta);
  assert.ok(parsed);
  assert.equal(parsed.name, 'run_command');
  assert.match(parsed.argumentsJson, /Verify test suite/);

  // Oversized write_file payload (>4KB) still preserves head fields without crashing or allocating unbounded buffers.
  const hugeArgs = JSON.stringify({
    Path: '/repo/src/webgpu-upscale.ts',
    Content: 'x'.repeat(12_000),
  });
  const hugeMeta = encodeToolMeta({
    createdSec: 1_796_700_010,
    toolName: 'write_file',
    argsJson: hugeArgs,
  });
  const parsedHuge = parseStepToolCallFromMeta(hugeMeta);
  assert.ok(parsedHuge);
  assert.equal(parsedHuge.name, 'write_file');
  assert.ok(parsedHuge.argumentsJson.length <= 4_096);
  assert.match(parsedHuge.argumentsJson, /webgpu-upscale\.ts/);
});

test('createSubagentProgressReader reads unmounted subagent SQLite steps, respects activeHint, and caches cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-sub-progress-'));
  const subCid = '11111111-2222-3333-4444-555555555555';
  const dbPath = path.join(tmpDir, `${subCid}.db`);

  try {
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE steps (
        idx INTEGER PRIMARY KEY,
        step_type INTEGER NOT NULL,
        status INTEGER NOT NULL,
        metadata BLOB
      );
      CREATE TABLE gen_metadata (
        idx INTEGER PRIMARY KEY,
        data BLOB
      );
    `);

    const insStep = db.prepare(
      'INSERT INTO steps (idx, step_type, status, metadata) VALUES (?, ?, ?, ?)'
    );
    const t0 = Math.floor(Date.now() / 1000) - 40;
    insStep.run(0, 14, 3, encodeToolMeta({ createdSec: t0, completedSec: t0 }));
    insStep.run(1, 15, 3, encodeToolMeta({ createdSec: t0, startedSec: t0 + 2, completedSec: t0 + 12 }));
    insStep.run(
      2,
      132,
      3,
      encodeToolMeta({
        createdSec: t0 + 12,
        startedSec: t0 + 12,
        completedSec: t0 + 15,
        toolName: 'read_file',
        argsJson: JSON.stringify({ Path: '/repo/src/webgpu-upscale.ts' }),
      })
    );
    insStep.run(3, 15, 3, encodeToolMeta({ createdSec: t0 + 15, startedSec: t0 + 17, completedSec: t0 + 25 }));
    insStep.run(
      4,
      132,
      3,
      encodeToolMeta({
        createdSec: t0 + 25,
        startedSec: t0 + 25,
        completedSec: t0 + 28,
        toolName: 'run_command',
        argsJson: JSON.stringify({ CommandLine: 'pnpm typecheck', toolSummary: 'Check TypeScript types' }),
      })
    );
    db.close();

    const reader = createSubagentProgressReader();

    // Invalid UUID rejected cleanly
    const bad = await reader.read('not-a-uuid', tmpDir, 'zh');
    assert.equal(bad.ok, false);
    assert.equal(bad.snapshot, null);

    // Inter-round activeHint=true keeps subagent in running phase with localized latest step headline
    const activeRes = await reader.read(subCid, tmpDir, 'zh', true);
    assert.equal(activeRes.ok, true);
    assert.ok(activeRes.snapshot);
    assert.equal(activeRes.snapshot.phase, 'running');
    assert.equal(activeRes.snapshot.isActive, true);
    assert.equal(activeRes.snapshot.roundCount, 2);
    assert.equal(activeRes.snapshot.toolCount, 2);
    assert.equal(activeRes.snapshot.headline, '检查 TypeScript types');
    assert.equal(activeRes.snapshot.recentSteps.length, 2);
    assert.equal(activeRes.snapshot.recentSteps[0]?.label, '读取 webgpu-upscale.ts');
    assert.equal(activeRes.snapshot.recentSteps[1]?.label, '检查 TypeScript types');

    // activeHint=false reflects completed DB state cleanly
    const doneRes = await reader.read(subCid, tmpDir, 'zh', false);
    assert.equal(doneRes.ok, true);
    assert.ok(doneRes.snapshot);
    assert.equal(doneRes.snapshot.phase, 'done');
    assert.equal(doneRes.snapshot.isActive, false);
    assert.equal(doneRes.snapshot.headline, '已完成');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('parseStepToolCallFromMeta handles 64-bit/negative varints and reader scopes active status to latest turn using tail-only query', async () => {
  // 10-byte two's-complement negative int64 (-1) varint on field 2 before field 4 (toolCall)
  const negInt64Field2 = new Uint8Array([
    (2 << 3) | 0,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0xff,
    0x01,
  ]);
  const tcPayload = concatBytes([
    encodeFieldString(1, 'call_big'),
    encodeFieldString(2, 'read_file'),
    encodeFieldString(3, JSON.stringify({ Path: '/repo/src/a.ts' })),
  ]);
  const metaWithBigVarint = concatBytes([negInt64Field2, encodeFieldBytes(4, tcPayload)]);
  const parsed = parseStepToolCallFromMeta(metaWithBigVarint);
  assert.ok(parsed);
  assert.equal(parsed.name, 'read_file');
  assert.match(parsed.argumentsJson, /\/repo\/src\/a\.ts/);

  // Historical stale RUNNING step in turn 1 must NOT make completed turn 2 appear running,
  // while QUEUED (11) in latest turn MUST count as active.
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-sub-tail-'));
  const subCid = '22222222-3333-4444-5555-666666666666';
  const dbPath = path.join(tmpDir, `${subCid}.db`);
  try {
    const db = new DatabaseSync(dbPath);
    db.exec(`
      CREATE TABLE steps (
        idx INTEGER PRIMARY KEY,
        step_type INTEGER NOT NULL,
        status INTEGER NOT NULL,
        metadata BLOB
      );
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
    `);
    const ins = db.prepare('INSERT INTO steps (idx, step_type, status, metadata) VALUES (?, ?, ?, ?)');
    const t0 = Math.floor(Date.now() / 1000) - 60;
    // Turn 1 with stale RUNNING (status=2) step
    ins.run(0, 14, 3, encodeToolMeta({ createdSec: t0, completedSec: t0 }));
    ins.run(1, 132, 2, encodeToolMeta({ createdSec: t0 + 1, toolName: 'run_command' }));
    // Turn 2 completely DONE (status=3)
    ins.run(2, 14, 3, encodeToolMeta({ createdSec: t0 + 20, completedSec: t0 + 20 }));
    ins.run(3, 15, 3, encodeToolMeta({ createdSec: t0 + 20, startedSec: t0 + 21, completedSec: t0 + 25 }));
    ins.run(
      4,
      132,
      3,
      encodeToolMeta({
        createdSec: t0 + 25,
        startedSec: t0 + 25,
        completedSec: t0 + 26,
        toolName: 'read_file',
        argsJson: JSON.stringify({ Path: '/repo/src/b.ts' }),
      })
    );

    // Verify tail-only SQL query uses PK range scan with zero TEMP B-TREE
    const plan = db
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT idx, step_type, status, metadata
         FROM steps
         WHERE idx >= ? AND +step_type IN (14, 15, 132)
         ORDER BY idx ASC`
      )
      .all(2)
      .map((r) => String(r.detail || ''))
      .join(' | ');
    assert.doesNotMatch(plan, /TEMP B-TREE/i);
    db.close();

    const reader = createSubagentProgressReader();
    const turn2Done = await reader.read(subCid, tmpDir, 'zh', false);
    assert.equal(turn2Done.ok, true);
    assert.equal(turn2Done.snapshot?.isActive, false, 'stale turn-1 running step must be ignored');
    assert.equal(turn2Done.snapshot?.phase, 'done');
    assert.equal(turn2Done.snapshot?.roundCount, 1);

    // Append QUEUED (11) step to turn 2 -> reader detects active state cleanly after cache invalidation
    const db2 = new DatabaseSync(dbPath);
    db2
      .prepare('INSERT INTO steps (idx, step_type, status, metadata) VALUES (?, ?, ?, ?)')
      .run(5, 15, 11, encodeToolMeta({ createdSec: t0 + 30 }));
    db2.close();
    reader.clear();

    const turn2Queued = await reader.read(subCid, tmpDir, 'zh', false);
    assert.equal(turn2Queued.ok, true);
    assert.equal(turn2Queued.snapshot?.isActive, true, 'QUEUED (11) step in latest turn must mark active');
    assert.equal(turn2Queued.snapshot?.phase, 'running');
    reader.clear();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
