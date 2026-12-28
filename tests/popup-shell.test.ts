import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  GraphqlBatchProgress,
  HarvestResponse,
  ScrollBatchStatusResponse,
} from '../src/types/messages';

const POPUP_HTML = readFileSync(resolve(__dirname, '../src/popup/popup.html'), 'utf8');
const chromeGlobal = (globalThis as unknown as { chrome: Record<string, unknown> }).chrome;
const originalChrome = {
  runtime: chromeGlobal.runtime,
  storage: chromeGlobal.storage,
  tabs: chromeGlobal.tabs,
  i18n: chromeGlobal.i18n,
  permissions: chromeGlobal.permissions,
};

interface BootOptions {
  activeTabUrl?: string;
  storageLocal?: Record<string, unknown>;
  scrollJob?: ScrollBatchStatusResponse['job'];
  graphqlProgress?: GraphqlBatchProgress;
  harvest?: HarvestResponse;
  browser?: 'chrome' | 'firefox';
  manifestVersion?: string;
  permissionsGranted?: boolean;
}

interface PopupHarness {
  storageLocal: Record<string, unknown>;
  tabsCreated: Array<{ url?: string }>;
  flush: () => Promise<void>;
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

async function bootPopup(opts: BootOptions = {}): Promise<PopupHarness> {
  vi.resetModules();

  const bodyMatch = POPUP_HTML.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  document.body.innerHTML = bodyMatch ? bodyMatch[1] : POPUP_HTML;

  const storageLocal: Record<string, unknown> = { ...(opts.storageLocal ?? {}) };
  const tabsCreated: Array<{ url?: string }> = [];
  const isFirefox = opts.browser === 'firefox';
  const version = opts.manifestVersion ?? '2.9.0';
  const permissionsGranted = opts.permissionsGranted ?? true;

  chromeGlobal.i18n = {
    getMessage: () => '',
  };

  chromeGlobal.runtime = {
    ...(originalChrome.runtime as Record<string, unknown>),
    lastError: undefined,
    getURL: (path: string) =>
      isFirefox ? `moz-extension://test-uuid/${path}` : `chrome-extension://test-id/${path}`,
    getManifest: () =>
      isFirefox
        ? { version, browser_specific_settings: { gecko: { id: 'xclipper@zendegani.github.io' } } }
        : { version },
    sendMessage: vi.fn(async (msg: { action: string }) => {
      if (msg.action === 'SCROLL_BATCH_STATUS') return { job: opts.scrollJob };
      if (msg.action === 'GRAPHQL_BATCH_STATUS') return { progress: opts.graphqlProgress };
      if (msg.action === 'GRAPHQL_BATCH_READY') return { feed: true, tweetDetail: true, reposts: true };
      return undefined;
    }),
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
      addListener: vi.fn(),
    },
  };

  chromeGlobal.permissions = {
    contains: (_p: unknown, cb: (has: boolean) => void) => cb(permissionsGranted),
    request: (_p: unknown, cb: (granted: boolean) => void) => cb(permissionsGranted),
  };

  chromeGlobal.tabs = {
    query: vi.fn(async () => [{ id: 10, url: opts.activeTabUrl ?? 'https://x.com/alice/status/123' }]),
    connect: vi.fn(() => ({
      postMessage: vi.fn(),
      onMessage: { addListener: vi.fn() },
      onDisconnect: { addListener: vi.fn() },
    })),
    sendMessage: vi.fn(async (_tabId: number, msg: { action: string }) => {
      if (msg.action === 'XCLIPPER_HARVEST') {
        return opts.harvest ?? { source: null, urls: [] };
      }
      return undefined;
    }),
    create: vi.fn((createOpts: { url?: string }) => {
      tabsCreated.push(createOpts);
      return Promise.resolve({ id: 99, url: createOpts.url });
    }),
    update: vi.fn(async () => {}),
    reload: vi.fn(async () => {}),
  };

  await import('../src/popup/popup');

  const flush = async (): Promise<void> => {
    for (let i = 0; i < 6; i++) {
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(0);
    }
  };
  await flush();

  return { storageLocal, tabsCreated, flush };
}

function activeMode(): 'single' | 'batch' {
  const singleTab = document.getElementById('tab-mode-single')!;
  const batchTab = document.getElementById('tab-mode-batch')!;
  const panelSingle = document.getElementById('panel-single')!;
  const panelBatch = document.getElementById('batch-section')!;
  const singleSelected = singleTab.getAttribute('aria-selected') === 'true';
  const batchSelected = batchTab.getAttribute('aria-selected') === 'true';
  expect(singleSelected).toBe(!batchSelected);
  expect(panelSingle.classList.contains('hidden')).toBe(!singleSelected);
  expect(panelBatch.classList.contains('hidden')).toBe(singleSelected);
  return singleSelected ? 'single' : 'batch';
}

