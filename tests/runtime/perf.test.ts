import assert from 'node:assert/strict';
import test from 'node:test';
import { createAppPerfCollector } from '../../src/node/features/perf.ts';
import {
  isClosableWebviewTarget,
  isLocalPreviewTarget,
  normalizeWebviewDedupKey,
  selectWebviewsToPurge,
  summarizeClosableWebviews,
  sweepLiveTargetMemory,
} from '../../src/node/features/cdp-purge.ts';
import { computeCoreReloadSignature, createDaemonRpcHandlers } from '../../src/node/core/runner.ts';
import { resolvePaths } from '../../src/node/core/paths.ts';
import { mountPerfAccelerators } from '../../src/runtime/features/perf/index.ts';
import {
  getBodyChildListSubscriberCount,
  subscribeBodyChildList,
} from '../../src/runtime/host/dom-bus.ts';
import { emitLocalPerfReliefOptions } from '../../src/runtime/host/rpc.ts';
import { DEFAULT_CONFIG, normalizeConfig } from '../../src/shared/core/config.ts';
import { APP_META } from '../../src/shared/core/meta.ts';
import {
  buildRuntimeSourceUrl,
  buildSanitizedPerfReport,
  classifyAntigravityProcessRole,
  classifyLoafEvent,
  classifyScriptSource,
  computeMetricsDelta,
  evaluateFdHealth,
  evaluatePerfHealth,
  extractAntigravityProcessPids,
  filterPerfEvents,
  formatPerfBytes,
  formatPerfMs,
  getPerfStrings,
  mapRoleToProcessLayer,
  parseLsofFdOutput,
  parsePosixProcessList,
  PERF_AUTO_GC_COOLDOWN_MS,
  PERF_AUTO_GC_HEAP_THRESHOLD_BYTES,
  PERF_AUTO_GC_IDLE_MS,
  PERF_PLUGIN_HIGH_RSS_BYTES,
  PERF_RUNTIME_SOURCE_PATH,
  shouldTriggerIdleAutoGc,
  type PerfJankEvent,
} from '../../src/shared/features/perf.ts';
import { isRpcMethod } from '../../src/shared/core/rpc.ts';
import { getSettingsStrings } from '../../src/shared/features/settings.ts';

test('buildRuntimeSourceUrl and classifyScriptSource distinguish extension, host, and unknown origins', () => {
  assert.equal(
    buildRuntimeSourceUrl('https://127.0.0.1:49208/c/1234'),
    `https://127.0.0.1:49208${PERF_RUNTIME_SOURCE_PATH}`
  );
  assert.equal(buildRuntimeSourceUrl('vscode-file://vscode-app/index.html'), null);
  assert.equal(buildRuntimeSourceUrl(''), null);

  assert.deepEqual(classifyScriptSource(`https://127.0.0.1:49208${PERF_RUNTIME_SOURCE_PATH}`), {
    source: 'extension',
    sourceLabel: APP_META.appId,
  });
  assert.deepEqual(classifyScriptSource('https://127.0.0.1:49208/main.js'), {
    source: 'host',
    sourceLabel: 'main.js',
  });
  assert.deepEqual(classifyScriptSource(''), {
    source: 'unknown',
    sourceLabel: '',
  });
});

test('classifyLoafEvent prioritizes extension dominance, layout reflow dominance, and host fallback', () => {
  assert.equal(
    classifyLoafEvent({
      durationMs: 140,
      renderMs: 10,
      styleLayoutMs: 4,
      forcedLayoutMs: 0,
      scripts: [
        {
          invokerType: 'user-callback',
          invoker: 'FrameRequestCallback',
          source: 'extension',
          sourceLabel: 'antigravity-theme',
          fnName: '',
          durationMs: 65,
          forcedLayoutMs: 0,
          pauseMs: 0,
        },
        {
          invokerType: 'event-listener',
          invoker: 'DOMWebSocket.onmessage',
          source: 'host',
          sourceLabel: 'main.js',
          fnName: '',
          durationMs: 40,
          forcedLayoutMs: 0,
          pauseMs: 0,
        },
      ],
    }),
    'extension'
  );

  assert.equal(
    classifyLoafEvent({
      durationMs: 180,
      renderMs: 12,
      styleLayoutMs: 4,
      forcedLayoutMs: 35,
      scripts: [
        {
          invokerType: 'event-listener',
          invoker: 'DOMWebSocket.onmessage',
          source: 'host',
          sourceLabel: 'main.js',
          fnName: '',
          durationMs: 155,
          forcedLayoutMs: 35,
          pauseMs: 0,
        },
      ],
    }),
    'host'
  );

  assert.equal(
    classifyLoafEvent({
      durationMs: 120,
      renderMs: 80,
      styleLayoutMs: 70,
      forcedLayoutMs: 0,
      scripts: [],
    }),
    'layout'
  );
});

