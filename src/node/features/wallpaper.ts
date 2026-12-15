import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { RpcWallpaperGetMediaResult, RpcWallpaperUploadRequest } from '../../shared/core/rpc.ts';
import {
  estimateBase64DecodedBytes,
  getMaxWallpaperBytesForExt,
  normalizeWallpaperMeta,
  resolveAllowedWallpaperExt,
  sanitizeWallpaperFilename,
  verifyWallpaperMagicBytes,
  WALLPAPER_ALLOWED_EXTS,
  WALLPAPER_MIME_BY_EXT,
  type WallpaperErrorCode,
  type WallpaperExt,
  type WallpaperMeta,
} from '../../shared/features/wallpaper.ts';
import type { ResolvedPaths } from '../core/paths.ts';

export type SaveWallpaperResult =
  | { ok: true; meta: WallpaperMeta }
  | { ok: false; code: WallpaperErrorCode; error: string };

export interface WallpaperStore {
  readMeta: (paths: ResolvedPaths) => WallpaperMeta | null;
  saveUpload: (paths: ResolvedPaths, input: RpcWallpaperUploadRequest) => Promise<SaveWallpaperResult>;
  clear: (paths: ResolvedPaths) => Promise<void>;
  readMediaBase64: (
    paths: ResolvedPaths,
    expectedHash?: string
  ) => Promise<RpcWallpaperGetMediaResult>;
}

const BASE64_BODY_RE = /^[A-Za-z0-9+/]*={0,2}$/;

function isSymlinkSync(targetPath: string): boolean {
  try {
    return fs.lstatSync(targetPath).isSymbolicLink();
  } catch {
    return false;
  }
}

function resolveMediaFilePath(wallpaperDir: string, ext: WallpaperExt): string {
  return path.join(wallpaperDir, `current${ext}`);
}

function getNoFollowReadFlags(): number {
  return (
    fs.constants.O_RDONLY |
    (process.platform !== 'win32' && fs.constants.O_NOFOLLOW ? fs.constants.O_NOFOLLOW : 0)
  );
}

function readHeaderBytesSync(filePath: string, length = 64): Uint8Array | null {
  let fd: number | null = null;
  try {
    const lst = fs.lstatSync(filePath);
    if (lst.isSymbolicLink() || !lst.isFile()) return null;
    fd = fs.openSync(filePath, getNoFollowReadFlags());
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size <= 0) return null;
    const buf = Buffer.alloc(Math.min(length, st.size));
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    return bytesRead > 0 ? buf.subarray(0, bytesRead) : null;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close errors.
      }
    }
  }
}

function writeFileAtomicNoSymlink(targetPath: string, data: Buffer | string): void {
  if (isSymlinkSync(targetPath)) {
    throw Object.assign(new Error('Refusing to overwrite symbolic link'), {
      wallpaperCode: 'symlink-blocked' as WallpaperErrorCode,
    });
  }
  const dir = path.dirname(targetPath);
  const rand = crypto.randomBytes(6).toString('hex');
  const tmpPath = `${targetPath}.${process.pid}.${rand}.tmp`;
  try {
    fs.writeFileSync(tmpPath, data, { mode: 0o600 });
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failures.
    }
    throw err;
  }
}

function ensureSafeWallpaperDir(wallpaperDir: string): boolean {
  if (fs.existsSync(wallpaperDir)) {
    try {
      const st = fs.lstatSync(wallpaperDir);
      return st.isDirectory() && !st.isSymbolicLink();
    } catch {
      return false;
    }
  }
  fs.mkdirSync(wallpaperDir, { recursive: true, mode: 0o700 });
  return true;
}

interface CachedWallpaperMeta {
  dirPath: string;
  metaFile: string;
  metaKey: string;
  mediaPath: string;
  mediaKey: string;
  meta: WallpaperMeta;
}

let cachedWallpaperMeta: CachedWallpaperMeta | null = null;

/**
 * Reads and verifies managed wallpaper metadata and confirms the underlying image file is intact.
 */
