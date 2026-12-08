import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  FILE_SAVE_MAX_BRIDGE_BYTES,
  getKnownEditorLabel,
  isKnownEditorId,
  KNOWN_EDITORS,
  parseCustomEditorCommand,
  parseLocalFileUri,
  type DetectedEditorInfo,
  type EditorDiscoveryResult,
  type FileInspectResult,
  type FileOpenEditorRequest,
  type FileOpenEditorResult,
  type FileReadForSaveResult,
  type FileRevealResult,
  type FileSaveAsResult,
  type HostPlatform,
  type KnownEditorId,
} from '../../shared/features/file-menu.ts';

type LineJumpStyle = 'goto' | 'colon' | 'line-flag' | 'plain' | 'mac-open-app';

interface InstalledEditorTarget {
  id: KnownEditorId;
  label: string;
  executable: string;
  lineJumpStyle: LineJumpStyle;
}

interface EditorProbeSpec {
  id: KnownEditorId;
  label: string;
  lineJumpStyle: Exclude<LineJumpStyle, 'mac-open-app'>;
  macAppNames: readonly string[];
  macAppRelativeBins: readonly string[];
  posixCliNames: readonly string[];
  winExeNames: readonly string[];
  winRelativePaths: readonly string[];
}

const EDITOR_PROBE_SPECS: readonly EditorProbeSpec[] = [
  {
    id: 'vscode',
    label: 'Visual Studio Code',
    lineJumpStyle: 'goto',
    macAppNames: ['Visual Studio Code.app'],
    macAppRelativeBins: ['Contents/Resources/app/bin/code'],
    posixCliNames: ['code'],
    winExeNames: ['Code.exe'],
    winRelativePaths: ['Programs\\Microsoft VS Code\\Code.exe', 'Microsoft VS Code\\Code.exe'],
  },
  {
    id: 'cursor',
    label: 'Cursor',
    lineJumpStyle: 'goto',
    macAppNames: ['Cursor.app'],
    macAppRelativeBins: ['Contents/Resources/app/bin/cursor'],
    posixCliNames: ['cursor'],
    winExeNames: ['Cursor.exe'],
    winRelativePaths: ['Programs\\cursor\\Cursor.exe', 'Programs\\Cursor\\Cursor.exe', 'Cursor\\Cursor.exe'],
  },
  {
    id: 'windsurf',
    label: 'Windsurf',
    lineJumpStyle: 'goto',
    macAppNames: ['Windsurf.app'],
    macAppRelativeBins: ['Contents/Resources/app/bin/windsurf'],
    posixCliNames: ['windsurf'],
    winExeNames: ['Windsurf.exe'],
    winRelativePaths: ['Programs\\Windsurf\\Windsurf.exe', 'Windsurf\\Windsurf.exe'],
  },
  {
    id: 'trae',
    label: 'Trae',
    lineJumpStyle: 'goto',
    macAppNames: ['Trae.app'],
    macAppRelativeBins: ['Contents/Resources/app/bin/trae', 'Contents/Resources/app/bin/marscode'],
    posixCliNames: ['trae'],
    winExeNames: ['Trae.exe'],
    winRelativePaths: ['Programs\\Trae\\Trae.exe', 'Trae\\Trae.exe'],
  },
  {
    id: 'trae-cn',
    label: 'Trae CN',
    lineJumpStyle: 'goto',
    macAppNames: ['Trae CN.app'],
    macAppRelativeBins: ['Contents/Resources/app/bin/trae-cn', 'Contents/Resources/app/bin/marscode'],
    posixCliNames: ['trae-cn'],
    winExeNames: ['Trae CN.exe', 'Trae.exe'],
    winRelativePaths: ['Programs\\Trae CN\\Trae CN.exe', 'Trae CN\\Trae CN.exe'],
  },
  {
    id: 'vscode-insiders',
    label: 'VS Code Insiders',
    lineJumpStyle: 'goto',
    macAppNames: ['Visual Studio Code - Insiders.app'],
    macAppRelativeBins: ['Contents/Resources/app/bin/code-insiders', 'Contents/Resources/app/bin/code'],
    posixCliNames: ['code-insiders'],
    winExeNames: ['Code - Insiders.exe'],
    winRelativePaths: [
      'Programs\\Microsoft VS Code Insiders\\Code - Insiders.exe',
      'Microsoft VS Code Insiders\\Code - Insiders.exe',
    ],
  },
  {
    id: 'zed',
    label: 'Zed',
    lineJumpStyle: 'colon',
    macAppNames: ['Zed.app'],
    macAppRelativeBins: ['Contents/MacOS/cli'],
    posixCliNames: ['zed'],
    winExeNames: ['Zed.exe'],
    winRelativePaths: ['Programs\\Zed\\Zed.exe', 'Zed\\Zed.exe'],
  },
  {
    id: 'sublime',
    label: 'Sublime Text',
    lineJumpStyle: 'colon',
    macAppNames: ['Sublime Text.app'],
    macAppRelativeBins: ['Contents/SharedSupport/bin/subl'],
    posixCliNames: ['subl'],
    winExeNames: ['sublime_text.exe', 'subl.exe'],
    winRelativePaths: ['Sublime Text\\sublime_text.exe', 'Sublime Text 3\\sublime_text.exe'],
  },
  {
    id: 'webstorm',
    label: 'WebStorm',
    lineJumpStyle: 'line-flag',
    macAppNames: ['WebStorm.app'],
    macAppRelativeBins: ['Contents/MacOS/webstorm'],
    posixCliNames: ['webstorm'],
    winExeNames: ['webstorm64.exe'],
    winRelativePaths: [
      'Programs\\WebStorm\\bin\\webstorm64.exe',
      'JetBrains\\WebStorm\\bin\\webstorm64.exe',
    ],
  },
  {
    id: 'idea',
    label: 'IntelliJ IDEA',
    lineJumpStyle: 'line-flag',
    macAppNames: ['IntelliJ IDEA.app', 'IntelliJ IDEA CE.app', 'IntelliJ IDEA Ultimate.app'],
    macAppRelativeBins: ['Contents/MacOS/idea'],
    posixCliNames: ['idea'],
    winExeNames: ['idea64.exe'],
    winRelativePaths: [
      'Programs\\IntelliJ IDEA Ultimate\\bin\\idea64.exe',
      'Programs\\IntelliJ IDEA Community Edition\\bin\\idea64.exe',
      'JetBrains\\IntelliJ IDEA\\bin\\idea64.exe',
    ],
  },
  {
    id: 'goland',
    label: 'GoLand',
    lineJumpStyle: 'line-flag',
    macAppNames: ['GoLand.app'],
    macAppRelativeBins: ['Contents/MacOS/goland'],
    posixCliNames: ['goland'],
    winExeNames: ['goland64.exe'],
    winRelativePaths: [
      'Programs\\GoLand\\bin\\goland64.exe',
      'JetBrains\\GoLand\\bin\\goland64.exe',
    ],
  },
  {
    id: 'pycharm',
    label: 'PyCharm',
    lineJumpStyle: 'line-flag',
    macAppNames: ['PyCharm.app', 'PyCharm CE.app', 'PyCharm Professional.app'],
    macAppRelativeBins: ['Contents/MacOS/pycharm'],
    posixCliNames: ['pycharm'],
    winExeNames: ['pycharm64.exe'],
    winRelativePaths: [
      'Programs\\PyCharm Professional\\bin\\pycharm64.exe',
      'Programs\\PyCharm Community Edition\\bin\\pycharm64.exe',
      'JetBrains\\PyCharm\\bin\\pycharm64.exe',
    ],
  },
];

