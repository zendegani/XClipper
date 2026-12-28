// Source tabs and batch dispatch. The background owns acquisition; this module
// polls Scroll jobs via SCROLL_BATCH_STATUS. batch-engine-ui owns engine selection and
// GraphQL progress for Auto Full/Auto Fast. Both paths survive closing the popup.
//
// Layout: a Bookmarks | Profile | Likes | Timeline | Selection tab strip over one
// action button, so every source is always discoverable without stretching
// the popup. A tab's button activates when the current page matches its source
// (Selection works on any x.com timeline); otherwise it's disabled with a
// "where to go" hint. While the popup is open on a matching page, the count
// re-polls so scrolling behind the popup updates the "(N new)" label live.
// "N new" excludes items a previous job already exported (the background's
// ledger); Reset clears that memory.

import type {
  BatchSource,
  ScrollBatchStartResponse,
  ScrollBatchStatusResponse,
  HarvestResponse,
} from '../types/messages';
import { hostMatches } from '../shared/media';
import { loadSettings } from '../shared/settings';
import { pageSourceOfPath, statusIdOf, type XPage } from '../shared/x-routes';
import {
  countExported,
  filterScrollCatchUpUrls,
  isLedgerSource,
  loadExported,
  resetSourceHistory,
} from '../shared/export-ledger';
import {
  batchBar,
  batchBarFill,
  batchDedupRow,
  batchDedupText,
  batchProgress,
  batchProgressActions,
  batchProgressCount,
  batchProgressNote,
  batchProgressText,
  batchRepostsRow,
  batchResetConfirm,
  batchResetConfirmText,
  batchScrollHint,
  batchScrollHintText,
  btnBatch,
  btnBatchCancel,
  btnBatchLabel,
  btnBatchPause,
  btnBatchReset,
  btnBatchResetCancel,
  btnBatchResetConfirm,
  btnBatchResetQueue,
  btnSwitchScrollSource,
  chkIncludeReposts,
  tabBatchBookmarks,
  tabBatchProfile,
  tabBatchSelection,
  tabBatchLikes,
  tabBatchTimeline,
} from './dom';
import {
  applyInitialExportMode,
  loadSavedExportMode,
  resolveInitialPopupRoute,
} from './export-mode';
import {
  BATCH_ENGINE_CHANGED_EVENT,
  usesGraphqlEngine,
  isGraphqlRunActive,
  hasMissingGraphqlPreconditions,
  startGraphqlExport,
  cancelGraphqlRun,
  setScrollJobActive,
  selectScrollEngine,
  resumeGraphqlRunIfActive,
  updateGraphqlSteps,
} from './batch-engine-ui';

type JobSnapshot = NonNullable<ScrollBatchStatusResponse['job']>;

// Hidden as a unit when idle so the bar doesn't keep a leading gap.
const batchControls = document.querySelector('.batch-controls');

const JOB_POLL_MS = 800;
const COUNT_POLL_MS = 1000;
const t = (key: string, fallback: string): string => chrome.i18n.getMessage(key) || fallback;

const TAB_BUTTONS: Record<BatchSource, HTMLButtonElement> = {
  bookmarks: tabBatchBookmarks,
  profile: tabBatchProfile,
  selection: tabBatchSelection,
  likes: tabBatchLikes,
  timeline: tabBatchTimeline,
};

let pendingScrollSource: BatchSource | null = null;
let lastExportedCount = 0;

// Sources with a fixed URL we can open directly (no handle needed). Likes is
// your own and now sits at a fixed address under History, so it qualifies too;
// only Profile is per-account and can't be opened generically.
const OPEN_URLS: Partial<Record<BatchSource, string>> = {
  bookmarks: 'https://x.com/i/history',
  likes: 'https://x.com/i/history/likes',
  timeline: 'https://x.com/home',
};

