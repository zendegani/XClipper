// Batch engine selector and GraphQL run presentation (ADR 0003). Scroll | Auto Full |
// Auto Fast chooses the acquisition path: Auto Full and Auto Fast run through the GraphQL
// session; Scroll routes to DOM acquisition in a worker window. Picking
// Auto Full/Auto Fast grants consent (the optional webRequest permission, requestable only
// from a click gesture); the Bookmarks/Profile/Likes Export button then routes
// to startGraphqlExport. Progress is polled from the background (GRAPHQL_BATCH_STATUS)
// and rendered into the shared batch status line.
//
// Decoupled from batch-ui via DOM events: this module never imports batch-ui
// (batch-ui imports the small query helpers here), so there's no cycle.

import { hostMatches } from '../shared/media';
import { pageSourceOfPath } from '../shared/x-routes';
import {
  SESSION_AUTH_KEY,
  SESSION_TEMPLATES_KEY,
  X_ACCESS_PERMISSION,
} from '../shared/x-access';
import {
  BATCH_ENGINE_KEY,
  FETCH_DATE_FROM_KEY,
  FETCH_DATE_TO_KEY,
  FETCH_MODE_KEY,
  LEGACY_AUTO_FAST_FLAG_KEY,
  LEGACY_GRAPHQL_FLAG_KEY,
  resolveStoredBatchEngine,
} from '../shared/storage-keys';
import type {
  BatchEngine,
  FetchMode,
  GraphqlBatchSource,
  GraphqlBatchProgress,
  GraphqlBatchReadyResponse,
  GraphqlBatchStartResponse,
  GraphqlBatchStatusResponse,
} from '../types/messages';
import {
  batchBar,
  batchBarFill,
  batchProgress,
  batchProgressActions,
  batchProgressCount,
  batchProgressText,
  batchProgressNote,
  batchRateLimit,
  batchRateLimitTitle,
  btnBatch,
  btnBatchCancel,
  btnBatchPause,
  btnFixStepPage,
  btnFixStepTweet,
  btnRateLimitDismiss,
  btnRateLimitResume,
  btnUseScroll,
  batchEngineField,
  batchEngineSelector,
  batchEngineCaption,
  batchEngineInfo,
  batchEngineInfoPanel,
  batchFormatSelect,
  batchOutputSelect,
  batchOptionsSummary,
  engineScroll,
  engineAutoFull,
  engineAutoFast,
  floodHint,
  floodFix,
  chkZip,
  chkIncludeReposts,
  saveLocalSelect,
  fetchDateRange,
  fetchDateFrom,
  fetchDateTo,
  fetchDateClear,
  fetchModeSelector,
  fetchRecent,
  fetchResume,
  fetchDateRangeButton,
  graphqlStepTweetHelp,
  graphqlChecklistTitle,
  graphqlSteps,
  graphqlStepPage,
  graphqlStepTweet,
} from './dom';

type StepState = 'ready' | 'missing' | 'active' | 'done' | 'pending';
function setStep(el: HTMLElement | undefined, state: StepState, tooltip = ''): void {
  if (!el) return;
  el.dataset.state = state;
  if (tooltip) el.setAttribute('data-tooltip', tooltip);
  else el.removeAttribute('data-tooltip');
}

const GRAPHQL_POLL_MS = 800;
const RELOAD_TIMEOUT_MS = 10_000;
const batchControls = document.querySelector('.batch-controls');

// Caption under the selector (and each segment's tooltip): scroll mode +
// quality for each engine.
const ENGINE_CAPTION: Record<BatchEngine, { key: string; text: string }> = {
  scroll: { key: 'engine_caption_scroll', text: 'You scroll and choose what loads. Saves full threads and articles.' },
  autoFull: { key: 'engine_caption_auto_full', text: 'No scrolling. Fetches posts with full threads and articles.' },
  autoFast: { key: 'engine_caption_auto_fast', text: 'No scrolling. Skips thread expansion for larger, faster exports. Articles and replies to others still expand.' },
};

