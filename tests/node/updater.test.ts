import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import zlib from 'node:zlib';
import {
  buildManifestFromDir,
  deployFromDirectory,
  readManifest,
  sha256Buffer,
  verifyDirectoryIntegrity,
  writeManifest,
  type AppManifest,
} from '../../src/node/system/manifest.ts';
import { resolvePaths } from '../../src/node/core/paths.ts';
import {
  applyReleaseUpdate,
  buildReleaseArchiveFileName,
  buildReleaseAssetUrl,
  checkForUpdate,
  computeNextAutoCheckDelayMs,
  createUpdateCoordinator,
  extractBundleFilesFromTarGz,
  extractReleaseTagVersionFromLocation,
  readUpdateState,
  toUpdateStatusSnapshot,
  writeUpdateState,
  type FetchLike,
  type PersistedUpdateState,
} from '../../src/node/system/updater.ts';
import { DEFAULT_CONFIG, normalizeConfig } from '../../src/shared/core/config.ts';
import { APP_BUNDLE_FILES, type AppBundleFileName } from '../../src/shared/core/meta.ts';
import {
  formatUpdateBytes,
  formatUpdateErrorMessage,
  RPC_DEFAULT_TIMEOUT_MS,
  RPC_UPDATE_PROGRESS_EVENT_CALLBACK,
  type UpdateProgressSnapshot,
  type UpdateStatusSnapshot,
} from '../../src/shared/core/rpc.ts';
import {
  getLatestUpdateProgress,
  mountRpc,
  subscribeUpdateProgress,
} from '../../src/runtime/host/rpc.ts';
import { renderCardHtml } from '../../src/runtime/features/toolbar/render.ts';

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
    // Archive is tried first; HTTP 404 falls back cleanly to individual bundle files.
    const assetUrls = fetchedUrls.filter((u) => !u.endsWith('/manifest.json'));
    assert.equal(assetUrls.length, 1 + APP_BUNDLE_FILES.length);
    assert.match(assetUrls[0], /\/releases\/download\/v0\.2\.0\/antigravity-helper-v0\.2\.0\.tar\.gz$/);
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
      const fileName = APP_BUNDLE_FILES.find((f) => url.endsWith(`/${f}`));
      if (!fileName) {
        return { ok: false, status: 404, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) };
      }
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

