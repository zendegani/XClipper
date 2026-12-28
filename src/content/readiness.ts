// Lightweight, strictly read-only active-tab readiness probe for Single export (#237).
// Inspects only the currently mounted DOM without scrolling, mutating nodes,
// triggering extraction, or sending background messages.

import type { SingleReadinessInfo } from '../types/messages';
import {
  SELECTORS,
  extractAuthor,
  extractAuthorFromArticle,
  extractTweetId,
  findOwnTweetText,
  getTweetStatusId,
  hasPostArticle,
  isArticlePage,
  isPromotedArticle,
  queryPostArticles,
  threadRun,
} from './dom';
import { linkCardContainer } from './dom-to-ast/cards';
import { canonicalVideoThumbUrl, extractMedia } from './dom-to-ast/media';
import { quotedTweetContainer } from './dom-to-ast/quote';

const MAX_SUMMARY_LENGTH = 120;

function formatHandle(raw: string | undefined): string | undefined {
  if (!raw || raw === 'unknown') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '@unknown') return undefined;
  return trimmed.startsWith('@') ? trimmed : `@${trimmed}`;
}

function truncateSummary(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (!normalized) return undefined;
  if (normalized.length <= MAX_SUMMARY_LENGTH) return normalized;
  return `${normalized.slice(0, MAX_SUMMARY_LENGTH - 1).trimEnd()}…`;
}

