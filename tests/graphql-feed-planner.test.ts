import { describe, expect, it } from 'vitest';
import {
  PROFILE_REPOSTS_CURSOR,
  collectFeedPages,
  createFeedMergePlanner,
  planNextCursors,
  resolveStartCursor,
  type FeedFilterConfig,
} from '../src/background/graphql-feed-planner';
import type { FeedPage } from '../src/background/x-graphql-client';

function makeTweet(
  id: string,
  opts: {
    handle?: string;
    name?: string;
    text?: string;
    createdAt?: string;
    replyTo?: string;
    article?: boolean;
  } = {}
) {
  const handle = opts.handle ?? 'alice';
  const name = opts.name ?? 'Alice';
  return {
    rest_id: id,
    core: { user_results: { result: { legacy: { name, screen_name: handle } } } },
    legacy: {
      id_str: id,
      created_at: opts.createdAt ?? 'Wed Oct 10 20:19:24 +0000 2024',
      full_text: opts.text ?? `post ${id}`,
      entities: {},
      ...(opts.replyTo ? { in_reply_to_status_id_str: 'parent-1', in_reply_to_screen_name: opts.replyTo } : {}),
    },
    ...(opts.article
      ? {
          article: {
            article_results: {
              result: { rest_id: `art-${id}`, title: 'Long form', preview_text: 'Preview' },
            },
          },
        }
      : {}),
  };
}

function makeRepost(wrapId: string, createdAt: string, original: unknown, handle = 'alice', name = 'Alice') {
  return {
    rest_id: wrapId,
    core: { user_results: { result: { legacy: { name, screen_name: handle } } } },
    legacy: {
      id_str: wrapId,
      full_text: 'RT @other: ...',
      created_at: createdAt,
      retweeted_status_result: { result: original },
    },
  };
}

function baseFilter(overrides: Partial<FeedFilterConfig> = {}): FeedFilterConfig {
  return {
    repostMode: 'keep',
    fromMs: -Infinity,
    toMs: Infinity,
    expandThreads: false,
    exportedIds: new Set(),
    incompleteIds: new Set(),
    ...overrides,
  };
}

describe('resolveStartCursor', () => {
  const saved = {
    resume: { bookmarks: 'res-bm', profile: 'res-prof', [PROFILE_REPOSTS_CURSOR]: 'res-rt' },
    date: {
      bookmarks: { cursor: 'date-bm', from: '2025-01-01', to: '2025-01-31' },
      [PROFILE_REPOSTS_CURSOR]: { cursor: 'date-rt', from: '2025-01-01', to: '2025-01-31' },
    },
  };

  it('always starts from the top in Recent mode', () => {
    expect(resolveStartCursor('recent', 'bookmarks', saved, { from: '', to: '' })).toBeNull();
  });

  it('uses the saved per-source cursor in Resume mode', () => {
    expect(resolveStartCursor('resume', 'bookmarks', saved, { from: '', to: '' })).toBe('res-bm');
    expect(resolveStartCursor('resume', PROFILE_REPOSTS_CURSOR, saved, { from: '', to: '' })).toBe('res-rt');
    expect(resolveStartCursor('resume', 'likes', saved, { from: '', to: '' })).toBeNull();
  });

  it('uses the Date range cursor only when the window matches', () => {
    expect(resolveStartCursor('dateRange', 'bookmarks', saved, { from: '2025-01-01', to: '2025-01-31' })).toBe(
      'date-bm'
    );
    expect(resolveStartCursor('dateRange', 'bookmarks', saved, { from: '2025-02-01', to: '2025-02-28' })).toBeNull();
  });
});