// Caption under the fetch-mode segment, explaining the picked option.
const FETCH_MODE_CAPTION: Record<FetchMode, { key: string; text: string }> = {
  recent: { key: 'graphql_caption_recent', text: 'Scans the top of the feed — newly-added posts since your last run.' },
  resume: { key: 'graphql_caption_resume', text: 'Continues a deep backfill from where the last Resume run stopped.' },
  dateRange: { key: 'graphql_caption_daterange', text: "Only posts tweeted in the window below; scans deep without moving Resume's position." },
};
const t = (key: string, fallback: string): string => chrome.i18n.getMessage(key) || fallback;

// Segment labels, reused for the one-line summary that replaces both selectors
// while a run is active.
const ENGINE_LABEL: Record<BatchEngine, { key: string; text: string }> = {
  scroll: { key: 'engine_scroll', text: 'Scroll' },
  autoFull: { key: 'engine_auto_full', text: 'Auto Full' },
  autoFast: { key: 'engine_auto_fast', text: 'Auto Fast' },
};
const FETCH_MODE_LABEL: Record<FetchMode, { key: string; text: string }> = {
  recent: { key: 'fetch_mode_recent', text: 'Recent' },
  resume: { key: 'fetch_mode_resume', text: 'Resume' },
  dateRange: { key: 'fetch_mode_date_range', text: 'Date range' },
};

let batchEngine: BatchEngine = 'scroll';
let graphqlRunActive = false;
let inBatchMode = false;
// 'recent' (top), 'resume' (continue from saved cursor), or 'dateRange' (deep
// scan for a tweet-date window, without moving the resume cursor) — #83.
let fetchMode: FetchMode = 'recent';
// True while a Scroll (worker-tab) batch job is running/paused — reported by
// batch-ui. We lock the selector whenever EITHER session is active so the two
// can't overlap and the selector can never disagree with the running session.
let scrollJobActive = false;
let graphqlPreconditionsMissing = false;
let lastReadinessSource: GraphqlBatchSource = 'bookmarks';
let reloadingSource: GraphqlBatchSource | null = null;
let reloadResetTimer: ReturnType<typeof setTimeout> | undefined;
let pollTimer: ReturnType<typeof setInterval> | undefined;

function clearReloadingState(): void {
  reloadingSource = null;
  if (reloadResetTimer !== undefined) {
    clearTimeout(reloadResetTimer);
    reloadResetTimer = undefined;
  }
}

export function usesGraphqlEngine(): boolean {
  return batchEngine !== 'scroll';
}
export function isGraphqlRunActive(): boolean {
  return graphqlRunActive;
}
export function hasMissingGraphqlPreconditions(): boolean {
  return usesGraphqlEngine() && graphqlPreconditionsMissing;
}

export function selectScrollEngine(): void {
  selectEngine('scroll');
}

// Local media in Batch Markdown blocks Zip because hundreds of images/videos
// cannot fit through the base64 data: URL used to deliver the archive.
function isBatchZipUnavailable(): boolean {
  return saveLocalSelect?.value !== 'off' && (batchFormatSelect?.value || 'md') === 'md';
}

export function updateBatchOptionsSummary(): void {
  if (!batchOptionsSummary) return;
  const parts: string[] = [t(ENGINE_LABEL[batchEngine].key, ENGINE_LABEL[batchEngine].text)];
  if (usesGraphqlEngine()) {
    parts.push(t(FETCH_MODE_LABEL[fetchMode].key, FETCH_MODE_LABEL[fetchMode].text));
  }
  const fmt = batchFormatSelect?.value || 'md';
  parts.push(`.${fmt}`);
  const outVal = fmt === 'csv' ? 'combined' : (batchOutputSelect?.value || 'separate');
  const outLabel = outVal === 'combined'
    ? t('batch_out_combined', 'One for all')
    : outVal === 'both'
      ? t('batch_out_both', 'Both')
      : t('batch_out_separate', 'One per post');
  parts.push(outLabel);
  if (chkZip?.checked && !isBatchZipUnavailable() && outVal !== 'combined') parts.push('Zip');
  batchOptionsSummary.textContent = parts.join(' · ');
}

export const BATCH_ENGINE_CHANGED_EVENT = 'xclipper-batch-engine-changed';

