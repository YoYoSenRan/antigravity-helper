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
  checkForUpdate,
  computeNextAutoCheckDelayMs,
  createUpdateCoordinator,
  extractReleaseTagVersionFromLocation,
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

test('computeNextAutoCheckDelayMs respects auto/manual mode, 30m cadence, startup delay, and error backoff', () => {
  const now = 1_700_000_000_000;

  assert.equal(
    computeNextAutoCheckDelayMs({ mode: 'manual', state: null, nowMs: now }),
    null
  );

  // First run waits startupDelayMs
  assert.equal(
    computeNextAutoCheckDelayMs({
      mode: 'auto',
      state: null,
      nowMs: now,
      isInitialSchedule: true,
      startupDelayMs: 20_000,
    }),
    20_000
  );

  // Checked 10m ago on default 30m cadence -> 20m remaining
  const recentState: PersistedUpdateState = {
    lastCheckedAt: now - 10 * 60_000,
    lastAttemptAt: now - 10 * 60_000,
    currentVersion: '0.3.0',
    latestVersion: '0.3.0',
    updateAvailable: false,
    hashChanged: false,
    releaseUrl: 'https://example.com/latest',
    dismissedVersion: null,
  };
  assert.equal(
    computeNextAutoCheckDelayMs({ mode: 'auto', state: recentState, nowMs: now }),
    20 * 60_000
  );

  // Failed attempt 10m ago with overdue lastCheckedAt -> backs off for remaining 20m (30m floor)
  const failedState: PersistedUpdateState = {
    ...recentState,
    lastCheckedAt: now - 48 * 3600_000,
    lastAttemptAt: now - 10 * 60_000,
  };
  assert.equal(
    computeNextAutoCheckDelayMs({
      mode: 'auto',
      state: failedState,
      nowMs: now,
    }),
    20 * 60_000
  );
});

