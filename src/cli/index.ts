import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  countChangelogItems,
  flattenChangelogItems,
  getChangelogCategoryLabel,
  type ChangelogRelease,
} from '../shared/core/changelog.ts';
import { APP_META } from '../shared/core/meta.ts';
import { normalizeConfig } from '../shared/core/config.ts';
import { discoverCdpPort, listEligibleTargets, resolveActivePortFile } from '../node/core/bridge.ts';
import {
  createCliReporter,
  formatCliCommandPrefix,
  formatOnlineInstallCmd,
  resolveCliLocale,
  type CliReporter,
} from './ui.ts';
import {
  ensureCdpLauncher,
  findAntigravityAppPath,
  probeAntigravityHostProcesses,
  relaunchAntigravitySafely,
  removeCdpLauncher,
  sleepSync,
} from '../node/system/relaunch.ts';
import { ensureConfigFile, loadConfig, loadI18nOverrides, saveConfig } from '../node/core/store.ts';
import {
  inspectServiceStatus,
  installBackgroundService,
  isDaemonRunning,
  probeCdpVersion,
  restartBackgroundService,
  stopDaemonByPidFile,
  uninstallBackgroundService,
} from '../node/system/service.ts';
import { isDevLeaseActive, isDevStandbyAcked } from '../node/system/dev-lease.ts';
import {
  deployFromDirectory,
  readManifest,
  rollbackBundles,
  verifyDirectoryIntegrity,
} from '../node/system/manifest.ts';
import {
  isNodeVersionSupported,
  resolvePaths,
  resolveStableNodeExecPath,
} from '../node/core/paths.ts';
import { runDaemonOneShot, startDaemon } from '../node/core/runner.ts';
import { applyReleaseUpdate, checkForUpdate } from '../node/system/updater.ts';

function hasFlag(argv: string[], flag: string): boolean {
  return argv.some((a) => a === flag || a.startsWith(`${flag}=`));
}

function getFlagValue(argv: string[], flag: string): string | null {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === flag && i + 1 < argv.length) return argv[i + 1];
    if (argv[i].startsWith(`${flag}=`)) return argv[i].slice(flag.length + 1);
  }
  return null;
}

function resolveDisplayVersion(sourceDistDir: string, runtimeDir: string): string | null {
  return readManifest(runtimeDir)?.version ?? readManifest(sourceDistDir)?.version ?? null;
}

function printUsage(ui: CliReporter, version: string | null): void {
  const isZh = ui.locale === 'zh';
  const s = ui.style;
  ui.banner({ version });
  ui.line(
    isZh
      ? `  ${s.bold('用法：')} ${APP_META.appId} <command> [options]`
      : `  ${s.bold('Usage:')} ${APP_META.appId} <command> [options]`
  );
  ui.line();
  ui.line(`  ${s.bold(isZh ? '常用命令：' : 'Commands:')}`);
  ui.kvRows(
    isZh
      ? [
          ['install', `部署产物到 ~/${APP_META.homeDirName}/runtime 并启用后台自启（--with-launcher / --no-auto-relaunch / --no-service）`],
          ['update', '从 GitHub Releases 检查并执行 SHA-256 校验更新（--check / --tag <vX.Y.Z> / --force）'],
          ['rollback', `从 ~/${APP_META.homeDirName}/backup 恢复上一版本并重启后台服务`],
          ['uninstall', '清理页面注入、停止服务并移除运行时文件（--purge 连同 config.json 一并清除）'],
          ['relaunch', '安全重启 Antigravity 并附带 --remote-debugging-port=0（15 秒活跃会话保护，可加 --force）'],
          ['doctor', '检查 Node 版本、运行时完整性、自启服务状态与 CDP 连接状态'],
          ['config', '确保并打印当前 config.json 路径与生效配置'],
          ['start', '前台运行 CDP 注入守护进程（--once / --cleanup-only）'],
          ['dev', '源码开发模式：监听改动并热重载注入'],
        ]
      : [
          ['install', `Deploy bundles into ~/${APP_META.homeDirName}/runtime and enable background service (--with-launcher / --no-auto-relaunch / --no-service)`],
          ['update', 'Check or apply a SHA-256 verified update from GitHub Releases (--check / --tag <vX.Y.Z> / --force)'],
          ['rollback', `Restore previous version from ~/${APP_META.homeDirName}/backup and restart service`],
          ['uninstall', 'Clean injected UI, stop service, and remove runtime files (--purge removes config.json too)'],
          ['relaunch', 'Safely restart Antigravity with --remote-debugging-port=0 (15s active-chat guard; --force)'],
          ['doctor', 'Inspect Node version, runtime integrity, service registration, and CDP connectivity'],
          ['config', 'Ensure and print active config file path and contents'],
          ['start', 'Run the CDP injection daemon in the foreground (--once / --cleanup-only)'],
          ['dev', 'Watch source files and hot-reinject during local development'],
        ]
  );
  ui.line();
  ui.line(
    `  ${s.gray(isZh ? '通用选项：--lang zh|en（指定终端语言，默认自动跟随系统）' : 'Global option: --lang zh|en (override auto-detected locale)')}`
  );
  ui.line();
}

function assertSupportedNode(ui: CliReporter): void {
  if (!isNodeVersionSupported(process.versions.node, APP_META.minNodeVersion)) {
    ui.errorGuide(
      new Error(
        `Node.js >= ${APP_META.minNodeVersion} is required (current: ${process.version}).`
      )
    );
    process.exit(1);
  }
}

function formatNodeManagerWarning(
  nodeInfo: ReturnType<typeof resolveStableNodeExecPath>,
  isZh: boolean
): string | null {
  if (!nodeInfo.warning) return null;
  if (!isZh || !nodeInfo.managerName) return nodeInfo.warning;
  return `检测到 Node 由 ${nodeInfo.managerName} 管理（${nodeInfo.nodePath}）；切换或卸载该 Node 版本后请重跑 install 刷新后台服务。`;
}

