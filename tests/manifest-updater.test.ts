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
  sha256Buffer,
  verifyDirectoryIntegrity,
  writeManifest,
  type AppManifest,
} from '../src/daemon/manifest.ts';
import { resolvePaths } from '../src/daemon/paths.ts';
import { applyReleaseUpdate, buildReleaseAssetUrl, type FetchLike } from '../src/daemon/updater.ts';
import { APP_BUNDLE_FILES, type AppBundleFileName } from '../src/shared/app-meta.ts';

function createFakeBundleDir(dir: string, version: string, marker: string): AppManifest {
  fs.mkdirSync(dir, { recursive: true });
  for (const name of APP_BUNDLE_FILES) {
    fs.writeFileSync(path.join(dir, name), `// ${name} v${version} ${marker}\n`, 'utf8');
  }
  const manifest = buildManifestFromDir(dir, { name: 'antigravity-theme', version });
  writeManifest(dir, manifest);
  return manifest;
}

function toArrayBuffer(buf: Buffer): ArrayBuffer {
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return copy.buffer;
}

function makeFakePayload(version: string, marker: string): {
  manifest: AppManifest;
  buffers: Record<AppBundleFileName, Buffer>;
} {
  const buffers = {} as Record<AppBundleFileName, Buffer>;
  const files: AppManifest['files'] = {};
  for (const name of APP_BUNDLE_FILES) {
    const buf = Buffer.from(`// ${name} v${version} ${marker}\n`, 'utf8');
    buffers[name] = buf;
    files[name] = { sha256: sha256Buffer(buf), bytes: buf.byteLength };
  }
  return {
    manifest: {
      name: 'antigravity-theme',
      version,
      minNodeVersion: '22.13.0',
      files,
    },
    buffers,
  };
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

    // Initial install: runtime created, no backup yet
    const first = deployFromDirectory(srcV1, runtimeDir, backupDir);
    assert.equal(first.version, '0.1.0');
    assert.equal(first.backupCreated, false);
    assert.equal(verifyDirectoryIntegrity(runtimeDir).ok, true);
    assert.equal(fs.existsSync(backupDir), false);

    // Upgrade to v2: previous v1 backed up to backup/
    const second = deployFromDirectory(srcV2, runtimeDir, backupDir);
    assert.equal(second.version, '0.2.0');
    assert.equal(second.backupCreated, true);
    assert.equal(second.previousVersion, '0.1.0');
    assert.equal(readManifest(runtimeDir)?.version, '0.2.0');
    assert.equal(readManifest(backupDir)?.version, '0.1.0');

    // Re-deploying identical v2 keeps existing v1 backup intact
    const same = deployFromDirectory(srcV2, runtimeDir, backupDir);
    assert.equal(same.backupCreated, false);
    assert.equal(readManifest(backupDir)?.version, '0.1.0');

    // Tamper check detects modified file
    fs.appendFileSync(path.join(runtimeDir, 'daemon.mjs'), '// tampered\n');
    const tampered = verifyDirectoryIntegrity(runtimeDir);
    assert.equal(tampered.ok, false);
    assert.equal(tampered.issues[0]?.file, 'daemon.mjs');

    // Rollback restores verified v1 from backup/
    const rb = rollbackBundles(runtimeDir, backupDir);
    assert.equal(rb.restoredVersion, '0.1.0');
    assert.equal(verifyDirectoryIntegrity(runtimeDir).ok, true);
    assert.equal(readManifest(runtimeDir)?.version, '0.1.0');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('applyReleaseUpdate verifies SHA-256, backs up old runtime, and aborts on tampered assets', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-updater-test-'));
  try {
    const baseDir = path.join(root, '.antigravity-theme');
    const paths = resolvePaths(undefined, { homeDir: root, baseDir, platform: 'darwin' });

    const srcV1 = path.join(root, 'src-v1');
    createFakeBundleDir(srcV1, '0.1.0', 'v1');
    deployFromDirectory(srcV1, paths.runtimeDir, paths.backupDir);

    const v2 = makeFakePayload('0.2.0', 'v2-good');
    const mockFetchOk: FetchLike = async (input) => {
      const url = String(input);
      if (url.endsWith('/manifest.json')) {
        return {
          ok: true,
          status: 200,
          json: async () => v2.manifest,
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      const fileName = APP_BUNDLE_FILES.find((f) => url.endsWith(`/${f}`));
      if (!fileName) {
        return { ok: false, status: 404, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) };
      }
      const buf = v2.buffers[fileName];
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
        arrayBuffer: async () => toArrayBuffer(buf),
      };
    };

    const updated = await applyReleaseUpdate({
      paths,
      fetchImpl: mockFetchOk,
      nodeVersion: '22.13.0',
    });
    assert.equal(updated.ok, true);
    assert.equal(updated.applied, true);
    assert.equal(updated.version, '0.2.0');
    assert.equal(updated.backupCreated, true);
    assert.equal(readManifest(paths.runtimeDir)?.version, '0.2.0');
    assert.equal(readManifest(paths.backupDir)?.version, '0.1.0');

    // Second run with same release skips update
    const noop = await applyReleaseUpdate({
      paths,
      fetchImpl: mockFetchOk,
      nodeVersion: '22.13.0',
    });
    assert.equal(noop.ok, true);
    assert.equal(noop.applied, false);

    // Tampered v3 fails SHA-256 check and keeps v2 intact
    const v3 = makeFakePayload('0.3.0', 'v3-expected');
    const mockFetchTampered: FetchLike = async (input) => {
      const url = String(input);
      if (url.endsWith('/manifest.json')) {
        return {
          ok: true,
          status: 200,
          json: async () => v3.manifest,
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      const fileName = APP_BUNDLE_FILES.find((f) => url.endsWith(`/${f}`))!;
      const buf =
        fileName === 'runtime.bundle.js'
          ? Buffer.from('// corrupted-same-or-diff-bytes', 'utf8')
          : v3.buffers[fileName];
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
        arrayBuffer: async () => toArrayBuffer(buf),
      };
    };

    const failed = await applyReleaseUpdate({
      paths,
      fetchImpl: mockFetchTampered,
      nodeVersion: '22.13.0',
    });
    assert.equal(failed.ok, false);
    assert.equal(failed.applied, false);
    assert.equal(readManifest(paths.runtimeDir)?.version, '0.2.0');
    assert.equal(verifyDirectoryIntegrity(paths.runtimeDir).ok, true);

    const oldNode = await applyReleaseUpdate({
      paths,
      fetchImpl: mockFetchTampered,
      nodeVersion: '20.10.0',
    });
    assert.equal(oldNode.ok, false);
    assert.match(oldNode.error || '', /Node\.js >= 22\.13\.0/);

    assert.match(
      buildReleaseAssetUrl('manifest.json', { tag: 'v0.2.0' }),
      /\/releases\/download\/v0\.2\.0\/manifest\.json$/
    );
    assert.match(
      buildReleaseAssetUrl('manifest.json'),
      /\/releases\/latest\/download\/manifest\.json$/
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
