// Scroll engine's DOM acquisition (ADR 0002): owns the job queue, the
// unfocused worker window, throttle/timeout policy, and the folder sink. State
// transitions are pure (batch-state.ts); the job is persisted to
// chrome.storage.session after every step so an MV3 service-worker restart
// resumes the batch instead of orphaning it (ADR 0002 #4).
//
// The popup and Selection start jobs through SCROLL_BATCH_START. The
// service-worker DevTools trigger is:
//   xclipperScrollBatch(['https://x.com/user/status/123…', …])
// or send { action: 'SCROLL_BATCH_START', urls } from any extension page. Cancel
// with { action: 'SCROLL_BATCH_CONTROL', control: 'cancel' }.

import type {
  ScrollBatchAppendRequest,
  ScrollBatchControlRequest,
  ScrollBatchItemResultMessage,
  ScrollBatchStartRequest,
  ScrollBatchStartResponse,
  ScrollBatchStatusResponse,
} from '../types/messages';
import { loadSettings, type BatchFormat, type BatchOutput } from '../shared/settings';
import {
  openRun,
  planBatch,
  type BatchRunSink,
  type StoredItem,
} from './batch-sink';
import { resolveLocalVideo } from '../shared/local-video';
import { resolveVideoUrls } from './resolve-video';
import type { Routes } from './router';
import {
  type ScrollBatchJob,
  appendUrls,
  cancelJob,
  createJob,
  currentUrl,
  pauseJob,
  recordResult,
  resumeJob,
} from './batch-state';
import { statusIdOf } from '../shared/x-routes';
import {
  filterScrollCatchUpUrls,
  isLedgerSource,
  loadExported,
  recordExported,
} from '../shared/export-ledger';

const JOB_KEY = 'xclipper_batch_job';
// Per-item AST payloads for the JSON sink, keyed by item index. Stored
// individually so each result is one small write, then assembled into a
// single data.json at finalize (ADR 0002 #11, open question resolved:
// per-job single file).
const DOC_KEY_PREFIX = 'xclipper_batch_doc_';
const WATCHDOG_ALARM = 'xclipper-batch-watchdog';
// Budget per item: navigation + waitForArticle (15 s) + the bounded thread
// scroll-walk in loadThreadIntoDom (worst case ~40 s) + extraction.
const ITEM_TIMEOUT_MS = 90_000;
const BATCH_MARKER = '#xclipper=batch';

// Politeness gap between permalink loads (ADR 0002 #7) — enough jitter to not
// look like a metronome, but far below the original 2–4 s, which dominated
// wall-clock on single-tweet batches. Interstitial detection + the
// consecutive-failure auto-pause below are what make a tight gap safe: if X
// starts throttling, the job pauses instead of hammering through.
function throttleMs(): number {
  return 600 + Math.random() * 600;
}

// Pause the whole job after this many failures in a row. Individual bad tweets
// (deleted, restricted) are rare enough that a run this long almost always
// means X is rate-limiting or serving walls the in-page check didn't catch.
const FAILURE_PAUSE_THRESHOLD = 5;

const log = (...args: unknown[]): void => console.log('[xclipper batch]', ...args);

// Active per-run sink for the current Scroll job. Cleared on finalize; if the
// MV3 service worker restarts mid-job, getRun() reopens it from stored items.
let activeRun: { jobId: string; sink: BatchRunSink } | null = null;

async function loadJob(): Promise<ScrollBatchJob | null> {
  const result = await chrome.storage.session.get(JOB_KEY);
  return (result[JOB_KEY] as ScrollBatchJob | undefined) ?? null;
}

async function saveJob(job: ScrollBatchJob): Promise<void> {
  await chrome.storage.session.set({ [JOB_KEY]: job });
}

const JOB_ORIGINS = ['bookmarks', 'profile', 'selection', 'likes', 'timeline'] as const;

function coerceOrigin(raw: unknown): ScrollBatchJob['origin'] {
  return JOB_ORIGINS.includes(raw as (typeof JOB_ORIGINS)[number])
    ? (raw as ScrollBatchJob['origin'])
    : undefined;
}

const JOB_FORMATS = ['md', 'txt', 'html', 'json', 'csv'] as const;
const JOB_OUTPUTS = ['separate', 'both', 'combined'] as const;

function coerceFormat(raw: unknown): BatchFormat {
  return JOB_FORMATS.includes(raw as BatchFormat) ? (raw as BatchFormat) : 'md';
}

