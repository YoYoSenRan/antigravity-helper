import type { ThemeConfig } from '../../../shared/core/config.ts';
import { RPC_MAX_REASSEMBLED_CHARS } from '../../../shared/core/rpc.ts';
import { resolveUiLocale, type UiLocale } from '../../../shared/features/i18n.ts';
import {
  computeTargetDimensions,
  formatFileLinkSnippet,
  inferTextPasteExt,
  INPUT_IMAGE_BATCH_THRESHOLD,
  INPUT_MAX_PASTE_FILE_BYTES,
  INPUT_MAX_PASTE_TEXT_BYTES,
  INPUT_ONE_MIB,
  isEphemeralSandboxPath,
  isImageLikeFile,
  normalizeInputAssistConfig,
  parseSshCommandToTarget,
  resolveImageCompressPlan,
  shouldCollapseFileToLink,
  shouldCollapseImageBatchToPaths,
  shouldCompressImageFile,
  type InputAssistConfig,
} from '../../../shared/features/input-assist.ts';
import { findComposerEditor, getActiveConversationId, SELECTORS } from '../../host/adapter.ts';
import { callDaemon, isDaemonRpcAvailable, subscribeLiveConfig } from '../../host/rpc.ts';

export const INPUT_ASSIST_TOAST_ID = 'agt-input-assist-toast';

const IMAGE_COMPRESS_CONCURRENCY = 3;
const SAFE_INLINE_FALLBACK_MAX_BYTES = 512 * 1024;
const SAFE_RPC_TEXT_PAYLOAD_MAX_CHARS = Math.max(
  1024 * 1024,
  RPC_MAX_REASSEMBLED_CHARS - 256 * 1024
);

interface CompressedImageOutcome {
  file: File;
  compressed: boolean;
  beforeBytes: number;
  afterBytes: number;
}

interface TransferExtras {
  plainText?: string;
  htmlText?: string;
  uriList?: string;
  clientX?: number;
  clientY?: number;
}

function fmtBytes(n: number): string {
  return n >= INPUT_ONE_MIB
    ? `${(n / INPUT_ONE_MIB).toFixed(1)} MB`
    : `${Math.max(1, Math.round(n / 1024))} KB`;
}

function replaceImageExt(name: string, nextExt: string): string {
  const clean = String(name || 'image').trim() || 'image';
  const dot = clean.lastIndexOf('.');
  const stem = dot > 0 ? clean.slice(0, dot) : clean;
  return `${stem}.${nextExt}`;
}

function sourceHasTransparency(src: CanvasImageSource, w: number, h: number): boolean {
  try {
    const probe = document.createElement('canvas');
    probe.width = Math.min(64, w);
    probe.height = Math.min(64, h);
    const pctx = probe.getContext('2d', { alpha: true, willReadFrequently: true });
    if (!pctx) return false;
    pctx.drawImage(src, 0, 0, probe.width, probe.height);
    const data = pctx.getImageData(0, 0, probe.width, probe.height).data;
    probe.width = 0;
    probe.height = 0;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] < 250) return true;
    }
  } catch {
    // Ignore tainted or unsupported canvas probe.
  }
  return false;
}

function encodeCanvasBlob(
  canvas: HTMLCanvasElement,
  mime: string,
  quality: number
): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), mime, quality);
    } catch {
      resolve(null);
    }
  });
}

async function decodeImageSource(
  file: File
): Promise<{ src: CanvasImageSource; width: number; height: number; release: () => void } | null> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file);
      return {
        src: bmp,
        width: bmp.width,
        height: bmp.height,
        release: () => {
          try {
            bmp.close();
          } catch {}
        },
      };
    } catch {
      // Fall back to Image element decoding below.
    }
  }
  if (typeof Image === 'function' && typeof URL?.createObjectURL === 'function') {
    const objUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('decode failed'));
        el.src = objUrl;
      });
      return {
        src: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        release: () => {
          try {
            URL.revokeObjectURL(objUrl);
          } catch {}
        },
      };
    } catch {
      try {
        URL.revokeObjectURL(objUrl);
      } catch {}
    }
  }
  return null;
}

