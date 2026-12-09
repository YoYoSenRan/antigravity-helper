import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_PET_CONFIG,
  derivePetState,
  resolvePetChipStepTarget,
  resolvePetTurnSummaryChip,
  resolvePetWorkChip,
  type PetSignalInput,
} from '../../src/shared/features/pet.ts';
import type { ProgressStepItem, TurnProgressSnapshot } from '../../src/shared/features/progress.ts';
import { createPetRenderer } from '../../src/runtime/features/pet/renderer.ts';

function step(
  over: Omit<Partial<ProgressStepItem>, 'popover'> & { popover?: Partial<ProgressStepItem['popover']> }
): ProgressStepItem {
  return {
    id: over.id ?? 's1',
    label: over.label ?? 'Pet and ambient file survey',
    detail: over.detail ?? '',
    state: over.state ?? 'running',
    durationMs: null,
    popover: {
      toolName: '',
      startedAtMs: null,
      filePath: '',
      lineRange: '',
      diffAdded: null,
      diffRemoved: null,
      command: '',
      cwd: '',
      exitCode: null,
      outputLines: [],
      errorCode: '',
      errorMessage: '',
      note: '',
      ...over.popover,
    },
  };
}

function snapshot(over: Partial<TurnProgressSnapshot>): TurnProgressSnapshot {
  return {
    phase: 'running',
    statusTitle: 'Working',
    subtitle: '',
    toolCount: 0,
    failedCount: 0,
    elapsedMs: 0,
    isActive: true,
    steps: [],
    plan: null,
    roundCount: 1,
    timeline: [],
    timing: { llmMs: 0, toolMs: 0, waitMs: 0, waitKind: 'waiting' },
    signals: {
      cacheDrop: null,
      cacheDropRoundId: null,
      cacheDropRoundIds: [],
      cacheDropRoundNumbers: [],
      retryCount: 0,
      retryRoundIds: [],
      retryRoundNumbers: [],
      compactionCount: 0,
      backgroundCount: 0,
      activeHook: '',
    },
    ...over,
  };
}

test('resolvePetWorkChip names the live step target with a verb and plan progress', () => {
  const read = snapshot({
    steps: [
      step({ id: 'a', state: 'done', popover: { filePath: '/x/old.ts' } }),
      step({ id: 'b', popover: { filePath: '/Users/me/proj/src/runtime/features/pet/renderer.ts' } }),
    ],
    plan: { items: [], completedCount: 2, totalCount: 5, pct: 40, activeTitle: '' },
  });
  assert.deepEqual(resolvePetWorkChip(read, 'tool_read', true), {
    text: '读取 renderer.ts · 2/5',
    tone: 'work',
    progress: 0.4,
  });
  assert.equal(resolvePetWorkChip(read, 'tool_read', false).text, 'Reading renderer.ts · 2/5');

  const cmd = snapshot({ steps: [step({ popover: { command: 'pnpm test\nsecond line' } })] });
  assert.equal(resolvePetWorkChip(cmd, 'tool_cmd', true).text, '运行 pnpm test');

  // Agent-written summaries are shown as-is without a duplicated verb
  const summary = snapshot({ steps: [step({ label: 'Pet and ambient file survey' })] });
  assert.equal(resolvePetWorkChip(summary, 'tool_read', true).text, 'Pet and ambient file survey');
  assert.equal(resolvePetWorkChip(summary, 'waiting', true).text, '等待确认 Pet and ambient file survey');

  // No running step: verb plus round number
  assert.equal(resolvePetWorkChip(snapshot({ roundCount: 3 }), 'thinking', true).text, '思考中 · 第 3 轮');
  assert.equal(resolvePetWorkChip(snapshot({}), 'streaming', false).text, 'Replying');
  assert.equal(resolvePetChipStepTarget(step({ popover: { filePath: 'C:\\repo\\a.ts' } })).target, 'a.ts');
});

test('resolvePetTurnSummaryChip reports steps and wall time, or the error subtitle', () => {
  const done = resolvePetTurnSummaryChip(
    snapshot({ phase: 'done', toolCount: 12, failedCount: 1, elapsedMs: 134_000 }),
    true
  );
  assert.equal(done.tone, 'ok');
  assert.match(done.text, /^完成 · 12 步 · .+ · 1 失败$/);
  const err = resolvePetTurnSummaryChip(snapshot({ phase: 'error', subtitle: 'Model overloaded' }), false);
  assert.deepEqual(err, { text: 'Error · Model overloaded', tone: 'fail', progress: null });
});

