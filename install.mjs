#!/usr/bin/env node
/**
 * Zero-dependency GitHub Release bootstrap installer for antigravity-theme.
 * Keeps APP_ID / GITHUB_OWNER / GITHUB_REPO aligned with src/shared/app-meta.ts.
 *
 * Usage:
 *   curl -fsSL https://raw.githubusercontent.com/YoYoSenRan/antigravity-theme/main/install.mjs | node
 *   curl -fsSL https://raw.githubusercontent.com/YoYoSenRan/antigravity-theme/main/install.mjs | node - --with-launcher
 *   irm https://raw.githubusercontent.com/YoYoSenRan/antigravity-theme/main/install.mjs | node
 */
void (async () => {
  const [crypto, fs, os, path, cp] = await Promise.all([
    import('node:crypto'),
    import('node:fs'),
    import('node:os'),
    import('node:path'),
    import('node:child_process'),
  ]);

  const APP_ID = 'antigravity-theme';
  const GITHUB_OWNER = 'YoYoSenRan';
  const GITHUB_REPO = 'antigravity-theme';
  const MIN_NODE_VERSION = '22.13.0';
  const BUNDLE_FILES = ['cli.mjs', 'daemon.mjs', 'runtime.bundle.js', 'styles.bundle.css'];
  const RELEASE_BASE = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`;

  const parseTuple = (raw) => {
    const m = String(raw || '')
      .trim()
      .replace(/^v/i, '')
      .match(/^(\d+)\.(\d+)\.(\d+)/);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  };

  const isVersionAtLeast = (current, minimum) => {
    const a = parseTuple(current);
    const b = parseTuple(minimum);
    if (!a || !b) return false;
    for (let i = 0; i < 3; i += 1) {
      if (a[i] !== b[i]) return a[i] > b[i];
    }
    return true;
  };

  const assetUrl = (fileName, tag) =>
    tag
      ? `${RELEASE_BASE}/download/${encodeURIComponent(tag)}/${fileName}`
      : `${RELEASE_BASE}/latest/download/${fileName}`;

  const rawArgs = process.argv.slice(2).filter((a) => a !== '--');
  if (rawArgs.includes('-h') || rawArgs.includes('--help')) {
    console.log(`${APP_ID} online installer

Usage:
  curl -fsSL https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/main/install.mjs | node
  curl -fsSL https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/main/install.mjs | node - [options]

Options:
  --tag <vX.Y.Z>       Install a specific GitHub Release tag (default: latest)
  --with-launcher      (macOS) Create an independent .app launcher in ~/Applications
  --no-auto-relaunch   Disable cold-start CDP auto-relaunch in config.json
  --no-service         Deploy bundles without registering OS background service
`);
    return;
  }

  if (!isVersionAtLeast(process.versions.node, MIN_NODE_VERSION)) {
    console.error(
      `[${APP_ID}] Node.js >= ${MIN_NODE_VERSION} is required (current: ${process.version}).`
    );
    process.exit(1);
  }

  let tag = null;
  const passThroughArgs = [];
  for (let i = 0; i < rawArgs.length; i += 1) {
    const arg = rawArgs[i];
    if (arg === '--tag' && i + 1 < rawArgs.length) {
      tag = rawArgs[++i];
    } else if (arg.startsWith('--tag=')) {
      tag = arg.slice('--tag='.length);
    } else {
      passThroughArgs.push(arg);
    }
  }

  const fetchOrThrow = async (url, timeoutMs) => {
    const res = await fetch(url, {
      headers: { 'User-Agent': `${APP_ID}-bootstrap-installer` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} downloading ${url}`);
    }
    return res;
  };

  const manifestUrl = assetUrl('manifest.json', tag);
  console.log(`[${APP_ID}] Fetching release manifest (${tag || 'latest'})...`);
  const manifestRes = await fetchOrThrow(manifestUrl, 15_000);
  const manifest = await manifestRes.json();

  if (
    !manifest ||
    typeof manifest !== 'object' ||
    typeof manifest.version !== 'string' ||
    !manifest.files ||
    typeof manifest.files !== 'object'
  ) {
    throw new Error('Remote manifest.json is invalid.');
  }

  const requiredNode =
    typeof manifest.minNodeVersion === 'string' && manifest.minNodeVersion.trim()
      ? manifest.minNodeVersion.trim()
      : MIN_NODE_VERSION;
  if (!isVersionAtLeast(process.versions.node, requiredNode)) {
    throw new Error(
      `Release v${manifest.version} requires Node.js >= ${requiredNode} (current: ${process.version}).`
    );
  }

  console.log(`[${APP_ID}] Downloading and verifying v${manifest.version}...`);
  const downloaded = await Promise.all(
    BUNDLE_FILES.map(async (name) => {
      const expected = manifest.files[name];
      if (!expected || typeof expected.sha256 !== 'string' || typeof expected.bytes !== 'number') {
        throw new Error(`Manifest missing integrity metadata for ${name}`);
      }
      const res = await fetchOrThrow(assetUrl(name, tag), 20_000);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.byteLength !== expected.bytes) {
        throw new Error(`Size mismatch for ${name}: expected ${expected.bytes}B, got ${buf.byteLength}B`);
      }
      const actualHash = crypto.createHash('sha256').update(buf).digest('hex');
      if (actualHash !== expected.sha256) {
        throw new Error(`SHA-256 mismatch for ${name}: expected ${expected.sha256}, got ${actualHash}`);
      }
      return [name, buf];
    })
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `${APP_ID}-install-`));
  try {
    for (const [name, buf] of downloaded) {
      const dest = path.join(tmpDir, name);
      fs.writeFileSync(dest, buf);
      if (name === 'cli.mjs' && process.platform !== 'win32') {
        fs.chmodSync(dest, 0o755);
      }
    }
    fs.writeFileSync(path.join(tmpDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    const result = cp.spawnSync(
      process.execPath,
      [path.join(tmpDir, 'cli.mjs'), 'install', ...passThroughArgs],
      { stdio: 'inherit' }
    );
    if (result.error) throw result.error;
    process.exitCode = result.status ?? 1;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error(`[antigravity-theme] Install failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
