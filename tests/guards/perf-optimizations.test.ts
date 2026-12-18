import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { Duplex } from 'node:stream';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import vm from 'node:vm';
import { createHomeAnalyticsReader } from '../../src/node/usage/home.ts';
import { buildEffectiveScript, createCdpBridge } from '../../src/node/core/bridge.ts';
import { purgeSingleWebviewTarget } from '../../src/node/features/cdp-purge.ts';
import { createMonitorDataReader } from '../../src/node/usage/monitor.ts';
import { resolvePaths } from '../../src/node/core/paths.ts';
import { computeCoreReloadSignature } from '../../src/node/core/runner.ts';
import {
  CHECKPOINT_AND_SHRINK_PRAGMA,
  closeLocalWritableDb,
  closeReadOnlyHostDb,
  LOCAL_WRITABLE_DB_PRAGMAS,
  openLocalWritableDb,
  openReadOnlyHostDb,
  READONLY_HOST_DB_PRAGMAS,
  SHRINK_MEMORY_PRAGMA,
  type DatabaseSyncCtor,
  type SqliteDatabaseLike,
} from '../../src/node/core/sqlite.ts';
import { createUsageDbEngine } from '../../src/node/usage/db.ts';
import { createUsageStore } from '../../src/node/usage/store.ts';
import { initUsageStoreSchema } from '../../src/node/usage/schema.ts';
import { queryModelSpeedBaselinesSql } from '../../src/node/usage/speed.ts';
import { createWallpaperStore, readWallpaperMetaSync } from '../../src/node/features/wallpaper.ts';
import {
  createSharedSplitOverlayWatcher,
  getRootAttributeSubscriberCount,
  isRelevantLayoutTransition,
  subscribeBodyChildList,
  subscribeRootAttributes,
} from '../../src/runtime/host/dom-bus.ts';
import {
  findToolbarMount,
  measureVisibleComposerSurface,
  readContextFromProvider,
} from '../../src/runtime/host/adapter.ts';
import { mountComposerRim } from '../../src/runtime/features/ambient/rim.ts';
import { mountHomePanel } from '../../src/runtime/features/home/index.ts';
import { mountSessionStats } from '../../src/runtime/features/overview/stats.ts';
import { mountWallpaper } from '../../src/runtime/features/wallpaper/index.ts';
import { mountI18n } from '../../src/runtime/features/i18n/index.ts';
import { mountSettingsLoader } from '../../src/runtime/features/settings/loader.ts';
import { mountRpc } from '../../src/runtime/host/rpc.ts';
import { RPC_RECV_CALLBACK, RPC_SEND_BINDING } from '../../src/shared/core/rpc.ts';
import { renderCardHtml } from '../../src/runtime/features/toolbar/render.ts';
import { DEFAULT_CONFIG, normalizeConfig } from '../../src/shared/core/config.ts';
import {
  aggregateHomeAnalytics,
  formatLocalDayKey,
  mergeActiveSpans,
  type ConversationAnalyticsRecord,
} from '../../src/shared/features/home.ts';
import { createTextTranslator } from '../../src/shared/features/i18n.ts';
import {
  aggregateMonitorOverview,
  annotateConversationCacheDrops,
  buildSortedEventIndex,
  queryMonitorRequests,
  type MonitorConversationRecord,
} from '../../src/shared/features/monitor.ts';
import {
  assembleRuntimeScript,
  packRuntimeBundle,
  parseRuntimeBundle,
  RUNTIME_SLICE_NAMES,
  type RuntimeSliceName,
} from '../../src/shared/core/slices.ts';
import { extractSubagentRowStatsFromState } from '../../src/shared/features/subagents.ts';
// @ts-expect-error ESM helper script without .d.ts
import { buildIndexedRuntimeBundle } from '../../scripts/runtime-bundler.mjs';

test('i18n translator resists ReDoS on 2000-char adversarial strings and preserves dynamic matches', () => {
  const translator = createTextTranslator({
    Settings: '设置',
    'Open in Terminal': '在终端中打开',
  });

  // Positive dynamic match parity checks
  assert.equal(translator.translate('Worked for 1m 20s · 3 updates'), '已执行 1 分钟 20 秒 · 3 条进展');
  assert.equal(translator.translate('Gemini 4 Neon Weekly limit'), 'Gemini 4 Neon 每周限额');
  assert.equal(translator.translate('Publish my-branch to origin'), '发布 my-branch 到远端');
  assert.equal(translator.translate('Remove old-proj from Recent'), '从最近记录移除 old-proj');
  assert.equal(translator.translate('Manage GitHub app settings.'), '管理 GitHub 应用设置。');
  assert.equal(translator.translate('Open coding skill'), '打开 coding 技能');
  assert.equal(translator.translate('· Expires Dec 31 (5d left)'), '· Dec 31 过期（剩余 5 天）');

  // Adversarial long inputs must complete in < 10ms total
  const adversarial = [
    `Worked for ${' '.repeat(2000)}x`,
    `Worked for ${'1s '.repeat(1000)}x`,
    `Publish ${' '.repeat(2000)}x`,
    `Publish ${'a '.repeat(1000)}x`,
    `Remove ${' '.repeat(2000)}x`,
    `Manage ${' '.repeat(2000)}x`,
    `Open ${' '.repeat(2000)}x`,
    `· Expires ${' '.repeat(2000)}x`,
    `${'a '.repeat(1000)}Weekly limitx`,
    `No server is listening on port 3000 inside the ${' '.repeat(2000)}x`,
  ];
  const t0 = performance.now();
  for (const input of adversarial) {
    assert.equal(translator.translate(input), null);
  }
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 20, `expected <20ms on adversarial i18n inputs, got ${elapsedMs.toFixed(2)}ms`);
});

test('monitor and analytics SQLite steps query uses INTEGER PRIMARY KEY scan without TEMP B-TREE', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`
      CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER NOT NULL, metadata BLOB);
      CREATE INDEX idx_steps_step_type ON steps(step_type);
    `);
    const ins = db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (?, ?, ?)');
    for (let i = 1; i <= 200; i += 1) {
      ins.run(i, i % 2 === 0 ? 15 : 132, Buffer.from([1, 2, 3]));
    }

    const optimizedSql =
      'SELECT idx, step_type, metadata FROM steps WHERE idx > ? AND +step_type IN (14, 15, 101, 132) AND metadata IS NOT NULL ORDER BY idx ASC';
    const planRows = db.prepare(`EXPLAIN QUERY PLAN ${optimizedSql}`).all(-1) as Array<{
      detail?: string;
    }>;
    const planText = planRows.map((r) => String(r.detail || '')).join(' | ');
    assert.match(planText, /INTEGER PRIMARY KEY/i);
    assert.doesNotMatch(planText, /TEMP B-TREE/i);
    assert.doesNotMatch(planText, /idx_steps_step_type/i);

    // Ensure shared SQLite usage sync actually uses the +step_type form.
    const usageSyncSrc = fs.readFileSync(path.resolve('src/node/usage/sync.ts'), 'utf8');
    assert.ok(usageSyncSrc.includes('+step_type IN (14, 15, 101, 132)'));
  } finally {
    db.close();
  }
});

