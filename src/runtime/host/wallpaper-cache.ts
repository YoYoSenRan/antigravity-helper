export interface WallpaperBlobCacheEntry {
  hash: string;
  mimeType: string;
  blobUrl: string;
  dataUrl?: string;
}

declare global {
  var __AGT_WALLPAPER_BLOB_CACHE__: WallpaperBlobCacheEntry | undefined;
}

export function revokeUrlSafe(url: string): void {
  if (!url || !url.startsWith('blob:')) return;
  try {
    URL.revokeObjectURL(url);
  } catch {
    // Ignore revoke errors in non-browser test environments.
  }
}

/**
 * Seeds the cross-reload Blob cache (e.g. immediately after local upload) so UI renders with zero delay.
 */
export function seedWallpaperBlobCache(
  hash: string,
  blobUrl: string,
  mimeType: string,
  dataUrl?: string
): void {
  const prev = globalThis.__AGT_WALLPAPER_BLOB_CACHE__;
  if (prev && prev.blobUrl !== blobUrl) {
    revokeUrlSafe(prev.blobUrl);
  }
  globalThis.__AGT_WALLPAPER_BLOB_CACHE__ = { hash, blobUrl, mimeType, dataUrl };
}

/**
 * Clears and revokes any cached Blob URL held across hot reloads.
 */
export function clearWallpaperBlobCache(): void {
  const prev = globalThis.__AGT_WALLPAPER_BLOB_CACHE__;
  globalThis.__AGT_WALLPAPER_BLOB_CACHE__ = undefined;
  if (prev?.blobUrl) {
    revokeUrlSafe(prev.blobUrl);
  }
}