function buildUstarTarGz(entries: Array<{ name: string; content: Buffer }>): Buffer {
  const chunks: Buffer[] = [];
  for (const entry of entries) {
    const header = Buffer.alloc(512, 0);
    header.write(entry.name, 0, Math.min(entry.name.length, 100), 'utf8');
    header.write('0000644\0', 100, 8, 'ascii');
    header.write('0000000\0', 108, 8, 'ascii');
    header.write('0000000\0', 116, 8, 'ascii');
    header.write(`${entry.content.byteLength.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
    header.write('00000000000\0', 136, 12, 'ascii');
    header.fill(0x20, 148, 156);
    header.write('0', 156, 1, 'ascii');
    header.write('ustar\0', 257, 6, 'ascii');
    header.write('00', 263, 2, 'ascii');

    let checksum = 0;
    for (let i = 0; i < 512; i += 1) checksum += header[i];
    header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');

    chunks.push(header);
    chunks.push(entry.content);
    const rem = entry.content.byteLength % 512;
    if (rem !== 0) {
      chunks.push(Buffer.alloc(512 - rem, 0));
    }
  }
  chunks.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(chunks));
}

test('applyReleaseUpdate prefers single tar.gz archive, verifies SHA-256, and fails fast on timeout', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-updater-archive-test-'));
  try {
    const baseDir = path.join(root, '.antigravity-helper');
    const paths = resolvePaths(undefined, { homeDir: root, baseDir, platform: 'darwin' });

    const srcV1 = path.join(root, 'src-v1');
    createFakeBundleDir(srcV1, '0.1.0', 'v1');
    deployFromDirectory(srcV1, paths.runtimeDir, paths.backupDir);

    // Real system tar -czf archive compatibility (mirrors scripts/pack.mjs)
    const srcV2 = path.join(root, 'src-v2');
    const v2Manifest = createFakeBundleDir(srcV2, '0.2.0', 'v2-archive');
    const archivePath = path.join(root, buildReleaseArchiveFileName(v2Manifest));
    execFileSync('tar', ['-czf', archivePath, '-C', srcV2, 'manifest.json', ...APP_BUNDLE_FILES]);
    const v2TarGz = fs.readFileSync(archivePath);

    const fetchedUrls: string[] = [];
    const mockFetchArchive: FetchLike = async (input) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url.endsWith('/manifest.json')) {
        return {
          ok: true,
          status: 200,
          json: async () => v2Manifest,
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      if (url.endsWith('/antigravity-helper-v0.2.0.tar.gz')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({}),
          arrayBuffer: async () => toArrayBuffer(v2TarGz),
        };
      }
      throw new Error(`Unexpected fallback fetch when archive succeeded: ${url}`);
    };

    const res = await applyReleaseUpdate({
      paths,
      fetchImpl: mockFetchArchive,
      nodeVersion: '22.13.0',
    });
    assert.equal(res.ok, true);
    assert.equal(res.applied, true);
    assert.equal(res.version, '0.2.0');
    assert.equal(fetchedUrls.length, 2);
    assert.equal(readManifest(paths.runtimeDir)?.version, '0.2.0');
    assert.equal(verifyDirectoryIntegrity(paths.runtimeDir).ok, true);

    // Tampered file (same byte length, altered content) inside tar.gz must be rejected by SHA-256 check
    const v3 = makeFakePayload('0.3.0', 'v3-good');
    const tamperedRuntime = Buffer.from(v3.buffers['runtime.bundle.js']);
    tamperedRuntime[0] = tamperedRuntime[0] === 0x2f ? 0x58 : 0x2f;
    const tamperedTarGz = buildUstarTarGz([
      ...APP_BUNDLE_FILES.map((name) => ({
        name: `./${name}`,
        content: name === 'runtime.bundle.js' ? tamperedRuntime : v3.buffers[name],
      })),
      { name: '../evil.txt', content: Buffer.from('ignored', 'utf8') },
    ]);
    const tamperedRes = await applyReleaseUpdate({
      paths,
      nodeVersion: '22.13.0',
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith('/manifest.json')) {
          return { ok: true, status: 200, json: async () => v3.manifest, arrayBuffer: async () => new ArrayBuffer(0) };
        }
        return { ok: true, status: 200, json: async () => ({}), arrayBuffer: async () => toArrayBuffer(tamperedTarGz) };
      },
    });
    assert.equal(tamperedRes.ok, false);
    assert.match(tamperedRes.error || '', /SHA-256 mismatch/i);
    assert.equal(readManifest(paths.runtimeDir)?.version, '0.2.0');

    // Missing required file inside tar.gz throws clearly
    const incompleteTarGz = buildUstarTarGz([{ name: 'cli.mjs', content: Buffer.from('only-cli') }]);
    assert.throws(() => extractBundleFilesFromTarGz(incompleteTarGz), /missing required file/i);

    // Timeout on archive download fails fast with actionable message and does not fall back to 4 files
    let timeoutFetches = 0;
    const timeoutRes = await applyReleaseUpdate({
      paths,
      nodeVersion: '22.13.0',
      timeoutMs: 60_000,
      fetchImpl: async (input) => {
        timeoutFetches += 1;
        const url = String(input);
        if (url.endsWith('/manifest.json')) {
          return { ok: true, status: 200, json: async () => v3.manifest, arrayBuffer: async () => new ArrayBuffer(0) };
        }
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      },
    });
    assert.equal(timeoutRes.ok, false);
    assert.equal(timeoutFetches, 2);
    assert.match(timeoutRes.error || '', /timed out after 60s while downloading antigravity-helper-v0\.3\.0\.tar\.gz/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('formatUpdateErrorMessage translates timeout and network errors cleanly while preserving specific failures', () => {
  assert.ok(RPC_DEFAULT_TIMEOUT_MS['update.apply'] >= 90_000);
  assert.ok(RPC_DEFAULT_TIMEOUT_MS['update.check'] >= 20_000);

  assert.match(
    formatUpdateErrorMessage('The operation was aborted due to timeout', 'zh', 'apply'),
    /下载更新包超时/
  );
  assert.match(
    formatUpdateErrorMessage('Request timed out after 60s while downloading antigravity-helper-v0.10.1.tar.gz.', 'zh', 'apply'),
    /下载更新包超时/
  );
  assert.match(
    formatUpdateErrorMessage('Daemon RPC timeout (90000ms): update.apply', 'en', 'apply'),
    /Downloading update package timed out/
  );
  assert.match(
    formatUpdateErrorMessage('The operation was aborted due to timeout', 'zh', 'check'),
    /检查更新超时/
  );
  assert.match(
    formatUpdateErrorMessage('fetch failed', 'zh', 'apply'),
    /无法连接到 GitHub Releases/
  );
  assert.equal(
    formatUpdateErrorMessage('SHA-256 mismatch for runtime.bundle.js', 'zh', 'apply'),
    'SHA-256 mismatch for runtime.bundle.js'
  );
  assert.equal(formatUpdateBytes(512), '512 B');
  assert.equal(formatUpdateBytes(648_192), '633 KB');
  assert.equal(formatUpdateBytes(1_572_864), '1.50 MB');
});

test('applyReleaseUpdate streams tar.gz download progress, maps verify/timeout errors, and renders toolbar progress bar', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-updater-progress-test-'));
  try {
    const baseDir = path.join(root, '.antigravity-helper');
    const paths = resolvePaths(undefined, { homeDir: root, baseDir, platform: 'darwin' });

    const srcV1 = path.join(root, 'src-v1');
    createFakeBundleDir(srcV1, '0.1.0', 'v1');
    deployFromDirectory(srcV1, paths.runtimeDir, paths.backupDir);

    const v2 = makeFakePayload('0.2.0', 'v2-stream-progress');
    const v2TarGz = buildUstarTarGz(
      APP_BUNDLE_FILES.map((name) => ({ name, content: v2.buffers[name] }))
    );

    // Split archive into 3 chunks to exercise ReadableStream byte-level progress
    const split1 = Math.floor(v2TarGz.byteLength / 3);
    const split2 = Math.floor((v2TarGz.byteLength * 2) / 3);
    const parts = [
      v2TarGz.subarray(0, split1),
      v2TarGz.subarray(split1, split2),
      v2TarGz.subarray(split2),
    ];

    const events: UpdateProgressSnapshot[] = [];
    const streamRes = await applyReleaseUpdate({
      paths,
      nodeVersion: '22.13.0',
      onProgress: (p) => events.push({ ...p }),
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith('/manifest.json')) {
          return {
            ok: true,
            status: 200,
            json: async () => v2.manifest,
            arrayBuffer: async () => new ArrayBuffer(0),
          };
        }
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            for (const part of parts) {
              controller.enqueue(new Uint8Array(part));
            }
            controller.close();
          },
        });
        return {
          ok: true,
          status: 200,
          headers: {
            get: (k) => (k.toLowerCase() === 'content-length' ? String(v2TarGz.byteLength) : null),
          },
          body: stream,
          json: async () => ({}),
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      },
    });
    assert.equal(streamRes.ok, true);
    assert.equal(streamRes.applied, true);

    const stages = events.map((e) => e.stage);
    assert.equal(stages[0], 'manifest');
    assert.ok(stages.includes('downloading'));
    assert.ok(stages.includes('verifying'));
    assert.ok(stages.includes('deploying'));
    assert.equal(stages.at(-1), 'done');

    const finalDownload = [...events].reverse().find((e) => e.stage === 'downloading');
    assert.ok(finalDownload);
    assert.equal(finalDownload.receivedBytes, v2TarGz.byteLength);
    assert.equal(finalDownload.totalBytes, v2TarGz.byteLength);
    assert.equal(finalDownload.downloadPct, 100);
    assert.equal(finalDownload.assetName, 'antigravity-helper-v0.2.0.tar.gz');

    // Verify tampered archive reports error on stepIndex 2 (Extract & verify)
    const v3 = makeFakePayload('0.3.0', 'v3-verify-err');
    const badRuntime = Buffer.from(v3.buffers['runtime.bundle.js']);
    badRuntime[0] = badRuntime[0] === 0x2f ? 0x58 : 0x2f;
    const badTarGz = buildUstarTarGz(
      APP_BUNDLE_FILES.map((name) => ({
        name,
        content: name === 'runtime.bundle.js' ? badRuntime : v3.buffers[name],
      }))
    );
    const errEvents: UpdateProgressSnapshot[] = [];
    const badRes = await applyReleaseUpdate({
      paths,
      nodeVersion: '22.13.0',
      onProgress: (p) => errEvents.push({ ...p }),
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith('/manifest.json')) {
          return { ok: true, status: 200, json: async () => v3.manifest, arrayBuffer: async () => new ArrayBuffer(0) };
        }
        return { ok: true, status: 200, json: async () => ({}), arrayBuffer: async () => toArrayBuffer(badTarGz) };
      },
    });
    assert.equal(badRes.ok, false);
    const lastErrEvent = errEvents.at(-1);
    assert.equal(lastErrEvent?.stage, 'error');
    assert.equal(lastErrEvent?.stepIndex, 2);

    // Verify RPC progress event broadcast -> subscribeUpdateProgress client state
    const disposeRpc = mountRpc();
    try {
      const received: Array<UpdateProgressSnapshot | null> = [];
      const unsub = subscribeUpdateProgress((p) => received.push(p));
      const pushFn = (globalThis as Record<string, unknown>)[
        RPC_UPDATE_PROGRESS_EVENT_CALLBACK
      ] as ((p: UpdateProgressSnapshot | null) => void) | undefined;
      assert.equal(typeof pushFn, 'function');
      pushFn?.(finalDownload);
      assert.equal(received.length, 1);
      assert.equal(getLatestUpdateProgress()?.downloadPct, 100);
      unsub();
    } finally {
      disposeRpc();
      assert.equal(getLatestUpdateProgress(), null);
    }

    // Verify toolbar card renders bottom 2px progress line & localized download readout
    const pendingStatus: UpdateStatusSnapshot = {
      currentVersion: '0.9.4',
      latestVersion: '0.10.2',
      updateAvailable: true,
      hashChanged: true,
      releaseUrl: 'https://github.com/YoYoSenRan/antigravity-helper/releases/tag/v0.10.2',
      checkedAt: Date.now(),
      dismissedVersion: null,
    };
    const downloadingCard = renderCardHtml(
      [],
      0,
      '',
      null,
      { ...DEFAULT_CONFIG, i18n: { ...DEFAULT_CONFIG.i18n, enabled: true } },
      0,
      Date.now(),
      'idle',
      [],
      [],
      new Map(),
      pendingStatus,
      {
        phase: 'applying',
        progress: {
          stage: 'downloading',
          stepIndex: 1,
          targetVersion: '0.10.2',
          assetName: 'antigravity-helper-v0.10.2.tar.gz',
          barPct: 57,
          downloadPct: 68,
          receivedBytes: 428 * 1024,
          totalBytes: 633 * 1024,
          updatedAt: Date.now(),
        },
      },
      true
    );
    assert.match(downloadingCard, /data-agt-toolbar-update-progress="true"/);
    assert.match(downloadingCard, /下载 v0\.10\.2（68%）/);
    assert.match(downloadingCard, /428 KB \/ 633 KB/);
    assert.match(downloadingCard, /width:57%/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