async function runDoctor(sourceDistDir: string, ui: CliReporter): Promise<void> {
  const isZh = ui.locale === 'zh';
  const s = ui.style;
  const basePaths = resolvePaths();
  const config = loadConfig(basePaths.configFile);
  const paths = resolvePaths(config);
  const nodeOk = isNodeVersionSupported(process.versions.node, APP_META.minNodeVersion);
  const nodeInfo = resolveStableNodeExecPath();

  const runtimeExists = fs.existsSync(paths.runtimeDir);
  const runtimeCheck = runtimeExists ? verifyDirectoryIntegrity(paths.runtimeDir) : null;
  const sourceCheck = verifyDirectoryIntegrity(sourceDistDir);
  const backupManifest = fs.existsSync(paths.backupDir) ? readManifest(paths.backupDir) : null;

  const configExists = fs.existsSync(paths.configFile);
  const serviceStatus = inspectServiceStatus(paths);
  const daemonState = isDaemonRunning(paths.pidFile);
  const activeDevLease = isDevLeaseActive(paths.devLeaseFile, {
    verifyCommand: true,
    cleanupStale: false,
  });
  const standbyAck =
    activeDevLease && daemonState.running
      ? isDevStandbyAcked(paths.devStandbyFile, activeDevLease, daemonState.pid)
      : null;
  const hostAppPath = findAntigravityAppPath(paths.home);
  const hostProcs = probeAntigravityHostProcesses();
  const activePortFile = resolveActivePortFile(paths);
  const cdpPort = discoverCdpPort(paths, config);

  let cdpReachable = false;
  let cdpBrowser = '';
  let cdpError = '';
  let eligibleTargets = 0;

  if (cdpPort !== null) {
    const version = await probeCdpVersion(cdpPort);
    if (version.ok) {
      cdpReachable = true;
      cdpBrowser = version.browser || 'unknown';
      const targets = await listEligibleTargets(cdpPort).catch(() => []);
      eligibleTargets = targets.length;
    } else {
      cdpError = version.error || 'unreachable';
    }
  }

  ui.banner({ version: resolveDisplayVersion(sourceDistDir, paths.runtimeDir) });

  const overrideExists = fs.existsSync(paths.i18nOverrideFile);
  const overrideCount = overrideExists
    ? Object.keys(loadI18nOverrides(paths.i18nOverrideFile)).length
    : 0;

  const serviceSummaryParts = [
    ...(serviceStatus.detail ? [serviceStatus.detail] : []),
    daemonState.running && standbyAck && activeDevLease
      ? isZh
        ? `待命中，PID ${daemonState.pid}，由本地 dev (PID ${activeDevLease.pid}) 接管`
        : `daemon in standby, pid=${daemonState.pid}, yielded to dev pid=${activeDevLease.pid}`
      : daemonState.running
        ? isZh
          ? `守护进程运行中，PID ${daemonState.pid}`
          : `daemon running, pid=${daemonState.pid}`
        : activeDevLease
          ? isZh
            ? `守护进程未运行（本地 dev 运行中，PID ${activeDevLease.pid}）`
            : `daemon not running (local dev active, pid=${activeDevLease.pid})`
          : isZh
            ? '守护进程未运行'
            : 'daemon not running',
  ];

  const runtimeVal = runtimeCheck
    ? runtimeCheck.ok
      ? `${paths.runtimeDir} ${s.green(`(ok, v${runtimeCheck.manifest?.version})`)}`
      : `${paths.runtimeDir} ${s.red(`(${isZh ? '完整性异常' : 'integrity issues'}: ${runtimeCheck.issues.map((i) => `${i.file}:${i.status}`).join(', ')})`)}`
    : `${paths.runtimeDir} ${s.amber(`(${isZh ? '未安装' : 'not installed'})`)}`;

  const portFileVal = activePortFile
    ? `${activePortFile.file} ${s.green(`(${isZh ? '存在' : 'exists'})`)}`
    : paths.portFileCandidates.length > 1
      ? `${paths.portFile} ${s.amber(`(${isZh ? '缺失；已检查' : 'missing; checked'}: ${paths.portFileCandidates.join(', ')})`)}`
      : `${paths.portFile} ${s.amber(`(${fs.existsSync(paths.portFile) ? (isZh ? '存在但无法解析' : 'exists, unreadable') : isZh ? '缺失' : 'missing'})`)}`;

  const rows: Array<[string, string]> = [
    [isZh ? '运行平台:' : 'Platform:', `${process.platform} (${process.arch})`],
    [
      isZh ? 'Node 版本:' : 'Node:',
      `${process.version} ${nodeOk ? s.green('(ok)') : s.red(`(${isZh ? '需要' : 'requires'} >= ${APP_META.minNodeVersion})`)}`,
    ],
    [isZh ? 'Node 路径:' : 'Node path:', nodeInfo.nodePath],
    ...(nodeInfo.warning
      ? [
          [
            isZh ? 'Node 提醒:' : 'Node warning:',
            s.amber(formatNodeManagerWarning(nodeInfo, isZh) || nodeInfo.warning),
          ] as [string, string],
        ]
      : []),
    [isZh ? '已安装程序:' : 'Installed app:', runtimeVal],
    [
      isZh ? '版本备份:' : 'Backup:',
      `${paths.backupDir} ${s.gray(`(${backupManifest ? `v${backupManifest.version}` : isZh ? '无' : 'none'})`)}`,
    ],
    [
      isZh ? '源码产物:' : 'Source bundles:',
      `${sourceDistDir} ${sourceCheck.ok ? s.green(`(ok, v${sourceCheck.manifest?.version})`) : s.amber(`(${isZh ? '未校验或不完整' : 'incomplete or unverified'})`)}`,
    ],
    [
      isZh ? '配置文件:' : 'Config file:',
      `${paths.configFile} ${s.gray(`(${configExists ? (isZh ? '存在' : 'exists') : isZh ? '默认配置' : 'using defaults'}, i18n=${config.i18n.enabled}, updates=${config.updates.mode}, autoRelaunch=${config.cdp.autoRelaunch})`)}`,
    ],
    [
      isZh ? '汉化覆写:' : 'i18n overrides:',
      `${paths.i18nOverrideFile} ${s.gray(`(${overrideExists ? `${overrideCount}` : isZh ? '无' : 'none'})`)}`,
    ],
    [
      isZh ? '后台服务:' : 'Service:',
      `${serviceStatus.installed ? s.green(isZh ? '已注册' : 'installed') : s.amber(isZh ? '未注册' : 'not installed')} ${s.gray(`(${serviceSummaryParts.join('; ')})`)}`,
    ],
    [
      isZh ? '日志文件:' : 'Log file:',
      `${paths.logFile} ${s.gray(`(${fs.existsSync(paths.logFile) ? (isZh ? '存在' : 'exists') : isZh ? '无' : 'none'})`)}`,
    ],
    [
      isZh ? '宿主应用:' : 'Host app:',
      hostAppPath ?? s.amber(isZh ? '未探测到（如已安装可忽略或先启动一次）' : 'not found'),
    ],
    [
      isZh ? '宿主进程:' : 'Host process:',
      hostProcs.length > 0
        ? hostProcs
            .map(
              (p) =>
                `pid=${p.pid} age=${p.elapsedSec}s cdpFlag=${p.hasCdpFlag ? s.green('yes') : s.amber('no')}`
            )
            .join('; ')
        : s.gray(isZh ? '未运行' : 'not detected'),
    ],
    [isZh ? '端口文件:' : 'Port file:', portFileVal],
    [isZh ? 'CDP 端口:' : 'CDP port:', cdpPort !== null ? String(cdpPort) : s.gray(isZh ? '无' : 'none')],
  ];

  if (cdpPort !== null) {
    rows.push([
      isZh ? 'CDP 状态:' : 'CDP status:',
      cdpReachable
        ? s.green(
            isZh
              ? `已连通 (${cdpBrowser})，可注入页面=${eligibleTargets}`
              : `reachable (${cdpBrowser}), eligible page targets=${eligibleTargets}`
          )
        : s.amber(`${isZh ? '未连通' : 'unreachable'} (${cdpError})`),
    ]);
  }

  ui.kvRows(rows);

  const cliCmd = formatCliCommandPrefix(process.platform);
  const hints: string[] = [];
  if (!nodeOk) {
    hints.push(
      isZh
        ? `升级 Node.js 至 >= ${APP_META.minNodeVersion}。`
        : `Upgrade Node.js to >= ${APP_META.minNodeVersion}.`
    );
  }
  if (!runtimeCheck?.ok) {
    const cliEntry = path.join(sourceDistDir, 'cli.mjs');
    const onlineCmd = formatOnlineInstallCmd(process.platform);
    hints.push(
      isZh
        ? `运行 ${s.bold(`node ${cliEntry} install`)}（或 ${s.bold(onlineCmd)}）完成校验部署。`
        : `Run "node ${cliEntry} install" (or "${onlineCmd}") to deploy verified bundles.`
    );
  }
  if (serviceStatus.method === 'vbs-only' || (serviceStatus.detail && !serviceStatus.installed)) {
    hints.push(
      isZh
        ? `Windows 自启注册异常（${serviceStatus.detail}），请检查安全软件放行后重跑 ${s.bold(`${cliCmd} install`)}。`
        : `Windows autostart registration incomplete (${serviceStatus.detail}); check security software and rerun "${cliCmd} install".`
    );
  }
  if (!cdpReachable && hostProcs.some((p) => !p.hasCdpFlag)) {
    hints.push(
      isZh
        ? `Antigravity 当前未带调试端口运行，请退出重开一次，或在无活跃对话时运行 ${s.bold(`${cliCmd} relaunch`)}。`
        : `Antigravity is running without --remote-debugging-port. Quit and reopen once, or run "${cliCmd} relaunch" when idle.`
    );
  }

  if (hints.length > 0) {
    ui.box(
      'warn',
      isZh ? '建议处理步骤' : 'Next Steps',
      hints.map((h, i) => `${s.cyan(`${i + 1}.`)} ${h}`)
    );
  } else if (cdpReachable && runtimeCheck?.ok) {
    ui.box('ok', isZh ? '体检通过 · 一切正常' : 'Doctor Passed · All Systems Ready', [
      isZh
        ? `运行时 v${runtimeCheck.manifest?.version}、后台服务与 CDP（端口 ${cdpPort}，${eligibleTargets} 个窗口）均处于正常状态。`
        : `Runtime v${runtimeCheck.manifest?.version}, background service, and CDP (port ${cdpPort}, ${eligibleTargets} target(s)) are healthy.`,
    ]);
  } else {
    ui.line();
  }
}

