import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createHomeAnalyticsReader } from '../src/node/analytics.ts';
import { resolvePaths } from '../src/node/paths.ts';
import { createDaemonRpcHandlers } from '../src/node/runner.ts';
import { findVisibleHomeMount, HOME_SEAT_ID } from '../src/runtime/features/home.ts';
import { DEFAULT_CONFIG, normalizeConfig } from '../src/shared/config.ts';
import {
  aggregateHomeAnalytics,
  computeDelta,
  computeHeatLevel,
  computeNiceAxisMax,
  computePeakHourBlock,
  distributeSpansByDayAndHour,
  formatHomeDuration,
  formatHomeTokens,
  formatLocalDayKey,
  formatProjectDisplayName,
  mergeActiveSpans,
  normalizeHomeModelName,
  OUTSIDE_PROJECT_ID,
  type ConversationAnalyticsRecord,
} from '../src/shared/home.ts';
import { parseRpcRequest } from '../src/shared/rpc.ts';
import { getSettingsStrings } from '../src/shared/settings.ts';
import {
  parseGenMetadataBlob,
  parseParentReferenceBlob,
  parseTrajectoryMetadataBlob,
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

function makeTimestampBlob(epochSec: number, nanos = 0): Uint8Array {
  return concatBytes(pbVarintField(1, epochSec), pbVarintField(2, nanos));
}

function makeStepMetaBlob(epochSec: number): Uint8Array {
  return pbBytesField(1, makeTimestampBlob(epochSec));
}

function makeGenBlob(opts: {
  stepIndices?: number[];
  modelLabel?: string;
  modelId?: string;
  plannerModel?: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  ttftSec?: number;
  streamSec?: number;
  responseId?: string;
}): Uint8Array {
  const usageParts: Uint8Array[] = [
    pbVarintField(2, opts.inputTokens),
    pbVarintField(3, opts.outputTokens),
  ];
  if (opts.cacheReadTokens) usageParts.push(pbVarintField(5, opts.cacheReadTokens));
  if (opts.responseId) usageParts.push(pbStringField(7, opts.responseId));

  const chatParts: Uint8Array[] = [pbBytesField(4, concatBytes(...usageParts))];
  if (opts.ttftSec !== undefined) {
    chatParts.push(pbBytesField(11, pbVarintField(1, Math.round(opts.ttftSec))));
  }
  if (opts.streamSec !== undefined) {
    chatParts.push(pbBytesField(12, pbVarintField(1, Math.round(opts.streamSec))));
  }
  if (opts.modelId) chatParts.push(pbStringField(19, opts.modelId));
  if (opts.modelLabel) chatParts.push(pbStringField(21, opts.modelLabel));

  const topParts: Uint8Array[] = [pbBytesField(1, concatBytes(...chatParts))];
  if (opts.stepIndices && opts.stepIndices.length > 0) {
    const packed = Uint8Array.from(opts.stepIndices.flatMap((n) => encodeVarint(n)));
    topParts.push(pbBytesField(2, packed));
  }
  if (opts.plannerModel) {
    topParts.push(pbBytesField(3, pbStringField(28, opts.plannerModel)));
  }
  return concatBytes(...topParts);
}

function createConvDb(
  dbPath: string,
  opts: {
    projectId?: string;
    createdSec: number;
    parentCascadeId?: string;
    parentRef?: { refCascadeId: string; forkStepIdx?: number };
    steps: Array<{ idx: number; stepType: number; epochSec: number }>;
    gens: Array<{ idx: number; blob: Uint8Array }>;
  }
): void {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE trajectory_metadata_blob (data BLOB);
      CREATE TABLE parent_references (data BLOB);
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB);
      CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
    `);

    const metaParts: Uint8Array[] = [pbBytesField(2, makeTimestampBlob(opts.createdSec))];
    if (opts.parentCascadeId) metaParts.push(pbStringField(5, opts.parentCascadeId));
    if (opts.projectId) metaParts.push(pbStringField(18, opts.projectId));
    db.prepare('INSERT INTO trajectory_metadata_blob (data) VALUES (?)').run(concatBytes(...metaParts));

    if (opts.parentRef) {
      const refParts: Uint8Array[] = [pbStringField(6, opts.parentRef.refCascadeId)];
      if (opts.parentRef.forkStepIdx !== undefined && opts.parentRef.forkStepIdx > 0) {
        refParts.push(pbVarintField(2, opts.parentRef.forkStepIdx));
      }
      db.prepare('INSERT INTO parent_references (data) VALUES (?)').run(concatBytes(...refParts));
    }

    const stepStmt = db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)');
    for (const s of opts.steps) {
      stepStmt.run(s.idx, s.stepType, makeStepMetaBlob(s.epochSec));
    }
    const genStmt = db.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)');
    for (const g of opts.gens) {
      genStmt.run(g.idx, g.blob);
    }
  } finally {
    db.close();
  }
}

test('protobuf parsers decode stepIndices maxStepIdx, trajectory metadata, and parent references', () => {
  const genBlob = makeGenBlob({
    stepIndices: [4, 12, 9],
    plannerModel: 'Gemini 4 Neon (XHigh)',
    inputTokens: 1200,
    outputTokens: 300,
    cacheReadTokens: 8000,
    ttftSec: 2,
    streamSec: 8,
  });
  const parsedGen = parseGenMetadataBlob(genBlob, 7);
  assert.ok(parsedGen);
  assert.equal(parsedGen.maxStepIdx, 12);
  assert.equal(parsedGen.modelLabel, 'Gemini 4 Neon (XHigh)');
  assert.equal(normalizeHomeModelName(parsedGen.modelLabel), 'Gemini 4 Neon');

  const parentId = '11111111-1111-4111-8111-111111111111';
  const metaBlob = concatBytes(
    pbBytesField(2, makeTimestampBlob(1_796_200_000)),
    pbStringField(5, parentId.toUpperCase()),
    pbVarintField(17, 2),
    pbStringField(18, 'proj-alpha')
  );
  const meta = parseTrajectoryMetadataBlob(metaBlob);
  assert.equal(meta.createdAtMs, 1_796_200_000 * 1000);
  assert.equal(meta.parentCascadeId, parentId);
  assert.equal(meta.subagentKind, 2);
  assert.equal(meta.projectId, 'proj-alpha');

  // Scalar zero omitted in protobuf => forkStepIdx must default to 0.
  const refZero = parseParentReferenceBlob(pbStringField(6, parentId));
  assert.deepEqual(refZero, { refCascadeId: parentId, forkStepIdx: 0 });

  const refExplicit = parseParentReferenceBlob(
    concatBytes(pbVarintField(2, 18), pbStringField(6, parentId))
  );
  assert.deepEqual(refExplicit, { refCascadeId: parentId, forkStepIdx: 18 });
  assert.equal(parseParentReferenceBlob(pbStringField(6, 'not-a-uuid')), null);
});

test('mergeActiveSpans deduplicates concurrent overlaps and splits cross-midnight sessions accurately', () => {
  // Build local timestamps: 2026-12-02 23:40:00 -> 2026-12-03 00:25:00
  const t1 = Math.floor(new Date(2026, 11, 2, 23, 40, 0).getTime() / 1000);
  const t2 = Math.floor(new Date(2026, 11, 2, 23, 55, 0).getTime() / 1000);
  const t3 = Math.floor(new Date(2026, 11, 3, 0, 25, 0).getTime() / 1000);

  // Two parallel conversations overlapping the exact same 45-minute window should count once (45 min total).
  const merged = mergeActiveSpans([
    [t1, t3],
    [t1 + 60, t2],
    [t2, t3],
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0][1] - merged[0][0], 45 * 60);

  const dist = distributeSpansByDayAndHour(merged);
  assert.equal(Math.round(dist.byDay.get('2026-12-02') ?? 0), 20);
  assert.equal(Math.round(dist.byDay.get('2026-12-03') ?? 0), 25);
  assert.equal(Math.round(dist.byDayHour.get('2026-12-02|23') ?? 0), 20);
  assert.equal(Math.round(dist.byDayHour.get('2026-12-03|0') ?? 0), 25);
});

test('aggregateHomeAnalytics computes 7d deltas, streaks, 26w calendar, hourly peak, and project inheritance', () => {
  const nowMs = new Date(2026, 11, 3, 15, 30, 0).getTime(); // Thu Dec 3 2026
  const dayNow = formatLocalDayKey(nowMs);
  const dayPrev = formatLocalDayKey(new Date(2026, 11, 2, 15, 0, 0).getTime());
  const dayPrevWindow = formatLocalDayKey(new Date(2026, 10, 24, 15, 0, 0).getTime()); // 9 days ago (in prev 7d window)

  const mainRec: ConversationAnalyticsRecord = {
    cascadeId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    signature: 'sig-1',
    projectId: 'proj-main',
    isSubagent: false,
    parentCascadeId: '',
    rootCascadeId: '',
    dedupCutoffStepIdx: -1,
    createdAtMs: nowMs - 10 * 86_400_000,
    lastActiveMs: nowMs,
    days: {
      [dayPrevWindow]: {
        tokens: 100_000,
        input: 10_000,
        output: 5_000,
        cacheRead: 85_000,
        cacheWrite: 0,
        calls: 4,
        hours: {
          '15': { tokens: 100_000, input: 10_000, output: 5_000, cacheRead: 85_000, cacheWrite: 0, calls: 4 },
        },
        models: {
          'Gemini 4 Neon': { tokens: 100_000, input: 10_000, output: 5_000, cacheRead: 85_000, cacheWrite: 0, calls: 4, durSec: 20 },
        },
      },
      [dayPrev]: {
        tokens: 120_000,
        input: 12_000,
        output: 8_000,
        cacheRead: 100_000,
        cacheWrite: 0,
        calls: 6,
        hours: {
          '14': { tokens: 120_000, input: 12_000, output: 8_000, cacheRead: 100_000, cacheWrite: 0, calls: 6 },
        },
        models: {
          'Gemini 4 Neon': { tokens: 120_000, input: 12_000, output: 8_000, cacheRead: 100_000, cacheWrite: 0, calls: 6, durSec: 30 },
        },
      },
      [dayNow]: {
        tokens: 80_000,
        input: 8_000,
        output: 4_000,
        cacheRead: 68_000,
        cacheWrite: 0,
        calls: 4,
        hours: {
          '15': { tokens: 80_000, input: 8_000, output: 4_000, cacheRead: 68_000, cacheWrite: 0, calls: 4 },
        },
        models: {
          'Claude Opus 4.6': { tokens: 80_000, input: 8_000, output: 4_000, cacheRead: 68_000, cacheWrite: 0, calls: 4, durSec: 30 },
        },
      },
    },
    activeSpans: [
      [Math.floor(new Date(2026, 10, 24, 15, 0, 0).getTime() / 1000), Math.floor(new Date(2026, 10, 24, 15, 20, 0).getTime() / 1000)],
      [Math.floor(new Date(2026, 11, 2, 14, 0, 0).getTime() / 1000), Math.floor(new Date(2026, 11, 2, 14, 30, 0).getTime() / 1000)],
      [Math.floor(new Date(2026, 11, 3, 15, 0, 0).getTime() / 1000), Math.floor(new Date(2026, 11, 3, 15, 30, 0).getTime() / 1000)],
    ],
  };

  // Subagent with empty projectId should inherit 'proj-main' from parentCascadeId
  const subRec: ConversationAnalyticsRecord = {
    cascadeId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    signature: 'sig-2',
    projectId: OUTSIDE_PROJECT_ID,
    isSubagent: true,
    parentCascadeId: mainRec.cascadeId,
    rootCascadeId: mainRec.cascadeId,
    dedupCutoffStepIdx: -1,
    createdAtMs: nowMs - 1000,
    lastActiveMs: nowMs,
    days: {
      [dayNow]: {
        tokens: 50_000,
        input: 5_000,
        output: 5_000,
        cacheRead: 40_000,
        cacheWrite: 0,
        calls: 2,
        hours: {
          '15': { tokens: 50_000, input: 5_000, output: 5_000, cacheRead: 40_000, cacheWrite: 0, calls: 2 },
        },
        models: {
          'Gemini 4 Neon': { tokens: 50_000, input: 5_000, output: 5_000, cacheRead: 40_000, cacheWrite: 0, calls: 2, durSec: 15 },
        },
      },
    },
    activeSpans: [],
  };

  const snap = aggregateHomeAnalytics([mainRec, subRec], {
    range: '7d',
    projectId: 'proj-main',
    nowMs,
  });

  assert.equal(snap.projectId, 'proj-main');
  assert.equal(snap.summary.tokens, 250_000);
  assert.equal(snap.summary.calls, 12);
  assert.equal(snap.summary.sessions, 1); // Subagent groups with main session
  assert.equal(snap.summary.activeDays, 2);
  assert.equal(snap.summary.minutes, 60);
  assert.equal(snap.previous?.tokens, 100_000);
  assert.deepEqual(computeDelta(snap.summary.tokens, snap.previous?.tokens), { pct: 150, dir: 'up' });
  assert.equal(snap.streak.currentDays, 2);
  assert.equal(snap.calendar.at(-1)?.date, dayNow);
  assert.equal(snap.trend.isHourly, false);
  assert.equal(snap.trend.items.length, 7);

  const peak = computePeakHourBlock(snap.hourlyMatrix, 'tokens');
  assert.equal(peak.hasActivity, true);
  assert.ok(peak.startHour >= 12 && peak.startHour <= 15);
  assert.equal(snap.models[0].id, 'Gemini 4 Neon');
  assert.equal(snap.models[1].id, 'Claude Opus 4.6');
});

test('createHomeAnalyticsReader performs fork deduplication, persistent disk caching, and live invalidation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-home-analytics-'));
  const convDir = path.join(tmpDir, 'conversations');
  const cacheFile = path.join(tmpDir, 'state', 'home-analytics-cache.json');
  fs.mkdirSync(convDir, { recursive: true });

  const parentId = '11111111-1111-4111-8111-111111111111';
  const forkId = '22222222-2222-4222-8222-222222222222';
  const nowSec = Math.floor(new Date(2026, 11, 3, 14, 0, 0).getTime() / 1000);

  try {
    createConvDb(path.join(convDir, `${parentId}.db`), {
      projectId: 'proj-1',
      createdSec: nowSec - 600,
      steps: [
        { idx: 1, stepType: 14, epochSec: nowSec - 600 },
        { idx: 2, stepType: 15, epochSec: nowSec - 590 },
      ],
      gens: [
        {
          idx: 1,
          blob: makeGenBlob({
            stepIndices: [2],
            modelLabel: 'Gemini 4 Neon',
            inputTokens: 1000,
            outputTokens: 500,
            cacheReadTokens: 8500,
            ttftSec: 1,
            streamSec: 4,
            responseId: 'resp-parent-1',
          }),
        },
      ],
    });

    // Forked conversation copies step 2 (<= forkStepIdx=2) and adds new step 6
    createConvDb(path.join(convDir, `${forkId}.db`), {
      projectId: 'proj-1',
      createdSec: nowSec - 300,
      parentRef: { refCascadeId: parentId, forkStepIdx: 2 },
      steps: [
        { idx: 2, stepType: 15, epochSec: nowSec - 590 },
        { idx: 6, stepType: 15, epochSec: nowSec - 120 },
      ],
      gens: [
        {
          idx: 1,
          blob: makeGenBlob({
            stepIndices: [2],
            modelLabel: 'Gemini 4 Neon',
            inputTokens: 1000,
            outputTokens: 500,
            cacheReadTokens: 8500,
            responseId: 'resp-parent-1',
          }),
        },
        {
          idx: 2,
          blob: makeGenBlob({
            stepIndices: [6],
            modelLabel: 'Gemini 4 Carbon',
            inputTokens: 2000,
            outputTokens: 1000,
            cacheReadTokens: 17000,
            ttftSec: 1,
            streamSec: 6,
            responseId: 'resp-fork-2',
          }),
        },
      ],
    });

    const reader = createHomeAnalyticsReader();
    const res1 = await reader.getHome(
      { range: '7d', projectId: 'all' },
      convDir,
      cacheFile,
      nowSec * 1000
    );
    assert.equal(res1.ok, true);
    assert.ok(res1.snapshot);
    // Parent (10,000) + Fork new step only (20,000) = 30,000 (step 2 in fork is deduplicated!)
    assert.equal(res1.snapshot.summary.tokens, 30_000);
    assert.equal(res1.snapshot.summary.calls, 2);
    assert.equal(fs.existsSync(cacheFile), true);

    // Fresh reader loads directly from disk cache
    const reader2 = createHomeAnalyticsReader();
    const res2 = await reader2.getHome(
      { range: '7d', projectId: 'all' },
      convDir,
      cacheFile,
      nowSec * 1000
    );
    assert.equal(res2.ok, true);
    assert.equal(res2.snapshot?.summary.tokens, 30_000);

    // Removing parent DB must re-evaluate fork cutoff so fork retains its full history (30,000)
    fs.unlinkSync(path.join(convDir, `${parentId}.db`));
    const res3 = await reader2.getHome(
      { range: '7d', projectId: 'all' },
      convDir,
      cacheFile,
      nowSec * 1000
    );
    assert.equal(res3.ok, true);
    assert.equal(res3.snapshot?.summary.tokens, 30_000);
    assert.equal(res3.snapshot?.summary.calls, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('config, RPC whitelist, daemon handler, settings copy, and formatting helpers cover home panel', async () => {
  assert.equal(DEFAULT_CONFIG.home.enabled, true);
  assert.equal(normalizeConfig({ home: { enabled: false } }).home.enabled, false);
  assert.equal(normalizeConfig({ home: { enabled: 'bad' } }).home.enabled, true);

  const req = parseRpcRequest(JSON.stringify({ id: 9, method: 'analytics.getHome', params: { range: '30d' } }));
  assert.ok(req);
  assert.equal(req.method, 'analytics.getHome');

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-home-rpc-'));
  try {
    const paths = resolvePaths(DEFAULT_CONFIG, { homeDir: tmpBase, baseDir: path.join(tmpBase, '.agt') });
    const handlers = createDaemonRpcHandlers({
      distDir: tmpBase,
      getConfig: () => DEFAULT_CONFIG,
      getPaths: () => paths,
      onConfigUpdated: () => {},
    });
    const res = await handlers['analytics.getHome']({ range: '7d', projectId: 'all' });
    assert.equal(res.ok, true);
    assert.equal(res.snapshot?.summary.tokens, 0);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }

  assert.ok(getSettingsStrings('en').homeEnabledLabel.length > 0);
  assert.ok(getSettingsStrings('zh').homeEnabledLabel.length > 0);
  assert.equal(formatHomeTokens(169_000_000, 'zh'), '1.69亿');
  assert.equal(formatHomeTokens(169_000_000, 'en'), '169M');
  assert.equal(formatHomeDuration(135, 'zh'), '2.3h');
  assert.equal(computeHeatLevel(0, 100), 0);
  assert.equal(computeHeatLevel(95, 100), 4);
  assert.equal(computeNiceAxisMax(3629), 4000);
  assert.equal(
    formatProjectDisplayName(OUTSIDE_PROJECT_ID, new Map(), 'zh'),
    '项目外'
  );
  assert.equal(
    formatProjectDisplayName('df22aec4-681a-4670-ba8f-b675b854246a', new Map([['df22aec4-681a-4670-ba8f-b675b854246a', 'antigravity-theme']]), 'zh'),
    'antigravity-theme'
  );
});

test('findVisibleHomeMount mounts inside greeting stage before mt-auto starters and inherits host maxWidth', () => {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevHtmlElement = (globalThis as Record<string, unknown>).HTMLElement;

  class FakeEl {
    id = '';
    hidden = false;
    isConnected = true;
    parentElement: FakeEl | null = null;
    children: FakeEl[] = [];
    style: Record<string, string> = {};
    attrs = new Map<string, string>();
    constructor(attrs: Record<string, string> = {}, style: Record<string, string> = {}) {
      for (const [k, v] of Object.entries(attrs)) this.attrs.set(k, v);
      Object.assign(this.style, style);
    }
    appendChild(child: FakeEl) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    get nextSibling(): FakeEl | null {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx >= 0 && idx + 1 < this.parentElement.children.length
        ? this.parentElement.children[idx + 1]
        : null;
    }
    hasAttribute(name: string) {
      return this.attrs.has(name);
    }
    getAttribute(name: string) {
      return this.attrs.get(name) ?? null;
    }
    contains(target: FakeEl | null) {
      let cur: FakeEl | null = target;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    getBoundingClientRect() {
      return { width: 1000, height: 700 };
    }
    querySelector(sel: string): FakeEl | null {
      const m = sel.match(/^\[data-testid="([^"]+)"\]$/);
      if (!m) return null;
      const walk = (node: FakeEl): FakeEl | null => {
        if (node.getAttribute('data-testid') === m[1]) return node;
        for (const c of node.children) {
          const hit = walk(c);
          if (hit) return hit;
        }
        return null;
      };
      return walk(this);
    }
  }

  try {
    (globalThis as Record<string, unknown>).HTMLElement = FakeEl;
    (globalThis as Record<string, unknown>).window = {
      getComputedStyle: () => ({ display: 'flex', visibility: 'visible', opacity: '1' }),
    };

    const hostMaxWidth = 'max(30vw, var(--max-conversation-width, 768px))';
    const homeEl = new FakeEl();
    const outer = homeEl.appendChild(new FakeEl());
    const stage = outer.appendChild(new FakeEl());
    const greeting = stage.appendChild(new FakeEl({ 'data-testid': 'home-greeting' }));
    const starters = stage.appendChild(new FakeEl({}, { maxWidth: hostMaxWidth }));
    const composerOuter = outer.appendChild(new FakeEl());
    const composerWrap = composerOuter.appendChild(new FakeEl({}, { maxWidth: hostMaxWidth }));
    composerWrap.appendChild(new FakeEl({ 'data-testid': 'agent-input-box' }));

    const fakeDoc = {
      documentElement: new FakeEl(),
      querySelectorAll: (sel: string) => (sel === '.agy-home' ? [homeEl] : []),
    } as unknown as Document;

    const mount = findVisibleHomeMount(fakeDoc);
    assert.ok(mount);
    assert.equal(mount.container, stage as unknown as HTMLElement);
    assert.equal(mount.insertBeforeNode, starters as unknown as ChildNode);
    assert.equal(mount.colMaxWidth, hostMaxWidth);
    assert.equal(greeting.nextSibling, starters);

    // Simulate #agt-home-seat already mounted between greeting and starters:
    // findVisibleHomeMount must skip #agt-home-seat so syncMount never calls insertBefore(seat, seat).
    const mountedSeat = new FakeEl();
    mountedSeat.id = HOME_SEAT_ID;
    mountedSeat.parentElement = stage;
    stage.children.splice(1, 0, mountedSeat);

    const mountAfter = findVisibleHomeMount(fakeDoc);
    assert.ok(mountAfter);
    assert.equal(mountAfter.container, stage as unknown as HTMLElement);
    assert.equal(mountAfter.insertBeforeNode, starters as unknown as ChildNode);
    assert.notEqual(mountAfter.insertBeforeNode, mountedSeat as unknown as ChildNode);
    assert.equal(mountedSeat.nextSibling, mountAfter.insertBeforeNode);
  } finally {
    if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWindow;
    if (prevHtmlElement === undefined) delete (globalThis as Record<string, unknown>).HTMLElement;
    else (globalThis as Record<string, unknown>).HTMLElement = prevHtmlElement;
  }
});
