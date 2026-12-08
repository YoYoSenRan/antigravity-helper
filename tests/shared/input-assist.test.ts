import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  prunePasteCacheDir,
  savePastedFileAttachment,
  savePastedTextAttachment,
} from '../../src/node/features/paste-cache.ts';
import { computeCoreReloadSignature, createDaemonRpcHandlers } from '../../src/node/core/runner.ts';
import { resolvePaths } from '../../src/node/core/paths.ts';
import { DEFAULT_CONFIG, normalizeConfig } from '../../src/shared/core/config.ts';
import { isRpcMethod } from '../../src/shared/core/rpc.ts';
import { extractUriListPaths } from '../../src/runtime/features/input-assist/index.ts';
import {
  computeTargetDimensions,
  DEFAULT_INPUT_ASSIST_CONFIG,
  formatFileLinkSnippet,
  inferTextPasteExt,
  INPUT_ONE_MIB,
  isEphemeralSandboxPath,
  isImageLikeFile,
  normalizeInputAssistConfig,
  parseSshCommandToTarget,
  resolveImageCompressPlan,
  shouldCollapseFileToLink,
  shouldCollapseImageBatchToPaths,
  shouldCompressImageFile,
} from '../../src/shared/features/input-assist.ts';

test('normalizeInputAssistConfig clamps bounds, defaults safely, and hot-syncs without reload', () => {
  assert.deepEqual(normalizeInputAssistConfig(null), DEFAULT_INPUT_ASSIST_CONFIG);
  assert.deepEqual(normalizeConfig({}).inputAssist, DEFAULT_INPUT_ASSIST_CONFIG);

  const clamped = normalizeInputAssistConfig({
    enabled: false,
    imageCompress: false,
    imageCompressQuality: 120,
    pasteCollapseThreshold: 10,
    fileLinkMaxMb: 99,
    imageBatchToPath: true,
    sshPasteParse: false,
  });
  assert.equal(clamped.enabled, false);
  assert.equal(clamped.imageCompress, false);
  assert.equal(clamped.imageCompressQuality, 95);
  assert.equal(clamped.pasteCollapseThreshold, 500);
  assert.equal(clamped.fileLinkMaxMb, 32);
  assert.equal(clamped.imageBatchToPath, true);
  assert.equal(clamped.sshPasteParse, false);

  const baseSig = computeCoreReloadSignature({
    config: DEFAULT_CONFIG,
    i18nOverrides: {},
    runtimeJs: 'r()',
    cssText: '',
  });
  const updatedSig = computeCoreReloadSignature({
    config: { ...DEFAULT_CONFIG, inputAssist: clamped },
    i18nOverrides: {},
    runtimeJs: 'r()',
    cssText: '',
  });
  assert.equal(updatedSig, baseSig);
});

test('parseSshCommandToTarget extracts user@host[:port] across common SSH command forms', () => {
  assert.equal(parseSshCommandToTarget('ssh root@10.0.0.5'), 'root@10.0.0.5');
  assert.equal(parseSshCommandToTarget('ssh -p 2222 ubuntu@prod.example.com'), 'ubuntu@prod.example.com:2222');
  assert.equal(parseSshCommandToTarget('ssh -p2200 -i ~/.ssh/id_ed25519 dev@box.local'), 'dev@box.local:2200');
  assert.equal(parseSshCommandToTarget('ssh -l deploy -p 22 my-server.internal'), 'deploy@my-server.internal');
  assert.equal(
    parseSshCommandToTarget('sshpass -p secret sudo env FOO=1 ssh -o StrictHostKeyChecking=no admin@192.168.1.9 -p 22'),
    'admin@192.168.1.9'
  );
  // Trailing -p / -l flags after host token and bare IPv6 bracketing
  assert.equal(parseSshCommandToTarget('ssh root@10.0.0.5 -p 2222'), 'root@10.0.0.5:2222');
  assert.equal(parseSshCommandToTarget('ssh 10.0.0.5 -l ops -p 2202'), 'ops@10.0.0.5:2202');
  assert.equal(parseSshCommandToTarget('ssh -p 2222 root@2001:db8::1'), 'root@[2001:db8::1]:2222');
  assert.equal(parseSshCommandToTarget('not an ssh command'), null);
  assert.equal(parseSshCommandToTarget('ssh root@a\nssh root@b'), null);

  // URI list parsing across macOS/Linux/Windows/localhost forms
  const fakeDt = {
    getData: (type: string) =>
      type === 'text/uri-list'
        ? '# comment\r\nfile:///Users/a/hello%20world.pdf\r\nfile:///C:/Users/dev/demo%201.pdf\r\nfile://localhost/tmp/log.txt\r\nhttps://ignored.example/x'
        : '',
  } as unknown as DataTransfer;
  assert.deepEqual(extractUriListPaths(fakeDt), [
    '/Users/a/hello world.pdf',
    'C:/Users/dev/demo 1.pdf',
    '/tmp/log.txt',
  ]);
});

