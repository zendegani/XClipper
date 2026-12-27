import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/settings';
import { EXPORTED_LEDGER_KEY } from '../src/shared/export-ledger';
import type { GraphqlBatchReadyResponse } from '../src/types/messages';
import {
  GraphqlRateLimitError,
  type FeedPage,
  type GraphqlFeedSource,
  type XGraphqlClient,
} from '../src/background/x-graphql-client';
import { RESUME_CURSOR_KEY } from '../src/shared/storage-keys';

// The run loop with a fake XGraphqlClient (no vi.mock on the client, no shared
// templates mutations) and mocked download sinks.

vi.mock('../src/shared/settings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/shared/settings')>();
  return { ...actual, loadSettings: vi.fn(async () => ({ ...actual.DEFAULT_SETTINGS })) };
});

vi.mock('../src/shared/review-prompt', () => ({ recordExport: async () => {} }));

vi.mock('../src/background/batch-sink', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/background/batch-sink')>();
  return {
    ...actual,
    writeFiles: vi.fn(),
    writeJsonManifest: vi.fn(async () => {}),
    writeCombined: vi.fn(async () => {}),
    downloadZipArchive: vi.fn(async () => {}),
    startFileDownload: vi.fn(async () => ({ downloadId: 1 })),
  };
});

const { startFileDownload, writeFiles } = await import('../src/background/batch-sink');
const { loadSettings } = await import('../src/shared/settings');
const { createGraphqlBatchRoutes, graphqlBatchRoutes, initGraphqlBatch, runGraphqlBatchExport } = await import(
  '../src/background/graphql-batch'
);

function tweet(id: string) {
  return {
    rest_id: id,
    core: { user_results: { result: { legacy: { name: 'Bob', screen_name: 'bob' } } } },
    legacy: { id_str: id, created_at: 'Wed Oct 10 20:19:24 +0000 2018', full_text: `post ${id}`, entities: {} },
  };
}

interface FakeClientSpec {
  access?: boolean;
  readiness?: Partial<GraphqlBatchReadyResponse>;
  feeds?: Partial<Record<GraphqlFeedSource, FeedPage[]>>;
  tweetDetails?: Record<string, unknown | (() => Promise<unknown | null>)>;
  articles?: Record<string, unknown | (() => Promise<unknown | null>)>;
}

function makeFakeClient(spec: FakeClientSpec = {}): XGraphqlClient & {
  openedFeeds: { source: GraphqlFeedSource; fetchMode: string; cursor: string | null | undefined }[];
  fetchedTweetDetails: string[];
  fetchedArticles: string[];
} {
  const openedFeeds: { source: GraphqlFeedSource; fetchMode: string; cursor: string | null | undefined }[] = [];
  const fetchedTweetDetails: string[] = [];
  const fetchedArticles: string[] = [];
  const feeds = spec.feeds ?? { bookmarks: [{ tweetResults: [tweet('1'), tweet('2'), tweet('3')], cursor: null }] };

  return {
    openedFeeds,
    fetchedTweetDetails,
    fetchedArticles,
    requestAccess: async () => spec.access ?? true,
    readiness: async (source) => ({
      feed: spec.readiness?.feed ?? Boolean(feeds[source]),
      tweetDetail: spec.readiness?.tweetDetail ?? true,
      ...(source === 'profile'
        ? { reposts: spec.readiness?.reposts ?? Boolean(feeds.profileReposts) }
        : {}),
    }),
    fetchTweetDetail: async (id) => {
      fetchedTweetDetails.push(id);
      const entry = spec.tweetDetails?.[id];
      if (typeof entry === 'function') return (entry as () => Promise<unknown | null>)();
      if (entry !== undefined) return entry;
      throw new Error('not found');
    },
    fetchArticle: async (id) => {
      fetchedArticles.push(id);
      const entry = spec.articles?.[id];
      if (typeof entry === 'function') return (entry as () => Promise<unknown | null>)();
      return entry ?? null;
    },
    openFeed: (source, fetchMode, cursor) => {
      openedFeeds.push({ source, fetchMode, cursor });
      const pages = feeds[source] ?? [];
      return (async function* () {
        for (const page of pages) yield page;
      })();
    },
  };
}

let store: Record<string, unknown>;
let getPlatformInfo: ReturnType<typeof vi.fn>;

// Writes resolve except the `hangAt`-th (1-based), which never finishes, the
// way a long video download looks to the run. Resolves `started` when it begins.
function hangWrite(hangAt: number): { started: Promise<void>; release: () => void } {
  let release = (): void => {};
  let signal = (): void => {};
  const started = new Promise<void>((r) => (signal = r));
  let calls = 0;
  vi.mocked(writeFiles).mockImplementation(() => {
    if (++calls !== hangAt) return Promise.resolve();
    signal();
    return new Promise<void>((r) => (release = r));
  });
  return { started, release: () => release() };
}

