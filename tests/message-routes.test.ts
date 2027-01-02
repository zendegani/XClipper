import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildBackgroundRoutes,
  migrateTweet2mdSettings,
  printPdf,
} from '../src/background/bootstrap';
import { dispatch } from '../src/background/router';
import { SETTINGS_KEY } from '../src/shared/settings';
import { PRINT_STORAGE_PREFIX } from '../src/shared/storage-keys';

type ChromeMock = {
  runtime: {
    getURL: (path: string) => string;
  };
  storage: {
    local: {
      get: (keys: unknown, cb: (r: Record<string, unknown>) => void) => void;
      set: (items: Record<string, unknown>) => void;
    };
    session?: {
      set: (items: Record<string, unknown>) => Promise<void>;
    };
  };
  tabs: {
    create: (props: { url: string; active?: boolean }) => Promise<unknown> | undefined;
  };
  downloads: {
    download: (options: chrome.downloads.DownloadOptions, cb?: (id?: number) => void) => void;
  };
};

const chromeGlobal = (globalThis as unknown as { chrome: ChromeMock }).chrome;
const originalStorageGet = chromeGlobal.storage.local.get;
const originalStorageSet = chromeGlobal.storage.local.set;
const originalTabsCreate = chromeGlobal.tabs.create;
const originalDownloadsDownload = chromeGlobal.downloads.download;

afterEach(() => {
  chromeGlobal.storage.local.get = originalStorageGet;
  chromeGlobal.storage.local.set = originalStorageSet;
  chromeGlobal.tabs.create = originalTabsCreate;
  chromeGlobal.downloads.download = originalDownloadsDownload;
  delete chromeGlobal.storage.session;
  vi.restoreAllMocks();
});

describe('background message routes', () => {
  const routes = buildBackgroundRoutes();

  // A change to this table changes who may do what. Review it as a security
  // change.
  it('gives each action its trust rule', () => {
    const trust = Object.fromEntries(Object.entries(routes).map(([a, r]) => [a, r.trust]));
    expect(trust).toEqual({
      XCLIPPER_CTX_URL: ['x-content'],
      RESOLVE_VIDEO_URLS: ['extension-page', 'x-content'],
      RESOLVE_FULL_TEXT: ['x-content'],
      FULL_TEXT_RESULT: ['x-content'],
      PDF_PRINT_REQUEST: ['x-content'],
      DOWNLOAD_MD: ['x-content', 'extension-page'],
      SCROLL_BATCH_START: ['extension-page', 'x-content'],
      SCROLL_BATCH_APPEND: ['extension-page', 'x-content'],
      SCROLL_BATCH_CONTROL: ['extension-page'],
      SCROLL_BATCH_STATUS: ['extension-page'],
      SCROLL_BATCH_ITEM_RESULT: ['x-content'],
      GRAPHQL_BATCH_START: ['extension-page'],
      GRAPHQL_BATCH_STATUS: ['extension-page'],
      GRAPHQL_BATCH_CANCEL: ['extension-page'],
      GRAPHQL_BATCH_DISMISS_NOTICE: ['extension-page'],
      GRAPHQL_BATCH_READY: ['extension-page'],
    });
  });

  it('rejects PDF_PRINT_REQUEST from a page that is not x.com', () => {
    const respond = vi.fn();
    const sender = { id: 'test-extension', url: 'https://example.com/' } as chrome.runtime.MessageSender;
    const msg = { action: 'PDF_PRINT_REQUEST', html: '<p>x</p>', filenameBase: 'x' };
    expect(dispatch(routes, msg, sender, respond)).toBe(false);
    expect(respond).not.toHaveBeenCalled();
  });

  it('sends the error when a zip download fails', async () => {
    chromeGlobal.downloads.download = () => {
      throw new Error('zip failed');
    };
    const respond = vi.fn();
    const sender = {
      id: 'test-extension',
      url: 'chrome-extension://test-extension/popup.html',
    } as chrome.runtime.MessageSender;
    const msg = { action: 'DOWNLOAD_MD', content: '# x', filename: 'x.md', zip: true };
    expect(dispatch(routes, msg, sender, respond)).toBe(true);
    await vi.waitFor(() =>
      expect(respond).toHaveBeenCalledWith({ success: false, error: 'zip failed' })
    );
  });

  // A listener outside the router would skip the trust check.
  it('has no onMessage listener in the background other than the router', () => {
    const dir = 'src/background';
    const listeners = readdirSync(dir).filter((f) =>
      readFileSync(`${dir}/${f}`, 'utf8').includes('onMessage.addListener')
    );
    expect(listeners).toEqual(['router.ts']);
  });
});

describe('printPdf()', () => {
  it('stashes the HTML payload under PRINT_STORAGE_PREFIX and opens an active print tab', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(crypto, 'randomUUID').mockReturnValue('11111111-2222-4333-8444-555555555555');
    const sessionSet = vi.fn(async () => {});
    const tabsCreate = vi.fn(async () => ({ id: 42 }));
    chromeGlobal.storage.session = { set: sessionSet };
    chromeGlobal.tabs.create = tabsCreate;

    const res = await printPdf({
      action: 'PDF_PRINT_REQUEST',
      html: '<article>hello</article>',
      filenameBase: 'alice-123',
    });

    expect(res).toEqual({ success: true });
    expect(sessionSet).toHaveBeenCalledWith({
      [`${PRINT_STORAGE_PREFIX}11111111-2222-4333-8444-555555555555`]: {
        html: '<article>hello</article>',
        filenameBase: 'alice-123',
      },
    });
    expect(tabsCreate).toHaveBeenCalledWith({
      url: 'chrome-extension://test-extension/print.html?key=11111111-2222-4333-8444-555555555555',
      active: true,
    });
    logSpy.mockRestore();
  });

  it('returns { success: false, error } when stashing or opening the print tab fails', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    chromeGlobal.storage.session = {
      set: vi.fn(async () => {
        throw new Error('session quota exceeded');
      }),
    };

    const res = await printPdf({
      action: 'PDF_PRINT_REQUEST',
      html: '<article>hello</article>',
      filenameBase: 'alice-123',
    });

    expect(res).toEqual({ success: false, error: 'session quota exceeded' });
    logSpy.mockRestore();
  });
});

describe('migrateTweet2mdSettings()', () => {
  it('copies legacy tweet2md_settings into xclipper_settings when absent', () => {
    const saved: Record<string, unknown>[] = [];
    chromeGlobal.storage.local.get = (_keys, cb) =>
      cb({ tweet2md_settings: { obsidianVault: 'Notes' } });
    chromeGlobal.storage.local.set = (items) => void saved.push(items);

    migrateTweet2mdSettings();

    expect(saved).toEqual([{ [SETTINGS_KEY]: { obsidianVault: 'Notes' } }]);
  });

  it('does not overwrite existing xclipper_settings', () => {
    const saved: Record<string, unknown>[] = [];
    chromeGlobal.storage.local.get = (_keys, cb) =>
      cb({
        tweet2md_settings: { obsidianVault: 'Old' },
        [SETTINGS_KEY]: { obsidianVault: 'Current' },
      });
    chromeGlobal.storage.local.set = (items) => void saved.push(items);

    migrateTweet2mdSettings();

    expect(saved).toEqual([]);
  });
});
