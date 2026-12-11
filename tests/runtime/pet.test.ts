import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DEFAULT_CONFIG, normalizeConfig } from '../../src/shared/core/config.ts';
import {
  clampPetWorkAnchor,
  classifyPromptReaction,
  classifyToolMood,
  DEFAULT_PET_CONFIG,
  derivePetState,
  extractAgentPetSignals,
  isNightHour,
  normalizePetConfig,
  PET_ACTOR_PROFILES,
  PET_ACTOR_SLANG,
  PET_CELEBRATE_WINDOW_MS,
  PET_ERROR_WINDOW_MS,
  PET_PRESETS,
  PET_REACTION_LINES,
  PET_SKITS,
  PET_SLANG_LINES,
  PET_SLEEP_IDLE_MS,
  PET_SPRITES,
  PET_TYPING_WINDOW_MS,
  pickPetReactionLine,
  pickPetSlangLine,
  pickRandomPetSkit,
  resolvePetWorkFormation,
  type PetSignalInput,
  type PetUserReactionKind,
} from '../../src/shared/features/pet.ts';
import {
  mergeConfigPatch,
  RPC_RECV_CALLBACK,
  RPC_SEND_BINDING,
} from '../../src/shared/core/rpc.ts';
import {
  PET_ATLAS_CHAR_CELL,
  PET_ATLAS_HASH,
  PET_ATLAS_PROP_CELL,
  PET_ATLAS_PROP_Y,
  PET_ATLAS_RIG_CELL,
  PET_ATLAS_RIG_Y,
} from '../../src/shared/features/pet-atlas-meta.ts';
import { readPetAtlasBase64, resolvePetAtlasDiskPath } from '../../src/node/features/pet-atlas.ts';
import {
  ensurePetAtlasLoaded,
  getCachedPetAtlas,
  subscribePetAtlas,
} from '../../src/runtime/features/pet/atlas.ts';
import { mountRpc } from '../../src/runtime/host/rpc.ts';
import { mountPet, PET_MENU_ID, PET_STAGE_ID } from '../../src/runtime/features/pet/index.ts';
import { createPetRigState, updatePetRigState } from '../../src/runtime/features/pet/rig.ts';
import { buildPetPresetThumbSvg, createPetRenderer } from '../../src/runtime/features/pet/renderer.ts';

function baseSignalInput(overrides: Partial<PetSignalInput> = {}): PetSignalInput {
  return {
    config: { ...DEFAULT_PET_CONFIG, enabled: true },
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
    ctxPct: 40,
    cacheHitPct: 70,
    msSinceLastType: PET_TYPING_WINDOW_MS + 500,
    msSinceLastActivity: 1_000,
    msSinceLastComplete: PET_CELEBRATE_WINDOW_MS + 500,
    msSinceLastError: PET_ERROR_WINDOW_MS + 500,
    localHour: 14,
    obstructed: false,
    locale: 'zh',
    ...overrides,
  };
}

test('normalizePetConfig applies safe defaults and rejects unknown enum values', () => {
  const def = normalizePetConfig(undefined);
  assert.deepEqual(def, DEFAULT_PET_CONFIG);
  assert.equal(def.enabled, true);

  const valid = normalizePetConfig({
    enabled: false,
    preset: 'SLATE',
    motion: 'walk',
    companions: 'solo',
    glow: false,
    toast: false,
    interact: false,
    nightEaster: false,
  });
  assert.deepEqual(valid, {
    enabled: false,
    preset: 'slate',
    motion: 'walk',
    companions: 'solo',
    glow: false,
    toast: false,
    interact: false,
    nightEaster: false,
  });

  const invalid = normalizePetConfig({
    enabled: 'yes',
    preset: 'neon_rainbow',
    motion: 'fly',
    companions: 'stack5',
  });
  assert.deepEqual(invalid, DEFAULT_PET_CONFIG);

  // Legacy 'side' value maps cleanly to 'trio'
  const legacySide = normalizePetConfig({ companions: 'side' });
  assert.equal(legacySide.companions, 'trio');
  assert.equal(normalizePetConfig({ companions: 'duo' }).companions, 'duo');
});

test('normalizeConfig and mergeConfigPatch preserve and merge partial pet patches', () => {
  const normalized = normalizeConfig({});
  assert.deepEqual(normalized.pet, DEFAULT_CONFIG.pet);

  const patched = mergeConfigPatch(normalized, {
    pet: { enabled: true, preset: 'oat', motion: 'walk' },
  });
  assert.equal(patched.pet.enabled, true);
  assert.equal(patched.pet.preset, 'oat');
  assert.equal(patched.pet.motion, 'walk');
  assert.equal(patched.pet.companions, 'trio');
  assert.equal(patched.pet.glow, true);
});

test('all pixel sprite matrices have exact declared dimensions and valid palette keys', () => {
  for (const [key, sp] of Object.entries(PET_SPRITES)) {
    assert.ok(sp.frames.length >= 4, `${key} should have at least 4 animation frames`);
    const allFrames = sp.sleepFrame ? [...sp.frames, sp.sleepFrame] : [...sp.frames];
    allFrames.forEach((frame, fi) => {
      assert.equal(frame.length, sp.h, `${key}[${fi}] height mismatch`);
      frame.forEach((row, ri) => {
        assert.equal(row.length, sp.w, `${key}[${fi}].row[${ri}] width mismatch`);
        for (const ch of row) {
          if (ch === '.') continue;
          assert.ok(ch in sp.darkPalette, `${key} missing darkPalette key "${ch}"`);
          assert.ok(ch in sp.lightPalette, `${key} missing lightPalette key "${ch}"`);
        }
      });
    });
  }

  for (const preset of PET_PRESETS) {
    assert.ok(preset.sprite in PET_SPRITES, `preset ${preset.id} references valid sprite`);
    const darkSvg = buildPetPresetThumbSvg(preset.sprite, false);
    const lightSvg = buildPetPresetThumbSvg(preset.sprite, true);
    assert.ok(darkSvg.startsWith('<svg ') && darkSvg.includes('<rect '));
    assert.ok(lightSvg.startsWith('<svg ') && lightSvg.includes('<rect '));
  }
});

test('classifyToolMood maps tool names accurately to read/edit/cmd/web categories', () => {
  assert.equal(classifyToolMood('read_file'), 'tool_read');
  assert.equal(classifyToolMood('grep_search'), 'tool_read');
  assert.equal(classifyToolMood('edit_file'), 'tool_edit');
  assert.equal(classifyToolMood('write_to_file'), 'tool_edit');
  assert.equal(classifyToolMood('run_command'), 'tool_cmd');
  assert.equal(classifyToolMood('search_web'), 'tool_web');
  assert.equal(classifyToolMood('mcp_github_get_issue'), 'tool_web');
  assert.equal(classifyToolMood('invoke_subagent'), 'tool_web');
});

test('extractAgentPetSignals parses active tool, planner streaming, and background tasks', () => {
  const state = {
    backgroundCommands: [{ id: 'bg-1' }, { id: 'bg-2' }],
    trajectorySlice: {
      stepsInSlice: [
        { step: { case: 'userInput', value: {} }, status: 3 },
        {
          step: { case: 'plannerResponse', value: { response: 'Working on it...' } },
          status: 2,
        },
        {
          step: { case: 'generic', value: {} },
          status: 2,
          metadata: { toolCall: { name: 'edit_file' } },
        },
      ],
    },
  };
  const signals = extractAgentPetSignals(state);
  assert.equal(signals.activeToolMood, 'tool_edit');
  assert.equal(signals.activeToolName, 'edit_file');
  assert.equal(signals.plannerStreamingText, true);
  assert.equal(signals.hasActiveStep, true);
  assert.equal(signals.hasWaitingStep, false);
  assert.equal(signals.backgroundTasks, 2);
});

test('derivePetState enforces mood priority, sidekick clamping, and night/context thresholds', () => {
  // Compacting takes highest priority
  const compact = derivePetState(
    baseSignalInput({
      isCompacting: true,
      isComposerRunning: true,
      progressPhase: 'waiting',
      ctxPct: 92,
    })
  );
  assert.equal(compact.mood, 'compacting');
  assert.equal(compact.ctxNeedsCompact, false);

  // Waiting beats running tools
  const waiting = derivePetState(
    baseSignalInput({
      progressPhase: 'waiting',
      isComposerRunning: true,
      agentSignals: {
        activeToolMood: 'tool_cmd',
        activeToolName: 'run_command',
        plannerStreamingText: false,
        hasWaitingStep: true,
        hasActiveStep: true,
        backgroundTasks: 0,
      },
    })
  );
  assert.equal(waiting.mood, 'waiting');

  // Running tool takes precedence over plain streaming
  const editing = derivePetState(
    baseSignalInput({
      isComposerRunning: true,
      progressSubtitle: '正在编辑 pet.ts',
      agentSignals: {
        activeToolMood: 'tool_edit',
        activeToolName: 'edit_file',
        plannerStreamingText: true,
        hasWaitingStep: false,
        hasActiveStep: true,
        backgroundTasks: 1,
      },
      otherRunningSessions: 3,
      cacheHitPct: 92.8,
    })
  );
  assert.equal(editing.mood, 'tool_edit');
  assert.equal(editing.sidekickCount, 2); // Clamped to max 2 horizontal sidekicks
  assert.equal(editing.parallelTaskCount, 4);
  assert.equal(editing.highCache, true);

  // Solo & duo modes control constant visible squad size
  const solo = derivePetState(
    baseSignalInput({
      config: { ...DEFAULT_PET_CONFIG, enabled: true, companions: 'solo' },
      otherRunningSessions: 2,
    })
  );
  assert.equal(solo.sidekickCount, 0);

  const duo = derivePetState(
    baseSignalInput({
      config: { ...DEFAULT_PET_CONFIG, enabled: true, companions: 'duo' },
      otherRunningSessions: 0,
    })
  );
  assert.equal(duo.sidekickCount, 1);

  const trio = derivePetState(
    baseSignalInput({
      config: { ...DEFAULT_PET_CONFIG, enabled: true, companions: 'trio' },
      otherRunningSessions: 0,
    })
  );
  assert.equal(trio.sidekickCount, 2);

  // Obstructed upper slot ducks sidekicks and suppresses compact reminder bubble
  const obstructed = derivePetState(
    baseSignalInput({
      ctxPct: 91,
      otherRunningSessions: 2,
      obstructed: true,
    })
  );
  assert.equal(obstructed.sidekickCount, 0);
  assert.equal(obstructed.ctxNeedsCompact, false);

  // High context triggers heavy backpack + clickable compact reminder
  const heavy = derivePetState(baseSignalInput({ ctxPct: 89 }));
  assert.equal(heavy.ctxHeavy, true);
  assert.equal(heavy.ctxNeedsCompact, true);

  // Streaming overclock & speed capsule
  const streaming = derivePetState(
    baseSignalInput({
      isComposerRunning: true,
      latestTps: 165,
      agentSignals: {
        activeToolMood: null,
        activeToolName: '',
        plannerStreamingText: true,
        hasWaitingStep: false,
        hasActiveStep: true,
        backgroundTasks: 0,
      },
    })
  );
  assert.equal(streaming.mood, 'streaming');
  assert.equal(streaming.overclock, true);
  assert.ok(streaming.capsuleText.includes('165 tok/s'));

  // Sleep + late night coffee easter egg
  assert.equal(isNightHour(2), true);
  assert.equal(isNightHour(23), true);
  assert.equal(isNightHour(14), false);
  const nightSleep = derivePetState(
    baseSignalInput({
      msSinceLastActivity: PET_SLEEP_IDLE_MS + 1000,
      localHour: 1,
    })
  );
  assert.equal(nightSleep.mood, 'sleep');
  assert.equal(nightSleep.nightCoffee, true);

  // Recent typing triggers typing mood
  const typing = derivePetState(baseSignalInput({ msSinceLastType: 300 }));
  assert.equal(typing.mood, 'typing');
});

