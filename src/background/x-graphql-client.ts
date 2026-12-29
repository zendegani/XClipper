// Deep X GraphQL client for Auto Full/Auto Fast and single-export enrichment
// (ADR 0003). We never ask for a password or a paid API key: with the opt-in
// `webRequest` permission granted, we observe the auth headers and request URLs
// the browser ALREADY sends on the user's own x.com GraphQL requests, persist
// them in chrome.storage.session across MV3 service-worker restarts, and replay
// them ourselves.
//
// Everything transport-level is private to this module: session auth, captured
// request templates, session restore, SSR template seeding, the operation-name
// table, variable patching, GraphQL error-envelope detection, and retry/backoff.
// Callers depend only on `XGraphqlClient` (and tests pass a fake).

import type { FetchMode, GraphqlBatchReadyResponse, GraphqlBatchSource } from '../types/messages';
import { findTimeline, getVariables, paginateTimeline, setVariablesParam } from '../graphql/timeline';
import { hostMatches } from '../shared/media';
import {
  SESSION_AUTH_KEY,
  SESSION_TEMPLATES_KEY,
  X_ACCESS_PERMISSION,
} from '../shared/x-access';

export type GraphqlFeedSource = GraphqlBatchSource | 'profileReposts';

export interface FeedPage {
  tweetResults: unknown[];
  cursor: string | null;
}

export interface FetchTweetDetailOptions {
  // Pure-refactor bridge (#216 -> #223): single-export video resolution
  // historically skipped GraphQL error-envelope detection and transient retry.
  // Defaults to true.
  retry?: boolean;
}

// Thrown when X throttles a GraphQL request (HTTP 429 or a GraphQL errors
// envelope) and retries are exhausted. Callers treat this as a session-level
// rate limit and stop spending their TweetDetail budget.
export class GraphqlRateLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GraphqlRateLimitError';
  }
}

export interface XGraphqlClient {
  requestAccess(): Promise<boolean>;
  readiness(source: GraphqlBatchSource): Promise<GraphqlBatchReadyResponse>;
  fetchTweetDetail(id: string, opts?: FetchTweetDetailOptions): Promise<unknown | null>;
  fetchArticle(id: string): Promise<unknown | null>;
  openFeed(
    source: GraphqlFeedSource,
    fetchMode: FetchMode,
    cursor?: string | null
  ): AsyncIterable<FeedPage>;
}

interface LiveXGraphqlClient extends XGraphqlClient {
  // Arm session restore, synchronous MV3 webRequest capture, and permission
  // change listeners. Call synchronously at service-worker startup so Chrome
  // persists the wake-up listener across idle restarts.
  init(): void;
}

const GRAPHQL_FILTERS = ['*://api.x.com/graphql/*', '*://x.com/i/api/graphql/*'];

// Single source of truth for X GraphQL operation names. Listed newest-first:
// X renames these (`Bookmarks` → `BookmarkTimeline`, `Likes` → `likesQuery`,
// `UserTweets` → `UserOriginalsTimeline`), and older names keep working for
// clients still served them, so whichever was captured is used (#107).
const FEED_OPS: Record<GraphqlFeedSource, readonly string[]> = {
  bookmarks: ['BookmarkTimeline', 'Bookmarks'],
  profile: ['UserOriginalsTimeline', 'UserTweets'],
  likes: ['likesQuery', 'Likes'],
  profileReposts: ['UserRepostsTimeline'],
};
const EXTRA_OPS = ['TweetDetail', 'ArticleByTweetId'] as const;
const CAPTURED_OPS = [...Object.values(FEED_OPS).flat(), ...EXTRA_OPS];
const CAPTURED_OP_SET = new Set<string>(CAPTURED_OPS);
const CAPTURED_OP_RE = new RegExp(`\\/graphql\\/[^/]+\\/(${CAPTURED_OPS.join('|')})\\b`);