async function runInstall(sourceDistDir: string, argv: string[], ui: CliReporter): Promise<void> {
  const isZh = ui.locale === 'zh';
  const s = ui.style;
  const fromBootstrap = hasFlag(argv, '--from-bootstrap');
  const withMacLauncher = hasFlag(argv, '--with-launcher');
  const noAutoRelaunch = hasFlag(argv, '--no-auto-relaunch');
  const noService = hasFlag(argv, '--no-service');
  const cliCmd = formatCliCommandPrefix(process.platform);

  const sourceManifest = readManifest(sourceDistDir);
  const totalSteps = fromBootstrap ? 5 : 4;
  let stepNo = fromBootstrap ? 3 : 1;

  if (!fromBootstrap) {
    ui.banner({ version: sourceManifest?.version ?? null });
    const envStart = Date.now();
    if (!isNodeVersionSupported(process.versions.node, APP_META.minNodeVersion)) {
      ui.step(
        stepNo,
        totalSteps,
        isZh ? '检查运行环境' : 'Check runtime environment',
        'error',
        [
          s.red(
            `Node.js >= ${APP_META.minNodeVersion} is required (current: ${process.version}).`
          ),
        ],
        Date.now() - envStart
      );
      assertSupportedNode(ui);
    }
    const nodeInfo = resolveStableNodeExecPath();
    const nodeWarn = formatNodeManagerWarning(nodeInfo, isZh);
    ui.step(
      stepNo,
      totalSteps,
      isZh ? '检查运行环境' : 'Check runtime environment',
      nodeWarn ? 'warn' : 'ok',
      [
        s.gray(`Node ${process.version} · ${nodeInfo.nodePath}`),
        ...(nodeWarn ? [s.amber(nodeWarn)] : []),
      ],
      Date.now() - envStart
    );
    stepNo += 1;
  } else {
    assertSupportedNode(ui);
  }

  // Step: Config & atomic bundle deployment
  ui.stepStart(
    stepNo,
    totalSteps,
    isZh ? '部署运行时与配置' : 'Deploy runtime & config'
  );
  const basePaths = resolvePaths();
  const cfg = ensureConfigFile(basePaths.configFile);
  if (noAutoRelaunch && cfg.cdp.autoRelaunch) {
    cfg.cdp.autoRelaunch = false;
    saveConfig(basePaths.configFile, cfg);
  }
  const paths = resolvePaths(cfg);
  if (process.platform === 'win32') {
    // Release any fs.watch(runtimeDir) handle held by an older Windows daemon before atomic directory swap.
    stopDaemonByPidFile(paths.pidFile, process.pid);
  }
  const deployRes = deployFromDirectory(sourceDistDir, paths.runtimeDir, paths.backupDir);
  const deployDetails = [
    isZh
      ? `${s.gray('运行时')}  已部署 v${deployRes.version} -> ${paths.runtimeDir}`
      : `Installed v${deployRes.version} -> ${paths.runtimeDir}`,
    ...(deployRes.backupCreated
      ? [
          isZh
            ? `${s.gray('旧备份')}  ${paths.backupDir}（保留 v${deployRes.previousVersion ?? 'unknown'}，支持一键回滚）`
            : `${s.gray('Backup ')}  ${paths.backupDir} (previous v${deployRes.previousVersion ?? 'unknown'} saved)`,
        ]
      : []),
    `${s.gray(isZh ? '配置项' : 'Config ')}  ${paths.configFile}`,
  ];
  ui.stepEnd('ok', deployDetails);
  stepNo += 1;

  // Step: Launcher / shortcut setup
  ui.stepStart(
    stepNo,
    totalSteps,
    process.platform === 'win32'
      ? isZh
        ? '配置 Antigravity 快捷方式'
        : 'Patch Antigravity shortcuts'
      : isZh
        ? '配置启动入口'
        : 'Configure launch entry'
  );
  const launcherRes = ensureCdpLauncher(paths, {
    withMacLauncher,
    version: deployRes.version,
    goMemLimitGb: cfg.cdp.goMemLimitGb,
  });
  let launcherStatus: 'ok' | 'warn' | 'info' = 'ok';
  const launcherDetails: string[] = [];
  if (launcherRes.mode === 'mac-launcher-app' && launcherRes.createdOrPatched.length > 0) {
    launcherDetails.push(
      `${s.gray(isZh ? '独立启动器' : 'Launcher')}  ${launcherRes.createdOrPatched[0]}`
    );
  } else if (launcherRes.mode === 'cold-start-relay' && process.platform === 'darwin') {
    launcherDetails.push(
      s.gray(
        isZh
          ? `模式：macOS 单图标冷启动自动补参（${cfg.cdp.autoRelaunch ? '已开启' : '已关闭'}；可传 --with-launcher 生成独立 .app）`
          : `Mode: macOS single-icon cold-start CDP relay (${cfg.cdp.autoRelaunch ? 'enabled' : 'disabled'}; pass --with-launcher for standalone .app)`
      )
    );
  } else if (launcherRes.mode === 'win-lnk') {
    if (launcherRes.createdOrPatched.length > 0) {
      launcherDetails.push(
        s.gray(
          isZh
            ? `已为 ${launcherRes.createdOrPatched.length} 个 .lnk 快捷方式追加 --remote-debugging-port=0：`
            : `Patched ${launcherRes.createdOrPatched.length} .lnk shortcut(s) with --remote-debugging-port=0:`
        )
      );
      for (const lnk of launcherRes.createdOrPatched.slice(0, 5)) {
        launcherDetails.push(s.gray(`• ${lnk}`));
      }
      if (launcherRes.createdOrPatched.length > 5) {
        launcherDetails.push(
          s.gray(
            isZh
              ? `• 另有 ${launcherRes.createdOrPatched.length - 5} 个快捷方式已更新`
              : `• and ${launcherRes.createdOrPatched.length - 5} more`
          )
        );
      }
    } else {
      launcherStatus = 'info';
      launcherDetails.push(
        s.gray(
          isZh
            ? '未发现需修改的 Antigravity.exe 快捷方式（可能已补参或安装在自定义位置）。'
            : 'No Antigravity.exe .lnk shortcuts needed patching (already patched or custom install).'
        )
      );
    }
  } else if (launcherRes.createdOrPatched.length > 0) {
    launcherDetails.push(
      s.gray(
        isZh
          ? `已更新启动入口：${launcherRes.createdOrPatched.join(', ')}`
          : `Updated launcher(s): ${launcherRes.createdOrPatched.join(', ')}`
      )
    );
  } else {
    launcherStatus = 'info';
    launcherDetails.push(
      s.gray(isZh ? '未找到需要修改的系统快捷方式。' : 'No system launcher entry required changes.')
    );
  }
  ui.stepEnd(launcherStatus, launcherDetails);
  stepNo += 1;

  // Step: Background service registration
  ui.stepStart(
    stepNo,
    totalSteps,
    isZh ? '注册并启动后台服务' : 'Register & start background service'
  );
  const serviceRes = noService
    ? null
    : installBackgroundService(paths, {
        daemonPath: path.join(paths.runtimeDir, 'daemon.mjs'),
        cwd: paths.runtimeDir,
      });

  let oneShot = null;
  if (!serviceRes || serviceRes.method === 'unsupported') {
    oneShot = await runDaemonOneShot({ distDir: paths.runtimeDir }).catch(() => null);
  } else {
    // Allow brief window for OS service manager to record daemon.pid.
    sleepSync(120);
  }

  const daemonState = isDaemonRunning(paths.pidFile);
  let svcStepStatus: 'ok' | 'warn' | 'info' = 'ok';
  const svcDetails: string[] = [];
  if (noService) {
    svcStepStatus = 'info';
    svcDetails.push(
      s.gray(
        isZh
          ? '已按 --no-service 跳过系统开机自启注册。'
          : 'Skipped OS background service registration (--no-service).'
      )
    );
  } else if (serviceRes) {
    const pidText = daemonState.running ? ` · PID ${daemonState.pid}` : '';
    if (process.platform === 'win32' && serviceRes.method === 'detached') {
      svcStepStatus = 'warn';
      svcDetails.push(
        s.amber(
          isZh
            ? `计划任务与注册表自启写入均受限，已降级为当前会话后台拉起${pidText}`
            : `schtasks and HKCU Run were blocked; started detached for current session${pidText}`
        )
      );
    } else {
      svcDetails.push(
        s.gray(`${serviceRes.method}${pidText}${serviceRes.serviceFile ? ` · ${serviceRes.serviceFile}` : ''}`)
      );
    }
    svcDetails.push(s.gray(`${isZh ? '日志：' : 'Log: '}${paths.logFile}`));
    if (serviceRes.nodeWarning && fromBootstrap) {
      const warnText = formatNodeManagerWarning(resolveStableNodeExecPath(), isZh) || serviceRes.nodeWarning;
      svcDetails.push(s.amber(warnText));
    }
  }
  ui.stepEnd(svcStepStatus, svcDetails);

  // Post-install live connectivity probe & contextual next-step guidance
  const hostProcs = probeAntigravityHostProcesses();
  const unflaggedHost = hostProcs.some((p) => !p.hasCdpFlag);
  let livePort: number | null = null;
  let liveTargets = 0;

  if (oneShot?.reachable) {
    livePort = discoverCdpPort(paths, cfg);
    liveTargets = oneShot.affectedCount;
  } else {
    const port = discoverCdpPort(paths, cfg);
    if (port !== null) {
      const ver = await probeCdpVersion(port);
      if (ver.ok) {
        livePort = port;
        const targets = await listEligibleTargets(port).catch(() => []);
        liveTargets = targets.length;
      }
    }
  }

  const commonCommands = isZh
    ? [
        '',
        s.bold('常用命令：'),
        `  ${s.cyan('体检状态')}  ${s.gray(`${cliCmd} doctor`)}`,
        `  ${s.cyan('检查更新')}  ${s.gray(`${cliCmd} update`)}`,
        `  ${s.cyan('完整卸载')}  ${s.gray(`${cliCmd} uninstall`)}`,
      ]
    : [
        '',
        s.bold('Useful commands:'),
        `  ${s.cyan('Doctor   ')}  ${s.gray(`${cliCmd} doctor`)}`,
        `  ${s.cyan('Update   ')}  ${s.gray(`${cliCmd} update`)}`,
        `  ${s.cyan('Uninstall')}  ${s.gray(`${cliCmd} uninstall`)}`,
      ];

  if (process.platform === 'win32' && serviceRes?.method === 'detached') {
    ui.box(
      'warn',
      isZh ? '已完成部署 · 开机自启受限' : 'Deployed · Autostart Restricted',
      isZh
        ? [
            '当前会话后台守护进程已启动，但计划任务与注册表自启未写入成功，重启电脑后需重新启动。',
            '',
            s.bold('排查步骤：'),
            `  ${s.cyan('1.')} 检查安全软件隔离区，放行 ${s.gray(paths.winVbsFile)}`,
            `  ${s.cyan('2.')} 运行体检核验注册状态：${s.bold(`${cliCmd} doctor`)}`,
            `  ${s.cyan('3.')} 查看运行日志：        ${s.gray(paths.logFile)}`,
          ]
        : [
            'Daemon started for this session, but autostart registration (schtasks / HKCU Run) was denied.',
            '',
            s.bold('Troubleshooting:'),
            `  ${s.cyan('1.')} Allow ${s.gray(paths.winVbsFile)} in your security software`,
            `  ${s.cyan('2.')} Verify status: ${s.bold(`${cliCmd} doctor`)}`,
            `  ${s.cyan('3.')} Inspect logs:  ${s.gray(paths.logFile)}`,
          ]
    );
  } else if (livePort !== null) {
    ui.box(
      'ok',
      isZh ? '安装完成 · 已连接到 Antigravity' : 'Installed · Connected to Antigravity',
      [
        isZh
          ? `${s.green('●')} 已探测到 Antigravity 调试端口 ${s.bold(String(livePort))}（${liveTargets} 个可注入窗口），切回应用即可看到增强界面。`
          : `${s.green('●')} Connected to Antigravity CDP port ${s.bold(String(livePort))} (${liveTargets} eligible window(s)). Switch back to see changes.`,
        isZh
          ? `  ${s.gray('已就绪：中文界面 · 工具栏额度与上下文 · 任务进度 · 会话统计 · 设置页入口')}`
          : `  ${s.gray('Ready: Toolbar & quota · Task progress · Session stats · Settings panel')}`,
        ...commonCommands,
      ]
    );
  } else if (unflaggedHost) {
    ui.box(
      'warn',
      isZh ? '安装完成 · 需重启一次 Antigravity 生效' : 'Installed · Restart Antigravity Once',
      isZh
        ? [
            `${s.amber('●')} 检测到 Antigravity 正在运行，但本次启动未携带 ${s.bold('--remote-debugging-port')}。`,
            `  ${s.gray('为避免中断你当前的对话，安装器未强行关闭窗口。')}`,
            '',
            s.bold('任选一种方式立即生效：'),
            `  ${s.cyan('1.')} 手动退出并重开 Antigravity 一次 ${s.gray(process.platform === 'darwin' ? '（Cmd+Q 后重开）' : '（从已补参快捷方式打开）')}`,
            `  ${s.cyan('2.')} 在无活跃对话时运行：${s.bold(`${cliCmd} relaunch`)}`,
            '',
            s.gray(`状态自检：${cliCmd} doctor`),
          ]
        : [
            `${s.amber('●')} Antigravity is running without ${s.bold('--remote-debugging-port')}.`,
            `  ${s.gray('Skipped force-closing so any active conversation stays safe.')}`,
            '',
            s.bold('Activate with either option:'),
            `  ${s.cyan('1.')} Quit and reopen Antigravity once ${s.gray(process.platform === 'darwin' ? '(Cmd+Q then reopen)' : '(via patched shortcut)')}`,
            `  ${s.cyan('2.')} Or run when idle: ${s.bold(`${cliCmd} relaunch`)}`,
            '',
            s.gray(`Diagnostics: ${cliCmd} doctor`),
          ]
    );
  } else if (noService) {
    ui.box(
      'ok',
      isZh ? '产物部署完成（未注册后台自启）' : 'Bundles Deployed (No Service Registered)',
      [
        isZh
          ? `${s.cyan('●')} 已按 --no-service 仅部署运行时文件；如需开机自启并持续注入，请重新运行不带 --no-service 的 install。`
          : `${s.cyan('●')} Runtime bundles deployed without an OS background service (--no-service). Re-run install without --no-service for persistent injection.`,
        ...commonCommands,
      ]
    );
  } else {
    ui.box(
      'ok',
      isZh ? '安装完成 · 打开 Antigravity 即可生效' : 'Installed · Launch Antigravity to Activate',
      [
        isZh
          ? `${s.green('●')} 后台守护进程已就绪，现在打开 Antigravity 即可自动注入增强界面。`
          : `${s.green('●')} Background daemon is ready. Open Antigravity and the enhanced UI will attach automatically.`,
        ...commonCommands,
      ]
    );
  }
}

