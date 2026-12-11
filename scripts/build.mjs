import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import {
  MAX_MANIFEST_CHANGELOG_RELEASES,
  parseChangelogMarkdown,
} from '../src/shared/core/changelog.ts';
import { buildIndexedRuntimeBundle } from './runtime-bundler.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(rootDir, 'dist');
const changelogPath = path.join(rootDir, 'CHANGELOG.md');
const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const bundleFiles = ['cli.mjs', 'daemon.mjs', 'runtime.bundle.js', 'styles.bundle.css'];
const petAtlasPath = path.join(rootDir, 'assets', 'pet', 'pet-atlas.webp');
const petAtlasBase64 = fs.existsSync(petAtlasPath)
  ? fs.readFileSync(petAtlasPath).toString('base64')
  : '';

fs.mkdirSync(distDir, { recursive: true });

const [runtimeReport] = await Promise.all([
  buildIndexedRuntimeBundle({
    rootDir,
    outfile: path.join(distDir, 'runtime.bundle.js'),
    minify: true,
    logLevel: 'warning',
  }),
  esbuild.build({
    entryPoints: [path.join(rootDir, 'src', 'styles', 'index.css')],
    outfile: path.join(distDir, 'styles.bundle.css'),
    bundle: true,
    minify: true,
    logLevel: 'info',
  }),
  esbuild.build({
    entryPoints: [path.join(rootDir, 'src', 'node', 'index.ts')],
    outfile: path.join(distDir, 'daemon.mjs'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    packages: 'external',
    define: {
      __AGT_PET_ATLAS_B64__: JSON.stringify(petAtlasBase64),
    },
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

const sliceSummary = Object.entries(runtimeReport.sliceBytes)
  .map(([k, b]) => `${k}=${(b / 1024).toFixed(1)}kb`)
  .join(', ');
console.log(
  `\n  dist/runtime.bundle.js  ${(runtimeReport.totalBytes / 1024).toFixed(1)}kb ` +
    `(core=${(runtimeReport.coreBytes / 1024).toFixed(1)}kb; ${sliceSummary})\n`
);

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
let changelog = [];
if (fs.existsSync(changelogPath)) {
  const parsed = parseChangelogMarkdown(fs.readFileSync(changelogPath, 'utf8'));
  changelog = parsed.releases
    .filter((rel) => rel.sections.length > 0)
    .slice(0, MAX_MANIFEST_CHANGELOG_RELEASES);
}

const manifest = {
  name: pkg.name || 'antigravity-helper',
  version: pkg.version || '0.0.0',
  minNodeVersion: minNodeMatch ? minNodeMatch[1] : '22.13.0',
  files,
  ...(changelog.length > 0 ? { changelog } : {}),
};

fs.writeFileSync(path.join(distDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
