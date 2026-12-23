// Auto Full/Auto Fast (ADR 0003) — map an X `TweetDetail` response to a Document.
//
// TweetDetail (data.threaded_conversation_with_injections_v2) is the per-item
// fetch that fills the gaps the bookmarks timeline can't: a self-thread's
// continuation tweets, and (next) an Article's full body. The self-thread is the
// focal author's run of posts around the focal tweet, stopping at the first
// different-author tweet — the reply boundary — exactly like the DOM extractor's
// loadThreadIntoDom. Each tweet is mapped by the shared jsonToTweetNode, so
// quotes/media/cards/long-form all work for free.

import type { Document, InlineNode, TweetNode } from '../ast/types';
import type { FullTextPost } from '../types/messages';
import type { EmbeddedTweets } from './json-to-ast';
import { articleEmbeddedTweetIds, jsonToAst, jsonToTweetNode } from './json-to-ast';

interface RawItemContent {
  tweet_results?: { result?: unknown };
}
interface RawEntry {
  content?: {
    entryType?: string;
    __typename?: string;
    itemContent?: RawItemContent;
    content?: RawItemContent;
    items?: { item?: { itemContent?: RawItemContent; content?: RawItemContent } }[];
  };
}

function unwrap(r: unknown): { article?: unknown } & Record<string, unknown> {
  const x = (r ?? {}) as { __typename?: string; tweet?: unknown };
  return (x.__typename === 'TweetWithVisibilityResults' && x.tweet ? x.tweet : r) as Record<string, unknown>;
}

// Flatten the conversation into tweet_results.result objects in display order:
// each TimelineTimelineItem (the posts a reply replies to, then the focal post),
// then each TimelineTimelineModule's items (skipping show-more cursors, which
// carry no tweet_results).
export function flattenTweetDetail(raw: unknown): unknown[] {
  const instructions =
    (
      raw as {
        data?: {
          threaded_conversation_with_injections_v2?: {
            instructions?: { type?: string; __typename?: string; entries?: RawEntry[] }[];
          };
        };
      }
    ).data?.threaded_conversation_with_injections_v2?.instructions ?? [];
  const entries = instructions
    .filter((i) => (i.type ?? i.__typename) === 'TimelineAddEntries')
    .flatMap((i) => i.entries ?? []);

  const out: unknown[] = [];
  for (const e of entries) {
    const c = e.content;
    const entryType = c?.entryType ?? c?.__typename;
    if (entryType === 'TimelineTimelineItem') {
      const r = (c?.itemContent ?? c?.content)?.tweet_results?.result;
      if (r != null) out.push(r);
    } else if (entryType === 'TimelineTimelineModule') {
      for (const it of c?.items ?? []) {
        const r = (it.item?.itemContent ?? it.item?.content)?.tweet_results?.result;
        if (r != null) out.push(r);
      }
    }
  }
  return out;
}

