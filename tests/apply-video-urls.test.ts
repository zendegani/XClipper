import { describe, expect, it } from 'vitest';
import { applyVideoUrls, posterKey } from '../src/ast/apply-video-urls';
import { collectMedia, isDownloadableVideo } from '../src/ast/collect-media';
import { renderMarkdown } from '../src/ast/render-markdown';
import type { Document, MediaItem, TweetNode } from '../src/ast/types';

const POSTER = 'https://pbs.twimg.com/amplify_video_thumb/1/img/HE6Z.jpg';
const MP4 = 'https://video.twimg.com/amplify_video/1/vid/720x1280/HE6Z.mp4';

// A DOM-extracted video: the poster stands in for the source, because that is
// all the page exposes.
const domVideo = (poster = POSTER): MediaItem => ({
  kind: 'video',
  url: poster,
  posterUrl: poster,
});

const tweet = (media: MediaItem[]): TweetNode => ({
  type: 'tweet',
  tweetId: '1',
  author: { name: 'A', handle: 'a' },
  date: '2026-01-01T00:00:00.000Z',
  text: [],
  media,
});

const doc = (body: TweetNode, context?: TweetNode[]): Document => ({
  version: 1,
  metadata: {
    type: 'tweet',
    author: { name: 'A', handle: 'a' },
    sourceUrl: 'https://x.com/a/status/1',
    date: '2026-01-01T00:00:00.000Z',
    tweetId: '1',
  },
  ...(context ? { context } : {}),
  body,
});

describe('applyVideoUrls()', () => {
  it('fills in the MP4 and leaves the poster alone', () => {
    const d = doc(tweet([domVideo()]));

    expect(applyVideoUrls(d, new Map([[posterKey(POSTER)!, MP4]]))).toBe(1);
    expect((d.body as TweetNode).media[0]).toEqual({
      kind: 'video',
      url: MP4,
      posterUrl: POSTER,
    });
  });

  // The DOM and the GraphQL payload agree on the path but not the query string.
  it('matches on the poster path, ignoring query strings', () => {
    const d = doc(tweet([domVideo(POSTER + '?format=jpg&name=small')]));

    expect(applyVideoUrls(d, new Map([[posterKey(POSTER)!, MP4]]))).toBe(1);
  });

  it('matches across poster format extensions and extensionless ?format= URLs', () => {
    const webpPath = 'https://pbs.twimg.com/amplify_video_thumb/1/img/HE6Z.webp';
    const webpQuery = 'https://pbs.twimg.com/amplify_video_thumb/1/img/HE6Z?format=webp&name=medium';

    const d1 = doc(tweet([domVideo(webpPath)]));
    expect(applyVideoUrls(d1, new Map([[posterKey(POSTER)!, MP4]]))).toBe(1);
    expect((d1.body as TweetNode).media[0].url).toBe(MP4);

    const d2 = doc(tweet([domVideo(webpQuery)]));
    expect(applyVideoUrls(d2, new Map([['/amplify_video_thumb/1/img/he6z.jpg', MP4]]))).toBe(1);
    expect((d2.body as TweetNode).media[0].url).toBe(MP4);
  });

  it('leaves a video alone when nothing resolved for it', () => {
    const d = doc(tweet([domVideo()]));

    expect(applyVideoUrls(d, new Map([['/other/path.jpg', MP4]]))).toBe(0);
    expect((d.body as TweetNode).media[0].url).toBe(POSTER);
  });

  it('does not overwrite a node that already carries a real source', () => {
    const d = doc(tweet([{ kind: 'video', url: MP4, posterUrl: POSTER }]));

    expect(applyVideoUrls(d, new Map([[posterKey(POSTER)!, 'https://video.twimg.com/other.mp4']]))).toBe(0);
    expect((d.body as TweetNode).media[0].url).toBe(MP4);
  });

  it('reaches videos inside a quoted post', () => {
    const quoted = tweet([domVideo()]);
    const d = doc({ ...tweet([]), quotedTweet: quoted });

    expect(applyVideoUrls(d, new Map([[posterKey(POSTER)!, MP4]]))).toBe(1);
  });

  it('reaches videos inside reply-context posts and their quoted posts', () => {
    const quotePoster = 'https://pbs.twimg.com/amplify_video_thumb/2/img/QUOTE.jpg';
    const quoteMp4 = 'https://video.twimg.com/amplify_video/2/vid/720x1280/QUOTE.mp4';
    const parent: TweetNode = {
      ...tweet([domVideo()]),
      tweetId: '10',
      quotedTweet: { ...tweet([domVideo(quotePoster)]), tweetId: '11' },
    };
    const d = doc(tweet([]), [parent]);

    const applied = applyVideoUrls(
      d,
      new Map([
        [posterKey(POSTER)!, MP4],
        [posterKey(quotePoster)!, quoteMp4],
      ])
    );

    expect(applied).toBe(2);
    expect(d.context?.[0].media[0].url).toBe(MP4);
    expect(d.context?.[0].quotedTweet?.media[0].url).toBe(quoteMp4);
    expect(collectMedia(d).filter(isDownloadableVideo).map((m) => m.url)).toEqual([MP4, quoteMp4]);
    expect(renderMarkdown(d, { includeVideoLinks: true })).toContain(`[▶ Video](${MP4})`);
  });

  it('is a no-op for an empty map', () => {
    const d = doc(tweet([domVideo()]));
    expect(applyVideoUrls(d, new Map())).toBe(0);
  });

  // A video in an X Article body arrives as its own block, not as tweet media.
  it('fills in a video block inside an article body', () => {
    const d: Document = {
      metadata: {
        type: 'article',
        author: { name: 'A', handle: 'a' },
        sourceUrl: 'https://x.com/a/article/1',
        date: '2026-01-01T00:00:00.000Z',
        tweetId: '1',
      },
      body: {
        type: 'article',
        children: [{ type: 'video', sourceUrl: POSTER, posterUrl: POSTER }],
      },
    };

    expect(applyVideoUrls(d, new Map([[posterKey(POSTER)!, MP4]]))).toBe(1);
    expect(collectMedia(d).filter(isDownloadableVideo)).toHaveLength(1);
    expect(renderMarkdown(d, { includeVideoLinks: true })).toContain(`[▶ Video](${MP4})`);
  });

  // The point of the whole exercise: once the node carries a real source, the
  // existing renderer and media collector treat it as a downloadable video
  // with no changes of their own.
  it('makes the node downloadable and renders a video link', () => {
    const d = doc(tweet([domVideo()]));
    applyVideoUrls(d, new Map([[posterKey(POSTER)!, MP4]]));

    expect(collectMedia(d).filter(isDownloadableVideo)).toHaveLength(1);
    expect(renderMarkdown(d, { includeVideoLinks: true })).toContain(`[▶ Video](${MP4})`);
  });

  it('renders only the thumbnail while the video is unresolved', () => {
    const d = doc(tweet([domVideo()]));

    expect(collectMedia(d).filter(isDownloadableVideo)).toHaveLength(0);
    expect(renderMarkdown(d, { includeVideoLinks: true })).not.toContain('[▶ Video]');
  });
});
