import { describe, expect, it } from 'vitest';
import {
  deriveBatchViewModel,
  type BatchViewState,
} from '../src/popup/batch-view-model';

function makeState(overrides: Partial<BatchViewState> = {}): BatchViewState {
  return {
    inBatchMode: true,
    activeSource: 'bookmarks',
    preferredEngine: 'scroll',
    pendingConsentEngine: null,
    fetchMode: 'recent',
    batchFormat: 'md',
    batchOutput: 'separate',
    batchZip: false,
    saveLocal: 'off',
    includeReposts: false,
    graphqlPreconditionsMissing: false,
    pageIsX: true,
    pageHandle: undefined,
    scrollJobActive: false,
    lastScrollJob: undefined,
    graphqlRunActive: false,
    lastGraphqlProgress: undefined,
    activeExportedCount: 0,
    runningSourceExportedCount: undefined,
    harvest: {
      source: 'bookmarks',
      handle: undefined,
      loadedCount: 0,
      freshCount: 0,
      skippedCount: 0,
      unreachable: false,
    },
    resetQueueInFlight: false,
    ...overrides,
  };
}

describe('deriveBatchViewModel — readiness strip', () => {
  it('shows primary source idle fetch mode, archived count, and Reset ledger visibility', () => {
    const idleEmpty = deriveBatchViewModel(
      makeState({ activeSource: 'bookmarks', activeExportedCount: 0 })
    );
    expect(idleEmpty.readiness).toMatchObject({
      displaySource: 'bookmarks',
      stateKind: 'catchUp',
      pillTone: 'ready',
      countKind: 'archived',
      count: 0,
      showResetLedger: false,
      resetLedgerDisabled: true,
    });

    const backfillWithHistory = deriveBatchViewModel(
      makeState({
        activeSource: 'likes',
        preferredEngine: 'autoFull',
        fetchMode: 'resume',
        activeExportedCount: 42,
      })
    );
    expect(backfillWithHistory.readiness).toMatchObject({
      displaySource: 'likes',
      stateKind: 'backfill',
      pillTone: 'ready',
      countKind: 'archived',
      count: 42,
      showResetLedger: true,
      resetLedgerDisabled: false,
    });

    const dateRange = deriveBatchViewModel(
      makeState({
        activeSource: 'profile',
        preferredEngine: 'autoFast',
        fetchMode: 'dateRange',
        activeExportedCount: 5,
      })
    );
    expect(dateRange.readiness.stateKind).toBe('dateRange');
  });

  it('shows Scroll-only source loaded count and hides Reset ledger', () => {
    const vm = deriveBatchViewModel(
      makeState({
        activeSource: 'timeline',
        preferredEngine: 'autoFull',
        harvest: {
          source: 'timeline',
          loadedCount: 18,
          freshCount: 18,
          skippedCount: 0,
          unreachable: false,
        },
      })
    );
    expect(vm.readiness).toMatchObject({
      displaySource: 'timeline',
      stateKind: 'scroll',
      pillTone: 'ready',
      countKind: 'loaded',
      count: 18,
      showResetLedger: false,
      resetLedgerDisabled: true,
      showResetQueue: true,
      resetQueueDisabled: false,
    });
  });

  it('reflects active Scroll running/paused runs and disables Reset ledger while running', () => {
    const running = deriveBatchViewModel(
      makeState({
        activeSource: 'bookmarks',
        activeExportedCount: 10,
        runningSourceExportedCount: 25,
        scrollJobActive: true,
        lastScrollJob: {
          id: 'job-1',
          status: 'running',
          origin: 'likes',
          total: 20,
          completed: 5,
          failed: 0,
          queuedIds: [],
        },
      })
    );
    expect(running.readiness).toMatchObject({
      displaySource: 'likes',
      stateKind: 'running',
      pillTone: 'run',
      countKind: 'archived',
      count: 25,
      showResetLedger: true,
      resetLedgerDisabled: true,
      showResetQueue: false,
    });

    const paused = deriveBatchViewModel(
      makeState({
        activeSource: 'bookmarks',
        scrollJobActive: true,
        lastScrollJob: {
          id: 'job-2',
          status: 'paused',
          origin: 'timeline',
          total: 12,
          completed: 4,
          failed: 0,
          queuedIds: [],
        },
      })
    );
    expect(paused.readiness).toMatchObject({
      displaySource: 'timeline',
      stateKind: 'paused',
      pillTone: 'warn',
      countKind: 'loaded',
      count: 12,
    });
  });

  it('reflects active GraphQL runs and per-source rateLimit / exhausted terminal states', () => {
    const running = deriveBatchViewModel(
      makeState({
        activeSource: 'bookmarks',
        preferredEngine: 'autoFull',
        graphqlRunActive: true,
        activeExportedCount: 3,
        runningSourceExportedCount: 19,
        lastGraphqlProgress: {
          status: 'running',
          source: 'profile',
          handle: 'alice',
          phase: 'Fetching posts…',
          done: 4,
          total: 10,
          exported: 4,
          skipped: 0,
        },
      })
    );
    expect(running.readiness).toMatchObject({
      displaySource: 'profile',
      stateKind: 'running',
      pillTone: 'run',
      count: 19,
      resetLedgerDisabled: true,
    });

    const rateLimited = deriveBatchViewModel(
      makeState({
        activeSource: 'bookmarks',
        preferredEngine: 'autoFull',
        lastGraphqlProgress: {
          status: 'done',
          source: 'bookmarks',
          phase: 'Done',
          done: 10,
          total: 10,
          exported: 10,
          skipped: 0,
          rateLimited: true,
        },
      })
    );
    expect(rateLimited.readiness).toMatchObject({
      stateKind: 'rateLimit',
      pillTone: 'warn',
    });
    expect(rateLimited.notices.showRateLimit).toBe(true);
    expect(rateLimited.notices.showExhausted).toBe(false);

    // Switching to another source does not leak Bookmarks' terminal state
    const otherSource = deriveBatchViewModel(
      makeState({
        activeSource: 'likes',
        preferredEngine: 'autoFull',
        lastGraphqlProgress: {
          status: 'done',
          source: 'bookmarks',
          phase: 'Done',
          done: 10,
          total: 10,
          exported: 10,
          skipped: 0,
          rateLimited: true,
        },
      })
    );
    expect(otherSource.readiness.stateKind).toBe('catchUp');
    expect(otherSource.notices.showRateLimit).toBe(false);

    const exhausted = deriveBatchViewModel(
      makeState({
        activeSource: 'bookmarks',
        preferredEngine: 'autoFull',
        lastGraphqlProgress: {
          status: 'done',
          source: 'bookmarks',
          phase: 'Done',
          done: 10,
          total: 10,
          exported: 10,
          skipped: 0,
          exhausted: true,
        },
      })
    );
    expect(exhausted.readiness).toMatchObject({
      stateKind: 'complete',
      pillTone: 'ready',
    });
    expect(exhausted.notices.showExhausted).toBe(true);
  });

  it('shows Reset queue only for idle Scroll non-selection sources with loaded posts', () => {
    const shown = deriveBatchViewModel(
      makeState({
        activeSource: 'bookmarks',
        preferredEngine: 'scroll',
        harvest: { source: 'bookmarks', loadedCount: 4, freshCount: 4, skippedCount: 0, unreachable: false },
      })
    );
    expect(shown.readiness.showResetQueue).toBe(true);
    expect(shown.readiness.resetQueueDisabled).toBe(false);

    const inFlight = deriveBatchViewModel(
      makeState({
        activeSource: 'bookmarks',
        preferredEngine: 'scroll',
        harvest: { source: 'bookmarks', loadedCount: 4, freshCount: 4, skippedCount: 0, unreachable: false },
        resetQueueInFlight: true,
      })
    );
    expect(inFlight.readiness.showResetQueue).toBe(true);
    expect(inFlight.readiness.resetQueueDisabled).toBe(true);

    const hiddenOnSelection = deriveBatchViewModel(
      makeState({
        activeSource: 'selection',
        harvest: { source: 'bookmarks', loadedCount: 4, freshCount: 4, skippedCount: 0, unreachable: false },
      })
    );
    expect(hiddenOnSelection.readiness.showResetQueue).toBe(false);

    const hiddenOnGraphql = deriveBatchViewModel(
      makeState({
        activeSource: 'bookmarks',
        preferredEngine: 'autoFull',
        harvest: { source: 'bookmarks', loadedCount: 4, freshCount: 4, skippedCount: 0, unreachable: false },
      })
    );
    expect(hiddenOnGraphql.readiness.showResetQueue).toBe(false);

    const hiddenOnConsent = deriveBatchViewModel(
      makeState({
        activeSource: 'bookmarks',
        preferredEngine: 'scroll',
        pendingConsentEngine: 'autoFull',
        harvest: { source: 'bookmarks', loadedCount: 4, freshCount: 4, skippedCount: 0, unreachable: false },
      })
    );
    expect(hiddenOnConsent.readiness.showResetQueue).toBe(false);
  });
});

