// GraphQL batch expansion phase (ADR 0003): completes the prior incomplete
// backlog and expands fresh items via TweetDetail, ArticleByTweetId, and
// embedded tweet fetches. Depends only on XGraphqlClient and pure mappers — no
// chrome.* APIs.

import type { Document, TweetNode } from '../ast/types';
import type { EmbeddedTweets } from '../graphql/json-to-ast';
import {
  extractArticlePayload,
  tweetDetailEmbeddedTweetIds,
  tweetDetailFocalTweetNode,
  tweetDetailNeedsArticleBody,
  tweetDetailToDocument,
} from '../graphql/tweet-detail';
import type { CollectedItem } from './graphql-feed-planner';
import { GraphqlRateLimitError, type XGraphqlClient } from './x-graphql-client';

const log = (...args: unknown[]): void => console.log('[xclipper graphql-batch]', ...args);

// At most this many TweetDetail fetches in flight during expansion. Kept low on
// purpose: bursting TweetDetail (we saw ~6-wide bursts trip X's per-account
// quota at ~150 calls, soft-blocking the user's own browsing with "Something
// went wrong"). Gentle + stop-on-rate-limit protects the session.
const TWEET_DETAIL_CONCURRENCY = 3;

// Most TweetDetail embeds an article can name. An article with embedded posts
// is rare and usually has one or two; the cap stops a pathological one from
// eating the run's TweetDetail budget (the ones past it still render as links).
const MAX_ARTICLE_EMBEDS = 8;

// A fetched item. `incomplete` means the Document is missing content X's rate
// limit kept us from fetching (today: an article's body or embedded posts),
// so the caller must NOT ledger it — it's quarantined and a later run completes
// it, exactly like an article whose body we never got.
interface TweetDetailFetch {
  doc: Document;
  incomplete: boolean;
}

async function fetchTweetDetailDoc(
  client: XGraphqlClient,
  id: string,
  sourceUrl?: string
): Promise<TweetDetailFetch | null> {
  const json = await client.fetchTweetDetail(id);
  if (json === null) return null;

  let articleOverride: unknown;
  let articleRateLimited = false;
  if (tweetDetailNeedsArticleBody(json, id)) {
    try {
      const articleJson = await client.fetchArticle(id);
      articleOverride = extractArticlePayload(articleJson) ?? undefined;
    } catch (err) {
      if (err instanceof GraphqlRateLimitError) {
        log(`rate-limited fetching ArticleByTweetId ${id} — article left for a re-run`);
        articleRateLimited = true;
      } else {
        log(`ArticleByTweetId ${id} unavailable — keeping preview stub:`, err);
      }
    }
  }

  const { embeds, rateLimited } = await fetchEmbeddedTweets(client, json, id, articleOverride);
  return {
    doc: tweetDetailToDocument(json, id, sourceUrl, embeds, articleOverride),
    incomplete: articleRateLimited || rateLimited,
  };
}

// A post embedded in an X Article body is named by id ONLY — its content appears
// nowhere in the article's own TweetDetail — so each needs its own fetch to
// reach the parity the DOM path gets from `[data-testid="simpleTweet"]`
// (issue #123). A post that's gone (deleted/protected) stays a link permanently,
// while a rate limit is temporary and leaves the article un-ledgered for a re-run.
async function fetchEmbeddedTweets(
  client: XGraphqlClient,
  json: unknown,
  articleId: string,
  articleOverride?: unknown
): Promise<{ embeds?: EmbeddedTweets; rateLimited: boolean }> {
  const ids = tweetDetailEmbeddedTweetIds(json, articleId, articleOverride).slice(0, MAX_ARTICLE_EMBEDS);
  if (ids.length === 0) return { rateLimited: false };
  const embeds = new Map<string, TweetNode>();
  let rateLimited = false;
  for (const id of ids) {
    try {
      const embedJson = await client.fetchTweetDetail(id);
      if (embedJson) embeds.set(id, tweetDetailFocalTweetNode(embedJson, id));
    } catch (err) {
      if (err instanceof GraphqlRateLimitError) {
        log(`rate-limited fetching embedded post ${id} — article left for a re-run`);
        rateLimited = true;
        break;
      }
      log(`embedded post ${id} unavailable — linking to it instead:`, err);
    }
  }
  return { embeds, rateLimited };
}

