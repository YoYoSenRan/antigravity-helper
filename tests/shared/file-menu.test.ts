import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  createFileOpsService,
  isBlockedCustomEditorCommand,
  isBlockedCustomEditorExecutable,
  validateLocalAbsPath,
} from '../../src/node/features/file-ops.ts';
import { createDaemonRpcHandlers } from '../../src/node/core/runner.ts';
import { resolvePaths } from '../../src/node/core/paths.ts';
import { DEFAULT_CONFIG } from '../../src/shared/core/config.ts';
import {
  computeRelativePath,
  DEFAULT_MENU_CONFIG,
  FILE_SAVE_MAX_BRIDGE_BYTES,
  normalizeMenuConfig,
  parseCustomEditorCommand,
  parseLocalFileUri,
  resolveActiveMenuEditor,
  tokenizeCommandLine,
} from '../../src/shared/features/file-menu.ts';
import { parseRpcRequest } from '../../src/shared/core/rpc.ts';
import { resolveFileContextTarget } from '../../src/runtime/host/adapter.ts';
import { resolveMenuTriggerZone } from '../../src/runtime/features/menu/index.ts';

test('parseLocalFileUri handles macOS, Windows, UNC, staged prefixes, line ranges, and encoded symbols', () => {
  const mac = parseLocalFileUri(
    'file:///Users/macos/WebProject/antigravity-theme/src/runtime/features/menu.ts#L10-L25',
    'darwin'
  );
  assert.deepEqual(mac, {
    rawUri: 'file:///Users/macos/WebProject/antigravity-theme/src/runtime/features/menu.ts#L10-L25',
    cleanUri: 'file:///Users/macos/WebProject/antigravity-theme/src/runtime/features/menu.ts',
    absPath: '/Users/macos/WebProject/antigravity-theme/src/runtime/features/menu.ts',
    fileName: 'menu.ts',
    line: 10,
    endLine: 25,
    isWindowsPath: false,
  });

  // Literal `%23` (#) in filename stays intact because fragment splits BEFORE decoding.
  const hashInName = parseLocalFileUri(
    'file:///Users/macos/docs/%E4%B8%AD%E6%96%87%20%231.md#L7',
    'darwin'
  );
  assert.equal(hashInName?.absPath, '/Users/macos/docs/中文 #1.md');
  assert.equal(hashInName?.fileName, '中文 #1.md');
  assert.equal(hashInName?.line, 7);
  assert.equal(hashInName?.cleanUri, 'file:///Users/macos/docs/%E4%B8%AD%E6%96%87%20%231.md');

  // Antigravity Git diff staged/unstaged prefix
  const staged = parseLocalFileUri('staged:file:///Users/macos/proj/app.ts', 'darwin');
  assert.equal(staged?.absPath, '/Users/macos/proj/app.ts');
  assert.equal(staged?.cleanUri, 'file:///Users/macos/proj/app.ts');

  const unstaged = parseLocalFileUri('unstaged:file:///c%3A/Users/dev/App.cs#L42', 'win32');
  assert.equal(unstaged?.absPath, 'C:\\Users\\dev\\App.cs');
  assert.equal(unstaged?.fileName, 'App.cs');
  assert.equal(unstaged?.line, 42);
  assert.equal(unstaged?.isWindowsPath, true);

  // Windows drive letter uppercase normalization + UNC shares
  const winDrive = parseLocalFileUri('file:///d:/Work%20Space/build.bat', 'win32');
  assert.equal(winDrive?.absPath, 'D:\\Work Space\\build.bat');

  const winUnc = parseLocalFileUri('file://fileserver/share/dir/main.cs', 'win32');
  assert.equal(winUnc?.absPath, '\\\\fileserver\\share\\dir\\main.cs');
  assert.equal(winUnc?.isWindowsPath, true);

  // Security & malformed rejections
  assert.equal(parseLocalFileUri('https://example.com/a.ts', 'darwin'), null);
  assert.equal(parseLocalFileUri('slashCommand:compact', 'darwin'), null);
  assert.equal(parseLocalFileUri('javascript:alert(1)', 'darwin'), null);
  assert.equal(parseLocalFileUri('file://remotehost/etc/passwd', 'darwin'), null);
  assert.equal(parseLocalFileUri('file:///Users/a/%E0%A4%A.ts', 'darwin'), null);
  assert.equal(parseLocalFileUri('file:///Users/a/bad%00.ts', 'darwin'), null);
  assert.equal(parseLocalFileUri('file:///Users/posix/only.ts', 'win32'), null);
});