describe('deriveBatchViewModel — Fetch mode scroll-locks and consent gating', () => {
  it('scroll-locks Backfill and Date range in idle Scroll mode while keeping Catch-up active', () => {
    const vm = deriveBatchViewModel(
      makeState({
        activeSource: 'bookmarks',
        preferredEngine: 'scroll',
        fetchMode: 'resume',
      })
    );
    expect(vm.effectiveFetchMode).toBe('recent');
    expect(vm.fetchControls).toMatchObject({
      showTaskBox: true,
      showOneOffNote: false,
      recent: { active: true, disabled: false, scrollLocked: false },
      resume: { active: false, disabled: false, scrollLocked: true },
      dateRange: { active: false, disabled: false, scrollLocked: true },
      captionKind: 'scroll',
      showDateRange: false,
      dateInputsDisabled: false,
    });
  });

  it('unlocks Backfill and Date range for Auto Full / Auto Fast and reveals date inputs for Date range', () => {
    const vm = deriveBatchViewModel(
      makeState({
        activeSource: 'bookmarks',
        preferredEngine: 'autoFull',
        fetchMode: 'dateRange',
      })
    );
    expect(vm.effectiveFetchMode).toBe('dateRange');
    expect(vm.fetchControls).toMatchObject({
      recent: { active: false, disabled: false, scrollLocked: false },
      resume: { active: false, disabled: false, scrollLocked: false },
      dateRange: { active: true, disabled: false, scrollLocked: false },
      captionKind: 'dateRange',
      showDateRange: true,
      dateInputsDisabled: false,
    });
  });

  it('natively disables Backfill and Date range while permission consent is pending (without scroll-lock)', () => {
    const vm = deriveBatchViewModel(
      makeState({
        activeSource: 'bookmarks',
        preferredEngine: 'scroll',
        pendingConsentEngine: 'autoFull',
      })
    );
    expect(vm.hasPendingConsent).toBe(true);
    expect(vm.notices.showEngineConsent).toBe(true);
    expect(vm.notices.showGraphqlSteps).toBe(false);
    expect(vm.options.engineSelectValue).toBe('autoFull');
    expect(vm.options.summaryEngine).toBe('autoFull');
    expect(vm.fetchControls.resume).toEqual({ active: false, disabled: true, scrollLocked: false });
    expect(vm.fetchControls.dateRange).toEqual({ active: false, disabled: true, scrollLocked: false });
  });

  it('forces Scroll and hides task box on Scroll-only sources without overwriting preferredEngine', () => {
    const vm = deriveBatchViewModel(
      makeState({
        activeSource: 'timeline',
        preferredEngine: 'autoFast',
        pendingConsentEngine: 'autoFast',
        fetchMode: 'dateRange',
      })
    );
    expect(vm.effectiveEngine).toBe('scroll');
    expect(vm.usesGraphql).toBe(false);
    expect(vm.hasPendingConsent).toBe(false);
    expect(vm.notices.showEngineConsent).toBe(false);
    expect(vm.fetchControls.showTaskBox).toBe(false);
    expect(vm.fetchControls.showOneOffNote).toBe(true);
    expect(vm.options.engineSelectValue).toBe('scroll');
    expect(vm.options.engineSelectDisabled).toBe(true);
  });

  it('disables all fetch controls and engine select while a run is active', () => {
    const vm = deriveBatchViewModel(
      makeState({
        activeSource: 'bookmarks',
        preferredEngine: 'autoFull',
        fetchMode: 'dateRange',
        graphqlRunActive: true,
      })
    );
    expect(vm.options.engineSelectDisabled).toBe(true);
    expect(vm.fetchControls.recent.disabled).toBe(true);
    expect(vm.fetchControls.resume.disabled).toBe(true);
    expect(vm.fetchControls.dateRange.disabled).toBe(true);
    expect(vm.fetchControls.dateInputsDisabled).toBe(true);
  });
});

