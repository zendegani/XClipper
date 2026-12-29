// Content-side Preview full-text resolution (issues #184, #206, #217).
//
// Owns:
//   1. Same-origin x-web SSR payload extraction and resolution (adapter over
//      src/shared/full-text-resolver.ts).
//   2. Single-export truncation filling (`fillTruncatedText`): SSR first on
//      x-web, then background `RESOLVE_FULL_TEXT` fallback.
//   3. Helper-tab extraction (`#xclipper=fulltext(&original=1)`): waits for the
//      post to render, optionally flips X's auto-translate back to original,
//      and replies with `FULL_TEXT_RESULT`.

import type { InlineNode } from '../ast/types';
import { truncatedTweets } from '../ast/full-text';
import { renderMarkdown } from '../ast/render-markdown';
import {
  FULL_TEXT_TAB_WAIT_MS,
  filterValidFullTextPosts,
  resolveFullTextPayloads,
  type FullTextPost,
} from '../shared/full-text-resolver';
import type {
  ExtractedContent,
  FullTextResultMessage,
  ResolveFullTextRequest,
  ResolveFullTextResponse,
} from '../types/messages';
import {
  SELECTORS,
  delay,
  detectInterstitial,
  extractTweetId,
  findGrokOriginalToggle,
  findOwnTweetText,
  getTweetStatusId,
  hasPostArticle,
  isArticlePage,
  isAutoTranslatedTextEl,
  queryPostArticles,
} from './dom';
import { extractTweetWithHints } from './tweet';

// ─── x-web SSR adapter ──────────────────────────────────────────────
// x-web embeds full GraphQL responses (`TweetDetail` / `TweetResultByRestId`,
// carrying both `note_tweet` original text and `grok_translated_post_with_availability`)
// inside its SSR HTML stream, either as nested JSON objects in the strict-JSON
// stream (`"result":{"kind":0,"value":{"data":...}}`) or as JSON strings in the
// older seroval stream (`result:$R[...]={kind:0,value:"{\"data\":...}"}`).

const SSR_STRING_PREFIX = '"{\\"data\\":';
const SSR_STRING_MARKERS = [`value:${SSR_STRING_PREFIX}`, `"value":${SSR_STRING_PREFIX}`] as const;
const SSR_OBJECT_PREFIX = '{"data":';
const SSR_OBJECT_MARKERS = [`"value":${SSR_OBJECT_PREFIX}`, `value:${SSR_OBJECT_PREFIX}`] as const;
const SSR_FETCH_TIMEOUT_MS = 8_000;

function hasSsrPayloadMarker(html: string): boolean {
  return (
    SSR_OBJECT_MARKERS.some((marker) => html.includes(marker)) ||
    SSR_STRING_MARKERS.some((marker) => html.includes(marker))
  );
}

function extractJsonObject(
  src: string,
  openBrace: number
): { value: string; endIndex: number } | null {
  if (src[openBrace] !== '{') return null;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = openBrace; i < src.length; i++) {
    const ch = src[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) return { value: src.slice(openBrace, i + 1), endIndex: i };
    }
  }
  return null;
}

function decodeJsStringLiteral(
  src: string,
  openQuote: number
): { value: string; endIndex: number } | null {
  if (src[openQuote] !== '"') return null;
  let out = '';
  let i = openQuote + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '"') return { value: out, endIndex: i };
    if (ch !== '\\') {
      out += ch;
      i++;
      continue;
    }
    i++;
    if (i >= src.length) return null;
    const esc = src[i++];
    switch (esc) {
      case '"':
      case "'":
      case '\\':
      case '/':
        out += esc;
        break;
      case 'n':
        out += '\n';
        break;
      case 'r':
        out += '\r';
        break;
      case 't':
        out += '\t';
        break;
      case 'b':
        out += '\b';
        break;
      case 'f':
        out += '\f';
        break;
      case '0':
        out += '\0';
        break;
      case 'x': {
        const hex = src.slice(i, i + 2);
        if (!/^[0-9a-fA-F]{2}$/.test(hex)) return null;
        out += String.fromCharCode(parseInt(hex, 16));
        i += 2;
        break;
      }
      case 'u': {
        if (src[i] === '{') {
          const close = src.indexOf('}', i + 1);
          if (close === -1) return null;
          const hex = src.slice(i + 1, close);
          if (!/^[0-9a-fA-F]+$/.test(hex)) return null;
          const cp = parseInt(hex, 16);
          if (cp > 0x10ffff) return null;
          out += String.fromCodePoint(cp);
          i = close + 1;
        } else {
          const hex = src.slice(i, i + 4);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) return null;
          out += String.fromCharCode(parseInt(hex, 16));
          i += 4;
        }
        break;
      }
      default:
        out += esc;
        break;
    }
  }
  return null;
}

