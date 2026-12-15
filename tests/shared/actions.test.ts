import assert from 'node:assert/strict';
import test from 'node:test';
import {
  findComposerDirectSlashSubmitter,
  isProviderCompacting,
} from '../../src/runtime/host/adapter.ts';
import {
  executeQuickAction,
  SILENT_SLASH_COMPOSER_ATTR,
  SILENT_SLASH_ROOT_ATTR,
} from '../../src/runtime/host/executor.ts';
import {
  BUILTIN_ACTIONS,
  LOW_CONTEXT_CONFIRM_THRESHOLD_PCT,
  matchSlashOptionText,
  resolveQuickActions,
  type QuickActionDef,
  type QuickActionEnv,
} from '../../src/shared/features/actions.ts';
import type { ContextSnapshot } from '../../src/shared/features/context.ts';

function makeContext(overrides: Partial<ContextSnapshot> = {}): ContextSnapshot {
  const pct = overrides.pct ?? 42;
  return {
    usedTokens: overrides.usedTokens ?? Math.round((pct / 100) * 512_000),
    maxTokens: overrides.maxTokens ?? 512_000,
    remainingTokens: overrides.remainingTokens ?? Math.round(((100 - pct) / 100) * 512_000),
    pct,
    level: overrides.level ?? (pct >= 85 ? 'low' : pct >= 70 ? 'warn' : 'ok'),
    compacted: overrides.compacted ?? false,
    categories: overrides.categories ?? [],
    perf: overrides.perf ?? null,
  };
}

function makeEnv(overrides: Partial<QuickActionEnv> = {}): QuickActionEnv {
  return {
    context: makeContext(),
    hasComposer: true,
    hasEditor: true,
    hasDraft: false,
    isRunning: false,
    isCompacting: false,
    hasDomTarget: () => true,
    hasHostCommand: () => true,
    ...overrides,
  };
}

test('matchSlashOptionText matches exact slash command prefix without false positives', () => {
  assert.equal(matchSlashOptionText('compact Compact the conversation now', 'compact'), true);
  assert.equal(matchSlashOptionText('/compact', 'compact'), true);
  assert.equal(matchSlashOptionText('  COMPACT\nSummarize history', 'compact'), true);
  assert.equal(matchSlashOptionText('grill-me Interview me to align on a plan', 'grill-me'), true);
  assert.equal(matchSlashOptionText('compact-all Something else', 'compact'), false);
  assert.equal(matchSlashOptionText('plan Plan carefully', 'compact'), false);
  assert.equal(matchSlashOptionText('', 'compact'), false);
});

test('compact action hides cleanly in toolbar when unsupported, missing context, or freshly compacted', () => {
  assert.equal(
    resolveQuickActions(BUILTIN_ACTIONS, makeEnv({ hasEditor: false }), 'toolbar-context').length,
    0
  );
  assert.equal(
    resolveQuickActions(BUILTIN_ACTIONS, makeEnv({ context: null }), 'toolbar-context').length,
    0
  );
  assert.equal(
    resolveQuickActions(
      BUILTIN_ACTIONS,
      makeEnv({ context: makeContext({ pct: 18, compacted: true }) }),
      'toolbar-context'
    ).length,
    0
  );
  const highAfterCompact = resolveQuickActions(
    BUILTIN_ACTIONS,
    makeEnv({ context: makeContext({ pct: 76, compacted: true }) }),
    'toolbar-context'
  );
  assert.equal(highAfterCompact.length, 1);
  assert.equal(highAfterCompact[0].state.enabled, true);
  assert.equal(highAfterCompact[0].state.label, 'Compact Session');
  assert.equal(highAfterCompact[0].state.tone, 'warn');

  const highAfterCompactZh = resolveQuickActions(
    BUILTIN_ACTIONS,
    makeEnv({ locale: 'zh', context: makeContext({ pct: 76, compacted: true }) }),
    'toolbar-context'
  );
  assert.equal(highAfterCompactZh[0].state.label, '压缩会话');
});

