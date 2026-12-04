import { matchSlashOptionText, type QuickActionDef } from '../../shared/features/actions.ts';
import type { UiLocale } from '../../shared/features/i18n.ts';
import {
  findCommandsService,
  findComposerDirectSlashSubmitter,
  findComposerEditor,
  findDomTarget,
  findSendButton,
  hasComposerDraft,
  isComposerCompacting,
  isComposerRunning,
  readEditorPlainText,
  type CommandsService,
} from './adapter.ts';

export type ActionRunResult =
  | { ok: true; message?: string }
  | { ok: false; reason: string };

export interface ActionRunContext {
  composerBox: HTMLElement | null;
  getCommandsService?: () => CommandsService | null;
  locale?: UiLocale;
}

interface ExecutorErrorStrings {
  noComposer: string;
  noEditor: string;
  compactingExec: string;
  runningExec: string;
  hasDraft: string;
  writeCommandFailed: string;
  commandNotFound: (cmd: string) => string;
  commandSelectFailed: (cmd: string) => string;
  prefillFailed: string;
  submitFailed: string;
  compactingSend: string;
  runningSend: string;
  writeContentFailed: string;
  domTargetNotFound: string;
  domTargetDisabled: string;
  hostCommandsUnavailable: string;
  hostCommandUnsupported: string;
  hostCommandFailed: string;
  followTargetNotFound: string;
  followTargetDisabled: string;
}

const EN_EXECUTOR_ERRORS: ExecutorErrorStrings = {
  noComposer: 'Active conversation composer not found',
  noEditor: 'Editable input field not found',
  compactingExec: 'Conversation is compacting; cannot run now',
  runningExec: 'Conversation is running; cannot run now',
  hasDraft: 'Input has an unsent draft; clear or send it first',
  writeCommandFailed: 'Could not insert command into input',
  commandNotFound: (cmd) => `/${cmd} command not found in this version`,
  commandSelectFailed: (cmd) => `Could not select /${cmd} command`,
  prefillFailed: 'Failed to fill command',
  submitFailed: 'Could not auto-submit; press Enter to send',
  compactingSend: 'Conversation is compacting; cannot send now',
  runningSend: 'Conversation is running; cannot send now',
  writeContentFailed: 'Could not write text into input',
  domTargetNotFound: 'Target button not found on this page',
  domTargetDisabled: 'Target action is currently unavailable',
  hostCommandsUnavailable: 'Host command service unavailable',
  hostCommandUnsupported: 'Command not supported in this version',
  hostCommandFailed: 'Command execution failed',
  followTargetNotFound: 'Target entry not found on this page',
  followTargetDisabled: 'Target entry is currently unavailable',
};

const ZH_EXECUTOR_ERRORS: ExecutorErrorStrings = {
  noComposer: '未找到当前会话输入框',
  noEditor: '未找到可编辑输入区',
  compactingExec: '会话正在压缩，暂不可执行',
  runningExec: '会话运行中，暂不可执行',
  hasDraft: '输入框有未发内容，请先清空或发送',
  writeCommandFailed: '无法向输入框写入指令',
  commandNotFound: (cmd) => `当前版本未找到 /${cmd} 指令`,
  commandSelectFailed: (cmd) => `无法选中 /${cmd} 指令`,
  prefillFailed: '未能填入指令',
  submitFailed: '未能自动提交，请按回车发送',
  compactingSend: '会话正在压缩，暂不可发送',
  runningSend: '会话运行中，暂不可发送',
  writeContentFailed: '无法向输入框写入内容',
  domTargetNotFound: '当前页面未找到对应按钮',
  domTargetDisabled: '目标操作当前不可用',
  hostCommandsUnavailable: '宿主命令服务不可用',
  hostCommandUnsupported: '当前版本不支持该命令',
  hostCommandFailed: '命令执行失败',
  followTargetNotFound: '当前页面未找到对应入口',
  followTargetDisabled: '该入口当前不可用',
};

function getExecutorErrors(locale: UiLocale | undefined): ExecutorErrorStrings {
  return locale === 'zh' ? ZH_EXECUTOR_ERRORS : EN_EXECUTOR_ERRORS;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => window.requestAnimationFrame(() => resolve()));
}

async function waitFor<T>(
  predicate: () => T | null | undefined | false,
  timeoutMs: number,
  intervalMs = 24
): Promise<T | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const hit = predicate();
    if (hit) return hit;
    await sleep(intervalMs);
  }
  const last = predicate();
  return last || null;
}

