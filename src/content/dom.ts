export const SELECTORS = {
  // Article-specific (long-form / Notes)
  articleTitle: '[data-testid="twitter-article-title"]',
  articleRichText: '[data-testid="twitterArticleRichTextView"]',
  articleDraftContent: '[data-testid="longformRichTextComponent"]',
  articleCodeBlock: '[data-testid="markdown-code-block"]',
  // x-web (new React/Relay/XDS frontend) article hooks
  xwebArticleTitle: '[data-article-part="title"]',
  xwebArticleBody: '[data-article-part="body"]',
  xwebArticleCover: '[data-article-part="cover"]',
  // Tweet-specific
  tweetText: '[data-testid="tweetText"]',
  xwebTweetTextLang: 'div[dir="auto"][lang]',
  xwebTweetTextChirp: 'div[dir="auto"].letterforms-chirp',
  xwebTweetTextId: '[id$="-text"]',
  userName: '[data-testid="User-Name"]',
  tweetPhoto: '[data-testid="tweetPhoto"]',
  // Engagement & UI elements to strip
  engagementGroup: '[role="group"]',
  followButton: '[data-testid$="-follow"]',
  caret: '[data-testid="caret"]',
  readMore: '[data-testid="tweet-text-show-more-link"]',
} as const;

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isArticlePage(): boolean {
  return !!(
    document.querySelector(SELECTORS.articleTitle) ||
    document.querySelector(SELECTORS.articleRichText) ||
    document.querySelector(SELECTORS.articleDraftContent) ||
    document.querySelector(SELECTORS.xwebArticleTitle) ||
    document.querySelector(SELECTORS.xwebArticleBody)
  );
}

// True when `el` belongs to `scope` directly, not to a nested <article>
// (a quoted tweet or an embedded tweet inside an article) or to the
// `[role="link"]` card wrapping that nested <article> (e.g. x-web's sibling
// `<a aria-hidden="true" href="/quoted/status/...">` overlay link).
export function isOwnDescendant(scope: Element, el: Element): boolean {
  if (scope.tagName !== 'ARTICLE') return true;
  if (el.closest('article') !== scope) return false;
  let linkWrap = el.closest('[role="link"]');
  while (linkWrap && scope.contains(linkWrap) && linkWrap !== scope) {
    const dataHref = linkWrap.getAttribute('data-href') || '';
    if (linkWrap.querySelector('article') || dataHref.includes('/status/')) return false;
    linkWrap = linkWrap.parentElement?.closest('[role="link"]') ?? null;
  }
  return true;
}

// Legacy x.com marks every post with `article[role="article"]`. The rebuilt
// x-web frontend drops `role="article"` from <article> (putting it on a parent
// <div> for timeline cells and omitting it on the focal post), uses nested
// <article> for quoted/embedded tweets, and streams SSR Suspense templates in
// `<div hidden id="S:...">` — filter nested and hidden ones out here.
export function queryPostArticles(root: ParentNode = document): Element[] {
  const legacy = root.querySelectorAll('article[role="article"]');
  if (legacy.length > 0) return Array.from(legacy);
  return Array.from(root.querySelectorAll('article')).filter(
    (a) => !a.parentElement?.closest('article') && !a.closest('[hidden]')
  );
}

export function hasPostArticle(root: ParentNode = document): Element | null {
  return root.querySelector('article[role="article"]') || queryPostArticles(root)[0] || null;
}

export function closestPostArticle(target: Element | null): Element | null {
  const legacy = target?.closest?.('article[role="article"]');
  if (legacy) return legacy;
  let cur = target?.closest?.('article') ?? null;
  while (cur?.parentElement?.closest?.('article')) {
    cur = cur.parentElement.closest('article');
  }
  return cur;
}

// Decode a Twitter/X Snowflake status ID to its UTC ISO timestamp (to the
// second, matching legacy `<time datetime>` precision). Needed on x-web, which
// dropped `<time>` tags in favor of client-formatted relative/local text.
const TWITTER_EPOCH_MS = 1288834974657n;
export function snowflakeToIso(id: string): string | null {
  if (!/^\d{15,22}$/.test(id)) return null;
  try {
    const ms = Number((BigInt(id) >> 22n) + TWITTER_EPOCH_MS);
    if (!Number.isFinite(ms) || ms <= 0) return null;
    return new Date(Math.floor(ms / 1000) * 1000).toISOString();
  } catch {
    return null;
  }
}

