import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildManifestFromDir,
  deployFromDirectory,
  readManifest,
  sha256Buffer,
  verifyDirectoryIntegrity,
  writeManifest,
  type AppManifest,
} from '../src/node/manifest.ts';
import { resolvePaths } from '../src/node/paths.ts';
import {
  applyReleaseUpdate,
  buildReleaseAssetUrl,
  computeNextAutoCheckDelayMs,
  createUpdateCoordinator,
  readUpdateState,
  toUpdateStatusSnapshot,
  writeUpdateState,
  type FetchLike,
  type PersistedUpdateState,
} from '../src/node/updater.ts';
import { DEFAULT_CONFIG, normalizeConfig } from '../src/shared/config.ts';
import { APP_BUNDLE_FILES, type AppBundleFileName } from '../src/shared/meta.ts';
import type { UpdateStatusSnapshot } from '../src/shared/rpc.ts';

function toArrayBuffer(buf: Buffer): ArrayBuffer {
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return copy.buffer;
}

function createFakeBundleDir(dir: string, version: string, marker: string): AppManifest {
  fs.mkdirSync(dir, { recursive: true });
  for (const name of APP_BUNDLE_FILES) {
    fs.writeFileSync(path.join(dir, name), `// ${name} v${version} ${marker}\n`, 'utf8');
  }
  const manifest = buildManifestFromDir(dir, { name: 'antigravity-helper', version });
  writeManifest(dir, manifest);
  return manifest;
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
      name: 'antigravity-helper',
      version,
      minNodeVersion: '22.13.0',
      files,
    },
    buffers,
  };
}