test('inferTextPasteExt detects JSON, CSV, TSV, SQL, Markdown, and plain text', () => {
  assert.equal(inferTextPasteExt('{"ok":true,"count":3}'), 'json');
  assert.equal(inferTextPasteExt('a\tb\tc\n1\t2\t3\n4\t5\t6'), 'tsv');
  assert.equal(inferTextPasteExt('id,name,val\n1,a,10\n2,b,20\n3,c,30'), 'csv');
  assert.equal(inferTextPasteExt('SELECT * FROM usage_events WHERE ts_ms > 0;'), 'sql');
  assert.equal(inferTextPasteExt('# Heading\n\n- item 1\n- item 2'), 'md');
  assert.equal(inferTextPasteExt('plain stack trace line 1\nline 2'), 'txt');
});

test('file collapse, batch image paths, sandbox detection, and image compression rules behave accurately', () => {
  assert.equal(isImageLikeFile({ name: 'photo.HEIC', type: '' }), true);
  assert.equal(isImageLikeFile({ name: 'clip.mp4', type: 'video/mp4' }), false);

  // Images are never collapsed into links by shouldCollapseFileToLink
  assert.deepEqual(
    shouldCollapseFileToLink({ name: 'huge.png', type: 'image/png', size: 15 * INPUT_ONE_MIB }),
    { collapse: false, reason: 'keep' }
  );
  assert.deepEqual(shouldCollapseFileToLink({ name: 'demo.mov', type: 'video/quicktime', size: 1000 }), {
    collapse: true,
    reason: 'media',
  });
  assert.deepEqual(shouldCollapseFileToLink({ name: 'report.pdf', type: 'application/pdf', size: 1000 }), {
    collapse: true,
    reason: 'document',
  });
  assert.deepEqual(shouldCollapseFileToLink({ name: 'bundle.zip', type: 'application/zip', size: 1000 }), {
    collapse: true,
    reason: 'archive',
  });
  assert.deepEqual(
    shouldCollapseFileToLink({ name: 'dump.raw', type: 'application/octet-stream', size: 5 * INPUT_ONE_MIB }),
    { collapse: true, reason: 'oversize' }
  );
  assert.deepEqual(shouldCollapseFileToLink({ name: 'app.ts', type: 'text/typescript', size: 2048 }), {
    collapse: false,
    reason: 'keep',
  });

  const tenImages = Array.from({ length: 10 }, (_, i) => ({ name: `img-${i}.png`, type: 'image/png' }));
  assert.equal(shouldCollapseImageBatchToPaths(tenImages, false, 9), false);
  assert.equal(shouldCollapseImageBatchToPaths(tenImages, true, 9), true);
  assert.equal(shouldCollapseImageBatchToPaths(tenImages.slice(0, 9), true, 9), false);

  assert.equal(isEphemeralSandboxPath('/Users/a/Library/Containers/com.tencent.xinWeChat/Data/a.pdf'), true);
  assert.equal(isEphemeralSandboxPath('C:\\Users\\a\\AppData\\Local\\Temp\\clip.mp4'), true);
  assert.equal(isEphemeralSandboxPath('/Users/a/Desktop/report.pdf'), false);
  assert.equal(formatFileLinkSnippet('C:\\Users\\a\\demo.pdf'), 'C:/Users/a/demo.pdf');

  const plan = resolveImageCompressPlan(85);
  assert.equal(plan.maxEdge, 2048);
  assert.equal(plan.quality, 0.85);
  assert.deepEqual(computeTargetDimensions(4096, 2048, 2048), { width: 2048, height: 1024, scaled: true });
  assert.deepEqual(computeTargetDimensions(1200, 800, 2048), { width: 1200, height: 800, scaled: false });

  assert.equal(
    shouldCompressImageFile({ name: 'big.png', type: 'image/png', size: 2 * INPUT_ONE_MIB }, { enabled: true }),
    true
  );
  assert.equal(
    shouldCompressImageFile({ name: 'small.png', type: 'image/png', size: 200 * 1024 }, { enabled: true }),
    false
  );
  assert.equal(
    shouldCompressImageFile({ name: 'anim.gif', type: 'image/gif', size: 4 * INPUT_ONE_MIB }, { enabled: true }),
    false
  );
});

