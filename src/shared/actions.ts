import type { ContextSnapshot } from './context.ts';

export type QuickActionPlacement = 'toolbar-context' | 'toolbar-footer' | 'context-menu';
export type QuickActionGroup = 'session' | 'mode' | 'tool';
export type QuickActionTone = 'subtle' | 'warn' | 'accent';
export type QuickActionIcon = 'compact' | 'spark' | 'command';

export type QuickActionKind =
  | { type: 'slash-command'; command: string; mode: 'send' | 'prefill' }
  | { type: 'dom-click'; selectors: readonly string[] }
  | { type: 'host-command'; commandId: string; followClick?: readonly string[] }
  | { type: 'prompt-snippet'; text: string; mode: 'prefill' | 'send' };

export interface QuickActionEnv {
  context: ContextSnapshot | null;
  hasComposer: boolean;
  hasEditor: boolean;
  hasDraft: boolean;
  isRunning: boolean;
  isCompacting: boolean;
  hasDomTarget: (selectors: readonly string[]) => boolean;
  hasHostCommand: (commandId: string) => boolean;
}

export interface QuickActionAvailability {
  visible: boolean;
  enabled: boolean;
  label: string;
  compactLabel?: string;
  subLabel?: string;
  title: string;
  tone: QuickActionTone;
  confirmRequired?: boolean;
  confirmLabel?: string;
}

export interface QuickActionDef {
  id: string;
  icon: QuickActionIcon;
  group?: QuickActionGroup;
  placements: readonly QuickActionPlacement[];
  kind: QuickActionKind;
  closeOnRun: boolean;
  isSupported: (env: QuickActionEnv) => boolean;
  evaluate: (env: QuickActionEnv, placement?: QuickActionPlacement) => QuickActionAvailability;
}

export interface ResolvedQuickAction {
  def: QuickActionDef;
  state: QuickActionAvailability;
}

export const LOW_CONTEXT_CONFIRM_THRESHOLD_PCT = 15;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Checks whether an ARIA combobox option text represents the target slash command.
 */
export function matchSlashOptionText(optionText: string, command: string): boolean {
  const cmd = String(command || '').trim().replace(/^\/+/, '');
  if (!cmd) return false;
  const cleaned = String(optionText || '').trim().replace(/^\/+/, '');
  if (!cleaned) return false;
  return new RegExp(`^${escapeRegExp(cmd)}(?:\\s|$)`, 'i').test(cleaned);
}

function createPrefillSlashAction(options: {
  id: string;
  label: string;
  command: string;
  group: QuickActionGroup;
  description: string;
}): QuickActionDef {
  const slashLabel = `/${options.command}`;
  return {
    id: options.id,
    icon: 'command',
    group: options.group,
    placements: ['context-menu'],
    kind: { type: 'slash-command', command: options.command, mode: 'prefill' },
    closeOnRun: true,
    isSupported: (env) => env.hasComposer && env.hasEditor,
    evaluate: (env) => {
      if (env.hasDraft) {
        return {
          visible: true,
          enabled: false,
          label: options.label,
          subLabel: slashLabel,
          title: '输入框有未发内容，请先清空或发送',
          tone: 'subtle',
        };
      }
      return {
        visible: true,
        enabled: true,
        label: options.label,
        subLabel: slashLabel,
        title: `${options.description}（写入 ${slashLabel}）`,
        tone: 'subtle',
      };
    },
  };
}

/**
 * Built-in quick action registry shared across the toolbar card and right-click menu.
 */
