import { vi } from 'vitest';
import { mountContent, type MountedContent } from '../../src/content/mount';
import { SINGLE_EXPORT_PORT } from '../../src/types/messages';

const chromeGlobal = (globalThis as unknown as { chrome: Record<string, unknown> }).chrome;
const originalChrome = {
  runtime: chromeGlobal.runtime,
  storage: chromeGlobal.storage,
};

export type RuntimeMessageListener = (
  message: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response?: unknown) => void
) => boolean | undefined;

export type RuntimeConnectListener = (port: chrome.runtime.Port) => void;

export type StorageChangeListener = (
  changes: Record<string, { newValue?: unknown; oldValue?: unknown }>,
  areaName: string
) => void;

export interface MockContentPort {
  received: unknown[];
  send: (msg: unknown) => void;
  close: () => void;
  next: <T = unknown>(action: string) => Promise<T>;
}

export interface ContentMessageResult {
  asyncResponse: boolean;
  responded: boolean;
  response: unknown;
  promise: Promise<unknown>;
}

export interface ContentHarnessOptions {
  pathname?: string;
  search?: string;
  hash?: string;
  html?: string;
  storageLocal?: Record<string, unknown>;
  onSendMessage?: (
    msg: { action: string; [key: string]: unknown },
    cb?: (response: unknown) => void
  ) => unknown;
}

export interface ContentHarness {
  storageLocal: Record<string, unknown>;
  runtimeSendMessage: ReturnType<typeof vi.fn>;
  messageListeners: Set<RuntimeMessageListener>;
  connectListeners: Set<RuntimeConnectListener>;
  storageListeners: Set<StorageChangeListener>;
  setLocation: (pathname: string, hash?: string, search?: string) => void;
  emitStorageChange: (
    changes: Record<string, { newValue?: unknown; oldValue?: unknown }>,
    areaName?: string
  ) => void;
  dispatchMessage: (msg: unknown) => ContentMessageResult;
  openPort: (name?: string) => MockContentPort;
  dispose: () => void;
}

function readKeys(store: Record<string, unknown>, keys: unknown): Record<string, unknown> {
  if (keys == null) return { ...store };
  if (typeof keys === 'string') return keys in store ? { [keys]: store[keys] } : {};
  if (Array.isArray(keys)) {
    const out: Record<string, unknown> = {};
    for (const k of keys) if (typeof k === 'string' && k in store) out[k] = store[k];
    return out;
  }
  if (typeof keys === 'object') {
    const out: Record<string, unknown> = { ...(keys as Record<string, unknown>) };
    for (const k of Object.keys(out)) if (k in store) out[k] = store[k];
    return out;
  }
  return { ...store };
}

function applyLocation(pathname: string, hash = '', search = ''): void {
  Object.defineProperty(window, 'location', {
    value: {
      ...window.location,
      pathname,
      search,
      hash,
      href: `https://x.com${pathname}${search}${hash}`,
    },
    writable: true,
    configurable: true,
  });
}

const activeHarnesses = new Set<ContentHarness>();

function restoreChromeGlobals(): void {
  chromeGlobal.runtime = originalChrome.runtime;
  chromeGlobal.storage = originalChrome.storage;
}

export function disposeContentHarnesses(): void {
  for (const harness of Array.from(activeHarnesses)) {
    harness.dispose();
  }
}