const SSR_URLS: Partial<Record<GraphqlBatchSource, string>> = {
  bookmarks: 'https://x.com/i/history',
  likes: 'https://x.com/i/history/likes',
};
// Matches both x-web's strict-JSON SSR stream (`{"kind":0,"requestId":2,"key":"...","name":"..."}`)
// and the legacy seroval JS-literal stream (`{kind:0,requestId:2,key:"...",name:"..."}`).
const SSR_QUERY_RE =
  /\{\s*"?kind"?\s*:\s*0\s*,\s*"?requestId"?\s*:\s*\d+\s*,\s*"?key"?\s*:\s*"((?:[^"\\]|\\.)*)"\s*,\s*"?name"?\s*:\s*"([^"]+)"\s*[,}]/g;
const QUERY_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const SSR_SEED_TIMEOUT_MS = 6_000;
const SSR_SEED_COOLDOWN_MS = 15_000;

// x-web splits full X Article bodies out of TweetDetail into `ArticleByTweetId`.
// Prefer the live captured template; when none was observed yet on an api.x.com
// session, fall back to the known query id (it only takes `{ restId }`).
const DEFAULT_ARTICLE_QUERY_ID = 'bmC5VmRgzWUQZWgha8AHyw';

const MAX_RETRIES = 2;
const RETRY_BASE_MS = 1200;

// Feed pages a run will walk. Recent scans the top, so a small window is enough.
// Resume and Date range crawl deep (past already-exported items, or down to an
// old date window), so they get a larger ceiling and a politeness delay between
// pages so back-to-back requests don't trip X's rate limit.
const RECENT_MAX_PAGES = 25;
const RESUME_MAX_PAGES = 150;
const RESUME_PAGE_DELAY_MS = 250;

const log = (...args: unknown[]): void => console.log('[xclipper graphql-client]', ...args);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

interface XAuth {
  authorization: string;
  csrf: string;
}

class HttpError extends Error {
  constructor(readonly status: number) {
    super(`X GraphQL responded ${status}`);
  }
}

// X returns rate-limit / "Something went wrong" as a GraphQL errors envelope
// (HTTP 200) just as often as a 429 — both mean "back off".
class GraphqlError extends Error {
  constructor(messages: string[]) {
    super(`X GraphQL error: ${messages.join('; ')}`);
  }
}

type ErrorKind = 'rate-limit' | 'transient' | 'permanent';

// 429 and GraphQL error envelopes mean the account is being throttled. 5xx /
// network blips are transient (retry). A 4xx (deleted/protected tweet) or a
// missing-auth error is permanent.
function classify(err: unknown): ErrorKind {
  if (err instanceof HttpError) {
    return err.status === 429 ? 'rate-limit' : err.status >= 500 ? 'transient' : 'permanent';
  }
  if (err instanceof GraphqlError) return 'rate-limit';
  if (err instanceof TypeError) return 'transient'; // fetch network failure
  return 'permanent';
}

// x-web server-side renders initial pages (such as /i/history Bookmarks)
// directly into the HTML stream without firing a client-side GraphQL fetch on
// reload. Each SSR'd query embeds its live queryId + variables as either:
//   {"kind":0,"requestId":<n>,"key":"<queryId><jsonVariables>","name":"<OperationName>"}
// or the older unquoted seroval form:
//   {kind:0,requestId:<n>,key:"<queryId><jsonVariables>",name:"<OperationName>"}
// Reconstruct the exact api.x.com/graphql URL from those entries so reloading
// an SSR'd page still captures the feed template.
function extractSsrGraphqlTemplates(html: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const m of html.matchAll(SSR_QUERY_RE)) {
    const op = m[2];
    if (!CAPTURED_OP_SET.has(op)) continue;
    let key: string;
    try {
      key = JSON.parse(`"${m[1]}"`) as string;
    } catch {
      continue;
    }
    const brace = key.indexOf('{');
    if (brace <= 0) continue;
    const queryId = key.slice(0, brace);
    const varsJson = key.slice(brace);
    if (!QUERY_ID_RE.test(queryId)) continue;
    try {
      const parsed: unknown = JSON.parse(varsJson);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    } catch {
      continue;
    }
    const url = new URL(`https://api.x.com/graphql/${queryId}/${op}`);
    url.searchParams.set('variables', varsJson);
    found[op] = url.toString();
  }
  return found;
}

