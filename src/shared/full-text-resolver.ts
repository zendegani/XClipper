// Shared Preview full-text resolution policy (issues #184, #206, #217).
//
// Owns id/handle validation, fetching the requested post first and then any
// remaining missing posts, and deciding when a Grok translation wins over the
// longest text. Adapters supply a `fetchPayload(id)` function: SSR in the
// content script, and TweetDetail via the X GraphQL client in the background.

import type { InlineNode, TweetNode } from '../ast/types';
import { jsonToTweetNode } from '../graphql/json-to-ast';
import { extractTweetResults } from '../graphql/tweet-detail';

export interface FullTextPost {
  tweetId: string;
  handle: string;
  translated?: boolean;
}

// Background safety timeout per helper-tab post. The helper tab derives its
// total wait budget from this so it always finishes and replies before the
// background gives up (leaving headroom for window/tab creation and script startup).
export const FULL_TEXT_BG_TIMEOUT_MS = 12_000;
const FULL_TEXT_TAB_HEADROOM_MS = 2_000;
export const FULL_TEXT_TAB_WAIT_MS = FULL_TEXT_BG_TIMEOUT_MS - FULL_TEXT_TAB_HEADROOM_MS;

const TWEET_ID_RE = /^\d+$/;
const HANDLE_RE = /^\w+$/;

export function isValidFullTextPost(post: FullTextPost): boolean {
  return TWEET_ID_RE.test(post.tweetId) && HANDLE_RE.test(post.handle);
}

export function filterValidFullTextPosts(posts: readonly FullTextPost[]): FullTextPost[] {
  return posts.filter(isValidFullTextPost);
}

// Adapter callback returning one GraphQL payload, an array of payloads (e.g.
// from an SSR HTML stream), or null/undefined when unavailable.
export type FetchFullTextPayload = (id: string) => Promise<unknown>;

export interface ResolveFullTextOptions {
  focalTweetId?: string;
  posts: readonly FullTextPost[];
  fetchPayload: FetchFullTextPayload;
  onError?: (err: unknown) => void;
}

function inlineTextLength(nodes: InlineNode[]): number {
  let len = 0;
  for (const n of nodes) {
    if ('value' in n) len += n.value.length;
    else if ('children' in n) len += inlineTextLength(n.children);
  }
  return len;
}

// Collect full texts for `posts` from GraphQL tweet results, respecting each
// post's `translated` flag (#206). Uses a fresh `resolvedTranslatedIds` set per
// result so a duplicate stub without Grok data cannot overwrite an already
// resolved translation, and avoids marking nested quote stubs as `seen`.
function collectFullTextFromResults(
  results: unknown[],
  wanted: ReadonlySet<string>,
  translatedIds: ReadonlySet<string>,
  texts: Map<string, InlineNode[]>,
  seen: Set<string>
): void {
  const keep = (node: TweetNode, resolvedTranslatedIds: Set<string>, isNested: boolean): void => {
    if (!node.tweetId) return;
    if (!isNested) seen.add(node.tweetId);
    if (wanted.has(node.tweetId) && node.text.length > 0) {
      if (translatedIds.has(node.tweetId)) {
        if (resolvedTranslatedIds.has(node.tweetId)) {
          const existing = texts.get(node.tweetId);
          if (!existing || inlineTextLength(node.text) > inlineTextLength(existing)) {
            texts.set(node.tweetId, node.text);
          }
        }
      } else {
        const existing = texts.get(node.tweetId);
        if (!existing || inlineTextLength(node.text) > inlineTextLength(existing)) {
          texts.set(node.tweetId, node.text);
        }
      }
    }
    if (node.quotedTweet) keep(node.quotedTweet, resolvedTranslatedIds, true);
  };

  for (const result of results) {
    const resolvedTranslatedIds = new Set<string>();
    const opts = translatedIds.size > 0 ? { translatedIds, resolvedTranslatedIds } : undefined;
    try {
      keep(jsonToTweetNode(result, opts), resolvedTranslatedIds, false);
    } catch {
      // Ignore non-tweet / tombstone results.
    }
  }
}

function collectFromPayload(
  payload: unknown,
  wanted: ReadonlySet<string>,
  translatedIds: ReadonlySet<string>,
  texts: Map<string, InlineNode[]>,
  seen: Set<string>
): void {
  const rawPayloads = Array.isArray(payload) ? payload : [payload];
  const results = rawPayloads.flatMap(extractTweetResults);
  if (results.length > 0) {
    collectFullTextFromResults(results, wanted, translatedIds, texts, seen);
  }
}

export async function resolveFullTextPayloads(
  opts: ResolveFullTextOptions
): Promise<Map<string, InlineNode[]>> {
  const texts = new Map<string, InlineNode[]>();
  const validPosts = filterValidFullTextPosts(opts.posts);
  if (validPosts.length === 0) return texts;

  const wanted = new Set(validPosts.map((p) => p.tweetId));
  const translatedIds = new Set(validPosts.filter((p) => p.translated).map((p) => p.tweetId));
  const seen = new Set<string>();
  const attempted = new Set<string>();

  try {
    if (opts.focalTweetId && TWEET_ID_RE.test(opts.focalTweetId)) {
      attempted.add(opts.focalTweetId);
      const focalPayload = await opts.fetchPayload(opts.focalTweetId);
      // A null focal payload means this source isn't available (e.g. legacy X
      // without SSR stream, or no GraphQL access/template yet) — stop at once.
      if (focalPayload == null) return texts;
      collectFromPayload(focalPayload, wanted, translatedIds, texts, seen);
    }

    for (const post of validPosts) {
      if (texts.size === wanted.size) break;
      if (texts.has(post.tweetId) || seen.has(post.tweetId) || attempted.has(post.tweetId)) {
        continue;
      }
      attempted.add(post.tweetId);
      const payload = await opts.fetchPayload(post.tweetId);
      if (payload == null) continue;
      collectFromPayload(payload, wanted, translatedIds, texts, seen);
    }
  } catch (err) {
    opts.onError?.(err);
  }

  return texts;
}
