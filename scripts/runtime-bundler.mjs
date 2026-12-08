import fs from 'node:fs';
import path from 'node:path';
import esbuild from 'esbuild';
import {
  packRuntimeBundle,
  RUNTIME_SLICE_NAMES,
} from '../src/shared/core/slices.ts';

export const CORE_MOD_BRIDGES = {
  'src/runtime/host/adapter.ts': 'adapter',
  'src/runtime/host/dom-bus.ts': 'domBus',
  'src/runtime/host/executor.ts': 'executor',
  'src/runtime/host/overlay-bus.ts': 'overlayBus',
  'src/runtime/host/perf-accelerators.ts': 'perfAccelerators',
  'src/runtime/host/rpc.ts': 'rpc',
  'src/runtime/host/wallpaper-cache.ts': 'wallpaperCache',
  'src/runtime/features/ambient/rim.ts': 'composerRim',
  'src/shared/features/ambient.ts': 'sharedAmbient',
  'src/shared/features/context.ts': 'sharedContext',
  'src/shared/features/currency.ts': 'sharedCurrency',
  'src/shared/ui/digit-roll.ts': 'sharedDigitRoll',
  'src/shared/core/config.ts': 'sharedConfig',
  'src/shared/core/meta.ts': 'sharedMeta',
  'src/shared/core/rpc.ts': 'sharedRpc',
  'src/shared/features/file-menu.ts': 'sharedFileMenu',
  'src/shared/features/progress.ts': 'sharedProgress',
  'src/shared/features/sidebar.ts': 'sharedSidebar',
  'src/shared/features/wallpaper.ts': 'sharedWallpaper',
};

/**
 * Redirects slice imports of stateful src/runtime/host/* singletons and core-bundled src/shared/*
 * utilities to the core micro-shell's globalThis.__AGT_HOST_MODS__ bridge so slices share one RPC
 * registry, one DOM bus, and zero duplicate shared code.
 */
function createSliceHostBridgePlugin(rootDir) {
  const absRoot = path.resolve(rootDir);
  const namespace = 'agt-host-bridge';
  return {
    name: 'agt-slice-host-bridge',
    setup(build) {
      build.onResolve({ filter: /\.ts$/ }, (args) => {
        if (!args.path.startsWith('.')) return null;
        const resolved = path.resolve(args.resolveDir, args.path);
        const rel = path.relative(absRoot, resolved).split(path.sep).join('/');
        const key = CORE_MOD_BRIDGES[rel];
        if (!key) return null;
        return { path: key, namespace };
      });
      build.onLoad({ filter: /.*/, namespace }, (args) => ({
        contents: `module.exports = globalThis.__AGT_HOST_MODS__.${args.path};`,
        loader: 'js',
      }));
    },
  };
}

/**
 * Builds the core runtime micro-shell and all feature slices in parallel and packs them into
 * a single indexed runtime bundle string (optionally writing outfile).
 */
export async function buildIndexedRuntimeBundle({
  rootDir,
  outfile,
  minify = true,
  logLevel = 'silent',
}) {
  const bridgePlugin = createSliceHostBridgePlugin(rootDir);
  const common = {
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    charset: 'utf8',
    minify,
    keepNames: minify,
    write: false,
    logLevel,
  };

  const [coreRes, ...sliceResults] = await Promise.all([
    esbuild.build({
      ...common,
      entryPoints: [path.join(rootDir, 'src', 'runtime', 'index.ts')],
    }),
    ...RUNTIME_SLICE_NAMES.map((name) =>
      esbuild.build({
        ...common,
        entryPoints: [path.join(rootDir, 'src', 'runtime', 'features', name, 'slice.ts')],
        plugins: [bridgePlugin],
      })
    ),
  ]);

  const coreCode = coreRes.outputFiles[0].text;
  const sliceCodes = {};
  const sliceBytes = {};
  for (let i = 0; i < RUNTIME_SLICE_NAMES.length; i += 1) {
    const name = RUNTIME_SLICE_NAMES[i];
    const text = sliceResults[i].outputFiles[0].text;
    sliceCodes[name] = text;
    sliceBytes[name] = Buffer.byteLength(text, 'utf8');
  }

  const packed = packRuntimeBundle(coreCode, sliceCodes);
  if (outfile) {
    fs.mkdirSync(path.dirname(outfile), { recursive: true });
    fs.writeFileSync(outfile, packed, 'utf8');
  }

  return {
    packed,
    totalBytes: Buffer.byteLength(packed, 'utf8'),
    coreBytes: Buffer.byteLength(coreCode, 'utf8'),
    sliceBytes,
  };
}
