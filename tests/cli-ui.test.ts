import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  buildCliErrorGuide,
  createCliReporter,
  displayWidth,
  formatBytes,
  formatElapsedMs,
  renderBanner,
  renderCalloutBox,
  renderProgressBar,
  resolveCliLocale,
  stripAnsi,
} from '../src/node/cli-ui.ts';

test('resolveCliLocale honors --lang flag, AGT_LANG, and locale env in priority order', () => {
  assert.equal(resolveCliLocale(['install', '--lang', 'zh'], { LANG: 'en_US.UTF-8' }), 'zh');
  assert.equal(resolveCliLocale(['--lang=en', 'doctor'], { LANG: 'zh_CN.UTF-8' }), 'en');
  assert.equal(resolveCliLocale(['doctor'], { AGT_LANG: 'zh', LANG: 'en_US.UTF-8' }), 'zh');
  assert.equal(resolveCliLocale(['doctor'], { LANG: 'zh_CN.UTF-8' }), 'zh');
  assert.equal(resolveCliLocale(['doctor'], { LANG: 'en_US.UTF-8' }), 'en');
});

test('displayWidth, formatting helpers, banner, and callout box render cleanly with and without ANSI', () => {
  assert.equal(displayWidth('abc'), 3);
  assert.equal(displayWidth('中文12'), 6);
  assert.equal(displayWidth('\x1b[32m测试\x1b[0m'), 4);

  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(2 * 1024 * 1024), '2.00 MB');
  assert.equal(formatElapsedMs(45), '45ms');
  assert.equal(formatElapsedMs(1460), '1.5s');
  assert.equal(renderProgressBar(0.5, 10), '█████░░░░░');

  const bannerZh = renderBanner({
    version: '0.5.0',
    nodeVersion: 'v22.15.0',
    locale: 'zh',
    platform: 'win32',
    arch: 'x64',
    useColor: false,
  });
  assert.match(bannerZh, /╭▲╮/);
  assert.match(bannerZh, /Antigravity Helper/);
  assert.match(bannerZh, /v0\.5\.0/);
  assert.match(bannerZh, /Windows \(x64\)/);
  assert.equal(stripAnsi(bannerZh), bannerZh);

  const box = renderCalloutBox({
    tone: 'ok',
    title: '安装完成',
    lines: ['第一行', '', '第二行'],
    useColor: false,
  });
  assert.match(box, /╭─ 安装完成 ─+/);
  assert.match(box, /│  第一行/);
  assert.match(box, /╰─+/);
});

test('buildCliErrorGuide classifies common failures with platform-specific recovery steps', () => {
  const nodeWin = buildCliErrorGuide(
    new Error('Node.js >= 22.13.0 is required (current: v20.18.0).'),
    { locale: 'zh', platform: 'win32' }
  );
  assert.equal(nodeWin.kind, 'node-version');
  assert.match(nodeWin.lines.join('\n'), /winget install OpenJS\.NodeJS\.LTS/);

  const nodeMac = buildCliErrorGuide(
    new Error('Node.js >= 22.13.0 is required (current: v20.18.0).'),
    { locale: 'en', platform: 'darwin' }
  );
  assert.equal(nodeMac.kind, 'node-version');
  assert.match(nodeMac.lines.join('\n'), /brew install node@22/);

  const netWin = buildCliErrorGuide(new Error('fetch failed: ETIMEDOUT'), {
    locale: 'zh',
    platform: 'win32',
  });
  assert.equal(netWin.kind, 'network');
  assert.match(netWin.lines.join('\n'), /\$env:HTTPS_PROXY/);
  assert.match(netWin.lines.join('\n'), /irm https:/);

  const sha = buildCliErrorGuide(new Error('SHA-256 mismatch for cli.mjs'), {
    locale: 'zh',
    platform: 'darwin',
  });
  assert.equal(sha.kind, 'integrity');

  const perm = buildCliErrorGuide(Object.assign(new Error('EPERM: rename failed'), { code: 'EPERM' }), {
    locale: 'zh',
    platform: 'win32',
    logFile: 'C:\\Users\\demo\\.antigravity-helper\\daemon.log',
  });
  assert.equal(perm.kind, 'permission');
  assert.match(perm.lines.join('\n'), /Windows Defender/);
  assert.match(perm.lines.join('\n'), /daemon\.log/);

  const active = buildCliErrorGuide(
    new Error('Active Antigravity conversation detected within the last 15s.'),
    { locale: 'zh', platform: 'darwin' }
  );
  assert.equal(active.kind, 'active-session');
  assert.match(active.lines.join('\n'), /--force/);

  const noBackup = buildCliErrorGuide(new Error('No backup found at /tmp/backup'), {
    locale: 'en',
    platform: 'darwin',
  });
  assert.equal(noBackup.kind, 'missing-backup');
});

test('createCliReporter emits clean non-TTY logs without carriage-return spinner noise', () => {
  let out = '';
  const ui = createCliReporter({
    locale: 'zh',
    platform: 'darwin',
    arch: 'arm64',
    isTTY: false,
    useColor: false,
    stream: {
      write(chunk: string) {
        out += chunk;
      },
    },
  });

  ui.banner({ version: '0.5.0', nodeVersion: 'v22.15.0' });
  ui.stepStart(1, 2, '部署运行时');
  ui.stepEnd('ok', ['路径 /tmp/runtime'], 25);
  ui.box('ok', '安装完成', ['一切就绪']);

  assert.equal(out.includes('\r'), false);
  assert.equal(out.includes('\x1b['), false);
  assert.match(out, /╭▲╮/);
  assert.match(out, /✔ \[1\/2\] 部署运行时 {2}25ms/);
  assert.match(out, /安装完成/);
});

test('install.mjs stays strictly ASCII for PowerShell 5.1 stdin safety and renders bilingual help', () => {
  const installerPath = path.resolve(process.cwd(), 'install.mjs');
  const raw = fs.readFileSync(installerPath, 'utf8');
  const nonAscii = [...raw].filter((ch) => ch.charCodeAt(0) > 127);
  assert.equal(nonAscii.length, 0, 'install.mjs must remain pure ASCII');

  const helpZh = spawnSync(process.execPath, ['-', '--help', '--lang', 'zh'], {
    input: raw,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 8000,
  });
  assert.equal(helpZh.status, 0, helpZh.stderr);
  assert.match(helpZh.stdout, /╭▲╮/);
  assert.match(helpZh.stdout, /Antigravity Helper/);
  assert.match(helpZh.stdout, /在线安装引导脚本/);

  const helpEn = spawnSync(process.execPath, ['-', '--help', '--lang', 'en'], {
    input: raw,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 8000,
  });
  assert.equal(helpEn.status, 0, helpEn.stderr);
  assert.match(helpEn.stdout, /Online Installer/);
});