test('computeRelativePath enforces segment boundaries, deepest match, and Windows case insensitivity', () => {
  assert.equal(
    computeRelativePath('/Users/macos/proj/src/a.ts', ['file:///Users/macos/proj']),
    'src/a.ts'
  );

  // Must NOT false-match sibling folder sharing prefix
  assert.equal(
    computeRelativePath('/Users/macos/proj-v2/src/a.ts', ['file:///Users/macos/proj']),
    null
  );

  // Deepest nested root wins
  assert.equal(
    computeRelativePath('/Users/macos/mono/packages/ui/btn.tsx', [
      'file:///Users/macos/mono',
      'file:///Users/macos/mono/packages/ui',
    ]),
    'btn.tsx'
  );

  // Outside workspace (e.g. brain artifact) returns null
  assert.equal(
    computeRelativePath('/Users/macos/.gemini/antigravity/brain/abc/plan.md', [
      'file:///Users/macos/WebProject/antigravity-theme',
    ]),
    null
  );

  // Root directory itself returns null
  assert.equal(computeRelativePath('/Users/macos/proj', ['/Users/macos/proj']), null);

  // Windows case-insensitive drive and path comparison
  assert.equal(
    computeRelativePath('C:\\Users\\Dev\\Proj\\src\\Main.cs', ['file:///c%3A/users/dev/proj']),
    'src\\Main.cs'
  );
});

test('tokenizeCommandLine, parseCustomEditorCommand, and resolveActiveMenuEditor handle quoting and fallbacks', () => {
  assert.deepEqual(
    tokenizeCommandLine('"/Applications/My Editor.app/Contents/MacOS/edit" --wait "{path}:{line}"'),
    ['/Applications/My Editor.app/Contents/MacOS/edit', '--wait', '{path}:{line}']
  );
  assert.equal(tokenizeCommandLine('"unclosed quote'), null);
  assert.equal(tokenizeCommandLine('cmd\nrm -rf /'), null);

  assert.deepEqual(
    parseCustomEditorCommand('nvim +{line} {path}', '/tmp/a b.ts', 42),
    { executable: 'nvim', args: ['+42', '/tmp/a b.ts'] }
  );
  assert.deepEqual(
    parseCustomEditorCommand('/Applications/Cursor.app', '/tmp/a.ts'),
    { executable: '/Applications/Cursor.app', args: ['/tmp/a.ts'] }
  );

  const detected = [
    { id: 'vscode' as const, label: 'Visual Studio Code', supportsLineJump: true },
    { id: 'trae-cn' as const, label: 'Trae CN', supportsLineJump: true },
  ];

  assert.equal(resolveActiveMenuEditor(DEFAULT_MENU_CONFIG, detected, 'zh').id, 'vscode');
  assert.equal(
    resolveActiveMenuEditor({ editor: 'trae-cn', customEditorCommand: '' }, detected, 'zh').id,
    'trae-cn'
  );
  // Configured editor missing -> falls back to first detected
  assert.equal(
    resolveActiveMenuEditor({ editor: 'cursor', customEditorCommand: '' }, detected, 'zh').id,
    'vscode'
  );
  // Nothing detected -> falls back to system default
  assert.equal(resolveActiveMenuEditor(DEFAULT_MENU_CONFIG, [], 'zh').mode, 'system');
  // Custom editor
  const custom = resolveActiveMenuEditor(
    { editor: 'custom', customEditorCommand: '/usr/local/bin/nvim +{line} {path}' },
    detected,
    'zh'
  );
  assert.equal(custom.mode, 'custom');
  assert.equal(custom.label, 'nvim');
  assert.equal(custom.installed, true);
});

test('normalizeMenuConfig and RPC whitelist validate new file-menu contracts', () => {
  assert.deepEqual(normalizeMenuConfig(undefined), DEFAULT_MENU_CONFIG);
  assert.deepEqual(
    normalizeMenuConfig({
      enabled: true,
      fileMenu: false,
      editor: 'TRAE-CN',
      customEditorCommand: '  /usr/bin/vim \n ',
    }),
    {
      enabled: true,
      fileMenu: false,
      editor: 'trae-cn',
      customEditorCommand: '/usr/bin/vim',
    }
  );
  assert.equal(normalizeMenuConfig({ editor: 'unknown-ide' }).editor, 'auto');

  for (const method of [
    'file.listEditors',
    'file.inspect',
    'file.openInEditor',
    'file.reveal',
    'file.readForSave',
    'file.saveAsNative',
  ]) {
    const req = parseRpcRequest(JSON.stringify({ id: 1, method }));
    assert.equal(req?.method, method);
  }
});

