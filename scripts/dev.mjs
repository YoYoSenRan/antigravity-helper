import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(rootDir, 'dist');

fs.mkdirSync(distDir, { recursive: true });

// Build node entrypoints first so daemon.mjs & cli.mjs are up to date.
await Promise.all([
  esbuild.build({
    entryPoints: [path.join(rootDir, 'src', 'daemon', 'index.ts')],
    outfile: path.join(distDir, 'daemon.mjs'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    packages: 'external',
  }),
  esbuild.build({
    entryPoints: [path.join(rootDir, 'src', 'cli', 'index.ts')],
    outfile: path.join(distDir, 'cli.mjs'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    packages: 'external',
    banner: { js: '#!/usr/bin/env node' },
  }),
]);

const runtimeCtx = await esbuild.context({
  entryPoints: [path.join(rootDir, 'src', 'runtime', 'index.ts')],
  outfile: path.join(distDir, 'runtime.bundle.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  logLevel: 'info',
});

const stylesCtx = await esbuild.context({
  entryPoints: [path.join(rootDir, 'src', 'styles', 'index.css')],
  outfile: path.join(distDir, 'styles.bundle.css'),
  bundle: true,
  logLevel: 'info',
});

await Promise.all([runtimeCtx.rebuild(), stylesCtx.rebuild()]);
await Promise.all([runtimeCtx.watch(), stylesCtx.watch()]);

const daemon = spawn(process.execPath, [path.join(distDir, 'daemon.mjs')], {
  stdio: 'inherit',
});

const shutdown = async () => {
  await Promise.all([runtimeCtx.dispose(), stylesCtx.dispose()]);
  if (!daemon.killed) daemon.kill('SIGINT');
};

process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
daemon.on('exit', (code) => {
  void Promise.all([runtimeCtx.dispose(), stylesCtx.dispose()]).finally(() => {
    process.exit(code ?? 0);
  });
});
