import { describe, expect, it } from 'vitest';
import type { Document } from '../src/ast/types';
import { expandCollectedItems, expandIncompleteBacklog } from '../src/background/graphql-expand';
import type { CollectedItem } from '../src/background/graphql-feed-planner';
import { GraphqlRateLimitError, type XGraphqlClient } from '../src/background/x-graphql-client';

function tweetDetailResponse(id: string, text: string, opts: { article?: unknown; handle?: string } = {}) {
  const handle = opts.handle ?? 'alice';
  const result = {
    rest_id: id,
    core: { user_results: { result: { legacy: { name: handle, screen_name: handle } } } },
    legacy: { id_str: id, created_at: 'Wed Oct 10 20:19:24 +0000 2024', full_text: text, entities: {} },
    ...(opts.article ? { article: opts.article } : {}),
  };
  return {
    data: {
      threaded_conversation_with_injections_v2: {
        instructions: [
          {
            __typename: 'TimelineAddEntries',
            entries: [
              {
                entry_id: `tweet-${id}`,
                content: {
                  __typename: 'TimelineTimelineItem',
                  content: { tweet_results: { result } },
                },
              },
            ],
          },
        ],
      },
    },
  };
}

function makeDoc(id: string, type: 'tweet' | 'article' = 'tweet', repost?: Document['metadata']['repost']): Document {
  const author = { name: 'Alice', handle: 'alice' };
  const date = '2024-10-10T20:19:24.000Z';
  return {
    version: 1,
    metadata: {
      type,
      sourceUrl: `https://x.com/alice/status/${id}`,
      tweetId: id,
      author,
      date,
      ...(repost ? { repost } : {}),
    },
    body: { type: 'tweet', author, date, tweetId: id, text: [{ type: 'text', value: `root ${id}` }], media: [] },
  };
}

function makeFakeClient(spec: {
  tweetDetails?: Record<string, unknown | (() => Promise<unknown | null>)>;
  articles?: Record<string, unknown | (() => Promise<unknown | null>)>;
}): XGraphqlClient & { fetchedDetails: string[]; fetchedArticles: string[] } {
  const fetchedDetails: string[] = [];
  const fetchedArticles: string[] = [];
  return {
    fetchedDetails,
    fetchedArticles,
    requestAccess: async () => true,
    readiness: async () => ({ feed: true, tweetDetail: true }),
    fetchTweetDetail: async (id) => {
      fetchedDetails.push(id);
      const entry = spec.tweetDetails?.[id];
      if (typeof entry === 'function') return (entry as () => Promise<unknown | null>)();
      if (entry !== undefined) return entry;
      throw new Error('404 not found');
    },
    fetchArticle: async (id) => {
      fetchedArticles.push(id);
      const entry = spec.articles?.[id];
      if (typeof entry === 'function') return (entry as () => Promise<unknown | null>)();
      return entry ?? null;
    },
    openFeed: () =>
      (async function* () {
        // unused in expansion tests
      })(),
  };
}

describe('expandIncompleteBacklog', () => {
  it('completes recoverable ids, records permanently gone ids in gaveUp, and stops on rate limit', async () => {
    const client = makeFakeClient({
      tweetDetails: {
        '1': tweetDetailResponse('1', 'recovered post'),
        '2': () => Promise.reject(new Error('404 deleted')),
        '3': () => Promise.reject(new GraphqlRateLimitError('429')),
        '4': () => Promise.reject(new GraphqlRateLimitError('429')),
        '5': tweetDetailResponse('5', 'never fetched after rate limit'),
      },
    });

    const res = await expandIncompleteBacklog(client, ['1', '2', '3', '4', '5']);
    expect(res.rateLimited).toBe(true);
    expect(res.items.map((i) => ({ id: i.feedId, complete: i.complete }))).toEqual([{ id: '1', complete: true }]);
    expect([...res.gaveUp]).toEqual(['2']);
    expect(client.fetchedDetails).not.toContain('5');
  });

  it('marks an article whose ArticleByTweetId is rate-limited as incomplete and rateLimited', async () => {
    const stubArticle = {
      article_results: {
        result: { rest_id: 'art-10', title: 'Draft', preview_text: 'Preview only' },
      },
    };
    const client = makeFakeClient({
      tweetDetails: { '10': tweetDetailResponse('10', 'https://t.co/art', { article: stubArticle }) },
      articles: { '10': () => Promise.reject(new GraphqlRateLimitError('429')) },
    });

    const res = await expandIncompleteBacklog(client, ['10']);
    expect(res.rateLimited).toBe(true);
    expect(res.items).toHaveLength(1);
    expect(res.items[0].feedId).toBe('10');
    expect(res.items[0].complete).toBe(false);
    expect(client.fetchedArticles).toEqual(['10']);
  });
});

