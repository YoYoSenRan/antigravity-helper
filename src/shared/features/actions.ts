import type { ContextSnapshot } from './context.ts';
import type { UiLocale } from './i18n.ts';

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
  locale?: UiLocale;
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

interface QuickActionStrings {
  draftBlockedTitle: string;
  prefillTitle: (desc: string, slashLabel: string) => string;
  compactShort: string;
  compactMenu: string;
  compactingShort: string;
  compactingTitle: string;
  compactedSub: string;
  compactedTitle: string;
  runningSub: string;
  compactRunningTitle: string;
  compactLowTitle: string;
  compactWarnTitle: string;
  compactConfirmTitle: string;
  compactConfirmLabel: string;
  compactDefaultTitle: string;
  learnLabel: string;
  sendCompactingTitle: string;
  sendRunningTitle: string;
  learnDefaultTitle: string;
  btwLabel: string;
  btwNeedMsgSub: string;
  btwNeedMsgTitle: string;
  btwDefaultTitle: string;
}

const EN_ACTION_STRINGS: QuickActionStrings = {
  draftBlockedTitle: 'Input has an unsent draft; clear or send it first',
  prefillTitle: (desc, slashLabel) => `${desc} (fills ${slashLabel})`,
  compactShort: 'Compact',
  compactMenu: 'Compact Session',
  compactingShort: 'Compacting',
  compactingTitle: 'Conversation is compacting, please wait',
  compactedSub: 'Compacted',
  compactedTitle: 'Conversation context is already compacted',
  runningSub: 'Running',
  compactRunningTitle: 'Conversation is running; cannot compact now',
  compactLowTitle: 'Context usage is critical; click to run /compact',
  compactWarnTitle: 'Context usage is high; click to run /compact',
  compactConfirmTitle: 'Usage is still low; click twice to confirm /compact',
  compactConfirmLabel: 'Compact now?',
  compactDefaultTitle: 'Compact current conversation context (/compact)',
  learnLabel: 'Capture Learnings',
  sendCompactingTitle: 'Conversation is compacting; cannot send now',
  sendRunningTitle: 'Conversation is running; cannot send now',
  learnDefaultTitle: 'Distill this session into a reusable Skill or rule (/learn)',
  btwLabel: 'Side Question',
  btwNeedMsgSub: 'Send a msg first',
  btwNeedMsgTitle: 'Send a message in the main session before asking a side question',
  btwDefaultTitle: 'Open a side question in the auxiliary panel without interrupting the main session',
};

const ZH_ACTION_STRINGS: QuickActionStrings = {
  draftBlockedTitle: '输入框有未发内容，请先清空或发送',
  prefillTitle: (desc, slashLabel) => `${desc}（写入 ${slashLabel}）`,
  compactShort: '压缩',
  compactMenu: '压缩会话',
  compactingShort: '压缩中',
  compactingTitle: '会话正在压缩，请稍候',
  compactedSub: '已压缩',
  compactedTitle: '当前会话上下文已压缩',
  runningSub: '运行中',
  compactRunningTitle: '会话运行中，暂不可压缩',
  compactLowTitle: '上下文占用过高，点击执行 /compact',
  compactWarnTitle: '上下文占用偏高，点击执行 /compact',
  compactConfirmTitle: '当前占用较低，点击两次确认执行 /compact',
  compactConfirmLabel: '确认压缩？',
  compactDefaultTitle: '压缩当前会话上下文（/compact）',
  learnLabel: '提炼经验',
  sendCompactingTitle: '会话正在压缩，暂不可发送',
  sendRunningTitle: '会话运行中，暂不可发送',
  learnDefaultTitle: '复盘本段会话并提炼为 Skill 或规则（/learn）',
  btwLabel: '旁路提问',
  btwNeedMsgSub: '需先发消息',
  btwNeedMsgTitle: '主会话发送过消息后才能发起旁路提问',
  btwDefaultTitle: '在侧边面板打开旁路提问，不打断主会话',
};