beforeEach(() => {
  store = {};
  getPlatformInfo = vi.fn(async () => ({}));
  const chromeGlobal = (globalThis as unknown as { chrome: Record<string, Record<string, unknown>> }).chrome;
  chromeGlobal.runtime.getPlatformInfo = getPlatformInfo;
  chromeGlobal.storage.local = {
    get: async (key: string) => (key in store ? { [key]: store[key] } : {}),
    set: async (items: Record<string, unknown>) => void Object.assign(store, items),
  };
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.mocked(writeFiles).mockReset();
  vi.mocked(startFileDownload).mockClear();
  vi.mocked(loadSettings).mockReset();
  vi.mocked(loadSettings).mockImplementation(async () => ({ ...DEFAULT_SETTINGS }));
});

describe('runGraphqlBatchExport — long downloads', () => {
  it('keeps calling an extension API while a download runs, and stops when the run ends', async () => {
    const write = hangWrite(1);
    const run = runGraphqlBatchExport({}, makeFakeClient());
    await write.started;

    await vi.advanceTimersByTimeAsync(65_000);
    expect(getPlatformInfo.mock.calls.length).toBeGreaterThanOrEqual(3);

    write.release();
    await run;
    getPlatformInfo.mockClear();
    await vi.advanceTimersByTimeAsync(65_000);
    expect(getPlatformInfo).not.toHaveBeenCalled();
  });
});

function profileTweet(id: string, handle: string, text: string, createdAt: string) {
  return {
    rest_id: id,
    core: { user_results: { result: { legacy: { name: handle, screen_name: handle } } } },
    legacy: { id_str: id, created_at: createdAt, full_text: text, entities: {} },
  };
}

describe('runGraphqlBatchExport — profile reposts', () => {
  const own = profileTweet('own1', 'elonmusk', 'my post', 'Wed Oct 10 20:19:24 +0000 2018');
  const original = profileTweet('orig1', 'alex', 'the original words', 'Wed Jan 01 00:00:00 +0000 2010');
  const repost = {
    rest_id: 'wrap1',
    core: { user_results: { result: { legacy: { name: 'Elon', screen_name: 'elonmusk' } } } },
    legacy: {
      id_str: 'wrap1',
      full_text: 'RT @alex: the original words',
      created_at: 'Wed Nov 10 20:19:24 +0000 2020',
      retweeted_status_result: { result: original },
    },
  };

  beforeEach(() => {
    vi.mocked(writeFiles).mockResolvedValue(undefined);
  });

  function makeProfileClient(withReposts = true) {
    return makeFakeClient({
      feeds: {
        profile: [{ tweetResults: [own], cursor: null }],
        ...(withReposts ? { profileReposts: [{ tweetResults: [repost], cursor: null }] } : {}),
      },
    });
  }

  async function exportProfile(includeReposts: boolean, maxItems = 20, client = makeProfileClient()) {
    vi.mocked(loadSettings).mockResolvedValue({ ...DEFAULT_SETTINGS, includeReposts });
    return runGraphqlBatchExport(
      {
        source: 'profile',
        handle: 'elonmusk',
        expandThreads: false,
        maxItems,
      },
      client
    );
  }

  function written(): string {
    return vi.mocked(writeFiles).mock.calls
      .map(([folder, files]) => {
        const list = files as { path?: string; content?: string }[];
        return list.map((f) => `${folder}/${f.path ?? ''}\n${f.content ?? ''}`).join('\n');
      })
      .join('\n');
  }

  it('saves the original post when Include reposts is on, and prefers the newer repost', async () => {
    const client = makeProfileClient();
    const result = await exportProfile(true, 1, client);
    expect(result?.exported).toBe(1);
    expect(written()).toContain('the original words');
    expect(written()).toContain('Reposted by Elon (@elonmusk) on 2020-11-10.');
    expect(written()).toContain('reposted_by: "elonmusk"');
    expect(written()).toContain('reposted_at: 2020-11-10T20:19:24.000Z');
    expect(written()).toContain('elonmusk-repost-orig1.md');
    expect(written()).not.toContain('RT @');
    expect(written()).not.toContain('my post');
    expect(store[EXPORTED_LEDGER_KEY]).toEqual(['wrap1']);
    expect(client.openedFeeds.some((f) => f.source === 'profileReposts')).toBe(true);

    const again = await exportProfile(true, 1, makeProfileClient());
    expect(again?.skipped).toBe(1);
    expect(again?.exported).toBe(1);
    expect(store[EXPORTED_LEDGER_KEY]).toEqual(['wrap1', 'own1']);
    expect(written().split('elonmusk-repost-orig1.md').length - 1).toBe(1);
  });

  it('saves a repost even when the original post was already exported', async () => {
    store[EXPORTED_LEDGER_KEY] = ['orig1'];
    const result = await exportProfile(true, 1);
    expect(result?.exported).toBe(1);
    expect(result?.skipped).toBe(0);
    expect(store[EXPORTED_LEDGER_KEY]).toEqual(['orig1', 'wrap1']);
  });

  it('does not read the Reposts tab when Include reposts is off', async () => {
    const client = makeProfileClient();
    const result = await exportProfile(false, 20, client);
    expect(result?.exported).toBe(1);
    expect(written()).toContain('my post');
    expect(written()).not.toContain('the original words');
    expect(written()).not.toContain('Reposted by');
    expect(client.openedFeeds.some((f) => f.source === 'profileReposts')).toBe(false);
  });

  it('stops and names the Reposts tab when that request was not captured', async () => {
    const client = makeProfileClient(false);
    const result = await exportProfile(true, 20, client);
    expect(result).toBeNull();
    const status = (await graphqlBatchRoutes.GRAPHQL_BATCH_STATUS!.handle(
      { action: 'GRAPHQL_BATCH_STATUS' },
      {} as chrome.runtime.MessageSender
    )) as { progress: { error?: string } };
    expect(status.progress.error).toContain('x.com/elonmusk/reposts');
    expect(client.openedFeeds).toEqual([]);
  });
});

