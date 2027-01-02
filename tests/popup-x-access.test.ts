import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createXAccess } from '../src/popup/x-access';
import { X_ACCESS_PERMISSION } from '../src/shared/x-access';

type ChromeGlobal = {
  chrome: {
    permissions?: {
      contains: ReturnType<typeof vi.fn>;
      request: ReturnType<typeof vi.fn>;
      onAdded: { addListener: ReturnType<typeof vi.fn>; removeListener: ReturnType<typeof vi.fn> };
      onRemoved: { addListener: ReturnType<typeof vi.fn>; removeListener: ReturnType<typeof vi.fn> };
    };
    runtime: { lastError?: { message: string } };
  };
};

const chromeGlobal = (globalThis as unknown as ChromeGlobal).chrome;
const originalPermissions = chromeGlobal.permissions;

describe('popup x-access permission module', () => {
  let grantedInBrowser: boolean;
  let containsCallbacks: Array<(has: boolean) => void>;
  let requestCallbacks: Array<(granted: boolean) => void>;
  let addedListeners: Set<() => void>;
  let removedListeners: Set<() => void>;
  let asyncMode: boolean;

  beforeEach(() => {
    grantedInBrowser = false;
    containsCallbacks = [];
    requestCallbacks = [];
    addedListeners = new Set();
    removedListeners = new Set();
    asyncMode = false;

    chromeGlobal.runtime.lastError = undefined;
    chromeGlobal.permissions = {
      contains: vi.fn((_perm: unknown, cb: (has: boolean) => void) => {
        if (asyncMode) containsCallbacks.push(cb);
        else cb(grantedInBrowser);
      }),
      request: vi.fn((_perm: unknown, cb: (granted: boolean) => void) => {
        if (asyncMode) requestCallbacks.push(cb);
        else cb(grantedInBrowser);
      }),
      onAdded: {
        addListener: vi.fn((fn: () => void) => {
          addedListeners.add(fn);
        }),
        removeListener: vi.fn((fn: () => void) => {
          addedListeners.delete(fn);
        }),
      },
      onRemoved: {
        addListener: vi.fn((fn: () => void) => {
          removedListeners.add(fn);
        }),
        removeListener: vi.fn((fn: () => void) => {
          removedListeners.delete(fn);
        }),
      },
    };
  });

  afterEach(() => {
    if (originalPermissions === undefined) delete chromeGlobal.permissions;
    else chromeGlobal.permissions = originalPermissions;
    chromeGlobal.runtime.lastError = undefined;
  });

  it('starts false, refreshes via chrome.permissions.contains, and notifies subscribers only on change', () => {
    const ac = new AbortController();
    const xAccess = createXAccess(ac.signal);
    const changes: boolean[] = [];
    xAccess.onXAccessChange((g) => changes.push(g));

    expect(xAccess.hasXAccess()).toBe(false);

    const refreshCb = vi.fn();
    xAccess.refreshXAccess(refreshCb);
    expect(chromeGlobal.permissions!.contains).toHaveBeenCalledWith(
      X_ACCESS_PERMISSION,
      expect.any(Function)
    );
    expect(refreshCb).toHaveBeenCalledWith(false);
    expect(changes).toEqual([]);

    grantedInBrowser = true;
    xAccess.refreshXAccess(refreshCb);
    expect(xAccess.hasXAccess()).toBe(true);
    expect(refreshCb).toHaveBeenLastCalledWith(true);
    expect(changes).toEqual([true]);

    // Repeating with same state does not duplicate change notifications
    xAccess.refreshXAccess();
    expect(changes).toEqual([true]);

    ac.abort();
  });

  it('runs onOptimistic synchronously before chrome.permissions.request, updates cache before onResult, and notifies subscribers on grant', () => {
    asyncMode = true;
    const ac = new AbortController();
    const xAccess = createXAccess(ac.signal);
    const events: string[] = [];

    xAccess.onXAccessChange((granted) => {
      events.push(`change:${granted}`);
    });

    chromeGlobal.permissions!.request.mockImplementation(
      (_perm: unknown, cb: (granted: boolean) => void) => {
        events.push('permissions.request');
        requestCallbacks.push(cb);
      }
    );

    xAccess.requestXAccess({
      onOptimistic: () => {
        events.push('optimistic');
      },
      onResult: (granted) => {
        events.push(`result:${granted}:has=${xAccess.hasXAccess()}`);
      },
    });

    expect(events).toEqual(['optimistic', 'permissions.request']);
    expect(chromeGlobal.permissions!.request).toHaveBeenCalledWith(
      X_ACCESS_PERMISSION,
      expect.any(Function)
    );
    expect(xAccess.hasXAccess()).toBe(false);

    requestCallbacks[0](true);

    expect(xAccess.hasXAccess()).toBe(true);
    expect(events).toEqual([
      'optimistic',
      'permissions.request',
      'result:true:has=true',
      'change:true',
    ]);

    ac.abort();
  });

  it('passes false to onResult on decline and syncs revocation via onAdded/onRemoved', () => {
    const ac = new AbortController();
    const xAccess = createXAccess(ac.signal);
    const changes: boolean[] = [];
    xAccess.onXAccessChange((g) => changes.push(g));

    // Decline with lastError present
    chromeGlobal.runtime.lastError = { message: 'User denied' };
    const onResult = vi.fn();
    xAccess.requestXAccess({ onResult });
    expect(onResult).toHaveBeenCalledWith(false);
    expect(xAccess.hasXAccess()).toBe(false);
    expect(changes).toEqual([]);

    // Browser grants via onAdded
    grantedInBrowser = true;
    for (const fn of addedListeners) fn();
    expect(xAccess.hasXAccess()).toBe(true);
    expect(changes).toEqual([true]);

    // Browser revokes via onRemoved
    grantedInBrowser = false;
    for (const fn of removedListeners) fn();
    expect(xAccess.hasXAccess()).toBe(false);
    expect(changes).toEqual([true, false]);

    ac.abort();
  });

  it('cleans up browser listeners on abort and ignores late or post-abort calls', () => {
    asyncMode = true;
    const ac = new AbortController();
    const xAccess = createXAccess(ac.signal);
    const onChange = vi.fn();
    const onRefresh = vi.fn();
    const onResult = vi.fn();

    xAccess.onXAccessChange(onChange);
    xAccess.refreshXAccess(onRefresh);
    xAccess.requestXAccess({ onResult });

    expect(addedListeners.size).toBe(1);
    expect(removedListeners.size).toBe(1);

    ac.abort();

    expect(addedListeners.size).toBe(0);
    expect(removedListeners.size).toBe(0);

    // Late in-flight callbacks after abort are ignored
    containsCallbacks[0](true);
    requestCallbacks[0](true);
    expect(xAccess.hasXAccess()).toBe(false);
    expect(onRefresh).not.toHaveBeenCalled();
    expect(onResult).not.toHaveBeenCalled();
    expect(onChange).not.toHaveBeenCalled();

    // Post-abort request does not invoke onOptimistic or chrome.permissions.request
    const onOptimistic = vi.fn();
    const prevReqCalls = chromeGlobal.permissions!.request.mock.calls.length;
    xAccess.requestXAccess({ onOptimistic, onResult });
    expect(onOptimistic).not.toHaveBeenCalled();
    expect(chromeGlobal.permissions!.request).toHaveBeenCalledTimes(prevReqCalls);
  });

  it('does not invoke onOptimistic when chrome.permissions.request is unavailable', () => {
    delete chromeGlobal.permissions;
    const ac = new AbortController();
    const xAccess = createXAccess(ac.signal);
    const onOptimistic = vi.fn();
    const onResult = vi.fn();

    xAccess.requestXAccess({ onOptimistic, onResult });
    expect(onOptimistic).not.toHaveBeenCalled();
    expect(onResult).not.toHaveBeenCalled();

    ac.abort();
  });
});