// Extract tweet results from either a TweetDetail conversation envelope or a
// single-tweet GraphQL payload (`tweet_result_by_rest_id` / `tweetResult`).
export function extractTweetResults(raw: unknown): unknown[] {
  const results = flattenTweetDetail(raw);
  const data = (raw as {
    data?: {
      tweet_result_by_rest_id?: { result?: unknown };
      tweetResult?: { result?: unknown };
    };
  } | null)?.data;
  const direct = data?.tweet_result_by_rest_id?.result ?? data?.tweetResult?.result;
  if (direct != null) results.push(direct);
  return results;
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
export function collectFullTextFromResults(
  results: unknown[],
  posts: FullTextPost[],
  texts: Map<string, InlineNode[]>,
  seen: Set<string>
): void {
  const wanted = new Set(posts.map((p) => p.tweetId));
  const translatedIds = new Set(posts.filter((p) => p.translated).map((p) => p.tweetId));

  const keep = (node: TweetNode, resolvedTranslatedIds: Set<string>, isNested: boolean): void => {
    if (!node.tweetId) return;
    if (!isNested) seen.add(node.tweetId);
    if (wanted.has(node.tweetId) && node.text.length > 0) {
      if (translatedIds.has(node.tweetId)) {
        if (resolvedTranslatedIds.has(node.tweetId)) {
          texts.set(node.tweetId, node.text);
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

// Extract the full `article` object from an x-web `ArticleByTweetId` response
// (`data.tweet_result_by_rest_id.result.article`).
export function extractArticlePayload(raw: unknown): unknown | null {
  const tr = (raw as { data?: { tweet_result_by_rest_id?: { result?: unknown } } } | null)?.data
    ?.tweet_result_by_rest_id?.result;
  if (!tr || typeof tr !== 'object') return null;
  const article = unwrap(tr).article;
  return article && typeof article === 'object' ? article : null;
}

// Attach a separately fetched `ArticleByTweetId` `article` payload onto a tweet
// result without mutating the original object.
function withArticleOverride(tweetResult: unknown, articleOverride?: unknown): unknown {
  if (!articleOverride || typeof articleOverride !== 'object') return tweetResult;
  const r = (tweetResult ?? {}) as { __typename?: string; tweet?: Record<string, unknown> } & Record<string, unknown>;
  if (r.__typename === 'TweetWithVisibilityResults' && r.tweet) {
    return { ...r, tweet: { ...r.tweet, article: articleOverride } };
  }
  return { ...r, article: articleOverride };
}

// True when the focal tweet is an X Article whose body (`content_state.blocks`)
// was omitted by TweetDetail — always the case on x-web, which splits the full
// article body into a separate `ArticleByTweetId` query.
export function tweetDetailNeedsArticleBody(raw: unknown, focalId: string): boolean {
  const results = flattenTweetDetail(raw);
  if (results.length === 0) return false;
  const focal = unwrap(results[focalIndex(results, focalId)]);
  const art = (focal.article as { article_results?: { result?: { content_state?: { blocks?: unknown[] } } } } | undefined)
    ?.article_results?.result;
  if (!art) return false;
  return !(art.content_state?.blocks && art.content_state.blocks.length > 0);
}

// Where the requested post sits in the flattened conversation. Not always
// first: for a reply, X lists the posts it replies to before it (issue #150).
// Throws rather than guess — exporting some other post as this one is worse
// than the caller's fallback.
function focalIndex(results: unknown[], focalId: string): number {
  const i = results.findIndex((r) => unwrap(r).rest_id === focalId);
  if (i < 0) throw new Error(`TweetDetail did not carry the requested post ${focalId}`);
  return i;
}

// The ids of the posts embedded in this response's Article body. The article
// payload names them but carries none of their content, so the caller fetches
// each one and hands the results back through `tweetDetailToDocument`'s
// `embeds` (issue #123). Empty for anything that isn't a full Article body.
export function tweetDetailEmbeddedTweetIds(
  raw: unknown,
  focalId: string,
  articleOverride?: unknown
): string[] {
  const results = flattenTweetDetail(raw);
  if (results.length === 0) return [];
  const focal = withArticleOverride(results[focalIndex(results, focalId)], articleOverride);
  return articleEmbeddedTweetIds(focal);
}

// The focal tweet as a TweetNode — how an embedded post is mapped once its own
// TweetDetail comes back.
export function tweetDetailFocalTweetNode(raw: unknown, focalId: string): TweetNode {
  const results = flattenTweetDetail(raw);
  if (results.length === 0) throw new Error('TweetDetail carried no tweets');
  return jsonToTweetNode(results[focalIndex(results, focalId)]);
}

// The requested tweet → its full Document. A multi-tweet self-thread becomes a
// ThreadNode; a lone tweet (or an Article focal) falls back to jsonToAst, which
// already handles single tweets and the Article stub/full body.
export function tweetDetailToDocument(
  raw: unknown,
  focalId: string,
  sourceUrl?: string,
  embeds?: EmbeddedTweets,
  articleOverride?: unknown
): Document {
  const results = flattenTweetDetail(raw);
  if (results.length === 0) throw new Error('TweetDetail carried no tweets');
  const focal = focalIndex(results, focalId);
  const focalResult = withArticleOverride(results[focal], articleOverride);

  // Articles are mapped by jsonToAst (stub or full body via ArticleByTweetId), not threaded.
  if (unwrap(focalResult).article) return jsonToAst(focalResult, sourceUrl, embeds);

  // The self-thread runs back through the focal author's own earlier posts (a
  // mid-thread request exports from the thread's start) and forward through
  // their continuation. Another author's post bounds it either way.
  const nodes = results.map((r) => jsonToTweetNode(r));
  const handle = nodes[focal].author.handle.toLowerCase();
  const byAuthor = (n: TweetNode) => n.author.handle.toLowerCase() === handle;
  let start = focal;
  while (start > 0 && byAuthor(nodes[start - 1])) start--;
  let end = focal + 1;
  while (end < nodes.length && byAuthor(nodes[end])) end++;
  const thread = nodes.slice(start, end);
  // Everything X lists above the thread is what it answers, up to the
  // conversation's first post (issue #154).
  const context = nodes.slice(0, start);
  const withContext = (doc: Document): Document => (context.length > 0 ? { ...doc, context } : doc);

  if (thread.length <= 1) return withContext(jsonToAst(results[focal], sourceUrl));

  // The id (and so the file name) is the requested post's, like `sourceUrl` and
  // the DOM path; author, date, and engagement are the thread's start (#157).
  const root = thread[0];
  const requested = nodes[focal];
  return withContext({
    version: 1,
    metadata: {
      type: 'thread',
      sourceUrl: sourceUrl ?? `https://x.com/${requested.author.handle}/status/${requested.tweetId}`,
      tweetId: requested.tweetId,
      author: root.author,
      date: root.date,
      ...(root.engagement ? { engagement: root.engagement } : {}),
    },
    body: { type: 'thread', tweets: thread },
  });
}
