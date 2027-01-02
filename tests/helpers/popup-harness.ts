import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { vi } from 'vitest';
import { mountPopup } from '../../src/popup/mount';
import {
  SINGLE_EXPORT_PORT,
  type GraphqlBatchProgress,
  type GraphqlBatchReadyResponse,
  type HarvestResponse,
  type ScrollBatchStatusResponse,
  type SingleReadinessInfo,
} from '../../src/types/messages';

const POPUP_HTML_PATH = resolve(__dirname, '../../src/popup/popup.html');
export const POPUP_CSS_PATH = resolve(__dirname, '../../src/popup/popup.css');

const POPUP_BODY_HTML = (() => {
  const html = readFileSync(POPUP_HTML_PATH, 'utf8');
  const bodyMatch = html.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  return bodyMatch ? bodyMatch[1] : html;
})();

const chromeGlobal = (globalThis as unknown as { chrome: Record<string, unknown> }).chrome;
const originalChrome = {
  runtime: chromeGlobal.runtime,
  storage: chromeGlobal.storage,
  tabs: chromeGlobal.tabs,
  i18n: chromeGlobal.i18n,
  permissions: chromeGlobal.permissions,
};

export type StorageChangeListener = (
  changes: Record<string, { newValue?: unknown }>,
  areaName: string
) => void;

export interface MockPort {
  postMessage: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  emitMessage: (msg: unknown) => void;
  emitDisconnect: () => void;
}

export interface PopupHarnessOptions {
  activeTabId?: number;
  activeTabUrl?: string;
  storageLocal?: Record<string, unknown>;
  scrollJob?: ScrollBatchStatusResponse['job'];
  graphqlProgress?: GraphqlBatchProgress;
  graphqlReady?: Record<string, GraphqlBatchReadyResponse>;
  harvest?: HarvestResponse;
  readiness?: SingleReadinessInfo | 'throw' | 'undefined';
  pdfResponse?: { success: boolean; error?: string };
  browser?: 'chrome' | 'firefox';
  manifestVersion?: string;
  permissionsGranted?: boolean;
  permissionUserAllows?: boolean;
  permissionsAsync?: boolean;
  enforceUserGesture?: boolean;
  popupClosesOnPrompt?: boolean;
}

