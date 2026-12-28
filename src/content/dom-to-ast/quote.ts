import type { TweetNode } from '../../ast/types';
import {
  SELECTORS,
  extractAuthorFromArticle,
  findOwnTweetText,
  isAutoTranslatedTextEl,
} from '../dom';
import {
  stripHandlePrefix,
  extractDateFromArticle,
  isTextTruncated,
} from './shared';
import { extractInline } from './inline';
import { extractArticleCard } from './cards';
import { extractMedia } from './media';

function nestedQuotedArticle(article: Element): Element | null {
  if (article.tagName !== 'ARTICLE') return null;
  // x-web renders quoted posts as a nested `<article>` inside the outer post.
  const nested = article.querySelector('article');
  return nested && nested !== article ? nested : null;
}

export function quotedTweetContainer(article: Element): Element | null {
  // Legacy primary path: a tweet quote with its own tweetText element.
  const tweetTextEls = article.querySelectorAll(SELECTORS.tweetText);
  if (tweetTextEls.length >= 2) {
    return tweetTextEls[1].closest('div[role="link"]');
  }
  // Legacy fallback: an article-card quote has no tweetText at all. Look for
  // the article-cover-image inside a quote-style wrapper and return that.
  const cover = article.querySelector('[data-testid="article-cover-image"]');
  if (cover) return cover.closest('div[role="link"]');

  // x-web primary path: nested `<article>` (typically inside `div[role="link"]`).
  const nested = nestedQuotedArticle(article);
  if (nested) {
    const linkWrap = nested.closest('div[role="link"]');
    return linkWrap && article.contains(linkWrap) ? linkWrap : nested;
  }

  // x-web fallback: article-card quote inside `div[role="link"]`.
  const xwebCover = article.querySelector('div[role="link"] img[alt="Article cover image"]');
  if (xwebCover) {
    const linkWrap = xwebCover.closest('div[role="link"]');
    if (linkWrap && article.contains(linkWrap)) return linkWrap;
  }
  return null;
}

function findStatusIdIn(container: Element): string {
  const dataHref = container.getAttribute('data-href') || '';
  const dataMatch = dataHref.match(/\/status\/(\d+)/);
  if (dataMatch) return dataMatch[1];

  for (const a of container.querySelectorAll('a[href*="/status/"]')) {
    const m = (a.getAttribute('href') || '').match(/\/status\/(\d+)/);
    if (m) return m[1];
  }
  return '';
}

export function extractQuotedTweet(
  article: Element,
  translatedIds?: Set<string>
): TweetNode | undefined {
  const container = quotedTweetContainer(article);
  if (!container) return undefined;

  const nested = nestedQuotedArticle(article);
  const scope = nested || container;
  const tweetTextEls = article.querySelectorAll(SELECTORS.tweetText);
  const quoteTextEl = tweetTextEls.length >= 2 ? tweetTextEls[1] : findOwnTweetText(scope);

  const author = stripHandlePrefix(extractAuthorFromArticle(scope));
  const date = extractDateFromArticle(scope);
  const tweetId = findStatusIdIn(container) || findStatusIdIn(scope);
  const text = quoteTextEl ? extractInline(quoteTextEl, null) : [];
  const articleCard = extractArticleCard(scope);
  // For article-card quotes the cover is what we want; don't double-render
  // it as a media item.
  const mediaExclude: Element[] = [];
  if (articleCard) {
    const coverEl =
      scope.querySelector('[data-testid="article-cover-image"]') ||
      scope.querySelector('img[alt="Article cover image"]')?.closest('a') ||
      scope.querySelector('img[alt="Article cover image"]');
    if (coverEl) mediaExclude.push(coverEl);
  }
  const media = extractMedia(scope, mediaExclude);

  const node: TweetNode = { type: 'tweet', author, date, tweetId, text, media };
  if (articleCard) node.articleCard = articleCard;
  if (quoteTextEl && isTextTruncated(quoteTextEl)) {
    node.truncated = true;
    if (node.tweetId && isAutoTranslatedTextEl(quoteTextEl)) {
      translatedIds?.add(node.tweetId);
    }
  }
  return node;
}