// batch-ui listens for engine changes and completed GraphQL runs to re-evaluate
// the export button.
function notifyChanged(): void {
  window.dispatchEvent(new Event(BATCH_ENGINE_CHANGED_EVENT));
}

// Reconciles the batch view with the engine, fetch mode, and run state.
function applyBatchView(): void {
  // Neither engine nor fetch mode can change mid-run (the sessions must never
  // overlap); hide the engine/scope fields in the drawer while running.
  const running = scrollJobActive || graphqlRunActive;
  batchEngineField?.classList.toggle('hidden', !inBatchMode || running);
  // In Prototype A, an active GraphQL run replaces the CTA with the progress card
  // and never shows the setup checklist.
  if (graphqlRunActive) btnBatch.classList.add('hidden');
  const showExtras = usesGraphqlEngine() && inBatchMode;
  fetchModeSelector?.classList.toggle('hidden', !showExtras || running);
  fetchDateRange?.classList.toggle('hidden', !(showExtras && fetchMode === 'dateRange'));
  if (!showExtras || graphqlRunActive) {
    graphqlSteps?.classList.add('hidden');
    if (!showExtras) graphqlPreconditionsMissing = false;
  }
  updateBatchOptionsSummary();
  updateFloodHint();
}

// Auto Full/Auto Fast save every loaded post as its own file — thousands of downloads
// unless the user picked Combined output or enabled Zip (local media overrides
// Zip in Markdown batches). Shown below the engine and fetch-mode box; hidden
// mid-run, when it's too late to act on. Re-evaluated with the batch view here
// and on output/zip/format changes in settings-form. Its button applies the fix
// in place: Zip when available, otherwise Combined.
export function updateFloodHint(): void {
  const zipUnavailable = isBatchZipUnavailable();
  const zipOn = Boolean(chkZip?.checked) && !zipUnavailable;
  const running = scrollJobActive || graphqlRunActive;
  const show = inBatchMode && !running && batchEngine !== 'scroll' && batchOutputSelect.value !== 'combined' && !zipOn;
  floodHint?.classList.toggle('hidden', !show);
  floodFix.textContent = zipUnavailable
    ? t('flood_fix_combined', 'Use One for all')
    : t('flood_fix_zip', 'Turn on Zip');
}

// Apply + persist the chosen engine (no permission handling — see selectEngine).
function setBatchEngine(engine: BatchEngine): void {
  batchEngine = engine;
  engineScroll?.classList.toggle('active', engine === 'scroll');
  engineAutoFull?.classList.toggle('active', engine === 'autoFull');
  engineAutoFast?.classList.toggle('active', engine === 'autoFast');
  if (batchEngineCaption) batchEngineCaption.textContent = t(ENGINE_CAPTION[engine].key, ENGINE_CAPTION[engine].text);
  chrome.storage.local.set({ [BATCH_ENGINE_KEY]: engine });
  applyBatchView();
  notifyChanged();
}

// A user click on an engine segment. Scroll needs nothing; Auto Full/Auto Fast need the opt-in webRequest permission.
// request() must run synchronously in the click: Firefox rejects it from any
// async callback (e.g. after contains()). An already-granted request resolves
// true without a prompt, and a denial falls back to Scroll. The choice is saved
// first because Firefox's prompt can close the popup before the callback runs;
// the next open keeps it only if the permission was granted (see init).
function selectEngine(engine: BatchEngine): void {
  if (scrollJobActive || graphqlRunActive) return;
  if (engine === 'scroll') {
    setBatchEngine('scroll');
    return;
  }
  chrome.storage.local.set({ [BATCH_ENGINE_KEY]: engine });
  chrome.permissions.request(X_ACCESS_PERMISSION, (granted) => {
    void chrome.runtime.lastError; // swallow benign gesture/denial errors
    setBatchEngine(granted ? engine : 'scroll');
  });
}

function setFetchMode(fetch: FetchMode): void {
  fetchMode = fetch;
  fetchRecent?.classList.toggle('active', fetch === 'recent');
  fetchResume?.classList.toggle('active', fetch === 'resume');
  fetchDateRangeButton?.classList.toggle('active', fetch === 'dateRange');
  chrome.storage.local.set({ [FETCH_MODE_KEY]: fetch });
  applyBatchView(); // reveal/hide the date inputs for the new fetch
}

