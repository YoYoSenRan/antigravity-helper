import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(rootDir, 'dist');
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const bundleFiles = ['cli.mjs', 'daemon.mjs', 'runtime.bundle.js', 'styles.bundle.css'];

fs.mkdirSync(distDir, { recursive: true });

await Promise.all([
  esbuild.build({
    entryPoints: [path.join(rootDir, 'src', 'runtime', 'index.ts')],
    outfile: path.join(distDir, 'runtime.bundle.js'),
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    minify: false,
    logLevel: 'info',
  }),
  esbuild.build({
    entryPoints: [path.join(rootDir, 'src', 'styles', 'index.css')],
    outfile: path.join(distDir, 'styles.bundle.css'),
    bundle: true,
    minify: false,
    logLevel: 'info',
  }),
  esbuild.build({
    entryPoints: [path.join(rootDir, 'src', 'daemon', 'index.ts')],
    outfile: path.join(distDir, 'daemon.mjs'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    packages: 'external',
    logLevel: 'info',
  }),
  esbuild.build({
    entryPoints: [path.join(rootDir, 'src', 'cli', 'index.ts')],
    outfile: path.join(distDir, 'cli.mjs'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    packages: 'external',
    banner: {
      js: '#!/usr/bin/env node',
    },
    logLevel: 'info',
  }),
]);

const cliPath = path.join(distDir, 'cli.mjs');
if (process.platform !== 'win32' && fs.existsSync(cliPath)) {
  fs.chmodSync(cliPath, 0o755);
}

const files = {};
for (const name of bundleFiles) {
  const fullPath = path.join(distDir, name);
  const buf = fs.readFileSync(fullPath);
  files[name] = {
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    bytes: buf.byteLength,
  };
}

const minNodeMatch = String(pkg.engines?.node || '22.13.0').match(/(\d+\.\d+\.\d+)/);
const manifest = {
  name: pkg.name || 'antigravity-theme',
  version: pkg.version || '0.0.0',
  minNodeVersion: minNodeMatch ? minNodeMatch[1] : '22.13.0',
  files,
};

fs.writeFileSync(path.join(distDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
