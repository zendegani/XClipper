// GraphQL acquisition for the Auto Full and Auto Fast batch engines (ADR 0003).
//
// We never ask for a password or a paid API key. With the opt-in `webRequest`
// permission granted, we observe the auth headers the browser ALREADY sends on
// your own x.com GraphQL requests, then replay the timeline endpoint ourselves —
// paginating by cursor (timeline.ts), mapping each tweet to the AST (jsonToAst),
// then writing through the SHARED batch sinks (batch-sink.ts) with the user's
// batch settings. Scroll uses DOM acquisition; all three engines share output.
//
// This module is impure (webRequest, fetch, permissions). Its pure dependencies
// (parse/paginate/map/sinks) are unit-tested; tests/graphql-batch.test.ts drives
// the run loop with the session and sinks mocked. Verify it live:
//   1) chrome://extensions → XClipper → service worker (Inspect)
//   2) await xclipperGraphqlBatch()   // grants permission, then EXPORTS bookmarks
// If it says no request was captured, open https://x.com/i/history, scroll
// once, and re-run.

import type { Document, TweetNode } from '../ast/types';
import type {
  FetchMode,
  GraphqlBatchSource,
  GraphqlBatchProgress,
  GraphqlBatchReadyRequest,
  GraphqlBatchReadyResponse,
  GraphqlBatchStartRequest,
  GraphqlBatchStartResponse,
  GraphqlBatchStatusResponse,
} from '../types/messages';
import type { Routes } from './router';
import type { EmbeddedTweets } from '../graphql/json-to-ast';
import {
  jsonToAst,
  repliesToAnotherAuthor,
  repostOriginal,
  tweetCreatedAtMs,
} from '../graphql/json-to-ast';
import {
  extractArticlePayload,
  tweetDetailEmbeddedTweetIds,
  tweetDetailFocalTweetNode,
  tweetDetailNeedsArticleBody,
  tweetDetailToDocument,
} from '../graphql/tweet-detail';
import { getVariables, paginateTimeline, setVariablesParam } from '../graphql/timeline';
import { loadSettings } from '../shared/settings';
import { recordExport } from '../shared/review-prompt';
import {
  downloadZipArchive,
  itemFiles,
  planBatch,
  renderItem,
  startFileDownload,
  writeCombined,
  writeFiles,
  writeJsonManifest,
  type OutFile,
  type StoredItem,
} from './batch-sink';
import { batchFolderName, uniqueFilename } from './batch-state';
import {
  appendToLedger,
  loadDateCursors,
  loadExported,
  loadIncomplete,
  loadResumeCursors,
  saveDateCursors,
  saveLedgers,
  saveResumeCursors,
} from '../shared/export-ledger';
import {
  authedFetchJson,
  classify,
  GraphqlError,
  hasAccess,
  hasAuth,
  requestGraphqlAccess,
  restoreSession,
  seedTemplatesFromSsrPage,
  startCapturing,
  templates,
} from './x-session';

const log = (...args: unknown[]): void => console.log('[xclipper graphql-batch]', ...args);

// Polled progress for the popup (Auto Full/Auto Fast have no per-item worker tab, so they
// can't reuse the Scroll batch job model). Cancel is cooperative — the run
// loops check the flag at phase boundaries.
let progress: GraphqlBatchProgress = {
  status: 'idle',
  phase: '',
  done: 0,
  total: 0,
  exported: 0,
  skipped: 0,
};
let cancelRequested = false;
const setProgress = (p: Partial<GraphqlBatchProgress>): void => {
  progress = { ...progress, ...p };
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const MAX_RETRIES = 2;
const RETRY_BASE_MS = 1200;

// Per-item TweetDetail fetch — the bookmarks timeline carries only a tweet's
// root, so an Article's full body and a self-thread's continuation tweets both
// come from here (tweetDetailToDocument maps both). Single export also uses it
// for the full text of posts X cut off (resolve-full-text.ts). Built from the captured
// TweetDetail request so the query-id + `features` stay current; we only swap in
// the target id (`focalTweetId` is X's well-known TweetDetail variable). Returns
// null when no TweetDetail request has been observed yet. Retries transient /
// rate-limit failures with backoff; throws the last error otherwise.
// x-web splits full X Article bodies out of TweetDetail into `ArticleByTweetId`.
// Prefer the live captured template; when none was observed yet on an api.x.com
// session, fall back to the known query id (it only takes `{ restId }`).
const DEFAULT_ARTICLE_QUERY_ID = 'bmC5VmRgzWUQZWgha8AHyw';

async function fetchGraphqlWithRetry(url: string): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    try {
      const json = await authedFetchJson(url);
      const errs = (json as { errors?: { message?: string }[] }).errors;
      if (Array.isArray(errs) && errs.length) throw new GraphqlError(errs.map((e) => e.message ?? 'error'));
      return json;
    } catch (err) {
      if (classify(err) === 'permanent' || attempt >= MAX_RETRIES) throw err;
      await sleep(RETRY_BASE_MS * 2 ** attempt + Math.random() * 400);
    }
  }
}

export async function fetchTweetDetailJson(id: string): Promise<unknown | null> {
  const template = templates.TweetDetail;
  if (!template) return null;
  const vars = JSON.parse(getVariables(template)) as Record<string, unknown>;
  vars.focalTweetId = id;
  delete vars.cursor;
  const url = setVariablesParam(template, JSON.stringify(vars));
  return fetchGraphqlWithRetry(url);
}