// The Page light only turns green once the source's own feed request is seen,
// and only that source's page fires it — reloading x.com/home never captures
// Bookmarks. So the label names the page to reload.
const PAGE_STEP: Record<GraphqlBatchSource, { key: string; text: string; hint: string }> = {
  bookmarks: { key: 'graphql_step_page_bookmarks', text: 'Reload bookmarks', hint: 'Open x.com/i/history and reload it so its feed request is captured' },
  likes: { key: 'graphql_step_page_likes', text: 'Reload likes', hint: 'Open x.com/i/history/likes and reload it so its feed request is captured' },
  profile: { key: 'graphql_step_page_profile', text: 'Reload profile', hint: 'Open the profile you are exporting and reload it so its feed request is captured' },
};

// Step lights when idle: show the actionable checklist card ONLY when at least
// one prerequisite is missing (clean ready state hides the card entirely).
// During a run, render() shows only the compact Fetching/Expanding strip.
const checklistHead = graphqlSteps?.querySelector<HTMLElement>('.checklist-head');
const SOURCE_OPEN_URLS: Record<GraphqlBatchSource, string> = {
  bookmarks: 'https://x.com/i/history',
  likes: 'https://x.com/i/history/likes',
  profile: 'https://x.com',
};

function setChecklistBadge(el: HTMLElement | undefined, state: StepState, badgeText: string): void {
  const dot = el?.querySelector<HTMLElement>('.graphql-step-dot');
  if (dot) dot.textContent = state === 'ready' ? '✓' : badgeText;
}

export async function updateGraphqlSteps(source: GraphqlBatchSource): Promise<void> {
  if (reloadingSource && reloadingSource !== source) clearReloadingState();
  lastReadinessSource = source;
  if (graphqlRunActive) return; // a run owns the steps (see render)
  const page = PAGE_STEP[source];
  const pageLabel = graphqlStepPage?.querySelector('.graphql-step-label');
  // Include reposts needs a second page. Name it on the light itself, so a red
  // light is not read as "reload the profile again" (#110).
  const wantReposts = source === 'profile' && chkIncludeReposts.checked;
  if (pageLabel) {
    pageLabel.textContent = wantReposts
      ? t('graphql_step_page_profile_reposts', 'Profile & reposts')
      : t(page.key, page.text);
  }
  let r: GraphqlBatchReadyResponse | undefined;
  try {
    r = (await chrome.runtime.sendMessage({ action: 'GRAPHQL_BATCH_READY', source })) as
      | GraphqlBatchReadyResponse
      | undefined;
  } catch {
    return;
  }
  // Ignore stale responses if the user switched tabs while this request was in flight.
  if (source !== lastReadinessSource || graphqlRunActive) return;
  // A failed handler sends { success: false, error }, not a readiness answer.
  // Keep the steps as they are rather than tell the user to reload the page.
  if (typeof r?.feed !== 'boolean') return;
  const repostsMissing = wantReposts && r.reposts === false;
  const pageReady = r.feed && !repostsMissing;
  if (pageReady && reloadingSource === source) clearReloadingState();
  const tweetReady = Boolean(r.tweetDetail);
  const missingCount = (pageReady ? 0 : 1) + (tweetReady ? 0 : 1);
  const wasMissing = graphqlPreconditionsMissing;
  graphqlPreconditionsMissing = missingCount > 0;

  let pageHint = page.hint;
  if (!r.feed && repostsMissing) {
    pageHint = t(
      'graphql_step_page_profile_and_reposts',
      'Reload this profile, then open its Reposts tab and reload that page too',
    );
  } else if (repostsMissing) {
    pageHint = t(
      'graphql_step_page_reposts',
      "Open the profile's Reposts tab and reload it so its feed request is captured",
    );
  }
  setStep(graphqlStepPage, pageReady ? 'ready' : 'missing', pageReady ? '' : pageHint);
  setChecklistBadge(graphqlStepPage, pageReady ? 'ready' : 'missing', '1');
  if (btnFixStepPage) {
    const isReloading = !pageReady && reloadingSource === source;
    btnFixStepPage.textContent = pageReady
      ? t('batch_step_ready', 'Ready')
      : isReloading
        ? t('batch_step_reloading', 'Reloading…')
        : t('batch_step_reload', 'Reload');
    btnFixStepPage.disabled = pageReady || isReloading;
  }

  setStep(graphqlStepTweet, tweetReady ? 'ready' : 'missing', tweetReady ? '' : t('batch_step_tweet_help', 'Open any single tweet on x.com once so threads and articles can be expanded.'));
  setChecklistBadge(graphqlStepTweet, tweetReady ? 'ready' : 'missing', '2');
  if (btnFixStepTweet) {
    btnFixStepTweet.textContent = tweetReady ? t('batch_step_ready', 'Ready') : t('batch_step_how', 'How?');
    btnFixStepTweet.disabled = tweetReady;
  }
  if (tweetReady) {
    graphqlStepTweetHelp?.classList.add('hidden');
    btnFixStepTweet?.setAttribute('aria-expanded', 'false');
  }

  if (graphqlChecklistTitle) {
    const engineName = t(ENGINE_LABEL[batchEngine].key, ENGINE_LABEL[batchEngine].text);
    graphqlChecklistTitle.textContent = missingCount === 1
      ? chrome.i18n.getMessage('batch_checklist_one', [engineName]) || `1 quick step to start ${engineName}`
      : chrome.i18n.getMessage('batch_checklist_two', [engineName]) || `2 quick steps to start ${engineName}`;
  }

  // Show checklist only when missing; keep calm ready state otherwise.
  checklistHead?.classList.remove('hidden');
  graphqlStepPage?.classList.remove('hidden');
  graphqlStepTweet?.classList.remove('hidden');
  graphqlSteps?.classList.toggle('hidden', missingCount === 0);

  if (wasMissing !== graphqlPreconditionsMissing) notifyChanged();
}

