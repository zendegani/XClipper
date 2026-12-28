import { describe, it, expect, vi } from 'vitest';
import {
  FULL_TEXT_BG_TIMEOUT_MS,
  FULL_TEXT_TAB_WAIT_MS,
  filterValidFullTextPosts,
  resolveFullTextPayloads,
  type FullTextPost,
} from '../src/shared/full-text-resolver';

function tweetResult(
  id: string,
  text: string,
  opts: {
    handle?: string;
    noteText?: string;
    translation?: string;
    translationAvailable?: boolean;
    quoted?: unknown;
  } = {}
) {
  return {
    rest_id: id,
    core: {
      user_results: {
        result: { core: { name: opts.handle ?? 'Alice', screen_name: opts.handle ?? 'alice' } },
      },
    },
    legacy: { id_str: id, full_text: text, entities: {} },
    ...(opts.noteText
      ? { note_tweet: { note_tweet_results: { result: { text: opts.noteText } } } }
      : {}),
    ...(opts.translation !== undefined || opts.translationAvailable !== undefined
      ? {
          grok_translated_post_with_availability:
            opts.translationAvailable === false
              ? { is_available: false }
              : { is_available: true, data: { translation: opts.translation } },
        }
      : {}),
    ...(opts.quoted ? { quoted_status_result: { result: opts.quoted } } : {}),
  };
}

function conversationPayload(results: unknown[]) {
  return {
    data: {
      threaded_conversation_with_injections_v2: {
        instructions: [
          {
            __typename: 'TimelineAddEntries',
            entries: results.map((result) => ({
              content: {
                __typename: 'TimelineTimelineItem',
                itemContent: { tweet_results: { result } },
              },
            })),
          },
        ],
      },
    },
  };
}

function singleResultPayload(result: unknown) {
  return { data: { tweet_result_by_rest_id: { result } } };
}

