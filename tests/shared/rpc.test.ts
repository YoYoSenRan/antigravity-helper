import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createRpcPayloadReassembler,
  dispatchRpcPayload,
  ensureTargetRpcBinding,
  jsonQuoteStringChunked,
  probeTargetRpcState,
} from '../../src/node/core/bridge.ts';
import { ensureConfigFile, loadConfig } from '../../src/node/core/store.ts';
import {
  buildManifestFromDir,
  deployFromDirectory,
  sha256Buffer,
  writeManifest,
  type AppManifest,
} from '../../src/node/system/manifest.ts';
import { resolvePaths } from '../../src/node/core/paths.ts';
import { createDaemonRpcHandlers } from '../../src/node/core/runner.ts';
import { createUsageStore } from '../../src/node/usage/store.ts';
import { createUpdateCoordinator, type FetchLike } from '../../src/node/system/updater.ts';
import {
  callDaemon,
  getLatestUpdateStatus,
  isDaemonRpcAvailable,
  mountRpc,
  subscribeUpdateStatus,
} from '../../src/runtime/host/rpc.ts';
import { APP_BUNDLE_FILES, type AppBundleFileName } from '../../src/shared/core/meta.ts';
import { DEFAULT_CONFIG, type ThemeConfig } from '../../src/shared/core/config.ts';
import {
  hasPendingUpdate,
  mergeConfigPatch,
  parseRpcRequest,
  RPC_MAX_BINDING_CHUNK_CHARS,
  RPC_MAX_RESPONSE_CHUNK_CHARS,
  RPC_RECV_CALLBACK,
  RPC_SEND_BINDING,
  RPC_UPDATE_EVENT_CALLBACK,
  shouldShowToolbarUpdateNotice,
  type RpcChunkEnvelope,
  type RpcResponseEnvelope,
  type UpdateStatusSnapshot,
} from '../../src/shared/core/rpc.ts';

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
      name: 'antigravity-helper',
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
    updates: { mode: 'manual' },
    cdp: { fallbackPort: -5 },
  });

  assert.equal(next.i18n.enabled, true);
  assert.equal(next.toolbar.actions, false);
  assert.equal(next.toolbar.quota, true);
  assert.equal(next.updates.mode, 'manual');
  assert.equal(next.cdp.fallbackPort, 9222);
  assert.equal(next.menu.enabled, true);
});