function isVisible(el: HTMLElement): boolean {
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function focusEditorAtEnd(editor: HTMLElement): void {
  editor.focus({ preventScroll: true });
  if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
    const len = editor.value.length;
    editor.setSelectionRange(len, len);
    return;
  }
  try {
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  } catch {
    // Ignore selection failures on restricted editors.
  }
}

async function insertTextIntoEditor(editor: HTMLElement, text: string): Promise<boolean> {
  const needle = text.trim();
  const hasInserted = () =>
    needle.length > 0
      ? readEditorPlainText(editor).includes(needle)
      : (editor.textContent || '').length > 0;

  focusEditorAtEnd(editor);

  if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
    const proto =
      editor instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    const nextValue = editor.value + text;
    if (setter) {
      setter.call(editor, nextValue);
    } else {
      editor.value = nextValue;
    }
    editor.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        inputType: 'insertText',
        data: text,
      })
    );
    return hasInserted();
  }

  try {
    document.execCommand('insertText', false, text);
  } catch {
    // Fall through to InputEvent path below.
  }
  // Lexical commits beforeinput/insertText asynchronously in a microtask/frame; wait before checking DOM.
  if (await waitFor(hasInserted, 120, 16)) {
    return true;
  }

  try {
    focusEditorAtEnd(editor);
    editor.dispatchEvent(
      new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertText',
        data: text,
      })
    );
  } catch {
    // Ignore synthetic beforeinput failure.
  }
  return Boolean(await waitFor(hasInserted, 120, 16));
}

async function clearInsertedText(editor: HTMLElement): Promise<void> {
  focusEditorAtEnd(editor);
  if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
    const proto =
      editor instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(editor, '');
    else editor.value = '';
    editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
    return;
  }

  try {
    document.execCommand('selectAll', false);
    editor.dispatchEvent(
      new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        inputType: 'deleteContentBackward',
      })
    );
    await nextFrame();
    if (readEditorPlainText(editor).length > 0) {
      document.execCommand('selectAll', false);
      document.execCommand('delete', false);
      await nextFrame();
    }
  } catch {
    // Best-effort cleanup on abort.
  }
}

function dispatchKey(editor: HTMLElement, key: 'Enter' | 'Tab'): void {
  const code = key;
  const keyCode = key === 'Enter' ? 13 : 9;
  editor.dispatchEvent(
    new KeyboardEvent('keydown', {
      key,
      code,
      keyCode,
      which: keyCode,
      bubbles: true,
      cancelable: true,
    })
  );
}

function collectVisibleSlashOptions(editor: HTMLElement): HTMLElement[] {
  const results: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();

  const controlsId = editor.getAttribute('aria-controls');
  if (controlsId) {
    const controlled = document.getElementById(controlsId);
    if (controlled) {
      for (const opt of controlled.querySelectorAll<HTMLElement>('[role="option"], [role="menuitem"]')) {
        if (isVisible(opt) && !seen.has(opt)) {
          seen.add(opt);
          results.push(opt);
        }
      }
    }
  }

  for (const opt of document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')) {
    if (isVisible(opt) && !seen.has(opt)) {
      seen.add(opt);
      results.push(opt);
    }
  }

  return results;
}

function isOptionSelected(editor: HTMLElement, option: HTMLElement): boolean {
  if (option.getAttribute('aria-selected') === 'true') return true;
  const activeId = editor.getAttribute('aria-activedescendant');
  return Boolean(activeId && option.id && activeId === option.id);
}

function isComboboxClosed(editor: HTMLElement): boolean {
  return editor.getAttribute('aria-expanded') !== 'true';
}

async function selectSlashOption(editor: HTMLElement, option: HTMLElement): Promise<boolean> {
  await nextFrame();
  if (!isOptionSelected(editor, option)) {
    option.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    option.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    await sleep(45);
  }

  // Prefer Tab when the target option is already active (LexicalTypeaheadMenuPlugin accepts on
  // KEY_TAB_COMMAND immediately and never submits the composer).
  if (!isComboboxClosed(editor) && isOptionSelected(editor, option)) {
    editor.focus({ preventScroll: true });
    dispatchKey(editor, 'Tab');
    const closedByTab = await waitFor(() => isComboboxClosed(editor), 160, 20);
    if (closedByTab) return true;
  }

  // Fallback to direct option click for host versions that bind selection on click.
  option.click();
  const closedByClick = await waitFor(() => isComboboxClosed(editor), 160, 20);
  if (closedByClick) return true;

  return false;
}