describe('planNextCursors', () => {
  const saved = {
    resume: { likes: 'old-likes' },
    date: { likes: { cursor: 'old-date', from: '2024-01-01', to: '2024-12-31' } },
  };
  const window = { from: '2025-01-01', to: '2025-01-31' };

  it('returns null in Recent mode or when cancelled', () => {
    expect(planNextCursors('recent', { bookmarks: 'c1' }, saved, window, false)).toBeNull();
    expect(planNextCursors('resume', { bookmarks: 'c1' }, saved, window, true)).toBeNull();
    expect(planNextCursors('dateRange', { bookmarks: 'c1' }, saved, window, true)).toBeNull();
  });

  it('updates Resume cursors for non-null frontiers without mutating saved state', () => {
    const update = planNextCursors(
      'resume',
      { profile: 'cur-p2', [PROFILE_REPOSTS_CURSOR]: 'cur-r2', bookmarks: null },
      saved,
      window,
      false
    );
    expect(update).toEqual({
      kind: 'resume',
      cursors: { likes: 'old-likes', profile: 'cur-p2', [PROFILE_REPOSTS_CURSOR]: 'cur-r2' },
    });
    expect(saved.resume).toEqual({ likes: 'old-likes' });
  });

  it('updates Date range cursors tagged with the window without touching Resume cursors', () => {
    const update = planNextCursors(
      'dateRange',
      { profile: 'cur-d1', [PROFILE_REPOSTS_CURSOR]: null },
      saved,
      window,
      false
    );
    expect(update).toEqual({
      kind: 'dateRange',
      cursors: {
        likes: { cursor: 'old-date', from: '2024-01-01', to: '2024-12-31' },
        profile: { cursor: 'cur-d1', from: '2025-01-01', to: '2025-01-31' },
      },
    });
  });
});

