export type HostPlatform = 'darwin' | 'win32' | 'linux';

export const KNOWN_EDITOR_IDS = [
  'vscode',
  'cursor',
  'windsurf',
  'trae',
  'trae-cn',
  'vscode-insiders',
  'zed',
  'sublime',
  'webstorm',
  'idea',
  'goland',
  'pycharm',
] as const;

export type KnownEditorId = (typeof KNOWN_EDITOR_IDS)[number];

export type MenuEditorPreference = 'auto' | KnownEditorId | 'custom';

export interface KnownEditorMeta {
  id: KnownEditorId;
  label: string;
}

export const KNOWN_EDITORS: readonly KnownEditorMeta[] = [
  { id: 'vscode', label: 'Visual Studio Code' },
  { id: 'cursor', label: 'Cursor' },
  { id: 'windsurf', label: 'Windsurf' },
  { id: 'trae', label: 'Trae' },
  { id: 'trae-cn', label: 'Trae CN' },
  { id: 'vscode-insiders', label: 'VS Code Insiders' },
  { id: 'zed', label: 'Zed' },
  { id: 'sublime', label: 'Sublime Text' },
  { id: 'webstorm', label: 'WebStorm' },
  { id: 'idea', label: 'IntelliJ IDEA' },
  { id: 'goland', label: 'GoLand' },
  { id: 'pycharm', label: 'PyCharm' },
];

const KNOWN_EDITOR_ID_SET: ReadonlySet<string> = new Set(KNOWN_EDITOR_IDS);

export interface DetectedEditorInfo {
  id: KnownEditorId;
  label: string;
  supportsLineJump: boolean;
}

export interface EditorDiscoveryResult {
  platform: HostPlatform;
  editors: DetectedEditorInfo[];
  checkedAt: number;
}

export interface FileInspectResult {
  ok: boolean;
  exists: boolean;
  isFile: boolean;
  isDirectory: boolean;
  size: number;
  error?: string;
}

export interface ProjectDirInspectItem {
  rawPath: string;
  ok: boolean;
  dirPath?: string;
  name?: string;
  fileUri?: string;
  fromFile?: boolean;
  error?: string;
}

export interface ProjectDirsInspectResult {
  items: ProjectDirInspectItem[];
}

export interface FileOpenEditorRequest {
  path: string;
  line?: number;
  editor?: MenuEditorPreference;
  customCommand?: string;
}

export interface FileOpenEditorResult {
  ok: boolean;
  editorLabel?: string;
  error?: string;
}

export interface FileRevealResult {
  ok: boolean;
  error?: string;
}

export type FileSaveErrorCode =
  | 'INVALID_PATH'
  | 'NOT_FOUND'
  | 'IS_DIRECTORY'
  | 'NOT_REGULAR_FILE'
  | 'TOO_LARGE'
  | 'BUSY'
  | 'UNSUPPORTED'
  | 'ERROR';

export interface FileReadForSaveResult {
  ok: boolean;
  base64?: string;
  size?: number;
  fileName?: string;
  code?: FileSaveErrorCode;
  error?: string;
}

export interface FileSaveAsResult {
  ok: boolean;
  cancelled?: boolean;
  savedPath?: string;
  code?: FileSaveErrorCode;
  error?: string;
}

export interface MenuConfig {
  enabled: boolean;
  fileMenu: boolean;
  editor: MenuEditorPreference;
  customEditorCommand: string;
}

export const DEFAULT_MENU_CONFIG: MenuConfig = {
  enabled: true,
  fileMenu: true,
  editor: 'auto',
  customEditorCommand: '',
};

/**
 * Maximum file size transferred over CDP binding base64 when saving via showSaveFilePicker.
 * Larger files bypass base64 transfer and copy natively inside the Node daemon.
 */
export const FILE_SAVE_MAX_BRIDGE_BYTES = 10 * 1024 * 1024;

export interface ParsedLocalFile {
  rawUri: string;
  cleanUri: string;
  absPath: string;
  fileName: string;
  line?: number;
  endLine?: number;
  isWindowsPath: boolean;
}

export interface ResolvedMenuEditor {
  mode: 'editor' | 'custom' | 'system';
  id: KnownEditorId | 'custom' | 'system';
  label: string;
  installed: boolean;
}

