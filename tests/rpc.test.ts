import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { dispatchRpcPayload } from '../src/node/bridge.ts';
import { ensureConfigFile, loadConfig } from '../src/node/store.ts';
import {
  buildManifestFromDir,
  deployFromDirectory,
  sha256Buffer,
  writeManifest,
  type AppManifest,
} from '../src/node/manifest.ts';
import { resolvePaths } from '../src/node/paths.ts';
import { createDaemonRpcHandlers } from '../src/node/runner.ts';
import { createUpdateCoordinator, type FetchLike } from '../src/node/updater.ts';
import {
  callDaemon,
  getLatestUpdateStatus,
  isDaemonRpcAvailable,
  mountRpc,
  subscribeUpdateStatus,
} from '../src/runtime/host/rpc.ts';
import { APP_BUNDLE_FILES, type AppBundleFileName } from '../src/shared/meta.ts';
import { DEFAULT_CONFIG, type ThemeConfig } from '../src/shared/config.ts';
import {
  hasPendingUpdate,
  mergeConfigPatch,
  parseRpcRequest,
  RPC_RECV_CALLBACK,
  RPC_SEND_BINDING,
  RPC_UPDATE_EVENT_CALLBACK,
  shouldShowToolbarUpdateNotice,
  type RpcResponseEnvelope,
  type UpdateStatusSnapshot,
} from '../src/shared/rpc.ts';

function toArrayBuffer(buf: Buffer): ArrayBuffer {
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return copy.buffer;
}

