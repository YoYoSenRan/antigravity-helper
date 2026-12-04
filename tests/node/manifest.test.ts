import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildManifestFromDir,
  deployFromDirectory,
  readManifest,
  rollbackBundles,
  verifyDirectoryIntegrity,
  writeManifest,
  type AppManifest,
} from '../../src/node/system/manifest.ts';
import { APP_BUNDLE_FILES } from '../../src/shared/core/meta.ts';

function createFakeBundleDir(dir: string, version: string, marker: string): AppManifest {
  fs.mkdirSync(dir, { recursive: true });
  for (const name of APP_BUNDLE_FILES) {
    fs.writeFileSync(path.join(dir, name), `// ${name} v${version} ${marker}\n`, 'utf8');
  }
  const manifest = buildManifestFromDir(dir, { name: 'antigravity-helper', version });
  writeManifest(dir, manifest);
  return manifest;
}

test('manifest deploy creates runtime, backs up previous version on upgrade, and rolls back cleanly', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-deploy-test-'));
  try {
    const srcV1 = path.join(root, 'src-v1');
    const srcV2 = path.join(root, 'src-v2');
    const runtimeDir = path.join(root, 'home', 'runtime');
    const backupDir = path.join(root, 'home', 'backup');

    createFakeBundleDir(srcV1, '0.1.0', 'first');
    createFakeBundleDir(srcV2, '0.2.0', 'second');

    const first = deployFromDirectory(srcV1, runtimeDir, backupDir);
    assert.equal(first.version, '0.1.0');
    assert.equal(first.backupCreated, false);
    assert.equal(verifyDirectoryIntegrity(runtimeDir).ok, true);
    assert.equal(fs.existsSync(backupDir), false);

    const second = deployFromDirectory(srcV2, runtimeDir, backupDir);
    assert.equal(second.version, '0.2.0');
    assert.equal(second.backupCreated, true);
    assert.equal(second.previousVersion, '0.1.0');
    assert.equal(readManifest(runtimeDir)?.version, '0.2.0');
    assert.equal(readManifest(backupDir)?.version, '0.1.0');

    const same = deployFromDirectory(srcV2, runtimeDir, backupDir);
    assert.equal(same.backupCreated, false);
    assert.equal(readManifest(backupDir)?.version, '0.1.0');

    fs.appendFileSync(path.join(runtimeDir, 'daemon.mjs'), '// tampered\n');
    const tampered = verifyDirectoryIntegrity(runtimeDir);
    assert.equal(tampered.ok, false);
    assert.equal(tampered.issues[0]?.file, 'daemon.mjs');

    const rb = rollbackBundles(runtimeDir, backupDir);
    assert.equal(rb.restoredVersion, '0.1.0');
    assert.equal(verifyDirectoryIntegrity(runtimeDir).ok, true);
    assert.equal(readManifest(runtimeDir)?.version, '0.1.0');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