// Called by batch-ui as the Scroll job starts/stops.
export function setScrollJobActive(active: boolean): void {
  scrollJobActive = active;
  applyBatchView();
}

// Called by export-mode.ts when the Single/Batch tab flips: engine controls only
// make sense in Batch mode.
export function syncBatchEngineVisibility(single: boolean): void {
  inBatchMode = !single;
  applyBatchView();
}

export function initBatchEngineUi(): void {
  if (!batchEngineSelector) return;

  // Restore the saved engine, migrating legacy stored values and the old
  // two-flag GraphQL/Auto Fast state. Auto Full/Auto Fast only stick if the
  // webRequest permission is still granted (the user could have revoked it in
  // chrome://extensions).
  chrome.storage.local.get([BATCH_ENGINE_KEY, LEGACY_GRAPHQL_FLAG_KEY, LEGACY_AUTO_FAST_FLAG_KEY], (res) => {
    const engine = resolveStoredBatchEngine(res);
    if (engine === 'scroll') {
      setBatchEngine('scroll');
      return;
    }
    chrome.permissions.contains(X_ACCESS_PERMISSION, (granted) => setBatchEngine(granted ? engine : 'scroll'));
  });

  // Engine segments. selectEngine handles Auto Full/Auto Fast consent.
  engineScroll?.addEventListener('click', () => selectEngine('scroll'));
  engineAutoFull?.addEventListener('click', () => selectEngine('autoFull'));
  engineAutoFast?.addEventListener('click', () => selectEngine('autoFast'));

  // Persistent helper captions live beneath each track; keep tooltips matching.
  const tip = (b: HTMLElement | null, c: { key: string; text: string }): void => {
    if (b) b.dataset.tooltip = t(c.key, c.text);
  };
  tip(engineScroll, ENGINE_CAPTION.scroll);
  tip(engineAutoFull, ENGINE_CAPTION.autoFull);
  tip(engineAutoFast, ENGINE_CAPTION.autoFast);
  tip(fetchRecent, FETCH_MODE_CAPTION.recent);
  tip(fetchResume, FETCH_MODE_CAPTION.resume);
  tip(fetchDateRangeButton, FETCH_MODE_CAPTION.dateRange);
  batchEngineInfo?.addEventListener('click', () => {
    const open = batchEngineInfoPanel.classList.toggle('hidden') === false;
    batchEngineInfo.setAttribute('aria-expanded', String(open));
  });
  btnUseScroll?.addEventListener('click', () => selectEngine('scroll'));
  btnFixStepPage?.addEventListener('click', async () => {
    if (reloadingSource === lastReadinessSource) return;
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const url = tab?.url || '';
    const onX = hostMatches(url, 'x.com', 'www.x.com');
    let pageSource: ReturnType<typeof pageSourceOfPath> = null;
    if (onX) {
      try {
        pageSource = pageSourceOfPath(new URL(url).pathname);
      } catch {
        pageSource = null;
      }
    }
    const isTarget = pageSource?.source === lastReadinessSource;
    if (tab?.id && isTarget) {
      const targetSource = lastReadinessSource;
      reloadingSource = targetSource;
      btnFixStepPage.textContent = t('batch_step_reloading', 'Reloading…');
      btnFixStepPage.disabled = true;
      if (reloadResetTimer !== undefined) clearTimeout(reloadResetTimer);
      reloadResetTimer = setTimeout(() => {
        if (reloadingSource !== targetSource) return;
        clearReloadingState();
        void updateGraphqlSteps(lastReadinessSource);
      }, RELOAD_TIMEOUT_MS);
      try {
        await chrome.tabs.reload(tab.id);
      } catch {
        clearReloadingState();
        void updateGraphqlSteps(lastReadinessSource);
      }
    } else {
      const targetUrl = SOURCE_OPEN_URLS[lastReadinessSource];
      if (tab?.id && onX) await chrome.tabs.update(tab.id, { url: targetUrl });
      else await chrome.tabs.create({ url: targetUrl });
      window.close();
    }
  });
  // React immediately when x-graphql-client captures auth or a GraphQL template
  // instead of waiting for the next periodic poll tick.
  chrome.storage.onChanged?.addListener((changes, areaName) => {
    if (areaName !== 'session') return;
    if (!(SESSION_TEMPLATES_KEY in changes) && !(SESSION_AUTH_KEY in changes)) return;
    if (!usesGraphqlEngine() || !inBatchMode || graphqlRunActive) return;
    void updateGraphqlSteps(lastReadinessSource);
  });
  btnFixStepTweet?.addEventListener('click', () => {
    const open = graphqlStepTweetHelp.classList.toggle('hidden') === false;
    btnFixStepTweet.setAttribute('aria-expanded', String(open));
  });
  btnRateLimitResume?.addEventListener('click', () => {
    batchRateLimit?.classList.add('hidden');
    setFetchMode('resume');
    notifyChanged();
  });
  btnRateLimitDismiss?.addEventListener('click', () => {
    batchRateLimit?.classList.add('hidden');
  });

  // Date-range filter: restore, persist on change, and clear.
  chrome.storage.local.get([FETCH_DATE_FROM_KEY, FETCH_DATE_TO_KEY], (res) => {
    if (fetchDateFrom && typeof res[FETCH_DATE_FROM_KEY] === 'string') fetchDateFrom.value = res[FETCH_DATE_FROM_KEY];
    if (fetchDateTo && typeof res[FETCH_DATE_TO_KEY] === 'string') fetchDateTo.value = res[FETCH_DATE_TO_KEY];
  });
  fetchDateFrom?.addEventListener('change', () =>
    chrome.storage.local.set({ [FETCH_DATE_FROM_KEY]: fetchDateFrom.value })
  );
  fetchDateTo?.addEventListener('change', () =>
    chrome.storage.local.set({ [FETCH_DATE_TO_KEY]: fetchDateTo.value })
  );
  fetchDateClear?.addEventListener('click', () => {
    if (fetchDateFrom) fetchDateFrom.value = '';
    if (fetchDateTo) fetchDateTo.value = '';
    chrome.storage.local.set({ [FETCH_DATE_FROM_KEY]: '', [FETCH_DATE_TO_KEY]: '' });
  });

  // Recent | Resume | Date range fetch mode: restore, then toggle on click.
  chrome.storage.local.get(FETCH_MODE_KEY, (res) => {
    const saved = res[FETCH_MODE_KEY];
    setFetchMode(saved === 'resume' || saved === 'dateRange' ? saved : 'recent');
  });
  // The change event runs settings-form's own handler: persist, re-sync the
  // batch toggles, and re-evaluate (and so hide) this hint.
  floodFix.addEventListener('click', () => {
    if (isBatchZipUnavailable()) {
      batchOutputSelect.value = 'combined';
      batchOutputSelect.dispatchEvent(new Event('change'));
    } else {
      chkZip.checked = true;
      chkZip.dispatchEvent(new Event('change'));
    }
  });

  fetchRecent?.addEventListener('click', () => setFetchMode('recent'));
  fetchResume?.addEventListener('click', () => setFetchMode('resume'));
  fetchDateRangeButton?.addEventListener('click', () => setFetchMode('dateRange'));
}