test('slang pool, actor personas, and visual skits enforce clean context-matched lines and valid cue schedules', () => {
  // Penguin (actor 2) exclusively owns "咕咕嘎嘎"; lead & cat never use mismatched reversed-subject memes
  assert.ok(PET_ACTOR_SLANG.idle?.[2]?.zh.some((l) => l.includes('咕咕嘎嘎')));
  assert.equal(PET_ACTOR_SLANG.idle?.[0]?.zh.some((l) => l.includes('咕咕嘎嘎')), false);
  assert.equal(PET_ACTOR_SLANG.idle?.[1]?.zh.some((l) => l.includes('咕咕嘎嘎')), false);
  assert.equal(PET_ACTOR_SLANG.pat?.[0]?.zh.some((l) => l.includes('咕咕嘎嘎')), false);
  assert.equal(PET_ACTOR_SLANG.pat?.[1]?.zh.some((l) => l.includes('咕咕嘎嘎')), false);

  // Guard against previously mismatched clichés creeping back
  const allZhLines: string[] = [
    ...Object.values(PET_SLANG_LINES).flatMap((v) => v.zh),
    ...Object.values(PET_ACTOR_SLANG).flatMap((byActor) =>
      Object.values(byActor ?? {}).flatMap((v) => v?.zh ?? [])
    ),
    ...Object.values(PET_REACTION_LINES).flatMap((v) => v.zh),
    ...PET_SKITS.flatMap((s) => s.cues.map((c) => c.textZh ?? '').filter(Boolean)),
  ];
  for (const line of allZhLines) {
    assert.equal(line.includes('我超威'), false, `unexpected reversed-subject meme in "${line}"`);
    assert.equal(line.includes('尊嘟假嘟'), false, `unexpected out-of-context meme in "${line}"`);
  }

  assert.ok(PET_SLANG_LINES.drag.zh.length >= 3);
  assert.ok(PET_SLANG_LINES.toss_hit.zh.length >= 3);
  assert.ok(PET_SLANG_LINES.toss_revenge.zh.length >= 2);
  assert.ok(PET_SLANG_LINES.pat_grumpy.zh.length >= 3);
  assert.ok(PET_SLANG_LINES.error_recovered.zh.length >= 2);
  assert.ok(PET_SLANG_LINES.ball_hit.zh.length >= 3);
  assert.ok(PET_SLANG_LINES.food_win.zh.length >= 3);
  assert.ok(PET_SLANG_LINES.work_banter.zh.length >= 4);

  // Penguin is fastest for snacks; cat is fastest for yarn/tease chasing
  assert.ok(PET_ACTOR_PROFILES[1].chaseSpeed > PET_ACTOR_PROFILES[0].chaseSpeed);
  assert.ok(PET_ACTOR_PROFILES[2].foodSpeed > PET_ACTOR_PROFILES[1].foodSpeed);

  // Per-actor slang returns distinct persona lines and never repeats immediate last line
  const leadPat = pickPetSlangLine('pat', 'zh', 0, '', 0);
  const catPat = pickPetSlangLine('pat', 'zh', 0, '', 1);
  const pengPat = pickPetSlangLine('pat', 'zh', 0, '', 2);
  assert.notEqual(leadPat, catPat);
  assert.notEqual(catPat, pengPat);
  const second = pickPetSlangLine('pat', 'zh', 0, leadPat, 0);
  assert.ok(leadPat.length > 0 && second.length > 0);
  assert.notEqual(leadPat, second);

  assert.ok(PET_SKITS.length >= 12);
  for (const skit of PET_SKITS) {
    assert.ok(skit.durationMs >= 7_000, `${skit.id} duration too short`);
    assert.ok(skit.cues.length >= 3, `${skit.id} needs multiple cues`);
    for (const cue of skit.cues) {
      assert.ok(cue.atMs >= 0 && cue.atMs < skit.durationMs, `${skit.id} cue out of bounds`);
      assert.ok(cue.actor === 0 || cue.actor === 1 || cue.actor === 2);
    }
  }

  // Hat-steal skit actually takes and restores the penguin's beanie visually
  const hatSkit = PET_SKITS.find((s) => s.id === 'hat_steal');
  assert.ok(hatSkit);
  assert.ok(hatSkit.cues.some((c) => c.actor === 2 && c.hatless === true));
  assert.ok(hatSkit.cues.some((c) => c.actor === 1 && c.prop === 'hat'));
  assert.ok(hatSkit.cues.some((c) => c.actor === 2 && c.hatless === false && c.atMs > 4_000));

  assert.equal(pickRandomPetSkit(1), null);
  const picked2 = pickRandomPetSkit(2, 0);
  assert.ok(picked2 && picked2.minActors <= 2);
  const picked3 = pickRandomPetSkit(3, 0, picked2.id);
  assert.ok(picked3 && picked3.id !== picked2.id);
});

test('classifyPromptReaction detects easter eggs cleanly and rejects engineering/meta false positives', () => {
  assert.deepEqual(classifyPromptReaction('给猫猫扔个毛线球吧'), {
    reaction: 'prompt_summon',
    autoToy: 'yarn',
  });
  assert.deepEqual(classifyPromptReaction('想要小鱼干吗'), {
    reaction: 'prompt_summon',
    autoToy: 'fish',
  });
  assert.deepEqual(classifyPromptReaction('来杯冰美式提提神'), {
    reaction: 'prompt_summon',
    autoToy: 'coffee',
  });
  assert.deepEqual(classifyPromptReaction('小企鹅好可爱'), { reaction: 'prompt_summon' });
  assert.deepEqual(classifyPromptReaction('太棒了，谢谢！'), { reaction: 'prompt_praise' });
  assert.deepEqual(classifyPromptReaction('这里有报错和 bug 修一下'), { reaction: 'prompt_bug' });
  assert.deepEqual(classifyPromptReaction('这个不对，重写一下'), { reaction: 'prompt_scold' });
  assert.equal(classifyPromptReaction('整理一下路由配置文件'), null);

  // Critical false-positive guards: ordinary dev requests & meta feedback must NOT misfire!
  assert.equal(classifyPromptReaction('帮我把点赞按钮改好看一点'), null);
  assert.equal(classifyPromptReaction('如果接口返回状态不对就重试三次'), null);
  assert.equal(classifyPromptReaction('给上传组件加个失败重试和异常提示'), null);
  assert.equal(
    classifyPromptReaction('你看看我们电子宠物的对话还有交互、情景互动。感觉不够明显和有趣。'),
    null
  );
  assert.equal(classifyPromptReaction('const icedCoffee = { price: 18 };'), null);
  assert.equal(classifyPromptReaction('这里感觉不够好看，再调整一下'), null);

  const kinds = Object.keys(PET_REACTION_LINES) as PetUserReactionKind[];
  assert.equal(kinds.length, 17);
  for (const kind of kinds) {
    const zh = pickPetReactionLine(kind, 'zh', 0);
    const zh2 = pickPetReactionLine(kind, 'zh', 0, zh);
    const en = pickPetReactionLine(kind, 'en', 0);
    assert.ok(zh.length > 0 && en.length > 0, `${kind} should provide zh/en lines`);
    assert.notEqual(zh, zh2, `${kind} should avoid repeating immediate last line`);
  }
});

test('mountPet stays dormant when disabled, mounts cleanly on .surface-composer when enabled, and tears down on dispose', () => {
  class MiniEl {
    tagName: string;
    id = '';
    className = '';
    classList = {
      contains: (c: string) => this.className.split(/\s+/).includes(c),
    };
    textContent = '';
    innerHTML = '';
    width = 0;
    height = 0;
    clientWidth = 720;
    parentElement: MiniEl | null = null;
    children: MiniEl[] = [];
    attrs = new Map<string, string>();
    style: { values: Map<string, string>; setProperty: (k: string, v: string) => void; [key: string]: unknown } = {
      values: new Map<string, string>(),
      setProperty(k: string, v: string) {
        this.values.set(k, v);
      },
    };

    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }

    get isConnected(): boolean {
      let cur: MiniEl | null = this;
      while (cur) {
        if (cur.tagName === 'BODY') return true;
        cur = cur.parentElement;
      }
      return false;
    }

    get previousElementSibling(): MiniEl | null {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx > 0 ? this.parentElement.children[idx - 1] : null;
    }

    appendChild(child: MiniEl): MiniEl {
      if (child.parentElement) child.remove();
      child.parentElement = this;
      this.children.push(child);
      return child;
    }

    append(...nodes: MiniEl[]): void {
      for (const n of nodes) this.appendChild(n);
    }

    remove(): void {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }

    setAttribute(k: string, v: string): void {
      this.attrs.set(k, String(v));
    }

    getAttribute(k: string): string | null {
      return this.attrs.get(k) ?? null;
    }

    matches(selector: string): boolean {
      if (selector === '.surface-composer') return this.className.includes('surface-composer');
      if (selector === '[data-testid="agent-input-box"]') {
        return this.attrs.get('data-testid') === 'agent-input-box';
      }
      if (selector === '[contenteditable="true"]') {
        return this.attrs.get('contenteditable') === 'true';
      }
      return false;
    }

    closest(selector: string): MiniEl | null {
      let cur: MiniEl | null = this;
      while (cur) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }

    querySelector(selector: string): MiniEl | null {
      for (const ch of this.children) {
        if (ch.matches(selector)) return ch;
        const nested = ch.querySelector(selector);
        if (nested) return nested;
      }
      return null;
    }

    querySelectorAll(selector: string): MiniEl[] {
      const out: MiniEl[] = [];
      for (const ch of this.children) {
        if (ch.matches(selector)) out.push(ch);
        out.push(...ch.querySelectorAll(selector));
      }
      return out;
    }

    getBoundingClientRect() {
      return { left: 100, top: 600, width: this.clientWidth, height: 80 };
    }

    addEventListener(): void {}
    removeEventListener(): void {}
    getContext() {
      return {
        setTransform() {},
        clearRect() {},
        save() {},
        restore() {},
        translate() {},
        scale() {},
        fillRect() {},
        strokeRect() {},
        fillText() {},
        imageSmoothingEnabled: false,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        globalAlpha: 1,
        font: '',
      };
    }
  }

  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevHtmlEl = globalThis.HTMLElement;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCaf = globalThis.cancelAnimationFrame;
  const prevMO = globalThis.MutationObserver;
  const prevRO = globalThis.ResizeObserver;
  const prevIO = globalThis.IntersectionObserver;

  const body = new MiniEl('body');
  const box = new MiniEl('div');
  box.setAttribute('data-testid', 'agent-input-box');
  const upperSlot = new MiniEl('div');
  upperSlot.clientWidth = 0;
  const surface = new MiniEl('div');
  surface.className = 'surface-composer';
  box.append(upperSlot, surface);
  body.append(box);

  const docElem = new MiniEl('html');
  docElem.setAttribute('data-agt-theme', 'dark');

  const findById = (root: MiniEl, id: string): MiniEl | null => {
    if (root.id === id) return root;
    for (const ch of root.children) {
      const hit = findById(ch, id);
      if (hit) return hit;
    }
    return null;
  };

  let moCreated = 0;
  let moDisconnected = 0;
  class FakeMO {
    constructor() {
      moCreated += 1;
    }
    observe() {}
    disconnect() {
      moDisconnected += 1;
    }
  }

  const timers = new Set<ReturnType<typeof setTimeout>>();
  const fakeWin = {
    devicePixelRatio: 2,
    innerWidth: 1440,
    innerHeight: 900,
    location: { pathname: '/' },
    setTimeout(fn: () => void, ms: number) {
      const id = setTimeout(() => {
        timers.delete(id);
        fn();
      }, ms);
      timers.add(id);
      return id as unknown as number;
    },
    clearTimeout(id: number) {
      timers.delete(id as unknown as ReturnType<typeof setTimeout>);
      clearTimeout(id);
    },
    requestAnimationFrame() {
      return 1;
    },
    cancelAnimationFrame() {},
    addEventListener() {},
    removeEventListener() {},
    matchMedia() {
      return { matches: false };
    },
  };

  try {
    (globalThis as unknown as Record<string, unknown>).window = fakeWin;
    (globalThis as unknown as Record<string, unknown>).HTMLElement = MiniEl;
    (globalThis as unknown as Record<string, unknown>).document = {
      body,
      documentElement: docElem,
      hidden: false,
      activeElement: null,
      createElement: (tag: string) => new MiniEl(tag),
      getElementById: (id: string) => findById(body, id),
      querySelector: (sel: string) => body.querySelector(sel),
      querySelectorAll: (sel: string) => body.querySelectorAll(sel),
      addEventListener() {},
      removeEventListener() {},
    };
    (globalThis as unknown as Record<string, unknown>).MutationObserver = FakeMO;
    (globalThis as unknown as Record<string, unknown>).ResizeObserver = undefined;
    (globalThis as unknown as Record<string, unknown>).IntersectionObserver = undefined;

    // 1. Disabled explicitly -> zero DOM nodes, zero observers
    const cfg = normalizeConfig({ pet: { enabled: false } });
    const handle = mountPet(cfg);
    assert.equal(findById(body, PET_STAGE_ID), null);
    assert.equal(findById(body, PET_MENU_ID), null);
    assert.equal(moCreated, 0);

    // 2. Dynamically enable -> mounts body-level fixed overlay without mutating React composer subtree
    handle.setConfig({ ...DEFAULT_PET_CONFIG, enabled: true, preset: 'oat' });
    const stage = findById(body, PET_STAGE_ID);
    const menu = findById(body, PET_MENU_ID);
    assert.ok(stage, 'expected pet stage to mount when enabled');
    assert.equal(stage.parentElement, body, 'stage must mount on body, never inside React composer');
    assert.equal(surface.children.length, 0, 'composer subtree must remain untouched');
    assert.equal(stage.getAttribute('data-anchored'), 'true');
    assert.equal(stage.getAttribute('data-obstructed'), 'false');
    assert.equal(stage.style.left, '118px');
    assert.equal(stage.style.top, '600px');
    assert.equal(stage.style.width, '684px');
    const track = stage.children.find((ch) => ch.className === 'agt-pet-track');
    assert.ok(track, 'expected full-width track inside pet stage');
    const hitboxes = track.children.filter((ch) => ch.className === 'agt-pet-hitbox');
    assert.equal(hitboxes.length, 3, 'expected 3 independent per-actor hitboxes');
    const capsule = track.children.find((ch) => ch.className === 'agt-pet-capsule');
    assert.ok(capsule, 'expected hover capsule with quick actions');
    const quickBar = capsule.children.find((ch) => ch.className === 'agt-pet-capsule-actions');
    assert.ok(quickBar && quickBar.children.length === 4, 'expected 4 hover quick play buttons');
    assert.ok(menu, 'expected pet context menu to mount when enabled');
    assert.ok(moCreated > 0);

    // 3. Dynamically disable -> cleans up all DOM nodes and disconnects observers
    handle.setConfig({ ...DEFAULT_PET_CONFIG, enabled: false });
    assert.equal(findById(body, PET_STAGE_ID), null);
    assert.equal(findById(body, PET_MENU_ID), null);
    assert.equal(moDisconnected, moCreated);

    // 4. Host-update resilience: even if `.surface-composer` and `agent-input-box` are renamed,
    // semantic editor fallback still locates and anchors the composer frame cleanly
    surface.className = 'renamed-future-composer';
    box.setAttribute('data-testid', 'renamed-future-box');
    const editor = new MiniEl('div');
    editor.setAttribute('contenteditable', 'true');
    surface.appendChild(editor);
    handle.setConfig({ ...DEFAULT_PET_CONFIG, enabled: true, preset: 'slate' });
    const fallbackStage = findById(body, PET_STAGE_ID);
    assert.ok(fallbackStage, 'expected fallback mount when host renames composer selectors');
    assert.equal(fallbackStage.parentElement, body);
    assert.equal(fallbackStage.getAttribute('data-anchored'), 'true');

    handle.dispose();
  } finally {
    for (const id of timers) clearTimeout(id);
    (globalThis as unknown as Record<string, unknown>).document = prevDoc;
    (globalThis as unknown as Record<string, unknown>).window = prevWin;
    (globalThis as unknown as Record<string, unknown>).HTMLElement = prevHtmlEl;
    (globalThis as unknown as Record<string, unknown>).requestAnimationFrame = prevRaf;
    (globalThis as unknown as Record<string, unknown>).cancelAnimationFrame = prevCaf;
    (globalThis as unknown as Record<string, unknown>).MutationObserver = prevMO;
    (globalThis as unknown as Record<string, unknown>).ResizeObserver = prevRO;
    (globalThis as unknown as Record<string, unknown>).IntersectionObserver = prevIO;
  }
});

