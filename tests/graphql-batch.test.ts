import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { extractBalanced, stripCommentsPreservingStrings } from './ts-scan';
import type { Document } from '../src/ast/types';
import {
  renderItem,
  type BatchPlan,
  type BatchRunSink,
  type BatchRunSummary,
  type FinalizeMeta,
  type StoredItem,
} from '../src/background/batch-sink';
import {
  createGraphqlBatchRoutes,
  graphqlBatchRoutes,
  initGraphqlBatch,
  runGraphqlBatchExport,
  type OpenBatchRun,
} from '../src/background/graphql-batch';
import {
  GraphqlRateLimitError,
  type FeedPage,
  type GraphqlFeedSource,
  type XGraphqlClient,
} from '../src/background/x-graphql-client';
import { EXPORTED_LEDGER_KEY } from '../src/shared/export-ledger';
import { DEFAULT_SETTINGS, SETTINGS_KEY, type Settings } from '../src/shared/settings';
import { INCOMPLETE_LEDGER_KEY, RESUME_CURSOR_KEY } from '../src/shared/storage-keys';
import type { GraphqlBatchReadyResponse } from '../src/types/messages';

// End-to-end orchestration tests with a fake XGraphqlClient and a fake
// BatchRunSink (openRun) — no vi.mock on any module.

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

interface RecordedRun {
  plan: BatchPlan;
  folder: string;
  written: Document[];
  quarantined: Document[];
  finalizedWith: FinalizeMeta | null;
}

function tweetDetailFor(raw: { rest_id: string }) {
  return {
    data: {
      threaded_conversation_with_injections_v2: {
        instructions: [
          {
            __typename: 'TimelineAddEntries',
            entries: [
              {
                entry_id: `tweet-${raw.rest_id}`,
                content: {
                  __typename: 'TimelineTimelineItem',
                  content: { tweet_results: { result: raw } },
                },
              },
            ],
          },
        ],
      },
    },
  };
}

function makeFakeOpenRun(opts: { onWrite?: (doc: Document, callIndex: number) => Promise<void> } = {}): {
  openRun: OpenBatchRun;
  runs: RecordedRun[];
} {
  const runs: RecordedRun[] = [];
  let writeCall = 0;

  const openRun: OpenBatchRun = (plan, folder): BatchRunSink => {
    const rec: RecordedRun = { plan, folder, written: [], quarantined: [], finalizedWith: null };
    runs.push(rec);
    return {
      async write(doc, writeOpts): Promise<StoredItem> {
        const index = ++writeCall;
        rec.written.push(doc);
        if (opts.onWrite) await opts.onWrite(doc, index);
        return { url: writeOpts?.sourceUrl ?? doc.metadata.sourceUrl, filename: `${doc.metadata.tweetId}.md`, doc };
      },
      async quarantine(doc): Promise<void> {
        rec.quarantined.push(doc);
      },
      async finalize(meta): Promise<BatchRunSummary> {
        rec.finalizedWith = meta;
        return { exported: rec.written.length, incomplete: rec.quarantined.length, folder };
      },
    };
  };

  return { openRun, runs };
}

// A fake run sink whose `hangAt`-th write (1-based) stays pending until
// `release()` is called — modelling a long video download or cut-off worker.
function makeHangingOpenRun(hangAt: number): {
  openRun: OpenBatchRun;
  runs: RecordedRun[];
  started: Promise<void>;
  release: () => void;
} {
  let release = (): void => {};
  let signal = (): void => {};
  const started = new Promise<void>((r) => (signal = r));
  const { openRun, runs } = makeFakeOpenRun({
    onWrite: (_doc, callIndex) => {
      if (callIndex !== hangAt) return Promise.resolve();
      signal();
      return new Promise<void>((r) => (release = r));
    },
  });
  return { openRun, runs, started, release: () => release() };
}

let store: Record<string, unknown>;
let getPlatformInfo: ReturnType<typeof vi.fn>;
let downloads: { filename: string; url: string }[];
let origDownloads: unknown;
let origStorageLocal: unknown;
const origCreateObjectURL = URL.createObjectURL;

