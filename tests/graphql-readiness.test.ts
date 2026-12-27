import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const chromeGlobal = (globalThis as unknown as { chrome: Record<string, unknown> }).chrome;

describe('x-session capture — MV3 restart merge safety', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('preserves previously stored templates when a new op arrives before restoreSession finishes', async () => {
    let capturedListener:
      | ((details: chrome.webRequest.OnBeforeSendHeadersDetails) => unknown)
      | undefined;

    const sessionStore: Record<string, unknown> = {
      graphqlTemplates: {
        BookmarkTimeline: 'https://api.x.com/graphql/bm1/BookmarkTimeline?variables=%7B%7D',
      },
    };
    const setCalls: Record<string, unknown>[] = [];
    let releaseGet!: () => void;
    const getGate = new Promise<void>((r) => {
      releaseGet = r;
    });

    chromeGlobal.webRequest = {
      onBeforeSendHeaders: {
        addListener: (fn: (details: chrome.webRequest.OnBeforeSendHeadersDetails) => unknown) => {
          capturedListener = fn;
        },
      },
      OnBeforeSendHeadersOptions: { EXTRA_HEADERS: 'extraHeaders' },
    };
    chromeGlobal.storage = {
      ...(chromeGlobal.storage as Record<string, unknown>),
      session: {
        get: vi.fn(async () => {
          await getGate;
          return { ...sessionStore };
        }),
        set: vi.fn(async (items: Record<string, unknown>) => {
          setCalls.push(structuredClone(items));
          Object.assign(sessionStore, items);
        }),
      },
    };

    const { startCapturing, templates } = await import('../src/background/x-session');
    startCapturing();
    expect(capturedListener).toBeDefined();

    // Service worker just woke up: likesQuery arrives BEFORE restoreSession() resolves.
    capturedListener!({
      tabId: 1,
      url: 'https://api.x.com/graphql/lk1/likesQuery?variables=%7B%7D',
      requestHeaders: [
        { name: 'authorization', value: 'Bearer tok' },
        { name: 'x-csrf-token', value: 'csrf1' },
      ],
    } as chrome.webRequest.OnBeforeSendHeadersDetails);

    releaseGet();
    await vi.waitFor(() => expect(setCalls.some((c) => 'graphqlTemplates' in c)).toBe(true));

    expect(templates.BookmarkTimeline).toBe(
      'https://api.x.com/graphql/bm1/BookmarkTimeline?variables=%7B%7D'
    );
    expect(templates.likesQuery).toBe('https://api.x.com/graphql/lk1/likesQuery?variables=%7B%7D');
    expect(sessionStore.graphqlTemplates).toEqual({
      BookmarkTimeline: 'https://api.x.com/graphql/bm1/BookmarkTimeline?variables=%7B%7D',
      likesQuery: 'https://api.x.com/graphql/lk1/likesQuery?variables=%7B%7D',
    });
  });
});

describe('initGraphqlBatch — synchronous MV3 webRequest registration', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('registers the webRequest listener synchronously during initGraphqlBatch', async () => {
    const addListener = vi.fn();
    chromeGlobal.webRequest = {
      onBeforeSendHeaders: { addListener },
      OnBeforeSendHeadersOptions: { EXTRA_HEADERS: 'extraHeaders' },
    };
    chromeGlobal.permissions = {
      // Never resolves in this test — proves registration is synchronous, not gated on .then()
      contains: vi.fn(() => new Promise<boolean>(() => {})),
      onAdded: { addListener: vi.fn() },
    };
    chromeGlobal.storage = {
      ...(chromeGlobal.storage as Record<string, unknown>),
      session: {
        get: vi.fn(async () => ({})),
        set: vi.fn(async () => {}),
      },
    };

    const { initGraphqlBatch } = await import('../src/background/graphql-batch');
    initGraphqlBatch();

    expect(addListener).toHaveBeenCalledTimes(1);
  });
});

