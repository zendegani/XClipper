import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createXGraphqlClient,
  GraphqlRateLimitError,
  type FeedPage,
} from '../src/background/x-graphql-client';
import { X_ACCESS_PERMISSION } from '../src/shared/x-access';

type WebRequestListener = (details: chrome.webRequest.OnBeforeSendHeadersDetails) => unknown;

const chromeGlobal = (globalThis as unknown as { chrome: Record<string, unknown> }).chrome;
const originalFetch = globalThis.fetch;

let sessionStore: Record<string, unknown>;
let granted: boolean;
let requestResult: boolean;
let webRequestListener: WebRequestListener | undefined;
let permissionListeners: (() => void)[];
let sessionSetSpy: ReturnType<typeof vi.fn>;
let permissionRequestSpy: ReturnType<typeof vi.fn>;
let addListenerSpy: ReturnType<typeof vi.fn>;

function fireWebRequest(url: string, tabId = 1, auth = { authorization: 'Bearer tok', csrf: 'csrf1' }): void {
  webRequestListener?.({
    tabId,
    url,
    requestHeaders: [
      { name: 'Authorization', value: auth.authorization },
      { name: 'X-Csrf-Token', value: auth.csrf },
    ],
  } as chrome.webRequest.OnBeforeSendHeadersDetails);
}

function timelineJson(ids: string[], bottomCursor?: string) {
  const entries: unknown[] = ids.map((id) => ({
    entryId: `tweet-${id}`,
    content: {
      entryType: 'TimelineTimelineItem',
      itemContent: { itemType: 'TimelineTweet', tweet_results: { result: { rest_id: id } } },
    },
  }));
  if (bottomCursor) {
    entries.push({
      entryId: `cursor-bottom-${bottomCursor}`,
      content: { entryType: 'TimelineTimelineCursor', cursorType: 'Bottom', value: bottomCursor },
    });
  }
  return {
    data: { bookmark_timeline_v2: { timeline: { instructions: [{ type: 'TimelineAddEntries', entries }] } } },
  };
}

beforeEach(() => {
  sessionStore = {};
  granted = true;
  requestResult = true;
  webRequestListener = undefined;
  permissionListeners = [];

  sessionSetSpy = vi.fn(async (items: Record<string, unknown>) => {
    Object.assign(sessionStore, structuredClone(items));
  });
  permissionRequestSpy = vi.fn(async () => {
    granted = requestResult;
    return requestResult;
  });
  addListenerSpy = vi.fn((fn: WebRequestListener) => {
    webRequestListener = fn;
  });

  chromeGlobal.webRequest = {
    onBeforeSendHeaders: { addListener: addListenerSpy },
    OnBeforeSendHeadersOptions: { EXTRA_HEADERS: 'extraHeaders' },
  };
  chromeGlobal.permissions = {
    contains: vi.fn(async () => granted),
    request: permissionRequestSpy,
    onAdded: {
      addListener: (fn: () => void) => permissionListeners.push(fn),
    },
  };
  chromeGlobal.storage = {
    ...(chromeGlobal.storage as Record<string, unknown>),
    session: {
      get: vi.fn(async () => structuredClone(sessionStore)),
      set: sessionSetSpy,
    },
  };
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.useRealTimers();
});