function setSettings(partial: Partial<Settings>): void {
  store[SETTINGS_KEY] = { ...DEFAULT_SETTINGS, ...partial };
}

beforeEach(() => {
  store = {};
  downloads = [];
  getPlatformInfo = vi.fn(async () => ({}));
  // @ts-expect-error -- absent in a Chrome MV3 service worker
  URL.createObjectURL = undefined;
  const chromeGlobal = (globalThis as unknown as { chrome: Record<string, Record<string, unknown>> }).chrome;
  origDownloads = chromeGlobal.downloads;
  origStorageLocal = chromeGlobal.storage.local;
  chromeGlobal.runtime.getPlatformInfo = getPlatformInfo;
  chromeGlobal.storage.local = {
    get: (key: string | string[], cb?: (out: Record<string, unknown>) => void) => {
      const out: Record<string, unknown> = {};
      for (const k of Array.isArray(key) ? key : [key]) if (k in store) out[k] = store[k];
      cb?.(out);
      return Promise.resolve(out);
    },
    set: async (items: Record<string, unknown>) => void Object.assign(store, items),
  };
  const changeListeners = new Set<(d: { id: number; state: { current: string } }) => void>();
  chromeGlobal.downloads = {
    download: (opts: { filename: string; url: string }, cb: (id: number) => void) => {
      downloads.push(opts);
      const id = downloads.length;
      cb(id);
      queueMicrotask(() => changeListeners.forEach((l) => l({ id, state: { current: 'complete' } })));
    },
    onChanged: {
      addListener: (fn: (d: { id: number; state: { current: string } }) => void) => changeListeners.add(fn),
      removeListener: (fn: (d: { id: number; state: { current: string } }) => void) => changeListeners.delete(fn),
    },
  };
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
});

afterEach(() => {
  const chromeGlobal = (globalThis as unknown as { chrome: Record<string, Record<string, unknown>> }).chrome;
  chromeGlobal.downloads = origDownloads as Record<string, unknown>;
  chromeGlobal.storage.local = origStorageLocal;
  URL.createObjectURL = origCreateObjectURL;
  vi.useRealTimers();
});

