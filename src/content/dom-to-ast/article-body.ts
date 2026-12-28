import type {
  Document,
  ArticleNode,
  Block,
  BlockquoteNode,
  TweetNode,
  ImageNode,
  VideoNode,
  HeadingNode,
  ListNode,
  ListItemNode,
  CodeBlockNode,
  ParagraphNode,
  ThematicBreakNode,
  TableNode,
  TableRowNode,
} from '../../ast/types';
import { SELECTORS, extractAuthor, extractDate, extractEngagementMetadata, extractTweetId } from '../dom';
import { hostMatches } from '../../shared/media';
import { VIDEO_THUMB_RE, canonicalVideoThumbUrl } from './media';
import { stripHandlePrefix } from './shared';
import { extractArticleInline } from './inline';
import { extractArticleCard } from './cards';
import { articleToTweetNode } from './tweet-node';

export function articleDocument(translatedIds?: Set<string>): Document {
  const author = stripHandlePrefix(extractAuthor());
  const date = extractDate();
  const tweetId = extractTweetId();
  const sourceUrl = `https://x.com${window.location.pathname.replace(/\/$/, '')}`;
  const engagement = extractEngagementMetadata(document);

  const titleEl =
    document.querySelector(SELECTORS.articleTitle) ||
    document.querySelector(SELECTORS.xwebArticleTitle);
  const title = titleEl?.textContent?.trim() || undefined;

  const banner = extractArticleBanner();
  const children = extractArticleBlocks(translatedIds);

  const articleNode: ArticleNode = { type: 'article', children };
  if (banner) articleNode.banner = banner;

  return {
    version: 1,
    metadata: {
      type: 'article',
      sourceUrl,
      tweetId,
      author,
      date,
      ...(title ? { title } : {}),
      ...(engagement ? { engagement } : {}),
    },
    body: articleNode,
  };
}

function extractArticleBanner(): ImageNode | undefined {
  const xwebHero = document.querySelector(`${SELECTORS.xwebArticleCover} img`);
  const articleEl = document.querySelector('article[role="article"]');
  const heroImg = xwebHero
    || articleEl?.querySelector(`${SELECTORS.tweetPhoto} img`)
    || articleEl?.querySelector('[data-testid="card.layoutLarge.media"] img');
  if (!heroImg) return undefined;
  let src = (heroImg as HTMLImageElement).src || '';
  if (!src) return undefined;
  if (src.includes('emoji') || src.includes('profile_images') || src.includes('hashflags')) {
    return undefined;
  }
  if (hostMatches(src, 'pbs.twimg.com')) {
    src = src.replace(/&name=\w+/, '&name=large');
  }
  return { type: 'image', url: src };
}

function extractArticleBlocks(translatedIds?: Set<string>): Block[] {
  const richTextView = document.querySelector(SELECTORS.articleRichText);
  if (richTextView) {
    const draftContent = richTextView.querySelector(SELECTORS.articleDraftContent) || richTextView;
    const dataContents = draftContent.querySelector('[data-contents]') || draftContent;

    const out: Block[] = [];
    for (const block of Array.from(dataContents.children)) {
      const nodes = articleBlockToNodes(block as HTMLElement, translatedIds);
      out.push(...nodes);
    }
    return out;
  }

  const xwebBody = document.querySelector(SELECTORS.xwebArticleBody);
  if (xwebBody) {
    const root = xwebBody.querySelector('.x-article-body') || xwebBody;
    return extractXwebArticleBlocks(root, translatedIds);
  }

  throw new Error('domToAst: article rich-text view missing');
}

function extractXwebArticleBlocks(root: Element, translatedIds?: Set<string>): Block[] {
  const out: Block[] = [];
  for (const child of Array.from(root.children)) {
    const el = child as HTMLElement;
    const tag = el.tagName;
    if (tag === 'STYLE' || tag === 'SCRIPT') continue;
    // x-web wraps runs of prose blocks in `<div class="contents ...">`.
    if (tag === 'DIV' && el.classList.contains('contents')) {
      out.push(...extractXwebArticleBlocks(el, translatedIds));
      continue;
    }
    out.push(...xwebArticleBlockToNodes(el, translatedIds));
  }
  return out;
}