export async function fetchArticleByTweetIdJson(id: string): Promise<unknown | null> {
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

// A fetched item. `incomplete` means the Document is missing content X's rate
// limit kept us from fetching (today: an article's body or embedded posts),
// so the caller must NOT ledger it — it's quarantined and a later run completes
// it, exactly like an article whose body we never got.
interface TweetDetailFetch {
  doc: Document;
  incomplete: boolean;
}

async function fetchTweetDetailDoc(id: string, sourceUrl?: string): Promise<TweetDetailFetch | null> {
  const json = await fetchTweetDetailJson(id);
  if (json === null) return null;

  let articleOverride: unknown;
  let articleRateLimited = false;
  if (tweetDetailNeedsArticleBody(json, id)) {
    try {
      const articleJson = await fetchArticleByTweetIdJson(id);
      articleOverride = extractArticlePayload(articleJson) ?? undefined;
    } catch (err) {
      if (classify(err) === 'rate-limit') {
        log(`rate-limited fetching ArticleByTweetId ${id} — article left for a re-run`);
        articleRateLimited = true;
      } else {
        log(`ArticleByTweetId ${id} unavailable — keeping preview stub:`, err);
      }
    }
  }

  const { embeds, rateLimited } = await fetchEmbeddedTweets(json, id, articleOverride);
  return {
    doc: tweetDetailToDocument(json, id, sourceUrl, embeds, articleOverride),
    incomplete: articleRateLimited || rateLimited,
  };
}

// Most TweetDetail embeds an article can name. An article with embedded posts is
// rare and usually has one or two; the cap stops a pathological one from eating
// the run's TweetDetail budget (the ones past it still render as links).
const MAX_ARTICLE_EMBEDS = 8;

// A post embedded in an X Article body is named by id ONLY — its content appears
// nowhere in the article's own TweetDetail — so each needs its own fetch to
// reach the parity the DOM path gets from `[data-testid="simpleTweet"]`
// (issue #123). Either way the mapper renders the embed, so a miss costs a link
// rather than the silent hole this replaces — but the two kinds of miss end
// differently: a post that's gone (deleted/protected) can never be fetched, so
// the link IS the final answer, while a rate limit is temporary and must leave
// the article un-ledgered for a re-run.
async function fetchEmbeddedTweets(
  json: unknown,
  articleId: string,
  articleOverride?: unknown
): Promise<{ embeds?: EmbeddedTweets; rateLimited: boolean }> {
  const ids = tweetDetailEmbeddedTweetIds(json, articleId, articleOverride).slice(0, MAX_ARTICLE_EMBEDS);
  if (ids.length === 0) return { rateLimited: false };
  const embeds = new Map<string, TweetNode>();
  let rateLimited = false;
  for (const id of ids) {
    try {
      const embedJson = await fetchTweetDetailJson(id);
      if (embedJson) embeds.set(id, tweetDetailFocalTweetNode(embedJson, id));
    } catch (err) {
      if (classify(err) === 'rate-limit') {
        // Stop asking for the rest — they'd fail too, and each try digs the
        // session deeper into X's limit.
        log(`rate-limited fetching embedded post ${id} — article left for a re-run`);
        rateLimited = true;
        break;
      }
      log(`embedded post ${id} unavailable — linking to it instead:`, err);
    }
  }
  return { embeds, rateLimited };
}

// Run `fn` over `items` with at most `limit` in flight (TweetDetail is one
// request per item; this keeps us well under X's GraphQL rate limits).
async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) await fn(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
}

// A retweet is a tweet by the profile owner (the retweeter) carrying the
// original under legacy.retweeted_status_result (or x-web's
// retweeted_tweet_results / reposted_tweet_results) — so an author===owner
// check can't catch it. Detect it structurally instead.
function isRepost(raw: unknown): boolean {
  if (repostOriginal(raw) !== null) return true;
  const t = ((raw as { tweet?: unknown }).tweet ?? raw) as {
    retweeted_tweet_results?: unknown;
    reposted_tweet_results?: unknown;
    retweeted_status_result?: unknown;
    legacy?: { retweeted_status_result?: unknown };
  };
  return Boolean(
    t.retweeted_tweet_results ||
      t.reposted_tweet_results ||
      t.retweeted_status_result ||
      t.legacy?.retweeted_status_result
  );
}

export interface GraphqlBatchResult {
  exported: number;
  skipped: number;
  folder: string;
}

// Which captured GraphQL operations back each source, + a label for progress.
// Listed newest-first: X renames these (e.g. `Bookmarks` → `BookmarkTimeline`,
// `Likes` → `likesQuery`, `UserTweets` → `UserOriginalsTimeline`), and old
// names keep working for clients still served them, so whichever was captured
// is used (#107).
const SOURCE_CONFIG: Record<GraphqlBatchSource, { ops: string[]; label: string; ssrUrl?: string }> = {
  bookmarks: { ops: ['BookmarkTimeline', 'Bookmarks'], label: 'bookmarks', ssrUrl: 'https://x.com/i/history' },
  profile: { ops: ['UserOriginalsTimeline', 'UserTweets'], label: 'posts' },
  likes: { ops: ['likesQuery', 'Likes'], label: 'likes', ssrUrl: 'https://x.com/i/history/likes' },
};

// Not a source. Resume and Date range keep a second frontier for the profile
// Reposts tab, so a later run does not re-read reposts already passed (#110).
const PROFILE_REPOSTS_CURSOR = 'profileReposts';

// The captured request for a source's feed, or undefined if none was seen yet.
const feedTemplate = (source: GraphqlBatchSource): string | undefined =>
  SOURCE_CONFIG[source].ops.map((op) => templates[op]).find(Boolean);

