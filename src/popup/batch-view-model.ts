// Pure view-model derivation for the popup Batch Export view.
// Derives Readiness Strip, Fetch mode controls & scroll-locks, Batch Options,
// consent/recovery notices, flood hint, and primary CTA from one state model
// with zero DOM or Chrome API dependencies.

import { isLedgerSource } from '../shared/storage-keys';
import type { BatchFormat, BatchOutput } from '../shared/settings';
import { X_SOURCE_URLS, type XPageSource } from '../shared/x-routes';
import type {
  BatchEngine,
  BatchSource,
  FetchMode,
  GraphqlBatchProgress,
  ScrollBatchStatusResponse,
} from '../types/messages';
import type { SaveLocal } from './settings-form';

export type ScrollJobSnapshot = NonNullable<ScrollBatchStatusResponse['job']>;

export interface BatchHarvestState {
  source: XPageSource | null;
  handle?: string;
  loadedCount: number;
  freshCount: number;
  skippedCount: number;
  unreachable: boolean;
}

export interface BatchViewState {
  inBatchMode: boolean;
  activeSource: BatchSource;
  preferredEngine: BatchEngine;
  pendingConsentEngine: 'autoFull' | 'autoFast' | null;
  fetchMode: FetchMode;
  batchFormat: BatchFormat;
  batchOutput: BatchOutput;
  batchZip: boolean;
  saveLocal: SaveLocal;
  includeReposts: boolean;
  graphqlPreconditionsMissing: boolean;
  pageIsX: boolean;
  pageHandle?: string;
  scrollJobActive: boolean;
  lastScrollJob?: ScrollJobSnapshot;
  graphqlRunActive: boolean;
  lastGraphqlProgress?: GraphqlBatchProgress;
  activeExportedCount: number;
  runningSourceExportedCount?: number;
  harvest: BatchHarvestState;
  resetQueueInFlight: boolean;
}

export type ReadinessStateKind =
  | 'running'
  | 'paused'
  | 'rateLimit'
  | 'complete'
  | 'catchUp'
  | 'backfill'
  | 'dateRange'
  | 'scroll';

export interface FetchModeButtonModel {
  active: boolean;
  disabled: boolean;
  scrollLocked: boolean;
}

export type CtaLabelKind =
  | 'task'
  | 'completeSteps'
  | 'select'
  | 'timeline'
  | 'goBookmarks'
  | 'goLikes'
  | 'goTimeline'
  | 'addToQueue';

export type CtaTooltipKind =
  | 'running'
  | 'graphqlBookmarks'
  | 'graphqlLikes'
  | 'graphqlProfile'
  | 'graphqlProfileReposts'
  | 'select'
  | 'openX'
  | 'reload'
  | 'openBookmarks'
  | 'openProfile'
  | 'openLikes'
  | 'openTimeline'
  | 'addToQueue'
  | 'scrollBookmarks'
  | 'scrollLikes'
  | 'scrollProfile'
  | 'scrollProfileReposts'
  | 'scrollTimeline';

export type BatchZipDisabledReason = 'combined' | 'media' | null;

export interface BatchViewModel {
  isPrimary: boolean;
  running: boolean;
  effectiveEngine: BatchEngine;
  usesGraphql: boolean;
  effectiveFetchMode: FetchMode;
  hasPendingConsent: boolean;
  hasMissingPreconditions: boolean;
  terminalState: 'rateLimit' | 'exhausted' | null;
  readiness: {
    displaySource: BatchSource;
    stateKind: ReadinessStateKind;
    pillTone: 'ready' | 'run' | 'warn';
    countKind: 'archived' | 'loaded';
    count: number;
    showResetLedger: boolean;
    resetLedgerDisabled: boolean;
    showResetQueue: boolean;
    resetQueueDisabled: boolean;
  };
  fetchControls: {
    showTaskBox: boolean;
    showOneOffNote: boolean;
    recent: FetchModeButtonModel;
    resume: FetchModeButtonModel;
    dateRange: FetchModeButtonModel;
    captionKind: 'scroll' | FetchMode;
    showDateRange: boolean;
    dateInputsDisabled: boolean;
  };
  options: {
    engineSelectValue: BatchEngine;
    engineSelectDisabled: boolean;
    csvLocked: boolean;
    effectiveOutput: BatchOutput;
    saveLocalDisabled: boolean;
    showCsvLockNote: boolean;
    showMediaMdNote: boolean;
    zipChecked: boolean;
    zipDisabled: boolean;
    zipDisabledReason: BatchZipDisabledReason;
    showRepostsRow: boolean;
    summaryEngine: BatchEngine;
    summaryFormat: BatchFormat;
    summarySaveLocal: SaveLocal;
    summaryZipActive: boolean;
  };
  notices: {
    showEngineConsent: boolean;
    showGraphqlSteps: boolean;
    showRateLimit: boolean;
    showExhausted: boolean;
    floodHint: {
      show: boolean;
      fixAction: 'zip' | 'combined';
    };
  };
  cta: {
    visible: boolean;
    enabled: boolean;
    appendable: boolean;
    openTarget?: string;
    labelKind: CtaLabelKind;
    targetSource: BatchSource;
    targetHandle?: string;
    countSuffix: { count: number; isNew: boolean } | null;
    tooltipKind: CtaTooltipKind;
  };
}