test('resolvePetWorkFormation gathers locally around current positions and mirrors near edges', () => {
  // Left-side trio gathers on the left facing right instead of running to trackW - 60
  const leftTrio = resolvePetWorkFormation([75, 130, 185], 680, -1);
  assert.equal(leftTrio.dir, 1);
  assert.equal(leftTrio.anchorX, 90);

  // Far-left edge clamps safely so lead sprite & back props never clip
  const farLeft = resolvePetWorkFormation([35, 50, 70], 680, -1);
  assert.equal(farLeft.dir, 1);
  assert.equal(farLeft.anchorX, 40);

  // Center trio stays near center and picks direction matching sidekicks to avoid crossover
  const centerLeftSidekicks = resolvePetWorkFormation([360, 310, 270], 680, 1);
  assert.equal(centerLeftSidekicks.dir, -1);
  assert.ok(centerLeftSidekicks.anchorX >= 340 && centerLeftSidekicks.anchorX <= 370);

  const centerRightSidekicks = resolvePetWorkFormation([300, 350, 390], 680, -1);
  assert.equal(centerRightSidekicks.dir, 1);
  assert.ok(centerRightSidekicks.anchorX >= 290 && centerRightSidekicks.anchorX <= 320);

  // Docked right-side trio remains on the right facing left
  const rightDock = resolvePetWorkFormation([628, 572, 516], 680, -1);
  assert.equal(rightDock.dir, -1);
  assert.equal(rightDock.anchorX, 612);

  // Solo pet stays in place inside safe zone and flips near left/right edge
  assert.deepEqual(resolvePetWorkFormation([210], 680, 1), { anchorX: 210, dir: 1 });
  assert.deepEqual(resolvePetWorkFormation([210], 680, -1), { anchorX: 210, dir: -1 });
  assert.deepEqual(resolvePetWorkFormation([30], 680, -1), { anchorX: 32, dir: 1 });
  assert.deepEqual(resolvePetWorkFormation([652], 680, 1), { anchorX: 648, dir: -1 });

  // Duo and narrow track clamping remain within safe canvas margins
  const leftDuo = resolvePetWorkFormation([40, 80], 680, -1);
  assert.equal(leftDuo.dir, 1);
  assert.equal(leftDuo.anchorX, 34);

  const narrowLeft = clampPetWorkAnchor(20, 1, 3, 160);
  const narrowRight = clampPetWorkAnchor(150, -1, 3, 160);
  assert.ok(narrowLeft >= 28 && narrowLeft <= 132);
  assert.ok(narrowRight >= 28 && narrowRight <= 132);
});

test('createPetRenderer gathers locally when work starts instead of sprinting to the right edge', () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;

  let nextRafId = 1;
  const rafQueue = new Map<number, (ts: number) => void>();
  const timers = new Set<ReturnType<typeof setTimeout>>();

  const makeMockEl = (width = 720) => ({
    clientWidth: width,
    width: 0,
    height: 0,
    attrs: new Map<string, string>(),
    style: {
      display: '',
      transform: '',
      width: '',
      height: '',
      setProperty() {},
    },
    setAttribute(k: string, v: string) {
      this.attrs.set(k, String(v));
    },
    getBoundingClientRect() {
      return { left: 0, top: 600, width, height: 80 };
    },
    getContext() {
      return {
        setTransform() {},
        clearRect() {},
        save() {},
        restore() {},
        translate() {},
        scale() {},
        fillRect() {},
        strokeRect() {},
        fillText() {},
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
        rotate() {},
        createRadialGradient() {
          return { addColorStop() {} };
        },
        imageSmoothingEnabled: false,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        globalAlpha: 1,
        font: '',
      };
    },
  });

  let simNow = performance.now();
  let nextTimerId = 1;
  const virtualTimers = new Map<number, { dueAt: number; fn: () => void }>();

  const fakeWin = {
    devicePixelRatio: 1,
    setTimeout(fn: () => void, ms: number) {
      const id = nextTimerId;
      nextTimerId += 1;
      virtualTimers.set(id, { dueAt: simNow + Math.max(0, ms), fn });
      return id;
    },
    clearTimeout(id: number) {
      virtualTimers.delete(id);
    },
    requestAnimationFrame(cb: (ts: number) => void) {
      const id = nextRafId;
      nextRafId += 1;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number) {
      rafQueue.delete(id);
    },
    matchMedia() {
      return { matches: false };
    },
  };

  const stepFrames = (count: number, dtMs = 40) => {
    for (let i = 0; i < count; i += 1) {
      simNow += dtMs;
      for (const [id, entry] of Array.from(virtualTimers.entries())) {
        if (entry.dueAt <= simNow) {
          virtualTimers.delete(id);
          entry.fn();
        }
      }
      const pending = Array.from(rafQueue.entries());
      rafQueue.clear();
      for (const [, cb] of pending) {
        cb(simNow);
      }
    }
  };

  try {
    (globalThis as unknown as Record<string, unknown>).window = fakeWin;
    (globalThis as unknown as Record<string, unknown>).document = { hidden: false };

    const stageEl = makeMockEl(720);
    const trackEl = makeMockEl(720);
    const canvas = makeMockEl(720);
    const hitboxes = [makeMockEl(42), makeMockEl(42), makeMockEl(42)] as const;

    const walkCfg = { ...DEFAULT_PET_CONFIG, enabled: true, motion: 'walk' as const, companions: 'trio' as const };
    const idleState = derivePetState(baseSignalInput({ config: walkCfg }));
    const renderer = createPetRenderer(
      {
        stageEl: stageEl as unknown as HTMLElement,
        trackEl: trackEl as unknown as HTMLElement,
        hitboxes: hitboxes as unknown as readonly [HTMLElement, HTMLElement, HTMLElement],
        canvas: canvas as unknown as HTMLCanvasElement,
      },
      walkCfg,
      'dark',
      idleState
    );

    // Move all three pets to the left side via drag-and-drop while idle
    for (const [id, targetX] of [
      [0, 95],
      [1, 145],
      [2, 195],
    ] as const) {
      const startX = renderer.getActorX(id);
      renderer.startDrag(id, startX, 580);
      renderer.moveDrag(targetX, 580);
      renderer.endDrag();
      stepFrames(35, 32);
    }

    assert.ok(renderer.getActorX(0) < 220, 'lead pet should start on the left side');

    // Enter thinking -> tool_edit -> streaming: squad should stay gathered on the left, never run to right edge
    const thinkingState = derivePetState(
      baseSignalInput({ config: walkCfg, isComposerRunning: true })
    );
    renderer.setDerivedState(thinkingState, null);
    stepFrames(60, 40);

    for (const id of [0, 1, 2] as const) {
      assert.ok(
        renderer.getActorX(id) < 300,
        `actor ${id} should work locally on the left, got x=${renderer.getActorX(id)}`
      );
    }

    const editState = derivePetState(
      baseSignalInput({
        config: walkCfg,
        isComposerRunning: true,
        agentSignals: {
          activeToolMood: 'tool_edit',
          activeToolName: 'edit_file',
          plannerStreamingText: false,
          hasWaitingStep: false,
          hasActiveStep: true,
          backgroundTasks: 0,
        },
      })
    );
    renderer.setDerivedState(editState, null);
    stepFrames(60, 40);

    for (const id of [0, 1, 2] as const) {
      assert.ok(
        renderer.getActorX(id) < 320,
        `actor ${id} should remain on the left during tool_edit, got x=${renderer.getActorX(id)}`
      );
    }

    // Dragging the lead pet toward the center during active work re-anchors teammates around its landing spot
    const leadBefore = renderer.getActorX(0);
    renderer.startDrag(0, leadBefore, 580);
    renderer.moveDrag(360, 580);
    renderer.endDrag();
    stepFrames(150, 40);

    const leadAfter = renderer.getActorX(0);
    assert.ok(
      leadAfter > 320 && leadAfter < 520,
      `lead pet should settle near its new dropped spot rather than snapping back left or to right edge, got ${leadAfter}`
    );
    assert.ok(
      Math.abs(renderer.getActorX(1) - leadAfter) < 120,
      `sidekick 1 should relocate near lead (${leadAfter}), got ${renderer.getActorX(1)}`
    );
    assert.ok(
      Math.abs(renderer.getActorX(2) - leadAfter) < 120,
      `sidekick 2 should relocate near lead (${leadAfter}), got ${renderer.getActorX(2)}`
    );

    // Transitioning to streaming keeps the same local workstation instead of drifting to trackW - 60
    const streamingState = derivePetState(
      baseSignalInput({
        config: walkCfg,
        isComposerRunning: true,
        agentSignals: {
          activeToolMood: null,
          activeToolName: '',
          plannerStreamingText: true,
          hasWaitingStep: false,
          hasActiveStep: true,
          backgroundTasks: 0,
        },
      })
    );
    renderer.setDerivedState(streamingState, 90);
    stepFrames(60, 40);
    assert.ok(
      Math.abs(renderer.getActorX(0) - leadAfter) < 60,
      `lead pet should stay in its local formation during streaming, got ${renderer.getActorX(0)} vs ${leadAfter}`
    );

    renderer.dispose();
  } finally {
    for (const id of timers) clearTimeout(id);
    (globalThis as unknown as Record<string, unknown>).window = prevWin;
    (globalThis as unknown as Record<string, unknown>).document = prevDoc;
  }
});

