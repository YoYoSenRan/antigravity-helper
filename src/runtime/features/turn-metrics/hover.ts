const HOVER_OPEN_DELAY_MS = 35;
const HOVER_SWITCH_DELAY_MS = 25;
const HOVER_TRANSIT_IDLE_MS = 340;
const HOVER_BRIDGE_IDLE_MS = 240;
const REVERSAL_PX = 8;
const TRIGGER_EDGE_SLOP_PX = 2;
const CARD_EDGE_SLOP_PX = 4;
const CORRIDOR_EXIT_PAD_PX = 14;
const CORRIDOR_CARD_PAD_PX = 8;
const CORRIDOR_TRIGGER_PAD_PX = 12;

export type TurnPopoverPlacement = 'top' | 'bottom';

export interface TurnMetricsHoverOptions {
  getActiveTrigger: () => HTMLSpanElement | null;
  getCardEl: () => HTMLDivElement | null;
  getPlacement: () => TurnPopoverPlacement;
  isDisposed: () => boolean;
  isPinned: () => boolean;
  isOpen: () => boolean;
  openFor: (triggerEl: HTMLSpanElement) => void;
  close: () => void;
}

export interface TurnMetricsHoverController {
  onTriggerEnter: (triggerEl: HTMLSpanElement) => void;
  onTriggerLeave: (triggerEl: HTMLSpanElement, e: MouseEvent) => void;
  onCardEnter: () => void;
  onCardLeave: (e: MouseEvent) => void;
  clearTransit: () => void;
  clearAll: () => void;
}

function containsNode(root: Node | null, target: unknown): boolean {
  if (!root || !target) return false;
  let cur = target as { parentNode?: unknown } | null;
  while (cur) {
    if (cur === root) return true;
    cur = (cur.parentNode ?? null) as typeof cur;
  }
  return false;
}

function isPointInsideRect(x: number, y: number, rect: DOMRect, padX: number, padY: number): boolean {
  return (
    x >= rect.left - padX &&
    x <= rect.right + padX &&
    y >= rect.top - padY &&
    y <= rect.bottom + padY
  );
}

/**
 * Manages direction- and trajectory-aware hover open/close for the per-turn usage popover
 * across both `bottom` and `top` placements. Moving away from the card (opposite vertical
 * direction, sideways off the corridor, or reversing mid-transit) closes immediately with 0ms delay.
 */