export function extractSsrGraphqlPayloads(html: string): unknown[] {
  const payloads: unknown[] = [];
  let pos = 0;
  for (;;) {
    let nextIdx = -1;
    let kind: 'string' | 'object' = 'string';
    let valueOffset = 0;

    for (const marker of SSR_OBJECT_MARKERS) {
      const idx = html.indexOf(marker, pos);
      if (idx !== -1 && (nextIdx === -1 || idx < nextIdx)) {
        nextIdx = idx;
        kind = 'object';
        valueOffset = idx + marker.indexOf(SSR_OBJECT_PREFIX);
      }
    }
    for (const marker of SSR_STRING_MARKERS) {
      const idx = html.indexOf(marker, pos);
      if (idx !== -1 && (nextIdx === -1 || idx < nextIdx)) {
        nextIdx = idx;
        kind = 'string';
        valueOffset = idx + marker.indexOf(SSR_STRING_PREFIX);
      }
    }
    if (nextIdx === -1) break;

    const extracted =
      kind === 'object'
        ? extractJsonObject(html, valueOffset)
        : decodeJsStringLiteral(html, valueOffset);
    if (!extracted) {
      pos = valueOffset + 1;
      continue;
    }
    pos = extracted.endIndex + 1;
    try {
      const parsed: unknown = JSON.parse(extracted.value);
      if (parsed && typeof parsed === 'object') payloads.push(parsed);
    } catch {
      // Skip malformed chunks without aborting the rest of the stream.
    }
  }
  return payloads;
}

