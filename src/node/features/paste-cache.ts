import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  INPUT_MAX_PASTE_FILE_BYTES,
  INPUT_MAX_PASTE_TEXT_BYTES,
  type InputSaveFileRequest,
  type InputSaveFileResult,
  type InputSaveTextRequest,
  type InputSaveTextResult,
} from '../../shared/features/input-assist.ts';

const ALLOWED_TEXT_EXTS = new Set(['txt', 'json', 'csv', 'tsv', 'sql', 'md', 'log']);
const PASTE_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1_000;
const PASTE_CACHE_MAX_FILES = 100;
const PASTE_CACHE_MAX_TOTAL_BYTES = 256 * 1024 * 1024;
const WINDOWS_RESERVED_BASENAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const BIDI_AND_CONTROL_RE = /[\x00-\x1f\x7f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const STRICT_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

function resolvePasteCacheDir(stateDir: string): string {
  return path.join(stateDir, 'paste-cache');
}

function makeStamp(nowMs: number): string {
  return new Date(nowMs).toISOString().replace(/[:.]/g, '-').slice(0, 19);
}

function sanitizeFilename(raw: unknown): string {
  const input = typeof raw === 'string' ? raw.trim() : '';
  const base = path.basename(input || 'pasted-file.bin');
  let cleaned = base
    .replace(BIDI_AND_CONTROL_RE, '')
    .replace(/[<>:"/\\|?*]+/g, '_')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
    .trim();
  if (!cleaned) return 'pasted-file.bin';
  if (WINDOWS_RESERVED_BASENAME_RE.test(cleaned)) {
    cleaned = `_${cleaned}`;
  }
  if (cleaned.length <= 80) return cleaned;
  const ext = path.extname(cleaned).slice(0, 16);
  const stem = cleaned.slice(0, Math.max(1, 80 - ext.length)).replace(/[. ]+$/, '') || 'file';
  return `${stem}${ext}`;
}

async function ensureSafeCacheDir(cacheDir: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const st = await fs.promises.lstat(cacheDir);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      return { ok: false, error: 'Refusing to write into symlinked or non-directory paste-cache' };
    }
    return { ok: true };
  } catch (err) {
    const code = err && typeof err === 'object' && 'code' in err ? String(err.code) : '';
    if (code !== 'ENOENT') {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
  try {
    await fs.promises.mkdir(cacheDir, { recursive: true, mode: 0o700 });
    const st = await fs.promises.lstat(cacheDir);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      return { ok: false, error: 'Refusing to write into symlinked paste-cache' };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function writeFileExclusiveNoFollow(fullPath: string, buf: Buffer): Promise<void> {
  const flags =
    fs.constants.O_WRONLY |
    fs.constants.O_CREAT |
    fs.constants.O_EXCL |
    (typeof fs.constants.O_NOFOLLOW === 'number' ? fs.constants.O_NOFOLLOW : 0);
  const handle = await fs.promises.open(fullPath, flags, 0o600);
  try {
    await handle.writeFile(buf);
  } finally {
    await handle.close();
  }
}

export async function prunePasteCacheDir(cacheDir: string, nowMs = Date.now()): Promise<void> {
  try {
    const dirStat = await fs.promises.lstat(cacheDir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return;
    const dirents = await fs.promises.readdir(cacheDir, { withFileTypes: true });
    const fileDirents = dirents.filter((d) => d.isFile() && !d.isSymbolicLink());
    const entries: Array<{ full: string; mtimeMs: number; size: number }> = [];
    for (let i = 0; i < fileDirents.length; i += 16) {
      const chunk = fileDirents.slice(i, i + 16);
      const stats = await Promise.all(
        chunk.map(async (d) => {
          const full = path.join(cacheDir, d.name);
          try {
            const st = await fs.promises.lstat(full);
            if (st.isSymbolicLink() || !st.isFile()) return null;
            return { full, mtimeMs: st.mtimeMs, size: st.size };
          } catch {
            return null;
          }
        })
      );
      for (const s of stats) {
        if (s) entries.push(s);
      }
    }
    entries.sort((a, b) => b.mtimeMs - a.mtimeMs);

    let keptBytes = 0;
    for (let i = 0; i < entries.length; i += 1) {
      const item = entries[i];
      const expired = nowMs - item.mtimeMs > PASTE_CACHE_MAX_AGE_MS;
      const overCount = i >= PASTE_CACHE_MAX_FILES;
      const overBytes = i > 0 && keptBytes + item.size > PASTE_CACHE_MAX_TOTAL_BYTES;
      if (expired || overCount || overBytes) {
        try {
          await fs.promises.unlink(item.full);
        } catch {
          // Ignore best-effort cleanup failure.
        }
      } else {
        keptBytes += item.size;
      }
    }
  } catch {
    // Ignore missing or unreadable cache directory.
  }
}

export async function savePastedTextAttachment(
  stateDir: string,
  req: InputSaveTextRequest,
  nowMs = Date.now()
): Promise<InputSaveTextResult> {
  if (!req || typeof req.content !== 'string' || !req.content) {
    return { ok: false, error: 'Empty paste content' };
  }
  const buf = Buffer.from(req.content, 'utf8');
  if (buf.byteLength > INPUT_MAX_PASTE_TEXT_BYTES) {
    return { ok: false, error: 'Pasted text exceeds 16 MB limit' };
  }

  const rawExt = typeof req.ext === 'string' ? req.ext.trim().toLowerCase().replace(/^\./, '') : 'txt';
  const ext = ALLOWED_TEXT_EXTS.has(rawExt) ? rawExt : 'txt';
  const cacheDir = resolvePasteCacheDir(stateDir);
  const safeDir = await ensureSafeCacheDir(cacheDir);
  if (!safeDir.ok) {
    return { ok: false, error: safeDir.error };
  }
  try {
    const token = crypto.randomBytes(4).toString('hex');
    const name = `paste-${makeStamp(nowMs)}-${token}.${ext}`;
    const fullPath = path.join(cacheDir, name);
    await writeFileExclusiveNoFollow(fullPath, buf);
    await prunePasteCacheDir(cacheDir, nowMs);
    return { ok: true, path: fullPath, name, bytes: buf.byteLength };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function savePastedFileAttachment(
  stateDir: string,
  req: InputSaveFileRequest,
  nowMs = Date.now()
): Promise<InputSaveFileResult> {
  if (!req || typeof req.base64 !== 'string' || !req.base64) {
    return { ok: false, error: 'Empty file payload' };
  }
  const b64 = req.base64.trim();
  if (!b64 || b64.length % 4 !== 0 || !STRICT_BASE64_RE.test(b64)) {
    return { ok: false, error: 'Invalid base64 payload' };
  }
  const estimatedBytes = Math.floor((b64.length * 3) / 4);
  if (estimatedBytes > INPUT_MAX_PASTE_FILE_BYTES + 4096) {
    return { ok: false, error: 'File payload exceeds 12 MB RPC limit' };
  }

  let buf: Buffer;
  try {
    buf = Buffer.from(b64, 'base64');
  } catch {
    return { ok: false, error: 'Invalid base64 payload' };
  }
  if (buf.byteLength === 0 || buf.byteLength > INPUT_MAX_PASTE_FILE_BYTES) {
    return { ok: false, error: 'File payload exceeds size bounds' };
  }

  const safeName = sanitizeFilename(req.filename);
  const cacheDir = resolvePasteCacheDir(stateDir);
  const safeDir = await ensureSafeCacheDir(cacheDir);
  if (!safeDir.ok) {
    return { ok: false, error: safeDir.error };
  }
  try {
    const token = crypto.randomBytes(4).toString('hex');
    const name = `file-${makeStamp(nowMs)}-${token}-${safeName}`;
    const fullPath = path.join(cacheDir, name);
    await writeFileExclusiveNoFollow(fullPath, buf);
    await prunePasteCacheDir(cacheDir, nowMs);
    return { ok: true, path: fullPath, name: safeName, bytes: buf.byteLength };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}