function coerceOutput(raw: unknown): BatchOutput {
  return JOB_OUTPUTS.includes(raw as BatchOutput) ? (raw as BatchOutput) : 'separate';
}

// Output rules + all sink writers live in batch-sink.ts, shared with GraphQL
// Batch — only acquisition differs between the two batch paths.

export async function startScrollBatch(
  rawUrls: unknown,
  origin?: ScrollBatchJob['origin'],
  handle?: string,
  format: BatchFormat = 'md',
  output: BatchOutput = 'separate'
): Promise<ScrollBatchStartResponse> {
  const existing = await loadJob();
  if (existing && (existing.status === 'running' || existing.status === 'paused')) {
    return { success: false, error: 'A batch export is already running.' };
  }
  if (!Array.isArray(rawUrls)) {
    return { success: false, error: 'urls must be an array of status permalinks' };
  }

  const urls = rawUrls.filter((u): u is string => typeof u === 'string');
  // Snapshot every output decision once so the whole job lands in one shape
  // even if a setting changes mid-run (Auto Full/Auto Fast do the same per run).
  const settings = await loadSettings();
  let job = createJob(urls, new Date(), planBatch(settings, format, output), settings.downloadFolder);
  if (job.urls.length === 0) {
    return { success: false, error: 'No valid x.com status URLs given' };
  }
  // Archive sources (bookmarks | likes | profile) apply the Catch-up stop rule
  // against only their own Export ledger; Timeline and Selection remain one-off
  // exports that never truncate against or write into archive ledgers.
  let fresh = job.urls;
  if (isLedgerSource(origin)) {
    const ledger = new Set(await loadExported(origin));
    fresh = filterScrollCatchUpUrls(job.urls, ledger);
    if (fresh.length === 0) {
      return { success: false, error: 'All loaded posts are already in your Export ledger. Use Reset to export them again.' };
    }
    if (fresh.length < job.urls.length) {
      log(`${job.urls.length - fresh.length} already-exported item(s) skipped`);
    }
  }
  job = {
    ...job,
    urls: fresh,
    ...(origin ? { origin } : {}),
    ...(origin === 'profile' && handle ? { handle } : {}),
  };

  activeRun = { jobId: job.id, sink: openRun(job.plan, job.folder) };
  log(`job ${job.id}: ${job.urls.length} item(s) → ${job.folder}/`);
  chrome.alarms.create(WATCHDOG_ALARM, { periodInMinutes: 0.5 });
  await dispatchCurrent(job);
  return { success: true, total: job.urls.length };
}

// Add newly-scrolled items to the live job's queue. The popup only offers
// this on the running job's own source, so a long batch can keep absorbing
// items the user loads instead of finishing short or being restarted.
export async function appendScrollBatch(rawUrls: unknown): Promise<ScrollBatchStartResponse> {
  const job = await loadJob();
  if (!job || (job.status !== 'running' && job.status !== 'paused')) {
    return { success: false, error: 'No batch job is running' };
  }
  if (!Array.isArray(rawUrls)) {
    return { success: false, error: 'urls must be an array of status permalinks' };
  }
  const urls = rawUrls.filter((u): u is string => typeof u === 'string');
  let candidates = urls;
  let exportedIds = new Set<string>();
  if (isLedgerSource(job.origin)) {
    const queuedIds = new Set(
      job.urls.map((u) => statusIdOf(u)).filter((id): id is string => id !== null)
    );
    exportedIds = new Set(await loadExported(job.origin));
    candidates = filterScrollCatchUpUrls(urls, exportedIds, queuedIds);
  }
  const { job: next, added } = appendUrls(job, candidates, exportedIds);
  if (added === 0) return { success: false, error: 'No new posts to add to the queue.' };
  await saveJob(next);
  log(`appended ${added} item(s) to job ${job.id}: ${next.urls.length} total`);
  // If the job had drained to its last item and was idling between dispatches,
  // nudge the loop so the freshly-queued items get picked up promptly.
  if (next.status === 'running' && !next.awaitingResult) void tick();
  return { success: true, total: next.urls.length };
}