async function fetchSsrHtml(path: string): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SSR_FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(path, {
      credentials: 'include',
      headers: { Accept: 'text/html' },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const text = await res.text();
    return hasSsrPayloadMarker(text) ? text : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveFullTextFromSsr(
  focalPathname: string,
  posts: readonly FullTextPost[]
): Promise<Map<string, InlineNode[]>> {
  const validPosts = filterValidFullTextPosts(posts);
  if (validPosts.length === 0) return new Map();

  const handleById = new Map<string, string>(validPosts.map((p) => [p.tweetId, p.handle]));
  const focalMatch = focalPathname.match(/^\/(\w+)\/status\/(\d+)(?:\/|$)/);
  const focalTweetId = focalMatch ? focalMatch[2] : undefined;
  if (focalMatch) handleById.set(focalMatch[2], focalMatch[1]);

  return resolveFullTextPayloads({
    focalTweetId,
    posts: validPosts,
    fetchPayload: async (id) => {
      const handle = handleById.get(id);
      if (!handle) return null;
      const html = await fetchSsrHtml(`/${handle}/status/${id}`);
      return html ? extractSsrGraphqlPayloads(html) : null;
    },
  });
}

// ─── Single-export truncation filling ───────────────────────────────

// Resolve the full text of every cut-off post (same-origin x-web SSR first,
// then background TweetDetail / post-page fallback) and re-render Markdown.
// A post neither path can fill keeps its preview and "Show more" link.
export async function fillTruncatedText(
  data: ExtractedContent,
  translatedIds: ReadonlySet<string>
): Promise<void> {
  if (!data.body) return;
  const truncated = truncatedTweets(data.body).filter((t) => t.tweetId);
  if (truncated.length === 0) return;

  const posts = new Map<string, FullTextPost>(
    truncated.map((t) => [
      t.tweetId,
      {
        tweetId: t.tweetId,
        handle: t.author.handle,
        ...(translatedIds.has(t.tweetId) ? { translated: true } : {}),
      },
    ])
  );
  // On x-web, try resolving directly from the same-origin SSR HTML stream
  // first: it carries both `note_tweet` and `grok_translated_post_with_availability`
  // without opening popup windows (which macOS occlusion can pause) or needing
  // webRequest (#206). Fall back to background resolution for any post left over.
  const texts = document.querySelector(SELECTORS.tweetText)
    ? new Map<string, InlineNode[]>()
    : await resolveFullTextFromSsr(window.location.pathname, [...posts.values()]);

  const remaining = [...posts.values()].filter((p) => !texts.has(p.tweetId));
  if (remaining.length > 0) {
    const request: ResolveFullTextRequest = {
      action: 'RESOLVE_FULL_TEXT',
      tweetId: data.tweetId,
      posts: remaining,
    };
    const response = await new Promise<ResolveFullTextResponse | undefined>((resolve) => {
      chrome.runtime.sendMessage(request, (r?: ResolveFullTextResponse) =>
        resolve(chrome.runtime.lastError ? undefined : r)
      );
    });
    for (const [id, text] of response?.texts ?? []) {
      if (!texts.has(id)) texts.set(id, text);
    }
  }
  let filled = 0;
  for (const tweet of truncated) {
    const text = texts.get(tweet.tweetId);
    // An empty text would replace the preview with nothing.
    if (!text?.length) continue;
    tweet.text = text;
    delete tweet.truncated;
    filled++;
  }
  if (filled > 0) data.markdown = renderMarkdown(data.body);
}

// ─── Full-text helper tab (#xclipper=fulltext) ──────────────────────
// The background opens a cut-off post's own page here, where X shows it in
// full, and waits for its text (resolve-full-text.ts). No text when the page
// didn't show the post, or still shows it cut off.

// Derived from FULL_TEXT_TAB_WAIT_MS (itself derived from FULL_TEXT_BG_TIMEOUT_MS):
// leave at least 2 s for the "Show original" toggle if the post mounts late.
const FULL_TEXT_ARTICLE_WAIT_MS = FULL_TEXT_TAB_WAIT_MS - 2_000;
const ORIGINAL_TOGGLE_TIMEOUT_MS = 5_000;
const ORIGINAL_CLICK_RETRY_MS = 300;

// When the user clicked "Show original" on a truncated post and we had to open
// its own page to get the full text (`#xclipper=fulltext&original=1`), x-web
// SSR-renders the post auto-translated before React hydrates the toggle
// button's click handler. Re-query the live DOM and retry clicking until `lang`
// appears on the post text (#206). Returns false if the post stayed
// auto-translated when the budget expired so the caller keeps the original preview.
async function ensureOriginalInFullTextTab(deadline: number): Promise<boolean> {
  const focalId = extractTweetId();
  const findFocal = () =>
    queryPostArticles().find((a) => getTweetStatusId(a) === focalId) ?? hasPostArticle();

  let lastClick = 0;
  while (Date.now() < deadline) {
    const focal = findFocal();
    if (!focal) return true;
    const textEl = findOwnTweetText(focal);
    if (!textEl || !isAutoTranslatedTextEl(textEl)) return true;
    const toggleBtn = findGrokOriginalToggle(textEl);
    if (!toggleBtn) return true;
    const now = Date.now();
    if (now - lastClick >= ORIGINAL_CLICK_RETRY_MS) {
      toggleBtn.click();
      lastClick = now;
    }
    const updated = findOwnTweetText(findFocal() ?? focal);
    if (!updated || !isAutoTranslatedTextEl(updated)) return true;
    await delay(50);
  }
  const finalFocal = findFocal();
  const finalText = finalFocal ? findOwnTweetText(finalFocal) : null;
  return !finalText || !isAutoTranslatedTextEl(finalText);
}

export async function runFullTextExtract(wantOriginal: boolean): Promise<void> {
  const msg: FullTextResultMessage = { action: 'FULL_TEXT_RESULT', tweetId: extractTweetId() };
  // Answer at once on a sign-in or rate-limit page rather than wait it out.
  const start = Date.now();
  let shown = false;
  while (Date.now() - start < FULL_TEXT_ARTICLE_WAIT_MS) {
    if (hasPostArticle()) {
      shown = true;
      break;
    }
    // Only the main column: the sidebar can say "Try reloading" on a normal
    // page, and here we check before the post has had time to show.
    if (detectInterstitial('[data-testid="primaryColumn"], main')) break;
    await delay(200);
  }
  if (shown) {
    const toggleDeadline = Math.min(
      Date.now() + ORIGINAL_TOGGLE_TIMEOUT_MS,
      start + FULL_TEXT_TAB_WAIT_MS
    );
    const ready = !wantOriginal || (await ensureOriginalInFullTextTab(toggleDeadline));
    if (ready && !isArticlePage() && window.location.pathname.includes('/status/')) {
      try {
        const { doc } = await extractTweetWithHints({ singleTweet: true });
        if (doc.body.type === 'tweet' && !doc.body.truncated) msg.text = doc.body.text;
      } catch {
        // Leave msg.text undefined so the background stops cleanly.
      }
    }
  }
  try {
    window.stop();
  } catch {
    // ignore
  }
  chrome.runtime.sendMessage(msg);
}
