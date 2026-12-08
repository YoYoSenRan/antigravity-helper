export const INPUT_ONE_MIB = 1024 * 1024;
export const INPUT_MAX_PASTE_TEXT_BYTES = 16 * INPUT_ONE_MIB;
export const INPUT_MAX_PASTE_FILE_BYTES = 12 * INPUT_ONE_MIB;
export const INPUT_IMAGE_COMPRESS_MIN_BYTES = INPUT_ONE_MIB;
export const INPUT_IMAGE_BATCH_THRESHOLD = 9;

export interface InputAssistConfig {
  enabled: boolean;
  imageCompress: boolean;
  imageCompressQuality: number;
  pasteCollapse: boolean;
  pasteCollapseThreshold: number;
  fileLinkPaste: boolean;
  fileLinkMaxMb: number;
  imageBatchToPath: boolean;
  sshPasteParse: boolean;
}

export const DEFAULT_INPUT_ASSIST_CONFIG: InputAssistConfig = {
  enabled: true,
  imageCompress: true,
  imageCompressQuality: 85,
  pasteCollapse: true,
  pasteCollapseThreshold: 2000,
  fileLinkPaste: true,
  fileLinkMaxMb: 2,
  imageBatchToPath: false,
  sshPasteParse: true,
};

export interface InputSaveTextRequest {
  content: string;
  ext?: string;
}

export interface InputSaveTextResult {
  ok: boolean;
  path?: string;
  name?: string;
  bytes?: number;
  error?: string;
}

export interface InputSaveFileRequest {
  filename: string;
  base64: string;
}

export interface InputSaveFileResult {
  ok: boolean;
  path?: string;
  name?: string;
  bytes?: number;
  error?: string;
}

export interface ImageCompressPlan {
  qualityPct: number;
  quality: number;
  maxEdge: number;
  minBytes: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.round(Math.max(min, Math.min(max, n)));
}

export function normalizeInputAssistConfig(raw: unknown): InputAssistConfig {
  const obj = isRecord(raw) ? raw : {};
  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_INPUT_ASSIST_CONFIG.enabled,
    imageCompress:
      typeof obj.imageCompress === 'boolean'
        ? obj.imageCompress
        : DEFAULT_INPUT_ASSIST_CONFIG.imageCompress,
    imageCompressQuality: clampInt(
      obj.imageCompressQuality,
      55,
      95,
      DEFAULT_INPUT_ASSIST_CONFIG.imageCompressQuality
    ),
    pasteCollapse:
      typeof obj.pasteCollapse === 'boolean'
        ? obj.pasteCollapse
        : DEFAULT_INPUT_ASSIST_CONFIG.pasteCollapse,
    pasteCollapseThreshold: clampInt(
      obj.pasteCollapseThreshold,
      500,
      20000,
      DEFAULT_INPUT_ASSIST_CONFIG.pasteCollapseThreshold
    ),
    fileLinkPaste:
      typeof obj.fileLinkPaste === 'boolean'
        ? obj.fileLinkPaste
        : DEFAULT_INPUT_ASSIST_CONFIG.fileLinkPaste,
    fileLinkMaxMb: clampInt(
      obj.fileLinkMaxMb,
      1,
      32,
      DEFAULT_INPUT_ASSIST_CONFIG.fileLinkMaxMb
    ),
    imageBatchToPath:
      typeof obj.imageBatchToPath === 'boolean'
        ? obj.imageBatchToPath
        : DEFAULT_INPUT_ASSIST_CONFIG.imageBatchToPath,
    sshPasteParse:
      typeof obj.sshPasteParse === 'boolean'
        ? obj.sshPasteParse
        : DEFAULT_INPUT_ASSIST_CONFIG.sshPasteParse,
  };
}

const SSH_VALUE_FLAGS = /* @__PURE__ */ new Set([
  '-b',
  '-c',
  '-D',
  '-E',
  '-e',
  '-F',
  '-I',
  '-i',
  '-J',
  '-L',
  '-l',
  '-m',
  '-O',
  '-o',
  '-p',
  '-Q',
  '-R',
  '-S',
  '-W',
  '-w',
  '-B',
]);