function deriveTerminalState(state: BatchViewState): 'rateLimit' | 'exhausted' | null {
  const p = state.lastGraphqlProgress;
  if (state.graphqlRunActive || !p || p.source !== state.activeSource) return null;
  if (p.rateLimited) return 'rateLimit';
  if (p.status === 'done' && p.exhausted) return 'exhausted';
  return null;
}

function deriveEffectiveLoadedCount(state: BatchViewState, isPrimary: boolean, usesGraphql: boolean): number {
  if (!state.scrollJobActive && usesGraphql && isPrimary) return 0;
  if (state.activeSource === 'selection') {
    return state.pageIsX && !state.harvest.unreachable ? state.harvest.loadedCount : 0;
  }
  if (state.harvest.unreachable && state.pageIsX) return 0;
  if (state.harvest.source !== state.activeSource) return 0;
  return state.harvest.loadedCount;
}

function deriveCta(
  state: BatchViewState,
  isPrimary: boolean,
  usesGraphql: boolean,
  hasPendingConsent: boolean,
  hasMissingPreconditions: boolean
): BatchViewModel['cta'] {
  const { activeSource, harvest, pageIsX, pageHandle, scrollJobActive, lastScrollJob, graphqlRunActive } =
    state;

  const finalize = (draft: {
    enabled: boolean;
    appendable?: boolean;
    openTarget?: string;
    labelKind: CtaLabelKind;
    targetHandle?: string;
    countSuffix?: { count: number; isNew: boolean } | null;
    tooltipKind: CtaTooltipKind;
  }): BatchViewModel['cta'] => {
    const appendable = draft.appendable ?? false;
    const hidden = graphqlRunActive || (scrollJobActive && (!appendable || !draft.enabled));
    return {
      visible: !hidden,
      enabled: hidden ? false : draft.enabled,
      appendable,
      openTarget: draft.openTarget,
      labelKind: draft.labelKind,
      targetSource: activeSource,
      targetHandle: draft.targetHandle,
      countSuffix: draft.countSuffix ?? null,
      tooltipKind: hidden ? 'running' : draft.tooltipKind,
    };
  };

  // GraphQL idle path
  if (!scrollJobActive && usesGraphql && isPrimary) {
    const tooltipKind: CtaTooltipKind =
      activeSource === 'profile'
        ? state.includeReposts
          ? 'graphqlProfileReposts'
          : 'graphqlProfile'
        : activeSource === 'likes'
          ? 'graphqlLikes'
          : 'graphqlBookmarks';
    return finalize({
      enabled: !graphqlRunActive && !hasPendingConsent && !hasMissingPreconditions,
      labelKind: !hasPendingConsent && hasMissingPreconditions ? 'completeSteps' : 'task',
      targetHandle: activeSource === 'profile' ? pageHandle : undefined,
      tooltipKind,
    });
  }

  // Scroll Selection
  if (activeSource === 'selection') {
    return finalize({
      enabled: pageIsX,
      labelKind: 'select',
      tooltipKind: pageIsX ? 'select' : 'openX',
    });
  }

  // Scroll unreachable content script on x.com
  if (harvest.unreachable && pageIsX) {
    return finalize({
      enabled: !hasPendingConsent,
      labelKind: isPrimary ? 'task' : 'timeline',
      targetHandle: activeSource === 'profile' ? pageHandle : undefined,
      tooltipKind: 'reload',
    });
  }

  // Scroll wrong page
  if (harvest.source !== activeSource) {
    if (activeSource === 'bookmarks') {
      return finalize({
        enabled: !hasPendingConsent,
        openTarget: X_SOURCE_URLS.bookmarks,
        labelKind: 'goBookmarks',
        tooltipKind: 'openBookmarks',
      });
    }
    if (activeSource === 'profile') {
      return finalize({
        enabled: false,
        labelKind: 'task',
        tooltipKind: 'openProfile',
      });
    }
    if (activeSource === 'likes') {
      return finalize({
        enabled: !hasPendingConsent,
        openTarget: X_SOURCE_URLS.likes,
        labelKind: 'goLikes',
        tooltipKind: 'openLikes',
      });
    }
    return finalize({
      enabled: true,
      openTarget: X_SOURCE_URLS.timeline,
      labelKind: 'goTimeline',
      tooltipKind: 'openTimeline',
    });
  }

  // Scroll on matching source
  const onSameSourceJob =
    scrollJobActive &&
    lastScrollJob?.origin === activeSource &&
    (activeSource !== 'profile' || (lastScrollJob?.handle ?? '') === (harvest.handle ?? ''));

  const countSuffix =
    onSameSourceJob || harvest.skippedCount > 0
      ? { count: harvest.freshCount, isNew: true }
      : harvest.freshCount > 0
        ? { count: harvest.freshCount, isNew: false }
        : null;

  const tooltipKind: CtaTooltipKind = onSameSourceJob
    ? 'addToQueue'
    : activeSource === 'profile'
      ? state.includeReposts
        ? 'scrollProfileReposts'
        : 'scrollProfile'
      : activeSource === 'likes'
        ? 'scrollLikes'
        : activeSource === 'timeline'
          ? 'scrollTimeline'
          : 'scrollBookmarks';

  return finalize({
    enabled: !hasPendingConsent && harvest.freshCount > 0,
    appendable: onSameSourceJob,
    labelKind: onSameSourceJob ? 'addToQueue' : isPrimary ? 'task' : 'timeline',
    targetHandle: harvest.handle,
    countSuffix,
    tooltipKind,
  });
}