let activeTab: BatchSource = 'bookmarks';
// The last tab shown, persisted. A page that isn't a source (a tweet opened for
// Auto Full's readiness step) keeps it, so the action button can't silently swap
// to another ready source between steps.
const LAST_TAB_KEY = 'batchTab';
// One job at a time (the background enforces this — one worker window,
// politeness throttle toward X). Tabs stay browsable mid-job; this flag
// just keeps the start button disabled everywhere while a job runs, except
// where it can append to that job (see `appendable`).
let jobIsActive = false;
// True when the action button should ADD the loaded items to the running
// job's queue (same-source job in progress) instead of starting a new one.
let appendable = false;
// When the active tab's source has a canonical URL but the user isn't on it,
// the action button becomes "Open <page>" and navigates there instead of
// exporting. Only sources that need no handle (bookmarks, likes, timeline)
// qualify.
let openTarget: string | undefined;
// Last polled snapshot, so a tab switch can re-evaluate progress visibility
// immediately instead of waiting for the next poll.
let lastJob: JobSnapshot | undefined;
let jobPollTimer: ReturnType<typeof setInterval> | undefined;
let countPollTimer: ReturnType<typeof setInterval> | undefined;
let pageTabId: number | undefined;
let pageIsX = false;
// Auto Full/Auto Fast read the profile handle from the URL without the injector; their
// captured GraphQL requests work even when the current page wasn't reloaded.
let pageUrl: string | undefined;

async function fetchJob(): Promise<JobSnapshot | undefined> {
  try {
    const resp = (await chrome.runtime.sendMessage({
      action: 'SCROLL_BATCH_STATUS',
    })) as ScrollBatchStatusResponse | undefined;
    return resp?.job;
  } catch {
    return undefined;
  }
}

// `unreachable` distinguishes "injector didn't respond" (page needs a reload
// after an extension update) from "responded but this isn't a batch source".
type HarvestResult = HarvestResponse & { unreachable?: boolean };

async function harvest(): Promise<HarvestResult> {
  if (pageTabId === undefined) return { source: null, urls: [] };
  try {
    const resp = (await chrome.tabs.sendMessage(pageTabId, {
      action: 'XCLIPPER_HARVEST',
    })) as HarvestResponse | undefined;
    return resp ?? { source: null, urls: [] };
  } catch {
    // Injector not present (page needs a reload after extension update).
    return { source: null, urls: [], unreachable: true };
  }
}

function setButton(label: string, enabled: boolean, tooltip: string): void {
  btnBatchLabel.textContent = label;
  // Prototype A replaces the CTA button with the progress card while running.
  // Only show the button during a Scroll run when there are newly scrolled posts
  // ready to append ("Add to queue (N new)").
  if (isGraphqlRunActive() || (jobIsActive && (!appendable || !enabled))) {
    btnBatch.classList.add('hidden');
    btnBatch.disabled = true;
    btnBatch.setAttribute('data-tooltip', t('batch_running', 'A batch job is already running.'));
    return;
  }
  btnBatch.classList.remove('hidden');
  btnBatch.disabled = !enabled;
  btnBatch.setAttribute('data-tooltip', tooltip);
}

// Refresh the action button for the active tab. Counts only apply when the
// current page matches the tab's source; otherwise the button points the
// user at the right page.
// Early-return branches of refreshIdleUi: no dedup info applies — hide the row
// and grey both reset buttons together. Each branch assigns the buttons' FINAL
// state exactly once (here, or after the main paths' awaits); a transient
// "default disabled" at the top would get painted whenever the awaited storage
// read is slow — e.g. right after a big export, while Chrome is still flushing
// hundreds of downloads — making the buttons flicker every poll tick (#87).
function hideDedupAndResets(): void {
  batchDedupRow.classList.add('hidden');
  batchResetConfirm.classList.add('hidden');
  btnBatchResetQueue.disabled = true;
  btnBatchReset.disabled = true;
}

async function refreshIdleUi(): Promise<void> {
  appendable = false;
  openTarget = undefined;
  // Auto Full/Auto Fast override per-page gating: GraphQL acquisition doesn't need the
  // source page loaded.
  if (usesGraphqlEngine()) {
    await refreshGraphqlIdle();
    return;
  }
  await refreshScrollIdle();
}

