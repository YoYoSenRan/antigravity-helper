export type WallpaperScope = 'chat' | 'window';
export type WallpaperFit = 'cover' | 'contain' | 'fill' | 'tile' | 'none';
export type WallpaperExt = '.jpg' | '.jpeg' | '.png' | '.webp' | '.gif' | '.avif';

export type WallpaperErrorCode =
  | 'unsupported-format'
  | 'file-too-large'
  | 'invalid-magic-bytes'
  | 'empty-file'
  | 'decode-failed'
  | 'io-failed'
  | 'no-media'
  | 'symlink-blocked';

export const WALLPAPER_SCOPES: readonly WallpaperScope[] = ['chat', 'window'];
export const WALLPAPER_FITS: readonly WallpaperFit[] = ['cover', 'contain', 'fill', 'tile', 'none'];

export const WALLPAPER_LIMITS = Object.freeze({
  maxBytes: 10 * 1024 * 1024, // 10 MiB
  maxGifBytes: 8 * 1024 * 1024, // 8 MiB
  opacityMin: 0.05,
  opacityMax: 0.85,
  blurMin: 0,
  blurMax: 24,
  scrimMin: 0,
  scrimMax: 0.85,
  surfaceOpacityMin: 0,
  surfaceOpacityMax: 1,
});

export const WALLPAPER_MIME_BY_EXT: Readonly<Record<WallpaperExt, string>> = Object.freeze({
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
});

export const WALLPAPER_EXT_BY_MIME: Readonly<Record<string, WallpaperExt>> = Object.freeze({
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
});

export const WALLPAPER_ALLOWED_EXTS: readonly WallpaperExt[] = Object.freeze([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.gif',
  '.avif',
]);

export const WALLPAPER_ACCEPT_ATTR = 'image/jpeg,image/png,image/webp,image/gif,image/avif';

export interface WallpaperConfig {
  enabled: boolean;
  scope: WallpaperScope;
  fit: WallpaperFit;
  opacity: number;
  blurPx: number;
  scrim: number;
  replyCard: boolean;
  surfaceOpacity: number;
}

export const DEFAULT_WALLPAPER_CONFIG: WallpaperConfig = {
  enabled: false,
  scope: 'chat',
  fit: 'cover',
  opacity: 0.28,
  blurPx: 2,
  scrim: 0.45,
  replyCard: true,
  surfaceOpacity: 0.68,
};

export interface WallpaperMeta {
  filename: string;
  ext: WallpaperExt;
  mimeType: string;
  bytes: number;
  width: number | null;
  height: number | null;
  hash: string;
  updatedAt: number;
}

export interface WallpaperStateSnapshot {
  config: WallpaperConfig;
  media: WallpaperMeta | null;
}

const VALID_SCOPES: ReadonlySet<string> = new Set(WALLPAPER_SCOPES);
const VALID_FITS: ReadonlySet<string> = new Set(WALLPAPER_FITS);
const VALID_EXTS: ReadonlySet<string> = new Set(WALLPAPER_ALLOWED_EXTS);
const AVIF_BRANDS: ReadonlySet<string> = new Set(['avif', 'avis', 'mif1', 'msf1']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function clampNumber(
  raw: unknown,
  min: number,
  max: number,
  fallback: number,
  decimals: number
): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : NaN;
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.min(max, Math.max(min, n));
  if (decimals <= 0) return Math.round(clamped);
  const factor = 10 ** decimals;
  return Math.round(clamped * factor) / factor;
}

/**
 * Normalizes untrusted partial JSON into a safe WallpaperConfig with bounded visual parameters.
 */