test('parsePosixProcessList attributes 4 layers including helper daemon and integrates FD counts', () => {
  const samplePs = [
    '  PID  PPID  %CPU    RSS ARGS',
    '48998     1  16.1 174080 /Applications/Antigravity.app/Contents/MacOS/Antigravity --remote-debugging-port=0',
    '49003 48998  22.3 106496 /Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper (GPU).app/Contents/MacOS/Antigravity Helper (GPU) --type=gpu-process',
    '49052 48998  83.7 925696 /Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper (Renderer).app/Contents/MacOS/Antigravity Helper (Renderer) --type=renderer',
    '49050 48998   0.5  30720 /Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper (Renderer).app/Contents/MacOS/Antigravity Helper (Renderer) --type=renderer',
    '49047 48998   3.1 568320 /Applications/Antigravity.app/Contents/Resources/app/extensions/antigravity/bin/language_server_macos_arm',
    '49194 49047   0.2  33792 /Applications/Antigravity.app/Contents/Resources/sidecar/node',
    '49005 48998   0.0  39936 /Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper.app --type=utility',
    '45660 45659   4.5  24576 node /Users/test/.antigravity-helper/runtime/daemon.mjs',
    '45661 45659   0.1  12000 node /Users/test/.antigravity-helper/runtime/cli.mjs doctor',
    '99999     1   1.0  50000 /usr/local/bin/some_other_language_server --stdio',
  ].join('\n');

  assert.equal(classifyAntigravityProcessRole('node /Users/test/antigravity-theme/dist/daemon.mjs'), 'plugin');
  assert.equal(classifyAntigravityProcessRole('node /Users/test/.antigravity-helper/runtime/daemon.mjs'), 'plugin');
  assert.equal(classifyAntigravityProcessRole('node /Users/test/.antigravity-helper/runtime/cli.mjs doctor'), null);
  assert.equal(mapRoleToProcessLayer('language_server'), 'engine');
  assert.equal(mapRoleToProcessLayer('sidecar'), 'engine');
  assert.equal(mapRoleToProcessLayer('renderer'), 'renderer');
  assert.equal(mapRoleToProcessLayer('gpu'), 'main');
  assert.equal(mapRoleToProcessLayer('plugin'), 'plugin');

  const pids = extractAntigravityProcessPids(samplePs);
  assert.equal(pids.length, 8);
  assert.equal(pids.includes(45660), true);
  assert.equal(pids.includes(45661), false);

  const lsofSample = [
    'p49047',
    'fcwd',
    'tDIR',
    'f0',
    'tREG',
    'f1',
    'tDIR',
    'f2',
    'tIPv4',
    'p49052',
    'ftxt',
    'tREG',
    'f10',
    'tPIPE',
    'f11',
    'tCHR',
    'p45660',
    'f3',
    'tREG',
  ].join('\n');

  const fdByPid = parseLsofFdOutput(lsofSample);
  assert.deepEqual(fdByPid.get(49047), { total: 3, files: 2, sockets: 1, other: 0 });
  assert.deepEqual(fdByPid.get(49052), { total: 2, files: 0, sockets: 1, other: 1 });
  assert.deepEqual(fdByPid.get(45660), { total: 1, files: 1, sockets: 0, other: 0 });

  const tree = parsePosixProcessList(samplePs, { fdByPid, fdLimit: 10_240 });
  assert.equal(tree.supported, true);
  assert.equal(tree.processCount, 8);
  assert.equal(tree.roles[0]?.role, 'renderer');
  assert.equal(tree.roles[0]?.count, 2);
  assert.equal(tree.roles[0]?.rssBytes, (925696 + 30720) * 1024);
  assert.equal(tree.roles.some((r) => r.role === 'plugin'), true);

  assert.deepEqual(
    tree.layers.map((l) => l.layer),
    ['engine', 'renderer', 'main', 'plugin']
  );
  const engineLayer = tree.layers.find((l) => l.layer === 'engine')!;
  const rendererLayer = tree.layers.find((l) => l.layer === 'renderer')!;
  const mainLayer = tree.layers.find((l) => l.layer === 'main')!;
  const pluginLayer = tree.layers.find((l) => l.layer === 'plugin')!;
  assert.equal(engineLayer.count, 2);
  assert.equal(engineLayer.rssBytes, (568320 + 33792) * 1024);
  assert.equal(engineLayer.fdCount, 3);
  assert.equal(rendererLayer.count, 2);
  assert.equal(rendererLayer.fdCount, 2);
  assert.equal(mainLayer.count, 3);
  assert.equal(pluginLayer.count, 1);
  assert.equal(pluginLayer.rssBytes, 24576 * 1024);
  assert.equal(pluginLayer.fdCount, 1);
  // Process labels must be sanitized (no user home path leaked)
  assert.equal(pluginLayer.items[0]?.label.includes('/Users/'), false);

  assert.ok(tree.fd);
  assert.equal(tree.fd.total, 6);
  assert.equal(tree.fd.files, 3);
  assert.equal(tree.fd.sockets, 2);
  assert.equal(tree.fd.other, 1);
  assert.equal(tree.fd.maxProcFd, 3);
  assert.equal(tree.fd.maxProcRole, 'language_server');
  assert.equal(tree.fd.limit, 10_240);
  assert.equal(evaluateFdHealth(tree.fd), 'ok');
  assert.equal(
    evaluateFdHealth({
      ...tree.fd,
      total: 4_500,
      maxProcFd: 2_600,
    }),
    'warn'
  );
  assert.equal(
    evaluateFdHealth({
      ...tree.fd,
      total: 8_200,
      maxProcFd: 5_200,
    }),
    'err'
  );
});

