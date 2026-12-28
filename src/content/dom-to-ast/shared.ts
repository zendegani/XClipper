import type { AuthorInfo } from '../../ast/types';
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
