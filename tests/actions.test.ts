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
import type { ContextSnapshot } from '../src/shared/context-logic.ts';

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
    resolveQuickActions(BUILTIN_ACTIONS, makeEnv({ hasEditor: false }), 'context-inline').length,
    0
  );
  assert.equal(
    resolveQuickActions(BUILTIN_ACTIONS, makeEnv({ context: null }), 'context-inline').length,
    0
  );
  assert.equal(
    resolveQuickActions(
      BUILTIN_ACTIONS,
      makeEnv({ context: makeContext({ pct: 18, compacted: true }) }),
      'context-inline'
    ).length,
    0
  );
  // Still surfaces compact if usage remains high (>= 70%) even after compaction flag
  const highAfterCompact = resolveQuickActions(
    BUILTIN_ACTIONS,
    makeEnv({ context: makeContext({ pct: 76, compacted: true }) }),
    'context-inline'
  );
  assert.equal(highAfterCompact.length, 1);
  assert.equal(highAfterCompact[0].state.enabled, true);
  assert.equal(highAfterCompact[0].state.tone, 'warn');
});

test('compact action enforces running and draft guards and scales tone with usage', () => {
  const running = resolveQuickActions(
    BUILTIN_ACTIONS,
    makeEnv({ isRunning: true }),
    'context-inline'
  );
  assert.equal(running[0].state.enabled, false);
  assert.match(running[0].state.title, /生成中/);

  const draft = resolveQuickActions(
    BUILTIN_ACTIONS,
    makeEnv({ hasDraft: true }),
    'context-inline'
  );
  assert.equal(draft[0].state.enabled, false);
  assert.match(draft[0].state.title, /未发内容/);

  const lowUsage = resolveQuickActions(
    BUILTIN_ACTIONS,
    makeEnv({ context: makeContext({ pct: LOW_CONTEXT_CONFIRM_THRESHOLD_PCT - 5 }) }),
    'context-inline'
  );
  assert.equal(lowUsage[0].state.enabled, true);
  assert.equal(lowUsage[0].state.confirmRequired, true);
  assert.equal(lowUsage[0].state.tone, 'subtle');

  const warnUsage = resolveQuickActions(
    BUILTIN_ACTIONS,
    makeEnv({ context: makeContext({ pct: 74 }) }),
    'context-inline'
  );
  assert.equal(warnUsage[0].state.tone, 'warn');
  assert.equal(warnUsage[0].state.label, '压缩上下文');
  assert.equal(warnUsage[0].state.compactLabel, '压缩');

  const highUsage = resolveQuickActions(
    BUILTIN_ACTIONS,
    makeEnv({ context: makeContext({ pct: 88 }) }),
    'context-inline'
  );
  assert.equal(highUsage[0].state.tone, 'accent');
  assert.equal(highUsage[0].state.confirmRequired, undefined);
});

test('resolveQuickActions separates placements and supports extensible tray-footer actions', () => {
  assert.equal(
    resolveQuickActions(BUILTIN_ACTIONS, makeEnv(), 'tray-footer').length,
    0
  );

  const customRegistry: QuickActionDef[] = [
    ...BUILTIN_ACTIONS,
    {
      id: 'new-chat',
      icon: 'spark',
      placement: 'tray-footer',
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

  const footerOn = resolveQuickActions(customRegistry, makeEnv(), 'tray-footer');
  assert.equal(footerOn.length, 1);
  assert.equal(footerOn[0].def.id, 'new-chat');

  const footerUnsupported = resolveQuickActions(
    customRegistry,
    makeEnv({ hasDomTarget: () => false }),
    'tray-footer'
  );
  assert.equal(footerUnsupported.length, 0);
});