export interface GraphqlBatchOptions {
  source?: GraphqlBatchSource;
  // Profile owner's handle — reposts (author ≠ handle) are skipped, matching
  // Scroll profile export.
  handle?: string;
  // YYYY-MM-DD bounds on the tweet date; out-of-range items are skipped before
  // expansion, so a tighter range avoids X's TweetDetail rate limit.
  fromDate?: string;
  toDate?: string;
  maxItems?: number;
  // Auto Full expands self-threads (default); false selects Auto Fast. Both still fetch
  // TweetDetail for articles and replies to other authors.
  expandThreads?: boolean;
  // Fetch mode (issue #83): 'recent' paginates from the top; 'resume' continues
  // from the saved per-source cursor (deep backfill); 'dateRange' deep-scans from
  // the top for posts within fromDate..toDate — dedups against history but does
  // NOT read or advance the resume cursor, so it never disturbs a Resume run.
  paginate?: FetchMode;
}

// At most this many TweetDetail fetches in flight during expansion. Kept low on
// purpose: bursting TweetDetail (we saw ~6-wide bursts trip X's per-account
// quota at ~150 calls, soft-blocking the user's own browsing with "Something
// went wrong"). Gentle + stop-on-rate-limit protects the session.
const TWEET_DETAIL_CONCURRENCY = 3;

// Items collected per Auto Full run. Deliberately matched to the ~150-call
// TweetDetail budget above (not the Scroll batch's 200): if collection
// exceeds the expansion budget, every run leaves the overflow as un-expanded
// stubs, and since the next run completes that backlog FIRST, the leftover
// compounds upward each run. Sizing the run to the budget means a run expands
// everything it collects — no growing backlog.
const AUTO_FULL_MAX_ITEMS = 150;

// Auto Fast (#85) skips self-thread expansion, raising the collection cap. Articles
// and replies to other authors still need TweetDetail and can hit its rate limit.
const AUTO_FAST_MAX_ITEMS = 3000;

// Feed pages a run will walk. Recent scans the top, so a small window is enough.
// The deep modes need a much larger ceiling: Resume pages PAST everything already
// exported to reach fresh items; Date range pages down to an old tweet-date
// window. Resume only pays that cost once (its saved frontier starts the next run
// deep); Date range pays it each run (it never saves a cursor).
const RECENT_MAX_PAGES = 25;
const RESUME_MAX_PAGES = 150;

// Politeness gap between feed pages during a deep crawl — a deep run makes many
// back-to-back feed requests, and X soft-blocks bursts, so space them out.
// Recent's short window doesn't need it.
const RESUME_PAGE_DELAY_MS = 250;

// Subfolder for items whose thread/article expansion was cut short by X's rate
// limit — they're written as root-only stubs, aren't ledgered, and a re-run
// completes them. Quarantining them here (and out of the combined/manifest)
// keeps them from masquerading as complete exports (issue #81). Named to signal
// both the state and the fix.
const INCOMPLETE_SUBFOLDER = '_incomplete_rerun_to_complete';

// Chrome shuts an MV3 service worker down after ~30 s with no extension event
// or API call. A long video download sends neither (downloads.onChanged skips
// byte progress), so the run would die mid-write (#117). Calling a cheap API
// resets that timer; ping it for as long as a run is in flight.
const KEEPALIVE_MS = 20_000;

// How long a finished post waits before the ledger is saved mid-run (#148).
// Short enough that a cut-off run loses at most a few seconds of work.
const PROGRESS_SAVE_MS = 2_000;

export async function runGraphqlBatchExport(opts: GraphqlBatchOptions = {}): Promise<GraphqlBatchResult | null> {
  const keepAlive = setInterval(() => void chrome.runtime.getPlatformInfo(), KEEPALIVE_MS);
  try {
    return await exportGraphqlBatch(opts);
  } finally {
    clearInterval(keepAlive);
  }
}