test('compact action enforces compacting, running and draft guards and scales tone with usage', () => {
  const compacting = resolveQuickActions(
    BUILTIN_ACTIONS,
    makeEnv({ isRunning: true, isCompacting: true, context: makeContext({ pct: 20, compacted: true }) }),
    'toolbar-context'
  );
  assert.equal(compacting.length, 1);
  assert.equal(compacting[0].state.enabled, false);
  assert.equal(compacting[0].state.label, 'Compacting');
  assert.equal(compacting[0].state.subLabel, 'Compacting');
  assert.match(compacting[0].state.title, /compacting/i);

  const compactingZh = resolveQuickActions(
    BUILTIN_ACTIONS,
    makeEnv({ locale: 'zh', isRunning: true, isCompacting: true, context: makeContext({ pct: 20, compacted: true }) }),
    'toolbar-context'
  );
  assert.equal(compactingZh[0].state.label, '压缩中');
  assert.equal(compactingZh[0].state.subLabel, '压缩中');
  assert.match(compactingZh[0].state.title, /压缩/);

  const running = resolveQuickActions(
    BUILTIN_ACTIONS,
    makeEnv({ isRunning: true }),
    'toolbar-context'
  );
  assert.equal(running[0].state.enabled, false);
  assert.equal(running[0].state.subLabel, 'Running');
  assert.match(running[0].state.title, /running/i);

  const draft = resolveQuickActions(
    BUILTIN_ACTIONS,
    makeEnv({ hasDraft: true }),
    'toolbar-context'
  );
  assert.equal(draft[0].state.enabled, false);
  assert.match(draft[0].state.title, /draft/i);

  const lowUsage = resolveQuickActions(
    BUILTIN_ACTIONS,
    makeEnv({ context: makeContext({ pct: LOW_CONTEXT_CONFIRM_THRESHOLD_PCT - 5 }) }),
    'toolbar-context'
  );
  assert.equal(lowUsage[0].state.enabled, true);
  assert.equal(lowUsage[0].state.confirmRequired, true);
  assert.equal(lowUsage[0].state.tone, 'subtle');

  const warnUsage = resolveQuickActions(
    BUILTIN_ACTIONS,
    makeEnv({ context: makeContext({ pct: 74 }) }),
    'toolbar-context'
  );
  assert.equal(warnUsage[0].state.tone, 'warn');
  assert.equal(warnUsage[0].state.label, 'Compact Session');
  assert.equal(warnUsage[0].state.compactLabel, 'Compact');

  const highUsage = resolveQuickActions(
    BUILTIN_ACTIONS,
    makeEnv({ context: makeContext({ pct: 88 }) }),
    'toolbar-context'
  );
  assert.equal(highUsage[0].state.tone, 'accent');
  assert.equal(highUsage[0].state.label, 'Compact Session');
  assert.equal(highUsage[0].state.confirmRequired, undefined);
});

