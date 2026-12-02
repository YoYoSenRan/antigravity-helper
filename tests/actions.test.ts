import assert from 'node:assert/strict';
import test from 'node:test';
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
  };
}

function makeEnv(overrides: Partial<QuickActionEnv> = {}): QuickActionEnv {
  return {
    context: makeContext(),
    hasComposer: true,
    hasEditor: true,
    hasDraft: false,
    isRunning: false,
    hasDomTarget: () => true,
    hasHostCommand: () => true,
    ...overrides,
  };
}

test('matchSlashOptionText matches exact slash command prefix without false positives', () => {
  assert.equal(matchSlashOptionText('compact Compact the conversation now', 'compact'), true);
  assert.equal(matchSlashOptionText('/compact', 'compact'), true);
  assert.equal(matchSlashOptionText('  COMPACT\nSummarize history', 'compact'), true);
  assert.equal(matchSlashOptionText('compact-all Something else', 'compact'), false);
  assert.equal(matchSlashOptionText('plan Plan carefully', 'compact'), false);
  assert.equal(matchSlashOptionText('', 'compact'), false);
});

test('compact action hides cleanly when unsupported, missing context, or freshly compacted', () => {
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
  // Still surfaces compact if usage remains high (>= 70%) even after compaction flag
  const highAfterCompact = resolveQuickActions(
    BUILTIN_ACTIONS,
    makeEnv({ context: makeContext({ pct: 76, compacted: true }) }),
    'toolbar-context'
  );
  assert.equal(highAfterCompact.length, 1);
  assert.equal(highAfterCompact[0].state.enabled, true);
  assert.equal(highAfterCompact[0].state.tone, 'warn');
});

test('compact action enforces running and draft guards and scales tone with usage', () => {
  const running = resolveQuickActions(
    BUILTIN_ACTIONS,
    makeEnv({ isRunning: true }),
    'toolbar-context'
  );
  assert.equal(running[0].state.enabled, false);
  assert.match(running[0].state.title, /生成中/);

  const draft = resolveQuickActions(
    BUILTIN_ACTIONS,
    makeEnv({ hasDraft: true }),
    'toolbar-context'
  );
  assert.equal(draft[0].state.enabled, false);
  assert.match(draft[0].state.title, /未发内容/);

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
  assert.equal(warnUsage[0].state.label, '压缩上下文');
  assert.equal(warnUsage[0].state.compactLabel, '压缩');

  const highUsage = resolveQuickActions(
    BUILTIN_ACTIONS,
    makeEnv({ context: makeContext({ pct: 88 }) }),
    'toolbar-context'
  );
  assert.equal(highUsage[0].state.tone, 'accent');
  assert.equal(highUsage[0].state.confirmRequired, undefined);
});

test('resolveQuickActions separates placements and supports context-menu and toolbar-footer actions', () => {
  assert.equal(
    resolveQuickActions(BUILTIN_ACTIONS, makeEnv(), 'toolbar-footer').length,
    0
  );

  // In context-menu, compact remains visible even when context snapshot is absent or recently compacted
  const menuNoCtx = resolveQuickActions(
    BUILTIN_ACTIONS,
    makeEnv({ context: null }),
    'context-menu'
  );
  assert.equal(menuNoCtx.length, 1);
  assert.equal(menuNoCtx[0].state.enabled, true);
  assert.equal(menuNoCtx[0].state.label, '压缩上下文');
  assert.equal(menuNoCtx[0].state.subLabel, '/compact');

  const menuCompacted = resolveQuickActions(
    BUILTIN_ACTIONS,
    makeEnv({ context: makeContext({ pct: 12, compacted: true }) }),
    'context-menu'
  );
  assert.equal(menuCompacted.length, 1);
  assert.equal(menuCompacted[0].state.enabled, false);
  assert.equal(menuCompacted[0].state.subLabel, '已压缩');

  const menuRunning = resolveQuickActions(
    BUILTIN_ACTIONS,
    makeEnv({ isRunning: true }),
    'context-menu'
  );
  assert.equal(menuRunning[0].state.enabled, false);
  assert.equal(menuRunning[0].state.subLabel, '生成中');

  const customRegistry: QuickActionDef[] = [
    ...BUILTIN_ACTIONS,
    {
      id: 'new-chat',
      icon: 'spark',
      group: 'conversation',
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

  const menuMulti = resolveQuickActions(customRegistry, makeEnv(), 'context-menu');
  assert.equal(menuMulti.length, 2);
  assert.equal(menuMulti[1].def.id, 'new-chat');

  const footerUnsupported = resolveQuickActions(
    customRegistry,
    makeEnv({ hasDomTarget: () => false }),
    'toolbar-footer'
  );
  assert.equal(footerUnsupported.length, 0);
});