// Auto Full/Auto Fast support Bookmarks, Profile, and Likes. Selection and Timeline
// point back to Scroll. The dedup row stays visible so layout is stable.
async function refreshGraphqlIdle(): Promise<void> {
  if (activeTab === 'selection' || activeTab === 'timeline') {
    hideDedupAndResets();
    setButton(
      activeTab === 'timeline'
        ? t('btn_batch_timeline', 'Export timeline')
        : t('btn_batch_select', 'Select tweets…'),
      false,
      activeTab === 'timeline'
        ? t('btn_batch_graphql_no_timeline', 'Timeline is only available in Scroll — switch to Scroll to export your home feed.')
        : t('btn_batch_graphql_no_selection', 'Selection is only available in Scroll — switch to Scroll to pick tweets by hand.')
    );
    return;
  }
  // bookmarks / profile / likes — GraphQL paginates from the top via cursor (no
  // harvested collection), so "Reset queue" is always greyed; "Reset history"
  // greys when this source's ledger is empty.
  const exportedCount = await countExported(activeTab);
  lastExportedCount = exportedCount;
  btnBatchResetQueue.classList.add('hidden');
  btnBatchResetQueue.disabled = true;
  btnBatchReset.disabled = exportedCount === 0;
  batchDedupText.textContent =
    exportedCount > 0 ? `${exportedCount} ${t('batch_already_exported', 'already exported')}` : '';
  batchDedupRow.classList.toggle('hidden', !batchResetConfirm.classList.contains('hidden'));
  let label: string;
  let hint: string;
  if (activeTab === 'profile') {
    // Handle from the URL, not the injector — GraphQL doesn't need the page.
    const handle = handleFromUrl(pageUrl);
    label = `${t('btn_batch_profile', 'Export posts')}${handle ? ` @${handle}` : ''}`;
    hint = chkIncludeReposts.checked
      ? t(
          'btn_batch_graphql_profile_reposts_hint',
          "Fetch this profile's posts and Reposts tab through your X session. Open the Reposts tab once so that request is captured."
        )
      : t('btn_batch_graphql_profile_hint', "Fetch this profile's own posts through your X session — much faster. Reposts are skipped.");
  } else if (activeTab === 'likes') {
    label = t('btn_batch_likes', 'Export likes');
    hint = t('btn_batch_graphql_likes_hint', 'Fetch your liked posts through your X session — much faster. Expands threads & articles.');
  } else {
    label = t('btn_batch', 'Export bookmarks');
    hint = t('btn_batch_graphql_hint', 'Fetch all your bookmarks through your X session — much faster. Expands threads & articles; stops politely if X rate-limits.');
  }
  const missing = hasMissingGraphqlPreconditions();
  setButton(
    missing ? t('batch_complete_steps', 'Complete steps above to export') : label,
    !isGraphqlRunActive() && !missing,
    hint
  );
  void updateGraphqlSteps(activeTab); // refresh the Page/Tweet readiness lights
}

// Scroll (worker-tab) idle state: harvest the current page, then either gate
// with a "where to go" hint or render the export/append button.
async function refreshScrollIdle(): Promise<void> {
  const { source, handle, urls, unreachable } = await harvest();

  // After an extension reload the page still runs the old/no content script
  // (the same situation Single export reports). Every batch source needs it,
  // so surface the same "reload the page" hint rather than a misleading state.
  if (unreachable && pageIsX) {
    hideDedupAndResets();
    const label =
      activeTab === 'bookmarks' ? t('btn_batch', 'Export bookmarks')
        : activeTab === 'profile' ? t('btn_batch_profile', 'Export posts')
          : activeTab === 'likes' ? t('btn_batch_likes', 'Export likes')
            : activeTab === 'timeline' ? t('btn_batch_timeline', 'Export timeline')
              : t('btn_batch_select', 'Select tweets…');
    // Keep it ENABLED — a disabled button can't show its tooltip in Chrome, so
    // the reason would be invisible. Clicking surfaces the reload hint (like
    // Single export does), which the user found clear.
    setButton(label, true, t('error_reload', 'Reload the page and try again.'));
    return;
  }

  if (activeTab === 'selection') {
    hideDedupAndResets();
    setButton(
      t('btn_batch_select', 'Select tweets…'),
      pageIsX,
      pageIsX
        ? t('btn_batch_select_hint', 'Pick individual tweets on the current page with checkboxes, then export the selection.')
        : t('btn_batch_open_x', 'Open x.com to batch-export bookmarks, a profile, or a selection.')
    );
    return;
  }

  if (gateWrongSource(source)) return;

  await renderOnSourceButton(urls, handle);
}

