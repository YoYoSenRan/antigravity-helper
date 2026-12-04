import fs from 'node:fs';
import path from 'node:path';
import esbuild from 'esbuild';
import {
  packRuntimeBundle,
  RUNTIME_SLICE_NAMES,
} from '../src/shared/runtime-slices.ts';

const HOST_MOD_BRIDGES = {
  'adapter.ts': 'adapter',
  'dom-bus.ts': 'domBus',
  'executor.ts': 'executor',
  'overlay-bus.ts': 'overlayBus',
  'perf-accelerators.ts': 'perfAccelerators',
  'rpc.ts': 'rpc',
  'wallpaper-cache.ts': 'wallpaperCache',
};

const SHARED_MOD_BRIDGES = {
  'ambient.ts': 'sharedAmbient',
  'context.ts': 'sharedContext',
  'currency.ts': 'sharedCurrency',
  'digit-roll.ts': 'sharedDigitRoll',
  'meta.ts': 'sharedMeta',
  'progress.ts': 'sharedProgress',
  'sidebar.ts': 'sharedSidebar',
  'wallpaper.ts': 'sharedWallpaper',
};

/**
 * Redirects slice imports of stateful src/runtime/host/* singletons and core-bundled src/shared/*
 * utilities to the core micro-shell's globalThis.__AGT_HOST_MODS__ bridge so slices share one RPC
 * registry, one DOM bus, and zero duplicate shared code.
 */
function createSliceHostBridgePlugin(rootDir) {
  const hostDir = path.resolve(rootDir, 'src', 'runtime', 'host');
  const sharedDir = path.resolve(rootDir, 'src', 'shared');
  const namespace = 'agt-host-bridge';
  return {
    name: 'agt-slice-host-bridge',
    setup(build) {
      build.onResolve({ filter: /\/(?:host|shared)\/[^/]+\.ts$/ }, (args) => {
        const resolved = path.resolve(args.resolveDir, args.path);
        const dir = path.dirname(resolved);
        const base = path.basename(resolved);
        const key =
          dir === hostDir
            ? HOST_MOD_BRIDGES[base]
            : dir === sharedDir
              ? SHARED_MOD_BRIDGES[base]
              : undefined;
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
        entryPoints: [path.join(rootDir, 'src', 'runtime', 'slices', `${name}.ts`)],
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