function formatCliReleaseNotesLines(
  releases: readonly ChangelogRelease[] | undefined,
  isZh: boolean,
  style: CliReporter['style'],
  maxItems = 8
): string[] {
  if (!releases || releases.length === 0) return [];
  const total = countChangelogItems(releases);
  if (total === 0) return [];
  const locale = isZh ? 'zh' : 'en';
  const items = flattenChangelogItems(releases, maxItems);
  const multiVersion = releases.length > 1;
  const lines: string[] = [style.bold(isZh ? '更新内容：' : "What's new:")];
  for (const item of items) {
    const cat = getChangelogCategoryLabel(item.category, locale);
    const verPrefix = multiVersion ? `${style.gray(`v${item.version}`)} ` : '';
    lines.push(`  ${style.cyan(`[${cat}]`)} ${verPrefix}${item.text}`);
  }
  const remaining = total - items.length;
  if (remaining > 0) {
    lines.push(
      `  ${style.gray(
        isZh ? `… 其余 ${remaining} 项详见 Release 页面` : `… +${remaining} more on the Release page`
      )}`
    );
  }
  return lines;
}

async function runUpdate(sourceDistDir: string, argv: string[], ui: CliReporter): Promise<void> {
  const isZh = ui.locale === 'zh';
  const s = ui.style;
  const checkOnly = hasFlag(argv, '--check');
  const force = hasFlag(argv, '--force');
  const tag = getFlagValue(argv, '--tag');
  const paths = resolvePaths(loadConfig(resolvePaths().configFile));
  const cliCmd = formatCliCommandPrefix(process.platform);

  ui.banner({ version: resolveDisplayVersion(sourceDistDir, paths.runtimeDir) });
  assertSupportedNode(ui);

  if (checkOnly) {
    ui.stepStart(1, 1, isZh ? '检查 GitHub Release 最新版本' : 'Check latest GitHub Release');
    const check = await checkForUpdate({ paths, tag });
    if (!check.ok) {
      ui.stepEnd('error', [s.red(check.error || 'Update check failed')]);
      ui.errorGuide(new Error(check.error || 'Update check failed'), {
        logFile: paths.logFile,
        cliCmd,
      });
      process.exit(1);
    }
    const hasUpdate = check.updateAvailable || check.hashChanged;
    ui.stepEnd(
      'ok',
      [
        `${s.gray(isZh ? '当前版本' : 'Current')}  ${check.currentVersion ? `v${check.currentVersion}` : isZh ? '未安装' : 'not installed'}`,
        `${s.gray(isZh ? '最新版本' : 'Latest ')}  v${check.latestVersion}`,
        `${s.gray(isZh ? '发布地址' : 'Release')}  ${check.releaseUrl}`,
      ]
    );
    const notesLines = hasUpdate ? formatCliReleaseNotesLines(check.releaseNotes, isZh, s) : [];
    ui.box(
      hasUpdate ? 'info' : 'ok',
      hasUpdate
        ? isZh
          ? `发现新版本 v${check.latestVersion}`
          : `Update Available: v${check.latestVersion}`
        : isZh
          ? `已是最新版本 (v${check.latestVersion})`
          : `Up to Date (v${check.latestVersion})`,
      hasUpdate
        ? [
            ...(notesLines.length > 0 ? [...notesLines, ''] : []),
            isZh
              ? `运行以下命令完成校验升级：${s.bold(`${cliCmd} update`)}`
              : `Run ${s.bold(`${cliCmd} update`)} to download and apply.`,
          ]
        : [isZh ? '无需更新。' : 'No update required.']
    );
    return;
  }

  ui.stepStart(1, 2, isZh ? '下载、校验并部署更新' : 'Download, verify & deploy update');
  const res = await applyReleaseUpdate({
    paths,
    tag,
    force,
    onBeforeRuntimeSwap: () => {
      if (process.platform === 'win32') {
        stopDaemonByPidFile(paths.pidFile, process.pid);
      }
    },
  });
  if (!res.ok) {
    ui.stepEnd('error', [s.red(res.error || res.message)]);
    ui.errorGuide(new Error(res.error || res.message), { logFile: paths.logFile, cliCmd });
    process.exit(1);
  }
  if (!res.applied) {
    ui.stepEnd('ok', [s.gray(res.message)]);
    ui.box('ok', isZh ? `已是最新版本 (v${res.version})` : `Already Up to Date (v${res.version})`, [
      isZh
        ? `如需强制重装当前版本，可加 ${s.bold('--force')}。`
        : `Pass ${s.bold('--force')} to reinstall the current version.`,
    ]);
    return;
  }
  ui.stepEnd('ok', [
    `${s.gray(isZh ? '版本变更' : 'Version')}  v${res.previousVersion ?? 'none'} -> ${s.green(`v${res.version}`)}`,
    ...(res.backupCreated
      ? [s.gray(`${isZh ? '旧版备份' : 'Backup '}  ${paths.backupDir}`)]
      : []),
  ]);

  ui.stepStart(2, 2, isZh ? '重启后台服务并重载页面' : 'Restart background service & reload');
  const restarted = restartBackgroundService(paths, {
    daemonPath: path.join(paths.runtimeDir, 'daemon.mjs'),
    cwd: paths.runtimeDir,
  });
  let oneShot = null;
  if (!restarted || restarted.method === 'unsupported') {
    oneShot = await runDaemonOneShot({ distDir: paths.runtimeDir }).catch(() => null);
  }
  ui.stepEnd(
    'ok',
    restarted && restarted.method !== 'unsupported'
      ? [s.gray(`${restarted.method}${restarted.serviceFile ? ` · ${restarted.serviceFile}` : ''}`)]
      : oneShot?.reachable
        ? [s.gray(`Live CDP reloaded (${oneShot.affectedCount}/${oneShot.targetCount})`)]
        : [s.gray(isZh ? '产物已就绪，下次启动守护进程时生效。' : 'Bundles updated.')]
  );

  const appliedNotesLines = formatCliReleaseNotesLines(res.releaseNotes, isZh, s);
  ui.box('ok', isZh ? `已更新至 v${res.version}` : `Updated to v${res.version}`, [
    ...(appliedNotesLines.length > 0 ? [...appliedNotesLines, ''] : []),
    isZh
      ? `如遇异常，可随时运行 ${s.bold(`${cliCmd} rollback`)} 退回上一版本。`
      : `If anything looks off, run ${s.bold(`${cliCmd} rollback`)} to restore the previous version.`,
  ]);
}