const STAGED_PREFIX_RE = /^(?:staged|unstaged):/i;
const FILE_SCHEME_RE = /^file:\/\//i;
const LINE_FRAGMENT_RE = /^L(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?$/i;
const WIN_DRIVE_PATH_RE = /^\/([A-Za-z]):(\/.*)?$/;
const WIN_ABS_PATH_RE = /^([A-Za-z]):[\\/]/;
const CUSTOM_CMD_MAX_LEN = 512;

export function isKnownEditorId(value: unknown): value is KnownEditorId {
  return typeof value === 'string' && KNOWN_EDITOR_ID_SET.has(value);
}

export function normalizeMenuEditorPreference(raw: unknown): MenuEditorPreference {
  if (typeof raw !== 'string') return DEFAULT_MENU_CONFIG.editor;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === 'auto' || trimmed === 'custom') return trimmed;
  if (KNOWN_EDITOR_ID_SET.has(trimmed)) return trimmed as KnownEditorId;
  return DEFAULT_MENU_CONFIG.editor;
}

export function normalizeCustomEditorCommand(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.replace(/[\0\r\n]/g, ' ').trim();
  return cleaned.length > CUSTOM_CMD_MAX_LEN ? cleaned.slice(0, CUSTOM_CMD_MAX_LEN).trim() : cleaned;
}

export function normalizeMenuConfig(raw: unknown): MenuConfig {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
  return {
    enabled: typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_MENU_CONFIG.enabled,
    fileMenu: typeof obj.fileMenu === 'boolean' ? obj.fileMenu : DEFAULT_MENU_CONFIG.fileMenu,
    editor: normalizeMenuEditorPreference(obj.editor),
    customEditorCommand: normalizeCustomEditorCommand(obj.customEditorCommand),
  };
}

export function getKnownEditorLabel(id: KnownEditorId): string {
  return KNOWN_EDITORS.find((e) => e.id === id)?.label ?? id;
}

/**
 * Resolves the single primary editor shown in the file right-click menu.
 */
export function resolveActiveMenuEditor(
  menuConfig: Pick<MenuConfig, 'editor' | 'customEditorCommand'>,
  detected: readonly DetectedEditorInfo[],
  locale: 'zh' | 'en' = 'zh'
): ResolvedMenuEditor {
  const systemLabel = locale === 'zh' ? '系统默认应用' : 'Default App';
  const customFallbackLabel = locale === 'zh' ? '自定义编辑器' : 'Custom Editor';

  if (menuConfig.editor === 'custom') {
    const cmd = normalizeCustomEditorCommand(menuConfig.customEditorCommand);
    const label = cmd ? extractCustomEditorLabel(cmd, customFallbackLabel) : customFallbackLabel;
    return {
      mode: 'custom',
      id: 'custom',
      label,
      installed: Boolean(cmd),
    };
  }

  if (menuConfig.editor !== 'auto') {
    const hit = detected.find((item) => item.id === menuConfig.editor);
    if (hit) {
      return {
        mode: 'editor',
        id: hit.id,
        label: hit.label,
        installed: true,
      };
    }
    // Fall back to the first detected editor if the configured one is no longer installed.
    const first = detected[0];
    if (first) {
      return {
        mode: 'editor',
        id: first.id,
        label: first.label,
        installed: true,
      };
    }
    return {
      mode: 'system',
      id: 'system',
      label: systemLabel,
      installed: true,
    };
  }

  const primary = detected[0];
  if (primary) {
    return {
      mode: 'editor',
      id: primary.id,
      label: primary.label,
      installed: true,
    };
  }
  return {
    mode: 'system',
    id: 'system',
    label: systemLabel,
    installed: true,
  };
}

function extractCustomEditorLabel(commandTemplate: string, fallback: string): string {
  const parsed = tokenizeCommandLine(commandTemplate);
  const exe = parsed?.[0];
  if (!exe) return fallback;
  const base = exe.split(/[\\/]/).filter(Boolean).pop() ?? '';
  const cleaned = base.replace(/\.(?:exe|app|cmd|bat|sh)$/i, '').trim();
  return cleaned || fallback;
}

/**
 * Tokenizes a command line with single/double quote support without invoking a shell.
 */
