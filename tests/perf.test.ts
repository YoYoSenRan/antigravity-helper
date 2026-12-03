import assert from 'node:assert/strict';
import test from 'node:test';
import { createAppPerfCollector } from '../src/node/perf.ts';
import { computeCoreReloadSignature, createDaemonRpcHandlers } from '../src/node/runner.ts';
import { resolvePaths } from '../src/node/paths.ts';
import {
  mountPerfAccelerators,
  mountPerfRelief,
  PERF_OFFSCREEN_ATTR,
  PERF_RELIEF_ATTR,
} from '../src/runtime/features/perf.ts';
import {
  getBodyChildListSubscriberCount,
  subscribeBodyChildList,
} from '../src/runtime/host/dom-bus.ts';
import { emitLocalPerfReliefOptions } from '../src/runtime/host/rpc.ts';
import { DEFAULT_CONFIG, normalizeConfig } from '../src/shared/config.ts';
import { APP_META } from '../src/shared/meta.ts';
import {
  buildRuntimeSourceUrl,
  buildSanitizedPerfReport,
  classifyAntigravityProcessRole,
  classifyLoafEvent,
  classifyScriptSource,
  computeMetricsDelta,
  evaluatePerfHealth,
  filterPerfEvents,
  formatPerfBytes,
  formatPerfMs,
  getPerfStrings,
  parsePosixProcessList,
  PERF_AUTO_GC_COOLDOWN_MS,
  PERF_AUTO_GC_HEAP_THRESHOLD_BYTES,
  PERF_AUTO_GC_IDLE_MS,
  PERF_RUNTIME_SOURCE_PATH,
  shouldTriggerIdleAutoGc,
  type PerfJankEvent,
} from '../src/shared/perf.ts';
import { isRpcMethod } from '../src/shared/rpc.ts';
import { getSettingsStrings } from '../src/shared/settings.ts';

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

test('parsePosixProcessList aggregates Antigravity roles and excludes theme daemon or unrelated procs', () => {
  const samplePs = [
    '  PID  PPID  %CPU    RSS ARGS',
    '48998     1  16.1 174080 /Applications/Antigravity.app/Contents/MacOS/Antigravity --remote-debugging-port=0',
    '49003 48998  22.3 106496 /Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper (GPU).app/Contents/MacOS/Antigravity Helper (GPU) --type=gpu-process',
    '49052 48998  83.7 925696 /Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper (Renderer).app/Contents/MacOS/Antigravity Helper (Renderer) --type=renderer',
    '49050 48998   0.5  30720 /Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper (Renderer).app/Contents/MacOS/Antigravity Helper (Renderer) --type=renderer',
    '49047 48998   3.1 568320 /Applications/Antigravity.app/Contents/Resources/app/extensions/antigravity/bin/language_server_macos_arm',
    '49194 49047   0.2  33792 /Applications/Antigravity.app/Contents/Resources/sidecar/node',
    '49005 48998   0.0  39936 /Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper.app --type=utility',
    '45660 45659   4.5  82944 node /Users/test/.antigravity-theme/runtime/daemon.mjs',
    '99999     1   1.0  50000 /usr/local/bin/some_other_language_server --stdio',
  ].join('\n');

  assert.equal(classifyAntigravityProcessRole('node /Users/test/antigravity-theme/dist/daemon.mjs'), null);
  assert.equal(classifyAntigravityProcessRole('node /Users/test/.antigravity-helper/runtime/daemon.mjs'), null);
  const tree = parsePosixProcessList(samplePs);
  assert.equal(tree.supported, true);
  assert.equal(tree.processCount, 7);
  assert.equal(tree.roles[0]?.role, 'renderer');
  assert.equal(tree.roles[0]?.count, 2);
  assert.equal(tree.roles[0]?.rssBytes, (925696 + 30720) * 1024);
  assert.equal(tree.roles[1]?.role, 'language_server');
  assert.equal(tree.roles.some((r) => r.role === 'gpu'), true);
  assert.equal(tree.roles.some((r) => r.role === 'sidecar'), true);
  assert.equal(tree.roles.some((r) => r.role === 'main'), true);
  assert.equal(tree.roles.some((r) => r.role === 'utility'), true);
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
    busyPct: 20,
    strings: getPerfStrings('zh'),
  });
  assert.equal(health.tone, 'warn');
  assert.ok(health.hints.length >= 2);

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
  assert.equal(DEFAULT_CONFIG.perf.reduceVisualEffects, false);
  assert.equal(isRpcMethod('perf.snapshot'), true);
  assert.equal(isRpcMethod('perf.stop'), true);
  assert.equal(isRpcMethod('perf.gc'), true);
  assert.ok(getSettingsStrings('en').perfEnabledLabel.length > 0);
  assert.ok(getSettingsStrings('zh').perfEnabledLabel.length > 0);
  assert.ok(getSettingsStrings('en').perfReliefLabel.length > 0);
  assert.ok(getSettingsStrings('zh').perfReliefLabel.length > 0);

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

test('mountPerfRelief toggles root relief attribute and cleans up on dispose', () => {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const attrs = new Map<string, string>();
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
    const disposeOn = mountPerfRelief(true);
    assert.equal(mockRoot.getAttribute(PERF_RELIEF_ATTR), 'true');
    disposeOn();
    assert.equal(mockRoot.getAttribute(PERF_RELIEF_ATTR), null);

    mockRoot.setAttribute(PERF_RELIEF_ATTR, 'true');
    const disposeOff = mountPerfRelief(false);
    assert.equal(mockRoot.getAttribute(PERF_RELIEF_ATTR), null);
    disposeOff();
  } finally {
    (globalThis as Record<string, unknown>).document = prevDoc;
  }
});

test('host perf accelerators default off, hot-sync without full reload, and enforce idle auto-GC guards', () => {
  assert.equal(DEFAULT_CONFIG.perf.skipOffscreenMessages, false);
  assert.equal(DEFAULT_CONFIG.perf.idleAutoGc, false);

  const normalized = normalizeConfig({
    perf: {
      enabled: true,
      reduceVisualEffects: true,
      skipOffscreenMessages: true,
      idleAutoGc: true,
    },
  });
  assert.deepEqual(normalized.perf, {
    enabled: true,
    reduceVisualEffects: true,
    skipOffscreenMessages: true,
    idleAutoGc: true,
  });

  for (const locale of ['en', 'zh'] as const) {
    const s = getSettingsStrings(locale);
    assert.ok(s.secPanelsHostPerf.length > 0);
    assert.ok(s.perfOffscreenLabel.length > 0);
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

  // mountPerfAccelerators applies and hot-updates root attrs and cleans up on dispose.
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const attrs = new Map<string, string>();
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
      reduceVisualEffects: false,
      skipOffscreenMessages: false,
      idleAutoGc: false,
    });
    assert.equal(mockRoot.getAttribute(PERF_RELIEF_ATTR), null);
    assert.equal(mockRoot.getAttribute(PERF_OFFSCREEN_ATTR), null);

    emitLocalPerfReliefOptions({
      reduceVisualEffects: true,
      skipOffscreenMessages: true,
      idleAutoGc: false,
    });
    assert.equal(mockRoot.getAttribute(PERF_RELIEF_ATTR), 'true');
    assert.equal(mockRoot.getAttribute(PERF_OFFSCREEN_ATTR), 'true');

    dispose();
    assert.equal(mockRoot.getAttribute(PERF_RELIEF_ATTR), null);
    assert.equal(mockRoot.getAttribute(PERF_OFFSCREEN_ATTR), null);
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