describe('x-graphql-client — capture, access, and MV3 session restore', () => {
  it('captures auth and operation templates via webRequest and ignores extension replays (tabId -1)', async () => {
    const client = createXGraphqlClient();
    client.init();

    fireWebRequest('https://api.x.com/graphql/bm1/BookmarkTimeline?variables=%7B%7D', -1);
    fireWebRequest('https://api.x.com/graphql/other/viewerQuery?variables=%7B%7D', 1);
    expect(await client.readiness('bookmarks')).toEqual({ feed: false, tweetDetail: false });

    fireWebRequest('https://api.x.com/graphql/bm1/BookmarkTimeline?variables=%7B%7D', 1);
    fireWebRequest('https://api.x.com/graphql/td1/TweetDetail?variables=%7B%7D', 1);
    expect(await client.readiness('bookmarks')).toEqual({ feed: true, tweetDetail: true });
    expect(await client.readiness('profile')).toEqual({ feed: false, tweetDetail: true, reposts: false });

    fireWebRequest('https://api.x.com/graphql/rp1/UserRepostsTimeline?variables=%7B%7D', 1);
    expect(await client.readiness('profile')).toEqual({ feed: false, tweetDetail: true, reposts: true });
  });

  it('preserves previously stored templates when a new op arrives before restoreSession finishes', async () => {
    sessionStore = {
      graphqlTemplates: {
        BookmarkTimeline: 'https://api.x.com/graphql/bm1/BookmarkTimeline?variables=%7B%7D',
      },
    };
    let releaseGet!: () => void;
    const getGate = new Promise<void>((r) => {
      releaseGet = r;
    });
    (chromeGlobal.storage as { session: { get: unknown } }).session.get = vi.fn(async () => {
      await getGate;
      return structuredClone(sessionStore);
    });

    const client = createXGraphqlClient();
    client.init();
    expect(webRequestListener).toBeDefined();

    // Service worker just woke up: likesQuery arrives BEFORE session.get resolves.
    fireWebRequest('https://api.x.com/graphql/lk1/likesQuery?variables=%7B%7D', 1);

    releaseGet();
    await vi.waitFor(() =>
      expect(sessionSetSpy.mock.calls.some(([arg]) => 'graphqlTemplates' in (arg as object))).toBe(true)
    );

    expect(await client.readiness('bookmarks')).toEqual({ feed: true, tweetDetail: false });
    expect(await client.readiness('likes')).toEqual({ feed: true, tweetDetail: false });
    expect(sessionStore.graphqlTemplates).toEqual({
      BookmarkTimeline: 'https://api.x.com/graphql/bm1/BookmarkTimeline?variables=%7B%7D',
      likesQuery: 'https://api.x.com/graphql/lk1/likesQuery?variables=%7B%7D',
    });
  });

  it('restores persisted auth and templates in a fresh client instance after an MV3 restart', async () => {
    sessionStore = {
      graphqlAuth: { authorization: 'Bearer saved', csrf: 'csrf-saved' },
      graphqlTemplates: {
        TweetDetail: 'https://api.x.com/graphql/td1/TweetDetail?variables=%7B%22focalTweetId%22%3A%220%22%7D',
      },
    };
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ data: { ok: true } }), { status: 200 }));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const freshClient = createXGraphqlClient();
    const res = await freshClient.fetchTweetDetail('42');

    expect(res).toEqual({ data: { ok: true } });
    expect(fetchSpy).toHaveBeenCalledWith(
      expect.stringContaining('/TweetDetail?variables=%7B%22focalTweetId%22%3A%2242%22%7D'),
      expect.objectContaining({
        credentials: 'include',
        headers: expect.objectContaining({
          authorization: 'Bearer saved',
          'x-csrf-token': 'csrf-saved',
        }),
      })
    );
  });

  it('requests optional webRequest permission via X_ACCESS_PERMISSION and arms capture on grant', async () => {
    granted = false;
    requestResult = true;
    const client = createXGraphqlClient();

    expect(await client.requestAccess()).toBe(true);
    expect(permissionRequestSpy).toHaveBeenCalledWith(X_ACCESS_PERMISSION);
    expect(addListenerSpy).toHaveBeenCalledTimes(1);

    // Subsequent check sees already-granted permission and does not prompt again.
    permissionRequestSpy.mockClear();
    expect(await client.requestAccess()).toBe(true);
    expect(permissionRequestSpy).not.toHaveBeenCalled();
  });

  it('returns false from requestAccess when permission is denied', async () => {
    granted = false;
    requestResult = false;
    const client = createXGraphqlClient();

    expect(await client.requestAccess()).toBe(false);
    expect(addListenerSpy).not.toHaveBeenCalled();
  });
});

