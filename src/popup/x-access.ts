// Shared X-access optional permission module for popup controllers.
// Sole chrome.permissions.contains/request caller in src/popup/, observing
// onAdded/onRemoved and preserving Firefox's synchronous user-gesture contract.

import { X_ACCESS_PERMISSION } from '../shared/x-access';

type PermissionListener = (granted: boolean) => void;

export interface RequestXAccessOptions {
  onOptimistic?: () => void;
  onResult?: (granted: boolean) => void;
}

export interface XAccess {
  hasXAccess(): boolean;
  refreshXAccess(cb?: (granted: boolean) => void): void;
  onXAccessChange(listener: PermissionListener): void;
  requestXAccess(options?: RequestXAccessOptions): void;
}

export function createXAccess(signal: AbortSignal): XAccess {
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

  function updateCachedAccess(granted: boolean): void {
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
      updateCachedAccess(granted);
      cb?.(granted);
    });
  }

  function onXAccessChange(listener: PermissionListener): void {
    if (signal.aborted) return;
    attachBrowserListeners();
    subscribers.add(listener);
  }

  function requestXAccess(options: RequestXAccessOptions = {}): void {
    if (signal.aborted || !chrome.permissions?.request) return;
    attachBrowserListeners();
    options.onOptimistic?.();
    chrome.permissions.request(X_ACCESS_PERMISSION, (rawGranted) => {
      void chrome.runtime.lastError;
      if (signal.aborted) return;
      const granted = Boolean(rawGranted);
      const changed = cachedAccess !== granted;
      cachedAccess = granted;
      options.onResult?.(granted);
      if (changed && !signal.aborted) {
        for (const fn of subscribers) fn(granted);
      }
    });
  }

  return { hasXAccess, refreshXAccess, onXAccessChange, requestXAccess };
}
