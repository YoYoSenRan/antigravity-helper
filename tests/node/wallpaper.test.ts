import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolvePaths } from '../../src/node/core/paths.ts';
import { computeCoreReloadSignature, createDaemonRpcHandlers } from '../../src/node/core/runner.ts';
import { ensureConfigFile, loadConfig } from '../../src/node/core/store.ts';
import { createWallpaperStore } from '../../src/node/features/wallpaper.ts';
import {
  computeWallpaperSurfaceTokens,
  isOpaqueCssBg,
  isOpaqueLinearGradient,
} from '../../src/runtime/features/wallpaper/index.ts';
import { DEFAULT_CONFIG, normalizeConfig } from '../../src/shared/core/config.ts';
import {
  DEFAULT_WALLPAPER_CONFIG,
  estimateBase64DecodedBytes,
  formatWallpaperBytes,
  isDefaultWallpaperVisualParams,
  normalizeWallpaperConfig,
  resolveAllowedWallpaperExt,
  sanitizeWallpaperFilename,
  verifyWallpaperMagicBytes,
  type WallpaperStateSnapshot,
} from '../../src/shared/features/wallpaper.ts';

// Minimal valid 1x1 PNG bytes
const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);
const VALID_JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const VALID_GIF89 = Buffer.from('GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;', 'binary');
const VALID_WEBP = Buffer.from('RIFF\x1a\x00\x00\x00WEBPVP8 \x0e\x00\x00\x000\x01\x00\x9d\x01*\x01\x00\x01\x00', 'binary');
const VALID_AVIF_MAJOR = Buffer.from([
  0x00, 0x00, 0x00, 0x14, // box size 20
  0x66, 0x74, 0x79, 0x70, // ftyp
  0x61, 0x76, 0x69, 0x66, // avif
  0x00, 0x00, 0x00, 0x00, // minor version
  0x6d, 0x69, 0x66, 0x31, // mif1
]);
const VALID_AVIF_COMPAT = Buffer.from([
  0x00, 0x00, 0x00, 0x18, // box size 24
  0x66, 0x74, 0x79, 0x70, // ftyp
  0x6d, 0x69, 0x66, 0x31, // mif1
  0x00, 0x00, 0x00, 0x00,
  0x6d, 0x69, 0x61, 0x66, // miaf
  0x61, 0x76, 0x69, 0x66, // avif
]);
const FAKE_MP4_AS_AVIF = Buffer.from([
  0x00, 0x00, 0x00, 0x14,
  0x66, 0x74, 0x79, 0x70, // ftyp
  0x69, 0x73, 0x6f, 0x6d, // isom
  0x00, 0x00, 0x02, 0x00,
  0x69, 0x73, 0x6f, 0x32, // iso2
]);

