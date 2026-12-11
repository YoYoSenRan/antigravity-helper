import { PET_ATLAS_HASH } from '../../../shared/features/pet-atlas-meta.ts';
import { callDaemon, isDaemonRpcAvailable } from '../../host/rpc.ts';

export type PetAtlasDrawable = HTMLImageElement | ImageBitmap;

export interface PetAtlasAsset {
  readonly hash: string;
  readonly url: string;
  readonly img: PetAtlasDrawable | null;
}

interface Store {
  a: PetAtlasAsset | null;
  e?: string;
  p: Promise<PetAtlasAsset | null> | null;
  ls: Set<(a: PetAtlasAsset) => void>;
}

declare global {
  var __AGT_PET_ATLAS_STORE__: Store | undefined;
}

const st = (): Store => (globalThis.__AGT_PET_ATLAS_STORE__ ??= { a: null, p: null, ls: new Set() });
const valid = (s: Store): PetAtlasAsset | null => (s.a?.img && s.e === PET_ATLAS_HASH ? s.a : null);

export const getCachedPetAtlas = (): PetAtlasAsset | null => valid(st());

export function subscribePetAtlas(cb: (asset: PetAtlasAsset) => void): () => void {
  const s = st();
  const cur = valid(s);
  if (cur) cb(cur);
  s.ls.add(cb);
  return () => s.ls.delete(cb);
}

export function ensurePetAtlasLoaded(): Promise<PetAtlasAsset | null> {
  const s = st();
  const cur = valid(s);
  if (cur) return Promise.resolve(cur);
  if (s.p) return s.p;
  if (!isDaemonRpcAvailable()) return Promise.resolve(null);
  return (s.p = (async () => {
    try {
      const r = await callDaemon('pet.getAtlas', { expectedHash: undefined });
      if (!r.ok || !r.base64 || !r.hash) return null;
      const mime = r.mimeType || 'image/webp';
      const dataUrl = `data:${mime};base64,${r.base64}`;
      let url = dataUrl;
      let blob: Blob | null = null;
      try {
        const b = atob(r.base64);
        const u = new Uint8Array(b.length);
        for (let i = 0; i < b.length; i += 1) u[i] = b.charCodeAt(i) & 255;
        if (typeof Blob !== 'undefined') {
          blob = new Blob([u], { type: mime });
          if (typeof URL?.createObjectURL === 'function') url = URL.createObjectURL(blob);
        }
      } catch {}
      let img: PetAtlasDrawable | null =
        typeof Image === 'undefined'
          ? null
          : await new Promise<HTMLImageElement | null>((res) => {
              const el = new Image();
              el.decoding = 'async';
              el.onload = () => res(el);
              el.onerror = () => (el.src !== dataUrl ? (el.src = dataUrl) : res(null));
              el.src = url;
            });
      if (!img && blob && typeof createImageBitmap === 'function') {
        try {
          img = await createImageBitmap(blob);
        } catch {}
      }
      if (!img && (typeof Image !== 'undefined' || typeof createImageBitmap === 'function')) {
        if (url.startsWith('blob:')) try { URL.revokeObjectURL(url); } catch {}
        return null;
      }
      const finalUrl = img && 'src' in img && img.src ? img.src : url;
      if (s.a?.url && s.a.url !== finalUrl && s.a.url.startsWith('blob:')) {
        try { URL.revokeObjectURL(s.a.url); } catch {}
      }
      if (s.a?.img && s.a.img !== img && 'close' in s.a.img) {
        try { s.a.img.close(); } catch {}
      }
      const next: PetAtlasAsset = { hash: r.hash, url: finalUrl, img };
      s.a = next;
      s.e = PET_ATLAS_HASH;
      for (const cb of s.ls) cb(next);
      return next;
    } catch {
      return null;
    } finally {
      s.p = null;
    }
  })());
}
