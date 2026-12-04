import type { ThemeConfig } from '../../shared/config.ts';
import { detectHostThemeMode } from '../host/adapter.ts';
import { subscribeLiveConfig } from '../host/rpc.ts';

const STYLE_ID = 'agt-styles';
const THEME_ATTR = 'data-agt-theme';

/**
 * Injects component & theme stylesheet and keeps html[data-agt-theme] synchronized when theme sync is enabled.
 */
export function mountTheme(config: ThemeConfig, cssText: string): () => void {
  const root = document.documentElement;
  let themeState: ThemeConfig['theme'] = {
    enabled: Boolean(config.theme.enabled),
    mode: config.theme.mode,
  };

  let styleEl = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = STYLE_ID;
    (document.head || root).appendChild(styleEl);
  }
  if (styleEl.textContent !== cssText) {
    styleEl.textContent = cssText;
  }

  let observer: MutationObserver | null = null;
  let mql: MediaQueryList | null = null;

  const syncMode = () => {
    if (!themeState.enabled) {
      root.removeAttribute(THEME_ATTR);
      return;
    }
    const target = themeState.mode === 'auto' ? detectHostThemeMode() : themeState.mode;
    if (root.getAttribute(THEME_ATTR) !== target) {
      root.setAttribute(THEME_ATTR, target);
    }
  };

  const onMediaChange = () => syncMode();

  const stopWatchers = () => {
    observer?.disconnect();
    observer = null;
    mql?.removeEventListener('change', onMediaChange);
    mql = null;
  };

  const startWatchers = () => {
    if (!observer && typeof MutationObserver === 'function') {
      observer = new MutationObserver(() => {
        syncMode();
      });
      observer.observe(root, { attributes: true, attributeFilter: ['class', 'style'] });
      if (document.body) {
        observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
      }
    }
    if (!mql && typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      mql = window.matchMedia('(prefers-color-scheme: dark)');
      mql?.addEventListener('change', onMediaChange);
    }
  };

  const applyThemeConfig = (next: ThemeConfig['theme']) => {
    themeState = {
      enabled: Boolean(next.enabled),
      mode: next.mode,
    };
    if (!themeState.enabled) {
      stopWatchers();
      root.removeAttribute(THEME_ATTR);
      return;
    }
    syncMode();
    startWatchers();
  };

  applyThemeConfig(themeState);

  const unsubscribeLive = subscribeLiveConfig((snap) => {
    if (!snap?.theme) return;
    if (snap.theme.enabled === themeState.enabled && snap.theme.mode === themeState.mode) return;
    applyThemeConfig(snap.theme);
  });

  return () => {
    unsubscribeLive();
    stopWatchers();
    root.removeAttribute(THEME_ATTR);
    document.getElementById(STYLE_ID)?.remove();
  };
}