describe('runGraphqlBatchExport — long downloads', () => {
  it('keeps calling an extension API while a download runs, and stops when the run ends', async () => {
    const sink = makeHangingOpenRun(1);
    const run = runGraphqlBatchExport({}, { client: makeFakeClient(), openRun: sink.openRun });
    await sink.started;

    await vi.advanceTimersByTimeAsync(65_000);
    expect(getPlatformInfo.mock.calls.length).toBeGreaterThanOrEqual(3);

    sink.release();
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

  function makeProfileClient(withReposts = true) {
    return makeFakeClient({
      feeds: {
        profile: [{ tweetResults: [own], cursor: null }],
        ...(withReposts ? { profileReposts: [{ tweetResults: [repost], cursor: null }] } : {}),
      },
    });
  }

  async function exportProfile(
    includeReposts: boolean,
    maxItems = 20,
    client = makeProfileClient(),
    sink = makeFakeOpenRun()
  ) {
    setSettings({ includeReposts });
    const result = await runGraphqlBatchExport(
      { source: 'profile', handle: 'elonmusk', expandThreads: false, maxItems },
      { client, openRun: sink.openRun }
    );
    return { result, sink };
  }

  function renderedText(runs: RecordedRun[]): string {
    return runs
      .flatMap((r) =>
        r.written.map((doc) => {
          const out = renderItem(doc, r.plan);
          return `${r.folder}/${out.filename}\n${out.markdown}`;
        })
      )
      .join('\n');
  }

  it('saves the original post when Include reposts is on, and prefers the newer repost', async () => {
    const client = makeProfileClient();
    const sink = makeFakeOpenRun();
    const { result } = await exportProfile(true, 1, client, sink);
    expect(result?.exported).toBe(1);
    const out = renderedText(sink.runs);
    expect(out).toContain('the original words');
    expect(out).toContain('Reposted by Elon (@elonmusk) on 2020-11-10.');
    expect(out).toContain('reposted_by: "elonmusk"');
    expect(out).toContain('reposted_at: 2020-11-10T20:19:24.000Z');
    expect(out).toContain('elonmusk-repost-orig1.md');
    expect(out).not.toContain('RT @');
    expect(out).not.toContain('my post');
    expect(store[EXPORTED_LEDGER_KEY]).toEqual({ bookmarks: [], likes: [], profile: ['wrap1'] });
    expect(client.openedFeeds.some((f) => f.source === 'profileReposts')).toBe(true);

    const { result: again } = await exportProfile(true, 1, makeProfileClient(), sink);
    expect(again?.skipped).toBe(1);
    expect(again?.exported).toBe(1);
    expect(store[EXPORTED_LEDGER_KEY]).toEqual({ bookmarks: [], likes: [], profile: ['wrap1', 'own1'] });
    expect(renderedText(sink.runs).split('elonmusk-repost-orig1.md').length - 1).toBe(1);
  });

  it('saves a repost even when the original post was already exported', async () => {
    store[EXPORTED_LEDGER_KEY] = { bookmarks: [], likes: [], profile: ['orig1'] };
    const { result } = await exportProfile(true, 1);
    expect(result?.exported).toBe(1);
    expect(result?.skipped).toBe(0);
    expect(store[EXPORTED_LEDGER_KEY]).toEqual({ bookmarks: [], likes: [], profile: ['orig1', 'wrap1'] });
  });

  it('does not read the Reposts tab when Include reposts is off', async () => {
    const client = makeProfileClient();
    const { result, sink } = await exportProfile(false, 20, client);
    expect(result?.exported).toBe(1);
    const out = renderedText(sink.runs);
    expect(out).toContain('my post');
    expect(out).not.toContain('the original words');
    expect(out).not.toContain('Reposted by');
    expect(client.openedFeeds.some((f) => f.source === 'profileReposts')).toBe(false);
  });

  it('stops and names the Reposts tab when that request was not captured', async () => {
    const client = makeProfileClient(false);
    const { result, sink } = await exportProfile(true, 20, client);
    expect(result).toBeNull();
    expect(sink.runs).toHaveLength(0);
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
    const sink = makeHangingOpenRun(3);
    void runGraphqlBatchExport({ expandThreads }, { client: makeFakeClient(), openRun: sink.openRun });
    await sink.started;

    await vi.advanceTimersByTimeAsync(10_000);
    expect(store[EXPORTED_LEDGER_KEY]).toEqual({ bookmarks: ['1', '2'], likes: [], profile: [] });
  });
});

describe('runGraphqlBatchExport — x-web BookmarkTimeline + ArticleByTweetId', () => {
  it('fetches full X Article body via client.fetchArticle and writes it to the run sink', async () => {
    const sink = makeFakeOpenRun();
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
      tweetDetails: { '777': tweetDetailFor(stubTweet) },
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

    const res = await runGraphqlBatchExport(
      { source: 'bookmarks', expandThreads: true },
      { client, openRun: sink.openRun }
    );
    expect(res?.exported).toBe(1);
    expect(sink.runs[0].written).toHaveLength(1);
    const md = renderItem(sink.runs[0].written[0], sink.runs[0].plan).markdown;
    expect(md).toContain('Full article paragraph from ArticleByTweetId');
    expect(md).not.toContain('Read the full article on X');
    expect(client.fetchedArticles).toEqual(['777']);
  });
});

describe('runGraphqlBatchExport — rate-limit handling, backlog retry, cancel, and resume cursors', () => {
  it('quarantines incomplete items via the run sink and keeps them out of the exported ledger', async () => {
    const sink = makeFakeOpenRun();
    const client = makeFakeClient({
      tweetDetails: {
        '1': () => Promise.reject(new GraphqlRateLimitError('429')),
        '2': () => Promise.reject(new GraphqlRateLimitError('429')),
        '3': () => Promise.reject(new GraphqlRateLimitError('429')),
      },
    });

    const res = await runGraphqlBatchExport(
      { source: 'bookmarks', expandThreads: true },
      { client, openRun: sink.openRun }
    );
    expect(res?.exported).toBe(0);
    expect(sink.runs[0].written).toHaveLength(0);
    expect(sink.runs[0].quarantined.map((d) => d.metadata.tweetId)).toEqual(['1', '2', '3']);
    expect(store[EXPORTED_LEDGER_KEY]).toEqual({ bookmarks: [], likes: [], profile: [] });
    expect(store[INCOMPLETE_LEDGER_KEY]).toEqual({ bookmarks: ['1', '2', '3'], likes: [], profile: [] });
    const status = (await graphqlBatchRoutes.GRAPHQL_BATCH_STATUS!.handle(
      { action: 'GRAPHQL_BATCH_STATUS' },
      {} as chrome.runtime.MessageSender
    )) as { progress: { rateLimited?: boolean } };
    expect(status.progress.rateLimited).toBe(true);
  });

  it('completes prior incomplete backlog items before fresh feed items and drops permanently gone ids', async () => {
    store[INCOMPLETE_LEDGER_KEY] = { bookmarks: ['prev-1', 'prev-gone'], likes: ['keep-like'], profile: [] };
    const sink = makeFakeOpenRun();
    const prevTweet = tweet('prev-1');
    const client = makeFakeClient({
      feeds: { bookmarks: [{ tweetResults: [tweet('fresh-1')], cursor: null }] },
      tweetDetails: {
        'prev-1': tweetDetailFor(prevTweet),
        'prev-gone': () => Promise.reject(new Error('404 deleted')),
      },
    });

    const res = await runGraphqlBatchExport(
      { source: 'bookmarks', expandThreads: false },
      { client, openRun: sink.openRun }
    );
    expect(res?.exported).toBe(2);
    expect(sink.runs[0].written.map((d) => d.metadata.tweetId)).toEqual(['fresh-1', 'prev-1']);
    expect(store[EXPORTED_LEDGER_KEY]).toEqual({ bookmarks: ['fresh-1', 'prev-1'], likes: [], profile: [] });
    expect(store[INCOMPLETE_LEDGER_KEY]).toEqual({ bookmarks: [], likes: ['keep-like'], profile: [] });
  });

  it('does not save the Resume cursor when a run is cancelled mid-flight', async () => {
    const sink = makeFakeOpenRun();
    const client = makeFakeClient({
      feeds: {
        bookmarks: [
          { tweetResults: [tweet('1'), tweet('2')], cursor: 'cur-page-2' },
          { tweetResults: [tweet('3'), tweet('4')], cursor: 'cur-page-3' },
        ],
      },
      tweetDetails: {
        '1': async () => {
          graphqlBatchRoutes.GRAPHQL_BATCH_CANCEL!.handle(
            { action: 'GRAPHQL_BATCH_CANCEL' },
            {} as chrome.runtime.MessageSender
          );
          throw new Error('404');
        },
      },
    });

    await runGraphqlBatchExport(
      { source: 'bookmarks', expandThreads: true, paginate: 'resume' },
      { client, openRun: sink.openRun }
    );
    expect(store[RESUME_CURSOR_KEY]).toBeUndefined();
    const status = (await graphqlBatchRoutes.GRAPHQL_BATCH_STATUS!.handle(
      { action: 'GRAPHQL_BATCH_STATUS' },
      {} as chrome.runtime.MessageSender
    )) as { progress: { status: string } };
    expect(status.progress.status).toBe('cancelled');
  });

  it('advances the Resume cursor only past fully consumed pages', async () => {
    const sink = makeFakeOpenRun();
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
      { client, openRun: sink.openRun }
    );
    expect(res?.exported).toBe(3);
    expect(store[RESUME_CURSOR_KEY]).toEqual({ bookmarks: 'cur-page-2' });
    const status = (await graphqlBatchRoutes.GRAPHQL_BATCH_STATUS!.handle(
      { action: 'GRAPHQL_BATCH_STATUS' },
      {} as chrome.runtime.MessageSender
    )) as { progress: { exhausted?: boolean } };
    expect(status.progress.exhausted).toBe(false);
  });

  it('tracks bookmarks and likes ledgers independently for the same post', async () => {
    const sink = makeFakeOpenRun();
    const shared = tweet('shared-1');
    const client = makeFakeClient({
      feeds: {
        bookmarks: [{ tweetResults: [shared], cursor: null }],
        likes: [{ tweetResults: [shared], cursor: null }],
      },
    });

    const bm = await runGraphqlBatchExport(
      { source: 'bookmarks', expandThreads: false, paginate: 'recent' },
      { client, openRun: sink.openRun }
    );
    expect(bm?.exported).toBe(1);
    expect(store[EXPORTED_LEDGER_KEY]).toEqual({ bookmarks: ['shared-1'], likes: [], profile: [] });

    const lk = await runGraphqlBatchExport(
      { source: 'likes', expandThreads: false, paginate: 'recent' },
      { client, openRun: sink.openRun }
    );
    expect(lk?.exported).toBe(1);
    expect(lk?.skipped).toBe(0);
    expect(store[EXPORTED_LEDGER_KEY]).toEqual({ bookmarks: ['shared-1'], likes: ['shared-1'], profile: [] });
  });

  it("enforces Catch-up ('recent') stop rule without moving the Backfill cursor", async () => {
    store[EXPORTED_LEDGER_KEY] = { bookmarks: ['2'], likes: [], profile: [] };
    store[RESUME_CURSOR_KEY] = { bookmarks: 'saved-backfill-cursor' };
    const sink = makeFakeOpenRun();
    let pagesFetched = 0;
    const client = makeFakeClient();
    client.openFeed = () =>
      (async function* () {
        pagesFetched++;
        yield { tweetResults: [tweet('1'), tweet('2'), tweet('3')], cursor: 'cur-page-2' };
        pagesFetched++;
        yield { tweetResults: [tweet('4')], cursor: null };
      })();

    const res = await runGraphqlBatchExport(
      { source: 'bookmarks', expandThreads: false, paginate: 'recent' },
      { client, openRun: sink.openRun }
    );
    expect(res?.exported).toBe(1);
    expect(res?.skipped).toBe(1);
    expect(pagesFetched).toBe(1);
    expect(sink.runs[0].written.map((d) => d.metadata.tweetId)).toEqual(['1']);
    expect(store[RESUME_CURSOR_KEY]).toEqual({ bookmarks: 'saved-backfill-cursor' });
    const status = (await graphqlBatchRoutes.GRAPHQL_BATCH_STATUS!.handle(
      { action: 'GRAPHQL_BATCH_STATUS' },
      {} as chrome.runtime.MessageSender
    )) as { progress: { exhausted?: boolean } };
    expect(status.progress.exhausted).toBe(false);
  });

  it("does not prematurely terminate Auto Fast Catch-up when a streamed post repeats across a page boundary", async () => {
    store[EXPORTED_LEDGER_KEY] = { bookmarks: ['prior-1'], likes: [], profile: [] };
    const sink = makeFakeOpenRun();
    const client = makeFakeClient();
    client.openFeed = () =>
      (async function* () {
        yield { tweetResults: [tweet('new-1'), tweet('new-2')], cursor: 'cur-2' };
        // Give Auto Fast's streamed write for new-1/new-2 a microtask turn to settle
        // before page 2 repeats new-2 across the cursor boundary.
        await Promise.resolve();
        await Promise.resolve();
        yield { tweetResults: [tweet('new-2'), tweet('new-3'), tweet('prior-1'), tweet('older-1')], cursor: null };
      })();

    const res = await runGraphqlBatchExport(
      { source: 'bookmarks', expandThreads: false, paginate: 'recent' },
      { client, openRun: sink.openRun }
    );
    expect(res?.exported).toBe(3);
    expect(res?.skipped).toBe(1);
    expect(sink.runs[0].written.map((d) => d.metadata.tweetId)).toEqual(['new-1', 'new-2', 'new-3']);
    expect(store[EXPORTED_LEDGER_KEY]).toEqual({
      bookmarks: ['prior-1', 'new-1', 'new-2', 'new-3'],
      likes: [],
      profile: [],
    });
  });

  it('reports exhausted: true on GraphqlBatchProgress when Backfill reaches the end of all active streams', async () => {
    const sink = makeFakeOpenRun();
    const client = makeFakeClient({
      feeds: {
        bookmarks: [
          { tweetResults: [tweet('1'), tweet('2')], cursor: 'cur-2' },
          { tweetResults: [tweet('3')], cursor: null },
        ],
      },
    });

    const res = await runGraphqlBatchExport(
      { source: 'bookmarks', expandThreads: false, paginate: 'resume' },
      { client, openRun: sink.openRun }
    );
    expect(res?.exported).toBe(3);
    const status = (await graphqlBatchRoutes.GRAPHQL_BATCH_STATUS!.handle(
      { action: 'GRAPHQL_BATCH_STATUS' },
      {} as chrome.runtime.MessageSender
    )) as { progress: { status: string; exhausted?: boolean } };
    expect(status.progress.status).toBe('done');
    expect(status.progress.exhausted).toBe(true);

    // Same finished feed in Catch-up ('recent') mode does NOT flag Backfill exhaustion.
    store = {};
    await runGraphqlBatchExport(
      { source: 'bookmarks', expandThreads: false, paginate: 'recent' },
      { client, openRun: sink.openRun }
    );
    const recentStatus = (await graphqlBatchRoutes.GRAPHQL_BATCH_STATUS!.handle(
      { action: 'GRAPHQL_BATCH_STATUS' },
      {} as chrome.runtime.MessageSender
    )) as { progress: { exhausted?: boolean } };
    expect(recentStatus.progress.exhausted).toBe(false);
  });
});

describe('initGraphqlBatch — DevTools helpers', () => {
  it('registers xclipperGraphqlBatch, deprecated xclipperFastBatch, and xclipperDumpTweetDetail', async () => {
    const sink = makeFakeOpenRun();
    const client = makeFakeClient({
      tweetDetails: { '999': { data: { focal: '999' } } },
    });
    initGraphqlBatch({ client, openRun: sink.openRun });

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
    expect(downloads.some((d) => d.filename === 'xclipper-debug/tweetdetail-999.json')).toBe(true);
  });
});

describe('createGraphqlBatchRoutes — injected client and run sink', () => {
  it('routes GRAPHQL_BATCH_READY and GRAPHQL_BATCH_START through the injected deps', async () => {
    const sink = makeFakeOpenRun();
    const client = makeFakeClient({
      readiness: { feed: true, tweetDetail: false, reposts: true },
    });
    const routes = createGraphqlBatchRoutes({ client, openRun: sink.openRun });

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
    expect(sink.runs[0].written).toHaveLength(3);
    expect(sink.runs[0].finalizedWith?.status).toBe('done');
  });

  it('clears terminal exhausted/rateLimited flags on GRAPHQL_BATCH_DISMISS_NOTICE and re-arms on a new run', async () => {
    const sink = makeFakeOpenRun();
    const client = makeFakeClient({
      feeds: { bookmarks: [{ tweetResults: [tweet('1')], cursor: null }] },
    });
    const routes = createGraphqlBatchRoutes({ client, openRun: sink.openRun });

    await runGraphqlBatchExport(
      { source: 'bookmarks', expandThreads: false, paginate: 'resume' },
      { client, openRun: sink.openRun }
    );
    const beforeDismiss = routes.GRAPHQL_BATCH_STATUS!.handle(
      { action: 'GRAPHQL_BATCH_STATUS' },
      {} as chrome.runtime.MessageSender
    ) as { progress: { status: string; exhausted?: boolean; rateLimited?: boolean } };
    expect(beforeDismiss.progress.exhausted).toBe(true);

    routes.GRAPHQL_BATCH_DISMISS_NOTICE!.handle(
      { action: 'GRAPHQL_BATCH_DISMISS_NOTICE' },
      {} as chrome.runtime.MessageSender
    );
    const afterDismiss = routes.GRAPHQL_BATCH_STATUS!.handle(
      { action: 'GRAPHQL_BATCH_STATUS' },
      {} as chrome.runtime.MessageSender
    ) as { progress: { status: string; exhausted?: boolean; rateLimited?: boolean } };
    expect(afterDismiss.progress.exhausted).toBe(false);
    expect(afterDismiss.progress.rateLimited).toBe(false);

    // A subsequent rate-limited run sets rateLimited again and can also be dismissed.
    store = {};
    const rlClient = makeFakeClient({
      feeds: { bookmarks: [{ tweetResults: [tweet('2')], cursor: null }] },
      tweetDetails: { '2': async () => { throw new GraphqlRateLimitError('429'); } },
    });
    const rlRoutes = createGraphqlBatchRoutes({ client: rlClient, openRun: sink.openRun });
    await runGraphqlBatchExport(
      { source: 'bookmarks', expandThreads: true, paginate: 'recent' },
      { client: rlClient, openRun: sink.openRun }
    );
    const beforeRlDismiss = rlRoutes.GRAPHQL_BATCH_STATUS!.handle(
      { action: 'GRAPHQL_BATCH_STATUS' },
      {} as chrome.runtime.MessageSender
    ) as { progress: { rateLimited?: boolean } };
    expect(beforeRlDismiss.progress.rateLimited).toBe(true);

    rlRoutes.GRAPHQL_BATCH_DISMISS_NOTICE!.handle(
      { action: 'GRAPHQL_BATCH_DISMISS_NOTICE' },
      {} as chrome.runtime.MessageSender
    );
    const afterRlDismiss = rlRoutes.GRAPHQL_BATCH_STATUS!.handle(
      { action: 'GRAPHQL_BATCH_STATUS' },
      {} as chrome.runtime.MessageSender
    ) as { progress: { rateLimited?: boolean; exhausted?: boolean } };
    expect(afterRlDismiss.progress.rateLimited).toBe(false);
    expect(afterRlDismiss.progress.exhausted).toBe(false);
  });

  it('ignores GRAPHQL_BATCH_DISMISS_NOTICE while a run is actively running', async () => {
    const hanging = makeHangingOpenRun(1);
    const client = makeFakeClient({
      feeds: { bookmarks: [{ tweetResults: [tweet('1')], cursor: null }] },
    });
    const routes = createGraphqlBatchRoutes({ client, openRun: hanging.openRun });

    const run = runGraphqlBatchExport(
      { source: 'bookmarks', expandThreads: false, paginate: 'resume' },
      { client, openRun: hanging.openRun }
    );
    await hanging.started;

    const before = routes.GRAPHQL_BATCH_STATUS!.handle(
      { action: 'GRAPHQL_BATCH_STATUS' },
      {} as chrome.runtime.MessageSender
    ) as { progress: { status: string } };
    expect(before.progress.status).toBe('running');

    routes.GRAPHQL_BATCH_DISMISS_NOTICE!.handle(
      { action: 'GRAPHQL_BATCH_DISMISS_NOTICE' },
      {} as chrome.runtime.MessageSender
    );
    const midRun = routes.GRAPHQL_BATCH_STATUS!.handle(
      { action: 'GRAPHQL_BATCH_STATUS' },
      {} as chrome.runtime.MessageSender
    ) as { progress: { status: string } };
    expect(midRun.progress).toBe(before.progress);

    hanging.release();
    await run;
    const afterRun = routes.GRAPHQL_BATCH_STATUS!.handle(
      { action: 'GRAPHQL_BATCH_STATUS' },
      {} as chrome.runtime.MessageSender
    ) as { progress: { exhausted?: boolean } };
    expect(afterRun.progress.exhausted).toBe(true);
  });
});

describe('GraphQL phase localization contract', () => {
  it('maps every running setProgress({ phase }) literal in graphql-batch.ts to a valid locale key in GRAPHQL_PHASE_I18N', () => {
    const bgCode = stripCommentsPreservingStrings(
      readFileSync(resolve(__dirname, '../src/background/graphql-batch.ts'), 'utf8')
    );
    const uiCode = stripCommentsPreservingStrings(
      readFileSync(resolve(__dirname, '../src/popup/batch-engine-ui.ts'), 'utf8')
    );
    const enMessages = JSON.parse(
      readFileSync(resolve(__dirname, '../src/_locales/en/messages.json'), 'utf8')
    ) as Record<string, { message: string }>;

    const TERMINAL_PHASES = new Set(['Done', 'Cancelled', '']);
    const emittedRunningPhases = new Set<string>();
    for (const callMatch of bgCode.matchAll(/\bsetProgress\s*\(/g)) {
      const args = extractBalanced(bgCode, callMatch.index + callMatch[0].length - 1, '(', ')');
      if (!args) continue;
      const objStart = args.indexOf('{');
      if (objStart === -1) continue;
      const objBody = extractBalanced(args, objStart, '{', '}');
      if (!objBody) continue;

      // Scan top-level properties of the setProgress object literal so nested spreads/ternaries never truncate phase.
      let depth = 0;
      let i = 0;
      while (i < objBody.length) {
        const ch = objBody[i];
        if (ch === "'" || ch === '"' || ch === '`') {
          const q = ch;
          i++;
          while (i < objBody.length && objBody[i] !== q) {
            if (objBody[i] === '\\') i++;
            i++;
          }
          i++;
          continue;
        }
        if (ch === '{' || ch === '(' || ch === '[') depth++;
        else if (ch === '}' || ch === ')' || ch === ']') depth--;
        else if (depth === 0 && objBody.slice(i).match(/^phase\s*:/)) {
          const colonIdx = objBody.indexOf(':', i);
          let end = colonIdx + 1;
          let exprDepth = 0;
          while (end < objBody.length) {
            const c = objBody[end];
            if (c === "'" || c === '"' || c === '`') {
              const q = c;
              end++;
              while (end < objBody.length && objBody[end] !== q) {
                if (objBody[end] === '\\') end++;
                end++;
              }
              end++;
              continue;
            }
            if (c === '{' || c === '(' || c === '[') exprDepth++;
            else if (c === '}' || c === ')' || c === ']') exprDepth--;
            else if (exprDepth === 0 && c === ',') break;
            end++;
          }
          const phaseExpr = objBody.slice(colonIdx + 1, end);
          for (const lit of phaseExpr.matchAll(/(['"`])([^'"`]*)\1/g)) {
            if (!TERMINAL_PHASES.has(lit[2])) emittedRunningPhases.add(lit[2]);
          }
          i = end;
          continue;
        }
        i++;
      }
    }
    expect(emittedRunningPhases.size).toBeGreaterThan(0);

    const mapStart = uiCode.match(/\bconst\s+GRAPHQL_PHASE_I18N[\s\S]*?=\s*\{/);
    expect(mapStart).not.toBeNull();
    const mapBody = extractBalanced(uiCode, mapStart!.index! + mapStart![0].length - 1, '{', '}');
    expect(mapBody).not.toBeNull();
    const mappedPhases = new Map<string, string>();
    for (const entry of mapBody!.matchAll(/(['"])([^'"]+)\1\s*:\s*(['"])([^'"]+)\3/g)) {
      mappedPhases.set(entry[2], entry[4]);
    }

    const unmapped = [...emittedRunningPhases].filter((p) => !mappedPhases.has(p));
    expect(unmapped).toEqual([]);

    const stale = [...mappedPhases.keys()].filter((p) => !emittedRunningPhases.has(p));
    expect(stale).toEqual([]);

    const missingLocaleKeys = [...mappedPhases.values()].filter((key) => !(key in enMessages));
    expect(missingLocaleKeys).toEqual([]);
  });
});
