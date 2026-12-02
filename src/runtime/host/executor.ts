import { matchSlashOptionText, type QuickActionDef } from '../../shared/actions.ts';
import {
  findCommandsService,
  findComposerEditor,
  findDomTarget,
  findSendButton,
  hasComposerDraft,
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

function insertTextIntoEditor(editor: HTMLElement, text: string): boolean {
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
    return readEditorPlainText(editor).includes(text.trim());
  }

  try {
    document.execCommand('insertText', false, text);
  } catch {
    // Fall through to InputEvent path below.
  }
  if (readEditorPlainText(editor).includes(text.trim())) {
    return true;
  }

  try {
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
  return readEditorPlainText(editor).includes(text.trim());
}

function clearInsertedText(editor: HTMLElement): void {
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
    if (readEditorPlainText(editor).length > 0) {
      document.execCommand('delete', false);
    }
  } catch {
    // Best-effort cleanup on abort.
  }
}

function dispatchEnter(editor: HTMLElement): void {
  editor.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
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

  if (isOptionSelected(editor, option)) {
    editor.focus({ preventScroll: true });
    dispatchEnter(editor);
    const closedByEnter = await waitFor(() => isComboboxClosed(editor), 180, 20);
    if (closedByEnter) return true;
  }

  // Fallback to direct click (without blurring mousedown) if Enter did not close the menu.
  option.click();
  const closedByClick = await waitFor(() => isComboboxClosed(editor), 180, 20);
  return Boolean(closedByClick);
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
    dispatchEnter(editor);
  }

  const submitted = await waitFor(
    () => !hasComposerDraft(composerBox, editor) || isComposerRunning(composerBox),
    480,
    30
  );
  return Boolean(submitted);
}

async function runSlashCommandAction(
  composerBox: HTMLElement | null,
  command: string,
  mode: 'send' | 'prefill'
): Promise<ActionRunResult> {
  if (!composerBox || !composerBox.isConnected) {
    return { ok: false, reason: '未找到当前会话输入框' };
  }
  const editor = findComposerEditor(composerBox);
  if (!editor) {
    return { ok: false, reason: '未找到可编辑输入区' };
  }
  if (mode === 'send' && isComposerRunning(composerBox)) {
    return { ok: false, reason: '回答生成中，暂不可执行' };
  }
  if (hasComposerDraft(composerBox, editor)) {
    return { ok: false, reason: '输入框有未发内容，请先清空或发送' };
  }

  editor.focus({ preventScroll: true });
  await nextFrame();

  const text = mode === 'prefill' ? `/${command} ` : `/${command}`;
  if (!insertTextIntoEditor(editor, text)) {
    return { ok: false, reason: '无法向输入框写入指令' };
  }

  if (mode === 'prefill') {
    return { ok: true };
  }

  // Wait for ARIA combobox menu if the host provides slash autocomplete.
  const menuState = await waitFor(() => {
    const options = collectVisibleSlashOptions(editor);
    return options.length > 0 ? { opened: true, options } : null;
  }, 460, 24);

  if (menuState && menuState.options.length > 0) {
    const matched = menuState.options.find((opt) =>
      matchSlashOptionText(opt.innerText || opt.textContent || '', command)
    );
    if (!matched) {
      clearInsertedText(editor);
      return { ok: false, reason: `当前版本未找到 /${command} 指令` };
    }

    const selected = await selectSlashOption(editor, matched);
    if (!selected) {
      clearInsertedText(editor);
      return { ok: false, reason: `无法选中 /${command} 指令` };
    }
    await nextFrame();
  }

  const submitted = await submitComposer(composerBox, editor);
  if (!submitted) {
    return { ok: false, reason: '未能自动提交，请按回车发送' };
  }
  return { ok: true };
}

async function runPromptSnippetAction(
  composerBox: HTMLElement | null,
  text: string,
  mode: 'prefill' | 'send'
): Promise<ActionRunResult> {
  if (!composerBox || !composerBox.isConnected) {
    return { ok: false, reason: '未找到当前会话输入框' };
  }
  const editor = findComposerEditor(composerBox);
  if (!editor) {
    return { ok: false, reason: '未找到可编辑输入区' };
  }
  if (mode === 'send' && isComposerRunning(composerBox)) {
    return { ok: false, reason: '回答生成中，暂不可发送' };
  }
  if (hasComposerDraft(composerBox, editor)) {
    return { ok: false, reason: '输入框有未发内容，请先清空或发送' };
  }

  editor.focus({ preventScroll: true });
  await nextFrame();

  if (!insertTextIntoEditor(editor, text)) {
    return { ok: false, reason: '无法向输入框写入内容' };
  }
  if (mode === 'prefill') {
    return { ok: true };
  }

  const submitted = await submitComposer(composerBox, editor);
  return submitted ? { ok: true } : { ok: false, reason: '未能自动提交，请按回车发送' };
}

function runDomClickAction(selectors: readonly string[]): ActionRunResult {
  const target = findDomTarget(selectors);
  if (!target) {
    return { ok: false, reason: '当前页面未找到对应按钮' };
  }
  if ('disabled' in target && (target as HTMLButtonElement).disabled) {
    return { ok: false, reason: '目标操作当前不可用' };
  }
  target.click();
  return { ok: true };
}

async function runHostCommandAction(
  commandId: string,
  getCommandsService?: () => CommandsService | null
): Promise<ActionRunResult> {
  const svc = getCommandsService ? getCommandsService() : findCommandsService();
  if (!svc) {
    return { ok: false, reason: '宿主命令服务不可用' };
  }
  if (typeof svc.hasHandler === 'function' && !svc.hasHandler(commandId)) {
    return { ok: false, reason: '当前版本不支持该命令' };
  }
  try {
    await svc.executeCommand(commandId);
    return { ok: true };
  } catch {
    return { ok: false, reason: '命令执行失败' };
  }
}

/**
 * Executes a registered quick action using update-resilient DOM/ARIA strategies first.
 */
export async function executeQuickAction(
  action: QuickActionDef,
  ctx: ActionRunContext
): Promise<ActionRunResult> {
  switch (action.kind.type) {
    case 'slash-command':
      return runSlashCommandAction(ctx.composerBox, action.kind.command, action.kind.mode);
    case 'dom-click':
      return runDomClickAction(action.kind.selectors);
    case 'host-command':
      return runHostCommandAction(action.kind.commandId, ctx.getCommandsService);
    case 'prompt-snippet':
      return runPromptSnippetAction(ctx.composerBox, action.kind.text, action.kind.mode);
  }
}
