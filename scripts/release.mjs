import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgPath = path.join(rootDir, 'package.json');

function readCurrentVersion() {
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  return String(pkg.version || '0.0.0').trim();
}

function getLatestTag() {
  const res = spawnSync('git', ['describe', '--tags', '--abbrev=0'], {
    cwd: rootDir,
    encoding: 'utf8',
  });
  if (res.status !== 0) return null;
  const tag = String(res.stdout || '').trim();
  return tag || null;
}

function getCommitsSince(tag) {
  const range = tag ? `${tag}..HEAD` : 'HEAD';
  const res = spawnSync('git', ['log', range, '--format=%s%n%b%x1e'], {
    cwd: rootDir,
    encoding: 'utf8',
  });
  if (res.status !== 0) return [];
  return String(res.stdout || '')
    .split('\x1e')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function inferBumpFromCommits(commits, currentVersion) {
  const majorMatch = String(currentVersion || '').match(/^(\d+)\./);
  const currentMajor = majorMatch ? Number(majorMatch[1]) : 0;

  let hasBreaking = false;
  let hasFeat = false;

  for (const commit of commits) {
    const firstLine = commit.split(/\r?\n/)[0]?.trim() || '';
    if (/^[a-z]+(?:\([^)]+\))?!:/i.test(firstLine) || /^BREAKING[ -]CHANGE:/m.test(commit)) {
      hasBreaking = true;
      break;
    }
    if (/^feat(?:\([^)]+\))?:/i.test(firstLine)) {
      hasFeat = true;
    }
  }

  if (hasBreaking) {
    return currentMajor >= 1
      ? { type: 'major', reason: 'detected breaking change' }
      : { type: 'minor', reason: 'detected breaking change on 0.x version' };
  }
  if (hasFeat) {
    return { type: 'minor', reason: 'detected feat commit' };
  }
  return { type: 'patch', reason: 'default patch bump for fixes/chores' };
}

function getFlagValue(argv, flag) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === flag && i + 1 < argv.length) return argv[i + 1];
    if (argv[i].startsWith(`${flag}=`)) return argv[i].slice(flag.length + 1);
  }
  return null;
}

function runMain() {
  const rawArgs = process.argv.slice(2).filter((a) => a !== '--');
  const dryRun = rawArgs.includes('--dry-run');
  const passThroughArgs = rawArgs.filter((a) => a !== '--dry-run');
  const explicitRelease = getFlagValue(passThroughArgs, '--release');

  const currentVersion = readCurrentVersion();
  const latestTag = getLatestTag();
  const commits = getCommitsSince(latestTag);

  if (!explicitRelease && commits.length === 0) {
    console.log(
      `[release] No new commits since ${latestTag || 'initial commit'}. Commit your changes first, or pass --release <patch|minor|major|x.y.z>.`
    );
    process.exit(dryRun ? 0 : 1);
  }

  const inferred = explicitRelease
    ? { type: explicitRelease, reason: 'explicit --release argument' }
    : inferBumpFromCommits(commits, currentVersion);

  console.log(`Current version: ${currentVersion}`);
  console.log(`Last tag:        ${latestTag || 'none'}`);
  console.log(`New commits:     ${commits.length}`);
  console.log(`Release bump:    ${inferred.type} (${inferred.reason})`);

  if (dryRun) return;

  execFileSync('pnpm', ['typecheck'], { cwd: rootDir, stdio: 'inherit' });
  execFileSync('pnpm', ['test'], { cwd: rootDir, stdio: 'inherit' });

  const bumppArgs = ['exec', 'bumpp', '--git-check'];
  if (!explicitRelease) {
    bumppArgs.push('--release', inferred.type);
  }
  bumppArgs.push(...passThroughArgs);

  const res = spawnSync('pnpm', bumppArgs, { cwd: rootDir, stdio: 'inherit' });
  process.exit(res.status ?? 1);
}

const isEntry =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) {
  runMain();
}
