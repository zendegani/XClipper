import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { receiveFullText, resolveFullText } from '../src/background/resolve-full-text';
import { templates } from '../src/background/x-session';

// Without the webRequest grant, each cut-off post is read from its own page in
// one window. The content script there answers with FULL_TEXT_RESULT; here the
// window mocks answer for it.
const chromeMock = (globalThis as unknown as { chrome: Record<string, unknown> }).chrome;
let answers: Record<string, string | undefined>;
let closeOnOpen: boolean;
let removedListeners: ((id: number) => void)[];
const tabsUpdate = vi.fn();
const windowsRemove = vi.fn();

function answerFor(url: string): void {
  if (closeOnOpen) {
    setTimeout(() => removedListeners.forEach((l) => l(5)));
    return;
  }
  const id = url.match(/status\/(\d+)/)![1];
  const value = answers[id];
  setTimeout(() =>
    receiveFullText({
      action: 'FULL_TEXT_RESULT',
      tweetId: id,
      ...(value ? { text: [{ type: 'text', value }] } : {}),
    })
  );
}

beforeEach(() => {
  closeOnOpen = false;
  removedListeners = [];
  tabsUpdate.mockReset().mockImplementation(async (_tabId: number, { url }: { url: string }) => answerFor(url));
  windowsRemove.mockReset().mockResolvedValue(undefined);
  chromeMock.permissions = { contains: async () => false };
  chromeMock.storage = { ...(chromeMock.storage as object), session: { get: async () => ({}), set: async () => {} } };
  chromeMock.tabs = { ...(chromeMock.tabs as object), update: tabsUpdate };
  chromeMock.windows = {
    create: async ({ url }: { url: string }) => {
      answerFor(url);
      return { id: 5, tabs: [{ id: 7 }] };
    },
    remove: windowsRemove,
    onRemoved: {
      addListener: (l: (id: number) => void) => removedListeners.push(l),
      removeListener: (l: (id: number) => void) => {
        removedListeners = removedListeners.filter((x) => x !== l);
      },
    },
  };
});

const posts = [
  { tweetId: '1', handle: 'a' },
  { tweetId: '2', handle: 'a' },
];

describe('resolveFullText from post pages', () => {
  it('reads every post in one window, then closes it', async () => {
    answers = { '1': 'one in full', '2': 'two in full' };
    const { texts } = await resolveFullText({ action: 'RESOLVE_FULL_TEXT', tweetId: '9', posts });
    expect(texts.map(([id]) => id)).toEqual(['1', '2']);
    expect(tabsUpdate).toHaveBeenCalledTimes(1);
    expect(windowsRemove).toHaveBeenCalledWith(5);
  });

  it('passes &original=1 only for posts not flagged translated: true (#206)', async () => {
    const openedUrls: string[] = [];
    const origCreate = (chromeMock.windows as { create: (o: { url: string }) => Promise<unknown> }).create;
    (chromeMock.windows as { create: (o: { url: string }) => Promise<unknown> }).create = async (o) => {
      openedUrls.push(o.url);
      return origCreate(o);
    };
    tabsUpdate.mockImplementation(async (_tabId: number, { url }: { url: string }) => {
      openedUrls.push(url);
      answerFor(url);
    });
    answers = { '1': 'original in full', '2': 'translated in full' };
    await resolveFullText({
      action: 'RESOLVE_FULL_TEXT',
      tweetId: '9',
      posts: [
        { tweetId: '1', handle: 'a' },
        { tweetId: '2', handle: 'a', translated: true },
      ],
    });
    expect(openedUrls).toEqual([
      'https://x.com/a/status/1#xclipper=fulltext&original=1',
      'https://x.com/a/status/2#xclipper=fulltext',
    ]);
  });

  it('stops at the first page that gives no text', async () => {
    answers = { '1': undefined, '2': 'two in full' };
    const { texts } = await resolveFullText({ action: 'RESOLVE_FULL_TEXT', tweetId: '9', posts });
    expect(texts).toEqual([]);
    expect(tabsUpdate).not.toHaveBeenCalled();
    expect(windowsRemove).toHaveBeenCalledWith(5);
  });

  // Without this, closing the window left the export waiting out the timeout.
  it('ends as soon as the user closes the window', async () => {
    closeOnOpen = true;
    const started = Date.now();
    const { texts } = await resolveFullText({ action: 'RESOLVE_FULL_TEXT', tweetId: '9', posts });
    expect(texts).toEqual([]);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(tabsUpdate).not.toHaveBeenCalled();
    expect(windowsRemove).not.toHaveBeenCalled();
    expect(removedListeners).toEqual([]);
  });
});