// Navigate the worker to the current item (creating it for the first one)
// and arm the per-item timeout.
//
// The worker is a small UNFOCUSED popup window, not a background tab: Chrome
// never paints hidden tabs, so requestAnimationFrame doesn't fire there and
// X's virtualized timeline neither mounts the rest of a thread nor hydrates
// lazy media — extractions came back with only the root tweet and no images.
// An unfocused-but-visible window keeps rendering without stealing focus.
// (A fully occluded window is treated as hidden again; items then fail by
// timeout and are recorded, not lost silently.)
async function dispatchCurrent(job: ScrollBatchJob): Promise<void> {
  const url = currentUrl(job);
  if (!url) {
    await finalize(job);
    return;
  }
  const target = url + BATCH_MARKER;
  let tabId = job.workerTabId;
  let windowId = job.workerWindowId;
  if (tabId !== undefined) {
    try {
      await chrome.tabs.update(tabId, { url: target });
    } catch {
      // Tab is gone. If that was a user-close, the onRemoved handler has
      // already cancelled the job — re-check before resurrecting the worker.
      const fresh = await loadJob();
      if (fresh?.status !== 'running') return;
      tabId = undefined;
    }
  }
  if (tabId === undefined) {
    // Width must stay above X's narrow-layout breakpoint: the mobile layout
    // drops the longform-header-*/list CSS classes that article extraction
    // keys on, so a 480px window silently degraded article exports.
    const win = await chrome.windows.create({
      url: target,
      focused: false,
      type: 'popup',
      width: 1100,
      height: 900,
    });
    tabId = win?.tabs?.[0]?.id;
    windowId = win?.id;
  }
  await saveJob({
    ...job,
    workerTabId: tabId,
    workerWindowId: windowId,
    awaitingResult: true,
    deadline: Date.now() + ITEM_TIMEOUT_MS,
    nextDispatchAt: undefined,
  });
}