export function normalizeWallpaperConfig(raw: unknown): WallpaperConfig {
  const obj = isRecord(raw) ? raw : {};
  const rawScope = typeof obj.scope === 'string' ? obj.scope.trim().toLowerCase() : '';
  const rawFit = typeof obj.fit === 'string' ? obj.fit.trim().toLowerCase() : '';

  let replyCard = DEFAULT_WALLPAPER_CONFIG.replyCard;
  if (typeof obj.replyCard === 'boolean') {
    replyCard = obj.replyCard;
  } else if (obj.replyCard === undefined && typeof obj.surfaceMode === 'string') {
    const legacyMode = obj.surfaceMode.trim().toLowerCase();
    if (legacyMode === 'none') replyCard = false;
    else if (legacyMode === 'card' || legacyMode === 'column') replyCard = true;
  }

  return {
    enabled:
      typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_WALLPAPER_CONFIG.enabled,
    scope: VALID_SCOPES.has(rawScope)
      ? (rawScope as WallpaperScope)
      : DEFAULT_WALLPAPER_CONFIG.scope,
    fit: VALID_FITS.has(rawFit) ? (rawFit as WallpaperFit) : DEFAULT_WALLPAPER_CONFIG.fit,
    opacity: clampNumber(
      obj.opacity,
      WALLPAPER_LIMITS.opacityMin,
      WALLPAPER_LIMITS.opacityMax,
      DEFAULT_WALLPAPER_CONFIG.opacity,
      2
    ),
    blurPx: clampNumber(
      obj.blurPx,
      WALLPAPER_LIMITS.blurMin,
      WALLPAPER_LIMITS.blurMax,
      DEFAULT_WALLPAPER_CONFIG.blurPx,
      0
    ),
    scrim: clampNumber(
      obj.scrim,
      WALLPAPER_LIMITS.scrimMin,
      WALLPAPER_LIMITS.scrimMax,
      DEFAULT_WALLPAPER_CONFIG.scrim,
      2
    ),
    replyCard,
    surfaceOpacity: clampNumber(
      obj.surfaceOpacity,
      WALLPAPER_LIMITS.surfaceOpacityMin,
      WALLPAPER_LIMITS.surfaceOpacityMax,
      DEFAULT_WALLPAPER_CONFIG.surfaceOpacity,
      2
    ),
  };
}

/**
 * Sanitizes a user-supplied filename to a single safe basename without path separators or control chars.
 */
export function sanitizeWallpaperFilename(raw: string, fallbackExt: WallpaperExt): string {
  const cleaned = String(raw || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .split(/[\\/]/)
    .pop()
    ?.trim();
  if (!cleaned) return `wallpaper${fallbackExt}`;
  return cleaned.length > 120 ? cleaned.slice(0, 120) : cleaned;
}

/**
 * Extracts a whitelisted wallpaper extension from a filename, or null when unsupported.
 */
export function resolveWallpaperExtFromName(filename: string): WallpaperExt | null {
  const base = String(filename || '').trim().toLowerCase();
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return null;
  const ext = base.slice(dot);
  return VALID_EXTS.has(ext) ? (ext as WallpaperExt) : null;
}

/**
 * Resolves a whitelisted wallpaper extension from a MIME type string, or null when unsupported.
 */
export function resolveWallpaperExtFromMime(mimeType: string): WallpaperExt | null {
  const norm = String(mimeType || '').split(';')[0]?.trim().toLowerCase() ?? '';
  return WALLPAPER_EXT_BY_MIME[norm] ?? null;
}

/**
 * Resolves an allowed extension from filename first, falling back to MIME type.
 */
export function resolveAllowedWallpaperExt(
  filename: string,
  mimeType?: string
): WallpaperExt | null {
  const fromName = resolveWallpaperExtFromName(filename);
  if (fromName) return fromName;
  return mimeType ? resolveWallpaperExtFromMime(mimeType) : null;
}

/**
 * Returns the maximum allowed file size in bytes for a given image extension.
 */
export function getMaxWallpaperBytesForExt(ext: WallpaperExt): number {
  return ext === '.gif' ? WALLPAPER_LIMITS.maxGifBytes : WALLPAPER_LIMITS.maxBytes;
}

/**
 * Estimates decoded byte length from a raw base64 string without allocating the decoded buffer.
 */
export function estimateBase64DecodedBytes(rawBase64: string): number {
  const trimmed = String(rawBase64 || '').replace(/\s+/g, '');
  if (!trimmed) return 0;
  let padding = 0;
  if (trimmed.endsWith('==')) padding = 2;
  else if (trimmed.endsWith('=')) padding = 1;
  return Math.max(0, Math.floor((trimmed.length * 3) / 4) - padding);
}

function readAscii(bytes: Uint8Array, start: number, length: number): string {
  if (bytes.length < start + length) return '';
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += String.fromCharCode(bytes[start + i]);
  }
  return out;
}

/**
 * Validates that the binary header matches the declared whitelisted image format.
 */