export function tokenizeCommandLine(input: string): string[] | null {
  const raw = String(input || '').trim();
  if (!raw || raw.includes('\0') || /[\r\n]/.test(raw)) return null;

  const tokens: string[] = [];
  let cur = '';
  let inToken = false;
  let quote: '"' | "'" | null = null;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (quote === '"' && ch === '\\' && i + 1 < raw.length) {
        const next = raw[i + 1];
        if (next === '"' || next === '\\') {
          cur += next;
          i += 1;
        } else {
          cur += ch;
        }
      } else {
        cur += ch;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      inToken = true;
      continue;
    }

    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(cur);
        cur = '';
        inToken = false;
      }
      continue;
    }

    cur += ch;
    inToken = true;
  }

  if (quote !== null) return null;
  if (inToken) tokens.push(cur);
  return tokens.length > 0 ? tokens : null;
}

/**
 * Parses a user-configured custom editor command template into an argv array for shell-free spawn.
 */
export function parseCustomEditorCommand(
  template: string,
  filePath: string,
  line?: number
): { executable: string; args: string[] } | null {
  if (!filePath || filePath.includes('\0')) return null;
  const tokens = tokenizeCommandLine(template);
  if (!tokens || tokens.length === 0) return null;

  const executable = tokens[0];
  if (!executable) return null;

  const safeLine = Number.isInteger(line) && (line as number) > 0 ? String(line) : '1';
  let hasPathPlaceholder = false;
  const args = tokens.slice(1).map((token) => {
    let out = token;
    if (out.includes('{path}')) {
      hasPathPlaceholder = true;
      out = out.split('{path}').join(filePath);
    }
    if (out.includes('{line}')) {
      out = out.split('{line}').join(safeLine);
    }
    return out;
  });

  if (!hasPathPlaceholder) {
    args.push(filePath);
  }

  return { executable, args };
}

function extractBaseName(absPath: string): string {
  const parts = absPath.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? absPath;
}

/**
 * Strictly parses a local `file://` URI (supporting optional Antigravity `staged:`/`unstaged:`
 * prefixes and `#L10-L20` line anchors) into a clean URI and OS-normalized local path.
 */
