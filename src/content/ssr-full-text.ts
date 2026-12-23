// Same-origin SSR full-text resolution for x-web (issue #206).
//
// x-web embeds the full GraphQL responses (`TweetDetail` / `TweetResultByRestId`,
// carrying both `note_tweet` original text and `grok_translated_post_with_availability`)
// as JSON strings inside its SSR HTML stream (`result:$R[...]={kind:0,value:"{\"data\":...}"}`).
// Fetching the status permalink same-origin from the content script resolves
// both original and auto-translated truncated posts without opening unfocused
// popup windows (which macOS window occlusion marks `visibilityState: "hidden"`,
// pausing x-web's React hydration) and without requiring optional webRequest access.

import type { InlineNode } from '../ast/types';
import type { FullTextPost } from '../types/messages';
import { collectFullTextFromResults, extractTweetResults } from '../graphql/tweet-detail';

const SSR_PAYLOAD_PREFIX = 'value:';
const SSR_PAYLOAD_MARKER = `${SSR_PAYLOAD_PREFIX}"{\\"data\\":`;
const SSR_FETCH_TIMEOUT_MS = 8000;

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
  while ((pos = html.indexOf(SSR_PAYLOAD_MARKER, pos)) !== -1) {
    const openQuote = pos + SSR_PAYLOAD_PREFIX.length;
    const decoded = decodeJsStringLiteral(html, openQuote);
    if (!decoded) {
      pos = openQuote + 1;
      continue;
    }
    pos = decoded.endIndex + 1;
    try {
      const parsed: unknown = JSON.parse(decoded.value);
      if (parsed && typeof parsed === 'object') payloads.push(parsed);
    } catch {
      // Skip malformed chunks without aborting the rest of the stream.
    }
  }
  return payloads;
}

function resolveFromSsrHtml(
  html: string,
  posts: FullTextPost[],
  texts: Map<string, InlineNode[]>,
  seen: Set<string>
): void {
  const results = extractSsrGraphqlPayloads(html).flatMap(extractTweetResults);
  if (results.length > 0) collectFullTextFromResults(results, posts, texts, seen);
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
    return text.includes(SSR_PAYLOAD_MARKER) ? text : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function resolveFullTextFromSsr(
  focalPathname: string,
  posts: FullTextPost[]
): Promise<Map<string, InlineNode[]>> {
  const texts = new Map<string, InlineNode[]>();
  const validPosts = posts.filter((p) => /^\d+$/.test(p.tweetId) && /^\w+$/.test(p.handle));
  if (validPosts.length === 0) return texts;

  const seen = new Set<string>();
  const focalMatch = focalPathname.match(/^\/(\w+)\/status\/(\d+)(?:\/|$)/);
  if (focalMatch) {
    const html = await fetchSsrHtml(`/${focalMatch[1]}/status/${focalMatch[2]}`);
    if (!html) return texts; // Not an x-web SSR endpoint (e.g. legacy X or test env).
    resolveFromSsrHtml(html, validPosts, texts, seen);
  }

  for (const post of validPosts) {
    if (texts.has(post.tweetId) || seen.has(post.tweetId)) continue;
    const html = await fetchSsrHtml(`/${post.handle}/status/${post.tweetId}`);
    if (!html) continue;
    resolveFromSsrHtml(html, validPosts, texts, seen);
  }

  return texts;
}
