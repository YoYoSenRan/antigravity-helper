import type { ThemeConfig } from '../../../shared/core/config.ts';
import {
  normalizeWallpaperConfig,
  type WallpaperConfig,
  type WallpaperErrorCode,
  type WallpaperMeta,
  type WallpaperStateSnapshot,
} from '../../../shared/features/wallpaper.ts';
import { detectHostThemeMode } from '../../host/adapter.ts';
import { subscribeBodyChildList } from '../../host/dom-bus.ts';
import { callDaemon, isDaemonRpcAvailable, subscribeWallpaperState } from '../../host/rpc.ts';
import {
  clearWallpaperBlobCache,
  revokeUrlSafe,
  seedWallpaperBlobCache,
} from '../../host/wallpaper-cache.ts';

export const WALLPAPER_ROOT_ID = 'agt-wallpaper-root';
export const WALLPAPER_HTML_ATTR = 'data-agt-wallpaper';
export const WALLPAPER_SCOPE_ATTR = 'data-agt-wallpaper-scope';
export const WALLPAPER_CARD_ATTR = 'data-agt-wp-card';
export const WALLPAPER_HOLE_ATTR = 'data-agt-wallpaper-hole';
export const WALLPAPER_TONE_ATTR = 'data-agt-wp-tone';
export const WALLPAPER_HOST_ATTR = 'data-agt-wp-host';
export const WALLPAPER_SHELL_ATTR = 'data-agt-wp-shell';
export const WALLPAPER_SIDEBAR_ATTR = 'data-agt-wp-sidebar';
export const WALLPAPER_PEEK_ATTR = 'data-agt-wp-peeking';

const BROWSER_HOLE_ATTR_RE = /^data-has-.*browser-hole$/i;
const MAX_DATA_URL_FALLBACK_BYTES = 4 * 1024 * 1024;

export { clearWallpaperBlobCache, seedWallpaperBlobCache };

export interface WallpaperRuntimeSnapshot {
  config: WallpaperConfig;
  media: WallpaperMeta | null;
  previewUrl: string;
  tone: 'light' | 'dark';
  holeActive: boolean;
  effectiveScope: 'chat' | 'window';
  renderError: WallpaperErrorCode | null;
}

export interface WallpaperHandle {
  getSnapshot: () => WallpaperRuntimeSnapshot;
  subscribe: (listener: (snap: WallpaperRuntimeSnapshot) => void) => () => void;
  preview: (patch: Partial<WallpaperConfig>) => void;
  applySnapshot: (snapshot: WallpaperStateSnapshot) => void;
  setModalPeek: (active: boolean, anchorEl?: Element | null) => boolean;
  canPeekModal: (anchorEl?: Element | null) => boolean;
  dispose: () => void;
}

export interface MountWallpaperOptions {
  generation?: number;
  initialMedia?: WallpaperMeta | null;
}

function decodeBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(base64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i) & 0xff;
  }
  return out;
}

export function isOpaqueCssBg(bg: string): boolean {
  const norm = String(bg || '').trim().toLowerCase();
  if (!norm || norm === 'transparent' || norm === 'rgba(0, 0, 0, 0)') return false;
  const rgba = norm.match(/^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+%?)\s*\)$/);
  if (rgba) {
    const raw = rgba[1];
    const alpha = raw.endsWith('%') ? Number(raw.slice(0, -1)) / 100 : Number(raw);
    if (Number.isFinite(alpha) && alpha <= 0.02) return false;
  }
  const slashAlpha = norm.match(/\/\s*([\d.]+%?)\s*\)$/);
  if (slashAlpha) {
    const raw = slashAlpha[1];
    const alpha = raw.endsWith('%') ? Number(raw.slice(0, -1)) / 100 : Number(raw);
    if (Number.isFinite(alpha) && alpha <= 0.02) return false;
  }
  return true;
}

/**
 * Detects opaque linear-gradient backdrops (e.g. split-pane tiling backgrounds) while ignoring
 * radial-gradient ambient glows and fully transparent gradients.
 */
export function isOpaqueLinearGradient(bgImage: string): boolean {
  const norm = String(bgImage || '').trim().toLowerCase();
  if (!norm || norm === 'none' || !norm.includes('linear-gradient(')) return false;
  const colorRe =
    /(?:rgba?|hsla?|oklab|oklch|lab|lch|color)\([^)]*\)|#[0-9a-f]{3,8}\b/g;
  const matches = norm.match(colorRe);
  if (!matches) return false;
  for (let i = 0; i < matches.length; i += 1) {
    const token = matches[i]!;
    if (token.startsWith('#')) {
      if (token.length === 5 && token[4] === '0') continue;
      if (token.length === 9 && token.slice(7) === '00') continue;
      return true;
    }
    const rgba = token.match(/^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+%?)\s*\)$/);
    if (rgba) {
      const raw = rgba[1];
      const alpha = raw.endsWith('%') ? Number(raw.slice(0, -1)) / 100 : Number(raw);
      if (Number.isFinite(alpha) && alpha <= 0.15) continue;
      return true;
    }
    const slashAlpha = token.match(/\/\s*([\d.]+%?)\s*\)$/);
    if (slashAlpha) {
      const raw = slashAlpha[1];
      const alpha = raw.endsWith('%') ? Number(raw.slice(0, -1)) / 100 : Number(raw);
      if (Number.isFinite(alpha) && alpha <= 0.15) continue;
      return true;
    }
    return true;
  }
  return false;
}

