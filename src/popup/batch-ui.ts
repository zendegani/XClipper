// Batch source tabs (3 primary + 2 Scroll-only), Two-Line Readiness Strip,
// per-source Reset confirmation, task-aware primary CTA, and Scroll progress.
// batch-engine-ui owns engine selection, Fetch mode, collapsible 2x2 Options,
// consent/recovery cards, and GraphQL progress.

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
  type LedgerSource,
} from '../shared/export-ledger';
import type { PopupDom } from './dom';
import {
  loadSavedExportMode,
  resolveInitialPopupRoute,
  type ExportMode,
} from './export-mode';
import type { SettingsForm } from './settings-form';
import { POPUP_EVENTS } from './events';
import type { BatchEngineUi } from './batch-engine-ui';

type JobSnapshot = NonNullable<ScrollBatchStatusResponse['job']>;
type HarvestResult = HarvestResponse & { unreachable?: boolean };

const JOB_POLL_MS = 800;
const COUNT_POLL_MS = 1000;
const LAST_TAB_KEY = 'batchTab';
const t = (key: string, fallback: string): string => chrome.i18n.getMessage(key) || fallback;

const PRIMARY_TABS: readonly LedgerSource[] = ['bookmarks', 'likes', 'profile'];
const ALL_SOURCES: readonly BatchSource[] = [
  'bookmarks',
  'likes',
  'profile',
  'timeline',
  'selection',
];

const OPEN_URLS: Partial<Record<BatchSource, string>> = {
  bookmarks: 'https://x.com/i/history',
  likes: 'https://x.com/i/history/likes',
  timeline: 'https://x.com/home',
};

function sourceLabel(src: BatchSource): string {
  if (src === 'bookmarks') return t('batch_tab_bookmarks', 'Bookmarks');
  if (src === 'likes') return t('batch_tab_likes', 'Likes');
  if (src === 'profile') return t('batch_tab_profile', 'Profile');
  if (src === 'timeline') return t('batch_tab_timeline', 'Timeline');
  return t('batch_tab_selection', 'Selection');
}

function jobWho(job: JobSnapshot): string {
  if (job.origin === 'profile' && job.handle) return `@${job.handle}`;
  if (job.origin) return sourceLabel(job.origin);
  return '';
}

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

function handleFromUrl(url: string | undefined): string | undefined {
  return pageFromUrl(url)?.handle;
}

interface BatchUiDeps {
  exportMode: Pick<ExportMode, 'applyInitialExportMode'>;
  settingsForm: Pick<SettingsForm, 'dismissBatchMediaConsent'>;
  batchEngine: Pick<
    BatchEngineUi,
    | 'cancelGraphqlRun'
    | 'clearGraphqlTerminalNotice'
    | 'getEffectiveFetchMode'
    | 'getGraphqlTerminalState'
    | 'getLastGraphqlProgress'
    | 'hasMissingGraphqlPreconditions'
    | 'hasPendingPermissionConsent'
    | 'isGraphqlRunActive'
    | 'resumeGraphqlRunIfActive'
    | 'setActiveBatchSource'
    | 'setScrollJobActive'
    | 'showProgressMessage'
    | 'startGraphqlExport'
    | 'updateGraphqlSteps'
    | 'usesGraphqlEngine'
  >;
}