// When the active tab's source doesn't match the current page, show a greyed
// button — or an "Open <page>" for the sources with a canonical URL. Returns
// true when it rendered such a gate, so the caller stops.
function gateWrongSource(source: HarvestResult['source']): boolean {
  if (activeTab === 'bookmarks' && source !== 'bookmarks') {
    hideDedupAndResets();
    openTarget = OPEN_URLS.bookmarks;
    setButton(
      t('btn_batch_go_bookmarks', 'Open Bookmarks'),
      true,
      t('btn_batch_open_bookmarks', 'Open your Bookmarks page, then scroll to load posts and export.')
    );
    return true;
  }
  if (activeTab === 'profile' && source !== 'profile') {
    hideDedupAndResets();
    setButton(
      t('btn_batch_profile', 'Export posts'),
      false,
      t('btn_batch_open_profile', 'Open a profile page on x.com to export its posts. Reposts are skipped.')
    );
    return true;
  }
  if (activeTab === 'likes' && source !== 'likes') {
    hideDedupAndResets();
    openTarget = OPEN_URLS.likes;
    setButton(
      t('btn_batch_go_likes', 'Open Likes'),
      true,
      t('btn_batch_open_likes', 'Open your Likes page on x.com to export the posts you have liked.')
    );
    return true;
  }
  if (activeTab === 'timeline' && source !== 'timeline') {
    hideDedupAndResets();
    openTarget = OPEN_URLS.timeline;
    setButton(
      t('btn_batch_go_timeline', 'Open Timeline'),
      true,
      t('btn_batch_open_timeline', 'Open your home timeline, then scroll to load posts and export.')
    );
    return true;
  }
  return false;
}

// On the active tab's own source: the button exports the loaded items, or APPENDS
// them to a running same-source job (bookmarks always; a profile only when it's
// the same handle). "N new" excludes the exported ledger and, while appending,
// whatever the queue already holds.
async function renderOnSourceButton(urls: string[], handle: string | undefined): Promise<void> {
  const onSameSourceJob =
    jobIsActive &&
    lastJob?.origin === activeTab &&
    (activeTab !== 'profile' || (lastJob?.handle ?? '') === (handle ?? ''));
  appendable = onSameSourceJob;

  const queued = onSameSourceJob ? new Set(lastJob?.queuedIds ?? []) : undefined;
  let fresh: string[];
  let skipped: number;
  let alreadyExportedOnPage = 0;
  let ledgerCount = 0;
  if (isLedgerSource(activeTab)) {
    const ledger = new Set(await loadExported(activeTab));
    fresh = filterScrollCatchUpUrls(urls, ledger, queued);
    skipped = urls.length - fresh.length;
    ledgerCount = ledger.size;
    for (const u of urls) {
      const id = statusIdOf(u);
      if (id && ledger.has(id) && !queued?.has(id)) alreadyExportedOnPage++;
    }
  } else {
    fresh = queued
      ? urls.filter((u) => {
          const id = statusIdOf(u);
          return !id || !queued.has(id);
        })
      : urls;
    skipped = queued ? urls.length - fresh.length : 0;
  }
  const base = onSameSourceJob
    ? t('btn_batch_add', 'Add to queue')
    : activeTab === 'profile'
      ? `${t('btn_batch_profile', 'Export posts')}${handle ? ` @${handle}` : ''}`
      : activeTab === 'likes'
        ? t('btn_batch_likes', 'Export likes')
        : activeTab === 'timeline'
          ? t('btn_batch_timeline', 'Export timeline')
          : t('btn_batch', 'Export bookmarks');
  const suffix = skipped > 0 ? ` (${fresh.length} ${t('batch_new', 'new')})` : ` (${fresh.length})`;
  const tooltip = onSameSourceJob
    ? t('btn_batch_add_hint', 'Add the newly-loaded posts to the running batch queue.')
    : activeTab === 'profile'
      ? chkIncludeReposts.checked
        ? t(
            'btn_batch_profile_reposts_hint',
            "Export this profile's posts, including the Reposts tab when it is loaded. Scroll to load more."
          )
        : t('btn_batch_profile_hint', "Export this profile's own posts loaded on the page as Markdown files into one folder. Reposts are skipped; scroll to load more.")
      : activeTab === 'likes'
        ? t('btn_batch_likes_hint', 'Export every liked post loaded on this page as Markdown files into one folder. Scroll your Likes page to load more.')
        : activeTab === 'timeline'
          ? t('btn_batch_timeline_hint', 'Export every post loaded in your home timeline as Markdown files into one folder. Scroll to load more.')
          : t('btn_batch_hint', 'Export every bookmark loaded on this page as Markdown files into one folder. Scroll the bookmarks page to load more.');
  setButton(base + suffix, fresh.length > 0, tooltip);
  // The control row is always shown here (stable layout); the two buttons just
  // GREY OUT when not applicable instead of disappearing:
  //  • Reset queue — enabled when there's a gathered collection to restart.
  //  • Reset history ("N already exported") — enabled when past runs skipped items.
  // Both disabled while appending to a live job (its queue-exclusion handles it).
  btnBatchResetQueue.classList.remove('hidden');
  btnBatchResetQueue.disabled = !(urls.length > 0) || onSameSourceJob;
  const historyEnabled = alreadyExportedOnPage > 0 && !onSameSourceJob;
  lastExportedCount = ledgerCount;
  btnBatchReset.disabled = !historyEnabled;
  batchDedupText.textContent = historyEnabled
    ? `${alreadyExportedOnPage} ${t('batch_already_exported', 'already exported')}`
    : '';
  batchDedupRow.classList.toggle('hidden', !batchResetConfirm.classList.contains('hidden'));
}

