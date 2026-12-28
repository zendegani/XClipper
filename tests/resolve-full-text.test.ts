import { describe, it, expect, beforeEach, vi } from 'vitest';
import { receiveFullText, resolveFullText } from '../src/background/resolve-full-text';

// Without GraphQL TweetDetail access, each cut-off post is read from its own
// page in one window. The content script there answers with FULL_TEXT_RESULT;
// here the window mocks answer for it.
const chromeMock = (globalThis as unknown as { chrome: Record<string, unknown> }).chrome;
let answers: Record<string, string | undefined>;
let closeOnOpen: boolean;
let removedListeners: ((id: number) => void)[];
const tabsUpdate = vi.fn();
const windowsRemove = vi.fn();

const noGraphqlClient = { fetchTweetDetail: async () => null };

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
    const { texts } = await resolveFullText({ action: 'RESOLVE_FULL_TEXT', tweetId: '9', posts }, noGraphqlClient);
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
    await resolveFullText(
      {
        action: 'RESOLVE_FULL_TEXT',
        tweetId: '9',
        posts: [
          { tweetId: '1', handle: 'a' },
          { tweetId: '2', handle: 'a', translated: true },
        ],
      },
      noGraphqlClient
    );
    expect(openedUrls).toEqual([
      'https://x.com/a/status/1#xclipper=fulltext&original=1',
      'https://x.com/a/status/2#xclipper=fulltext',
    ]);
  });

  it('stops at the first page that gives no text', async () => {
    answers = { '1': undefined, '2': 'two in full' };
    const { texts } = await resolveFullText({ action: 'RESOLVE_FULL_TEXT', tweetId: '9', posts }, noGraphqlClient);
    expect(texts).toEqual([]);
    expect(tabsUpdate).not.toHaveBeenCalled();
    expect(windowsRemove).toHaveBeenCalledWith(5);
  });

  // Without this, closing the window left the export waiting out the timeout.
  it('ends as soon as the user closes the window', async () => {
    closeOnOpen = true;
    const started = Date.now();
    const { texts } = await resolveFullText({ action: 'RESOLVE_FULL_TEXT', tweetId: '9', posts }, noGraphqlClient);
    expect(texts).toEqual([]);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(tabsUpdate).not.toHaveBeenCalled();
    expect(windowsRemove).not.toHaveBeenCalled();
    expect(removedListeners).toEqual([]);
  });

  it('drops posts with invalid ids or handles before opening any window or calling TweetDetail', async () => {
    const fetchTweetDetail = vi.fn(async () => null);
    const { texts } = await resolveFullText(
      {
        action: 'RESOLVE_FULL_TEXT',
        tweetId: '9',
        posts: [
          { tweetId: 'abc', handle: 'a' },
          { tweetId: '1', handle: '../evil' },
        ],
      },
      { fetchTweetDetail }
    );
    expect(texts).toEqual([]);
    expect(fetchTweetDetail).not.toHaveBeenCalled();
    expect(windowsRemove).not.toHaveBeenCalled();
  });
});

describe('resolveFullText TweetDetail adapter and post-page fallback', () => {
  const tweetDetailPayload = (
    items: { id: string; text: string; translation?: string; translationAvailable?: boolean }[]
  ) => ({
    data: {
      threaded_conversation_with_injections_v2: {
        instructions: [
          {
            __typename: 'TimelineAddEntries',
            entries: items.map((item) => ({
              content: {
                __typename: 'TimelineTimelineItem',
                itemContent: {
                  tweet_results: {
                    result: {
                      rest_id: item.id,
                      core: { user_results: { result: { core: { name: 'A', screen_name: 'a' } } } },
                      note_tweet: { note_tweet_results: { result: { text: item.text } } },
                      ...(item.translation !== undefined || item.translationAvailable !== undefined
                        ? {
                            grok_translated_post_with_availability:
                              item.translationAvailable === false
                                ? { is_available: false }
                                : { is_available: true, data: { translation: item.translation } },
                          }
                        : {}),
                    },
                  },
                },
              },
            })),
          },
        ],
      },
    },
  });

  it('resolves via TweetDetail without opening a post-page window', async () => {
    const fetchTweetDetail = vi.fn(async () =>
      tweetDetailPayload([
        { id: '1', text: 'متن اصلی اول', translation: 'Translated full text one' },
        { id: '2', text: 'متن اصلی دوم', translation: 'Translated full text two' },
      ])
    );

    const { texts } = await resolveFullText(
      {
        action: 'RESOLVE_FULL_TEXT',
        tweetId: '9',
        posts: [
          { tweetId: '1', handle: 'a', translated: true },
          { tweetId: '2', handle: 'a' },
        ],
      },
      { fetchTweetDetail }
    );
    expect(texts).toEqual([
      ['1', [{ type: 'text', value: 'Translated full text one' }]],
      ['2', [{ type: 'text', value: 'متن اصلی دوم' }]],
    ]);
    expect(fetchTweetDetail).toHaveBeenCalledWith('9');
    expect(windowsRemove).not.toHaveBeenCalled();
  });

  it('falls back to post pages only for posts left unresolved by TweetDetail', async () => {
    const fetchTweetDetail = vi.fn(async () =>
      tweetDetailPayload([
        { id: '1', text: 'متن اصلی اول', translationAvailable: false },
        { id: '2', text: 'متن اصلی دوم' },
      ])
    );
    answers = { '1': 'Translated text from DOM page' };

    const { texts } = await resolveFullText(
      {
        action: 'RESOLVE_FULL_TEXT',
        tweetId: '9',
        posts: [
          { tweetId: '1', handle: 'a', translated: true },
          { tweetId: '2', handle: 'a' },
        ],
      },
      { fetchTweetDetail }
    );
    expect(texts).toEqual([
      ['2', [{ type: 'text', value: 'متن اصلی دوم' }]],
      ['1', [{ type: 'text', value: 'Translated text from DOM page' }]],
    ]);
    expect(fetchTweetDetail).toHaveBeenCalledTimes(1);
    expect(windowsRemove).toHaveBeenCalledWith(5);
  });

  it('keeps partial TweetDetail results and falls back to post pages when TweetDetail throws', async () => {
    const fetchTweetDetail = vi.fn(async (id: string) => {
      if (id === '9') return tweetDetailPayload([{ id: '1', text: 'One from TweetDetail' }]);
      throw new Error('HTTP 429');
    });
    answers = { '2': 'Two from DOM page' };

    const { texts } = await resolveFullText(
      { action: 'RESOLVE_FULL_TEXT', tweetId: '9', posts },
      { fetchTweetDetail }
    );
    expect(texts).toEqual([
      ['1', [{ type: 'text', value: 'One from TweetDetail' }]],
      ['2', [{ type: 'text', value: 'Two from DOM page' }]],
    ]);
    expect(windowsRemove).toHaveBeenCalledWith(5);
  });
});