export function readWallpaperMetaSync(paths: ResolvedPaths): WallpaperMeta | null {
  try {
    const dirStat = fs.lstatSync(paths.wallpaperDir, { throwIfNoEntry: false });
    if (!dirStat || !dirStat.isDirectory() || dirStat.isSymbolicLink()) {
      if (cachedWallpaperMeta?.dirPath === paths.wallpaperDir) cachedWallpaperMeta = null;
      return null;
    }

    const metaStat = fs.lstatSync(paths.wallpaperMetaFile, { throwIfNoEntry: false });
    if (!metaStat || !metaStat.isFile() || metaStat.isSymbolicLink() || metaStat.size > 16 * 1024) {
      if (cachedWallpaperMeta?.metaFile === paths.wallpaperMetaFile) cachedWallpaperMeta = null;
      return null;
    }

    const metaKey = `${metaStat.ino}:${metaStat.mtimeMs}:${metaStat.ctimeMs}:${metaStat.size}`;
    if (
      cachedWallpaperMeta &&
      cachedWallpaperMeta.dirPath === paths.wallpaperDir &&
      cachedWallpaperMeta.metaFile === paths.wallpaperMetaFile &&
      cachedWallpaperMeta.metaKey === metaKey
    ) {
      const mediaStat = fs.lstatSync(cachedWallpaperMeta.mediaPath, { throwIfNoEntry: false });
      if (
        mediaStat &&
        mediaStat.isFile() &&
        !mediaStat.isSymbolicLink() &&
        `${mediaStat.ino}:${mediaStat.mtimeMs}:${mediaStat.ctimeMs}:${mediaStat.size}` ===
          cachedWallpaperMeta.mediaKey
      ) {
        return cachedWallpaperMeta.meta;
      }
      cachedWallpaperMeta = null;
    }

    const parsed = JSON.parse(fs.readFileSync(paths.wallpaperMetaFile, 'utf8')) as unknown;
    const meta = normalizeWallpaperMeta(parsed);
    if (!meta) return null;

    const mediaPath = resolveMediaFilePath(paths.wallpaperDir, meta.ext);
    const mediaStat = fs.lstatSync(mediaPath, { throwIfNoEntry: false });
    if (
      !mediaStat ||
      !mediaStat.isFile() ||
      mediaStat.isSymbolicLink() ||
      mediaStat.size <= 0 ||
      mediaStat.size > getMaxWallpaperBytesForExt(meta.ext)
    ) {
      return null;
    }

    const header = readHeaderBytesSync(mediaPath, 64);
    if (!header || !verifyWallpaperMagicBytes(meta.ext, header)) {
      return null;
    }

    const resolved: WallpaperMeta = {
      ...meta,
      bytes: mediaStat.size,
      mimeType: WALLPAPER_MIME_BY_EXT[meta.ext],
    };
    cachedWallpaperMeta = {
      dirPath: paths.wallpaperDir,
      metaFile: paths.wallpaperMetaFile,
      metaKey,
      mediaPath,
      mediaKey: `${mediaStat.ino}:${mediaStat.mtimeMs}:${mediaStat.ctimeMs}:${mediaStat.size}`,
      meta: resolved,
    };
    return resolved;
  } catch {
    return null;
  }
}

