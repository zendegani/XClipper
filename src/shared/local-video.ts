// Turn a post's videos into local files.
//
// X plays video through MSE, so a DOM-extracted node carries only its poster
// (ADR 0003) — the MP4 variant list lives in X's own GraphQL payload. Both DOM
// export paths need the same three steps around that fetch (is there anything
// unresolved / fill it in / say what to download), but they reach the fetch
// differently: the popup and the in-page download ask the background over a
// message, while the batch orchestrator IS the background and calls it
// directly. So the resolver is a parameter rather than something this module
// picks.
//
// Failure is ordinary, not exceptional: no permission, no request template
// observed yet, a rate limit, a post X streams with no downloadable file. All
// of them land on 'unresolved', which leaves the export exactly as it was —
// the thumbnail, and the remote link.

import type { Document } from '../ast/types';
import { applyVideoUrls } from '../ast/apply-video-urls';
import { collectMedia, isDownloadableVideo } from '../ast/collect-media';
import { foldContext } from '../ast/render-markdown';

export interface VideoAttachment {
  renderedUrl: string;
  downloadUrl: string;
}

// [poster path, MP4 URL] pairs, as resolve-video.ts produces them.
export type Mp4Resolver = (tweetId: string) => Promise<[string, string][]>;

export type LocalVideoResult =
  | { status: 'none' }
  | { status: 'unresolved' }
  | { status: 'resolved'; attachments: VideoAttachment[] };

// Narrow `doc` to the reply-context content renderMarkdown actually emits:
// articles ignore `context`, long chains fold middle posts via foldContext(),
// and renderQuotedTweetBlock() never renders a context post's own quotedTweet.
// Ignoring unrendered context videos prevents wasted RESOLVE_VIDEO_URLS round
// trips, false "Video kept as a link" notices, and unlinked attachments.
// Visible TweetNode.media arrays stay live references into `doc`, so
// applyVideoUrls still mutates `doc` in place.
function withVisibleContext(doc: Document): Document {
  if (!doc.context?.length) return doc;
  if (doc.body.type === 'article') return { ...doc, context: undefined };
  const { head, hidden, tail } = foldContext(doc.context);
  const visible = hidden === 0 ? doc.context : [...head, ...tail];
  const hasContextQuote = visible.some((tweet) => tweet.quotedTweet !== undefined);
  if (hidden === 0 && !hasContextQuote) return doc;
  const context = hasContextQuote
    ? visible.map(({ quotedTweet: _quoted, ...tweet }) => tweet)
    : visible;
  return { ...doc, context };
}

// Fills the MP4 URLs into `doc` in place. Callers re-render the Markdown from
// it with `includeVideoLinks` so the ▶ link points at the file being saved.
export async function resolveLocalVideo(
  doc: Document,
  tweetId: string,
  fetchMp4Urls: Mp4Resolver
): Promise<LocalVideoResult> {
  // A node still standing on its poster is a video we haven't resolved yet.
  // None here means nothing to fetch, so skip the round trip entirely.
  const target = withVisibleContext(doc);
  const unresolved = collectMedia(target).filter(
    (m) => (m.kind === 'video' || m.kind === 'gif') && m.url === m.posterUrl
  );
  if (unresolved.length === 0) return { status: 'none' };

  const urls = await fetchMp4Urls(tweetId);
  const applied = urls.length ? applyVideoUrls(target, new Map(urls)) : 0;
  if (applied === 0) return { status: 'unresolved' };

  return { status: 'resolved', attachments: videoAttachments(target) };
}

// Structural: walk the AST for the MP4s rather than parsing the rendered
// Markdown back out. renderedUrl is what the renderer wrote into the
// [▶ Video] token; downloadUrl is what we fetch — the same today, kept
// separate because that is the seam a later phase would widen.
export function videoAttachments(doc: Document): VideoAttachment[] {
  return collectMedia(withVisibleContext(doc))
    .filter(isDownloadableVideo)
    .map((m) => ({ renderedUrl: m.url, downloadUrl: m.url }));
}