// ─── GraphQL export run + progress polling ──────────────────────────────

export async function startGraphqlExport(
  source: GraphqlBatchSource,
  handle?: string
): Promise<void> {
  btnBatch.disabled = true;
  // The date window applies only in Date-range mode; swap if entered backwards.
  const dateMode = fetchMode === 'dateRange';
  let fromDate = dateMode ? fetchDateFrom?.value || undefined : undefined;
  let toDate = dateMode ? fetchDateTo?.value || undefined : undefined;
  if (fromDate && toDate && fromDate > toDate) [fromDate, toDate] = [toDate, fromDate];
  // Auto Full expands threads + articles (correctness over raw speed); Auto Fast trades
  // thread expansion for a much larger per-run item budget (#85).
  const resp = (await chrome.runtime.sendMessage({
    action: 'GRAPHQL_BATCH_START',
    source,
    ...(handle ? { handle } : {}),
    ...(fromDate ? { fromDate } : {}),
    ...(toDate ? { toDate } : {}),
    expandThreads: batchEngine !== 'autoFast',
    paginate: fetchMode,
  })) as GraphqlBatchStartResponse | undefined;
  if (!resp?.success) {
    btnBatch.disabled = false;
    btnBatch.classList.remove('hidden');
    showProgressError(resp?.error || t('batch_auto_start_failed', 'Could not start Auto Full/Auto Fast export.'));
    return;
  }
  graphqlRunActive = true;
  applyBatchView();
  startPolling();
}