async function submitComposer(composerBox: HTMLElement, editor: HTMLElement): Promise<boolean> {
  const sendBtn = await waitFor(() => {
    const btn = findSendButton(composerBox);
    return btn && !btn.disabled ? btn : null;
  }, 280, 24);

  if (sendBtn) {
    sendBtn.click();
  } else {
    focusEditorAtEnd(editor);
    dispatchKey(editor, 'Enter');
  }

  const submitted = await waitFor(
    () => !hasComposerDraft(composerBox, editor) || isComposerRunning(composerBox),
    480,
    30
  );
  return Boolean(submitted);
}

export const SILENT_SLASH_ROOT_ATTR = 'data-agt-silent-slash';
export const SILENT_SLASH_COMPOSER_ATTR = 'data-agt-silent-composer';

let silentSlashDepth = 0;

function beginSilentSlashExecution(
  composerBox: HTMLElement,
  mode: 'send' | 'prefill'
): () => void {
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  silentSlashDepth += 1;
  const prevComposerAttr = composerBox.getAttribute(SILENT_SLASH_COMPOSER_ATTR);
  root?.setAttribute(SILENT_SLASH_ROOT_ATTR, mode);
  composerBox.setAttribute(SILENT_SLASH_COMPOSER_ATTR, mode);

  let released = false;
  return () => {
    if (released) return;
    released = true;
    silentSlashDepth = Math.max(0, silentSlashDepth - 1);
    if (silentSlashDepth === 0) {
      root?.removeAttribute(SILENT_SLASH_ROOT_ATTR);
    }
    if (prevComposerAttr === null) {
      composerBox.removeAttribute(SILENT_SLASH_COMPOSER_ATTR);
    } else {
      composerBox.setAttribute(SILENT_SLASH_COMPOSER_ATTR, prevComposerAttr);
    }
  };
}

async function runSlashCommandAction(
  composerBox: HTMLElement | null,
  command: string,
  mode: 'send' | 'prefill',
  err: ExecutorErrorStrings
): Promise<ActionRunResult> {
  if (!composerBox || !composerBox.isConnected) {
    return { ok: false, reason: err.noComposer };
  }
  const editor = findComposerEditor(composerBox);
  if (!editor) {
    return { ok: false, reason: err.noEditor };
  }
  if (mode === 'send' && isComposerCompacting(composerBox)) {
    return { ok: false, reason: err.compactingExec };
  }
  if (mode === 'send' && isComposerRunning(composerBox)) {
    return { ok: false, reason: err.runningExec };
  }
  if (hasComposerDraft(composerBox, editor)) {
    return { ok: false, reason: err.hasDraft };
  }

  // Primary zero-flash path: invoke AgentInputBox.handleSubmit directly without touching editor DOM.
  if (mode === 'send') {
    const direct = findComposerDirectSlashSubmitter(composerBox, command, editor);
    if (direct) {
      try {
        await direct.submit();
        return { ok: true };
      } catch {
        // Avoid double-submitting if the host already began running or compacting.
        if (isComposerRunning(composerBox) || isComposerCompacting(composerBox)) {
          return { ok: true };
        }
      }
    }
  }

  const endSilent = beginSilentSlashExecution(composerBox, mode);
  try {
    editor.focus({ preventScroll: true });
    await nextFrame();

    const text = `/${command}`;
    if (!(await insertTextIntoEditor(editor, text))) {
      return { ok: false, reason: err.writeCommandFailed };
    }

    // Wait for ARIA combobox menu so Antigravity converts /<command> into its native command chip.
    const menuState = await waitFor(() => {
      const options = collectVisibleSlashOptions(editor);
      return options.length > 0 ? { opened: true, options } : null;
    }, 460, 24);

    if (menuState && menuState.options.length > 0) {
      const matched = menuState.options.find((opt) =>
        matchSlashOptionText(opt.innerText || opt.textContent || '', command)
      );
      if (!matched) {
        await clearInsertedText(editor);
        return { ok: false, reason: err.commandNotFound(command) };
      }

      const selected = await selectSlashOption(editor, matched);
      if (!selected) {
        await clearInsertedText(editor);
        return { ok: false, reason: err.commandSelectFailed(command) };
      }
      await nextFrame();
    } else if (mode === 'prefill') {
      // Plain-text fallback when a host version does not open a slash combobox menu.
      await insertTextIntoEditor(editor, ' ');
    }

    if (mode === 'prefill') {
      endSilent();
      focusEditorAtEnd(editor);
      if (readEditorPlainText(editor).length === 0 && !editor.querySelector('[data-lexical-decorator="true"]')) {
        return { ok: false, reason: err.prefillFailed };
      }
      return { ok: true };
    }

    const submitted = await submitComposer(composerBox, editor);
    if (!submitted) {
      return { ok: false, reason: err.submitFailed };
    }
    return { ok: true };
  } finally {
    endSilent();
  }
}

