import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import {
  MAX_MANIFEST_CHANGELOG_RELEASES,
  parseChangelogMarkdown,
} from '../src/shared/changelog.ts';
import { buildIndexedRuntimeBundle } from './runtime-bundler.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(rootDir, 'dist');
const daemonEntry = path.join(distDir, 'daemon.mjs');
const devBundleFiles = ['cli.mjs', 'daemon.mjs', 'runtime.bundle.js', 'styles.bundle.css'];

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
  const child = spawn(process.execPath, [daemonEntry], {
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

const daemonCtx = await esbuild.context({
  entryPoints: [path.join(rootDir, 'src', 'node', 'index.ts')],
  outfile: daemonEntry,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  packages: 'external',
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
    minify: false,
    logLevel: 'warning',
  });
};

const stylesCtx = await esbuild.context({
  entryPoints: [path.join(rootDir, 'src', 'styles', 'index.css')],
  outfile: path.join(distDir, 'styles.bundle.css'),
  bundle: true,
  logLevel: 'info',
});

await Promise.all([daemonCtx.rebuild(), rebuildDevRuntime(), stylesCtx.rebuild()]);
writeDevManifest();
lastDaemonHash = hashFileSafe(daemonEntry);
await Promise.all([daemonCtx.watch(), stylesCtx.watch()]);

let runtimeWatchTimer = null;
const runtimeWatchers = [];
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

let changelogWatchTimer = null;
let changelogWatcher = null;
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

spawnDaemonProcess();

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
  await Promise.all([
    daemonCtx.dispose().catch(() => {}),
    stylesCtx.dispose().catch(() => {}),
    stopChildDaemon(activeDaemon),
  ]);
  process.exit(exitCode);
}

process.on('SIGINT', () => void shutdown(0));
process.on('SIGTERM', () => void shutdown(0));