test('computeMetricsDelta computes busy rate and style/layout increments safely', () => {
  const delta = computeMetricsDelta(
    {
      sampledAtMs: 10_000,
      metrics: {
        TaskDuration: 1.0,
        ScriptDuration: 0.2,
        LayoutDuration: 0.01,
        RecalcStyleDuration: 0.02,
        LayoutCount: 5,
        RecalcStyleCount: 20,
      },
    },
    {
      sampledAtMs: 12_000,
      metrics: {
        TaskDuration: 1.5,
        ScriptDuration: 0.35,
        LayoutDuration: 0.03,
        RecalcStyleDuration: 0.06,
        LayoutCount: 9,
        RecalcStyleCount: 86,
      },
    }
  );

  assert.ok(delta);
  assert.equal(delta.windowSec, 2);
  assert.equal(delta.mainThreadBusyPct, 25);
  assert.equal(delta.scriptMs, 150);
  assert.equal(delta.layoutMs, 20);
  assert.equal(delta.recalcStyleMs, 40);
  assert.equal(delta.layoutCount, 4);
  assert.equal(delta.recalcStyleCount, 66);

  // Rejects degenerate windows
  assert.equal(computeMetricsDelta({ sampledAtMs: 10_000, metrics: {} }, { sampledAtMs: 10_050, metrics: {} }), null);
});