describe('x-graphql-client — readiness & SSR Relay template seeding', () => {
  it('seeds BookmarkTimeline from /i/history SSR HTML and ignores non-captured ops', async () => {
    sessionStore = { graphqlAuth: { authorization: 'Bearer tok', csrf: 'csrf1' } };
    const html = [
      `$R[1]={kind:0,requestId:0,key:"sUuqkmiut_Gy0VhiipdyZw{\\"__relay_internal__pv__xclientsfeaturesappviewerisloggedinrelayprovider\\":true}",name:"viewerQuery"}`,
      `$R[2]={kind:0,requestId:1,key:"C52j7bLybh-yjwKB0icWqQ{}",name:"sidebarPaymentsQuery"}`,
      `$R[3]={kind:0,requestId:2,key:"8fb_Ypfw1vc2CjzqfpDvng{\\"__relay_internal__pv__composerv2enabledrelayprovider\\":false,\\"count\\":20,\\"cursor\\":null}",name:"BookmarkTimeline"}`,
    ].join(',');

    const fetchSpy = vi.fn(async (url: string) => {
      if (url === 'https://x.com/i/history') return { ok: true, text: async () => html };
      return new Response(JSON.stringify(timelineJson(['100'])), { status: 200 });
    });
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const client = createXGraphqlClient();
    const ready = await client.readiness('bookmarks');

    expect(ready).toEqual({ feed: true, tweetDetail: false });
    expect(Object.keys(sessionStore.graphqlTemplates as Record<string, string>)).toEqual(['BookmarkTimeline']);

    const pages: FeedPage[] = [];
    for await (const page of client.openFeed('bookmarks', 'recent')) pages.push(page);
    expect(pages).toHaveLength(1);
    const feedUrl = new URL(fetchSpy.mock.calls[1][0]);
    expect(feedUrl.origin + feedUrl.pathname).toBe(
      'https://api.x.com/graphql/8fb_Ypfw1vc2CjzqfpDvng/BookmarkTimeline'
    );
    expect(JSON.parse(feedUrl.searchParams.get('variables')!)).toEqual({
      __relay_internal__pv__composerv2enabledrelayprovider: false,
      count: 20,
    });
  });

  it('seeds BookmarkTimeline from strict-JSON x-web SSR stream format (quoted keys)', async () => {
    sessionStore = { graphqlAuth: { authorization: 'Bearer tok', csrf: 'csrf1' } };
    const html = `<script data-relay-stream="">${JSON.stringify([
      {
        kind: 0,
        requestId: 0,
        key: 'sUuqkmiut_Gy0VhiipdyZw{"__relay_internal__pv__xclientsfeaturesappviewerisloggedinrelayprovider":true}',
        name: 'viewerQuery',
      },
      {
        kind: 0,
        requestId: 2,
        key: 'MfXK6PqYnzWaScnwYGVd5A{"__relay_internal__pv__brandpartnerlabelenabledrelayprovider":false,"count":20,"cursor":null}',
        name: 'BookmarkTimeline',
      },
    ])}</script>`;

    const fetchSpy = vi.fn(async (url: string) => {
      if (url === 'https://x.com/i/history') return { ok: true, text: async () => html };
      return new Response(JSON.stringify(timelineJson(['200'])), { status: 200 });
    });
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const client = createXGraphqlClient();
    const ready = await client.readiness('bookmarks');

    expect(ready).toEqual({ feed: true, tweetDetail: false });
    expect(Object.keys(sessionStore.graphqlTemplates as Record<string, string>)).toEqual(['BookmarkTimeline']);

    const pages: FeedPage[] = [];
    for await (const page of client.openFeed('bookmarks', 'recent')) pages.push(page);
    expect(pages).toHaveLength(1);
    const feedUrl = new URL(fetchSpy.mock.calls[1][0]);
    expect(feedUrl.origin + feedUrl.pathname).toBe(
      'https://api.x.com/graphql/MfXK6PqYnzWaScnwYGVd5A/BookmarkTimeline'
    );
    expect(JSON.parse(feedUrl.searchParams.get('variables')!)).toEqual({
      __relay_internal__pv__brandpartnerlabelenabledrelayprovider: false,
      count: 20,
    });
  });

  it('seeds TweetDetail and ArticleByTweetId from real captured x-web SSR HTML fixture', async () => {
    const htmlPath = resolve(__dirname, 'fixtures/xweb/xweb-article-ssr-deronin.html');
    if (!existsSync(htmlPath)) return;
    const html = readFileSync(htmlPath, 'utf-8');

    sessionStore = { graphqlAuth: { authorization: 'Bearer tok', csrf: 'csrf1' } };
    const fetchSpy = vi.fn(async (url: string) => {
      if (url === 'https://x.com/i/history') return { ok: true, text: async () => html };
      return new Response(JSON.stringify({ data: { ok: true } }), { status: 200 });
    });
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const client = createXGraphqlClient();
    const ready = await client.readiness('bookmarks');
    expect(ready.tweetDetail).toBe(true);
    const saved = sessionStore.graphqlTemplates as Record<string, string>;
    expect(saved.TweetResultByRestId).toBeUndefined();

    await client.fetchTweetDetail('999');
    await client.fetchArticle('999');
    expect(fetchSpy.mock.calls[1][0]).toContain(
      'https://api.x.com/graphql/SOkWoi8eL9IQW0dw1Z0Pjg/TweetDetail?variables='
    );
    expect(fetchSpy.mock.calls[2][0]).toContain(
      'https://api.x.com/graphql/bmC5VmRgzWUQZWgha8AHyw/ArticleByTweetId?variables='
    );
  });
});

