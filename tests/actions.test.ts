import assert from 'node:assert/strict';
import test from 'node:test';
import { isProviderCompacting } from '../src/runtime/host/adapter.ts';
import {
  BUILTIN_ACTIONS,
  LOW_CONTEXT_CONFIRM_THRESHOLD_PCT,
  matchSlashOptionText,
  resolveQuickActions,
  type QuickActionDef,
  type QuickActionEnv,
} from '../src/shared/actions.ts';
import type { ContextSnapshot } from '../src/shared/context.ts';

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

test('isProviderCompacting detects active context_summary hooks and running checkpoint steps', () => {
  assert.equal(isProviderCompacting(null), false);
  assert.equal(isProviderCompacting({ getState: () => ({}) }), false);

  assert.equal(
    isProviderCompacting({
      getState: () => ({ activeHook: { hookName: 'context_summary' } }),
    }),
    true
  );

  assert.equal(
    isProviderCompacting({
      getState: () => ({
        trajectorySlice: {
          stepsInSlice: [{ step: { case: 'checkpoint' }, status: 2 }],
        },
      }),
    }),
    true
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
