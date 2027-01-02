// GraphQL acquisition orchestrator for the Auto Full and Auto Fast batch
// engines (ADR 0003).
//
// Wires four focused pieces together:
//   1. XGraphqlClient (x-graphql-client.ts) — auth/template capture & replay
//   2. Feed-merge planner (graphql-feed-planner.ts) — cursors, merge, filtering
//   3. Expansion phase (graphql-expand.ts) — backlog, TweetDetail, articles, embeds
//   4. Per-run batch sink (batch-sink.ts openRun) — rendering, collisions, zip,
//      incomplete quarantine, data.json, Compilation, and recordExport()
//
// Export history stays here (ADR 0003 #14: records both feed id and expanded
// id, never records incomplete posts, and persists mid-run on a debounce).
//
// Verify it live:
//   1) chrome://extensions → XClipper → service worker (Inspect)
//   2) await xclipperGraphqlBatch()   // grants permission, then EXPORTS bookmarks
// If it says no request was captured, open https://x.com/i/history, scroll
// once, and re-run.

import type {
  FetchMode,
  GraphqlBatchProgress,
  GraphqlBatchReadyRequest,
  GraphqlBatchReadyResponse,
  GraphqlBatchSource,
  GraphqlBatchStartRequest,
  GraphqlBatchStartResponse,
  GraphqlBatchStatusResponse,
} from '../types/messages';
import type { Routes } from './router';
import { loadSettings } from '../shared/settings';
import {
  INCOMPLETE_SUBFOLDER,
  batchFolderName,
  openRun as defaultOpenRun,
  planBatch,
  writesLooseFiles,
  type BatchPlan,
  type BatchRunSink,
} from './batch-sink';
import { startFileDownload } from './downloads';
import {
  loadDateCursors,
  loadExported,
  loadIncomplete,
  loadResumeCursors,
  saveDateCursors,
  saveLedgers,
  saveResumeCursors,
} from '../shared/export-ledger';
import {
  xGraphqlClient,
  type FeedPage,
  type XGraphqlClient,
} from './x-graphql-client';
import {
  PROFILE_REPOSTS_CURSOR,
  collectFeedPages,
  createFeedMergePlanner,
  planNextCursors,
  resolveStartCursor,
  type CollectedItem,
  type FeedMergeStreamSpec,
} from './graphql-feed-planner';
import { expandCollectedItems, expandIncompleteBacklog } from './graphql-expand';

const log = (...args: unknown[]): void => console.log('[xclipper graphql-batch]', ...args);

// Polled progress for the popup (Auto Full/Auto Fast have no per-item worker
// tab, so they can't reuse the Scroll batch job model). Cancel is cooperative
// — the phases check the flag at boundaries.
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

export interface GraphqlBatchResult {
  exported: number;
  skipped: number;
  folder: string;
}

const SOURCE_LABEL: Record<GraphqlBatchSource, string> = {
  bookmarks: 'bookmarks',
  profile: 'posts',
  likes: 'likes',
};

export interface GraphqlBatchOptions {
  source?: GraphqlBatchSource;
  // Profile owner's handle — reposts (author ≠ handle) are skipped unless
  // Include reposts is on, matching Scroll profile export.
  handle?: string;
  // YYYY-MM-DD bounds on the tweet date; out-of-range items are skipped before
  // expansion, so a tighter range avoids X's TweetDetail rate limit.
  fromDate?: string;
  toDate?: string;
  maxItems?: number;
  // Auto Full expands self-threads (default); false selects Auto Fast. Both
  // still fetch TweetDetail for articles and replies to other authors.
  expandThreads?: boolean;
  // Fetch mode (issue #83): 'recent' paginates from the top; 'resume' continues
  // from the saved per-source cursor; 'dateRange' deep-scans for fromDate..toDate
  // with its own window-keyed cursor.
  paginate?: FetchMode;
}

export type OpenBatchRun = (plan: BatchPlan, folder: string) => BatchRunSink;

export interface GraphqlBatchDeps {
  client?: XGraphqlClient;
  openRun?: OpenBatchRun;
}

// Items collected per Auto Full run, matched to X's ~150-call per-account
// TweetDetail budget so a run expands everything it collects instead of
// compounding an incomplete backlog (ADR 0003 #12).
const AUTO_FULL_MAX_ITEMS = 150;

