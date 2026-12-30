import { describe, expect, it } from 'vitest';
import type { Document, TweetNode } from '../src/ast/types';
import { walkDocument } from '../src/ast/walk';

const author = { name: 'Example', handle: 'example' };
const date = '2026-01-01T00:00:00.000Z';

function tweet(tweetId: string, quotedTweet?: TweetNode): TweetNode {
  return {
    type: 'tweet',
    author,
    date,
    tweetId,
    text: [],
    media: [],
    ...(quotedTweet ? { quotedTweet } : {}),
  };
}

function doc(body: Document['body'], context?: TweetNode[]): Document {
  return {
    version: 1,
    metadata: {
      type: body.type,
      sourceUrl: 'https://x.com/example/status/1',
      tweetId: '1',
      author,
      date,
    },
    ...(context ? { context } : {}),
    body,
  };
}

describe('walkDocument()', () => {
  it('visits reply-context tweets and their quotes oldest-first before the body', () => {
    const seen: string[] = [];
    const d = doc(
      tweet('4', tweet('5', tweet('6'))),
      [tweet('1', tweet('2')), tweet('3')]
    );

    walkDocument(d, { tweet: (t) => seen.push(t.tweetId) });

    expect(seen).toEqual(['1', '2', '3', '4', '5', '6']);
  });

  it('visits thread tweets and recursive quoted tweets in order', () => {
    const seen: string[] = [];
    const d = doc(
      {
        type: 'thread',
        tweets: [tweet('2', tweet('3')), tweet('4')],
      },
      [tweet('1')]
    );

    walkDocument(d, { tweet: (t) => seen.push(t.tweetId) });

    expect(seen).toEqual(['1', '2', '3', '4']);
  });

  it('traverses article container blocks and dispatches tweet, image, and video nodes in order', () => {
    const events: string[] = [];
    const d = doc(
      {
        type: 'article',
        children: [
          { type: 'paragraph', children: [{ type: 'text', value: 'intro' }] },
          { type: 'image', url: 'https://pbs.twimg.com/media/a.jpg' },
          {
            type: 'blockquote',
            children: [
              { type: 'video', sourceUrl: 'https://video.twimg.com/a.mp4' },
              tweet('2', tweet('3')),
            ],
          },
          {
            type: 'list',
            ordered: false,
            children: [
              {
                type: 'listItem',
                children: [
                  { type: 'image', url: 'https://pbs.twimg.com/media/b.jpg' },
                  {
                    type: 'thread',
                    tweets: [tweet('4')],
                  },
                ],
              },
            ],
          },
          {
            type: 'article',
            children: [
              { type: 'video', sourceUrl: 'https://video.twimg.com/b.mp4' },
            ],
          },
          { type: 'thematicBreak' },
        ],
      },
      [tweet('1')]
    );

    walkDocument(d, {
      tweet: (t) => events.push(`tweet:${t.tweetId}`),
      image: (img) => events.push(`image:${img.url}`),
      video: (vid) => events.push(`video:${vid.sourceUrl}`),
    });

    expect(events).toEqual([
      'tweet:1',
      'image:https://pbs.twimg.com/media/a.jpg',
      'video:https://video.twimg.com/a.mp4',
      'tweet:2',
      'tweet:3',
      'image:https://pbs.twimg.com/media/b.jpg',
      'tweet:4',
      'video:https://video.twimg.com/b.mp4',
    ]);
  });
});