test('mountPet hides stage when chat split pane is overlaid and ignores aux-pane floating composer', () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevHtmlEl = globalThis.HTMLElement;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCaf = globalThis.cancelAnimationFrame;
  const prevMO = globalThis.MutationObserver;
  const prevRO = globalThis.ResizeObserver;
  const prevIO = globalThis.IntersectionObserver;

  class MiniEl {
    tagName: string;
    id = '';
    className = '';
    width = 0;
    height = 0;
    parentElement: MiniEl | null = null;
    children: MiniEl[] = [];
    attrs = new Map<string, string>();
    style: { setProperty: (k: string, v: string) => void; [key: string]: unknown } = {
      setProperty() {},
    };
    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }
    get isConnected(): boolean {
      let cur: MiniEl | null = this;
      while (cur) {
        if (cur === body || cur === docElem) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    get previousElementSibling(): MiniEl | null {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx > 0 ? this.parentElement.children[idx - 1] : null;
    }
    append(...nodes: MiniEl[]): void {
      for (const n of nodes) this.appendChild(n);
    }
    appendChild(child: MiniEl): MiniEl {
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    remove(): void {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    setAttribute(k: string, v: string): void {
      this.attrs.set(k, String(v));
    }
    getAttribute(k: string): string | null {
      return this.attrs.get(k) ?? null;
    }
    removeAttribute(k: string): void {
      this.attrs.delete(k);
    }
    matches(sel: string): boolean {
      return sel.split(',').some((raw) => {
        const s = raw.trim();
        if (s === '.surface-composer') return this.className.includes('surface-composer');
        if (s === '[data-testid="agent-input-box"]') return this.getAttribute('data-testid') === 'agent-input-box';
        if (s === '[data-split-overlaid="true"]') return this.getAttribute('data-split-overlaid') === 'true';
        if (s === '[data-split-root="true"]') return this.getAttribute('data-split-root') === 'true';
        return false;
      });
    }
    closest(sel: string): MiniEl | null {
      let cur: MiniEl | null = this;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelector(sel: string): MiniEl | null {
      return this.querySelectorAll(sel)[0] ?? null;
    }
    querySelectorAll(sel: string): MiniEl[] {
      const out: MiniEl[] = [];
      const visit = (node: MiniEl) => {
        for (const ch of node.children) {
          if (ch.matches(sel)) out.push(ch);
          visit(ch);
        }
      };
      visit(this);
      return out;
    }
    getBoundingClientRect() {
      return { left: 100, top: 600, right: 820, bottom: 684, width: 720, height: 84 };
    }
    addEventListener() {}
    removeEventListener() {}
    getContext() {
      const grad = { addColorStop() {} };
      return {
        globalAlpha: 1,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        lineCap: 'butt',
        lineJoin: 'miter',
        shadowColor: '',
        shadowBlur: 0,
        setTransform() {},
        clearRect() {},
        save() {},
        restore() {},
        translate() {},
        rotate() {},
        scale() {},
        beginPath() {},
        closePath() {},
        moveTo() {},
        lineTo() {},
        arc() {},
        ellipse() {},
        roundRect() {},
        quadraticCurveTo() {},
        bezierCurveTo() {},
        fill() {},
        stroke() {},
        fillRect() {},
        strokeRect() {},
        drawImage() {},
        createLinearGradient: () => grad,
        createRadialGradient: () => grad,
      };
    }
  }

  const body = new MiniEl('body');
  const docElem = new MiniEl('html');
  docElem.setAttribute('data-agt-theme', 'dark');

  const appShell = new MiniEl('div');
  const splitRoot = new MiniEl('div');
  splitRoot.setAttribute('data-split-root', 'true');
  const chatPane = new MiniEl('div');
  const box = new MiniEl('div');
  box.setAttribute('data-testid', 'agent-input-box');
  const surface = new MiniEl('div');
  surface.className = 'surface-composer';
  box.append(surface);
  chatPane.append(box);
  splitRoot.append(chatPane);
  appShell.append(splitRoot);

  // Floating mini composer rendered inside maximized auxiliary preview panel
  const floatingHost = new MiniEl('div');
  floatingHost.setAttribute('data-testid', 'aux-pane-floating-composer-host');
  const floatingPill = new MiniEl('div');
  floatingPill.setAttribute('data-testid', 'aux-pane-floating-composer');
  floatingPill.className = 'agy-floating-composer-pill surface-composer';
  floatingHost.append(floatingPill);
  body.append(appShell, floatingHost);

  const observedCallbacks: Array<{
    cb: (records: Array<{ attributeName: string; target: MiniEl }>) => void;
    targets: Set<MiniEl>;
  }> = [];
  class FakeMO {
    private entry: { cb: (records: Array<{ attributeName: string; target: MiniEl }>) => void; targets: Set<MiniEl> };
    constructor(cb: (records: Array<{ attributeName: string; target: MiniEl }>) => void) {
      this.entry = { cb, targets: new Set() };
      observedCallbacks.push(this.entry);
    }
    observe(target: MiniEl) {
      this.entry.targets.add(target);
    }
    disconnect() {
      this.entry.targets.clear();
    }
  }

  const emitAttr = (target: MiniEl, attributeName: string) => {
    for (const entry of observedCallbacks) {
      if (entry.targets.has(target)) {
        entry.cb([{ attributeName, target }]);
      }
    }
  };

  const findById = (root: MiniEl, id: string): MiniEl | null => {
    if (root.id === id) return root;
    for (const ch of root.children) {
      const hit = findById(ch, id);
      if (hit) return hit;
    }
    return null;
  };

  const timers = new Set<ReturnType<typeof setTimeout>>();
  const fakeWin = {
    devicePixelRatio: 2,
    innerWidth: 1440,
    innerHeight: 900,
    location: { pathname: '/' },
    setTimeout(fn: () => void, ms: number) {
      const id = setTimeout(() => {
        timers.delete(id);
        fn();
      }, ms);
      timers.add(id);
      return id as unknown as number;
    },
    clearTimeout(id: number) {
      timers.delete(id as unknown as ReturnType<typeof setTimeout>);
      clearTimeout(id);
    },
    requestAnimationFrame() {
      return 1;
    },
    cancelAnimationFrame() {},
    addEventListener() {},
    removeEventListener() {},
    getComputedStyle() {
      return { display: 'flex', visibility: 'visible', opacity: '1' };
    },
    matchMedia() {
      return { matches: false };
    },
  };

  try {
    (globalThis as unknown as Record<string, unknown>).window = fakeWin;
    (globalThis as unknown as Record<string, unknown>).HTMLElement = MiniEl;
    (globalThis as unknown as Record<string, unknown>).document = {
      body,
      documentElement: docElem,
      hidden: false,
      activeElement: null,
      createElement: (tag: string) => new MiniEl(tag),
      getElementById: (id: string) => findById(body, id),
      querySelector: (sel: string) => body.querySelector(sel),
      querySelectorAll: (sel: string) => body.querySelectorAll(sel),
      addEventListener() {},
      removeEventListener() {},
    };
    (globalThis as unknown as Record<string, unknown>).MutationObserver = FakeMO;
    (globalThis as unknown as Record<string, unknown>).ResizeObserver = undefined;
    (globalThis as unknown as Record<string, unknown>).IntersectionObserver = undefined;

    const handle = mountPet(normalizeConfig({ pet: { enabled: true } }));
    const stage = findById(body, PET_STAGE_ID);
    assert.ok(stage);
    assert.equal(stage.getAttribute('data-anchored'), 'true');

    // Opening Antigravity Settings modal marks background with data-base-ui-inert + aria-hidden="true":
    // pet stage must stay anchored so preset/companion switches remain previewable on the composer.
    appShell.setAttribute('data-base-ui-inert', '');
    splitRoot.setAttribute('aria-hidden', 'true');
    emitAttr(chatPane, 'aria-hidden');
    assert.equal(
      stage.getAttribute('data-anchored'),
      'true',
      'pet stage must remain anchored when Base UI modal marks background inert/aria-hidden'
    );

    // Maximizing auxiliary pane sets data-split-overlaid="true" on chat pane (even while modal is open)
    chatPane.setAttribute('data-split-overlaid', 'true');
    emitAttr(chatPane, 'data-split-overlaid');
    assert.equal(
      stage.getAttribute('data-anchored'),
      'false',
      'pet stage must hide immediately when chat split pane is overlaid (never jump to floating pill)'
    );

    // Restoring split view removes data-split-overlaid -> pet stage re-anchors immediately
    chatPane.removeAttribute('data-split-overlaid');
    emitAttr(chatPane, 'data-split-overlaid');
    assert.equal(stage.getAttribute('data-anchored'), 'true');
    appShell.removeAttribute('data-base-ui-inert');
    splitRoot.removeAttribute('aria-hidden');

    // Non-modal aria-hidden="true" (without data-base-ui-inert) still hides pet stage
    chatPane.setAttribute('aria-hidden', 'true');
    emitAttr(chatPane, 'aria-hidden');
    assert.equal(stage.getAttribute('data-anchored'), 'false');
    chatPane.removeAttribute('aria-hidden');
    emitAttr(chatPane, 'aria-hidden');
    assert.equal(stage.getAttribute('data-anchored'), 'true');

    // Cold-start while already overlaid does not mount/anchor until unmaximized
    handle.dispose();
    chatPane.setAttribute('data-split-overlaid', 'true');
    const coldHandle = mountPet(normalizeConfig({ pet: { enabled: true } }));
    assert.equal(findById(body, PET_STAGE_ID), null);
    chatPane.removeAttribute('data-split-overlaid');
    emitAttr(chatPane, 'data-split-overlaid');
    const coldStage = findById(body, PET_STAGE_ID);
    assert.ok(coldStage);
    assert.equal(coldStage.getAttribute('data-anchored'), 'true');
    coldHandle.dispose();
  } finally {
    for (const id of timers) clearTimeout(id);
    (globalThis as unknown as Record<string, unknown>).document = prevDoc;
    (globalThis as unknown as Record<string, unknown>).window = prevWin;
    (globalThis as unknown as Record<string, unknown>).HTMLElement = prevHtmlEl;
    (globalThis as unknown as Record<string, unknown>).requestAnimationFrame = prevRaf;
    (globalThis as unknown as Record<string, unknown>).cancelAnimationFrame = prevCaf;
    (globalThis as unknown as Record<string, unknown>).MutationObserver = prevMO;
    (globalThis as unknown as Record<string, unknown>).ResizeObserver = prevRO;
    (globalThis as unknown as Record<string, unknown>).IntersectionObserver = prevIO;
  }
});

test('createPetRenderer supports grumpy wake-up, drag dizzy shake, toss revenge chain, and wide-stage dock skits', () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;

  let nextRafId = 1;
  const rafQueue = new Map<number, (ts: number) => void>();
  let simNow = performance.now();
  let nextTimerId = 1;
  const virtualTimers = new Map<number, { dueAt: number; fn: () => void }>();

  const makeMockEl = (width = 720) => ({
    clientWidth: width,
    width: 0,
    height: 0,
    attrs: new Map<string, string>(),
    style: {
      display: '',
      transform: '',
      width: '',
      height: '',
      setProperty() {},
    },
    setAttribute(k: string, v: string) {
      this.attrs.set(k, String(v));
    },
    getBoundingClientRect() {
      return { left: 0, top: 600, width, height: 80 };
    },
    getContext() {
      return {
        setTransform() {},
        clearRect() {},
        save() {},
        restore() {},
        translate() {},
        scale() {},
        fillRect() {},
        strokeRect() {},
        fillText() {},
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
        rotate() {},
        createRadialGradient() {
          return { addColorStop() {} };
        },
        imageSmoothingEnabled: false,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        globalAlpha: 1,
        font: '',
      };
    },
  });

  const fakeWin = {
    devicePixelRatio: 1,
    setTimeout(fn: () => void, ms: number) {
      const id = nextTimerId++;
      virtualTimers.set(id, { dueAt: simNow + Math.max(0, ms), fn });
      return id;
    },
    clearTimeout(id: number) {
      virtualTimers.delete(id);
    },
    requestAnimationFrame(cb: (ts: number) => void) {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number) {
      rafQueue.delete(id);
    },
    matchMedia() {
      return { matches: false };
    },
  };

  const stepFrames = (count: number, dtMs = 40) => {
    for (let i = 0; i < count; i += 1) {
      simNow += dtMs;
      for (const [id, entry] of Array.from(virtualTimers.entries())) {
        if (entry.dueAt <= simNow) {
          virtualTimers.delete(id);
          entry.fn();
        }
      }
      const pending = Array.from(rafQueue.entries());
      rafQueue.clear();
      for (const [, cb] of pending) cb(simNow);
    }
  };

  const events: Array<{ type: string; [k: string]: unknown }> = [];

  try {
    (globalThis as unknown as Record<string, unknown>).window = fakeWin;
    (globalThis as unknown as Record<string, unknown>).document = { hidden: false };

    const stageEl = makeMockEl(720);
    const trackEl = makeMockEl(720);
    const canvas = makeMockEl(720);
    const hitboxes = [makeMockEl(42), makeMockEl(42), makeMockEl(42)] as const;

    const dockCfg = { ...DEFAULT_PET_CONFIG, enabled: true, motion: 'dock' as const, companions: 'trio' as const };
    const sleepState = derivePetState(
      baseSignalInput({ config: dockCfg, msSinceLastActivity: PET_SLEEP_IDLE_MS + 1_000 })
    );
    const renderer = createPetRenderer(
      {
        stageEl: stageEl as unknown as HTMLElement,
        trackEl: trackEl as unknown as HTMLElement,
        hitboxes: hitboxes as unknown as readonly [HTMLElement, HTMLElement, HTMLElement],
        canvas: canvas as unknown as HTMLCanvasElement,
        onEvent: (ev) => events.push(ev as unknown as { type: string }),
      },
      dockCfg,
      'dark',
      sleepState
    );

    // 1. Clicking a sleeping pet returns wokeUp=true (grumpy wake-up)
    const leadX = renderer.getActorX(0);
    renderer.startDrag(0, leadX, 580);
    const wakeRes = renderer.endDrag();
    assert.equal(wakeRes.dragged, false);
    assert.equal(wakeRes.wokeUp, true);

    // 2. Wake to idle, drag & vigorously shake -> emits drag_dizzy
    const idleState = derivePetState(baseSignalInput({ config: dockCfg }));
    renderer.setDerivedState(idleState, null);
    renderer.startDrag(0, leadX, 580);
    for (let i = 0; i < 6; i += 1) {
      renderer.moveDrag(leadX + (i % 2 === 0 ? -36 : 36), 540);
    }
    assert.ok(events.some((e) => e.type === 'drag_dizzy'), 'expected drag_dizzy after shaking');
    renderer.endDrag();
    stepFrames(35, 32);

    // 3. Dock-mode toy spawns cleanly into expanded wide play area & pets chase it
    const spawned = renderer.spawnToy('yarn', 220);
    assert.equal(spawned, true);
    stepFrames(60, 40);
    assert.ok(
      renderer.getActorX(1) < 500,
      `dock-mode cat should run into expanded wide area for toy, got x=${renderer.getActorX(1)}`
    );

    // 4. Micro-dramas & hat_steal skit execute cleanly without throwing
    const hatSkit = PET_SKITS.find((s) => s.id === 'hat_steal')!;
    const spoken: string[] = [];
    stepFrames(320, 40);
    assert.equal(renderer.hasActiveToy(), false);
    const played = renderer.playSkit(hatSkit, 'zh', (_actor, line) => spoken.push(line));
    assert.equal(played, true);
    stepFrames(280, 40);
    assert.ok(spoken.length >= 4, `expected hat_steal dialogue lines, got ${spoken.length}`);

    // 5. Skit climax publishes a level-2 pulse for the ambient layer
    const skitPulse = renderer.getPulse();
    assert.ok(skitPulse && skitPulse.level === 2, 'skit climax must publish a level-2 pulse');

    // 6. Hover greet hops in place; a 5-hit pat combo publishes a newer level-2 pulse
    const comboX = renderer.getActorX(0);
    renderer.startDrag(0, comboX, 580);
    renderer.endDrag();
    stepFrames(25, 32);
    renderer.triggerHoverGreet(0);
    stepFrames(2, 32);
    assert.ok(renderer.getLiveActors()[0].y > 0, 'hover greet must hop the hovered pet');
    for (let i = 0; i < 5; i += 1) {
      renderer.startDrag(0, renderer.getActorX(0), 580);
      renderer.endDrag();
    }
    const comboPulse = renderer.getPulse();
    assert.equal(comboPulse?.level, 2);
    assert.ok(comboPulse!.seq > skitPulse!.seq, 'combo pulse must advance the sequence');
    renderer.triggerMicroDrama('error');
    renderer.triggerMicroDrama('error_recovered');
    renderer.triggerMicroDrama('long_thinking');
    renderer.triggerMicroDrama('ctx_heavy');
    stepFrames(10, 40);

    renderer.dispose();
  } finally {
    (globalThis as unknown as Record<string, unknown>).window = prevWin;
    (globalThis as unknown as Record<string, unknown>).document = prevDoc;
  }
});

test('createPetRenderer draws lantern ground glow on the pet canvas following the lead pet even under perf-relief', () => {
  const prevWin = (globalThis as unknown as Record<string, unknown>).window;
  const prevDoc = (globalThis as unknown as Record<string, unknown>).document;

  const frameEvents: Array<
    | { kind: 'ground_glow'; x: number; y: number; rx: number; ry: number; startAngle: number; endAngle: number }
    | { kind: 'fill_rect' }
  > = [];

  const makeMockEl = (width: number, recordCanvas = false) => ({
    clientWidth: width,
    width: 0,
    height: 0,
    attrs: new Map<string, string>(),
    style: {
      display: '',
      transform: '',
      width: '',
      height: '',
      setProperty() {},
    },
    setAttribute(k: string, v: string) {
      this.attrs.set(k, String(v));
    },
    getBoundingClientRect() {
      return { left: 0, top: 600, width, height: 80 };
    },
    getContext() {
      return {
        setTransform() {},
        clearRect() {
          if (recordCanvas) frameEvents.length = 0;
        },
        save() {},
        restore() {},
        translate() {},
        scale() {},
        fillRect() {
          if (recordCanvas) frameEvents.push({ kind: 'fill_rect' });
        },
        strokeRect() {},
        fillText() {},
        beginPath() {},
        arc() {},
        ellipse(x: number, y: number, rx: number, ry: number, _rot: number, startAngle: number, endAngle: number) {
          if (recordCanvas && rx === 26 && ry === 12) {
            frameEvents.push({ kind: 'ground_glow', x, y, rx, ry, startAngle, endAngle });
          }
        },
        moveTo() {},
        lineTo() {},
        quadraticCurveTo() {},
        bezierCurveTo() {},
        closePath() {},
        fill() {},
        stroke() {},
        rotate() {},
        createRadialGradient() {
          return { addColorStop() {} };
        },
        imageSmoothingEnabled: false,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        globalAlpha: 1,
        font: '',
      };
    },
  });

  let simNow = performance.now();
  let nextTimerId = 1;
  const virtualTimers = new Map<number, { dueAt: number; fn: () => void }>();
  let nextRafId = 1;
  const rafQueue = new Map<number, (ts: number) => void>();

  const fakeWin = {
    devicePixelRatio: 1,
    setTimeout(fn: () => void, ms: number) {
      const id = nextTimerId;
      nextTimerId += 1;
      virtualTimers.set(id, { dueAt: simNow + Math.max(0, ms), fn });
      return id;
    },
    clearTimeout(id: number) {
      virtualTimers.delete(id);
    },
    requestAnimationFrame(cb: (ts: number) => void) {
      const id = nextRafId;
      nextRafId += 1;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number) {
      rafQueue.delete(id);
    },
    matchMedia() {
      return { matches: false };
    },
  };

  const stepFrames = (count: number, dtMs = 40) => {
    for (let i = 0; i < count; i += 1) {
      simNow += dtMs;
      for (const [id, entry] of Array.from(virtualTimers.entries())) {
        if (entry.dueAt <= simNow) {
          virtualTimers.delete(id);
          entry.fn();
        }
      }
      const pending = Array.from(rafQueue.entries());
      rafQueue.clear();
      for (const [, cb] of pending) {
        cb(simNow);
      }
    }
  };

  try {
    (globalThis as unknown as Record<string, unknown>).window = fakeWin;
    (globalThis as unknown as Record<string, unknown>).document = {
      hidden: false,
      documentElement: {
        getAttribute() {
          return null;
        },
      },
    };

    const stageEl = makeMockEl(720);
    const trackEl = makeMockEl(720);
    const canvas = makeMockEl(720, true);
    const hitboxes = [makeMockEl(42), makeMockEl(42), makeMockEl(42)] as const;

    const walkCfg = {
      ...DEFAULT_PET_CONFIG,
      enabled: true,
      motion: 'walk' as const,
      companions: 'trio' as const,
    };
    const idleState = derivePetState(baseSignalInput({ config: walkCfg }));
    const renderer = createPetRenderer(
      {
        stageEl: stageEl as unknown as HTMLElement,
        trackEl: trackEl as unknown as HTMLElement,
        hitboxes: hitboxes as unknown as readonly [HTMLElement, HTMLElement, HTMLElement],
        canvas: canvas as unknown as HTMLCanvasElement,
      },
      walkCfg,
      'dark',
      idleState
    );

    renderer.setAmbientLink({
      theme: 'lantern',
      headPetalUntil: [0, 0, 0],
      fireflyTarget: null,
    });
    stepFrames(15, 50);

    const initialLead = renderer.getLiveActors()[0];
    const initialGlowIdx = frameEvents.findIndex((e) => e.kind === 'ground_glow');
    const firstFillIdx = frameEvents.findIndex((e) => e.kind === 'fill_rect');
    assert.ok(initialGlowIdx >= 0, 'lantern ground glow should be drawn on the pet canvas');
    assert.ok(
      firstFillIdx > initialGlowIdx,
      'lantern ground glow should render behind pet pixel sprites'
    );
    const initialGlow = frameEvents[initialGlowIdx];
    assert.equal(initialGlow.kind, 'ground_glow');
    assert.ok(
      Math.abs(initialGlow.x - (initialLead.x + initialLead.facing * 16)) < 2,
      `initial glow x (${initialGlow.x}) should match lead pet lantern offset (${initialLead.x + initialLead.facing * 16})`
    );
    assert.ok(
      initialGlow.y - initialGlow.ry >= 0 && initialGlow.y <= 93,
      `ground glow (${initialGlow.y} - ${initialGlow.ry} .. ${initialGlow.y}) must stay strictly above composer top border (93)`
    );
    assert.equal(initialGlow.startAngle, Math.PI);
    assert.equal(initialGlow.endAngle, Math.PI * 2);

    // Drag lead pet far to the left under perf-relief: ground glow must follow instead of freezing on the right
    renderer.startDrag(0, initialLead.x, 580);
    renderer.moveDrag(150, 580);
    renderer.endDrag();
    stepFrames(60, 50);

    const movedLead = renderer.getLiveActors()[0];
    assert.ok(movedLead.x < 320, `expected lead pet on the left side, got x=${movedLead.x}`);
    const movedGlow = frameEvents.find((e) => e.kind === 'ground_glow');
    assert.ok(movedGlow && movedGlow.kind === 'ground_glow', 'glow should still render after moving');
    assert.ok(
      Math.abs(movedGlow.x - (movedLead.x + movedLead.facing * 16)) < 2,
      `moved glow x (${movedGlow.x}) must follow lead pet (${movedLead.x + movedLead.facing * 16})`
    );

    // Switching through newly linked themes (christmas, cyber, stardust, aurora, bubbles) renders props cleanly
    for (const nextTheme of ['christmas', 'cyber', 'stardust', 'aurora', 'bubbles'] as const) {
      renderer.setAmbientLink({
        theme: nextTheme,
        headPetalUntil: [0, 0, 0],
        fireflyTarget: null,
      });
      stepFrames(1, 50);
      assert.equal(
        frameEvents.some((e) => e.kind === 'ground_glow'),
        false,
        `${nextTheme} must render its own prop without leaking lantern ground glow`
      );
      assert.ok(
        frameEvents.some((e) => e.kind === 'fill_rect'),
        `${nextTheme} must render pet sprite and ambient prop cleanly`
      );
    }

    // Clearing or switching theme removes the lantern ground glow immediately
    renderer.setAmbientLink({
      theme: 'winter',
      headPetalUntil: [0, 0, 0],
      fireflyTarget: null,
    });
    assert.equal(
      frameEvents.some((e) => e.kind === 'ground_glow'),
      false,
      'switching away from lantern theme must stop drawing lantern ground glow'
    );

    renderer.setAmbientLink(null);
    assert.equal(
      frameEvents.some((e) => e.kind === 'ground_glow'),
      false,
      'clearing ambient link must stop drawing lantern ground glow'
    );

    renderer.dispose();
  } finally {
    (globalThis as unknown as Record<string, unknown>).window = prevWin;
    (globalThis as unknown as Record<string, unknown>).document = prevDoc;
  }
});

test('createPetRenderer avoids prop overlap during work, renders pure-pixel particles, chases ambient targets, and supports chomp/toss/pat escalation', () => {
  const prevWin = (globalThis as unknown as Record<string, unknown>).window;
  const prevDoc = (globalThis as unknown as Record<string, unknown>).document;

  let fillTextCalls = 0;
  let lastGroundGlowX: number | null = null;
  let arcCalls = 0;

  const makeMockEl = (width: number, recordCanvas = false) => ({
    clientWidth: width,
    width: 0,
    height: 0,
    attrs: new Map<string, string>(),
    style: {
      display: '',
      transform: '',
      width: '',
      height: '',
      setProperty() {},
    },
    setAttribute(k: string, v: string) {
      this.attrs.set(k, String(v));
    },
    getBoundingClientRect() {
      return { left: 0, top: 600, width, height: 80 };
    },
    getContext() {
      return {
        setTransform() {},
        clearRect() {
          if (recordCanvas) lastGroundGlowX = null;
        },
        save() {},
        restore() {},
        translate() {},
        scale() {},
        fillRect() {},
        strokeRect() {},
        fillText() {
          if (recordCanvas) fillTextCalls += 1;
        },
        beginPath() {},
        arc() {
          if (recordCanvas) arcCalls += 1;
        },
        ellipse(x: number, _y: number, rx: number, ry: number) {
          if (recordCanvas && rx === 26 && ry === 12) lastGroundGlowX = x;
        },
        moveTo() {},
        lineTo() {},
        quadraticCurveTo() {},
        bezierCurveTo() {},
        closePath() {},
        fill() {},
        stroke() {},
        rotate() {},
        createRadialGradient() {
          return { addColorStop() {} };
        },
        imageSmoothingEnabled: false,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        globalAlpha: 1,
        font: '',
      };
    },
  });

  let simNow = performance.now();
  let nextTimerId = 1;
  const virtualTimers = new Map<number, { dueAt: number; fn: () => void }>();
  let nextRafId = 1;
  const rafQueue = new Map<number, (ts: number) => void>();

  const fakeWin = {
    devicePixelRatio: 1,
    setTimeout(fn: () => void, ms: number) {
      const id = nextTimerId;
      nextTimerId += 1;
      virtualTimers.set(id, { dueAt: simNow + Math.max(0, ms), fn });
      return id;
    },
    clearTimeout(id: number) {
      virtualTimers.delete(id);
    },
    requestAnimationFrame(cb: (ts: number) => void) {
      const id = nextRafId;
      nextRafId += 1;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number) {
      rafQueue.delete(id);
    },
    matchMedia() {
      return { matches: false };
    },
  };

  const stepFrames = (count: number, dtMs = 35) => {
    for (let i = 0; i < count; i += 1) {
      simNow += dtMs;
      for (const [id, entry] of Array.from(virtualTimers.entries())) {
        if (entry.dueAt <= simNow) {
          virtualTimers.delete(id);
          entry.fn();
        }
      }
      const pending = Array.from(rafQueue.entries());
      rafQueue.clear();
      for (const [, cb] of pending) {
        cb(simNow);
      }
    }
  };

  const events: Array<{ type: string }> = [];

  try {
    (globalThis as unknown as Record<string, unknown>).window = fakeWin;
    (globalThis as unknown as Record<string, unknown>).document = { hidden: false };

    const stageEl = makeMockEl(720);
    const trackEl = makeMockEl(720);
    const canvas = makeMockEl(720, true);
    const hitboxes = [makeMockEl(42), makeMockEl(42), makeMockEl(42)] as const;

    const walkCfg = {
      ...DEFAULT_PET_CONFIG,
      enabled: true,
      motion: 'walk' as const,
      companions: 'trio' as const,
    };
    const idleState = derivePetState(baseSignalInput({ config: walkCfg }));
    const renderer = createPetRenderer(
      {
        stageEl: stageEl as unknown as HTMLElement,
        trackEl: trackEl as unknown as HTMLElement,
        hitboxes: hitboxes as unknown as readonly [HTMLElement, HTMLElement, HTMLElement],
        canvas: canvas as unknown as HTMLCanvasElement,
        onEvent: (ev) => events.push({ type: ev.type }),
      },
      walkCfg,
      'dark',
      idleState
    );

    // 1. All 13 ambient themes render pure-pixel accessories with zero smooth arc/fillText calls
    const allThemes = [
      'winter',
      'rain',
      'sakura',
      'ginkgo',
      'fireflies',
      'christmas',
      'lantern',
      'cyber',
      'stardust',
      'aurora',
      'coffee',
      'bubbles',
      'osmanthus',
    ] as const;
    for (const theme of allThemes) {
      renderer.setAmbientLink({
        theme,
        headPetalUntil: [simNow + 4_000, simNow + 4_000, simNow + 4_000],
        fireflyTarget: theme === 'fireflies' ? { x: 420, y: 24 } : null,
        bubbleTarget: theme === 'bubbles' ? { x: 420, y: 24 } : null,
      });
      stepFrames(2, 35);
    }
    assert.equal(arcCalls, 0, 'pure-pixel ambient accessories should not draw smooth arc curves');

    // 2. Work-prop avoidance: lantern moves to opposite side of tool_edit keyboard so props never collide
    renderer.setAmbientLink({
      theme: 'lantern',
      headPetalUntil: [0, 0, 0],
      fireflyTarget: null,
    });
    const editState = derivePetState(
      baseSignalInput({
        config: walkCfg,
        isComposerRunning: true,
        agentSignals: {
          activeToolMood: 'tool_edit',
          activeToolName: 'edit_file',
          plannerStreamingText: false,
          hasWaitingStep: false,
          hasActiveStep: true,
          backgroundTasks: 0,
        },
      })
    );
    renderer.setDerivedState(editState, null);
    stepFrames(70, 35);
    const editLead = renderer.getLiveActors()[0];
    assert.ok(lastGroundGlowX !== null, 'lantern ground glow should still render during tool_edit');
    // Work dir faces left (-1) on the right side, so lantern should flip to +1 (right/back side)
    assert.ok(
      lastGroundGlowX > editLead.x,
      `lantern glow (${lastGroundGlowX}) should sit on the back side opposite the tool_edit keyboard (lead x=${editLead.x})`
    );
    assert.equal(fillTextCalls, 0, 'code/zzz particles must render as crisp pixel glyphs without fillText');

    // 3. Thinking formation keeps >= 40px gap between lead and cat
    const thinkingState = derivePetState(
      baseSignalInput({ config: walkCfg, isComposerRunning: true })
    );
    renderer.setDerivedState(thinkingState, null);
    stepFrames(90, 35);
    const thinkActors = renderer.getLiveActors();
    assert.ok(
      Math.abs(thinkActors[0].x - thinkActors[1].x) >= 38,
      `thinking spacing between lead and cat should prevent prop overlap, got ${Math.abs(thinkActors[0].x - thinkActors[1].x)}`
    );

    // 4. Return to idle -> snack chomp phase keeps toy visible briefly while munching, then clears
    renderer.setDerivedState(idleState, null);
    renderer.setAmbientLink(null);
    const leadNowX = renderer.getActorX(0);
    renderer.spawnToy('fish', leadNowX);
    stepFrames(25, 35);
    assert.ok(events.some((e) => e.type === 'food_win'), 'expected food_win event for fish snack');
    assert.equal(renderer.hasActiveToy(), true, 'winner should hold fish during the chomp animation');
    stepFrames(45, 35);
    assert.equal(renderer.hasActiveToy(), false, 'fish should disappear cleanly after chomp finishes');

    // 5. Escalating pat combo levels (1 -> 3 spin -> 5 party)
    const tapActor = () => {
      const x = renderer.getActorX(0);
      renderer.startDrag(0, x, 580);
      return renderer.endDrag();
    };
    assert.equal(tapActor().patLevel, 1);
    assert.equal(tapActor().patLevel, 1);
    assert.equal(tapActor().patLevel, 2);
    assert.equal(tapActor().patLevel, 2);
    const fifth = tapActor();
    assert.equal(fifth.patLevel, 3);
    assert.equal(fifth.comboTriggered, true);

    // 6. Skit with physical parabolic prop tossing (pass_pot) runs cleanly
    const passPot = PET_SKITS.find((s) => s.id === 'pass_pot')!;
    const lines: string[] = [];
    assert.equal(
      renderer.playSkit(passPot, 'zh', (_actor, line) => lines.push(line)),
      true
    );
    stepFrames(320, 35);
    assert.ok(lines.length >= 4, `expected pass_pot dialogue lines, got ${lines.length}`);
    assert.equal(fillTextCalls, 0, 'pure-pixel particles must never fall back to fillText');

    renderer.dispose();
  } finally {
    (globalThis as unknown as Record<string, unknown>).window = prevWin;
    (globalThis as unknown as Record<string, unknown>).document = prevDoc;
  }
});

test('mountPet drag lifecycle releases cleanly on window pointerup, buttons=0 move, lostpointercapture, blur, hidden, contextmenu, Escape, and config shrink', () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevHtmlEl = globalThis.HTMLElement;
  const prevMo = globalThis.MutationObserver;
  const prevRo = globalThis.ResizeObserver;
  const prevIo = globalThis.IntersectionObserver;

  type Listener = (e: Record<string, unknown>) => void;
  const createEventHub = () => {
    const map = new Map<string, Set<Listener>>();
    return {
      map,
      add(type: string, fn: Listener) {
        let set = map.get(type);
        if (!set) {
          set = new Set();
          map.set(type, set);
        }
        set.add(fn);
      },
      remove(type: string, fn: Listener) {
        map.get(type)?.delete(fn);
      },
      emit(type: string, ev: Record<string, unknown> = {}) {
        const list = Array.from(map.get(type) ?? []);
        for (const fn of list) fn(ev);
      },
      count(type: string) {
        return map.get(type)?.size ?? 0;
      },
    };
  };

  class DragMiniEl {
    tagName: string;
    id = '';
    className = '';
    classList = {
      contains: (c: string) => this.className.split(/\s+/).includes(c),
    };
    textContent = '';
    style: Record<string, string> = {};
    attrs = new Map<string, string>();
    children: DragMiniEl[] = [];
    parentElement: DragMiniEl | null = null;
    events = createEventHub();
    capturedPointers = new Set<number>();
    width = 0;
    height = 0;
    clientWidth = 720;
    rect = { left: 100, top: 600, width: 720, height: 110, right: 820, bottom: 710 };
    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }
    get isConnected(): boolean {
      let cur: DragMiniEl | null = this;
      while (cur) {
        if (cur === body) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    get previousElementSibling(): DragMiniEl | null {
      if (!this.parentElement) return null;
      const idx = this.parentElement.children.indexOf(this);
      return idx > 0 ? this.parentElement.children[idx - 1] : null;
    }
    appendChild(child: DragMiniEl) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    append(...nodes: DragMiniEl[]) {
      for (const n of nodes) this.appendChild(n);
    }
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    setAttribute(k: string, v: string) {
      this.attrs.set(k, v);
    }
    getAttribute(k: string) {
      return this.attrs.get(k) ?? null;
    }
    removeAttribute(k: string) {
      this.attrs.delete(k);
    }
    addEventListener(type: string, fn: Listener) {
      this.events.add(type, fn);
    }
    removeEventListener(type: string, fn: Listener) {
      this.events.remove(type, fn);
    }
    setPointerCapture(pid: number) {
      this.capturedPointers.add(pid);
    }
    hasPointerCapture(pid: number) {
      return this.capturedPointers.has(pid);
    }
    releasePointerCapture(pid: number) {
      this.capturedPointers.delete(pid);
    }
    getBoundingClientRect() {
      return this.rect;
    }
    getContext() {
      return {
        setTransform() {},
        clearRect() {},
        fillRect() {},
        strokeRect() {},
        fillText() {},
        save() {},
        restore() {},
        translate() {},
        scale() {},
        rotate() {},
        beginPath() {},
        arc() {},
        fill() {},
        stroke() {},
        moveTo() {},
        lineTo() {},
        quadraticCurveTo() {},
        bezierCurveTo() {},
        closePath() {},
        ellipse() {},
        createLinearGradient() {
          return { addColorStop() {} };
        },
        createRadialGradient() {
          return { addColorStop() {} };
        },
      };
    }
    matches(sel: string): boolean {
      const parts = sel.split(',').map((s) => s.trim());
      for (const p of parts) {
        if (p === '.surface-composer' && this.className.includes('surface-composer')) return true;
        if (p === '[data-testid="agent-input-box"]' && this.attrs.get('data-testid') === 'agent-input-box') return true;
      }
      return false;
    }
    closest(sel: string): DragMiniEl | null {
      let cur: DragMiniEl | null = this;
      while (cur) {
        if (cur.matches(sel)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelector(sel: string): DragMiniEl | null {
      for (const ch of this.children) {
        if (ch.matches(sel)) return ch;
        const deep = ch.querySelector(sel);
        if (deep) return deep;
      }
      return null;
    }
    querySelectorAll(sel: string): DragMiniEl[] {
      const out: DragMiniEl[] = [];
      const walk = (node: DragMiniEl) => {
        for (const ch of node.children) {
          if (ch.matches(sel)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    contains(target: unknown): boolean {
      if (target === this) return true;
      return this.children.some((ch) => ch.contains(target));
    }
  }

  const body = new DragMiniEl('body');
  const docElem = new DragMiniEl('html');
  const surface = new DragMiniEl('div');
  surface.className = 'surface-composer';
  const box = new DragMiniEl('div');
  box.setAttribute('data-testid', 'agent-input-box');
  box.appendChild(surface);
  body.appendChild(box);

  const findById = (root: DragMiniEl, id: string): DragMiniEl | null => {
    if (root.id === id) return root;
    for (const ch of root.children) {
      const hit = findById(ch, id);
      if (hit) return hit;
    }
    return null;
  };

  const winEvents = createEventHub();
  const docEvents = createEventHub();
  const timers = new Set<ReturnType<typeof setTimeout>>();

  const fakeWin = {
    devicePixelRatio: 2,
    innerWidth: 1440,
    innerHeight: 900,
    location: { pathname: '/' },
    setTimeout(fn: () => void, ms: number) {
      const id = setTimeout(() => {
        timers.delete(id);
        fn();
      }, ms);
      timers.add(id);
      return id as unknown as number;
    },
    clearTimeout(id: number) {
      timers.delete(id as unknown as ReturnType<typeof setTimeout>);
      clearTimeout(id);
    },
    requestAnimationFrame() {
      return 1;
    },
    cancelAnimationFrame() {},
    addEventListener(type: string, fn: Listener) {
      winEvents.add(type, fn);
    },
    removeEventListener(type: string, fn: Listener) {
      winEvents.remove(type, fn);
    },
    matchMedia() {
      return { matches: false };
    },
  };

  const fakeDoc = {
    body,
    documentElement: docElem,
    hidden: false,
    activeElement: null,
    createElement: (tag: string) => new DragMiniEl(tag),
    getElementById: (id: string) => findById(body, id),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener(type: string, fn: Listener) {
      docEvents.add(type, fn);
    },
    removeEventListener(type: string, fn: Listener) {
      docEvents.remove(type, fn);
    },
  };

  try {
    (globalThis as unknown as Record<string, unknown>).window = fakeWin;
    (globalThis as unknown as Record<string, unknown>).HTMLElement = DragMiniEl;
    (globalThis as unknown as Record<string, unknown>).document = fakeDoc;
    (globalThis as unknown as Record<string, unknown>).MutationObserver = undefined;
    (globalThis as unknown as Record<string, unknown>).ResizeObserver = undefined;
    (globalThis as unknown as Record<string, unknown>).IntersectionObserver = undefined;

    const handle = mountPet(normalizeConfig({ pet: { enabled: true, companions: 'trio', interact: true } }));
    const stage = findById(body, PET_STAGE_ID);
    assert.ok(stage);
    const track = stage.children.find((ch) => ch.className === 'agt-pet-track')!;
    const hitboxes = track.children.filter((ch) => ch.className === 'agt-pet-hitbox');
    assert.equal(hitboxes.length, 3);

    const beginDrag = (actorIdx: 0 | 1 | 2, pid: number) => {
      const hb = hitboxes[actorIdx];
      hb.events.emit('pointerdown', {
        button: 0,
        pointerId: pid,
        clientX: 240,
        clientY: 580,
        preventDefault() {},
        stopPropagation() {},
      });
      assert.equal(hb.getAttribute('data-dragging'), 'true');
      assert.equal(winEvents.count('pointerup'), 1);
      winEvents.emit('pointermove', {
        pointerId: pid,
        pointerType: 'mouse',
        buttons: 1,
        clientX: 280,
        clientY: 540,
      });
      return hb;
    };

    const assertDragCleared = (hb: DragMiniEl, label: string) => {
      assert.equal(hb.getAttribute('data-dragging'), 'false', `${label}: data-dragging must reset to false`);
      assert.equal(winEvents.count('pointermove'), 0, `${label}: window pointermove must detach`);
      assert.equal(winEvents.count('pointerup'), 0, `${label}: window pointerup must detach`);
      assert.equal(winEvents.count('pointercancel'), 0, `${label}: window pointercancel must detach`);
      assert.equal(winEvents.count('mouseup'), 0, `${label}: window mouseup must detach`);
      assert.equal(hb.capturedPointers.size, 0, `${label}: pointer capture must release`);
    };

    // 1. Normal window capture pointerup releases drag
    const hb0 = beginDrag(0, 11);
    winEvents.emit('pointerup', { pointerId: 11, button: 0 });
    assertDragCleared(hb0, 'window pointerup');

    // 2. Mouse released outside window -> first pointermove with buttons === 0 releases drag
    beginDrag(0, 12);
    winEvents.emit('pointermove', {
      pointerId: 12,
      pointerType: 'mouse',
      buttons: 0,
      clientX: 300,
      clientY: 540,
    });
    assertDragCleared(hb0, 'pointermove buttons=0');

    // 3. Pointer capture revoked unexpectedly -> lostpointercapture releases drag
    beginDrag(0, 13);
    hb0.capturedPointers.delete(13);
    hb0.events.emit('lostpointercapture', { pointerId: 13 });
    assertDragCleared(hb0, 'lostpointercapture');

    // 4. Window blur releases drag
    beginDrag(0, 14);
    winEvents.emit('blur', {});
    assertDragCleared(hb0, 'window blur');

    // 5. Document hidden releases drag
    beginDrag(0, 15);
    fakeDoc.hidden = true;
    docEvents.emit('visibilitychange', {});
    fakeDoc.hidden = false;
    docEvents.emit('visibilitychange', {});
    assertDragCleared(hb0, 'visibilitychange hidden');

    // 6. Right-click contextmenu while dragging releases drag cleanly
    beginDrag(0, 16);
    hb0.events.emit('contextmenu', {
      clientX: 280,
      clientY: 540,
      preventDefault() {},
      stopPropagation() {},
    });
    assertDragCleared(hb0, 'contextmenu');

    // 7. Escape key releases drag
    beginDrag(0, 17);
    docEvents.emit('keydown', { key: 'Escape' });
    assertDragCleared(hb0, 'Escape key');

    // 8. Companion count shrinking while dragging actor 1 releases drag cleanly
    const hb1 = beginDrag(1, 18);
    handle.setConfig({ ...DEFAULT_PET_CONFIG, enabled: true, companions: 'solo', interact: true });
    assertDragCleared(hb1, 'companions shrink');

    handle.dispose();
  } finally {
    for (const id of timers) clearTimeout(id);
    (globalThis as unknown as Record<string, unknown>).window = prevWin;
    (globalThis as unknown as Record<string, unknown>).document = prevDoc;
    (globalThis as unknown as Record<string, unknown>).HTMLElement = prevHtmlEl;
    (globalThis as unknown as Record<string, unknown>).MutationObserver = prevMo;
    (globalThis as unknown as Record<string, unknown>).ResizeObserver = prevRo;
    (globalThis as unknown as Record<string, unknown>).IntersectionObserver = prevIo;
  }
});

test('createPetRenderer never strands a dragged actor mid-air on overlapping startDrag, obstruction, visibility loss, cancel, or reduced motion', () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevPerf = globalThis.performance;

  let reducedMotion = false;
  let nowMs = 10_000;
  let rafQueue: Array<(t: number) => void> = [];
  const nextFrame = (stepMs = 34) => {
    nowMs += stepMs;
    const batch = rafQueue;
    rafQueue = [];
    for (const cb of batch) cb(nowMs);
  };
  const stepFrames = (n: number, stepMs = 34) => {
    for (let i = 0; i < n; i += 1) nextFrame(stepMs);
  };

  try {
    (globalThis as unknown as Record<string, unknown>).performance = { now: () => nowMs };
    (globalThis as unknown as Record<string, unknown>).window = {
      devicePixelRatio: 1,
      setTimeout: (fn: () => void) => {
        rafQueue.push(() => fn());
        return 1;
      },
      clearTimeout() {},
      requestAnimationFrame(cb: (t: number) => void) {
        rafQueue.push(cb);
        return rafQueue.length;
      },
      cancelAnimationFrame() {},
      matchMedia: () => ({
        get matches() {
          return reducedMotion;
        },
      }),
    };
    (globalThis as unknown as Record<string, unknown>).document = { hidden: false };

    const stageEl = {
      clientWidth: 640,
      style: {} as Record<string, string>,
      setAttribute() {},
      getBoundingClientRect: () => ({ left: 0, top: 500, width: 640, height: 104 }),
    } as unknown as HTMLElement;
    const trackEl = {
      clientWidth: 640,
      style: {} as Record<string, string>,
      setAttribute() {},
      getBoundingClientRect: () => ({ left: 0, top: 500, width: 640, height: 104 }),
    } as unknown as HTMLElement;
    const canvas = {
      clientWidth: 640,
      width: 640,
      height: 104,
      style: {} as Record<string, string>,
      getContext: () => ({
        setTransform() {},
        clearRect() {},
        fillRect() {},
        strokeRect() {},
        fillText() {},
        save() {},
        restore() {},
        translate() {},
        scale() {},
        rotate() {},
        beginPath() {},
        arc() {},
        fill() {},
        stroke() {},
        moveTo() {},
        lineTo() {},
        quadraticCurveTo() {},
        bezierCurveTo() {},
        closePath() {},
        ellipse() {},
        createLinearGradient: () => ({ addColorStop() {} }),
        createRadialGradient: () => ({ addColorStop() {} }),
      }),
    } as unknown as HTMLCanvasElement;
    const mkHb = () => ({ style: {} as Record<string, string>, setAttribute() {} }) as unknown as HTMLElement;

    const dragCfg = { ...DEFAULT_PET_CONFIG, enabled: true, companions: 'trio' as const, motion: 'walk' as const, interact: true };
    const renderer = createPetRenderer(
      {
        stageEl,
        trackEl,
        canvas,
        hitboxes: [mkHb(), mkHb(), mkHb()],
      },
      dragCfg,
      'dark',
      derivePetState(baseSignalInput({ config: dragCfg }))
    );

    // 1. Overlapping startDrag on actor 1 while actor 0 is lifted must release actor 0 so gravity drops it
    const a0Start = renderer.getActorX(0);
    renderer.startDrag(0, a0Start, 580);
    renderer.moveDrag(a0Start + 40, 535);
    assert.ok(renderer.getLiveActors()[0].y > 20, 'actor 0 should be lifted mid-air');

    const a1Start = renderer.getActorX(1);
    renderer.startDrag(1, a1Start, 580);
    renderer.endDrag(true);
    stepFrames(60, 34);
    assert.equal(renderer.getLiveActors()[0].y, 0, 'actor 0 must drop to ground instead of freezing mid-air');

    // 2. Obstruction during active drag drops actor cleanly
    renderer.startDrag(1, renderer.getActorX(1), 580);
    renderer.moveDrag(renderer.getActorX(1) + 30, 530);
    assert.ok(renderer.getLiveActors()[1].y > 20);
    renderer.setObstructed(true);
    stepFrames(60, 34);
    assert.equal(renderer.getLiveActors()[1].y, 0, 'obstructed actor must fall to ground');
    renderer.setObstructed(false);

    // 3. Visibility loss drops actor immediately to ground
    renderer.startDrag(0, renderer.getActorX(0), 580);
    renderer.moveDrag(renderer.getActorX(0) + 30, 530);
    assert.ok(renderer.getLiveActors()[0].y > 20);
    renderer.setVisible(false);
    assert.equal(renderer.getLiveActors()[0].y, 0, 'hidden stage must ground dragged actor immediately');
    renderer.setVisible(true);

    // 4. Cancel without drag movement must not trigger a fake pat
    renderer.startDrag(0, renderer.getActorX(0), 580);
    const cancelRes = renderer.endDrag(true);
    assert.equal(cancelRes.dragged, false);
    assert.equal(cancelRes.wokeUp, false);
    assert.equal(cancelRes.comboTriggered, false);
    assert.equal(cancelRes.patLevel, undefined);

    // 5. Reduced motion drag release lands actor immediately at y=0
    reducedMotion = true;
    renderer.startDrag(0, renderer.getActorX(0), 580);
    renderer.moveDrag(renderer.getActorX(0) + 30, 530);
    assert.ok(renderer.getLiveActors()[0].y > 20);
    const rmRes = renderer.endDrag();
    assert.equal(rmRes.dragged, true);
    assert.equal(renderer.getLiveActors()[0].y, 0, 'reduced-motion release must ground actor immediately');

    renderer.dispose();
  } finally {
    (globalThis as unknown as Record<string, unknown>).window = prevWin;
    (globalThis as unknown as Record<string, unknown>).document = prevDoc;
    (globalThis as unknown as Record<string, unknown>).performance = prevPerf;
  }
});

test('readPetAtlasBase64 serves verified WebP atlas with unchanged hash short-circuit', () => {
  const first = readPetAtlasBase64();
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.mimeType, 'image/webp');
  assert.equal(first.hash, PET_ATLAS_HASH);
  assert.ok(typeof first.base64 === 'string' && first.base64.length > 1_000);
  const raw = Buffer.from(first.base64, 'base64');
  assert.equal(raw.subarray(0, 4).toString('ascii'), 'RIFF');
  assert.equal(raw.subarray(8, 12).toString('ascii'), 'WEBP');

  const second = readPetAtlasBase64(first.hash);
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.unchanged, true);
  assert.equal(second.hash, first.hash);
  assert.equal(second.base64, undefined);

  // Disk resolution works both from dist/daemon.mjs and src/node/features/pet-atlas.ts
  const rootDir = process.cwd();
  const fromDist = resolvePetAtlasDiskPath(path.join(rootDir, 'dist'));
  const fromSrc = resolvePetAtlasDiskPath(path.join(rootDir, 'src', 'node', 'features'));
  assert.equal(fromDist, path.join(rootDir, 'assets', 'pet', 'pet-atlas.webp'));
  assert.equal(fromSrc, path.join(rootDir, 'assets', 'pet', 'pet-atlas.webp'));

  // Dev disk override reflects live file updates without stale hash reuse
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-pet-atlas-'));
  try {
    const tmpAtlas = path.join(tmpDir, 'pet-atlas.webp');
    fs.writeFileSync(tmpAtlas, Buffer.from('RIFF0000WEBPv1'));
    const v1 = readPetAtlasBase64(undefined, { devMode: true, diskPath: tmpAtlas });
    assert.equal(v1.ok, true);
    if (!v1.ok) return;
    fs.writeFileSync(tmpAtlas, Buffer.from('RIFF0000WEBPv2_updated'));
    const v2 = readPetAtlasBase64(v1.hash, { devMode: true, diskPath: tmpAtlas });
    assert.equal(v2.ok, true);
    if (!v2.ok) return;
    assert.notEqual(v2.unchanged, true);
    assert.notEqual(v2.hash, v1.hash);
    assert.equal(Buffer.from(v2.base64 || '', 'base64').toString('ascii'), 'RIFF0000WEBPv2_updated');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('ensurePetAtlasLoaded invalidates stale hot-reload caches, retries after decode failure, and falls back to createImageBitmap', async () => {
  const g = globalThis as unknown as Record<string, unknown>;
  const prevStore = g.__AGT_PET_ATLAS_STORE__;
  const prevSend = g[RPC_SEND_BINDING];
  const prevImage = g.Image;
  const prevBitmap = g.createImageBitmap;
  let disposeRpc: (() => void) | null = null;

  try {
    // 1. Seed stale pre-rig cache (missing bundle hash `e`) -> must NOT be exposed or reused
    const staleImg = { naturalWidth: 1024, naturalHeight: 832 } as unknown as HTMLImageElement;
    g.__AGT_PET_ATLAS_STORE__ = {
      a: { hash: 'old-v1-hash', url: 'data:image/webp;base64,AA==', img: staleImg },
      p: null,
      ls: new Set(),
    };
    assert.equal(getCachedPetAtlas(), null, 'stale bundle cache must not be returned');

    let subNotified = 0;
    const unsub = subscribePetAtlas(() => {
      subNotified += 1;
    });
    assert.equal(subNotified, 0, 'subscribePetAtlas must not immediately emit stale bundle cache');

    const sentExpectedHashes: Array<string | undefined> = [];
    const payload = readPetAtlasBase64();
    assert.equal(payload.ok, true);
    if (!payload.ok) return;

    g[RPC_SEND_BINDING] = (raw: string) => {
      const req = JSON.parse(raw) as { id: number; method: string; params?: { expectedHash?: string } };
      if (req.method === 'pet.getAtlas') {
        sentExpectedHashes.push(req.params?.expectedHash);
        const recv = g[RPC_RECV_CALLBACK] as ((env: unknown) => void) | undefined;
        queueMicrotask(() => recv?.({ id: req.id, ok: true, data: payload }));
      }
    };
    disposeRpc = mountRpc(null, null, true);

    // 2. Simulate CSP blocking both blob: and data: <img> while createImageBitmap is unavailable ->
    //    must return null WITHOUT poisoning cache so a later retry can succeed.
    class FailingImage {
      decoding = '';
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private _src = '';
      get src() {
        return this._src;
      }
      set src(v: string) {
        this._src = v;
        queueMicrotask(() => this.onerror?.());
      }
    }
    g.Image = FailingImage;
    g.createImageBitmap = undefined;

    const failed = await ensurePetAtlasLoaded();
    assert.equal(failed, null, 'decode failure must return null');
    assert.equal(getCachedPetAtlas(), null, 'decode failure must not poison cache');
    assert.equal(sentExpectedHashes[0], undefined, 'stale cache must not send stale expectedHash');

    // 3. With createImageBitmap available, retry succeeds via ImageBitmap fallback and notifies subscribers
    let closedCount = 0;
    const fakeBitmap = {
      width: 1024,
      height: 1344,
      close() {
        closedCount += 1;
      },
    };
    g.createImageBitmap = async () => fakeBitmap;

    const recovered = await ensurePetAtlasLoaded();
    assert.ok(recovered && recovered.img === fakeBitmap, 'retry should recover via createImageBitmap fallback');
    assert.equal(recovered.hash, PET_ATLAS_HASH);
    assert.equal(getCachedPetAtlas(), recovered);
    assert.equal(subNotified, 1);
    assert.equal(closedCount, 0);

    // 4. Subsequent call short-circuits cleanly without another RPC roundtrip
    const callCountBefore = sentExpectedHashes.length;
    const cachedAgain = await ensurePetAtlasLoaded();
    assert.equal(cachedAgain, recovered);
    assert.equal(sentExpectedHashes.length, callCountBefore);

    unsub();
  } finally {
    disposeRpc?.();
    g.__AGT_PET_ATLAS_STORE__ = prevStore;
    g[RPC_SEND_BINDING] = prevSend;
    g.Image = prevImage;
    g.createImageBitmap = prevBitmap;
  }
});

test('createPetRenderer draws storybook atlas characters and props when loaded, with clean pixel fallback', () => {
  const prevWin = globalThis.window;
  const prevDoc = globalThis.document;
  const prevPerf = globalThis.performance;

  let simNow = 10_000;
  const rafQueue: Array<(t: number) => void> = [];
  const drawCalls: Array<{
    img: unknown;
    sx: number;
    sy: number;
    sw: number;
    sh: number;
    dw: number;
    dh: number;
  }> = [];
  let fillRectCalls = 0;

  try {
    (globalThis as unknown as Record<string, unknown>).performance = { now: () => simNow };
    (globalThis as unknown as Record<string, unknown>).window = {
      devicePixelRatio: 2,
      matchMedia: () => ({ matches: false }),
      requestAnimationFrame: (cb: (t: number) => void) => {
        rafQueue.push(cb);
        return rafQueue.length;
      },
      cancelAnimationFrame: () => {},
      setTimeout: () => 1,
      clearTimeout: () => {},
    };
    (globalThis as unknown as Record<string, unknown>).document = {
      documentElement: { getAttribute: () => null },
      createElement: () => null,
    };

    const mockCtx = {
      globalAlpha: 1,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textBaseline: 'alphabetic',
      imageSmoothingEnabled: false,
      imageSmoothingQuality: 'low',
      setTransform() {},
      clearRect() {},
      save() {},
      restore() {},
      translate() {},
      scale() {},
      rotate() {},
      beginPath() {},
      closePath() {},
      arc() {},
      ellipse() {},
      clip() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      fill() {},
      stroke() {},
      strokeRect() {},
      roundRect() {},
      measureText: () => ({ width: 20 }),
      fillText() {},
      fillRect() {
        fillRectCalls += 1;
      },
      drawImage(
        img: unknown,
        sx: number,
        sy: number,
        sw: number,
        sh: number,
        _dx?: number,
        _dy?: number,
        dw?: number,
        dh?: number
      ) {
        if (dw !== undefined && dh !== undefined) {
          drawCalls.push({ img, sx, sy, sw, sh, dw, dh });
        }
      },
    };
    const mkHb = () =>
      ({
        style: {} as Record<string, string>,
        dataset: {} as Record<string, string>,
      }) as unknown as HTMLElement;
    const stageAttrs = new Map<string, string>();
    const stageEl = {
      clientWidth: 680,
      style: { setProperty() {} },
      setAttribute(k: string, v: string) {
        stageAttrs.set(k, v);
      },
      removeAttribute(k: string) {
        stageAttrs.delete(k);
      },
      getBoundingClientRect: () => ({ left: 0, top: 500, width: 680, height: 104 }),
    } as unknown as HTMLElement;
    const trackEl = { style: {} } as unknown as HTMLElement;
    const canvas = {
      width: 0,
      height: 0,
      style: {} as Record<string, string>,
      getContext: () => mockCtx,
    } as unknown as HTMLCanvasElement;

    const cfg = { ...DEFAULT_PET_CONFIG, enabled: true, preset: 'oat' as const, companions: 'trio' as const };
    const renderer = createPetRenderer(
      { stageEl, trackEl, canvas, hitboxes: [mkHb(), mkHb(), mkHb()] },
      cfg,
      'dark',
      derivePetState(baseSignalInput({ config: cfg }))
    );

    // Before atlas loads: falls back to pixel sprites via fillRect
    assert.ok(fillRectCalls > 0, 'pixel fallback should render before atlas image is attached');
    assert.equal(drawCalls.length, 0);

    // Attach mock storybook atlas image -> oat_cat uses 256px Live2D-Lite modular rig (9 part draws),
    // sidekicks use 128px atlas at 44px, and stage enables HQ image-rendering mode.
    const mockAtlas = { naturalWidth: 1024, naturalHeight: 1344 } as unknown as HTMLImageElement;
    drawCalls.length = 0;
    renderer.setAtlasImage(mockAtlas);
    assert.equal(stageAttrs.get('data-agt-pet-hq'), '1', 'atlas mode should enable HQ canvas rendering');

    const rigDraws = drawCalls.filter(
      (d) => d.img === mockAtlas && d.sw === PET_ATLAS_RIG_CELL && d.sy >= PET_ATLAS_RIG_Y
    );
    assert.equal(rigDraws.length, 9, 'oat_cat Live2D rig should draw 9 layered 256px parts (tail+4 legs+torso+2 ears+head)');

    const sidekickDraws = drawCalls.filter((d) => d.img === mockAtlas && d.sw === PET_ATLAS_CHAR_CELL);
    assert.equal(sidekickDraws.length, 2, 'sidekicks should draw from 128px atlas rows');
    assert.ok(
      sidekickDraws.some((d) => d.sy === 4 * PET_ATLAS_CHAR_CELL && d.dw === 44),
      'mini_cat sidekick should draw row 4 at 44px'
    );
    assert.ok(
      sidekickDraws.some((d) => d.sy === 5 * PET_ATLAS_CHAR_CELL && d.dw === 44),
      'mini_wisp sidekick should draw row 5 at 44px'
    );

    // Switching preset to clay renders lead via 128px atlas row 0 at 54px, and work pose uses col 5
    drawCalls.length = 0;
    renderer.setConfig({ ...cfg, preset: 'clay' });
    renderer.setAmbientLink({ theme: 'rain', headPetalUntil: [0, 0, 0], fireflyTarget: null });
    renderer.setDerivedState(
      derivePetState(
        baseSignalInput({
          config: { ...cfg, preset: 'clay' },
          isComposerRunning: true,
          agentSignals: {
            activeToolMood: 'tool_edit',
            activeToolName: 'edit_file',
            plannerStreamingText: false,
            hasWaitingStep: false,
            hasActiveStep: true,
            backgroundTasks: 0,
          },
        })
      ),
      null
    );
    renderer.spawnToy('yarn', 300);
    simNow += 20;
    const nextRaf = rafQueue.pop();
    nextRaf?.(simNow);
    const propDraws = drawCalls.filter(
      (d) => d.img === mockAtlas && d.sy === PET_ATLAS_PROP_Y && d.sw === PET_ATLAS_PROP_CELL
    );
    assert.ok(
      propDraws.some((d) => d.sx === 0 * PET_ATLAS_PROP_CELL),
      'rain theme should render umbrella prop from atlas'
    );
    assert.ok(
      propDraws.some((d) => d.sx === 5 * PET_ATLAS_PROP_CELL),
      'tool_edit mood should render keyboard prop from atlas'
    );
    assert.ok(
      propDraws.some((d) => d.sx === 3 * PET_ATLAS_PROP_CELL),
      'yarn toy should render yarn prop from atlas'
    );
    assert.ok(
      drawCalls.some((d) => d.img === mockAtlas && d.sy === 0 * PET_ATLAS_CHAR_CELL && d.sx === 5 * PET_ATLAS_CHAR_CELL && d.dw === 54),
      'clay lead pet during tool_edit should draw row 0 work pose col 5 at 54px'
    );

    // Older 1024x832 atlas lacking rig region gracefully falls back to 128px oat_cat row 1
    drawCalls.length = 0;
    const shortAtlas = { naturalWidth: 1024, naturalHeight: 832 } as unknown as HTMLImageElement;
    renderer.setConfig({ ...cfg, preset: 'oat' });
    renderer.setAtlasImage(shortAtlas);
    assert.equal(
      drawCalls.filter((d) => d.img === shortAtlas && d.sy >= PET_ATLAS_RIG_Y).length,
      0,
      'oat_cat must never draw out-of-bounds rig cells from an older 832px atlas'
    );
    assert.ok(
      drawCalls.some((d) => d.img === shortAtlas && d.sy === 1 * PET_ATLAS_CHAR_CELL && d.sw === PET_ATLAS_CHAR_CELL),
      'oat_cat should fall back to 128px row 1 when atlas height is below PET_ATLAS_H'
    );

    // ImageBitmap-shaped drawable (width/height without naturalHeight) triggers 9-part Live2D rig cleanly
    drawCalls.length = 0;
    const bitmapAtlas = { width: 1024, height: 1344, close() {} } as unknown as ImageBitmap;
    renderer.setAtlasImage(bitmapAtlas);
    assert.equal(
      drawCalls.filter((d) => d.img === bitmapAtlas && d.sw === PET_ATLAS_RIG_CELL && d.sy >= PET_ATLAS_RIG_Y).length,
      9,
      'ImageBitmap atlas drawable should render oat_cat Live2D rig'
    );

    // Clearing atlas cleanly removes HQ attribute and reverts back to pixel fallback
    drawCalls.length = 0;
    fillRectCalls = 0;
    renderer.setAtlasImage(null);
    assert.equal(stageAttrs.has('data-agt-pet-hq'), false);
    assert.equal(drawCalls.filter((d) => d.img === mockAtlas || d.img === bitmapAtlas).length, 0);
    assert.ok(fillRectCalls > 0);

    // Verify 60fps Live2D rig spring integration tracks gaze, advances gait while walking, and blends moods
    const rig = createPetRigState(1_000, 0);
    for (let step = 0; step < 30; step += 1) {
      updatePetRigState(rig, {
        dt: 1 / 60,
        tSec: 1 + step / 60,
        nowMs: 1_000 + step * 16.67,
        vx: 48,
        vy: 0,
        y: 0,
        squash: 0,
        flipX: false,
        expr: 'normal',
        sitPose: false,
        isDragged: false,
        isWorking: false,
        dizzy: false,
        alert: false,
        overclock: false,
        lookX: 0.9,
        lookY: -0.6,
        reducedMotion: false,
      });
    }
    assert.ok(rig.v[12] > 0.5, 'rig eyeX spring should smoothly track positive lookX');
    assert.ok(rig.v[14] < -0.3, 'rig eyeY spring should smoothly track negative lookY');
    assert.ok(rig.v[16] > 2.0, 'rig procedural gaitPhase should advance continuously while walking');
    assert.ok(rig.v[17] > 0.8, 'rig walkBlend should approach 1 during active walking');

    renderer.dispose();
  } finally {
    (globalThis as unknown as Record<string, unknown>).window = prevWin;
    (globalThis as unknown as Record<string, unknown>).document = prevDoc;
    (globalThis as unknown as Record<string, unknown>).performance = prevPerf;
  }
});