test('context-menu exposes all 10 grouped quick actions with accurate guards', () => {
  const menuItems = resolveQuickActions(BUILTIN_ACTIONS, makeEnv(), 'context-menu');
  assert.deepEqual(
    menuItems.map((it) => [it.def.id, it.def.group, it.state.label, it.state.subLabel]),
    [
      ['compact', 'session', 'Compact Session', '/compact'],
      ['learn', 'session', 'Capture Learnings', '/learn'],
      ['btw', 'session', 'Side Question', '/btw'],
      ['plan', 'mode', 'Plan', '/plan'],
      ['grill-me', 'mode', 'Align Requirements', '/grill-me'],
      ['boost', 'mode', 'Boost Mode', '/boost'],
      ['goal', 'mode', 'Goal Mode', '/goal'],
      ['teamwork', 'mode', 'Teamwork Mode', '/teamwork'],
      ['browser', 'tool', 'Browser Task', '/browser'],
      ['schedule', 'tool', 'Schedule Task', '/schedule'],
    ]
  );
  assert.equal(
    menuItems.every((it) => !/[\u4e00-\u9fff]/.test(`${it.state.label}${it.state.subLabel ?? ''}${it.state.title}`)),
    true
  );

  const menuItemsZh = resolveQuickActions(BUILTIN_ACTIONS, makeEnv({ locale: 'zh' }), 'context-menu');
  assert.deepEqual(
    menuItemsZh.map((it) => [it.def.id, it.def.group, it.state.label, it.state.subLabel]),
    [
      ['compact', 'session', '压缩会话', '/compact'],
      ['learn', 'session', '提炼经验', '/learn'],
      ['btw', 'session', '旁路提问', '/btw'],
      ['plan', 'mode', '任务规划', '/plan'],
      ['grill-me', 'mode', '需求对齐', '/grill-me'],
      ['boost', 'mode', '深度模式', '/boost'],
      ['goal', 'mode', '目标模式', '/goal'],
      ['teamwork', 'mode', '团队模式', '/teamwork'],
      ['browser', 'tool', '网页操作', '/browser'],
      ['schedule', 'tool', '定时任务', '/schedule'],
    ]
  );

  // While compacting: send-mode actions report Compacting while prefill actions stay usable
  const whileCompacting = resolveQuickActions(
    BUILTIN_ACTIONS,
    makeEnv({ isRunning: true, isCompacting: true }),
    'context-menu'
  );
  assert.equal(whileCompacting[0].state.enabled, false);
  assert.equal(whileCompacting[0].state.subLabel, 'Compacting');
  assert.equal(whileCompacting[1].state.enabled, false);
  assert.equal(whileCompacting[1].state.subLabel, 'Compacting');
  assert.equal(whileCompacting[2].state.enabled, true);

  // While running (non-compacting): send-mode actions disable with Running, prefill actions stay usable
  const whileRunning = resolveQuickActions(
    BUILTIN_ACTIONS,
    makeEnv({ isRunning: true }),
    'context-menu'
  );
  assert.equal(whileRunning[0].state.enabled, false);
  assert.equal(whileRunning[0].state.subLabel, 'Running');
  assert.equal(whileRunning[1].state.enabled, false);
  assert.equal(whileRunning[1].state.subLabel, 'Running');
  assert.equal(whileRunning[2].state.enabled, true);
  assert.equal(whileRunning[2].def.id, 'btw');
  assert.equal(whileRunning[4].state.enabled, true);

  // With unsent draft: composer-writing actions disable while preserving their /command subLabels;
  // side question stays usable (it never touches the main composer).
  const withDraft = resolveQuickActions(
    BUILTIN_ACTIONS,
    makeEnv({ hasDraft: true }),
    'context-menu'
  );
  assert.equal(
    withDraft
      .filter((it) => it.def.id !== 'btw')
      .every(
        (it) =>
          it.state.enabled === false &&
          Boolean(it.state.subLabel?.startsWith('/')) &&
          /draft/i.test(it.state.title)
      ),
    true
  );
  assert.equal(withDraft.find((it) => it.def.id === 'btw')?.state.enabled, true);

  // Side question opens natively via openNewAuxTab and needs an existing conversation
  const btwDef = BUILTIN_ACTIONS.find((a) => a.id === 'btw');
  assert.deepEqual(btwDef?.kind, {
    type: 'host-command',
    commandId: 'openNewAuxTab',
    followClick: ['[data-testid="new-tab-card-side-question"]'],
  });
  assert.equal(btwDef?.closeOnRun, false);
  const btwNoConv = resolveQuickActions(BUILTIN_ACTIONS, makeEnv({ context: null }), 'context-menu')
    .find((it) => it.def.id === 'btw');
  assert.equal(btwNoConv?.state.enabled, false);
  assert.equal(btwNoConv?.state.subLabel, 'Send a msg first');
  assert.equal(
    resolveQuickActions(BUILTIN_ACTIONS, makeEnv({ hasHostCommand: () => false }), 'context-menu')
      .some((it) => it.def.id === 'btw'),
    false
  );

  // Freshly compacted: compact shows disabled in context-menu while others stay available
  const compacted = resolveQuickActions(
    BUILTIN_ACTIONS,
    makeEnv({ context: makeContext({ pct: 12, compacted: true }) }),
    'context-menu'
  );
  assert.equal(compacted[0].state.enabled, false);
  assert.equal(compacted[0].state.subLabel, 'Compacted');
  assert.equal(compacted[1].state.enabled, true);
});

test('resolveQuickActions supports extensible toolbar-footer and custom context-menu entries', () => {
  assert.equal(resolveQuickActions(BUILTIN_ACTIONS, makeEnv(), 'toolbar-footer').length, 0);

  const customRegistry: QuickActionDef[] = [
    ...BUILTIN_ACTIONS,
    {
      id: 'new-chat',
      icon: 'spark',
      group: 'session',
      placements: ['toolbar-footer', 'context-menu'],
      kind: { type: 'dom-click', selectors: ['[data-testid="new-conversation-button"]'] },
      closeOnRun: true,
      isSupported: (env) => env.hasDomTarget(['[data-testid="new-conversation-button"]']),
      evaluate: () => ({
        visible: true,
        enabled: true,
        label: '新建会话',
        title: '新建会话',
        tone: 'subtle',
      }),
    },
  ];

  const footerOn = resolveQuickActions(customRegistry, makeEnv(), 'toolbar-footer');
  assert.equal(footerOn.length, 1);
  assert.equal(footerOn[0].def.id, 'new-chat');

  const footerUnsupported = resolveQuickActions(
    customRegistry,
    makeEnv({ hasDomTarget: () => false }),
    'toolbar-footer'
  );
  assert.equal(footerUnsupported.length, 0);
});