const EDITOR_CACHE_TTL_MS = 60_000;
const SPAWN_SETTLE_MS = 140;
const NATIVE_SAVE_DIALOG_TIMEOUT_MS = 170_000;

export function toHostPlatform(rawPlatform: NodeJS.Platform = process.platform): HostPlatform {
  if (rawPlatform === 'darwin') return 'darwin';
  if (rawPlatform === 'win32') return 'win32';
  return 'linux';
}

const SENSITIVE_READ_PATH_RE =
  /(?:^|\/)(?:\.ssh|\.aws|\.gnupg|\.kube|keychains)(?:\/|$)|(?:^|\/)(?:\.netrc|\.npmrc|\.pypirc|\.git-credentials|shadow|sudoers)$|(?:^|\/)\.docker\/config\.json$|(?:^|\/)login data$/i;

function isBlockedSensitiveReadPath(absPath: string): boolean {
  const normalized = absPath.replace(/\\/g, '/');
  return SENSITIVE_READ_PATH_RE.test(normalized);
}

/**
 * Validates and normalizes an incoming local file path or `file://` URI into an absolute OS path.
 */
export function validateLocalAbsPath(
  rawInput: unknown,
  platform: HostPlatform = toHostPlatform()
): string | null {
  if (typeof rawInput !== 'string') return null;
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.includes('\0')) return null;

  if (/^(?:(?:staged|unstaged):)?file:\/\//i.test(trimmed)) {
    const parsed = parseLocalFileUri(trimmed, platform);
    return parsed?.absPath ?? null;
  }

  if (platform === 'win32') {
    const isDrive = /^[A-Za-z]:[\\/]/.test(trimmed);
    const isUnc = /^\\\\[^\\/]+\\[^\\/]+/.test(trimmed);
    if (!isDrive && !isUnc) return null;
    return trimmed;
  }

  if (!path.posix.isAbsolute(trimmed)) return null;
  return trimmed;
}