function saveWallpaperUploadSync(
  paths: ResolvedPaths,
  input: RpcWallpaperUploadRequest
): SaveWallpaperResult {
  if (!input || typeof input !== 'object') {
    return { ok: false, code: 'empty-file', error: 'Invalid upload payload.' };
  }

  const ext = resolveAllowedWallpaperExt(input.filename || '', input.mimeType);
  if (!ext) {
    return {
      ok: false,
      code: 'unsupported-format',
      error: 'Unsupported image format. Allowed: JPG, PNG, WebP, GIF, AVIF.',
    };
  }

  const rawBase64 =
    typeof input.base64 === 'string'
      ? /\s/.test(input.base64)
        ? input.base64.replace(/\s+/g, '')
        : input.base64
      : '';
  if (!rawBase64) {
    return { ok: false, code: 'empty-file', error: 'Image payload is empty.' };
  }

  const maxBytes = getMaxWallpaperBytesForExt(ext);
  const estimated = estimateBase64DecodedBytes(rawBase64);
  if (estimated <= 0) {
    return { ok: false, code: 'empty-file', error: 'Image payload is empty.' };
  }
  if (estimated > maxBytes) {
    return {
      ok: false,
      code: 'file-too-large',
      error: `Image exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit.`,
    };
  }
  if (rawBase64.length % 4 !== 0 || !BASE64_BODY_RE.test(rawBase64)) {
    return { ok: false, code: 'decode-failed', error: 'Malformed base64 image payload.' };
  }

  const buf = Buffer.from(rawBase64, 'base64');
  if (buf.byteLength <= 0) {
    return { ok: false, code: 'empty-file', error: 'Decoded image is empty.' };
  }
  if (buf.byteLength > maxBytes) {
    return {
      ok: false,
      code: 'file-too-large',
      error: `Image exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit.`,
    };
  }
  if (!verifyWallpaperMagicBytes(ext, buf)) {
    return {
      ok: false,
      code: 'invalid-magic-bytes',
      error: `File signature does not match ${ext} format.`,
    };
  }

  try {
    if (!ensureSafeWallpaperDir(paths.wallpaperDir)) {
      return {
        ok: false,
        code: 'symlink-blocked',
        error: 'Wallpaper directory cannot be a symbolic link.',
      };
    }

    const hash = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
    const width =
      typeof input.width === 'number' && Number.isInteger(input.width) && input.width > 0
        ? input.width
        : null;
    const height =
      typeof input.height === 'number' && Number.isInteger(input.height) && input.height > 0
        ? input.height
        : null;

    const meta: WallpaperMeta = {
      filename: sanitizeWallpaperFilename(input.filename || '', ext),
      ext,
      mimeType: WALLPAPER_MIME_BY_EXT[ext],
      bytes: buf.byteLength,
      width,
      height,
      hash,
      updatedAt: Date.now(),
    };

    const mediaPath = resolveMediaFilePath(paths.wallpaperDir, ext);
    writeFileAtomicNoSymlink(mediaPath, buf);
    writeFileAtomicNoSymlink(paths.wallpaperMetaFile, `${JSON.stringify(meta, null, 2)}\n`);

    // Remove stale media files from previous uploads with a different extension.
    for (const candidateExt of WALLPAPER_ALLOWED_EXTS) {
      if (candidateExt === ext) continue;
      const stalePath = resolveMediaFilePath(paths.wallpaperDir, candidateExt);
      try {
        if (fs.existsSync(stalePath) && !isSymlinkSync(stalePath)) {
          fs.unlinkSync(stalePath);
        }
      } catch {
        // Ignore non-fatal stale file cleanup failures.
      }
    }

    return { ok: true, meta };
  } catch (err) {
    const code =
      (err as { wallpaperCode?: WallpaperErrorCode } | null)?.wallpaperCode ?? 'io-failed';
    return {
      ok: false,
      code,
      error: err instanceof Error ? err.message : 'Failed to store wallpaper file.',
    };
  }
}

function clearWallpaperMediaSync(paths: ResolvedPaths): void {
  try {
    if (!fs.existsSync(paths.wallpaperDir)) return;
    const st = fs.lstatSync(paths.wallpaperDir);
    if (!st.isDirectory() || st.isSymbolicLink()) return;

    for (const ext of WALLPAPER_ALLOWED_EXTS) {
      const mediaPath = resolveMediaFilePath(paths.wallpaperDir, ext);
      try {
        if (fs.existsSync(mediaPath) && !isSymlinkSync(mediaPath)) {
          fs.unlinkSync(mediaPath);
        }
      } catch {
        // Continue clearing remaining files.
      }
    }
    if (fs.existsSync(paths.wallpaperMetaFile) && !isSymlinkSync(paths.wallpaperMetaFile)) {
      fs.unlinkSync(paths.wallpaperMetaFile);
    }
  } catch {
    // Ignore cleanup errors.
  }
}