// Fetch the chosen source feed via GraphQL, map each tweet to the AST, and
// expand content according to the engine via
// per-item TweetDetail, then postProcess + write through the SHARED sinks
// (per-item files / combined / data.json) using the user's batch settings.
// Honors the dedup ledger and the hard item cap. Console:
//   await xclipperGraphqlBatch()                       // Auto Full
//   await xclipperGraphqlBatch({ expandThreads: false }) // Auto Fast (articles/replies still expand)
async function exportGraphqlBatch(opts: GraphqlBatchOptions = {}): Promise<GraphqlBatchResult | null> {
  const expandThreads = opts.expandThreads ?? true;
  const maxItems = opts.maxItems ?? (expandThreads ? AUTO_FULL_MAX_ITEMS : AUTO_FAST_MAX_ITEMS);
  const source = opts.source ?? 'bookmarks';
  const handleRaw = opts.handle?.replace(/^@/, ''); // original case, for display
  const handle = handleRaw?.toLowerCase(); // for the repost filter
  const cfg = SOURCE_CONFIG[source];
  // Date bounds on the tweet date (inclusive). `to` extends to end-of-day.
  const fromMs = opts.fromDate ? Date.parse(opts.fromDate) : -Infinity;
  const toMs = opts.toDate ? Date.parse(opts.toDate) + 86399999 : Infinity;
  const dateFiltered = fromMs !== -Infinity || toMs !== Infinity;
  cancelRequested = false;
  setProgress({
    status: 'running',
    phase: `Fetching ${cfg.label}…`,
    source,
    ...(handleRaw ? { handle: handleRaw } : {}),
    done: 0,
    total: 0,
    exported: 0,
    skipped: 0,
    folder: undefined,
    rateLimited: false,
    needTweetDetail: false,
    error: undefined,
  });
  if (!(await requestGraphqlAccess())) {
    log('permission denied — Auto Full/Auto Fast need the optional webRequest access');
    setProgress({ status: 'error', error: 'Permission denied — select Auto Full or Auto Fast first.' });
    return null;
  }
  await restoreSession(); // reload captured auth/templates if the SW restarted
  if (!feedTemplate(source) && cfg.ssrUrl && hasAuth()) {
    await seedTemplatesFromSsrPage(cfg.ssrUrl);
  }
  // Auto Full/Auto Fast replay captured requests: the source feed, and (to expand
  // threads/articles) TweetDetail. A profile with Include reposts also needs the
  // Reposts tab — X no longer mixes those into the Posts feed (#110). After an
  // extension reload none of these have been seen yet. Check up front (before
  // paginating) and give one plain hint — the user does it once, then it works.
  const settings = await loadSettings();
  // Profile: drop reposts unless the user opted to include them (matches Scroll).
  const includeProfileReposts = source === 'profile' && settings.includeReposts;
  const skipReposts = source === 'profile' && !settings.includeReposts;
  const template = feedTemplate(source);
  const needFeed = !template;
  const needReposts = includeProfileReposts && !templates.UserRepostsTimeline;
  const needTweetDetail = expandThreads && !templates.TweetDetail;
  if (needFeed || needReposts || needTweetDetail) {
    const steps = [
      needFeed ? `reload your ${cfg.label} page` : '',
      needReposts ? (handleRaw ? `open x.com/${handleRaw}/reposts` : "open this profile's Reposts tab") : '',
      needTweetDetail ? 'open any one tweet' : '',
    ].filter(Boolean);
    steps[0] = steps[0].charAt(0).toUpperCase() + steps[0].slice(1);
    const msg = `${steps.join(' and ')}, then click Export again.`;
    // "missing:true" means that capture is absent. The operation name alone
    // looked like the capture had succeeded (issue #110 retest).
    log(
      `preconditions missing (feed missing:${needFeed}, reposts missing:${needReposts}, tweetDetail missing:${needTweetDetail})`
    );
    setProgress({ status: 'error', needTweetDetail, error: msg });
    return null;
  }
  if (includeProfileReposts) setProgress({ phase: 'Fetching posts & reposts…' });
  // The same output rules Scroll follows (batch-sink.ts planBatch).
  const plan = planBatch(settings, settings.batchFormat ?? 'md', settings.batchOutput ?? 'separate');
  const { format, output, zip } = plan;

  const now = new Date();
  const prefix = settings.downloadFolder.trim();
  const folder = (prefix ? `${prefix}/` : '') + batchFolderName(now);

  const ledger = new Set(await loadExported());
  let ledgerArr = [...ledger];
  // Ids a previous rate-limited run left incomplete — retried by direct
  // TweetDetail fetch below (feed-independent, so Recent/Resume both finish them).
  const prevIncomplete = new Set(await loadIncomplete());
  let skipped = 0;

  // Write bookkeeping, hoisted so writeOne can run both here (streamed, in the
  // collect loop) and in the final write phase. Reliable items land in the run
  // folder root and drive the combined digest + data.json; rate-limit stubs are
  // quarantined under INCOMPLETE_SUBFOLDER (issue #81).
  const usedFilenames: string[] = [];
  const stubFilenames: string[] = [];
  const items: StoredItem[] = [];
  // Zip mode: per-item files accumulate here instead of downloading, then land
  // as one archive after the write phase.
  const zipFiles: OutFile[] = [];
  // Carry incomplete-id memory forward: drop ids that completed this run, add
  // ids still written as stubs — so next run expands the leftovers first.
  const nextIncomplete = new Set(prevIncomplete);
  let incomplete = 0;

  // Save the ledger while the run goes, not only at the end: a run cut off
  // mid-write (worker shutdown, extension reload, crash) would otherwise lose
  // it all, and every later run re-exports what this one wrote (#148). A post
  // only counts once its files are on disk (markDone), and saves are debounced
  // so an Auto Fast run doesn't rewrite a 5000-id array per post. Zip and Combined
  // put nothing on disk until the end, so they keep the end-of-run save only.
  const saveProgress = (): Promise<void> => saveLedgers(ledgerArr, [...nextIncomplete]);
  const saveAsWeGo = output !== 'combined' && !zip;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleSave = (): void => {
    saveTimer ??= setTimeout(() => {
      saveTimer = undefined;
      void saveProgress();
    }, PROGRESS_SAVE_MS);
  };

  // Write one collected item. Filename dedup, items and stub bookkeeping happen
  // SYNCHRONOUSLY before the returned download promise, so streamed writes fired
  // back-to-back in the collect loop can't race each other on that state. The
  // ledger waits for the download (markDone), so it never names a post whose
  // file isn't on disk yet.
  const writeOne = (s: Item): Promise<void> => {
    const { doc, feedId } = s;
    // Expansion can change the canonical id, so track both — see Item.feedId.
    const expandedId = doc.metadata.tweetId;
    // Un-ledgered but written = we couldn't finish it (no body, or an embedded
    // post X rate-limited us out of). Quarantine it so it can't pass for a
    // complete export, and so the next run knows to redo it.
    const isStub = !s.ledger;
    const result = renderItem(doc, plan);
    if (isStub) {
      const filename = uniqueFilename(stubFilenames, result.filename);
      stubFilenames.push(filename.toLowerCase());
      if (feedId) nextIncomplete.add(feedId);
      incomplete++;
      if (output === 'combined') return Promise.resolve();
      const files = itemFiles(doc, result, filename, plan);
      if (zip) {
        zipFiles.push(...files.map((f) => ({ ...f, path: `${INCOMPLETE_SUBFOLDER}/${f.path}` })));
        return Promise.resolve();
      }
      return writeFiles(`${folder}/${INCOMPLETE_SUBFOLDER}`, files);
    }
    const filename = uniqueFilename(usedFilenames, result.filename);
    usedFilenames.push(filename.toLowerCase());
    items.push({ url: doc.metadata.sourceUrl, filename, doc });
    const markDone = (): void => {
      // Ledger both ids the post can appear under, so the next run's feed dedups
      // it whichever id it presents (the feed id, or the canonical id).
      // A profile repost is a different save. Ledger only the repost event, so
      // a later export of the original post is still kept (#110).
      const repostSave = !!doc.metadata.repost;
      if (s.ledger) {
        if (feedId) ledgerArr = appendToLedger(ledgerArr, feedId);
        if (!repostSave && expandedId && expandedId !== feedId) {
          ledgerArr = appendToLedger(ledgerArr, expandedId);
        }
      }
      if (feedId) nextIncomplete.delete(feedId);
      if (!repostSave && expandedId) nextIncomplete.delete(expandedId);
      if (saveAsWeGo) scheduleSave();
    };
    if (output === 'combined') {
      markDone();
      return Promise.resolve();
    }
    const files = itemFiles(doc, result, filename, plan);
    if (zip) {
      zipFiles.push(...files);
      markDone();
      return Promise.resolve();
    }
    return writeFiles(folder, files).then(markDone);
  };

  // Auto Fast pipeline: a root that needs no article or reply expansion is
  // complete the moment the feed maps it — so write it straight away, overlapping
  // the next page's fetch instead of bursting every download at the end. Scoped
  // to separate-files output (the thousands-of-loose-files case this targets):
  // articles still need TweetDetail (expanded below), and the combined/both
  // digest is order-sensitive, so those keep the end-of-run write.
  const streamReadyItems = !expandThreads && output === 'separate';
  const streamedWrites: Promise<void>[] = [];

  // Recent starts from the top. Resume continues from this source's saved
  // frontier (deep backfill). Date range deep-scans from the top for a tweet-date
  // window — like Recent's start, but it must reach deep, so it shares Resume's
  // page budget and pacing without ever touching the resume cursor (#83).
  const fetchMode = opts.paginate ?? 'recent';
  const deepCrawl = fetchMode === 'resume' || fetchMode === 'dateRange';
  const resumeCursors = await loadResumeCursors();
  const dateCursors = fetchMode === 'dateRange' ? await loadDateCursors() : {};
  // Date range keys its window so a changed range restarts from the top.
  const dateWindow = { from: opts.fromDate ?? '', to: opts.toDate ?? '' };
  // Frontier to persist for the next Resume run — advances only past pages we
  // fully consume; starts wherever this run started. Only Resume saves it.
  const feedStart = (templateUrl: string, cursorKey: string): { url: string; frontier: string | null } => {
    const vars = JSON.parse(getVariables(templateUrl)) as Record<string, unknown>;
    delete vars.cursor;
    if (fetchMode === 'resume' && resumeCursors[cursorKey]) vars.cursor = resumeCursors[cursorKey];
    else if (fetchMode === 'dateRange') {
      const d = dateCursors[cursorKey];
      if (d && d.from === dateWindow.from && d.to === dateWindow.to) vars.cursor = d.cursor;
    }
    const frontier = (vars.cursor as string | undefined) ?? null;
    return { url: setVariablesParam(templateUrl, JSON.stringify(vars)), frontier };
  };

  // 1) Collect: paginate the source feed, mapping each root tweet, skipping
  //    anything already exported. (Cheap — pure mapping, no per-item fetch yet.)
  //    `needsExpand` items get a TweetDetail fetch next; `ledger` decides whether
  //    to mark the item done (false = re-run should retry it). For a profile,
  //    `handle` is set and reposts are skipped unless Include reposts is on.
  //    When it is on, the Reposts tab is merged in and each row is saved as
  //    the original post (#110).
  interface Item {
    doc: Document;
    needsExpand: boolean;
    ledger: boolean;
    // The id the FEED presented for this item — what next run's dedup check
    // uses. Expansion can replace doc.metadata.tweetId with a different
    // canonical id (edited tweets), so we must ledger
    // this one too or the post re-exports every run.
    feedId: string;
    // Set once the Auto Fast pipeline already streamed this item to disk during
    // collection, so the final write phase skips it.
    written?: boolean;
  }
  const selected: Item[] = [];
  // Resume and Date range crawl deep (past everything already exported, or down
  // to an old tweet-date window) so they get a large page ceiling; Recent only
  // scans the top.
  const maxPages = deepCrawl ? RESUME_MAX_PAGES : RECENT_MAX_PAGES;

  // Two feeds, merged newest-activity first, so a small cap still includes a
  // recent repost instead of filling up on Posts alone (#110). Each feed keeps
  // its own frontier. A page cut short by maxItems is re-fetched next run.
  type TimelineYield = { tweetResults: unknown[]; cursor: string | null };
  interface OpenFeed {
    iter: AsyncIterator<TimelineYield>;
    page: IteratorResult<TimelineYield>;
    index: number;
    frontier: string | null;
  }
  const openFeed = async (url: string, frontier: string | null): Promise<OpenFeed> => {
    const iter = paginateTimeline(url, authedFetchJson, { maxPages })[Symbol.asyncIterator]();
    let page: IteratorResult<TimelineYield>;
    try {
      page = await iter.next();
    } catch (err) {
      // Partial export is honest — we still write whatever we collected.
      log('fetch stopped early:', err);
      page = { done: true, value: undefined };
    }
    return { iter, page, index: 0, frontier };
  };
  const head = (feed: OpenFeed): unknown | undefined =>
    feed.page.done ? undefined : feed.page.value.tweetResults[feed.index];
  const consume = async (feed: OpenFeed): Promise<void> => {
    if (feed.page.done) return;
    feed.index++;
    if (feed.index < feed.page.value.tweetResults.length) return;
    feed.frontier = feed.page.value.cursor;
    const more = !!feed.page.value.cursor;
    // Space out a deep crawl so many back-to-back feed pages don't trip X's
    // rate limit. Recent's short window skips the delay.
    if (deepCrawl && more) await sleep(RESUME_PAGE_DELAY_MS);
    try {
      feed.page = await feed.iter.next();
    } catch (err) {
      log('fetch stopped early:', err);
      feed.page = { done: true, value: undefined };
    }
    feed.index = 0;
    log(`fetched ${selected.length}${skipped ? ` (skipped ${skipped} already-exported)` : ''}`);
    setProgress({ done: selected.length, skipped });
  };
  // A repost joins the merge, and a date range, by when this profile reposted
  // it. The saved file is the original post, plus who reposted it.
  const createdMs = (raw: unknown): number => tweetCreatedAtMs(raw);
  const take = (raw: unknown): void => {
    const original = includeProfileReposts ? repostOriginal(raw) : null;
    // Only a profile run with Include reposts unwraps the row. Bookmarks and
    // Likes keep the wrapper they already saved. A repost with no original
    // post is skipped — the "RT @…" text is not the post.
    if (isRepost(raw) && (skipReposts || (includeProfileReposts && !original))) return;
    const payload = original ?? raw;
    let doc: Document;
    try {
      doc = jsonToAst(payload);
    } catch (err) {
      log('skip unreadable post:', err);
      return;
    }
    if (!doc.metadata.tweetId) return;
    // The file stays the original post. Record who reposted it, and dedup on
    // the repost event, so the author's own export of this post is still saved.
    let feedId = doc.metadata.tweetId;
    if (original) {
      try {
        const wrap = jsonToAst(raw);
        const who = wrap.metadata.author;
        if (who.handle || who.name) {
          doc.metadata.repost = { name: who.name, handle: who.handle, date: wrap.metadata.date };
        }
        if (wrap.metadata.tweetId) feedId = wrap.metadata.tweetId;
      } catch (err) {
        log('repost wrapper unreadable:', err);
      }
    }
    if (skipReposts && handle && doc.metadata.author.handle.toLowerCase() !== handle) {
      return; // rarely, a top-level post by someone other than the profile owner
    }
    if (dateFiltered) {
      const d = createdMs(raw);
      if (d === Number.NEGATIVE_INFINITY || d < fromMs || d > toMs) return;
    }
    if (ledger.has(feedId)) {
      skipped++;
      return;
    }
    if (prevIncomplete.has(feedId)) return; // retried by id below — don't double-collect
    // Auto Fast still fetches a reply to someone else: the posts it answers
    // only come with TweetDetail (issue #154).
    const needsExpand = doc.metadata.type === 'article' || expandThreads || repliesToAnotherAuthor(payload);
    const item: Item = { doc, needsExpand, ledger: !needsExpand, feedId };
    selected.push(item);
    // Stream complete (non-article) roots to disk as they arrive, so their
    // downloads overlap the rest of the crawl instead of piling up at the end.
    if (streamReadyItems && !item.needsExpand) {
      streamedWrites.push(writeOne(item));
      item.written = true;
    }
  };

  const postsStart = feedStart(template, source);
  const postsFeed = await openFeed(postsStart.url, postsStart.frontier);
  let repostsFeed: OpenFeed | null = null;
  if (includeProfileReposts && templates.UserRepostsTimeline) {
    const repostsStart = feedStart(templates.UserRepostsTimeline, PROFILE_REPOSTS_CURSOR);
    repostsFeed = await openFeed(repostsStart.url, repostsStart.frontier);
  }
  while (!cancelRequested && selected.length < maxItems) {
    const post = head(postsFeed);
    const repost = repostsFeed ? head(repostsFeed) : undefined;
    if (post == null && repost == null) break;
    const useRepost =
      repostsFeed != null && repost != null && (post == null || createdMs(repost) > createdMs(post));
    const raw = useRepost ? repost : post;
    if (raw == null) break;
    await consume(useRepost && repostsFeed ? repostsFeed : postsFeed);
    take(raw);
  }
  setProgress({ done: selected.length, skipped });

  // 2) Complete the backlog FIRST: items a previous run left incomplete, by a
  //    DIRECT TweetDetail fetch by id — feed-independent, so they finish no
  //    matter where Recent/Resume paginated (issue #83). Success → a full
  //    Document, written to the root and ledgered (unless a rate limit cost it
  //    an embedded post — then it stays quarantined for the next run); a
  //    permanent failure (deleted/protected) → dropped from the incomplete set;
  //    a rate-limit → stop and leave the rest pending. Running first means the
  //    limited TweetDetail budget always clears the backlog before fresh items.
  let rateLimited = false;
  const retryItems: Item[] = [];
  const gaveUp = new Set<string>(); // permanently-failed ids to drop from the incomplete set
  if (prevIncomplete.size > 0 && templates.TweetDetail) {
    const ids = [...prevIncomplete];
    setProgress({ phase: 'Expanding earlier items…', total: ids.length, done: 0 });
    let done = 0;
    await mapLimit(ids, TWEET_DETAIL_CONCURRENCY, async (id) => {
      if (rateLimited || cancelRequested) return; // budget spent / cancelled — leave pending
      try {
        const full = await fetchTweetDetailDoc(id); // sourceUrl derived from the response
        if (full) {
          retryItems.push({ doc: full.doc, needsExpand: false, ledger: !full.incomplete, feedId: id });
          if (full.incomplete) rateLimited = true;
        }
      } catch (err) {
        if (classify(err) === 'rate-limit') rateLimited = true;
        else gaveUp.add(id); // deleted/protected — nothing left to complete
      }
      setProgress({ done: ++done });
    });
    log(`completed ${retryItems.length}/${ids.length} earlier incomplete item(s)${gaveUp.size ? ` (${gaveUp.size} gone)` : ''}`);
  }

  // 3) Expand fresh items via per-item TweetDetail: articles, replies to other
  //    authors, and self-threads in Auto Full. Articles go FIRST (their body only exists
  //    via TweetDetail). On the first rate-limit signal we STOP (rather than
  //    hammer X and degrade the user's session); stopped/rate-limited items are
  //    NOT ledgered, so a re-run retries them.
  const toExpand = selected.filter((s) => s.needsExpand);
  if (toExpand.length > 0 && !templates.TweetDetail) {
    // Abort before writing — otherwise we'd dump a folder of root-only stubs
    // that aren't ledgered and you'd re-export them all next run anyway.
    log('no TweetDetail request captured — open any one tweet, then re-run (nothing written)');
    setProgress({
      status: 'error',
      needTweetDetail: true,
      error: 'Open any one tweet, then click Export again.',
    });
    return null;
  } else if (toExpand.length > 0) {
    // Auto Fast (expandThreads off) still expands articles — their body needs the
    // TweetDetail fetch — and replies to others, for the posts they answer.
    // Name only what this run actually expands.
    setProgress({
      phase: expandThreads ? 'Expanding threads & articles…' : 'Expanding articles & replies…',
      total: toExpand.length,
      done: 0,
    });
    const ordered = [...toExpand].sort(
      (a, b) => Number(b.doc.metadata.type === 'article') - Number(a.doc.metadata.type === 'article')
    );
    let expanded = 0;
    let unavailable = 0;
    let processed = 0;
    await mapLimit(ordered, TWEET_DETAIL_CONCURRENCY, async (s) => {
      if (rateLimited || cancelRequested) return; // budget spent / cancelled — leave pending
      try {
        const full = await fetchTweetDetailDoc(s.doc.metadata.tweetId, s.doc.metadata.sourceUrl);
        if (full) {
          // TweetDetail is the original post. Keep who reposted it.
          const repost = s.doc.metadata.repost;
          s.doc = full.doc;
          if (repost) s.doc.metadata.repost = repost;
        }
        // An embed lost to the rate limit leaves the article un-ledgered, so
        // the re-run that fetches it replaces the link-only version.
        s.ledger = !full?.incomplete;
        if (full?.incomplete) rateLimited = true;
        expanded++;
      } catch (err) {
        if (classify(err) === 'rate-limit') {
          rateLimited = true; // stop opening new fetches; this item stays pending
        } else {
          s.ledger = true; // deleted/protected — the root tweet is the final answer
          unavailable++;
        }
      }
      setProgress({ done: ++processed });
    });
    log(`expanded ${expanded}/${toExpand.length} via TweetDetail${unavailable ? ` (${unavailable} unavailable, kept root)` : ''}`);
    const pending = toExpand.filter((s) => !s.ledger).length;
    if (rateLimited && pending > 0) {
      log(
        `hit X's TweetDetail rate limit — stopped to protect your session. ${pending} item(s) were exported incomplete (a root tweet, an article stub, or an article whose embedded post is a link) and were NOT marked done; re-run Auto Full or Auto Fast later (a few minutes) and the dedup ledger will fetch just those.`
      );
    }
  }

  // 4) Write the rest. Completed backlog items (retryItems) go first, then this
  // run's fresh collection minus whatever the Auto Fast pipeline already
  // streamed during collection. On a normal/rate-limited run we write
  // everything; on CANCEL we write only the items actually processed
  // (ledger=true), so "stop at 5" yields ~5 files like Scroll — the rest stay
  // un-ledgered for a re-run.
  const allItems = [...retryItems, ...selected];
  const toWrite = cancelRequested ? allItems.filter((s) => s.ledger) : allItems;
  const remaining = toWrite.filter((s) => !s.written);
  // Streamed items are already written; count them so the bar doesn't reset from
  // "2000" back to "0" for a pure Auto Fast run whose remainder is near-empty.
  let processed = toWrite.length - remaining.length;
  setProgress({ phase: 'Writing files…', total: toWrite.length, done: processed });
  for (const s of remaining) {
    await writeOne(s);
    setProgress({ done: ++processed });
  }
  // Drain any downloads the Auto Fast pipeline streamed during collection, so
  // every file is on disk before we write the manifest and finalize.
  await Promise.all(streamedWrites);
  // Zip mode: everything writeOne collected (stubs included) as one archive.
  if (zip) await downloadZipArchive(folder, zipFiles);

  if (items.length > 0) {
    await writeJsonManifest(
      folder,
      { jobId: `graphql-${now.getTime()}`, status: 'done', completed: items.length, failures: [] },
      items
    );
    if (output === 'both' || output === 'combined') {
      await writeCombined(folder, plan, items.map((i) => i.doc));
    }
    void recordExport();
  }
  // Backlog items that came back deleted/protected are gone — stop tracking them.
  for (const id of gaveUp) nextIncomplete.delete(id);
  // Persisted regardless of items.length (an all-stub run still owes a re-run).
  // A pending mid-run save would only repeat older state, so drop it.
  clearTimeout(saveTimer);
  await saveProgress();
  const cancelled = cancelRequested;
  // Remember where to continue next time (Resume and Date range keep separate
  // cursors). Skip on cancel — a cancelled run may have paginated past items it
  // never wrote, and we must not skip those.
  if (!cancelled && (fetchMode === 'resume' || fetchMode === 'dateRange')) {
    const remember = (key: string, frontier: string | null): void => {
      if (!frontier) return;
      if (fetchMode === 'resume') resumeCursors[key] = frontier;
      else dateCursors[key] = { cursor: frontier, from: dateWindow.from, to: dateWindow.to };
    };
    remember(source, postsFeed.frontier);
    if (repostsFeed) remember(PROFILE_REPOSTS_CURSOR, repostsFeed.frontier);
    if (fetchMode === 'resume') await saveResumeCursors(resumeCursors);
    else await saveDateCursors(dateCursors);
  }
  log(
    `${cancelled ? 'cancelled' : 'done'} — exported ${items.length}` +
      `${incomplete ? `, ${incomplete} incomplete (rate-limited) → ${INCOMPLETE_SUBFOLDER}/` : ''}` +
      ` → ${folder}/ (${skipped} skipped; ${format}/${output})`
  );
  setProgress({
    status: cancelled ? 'cancelled' : 'done',
    phase: cancelled ? 'Cancelled' : 'Done',
    exported: items.length,
    skipped,
    folder,
    rateLimited,
    total: toWrite.length,
    done: toWrite.length,
  });
  return { exported: items.length, skipped, folder };
}


