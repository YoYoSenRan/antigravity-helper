import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import {
  MAX_MANIFEST_CHANGELOG_RELEASES,
  parseChangelogMarkdown,
} from '../src/shared/core/changelog.ts';
import { resolvePaths } from '../src/node/core/paths.ts';
import {
  acquireDevLease,
  isDevLeaseActive,
  releaseDevLease,
  waitForDevStandbyAck,
} from '../src/node/system/dev-lease.ts';
import { DAEMON_NODE_ARGS, isRunningProductionDaemon } from '../src/node/system/service.ts';
import { buildIndexedRuntimeBundle } from './runtime-bundler.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(rootDir, 'dist');
const daemonEntry = path.join(distDir, 'daemon.mjs');
const devBundleFiles = ['cli.mjs', 'daemon.mjs', 'runtime.bundle.js', 'styles.bundle.css'];
const paths = resolvePaths();

const existingDevLease = isDevLeaseActive(paths.devLeaseFile, {
  verifyCommand: true,
  cleanupStale: true,
});
if (existingDevLease && existingDevLease.pid !== process.pid) {
  console.error(
    `[dev] Another pnpm dev session is already active (PID ${existingDevLease.pid}); stop it before starting a new one.`
  );
  process.exit(1);
}

fs.mkdirSync(distDir, { recursive: true });

function writeDevManifest() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
    const files = {};
    for (const name of devBundleFiles) {
      const fullPath = path.join(distDir, name);
      if (!fs.existsSync(fullPath)) return;
      const buf = fs.readFileSync(fullPath);
      files[name] = {
        sha256: crypto.createHash('sha256').update(buf).digest('hex'),
        bytes: buf.byteLength,
      };
    }
    const changelogPath = path.join(rootDir, 'CHANGELOG.md');
    let changelog = [];
    if (fs.existsSync(changelogPath)) {
      const parsed = parseChangelogMarkdown(fs.readFileSync(changelogPath, 'utf8'));
      changelog = parsed.releases
        .filter((rel) => rel.sections.length > 0)
        .slice(0, MAX_MANIFEST_CHANGELOG_RELEASES);
    }
    const minNodeMatch = String(pkg.engines?.node || '22.13.0').match(/(\d+\.\d+\.\d+)/);
    const manifest = {
      name: pkg.name || 'antigravity-helper',
      version: pkg.version || '0.0.0',
      minNodeVersion: minNodeMatch ? minNodeMatch[1] : '22.13.0',
      files,
      ...(changelog.length > 0 ? { changelog } : {}),
    };
    fs.writeFileSync(
      path.join(distDir, 'manifest.json'),
      `${JSON.stringify(manifest, null, 2)}\n`,
      'utf8'
    );
  } catch {
    // Best-effort dev manifest refresh.
  }
}

function hashFileSafe(filePath) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
  } catch {
    return '';
  }
}

let shuttingDown = false;
let daemon = null;
let lastDaemonHash = '';
let restartChain = Promise.resolve();
let activeLease = null;
let daemonCtx = null;
let stylesCtx = null;
let runtimeWatchTimer = null;
const runtimeWatchers = [];
let changelogWatchTimer = null;
let changelogWatcher = null;

function releaseOwnLease() {
  if (!activeLease) return false;
  const token = activeLease.token;
  activeLease = null;
  return releaseDevLease(paths.devLeaseFile, token);
}

