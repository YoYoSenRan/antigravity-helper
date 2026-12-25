import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import esbuild from 'esbuild';
import { buildEffectiveScript } from '../../src/node/core/bridge.ts';
import { DEFAULT_CONFIG, normalizeConfig } from '../../src/shared/core/config.ts';
import {
  assembleRuntimeScript,
  getActiveRuntimeSlices,
  parseRuntimeBundle,
  RUNTIME_SLICE_NAMES,
} from '../../src/shared/core/slices.ts';
// @ts-expect-error ESM helper script without .d.ts
import { buildIndexedRuntimeBundle, CORE_MOD_BRIDGES } from '../../scripts/runtime-bundler.mjs';

const ROOT_DIR = path.resolve('.');
const SRC_DIR = path.join(ROOT_DIR, 'src');

/**
 * Explicit allowlist of files permitted to instantiate `new MutationObserver` outside the shared
 * `src/runtime/host/dom-bus.ts` body childList bus, capped at each file's current observer count.
 * New DOM watchers should subscribe via `subscribeBodyChildList` instead of adding new observers.
 */
const MUTATION_OBSERVER_ALLOWLIST: Readonly<
  Record<string, { maxCount: number; reason: string }>
> = {
  'src/runtime/features/home/index.ts': {
    maxCount: 1,
    reason: 'home stage visibility observer (childList + visibility attributes)',
  },
  'src/runtime/features/i18n/index.ts': {
    maxCount: 1,
    reason: 'full-page translator requiring characterData + attributes + childList',
  },
  'src/runtime/features/overview/progress.ts': {
    maxCount: 1,
    reason: 'scoped overview panel scroll container childList watcher',
  },
  'src/runtime/features/overview/stats.ts': {
    maxCount: 3,
    reason: 'scoped overview scroll container, panel data-layout attr, and hover popup positioner style',
  },
  'src/runtime/features/settings/index.ts': {
    maxCount: 2,
    reason: 'direct childList on settings scrollArea and searchResultsEl attributes',
  },
  'src/runtime/features/sidebar/index.ts': {
    maxCount: 1,
    reason: 'scoped conversation-list container observer',
  },
  'src/runtime/features/wallpaper/index.ts': {
    maxCount: 2,
    reason: 'body/html attribute-only watchers (childList already uses dom-bus)',
  },
};

const MAX_ALLOWLISTED_MUTATION_OBSERVERS = Object.values(MUTATION_OBSERVER_ALLOWLIST).reduce(
  (sum, entry) => sum + entry.maxCount,
  0
);

/**
 * Red-line bundle size budgets (minified, UTF-8).
 * Current baseline: runtime.bundle.js ~1,329.8 KiB (core ~404.0 KiB, i18n ~255.5 KiB, pet ~140.8 KiB, ambient ~73.8 KiB, settings ~132.6 KiB, activity ~36.8 KiB, turn-metrics ~39.8 KiB, folder-drop ~16.6 KiB), styles.bundle.css ~264.7 KiB.
 */
const MAX_RUNTIME_BUNDLE_BYTES = 1_336 * 1024;
const MAX_RUNTIME_CORE_BYTES = 404 * 1024;
const MIN_I18N_SKIP_SAVINGS_BYTES = 200 * 1024;
const MAX_STYLES_BUNDLE_BYTES = 266 * 1024;
const MIN_SANITY_BUNDLE_BYTES = 10 * 1024;

function walkTsFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkTsFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

function toPosixRel(absPath: string): string {
  return path.relative(ROOT_DIR, absPath).split(path.sep).join('/');
}

/**
 * Strips line and block comments while preserving string/template literal contents so static
 * source checks neither false-positive on comments nor misparse URLs inside strings.
 */
function stripComments(source: string): string {
  let out = '';
  let quote: "'" | '"' | '`' | null = null;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1] ?? '';

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        out += '\n';
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      } else if (ch === '\n') {
        out += '\n';
      }
      continue;
    }
    if (quote) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }

    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
    }
    out += ch;
  }
  return out;
}

async function resolveRuntimeBundleContent(): Promise<{
  text: string;
  bytes: number;
  source: 'esbuild-prod';
}> {
  const built = (await buildIndexedRuntimeBundle({
    rootDir: ROOT_DIR,
    minify: true,
    logLevel: 'silent',
  })) as { packed: string; totalBytes: number };
  return { text: built.packed, bytes: built.totalBytes, source: 'esbuild-prod' };
}

