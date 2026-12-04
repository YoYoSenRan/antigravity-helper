#!/usr/bin/env node
/**
 * Zero-dependency GitHub Release bootstrap installer for antigravity-helper.
 * Keeps source strictly ASCII so Windows PowerShell 5.1 stdin piping never corrupts UTF-8 output.
 * Keeps APP_ID / GITHUB_OWNER / GITHUB_REPO aligned with src/shared/core/meta.ts.
 *
 * Usage:
 *   curl -fsSL https://raw.githubusercontent.com/YoYoSenRan/antigravity-helper/main/install.mjs | node
 *   curl -fsSL https://raw.githubusercontent.com/YoYoSenRan/antigravity-helper/main/install.mjs | node - --with-launcher
 *   irm https://raw.githubusercontent.com/YoYoSenRan/antigravity-helper/main/install.mjs | node
 */
void (async () => {
  const [crypto, fs, os, path, cp] = await Promise.all([
    import('node:crypto'),
    import('node:fs'),
    import('node:os'),
    import('node:path'),
    import('node:child_process'),
  ]);

  const APP_ID = 'antigravity-helper';
  const DISPLAY_NAME = 'Antigravity Helper';
  const GITHUB_OWNER = 'YoYoSenRan';
  const GITHUB_REPO = 'antigravity-helper';
  const MIN_NODE_VERSION = '22.13.0';
  const BUNDLE_FILES = ['cli.mjs', 'daemon.mjs', 'runtime.bundle.js', 'styles.bundle.css'];
  const REPO_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}`;
  const RELEASE_BASE = `${REPO_URL}/releases`;
  const RAW_INSTALLER_URL = `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/main/install.mjs`;

  const SYM = {
    logoTop: '\u256d\u25b2\u256e',
    logoBot: '\u2570\u2500\u256f',
    line: '\u2500',
    boxTL: '\u256d\u2500',
    boxV: '\u2502',
    boxBL: '\u2570',
    ok: '\u2714',
    err: '\u2716',
    warn: '\u26a0',
    dot: '\u00b7',
    barFull: '\u2588',
    barEmpty: '\u2591',
    spin: '\u280b\u2819\u2839\u2838\u283c\u2834\u2826\u2827\u2807\u280f',
  };

  const ZH = {
    subtitle: '\u684c\u9762\u589e\u5f3a\u52a9\u624b',
    stepEnv: '\u68c0\u67e5\u8fd0\u884c\u73af\u5883',
    stepDownload: '\u62c9\u53d6\u5e76\u6821\u9a8c Release \u4ea7\u7269',
    fetchingManifest: '\u6b63\u5728\u83b7\u53d6\u7248\u672c\u6e05\u5355',
    verifiedSummary: 'SHA-256 \u5168\u90e8\u6821\u9a8c\u901a\u8fc7',
    nodeTooOldTitle: '\u5b89\u88c5\u4e2d\u6b62 \u00b7 Node.js \u7248\u672c\u8fc7\u4f4e',
    nodeCurrent: '\u5f53\u524d\u7248\u672c',
    nodeRequired: '\u6700\u4f4e\u8981\u6c42',
    nodeHintSqlite: '\uff08\u5185\u7f6e node:sqlite \u6240\u9700\uff09',
    fixHeader: '\u4fee\u590d\u5efa\u8bae\uff1a',
    fixBrew: '\u4f7f\u7528 Homebrew \u5347\u7ea7\uff1a',
    fixWinget: '\u4f7f\u7528 winget \u5347\u7ea7\uff1a  ',
    fixLinuxNode: '\u4f7f\u7528\u5305\u7ba1\u7406\u5668\u6216 nvm \u5347\u7ea7\u5230 Node.js 22 LTS \u4ee5\u4e0a\u7248\u672c',
    fixNvm: '\u6216\u4f7f\u7528 nvm \u5207\u6362\uff1a   ',
    fixWebsite: '\u6216\u524d\u5f80\u5b98\u7f51\u4e0b\u8f7d\uff1a    ',
    fixRerun: '\u5347\u7ea7\u5b8c\u6210\u540e\u91cd\u65b0\u6267\u884c\u5f53\u524d\u5b89\u88c5\u547d\u4ee4\u5373\u53ef\u3002',
    netTitle: '\u4e0b\u8f7d\u5931\u8d25 \u00b7 \u65e0\u6cd5\u8fde\u63a5 GitHub Release',
    untouched: '\u672c\u5730\u5df2\u6709\u914d\u7f6e\u4e0e\u65e7\u7248\u672c\u672a\u88ab\u6539\u52a8\u3002',
    netProxyMac: '\u914d\u7f6e\u4ee3\u7406\u540e\u91cd\u8bd5\uff1a',
    netProxyWin: '\u914d\u7f6e\u4ee3\u7406\u540e\u91cd\u8bd5\uff1a',
    netSource: '\u6216\u4ece\u6e90\u7801\u672c\u5730\u5b89\u88c5\uff1a',
    integrityTitle: '\u4ea7\u7269\u6821\u9a8c\u5931\u8d25 \u00b7 \u5df2\u4e2d\u6b62\u5b89\u88c5',
    integrityHint: '\u4e3a\u907f\u514d\u5199\u5165\u6b8b\u7f3a\u6216\u5f02\u5e38\u4ea7\u7269\uff0c\u672a\u6267\u884c\u90e8\u7f72\u3002',
    integrityRetry: '\u53ef\u80fd\u662f\u7f51\u7edc\u4f20\u8f93\u4e2d\u65ad\uff0c\u8bf7\u91cd\u65b0\u8fd0\u884c\u5b89\u88c5\u547d\u4ee4\u3002',
    integrityPin: '\u6216\u6307\u5b9a\u7a33\u5b9a\u7248\u672c\u91cd\u8bd5\uff1a',
    failTitle: '\u5728\u7ebf\u5b89\u88c5\u5931\u8d25',
    usageTitle: '\u5728\u7ebf\u5b89\u88c5\u5f15\u5bfc\u811a\u672c',
    usageCmd: '\u7528\u6cd5\uff1a',
    usageOpts: '\u9009\u9879\uff1a',
    optTag: '\u5b89\u88c5\u6307\u5b9a GitHub Release \u6807\u7b7e\uff08\u9ed8\u8ba4 latest\uff09',
    optLauncher: '\uff08macOS\uff09\u5728 ~/Applications \u751f\u6210\u72ec\u7acb .app \u542f\u52a8\u5668',
    optNoAuto: '\u5728 config.json \u4e2d\u5173\u95ed\u51b7\u542f\u52a8\u81ea\u52a8\u8865\u53c2',
    optNoSvc: '\u4ec5\u90e8\u7f72\u4ea7\u7269\uff0c\u4e0d\u6ce8\u518c\u7cfb\u7edf\u540e\u53f0\u81ea\u542f\u670d\u52a1',
    optLang: '\u6307\u5b9a\u7ec8\u7aef\u8f93\u51fa\u8bed\u8a00\uff08\u9ed8\u8ba4\u81ea\u52a8\u68c0\u6d4b\uff09',
  };

  const EN = {
    subtitle: 'Desktop Helper',
    stepEnv: 'Check runtime environment',
    stepDownload: 'Download & verify release bundles',
    fetchingManifest: 'Fetching release manifest',
    verifiedSummary: 'All SHA-256 checksums verified',
    nodeTooOldTitle: 'Install Aborted \u00b7 Unsupported Node.js Version',
    nodeCurrent: 'Current',
    nodeRequired: 'Required',
    nodeHintSqlite: '(for built-in node:sqlite)',
    fixHeader: 'How to fix:',
    fixBrew: 'Upgrade via Homebrew:  ',
    fixWinget: 'Upgrade via winget:    ',
    fixLinuxNode: 'Upgrade to Node.js 22 LTS+ via your package manager or nvm',
    fixNvm: 'Or switch via nvm:     ',
    fixWebsite: 'Or download installer: ',
    fixRerun: 'Re-run this install command once upgraded.',
    netTitle: 'Download Failed \u00b7 GitHub Release Unreachable',
    untouched: 'Existing local installation and config were left untouched.',
    netProxyMac: 'Retry with proxy:  ',
    netProxyWin: 'Retry with proxy:  ',
    netSource: 'Or build locally:  ',
    integrityTitle: 'Integrity Check Failed \u00b7 Install Aborted',
    integrityHint: 'Deployment was skipped to avoid writing corrupted files.',
    integrityRetry: 'The download may have been interrupted. Please retry the install command.',
    integrityPin: 'Or pin a stable release: ',
    failTitle: 'Online Install Failed',
    usageTitle: 'Online Installer',
    usageCmd: 'Usage:',
    usageOpts: 'Options:',
    optTag: 'Install a specific GitHub Release tag (default: latest)',
    optLauncher: '(macOS) Create an independent .app launcher in ~/Applications',
    optNoAuto: 'Disable cold-start CDP auto-relaunch in config.json',
    optNoSvc: 'Deploy bundles without registering OS background service',
    optLang: 'Set terminal language: zh | en (auto-detected by default)',
  };

  const rawArgs = process.argv.slice(2).filter((a) => a !== '--');

  const resolveLocale = () => {
    for (let i = 0; i < rawArgs.length; i += 1) {
      if (rawArgs[i] === '--lang' && i + 1 < rawArgs.length) {
        const v = rawArgs[i + 1].trim().toLowerCase();
        if (v.startsWith('zh')) return 'zh';
        if (v.startsWith('en')) return 'en';
      } else if (rawArgs[i].startsWith('--lang=')) {
        const v = rawArgs[i].slice('--lang='.length).trim().toLowerCase();
        if (v.startsWith('zh')) return 'zh';
        if (v.startsWith('en')) return 'en';
      }
    }
    const explicit = String(process.env.AGT_LANG || '').trim().toLowerCase();
    if (explicit.startsWith('zh')) return 'zh';
    if (explicit.startsWith('en')) return 'en';
    const envLoc = String(
      process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || ''
    ).toLowerCase();
    if (envLoc.startsWith('zh')) return 'zh';
    if (envLoc && !envLoc.startsWith('c') && !envLoc.startsWith('posix')) return 'en';
    try {
      if (Intl.DateTimeFormat().resolvedOptions().locale.toLowerCase().startsWith('zh')) return 'zh';
    } catch {}
    return 'en';
  };

  const locale = resolveLocale();
  const T = locale === 'zh' ? ZH : EN;
  const isTTY = Boolean(process.stdout.isTTY);
  const useColor =
    !(process.env.NO_COLOR !== undefined && process.env.NO_COLOR !== '') &&
    String(process.env.TERM || '').toLowerCase() !== 'dumb' &&
    Boolean(isTTY || (process.env.FORCE_COLOR && process.env.FORCE_COLOR !== '0'));
  const animate = isTTY && !process.env.CI;

  const paint = (code) => (s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
  const sBold = paint('1');
  const sGray = paint('90');
  const sCyan = paint('36');
  const sBlue = paint('34');
  const sViolet = paint('35');
  const sGreen = paint('32');
  const sRed = paint('31');

  const stripAnsi = (str) => String(str || '').replace(/\x1b\[[0-9;]*m/g, '');
  const displayWidth = (str) => {
    let w = 0;
    for (const ch of stripAnsi(str)) {
      const cp = ch.codePointAt(0);
      if (cp === undefined) continue;
      w +=
        cp >= 0x1100 &&
        (cp <= 0x115f ||
          (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
          (cp >= 0xac00 && cp <= 0xd7a3) ||
          (cp >= 0xf900 && cp <= 0xfaff) ||
          (cp >= 0xfe10 && cp <= 0xfe6f) ||
          (cp >= 0xff00 && cp <= 0xff60) ||
          (cp >= 0xffe0 && cp <= 0xffe6))
          ? 2
          : 1;
    }
    return w;
  };

  const platformName =
    process.platform === 'darwin'
      ? 'macOS'
      : process.platform === 'win32'
        ? 'Windows'
        : process.platform === 'linux'
          ? 'Linux'
          : process.platform;
  const onlineCmd =
    process.platform === 'win32'
      ? `irm ${RAW_INSTALLER_URL} | node`
      : `curl -fsSL ${RAW_INSTALLER_URL} | node`;

  const fmtBytes = (b) =>
    b < 1024
      ? `${b} B`
      : b < 1024 * 1024
        ? `${(b / 1024).toFixed(1)} KB`
        : `${(b / (1024 * 1024)).toFixed(2)} MB`;

  const fmtMs = (ms) => (ms < 1000 ? `${Math.max(1, Math.round(ms))}ms` : `${(ms / 1000).toFixed(1)}s`);

  const progressBar = (ratio, width = 20) => {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
    const filled = Math.round(clamped * width);
    return `${SYM.barFull.repeat(filled)}${SYM.barEmpty.repeat(Math.max(0, width - filled))}`;
  };

  const printBanner = (version) => {
    const ver = version ? `  ${sBlue(`v${String(version).replace(/^v/i, '')}`)}` : '';
    const sub = `${T.subtitle} ${SYM.dot} ${platformName} (${process.arch}) ${SYM.dot} Node ${process.version}`;
    process.stdout.write(
      [
        '',
        `  ${sCyan(SYM.logoTop)}  ${sBold(DISPLAY_NAME)}${ver}`,
        `  ${sViolet(SYM.logoBot)}  ${sGray(sub)}`,
        `  ${sGray(SYM.line.repeat(64))}`,
        '',
      ].join('\n') + '\n'
    );
  };

  const printBox = (tone, title, lines) => {
    const color = tone === 'error' ? sRed : sGreen;
    const rightLen = Math.max(2, 64 - displayWidth(title) - 4);
    const top = `  ${color(SYM.boxTL)} ${sBold(color(title))} ${color(SYM.line.repeat(rightLen))}`;
    const body = lines.map((l) => (l ? `  ${color(SYM.boxV)}  ${l}` : `  ${color(SYM.boxV)}`));
    const bot = `  ${color(SYM.boxBL + SYM.line.repeat(64))}`;
    process.stdout.write(`\n${[top, ...body, bot].join('\n')}\n\n`);
  };

  const printStep = (idx, total, title, ok, details, ms) => {
    const icon = ok ? sGreen(SYM.ok) : sRed(SYM.err);
    const tag = sGray(`[${idx}/${total}]`);
    const elapsed = ms !== undefined ? `  ${sGray(fmtMs(ms))}` : '';
    process.stdout.write(`  ${icon} ${tag} ${sBold(title)}${elapsed}\n`);
    for (const d of details || []) {
      process.stdout.write(`        ${d}\n`);
    }
  };

  const parseTuple = (raw) => {
    const m = String(raw || '')
      .trim()
      .replace(/^v/i, '')
      .match(/^(\d+)\.(\d+)\.(\d+)/);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  };

  const isVersionAtLeast = (current, minimum) => {
    const a = parseTuple(current);
    const b = parseTuple(minimum);
    if (!a || !b) return false;
    for (let i = 0; i < 3; i += 1) {
      if (a[i] !== b[i]) return a[i] > b[i];
    }
    return true;
  };

  const assetUrl = (fileName, tag) =>
    tag
      ? `${RELEASE_BASE}/download/${encodeURIComponent(tag)}/${fileName}`
      : `${RELEASE_BASE}/latest/download/${fileName}`;

  if (rawArgs.includes('-h') || rawArgs.includes('--help')) {
    printBanner(null);
    console.log(`  ${sBold(`${APP_ID} ${T.usageTitle}`)}

  ${T.usageCmd}
    ${onlineCmd}
    ${process.platform === 'win32' ? `${onlineCmd} -- [options]` : `curl -fsSL ${RAW_INSTALLER_URL} | node - [options]`}

  ${T.usageOpts}
    --tag <vX.Y.Z>       ${T.optTag}
    --with-launcher      ${T.optLauncher}
    --no-auto-relaunch   ${T.optNoAuto}
    --no-service         ${T.optNoSvc}
    --lang <zh|en>       ${T.optLang}
`);
    return;
  }

  let tag = null;
  const passThroughArgs = [];
  for (let i = 0; i < rawArgs.length; i += 1) {
    const arg = rawArgs[i];
    if (arg === '--tag' && i + 1 < rawArgs.length) {
      tag = rawArgs[++i];
    } else if (arg.startsWith('--tag=')) {
      tag = arg.slice('--tag='.length);
    } else if (arg === '--lang' && i + 1 < rawArgs.length) {
      i += 1;
    } else if (arg.startsWith('--lang=')) {
      // Handled via normalized --lang passed to cli.mjs
    } else {
      passThroughArgs.push(arg);
    }
  }

  printBanner(tag ? tag.replace(/^v/i, '') : null);

  const showNodeTooOld = (required) => {
    printStep(1, 5, T.stepEnv, false, [
      `${T.nodeCurrent} ${sRed(process.version)} -> ${T.nodeRequired} ${sGreen(`>= v${required}`)} ${sGray(T.nodeHintSqlite)}`,
    ]);
    const fixLines = [
      `${T.nodeCurrent}: ${sRed(process.version)}  ->  ${T.nodeRequired}: ${sGreen(`>= v${required}`)}`,
      '',
      sBold(T.fixHeader),
      process.platform === 'darwin'
        ? `  1. ${T.fixBrew}${sBold('brew install node@22')}`
        : process.platform === 'win32'
          ? `  1. ${T.fixWinget}${sBold('winget install OpenJS.NodeJS.LTS')}`
          : `  1. ${T.fixLinuxNode}`,
      process.platform === 'win32'
        ? `  2. ${T.fixWebsite}${sCyan('https://nodejs.org/')}`
        : `  2. ${T.fixNvm}${sBold('nvm install 22 && nvm use 22')}`,
      `  3. ${T.fixRerun}`,
    ];
    printBox('error', T.nodeTooOldTitle, fixLines);
  };

  const envStart = Date.now();
  if (!isVersionAtLeast(process.versions.node, MIN_NODE_VERSION)) {
    showNodeTooOld(MIN_NODE_VERSION);
    process.exit(1);
  }
  printStep(
    1,
    5,
    T.stepEnv,
    true,
    [sGray(`Node ${process.version} ${SYM.dot} ${process.execPath}`)],
    Date.now() - envStart
  );

  const dlStart = Date.now();
  let spinIdx = 0;
  let spinTimer = null;
  let liveLine = '';
  const clearLive = () => {
    if (animate && liveLine) {
      process.stdout.write('\r\x1b[2K');
      liveLine = '';
    }
  };
  const renderLive = (text) => {
    if (!animate) return;
    const spin = sCyan(SYM.spin[spinIdx % SYM.spin.length]);
    spinIdx += 1;
    liveLine = `  ${spin} ${sGray('[2/5]')} ${text}`;
    process.stdout.write(`\r\x1b[2K${liveLine}`);
  };
  const stopSpin = () => {
    if (spinTimer) {
      clearInterval(spinTimer);
      spinTimer = null;
    }
    clearLive();
  };

  const fetchOrThrow = async (url, timeoutMs) => {
    const res = await fetch(url, {
      headers: { 'User-Agent': `${APP_ID}-bootstrap-installer` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} downloading ${url}`);
    }
    return res;
  };

  try {
    if (animate) {
      renderLive(`${sBold(T.stepDownload)} ${sGray(`(${T.fetchingManifest}...)`)}`);
      spinTimer = setInterval(() => {
        renderLive(`${sBold(T.stepDownload)} ${sGray(`(${T.fetchingManifest}...)`)}`);
      }, 90);
      spinTimer.unref?.();
    }

    const manifestUrl = assetUrl('manifest.json', tag);
    const manifestRes = await fetchOrThrow(manifestUrl, 15_000);
    const manifest = await manifestRes.json();

    if (
      !manifest ||
      typeof manifest !== 'object' ||
      typeof manifest.version !== 'string' ||
      !manifest.files ||
      typeof manifest.files !== 'object'
    ) {
      throw new Error('Remote manifest.json is invalid.');
    }

    const requiredNode =
      typeof manifest.minNodeVersion === 'string' && manifest.minNodeVersion.trim()
        ? manifest.minNodeVersion.trim()
        : MIN_NODE_VERSION;
    if (!isVersionAtLeast(process.versions.node, requiredNode)) {
      stopSpin();
      showNodeTooOld(requiredNode);
      process.exit(1);
    }

    let expectedTotalBytes = 0;
    for (const name of BUNDLE_FILES) {
      const expected = manifest.files[name];
      if (!expected || typeof expected.sha256 !== 'string' || typeof expected.bytes !== 'number') {
        throw new Error(`Manifest missing integrity metadata for ${name}`);
      }
      expectedTotalBytes += expected.bytes;
    }

    let downloadedBytes = 0;
    let completedFiles = 0;
    const updateDownloadBar = () => {
      if (!animate) return;
      const ratio = expectedTotalBytes > 0 ? downloadedBytes / expectedTotalBytes : 0;
      const pct = Math.min(100, Math.round(ratio * 100));
      renderLive(
        `${sBold(`${T.stepDownload} (v${manifest.version})`)}  ${sCyan(progressBar(ratio, 14))} ${pct}% ${sGray(`(${completedFiles}/${BUNDLE_FILES.length})`)}`
      );
    };
    if (spinTimer) {
      clearInterval(spinTimer);
      spinTimer = setInterval(updateDownloadBar, 90);
      spinTimer.unref?.();
    }
    updateDownloadBar();

    const downloaded = await Promise.all(
      BUNDLE_FILES.map(async (name) => {
        const expected = manifest.files[name];
        const res = await fetchOrThrow(assetUrl(name, tag), 25_000);
        let buf;
        if (res.body && typeof res.body.getReader === 'function') {
          const reader = res.body.getReader();
          const chunks = [];
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              chunks.push(value);
              downloadedBytes += value.byteLength;
              updateDownloadBar();
            }
          }
          buf = Buffer.concat(chunks);
        } else {
          buf = Buffer.from(await res.arrayBuffer());
          downloadedBytes += buf.byteLength;
        }

        if (buf.byteLength !== expected.bytes) {
          throw new Error(
            `Size mismatch for ${name}: expected ${expected.bytes}B, got ${buf.byteLength}B`
          );
        }
        const actualHash = crypto.createHash('sha256').update(buf).digest('hex');
        if (actualHash !== expected.sha256) {
          throw new Error(
            `SHA-256 mismatch for ${name}: expected ${expected.sha256}, got ${actualHash}`
          );
        }
        completedFiles += 1;
        updateDownloadBar();
        return [name, buf];
      })
    );

    stopSpin();
    printStep(
      2,
      5,
      `${T.stepDownload} (v${manifest.version})`,
      true,
      [
        `${sCyan(progressBar(1, 20))} ${sGreen(`${BUNDLE_FILES.length}/${BUNDLE_FILES.length}`)} ${sGray(`${T.verifiedSummary} ${SYM.dot} ${fmtBytes(expectedTotalBytes)}`)}`,
      ],
      Date.now() - dlStart
    );

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `${APP_ID}-install-`));
    try {
      for (const [name, buf] of downloaded) {
        const dest = path.join(tmpDir, name);
        fs.writeFileSync(dest, buf);
        if (name === 'cli.mjs' && process.platform !== 'win32') {
          fs.chmodSync(dest, 0o755);
        }
      }
      fs.writeFileSync(
        path.join(tmpDir, 'manifest.json'),
        `${JSON.stringify(manifest, null, 2)}\n`,
        'utf8'
      );

      const result = cp.spawnSync(
        process.execPath,
        [
          path.join(tmpDir, 'cli.mjs'),
          'install',
          '--from-bootstrap',
          `--lang=${locale}`,
          ...passThroughArgs,
        ],
        { stdio: 'inherit' }
      );
      if (result.error) throw result.error;
      process.exitCode = result.status ?? 1;
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
  } catch (err) {
    stopSpin();
    const msg = err instanceof Error ? err.message : String(err);
    const lower = msg.toLowerCase();
    printStep(2, 5, T.stepDownload, false, [sRed(msg)], Date.now() - dlStart);

    if (/sha-256 mismatch|size mismatch|invalid|integrity/i.test(lower)) {
      printBox('error', T.integrityTitle, [
        T.integrityHint,
        '',
        sBold(T.fixHeader),
        `  1. ${T.integrityRetry}`,
        `  2. ${T.integrityPin}${sBold(`${onlineCmd}${process.platform === 'win32' ? '' : ' -'} --tag v0.5.0`)}`,
      ]);
    } else if (/http |fetch failed|timeout|timed out|abort|etimedout|econn|enotfound/i.test(lower)) {
      printBox('error', T.netTitle, [
        T.untouched,
        '',
        sBold(T.fixHeader),
        process.platform === 'win32'
          ? `  1. ${T.netProxyWin}${sBold(`$env:HTTPS_PROXY="http://127.0.0.1:7890"; ${onlineCmd}`)}`
          : `  1. ${T.netProxyMac}${sBold(`HTTPS_PROXY=http://127.0.0.1:7890 ${onlineCmd}`)}`,
        `  2. ${T.netSource}${sBold(`git clone ${REPO_URL}.git && cd ${GITHUB_REPO} && pnpm install && pnpm build && node dist/cli.mjs install`)}`,
      ]);
    } else {
      printBox('error', T.failTitle, [msg]);
    }
    process.exit(1);
  }
})();