export interface PopupHarness {
  root: HTMLDivElement;
  storageLocal: Record<string, unknown>;
  tabsCreated: Array<{ url?: string }>;
  ports: MockPort[];
  runtimeSendMessage: ReturnType<typeof vi.fn>;
  tabsSendMessage: ReturnType<typeof vi.fn>;
  tabsReload: ReturnType<typeof vi.fn>;
  permissionsRequest: ReturnType<typeof vi.fn>;
  storageListeners: Set<StorageChangeListener>;
  permissionsAddedListeners: Set<() => void>;
  permissionsRemovedListeners: Set<() => void>;
  tabUpdatedListeners: Set<(tabId: number, info: { status?: string }) => void>;
  emitStorageChange: (
    changes: Record<string, { newValue?: unknown }>,
    areaName?: string
  ) => void;
  emitTabComplete: (tabId?: number) => void;
  setPermissionsGranted: (granted: boolean) => void;
  clickWithGesture: (el: HTMLElement) => void;
  selectWithGesture: (el: HTMLSelectElement, value: string) => void;
  flush: () => Promise<void>;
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

const activeHarnesses = new Set<PopupHarness>();

function restoreChromeGlobals(): void {
  chromeGlobal.runtime = originalChrome.runtime;
  chromeGlobal.storage = originalChrome.storage;
  chromeGlobal.tabs = originalChrome.tabs;
  chromeGlobal.i18n = originalChrome.i18n;
  if (originalChrome.permissions === undefined) delete chromeGlobal.permissions;
  else chromeGlobal.permissions = originalChrome.permissions;
}

export function disposePopupHarnesses(): void {
  for (const harness of Array.from(activeHarnesses)) {
    harness.dispose();
  }
}

export function createPopupRoot(): HTMLDivElement {
  const root = document.createElement('div');
  root.innerHTML = POPUP_BODY_HTML;
  document.body.appendChild(root);
  return root;
}

export async function mountPopupHarness(opts: PopupHarnessOptions = {}): Promise<PopupHarness> {
  const root = createPopupRoot();
  const storageLocal: Record<string, unknown> = { ...(opts.storageLocal ?? {}) };
  const tabsCreated: Array<{ url?: string }> = [];
  const ports: MockPort[] = [];
  const storageListeners = new Set<StorageChangeListener>();
  const permissionsAddedListeners = new Set<() => void>();
  const permissionsRemovedListeners = new Set<() => void>();
  const tabUpdatedListeners = new Set<(tabId: number, info: { status?: string }) => void>();
  const pendingAsyncTimers = new Set<ReturnType<typeof setTimeout>>();
  const scheduleAsync = (fn: () => void): void => {
    const id = setTimeout(() => {
      pendingAsyncTimers.delete(id);
      fn();
    }, 0);
    pendingAsyncTimers.add(id);
  };

  const tabId = opts.activeTabId ?? 10;
  const activeTabUrl = opts.activeTabUrl ?? 'https://x.com/alice/status/123';
  const isFirefox = opts.browser === 'firefox';
  const version = opts.manifestVersion ?? '2.9.0';
  let permissionsGranted = opts.permissionsGranted ?? true;
  const userAllows = opts.permissionUserAllows ?? true;
  const permissionsAsync = opts.permissionsAsync ?? false;
  const enforceUserGesture = opts.enforceUserGesture ?? false;
  const popupClosesOnPrompt = opts.popupClosesOnPrompt ?? false;
  let inUserGesture = false;

  chromeGlobal.i18n = {
    getMessage: () => '',
  };

  const runtimeSendMessage = vi.fn(async (msg: { action: string; source?: string }) => {
    if (msg.action === 'SCROLL_BATCH_STATUS') return { job: opts.scrollJob };
    if (msg.action === 'GRAPHQL_BATCH_STATUS') return { progress: opts.graphqlProgress };
    if (msg.action === 'GRAPHQL_BATCH_READY') {
      const src = msg.source ?? 'bookmarks';
      return opts.graphqlReady?.[src] ?? { feed: true, tweetDetail: true, reposts: true };
    }
    return undefined;
  });

  chromeGlobal.runtime = {
    ...(originalChrome.runtime as Record<string, unknown>),
    lastError: undefined,
    getURL: (path: string) =>
      isFirefox ? `moz-extension://test-uuid/${path}` : `chrome-extension://test-id/${path}`,
    getManifest: () =>
      isFirefox
        ? { version, browser_specific_settings: { gecko: { id: 'xclipper@zendegani.github.io' } } }
        : { version },
    sendMessage: runtimeSendMessage,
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

  const permissionsRequest = vi.fn((_p: unknown, cb: (granted: boolean) => void) => {
    const allowed = enforceUserGesture ? inUserGesture && userAllows : userAllows;
    const granted = permissionsGranted || allowed;
    if (granted) permissionsGranted = true;
    if (popupClosesOnPrompt) return;
    if (permissionsAsync) scheduleAsync(() => cb(granted));
    else cb(granted);
  });

  chromeGlobal.permissions = {
    contains: (_p: unknown, cb: (has: boolean) => void) => {
      if (permissionsAsync) scheduleAsync(() => cb(permissionsGranted));
      else cb(permissionsGranted);
    },
    request: permissionsRequest,
    onAdded: {
      addListener: (fn: () => void) => permissionsAddedListeners.add(fn),
      removeListener: (fn: () => void) => permissionsAddedListeners.delete(fn),
    },
    onRemoved: {
      addListener: (fn: () => void) => permissionsRemovedListeners.add(fn),
      removeListener: (fn: () => void) => permissionsRemovedListeners.delete(fn),
    },
  };

  const tabsReload = vi.fn(async () => {});
  const tabsSendMessage = vi.fn(
    (
      _tabId: number,
      msg: { action: string },
      cb?: (resp: unknown) => void
    ): Promise<unknown> | undefined => {
      if (msg.action === 'SINGLE_READINESS_PROBE') {
        if (opts.readiness === 'throw') {
          return Promise.reject(
            new Error('Could not establish connection. Receiving end does not exist.')
          );
        }
        if (opts.readiness === 'undefined') {
          return Promise.resolve(undefined);
        }
        return Promise.resolve(
          opts.readiness ?? {
            ready: true,
            kind: 'thread',
            handle: '@karpathy',
            summary: 'How I organize long-form notes',
            postCount: 14,
            mediaCount: 2,
          }
        );
      }
      if (msg.action === 'EXPORT_PDF') {
        const resp = opts.pdfResponse ?? { success: true };
        if (cb) {
          cb(resp);
          return undefined;
        }
        return Promise.resolve(resp);
      }
      if (msg.action === 'XCLIPPER_HARVEST') {
        return Promise.resolve(opts.harvest ?? { source: null, urls: [] });
      }
      return Promise.resolve(undefined);
    }
  );

  chromeGlobal.tabs = {
    query: vi.fn((_q: unknown, cb?: (tabs: Array<{ id: number; url?: string }>) => void) => {
      const tabs = [{ id: tabId, url: activeTabUrl }];
      if (cb) {
        cb(tabs);
        return undefined;
      }
      return Promise.resolve(tabs);
    }),
    connect: vi.fn((_tabId: number, connectInfo?: { name?: string }) => {
      if (connectInfo?.name !== undefined && connectInfo.name !== SINGLE_EXPORT_PORT) {
        throw new Error(`Unexpected port name: ${connectInfo.name}`);
      }
      const msgListeners: Array<(m: unknown) => void> = [];
      const discListeners: Array<() => void> = [];
      const postMessage = vi.fn();
      const disconnect = vi.fn();
      const port: MockPort = {
        postMessage,
        disconnect,
        emitMessage: (m) => msgListeners.forEach((fn) => fn(m)),
        emitDisconnect: () => discListeners.forEach((fn) => fn()),
      };
      ports.push(port);
      return {
        postMessage,
        disconnect,
        onMessage: { addListener: (fn: (m: unknown) => void) => msgListeners.push(fn) },
        onDisconnect: { addListener: (fn: () => void) => discListeners.push(fn) },
      };
    }),
    sendMessage: tabsSendMessage,
    create: vi.fn((createOpts: { url?: string }) => {
      tabsCreated.push(createOpts);
      return Promise.resolve({ id: 99, url: createOpts.url });
    }),
    update: vi.fn(async () => {}),
    reload: tabsReload,
    onUpdated: {
      addListener: (fn: (tId: number, info: { status?: string }) => void) =>
        tabUpdatedListeners.add(fn),
      removeListener: (fn: (tId: number, info: { status?: string }) => void) =>
        tabUpdatedListeners.delete(fn),
    },
  };

  let mounted: ReturnType<typeof mountPopup> | undefined;
  let disposed = false;
  const cleanupTimers = (): void => {
    for (const id of pendingAsyncTimers) clearTimeout(id);
    pendingAsyncTimers.clear();
  };
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    cleanupTimers();
    mounted?.dispose();
    root.remove();
    activeHarnesses.delete(harness);
    if (activeHarnesses.size === 0) {
      restoreChromeGlobals();
    }
  };

  const flush = async (): Promise<void> => {
    for (let i = 0; i < 8; i++) {
      await Promise.resolve();
      if (vi.isFakeTimers()) {
        await vi.advanceTimersByTimeAsync(0);
      } else {
        await new Promise((r) => setTimeout(r, 0));
      }
    }
  };

  const harness: PopupHarness = {
    root,
    storageLocal,
    tabsCreated,
    ports,
    runtimeSendMessage,
    tabsSendMessage,
    tabsReload,
    permissionsRequest,
    storageListeners,
    permissionsAddedListeners,
    permissionsRemovedListeners,
    tabUpdatedListeners,
    emitStorageChange: (changes, areaName = 'session') => {
      for (const fn of Array.from(storageListeners)) fn(changes, areaName);
    },
    emitTabComplete: (targetTabId = tabId) => {
      for (const fn of Array.from(tabUpdatedListeners)) fn(targetTabId, { status: 'complete' });
    },
    setPermissionsGranted: (granted) => {
      const prev = permissionsGranted;
      permissionsGranted = granted;
      if (granted && !prev) {
        for (const fn of Array.from(permissionsAddedListeners)) fn();
      }
      if (!granted && prev) {
        for (const fn of Array.from(permissionsRemovedListeners)) fn();
      }
    },
    clickWithGesture: (el) => {
      inUserGesture = true;
      try {
        el.click();
      } finally {
        inUserGesture = false;
      }
    },
    selectWithGesture: (el, value) => {
      inUserGesture = true;
      try {
        el.value = value;
        el.dispatchEvent(new Event('change'));
      } finally {
        inUserGesture = false;
      }
    },
    flush,
    dispose,
  };

  activeHarnesses.add(harness);
  try {
    mounted = mountPopup(root);
    await flush();
  } catch (err) {
    dispose();
    throw err;
  }
  return harness;
}