describe('batch-engine-ui — checklist Reload state and instant session updates', () => {
  type StorageListener = (changes: Record<string, { newValue?: unknown }>, areaName: string) => void;
  let storageListeners: StorageListener[];
  let reloadMock: ReturnType<typeof vi.fn>;
  let readyState: Record<string, { feed: boolean; tweetDetail: boolean }>;
  let sendMessageMock: ReturnType<typeof vi.fn>;
  const popupHtml = readFileSync(resolve(__dirname, '../src/popup/popup.html'), 'utf-8');

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    storageListeners = [];
    reloadMock = vi.fn(async () => {});
    readyState = {
      bookmarks: { feed: false, tweetDetail: true },
      likes: { feed: true, tweetDetail: true },
      profile: { feed: false, tweetDetail: true },
    };
    sendMessageMock = vi.fn(async (msg: { action: string; source?: string }) => {
      if (msg.action === 'GRAPHQL_BATCH_READY') {
        const src = msg.source ?? 'bookmarks';
        return readyState[src];
      }
      return undefined;
    });

    const bodyMatch = popupHtml.match(/<body[^>]*>([\s\S]*)<\/body>/i);
    document.body.innerHTML = bodyMatch ? bodyMatch[1] : popupHtml;

    chromeGlobal.i18n = { getMessage: () => '' };
    chromeGlobal.runtime = {
      ...(chromeGlobal.runtime as Record<string, unknown>),
      sendMessage: sendMessageMock,
    };
    chromeGlobal.permissions = {
      contains: (_p: unknown, cb: (ok: boolean) => void) => cb(true),
      request: (_p: unknown, cb: (ok: boolean) => void) => cb(true),
    };
    chromeGlobal.storage = {
      local: {
        get: (_keys: unknown, cb: (r: Record<string, unknown>) => void) =>
          cb({ batchMode: 'autoFull' }),
        set: vi.fn(),
      },
      onChanged: {
        addListener: (fn: StorageListener) => storageListeners.push(fn),
      },
    };
    chromeGlobal.tabs = {
      query: vi.fn(async () => [{ id: 42, url: 'https://x.com/i/history' }]),
      reload: reloadMock,
      update: vi.fn(async () => {}),
      create: vi.fn(async () => {}),
    };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows Reloading…, prevents aborting reloads on repeated clicks, and updates immediately when session storage changes', async () => {
    const ui = await import('../src/popup/batch-engine-ui');
    ui.syncBatchEngineVisibility(false);
    ui.initBatchEngineUi();
    await ui.updateGraphqlSteps('bookmarks');

    const btn = document.getElementById('btn-fix-step-page') as HTMLButtonElement;
    const steps = document.getElementById('graphql-steps') as HTMLElement;

    expect(steps.classList.contains('hidden')).toBe(false);
    expect(btn.disabled).toBe(false);
    expect(btn.textContent).toBe('Reload');

    // Click Reload on x.com/i/history.
    btn.click();
    await vi.advanceTimersByTimeAsync(0);

    expect(reloadMock).toHaveBeenCalledTimes(1);
    expect(reloadMock).toHaveBeenCalledWith(42);
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toBe('Reloading…');

    // Periodic poll tick while BookmarkTimeline hasn't fired yet must keep Reloading… disabled.
    await ui.updateGraphqlSteps('bookmarks');
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toBe('Reloading…');

    // Clicking again while disabled does not cancel/restart the reload.
    btn.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(reloadMock).toHaveBeenCalledTimes(1);

    // X finishes loading and x-session persists BookmarkTimeline to session storage.
    readyState.bookmarks = { feed: true, tweetDetail: true };
    for (const fn of storageListeners) {
      fn({ graphqlTemplates: { newValue: { BookmarkTimeline: 'https://api.x.com/graphql/1/BookmarkTimeline' } } }, 'session');
    }
    await vi.advanceTimersByTimeAsync(0);

    expect(btn.textContent).toBe('Ready');
    expect(btn.disabled).toBe(true);
    expect(steps.classList.contains('hidden')).toBe(true);
  });

  it('re-enables Reload after safety timeout if the feed request never arrived', async () => {
    const ui = await import('../src/popup/batch-engine-ui');
    ui.syncBatchEngineVisibility(false);
    ui.initBatchEngineUi();
    await ui.updateGraphqlSteps('bookmarks');

    const btn = document.getElementById('btn-fix-step-page') as HTMLButtonElement;
    btn.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toBe('Reloading…');

    await vi.advanceTimersByTimeAsync(11_000);
    expect(btn.disabled).toBe(false);
    expect(btn.textContent).toBe('Reload');
  });

  it('ignores stale GRAPHQL_BATCH_READY responses after switching source tabs', async () => {
    let releaseBookmarks!: (val: { feed: boolean; tweetDetail: boolean }) => void;
    sendMessageMock.mockImplementation((msg: { action: string; source?: string }) => {
      if (msg.action !== 'GRAPHQL_BATCH_READY') return Promise.resolve(undefined);
      if (msg.source === 'bookmarks') {
        return new Promise((resolve) => {
          releaseBookmarks = resolve;
        });
      }
      return Promise.resolve({ feed: true, tweetDetail: true });
    });

    const ui = await import('../src/popup/batch-engine-ui');
    ui.syncBatchEngineVisibility(false);
    ui.initBatchEngineUi();

    const pBookmarks = ui.updateGraphqlSteps('bookmarks');
    await ui.updateGraphqlSteps('likes');

    const steps = document.getElementById('graphql-steps') as HTMLElement;
    expect(steps.classList.contains('hidden')).toBe(true);

    // Earlier bookmarks response arrives late; must not overwrite likes's ready state.
    releaseBookmarks({ feed: false, tweetDetail: true });
    await pBookmarks;

    expect(steps.classList.contains('hidden')).toBe(true);
  });
});