// Debug/fixture capture: download the raw TweetDetail JSON for one status id,
// reusing the already-granted Auto Full/Auto Fast auth (no Network-tab fiddling). Console:
//   await xclipperDumpTweetDetail('2046902326657749114')
async function dumpTweetDetail(id: string): Promise<void> {
  if (!(await requestGraphqlAccess())) return void log('permission denied');
  const template = templates.TweetDetail;
  if (!template) return void log('no TweetDetail request seen yet — open any tweet once, then retry');
  const vars = JSON.parse(getVariables(template)) as Record<string, unknown>;
  vars.focalTweetId = id;
  delete vars.cursor;
  const json = await authedFetchJson(setVariablesParam(template, JSON.stringify(vars)));
  const url = `data:application/json;base64,${btoa(unescape(encodeURIComponent(JSON.stringify(json))))}`;
  await startFileDownload({ url, filename: `xclipper-debug/tweetdetail-${id}.json` });
  log('dumped TweetDetail', id, '→ Downloads/xclipper-debug/');
}

export function initGraphqlBatch(): void {
  void restoreSession();
  // Register synchronously at SW startup whenever optional webRequest is already
  // granted so Chrome MV3 persists the wake-up listener across idle restarts.
  startCapturing();
  // Re-arm capture across service-worker restarts if access was already granted.
  void hasAccess().then((ok) => {
    if (ok) startCapturing();
  });
  chrome.permissions.onAdded.addListener(() => {
    // Re-check full access on ANY permission/origin grant: upgrading an
    // existing install adds `*://api.x.com/*` while `webRequest` was already
    // granted, so `p.permissions` does not mention `webRequest`.
    void hasAccess().then((ok) => {
      if (ok) startCapturing();
    });
  });
  const globals = globalThis as Record<string, unknown>;
  globals.xclipperGraphqlBatch = runGraphqlBatchExport;
  // Deprecated alias kept for one release.
  globals.xclipperFastBatch = (opts?: GraphqlBatchOptions) => {
    console.warn('[xclipper graphql-batch] xclipperFastBatch is deprecated; use xclipperGraphqlBatch instead.');
    return runGraphqlBatchExport(opts);
  };
  globals.xclipperDumpTweetDetail = dumpTweetDetail;
}

