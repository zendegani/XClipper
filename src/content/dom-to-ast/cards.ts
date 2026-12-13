import type { LinkCardNode, ArticleCardNode } from '../../ast/types';
import { isOwnDescendant } from '../dom';
import { hostMatches } from '../../shared/media';

// ─── Link card (OG preview) ─────────────────────────────────────────

export function extractLinkCard(article: Element): LinkCardNode | undefined {
  const legacyWrapper = article.querySelector('[data-testid="card.wrapper"]');
  if (legacyWrapper) {
    return extractLegacyLinkCard(legacyWrapper);
  }
  return extractXwebLinkCard(article);
}

function extractLegacyLinkCard(wrapper: Element): LinkCardNode | undefined {
  if (wrapper.querySelector('[data-testid="cardPoll"]')) return undefined;

  const cardLink = wrapper.querySelector('a[href]');
  const href = cardLink?.getAttribute('href') || '';

  const detail = wrapper.querySelector(
    '[data-testid="card.layoutSmall.detail"], [data-testid="card.layoutLarge.detail"]'
  );
  const mediaBlock = wrapper.querySelector(
    '[data-testid="card.layoutSmall.media"], [data-testid="card.layoutLarge.media"]'
  );

  let domain = '';
  let title = '';
  let description = '';

  if (detail) {
    const detailDivs = detail.querySelectorAll('div[dir="auto"]');
    for (const d of detailDivs) {
      const t = d.textContent?.trim() || '';
      if (!t) continue;
      if (!domain) domain = t;
      else if (!title) title = t;
      else if (!description) description = t;
    }
  } else {
    // Media-only card: title overlays the image. The href is the t.co, so the
    // hostname would read "t.co" rather than the real destination (#126) —
    // X puts "<domain> <title>" in the media link's aria-label, so take the
    // domain from there and only fall back to the URL when that's missing.
    const overlay = mediaBlock?.querySelector('div[dir="ltr"], div[dir="auto"]');
    title = overlay?.textContent?.trim() || '';
    const label = mediaBlock?.querySelector('a[aria-label]')?.getAttribute('aria-label')?.trim() || '';
    if (title && label.endsWith(title)) domain = label.slice(0, -title.length).trim();
    if (!domain && href) {
      try {
        domain = new URL(href).hostname.replace(/^www\./, '');
      } catch { /* leave domain empty */ }
    }
  }

  if (!title) return undefined;

  let imageUrl: string | undefined;
  const previewImg = mediaBlock?.querySelector('img') as HTMLImageElement | null;
  if (previewImg?.src) {
    let src = previewImg.src;
    if (hostMatches(src, 'pbs.twimg.com')) {
      src = src.replace(/&name=\w+/, '&name=large');
    }
    imageUrl = src;
  }

  const node: LinkCardNode = { type: 'linkCard', url: href, title };
  if (description) node.description = description;
  if (imageUrl) node.imageUrl = imageUrl;
  if (domain) node.domain = domain;
  return node;
}

// x-web renders OG link cards as an `<a href="..." target="_blank">` carrying
// `<img alt="Card image">` and an overlaid title, followed by a sibling
// `<a href="...">From domain.com</a>`.
function findXwebLinkCardContainer(article: Element): Element | null {
  const cardImg = Array.from(article.querySelectorAll('img[alt="Card image"]')).find((img) =>
    isOwnDescendant(article, img)
  );
  if (!cardImg) return null;
  const cardLink = cardImg.closest('a[href]');
  if (!cardLink || !article.contains(cardLink)) return null;
  const parent = cardLink.parentElement;
  if (parent && article.contains(parent) && parent.querySelectorAll('a[href]').length <= 2) {
    return parent;
  }
  return cardLink;
}

function extractXwebLinkCard(article: Element): LinkCardNode | undefined {
  const wrapper = findXwebLinkCardContainer(article);
  if (!wrapper) return undefined;

  const links = Array.from(wrapper.querySelectorAll('a[href]')) as HTMLAnchorElement[];
  const cardLink = links.find((a) => a.querySelector('img[alt="Card image"]')) || links[0];
  if (!cardLink) return undefined;

  const rawHref = cardLink.getAttribute('href') || '';
  const href = cardLink.href || rawHref;
  const title = (cardLink.textContent || '').replace(/\s+/g, ' ').trim();
  if (!title) return undefined;

  let domain = '';
  const fromLink = links.find((a) => a !== cardLink);
  if (fromLink) {
    const t = (fromLink.textContent || '').trim();
    domain = t.replace(/^From\s+/i, '').trim();
  }
  if (!domain && href) {
    try {
      domain = new URL(href).hostname.replace(/^www\./, '');
    } catch { /* leave domain empty */ }
  }

  let imageUrl: string | undefined;
  const previewImg = cardLink.querySelector('img[alt="Card image"]') as HTMLImageElement | null;
  if (previewImg?.src) {
    let src = previewImg.src;
    if (hostMatches(src, 'pbs.twimg.com')) {
      src = src.replace(/&name=\w+/, '&name=large');
    }
    imageUrl = src;
  }

  const node: LinkCardNode = { type: 'linkCard', url: href, title };
  if (imageUrl) node.imageUrl = imageUrl;
  if (domain) node.domain = domain;
  return node;
}