// Collect readable text from a tweet text container without mutating the DOM,
// preserving inline emoji <img alt="..."> text.
function readTextWithEmoji(el: Element): string {
  const parts: string[] = [];
  let length = 0;
  const limit = MAX_SUMMARY_LENGTH + 32;

  const walk = (node: Node): void => {
    if (length >= limit) return;
    if (node.nodeType === Node.TEXT_NODE) {
      const value = node.textContent || '';
      parts.push(value);
      length += value.length;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const elem = node as Element;
    if (elem.tagName === 'IMG') {
      const alt = elem.getAttribute('alt') || '';
      if (alt) {
        parts.push(alt);
        length += alt.length;
      }
      return;
    }
    for (const child of Array.from(elem.childNodes)) {
      walk(child);
      if (length >= limit) break;
    }
  };

  walk(el);
  return parts.join('');
}

function isIgnoredMediaSrc(src: string): boolean {
  return (
    !src ||
    src.includes('emoji') ||
    src.includes('profile_images') ||
    src.includes('hashflags')
  );
}

function countArticleMedia(): number {
  const seen = new Set<string>();

  const recordUrl = (raw: string | null | undefined): void => {
    if (!raw || isIgnoredMediaSrc(raw)) return;
    seen.add(canonicalVideoThumbUrl(raw));
  };

  // Cover / banner image
  const xwebHero = document.querySelector(`${SELECTORS.xwebArticleCover} img`);
  const rootArticle = hasPostArticle();
  const heroImg =
    xwebHero ||
    rootArticle?.querySelector(`${SELECTORS.tweetPhoto} img`) ||
    rootArticle?.querySelector('[data-testid="card.layoutLarge.media"] img');
  if (heroImg) {
    recordUrl((heroImg as HTMLImageElement).src || heroImg.getAttribute('src'));
  }

  // Inline body images and videos
  const bodyRoot =
    document.querySelector(SELECTORS.articleRichText) ||
    document.querySelector(SELECTORS.articleDraftContent) ||
    document.querySelector(SELECTORS.xwebArticleBody);

  if (bodyRoot) {
    bodyRoot.querySelectorAll('video').forEach((video) => {
      const nearestArticle = video.closest('article');
      if (nearestArticle && nearestArticle !== rootArticle) return;
      const poster = video.getAttribute('poster');
      if (poster) recordUrl(poster);
      else seen.add(`video:${seen.size}`);
    });
    bodyRoot.querySelectorAll('img').forEach((img) => {
      const nearestArticle = img.closest('article');
      if (nearestArticle && nearestArticle !== rootArticle) return;
      const alt = (img.getAttribute('alt') || '').trim();
      if (alt === 'Video thumbnail' || alt === 'Card image') return;
      recordUrl((img as HTMLImageElement).src || img.getAttribute('src'));
    });
  }

  return seen.size;
}

function probeArticle(): SingleReadinessInfo {
  const handle = formatHandle(extractAuthor().handle);
  const titleEl =
    document.querySelector(SELECTORS.articleTitle) ||
    document.querySelector(SELECTORS.xwebArticleTitle);
  const bodyEl =
    document.querySelector(SELECTORS.articleRichText) ||
    document.querySelector(SELECTORS.articleDraftContent) ||
    document.querySelector(SELECTORS.xwebArticleBody);
  const summary = truncateSummary(titleEl?.textContent || bodyEl?.textContent);
  const mediaCount = countArticleMedia();

  return {
    ready: true,
    kind: 'article',
    ...(handle ? { handle } : {}),
    ...(summary ? { summary } : {}),
    postCount: 1,
    mediaCount,
  };
}

function countTweetMedia(article: Element): number {
  const exclude: Element[] = [];
  const quoteContainer = quotedTweetContainer(article);
  const cardContainer = linkCardContainer(article);
  if (quoteContainer) exclude.push(quoteContainer);
  if (cardContainer) exclude.push(cardContainer);
  return extractMedia(article, exclude).length;
}

export function probeSingleReadiness(): SingleReadinessInfo {
  if (!/\/status\/\d+(?:\/|$)/.test(window.location.pathname)) {
    return { ready: false };
  }

  if (isArticlePage()) {
    return probeArticle();
  }

  const rawArticles = queryPostArticles().filter((a) => !isPromotedArticle(a));
  if (rawArticles.length === 0) {
    return { ready: false, needsReload: true };
  }
  const hosted = rawArticles.filter((a) => a.closest('[data-xclipper-rehydrate-host]'));
  const allArticles = hosted.length > 0 ? hosted : rawArticles;

  const tweetId = extractTweetId();
  const focal = allArticles.find((a) => getTweetStatusId(a) === tweetId);

  let threadArticles: Element[];
  let handle: string | undefined;
  if (focal) {
    const focalAuthor = extractAuthorFromArticle(focal);
    const { run } = threadRun(allArticles, focalAuthor.handle, (a) => a === focal);
    const seenIds = new Set<string>();
    threadArticles = (run.length > 0 ? run : [focal]).filter((a) => {
      const sid = getTweetStatusId(a);
      if (seenIds.has(sid)) return false;
      seenIds.add(sid);
      return true;
    });
    handle = formatHandle(extractAuthorFromArticle(threadArticles[0]).handle);
  } else {
    // On a scrolled long virtualized thread, X unmounts the root focal post
    // while later posts stay in DOM. Extraction walks back up to the focal post
    // on click (#182), so report ready from visible same-author posts instead
    // of locking out Single export with needsReload.
    const urlHandleMatch = window.location.pathname.match(/^\/([A-Za-z0-9_]+)\/status\//);
    const urlHandle = urlHandleMatch && urlHandleMatch[1].toLowerCase() !== 'i'
      ? `@${urlHandleMatch[1]}`
      : undefined;
    const sameAuthor = urlHandle
      ? allArticles.filter(
          (a) =>
            extractAuthorFromArticle(a).handle.replace(/^@/, '').toLowerCase() ===
            urlHandle.slice(1).toLowerCase()
        )
      : [];
    const seenIds = new Set<string>();
    threadArticles = sameAuthor.filter((a) => {
      const sid = getTweetStatusId(a);
      if (seenIds.has(sid)) return false;
      seenIds.add(sid);
      return true;
    });
    handle = urlHandle;
  }

  let summary: string | undefined;
  for (const post of threadArticles) {
    const textEl = findOwnTweetText(post);
    if (!textEl) continue;
    summary = truncateSummary(readTextWithEmoji(textEl));
    if (summary) break;
  }

  let mediaCount = 0;
  for (const post of threadArticles) {
    mediaCount += countTweetMedia(post);
  }

  const isScrolledThread = !focal && threadArticles.length > 0;
  return {
    ready: true,
    kind: threadArticles.length > 1 || isScrolledThread ? 'thread' : 'tweet',
    ...(handle ? { handle } : {}),
    ...(summary ? { summary } : {}),
    ...(threadArticles.length > 0 ? { postCount: threadArticles.length } : {}),
    mediaCount,
  };
}