test('checkForUpdate lightweight HEAD preflight skips GET when up-to-date and falls through on newer releases', async () => {
  assert.equal(
    extractReleaseTagVersionFromLocation(
      'https://github.com/YoYoSenRan/antigravity-helper/releases/download/v0.9.4/manifest.json'
    ),
    '0.9.4'
  );
  assert.equal(
    extractReleaseTagVersionFromLocation(
      'https://github.com/YoYoSenRan/antigravity-helper/releases/tag/v1.2.3-beta.1'
    ),
    '1.2.3-beta.1'
  );
  assert.equal(extractReleaseTagVersionFromLocation('https://example.com/latest'), null);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-head-test-'));
  try {
    const baseDir = path.join(root, '.antigravity-helper');
    const paths = resolvePaths(undefined, { homeDir: root, baseDir, platform: 'darwin' });
    const srcV1 = path.join(root, 'src-v1');
    createFakeBundleDir(srcV1, '0.3.0', 'v3');
    deployFromDirectory(srcV1, paths.runtimeDir, paths.backupDir);

    const methods: string[] = [];
    let headLocation = 'https://github.com/org/repo/releases/download/v0.3.0/manifest.json';
    let headStatus = 302;
    const mockFetch: FetchLike = async (_input, init) => {
      const method = (init?.method || 'GET').toUpperCase();
      methods.push(method);
      if (method === 'HEAD') {
        return {
          ok: false,
          status: headStatus,
          headers: { get: (k) => (k.toLowerCase() === 'location' ? headLocation : null) },
          json: async () => ({}),
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      const release = makeFakePayload('0.4.0', 'v4');
      return {
        ok: true,
        status: 200,
        json: async () => release.manifest,
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    };

    // 1. Up-to-date via HEAD redirect -> single HEAD call, zero GET
    const upToDate = await checkForUpdate({
      paths,
      preferLightweight: true,
      fetchImpl: mockFetch,
    });
    assert.equal(upToDate.ok, true);
    assert.equal(upToDate.updateAvailable, false);
    assert.equal(upToDate.latestVersion, '0.3.0');
    assert.deepEqual(methods, ['HEAD']);

    // 2. Newer tag in HEAD Location -> falls through to full GET manifest.json
    methods.length = 0;
    headLocation = 'https://github.com/org/repo/releases/download/v0.4.0/manifest.json';
    const hasUpdate = await checkForUpdate({
      paths,
      preferLightweight: true,
      fetchImpl: mockFetch,
    });
    assert.equal(hasUpdate.ok, true);
    assert.equal(hasUpdate.updateAvailable, true);
    assert.equal(hasUpdate.latestVersion, '0.4.0');
    assert.deepEqual(methods, ['HEAD', 'GET']);

    // 3. Server rejects HEAD (405) -> falls back to GET cleanly
    methods.length = 0;
    headStatus = 405;
    const fallback = await checkForUpdate({
      paths,
      preferLightweight: true,
      fetchImpl: mockFetch,
    });
    assert.equal(fallback.ok, true);
    assert.equal(fallback.latestVersion, '0.4.0');
    assert.deepEqual(methods, ['HEAD', 'GET']);

    // 4. Rate limit / server error on HEAD (429) -> stops without sending GET
    methods.length = 0;
    headStatus = 429;
    const limited = await checkForUpdate({
      paths,
      preferLightweight: true,
      fetchImpl: mockFetch,
    });
    assert.equal(limited.ok, false);
    assert.deepEqual(methods, ['HEAD']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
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
    const cfg = normalizeConfig({ ...DEFAULT_CONFIG, updates: { mode: 'auto' } });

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

    const cfg = normalizeConfig({ ...DEFAULT_CONFIG, updates: { mode: 'auto' } });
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

test('createUpdateCoordinator enforces silent 60s cooldown across modes and attach trigger in auto mode only', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-coord-silent-'));
  try {
    const baseDir = path.join(root, '.antigravity-helper');
    const paths = resolvePaths(undefined, { homeDir: root, baseDir, platform: 'darwin' });

    const srcV1 = path.join(root, 'src-v1');
    createFakeBundleDir(srcV1, '0.3.0', 'v3');
    deployFromDirectory(srcV1, paths.runtimeDir, paths.backupDir);

    let fetchCalls = 0;
    const methods: string[] = [];
    let remoteTag = '0.3.0';
    const mockFetch: FetchLike = async (_input, init) => {
      fetchCalls += 1;
      const method = (init?.method || 'GET').toUpperCase();
      methods.push(method);
      if (method === 'HEAD') {
        return {
          ok: false,
          status: 302,
          headers: {
            get: (k) =>
              k.toLowerCase() === 'location'
                ? `https://github.com/org/repo/releases/download/v${remoteTag}/manifest.json`
                : null,
          },
          json: async () => ({}),
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      const release = makeFakePayload(remoteTag, remoteTag === '0.3.0' ? 'v3' : `m-${remoteTag}`);
      return {
        ok: true,
        status: 200,
        json: async () => release.manifest,
        arrayBuffer: async () => new ArrayBuffer(0),
      };
    };

    let nowMs = 1_700_000_000_000;
    let cfg = normalizeConfig({ ...DEFAULT_CONFIG, updates: { mode: 'manual' } });
    const coord = createUpdateCoordinator({
      getConfig: () => cfg,
      getPaths: () => paths,
      fetchImpl: mockFetch,
      now: () => nowMs,
      silentCooldownMs: 60_000,
      attachCooldownMs: 300_000,
      attachDelayMs: 15,
    });

    try {
      coord.start();

      // In manual mode, notifyClientAttached must NOT trigger any network call
      coord.notifyClientAttached();
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(fetchCalls, 0);

      // In manual mode, opening Settings silent check STILL checks once (lightweight HEAD)
      const s1 = await coord.checkNow({ source: 'silent' });
      assert.equal(s1.ok, true);
      assert.equal(s1.updateAvailable, false);
      assert.equal(fetchCalls, 1);
      assert.deepEqual(methods, ['HEAD']);

      // Re-opening Settings 10s later hits 60s cooldown (zero extra network requests)
      nowMs += 10_000;
      const s2 = await coord.checkNow({ source: 'silent' });
      assert.equal(s2.ok, true);
      assert.equal(fetchCalls, 1);

      // Explicit manual click bypasses 60s cooldown and runs full GET
      const m1 = await coord.checkNow({ source: 'manual' });
      assert.equal(m1.ok, true);
      assert.equal(fetchCalls, 2);
      assert.equal(methods[methods.length - 1], 'GET');

      // After 61s, silent check runs again and picks up newly published release
      remoteTag = '0.4.0';
      nowMs += 61_000;
      const s3 = await coord.checkNow({ source: 'silent' });
      assert.equal(s3.ok, true);
      assert.equal(s3.updateAvailable, true);
      assert.equal(s3.latestVersion, '0.4.0');
      assert.equal(fetchCalls, 4); // HEAD -> GET

      // Switch to auto mode: notifyClientAttached respects 5m cooldown
      cfg = normalizeConfig({ ...DEFAULT_CONFIG, updates: { mode: 'auto' } });
      coord.reschedule();
      nowMs += 60_000; // only 1m since last check (< 5m)
      coord.notifyClientAttached();
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(fetchCalls, 4);

      // Advance past 5m cooldown -> notifyClientAttached triggers auto check after settle delay
      nowMs += 250_000;
      remoteTag = '0.5.0';
      coord.notifyClientAttached();
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(coord.getSnapshot()?.latestVersion, '0.5.0');
      assert.ok(fetchCalls >= 6);
    } finally {
      coord.stop();
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
