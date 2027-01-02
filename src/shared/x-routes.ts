// Which x.com page you're on, as far as batch export cares.
//
// Two callers have to agree on this: the injector, which harvests permalinks
// from the live page, and the popup, which focuses the matching source tab
// from the active tab's URL. They each carried their own matchers until X
// moved Bookmarks and Likes under the History hub and both needed the same
// edit — so the mapping lives here once, pure and tested.

import { hostMatches } from './media';

export type XPageSource = 'bookmarks' | 'likes' | 'timeline' | 'profile';

// Canonical x.com URLs for opening each harvestable batch source page.
export const X_SOURCE_URLS: Record<XPageSource, string> = {
  bookmarks: 'https://x.com/i/history',
  likes: 'https://x.com/i/history/likes',
  timeline: 'https://x.com/home',
  profile: 'https://x.com',
};

export interface XPage {
  source: XPageSource;
  // Whose page it is, when the route names an account. For a profile that's
  // whoever's posts you're looking at; for the legacy `/<handle>/likes` route
  // it can only ever be you, since X made likes private years ago — it's kept
  // so switching accounts still re-keys the harvest. The History routes name
  // nobody, being always your own.
  handle?: string;
}

// Top-level x.com paths that are app surfaces, not profile handles.
const NON_PROFILE_PATHS = new Set([
  'home', 'explore', 'notifications', 'messages', 'settings', 'search',
  'compose', 'jobs', 'communities', 'premium', 'verified-orgs', 'about',
  'tos', 'privacy', 'login', 'logout', 'signup', 'share', 'intent',
  'hashtag', 'places', 'topics', 'account', 'follower_requests', 'i',
]);

// A pathname only — no origin, no query string. Returns null for any page
// batch export can't harvest, which is most of x.com.
export function pageSourceOfPath(pathname: string): XPage | null {
  const path = pathname.replace(/\/+$/, '');

  // X moved Bookmarks and Likes under one History hub. Bookmarks is the hub's
  // default tab and has no path of its own — selecting it returns to the bare
  // `/i/history`, and `/i/history/bookmarks` just redirects there — so the bare
  // path IS the bookmarks page. Likes is tested first, or its path reads as
  // that bare one.
  //
  // Both are matched exactly, never by prefix. The web hub carries just these
  // two tabs today, but the mobile app already adds Videos and Articles, so
  // more are expected here — and watch history is not something the user saved.
  // Anything new under the hub stays unharvested until this module says
  // otherwise. (If X ever re-points the bare path at a different default tab,
  // the Bookmarks mapping below needs revisiting.)
  if (path === '/i/history/likes') return { source: 'likes' };
  if (path === '/i/history') return { source: 'bookmarks' };
  // Pre-History routes. These now redirect to the hub, so they're only reached
  // on accounts the rollout hasn't finished with — but the redirect means a tab
  // sitting on one is rare either way. Prefix-matched for bookmark folders.
  if (path === '/i/bookmarks' || path.startsWith('/i/bookmarks/')) return { source: 'bookmarks' };

  if (path === '/home') return { source: 'timeline' };

  // Legacy per-account Likes route.
  const liked = path.match(/^\/([A-Za-z0-9_]{1,15})\/likes$/);
  if (liked && !NON_PROFILE_PATHS.has(liked[1].toLowerCase())) {
    return { source: 'likes', handle: liked[1] };
  }

  // The Reposts tab is still this profile. Replies, media, and highlights are not.
  const reposts = path.match(/^\/([A-Za-z0-9_]{1,15})\/reposts$/);
  if (reposts && !NON_PROFILE_PATHS.has(reposts[1].toLowerCase())) {
    return { source: 'profile', handle: reposts[1] };
  }

  const profile = path.match(/^\/([A-Za-z0-9_]{1,15})$/);
  if (profile && !NON_PROFILE_PATHS.has(profile[1].toLowerCase())) {
    return { source: 'profile', handle: profile[1] };
  }
  return null;
}

// Parse a full tab URL into an XPage, enforcing an x.com / www.x.com http(s)
// origin before matching the pathname.
export function pageFromUrl(url: string | undefined): XPage | null {
  if (!url || !hostMatches(url, 'x.com', 'www.x.com')) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return pageSourceOfPath(parsed.pathname);
  } catch {
    return null;
  }
}

// The numeric post id in a status permalink, wherever the path goes after it.
export function statusIdOf(url: string): string | null {
  const m = url.match(/\/status\/(\d+)/);
  return m ? m[1] : null;
}

// Strip any path beyond /status/<id> (e.g. /history, /photo/1) and drop any
// query/hash, so callers always get the canonical permalink.
export function normalizeStatusUrl(url: string): string | null {
  const m = url.match(/^(https?:\/\/(?:www\.)?x\.com\/[^/]+\/status\/\d+)/);
  return m ? m[1] : null;
}

// True when `url` is a clippable x.com status permalink (including /i/web/status/<id>),
// resolved purely from the URL without messaging any tab.
export function isStatusUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host !== 'x.com' && host !== 'www.x.com') return false;
    return /^\/(?:[^/]+|i\/web)\/status\/\d+(?:\/|$)/.test(parsed.pathname);
  } catch {
    return false;
  }
}