const IMAGE_EXTS = /* @__PURE__ */ new Set([
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
  'bmp',
  'heic',
  'heif',
  'avif',
  'tif',
  'tiff',
  'svg',
  'ico',
  'jfif',
]);

const COMPRESSIBLE_IMG_EXTS = /* @__PURE__ */ new Set(['jpg', 'jpeg', 'png', 'webp', 'bmp', 'avif', 'jfif']);
const SKIP_COMPRESS_EXTS = /* @__PURE__ */ new Set(['gif', 'svg', 'ico']);

const MEDIA_EXTS = /* @__PURE__ */ new Set([
  'mp4',
  'mov',
  'mkv',
  'avi',
  'webm',
  'm4v',
  'flv',
  'wmv',
  'mpeg',
  'mpg',
  '3gp',
  'mp3',
  'wav',
  'm4a',
  'flac',
  'aac',
  'ogg',
  'opus',
]);

const DOC_DATA_EXTS = /* @__PURE__ */ new Set([
  'xlsx',
  'xls',
  'xlsm',
  'xlsb',
  'csv',
  'tsv',
  'numbers',
  'ods',
  'docx',
  'doc',
  'pptx',
  'ppt',
  'pages',
  'key',
  'pdf',
  'rtf',
  'epub',
  'parquet',
  'sqlite',
  'sqlite3',
  'db',
  'sql',
  'jsonl',
  'ndjson',
  'har',
  'pcap',
  'log',
]);

const ARCHIVE_BIN_EXTS = /* @__PURE__ */ new Set([
  'zip',
  'tar',
  'gz',
  'tgz',
  'bz2',
  'xz',
  '7z',
  'rar',
  'dmg',
  'pkg',
  'iso',
  'bin',
  'exe',
  'apk',
  'ipa',
  'wasm',
]);

function extractExt(filename: string | undefined): string {
  const clean = String(filename || '').trim();
  const dot = clean.lastIndexOf('.');
  return dot >= 0 ? clean.slice(dot + 1).toLowerCase() : '';
}

