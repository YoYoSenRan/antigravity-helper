const HOVER_OPEN_DELAY_MS = 35;
const HOVER_BRIDGE_DELAY_MS = 280;
const HOVER_TRANSIT_IDLE_MS = 340;

export interface HoverControllerOptions {
  getTriggerEl: () => HTMLElement | null;
  getCardEl: () => HTMLElement | null;
  isDisposed: () => boolean;
  isPinned: () => boolean;
  isOpen: () => boolean;
  isBusy: () => boolean;
  setOpen: (next: boolean) => void;
}

export interface HoverController {
  scheduleOpen: () => void;
  scheduleClose: (delayMs: number) => void;
  onTriggerLeave: (e: MouseEvent) => void;
  onCardLeave: (e: MouseEvent) => void;
  clearTransit: () => void;
  clearAll: () => void;
}

/**
 * Manages hover open/close and an upward pointer corridor between the bottom trigger and floating card.
 */
export function createHoverController(opts: HoverControllerOptions): HoverController {
  let hoverOpenTimer: number | null = null;
  let hoverCloseTimer: number | null = null;
  let stopHoverTransit: (() => void) | null = null;

  const clearTransit = () => {
    if (stopHoverTransit) {
      stopHoverTransit();
      stopHoverTransit = null;
    }
  };

  const clearAll = () => {
    clearTransit();
    if (hoverOpenTimer !== null) {
      window.clearTimeout(hoverOpenTimer);
      hoverOpenTimer = null;
    }
    if (hoverCloseTimer !== null) {
      window.clearTimeout(hoverCloseTimer);
      hoverCloseTimer = null;
    }
  };

  const scheduleOpen = () => {
    if (opts.isDisposed() || opts.isPinned()) return;
    clearTransit();
    if (hoverCloseTimer !== null) {
      window.clearTimeout(hoverCloseTimer);
      hoverCloseTimer = null;
    }
    if (opts.isOpen() || hoverOpenTimer !== null) return;
    hoverOpenTimer = window.setTimeout(() => {
      hoverOpenTimer = null;
      opts.setOpen(true);
    }, HOVER_OPEN_DELAY_MS);
  };

  const scheduleClose = (delayMs: number) => {
    if (opts.isDisposed() || opts.isPinned()) return;
    clearTransit();
    if (hoverOpenTimer !== null) {
      window.clearTimeout(hoverOpenTimer);
      hoverOpenTimer = null;
    }
    if (hoverCloseTimer !== null) {
      window.clearTimeout(hoverCloseTimer);
      hoverCloseTimer = null;
    }
    if (!opts.isOpen()) return;
    if (delayMs <= 0) {
      opts.setOpen(false);
      return;
    }
    hoverCloseTimer = window.setTimeout(() => {
      hoverCloseTimer = null;
      opts.setOpen(false);
    }, delayMs);
  };

  const startTriggerToCardTransit = (
    leaveX: number,
    leaveY: number,
    triggerRect: DOMRect,
    cardRect: DOMRect
  ) => {
    clearTransit();
    let highestY = leaveY;

    const resetIdleClose = () => {
      if (hoverCloseTimer !== null) window.clearTimeout(hoverCloseTimer);
      hoverCloseTimer = window.setTimeout(() => {
        hoverCloseTimer = null;
        clearTransit();
        if (!opts.isDisposed() && !opts.isPinned() && opts.isOpen()) {
          opts.setOpen(false);
        }
      }, HOVER_TRANSIT_IDLE_MS);
    };

    const onPointerMove = (ev: PointerEvent) => {
      if (opts.isDisposed() || opts.isPinned() || !opts.isOpen()) {
        clearTransit();
        return;
      }

      const liveCard = opts.getCardEl()?.getBoundingClientRect() ?? cardRect;
      const liveTrigger = opts.getTriggerEl()?.getBoundingClientRect() ?? triggerRect;
      const x = ev.clientX;
      const y = ev.clientY;

      const insideCard =
        x >= liveCard.left - 2 &&
        x <= liveCard.right + 2 &&
        y >= liveCard.top - 2 &&
        y <= liveCard.bottom + 4;
      const insideTrigger =
        x >= liveTrigger.left &&
        x <= liveTrigger.right &&
        y >= liveTrigger.top &&
        y <= liveTrigger.bottom;
      if (insideCard || insideTrigger) {
        clearAll();
        return;
      }

      const outOfBounds =
        y > liveTrigger.bottom + 4 ||
        x < liveCard.left - 16 ||
        x > liveCard.right + 16;
      const reversedDownward = y > highestY + 12;
      const sidewaysToolbarSlide = Math.abs(x - leaveX) >= 24 && y >= leaveY - 3;

      if (outOfBounds || reversedDownward || sidewaysToolbarSlide) {
        scheduleClose(0);
        return;
      }

      if (y < highestY - 1) {
        highestY = y;
        resetIdleClose();
      }
    };

    document.addEventListener('pointermove', onPointerMove, { passive: true });
    stopHoverTransit = () => {
      document.removeEventListener('pointermove', onPointerMove);
    };
    resetIdleClose();
  };

  const onTriggerLeave = (e: MouseEvent) => {
    if (opts.isDisposed() || opts.isPinned()) return;
    if (!opts.isOpen()) {
      clearAll();
      return;
    }
    const cardEl = opts.getCardEl();
    const next = e.relatedTarget as Node | null;
    if (next && cardEl?.contains(next)) {
      clearAll();
      return;
    }

    const triggerEl = e.currentTarget as HTMLElement | null;
    const triggerRect = triggerEl?.getBoundingClientRect();
    const cardRect = cardEl?.getBoundingClientRect();
    if (!triggerRect || !cardRect) {
      scheduleClose(0);
      return;
    }

    if (
      e.clientY >= triggerRect.bottom - 2 ||
      e.clientX < cardRect.left - 12 ||
      e.clientX > cardRect.right + 12
    ) {
      scheduleClose(0);
      return;
    }

    startTriggerToCardTransit(e.clientX, e.clientY, triggerRect, cardRect);
  };

  const onCardLeave = (e: MouseEvent) => {
    if (opts.isDisposed() || opts.isPinned() || opts.isBusy()) return;
    const triggerEl = opts.getTriggerEl();
    const next = e.relatedTarget as Node | null;
    if (next && triggerEl?.contains(next)) return;

    const cardEl = e.currentTarget as HTMLElement | null;
    const cardRect = cardEl?.getBoundingClientRect();
    const triggerRect = triggerEl?.getBoundingClientRect();
    const movingDownToTrigger = Boolean(
      cardRect &&
        triggerRect &&
        e.clientY >= cardRect.bottom - 4 &&
        e.clientX >= triggerRect.left - 24 &&
        e.clientX <= triggerRect.right + 24
    );
    scheduleClose(movingDownToTrigger ? HOVER_BRIDGE_DELAY_MS : 0);
  };

  return {
    scheduleOpen,
    scheduleClose,
    onTriggerLeave,
    onCardLeave,
    clearTransit,
    clearAll,
  };
}
