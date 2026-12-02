import type { ContextSnapshot } from './context.ts';

export type QuickActionPlacement = 'toolbar-context' | 'toolbar-footer';
export type QuickActionTone = 'subtle' | 'warn' | 'accent';
export type QuickActionIcon = 'compact' | 'spark' | 'command';

export type QuickActionKind =
  | { type: 'slash-command'; command: string; mode: 'send' | 'prefill' }
  | { type: 'dom-click'; selectors: readonly string[] }
  | { type: 'host-command'; commandId: string }
  | { type: 'prompt-snippet'; text: string; mode: 'prefill' | 'send' };

export interface QuickActionEnv {
  context: ContextSnapshot | null;
  hasComposer: boolean;
  hasEditor: boolean;
  hasDraft: boolean;
  isRunning: boolean;
  hasDomTarget: (selectors: readonly string[]) => boolean;
  hasHostCommand: (commandId: string) => boolean;
}

export interface QuickActionAvailability {
  visible: boolean;
  enabled: boolean;
  label: string;
  compactLabel?: string;
  title: string;
  tone: QuickActionTone;
  confirmRequired?: boolean;
  confirmLabel?: string;
}

export interface QuickActionDef {
  id: string;
  icon: QuickActionIcon;
  placement: QuickActionPlacement;
  kind: QuickActionKind;
  closeOnRun: boolean;
  isSupported: (env: QuickActionEnv) => boolean;
  evaluate: (env: QuickActionEnv) => QuickActionAvailability;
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

/**
 * Built-in quick action registry. New actions appended here with placement 'toolbar-footer'
 * render automatically in the floating card footer without changing UI wiring.
 */
export const BUILTIN_ACTIONS: readonly QuickActionDef[] = [
  {
    id: 'compact',
    icon: 'compact',
    placement: 'toolbar-context',
    kind: { type: 'slash-command', command: 'compact', mode: 'send' },
    closeOnRun: true,
    isSupported: (env) => env.hasComposer && env.hasEditor,
    evaluate: (env) => {
      const ctx = env.context;
      if (!ctx) {
        return {
          visible: false,
          enabled: false,
          label: '压缩',
          title: '',
          tone: 'subtle',
        };
      }

      if (ctx.compacted && ctx.pct < 70) {
        return {
          visible: false,
          enabled: false,
          label: '压缩',
          title: '当前上下文已压缩',
          tone: 'subtle',
        };
      }

      if (env.isRunning) {
        return {
          visible: true,
          enabled: false,
          label: '压缩',
          title: '回答生成中，暂不可压缩',
          tone: 'subtle',
        };
      }

      if (env.hasDraft) {
        return {
          visible: true,
          enabled: false,
          label: '压缩',
          title: '输入框有未发内容，请先清空或发送',
          tone: 'subtle',
        };
      }

      if (ctx.level === 'low') {
        return {
          visible: true,
          enabled: true,
          label: '压缩上下文',
          compactLabel: '压缩',
          title: '上下文占用过高，点击执行 /compact',
          tone: 'accent',
        };
      }

      if (ctx.level === 'warn') {
        return {
          visible: true,
          enabled: true,
          label: '压缩上下文',
          compactLabel: '压缩',
          title: '上下文占用偏高，点击执行 /compact',
          tone: 'warn',
        };
      }

      if (ctx.pct < LOW_CONTEXT_CONFIRM_THRESHOLD_PCT) {
        return {
          visible: true,
          enabled: true,
          label: '压缩',
          title: '当前占用较低，点击两次确认执行 /compact',
          tone: 'subtle',
          confirmRequired: true,
          confirmLabel: '确认压缩？',
        };
      }

      return {
        visible: true,
        enabled: true,
        label: '压缩',
        title: '压缩当前会话上下文（/compact）',
        tone: 'subtle',
      };
    },
  },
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
    if (def.placement !== placement) continue;
    if (!def.isSupported(env)) continue;
    const state = def.evaluate(env);
    if (!state.visible) continue;
    result.push({ def, state });
  }
  return result;
}