test('normalizeWallpaperConfig clamps bounds and rejects invalid values', () => {
  assert.deepEqual(normalizeWallpaperConfig(null), DEFAULT_WALLPAPER_CONFIG);
  assert.deepEqual(normalizeWallpaperConfig('bad'), DEFAULT_WALLPAPER_CONFIG);

  const valid = normalizeWallpaperConfig({
    enabled: true,
    scope: 'WINDOW',
    fit: 'CONTAIN',
    opacity: 0.625,
    blurPx: 11.6,
    scrim: 0.3,
    replyCard: false,
    surfaceOpacity: 0.444,
  });
  assert.deepEqual(valid, {
    enabled: true,
    scope: 'window',
    fit: 'contain',
    opacity: 0.63,
    blurPx: 12,
    scrim: 0.3,
    replyCard: false,
    surfaceOpacity: 0.44,
  });

  assert.equal(normalizeWallpaperConfig({ fit: 'FILL' }).fit, 'fill');
  assert.equal(normalizeWallpaperConfig({ fit: 'tile' }).fit, 'tile');
  assert.equal(normalizeWallpaperConfig({ fit: 'none' }).fit, 'none');
  // Legacy surfaceMode migration
  assert.equal(normalizeWallpaperConfig({ surfaceMode: 'none' }).replyCard, false);
  assert.equal(normalizeWallpaperConfig({ surfaceMode: 'card' }).replyCard, true);
  assert.equal(normalizeWallpaperConfig({ surfaceMode: 'column' }).replyCard, true);

  const clamped = normalizeWallpaperConfig({
    enabled: 'yes',
    scope: 'fullscreen',
    fit: 'stretch',
    opacity: 99,
    blurPx: -8,
    scrim: 2,
    replyCard: 'bogus',
    surfaceOpacity: -0.5,
  });
  assert.deepEqual(clamped, {
    enabled: false,
    scope: 'chat',
    fit: 'cover',
    opacity: 0.85,
    blurPx: 0,
    scrim: 0.85,
    replyCard: true,
    surfaceOpacity: 0,
  });

  assert.equal(isDefaultWallpaperVisualParams(DEFAULT_WALLPAPER_CONFIG), true);
  assert.equal(isDefaultWallpaperVisualParams(valid), false);
  assert.equal(formatWallpaperBytes(500), '1 KB');
  assert.equal(formatWallpaperBytes(1_500_000), '1.43 MB');
  assert.equal(sanitizeWallpaperFilename('../../etc/passwd\n.png', '.png'), 'passwd.png');
  assert.equal(resolveAllowedWallpaperExt('photo.SVG', 'image/svg+xml'), null);
  assert.equal(resolveAllowedWallpaperExt('photo.webp'), '.webp');
  assert.equal(estimateBase64DecodedBytes(VALID_PNG.toString('base64')), VALID_PNG.byteLength);
});

test('verifyWallpaperMagicBytes validates all supported image formats and blocks spoofing', () => {
  assert.equal(verifyWallpaperMagicBytes('.png', VALID_PNG), true);
  assert.equal(verifyWallpaperMagicBytes('.jpg', VALID_JPG), true);
  assert.equal(verifyWallpaperMagicBytes('.jpeg', VALID_JPG), true);
  assert.equal(verifyWallpaperMagicBytes('.gif', VALID_GIF89), true);
  assert.equal(verifyWallpaperMagicBytes('.webp', VALID_WEBP), true);
  assert.equal(verifyWallpaperMagicBytes('.avif', VALID_AVIF_MAJOR), true);
  assert.equal(verifyWallpaperMagicBytes('.avif', VALID_AVIF_COMPAT), true);

  // Spoofed extensions & non-image payloads
  assert.equal(verifyWallpaperMagicBytes('.png', VALID_JPG), false);
  assert.equal(verifyWallpaperMagicBytes('.jpg', VALID_PNG), false);
  assert.equal(verifyWallpaperMagicBytes('.webp', Buffer.from('RIFF1234AVI ')), false);
  assert.equal(verifyWallpaperMagicBytes('.avif', FAKE_MP4_AS_AVIF), false);
  assert.equal(verifyWallpaperMagicBytes('.png', Buffer.from('<svg></svg>')), false);
  assert.equal(verifyWallpaperMagicBytes('.gif', Buffer.from('GIF')), false);
});