test('filterPerfEvents, evaluatePerfHealth, and buildSanitizedPerfReport summarize and sanitize cleanly', () => {
  const now = 1_796_201_500_000;
  const events: PerfJankEvent[] = [
    {
      id: 1,
      timestampMs: now - 5_000,
      kind: 'loaf',
      durationMs: 280,
      blockingMs: 230,
      renderMs: 14,
      styleLayoutMs: 6,
      forcedLayoutMs: 42,
      inputDelayMs: 0,
      hadUiEvent: true,
      attribution: 'host',
      triggerLabel: 'DOMWebSocket.onmessage',
      severe: true,
      scripts: [],
    },
    {
      id: 2,
      timestampMs: now - 10_000,
      kind: 'loaf',
      durationMs: 110,
      blockingMs: 60,
      renderMs: 8,
      styleLayoutMs: 2,
      forcedLayoutMs: 0,
      inputDelayMs: 0,
      hadUiEvent: false,
      attribution: 'extension',
      triggerLabel: 'FrameRequestCallback (antigravity-theme)',
      severe: false,
      scripts: [],
    },
  ];

  assert.equal(filterPerfEvents(events, 'all').length, 2);
  assert.equal(filterPerfEvents(events, 'severe').length, 1);
  assert.equal(filterPerfEvents(events, 'host').length, 1);
  assert.equal(filterPerfEvents(events, 'extension').length, 1);
  assert.equal(filterPerfEvents(events, 'reflow').length, 1);

  const health = evaluatePerfHealth({
    events,
    nowMs: now,
    domNodes: 25_000,
    visibleDomNodes: 2_000,
    listeners: 9_000,
    totalRssBytes: 2 * 1024 * 1024 * 1024,
    jsHeapUsedBytes: 200 * 1024 * 1024,
    pluginRssBytes: PERF_PLUGIN_HIGH_RSS_BYTES + 10 * 1024 * 1024,
    fd: {
      supported: true,
      total: 4_400,
      limit: 10_240,
      maxProcFd: 2_800,
      maxProcRole: 'language_server',
      byLayer: { engine: 2_800, renderer: 1_200, main: 360, plugin: 40 },
      files: 3_100,
      sockets: 1_100,
      other: 200,
    },
    busyPct: 20,
    strings: getPerfStrings('zh'),
  });
  assert.equal(health.tone, 'warn');
  assert.ok(health.hints.length >= 4);
  assert.ok(health.hints.some((h) => h.includes(formatPerfBytes(PERF_PLUGIN_HIGH_RSS_BYTES))));
  assert.ok(health.hints.some((h) => h.includes('文件打开数')));

  const report = JSON.parse(
    buildSanitizedPerfReport({
      capturedAtIso: '2026-12-03T10:30:00.000Z',
      uptimeSec: 120,
      visibleDomNodes: 1800,
      backend: null,
      events,
    })
  ) as { schema: string; summary: { total: number; severe: number; host: number; extension: number } };
  assert.equal(report.schema, `${APP_META.appId}.perf-report.v1`);
  assert.equal(report.summary.total, 2);
  assert.equal(report.summary.severe, 1);
  assert.equal(report.summary.host, 1);
  assert.equal(report.summary.extension, 1);

  assert.equal(formatPerfBytes(1536 * 1024 * 1024), '1.50 GB');
  assert.equal(formatPerfMs(1250), '1.25 s');
  assert.equal(formatPerfMs(85), '85 ms');
});