async function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  if (changelogWatchTimer) {
    clearTimeout(changelogWatchTimer);
    changelogWatchTimer = null;
  }
  if (runtimeWatchTimer) {
    clearTimeout(runtimeWatchTimer);
    runtimeWatchTimer = null;
  }
  for (const w of runtimeWatchers) {
    try {
      w.close();
    } catch {}
  }
  runtimeWatchers.length = 0;
  try {
    changelogWatcher?.close();
  } catch {}
  changelogWatcher = null;
  const activeDaemon = daemon;
  daemon = null;
  const prodRunningAtShutdown = isRunningProductionDaemon(paths.pidFile, process.pid).running;
  // When no production daemon is waiting in standby, release the lease before stopping the dev
  // child so it cleans up injected page UI instead of preserving DOM for a handoff.
  if (!prodRunningAtShutdown) {
    releaseOwnLease();
  }
  await Promise.all([
    daemonCtx?.dispose().catch(() => {}),
    stylesCtx?.dispose().catch(() => {}),
    stopChildDaemon(activeDaemon),
  ]);
  if (prodRunningAtShutdown && releaseOwnLease()) {
    console.log('[dev] Released dev lease; production daemon will resume automatically.');
  }
  process.exit(exitCode);
}

process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));
process.on('SIGHUP', () => void shutdown(0));

function stopChildDaemon(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      resolve();
    };
    child.once('exit', finish);
    try {
      child.kill('SIGINT');
    } catch {
      finish();
      return;
    }
    const killTimer = setTimeout(() => {
      if (!settled) {
        try {
          child.kill('SIGKILL');
        } catch {}
        finish();
      }
    }, 3000);
  });
}

function spawnDaemonProcess() {
  const child = spawn(process.execPath, [...DAEMON_NODE_ARGS, daemonEntry, '--dev'], {
    stdio: 'inherit',
  });
  daemon = child;
  child.on('exit', (code, signal) => {
    // Ignore exits from an older daemon replaced by a rebuild restart.
    if (daemon !== child || shuttingDown) return;
    daemon = null;
    const detail = signal ? `signal=${signal}` : `code=${code ?? 0}`;
    console.log(
      `[dev] daemon exited unexpectedly (${detail}); another daemon/install command may have replaced it.`
    );
    void shutdown(code ?? 0);
  });
  return child;
}

function scheduleDaemonRestart() {
  restartChain = restartChain
    .then(async () => {
      if (shuttingDown) return;
      const prev = daemon;
      daemon = null;
      await stopChildDaemon(prev);
      if (shuttingDown) return;
      spawnDaemonProcess();
    })
    .catch((err) => {
      console.error('[dev] failed to restart daemon:', err instanceof Error ? err.message : String(err));
    });
}

// Build cli.mjs once at startup so CLI commands stay current.
await esbuild.build({
  entryPoints: [path.join(rootDir, 'src', 'cli', 'index.ts')],
  outfile: path.join(distDir, 'cli.mjs'),
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  packages: 'external',
  banner: { js: '#!/usr/bin/env node' },
});

const petAtlasPath = path.join(rootDir, 'assets', 'pet', 'pet-atlas.webp');
const petAtlasBase64 = fs.existsSync(petAtlasPath)
  ? fs.readFileSync(petAtlasPath).toString('base64')
  : '';

daemonCtx = await esbuild.context({
  entryPoints: [path.join(rootDir, 'src', 'node', 'index.ts')],
  outfile: daemonEntry,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  packages: 'external',
  define: {
    __AGT_PET_ATLAS_B64__: JSON.stringify(petAtlasBase64),
  },
  logLevel: 'info',
  plugins: [
    {
      name: 'agt-dev-daemon-restart',
      setup(build) {
        build.onEnd((result) => {
          if (result.errors.length > 0 || shuttingDown) return;
          const nextHash = hashFileSafe(daemonEntry);
          if (!nextHash) return;
          if (!lastDaemonHash) {
            lastDaemonHash = nextHash;
            return;
          }
          if (nextHash !== lastDaemonHash) {
            lastDaemonHash = nextHash;
            console.log('[dev] daemon.mjs updated; restarting background daemon...');
            scheduleDaemonRestart();
          }
        });
      },
    },
  ],
});

const runtimeOutfile = path.join(distDir, 'runtime.bundle.js');
const rebuildDevRuntime = async () => {
  await buildIndexedRuntimeBundle({
    rootDir,
    outfile: runtimeOutfile,
    minify: true,
    logLevel: 'warning',
  });
};