function activeBatchSource(): string | null {
  const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('#batch-tabs [role="tab"]'));
  const selected = tabs.find((b) => b.getAttribute('aria-selected') === 'true');
  return selected?.id.replace('tab-batch-', '') ?? null;
}

describe('popup mode routing', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    document.body.innerHTML = '';
    chromeGlobal.runtime = originalChrome.runtime;
    chromeGlobal.storage = originalChrome.storage;
    chromeGlobal.tabs = originalChrome.tabs;
    chromeGlobal.i18n = originalChrome.i18n;
    if (originalChrome.permissions === undefined) delete chromeGlobal.permissions;
    else chromeGlobal.permissions = originalChrome.permissions;
  });

  it('lands on Batch (on the active Scroll job source) even when lastExportMode is single', async () => {
    const { storageLocal } = await bootPopup({
      activeTabUrl: 'https://x.com/alice/status/42',
      storageLocal: { lastExportMode: 'single' },
      scrollJob: {
        id: 'job-1',
        status: 'running',
        origin: 'likes',
        total: 10,
        completed: 3,
        failed: 0,
        queuedIds: [],
      },
    });

    expect(activeMode()).toBe('batch');
    expect(activeBatchSource()).toBe('likes');
    expect(storageLocal.lastExportMode).toBe('single');
  });

  it('keeps an active Scroll timeline run focused even when Auto Full is the saved engine', async () => {
    await bootPopup({
      activeTabUrl: 'https://example.com/',
      storageLocal: { lastExportMode: 'single', batchMode: 'autoFull' },
      scrollJob: {
        id: 'job-2',
        status: 'paused',
        origin: 'timeline',
        total: 8,
        completed: 2,
        failed: 0,
        queuedIds: [],
      },
    });

    expect(activeMode()).toBe('batch');
    expect(activeBatchSource()).toBe('timeline');
  });

  it('lands on Batch (on the active GraphQL run source) even when lastExportMode is single', async () => {
    const { storageLocal } = await bootPopup({
      activeTabUrl: 'https://x.com/alice/status/42',
      storageLocal: { lastExportMode: 'single', batchMode: 'autoFull' },
      graphqlProgress: {
        status: 'running',
        source: 'profile',
        handle: 'karpathy',
        phase: 'Expanding…',
        done: 5,
        total: 20,
        exported: 5,
        skipped: 0,
      },
    });

    expect(activeMode()).toBe('batch');
    expect(activeBatchSource()).toBe('profile');
    expect(storageLocal.lastExportMode).toBe('single');
  });

  it.each([
    ['Bookmarks', 'https://x.com/i/history', 'bookmarks'],
    ['Likes', 'https://x.com/i/history/likes', 'likes'],
    ['Profile', 'https://x.com/karpathy', 'profile'],
  ])('auto-enters Batch with %s pre-selected when opening on that page', async (_label, url, expectedSource) => {
    const { storageLocal } = await bootPopup({
      activeTabUrl: url,
      storageLocal: { lastExportMode: 'single' },
    });

    expect(activeMode()).toBe('batch');
    expect(activeBatchSource()).toBe(expectedSource);
    expect(storageLocal.lastExportMode).toBe('single');
  });

  it('never auto-exits Batch onto Single when opening on a /status/ tweet page', async () => {
    await bootPopup({
      activeTabUrl: 'https://x.com/alice/status/999',
      storageLocal: { lastExportMode: 'batch' },
    });

    expect(activeMode()).toBe('batch');
  });

  it('restores Single on /status/ or Home timeline when lastExportMode is single', async () => {
    await bootPopup({
      activeTabUrl: 'https://x.com/home',
      storageLocal: { lastExportMode: 'single' },
    });

    expect(activeMode()).toBe('single');
  });

  it('supports roving arrow-key focus and aria-selected on Single | Batch tabs', async () => {
    const { storageLocal } = await bootPopup({
      activeTabUrl: 'https://x.com/alice/status/42',
      storageLocal: { lastExportMode: 'single' },
    });

    const tabSingle = document.getElementById('tab-mode-single') as HTMLButtonElement;
    const tabBatch = document.getElementById('tab-mode-batch') as HTMLButtonElement;

    expect(tabSingle.tabIndex).toBe(0);
    expect(tabBatch.tabIndex).toBe(-1);

    tabSingle.focus();
    tabSingle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));

    expect(activeMode()).toBe('batch');
    expect(document.activeElement).toBe(tabBatch);
    expect(tabBatch.tabIndex).toBe(0);
    expect(tabSingle.tabIndex).toBe(-1);
    expect(storageLocal.lastExportMode).toBe('batch');

    tabBatch.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(activeMode()).toBe('single');
    expect(document.activeElement).toBe(tabSingle);
    expect(storageLocal.lastExportMode).toBe('single');
  });
});