// Auto Full/Auto Fast don't support Selection or Timeline. Keep them clickable
// with a dashed scroll-only style so clicking reveals an inline "Switch to
// Scroll" banner rather than a dead disabled button.
function applyEngineSourceGating(): void {
  const graphqlEngine = usesGraphqlEngine();
  for (const [src, tipKey, tipFallback, label] of [
    ['selection', 'batch_tab_selection_graphql', 'Switch to Scroll to pick tweets by hand', t('batch_tab_selection', 'Selection')],
    ['timeline', 'batch_tab_timeline_graphql', 'Switch to Scroll to export your home feed', t('batch_tab_timeline', 'Timeline')],
  ] as const) {
    const tabBtn = TAB_BUTTONS[src];
    tabBtn.disabled = false;
    tabBtn.classList.toggle('scroll-only', graphqlEngine);
    tabBtn.setAttribute('data-tooltip', graphqlEngine ? t(tipKey, tipFallback) : label);
  }
  btnBatchResetQueue.classList.toggle('hidden', graphqlEngine);
  const runningScrollOnlyJob =
    jobIsActive && (lastJob?.origin === 'selection' || lastJob?.origin === 'timeline');
  if (graphqlEngine && !runningScrollOnlyJob && (activeTab === 'selection' || activeTab === 'timeline')) {
    hideScrollHint();
    setActiveTab('bookmarks');
  } else if (!graphqlEngine) {
    hideScrollHint();
  }
}

function hideScrollHint(): void {
  pendingScrollSource = null;
  batchScrollHint.classList.add('hidden');
}

function showScrollHint(src: BatchSource): void {
  pendingScrollSource = src;
  const label = src === 'timeline' ? t('batch_tab_timeline', 'Timeline') : t('batch_tab_selection', 'Selection');
  batchScrollHintText.textContent =
    chrome.i18n.getMessage('batch_scroll_only_hint', [label]) || `${label} works in Scroll mode only.`;
  batchScrollHint.classList.remove('hidden');
}

function setActiveTab(tab: BatchSource): void {
  activeTab = tab;
  hideScrollHint();
  batchResetConfirm.classList.add('hidden');
  void chrome.storage.local.set({ [LAST_TAB_KEY]: tab });
  (Object.keys(TAB_BUTTONS) as BatchSource[]).forEach((k) => {
    const isActive = k === tab;
    TAB_BUTTONS[k].classList.toggle('active', isActive);
    TAB_BUTTONS[k].setAttribute('aria-selected', String(isActive));
  });
  batchRepostsRow.classList.toggle('hidden', tab !== 'profile');
  // A running job's progress follows the job, not the tab — keep it visible on
  // every tab while active; only hide it once idle.
  if (jobIsActive && lastJob) {
    render(lastJob);
  } else if (!isGraphqlRunActive()) {
    // An Auto Full/Auto Fast run owns the progress display via its own poller.
    batchProgress.classList.add('hidden');
  }
  void refreshIdleUi();
  startCountPolling();
}

// Short label for whose/which job is running, so progress stays meaningful even
// when you've navigated to a different page (e.g. another profile).
function jobWho(job: JobSnapshot): string {
  if (job.origin === 'profile' && job.handle) return `@${job.handle}`;
  if (job.origin === 'bookmarks') return t('group_bookmarks', 'Bookmarks');
  if (job.origin === 'likes') return t('batch_tab_likes', 'Likes');
  if (job.origin === 'timeline') return t('batch_tab_timeline', 'Timeline');
  if (job.origin === 'selection') return t('batch_tab_selection', 'Selection');
  return '';
}

