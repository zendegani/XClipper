// Batch Export view controller: owns Source tabs (3 primary + 2 Scroll-only),
// Batch Readiness Strip, task-first Fetch mode, collapsible 2x2 Batch Options
// (Batch engine, Format, Files, Save locally, Include reposts visibility),
// pre-permission consent cards, GraphQL setup checklist, recovery/flood notices,
// one unified progress card renderer, and one active-run poller covering both
// Scroll and GraphQL runs.

import { hostMatches } from '../shared/media';
import {
  DEFAULT_SETTINGS,
  loadSettings,
  type BatchFormat,
  type BatchOutput,
  type Settings,
} from '../shared/settings';
import {
  countExported,
  filterScrollCatchUpUrls,
  isLedgerSource,
  loadExported,
  resetSourceHistory,
  type LedgerSource,
} from '../shared/export-ledger';
import {
  BATCH_ENGINE_KEY,
  FETCH_DATE_FROM_KEY,
  FETCH_DATE_TO_KEY,
  FETCH_MODE_KEY,
  LEGACY_AUTO_FAST_FLAG_KEY,
  LEGACY_GRAPHQL_FLAG_KEY,
  resolveStoredBatchEngine,
} from '../shared/storage-keys';
import { SESSION_AUTH_KEY, SESSION_TEMPLATES_KEY } from '../shared/x-access';
import { pageFromUrl, statusIdOf, X_SOURCE_URLS } from '../shared/x-routes';
import type {
  BatchEngine,
  BatchSource,
  FetchMode,
  GraphqlActivePhase,
  GraphqlBatchPhase,
  GraphqlBatchProgress,
  GraphqlBatchReadyResponse,
  GraphqlBatchSource,
  GraphqlBatchStartResponse,
  GraphqlBatchStatusResponse,
  HarvestResponse,
  ScrollBatchStartResponse,
  ScrollBatchStatusResponse,
} from '../types/messages';
import {
  deriveBatchViewModel,
  type BatchViewModel,
  type BatchViewState,
  type CtaTooltipKind,
  type ScrollJobSnapshot,
} from './batch-view-model';
import type { PopupDom } from './dom';
import { loadSavedExportMode, resolveInitialPopupRoute } from './export-mode';
import { t } from './i18n';
import { parseSaveLocal, saveLocalFromSettings, type SaveLocal } from './settings-form';
import { SURFACE_PRIORITY, type SurfaceStack } from './surfaces';
import type { XAccess } from './x-access';

type HarvestResult = HarvestResponse & { unreachable?: boolean };
type StepState = 'ready' | 'missing' | 'active' | 'done' | 'pending';

type ProgressCardView =
  | { kind: 'hidden' }
  | { kind: 'message'; text: string; isError?: boolean }
  | {
      kind: 'active';
      text: string;
      countText: string;
      ratio: number | null;
      paused: boolean;
      canPause: boolean;
    };

const RUN_POLL_MS = 800;
const COUNT_POLL_MS = 1000;
const RELOAD_TIMEOUT_MS = 10_000;
const LAST_TAB_KEY = 'batchTab';

const PRIMARY_TABS: readonly LedgerSource[] = ['bookmarks', 'likes', 'profile'];
const ALL_SOURCES: readonly BatchSource[] = [
  'bookmarks',
  'likes',
  'profile',
  'timeline',
  'selection',
];

const ENGINE_LABEL: Record<BatchEngine, { key: string; text: string }> = {
  scroll: { key: 'engine_scroll', text: 'Scroll' },
  autoFull: { key: 'engine_auto_full', text: 'Auto Full' },
  autoFast: { key: 'engine_auto_fast', text: 'Auto Fast' },
};

const FETCH_MODE_CAPTION: Record<FetchMode, { key: string; text: string }> = {
  recent: {
    key: 'graphql_caption_recent',
    text: 'Exports newest posts down to the first one already in your Export ledger.',
  },
  resume: {
    key: 'graphql_caption_resume',
    text: 'Continues exporting older posts from where your last Backfill stopped.',
  },
  dateRange: {
    key: 'graphql_caption_daterange',
    text: 'Exports posts from the date window below without changing your Backfill position.',
  },
};

const SCROLL_FETCH_CAPTION = {
  key: 'batch_scroll_catchup_caption',
  text: 'Exports loaded posts down to your Export ledger. Pick Auto Full or Auto Fast in Options for Backfill or Date range.',
};

const SCROLL_FETCH_HINT = {
  key: 'fetch_mode_scroll_hint',
  text: 'Requires Auto Full or Auto Fast. Click to open Options.',
};

const PAGE_STEP: Record<GraphqlBatchSource, { key: string; text: string; hint: string }> = {
  bookmarks: {
    key: 'graphql_step_page_bookmarks',
    text: 'Reload Bookmarks tab',
    hint: 'Open x.com/i/history and reload it so its feed is captured',
  },
  likes: {
    key: 'graphql_step_page_likes',
    text: 'Reload Likes tab',
    hint: 'Open x.com/i/history/likes and reload it so its feed is captured',
  },
  profile: {
    key: 'graphql_step_page_profile',
    text: 'Reload Profile tab',
    hint: 'Open the profile you are exporting and reload it so its feed is captured',
  },
};

const GRAPHQL_PHASE_I18N: Record<GraphqlActivePhase, string> = {
  'Fetching posts…': 'batch_phase_fetching',
  'Fetching posts & reposts…': 'batch_phase_fetching_reposts',
  'Expanding earlier items…': 'batch_phase_expanding_earlier',
  'Expanding threads & articles…': 'batch_phase_expanding_threads',
  'Expanding articles & replies…': 'batch_phase_expanding_articles',
  'Writing files…': 'batch_phase_writing',
};

const CTA_TOOLTIP_COPY: Record<CtaTooltipKind, [string, string]> = {
  running: ['batch_running', 'A batch job is already running.'],
  graphqlBookmarks: [
    'btn_batch_graphql_hint',
    'Fetch your Bookmarks directly through your X session — no scrolling needed.',
  ],
  graphqlLikes: [
    'btn_batch_graphql_likes_hint',
    'Fetch your Likes directly through your X session — no scrolling needed.',
  ],
  graphqlProfile: [
    'btn_batch_graphql_profile_hint',
    'Fetch this profile’s own posts through your X session. Reposts are skipped.',
  ],
  graphqlProfileReposts: [
    'btn_batch_graphql_profile_reposts_hint',
    'Fetch this profile’s posts and Reposts tab through your X session. Open the Reposts tab once so its feed is captured.',
  ],
  select: [
    'btn_batch_select_hint',
    'Pick individual tweets on the current page with checkboxes, then export the selection.',
  ],
  openX: ['btn_batch_open_x', 'Open x.com to run a batch export.'],
  reload: ['error_reload', 'Reload the page and try again.'],
  openBookmarks: [
    'btn_batch_open_bookmarks',
    'Open your Bookmarks page, then scroll to load posts and export.',
  ],
  openProfile: [
    'btn_batch_open_profile',
    'Open a profile page on x.com to export its posts. Reposts are skipped.',
  ],
  openLikes: [
    'btn_batch_open_likes',
    'Open your Likes page on x.com to export the posts you have liked.',
  ],
  openTimeline: [
    'btn_batch_open_timeline',
    'Open your home timeline, then scroll to load posts and export.',
  ],
  addToQueue: ['btn_batch_add_hint', 'Add the newly-loaded posts to the running batch queue.'],
  scrollBookmarks: [
    'btn_batch_hint',
    'Export every bookmark loaded on this page. Scroll to load more.',
  ],
  scrollLikes: [
    'btn_batch_likes_hint',
    'Export every liked post loaded on this page. Scroll your Likes page to load more.',
  ],
  scrollProfile: [
    'btn_batch_profile_hint',
    'Export this profile’s own posts loaded on this page. Reposts are skipped; scroll to load more.',
  ],
  scrollProfileReposts: [
    'btn_batch_profile_reposts_hint',
    'Export this profile’s posts, including the Reposts tab when loaded. Scroll to load more.',
  ],
  scrollTimeline: [
    'btn_batch_timeline_hint',
    'Export every post loaded in your home timeline. Scroll to load more.',
  ],
};

function setStep(el: HTMLElement | undefined, state: StepState, tooltip = ''): void {
  if (!el) return;
  el.dataset.state = state;
  if (tooltip) el.setAttribute('data-tooltip', tooltip);
  else el.removeAttribute('data-tooltip');
}

function setChecklistBadge(el: HTMLElement | undefined, state: StepState, badgeText: string): void {
  const dot = el?.querySelector<HTMLElement>('.graphql-step-dot');
  if (dot) dot.textContent = state === 'ready' ? '✓' : badgeText;
}

function sourceLabel(src: BatchSource): string {
  if (src === 'bookmarks') return t('batch_tab_bookmarks', 'Bookmarks');
  if (src === 'likes') return t('batch_tab_likes', 'Likes');
  if (src === 'profile') return t('batch_tab_profile', 'Profile');
  if (src === 'timeline') return t('batch_tab_timeline', 'Timeline');
  return t('batch_tab_selection', 'Selection');
}