// Find a post's engagement action bar (`role="group"`), skipping nested
// articles and x-web's video player containers (which also use `role="group"`
// with `aria-label="Video"`).
export function findActionBar(scope: Element | Document): Element | null {
  const isDoc = scope.nodeType === 9;
  const articleScope = isDoc ? hasPostArticle(scope) : (scope as Element);
  const root = articleScope || scope;
  const groups = Array.from(root.querySelectorAll('[role="group"]'));
  const own = articleScope && articleScope.tagName === 'ARTICLE'
    ? groups.filter((g) => isOwnDescendant(articleScope, g))
    : groups;

  // Prefer explicit x-web engagement bar or legacy `id^="id__"` bar.
  const explicit = own.find(
    (g) => g.querySelector('[data-engagement-action]') || g.id.startsWith('id__')
  );
  if (explicit) return explicit;

  // Fallback: first non-Video role="group" with a metric aria-label or any
  // non-Video role="group" (legacy tests without id__ or data-engagement-action).
  return (
    own.find((g) => {
      const label = (g.getAttribute('aria-label') || '').trim().toLowerCase();
      return label !== '' && label !== 'video';
    }) ||
    own.find((g) => (g.getAttribute('aria-label') || '').trim().toLowerCase() !== 'video') ||
    null
  );
}

export function extractDate(): string {
  const post = hasPostArticle();
  const timeEl = post
    ? Array.from(post.querySelectorAll('time')).find((t) => isOwnDescendant(post, t))
    : document.querySelector('article[role="article"] time');
  if (timeEl) {
    const datetime = timeEl.getAttribute('datetime');
    if (datetime) return datetime;
    return timeEl.textContent?.trim() || '';
  }
  const fromSnowflake = snowflakeToIso(extractTweetId());
  if (fromSnowflake) return fromSnowflake;
  return new Date().toISOString();
}

export function extractTweetId(): string {
  const match = window.location.pathname.match(/\/status\/(\d+)/);
  return match?.[1] || 'unknown';
}

// True when a status anchor inside `article` is not the post's own permalink
// (hidden overlay link, inline URL pasted in tweet body, or reused-video
// attribution pill inside a Video player container).
export function isNonPermalinkStatusLink(article: Element, a: Element): boolean {
  if (a.getAttribute('aria-hidden') === 'true') return true;
  const textWrap = a.closest(
    `${SELECTORS.tweetText}, ${SELECTORS.xwebTweetTextLang}, ${SELECTORS.xwebTweetTextChirp}, ${SELECTORS.xwebTweetTextId}`
  );
  if (textWrap && article.contains(textWrap)) return true;
  const mediaOverlay = a.closest('[role="group"][aria-label="Video"], [inert]');
  if (mediaOverlay && article.contains(mediaOverlay)) return true;
  return false;
}

