// Shared X-access optional permission cache for popup modules (settings-form
// and batch-engine-ui). Observes chrome.permissions.contains, onAdded,
// onRemoved, and explicit grant updates so Single and Batch never drift.

import { X_ACCESS_PERMISSION } from '../shared/x-access';

type PermissionListener = (granted: boolean) => void;

export interface XAccessCache {
  hasXAccess(): boolean;
  setXAccess(granted: boolean): void;
  refreshXAccess(cb?: (granted: boolean) => void): void;
  onXAccessChange(listener: PermissionListener): void;
}

export function createXAccessCache(signal: AbortSignal): XAccessCache {
  let cachedAccess = false;
  let listenersAttached = false;
  const subscribers = new Set<PermissionListener>();

  const syncFromBrowser = (): void => {
    if (!signal.aborted) refreshXAccess();
  };

  signal.addEventListener(
    'abort',
    () => {
      if (listenersAttached) {
        chrome.permissions?.onAdded?.removeListener?.(syncFromBrowser);
        chrome.permissions?.onRemoved?.removeListener?.(syncFromBrowser);
        listenersAttached = false;
      }
      subscribers.clear();
    },
    { once: true }
  );

  function hasXAccess(): boolean {
    return cachedAccess;
  }

  function setXAccess(granted: boolean): void {
    if (signal.aborted || cachedAccess === granted) return;
    cachedAccess = granted;
    for (const fn of subscribers) fn(granted);
  }

  function attachBrowserListeners(): void {
    if (listenersAttached || signal.aborted) return;
    listenersAttached = true;
    chrome.permissions?.onAdded?.addListener(syncFromBrowser);
    chrome.permissions?.onRemoved?.addListener(syncFromBrowser);
  }

  function refreshXAccess(cb?: (granted: boolean) => void): void {
    if (signal.aborted) return;
    attachBrowserListeners();
    chrome.permissions?.contains(X_ACCESS_PERMISSION, (has) => {
      if (signal.aborted) return;
      const granted = Boolean(has);
      setXAccess(granted);
      cb?.(granted);
    });
  }

  function onXAccessChange(listener: PermissionListener): void {
    if (signal.aborted) return;
    attachBrowserListeners();
    subscribers.add(listener);
  }

  return { hasXAccess, setXAccess, refreshXAccess, onXAccessChange };
}
