import { describe, it, expect, vi } from 'vitest';
import type { Document, MediaItem, TweetNode } from '../src/ast/types';
import { resolveLocalVideo, videoAttachments } from '../src/shared/local-video';

const POSTER = 'https://pbs.twimg.com/amplify_video_thumb/2076673758748639232/img/YpAYEsLVDS7JMxGE.jpg';
const MP4 = 'https://video.twimg.com/amplify_video/2076673758748639232/vid/avc1/1280x720/x1MQ3cIsSkCfu1P1.mp4';
const HIDDEN_POSTER = 'https://pbs.twimg.com/amplify_video_thumb/999/img/HiddenPoster.jpg';
const HIDDEN_MP4 = 'https://video.twimg.com/amplify_video/999/vid/avc1/1280x720/HiddenClip.mp4';
const TAIL_POSTER = 'https://pbs.twimg.com/amplify_video_thumb/444/img/TailPoster.jpg';
const TAIL_MP4 = 'https://video.twimg.com/amplify_video/444/vid/avc1/1280x720/TailClip.mp4';

function makeTweet(tweetId: string, media: MediaItem[] = [], quotedTweet?: TweetNode): TweetNode {
  return {
    type: 'tweet',
    tweetId,
    author: { name: `User ${tweetId}`, handle: `u${tweetId}` },
    date: '2026-06-28T18:03:20.000Z',
    text: [{ type: 'text', value: `post ${tweetId}` }],
    media,
    ...(quotedTweet ? { quotedTweet } : {}),
  };
}

function replyDoc(context: TweetNode[]): Document {
  return {
    version: 1,
    metadata: {
      type: 'tweet',
      sourceUrl: 'https://x.com/reply/status/999',
      tweetId: '999',
      author: { name: 'Reply', handle: 'reply' },
      date: '2026-06-28T18:03:20.000Z',
    },
    context,
    body: makeTweet('999'),
  };
}

// An X Article whose body holds one video — the shape the DOM extractor
// produces, where sourceUrl is still the poster.
function articleWithVideo(): Document {
  return {
    version: 1,
    metadata: {
      type: 'article',
      sourceUrl: 'https://x.com/DeRonin_/status/2076690611399176506',
      tweetId: '2076690611399176506',
      author: { name: 'Ronin', handle: '@DeRonin_' },
      date: '2026-06-28T18:03:20.000Z',
    },
    body: {
      type: 'article',
      children: [
        { type: 'paragraph', children: [{ type: 'text', value: 'Before' }] },
        { type: 'video', sourceUrl: POSTER, posterUrl: POSTER },
      ],
    },
  };
}