async function runRollback(sourceDistDir: string, ui: CliReporter): Promise<void> {
  const isZh = ui.locale === 'zh';
  const s = ui.style;
  const paths = resolvePaths(loadConfig(resolvePaths().configFile));
  const cliCmd = formatCliCommandPrefix(process.platform);

  ui.banner({ version: resolveDisplayVersion(sourceDistDir, paths.runtimeDir) });
  ui.stepStart(1, 2, isZh ? '校验并恢复上一版本备份' : 'Verify & restore previous backup');
  if (process.platform === 'win32') {
    stopDaemonByPidFile(paths.pidFile, process.pid);
  }
  const res = rollbackBundles(paths.runtimeDir, paths.backupDir);
  ui.stepEnd('ok', [
    `${s.gray(isZh ? '已恢复' : 'Restored')}  ${s.green(`v${res.restoredVersion}`)}${res.replacedVersion ? s.gray(` (v${res.replacedVersion} -> backup/)`) : ''}`,
  ]);

  ui.stepStart(2, 2, isZh ? '重启后台服务并重载页面' : 'Restart background service & reload');
  const restarted = restartBackgroundService(paths, {
    daemonPath: path.join(paths.runtimeDir, 'daemon.mjs'),
    cwd: paths.runtimeDir,
  });
  let oneShot = null;
  if (!restarted || restarted.method === 'unsupported') {
    oneShot = await runDaemonOneShot({ distDir: paths.runtimeDir }).catch(() => null);
  }
  ui.stepEnd(
    'ok',
    restarted && restarted.method !== 'unsupported'
      ? [s.gray(`${restarted.method}`)]
      : oneShot?.reachable
        ? [s.gray(`Live CDP reloaded (${oneShot.affectedCount}/${oneShot.targetCount})`)]
        : [s.gray(isZh ? '已恢复本地产物。' : 'Local runtime restored.')]
  );

  ui.box('ok', isZh ? `已回滚至 v${res.restoredVersion}` : `Rolled Back to v${res.restoredVersion}`, [
    isZh
      ? `运行 ${s.bold(`${cliCmd} doctor`)} 可确认当前状态。`
      : `Run ${s.bold(`${cliCmd} doctor`)} to verify current state.`,
  ]);
}