function xwebArticleBlockToNodes(block: HTMLElement, translatedIds?: Set<string>): Block[] {
  const tag = block.tagName;

  // Code block (`<div class="x-article-code" data-language="...">` or `<pre>`).
  const preEl = tag === 'PRE' ? block : block.querySelector('pre');
  if (block.classList.contains('x-article-code') || (preEl && !block.querySelector('article'))) {
    const codeEl = preEl?.querySelector('code') || block.querySelector('code');
    const lang =
      block.getAttribute('data-language') ||
      codeEl?.className?.match(/language-(\w+)/)?.[1] ||
      '';
    const codeSource = codeEl || preEl;
    const value = (codeSource?.textContent || '').replace(/\s+$/, '');
    const node: CodeBlockNode = { type: 'code', value };
    if (lang) node.lang = lang;
    return [node];
  }

  if (tag === 'HR' || block.querySelector('[role="separator"]')) {
    return [{ type: 'thematicBreak' } satisfies ThematicBreakNode];
  }

  const tableEl = tag === 'TABLE' ? block : block.querySelector('table');
  if (tableEl && !block.querySelector('article')) {
    const table = tableToNode(tableEl);
    return table ? [table] : [];
  }

  // x-web renders Draft.js header-one as <h2> and header-two as <h3> because
  // <h1> is the article title. Map back to depths 1 / 2 to match existing AST.
  if (tag === 'H1' || tag === 'H2') {
    const text = block.textContent?.trim() || '';
    if (!text) return [];
    return [{ type: 'heading', depth: 1, children: [{ type: 'text', value: text }] } satisfies HeadingNode];
  }
  if (tag === 'H3' || tag === 'H4') {
    const text = block.textContent?.trim() || '';
    if (!text) return [];
    return [{ type: 'heading', depth: 2, children: [{ type: 'text', value: text }] } satisfies HeadingNode];
  }

  if (tag === 'UL' || tag === 'OL') {
    const items: ListItemNode[] = [];
    for (const li of block.querySelectorAll(':scope > li')) {
      const inline = extractArticleInline(li);
      if (inline.length === 0) continue;
      items.push({ type: 'listItem', children: [{ type: 'paragraph', children: inline }] });
    }
    return items.length > 0
      ? [{ type: 'list', ordered: tag === 'OL', children: items } satisfies ListNode]
      : [];
  }

  if (tag === 'BLOCKQUOTE') {
    const inline = extractArticleInline(block);
    if (inline.length === 0) return [];
    return [{
      type: 'blockquote',
      children: [{ type: 'paragraph', children: inline }],
    } satisfies BlockquoteNode];
  }

  // Embedded tweet inside an article body.
  const embeddedArticle = block.querySelector('article');
  if (embeddedArticle) {
    return [articleToTweetNode(embeddedArticle, translatedIds)];
  }

  // Embedded X Article card.
  if (block.querySelector('img[alt="Article cover image"]')) {
    const card = extractArticleCard(block);
    return card ? [card] : [];
  }

  // Video block before image/figure so video thumbnails stay video nodes.
  const video = findArticleBlockVideo(block);
  if (video) return [video];

  // Media figure or article media permalink image.
  const articleMediaImg = findArticleMediaImage(block);
  if (articleMediaImg) return [articleMediaImg];

  if (tag === 'FIGURE') {
    const img = findArticleBlockImage(block);
    return img ? [img] : [];
  }

  const img = findArticleBlockImage(block);
  if (img && blockHasOnlyImage(block)) {
    return [img];
  }

  const inline = extractArticleInline(block);
  if (inline.length === 0) return [];
  return [{ type: 'paragraph', children: inline } satisfies ParagraphNode];
}

// X renders an article's blocks with a `-narrow` class variant when the
// column is narrow (`longform-header-two-narrow`), and classList.contains is
// exact-token, so checking the plain name alone silently loses every heading
// and list item at that width — they degrade to paragraphs. Match both.
function hasLongformBlock(block: HTMLElement, name: string): boolean {
  return block.classList.contains(name)
    || block.classList.contains(`${name}-narrow`)
    || !!block.querySelector(`.${name}, .${name}-narrow`);
}