test('createAppPerfCollector, RPC handlers, default config, and settings copy integrate cleanly', async () => {
  assert.equal(DEFAULT_CONFIG.perf.enabled, true);
  assert.equal(DEFAULT_CONFIG.perf.idleAutoGc, false);
  assert.equal(isRpcMethod('perf.snapshot'), true);
  assert.equal(isRpcMethod('perf.stop'), true);
  assert.equal(isRpcMethod('perf.gc'), true);
  assert.ok(getSettingsStrings('en').perfEnabledLabel.length > 0);
  assert.ok(getSettingsStrings('zh').perfEnabledLabel.length > 0);
  assert.ok(getSettingsStrings('en').perfIdleAutoGcLabel.length > 0);
  assert.ok(getSettingsStrings('zh').perfIdleAutoGcLabel.length > 0);

  let clock = 100_000;
  let cdpCalls = 0;
  let disableCalls = 0;
  let procCalls = 0;
  let gcCalls = 0;

  const collector = createAppPerfCollector({
    now: () => clock,
    sampleTargetCdp: async (targetId) => {
      cdpCalls += 1;
      return {
        targetId: targetId || 't1',
        domCounters: { documents: 20, nodes: 15_000, jsEventListeners: 4_000 },
        heapUsage: { usedBytes: 180e6, totalBytes: 240e6, embedderBytes: 50e6, backingBytes: 10e6 },
        metrics: {
          TaskDuration: cdpCalls * 0.4,
          ScriptDuration: cdpCalls * 0.1,
          LayoutDuration: cdpCalls * 0.02,
          RecalcStyleDuration: cdpCalls * 0.03,
          LayoutCount: cdpCalls * 3,
          RecalcStyleCount: cdpCalls * 15,
        },
      };
    },
    disableTargetCdp: async () => {
      disableCalls += 1;
    },
    runTargetGc: async () => {
      gcCalls += 1;
      return {
        ok: true,
        beforeUsedBytes: 220 * 1024 * 1024,
        afterUsedBytes: 175 * 1024 * 1024,
        freedBytes: 45 * 1024 * 1024,
      };
    },
    sampleProcesses: async () => {
      procCalls += 1;
      return {
        supported: true,
        totalRssBytes: 1_500 * 1024 * 1024,
        totalCpuPct: 42.5,
        processCount: 5,
        roles: [{ role: 'renderer', count: 2, rssBytes: 900 * 1024 * 1024, cpuPct: 35 }],
        layers: [
          { layer: 'engine', count: 1, rssBytes: 400 * 1024 * 1024, cpuPct: 5, fdCount: 120, items: [] },
          { layer: 'renderer', count: 2, rssBytes: 900 * 1024 * 1024, cpuPct: 35, fdCount: 80, items: [] },
          { layer: 'main', count: 1, rssBytes: 180 * 1024 * 1024, cpuPct: 2.4, fdCount: 40, items: [] },
          { layer: 'plugin', count: 1, rssBytes: 20 * 1024 * 1024, cpuPct: 0.1, fdCount: 12, items: [] },
        ],
        fd: {
          supported: true,
          total: 252,
          limit: 10_240,
          maxProcFd: 120,
          maxProcRole: 'language_server',
          byLayer: { engine: 120, renderer: 80, main: 40, plugin: 12 },
          files: 160,
          sockets: 72,
          other: 20,
        },
      };
    },
  });

  const handlers = createDaemonRpcHandlers({
    distDir: process.cwd(),
    getConfig: () => DEFAULT_CONFIG,
    getPaths: () => resolvePaths(DEFAULT_CONFIG),
    onConfigUpdated: () => {},
    perfCollector: collector,
  });

  const snap1 = await handlers['perf.snapshot'](undefined, { targetId: 'win-1' });
  assert.equal(snap1.ok, true);
  assert.equal(snap1.metricsDelta, null);
  assert.equal(snap1.domCounters?.nodes, 15_000);
  assert.equal(procCalls, 1);

  clock += 2_000;
  const snap2 = await handlers['perf.snapshot'](undefined, { targetId: 'win-1' });
  assert.equal(snap2.ok, true);
  assert.equal(snap2.metricsDelta?.mainThreadBusyPct, 20);
  assert.equal(snap2.metricsDelta?.recalcStyleCount, 15);
  assert.equal(procCalls, 2);

  const gcRes = await handlers['perf.gc'](undefined, { targetId: 'win-1' });
  assert.equal(gcRes.ok, true);
  assert.equal(gcRes.freedBytes, 45 * 1024 * 1024);
  assert.equal(gcCalls, 1);

  const stopRes = await handlers['perf.stop'](undefined, { targetId: 'win-1' });
  assert.equal(stopRes.ok, true);
  assert.equal(disableCalls, 1);

  collector.dispose();
});