function jobWho(job: ScrollJobSnapshot): string {
  if (job.origin === 'profile' && job.handle) return `@${job.handle}`;
  if (job.origin) return sourceLabel(job.origin);
  return '';
}

function graphqlRunSourceLabel(p: GraphqlBatchProgress): string {
  if (p.source === 'profile' && p.handle) return `@${p.handle}`;
  return p.source ? sourceLabel(p.source) : '';
}

function localizeGraphqlPhase(phase: GraphqlBatchPhase): string {
  const trimmed = phase.trim();
  if (!trimmed) return '';
  const key = Object.hasOwn(GRAPHQL_PHASE_I18N, trimmed)
    ? GRAPHQL_PHASE_I18N[trimmed as GraphqlActivePhase]
    : undefined;
  return key ? t(key, trimmed) : trimmed;
}

function emptyHarvest(): BatchViewState['harvest'] {
  return {
    source: null,
    handle: undefined,
    loadedCount: 0,
    freshCount: 0,
    skippedCount: 0,
    unreachable: false,
  };
}

export interface BatchViewDeps {
  xAccess: XAccess;
  surfaces: SurfaceStack;
  applyInitialExportMode: (single: boolean) => void;
  onBatchFormatChange: (format: BatchFormat) => void;
  onBatchOutputChange: (output: BatchOutput) => void;
  onBatchZipChange: (enabled: boolean) => void;
  onSaveLocalChange: (value: SaveLocal) => void;
}