function tokenizeShellLine(raw: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote: '"' | "'" | '' = '';
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (escaped) {
      cur += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = '';
      else cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (cur) {
        out.push(cur);
        cur = '';
      }
      continue;
    }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/**
 * Extracts `user@host[:port]` from a full shell `ssh ...` command string.
 * Returns null if the input is not a single-line SSH command.
 */
export function parseSshCommandToTarget(raw: string): string | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed || trimmed.length > 1024 || /\r?\n/.test(trimmed)) return null;
  const tokens = tokenizeShellLine(trimmed);
  if (tokens.length === 0) return null;

  let idx = 0;
  while (idx < tokens.length) {
    const tk = tokens[idx];
    if (tk === 'sshpass') {
      idx += 1;
      if (tokens[idx] === '-p' || tokens[idx] === '-f' || tokens[idx] === '-d') idx += 2;
      else if (tokens[idx]?.startsWith('-p')) idx += 1;
      continue;
    }
    if (tk === 'env' || tk === 'sudo' || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tk)) {
      idx += 1;
      continue;
    }
    break;
  }

  if (!/^(?:\/[^\s]+\/)?ssh$/i.test(tokens[idx] || '')) return null;
  idx += 1;

  let user = '';
  let port = '';
  let hostToken = '';
  while (idx < tokens.length) {
    const tk = tokens[idx];
    if (tk === '--') {
      idx += 1;
      break;
    }
    if (tk.startsWith('-') && tk.length >= 2) {
      if (tk === '-p' && tokens[idx + 1]) {
        port = tokens[idx + 1].trim();
        idx += 2;
        continue;
      }
      if (/^-p\d+$/.test(tk)) {
        port = tk.slice(2);
        idx += 1;
        continue;
      }
      if (tk === '-l' && tokens[idx + 1]) {
        user = tokens[idx + 1].trim();
        idx += 2;
        continue;
      }
      idx += SSH_VALUE_FLAGS.has(tk) ? 2 : 1;
      continue;
    }
    if (!hostToken) {
      hostToken = tk;
      idx += 1;
      continue;
    }
    // Trailing non-flag argument is a remote command, stop scanning flags.
    break;
  }

  if (!hostToken && idx < tokens.length) hostToken = tokens[idx];
  if (!hostToken) return null;

  let cleanHost = hostToken.replace(/^ssh:\/\//i, '').replace(/\/.*$/, '');
  const atIdx = cleanHost.lastIndexOf('@');
  if (atIdx > 0) {
    const rawUser = cleanHost.slice(0, atIdx);
    user = rawUser.includes(':') ? rawUser.slice(0, rawUser.indexOf(':')) : rawUser;
    cleanHost = cleanHost.slice(atIdx + 1);
  }
  const hostPortMatch = /^(\[[0-9a-fA-F:]+\]|[^:\s]+):(\d{1,5})$/.exec(cleanHost);
  if (hostPortMatch) {
    cleanHost = hostPortMatch[1];
    if (!port) port = hostPortMatch[2];
  }
  if (!cleanHost || !/^[a-zA-Z0-9._:\-\[\]]+$/.test(cleanHost)) return null;

  const portNum = port ? Number(port) : 0;
  const validPort =
    Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535 && portNum !== 22
      ? String(portNum)
      : '';
  // Bracket bare IPv6 addresses when appending a port so the output remains valid host:port syntax.
  const formattedHost =
    validPort && cleanHost.includes(':') && !cleanHost.startsWith('[')
      ? `[${cleanHost}]`
      : cleanHost;
  return `${user ? `${user}@` : ''}${formattedHost}${validPort ? `:${validPort}` : ''}`;
}

export function inferTextPasteExt(rawText: string): string {
  const t = String(rawText || '').trim();
  if (!t) return 'txt';
  if (
    ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) &&
    t.length <= 2 * INPUT_ONE_MIB
  ) {
    try {
      JSON.parse(t);
      return 'json';
    } catch {
      // Fall through to plain-text heuristics.
    }
  }
  const lines = t
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .slice(0, 8);
  if (lines.length >= 3 && lines.every((l) => l.includes('\t'))) return 'tsv';
  if (lines.length >= 4) {
    const cols = lines.map((l) => l.split(',').length);
    if (cols[0] >= 2 && cols[0] <= 40 && cols.every((c) => c === cols[0])) return 'csv';
  }
  if (
    /^(?:--[^\n]*\n\s*)*(?:SELECT|WITH|INSERT\s+INTO|UPDATE\s+\w+|DELETE\s+FROM|CREATE\s+TABLE|ALTER\s+TABLE)\b/i.test(
      t
    )
  ) {
    return 'sql';
  }
  if (/^#{1,3}\s+\S/m.test(t) && (/(?:^|\n)[-*+]\s+\S/.test(t) || /```/.test(t))) return 'md';
  return 'txt';
}

export function isImageLikeFile(file: { name?: string; type?: string }): boolean {
  const mime = String(file?.type || '').toLowerCase();
  if (mime.startsWith('image/')) return true;
  return IMAGE_EXTS.has(extractExt(file?.name));
}

