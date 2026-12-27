import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const chromeGlobal = (globalThis as unknown as { chrome: Record<string, unknown> }).chrome;

describe('x-session — SSR Relay template extraction & seeding', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('extracts BookmarkTimeline from x-web SSR HTML and ignores non-captured ops', async () => {
    const html = [
      `$R[1]={kind:0,requestId:0,key:"sUuqkmiut_Gy0VhiipdyZw{\\"__relay_internal__pv__xclientsfeaturesappviewerisloggedinrelayprovider\\":true}",name:"viewerQuery"}`,
      `$R[2]={kind:0,requestId:1,key:"C52j7bLybh-yjwKB0icWqQ{}",name:"sidebarPaymentsQuery"}`,
      `$R[3]={kind:0,requestId:2,key:"8fb_Ypfw1vc2CjzqfpDvng{\\"__relay_internal__pv__composerv2enabledrelayprovider\\":false,\\"count\\":20,\\"cursor\\":null}",name:"BookmarkTimeline"}`,
    ].join(',');

    const mod = (await import('../src/background/x-session')) as Record<string, unknown>;
    const extract = mod.extractSsrGraphqlTemplates as (src: string) => Record<string, string>;
    expect(typeof extract).toBe('function');

    const found = extract(html);
    expect(Object.keys(found)).toEqual(['BookmarkTimeline']);
    const u = new URL(found.BookmarkTimeline);
    expect(u.origin + u.pathname).toBe('https://api.x.com/graphql/8fb_Ypfw1vc2CjzqfpDvng/BookmarkTimeline');
    expect([...u.searchParams.keys()]).toEqual(['variables']);
    expect(JSON.parse(u.searchParams.get('variables')!)).toEqual({
      __relay_internal__pv__composerv2enabledrelayprovider: false,
      count: 20,
      cursor: null,
    });
  });

  it('extracts TweetDetail and ArticleByTweetId from real captured x-web SSR HTML fixture', async () => {
    const htmlPath = resolve(__dirname, 'fixtures/xweb/xweb-article-ssr-deronin.html');
    if (!existsSync(htmlPath)) return;
    const html = readFileSync(htmlPath, 'utf-8');

    const mod = (await import('../src/background/x-session')) as Record<string, unknown>;
    const extract = mod.extractSsrGraphqlTemplates as (src: string) => Record<string, string>;
    expect(typeof extract).toBe('function');

    const found = extract(html);
    expect(found.TweetDetail).toContain('https://api.x.com/graphql/SOkWoi8eL9IQW0dw1Z0Pjg/TweetDetail?variables=');
    expect(found.ArticleByTweetId).toContain('https://api.x.com/graphql/bmC5VmRgzWUQZWgha8AHyw/ArticleByTweetId?variables=');
    expect(found.TweetResultByRestId).toBeUndefined();
  });

  it('seeds BookmarkTimeline from /i/history SSR when auth is present and webRequest never saw it', async () => {
    const sessionStore: Record<string, unknown> = {
      graphqlAuth: { authorization: 'Bearer tok', csrf: 'csrf1' },
    };
    chromeGlobal.webRequest = {
      onBeforeSendHeaders: { addListener: vi.fn() },
      OnBeforeSendHeadersOptions: { EXTRA_HEADERS: 'extraHeaders' },
    };
    chromeGlobal.permissions = {
      contains: vi.fn(async () => true),
      onAdded: { addListener: vi.fn() },
    };
    chromeGlobal.storage = {
      ...(chromeGlobal.storage as Record<string, unknown>),
      session: {
        get: vi.fn(async () => ({ ...sessionStore })),
        set: vi.fn(async (items: Record<string, unknown>) => {
          Object.assign(sessionStore, items);
        }),
      },
    };
    const fetchMock = vi.fn(async () => ({
      ok: true,
      text: async () =>
        `$R[3]={kind:0,requestId:2,key:"8fb_Ypfw1vc2CjzqfpDvng{\\"count\\":20,\\"cursor\\":null}",name:"BookmarkTimeline"}`,
    }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { graphqlBatchRoutes } = await import('../src/background/graphql-batch');
    const ready = (await graphqlBatchRoutes.GRAPHQL_BATCH_READY.handle(
      { action: 'GRAPHQL_BATCH_READY', source: 'bookmarks' } as never,
      {} as chrome.runtime.MessageSender
    )) as { feed: boolean; tweetDetail: boolean };

    expect(ready.feed).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://x.com/i/history',
      expect.objectContaining({ credentials: 'include' })
    );
    expect(
      (sessionStore.graphqlTemplates as Record<string, string>)?.BookmarkTimeline
    ).toContain('https://api.x.com/graphql/8fb_Ypfw1vc2CjzqfpDvng/BookmarkTimeline?variables=');
  });
});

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

  it('re-checks readiness immediately when graphqlAuth is captured in session storage', async () => {
    const ui = await import('../src/popup/batch-engine-ui');
    ui.syncBatchEngineVisibility(false);
    ui.initBatchEngineUi();
    await ui.updateGraphqlSteps('bookmarks');

    const steps = document.getElementById('graphql-steps') as HTMLElement;
    expect(steps.classList.contains('hidden')).toBe(false);

    readyState.bookmarks = { feed: true, tweetDetail: true };
    for (const fn of storageListeners) {
      fn({ graphqlAuth: { newValue: { authorization: 'Bearer tok', csrf: 'csrf1' } } }, 'session');
    }
    await vi.advanceTimersByTimeAsync(0);

    expect(steps.classList.contains('hidden')).toBe(true);
  });
});