async function runUninstall(sourceDistDir: string, argv: string[], ui: CliReporter): Promise<void> {
  const isZh = ui.locale === 'zh';
  const s = ui.style;
  const purge = hasFlag(argv, '--purge');
  const paths = resolvePaths(loadConfig(resolvePaths().configFile));

  ui.banner({ version: resolveDisplayVersion(sourceDistDir, paths.runtimeDir) });

  ui.stepStart(1, 4, isZh ? '恢复 Antigravity 页面注入' : 'Restore live Antigravity pages');
  const cleanupRes = await runDaemonOneShot({ cleanupOnly: true }).catch(() => null);
  ui.stepEnd(
    cleanupRes?.reachable ? 'ok' : 'info',
    cleanupRes?.reachable
      ? [
          s.gray(
            isZh
              ? `已清理 ${cleanupRes.affectedCount}/${cleanupRes.targetCount} 个窗口注入`
              : `Restored ${cleanupRes.affectedCount}/${cleanupRes.targetCount} page(s)`
          ),
        ]
      : [s.gray(isZh ? '未连接活动页面，跳过页面清理。' : 'No reachable live page; skipped.')]
  );

  ui.stepStart(2, 4, isZh ? '停止并移除后台自启服务' : 'Stop & remove background service');
  uninstallBackgroundService(paths);
  ui.stepEnd('ok', [s.gray(isZh ? '已停止守护进程并清理系统自启项。' : 'Daemon stopped and autostart removed.')]);

  ui.stepStart(3, 4, isZh ? '还原启动入口与快捷方式' : 'Restore launchers & shortcuts');
  const removedLaunchers = removeCdpLauncher(paths);
  ui.stepEnd(
    'ok',
    removedLaunchers.length > 0
      ? removedLaunchers.map((item) => s.gray(`• ${item}`))
      : [s.gray(isZh ? '无需还原额外启动入口。' : 'No launcher entries needed cleanup.')]
  );

  ui.stepStart(4, 4, isZh ? '清理运行时与缓存目录' : 'Remove runtime & state files');
  for (const dir of [paths.runtimeDir, paths.backupDir, paths.stateDir]) {
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  }
  if (purge && fs.existsSync(paths.configDir)) {
    fs.rmSync(paths.configDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
  ui.stepEnd('ok', [
    s.gray(
      purge
        ? `${isZh ? '已彻底清除目录' : 'Purged'} ${paths.configDir}`
        : `${isZh ? '已移除 runtime / backup / state' : 'Removed runtime / backup / state'}`
    ),
  ]);

  ui.box('ok', isZh ? '卸载完成' : 'Uninstall Complete', [
    purge
      ? isZh
        ? `已清除所有程序文件与配置目录（${paths.configDir}）。`
        : `All runtime files and config directory (${paths.configDir}) have been removed.`
      : fs.existsSync(paths.configFile)
        ? isZh
          ? `个人配置已保留在 ${paths.configFile}（如需一并删除，可传 --purge）。`
          : `Config preserved at ${paths.configFile} (pass --purge to remove).`
        : isZh
          ? '所有程序文件与后台服务已清理完毕。'
          : 'All runtime files and background services have been removed.',
  ]);
}

function runRelaunch(sourceDistDir: string, argv: string[], ui: CliReporter): void {
  const isZh = ui.locale === 'zh';
  const s = ui.style;
  const force = hasFlag(argv, '--force');
  const rawPort = getFlagValue(argv, '--port');
  const port = rawPort !== null ? Number(rawPort) : 0;
  const cfg = loadConfig(resolvePaths().configFile);
  const paths = resolvePaths(cfg);
  const cliCmd = formatCliCommandPrefix(process.platform);

  ui.banner({ version: resolveDisplayVersion(sourceDistDir, paths.runtimeDir) });

  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    ui.errorGuide(new Error(`Invalid --port value: ${rawPort}`), { logFile: paths.logFile, cliCmd });
    process.exit(1);
  }

  ui.stepStart(1, 1, isZh ? '安全重启 Antigravity 并启用调试端口' : 'Safely relaunch Antigravity with debug port');
  const res = relaunchAntigravitySafely({
    paths,
    force,
    port,
    goMemLimitGb: cfg.cdp.goMemLimitGb,
  });
  if (!res.ok) {
    ui.stepEnd(res.blockedByActiveSession ? 'warn' : 'error', [s.amber(res.error || 'Relaunch failed')]);
    ui.errorGuide(new Error(res.error || 'Failed to relaunch Antigravity'), {
      logFile: paths.logFile,
      cliCmd,
    });
    process.exit(res.blockedByActiveSession ? 2 : 1);
  }

  ui.stepEnd('ok', [
    `${s.gray(isZh ? '启动目标' : 'Target')}  ${res.launchedTarget} --remote-debugging-port=${port}`,
    ...(res.stoppedPids.length > 0
      ? [s.gray(`${isZh ? '已停止旧进程' : 'Stopped PIDs'}  ${res.stoppedPids.join(', ')}`)]
      : []),
  ]);
  ui.box('ok', isZh ? '已重新启动 Antigravity' : 'Antigravity Relaunched', [
    isZh
      ? `后台守护进程将在几秒内自动连接并注入；可运行 ${s.bold(`${cliCmd} doctor`)} 确认连通状态。`
      : `The daemon will attach automatically within seconds; run ${s.bold(`${cliCmd} doctor`)} to confirm.`,
  ]);
}

function parseCommandAndArgs(argv: string[]): { cmd: string; cmdArgs: string[] } {
  let cmdIndex = -1;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '-h' || a === '--help') {
      return { cmd: 'help', cmdArgs: argv };
    }
    if (a === '--lang' || a === '--tag' || a === '--port') {
      i += 1;
      continue;
    }
    if (a.startsWith('-')) continue;
    cmdIndex = i;
    break;
  }
  if (cmdIndex === -1) {
    return { cmd: 'doctor', cmdArgs: argv };
  }
  const cmd = argv[cmdIndex].trim().toLowerCase();
  const cmdArgs = [...argv.slice(0, cmdIndex), ...argv.slice(cmdIndex + 1)];
  return { cmd, cmdArgs };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const { cmd, cmdArgs } = parseCommandAndArgs(argv);
  const distDir = path.dirname(fileURLToPath(import.meta.url));
  const projectRoot = path.resolve(distDir, '..');
  const locale = resolveCliLocale(argv);
  const ui = createCliReporter({ locale });

  try {
    switch (cmd) {
      case 'start': {
        assertSupportedNode(ui);
        startDaemon({
          once: hasFlag(cmdArgs, '--once'),
          cleanupOnly: hasFlag(cmdArgs, '--cleanup-only'),
          distDir,
        });
        return;
      }
      case 'dev': {
        const devScript = path.join(projectRoot, 'scripts', 'dev.mjs');
        if (!fs.existsSync(devScript)) {
          ui.errorGuide(new Error('"dev" is only available inside the source repository.'));
          process.exit(1);
        }
        const child = spawn(process.execPath, [devScript], { stdio: 'inherit' });
        child.on('exit', (code) => process.exit(code ?? 0));
        return;
      }
      case 'doctor': {
        await runDoctor(distDir, ui);
        return;
      }
      case 'config': {
        const paths = resolvePaths();
        const cfg = ensureConfigFile(paths.configFile);
        saveConfig(paths.configFile, normalizeConfig(cfg));
        console.log(`Config path: ${paths.configFile}`);
        console.log(JSON.stringify(cfg, null, 2));
        return;
      }
      case 'install': {
        await runInstall(distDir, cmdArgs, ui);
        return;
      }
      case 'update': {
        await runUpdate(distDir, cmdArgs, ui);
        return;
      }
      case 'rollback': {
        await runRollback(distDir, ui);
        return;
      }
      case 'uninstall': {
        await runUninstall(distDir, cmdArgs, ui);
        return;
      }
      case 'relaunch': {
        runRelaunch(distDir, cmdArgs, ui);
        return;
      }
      case '-h':
      case '--help':
      case 'help': {
        const paths = resolvePaths();
        printUsage(ui, resolveDisplayVersion(distDir, paths.runtimeDir));
        return;
      }
      default: {
        const paths = resolvePaths();
        ui.errorGuide(new Error(`Unknown command: ${cmd}`));
        printUsage(ui, resolveDisplayVersion(distDir, paths.runtimeDir));
        process.exit(1);
      }
    }
  } catch (err) {
    const paths = resolvePaths();
    ui.errorGuide(err, {
      logFile: paths.logFile,
      cliCmd: formatCliCommandPrefix(process.platform),
    });
    process.exit(1);
  }
}

void main();