test('callDaemon round-trips config, update, and rollback through dispatchRpcPayload and cleans up properly', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-rpc-test-'));
  const usageStore = createUsageStore();
  const g = globalThis as Record<string, unknown>;
  let disposeRpc: (() => void) | null = null;

  try {
    const baseDir = path.join(root, '.antigravity-helper');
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
      const fileName = APP_BUNDLE_FILES.find((f) => url.endsWith(`/${f}`));
      if (!fileName) {
        return {
          ok: false,
          status: 404,
          json: async () => ({}),
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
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
      usageStore,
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
    assert.equal(state.config.i18n.enabled, true);
    assert.equal(state.updateStatus, null);

    // 2. config.update persists to disk and updates in-memory state
    const updated = await callDaemon('config.update', {
      i18n: { enabled: false },
      updates: { mode: 'manual' },
    });
    assert.equal(updated.config.i18n.enabled, false);
    assert.equal(updated.config.updates.mode, 'manual');
    assert.equal(loadConfig(paths.configFile).updates.mode, 'manual');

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

    // 4b. telemetry.get round-trip (missing DB returns ok with null snapshot)
    const telRes = await callDaemon('telemetry.get', {
      cascadeId: '97a891b8-dec1-449a-ad48-0c20045ae822',
    });
    assert.equal(telRes.ok, true);
    assert.equal(telRes.snapshot, null);

    // 4c. telemetry.quotaUsage round-trip (empty directory returns ok with zeroed buckets)
    const nowMs = Date.now();
    const quRes = await callDaemon('telemetry.quotaUsage', {
      windows: [
        { key: 'gemini:gemini:5h', pool: 'gemini', startMs: nowMs - 3600_000, endMs: nowMs },
      ],
    });
    assert.equal(quRes.ok, true);
    assert.equal(quRes.snapshot?.buckets['gemini:gemini:5h']?.requestCount, 0);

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

    // 8. One-shot boot (rpcAvailable=false) clears any zombie binding left by a prior daemon
    g[RPC_SEND_BINDING] = () => {};
    disposeRpc = mountRpc(null, null, false);
    assert.equal(isDaemonRpcAvailable(), false);
    assert.equal(g[RPC_SEND_BINDING], undefined);
    disposeRpc();
    disposeRpc = null;
  } finally {
    disposeRpc?.();
    usageStore.close();
    delete g[RPC_SEND_BINDING];
    delete g[RPC_RECV_CALLBACK];
    delete g[RPC_UPDATE_EVENT_CALLBACK];
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('chunked RPC transport splits payloads above 512 KB and reassembles cleanly', async () => {
  const g = globalThis as Record<string, unknown>;
  const reassembler = createRpcPayloadReassembler();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-rpc-chunk-'));
  let disposeRpc: (() => void) | null = null;
  try {
    const paths = resolvePaths(undefined, {
      homeDir: root,
      baseDir: path.join(root, '.antigravity-helper'),
      platform: 'darwin',
    });
    let activeConfig: ThemeConfig = ensureConfigFile(paths.configFile);
    const handlers = createDaemonRpcHandlers({
      distDir: root,
      getConfig: () => activeConfig,
      getPaths: () => paths,
      onConfigUpdated: (next) => {
        activeConfig = next;
      },
      onWallpaperUpdated: (next) => {
        activeConfig = next;
      },
    });

    disposeRpc = mountRpc(null, null, true);
    const sentFrames: string[] = [];
    g[RPC_SEND_BINDING] = (rawPayload: string) => {
      sentFrames.push(rawPayload);
      const assembled = reassembler.push(rawPayload);
      if (assembled.status === 'complete') {
        void dispatchRpcPayload(assembled.payload, handlers).then((envelope) => {
          if (!envelope) return;
          const recv = g[RPC_RECV_CALLBACK] as ((res: RpcResponseEnvelope) => void) | undefined;
          recv?.(envelope);
        });
      }
    };

    // Build a >1.2 MB valid PNG buffer (PNG magic header + padded payload -> ~1.6 MB base64 -> 4 chunks)
    const bigPng = Buffer.alloc(1_200_000, 0x42);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bigPng, 0);
    const res = await callDaemon('wallpaper.upload', {
      filename: 'huge.png',
      mimeType: 'image/png',
      width: 2560,
      height: 1440,
      base64: bigPng.toString('base64'),
    });
    assert.equal(res.ok, true);
    assert.ok(sentFrames.length >= 3, `expected >=3 chunks, got ${sentFrames.length}`);
    for (const frame of sentFrames) {
      assert.ok(frame.length <= RPC_MAX_BINDING_CHUNK_CHARS + 256);
    }

    // Reject malformed chunk total cleanly
    const bad = reassembler.push(
      JSON.stringify({ __agtChunk: true, id: 77, seq: 0, total: 999, data: 'x' })
    );
    assert.equal(bad.status, 'invalid');
  } finally {
    disposeRpc?.();
    delete g[RPC_SEND_BINDING];
    delete g[RPC_RECV_CALLBACK];
    delete g[RPC_UPDATE_EVENT_CALLBACK];
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('ensureTargetRpcBinding heals deleted bindings via removeBinding before addBinding', async () => {
  const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  let bindingInstalled = true;

  const mockSend = async (method: string, params?: Record<string, unknown>) => {
    calls.push({ method, params });
    if (method === 'Runtime.evaluate') {
      return {
        result: {
          result: {
            value: { hasSend: bindingInstalled, rpcAvailable: bindingInstalled },
          },
        },
      };
    }
    if (method === 'Runtime.removeBinding') {
      bindingInstalled = false;
      return { result: {} };
    }
    if (method === 'Runtime.addBinding') {
      bindingInstalled = true;
      return { result: {} };
    }
    return { result: {} };
  };

  // 1. Healthy binding skips rebind completely
  const noopRes = await ensureTargetRpcBinding(mockSend, { rebindIfMissing: true });
  assert.deepEqual(noopRes, { ok: true, rebound: false });
  assert.deepEqual(
    calls.map((c) => c.method),
    ['Runtime.evaluate']
  );

  // 2. Deleted binding triggers Runtime.enable -> removeBinding -> addBinding -> verify
  calls.length = 0;
  bindingInstalled = false;
  const healRes = await ensureTargetRpcBinding(mockSend, { rebindIfMissing: true });
  assert.deepEqual(healRes, { ok: true, rebound: true });
  assert.deepEqual(
    calls.map((c) => c.method),
    [
      'Runtime.evaluate',
      'Runtime.enable',
      'Runtime.removeBinding',
      'Runtime.addBinding',
      'Runtime.evaluate',
    ]
  );

  // 3. probeTargetRpcState returns structured health snapshot
  const probe = await probeTargetRpcState(mockSend);
  assert.deepEqual(probe, { hasSend: true, rpcAvailable: true });
});

test('createRpcPayloadReassembler bounds pending buckets and createDaemonRpcHandlers serializes update swaps', async () => {
  const reassembler = createRpcPayloadReassembler();
  const t0 = 1_700_000_000_000;

  // Fill all 8 allowed concurrent chunk buckets, then verify the 9th is rejected fail-fast.
  for (let id = 1; id <= 8; id += 1) {
    const res = reassembler.push(
      JSON.stringify({ __agtChunk: true, id, seq: 0, total: 2, data: `head-${id}` }),
      t0
    );
    assert.equal(res.status, 'pending');
  }
  const ninth = reassembler.push(
    JSON.stringify({ __agtChunk: true, id: 9, seq: 0, total: 2, data: 'head-9' }),
    t0
  );
  assert.equal(ninth.status, 'invalid');
  if (ninth.status === 'invalid') {
    assert.match(ninth.error, /Too many concurrent chunked RPC payloads/i);
  }

  // Advancing past CHUNK_STALE_MS on a non-chunk payload prunes stale buckets so new chunk streams succeed.
  const regular = reassembler.push(JSON.stringify({ id: 99, method: 'config.get' }), t0 + 35_000);
  assert.equal(regular.status, 'complete');
  const freshPart0 = reassembler.push(
    JSON.stringify({ __agtChunk: true, id: 10, seq: 0, total: 2, data: 'head-10' }),
    t0 + 35_001
  );
  assert.equal(freshPart0.status, 'pending');
  const freshPart1 = reassembler.push(
    JSON.stringify({ __agtChunk: true, id: 10, seq: 1, total: 2, data: '-tail-10' }),
    t0 + 35_002
  );
  assert.deepEqual(freshPart1, { status: 'complete', payload: 'head-10-tail-10' });

  // Concurrent update.apply / update.rollback must be rejected by the mutation lock and invoke swap hooks.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-rpc-mutex-'));
  try {
    const paths = resolvePaths(undefined, {
      homeDir: root,
      baseDir: path.join(root, '.antigravity-helper'),
      platform: 'darwin',
    });
    const activeConfig = ensureConfigFile(paths.configFile);
    const srcV1 = path.join(root, 'src-v1');
    fs.mkdirSync(srcV1, { recursive: true });
    for (const name of APP_BUNDLE_FILES) {
      fs.writeFileSync(path.join(srcV1, name), `// ${name} v0.1.0\n`, 'utf8');
    }
    writeManifest(srcV1, buildManifestFromDir(srcV1, { version: '0.1.0' }));
    deployFromDirectory(srcV1, paths.runtimeDir, paths.backupDir);

    const v2 = makeFakeRelease('0.2.0', 'mutex-test');
    let releaseFirstFetch = () => {};
    const gate = new Promise<void>((resolve) => {
      releaseFirstFetch = resolve;
    });
    const slowFetch: FetchLike = async (input) => {
      const url = String(input);
      if (url.endsWith('/manifest.json')) {
        await gate;
        return {
          ok: true,
          status: 200,
          json: async () => v2.manifest,
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      const fileName = APP_BUNDLE_FILES.find((f) => url.endsWith(`/${f}`));
      if (!fileName) {
        return {
          ok: false,
          status: 404,
          json: async () => ({}),
          arrayBuffer: async () => new ArrayBuffer(0),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
        arrayBuffer: async () => toArrayBuffer(v2.buffers[fileName]),
      };
    };

    const swapEvents: string[] = [];
    const handlers = createDaemonRpcHandlers({
      distDir: srcV1,
      getConfig: () => activeConfig,
      getPaths: () => paths,
      onConfigUpdated: () => {},
      fetchImpl: slowFetch,
      onBeforeRuntimeSwap: () => {
        swapEvents.push('before');
      },
      onAfterRuntimeSwap: () => {
        swapEvents.push('after');
      },
      scheduleServiceRestart: () => false,
    });

    const firstApply = handlers['update.apply']?.(undefined);
    const secondApply = await handlers['update.apply']?.(undefined);
    const concurrentRollback = await handlers['update.rollback']?.(undefined);
    assert.equal(secondApply?.ok, false);
    assert.match(secondApply?.error ?? '', /already in progress/i);
    assert.equal(concurrentRollback?.ok, false);
    assert.match(concurrentRollback?.error ?? '', /already in progress/i);

    releaseFirstFetch();
    const done = await firstApply;
    assert.equal(done?.ok, true);
    assert.deepEqual(swapEvents, ['before', 'after']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('jsonQuoteStringChunked matches JSON.stringify byte-for-byte including surrogate pairs on chunk boundaries', () => {
  // Place a surrogate-pair emoji (🐱 = \uD83D\uDC31) directly straddling chunk index 16.
  const tricky =
    'a'.repeat(15) +
    '🐱中文"quotes"\\backslash\n\r\t\u2028\u2029' +
    '✨'.repeat(20) +
    'b'.repeat(30);
  assert.equal(jsonQuoteStringChunked(tricky, 16), JSON.stringify(tricky));
  assert.equal(jsonQuoteStringChunked(tricky, 7), JSON.stringify(tricky));
  assert.equal(jsonQuoteStringChunked(tricky, 1024), JSON.stringify(tricky));
  assert.equal(JSON.parse(jsonQuoteStringChunked(tricky, 16)), tricky);
});

test('mountRpc reassembles chunked daemon responses and rejects malformed chunks cleanly', async () => {
  const g = globalThis as Record<string, unknown>;
  let disposeRpc: (() => void) | null = null;
  try {
    disposeRpc = mountRpc(null, null, true);

    // 1. Multi-chunk response exceeding RPC_MAX_RESPONSE_CHUNK_CHARS reassembles accurately.
    const bigBase64 = 'A'.repeat(RPC_MAX_RESPONSE_CHUNK_CHARS + 50_000);
    g[RPC_SEND_BINDING] = (rawPayload: string) => {
      const req = JSON.parse(rawPayload) as { id: number };
      const serialized = JSON.stringify({
        id: req.id,
        ok: true,
        data: { ok: true, hash: 'h1', mimeType: 'image/jpeg', base64: bigBase64 },
      } satisfies RpcResponseEnvelope);
      const recv = g[RPC_RECV_CALLBACK] as ((msg: RpcResponseEnvelope | RpcChunkEnvelope) => void);
      const chunkSize = 100_000;
      const total = Math.ceil(serialized.length / chunkSize);
      for (let seq = 0; seq < total; seq += 1) {
        recv({
          __agtChunk: true,
          id: req.id,
          seq,
          total,
          data: serialized.slice(seq * chunkSize, (seq + 1) * chunkSize),
        });
      }
    };

    const res = await callDaemon('wallpaper.getMedia', {});
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.hash, 'h1');
      assert.equal(res.base64, bigBase64);
    }

    // 2. Malformed chunk metadata rejects fail-fast instead of hanging until timeout.
    g[RPC_SEND_BINDING] = (rawPayload: string) => {
      const req = JSON.parse(rawPayload) as { id: number };
      const recv = g[RPC_RECV_CALLBACK] as ((msg: RpcResponseEnvelope | RpcChunkEnvelope) => void);
      recv({
        __agtChunk: true,
        id: req.id,
        seq: 0,
        total: 9999,
        data: 'bad',
      });
    };
    await assert.rejects(() => callDaemon('wallpaper.getMedia', {}, 2000), /Malformed chunked/i);
  } finally {
    disposeRpc?.();
    delete g[RPC_SEND_BINDING];
    delete g[RPC_RECV_CALLBACK];
  }
});

test('RPC reassembler drops trailing chunks after rejection and disposed mountRpc cannot hijack active receiver', async () => {
  const reassembler = createRpcPayloadReassembler();
  const hugeChunk = 'x'.repeat(256 * 1024);
  let sawInvalid = false;
  for (let seq = 0; seq < 120; seq += 1) {
    const res = reassembler.push(
      JSON.stringify({ __agtChunk: true, id: 777, seq, total: 120, data: hugeChunk })
    );
    if (res.status === 'invalid') {
      sawInvalid = true;
      break;
    }
  }
  assert.equal(sawInvalid, true);
  // Trailing chunk for already-rejected ID must NOT recreate a zombie bucket
  const trailing = reassembler.push(
    JSON.stringify({ __agtChunk: true, id: 777, seq: 119, total: 120, data: 'tail' })
  );
  assert.equal(trailing.status, 'invalid');

  const g = globalThis as Record<string, unknown>;
  let dispose1: (() => void) | null = null;
  let dispose2: (() => void) | null = null;
  try {
    const seenIds: number[] = [];
    g[RPC_SEND_BINDING] = (rawPayload: string) => {
      const req = JSON.parse(rawPayload) as { id: number };
      seenIds.push(req.id);
      const recv = g[RPC_RECV_CALLBACK] as ((msg: RpcResponseEnvelope) => void) | undefined;
      recv?.({ id: req.id, ok: true, data: { ok: true } });
    };

    dispose1 = mountRpc(null, null, true);
    await callDaemon('config.get');
    dispose1();
    dispose1 = null;

    // Calling callDaemon while disposed must reject AND must not overwrite a newer receiver
    const sentinelRecv = () => {};
    g[RPC_RECV_CALLBACK] = sentinelRecv;
    await assert.rejects(() => callDaemon('config.get'), /not mounted|disposed/i);
    assert.equal(g[RPC_RECV_CALLBACK], sentinelRecv);

    // Remounting keeps request IDs strictly monotonic across hot-reloads
    dispose2 = mountRpc(null, null, true);
    await callDaemon('config.get');
    assert.equal(seenIds.length, 2);
    assert.ok(seenIds[1]! > seenIds[0]!, `expected monotonic RPC ids, got ${seenIds.join(', ')}`);
  } finally {
    dispose1?.();
    dispose2?.();
    delete g[RPC_SEND_BINDING];
    delete g[RPC_RECV_CALLBACK];
  }
});