// Auto Fast (#85) skips self-thread expansion, raising the collection cap.
// Articles and replies to other authors still expand via TweetDetail.
const AUTO_FAST_MAX_ITEMS = 3000;

// Chrome shuts an MV3 service worker down after ~30 s with no extension event
// or API call. A long video download sends neither (downloads.onChanged skips
// byte progress), so ping a cheap API while a run is in flight (#117).
const KEEPALIVE_MS = 20_000;

// How long a finished post waits before the ledger is saved mid-run (#148).
const PROGRESS_SAVE_MS = 2_000;

export async function runGraphqlBatchExport(
  opts: GraphqlBatchOptions = {},
  deps: GraphqlBatchDeps = {}
): Promise<GraphqlBatchResult | null> {
  const keepAlive = setInterval(() => void chrome.runtime.getPlatformInfo(), KEEPALIVE_MS);
  try {
    return await exportGraphqlBatch(opts, deps);
  } finally {
    clearInterval(keepAlive);
  }
}

// Fetch the chosen source feed via GraphQL, map and expand items according to
// the engine, and write through the shared per-run batch sink (batch-sink.ts).
// Console:
//   await xclipperGraphqlBatch()                         // Auto Full
//   await xclipperGraphqlBatch({ expandThreads: false }) // Auto Fast
async function exportGraphqlBatch(
  opts: GraphqlBatchOptions = {},
  deps: GraphqlBatchDeps = {}
): Promise<GraphqlBatchResult | null> {
  const client = deps.client ?? xGraphqlClient;
  const openBatchRun = deps.openRun ?? defaultOpenRun;
  const expandThreads = opts.expandThreads ?? true;
  const maxItems = opts.maxItems ?? (expandThreads ? AUTO_FULL_MAX_ITEMS : AUTO_FAST_MAX_ITEMS);
  const source = opts.source ?? 'bookmarks';
  const handleRaw = opts.handle?.replace(/^@/, '');
  const handle = handleRaw?.toLowerCase();
  const label = SOURCE_LABEL[source];
  const fromMs = opts.fromDate ? Date.parse(opts.fromDate) : -Infinity;
  const toMs = opts.toDate ? Date.parse(opts.toDate) + 86399999 : Infinity;

  cancelRequested = false;
  setProgress({
    status: 'running',
    phase: 'Fetching posts…',
    source,
    ...(handleRaw ? { handle: handleRaw } : {}),
    done: 0,
    total: 0,
    exported: 0,
    skipped: 0,
    folder: undefined,
    rateLimited: false,
    exhausted: false,
    needTweetDetail: false,
    error: undefined,
  });

  if (!(await client.requestAccess())) {
    log('permission denied — Auto Full/Auto Fast need the optional webRequest access');
    setProgress({ status: 'error', error: 'Browser permission was declined. Allow access or switch to Scroll.' });
    return null;
  }

  const settings = await loadSettings();
  const repostMode =
    source !== 'profile' ? 'keep' : settings.includeReposts ? 'unwrap' : 'skip';
  const includeProfileReposts = repostMode === 'unwrap';
  const ready = await client.readiness(source);
  const needFeed = !ready.feed;
  const needReposts = includeProfileReposts && !ready.reposts;
  const needTweetDetail = expandThreads && !ready.tweetDetail;
  if (needFeed || needReposts || needTweetDetail) {
    const steps = [
      needFeed ? `reload your ${label} page` : '',
      needReposts ? (handleRaw ? `open x.com/${handleRaw}/reposts` : "open this profile's Reposts tab") : '',
      needTweetDetail ? 'open any single post once' : '',
    ].filter(Boolean);
    steps[0] = steps[0].charAt(0).toUpperCase() + steps[0].slice(1);
    const msg = `${steps.join(' and ')}, then try again.`;
    log(
      `preconditions missing (feed missing:${needFeed}, reposts missing:${needReposts}, tweetDetail missing:${needTweetDetail})`
    );
    setProgress({ status: 'error', needTweetDetail, error: msg });
    return null;
  }
  if (includeProfileReposts) setProgress({ phase: 'Fetching posts & reposts…' });

  const plan = planBatch(settings, settings.batchFormat ?? 'md', settings.batchOutput ?? 'separate');
  const now = new Date();
  const folder = batchFolderName(now, settings.downloadFolder);
  const run = openBatchRun(plan, folder);

  // Keep an immutable pre-run snapshot for the planner's Catch-up stop check so
  // Auto Fast streaming writes cannot mutate exportedIds mid-crawl and trip
  // stopOnExported on a same-run repeat.
  const priorExported = new Set(await loadExported(source));
  const recordedIds = new Set(priorExported);
  const prevIncomplete = new Set(await loadIncomplete(source));
  const nextIncomplete = new Set(prevIncomplete);

  // Save the ledger mid-run so a worker teardown doesn't lose already-written
  // posts (#148). Zip and Combined put nothing on disk until finalize.
  const saveProgress = (): Promise<void> => saveLedgers(source, [...recordedIds], [...nextIncomplete]);
  const saveAsWeGo = writesLooseFiles(plan);
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleSave = (): void => {
    saveTimer ??= setTimeout(() => {
      saveTimer = undefined;
      void saveProgress();
    }, PROGRESS_SAVE_MS);
  };

  const recordId = (id: string | undefined): void => {
    if (!id) return;
    recordedIds.add(id);
  };

  const deliverItem = (s: CollectedItem): Promise<void> => {
    const { doc, feedId } = s;
    if (!s.complete) {
      if (feedId) nextIncomplete.add(feedId);
      return run.quarantine(doc);
    }
    const expandedId = doc.metadata.tweetId;
    const markDone = (): void => {
      // Ledger both ids the post can appear under (ADR 0003 #14), except a
      // profile repost which ledgers only the repost event (#110).
      const repostSave = !!doc.metadata.repost;
      recordId(feedId);
      if (!repostSave && expandedId && expandedId !== feedId) {
        recordId(expandedId);
      }
      if (feedId) nextIncomplete.delete(feedId);
      if (!repostSave && expandedId) nextIncomplete.delete(expandedId);
      if (saveAsWeGo) scheduleSave();
    };
    return run.write(doc).then(markDone);
  };

  try {
    // 1) Collect: paginate and merge feeds via the pure planner.
    const fetchMode = opts.paginate ?? 'recent';
    const savedCursors = {
      resume: await loadResumeCursors(),
      date: fetchMode === 'dateRange' ? await loadDateCursors() : {},
    };
    const dateWindow = { from: opts.fromDate ?? '', to: opts.toDate ?? '' };
    const postsStart = resolveStartCursor(fetchMode, source, savedCursors, dateWindow);
    const streamSpecs: FeedMergeStreamSpec[] = [{ key: source, startCursor: postsStart }];
    const feeds: Record<string, AsyncIterable<FeedPage>> = {
      [source]: client.openFeed(source, fetchMode, postsStart),
    };
    if (includeProfileReposts && ready.reposts) {
      const repostsStart = resolveStartCursor(fetchMode, PROFILE_REPOSTS_CURSOR, savedCursors, dateWindow);
      streamSpecs.push({ key: PROFILE_REPOSTS_CURSOR, startCursor: repostsStart });
      feeds[PROFILE_REPOSTS_CURSOR] = client.openFeed('profileReposts', fetchMode, repostsStart);
    }

    const streamReadyItems = !expandThreads && plan.output === 'separate';
    const streamedItems = new Set<CollectedItem>();
    const streamedWrites: Promise<void>[] = [];
    const planner = createFeedMergePlanner(streamSpecs, {
      repostMode,
      handle,
      fromMs,
      toMs,
      expandThreads,
      exportedIds: priorExported,
      incompleteIds: prevIncomplete,
      stopOnExported: fetchMode === 'recent',
      maxItems,
    });

    const collected = await collectFeedPages(planner, feeds, {
      isCancelled: () => cancelRequested,
      onItem: (item) => {
        // Auto Fast pipeline: stream complete roots as they arrive so
        // downloads overlap the rest of the crawl.
        if (streamReadyItems && !item.needsExpand) {
          streamedItems.add(item);
          streamedWrites.push(deliverItem(item));
        }
      },
      onPageCompleted: (done, skipped) => {
        log(`fetched ${done}${skipped ? ` (skipped ${skipped} already-exported)` : ''}`);
        setProgress({ done, skipped });
      },
      onFeedError: (_key, err) => log('fetch stopped early:', err),
      onEntryError: (err) => log('skip unreadable post:', err),
      onWarning: (err) => log('repost wrapper unreadable:', err),
    });
    setProgress({ done: collected.items.length, skipped: collected.skipped });

    // 2) Complete the incomplete backlog FIRST (feed-independent, ADR 0003 #13).
    const toExpand = collected.items.filter((s) => s.needsExpand);
    const hasTweetDetail =
      ready.tweetDetail ||
      ((prevIncomplete.size > 0 || toExpand.length > 0) && (await client.readiness(source)).tweetDetail);

    let rateLimited = false;
    let retryItems: CollectedItem[] = [];
    let gaveUp = new Set<string>();
    if (prevIncomplete.size > 0 && hasTweetDetail) {
      const ids = [...prevIncomplete];
      setProgress({ phase: 'Expanding earlier items…', total: ids.length, done: 0 });
      const backlog = await expandIncompleteBacklog(client, ids, {
        isCancelled: () => cancelRequested,
        onProgress: (done) => setProgress({ done }),
      });
      retryItems = backlog.items;
      gaveUp = backlog.gaveUp;
      rateLimited = backlog.rateLimited;
      log(
        `completed ${retryItems.length}/${ids.length} earlier incomplete item(s)${gaveUp.size ? ` (${gaveUp.size} gone)` : ''}`
      );
    }

    // 3) Expand fresh items via TweetDetail (articles first).
    if (toExpand.length > 0 && !hasTweetDetail) {
      log('no TweetDetail request captured — open any one tweet, then re-run (nothing written)');
      setProgress({
        status: 'error',
        needTweetDetail: true,
        error: 'Open any single post once, then try again.',
      });
      return null;
    }
    if (toExpand.length > 0) {
      setProgress({
        phase: expandThreads ? 'Expanding threads & articles…' : 'Expanding articles & replies…',
        total: toExpand.length,
        done: 0,
      });
      const expanded = await expandCollectedItems(client, toExpand, {
        isCancelled: () => cancelRequested,
        initialRateLimited: rateLimited,
        onProgress: (done) => setProgress({ done }),
      });
      rateLimited = expanded.rateLimited;
      log(
        `expanded ${expanded.expanded}/${toExpand.length} via TweetDetail${expanded.unavailable ? ` (${expanded.unavailable} unavailable, kept root)` : ''}`
      );
      if (rateLimited && expanded.pending > 0) {
        log(
          `hit X's TweetDetail rate limit — stopped to protect your session. ${expanded.pending} item(s) were exported incomplete (a root tweet, an article stub, or an article whose embedded post is a link) and were NOT marked done; re-run Auto Full or Auto Fast later (a few minutes) and the dedup ledger will fetch just those.`
        );
      }
    }

    // 4) Write remaining items, finalize the run sink, and persist ledgers & cursors.
    const allItems = [...retryItems, ...collected.items];
    const toWrite = cancelRequested ? allItems.filter((s) => s.complete) : allItems;
    const remaining = toWrite.filter((s) => !streamedItems.has(s));
    let processed = toWrite.length - remaining.length;
    setProgress({ phase: 'Writing files…', total: toWrite.length, done: processed });
    for (const s of remaining) {
      await deliverItem(s);
      setProgress({ done: ++processed });
    }
    await Promise.all(streamedWrites);

    const summary = await run.finalize({
      jobId: `graphql-${now.getTime()}`,
      status: 'done',
      failures: [],
    });

    for (const id of gaveUp) nextIncomplete.delete(id);
    clearTimeout(saveTimer);
    saveTimer = undefined;
    await saveProgress();

    const cancelled = cancelRequested;
    const exhausted = !cancelled && fetchMode === 'resume' && collected.exhausted;
    const cursorUpdate = planNextCursors(fetchMode, collected.frontiers, savedCursors, dateWindow, cancelled);
    if (cursorUpdate?.kind === 'resume') await saveResumeCursors(cursorUpdate.cursors);
    else if (cursorUpdate?.kind === 'dateRange') await saveDateCursors(cursorUpdate.cursors);

    log(
      `${cancelled ? 'cancelled' : 'done'} — exported ${summary.exported}` +
        `${summary.incomplete ? `, ${summary.incomplete} incomplete (rate-limited) → ${INCOMPLETE_SUBFOLDER}/` : ''}` +
        ` → ${summary.folder}/ (${collected.skipped} skipped; ${plan.format}/${plan.output})`
    );
    setProgress({
      status: cancelled ? 'cancelled' : 'done',
      phase: cancelled ? 'Cancelled' : 'Done',
      exported: summary.exported,
      skipped: collected.skipped,
      folder: summary.folder,
      rateLimited,
      exhausted,
      total: toWrite.length,
      done: toWrite.length,
    });
    return { exported: summary.exported, skipped: collected.skipped, folder: summary.folder };
  } finally {
    clearTimeout(saveTimer);
  }
}

