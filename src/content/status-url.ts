// Canonicalize an x.com status permalink and locate one on a tweet <article>.
// A shared content-script leaf: the injector (button placement, harvest, context
// menu) and selection mode both need it, so it lives here to keep either from
// importing the other.

import { isNonPermalinkStatusLink, isOwnDescendant } from './dom';

export function normalizeStatusUrl(url: string): string | null {
  const m = url.match(/^(https?:\/\/(?:www\.)?x\.com\/[^/]+\/status\/\d+)/);
  return m ? m[1] : null;
}

export function getStatusUrl(article: Element): string | null {
  const isOwn = (el: Element): boolean => isOwnDescendant(article, el);

  // On a /status/<id> permalink page, the URL bar is authoritative for the
  // *outer* tweet. The article DOM may contain a quoted tweet whose own
  // link appears earlier in DOM order than the main tweet's — picking
  // the first link there would return the quoted tweet's URL.
  // So if the article element references the page's status id directly, trust
  // the URL bar instead of walking the DOM.
  if (window.location.pathname.includes('/status/')) {
    const pageUrl = normalizeStatusUrl(window.location.href);
    const id = pageUrl?.match(/status\/(\d+)/)?.[1];
    if (
      pageUrl &&
      id &&
      Array.from(article.querySelectorAll(`a[href*="/status/${id}"]`)).some(
        (a) => isOwn(a) && !isNonPermalinkStatusLink(article, a)
      )
    ) {
      return pageUrl;
    }
  }

  // x-web timeline cells carry `data-href="/<handle>/status/<id>"` on their
  // outer `[role="article"]` wrapper.
  const isNested = article.tagName === 'ARTICLE' && !!article.parentElement?.closest('article');
  if (!isNested) {
    const dataHref = article.closest('[role="article"][data-href]')?.getAttribute('data-href');
    if (dataHref && dataHref.includes('/status/')) {
      const full = dataHref.startsWith('http') ? dataHref : `https://x.com${dataHref}`;
      const norm = normalizeStatusUrl(full);
      if (norm) return norm;
    }
  }

  const timeLink = Array.from(article.querySelectorAll('a[href*="/status/"] time')).find(isOwn);
  const a = timeLink?.closest('a') as HTMLAnchorElement | null;
  if (a?.href) {
    const norm = normalizeStatusUrl(a.href);
    if (norm) return norm;
  }

  const ownStatusLinks = Array.from(article.querySelectorAll('a[href*="/status/"]')).filter(
    isOwn
  ) as HTMLAnchorElement[];
  const permalinkCandidates = ownStatusLinks.filter((l) => !isNonPermalinkStatusLink(article, l));
  const pools = permalinkCandidates.length > 0 ? [permalinkCandidates, ownStatusLinks] : [ownStatusLinks];
  for (const pool of pools) {
    const bare = pool.find((l) => /\/status\/\d+(?:[?#]|$)/.test(l.getAttribute('href') || ''));
    if (bare?.href) {
      const norm = normalizeStatusUrl(bare.href);
      if (norm) return norm;
    }
    const anyStatus = pool[0] || null;
    if (anyStatus?.href) {
      const norm = normalizeStatusUrl(anyStatus.href);
      if (norm) return norm;
    }
  }
  return null;
}
