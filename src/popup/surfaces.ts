// Scoped dismissible-surface stack for popup overlays (Settings view, inline
// confirmations, format popover, consent/reload cards, and Batch Options).
// Centralizes Escape priority dispatch and scope-level teardown on mode,
// source, Settings, and run transitions.

export type SurfaceScope = 'settings' | 'single' | 'batch';

// Higher priority is dismissed first on Escape (mirrors DESIGN.md §5).
export const SURFACE_PRIORITY = {
  settingsResetConfirm: 90,
  settingsView: 80,
  singleFormatMenu: 70,
  singleMediaConsent: 60,
  singleMediaReload: 50,
  batchResetConfirm: 40,
  batchEngineConsent: 30,
  batchMediaConsent: 20,
  batchOptions: 10,
} as const;

export interface DismissibleSurface {
  scope: SurfaceScope;
  priority: number;
  isOpen(): boolean;
  dismiss(restoreFocus: boolean): void;
}

export interface SurfaceStack {
  register(surface: DismissibleSurface): () => void;
  dismissTop(restoreFocus?: boolean): boolean;
  dismissScope(scope: SurfaceScope, restoreFocus?: boolean): number;
  attachEscape(doc: Document): void;
}

interface Entry {
  surface: DismissibleSurface;
  order: number;
}

export function createSurfaceStack(signal: AbortSignal): SurfaceStack {
  const entries: Entry[] = [];
  const attachedDocs = new WeakSet<Document>();
  let nextOrder = 0;

  signal.addEventListener(
    'abort',
    () => {
      entries.length = 0;
    },
    { once: true }
  );

  function sortedSnapshot(): Entry[] {
    return [...entries].sort((a, b) =>
      a.surface.priority !== b.surface.priority
        ? b.surface.priority - a.surface.priority
        : b.order - a.order
    );
  }

  function register(surface: DismissibleSurface): () => void {
    if (signal.aborted) return () => {};
    const entry: Entry = { surface, order: nextOrder++ };
    entries.push(entry);
    return () => {
      const idx = entries.indexOf(entry);
      if (idx !== -1) entries.splice(idx, 1);
    };
  }

  function dismissTop(restoreFocus = true): boolean {
    if (signal.aborted) return false;
    for (const { surface } of sortedSnapshot()) {
      if (surface.isOpen()) {
        surface.dismiss(restoreFocus);
        return true;
      }
    }
    return false;
  }

  function dismissScope(scope: SurfaceScope, restoreFocus = false): number {
    if (signal.aborted) return 0;
    let dismissed = 0;
    for (const { surface } of sortedSnapshot()) {
      if (signal.aborted) break;
      if (surface.scope !== scope || !surface.isOpen()) continue;
      surface.dismiss(restoreFocus);
      dismissed++;
    }
    return dismissed;
  }

  function attachEscape(doc: Document): void {
    if (signal.aborted || attachedDocs.has(doc)) return;
    attachedDocs.add(doc);
    doc.addEventListener(
      'keydown',
      (e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        if (dismissTop(true)) {
          e.preventDefault();
        }
      },
      { signal }
    );
  }

  return { register, dismissTop, dismissScope, attachEscape };
}