// Stable ID for a tweet article, derived from its timestamp permalink.
export function getTweetStatusId(article: Element): string {
  const timeLinks = Array.from(article.querySelectorAll('a[href*="/status/"] time')).filter((t) =>
    isOwnDescendant(article, t)
  );
  if (timeLinks[0]) {
    const href = timeLinks[0].closest('a')?.getAttribute('href') || '';
    const m = href.match(/\/status\/(\d+)/);
    if (m) return m[1];
  }
  // x-web puts `data-href="/<handle>/status/<id>"` on the wrapper around
  // timeline/reply cells (`role="article"`) and quoted/embedded cards (`role="link"`).
  const isNested = article.tagName === 'ARTICLE' && !!article.parentElement?.closest('article');
  const hrefHolder = isNested
    ? article.parentElement?.closest('[role="link"][data-href]')
    : article.closest('[role="article"][data-href]') || article.closest('[data-xclipper-href]');
  const wrapperHref =
    hrefHolder?.getAttribute('data-href') || hrefHolder?.getAttribute('data-xclipper-href') || '';
  const wrapperMatch = wrapperHref.match(/\/status\/(\d+)/);
  if (wrapperMatch) return wrapperMatch[1];

  // x-web focal/embedded posts carry a bare `/<handle>/status/<id>` timestamp
  // anchor (no `<time>` child). Prefer visible non-body bare status links over
  // `/photo/`, inline tweet links, or video attribution pills.
  const ownStatusLinks = Array.from(article.querySelectorAll('a[href*="/status/"]')).filter((a) =>
    isOwnDescendant(article, a)
  );
  const permalinkCandidates = ownStatusLinks.filter((a) => !isNonPermalinkStatusLink(article, a));
  const pools = permalinkCandidates.length > 0 ? [permalinkCandidates, ownStatusLinks] : [ownStatusLinks];

  for (const pool of pools) {
    const timeIdLink = pool.find((a) => a.id.endsWith('-time'));
    if (timeIdLink) {
      const m = (timeIdLink.getAttribute('href') || '').match(/\/status\/(\d+)(?:[?#]|$)/);
      if (m) return m[1];
    }
    for (const a of pool) {
      const href = a.getAttribute('href') || '';
      const m = href.match(/\/status\/(\d+)(?:[?#]|$)/);
      if (m) return m[1];
    }
    const analyticsLink = pool.find((a) =>
      (a.getAttribute('href') || '').includes('/analytics')
    );
    if (analyticsLink) {
      const href = analyticsLink.getAttribute('href') || '';
      const m = href.match(/\/status\/(\d+)/);
      if (m) return m[1];
    }
    for (const a of pool) {
      const href = a.getAttribute('href') || '';
      const m = href.match(/\/status\/(\d+)/);
      if (m) return m[1];
    }
  }
  const textEl = findOwnTweetText(article);
  return textEl?.textContent?.trim().slice(0, 80) || Math.random().toString();
}

// Own tweet text element for a post: legacy `[data-testid="tweetText"]`,
// x-web `div[dir="auto"][lang]`, or — when X auto-translates a post and drops
// `lang` (#206) — an own `div[dir="auto"]` carrying `letterforms-chirp` or a
// `...-text` span (never inside an anchor or `aria-hidden="true"`, which
// excludes author names, link/article cards, and the reply-composer mirror).
export function findOwnTweetText(article: Element): Element | null {
  const legacy = article.querySelector(SELECTORS.tweetText);
  if (legacy) return legacy;

  const isOwnedVisibleText = (el: Element): boolean => {
    if (!isOwnDescendant(article, el)) return false;
    const link = el.closest('a');
    if (link && article.contains(link)) return false;
    const hidden = el.closest('[aria-hidden="true"]');
    if (hidden && article.contains(hidden)) return false;
    return true;
  };

  const langDiv = Array.from(article.querySelectorAll(SELECTORS.xwebTweetTextLang)).find(
    isOwnedVisibleText
  );
  if (langDiv) return langDiv;

  const chirpDiv = Array.from(article.querySelectorAll(SELECTORS.xwebTweetTextChirp)).find(
    isOwnedVisibleText
  );
  if (chirpDiv) return chirpDiv;

  const idText = Array.from(article.querySelectorAll(SELECTORS.xwebTweetTextId)).find(
    isOwnedVisibleText
  );
  if (idText) {
    const wrap = idText.closest('div[dir="auto"]');
    return wrap && article.contains(wrap) && isOwnedVisibleText(wrap) ? wrap : idText;
  }
  return null;
}

// x-web omits `lang` on auto-translated tweet text containers (#206).
export function isAutoTranslatedTextEl(textEl: Element): boolean {
  return !textEl.matches(SELECTORS.tweetText) && !textEl.hasAttribute('lang');
}

// In x-web's Grok auto-translation banner (immediately preceding `textEl`),
// locate the "Show original" / "Show translation" toggle button while skipping
// the "About automatic translation" dialog trigger.
export function findGrokOriginalToggle(textEl: Element): HTMLElement | null {
  const banner = textEl.previousElementSibling;
  if (!banner?.querySelector('[data-icon="icon-logo-grok"]')) return null;
  const btn = Array.from(banner.querySelectorAll('button')).find(
    (b) => !b.hasAttribute('aria-haspopup') && b.getAttribute('data-slot') !== 'xds-button'
  );
  return btn ? (btn as HTMLElement) : null;
}

// The thread author's run of posts around an anchor, in page order: their
// posts directly above it and their continuation below, bounded by another
// author's post on either side. Not simply the top of the page — for a reply,
// X lists the posts it replies to first (issue #153). `ended` is set once a
// post after the run was seen, i.e. the thread is complete. Tombstones
// (hidden / deleted posts) resolve to "unknown" and are skipped, not treated
// as a boundary. Empty when no anchor is on the page.
export function threadRun(
  articles: Element[],
  handle: string,
  isAnchor: (article: Element) => boolean
): { run: Element[]; ended: boolean } {
  const bare = (h: string) => h.replace(/^@/, '').toLowerCase();
  const target = bare(handle);
  let run: Element[] = [];
  let anchored = false;
  for (const article of articles) {
    const h = extractAuthorFromArticle(article).handle;
    if (h === 'unknown') continue;
    if (bare(h) !== target) {
      if (anchored) return { run, ended: true };
      run = [];
      continue;
    }
    run.push(article);
    if (isAnchor(article)) anchored = true;
  }
  return { run: anchored ? run : [], ended: false };
}

export function cleanContentClone(container: Element): Element {
  const clone = container.cloneNode(true) as Element;

  clone.querySelectorAll('[role="group"]').forEach((el) => el.remove());
  clone.querySelectorAll('[data-testid$="-follow"]').forEach((el) => el.remove());
  clone.querySelectorAll('[data-testid="caret"]').forEach((el) => el.remove());
  clone
    .querySelectorAll('[data-testid="tweet-text-show-more-link"]')
    .forEach((el) => el.remove());

  clone.querySelectorAll('[aria-label="Share post"]').forEach((el) => el.remove());
  clone.querySelectorAll('[aria-label="Bookmark"]').forEach((el) => el.remove());
  clone.querySelectorAll('[data-testid="bookmark"]').forEach((el) => el.remove());

  clone.querySelectorAll('a[href*="/subscribe"]').forEach((el) => {
    const parent = el.closest('div[role="link"]') || el.parentElement;
    parent?.remove();
  });

  clone.querySelectorAll('button, nav, [role="navigation"]').forEach((el) => el.remove());

  clone.querySelectorAll('[aria-hidden="true"]').forEach((el) => {
    if (!el.querySelector('img') && el.tagName !== 'IMG') {
      el.remove();
    }
  });

  return clone;
}

export function extractAuthor(): { name: string; handle: string } {
  const userNameEl = document.querySelector(SELECTORS.userName);
  if (userNameEl) return parseAuthorFromElement(userNameEl);
  const post = hasPostArticle();
  if (post) return extractAuthorFromArticle(post);
  return { name: 'Unknown', handle: 'unknown' };
}

export function extractAuthorFromArticle(
  article: Element
): { name: string; handle: string } {
  const userNameEl = Array.from(article.querySelectorAll(SELECTORS.userName)).find((el) =>
    isOwnDescendant(article, el)
  );
  if (userNameEl) return parseAuthorFromElement(userNameEl);

  // x-web wraps avatar + display name + @handle in `[data-anchor-to-hovered-child]`
  // (focal, reply, quote, and embedded posts) and labels non-focal headers with
  // `[id$="-author"]`.
  const xwebHeader =
    Array.from(article.querySelectorAll('[id$="-author"]')).find((el) =>
      isOwnDescendant(article, el)
    ) ||
    Array.from(article.querySelectorAll('[data-anchor-to-hovered-child]')).find((el) =>
      isOwnDescendant(article, el)
    );
  if (xwebHeader) return parseAuthorFromElement(xwebHeader);

  return { name: 'Unknown', handle: 'unknown' };
}

function parseAuthorFromElement(userNameEl: Element): { name: string; handle: string } {
  const links = userNameEl.querySelectorAll('a');
  let name = 'Unknown';
  let handle = 'unknown';

  for (const link of links) {
    const text = link.textContent?.trim() || '';
    if (text.startsWith('@')) {
      handle = text;
    } else if (text && name === 'Unknown') {
      name = text;
    }
  }

  if (handle === 'unknown') {
    for (const link of links) {
      const href = link.getAttribute('href') || '';
      const match = href.match(/^\/([A-Za-z0-9_]+)$/);
      if (match) {
        handle = `@${match[1]}`;
        break;
      }
    }
  }

  // Fallback: quoted-tweet blocks wrap the whole quote in an outer link, so the
  // inner name / handle render as plain spans (zero <a> tags). Parse from text.
  if (name === 'Unknown' || handle === 'unknown' || isTimestampLabel(name)) {
    const txt = (userNameEl.textContent || '').replace(/\s+/g, ' ').trim();
    const handleMatch = txt.match(/@[A-Za-z0-9_]+/);
    if (handleMatch && handle === 'unknown') handle = handleMatch[0];
    if (handleMatch && (name === 'Unknown' || isTimestampLabel(name))) {
      const idx = handleMatch ? txt.indexOf(handleMatch[0]) : -1;
      const nameText = idx > 0 ? txt.slice(0, idx).trim() : txt;
      if (nameText) name = nameText;
    }
  }

  return { name, handle };
}

function isTimestampLabel(value: string): boolean {
  return /^(?:\d+[smhd]|\d+[smhd]\s|[A-Z][a-z]{2}\s+\d{1,2}|\d{1,2}:\d{2}\s*(?:AM|PM)?)$/.test(value.trim());
}