describe('runGraphqlBatchExport — a run cut off mid-write', () => {
  // The run never finishes (Chrome kills the worker), so only what was saved
  // while it ran survives. Posts whose files landed must be in the ledger; the
  // one still downloading must not be, so the next run redoes it.
  it.each([
    ['Auto Full (threads expanded, written at the end)', true],
    ['Auto Fast (streamed while the feed is read)', false],
  ])('%s saves the posts already on disk', async (_name, expandThreads) => {
    const write = hangWrite(3);
    void runGraphqlBatchExport({ expandThreads }, makeFakeClient());
    await write.started;

    await vi.advanceTimersByTimeAsync(10_000);
    expect(store[EXPORTED_LEDGER_KEY]).toEqual(['1', '2']);
  });
});

describe('runGraphqlBatchExport — x-web BookmarkTimeline + ArticleByTweetId', () => {
  it('fetches full X Article body via client.fetchArticle', async () => {
    const writtenFiles: string[] = [];
    vi.mocked(writeFiles).mockImplementation(async (_folder, files) => {
      for (const f of files) writtenFiles.push(f.content ?? '');
    });

    const stubTweet = {
      rest_id: '777',
      core: { user_results: { result: { core: { name: 'Alice', screen_name: 'alice' } } } },
      details: { created_at_ms: 1783956599000, full_text: 'https://t.co/art' },
      article: {
        article_results: {
          result: { rest_id: '900', title: 'My X Article', preview_text: 'Short preview' },
        },
      },
    };

    const client = makeFakeClient({
      feeds: { bookmarks: [{ tweetResults: [stubTweet], cursor: null }] },
      tweetDetails: {
        '777': {
          data: {
            threaded_conversation_with_injections_v2: {
              instructions: [
                {
                  __typename: 'TimelineAddEntries',
                  entries: [
                    {
                      entry_id: 'tweet-777',
                      content: {
                        __typename: 'TimelineTimelineItem',
                        content: { tweet_results: { result: stubTweet } },
                      },
                    },
                  ],
                },
              ],
            },
          },
        },
      },
      articles: {
        '777': {
          data: {
            tweet_result_by_rest_id: {
              rest_id: '777',
              result: {
                __typename: 'Tweet',
                article: {
                  article_results: {
                    result: {
                      title: 'My X Article',
                      content_state: {
                        blocks: [
                          {
                            type: 'unstyled',
                            text: 'Full article paragraph from ArticleByTweetId',
                            inline_style_ranges: [],
                            entity_ranges: [],
                          },
                        ],
                        entity_map: [],
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    const res = await runGraphqlBatchExport({ source: 'bookmarks', expandThreads: true }, client);
    expect(res?.exported).toBe(1);
    expect(writtenFiles.join('\n')).toContain('Full article paragraph from ArticleByTweetId');
    expect(writtenFiles.join('\n')).not.toContain('Read the full article on X');
    expect(client.fetchedArticles).toEqual(['777']);
  });
});

describe('runGraphqlBatchExport — rate-limit handling & resume cursors', () => {
  beforeEach(() => {
    vi.mocked(writeFiles).mockResolvedValue(undefined);
  });

  it('quarantines incomplete items and stops expanding on GraphqlRateLimitError', async () => {
    const client = makeFakeClient({
      tweetDetails: {
        '1': () => Promise.reject(new GraphqlRateLimitError('429')),
        '2': () => Promise.reject(new GraphqlRateLimitError('429')),
        '3': () => Promise.reject(new GraphqlRateLimitError('429')),
      },
    });

    const res = await runGraphqlBatchExport({ source: 'bookmarks', expandThreads: true }, client);
    expect(res?.exported).toBe(0);
    expect(store[EXPORTED_LEDGER_KEY]).toEqual([]);
    const status = (await graphqlBatchRoutes.GRAPHQL_BATCH_STATUS!.handle(
      { action: 'GRAPHQL_BATCH_STATUS' },
      {} as chrome.runtime.MessageSender
    )) as { progress: { rateLimited?: boolean } };
    expect(status.progress.rateLimited).toBe(true);
  });

  it('advances the Resume cursor only past fully consumed pages', async () => {
    const client = makeFakeClient({
      feeds: {
        bookmarks: [
          { tweetResults: [tweet('1'), tweet('2')], cursor: 'cur-page-2' },
          { tweetResults: [tweet('3'), tweet('4')], cursor: 'cur-page-3' },
        ],
      },
    });

    // maxItems: 3 consumes all of page 1 (2 items) and only half of page 2 (1 of 2 items),
    // so the saved resume frontier must stop at cur-page-2, not cur-page-3.
    const res = await runGraphqlBatchExport(
      { source: 'bookmarks', expandThreads: false, paginate: 'resume', maxItems: 3 },
      client
    );
    expect(res?.exported).toBe(3);
    expect(store[RESUME_CURSOR_KEY]).toEqual({ bookmarks: 'cur-page-2' });
  });
});

describe('initGraphqlBatch — DevTools helpers', () => {
  it('registers xclipperGraphqlBatch, deprecated xclipperFastBatch, and xclipperDumpTweetDetail', async () => {
    vi.mocked(writeFiles).mockResolvedValue(undefined);
    const client = makeFakeClient({
      tweetDetails: { '999': { data: { focal: '999' } } },
    });
    initGraphqlBatch(client);

    const g = globalThis as Record<string, unknown>;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const first = await (g.xclipperGraphqlBatch as () => Promise<{ exported: number } | null>)();
    expect(first?.exported).toBe(3);
    expect(warn).not.toHaveBeenCalled();

    store = {};
    const second = await (g.xclipperFastBatch as () => Promise<{ exported: number } | null>)();
    expect(second?.exported).toBe(3);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('xclipperFastBatch'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('xclipperGraphqlBatch'));
    warn.mockRestore();

    await (g.xclipperDumpTweetDetail as (id: string) => Promise<void>)('999');
    expect(client.fetchedTweetDetails).toContain('999');
    expect(startFileDownload).toHaveBeenCalledWith(
      expect.objectContaining({ filename: 'xclipper-debug/tweetdetail-999.json' })
    );
  });
});

describe('createGraphqlBatchRoutes — injected client', () => {
  it('routes GRAPHQL_BATCH_READY and GRAPHQL_BATCH_START through the injected client', async () => {
    vi.mocked(writeFiles).mockResolvedValue(undefined);
    const client = makeFakeClient({
      readiness: { feed: true, tweetDetail: false, reposts: true },
    });
    const routes = createGraphqlBatchRoutes(client);

    const ready = await routes.GRAPHQL_BATCH_READY!.handle(
      { action: 'GRAPHQL_BATCH_READY', source: 'profile' },
      {} as chrome.runtime.MessageSender
    );
    expect(ready).toEqual({ feed: true, tweetDetail: false, reposts: true });

    const started = routes.GRAPHQL_BATCH_START!.handle(
      { action: 'GRAPHQL_BATCH_START', source: 'bookmarks', expandThreads: false },
      {} as chrome.runtime.MessageSender
    );
    expect(started).toEqual({ success: true });
    await vi.waitFor(() => {
      const status = routes.GRAPHQL_BATCH_STATUS!.handle(
        { action: 'GRAPHQL_BATCH_STATUS' },
        {} as chrome.runtime.MessageSender
      ) as { progress: { status: string; exported: number } };
      expect(status.progress.status).toBe('done');
      expect(status.progress.exported).toBe(3);
    });
    expect(client.openedFeeds).toEqual([{ source: 'bookmarks', fetchMode: 'recent', cursor: null }]);
  });
});