describe('resolveLocalVideo()', () => {
  it('fills an article-body video with its MP4 and reports it as an attachment', async () => {
    const doc = articleWithVideo();

    const result = await resolveLocalVideo(doc, '2076690611399176506', async () => [
      ['/amplify_video_thumb/2076673758748639232/img/ypayeslvds7jmxge.jpg', MP4],
    ]);

    expect(result).toEqual({
      status: 'resolved',
      attachments: [{ renderedUrl: MP4, downloadUrl: MP4 }],
    });
    if (doc.body.type !== 'article') throw new Error('expected an article');
    expect(doc.body.children[1]).toEqual({ type: 'video', sourceUrl: MP4, posterUrl: POSTER });
  });

  it('skips the round trip when nothing carries an unresolved video', async () => {
    const fetchMp4Urls = vi.fn(async () => []);
    const doc = articleWithVideo();
    if (doc.body.type !== 'article') throw new Error('expected an article');
    doc.body.children = [{ type: 'paragraph', children: [{ type: 'text', value: 'No media' }] }];

    expect(await resolveLocalVideo(doc, '2076690611399176506', fetchMp4Urls)).toEqual({ status: 'none' });
    expect(fetchMp4Urls).not.toHaveBeenCalled();
  });

  it('leaves the poster in place when the background resolves nothing', async () => {
    const doc = articleWithVideo();

    expect(await resolveLocalVideo(doc, '2076690611399176506', async () => [])).toEqual({
      status: 'unresolved',
    });
    if (doc.body.type !== 'article') throw new Error('expected an article');
    expect(doc.body.children[1]).toEqual({ type: 'video', sourceUrl: POSTER, posterUrl: POSTER });
  });

  it('resolves an unresolved video in a visible reply-context post', async () => {
    const doc = replyDoc([
      makeTweet('1', [{ kind: 'video', url: POSTER, posterUrl: POSTER }]),
    ]);

    const result = await resolveLocalVideo(doc, '999', async () => [
      ['/amplify_video_thumb/2076673758748639232/img/ypayeslvds7jmxge.jpg', MP4],
    ]);

    expect(result).toEqual({
      status: 'resolved',
      attachments: [{ renderedUrl: MP4, downloadUrl: MP4 }],
    });
    expect(doc.context?.[0].media[0].url).toBe(MP4);
  });

  it('ignores unresolved videos in foldContext()-hidden middle posts without calling the resolver', async () => {
    const fetchMp4Urls = vi.fn(async () => []);
    // 5 context posts: foldContext() keeps index 0 (head) and indices 3, 4 (tail), hiding 1 and 2.
    const doc = replyDoc([
      makeTweet('1'),
      makeTweet('2', [{ kind: 'video', url: HIDDEN_POSTER, posterUrl: HIDDEN_POSTER }]),
      makeTweet('3', [{ kind: 'gif', url: POSTER, posterUrl: POSTER }]),
      makeTweet('4'),
      makeTweet('5'),
    ]);

    expect(await resolveLocalVideo(doc, '999', fetchMp4Urls)).toEqual({ status: 'none' });
    expect(fetchMp4Urls).not.toHaveBeenCalled();
  });

  it('resolves visible head/tail context videos and omits folded middle context videos', async () => {
    const doc = replyDoc([
      makeTweet('1', [{ kind: 'video', url: POSTER, posterUrl: POSTER }]),
      makeTweet('2', [{ kind: 'video', url: HIDDEN_POSTER, posterUrl: HIDDEN_POSTER }]),
      makeTweet('3'),
      makeTweet('4'),
      makeTweet('5', [{ kind: 'video', url: TAIL_POSTER, posterUrl: TAIL_POSTER }]),
    ]);

    const result = await resolveLocalVideo(doc, '999', async () => [
      ['/amplify_video_thumb/2076673758748639232/img/ypayeslvds7jmxge.jpg', MP4],
      ['/amplify_video_thumb/999/img/hiddenposter.jpg', HIDDEN_MP4],
      ['/amplify_video_thumb/444/img/tailposter.jpg', TAIL_MP4],
    ]);

    expect(result).toEqual({
      status: 'resolved',
      attachments: [
        { renderedUrl: MP4, downloadUrl: MP4 },
        { renderedUrl: TAIL_MP4, downloadUrl: TAIL_MP4 },
      ],
    });
    expect(doc.context?.[0].media[0].url).toBe(MP4);
    expect(doc.context?.[1].media[0].url).toBe(HIDDEN_POSTER);
    expect(doc.context?.[4].media[0].url).toBe(TAIL_MP4);
  });

  it('reports unresolved when only a folded context video matched, not the visible one', async () => {
    const doc = replyDoc([
      makeTweet('1', [{ kind: 'video', url: POSTER, posterUrl: POSTER }]),
      makeTweet('2', [{ kind: 'video', url: HIDDEN_POSTER, posterUrl: HIDDEN_POSTER }]),
      makeTweet('3'),
      makeTweet('4'),
      makeTweet('5'),
    ]);

    const result = await resolveLocalVideo(doc, '999', async () => [
      ['/amplify_video_thumb/999/img/hiddenposter.jpg', HIDDEN_MP4],
    ]);

    expect(result).toEqual({ status: 'unresolved' });
    expect(doc.context?.[0].media[0].url).toBe(POSTER);
  });

  it('resolves all middle context videos at the 4-post unfold boundary', async () => {
    const doc = replyDoc([
      makeTweet('1'),
      makeTweet('2', [{ kind: 'video', url: POSTER, posterUrl: POSTER }]),
      makeTweet('3', [{ kind: 'video', url: TAIL_POSTER, posterUrl: TAIL_POSTER }]),
      makeTweet('4'),
    ]);

    const result = await resolveLocalVideo(doc, '999', async () => [
      ['/amplify_video_thumb/2076673758748639232/img/ypayeslvds7jmxge.jpg', MP4],
      ['/amplify_video_thumb/444/img/tailposter.jpg', TAIL_MP4],
    ]);

    expect(result).toEqual({
      status: 'resolved',
      attachments: [
        { renderedUrl: MP4, downloadUrl: MP4 },
        { renderedUrl: TAIL_MP4, downloadUrl: TAIL_MP4 },
      ],
    });
    expect(doc.context?.[1].media[0].url).toBe(MP4);
    expect(doc.context?.[2].media[0].url).toBe(TAIL_MP4);
  });

  it('ignores unrendered videos inside a visible reply-context post quotedTweet', async () => {
    const fetchMp4Urls = vi.fn(async () => []);
    const doc = replyDoc([
      makeTweet('1', [], makeTweet('10', [{ kind: 'video', url: HIDDEN_POSTER, posterUrl: HIDDEN_POSTER }])),
    ]);

    expect(await resolveLocalVideo(doc, '999', fetchMp4Urls)).toEqual({ status: 'none' });
    expect(fetchMp4Urls).not.toHaveBeenCalled();
  });

  it('resolves a visible context post video in place while ignoring its quotedTweet video', async () => {
    const doc = replyDoc([
      makeTweet(
        '1',
        [{ kind: 'video', url: POSTER, posterUrl: POSTER }],
        makeTweet('10', [{ kind: 'video', url: HIDDEN_POSTER, posterUrl: HIDDEN_POSTER }])
      ),
    ]);

    const result = await resolveLocalVideo(doc, '999', async () => [
      ['/amplify_video_thumb/2076673758748639232/img/ypayeslvds7jmxge.jpg', MP4],
      ['/amplify_video_thumb/999/img/hiddenposter.jpg', HIDDEN_MP4],
    ]);

    expect(result).toEqual({
      status: 'resolved',
      attachments: [{ renderedUrl: MP4, downloadUrl: MP4 }],
    });
    expect(doc.context?.[0].media[0].url).toBe(MP4);
    expect(doc.context?.[0].quotedTweet?.media[0].url).toBe(HIDDEN_POSTER);
  });

  it('ignores context videos on an article document where context is not rendered', async () => {
    const fetchMp4Urls = vi.fn(async () => []);
    const doc: Document = {
      ...articleWithVideo(),
      context: [makeTweet('1', [{ kind: 'video', url: HIDDEN_POSTER, posterUrl: HIDDEN_POSTER }])],
      body: { type: 'article', children: [{ type: 'paragraph', children: [{ type: 'text', value: 'Text' }] }] },
    };

    expect(await resolveLocalVideo(doc, '2076690611399176506', fetchMp4Urls)).toEqual({ status: 'none' });
    expect(fetchMp4Urls).not.toHaveBeenCalled();
  });
});

describe('videoAttachments()', () => {
  it('returns visible reply-context videos and omits folded or quoted-in-context ones', () => {
    const doc = replyDoc([
      makeTweet(
        '1',
        [{ kind: 'video', url: MP4, posterUrl: POSTER }],
        makeTweet('10', [{ kind: 'video', url: HIDDEN_MP4, posterUrl: HIDDEN_POSTER }])
      ),
      makeTweet('2', [{ kind: 'video', url: HIDDEN_MP4, posterUrl: HIDDEN_POSTER }]),
      makeTweet('3'),
      makeTweet('4'),
      makeTweet('5', [{ kind: 'video', url: TAIL_MP4, posterUrl: TAIL_POSTER }]),
    ]);

    expect(videoAttachments(doc)).toEqual([
      { renderedUrl: MP4, downloadUrl: MP4 },
      { renderedUrl: TAIL_MP4, downloadUrl: TAIL_MP4 },
    ]);
  });
});