async function readMediaFileBase64Async(
  paths: ResolvedPaths,
  meta: WallpaperMeta
): Promise<RpcWallpaperGetMediaResult> {
  const mediaPath = resolveMediaFilePath(paths.wallpaperDir, meta.ext);
  let fh: fs.promises.FileHandle | null = null;
  try {
    const dirStat = await fs.promises.lstat(paths.wallpaperDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      return { ok: false, code: 'symlink-blocked', error: 'Invalid wallpaper directory.' };
    }
    const lst = await fs.promises.lstat(mediaPath);
    if (lst.isSymbolicLink() || !lst.isFile()) {
      return { ok: false, code: 'symlink-blocked', error: 'Invalid wallpaper file.' };
    }

    fh = await fs.promises.open(mediaPath, getNoFollowReadFlags());
    const st = await fh.stat();
    const maxBytes = getMaxWallpaperBytesForExt(meta.ext);
    if (!st.isFile() || st.size <= 0) {
      return { ok: false, code: 'empty-file', error: 'Wallpaper file is empty.' };
    }
    if (st.size > maxBytes) {
      return { ok: false, code: 'file-too-large', error: 'Wallpaper file exceeds size limit.' };
    }

    const buf = Buffer.allocUnsafe(st.size);
    let offset = 0;
    while (offset < st.size) {
      const { bytesRead } = await fh.read(buf, offset, st.size - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const out = offset === buf.length ? buf : buf.subarray(0, offset);
    if (!verifyWallpaperMagicBytes(meta.ext, out)) {
      return {
        ok: false,
        code: 'invalid-magic-bytes',
        error: 'Stored wallpaper failed magic-byte check.',
      };
    }

    return {
      ok: true,
      hash: meta.hash,
      mimeType: meta.mimeType,
      base64: out.toString('base64'),
    };
  } catch (err) {
    return {
      ok: false,
      code: 'io-failed',
      error: err instanceof Error ? err.message : 'Failed to read wallpaper file.',
    };
  } finally {
    if (fh) {
      try {
        await fh.close();
      } catch {
        // Ignore close errors.
      }
    }
  }
}

/**
 * Creates a managed wallpaper store with serialized writes and single-flight deduplicated reads.
 */
export function createWallpaperStore(): WallpaperStore {
  let writeChain: Promise<unknown> = Promise.resolve();
  let inFlightRead: { key: string; promise: Promise<RpcWallpaperGetMediaResult> } | null = null;
  let cachedRead: { key: string; result: RpcWallpaperGetMediaResult } | null = null;
  let cachedReadTimer: ReturnType<typeof setTimeout> | null = null;

  const clearCachedRead = () => {
    cachedRead = null;
    if (cachedReadTimer) {
      clearTimeout(cachedReadTimer);
      cachedReadTimer = null;
    }
  };

  const enqueueWrite = <T>(fn: () => T): Promise<T> => {
    const run = writeChain.then(fn, fn);
    writeChain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  };

  return {
    readMeta(paths) {
      return readWallpaperMetaSync(paths);
    },

    saveUpload(paths, input) {
      return enqueueWrite(() => {
        inFlightRead = null;
        clearCachedRead();
        return saveWallpaperUploadSync(paths, input);
      });
    },

    clear(paths) {
      return enqueueWrite(() => {
        inFlightRead = null;
        clearCachedRead();
        clearWallpaperMediaSync(paths);
      });
    },

    async readMediaBase64(paths, expectedHash) {
      // Wait for any in-flight write so reads never observe a half-swapped state.
      await writeChain;
      const meta = readWallpaperMetaSync(paths);
      if (!meta) {
        return { ok: false, code: 'no-media', error: 'No wallpaper media is configured.' };
      }
      const normExpected =
        typeof expectedHash === 'string' ? expectedHash.trim().toLowerCase() : '';
      if (normExpected && normExpected === meta.hash) {
        return {
          ok: true,
          unchanged: true,
          hash: meta.hash,
          mimeType: meta.mimeType,
        };
      }

      const key = `${paths.wallpaperDir}:${meta.hash}`;
      if (cachedRead && cachedRead.key === key) {
        if (cachedReadTimer) clearTimeout(cachedReadTimer);
        cachedReadTimer = setTimeout(clearCachedRead, 12_000);
        cachedReadTimer.unref?.();
        return cachedRead.result;
      }
      if (inFlightRead && inFlightRead.key === key) {
        return inFlightRead.promise;
      }

      const promise = readMediaFileBase64Async(paths, meta)
        .then((res) => {
          if (res.ok) {
            cachedRead = { key, result: res };
            if (cachedReadTimer) clearTimeout(cachedReadTimer);
            cachedReadTimer = setTimeout(clearCachedRead, 12_000);
            cachedReadTimer.unref?.();
          }
          return res;
        })
        .finally(() => {
          if (inFlightRead?.promise === promise) {
            inFlightRead = null;
          }
        });
      inFlightRead = { key, promise };
      return promise;
    },
  };
}
