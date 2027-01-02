// Batch engine selector, task-first Fetch mode, collapsible 2x2 Options grid,
// pre-permission consent card, and GraphQL run presentation (ADR 0003).
// Decoupled from batch-ui via DOM events: this module never imports batch-ui
// (batch-ui imports query helpers here), so there is no import cycle.

import { hostMatches } from '../shared/media';
import { pageSourceOfPath } from '../shared/x-routes';
import { SESSION_AUTH_KEY, SESSION_TEMPLATES_KEY } from '../shared/x-access';
import type { XAccess } from './x-access';
import { POPUP_EVENTS } from './events';
import {
  BATCH_ENGINE_KEY,
  FETCH_DATE_FROM_KEY,
  FETCH_DATE_TO_KEY,
  FETCH_MODE_KEY,
  LEGACY_AUTO_FAST_FLAG_KEY,
  LEGACY_GRAPHQL_FLAG_KEY,
  isLedgerSource,
  resolveStoredBatchEngine,
} from '../shared/storage-keys';
import type {
  BatchEngine,
  BatchSource,
  FetchMode,
  GraphqlActivePhase,
  GraphqlBatchPhase,
  GraphqlBatchSource,
  GraphqlBatchProgress,
  GraphqlBatchReadyResponse,
  GraphqlBatchStartResponse,
  GraphqlBatchStatusResponse,
} from '../types/messages';
import type { PopupDom } from './dom';
import { SURFACE_PRIORITY, type SurfaceStack } from './surfaces';

type StepState = 'ready' | 'missing' | 'active' | 'done' | 'pending';
function setStep(el: HTMLElement | undefined, state: StepState, tooltip = ''): void {
  if (!el) return;
  el.dataset.state = state;
  if (tooltip) el.setAttribute('data-tooltip', tooltip);
  else el.removeAttribute('data-tooltip');
}

const GRAPHQL_POLL_MS = 800;
const RELOAD_TIMEOUT_MS = 10_000;

const t = (key: string, fallback: string): string => chrome.i18n.getMessage(key) || fallback;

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

const SOURCE_OPEN_URLS: Record<GraphqlBatchSource, string> = {
  bookmarks: 'https://x.com/i/history',
  likes: 'https://x.com/i/history/likes',
  profile: 'https://x.com',
};

const GRAPHQL_PHASE_I18N: Record<GraphqlActivePhase, string> = {
  'Fetching posts…': 'batch_phase_fetching',
  'Fetching posts & reposts…': 'batch_phase_fetching_reposts',
  'Expanding earlier items…': 'batch_phase_expanding_earlier',
  'Expanding threads & articles…': 'batch_phase_expanding_threads',
  'Expanding articles & replies…': 'batch_phase_expanding_articles',
  'Writing files…': 'batch_phase_writing',
};

function setChecklistBadge(el: HTMLElement | undefined, state: StepState, badgeText: string): void {
  const dot = el?.querySelector<HTMLElement>('.graphql-step-dot');
  if (dot) dot.textContent = state === 'ready' ? '✓' : badgeText;
}

function localizeGraphqlPhase(phase: GraphqlBatchPhase): string {
  const trimmed = phase.trim();
  if (!trimmed) return '';
  const key = Object.hasOwn(GRAPHQL_PHASE_I18N, trimmed)
    ? GRAPHQL_PHASE_I18N[trimmed as GraphqlActivePhase]
    : undefined;
  return key ? t(key, trimmed) : trimmed;
}

function graphqlRunSourceLabel(p: GraphqlBatchProgress): string {
  if (p.source === 'profile' && p.handle) return `@${p.handle}`;
  if (p.source === 'bookmarks') return t('batch_tab_bookmarks', 'Bookmarks');
  if (p.source === 'likes') return t('batch_tab_likes', 'Likes');
  if (p.source === 'profile') return t('batch_tab_profile', 'Profile');
  return '';
}

