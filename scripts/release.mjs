import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildFallbackSectionsFromCommits,
  parseChangelogMarkdown,
  promoteUnreleasedInMarkdown,
  upsertUnreleasedDraftInMarkdown,
} from '../src/shared/core/changelog.ts';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgPath = path.join(rootDir, 'package.json');
const changelogPath = path.join(rootDir, 'CHANGELOG.md');

function readCurrentVersion() {
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  return String(pkg.version || '0.0.0').trim();
}

function formatLocalIsoDate(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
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

function hasAnyFlag(argv, flags) {
  return argv.some((arg) => flags.some((f) => arg === f || arg.startsWith(`${f}=`)));
}

function getDirtyGitEntries() {
  const res = spawnSync('git', ['status', '--porcelain'], {
    cwd: rootDir,
    encoding: 'utf8',
  });
  if (res.status !== 0) return null;
  return String(res.stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter(Boolean);
}

function readChangelogSafe() {
  return fs.existsSync(changelogPath) ? fs.readFileSync(changelogPath, 'utf8') : '';
}

function runFinalizeChangelog() {
  const version = readCurrentVersion();
  const latestTag = getLatestTag();
  const commits = getCommitsSince(latestTag);
  const fallbackSections = buildFallbackSectionsFromCommits(commits);
  const existingMd = readChangelogSafe();

  const promoted = promoteUnreleasedInMarkdown(existingMd, {
    version,
    date: formatLocalIsoDate(),
    fallbackSections,
  });

  if (promoted.alreadyExists) {
    console.log(`[release] CHANGELOG.md already has v${version} (${promoted.itemCount} items).`);
    return;
  }

  fs.writeFileSync(changelogPath, promoted.content, 'utf8');
  if (promoted.usedFallback) {
    console.log(
      `[release] CHANGELOG.md Unreleased was empty; populated v${version} from ${promoted.itemCount} commit(s).`
    );
  } else {
    console.log(`[release] Promoted CHANGELOG.md Unreleased -> v${version} (${promoted.itemCount} items).`);
  }
}

function runDraftChangelog() {
  const latestTag = getLatestTag();
  const commits = getCommitsSince(latestTag);
  if (commits.length === 0) {
    console.log(`[release] No new commits since ${latestTag || 'initial commit'} to draft.`);
    return;
  }
  const sections = buildFallbackSectionsFromCommits(commits);
  if (sections.length === 0) {
    console.log('[release] No user-facing commits found since last tag.');
    return;
  }
  const existingMd = readChangelogSafe();
  const res = upsertUnreleasedDraftInMarkdown(existingMd, sections);
  if (res.addedCount === 0) {
    console.log('[release] CHANGELOG.md Unreleased already contains all commit drafts.');
    return;
  }
  fs.writeFileSync(changelogPath, res.content, 'utf8');
  console.log(
    `[release] Added ${res.addedCount} draft item(s) to CHANGELOG.md [Unreleased]. Review & edit before releasing.`
  );
}

function runMain() {
  const rawArgs = process.argv.slice(2).filter((a) => a !== '--');

  if (rawArgs.includes('--finalize-changelog')) {
    runFinalizeChangelog();
    return;
  }

  if (rawArgs.includes('--draft')) {
    runDraftChangelog();
    return;
  }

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

  const parsedChangelog = parseChangelogMarkdown(readChangelogSafe());
  const unreleasedCount = parsedChangelog.unreleased.reduce((sum, s) => sum + s.items.length, 0);
  const fallbackCount = buildFallbackSectionsFromCommits(commits).reduce(
    (sum, s) => sum + s.items.length,
    0
  );
  const skipGitCheck = hasAnyFlag(passThroughArgs, ['--no-git-check']);
  const dirtyEntries = getDirtyGitEntries();

  console.log(`Current version: ${currentVersion}`);
  console.log(`Last tag:        ${latestTag || 'none'}`);
  console.log(`New commits:     ${commits.length}`);
  console.log(`Release bump:    ${inferred.type} (${inferred.reason})`);
  console.log(
    `Changelog:       ${
      unreleasedCount > 0
        ? `Unreleased ready (${unreleasedCount} item${unreleasedCount > 1 ? 's' : ''})`
        : `Unreleased empty (will fallback to ${fallbackCount} commit item${fallbackCount > 1 ? 's' : ''}; run "pnpm release --draft" to edit first)`
    }`
  );
  if (dirtyEntries && dirtyEntries.length > 0) {
    console.log(
      `Working tree:    dirty (${dirtyEntries.length} uncommitted/untracked path${dirtyEntries.length > 1 ? 's' : ''})`
    );
  }

  if (dryRun) return;

  if (!skipGitCheck) {
    if (dirtyEntries === null) {
      console.error('[release] Failed to inspect git working tree status.');
      process.exit(1);
    }
    if (dirtyEntries.length > 0) {
      console.error(
        '[release] Git working tree is not clean. Commit or stash all changes before releasing (bumpp --all would otherwise include them):'
      );
      for (const entry of dirtyEntries.slice(0, 20)) {
        console.error(`  ${entry}`);
      }
      if (dirtyEntries.length > 20) {
        console.error(`  ... and ${dirtyEntries.length - 20} more`);
      }
      process.exit(1);
    }
  }

  execFileSync('pnpm', ['typecheck'], { cwd: rootDir, stdio: 'inherit' });
  execFileSync('pnpm', ['test'], { cwd: rootDir, stdio: 'inherit' });

  const bumppArgs = ['exec', 'bumpp', '--git-check'];
  if (!explicitRelease) {
    bumppArgs.push('--release', inferred.type);
  }
  if (!hasAnyFlag(passThroughArgs, ['-a', '--all'])) {
    bumppArgs.push('--all');
  }
  if (!hasAnyFlag(passThroughArgs, ['-x', '--execute'])) {
    bumppArgs.push('--execute', 'node scripts/release.mjs --finalize-changelog');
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