export function shouldCollapseFileToLink(
  file: { name?: string; type?: string; size?: number },
  maxInlineBytes = 2 * INPUT_ONE_MIB
): { collapse: boolean; reason: 'media' | 'document' | 'archive' | 'oversize' | 'keep' } {
  // Always keep images on the native vision upload path unless explicit batch-to-path triggers.
  if (isImageLikeFile(file)) return { collapse: false, reason: 'keep' };
  const mime = String(file?.type || '').toLowerCase();
  const size = Math.max(0, Number(file?.size) || 0);
  const ext = extractExt(file?.name);

  if (mime.startsWith('video/') || mime.startsWith('audio/') || MEDIA_EXTS.has(ext)) {
    return { collapse: true, reason: 'media' };
  }
  if (
    DOC_DATA_EXTS.has(ext) ||
    mime === 'application/pdf' ||
    /spreadsheet|excel|wordprocessingml|presentationml/.test(mime) ||
    mime === 'text/csv' ||
    mime === 'text/tab-separated-values'
  ) {
    return { collapse: true, reason: 'document' };
  }
  if (
    ARCHIVE_BIN_EXTS.has(ext) ||
    mime === 'application/zip' ||
    mime === 'application/x-tar' ||
    mime === 'application/gzip'
  ) {
    return { collapse: true, reason: 'archive' };
  }
  if (size > Math.max(256 * 1024, maxInlineBytes)) {
    return { collapse: true, reason: 'oversize' };
  }
  return { collapse: false, reason: 'keep' };
}

export function shouldCollapseImageBatchToPaths(
  files: ReadonlyArray<{ name?: string; type?: string }>,
  enabled: boolean,
  threshold = INPUT_IMAGE_BATCH_THRESHOLD
): boolean {
  if (!enabled) return false;
  const limit = Math.max(2, Math.min(50, Number(threshold) || INPUT_IMAGE_BATCH_THRESHOLD));
  let imgCount = 0;
  for (const f of files) {
    if (isImageLikeFile(f)) imgCount += 1;
  }
  return imgCount > limit;
}

export function isEphemeralSandboxPath(rawPath: string): boolean {
  const norm = String(rawPath || '').replace(/\\/g, '/');
  return /\/Library\/Containers\/|\/var\/folders\/|\/temp\/RWTemp\/|\/AppData\/Local\/Temp\//i.test(
    norm
  );
}

export function formatFileLinkSnippet(absPath: string): string {
  const normalized = String(absPath || '').trim().replace(/\\/g, '/');
  return normalized || '';
}

export function resolveImageCompressPlan(
  qualityPct = 85,
  minBytes = INPUT_IMAGE_COMPRESS_MIN_BYTES
): ImageCompressPlan {
  const qPct = clampInt(qualityPct, 55, 95, 85);
  const maxEdge = qPct >= 90 ? 2560 : qPct >= 82 ? 2048 : qPct >= 72 ? 1600 : 1280;
  return {
    qualityPct: qPct,
    quality: Number((qPct / 100).toFixed(2)),
    maxEdge,
    minBytes: Math.max(128 * 1024, Number(minBytes) || INPUT_IMAGE_COMPRESS_MIN_BYTES),
  };
}

export function computeTargetDimensions(
  width: number,
  height: number,
  maxEdge: number
): { width: number; height: number; scaled: boolean } {
  const w = Math.max(1, Math.round(Number(width) || 1));
  const h = Math.max(1, Math.round(Number(height) || 1));
  const limit = Math.max(256, Math.round(Number(maxEdge) || 2048));
  const longest = Math.max(w, h);
  if (longest <= limit) return { width: w, height: h, scaled: false };
  const ratio = limit / longest;
  return {
    width: Math.max(1, Math.round(w * ratio)),
    height: Math.max(1, Math.round(h * ratio)),
    scaled: true,
  };
}

export function shouldCompressImageFile(
  file: { name?: string; type?: string; size?: number },
  opts: { enabled: boolean; minBytes?: number }
): boolean {
  if (!opts?.enabled) return false;
  const size = Math.max(0, Number(file?.size) || 0);
  const minBytes = Math.max(128 * 1024, Number(opts.minBytes) || INPUT_IMAGE_COMPRESS_MIN_BYTES);
  if (size <= minBytes) return false;

  const mime = String(file?.type || '').toLowerCase();
  if (mime === 'image/gif' || mime === 'image/svg+xml' || mime === 'image/x-icon') return false;
  const ext = extractExt(file?.name);
  if (SKIP_COMPRESS_EXTS.has(ext)) return false;
  if (mime.startsWith('image/')) return true;
  return COMPRESSIBLE_IMG_EXTS.has(ext);
}
