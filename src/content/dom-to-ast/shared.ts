import type { AuthorInfo, TweetNode } from '../../ast/types';
import {
  SELECTORS,
  getTweetStatusId,
  isOwnDescendant,
  snowflakeToIso,
} from '../dom';

export function stripHandlePrefix(a: { name: string; handle: string }): AuthorInfo {
  return {
    name: a.name,
    handle: a.handle.startsWith('@') ? a.handle.slice(1) : a.handle,
  };
}

// X previews every post on a permalink except the requested one: the text
// stops at about 280 characters and a "Show more" button follows it. Legacy X
// puts it as a sibling (`tweet-text-show-more-link`); x-web puts a `<button>`
// labelled "Show more" directly inside the text div.
export function isTextTruncated(textEl: Element): boolean {
  if (textEl.nextElementSibling?.matches(SELECTORS.readMore) === true) return true;
  return Array.from(textEl.querySelectorAll('button')).some(
    (b) => /^show more$/i.test((b.textContent || '').trim())
  );
}

// Tracks truncated TweetNodes whose DOM text was auto-translated by X
// (x-web drops `lang` on auto-translated text containers, #206). Stored
// out-of-band so TweetNode stays strictly JSON-serializable and snapshots
// stay unchanged; consumed by fillTruncatedText() in content.ts.
const autoTranslatedNodes = new WeakSet<TweetNode>();

export function markIfAutoTranslated(node: TweetNode, textEl: Element | null): void {
  if (textEl && !textEl.matches(SELECTORS.tweetText) && !textEl.hasAttribute('lang')) {
    autoTranslatedNodes.add(node);
  }
}

export function isAutoTranslatedNode(node: TweetNode): boolean {
  return autoTranslatedNodes.has(node);
}

export function extractDateFromArticle(article: Element): string {
  const timeEl = Array.from(article.querySelectorAll('time')).find((t) =>
    isOwnDescendant(article, t)
  );
  if (timeEl) {
    const datetime = timeEl.getAttribute('datetime');
    if (datetime) return datetime;
    return timeEl.textContent?.trim() || '';
  }
  return snowflakeToIso(getTweetStatusId(article)) || '';
}
