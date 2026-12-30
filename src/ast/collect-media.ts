import type { Document, MediaItem } from './types';
import { walkDocument } from './walk';

export interface CollectedMedia {
  kind: 'image' | 'video' | 'gif';
  url: string;
  posterUrl?: string;
  tweetId?: string;
}

export function collectMedia(doc: Document): CollectedMedia[] {
  const media: CollectedMedia[] = [];

  walkDocument(doc, {
    tweet(tweet) {
      for (const item of tweet.media) media.push(collectedTweetMedia(item, tweet.tweetId));
    },
    image(block) {
      media.push({ kind: 'image', url: block.url });
    },
    video(block) {
      media.push({
        kind: 'video',
        url: block.sourceUrl,
        ...(block.posterUrl !== undefined ? { posterUrl: block.posterUrl } : {}),
      });
    },
  });

  return media;
}

export function isDownloadableVideo(media: CollectedMedia): boolean {
  return (media.kind === 'video' || media.kind === 'gif')
    && media.url !== media.posterUrl
    && isProgressiveMp4(media.url);
}

export function isProgressiveMp4(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:'
      && parsed.hostname === 'video.twimg.com'
      && parsed.pathname.toLowerCase().endsWith('.mp4');
  } catch {
    return false;
  }
}

function collectedTweetMedia(media: MediaItem, tweetId: string): CollectedMedia {
  return {
    kind: media.kind,
    url: media.url,
    ...(media.posterUrl !== undefined ? { posterUrl: media.posterUrl } : {}),
    tweetId,
  };
}