describe('full-text-resolver', () => {
  it('derives the helper-tab wait budget strictly below the background timeout', () => {
    expect(FULL_TEXT_BG_TIMEOUT_MS).toBeGreaterThan(0);
    expect(FULL_TEXT_TAB_WAIT_MS).toBeGreaterThan(0);
    expect(FULL_TEXT_TAB_WAIT_MS).toBeLessThan(FULL_TEXT_BG_TIMEOUT_MS);
  });

  it('filters out posts with invalid ids or handles before fetching', async () => {
    const posts: FullTextPost[] = [
      { tweetId: '101', handle: 'alice_1' },
      { tweetId: 'not-numeric', handle: 'alice' },
      { tweetId: '102', handle: '../evil' },
      { tweetId: '', handle: 'bob' },
      { tweetId: '103', handle: '' },
    ];
    expect(filterValidFullTextPosts(posts)).toEqual([{ tweetId: '101', handle: 'alice_1' }]);

    const fetchPayload = vi.fn(async () => singleResultPayload(tweetResult('101', 'full')));
    const texts = await resolveFullTextPayloads({ posts, fetchPayload });
    expect([...texts.keys()]).toEqual(['101']);
    expect(fetchPayload).toHaveBeenCalledTimes(1);
    expect(fetchPayload).toHaveBeenCalledWith('101');
  });

  it('returns empty without fetching when no valid posts remain', async () => {
    const fetchPayload = vi.fn();
    const texts = await resolveFullTextPayloads({
      focalTweetId: '999',
      posts: [{ tweetId: 'bad', handle: 'alice' }],
      fetchPayload,
    });
    expect(texts.size).toBe(0);
    expect(fetchPayload).not.toHaveBeenCalled();
  });

  it('fetches the requested post first and stops when it satisfies every wanted post', async () => {
    const fetchPayload = vi.fn(async () =>
      conversationPayload([
        tweetResult('1', 'short', { noteText: 'full one' }),
        tweetResult('2', 'short', { noteText: 'full two' }),
      ])
    );

    const texts = await resolveFullTextPayloads({
      focalTweetId: '9',
      posts: [
        { tweetId: '1', handle: 'alice' },
        { tweetId: '2', handle: 'alice' },
      ],
      fetchPayload,
    });

    expect(fetchPayload).toHaveBeenCalledTimes(1);
    expect(fetchPayload).toHaveBeenCalledWith('9');
    expect(texts.get('1')).toEqual([{ type: 'text', value: 'full one' }]);
    expect(texts.get('2')).toEqual([{ type: 'text', value: 'full two' }]);
  });

  it('aborts immediately when the requested post fetch returns null', async () => {
    const fetchPayload = vi.fn(async () => null);

    const texts = await resolveFullTextPayloads({
      focalTweetId: '9',
      posts: [
        { tweetId: '1', handle: 'alice' },
        { tweetId: '2', handle: 'bob' },
      ],
      fetchPayload,
    });

    expect(texts.size).toBe(0);
    expect(fetchPayload).toHaveBeenCalledTimes(1);
    expect(fetchPayload).toHaveBeenCalledWith('9');
  });

  it('fetches remaining missing posts after focal, skipping seen posts and surviving individual nulls', async () => {
    const focalPayloads = [
      conversationPayload([
        tweetResult('111', 'preview', { noteText: 'متن فارسی کامل', translation: 'English 111' }),
        tweetResult('112', 'preview', { noteText: 'متن دوم', translation: 'Full English 112' }),
        tweetResult('113', 'preview', { noteText: 'متن سوم', translationAvailable: false }),
      ]),
      // Duplicate stub without Grok data must not overwrite 112's resolved translation.
      singleResultPayload(tweetResult('112', 'preview', { noteText: 'متن دوم خیلی طولانی‌تر از ترجمه انگلیسی' })),
    ];
    const fetchPayload = vi.fn(async (id: string) => {
      if (id === '100') return focalPayloads;
      if (id === '115') return null;
      if (id === '114') return singleResultPayload(tweetResult('114', 'short', { noteText: 'Separate post full text' }));
      return null;
    });

    const texts = await resolveFullTextPayloads({
      focalTweetId: '100',
      posts: [
        { tweetId: '111', handle: 'alice' },
        { tweetId: '112', handle: 'alice', translated: true },
        { tweetId: '113', handle: 'alice', translated: true },
        { tweetId: '115', handle: 'carol' },
        { tweetId: '114', handle: 'bob' },
      ],
      fetchPayload,
    });

    // Original wins for untranslated 111 even though Grok translation is present.
    expect(texts.get('111')).toEqual([{ type: 'text', value: 'متن فارسی کامل' }]);
    // Grok translation wins for translated 112 even though duplicate note_tweet is longer.
    expect(texts.get('112')).toEqual([{ type: 'text', value: 'Full English 112' }]);
    // 113 was seen in focal without available translation: left out and not re-fetched.
    expect(texts.has('113')).toBe(false);
    expect(texts.has('115')).toBe(false);
    // 115 returning null did not block fetching 114.
    expect(texts.get('114')).toEqual([{ type: 'text', value: 'Separate post full text' }]);
    expect(fetchPayload.mock.calls.map(([id]) => id)).toEqual(['100', '115', '114']);
  });

  it('picks the longest text for non-translated posts and does not mark nested quote stubs as seen', async () => {
    const fetchPayload = vi.fn(async (id: string) => {
      if (id === '100') {
        return conversationPayload([
          tweetResult('10', 'short preview', {
            quoted: tweetResult('20', 'quoted preview', { translationAvailable: false }),
          }),
          tweetResult('10', 'short', { noteText: 'much longer full text for ten' }),
        ]);
      }
      if (id === '20') {
        return singleResultPayload(
          tweetResult('20', 'quoted preview', { translation: 'Full translated quote' })
        );
      }
      return null;
    });

    const texts = await resolveFullTextPayloads({
      focalTweetId: '100',
      posts: [
        { tweetId: '10', handle: 'alice' },
        { tweetId: '20', handle: 'bob', translated: true },
      ],
      fetchPayload,
    });

    expect(texts.get('10')).toEqual([{ type: 'text', value: 'much longer full text for ten' }]);
    expect(texts.get('20')).toEqual([{ type: 'text', value: 'Full translated quote' }]);
    expect(fetchPayload.mock.calls.map(([id]) => id)).toEqual(['100', '20']);
  });

  it('stops fetching on error while preserving already-collected texts', async () => {
    const boom = new Error('rate limited');
    const onError = vi.fn();
    const fetchPayload = vi.fn(async (id: string) => {
      if (id === '100') return singleResultPayload(tweetResult('1', 'full one'));
      throw boom;
    });

    const texts = await resolveFullTextPayloads({
      focalTweetId: '100',
      posts: [
        { tweetId: '1', handle: 'alice' },
        { tweetId: '2', handle: 'bob' },
        { tweetId: '3', handle: 'carol' },
      ],
      fetchPayload,
      onError,
    });

    expect(texts.get('1')).toEqual([{ type: 'text', value: 'full one' }]);
    expect(texts.has('2')).toBe(false);
    expect(texts.has('3')).toBe(false);
    expect(onError).toHaveBeenCalledWith(boom);
    expect(fetchPayload.mock.calls.map(([id]) => id)).toEqual(['100', '2']);
  });
});
