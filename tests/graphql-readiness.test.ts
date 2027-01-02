// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { disposePopupHarnesses, mountPopupHarness } from './helpers/popup-harness';

const chromeGlobal = (globalThis as unknown as { chrome: Record<string, unknown> }).chrome;

describe('GRAPHQL_BATCH_READY — SSR seeding via x-graphql-client', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it.each([
    {
      label: 'seroval JS-literal stream',
      html: `$R[3]={kind:0,requestId:2,key:"8fb_Ypfw1vc2CjzqfpDvng{\\"count\\":20,\\"cursor\\":null}",name:"BookmarkTimeline"}`,
      queryId: '8fb_Ypfw1vc2CjzqfpDvng',
    },
    {
      label: 'strict-JSON stream (quoted keys)',
      html: `[{ "kind": 0, "requestId": 2, "key": "MfXK6PqYnzWaScnwYGVd5A{\\"count\\":20,\\"cursor\\":null}", "name": "BookmarkTimeline" }]`,
      queryId: 'MfXK6PqYnzWaScnwYGVd5A',
    },
  ])(
    'seeds BookmarkTimeline from /i/history SSR ($label) when auth is present and webRequest never saw it',
    async ({ html, queryId }) => {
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
        text: async () => html,
      }));
      globalThis.fetch = fetchMock as unknown as typeof fetch;

      const { graphqlBatchRoutes } = await import('../src/background/graphql-batch');
      const ready = (await graphqlBatchRoutes.GRAPHQL_BATCH_READY!.handle(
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
      ).toContain(`https://api.x.com/graphql/${queryId}/BookmarkTimeline?variables=`);
    }
  );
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
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    disposePopupHarnesses();
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('shows Reloading…, prevents aborting reloads on repeated clicks, and updates immediately when session storage changes', async () => {
    const readyState: Record<string, { feed: boolean; tweetDetail: boolean }> = {
      bookmarks: { feed: false, tweetDetail: true },
      likes: { feed: true, tweetDetail: true },
      profile: { feed: false, tweetDetail: true },
    };
    const { root, tabsReload, emitStorageChange, flush } = await mountPopupHarness({
      activeTabId: 42,
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: { lastExportMode: 'batch', batchMode: 'autoFull' },
      permissionsGranted: true,
      graphqlReady: readyState,
    });

    const btn = root.querySelector<HTMLButtonElement>('#btn-fix-step-page')!;
    const steps = root.querySelector<HTMLElement>('#graphql-steps')!;
    const pageRow = root.querySelector<HTMLElement>('#graphql-step-page')!;
    const tweetRow = root.querySelector<HTMLElement>('#graphql-step-tweet')!;

    // Missing-only steps: feed is missing, tweetDetail is ready -> only page row is shown
    expect(steps.classList.contains('hidden')).toBe(false);
    expect(pageRow.classList.contains('hidden')).toBe(false);
    expect(tweetRow.classList.contains('hidden')).toBe(true);
    expect(btn.disabled).toBe(false);
    expect(btn.textContent).toBe('Reload');

    // Click Reload on x.com/i/history.
    btn.click();
    await flush();

    expect(tabsReload).toHaveBeenCalledTimes(1);
    expect(tabsReload).toHaveBeenCalledWith(42);
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toBe('Reloading…');

    // Periodic poll tick while BookmarkTimeline hasn't fired yet must keep Reloading… disabled.
    await vi.advanceTimersByTimeAsync(1_000);
    await flush();
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toBe('Reloading…');

    // Clicking again while disabled does not cancel/restart the reload.
    btn.click();
    await flush();
    expect(tabsReload).toHaveBeenCalledTimes(1);

    // X finishes loading and x-graphql-client persists BookmarkTimeline to session storage.
    readyState.bookmarks = { feed: true, tweetDetail: true };
    emitStorageChange(
      { graphqlTemplates: { newValue: { BookmarkTimeline: 'https://api.x.com/graphql/1/BookmarkTimeline' } } },
      'session'
    );
    await flush();

    expect(btn.textContent).toBe('Ready');
    expect(btn.disabled).toBe(true);
    expect(steps.classList.contains('hidden')).toBe(true);
  });

  it('re-enables Reload after safety timeout if the feed request never arrived', async () => {
    const { root, flush } = await mountPopupHarness({
      activeTabId: 42,
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: { lastExportMode: 'batch', batchMode: 'autoFull' },
      permissionsGranted: true,
      graphqlReady: {
        bookmarks: { feed: false, tweetDetail: true },
      },
    });

    const btn = root.querySelector<HTMLButtonElement>('#btn-fix-step-page')!;
    btn.click();
    await flush();
    expect(btn.disabled).toBe(true);
    expect(btn.textContent).toBe('Reloading…');

    await vi.advanceTimersByTimeAsync(11_000);
    await flush();
    expect(btn.disabled).toBe(false);
    expect(btn.textContent).toBe('Reload');
  });

  it('ignores stale GRAPHQL_BATCH_READY responses after switching source tabs', async () => {
    let releaseBookmarks: ((val: { feed: boolean; tweetDetail: boolean }) => void) | undefined;
    const { root, runtimeSendMessage, flush } = await mountPopupHarness({
      activeTabId: 42,
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: { lastExportMode: 'batch', batchMode: 'autoFull' },
      permissionsGranted: true,
      graphqlReady: {
        bookmarks: { feed: true, tweetDetail: true },
        likes: { feed: true, tweetDetail: true },
      },
    });

    runtimeSendMessage.mockImplementation((msg: { action: string; source?: string }) => {
      if (msg.action !== 'GRAPHQL_BATCH_READY') return Promise.resolve(undefined);
      if (msg.source === 'bookmarks') {
        return new Promise((resolve) => {
          releaseBookmarks = resolve;
        });
      }
      return Promise.resolve({ feed: true, tweetDetail: true });
    });

    // Trigger a pending bookmarks readiness probe via periodic poll, then switch to Likes.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(releaseBookmarks).toBeDefined();

    root.querySelector<HTMLButtonElement>('#tab-batch-likes')!.click();
    await flush();

    const steps = root.querySelector<HTMLElement>('#graphql-steps')!;
    expect(steps.classList.contains('hidden')).toBe(true);

    // Earlier bookmarks response arrives late; must not overwrite likes's ready state.
    releaseBookmarks!({ feed: false, tweetDetail: true });
    await flush();

    expect(steps.classList.contains('hidden')).toBe(true);
  });

  it('re-checks readiness immediately when graphqlAuth is captured in session storage', async () => {
    const readyState: Record<string, { feed: boolean; tweetDetail: boolean }> = {
      bookmarks: { feed: false, tweetDetail: true },
    };
    const { root, emitStorageChange, flush } = await mountPopupHarness({
      activeTabId: 42,
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: { lastExportMode: 'batch', batchMode: 'autoFull' },
      permissionsGranted: true,
      graphqlReady: readyState,
    });

    const steps = root.querySelector<HTMLElement>('#graphql-steps')!;
    expect(steps.classList.contains('hidden')).toBe(false);

    readyState.bookmarks = { feed: true, tweetDetail: true };
    emitStorageChange(
      { graphqlAuth: { newValue: { authorization: 'Bearer tok', csrf: 'csrf1' } } },
      'session'
    );
    await flush();

    expect(steps.classList.contains('hidden')).toBe(true);
  });
});
