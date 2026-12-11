import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createFileOpsService } from '../../src/node/features/file-ops.ts';
import { DEFAULT_CONFIG, normalizeConfig } from '../../src/shared/core/config.ts';
import { parseRpcRequest } from '../../src/shared/core/rpc.ts';
import { getActiveRuntimeSlices } from '../../src/shared/core/slices.ts';
import {
  appendPinnedProjectIds,
  buildNativeProjectPayload,
  countProjectConversations,
  extractDroppedPaths,
  extractProjectFolderUris,
  findMatchingHostProject,
  hasExternalFileDrag,
  normalizeProjectUriKey,
  resolveUniqueProjectName,
  type HostProjectEntry,
} from '../../src/runtime/features/folder-drop/index.ts';

test('folder-drop config defaults, normalization, RPC allowlist, and slice gating', () => {
  assert.equal(DEFAULT_CONFIG.sidebar.folderDrop, true);
  assert.equal(normalizeConfig({}).sidebar.folderDrop, true);
  assert.equal(normalizeConfig({ sidebar: { folderDrop: false } }).sidebar.folderDrop, false);

  const onSlices = getActiveRuntimeSlices(normalizeConfig({ sidebar: { folderDrop: true } }));
  const offSlices = getActiveRuntimeSlices(normalizeConfig({ sidebar: { folderDrop: false } }));
  assert.equal(onSlices.includes('folder-drop'), true);
  assert.equal(offSlices.includes('folder-drop'), false);

  const req = parseRpcRequest(JSON.stringify({ id: 7, method: 'file.inspectDirs', params: { paths: ['/tmp'] } }));
  assert.equal(req?.method, 'file.inspectDirs');
});

test('hasExternalFileDrag accepts OS file drags and ignores HTML links, images, and internal drags', () => {
  assert.equal(hasExternalFileDrag({ types: ['Files'] } as unknown as DataTransfer), true);
  assert.equal(hasExternalFileDrag({ types: ['text/uri-list', 'text/plain'] } as unknown as DataTransfer), true);
  assert.equal(hasExternalFileDrag({ types: ['text/uri-list', 'text/html', 'text/plain'] } as unknown as DataTransfer), false);
  assert.equal(hasExternalFileDrag({ types: ['Files', 'text/html'] } as unknown as DataTransfer), false);
  assert.equal(hasExternalFileDrag({ types: ['text/plain'] } as unknown as DataTransfer), false);
  assert.equal(hasExternalFileDrag({ types: ['application/x-antigravity-conv'] } as unknown as DataTransfer), false);
  assert.equal(hasExternalFileDrag(null), false);
});

test('countProjectConversations counts active non-archived conversations and handles missing summaries', () => {
  assert.equal(countProjectConversations(null, 'p1'), null);
  assert.equal(countProjectConversations({}, 'p1'), null);
  const nestedState = {
    trajectorySummaries: {
      summaries: {
        c1: { trajectoryMetadata: { projectId: 'p1' } },
        c2: { trajectoryMetadata: { projectId: 'p1' }, annotations: { archived: true } },
        c3: { trajectoryMetadata: { projectId: 'p2' } },
      },
    },
  };
  assert.equal(countProjectConversations(nestedState, 'p1'), 1);
  assert.equal(countProjectConversations(nestedState, 'p-empty'), 0);
});

test('extractDroppedPaths supports electronNative.getPathForFile, file.path, and text/uri-list batches', () => {
  const f1 = { name: 'a' } as File;
  const f2 = { name: 'b', path: '/Users/dev/b' } as File & { path: string };
  const fromBridge = extractDroppedPaths(
    { files: [f1, f2] } as unknown as DataTransfer,
    { getPathForFile: (f) => (f === f1 ? '/Users/dev/a' : '') }
  );
  assert.deepEqual(fromBridge, ['/Users/dev/a', '/Users/dev/b']);

  const fromUriList = extractDroppedPaths(
    {
      files: [],
      getData: (type: string) =>
        type === 'text/uri-list'
          ? '# comment\nfile:///Users/dev/repo%20one\nfile:///Users/dev/repo%20one\n/Users/dev/repo-two\nnot-a-path'
          : '',
    } as unknown as DataTransfer,
    null
  );
  assert.deepEqual(fromUriList, ['file:///Users/dev/repo%20one', '/Users/dev/repo-two']);
});

test('project URI matching covers folderUri, gitFolder, encoding, trailing slashes, and archived projects', () => {
  assert.equal(
    normalizeProjectUriKey('file:///Users/Dev/My%20App///'),
    'file:///users/dev/my app'
  );

  const entries: HostProjectEntry[] = [
    {
      project: {
        id: 'proj-git',
        name: 'antigravity-theme',
        archived: false,
        projectResources: {
          resources: [
            {
              type: {
                case: 'gitFolder',
                value: { folderUri: 'file:///Users/macos/WebProject/antigravity-theme' },
              },
            },
          ],
        },
      },
    },
    {
      project: {
        id: 'proj-plain',
        name: 'notes',
        archived: true,
        projectResources: {
          resources: [
            {
              type: {
                case: 'folderUri',
                value: 'file:///Users/macos/My%20Notes/',
              },
            },
          ],
        },
      },
    },
  ];

  assert.deepEqual(extractProjectFolderUris(entries[0]!.project), [
    'file:///Users/macos/WebProject/antigravity-theme',
  ]);

  const hitGit = findMatchingHostProject(entries, 'file:///Users/macos/WebProject/antigravity-theme/');
  assert.equal(hitGit?.id, 'proj-git');
  assert.equal(hitGit?.archived, false);

  const hitPlain = findMatchingHostProject(entries, 'file:///Users/macos/My Notes');
  assert.equal(hitPlain?.id, 'proj-plain');
  assert.equal(hitPlain?.archived, true);

  assert.equal(findMatchingHostProject(entries, 'file:///Users/macos/Other'), null);
});