function makeFakeRelease(version: string, marker: string): {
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

test('parseRpcRequest validates JSON envelope, id, and method whitelist', () => {
  assert.deepEqual(parseRpcRequest(JSON.stringify({ id: 1, method: 'config.get' })), {
    id: 1,
    method: 'config.get',
    params: undefined,
  });
  assert.equal(parseRpcRequest('not-json'), null);
  assert.equal(parseRpcRequest(JSON.stringify({ id: 0, method: 'config.get' })), null);
  assert.equal(parseRpcRequest(JSON.stringify({ id: 2, method: 'shell.exec' })), null);
});

test('mergeConfigPatch updates nested keys cleanly without clobbering siblings or allowing unsafe values', () => {
  const base: ThemeConfig = structuredClone(DEFAULT_CONFIG);
  const next = mergeConfigPatch(base, {
    i18n: { enabled: true },
    toolbar: { actions: false },
    theme: { mode: 'DARK' },
    cdp: { fallbackPort: -5 },
  });

  assert.equal(next.i18n.enabled, true);
  assert.equal(next.toolbar.actions, false);
  assert.equal(next.toolbar.quota, true);
  assert.equal(next.theme.mode, 'dark');
  assert.equal(next.cdp.fallbackPort, 9222);
  assert.equal(next.menu.enabled, true);
});

test('callDaemon round-trips config, update, and rollback through dispatchRpcPayload and cleans up properly', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-rpc-test-'));
  const g = globalThis as Record<string, unknown>;
  let disposeRpc: (() => void) | null = null;

  try {
    const baseDir = path.join(root, '.antigravity-theme');
    const paths = resolvePaths(undefined, { homeDir: root, baseDir, platform: 'darwin' });
    let activeConfig = ensureConfigFile(paths.configFile);

    const srcV1 = path.join(root, 'src-v1');
    fs.mkdirSync(srcV1, { recursive: true });
    for (const name of APP_BUNDLE_FILES) {
      fs.writeFileSync(path.join(srcV1, name), `// ${name} v0.1.0\n`, 'utf8');
    }
    writeManifest(srcV1, buildManifestFromDir(srcV1, { version: '0.1.0' }));
    deployFromDirectory(srcV1, paths.runtimeDir, paths.backupDir);

    const v2 = makeFakeRelease('0.2.0', 'rpc-upgrade');
    const mockFetch: FetchLike = async (input) => {
      const url = String(input);
      if (url.endsWith('/manifest.json')) {
        return {
          ok: true,
          status: 200,
          json: async () => v2.manifest,
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      const fileName = APP_BUNDLE_FILES.find((f) => url.endsWith(`/${f}`))!;
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
        arrayBuffer: async () => toArrayBuffer(v2.buffers[fileName]),
      };
    };

    let restartRequestedCount = 0;
    const pushedEvents: Array<UpdateStatusSnapshot | null> = [];
    const coordinator = createUpdateCoordinator({
      getConfig: () => activeConfig,
      getPaths: () => paths,
      fetchImpl: mockFetch,
      onStatusChanged: (st) => {
        const pushFn = g[RPC_UPDATE_EVENT_CALLBACK] as
          | ((status: UpdateStatusSnapshot | null) => void)
          | undefined;
        pushFn?.(st);
      },
    });
    const handlers = createDaemonRpcHandlers({
      distDir: srcV1,
      getConfig: () => activeConfig,
      getPaths: () => paths,
      updateCoordinator: coordinator,
      onConfigUpdated: (next) => {
        activeConfig = next;
      },
      scheduleServiceRestart: () => {
        restartRequestedCount += 1;
        return true;
      },
      fetchImpl: mockFetch,
    });

    // Unavailable before binding is attached
    assert.equal(isDaemonRpcAvailable(), false);
    await assert.rejects(() => callDaemon('config.get'), /unavailable/);

    // Wire simulated CDP Runtime.addBinding -> Runtime.evaluate response loop
    disposeRpc = mountRpc();
    const unsub = subscribeUpdateStatus((st) => pushedEvents.push(st));
    g[RPC_SEND_BINDING] = (rawPayload: string) => {
      void dispatchRpcPayload(rawPayload, handlers).then((envelope) => {
        if (!envelope) return;
        const recv = g[RPC_RECV_CALLBACK] as ((res: RpcResponseEnvelope) => void) | undefined;
        recv?.(envelope);
      });
    };
    assert.equal(isDaemonRpcAvailable(), true);

    // 1. config.get
    const state = await callDaemon('config.get');
    assert.equal(state.version, '0.1.0');
    assert.equal(state.backupVersion, null);
    assert.equal(state.config.i18n.enabled, false);
    assert.equal(state.updateStatus, null);

    // 2. config.update persists to disk and updates in-memory state
    const updated = await callDaemon('config.update', {
      i18n: { enabled: true },
      theme: { mode: 'dark' },
      updates: { checkInterval: '6h' },
    });
    assert.equal(updated.config.i18n.enabled, true);
    assert.equal(updated.config.theme.mode, 'dark');
    assert.equal(updated.config.updates.checkInterval, '6h');
    assert.equal(loadConfig(paths.configFile).updates.checkInterval, '6h');

    // 3. update.check + update.dismiss + update.apply
    const checkRes = await callDaemon('update.check', undefined);
    assert.equal(checkRes.ok, true);
    assert.equal(checkRes.latestVersion, '0.2.0');
    assert.equal(checkRes.updateAvailable, true);
    assert.equal(hasPendingUpdate(getLatestUpdateStatus()), true);
    assert.equal(shouldShowToolbarUpdateNotice(getLatestUpdateStatus()), true);

    const dismissRes = await callDaemon('update.dismiss', { version: '0.2.0' });
    assert.equal(dismissRes.updateStatus?.dismissedVersion, '0.2.0');
    assert.equal(hasPendingUpdate(dismissRes.updateStatus), true);
    assert.equal(shouldShowToolbarUpdateNotice(dismissRes.updateStatus), false);

    const applyRes = await callDaemon('update.apply', undefined);
    assert.equal(applyRes.ok, true);
    assert.equal(applyRes.applied, true);
    assert.equal(applyRes.version, '0.2.0');
    assert.equal(applyRes.backupCreated, true);
    assert.equal(applyRes.restarting, true);
    assert.equal(restartRequestedCount, 1);
    assert.equal(hasPendingUpdate(getLatestUpdateStatus()), false);

    // 4. update.rollback
    const rbRes = await callDaemon('update.rollback');
    assert.equal(rbRes.ok, true);
    assert.equal(rbRes.restoredVersion, '0.1.0');
    assert.equal(rbRes.restarting, true);
    assert.equal(restartRequestedCount, 2);
    assert.ok(pushedEvents.length >= 3);
    unsub();
    coordinator.stop();

    // 5. Unsupported method returns error envelope instead of throwing
    const invalidRes = await dispatchRpcPayload(
      JSON.stringify({ id: 99, method: 'unknown.method' }),
      handlers
    );
    assert.deepEqual(invalidRes, {
      id: 99,
      ok: false,
      error: 'Invalid or unsupported RPC request',
    });

    // 6. Timeout rejects and cleans pending map
    g[RPC_SEND_BINDING] = () => {
      // Simulate unresponsive daemon
    };
    await assert.rejects(() => callDaemon('config.get', undefined, 30), /timeout/);

    // 7. Dispose aborts in-flight calls and removes global receiver
    const inflight = callDaemon('config.get', undefined, 5000);
    disposeRpc();
    disposeRpc = null;
    await assert.rejects(() => inflight, /disposed/);
    assert.equal(g[RPC_RECV_CALLBACK], undefined);
    assert.equal(g[RPC_UPDATE_EVENT_CALLBACK], undefined);
  } finally {
    disposeRpc?.();
    delete g[RPC_SEND_BINDING];
    delete g[RPC_RECV_CALLBACK];
    delete g[RPC_UPDATE_EVENT_CALLBACK];
    fs.rmSync(root, { recursive: true, force: true });
  }
});