async function handleItemResult(
  msg: ScrollBatchItemResultMessage,
  sender: chrome.runtime.MessageSender
): Promise<void> {
  const job = await loadJob();
  if (!job || job.status !== 'running' || !job.awaitingResult) return;
  if (sender.tab?.id !== job.workerTabId) return;

  // Drop late/duplicate reports from a previous navigation of the worker tab
  // (e.g. an item that already timed out finally finishing).
  const expected = currentUrl(job);
  if (!expected || statusIdOf(msg.url || '') !== statusIdOf(expected)) return;

  // A login/rate-limit wall is a session-level stop, not a per-item failure:
  // pause the whole job (ADR 0002 #7) with the worker's reason and leave this
  // item un-advanced, so Resume retries it once the user has cleared the wall.
  // The worker window stays open (the user may need it to sign in).
  if (msg.interstitial) {
    log(`auto-paused — ${msg.interstitial}`);
    await saveJob({ ...pauseJob(job), pauseReason: msg.interstitial });
    return;
  }

  // Perf breakdown for tuning (deadline = dispatchedAt + ITEM_TIMEOUT_MS, so
  // total is wall-time since the worker was pointed at this item; nav is the
  // remainder after the worker's own wait/extract phases — page load + boot).
  if (msg.timings && job.deadline !== undefined) {
    const total = Date.now() - (job.deadline - ITEM_TIMEOUT_MS);
    const nav = total - msg.timings.waitMs - msg.timings.extractMs;
    log(
      `item ${total}ms (nav ~${nav}ms, wait ${msg.timings.waitMs}ms, ` +
        `extract ${msg.timings.extractMs}ms): ${expected}`
    );
  }

  const { plan } = job;
  const doc = msg.success ? msg.doc : undefined;
  // The worker tab extracted the post, but it can't ask for the MP4s itself:
  // that channel replays the user's X session and is closed to content scripts
  // by design, so the orchestrator — which is already the background — fills
  // them into the AST here. Nothing resolved (no permission, a rate limit)
  // leaves the poster and the remote link.
  //
  // A post that can't render is recorded as failed now: the worker no longer
  // renders, so nothing else catches it before the item timeout.
  let written: StoredItem | undefined;
  let error = msg.error || 'Extraction failed';
  if (doc) {
    try {
      if (plan.localVideo) {
        await resolveLocalVideo(doc, doc.metadata.tweetId, async (tweetId) => [...(await resolveVideoUrls(tweetId))]);
      }
      const run = await getRun(job);
      written = await run.write(doc, {
        sourceUrl: expected,
        persist: async (item) => {
          try {
            await chrome.storage.session.set({ [DOC_KEY_PREFIX + job.nextIndex]: item });
            return true;
          } catch (err) {
            // storage.session quota (~10 MB) — the run sink omits this item
            // from data.json and falls back to loose downloads in zip mode.
            log(`doc not kept for data.json (${expected}):`, err);
            return false;
          }
        },
      });
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
  }
  const outcome = written ? { success: true as const } : { success: false as const, error };

  const advanced = recordResult(job, outcome);
  if (written && isLedgerSource(job.origin)) {
    const id = statusIdOf(expected);
    if (id) await recordExported(job.origin, id);
  } else if (!outcome.success) {
    log(`item failed: ${expected} — ${outcome.error}`);
  }
  await continueAfter(advanced);
}

// Persist, then either finish or move on after the politeness throttle. The
// watchdog alarm re-runs tick() if the service worker dies during the
// setTimeout, so the delay survives a worker restart (just stretched).
async function continueAfter(job: ScrollBatchJob): Promise<void> {
  if (job.status !== 'running') {
    await finalize(job);
    return;
  }
  // A run of failures past the threshold almost always means X is rate-limiting
  // or serving walls (ADR 0002 #7) — pause instead of grinding the rest of the
  // queue into the same wall. Resume clears the counter for a fresh attempt.
  if (job.consecutiveFailures >= FAILURE_PAUSE_THRESHOLD) {
    const reason = `${job.consecutiveFailures} posts failed in a row — X may be rate-limiting.`;
    log(`auto-paused — ${reason}`);
    await saveJob({ ...pauseJob(job), pauseReason: reason });
    return;
  }
  const wait = throttleMs();
  await saveJob({ ...job, nextDispatchAt: Date.now() + wait });
  setTimeout(() => void tick(), wait);
}

// Single re-entry point for the throttle setTimeout, the watchdog alarm, and
// service-worker startup. Always loads fresh state and decides from it, so
// overlapping invocations converge instead of double-dispatching.
async function tick(): Promise<void> {
  const job = await loadJob();
  if (!job || job.status !== 'running') return;

  // Worker tab disappeared while we weren't looking (e.g. closed while the
  // service worker was dead) — same as an onRemoved cancel.
  if (job.workerTabId !== undefined) {
    try {
      await chrome.tabs.get(job.workerTabId);
    } catch {
      log('worker tab gone — cancelling job');
      await finalize(cancelJob(job));
      return;
    }
  }

  if (job.awaitingResult) {
    if (job.deadline !== undefined && Date.now() > job.deadline) {
      log(`item timed out: ${currentUrl(job)}`);
      const advanced = recordResult(job, { success: false, error: 'Timed out' });
      await continueAfter(advanced);
    }
    return; // still within the item's time budget
  }

  if (job.nextDispatchAt === undefined || Date.now() >= job.nextDispatchAt) {
    await dispatchCurrent(job);
  }
}

async function loadStoredItems(job: ScrollBatchJob): Promise<StoredItem[]> {
  const keys = job.urls.map((_, i) => DOC_KEY_PREFIX + i);
  const stored = await chrome.storage.session.get(keys);
  return keys
    .map((k) => stored[k] as StoredItem | undefined)
    .filter((v): v is StoredItem => v !== undefined);
}

async function clearStoredItems(job: ScrollBatchJob): Promise<void> {
  const keys = job.urls.map((_, i) => DOC_KEY_PREFIX + i);
  await chrome.storage.session.remove(keys);
}

async function getRun(job: ScrollBatchJob): Promise<BatchRunSink> {
  if (activeRun?.jobId === job.id) return activeRun.sink;
  // Reopen the per-run sink after a service-worker restart (ADR 0002) using
  // the items already saved in chrome.storage.session.
  const sink = openRun(job.plan, job.folder, await loadStoredItems(job));
  activeRun = { jobId: job.id, sink };
  return sink;
}

// The finished/cancelled job stays in storage for inspection until the next
// startScrollBatch overwrites it.
async function finalize(job: ScrollBatchJob): Promise<void> {
  await saveJob(job);
  await chrome.alarms.clear(WATCHDOG_ALARM);
  try {
    const run = await getRun(job);
    await run.finalize({
      jobId: job.id,
      status: job.status,
      completed: job.completed,
      failures: job.failures,
    });
  } catch (err) {
    log('data.json/combined write failed:', err);
  } finally {
    activeRun = null;
    await clearStoredItems(job);
  }
  log(
    `job ${job.id} ${job.status}: ${job.completed} exported, ` +
      `${job.failures.length} failed → ${job.folder}/`
  );
  for (const f of job.failures) log(`  failed: ${f.url} — ${f.error}`);
  if (job.workerWindowId !== undefined) {
    try {
      await chrome.windows.remove(job.workerWindowId);
    } catch {
      // already closed
    }
  } else if (job.workerTabId !== undefined) {
    try {
      await chrome.tabs.remove(job.workerTabId);
    } catch {
      // already closed
    }
  }
}

async function controlScrollBatch(msg: ScrollBatchControlRequest): Promise<{ success: true }> {
  const job = await loadJob();
  if (msg.control === 'cancel') {
    if (job && (job.status === 'running' || job.status === 'paused')) {
      await finalize(cancelJob(job));
    }
  } else if (msg.control === 'pause') {
    if (job?.status === 'running') {
      await saveJob(pauseJob(job));
      log('job paused');
    }
  } else if (msg.control === 'resume') {
    if (job?.status === 'paused') {
      const resumed = resumeJob(job);
      log('job resumed');
      // Re-dispatch the item that was in flight when paused.
      await dispatchCurrent(resumed);
    }
  }
  return { success: true };
}

async function scrollBatchStatus(): Promise<ScrollBatchStatusResponse> {
  const job = await loadJob();
  return job
    ? {
        job: {
          id: job.id,
          status: job.status,
          ...(job.origin ? { origin: job.origin } : {}),
          ...(job.handle ? { handle: job.handle } : {}),
          total: job.urls.length,
          completed: job.completed,
          failed: job.failures.length,
          folder: job.folder,
          queuedIds: job.urls
            .map((u) => statusIdOf(u))
            .filter((id): id is string => id !== null),
          ...(job.pauseReason ? { pauseReason: job.pauseReason } : {}),
        },
      }
    : {};
}

// SCROLL_BATCH_START and SCROLL_BATCH_APPEND also accept our injector content
// script on x.com: selection mode starts batches from the page (Phase C).
export const scrollBatchRoutes: Routes = {
  SCROLL_BATCH_START: {
    trust: ['extension-page', 'x-content'],
    handle: (msg: ScrollBatchStartRequest) =>
      startScrollBatch(
        msg.urls,
        coerceOrigin(msg.origin),
        typeof msg.handle === 'string' ? msg.handle : undefined,
        coerceFormat(msg.format),
        coerceOutput(msg.output)
      ),
  },
  SCROLL_BATCH_APPEND: {
    trust: ['extension-page', 'x-content'],
    handle: (msg: ScrollBatchAppendRequest) => appendScrollBatch(msg.urls),
  },
  SCROLL_BATCH_CONTROL: { trust: ['extension-page'], handle: controlScrollBatch },
  SCROLL_BATCH_STATUS: { trust: ['extension-page'], handle: scrollBatchStatus },
  SCROLL_BATCH_ITEM_RESULT: {
    trust: ['x-content'],
    handle: (msg: ScrollBatchItemResultMessage, sender) => {
      void handleItemResult(msg, sender);
      return { ok: true };
    },
  },
};

export function initScrollBatch(): void {
  chrome.tabs.onRemoved.addListener((tabId) => {
    void (async () => {
      const job = await loadJob();
      // The user closed the worker tab → cancel rather than resurrect it.
      // finalize() skips its own tabs.remove on the already-dead tab.
      if (
        job &&
        (job.status === 'running' || job.status === 'paused') &&
        job.workerTabId === tabId
      ) {
        log('worker tab closed — cancelling job');
        await finalize(cancelJob(job));
      }
    })();
  });

  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === WATCHDOG_ALARM) void tick();
  });

  // Service worker restarted mid-job → pick up from the persisted state.
  void tick();

  const runDevtoolsScrollBatch = (urls: string[]) =>
    startScrollBatch(urls).then((r) => {
      log('startScrollBatch:', JSON.stringify(r));
      return r;
    });
  const globals = globalThis as Record<string, unknown>;
  globals.xclipperScrollBatch = runDevtoolsScrollBatch;
  // Deprecated alias kept for one release.
  globals.xclipperStartBatch = (urls: string[]) => {
    console.warn('[xclipper batch] xclipperStartBatch is deprecated; use xclipperScrollBatch instead.');
    return runDevtoolsScrollBatch(urls);
  };
}