export interface WallpaperSurfaceTokens {
  chrome: string;
  panel: string;
  card: string;
  elevated: string;
  frame: string;
  border: string;
  blurVal: string;
}

/**
 * Computes coherent translucent surface tokens from a single 0..1 surfaceOpacity slider and tone.
 */
export function computeWallpaperSurfaceTokens(
  surfaceOpacity: number,
  currentTone: 'light' | 'dark'
): WallpaperSurfaceTokens {
  const s = Math.min(1, Math.max(0, surfaceOpacity));
  if (s <= 0.001) {
    return {
      chrome: '0%',
      panel: '0%',
      card: '0%',
      elevated: '0%',
      frame: '0%',
      border: '0%',
      blurVal: 'none',
    };
  }
  if (s >= 0.999) {
    return {
      chrome: '100%',
      panel: '100%',
      card: '100%',
      elevated: '100%',
      frame: '100%',
      border: currentTone === 'light' ? '10%' : '8%',
      blurVal: 'none',
    };
  }
  const shift = currentTone === 'light' ? 0.82 : 1;
  const pct = (exp: number) => `${Math.round(Math.pow(s, exp * shift) * 100)}%`;
  const borderPct = Math.round(Math.min(1, s * 1.35) * (currentTone === 'light' ? 10 : 8));
  return {
    chrome: pct(1.25),
    panel: pct(0.98),
    card: pct(1.38),
    elevated: pct(0.72),
    frame: pct(1.9),
    border: `${borderPct}%`,
    blurVal: 'blur(8px) saturate(1.1)',
  };
}

function hasAnyBrowserHoleAttr(el: Element | null): boolean {
  if (!el || !el.attributes) return false;
  for (let i = 0; i < el.attributes.length; i += 1) {
    const attr = el.attributes[i];
    if (attr && BROWSER_HOLE_ATTR_RE.test(attr.name) && attr.value === 'true') {
      return true;
    }
  }
  return false;
}

function isDialogOrOverlay(el: Element): boolean {
  const role = el.getAttribute?.('role');
  if (role === 'dialog' || role === 'alertdialog' || role === 'menu' || role === 'tooltip') {
    return true;
  }
  if (el.id === 'agt-settings-pane' || el.id === 'agt-toolbar-card' || el.id === 'agt-menu') {
    return true;
  }
  return false;
}

function findVisibleRect(el: Element): { left: number; top: number; width: number; height: number } | null {
  try {
    const r = el.getBoundingClientRect();
    if (!r || r.width <= 0 || r.height <= 0) return null;
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  } catch {
    return null;
  }
}

/**
 * Finds the conversation/main-content host container with multi-tier fallback for host DOM changes.
 */
function findChatHostElement(): HTMLElement | null {
  try {
    const direct = document.querySelector<HTMLElement>('[data-main-content-body="true"]');
    if (direct && !hasAnyBrowserHoleAttr(direct)) {
      const rect = findVisibleRect(direct);
      if (rect && rect.width >= 200 && rect.height >= 160) {
        return direct;
      }
    }

    const anchor =
      document.querySelector<HTMLElement>('[data-testid="conversation-view"]') ??
      document.querySelector<HTMLElement>('.agy-home') ??
      document.querySelector<HTMLElement>('main');

    if (anchor) {
      let cur = anchor.parentElement;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        if (
          !hasAnyBrowserHoleAttr(cur) &&
          !isDialogOrOverlay(cur) &&
          cur.getAttribute('role') !== 'navigation' &&
          cur.getAttribute('data-side-panel-body') !== 'true'
        ) {
          const rect = findVisibleRect(cur);
          if (rect && rect.width >= 320 && rect.height >= 240) {
            const cs = window.getComputedStyle?.(cur);
            if (
              isOpaqueCssBg(cs?.backgroundColor ?? '') ||
              isOpaqueLinearGradient(cs?.backgroundImage ?? '')
            ) {
              return cur;
            }
          }
        }
        cur = cur.parentElement;
      }
    }
  } catch {
    // Ignore transient DOM layout errors.
  }
  return null;
}

/**
 * Finds the enclosing settings dialog and backdrop elements for hold-to-peek transparency.
 */
function findSettingsPeekTargets(anchorEl?: Element | null): HTMLElement[] {
  const targets: HTMLElement[] = [];
  const start = anchorEl ?? document.getElementById('agt-settings-pane');
  if (!start) return targets;

  const dialog = start.closest<HTMLElement>('[role="dialog"], [role="alertdialog"]');
  if (dialog && dialog !== document.body && dialog !== document.documentElement) {
    targets.push(dialog);
    // Also fade an adjacent full-viewport scrim overlay if present inside the modal portal wrapper.
    const parent = dialog.parentElement;
    if (parent && parent !== document.body) {
      for (const sibling of Array.from(parent.children)) {
        if (sibling === dialog || !(sibling instanceof HTMLElement)) continue;
        const rect = findVisibleRect(sibling);
        if (
          rect &&
          rect.width >= window.innerWidth * 0.85 &&
          rect.height >= window.innerHeight * 0.85
        ) {
          targets.push(sibling);
        }
      }
    }
    return targets;
  }

  // Fallback when host omits role="dialog": find nearest large fixed overlay ancestor.
  let cur = start.parentElement;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const cs = window.getComputedStyle?.(cur);
    if (cs && cs.position === 'fixed') {
      const rect = findVisibleRect(cur);
      if (
        rect &&
        rect.width >= window.innerWidth * 0.5 &&
        rect.height >= window.innerHeight * 0.5
      ) {
        targets.push(cur);
        break;
      }
    }
    cur = cur.parentElement;
  }
  return targets;
}