function sanitizeSuggestedFileName(rawName: unknown, fallbackPath: string): string {
  const base =
    typeof rawName === 'string' && rawName.trim()
      ? rawName.trim()
      : path.basename(fallbackPath) || 'file';
  const cleaned = base
    .replace(/[\0\r\n/\\:*?"<>|]/g, '_')
    .replace(/^\.+$/, 'file')
    .trim();
  return cleaned.slice(0, 180) || 'file';
}

function buildCleanChildEnv(
  platform: HostPlatform,
  extraEnv?: Record<string, string>
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.VSCODE_IPC_HOOK_CLI;
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  delete env.VSCODE_NODE_OPTIONS;
  delete env.VSCODE_NODE_REPL_EXTERNAL_MODULE;

  if (platform === 'darwin') {
    const curPath = env.PATH || '';
    const extraDirs = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'];
    const parts = curPath.split(':').filter(Boolean);
    for (const dir of extraDirs) {
      if (!parts.includes(dir)) parts.push(dir);
    }
    env.PATH = parts.join(':');
  }

  if (extraEnv) {
    Object.assign(env, extraEnv);
  }
  return env;
}

async function pathExists(targetPath: string, requireExecutable = false): Promise<boolean> {
  try {
    const mode = requireExecutable && process.platform !== 'win32'
      ? fs.constants.X_OK
      : fs.constants.F_OK;
    await fs.promises.access(targetPath, mode);
    return true;
  } catch {
    return false;
  }
}

async function findExecutableInDirs(
  names: readonly string[],
  dirs: readonly string[],
  platform: HostPlatform
): Promise<string | null> {
  for (const dir of dirs) {
    if (!dir) continue;
    for (const name of names) {
      const full = path.join(dir, name);
      if (await pathExists(full, platform !== 'win32')) {
        return full;
      }
    }
  }
  return null;
}

async function resolveWindowsSiblingExeFromCmd(
  cmdPath: string,
  preferredExeNames: readonly string[]
): Promise<string | null> {
  const binDir = path.dirname(cmdPath);
  const parentDir = path.dirname(binDir);
  for (const exeName of preferredExeNames) {
    const sibling = path.join(parentDir, exeName);
    if (await pathExists(sibling, false)) return sibling;
    const direct = path.join(binDir, exeName);
    if (await pathExists(direct, false)) return direct;
  }
  return null;
}

function getSearchPathDirs(platform: HostPlatform): string[] {
  const sep = platform === 'win32' ? ';' : ':';
  const raw = (process.env.PATH || '').split(sep).filter(Boolean);
  const out = new Set<string>(raw);
  if (platform === 'darwin') {
    out.add('/opt/homebrew/bin');
    out.add('/usr/local/bin');
    out.add(path.join(os.homedir(), '.local', 'bin'));
  } else if (platform === 'linux') {
    out.add('/usr/local/bin');
    out.add('/usr/bin');
    out.add('/snap/bin');
    out.add(path.join(os.homedir(), '.local', 'bin'));
  }
  return Array.from(out);
}

async function probeSingleEditor(
  spec: EditorProbeSpec,
  platform: HostPlatform,
  pathDirs: readonly string[],
  homeDir: string
): Promise<InstalledEditorTarget | null> {
  if (platform === 'darwin') {
    const appRoots = ['/Applications', path.join(homeDir, 'Applications')];
    for (const appRoot of appRoots) {
      for (const appName of spec.macAppNames) {
        const appPath = path.join(appRoot, appName);
        if (!(await pathExists(appPath, false))) continue;
        for (const relBin of spec.macAppRelativeBins) {
          const binPath = path.join(appPath, relBin);
          if (await pathExists(binPath, true)) {
            return {
              id: spec.id,
              label: spec.label,
              executable: binPath,
              lineJumpStyle: spec.lineJumpStyle,
            };
          }
        }
        return {
          id: spec.id,
          label: spec.label,
          executable: appPath,
          lineJumpStyle: 'mac-open-app',
        };
      }
    }

    const cliHit = await findExecutableInDirs(spec.posixCliNames, pathDirs, platform);
    if (cliHit) {
      return {
        id: spec.id,
        label: spec.label,
        executable: cliHit,
        lineJumpStyle: spec.lineJumpStyle,
      };
    }
    return null;
  }

  if (platform === 'win32') {
    const winRoots = [
      process.env.LOCALAPPDATA,
      process.env.ProgramFiles,
      process.env['ProgramFiles(x86)'],
    ].filter((d): d is string => Boolean(d));

    for (const root of winRoots) {
      for (const rel of spec.winRelativePaths) {
        const full = path.join(root, rel);
        if (await pathExists(full, false)) {
          return {
            id: spec.id,
            label: spec.label,
            executable: full,
            lineJumpStyle: spec.lineJumpStyle,
          };
        }
      }
    }

    // Check PATH for direct .exe first, then resolve sibling .exe from .cmd shims (never spawn .cmd).
    const directExe = await findExecutableInDirs(spec.winExeNames, pathDirs, platform);
    if (directExe) {
      return {
        id: spec.id,
        label: spec.label,
        executable: directExe,
        lineJumpStyle: spec.lineJumpStyle,
      };
    }
    for (const cliName of spec.posixCliNames) {
      const cmdPath = await findExecutableInDirs([`${cliName}.cmd`], pathDirs, platform);
      if (cmdPath) {
        const resolved = await resolveWindowsSiblingExeFromCmd(cmdPath, spec.winExeNames);
        if (resolved) {
          return {
            id: spec.id,
            label: spec.label,
            executable: resolved,
            lineJumpStyle: spec.lineJumpStyle,
          };
        }
      }
    }
    return null;
  }

  // Linux
  const linuxHit = await findExecutableInDirs(spec.posixCliNames, pathDirs, platform);
  if (linuxHit) {
    return {
      id: spec.id,
      label: spec.label,
      executable: linuxHit,
      lineJumpStyle: spec.lineJumpStyle,
    };
  }
  return null;
}

function buildEditorLaunchArgs(
  target: InstalledEditorTarget,
  absPath: string,
  isDirectory: boolean,
  line?: number
): { command: string; args: string[] } {
  const validLine = !isDirectory && Number.isInteger(line) && (line as number) > 0 ? line : undefined;

  if (target.lineJumpStyle === 'mac-open-app') {
    return {
      command: '/usr/bin/open',
      args: ['-a', target.executable, absPath],
    };
  }

  if (validLine !== undefined) {
    if (target.lineJumpStyle === 'goto') {
      return {
        command: target.executable,
        args: ['--goto', `${absPath}:${validLine}`],
      };
    }
    if (target.lineJumpStyle === 'colon') {
      return {
        command: target.executable,
        args: [`${absPath}:${validLine}`],
      };
    }
    if (target.lineJumpStyle === 'line-flag') {
      return {
        command: target.executable,
        args: ['--line', String(validLine), absPath],
      };
    }
  }

  return {
    command: target.executable,
    args: [absPath],
  };
}

function spawnDetachedChecked(
  command: string,
  args: readonly string[],
  platform: HostPlatform,
  opts?: { windowsHide?: boolean; windowsVerbatimArguments?: boolean; ignoreExitCode?: boolean }
): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (result: { ok: boolean; error?: string }) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    try {
      const child = spawn(command, [...args], {
        detached: true,
        stdio: 'ignore',
        shell: false,
        windowsHide: opts?.windowsHide ?? true,
        ...(opts?.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
        env: buildCleanChildEnv(platform),
      });

      const timer = setTimeout(() => {
        try {
          child.unref();
        } catch {
          // Ignore unref errors if already exited.
        }
        done({ ok: true });
      }, SPAWN_SETTLE_MS);

      child.once('error', (err) => {
        clearTimeout(timer);
        done({ ok: false, error: err instanceof Error ? err.message : String(err) });
      });

      child.once('exit', (code) => {
        clearTimeout(timer);
        if (!opts?.ignoreExitCode && code !== null && code !== 0) {
          done({ ok: false, error: `Process exited with code ${code}` });
        } else {
          done({ ok: true });
        }
      });
    } catch (err) {
      done({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });
}

function runCommandCapture(
  command: string,
  args: readonly string[],
  platform: HostPlatform,
  opts?: { timeoutMs?: number; extraEnv?: Record<string, string>; windowsHide?: boolean }
): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean; spawnError?: string }> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const finish = (res: {
      code: number | null;
      stdout: string;
      stderr: string;
      timedOut: boolean;
      spawnError?: string;
    }) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };

    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(command, [...args], {
        shell: false,
        windowsHide: opts?.windowsHide ?? true,
        env: buildCleanChildEnv(platform, opts?.extraEnv),
      });
    } catch (err) {
      finish({
        code: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        spawnError: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    const maxBytes = 64 * 1024;
    child.stdout?.on('data', (chunk: Buffer | string) => {
      if (stdout.length < maxBytes) stdout += String(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer | string) => {
      if (stderr.length < maxBytes) stderr += String(chunk);
    });

    const timeoutMs = opts?.timeoutMs ?? NATIVE_SAVE_DIALOG_TIMEOUT_MS;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore kill failures on already-exited processes.
      }
      setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore follow-up kill errors.
        }
      }, 1000).unref();
    }, timeoutMs);

    child.once('error', (err) => {
      clearTimeout(timer);
      finish({
        code: null,
        stdout,
        stderr,
        timedOut,
        spawnError: err instanceof Error ? err.message : String(err),
      });
    });

    child.once('close', (code) => {
      clearTimeout(timer);
      finish({ code, stdout, stderr, timedOut });
    });
  });
}

