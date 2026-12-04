import { APP_META, type AppIdentity } from '../shared/core/meta.ts';

export type CliLocale = 'zh' | 'en';
export type CliStepStatus = 'ok' | 'warn' | 'error' | 'info' | 'running';
export type CliTone = 'ok' | 'warn' | 'error' | 'info';
export type CliErrorKind =
  | 'node-version'
  | 'network'
  | 'integrity'
  | 'permission'
  | 'missing-app'
  | 'missing-backup'
  | 'active-session'
  | 'unknown';

export interface CliUiOptions {
  locale?: CliLocale;
  platform?: NodeJS.Platform;
  arch?: string;
  isTTY?: boolean;
  useColor?: boolean;
  stream?: { write(chunk: string): unknown };
}

export interface CliBannerParams {
  version?: string | null;
  nodeVersion?: string;
  meta?: AppIdentity;
}

export interface CliErrorGuide {
  kind: CliErrorKind;
  title: string;
  lines: string[];
}

const ANSI_RE = /\x1b\[[0-9;]*m/g;
const SPINNER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const;
const BOX_INNER_WIDTH = 64;

const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m',
} as const;

export function stripAnsi(text: string): string {
  return String(text || '').replace(ANSI_RE, '');
}

function isWideCodePoint(cp: number): boolean {
  return (
    cp >= 0x1100 &&
    (cp <= 0x115f ||
      cp === 0x2329 ||
      cp === 0x232a ||
      (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
      (cp >= 0xac00 && cp <= 0xd7a3) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe10 && cp <= 0xfe19) ||
      (cp >= 0xfe30 && cp <= 0xfe6f) ||
      (cp >= 0xff00 && cp <= 0xff60) ||
      (cp >= 0xffe0 && cp <= 0xffe6) ||
      (cp >= 0x20000 && cp <= 0x3fffd))
  );
}

/**
 * Estimates terminal display column width (CJK full-width = 2, ANSI codes = 0).
 */
export function displayWidth(text: string): number {
  const clean = stripAnsi(text);
  let width = 0;
  for (const ch of clean) {
    const cp = ch.codePointAt(0);
    if (cp === undefined) continue;
    width += isWideCodePoint(cp) ? 2 : 1;
  }
  return width;
}

export function padEndDisplay(text: string, targetWidth: number): string {
  const w = displayWidth(text);
  return w >= targetWidth ? text : `${text}${' '.repeat(targetWidth - w)}`;
}

export function resolveCliLocale(
  argv: string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env
): CliLocale {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--lang' && i + 1 < argv.length) {
      const next = argv[i + 1].trim().toLowerCase();
      if (next.startsWith('zh')) return 'zh';
      if (next.startsWith('en')) return 'en';
    } else if (arg.startsWith('--lang=')) {
      const val = arg.slice('--lang='.length).trim().toLowerCase();
      if (val.startsWith('zh')) return 'zh';
      if (val.startsWith('en')) return 'en';
    }
  }

  const explicit = String(env.AGT_LANG || '').trim().toLowerCase();
  if (explicit.startsWith('zh')) return 'zh';
  if (explicit.startsWith('en')) return 'en';

  const envLocale = String(env.LC_ALL || env.LC_MESSAGES || env.LANG || '').toLowerCase();
  if (envLocale.startsWith('zh')) return 'zh';
  if (envLocale && !envLocale.startsWith('c') && !envLocale.startsWith('posix')) {
    return 'en';
  }

  try {
    const intlLocale = Intl.DateTimeFormat().resolvedOptions().locale.toLowerCase();
    if (intlLocale.startsWith('zh')) return 'zh';
  } catch {
    // Fall back to English when Intl locale is unavailable.
  }
  return 'en';
}

export function shouldUseAnsiColor(
  isTTY = Boolean(process.stdout.isTTY),
  env: NodeJS.ProcessEnv = process.env
): boolean {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return false;
  if (String(env.TERM || '').toLowerCase() === 'dumb') return false;
  if (env.FORCE_COLOR && env.FORCE_COLOR !== '0') return true;
  return isTTY;
}