async function compressImageFileInBrowser(
  file: File,
  qualityPct = 85
): Promise<CompressedImageOutcome> {
  const beforeBytes = file.size || 0;
  const fallback: CompressedImageOutcome = {
    file,
    compressed: false,
    beforeBytes,
    afterBytes: beforeBytes,
  };
  if (typeof document === 'undefined') return fallback;

  const plan = resolveImageCompressPlan(qualityPct);
  const decoded = await decodeImageSource(file);
  if (!decoded || decoded.width < 2 || decoded.height < 2) {
    decoded?.release();
    return fallback;
  }

  const canvas = document.createElement('canvas');
  try {
    const dim = computeTargetDimensions(decoded.width, decoded.height, plan.maxEdge);
    canvas.width = dim.width;
    canvas.height = dim.height;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return fallback;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(decoded.src, 0, 0, dim.width, dim.height);

    const srcMime = String(file.type || '').toLowerCase();
    const mayHaveAlpha =
      srcMime === 'image/png' ||
      srcMime === 'image/webp' ||
      srcMime === 'image/avif' ||
      /\.(?:png|webp|avif)$/i.test(file.name || '');
    const hasAlpha = mayHaveAlpha ? sourceHasTransparency(decoded.src, dim.width, dim.height) : false;

    let best: { blob: Blob; ext: string; mime: string } | null = null;
    if (hasAlpha) {
      const webp = await encodeCanvasBlob(canvas, 'image/webp', plan.quality);
      if (webp && webp.type === 'image/webp' && webp.size > 0) {
        best = { blob: webp, ext: 'webp', mime: 'image/webp' };
      }
    } else {
      const jpeg = await encodeCanvasBlob(canvas, 'image/jpeg', plan.quality);
      if (jpeg && jpeg.size > 0) {
        best = { blob: jpeg, ext: 'jpg', mime: 'image/jpeg' };
      }
      if (!best || best.blob.size >= beforeBytes * 0.92) {
        const webp = await encodeCanvasBlob(canvas, 'image/webp', plan.quality);
        if (webp && webp.type === 'image/webp' && webp.size > 0 && (!best || webp.size < best.blob.size)) {
          best = { blob: webp, ext: 'webp', mime: 'image/webp' };
        }
      }
    }
    if (!best || best.blob.size >= beforeBytes * 0.92) return fallback;
    const outFile = new File([best.blob], replaceImageExt(file.name, best.ext), {
      type: best.mime,
      lastModified: file.lastModified || Date.now(),
    });
    return {
      file: outFile,
      compressed: true,
      beforeBytes,
      afterBytes: outFile.size,
    };
  } catch {
    return fallback;
  } finally {
    decoded.release();
    canvas.width = 0;
    canvas.height = 0;
  }
}

async function compressImageBatch(
  files: File[],
  enabled: boolean,
  qualityPct: number
): Promise<{ outFiles: File[]; shrunkCount: number; beforeBytes: number; afterBytes: number }> {
  const results = new Array<CompressedImageOutcome>(files.length);
  let cursor = 0;
  const workerCount = Math.min(IMAGE_COMPRESS_CONCURRENCY, Math.max(1, files.length));
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < files.length) {
      const idx = cursor;
      cursor += 1;
      const f = files[idx];
      results[idx] = shouldCompressImageFile(f, { enabled })
        ? await compressImageFileInBrowser(f, qualityPct)
        : {
            file: f,
            compressed: false,
            beforeBytes: f.size || 0,
            afterBytes: f.size || 0,
          };
    }
  });
  await Promise.all(workers);

  const shrunk = results.filter((r) => r.compressed);
  return {
    outFiles: results.map((r) => r.file),
    shrunkCount: shrunk.length,
    beforeBytes: shrunk.reduce((s, r) => s + r.beforeBytes, 0),
    afterBytes: shrunk.reduce((s, r) => s + r.afterBytes, 0),
  };
}

function captureTransferExtras(
  e: ClipboardEvent | DragEvent,
  dt: DataTransfer | null
): TransferExtras {
  const extras: TransferExtras = {};
  if (dt) {
    try {
      const plain = dt.getData('text/plain');
      if (plain) extras.plainText = plain;
      const html = dt.getData('text/html');
      if (html) extras.htmlText = html;
      const uriList = dt.getData('text/uri-list');
      if (uriList) extras.uriList = uriList;
    } catch {
      // Ignore restricted DataTransfer reads.
    }
  }
  if ('clientX' in e && typeof e.clientX === 'number') {
    extras.clientX = e.clientX;
    extras.clientY = e.clientY;
  }
  return extras;
}

