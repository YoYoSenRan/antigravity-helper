import { detectHostThemeMode } from '../../host/adapter.ts';
import { subscribeRootAttributes } from '../../host/dom-bus.ts';

const STYLE_ID = 'agt-styles';
const THEME_ATTR = 'data-agt-theme';

/**
 * Injects component & theme stylesheet and keeps html[data-agt-theme] synced with the host appearance.
 */
export function mountTheme(cssText: string): () => void {
  const root = document.documentElement;

  let styleEl = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = STYLE_ID;
    (document.head || root).appendChild(styleEl);
  }
  if (styleEl.textContent !== cssText) {
    styleEl.textContent = cssText;
  }

  let unsubRootAttrs: (() => void) | null = null;
  let mql: MediaQueryList | null = null;

  const syncMode = () => {
    const target = detectHostThemeMode();
    if (root.getAttribute(THEME_ATTR) !== target) {
      root.setAttribute(THEME_ATTR, target);
    }
  };

  const onMediaChange = () => syncMode();

  syncMode();

  if (typeof MutationObserver === 'function') {
    unsubRootAttrs = subscribeRootAttributes(
      () => {
        syncMode();
      },
      { htmlAttributes: ['class', 'style'], bodyAttributes: ['class'] }
    );
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    mql = window.matchMedia('(prefers-color-scheme: dark)');
    mql?.addEventListener('change', onMediaChange);
  }

  return () => {
    unsubRootAttrs?.();
    unsubRootAttrs = null;
    mql?.removeEventListener('change', onMediaChange);
    mql = null;
    root.removeAttribute(THEME_ATTR);
    document.getElementById(STYLE_ID)?.remove();
  };
}