export function createBatchUi(dom: PopupDom, deps: BatchUiDeps, signal: AbortSignal) {
  const {
    doc,
    batchBar,
    batchBarFill,
    batchControls,
    batchProgress,
    batchProgressActions,
    batchProgressCount,
    batchProgressNote,
    batchProgressText,
    batchReadinessCount,
    batchReadinessPill,
    batchReadinessStatus,
    batchRepostsRow,
    batchResetConfirm,
    batchResetConfirmText,
    batchTabs,
    btnBatch,
    btnBatchCancel,
    btnBatchLabel,
    btnBatchPause,
    btnBatchReset,
    btnBatchResetQueue,
    btnBatchResetCancel,
    btnBatchResetConfirm,
    chkIncludeReposts,
    tabBatchBookmarks,
    tabBatchLikes,
    tabBatchProfile,
    tabBatchSelection,
    tabBatchTimeline,
  } = dom;

  const { exportMode, settingsForm, batchEngine } = deps;

  const PRIMARY_TAB_BUTTONS: Record<LedgerSource, HTMLButtonElement> = {
    bookmarks: tabBatchBookmarks,
    likes: tabBatchLikes,
    profile: tabBatchProfile,
  };
  const SCROLL_PILL_BUTTONS: Record<'timeline' | 'selection', HTMLButtonElement> = {
    timeline: tabBatchTimeline,
    selection: tabBatchSelection,
  };

  let activeTab: BatchSource = 'bookmarks';
  let lastPrimaryTab: LedgerSource = 'bookmarks';
  let jobIsActive = false;
  let appendable = false;
  let openTarget: string | undefined;
  let lastJob: JobSnapshot | undefined;
  let lastExportedCount = 0;
  let lastLoadedCount = 0;
  let runningSourceExportedCount: number | undefined;
  let runningSourceTracked: LedgerSource | undefined;
  let jobPollTimer: ReturnType<typeof setInterval> | undefined;
  let countPollTimer: ReturnType<typeof setInterval> | undefined;
  let pageTabId: number | undefined;
  let pageIsX = false;
  let pageUrl: string | undefined;
  let refreshIdleGen = 0;
  let pauseInFlight = false;
  let cancelInFlight = false;
  let resetQueueInFlight = false;

  function stopJobPolling(): void {
    if (jobPollTimer !== undefined) {
      clearInterval(jobPollTimer);
      jobPollTimer = undefined;
    }
  }

  function stopCountPolling(): void {
    if (countPollTimer !== undefined) {
      clearInterval(countPollTimer);
      countPollTimer = undefined;
    }
  }

  signal.addEventListener(
    'abort',
    () => {
      stopJobPolling();
      stopCountPolling();
    },
    { once: true }
  );

  function updateReadinessStrip(): void {
    const gql = batchEngine.getLastGraphqlProgress();
    const scrollRunning = jobIsActive && lastJob !== undefined;
    const gqlRunning = batchEngine.isGraphqlRunActive() && gql !== undefined;
    const terminalState = batchEngine.getGraphqlTerminalState(activeTab);

    let displaySource: BatchSource = activeTab;
    let stateText: string;
    let pillState: 'ready' | 'run' | 'warn' = 'ready';

    if (scrollRunning) {
      displaySource = lastJob!.origin ?? activeTab;
      const paused = lastJob!.status === 'paused';
      stateText = paused ? t('batch_paused', 'Paused') : t('batch_state_running', 'Running');
      pillState = paused ? 'warn' : 'run';
    } else if (gqlRunning) {
      displaySource = gql!.source ?? activeTab;
      stateText = t('batch_state_running', 'Running');
      pillState = 'run';
    } else if (terminalState === 'rateLimit') {
      stateText = t('batch_state_rate_limit', 'Rate limit');
      pillState = 'warn';
    } else if (terminalState === 'exhausted') {
      stateText = t('batch_state_complete', 'Complete');
    } else if (isLedgerSource(activeTab)) {
      const effFetch = batchEngine.getEffectiveFetchMode(activeTab);
      stateText =
        effFetch === 'resume'
          ? t('fetch_mode_resume', 'Backfill')
          : effFetch === 'dateRange'
            ? t('fetch_mode_date_range', 'Date range')
            : t('fetch_mode_recent', 'Catch-up');
    } else {
      stateText = t('engine_scroll', 'Scroll');
    }

    batchReadinessStatus.textContent = `${sourceLabel(displaySource)} · ${stateText}`;
    batchReadinessPill.classList.toggle('is-run', pillState === 'run');
    batchReadinessPill.classList.toggle('is-warn', pillState === 'warn');

    const isDisplayPrimary = isLedgerSource(displaySource);
    if (isDisplayPrimary) {
      const count =
        displaySource === activeTab
          ? lastExportedCount
          : runningSourceTracked === displaySource && runningSourceExportedCount !== undefined
            ? runningSourceExportedCount
            : lastExportedCount;
      batchReadinessCount.textContent =
        chrome.i18n.getMessage('batch_archived_count', [count.toLocaleString()]) ||
        `${count.toLocaleString()} archived`;
      const hasHistory = count > 0;
      btnBatchReset.classList.toggle('hidden', !hasHistory);
      btnBatchReset.disabled = jobIsActive || batchEngine.isGraphqlRunActive() || !hasHistory;
    } else {
      const count = displaySource === activeTab ? lastLoadedCount : (lastJob?.total ?? 0);
      batchReadinessCount.textContent =
        chrome.i18n.getMessage('batch_loaded_count', [count.toLocaleString()]) ||
        `${count.toLocaleString()} loaded on page`;
      btnBatchReset.classList.add('hidden');
      batchResetConfirm.classList.add('hidden');
    }

    // Scroll gathers posts as you scroll down; Reset queue clears the gathered
    // list and re-seeds from the current viewport so you can start mid-page.
    const showResetQueue =
      !jobIsActive &&
      !batchEngine.isGraphqlRunActive() &&
      !batchEngine.hasPendingPermissionConsent() &&
      activeTab !== 'selection' &&
      !batchEngine.usesGraphqlEngine(activeTab) &&
      lastLoadedCount > 0;
    btnBatchResetQueue.classList.toggle('hidden', !showResetQueue);
    btnBatchResetQueue.disabled = !showResetQueue || resetQueueInFlight;
  }

  // Closes the per-source Reset confirmation dialog if open. Returns true when it
  // was open so Escape handling in mount.ts can prevent closing the popup.
  function dismissBatchResetConfirm(restoreFocus: boolean): boolean {
    if (!batchResetConfirm || batchResetConfirm.classList.contains('hidden')) return false;
    batchResetConfirm.classList.add('hidden');
    if (restoreFocus) btnBatchReset?.focus();
    return true;
  }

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

  async function harvest(): Promise<HarvestResult> {
    if (pageTabId === undefined) return { source: null, urls: [] };
    try {
      const resp = (await chrome.tabs.sendMessage(pageTabId, {
        action: 'XCLIPPER_HARVEST',
      })) as HarvestResponse | undefined;
      return resp ?? { source: null, urls: [] };
    } catch {
      return { source: null, urls: [], unreachable: true };
    }
  }

  function setButton(label: string, enabled: boolean, tooltip: string): void {
    btnBatchLabel.textContent = label;
    if (batchEngine.isGraphqlRunActive() || (jobIsActive && (!appendable || !enabled))) {
      btnBatch.classList.add('hidden');
      btnBatch.disabled = true;
      btnBatch.setAttribute('data-tooltip', t('batch_running', 'A batch job is already running.'));
      return;
    }
    btnBatch.classList.remove('hidden');
    btnBatch.disabled = !enabled;
    btnBatch.setAttribute('data-tooltip', tooltip);
  }

  function taskCtaLabel(source: LedgerSource, handle?: string): string {
    const mode = batchEngine.getEffectiveFetchMode(source);
    const target = source === 'profile' && handle ? `@${handle}` : sourceLabel(source);
    if (mode === 'resume') {
      return chrome.i18n.getMessage('btn_batch_cta_backfill', [target]) || `Backfill ${target}`;
    }
    if (mode === 'dateRange') {
      return (
        chrome.i18n.getMessage('btn_batch_cta_daterange', [target]) || `Export ${target} range`
      );
    }
    return chrome.i18n.getMessage('btn_batch_cta_catchup', [target]) || `Catch up ${target}`;
  }

  async function refreshIdleUi(): Promise<void> {
    if (signal.aborted) return;
    const gen = ++refreshIdleGen;
    const tabAtStart = activeTab;
    appendable = false;
    openTarget = undefined;
    if (isLedgerSource(tabAtStart)) {
      const exported = await countExported(tabAtStart);
      if (signal.aborted || gen !== refreshIdleGen) return;
      lastExportedCount = exported;
    }
    const runningSource = jobIsActive
      ? lastJob?.origin
      : batchEngine.isGraphqlRunActive()
        ? batchEngine.getLastGraphqlProgress()?.source
        : undefined;
    if (runningSource && runningSource !== tabAtStart && isLedgerSource(runningSource)) {
      const runningCount = await countExported(runningSource);
      if (signal.aborted || gen !== refreshIdleGen) return;
      runningSourceTracked = runningSource;
      runningSourceExportedCount = runningCount;
    } else {
      runningSourceTracked = undefined;
      runningSourceExportedCount = undefined;
    }
    if (!jobIsActive && batchEngine.usesGraphqlEngine(tabAtStart) && isLedgerSource(tabAtStart)) {
      await refreshGraphqlIdle(tabAtStart);
    } else {
      await refreshScrollIdle(gen);
    }
    if (signal.aborted || gen !== refreshIdleGen) return;
    updateReadinessStrip();
  }

  async function refreshGraphqlIdle(source: LedgerSource): Promise<void> {
    lastLoadedCount = 0;
    let label: string;
    let hint: string;
    if (source === 'profile') {
      const handle = handleFromUrl(pageUrl);
      label = taskCtaLabel('profile', handle);
      hint = chkIncludeReposts.checked
        ? t(
            'btn_batch_graphql_profile_reposts_hint',
            'Fetch this profile’s posts and Reposts tab through your X session. Open the Reposts tab once so its feed is captured.'
          )
        : t(
            'btn_batch_graphql_profile_hint',
            'Fetch this profile’s own posts through your X session. Reposts are skipped.'
          );
    } else if (source === 'likes') {
      label = taskCtaLabel('likes');
      hint = t(
        'btn_batch_graphql_likes_hint',
        'Fetch your Likes directly through your X session — no scrolling needed.'
      );
    } else {
      label = taskCtaLabel('bookmarks');
      hint = t(
        'btn_batch_graphql_hint',
        'Fetch your Bookmarks directly through your X session — no scrolling needed.'
      );
    }

    const waitingConsent = batchEngine.hasPendingPermissionConsent();
    const missing = batchEngine.hasMissingGraphqlPreconditions();
    setButton(
      waitingConsent
        ? label
        : missing
          ? t('batch_complete_steps', 'Complete steps above to export')
          : label,
      !batchEngine.isGraphqlRunActive() && !waitingConsent && !missing,
      hint
    );
    if (!waitingConsent) void batchEngine.updateGraphqlSteps(source);
  }

  async function refreshScrollIdle(gen: number): Promise<void> {
    const { source, handle, urls, unreachable } = await harvest();
    if (signal.aborted || gen !== refreshIdleGen) return;
    const waitingConsent = batchEngine.hasPendingPermissionConsent();

    if (activeTab === 'selection') {
      lastLoadedCount = pageIsX && !unreachable ? urls.length : 0;
      setButton(
        t('btn_batch_select', 'Select tweets…'),
        pageIsX,
        pageIsX
          ? t(
              'btn_batch_select_hint',
              'Pick individual tweets on the current page with checkboxes, then export the selection.'
            )
          : t('btn_batch_open_x', 'Open x.com to run a batch export.')
      );
      return;
    }

    if (unreachable && pageIsX) {
      lastLoadedCount = 0;
      const label = isLedgerSource(activeTab)
        ? taskCtaLabel(activeTab, handleFromUrl(pageUrl))
        : t('btn_batch_timeline', 'Export Timeline');
      setButton(label, !waitingConsent, t('error_reload', 'Reload the page and try again.'));
      return;
    }

    if (gateWrongSource(source, waitingConsent)) {
      lastLoadedCount = 0;
      return;
    }

    lastLoadedCount = urls.length;
    await renderOnSourceButton(urls, handle, waitingConsent, gen);
  }

  function gateWrongSource(source: HarvestResult['source'], waitingConsent: boolean): boolean {
    if (activeTab === 'bookmarks' && source !== 'bookmarks') {
      openTarget = OPEN_URLS.bookmarks;
      setButton(
        t('btn_batch_go_bookmarks', 'Open Bookmarks'),
        !waitingConsent,
        t(
          'btn_batch_open_bookmarks',
          'Open your Bookmarks page, then scroll to load posts and export.'
        )
      );
      return true;
    }
    if (activeTab === 'profile' && source !== 'profile') {
      setButton(
        taskCtaLabel('profile'),
        false,
        t(
          'btn_batch_open_profile',
          'Open a profile page on x.com to export its posts. Reposts are skipped.'
        )
      );
      return true;
    }
    if (activeTab === 'likes' && source !== 'likes') {
      openTarget = OPEN_URLS.likes;
      setButton(
        t('btn_batch_go_likes', 'Open Likes'),
        !waitingConsent,
        t(
          'btn_batch_open_likes',
          'Open your Likes page on x.com to export the posts you have liked.'
        )
      );
      return true;
    }
    if (activeTab === 'timeline' && source !== 'timeline') {
      openTarget = OPEN_URLS.timeline;
      setButton(
        t('btn_batch_go_timeline', 'Open Timeline'),
        true,
        t(
          'btn_batch_open_timeline',
          'Open your home timeline, then scroll to load posts and export.'
        )
      );
      return true;
    }
    return false;
  }

  async function renderOnSourceButton(
    urls: string[],
    handle: string | undefined,
    waitingConsent: boolean,
    gen: number
  ): Promise<void> {
    const onSameSourceJob =
      jobIsActive &&
      lastJob?.origin === activeTab &&
      (activeTab !== 'profile' || (lastJob?.handle ?? '') === (handle ?? ''));
    appendable = onSameSourceJob;

    const queued = onSameSourceJob ? new Set(lastJob?.queuedIds ?? []) : undefined;
    let fresh: string[];
    let skipped: number;
    if (isLedgerSource(activeTab)) {
      const ledger = new Set(await loadExported(activeTab));
      if (signal.aborted || gen !== refreshIdleGen) return;
      fresh = filterScrollCatchUpUrls(urls, ledger, queued);
      skipped = urls.length - fresh.length;
      lastExportedCount = ledger.size;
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
      : isLedgerSource(activeTab)
        ? taskCtaLabel(activeTab, handle)
        : t('btn_batch_timeline', 'Export Timeline');
    const suffix =
      onSameSourceJob || skipped > 0
        ? ` (${fresh.length} ${t('batch_new', 'new')})`
        : fresh.length > 0
          ? ` (${fresh.length})`
          : '';
    const tooltip = onSameSourceJob
      ? t('btn_batch_add_hint', 'Add the newly-loaded posts to the running batch queue.')
      : activeTab === 'profile'
        ? chkIncludeReposts.checked
          ? t(
              'btn_batch_profile_reposts_hint',
              'Export this profile’s posts, including the Reposts tab when loaded. Scroll to load more.'
            )
          : t(
              'btn_batch_profile_hint',
              'Export this profile’s own posts loaded on this page. Reposts are skipped; scroll to load more.'
            )
        : activeTab === 'likes'
          ? t(
              'btn_batch_likes_hint',
              'Export every liked post loaded on this page. Scroll your Likes page to load more.'
            )
          : activeTab === 'timeline'
            ? t(
                'btn_batch_timeline_hint',
                'Export every post loaded in your home timeline. Scroll to load more.'
              )
            : t(
                'btn_batch_hint',
                'Export every bookmark loaded on this page. Scroll to load more.'
              );
    setButton(base + suffix, !waitingConsent && fresh.length > 0, tooltip);
  }

  function setActiveTab(tab: BatchSource, userInitiated = false): void {
    const prevTab = activeTab;
    activeTab = tab;
    if (prevTab !== tab) lastLoadedCount = 0;
    if (isLedgerSource(tab)) lastPrimaryTab = tab;
    dismissBatchResetConfirm(false);
    settingsForm.dismissBatchMediaConsent(false);
    if (userInitiated && prevTab !== tab) {
      batchEngine.clearGraphqlTerminalNotice();
    }
    void chrome.storage.local.set({ [LAST_TAB_KEY]: tab });

    for (const src of PRIMARY_TABS) {
      const isActive = src === tab;
      const btn = PRIMARY_TAB_BUTTONS[src];
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
      btn.tabIndex = isActive || (!isLedgerSource(tab) && src === lastPrimaryTab) ? 0 : -1;
    }
    for (const src of ['timeline', 'selection'] as const) {
      const isActive = src === tab;
      const btn = SCROLL_PILL_BUTTONS[src];
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
    }

    batchRepostsRow.classList.toggle('hidden', tab !== 'profile');
    batchEngine.setActiveBatchSource(tab);

    if (jobIsActive && lastJob) {
      render(lastJob);
    } else if (!batchEngine.isGraphqlRunActive()) {
      batchProgress.classList.add('hidden');
    }
    void refreshIdleUi();
    startCountPolling();
  }

  function render(job: JobSnapshot): void {
    lastJob = job;
    batchProgress.classList.remove('hidden', 'is-error');
    batchProgress.setAttribute('role', 'status');
    const processed = job.completed + job.failed;
    const ratio = job.total > 0 ? Math.min(1, processed / job.total) : 0;

    const active = job.status === 'running' || job.status === 'paused';
    jobIsActive = active;
    if (active) settingsForm.dismissBatchMediaConsent(false);
    batchEngine.setScrollJobActive(active);
    if (active && !appendable) btnBatch.classList.add('hidden');
    else if (!active) btnBatch.classList.remove('hidden');

    const paused = job.status === 'paused';
    const who = jobWho(job);
    const failedSuffix =
      job.failed > 0 ? ` · ${job.failed} ${t('batch_failed', 'failed')}` : '';

    if (active) {
      const reason = paused && job.pauseReason ? ` · ${job.pauseReason}` : '';
      batchProgressText.textContent = paused
        ? `${t('batch_paused', 'Paused')}${who ? ` · ${who}` : ''}${reason}`
        : who
          ? chrome.i18n.getMessage('batch_exporting_source', [who]) || `Exporting ${who}…`
          : t('batch_exporting_queue', 'Exporting queue…');
      batchProgressCount.textContent = `${processed.toLocaleString()} / ${job.total.toLocaleString()}${failedSuffix}`;
      batchProgressCount.classList.remove('hidden');
      batchBar.classList.remove('hidden', 'indeterminate');
      batchBar.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
      batchBar.classList.toggle('is-paused', paused);
      batchBarFill.classList.toggle('is-paused', paused);
      batchBarFill.style.transform = `scaleX(${ratio.toFixed(4)})`;
      batchProgressActions.classList.remove('hidden');
      batchProgressNote.textContent = t('batch_stopping_keeps', 'Stopping keeps saved files.');
      batchControls?.classList.remove('hidden');
      btnBatchPause.classList.remove('hidden');
      btnBatchPause.textContent = paused ? t('batch_resume', 'Resume') : t('batch_pause', 'Pause');
      btnBatchCancel.classList.remove('hidden');
    } else {
      const prefix = who ? `${who} · ` : '';
      const label = job.status === 'done' ? t('batch_done', 'Done') : t('batch_stopped', 'Stopped');
      batchEngine.showProgressMessage(
        `${prefix}${label} — ${job.completed.toLocaleString()} ${t('batch_exported', 'exported')}${failedSuffix}`
      );
    }
    updateReadinessStrip();
  }

  function startJobPolling(): void {
    if (signal.aborted) return;
    stopJobPolling();
    jobPollTimer = setInterval(async () => {
      if (signal.aborted) return;
      const job = await fetchJob();
      if (signal.aborted) return;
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

  function startCountPolling(): void {
    stopCountPolling();
    if (signal.aborted || pageTabId === undefined || !pageIsX || activeTab === 'selection') return;
    countPollTimer = setInterval(() => void refreshIdleUi(), COUNT_POLL_MS);
  }

  async function backToIdle(): Promise<void> {
    if (signal.aborted) return;
    jobIsActive = false;
    batchEngine.setScrollJobActive(false);
    await refreshIdleUi();
    startCountPolling();
  }

  async function control(controlAction: 'pause' | 'resume' | 'cancel'): Promise<void> {
    const isCancel = controlAction === 'cancel';
    if (isCancel ? cancelInFlight : pauseInFlight) return;
    if (isCancel) {
      cancelInFlight = true;
      btnBatchCancel.disabled = true;
    } else {
      pauseInFlight = true;
      btnBatchPause.disabled = true;
    }
    try {
      try {
        await chrome.runtime.sendMessage({ action: 'SCROLL_BATCH_CONTROL', control: controlAction });
      } catch {
        // background unreachable — next poll will reflect reality
      }
      if (signal.aborted) return;
      const job = await fetchJob();
      if (!signal.aborted && job) render(job);
    } finally {
      if (isCancel) {
        cancelInFlight = false;
        if (!signal.aborted) btnBatchCancel.disabled = false;
      } else {
        pauseInFlight = false;
        if (!signal.aborted) btnBatchPause.disabled = false;
      }
    }
  }

  async function startExport(): Promise<void> {
    if (batchEngine.usesGraphqlEngine(activeTab) && isLedgerSource(activeTab)) {
      await batchEngine.startGraphqlExport(
        activeTab,
        activeTab === 'profile' ? handleFromUrl(pageUrl) : undefined
      );
      return;
    }

    if (activeTab === 'selection') {
      if (pageTabId === undefined) return;
      chrome.tabs.sendMessage(pageTabId, { action: 'XCLIPPER_SELECTION', enable: true }, () => {
        if (signal.aborted) return;
        if (chrome.runtime.lastError) {
          batchEngine.showProgressMessage(t('error_reload', 'Reload the page and try again.'), true);
          return;
        }
        window.close();
      });
      return;
    }

    btnBatch.disabled = true;
    const { urls, handle, unreachable } = await harvest();
    if (signal.aborted) return;
    if (unreachable && pageIsX) {
      batchEngine.showProgressMessage(t('error_reload', 'Reload the page and try again.'), true);
      btnBatch.disabled = false;
      return;
    }
    const settings = await loadSettings();
    if (signal.aborted) return;
    let resp: ScrollBatchStartResponse | undefined;
    try {
      resp = (await chrome.runtime.sendMessage({
        action: 'SCROLL_BATCH_START',
        urls,
        origin: activeTab,
        format: settings.batchFormat,
        output: settings.batchOutput,
        ...(activeTab === 'profile' && handle ? { handle } : {}),
      })) as ScrollBatchStartResponse | undefined;
    } catch {
      resp = undefined;
    }
    if (signal.aborted) return;
    if (!resp?.success) {
      batchEngine.showProgressMessage(
        resp?.error || t('batch_start_failed', 'Could not start the batch.'),
        true
      );
      await backToIdle();
      return;
    }
    const job = await fetchJob();
    if (signal.aborted) return;
    if (job) render(job);
    startJobPolling();
  }

  async function appendExport(): Promise<void> {
    btnBatch.disabled = true;
    const { urls } = await harvest();
    if (signal.aborted) return;
    try {
      await chrome.runtime.sendMessage({ action: 'SCROLL_BATCH_APPEND', urls });
    } catch {
      // Keep the active run's progress bar & Pause/Stop controls intact;
      // re-syncing job state and idle CTA restores the append button cleanly.
    }
    if (signal.aborted) return;
    const job = await fetchJob();
    if (signal.aborted) return;
    if (job) render(job);
    await refreshIdleUi();
  }

  function openSourcePage(url: string): void {
    if (pageIsX && pageTabId !== undefined) {
      void chrome.tabs.update(pageTabId, { url });
    } else {
      void chrome.tabs.create({ url });
    }
    window.close();
  }

  // Empty the injector's gathered Scroll collection so it restarts from the
  // current viewport position, then refresh the count and CTA.
  async function resetQueue(): Promise<void> {
    if (resetQueueInFlight || signal.aborted) return;
    dismissBatchResetConfirm(false);
    if (pageTabId === undefined) return;
    resetQueueInFlight = true;
    const wasFocused = doc.activeElement === btnBatchResetQueue;
    btnBatchResetQueue.disabled = true;
    try {
      try {
        await chrome.tabs.sendMessage(pageTabId, { action: 'XCLIPPER_HARVEST_RESET' });
      } catch {
        // injector gone (page needs a reload) — refreshIdleUi will surface that
      }
      if (signal.aborted) return;
      await refreshIdleUi();
    } finally {
      resetQueueInFlight = false;
      if (!signal.aborted) updateReadinessStrip();
    }
    if (signal.aborted) return;
    if (wasFocused && btnBatchResetQueue.disabled) {
      if (!btnBatch.disabled) btnBatch.focus();
      else if (isLedgerSource(activeTab)) PRIMARY_TAB_BUTTONS[activeTab].focus();
      else if (activeTab === 'timeline' || activeTab === 'selection') {
        SCROLL_PILL_BUTTONS[activeTab].focus();
      }
    }
  }

  async function init(): Promise<void> {
    btnBatch.addEventListener(
      'click',
      () => {
        if (openTarget) return void openSourcePage(openTarget);
        void (appendable ? appendExport() : startExport());
      },
      { signal }
    );
    btnBatchCancel.addEventListener(
      'click',
      () => void (batchEngine.isGraphqlRunActive() ? batchEngine.cancelGraphqlRun() : control('cancel')),
      { signal }
    );
    window.addEventListener(
      POPUP_EVENTS.batchEngineChanged,
      () => {
        void refreshIdleUi();
      },
      { signal }
    );
    window.addEventListener(POPUP_EVENTS.repostsChanged, () => void refreshIdleUi(), { signal });
    window.addEventListener(POPUP_EVENTS.ledgerReset, () => void refreshIdleUi(), { signal });

    btnBatchPause.addEventListener(
      'click',
      () => {
        const resuming = lastJob?.status === 'paused';
        void control(resuming ? 'resume' : 'pause');
        if (resuming) startJobPolling();
      },
      { signal }
    );

    btnBatchResetQueue.addEventListener(
      'click',
      () => {
        void resetQueue();
      },
      { signal }
    );

    btnBatchReset.addEventListener(
      'click',
      () => {
        batchResetConfirmText.textContent = t(
          'batch_reset_confirm_ledger',
          'Clear this source’s Export ledger? Your saved files won’t be deleted.'
        );
        batchResetConfirm.classList.remove('hidden');
        btnBatchResetCancel.focus();
      },
      { signal }
    );
    btnBatchResetCancel.addEventListener(
      'click',
      () => {
        dismissBatchResetConfirm(true);
      },
      { signal }
    );
    btnBatchResetConfirm.addEventListener(
      'click',
      () => {
        batchResetConfirm.classList.add('hidden');
        if (isLedgerSource(activeTab)) {
          const targetTab = activeTab;
          void (async () => {
            try {
              await resetSourceHistory(targetTab);
            } catch {
              // storage error — fall through and resync UI with persisted state
            }
            if (signal.aborted) return;
            await refreshIdleUi();
            if (signal.aborted) return;
            // Reset is now disabled at 0 archived; move focus to the active primary
            // source tab instead of letting focus drop to document.body.
            if (!btnBatchReset.disabled) btnBatchReset.focus();
            else PRIMARY_TAB_BUTTONS[targetTab].focus();
          })();
        }
      },
      { signal }
    );

    // Primary 3-tab source bar (Bookmarks | Likes | Profile) with roving keyboard focus.
    for (const src of PRIMARY_TABS) {
      PRIMARY_TAB_BUTTONS[src].addEventListener('click', () => setActiveTab(src, true), { signal });
    }
    batchTabs?.addEventListener(
      'keydown',
      (e) => {
        if (
          e.key !== 'ArrowLeft' &&
          e.key !== 'ArrowRight' &&
          e.key !== 'Home' &&
          e.key !== 'End'
        ) {
          return;
        }
        e.preventDefault();
        const curIdx = isLedgerSource(activeTab)
          ? PRIMARY_TABS.indexOf(activeTab)
          : PRIMARY_TABS.indexOf(lastPrimaryTab);
        const nextIdx =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? PRIMARY_TABS.length - 1
              : (curIdx + (e.key === 'ArrowRight' ? 1 : PRIMARY_TABS.length - 1)) %
                PRIMARY_TABS.length;
        const next = PRIMARY_TABS[nextIdx];
        setActiveTab(next, true);
        PRIMARY_TAB_BUTTONS[next].focus();
      },
      { signal }
    );

    // Secondary Scroll-only pills (Timeline, Selection): 1-click Scroll without touching saved engine.
    for (const src of ['timeline', 'selection'] as const) {
      SCROLL_PILL_BUTTONS[src].addEventListener('click', () => setActiveTab(src, true), { signal });
    }

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (signal.aborted) return;
    pageIsX = !!tab?.id && hostMatches(tab.url || '', 'x.com', 'www.x.com');
    if (pageIsX) pageTabId = tab!.id;
    pageUrl = tab?.url;

    const [job, activeGraphqlRun, savedExportMode] = await Promise.all([
      fetchJob(),
      batchEngine.resumeGraphqlRunIfActive(),
      loadSavedExportMode(),
    ]);
    if (signal.aborted) return;
    const activeJob =
      job && (job.status === 'running' || job.status === 'paused') ? job : undefined;
    if (activeJob) {
      render(activeJob);
      startJobPolling();
    }

    const route = resolveInitialPopupRoute({
      activeScrollRun: activeJob ? { active: true, origin: activeJob.origin } : undefined,
      activeGraphqlRun,
      activeTabUrl: tab?.url,
      savedExportMode,
    });
    exportMode.applyInitialExportMode(route.mode === 'single');

    const { source } = await harvest();
    if (signal.aborted) return;
    const { [LAST_TAB_KEY]: saved } = await chrome.storage.local.get(LAST_TAB_KEY);
    if (signal.aborted) return;
    const lastTab =
      typeof saved === 'string' && ALL_SOURCES.includes(saved as BatchSource)
        ? (saved as BatchSource)
        : null;
    setActiveTab(
      route.batchSource ??
        source ??
        sourceFromUrl(tab?.url) ??
        lastTab ??
        (pageIsX ? 'selection' : 'bookmarks')
    );
  }

  return {
    init,
    dismissBatchResetConfirm,
  };
}