function showScrollProgressMessage(text: string, isError = false): void {
  batchProgress.classList.remove('hidden');
  batchProgress.classList.toggle('is-error', isError);
  batchProgress.setAttribute('role', isError ? 'alert' : 'status');
  batchProgressText.textContent = text;
  batchProgressCount.classList.add('hidden');
  batchBar.classList.add('hidden');
  batchBar.classList.remove('indeterminate');
  batchProgressActions.classList.add('hidden');
}

function render(job: JobSnapshot): void {
  lastJob = job;
  // Always show the running job's progress — it belongs to the job, not to a
  // tab/page, so navigating elsewhere (e.g. another profile) must not hide it.
  batchProgress.classList.remove('hidden', 'is-error');
  batchProgress.setAttribute('role', 'status');
  const processed = job.completed + job.failed;
  const ratio = job.total > 0 ? Math.min(1, processed / job.total) : 0;

  const active = job.status === 'running' || job.status === 'paused';
  jobIsActive = active;
  setScrollJobActive(active); // lock the engine selector while Scroll runs
  if (active && !appendable) btnBatch.classList.add('hidden');
  else if (!active) btnBatch.classList.remove('hidden');

  const paused = job.status === 'paused';
  const who = jobWho(job);
  const prefix = who ? `${who} · ` : '';
  const failedSuffix =
    job.failed > 0 ? ` · ${job.failed} ${t('batch_failed', 'failed')}` : '';

  if (active) {
    const reason = paused && job.pauseReason ? ` · ${job.pauseReason}` : '';
    batchProgressText.textContent = paused
      ? `${prefix}${t('batch_paused', 'Paused')}${reason}`
      : `${prefix}${t('batch_exporting_queue', 'Exporting queue…')}`;
    batchProgressCount.textContent = `${processed.toLocaleString()} / ${job.total.toLocaleString()}${failedSuffix}`;
    batchProgressCount.classList.remove('hidden');
    batchBar.classList.remove('hidden', 'indeterminate');
    batchBarFill.style.transform = `scaleX(${ratio.toFixed(4)})`;
    batchProgressActions.classList.remove('hidden');
    batchProgressNote.textContent = t('batch_scroll_to_add', 'You can scroll to add more.');
    batchControls?.classList.remove('hidden');
    btnBatchPause.classList.remove('hidden');
    btnBatchPause.textContent = paused ? t('batch_resume', 'Resume') : t('batch_pause', 'Pause');
    btnBatchCancel.classList.remove('hidden');
  } else {
    const label = job.status === 'done' ? t('batch_done', 'Done') : t('batch_stopped', 'Stopped');
    showScrollProgressMessage(`${prefix}${label} — ${job.completed.toLocaleString()} ${t('batch_exported', 'exported')}${failedSuffix}`);
  }
}

function stopJobPolling(): void {
  if (jobPollTimer !== undefined) {
    clearInterval(jobPollTimer);
    jobPollTimer = undefined;
  }
}

function startJobPolling(): void {
  stopJobPolling();
  jobPollTimer = setInterval(async () => {
    const job = await fetchJob();
    if (!job) {
      stopJobPolling();
      return;
    }
    render(job);
    if (job.status === 'done' || job.status === 'cancelled') {
      stopJobPolling();
      await backToIdle();
    }
  }, JOB_POLL_MS);
}

function stopCountPolling(): void {
  if (countPollTimer !== undefined) {
    clearInterval(countPollTimer);
    countPollTimer = undefined;
  }
}

function startCountPolling(): void {
  stopCountPolling();
  if (pageTabId === undefined || !pageIsX || activeTab === 'selection') return;
  countPollTimer = setInterval(() => void refreshIdleUi(), COUNT_POLL_MS);
}

// Job finished/stopped: re-enable starting and resume live counts. The
// final report stays visible until the user switches tabs.
async function backToIdle(): Promise<void> {
  jobIsActive = false;
  setScrollJobActive(false); // Scroll job ended — unlock the engine selector
  await refreshIdleUi();
  startCountPolling();
}

async function control(controlAction: 'pause' | 'resume' | 'cancel'): Promise<void> {
  try {
    await chrome.runtime.sendMessage({ action: 'SCROLL_BATCH_CONTROL', control: controlAction });
  } catch {
    // background unreachable — next poll will reflect reality
  }
  const job = await fetchJob();
  if (job) render(job);
}