export function formatPlatformLabel(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): string {
  const osName =
    platform === 'darwin'
      ? 'macOS'
      : platform === 'win32'
        ? 'Windows'
        : platform === 'linux'
          ? 'Linux'
          : platform;
  return `${osName} (${arch})`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatElapsedMs(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function renderProgressBar(ratio: number, width = 20): string {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  const filled = Math.round(clamped * width);
  return `${'█'.repeat(filled)}${'░'.repeat(Math.max(0, width - filled))}`;
}

export function formatOnlineInstallCmd(
  platform: NodeJS.Platform = process.platform,
  meta: AppIdentity = APP_META
): string {
  const url = `https://raw.githubusercontent.com/${meta.githubOwner}/${meta.githubRepo}/main/install.mjs`;
  return platform === 'win32' ? `irm ${url} | node` : `curl -fsSL ${url} | node`;
}

export function formatCliCommandPrefix(
  platform: NodeJS.Platform = process.platform,
  meta: AppIdentity = APP_META
): string {
  return platform === 'win32'
    ? `node "$HOME\\${meta.homeDirName}\\runtime\\cli.mjs"`
    : `node ~/${meta.homeDirName}/runtime/cli.mjs`;
}

function makeStyle(useColor: boolean) {
  const wrap = (code: string) => (text: string) => (useColor ? `${code}${text}${ANSI.reset}` : text);
  return {
    bold: wrap(ANSI.bold),
    dim: wrap(ANSI.dim),
    gray: wrap(ANSI.gray),
    cyan: wrap(ANSI.cyan),
    blue: wrap(ANSI.blue),
    violet: wrap(ANSI.magenta),
    green: wrap(ANSI.green),
    amber: wrap(ANSI.yellow),
    red: wrap(ANSI.red),
  };
}

export type CliStyler = ReturnType<typeof makeStyle>;

export function renderBanner(
  params: CliBannerParams & {
    locale: CliLocale;
    platform: NodeJS.Platform;
    arch: string;
    useColor: boolean;
  }
): string {
  const s = makeStyle(params.useColor);
  const meta = params.meta ?? APP_META;
  const verTag = params.version ? `  ${s.blue(`v${params.version.replace(/^v/i, '')}`)}` : '';
  const nodeTag = params.nodeVersion ? ` · Node ${params.nodeVersion}` : '';
  const subtitle =
    params.locale === 'zh'
      ? `桌面增强助手 · ${formatPlatformLabel(params.platform, params.arch)}${nodeTag}`
      : `Desktop Helper · ${formatPlatformLabel(params.platform, params.arch)}${nodeTag}`;
  const divider = s.gray('─'.repeat(BOX_INNER_WIDTH));

  return [
    '',
    `  ${s.cyan('╭▲╮')}  ${s.bold(meta.displayName)}${verTag}`,
    `  ${s.violet('╰─╯')}  ${s.gray(subtitle)}`,
    `  ${divider}`,
    '',
  ].join('\n');
}

export function renderCalloutBox(params: {
  tone: CliTone;
  title: string;
  lines: string[];
  useColor: boolean;
}): string {
  const s = makeStyle(params.useColor);
  const borderColor =
    params.tone === 'ok'
      ? s.green
      : params.tone === 'warn'
        ? s.amber
        : params.tone === 'error'
          ? s.red
          : s.cyan;

  const titleText = params.title.trim();
  const titleWidth = displayWidth(titleText);
  const rightRuleLen = Math.max(2, BOX_INNER_WIDTH - titleWidth - 4);
  const top = `  ${borderColor('╭─')} ${s.bold(borderColor(titleText))} ${borderColor('─'.repeat(rightRuleLen))}`;
  const body = params.lines.map((line) => (line ? `  ${borderColor('│')}  ${line}` : `  ${borderColor('│')}`));
  const bottom = `  ${borderColor(`╰${'─'.repeat(BOX_INNER_WIDTH)}`)}`;
  return [top, ...body, bottom].join('\n');
}

/**
 * Classifies common installation / CLI failures and builds actionable platform-aware recovery steps.
 */
export function buildCliErrorGuide(
  err: unknown,
  options: {
    locale: CliLocale;
    platform?: NodeJS.Platform;
    logFile?: string;
    cliCmd?: string;
    meta?: AppIdentity;
  }
): CliErrorGuide {
  const platform = options.platform ?? process.platform;
  const meta = options.meta ?? APP_META;
  const isZh = options.locale === 'zh';
  const msg = err instanceof Error ? err.message : String(err || 'Unknown error');
  const code = String((err as NodeJS.ErrnoException | null)?.code || '');
  const lower = `${code} ${msg}`.toLowerCase();
  const onlineCmd = formatOnlineInstallCmd(platform, meta);
  const cliCmd = options.cliCmd || formatCliCommandPrefix(platform, meta);

  if (/node\.js\s*>=\s*\d|version too old/i.test(msg)) {
    return {
      kind: 'node-version',
      title: isZh ? '安装中止 · Node.js 版本过低' : 'Aborted · Unsupported Node.js Version',
      lines: isZh
        ? [
            msg,
            '',
            '修复建议：',
            platform === 'darwin'
              ? '1. 使用 Homebrew 升级：brew install node@22'
              : platform === 'win32'
                ? '1. 使用 winget 升级：  winget install OpenJS.NodeJS.LTS'
                : '1. 使用包管理器或 nvm 升级到 Node.js 22 LTS 以上版本',
            platform === 'win32'
              ? '2. 或前往官网下载安装包：https://nodejs.org/'
              : '2. 或使用 nvm 切换：   nvm install 22 && nvm use 22',
            '3. 升级完成后重新执行安装命令即可。',
          ]
        : [
            msg,
            '',
            'How to fix:',
            platform === 'darwin'
              ? '1. Upgrade via Homebrew:  brew install node@22'
              : platform === 'win32'
                ? '1. Upgrade via winget:    winget install OpenJS.NodeJS.LTS'
                : '1. Upgrade to Node.js 22 LTS+ via your package manager or nvm',
            platform === 'win32'
              ? '2. Or download installer: https://nodejs.org/'
              : '2. Or switch via nvm:     nvm install 22 && nvm use 22',
            '3. Re-run this command after upgrading.',
          ],
    };
  }

  if (
    /etimedout|econnreset|econnrefused|enotfound|eai_again|fetch failed|timed out|abort|http (403|404|429|5\d\d)/i.test(
      lower
    )
  ) {
    return {
      kind: 'network',
      title: isZh ? '网络请求失败 · 无法拉取 GitHub Release' : 'Network Error · GitHub Release Unreachable',
      lines: isZh
        ? [
            msg,
            '本地已有配置与旧版本保持原样未被改动。',
            '',
            '排查与替代方案：',
            platform === 'win32'
              ? `1. 配置终端代理后重试：$env:HTTPS_PROXY="http://127.0.0.1:7890"; ${onlineCmd}`
              : `1. 配置终端代理后重试：HTTPS_PROXY=http://127.0.0.1:7890 ${onlineCmd}`,
            `2. 或从源码本地构建安装：git clone ${meta.repoUrl}.git && cd ${meta.githubRepo} && pnpm install && pnpm build && node dist/cli.mjs install`,
          ]
        : [
            msg,
            'Existing local configuration and runtime were left untouched.',
            '',
            'How to fix:',
            platform === 'win32'
              ? `1. Retry with proxy:  $env:HTTPS_PROXY="http://127.0.0.1:7890"; ${onlineCmd}`
              : `1. Retry with proxy:  HTTPS_PROXY=http://127.0.0.1:7890 ${onlineCmd}`,
            `2. Or build locally:  git clone ${meta.repoUrl}.git && cd ${meta.githubRepo} && pnpm install && pnpm build && node dist/cli.mjs install`,
          ],
    };
  }

  if (/sha-256 mismatch|size mismatch|integrity|invalid manifest|missing bundle/i.test(lower)) {
    return {
      kind: 'integrity',
      title: isZh ? '产物校验失败 · 已中止部署' : 'Integrity Check Failed · Deploy Aborted',
      lines: isZh
        ? [
            msg,
            '为防止写入残缺或被篡改的产物，现有安装未被替换。',
            '',
            '修复建议：',
            `1. 可能是网络传输截断，请重新执行：${onlineCmd}`,
            `2. 如持续失败，可指定历史稳定版本：${onlineCmd}${platform === 'win32' ? '' : ' -'} --tag v0.5.0`,
          ]
        : [
            msg,
            'Existing installation was kept intact to protect against corrupted assets.',
            '',
            'How to fix:',
            `1. Retry the download:        ${onlineCmd}`,
            `2. Or pin a stable release:   ${cliCmd} update --tag v0.5.0`,
          ],
    };
  }

  if (/eperm|ebusy|eacces|launchctl|schtasks|access is denied|permission denied/i.test(lower)) {
    return {
      kind: 'permission',
      title: isZh ? '权限或文件占用受限' : 'Permission or File-Lock Error',
      lines: isZh
        ? [
            msg,
            '',
            '排查步骤：',
            platform === 'win32'
              ? '1. 关闭工作目录位于 ~/.antigravity-helper/runtime 的终端窗口或编辑器。'
              : '1. 确认当前在桌面图形终端中运行（非受限 SSH 会话）。',
            platform === 'win32'
              ? '2. 检查 Windows Defender 或安全软件是否拦截了计划任务 / .vbs 启动器。'
              : `2. 重新运行安装：${cliCmd} install`,
            `3. 运行体检查看详细状态：${cliCmd} doctor`,
            ...(options.logFile ? [`4. 查看后台日志：${options.logFile}`] : []),
          ]
        : [
            msg,
            '',
            'How to fix:',
            platform === 'win32'
              ? '1. Close any terminal or editor whose working directory is inside runtime/.'
              : '1. Ensure you are running inside a local GUI desktop terminal.',
            platform === 'win32'
              ? '2. Check whether antivirus quarantined the .vbs launcher or blocked schtasks.'
              : `2. Retry installation:  ${cliCmd} install`,
            `3. Run diagnostics:     ${cliCmd} doctor`,
            ...(options.logFile ? [`4. Check daemon log:    ${options.logFile}`] : []),
          ],
    };
  }

  if (/desktop application not found/i.test(lower)) {
    return {
      kind: 'missing-app',
      title: isZh ? '未找到 Antigravity 客户端' : 'Antigravity Application Not Found',
      lines: isZh
        ? [
            msg,
            '',
            '排查步骤：',
            platform === 'darwin'
              ? '1. 确认 Antigravity.app 已安装在 /Applications 或 ~/Applications。'
              : platform === 'win32'
                ? '1. 确认 Antigravity.exe 已安装；如果是自定义路径，请先手动打开一次 Antigravity。'
                : '1. 确认 antigravity 可执行文件位于 PATH 或 /usr/bin/antigravity。',
            `2. 打开 Antigravity 后运行体检：${cliCmd} doctor`,
          ]
        : [
            msg,
            '',
            'How to fix:',
            platform === 'darwin'
              ? '1. Ensure Antigravity.app is installed in /Applications or ~/Applications.'
              : platform === 'win32'
                ? '1. Ensure Antigravity.exe is installed, or launch Antigravity manually once first.'
                : '1. Ensure the antigravity binary exists in /usr/bin or /opt/Antigravity.',
            `2. Then run diagnostics: ${cliCmd} doctor`,
          ],
    };
  }

  if (/no backup found/i.test(lower)) {
    return {
      kind: 'missing-backup',
      title: isZh ? '无法回滚 · 没有可用的历史备份' : 'Rollback Unavailable · No Backup Found',
      lines: isZh
        ? [
            msg,
            '仅在执行过版本更新后才会自动生成上一版本的备份。',
            '',
            '可选操作：',
            `1. 查看当前安装状态：${cliCmd} doctor`,
            `2. 安装指定历史版本：${cliCmd} update --tag <vX.Y.Z> --force`,
          ]
        : [
            msg,
            'A backup is created automatically when upgrading from an existing version.',
            '',
            'Options:',
            `1. Check current state:    ${cliCmd} doctor`,
            `2. Install a specific tag: ${cliCmd} update --tag <vX.Y.Z> --force`,
          ],
    };
  }

  if (/active antigravity conversation detected/i.test(lower)) {
    return {
      kind: 'active-session',
      title: isZh ? '已保护活跃会话 · 跳过强制重启' : 'Protected Active Session · Relaunch Skipped',
      lines: isZh
        ? [
            '检测到最近 15 秒内仍有对话写入，为避免中断生成已阻止本次重启。',
            '',
            '可选操作：',
            `1. 等待当前回复完成后重新运行：${cliCmd} relaunch`,
            `2. 确认无重要任务时强制重启：  ${cliCmd} relaunch --force`,
          ]
        : [
            'Recent conversation activity was detected within the last 15s.',
            '',
            'Options:',
            `1. Wait for the turn to finish, then run: ${cliCmd} relaunch`,
            `2. Or force relaunch if safe:             ${cliCmd} relaunch --force`,
          ],
    };
  }

  return {
    kind: 'unknown',
    title: isZh ? '操作执行失败' : 'Command Failed',
    lines: isZh
      ? [
          msg,
          '',
          '建议排查：',
          `1. 运行体检查看环境与进程状态：${cliCmd} doctor`,
          ...(options.logFile ? [`2. 查看后台日志：${options.logFile}`] : []),
        ]
      : [
          msg,
          '',
          'Suggested next steps:',
          `1. Inspect diagnostics: ${cliCmd} doctor`,
          ...(options.logFile ? [`2. Check daemon log:    ${options.logFile}`] : []),
        ],
  };
}

export interface CliReporter {
  readonly locale: CliLocale;
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly isTTY: boolean;
  readonly useColor: boolean;
  readonly style: CliStyler;
  banner(params?: CliBannerParams): void;
  stepStart(index: number, total: number, title: string): void;
  stepEnd(status: Exclude<CliStepStatus, 'running'>, details?: string[], elapsedMs?: number): void;
  step(
    index: number,
    total: number,
    title: string,
    status: Exclude<CliStepStatus, 'running'>,
    details?: string[],
    elapsedMs?: number
  ): void;
  box(tone: CliTone, title: string, lines: string[]): void;
  errorGuide(err: unknown, context?: { logFile?: string; cliCmd?: string }): CliErrorGuide;
  kvRows(rows: Array<[string, string]>): void;
  line(text?: string): void;
}

export function createCliReporter(options?: CliUiOptions): CliReporter {
  const locale = options?.locale ?? resolveCliLocale();
  const platform = options?.platform ?? process.platform;
  const arch = options?.arch ?? process.arch;
  const isTTY = options?.isTTY ?? Boolean(process.stdout.isTTY);
  const useColor = options?.useColor ?? shouldUseAnsiColor(isTTY);
  const stream = options?.stream ?? process.stdout;
  const s = makeStyle(useColor);
  const animate = isTTY && !process.env.CI;

  let activeStep: {
    index: number;
    total: number;
    title: string;
    startedAt: number;
    frame: number;
    rendered: boolean;
    delayTimer: ReturnType<typeof setTimeout> | null;
    timer: ReturnType<typeof setInterval> | null;
  } | null = null;

  const write = (chunk: string) => {
    stream.write(chunk);
  };

  const statusIcon = (status: Exclude<CliStepStatus, 'running'>): string => {
    if (status === 'ok') return s.green('✔');
    if (status === 'warn') return s.amber('⚠');
    if (status === 'error') return s.red('✖');
    return s.cyan('●');
  };

  const clearSpinnerLine = () => {
    if (animate && activeStep?.rendered) {
      write('\r\x1b[2K');
    }
  };

  const stopActiveTimer = () => {
    if (activeStep?.delayTimer) {
      clearTimeout(activeStep.delayTimer);
      activeStep.delayTimer = null;
    }
    if (activeStep?.timer) {
      clearInterval(activeStep.timer);
      activeStep.timer = null;
    }
  };

  const formatStepLine = (
    index: number,
    total: number,
    title: string,
    icon: string,
    elapsedMs?: number
  ): string => {
    const tag = s.gray(`[${index}/${total}]`);
    const elapsed = elapsedMs !== undefined ? `  ${s.gray(formatElapsedMs(elapsedMs))}` : '';
    return `  ${icon} ${tag} ${s.bold(title)}${elapsed}`;
  };

  const emitStep = (
    index: number,
    total: number,
    title: string,
    status: Exclude<CliStepStatus, 'running'>,
    details?: string[],
    elapsedMs?: number
  ) => {
    write(`${formatStepLine(index, total, title, statusIcon(status), elapsedMs)}\n`);
    if (details && details.length > 0) {
      for (const detail of details) {
        write(`        ${detail}\n`);
      }
    }
  };

  return {
    locale,
    platform,
    arch,
    isTTY,
    useColor,
    style: s,

    banner(params) {
      write(
        `${renderBanner({
          version: params?.version,
          nodeVersion: params?.nodeVersion ?? process.version,
          meta: params?.meta,
          locale,
          platform,
          arch,
          useColor,
        })}\n`
      );
    },

    stepStart(index, total, title) {
      stopActiveTimer();
      activeStep = {
        index,
        total,
        title,
        startedAt: Date.now(),
        frame: 0,
        rendered: false,
        delayTimer: null,
        timer: null,
      };
      if (animate) {
        const renderFrame = () => {
          if (!activeStep) return;
          activeStep.rendered = true;
          const spin = s.cyan(SPINNER_FRAMES[activeStep.frame % SPINNER_FRAMES.length]);
          activeStep.frame += 1;
          write(`\r\x1b[2K${formatStepLine(index, total, title, spin)}`);
        };
        // Defer first spinner frame slightly so sub-80ms steps print once without flicker.
        activeStep.delayTimer = setTimeout(() => {
          if (!activeStep) return;
          activeStep.delayTimer = null;
          renderFrame();
          activeStep.timer = setInterval(renderFrame, 90);
          activeStep.timer.unref?.();
        }, 80);
        activeStep.delayTimer.unref?.();
      }
    },

    stepEnd(status, details, elapsedMs) {
      if (!activeStep) return;
      const finished = activeStep;
      const hadRendered = finished.rendered;
      stopActiveTimer();
      activeStep = null;
      if (animate && hadRendered) {
        write('\r\x1b[2K');
      }
      const elapsed = elapsedMs ?? Date.now() - finished.startedAt;
      emitStep(finished.index, finished.total, finished.title, status, details, elapsed);
    },

    step(index, total, title, status, details, elapsedMs) {
      stopActiveTimer();
      if (activeStep) {
        clearSpinnerLine();
        activeStep = null;
      }
      emitStep(index, total, title, status, details, elapsedMs);
    },

    box(tone, title, lines) {
      stopActiveTimer();
      if (activeStep) {
        clearSpinnerLine();
        activeStep = null;
      }
      write(`\n${renderCalloutBox({ tone, title, lines, useColor })}\n\n`);
    },

    errorGuide(err, context) {
      const guide = buildCliErrorGuide(err, {
        locale,
        platform,
        logFile: context?.logFile,
        cliCmd: context?.cliCmd,
      });
      this.box('error', guide.title, guide.lines);
      return guide;
    },

    kvRows(rows) {
      if (rows.length === 0) return;
      const maxLabelWidth = rows.reduce((max, [label]) => Math.max(max, displayWidth(label)), 0);
      for (const [label, value] of rows) {
        const padded = padEndDisplay(label, maxLabelWidth);
        write(`  ${s.gray(padded)}  ${value}\n`);
      }
    },

    line(text = '') {
      write(`${text}\n`);
    },
  };
}