async function promptNativeSavePath(
  suggestedName: string,
  platform: HostPlatform
): Promise<{ status: 'selected'; destPath: string } | { status: 'cancelled' } | { status: 'error'; error: string }> {
  if (platform === 'darwin') {
    // Use StandardAdditions `choose file name` directly without targeting System Events (avoids Automation TCC).
    const res = await runCommandCapture(
      '/usr/bin/osascript',
      [
        '-e',
        'on run argv',
        '-e',
        'return POSIX path of (choose file name default name (item 1 of argv))',
        '-e',
        'end run',
        '--',
        suggestedName,
      ],
      platform
    );
    if (res.timedOut) return { status: 'error', error: 'Save dialog timed out' };
    if (res.spawnError) return { status: 'error', error: res.spawnError };
    if (res.code !== 0) {
      if (res.stderr.includes('-128') || /user cancel/i.test(res.stderr)) {
        return { status: 'cancelled' };
      }
      return { status: 'error', error: res.stderr.trim() || `Save dialog failed (exit ${res.code})` };
    }
    const dest = res.stdout.trim();
    return dest ? { status: 'selected', destPath: dest } : { status: 'cancelled' };
  }

  if (platform === 'win32') {
    const psScript = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      'Add-Type -AssemblyName System.Windows.Forms',
      '$owner = New-Object System.Windows.Forms.Form',
      '$owner.TopMost = $true',
      '$owner.ShowInTaskbar = $false',
      '$dlg = New-Object System.Windows.Forms.SaveFileDialog',
      '$dlg.FileName = $env:AGT_SAVE_DEFAULT_NAME',
      '$dlg.OverwritePrompt = $true',
      '$dlg.Filter = "All Files (*.*)|*.*"',
      'if ($dlg.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($dlg.FileName) }',
      '$owner.Dispose()',
    ].join('; ');
    const res = await runCommandCapture(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-STA', '-Command', psScript],
      platform,
      { extraEnv: { AGT_SAVE_DEFAULT_NAME: suggestedName }, windowsHide: true }
    );
    if (res.timedOut) return { status: 'error', error: 'Save dialog timed out' };
    if (res.spawnError) return { status: 'error', error: res.spawnError };
    if (res.code !== 0) {
      return { status: 'error', error: res.stderr.trim() || `Save dialog failed (exit ${res.code})` };
    }
    const dest = res.stdout.trim();
    return dest ? { status: 'selected', destPath: dest } : { status: 'cancelled' };
  }

  // Linux: try zenity first, then kdialog.
  const zenityRes = await runCommandCapture(
    'zenity',
    ['--file-selection', '--save', '--confirm-overwrite', `--filename=${suggestedName}`],
    platform
  );
  if (!zenityRes.spawnError) {
    if (zenityRes.timedOut) return { status: 'error', error: 'Save dialog timed out' };
    if (zenityRes.code === 0) {
      const dest = zenityRes.stdout.trim();
      return dest ? { status: 'selected', destPath: dest } : { status: 'cancelled' };
    }
    if (zenityRes.code === 1) return { status: 'cancelled' };
  }

  const kdialogRes = await runCommandCapture(
    'kdialog',
    ['--getsavefilename', path.join(os.homedir(), suggestedName)],
    platform
  );
  if (kdialogRes.timedOut) return { status: 'error', error: 'Save dialog timed out' };
  if (kdialogRes.spawnError) {
    return { status: 'error', error: 'No native save dialog available (zenity/kdialog not found)' };
  }
  if (kdialogRes.code === 0) {
    const dest = kdialogRes.stdout.trim();
    return dest ? { status: 'selected', destPath: dest } : { status: 'cancelled' };
  }
  if (kdialogRes.code === 1) return { status: 'cancelled' };
  return { status: 'error', error: kdialogRes.stderr.trim() || `Save dialog failed (exit ${kdialogRes.code})` };
}