export function createBatchView(dom: PopupDom, deps: BatchViewDeps, signal: AbortSignal) {
  const {
    doc,
    batchBar,
    batchBarFill,
    batchControls,
    batchCsvLockNote,
    batchEngineSelect,
    batchExhausted,
    batchExhaustedBody,
    batchExhaustedTitle,
    batchFormatSelect,
    batchMediaMdNote,
    batchMediaPermissionCard,
    batchOneOffNote,
    batchOptionsSummary,
    batchOptsBody,
    batchOptsBox,
    batchOptsTrigger,
    batchOutputSelect,
    batchPermissionCard,
    batchProgress,
    batchProgressActions,
    batchProgressCount,
    batchProgressNote,
    batchProgressText,
    batchRateLimit,
    batchRateLimitTitle,
    batchReadinessCount,
    batchReadinessPill,
    batchReadinessStatus,
    batchRepostsRow,
    batchZipNote,
    batchZipRow,
    batchResetConfirm,
    batchResetConfirmText,
    batchTabs,
    batchTaskBox,
    btnBatch,
    btnBatchCancel,
    btnBatchLabel,
    btnBatchMediaAllow,
    btnBatchMediaCancel,
    btnBatchPause,
    btnBatchReset,
    btnBatchResetCancel,
    btnBatchResetConfirm,
    btnBatchResetQueue,
    btnExhaustedDismiss,
    btnFixStepPage,
    btnFixStepTweet,
    btnPermissionAllow,
    btnPermissionScroll,
    btnRateLimitDismiss,
    btnUseScroll,
    chkZip,
    fetchDateClear,
    fetchDateFrom,
    fetchDateRange,
    fetchDateRangeButton,
    fetchDateTo,
    fetchModeCaption,
    fetchRecent,
    fetchResume,
    floodFix,
    floodHint,
    graphqlChecklistTitle,
    graphqlStepPage,
    graphqlSteps,
    graphqlStepTweet,
    graphqlStepTweetHelp,
    saveLocalField,
    saveLocalSelect,
    tabBatchBookmarks,
    tabBatchLikes,
    tabBatchProfile,
    tabBatchSelection,
    tabBatchTimeline,
  } = dom;

  const {
    xAccess,
    surfaces,
    applyInitialExportMode,
    onBatchFormatChange,
    onBatchOutputChange,
    onBatchZipChange,
    onSaveLocalChange,
  } = deps;

  const PRIMARY_TAB_BUTTONS: Record<LedgerSource, HTMLButtonElement> = {
    bookmarks: tabBatchBookmarks,
    likes: tabBatchLikes,
    profile: tabBatchProfile,
  };
  const SCROLL_PILL_BUTTONS: Record<'timeline' | 'selection', HTMLButtonElement> = {
    timeline: tabBatchTimeline,
    selection: tabBatchSelection,
  };

  // Single authoritative state model for Batch view-model derivation.
  const state: BatchViewState = {
    inBatchMode: false,
    activeSource: 'bookmarks',
    preferredEngine: 'scroll',
    pendingConsentEngine: null,
    fetchMode: 'recent',
    batchFormat: DEFAULT_SETTINGS.batchFormat,
    batchOutput: DEFAULT_SETTINGS.batchOutput,
    batchZip: DEFAULT_SETTINGS.batchZip,
    saveLocal: saveLocalFromSettings(DEFAULT_SETTINGS),
    includeReposts: DEFAULT_SETTINGS.includeReposts,
    graphqlPreconditionsMissing: false,
    pageIsX: false,
    pageHandle: undefined,
    scrollJobActive: false,
    lastScrollJob: undefined,
    graphqlRunActive: false,
    lastGraphqlProgress: undefined,
    activeExportedCount: 0,
    runningSourceExportedCount: undefined,
    harvest: emptyHarvest(),
    resetQueueInFlight: false,
  };

  let latestViewModel: BatchViewModel = deriveBatchViewModel(state);
  let wasRunning = false;
  let lastPrimaryTab: LedgerSource = 'bookmarks';
  const exportedCountBySource: Partial<Record<LedgerSource, number>> = {};
  const preconditionsMissingBySource: Partial<Record<GraphqlBatchSource, boolean>> = {};
  let graphqlStepsRenderedSource: GraphqlBatchSource | null = null;
  let optionsOpen = false;
  let lastReadinessSource: GraphqlBatchSource = 'bookmarks';
  let reloadingSource: GraphqlBatchSource | null = null;
  let reloadResetTimer: ReturnType<typeof setTimeout> | undefined;
  let runPollTimer: ReturnType<typeof setInterval> | undefined;
  let countPollTimer: ReturnType<typeof setInterval> | undefined;
  let pointerUpTimer: ReturnType<typeof setTimeout> | undefined;
  let pageTabId: number | undefined;
  let refreshIdleGen = 0;
  let pauseInFlight = false;
  let cancelInFlight = false;

  function clearReloadingState(): void {
    reloadingSource = null;
    if (reloadResetTimer !== undefined) {
      clearTimeout(reloadResetTimer);
      reloadResetTimer = undefined;
    }
  }

  function stopRunPolling(): void {
    if (runPollTimer !== undefined) {
      clearInterval(runPollTimer);
      runPollTimer = undefined;
    }
  }

  function stopCountPolling(): void {
    if (countPollTimer !== undefined) {
      clearInterval(countPollTimer);
      countPollTimer = undefined;
    }
  }

  function clearPointerUpTimer(): void {
    if (pointerUpTimer !== undefined) {
      clearTimeout(pointerUpTimer);
      pointerUpTimer = undefined;
    }
  }

  const onSessionStorageChanged = (
    changes: { [key: string]: chrome.storage.StorageChange },
    areaName: string
  ): void => {
    if (signal.aborted || areaName !== 'session') return;
    if (!(SESSION_TEMPLATES_KEY in changes) && !(SESSION_AUTH_KEY in changes)) return;
    const vm = deriveBatchViewModel(state);
    if (!vm.usesGraphql || !state.inBatchMode || state.graphqlRunActive) return;
    void updateGraphqlSteps(lastReadinessSource);
  };

  signal.addEventListener(
    'abort',
    () => {
      stopRunPolling();
      stopCountPolling();
      clearReloadingState();
      clearPointerUpTimer();
      chrome.storage.onChanged?.removeListener?.(onSessionStorageChanged);
    },
    { once: true }
  );

  // ─── Unified Progress Card renderer ─────────────────────────────────

  function renderProgressCard(view: ProgressCardView): void {
    if (view.kind === 'hidden') {
      batchProgress.classList.add('hidden');
      return;
    }

    batchProgress.classList.remove('hidden');
    if (view.kind === 'message') {
      const isError = Boolean(view.isError);
      batchProgress.classList.toggle('is-error', isError);
      batchProgress.setAttribute('role', isError ? 'alert' : 'status');
      batchProgressText.textContent = view.text;
      batchProgressCount.classList.add('hidden');
      batchBar.classList.add('hidden');
      batchBar.classList.remove('indeterminate', 'is-paused');
      batchBarFill.classList.remove('is-paused');
      batchProgressActions.classList.add('hidden');
      return;
    }

    batchProgress.classList.remove('is-error');
    batchProgress.setAttribute('role', 'status');
    batchProgressText.textContent = view.text;
    batchProgressCount.textContent = view.countText;
    batchProgressCount.classList.remove('hidden');
    batchBar.classList.remove('hidden');
    batchBar.classList.toggle('is-paused', view.paused);
    batchBarFill.classList.toggle('is-paused', view.paused);

    if (view.ratio !== null) {
      batchBar.classList.remove('indeterminate');
      batchBar.setAttribute('aria-valuenow', String(Math.round(view.ratio * 100)));
      batchBarFill.style.transform = `scaleX(${view.ratio.toFixed(4)})`;
    } else {
      batchBar.classList.add('indeterminate');
      batchBar.removeAttribute('aria-valuenow');
      batchBarFill.style.transform = '';
    }

    batchProgressActions.classList.remove('hidden');
    batchProgressNote.textContent = t('batch_stopping_keeps', 'Stopping keeps saved files.');
    batchControls?.classList.remove('hidden');
    btnBatchPause.classList.toggle('hidden', !view.canPause);
    if (view.canPause) {
      btnBatchPause.textContent = view.paused
        ? t('batch_resume', 'Resume')
        : t('batch_pause', 'Pause');
    }
    btnBatchCancel.classList.remove('hidden');
  }

  // ─── Pure view-model DOM projection ─────────────────────────────────

  function taskCtaLabel(source: LedgerSource, mode: FetchMode, handle?: string): string {
    const target = source === 'profile' && handle ? `@${handle}` : sourceLabel(source);
    if (mode === 'resume') {
      return t('btn_batch_cta_backfill', 'Backfill $1', [target]);
    }
    if (mode === 'dateRange') {
      return t('btn_batch_cta_daterange', 'Export $1 range', [target]);
    }
    return t('btn_batch_cta_catchup', 'Catch up $1', [target]);
  }

  function formatReadinessState(kind: BatchViewModel['readiness']['stateKind']): string {
    switch (kind) {
      case 'running':
        return t('batch_state_running', 'Running');
      case 'paused':
        return t('batch_paused', 'Paused');
      case 'rateLimit':
        return t('batch_state_rate_limit', 'Rate limit');
      case 'complete':
        return t('batch_state_complete', 'Complete');
      case 'backfill':
        return t('fetch_mode_resume', 'Backfill');
      case 'dateRange':
        return t('fetch_mode_date_range', 'Date range');
      case 'catchUp':
        return t('fetch_mode_recent', 'Catch-up');
      case 'scroll':
        return t('engine_scroll', 'Scroll');
    }
  }

  function formatCtaLabel(vm: BatchViewModel): string {
    const { cta, effectiveFetchMode } = vm;
    let base: string;
    switch (cta.labelKind) {
      case 'completeSteps':
        base = t('batch_complete_steps', 'Complete steps above to export');
        break;
      case 'select':
        base = t('btn_batch_select', 'Select tweets…');
        break;
      case 'timeline':
        base = t('btn_batch_timeline', 'Export Timeline');
        break;
      case 'goBookmarks':
        base = t('btn_batch_go_bookmarks', 'Open Bookmarks');
        break;
      case 'goLikes':
        base = t('btn_batch_go_likes', 'Open Likes');
        break;
      case 'goTimeline':
        base = t('btn_batch_go_timeline', 'Open Timeline');
        break;
      case 'addToQueue':
        base = t('btn_batch_add', 'Add to queue');
        break;
      case 'task':
        base = isLedgerSource(cta.targetSource)
          ? taskCtaLabel(cta.targetSource, effectiveFetchMode, cta.targetHandle)
          : t('btn_batch_timeline', 'Export Timeline');
        break;
    }

    if (!cta.countSuffix) return base;
    return cta.countSuffix.isNew
      ? `${base} (${cta.countSuffix.count} ${t('batch_new', 'new')})`
      : `${base} (${cta.countSuffix.count})`;
  }

  function renderBatchUi(): BatchViewModel {
    const vm = deriveBatchViewModel(state);
    latestViewModel = vm;

    if (vm.running && !wasRunning) {
      surfaces.dismissScope('batch', false);
    }
    wasRunning = vm.running;

    // ─── Readiness strip ───
    const { readiness } = vm;
    batchReadinessStatus.textContent = `${sourceLabel(readiness.displaySource)} · ${formatReadinessState(readiness.stateKind)}`;
    batchReadinessPill.classList.toggle('is-run', readiness.pillTone === 'run');
    batchReadinessPill.classList.toggle('is-warn', readiness.pillTone === 'warn');

    const countStr = readiness.count.toLocaleString();
    batchReadinessCount.textContent =
      readiness.countKind === 'archived'
        ? t('batch_archived_count', '$1 archived', [countStr])
        : t('batch_loaded_count', '$1 loaded on page', [countStr]);

    btnBatchReset.classList.toggle('hidden', !readiness.showResetLedger);
    btnBatchReset.disabled = readiness.resetLedgerDisabled;
    if (!readiness.showResetLedger) {
      batchResetConfirm.classList.add('hidden');
    }

    btnBatchResetQueue.classList.toggle('hidden', !readiness.showResetQueue);
    btnBatchResetQueue.disabled = readiness.resetQueueDisabled;

    // ─── Fetch mode controls ───
    const { fetchControls } = vm;
    batchTaskBox?.classList.toggle('hidden', !fetchControls.showTaskBox);
    batchOneOffNote?.classList.toggle('hidden', !fetchControls.showOneOffNote);
    if (fetchControls.showTaskBox) {
      const scrollHint = t(SCROLL_FETCH_HINT.key, SCROLL_FETCH_HINT.text);
      const applyFetchBtn = (
        btn: HTMLButtonElement | null,
        model: BatchViewModel['fetchControls']['recent']
      ): void => {
        if (!btn) return;
        btn.classList.toggle('active', model.active);
        btn.setAttribute('aria-pressed', String(model.active));
        btn.disabled = model.disabled;
        if (model.scrollLocked) {
          btn.setAttribute('aria-disabled', 'true');
          btn.setAttribute('aria-describedby', 'fetch-mode-caption');
          btn.setAttribute('data-tooltip', scrollHint);
        } else {
          btn.removeAttribute('aria-disabled');
          btn.removeAttribute('aria-describedby');
          btn.removeAttribute('data-tooltip');
        }
      };
      applyFetchBtn(fetchRecent, fetchControls.recent);
      applyFetchBtn(fetchResume, fetchControls.resume);
      applyFetchBtn(fetchDateRangeButton, fetchControls.dateRange);

      if (fetchModeCaption) {
        fetchModeCaption.textContent =
          fetchControls.captionKind === 'scroll'
            ? t(SCROLL_FETCH_CAPTION.key, SCROLL_FETCH_CAPTION.text)
            : t(
                FETCH_MODE_CAPTION[fetchControls.captionKind].key,
                FETCH_MODE_CAPTION[fetchControls.captionKind].text
              );
      }
      fetchDateRange?.classList.toggle('hidden', !fetchControls.showDateRange);
      if (fetchDateFrom) fetchDateFrom.disabled = fetchControls.dateInputsDisabled;
      if (fetchDateTo) fetchDateTo.disabled = fetchControls.dateInputsDisabled;
      if (fetchDateClear) fetchDateClear.disabled = fetchControls.dateInputsDisabled;
    }

    // ─── Batch Options controls & collapsed summary ───
    const { options } = vm;
    if (batchEngineSelect) {
      batchEngineSelect.value = options.engineSelectValue;
      batchEngineSelect.disabled = options.engineSelectDisabled;
    }
    if (batchOutputSelect) {
      if (options.csvLocked) batchOutputSelect.value = 'combined';
      batchOutputSelect.disabled = options.csvLocked;
    }
    if (saveLocalSelect) {
      saveLocalSelect.disabled = options.saveLocalDisabled;
    }
    saveLocalField?.classList.toggle('disabled', options.saveLocalDisabled);
    batchCsvLockNote?.classList.toggle('hidden', !options.showCsvLockNote);
    batchMediaMdNote?.classList.toggle('hidden', !options.showMediaMdNote);
    if (options.saveLocalDisabled) batchMediaPermissionCard?.classList.add('hidden');
    if (chkZip) {
      chkZip.checked = options.zipChecked;
      chkZip.disabled = options.zipDisabled;
      if (options.zipDisabledReason) {
        chkZip.setAttribute('aria-describedby', 'batch-zip-note');
      } else {
        chkZip.removeAttribute('aria-describedby');
      }
    }
    batchZipRow?.classList.toggle('disabled', options.zipDisabled);
    if (batchZipNote) {
      if (options.zipDisabledReason === 'media') {
        batchZipNote.textContent = t(
          'batch_zip_media_note',
          'Zip isn’t available when saving local media in Batch.'
        );
        batchZipNote.classList.remove('hidden');
      } else if (options.zipDisabledReason === 'combined') {
        batchZipNote.textContent = t(
          'batch_zip_combined_note',
          'Zip isn’t needed when Files is One for all.'
        );
        batchZipNote.classList.remove('hidden');
      } else {
        batchZipNote.classList.add('hidden');
      }
    }
    batchRepostsRow.classList.toggle('hidden', !options.showRepostsRow);

    if (batchOptionsSummary) {
      const engineLabel = t(
        ENGINE_LABEL[options.summaryEngine].key,
        ENGINE_LABEL[options.summaryEngine].text
      );
      const mediaLabel =
        options.summarySaveLocal === 'media'
          ? t('opt_save_local_media', 'Media')
          : options.summarySaveLocal === 'images'
            ? t('opt_save_local_images', 'Images')
            : t('opt_save_local_off', 'Off');
      const summaryParts = [engineLabel, `.${options.summaryFormat}`, mediaLabel];
      if (options.summaryZipActive) {
        summaryParts.push(t('batch_options_summary_zip', 'Zip'));
      }
      const summaryText = summaryParts.join(' · ');
      batchOptionsSummary.textContent = summaryText;
      batchOptionsSummary.title = summaryText;
    }

    // ─── Notices & flood hint ───
    const { notices } = vm;
    batchPermissionCard?.classList.toggle('hidden', !notices.showEngineConsent);
    graphqlSteps?.classList.toggle('hidden', !notices.showGraphqlSteps);
    batchRateLimit?.classList.toggle('hidden', !notices.showRateLimit);
    batchExhausted?.classList.toggle('hidden', !notices.showExhausted);

    if (floodHint && floodFix) {
      floodHint.classList.toggle('hidden', !notices.floodHint.show);
      floodFix.textContent =
        notices.floodHint.fixAction === 'combined'
          ? t('flood_fix_combined', 'Use One for all')
          : t('flood_fix_zip', 'Turn on Zip');
    }

    // ─── Primary CTA ───
    const { cta } = vm;
    btnBatchLabel.textContent = formatCtaLabel(vm);
    btnBatch.classList.toggle('hidden', !cta.visible);
    btnBatch.disabled = !cta.enabled;
    const [tipKey, tipFallback] = CTA_TOOLTIP_COPY[cta.tooltipKind];
    btnBatch.setAttribute('data-tooltip', t(tipKey, tipFallback));

    return vm;
  }

  // ─── Dismissible surfaces & Options panel ───────────────────────────

  function setBatchOptionsOpen(open: boolean, restoreFocus = false): void {
    optionsOpen = open;
    batchOptsBox?.classList.toggle('is-open', open);
    batchOptsBody?.classList.toggle('hidden', !open);
    batchOptsTrigger?.setAttribute('aria-expanded', String(open));
    if (open && typeof batchOptsBox?.scrollIntoView === 'function') {
      batchOptsBox.scrollIntoView({ block: 'nearest' });
    }
    if (!open && restoreFocus) batchOptsTrigger?.focus();
  }

  function dismissBatchResetConfirm(restoreFocus: boolean): void {
    if (!batchResetConfirm || batchResetConfirm.classList.contains('hidden')) return;
    batchResetConfirm.classList.add('hidden');
    if (restoreFocus) btnBatchReset?.focus();
  }

  function dismissBatchMediaConsent(restoreFocus: boolean): void {
    if (!batchMediaPermissionCard || batchMediaPermissionCard.classList.contains('hidden')) {
      return;
    }
    batchMediaPermissionCard.classList.add('hidden');
    if (restoreFocus) batchOptsTrigger?.focus();
  }

  function isBatchEngineConsentOpen(): boolean {
    return (
      state.pendingConsentEngine !== null ||
      Boolean(batchPermissionCard && !batchPermissionCard.classList.contains('hidden'))
    );
  }

  function selectScrollEngine(): void {
    state.pendingConsentEngine = null;
    batchPermissionCard?.classList.add('hidden');
    setBatchEngine('scroll');
  }

  function dismissBatchEngineConsent(restoreFocus = false): void {
    if (!isBatchEngineConsentOpen()) return;
    selectScrollEngine();
    if (restoreFocus) batchOptsTrigger?.focus();
  }

  // ─── Engine, Fetch mode, and Terminal Notice transitions ────────────

  function setBatchEngine(engine: BatchEngine): void {
    state.preferredEngine = engine;
    chrome.storage.local.set({ [BATCH_ENGINE_KEY]: engine });
    renderBatchUi();
    void refreshIdleUi();
  }

  function setFetchMode(fetch: FetchMode): void {
    state.fetchMode = fetch;
    chrome.storage.local.set({ [FETCH_MODE_KEY]: fetch });
    renderBatchUi();
    void refreshIdleUi();
  }

  function clearGraphqlTerminalNotice(persist = false): void {
    if (state.graphqlRunActive) return;
    state.lastGraphqlProgress = undefined;
    batchRateLimit?.classList.add('hidden');
    batchExhausted?.classList.add('hidden');
    if (persist) {
      void Promise.resolve(
        chrome.runtime.sendMessage({ action: 'GRAPHQL_BATCH_DISMISS_NOTICE' })
      ).catch(() => {});
    }
  }

  function commitSaveLocal(nextValue: SaveLocal): void {
    state.saveLocal = nextValue;
    saveLocalSelect.value = nextValue;
    onSaveLocalChange(nextValue);
    renderBatchUi();
  }

  // ─── External sync hooks (wired from mount.ts) ──────────────────────

  function applySettings(
    settings: Pick<
      Settings,
      'batchFormat' | 'batchOutput' | 'batchZip' | 'downloadImages' | 'saveVideos' | 'includeReposts'
    >
  ): void {
    const initialSaveLocal = saveLocalFromSettings(settings);
    state.saveLocal = initialSaveLocal;
    state.batchFormat = settings.batchFormat;
    state.batchOutput = settings.batchFormat === 'csv' ? 'combined' : settings.batchOutput;
    state.batchZip = settings.batchZip;
    state.includeReposts = settings.includeReposts;

    saveLocalSelect.value = initialSaveLocal;
    batchFormatSelect.value = settings.batchFormat;
    batchOutputSelect.value = state.batchOutput;
    renderBatchUi();
  }

  function setInBatchMode(inBatch: boolean): void {
    state.inBatchMode = inBatch;
    const vm = renderBatchUi();
    if (
      inBatch &&
      !state.graphqlRunActive &&
      !state.scrollJobActive &&
      isLedgerSource(state.activeSource) &&
      vm.usesGraphql
    ) {
      void updateGraphqlSteps(state.activeSource);
    }
  }

  function syncSaveLocal(value: SaveLocal): void {
    state.saveLocal = value;
    saveLocalSelect.value = value;
    batchMediaPermissionCard?.classList.add('hidden');
    renderBatchUi();
  }

  function syncBatchZip(enabled: boolean): void {
    state.batchZip = enabled;
    renderBatchUi();
  }

  function syncIncludeReposts(enabled: boolean): void {
    state.includeReposts = enabled;
    renderBatchUi();
    void refreshIdleUi();
  }

  function onLedgerReset(): void {
    for (const src of PRIMARY_TABS) exportedCountBySource[src] = 0;
    state.activeExportedCount = 0;
    state.runningSourceExportedCount = undefined;
    void refreshIdleUi();
  }

  // ─── GraphQL setup checklist ────────────────────────────────────────

  async function updateGraphqlSteps(source: GraphqlBatchSource): Promise<void> {
    if (signal.aborted) return;
    if (reloadingSource && reloadingSource !== source) clearReloadingState();
    lastReadinessSource = source;
    if (state.graphqlRunActive || deriveBatchViewModel(state).hasPendingConsent) return;

    const page = PAGE_STEP[source];
    const pageLabel = graphqlStepPage?.querySelector('.graphql-step-label');
    const wantReposts = source === 'profile' && state.includeReposts;
    if (pageLabel) {
      pageLabel.textContent = wantReposts
        ? t('graphql_step_page_profile_reposts', 'Reload Profile & Reposts tabs')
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
    if (signal.aborted || source !== lastReadinessSource || state.graphqlRunActive) return;
    if (typeof r?.feed !== 'boolean') return;

    const repostsMissing = wantReposts && r.reposts === false;
    const pageReady = r.feed && !repostsMissing;
    if (pageReady && reloadingSource === source) clearReloadingState();
    const tweetReady = Boolean(r.tweetDetail);
    const missingCount = (pageReady ? 0 : 1) + (tweetReady ? 0 : 1);
    graphqlStepsRenderedSource = source;
    preconditionsMissingBySource[source] = missingCount > 0;
    if (state.activeSource === source) {
      state.graphqlPreconditionsMissing = missingCount > 0;
    }

    let pageHint = page.hint;
    if (!r.feed && repostsMissing) {
      pageHint = t(
        'graphql_step_page_profile_and_reposts',
        'Reload this profile, then open its Reposts tab and reload that page too.'
      );
    } else if (repostsMissing) {
      pageHint = t(
        'graphql_step_page_reposts',
        'Open this profile’s Reposts tab and reload it so its feed is captured.'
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

    setStep(
      graphqlStepTweet,
      tweetReady ? 'ready' : 'missing',
      tweetReady
        ? ''
        : t(
            'batch_step_tweet_help',
            'Lets XClipper read your local X session so it can expand full threads and articles.'
          )
    );
    setChecklistBadge(graphqlStepTweet, tweetReady ? 'ready' : 'missing', pageReady ? '1' : '2');
    if (btnFixStepTweet) {
      btnFixStepTweet.textContent = tweetReady
        ? t('batch_step_ready', 'Ready')
        : t('batch_step_how', 'Why?');
      btnFixStepTweet.disabled = tweetReady;
    }
    if (tweetReady) {
      graphqlStepTweetHelp?.classList.add('hidden');
      btnFixStepTweet?.setAttribute('aria-expanded', 'false');
    }

    if (graphqlChecklistTitle) {
      const engineName = t(
        ENGINE_LABEL[state.preferredEngine].key,
        ENGINE_LABEL[state.preferredEngine].text
      );
      graphqlChecklistTitle.textContent =
        missingCount === 1
          ? t('batch_checklist_one', '1 quick step for $1', [engineName])
          : t('batch_checklist_two', '2 quick steps for $1', [engineName]);
    }

    graphqlStepPage?.classList.toggle('hidden', pageReady);
    graphqlStepTweet?.classList.toggle('hidden', tweetReady);
    renderBatchUi();
  }

  // ─── Idle state refresh & page harvesting ───────────────────────────

  async function fetchScrollJob(): Promise<ScrollJobSnapshot | undefined> {
    try {
      const resp = (await chrome.runtime.sendMessage({
        action: 'SCROLL_BATCH_STATUS',
      })) as ScrollBatchStatusResponse | undefined;
      return resp?.job;
    } catch {
      return undefined;
    }
  }

  async function fetchGraphqlProgress(): Promise<GraphqlBatchProgress | undefined> {
    try {
      const resp = (await chrome.runtime.sendMessage({
        action: 'GRAPHQL_BATCH_STATUS',
      })) as GraphqlBatchStatusResponse | undefined;
      return resp?.progress;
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

  async function refreshIdleUi(): Promise<void> {
    if (signal.aborted) return;
    const gen = ++refreshIdleGen;
    const tabAtStart = state.activeSource;

    if (isLedgerSource(tabAtStart)) {
      const exported = await countExported(tabAtStart);
      if (signal.aborted || gen !== refreshIdleGen) return;
      exportedCountBySource[tabAtStart] = exported;
      state.activeExportedCount = exported;
    }

    const runningSource = state.scrollJobActive
      ? state.lastScrollJob?.origin
      : state.graphqlRunActive
        ? state.lastGraphqlProgress?.source
        : undefined;
    if (runningSource && runningSource !== tabAtStart && isLedgerSource(runningSource)) {
      const runningCount = await countExported(runningSource);
      if (signal.aborted || gen !== refreshIdleGen) return;
      exportedCountBySource[runningSource] = runningCount;
      state.runningSourceExportedCount = runningCount;
    } else {
      state.runningSourceExportedCount = undefined;
    }

    const currentVm = deriveBatchViewModel(state);
    if (!state.scrollJobActive && currentVm.usesGraphql && isLedgerSource(tabAtStart)) {
      state.harvest = emptyHarvest();
      renderBatchUi();
      if (!currentVm.hasPendingConsent) void updateGraphqlSteps(tabAtStart);
      return;
    }

    const { source, handle, urls, unreachable } = await harvest();
    if (signal.aborted || gen !== refreshIdleGen) return;

    const onSameSourceJob =
      state.scrollJobActive &&
      state.lastScrollJob?.origin === tabAtStart &&
      (tabAtStart !== 'profile' || (state.lastScrollJob?.handle ?? '') === (handle ?? ''));

    let freshCount = 0;
    let skippedCount = 0;
    if (!unreachable && source === tabAtStart) {
      const queued = onSameSourceJob ? new Set(state.lastScrollJob?.queuedIds ?? []) : undefined;
      if (isLedgerSource(tabAtStart)) {
        const ledger = new Set(await loadExported(tabAtStart));
        if (signal.aborted || gen !== refreshIdleGen) return;
        const fresh = filterScrollCatchUpUrls(urls, ledger, queued);
        freshCount = fresh.length;
        skippedCount = urls.length - fresh.length;
        exportedCountBySource[tabAtStart] = ledger.size;
        state.activeExportedCount = ledger.size;
      } else {
        const fresh = queued
          ? urls.filter((u) => {
              const id = statusIdOf(u);
              return !id || !queued.has(id);
            })
          : urls;
        freshCount = fresh.length;
        skippedCount = queued ? urls.length - fresh.length : 0;
      }
    }

    state.harvest = {
      source,
      handle,
      loadedCount: urls.length,
      freshCount,
      skippedCount,
      unreachable: Boolean(unreachable),
    };
    renderBatchUi();
  }

  function startCountPolling(): void {
    stopCountPolling();
    if (signal.aborted || pageTabId === undefined || !state.pageIsX || state.activeSource === 'selection') {
      return;
    }
    countPollTimer = setInterval(() => void refreshIdleUi(), COUNT_POLL_MS);
  }

  // ─── Active-run rendering & single active-run poller ────────────────

  function renderScrollJob(job: ScrollJobSnapshot): void {
    state.lastScrollJob = job;
    const processed = job.completed + job.failed;
    const ratio = job.total > 0 ? Math.min(1, processed / job.total) : 0;
    const active = job.status === 'running' || job.status === 'paused';
    state.scrollJobActive = active;

    const paused = job.status === 'paused';
    const who = jobWho(job);
    const failedSuffix =
      job.failed > 0 ? ` · ${job.failed} ${t('batch_failed', 'failed')}` : '';

    if (active) {
      const reason = paused && job.pauseReason ? ` · ${job.pauseReason}` : '';
      const text = paused
        ? `${t('batch_paused', 'Paused')}${who ? ` · ${who}` : ''}${reason}`
        : who
          ? t('batch_exporting_source', 'Exporting $1…', [who])
          : t('batch_exporting_queue', 'Exporting queue…');
      renderProgressCard({
        kind: 'active',
        text,
        countText: `${processed.toLocaleString()} / ${job.total.toLocaleString()}${failedSuffix}`,
        ratio,
        paused,
        canPause: true,
      });
    } else {
      const prefix = who ? `${who} · ` : '';
      const label = job.status === 'done' ? t('batch_done', 'Done') : t('batch_stopped', 'Stopped');
      renderProgressCard({
        kind: 'message',
        text: `${prefix}${label} — ${job.completed.toLocaleString()} ${t('batch_exported', 'exported')}${failedSuffix}`,
      });
    }
    renderBatchUi();
  }

  function renderGraphqlProgress(p: GraphqlBatchProgress): void {
    state.lastGraphqlProgress = p;
    const running = p.status === 'running';
    state.graphqlRunActive = running;
    const showRateLimit = !running && Boolean(p.rateLimited);
    const showExhausted = !running && !showRateLimit && p.status === 'done' && Boolean(p.exhausted);

    if (showRateLimit && batchRateLimitTitle) {
      batchRateLimitTitle.textContent =
        p.exported > 0
          ? t('batch_rate_limit_title', 'Stopped for X rate limit — $1 exported', [
              p.exported.toLocaleString(),
            ])
          : t('batch_rate_limit_title_zero', 'Stopped for X rate limit');
    }

    if (showExhausted) {
      const who = graphqlRunSourceLabel(p) || t('batch_tab_bookmarks', 'Bookmarks');
      if (batchExhaustedTitle) {
        batchExhaustedTitle.textContent = t('batch_exhausted_title', 'All posts archived');
      }
      if (batchExhaustedBody) {
        batchExhaustedBody.textContent =
          p.exported > 0
            ? t(
                'batch_exhausted_body_exported',
                'Reached the end of $1. Exported $2 posts; no older posts remain.',
                [who, p.exported.toLocaleString()]
              )
            : t(
                'batch_exhausted_body_empty',
                'Reached the end of $1. No older posts remain to backfill.',
                [who]
              );
      }
    }

    const who = graphqlRunSourceLabel(p);
    const skippedWord = t('batch_skipped', 'skipped');
    const exportedWord = t('batch_exported', 'exported');

    if (running) {
      const phaseText = localizeGraphqlPhase(p.phase);
      const text =
        who && phaseText
          ? `${who} · ${phaseText}`
          : who
            ? t('batch_exporting_source', 'Exporting $1…', [who])
            : phaseText;
      const countText =
        p.total > 0
          ? `${p.done.toLocaleString()} / ${p.total.toLocaleString()}`
          : `${p.done.toLocaleString()}${p.skipped ? ` · ${p.skipped.toLocaleString()} ${skippedWord}` : ''}`;
      renderProgressCard({
        kind: 'active',
        text,
        countText,
        ratio: p.total > 0 ? Math.min(1, p.done / p.total) : null,
        paused: false,
        canPause: false,
      });
    } else if (showRateLimit || showExhausted) {
      renderProgressCard({ kind: 'hidden' });
    } else if (p.status === 'done' || p.status === 'cancelled') {
      const prefix = who ? `${who} · ` : '';
      const label =
        p.status === 'cancelled' ? t('batch_cancelled', 'Stopped') : t('batch_done', 'Done');
      const skipped = p.skipped ? ` · ${p.skipped.toLocaleString()} ${skippedWord}` : '';
      renderProgressCard({
        kind: 'message',
        text: `${prefix}${label} — ${p.exported.toLocaleString()} ${exportedWord}${skipped}`,
      });
    } else if (p.status === 'error') {
      renderProgressCard({
        kind: 'message',
        text: p.error || t('batch_auto_failed', 'Auto Full/Auto Fast export failed'),
        isError: true,
      });
    }

    renderBatchUi();
  }

  async function backToIdleAfterScroll(): Promise<void> {
    if (signal.aborted) return;
    state.scrollJobActive = false;
    await refreshIdleUi();
    startCountPolling();
  }

  async function pollActiveRun(kind: 'scroll' | 'graphql'): Promise<void> {
    if (signal.aborted) return;
    if (kind === 'scroll') {
      const job = await fetchScrollJob();
      if (signal.aborted) return;
      if (!job) {
        stopRunPolling();
        return;
      }
      renderScrollJob(job);
      if (job.status === 'done' || job.status === 'cancelled') {
        stopRunPolling();
        await backToIdleAfterScroll();
      }
      return;
    }

    const progress = await fetchGraphqlProgress();
    if (signal.aborted || !progress) return;
    renderGraphqlProgress(progress);
    if (progress.status !== 'running') {
      stopRunPolling();
      state.graphqlRunActive = false;
      if (!xAccess.hasXAccess() && state.preferredEngine !== 'scroll') {
        selectScrollEngine();
      } else {
        renderBatchUi();
        void refreshIdleUi();
      }
    } else {
      void refreshIdleUi();
    }
  }

  function startRunPolling(kind: 'scroll' | 'graphql', immediate = false): void {
    if (signal.aborted) return;
    stopRunPolling();
    if (immediate) void pollActiveRun(kind);
    runPollTimer = setInterval(() => void pollActiveRun(kind), RUN_POLL_MS);
  }

  // ─── Source tab switching ───────────────────────────────────────────

  function setActiveTab(tab: BatchSource, userInitiated = false): void {
    const prevTab = state.activeSource;
    state.activeSource = tab;
    if (prevTab !== tab) {
      state.harvest = emptyHarvest();
      state.activeExportedCount = isLedgerSource(tab) ? (exportedCountBySource[tab] ?? 0) : 0;
      state.graphqlPreconditionsMissing =
        isLedgerSource(tab) && graphqlStepsRenderedSource === tab
          ? Boolean(preconditionsMissingBySource[tab])
          : false;
      const runningSource = state.scrollJobActive
        ? state.lastScrollJob?.origin
        : state.graphqlRunActive
          ? state.lastGraphqlProgress?.source
          : undefined;
      state.runningSourceExportedCount =
        runningSource && runningSource !== tab && isLedgerSource(runningSource)
          ? exportedCountBySource[runningSource]
          : undefined;
    }
    if (isLedgerSource(tab)) {
      lastPrimaryTab = tab;
    }
    // Dismiss any open Batch engine consent silently before dismissScope so
    // setActiveTab runs a single renderBatchUi() + refreshIdleUi() pass.
    state.pendingConsentEngine = null;
    batchPermissionCard?.classList.add('hidden');
    surfaces.dismissScope('batch', false);
    if (userInitiated && prevTab !== tab) {
      clearGraphqlTerminalNotice();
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

    if (state.scrollJobActive && state.lastScrollJob) {
      renderScrollJob(state.lastScrollJob);
    } else {
      if (!state.graphqlRunActive) {
        renderProgressCard({ kind: 'hidden' });
      }
      renderBatchUi();
    }
    void refreshIdleUi();
    startCountPolling();
  }

  // ─── Run actions (start, append, pause/resume, cancel, queue reset) ─

  async function startGraphqlExport(
    source: GraphqlBatchSource,
    handle?: string
  ): Promise<void> {
    btnBatch.disabled = true;
    clearGraphqlTerminalNotice();
    const dateMode = state.fetchMode === 'dateRange';
    let fromDate = dateMode ? fetchDateFrom?.value || undefined : undefined;
    let toDate = dateMode ? fetchDateTo?.value || undefined : undefined;
    if (fromDate && toDate && fromDate > toDate) [fromDate, toDate] = [toDate, fromDate];

    let resp: GraphqlBatchStartResponse | undefined;
    try {
      resp = (await chrome.runtime.sendMessage({
        action: 'GRAPHQL_BATCH_START',
        source,
        ...(handle ? { handle } : {}),
        ...(fromDate ? { fromDate } : {}),
        ...(toDate ? { toDate } : {}),
        expandThreads: state.preferredEngine !== 'autoFast',
        paginate: state.fetchMode,
      })) as GraphqlBatchStartResponse | undefined;
    } catch {
      resp = undefined;
    }
    if (signal.aborted) return;
    if (!resp?.success) {
      btnBatch.disabled = false;
      btnBatch.classList.remove('hidden');
      renderProgressCard({
        kind: 'message',
        text:
          resp?.error || t('batch_auto_start_failed', 'Could not start Auto Full/Auto Fast export.'),
        isError: true,
      });
      return;
    }
    state.graphqlRunActive = true;
    renderBatchUi();
    startRunPolling('graphql', true);
  }

  async function startExport(): Promise<void> {
    const vm = deriveBatchViewModel(state);
    if (vm.usesGraphql && isLedgerSource(state.activeSource)) {
      await startGraphqlExport(
        state.activeSource,
        state.activeSource === 'profile' ? state.pageHandle : undefined
      );
      return;
    }

    if (state.activeSource === 'selection') {
      if (pageTabId === undefined) return;
      chrome.tabs.sendMessage(pageTabId, { action: 'XCLIPPER_SELECTION', enable: true }, () => {
        if (signal.aborted) return;
        if (chrome.runtime.lastError) {
          renderProgressCard({
            kind: 'message',
            text: t('error_reload', 'Reload the page and try again.'),
            isError: true,
          });
          return;
        }
        window.close();
      });
      return;
    }

    btnBatch.disabled = true;
    const { urls, handle, unreachable } = await harvest();
    if (signal.aborted) return;
    if (unreachable && state.pageIsX) {
      renderProgressCard({
        kind: 'message',
        text: t('error_reload', 'Reload the page and try again.'),
        isError: true,
      });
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
        origin: state.activeSource,
        format: settings.batchFormat,
        output: settings.batchOutput,
        ...(state.activeSource === 'profile' && handle ? { handle } : {}),
      })) as ScrollBatchStartResponse | undefined;
    } catch {
      resp = undefined;
    }
    if (signal.aborted) return;
    if (!resp?.success) {
      renderProgressCard({
        kind: 'message',
        text: resp?.error || t('batch_start_failed', 'Could not start the batch.'),
        isError: true,
      });
      await backToIdleAfterScroll();
      return;
    }
    const job = await fetchScrollJob();
    if (signal.aborted) return;
    if (job) {
      state.harvest = { ...state.harvest, freshCount: 0, skippedCount: 0 };
      renderScrollJob(job);
      void refreshIdleUi();
    }
    startRunPolling('scroll');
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
    const job = await fetchScrollJob();
    if (signal.aborted) return;
    if (job) {
      state.harvest = { ...state.harvest, freshCount: 0, skippedCount: 0 };
      renderScrollJob(job);
    }
    await refreshIdleUi();
  }

  async function controlScrollRun(controlAction: 'pause' | 'resume' | 'cancel'): Promise<void> {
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
      const job = await fetchScrollJob();
      if (!signal.aborted && job) renderScrollJob(job);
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

  async function cancelGraphqlRun(): Promise<void> {
    if (cancelInFlight) return;
    cancelInFlight = true;
    btnBatchCancel.disabled = true;
    try {
      await chrome.runtime.sendMessage({ action: 'GRAPHQL_BATCH_CANCEL' });
    } catch {
      // background unreachable — the next poll reflects reality
    } finally {
      cancelInFlight = false;
      if (!signal.aborted) btnBatchCancel.disabled = false;
    }
  }

  function openSourcePage(url: string): void {
    if (state.pageIsX && pageTabId !== undefined) {
      void chrome.tabs.update(pageTabId, { url });
    } else {
      void chrome.tabs.create({ url });
    }
    window.close();
  }

  async function resetQueue(): Promise<void> {
    if (state.resetQueueInFlight || signal.aborted) return;
    dismissBatchResetConfirm(false);
    if (pageTabId === undefined) return;
    state.resetQueueInFlight = true;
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
      state.resetQueueInFlight = false;
      if (!signal.aborted) renderBatchUi();
    }
    if (signal.aborted) return;
    if (wasFocused && btnBatchResetQueue.disabled) {
      if (!btnBatch.disabled) btnBatch.focus();
      else if (isLedgerSource(state.activeSource)) PRIMARY_TAB_BUTTONS[state.activeSource].focus();
      else if (state.activeSource === 'timeline' || state.activeSource === 'selection') {
        SCROLL_PILL_BUTTONS[state.activeSource].focus();
      }
    }
  }

  async function resumeGraphqlRunIfActive(): Promise<{
    active: boolean;
    source?: GraphqlBatchSource;
  }> {
    if (signal.aborted) return { active: false };
    const p = await fetchGraphqlProgress();
    if (signal.aborted) return { active: false };
    if (p?.status !== 'running') {
      if (p && (p.rateLimited || p.exhausted)) {
        renderGraphqlProgress(p);
      }
      return { active: false };
    }
    state.graphqlRunActive = true;
    renderBatchUi();
    startRunPolling('graphql', true);
    return { active: true, source: p.source };
  }

  // ─── Event wiring & async boot ──────────────────────────────────────

  function wireControls(): void {
    surfaces.register({
      scope: 'batch',
      priority: SURFACE_PRIORITY.batchResetConfirm,
      isOpen: () => Boolean(batchResetConfirm && !batchResetConfirm.classList.contains('hidden')),
      dismiss: dismissBatchResetConfirm,
    });
    surfaces.register({
      scope: 'batch',
      priority: SURFACE_PRIORITY.batchEngineConsent,
      isOpen: isBatchEngineConsentOpen,
      dismiss: dismissBatchEngineConsent,
    });
    surfaces.register({
      scope: 'batch',
      priority: SURFACE_PRIORITY.batchMediaConsent,
      isOpen: () =>
        Boolean(batchMediaPermissionCard && !batchMediaPermissionCard.classList.contains('hidden')),
      dismiss: dismissBatchMediaConsent,
    });
    surfaces.register({
      scope: 'batch',
      priority: SURFACE_PRIORITY.batchOptions,
      isOpen: () => optionsOpen,
      dismiss: (restoreFocus) => setBatchOptionsOpen(false, restoreFocus),
    });

    // Restore saved engine (migrating legacy values/booleans) and sync permission state.
    chrome.storage.local.get(
      [BATCH_ENGINE_KEY, LEGACY_GRAPHQL_FLAG_KEY, LEGACY_AUTO_FAST_FLAG_KEY],
      (res) => {
        if (signal.aborted) return;
        const engine = resolveStoredBatchEngine(res);
        xAccess.refreshXAccess((granted) => {
          if (signal.aborted) return;
          setBatchEngine(engine === 'scroll' ? 'scroll' : granted ? engine : 'scroll');
        });
      }
    );

    xAccess.onXAccessChange((granted) => {
      if (signal.aborted) return;
      if (granted) {
        batchMediaPermissionCard?.classList.add('hidden');
        if (state.pendingConsentEngine) {
          const target = state.pendingConsentEngine;
          state.pendingConsentEngine = null;
          batchPermissionCard?.classList.add('hidden');
          setBatchEngine(target);
        }
      } else if (!state.graphqlRunActive && state.preferredEngine !== 'scroll') {
        state.pendingConsentEngine = null;
        setBatchEngine('scroll');
      }
    });

    // Collapsible 2x2 Options trigger + outside-click auto-collapse.
    // Defers collapse until after click for interactive controls positioned
    // below #batch-opts-box so layout shrinkage cannot swallow clicks.
    batchOptsTrigger?.addEventListener(
      'click',
      () => {
        setBatchOptionsOpen(!optionsOpen);
      },
      { signal }
    );
    let collapseOnNextPointerUp = false;
    doc.addEventListener(
      'pointerdown',
      (e) => {
        if (!optionsOpen || !batchOptsBox) return;
        if (e.target instanceof Node && batchOptsBox.contains(e.target)) return;
        if (
          e.target instanceof Element &&
          e.target.closest('#fetch-mode [aria-disabled="true"]')
        ) {
          return;
        }
        const isInteractiveBelow =
          e.target instanceof Element &&
          Boolean(e.target.closest('button, a, input, select, label')) &&
          (batchOptsBox.compareDocumentPosition(e.target) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
        if (isInteractiveBelow) {
          collapseOnNextPointerUp = true;
          return;
        }
        setBatchOptionsOpen(false);
      },
      { signal }
    );
    doc.addEventListener(
      'click',
      (e) => {
        if (!collapseOnNextPointerUp) return;
        collapseOnNextPointerUp = false;
        if (!optionsOpen || !batchOptsBox) return;
        if (e.target instanceof Node && batchOptsBox.contains(e.target)) return;
        setBatchOptionsOpen(false);
      },
      { signal }
    );
    doc.addEventListener(
      'pointerup',
      () => {
        if (!collapseOnNextPointerUp) return;
        clearPointerUpTimer();
        pointerUpTimer = setTimeout(() => {
          pointerUpTimer = undefined;
          if (!collapseOnNextPointerUp) return;
          collapseOnNextPointerUp = false;
          if (optionsOpen) setBatchOptionsOpen(false);
        }, 0);
      },
      { signal }
    );

    // Batch Options: Batch engine, Format, Files, Save locally
    batchEngineSelect?.addEventListener(
      'change',
      () => {
        if (state.scrollJobActive || state.graphqlRunActive || !isLedgerSource(state.activeSource)) {
          return;
        }
        const val = batchEngineSelect.value as BatchEngine;
        if (val === 'scroll') {
          selectScrollEngine();
          return;
        }
        if (xAccess.hasXAccess()) {
          state.pendingConsentEngine = null;
          batchPermissionCard?.classList.add('hidden');
          setBatchEngine(val);
          return;
        }
        state.pendingConsentEngine = null;
        batchPermissionCard?.classList.add('hidden');
        surfaces.dismissScope('batch', false);
        state.pendingConsentEngine = val;
        renderBatchUi();
        void refreshIdleUi();
      },
      { signal }
    );

    batchFormatSelect?.addEventListener(
      'change',
      () => {
        const nextFormat = batchFormatSelect.value as BatchFormat;
        state.batchFormat = nextFormat;
        if (nextFormat === 'csv') {
          state.batchOutput = 'combined';
          batchOutputSelect.value = 'combined';
        }
        if (nextFormat !== 'md') {
          batchMediaPermissionCard?.classList.add('hidden');
        }
        onBatchFormatChange(nextFormat);
        renderBatchUi();
      },
      { signal }
    );

    batchOutputSelect?.addEventListener(
      'change',
      () => {
        const val = batchOutputSelect.value;
        const nextOutput: BatchOutput = val === 'both' || val === 'combined' ? val : 'separate';
        state.batchOutput = nextOutput;
        onBatchOutputChange(nextOutput);
        renderBatchUi();
      },
      { signal }
    );

    saveLocalSelect?.addEventListener(
      'change',
      () => {
        const nextValue = parseSaveLocal(saveLocalSelect.value);
        if (nextValue === 'media' && !xAccess.hasXAccess()) {
          saveLocalSelect.value = state.saveLocal;
          surfaces.dismissScope('batch', false);
          batchMediaPermissionCard?.classList.remove('hidden');
          return;
        }
        batchMediaPermissionCard?.classList.add('hidden');
        commitSaveLocal(nextValue);
      },
      { signal }
    );

    chkZip?.addEventListener(
      'change',
      () => {
        state.batchZip = chkZip.checked;
        onBatchZipChange(state.batchZip);
        renderBatchUi();
      },
      { signal }
    );

    // Pre-permission consent actions. chrome.permissions.request() runs
    // synchronously inside each click handler via xAccess.requestXAccess().
    btnPermissionAllow?.addEventListener(
      'click',
      () => {
        const targetEngine = state.pendingConsentEngine;
        if (!targetEngine) return;
        xAccess.requestXAccess({
          onOptimistic: () => {
            chrome.storage.local.set({ [BATCH_ENGINE_KEY]: targetEngine });
          },
          onResult: (granted) => {
            state.pendingConsentEngine = null;
            batchPermissionCard?.classList.add('hidden');
            setBatchEngine(granted ? targetEngine : 'scroll');
          },
        });
      },
      { signal }
    );

    btnPermissionScroll?.addEventListener(
      'click',
      () => {
        dismissBatchEngineConsent(true);
      },
      { signal }
    );

    btnBatchMediaAllow?.addEventListener(
      'click',
      () => {
        const previous = state.saveLocal;
        xAccess.requestXAccess({
          onOptimistic: () => {
            commitSaveLocal('media');
          },
          onResult: (granted) => {
            batchMediaPermissionCard?.classList.add('hidden');
            commitSaveLocal(granted ? 'media' : previous);
          },
        });
      },
      { signal }
    );

    btnBatchMediaCancel?.addEventListener(
      'click',
      () => {
        dismissBatchMediaConsent(true);
      },
      { signal }
    );

    btnUseScroll?.addEventListener('click', () => selectScrollEngine(), { signal });

    // GraphQL setup checklist actions
    btnFixStepPage?.addEventListener(
      'click',
      async () => {
        if (reloadingSource === lastReadinessSource) return;
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (signal.aborted) return;
        const url = tab?.url || '';
        const onX = hostMatches(url, 'x.com', 'www.x.com');
        const pageSource = pageFromUrl(url);
        const isTarget = pageSource?.source === lastReadinessSource;
        if (tab?.id && isTarget) {
          const targetSource = lastReadinessSource;
          reloadingSource = targetSource;
          btnFixStepPage.textContent = t('batch_step_reloading', 'Reloading…');
          btnFixStepPage.disabled = true;
          if (reloadResetTimer !== undefined) clearTimeout(reloadResetTimer);
          reloadResetTimer = setTimeout(() => {
            if (signal.aborted || reloadingSource !== targetSource) return;
            clearReloadingState();
            void updateGraphqlSteps(lastReadinessSource);
          }, RELOAD_TIMEOUT_MS);
          try {
            await chrome.tabs.reload(tab.id);
          } catch {
            if (signal.aborted) return;
            clearReloadingState();
            void updateGraphqlSteps(lastReadinessSource);
          }
        } else {
          const targetUrl = X_SOURCE_URLS[lastReadinessSource];
          if (tab?.id && onX) await chrome.tabs.update(tab.id, { url: targetUrl });
          else await chrome.tabs.create({ url: targetUrl });
          if (signal.aborted) return;
          window.close();
        }
      },
      { signal }
    );

    chrome.storage.onChanged?.addListener(onSessionStorageChanged);

    btnFixStepTweet?.addEventListener(
      'click',
      () => {
        const open = graphqlStepTweetHelp.classList.toggle('hidden') === false;
        btnFixStepTweet.setAttribute('aria-expanded', String(open));
      },
      { signal }
    );

    btnRateLimitDismiss?.addEventListener(
      'click',
      () => {
        clearGraphqlTerminalNotice(true);
        renderBatchUi();
        void refreshIdleUi();
      },
      { signal }
    );

    btnExhaustedDismiss?.addEventListener(
      'click',
      () => {
        clearGraphqlTerminalNotice(true);
        renderBatchUi();
        void refreshIdleUi();
      },
      { signal }
    );

    // Date-range filter
    const normalizeDateRange = (): boolean => {
      if (
        fetchDateFrom &&
        fetchDateTo &&
        fetchDateFrom.value &&
        fetchDateTo.value &&
        fetchDateFrom.value > fetchDateTo.value
      ) {
        const tmp = fetchDateFrom.value;
        fetchDateFrom.value = fetchDateTo.value;
        fetchDateTo.value = tmp;
        return true;
      }
      return false;
    };
    const persistDateRange = (): void => {
      chrome.storage.local.set({
        [FETCH_DATE_FROM_KEY]: fetchDateFrom?.value || '',
        [FETCH_DATE_TO_KEY]: fetchDateTo?.value || '',
      });
    };
    const commitDateRange = (): void => {
      normalizeDateRange();
      persistDateRange();
    };
    chrome.storage.local.get([FETCH_DATE_FROM_KEY, FETCH_DATE_TO_KEY], (res) => {
      if (signal.aborted) return;
      if (fetchDateFrom && typeof res[FETCH_DATE_FROM_KEY] === 'string') {
        fetchDateFrom.value = res[FETCH_DATE_FROM_KEY];
      }
      if (fetchDateTo && typeof res[FETCH_DATE_TO_KEY] === 'string') {
        fetchDateTo.value = res[FETCH_DATE_TO_KEY];
      }
      if (normalizeDateRange()) persistDateRange();
    });
    fetchDateFrom?.addEventListener('change', commitDateRange, { signal });
    fetchDateTo?.addEventListener('change', commitDateRange, { signal });
    fetchDateClear?.addEventListener(
      'click',
      () => {
        if (fetchDateFrom) fetchDateFrom.value = '';
        if (fetchDateTo) fetchDateTo.value = '';
        persistDateRange();
      },
      { signal }
    );

    // Fetch mode restore & click
    chrome.storage.local.get(FETCH_MODE_KEY, (res) => {
      if (signal.aborted) return;
      const saved = res[FETCH_MODE_KEY];
      setFetchMode(saved === 'resume' || saved === 'dateRange' ? saved : 'recent');
    });

    const handleFetchModeClick = (mode: FetchMode): void => {
      const vm = deriveBatchViewModel(state);
      if (vm.running || vm.hasPendingConsent) return;
      if (mode !== 'recent' && !vm.usesGraphql) {
        setBatchOptionsOpen(true);
        batchEngineSelect?.focus();
        return;
      }
      setFetchMode(mode);
    };
    fetchRecent?.addEventListener('click', () => handleFetchModeClick('recent'), { signal });
    fetchResume?.addEventListener('click', () => handleFetchModeClick('resume'), { signal });
    fetchDateRangeButton?.addEventListener('click', () => handleFetchModeClick('dateRange'), {
      signal,
    });

    // Flood hint 1-click fix (direct state updates — zero synthetic change events)
    floodFix?.addEventListener(
      'click',
      () => {
        const vm = deriveBatchViewModel(state);
        if (vm.notices.floodHint.fixAction === 'combined') {
          state.batchOutput = 'combined';
          batchOutputSelect.value = 'combined';
          onBatchOutputChange('combined');
          renderBatchUi();
        } else {
          state.batchZip = true;
          onBatchZipChange(true);
          renderBatchUi();
        }
      },
      { signal }
    );

    // Primary CTA + Pause/Stop
    btnBatch.addEventListener(
      'click',
      () => {
        if (latestViewModel.cta.openTarget) {
          openSourcePage(latestViewModel.cta.openTarget);
          return;
        }
        void (latestViewModel.cta.appendable ? appendExport() : startExport());
      },
      { signal }
    );
    btnBatchCancel.addEventListener(
      'click',
      () => void (state.graphqlRunActive ? cancelGraphqlRun() : controlScrollRun('cancel')),
      { signal }
    );
    btnBatchPause.addEventListener(
      'click',
      () => {
        const resuming = state.lastScrollJob?.status === 'paused';
        void controlScrollRun(resuming ? 'resume' : 'pause');
        if (resuming) startRunPolling('scroll');
      },
      { signal }
    );

    // Queue reset & per-source ledger reset
    btnBatchResetQueue.addEventListener('click', () => void resetQueue(), { signal });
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
        if (isLedgerSource(state.activeSource)) {
          const targetTab = state.activeSource;
          void (async () => {
            try {
              await resetSourceHistory(targetTab);
              exportedCountBySource[targetTab] = 0;
            } catch {
              // storage error — fall through and resync UI with persisted state
            }
            if (signal.aborted) return;
            await refreshIdleUi();
            if (signal.aborted) return;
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
        const curIdx = isLedgerSource(state.activeSource)
          ? PRIMARY_TABS.indexOf(state.activeSource)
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

    // Secondary Scroll-only pills (Timeline, Selection)
    for (const src of ['timeline', 'selection'] as const) {
      SCROLL_PILL_BUTTONS[src].addEventListener('click', () => setActiveTab(src, true), { signal });
    }
  }

  async function init(): Promise<void> {
    wireControls();

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (signal.aborted) return;
    const pageUrl = tab?.url;
    state.pageIsX = !!tab?.id && hostMatches(pageUrl || '', 'x.com', 'www.x.com');
    state.pageHandle = pageFromUrl(pageUrl)?.handle;
    if (state.pageIsX) pageTabId = tab!.id;

    const [job, activeGraphqlRun, savedExportMode] = await Promise.all([
      fetchScrollJob(),
      resumeGraphqlRunIfActive(),
      loadSavedExportMode(),
    ]);
    if (signal.aborted) return;
    const activeJob =
      job && (job.status === 'running' || job.status === 'paused') ? job : undefined;
    if (activeJob) {
      renderScrollJob(activeJob);
      startRunPolling('scroll');
    }

    const route = resolveInitialPopupRoute({
      activeScrollRun: activeJob ? { active: true, origin: activeJob.origin } : undefined,
      activeGraphqlRun,
      activeTabUrl: pageUrl,
      savedExportMode,
    });
    applyInitialExportMode(route.mode === 'single');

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
        pageFromUrl(pageUrl)?.source ??
        lastTab ??
        (state.pageIsX ? 'selection' : 'bookmarks')
    );
  }

  return {
    init,
    applySettings,
    setInBatchMode,
    syncSaveLocal,
    syncBatchZip,
    syncIncludeReposts,
    onLedgerReset,
  };
}

export type BatchView = ReturnType<typeof createBatchView>;