export function verifyWallpaperMagicBytes(ext: WallpaperExt, header: Uint8Array): boolean {
  if (!header || header.length < 4) return false;

  if (ext === '.jpg' || ext === '.jpeg') {
    return header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff;
  }

  if (ext === '.png') {
    return (
      header.length >= 8 &&
      header[0] === 0x89 &&
      header[1] === 0x50 &&
      header[2] === 0x4e &&
      header[3] === 0x47 &&
      header[4] === 0x0d &&
      header[5] === 0x0a &&
      header[6] === 0x1a &&
      header[7] === 0x0a
    );
  }

  if (ext === '.gif') {
    if (header.length < 6) return false;
    const sig = readAscii(header, 0, 6);
    return sig === 'GIF87a' || sig === 'GIF89a';
  }

  if (ext === '.webp') {
    return (
      header.length >= 12 &&
      readAscii(header, 0, 4) === 'RIFF' &&
      readAscii(header, 8, 4) === 'WEBP'
    );
  }

  if (ext === '.avif') {
    if (header.length < 12 || readAscii(header, 4, 4) !== 'ftyp') return false;
    const major = readAscii(header, 8, 4);
    if (major === 'avif' || major === 'avis') return true;
    if (!AVIF_BRANDS.has(major)) return false;
    // Check compatible brands starting at byte 16 when major brand is generic ISO BMFF (mif1/msf1).
    const boxSize =
      ((header[0] << 24) >>> 0) | (header[1] << 16) | (header[2] << 8) | header[3];
    const limit = Math.min(header.length, boxSize >= 16 ? boxSize : header.length);
    for (let offset = 16; offset + 4 <= limit; offset += 4) {
      const brand = readAscii(header, offset, 4);
      if (brand === 'avif' || brand === 'avis') return true;
    }
    return false;
  }

  return false;
}

/**
 * Validates and normalizes persisted wallpaper metadata JSON.
 */
export function normalizeWallpaperMeta(raw: unknown): WallpaperMeta | null {
  if (!isRecord(raw)) return null;
  const rawExt = typeof raw.ext === 'string' ? raw.ext.trim().toLowerCase() : '';
  if (!VALID_EXTS.has(rawExt)) return null;
  const ext = rawExt as WallpaperExt;

  const hash = typeof raw.hash === 'string' ? raw.hash.trim() : '';
  if (!/^[a-f0-9]{8,64}$/i.test(hash)) return null;

  const bytes = Number(raw.bytes);
  if (!Number.isInteger(bytes) || bytes <= 0 || bytes > getMaxWallpaperBytesForExt(ext)) {
    return null;
  }

  const widthRaw = raw.width;
  const heightRaw = raw.height;
  const width =
    typeof widthRaw === 'number' && Number.isInteger(widthRaw) && widthRaw > 0 ? widthRaw : null;
  const height =
    typeof heightRaw === 'number' && Number.isInteger(heightRaw) && heightRaw > 0
      ? heightRaw
      : null;

  const updatedAtRaw = Number(raw.updatedAt);
  const updatedAt = Number.isFinite(updatedAtRaw) && updatedAtRaw > 0 ? updatedAtRaw : 0;

  return {
    filename: sanitizeWallpaperFilename(typeof raw.filename === 'string' ? raw.filename : '', ext),
    ext,
    mimeType: WALLPAPER_MIME_BY_EXT[ext],
    bytes,
    width,
    height,
    hash: hash.toLowerCase(),
    updatedAt,
  };
}

/**
 * Returns true when visual tuning sliders and fit mode match default values.
 */
export function isDefaultWallpaperVisualParams(cfg: WallpaperConfig): boolean {
  return (
    cfg.fit === DEFAULT_WALLPAPER_CONFIG.fit &&
    cfg.opacity === DEFAULT_WALLPAPER_CONFIG.opacity &&
    cfg.blurPx === DEFAULT_WALLPAPER_CONFIG.blurPx &&
    cfg.scrim === DEFAULT_WALLPAPER_CONFIG.scrim &&
    cfg.replyCard === DEFAULT_WALLPAPER_CONFIG.replyCard &&
    cfg.surfaceOpacity === DEFAULT_WALLPAPER_CONFIG.surfaceOpacity
  );
}

/**
 * Formats byte count into a compact human-readable KB / MB string.
 */
export function formatWallpaperBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(bytes >= 10 * 1024 * 1024 ? 1 : 2)} MB`;
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