export function createXGraphqlClient(): LiveXGraphqlClient {
  // Last seen auth headers + the most recent timeline/detail request URLs (each
  // carries the rotating query-id + `features`, so replaying the observed
  // request survives X rotating them). Persisted to chrome.storage.session so
  // they survive MV3 service-worker teardown while clearing on browser close.
  let auth: XAuth | null = null;
  const templates: Record<string, string> = {};
  let listening = false;
  let watchingPermissions = false;
  let restoring: Promise<void> | null = null;
  const ssrSeedInFlight = new Map<string, Promise<boolean>>();
  const ssrSeedLastAttempt = new Map<string, number>();

  const feedTemplate = (source: GraphqlFeedSource): string | undefined =>
    FEED_OPS[source].map((op) => templates[op]).find(Boolean);

  async function restoreSession(): Promise<void> {
    if (!chrome.storage?.session) return;
    if (!restoring) {
      restoring = chrome.storage.session
        .get([SESSION_AUTH_KEY, SESSION_TEMPLATES_KEY])
        .then((r) => {
          if (!auth && r[SESSION_AUTH_KEY]) auth = r[SESSION_AUTH_KEY] as XAuth;
          const saved = r[SESSION_TEMPLATES_KEY] as Record<string, string> | undefined;
          if (saved) for (const k of Object.keys(saved)) templates[k] ??= saved[k];
        })
        .finally(() => {
          restoring = null;
        });
    }
    await restoring;
  }

  async function persistTemplates(): Promise<void> {
    // Merge saved templates from before a service-worker restart before writing,
    // so an early webRequest event never overwrites previously captured ops.
    await restoreSession();
    await chrome.storage?.session?.set({ [SESSION_TEMPLATES_KEY]: { ...templates } });
  }

  // Fetch an x.com page's raw SSR HTML once to seed any missing captured ops
  // (deduped in-flight and rate-limited by a short cooldown so readiness polls
  // never spam X).
  async function seedTemplatesFromSsrPage(pageUrl: string): Promise<boolean> {
    if (!hostMatches(pageUrl, 'x.com', 'www.x.com')) return false;
    let parsed: URL;
    try {
      parsed = new URL(pageUrl);
    } catch {
      return false;
    }
    if (parsed.protocol !== 'https:') return false;

    const existing = ssrSeedInFlight.get(pageUrl);
    if (existing) return existing;
    const lastAttempt = ssrSeedLastAttempt.get(pageUrl) ?? 0;
    if (Date.now() - lastAttempt < SSR_SEED_COOLDOWN_MS) return false;
    ssrSeedLastAttempt.set(pageUrl, Date.now());

    const run = (async (): Promise<boolean> => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), SSR_SEED_TIMEOUT_MS);
      try {
        const res = await fetch(pageUrl, {
          credentials: 'include',
          headers: { Accept: 'text/html' },
          signal: controller.signal,
        });
        if (!res.ok) return false;
        const html = await res.text();
        const extracted = extractSsrGraphqlTemplates(html);
        let added = false;
        for (const [op, url] of Object.entries(extracted)) {
          if (!templates[op]) {
            templates[op] = url;
            log('captured', op, '(ssr)');
            added = true;
          }
        }
        if (added) await persistTemplates();
        return added;
      } catch {
        return false;
      } finally {
        clearTimeout(timer);
        ssrSeedInFlight.delete(pageUrl);
      }
    })();

    ssrSeedInFlight.set(pageUrl, run);
    return run;
  }

  function captureHeaders(
    details: chrome.webRequest.OnBeforeSendHeadersDetails
  ): chrome.webRequest.BlockingResponse | undefined {
    // Ignore the extension's own service-worker replay fetches so they don't
    // overwrite the captured templates or spam logs.
    if (details.tabId === -1) return undefined;
    const headers = details.requestHeaders ?? [];
    const get = (name: string): string | undefined =>
      headers.find((h) => h.name.toLowerCase() === name)?.value;
    const authorization = get('authorization');
    const csrf = get('x-csrf-token');
    if (authorization && csrf && (auth?.authorization !== authorization || auth?.csrf !== csrf)) {
      auth = { authorization, csrf };
      void chrome.storage?.session?.set({ [SESSION_AUTH_KEY]: auth });
    }

    const op = details.url.match(CAPTURED_OP_RE)?.[1];
    if (op && templates[op] !== details.url) {
      templates[op] = details.url;
      log('captured', op);
      void persistTemplates();
    }
    return undefined; // observe-only; never block/modify
  }

  function startCapture(): void {
    if (listening) return;
    if (!chrome.webRequest?.onBeforeSendHeaders) return;
    // extraHeaders so the auth/csrf headers are reliably readable in Chrome MV3.
    // Firefox has no such option (it exposes the headers anyway) and throws on it.
    const extra = chrome.webRequest.OnBeforeSendHeadersOptions?.EXTRA_HEADERS;
    chrome.webRequest.onBeforeSendHeaders.addListener(
      captureHeaders,
      { urls: GRAPHQL_FILTERS },
      extra ? ['requestHeaders', extra] : ['requestHeaders']
    );
    listening = true;
    log('capturing X GraphQL auth headers');
  }

  async function hasAccess(): Promise<boolean> {
    if (!chrome.permissions) return false;
    return chrome.permissions.contains(X_ACCESS_PERMISSION);
  }

  // Replay a captured GraphQL request with the observed session auth. Cookies
  // ride along via credentials:'include' + the x.com host permission; the csrf
  // header must match the ct0 cookie, which is why we reuse the captured one.
  async function authedFetchJson(url: string): Promise<unknown> {
    if (!auth) {
      throw new Error('No X auth captured yet — open x.com (e.g. /i/history) once, then retry');
    }
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        authorization: auth.authorization,
        'x-csrf-token': auth.csrf,
        'x-twitter-active-user': 'yes',
        'x-twitter-auth-type': 'OAuth2Session',
        'content-type': 'application/json',
      },
      credentials: 'include',
    });
    if (!res.ok) throw new HttpError(res.status);
    return res.json();
  }

  async function fetchGraphqlWithRetry(url: string): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      try {
        const json = await authedFetchJson(url);
        const errs = (json as { errors?: { message?: string }[] } | null)?.errors;
        if (Array.isArray(errs) && errs.length) {
          throw new GraphqlError(errs.map((e) => e.message ?? 'error'));
        }
        return json;
      } catch (err) {
        const kind = classify(err);
        if (kind === 'permanent' || attempt >= MAX_RETRIES) {
          if (kind === 'rate-limit') {
            throw new GraphqlRateLimitError(err instanceof Error ? err.message : String(err));
          }
          throw err;
        }
        await sleep(RETRY_BASE_MS * 2 ** attempt + Math.random() * 400);
      }
    }
  }

  function init(): void {
    void restoreSession();
    // Register synchronously at SW startup whenever optional webRequest is
    // already granted so Chrome MV3 persists the wake-up listener across idle
    // restarts.
    startCapture();
    if (chrome.permissions) {
      void hasAccess().then((ok) => {
        if (ok) startCapture();
      });
    }
    if (!watchingPermissions && chrome.permissions?.onAdded) {
      watchingPermissions = true;
      chrome.permissions.onAdded.addListener(() => {
        // Re-check full access on ANY permission/origin grant: upgrading an
        // existing install adds `*://api.x.com/*` while `webRequest` was already
        // granted, so `p.permissions` does not mention `webRequest`.
        void hasAccess().then((ok) => {
          if (ok) startCapture();
        });
      });
    }
  }

  async function requestAccess(): Promise<boolean> {
    const granted =
      (await hasAccess()) ||
      (chrome.permissions ? await chrome.permissions.request(X_ACCESS_PERMISSION) : false);
    if (granted) startCapture();
    return granted;
  }

  async function readiness(source: GraphqlBatchSource): Promise<GraphqlBatchReadyResponse> {
    await restoreSession();
    if (await hasAccess()) {
      startCapture();
      const ssrUrl = SSR_URLS[source];
      if (!feedTemplate(source) && ssrUrl && auth !== null) {
        await seedTemplatesFromSsrPage(ssrUrl);
      }
    }
    return {
      feed: Boolean(feedTemplate(source)),
      tweetDetail: Boolean(templates.TweetDetail),
      ...(source === 'profile' ? { reposts: Boolean(templates.UserRepostsTimeline) } : {}),
    };
  }

  async function fetchTweetDetail(id: string, opts?: FetchTweetDetailOptions): Promise<unknown | null> {
    await restoreSession();
    if (!(await hasAccess())) return null;
    const template = templates.TweetDetail;
    if (!template) return null;
    const vars = JSON.parse(getVariables(template)) as Record<string, unknown>;
    vars.focalTweetId = id;
    delete vars.cursor;
    const url = setVariablesParam(template, JSON.stringify(vars));
    return opts?.retry === false ? authedFetchJson(url) : fetchGraphqlWithRetry(url);
  }

  async function fetchArticle(id: string): Promise<unknown | null> {
    await restoreSession();
    if (!(await hasAccess())) return null;
    const template = templates.ArticleByTweetId;
    let url: string | null = null;
    if (template) {
      const vars = JSON.parse(getVariables(template)) as Record<string, unknown>;
      vars.restId = id;
      url = setVariablesParam(template, JSON.stringify(vars));
    } else if (templates.TweetDetail?.includes('api.x.com/graphql/')) {
      url = setVariablesParam(
        `https://api.x.com/graphql/${DEFAULT_ARTICLE_QUERY_ID}/ArticleByTweetId`,
        JSON.stringify({ restId: id })
      );
    }
    if (!url) return null;
    return fetchGraphqlWithRetry(url);
  }

  async function* openFeed(
    source: GraphqlFeedSource,
    fetchMode: FetchMode,
    cursor?: string | null
  ): AsyncGenerator<FeedPage> {
    await restoreSession();
    if (!(await hasAccess())) return;
    const template = feedTemplate(source);
    if (!template) return;

    const vars = JSON.parse(getVariables(template)) as Record<string, unknown>;
    if (cursor) vars.cursor = cursor;
    else delete vars.cursor;
    const initialUrl = setVariablesParam(template, JSON.stringify(vars));

    // Reject HTTP 200 GraphQL error envelopes that carry no timeline payload
    // so rate-limited/errored Backfill pages fail cleanly instead of looking
    // like natural end-of-feed (exhausted: true). Partial warnings alongside a
    // valid timeline payload are allowed through.
    const fetchFeedJson = async (url: string): Promise<unknown> => {
      const json = await authedFetchJson(url);
      const errs = (json as { errors?: { message?: string }[] } | null)?.errors;
      if (Array.isArray(errs) && errs.length > 0 && !findTimeline(json)) {
        throw new GraphqlRateLimitError(
          `X GraphQL error: ${errs.map((e) => e.message ?? 'error').join('; ')}`
        );
      }
      return json;
    };

    const deepCrawl = fetchMode === 'resume' || fetchMode === 'dateRange';
    const maxPages = deepCrawl ? RESUME_MAX_PAGES : RECENT_MAX_PAGES;
    let pages = 0;
    let lastCursor: string | null = null;
    for await (const page of paginateTimeline(initialUrl, fetchFeedJson, { maxPages })) {
      pages++;
      lastCursor = page.cursor;
      yield page;
      // Space out a deep crawl so many back-to-back feed pages don't trip X's
      // rate limit. Catch-up's short window skips the delay.
      if (deepCrawl && page.cursor) await sleep(RESUME_PAGE_DELAY_MS);
    }
    // When pagination ended naturally before maxPages (X served an empty
    // trailing page after a non-null cursor, or 0 tweets from an already-ended
    // cursor), emit an empty cursor:null page so the planner can distinguish
    // natural end-of-feed from hitting maxPages.
    if (pages < maxPages && (pages === 0 || lastCursor !== null)) {
      yield { tweetResults: [], cursor: null };
    }
  }

  return {
    init,
    requestAccess,
    readiness,
    fetchTweetDetail,
    fetchArticle,
    openFeed,
  };
}

export const xGraphqlClient: LiveXGraphqlClient = createXGraphqlClient();
