// Resolve a single post's video URLs so they can be saved locally.
//
// The DOM extractor can't see them (ADR 0003 — X plays video through MSE, so
// only X's own GraphQL payload carries the MP4 variant list). Auto Full/Auto Fast already
// captures the session's auth for exactly this, so single export borrows that
// same machinery for one TweetDetail call instead of growing a second one.
//
// Everything here is best-effort by design: no auth captured yet, no
// TweetDetail template observed, a rate limit, a deleted post — every one of
// them returns an empty map, the video stays a remote link, and the rest of the
// export is untouched.

import { collectMedia, isDownloadableVideo } from '../ast/collect-media';
import { posterKey } from '../ast/apply-video-urls';
import { tweetDetailToDocument } from '../graphql/tweet-detail';
import { xGraphqlClient, type XGraphqlClient } from './x-graphql-client';

const log = (...args: unknown[]): void => console.log('[xclipper single-video]', ...args);

// poster path → MP4 URL, ready for applyVideoUrls.
export async function resolveVideoUrls(
  tweetId: string,
  client: Pick<XGraphqlClient, 'fetchTweetDetail'> = xGraphqlClient
): Promise<Map<string, string>> {
  const empty = new Map<string, string>();
  if (!/^\d+$/.test(tweetId)) return empty;

  try {
    // Pure-refactor bridge (#216): keep single-attempt behavior (no GraphQL
    // error-envelope check or retry) until #223 opts single-export callers in.
    const json = await client.fetchTweetDetail(tweetId, { retry: false });
    if (!json) return empty;
    const doc = tweetDetailToDocument(json, tweetId);

    const map = new Map<string, string>();
    for (const media of collectMedia(doc)) {
      if (!isDownloadableVideo(media)) continue;
      const key = media.posterUrl ? posterKey(media.posterUrl) : null;
      if (key) map.set(key, media.url);
    }
    return map;
  } catch (err) {
    log('video resolution failed, keeping remote links:', err);
    return empty;
  }
}