// ─── #xclipper= URL marker codec ──────────────────────────────────────
// Single source of truth for the compatibility URL markers shared between
// background, injector, and content scripts (#267). Preserves every marker
// byte-for-byte (`#xclipper=…`, `&xclipper_single=1`, `#xclipper=batch`,
// `#xclipper=fulltext`, `original=1`).

const AUTO_EXTRACT_ACTION_LIST = [
  'copy-txt',
  'download',
  'copy',
  'obsidian',
  'pdf',
  'txt',
  'html',
  'json',
  'csv',
] as const;

export type AutoExtractAction = (typeof AUTO_EXTRACT_ACTION_LIST)[number];

export interface ParsedAutoTrigger {
  action: AutoExtractAction;
  single: boolean;
}

export interface ParsedFullTextHash {
  original: boolean;
}

const AUTO_MARKER_PREFIX = 'xclipper=';
const AUTO_SINGLE_SEGMENT = 'xclipper_single=1';
const LEGACY_DOWNLOAD_TOKEN = '1';
const BATCH_SEGMENT = 'xclipper=batch';
const FULLTEXT_SEGMENT = 'xclipper=fulltext';
const FULLTEXT_ORIGINAL_SEGMENT = 'original=1';

export const BATCH_MARKER = `#${BATCH_SEGMENT}`;
export const FULLTEXT_MARKER = `#${FULLTEXT_SEGMENT}`;

const AUTO_EXTRACT_ACTIONS: ReadonlySet<string> = new Set(AUTO_EXTRACT_ACTION_LIST);

function parseActionSegment(segment: string): AutoExtractAction | null {
  if (!segment.startsWith(AUTO_MARKER_PREFIX)) return null;
  const token = segment.slice(AUTO_MARKER_PREFIX.length);
  if (AUTO_EXTRACT_ACTIONS.has(token)) return token as AutoExtractAction;
  return token === LEGACY_DOWNLOAD_TOKEN ? 'download' : null;
}

function hashSegments(hash: string): string[] {
  if (!hash.startsWith('#')) return [];
  const fragment = hash.slice(1);
  return fragment ? fragment.split('&') : [];
}

// Remove auto-trigger `#xclipper=…` and `xclipper_single=1` segments from a
// full URL or bare `#…` hash while preserving unrelated hash parameters.
export function stripAutoTriggerMarker(urlOrHash: string): string {
  const hashIdx = urlOrHash.indexOf('#');
  if (hashIdx === -1) return urlOrHash;
  const base = urlOrHash.slice(0, hashIdx);
  const fragment = urlOrHash.slice(hashIdx + 1);
  if (!fragment) return base;
  const kept = fragment
    .split('&')
    .filter((part) => part.length > 0 && part !== AUTO_SINGLE_SEGMENT && parseActionSegment(part) === null);
  return kept.length > 0 ? `${base}#${kept.join('&')}` : base;
}

// Strip any prior auto-trigger markers and append `#xclipper=<action>` (plus
// `&xclipper_single=1` when `single` is true) to `url`.
export function appendAutoTriggerMarker(
  url: string,
  action: AutoExtractAction,
  single = false
): string {
  const cleaned = stripAutoTriggerMarker(url);
  const sep = cleaned.includes('#') ? '&' : '#';
  const singleSuffix = single ? `&${AUTO_SINGLE_SEGMENT}` : '';
  return `${cleaned}${sep}${AUTO_MARKER_PREFIX}${action}${singleSuffix}`;
}

// Parse an auto-trigger marker from `window.location.hash`. Returns null for
// worker markers (`#xclipper=batch`, `#xclipper=fulltext`) and unknown tokens.
export function parseAutoTriggerHash(hash: string): ParsedAutoTrigger | null {
  const segments = hashSegments(hash);
  let action: AutoExtractAction | null = null;
  let single = false;

  for (const segment of segments) {
    if (segment === AUTO_SINGLE_SEGMENT) {
      single = true;
      continue;
    }
    if (action === null) {
      action = parseActionSegment(segment);
    }
  }

  return action ? { action, single } : null;
}

// True when `hash` marks a Scroll batch worker tab (`#xclipper=batch`).
export function isBatchMarkerHash(hash: string): boolean {
  return hashSegments(hash).includes(BATCH_SEGMENT);
}

// Build the hash fragment for a full-text helper tab (`#xclipper=fulltext`,
// with `&original=1` when the post should be read untranslated, #206).
export function fullTextMarkerHash(original: boolean): string {
  return original ? `${FULLTEXT_MARKER}&${FULLTEXT_ORIGINAL_SEGMENT}` : FULLTEXT_MARKER;
}

// Parse a full-text helper hash (`#xclipper=fulltext(&original=1)`).
export function parseFullTextHash(hash: string): ParsedFullTextHash | null {
  const segments = hashSegments(hash);
  if (!segments.includes(FULLTEXT_SEGMENT)) return null;
  return { original: segments.includes(FULLTEXT_ORIGINAL_SEGMENT) };
}