function articleBlockToNodes(block: HTMLElement, translatedIds?: Set<string>): Block[] {
  // Code block — must check before separator (both use <section>).
  const codeBlock = block.querySelector('[data-testid="markdown-code-block"]')
    || (block.getAttribute('data-testid') === 'markdown-code-block' ? block : null);
  if (codeBlock) {
    const codeEl = codeBlock.querySelector('code');
    const langFromClass = codeEl?.className?.match(/language-(\w+)/)?.[1] || '';
    const langLabel = codeBlock.querySelector('[class*="r-1aiqnjv"]');
    const lang = langFromClass || langLabel?.textContent?.trim() || '';
    const preEl = codeBlock.querySelector('pre');
    const codeSource = preEl?.querySelector('code') || preEl;
    const value = (codeSource?.textContent || '').replace(/\s+$/, '');
    const node: CodeBlockNode = { type: 'code', value };
    if (lang) node.lang = lang;
    return [node];
  }

  if (block.querySelector('[role="separator"]')) {
    return [{ type: 'thematicBreak' } satisfies ThematicBreakNode];
  }

  // Table — like code blocks and separators, X wraps it in a non-editable
  // <section> block. Without this branch it falls through to the paragraph
  // fallback, which concatenates every cell into one unreadable run.
  const tableEl = block.querySelector('table') || (block.tagName === 'TABLE' ? block : null);
  if (tableEl) {
    const table = tableToNode(tableEl);
    return table ? [table] : [];
  }

  const hasH1 = hasLongformBlock(block, 'longform-header-one');
  if (hasH1) {
    const text = block.textContent?.trim() || '';
    if (!text) return [];
    const node: HeadingNode = { type: 'heading', depth: 1, children: [{ type: 'text', value: text }] };
    return [node];
  }

  const hasH2 = hasLongformBlock(block, 'longform-header-two');
  if (hasH2) {
    const text = block.textContent?.trim() || '';
    if (!text) return [];
    const node: HeadingNode = { type: 'heading', depth: 2, children: [{ type: 'text', value: text }] };
    return [node];
  }

  if (block.tagName === 'UL') {
    const items: ListItemNode[] = [];
    for (const li of block.querySelectorAll(
      '.longform-unordered-list-item, .longform-unordered-list-item-narrow'
    )) {
      const inline = extractArticleInline(li);
      if (inline.length === 0) continue;
      items.push({ type: 'listItem', children: [{ type: 'paragraph', children: inline }] });
    }
    return items.length > 0 ? [{ type: 'list', ordered: false, children: items } satisfies ListNode] : [];
  }

  if (
    block.classList.contains('longform-unordered-list-item')
    || block.classList.contains('longform-unordered-list-item-narrow')
  ) {
    const inline = extractArticleInline(block);
    if (inline.length === 0) return [];
    return [{
      type: 'list',
      ordered: false,
      children: [{ type: 'listItem', children: [{ type: 'paragraph', children: inline }] }],
    } satisfies ListNode];
  }

  if (block.tagName === 'OL') {
    const items: ListItemNode[] = [];
    for (const li of block.querySelectorAll('li')) {
      const inline = extractArticleInline(li);
      if (inline.length === 0) continue;
      items.push({ type: 'listItem', children: [{ type: 'paragraph', children: inline }] });
    }
    return items.length > 0 ? [{ type: 'list', ordered: true, children: items } satisfies ListNode] : [];
  }

  // Embedded X Article card — emit as ArticleCardNode. Must run BEFORE the
  // simpleTweet branch below, because article-card blocks are also wrapped
  // in simpleTweet markup and that branch would short-circuit to a profile
  // thumbnail (losing banner + title + description).
  if (block.querySelector('[data-testid="article-cover-image"]')) {
    const card = extractArticleCard(block);
    return card ? [card] : [];
  }

  // X article images are wrapped in an article media permalink. Caption text
  // can live in the same block, so textContent is not a reliable image-only
  // signal here.
  const articleMediaImg = findArticleMediaImage(block);
  if (articleMediaImg) {
    return [articleMediaImg];
  }

  // Embedded simpleTweet card — X Articles can contain full tweet embeds in
  // the article body. Preserve the tweet structure instead of collapsing the
  // card to its avatar image.
  if (block.querySelector('[data-testid="simpleTweet"]')) {
    const tweet = extractSimpleTweet(block, translatedIds);
    if (tweet) return [tweet];
    const img = findArticleBlockImage(block);
    return img ? [img] : [];
  }

  // Video block — must run before the image-only gate below. A mounted player
  // puts its own chrome in the block (a duration pill is text), so that gate
  // reads the block as prose and the video leaves as a paragraph saying
  // "18:48"; an unmounted one carries neither <video> nor <img> and leaves
  // nothing at all. Either way applyVideoUrls then has no node to resolve to
  // an .mp4, so the video never reaches the export.
  const video = findArticleBlockVideo(block);
  if (video) return [video];

  // Image-only paragraph — emit ImageNode rather than wrapping in paragraph.
  const img = findArticleBlockImage(block);
  if (img && blockHasOnlyImage(block)) {
    return [img];
  }

  const inline = extractArticleInline(block);
  if (inline.length === 0) return [];
  return [{ type: 'paragraph', children: inline } satisfies ParagraphNode];
}