test('applyReleaseUpdate verifies SHA-256, backs up old runtime, and aborts on tampered assets', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-updater-test-'));
  try {
    const baseDir = path.join(root, '.antigravity-helper');
    const paths = resolvePaths(undefined, { homeDir: root, baseDir, platform: 'darwin' });

    const srcV1 = path.join(root, 'src-v1');
    createFakeBundleDir(srcV1, '0.1.0', 'v1');
    deployFromDirectory(srcV1, paths.runtimeDir, paths.backupDir);

    const v2 = makeFakePayload('0.2.0', 'v2-good');
    const fetchedUrls: string[] = [];
    const mockFetchOk: FetchLike = async (input) => {
      const url = String(input);
      fetchedUrls.push(url);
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
    // Assets must be pinned to the manifest's exact version tag to prevent /latest/ race drift.
    const assetUrls = fetchedUrls.filter((u) => !u.endsWith('/manifest.json'));
    assert.equal(assetUrls.length, APP_BUNDLE_FILES.length);
    for (const u of assetUrls) {
      assert.match(u, /\/releases\/download\/v0\.2\.0\//);
    }

    const noop = await applyReleaseUpdate({
      paths,
      fetchImpl: mockFetchOk,
      nodeVersion: '22.13.0',
    });
    assert.equal(noop.ok, true);
    assert.equal(noop.applied, false);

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

test('computeNextAutoCheckDelayMs respects interval, startup delay, and error backoff', () => {
  const now = 1_700_000_000_000;

  assert.equal(
    computeNextAutoCheckDelayMs({ interval: 'off', state: null, nowMs: now }),
    null
  );

  // First run waits startupDelayMs
  assert.equal(
    computeNextAutoCheckDelayMs({
      interval: '24h',
      state: null,
      nowMs: now,
      isInitialSchedule: true,
      startupDelayMs: 20_000,
    }),
    20_000
  );

  // Checked 2h ago on 6h interval -> 4h remaining
  const recentState: PersistedUpdateState = {
    lastCheckedAt: now - 2 * 3600_000,
    lastAttemptAt: now - 2 * 3600_000,
    currentVersion: '0.3.0',
    latestVersion: '0.3.0',
    updateAvailable: false,
    hashChanged: false,
    releaseUrl: 'https://example.com/latest',
    dismissedVersion: null,
  };
  assert.equal(
    computeNextAutoCheckDelayMs({ interval: '6h', state: recentState, nowMs: now }),
    4 * 3600_000
  );

  // Failed attempt 10m ago with overdue lastCheckedAt -> backs off for remaining 50m (1h floor)
  const failedState: PersistedUpdateState = {
    ...recentState,
    lastCheckedAt: now - 48 * 3600_000,
    lastAttemptAt: now - 10 * 60_000,
  };
  assert.equal(
    computeNextAutoCheckDelayMs({
      interval: '24h',
      state: failedState,
      nowMs: now,
      errorBackoffMs: 60 * 60_000,
    }),
    50 * 60_000
  );
});

test('toUpdateStatusSnapshot reconciles stale persisted cache after external CLI upgrade', () => {
  const cached: PersistedUpdateState = {
    lastCheckedAt: 1_700_000_000_000,
    lastAttemptAt: 1_700_000_000_000,
    currentVersion: '0.3.0',
    latestVersion: '0.4.0',
    updateAvailable: true,
    hashChanged: true,
    releaseUrl: 'https://example.com/latest',
    dismissedVersion: '0.4.0',
  };

  const stillOld = toUpdateStatusSnapshot(cached, '0.3.0');
  assert.equal(stillOld?.updateAvailable, true);
  assert.equal(stillOld?.dismissedVersion, '0.4.0');

  const upgraded = toUpdateStatusSnapshot(cached, '0.4.0');
  assert.equal(upgraded?.currentVersion, '0.4.0');
  assert.equal(upgraded?.updateAvailable, false);
  assert.equal(upgraded?.hashChanged, false);
  assert.equal(upgraded?.dismissedVersion, null);
});

test('createUpdateCoordinator dedupes concurrent checks, persists dismiss per version, and reconciles apply/rollback', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-coord-test-'));
  try {
    const baseDir = path.join(root, '.antigravity-helper');
    const paths = resolvePaths(undefined, { homeDir: root, baseDir, platform: 'darwin' });

    const srcV1 = path.join(root, 'src-v1');
    createFakeBundleDir(srcV1, '0.3.0', 'v3');
    deployFromDirectory(srcV1, paths.runtimeDir, paths.backupDir);

    let remoteVersion = '0.4.0';
    let fetchCalls = 0;
    const mockFetch: FetchLike = async () => {
      fetchCalls += 1;
      await new Promise((r) => setTimeout(r, 15));
      const release = makeFakePayload(remoteVersion, `marker-${remoteVersion}`);
      return {
        ok: true,
        status: 200,
        json: async () => release.manifest,
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    };

    let nowMs = 1_700_000_000_000;
    const notifications: Array<UpdateStatusSnapshot | null> = [];
    const cfg = normalizeConfig({ ...DEFAULT_CONFIG, updates: { checkInterval: '24h' } });

    const coord = createUpdateCoordinator({
      getConfig: () => cfg,
      getPaths: () => paths,
      fetchImpl: mockFetch,
      now: () => nowMs,
      onStatusChanged: (st) => notifications.push(st),
    });

    // Single-flight deduplication: two parallel checks hit fetch only once
    const [r1, r2] = await Promise.all([coord.checkNow(), coord.checkNow()]);
    assert.equal(fetchCalls, 1);
    assert.equal(r1.latestVersion, '0.4.0');
    assert.equal(r2.latestVersion, '0.4.0');
    assert.equal(r1.updateAvailable, true);
    assert.equal(readUpdateState(paths.updateStateFile)?.latestVersion, '0.4.0');

    // Dismissing v0.4.0 persists and broadcasts
    const dismissed = coord.dismiss('0.4.0');
    assert.equal(dismissed?.dismissedVersion, '0.4.0');
    assert.equal(readUpdateState(paths.updateStateFile)?.dismissedVersion, '0.4.0');

    // Re-checking while still on v0.4.0 preserves dismissedVersion
    nowMs += 60_000;
    const r3 = await coord.checkNow();
    assert.equal(r3.dismissedVersion, '0.4.0');

    // When v0.5.0 ships, dismissedVersion resets automatically
    remoteVersion = '0.5.0';
    nowMs += 60_000;
    const r4 = await coord.checkNow();
    assert.equal(r4.latestVersion, '0.5.0');
    assert.equal(r4.dismissedVersion, null);

    // Applying v0.5.0 clears pending update
    const applied = coord.recordApplied('0.5.0');
    assert.equal(applied?.updateAvailable, false);
    assert.equal(applied?.currentVersion, '0.5.0');

    // Rolling back to v0.3.0 re-surfaces v0.5.0 as available
    const rolled = coord.recordRolledBack('0.3.0');
    assert.equal(rolled?.currentVersion, '0.3.0');
    assert.equal(rolled?.updateAvailable, true);

    assert.ok(notifications.length >= 4);
    coord.stop();

    // Verify writeUpdateState / readUpdateState round-trip directly
    writeUpdateState(paths.updateStateFile, {
      lastCheckedAt: nowMs,
      lastAttemptAt: nowMs,
      currentVersion: '0.5.0',
      latestVersion: '0.5.0',
      updateAvailable: false,
      hashChanged: false,
      releaseUrl: 'https://example.com/latest',
      dismissedVersion: null,
    });
    assert.equal(readUpdateState(paths.updateStateFile)?.currentVersion, '0.5.0');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('createUpdateCoordinator avoids infinite polling when update-state.json is unwritable', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-coord-unwritable-'));
  try {
    const baseDir = path.join(root, '.antigravity-helper');
    const paths = resolvePaths(undefined, { homeDir: root, baseDir, platform: 'darwin' });

    const srcV1 = path.join(root, 'src-v1');
    createFakeBundleDir(srcV1, '0.3.0', 'v3');
    deployFromDirectory(srcV1, paths.runtimeDir, paths.backupDir);

    // Block updateStateFile by creating a directory at its exact path so renameSync fails.
    fs.mkdirSync(paths.updateStateFile, { recursive: true });

    let fetchCalls = 0;
    const mockFetch: FetchLike = async () => {
      fetchCalls += 1;
      const release = makeFakePayload('0.4.0', 'unwritable');
      return {
        ok: true,
        status: 200,
        json: async () => release.manifest,
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    };

    const cfg = normalizeConfig({ ...DEFAULT_CONFIG, updates: { checkInterval: '6h' } });
    const coord = createUpdateCoordinator({
      getConfig: () => cfg,
      getPaths: () => paths,
      fetchImpl: mockFetch,
    });

    try {
      await coord.checkNow();
      assert.equal(fetchCalls, 1);
      // Starting background scheduling must use in-memory lastCheckedAt instead of looping at 0ms.
      coord.start();
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(fetchCalls, 1);
      // No leftover .tmp file should remain after failed writeUpdateState.
      assert.equal(fs.existsSync(`${paths.updateStateFile}.tmp`), false);
    } finally {
      coord.stop();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