test('host perf accelerators default off, hot-sync without full reload, and enforce idle auto-GC guards', () => {
  assert.equal(DEFAULT_CONFIG.perf.idleAutoGc, false);

  const normalized = normalizeConfig({
    perf: {
      enabled: true,
      idleAutoGc: true,
    },
  });
  assert.deepEqual(normalized.perf, {
    enabled: true,
    idleAutoGc: true,
  });

  for (const locale of ['en', 'zh'] as const) {
    const s = getSettingsStrings(locale);
    assert.ok(s.sections.perf.title.length > 0);
    assert.ok(s.perfIdleAutoGcLabel.length > 0);
  }

  // Hot-switchable perf flags must NOT change core reload signature, while perf.enabled must.
  const baseSig = computeCoreReloadSignature({
    config: DEFAULT_CONFIG,
    i18nOverrides: {},
    runtimeJs: 'r()',
    cssText: 'body{}',
  });
  const hotSig = computeCoreReloadSignature({
    config: normalized,
    i18nOverrides: {},
    runtimeJs: 'r()',
    cssText: 'body{}',
  });
  assert.equal(hotSig, baseSig);

  const disabledEntrySig = computeCoreReloadSignature({
    config: { ...DEFAULT_CONFIG, perf: { ...DEFAULT_CONFIG.perf, enabled: false } },
    i18nOverrides: {},
    runtimeJs: 'r()',
    cssText: 'body{}',
  });
  assert.notEqual(disabledEntrySig, baseSig);

  // Idle auto-GC decision enforces all 5 guards.
  const now = 2_000_000;
  const baseGc = {
    enabled: true,
    rpcAvailable: true,
    nowMs: now,
    lastUserActivityMs: now - PERF_AUTO_GC_IDLE_MS - 1_000,
    lastAutoGcMs: now - PERF_AUTO_GC_COOLDOWN_MS - 1_000,
    usedJsHeapBytes: PERF_AUTO_GC_HEAP_THRESHOLD_BYTES + 10_000_000,
    activeHostSessions: 0,
  };
  assert.equal(shouldTriggerIdleAutoGc(baseGc), true);
  assert.equal(shouldTriggerIdleAutoGc({ ...baseGc, enabled: false }), false);
  assert.equal(shouldTriggerIdleAutoGc({ ...baseGc, rpcAvailable: false }), false);
  assert.equal(shouldTriggerIdleAutoGc({ ...baseGc, activeHostSessions: 1 }), false);
  assert.equal(
    shouldTriggerIdleAutoGc({ ...baseGc, usedJsHeapBytes: PERF_AUTO_GC_HEAP_THRESHOLD_BYTES - 1 }),
    false
  );
  assert.equal(
    shouldTriggerIdleAutoGc({ ...baseGc, lastUserActivityMs: now - 30_000 }),
    false
  );
  assert.equal(
    shouldTriggerIdleAutoGc({ ...baseGc, lastAutoGcMs: now - 5 * 60_000 }),
    false
  );

  // mountPerfAccelerators clears legacy root attrs and hot-updates idleAutoGc cleanly.
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const attrs = new Map<string, string>([
    ['data-agt-perf-relief', 'true'],
    ['data-agt-perf-offscreen', 'true'],
  ]);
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
    const dispose = mountPerfAccelerators({
      idleAutoGc: false,
    });
    assert.equal(mockRoot.getAttribute('data-agt-perf-relief'), null);
    assert.equal(mockRoot.getAttribute('data-agt-perf-offscreen'), null);

    emitLocalPerfReliefOptions({
      idleAutoGc: true,
    });
    assert.equal(mockRoot.getAttribute('data-agt-perf-relief'), null);

    dispose();
  } finally {
    (globalThis as Record<string, unknown>).document = prevDoc;
  }
});