describe('resolveFullText from TweetDetail (auto-translated #206)', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    delete templates.TweetDetail;
  });

  it('uses Grok translation only for posts flagged translated: true', async () => {
    chromeMock.permissions = { contains: async () => true };
    chromeMock.storage = {
      ...(chromeMock.storage as object),
      session: {
        get: async () => ({
          fastBatchAuth: { authorization: 'Bearer tok', csrf: 'csrf' },
          fastBatchTemplates: {
            TweetDetail:
              'https://api.x.com/graphql/abc/TweetDetail?variables=%7B%22focalTweetId%22%3A%229%22%7D',
          },
        }),
        set: async () => {},
      },
    };
    const tweetDetailPayload = {
      data: {
        threaded_conversation_with_injections_v2: {
          instructions: [
            {
              __typename: 'TimelineAddEntries',
              entries: [
                {
                  content: {
                    __typename: 'TimelineTimelineItem',
                    itemContent: {
                      tweet_results: {
                        result: {
                          rest_id: '1',
                          core: { user_results: { result: { core: { name: 'A', screen_name: 'a' } } } },
                          note_tweet: { note_tweet_results: { result: { text: 'متن اصلی اول' } } },
                          grok_translated_post_with_availability: {
                            is_available: true,
                            data: { translation: 'Translated full text one' },
                          },
                        },
                      },
                    },
                  },
                },
                {
                  content: {
                    __typename: 'TimelineTimelineItem',
                    itemContent: {
                      tweet_results: {
                        result: {
                          rest_id: '2',
                          core: { user_results: { result: { core: { name: 'A', screen_name: 'a' } } } },
                          note_tweet: { note_tweet_results: { result: { text: 'متن اصلی دوم' } } },
                          grok_translated_post_with_availability: {
                            is_available: true,
                            data: { translation: 'Translated full text two' },
                          },
                        },
                      },
                    },
                  },
                },
              ],
            },
          ],
        },
      },
    };
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify(tweetDetailPayload), { status: 200 }));

    const { texts } = await resolveFullText({
      action: 'RESOLVE_FULL_TEXT',
      tweetId: '9',
      posts: [
        { tweetId: '1', handle: 'a', translated: true },
        { tweetId: '2', handle: 'a' },
      ],
    });
    expect(texts).toEqual([
      ['1', [{ type: 'text', value: 'Translated full text one' }]],
      ['2', [{ type: 'text', value: 'متن اصلی دوم' }]],
    ]);
    expect(windowsRemove).not.toHaveBeenCalled();
  });

  it('falls back to fromPostPages when TweetDetail lacks translation for a translated post', async () => {
    chromeMock.permissions = { contains: async () => true };
    chromeMock.storage = {
      ...(chromeMock.storage as object),
      session: {
        get: async () => ({
          fastBatchAuth: { authorization: 'Bearer tok', csrf: 'csrf' },
          fastBatchTemplates: {
            TweetDetail:
              'https://api.x.com/graphql/abc/TweetDetail?variables=%7B%22focalTweetId%22%3A%229%22%7D',
          },
        }),
        set: async () => {},
      },
    };
    const tweetDetailPayload = {
      data: {
        threaded_conversation_with_injections_v2: {
          instructions: [
            {
              __typename: 'TimelineAddEntries',
              entries: [
                {
                  content: {
                    __typename: 'TimelineTimelineItem',
                    itemContent: {
                      tweet_results: {
                        result: {
                          rest_id: '1',
                          core: { user_results: { result: { core: { name: 'A', screen_name: 'a' } } } },
                          note_tweet: { note_tweet_results: { result: { text: 'متن اصلی اول' } } },
                          grok_translated_post_with_availability: { is_available: false },
                        },
                      },
                    },
                  },
                },
                {
                  content: {
                    __typename: 'TimelineTimelineItem',
                    itemContent: {
                      tweet_results: {
                        result: {
                          rest_id: '2',
                          core: { user_results: { result: { core: { name: 'A', screen_name: 'a' } } } },
                          note_tweet: { note_tweet_results: { result: { text: 'متن اصلی دوم' } } },
                        },
                      },
                    },
                  },
                },
              ],
            },
          ],
        },
      },
    };
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify(tweetDetailPayload), { status: 200 }));
    globalThis.fetch = fetchSpy;
    answers = { '1': 'Translated text from DOM page' };

    const { texts } = await resolveFullText({
      action: 'RESOLVE_FULL_TEXT',
      tweetId: '9',
      posts: [
        { tweetId: '1', handle: 'a', translated: true },
        { tweetId: '2', handle: 'a' },
      ],
    });
    expect(texts).toEqual([
      ['2', [{ type: 'text', value: 'متن اصلی دوم' }]],
      ['1', [{ type: 'text', value: 'Translated text from DOM page' }]],
    ]);
    // Post 1 was already seen in the first TweetDetail response without a
    // translation, so it must not be re-fetched via TweetDetail before DOM fallback.
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(windowsRemove).toHaveBeenCalledWith(5);
  });
});