export const BUILTIN_ACTIONS: readonly QuickActionDef[] = [
  {
    id: 'compact',
    icon: 'compact',
    group: 'session',
    placements: ['toolbar-context', 'context-menu'],
    kind: { type: 'slash-command', command: 'compact', mode: 'send' },
    closeOnRun: true,
    isSupported: (env) => env.hasComposer && env.hasEditor,
    evaluate: (env, placement = 'toolbar-context') => {
      const isMenu = placement === 'context-menu';
      const ctx = env.context;

      if (!ctx && !isMenu) {
        return {
          visible: false,
          enabled: false,
          label: '压缩',
          title: '',
          tone: 'subtle',
        };
      }

      if (env.isCompacting) {
        return {
          visible: true,
          enabled: false,
          label: isMenu ? '压缩会话' : '压缩中',
          subLabel: '压缩中',
          title: '会话正在压缩，请稍候',
          tone: 'subtle',
        };
      }

      if (ctx && ctx.compacted && ctx.pct < 70) {
        return {
          visible: isMenu,
          enabled: false,
          label: isMenu ? '压缩会话' : '压缩',
          subLabel: '已压缩',
          title: '当前会话上下文已压缩',
          tone: 'subtle',
        };
      }

      if (env.isRunning) {
        return {
          visible: true,
          enabled: false,
          label: isMenu ? '压缩会话' : '压缩',
          subLabel: '运行中',
          title: '会话运行中，暂不可压缩',
          tone: 'subtle',
        };
      }

      if (env.hasDraft) {
        return {
          visible: true,
          enabled: false,
          label: isMenu ? '压缩会话' : '压缩',
          subLabel: '/compact',
          title: '输入框有未发内容，请先清空或发送',
          tone: 'subtle',
        };
      }

      if (ctx && ctx.level === 'low') {
        return {
          visible: true,
          enabled: true,
          label: '压缩会话',
          compactLabel: '压缩',
          subLabel: '/compact',
          title: '上下文占用过高，点击执行 /compact',
          tone: 'accent',
        };
      }

      if (ctx && ctx.level === 'warn') {
        return {
          visible: true,
          enabled: true,
          label: '压缩会话',
          compactLabel: '压缩',
          subLabel: '/compact',
          title: '上下文占用偏高，点击执行 /compact',
          tone: 'warn',
        };
      }

      if (ctx && ctx.pct < LOW_CONTEXT_CONFIRM_THRESHOLD_PCT) {
        return {
          visible: true,
          enabled: true,
          label: isMenu ? '压缩会话' : '压缩',
          subLabel: '/compact',
          title: '当前占用较低，点击两次确认执行 /compact',
          tone: 'subtle',
          confirmRequired: true,
          confirmLabel: '确认压缩？',
        };
      }

      return {
        visible: true,
        enabled: true,
        label: isMenu ? '压缩会话' : '压缩',
        subLabel: '/compact',
        title: '压缩当前会话上下文（/compact）',
        tone: 'subtle',
      };
    },
  },
  {
    id: 'learn',
    icon: 'spark',
    group: 'session',
    placements: ['context-menu'],
    kind: { type: 'slash-command', command: 'learn', mode: 'send' },
    closeOnRun: true,
    isSupported: (env) => env.hasComposer && env.hasEditor,
    evaluate: (env) => {
      if (env.isCompacting) {
        return {
          visible: true,
          enabled: false,
          label: '提炼经验',
          subLabel: '压缩中',
          title: '会话正在压缩，暂不可发送',
          tone: 'subtle',
        };
      }
      if (env.isRunning) {
        return {
          visible: true,
          enabled: false,
          label: '提炼经验',
          subLabel: '运行中',
          title: '会话运行中，暂不可发送',
          tone: 'subtle',
        };
      }
      if (env.hasDraft) {
        return {
          visible: true,
          enabled: false,
          label: '提炼经验',
          subLabel: '/learn',
          title: '输入框有未发内容，请先清空或发送',
          tone: 'subtle',
        };
      }
      return {
        visible: true,
        enabled: true,
        label: '提炼经验',
        subLabel: '/learn',
        title: '复盘本段会话并提炼为 Skill 或规则（/learn）',
        tone: 'subtle',
      };
    },
  },
  {
    id: 'btw',
    icon: 'command',
    group: 'session',
    placements: ['context-menu'],
    // Native flow: open a new aux tab, then pick its "Side Question" card.
    kind: {
      type: 'host-command',
      commandId: 'openNewAuxTab',
      followClick: ['[data-testid="new-tab-card-side-question"]'],
    },
    // Keep focus in the side question composer instead of returning to the main composer.
    closeOnRun: false,
    isSupported: (env) => env.hasHostCommand('openNewAuxTab'),
    evaluate: (env) => {
      if (!env.context) {
        return {
          visible: true,
          enabled: false,
          label: '旁路提问',
          subLabel: '需先发消息',
          title: '主会话发送过消息后才能发起旁路提问',
          tone: 'subtle',
        };
      }
      return {
        visible: true,
        enabled: true,
        label: '旁路提问',
        subLabel: '/btw',
        title: '在侧边面板打开旁路提问，不打断主会话',
        tone: 'subtle',
      };
    },
  },
  createPrefillSlashAction({
    id: 'plan',
    label: '任务规划',
    command: 'plan',
    group: 'mode',
    description: '动手前先制定分步计划',
  }),
  createPrefillSlashAction({
    id: 'grill-me',
    label: '需求对齐',
    command: 'grill-me',
    group: 'mode',
    description: '通过连续提问对齐方案细节',
  }),
  createPrefillSlashAction({
    id: 'boost',
    label: '深度模式',
    command: 'boost',
    group: 'mode',
    description: '复杂任务启用深度思考与多视角验证',
  }),
  createPrefillSlashAction({
    id: 'goal',
    label: '目标模式',
    command: 'goal',
    group: 'mode',
    description: '围绕目标持续推进直至完成',
  }),
  createPrefillSlashAction({
    id: 'teamwork',
    label: '团队模式',
    command: 'teamwork',
    group: 'mode',
    description: '大项目拉起多代理协同执行',
  }),
  createPrefillSlashAction({
    id: 'browser',
    label: '网页操作',
    command: 'browser',
    group: 'tool',
    description: '调用浏览器代理执行网页任务',
  }),
  createPrefillSlashAction({
    id: 'schedule',
    label: '定时任务',
    command: 'schedule',
    group: 'tool',
    description: '设置一次性或循环定时指令',
  }),
];

/**
 * Evaluates registered actions for a given UI placement with runtime feature detection.
 */
export function resolveQuickActions(
  actions: readonly QuickActionDef[],
  env: QuickActionEnv,
  placement: QuickActionPlacement
): ResolvedQuickAction[] {
  const result: ResolvedQuickAction[] = [];
  for (const def of actions) {
    if (!def.placements.includes(placement)) continue;
    if (!def.isSupported(env)) continue;
    const state = def.evaluate(env, placement);
    if (!state.visible) continue;
    result.push({ def, state });
  }
  return result;
}