export async function cancelGraphqlRun(): Promise<void> {
  try {
    await chrome.runtime.sendMessage({ action: 'GRAPHQL_BATCH_CANCEL' });
  } catch {
    // background unreachable — the next poll reflects reality
  }
}

function showProgressError(text: string): void {
  batchProgress.classList.remove('hidden');
  batchProgress.classList.add('is-error');
  batchProgress.setAttribute('role', 'alert');
  batchProgressText.textContent = text;
  batchProgressCount.classList.add('hidden');
  batchBar.classList.add('hidden');
  batchBar.classList.remove('indeterminate');
  batchProgressActions.classList.add('hidden');
}

function stopPolling(): void {
  if (pollTimer !== undefined) {
    clearInterval(pollTimer);
    pollTimer = undefined;
  }
}

function startPolling(): void {
  stopPolling();
  void poll();
  pollTimer = setInterval(() => void poll(), GRAPHQL_POLL_MS);
}

async function poll(): Promise<void> {
  let progress: GraphqlBatchProgress | undefined;
  try {
    const resp = (await chrome.runtime.sendMessage({
      action: 'GRAPHQL_BATCH_STATUS',
    })) as GraphqlBatchStatusResponse | undefined;
    progress = resp?.progress;
  } catch {
    return;
  }
  if (!progress) return;
  render(progress);
  if (progress.status !== 'running') {
    stopPolling();
    graphqlRunActive = false;
    applyBatchView(); // unfold the selectors now the run is done
    notifyChanged(); // batch-ui re-enables the export button
  }
}