// Run `fn` over `items` with at most `limit` in flight (TweetDetail is one
// request per item; this keeps us well under X's GraphQL rate limits).
async function mapLimit<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

export interface ExpandOptions {
  isCancelled?: () => boolean;
  onProgress?: (done: number, total: number) => void;
}

export interface BacklogExpandResult {
  items: CollectedItem[];
  gaveUp: Set<string>;
  rateLimited: boolean;
}

// Complete items a previous rate-limited run left incomplete via direct
// TweetDetail fetch by id — feed-independent so Recent/Resume/Date range all
// finish them before spending budget on fresh items (ADR 0003 #13).
export async function expandIncompleteBacklog(
  client: XGraphqlClient,
  ids: readonly string[],
  opts: ExpandOptions = {}
): Promise<BacklogExpandResult> {
  const items: CollectedItem[] = [];
  const gaveUp = new Set<string>();
  let rateLimited = false;
  let done = 0;

  await mapLimit(ids, TWEET_DETAIL_CONCURRENCY, async (id) => {
    if (rateLimited || opts.isCancelled?.()) return;
    try {
      const full = await fetchTweetDetailDoc(client, id);
      if (full) {
        items.push({ doc: full.doc, needsExpand: false, complete: !full.incomplete, feedId: id });
        if (full.incomplete) rateLimited = true;
      }
    } catch (err) {
      if (err instanceof GraphqlRateLimitError) rateLimited = true;
      else gaveUp.add(id); // deleted/protected — nothing left to complete
    }
    opts.onProgress?.(++done, ids.length);
  });

  return { items, gaveUp, rateLimited };
}

export interface ItemsExpandOptions extends ExpandOptions {
  initialRateLimited?: boolean;
}

export interface ItemsExpandResult {
  expanded: number;
  unavailable: number;
  pending: number;
  rateLimited: boolean;
}

// Expand fresh items via per-item TweetDetail: articles first (their body only
// exists via TweetDetail), then replies/threads. Stops opening fetches on the
// first rate-limit signal so stopped/rate-limited items stay un-ledgered.
export async function expandCollectedItems(
  client: XGraphqlClient,
  items: readonly CollectedItem[],
  opts: ItemsExpandOptions = {}
): Promise<ItemsExpandResult> {
  const ordered = [...items].sort(
    (a, b) => Number(b.doc.metadata.type === 'article') - Number(a.doc.metadata.type === 'article')
  );
  let rateLimited = Boolean(opts.initialRateLimited);
  let expanded = 0;
  let unavailable = 0;
  let processed = 0;

  await mapLimit(ordered, TWEET_DETAIL_CONCURRENCY, async (s) => {
    if (rateLimited || opts.isCancelled?.()) return;
    try {
      const full = await fetchTweetDetailDoc(client, s.doc.metadata.tweetId, s.doc.metadata.sourceUrl);
      if (full) {
        // TweetDetail is the original post. Keep who reposted it (#110).
        const repost = s.doc.metadata.repost;
        s.doc = full.doc;
        if (repost) s.doc.metadata.repost = repost;
      }
      // An embed or article body lost to the rate limit leaves the item
      // un-ledgered so a re-run replaces the preview/link-only version.
      s.complete = !full?.incomplete;
      if (full?.incomplete) rateLimited = true;
      expanded++;
    } catch (err) {
      if (err instanceof GraphqlRateLimitError) {
        rateLimited = true; // stop opening new fetches; this item stays pending
      } else {
        s.complete = true; // deleted/protected — the root tweet is the final answer
        unavailable++;
      }
    }
    opts.onProgress?.(++processed, ordered.length);
  });

  const pending = items.filter((s) => !s.complete).length;
  return { expanded, unavailable, pending, rateLimited };
}