describe('expandCollectedItems', () => {
  it('expands articles before tweets, fetches article bodies and embedded posts, and preserves repost metadata', async () => {
    const stubArticle = {
      article_results: {
        result: { rest_id: 'art-2', title: 'Article Two', preview_text: 'Preview' },
      },
    };
    const articleBodyResponse = {
      data: {
        tweet_result_by_rest_id: {
          rest_id: '2',
          result: {
            __typename: 'Tweet',
            article: {
              article_results: {
                result: {
                  title: 'Article Two',
                  content_state: {
                    blocks: [
                      { type: 'unstyled', text: 'Full body text', inline_style_ranges: [], entity_ranges: [] },
                      {
                        type: 'atomic',
                        text: ' ',
                        inline_style_ranges: [],
                        entity_ranges: [{ key: 0, offset: 0, length: 1 }],
                      },
                    ],
                    entity_map: [{ key: '0', value: { type: 'TWEET', data: { tweetId: 'embed-99' } } }],
                  },
                },
              },
            },
          },
        },
      },
    };

    const client = makeFakeClient({
      tweetDetails: {
        '1': tweetDetailResponse('1', 'expanded tweet 1'),
        '2': tweetDetailResponse('2', 'https://t.co/art2', { article: stubArticle }),
        'embed-99': tweetDetailResponse('embed-99', 'embedded post words', { handle: 'bob' }),
      },
      articles: {
        '2': articleBodyResponse,
      },
    });

    const repostMeta = { name: 'Elon', handle: 'elon', date: '2025-01-01T00:00:00.000Z' };
    const items: CollectedItem[] = [
      { doc: makeDoc('1', 'tweet', repostMeta), needsExpand: true, complete: false, feedId: 'wrap-1' },
      { doc: makeDoc('2', 'article'), needsExpand: true, complete: false, feedId: '2' },
    ];

    const res = await expandCollectedItems(client, items);
    expect(res).toEqual({ expanded: 2, unavailable: 0, pending: 0, rateLimited: false });
    // Article '2' is queued ahead of regular tweet '1'.
    expect(client.fetchedDetails[0]).toBe('2');
    expect(client.fetchedArticles).toEqual(['2']);
    expect(client.fetchedDetails).toContain('embed-99');
    expect(items[0].complete).toBe(true);
    expect(items[0].doc.metadata.repost).toEqual(repostMeta);
    expect(items[1].complete).toBe(true);
    expect(items[1].doc.body.type).toBe('article');
    if (items[1].doc.body.type === 'article') {
      expect(items[1].doc.body.children.some((b) => b.type === 'tweet' && b.tweetId === 'embed-99')).toBe(true);
    }
  });

  it('marks permanently unavailable tweets complete as root-only while leaving rate-limited items pending', async () => {
    const client = makeFakeClient({
      tweetDetails: {
        '1': () => Promise.reject(new Error('deleted')),
        '2': () => Promise.reject(new GraphqlRateLimitError('429')),
      },
    });

    const items: CollectedItem[] = [
      { doc: makeDoc('1'), needsExpand: true, complete: false, feedId: '1' },
      { doc: makeDoc('2'), needsExpand: true, complete: false, feedId: '2' },
    ];

    const res = await expandCollectedItems(client, items);
    expect(res.unavailable).toBe(1);
    expect(res.pending).toBe(1);
    expect(res.rateLimited).toBe(true);
    expect(items[0].complete).toBe(true);
    expect(items[1].complete).toBe(false);
  });

  it('skips all fetches when initialRateLimited is already true', async () => {
    const client = makeFakeClient({ tweetDetails: { '1': tweetDetailResponse('1', 'unused') } });
    const items: CollectedItem[] = [{ doc: makeDoc('1'), needsExpand: true, complete: false, feedId: '1' }];

    const res = await expandCollectedItems(client, items, { initialRateLimited: true });
    expect(client.fetchedDetails).toEqual([]);
    expect(res).toEqual({ expanded: 0, unavailable: 0, pending: 1, rateLimited: true });
    expect(items[0].complete).toBe(false);
  });
});