// Debug/fixture capture: download the raw TweetDetail JSON for one status id,
// reusing the already-granted Auto Full/Auto Fast auth (no Network-tab fiddling). Console:
//   await xclipperDumpTweetDetail('2046902326657749114')
async function dumpTweetDetail(id: string, client: XGraphqlClient = xGraphqlClient): Promise<void> {
  if (!(await client.requestAccess())) return void log('permission denied');
  const json = await client.fetchTweetDetail(id);
  if (!json) return void log('no TweetDetail request seen yet — open any tweet once, then retry');
  const url = `data:application/json;base64,${btoa(unescape(encodeURIComponent(JSON.stringify(json))))}`;
  await startFileDownload({ url, filename: `xclipper-debug/tweetdetail-${id}.json` });
  log('dumped TweetDetail', id, '→ Downloads/xclipper-debug/');
}

export function initGraphqlBatch(
  deps: { client?: XGraphqlClient & { init?: () => void }; openRun?: OpenBatchRun } = {}
): void {
  const client = deps.client ?? xGraphqlClient;
  client.init?.();
  const globals = globalThis as Record<string, unknown>;
  globals.xclipperGraphqlBatch = (opts?: GraphqlBatchOptions) => runGraphqlBatchExport(opts, deps);
  // Deprecated alias kept for one release.
  globals.xclipperFastBatch = (opts?: GraphqlBatchOptions) => {
    console.warn('[xclipper graphql-batch] xclipperFastBatch is deprecated; use xclipperGraphqlBatch instead.');
    return runGraphqlBatchExport(opts, deps);
  };
  globals.xclipperDumpTweetDetail = (id: string) => dumpTweetDetail(id, client);
}