// ─── Article card (X long-form preview) ────────────────────────────
//
// X article cards appear in two places:
//   1. Tweet quote position — wrapped in div[role="link"], beside an
//      avatar + author header. quotedTweetContainer() picks them up via
//      the fallback path below (an article quote has no tweetText).
//   2. Inline in an article body (`twitterArticleRichTextView` / `x-article-body`)
//      — sits as a sibling block among paragraphs. articleBlockToNodes() emits it.
//
// Legacy DOM hook is `data-testid="article-cover-image"`; x-web renders an
// `<img alt="Article cover image">` inside an article-card anchor.
export function extractArticleCard(scope: Element): ArticleCardNode | undefined {
  const legacyCover = scope.querySelector('[data-testid="article-cover-image"]');
  if (legacyCover) {
    return extractLegacyArticleCard(scope, legacyCover);
  }
  return extractXwebArticleCard(scope);
}

function extractLegacyArticleCard(scope: Element, coverEl: Element): ArticleCardNode | undefined {
  // Title + description live in the two text divs that follow the cover.
  // Walk siblings of the cover's parent to find them — works for both the
  // quote-position layout and the article-body layout, even though their
  // wrapping divs differ slightly.
  const cardRoot = coverEl.parentElement?.parentElement || coverEl.parentElement;
  let title = '';
  let description = '';
  if (cardRoot) {
    const textDivs = cardRoot.querySelectorAll('div[dir="auto"]');
    for (const d of textDivs) {
      const t = d.textContent?.trim() || '';
      if (!t) continue;
      // Skip the "Article" badge text — it always equals "Article" exactly.
      if (t === 'Article') continue;
      if (!title) title = t;
      else if (!description) description = t;
    }
  }
  if (!title) return undefined;

  // Image: prefer the <img src>; fall back to the background-image URL.
  let imageUrl: string | undefined;
  const imgEl = coverEl.querySelector('img') as HTMLImageElement | null;
  if (imgEl?.src) imageUrl = imgEl.src;
  else {
    const bg = coverEl.querySelector('[style*="background-image"]') as HTMLElement | null;
    const m = bg?.getAttribute('style')?.match(/background-image:\s*url\(["']?([^"')]+)["']?\)/);
    if (m) imageUrl = m[1];
  }
  if (imageUrl && hostMatches(imageUrl, 'pbs.twimg.com')) {
    imageUrl = imageUrl.replace(/&name=\w+/, '&name=large');
  }

  // URL: X article quotes wrap in a div[role="link"] without a real href.
  // If a real <a href> exists in the card we honor it; otherwise leave url
  // unset and the renderer omits the link wrapper.
  let url: string | undefined;
  const anchor = scope.querySelector('a[href]') as HTMLAnchorElement | null;
  if (anchor?.href && /\/article\//.test(anchor.href)) url = anchor.href;

  const node: ArticleCardNode = { type: 'articleCard', title };
  if (description) node.description = description;
  if (imageUrl) node.imageUrl = imageUrl;
  if (url) node.url = url;
  return node;
}

function extractXwebArticleCard(scope: Element): ArticleCardNode | undefined {
  const coverImg = Array.from(scope.querySelectorAll('img[alt="Article cover image"]')).find(
    (img) => !img.closest('[data-article-part="cover"]')
  ) as HTMLImageElement | undefined;
  if (!coverImg) return undefined;

  const cardRoot = coverImg.closest('a[href]') || coverImg.closest('div[role="link"]') || scope;
  let title = '';
  let description = '';
  const textDivs = cardRoot.querySelectorAll('div[dir="auto"], .font-article');
  for (const d of textDivs) {
    const t = d.textContent?.trim() || '';
    if (!t || t === 'Article') continue;
    if (!title) title = t;
    else if (!description && t !== title) description = t;
  }
  if (!title) return undefined;

  let imageUrl: string | undefined;
  if (coverImg.src) {
    imageUrl = hostMatches(coverImg.src, 'pbs.twimg.com')
      ? coverImg.src.replace(/&name=\w+/, '&name=large')
      : coverImg.src;
  }

  let url: string | undefined;
  const anchor = (cardRoot.tagName === 'A' ? cardRoot : cardRoot.querySelector('a[href]')) as HTMLAnchorElement | null;
  if (anchor?.href && /\/article\//.test(anchor.href)) url = anchor.href;

  const node: ArticleCardNode = { type: 'articleCard', title };
  if (description) node.description = description;
  if (imageUrl) node.imageUrl = imageUrl;
  if (url) node.url = url;
  return node;
}

export function linkCardContainer(article: Element): Element | null {
  const wrapper = article.querySelector('[data-testid="card.wrapper"]');
  if (wrapper) {
    if (wrapper.querySelector('[data-testid="cardPoll"]')) return null;
    return wrapper;
  }
  return findXwebLinkCardContainer(article);
}