test('subscribeBodyChildList shares one MutationObserver and filters streaming chat mutations once', () => {
  const g = globalThis as Record<string, unknown>;
  const prevDoc = g.document;
  const prevMO = g.MutationObserver;

  let createdObservers = 0;
  let disconnectedObservers = 0;
  let latestCallback: (mutations: MutationRecord[]) => void = () => {};

  class MockMutationObserver {
    constructor(cb: (mutations: MutationRecord[]) => void) {
      createdObservers += 1;
      latestCallback = cb;
    }
    observe() {}
    disconnect() {
      disconnectedObservers += 1;
    }
  }

  g.MutationObserver = MockMutationObserver;
  g.document = { body: { nodeType: 1 } };

  try {
    const seenA: number[] = [];
    const seenB: number[] = [];
    const unsubA = subscribeBodyChildList((m) => seenA.push(m.length));
    const unsubB = subscribeBodyChildList((m) => seenB.push(m.length));

    assert.equal(createdObservers, 1);
    assert.equal(getBodyChildListSubscriberCount(), 2);

    // Streaming target inside [data-testid="agent-response"] must be skipped before fan-out.
    const streamingContainer = { nodeType: 1, isConnected: true, parentElement: null, closest: () => null };
    const streamingTarget = {
      nodeType: 1,
      isConnected: true,
      parentElement: streamingContainer,
      closest: (sel: string) => (sel.includes('agent-response') ? streamingContainer : null),
    };
    const shellTarget = {
      nodeType: 1,
      isConnected: true,
      parentElement: null,
      closest: () => null,
    };

    latestCallback([{ target: streamingTarget } as unknown as MutationRecord]);
    assert.deepEqual(seenA, []);
    assert.deepEqual(seenB, []);

    latestCallback([
      { target: streamingTarget } as unknown as MutationRecord,
      { target: shellTarget } as unknown as MutationRecord,
    ]);
    assert.deepEqual(seenA, [1]);
    assert.deepEqual(seenB, [1]);

    unsubA();
    assert.equal(disconnectedObservers, 0);
    unsubB();
    assert.equal(disconnectedObservers, 1);
    assert.equal(getBodyChildListSubscriberCount(), 0);
  } finally {
    g.document = prevDoc;
    g.MutationObserver = prevMO;
  }
});