export function createGraphqlBatchRoutes(deps: GraphqlBatchDeps = {}): Routes {
  const client = deps.client ?? xGraphqlClient;
  return {
    GRAPHQL_BATCH_START: {
      trust: ['extension-page'],
      handle: (m: GraphqlBatchStartRequest): GraphqlBatchStartResponse => {
        if (progress.status === 'running') {
          return { success: false, error: 'A batch export is already running.' };
        }
        void runGraphqlBatchExport(
          {
            ...(m.source ? { source: m.source } : {}),
            ...(m.handle ? { handle: m.handle } : {}),
            ...(m.fromDate ? { fromDate: m.fromDate } : {}),
            ...(m.toDate ? { toDate: m.toDate } : {}),
            ...(m.expandThreads === undefined ? {} : { expandThreads: m.expandThreads }),
            ...(m.paginate ? { paginate: m.paginate } : {}),
          },
          deps
        );
        return { success: true };
      },
    },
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
    GRAPHQL_BATCH_DISMISS_NOTICE: {
      trust: ['extension-page'],
      handle: () => {
        if (progress.status !== 'running') {
          setProgress({ rateLimited: false, exhausted: false });
        }
        return {};
      },
    },
    GRAPHQL_BATCH_READY: {
      trust: ['extension-page'],
      handle: (msg: GraphqlBatchReadyRequest): Promise<GraphqlBatchReadyResponse> =>
        client.readiness(msg.source ?? 'bookmarks'),
    },
  };
}

// Popup → background controls. Only extension pages may drive these, same as
// the Scroll batch messages.
export const graphqlBatchRoutes: Routes = createGraphqlBatchRoutes();