export function deriveBatchViewModel(state: BatchViewState): BatchViewModel {
  const isPrimary = isLedgerSource(state.activeSource);
  const running = state.scrollJobActive || state.graphqlRunActive;
  const effectiveEngine: BatchEngine = isPrimary ? state.preferredEngine : 'scroll';
  const usesGraphql = effectiveEngine !== 'scroll';
  const effectiveFetchMode: FetchMode = usesGraphql ? state.fetchMode : 'recent';
  const hasPendingConsent = state.pendingConsentEngine !== null && isPrimary;
  const hasMissingPreconditions =
    usesGraphql && !hasPendingConsent && state.graphqlPreconditionsMissing;
  const terminalState = deriveTerminalState(state);

  // ─── Readiness Strip ──────────────────────────────────────────────
  const scrollRunning = state.scrollJobActive && state.lastScrollJob !== undefined;
  const gqlRunning = state.graphqlRunActive && state.lastGraphqlProgress !== undefined;

  let displaySource: BatchSource = state.activeSource;
  let stateKind: ReadinessStateKind;
  let pillTone: 'ready' | 'run' | 'warn' = 'ready';

  if (scrollRunning) {
    displaySource = state.lastScrollJob!.origin ?? state.activeSource;
    const paused = state.lastScrollJob!.status === 'paused';
    stateKind = paused ? 'paused' : 'running';
    pillTone = paused ? 'warn' : 'run';
  } else if (gqlRunning) {
    displaySource = state.lastGraphqlProgress!.source ?? state.activeSource;
    stateKind = 'running';
    pillTone = 'run';
  } else if (terminalState === 'rateLimit') {
    stateKind = 'rateLimit';
    pillTone = 'warn';
  } else if (terminalState === 'exhausted') {
    stateKind = 'complete';
  } else if (isPrimary) {
    stateKind =
      effectiveFetchMode === 'resume'
        ? 'backfill'
        : effectiveFetchMode === 'dateRange'
          ? 'dateRange'
          : 'catchUp';
  } else {
    stateKind = 'scroll';
  }

  const effectiveLoadedCount = deriveEffectiveLoadedCount(state, isPrimary, usesGraphql);
  const displayIsPrimary = isLedgerSource(displaySource);
  const countKind: 'archived' | 'loaded' = displayIsPrimary ? 'archived' : 'loaded';
  const count = displayIsPrimary
    ? displaySource === state.activeSource
      ? state.activeExportedCount
      : (state.runningSourceExportedCount ?? 0)
    : displaySource === state.activeSource
      ? effectiveLoadedCount
      : (state.lastScrollJob?.total ?? 0);

  const showResetLedger = displayIsPrimary && count > 0;
  const resetLedgerDisabled = !showResetLedger || running;
  const showResetQueue =
    !running &&
    !hasPendingConsent &&
    state.activeSource !== 'selection' &&
    !usesGraphql &&
    effectiveLoadedCount > 0;
  const resetQueueDisabled = !showResetQueue || state.resetQueueInFlight;

  // ─── Fetch mode controls ──────────────────────────────────────────
  const isScroll = !usesGraphql;
  const secondaryDisabled = running || hasPendingConsent;
  const secondaryScrollLocked = !secondaryDisabled && isScroll;

  // ─── Batch Options ────────────────────────────────────────────────
  const csvLocked = state.batchFormat === 'csv';
  const effectiveOutput: BatchOutput = csvLocked ? 'combined' : state.batchOutput;
  const saveLocalDisabled = state.batchFormat !== 'md';
  const summaryEngine: BatchEngine =
    isPrimary && state.pendingConsentEngine ? state.pendingConsentEngine : effectiveEngine;
  const summarySaveLocal: SaveLocal = saveLocalDisabled ? 'off' : state.saveLocal;

  // ─── Notices & Flood hint ─────────────────────────────────────────
  const showEngineConsent = !running && hasPendingConsent;
  const showGraphqlExtras =
    state.inBatchMode &&
    !running &&
    isPrimary &&
    state.preferredEngine !== 'scroll' &&
    !showEngineConsent;
  const showGraphqlSteps = showGraphqlExtras && state.graphqlPreconditionsMissing;

  const zipCombinedLocked = effectiveOutput === 'combined';
  const zipMediaLocked = state.saveLocal !== 'off' && state.batchFormat === 'md';
  const zipDisabledReason: BatchZipDisabledReason = zipCombinedLocked
    ? 'combined'
    : zipMediaLocked
      ? 'media'
      : null;
  const zipDisabled = zipDisabledReason !== null;
  const zipEffective = state.batchZip && !zipDisabled;
  const showFloodHint =
    state.inBatchMode &&
    !running &&
    isPrimary &&
    state.preferredEngine !== 'scroll' &&
    state.pendingConsentEngine === null &&
    effectiveOutput !== 'combined' &&
    !zipEffective;

  // ─── Primary CTA ──────────────────────────────────────────────────
  const cta = deriveCta(
    state,
    isPrimary,
    usesGraphql,
    hasPendingConsent,
    hasMissingPreconditions
  );

  return {
    isPrimary,
    running,
    effectiveEngine,
    usesGraphql,
    effectiveFetchMode,
    hasPendingConsent,
    hasMissingPreconditions,
    terminalState,
    readiness: {
      displaySource,
      stateKind,
      pillTone,
      countKind,
      count,
      showResetLedger,
      resetLedgerDisabled,
      showResetQueue,
      resetQueueDisabled,
    },
    fetchControls: {
      showTaskBox: isPrimary,
      showOneOffNote: !isPrimary,
      recent: {
        active: effectiveFetchMode === 'recent',
        disabled: running,
        scrollLocked: false,
      },
      resume: {
        active: effectiveFetchMode === 'resume',
        disabled: secondaryDisabled,
        scrollLocked: secondaryScrollLocked,
      },
      dateRange: {
        active: effectiveFetchMode === 'dateRange',
        disabled: secondaryDisabled,
        scrollLocked: secondaryScrollLocked,
      },
      captionKind: isScroll ? 'scroll' : effectiveFetchMode,
      showDateRange: !isScroll && effectiveFetchMode === 'dateRange',
      dateInputsDisabled: running,
    },
    options: {
      engineSelectValue: summaryEngine,
      engineSelectDisabled: !isPrimary || running,
      csvLocked,
      effectiveOutput,
      saveLocalDisabled,
      showCsvLockNote: csvLocked,
      showMediaMdNote: saveLocalDisabled,
      zipChecked: state.batchZip,
      zipDisabled,
      zipDisabledReason,
      showRepostsRow: state.activeSource === 'profile',
      summaryEngine,
      summaryFormat: state.batchFormat,
      summarySaveLocal,
      summaryZipActive: zipEffective,
    },
    notices: {
      showEngineConsent,
      showGraphqlSteps,
      showRateLimit: terminalState === 'rateLimit',
      showExhausted: terminalState === 'exhausted',
      floodHint: {
        show: showFloodHint,
        fixAction: zipMediaLocked ? 'combined' : 'zip',
      },
    },
    cta,
  };
}
