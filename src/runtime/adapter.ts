import { cleanModelLabel } from '../shared/quota-logic.ts';

export const SELECTORS = {
  permissionsTrigger: '[data-testid="permissions-selector-trigger"]',
  composerBox: '[data-testid="agent-input-box"]',
  composerSurface: '.surface-composer',
  composerFooter: '.agy-composer-footer',
  modelTrigger: '[data-testid="model-selector-trigger"]',
} as const;

export interface ComposerQuotaMount {
  anchor: HTMLElement;
  parent: HTMLElement;
  composerBox: HTMLElement | null;
}

/**
 * Finds the active composer's permissions trigger (left insertion anchor) and enclosing input box.
 */
export function findComposerQuotaMount(): ComposerQuotaMount | null {
  try {
    const triggers = Array.from(
      document.querySelectorAll<HTMLElement>(SELECTORS.permissionsTrigger)
    );
    if (triggers.length === 0) return null;

    let anchor: HTMLElement | null = null;
    for (const candidate of triggers) {
      const rect = candidate.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        anchor = candidate;
        break;
      }
    }
    if (!anchor) anchor = triggers[0];
    const parent = anchor.parentElement;
    if (!parent) return null;

    const composerBox =
      anchor.closest<HTMLElement>(SELECTORS.composerBox) ??
      anchor.closest<HTMLElement>(SELECTORS.composerSurface) ??
      anchor.closest<HTMLElement>(SELECTORS.composerFooter);

    return { anchor, parent, composerBox };
  } catch {
    return null;
  }
}

export interface CloudCodeService {
  retrieveUserQuotaSummary(forceRefresh?: boolean): Promise<unknown>;
}

interface ReactFiberNode {
  return?: ReactFiberNode | null;
  memoizedProps?: {
    value?: {
      core?: {
        cloudCodeService?: CloudCodeService;
      };
    };
    ['aria-label']?: string;
  };
}

function getReactFiber(el: Element): ReactFiberNode | null {
  const rec = el as unknown as Record<string, unknown>;
  const key = Object.keys(rec).find(
    (k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')
  );
  if (!key) return null;
  const node = rec[key];
  return node && typeof node === 'object' ? (node as ReactFiberNode) : null;
}

/**
 * Locates Antigravity's native cloudCodeService by walking React Fiber contexts.
 */
export function findCloudCodeService(): CloudCodeService | null {
  try {
    const els = document.querySelectorAll('body *');
    const limit = Math.min(els.length, 300);
    for (let n = 0; n < limit; n++) {
      const el = els[n];
      if (!el) continue;
      let fiber = getReactFiber(el);
      for (let i = 0; fiber && i < 120; i++, fiber = fiber.return ?? null) {
        const svc = fiber.memoizedProps?.value?.core?.cloudCodeService;
        if (svc && typeof svc.retrieveUserQuotaSummary === 'function') {
          return svc;
        }
      }
    }
  } catch {
    // Host DOM may still be mounting during startup.
  }
  return null;
}

/**
 * Passively taps host-initiated retrieveUserQuotaSummary calls and returns an untap cleanup.
 */
export function tapCloudCodeService(
  svc: CloudCodeService,
  onResult: (res: unknown, forced: boolean) => void,
  isInternal: () => boolean
): () => void {
  const hadOwnProp = Object.prototype.hasOwnProperty.call(svc, 'retrieveUserQuotaSummary');
  const desc = hadOwnProp ? Object.getOwnPropertyDescriptor(svc, 'retrieveUserQuotaSummary') : null;
  if (desc && (!desc.writable || !desc.configurable)) {
    return () => {};
  }
  if (!hadOwnProp && !Object.isExtensible(svc)) {
    return () => {};
  }

  const orig = svc.retrieveUserQuotaSummary;
  let active = true;

  const wrapper: CloudCodeService['retrieveUserQuotaSummary'] = function (
    this: unknown,
    forceRefresh?: boolean
  ) {
    const promise = orig.apply(this, arguments as unknown as [boolean?]);
    if (active && !isInternal() && promise && typeof promise.then === 'function') {
      promise.then(
        (res) => {
          if (active) onResult(res, forceRefresh === true);
        },
        () => {}
      );
    }
    return promise;
  };

  try {
    svc.retrieveUserQuotaSummary = wrapper;
  } catch {
    return () => {};
  }

  return () => {
    active = false;
    try {
      if (svc.retrieveUserQuotaSummary === wrapper) {
        if (hadOwnProp) {
          svc.retrieveUserQuotaSummary = orig;
        } else {
          delete (svc as unknown as Record<string, unknown>).retrieveUserQuotaSummary;
        }
      }
    } catch {
      // Ignore cleanup errors if host already disposed the service object.
    }
  };
}

/**
 * Reads the currently selected model name from Antigravity's model selector button.
 */
export function readSelectedModelLabel(): string {
  try {
    const el = document.querySelector(SELECTORS.modelTrigger);
    if (!el) return '';

    const dataLabel = el.getAttribute('data-model-label');
    if (dataLabel) {
      const cleaned = cleanModelLabel(dataLabel);
      if (cleaned) return cleaned;
    }

    let fiber = getReactFiber(el);
    for (let i = 0; i < 6 && fiber; i++, fiber = fiber.return ?? null) {
      const aria = fiber.memoizedProps?.['aria-label'];
      if (typeof aria === 'string' && /^(?:Select model|Model(?:\s+selector)?)(?:,\s*current)?:/i.test(aria)) {
        const cleaned = cleanModelLabel(aria);
        if (cleaned) return cleaned;
      }
    }

    const origAria = el.getAttribute('data-ag-orig-aria-label') ?? el.getAttribute('aria-label');
    if (origAria) {
      const cleaned = cleanModelLabel(origAria);
      if (cleaned) return cleaned;
    }

    return cleanModelLabel((el as HTMLElement).innerText || el.textContent || '');
  } catch {
    return '';
  }
}

/**
 * Detects whether the host window is currently using light or dark mode.
 */
export function detectHostThemeMode(): 'light' | 'dark' {
  const body = document.body;
  if (body) {
    if (
      body.classList.contains('dark') ||
      body.classList.contains('theme-dark') ||
      body.classList.contains('dark-theme')
    ) {
      return 'dark';
    }
    if (
      body.classList.contains('light') ||
      body.classList.contains('theme-light') ||
      body.classList.contains('light-theme')
    ) {
      return 'light';
    }
  }

  try {
    const stored = Storage.prototype.getItem.call(localStorage, 'theme-mode');
    if (stored === 'dark' || stored === 'light') return stored;
  } catch {
    // localStorage may be unavailable in restricted contexts.
  }

  if (document.documentElement?.style.colorScheme === 'dark') {
    return 'dark';
  }
  if (window.matchMedia?.('(prefers-color-scheme: dark)').matches) {
    return 'dark';
  }
  return 'light';
}