/**
 * Mounts the resilient custom wallpaper renderer, dynamic host backdrop probe, and live preview API.
 */
export function mountWallpaper(
  initialThemeConfig: ThemeConfig,
  opts: MountWallpaperOptions = {}
): WallpaperHandle {
  const gen = opts.generation;
  const isStale = (): boolean =>
    disposed || (gen !== undefined && globalThis.__AGT_GEN__ !== gen);

  let disposed = false;
  let config: WallpaperConfig = normalizeWallpaperConfig(initialThemeConfig.wallpaper);
  let media: WallpaperMeta | null = opts.initialMedia ?? null;
  let renderError: WallpaperErrorCode | null = null;
  let effectiveScope: 'chat' | 'window' = config.scope;
  let holeActive = hasAnyBrowserHoleAttr(document.body);
  let tone: 'light' | 'dark' = detectHostThemeMode();

  let rootEl: HTMLDivElement | null = null;
  let imgEl: HTMLImageElement | null = null;
  let tileEl: HTMLDivElement | null = null;
  let scrimEl: HTMLDivElement | null = null;
  let currentHostEl: HTMLElement | null = null;
  let markedShellEls: HTMLElement[] = [];
  let markedSidebarEls: HTMLElement[] = [];
  let peekEls: HTMLElement[] = [];
  let peeking = false;
  let activeImgSrc = '';
  let fetchedHash = '';
  let fetchInFlightHash = '';
  let failedHash = '';
  let failedRetryAfterMs = 0;
  let fetchSeq = 0;
  let dataFallbackTriedHash = '';

  let previewRafId: number | null = null;
  let pendingPreviewPatch: Partial<WallpaperConfig> | null = null;
  let structureRafId: number | null = null;
  let bodyObserver: MutationObserver | null = null;
  let htmlObserver: MutationObserver | null = null;
  let routeObserver: MutationObserver | null = null;
  let mql: MediaQueryList | null = null;
  let lastProbedPath = '';

  const subscribers = new Set<(snap: WallpaperRuntimeSnapshot) => void>();

  const getCurrentPreviewUrl = (): string => {
    if (!media) return '';
    const cached = globalThis.__AGT_WALLPAPER_BLOB_CACHE__;
    if (cached && cached.hash === media.hash) {
      return cached.blobUrl;
    }
    return '';
  };

  const getSnapshot = (): WallpaperRuntimeSnapshot => ({
    config: { ...config },
    media: media ? { ...media } : null,
    previewUrl: getCurrentPreviewUrl(),
    tone,
    holeActive,
    effectiveScope,
    renderError,
  });

  const notify = () => {
    if (disposed) return;
    const snap = getSnapshot();
    for (const listener of Array.from(subscribers)) {
      try {
        listener(snap);
      } catch {
        // Isolate subscriber failures.
      }
    }
  };

  const clearDynamicMarkers = () => {
    if (currentHostEl) {
      currentHostEl.removeAttribute(WALLPAPER_HOST_ATTR);
      currentHostEl = null;
    }
    for (const el of markedShellEls) {
      el.removeAttribute(WALLPAPER_SHELL_ATTR);
    }
    markedShellEls = [];
    for (const el of markedSidebarEls) {
      el.removeAttribute(WALLPAPER_SIDEBAR_ATTR);
    }
    markedSidebarEls = [];
  };

  const syncTileLayer = () => {
    if (!rootEl) return;
    rootEl.setAttribute('data-agt-wp-fit', config.fit);
    if (!tileEl) return;
    if (config.fit === 'tile' && activeImgSrc) {
      const nextBg = `url("${activeImgSrc.replace(/["\\]/g, '\\$&')}")`;
      if (tileEl.style.backgroundImage !== nextBg) {
        tileEl.style.backgroundImage = nextBg;
      }
    } else if (tileEl.style.backgroundImage) {
      tileEl.style.backgroundImage = '';
    }
  };

  const lastAppliedCssVars = new Map<string, string>();

  const setHtmlCssVarIfChanged = (html: HTMLElement, name: string, value: string) => {
    if (lastAppliedCssVars.get(name) === value) return;
    lastAppliedCssVars.set(name, value);
    html.style.setProperty(name, value);
  };

  const applyCssVars = () => {
    const html = document.documentElement;
    if (!html?.style) return;
    const filterVal = config.blurPx > 0 ? `blur(${config.blurPx}px)` : 'none';
    const surface = computeWallpaperSurfaceTokens(config.surfaceOpacity, tone);
    if (config.replyCard) {
      if (html.getAttribute(WALLPAPER_CARD_ATTR) !== '1') {
        html.setAttribute(WALLPAPER_CARD_ATTR, '1');
      }
    } else if (html.hasAttribute(WALLPAPER_CARD_ATTR)) {
      html.removeAttribute(WALLPAPER_CARD_ATTR);
    }
    setHtmlCssVarIfChanged(html, '--agt-wp-opacity', String(config.opacity));
    setHtmlCssVarIfChanged(html, '--agt-wp-blur', `${config.blurPx}px`);
    setHtmlCssVarIfChanged(html, '--agt-wp-filter', filterVal);
    setHtmlCssVarIfChanged(html, '--agt-wp-scrim', String(config.scrim));
    setHtmlCssVarIfChanged(html, '--agt-wp-fit', config.fit === 'tile' ? 'cover' : config.fit);
    setHtmlCssVarIfChanged(html, '--agt-wp-surface-chrome', surface.chrome);
    setHtmlCssVarIfChanged(html, '--agt-wp-surface-panel', surface.panel);
    setHtmlCssVarIfChanged(html, '--agt-wp-surface-card', surface.card);
    setHtmlCssVarIfChanged(html, '--agt-wp-surface-elevated', surface.elevated);
    setHtmlCssVarIfChanged(html, '--agt-wp-surface-frame', surface.frame);
    setHtmlCssVarIfChanged(html, '--agt-wp-surface-border', surface.border);
    setHtmlCssVarIfChanged(html, '--agt-wp-surface-blur-val', surface.blurVal);
    syncTileLayer();
  };

  const clearCssVars = () => {
    lastAppliedCssVars.clear();
    const html = document.documentElement;
    if (!html?.style) return;
    for (const name of [
      '--agt-wp-opacity',
      '--agt-wp-blur',
      '--agt-wp-filter',
      '--agt-wp-scrim',
      '--agt-wp-fit',
      '--agt-wp-surface-chrome',
      '--agt-wp-surface-panel',
      '--agt-wp-surface-card',
      '--agt-wp-surface-elevated',
      '--agt-wp-surface-frame',
      '--agt-wp-surface-border',
      '--agt-wp-surface-blur-val',
    ]) {
      html.style.removeProperty(name);
    }
  };

  const setAttrIfChanged = (el: Element | null | undefined, name: string, value: string): void => {
    if (el && el.getAttribute(name) !== value) {
      el.setAttribute(name, value);
    }
  };

  const removeAttrIfPresent = (el: Element | null | undefined, name: string): void => {
    if (el && el.hasAttribute(name)) {
      el.removeAttribute(name);
    }
  };

  const syncTone = (): boolean => {
    const nextTone: 'light' | 'dark' = detectHostThemeMode();
    const changed = nextTone !== tone;
    tone = nextTone;
    if (config.enabled && media) {
      setAttrIfChanged(document.documentElement, WALLPAPER_TONE_ATTR, tone);
    } else {
      removeAttrIfPresent(document.documentElement, WALLPAPER_TONE_ATTR);
    }
    return changed;
  };

  const syncHiddenGifState = () => {
    if (!rootEl) return;
    const shouldHideGif = Boolean(document.hidden && media?.ext === '.gif');
    rootEl.style.display = shouldHideGif ? 'none' : '';
  };

  const isProtectedChromeEl = (el: Element): boolean =>
    el.getAttribute('role') === 'navigation' ||
    el.getAttribute('data-side-panel-body') === 'true' ||
    Boolean(el.closest?.('[data-side-panel-body="true"]'));

  const syncDynamicBackdropProbe = (active: boolean) => {
    const nextShells: HTMLElement[] = [];
    const nextSidebars: HTMLElement[] = [];

    if (active && effectiveScope === 'window' && !holeActive && typeof window.getComputedStyle === 'function') {
      lastProbedPath = window.location?.pathname ?? '';
      try {
        const vw = window.innerWidth || 0;
        const vh = window.innerHeight || 0;
        const anchors = Array.from(
          document.querySelectorAll<HTMLElement>(
            '[data-testid="conversation-view"], .agy-home, main'
          )
        ).slice(0, 6);

        if (anchors.length > 0 && vw > 0 && vh > 0) {
          const minW = Math.min(300, vw * 0.3);
          const minH = Math.min(240, vh * 0.4);
          const visited = new Set<HTMLElement>();
          for (const anchor of anchors) {
            let cur = anchor.parentElement;
            while (cur && cur !== document.body && cur !== document.documentElement) {
              if (!visited.has(cur)) {
                visited.add(cur);
                if (!hasAnyBrowserHoleAttr(cur) && !isDialogOrOverlay(cur) && !isProtectedChromeEl(cur)) {
                  const rect = findVisibleRect(cur);
                  if (rect && rect.width >= minW && rect.height >= minH) {
                    const alreadyMarked = cur.getAttribute(WALLPAPER_SHELL_ATTR) === '1';
                    if (alreadyMarked) {
                      nextShells.push(cur);
                    } else {
                      const cs = window.getComputedStyle(cur);
                      if (
                        isOpaqueCssBg(cs.backgroundColor) ||
                        isOpaqueLinearGradient(cs.backgroundImage)
                      ) {
                        nextShells.push(cur);
                      }
                    }
                  }
                }
              }
              cur = cur.parentElement;
            }
          }
        }

        const primarySidebar = document.querySelector<HTMLElement>('[role="navigation"].bg-sidebar');
        if (
          primarySidebar &&
          !hasAnyBrowserHoleAttr(primarySidebar) &&
          !isDialogOrOverlay(primarySidebar)
        ) {
          const rect = findVisibleRect(primarySidebar);
          if (
            rect &&
            rect.left <= 20 &&
            rect.width >= 160 &&
            rect.width <= 480 &&
            rect.height >= vh * 0.6
          ) {
            nextSidebars.push(primarySidebar);
          }
        }
        if (nextSidebars.length === 0) {
          const fallbackCandidates = document.querySelectorAll<HTMLElement>(
            'aside, [role="navigation"], [data-testid="sidebar-split"] > div:first-child'
          );
          for (const el of Array.from(fallbackCandidates)) {
            if (hasAnyBrowserHoleAttr(el) || isDialogOrOverlay(el)) continue;
            const rect = findVisibleRect(el);
            if (
              rect &&
              rect.left <= 20 &&
              rect.width >= 160 &&
              rect.width <= 480 &&
              rect.height >= vh * 0.6 &&
              !nextSidebars.some((picked) => picked.contains(el) || el.contains(picked))
            ) {
              nextSidebars.push(el);
            }
          }
        }
      } catch {
        // Ignore probe failures on transient DOM states.
      }
    }

    const nextShellSet = new Set(nextShells);
    for (const el of markedShellEls) {
      if (!nextShellSet.has(el)) el.removeAttribute(WALLPAPER_SHELL_ATTR);
    }
    for (const el of nextShells) {
      if (el.getAttribute(WALLPAPER_SHELL_ATTR) !== '1') {
        el.setAttribute(WALLPAPER_SHELL_ATTR, '1');
      }
    }
    markedShellEls = nextShells;

    const nextSidebarSet = new Set(nextSidebars);
    for (const el of markedSidebarEls) {
      if (!nextSidebarSet.has(el)) el.removeAttribute(WALLPAPER_SIDEBAR_ATTR);
    }
    for (const el of nextSidebars) {
      if (el.getAttribute(WALLPAPER_SIDEBAR_ATTR) !== '1') {
        el.setAttribute(WALLPAPER_SIDEBAR_ATTR, '1');
      }
    }
    markedSidebarEls = nextSidebars;
  };

  const unmountLayer = () => {
    clearDynamicMarkers();
    if (rootEl) {
      try {
        rootEl.remove();
      } catch {
        // Ignore DOM removal errors.
      }
      rootEl = null;
      imgEl = null;
      tileEl = null;
      scrimEl = null;
      activeImgSrc = '';
    }
    const existing = document.getElementById(WALLPAPER_ROOT_ID);
    if (existing) existing.remove();
    const html = document.documentElement;
    if (html) {
      removeAttrIfPresent(html, WALLPAPER_HTML_ATTR);
      removeAttrIfPresent(html, WALLPAPER_SCOPE_ATTR);
      removeAttrIfPresent(html, WALLPAPER_CARD_ATTR);
      removeAttrIfPresent(html, WALLPAPER_HOLE_ATTR);
      removeAttrIfPresent(html, WALLPAPER_TONE_ATTR);
    }
    clearCssVars();
  };

  const ensureLayerMounted = (targetParent: HTMLElement): HTMLDivElement => {
    if (rootEl && rootEl.parentElement === targetParent) {
      return rootEl;
    }
    if (!rootEl) {
      document.getElementById(WALLPAPER_ROOT_ID)?.remove();
      const root = document.createElement('div');
      root.id = WALLPAPER_ROOT_ID;
      root.className = 'agt-wp-root';
      root.setAttribute('aria-hidden', 'true');
      root.setAttribute('data-agt-i18n-ignore', 'true');

      const img = document.createElement('img');
      img.className = 'agt-wp-media';
      img.alt = '';
      img.decoding = 'async';
      img.draggable = false;
      img.setAttribute('aria-hidden', 'true');
      img.addEventListener('error', () => {
        if (isStale() || !media) return;
        const cached = globalThis.__AGT_WALLPAPER_BLOB_CACHE__;
        if (
          cached &&
          cached.hash === media.hash &&
          cached.dataUrl &&
          dataFallbackTriedHash !== media.hash &&
          img.src !== cached.dataUrl
        ) {
          dataFallbackTriedHash = media.hash;
          activeImgSrc = cached.dataUrl;
          img.src = cached.dataUrl;
          syncTileLayer();
          return;
        }
        renderError = 'decode-failed';
        notify();
      });
      img.addEventListener('load', () => {
        if (isStale()) return;
        const cached = globalThis.__AGT_WALLPAPER_BLOB_CACHE__;
        if (cached && cached.blobUrl && img.src === cached.blobUrl && cached.dataUrl) {
          cached.dataUrl = undefined;
        }
        if (renderError === 'decode-failed') {
          renderError = null;
          notify();
        }
      });

      const tile = document.createElement('div');
      tile.className = 'agt-wp-tile';
      tile.setAttribute('aria-hidden', 'true');

      const scrim = document.createElement('div');
      scrim.className = 'agt-wp-scrim';
      scrim.setAttribute('aria-hidden', 'true');

      root.appendChild(img);
      root.appendChild(tile);
      root.appendChild(scrim);
      rootEl = root;
      imgEl = img;
      tileEl = tile;
      scrimEl = scrim;
    }

    if (targetParent.firstChild) {
      targetParent.insertBefore(rootEl, targetParent.firstChild);
    } else {
      targetParent.appendChild(rootEl);
    }
    return rootEl;
  };

  const fetchMediaIfNeeded = async () => {
    if (isStale() || !config.enabled || !media) return;
    const targetHash = media.hash;
    const cached = globalThis.__AGT_WALLPAPER_BLOB_CACHE__;
    if (cached && cached.hash === targetHash && cached.blobUrl) {
      fetchedHash = targetHash;
      failedHash = '';
      failedRetryAfterMs = 0;
      render();
      return;
    }
    if (failedHash === targetHash && Date.now() < failedRetryAfterMs) return;
    if (fetchInFlightHash === targetHash || !isDaemonRpcAvailable()) return;

    const seq = ++fetchSeq;
    fetchInFlightHash = targetHash;
    try {
      const res = await callDaemon('wallpaper.getMedia', {
        expectedHash: cached?.hash || undefined,
      });
      if (isStale() || seq !== fetchSeq) return;
      if (!res.ok) {
        if (res.code === 'no-media') {
          media = null;
          failedHash = '';
          failedRetryAfterMs = 0;
          clearWallpaperBlobCache();
          unmountLayer();
        } else {
          renderError = res.code;
          failedHash = targetHash;
          failedRetryAfterMs = Date.now() + 30_000;
        }
        notify();
        return;
      }
      if (res.unchanged) {
        fetchedHash = targetHash;
        failedHash = '';
        failedRetryAfterMs = 0;
        render();
        return;
      }
      if (!res.base64 || !res.mimeType || !res.hash) {
        renderError = 'decode-failed';
        failedHash = targetHash;
        failedRetryAfterMs = Date.now() + 30_000;
        notify();
        return;
      }

      const existing = globalThis.__AGT_WALLPAPER_BLOB_CACHE__;
      if (existing && existing.hash === res.hash && existing.blobUrl) {
        fetchedHash = res.hash;
        failedHash = '';
        failedRetryAfterMs = 0;
        renderError = null;
        render();
        notify();
        return;
      }

      const b64 = res.base64;
      const dataUrlCandidate =
        b64.length <= Math.ceil((MAX_DATA_URL_FALLBACK_BYTES * 4) / 3) + 4
          ? `data:${res.mimeType};base64,${b64}`
          : undefined;
      let blob: Blob | null = null;
      if (typeof fetch === 'function') {
        try {
          blob = await (await fetch(dataUrlCandidate ?? `data:${res.mimeType};base64,${b64}`)).blob();
        } catch {
          blob = null;
        }
      }
      if (!blob) blob = new Blob([decodeBase64ToUint8Array(b64)], { type: res.mimeType });
      const blobUrl = URL.createObjectURL(blob);
      const dataUrl = blob.size <= MAX_DATA_URL_FALLBACK_BYTES ? dataUrlCandidate : undefined;

      seedWallpaperBlobCache(res.hash, blobUrl, res.mimeType, dataUrl);
      fetchedHash = res.hash;
      failedHash = '';
      failedRetryAfterMs = 0;
      renderError = null;
      render();
      notify();
    } catch {
      if (!isStale() && seq === fetchSeq) {
        renderError = 'io-failed';
        failedHash = targetHash;
        failedRetryAfterMs = Date.now() + 30_000;
        notify();
      }
    } finally {
      if (fetchInFlightHash === targetHash) {
        fetchInFlightHash = '';
      }
    }
  };

  const render = () => {
    if (isStale()) return;
    holeActive = hasAnyBrowserHoleAttr(document.body);
    const html = document.documentElement;
    if (!html || !document.body) return;

    const active = Boolean(config.enabled && media);
    if (!active) {
      unmountLayer();
      syncObservers(false);
      return;
    }

    const previewUrl = getCurrentPreviewUrl();
    if (!previewUrl) {
      syncTone();
      applyCssVars();
      if (holeActive) {
        setAttrIfChanged(html, WALLPAPER_HOLE_ATTR, '1');
      } else {
        removeAttrIfPresent(html, WALLPAPER_HOLE_ATTR);
      }
      if (
        fetchedHash !== media!.hash &&
        !(failedHash === media!.hash && Date.now() < failedRetryAfterMs)
      ) {
        void fetchMediaIfNeeded();
      }
      // Do not attach body routeObserver before media is ready; prevents error/render feedback loops.
      syncObservers(false);
      return;
    }

    // Resolve chat host container and backdrop probe BEFORE writing html attributes/CSS vars to avoid forced style recalc.
    const chatHost = config.scope === 'chat' ? findChatHostElement() : null;
    effectiveScope = config.scope === 'chat' && chatHost ? 'chat' : 'window';
    syncDynamicBackdropProbe(true);

    syncTone();
    applyCssVars();

    if (holeActive) {
      setAttrIfChanged(html, WALLPAPER_HOLE_ATTR, '1');
    } else {
      removeAttrIfPresent(html, WALLPAPER_HOLE_ATTR);
    }

    let targetParent: HTMLElement = document.body;
    if (effectiveScope === 'chat' && chatHost) {
      targetParent = chatHost;
      if (currentHostEl && currentHostEl !== chatHost) {
        removeAttrIfPresent(currentHostEl, WALLPAPER_HOST_ATTR);
      }
      currentHostEl = chatHost;
      setAttrIfChanged(chatHost, WALLPAPER_HOST_ATTR, '1');
    } else if (currentHostEl) {
      removeAttrIfPresent(currentHostEl, WALLPAPER_HOST_ATTR);
      currentHostEl = null;
    }

    setAttrIfChanged(html, WALLPAPER_HTML_ATTR, 'on');
    setAttrIfChanged(html, WALLPAPER_SCOPE_ATTR, effectiveScope);

    ensureLayerMounted(targetParent);
    if (imgEl) {
      if (config.fit === 'tile') {
        if (activeImgSrc) {
          activeImgSrc = '';
          imgEl.removeAttribute('src');
        }
      } else if (activeImgSrc !== previewUrl) {
        activeImgSrc = previewUrl;
        dataFallbackTriedHash = '';
        imgEl.src = previewUrl;
      }
    }
    syncTileLayer();
    syncHiddenGifState();
    syncObservers(true);
  };

  const scheduleStructureSync = () => {
    if (isStale() || structureRafId !== null) return;
    structureRafId = window.requestAnimationFrame(() => {
      structureRafId = null;
      if (!isStale()) render();
    });
  };

  const onVisibilityChange = () => {
    if (!isStale()) syncHiddenGifState();
  };

  const onMediaThemeChange = () => {
    if (!isStale() && syncTone()) {
      if (config.enabled && media) applyCssVars();
      notify();
    }
  };

  let unsubRouteDom: (() => void) | null = null;
  let lastChatHostProbeAtMs = 0;

  const syncObservers = (needActive: boolean) => {
    if (!needActive) {
      if (bodyObserver) {
        bodyObserver.disconnect();
        bodyObserver = null;
      }
      if (htmlObserver) {
        htmlObserver.disconnect();
        htmlObserver = null;
      }
      if (unsubRouteDom) {
        unsubRouteDom();
        unsubRouteDom = null;
      }
      if (routeObserver) {
        routeObserver.disconnect();
        routeObserver = null;
      }
      return;
    }

    if (!bodyObserver && document.body && typeof MutationObserver === 'function') {
      bodyObserver = new MutationObserver((records) => {
        if (isStale()) return;
        let holeChanged = false;
        let toneChanged = false;
        for (let i = 0; i < records.length; i += 1) {
          const name = records[i]?.attributeName || '';
          if (BROWSER_HOLE_ATTR_RE.test(name)) holeChanged = true;
          if (name === 'class' || name === 'style' || name === 'data-agy-theme') toneChanged = true;
        }
        if (holeChanged) {
          const nextHole = hasAnyBrowserHoleAttr(document.body);
          if (nextHole !== holeActive) {
            holeActive = nextHole;
            render();
            notify();
          }
        }
        if (toneChanged && syncTone()) {
          if (config.enabled && media) applyCssVars();
          notify();
        }
      });
      bodyObserver.observe(document.body, {
        attributes: true,
        attributeFilter: [
          'class',
          'style',
          'data-agy-theme',
          'data-has-browser-hole',
          'data-has-drawer-browser-hole',
          'data-has-three-layer-browser-hole',
        ],
      });
    }

    if (!htmlObserver && document.documentElement && typeof MutationObserver === 'function') {
      htmlObserver = new MutationObserver(() => {
        if (!isStale() && syncTone()) {
          if (config.enabled && media) applyCssVars();
          notify();
        }
      });
      htmlObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['class', 'style', 'data-agt-theme'],
      });
    }

    // Share the single document.body childList observer (already filters streaming, floating portals & sidebar churn).
    if (!unsubRouteDom && document.body && typeof MutationObserver === 'function') {
      unsubRouteDom = subscribeBodyChildList(
        () => {
          if (isStale() || !config.enabled || !media) return;
          if (config.scope === 'chat') {
            if (effectiveScope === 'chat') {
              if (rootEl?.isConnected && currentHostEl?.isConnected) return;
              scheduleStructureSync();
              return;
            }
            if (!rootEl?.isConnected) {
              scheduleStructureSync();
              return;
            }
            const nowMs = Date.now();
            if (nowMs - lastChatHostProbeAtMs >= 250) {
              lastChatHostProbeAtMs = nowMs;
              if (findChatHostElement()) {
                scheduleStructureSync();
              }
            }
            return;
          }
          if (!rootEl?.isConnected) {
            scheduleStructureSync();
            return;
          }
          const currentPath = window.location?.pathname ?? '';
          const hasDetachedProbe =
            markedShellEls.some((el) => !el.isConnected) ||
            markedSidebarEls.some((el) => !el.isConnected);
          if (hasDetachedProbe || currentPath !== lastProbedPath) {
            scheduleStructureSync();
          }
        },
        { ignoreFloatingAndSidebar: true }
      );
    }
  };

  const clearPeekState = () => {
    peeking = false;
    document.documentElement?.removeAttribute('data-agt-wp-peek-active');
    for (const el of peekEls) {
      el.removeAttribute(WALLPAPER_PEEK_ATTR);
    }
    peekEls = [];
  };

  const setModalPeek = (active: boolean, anchorEl?: Element | null): boolean => {
    if (isStale()) return false;
    if (!active) {
      clearPeekState();
      return true;
    }
    const targets = findSettingsPeekTargets(anchorEl);
    if (targets.length === 0) return false;
    clearPeekState();
    peeking = true;
    peekEls = targets;
    document.documentElement?.setAttribute('data-agt-wp-peek-active', 'true');
    for (const el of peekEls) {
      el.setAttribute(WALLPAPER_PEEK_ATTR, 'true');
    }
    return true;
  };

  const onGlobalPeekRelease = () => {
    if (peeking) clearPeekState();
  };

  const onGlobalKeyDown = (e: KeyboardEvent) => {
    if (peeking && e.key === 'Escape') {
      clearPeekState();
    }
  };

  try {
    document.addEventListener?.('visibilitychange', onVisibilityChange);
    window.addEventListener?.('pointerup', onGlobalPeekRelease);
    window.addEventListener?.('pointercancel', onGlobalPeekRelease);
    window.addEventListener?.('blur', onGlobalPeekRelease);
    window.addEventListener?.('keydown', onGlobalKeyDown);
    mql = window.matchMedia?.('(prefers-color-scheme: dark)') ?? null;
    mql?.addEventListener?.('change', onMediaThemeChange);
  } catch {
    // Ignore listener errors in restricted environments.
  }

  const applySnapshot = (snapshot: WallpaperStateSnapshot) => {
    if (isStale() || !snapshot) return;
    pendingPreviewPatch = null;
    if (previewRafId !== null) {
      try {
        window.cancelAnimationFrame(previewRafId);
      } catch {}
      previewRafId = null;
    }
    const prevHash = media?.hash ?? '';
    config = normalizeWallpaperConfig(snapshot.config);
    media = snapshot.media ?? null;
    renderError = null;
    const nextHash = media?.hash ?? '';
    if (prevHash !== nextHash) {
      fetchedHash = '';
      failedHash = '';
      failedRetryAfterMs = 0;
      dataFallbackTriedHash = '';
      if (!media) {
        clearWallpaperBlobCache();
      }
    } else if (config.enabled) {
      // Allow immediate retry when user explicitly updates snapshot or re-enables wallpaper.
      failedHash = '';
      failedRetryAfterMs = 0;
    }
    if (!config.enabled) {
      fetchedHash = '';
      clearWallpaperBlobCache();
    }
    render();
    notify();
  };

  const preview = (patch: Partial<WallpaperConfig>) => {
    if (isStale()) return;
    pendingPreviewPatch = { ...(pendingPreviewPatch ?? {}), ...patch };
    if (previewRafId !== null) return;
    previewRafId = window.requestAnimationFrame(() => {
      previewRafId = null;
      if (isStale() || !pendingPreviewPatch) return;
      const merged = normalizeWallpaperConfig({ ...config, ...pendingPreviewPatch });
      pendingPreviewPatch = null;
      const scopeChanged = merged.scope !== config.scope;
      config = merged;
      if (!config.enabled || !media) {
        unmountLayer();
        return;
      }
      if (scopeChanged) {
        render();
      } else {
        applyCssVars();
      }
    });
  };

  const unsubscribeRpc = subscribeWallpaperState((snapshot) => {
    applySnapshot(snapshot);
  });

  render();

  const dispose = () => {
    disposed = true;
    clearPeekState();
    unsubscribeRpc();
    subscribers.clear();
    if (previewRafId !== null) {
      try {
        window.cancelAnimationFrame(previewRafId);
      } catch {}
      previewRafId = null;
    }
    if (structureRafId !== null) {
      try {
        window.cancelAnimationFrame(structureRafId);
      } catch {}
      structureRafId = null;
    }
    syncObservers(false);
    try {
      document.removeEventListener?.('visibilitychange', onVisibilityChange);
      window.removeEventListener?.('pointerup', onGlobalPeekRelease);
      window.removeEventListener?.('pointercancel', onGlobalPeekRelease);
      window.removeEventListener?.('blur', onGlobalPeekRelease);
      window.removeEventListener?.('keydown', onGlobalKeyDown);
      mql?.removeEventListener?.('change', onMediaThemeChange);
    } catch {}
    unmountLayer();

    // Deferred cache revocation: keeps Blob URL alive across immediate hot-reloads while freeing
    // memory after a real uninstall or teardown.
    if (gen !== undefined) {
      setTimeout(() => {
        if (globalThis.__AGT_GEN__ === gen) {
          clearWallpaperBlobCache();
        }
      }, 1500);
    }
  };

  return {
    getSnapshot,
    subscribe(listener) {
      subscribers.add(listener);
      return () => {
        subscribers.delete(listener);
      };
    },
    preview,
    applySnapshot,
    setModalPeek,
    canPeekModal(anchorEl) {
      return findSettingsPeekTargets(anchorEl).length > 0;
    },
    dispose,
  };
}
