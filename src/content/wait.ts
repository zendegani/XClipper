import { delay, hasPostArticle } from './dom';

const ARTICLE_BODY_SEL = '[data-testid="twitterArticleRichTextView"], [data-article-part="body"]';
const ARTICLE_TITLE_SEL = '[data-testid="twitter-article-title"], [data-article-part="title"]';
const LONG_FORM_SEL = `[data-testid="twitterArticleReadView"], ${ARTICLE_BODY_SEL}, ${ARTICLE_TITLE_SEL}`;

/**
 * Wait for the focused tweet's <article> to be in the DOM. For long-form
 * articles also wait until inline images have hydrated (their <a href="/media/">
 * wrappers each contain an <img src>), with a 600 ms stable-count guard against
 * images still streaming in.
 */
export async function waitForArticle(timeoutMs = 15000): Promise<Element | null> {
  const start = Date.now();
  let article: Element | null = null;
  while (Date.now() - start < timeoutMs) {
    article = hasPostArticle();
    if (article) break;
    await delay(120);
  }
  if (!article) return null;

  const looksLikeLongForm = !!document.querySelector(LONG_FORM_SEL);
  if (looksLikeLongForm) {
    while (Date.now() - start < timeoutMs) {
      const body =
        document.querySelector(ARTICLE_BODY_SEL) ||
        document.querySelector(ARTICLE_TITLE_SEL);
      if (body && body.textContent && body.textContent.trim().length > 0) break;
      await delay(200);
    }
    let lastCount = -1;
    let stableSince = 0;
    while (Date.now() - start < timeoutMs) {
      const body = document.querySelector(ARTICLE_BODY_SEL);
      if (!body) break;
      const links = Array.from(body.querySelectorAll('a[href*="/media/"]'));
      const allHydrated =
        links.length === 0 ||
        links.every((l) => {
          const img = l.querySelector('img');
          return !!img && !!img.getAttribute('src');
        });
      if (allHydrated) {
        const imgCount = body.querySelectorAll('img').length;
        if (imgCount === lastCount) {
          if (Date.now() - stableSince >= 600) break;
        } else {
          lastCount = imgCount;
          stableSince = Date.now();
        }
      }
      await delay(200);
    }
  }
  return article;
}