function getActionStrings(locale: UiLocale | undefined): QuickActionStrings {
  return locale === 'zh' ? ZH_ACTION_STRINGS : EN_ACTION_STRINGS;
}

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
  labelEn: string;
  labelZh: string;
  command: string;
  group: QuickActionGroup;
  descriptionEn: string;
  descriptionZh: string;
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
      const isZh = env.locale === 'zh';
      const s = getActionStrings(env.locale);
      const label = isZh ? options.labelZh : options.labelEn;
      const description = isZh ? options.descriptionZh : options.descriptionEn;
      if (env.hasDraft) {
        return {
          visible: true,
          enabled: false,
          label,
          subLabel: slashLabel,
          title: s.draftBlockedTitle,
          tone: 'subtle',
        };
      }
      return {
        visible: true,
        enabled: true,
        label,
        subLabel: slashLabel,
        title: s.prefillTitle(description, slashLabel),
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
      const s = getActionStrings(env.locale);
      const isMenu = placement === 'context-menu';
      const ctx = env.context;

      if (!ctx && !isMenu) {
        return {
          visible: false,
          enabled: false,
          label: s.compactShort,
          title: '',
          tone: 'subtle',
        };
      }

      if (env.isCompacting) {
        return {
          visible: true,
          enabled: false,
          label: isMenu ? s.compactMenu : s.compactingShort,
          subLabel: s.compactingShort,
          title: s.compactingTitle,
          tone: 'subtle',
        };
      }

      if (ctx && ctx.compacted && ctx.pct < 70) {
        return {
          visible: isMenu,
          enabled: false,
          label: isMenu ? s.compactMenu : s.compactShort,
          subLabel: s.compactedSub,
          title: s.compactedTitle,
          tone: 'subtle',
        };
      }

      if (env.isRunning) {
        return {
          visible: true,
          enabled: false,
          label: isMenu ? s.compactMenu : s.compactShort,
          subLabel: s.runningSub,
          title: s.compactRunningTitle,
          tone: 'subtle',
        };
      }

      if (env.hasDraft) {
        return {
          visible: true,
          enabled: false,
          label: isMenu ? s.compactMenu : s.compactShort,
          subLabel: '/compact',
          title: s.draftBlockedTitle,
          tone: 'subtle',
        };
      }

      if (ctx && ctx.level === 'low') {
        return {
          visible: true,
          enabled: true,
          label: s.compactMenu,
          compactLabel: s.compactShort,
          subLabel: '/compact',
          title: s.compactLowTitle,
          tone: 'accent',
        };
      }

      if (ctx && ctx.level === 'warn') {
        return {
          visible: true,
          enabled: true,
          label: s.compactMenu,
          compactLabel: s.compactShort,
          subLabel: '/compact',
          title: s.compactWarnTitle,
          tone: 'warn',
        };
      }

      if (ctx && ctx.pct < LOW_CONTEXT_CONFIRM_THRESHOLD_PCT) {
        return {
          visible: true,
          enabled: true,
          label: isMenu ? s.compactMenu : s.compactShort,
          subLabel: '/compact',
          title: s.compactConfirmTitle,
          tone: 'subtle',
          confirmRequired: true,
          confirmLabel: s.compactConfirmLabel,
        };
      }

      return {
        visible: true,
        enabled: true,
        label: isMenu ? s.compactMenu : s.compactShort,
        subLabel: '/compact',
        title: s.compactDefaultTitle,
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
      const s = getActionStrings(env.locale);
      if (env.isCompacting) {
        return {
          visible: true,
          enabled: false,
          label: s.learnLabel,
          subLabel: s.compactingShort,
          title: s.sendCompactingTitle,
          tone: 'subtle',
        };
      }
      if (env.isRunning) {
        return {
          visible: true,
          enabled: false,
          label: s.learnLabel,
          subLabel: s.runningSub,
          title: s.sendRunningTitle,
          tone: 'subtle',
        };
      }
      if (env.hasDraft) {
        return {
          visible: true,
          enabled: false,
          label: s.learnLabel,
          subLabel: '/learn',
          title: s.draftBlockedTitle,
          tone: 'subtle',
        };
      }
      return {
        visible: true,
        enabled: true,
        label: s.learnLabel,
        subLabel: '/learn',
        title: s.learnDefaultTitle,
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
      const s = getActionStrings(env.locale);
      if (!env.context) {
        return {
          visible: true,
          enabled: false,
          label: s.btwLabel,
          subLabel: s.btwNeedMsgSub,
          title: s.btwNeedMsgTitle,
          tone: 'subtle',
        };
      }
      return {
        visible: true,
        enabled: true,
        label: s.btwLabel,
        subLabel: '/btw',
        title: s.btwDefaultTitle,
        tone: 'subtle',
      };
    },
  },
  createPrefillSlashAction({
    id: 'plan',
    labelEn: 'Plan',
    labelZh: '任务规划',
    command: 'plan',
    group: 'mode',
    descriptionEn: 'Create a step-by-step plan before editing',
    descriptionZh: '动手前先制定分步计划',
  }),
  createPrefillSlashAction({
    id: 'grill-me',
    labelEn: 'Align Requirements',
    labelZh: '需求对齐',
    command: 'grill-me',
    group: 'mode',
    descriptionEn: 'Align on details through focused questions',
    descriptionZh: '通过连续提问对齐方案细节',
  }),
  createPrefillSlashAction({
    id: 'boost',
    labelEn: 'Boost Mode',
    labelZh: '深度模式',
    command: 'boost',
    group: 'mode',
    descriptionEn: 'Enable deep thinking and thorough verification',
    descriptionZh: '复杂任务启用深度思考与多视角验证',
  }),
  createPrefillSlashAction({
    id: 'goal',
    labelEn: 'Goal Mode',
    labelZh: '目标模式',
    command: 'goal',
    group: 'mode',
    descriptionEn: 'Keep iterating autonomously until the goal is done',
    descriptionZh: '围绕目标持续推进直至完成',
  }),
  createPrefillSlashAction({
    id: 'teamwork',
    labelEn: 'Teamwork Mode',
    labelZh: '团队模式',
    command: 'teamwork',
    group: 'mode',
    descriptionEn: 'Coordinate multiple agents on larger tasks',
    descriptionZh: '大项目拉起多代理协同执行',
  }),
  createPrefillSlashAction({
    id: 'browser',
    labelEn: 'Browser Task',
    labelZh: '网页操作',
    command: 'browser',
    group: 'tool',
    descriptionEn: 'Delegate web tasks to the browser agent',
    descriptionZh: '调用浏览器代理执行网页任务',
  }),
  createPrefillSlashAction({
    id: 'schedule',
    labelEn: 'Schedule Task',
    labelZh: '定时任务',
    command: 'schedule',
    group: 'tool',
    descriptionEn: 'Set a one-shot timer or recurring schedule',
    descriptionZh: '设置一次性或循环定时指令',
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
