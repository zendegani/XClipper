// Shared X-access optional permission cache for popup modules (settings-form
// and batch-engine-ui). Observes chrome.permissions.contains, onAdded,
// onRemoved, and explicit grant updates so Single and Batch never drift.

import { X_ACCESS_PERMISSION } from '../shared/x-access';

type PermissionListener = (granted: boolean) => void;

let cachedAccess = false;
let listenersAttached = false;
const subscribers = new Set<PermissionListener>();

export function hasXAccess(): boolean {
  return cachedAccess;
}

export function setXAccess(granted: boolean): void {
  if (cachedAccess === granted) return;
  cachedAccess = granted;
  for (const fn of subscribers) fn(granted);
}

function attachBrowserListeners(): void {
  if (listenersAttached) return;
  listenersAttached = true;
  const syncFromBrowser = (): void => refreshXAccess();
  chrome.permissions?.onAdded?.addListener(syncFromBrowser);
  chrome.permissions?.onRemoved?.addListener(syncFromBrowser);
}

export function refreshXAccess(cb?: (granted: boolean) => void): void {
  attachBrowserListeners();
  chrome.permissions?.contains(X_ACCESS_PERMISSION, (has) => {
    const granted = Boolean(has);
    setXAccess(granted);
    cb?.(granted);
  });
}

export function onXAccessChange(listener: PermissionListener): void {
  attachBrowserListeners();
  subscribers.add(listener);
}
