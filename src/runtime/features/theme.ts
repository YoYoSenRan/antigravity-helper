import type { ThemeConfig } from '../../shared/config.ts';
import { detectHostThemeMode } from '../host/adapter.ts';

const STYLE_ID = 'agt-styles';
const THEME_ATTR = 'data-agt-theme';

/**
 * Injects component & theme stylesheet and keeps html[data-agt-theme] synchronized when theme sync is enabled.
 */
export function mountTheme(config: ThemeConfig, cssText: string): () => void {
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

  if (!config.theme.enabled) {
    root.removeAttribute(THEME_ATTR);
    return () => {
      root.removeAttribute(THEME_ATTR);
      document.getElementById(STYLE_ID)?.remove();
    };
  }

  const syncMode = () => {
    const target = config.theme.mode === 'auto' ? detectHostThemeMode() : config.theme.mode;
    if (root.getAttribute(THEME_ATTR) !== target) {
      root.setAttribute(THEME_ATTR, target);
    }
  };

  syncMode();

  const observer = new MutationObserver(() => {
    syncMode();
  });
  observer.observe(root, { attributes: true, attributeFilter: ['class', 'style'] });
  if (document.body) {
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
  }

  const mql = window.matchMedia?.('(prefers-color-scheme: dark)') ?? null;
  const onMediaChange = () => syncMode();
  mql?.addEventListener('change', onMediaChange);

  return () => {
    observer.disconnect();
    mql?.removeEventListener('change', onMediaChange);
    root.removeAttribute(THEME_ATTR);
    document.getElementById(STYLE_ID)?.remove();
  };
}
