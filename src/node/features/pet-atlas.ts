import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RpcPetGetAtlasResult } from '../../shared/core/rpc.ts';

declare const __AGT_PET_ATLAS_B64__: string | undefined;

interface CachedPetAtlas {
  readonly base64: string;
  readonly hash: string;
  readonly diskSig?: string;
}

let cachedAtlas: CachedPetAtlas | null | undefined;

export function resolvePetAtlasDiskPath(
  baseDir = path.dirname(fileURLToPath(import.meta.url))
): string | null {
  for (const rel of [
    ['..', 'assets', 'pet', 'pet-atlas.webp'],
    ['..', '..', '..', 'assets', 'pet', 'pet-atlas.webp'],
  ]) {
    const candidate = path.resolve(baseDir, ...rel);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function readDiskAtlas(filePath: string, prev?: CachedPetAtlas | null): CachedPetAtlas | null {
  try {
    const st = fs.statSync(filePath);
    const sig = `${st.mtimeMs}:${st.size}`;
    if (prev && prev.diskSig === sig) return prev;
    const raw = fs.readFileSync(filePath);
    if (raw.byteLength === 0) return null;
    const hash = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);
    return { base64: raw.toString('base64'), hash, diskSig: sig };
  } catch {
    return null;
  }
}

function loadEmbeddedOrDiskOnce(): CachedPetAtlas | null {
  if (cachedAtlas !== undefined) return cachedAtlas;
  try {
    if (typeof __AGT_PET_ATLAS_B64__ === 'string' && __AGT_PET_ATLAS_B64__.length > 0) {
      const base64 = __AGT_PET_ATLAS_B64__;
      const hash = crypto
        .createHash('sha256')
        .update(Buffer.from(base64, 'base64'))
        .digest('hex')
        .slice(0, 16);
      cachedAtlas = { base64, hash };
      return cachedAtlas;
    }
    const diskPath = resolvePetAtlasDiskPath();
    cachedAtlas = diskPath ? readDiskAtlas(diskPath) : null;
    return cachedAtlas;
  } catch {
    cachedAtlas = null;
    return null;
  }
}

export function readPetAtlasBase64(
  expectedHash?: string,
  opts?: { devMode?: boolean; diskPath?: string }
): RpcPetGetAtlasResult {
  let entry: CachedPetAtlas | null = null;
  if (opts?.diskPath) {
    entry = readDiskAtlas(opts.diskPath);
  } else if (opts?.devMode ?? process.argv.includes('--dev')) {
    const diskPath = resolvePetAtlasDiskPath();
    if (diskPath) {
      entry = readDiskAtlas(diskPath, cachedAtlas);
      if (entry) cachedAtlas = entry;
    }
  }
  if (!entry && !opts?.diskPath) {
    entry = loadEmbeddedOrDiskOnce();
  }
  if (!entry) {
    return { ok: false, error: 'Pet atlas asset unavailable' };
  }
  if (expectedHash && expectedHash === entry.hash) {
    return { ok: true, unchanged: true, hash: entry.hash };
  }
  return {
    ok: true,
    mimeType: 'image/webp',
    hash: entry.hash,
    base64: entry.base64,
  };
}
