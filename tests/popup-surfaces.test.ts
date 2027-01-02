// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  SURFACE_PRIORITY,
  createSurfaceStack,
  type SurfaceScope,
} from '../src/popup/surfaces';

function makeSurface(scope: SurfaceScope, priority: number, initiallyOpen = false) {
  let open = initiallyOpen;
  const dismissCalls: boolean[] = [];
  return {
    scope,
    priority,
    isOpen: () => open,
    dismiss: (restoreFocus: boolean) => {
      dismissCalls.push(restoreFocus);
      open = false;
    },
    open: () => {
      open = true;
    },
    get openState() {
      return open;
    },
    dismissCalls,
  };
}

describe('popup dismissible surface stack', () => {
  it('dismissTop dismisses only the highest-priority open surface, ties LIFO, and supports unregister', () => {
    const ac = new AbortController();
    const stack = createSurfaceStack(ac.signal);

    const low = makeSurface('batch', 10, true);
    const high = makeSurface('single', 50, true);
    const tieEarlier = makeSurface('batch', 30, true);
    const tieLater = makeSurface('batch', 30, true);

    stack.register(low);
    const unregisterHigh = stack.register(high);
    stack.register(tieEarlier);
    stack.register(tieLater);

    expect(stack.dismissTop()).toBe(true);
    expect(high.openState).toBe(false);
    expect(high.dismissCalls).toEqual([true]);
    expect(low.openState).toBe(true);

    // Re-open high then unregister it -> next dismissTop skips it and picks tieLater (LIFO)
    high.open();
    unregisterHigh();
    expect(stack.dismissTop(false)).toBe(true);
    expect(high.openState).toBe(true);
    expect(tieLater.openState).toBe(false);
    expect(tieLater.dismissCalls).toEqual([false]);
    expect(tieEarlier.openState).toBe(true);

    expect(stack.dismissTop()).toBe(true);
    expect(tieEarlier.openState).toBe(false);

    expect(stack.dismissTop()).toBe(true);
    expect(low.openState).toBe(false);

    // Nothing open -> returns false
    expect(stack.dismissTop()).toBe(false);

    ac.abort();
  });

  it('dismissScope dismisses only open surfaces in that scope in priority order and skips already-closed cascades', () => {
    const ac = new AbortController();
    const stack = createSurfaceStack(ac.signal);
    const dismissedOrder: string[] = [];

    const batchLow = makeSurface('batch', 10, true);
    const batchHigh = {
      scope: 'batch' as const,
      priority: 30,
      isOpen: () => batchHighOpen,
      dismiss: (restoreFocus: boolean) => {
        dismissedOrder.push(`batchHigh:${restoreFocus}`);
        batchHighOpen = false;
      },
    };
    let batchHighOpen = true;

    const batchClosed = makeSurface('batch', 20, false);
    const singleSurface = makeSurface('single', 40, true);

    stack.register({
      ...batchLow,
      dismiss: (restoreFocus) => {
        dismissedOrder.push(`batchLow:${restoreFocus}`);
        batchLow.dismiss(restoreFocus);
      },
    });
    stack.register(batchClosed);
    stack.register(batchHigh);
    stack.register(singleSurface);

    expect(stack.dismissScope('batch')).toBe(2);
    expect(dismissedOrder).toEqual(['batchHigh:false', 'batchLow:false']);
    expect(batchClosed.dismissCalls).toEqual([]);
    expect(singleSurface.openState).toBe(true);

    // If dismissing a higher-priority surface closes a lower one, the lower one is not dismissed twice
    const cascadeLow = makeSurface('settings', 10, true);
    const cascadeHighDismiss = vi.fn(() => {
      cascadeLow.dismiss(false);
    });
    let cascadeHighOpen = true;
    stack.register(cascadeLow);
    stack.register({
      scope: 'settings',
      priority: 20,
      isOpen: () => cascadeHighOpen,
      dismiss: () => {
        cascadeHighOpen = false;
        cascadeHighDismiss();
      },
    });

    expect(stack.dismissScope('settings', true)).toBe(1);
    expect(cascadeHighDismiss).toHaveBeenCalledTimes(1);
    expect(cascadeLow.dismissCalls).toEqual([false]);

    ac.abort();
  });

  it('attachEscape dispatches Escape through dismissTop(true), respects defaultPrevented, and tears down on abort', () => {
    const ac = new AbortController();
    const stack = createSurfaceStack(ac.signal);
    const outer = makeSurface('batch', 10, true);
    const inner = makeSurface('single', 50, true);
    stack.register(outer);
    stack.register(inner);
    stack.attachEscape(document);

    // Non-Escape key does nothing
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    document.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(false);
    expect(inner.openState).toBe(true);

    // Pre-prevented Escape (e.g., autocomplete handled it) does nothing
    const preventedEsc = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    preventedEsc.preventDefault();
    document.dispatchEvent(preventedEsc);
    expect(inner.openState).toBe(true);

    // First Escape dismisses inner only with restoreFocus = true and calls preventDefault()
    const esc1 = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(esc1);
    expect(esc1.defaultPrevented).toBe(true);
    expect(inner.openState).toBe(false);
    expect(inner.dismissCalls).toEqual([true]);
    expect(outer.openState).toBe(true);

    // Second Escape dismisses outer
    const esc2 = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(esc2);
    expect(esc2.defaultPrevented).toBe(true);
    expect(outer.openState).toBe(false);

    // Third Escape with nothing open does NOT preventDefault (browser may close popup)
    const esc3 = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(esc3);
    expect(esc3.defaultPrevented).toBe(false);

    // Re-open outer and abort -> Escape listener removed and stack cleared
    outer.open();
    ac.abort();
    const escAfterAbort = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(escAfterAbort);
    expect(escAfterAbort.defaultPrevented).toBe(false);
    expect(outer.openState).toBe(true);
    expect(stack.dismissTop()).toBe(false);
    expect(stack.dismissScope('batch')).toBe(0);
  });

  it('ignores duplicate attachEscape on the same document and post-abort registrations', () => {
    const ac = new AbortController();
    const stack = createSurfaceStack(ac.signal);
    const first = makeSurface('batch', 20, true);
    const second = makeSurface('batch', 10, true);
    stack.register(first);
    stack.register(second);

    stack.attachEscape(document);
    stack.attachEscape(document);

    // One Escape must dismiss only the top surface, not both
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(first.openState).toBe(false);
    expect(second.openState).toBe(true);

    ac.abort();

    const late = makeSurface('single', 50, true);
    stack.register(late);
    expect(stack.dismissTop()).toBe(false);
    expect(late.openState).toBe(true);
  });

  it('preserves strict DESIGN.md Escape precedence across all 9 popup surfaces', () => {
    const ordered = [
      SURFACE_PRIORITY.settingsResetConfirm,
      SURFACE_PRIORITY.settingsView,
      SURFACE_PRIORITY.singleFormatMenu,
      SURFACE_PRIORITY.singleMediaConsent,
      SURFACE_PRIORITY.singleMediaReload,
      SURFACE_PRIORITY.batchResetConfirm,
      SURFACE_PRIORITY.batchEngineConsent,
      SURFACE_PRIORITY.batchMediaConsent,
      SURFACE_PRIORITY.batchOptions,
    ];
    for (let i = 1; i < ordered.length; i++) {
      expect(ordered[i - 1]).toBeGreaterThan(ordered[i]);
    }
  });
});