function redispatchFilesEvent(
  target: HTMLElement,
  kind: 'paste' | 'drop',
  files: File[],
  extras?: TransferExtras
): boolean {
  if (typeof DataTransfer !== 'function' || !files.length || !target.isConnected) return false;
  try {
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(f);
    if (extras?.plainText) {
      try {
        dt.setData('text/plain', extras.plainText);
      } catch {}
    }
    if (extras?.htmlText) {
      try {
        dt.setData('text/html', extras.htmlText);
      } catch {}
    }
    if (extras?.uriList) {
      try {
        dt.setData('text/uri-list', extras.uriList);
      } catch {}
    }
    if (kind === 'paste') {
      const ev =
        typeof ClipboardEvent === 'function'
          ? new ClipboardEvent('paste', {
              bubbles: true,
              cancelable: true,
              composed: true,
              clipboardData: dt,
            })
          : new Event('paste', { bubbles: true, cancelable: true, composed: true });
      if (!('clipboardData' in ev) || !(ev as ClipboardEvent).clipboardData?.files?.length) {
        Object.defineProperty(ev, 'clipboardData', { value: dt, configurable: true });
      }
      target.dispatchEvent(ev);
      return true;
    }
    const ev =
      typeof DragEvent === 'function'
        ? new DragEvent('drop', {
            bubbles: true,
            cancelable: true,
            composed: true,
            dataTransfer: dt,
            clientX: extras?.clientX ?? 0,
            clientY: extras?.clientY ?? 0,
          })
        : new Event('drop', { bubbles: true, cancelable: true, composed: true });
    if (!('dataTransfer' in ev) || !(ev as DragEvent).dataTransfer?.files?.length) {
      Object.defineProperty(ev, 'dataTransfer', { value: dt, configurable: true });
    }
    target.dispatchEvent(ev);
    return true;
  } catch {
    return false;
  }
}

function clearHostDragState(target: HTMLElement): void {
  if (!target.isConnected) return;
  try {
    const ev =
      typeof DragEvent === 'function'
        ? new DragEvent('dragleave', { bubbles: true, cancelable: true, composed: true })
        : new Event('dragleave', { bubbles: true, cancelable: true, composed: true });
    target.dispatchEvent(ev);
  } catch {
    // Best-effort drag overlay release.
  }
}

async function encodeFileAsBase64Async(file: File): Promise<string> {
  if (typeof FileReader === 'function') {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.onerror = () => reject(new Error('FileReader failed'));
      reader.readAsDataURL(file);
    });
    const comma = dataUrl.indexOf(',');
    if (comma >= 0) {
      return dataUrl.slice(comma + 1);
    }
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + chunk)));
  }
  return btoa(binary);
}

