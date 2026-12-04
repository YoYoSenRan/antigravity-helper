/**
 * Lightweight mutual-exclusion coordinator for floating popups and slide-out drawers.
 * Ensures floating cards (toolbar card, sidebar hover card, quick menu) and side drawers
 * never overlap or obscure each other in the viewport.
 */

export type OverlayKind =
  | 'toolbar-card'
  | 'hover-card'
  | 'menu'
  | 'perf-drawer'
  | 'monitor-drawer'
  | 'full-pane';

const CONFLICTS: Readonly<Record<OverlayKind, readonly OverlayKind[]>> = {
  'toolbar-card': ['hover-card', 'menu', 'perf-drawer', 'monitor-drawer'],
  'hover-card': ['toolbar-card', 'menu', 'perf-drawer', 'monitor-drawer'],
  menu: ['toolbar-card', 'hover-card'],
  'perf-drawer': ['toolbar-card', 'hover-card', 'menu', 'monitor-drawer'],
  'monitor-drawer': ['toolbar-card', 'hover-card', 'menu', 'perf-drawer'],
  'full-pane': ['toolbar-card', 'hover-card', 'menu'],
};

const registry = new Map<OverlayKind, Set<() => void>>();
let notifyingDepth = 0;

export function registerOverlay(kind: OverlayKind, close: () => void): () => void {
  let set = registry.get(kind);
  if (!set) {
    set = new Set();
    registry.set(kind, set);
  }
  set.add(close);
  return () => {
    const cur = registry.get(kind);
    if (!cur) return;
    cur.delete(close);
    if (cur.size === 0) {
      registry.delete(kind);
    }
  };
}

export function notifyOverlayOpen(kind: OverlayKind): void {
  if (notifyingDepth > 0) return;
  const targets = CONFLICTS[kind];
  if (!targets || targets.length === 0) return;

  notifyingDepth += 1;
  try {
    for (const targetKind of targets) {
      const closers = registry.get(targetKind);
      if (!closers || closers.size === 0) continue;
      for (const close of Array.from(closers)) {
        try {
          close();
        } catch {
          // Isolate individual overlay teardown errors.
        }
      }
    }
  } finally {
    notifyingDepth -= 1;
  }
}

export function resetOverlayBus(): void {
  registry.clear();
  notifyingDepth = 0;
}