function tableToNode(tableEl: Element): TableNode | undefined {
  let header: TableRowNode | undefined;
  const rows: TableRowNode[] = [];

  for (const tr of tableEl.querySelectorAll('tr')) {
    const cells = Array.from(tr.children).filter((c) => c.tagName === 'TH' || c.tagName === 'TD');
    if (cells.length === 0) continue;
    const row: TableRowNode = {
      type: 'tableRow',
      children: cells.map((c) => ({ type: 'tableCell', children: extractArticleInline(c) })),
    };
    // X marks the header row with <th>; a table can also start straight into
    // data rows, in which case the renderers supply an empty header.
    if (!header && cells.every((c) => c.tagName === 'TH')) header = row;
    else rows.push(row);
  }

  if (!header && rows.length === 0) return undefined;
  return { type: 'table', ...(header ? { header } : {}), children: rows };
}

function blockHasOnlyImage(block: HTMLElement): boolean {
  // True when every text node under the block is whitespace and the only
  // meaningful descendant is a non-emoji <img>.
  return (block.textContent || '').trim() === '' && !!block.querySelector('img');
}

function extractSimpleTweet(
  block: HTMLElement,
  translatedIds?: Set<string>
): TweetNode | undefined {
  const tweetArticle = block.querySelector('[data-testid="simpleTweet"] article[role="article"]')
    || block.querySelector('[data-testid="simpleTweet"] [data-testid="tweet"]');
  if (!tweetArticle) return undefined;
  return articleToTweetNode(tweetArticle, translatedIds);
}

// X keeps the poster wherever the player's render state puts it: on the
// mounted <video>, on the thumbnail <img>, or — before either mounts — as the
// CSS background of the placeholder.
function findArticleBlockVideo(block: HTMLElement): VideoNode | undefined {
  const poster = block.querySelector('video[poster]')?.getAttribute('poster')
    || videoThumbSrc(block)
    || videoThumbBackground(block);
  if (poster) {
    const url = canonicalVideoThumbUrl(poster);
    return { type: 'video', sourceUrl: url, posterUrl: url };
  }
  // A player whose poster we can't find is an unsupported shape, not an empty
  // block — say so rather than dropping the video silently.
  if (block.querySelector('[data-testid="videoPlayer"], [data-testid="videoComponent"]')) {
    throw new Error('domToAst: article video player with no poster');
  }
  return undefined;
}

function videoThumbSrc(block: HTMLElement): string | undefined {
  for (const img of block.querySelectorAll('img')) {
    const src = (img as HTMLImageElement).src || '';
    if (VIDEO_THUMB_RE.test(src)) return src;
  }
  return undefined;
}

function videoThumbBackground(block: HTMLElement): string | undefined {
  for (const el of block.querySelectorAll<HTMLElement>('[style*="background-image"]')) {
    const url = el.style.backgroundImage.match(/url\(["']?([^"')]+)["']?\)/)?.[1];
    if (url && VIDEO_THUMB_RE.test(url)) return url;
  }
  return undefined;
}

function findArticleBlockImage(block: HTMLElement): ImageNode | VideoNode | undefined {
  const imgEl = block.querySelector('img') as HTMLImageElement | null;
  return imageNodeFromElement(imgEl);
}

function findArticleMediaImage(block: HTMLElement): ImageNode | VideoNode | undefined {
  const mediaLink = block.querySelector('a[href*="/article/"][href*="/media/"], a[href*="/media/"]');
  if (!mediaLink) return undefined;
  const imgEl = mediaLink.querySelector('img') as HTMLImageElement | null;
  if (!imgEl) return undefined;
  const src = imgEl.src || '';
  if (!hostMatches(src, 'pbs.twimg.com') || src.includes('profile_images')) return undefined;
  return imageNodeFromElement(imgEl);
}

function imageNodeFromElement(imgEl: HTMLImageElement | null): ImageNode | VideoNode | undefined {
  if (!imgEl) return undefined;
  let src = imgEl.src || '';
  if (!src) return undefined;
  if (src.includes('twimg.com/emoji') || hostMatches(src, 'abs-0.twimg.com') || /\.svg($|\?)/.test(src)) {
    return undefined;
  }
  const alt = imgEl.getAttribute('alt') || undefined;
  // A video in an article body reaches the DOM as its thumbnail — the player
  // never mounts. The tweet path already tells those apart by path segment;
  // do the same here so an article video is a video node rather than an image
  // of one, and can be resolved to its file like any other.
  if (VIDEO_THUMB_RE.test(src)) {
    const url = canonicalVideoThumbUrl(src);
    return { type: 'video', sourceUrl: url, posterUrl: url, ...(alt ? { alt } : {}) };
  }
  if (hostMatches(src, 'pbs.twimg.com')) {
    src = src.replace(/&name=\w+/, '&name=large');
  }
  return { type: 'image', url: src, ...(alt ? { alt } : {}) };
}
