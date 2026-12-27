// X session auth + authed transport for Auto Full/Auto Fast (ADR 0003). We never ask for
// a password or a paid API key: with the opt-in `webRequest` permission granted,
// we observe the auth headers the browser ALREADY sends on the user's own x.com
// GraphQL requests, remember the request templates, and replay them ourselves.
//
// This is the impure edge (webRequest, fetch, permissions, storage); graphql-batch
// orchestrates on top of it. `templates` is exported live — captureHeaders keeps
// it current and the orchestrator reads it to know which requests it can replay.

import { hostMatches } from '../shared/media';

const GRAPHQL_FILTERS = ['*://api.x.com/graphql/*', '*://x.com/i/api/graphql/*'];
const GRAPHQL_ORIGINS = ['*://x.com/*', '*://api.x.com/*'];
const CAPTURED_OPS = [
  'BookmarkTimeline',
  'Bookmarks',
  'likesQuery',
  'Likes',
  'UserOriginalsTimeline',
  'UserTweets',
  'UserRepostsTimeline',
  'TweetDetail',
  'ArticleByTweetId',
] as const;
const CAPTURED_OP_SET = new Set<string>(CAPTURED_OPS);
const CAPTURED_OP_RE = new RegExp(`\\/graphql\\/[^/]+\\/(${CAPTURED_OPS.join('|')})\\b`);
const SSR_QUERY_RE = /\{kind:0,requestId:\d+,key:"((?:[^"\\]|\\.)*)",name:"([^"]+)"\}/g;
const QUERY_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const SSR_SEED_TIMEOUT_MS = 6_000;
const SSR_SEED_COOLDOWN_MS = 15_000;
const log = (...args: unknown[]): void => console.log('[xclipper graphql-batch]', ...args);

interface XAuth {
  authorization: string;
  csrf: string;
}

// Last seen auth headers + the most recent timeline request URLs (each carries
// the rotating query-id + `features`, so replaying the observed request is
// robust to X changing them). Persisted to chrome.storage.session so they
// survive the MV3 service worker being torn down between runs (otherwise a
// re-run minutes later would wrongly ask the user to re-capture). Session
// storage is in-memory + cleared on browser close, appropriate for the auth.
const SESSION_AUTH_KEY = 'graphqlAuth';
const SESSION_TEMPLATES_KEY = 'graphqlTemplates';
let auth: XAuth | null = null;
export const templates: Record<string, string> = {};
let listening = false;
let restoring: Promise<void> | null = null;
const ssrSeedInFlight = new Map<string, Promise<boolean>>();
const ssrSeedLastAttempt = new Map<string, number>();

export function hasAuth(): boolean {
  return auth !== null;
}

// x-web server-side renders initial pages (such as /i/history Bookmarks)
// directly into the HTML stream without firing a client-side GraphQL fetch on
// reload. Each SSR'd query embeds its live queryId + variables as:
//   {kind:0,requestId:<n>,key:"<queryId><jsonVariables>",name:"<OperationName>"}
// Reconstruct the exact api.x.com/graphql URL from those entries so reloading
// an SSR'd page still captures the feed template.
export function extractSsrGraphqlTemplates(html: string): Record<string, string> {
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

async function persistTemplates(): Promise<void> {
  // Merge saved templates from before a service-worker restart before writing,
  // so an early webRequest event never overwrites previously captured ops.
  await restoreSession();
  await chrome.storage.session.set({ [SESSION_TEMPLATES_KEY]: { ...templates } });
}

// Fetch an x.com page's raw SSR HTML once to seed any missing captured ops
// (deduped in-flight and rate-limited by a short cooldown so 1s readiness polls
// never spam X).
export async function seedTemplatesFromSsrPage(pageUrl: string): Promise<boolean> {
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
    void chrome.storage.session.set({ [SESSION_AUTH_KEY]: auth });
  }

  const op = details.url.match(CAPTURED_OP_RE)?.[1];
  if (op && templates[op] !== details.url) {
    templates[op] = details.url;
    log('captured', op);
    void persistTemplates();
  }
  return undefined; // observe-only; never block/modify
}

// Reload captured auth + request templates from session storage into memory
// (after a service-worker restart). Awaited before a run so the precondition
// check sees them, not just fired-and-forgotten at init.
export async function restoreSession(): Promise<void> {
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

export function startCapturing(): void {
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

export async function hasAccess(): Promise<boolean> {
  return chrome.permissions.contains({ permissions: ['webRequest'], origins: GRAPHQL_ORIGINS });
}

// Request access through Chrome's optional-permission prompt. Resolves true
// once granted; registers the capture listener on success.
export async function requestGraphqlAccess(): Promise<boolean> {
  const granted =
    (await hasAccess()) ||
    (await chrome.permissions.request({ permissions: ['webRequest'], origins: GRAPHQL_ORIGINS }));
  if (granted) startCapturing();
  return granted;
}

// Replay a captured GraphQL request with the observed session auth. Cookies ride
// along via credentials:'include' + the x.com host permission; the csrf header
// must match the ct0 cookie, which is why we reuse the captured one.
class HttpError extends Error {
  constructor(readonly status: number) {
    super(`X GraphQL responded ${status}`);
  }
}

export async function authedFetchJson(url: string): Promise<unknown> {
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

// X returns rate-limit / "Something went wrong" as a GraphQL errors envelope
// (HTTP 200) just as often as a 429 — both mean "back off".
export class GraphqlError extends Error {
  constructor(messages: string[]) {
    super(`X GraphQL error: ${messages.join('; ')}`);
  }
}

export type ErrorKind = 'rate-limit' | 'transient' | 'permanent';

// 429 and GraphQL error envelopes mean the account is being throttled — stop
// spending the TweetDetail budget. 5xx / network blips are transient (retry). A
// 4xx (deleted/protected tweet) or a mapping miss is permanent (keep the root).
export function classify(err: unknown): ErrorKind {
  if (err instanceof HttpError) return err.status === 429 ? 'rate-limit' : err.status >= 500 ? 'transient' : 'permanent';
  if (err instanceof GraphqlError) return 'rate-limit';
  if (err instanceof TypeError) return 'transient'; // fetch network failure
  return 'permanent';
}
