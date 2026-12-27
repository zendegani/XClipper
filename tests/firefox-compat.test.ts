import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

// Firefox is stricter than Chrome in two places Auto Full/Auto Fast depend on:
// permissions.request() is only honoured while the click is being dispatched
// (not from an async callback), and webRequest has no 'extraHeaders' option.

type Chrome = Record<string, Record<string, unknown>>;
const chromeGlobal = (globalThis as unknown as { chrome: Chrome }).chrome;
const original = {
  ...chromeGlobal,
  storage: { ...chromeGlobal.storage },
  tabs: { ...chromeGlobal.tabs },
  downloads: { ...chromeGlobal.downloads },
};
afterEach(() => {
  delete chromeGlobal.permissions;
  delete chromeGlobal.webRequest;
  chromeGlobal.storage = original.storage;
  chromeGlobal.tabs = original.tabs;
  document.body.innerHTML = '';
});

describe('popup permission requests under Firefox rules', () => {
  let inClick = false;
  let userAllows = true;
  let popupClosesOnPrompt = false;
  let alreadyGranted = false;
  let stored: Record<string, unknown>;
  let reloaded: number[];

  beforeEach(() => {
    vi.resetModules();
    userAllows = true;
    popupClosesOnPrompt = false;
    alreadyGranted = false;
    stored = {};
    reloaded = [];
    const html = readFileSync(resolve(__dirname, '../src/popup/popup.html'), 'utf8');
    document.body.innerHTML = new DOMParser().parseFromString(html, 'text/html').body.innerHTML;
    // Answers arrive asynchronously, and a request outside the click is refused.
    chromeGlobal.permissions = {
      contains: (_p: unknown, cb: (has: boolean) => void) => setTimeout(() => cb(alreadyGranted)),
      request: (_p: unknown, cb: (granted: boolean) => void) => {
        const granted = alreadyGranted || (inClick && userAllows);
        if (!popupClosesOnPrompt) setTimeout(() => cb(granted));
      },
    };
    chromeGlobal.storage = {
      ...original.storage,
      local: {
        get: (_k: unknown, cb: (r: Record<string, unknown>) => void) => cb({ ...stored }),
        set: (items: Record<string, unknown>) => void Object.assign(stored, items),
      },
    };
    chromeGlobal.tabs = {
      ...original.tabs,
      query: async () => [{ id: 7, url: 'https://x.com/a/status/1' }],
      reload: async (id: number) => void reloaded.push(id),
    };
  });

  function click(id: string): void {
    inClick = true;
    try {
      document.getElementById(id)!.click();
    } finally {
      inClick = false;
    }
  }
  const isActive = (id: string): boolean => document.getElementById(id)!.classList.contains('active');

  async function initEngineUi(): Promise<void> {
    const { initBatchEngineUi } = await import('../src/popup/batch-engine-ui');
    initBatchEngineUi();
  }

  it('selects Auto Full when the user allows the permission', async () => {
    await initEngineUi();
    click('engine-auto-full');
    await vi.waitFor(() => expect(isActive('engine-auto-full')).toBe(true));
    expect(isActive('engine-scroll')).toBe(false);
    expect(stored.batchMode).toBe('autoFull');
  });

  it('falls back to Scroll when the user declines', async () => {
    userAllows = false;
    await initEngineUi();
    click('engine-auto-fast');
    await vi.waitFor(() => expect(stored.batchMode).toBe('scroll'));
    expect(isActive('engine-scroll')).toBe(true);
    expect(isActive('engine-auto-fast')).toBe(false);
  });

  it('keeps the choice when the prompt closes the popup before it answers', async () => {
    popupClosesOnPrompt = true;
    await initEngineUi();
    click('engine-auto-full');
    expect(stored.batchMode).toBe('autoFull');
  });

  it.each([
    ['legacy manual value', { batchMode: 'manual' }, true, 'scroll', 'engine-scroll'],
    ['legacy auto value with permission', { batchMode: 'auto' }, true, 'autoFull', 'engine-auto-full'],
    ['legacy super value with permission', { batchMode: 'super' }, true, 'autoFast', 'engine-auto-fast'],
    ['legacy fastBatchMode flag with permission', { fastBatchMode: true }, true, 'autoFull', 'engine-auto-full'],
    ['legacy fastBatchMode + fastSuperMode flags with permission', { fastBatchMode: true, fastSuperMode: true }, true, 'autoFast', 'engine-auto-fast'],
    ['legacy super value when permission revoked', { batchMode: 'super' }, false, 'scroll', 'engine-scroll'],
    ['prototype key in batchMode falls back safely', { batchMode: 'toString' }, true, 'scroll', 'engine-scroll'],
  ])('migrates %s on read', async (_label, initial, granted, expectedEngine, expectedDomId) => {
    alreadyGranted = granted;
    Object.assign(stored, initial);
    await initEngineUi();
    await vi.waitFor(() => expect(stored.batchMode).toBe(expectedEngine));
    expect(isActive(expectedDomId)).toBe(true);
  });

  function select(id: string, value: string): void {
    inClick = true;
    try {
      const el = document.getElementById(id) as HTMLSelectElement;
      el.value = value;
      el.dispatchEvent(new Event('change'));
    } finally {
      inClick = false;
    }
  }

  it('asks for the video permission from the Media selection and reloads the post once granted', async () => {
    const { initSettingsForm } = await import('../src/popup/settings-form');
    initSettingsForm();
    await new Promise((r) => setTimeout(r));
    select('save-local', 'media');
    await vi.waitFor(() => expect(reloaded).toEqual([7]));
  });

  it('does not reload the post when video access was already granted', async () => {
    alreadyGranted = true;
    const { initSettingsForm } = await import('../src/popup/settings-form');
    initSettingsForm();
    await new Promise((r) => setTimeout(r));
    select('save-local', 'media');
    await new Promise((r) => setTimeout(r, 10));
    expect(reloaded).toEqual([]);
  });
});