export function createBatchEngineUi(
  dom: PopupDom,
  xAccess: XAccess,
  surfaces: SurfaceStack,
  signal: AbortSignal
) {
  const {
    doc,
    batchBar,
    batchBarFill,
    batchControls,
    batchEngineSelect,
    batchExhausted,
    batchExhaustedBody,
    batchExhaustedTitle,
    batchFormatSelect,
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
    batchTaskBox,
    btnBatch,
    btnBatchCancel,
    btnBatchPause,
    btnExhaustedDismiss,
    btnFixStepPage,
    btnFixStepTweet,
    btnPermissionAllow,
    btnPermissionScroll,
    btnRateLimitDismiss,
    btnUseScroll,
    chkIncludeReposts,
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
    saveLocalSelect,
  } = dom;

  const { hasXAccess, onXAccessChange, refreshXAccess, requestXAccess } = xAccess;

  // User's preferred engine for primary archive sources (bookmarks, likes, profile).
  // Visiting Scroll-only sources (timeline, selection) never overwrites this.
  let preferredEngine: BatchEngine = 'scroll';
  let activeSource: BatchSource = 'bookmarks';
  let pendingConsentEngine: 'autoFull' | 'autoFast' | null = null;
  let graphqlRunActive = false;
  let inBatchMode = false;
  let fetchMode: FetchMode = 'recent';
  let scrollJobActive = false;
  let optionsOpen = false;
  let graphqlPreconditionsMissing = false;
  let lastReadinessSource: GraphqlBatchSource = 'bookmarks';
  let lastGraphqlProgress: GraphqlBatchProgress | undefined;
  let reloadingSource: GraphqlBatchSource | null = null;
  let reloadResetTimer: ReturnType<typeof setTimeout> | undefined;
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let pointerUpTimer: ReturnType<typeof setTimeout> | undefined;
  let graphqlCancelInFlight = false;

  function clearReloadingState(): void {
    reloadingSource = null;
    if (reloadResetTimer !== undefined) {
      clearTimeout(reloadResetTimer);
      reloadResetTimer = undefined;
    }
  }

  function stopPolling(): void {
    if (pollTimer !== undefined) {
      clearInterval(pollTimer);
      pollTimer = undefined;
    }
  }

  function clearPointerUpTimer(): void {
    if (pointerUpTimer !== undefined) {
      clearTimeout(pointerUpTimer);
      pointerUpTimer = undefined;
    }
  }

  const onStorageChanged = (
    changes: { [key: string]: chrome.storage.StorageChange },
    areaName: string
  ): void => {
    if (signal.aborted || areaName !== 'session') return;
    if (!(SESSION_TEMPLATES_KEY in changes) && !(SESSION_AUTH_KEY in changes)) return;
    if (!usesGraphqlEngine() || !inBatchMode || graphqlRunActive) return;
    void updateGraphqlSteps(lastReadinessSource);
  };

  signal.addEventListener(
    'abort',
    () => {
      stopPolling();
      clearReloadingState();
      clearPointerUpTimer();
      chrome.storage.onChanged?.removeListener?.(onStorageChanged);
    },
    { once: true }
  );

  function getEffectiveEngine(source: BatchSource = activeSource): BatchEngine {
    return isLedgerSource(source) ? preferredEngine : 'scroll';
  }

  function usesGraphqlEngine(source: BatchSource = activeSource): boolean {
    return getEffectiveEngine(source) !== 'scroll';
  }

  function getEffectiveFetchMode(source: BatchSource = activeSource): FetchMode {
    return usesGraphqlEngine(source) ? fetchMode : 'recent';
  }

  function hasPendingPermissionConsent(): boolean {
    return pendingConsentEngine !== null && isLedgerSource(activeSource);
  }

  function isGraphqlRunActive(): boolean {
    return graphqlRunActive;
  }

  function hasMissingGraphqlPreconditions(): boolean {
    return usesGraphqlEngine() && !hasPendingPermissionConsent() && graphqlPreconditionsMissing;
  }

  function getLastGraphqlProgress(): GraphqlBatchProgress | undefined {
    return lastGraphqlProgress;
  }

  function getGraphqlTerminalState(source: BatchSource): 'rateLimit' | 'exhausted' | null {
    const p = lastGraphqlProgress;
    if (graphqlRunActive || !p || p.source !== source) return null;
    if (p.rateLimited) return 'rateLimit';
    if (p.status === 'done' && p.exhausted) return 'exhausted';
    return null;
  }

  function clearGraphqlTerminalNotice(persist = false): void {
    if (graphqlRunActive) return;
    lastGraphqlProgress = undefined;
    batchRateLimit?.classList.add('hidden');
    batchExhausted?.classList.add('hidden');
    if (persist) {
      void Promise.resolve(
        chrome.runtime.sendMessage({ action: 'GRAPHQL_BATCH_DISMISS_NOTICE' })
      ).catch(() => {});
    }
  }

  function selectScrollEngine(): void {
    pendingConsentEngine = null;
    batchPermissionCard?.classList.add('hidden');
    setBatchEngine('scroll');
  }

  function dismissBatchEngineConsent(restoreFocus = false): void {
    if (
      pendingConsentEngine === null &&
      (!batchPermissionCard || batchPermissionCard.classList.contains('hidden'))
    ) {
      return;
    }
    selectScrollEngine();
    if (restoreFocus) batchOptsTrigger?.focus();
  }

  // Local media in Batch Markdown blocks Zip because hundreds of images/videos
  // cannot fit through the base64 data: URL used to deliver the archive.
  function isBatchZipUnavailable(): boolean {
    return saveLocalSelect?.value !== 'off' && (batchFormatSelect?.value || 'md') === 'md';
  }

  function setBatchOptionsOpen(open: boolean, restoreFocus = false): void {
    optionsOpen = open;
    batchOptsBox?.classList.toggle('is-open', open);
    batchOptsBody?.classList.toggle('hidden', !open);
    batchOptsTrigger?.setAttribute('aria-expanded', String(open));
    if (!open && restoreFocus) batchOptsTrigger?.focus();
  }

  function updateBatchOptionsSummary(): void {
    if (!batchOptionsSummary) return;
    const effEngine =
      isLedgerSource(activeSource) && pendingConsentEngine
        ? pendingConsentEngine
        : getEffectiveEngine();
    const engineLabel = t(ENGINE_LABEL[effEngine].key, ENGINE_LABEL[effEngine].text);
    const fmt = batchFormatSelect?.value || 'md';
    const mediaVal = fmt === 'md' ? saveLocalSelect?.value || 'off' : 'off';
    const mediaLabel =
      mediaVal === 'media'
        ? t('opt_save_local_media', 'Media')
        : mediaVal === 'images'
          ? t('opt_save_local_images', 'Images')
          : t('opt_save_local_off', 'Off');
    const summaryText = `${engineLabel} · .${fmt} · ${mediaLabel}`;
    batchOptionsSummary.textContent = summaryText;
    batchOptionsSummary.title = summaryText;
  }

  function notifyChanged(): void {
    if (signal.aborted) return;
    window.dispatchEvent(new Event(POPUP_EVENTS.batchEngineChanged));
  }

  function syncFetchModeUi(): void {
    const primary = isLedgerSource(activeSource);
    const running = scrollJobActive || graphqlRunActive;
    const pendingConsent = hasPendingPermissionConsent();
    const isScroll = !usesGraphqlEngine();
    const effFetch = getEffectiveFetchMode();

    batchTaskBox?.classList.toggle('hidden', !primary);
    batchOneOffNote?.classList.toggle('hidden', primary);
    if (!primary) return;

    const scrollHint = t(SCROLL_FETCH_HINT.key, SCROLL_FETCH_HINT.text);
    const setBtn = (
      btn: HTMLButtonElement | null,
      active: boolean,
      disabled: boolean,
      scrollLocked = false
    ): void => {
      if (!btn) return;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
      btn.disabled = disabled;
      if (!disabled && scrollLocked) {
        btn.setAttribute('aria-disabled', 'true');
        btn.setAttribute('aria-describedby', 'fetch-mode-caption');
        btn.setAttribute('data-tooltip', scrollHint);
      } else {
        btn.removeAttribute('aria-disabled');
        btn.removeAttribute('aria-describedby');
        btn.removeAttribute('data-tooltip');
      }
    };
    setBtn(fetchRecent, effFetch === 'recent', running);
    setBtn(fetchResume, effFetch === 'resume', running || pendingConsent, isScroll);
    setBtn(fetchDateRangeButton, effFetch === 'dateRange', running || pendingConsent, isScroll);

    if (fetchModeCaption) {
      fetchModeCaption.textContent = isScroll
        ? t(SCROLL_FETCH_CAPTION.key, SCROLL_FETCH_CAPTION.text)
        : t(FETCH_MODE_CAPTION[effFetch].key, FETCH_MODE_CAPTION[effFetch].text);
    }
    fetchDateRange?.classList.toggle('hidden', isScroll || effFetch !== 'dateRange');
    if (fetchDateFrom) fetchDateFrom.disabled = running;
    if (fetchDateTo) fetchDateTo.disabled = running;
    if (fetchDateClear) fetchDateClear.disabled = running;
  }

  function syncTerminalNotices(): void {
    const terminal = getGraphqlTerminalState(activeSource);
    batchRateLimit?.classList.toggle('hidden', terminal !== 'rateLimit');
    batchExhausted?.classList.toggle('hidden', terminal !== 'exhausted');
  }

  // Reconciles Batch Options, Fetch mode, consent card, checklist, and flood guard.
  function applyBatchView(): void {
    const primary = isLedgerSource(activeSource);
    const running = scrollJobActive || graphqlRunActive;
    const effEngine = getEffectiveEngine();

    if (batchEngineSelect) {
      batchEngineSelect.value =
        primary && pendingConsentEngine ? pendingConsentEngine : effEngine;
      batchEngineSelect.disabled = !primary || running;
    }

    if (running) {
      surfaces.dismissScope('batch', false);
    }
    if (graphqlRunActive) btnBatch.classList.add('hidden');

    syncFetchModeUi();

    const showConsent = !running && primary && pendingConsentEngine !== null;
    batchPermissionCard?.classList.toggle('hidden', !showConsent);

    const showGraphqlExtras =
      inBatchMode && !running && primary && preferredEngine !== 'scroll' && !showConsent;
    if (!showGraphqlExtras) {
      graphqlSteps?.classList.add('hidden');
      if (!usesGraphqlEngine()) graphqlPreconditionsMissing = false;
    } else if (graphqlPreconditionsMissing) {
      graphqlSteps?.classList.remove('hidden');
    }

    syncTerminalNotices();
    updateBatchOptionsSummary();
    updateFloodHint();
  }

  function setActiveBatchSource(source: BatchSource): void {
    activeSource = source;
    if (!isLedgerSource(source)) {
      pendingConsentEngine = null;
    }
    applyBatchView();
  }

  // Proactive Download flood guard for Auto Full / Auto Fast when writing loose
  // per-post files (neither Zip nor One for all).
  function updateFloodHint(): void {
    if (!floodHint || !floodFix) return;
    const zipUnavailable = isBatchZipUnavailable();
    const zipOn = Boolean(chkZip?.checked) && !zipUnavailable;
    const running = scrollJobActive || graphqlRunActive;
    const show =
      inBatchMode &&
      !running &&
      isLedgerSource(activeSource) &&
      preferredEngine !== 'scroll' &&
      pendingConsentEngine === null &&
      batchOutputSelect.value !== 'combined' &&
      !zipOn;
    floodHint.classList.toggle('hidden', !show);
    floodFix.textContent = zipUnavailable
      ? t('flood_fix_combined', 'Use One for all')
      : t('flood_fix_zip', 'Turn on Zip');
  }

  // Apply + persist the chosen engine for primary sources (no permission prompt).
  function setBatchEngine(engine: BatchEngine): void {
    preferredEngine = engine;
    chrome.storage.local.set({ [BATCH_ENGINE_KEY]: engine });
    applyBatchView();
    notifyChanged();
  }

  function setFetchMode(fetch: FetchMode): void {
    fetchMode = fetch;
    chrome.storage.local.set({ [FETCH_MODE_KEY]: fetch });
    applyBatchView();
    notifyChanged();
  }

  async function updateGraphqlSteps(source: GraphqlBatchSource): Promise<void> {
    if (signal.aborted) return;
    if (reloadingSource && reloadingSource !== source) clearReloadingState();
    lastReadinessSource = source;
    if (graphqlRunActive || hasPendingPermissionConsent()) return;

    const page = PAGE_STEP[source];
    const pageLabel = graphqlStepPage?.querySelector('.graphql-step-label');
    const wantReposts = source === 'profile' && chkIncludeReposts.checked;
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
    if (signal.aborted || source !== lastReadinessSource || graphqlRunActive) return;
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
      const engineName = t(ENGINE_LABEL[preferredEngine].key, ENGINE_LABEL[preferredEngine].text);
      graphqlChecklistTitle.textContent =
        missingCount === 1
          ? chrome.i18n.getMessage('batch_checklist_one', [engineName]) ||
            `1 quick step for ${engineName}`
          : chrome.i18n.getMessage('batch_checklist_two', [engineName]) ||
            `2 quick steps for ${engineName}`;
    }

    // Show only missing steps; hide ready steps cleanly.
    graphqlStepPage?.classList.toggle('hidden', pageReady);
    graphqlStepTweet?.classList.toggle('hidden', tweetReady);
    graphqlSteps?.classList.toggle('hidden', missingCount === 0);

    if (wasMissing !== graphqlPreconditionsMissing) notifyChanged();
  }

  function setScrollJobActive(active: boolean): void {
    if (scrollJobActive === active) return;
    scrollJobActive = active;
    applyBatchView();
  }

  function syncBatchEngineVisibility(single: boolean): void {
    inBatchMode = !single;
    applyBatchView();
    if (
      !single &&
      !graphqlRunActive &&
      !scrollJobActive &&
      isLedgerSource(activeSource) &&
      usesGraphqlEngine(activeSource)
    ) {
      void updateGraphqlSteps(activeSource);
    }
  }

  function init(): void {
    if (!batchEngineSelect) return;

    surfaces.register({
      scope: 'batch',
      priority: SURFACE_PRIORITY.batchEngineConsent,
      isOpen: () =>
        pendingConsentEngine !== null ||
        Boolean(batchPermissionCard && !batchPermissionCard.classList.contains('hidden')),
      dismiss: dismissBatchEngineConsent,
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
        refreshXAccess((granted) => {
          if (signal.aborted) return;
          if (engine === 'scroll') {
            setBatchEngine('scroll');
          } else {
            setBatchEngine(granted ? engine : 'scroll');
          }
        });
      }
    );

    // Keep engine state synchronized with shared X-access permission cache
    // (grants from Save locally -> Media, chrome.permissions.onAdded, onRemoved).
    onXAccessChange((granted) => {
      if (signal.aborted) return;
      if (granted) {
        if (pendingConsentEngine) {
          const target = pendingConsentEngine;
          pendingConsentEngine = null;
          batchPermissionCard?.classList.add('hidden');
          setBatchEngine(target);
        }
      } else if (!graphqlRunActive && preferredEngine !== 'scroll') {
        pendingConsentEngine = null;
        setBatchEngine('scroll');
      }
    });

    // Collapsible 2x2 Options trigger + outside-click auto-collapse.
    // When clicking an interactive element positioned *below* #batch-opts-box
    // (e.g. Allow & continue, Reload, Turn on Zip, primary CTA), defer collapse
    // until after click so shrinking Options never shifts the target button out
    // from under the pointer mid-click.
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

    // Batch engine <select> inside Options grid.
    batchEngineSelect.addEventListener(
      'change',
      () => {
        if (scrollJobActive || graphqlRunActive || !isLedgerSource(activeSource)) return;
        const val = batchEngineSelect.value as BatchEngine;
        if (val === 'scroll') {
          pendingConsentEngine = null;
          batchPermissionCard?.classList.add('hidden');
          setBatchEngine('scroll');
          return;
        }
        if (hasXAccess()) {
          pendingConsentEngine = null;
          batchPermissionCard?.classList.add('hidden');
          setBatchEngine(val);
          return;
        }
        // Permission missing: dismiss other Batch surfaces (Options, Media
        // consent, Reset confirm) so the inline local-first consent card
        // appears cleanly in view; request synchronously on Allow click.
        surfaces.dismissScope('batch', false);
        pendingConsentEngine = val;
        applyBatchView();
        notifyChanged();
      },
      { signal }
    );

    // Pre-permission consent actions. chrome.permissions.request() MUST run
    // synchronously inside this click handler for Firefox user-gesture parity.
    btnPermissionAllow?.addEventListener(
      'click',
      () => {
        const targetEngine = pendingConsentEngine;
        if (!targetEngine) return;
        requestXAccess({
          onOptimistic: () => {
            chrome.storage.local.set({ [BATCH_ENGINE_KEY]: targetEngine });
          },
          onResult: (granted) => {
            pendingConsentEngine = null;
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

    btnUseScroll?.addEventListener('click', () => selectScrollEngine(), { signal });

    btnFixStepPage?.addEventListener(
      'click',
      async () => {
        if (reloadingSource === lastReadinessSource) return;
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (signal.aborted) return;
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
          const targetUrl = SOURCE_OPEN_URLS[lastReadinessSource];
          if (tab?.id && onX) await chrome.tabs.update(tab.id, { url: targetUrl });
          else await chrome.tabs.create({ url: targetUrl });
          if (signal.aborted) return;
          window.close();
        }
      },
      { signal }
    );

    chrome.storage.onChanged?.addListener(onStorageChanged);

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
        notifyChanged();
      },
      { signal }
    );

    btnExhaustedDismiss?.addEventListener(
      'click',
      () => {
        clearGraphqlTerminalNotice(true);
        notifyChanged();
      },
      { signal }
    );

    // Date-range filter: restore, normalize inverted bounds (without cross-locking
    // native calendar pickers via min/max), persist on change, and clear.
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

    // Fetch mode: restore, then toggle on click.
    chrome.storage.local.get(FETCH_MODE_KEY, (res) => {
      if (signal.aborted) return;
      const saved = res[FETCH_MODE_KEY];
      setFetchMode(saved === 'resume' || saved === 'dateRange' ? saved : 'recent');
    });

    floodFix?.addEventListener(
      'click',
      () => {
        if (isBatchZipUnavailable()) {
          batchOutputSelect.value = 'combined';
          batchOutputSelect.dispatchEvent(new Event('change'));
        } else {
          chkZip.checked = true;
          chkZip.dispatchEvent(new Event('change'));
        }
      },
      { signal }
    );

    const handleFetchModeClick = (mode: FetchMode): void => {
      if (scrollJobActive || graphqlRunActive || hasPendingPermissionConsent()) return;
      if (mode !== 'recent' && !usesGraphqlEngine()) {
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
  }

  // ─── GraphQL export run + progress polling ────────────────────────────

  async function startGraphqlExport(
    source: GraphqlBatchSource,
    handle?: string
  ): Promise<void> {
    btnBatch.disabled = true;
    clearGraphqlTerminalNotice();
    const dateMode = fetchMode === 'dateRange';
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
        expandThreads: preferredEngine !== 'autoFast',
        paginate: fetchMode,
      })) as GraphqlBatchStartResponse | undefined;
    } catch {
      resp = undefined;
    }
    if (signal.aborted) return;
    if (!resp?.success) {
      btnBatch.disabled = false;
      btnBatch.classList.remove('hidden');
      showProgressMessage(
        resp?.error || t('batch_auto_start_failed', 'Could not start Auto Full/Auto Fast export.'),
        true
      );
      return;
    }
    graphqlRunActive = true;
    applyBatchView();
    startPolling();
  }

  async function cancelGraphqlRun(): Promise<void> {
    if (graphqlCancelInFlight) return;
    graphqlCancelInFlight = true;
    btnBatchCancel.disabled = true;
    try {
      await chrome.runtime.sendMessage({ action: 'GRAPHQL_BATCH_CANCEL' });
    } catch {
      // background unreachable — the next poll reflects reality
    } finally {
      graphqlCancelInFlight = false;
      if (!signal.aborted) btnBatchCancel.disabled = false;
    }
  }

  function showProgressMessage(text: string, isError = false): void {
    batchProgress.classList.remove('hidden');
    batchProgress.classList.toggle('is-error', isError);
    batchProgress.setAttribute('role', isError ? 'alert' : 'status');
    batchProgressText.textContent = text;
    batchProgressCount.classList.add('hidden');
    batchBar.classList.add('hidden');
    batchBar.classList.remove('indeterminate', 'is-paused');
    batchBarFill.classList.remove('is-paused');
    batchProgressActions.classList.add('hidden');
  }

  function startPolling(): void {
    if (signal.aborted) return;
    stopPolling();
    void poll();
    pollTimer = setInterval(() => void poll(), GRAPHQL_POLL_MS);
  }

  async function poll(): Promise<void> {
    if (signal.aborted) return;
    let progress: GraphqlBatchProgress | undefined;
    try {
      const resp = (await chrome.runtime.sendMessage({
        action: 'GRAPHQL_BATCH_STATUS',
      })) as GraphqlBatchStatusResponse | undefined;
      progress = resp?.progress;
    } catch {
      return;
    }
    if (signal.aborted || !progress) return;
    render(progress);
    if (progress.status !== 'running') {
      stopPolling();
      graphqlRunActive = false;
      applyBatchView();
      notifyChanged();
    }
  }

  function render(p: GraphqlBatchProgress): void {
    lastGraphqlProgress = p;
    const running = p.status === 'running';
    const showRateLimit = !running && Boolean(p.rateLimited);
    const showExhausted = !running && !showRateLimit && p.status === 'done' && Boolean(p.exhausted);

    if (showRateLimit && batchRateLimitTitle) {
      batchRateLimitTitle.textContent =
        p.exported > 0
          ? chrome.i18n.getMessage('batch_rate_limit_title', [p.exported.toLocaleString()]) ||
            `Stopped for X rate limit — ${p.exported.toLocaleString()} exported`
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
            ? chrome.i18n.getMessage('batch_exhausted_body_exported', [
                who,
                p.exported.toLocaleString(),
              ]) ||
              `Reached the end of ${who}. Exported ${p.exported.toLocaleString()} posts; no older posts remain.`
            : chrome.i18n.getMessage('batch_exhausted_body_empty', [who]) ||
              `Reached the end of ${who}. No older posts remain to backfill.`;
      }
    }
    syncTerminalNotices();

    btnBatch.classList.toggle('hidden', running);
    graphqlSteps?.classList.add('hidden');
    batchProgress.classList.toggle('is-error', p.status === 'error');
    batchProgress.setAttribute('role', p.status === 'error' ? 'alert' : 'status');

    const who = graphqlRunSourceLabel(p);
    const skippedWord = t('batch_skipped', 'skipped');
    const exportedWord = t('batch_exported', 'exported');

    if (running) {
      batchProgress.classList.remove('hidden');
      const phaseText = localizeGraphqlPhase(p.phase);
      batchProgressText.textContent =
        who && phaseText
          ? `${who} · ${phaseText}`
          : who
            ? chrome.i18n.getMessage('batch_exporting_source', [who]) || `Exporting ${who}…`
            : phaseText;
      batchProgressCount.textContent =
        p.total > 0
          ? `${p.done.toLocaleString()} / ${p.total.toLocaleString()}`
          : `${p.done.toLocaleString()}${p.skipped ? ` · ${p.skipped.toLocaleString()} ${skippedWord}` : ''}`;
      batchProgressCount.classList.remove('hidden');
      batchBar.classList.remove('hidden', 'is-paused');
      batchBarFill.classList.remove('is-paused');
      if (p.total > 0) {
        const ratio = Math.min(1, p.done / p.total);
        batchBar.classList.remove('indeterminate');
        batchBar.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
        batchBarFill.style.transform = `scaleX(${ratio.toFixed(4)})`;
      } else {
        batchBar.classList.add('indeterminate');
        batchBar.removeAttribute('aria-valuenow');
        batchBarFill.style.transform = '';
      }
      batchProgressActions.classList.remove('hidden');
      batchProgressNote.textContent = t('batch_stopping_keeps', 'Stopping keeps saved files.');
      batchControls?.classList.remove('hidden');
      btnBatchPause.classList.add('hidden'); // Auto Full/Auto Fast have no pause
      btnBatchCancel.classList.remove('hidden');
      notifyChanged();
    } else if (showRateLimit || showExhausted) {
      batchProgress.classList.add('hidden');
    } else if (p.status === 'done' || p.status === 'cancelled') {
      const prefix = who ? `${who} · ` : '';
      const label =
        p.status === 'cancelled' ? t('batch_cancelled', 'Stopped') : t('batch_done', 'Done');
      const skipped = p.skipped ? ` · ${p.skipped.toLocaleString()} ${skippedWord}` : '';
      showProgressMessage(
        `${prefix}${label} — ${p.exported.toLocaleString()} ${exportedWord}${skipped}`
      );
    } else if (p.status === 'error') {
      showProgressMessage(p.error || t('batch_auto_failed', 'Auto Full/Auto Fast export failed'), true);
    }
  }

  async function resumeGraphqlRunIfActive(): Promise<{
    active: boolean;
    source?: GraphqlBatchSource;
  }> {
    if (signal.aborted) return { active: false };
    let p: GraphqlBatchProgress | undefined;
    try {
      const resp = (await chrome.runtime.sendMessage({
        action: 'GRAPHQL_BATCH_STATUS',
      })) as GraphqlBatchStatusResponse | undefined;
      p = resp?.progress;
    } catch {
      return { active: false };
    }
    if (signal.aborted) return { active: false };
    if (p?.status !== 'running') {
      if (p && (p.rateLimited || p.exhausted)) {
        render(p);
      }
      return { active: false };
    }
    graphqlRunActive = true;
    applyBatchView();
    startPolling();
    return { active: true, source: p.source };
  }

  return {
    init,
    usesGraphqlEngine,
    getEffectiveFetchMode,
    hasPendingPermissionConsent,
    isGraphqlRunActive,
    hasMissingGraphqlPreconditions,
    getLastGraphqlProgress,
    getGraphqlTerminalState,
    clearGraphqlTerminalNotice,
    updateBatchOptionsSummary,
    setActiveBatchSource,
    updateFloodHint,
    updateGraphqlSteps,
    setScrollJobActive,
    syncBatchEngineVisibility,
    startGraphqlExport,
    cancelGraphqlRun,
    showProgressMessage,
    resumeGraphqlRunIfActive,
  };
}

export type BatchEngineUi = ReturnType<typeof createBatchEngineUi>;
