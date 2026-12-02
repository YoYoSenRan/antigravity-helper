import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const distDir = path.join(rootDir, 'dist');
const releaseDir = path.join(rootDir, 'release');

execFileSync(process.execPath, [path.join(rootDir, 'scripts', 'build.mjs')], {
  cwd: rootDir,
  stdio: 'inherit',
});

const manifestPath = path.join(distDir, 'manifest.json');
if (!fs.existsSync(manifestPath)) {
  throw new Error('Missing dist/manifest.json after build.');
}

const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const releaseFiles = ['manifest.json', ...Object.keys(manifest.files || {})];

fs.rmSync(releaseDir, { recursive: true, force: true });
fs.mkdirSync(releaseDir, { recursive: true });

for (const name of releaseFiles) {
  fs.copyFileSync(path.join(distDir, name), path.join(releaseDir, name));
}

const archiveName = `${manifest.name}-v${manifest.version}.tar.gz`;
const archivePath = path.join(releaseDir, archiveName);

execFileSync('tar', ['-czf', archivePath, '-C', distDir, ...releaseFiles], {
  stdio: 'inherit',
});

console.log(`Release assets ready in ${releaseDir}:`);
for (const name of [...releaseFiles, archiveName]) {
  const bytes = fs.statSync(path.join(releaseDir, name)).size;
  console.log(`  - ${name} (${bytes} bytes)`);
}