test('isProviderCompacting enforces 5s context_summary hook gate and running non-intentOnly checkpoint steps', () => {
  assert.equal(isProviderCompacting(null), false);
  assert.equal(isProviderCompacting({ getState: () => ({}) }), false);

  // Missing startedAt or sub-5s pre-invocation context_summary check must not report compacting
  assert.equal(
    isProviderCompacting(
      { getState: () => ({ activeHook: { hookName: 'context_summary' } }) },
      106_000
    ),
    false
  );
  assert.equal(
    isProviderCompacting(
      {
        getState: () => ({
          activeHook: { hookName: 'context_summary', startedAt: { seconds: 100, nanos: 0 } },
        }),
      },
      100_300
    ),
    false
  );
  assert.equal(
    isProviderCompacting(
      {
        getState: () => ({
          activeHook: { hookName: 'context_summary', startedAt: { seconds: 100, nanos: 0 } },
        }),
      },
      104_999
    ),
    false
  );

  // Sustained context_summary hook (>= 5s, mirroring host xtd) reports compacting
  assert.equal(
    isProviderCompacting(
      {
        getState: () => ({
          activeHook: { hookName: 'context_summary', startedAt: { seconds: 100, nanos: 0 } },
        }),
      },
      105_000
    ),
    true
  );

  // Running non-intentOnly checkpoint step reports compacting immediately
  assert.equal(
    isProviderCompacting({
      getState: () => ({
        trajectorySlice: {
          stepsInSlice: [{ step: { case: 'checkpoint', value: {} }, status: 2 }],
        },
      }),
    }),
    true
  );

  // intentOnly checkpoint is not a context compaction
  assert.equal(
    isProviderCompacting({
      getState: () => ({
        trajectorySlice: {
          stepsInSlice: [{ step: { case: 'checkpoint', value: { intentOnly: true } }, status: 2 }],
        },
      }),
    }),
    false
  );

  assert.equal(
    isProviderCompacting({
      getState: () => ({
        trajectorySlice: {
          stepsInSlice: [{ step: { case: 'checkpoint' }, status: 3 }],
        },
      }),
    }),
    false
  );

  assert.equal(
    isProviderCompacting({
      getState: () => ({
        trajectorySlice: {
          stepsInSlice: [{ step: { case: 'plannerResponse' }, status: 2 }],
        },
      }),
    }),
    false
  );
});

test('findComposerDirectSlashSubmitter resolves AgentInputBox handleSubmit and respects host guards', async () => {
  const cascadeId = '6b0a095d-94ba-417d-b7bb-d3ca3b791f83';
  const compactInfo = {
    $typeName: 'exa.codeium_common_pb.SlashCommandInfo',
    name: 'compact',
    type: 1,
  };
  const calls: Array<{ items: unknown[]; media: unknown[]; hasClear: boolean }> = [];

  const makeComposerWithProps = (
    props: Record<string, unknown>,
    childFooterProps?: Record<string, unknown>
  ): HTMLElement => {
    const agentInputBoxFiber = { memoizedProps: props, return: null };
    const rootWrapperFiber = { memoizedProps: {}, return: agentInputBoxFiber };
    const startFiber = childFooterProps
      ? { memoizedProps: childFooterProps, return: rootWrapperFiber }
      : rootWrapperFiber;
    return { __reactFiber$test: startFiber } as unknown as HTMLElement;
  };

  const baseProps = {
    cascadeId,
    inExistingConversation: true,
    isRunning: false,
    isConvoLoading: false,
    isCreatingEnvironment: false,
    isSignedIn: true,
    hasQuotaOrCredits: true,
    slashCommandItems: [
      { $typeName: 'exa.cortex_pb.WorkflowSpec', name: 'compact', path: 'fake' },
      { info: { $typeName: 'exa.codeium_common_pb.SlashCommandInfo', name: 'plan', type: 1 } },
      { info: compactInfo },
    ],
    handleSubmit: async (items: unknown[], media: unknown[], clearEditor: () => void) => {
      calls.push({ items, media, hasClear: typeof clearEditor === 'function' });
    },
  };

  // Skips child toolbar fiber (has handleSubmit + slashCommandItems but no cascadeId) and hits AgentInputBox.
  const composer = makeComposerWithProps(baseProps, {
    handleSubmit: () => {
      throw new Error('should not invoke footer toolbar handleSubmit');
    },
    slashCommandItems: baseProps.slashCommandItems,
  });

  const submitter = findComposerDirectSlashSubmitter(composer, '/COMPACT');
  assert.ok(submitter);
  assert.equal(submitter.cascadeId, cascadeId);
  await submitter.submit();

  assert.equal(calls.length, 1);
  assert.equal(calls[0].hasClear, true);
  assert.deepEqual(calls[0].media, []);
  assert.deepEqual(calls[0].items, [
    {
      $typeName: 'exa.codeium_common_pb.TextOrScopeItem',
      chunk: {
        case: 'item',
        value: {
          $typeName: 'exa.codeium_common_pb.ContextScopeItem',
          scopeItem: {
            case: 'slashCommand',
            value: {
              $typeName: 'exa.codeium_common_pb.SlashCommandScopeItem',
              info: compactInfo,
              argumentValues: {},
            },
          },
        },
      },
    },
  ]);

  // Guards return null so caller safely falls back or lets standard errors surface.
  assert.equal(
    findComposerDirectSlashSubmitter(makeComposerWithProps({ ...baseProps, isRunning: true }), 'compact'),
    null
  );
  assert.equal(
    findComposerDirectSlashSubmitter(
      makeComposerWithProps({ ...baseProps, inExistingConversation: false }),
      'compact'
    ),
    null
  );
  assert.equal(
    findComposerDirectSlashSubmitter(
      makeComposerWithProps({ ...baseProps, sendDisabledReason: 'Offline' }),
      'compact'
    ),
    null
  );
  assert.equal(
    findComposerDirectSlashSubmitter(
      makeComposerWithProps({ ...baseProps, isSignedIn: false }),
      'compact'
    ),
    null
  );
  assert.equal(
    findComposerDirectSlashSubmitter(makeComposerWithProps(baseProps), 'nonexistent'),
    null
  );
});