stylesCtx = await esbuild.context({
  entryPoints: [path.join(rootDir, 'src', 'styles', 'index.css')],
  outfile: path.join(distDir, 'styles.bundle.css'),
  bundle: true,
  minify: true,
  logLevel: 'info',
});

await Promise.all([daemonCtx.rebuild(), rebuildDevRuntime(), stylesCtx.rebuild()]);
if (shuttingDown) {
  process.exit(0);
}
writeDevManifest();
lastDaemonHash = hashFileSafe(daemonEntry);

const leaseResult = acquireDevLease(paths.devLeaseFile, {
  pid: process.pid,
  cwd: rootDir,
});
if (!leaseResult.ok) {
  console.error(
    `[dev] Another pnpm dev session is already active (PID ${leaseResult.existing.pid}); stop it before starting a new one.`
  );
  await Promise.all([daemonCtx.dispose().catch(() => {}), stylesCtx.dispose().catch(() => {})]);
  process.exit(1);
}
activeLease = leaseResult.lease;

const runningProd = isRunningProductionDaemon(paths.pidFile, process.pid);
if (runningProd.running && runningProd.pid !== null) {
  const ack = await waitForDevStandbyAck({
    standbyFile: paths.devStandbyFile,
    lease: activeLease,
    prodPid: runningProd.pid,
    timeoutMs: 2500,
  });
  if (ack.status === 'acked') {
    console.log(
      `[dev] Production daemon (PID ${runningProd.pid}) entered standby; it will resume automatically when dev exits.`
    );
  } else if (
    ack.status === 'timeout' &&
    isRunningProductionDaemon(paths.pidFile, process.pid).running
  ) {
    releaseOwnLease();
    console.error(
      `[dev] Installed production daemon (PID ${runningProd.pid}) did not acknowledge standby lease. Run "pnpm install:service" once to update the installed daemon, then rerun "pnpm dev".`
    );
    await Promise.all([daemonCtx.dispose().catch(() => {}), stylesCtx.dispose().catch(() => {})]);
    process.exit(1);
  }
}

await Promise.all([daemonCtx.watch(), stylesCtx.watch()]);
if (shuttingDown) {
  process.exit(0);
}

const scheduleDevRuntimeRebuild = () => {
  if (shuttingDown) return;
  if (runtimeWatchTimer) clearTimeout(runtimeWatchTimer);
  runtimeWatchTimer = setTimeout(() => {
    runtimeWatchTimer = null;
    if (shuttingDown) return;
    void rebuildDevRuntime()
      .then(() => {
        writeDevManifest();
      })
      .catch((err) => {
        console.error('[dev] runtime rebuild failed:', err instanceof Error ? err.message : String(err));
      });
  }, 80);
};
for (const dir of [
  path.join(rootDir, 'src', 'runtime'),
  path.join(rootDir, 'src', 'shared'),
  path.join(rootDir, 'src', 'i18n'),
]) {
  try {
    if (fs.existsSync(dir)) {
      const w = fs.watch(dir, { recursive: true }, () => {
        scheduleDevRuntimeRebuild();
      });
      runtimeWatchers.push(w);
    }
  } catch {
    // Ignore unsupported recursive watch errors.
  }
}

const changelogPath = path.join(rootDir, 'CHANGELOG.md');
try {
  if (fs.existsSync(changelogPath)) {
    changelogWatcher = fs.watch(changelogPath, () => {
      if (shuttingDown) return;
      if (changelogWatchTimer) clearTimeout(changelogWatchTimer);
      changelogWatchTimer = setTimeout(() => {
        changelogWatchTimer = null;
        if (!shuttingDown) {
          writeDevManifest();
        }
      }, 150);
    });
  }
} catch {
  // Ignore watcher limitations on unsupported filesystems.
}

if (!shuttingDown) {
  spawnDaemonProcess();
}