// Whose/which GraphQL export — shown so progress stays meaningful after navigating.
function graphqlRunSourceLabel(p: GraphqlBatchProgress): string {
  if (p.source === 'profile' && p.handle) return `@${p.handle}`;
  if (p.source === 'bookmarks') return t('batch_tab_bookmarks', 'Bookmarks');
  if (p.source === 'likes') return t('batch_tab_likes', 'Likes');
  return '';
}

function render(p: GraphqlBatchProgress): void {
  const running = p.status === 'running';
  const showRateLimit = !running && Boolean(p.rateLimited);
  batchRateLimit?.classList.toggle('hidden', !showRateLimit);
  if (showRateLimit && batchRateLimitTitle) {
    batchRateLimitTitle.textContent =
      chrome.i18n.getMessage('batch_rate_limit_title', [String(p.exported)]) ||
      `Paused by X rate limit — ${p.exported} exported`;
  }

  btnBatch.classList.toggle('hidden', running);
  graphqlSteps?.classList.add('hidden');
  batchProgress.classList.toggle('is-error', p.status === 'error');
  batchProgress.setAttribute('role', p.status === 'error' ? 'alert' : 'status');

  const who = graphqlRunSourceLabel(p);
  const prefix = who ? `${who} · ` : '';
  const skippedWord = t('batch_skipped', 'skipped');
  const exportedWord = t('batch_exported', 'exported');

  if (running) {
    batchProgress.classList.remove('hidden');
    batchProgressText.textContent = `${prefix}${p.phase}`;
    batchProgressCount.textContent = p.total > 0
      ? `${p.done.toLocaleString()} / ${p.total.toLocaleString()}`
      : `${p.done.toLocaleString()}${p.skipped ? ` · ${p.skipped.toLocaleString()} ${skippedWord}` : ''}`;
    batchProgressCount.classList.remove('hidden');
    batchBar.classList.remove('hidden');
    if (p.total > 0) {
      batchBar.classList.remove('indeterminate');
      batchBarFill.style.transform = `scaleX(${Math.min(1, p.done / p.total).toFixed(4)})`;
    } else {
      batchBar.classList.add('indeterminate');
      batchBarFill.style.transform = '';
    }
    batchProgressActions.classList.remove('hidden');
    batchProgressNote.textContent = t('batch_stopping_keeps', 'Stopping keeps saved files.');
    batchControls?.classList.remove('hidden');
    btnBatchPause.classList.add('hidden'); // Auto Full/Auto Fast have no pause
    btnBatchCancel.classList.remove('hidden');
  } else if (showRateLimit) {
    batchProgress.classList.add('hidden');
  } else if (p.status === 'done' || p.status === 'cancelled') {
    batchProgress.classList.remove('hidden');
    const label = p.status === 'cancelled' ? t('batch_cancelled', 'Cancelled') : t('batch_done', 'Done');
    const skipped = p.skipped ? ` · ${p.skipped.toLocaleString()} ${skippedWord}` : '';
    batchProgressText.textContent = `${prefix}${label} — ${p.exported.toLocaleString()} ${exportedWord}${skipped}`;
    batchProgressCount.classList.add('hidden');
    batchBar.classList.add('hidden');
    batchBar.classList.remove('indeterminate');
    batchProgressActions.classList.add('hidden');
  } else if (p.status === 'error') {
    showProgressError(p.error || t('batch_auto_failed', 'Auto Full/Auto Fast export failed'));
  }
}

// On popup (re)open, resume showing a GraphQL run that's still going in the
// background — the popup is a fresh page, so its state was lost. Returns the
// running job's source if a run is in progress (caller forces Batch mode on
// that source so its progress is visible).
export async function resumeGraphqlRunIfActive(): Promise<{
  active: boolean;
  source?: GraphqlBatchSource;
}> {
  let p: GraphqlBatchProgress | undefined;
  try {
    const resp = (await chrome.runtime.sendMessage({
      action: 'GRAPHQL_BATCH_STATUS',
    })) as GraphqlBatchStatusResponse | undefined;
    p = resp?.progress;
  } catch {
    return { active: false };
  }
  if (p?.status !== 'running') return { active: false };
  graphqlRunActive = true;
  applyBatchView();
  startPolling();
  return { active: true, source: p.source };
}