test('cdp-purge classifies embedded webviews safely, deduplicates duplicates, and runs pressure sweep + double GC', async () => {
  const targets = [
    {
      id: 'hub-1',
      type: 'page',
      title: 'Workspace - Antigravity',
      url: 'https://127.0.0.1:61234/c/abc',
      webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/hub-1',
    },
    {
      id: 'devtools-1',
      type: 'page',
      title: 'DevTools',
      url: 'devtools://devtools/bundled/inspector.html',
    },
    {
      id: 'ext-1',
      type: 'webview',
      title: 'Docs',
      url: 'https://example.com/docs/',
    },
    {
      id: 'ext-2',
      type: 'webview',
      title: 'Docs duplicate',
      url: 'https://example.com/docs',
    },
    {
      id: 'local-1',
      type: 'webview',
      title: 'Vite App',
      url: 'http://localhost:5173/dashboard/',
    },
    {
      id: 'local-2',
      type: 'webview',
      title: 'Vite App Latest',
      url: 'http://localhost:5173/dashboard',
    },
  ];

  assert.equal(isClosableWebviewTarget(targets[0]), false);
  assert.equal(isClosableWebviewTarget(targets[1]), false);
  assert.equal(isClosableWebviewTarget(targets[2]), true);
  assert.equal(isLocalPreviewTarget(targets[4]), true);
  assert.equal(
    normalizeWebviewDedupKey('https://example.com/docs/?q=1#top'),
    'https://example.com/docs?q=1#top'
  );
  assert.notEqual(
    normalizeWebviewDedupKey('https://example.com/app?tab=1'),
    normalizeWebviewDedupKey('https://example.com/app?tab=2')
  );

  const summary = summarizeClosableWebviews(targets);
  assert.equal(summary.count, 4);
  assert.equal(summary.duplicateCount, 2);
  assert.equal(summary.externalCount, 2);
  assert.equal(summary.localCount, 2);

  // Idle mode ONLY purges older duplicate copies (Chromium /json/list places newest target first)
  const idlePlan = selectWebviewsToPurge(targets, { mode: 'idle' });
  assert.deepEqual(
    idlePlan.toPurge.map((t) => t.id),
    ['ext-2', 'local-2']
  );

  // Protected target IDs are never selected for purge
  const protectedPlan = selectWebviewsToPurge(targets, {
    mode: 'idle',
    protectedTargetIds: new Set(['ext-2']),
  });
  assert.deepEqual(
    protectedPlan.toPurge.map((t) => t.id),
    ['local-2']
  );

  // Manual mode without includeLocalPreviews purges duplicates + external webviews, keeping newest local preview (local-1)
  const manualPlan = selectWebviewsToPurge(targets, { mode: 'manual', includeLocalPreviews: false });
  assert.deepEqual(
    manualPlan.toPurge.map((t) => t.id),
    ['ext-2', 'local-2', 'ext-1']
  );

  // Manual mode with includeLocalPreviews purges all closable webviews
  const reloadPlan = selectWebviewsToPurge(targets, { mode: 'manual', includeLocalPreviews: true });
  assert.equal(reloadPlan.toPurge.length, 4);

  // Non-destructive pressure sweep invokes critical -> GC -> purge -> GC (without trailing moderate) and computes delta
  const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  let heapReads = 0;
  let domReads = 0;
  const sweep = await sweepLiveTargetMemory(async (method, params) => {
    calls.push({ method, params });
    if (method === 'Runtime.getHeapUsage') {
      heapReads += 1;
      return { result: { usedSize: heapReads === 1 ? 180_000_000 : 120_000_000 } };
    }
    if (method === 'Memory.getDOMCounters') {
      domReads += 1;
      return { result: { nodes: domReads === 1 ? 15_000 : 9_200 } };
    }
    return {};
  });
  assert.equal(sweep.ok, true);
  assert.equal(sweep.beforeUsedBytes, 180_000_000);
  assert.equal(sweep.afterUsedBytes, 120_000_000);
  assert.equal(sweep.beforeNodes, 15_000);
  assert.equal(sweep.afterNodes, 9_200);
  assert.equal(calls.filter((c) => c.method === 'HeapProfiler.collectGarbage').length, 2);
  assert.equal(calls.some((c) => c.method === 'Memory.forciblyPurgeMemory'), true);
  assert.equal(
    calls.some(
      (c) => c.method === 'Memory.simulatePressureNotification' && c.params?.level === 'critical'
    ),
    true
  );
  assert.equal(
    calls.some(
      (c) => c.method === 'Memory.simulatePressureNotification' && c.params?.level === 'moderate'
    ),
    false
  );

  // Verify perf.reloadUi RPC handler delegates cleanly and enforces mutual exclusion with gc()
  let reloadCalls = 0;
  let releaseReload!: () => void;
  const reloadGate = new Promise<void>((resolve) => {
    releaseReload = resolve;
  });
  const collector = createAppPerfCollector({
    sampleTargetCdp: async () => null,
    disableTargetCdp: async () => {},
    runTargetGc: async () => ({
      ok: true,
      beforeUsedBytes: 100,
      afterUsedBytes: 80,
      freedBytes: 20,
    }),
    reloadTargetUi: async () => {
      reloadCalls += 1;
      await reloadGate;
      return { ok: true, purgedWebviews: 2, reloadedTargets: 1 };
    },
  });
  const handlers = createDaemonRpcHandlers({
    distDir: '.',
    getConfig: () => DEFAULT_CONFIG,
    getPaths: () => resolvePaths(DEFAULT_CONFIG),
    onConfigUpdated: () => {},
    perfCollector: collector,
  });
  const firstReload = handlers['perf.reloadUi']({ includeLocalPreviews: true }, { targetId: 'hub-1' });
  const concurrentGc = await collector.gc('hub-1', { mode: 'manual' });
  assert.equal(concurrentGc.ok, false);
  assert.match(concurrentGc.error ?? '', /already in progress/i);
  const concurrentReload = await collector.reloadUi('hub-1', { includeLocalPreviews: true });
  assert.equal(concurrentReload.ok, false);
  assert.match(concurrentReload.error ?? '', /already in progress/i);
  releaseReload();
  const reloadRes = await firstReload;
  assert.deepEqual(reloadRes, { ok: true, purgedWebviews: 2, reloadedTargets: 1 });
  assert.equal(reloadCalls, 1);
  collector.dispose();
});