async function resolveStylesByteSize(): Promise<{
  bytes: number;
  source: 'esbuild-prod';
}> {
  const res = await esbuild.build({
    entryPoints: [path.join(SRC_DIR, 'styles', 'index.css')],
    bundle: true,
    minify: true,
    write: false,
  });
  const outFile = res.outputFiles[0];
  assert.ok(outFile, 'esbuild produced no output for styles.bundle.css');
  return { bytes: outFile.contents.byteLength, source: 'esbuild-prod' };
}

test('architecture guard: forbids new MutationObserver instantiations outside dom-bus.ts and explicit allowlist', () => {
  const domBusPath = path.join(SRC_DIR, 'runtime', 'host', 'dom-bus.ts');
  const domBusSrc = stripComments(fs.readFileSync(domBusPath, 'utf8'));
  assert.match(domBusSrc, /\bexport\s+function\s+subscribeBodyChildList\b/);
  assert.match(domBusSrc, /\bMutationObserver\b/);

  const files = walkTsFiles(SRC_DIR);
  const violations: string[] = [];
  let totalNonBusObservers = 0;

  const directCtorRe = /\bnew\s+(?:(?:window|globalThis)\.)?MutationObserver\b/g;
  const aliasAssignRe =
    /=\s*(?:typeof\s+MutationObserver\s*===\s*['"]function['"]\s*\?\s*)?(?:(?:window|globalThis)\.)?MutationObserver\b/g;

  for (const full of files) {
    const rel = toPosixRel(full);
    if (rel === 'src/runtime/host/dom-bus.ts') continue;

    const code = stripComments(fs.readFileSync(full, 'utf8'));
    const directHits = code.match(directCtorRe)?.length ?? 0;
    const aliasHits = code.match(aliasAssignRe)?.length ?? 0;

    if (aliasHits > 0) {
      violations.push(
        `${rel}: indirect MutationObserver alias assignment (${aliasHits}) is only permitted in src/runtime/host/dom-bus.ts`
      );
    }

    if (directHits > 0) {
      totalNonBusObservers += directHits;
      const allowed = MUTATION_OBSERVER_ALLOWLIST[rel];
      if (!allowed) {
        violations.push(
          `${rel}: found ${directHits} new MutationObserver call(s) outside allowlist (use subscribeBodyChildList from dom-bus.ts)`
        );
      } else if (directHits > allowed.maxCount) {
        violations.push(
          `${rel}: found ${directHits} new MutationObserver call(s), exceeding allowlist cap of ${allowed.maxCount}`
        );
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    `MutationObserver regression guard failed:\n${violations.join('\n')}`
  );
  assert.ok(
    totalNonBusObservers <= MAX_ALLOWLISTED_MUTATION_OBSERVERS,
    `Total non-dom-bus MutationObserver count (${totalNonBusObservers}) exceeded cap (${MAX_ALLOWLISTED_MUTATION_OBSERVERS})`
  );
});

test('architecture guard: all SQLite connections go through core/sqlite.ts and enforce memory PRAGMAs', () => {
  const files = walkTsFiles(SRC_DIR);
  const violations: string[] = [];
  const directImportRe = /(?:from\s+|import\s*\(\s*)['"]node:sqlite['"]/;
  const directCtorRe = /\bnew\s+(?:\(\s*)?(?:[\w$]+\.)?DatabaseSync\b/;
  const reflectCtorRe = /\bReflect\.construct\s*\(\s*(?:[\w$]+\.)?DatabaseSync\b/;
  const aliasAssignRe =
    /\b(?:const|let|var)\s+(?!DatabaseSync\b)[\w$]+\s*=\s*(?:[\w$]+\.)?DatabaseSync\b/;

  for (const full of files) {
    const rel = toPosixRel(full);
    if (rel === 'src/node/core/sqlite.ts') continue;
    const code = stripComments(fs.readFileSync(full, 'utf8'));
    if (directImportRe.test(code)) {
      violations.push(`${rel}: direct node:sqlite import bypasses src/node/core/sqlite.ts`);
    }
    if (directCtorRe.test(code) || reflectCtorRe.test(code)) {
      violations.push(`${rel}: direct DatabaseSync instantiation bypasses src/node/core/sqlite.ts`);
    }
    if (aliasAssignRe.test(code)) {
      violations.push(`${rel}: indirect DatabaseSync alias bypasses src/node/core/sqlite.ts`);
    }
  }
  assert.deepEqual(violations, [], violations.join('\n'));

  const sqliteHelperSrc = stripComments(
    fs.readFileSync(path.join(SRC_DIR, 'node', 'core', 'sqlite.ts'), 'utf8')
  );
  assert.match(sqliteHelperSrc, /PRAGMA\s+query_only\s*=\s*ON/i);
  assert.match(sqliteHelperSrc, /PRAGMA\s+cache_size\s*=\s*-256/i);
  assert.match(sqliteHelperSrc, /PRAGMA\s+cache_size\s*=\s*-512/i);
  assert.match(sqliteHelperSrc, /PRAGMA\s+mmap_size\s*=\s*0/i);
  assert.match(sqliteHelperSrc, /PRAGMA\s+wal_checkpoint\s*\(\s*TRUNCATE\s*\)/i);
  assert.match(sqliteHelperSrc, /PRAGMA\s+shrink_memory/i);

  const usageSyncSrc = stripComments(
    fs.readFileSync(path.join(SRC_DIR, 'node', 'usage', 'sync.ts'), 'utf8')
  );
  assert.match(usageSyncSrc, /\bopenReadOnlyHostDb\(/);
  assert.match(usageSyncSrc, /\bcloseReadOnlyHostDb\(/);

  const usageDbSrc = stripComments(
    fs.readFileSync(path.join(SRC_DIR, 'node', 'usage', 'db.ts'), 'utf8')
  );
  assert.match(usageDbSrc, /\bopenLocalWritableDb\(/);
  assert.match(usageDbSrc, /\bcloseLocalWritableDb\(/);
});

test('architecture guard: dist/runtime.bundle.js, core shell, on-demand slices, and dist/styles.bundle.css stay within red-lines', async () => {
  const runtime = await resolveRuntimeBundleContent();
  const styles = await resolveStylesByteSize();

  assert.ok(
    runtime.bytes >= MIN_SANITY_BUNDLE_BYTES,
    `runtime.bundle.js unexpectedly small (${runtime.bytes} B from ${runtime.source})`
  );
  assert.ok(
    runtime.bytes <= MAX_RUNTIME_BUNDLE_BYTES,
    `runtime.bundle.js (${runtime.bytes} B / ${(runtime.bytes / 1024).toFixed(1)} KiB from ${runtime.source}) exceeded red-line ${MAX_RUNTIME_BUNDLE_BYTES} B (${MAX_RUNTIME_BUNDLE_BYTES / 1024} KiB)`
  );

  const parsed = parseRuntimeBundle(runtime.text);
  assert.equal(parsed.indexed, true, 'runtime.bundle.js must contain the slice index header');
  const coreBytes = Buffer.byteLength(parsed.core, 'utf8');
  assert.ok(
    coreBytes <= MAX_RUNTIME_CORE_BYTES,
    `runtime core micro-shell (${(coreBytes / 1024).toFixed(1)} KiB) exceeded red-line ${MAX_RUNTIME_CORE_BYTES / 1024} KiB`
  );
  for (const name of RUNTIME_SLICE_NAMES) {
    assert.ok(
      (parsed.slices[name]?.length ?? 0) > 50,
      `missing compiled slice "${name}" in indexed runtime.bundle.js`
    );
  }

  // Zero-injection check when i18n is disabled: zh-CN.json must be absent from injected payload.
  const allOnCfg = normalizeConfig({
    ...DEFAULT_CONFIG,
    i18n: { enabled: true },
    wallpaper: { ...DEFAULT_CONFIG.wallpaper, enabled: true },
    pet: { ...DEFAULT_CONFIG.pet, enabled: true },
    ambient: { ...DEFAULT_CONFIG.ambient, enabled: true },
    inputAssist: { ...DEFAULT_CONFIG.inputAssist, enabled: true },
    sidebar: { ...DEFAULT_CONFIG.sidebar, folderDrop: true, activityView: true },
    turnMetrics: { enabled: true },
    home: { enabled: true },
    monitor: { enabled: true },
    perf: { ...DEFAULT_CONFIG.perf, enabled: true },
  });
  const noI18nCfg = normalizeConfig({ ...allOnCfg, i18n: { enabled: false } });
  const minimalCfg = normalizeConfig({
    ...DEFAULT_CONFIG,
    i18n: { enabled: false },
    wallpaper: { ...DEFAULT_CONFIG.wallpaper, enabled: false },
    pet: { ...DEFAULT_CONFIG.pet, enabled: false },
    ambient: { ...DEFAULT_CONFIG.ambient, enabled: false, eventFx: false },
    inputAssist: { ...DEFAULT_CONFIG.inputAssist, enabled: false },
    sidebar: { ...DEFAULT_CONFIG.sidebar, folderDrop: false, activityView: false },
    turnMetrics: { enabled: false },
    home: { enabled: false },
    monitor: { enabled: false },
    perf: { ...DEFAULT_CONFIG.perf, enabled: false },
  });

  const fullScript = buildEffectiveScript({
    boot: { config: allOnCfg, cssText: '' },
    runtimeJs: runtime.text,
  });
  const noI18nScript = buildEffectiveScript({
    boot: { config: noI18nCfg, cssText: '', i18nOverrides: { Foo: 'Bar' } },
    runtimeJs: runtime.text,
  });
  const minimalScript = assembleRuntimeScript(parsed, getActiveRuntimeSlices(minimalCfg));

  assert.equal(getActiveRuntimeSlices(minimalCfg).length, 0);
  assert.equal(
    getActiveRuntimeSlices(allOnCfg).includes('settings'),
    false,
    'settings slice must stay on-demand rather than eager at boot'
  );
  const offlineOneShotScript = buildEffectiveScript({
    boot: { config: allOnCfg, cssText: '', rpcAvailable: false },
    runtimeJs: runtime.text,
  });
  const settingsSentinel = 'agt-s-lang-menu';
  assert.equal(
    fullScript.includes(settingsSentinel),
    false,
    'settings slice must be omitted from initial daemon-mode injection'
  );
  assert.equal(
    offlineOneShotScript.includes(settingsSentinel),
    true,
    'offline one-shot injection (rpcAvailable=false) should include settings eagerly'
  );
  const zhSentinel = '此操作将从您的 MCP 配置中移除该项';
  assert.ok(fullScript.includes(zhSentinel), 'zh-CN dictionary should exist when i18n is enabled');
  assert.equal(
    noI18nScript.includes(zhSentinel),
    false,
    'zh-CN dictionary must be omitted when i18n is disabled'
  );
  assert.equal(
    noI18nScript.includes('"Foo":"Bar"'),
    false,
    'i18nOverrides payload must be omitted from boot JSON when i18n is disabled'
  );
  const i18nSavedBytes =
    Buffer.byteLength(fullScript, 'utf8') - Buffer.byteLength(noI18nScript, 'utf8');
  assert.ok(
    i18nSavedBytes >= MIN_I18N_SKIP_SAVINGS_BYTES,
    `disabling i18n should save >= ${MIN_I18N_SKIP_SAVINGS_BYTES} B, got ${i18nSavedBytes} B`
  );
  assert.doesNotThrow(() => new Function(fullScript));
  assert.doesNotThrow(() => new Function(noI18nScript));
  assert.doesNotThrow(() => new Function(minimalScript));

  assert.ok(
    styles.bytes >= MIN_SANITY_BUNDLE_BYTES,
    `styles.bundle.css unexpectedly small (${styles.bytes} B from ${styles.source})`
  );
  assert.ok(
    styles.bytes <= MAX_STYLES_BUNDLE_BYTES,
    `styles.bundle.css (${styles.bytes} B / ${(styles.bytes / 1024).toFixed(1)} KiB from ${styles.source}) exceeded red-line ${MAX_STYLES_BUNDLE_BYTES} B (${MAX_STYLES_BUNDLE_BYTES / 1024} KiB)`
  );
});

test('architecture guard: every slice bridged import exists on runtime core __AGT_HOST_MODS__', async () => {
  const indexSrc = stripComments(
    fs.readFileSync(path.join(SRC_DIR, 'runtime', 'index.ts'), 'utf8')
  );

  // Extract each host mod assignment inside `globalThis.__AGT_HOST_MODS__ = { ... }`.
  const hostModsMatch = indexSrc.match(/globalThis\.__AGT_HOST_MODS__\s*=\s*\{([\s\S]*?)\};/);
  assert.ok(hostModsMatch, 'src/runtime/index.ts must assign globalThis.__AGT_HOST_MODS__');
  const assignedRefs = new Map<string, string>();
  for (const rawEntry of hostModsMatch[1]!.split(',')) {
    const entry = rawEntry.trim();
    if (!entry) continue;
    const colonIdx = entry.indexOf(':');
    if (colonIdx >= 0) {
      assignedRefs.set(entry.slice(0, colonIdx).trim(), entry.slice(colonIdx + 1).trim());
    } else {
      assignedRefs.set(entry, entry);
    }
  }

  // Parse `const <ident> = { a, b, ... };` literal definitions and `import * as <ident> from '...'` exports.
  const resolveAvailableKeys = (bridgeKey: string): ReadonlySet<string> | null => {
    const refIdent = assignedRefs.get(bridgeKey);
    if (!refIdent) return null;

    const objMatch = indexSrc.match(
      new RegExp(`\\bconst\\s+${refIdent}\\s*=\\s*\\{([\\s\\S]*?)\\};`)
    );
    if (objMatch) {
      const keys = new Set<string>();
      for (const rawItem of objMatch[1]!.split(',')) {
        const item = rawItem.trim();
        if (!item) continue;
        const colonIdx = item.indexOf(':');
        keys.add((colonIdx >= 0 ? item.slice(0, colonIdx) : item).trim());
      }
      return keys;
    }

    const starMatch = indexSrc.match(
      new RegExp(`import\\s+\\*\\s+as\\s+${refIdent}\\s+from\\s+['"]([^'"]+)['"]`)
    );
    if (starMatch) {
      const absTarget = path.resolve(path.join(SRC_DIR, 'runtime'), starMatch[1]!);
      const modSrc = stripComments(fs.readFileSync(absTarget, 'utf8'));
      const keys = new Set<string>();
      for (const m of modSrc.matchAll(
        /\bexport\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z0-9_$]+)/g
      )) {
        keys.add(m[1]!);
      }
      return keys;
    }
    return null;
  };

  // Bundle each slice against virtual externals for CORE_MOD_BRIDGES to capture direct AND transitive imports.
  const missing: string[] = [];
  for (const sliceName of RUNTIME_SLICE_NAMES) {
    const res = await esbuild.build({
      entryPoints: [path.join(SRC_DIR, 'runtime', 'features', sliceName, 'slice.ts')],
      bundle: true,
      format: 'esm',
      platform: 'browser',
      target: 'es2022',
      minify: false,
      write: false,
      logLevel: 'silent',
      plugins: [
        {
          name: 'agt-bridge-audit',
          setup(build) {
            build.onResolve({ filter: /\.ts$/ }, (args) => {
              if (!args.path.startsWith('.')) return null;
              const resolved = path.resolve(args.resolveDir, args.path);
              const rel = toPosixRel(resolved);
              const key = (CORE_MOD_BRIDGES as Record<string, string | undefined>)[rel];
              if (!key) return null;
              return { path: `__BRIDGE__/${key}`, external: true };
            });
          },
        },
      ],
    });

    const code = res.outputFiles[0]?.text ?? '';
    for (const m of code.matchAll(/import\s*\{([^}]+)\}\s*from\s*"__BRIDGE__\/([^"]+)"/g)) {
      const [, spec, bridgeKey] = m;
      const available = resolveAvailableKeys(bridgeKey!);
      if (!available) {
        missing.push(`slice "${sliceName}": bridge "${bridgeKey}" missing on __AGT_HOST_MODS__`);
        continue;
      }
      for (const part of spec!.split(',')) {
        const orig = part.trim().split(/\s+as\s+/)[0]?.trim();
        if (orig && !available.has(orig)) {
          missing.push(
            `slice "${sliceName}": "${orig}" imported from bridge "${bridgeKey}" is not exported on __AGT_HOST_MODS__.${bridgeKey}`
          );
        }
      }
    }
  }

  assert.deepEqual(missing, [], missing.join('\n'));
});