describe('createFeedMergePlanner', () => {
  function runSync(
    pagesByKey: Record<string, FeedPage[]>,
    startCursors: Record<string, string | null>,
    config: FeedFilterConfig & { maxItems: number }
  ) {
    const streams = Object.keys(pagesByKey).map((key) => ({ key, startCursor: startCursors[key] ?? null }));
    const queues = Object.fromEntries(Object.entries(pagesByKey).map(([k, v]) => [k, [...v]]));
    const planner = createFeedMergePlanner(streams, config);
    const errors: unknown[] = [];

    while (!planner.isFull) {
      let need = planner.nextNeed();
      while (need !== null) {
        planner.pushPage(need, queues[need].shift() ?? null);
        need = planner.nextNeed();
      }
      const step = planner.step();
      if (step.error) errors.push(step.error);
      if (step.done) break;
    }
    return { ...planner.result(), errors };
  }

  it('advances a feed frontier only after a page is fully consumed', () => {
    const page1: FeedPage = { tweetResults: [makeTweet('1'), makeTweet('2')], cursor: 'cur-2' };
    const page2: FeedPage = { tweetResults: [makeTweet('3'), makeTweet('4')], cursor: 'cur-3' };

    // 3 items consumes all of page 1 and half of page 2 → frontier stays at cur-2.
    const partial = runSync({ bookmarks: [page1, page2] }, { bookmarks: null }, { ...baseFilter(), maxItems: 3 });
    expect(partial.items.map((i) => i.feedId)).toEqual(['1', '2', '3']);
    expect(partial.frontiers).toEqual({ bookmarks: 'cur-2' });

    // Exactly 2 items finishes page 1 cleanly → frontier advances to cur-2 without needing page 2.
    const exact = runSync({ bookmarks: [page1, page2] }, { bookmarks: null }, { ...baseFilter(), maxItems: 2 });
    expect(exact.items.map((i) => i.feedId)).toEqual(['1', '2']);
    expect(exact.frontiers).toEqual({ bookmarks: 'cur-2' });

    // 1 item leaves page 1 partial → frontier stays at the initial cursor.
    const firstOnly = runSync({ bookmarks: [page1] }, { bookmarks: 'cur-start' }, { ...baseFilter(), maxItems: 1 });
    expect(firstOnly.items.map((i) => i.feedId)).toEqual(['1']);
    expect(firstOnly.frontiers).toEqual({ bookmarks: 'cur-start' });
  });

  it('merges Posts and Reposts newest-first, keeping Posts first on timestamp ties', () => {
    const postOld = makeTweet('p1', { createdAt: 'Wed Oct 10 10:00:00 +0000 2024' });
    const postTie = makeTweet('p2', { createdAt: 'Wed Oct 10 12:00:00 +0000 2024' });
    const origForNewRt = makeTweet('o1', { handle: 'bob', name: 'Bob', createdAt: 'Wed Jan 01 00:00:00 +0000 2020' });
    const origForTieRt = makeTweet('o2', { handle: 'carol', name: 'Carol', createdAt: 'Wed Jan 01 00:00:00 +0000 2020' });
    const rtNewest = makeRepost('rt1', 'Wed Oct 10 14:00:00 +0000 2024', origForNewRt);
    const rtTie = makeRepost('rt2', 'Wed Oct 10 12:00:00 +0000 2024', origForTieRt);

    const res = runSync(
      {
        profile: [{ tweetResults: [postTie, postOld], cursor: 'p-next' }],
        [PROFILE_REPOSTS_CURSOR]: [{ tweetResults: [rtNewest, rtTie], cursor: 'r-next' }],
      },
      { profile: null, [PROFILE_REPOSTS_CURSOR]: null },
      { ...baseFilter({ repostMode: 'unwrap' }), maxItems: 10 }
    );

    expect(res.items.map((i) => i.feedId)).toEqual(['rt1', 'p2', 'rt2', 'p1']);
    expect(res.items[0].doc.metadata.tweetId).toBe('o1');
    expect(res.items[0].doc.metadata.repost).toEqual({
      name: 'Alice',
      handle: 'alice',
      date: '2024-10-10T14:00:00.000Z',
    });
    expect(res.frontiers).toEqual({ profile: 'p-next', [PROFILE_REPOSTS_CURSOR]: 'r-next' });
  });

  it('filters by Date range using repost timestamp for reposts and drops out-of-range items before counting maxItems', () => {
    const inRangePost = makeTweet('p-in', { createdAt: 'Thu Jan 15 12:00:00 +0000 2025' });
    const outRangePost = makeTweet('p-out', { createdAt: 'Wed Dec 01 12:00:00 +0000 2024' });
    const oldOriginal = makeTweet('o-old', { handle: 'bob', createdAt: 'Wed Jan 01 00:00:00 +0000 2020' });
    const inRangeRepost = makeRepost('rt-in', 'Mon Jan 20 15:00:00 +0000 2025', oldOriginal);

    const res = runSync(
      {
        profile: [{ tweetResults: [inRangePost, outRangePost], cursor: 'p2' }],
        [PROFILE_REPOSTS_CURSOR]: [{ tweetResults: [inRangeRepost], cursor: 'r2' }],
      },
      {},
      {
        ...baseFilter({
          repostMode: 'unwrap',
          fromMs: Date.parse('2025-01-01'),
          toMs: Date.parse('2025-01-31') + 86_399_999,
        }),
        maxItems: 2,
      }
    );

    expect(res.items.map((i) => i.feedId)).toEqual(['rt-in', 'p-in']);
  });

  it('skips already-exported ids, drops prior incomplete ids, and classifies needsExpand accurately', () => {
    const standalone = makeTweet('1', { handle: 'alice' });
    const selfReply = makeTweet('2', { handle: 'alice', replyTo: 'alice' });
    const replyToOther = makeTweet('3', { handle: 'alice', replyTo: 'bob' });
    const article = makeTweet('4', { handle: 'alice', article: true });
    const exported = makeTweet('5', { handle: 'alice' });
    const incomplete = makeTweet('6', { handle: 'alice' });

    const res = runSync(
      { bookmarks: [{ tweetResults: [standalone, selfReply, replyToOther, article, exported, incomplete], cursor: null }] },
      {},
      {
        ...baseFilter({
          expandThreads: false,
          exportedIds: new Set(['5']),
          incompleteIds: new Set(['6']),
        }),
        maxItems: 10,
      }
    );

    expect(res.skipped).toBe(1);
    expect(res.items.map((i) => ({ id: i.feedId, expand: i.needsExpand, complete: i.complete }))).toEqual([
      { id: '1', expand: false, complete: true },
      { id: '2', expand: false, complete: true },
      { id: '3', expand: true, complete: false },
      { id: '4', expand: true, complete: false },
    ]);
  });

  it('drops reposts and non-owner posts when repostMode is skip', () => {
    const own = makeTweet('1', { handle: 'Alice' });
    const other = makeTweet('2', { handle: 'bob' });
    const repost = makeRepost('3', 'Wed Oct 10 20:19:24 +0000 2024', other);

    const res = runSync(
      { profile: [{ tweetResults: [own, other, repost], cursor: null }] },
      {},
      { ...baseFilter({ repostMode: 'skip', handle: 'alice' }), maxItems: 10 }
    );

    expect(res.items.map((i) => i.feedId)).toEqual(['1']);
  });

  it('preserves the last non-null frontier when a trailing page carries cursor: null', () => {
    const page1: FeedPage = { tweetResults: [makeTweet('1')], cursor: 'cur-2' };
    const trailingEmpty: FeedPage = { tweetResults: [], cursor: null };

    const res = runSync({ bookmarks: [page1, trailingEmpty] }, { bookmarks: null }, { ...baseFilter(), maxItems: 10 });
    expect(res.items.map((i) => i.feedId)).toEqual(['1']);
    expect(res.frontiers).toEqual({ bookmarks: 'cur-2' });
    expect(res.exhausted).toBe(true);
  });

  it('stops a stream immediately on the first ledgered post in Catch-up mode without reading older items or pages', () => {
    const page1: FeedPage = {
      tweetResults: [makeTweet('10'), makeTweet('9'), makeTweet('8'), makeTweet('7')],
      cursor: 'cur-2',
    };
    const page2: FeedPage = {
      tweetResults: [makeTweet('6')],
      cursor: null,
    };

    const queues = { bookmarks: [page1, page2] };
    const planner = createFeedMergePlanner([{ key: 'bookmarks', startCursor: null }], {
      ...baseFilter({ exportedIds: new Set(['8']), stopOnExported: true }),
      maxItems: 10,
    });

    let fetches = 0;
    while (!planner.isFull) {
      let need = planner.nextNeed();
      while (need !== null) {
        fetches++;
        planner.pushPage(need, queues.bookmarks.shift() ?? null);
        need = planner.nextNeed();
      }
      if (planner.step().done) break;
    }

    const res = planner.result();
    expect(res.items.map((i) => i.feedId)).toEqual(['10', '9']);
    expect(res.skipped).toBe(1);
    expect(fetches).toBe(1); // page 2 was never requested
    expect(res.exhausted).toBe(false);
  });

  it('stops Profile own-posts and Profile reposts streams independently in Catch-up mode', () => {
    const pNew = makeTweet('p-new', { createdAt: 'Wed Oct 10 14:00:00 +0000 2024' });
    const pExported = makeTweet('p-exp', { createdAt: 'Wed Oct 10 12:00:00 +0000 2024' });
    const pOlder = makeTweet('p-old', { createdAt: 'Wed Oct 10 08:00:00 +0000 2024' });
    const pPage2 = makeTweet('p-page2', { createdAt: 'Wed Oct 10 06:00:00 +0000 2024' });

    const orig = (id: string) => makeTweet(id, { handle: 'bob', createdAt: 'Wed Jan 01 00:00:00 +0000 2020' });
    const rtNew1 = makeRepost('rt-new1', 'Wed Oct 10 13:00:00 +0000 2024', orig('o1'));
    const rtNew2 = makeRepost('rt-new2', 'Wed Oct 10 11:00:00 +0000 2024', orig('o2'));
    const rtNewPage2 = makeRepost('rt-new3', 'Wed Oct 10 10:00:00 +0000 2024', orig('o3'));
    const rtExported = makeRepost('rt-exp', 'Wed Oct 10 09:00:00 +0000 2024', orig('o4'));
    const rtOlder = makeRepost('rt-old', 'Wed Oct 10 07:00:00 +0000 2024', orig('o5'));

    const queues: Record<string, FeedPage[]> = {
      profile: [
        { tweetResults: [pNew, pExported, pOlder], cursor: 'p-c2' },
        { tweetResults: [pPage2], cursor: null },
      ],
      [PROFILE_REPOSTS_CURSOR]: [
        { tweetResults: [rtNew1, rtNew2], cursor: 'r-c2' },
        { tweetResults: [rtNewPage2, rtExported, rtOlder], cursor: 'r-c3' },
      ],
    };
    const fetchCounts: Record<string, number> = { profile: 0, [PROFILE_REPOSTS_CURSOR]: 0 };
    const planner = createFeedMergePlanner(
      [
        { key: 'profile', startCursor: null },
        { key: PROFILE_REPOSTS_CURSOR, startCursor: null },
      ],
      {
        ...baseFilter({
          repostMode: 'unwrap',
          exportedIds: new Set(['p-exp', 'rt-exp']),
          stopOnExported: true,
        }),
        maxItems: 20,
      }
    );

    while (!planner.isFull) {
      let need = planner.nextNeed();
      while (need !== null) {
        fetchCounts[need]++;
        planner.pushPage(need, queues[need].shift() ?? null);
        need = planner.nextNeed();
      }
      if (planner.step().done) break;
    }

    const res = planner.result();
    expect(res.items.map((i) => i.feedId)).toEqual(['p-new', 'rt-new1', 'rt-new2', 'rt-new3']);
    expect(res.skipped).toBe(2);
    expect(fetchCounts.profile).toBe(1); // stopped on page 1
    expect(fetchCounts[PROFILE_REPOSTS_CURSOR]).toBe(2); // continued to page 2 independently
  });

  it('deduplicates same-run repeated feed IDs without tripping Catch-up stop', () => {
    const res = runSync(
      {
        bookmarks: [
          { tweetResults: [makeTweet('10'), makeTweet('9')], cursor: 'cur-2' },
          { tweetResults: [makeTweet('9'), makeTweet('8')], cursor: null },
        ],
      },
      {},
      { ...baseFilter({ exportedIds: new Set(['7']), stopOnExported: true }), maxItems: 10 }
    );
    expect(res.items.map((i) => i.feedId)).toEqual(['10', '9', '8']);
    expect(res.skipped).toBe(0);
  });

  it('reports exhausted only when every active stream reaches its end with no further cursor', () => {
    // Reached end with cursor: null and all items consumed → exhausted: true
    const finished = runSync(
      { bookmarks: [{ tweetResults: [makeTweet('1'), makeTweet('2')], cursor: null }] },
      {},
      { ...baseFilter(), maxItems: 10 }
    );
    expect(finished.exhausted).toBe(true);

    // Hit maxItems before finishing the final page → exhausted: false
    const hitCap = runSync(
      { bookmarks: [{ tweetResults: [makeTweet('1'), makeTweet('2')], cursor: null }] },
      {},
      { ...baseFilter(), maxItems: 1 }
    );
    expect(hitCap.exhausted).toBe(false);

    // Stream stopped with a live cursor still present (e.g. maxPages) → exhausted: false
    const liveCursor = runSync(
      { bookmarks: [{ tweetResults: [makeTweet('1')], cursor: 'cur-2' }] },
      {},
      { ...baseFilter(), maxItems: 10 }
    );
    expect(liveCursor.exhausted).toBe(false);

    // Multi-stream: only one stream reaches end → exhausted: false
    const oneDone = runSync(
      {
        profile: [{ tweetResults: [makeTweet('p1', { createdAt: 'Wed Oct 10 12:00:00 +0000 2024' })], cursor: null }],
        [PROFILE_REPOSTS_CURSOR]: [
          {
            tweetResults: [
              makeRepost('rt1', 'Wed Oct 10 11:00:00 +0000 2024', makeTweet('o1', { handle: 'bob' })),
            ],
            cursor: 'r-next',
          },
        ],
      },
      {},
      { ...baseFilter({ repostMode: 'unwrap' }), maxItems: 10 }
    );
    expect(oneDone.exhausted).toBe(false);

    // Multi-stream: both streams reach end with cursor: null → exhausted: true
    const bothDone = runSync(
      {
        profile: [{ tweetResults: [makeTweet('p1', { createdAt: 'Wed Oct 10 12:00:00 +0000 2024' })], cursor: null }],
        [PROFILE_REPOSTS_CURSOR]: [
          {
            tweetResults: [
              makeRepost('rt1', 'Wed Oct 10 11:00:00 +0000 2024', makeTweet('o1', { handle: 'bob' })),
            ],
            cursor: null,
          },
        ],
      },
      {},
      { ...baseFilter({ repostMode: 'unwrap' }), maxItems: 10 }
    );
    expect(bothDone.exhausted).toBe(true);
  });
});