test('resolveUniqueProjectName disambiguates colliding project labels cleanly', () => {
  const existing = new Set(['app', 'web/app']);
  assert.equal(resolveUniqueProjectName('api', '/work/services/api', existing), 'api');
  assert.equal(resolveUniqueProjectName('app', '/work/mobile/app', existing), 'mobile/app');
  assert.equal(resolveUniqueProjectName('app', '/work/web/app', existing), 'app (2)');
});

test('buildNativeProjectPayload creates plain MessageInitShape without $typeName for gitFolder and folderUri', () => {
  const gitPayload = buildNativeProjectPayload({
    id: 'uuid-1',
    name: 'repo',
    fileUri: 'file:///tmp/repo',
    isGit: true,
  });
  assert.equal('$typeName' in gitPayload, false);
  assert.equal('$typeName' in (gitPayload.settings as Record<string, unknown>), false);
  assert.equal(gitPayload.id, 'uuid-1');
  assert.equal(gitPayload.isWorkspaceOnly, false);
  const gitRes = ((gitPayload.projectResources as { resources: Array<{ type: { case: string; value: Record<string, unknown> } }> }).resources)[0]!;
  assert.equal('$typeName' in gitRes, false);
  assert.equal(gitRes.type.case, 'gitFolder');
  assert.equal(gitRes.type.value.folderUri, 'file:///tmp/repo');

  const dirPayload = buildNativeProjectPayload({
    id: 'uuid-2',
    name: 'plain',
    fileUri: 'file:///tmp/plain',
    isGit: false,
  });
  assert.equal('$typeName' in dirPayload, false);
  const dirRes = ((dirPayload.projectResources as { resources: Array<{ type: { case: string; value: string } }> }).resources)[0]!;
  assert.equal(dirRes.type.case, 'folderUri');
  assert.equal(dirRes.type.value, 'file:///tmp/plain');
});

test('appendPinnedProjectIds appends unique IDs to native pinnedProjectIds and expands collapsed pinned header', () => {
  const map = new Map<string, string>([
    ['pinnedProjectIds', JSON.stringify(['p-existing'])],
    ['sidebar_collapsed_section_headers', JSON.stringify(['pinned', 'other'])],
  ]);
  const storage = {
    get: (k: string) => map.get(k),
    store: (k: string, v: string) => {
      map.set(k, v);
    },
  };

  assert.equal(appendPinnedProjectIds(storage, ['p-existing', 'p-new-1', 'p-new-2']), true);
  assert.deepEqual(JSON.parse(map.get('pinnedProjectIds') || '[]'), ['p-existing', 'p-new-1', 'p-new-2']);
  assert.deepEqual(JSON.parse(map.get('sidebar_collapsed_section_headers') || '[]'), ['other']);
  assert.equal(appendPinnedProjectIds(null, ['p-1']), false);
});

test('fileOpsService.inspectDirs resolves folders, parent dirs, symlinks, and blocks roots and macOS .app bundles', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-folder-drop-'));
  try {
    const isWin = process.platform === 'win32';
    const dirA = path.join(tmpRoot, 'proj-alpha');
    const dirB = path.join(tmpRoot, 'proj beta');
    const fileInB = path.join(dirB, 'package.json');
    const fakeApp = path.join(tmpRoot, 'Sample.app');
    const symA = path.join(tmpRoot, 'proj-alpha-link');
    const rootDir = isWin ? path.parse(tmpRoot).root : '/';
    fs.mkdirSync(dirA);
    fs.mkdirSync(dirB);
    fs.mkdirSync(fakeApp);
    fs.writeFileSync(fileInB, '{}', 'utf8');
    fs.symlinkSync(dirA, symA, isWin ? 'junction' : undefined);

    const svc = createFileOpsService({ platform: isWin ? 'win32' : 'darwin', homeDir: tmpRoot });
    const res = await svc.inspectDirs([
      dirA,
      symA, // symlink pointing to dirA -> canonical realpath dedup
      fileInB,
      dirB, // duplicate of fileInB's parent dir -> deduplicated
      '~/proj-alpha', // tilde duplicate -> deduplicated
      rootDir, // root dir -> rejected
      ...(isWin ? [] : [fakeApp]), // macOS .app bundle -> rejected on darwin
      path.join(tmpRoot, 'does-not-exist'),
      'relative/bad',
    ]);

    const okItems = res.items.filter((x) => x.ok);
    const errItems = res.items.filter((x) => !x.ok);
    assert.equal(okItems.length, 2);
    assert.equal(okItems[0]!.name, 'proj-alpha');
    assert.equal(okItems[0]!.fromFile, false);
    assert.ok(okItems[0]!.fileUri?.startsWith('file://'));

    assert.equal(okItems[1]!.name, 'proj beta');
    assert.equal(okItems[1]!.fromFile, true);
    assert.ok(okItems[1]!.fileUri?.includes('proj%20beta'));

    assert.equal(errItems.length, isWin ? 3 : 4);
    assert.ok(errItems.some((e) => e.rawPath === rootDir && e.error?.includes('Root')));
    if (!isWin) {
      assert.ok(errItems.some((e) => e.rawPath === fakeApp && e.error?.includes('bundle')));
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