test('monitorDataReader and homeAnalyticsReader persist to SQLite usage-cache.db, evict on idle, and reload cleanly', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-perf-evict-'));
  const convDir = path.join(tmpDir, 'conversations');
  const cacheDb = path.join(tmpDir, 'usage-cache.db');
  fs.mkdirSync(convDir, { recursive: true });

  const cid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  const dbPath = path.join(convDir, `${cid}.db`);
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB, step_payload BLOB);
    CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
  `);
  db.close();

  try {
    const monReader = createMonitorDataReader({ idleEvictMs: 35 });
    const homeReader = createHomeAnalyticsReader({ idleEvictMs: 35 });

    const r1 = await monReader.queryRequests({ force: true }, convDir, cacheDb);
    assert.equal(r1.ok, true);
    assert.equal(fs.existsSync(cacheDb), true);

    const h1 = await homeReader.getHome({ range: '7d', projectId: 'all' }, convDir, cacheDb);
    assert.equal(h1.ok, true);
    assert.equal(fs.existsSync(cacheDb), true);

    // Wait past idleEvictMs so SQLite handles close and shrink_memory runs, then verify seamless reopen.
    await new Promise((resolve) => setTimeout(resolve, 65));

    const r2 = await monReader.queryRequests({}, convDir, cacheDb);
    assert.equal(r2.ok, true);
    assert.ok(r2.snapshot);

    const h2 = await homeReader.getHome({ range: '7d', projectId: 'all' }, convDir, cacheDb);
    assert.equal(h2.ok, true);
    assert.ok(h2.snapshot);

    monReader.clear();
    homeReader.clear();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('toolbar renderCardHtml produces deterministic HTML across repeated renders with speed sparkline', () => {
  const nowMs = Date.UTC(2026, 11, 4, 12, 0, 0);
  const telemetry = {
    cascadeId: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    source: 'sqlite' as const,
    requestCount: 3,
    inputTokens: 10_000,
    outputTokens: 3_000,
    responseOutputTokens: 2_000,
    thinkingOutputTokens: 1_000,
    cacheReadTokens: 80_000,
    cacheWriteTokens: 0,
    totalTokens: 93_000,
    avgTps: 85,
    latestTps: 92,
    peakTps: 104,
    rateSamples: 3,
    avgTtftSec: 1.2,
    ttftSamples: 3,
    cacheHitRate: 0.89,
    cacheWarn: false,
    estimatedCostUsd: 0.12,
    costSamples: 3,
    costEstimated: false,
    longContextRequests: 0,
    maxGenIdx: 3,
    updatedAtMs: nowMs,
    modelId: 'gemini-4-neon',
    modelLabel: 'Gemini 4 Neon',
    startedAtMs: nowMs - 60_000,
    lastUserInputMs: nowMs - 30_000,
    lastUserMessage: 'test',
    turnCount: 2,
    stepCount: 8,
    modelTimeSec: 25,
    toolTimeSec: 5,
    speedHistory: [
      { seq: 1, tps: 78, modelId: 'gemini-4-neon', timestampMs: nowMs - 30_000 },
      { seq: 2, tps: 92, modelId: 'gemini-4-neon', timestampMs: nowMs - 10_000 },
    ],
  };
  const ctxSnap = {
    usedTokens: 42_000,
    maxTokens: 512_000,
    limitTokens: 512_000,
    remainingTokens: 470_000,
    pct: 8,
    pctExact: 8.2,
    level: 'ok' as const,
    modelLabel: 'Gemini 4 Neon',
    compacted: false,
    compactionCount: 0,
    compactedSinceLastCall: false,
    categories: [{ key: 'chat' as const, label: '对话', tokens: 42_000, pct: 8.2, items: [] }],
    perf: null,
    latestInputCache: null,
  };

  const html1 = renderCardHtml(
    null,
    -1,
    'Gemini 4 Neon',
    ctxSnap,
    DEFAULT_CONFIG,
    nowMs,
    nowMs,
    'idle',
    [],
    [],
    new Map(),
    null,
    { phase: 'idle', progress: null },
    true,
    null,
    telemetry
  );
  const html2 = renderCardHtml(
    null,
    -1,
    'Gemini 4 Neon',
    ctxSnap,
    DEFAULT_CONFIG,
    nowMs,
    nowMs,
    'idle',
    [],
    [],
    new Map(),
    null,
    { phase: 'idle', progress: null },
    true,
    null,
    telemetry
  );

  assert.equal(html1, html2);
  assert.ok(html1.includes('agt-spark-grad-tb-speed'));
});

test('extractSubagentRowStatsFromState resolves latest step model without running full telemetry accumulator', () => {
  const stats = extractSubagentRowStatsFromState({
    contextWindowUsage: {
      estimatedTokensUsed: 20_000,
      maxContextTokens: 200_000,
    },
    trajectorySlice: {
      stepsInSlice: [
        { metadata: { modelUsage: { inputTokens: 100 }, modelLabel: 'Old Model', generatorModel: 'old-id' } },
        { metadata: { modelUsage: { inputTokens: 500 }, modelLabel: 'Gemini 4 Neon (High)', generatorModel: 'gemini-4-neon' } },
      ],
    },
  });
  assert.ok(stats);
  assert.equal(stats.contextPctText, '10.0%');
  assert.equal(stats.modelFull, 'Gemini 4 Neon (High)');
  assert.equal(stats.modelBadge, 'Neon');
});

test('dom-bus filters plugin-owned overlay mutations to prevent self-trigger storms', () => {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevMO = (globalThis as Record<string, unknown>).MutationObserver;

  let moCallback: ((mutations: MutationRecord[]) => void) | null = null;
  class FakeObserver {
    constructor(cb: (mutations: MutationRecord[]) => void) {
      moCallback = cb;
    }
    observe() {}
    disconnect() {
      moCallback = null;
    }
  }
  const makeEl = (matched: boolean) =>
    ({
      nodeType: 1,
      isConnected: true,
      parentElement: null,
      closest: (sel: string) => (matched && sel.includes('#agt-toolbar-card') ? ({ isConnected: true } as Element) : null),
    }) as unknown as Element;

  try {
    (globalThis as Record<string, unknown>).document = { body: { nodeType: 1 } };
    (globalThis as Record<string, unknown>).MutationObserver = FakeObserver;

    let calls = 0;
    const unsub = subscribeBodyChildList(() => {
      calls += 1;
    });

    assert.ok(moCallback);
    (moCallback as (mutations: MutationRecord[]) => void)([
      { target: makeEl(true) } as unknown as MutationRecord,
    ]);
    assert.equal(calls, 0);

    (moCallback as (mutations: MutationRecord[]) => void)([
      { target: makeEl(false) } as unknown as MutationRecord,
    ]);
    assert.equal(calls, 1);

    unsub();
  } finally {
    if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = prevDoc;
    if (prevMO === undefined) delete (globalThis as Record<string, unknown>).MutationObserver;
    else (globalThis as Record<string, unknown>).MutationObserver = prevMO;
  }
});

test('readWallpaperMetaSync caches stat hits and invalidates immediately when metadata changes', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-wp-cache-'));
  try {
    const paths = resolvePaths(DEFAULT_CONFIG, { baseDir: tmpDir });
    const store = createWallpaperStore();
    const validPngBase64 =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const saved = await store.saveUpload(paths, {
      filename: 'one.png',
      mimeType: 'image/png',
      base64: validPngBase64,
    });
    assert.equal(saved.ok, true);

    const m1 = readWallpaperMetaSync(paths);
    const m2 = readWallpaperMetaSync(paths);
    assert.ok(m1);
    assert.equal(m1, m2);

    const saved2 = await store.saveUpload(paths, {
      filename: 'two.png',
      mimeType: 'image/png',
      base64: validPngBase64,
    });
    assert.equal(saved2.ok, true);
    const m3 = readWallpaperMetaSync(paths);
    assert.ok(m3);
    assert.equal(m3.filename, 'two.png');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('computeCoreReloadSignature caches bundle digest across repeated config checks', () => {
  const bigRuntime = 'x'.repeat(100_000);
  const bigCss = 'y'.repeat(50_000);
  const s1 = computeCoreReloadSignature({
    config: DEFAULT_CONFIG,
    i18nOverrides: {},
    runtimeJs: bigRuntime,
    cssText: bigCss,
  });
  const s2 = computeCoreReloadSignature({
    config: DEFAULT_CONFIG,
    i18nOverrides: {},
    runtimeJs: bigRuntime,
    cssText: bigCss,
  });
  const s3 = computeCoreReloadSignature({
    config: DEFAULT_CONFIG,
    i18nOverrides: {},
    runtimeJs: `${bigRuntime}!`,
    cssText: bigCss,
  });
  assert.equal(s1, s2);
  assert.notEqual(s1, s3);
});

test('CSS regressions: closed monitor drawer mask avoids backdrop-filter and perf.css drops legacy perf-relief rules', () => {
  const monitorCss = fs.readFileSync(path.resolve('src/styles/components/monitor.css'), 'utf8');
  const closedMaskBlock = monitorCss.match(/\.agt-mon-drawer-mask\s*\{[^}]*\}/);
  assert.ok(closedMaskBlock);
  assert.match(closedMaskBlock[0], /visibility:\s*hidden/);
  assert.doesNotMatch(closedMaskBlock[0], /backdrop-filter/);

  const openMaskBlock = monitorCss.match(/\.agt-mon-drawer-mask\[data-open='true'\]\s*\{[^}]*\}/);
  assert.ok(openMaskBlock);
  assert.match(openMaskBlock[0], /backdrop-filter:\s*blur\(2px\)/);

  const perfCss = fs.readFileSync(path.resolve('src/styles/components/perf.css'), 'utf8');
  assert.doesNotMatch(perfCss, /\[class\*='backdrop-blur'\]/);
  assert.doesNotMatch(perfCss, /data-agt-perf-relief/);
  assert.match(perfCss, /\.agt-perf-drawer-mask/);

  const baseCss = fs.readFileSync(path.resolve('src/styles/themes/base.css'), 'utf8');
  assert.match(baseCss, /@keyframes\s+agt-shimmer-accent/);
  assert.match(baseCss, /animation-timing-function:\s*steps\(32,\s*end\)/);
  assert.match(baseCss, /contain:\s*layout style paint/);
  assert.match(baseCss, /transform:\s*translateZ\(0\)/);
  assert.doesNotMatch(baseCss, /will-change:\s*background-position/);

  const statsCss = fs.readFileSync(path.resolve('src/styles/components/stats.css'), 'utf8');
  const ovStatsBlock = statsCss.match(/\.agt-ov-stats\s*\{[^}]*\}/);
  assert.ok(ovStatsBlock);
  assert.match(ovStatsBlock[0], /isolation:\s*isolate/);
  assert.match(ovStatsBlock[0], /contain:\s*layout style paint/);
  assert.match(ovStatsBlock[0], /transform:\s*translateZ\(0\)/);

  const progressCss = fs.readFileSync(path.resolve('src/styles/components/progress.css'), 'utf8');
  const opBlock = progressCss.match(/\.agt-op\s*\{[^}]*\}/);
  assert.ok(opBlock);
  assert.match(opBlock[0], /isolation:\s*isolate/);
  assert.match(opBlock[0], /contain:\s*layout style paint/);
  assert.match(opBlock[0], /transform:\s*translateZ\(0\)/);
  assert.match(progressCss, /\.agt-op\[data-collapsed='true'\]\s+\.agt-op-summary-dot/);
  assert.doesNotMatch(progressCss, /mask-image\s*:/);
  assert.doesNotMatch(progressCss, /\.agt-op-popover\b/);
  const opCardBlock = progressCss.match(/\.agt-op-card\s*\{[^}]*\}/);
  assert.ok(opCardBlock);
  assert.doesNotMatch(opCardBlock[0], /backdrop-filter/);

  const petCss = fs.readFileSync(path.resolve('src/styles/components/pet.css'), 'utf8');
  assert.doesNotMatch(petCss, /\.agt-pet-beam\b/);
  const hitboxBlock = petCss.match(/#agt-pet-stage\s+\.agt-pet-hitbox\s*\{[^}]*\}/);
  assert.ok(hitboxBlock);
  assert.doesNotMatch(hitboxBlock[0], /will-change\s*:/);

  const ambientCss = fs.readFileSync(path.resolve('src/styles/components/ambient.css'), 'utf8');
  const rimBlock = ambientCss.match(/#agt-composer-rim\s*\{[^}]*\}/);
  assert.ok(rimBlock);
  assert.doesNotMatch(ambientCss, /mask-image\s*:/);
  assert.doesNotMatch(ambientCss, /filter\s*:\s*blur\(/);

  const toolbarCss = fs.readFileSync(path.resolve('src/styles/components/toolbar.css'), 'utf8');
  const closedToolbarBlock = toolbarCss.match(/\.agt-toolbar-card\[data-open='false'\]\s*\{[^}]*\}/);
  assert.ok(closedToolbarBlock);
  assert.match(closedToolbarBlock[0], /visibility:\s*hidden/);

  const menuCss = fs.readFileSync(path.resolve('src/styles/components/menu.css'), 'utf8');
  const closedMenuBlock = menuCss.match(/\.agt-menu\s*\{[^}]*\}/);
  assert.ok(closedMenuBlock);
  assert.match(closedMenuBlock[0], /visibility:\s*hidden/);
});

test('read-only host SQLite helper enforces query_only/cache_size/mmap_size and runs shrink_memory before close', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-sqlite-ro-'));
  const dbPath = path.join(tmpDir, 'host.db');
  try {
    const rw = new DatabaseSync(dbPath);
    rw.exec("CREATE TABLE items (id INTEGER PRIMARY KEY, val TEXT); INSERT INTO items VALUES (1, 'ok');");
    rw.close();

    const ro = openReadOnlyHostDb(DatabaseSync as unknown as DatabaseSyncCtor, dbPath);
    assert.equal(ro.prepare('PRAGMA query_only').get()?.query_only, 1);
    assert.equal(ro.prepare('PRAGMA cache_size').get()?.cache_size, -256);
    assert.equal(ro.prepare('PRAGMA mmap_size').get()?.mmap_size, 0);
    assert.equal(ro.prepare('SELECT val FROM items WHERE id = 1').get()?.val, 'ok');
    assert.throws(() => ro.exec("INSERT INTO items VALUES (2, 'blocked')"));
    closeReadOnlyHostDb(ro);

    // Verify exact exec call ordering on open and close with a spy DB.
    const events: string[] = [];
    class SpyDb implements SqliteDatabaseLike {
      constructor(
        _location: string,
        options?: { readOnly?: boolean; open?: boolean; timeout?: number }
      ) {
        events.push(`open:${options?.readOnly ? 'ro' : 'rw'}`);
      }
      exec(sql: string): void {
        events.push(`exec:${sql}`);
      }
      prepare(): never {
        throw new Error('not implemented');
      }
      close(): void {
        events.push('close');
      }
    }
    const spy = openReadOnlyHostDb(SpyDb as unknown as DatabaseSyncCtor, dbPath);
    closeReadOnlyHostDb(spy);
    assert.deepEqual(events, [
      'open:ro',
      `exec:${READONLY_HOST_DB_PRAGMAS}`,
      `exec:${SHRINK_MEMORY_PRAGMA}`,
      'close',
    ]);

    // Verify local writable SQLite helper applies WAL/cache_size=-512/mmap_size=0 and checkpoints before close.
    const rwPath = path.join(tmpDir, 'local-writable.db');
    const localDb = openLocalWritableDb(DatabaseSync as unknown as DatabaseSyncCtor, rwPath);
    assert.equal(localDb.prepare('PRAGMA cache_size').get()?.cache_size, -512);
    assert.equal(localDb.prepare('PRAGMA mmap_size').get()?.mmap_size, 0);
    localDb.exec('CREATE TABLE t (id INTEGER PRIMARY KEY);');
    localDb.prepare('INSERT INTO t VALUES (?)').run(1);
    assert.equal(localDb.prepare('SELECT id FROM t').get()?.id, 1);
    closeLocalWritableDb(localDb);

    events.length = 0;
    const spyRw = openLocalWritableDb(SpyDb as unknown as DatabaseSyncCtor, rwPath);
    closeLocalWritableDb(spyRw);
    assert.deepEqual(events, [
      'open:rw',
      `exec:${LOCAL_WRITABLE_DB_PRAGMAS}`,
      `exec:${CHECKPOINT_AND_SHRINK_PRAGMA}`,
      'close',
    ]);

    // Verify PRAGMA failure closes the handle cleanly without leaking it.
    let closedOnPragmaFail = false;
    class FailingPragmaDb implements SqliteDatabaseLike {
      exec(): void {
        throw new Error('pragma failed');
      }
      prepare(): never {
        throw new Error('not implemented');
      }
      close(): void {
        closedOnPragmaFail = true;
      }
    }
    assert.throws(
      () => openLocalWritableDb(FailingPragmaDb as unknown as DatabaseSyncCtor, rwPath),
      /pragma failed/
    );
    assert.equal(closedOnPragmaFail, true);

    // Ensure all host SQLite readers use the unified helper instead of raw new DatabaseSync.
    for (const rel of ['src/node/usage/sync.ts', 'src/node/features/telemetry.ts']) {
      const src = fs.readFileSync(path.resolve(rel), 'utf8');
      assert.doesNotMatch(src, /\bnew\s+DatabaseSync\b/, `${rel} must use openReadOnlyHostDb`);
      assert.match(src, /\bopenReadOnlyHostDb\(/, `${rel} must open host DBs via openReadOnlyHostDb`);
      assert.match(src, /\bcloseReadOnlyHostDb\(/, `${rel} must close host DBs via closeReadOnlyHostDb`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('runtime slice bundle packs/parses UTF-8 cleanly and supports zero-reload dynamic mount/unmount', () => {
  const sliceCodes = Object.fromEntries(
    RUNTIME_SLICE_NAMES.map((name) => [
      name,
      `globalThis.__SEEN__.push(${JSON.stringify(name === 'i18n' ? 'i18n:中文测试' : name)});`,
    ])
  ) as Record<RuntimeSliceName, string>;
  const packed = packRuntimeBundle('globalThis.__SEEN__ = ["core"];', sliceCodes);
  const parsed = parseRuntimeBundle(packed);
  assert.equal(parsed.indexed, true);

  const onlyPet = assembleRuntimeScript(parsed, ['pet']);
  const sandbox: Record<string, unknown> = { __SEEN__: [] };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(onlyPet, sandbox);
  assert.deepEqual(Array.from(sandbox.__SEEN__ as string[]), ['core', 'pet']);

  const withI18n = assembleRuntimeScript(parsed, ['i18n', 'home']);
  const sandbox2: Record<string, unknown> = { __SEEN__: [] };
  sandbox2.globalThis = sandbox2;
  vm.runInNewContext(withI18n, sandbox2);
  assert.deepEqual(Array.from(sandbox2.__SEEN__ as string[]), ['core', 'i18n:中文测试', 'home']);

  // End-to-end check on real built dist/runtime.bundle.js if present: boot core-only, then dynamically mount/unmount a slice.
  const distRuntimePath = path.resolve('dist/runtime.bundle.js');
  if (fs.existsSync(distRuntimePath)) {
    const raw = fs.readFileSync(distRuntimePath, 'utf8');
    const distParsed = parseRuntimeBundle(raw);
    assert.equal(distParsed.indexed, true);

    const minimalCfg = normalizeConfig({
      ...DEFAULT_CONFIG,
      i18n: { enabled: false },
      wallpaper: { ...DEFAULT_CONFIG.wallpaper, enabled: false },
      pet: { ...DEFAULT_CONFIG.pet, enabled: false },
      ambient: { ...DEFAULT_CONFIG.ambient, enabled: false, eventFx: false },
      home: { enabled: false },
      monitor: { enabled: false },
      perf: { ...DEFAULT_CONFIG.perf, enabled: false },
      toolbar: { ...DEFAULT_CONFIG.toolbar, enabled: false },
      menu: { ...DEFAULT_CONFIG.menu, enabled: false },
      sidebar: { ...DEFAULT_CONFIG.sidebar, enabled: false },
    });

    const script = buildEffectiveScript({
      boot: { config: minimalCfg, cssText: '', rpcAvailable: false },
      runtimeJs: raw,
    });

    const noopEl = {
      tagName: 'DIV',
      nodeType: 1,
      style: {},
      dataset: {},
      classList: { add() {}, remove() {}, toggle() {} },
      setAttribute() {},
      getAttribute() {
        return null;
      },
      removeAttribute() {},
      appendChild() {},
      remove() {},
      querySelector() {
        return null;
      },
      querySelectorAll() {
        return [];
      },
      addEventListener() {},
      removeEventListener() {},
      contains() {
        return false;
      },
      closest() {
        return null;
      },
    };
    const ctxObj: Record<string, unknown> = {
      console,
      setTimeout: () => 1,
      clearTimeout() {},
      setInterval: () => 1,
      clearInterval() {},
      requestAnimationFrame: () => 1,
      cancelAnimationFrame() {},
      URL,
      TextDecoder,
      TextEncoder,
      structuredClone,
      performance: { now: () => 0 },
      location: { pathname: '/', search: '', href: 'http://127.0.0.1/' },
      document: {
        hidden: false,
        readyState: 'complete',
        documentElement: { ...noopEl },
        head: { ...noopEl },
        body: { ...noopEl },
        createElement: () => ({ ...noopEl }),
        getElementById: () => null,
        querySelector: () => null,
        querySelectorAll: () => [],
        addEventListener() {},
        removeEventListener() {},
      },
      addEventListener() {},
      removeEventListener() {},
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    };
    ctxObj.window = ctxObj;
    ctxObj.globalThis = ctxObj;
    const vmCtx = vm.createContext(ctxObj);
    vm.runInContext(script, vmCtx);

    const shell = ctxObj.__AGT_SHELL__ as {
      generation: number;
      hasSlice(name: RuntimeSliceName): boolean;
      isSliceMounted(name: RuntimeSliceName): boolean;
      syncSlices(cfg: typeof minimalCfg): void;
      registerSlice(name: RuntimeSliceName, fn: () => { dispose(): void }): void;
    };
    assert.ok(shell, 'core micro-shell must expose __AGT_SHELL__');
    const genBefore = shell.generation;
    assert.equal(shell.hasSlice('i18n'), false);
    assert.equal(shell.hasSlice('pet'), false);
    assert.equal(shell.isSliceMounted('home'), false);

    // Simulate incremental hot-load of a single slice without re-evaluating core:
    let disposedCount = 0;
    shell.registerSlice('home', () => ({
      dispose() {
        disposedCount += 1;
      },
    }));
    shell.syncSlices(normalizeConfig({ ...minimalCfg, home: { enabled: true } }));
    assert.equal(shell.generation, genBefore, 'hot-mounting a slice must not reload core shell');
    assert.equal(shell.isSliceMounted('home'), true);

    // Turning slice OFF must unmount cleanly with zero core reload:
    shell.syncSlices(minimalCfg);
    assert.equal(shell.generation, genBefore);
    assert.equal(shell.isSliceMounted('home'), false);
    assert.equal(disposedCount, 1);

    (ctxObj.__AGT_CLEANUP__ as () => void)?.();
  }
});

test('usage-store SQL queries match JS aggregators and handle cursor-incremental appends with cache-drop continuity', async () => {
  const pbVarint = (n: number): Buffer => {
    const out: number[] = [];
    let v = BigInt(n);
    while (v >= 0x80n) {
      out.push(Number((v & 0x7fn) | 0x80n));
      v >>= 7n;
    }
    out.push(Number(v));
    return Buffer.from(out);
  };
  const pbFieldVarint = (field: number, val: number): Buffer =>
    Buffer.concat([pbVarint((field << 3) | 0), pbVarint(val)]);
  const pbBytes = (field: number, buf: Buffer): Buffer =>
    Buffer.concat([pbVarint((field << 3) | 2), pbVarint(buf.length), buf]);
  const pbString = (field: number, text: string): Buffer =>
    pbBytes(field, Buffer.from(text, 'utf8'));
  const makeStepMeta = (ms: number): Buffer =>
    pbBytes(1, pbFieldVarint(1, Math.floor(ms / 1000)));
  const makeGenMeta = (opts: {
    model: string;
    input: number;
    output: number;
    cacheRead: number;
    maxStepIdx: number;
    ttftSec?: number;
    streamSec?: number;
  }): Buffer => {
    const usage = Buffer.concat([
      pbFieldVarint(2, opts.input),
      pbFieldVarint(3, opts.output),
      pbFieldVarint(5, opts.cacheRead),
    ]);
    const chatModelParts: Buffer[] = [
      pbBytes(4, usage),
      pbString(19, opts.model),
      pbString(21, 'Gemini 4 Neon'),
    ];
    if (opts.ttftSec !== undefined) chatModelParts.push(pbBytes(11, pbFieldVarint(1, opts.ttftSec)));
    if (opts.streamSec !== undefined) chatModelParts.push(pbBytes(12, pbFieldVarint(1, opts.streamSec)));
    return Buffer.concat([
      pbBytes(1, Buffer.concat(chatModelParts)),
      pbFieldVarint(2, opts.maxStepIdx),
    ]);
  };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-usage-parity-'));
  const convDir = path.join(tmpDir, 'conversations');
  const cacheDb = path.join(tmpDir, 'usage-cache.db');
  const coldDb = path.join(tmpDir, 'usage-cold.db');
  fs.mkdirSync(convDir, { recursive: true });

  const nowMs = Date.UTC(2026, 11, 4, 12, 0, 0);
  const cid1 = '11111111-1111-4111-8111-111111111111';
  const dbPath1 = path.join(convDir, `${cid1}.db`);

  const hostDb = new DatabaseSync(dbPath1);
  hostDb.exec(`
    CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, metadata BLOB, step_payload BLOB);
    CREATE TABLE gen_metadata (idx INTEGER PRIMARY KEY, data BLOB);
  `);
  hostDb
    .prepare('INSERT INTO steps (idx, step_type, metadata, step_payload) VALUES (?, ?, ?, ?)')
    .run(1, 14, makeStepMeta(nowMs - 120_000), pbBytes(19, pbString(2, 'SQLite migration test')));
  hostDb
    .prepare('INSERT INTO steps (idx, step_type, metadata, step_payload) VALUES (?, ?, ?, ?)')
    .run(2, 15, makeStepMeta(nowMs - 100_000), null);
  hostDb.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
    0,
    makeGenMeta({
      model: 'gemini-4-neon',
      input: 5_000,
      output: 1_000,
      cacheRead: 95_000,
      maxStepIdx: 2,
      ttftSec: 1,
      streamSec: 10,
    })
  );
  hostDb.close();

  try {
    const store = createUsageStore({ idleEvictMs: 0 });
    const req1 = await store.queryMonitorRequests({ force: true }, convDir, cacheDb, nowMs);
    assert.equal(req1.ok, true);
    assert.equal(req1.snapshot?.rows.length, 1);
    assert.equal(req1.snapshot?.totalDropCountAll, 0);

    // Append a new step + gen_metadata row causing a cache drop across the incremental cursor boundary.
    const hostDb2 = new DatabaseSync(dbPath1);
    hostDb2
      .prepare('INSERT INTO steps (idx, step_type, metadata, step_payload) VALUES (?, ?, ?, ?)')
      .run(4, 15, makeStepMeta(nowMs - 30_000), null);
    hostDb2.prepare('INSERT INTO gen_metadata (idx, data) VALUES (?, ?)').run(
      1,
      makeGenMeta({
        model: 'gemini-4-neon',
        input: 90_000,
        output: 1_500,
        cacheRead: 2_000,
        maxStepIdx: 4,
        ttftSec: 2,
        streamSec: 15,
      })
    );
    hostDb2.close();
    // Bump mtime so signature changes deterministically even within the same millisecond.
    const future = new Date(Date.now() + 2_000);
    fs.utimesSync(dbPath1, future, future);

    // Incremental sync must detect the cache drop seamlessly and match a fresh cold rebuild bit-for-bit.
    const reqInc = await store.queryMonitorRequests(
      { force: true, search: 'custom-live-title', sessionTitles: { [cid1]: 'My Custom-Live-Title' } },
      convDir,
      cacheDb,
      nowMs
    );
    assert.equal(reqInc.ok, true);
    assert.equal(reqInc.snapshot?.rows.length, 2);
    assert.equal(reqInc.snapshot?.totalDropCountAll, 1);
    assert.equal(reqInc.snapshot?.rows[0].cacheDrop, true);

    const ovInc = await store.getMonitorOverview({ range: '7d', force: true }, convDir, cacheDb, nowMs);
    const homeInc = await store.getHomeAnalytics({ range: '7d', projectId: 'all' }, convDir, cacheDb, nowMs);

    const coldStore = createUsageStore({ idleEvictMs: 0 });
    const reqCold = await coldStore.queryMonitorRequests(
      { force: true, search: 'custom-live-title', sessionTitles: { [cid1]: 'My Custom-Live-Title' } },
      convDir,
      coldDb,
      nowMs
    );
    const ovCold = await coldStore.getMonitorOverview({ range: '7d', force: true }, convDir, coldDb, nowMs);
    const homeCold = await coldStore.getHomeAnalytics({ range: '7d', projectId: 'all' }, convDir, coldDb, nowMs);

    assert.deepEqual(reqInc.snapshot, reqCold.snapshot);
    assert.deepEqual(ovInc.snapshot, ovCold.snapshot);
    assert.deepEqual(homeInc.snapshot, homeCold.snapshot);

    // Cross-check against pure JS reference aggregators.
    const refEvents = annotateConversationCacheDrops([
      {
        genIdx: 0,
        stepIdx: 2,
        ts: nowMs - 100_000,
        modelId: 'gemini-4-neon',
        model: 'Gemini 4 Neon',
        input: 5_000,
        output: 1_000,
        responseOutput: 1_000,
        thinkingOutput: 0,
        cacheRead: 95_000,
        cacheWrite: 0,
        hitRate: null,
        prevHitRate: null,
        cacheDrop: false,
        tps: 100,
        ttftSec: 1,
        streamSec: 10,
        costUsd: reqCold.snapshot!.rows[1].costUsd,
        costEstimated: reqCold.snapshot!.rows[1].costEstimated,
        longContext: false,
        hasError: false,
      },
      {
        genIdx: 1,
        stepIdx: 4,
        ts: nowMs - 30_000,
        modelId: 'gemini-4-neon',
        model: 'Gemini 4 Neon',
        input: 90_000,
        output: 1_500,
        responseOutput: 1_500,
        thinkingOutput: 0,
        cacheRead: 2_000,
        cacheWrite: 0,
        hitRate: null,
        prevHitRate: null,
        cacheDrop: false,
        tps: 100,
        ttftSec: 2,
        streamSec: 15,
        costUsd: reqCold.snapshot!.rows[0].costUsd,
        costEstimated: reqCold.snapshot!.rows[0].costEstimated,
        longContext: false,
        hasError: false,
      },
    ]);
    const refMonRecs: MonitorConversationRecord[] = [
      {
        cascadeId: cid1,
        signature: 'ref',
        dedupCutoffStepIdx: -1,
        createdAtMs: nowMs - 120_000,
        lastActiveMs: nowMs - 30_000,
        fallbackTitle: 'SQLite migration test',
        isSubagent: false,
        events: refEvents,
      },
    ];
    const refIdx = buildSortedEventIndex(refMonRecs);
    const jsReq = queryMonitorRequests(
      refMonRecs,
      refIdx,
      { search: 'custom-live-title', sessionTitles: { [cid1]: 'My Custom-Live-Title' } },
      nowMs
    );
    const jsOv = aggregateMonitorOverview(refMonRecs, refIdx, '7d', nowMs);
    assert.deepEqual(reqInc.snapshot, jsReq);
    assert.deepEqual(ovInc.snapshot, jsOv);

    const dk = formatLocalDayKey(nowMs - 100_000);
    const hr = String(new Date(nowMs - 100_000).getHours());
    const refHomeRecs: ConversationAnalyticsRecord[] = [
      {
        cascadeId: cid1,
        signature: 'ref',
        projectId: 'outside-of-project',
        isSubagent: false,
        parentCascadeId: '',
        rootCascadeId: '',
        dedupCutoffStepIdx: -1,
        createdAtMs: nowMs - 120_000,
        lastActiveMs: nowMs - 30_000,
        days: {
          [dk]: {
            tokens: 194_500,
            input: 95_000,
            output: 2_500,
            cacheRead: 97_000,
            cacheWrite: 0,
            calls: 2,
            errors: 0,
            hours: {
              [hr]: { tokens: 194_500, input: 95_000, output: 2_500, cacheRead: 97_000, cacheWrite: 0, calls: 2 },
            },
            models: {
              'Gemini 4 Neon': {
                tokens: 194_500,
                input: 95_000,
                output: 2_500,
                cacheRead: 97_000,
                cacheWrite: 0,
                calls: 2,
                errors: 0,
                durSec: 28,
              },
            },
          },
        },
        activeSpans: mergeActiveSpans([
          [(nowMs - 120_000) / 1000, (nowMs - 120_000) / 1000],
          [(nowMs - 100_000) / 1000, (nowMs - 100_000) / 1000 + 11],
          [(nowMs - 30_000) / 1000, (nowMs - 30_000) / 1000 + 17],
        ]),
        recentModelCalls: {
          'Gemini 4 Neon': [
            [Math.round((nowMs - 100_000) / 1000), 1],
            [Math.round((nowMs - 30_000) / 1000), 1],
          ],
        },
      },
    ];
    const jsHome = aggregateHomeAnalytics(refHomeRecs, { range: '7d', projectId: 'all', nowMs });
    assert.deepEqual(homeInc.snapshot, jsHome);

    store.close();
    coldStore.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('createCdpBridge tracks newDocSlices across main-frame/subframe navigation and in-flight slice evals', async () => {
  const encodeWsTextFrame = (text: string): Buffer => {
    const payload = Buffer.from(text, 'utf8');
    const len = payload.length;
    if (len < 126) {
      return Buffer.concat([Buffer.from([0x81, len]), payload]);
    }
    if (len < 65536) {
      const hdr = Buffer.alloc(4);
      hdr[0] = 0x81;
      hdr[1] = 126;
      hdr.writeUInt16BE(len, 2);
      return Buffer.concat([hdr, payload]);
    }
    const hdr = Buffer.alloc(10);
    hdr[0] = 0x81;
    hdr[1] = 127;
    hdr.writeBigUInt64BE(BigInt(len), 2);
    return Buffer.concat([hdr, payload]);
  };

  const cdpState: {
    activeSocket: Duplex | null;
    nextScriptId: number;
    holdNextEval: boolean;
    heldEvalReply: (() => void) | null;
    onHeldEvalCaptured: (() => void) | null;
    evalReturnQueue: Array<Record<string, unknown>>;
    holdShellEvalOnly: boolean;
  } = {
    activeSocket: null,
    nextScriptId: 1,
    holdNextEval: false,
    heldEvalReply: null,
    onHeldEvalCaptured: null,
    evalReturnQueue: [],
    holdShellEvalOnly: false,
  };
  const evaluatedExpressions: string[] = [];
  const newDocSources: string[] = [];
  const flushHeldEval = () => {
    const fn = cdpState.heldEvalReply;
    cdpState.heldEvalReply = null;
    fn?.();
  };

  const sendEvent = (method: string, params: Record<string, unknown> = {}) => {
    if (!cdpState.activeSocket || cdpState.activeSocket.destroyed) return;
    cdpState.activeSocket.write(encodeWsTextFrame(JSON.stringify({ method, params })));
  };

  let port = 0;
  const server = http.createServer((req, res) => {
    if (req.url === '/json/list') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify([
          {
            id: 'target-1',
            type: 'page',
            title: 'Workspace - Antigravity',
            url: 'vscode-file://vscode-app/index.html',
            webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/target-1`,
          },
        ])
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  server.on('upgrade', (req, socket) => {
    const key = String(req.headers['sec-websocket-key'] || '');
    const accept = crypto
      .createHash('sha1')
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    cdpState.activeSocket = socket;
    let buf = Buffer.alloc(0);

    socket.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const opcode = buf[0] & 0x0f;
        const masked = (buf[1] & 0x80) !== 0;
        let payloadLen = buf[1] & 0x7f;
        let offset = 2;
        if (payloadLen === 126) {
          if (buf.length < 4) return;
          payloadLen = buf.readUInt16BE(2);
          offset = 4;
        } else if (payloadLen === 127) {
          if (buf.length < 10) return;
          payloadLen = Number(buf.readBigUInt64BE(2));
          offset = 10;
        }
        const maskLen = masked ? 4 : 0;
        if (buf.length < offset + maskLen + payloadLen) return;
        const maskKey = masked ? buf.subarray(offset, offset + 4) : null;
        const rawPayload = buf.subarray(offset + maskLen, offset + maskLen + payloadLen);
        buf = buf.subarray(offset + maskLen + payloadLen);

        if (opcode === 0x8) {
          socket.end(Buffer.from([0x88, 0x00]));
          return;
        }
        if (opcode !== 0x1) continue;

        const decoded = Buffer.alloc(rawPayload.length);
        for (let i = 0; i < rawPayload.length; i += 1) {
          decoded[i] = maskKey ? rawPayload[i] ^ maskKey[i & 3] : rawPayload[i];
        }
        const msg = JSON.parse(decoded.toString('utf8')) as {
          id: number;
          method: string;
          params?: { expression?: string; source?: string };
        };

        const reply = (result: Record<string, unknown> = {}) => {
          if (!socket.destroyed) {
            socket.write(encodeWsTextFrame(JSON.stringify({ id: msg.id, result })));
          }
        };

        if (msg.method === 'Page.addScriptToEvaluateOnNewDocument') {
          newDocSources.push(String(msg.params?.source || ''));
          reply({ identifier: `doc-script-${cdpState.nextScriptId++}` });
        } else if (msg.method === 'Page.getFrameTree') {
          reply({ frameTree: { frame: { id: 'main-1' } } });
        } else if (msg.method === 'Runtime.evaluate') {
          const expr = String(msg.params?.expression || '');
          evaluatedExpressions.push(expr);
          const nextReturn = cdpState.evalReturnQueue.shift() ?? { type: 'undefined' };
          const shouldHold =
            cdpState.holdNextEval && (!cdpState.holdShellEvalOnly || expr.includes('/*CORE*/'));
          if (shouldHold) {
            cdpState.holdNextEval = false;
            cdpState.holdShellEvalOnly = false;
            cdpState.heldEvalReply = () => reply({ result: nextReturn });
            cdpState.onHeldEvalCaptured?.();
            cdpState.onHeldEvalCaptured = null;
          } else {
            reply({ result: nextReturn });
          }
        } else {
          reply({});
        }
      }
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      port = typeof addr === 'object' && addr ? addr.port : 0;
      resolve();
    });
  });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-bridge-race-'));
  const paths = resolvePaths(undefined, {
    homeDir: tmpDir,
    baseDir: path.join(tmpDir, '.antigravity-helper'),
    platform: 'darwin',
  });
  fs.mkdirSync(path.dirname(paths.portFile), { recursive: true });
  fs.writeFileSync(paths.portFile, `${port}\n/devtools/browser/test\n`, 'utf8');

  const packedRuntime = packRuntimeBundle(
    '/*CORE*/',
    Object.fromEntries(RUNTIME_SLICE_NAMES.map((name) => [name, `/*SLICE:${name}*/`])) as Record<
      RuntimeSliceName,
      string
    >
  );

  let currentConfig = normalizeConfig({
    ...DEFAULT_CONFIG,
    i18n: { enabled: false },
    wallpaper: { ...DEFAULT_CONFIG.wallpaper, enabled: false },
    pet: { ...DEFAULT_CONFIG.pet, enabled: false },
    ambient: { ...DEFAULT_CONFIG.ambient, enabled: false, eventFx: false },
    home: { enabled: false },
    monitor: { enabled: false },
    perf: { ...DEFAULT_CONFIG.perf, enabled: false },
  });

  let resolveAttached!: () => void;
  const attachedReady = new Promise<void>((resolve) => {
    resolveAttached = resolve;
  });

  let rpcCalls = 0;
  const bridge = createCdpBridge({
    getPayload: () => ({
      boot: { config: currentConfig, cssText: '', rpcAvailable: true },
      runtimeJs: packedRuntime,
    }),
    getPaths: () => paths,
    getConfig: () => currentConfig,
    rpcHandlers: {
      'perf.stop': () => {
        rpcCalls += 1;
        return { ok: true };
      },
    } as unknown as Parameters<typeof createCdpBridge>[0]['rpcHandlers'],
    onAttached: () => resolveAttached(),
  });

  try {
    bridge.start();
    await attachedReady;
    assert.equal(bridge.attachedCount(), 1);
    evaluatedExpressions.length = 0;

    // 1. Hot-enable home slice without updating NewDocumentScript yet.
    currentConfig = normalizeConfig({ ...currentConfig, home: { enabled: true } });
    await bridge.syncSlices(currentConfig, null);
    assert.equal(evaluatedExpressions.length, 1);
    assert.ok(evaluatedExpressions[0].includes('/*SLICE:home*/'));
    evaluatedExpressions.length = 0;

    // 2. Subframe navigation (with parentId) must NOT reset loadedSlices.
    sendEvent('Page.frameNavigated', { frame: { id: 'child-1', parentId: 'main-1' } });
    await new Promise((r) => setTimeout(r, 20));
    await bridge.syncSlices(currentConfig, null);
    assert.equal(evaluatedExpressions.length, 1);
    assert.equal(
      evaluatedExpressions[0].includes('/*SLICE:home*/'),
      false,
      'subframe navigation must not clear loadedSlices'
    );
    evaluatedExpressions.length = 0;

    // 3. Main-frame navigation BEFORE refreshNewDocumentScripts must reset loadedSlices to
    // newDocSlices (which lacked home), so syncSlices must re-send home.
    sendEvent('Page.frameNavigated', { frame: { id: 'main-1' } });
    await new Promise((r) => setTimeout(r, 20));
    await bridge.syncSlices(currentConfig, null);
    assert.equal(evaluatedExpressions.length, 1);
    assert.equal(
      evaluatedExpressions[0].includes('/*SLICE:home*/'),
      true,
      'main-frame navigation before refreshNewDocumentScripts must resend missing slice'
    );
    evaluatedExpressions.length = 0;

    // 4. In-flight Runtime.evaluate interrupted by main-frame navigation must not mark slice loaded.
    currentConfig = normalizeConfig({ ...currentConfig, monitor: { enabled: true } });
    cdpState.holdNextEval = true;
    const evalCaptured = new Promise<void>((resolve) => {
      cdpState.onHeldEvalCaptured = resolve;
    });
    const inflightSync = bridge.syncSlices(currentConfig, null);
    await evalCaptured;
    sendEvent('Page.frameNavigated', { frame: { id: 'main-1' } });
    await new Promise((r) => setTimeout(r, 20));
    flushHeldEval();
    await inflightSync;
    evaluatedExpressions.length = 0;

    await bridge.syncSlices(currentConfig, null);
    assert.equal(evaluatedExpressions.length, 1);
    assert.equal(
      evaluatedExpressions[0].includes('/*SLICE:monitor*/'),
      true,
      'stale in-flight evaluate must not mark monitor loaded on the navigated document'
    );
    evaluatedExpressions.length = 0;

    // 5. After refreshNewDocumentScripts succeeds, main-frame navigation & executionContextsCleared
    // reset loadedSlices to the updated newDocSlices, so already-baked slices are not resent.
    await bridge.refreshNewDocumentScripts();
    sendEvent('Runtime.executionContextsCleared', {});
    sendEvent('Page.frameNavigated', { frame: { id: 'main-1' } });
    await new Promise((r) => setTimeout(r, 20));
    await bridge.syncSlices(currentConfig, null);
    assert.equal(evaluatedExpressions.length, 1);
    assert.equal(evaluatedExpressions[0].includes('/*SLICE:home*/'), false);
    assert.equal(evaluatedExpressions[0].includes('/*SLICE:monitor*/'), false);
    evaluatedExpressions.length = 0;

    // 6. On-demand slice loading (e.g. settings) evaluates slice code once, stays cached across
    // repeated calls, and resets cleanly after a main-frame navigation.
    const load1 = await bridge.loadSliceTarget('t1', 'settings');
    assert.deepEqual(load1, { ok: true, loaded: true });
    assert.equal(evaluatedExpressions.length, 1);
    assert.equal(evaluatedExpressions[0].includes('/*SLICE:settings*/'), true);
    evaluatedExpressions.length = 0;

    const load2 = await bridge.loadSliceTarget('t1', 'settings');
    assert.deepEqual(load2, { ok: true, loaded: true });
    assert.equal(evaluatedExpressions.length, 1);
    assert.equal(
      evaluatedExpressions[0].includes('/*SLICE:settings*/'),
      false,
      'already-loaded settings slice should only invoke mountSlice without resending payload'
    );
    evaluatedExpressions.length = 0;

    sendEvent('Page.frameNavigated', { frame: { id: 'main-1' } });
    await new Promise((r) => setTimeout(r, 20));
    const load3 = await bridge.loadSliceTarget('t1', 'settings');
    assert.deepEqual(load3, { ok: true, loaded: true });
    assert.equal(
      evaluatedExpressions[0].includes('/*SLICE:settings*/'),
      true,
      'after main-frame navigation, on-demand settings slice must be resent cleanly'
    );

    // 7. Runtime.bindingCalled from non-main / sub-iframe executionContextId is strictly rejected,
    // while main-frame default executionContextId dispatches cleanly.
    sendEvent('Runtime.executionContextCreated', {
      context: { id: 101, auxData: { frameId: 'main-1', isDefault: true } },
    });
    sendEvent('Runtime.executionContextCreated', {
      context: { id: 202, auxData: { frameId: 'child-1', isDefault: true } },
    });
    sendEvent('Runtime.bindingCalled', {
      name: RPC_SEND_BINDING,
      payload: JSON.stringify({ id: 1, method: 'perf.stop' }),
      executionContextId: 202,
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(rpcCalls, 0, 'sub-iframe binding call must be rejected');

    sendEvent('Runtime.bindingCalled', {
      name: RPC_SEND_BINDING,
      payload: JSON.stringify({ id: 2, method: 'perf.stop' }),
      executionContextId: 101,
    });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(rpcCalls, 1, 'main-frame default context binding call must succeed');

    // 8. Reloading while on-demand settings slice is already loaded (e.g. toggling sidebar.enabled
    // inside Settings) must include settings directly in the reload Runtime.evaluate payload while
    // keeping Page.addScriptToEvaluateOnNewDocument free of on-demand slices.
    evaluatedExpressions.length = 0;
    newDocSources.length = 0;
    currentConfig = normalizeConfig({
      ...currentConfig,
      sidebar: { ...currentConfig.sidebar, enabled: false },
    });
    await bridge.reloadAll();
    const reloadShellExpr = evaluatedExpressions.find((e) => e.includes('/*CORE*/')) ?? '';
    assert.equal(
      reloadShellExpr.includes('/*SLICE:settings*/'),
      true,
      'reloadAll must preserve already-loaded settings slice in synchronous eval payload'
    );
    assert.equal(
      newDocSources.some((src) => src.includes('/*SLICE:settings*/')),
      false,
      'Page.addScriptToEvaluateOnNewDocument must remain free of on-demand settings slice'
    );

    // After main-frame navigation, settings was not in newDocSlices and must be resent on demand.
    sendEvent('Page.frameNavigated', { frame: { id: 'main-1' } });
    await new Promise((r) => setTimeout(r, 20));
    evaluatedExpressions.length = 0;

    // 9. Mid-reload synchronous runtime.loadSlice (before reloadAll's Runtime.evaluate replies)
    // must see a cleared loadedSlices set, resend settings payload, and remain cached after reloadAll finishes.
    cdpState.holdNextEval = true;
    cdpState.holdShellEvalOnly = true;
    const reloadCaptured = new Promise<void>((resolve) => {
      cdpState.onHeldEvalCaptured = resolve;
    });
    const inflightReload = bridge.reloadAll();
    await reloadCaptured;

    const midReloadLoad = await bridge.loadSliceTarget('t1', 'settings');
    assert.deepEqual(midReloadLoad, { ok: true, loaded: true });
    assert.equal(
      evaluatedExpressions.some(
        (e) => !e.includes('/*CORE*/') && e.includes('/*SLICE:settings*/')
      ),
      true,
      'loadSliceTarget during in-flight shell reload must resend settings slice code'
    );

    flushHeldEval();
    await inflightReload;
    evaluatedExpressions.length = 0;

    // Completing reloadAll must NOT clobber the settings slice loaded during the reload.
    const postReloadLoad = await bridge.loadSliceTarget('t1', 'settings');
    assert.deepEqual(postReloadLoad, { ok: true, loaded: true });
    assert.equal(
      evaluatedExpressions.some((e) => e.includes('/*SLICE:settings*/')),
      false,
      'settings slice loaded during reload must remain cached in loadedSlices'
    );
    evaluatedExpressions.length = 0;

    // 10. Fast-path self-healing: if the page reports 'missing' for a slice cached in loadedSlices,
    // loadSliceTarget must evict stale state and resend slice code immediately; if 'mount-failed',
    // it must report failure instead of returning ok: true.
    cdpState.evalReturnQueue.push(
      { type: 'string', value: 'missing' },
      { type: 'string', value: 'mounted' }
    );
    const healedLoad = await bridge.loadSliceTarget('t1', 'settings');
    assert.deepEqual(healedLoad, { ok: true, loaded: true });
    assert.equal(evaluatedExpressions.length, 2);
    assert.equal(evaluatedExpressions[0].includes('/*SLICE:settings*/'), false);
    assert.equal(evaluatedExpressions[1].includes('/*SLICE:settings*/'), true);
    evaluatedExpressions.length = 0;

    cdpState.evalReturnQueue.push({ type: 'string', value: 'mount-failed' });
    const failedMount = await bridge.loadSliceTarget('t1', 'settings');
    assert.equal(failedMount.ok, false);
    assert.equal(failedMount.loaded, false);
  } finally {
    await bridge.stop();
    cdpState.activeSocket?.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('readContextFromProvider shares WeakMap cache across subscribers and invalidates on state or step changes', () => {
  const steps: Array<Record<string, unknown>> = [
    {
      metadata: {
        modelUsage: {
          inputTokens: 10_000,
          outputTokens: 2_000,
          cacheReadTokens: 40_000,
          cacheWriteTokens: 0,
        },
      },
    },
  ];
  const rawState: Record<string, unknown> = {
    contextWindowUsage: {
      estimatedTokensUsed: 52_000,
      maxContextTokens: 200_000,
    },
    trajectorySlice: { stepsInSlice: steps },
    compactedAtStepIndices: [],
  };
  const provider = { getState: () => rawState };

  const snap1 = readContextFromProvider(provider, 'zh');
  const snap2 = readContextFromProvider(provider, 'zh');
  assert.ok(snap1);
  assert.equal(snap1, snap2, 'same immutable rawState should return the exact cached ContextSnapshot');

  // Locale change must miss and recompute.
  const snapEn = readContextFromProvider(provider, 'en');
  assert.ok(snapEn);
  assert.notEqual(snapEn, snap1);

  // In-place steps growth must invalidate cache even if outer rawState reference was reused.
  steps.push({
    metadata: {
      modelUsage: {
        inputTokens: 20_000,
        outputTokens: 3_000,
        cacheReadTokens: 60_000,
        cacheWriteTokens: 0,
      },
    },
  });
  const snapAfterPush = readContextFromProvider(provider, 'en');
  assert.ok(snapAfterPush);
  assert.notEqual(snapAfterPush, snapEn);
});

test('dom-bus shares one root-attribute MutationObserver with per-subscriber filtering and lazy split watcher', () => {
  const prevDoc = globalThis.document;
  const prevMo = globalThis.MutationObserver;
  const docEl = { tagName: 'HTML' } as unknown as HTMLElement;
  const bodyEl = { tagName: 'BODY' } as unknown as HTMLElement;
  let created = 0;
  let disconnected = 0;
  const callbacks: Array<(records: MutationRecord[]) => void> = [];

  class FakeMo {
    private cb: (records: MutationRecord[]) => void;
    constructor(cb: (records: MutationRecord[]) => void) {
      this.cb = cb;
      created += 1;
      callbacks.push(cb);
    }
    observe() {}
    disconnect() {
      disconnected += 1;
    }
    takeRecords() {
      return [];
    }
  }

  try {
    (globalThis as Record<string, unknown>).document = {
      documentElement: docEl,
      body: bodyEl,
    };
    (globalThis as Record<string, unknown>).MutationObserver = FakeMo;

    let themeHits = 0;
    let ambientHits = 0;
    const unsubTheme = subscribeRootAttributes(
      () => {
        themeHits += 1;
      },
      { htmlAttributes: ['class', 'style'], bodyAttributes: ['class'] }
    );
    const unsubAmbient = subscribeRootAttributes(
      () => {
        ambientHits += 1;
      },
      { htmlAttributes: ['data-agt-theme', 'class', 'style'], bodyAttributes: ['class'] }
    );

    assert.equal(created, 1, 'multiple root attribute subscribers must share one observer');
    assert.equal(getRootAttributeSubscriberCount(), 2);

    // Mutating data-agt-theme must wake ambient without self-triggering theme.
    callbacks[0]?.([
      { target: docEl, attributeName: 'data-agt-theme' } as unknown as MutationRecord,
    ]);
    assert.equal(themeHits, 0);
    assert.equal(ambientHits, 1);

    // Mutating body class wakes both.
    callbacks[0]?.([{ target: bodyEl, attributeName: 'class' } as unknown as MutationRecord]);
    assert.equal(themeHits, 1);
    assert.equal(ambientHits, 2);

    // Split overlay watcher stays dormant (0 observers) when given no split targets.
    let splitHits = 0;
    const w1 = createSharedSplitOverlayWatcher(() => {
      splitHits += 1;
    });
    const w2 = createSharedSplitOverlayWatcher(() => {
      splitHits += 1;
    });
    w1.syncTargets([]);
    assert.equal(created, 1, 'empty split target list must not allocate an observer');

    const splitEl = { tagName: 'DIV' } as unknown as HTMLElement;
    w1.syncTargets([splitEl]);
    w2.syncTargets([splitEl]);
    assert.equal(created, 2, 'split watchers should share a single lazy observer');
    callbacks[1]?.([]);
    assert.equal(splitHits, 2);

    w1.dispose();
    assert.equal(disconnected, 0);
    w2.dispose();
    assert.equal(disconnected, 1);

    unsubTheme();
    assert.equal(disconnected, 1);
    unsubAmbient();
    assert.equal(disconnected, 2);
    assert.equal(getRootAttributeSubscriberCount(), 0);
  } finally {
    (globalThis as Record<string, unknown>).document = prevDoc;
    (globalThis as Record<string, unknown>).MutationObserver = prevMo;
  }
});

test('i18n flushes >250 dirty roots in bounded batches without falling back to full document.body scan', () => {
  const prevDoc = globalThis.document;
  const prevNf = globalThis.NodeFilter;
  const prevObs = globalThis.MutationObserver;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancel = globalThis.cancelAnimationFrame;

  const rafs: Array<() => void> = [];
  const obsState: { cb: ((records: Array<{ type: string; target: unknown }>) => void) | null } = {
    cb: null,
  };
  let bodyWalkedAfterInit = false;
  let initDone = false;

  const parentEl = {
    nodeType: 1,
    tagName: 'DIV',
    isConnected: true,
    parentNode: null as unknown,
    parentElement: null as unknown,
    closest: () => null,
    matches: () => false,
    hasAttribute: () => false,
    getAttribute: () => null,
    setAttribute() {},
    removeAttribute() {},
  };
  const bodyEl = {
    ...parentEl,
    tagName: 'BODY',
    __isBody: true,
  };
  parentEl.parentNode = bodyEl;
  parentEl.parentElement = bodyEl;

  class MockObs {
    constructor(cb: (records: Array<{ type: string; target: unknown }>) => void) {
      obsState.cb = cb;
    }
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }

  try {
    (globalThis as Record<string, unknown>).NodeFilter = {
      SHOW_ELEMENT: 1,
      SHOW_TEXT: 4,
      FILTER_ACCEPT: 1,
      FILTER_REJECT: 2,
      FILTER_SKIP: 3,
    };
    (globalThis as Record<string, unknown>).MutationObserver = MockObs;
    (globalThis as Record<string, unknown>).requestAnimationFrame = (fn: () => void) => {
      rafs.push(fn);
      return rafs.length;
    };
    (globalThis as Record<string, unknown>).cancelAnimationFrame = () => {};
    (globalThis as Record<string, unknown>).document = {
      body: bodyEl,
      createTreeWalker(root: unknown) {
        if (initDone && root === bodyEl) {
          bodyWalkedAfterInit = true;
        }
        return {
          currentNode: null,
          nextNode: () => false,
        };
      },
    };

    const cleanup = mountI18n({ baseDict: { Settings: '设置' } });
    initDone = true;

    const nodes = Array.from({ length: 260 }, () => ({
      nodeType: 3,
      nodeValue: 'Settings',
      isConnected: true,
      parentNode: parentEl,
      parentElement: parentEl,
    }));
    obsState.cb?.(nodes.map((target) => ({ type: 'characterData', target })));

    let safety = 0;
    while (rafs.length > 0 && safety < 20) {
      safety += 1;
      const batch = rafs.splice(0, rafs.length);
      for (const fn of batch) fn();
    }

    assert.equal(
      bodyWalkedAfterInit,
      false,
      'batching >200 dirty nodes must not fall back to full document.body TreeWalker scan'
    );
    assert.ok(nodes.every((n) => n.nodeValue === '设置'));
    cleanup();
  } finally {
    (globalThis as Record<string, unknown>).document = prevDoc;
    (globalThis as Record<string, unknown>).NodeFilter = prevNf;
    (globalThis as Record<string, unknown>).MutationObserver = prevObs;
    (globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf;
    (globalThis as Record<string, unknown>).cancelAnimationFrame = prevCancel;
  }
});

test('mountSettingsLoader stays dormant until settings-sidebar appears, then requests runtime.loadSlice once', async () => {
  const prevDoc = globalThis.document;
  const prevMo = globalThis.MutationObserver;
  const prevSend = (globalThis as Record<string, unknown>)[RPC_SEND_BINDING];
  let sidebarVisible = false;
  let sliceRegistered = false;
  let sliceMounted = false;
  const rpcCalls: Array<{ method: string; params: unknown }> = [];
  const moState: {
    cb: ((mutations: Array<{ addedNodes: Array<{ nodeType: number }> }>) => void) | null;
  } = { cb: null };

  class FakeMo {
    constructor(cb: (mutations: Array<{ addedNodes: Array<{ nodeType: number }> }>) => void) {
      moState.cb = cb;
    }
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }

  try {
    (globalThis as Record<string, unknown>).MutationObserver = FakeMo;
    (globalThis as Record<string, unknown>).document = {
      body: { nodeType: 1, isConnected: true },
      querySelector: (sel: string) =>
        sel === '[data-testid="settings-sidebar"]' && sidebarVisible ? { nodeType: 1 } : null,
    };

    const disposeRpc = mountRpc(null, null, true);
    (globalThis as Record<string, unknown>)[RPC_SEND_BINDING] = (raw: string) => {
      const env = JSON.parse(raw) as { id: number; method: string; params: unknown };
      rpcCalls.push({ method: env.method, params: env.params });
      sliceRegistered = true;
      const recv = (globalThis as Record<string, unknown>)[RPC_RECV_CALLBACK] as (
        res: { id: number; ok: boolean; data: unknown }
      ) => void;
      queueMicrotask(() => {
        recv({ id: env.id, ok: true, data: { ok: true, loaded: true } });
      });
    };

    const disposeLoader = mountSettingsLoader({
      hasSettingsSlice: () => sliceRegistered,
      isSettingsMounted: () => sliceMounted,
      mountSettingsSlice: () => {
        if (!sliceRegistered) return false;
        sliceMounted = true;
        return true;
      },
    });

    assert.equal(rpcCalls.length, 0, 'settings slice must not load before settings modal opens');

    // Opening Settings mounts [data-testid="settings-sidebar"] -> triggers lazy RPC load.
    sidebarVisible = true;
    moState.cb?.([{ addedNodes: [{ nodeType: 1 }] }]);
    await new Promise((r) => setTimeout(r, 40));

    assert.equal(rpcCalls.length, 1);
    assert.deepEqual(rpcCalls[0], { method: 'runtime.loadSlice', params: { name: 'settings' } });
    assert.equal(sliceMounted, true);

    disposeLoader();
    disposeRpc();
  } finally {
    (globalThis as Record<string, unknown>).document = prevDoc;
    (globalThis as Record<string, unknown>).MutationObserver = prevMo;
    if (prevSend === undefined) {
      delete (globalThis as Record<string, unknown>)[RPC_SEND_BINDING];
    } else {
      (globalThis as Record<string, unknown>)[RPC_SEND_BINDING] = prevSend;
    }
  }
});

test('mountSettingsLoader schedules automatic retry when runtime.loadSlice fails while modal remains open', async () => {
  const prevDoc = globalThis.document;
  const prevMo = globalThis.MutationObserver;
  const prevSend = (globalThis as Record<string, unknown>)[RPC_SEND_BINDING];
  let sliceRegistered = false;
  let sliceMounted = false;
  let attemptCount = 0;

  class FakeMo {
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }

  try {
    (globalThis as Record<string, unknown>).MutationObserver = FakeMo;
    (globalThis as Record<string, unknown>).document = {
      body: { nodeType: 1, isConnected: true },
      querySelector: (sel: string) =>
        sel === '[data-testid="settings-sidebar"]' ? { nodeType: 1 } : null,
    };

    const disposeRpc = mountRpc(null, null, true);
    (globalThis as Record<string, unknown>)[RPC_SEND_BINDING] = (raw: string) => {
      const env = JSON.parse(raw) as { id: number; method: string; params: unknown };
      attemptCount += 1;
      const recv = (globalThis as Record<string, unknown>)[RPC_RECV_CALLBACK] as (
        res: { id: number; ok: boolean; data: unknown }
      ) => void;
      queueMicrotask(() => {
        if (attemptCount === 1) {
          // Simulate stale/unmounted first response without registering the slice.
          recv({ id: env.id, ok: true, data: { ok: true, loaded: true } });
        } else {
          sliceRegistered = true;
          recv({ id: env.id, ok: true, data: { ok: true, loaded: true } });
        }
      });
    };

    const disposeLoader = mountSettingsLoader({
      retryBackoffMs: 30,
      hasSettingsSlice: () => sliceRegistered,
      isSettingsMounted: () => sliceMounted,
      mountSettingsSlice: () => {
        if (!sliceRegistered) return false;
        sliceMounted = true;
        return true;
      },
    });

    await new Promise((r) => setTimeout(r, 90));
    assert.equal(attemptCount, 2, 'loader must automatically retry after an unmounted load response');
    assert.equal(sliceMounted, true, 'settings must mount once retry succeeds');

    disposeLoader();
    disposeRpc();
  } finally {
    (globalThis as Record<string, unknown>).document = prevDoc;
    (globalThis as Record<string, unknown>).MutationObserver = prevMo;
    if (prevSend === undefined) {
      delete (globalThis as Record<string, unknown>)[RPC_SEND_BINDING];
    } else {
      (globalThis as Record<string, unknown>)[RPC_SEND_BINDING] = prevSend;
    }
  }
});

test('findToolbarMount single-trigger fast path avoids getBoundingClientRect forced layout', () => {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  let rectCalls = 0;
  const fakeParent = { nodeType: 1 };
  const fakeBox = { nodeType: 1 };
  const fakeTrigger = {
    parentElement: fakeParent,
    getBoundingClientRect: () => {
      rectCalls += 1;
      return { width: 100, height: 24, top: 0, left: 0, right: 100, bottom: 24 };
    },
    closest: () => fakeBox,
  };
  try {
    (globalThis as Record<string, unknown>).document = {
      querySelectorAll: () => [fakeTrigger],
    };
    const mount = findToolbarMount();
    assert.ok(mount);
    assert.equal(mount.anchor, fakeTrigger as unknown as HTMLElement);
    assert.equal(mount.parent, fakeParent as unknown as HTMLElement);
    assert.equal(mount.composerBox, fakeBox as unknown as HTMLElement);
    assert.equal(rectCalls, 0, 'single-trigger fast path must skip layout reads');
  } finally {
    (globalThis as Record<string, unknown>).document = prevDoc;
  }
});

test('dom-bus ignoreFloatingAndSidebar filters sidebar/portal hover churn while preserving unknown body and #root layout changes', () => {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevMO = (globalThis as Record<string, unknown>).MutationObserver;

  let moCallback: ((mutations: MutationRecord[]) => void) | null = null;
  class FakeObserver {
    constructor(cb: (mutations: MutationRecord[]) => void) {
      moCallback = cb;
    }
    observe() {}
    disconnect() {
      moCallback = null;
    }
  }

  const body = { nodeType: 1, isConnected: true, parentElement: null };
  const makeNode = (opts: {
    id?: string;
    attrs?: Record<string, string>;
    closestMatches?: string[];
  }) => {
    const attrs = opts.attrs ?? {};
    const closestMatches = opts.closestMatches ?? [];
    const self: Record<string, unknown> = {
      nodeType: 1,
      id: opts.id ?? '',
      isConnected: true,
      parentElement: body,
      getAttribute: (k: string) => (k in attrs ? attrs[k] : null),
      matches: (sel: string) => closestMatches.some((token) => sel.includes(token)),
      closest: (sel: string) =>
        closestMatches.some((token) => sel.includes(token)) ? (self as unknown as Element) : null,
    };
    return self as unknown as Element;
  };

  try {
    (globalThis as Record<string, unknown>).document = { body };
    (globalThis as Record<string, unknown>).MutationObserver = FakeObserver;

    let allCalls = 0;
    let layoutCalls = 0;
    const unsubAll = subscribeBodyChildList(() => {
      allCalls += 1;
    });
    const unsubLayout = subscribeBodyChildList(
      () => {
        layoutCalls += 1;
      },
      { ignoreFloatingAndSidebar: true }
    );

    assert.ok(moCallback);
    const emit = moCallback as (mutations: MutationRecord[]) => void;

    // 1. Base UI hover card portal mounted directly on document.body -> skipped by layout watcher, delivered to hover-card watchers.
    const hoverPortal = makeNode({
      id: ':rct2:',
      attrs: { 'data-base-ui-portal': '' },
      closestMatches: ['[data-base-ui-portal]'],
    });
    emit([{ target: body, addedNodes: [hoverPortal], removedNodes: [] } as unknown as MutationRecord]);
    assert.equal(allCalls, 1);
    assert.equal(layoutCalls, 0);

    // 2. Hover portal unmounted from document.body -> skipped by layout watcher.
    emit([{ target: body, addedNodes: [], removedNodes: [hoverPortal] } as unknown as MutationRecord]);
    assert.equal(allCalls, 2);
    assert.equal(layoutCalls, 0);

    // 3. Mutation inside sidebar conversation list or inside portal -> skipped by layout watcher.
    const sidebarRow = makeNode({ closestMatches: ['conversation-list-sidebar'] });
    const portalChild = makeNode({ closestMatches: ['[data-base-ui-portal]'] });
    emit([
      { target: sidebarRow, addedNodes: [], removedNodes: [] } as unknown as MutationRecord,
      { target: portalChild, addedNodes: [], removedNodes: [] } as unknown as MutationRecord,
    ]);
    assert.equal(allCalls, 3);
    assert.equal(layoutCalls, 0);

    // 4. Unknown direct child on document.body (e.g. #root or future host container) -> MUST NOT be filtered.
    const unknownHostWrapper = makeNode({ id: 'root' });
    emit([
      {
        target: body,
        addedNodes: [hoverPortal, unknownHostWrapper],
        removedNodes: [],
      } as unknown as MutationRecord,
    ]);
    assert.equal(allCalls, 4);
    assert.equal(layoutCalls, 1);

    // 5. Real layout mutation inside #root -> delivered to both.
    const mainPane = makeNode({});
    emit([{ target: mainPane, addedNodes: [], removedNodes: [] } as unknown as MutationRecord]);
    assert.equal(allCalls, 5);
    assert.equal(layoutCalls, 2);

    // 6. Transition filter skips non-layout transitions, portal transitions, and sidebar-row transforms,
    // while keeping container width/layout transitions.
    assert.equal(
      isRelevantLayoutTransition({ propertyName: 'background-color', target: mainPane } as unknown as TransitionEvent),
      false
    );
    assert.equal(
      isRelevantLayoutTransition({ propertyName: 'transform', target: portalChild } as unknown as TransitionEvent),
      false
    );
    assert.equal(
      isRelevantLayoutTransition({ propertyName: 'transform', target: sidebarRow } as unknown as TransitionEvent),
      false
    );
    assert.equal(
      isRelevantLayoutTransition({ propertyName: 'width', target: sidebarRow } as unknown as TransitionEvent),
      true
    );
    assert.equal(
      isRelevantLayoutTransition({ propertyName: 'transform', target: mainPane } as unknown as TransitionEvent),
      true
    );

    unsubAll();
    unsubLayout();
  } finally {
    if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = prevDoc;
    if (prevMO === undefined) delete (globalThis as Record<string, unknown>).MutationObserver;
    else (globalThis as Record<string, unknown>).MutationObserver = prevMO;
  }
});

test('measureVisibleComposerSurface reads rect and computedStyle at most once and respects occlusion rules', () => {
  const prevWin = (globalThis as Record<string, unknown>).window;
  let rectCalls = 0;
  let styleCalls = 0;

  const makeEl = (opts: { connected?: boolean; attrs?: Record<string, string>; width?: number }) => {
    const attrs = opts.attrs ?? {};
    return {
      isConnected: opts.connected ?? true,
      parentElement: null,
      getAttribute: (k: string) => (k in attrs ? attrs[k] : null),
      getBoundingClientRect: () => {
        rectCalls += 1;
        return {
          left: 40,
          top: 500,
          width: opts.width ?? 600,
          height: 88,
          right: 640,
          bottom: 588,
        };
      },
    } as unknown as HTMLElement;
  };

  try {
    (globalThis as Record<string, unknown>).window = {
      getComputedStyle: () => {
        styleCalls += 1;
        return {
          display: 'block',
          visibility: 'visible',
          opacity: '1',
          borderTopLeftRadius: '18px',
        };
      },
    };

    const visible = measureVisibleComposerSurface(makeEl({}));
    assert.ok(visible);
    assert.equal(visible.rect.width, 600);
    assert.equal(visible.computedStyle?.borderTopLeftRadius, '18px');
    assert.equal(rectCalls, 1);
    assert.equal(styleCalls, 1);

    // Occluded element short-circuits before layout/style reads.
    const occluded = measureVisibleComposerSurface(
      makeEl({ attrs: { 'data-split-overlaid': 'true' } })
    );
    assert.equal(occluded, null);
    assert.equal(rectCalls, 1);
    assert.equal(styleCalls, 1);

    // Base UI modal background inertness remains exempt for live preview.
    const modalBackdropExempt = measureVisibleComposerSurface(
      makeEl({ attrs: { inert: '', 'data-base-ui-inert': '' } })
    );
    assert.ok(modalBackdropExempt);
    assert.equal(rectCalls, 2);
    assert.equal(styleCalls, 2);
  } finally {
    if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWin;
  }
});

test('mountComposerRim skips synchronous layout reads on body hover-portal mutations and non-layout transitions', () => {
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevMO = (globalThis as Record<string, unknown>).MutationObserver;
  const prevRO = (globalThis as Record<string, unknown>).ResizeObserver;
  const prevIO = (globalThis as Record<string, unknown>).IntersectionObserver;
  const prevEl = (globalThis as Record<string, unknown>).Element;
  const prevHtmlEl = (globalThis as Record<string, unknown>).HTMLElement;

  let moCallback: ((mutations: MutationRecord[]) => void) | null = null;
  const docListeners = new Map<string, Set<(ev: unknown) => void>>();
  let rectReads = 0;

  class FakeMO {
    constructor(cb: (mutations: MutationRecord[]) => void) {
      moCallback = cb;
    }
    observe() {}
    disconnect() {
      moCallback = null;
    }
  }

  class FakeEl {
    nodeType = 1;
    tagName: string;
    id = '';
    className = '';
    children: FakeEl[] = [];
    parentElement: FakeEl | null = null;
    attrs = new Map<string, string>();
    classList = { contains: () => false };
    style: Record<string, unknown> & { setProperty: (k: string, v: string) => void };
    rect = { left: 100, top: 600, width: 560, height: 92, right: 660, bottom: 692 };
    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
      this.style = {
        setProperty: (k: string, v: string) => {
          (this.style as Record<string, unknown>)[k] = v;
        },
      };
    }
    get isConnected(): boolean {
      let cur: FakeEl | null = this;
      while (cur) {
        if (cur === body || cur === docEl) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    appendChild(child: FakeEl) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    append(...nodes: FakeEl[]) {
      for (const n of nodes) this.appendChild(n);
    }
    remove() {
      if (!this.parentElement) return;
      this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
      this.parentElement = null;
    }
    setAttribute(k: string, v: string) {
      this.attrs.set(k, v);
      if (k === 'id') this.id = v;
      if (k === 'class') this.className = v;
    }
    getAttribute(k: string) {
      return this.attrs.get(k) ?? null;
    }
    removeAttribute(k: string) {
      this.attrs.delete(k);
    }
    matches(sel: string) {
      if (sel.includes('data-base-ui-portal') && this.attrs.has('data-base-ui-portal')) return true;
      return false;
    }
    closest(sel: string): FakeEl | null {
      let cur: FakeEl | null = this;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelector(sel: string): FakeEl | null {
      for (const ch of this.children) {
        if (sel === '[contenteditable="true"]' && ch.getAttribute('contenteditable') === 'true') {
          return ch;
        }
        const nested = ch.querySelector(sel);
        if (nested) return nested;
      }
      return null;
    }
    querySelectorAll(sel: string): FakeEl[] {
      const out: FakeEl[] = [];
      const walk = (n: FakeEl) => {
        for (const ch of n.children) {
          if (sel === '[contenteditable="true"]' && ch.getAttribute('contenteditable') === 'true') {
            out.push(ch);
          }
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    getBoundingClientRect() {
      rectReads += 1;
      return this.rect;
    }
  }

  const docEl = new FakeEl('html');
  docEl.setAttribute('data-agt-theme', 'dark');
  const body = new FakeEl('body');
  docEl.appendChild(body);
  const composerSurface = new FakeEl('div');
  composerSurface.className = 'rounded-2xl border bg-card';
  const editor = new FakeEl('div');
  editor.setAttribute('contenteditable', 'true');
  editor.setAttribute('role', 'textbox');
  editor.rect = { left: 116, top: 620, width: 480, height: 28, right: 596, bottom: 648 };
  composerSurface.appendChild(editor);
  body.appendChild(composerSurface);

  const rafQueue: Array<() => void> = [];
  try {
    (globalThis as Record<string, unknown>).Element = FakeEl;
    (globalThis as Record<string, unknown>).HTMLElement = FakeEl;
    (globalThis as Record<string, unknown>).MutationObserver = FakeMO;
    (globalThis as Record<string, unknown>).ResizeObserver = class {
      observe() {}
      disconnect() {}
    };
    (globalThis as Record<string, unknown>).IntersectionObserver = class {
      observe() {}
      disconnect() {}
    };
    (globalThis as Record<string, unknown>).document = {
      documentElement: docEl,
      body,
      hidden: false,
      createElement: (tag: string) => new FakeEl(tag),
      createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
      getElementById: (id: string) => body.children.find((c) => c.id === id) ?? null,
      querySelector: (sel: string) => body.querySelector(sel),
      querySelectorAll: (sel: string) => body.querySelectorAll(sel),
      addEventListener: (type: string, fn: (ev: unknown) => void) => {
        if (!docListeners.has(type)) docListeners.set(type, new Set());
        docListeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: (ev: unknown) => void) => {
        docListeners.get(type)?.delete(fn);
      },
    };
    (globalThis as Record<string, unknown>).window = {
      innerWidth: 1440,
      innerHeight: 900,
      addEventListener: () => {},
      removeEventListener: () => {},
      requestAnimationFrame: (cb: () => void) => {
        rafQueue.push(cb);
        return rafQueue.length;
      },
      cancelAnimationFrame: () => {},
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      getComputedStyle: (el: FakeEl) => ({
        display: 'block',
        visibility: 'visible',
        opacity: '1',
        borderTopLeftRadius: el === composerSurface ? '18px' : '0px',
        borderWidth: el === composerSurface ? '1px' : '0px',
        borderTopWidth: el === composerSurface ? '1px' : '0px',
        backgroundColor: el === composerSurface ? 'rgb(28, 31, 40)' : 'rgba(0, 0, 0, 0)',
        overflow: 'visible',
        overflowY: 'visible',
      }),
    };

    const handle = mountComposerRim({
      ...DEFAULT_CONFIG,
      ambient: { ...DEFAULT_CONFIG.ambient, enabled: true },
    });

    const readsAfterMount = rectReads;
    assert.ok(readsAfterMount > 0);
    assert.ok(moCallback);

    // Hover portal mount/unmount on document.body must cause 0 synchronous layout reads and 0 rAF syncs.
    const hoverPortal = new FakeEl('div');
    hoverPortal.setAttribute('data-base-ui-portal', '');
    (moCallback as (mutations: MutationRecord[]) => void)([
      { target: body, addedNodes: [hoverPortal], removedNodes: [] } as unknown as MutationRecord,
      { target: body, addedNodes: [], removedNodes: [hoverPortal] } as unknown as MutationRecord,
    ]);
    assert.equal(rectReads, readsAfterMount);
    assert.equal(rafQueue.length, 0);

    // Non-layout hover transitions (background-color / opacity / portal transform) must not schedule rect sync.
    for (const fn of docListeners.get('transitionend') ?? []) {
      fn({ propertyName: 'background-color', target: composerSurface });
      fn({ propertyName: 'opacity', target: composerSurface });
      fn({ propertyName: 'transform', target: hoverPortal });
    }
    assert.equal(rafQueue.length, 0);
    assert.equal(rectReads, readsAfterMount);

    handle.dispose();
  } finally {
    if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWin;
    if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = prevDoc;
    if (prevMO === undefined) delete (globalThis as Record<string, unknown>).MutationObserver;
    else (globalThis as Record<string, unknown>).MutationObserver = prevMO;
    if (prevRO === undefined) delete (globalThis as Record<string, unknown>).ResizeObserver;
    else (globalThis as Record<string, unknown>).ResizeObserver = prevRO;
    if (prevIO === undefined) delete (globalThis as Record<string, unknown>).IntersectionObserver;
    else (globalThis as Record<string, unknown>).IntersectionObserver = prevIO;
    if (prevEl === undefined) delete (globalThis as Record<string, unknown>).Element;
    else (globalThis as Record<string, unknown>).Element = prevEl;
    if (prevHtmlEl === undefined) delete (globalThis as Record<string, unknown>).HTMLElement;
    else (globalThis as Record<string, unknown>).HTMLElement = prevHtmlEl;
  }
});

test('mountHome uses zero body-subtree attribute observers off-Home and scopes visibility attributes to .agy-home ancestors', () => {
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevMO = (globalThis as Record<string, unknown>).MutationObserver;

  const observedCalls: Array<{ target: unknown; options: MutationObserverInit }> = [];
  class TrackingMO {
    constructor(_cb: MutationCallback) {}
    observe(target: Node, options?: MutationObserverInit) {
      observedCalls.push({ target, options: options ?? {} });
    }
    disconnect() {}
  }

  const body = { nodeType: 1, isConnected: true, parentElement: null };
  const docEl = { nodeType: 1, isConnected: true, parentElement: null };

  try {
    (globalThis as Record<string, unknown>).MutationObserver = TrackingMO;
    (globalThis as Record<string, unknown>).document = {
      documentElement: docEl,
      body,
      hidden: false,
      querySelectorAll: () => [],
      querySelector: () => null,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    (globalThis as Record<string, unknown>).window = {
      addEventListener: () => {},
      removeEventListener: () => {},
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
    };

    const dispose = mountHomePanel(DEFAULT_CONFIG);
    // Only the shared dom-bus childList observer may observe document.body with subtree:true — never attributes.
    const bodyAttrSubtreeObs = observedCalls.filter(
      (c) => c.target === body && Boolean(c.options.attributes)
    );
    assert.equal(
      bodyAttrSubtreeObs.length,
      0,
      'mountHome must not attach an attributes MutationObserver on document.body'
    );
    dispose();
  } finally {
    if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWin;
    if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = prevDoc;
    if (prevMO === undefined) delete (globalThis as Record<string, unknown>).MutationObserver;
    else (globalThis as Record<string, unknown>).MutationObserver = prevMO;
  }
});

test('mountWallpaper avoids redundant html attribute writes on repeated unchanged updates', () => {
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevMO = (globalThis as Record<string, unknown>).MutationObserver;
  const prevBlobCache = (globalThis as Record<string, unknown>).__AGT_WALLPAPER_BLOB_CACHE__;

  const attrWrites = new Map<string, number>();
  const htmlAttrs = new Map<string, string>();
  const html = {
    nodeType: 1,
    classList: { contains: () => false },
    style: {
      setProperty: () => {},
      removeProperty: () => {},
    },
    getAttribute: (k: string) => htmlAttrs.get(k) ?? null,
    hasAttribute: (k: string) => htmlAttrs.has(k),
    setAttribute: (k: string, v: string) => {
      attrWrites.set(k, (attrWrites.get(k) ?? 0) + 1);
      htmlAttrs.set(k, v);
    },
    removeAttribute: (k: string) => {
      htmlAttrs.delete(k);
    },
  };
  const bodyChildren: Array<Record<string, unknown>> = [];
  const body = {
    nodeType: 1,
    attributes: [],
    classList: { contains: () => false },
    getAttribute: () => null,
    isConnected: true,
    appendChild: (el: Record<string, unknown>) => {
      el.parentElement = body;
      el.isConnected = true;
      bodyChildren.push(el);
      return el;
    },
    insertBefore: (el: Record<string, unknown>) => {
      el.parentElement = body;
      el.isConnected = true;
      bodyChildren.unshift(el);
      return el;
    },
  };
  const makeFakeEl = (tag: string) => {
    const el: Record<string, unknown> = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      style: {} as Record<string, string>,
      parentElement: null,
      isConnected: false,
      attrs: new Map<string, string>(),
      setAttribute(k: string, v: string) {
        (this.attrs as Map<string, string>).set(k, v);
        if (k === 'id') this.id = v;
      },
      getAttribute(k: string) {
        return (this.attrs as Map<string, string>).get(k) ?? null;
      },
      hasAttribute(k: string) {
        return (this.attrs as Map<string, string>).has(k);
      },
      removeAttribute(k: string) {
        (this.attrs as Map<string, string>).delete(k);
      },
      appendChild(child: Record<string, unknown>) {
        child.parentElement = this;
        return child;
      },
      addEventListener() {},
      remove() {
        this.parentElement = null;
        this.isConnected = false;
      },
    };
    return el;
  };

  try {
    (globalThis as Record<string, unknown>).MutationObserver = class {
      observe() {}
      disconnect() {}
    };
    (globalThis as Record<string, unknown>).__AGT_WALLPAPER_BLOB_CACHE__ = {
      hash: 'abc123',
      blobUrl: 'blob:test-wallpaper',
      mimeType: 'image/png',
    };
    (globalThis as Record<string, unknown>).document = {
      documentElement: html,
      body,
      hidden: false,
      createElement: (tag: string) => makeFakeEl(tag),
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    (globalThis as Record<string, unknown>).window = {
      innerWidth: 1440,
      innerHeight: 900,
      location: { pathname: '/c/test' },
      addEventListener: () => {},
      removeEventListener: () => {},
      requestAnimationFrame: (cb: () => void) => {
        cb();
        return 1;
      },
      cancelAnimationFrame: () => {},
      getComputedStyle: () => ({ backgroundColor: 'rgb(20, 22, 25)', backgroundImage: 'none' }),
    };

    const wpCfg = {
      ...DEFAULT_CONFIG,
      wallpaper: { ...DEFAULT_CONFIG.wallpaper, enabled: true, scope: 'window' as const },
    };
    const meta = {
      hash: 'abc123',
      filename: 'bg.png',
      ext: '.png' as const,
      mimeType: 'image/png',
      bytes: 1024,
      width: 1920,
      height: 1080,
      updatedAt: 1_764_892_800_000,
    };

    const handle = mountWallpaper(wpCfg, { initialMedia: meta });
    const initialWrites = Object.fromEntries(attrWrites.entries());
    assert.equal(initialWrites['data-agt-wallpaper'], 1);
    assert.equal(initialWrites['data-agt-wallpaper-scope'], 1);
    assert.equal(initialWrites['data-agt-wp-tone'], 1);

    // Repeating identical snapshot update must produce zero redundant html setAttribute calls.
    handle.applySnapshot({ config: wpCfg.wallpaper, media: meta });
    assert.equal(attrWrites.get('data-agt-wallpaper'), 1);
    assert.equal(attrWrites.get('data-agt-wallpaper-scope'), 1);
    assert.equal(attrWrites.get('data-agt-wp-tone'), 1);

    handle.dispose();
  } finally {
    if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWin;
    if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = prevDoc;
    if (prevMO === undefined) delete (globalThis as Record<string, unknown>).MutationObserver;
    else (globalThis as Record<string, unknown>).MutationObserver = prevMO;
    if (prevBlobCache === undefined) delete (globalThis as Record<string, unknown>).__AGT_WALLPAPER_BLOB_CACHE__;
    else (globalThis as Record<string, unknown>).__AGT_WALLPAPER_BLOB_CACHE__ = prevBlobCache;
  }
});

test('mountSessionStats defers hover-card injection to rAF and skips popups unmounted during fast pointer sweeps', () => {
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevMO = (globalThis as Record<string, unknown>).MutationObserver;
  const prevRO = (globalThis as Record<string, unknown>).ResizeObserver;
  const prevHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
  const prevElement = (globalThis as Record<string, unknown>).Element;

  let moCallback: ((mutations: MutationRecord[]) => void) | null = null;
  const rafQueue: Array<() => void> = [];
  let roCreated = 0;

  class FakeEl {
    nodeType = 1;
    tagName: string;
    id = '';
    className = '';
    innerHTML = '';
    children: FakeEl[] = [];
    parentElement: FakeEl | null = null;
    attrs = new Map<string, string>();
    style: Record<string, string> = {};
    isConnected = true;
    __reactFiber$mock?: Record<string, unknown>;

    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }
    appendChild(child: FakeEl) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    remove() {
      if (this.parentElement) {
        this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
        this.parentElement = null;
      }
      this.isConnected = false;
    }
    setAttribute(k: string, v: string) {
      this.attrs.set(k, v);
      if (k === 'id') this.id = v;
      if (k === 'class') this.className = v;
    }
    getAttribute(k: string) {
      return this.attrs.get(k) ?? null;
    }
    hasAttribute(k: string) {
      return this.attrs.has(k);
    }
    removeAttribute(k: string) {
      this.attrs.delete(k);
    }
    matches(sel: string) {
      return sel.includes('data-hover-card-popup') && this.attrs.has('data-hover-card-popup');
    }
    closest() {
      return null;
    }
    querySelector(sel: string): FakeEl | null {
      if (sel.includes('data-agt-hover-stats')) {
        return this.children.find((c) => c.attrs.has('data-agt-hover-stats')) ?? null;
      }
      return null;
    }
    querySelectorAll(sel: string): FakeEl[] {
      if (sel.includes('data-hover-card-popup')) {
        const out: FakeEl[] = [];
        const walk = (el: FakeEl) => {
          for (const c of el.children) {
            if (c.attrs.has('data-hover-card-popup')) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      }
      return [];
    }
    addEventListener() {}
    removeEventListener() {}
    getBoundingClientRect() {
      return { left: 260, top: 100, width: 280, height: 180, right: 540, bottom: 280 };
    }
  }

  class FakeMO {
    constructor(cb: (mutations: MutationRecord[]) => void) {
      moCallback = cb;
    }
    observe() {}
    disconnect() {
      moCallback = null;
    }
  }

  const body = new FakeEl('body');
  const makeHoverPopup = (cid: string) => {
    const positioner = new FakeEl('div');
    positioner.style.position = 'fixed';
    const popup = new FakeEl('div');
    popup.setAttribute('data-hover-card-popup', '');
    popup.__reactFiber$mock = {
      memoizedProps: { cascadeId: cid, surface: 'sidebar' },
      return: null,
    };
    positioner.appendChild(popup);
    return { positioner, popup };
  };

  try {
    (globalThis as Record<string, unknown>).Element = FakeEl;
    (globalThis as Record<string, unknown>).HTMLElement = FakeEl;
    (globalThis as Record<string, unknown>).MutationObserver = FakeMO;
    (globalThis as Record<string, unknown>).ResizeObserver = class {
      constructor() {
        roCreated += 1;
      }
      observe() {}
      disconnect() {}
    };
    (globalThis as Record<string, unknown>).document = {
      body,
      hidden: false,
      createElement: (tag: string) => new FakeEl(tag),
      querySelectorAll: () => [],
      querySelector: () => null,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    (globalThis as Record<string, unknown>).window = {
      innerHeight: 900,
      addEventListener: () => {},
      removeEventListener: () => {},
      requestAnimationFrame: (cb: () => void) => {
        rafQueue.push(cb);
        return rafQueue.length;
      },
      cancelAnimationFrame: () => {},
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      setInterval: globalThis.setInterval,
      clearInterval: globalThis.clearInterval,
      getComputedStyle: () => ({ position: 'static' }),
    };

    const handle = mountSessionStats({
      ...DEFAULT_CONFIG,
      sidebar: { ...DEFAULT_CONFIG.sidebar, overviewStats: false, hoverStats: true },
    });

    assert.ok(moCallback);
    const emit = moCallback as (mutations: MutationRecord[]) => void;

    // Row 1 popup mounts, then unmounts before rAF (fast pointer sweep across sidebar rows).
    const first = makeHoverPopup('11111111-2222-4333-8444-555555555555');
    body.appendChild(first.positioner);
    emit([{ target: body, addedNodes: [first.positioner], removedNodes: [] } as unknown as MutationRecord]);

    // Must NOT mutate popup synchronously inside MutationObserver (prevents interleaving with Floating UI).
    assert.equal(first.popup.children.length, 0);
    assert.equal(roCreated, 0);
    assert.equal(rafQueue.length, 1);

    // Unmount first popup before rAF runs, mount second popup which stays open.
    first.positioner.remove();
    first.popup.isConnected = false;
    const second = makeHoverPopup('22222222-3333-4444-8555-666666666666');
    body.appendChild(second.positioner);
    emit([
      { target: body, addedNodes: [], removedNodes: [first.positioner] } as unknown as MutationRecord,
      { target: body, addedNodes: [second.positioner], removedNodes: [] } as unknown as MutationRecord,
    ]);

    // Coalesced into the single pending rAF.
    assert.equal(rafQueue.length, 1);
    assert.equal(second.popup.children.length, 0);

    // Flush rAF: first (disconnected) is skipped with 0 DOM writes; second (connected) gets attached once.
    const flush = rafQueue.shift()!;
    flush();
    assert.equal(first.popup.children.length, 0);
    assert.equal(second.popup.children.length, 1);
    assert.equal(second.popup.children[0]?.getAttribute('data-agt-hover-stats'), 'true');
    assert.equal(roCreated, 1);

    handle.dispose();
  } finally {
    if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWin;
    if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = prevDoc;
    if (prevMO === undefined) delete (globalThis as Record<string, unknown>).MutationObserver;
    else (globalThis as Record<string, unknown>).MutationObserver = prevMO;
    if (prevRO === undefined) delete (globalThis as Record<string, unknown>).ResizeObserver;
    else (globalThis as Record<string, unknown>).ResizeObserver = prevRO;
    if (prevHTMLElement === undefined) delete (globalThis as Record<string, unknown>).HTMLElement;
    else (globalThis as Record<string, unknown>).HTMLElement = prevHTMLElement;
    if (prevElement === undefined) delete (globalThis as Record<string, unknown>).Element;
    else (globalThis as Record<string, unknown>).Element = prevElement;
  }
});

test('buildEffectiveScript skips child iframes without allocating boot state or injecting styles', async () => {
  const built = (await buildIndexedRuntimeBundle({
    rootDir: path.resolve(process.cwd()),
    minify: true,
    logLevel: 'silent',
  })) as { packed: string };
  const script = buildEffectiveScript({
    boot: { config: DEFAULT_CONFIG, cssText: 'body { color: red; }', rpcAvailable: false },
    runtimeJs: built.packed,
  });

  const parentWin = {};
  const childWin: Record<string, unknown> = { top: parentWin };
  childWin.self = childWin;

  let styleAppended = 0;
  const fakeDoc = {
    documentElement: {
      setAttribute() {},
      removeAttribute() {},
      getAttribute() {
        return null;
      },
      appendChild() {
        styleAppended += 1;
      },
      style: { setProperty() {}, removeProperty() {} },
    },
    head: {
      appendChild() {
        styleAppended += 1;
      },
    },
    body: null,
    getElementById() {
      return null;
    },
    createElement() {
      return { id: '', textContent: '', setAttribute() {} };
    },
  };

  const childContext = vm.createContext({
    window: childWin,
    document: fakeDoc,
    console,
  });
  childContext.globalThis = childContext;
  vm.runInContext(script, childContext);

  assert.equal(childContext.__AGT_BOOT__, undefined);
  assert.equal(childContext.__AGT_SHELL__, undefined);
  assert.equal(childContext.__AGT_GEN__, undefined);
  assert.equal(styleAppended, 0);

  // SecurityError when accessing window.top in a hostile sandbox must also abort cleanly.
  const hostileWin: Record<string, unknown> = {};
  hostileWin.self = hostileWin;
  Object.defineProperty(hostileWin, 'top', {
    get() {
      throw new Error('SecurityError');
    },
  });
  const hostileContext = vm.createContext({
    window: hostileWin,
    document: fakeDoc,
    console,
  });
  hostileContext.globalThis = hostileContext;
  vm.runInContext(script, hostileContext);

  assert.equal(hostileContext.__AGT_BOOT__, undefined);
  assert.equal(hostileContext.__AGT_SHELL__, undefined);
  assert.equal(styleAppended, 0);
});

test('wallpaper layers omit forced translateZ(0) to avoid extra full-viewport compositing layers', () => {
  const wallpaperCss = fs.readFileSync(
    path.resolve('src/styles/components/wallpaper.css'),
    'utf8'
  );
  const mediaBlock = wallpaperCss.match(/#agt-wallpaper-root\s+\.agt-wp-media\s*\{[^}]*\}/);
  const tileBlock = wallpaperCss.match(/#agt-wallpaper-root\s+\.agt-wp-tile\s*\{[^}]*\}/);
  assert.ok(mediaBlock);
  assert.ok(tileBlock);
  assert.doesNotMatch(mediaBlock[0], /transform:\s*translateZ\(0\)/);
  assert.doesNotMatch(tileBlock[0], /transform:\s*translateZ\(0\)/);
});

test('measureVisibleComposerSurface reuses measurement within the same animation frame and refreshes next frame', () => {
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevDoc = (globalThis as Record<string, unknown>).document;
  let rectCalls = 0;
  let styleCalls = 0;
  let curWidth = 600;
  const timeline = { currentTime: 1000 };

  const el = {
    isConnected: true,
    parentElement: null,
    getAttribute: () => null,
    getBoundingClientRect: () => {
      rectCalls += 1;
      return { left: 40, top: 500, width: curWidth, height: 88, right: 40 + curWidth, bottom: 588 };
    },
  } as unknown as HTMLElement;

  try {
    (globalThis as Record<string, unknown>).document = { timeline };
    (globalThis as Record<string, unknown>).window = {
      getComputedStyle: () => {
        styleCalls += 1;
        return { display: 'block', visibility: 'visible', opacity: '1', borderTopLeftRadius: '18px' };
      },
    };

    const first = measureVisibleComposerSurface(el);
    const second = measureVisibleComposerSurface(el);
    const third = measureVisibleComposerSurface(el);
    assert.ok(first && second && third);
    assert.equal(first.rect.width, 600);
    assert.equal(second, first);
    assert.equal(third, first);
    assert.equal(rectCalls, 1);
    assert.equal(styleCalls, 1);

    // Next animation frame must re-measure fresh geometry.
    timeline.currentTime = 1008.3;
    curWidth = 520;
    const nextFrame = measureVisibleComposerSurface(el);
    assert.ok(nextFrame);
    assert.equal(nextFrame.rect.width, 520);
    assert.equal(rectCalls, 2);
    assert.equal(styleCalls, 2);
  } finally {
    if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWin;
    if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = prevDoc;
  }
});

test('speed baseline SQL query uses idx_ue_mon_model_ts in one pass with zero TEMP B-TREE', () => {
  const db = new DatabaseSync(':memory:');
  try {
    initUsageStoreSchema(db as unknown as Parameters<typeof initUsageStoreSchema>[0]);

    const aggPlan = db
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT model_monitor AS model, COUNT(*) AS n
         FROM usage_events
         WHERE in_monitor = 1 AND cascade_id != ? AND model_monitor IN (?)
         GROUP BY model_monitor`
      )
      .all('active-cid', 'Gemini 4 Neon')
      .map((r) => String(r.detail || ''))
      .join(' | ');
    assert.match(aggPlan, /idx_ue_mon_model_ts/);
    assert.doesNotMatch(aggPlan, /TEMP B-TREE/i);

    assert.deepEqual(
      queryModelSpeedBaselinesSql(
        db as unknown as Parameters<typeof queryModelSpeedBaselinesSql>[0],
        ['Gemini 4 Neon'],
        'active-cid'
      ),
      {}
    );
  } finally {
    db.close();
  }
});

test('purgeSingleWebviewTarget aborts on real CDP Runtime.evaluate visible+focused envelope without closing target', async () => {
  const seenMethods: string[] = [];
  let closeRequested = false;

  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/json/close/')) {
      closeRequested = true;
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('ok');
  });

  const encodeWsTextFrame = (text: string): Buffer => {
    const payload = Buffer.from(text, 'utf8');
    const len = payload.length;
    if (len < 126) return Buffer.concat([Buffer.from([0x81, len]), payload]);
    const hdr = Buffer.alloc(4);
    hdr[0] = 0x81;
    hdr[1] = 126;
    hdr.writeUInt16BE(len, 2);
    return Buffer.concat([hdr, payload]);
  };

  const sockets = new Set<Duplex>();
  server.on('upgrade', (req, socket: Duplex) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    const key = String(req.headers['sec-websocket-key'] || '');
    const accept = crypto
      .createHash('sha1')
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    let buf = Buffer.alloc(0);
    socket.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const opcode = buf[0]! & 0x0f;
        const masked = (buf[1]! & 0x80) !== 0;
        let payloadLen = buf[1]! & 0x7f;
        let offset = 2;
        if (payloadLen === 126) {
          if (buf.length < 4) return;
          payloadLen = buf.readUInt16BE(2);
          offset = 4;
        }
        const maskLen = masked ? 4 : 0;
        if (buf.length < offset + maskLen + payloadLen) return;
        const payload = Buffer.alloc(payloadLen);
        if (masked) {
          const mask = buf.subarray(offset, offset + 4);
          offset += 4;
          for (let i = 0; i < payloadLen; i += 1) {
            payload[i] = buf[offset + i]! ^ mask[i & 3]!;
          }
        } else {
          buf.copy(payload, 0, offset, offset + payloadLen);
        }
        buf = buf.subarray(offset + payloadLen);
        if (opcode === 8) {
          socket.end();
          return;
        }
        if (opcode !== 1) continue;
        const msg = JSON.parse(payload.toString('utf8')) as { id: number; method: string };
        seenMethods.push(msg.method);
        const reply = JSON.stringify({
          id: msg.id,
          result: { result: { type: 'boolean', value: true } },
        });
        socket.write(encodeWsTextFrame(reply));
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  try {
    const purged = await purgeSingleWebviewTarget(
      port,
      {
        id: 'webview-active-1',
        type: 'webview',
        url: 'https://example.com/app',
        webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/webview-active-1`,
      },
      { skipIfVisibleAndFocused: true }
    );
    assert.equal(purged, false, 'active visible+focused webview must not be purged');
    assert.equal(closeRequested, false, 'must not call /json/close when visibility guard aborts');
    assert.deepEqual(seenMethods, ['Runtime.evaluate'], 'must abort immediately after visibility probe');
  } finally {
    for (const s of sockets) s.destroy();
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('usage store concurrent ensureRefreshed shares single DatabaseSync handle and CSS/bridge hardening guards hold', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-usage-race-'));
  const convDir = path.join(tmpDir, 'conversations');
  const dbPath = path.join(tmpDir, 'usage-cache.db');
  fs.mkdirSync(convDir, { recursive: true });
  try {
    const engine = createUsageDbEngine();
    const [r1, r2, r3] = await Promise.all([
      engine.ensureRefreshed(convDir, dbPath, false),
      engine.ensureRefreshed(convDir, dbPath, false),
      engine.ensureRefreshed(convDir, dbPath, false),
    ]);
    assert.ok(r1.ok && r2.ok && r3.ok && r1.db && r2.db && r3.db);
    assert.equal(r1.db, r2.db, 'concurrent open/refresh must share one DatabaseSync handle');
    assert.equal(r2.db, r3.db);
    engine.clear();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // Verify zero-visual-change CSS guards: backdrop-filter gated to open overlays, reduced-motion specificity matched
  const wpCss = fs.readFileSync(path.resolve('src/styles/components/wallpaper.css'), 'utf8');
  assert.match(wpCss, /\.agt-toolbar-card\[data-open='true'\]/);
  assert.match(wpCss, /\.agt-menu\[data-open='true'\]/);
  const progCss = fs.readFileSync(path.resolve('src/styles/components/progress.css'), 'utf8');
  assert.match(progCss, /\.agt-op-icon\[data-phase='running'\]\s+\.agt-op-spin\s*,/);
  // Spinner rotation must run on the outer <svg> box: animating an inner SVG <path> transform forces layout + repaint every frame
  assert.match(progCss, /\.agt-op-step\[data-state='running'\]\s+\.agt-op-spin\s*\{\s*animation: agt-op-spin/);
  assert.doesNotMatch(progCss, /agt-op-spin-arc|transform-box:\s*view-box/);
  const progSrc = fs.readFileSync(path.resolve('src/runtime/features/overview/progress.ts'), 'utf8');
  assert.match(progSrc, /'agt-op-svg agt-op-spin'/);
  assert.match(progSrc, /'agt-op-step-svg agt-op-spin'/);
  assert.doesNotMatch(progSrc, /<path class="agt-op-spin/);
  const bridgeSrc = fs.readFileSync(path.resolve('src/node/core/bridge.ts'), 'utf8');
  assert.ok(
    bridgeSrc.indexOf("send('Page.getFrameTree')") < bridgeSrc.indexOf('ensureTargetRpcBinding'),
    'Page.getFrameTree must run before ensureTargetRpcBinding so mainDefaultContextId is established fail-closed'
  );
});