test('createWallpaperStore manages uploads, stale cleanup, hash cache hits, symlink blocks, and serialized writes', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-wp-store-'));
  try {
    const paths = resolvePaths(undefined, {
      homeDir: root,
      baseDir: path.join(root, '.antigravity-helper'),
      platform: 'darwin',
    });
    const store = createWallpaperStore();

    assert.equal(store.readMeta(paths), null);
    const noMedia = await store.readMediaBase64(paths);
    assert.equal(noMedia.ok, false);
    if (!noMedia.ok) assert.equal(noMedia.code, 'no-media');

    // Reject SVG and spoofed magic bytes
    const badExt = await store.saveUpload(paths, {
      filename: 'evil.svg',
      mimeType: 'image/svg+xml',
      base64: Buffer.from('<svg/>').toString('base64'),
    });
    assert.equal(badExt.ok, false);
    if (!badExt.ok) assert.equal(badExt.code, 'unsupported-format');

    const badMagic = await store.saveUpload(paths, {
      filename: 'fake.png',
      mimeType: 'image/png',
      base64: Buffer.from('not-a-png-file-at-all').toString('base64'),
    });
    assert.equal(badMagic.ok, false);
    if (!badMagic.ok) assert.equal(badMagic.code, 'invalid-magic-bytes');

    // Reject oversized GIF (> 8 MB) without allocating huge buffers
    const fakeHugeGifBase64 = 'A'.repeat(12 * 1024 * 1024);
    const tooBig = await store.saveUpload(paths, {
      filename: 'huge.gif',
      mimeType: 'image/gif',
      base64: fakeHugeGifBase64,
    });
    assert.equal(tooBig.ok, false);
    if (!tooBig.ok) assert.equal(tooBig.code, 'file-too-large');

    // Upload valid PNG
    const savedPng = await store.saveUpload(paths, {
      filename: 'desk/nebula.png',
      mimeType: 'image/png',
      width: 1920,
      height: 1080,
      base64: VALID_PNG.toString('base64'),
    });
    assert.equal(savedPng.ok, true);
    if (!savedPng.ok) return;
    assert.equal(savedPng.meta.filename, 'nebula.png');
    assert.equal(savedPng.meta.ext, '.png');
    assert.equal(savedPng.meta.width, 1920);
    assert.equal(savedPng.meta.height, 1080);
    assert.ok(fs.existsSync(path.join(paths.wallpaperDir, 'current.png')));

    // Hash cache hit returns unchanged without base64 payload
    const hit = await store.readMediaBase64(paths, savedPng.meta.hash);
    assert.equal(hit.ok, true);
    if (hit.ok) {
      assert.equal(hit.unchanged, true);
      assert.equal(hit.base64, undefined);
    }

    // Full read returns matching base64
    const full = await store.readMediaBase64(paths);
    assert.equal(full.ok, true);
    if (full.ok) {
      assert.equal(full.base64, VALID_PNG.toString('base64'));
      assert.equal(full.mimeType, 'image/png');
    }

    // Concurrent uploads serialize cleanly and clean up stale extension file
    const [r1, r2] = await Promise.all([
      store.saveUpload(paths, {
        filename: 'first.gif',
        mimeType: 'image/gif',
        base64: VALID_GIF89.toString('base64'),
      }),
      store.saveUpload(paths, {
        filename: 'second.jpg',
        mimeType: 'image/jpeg',
        width: 1280,
        height: 720,
        base64: VALID_JPG.toString('base64'),
      }),
    ]);
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    assert.equal(fs.existsSync(path.join(paths.wallpaperDir, 'current.png')), false);
    assert.equal(fs.existsSync(path.join(paths.wallpaperDir, 'current.gif')), false);
    assert.equal(fs.existsSync(path.join(paths.wallpaperDir, 'current.jpg')), true);
    assert.equal(store.readMeta(paths)?.ext, '.jpg');

    // Symlink tampering on media file is blocked by readMeta
    const targetOutside = path.join(root, 'outside.jpg');
    fs.writeFileSync(targetOutside, VALID_JPG);
    const mediaJpgPath = path.join(paths.wallpaperDir, 'current.jpg');
    fs.unlinkSync(mediaJpgPath);
    let symlinkCreated = false;
    try {
      fs.symlinkSync(targetOutside, mediaJpgPath);
      symlinkCreated = true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      // Non-elevated Windows environments without Developer Mode forbid file symlinks.
      if (process.platform !== 'win32' || code !== 'EPERM') {
        throw err;
      }
    }
    if (symlinkCreated) {
      assert.equal(store.readMeta(paths), null);
      fs.unlinkSync(mediaJpgPath);
    }

    // Clear removes metadata cleanly
    await store.clear(paths);
    assert.equal(store.readMeta(paths), null);
    assert.equal(fs.existsSync(paths.wallpaperMetaFile), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('computeCoreReloadSignature ignores wallpaper tweaks while RPC wallpaper actions skip full reload', async () => {
  const baseSig = computeCoreReloadSignature({
    config: DEFAULT_CONFIG,
    i18nOverrides: {},
    runtimeJs: 'console.log(1)',
    cssText: 'body{}',
  });
  const wpChangedConfig = normalizeConfig({
    wallpaper: { enabled: true, scope: 'window', opacity: 0.72, blurPx: 14, scrim: 0.2 },
  });
  const afterWpSig = computeCoreReloadSignature({
    config: wpChangedConfig,
    i18nOverrides: {},
    runtimeJs: 'console.log(1)',
    cssText: 'body{}',
  });
  assert.equal(afterWpSig, baseSig, 'wallpaper config edits must not change full-reload signature');

  const coreChangedSig = computeCoreReloadSignature({
    config: normalizeConfig({ i18n: { enabled: false } }),
    i18nOverrides: {},
    runtimeJs: 'console.log(1)',
    cssText: 'body{}',
  });
  assert.notEqual(coreChangedSig, baseSig, 'core config edits must still trigger full reload');

  // Verify RPC handlers route wallpaper changes to onWallpaperUpdated without invoking onConfigUpdated
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agt-wp-rpc-'));
  try {
    const paths = resolvePaths(undefined, {
      homeDir: root,
      baseDir: path.join(root, '.antigravity-helper'),
      platform: 'darwin',
    });
    let activeConfig = ensureConfigFile(paths.configFile);
    let fullReloadCalls = 0;
    const wallpaperEvents: WallpaperStateSnapshot[] = [];

    const handlers = createDaemonRpcHandlers({
      distDir: root,
      getConfig: () => activeConfig,
      getPaths: () => paths,
      onConfigUpdated: (next) => {
        activeConfig = next;
        fullReloadCalls += 1;
      },
      onWallpaperUpdated: (next, snap) => {
        activeConfig = next;
        wallpaperEvents.push(snap);
      },
    });

    const uploadRes = await handlers['wallpaper.upload']({
      filename: 'hero.png',
      mimeType: 'image/png',
      width: 100,
      height: 100,
      base64: VALID_PNG.toString('base64'),
    });
    assert.equal(uploadRes.ok, true);
    assert.equal(fullReloadCalls, 0);
    assert.equal(wallpaperEvents.length, 1);
    assert.equal(activeConfig.wallpaper.enabled, true);
    assert.equal(loadConfig(paths.configFile).wallpaper.enabled, true);

    const updateSnap = await handlers['wallpaper.update']({
      scope: 'window',
      opacity: 0.42,
      blurPx: 8,
    });
    assert.equal(fullReloadCalls, 0);
    assert.equal(wallpaperEvents.length, 2);
    assert.equal(updateSnap.config.scope, 'window');
    assert.equal(updateSnap.config.opacity, 0.42);
    assert.equal(updateSnap.config.blurPx, 8);
    assert.equal(loadConfig(paths.configFile).wallpaper.scope, 'window');

    const cfgSnap = await handlers['config.get'](undefined);
    assert.equal(cfgSnap.wallpaperMedia?.filename, 'hero.png');

    const cleared = await handlers['wallpaper.clear'](undefined);
    assert.equal(cleared.media, null);
    assert.equal(fullReloadCalls, 0);
    assert.equal(wallpaperEvents.length, 3);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('wallpaper backdrop detectors handle opaque colors, percentage alphas, and split-pane linear gradients', () => {
  assert.equal(isOpaqueCssBg(''), false);
  assert.equal(isOpaqueCssBg('transparent'), false);
  assert.equal(isOpaqueCssBg('rgba(0, 0, 0, 0)'), false);
  assert.equal(isOpaqueCssBg('rgba(36, 39, 58, 0.01)'), false);
  assert.equal(isOpaqueCssBg('rgb(36 39 58 / 1%)'), false);
  assert.equal(isOpaqueCssBg('oklab(0.3 0 0 / 0)'), false);
  assert.equal(isOpaqueCssBg('rgb(36, 39, 58)'), true);
  assert.equal(isOpaqueCssBg('color(srgb 0.17 0.18 0.25)'), true);
  assert.equal(isOpaqueCssBg('rgba(36, 39, 58, 0.7)'), true);

  assert.equal(isOpaqueLinearGradient('none'), false);
  assert.equal(
    isOpaqueLinearGradient('radial-gradient(62% 38% at 50% 0%, rgba(198, 160, 246, 0.11) 0%, transparent 100%)'),
    false
  );
  assert.equal(
    isOpaqueLinearGradient('linear-gradient(rgba(0, 0, 0, 0) 0%, rgba(0, 0, 0, 0.05) 100%)'),
    false
  );
  assert.equal(
    isOpaqueLinearGradient('linear-gradient(rgba(0, 0, 0, 0) 40px, rgb(36, 39, 58) 40px)'),
    true
  );
  assert.equal(
    isOpaqueLinearGradient('linear-gradient(transparent 40px, #24273a 40px)'),
    true
  );
});

test('computeWallpaperSurfaceTokens maintains surface opacity hierarchy and crisp 0%/100% endpoints', () => {
  const clear = computeWallpaperSurfaceTokens(0, 'dark');
  assert.equal(clear.panel, '0%');
  assert.equal(clear.card, '0%');
  assert.equal(clear.chrome, '0%');
  assert.equal(clear.blurVal, 'none');

  const solid = computeWallpaperSurfaceTokens(1, 'light');
  assert.equal(solid.panel, '100%');
  assert.equal(solid.card, '100%');
  assert.equal(solid.chrome, '100%');
  assert.equal(solid.blurVal, 'none');

  const midDark = computeWallpaperSurfaceTokens(0.68, 'dark');
  const midLight = computeWallpaperSurfaceTokens(0.68, 'light');
  const num = (v: string) => Number.parseInt(v, 10);
  assert.ok(num(midDark.elevated) > num(midDark.panel));
  assert.ok(num(midDark.panel) > num(midDark.chrome));
  assert.ok(num(midDark.chrome) > num(midDark.card));
  assert.ok(num(midDark.card) > num(midDark.frame));
  assert.ok(num(midLight.panel) > num(midDark.panel));
  assert.notEqual(midDark.blurVal, 'none');
});

test('wallpaper.css uses scoped host token indirection without destructive shell geometry overrides', () => {
  const css = fs.readFileSync(
    path.resolve(import.meta.dirname, '../../src/styles/components/wallpaper.css'),
    'utf8'
  );
  // Snapshots host tokens on <body> and scopes translucent card tokens to #root / chat host (protecting portals)
  assert.match(css, /> body \{[\s\S]*--agt-host-card:/);
  assert.match(css, /> #root \{[\s\S]*--card:[\s\S]*--color-card: var\(--card\)/);
  assert.match(css, /\[data-agt-wp-host='1'\]/);
  // Must not reintroduce brittle layout geometry overrides, per-panel hardcoding, or host portal coupling
  assert.doesNotMatch(css, /--card-gap:\s*0/);
  assert.doesNotMatch(css, /--card-radius:\s*0/);
  assert.doesNotMatch(css, /overview-panel-host-gutter/);
  assert.doesNotMatch(css, /user-message-bubble/);
  assert.doesNotMatch(css, /data-hover-card-popup/);
  // Helper's own floating portals track the unified elevated surface token
  assert.doesNotMatch(css, /\.agt-op-popover/);
  assert.match(css, /\.agt-sub-tooltip/);
  assert.match(css, /\.agt-home-popover/);
  assert.match(css, /\.agt-home-tip/);
  // Reply card keeps native column width with symmetric 12px padding, concentric 18px corners, balanced 12px trailing gap, and zeroed turn-cards-container bottom bloat
  assert.match(css, /border-radius:\s*18px;\s*padding:\s*12px;\s*margin-bottom:\s*10px;/);
  assert.match(
    css,
    /\[data-testid='agent-loading'\]:not\(\[data-testid='agent-response'\] \[data-testid='agent-loading'\]\)/
  );
  assert.match(css, /min-height:\s*56px;\s*padding:\s*12px 20px;/);
  assert.match(css, /\.animate-shimmer-text\s*\{\s*--agt-shimmer-base:/);
  assert.match(css, /\[data-testid='agent-response'\]\s+\+\s+fieldset,/);
  assert.match(
    css,
    /\[data-testid='agent-response'\]\s+\+\s+\[data-testid='cascade-system-message-toolbar'\]/
  );
  assert.doesNotMatch(
    css,
    /:is\(/,
    'wallpaper.css should expand :is() selectors so Blink buckets rules by class/attribute/tag'
  );
  assert.match(css, /\[data-testid='turn-cards-container'\]:empty/);
  assert.match(css, /\[data-testid='turn-cards-container'\]:not\(:empty\)/);
  // Wide Markdown tables stay contained inside translucent AI reply cards instead of bleeding past card borders
  assert.match(
    css,
    /html\[data-agt-wallpaper='on'\]\[data-agt-wp-card='1'\]:not\(\[data-agt-wallpaper-hole='1'\]\)\s+\.md-table-bleed\s+\[data-testid='agent-response'\]\s+\.md-table-host\[data-width-mode\]\s*\{\s*width:\s*auto;\s*min-width:\s*0;\s*max-width:\s*100%;\s*margin-inline:\s*0;\s*transform:\s*none;/
  );
  // Code blocks must not double-stack background on <pre> wrapping .md-code-surface and must use direct-child :has()
  assert.match(css, /pre:not\(:has\(> \.md-code-surface\)\)/);
  assert.match(css, /\.md-code-surface pre \{\s*background-color:\s*transparent !important;/);
  // Reply cards omit per-message backdrop-filter and avoid wildcard :has() invalidation chains
  assert.doesNotMatch(css, /\[data-testid='agent-response'\]:has\(\s*> \[data-step-list='true'\] > \*/);
  const replyCardBlock = css.match(
    /\[data-testid='agent-response'\]:has\([\s\S]*?\{([^}]*)\}/
  );
  assert.ok(replyCardBlock, 'expected reply-card rule block');
  assert.doesNotMatch(replyCardBlock[1]!, /backdrop-filter:/);
  // Composer outer frame and inner input card restore opaque host tokens over wallpaper
  assert.match(
    css,
    /html\[data-agt-wallpaper='on'\]:not\(\[data-agt-wallpaper-hole='1'\]\)\s+\.surface-composer,\s*html\[data-agt-wallpaper='on'\]:not\(\[data-agt-wallpaper-hole='1'\]\)\s+\[data-testid='agent-input-box'\]\s*\{[\s\S]*?--card:\s*var\(--agt-host-card\);[\s\S]*?--onyx-frame:\s*var\(--agt-host-onyx-frame\);[\s\S]*?--onyx-raised:\s*var\(--agt-host-onyx-raised\);/
  );
  // Home work intensity panel stays opaque without wallpaper backdrop-filter
  const homeCss = fs.readFileSync(
    path.resolve(import.meta.dirname, '../../src/styles/components/home.css'),
    'utf8'
  );
  assert.match(homeCss, /--agt-home-bg:\s*var\(--agt-host-card,\s*var\(--card,\s*var\(--agt-surface\)\)\);/);
  const homeWpBlock = homeCss.match(
    /html\[data-agt-wallpaper='on'\]:not\(\[data-agt-wallpaper-hole='1'\]\)\s+\.agt-home-panel\s*\{([^}]*)\}/
  );
  assert.ok(homeWpBlock, 'expected home wallpaper panel rule');
  assert.doesNotMatch(homeWpBlock[1]!, /backdrop-filter:|color-mix\(/);
});