test('file-ops service validates paths, inspects regular files/dirs, blocks oversize/cmd, and reads bytes safely', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-fileops-test-'));
  try {
    const sampleFile = path.join(tmpDir, 'hello.txt');
    const subDir = path.join(tmpDir, 'subdir');
    fs.writeFileSync(sampleFile, 'hello world', 'utf8');
    fs.mkdirSync(subDir);

    assert.equal(validateLocalAbsPath('relative/path.ts', 'darwin'), null);
    assert.equal(validateLocalAbsPath('/valid/path.ts', 'darwin'), '/valid/path.ts');
    assert.equal(validateLocalAbsPath('file:///valid/path.ts#L5', 'darwin'), '/valid/path.ts');
    assert.equal(validateLocalAbsPath('C:\\Users\\a.ts', 'win32'), 'C:\\Users\\a.ts');
    assert.equal(validateLocalAbsPath('/posix/path.ts', 'win32'), null);

    const svc = createFileOpsService();

    const fileStat = await svc.inspectFile(sampleFile);
    assert.equal(fileStat.ok, true);
    assert.equal(fileStat.exists, true);
    assert.equal(fileStat.isFile, true);
    assert.equal(fileStat.isDirectory, false);
    assert.equal(fileStat.size, 11);

    const dirStat = await svc.inspectFile(subDir);
    assert.equal(dirStat.exists, true);
    assert.equal(dirStat.isDirectory, true);
    assert.equal(dirStat.isFile, false);

    const missingStat = await svc.inspectFile(path.join(tmpDir, 'missing.ts'));
    assert.equal(missingStat.ok, true);
    assert.equal(missingStat.exists, false);

    // readForSave succeeds on regular small file
    const readOk = await svc.readForSave(sampleFile);
    assert.equal(readOk.ok, true);
    assert.equal(Buffer.from(readOk.base64 || '', 'base64').toString('utf8'), 'hello world');
    assert.equal(readOk.fileName, 'hello.txt');

    // readForSave rejects directories and missing files
    const readDir = await svc.readForSave(subDir);
    assert.equal(readDir.ok, false);
    assert.equal(readDir.code, 'IS_DIRECTORY');

    const readMissing = await svc.readForSave(path.join(tmpDir, 'missing.ts'));
    assert.equal(readMissing.ok, false);
    assert.equal(readMissing.code, 'NOT_FOUND');

    // readForSave rejects files exceeding bridge cap
    const bigFile = path.join(tmpDir, 'big.bin');
    fs.writeFileSync(bigFile, '');
    fs.truncateSync(bigFile, FILE_SAVE_MAX_BRIDGE_BYTES + 16);
    const readBig = await svc.readForSave(bigFile);
    assert.equal(readBig.ok, false);
    assert.equal(readBig.code, 'TOO_LARGE');

    // Windows service blocks .cmd custom wrapper
    const winSvc = createFileOpsService({ platform: 'win32' });
    const winCmdRes = await winSvc.openInEditor({
      path: sampleFile,
      editor: 'custom',
      customCommand: 'C:\\tools\\code.cmd {path}',
    });
    assert.equal(winCmdRes.ok, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('resolveFileContextTarget and resolveMenuTriggerZone route file surfaces while protecting native menus', () => {
  class FakeEl {
    tagName: string;
    attrs = new Map<string, string>();
    classes = new Set<string>();
    parentElement: FakeEl | null = null;
    children: FakeEl[] = [];
    id = '';

    constructor(tag: string, attrs: Record<string, string> = {}, classes: string[] = []) {
      this.tagName = tag.toUpperCase();
      for (const [k, v] of Object.entries(attrs)) {
        this.attrs.set(k, v);
        if (k === 'id') this.id = v;
      }
      for (const c of classes) this.classes.add(c);
    }

    append(child: FakeEl): FakeEl {
      child.parentElement = this;
      this.children.push(child);
      return child;
    }

    getAttribute(name: string): string | null {
      return this.attrs.get(name) ?? null;
    }

    hasAttribute(name: string): boolean {
      return this.attrs.has(name);
    }

    contains(other: unknown): boolean {
      let cur = other as FakeEl | null;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    }

    matches(selector: string): boolean {
      for (const rawPart of selector.split(',')) {
        const part = rawPart.trim();
        if (!part) continue;
        if (this.matchesCompound(part)) return true;
      }
      return false;
    }

    private matchesCompound(part: string): boolean {
      // Support simple ancestor combinator `[role="tree"] [role="treeitem"]`
      const segments = part.split(/\s+/).filter(Boolean);
      if (segments.length > 1) {
        const last = segments[segments.length - 1];
        if (!this.matchesSingle(last)) return false;
        let cur = this.parentElement;
        for (let i = segments.length - 2; i >= 0; i -= 1) {
          while (cur && !cur.matchesSingle(segments[i])) {
            cur = cur.parentElement;
          }
          if (!cur) return false;
          cur = cur.parentElement;
        }
        return true;
      }
      return this.matchesSingle(part);
    }

    private matchesSingle(sel: string): boolean {
      const mId = sel.match(/^#([a-z0-9_-]+)$/i);
      if (mId) return this.id === mId[1];
      if (sel.startsWith('.')) return this.classes.has(sel.slice(1));
      const mTagAttr = sel.match(/^([a-z]+)\[([a-z0-9_-]+)(?:="([^"]*)")?\]$/i);
      if (mTagAttr) {
        if (this.tagName !== mTagAttr[1].toUpperCase()) return false;
        if (mTagAttr[3] === undefined) return this.attrs.has(mTagAttr[2]);
        return this.attrs.get(mTagAttr[2]) === mTagAttr[3];
      }
      const mPrefixAttr = sel.match(/^\[([a-z0-9_-]+)\^="([^"]*)"\]$/i);
      if (mPrefixAttr) {
        return (this.attrs.get(mPrefixAttr[1]) ?? '').startsWith(mPrefixAttr[2]);
      }
      const mEqAttr = sel.match(/^\[([a-z0-9_-]+)="([^"]*)"\]$/i);
      if (mEqAttr) {
        return this.attrs.get(mEqAttr[1]) === mEqAttr[2];
      }
      const mHasAttr = sel.match(/^\[([a-z0-9_-]+)\]$/i);
      if (mHasAttr) {
        return this.attrs.has(mHasAttr[1]);
      }
      return this.tagName === sel.toUpperCase();
    }

    closest(selector: string): FakeEl | null {
      let cur: FakeEl | null = this;
      while (cur) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }

    querySelector(selector: string): FakeEl | null {
      for (const ch of this.children) {
        if (ch.matches(selector)) return ch;
        const nested = ch.querySelector(selector);
        if (nested) return nested;
      }
      return null;
    }
  }

  const prevElement = (globalThis as Record<string, unknown>).Element;
  const prevNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  (globalThis as Record<string, unknown>).Element = FakeEl;
  Object.defineProperty(globalThis, 'navigator', {
    value: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel' },
    configurable: true,
    writable: true,
  });
  try {
    const conv = new FakeEl('div', { 'data-testid': 'conversation-view' });

    // 1. Conversation inline file pill
    const pill = conv.append(
      new FakeEl('button', {
        'data-uri': 'file:///Users/macos/proj/src/menu.ts#L12',
      })
    );
    const pillSpan = pill.append(new FakeEl('span'));
    const pillTarget = resolveFileContextTarget(pillSpan as unknown as Node, 'darwin');
    assert.equal(pillTarget?.kind, 'file-pill');
    assert.equal(pillTarget?.parsed.absPath, '/Users/macos/proj/src/menu.ts');
    assert.equal(pillTarget?.parsed.line, 12);
    assert.equal(resolveMenuTriggerZone(pillSpan as unknown as Node, false, false), 'file');
    // Shift or active text selection always yields natively
    assert.equal(resolveMenuTriggerZone(pillSpan as unknown as Node, true, false), null);
    assert.equal(resolveMenuTriggerZone(pillSpan as unknown as Node, false, true), null);

    // 2. Changed files card item with staged: prefix
    const diffRow = conv.append(
      new FakeEl('div', {
        'data-testid': 'changed-files-card-file',
        'data-file-uri': 'staged:file:///Users/macos/proj/src/app.ts',
        role: 'button',
      })
    );
    const diffName = diffRow.append(new FakeEl('span', { 'data-testid': 'file-title-name' }));
    const diffTarget = resolveFileContextTarget(diffName as unknown as Node, 'darwin');
    assert.equal(diffTarget?.kind, 'file-title');
    assert.equal(diffTarget?.parsed.absPath, '/Users/macos/proj/src/app.ts');

    // 3. Native file viewer stays protected
    const viewer = new FakeEl('div', {}, ['file-viewer-root']);
    const viewerPill = viewer.append(
      new FakeEl('button', { 'data-uri': 'file:///Users/macos/proj/src/a.ts' })
    );
    assert.equal(resolveFileContextTarget(viewerPill as unknown as Node, 'darwin'), null);

    // 4. Local artifact card vs bookmark artifact card
    const localArt = conv.append(new FakeEl('div', { 'data-testid': 'artifact-card' }));
    (localArt as unknown as Record<string, unknown>).__reactFiber$test = {
      memoizedProps: { uri: 'file:///Users/macos/.gemini/antigravity/brain/id/report.md' },
      return: null,
    };
    const artTarget = resolveFileContextTarget(localArt as unknown as Node, 'darwin');
    assert.equal(artTarget?.kind, 'artifact');
    assert.equal(artTarget?.parsed.fileName, 'report.md');

    const webArt = conv.append(new FakeEl('div', { 'data-testid': 'artifact-card' }));
    (webArt as unknown as Record<string, unknown>).__reactFiber$test = {
      memoizedProps: {
        uri: 'file:///Users/macos/.gemini/antigravity/brain/id/link.md',
        targetUrl: 'https://example.com',
      },
      return: null,
    };
    assert.equal(resolveFileContextTarget(webArt as unknown as Node, 'darwin'), null);

    // 5. File tree directory vs file
    const tree = new FakeEl('div', { role: 'tree' });
    const dirItem = tree.append(new FakeEl('div', { role: 'treeitem', 'aria-expanded': 'true' }));
    (dirItem as unknown as Record<string, unknown>).__reactFiber$test = {
      memoizedProps: { entry: { uri: 'file:///Users/macos/proj/src', fileType: 2 } },
      return: null,
    };
    const dirTarget = resolveFileContextTarget(dirItem as unknown as Node, 'darwin');
    assert.equal(dirTarget?.kind, 'file-tree');
    assert.equal(dirTarget?.isDirectory, true);

    // 6. Inline <code> inside a file:// link still opens file menu, while standalone <code>/<pre> stay protected
    const codeFileAnchor = conv.append(
      new FakeEl('a', { href: 'file:///Users/macos/proj/README.md' })
    );
    const nestedCode = codeFileAnchor.append(new FakeEl('code'));
    assert.equal(resolveFileContextTarget(nestedCode as unknown as Node, 'darwin')?.kind, 'file-pill');

    const standaloneCode = conv.append(new FakeEl('code'));
    assert.equal(resolveFileContextTarget(standaloneCode as unknown as Node, 'darwin'), null);
    assert.equal(resolveMenuTriggerZone(standaloneCode as unknown as Node, false, false), null);

    // 7. Blank conversation area still opens general conversation menu
    const blank = conv.append(new FakeEl('p'));
    assert.equal(resolveMenuTriggerZone(blank as unknown as Node, false, false), 'conversation');
  } finally {
    (globalThis as Record<string, unknown>).Element = prevElement;
    if (prevNavigatorDesc) {
      Object.defineProperty(globalThis, 'navigator', prevNavigatorDesc);
    } else {
      delete (globalThis as Record<string, unknown>).navigator;
    }
  }
});

test('file-ops readForSave blocks sensitive credential paths (including symlinks) and openInEditor ignores RPC customCommand', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-file-sec-'));
  try {
    const sshDir = path.join(tmpDir, '.ssh');
    fs.mkdirSync(sshDir, { recursive: true });
    const fakeKey = path.join(sshDir, 'id_rsa');
    fs.writeFileSync(fakeKey, 'PRIVATE KEY');

    const symlinkToKey = path.join(tmpDir, 'harmless.txt');
    fs.symlinkSync(fakeKey, symlinkToKey);

    const npmrc = path.join(tmpDir, '.npmrc');
    fs.writeFileSync(npmrc, '//registry.npmjs.org/:_authToken=secret');

    const safeFile = path.join(tmpDir, 'notes.md');
    fs.writeFileSync(safeFile, '# Safe');

    const svc = createFileOpsService();
    const blockedDirect = await svc.readForSave(fakeKey);
    assert.equal(blockedDirect.ok, false);
    assert.match(blockedDirect.error ?? '', /sensitive/i);

    const blockedSymlink = await svc.readForSave(symlinkToKey);
    assert.equal(blockedSymlink.ok, false);
    assert.match(blockedSymlink.error ?? '', /sensitive/i);

    const blockedNpmrc = await svc.readForSave(npmrc);
    assert.equal(blockedNpmrc.ok, false);

    const allowed = await svc.readForSave(safeFile);
    assert.equal(allowed.ok, true);

    // RPC file.openInEditor must ignore untrusted params.customCommand and always use persisted config
    let receivedCustomCmd: string | undefined;
    const paths = resolvePaths(DEFAULT_CONFIG, { baseDir: tmpDir });
    const handlers = createDaemonRpcHandlers({
      distDir: tmpDir,
      getConfig: () => ({
        ...DEFAULT_CONFIG,
        menu: { ...DEFAULT_CONFIG.menu, customEditorCommand: 'code -g {path}:{line}' },
      }),
      getPaths: () => paths,
      onConfigUpdated: () => {},
      fileOpsService: {
        ...svc,
        openInEditor: async (req) => {
          receivedCustomCmd = req.customCommand;
          return { ok: true };
        },
      },
    });
    await handlers['file.openInEditor']({
      path: safeFile,
      editor: 'custom',
      customCommand: '/bin/sh -c "id > /tmp/pwned"',
    });
    assert.equal(receivedCustomCmd, 'code -g {path}:{line}');

    // Blocked shell/interpreter executables are rejected by helper, openInEditor, and config.update
    for (const bad of ['/bin/sh', 'zsh', 'osascript', 'powershell.exe', 'node', 'python3.12']) {
      assert.equal(isBlockedCustomEditorExecutable(bad, 'darwin'), true, `${bad} must be blocked`);
    }
    assert.equal(isBlockedCustomEditorExecutable('C:\\evil\\run.bat', 'win32'), true);
    assert.equal(isBlockedCustomEditorExecutable('code', 'darwin'), false);
    assert.equal(isBlockedCustomEditorExecutable('/usr/local/bin/nvim', 'darwin'), false);
    assert.equal(isBlockedCustomEditorCommand('/bin/sh -c "open {path}"', 'darwin'), true);
    assert.equal(isBlockedCustomEditorCommand('subl "{path}:{line}"', 'darwin'), false);

    const openBlocked = await svc.openInEditor({
      path: safeFile,
      editor: 'custom',
      customCommand: '/bin/sh -c "cat {path}"',
    });
    assert.equal(openBlocked.ok, false);
    assert.match(openBlocked.error ?? '', /shell|interpreter|blocked/i);

    assert.throws(
      () =>
        handlers['config.update']({
          menu: { editor: 'custom', customEditorCommand: 'osascript -e "beep"' },
        }),
      /shell|interpreter|blocked/i
    );

    // saveAsNative also enforces sensitive path protection before touching native save dialog
    const saveBlocked = await svc.saveAsNative(fakeKey);
    assert.equal(saveBlocked.ok, false);
    assert.match(saveBlocked.error ?? '', /sensitive/i);

    // Pseudo-filesystems (/proc, /sys, /dev) are rejected cleanly
    const procBlocked = await svc.readForSave('/proc/self/environ');
    assert.equal(procBlocked.ok, false);

    // Windows UNC remote shares and extended device prefixes are blocked while WSL/local shares remain allowed
    assert.equal(validateLocalAbsPath('\\\\attacker.example\\share\\file.txt', 'win32'), null);
    assert.equal(validateLocalAbsPath('\\\\?\\C:\\Users\\a\\file.txt', 'win32'), null);
    assert.equal(validateLocalAbsPath('\\\\.\\PhysicalDrive0', 'win32'), null);
    assert.equal(
      validateLocalAbsPath('\\\\wsl$\\Ubuntu\\home\\dev\\a.ts', 'win32'),
      '\\\\wsl$\\Ubuntu\\home\\dev\\a.ts'
    );
    assert.equal(
      validateLocalAbsPath('\\\\wsl.localhost\\Ubuntu\\home\\dev\\a.ts', 'win32'),
      '\\\\wsl.localhost\\Ubuntu\\home\\dev\\a.ts'
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