function startGraphqlBatch(m: GraphqlBatchStartRequest): GraphqlBatchStartResponse {
  if (progress.status === 'running') {
    return { success: false, error: 'An Auto Full/Auto Fast run is already in progress.' };
  }
  void runGraphqlBatchExport({
    ...(m.source ? { source: m.source } : {}),
    ...(m.handle ? { handle: m.handle } : {}),
    ...(m.fromDate ? { fromDate: m.fromDate } : {}),
    ...(m.toDate ? { toDate: m.toDate } : {}),
    ...(m.expandThreads === undefined ? {} : { expandThreads: m.expandThreads }),
    ...(m.paginate ? { paginate: m.paginate } : {}),
  });
  return { success: true };
}

async function graphqlBatchReady(msg: GraphqlBatchReadyRequest): Promise<GraphqlBatchReadyResponse> {
  await restoreSession(); // templates may live in session storage after a SW restart
  const src = msg.source ?? 'bookmarks';
  if (await hasAccess()) {
    startCapturing();
    const ssrUrl = SOURCE_CONFIG[src].ssrUrl;
    if (!feedTemplate(src) && ssrUrl && hasAuth()) {
      await seedTemplatesFromSsrPage(ssrUrl);
    }
  }
  return {
    feed: !!feedTemplate(src),
    tweetDetail: !!templates.TweetDetail,
    ...(src === 'profile' ? { reposts: !!templates.UserRepostsTimeline } : {}),
  };
}

// Popup → background controls. Only extension pages may drive these, same as
// the Scroll batch messages.
export const graphqlBatchRoutes: Routes = {
  GRAPHQL_BATCH_START: { trust: ['extension-page'], handle: startGraphqlBatch },
  GRAPHQL_BATCH_STATUS: {
    trust: ['extension-page'],
    handle: (): GraphqlBatchStatusResponse => ({ progress }),
  },
  GRAPHQL_BATCH_CANCEL: {
    trust: ['extension-page'],
    handle: () => {
      cancelRequested = true;
      return {};
    },
  },
  GRAPHQL_BATCH_READY: { trust: ['extension-page'], handle: graphqlBatchReady },
};