export function createTurnMetricsHoverController(
  opts: TurnMetricsHoverOptions
): TurnMetricsHoverController {
  let hoverOpenTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingOpenTrigger: HTMLSpanElement | null = null;
  let hoverCloseTimer: ReturnType<typeof setTimeout> | null = null;
  let stopHoverTransit: (() => void) | null = null;

  const clearTransit = () => {
    if (stopHoverTransit) {
      stopHoverTransit();
      stopHoverTransit = null;
    }
  };

  const clearOpenTimer = () => {
    if (hoverOpenTimer !== null) {
      clearTimeout(hoverOpenTimer);
      hoverOpenTimer = null;
    }
    pendingOpenTrigger = null;
  };

  const clearCloseTimer = () => {
    if (hoverCloseTimer !== null) {
      clearTimeout(hoverCloseTimer);
      hoverCloseTimer = null;
    }
  };

  const clearAll = () => {
    clearTransit();
    clearOpenTimer();
    clearCloseTimer();
  };

  const closeImmediately = () => {
    if (opts.isDisposed() || opts.isPinned()) return;
    clearAll();
    if (opts.isOpen()) {
      opts.close();
    }
  };

  /**
   * Tracks pointer movement across the gap between `source` and `target` along axis `dir`
   * (+1 = moving downward toward target, -1 = moving upward toward target).
   * Closes at 0ms when the pointer reverses away, leaves the safe triangle, or overshoots.
   */
  const startCorridorTransit = (params: {
    mode: 'trigger-to-card' | 'card-to-trigger';
    dir: 1 | -1;
    leaveX: number;
    leaveY: number;
    triggerRect: DOMRect;
    cardRect: DOMRect;
    idleMs: number;
  }) => {
    clearTransit();
    clearCloseTimer();

    const { mode, dir, leaveX, leaveY, triggerRect, cardRect, idleMs } = params;
    const leaveP = dir * leaveY;
    let bestP = leaveP;

    const resetIdleClose = () => {
      clearCloseTimer();
      hoverCloseTimer = setTimeout(() => {
        hoverCloseTimer = null;
        clearTransit();
        if (!opts.isDisposed() && !opts.isPinned() && opts.isOpen()) {
          opts.close();
        }
      }, idleMs);
    };

    const onPointerMove = (ev: PointerEvent) => {
      if (opts.isDisposed() || opts.isPinned() || !opts.isOpen()) {
        clearAll();
        return;
      }

      const liveCard = opts.getCardEl()?.getBoundingClientRect() ?? cardRect;
      const liveTrigger = opts.getActiveTrigger()?.getBoundingClientRect() ?? triggerRect;
      const x = ev.clientX;
      const y = ev.clientY;

      if (
        isPointInsideRect(x, y, liveCard, 2, 2) ||
        isPointInsideRect(x, y, liveTrigger, 0, 0)
      ) {
        clearAll();
        return;
      }

      const targetRect = mode === 'trigger-to-card' ? liveCard : liveTrigger;
      const sourceRect = mode === 'trigger-to-card' ? liveTrigger : liveCard;

      const sourceFarY = dir === 1 ? sourceRect.top : sourceRect.bottom;
      const targetNearY = dir === 1 ? targetRect.top : targetRect.bottom;
      const targetFarY = dir === 1 ? targetRect.bottom : targetRect.top;

      const curP = dir * y;
      const sourceFarP = dir * sourceFarY;
      const targetNearP = dir * targetNearY;
      const targetFarP = dir * targetFarY;

      const targetPadX =
        mode === 'trigger-to-card' ? CORRIDOR_CARD_PAD_PX : CORRIDOR_TRIGGER_PAD_PX;
      const targetMinX = targetRect.left - targetPadX;
      const targetMaxX = targetRect.right + targetPadX;

      const outOfVerticalBounds = curP < sourceFarP - 4 || curP > targetFarP + 4;
      const outOfHorizontalBounds = x < targetMinX || x > targetMaxX;
      const reversed = curP < bestP - REVERSAL_PX;

      if (outOfVerticalBounds || outOfHorizontalBounds || reversed) {
        closeImmediately();
        return;
      }

      // Safe triangle linearly expands from [leaveX - 14, leaveX + 14] at exit
      // to [targetMinX, targetMaxX] at the target's near edge.
      const spanP = targetNearP - leaveP;
      const t = spanP > 1 ? Math.max(0, Math.min(1, (curP - leaveP) / spanP)) : 1;
      const startLeft = Math.max(targetMinX, leaveX - CORRIDOR_EXIT_PAD_PX);
      const startRight = Math.min(targetMaxX, leaveX + CORRIDOR_EXIT_PAD_PX);
      const corridorMinX = startLeft + (targetMinX - startLeft) * t;
      const corridorMaxX = startRight + (targetMaxX - startRight) * t;

      if (x < corridorMinX || x > corridorMaxX) {
        closeImmediately();
        return;
      }

      if (curP > bestP + 1) {
        bestP = curP;
        resetIdleClose();
      }
    };

    document.addEventListener('pointermove', onPointerMove, { passive: true });
    stopHoverTransit = () => {
      document.removeEventListener('pointermove', onPointerMove);
    };
    resetIdleClose();
  };

  const onTriggerEnter = (triggerEl: HTMLSpanElement) => {
    if (opts.isDisposed() || opts.isPinned()) return;
    clearTransit();
    clearCloseTimer();
    if (opts.isOpen() && opts.getActiveTrigger() === triggerEl) {
      clearOpenTimer();
      return;
    }
    if (pendingOpenTrigger === triggerEl && hoverOpenTimer !== null) return;
    clearOpenTimer();
    pendingOpenTrigger = triggerEl;
    const delay = opts.isOpen() ? HOVER_SWITCH_DELAY_MS : HOVER_OPEN_DELAY_MS;
    hoverOpenTimer = setTimeout(() => {
      hoverOpenTimer = null;
      pendingOpenTrigger = null;
      if (opts.isDisposed() || opts.isPinned()) return;
      opts.openFor(triggerEl);
    }, delay);
  };

  const onTriggerLeave = (triggerEl: HTMLSpanElement, e: MouseEvent) => {
    if (opts.isDisposed() || opts.isPinned()) return;
    if (pendingOpenTrigger === triggerEl) {
      clearOpenTimer();
    }
    if (!opts.isOpen() || opts.getActiveTrigger() !== triggerEl) {
      return;
    }

    const cardEl = opts.getCardEl();
    if (containsNode(cardEl, e.relatedTarget)) {
      clearAll();
      return;
    }

    const triggerRect = triggerEl.getBoundingClientRect();
    const cardRect = cardEl?.getBoundingClientRect();
    if (!triggerRect || !cardRect) {
      closeImmediately();
      return;
    }

    const placement = opts.getPlacement();
    const dir: 1 | -1 = placement === 'bottom' ? 1 : -1;

    // Close immediately when leaving via the opposite vertical edge, overshooting past the card,
    // or exiting horizontally beyond the card envelope.
    const leavingOppositeSide =
      dir === 1
        ? e.clientY <= triggerRect.top + TRIGGER_EDGE_SLOP_PX || e.clientY > cardRect.bottom + 4
        : e.clientY >= triggerRect.bottom - TRIGGER_EDGE_SLOP_PX || e.clientY < cardRect.top - 4;
    const outsideCardX = e.clientX < cardRect.left - 6 || e.clientX > cardRect.right + 6;

    if (leavingOppositeSide || outsideCardX) {
      closeImmediately();
      return;
    }

    startCorridorTransit({
      mode: 'trigger-to-card',
      dir,
      leaveX: e.clientX,
      leaveY: e.clientY,
      triggerRect,
      cardRect,
      idleMs: HOVER_TRANSIT_IDLE_MS,
    });
  };

  const onCardEnter = () => {
    if (opts.isDisposed() || opts.isPinned()) return;
    clearTransit();
    clearCloseTimer();
  };

  const onCardLeave = (e: MouseEvent) => {
    if (opts.isDisposed() || opts.isPinned() || !opts.isOpen()) return;
    const triggerEl = opts.getActiveTrigger();
    if (containsNode(triggerEl, e.relatedTarget)) {
      clearAll();
      return;
    }

    const cardEl = opts.getCardEl();
    const cardRect = cardEl?.getBoundingClientRect();
    const triggerRect = triggerEl?.getBoundingClientRect();
    if (!cardRect || !triggerRect) {
      closeImmediately();
      return;
    }

    const placement = opts.getPlacement();
    // Returning from card -> trigger moves opposite to trigger -> card.
    const returnDir: 1 | -1 = placement === 'bottom' ? -1 : 1;
    const leavingTowardTriggerY =
      returnDir === -1
        ? e.clientY <= cardRect.top + CARD_EDGE_SLOP_PX && e.clientY >= triggerRect.top - 4
        : e.clientY >= cardRect.bottom - CARD_EDGE_SLOP_PX && e.clientY <= triggerRect.bottom + 4;
    const withinTriggerSpanX =
      e.clientX >= triggerRect.left - CORRIDOR_TRIGGER_PAD_PX &&
      e.clientX <= triggerRect.right + CORRIDOR_TRIGGER_PAD_PX;

    if (!leavingTowardTriggerY || !withinTriggerSpanX) {
      closeImmediately();
      return;
    }

    startCorridorTransit({
      mode: 'card-to-trigger',
      dir: returnDir,
      leaveX: e.clientX,
      leaveY: e.clientY,
      triggerRect,
      cardRect,
      idleMs: HOVER_BRIDGE_IDLE_MS,
    });
  };

  return {
    onTriggerEnter,
    onTriggerLeave,
    onCardEnter,
    onCardLeave,
    clearTransit,
    clearAll,
  };
}