describe('deriveBatchViewModel — CTA rules', () => {
  it('gates GraphQL CTA behind consent and missing preconditions', () => {
    const missingSteps = deriveBatchViewModel(
      makeState({
        activeSource: 'bookmarks',
        preferredEngine: 'autoFull',
        graphqlPreconditionsMissing: true,
      })
    );
    expect(missingSteps.notices.showGraphqlSteps).toBe(true);
    expect(missingSteps.cta).toMatchObject({
      visible: true,
      enabled: false,
      labelKind: 'completeSteps',
    });

    const ready = deriveBatchViewModel(
      makeState({
        activeSource: 'profile',
        preferredEngine: 'autoFull',
        fetchMode: 'resume',
        pageHandle: 'karpathy',
        includeReposts: true,
        graphqlPreconditionsMissing: false,
      })
    );
    expect(ready.notices.showGraphqlSteps).toBe(false);
    expect(ready.cta).toMatchObject({
      visible: true,
      enabled: true,
      labelKind: 'task',
      targetSource: 'profile',
      targetHandle: 'karpathy',
      tooltipKind: 'graphqlProfileReposts',
    });

    const running = deriveBatchViewModel(
      makeState({
        activeSource: 'bookmarks',
        preferredEngine: 'autoFull',
        graphqlRunActive: true,
      })
    );
    expect(running.cta.visible).toBe(false);
    expect(running.cta.enabled).toBe(false);
    expect(running.cta.tooltipKind).toBe('running');
  });

  it('derives Scroll wrong-source navigation CTAs and disables Profile CTA off a profile', () => {
    const goBookmarks = deriveBatchViewModel(
      makeState({
        activeSource: 'bookmarks',
        harvest: { source: 'timeline', loadedCount: 5, freshCount: 5, skippedCount: 0, unreachable: false },
      })
    );
    expect(goBookmarks.cta).toMatchObject({
      visible: true,
      enabled: true,
      labelKind: 'goBookmarks',
      openTarget: 'https://x.com/i/history',
    });

    const goBookmarksConsent = deriveBatchViewModel(
      makeState({
        activeSource: 'bookmarks',
        pendingConsentEngine: 'autoFull',
        harvest: { source: 'timeline', loadedCount: 5, freshCount: 5, skippedCount: 0, unreachable: false },
      })
    );
    expect(goBookmarksConsent.cta.enabled).toBe(false);

    const wrongProfile = deriveBatchViewModel(
      makeState({
        activeSource: 'profile',
        harvest: { source: 'bookmarks', loadedCount: 5, freshCount: 5, skippedCount: 0, unreachable: false },
      })
    );
    expect(wrongProfile.cta).toMatchObject({
      visible: true,
      enabled: false,
      labelKind: 'task',
      openTarget: undefined,
      tooltipKind: 'openProfile',
    });

    const goTimeline = deriveBatchViewModel(
      makeState({
        activeSource: 'timeline',
        harvest: { source: 'bookmarks', loadedCount: 5, freshCount: 5, skippedCount: 0, unreachable: false },
      })
    );
    expect(goTimeline.cta).toMatchObject({
      visible: true,
      enabled: true,
      labelKind: 'goTimeline',
      openTarget: 'https://x.com/home',
    });
  });

  it('derives Scroll on-source counts and Add to queue appendability during an active same-source job', () => {
    const freshOnly = deriveBatchViewModel(
      makeState({
        activeSource: 'bookmarks',
        harvest: { source: 'bookmarks', loadedCount: 7, freshCount: 7, skippedCount: 0, unreachable: false },
      })
    );
    expect(freshOnly.cta).toMatchObject({
      visible: true,
      enabled: true,
      appendable: false,
      labelKind: 'task',
      countSuffix: { count: 7, isNew: false },
    });

    const withSkipped = deriveBatchViewModel(
      makeState({
        activeSource: 'bookmarks',
        harvest: { source: 'bookmarks', loadedCount: 10, freshCount: 3, skippedCount: 7, unreachable: false },
      })
    );
    expect(withSkipped.cta.countSuffix).toEqual({ count: 3, isNew: true });

    const appendable = deriveBatchViewModel(
      makeState({
        activeSource: 'profile',
        scrollJobActive: true,
        lastScrollJob: {
          id: 'job-p',
          status: 'running',
          origin: 'profile',
          handle: 'alice',
          total: 5,
          completed: 2,
          failed: 0,
          queuedIds: ['1'],
        },
        harvest: {
          source: 'profile',
          handle: 'alice',
          loadedCount: 8,
          freshCount: 3,
          skippedCount: 5,
          unreachable: false,
        },
      })
    );
    expect(appendable.cta).toMatchObject({
      visible: true,
      enabled: true,
      appendable: true,
      labelKind: 'addToQueue',
      countSuffix: { count: 3, isNew: true },
    });

    // Same source job with 0 fresh items hides the CTA
    const appendableEmpty = deriveBatchViewModel(
      makeState({
        activeSource: 'profile',
        scrollJobActive: true,
        lastScrollJob: {
          id: 'job-p',
          status: 'running',
          origin: 'profile',
          handle: 'alice',
          total: 5,
          completed: 2,
          failed: 0,
          queuedIds: ['1'],
        },
        harvest: {
          source: 'profile',
          handle: 'alice',
          loadedCount: 5,
          freshCount: 0,
          skippedCount: 5,
          unreachable: false,
        },
      })
    );
    expect(appendableEmpty.cta.visible).toBe(false);
    expect(appendableEmpty.cta.enabled).toBe(false);

    // Different profile handle is not appendable
    const differentHandle = deriveBatchViewModel(
      makeState({
        activeSource: 'profile',
        scrollJobActive: true,
        lastScrollJob: {
          id: 'job-p',
          status: 'running',
          origin: 'profile',
          handle: 'alice',
          total: 5,
          completed: 2,
          failed: 0,
          queuedIds: ['1'],
        },
        harvest: {
          source: 'profile',
          handle: 'bob',
          loadedCount: 8,
          freshCount: 8,
          skippedCount: 0,
          unreachable: false,
        },
      })
    );
    expect(differentHandle.cta.appendable).toBe(false);
    expect(differentHandle.cta.visible).toBe(false);
  });

  it('derives Selection CTA based on pageIsX and unreachable reload fallback', () => {
    const onX = deriveBatchViewModel(makeState({ activeSource: 'selection', pageIsX: true }));
    expect(onX.cta).toMatchObject({ visible: true, enabled: true, labelKind: 'select', tooltipKind: 'select' });

    const offX = deriveBatchViewModel(makeState({ activeSource: 'selection', pageIsX: false }));
    expect(offX.cta).toMatchObject({ visible: true, enabled: false, labelKind: 'select', tooltipKind: 'openX' });

    const unreachable = deriveBatchViewModel(
      makeState({
        activeSource: 'bookmarks',
        pageIsX: true,
        harvest: { source: null, loadedCount: 0, freshCount: 0, skippedCount: 0, unreachable: true },
      })
    );
    expect(unreachable.cta).toMatchObject({
      visible: true,
      enabled: true,
      labelKind: 'task',
      tooltipKind: 'reload',
    });
  });
});