test('executeQuickAction uses direct handleSubmit with zero editor touch and suppresses visuals cleanly on fallback', async () => {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevRaf = (globalThis as Record<string, unknown>).requestAnimationFrame;
  const prevInputEvent = (globalThis as Record<string, unknown>).InputEvent;
  const prevTextarea = (globalThis as Record<string, unknown>).HTMLTextAreaElement;
  const prevInput = (globalThis as Record<string, unknown>).HTMLInputElement;

  class FakeEl {
    isConnected = true;
    attrs = new Map<string, string>();
    textContent = '';
    innerText = '';
    focusCount = 0;
    disabled = false;
    onClick?: () => void;
    onFocus?: () => void;
    private childrenBySelector = new Map<string, FakeEl>();

    setChild(sel: string, el: FakeEl) {
      this.childrenBySelector.set(sel, el);
    }

    getAttribute(name: string): string | null {
      return this.attrs.has(name) ? (this.attrs.get(name) ?? null) : null;
    }

    setAttribute(name: string, value: string): void {
      this.attrs.set(name, String(value));
    }

    removeAttribute(name: string): void {
      this.attrs.delete(name);
    }

    getBoundingClientRect() {
      return { width: 200, height: 32, top: 0, left: 0, right: 200, bottom: 32 };
    }

    focus() {
      this.focusCount += 1;
      this.onFocus?.();
    }

    click() {
      this.onClick?.();
    }

    closest() {
      return null;
    }

    querySelector(sel: string) {
      return this.childrenBySelector.get(sel) ?? null;
    }

    querySelectorAll() {
      return [];
    }

    dispatchEvent() {
      return true;
    }
  }

  const docEl = new FakeEl();
  let execCommandCalls = 0;
  let observedRootAttrDuringSim: string | null = null;
  let observedComposerAttrDuringSim: string | null = null;

  const compactAction = BUILTIN_ACTIONS.find((a) => a.id === 'compact');
  assert.ok(compactAction);

  try {
    (globalThis as Record<string, unknown>).HTMLTextAreaElement = class {};
    (globalThis as Record<string, unknown>).HTMLInputElement = class {};
    (globalThis as Record<string, unknown>).InputEvent = class {
      type: string;
      init?: Record<string, unknown>;
      constructor(type: string, init?: Record<string, unknown>) {
        this.type = type;
        this.init = init;
      }
    };
    (globalThis as Record<string, unknown>).requestAnimationFrame = (cb: () => void) => {
      cb();
      return 1;
    };
    (globalThis as Record<string, unknown>).window = {
      setTimeout: globalThis.setTimeout,
      clearTimeout: globalThis.clearTimeout,
      requestAnimationFrame: (cb: () => void) => {
        cb();
        return 1;
      },
      getSelection: () => null,
    };

    let activeEditor: FakeEl | null = null;
    (globalThis as Record<string, unknown>).document = {
      documentElement: docEl,
      querySelectorAll: () => [],
      getElementById: () => null,
      execCommand: (_cmd: string, _ui: boolean, val?: string) => {
        execCommandCalls += 1;
        if (activeEditor && typeof val === 'string') {
          activeEditor.textContent += val;
          activeEditor.innerText = activeEditor.textContent;
        }
        return true;
      },
    };

    // 1. Primary path: direct handleSubmit succeeds without focusing editor or setting silent attrs.
    const editorDirect = new FakeEl();
    const composerDirect = new FakeEl();
    composerDirect.setChild('[contenteditable="true"]', editorDirect);
    let directCalls = 0;
    (composerDirect as unknown as Record<string, unknown>).__reactFiber$test = {
      memoizedProps: {
        cascadeId: '6b0a095d-94ba-417d-b7bb-d3ca3b791f83',
        inExistingConversation: true,
        isRunning: false,
        slashCommandItems: [
          { info: { $typeName: 'exa.codeium_common_pb.SlashCommandInfo', name: 'compact', type: 1 } },
        ],
        handleSubmit: async () => {
          directCalls += 1;
        },
      },
      return: null,
    };

    const resDirect = await executeQuickAction(compactAction, {
      composerBox: composerDirect as unknown as HTMLElement,
      locale: 'zh',
    });
    assert.deepEqual(resDirect, { ok: true });
    assert.equal(directCalls, 1);
    assert.equal(editorDirect.focusCount, 0);
    assert.equal(execCommandCalls, 0);
    assert.equal(docEl.getAttribute(SILENT_SLASH_ROOT_ATTR), null);
    assert.equal(composerDirect.getAttribute(SILENT_SLASH_COMPOSER_ATTR), null);

    // 2. Fallback path: direct submit throws before running -> falls back to silent DOM simulation
    //    and cleans up silent attributes in finally.
    const editorFallback = new FakeEl();
    activeEditor = editorFallback;
    const sendBtn = new FakeEl();
    const composerFallback = new FakeEl();
    composerFallback.setChild('[contenteditable="true"]', editorFallback);
    composerFallback.setChild('[data-testid="send-button"]', sendBtn);

    editorFallback.onFocus = () => {
      observedRootAttrDuringSim = docEl.getAttribute(SILENT_SLASH_ROOT_ATTR);
      observedComposerAttrDuringSim = composerFallback.getAttribute(SILENT_SLASH_COMPOSER_ATTR);
    };
    sendBtn.onClick = () => {
      editorFallback.textContent = '';
      editorFallback.innerText = '';
    };
    (composerFallback as unknown as Record<string, unknown>).__reactFiber$test = {
      memoizedProps: {
        cascadeId: '6b0a095d-94ba-417d-b7bb-d3ca3b791f83',
        inExistingConversation: true,
        isRunning: false,
        slashCommandItems: [
          { info: { $typeName: 'exa.codeium_common_pb.SlashCommandInfo', name: 'compact', type: 1 } },
        ],
        handleSubmit: async () => {
          throw new Error('simulated host signature mismatch');
        },
      },
      return: null,
    };

    const resFallback = await executeQuickAction(compactAction, {
      composerBox: composerFallback as unknown as HTMLElement,
      locale: 'zh',
    });
    assert.deepEqual(resFallback, { ok: true });
    assert.equal(observedRootAttrDuringSim, 'send');
    assert.equal(observedComposerAttrDuringSim, 'send');
    assert.ok(editorFallback.focusCount > 0);
    assert.ok(execCommandCalls > 0);
    assert.equal(docEl.getAttribute(SILENT_SLASH_ROOT_ATTR), null);
    assert.equal(composerFallback.getAttribute(SILENT_SLASH_COMPOSER_ATTR), null);
  } finally {
    (globalThis as Record<string, unknown>).document = prevDoc;
    (globalThis as Record<string, unknown>).window = prevWin;
    (globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf;
    (globalThis as Record<string, unknown>).InputEvent = prevInputEvent;
    (globalThis as Record<string, unknown>).HTMLTextAreaElement = prevTextarea;
    (globalThis as Record<string, unknown>).HTMLInputElement = prevInput;
  }
});