test('paste-cache saves sanitized text and binary attachments, prunes old files, and wires RPC handlers', async () => {
  assert.equal(isRpcMethod('input.saveTextAttachment'), true);
  assert.equal(isRpcMethod('input.saveFileAttachment'), true);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-paste-cache-'));
  try {
    const nowMs = Date.UTC(2026, 11, 8, 12, 0, 0);
    const txtRes = await savePastedTextAttachment(tmpDir, { content: '{"a":1}', ext: 'json' }, nowMs);
    assert.equal(txtRes.ok, true);
    assert.ok(txtRes.path && txtRes.path.endsWith('.json'));
    assert.equal(fs.readFileSync(txtRes.path, 'utf8'), '{"a":1}');

    // Disallowed extension falls back to .txt
    const badExtRes = await savePastedTextAttachment(tmpDir, { content: 'hello', ext: '../sh' }, nowMs);
    assert.equal(badExtRes.ok, true);
    assert.ok(badExtRes.path && badExtRes.path.endsWith('.txt'));

    const payload = Buffer.from('PDF-binary-sample');
    const fileRes = await savePastedFileAttachment(
      tmpDir,
      { filename: '../../evil/report:2026.pdf', base64: payload.toString('base64') },
      nowMs
    );
    assert.equal(fileRes.ok, true);
    assert.ok(fileRes.path && path.basename(fileRes.path).endsWith('report_2026.pdf'));
    assert.deepEqual(fs.readFileSync(fileRes.path), payload);

    // Windows reserved device names are prefixed safely and malformed base64 is rejected
    const reservedRes = await savePastedFileAttachment(
      tmpDir,
      { filename: 'CON.txt', base64: payload.toString('base64') },
      nowMs
    );
    assert.equal(reservedRes.ok, true);
    assert.ok(reservedRes.path && /_CON\.txt$/.test(path.basename(reservedRes.path)));

    const badB64Res = await savePastedFileAttachment(
      tmpDir,
      { filename: 'a.bin', base64: 'not!valid!base64!' },
      nowMs
    );
    assert.equal(badB64Res.ok, false);

    // Pruning removes files older than 7 days
    const cacheDir = path.join(tmpDir, 'paste-cache');
    const staleFile = path.join(cacheDir, 'stale.txt');
    fs.writeFileSync(staleFile, 'old');
    const tenDaysAgo = new Date(nowMs - 10 * 24 * 60 * 60 * 1000);
    fs.utimesSync(staleFile, tenDaysAgo, tenDaysAgo);
    await prunePasteCacheDir(cacheDir, nowMs);
    assert.equal(fs.existsSync(staleFile), false);
    assert.equal(fs.existsSync(txtRes.path), true);

    // Symlinked paste-cache directory is refused
    const symlinkBase = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-paste-symlink-'));
    try {
      const realTarget = path.join(symlinkBase, 'outside');
      fs.mkdirSync(realTarget, { recursive: true });
      fs.symlinkSync(realTarget, path.join(symlinkBase, 'paste-cache'));
      const symRes = await savePastedTextAttachment(symlinkBase, { content: 'secret', ext: 'txt' }, nowMs);
      assert.equal(symRes.ok, false);
    } finally {
      fs.rmSync(symlinkBase, { recursive: true, force: true });
    }

    // RPC round-trip through createDaemonRpcHandlers
    const paths = resolvePaths(DEFAULT_CONFIG, { baseDir: tmpDir });
    const handlers = createDaemonRpcHandlers({
      distDir: tmpDir,
      getConfig: () => DEFAULT_CONFIG,
      getPaths: () => paths,
      onConfigUpdated: () => {},
    });
    const rpcTxt = await handlers['input.saveTextAttachment']({ content: 'hello world', ext: 'md' });
    assert.equal(rpcTxt.ok, true);
    assert.ok(rpcTxt.path && rpcTxt.path.endsWith('.md'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