test('createPetRenderer draws the task chip above the lead pet, hides it on demand, and plays step beats', () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const texts: string[] = [];
  let roundRects = 0;
  const rafQueue: Array<(t: number) => void> = [];
  let simNow = performance.now();
  const ctx = {
    setTransform() {},
    clearRect() {},
    save() {},
    restore() {},
    translate() {},
    scale() {},
    rotate() {},
    fillRect() {},
    strokeRect() {},
    beginPath() {},
    arc() {},
    ellipse() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    closePath() {},
    fill() {},
    stroke() {},
    roundRect() {
      roundRects += 1;
    },
    fillText(t: string) {
      texts.push(t);
    },
    measureText(t: string) {
      return { width: t.length * 6 };
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
    imageSmoothingEnabled: false,
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    font: '',
    textBaseline: '',
  };
  const el = (width = 720) => ({
    clientWidth: width,
    width: 0,
    height: 0,
    style: { setProperty() {} } as Record<string, unknown>,
    setAttribute() {},
    getBoundingClientRect: () => ({ left: 0, top: 600, width, height: 80 }),
    getContext: () => ctx,
  });
  try {
    (globalThis as unknown as Record<string, unknown>).window = {
      devicePixelRatio: 1,
      setTimeout: () => 0,
      clearTimeout() {},
      requestAnimationFrame(cb: (t: number) => void) {
        rafQueue.push(cb);
        return rafQueue.length;
      },
      cancelAnimationFrame() {},
      matchMedia: () => ({ matches: false }),
    };
    (globalThis as unknown as Record<string, unknown>).document = { hidden: false };
    const cfg = { ...DEFAULT_PET_CONFIG, enabled: true, companions: 'trio' as const };
    const idle = derivePetState({
      config: cfg,
      progressPhase: null,
      progressSubtitle: '',
      isComposerRunning: false,
      isCompacting: false,
      agentSignals: {
        activeToolMood: null,
        activeToolName: '',
        plannerStreamingText: false,
        hasWaitingStep: false,
        hasActiveStep: false,
        backgroundTasks: 0,
      },
      otherRunningSessions: 0,
      latestTps: null,
      ctxPct: null,
      cacheHitPct: null,
      msSinceLastType: 1e9,
      msSinceLastActivity: 0,
      msSinceLastComplete: 1e9,
      msSinceLastError: 1e9,
      localHour: 14,
      obstructed: false,
      locale: 'zh',
    } satisfies PetSignalInput);
    const canvas = el();
    const renderer = createPetRenderer(
      {
        stageEl: el() as unknown as HTMLElement,
        trackEl: el() as unknown as HTMLElement,
        hitboxes: [el(42), el(42), el(42)] as unknown as readonly [HTMLElement, HTMLElement, HTMLElement],
        canvas: canvas as unknown as HTMLCanvasElement,
      },
      cfg,
      'dark',
      idle
    );
    const step = (n: number) => {
      for (let i = 0; i < n; i += 1) {
        simNow += 40;
        for (const cb of rafQueue.splice(0, rafQueue.length)) cb(simNow);
      }
    };

    assert.equal(renderer.getTrackWidth(), 720, 'external track width stays in CSS px');
    renderer.setTaskChip({ text: '读取 renderer.ts · 2/5', tone: 'work', progress: 0.4 });
    assert.ok(texts.includes('读取 renderer.ts · 2/5'), 'chip text must be drawn on the pet canvas');
    assert.ok(roundRects > 0);

    texts.length = 0;
    renderer.setTaskChipHidden(true);
    assert.equal(texts.length, 0, 'hidden chip must not be drawn');
    renderer.setTaskChipHidden(false);
    assert.ok(texts.length > 0);

    // Long text is ellipsized to fit the track
    texts.length = 0;
    renderer.setTaskChip({ text: 'x'.repeat(200), tone: 'ok', progress: null });
    const drawn = texts.at(-1) ?? '';
    assert.ok(drawn.endsWith('…') && drawn.length < 200);

    renderer.triggerStepBeat('start');
    step(2);
    assert.ok(renderer.getLiveActors()[0].y > 0, 'step start must hop the lead pet');
    renderer.triggerStepBeat('fail');
    const failPulse = renderer.getPulse();
    assert.equal(failPulse?.kind, 'fail', 'step failure must publish a fail pulse for ambient lightning');
    assert.ok(
      Math.abs((failPulse?.x ?? 0) - renderer.getActorX(0)) < 2,
      'pulse x must be in CSS px aligned with lead pet'
    );
    renderer.triggerStepBeat('ok');

    // Double-click ridge poke (big=true) hops the entire squad
    step(30);
    renderer.setAmbientLink({
      theme: 'sakura',
      headPetalUntil: [0, 0, 0],
      fireflyTarget: null,
      poke: { x: 360, at: simNow + 1, big: true },
    });
    step(2);
    assert.ok(
      renderer.getLiveActors().every((a) => a.y > 0),
      'big ridge poke must hop all squad actors'
    );

    texts.length = 0;
    renderer.setTaskChip(null);
    assert.equal(texts.length, 0);
    renderer.dispose();
  } finally {
    (globalThis as unknown as Record<string, unknown>).window = prevWin;
    (globalThis as unknown as Record<string, unknown>).document = prevDoc;
  }
});