describe('collectFeedPages', () => {
  it('streams items via onItem, stops on cancel, and preserves partial results on feed error', async () => {
    const streamed: string[] = [];
    const feedErrors: string[] = [];
    const planner = createFeedMergePlanner([{ key: 'bookmarks', startCursor: 'c0' }], {
      ...baseFilter(),
      maxItems: 10,
    });

    async function* failingFeed(): AsyncGenerator<FeedPage> {
      yield { tweetResults: [makeTweet('1'), makeTweet('2')], cursor: 'c1' };
      throw new Error('network blip');
    }

    const res = await collectFeedPages(
      planner,
      { bookmarks: failingFeed() },
      {
        onItem: (item) => streamed.push(item.feedId),
        onFeedError: (key) => feedErrors.push(key),
      }
    );

    expect(res.items.map((i) => i.feedId)).toEqual(['1', '2']);
    expect(streamed).toEqual(['1', '2']);
    expect(feedErrors).toEqual(['bookmarks']);
    expect(res.frontiers).toEqual({ bookmarks: 'c1' });
    expect(res.exhausted).toBe(false);
  });

  it('does not mark exhausted when a feed errors on its very first page', async () => {
    const planner = createFeedMergePlanner([{ key: 'bookmarks', startCursor: null }], {
      ...baseFilter(),
      maxItems: 10,
    });
    // biome-ignore lint/correctness/useYield: intentional immediate-throw async iterable stub
    async function* immediateError(): AsyncGenerator<FeedPage> {
      throw new Error('429');
    }
    const res = await collectFeedPages(planner, { bookmarks: immediateError() });
    expect(res.exhausted).toBe(false);
  });

  it('does not mark exhausted when a feed exits early with zero yielded pages or no iterator', async () => {
    const emptyPlanner = createFeedMergePlanner([{ key: 'bookmarks', startCursor: null }], {
      ...baseFilter(),
      maxItems: 10,
    });
    async function* exitedEarly(): AsyncGenerator<FeedPage> {
      // e.g. openFeed returned early on !hasAccess() or !feedTemplate()
    }
    expect((await collectFeedPages(emptyPlanner, { bookmarks: exitedEarly() })).exhausted).toBe(false);

    const missingPlanner = createFeedMergePlanner([{ key: 'bookmarks', startCursor: null }], {
      ...baseFilter(),
      maxItems: 10,
    });
    expect((await collectFeedPages(missingPlanner, {})).exhausted).toBe(false);
  });

  it('does not step or stream an item when cancelled while awaiting a page fetch', async () => {
    let cancelled = false;
    const streamed: string[] = [];
    const planner = createFeedMergePlanner([{ key: 'bookmarks', startCursor: null }], {
      ...baseFilter(),
      maxItems: 10,
    });

    async function* slowFeed(): AsyncGenerator<FeedPage> {
      await Promise.resolve();
      cancelled = true;
      yield { tweetResults: [makeTweet('1')], cursor: 'c1' };
    }

    const res = await collectFeedPages(
      planner,
      { bookmarks: slowFeed() },
      {
        isCancelled: () => cancelled,
        onItem: (item) => streamed.push(item.feedId),
      }
    );

    expect(res.items).toEqual([]);
    expect(streamed).toEqual([]);
  });
});