describe('deriveBatchViewModel — Batch Options and flood-hint rules', () => {
  it('shows flood hint for loose Auto Full/Auto Fast per-post downloads and picks Turn on Zip when zip is available', () => {
    const looseMd = deriveBatchViewModel(
      makeState({
        preferredEngine: 'autoFull',
        batchFormat: 'md',
        batchOutput: 'separate',
        batchZip: false,
        saveLocal: 'off',
      })
    );
    expect(looseMd.notices.floodHint).toEqual({ show: true, fixAction: 'zip' });

    const zippedMd = deriveBatchViewModel(
      makeState({
        preferredEngine: 'autoFull',
        batchFormat: 'md',
        batchOutput: 'separate',
        batchZip: true,
        saveLocal: 'off',
      })
    );
    expect(zippedMd.notices.floodHint.show).toBe(false);
  });

  it('switches flood hint fix to Use One for all when local Markdown media disables Zip', () => {
    const localMedia = deriveBatchViewModel(
      makeState({
        preferredEngine: 'autoFast',
        batchFormat: 'md',
        batchOutput: 'separate',
        batchZip: true,
        saveLocal: 'images',
      })
    );
    expect(localMedia.notices.floodHint).toEqual({ show: true, fixAction: 'combined' });

    const combined = deriveBatchViewModel(
      makeState({
        preferredEngine: 'autoFast',
        batchFormat: 'md',
        batchOutput: 'combined',
        batchZip: false,
        saveLocal: 'media',
      })
    );
    expect(combined.notices.floodHint.show).toBe(false);
  });

  it('hides flood hint for Scroll, CSV (locked to combined), pending consent, running jobs, or Single mode', () => {
    expect(
      deriveBatchViewModel(makeState({ preferredEngine: 'scroll' })).notices.floodHint.show
    ).toBe(false);

    const csv = deriveBatchViewModel(
      makeState({ preferredEngine: 'autoFull', batchFormat: 'csv', batchOutput: 'separate' })
    );
    expect(csv.options).toMatchObject({
      csvLocked: true,
      effectiveOutput: 'combined',
      saveLocalDisabled: true,
      showCsvLockNote: true,
      showMediaMdNote: true,
      summarySaveLocal: 'off',
    });
    expect(csv.notices.floodHint.show).toBe(false);

    expect(
      deriveBatchViewModel(
        makeState({ preferredEngine: 'autoFull', pendingConsentEngine: 'autoFull' })
      ).notices.floodHint.show
    ).toBe(false);

    expect(
      deriveBatchViewModel(makeState({ preferredEngine: 'autoFull', graphqlRunActive: true }))
        .notices.floodHint.show
    ).toBe(false);

    expect(
      deriveBatchViewModel(makeState({ preferredEngine: 'autoFull', inBatchMode: false }))
        .notices.floodHint.show
    ).toBe(false);
  });

  it('shows Reposts row only on Profile and reports non-Markdown summary Save locally as off', () => {
    const profileJson = deriveBatchViewModel(
      makeState({
        activeSource: 'profile',
        batchFormat: 'json',
        saveLocal: 'media',
      })
    );
    expect(profileJson.options).toMatchObject({
      showRepostsRow: true,
      saveLocalDisabled: true,
      showMediaMdNote: true,
      showCsvLockNote: false,
      summaryFormat: 'json',
      summarySaveLocal: 'off',
    });
  });

  it('derives Zip disabled state, inline reason, and summaryZipActive matching planBatch rules', () => {
    // Active when Markdown + Save locally Off + One per post / Both
    const activeSeparate = deriveBatchViewModel(
      makeState({
        batchFormat: 'md',
        batchOutput: 'separate',
        saveLocal: 'off',
        batchZip: true,
      })
    );
    expect(activeSeparate.options).toMatchObject({
      zipChecked: true,
      zipDisabled: false,
      zipDisabledReason: null,
      summaryZipActive: true,
    });

    // Enabled but unchecked -> summaryZipActive is false
    const unchecked = deriveBatchViewModel(
      makeState({
        batchFormat: 'md',
        batchOutput: 'both',
        saveLocal: 'off',
        batchZip: false,
      })
    );
    expect(unchecked.options).toMatchObject({
      zipChecked: false,
      zipDisabled: false,
      zipDisabledReason: null,
      summaryZipActive: false,
    });

    // Disabled for local media (Images or Media) in Markdown
    for (const saveLocal of ['images', 'media'] as const) {
      const localMedia = deriveBatchViewModel(
        makeState({
          batchFormat: 'md',
          batchOutput: 'separate',
          saveLocal,
          batchZip: true,
        })
      );
      expect(localMedia.options).toMatchObject({
        zipChecked: true,
        zipDisabled: true,
        zipDisabledReason: 'media',
        summaryZipActive: false,
      });
    }

    // Disabled when Files is One for all (including CSV, which locks to One for all)
    const combinedMd = deriveBatchViewModel(
      makeState({
        batchFormat: 'md',
        batchOutput: 'combined',
        saveLocal: 'images',
        batchZip: true,
      })
    );
    expect(combinedMd.options).toMatchObject({
      zipChecked: true,
      zipDisabled: true,
      zipDisabledReason: 'combined',
      summaryZipActive: false,
    });

    const csv = deriveBatchViewModel(
      makeState({
        batchFormat: 'csv',
        batchOutput: 'separate',
        saveLocal: 'off',
        batchZip: true,
      })
    );
    expect(csv.options).toMatchObject({
      zipChecked: true,
      zipDisabled: true,
      zipDisabledReason: 'combined',
      summaryZipActive: false,
    });

    // Enabled for non-Markdown per-item formats even when stored saveLocal is images/media
    const jsonWithStoredMedia = deriveBatchViewModel(
      makeState({
        batchFormat: 'json',
        batchOutput: 'separate',
        saveLocal: 'media',
        batchZip: true,
      })
    );
    expect(jsonWithStoredMedia.options).toMatchObject({
      zipChecked: true,
      zipDisabled: false,
      zipDisabledReason: null,
      summaryZipActive: true,
    });
  });
});
