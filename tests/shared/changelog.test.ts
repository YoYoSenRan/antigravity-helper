import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  buildFallbackSectionsFromCommits,
  countChangelogItems,
  extractReleaseSectionMarkdown,
  flattenChangelogItems,
  formatReleaseNotesBody,
  mergeChangelogLists,
  normalizeChangelogReleases,
  parseChangelogMarkdown,
  promoteUnreleasedInMarkdown,
  selectPendingChangelog,
  upsertUnreleasedDraftInMarkdown,
  type ChangelogRelease,
} from '../../src/shared/core/changelog.ts';
import { DEFAULT_CONFIG, normalizeConfig } from '../../src/shared/core/config.ts';
import { APP_BUNDLE_FILES, APP_META, type AppBundleFileName } from '../../src/shared/core/meta.ts';
import type { UpdateStatusSnapshot } from '../../src/shared/core/rpc.ts';
import {
  buildManifestFromDir,
  deployFromDirectory,
  isValidManifest,
  readManifest,
  sha256Buffer,
  writeManifest,
  type AppManifest,
} from '../../src/node/system/manifest.ts';
import { resolvePaths } from '../../src/node/core/paths.ts';
import {
  checkForUpdate,
  createUpdateCoordinator,
  readUpdateState,
  toUpdateStatusSnapshot,
  type FetchLike,
} from '../../src/node/system/updater.ts';
import { renderCardHtml } from '../../src/runtime/features/toolbar/render.ts';

const SAMPLE_CHANGELOG = `# 更新日志

## [Unreleased]

### 新增
- 待发布的新能力

## [0.9.0] - 2026-12-04

### 新增
- 新增更新日志面板
<!-- 内部注释应被忽略 -->

### 修复
- 修复更新状态同步边界

## [0.8.0] - 2026-12-03

### 优化
- 统一缓存统计口径
- 优化卡片间距

## [0.7.0] - 2026-12-03

### Added
- Conversation title blur toggle
`;

test('parseChangelogMarkdown parses unreleased, releases, zh/en headings, and strips comments', () => {
  const parsed = parseChangelogMarkdown(SAMPLE_CHANGELOG);
  assert.equal(parsed.unreleased.length, 1);
  assert.equal(parsed.unreleased[0]?.category, 'added');
  assert.deepEqual(parsed.unreleased[0]?.items, ['待发布的新能力']);

  assert.equal(parsed.releases.length, 3);
  assert.equal(parsed.releases[0]?.version, '0.9.0');
  assert.equal(parsed.releases[0]?.date, '2026-12-04');
  assert.equal(parsed.releases[0]?.sections.length, 2);
  assert.deepEqual(parsed.releases[0]?.sections[0]?.items, ['新增更新日志面板']);
  assert.equal(parsed.releases[0]?.sections[1]?.category, 'fixed');

  assert.equal(parsed.releases[2]?.version, '0.7.0');
  assert.equal(parsed.releases[2]?.sections[0]?.category, 'added');
});

test('repository CHANGELOG.md parses cleanly and stays aligned with package.json version', () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve('package.json'), 'utf8')) as { version: string };
  const md = fs.readFileSync(path.resolve('CHANGELOG.md'), 'utf8');
  const parsed = parseChangelogMarkdown(md);
  assert.ok(parsed.releases.length >= 8);
  assert.equal(parsed.releases[0]?.version, pkg.version);
  assert.equal(parsed.releases.at(-1)?.version, '0.1.0');
  for (const rel of parsed.releases) {
    assert.ok(rel.sections.length > 0, `release ${rel.version} should have items`);
  }
});