async function startExport(): Promise<void> {
  // Auto Full/Auto Fast route supported sources through GraphQL; batch-engine-ui polls
  // their progress. Timeline and Selection require Scroll.
  if (usesGraphqlEngine() && activeTab !== 'selection' && activeTab !== 'timeline') {
    // GraphQL reads the profile handle from the URL (no injector needed).
    await startGraphqlExport(activeTab, activeTab === 'profile' ? handleFromUrl(pageUrl) : undefined);
    return;
  }

  if (activeTab === 'selection') {
    if (pageTabId === undefined) return;
    chrome.tabs.sendMessage(pageTabId, { action: 'XCLIPPER_SELECTION', enable: true }, () => {
      if (chrome.runtime.lastError) {
        // Injector gone (page not reloaded after the extension update).
        showScrollProgressMessage(t('error_reload', 'Reload the page and try again.'), true);
        return;
      }
      window.close(); // hand the page over to selection mode
    });
    return;
  }

  btnBatch.disabled = true;
  const { urls, handle, unreachable } = await harvest();
  // Page wasn't reloaded after the extension update → injector unreachable.
  // Show the same hint Single export gives, instead of a misleading failure.
  if (unreachable && pageIsX) {
    showScrollProgressMessage(t('error_reload', 'Reload the page and try again.'), true);
    btnBatch.disabled = false;
    return;
  }
  const settings = await loadSettings();
  const resp = (await chrome.runtime.sendMessage({
    action: 'SCROLL_BATCH_START',
    urls,
    origin: activeTab,
    format: settings.batchFormat,
    output: settings.batchOutput,
    ...(activeTab === 'profile' && handle ? { handle } : {}),
  })) as ScrollBatchStartResponse | undefined;
  if (!resp?.success) {
    showScrollProgressMessage(resp?.error || t('batch_start_failed', 'Could not start the batch.'), true);
    await backToIdle();
    return;
  }
  const job = await fetchJob();
  if (job) render(job);
  startJobPolling();
}

// Add the page's freshly-loaded items to the running same-source job. The
// background dedupes against the queue and ledger; we then re-poll so the
// count and progress reflect the longer queue.
async function appendExport(): Promise<void> {
  btnBatch.disabled = true;
  const { urls } = await harvest();
  await chrome.runtime.sendMessage({ action: 'SCROLL_BATCH_APPEND', urls });
  const job = await fetchJob();
  if (job) render(job); // refresh lastJob.queuedIds before recomputing the count
  await refreshIdleUi();
}

// Take the user to a source's page (Bookmarks/Timeline) when they aren't on it:
// navigate the current x.com tab if there is one, else open a new tab. They then
// scroll to load posts and export (Scroll reads the loaded DOM).
function openSourcePage(url: string): void {
  if (pageIsX && pageTabId !== undefined) {
    void chrome.tabs.update(pageTabId, { url });
  } else {
    void chrome.tabs.create({ url });
  }
  window.close();
}

// Empty the injector's gathered collection so it restarts from the current
// scroll position, then refresh the count.
async function resetQueue(): Promise<void> {
  if (pageTabId === undefined) return;
  try {
    await chrome.tabs.sendMessage(pageTabId, { action: 'XCLIPPER_HARVEST_RESET' });
  } catch {
    // injector gone (page needs a reload) — refreshIdleUi will surface that
  }
  await refreshIdleUi();
}