function setNativeInputValue(
  el: HTMLInputElement | HTMLTextAreaElement,
  value: string,
  caretPos?: number
): void {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  if (typeof caretPos === 'number' && typeof el.setSelectionRange === 'function') {
    try {
      el.setSelectionRange(caretPos, caretPos);
    } catch {
      // Ignore input types that disallow selection ranges.
    }
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function resolveEditableComposerTarget(rawTarget: HTMLElement): HTMLElement | null {
  if (!rawTarget.isConnected) return null;
  if (rawTarget instanceof HTMLTextAreaElement || rawTarget instanceof HTMLInputElement) {
    return rawTarget;
  }
  const directEditable = rawTarget.closest<HTMLElement>('[contenteditable="true"]');
  if (directEditable && directEditable.isConnected) {
    return directEditable;
  }
  const box =
    rawTarget.closest<HTMLElement>(SELECTORS.composerBox) ??
    rawTarget.closest<HTMLElement>(SELECTORS.composerSurface) ??
    rawTarget.closest<HTMLElement>('[data-testid="agent-input-box"]');
  if (box) {
    const editor = findComposerEditor(box);
    if (editor && editor.isConnected) return editor;
  }
  return null;
}

function insertPlainText(target: HTMLElement, snippet: string): boolean {
  const editable = resolveEditableComposerTarget(target);
  if (!editable || !editable.isConnected) return false;
  editable.focus();
  if (editable instanceof HTMLTextAreaElement || editable instanceof HTMLInputElement) {
    const start = editable.selectionStart ?? editable.value.length;
    const end = editable.selectionEnd ?? editable.value.length;
    setNativeInputValue(
      editable,
      editable.value.slice(0, start) + snippet + editable.value.slice(end),
      start + snippet.length
    );
    return true;
  }
  if (
    typeof document !== 'undefined' &&
    document.activeElement &&
    document.activeElement !== editable &&
    !editable.contains(document.activeElement)
  ) {
    return false;
  }
  try {
    return document.execCommand('insertText', false, snippet);
  } catch {
    return false;
  }
}

function normalizeEventTargetElement(target: EventTarget | null): HTMLElement | null {
  if (!target) return null;
  if (typeof HTMLElement === 'function' && target instanceof HTMLElement) {
    return target;
  }
  const node = target as Node;
  if (node && typeof node.nodeType === 'number') {
    let cur: Node | null = node.nodeType === 1 ? node : node.parentNode;
    while (cur) {
      if (typeof HTMLElement === 'function' && cur instanceof HTMLElement) {
        return cur;
      }
      cur = cur.parentNode;
    }
  }
  return null;
}

function isSshHostInput(el: HTMLElement): boolean {
  if (!(el instanceof HTMLInputElement)) return false;
  if (el.readOnly || el.disabled) return false;
  const inputType = (el.type || 'text').toLowerCase();
  if (
    inputType === 'password' ||
    inputType === 'checkbox' ||
    inputType === 'radio' ||
    inputType === 'hidden' ||
    inputType === 'file'
  ) {
    return false;
  }
  const meta = [
    el.getAttribute('placeholder'),
    el.getAttribute('aria-label'),
    el.getAttribute('name'),
    el.id,
    el.getAttribute('data-testid'),
  ]
    .join(' ')
    .toLowerCase();
  if (/\bcommand\b/.test(meta) && !/host|user@host|remote/.test(meta)) return false;
  if (/ssh|host|user@host|remote/.test(meta)) return true;
  const dialog = el.closest('[role="dialog"]');
  if (dialog && /\bssh\b/i.test((dialog.textContent || '').slice(0, 300))) {
    const inputs = Array.from(
      dialog.querySelectorAll<HTMLInputElement>(
        'input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]):not([type="password"])'
      )
    );
    return inputs[0] === el;
  }
  return false;
}

function isChatComposerTarget(el: HTMLElement): boolean {
  return Boolean(
    el.closest('[data-testid="agent-input-box"]') ||
      el.closest(SELECTORS.composerBox) ||
      el.closest(SELECTORS.composerSurface) ||
      el.closest(
        '[aria-label="Message input"], [data-agt-i18n-orig-aria-label="Message input"]'
      )
  );
}

function resolveNativeFilePath(f: File): string {
  try {
    const native = (
      window as unknown as { electronNative?: { getPathForFile?: (file: File) => string } }
    ).electronNative;
    return native?.getPathForFile?.(f) || (f as File & { path?: string }).path || '';
  } catch {
    return '';
  }
}

export function extractUriListPaths(dt: DataTransfer | null): string[] {
  if (!dt) return [];
  const out: string[] = [];
  for (const ln of (dt.getData('text/uri-list') || '').split(/\r?\n/)) {
    const s = ln.trim();
    if (!s || s.startsWith('#') || !/^file:\/\//i.test(s)) continue;
    let rawPath = '';
    try {
      const u = new URL(s);
      if (u.hostname && u.hostname.toLowerCase() !== 'localhost') {
        rawPath = `//${u.hostname}${decodeURIComponent(u.pathname)}`;
      } else {
        rawPath = decodeURIComponent(u.pathname);
      }
    } catch {
      rawPath = s.replace(/^file:\/\/(?:localhost)?/i, '');
      try {
        rawPath = decodeURIComponent(rawPath);
      } catch {}
    }
    // Strip leading slash before Windows drive letter (`/C:/foo` -> `C:/foo`).
    if (/^\/[A-Za-z]:[\\/]/.test(rawPath)) {
      rawPath = rawPath.slice(1);
    }
    if (rawPath) out.push(rawPath);
  }
  return out;
}

function buildInputCopy(locale: UiLocale) {
  if (locale === 'zh') {
    return {
      sshExtracted: (target: string) => `已自动提取 SSH 地址：${target}`,
      longTextSaved: (size: string) => `长文本（${size}）已保存为本地文件，避免上下文溢出`,
      longTextSaveFailed: (size: string) =>
        `长文本（${size}）暂存失败，为防止输入框卡死已取消直接粘贴`,
      fileSaveFailed: (count: number) =>
        count === 1
          ? '文件暂存失败，无法生成本地路径（后台服务离线或文件无效）'
          : `${count} 个文件暂存失败，无法生成本地路径`,
      fileTooLarge: (name: string) => `${name} 超过 12 MB，请在文件管理器中直接拖入本机文件`,
      batchImages: (count: number) => `已将 ${count} 张图片转为本机绝对路径`,
      singleFilePath: (name: string, size: string) =>
        `已将 ${name}${size ? `（${size}）` : ''} 转为本地文件路径，避免上下文溢出`,
      multiFilePath: (count: number, size: string) =>
        `已将 ${count} 个文件${size ? `（共 ${size}）` : ''} 转为本地文件路径`,
      imageCompressed: (count: number, before: string, after: string, pct: number) =>
        `${count === 1 ? '图片已高清压缩' : `${count} 张图片已高清压缩`}：${before} → ${after}（节省 ${pct}%）`,
    };
  }
  return {
    sshExtracted: (target: string) => `Extracted SSH target: ${target}`,
    longTextSaved: (size: string) => `Saved long text (${size}) to local file to protect context`,
    longTextSaveFailed: (size: string) =>
      `Failed to save long text (${size}); skipped inline paste to keep the editor responsive`,
    fileSaveFailed: (count: number) =>
      count === 1
        ? 'Failed to persist pasted file to local path (daemon offline or invalid payload)'
        : `Failed to persist ${count} files to local paths`,
    fileTooLarge: (name: string) => `${name} exceeds 12 MB; copy or drop from local disk instead`,
    batchImages: (count: number) => `Converted ${count} images to local absolute paths`,
    singleFilePath: (name: string, size: string) =>
      `Converted ${name}${size ? ` (${size})` : ''} to local path to protect context`,
    multiFilePath: (count: number, size: string) =>
      `Converted ${count} files${size ? ` (${size})` : ''} to local paths`,
    imageCompressed: (count: number, before: string, after: string, pct: number) =>
      `Compressed ${count === 1 ? 'image' : `${count} images`}: ${before} → ${after} (-${pct}%)`,
  };
}

export interface MountInputAssistOptions {
  generation?: number;
}

/**
 * Mounts chat input paste & drop helpers (high-clarity >1MB image compression, long-text &
 * large non-image file path conversion, optional >9 batch image paths, and SSH command extraction)
 * with live zero-reload hot-syncing.
 */
export function mountInputAssist(
  initialConfig: ThemeConfig,
  options?: MountInputAssistOptions
): () => void {
  const expectedGen = options?.generation;
  const locale = resolveUiLocale(initialConfig);
  const copy = buildInputCopy(locale);

  let disposed = false;
  const isStale = (): boolean =>
    disposed || (expectedGen !== undefined && globalThis.__AGT_GEN__ !== expectedGen);

  let cfg: InputAssistConfig = normalizeInputAssistConfig(initialConfig.inputAssist);
  let bypassSynthetic = false;
  let isImeComposing = false;
  let pendingCompositionInsert: (() => void) | null = null;
  let pasteListener: ((e: ClipboardEvent) => void) | null = null;
  let dropListener: ((e: DragEvent) => void) | null = null;
  let compStartListener: (() => void) | null = null;
  let compEndListener: (() => void) | null = null;
  let toastTimer: number | null = null;

  const showToast = (msg: string): void => {
    if (isStale() || !msg || typeof document === 'undefined' || !document.body) return;
    let el = document.getElementById(INPUT_ASSIST_TOAST_ID);
    if (!el) {
      el = document.createElement('div');
      el.id = INPUT_ASSIST_TOAST_ID;
      el.className = 'agt-input-toast';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      el.setAttribute('data-agt-i18n-ignore', 'true');
      document.body.appendChild(el);
    }
    el.textContent = msg;
    el.setAttribute('data-open', 'true');
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toastTimer = null;
      const cur = document.getElementById(INPUT_ASSIST_TOAST_ID);
      cur?.removeAttribute('data-open');
    }, 2600);
  };

  const insertWhenReady = (
    target: HTMLElement,
    originCid: string | null,
    snippet: string,
    onInserted?: () => void
  ): void => {
    const attempt = () => {
      if (isStale() || !target.isConnected) return;
      const curCid = getActiveConversationId();
      if (originCid && curCid && curCid !== originCid) return;
      if (insertPlainText(target, snippet)) {
        onInserted?.();
      }
    };
    if (isImeComposing) {
      pendingCompositionInsert = attempt;
      return;
    }
    attempt();
  };

  const resolveOrPersistFile = async (
    f: File
  ): Promise<{ path: string; bytes: number; name: string } | null> => {
    if (isStale()) return null;
    const nativePath = resolveNativeFilePath(f);
    if (nativePath && !isEphemeralSandboxPath(nativePath)) {
      return {
        path: nativePath,
        bytes: f.size || 0,
        name: f.name || nativePath.split(/[/\\]/).pop() || 'file',
      };
    }
    if ((f.size || 0) === 0) {
      return nativePath
        ? {
            path: nativePath,
            bytes: 0,
            name: f.name || nativePath.split(/[/\\]/).pop() || 'file',
          }
        : null;
    }
    if ((f.size || 0) > INPUT_MAX_PASTE_FILE_BYTES) {
      if (nativePath) {
        return {
          path: nativePath,
          bytes: f.size || 0,
          name: f.name || nativePath.split(/[/\\]/).pop() || 'file',
        };
      }
      showToast(copy.fileTooLarge(f.name || 'file'));
      return null;
    }
    if (!isDaemonRpcAvailable()) {
      if (nativePath) {
        return {
          path: nativePath,
          bytes: f.size || 0,
          name: f.name || nativePath.split(/[/\\]/).pop() || 'file',
        };
      }
      return null;
    }
    try {
      const base64 = await encodeFileAsBase64Async(f);
      if (isStale() || !base64) return null;
      const saved = await callDaemon(
        'input.saveFileAttachment',
        {
          filename: f.name || 'pasted-file.bin',
          base64,
        },
        15_000
      );
      if (saved?.ok && saved.path) {
        return {
          path: saved.path,
          bytes: saved.bytes ?? f.size ?? 0,
          name: saved.name || f.name || 'file',
        };
      }
    } catch {
      // Fall back to nativePath if available.
    }
    if (nativePath) {
      return {
        path: nativePath,
        bytes: f.size || 0,
        name: f.name || nativePath.split(/[/\\]/).pop() || 'file',
      };
    }
    return null;
  };

  const collapseFilesToLinks = (
    target: HTMLElement,
    kind: 'paste' | 'drop',
    files: File[],
    plainPathMode = false,
    extras?: TransferExtras
  ): void => {
    const originCid = getActiveConversationId();
    const editorTarget = resolveEditableComposerTarget(target) ?? target;
    void (async () => {
      const resolved: Array<{ file: File; item: { path: string; bytes: number; name: string } | null }> = [];
      // Persist sequentially in small batches to avoid simultaneous multi-MB base64 memory spikes.
      for (const file of files) {
        if (isStale()) return;
        const item = await resolveOrPersistFile(file);
        resolved.push({ file, item });
      }
      if (isStale() || !editorTarget.isConnected) return;
      const curCid = getActiveConversationId();
      if (originCid && curCid && curCid !== originCid) return;

      const okList = resolved
        .map((r) => r.item)
        .filter((x): x is { path: string; bytes: number; name: string } => Boolean(x && x.path));
      const failedFiles = resolved.filter((r) => !r.item || !r.item.path).map((r) => r.file);

      if (okList.length > 0) {
        const allImages = plainPathMode && resolved.every((r) => !r.item || isImageLikeFile(r.file));
        insertWhenReady(
          editorTarget,
          originCid,
          `${okList.map((x) => formatFileLinkSnippet(x.path)).join('\n')}\n`,
          () => {
            if (allImages) {
              showToast(copy.batchImages(okList.length));
              return;
            }
            const totalBytes = okList.reduce((s, x) => s + x.bytes, 0);
            const sz = totalBytes > 0 ? fmtBytes(totalBytes) : '';
            showToast(
              okList.length === 1
                ? copy.singleFilePath(okList[0].name, sz)
                : copy.multiFilePath(okList.length, sz)
            );
          }
        );
      }

      if (failedFiles.length > 0) {
        // Fallback: re-dispatch failed files back to native handler when small enough, otherwise inform the user.
        const redispatched =
          target.isConnected &&
          (() => {
            try {
              bypassSynthetic = true;
              return redispatchFilesEvent(target, kind, failedFiles, okList.length === 0 ? extras : undefined);
            } finally {
              bypassSynthetic = false;
            }
          })();
        if (!redispatched && okList.length === 0) {
          showToast(copy.fileSaveFailed(failedFiles.length));
        }
      }
    })();
  };

  const compressAndRedispatch = (
    target: HTMLElement,
    kind: 'paste' | 'drop',
    files: File[],
    extras?: TransferExtras
  ): void => {
    const originCid = getActiveConversationId();
    void compressImageBatch(files, cfg.imageCompress, cfg.imageCompressQuality).then(
      ({ outFiles, shrunkCount, beforeBytes, afterBytes }) => {
        if (isStale() || !target.isConnected) return;
        const curCid = getActiveConversationId();
        if (originCid && curCid && curCid !== originCid) return;
        let dispatched = false;
        try {
          bypassSynthetic = true;
          dispatched = redispatchFilesEvent(target, kind, outFiles, extras);
        } finally {
          bypassSynthetic = false;
        }
        if (dispatched && shrunkCount > 0) {
          const pct =
            beforeBytes > 0 ? Math.max(1, Math.round((1 - afterBytes / beforeBytes) * 100)) : 0;
          showToast(
            copy.imageCompressed(shrunkCount, fmtBytes(beforeBytes), fmtBytes(afterBytes), pct)
          );
        }
      }
    );
  };

  const handleFilesTransfer = (
    e: ClipboardEvent | DragEvent,
    kind: 'paste' | 'drop',
    target: HTMLElement,
    dt: DataTransfer | null
  ): boolean => {
    if (!dt) return false;
    const files = dt.files ? Array.from(dt.files) : [];
    const uriPaths = extractUriListPaths(dt);
    const extras = captureTransferExtras(e, dt);

    if (files.length === 0) {
      if (cfg.fileLinkPaste && uriPaths.length > 0) {
        const nonImages = uriPaths.filter((p) => !isImageLikeFile({ name: p }));
        if (nonImages.length === uriPaths.length) {
          const editorTarget = resolveEditableComposerTarget(target) ?? target;
          e.preventDefault();
          e.stopPropagation();
          if (kind === 'drop') {
            try {
              bypassSynthetic = true;
              clearHostDragState(target);
            } finally {
              bypassSynthetic = false;
            }
          }
          insertWhenReady(
            editorTarget,
            getActiveConversationId(),
            `${nonImages.map(formatFileLinkSnippet).join('\n')}\n`,
            () => {
              showToast(
                nonImages.length === 1
                  ? copy.singleFilePath(nonImages[0].split(/[/\\]/).pop() || 'file', '')
                  : copy.multiFilePath(nonImages.length, '')
              );
            }
          );
          return true;
        }
      }
      return false;
    }

    if (shouldCollapseImageBatchToPaths(files, cfg.imageBatchToPath, INPUT_IMAGE_BATCH_THRESHOLD)) {
      e.preventDefault();
      e.stopPropagation();
      if (kind === 'drop') {
        try {
          bypassSynthetic = true;
          clearHostDragState(target);
        } finally {
          bypassSynthetic = false;
        }
      }
      collapseFilesToLinks(target, kind, files, true, extras);
      return true;
    }

    const maxInlineBytes = Math.max(1, Math.min(32, cfg.fileLinkMaxMb)) * INPUT_ONE_MIB;
    const collapseList: File[] = [];
    const keepList: File[] = [];
    for (const f of files) {
      if (cfg.fileLinkPaste && shouldCollapseFileToLink(f, maxInlineBytes).collapse) {
        collapseList.push(f);
      } else {
        keepList.push(f);
      }
    }

    const hasCompressibleImage =
      cfg.imageCompress &&
      keepList.some((f) => shouldCompressImageFile(f, { enabled: cfg.imageCompress }));

    if (collapseList.length === 0 && !hasCompressibleImage) {
      return false;
    }

    e.preventDefault();
    e.stopPropagation();
    if (kind === 'drop' && keepList.length === 0) {
      try {
        bypassSynthetic = true;
        clearHostDragState(target);
      } finally {
        bypassSynthetic = false;
      }
    }
    if (collapseList.length > 0) {
      collapseFilesToLinks(target, kind, collapseList, false, keepList.length === 0 ? extras : undefined);
    }
    if (keepList.length > 0) {
      if (hasCompressibleImage) {
        compressAndRedispatch(target, kind, keepList, extras);
      } else {
        try {
          bypassSynthetic = true;
          redispatchFilesEvent(target, kind, keepList, extras);
        } finally {
          bypassSynthetic = false;
        }
      }
    }
    return true;
  };

  const unbind = (): void => {
    if (pasteListener) {
      document.removeEventListener('paste', pasteListener, true);
      pasteListener = null;
    }
    if (dropListener) {
      document.removeEventListener('drop', dropListener, true);
      dropListener = null;
    }
    if (compStartListener) {
      document.removeEventListener('compositionstart', compStartListener, true);
      compStartListener = null;
    }
    if (compEndListener) {
      document.removeEventListener('compositionend', compEndListener, true);
      compEndListener = null;
    }
    isImeComposing = false;
    pendingCompositionInsert = null;
  };

  const syncListeners = (): void => {
    unbind();
    if (isStale() || !cfg.enabled) return;
    if (
      !cfg.sshPasteParse &&
      !cfg.pasteCollapse &&
      !cfg.fileLinkPaste &&
      !cfg.imageBatchToPath &&
      !cfg.imageCompress
    ) {
      return;
    }

    compStartListener = () => {
      isImeComposing = true;
    };
    compEndListener = () => {
      isImeComposing = false;
      const deferred = pendingCompositionInsert;
      pendingCompositionInsert = null;
      if (deferred) {
        window.setTimeout(deferred, 0);
      }
    };

    pasteListener = (e: ClipboardEvent) => {
      if (bypassSynthetic || isStale()) return;
      const target = normalizeEventTargetElement(e.target);
      if (!target) return;

      if (cfg.sshPasteParse && isSshHostInput(target)) {
        const plain = e.clipboardData?.getData('text/plain') || '';
        const parsed = parseSshCommandToTarget(plain);
        if (parsed) {
          e.preventDefault();
          e.stopPropagation();
          setNativeInputValue(target as HTMLInputElement, parsed, parsed.length);
          showToast(copy.sshExtracted(parsed));
          return;
        }
      }

      if (!isChatComposerTarget(target)) return;

      if (handleFilesTransfer(e, 'paste', target, e.clipboardData)) {
        return;
      }

      if (cfg.pasteCollapse && isDaemonRpcAvailable()) {
        const plain = e.clipboardData?.getData('text/plain') || '';
        const hasFiles = Boolean(e.clipboardData?.files && e.clipboardData.files.length > 0);
        if (!hasFiles && plain.length >= cfg.pasteCollapseThreshold) {
          const bytes = new TextEncoder().encode(plain).byteLength;
          // Ensure JSON-escaped RPC payload stays strictly inside RPC_MAX_REASSEMBLED_CHARS.
          if (bytes <= INPUT_MAX_PASTE_TEXT_BYTES && JSON.stringify(plain).length <= SAFE_RPC_TEXT_PAYLOAD_MAX_CHARS) {
            const originCid = getActiveConversationId();
            const editorTarget = resolveEditableComposerTarget(target) ?? target;
            e.preventDefault();
            e.stopPropagation();
            void callDaemon(
              'input.saveTextAttachment',
              { content: plain, ext: inferTextPasteExt(plain) },
              8_000
            )
              .then((saved) => {
                if (isStale()) return;
                if (saved?.ok && saved.path) {
                  insertWhenReady(
                    editorTarget,
                    originCid,
                    `${formatFileLinkSnippet(saved.path)}\n`,
                    () => showToast(copy.longTextSaved(fmtBytes(bytes)))
                  );
                } else if (bytes <= SAFE_INLINE_FALLBACK_MAX_BYTES) {
                  insertWhenReady(editorTarget, originCid, plain);
                } else {
                  showToast(copy.longTextSaveFailed(fmtBytes(bytes)));
                }
              })
              .catch(() => {
                if (isStale()) return;
                if (bytes <= SAFE_INLINE_FALLBACK_MAX_BYTES) {
                  insertWhenReady(editorTarget, originCid, plain);
                } else {
                  showToast(copy.longTextSaveFailed(fmtBytes(bytes)));
                }
              });
          }
        }
      }
    };

    dropListener = (e: DragEvent) => {
      if (bypassSynthetic || isStale()) return;
      const target = normalizeEventTargetElement(e.target);
      if (!target || !isChatComposerTarget(target)) return;
      handleFilesTransfer(e, 'drop', target, e.dataTransfer);
    };

    document.addEventListener('compositionstart', compStartListener, true);
    document.addEventListener('compositionend', compEndListener, true);
    document.addEventListener('paste', pasteListener, true);
    document.addEventListener('drop', dropListener, true);
  };

  syncListeners();
  const unsubLive = subscribeLiveConfig((live) => {
    if (isStale() || !live.inputAssist) return;
    cfg = normalizeInputAssistConfig(live.inputAssist);
    syncListeners();
  });

  return () => {
    if (disposed) return;
    disposed = true;
    unsubLive();
    unbind();
    if (toastTimer !== null) {
      window.clearTimeout(toastTimer);
      toastTimer = null;
    }
    document.getElementById(INPUT_ASSIST_TOAST_ID)?.remove();
  };
}