describe('file downloads', () => {
  type Change = (d: { id: number; state: { current: string } }) => void;
  let urls: string[];
  let refuseDataUrls: boolean;
  let changeListeners: Set<Change>;
  let revoked: string[];
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;

  beforeEach(() => {
    urls = [];
    revoked = [];
    refuseDataUrls = false;
    changeListeners = new Set();
    chromeGlobal.downloads = {
      // Firefox throws on a refused URL; Chrome would set lastError instead.
      download: (opts: { url: string }, cb: (id: number) => void) => {
        if (refuseDataUrls && opts.url.startsWith('data:')) throw new Error(`Access denied for URL ${opts.url}`);
        urls.push(opts.url);
        cb(urls.length);
        queueMicrotask(() => changeListeners.forEach((l) => l({ id: urls.length, state: { current: 'complete' } })));
      },
      onChanged: {
        addListener: (fn: Change) => changeListeners.add(fn),
        removeListener: (fn: Change) => changeListeners.delete(fn),
      },
    };
  });
  afterEach(() => {
    chromeGlobal.downloads = original.downloads;
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  });

  function actLikeFirefox(): void {
    refuseDataUrls = true;
    let n = 0;
    URL.createObjectURL = () => `blob:moz-extension://uuid/${++n}`;
    URL.revokeObjectURL = (u: string) => void revoked.push(u);
  }

  it('hands Firefox a blob: URL with the same bytes and frees it once written', async () => {
    actLikeFirefox();
    let blob: Blob | undefined;
    URL.createObjectURL = (b: Blob) => ((blob = b), 'blob:moz-extension://uuid/1');
    const { downloadData } = await import('../src/background/batch-sink');
    await downloadData('XClipper', 'post.md', '# héllo', 'text/markdown');
    expect(urls).toEqual(['blob:moz-extension://uuid/1']);
    expect(await blob!.text()).toBe('# héllo');
    expect(revoked).toEqual(['blob:moz-extension://uuid/1']);
  });

  it('keeps data: URLs where there is no URL.createObjectURL (Chrome service worker)', async () => {
    // @ts-expect-error -- absent in a Chrome MV3 service worker
    URL.createObjectURL = undefined;
    const { downloadData } = await import('../src/background/batch-sink');
    await downloadData('XClipper', 'post.md', '# hi', 'text/markdown');
    expect(urls).toEqual(['data:text/markdown;charset=utf-8,%23%20hi']);
  });

  it('does not hang a batch when the browser throws on a download', async () => {
    refuseDataUrls = true;
    // @ts-expect-error -- no blob fallback, so the data: URL reaches the throwing mock
    URL.createObjectURL = undefined;
    const { downloadData } = await import('../src/background/batch-sink');
    const writes = Array.from({ length: 10 }, (_, i) => downloadData('XClipper', `${i}.md`, 'x', 'text/markdown'));
    await expect(Promise.all(writes)).resolves.toBeDefined();
  });
});

describe('X GraphQL client capture', () => {
  let addListener: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.resetModules();
    addListener = vi.fn();
  });

  it('omits extraHeaders where the browser has no such option (Firefox)', async () => {
    chromeGlobal.webRequest = { onBeforeSendHeaders: { addListener } };
    const { createXGraphqlClient } = await import('../src/background/x-graphql-client');
    createXGraphqlClient().init();
    expect(addListener.mock.calls[0][2]).toEqual(['requestHeaders']);
  });

  it('asks for extraHeaders where the browser supports it (Chrome)', async () => {
    chromeGlobal.webRequest = {
      onBeforeSendHeaders: { addListener },
      OnBeforeSendHeadersOptions: { EXTRA_HEADERS: 'extraHeaders' },
    };
    const { createXGraphqlClient } = await import('../src/background/x-graphql-client');
    createXGraphqlClient().init();
    expect(addListener.mock.calls[0][2]).toEqual(['requestHeaders', 'extraHeaders']);
  });
});