export async function initBatchUi(): Promise<void> {
  btnBatch.addEventListener('click', () => {
    if (openTarget) return void openSourcePage(openTarget);
    void (appendable ? appendExport() : startExport());
  });
  btnBatchCancel.addEventListener('click', () => void (isGraphqlRunActive() ? cancelGraphqlRun() : control('cancel')));
  // Engine changed or GraphQL run finished: re-evaluate the button and
  // source tabs (Timeline/Selection require Scroll).
  window.addEventListener(BATCH_ENGINE_CHANGED_EVENT, () => {
    applyEngineSourceGating();
    void refreshIdleUi();
  });
  window.addEventListener('xclipper-reposts-changed', () => void refreshIdleUi());
  window.addEventListener('xclipper-ledger-reset', () => void refreshIdleUi());
  btnBatchPause.addEventListener('click', () => {
    const resuming = lastJob?.status === 'paused';
    void control(resuming ? 'resume' : 'pause');
    if (resuming) startJobPolling();
  });
  btnBatchReset.addEventListener('click', () => {
    batchResetConfirmText.textContent = lastExportedCount > 0
      ? chrome.i18n.getMessage('batch_reset_confirm', [String(lastExportedCount)]) || `Clear ${lastExportedCount} exported records?`
      : t('batch_reset_confirm_generic', 'Clear exported records?');
    batchDedupRow.classList.add('hidden');
    batchResetConfirm.classList.remove('hidden');
    btnBatchResetCancel.focus();
  });
  btnBatchResetCancel.addEventListener('click', () => {
    batchResetConfirm.classList.add('hidden');
    batchDedupRow.classList.remove('hidden');
    btnBatchReset.focus();
  });
  btnBatchResetConfirm.addEventListener('click', () => {
    batchResetConfirm.classList.add('hidden');
    if (isLedgerSource(activeTab)) {
      void resetSourceHistory(activeTab).finally(refreshIdleUi);
    }
  });
  btnBatchResetQueue.addEventListener('click', () => void resetQueue());
  btnSwitchScrollSource.addEventListener('click', () => {
    const src = pendingScrollSource;
    hideScrollHint();
    selectScrollEngine();
    if (src) setActiveTab(src);
  });
  const tabOrder: BatchSource[] = ['bookmarks', 'profile', 'likes', 'timeline', 'selection'];
  tabOrder.forEach((tab) => {
    TAB_BUTTONS[tab].addEventListener('click', () => {
      if (usesGraphqlEngine() && (tab === 'selection' || tab === 'timeline')) {
        showScrollHint(tab);
        return;
      }
      setActiveTab(tab);
    });
  });
  TAB_BUTTONS.bookmarks.parentElement?.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const idx = tabOrder.indexOf(activeTab);
    const next = tabOrder[(idx + (e.key === 'ArrowRight' ? 1 : tabOrder.length - 1)) % tabOrder.length];
    TAB_BUTTONS[next].focus();
    if (usesGraphqlEngine() && (next === 'selection' || next === 'timeline')) {
      showScrollHint(next);
      return;
    }
    setActiveTab(next);
  });

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  pageIsX = !!tab?.id && hostMatches(tab.url || '', 'x.com', 'www.x.com');
  if (pageIsX) pageTabId = tab!.id;
  pageUrl = tab?.url;

  const [job, activeGraphqlRun, savedExportMode] = await Promise.all([
    fetchJob(),
    resumeGraphqlRunIfActive(),
    loadSavedExportMode(),
  ]);
  const activeJob =
    job && (job.status === 'running' || job.status === 'paused') ? job : undefined;
  if (activeJob) {
    render(activeJob); // sets jobIsActive, so tab setup below keeps Start disabled
    startJobPolling();
  }

  const route = resolveInitialPopupRoute({
    activeScrollOrigin: activeJob?.origin,
    activeGraphqlRun,
    activeTabUrl: tab?.url,
    savedExportMode,
  });
  applyInitialExportMode(route.mode === 'single');

  // Land on the resolved route's source (running job origin or active archive
  // tab), else fall back to the injector's source / URL / last saved tab.
  const { source } = await harvest();
  const { [LAST_TAB_KEY]: saved } = await chrome.storage.local.get(LAST_TAB_KEY);
  const lastTab = typeof saved === 'string' && saved in TAB_BUTTONS ? (saved as BatchSource) : null;
  setActiveTab(
    route.batchSource ?? source ?? sourceFromUrl(tab?.url) ?? lastTab ?? (pageIsX ? 'selection' : 'bookmarks')
  );
  applyEngineSourceGating(); // reflect GraphQL state if it was restored armed
}

// Best-effort page type from the URL, for initial tab focus when the injector
// hasn't reported a source yet (e.g. right after an extension reload). Shares
// the injector's route table so the two can't drift.
function pageFromUrl(url: string | undefined): XPage | null {
  if (!url) return null;
  try {
    return pageSourceOfPath(new URL(url).pathname);
  } catch {
    return null;
  }
}

function sourceFromUrl(url: string | undefined): BatchSource | null {
  return pageFromUrl(url)?.source ?? null;
}

// Profile handle straight from the URL — GraphQL doesn't need the injector, so this
// works even when the page wasn't reloaded after an extension update.
function handleFromUrl(url: string | undefined): string | undefined {
  const page = pageFromUrl(url);
  return page?.source === 'profile' ? page.handle : undefined;
}