describe('x-graphql-client — fetchTweetDetail & fetchArticle', () => {
  beforeEach(() => {
    sessionStore = {
      graphqlAuth: { authorization: 'Bearer tok', csrf: 'csrf1' },
      graphqlTemplates: {
        TweetDetail:
          'https://api.x.com/graphql/tdQ/TweetDetail?variables=%7B%22focalTweetId%22%3A%22old%22%2C%22cursor%22%3A%22stale%22%2C%22with_rux_injections%22%3Afalse%7D',
      },
    };
  });

  it('returns null when webRequest permission is missing or no template is captured', async () => {
    granted = false;
    const client = createXGraphqlClient();
    expect(await client.fetchTweetDetail('123')).toBeNull();
    expect(await client.fetchArticle('123')).toBeNull();

    granted = true;
    sessionStore = { graphqlAuth: { authorization: 'Bearer tok', csrf: 'csrf1' } };
    const emptyClient = createXGraphqlClient();
    expect(await emptyClient.fetchTweetDetail('123')).toBeNull();
    expect(await emptyClient.fetchArticle('123')).toBeNull();
  });

  it('patches focalTweetId and strips cursor from the captured TweetDetail template', async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ data: { id: '555' } }), { status: 200 }));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const client = createXGraphqlClient();
    const json = await client.fetchTweetDetail('555');

    expect(json).toEqual({ data: { id: '555' } });
    const reqUrl = new URL(fetchSpy.mock.calls[0][0]);
    expect(JSON.parse(reqUrl.searchParams.get('variables')!)).toEqual({
      focalTweetId: '555',
      with_rux_injections: false,
    });
  });

  it('retries transient 5xx and network failures with backoff and succeeds on recovery', async () => {
    vi.useFakeTimers();
    let calls = 0;
    globalThis.fetch = vi.fn(async () => {
      calls++;
      if (calls === 1) return new Response('err', { status: 503 });
      if (calls === 2) throw new TypeError('network blip');
      return new Response(JSON.stringify({ data: { recovered: true } }), { status: 200 });
    }) as unknown as typeof fetch;

    const client = createXGraphqlClient();
    const promise = client.fetchTweetDetail('123');
    await vi.runAllTimersAsync();

    expect(await promise).toEqual({ data: { recovered: true } });
    expect(calls).toBe(3);
  });

  it('detects GraphQL error envelopes and HTTP 429, throwing GraphqlRateLimitError after retries', async () => {
    vi.useFakeTimers();
    const fetchEnvelope = vi.fn(
      async () => new Response(JSON.stringify({ errors: [{ message: 'Rate limit exceeded' }] }), { status: 200 })
    );
    globalThis.fetch = fetchEnvelope as unknown as typeof fetch;

    const client = createXGraphqlClient();
    const p1 = client.fetchTweetDetail('123');
    const caught1 = p1.catch((e) => e);
    await vi.runAllTimersAsync();
    const err1 = await caught1;
    expect(err1).toBeInstanceOf(GraphqlRateLimitError);
    expect(err1.message).toContain('Rate limit exceeded');
    expect(fetchEnvelope).toHaveBeenCalledTimes(3);

    const fetch429 = vi.fn(async () => new Response('', { status: 429 }));
    globalThis.fetch = fetch429 as unknown as typeof fetch;
    const p2 = client.fetchTweetDetail('123');
    const caught2 = p2.catch((e) => e);
    await vi.runAllTimersAsync();
    const err2 = await caught2;
    expect(err2).toBeInstanceOf(GraphqlRateLimitError);
    expect(err2.message).toContain('429');
    expect(fetch429).toHaveBeenCalledTimes(3);
  });

  it('does not retry permanent 4xx errors', async () => {
    const fetch404 = vi.fn(async () => new Response('', { status: 404 }));
    globalThis.fetch = fetch404 as unknown as typeof fetch;

    const client = createXGraphqlClient();
    await expect(client.fetchTweetDetail('123')).rejects.toThrow('404');
    expect(fetch404).toHaveBeenCalledTimes(1);
  });

  it('skips GraphQL error-envelope detection and retry when retry: false is passed', async () => {
    const payload = { errors: [{ message: 'soft warning' }], data: { partial: true } };
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify(payload), { status: 200 }));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const client = createXGraphqlClient();
    expect(await client.fetchTweetDetail('123', { retry: false })).toEqual(payload);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const fetch500 = vi.fn(async () => new Response('', { status: 500 }));
    globalThis.fetch = fetch500 as unknown as typeof fetch;
    await expect(client.fetchTweetDetail('123', { retry: false })).rejects.toThrow('500');
    expect(fetch500).toHaveBeenCalledTimes(1);
  });

  it('fetches ArticleByTweetId using captured template, or falls back to default query id on api.x.com', async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ data: { article: true } }), { status: 200 }));
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    // No ArticleByTweetId template yet, but TweetDetail is on api.x.com → fallback query id.
    const client = createXGraphqlClient();
    expect(await client.fetchArticle('777')).toEqual({ data: { article: true } });
    const fallbackUrl = new URL(fetchSpy.mock.calls[0][0]);
    expect(fallbackUrl.pathname).toBe('/graphql/bmC5VmRgzWUQZWgha8AHyw/ArticleByTweetId');
    expect(JSON.parse(fallbackUrl.searchParams.get('variables')!)).toEqual({ restId: '777' });

    // With a captured ArticleByTweetId template, prefers it and preserves extra variables.
    sessionStore = {
      graphqlAuth: { authorization: 'Bearer tok', csrf: 'csrf1' },
      graphqlTemplates: {
        ArticleByTweetId:
          'https://api.x.com/graphql/customId/ArticleByTweetId?variables=%7B%22restId%22%3A%220%22%2C%22flag%22%3Atrue%7D',
      },
    };
    const capturedClient = createXGraphqlClient();
    await capturedClient.fetchArticle('888');
    const capturedUrl = new URL(fetchSpy.mock.calls[1][0]);
    expect(capturedUrl.pathname).toBe('/graphql/customId/ArticleByTweetId');
    expect(JSON.parse(capturedUrl.searchParams.get('variables')!)).toEqual({ restId: '888', flag: true });

    // Legacy x.com/i/api/graphql/ TweetDetail without ArticleByTweetId returns null.
    sessionStore = {
      graphqlAuth: { authorization: 'Bearer tok', csrf: 'csrf1' },
      graphqlTemplates: {
        TweetDetail: 'https://x.com/i/api/graphql/tdQ/TweetDetail?variables=%7B%7D',
      },
    };
    const legacyClient = createXGraphqlClient();
    expect(await legacyClient.fetchArticle('999')).toBeNull();
  });
});