export function parseLocalFileUri(
  rawUri: string,
  platform?: HostPlatform
): ParsedLocalFile | null {
  if (typeof rawUri !== 'string') return null;
  const trimmed = rawUri.trim();
  if (!trimmed || trimmed.includes('\0')) return null;

  const withoutPrefix = trimmed.replace(STAGED_PREFIX_RE, '');
  if (!FILE_SCHEME_RE.test(withoutPrefix)) return null;

  // Split fragment BEFORE decoding so `%23` inside file names stays literal `#`.
  const hashIdx = withoutPrefix.indexOf('#');
  const beforeHash = hashIdx >= 0 ? withoutPrefix.slice(0, hashIdx) : withoutPrefix;
  const fragment = hashIdx >= 0 ? withoutPrefix.slice(hashIdx + 1) : '';

  let line: number | undefined;
  let endLine: number | undefined;
  if (fragment) {
    const match = fragment.match(LINE_FRAGMENT_RE);
    if (match) {
      const start = Number.parseInt(match[1], 10);
      if (Number.isInteger(start) && start > 0) {
        line = start;
        if (match[2]) {
          const end = Number.parseInt(match[2], 10);
          if (Number.isInteger(end) && end >= start) {
            endLine = end;
          }
        }
      }
    }
  }

  const queryIdx = beforeHash.indexOf('?');
  const cleanUri = queryIdx >= 0 ? beforeHash.slice(0, queryIdx) : beforeHash;
  const afterScheme = cleanUri.slice('file://'.length);
  const slashIdx = afterScheme.indexOf('/');
  if (slashIdx < 0) return null;

  const rawAuthority = afterScheme.slice(0, slashIdx);
  const rawPathname = afterScheme.slice(slashIdx);

  let decodedAuthority = '';
  let decodedPathname = '';
  try {
    decodedAuthority = rawAuthority ? decodeURIComponent(rawAuthority) : '';
    decodedPathname = decodeURIComponent(rawPathname);
  } catch {
    return null;
  }

  if (!decodedPathname || decodedPathname.includes('\0') || decodedAuthority.includes('\0')) {
    return null;
  }

  const isLocalAuthority =
    decodedAuthority === '' || decodedAuthority.toLowerCase() === 'localhost';

  if (!isLocalAuthority) {
    // Reject remote-host file URIs on POSIX; allow UNC shares on Windows (or unspecified platform).
    if (platform === 'darwin' || platform === 'linux') return null;
    if (/[\\/]/.test(decodedAuthority)) return null;
    const uncTail = decodedPathname.replace(/\//g, '\\').replace(/\\+$/, '');
    if (!uncTail || uncTail === '\\') return null;
    const absPath = `\\\\${decodedAuthority}${uncTail}`;
    return {
      rawUri: trimmed,
      cleanUri,
      absPath,
      fileName: extractBaseName(absPath),
      ...(line !== undefined ? { line } : {}),
      ...(endLine !== undefined ? { endLine } : {}),
      isWindowsPath: true,
    };
  }

  const driveMatch = decodedPathname.match(WIN_DRIVE_PATH_RE);
  if (driveMatch) {
    const drive = driveMatch[1].toUpperCase();
    const rest = (driveMatch[2] ?? '/').replace(/\//g, '\\');
    const normalizedRest = rest.length > 1 ? rest.replace(/\\+$/, '') : rest;
    const absPath = `${drive}:${normalizedRest}`;
    return {
      rawUri: trimmed,
      cleanUri,
      absPath,
      fileName: extractBaseName(absPath),
      ...(line !== undefined ? { line } : {}),
      ...(endLine !== undefined ? { endLine } : {}),
      isWindowsPath: true,
    };
  }

  if (!decodedPathname.startsWith('/')) return null;
  if (platform === 'win32') return null;

  const absPath =
    decodedPathname.length > 1 ? decodedPathname.replace(/\/+$/, '') : decodedPathname;
  return {
    rawUri: trimmed,
    cleanUri,
    absPath,
    fileName: extractBaseName(absPath),
    ...(line !== undefined ? { line } : {}),
    ...(endLine !== undefined ? { endLine } : {}),
    isWindowsPath: false,
  };
}

function normalizePathForRelative(input: string): { canonical: string; isWindows: boolean } | null {
  const trimmed = String(input || '').trim();
  if (!trimmed) return null;

  let pathText = trimmed;
  let isWindows = false;

  if (FILE_SCHEME_RE.test(trimmed.replace(STAGED_PREFIX_RE, ''))) {
    const parsed = parseLocalFileUri(trimmed);
    if (!parsed) return null;
    pathText = parsed.absPath;
    isWindows = parsed.isWindowsPath;
  } else if (WIN_ABS_PATH_RE.test(trimmed) || trimmed.startsWith('\\\\')) {
    isWindows = true;
  }

  if (isWindows) {
    let canonical = pathText.replace(/\\/g, '/');
    if (/^[A-Za-z]:\//.test(canonical)) {
      canonical = canonical[0].toUpperCase() + canonical.slice(1);
    }
    if (canonical.length > 3) {
      canonical = canonical.replace(/\/+$/, '');
    }
    return { canonical, isWindows: true };
  }

  if (!pathText.startsWith('/')) return null;
  const canonical = pathText.length > 1 ? pathText.replace(/\/+$/, '') : pathText;
  return { canonical, isWindows: false };
}

/**
 * Computes a clean workspace-relative path using strict segment boundaries.
 * Returns null when the file lies outside every workspace root or equals a root itself.
 */
export function computeRelativePath(
  filePathOrUri: string,
  workspaceRoots: readonly string[]
): string | null {
  const fileNorm = normalizePathForRelative(filePathOrUri);
  if (!fileNorm || workspaceRoots.length === 0) return null;

  const fileCmp = fileNorm.isWindows ? fileNorm.canonical.toLowerCase() : fileNorm.canonical;
  let bestRel: string | null = null;
  let bestRootLen = -1;

  for (const rootRaw of workspaceRoots) {
    const rootNorm = normalizePathForRelative(rootRaw);
    if (!rootNorm || rootNorm.isWindows !== fileNorm.isWindows) continue;

    const rootCmp = rootNorm.isWindows ? rootNorm.canonical.toLowerCase() : rootNorm.canonical;
    const prefix = rootCmp.endsWith('/') ? rootCmp : `${rootCmp}/`;
    if (!fileCmp.startsWith(prefix)) continue;

    const rel = fileNorm.canonical.slice(prefix.length);
    if (!rel) continue;

    if (rootCmp.length > bestRootLen) {
      bestRootLen = rootCmp.length;
      bestRel = fileNorm.isWindows ? rel.replace(/\//g, '\\') : rel;
    }
  }

  return bestRel;
}

export function detectRendererPlatform(): HostPlatform {
  if (typeof navigator !== 'undefined') {
    const ua = `${navigator.userAgent || ''} ${navigator.platform || ''}`.toLowerCase();
    if (ua.includes('mac')) return 'darwin';
    if (ua.includes('win')) return 'win32';
  }
  return 'linux';
}