async function runPromptSnippetAction(
  composerBox: HTMLElement | null,
  text: string,
  mode: 'prefill' | 'send',
  err: ExecutorErrorStrings
): Promise<ActionRunResult> {
  if (!composerBox || !composerBox.isConnected) {
    return { ok: false, reason: err.noComposer };
  }
  const editor = findComposerEditor(composerBox);
  if (!editor) {
    return { ok: false, reason: err.noEditor };
  }
  if (mode === 'send' && isComposerCompacting(composerBox)) {
    return { ok: false, reason: err.compactingSend };
  }
  if (mode === 'send' && isComposerRunning(composerBox)) {
    return { ok: false, reason: err.runningSend };
  }
  if (hasComposerDraft(composerBox, editor)) {
    return { ok: false, reason: err.hasDraft };
  }

  editor.focus({ preventScroll: true });
  await nextFrame();

  if (!(await insertTextIntoEditor(editor, text))) {
    return { ok: false, reason: err.writeContentFailed };
  }
  if (mode === 'prefill') {
    return { ok: true };
  }

  const submitted = await submitComposer(composerBox, editor);
  return submitted ? { ok: true } : { ok: false, reason: err.submitFailed };
}

function runDomClickAction(
  selectors: readonly string[],
  err: ExecutorErrorStrings
): ActionRunResult {
  const target = findDomTarget(selectors);
  if (!target) {
    return { ok: false, reason: err.domTargetNotFound };
  }
  if ('disabled' in target && (target as HTMLButtonElement).disabled) {
    return { ok: false, reason: err.domTargetDisabled };
  }
  target.click();
  return { ok: true };
}

async function runHostCommandAction(
  commandId: string,
  followClick: readonly string[] | undefined,
  err: ExecutorErrorStrings,
  getCommandsService?: () => CommandsService | null
): Promise<ActionRunResult> {
  const svc = getCommandsService ? getCommandsService() : findCommandsService();
  if (!svc) {
    return { ok: false, reason: err.hostCommandsUnavailable };
  }
  if (typeof svc.hasHandler === 'function' && !svc.hasHandler(commandId)) {
    return { ok: false, reason: err.hostCommandUnsupported };
  }
  try {
    await svc.executeCommand(commandId);
  } catch {
    return { ok: false, reason: err.hostCommandFailed };
  }
  if (!followClick || followClick.length === 0) {
    return { ok: true };
  }
  const target = await waitFor(() => findDomTarget(followClick), 800, 24);
  if (!target) {
    return { ok: false, reason: err.followTargetNotFound };
  }
  if ((target as HTMLButtonElement).disabled || target.getAttribute('aria-disabled') === 'true') {
    return { ok: false, reason: err.followTargetDisabled };
  }
  target.click();
  return { ok: true };
}

/**
 * Executes a registered quick action using update-resilient DOM/ARIA strategies first.
 */
export async function executeQuickAction(
  action: QuickActionDef,
  ctx: ActionRunContext
): Promise<ActionRunResult> {
  const err = getExecutorErrors(ctx.locale);
  switch (action.kind.type) {
    case 'slash-command':
      return runSlashCommandAction(ctx.composerBox, action.kind.command, action.kind.mode, err);
    case 'dom-click':
      return runDomClickAction(action.kind.selectors, err);
    case 'host-command':
      return runHostCommandAction(
        action.kind.commandId,
        action.kind.followClick,
        err,
        ctx.getCommandsService
      );
    case 'prompt-snippet':
      return runPromptSnippetAction(ctx.composerBox, action.kind.text, action.kind.mode, err);
  }
}