export function mountContentHarness(opts: ContentHarnessOptions = {}): ContentHarness {
  const storageLocal: Record<string, unknown> = { ...(opts.storageLocal ?? {}) };
  const messageListeners = new Set<RuntimeMessageListener>();
  const connectListeners = new Set<RuntimeConnectListener>();
  const storageListeners = new Set<StorageChangeListener>();

  const runtimeSendMessage = vi.fn(
    (msg: { action: string; [key: string]: unknown }, cb?: (response: unknown) => void) => {
      if (opts.onSendMessage) return opts.onSendMessage(msg, cb);
      if (cb) {
        cb(undefined);
        return undefined;
      }
      return Promise.resolve(undefined);
    }
  );

  chromeGlobal.runtime = {
    ...(originalChrome.runtime as Record<string, unknown>),
    lastError: undefined,
    id: 'test-extension',
    sendMessage: runtimeSendMessage,
    onMessage: {
      addListener: (fn: RuntimeMessageListener) => messageListeners.add(fn),
      removeListener: (fn: RuntimeMessageListener) => messageListeners.delete(fn),
    },
    onConnect: {
      addListener: (fn: RuntimeConnectListener) => connectListeners.add(fn),
      removeListener: (fn: RuntimeConnectListener) => connectListeners.delete(fn),
    },
  };

  chromeGlobal.storage = {
    local: {
      get: (keys: unknown, cb?: (r: Record<string, unknown>) => void) => {
        const res = readKeys(storageLocal, keys);
        if (cb) {
          cb(res);
          return undefined;
        }
        return Promise.resolve(res);
      },
      set: (items: Record<string, unknown>, cb?: () => void) => {
        Object.assign(storageLocal, items);
        cb?.();
        return Promise.resolve();
      },
      remove: (keys: string | string[], cb?: () => void) => {
        for (const k of Array.isArray(keys) ? keys : [keys]) delete storageLocal[k];
        cb?.();
        return Promise.resolve();
      },
    },
    onChanged: {
      addListener: (fn: StorageChangeListener) => storageListeners.add(fn),
      removeListener: (fn: StorageChangeListener) => storageListeners.delete(fn),
    },
  };

  if (opts.html !== undefined) {
    document.body.innerHTML = opts.html;
  }
  applyLocation(opts.pathname ?? '/alice/status/222', opts.hash ?? '', opts.search ?? '');

  let mounted: MountedContent | undefined;
  let disposed = false;

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    mounted?.dispose();
    activeHarnesses.delete(harness);
    if (activeHarnesses.size === 0) {
      restoreChromeGlobals();
    }
  };

  const dispatchMessage = (msg: unknown): ContentMessageResult => {
    let asyncResponse = false;
    let responded = false;
    let response: unknown;
    let resolvePromise!: (value: unknown) => void;
    const promise = new Promise<unknown>((resolve) => {
      resolvePromise = resolve;
    });

    const sendResponse = (value?: unknown): void => {
      if (responded) return;
      responded = true;
      response = value;
      resolvePromise(value);
    };

    for (const listener of Array.from(messageListeners)) {
      if (listener(msg, {} as chrome.runtime.MessageSender, sendResponse) === true) {
        asyncResponse = true;
      }
    }

    return { asyncResponse, responded, response, promise };
  };

  const openPort = (name = SINGLE_EXPORT_PORT): MockContentPort => {
    const onMessage: Array<(msg: unknown) => void> = [];
    const onDisconnect: Array<() => void> = [];
    const received: unknown[] = [];
    const waiters: Array<{ match: (m: unknown) => boolean; resolve: (m: unknown) => void }> = [];

    const contentSide = {
      name,
      postMessage: (msg: unknown) => {
        received.push(msg);
        for (const w of waiters.filter((w) => w.match(msg))) {
          waiters.splice(waiters.indexOf(w), 1);
          w.resolve(msg);
        }
      },
      onMessage: { addListener: (fn: (msg: unknown) => void) => onMessage.push(fn) },
      onDisconnect: { addListener: (fn: () => void) => onDisconnect.push(fn) },
    } as unknown as chrome.runtime.Port;

    for (const listener of Array.from(connectListeners)) {
      listener(contentSide);
    }

    return {
      received,
      send: (msg: unknown) => onMessage.forEach((fn) => fn(msg)),
      close: () => onDisconnect.forEach((fn) => fn()),
      next: <T = unknown>(action: string) =>
        new Promise<T>((resolve) => {
          const match = (m: unknown) => (m as { action: string }).action === action;
          const seen = received.find(match);
          if (seen) resolve(seen as T);
          else waiters.push({ match, resolve: resolve as (m: unknown) => void });
        }),
    };
  };

  const harness: ContentHarness = {
    storageLocal,
    runtimeSendMessage,
    messageListeners,
    connectListeners,
    storageListeners,
    setLocation: applyLocation,
    emitStorageChange: (changes, areaName = 'local') => {
      for (const fn of Array.from(storageListeners)) fn(changes, areaName);
    },
    dispatchMessage,
    openPort,
    dispose,
  };

  activeHarnesses.add(harness);
  try {
    mounted = mountContent();
  } catch (err) {
    dispose();
    throw err;
  }
  return harness;
}