export interface FileOpsService {
  listEditors: (options?: { force?: boolean }) => Promise<EditorDiscoveryResult>;
  inspectFile: (rawPath: string) => Promise<FileInspectResult>;
  openInEditor: (req: FileOpenEditorRequest) => Promise<FileOpenEditorResult>;
  revealInFileManager: (rawPath: string) => Promise<FileRevealResult>;
  readForSave: (rawPath: string) => Promise<FileReadForSaveResult>;
  saveAsNative: (rawPath: string, suggestedName?: string) => Promise<FileSaveAsResult>;
}

export interface CreateFileOpsServiceOptions {
  platform?: HostPlatform;
  homeDir?: string;
}

/**
 * Creates the daemon-side file operations service backing the file context menu.
 */
export function createFileOpsService(opts: CreateFileOpsServiceOptions = {}): FileOpsService {
  const platform = opts.platform ?? toHostPlatform();
  const homeDir = opts.homeDir ?? os.homedir();

  let cachedTargets: InstalledEditorTarget[] | null = null;
  let cacheCheckedAt = 0;
  let discoverInFlight: Promise<InstalledEditorTarget[]> | null = null;
  let saveDialogInFlight = false;

  const discoverInstalled = async (force = false): Promise<InstalledEditorTarget[]> => {
    const now = Date.now();
    if (!force && cachedTargets && now - cacheCheckedAt < EDITOR_CACHE_TTL_MS) {
      return cachedTargets;
    }
    if (discoverInFlight) return discoverInFlight;

    discoverInFlight = (async () => {
      const pathDirs = getSearchPathDirs(platform);
      const probed = await Promise.all(
        EDITOR_PROBE_SPECS.map((spec) => probeSingleEditor(spec, platform, pathDirs, homeDir))
      );
      const found = probed.filter((item): item is InstalledEditorTarget => item !== null);
      cachedTargets = found;
      cacheCheckedAt = Date.now();
      return found;
    })();

    try {
      return await discoverInFlight;
    } finally {
      discoverInFlight = null;
    }
  };

  const toPublicEditors = (targets: readonly InstalledEditorTarget[]): DetectedEditorInfo[] =>
    targets.map((t) => ({
      id: t.id,
      label: t.label,
      supportsLineJump: t.lineJumpStyle !== 'plain' && t.lineJumpStyle !== 'mac-open-app',
    }));

  const openWithSystemDefault = async (absPath: string): Promise<FileOpenEditorResult> => {
    let command: string;
    let args: string[];
    let windowsHide = true;
    let ignoreExitCode = false;

    if (platform === 'darwin') {
      command = '/usr/bin/open';
      args = [absPath];
    } else if (platform === 'win32') {
      command = 'explorer.exe';
      args = [absPath];
      windowsHide = false;
      // explorer.exe delegates to the shell process and routinely exits with code 1 on success.
      ignoreExitCode = true;
    } else {
      command = 'xdg-open';
      args = [absPath];
    }

    const res = await spawnDetachedChecked(command, args, platform, {
      windowsHide,
      ignoreExitCode,
    });
    return res.ok
      ? { ok: true, editorLabel: 'System Default' }
      : { ok: false, error: res.error || 'Failed to open with system default app' };
  };

  return {
    async listEditors(options) {
      const targets = await discoverInstalled(Boolean(options?.force));
      return {
        platform,
        editors: toPublicEditors(targets),
        checkedAt: cacheCheckedAt || Date.now(),
      };
    },

    async inspectFile(rawPath) {
      const absPath = validateLocalAbsPath(rawPath, platform);
      if (!absPath) {
        return {
          ok: false,
          exists: false,
          isFile: false,
          isDirectory: false,
          size: 0,
          error: 'Invalid local path',
        };
      }
      try {
        const st = await fs.promises.stat(absPath);
        return {
          ok: true,
          exists: true,
          isFile: st.isFile(),
          isDirectory: st.isDirectory(),
          size: st.isFile() ? st.size : 0,
        };
      } catch (err) {
        const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : '';
        if (code === 'ENOENT' || code === 'ENOTDIR') {
          return {
            ok: true,
            exists: false,
            isFile: false,
            isDirectory: false,
            size: 0,
          };
        }
        return {
          ok: false,
          exists: false,
          isFile: false,
          isDirectory: false,
          size: 0,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async openInEditor(req) {
      const absPath = validateLocalAbsPath(req?.path, platform);
      if (!absPath) {
        return { ok: false, error: 'Invalid local path' };
      }

      let isDirectory = false;
      try {
        const st = await fs.promises.stat(absPath);
        isDirectory = st.isDirectory();
      } catch {
        return { ok: false, error: 'File does not exist locally' };
      }

      const pref = req?.editor ?? 'auto';
      const line = typeof req?.line === 'number' && Number.isInteger(req.line) && req.line > 0
        ? req.line
        : undefined;

      if (pref === 'custom') {
        const parsed = parseCustomEditorCommand(req?.customCommand || '', absPath, line);
        if (!parsed) {
          return { ok: false, error: 'Custom editor command is empty or invalid' };
        }
        if (platform === 'win32' && /\.(?:cmd|bat)$/i.test(parsed.executable)) {
          return {
            ok: false,
            error: 'Windows .cmd/.bat wrappers are blocked for safety; specify the .exe path directly',
          };
        }
        if (platform === 'darwin' && /\.app$/i.test(parsed.executable)) {
          const hasFlagArg = parsed.args.some((a) => a.startsWith('-'));
          const openArgs = hasFlagArg
            ? ['-a', parsed.executable, '--args', ...parsed.args]
            : ['-a', parsed.executable, ...parsed.args];
          const res = await spawnDetachedChecked('/usr/bin/open', openArgs, platform);
          return res.ok
            ? { ok: true, editorLabel: path.basename(parsed.executable, '.app') }
            : { ok: false, error: res.error || 'Failed to launch custom app' };
        }
        const res = await spawnDetachedChecked(parsed.executable, parsed.args, platform);
        return res.ok
          ? { ok: true, editorLabel: path.basename(parsed.executable) }
          : { ok: false, error: res.error || 'Failed to launch custom editor' };
      }

      const installed = await discoverInstalled(false);
      let chosen: InstalledEditorTarget | undefined;
      if (isKnownEditorId(pref)) {
        chosen = installed.find((item) => item.id === pref);
      }
      if (!chosen) {
        chosen = installed[0];
      }

      if (!chosen) {
        return openWithSystemDefault(absPath);
      }

      const launch = buildEditorLaunchArgs(chosen, absPath, isDirectory, line);
      const res = await spawnDetachedChecked(launch.command, launch.args, platform);
      if (!res.ok && isKnownEditorId(pref)) {
        return {
          ok: false,
          error: res.error || `Failed to launch ${getKnownEditorLabel(pref)}`,
        };
      }
      return res.ok
        ? { ok: true, editorLabel: chosen.label }
        : { ok: false, error: res.error || `Failed to launch ${chosen.label}` };
    },

    async revealInFileManager(rawPath) {
      const absPath = validateLocalAbsPath(rawPath, platform);
      if (!absPath) {
        return { ok: false, error: 'Invalid local path' };
      }

      let isDirectory = false;
      try {
        const st = await fs.promises.stat(absPath);
        isDirectory = st.isDirectory();
      } catch {
        return { ok: false, error: 'File does not exist locally' };
      }

      if (platform === 'darwin') {
        return spawnDetachedChecked('/usr/bin/open', ['-R', absPath], platform);
      }
      if (platform === 'win32') {
        // Explorer expects `/select,"C:\path with spaces\file"` verbatim and exits with code 1 on success.
        const safeWinPath = absPath.replace(/"/g, '');
        return spawnDetachedChecked('explorer.exe', [`/select,"${safeWinPath}"`], platform, {
          windowsHide: false,
          windowsVerbatimArguments: true,
          ignoreExitCode: true,
        });
      }
      const targetDir = isDirectory ? absPath : path.dirname(absPath);
      return spawnDetachedChecked('xdg-open', [targetDir], platform);
    },

    async readForSave(rawPath) {
      const absPath = validateLocalAbsPath(rawPath, platform);
      if (!absPath) {
        return { ok: false, code: 'INVALID_PATH', error: 'Invalid local path' };
      }

      let resolvedPath = absPath;
      try {
        resolvedPath = await fs.promises.realpath(absPath);
      } catch {
        // Fall through to stat() so missing files still return NOT_FOUND cleanly.
      }
      if (isBlockedSensitiveReadPath(resolvedPath) || isBlockedSensitiveReadPath(absPath)) {
        return {
          ok: false,
          code: 'INVALID_PATH',
          error: 'Reading sensitive credential or system secret files is blocked',
        };
      }

      let st: fs.Stats;
      try {
        st = await fs.promises.stat(absPath);
      } catch (err) {
        const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : '';
        if (code === 'ENOENT' || code === 'ENOTDIR') {
          return { ok: false, code: 'NOT_FOUND', error: 'File does not exist locally' };
        }
        return {
          ok: false,
          code: 'ERROR',
          error: err instanceof Error ? err.message : String(err),
        };
      }

      if (st.isDirectory()) {
        return { ok: false, code: 'IS_DIRECTORY', error: 'Directories cannot be saved as a single file' };
      }
      if (!st.isFile()) {
        return { ok: false, code: 'NOT_REGULAR_FILE', error: 'Only regular files can be saved' };
      }
      if (st.size > FILE_SAVE_MAX_BRIDGE_BYTES) {
        return {
          ok: false,
          code: 'TOO_LARGE',
          size: st.size,
          error: 'File exceeds bridge transfer size limit',
        };
      }

      try {
        const buf = await fs.promises.readFile(absPath);
        return {
          ok: true,
          base64: buf.toString('base64'),
          size: buf.byteLength,
          fileName: path.basename(absPath),
        };
      } catch (err) {
        return {
          ok: false,
          code: 'ERROR',
          error: err instanceof Error ? err.message : String(err),
        };
      }
    },

    async saveAsNative(rawPath, suggestedName) {
      if (saveDialogInFlight) {
        return { ok: false, code: 'BUSY', error: 'A save dialog is already open' };
      }

      const absPath = validateLocalAbsPath(rawPath, platform);
      if (!absPath) {
        return { ok: false, code: 'INVALID_PATH', error: 'Invalid local path' };
      }

      let st: fs.Stats;
      try {
        st = await fs.promises.stat(absPath);
      } catch (err) {
        const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : '';
        if (code === 'ENOENT' || code === 'ENOTDIR') {
          return { ok: false, code: 'NOT_FOUND', error: 'File does not exist locally' };
        }
        return {
          ok: false,
          code: 'ERROR',
          error: err instanceof Error ? err.message : String(err),
        };
      }

      if (st.isDirectory()) {
        return { ok: false, code: 'IS_DIRECTORY', error: 'Directories cannot be saved as a single file' };
      }
      if (!st.isFile()) {
        return { ok: false, code: 'NOT_REGULAR_FILE', error: 'Only regular files can be saved' };
      }

      saveDialogInFlight = true;
      try {
        const safeName = sanitizeSuggestedFileName(suggestedName, absPath);
        const picked = await promptNativeSavePath(safeName, platform);
        if (picked.status === 'cancelled') {
          return { ok: true, cancelled: true };
        }
        if (picked.status === 'error') {
          return { ok: false, code: 'ERROR', error: picked.error };
        }

        const destPath = picked.destPath;
        const resolvedSrc = path.resolve(absPath);
        const resolvedDest = path.resolve(destPath);
        let sameFile =
          platform === 'win32'
            ? resolvedSrc.toLowerCase() === resolvedDest.toLowerCase()
            : resolvedSrc === resolvedDest;

        if (!sameFile) {
          // Guard symlinks, hardlinks, and case-insensitive filesystems (macOS APFS / Windows NTFS)
          // so copyFile never truncates the source file in-place.
          try {
            const destStat = await fs.promises.stat(destPath);
            if (st.dev === destStat.dev && st.ino === destStat.ino && st.ino !== 0) {
              sameFile = true;
            } else {
              const [realSrc, realDest] = await Promise.all([
                fs.promises.realpath(absPath),
                fs.promises.realpath(destPath),
              ]);
              sameFile =
                platform === 'win32'
                  ? realSrc.toLowerCase() === realDest.toLowerCase()
                  : realSrc === realDest;
            }
          } catch {
            // Destination does not exist yet; safe to copy.
          }
        }

        if (!sameFile) {
          await fs.promises.copyFile(absPath, destPath);
        }
        return { ok: true, savedPath: destPath };
      } catch (err) {
        return {
          ok: false,
          code: 'ERROR',
          error: err instanceof Error ? err.message : String(err),
        };
      } finally {
        saveDialogInFlight = false;
      }
    },
  };
}

export { KNOWN_EDITORS };