describe('x-graphql-client — openFeed', () => {
  beforeEach(() => {
    sessionStore = {
      graphqlAuth: { authorization: 'Bearer tok', csrf: 'csrf1' },
      graphqlTemplates: {
        Bookmarks: 'https://x.com/i/api/graphql/old/Bookmarks?variables=%7B%22cursor%22%3A%22stale%22%7D',
        BookmarkTimeline: 'https://api.x.com/graphql/new/BookmarkTimeline?variables=%7B%22cursor%22%3A%22stale%22%7D',
        UserRepostsTimeline: 'https://api.x.com/graphql/rp/UserRepostsTimeline?variables=%7B%7D',
      },
    };
  });

  it('prefers newest operation name, strips stale template cursor when none given, and yields pages with cursors', async () => {
    const requestedUrls: string[] = [];
    globalThis.fetch = vi.fn(async (url: string) => {
      requestedUrls.push(url);
      if (requestedUrls.length === 1) {
        return new Response(JSON.stringify(timelineJson(['1', '2'], 'cur-2')), { status: 200 });
      }
      return new Response(JSON.stringify(timelineJson(['3'])), { status: 200 });
    }) as unknown as typeof fetch;

    const client = createXGraphqlClient();
    const pages: FeedPage[] = [];
    for await (const page of client.openFeed('bookmarks', 'recent')) pages.push(page);

    expect(pages).toEqual([
      { tweetResults: [{ rest_id: '1' }, { rest_id: '2' }], cursor: 'cur-2' },
      { tweetResults: [{ rest_id: '3' }], cursor: null },
    ]);
    expect(requestedUrls[0]).toContain('/BookmarkTimeline?');
    expect(JSON.parse(new URL(requestedUrls[0]).searchParams.get('variables')!)).toEqual({});
    expect(JSON.parse(new URL(requestedUrls[1]).searchParams.get('variables')!)).toEqual({ cursor: 'cur-2' });
  });

  it('starts from the supplied cursor and paces deep-crawl pages in resume/dateRange modes', async () => {
    vi.useFakeTimers();
    const requestedUrls: string[] = [];
    globalThis.fetch = vi.fn(async (url: string) => {
      requestedUrls.push(url);
      if (requestedUrls.length === 1) {
        return new Response(JSON.stringify(timelineJson(['10'], 'cur-next')), { status: 200 });
      }
      return new Response(JSON.stringify(timelineJson(['20'])), { status: 200 });
    }) as unknown as typeof fetch;

    const client = createXGraphqlClient();
    const iter = client.openFeed('profileReposts', 'resume', 'cur-start')[Symbol.asyncIterator]();

    const first = await iter.next();
    expect(first.value).toEqual({ tweetResults: [{ rest_id: '10' }], cursor: 'cur-next' });
    expect(requestedUrls[0]).toContain('/UserRepostsTimeline?');
    expect(JSON.parse(new URL(requestedUrls[0]).searchParams.get('variables')!)).toEqual({
      cursor: 'cur-start',
    });

    // Second page waits for the deep-crawl politeness delay before fetching.
    const secondPromise = iter.next();
    await vi.advanceTimersByTimeAsync(100);
    expect(requestedUrls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    const second = await secondPromise;
    expect(second.value).toEqual({ tweetResults: [{ rest_id: '20' }], cursor: null });
    expect(requestedUrls).toHaveLength(2);
  });

  it('yields an empty cursor:null sentinel when X terminates pagination with an empty trailing page', async () => {
    let calls = 0;
    globalThis.fetch = vi.fn(async () => {
      calls++;
      if (calls === 1) {
        return new Response(JSON.stringify(timelineJson(['1'], 'cur-2')), { status: 200 });
      }
      // X returns 0 tweets with a trailing bottom cursor at the end of a feed.
      return new Response(JSON.stringify(timelineJson([], 'cur-end')), { status: 200 });
    }) as unknown as typeof fetch;

    const client = createXGraphqlClient();
    const pages: FeedPage[] = [];
    for await (const page of client.openFeed('bookmarks', 'recent')) pages.push(page);

    expect(pages).toEqual([
      { tweetResults: [{ rest_id: '1' }], cursor: 'cur-2' },
      { tweetResults: [], cursor: null },
    ]);
  });

  it('throws GraphqlRateLimitError on HTTP 200 GraphQL error envelopes with no timeline data instead of yielding an exhausted sentinel', async () => {
    let calls = 0;
    globalThis.fetch = vi.fn(async () => {
      calls++;
      if (calls === 1) {
        return new Response(JSON.stringify(timelineJson(['1'], 'cur-2')), { status: 200 });
      }
      return new Response(JSON.stringify({ errors: [{ message: 'Rate limit exceeded' }] }), { status: 200 });
    }) as unknown as typeof fetch;

    const client = createXGraphqlClient();
    const pages: FeedPage[] = [];
    await expect(async () => {
      for await (const page of client.openFeed('bookmarks', 'recent')) pages.push(page);
    }).rejects.toThrow(GraphqlRateLimitError);
    expect(pages).toEqual([{ tweetResults: [{ rest_id: '1' }], cursor: 'cur-2' }]);
  });

  it('continues normally when a valid timeline page also carries partial GraphQL warnings', async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          ...timelineJson(['1']),
          errors: [{ message: 'One unavailable tweet' }],
        }),
        { status: 200 }
      )
    ) as unknown as typeof fetch;

    const client = createXGraphqlClient();
    const pages: FeedPage[] = [];
    for await (const page of client.openFeed('bookmarks', 'recent')) pages.push(page);
    expect(pages).toEqual([{ tweetResults: [{ rest_id: '1' }], cursor: null }]);
  });

  it('yields nothing when access or feed template is unavailable', async () => {
    const client = createXGraphqlClient();
    const pages: FeedPage[] = [];
    for await (const page of client.openFeed('likes', 'recent')) pages.push(page);
    expect(pages).toEqual([]);
  });
});