test('selectPendingChangelog handles single-version, multi-version jump, same-version hash change, and up-to-date', () => {
  const { releases } = parseChangelogMarkdown(SAMPLE_CHANGELOG);

  const multi = selectPendingChangelog(releases, '0.7.0', '0.9.0');
  assert.deepEqual(
    multi.map((r) => r.version),
    ['0.9.0', '0.8.0']
  );

  const single = selectPendingChangelog(releases, '0.8.0', '0.9.0');
  assert.deepEqual(
    single.map((r) => r.version),
    ['0.9.0']
  );

  const same = selectPendingChangelog(releases, '0.9.0', '0.9.0');
  assert.deepEqual(
    same.map((r) => r.version),
    ['0.9.0']
  );

  const alreadyNewer = selectPendingChangelog(releases, '0.9.0', '0.8.0');
  assert.deepEqual(alreadyNewer, []);

  const freshInstall = selectPendingChangelog(releases, null, '0.9.0');
  assert.deepEqual(
    freshInstall.map((r) => r.version),
    ['0.9.0']
  );
});

test('extractReleaseSectionMarkdown and formatReleaseNotesBody produce GitHub Release notes with compare link', () => {
  const section = extractReleaseSectionMarkdown(SAMPLE_CHANGELOG, '0.9.0');
  assert.ok(section);
  assert.match(section, /### 新增/);
  assert.doesNotMatch(section, /内部注释/);

  const body = formatReleaseNotesBody(SAMPLE_CHANGELOG, '0.9.0', {
    repoUrl: APP_META.repoUrl,
  });
  assert.match(body, /新增更新日志面板/);
  assert.match(body, /compare\/v0\.8\.0\.\.\.v0\.9\.0/);

  const missingBody = formatReleaseNotesBody(SAMPLE_CHANGELOG, '0.9.5', {
    repoUrl: APP_META.repoUrl,
  });
  assert.match(missingBody, /compare\/v0\.9\.0\.\.\.v0\.9\.5/);
});

test('promoteUnreleasedInMarkdown promotes Unreleased, supports commit fallback, and is idempotent', () => {
  const promoted = promoteUnreleasedInMarkdown(SAMPLE_CHANGELOG, {
    version: '0.10.0',
    date: '2026-12-05',
  });
  assert.equal(promoted.alreadyExists, false);
  assert.equal(promoted.usedFallback, false);
  assert.equal(promoted.itemCount, 1);

  const reparsed = parseChangelogMarkdown(promoted.content);
  assert.equal(reparsed.unreleased.length, 0);
  assert.equal(reparsed.releases[0]?.version, '0.10.0');
  assert.equal(reparsed.releases[0]?.date, '2026-12-05');
  assert.deepEqual(reparsed.releases[0]?.sections[0]?.items, ['待发布的新能力']);

  // Idempotent when target version already exists
  const again = promoteUnreleasedInMarkdown(promoted.content, {
    version: '0.10.0',
    date: '2026-12-05',
  });
  assert.equal(again.alreadyExists, true);
  assert.equal(again.content, promoted.content);

  // Fallback when Unreleased is empty
  const fallbackSections = buildFallbackSectionsFromCommits([
    'chore: release v0.10.0',
    'test: add unit tests for helper',
    'ci: update workflow',
    'feat(ui): 新增离线历史记录面板',
    'fix: 修复窗口恢复位置偏移',
    'perf: 减少重复 DOM 查询',
  ]);
  assert.deepEqual(
    fallbackSections.map((s) => [s.category, s.items]),
    [
      ['added', ['新增离线历史记录面板']],
      ['changed', ['减少重复 DOM 查询']],
      ['fixed', ['修复窗口恢复位置偏移']],
    ]
  );

  const withFallback = promoteUnreleasedInMarkdown(promoted.content, {
    version: '0.11.0',
    date: '2026-12-06',
    fallbackSections,
  });
  assert.equal(withFallback.usedFallback, true);
  assert.equal(withFallback.itemCount, 3);
  const afterFallback = parseChangelogMarkdown(withFallback.content);
  assert.equal(afterFallback.releases[0]?.version, '0.11.0');
});

test('upsertUnreleasedDraftInMarkdown merges drafts without duplicating existing items', () => {
  const sections = buildFallbackSectionsFromCommits([
    'feat: 待发布的新能力',
    'fix: 修复空白提示',
  ]);
  const res = upsertUnreleasedDraftInMarkdown(SAMPLE_CHANGELOG, sections);
  assert.equal(res.addedCount, 1);
  const parsed = parseChangelogMarkdown(res.content);
  assert.equal(parsed.unreleased.length, 2);
  assert.deepEqual(parsed.unreleased[0]?.items, ['待发布的新能力']);
  assert.deepEqual(parsed.unreleased[1]?.items, ['修复空白提示']);
});

test('manifest validation stays backward compatible with optional or malformed changelog payloads', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-changelog-manifest-'));
  try {
    for (const name of APP_BUNDLE_FILES) {
      fs.writeFileSync(path.join(root, name), `// ${name}\n`, 'utf8');
    }
    const releases = parseChangelogMarkdown(SAMPLE_CHANGELOG).releases;
    const manifest = buildManifestFromDir(root, {
      name: 'antigravity-helper',
      version: '0.9.0',
      changelog: releases,
    });
    writeManifest(root, manifest);

    const loaded = readManifest(root);
    assert.ok(loaded);
    assert.equal(loaded.changelog?.length, 3);
    assert.equal(loaded.changelog?.[0]?.version, '0.9.0');

    // Malformed changelog entries must not invalidate an otherwise valid manifest
    const corruptedRaw = { ...manifest, changelog: ['bad', { version: 'nope' }] };
    assert.equal(isValidManifest(corruptedRaw), true);
    fs.writeFileSync(path.join(root, 'manifest.json'), JSON.stringify(corruptedRaw), 'utf8');
    const safeLoaded = readManifest(root);
    assert.ok(safeLoaded);
    assert.equal(safeLoaded.changelog, undefined);

    // normalizeChangelogReleases skips malformed items gracefully
    assert.deepEqual(normalizeChangelogReleases(corruptedRaw.changelog), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('updater propagates, persists, and reconciles releaseNotes across check and upgrade', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-changelog-updater-'));
  try {
    const baseDir = path.join(root, '.antigravity-helper');
    const paths = resolvePaths(undefined, { homeDir: root, baseDir, platform: 'darwin' });

    const srcV7 = path.join(root, 'src-v7');
    fs.mkdirSync(srcV7, { recursive: true });
    for (const name of APP_BUNDLE_FILES) {
      fs.writeFileSync(path.join(srcV7, name), `// ${name} v0.7.0\n`, 'utf8');
    }
    writeManifest(srcV7, buildManifestFromDir(srcV7, { version: '0.7.0' }));
    deployFromDirectory(srcV7, paths.runtimeDir, paths.backupDir);

    const files: AppManifest['files'] = {};
    for (const name of APP_BUNDLE_FILES) {
      const buf = Buffer.from(`// ${name} v0.9.0\n`, 'utf8');
      files[name] = { sha256: sha256Buffer(buf), bytes: buf.byteLength };
    }
    const remoteManifest: AppManifest = {
      name: 'antigravity-helper',
      version: '0.9.0',
      minNodeVersion: '22.13.0',
      files,
      changelog: parseChangelogMarkdown(SAMPLE_CHANGELOG).releases,
    };

    const mockFetch: FetchLike = async () => ({
      ok: true,
      status: 200,
      json: async () => remoteManifest,
      arrayBuffer: async () => new ArrayBuffer(0),
    });

    const directCheck = await checkForUpdate({ paths, fetchImpl: mockFetch });
    assert.equal(directCheck.ok, true);
    assert.deepEqual(
      directCheck.releaseNotes.map((r) => r.version),
      ['0.9.0', '0.8.0']
    );

    const cfg = normalizeConfig({ ...DEFAULT_CONFIG, updates: { mode: 'auto' } });
    const coord = createUpdateCoordinator({
      getConfig: () => cfg,
      getPaths: () => paths,
      fetchImpl: mockFetch,
    });
    const res = await coord.checkNow();
    assert.equal(res.releaseNotes.length, 2);

    const persisted = readUpdateState(paths.updateStateFile);
    assert.equal(persisted?.releaseNotes?.length, 2);

    // External CLI upgrade to 0.9.0 clears stale pending releaseNotes automatically
    const afterExternalUpgrade = toUpdateStatusSnapshot(persisted, '0.9.0');
    assert.equal(afterExternalUpgrade?.updateAvailable, false);
    assert.equal(afterExternalUpgrade?.releaseNotes, undefined);

    // Partial jump to 0.8.0 keeps only 0.9.0 pending
    const afterPartialUpgrade = toUpdateStatusSnapshot(persisted, '0.8.0');
    assert.deepEqual(
      afterPartialUpgrade?.releaseNotes?.map((r) => r.version),
      ['0.9.0']
    );

    coord.stop();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('toolbar renderCardHtml renders expandable update notes only when releaseNotes exist and escapes HTML', () => {
  const cfg = normalizeConfig({ ...DEFAULT_CONFIG, i18n: { enabled: true } });
  const pendingReleases: ChangelogRelease[] = [
    {
      version: '0.9.0',
      date: '2026-12-04',
      sections: [
        { category: 'added', title: '新增', items: ['支持 `<script>` 转义校验', '项目 2', '项目 3'] },
      ],
    },
    {
      version: '0.8.0',
      date: '2026-12-03',
      sections: [{ category: 'fixed', title: '修复', items: ['项目 4', '项目 5', '项目 6'] }],
    },
  ];
  assert.equal(countChangelogItems(pendingReleases), 6);
  assert.equal(flattenChangelogItems(pendingReleases, 5).length, 5);
  assert.equal(mergeChangelogLists(pendingReleases, pendingReleases).length, 2);

  const statusWithNotes: UpdateStatusSnapshot = {
    currentVersion: '0.7.0',
    latestVersion: '0.9.0',
    updateAvailable: true,
    hashChanged: true,
    releaseUrl: 'https://github.com/YoYoSenRan/antigravity-helper/releases/latest',
    checkedAt: Date.now(),
    dismissedVersion: null,
    releaseNotes: pendingReleases,
  };

  // Collapsed: shows toggle button, does not render notes body yet
  const collapsedHtml = renderCardHtml(
    null,
    0,
    '',
    null,
    cfg,
    0,
    Date.now(),
    'idle',
    [],
    [],
    new Map(),
    statusWithNotes,
    { phase: 'idle', notesOpen: false },
    true
  );
  assert.match(collapsedHtml, /data-agt-toolbar-cmd="update-notes"/);
  assert.doesNotMatch(collapsedHtml, /agt-update-notes-list/);

  // Expanded: caps at 5 items, shows overflow hint, shows version prefixes, escapes <script>
  const expandedHtml = renderCardHtml(
    null,
    0,
    '',
    null,
    cfg,
    0,
    Date.now(),
    'idle',
    [],
    [],
    new Map(),
    statusWithNotes,
    { phase: 'idle', notesOpen: true },
    true
  );
  assert.match(expandedHtml, /agt-update-notes-list/);
  assert.match(expandedHtml, /<code class="agt-cl-code">&lt;script&gt;<\/code>/);
  assert.doesNotMatch(expandedHtml, /<script>/);
  assert.match(expandedHtml, /v0\.9\.0/);
  assert.match(expandedHtml, /其余 1 项更新详见设置页/);

  // Without notes: omits toggle button cleanly
  const noNotesHtml = renderCardHtml(
    null,
    0,
    '',
    null,
    cfg,
    0,
    Date.now(),
    'idle',
    [],
    [],
    new Map(),
    { ...statusWithNotes, releaseNotes: undefined },
    { phase: 'idle', notesOpen: true },
    true
  );
  assert.doesNotMatch(noNotesHtml, /data-agt-toolbar-cmd="update-notes"/);
  assert.doesNotMatch(noNotesHtml, /agt-update-notes-list/);
});
