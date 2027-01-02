// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SETTINGS_KEY } from '../src/shared/settings';
import {
  BATCH_ENGINE_KEY,
  DATE_CURSOR_KEY,
  EXPORTED_LEDGER_KEY,
  FETCH_DATE_FROM_KEY,
  FETCH_DATE_TO_KEY,
  FETCH_MODE_KEY,
  INCOMPLETE_LEDGER_KEY,
  RESUME_CURSOR_KEY,
} from '../src/shared/storage-keys';
import type { GraphqlBatchProgress } from '../src/types/messages';
import {
  POPUP_CSS_PATH,
  disposePopupHarnesses,
  mountPopupHarness,
  type PopupHarness,
  type PopupHarnessOptions,
} from './helpers/popup-harness';

interface BatchBootOptions extends PopupHarnessOptions {
  permissionRequestAllows?: boolean;
}

interface BatchHarness extends PopupHarness {
  sendMessageMock: ReturnType<typeof vi.fn>;
  permissionsRequestMock: ReturnType<typeof vi.fn>;
  tabsReloadMock: ReturnType<typeof vi.fn>;
}

async function bootBatchPopup(opts: BatchBootOptions = {}): Promise<BatchHarness> {
  disposePopupHarnesses();
  const { permissionRequestAllows, ...rest } = opts;
  const h = await mountPopupHarness({
    activeTabUrl: 'https://x.com/i/history',
    harvest: { source: 'bookmarks', urls: [] },
    permissionsGranted: true,
    permissionUserAllows: permissionRequestAllows ?? true,
    ...rest,
    storageLocal: {
      lastExportMode: 'batch',
      ...(opts.storageLocal ?? {}),
    },
  });
  return {
    ...h,
    sendMessageMock: h.runtimeSendMessage,
    permissionsRequestMock: h.permissionsRequest,
    tabsReloadMock: h.tabsReload,
  };
}

function selectOption(id: string, value: string): void {
  const sel = document.getElementById(id) as HTMLSelectElement;
  sel.value = value;
  sel.dispatchEvent(new Event('change', { bubbles: true }));
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  disposePopupHarnesses();
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('Batch Readiness Strip & per-source Reset', () => {
  it('renders Two-Line Readiness Strip with source · state on Line 1 and tabular ledger count + Reset on Line 2', async () => {
    const { flush } = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: {
        [BATCH_ENGINE_KEY]: 'autoFull',
        [FETCH_MODE_KEY]: 'recent',
        [EXPORTED_LEDGER_KEY]: {
          bookmarks: ['1', '2', '3', '4'],
          likes: ['9'],
          profile: [],
        },
      },
    });

    const readiness = document.getElementById('batch-readiness')!;
    expect(readiness.classList.contains('hidden')).toBe(false);
    expect(document.getElementById('batch-readiness-status')!.textContent?.trim()).toBe(
      'Bookmarks · Catch-up'
    );
    expect(document.getElementById('batch-readiness-count')!.textContent?.trim()).toBe(
      '4 archived'
    );
    const resetBtn = document.getElementById('btn-batch-reset') as HTMLButtonElement;
    expect(resetBtn.classList.contains('hidden')).toBe(false);
    expect(resetBtn.disabled).toBe(false);
    expect(resetBtn.textContent?.trim()).toBe('Reset ledger');

    // Switch to Likes: updates count independently
    document.getElementById('tab-batch-likes')!.click();
    await flush();
    expect(document.getElementById('batch-readiness-status')!.textContent?.trim()).toBe(
      'Likes · Catch-up'
    );
    expect(document.getElementById('batch-readiness-count')!.textContent?.trim()).toBe(
      '1 archived'
    );

    // Switch to Timeline: shows loaded-on-page count and hides per-source Reset
    document.getElementById('tab-batch-timeline')!.click();
    await flush();
    expect(document.getElementById('batch-readiness-status')!.textContent?.trim()).toBe(
      'Timeline · Scroll'
    );
    expect(document.getElementById('batch-readiness-count')!.textContent?.trim()).toContain(
      'loaded on page'
    );
    expect(resetBtn.classList.contains('hidden')).toBe(true);
  });

  it('expands inline per-source Reset confirmation with Cancel default focus, Escape dismiss, and isolated per-source reset', async () => {
    const { storageLocal, flush } = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: {
        [BATCH_ENGINE_KEY]: 'autoFull',
        [EXPORTED_LEDGER_KEY]: {
          bookmarks: ['10', '20'],
          likes: ['30', '40'],
          profile: ['50'],
        },
        [INCOMPLETE_LEDGER_KEY]: {
          bookmarks: ['99'],
          likes: ['88'],
          profile: [],
        },
        [RESUME_CURSOR_KEY]: { bookmarks: 'cur-bm', likes: 'cur-lk' },
        [DATE_CURSOR_KEY]: {
          bookmarks: { cursor: 'dc-bm', from: '2026-01-01', to: '2026-02-01' },
          likes: { cursor: 'dc-lk', from: '2026-01-01', to: '2026-02-01' },
        },
      },
    });

    const resetBtn = document.getElementById('btn-batch-reset') as HTMLButtonElement;
    const confirmBar = document.getElementById('batch-reset-confirm')!;
    const btnCancel = document.getElementById('btn-batch-reset-cancel') as HTMLButtonElement;
    const btnClear = document.getElementById('btn-batch-reset-confirm') as HTMLButtonElement;

    expect(confirmBar.classList.contains('hidden')).toBe(true);
    resetBtn.click();

    expect(confirmBar.classList.contains('hidden')).toBe(false);
    expect(confirmBar.textContent).toContain(
      'Clear this source’s Export ledger? Your saved files won’t be deleted.'
    );
    expect(document.activeElement).toBe(btnCancel);

    // Escape dismisses confirmation cleanly and restores focus to Reset
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(confirmBar.classList.contains('hidden')).toBe(true);
    expect(document.activeElement).toBe(resetBtn);

    // Reopen and confirm Clear: wipes ONLY bookmarks, leaving likes and profile intact
    resetBtn.click();
    btnClear.click();
    await flush();

    expect(confirmBar.classList.contains('hidden')).toBe(true);
    expect(document.getElementById('batch-readiness-count')!.textContent?.trim()).toBe('0 archived');
    expect(storageLocal[EXPORTED_LEDGER_KEY]).toEqual({
      bookmarks: [],
      likes: ['30', '40'],
      profile: ['50'],
    });
    expect(storageLocal[INCOMPLETE_LEDGER_KEY]).toEqual({
      bookmarks: [],
      likes: ['88'],
      profile: [],
    });
    expect(storageLocal[RESUME_CURSOR_KEY]).toEqual({ likes: 'cur-lk' });
    expect(storageLocal[DATE_CURSOR_KEY]).toEqual({
      likes: { cursor: 'dc-lk', from: '2026-01-01', to: '2026-02-01' },
    });
  });

  it('shows Reset queue in idle Scroll when posts are harvested, resets & refreshes on click, and hides it in Auto, Selection, consent, or active runs', async () => {
    const harvestUrls = [
      'https://x.com/a/status/101',
      'https://x.com/a/status/102',
    ];
    const { tabsSendMessage, flush } = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: {
        [BATCH_ENGINE_KEY]: 'scroll',
        [EXPORTED_LEDGER_KEY]: { bookmarks: ['1'], likes: [], profile: [] },
      },
      harvest: { source: 'bookmarks', urls: harvestUrls },
    });

    const resetQueueBtn = document.getElementById('btn-batch-reset-queue') as HTMLButtonElement;
    const resetBtn = document.getElementById('btn-batch-reset') as HTMLButtonElement;
    const resetConfirm = document.getElementById('batch-reset-confirm') as HTMLElement;
    const batchBtn = document.getElementById('btn-batch') as HTMLButtonElement;

    expect(resetQueueBtn.classList.contains('hidden')).toBe(false);
    expect(resetQueueBtn.disabled).toBe(false);
    expect(batchBtn.textContent).toContain('(2)');

    // Open ledger Reset confirmation first; clicking Reset queue should dismiss it,
    // send XCLIPPER_HARVEST_RESET, and refresh the idle CTA count.
    resetBtn.click();
    expect(resetConfirm.classList.contains('hidden')).toBe(false);

    tabsSendMessage.mockImplementation(async (_tabId: number, msg: { action: string }) => {
      if (msg.action === 'XCLIPPER_HARVEST_RESET') {
        harvestUrls.splice(0, harvestUrls.length, 'https://x.com/a/status/102');
        return undefined;
      }
      if (msg.action === 'XCLIPPER_HARVEST') {
        return { source: 'bookmarks', urls: [...harvestUrls] };
      }
      return undefined;
    });

    resetQueueBtn.focus();
    resetQueueBtn.click();
    await flush();

    expect(resetConfirm.classList.contains('hidden')).toBe(true);
    expect(tabsSendMessage).toHaveBeenCalledWith(10, { action: 'XCLIPPER_HARVEST_RESET' });
    expect(batchBtn.textContent).toContain('(1)');

    // When reset empties the queue (0 loaded), Reset queue hides and focus leaves the hidden button.
    tabsSendMessage.mockImplementation(async (_tabId: number, msg: { action: string }) => {
      if (msg.action === 'XCLIPPER_HARVEST_RESET') {
        harvestUrls.length = 0;
        return undefined;
      }
      if (msg.action === 'XCLIPPER_HARVEST') {
        return { source: 'bookmarks', urls: [...harvestUrls] };
      }
      return undefined;
    });
    resetQueueBtn.focus();
    resetQueueBtn.click();
    await flush();

    expect(resetQueueBtn.classList.contains('hidden')).toBe(true);
    expect(resetQueueBtn.disabled).toBe(true);
    expect(document.activeElement).not.toBe(resetQueueBtn);
    expect(document.activeElement).not.toBe(document.body);

    // Restore harvested posts, then verify Auto Full & Selection hide Reset queue.
    harvestUrls.push('https://x.com/a/status/103');
    selectOption('batch-engine', 'autoFull');
    await flush();
    expect(resetQueueBtn.classList.contains('hidden')).toBe(true);

    document.getElementById('tab-batch-selection')!.click();
    await flush();
    expect(resetQueueBtn.classList.contains('hidden')).toBe(true);
  });

  it('hides Reset queue during pending Auto permission consent and during active Scroll or GraphQL runs', async () => {
    // Pending permission consent while preferredEngine is still scroll
    const consentRun = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      permissionsGranted: false,
      storageLocal: { [BATCH_ENGINE_KEY]: 'scroll' },
      harvest: { source: 'bookmarks', urls: ['https://x.com/a/status/101'] },
    });
    const resetQueueConsent = document.getElementById('btn-batch-reset-queue') as HTMLButtonElement;
    expect(resetQueueConsent.classList.contains('hidden')).toBe(false);

    selectOption('batch-engine', 'autoFull');
    await consentRun.flush();
    expect(resetQueueConsent.classList.contains('hidden')).toBe(true);

    // Active Scroll run hides Reset queue
    await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: { [BATCH_ENGINE_KEY]: 'scroll' },
      harvest: { source: 'bookmarks', urls: ['https://x.com/a/status/101'] },
      scrollJob: {
        id: 'job-1',
        status: 'running',
        origin: 'bookmarks',
        total: 5,
        completed: 1,
        failed: 0,
        queuedIds: ['101'],
      },
    });
    expect(document.getElementById('btn-batch-reset-queue')!.classList.contains('hidden')).toBe(true);
  });
});

describe('3+2 Sources & task-first Fetch mode', () => {
  it('splits 3-tab primary bar (Bookmarks | Likes | Profile) with roving keyboard focus and Scroll-only Timeline/Selection preserving preferred engine', async () => {
    const { storageLocal, flush } = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: {
        [BATCH_ENGINE_KEY]: 'autoFull',
      },
    });

    const primaryTabs = Array.from(
      document.querySelectorAll<HTMLButtonElement>('#batch-tabs [role="tab"]')
    );
    expect(primaryTabs.map((t) => t.id)).toEqual([
      'tab-batch-bookmarks',
      'tab-batch-likes',
      'tab-batch-profile',
    ]);
    expect(primaryTabs[0].getAttribute('aria-selected')).toBe('true');
    expect(primaryTabs[0].tabIndex).toBe(0);
    expect(primaryTabs[1].tabIndex).toBe(-1);

    // Roving ArrowRight moves Bookmarks -> Likes -> Profile
    primaryTabs[0].focus();
    primaryTabs[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await flush();
    expect(primaryTabs[1].getAttribute('aria-selected')).toBe('true');
    expect(primaryTabs[1].tabIndex).toBe(0);
    expect(primaryTabs[0].tabIndex).toBe(-1);
    expect(document.activeElement).toBe(primaryTabs[1]);

    // Selecting Timeline runs in Scroll immediately WITHOUT overwriting preferred Auto Full
    const timelineBtn = document.getElementById('tab-batch-timeline') as HTMLButtonElement;
    timelineBtn.click();
    await flush();

    expect(timelineBtn.getAttribute('aria-pressed')).toBe('true');
    expect(primaryTabs.every((t) => t.getAttribute('aria-selected') === 'false')).toBe(true);
    expect(storageLocal[BATCH_ENGINE_KEY]).toBe('autoFull');
    expect(document.getElementById('batch-task-box')!.classList.contains('hidden')).toBe(true);
    expect(document.getElementById('batch-one-off-note')!.classList.contains('hidden')).toBe(false);
    expect((document.getElementById('batch-engine') as HTMLSelectElement).value).toBe('scroll');
    expect((document.getElementById('batch-engine') as HTMLSelectElement).disabled).toBe(true);

    // Returning to Bookmarks restores Auto Full immediately
    primaryTabs[0].click();
    await flush();
    expect((document.getElementById('batch-engine') as HTMLSelectElement).value).toBe('autoFull');
    expect((document.getElementById('batch-engine') as HTMLSelectElement).disabled).toBe(false);
    expect(document.getElementById('batch-task-box')!.classList.contains('hidden')).toBe(false);
    expect(document.getElementById('batch-one-off-note')!.classList.contains('hidden')).toBe(true);
  });

  it('shows Fetch mode directly for primary sources, marks Backfill/Date range aria-disabled with tooltip & click-to-Options in Scroll, and reveals inline Date range inputs', async () => {
    const { storageLocal, flush } = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: {
        [BATCH_ENGINE_KEY]: 'scroll',
      },
    });

    const btnCatchUp = document.getElementById('fetch-mode-recent') as HTMLButtonElement;
    const btnBackfill = document.getElementById('fetch-mode-resume') as HTMLButtonElement;
    const btnDateRange = document.getElementById('fetch-mode-daterange') as HTMLButtonElement;
    const caption = document.getElementById('fetch-mode-caption')!;
    const dateRange = document.getElementById('graphql-date-range')!;
    const optsBox = document.getElementById('batch-opts-box')!;
    const engineSelect = document.getElementById('batch-engine') as HTMLSelectElement;

    expect(document.getElementById('batch-task-box')!.classList.contains('hidden')).toBe(false);
    expect(btnCatchUp.classList.contains('active')).toBe(true);
    expect(btnCatchUp.getAttribute('aria-disabled')).toBeNull();
    expect(btnCatchUp.getAttribute('data-tooltip')).toBeNull();
    expect(btnBackfill.disabled).toBe(false);
    expect(btnDateRange.disabled).toBe(false);
    expect(btnBackfill.getAttribute('aria-disabled')).toBe('true');
    expect(btnDateRange.getAttribute('aria-disabled')).toBe('true');
    expect(btnBackfill.getAttribute('aria-describedby')).toBe('fetch-mode-caption');
    expect(btnDateRange.getAttribute('aria-describedby')).toBe('fetch-mode-caption');
    expect(btnBackfill.getAttribute('data-tooltip')).toContain('Auto Full');
    expect(btnDateRange.getAttribute('data-tooltip')).toContain('Auto Full');
    expect(caption.textContent).toContain('Auto Full');
    expect(dateRange.classList.contains('hidden')).toBe(true);

    // Clicking muted Backfill in Scroll keeps Catch-up active, opens Options, and focuses Batch engine
    expect(optsBox.classList.contains('is-open')).toBe(false);
    btnBackfill.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    btnBackfill.click();
    await flush();
    expect(btnCatchUp.classList.contains('active')).toBe(true);
    expect(btnBackfill.classList.contains('active')).toBe(false);
    expect(storageLocal[FETCH_MODE_KEY]).toBe('recent');
    expect(optsBox.classList.contains('is-open')).toBe(true);
    expect(document.activeElement).toBe(engineSelect);

    // Clicking muted Date range while Options is already open keeps it open and focuses Batch engine
    btnDateRange.focus();
    btnDateRange.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    btnDateRange.click();
    await flush();
    expect(optsBox.classList.contains('is-open')).toBe(true);
    expect(dateRange.classList.contains('hidden')).toBe(true);
    expect(storageLocal[FETCH_MODE_KEY]).toBe('recent');
    expect(document.activeElement).toBe(engineSelect);

    // Switch engine to Auto Full (permission granted in this harness)
    selectOption('batch-engine', 'autoFull');
    await flush();

    expect(btnBackfill.disabled).toBe(false);
    expect(btnDateRange.disabled).toBe(false);
    expect(btnBackfill.getAttribute('aria-disabled')).toBeNull();
    expect(btnDateRange.getAttribute('aria-disabled')).toBeNull();
    expect(btnBackfill.getAttribute('aria-describedby')).toBeNull();
    expect(btnDateRange.getAttribute('aria-describedby')).toBeNull();
    expect(btnBackfill.getAttribute('data-tooltip')).toBeNull();
    expect(btnDateRange.getAttribute('data-tooltip')).toBeNull();

    // Click Backfill
    btnBackfill.click();
    await flush();
    expect(btnBackfill.classList.contains('active')).toBe(true);
    expect(storageLocal[FETCH_MODE_KEY]).toBe('resume');
    expect(document.getElementById('batch-readiness-status')!.textContent?.trim()).toBe(
      'Bookmarks · Backfill'
    );
    expect(caption.textContent).toContain('Backfill');

    // Click Date range -> reveals inline From -> To + Clear
    btnDateRange.click();
    await flush();
    expect(dateRange.classList.contains('hidden')).toBe(false);
    const fromInput = document.getElementById('graphql-date-from') as HTMLInputElement;
    const toInput = document.getElementById('graphql-date-to') as HTMLInputElement;
    fromInput.value = '2026-01-01';
    fromInput.dispatchEvent(new Event('change'));
    toInput.value = '2026-06-01';
    toInput.dispatchEvent(new Event('change'));
    expect(storageLocal[FETCH_DATE_FROM_KEY]).toBe('2026-01-01');
    expect(storageLocal[FETCH_DATE_TO_KEY]).toBe('2026-06-01');

    document.getElementById('graphql-date-clear')!.click();
    expect(fromInput.value).toBe('');
    expect(toInput.value).toBe('');
  });

  it('natively disables all Fetch mode buttons and removes Scroll hint tooltip while a Scroll batch job runs', async () => {
    await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: {
        [BATCH_ENGINE_KEY]: 'scroll',
      },
      scrollJob: {
        id: 'job-1',
        status: 'running',
        origin: 'bookmarks',
        total: 10,
        completed: 2,
        failed: 0,
        queuedIds: ['1', '2'],
      },
    });

    const btnBackfill = document.getElementById('fetch-mode-resume') as HTMLButtonElement;
    const btnDateRange = document.getElementById('fetch-mode-daterange') as HTMLButtonElement;
    expect(btnBackfill.disabled).toBe(true);
    expect(btnDateRange.disabled).toBe(true);
    expect(btnBackfill.getAttribute('aria-disabled')).toBeNull();
    expect(btnDateRange.getAttribute('aria-disabled')).toBeNull();
    expect(btnBackfill.getAttribute('aria-describedby')).toBeNull();
    expect(btnDateRange.getAttribute('aria-describedby')).toBeNull();
    expect(btnBackfill.getAttribute('data-tooltip')).toBeNull();
    expect(btnDateRange.getAttribute('data-tooltip')).toBeNull();
  });

  it('natively disables Backfill and Date range without Scroll hint while Auto permission consent is pending', async () => {
    const { flush } = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      permissionsGranted: false,
      storageLocal: {
        [BATCH_ENGINE_KEY]: 'scroll',
      },
    });

    const optsBox = document.getElementById('batch-opts-box')!;
    const btnBackfill = document.getElementById('fetch-mode-resume') as HTMLButtonElement;
    const btnDateRange = document.getElementById('fetch-mode-daterange') as HTMLButtonElement;

    selectOption('batch-engine', 'autoFull');
    await flush();

    expect(document.getElementById('batch-permission-card')!.classList.contains('hidden')).toBe(false);
    expect(optsBox.classList.contains('is-open')).toBe(false);
    expect(btnBackfill.disabled).toBe(true);
    expect(btnDateRange.disabled).toBe(true);
    expect(btnBackfill.getAttribute('aria-disabled')).toBeNull();
    expect(btnDateRange.getAttribute('aria-disabled')).toBeNull();
    expect(btnBackfill.getAttribute('aria-describedby')).toBeNull();
    expect(btnDateRange.getAttribute('aria-describedby')).toBeNull();
    expect(btnBackfill.getAttribute('data-tooltip')).toBeNull();
    expect(btnDateRange.getAttribute('data-tooltip')).toBeNull();

    // Clicking Backfill while consent is pending does not reopen Options
    btnBackfill.click();
    await flush();
    expect(optsBox.classList.contains('is-open')).toBe(false);
  });
});

describe('Collapsible 2x2 Options grid & pre-permission consent', () => {
  it('defaults collapsed with monospace summary, expands 2x2 grid with CSV lock, non-MD media gate, Profile reposts, and auto-collapses on pointerdown / Escape', async () => {
    const { storageLocal, flush } = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: {
        [BATCH_ENGINE_KEY]: 'autoFull',
      },
    });

    const optsBox = document.getElementById('batch-opts-box')!;
    const trigger = document.getElementById('batch-opts-trigger') as HTMLButtonElement;
    const body = document.getElementById('batch-opts-body')!;
    const summary = document.getElementById('batch-options-summary')!;

    expect(optsBox.classList.contains('is-open')).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(body.classList.contains('hidden')).toBe(true);
    expect(summary.textContent?.trim()).toBe('Auto Full · .md · Off');

    // Expand Options
    trigger.click();
    expect(optsBox.classList.contains('is-open')).toBe(true);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(body.classList.contains('hidden')).toBe(false);

    // Reposts switch hidden on Bookmarks, shown on Profile
    const repostsRow = document.getElementById('batch-reposts-row')!;
    expect(repostsRow.classList.contains('hidden')).toBe(true);

    // Choose .csv -> locks Files to One for all + shows CSV lock note + disables Save locally with MD-only note
    selectOption('batch-format', 'csv');
    await flush();
    expect((document.getElementById('batch-output') as HTMLSelectElement).value).toBe('combined');
    expect((document.getElementById('batch-output') as HTMLSelectElement).disabled).toBe(true);
    expect(document.getElementById('batch-csv-lock-note')!.classList.contains('hidden')).toBe(false);
    expect((document.getElementById('save-local') as HTMLSelectElement).disabled).toBe(true);
    expect(document.getElementById('batch-media-md-note')!.classList.contains('hidden')).toBe(false);
    expect(summary.textContent?.trim()).toBe('Auto Full · .csv · Off');

    // Switch back to .md and set Save locally -> Images (synced to storage & Single)
    selectOption('batch-format', 'md');
    selectOption('batch-output', 'both');
    selectOption('save-local', 'images');
    await flush();
    expect((document.getElementById('save-local') as HTMLSelectElement).disabled).toBe(false);
    expect(document.getElementById('batch-media-md-note')!.classList.contains('hidden')).toBe(true);
    expect(
      document.getElementById('btn-save-local-images')!.getAttribute('aria-pressed')
    ).toBe('true');
    expect((storageLocal[SETTINGS_KEY] as { downloadImages?: boolean }).downloadImages).toBe(true);
    expect(summary.textContent?.trim()).toBe('Auto Full · .md · Images');

    // Clicking inside Options does NOT collapse it
    body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(optsBox.classList.contains('is-open')).toBe(true);

    // Clicking outside Options (pointerdown) collapses it
    document.getElementById('batch-readiness')!.dispatchEvent(
      new Event('pointerdown', { bubbles: true })
    );
    expect(optsBox.classList.contains('is-open')).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(body.classList.contains('hidden')).toBe(true);

    // Reopen and press Escape -> collapses and restores focus to trigger
    trigger.click();
    expect(optsBox.classList.contains('is-open')).toBe(true);
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(optsBox.classList.contains('is-open')).toBe(false);
    expect(document.activeElement).toBe(trigger);

    // Switch to Profile -> Include reposts switch becomes visible inside Options
    document.getElementById('tab-batch-profile')!.click();
    await flush();
    expect(repostsRow.classList.contains('hidden')).toBe(false);
  });

  it('surfaces Zip files inside Batch Options with live disabled notes, collapsed summary Zip indicator, and Single sync', async () => {
    const { storageLocal, flush } = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: {
        [BATCH_ENGINE_KEY]: 'autoFast',
        [SETTINGS_KEY]: {
          batchFormat: 'md',
          batchOutput: 'separate',
          batchZip: false,
          downloadImages: false,
          saveVideos: false,
        },
      },
    });

    const summary = document.getElementById('batch-options-summary')!;
    const zipRow = document.getElementById('batch-zip-row')!;
    const chkZip = document.getElementById('chk-zip') as HTMLInputElement;
    const chkZipSingle = document.getElementById('chk-zip-single') as HTMLInputElement;
    const zipNote = document.getElementById('batch-zip-note')!;

    // Initially Zip is off -> summary omits Zip, toggle is enabled, note hidden
    expect(summary.textContent?.trim()).toBe('Auto Fast · .md · Off');
    expect(zipRow.classList.contains('disabled')).toBe(false);
    expect(chkZip.disabled).toBe(false);
    expect(zipNote.classList.contains('hidden')).toBe(true);

    // Toggle Zip ON inside Batch Options -> persists, syncs Single, appends · Zip to summary
    document.getElementById('batch-opts-trigger')!.click();
    chkZip.checked = true;
    chkZip.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect((storageLocal[SETTINGS_KEY] as { batchZip?: boolean }).batchZip).toBe(true);
    expect(chkZipSingle.checked).toBe(true);
    expect(summary.textContent?.trim()).toBe('Auto Fast · .md · Off · Zip');

    // Selecting Save locally -> Images in .md disables Zip, shows local-media note, and drops · Zip from summary
    selectOption('save-local', 'images');
    await flush();
    expect(zipRow.classList.contains('disabled')).toBe(true);
    expect(chkZip.disabled).toBe(true);
    expect(chkZip.checked).toBe(true);
    expect(zipNote.classList.contains('hidden')).toBe(false);
    expect(zipNote.textContent).toContain('local media');
    expect(chkZip.getAttribute('aria-describedby')).toBe('batch-zip-note');
    expect(summary.textContent?.trim()).toBe('Auto Fast · .md · Images');

    // Selecting Files -> One for all shows the One for all note and keeps Zip disabled
    selectOption('batch-output', 'combined');
    await flush();
    expect(zipRow.classList.contains('disabled')).toBe(true);
    expect(chkZip.disabled).toBe(true);
    expect(zipNote.classList.contains('hidden')).toBe(false);
    expect(zipNote.textContent).toContain('One for all');
    expect(summary.textContent?.trim()).toBe('Auto Fast · .md · Images');

    // Switching to .json + One per post re-enables Zip (non-md ignores local media) and restores · Zip in summary
    selectOption('batch-format', 'json');
    selectOption('batch-output', 'separate');
    await flush();
    expect(zipRow.classList.contains('disabled')).toBe(false);
    expect(chkZip.disabled).toBe(false);
    expect(zipNote.classList.contains('hidden')).toBe(true);
    expect(chkZip.hasAttribute('aria-describedby')).toBe(false);
    expect(summary.textContent?.trim()).toBe('Auto Fast · .json · Off · Zip');

    // Switching to .csv locks Files to One for all and disables Zip with One for all note
    selectOption('batch-format', 'csv');
    await flush();
    expect(zipRow.classList.contains('disabled')).toBe(true);
    expect(chkZip.disabled).toBe(true);
    expect(zipNote.classList.contains('hidden')).toBe(false);
    expect(zipNote.textContent).toContain('One for all');
    expect(summary.textContent?.trim()).toBe('Auto Fast · .csv · Off');
  });

  it('shows inline pre-permission consent card when Auto Full is selected without access, and requests synchronously on Allow & continue', async () => {
    const { permissionsRequestMock, storageLocal, flush } = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      permissionsGranted: false,
      permissionRequestAllows: true,
      storageLocal: {
        [BATCH_ENGINE_KEY]: 'scroll',
      },
    });

    const consentCard = document.getElementById('batch-permission-card')!;
    const btnAllow = document.getElementById('btn-permission-allow') as HTMLButtonElement;
    const btnUseScroll = document.getElementById('btn-permission-scroll') as HTMLButtonElement;

    expect(consentCard.classList.contains('hidden')).toBe(true);

    // Selecting Auto Full without permission must NOT fire chrome.permissions.request immediately
    selectOption('batch-engine', 'autoFull');
    await flush();

    expect(permissionsRequestMock).not.toHaveBeenCalled();
    expect(consentCard.classList.contains('hidden')).toBe(false);
    expect(consentCard.textContent).toContain('locally');

    // Use Scroll instead dismisses consent, returns to Scroll, and restores focus to Options trigger
    btnUseScroll.click();
    await flush();
    expect(consentCard.classList.contains('hidden')).toBe(true);
    expect((document.getElementById('batch-engine') as HTMLSelectElement).value).toBe('scroll');
    expect(document.activeElement).toBe(document.getElementById('batch-opts-trigger'));

    // Selecting Auto Fast shows consent again; clicking Allow & continue invokes request() synchronously
    selectOption('batch-engine', 'autoFast');
    await flush();
    expect(consentCard.classList.contains('hidden')).toBe(false);

    btnAllow.click();
    expect(permissionsRequestMock).toHaveBeenCalledTimes(1);
    await flush();
    expect(consentCard.classList.contains('hidden')).toBe(true);
    expect(storageLocal[BATCH_ENGINE_KEY]).toBe('autoFast');
    expect((document.getElementById('batch-engine') as HTMLSelectElement).value).toBe('autoFast');
  });

  it('dismisses Batch engine consent on Escape, Source switch, Export mode switch, and Settings while reverting cleanly back to Scroll', async () => {
    const { storageLocal, flush } = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      permissionsGranted: false,
      storageLocal: {
        [BATCH_ENGINE_KEY]: 'scroll',
        [EXPORTED_LEDGER_KEY]: { bookmarks: ['1'], likes: [], profile: [] },
      },
    });

    const consentCard = document.getElementById('batch-permission-card')!;
    const engineSelect = document.getElementById('batch-engine') as HTMLSelectElement;
    const summary = document.getElementById('batch-options-summary')!;
    const optsBox = document.getElementById('batch-opts-box')!;
    const trigger = document.getElementById('batch-opts-trigger') as HTMLButtonElement;
    const btnBackfill = document.getElementById('fetch-mode-resume') as HTMLButtonElement;
    const resetConfirm = document.getElementById('batch-reset-confirm')!;

    // 1. Escape hides consent card, prevents popup close, reverts to Scroll, and restores focus
    selectOption('batch-engine', 'autoFull');
    await flush();
    expect(consentCard.classList.contains('hidden')).toBe(false);
    expect(engineSelect.value).toBe('autoFull');
    expect(btnBackfill.disabled).toBe(true);

    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(esc);
    await flush();
    expect(esc.defaultPrevented).toBe(true);
    expect(consentCard.classList.contains('hidden')).toBe(true);
    expect(engineSelect.value).toBe('scroll');
    expect(storageLocal[BATCH_ENGINE_KEY]).toBe('scroll');
    expect(summary.textContent?.trim()).toBe('Scroll · .md · Off');
    expect(btnBackfill.disabled).toBe(false);
    expect(btnBackfill.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(trigger);

    // Next Escape with nothing open lets the browser close the popup
    const escIdle = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(escIdle);
    expect(escIdle.defaultPrevented).toBe(false);

    // 2. Layered Escape order: Batch reset confirm -> Batch engine consent -> Batch Options grid
    selectOption('batch-engine', 'autoFast');
    await flush();
    trigger.click();
    document.getElementById('btn-batch-reset')!.click();
    expect(resetConfirm.classList.contains('hidden')).toBe(false);
    expect(consentCard.classList.contains('hidden')).toBe(false);
    expect(optsBox.classList.contains('is-open')).toBe(true);

    const esc1 = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(esc1);
    expect(esc1.defaultPrevented).toBe(true);
    expect(resetConfirm.classList.contains('hidden')).toBe(true);
    expect(consentCard.classList.contains('hidden')).toBe(false);
    expect(optsBox.classList.contains('is-open')).toBe(true);

    const esc2 = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(esc2);
    await flush();
    expect(esc2.defaultPrevented).toBe(true);
    expect(consentCard.classList.contains('hidden')).toBe(true);
    expect(engineSelect.value).toBe('scroll');
    expect(optsBox.classList.contains('is-open')).toBe(true);

    const esc3 = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(esc3);
    expect(esc3.defaultPrevented).toBe(true);
    expect(optsBox.classList.contains('is-open')).toBe(false);

    // 3. Switching Source (Bookmarks -> Likes) cancels pending consent back to Scroll
    selectOption('batch-engine', 'autoFull');
    await flush();
    expect(consentCard.classList.contains('hidden')).toBe(false);
    document.getElementById('tab-batch-likes')!.click();
    await flush();
    expect(consentCard.classList.contains('hidden')).toBe(true);
    expect(engineSelect.value).toBe('scroll');
    document.getElementById('tab-batch-bookmarks')!.click();
    await flush();
    expect(consentCard.classList.contains('hidden')).toBe(true);
    expect(engineSelect.value).toBe('scroll');

    // 4. Switching Export mode (Batch -> Single) cancels pending consent back to Scroll
    selectOption('batch-engine', 'autoFast');
    await flush();
    expect(consentCard.classList.contains('hidden')).toBe(false);
    document.getElementById('tab-mode-single')!.click();
    await flush();
    expect(consentCard.classList.contains('hidden')).toBe(true);
    expect(engineSelect.value).toBe('scroll');
    document.getElementById('tab-mode-batch')!.click();
    await flush();
    expect(consentCard.classList.contains('hidden')).toBe(true);
    expect(engineSelect.value).toBe('scroll');

    // 5. Opening Settings cancels pending consent back to Scroll
    selectOption('batch-engine', 'autoFull');
    await flush();
    expect(consentCard.classList.contains('hidden')).toBe(false);
    document.getElementById('btn-settings')!.click();
    await flush();
    expect(consentCard.classList.contains('hidden')).toBe(true);
    expect(engineSelect.value).toBe('scroll');
    document.getElementById('btn-back')!.click();
    await flush();
    expect(consentCard.classList.contains('hidden')).toBe(true);
    expect(engineSelect.value).toBe('scroll');
  });
});

describe('Missing-only Auto setup checklist & conditional recovery cards', () => {
  it('displays only missing Auto setup steps, renumbers visible step, supports expandable Why?, and switches back via Use Scroll instead', async () => {
    const { flush } = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: {
        [BATCH_ENGINE_KEY]: 'autoFull',
      },
      graphqlReady: {
        bookmarks: { feed: true, tweetDetail: false },
        likes: { feed: false, tweetDetail: true },
        profile: { feed: true, tweetDetail: true },
      },
    });

    const steps = document.getElementById('graphql-steps')!;
    const pageRow = document.getElementById('graphql-step-page')!;
    const tweetRow = document.getElementById('graphql-step-tweet')!;
    const whyBtn = document.getElementById('btn-fix-step-tweet') as HTMLButtonElement;
    const whyHelp = document.getElementById('graphql-step-tweet-help')!;

    // Bookmarks: only tweetDetail is missing -> page row hidden, tweet row shown and numbered "1"
    expect(steps.classList.contains('hidden')).toBe(false);
    expect(pageRow.classList.contains('hidden')).toBe(true);
    expect(tweetRow.classList.contains('hidden')).toBe(false);
    expect(tweetRow.querySelector('.xc-step-num')!.textContent).toBe('1');
    expect(whyBtn.getAttribute('aria-expanded')).toBe('false');
    expect(whyHelp.classList.contains('hidden')).toBe(true);

    // Expand Why?
    whyBtn.click();
    expect(whyBtn.getAttribute('aria-expanded')).toBe('true');
    expect(whyHelp.classList.contains('hidden')).toBe(false);

    // Switch to Likes: only feed is missing -> page row shown, tweet row hidden
    document.getElementById('tab-batch-likes')!.click();
    await flush();
    expect(steps.classList.contains('hidden')).toBe(false);
    expect(pageRow.classList.contains('hidden')).toBe(false);
    expect(tweetRow.classList.contains('hidden')).toBe(true);
    expect(pageRow.textContent).toContain('Reload Likes tab');

    // Switch to Profile: both ready -> checklist completely hidden
    document.getElementById('tab-batch-profile')!.click();
    await flush();
    expect(steps.classList.contains('hidden')).toBe(true);

    // Switch back to Likes and click Use Scroll instead -> falls back to Scroll and hides checklist
    document.getElementById('tab-batch-likes')!.click();
    await flush();
    expect(steps.classList.contains('hidden')).toBe(false);
    document.getElementById('btn-use-scroll')!.click();
    await flush();
    expect(steps.classList.contains('hidden')).toBe(true);
    expect((document.getElementById('batch-engine') as HTMLSelectElement).value).toBe('scroll');
  });

  it('shows honest Rate limit warning with no retired terms, updates Readiness Strip, and scopes notice to its source', async () => {
    const { flush } = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: {
        [BATCH_ENGINE_KEY]: 'autoFull',
      },
      graphqlProgress: {
        status: 'done',
        source: 'bookmarks',
        phase: 'Done',
        done: 42,
        total: 100,
        exported: 42,
        skipped: 0,
        rateLimited: true,
      },
    });

    const card = document.getElementById('batch-rate-limit')!;
    expect(card.classList.contains('hidden')).toBe(false);
    expect(card.textContent).toContain('protect your X session');
    expect(card.textContent).toContain('unfinished posts');
    expect(card.textContent).toContain('15 minutes');
    expect(card.textContent?.toLowerCase()).not.toContain('soft');
    expect(card.textContent?.toLowerCase()).not.toContain('resume mode');
    expect(document.getElementById('batch-readiness-status')!.textContent?.trim()).toBe(
      'Bookmarks · Rate limit'
    );

    // Dismissing hides the card and restores idle Readiness Strip state
    document.getElementById('btn-rate-limit-dismiss')!.click();
    await flush();
    expect(card.classList.contains('hidden')).toBe(true);
    expect(document.getElementById('batch-readiness-status')!.textContent?.trim()).toBe(
      'Bookmarks · Catch-up'
    );
  });

  it('persists Got it dismissal across popup reopens for rate-limit and exhausted notices without dismissing on tab switch', async () => {
    const rateLimitProgress: GraphqlBatchProgress = {
      status: 'done',
      source: 'bookmarks',
      phase: 'Done',
      done: 42,
      total: 100,
      exported: 42,
      skipped: 0,
      rateLimited: true,
    };

    const first = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: { [BATCH_ENGINE_KEY]: 'autoFull' },
      graphqlProgress: rateLimitProgress,
    });
    expect(document.getElementById('batch-rate-limit')!.classList.contains('hidden')).toBe(false);

    // Switching source tabs should not permanently dismiss an unacknowledged notice
    document.getElementById('tab-batch-likes')!.click();
    await first.flush();
    expect(first.sendMessageMock).not.toHaveBeenCalledWith({
      action: 'GRAPHQL_BATCH_DISMISS_NOTICE',
    });

    // Reopening on Bookmarks still shows the unacknowledged notice until Got it is clicked
    const second = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: { [BATCH_ENGINE_KEY]: 'autoFull' },
      graphqlProgress: rateLimitProgress,
    });
    expect(document.getElementById('batch-rate-limit')!.classList.contains('hidden')).toBe(false);

    document.getElementById('btn-rate-limit-dismiss')!.click();
    await second.flush();
    expect(second.sendMessageMock).toHaveBeenCalledWith({
      action: 'GRAPHQL_BATCH_DISMISS_NOTICE',
    });

    // Reopening after background processes GRAPHQL_BATCH_DISMISS_NOTICE keeps the notice hidden
    await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: { [BATCH_ENGINE_KEY]: 'autoFull' },
      graphqlProgress: { ...rateLimitProgress, rateLimited: false, exhausted: false },
    });
    expect(document.getElementById('batch-rate-limit')!.classList.contains('hidden')).toBe(true);
    expect(document.getElementById('batch-readiness-status')!.textContent?.trim()).toBe(
      'Bookmarks · Catch-up'
    );

    // Same for Backfill exhausted notice
    const exhaustedProgress: GraphqlBatchProgress = {
      status: 'done',
      source: 'bookmarks',
      phase: 'Done',
      done: 120,
      total: 120,
      exported: 120,
      skipped: 0,
      exhausted: true,
    };
    const third = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: { [BATCH_ENGINE_KEY]: 'autoFull', [FETCH_MODE_KEY]: 'resume' },
      graphqlProgress: exhaustedProgress,
    });
    expect(document.getElementById('batch-exhausted')!.classList.contains('hidden')).toBe(false);

    document.getElementById('btn-exhausted-dismiss')!.click();
    await third.flush();
    expect(third.sendMessageMock).toHaveBeenCalledWith({
      action: 'GRAPHQL_BATCH_DISMISS_NOTICE',
    });

    await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: { [BATCH_ENGINE_KEY]: 'autoFull', [FETCH_MODE_KEY]: 'resume' },
      graphqlProgress: { ...exhaustedProgress, rateLimited: false, exhausted: false },
    });
    expect(document.getElementById('batch-exhausted')!.classList.contains('hidden')).toBe(true);
    expect(document.getElementById('batch-readiness-status')!.textContent?.trim()).toBe(
      'Bookmarks · Backfill'
    );
  });

  it('shows Backfill exhaustion completion notice when progress.exhausted is true and scopes to its source', async () => {
    const { flush } = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history/likes',
      storageLocal: {
        [BATCH_ENGINE_KEY]: 'autoFull',
        [FETCH_MODE_KEY]: 'resume',
      },
      graphqlProgress: {
        status: 'done',
        source: 'bookmarks',
        phase: 'Done',
        done: 120,
        total: 120,
        exported: 120,
        skipped: 0,
        exhausted: true,
      },
    });

    // Opened on Likes while exhaustion was for Bookmarks -> card must NOT leak onto Likes
    const exhaustedCard = document.getElementById('batch-exhausted')!;
    expect(exhaustedCard.classList.contains('hidden')).toBe(true);
    expect(document.getElementById('batch-readiness-status')!.textContent?.trim()).toBe(
      'Likes · Backfill'
    );

    // Now test opening directly on the exhausted source (Bookmarks)
    await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: {
        [BATCH_ENGINE_KEY]: 'autoFull',
        [FETCH_MODE_KEY]: 'resume',
      },
      graphqlProgress: {
        status: 'done',
        source: 'bookmarks',
        phase: 'Done',
        done: 120,
        total: 120,
        exported: 120,
        skipped: 0,
        exhausted: true,
      },
    });

    const card = document.getElementById('batch-exhausted')!;
    expect(card.classList.contains('hidden')).toBe(false);
    expect(card.textContent).toContain('All posts archived');
    expect(card.textContent).toContain('120');
    expect(document.getElementById('batch-readiness-status')!.textContent?.trim()).toBe(
      'Bookmarks · Complete'
    );

    document.getElementById('btn-exhausted-dismiss')!.click();
    await flush();
    expect(card.classList.contains('hidden')).toBe(true);
  });

  it('renders proactive Download flood guard with 1-click Turn on Zip or Use One for all when local media blocks Zip', async () => {
    const { storageLocal, flush } = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: {
        [BATCH_ENGINE_KEY]: 'autoFull',
        [SETTINGS_KEY]: {
          batchZip: false,
          batchOutput: 'separate',
          batchFormat: 'md',
          downloadImages: false,
          saveVideos: false,
        },
      },
    });

    const flood = document.getElementById('flood-hint')!;
    const floodBtn = document.getElementById('flood-fix') as HTMLButtonElement;

    expect(flood.classList.contains('hidden')).toBe(false);
    expect(floodBtn.textContent).toBe('Turn on Zip');

    // Enabling local Images blocks Zip -> button switches to "Use One for all"
    selectOption('save-local', 'images');
    await flush();
    expect(flood.classList.contains('hidden')).toBe(false);
    expect(floodBtn.textContent).toBe('Use One for all');

    // 1-click fix switches Files to One for all and hides flood guard
    floodBtn.click();
    await flush();
    expect((document.getElementById('batch-output') as HTMLSelectElement).value).toBe('combined');
    expect((storageLocal[SETTINGS_KEY] as { batchOutput?: string }).batchOutput).toBe('combined');
    expect(flood.classList.contains('hidden')).toBe(true);

    // Switch back to One per post + local media Off -> Turn on Zip fixes in 1 click
    selectOption('save-local', 'off');
    selectOption('batch-output', 'separate');
    await flush();
    expect(flood.classList.contains('hidden')).toBe(false);
    expect(floodBtn.textContent).toBe('Turn on Zip');

    floodBtn.click();
    await flush();
    expect((document.getElementById('chk-zip') as HTMLInputElement).checked).toBe(true);
    expect((document.getElementById('chk-zip-single') as HTMLInputElement).checked).toBe(true);
    expect((storageLocal[SETTINGS_KEY] as { batchZip?: boolean }).batchZip).toBe(true);
    expect(flood.classList.contains('hidden')).toBe(true);
  });
});

describe('Bottom-anchored task-aware CTAs & live Progress dock', () => {
  it('displays task-aware idle CTAs across Catch-up, Backfill, Date range, Timeline, Selection, Open Bookmarks, and same-source Add to queue', async () => {
    const { flush } = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: {
        [BATCH_ENGINE_KEY]: 'autoFull',
        [FETCH_MODE_KEY]: 'recent',
      },
      harvest: { source: 'bookmarks', urls: [] },
    });

    const ctaLabel = (): string => document.getElementById('btn-batch-label')!.textContent!.trim();

    expect(ctaLabel()).toBe('Catch up Bookmarks');

    document.getElementById('fetch-mode-resume')!.click();
    await flush();
    expect(ctaLabel()).toBe('Backfill Bookmarks');

    document.getElementById('fetch-mode-daterange')!.click();
    await flush();
    expect(ctaLabel()).toBe('Export Bookmarks range');

    // Selection -> Select tweets…
    document.getElementById('tab-batch-selection')!.click();
    await flush();
    expect(ctaLabel()).toBe('Select tweets…');

    // Timeline on /home with loaded posts -> Export Timeline (2)
    await bootBatchPopup({
      activeTabUrl: 'https://x.com/home',
      storageLocal: {
        [BATCH_ENGINE_KEY]: 'scroll',
        batchTab: 'timeline',
      },
      harvest: {
        source: 'timeline',
        urls: ['https://x.com/a/status/1', 'https://x.com/b/status/2'],
      },
    });
    expect(ctaLabel()).toBe('Export Timeline (2)');

    // Scroll + Bookmarks while on /home -> Open Bookmarks
    document.getElementById('tab-batch-bookmarks')!.click();
    await flush();
    expect(ctaLabel()).toBe('Open Bookmarks');

    // Active same-source Scroll job on Bookmarks (even when Auto Full is saved) -> Add to queue (2 new)
    await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: {
        [BATCH_ENGINE_KEY]: 'autoFull',
      },
      scrollJob: {
        id: 'scroll-1',
        status: 'running',
        origin: 'bookmarks',
        total: 5,
        completed: 2,
        failed: 0,
        folder: 'xclipper',
        queuedIds: ['100'],
      },
      harvest: {
        source: 'bookmarks',
        urls: [
          'https://x.com/a/status/100',
          'https://x.com/b/status/101',
          'https://x.com/c/status/102',
        ],
      },
    });
    const btnBatch = document.getElementById('btn-batch') as HTMLButtonElement;
    expect(btnBatch.classList.contains('hidden')).toBe(false);
    expect(btnBatch.disabled).toBe(false);
    expect(ctaLabel()).toBe('Add to queue (2 new)');
  });

  it('transforms dock in place into live Progress Card for Scroll running/paused and Auto running with Stopping keeps saved files and reduced-motion striped bar CSS', async () => {
    // 1. Scroll running (no newly scrolled items to append -> CTA hidden, Progress Card visible)
    await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: { [BATCH_ENGINE_KEY]: 'scroll' },
      scrollJob: {
        id: 'scroll-run',
        status: 'running',
        origin: 'bookmarks',
        total: 10,
        completed: 4,
        failed: 0,
        folder: 'xclipper',
        queuedIds: ['1'],
      },
      harvest: { source: 'bookmarks', urls: ['https://x.com/a/status/1'] },
    });

    expect(document.getElementById('batch-readiness-status')!.textContent?.trim()).toBe(
      'Bookmarks · Running'
    );
    expect(document.getElementById('btn-batch')!.classList.contains('hidden')).toBe(true);
    expect(document.getElementById('batch-progress')!.classList.contains('hidden')).toBe(false);
    expect(document.getElementById('batch-progress-text')!.textContent).toBe(
      'Exporting Bookmarks…'
    );
    expect(document.getElementById('batch-progress-count')!.textContent).toBe('4 / 10');
    expect(document.getElementById('batch-progress-note')!.textContent).toBe(
      'Stopping keeps saved files.'
    );
    expect(document.getElementById('btn-batch-pause')!.classList.contains('hidden')).toBe(false);
    expect(document.getElementById('btn-batch-pause')!.textContent).toBe('Pause');
    expect(document.getElementById('btn-batch-cancel')!.classList.contains('hidden')).toBe(false);

    // 2. Scroll paused -> Paused badge, Resume button, striped .is-paused fill, Stopping keeps saved files
    await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: { [BATCH_ENGINE_KEY]: 'scroll' },
      scrollJob: {
        id: 'scroll-pause',
        status: 'paused',
        origin: 'bookmarks',
        total: 10,
        completed: 4,
        failed: 0,
        folder: 'xclipper',
        queuedIds: ['1'],
      },
      harvest: { source: 'bookmarks', urls: ['https://x.com/a/status/1'] },
    });

    expect(document.getElementById('batch-readiness-status')!.textContent?.trim()).toBe(
      'Bookmarks · Paused'
    );
    expect(document.getElementById('btn-batch-pause')!.textContent).toBe('Resume');
    expect(document.getElementById('batch-bar-fill')!.classList.contains('is-paused')).toBe(true);
    expect(document.getElementById('batch-progress-note')!.textContent).toBe(
      'Stopping keeps saved files.'
    );

    // 3. Auto Full running (indeterminate fetching phase) -> shows both source and active phase; Pause hidden, Stop visible
    await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: { [BATCH_ENGINE_KEY]: 'autoFull' },
      graphqlProgress: {
        status: 'running',
        source: 'bookmarks',
        phase: 'Fetching posts…',
        done: 20,
        total: 0,
        exported: 0,
        skipped: 0,
      },
    });

    expect(document.getElementById('batch-readiness-status')!.textContent?.trim()).toBe(
      'Bookmarks · Running'
    );
    expect(document.getElementById('btn-batch')!.classList.contains('hidden')).toBe(true);
    expect(document.getElementById('batch-progress')!.classList.contains('hidden')).toBe(false);
    expect(document.getElementById('batch-progress-text')!.textContent).toBe(
      'Bookmarks · Fetching posts…'
    );
    expect(document.getElementById('batch-bar')!.classList.contains('indeterminate')).toBe(true);
    expect(document.getElementById('batch-progress-note')!.textContent).toBe(
      'Stopping keeps saved files.'
    );
    expect(document.getElementById('btn-batch-pause')!.classList.contains('hidden')).toBe(true);
    expect(document.getElementById('btn-batch-cancel')!.classList.contains('hidden')).toBe(false);

    // 4. Static striped/patterned paused & indeterminate bar styling under prefers-reduced-motion: reduce
    const css = readFileSync(POPUP_CSS_PATH, 'utf8');
    expect(css).toMatch(/\.xc-progress-fill\.is-paused\s*\{[^}]*repeating-linear-gradient/s);
    expect(css).toMatch(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[^}]*\.xc-progress-track\.indeterminate\s+\.xc-progress-fill\s*\{[^}]*animation:\s*none[^}]*repeating-linear-gradient/s
    );
  });
});

describe('Batch review-fix regressions', () => {
  it('keeps missing Auto setup checklist visible after switching Batch -> Single -> Batch', async () => {
    const { flush } = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: { [BATCH_ENGINE_KEY]: 'autoFull' },
      graphqlReady: { bookmarks: { feed: false, tweetDetail: true } },
    });

    const steps = document.getElementById('graphql-steps')!;
    expect(steps.classList.contains('hidden')).toBe(false);

    document.getElementById('tab-mode-single')!.click();
    await flush();
    document.getElementById('tab-mode-batch')!.click();
    await flush();

    expect(steps.classList.contains('hidden')).toBe(false);
    expect(document.getElementById('graphql-step-page')!.classList.contains('hidden')).toBe(false);
  });

  it('auto-collapses Options when selecting ungranted Auto engine and avoids swallowing clicks on buttons below Options', async () => {
    const { flush } = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      permissionsGranted: false,
      permissionRequestAllows: true,
      storageLocal: {
        [BATCH_ENGINE_KEY]: 'scroll',
        [SETTINGS_KEY]: { batchZip: false, batchOutput: 'separate', batchFormat: 'md' },
      },
    });

    const optsBox = document.getElementById('batch-opts-box')!;
    const trigger = document.getElementById('batch-opts-trigger') as HTMLButtonElement;

    // Open Options and pick ungranted Auto Full -> Options auto-collapses so consent card is in view
    trigger.click();
    expect(optsBox.classList.contains('is-open')).toBe(true);
    selectOption('batch-engine', 'autoFull');
    await flush();
    expect(optsBox.classList.contains('is-open')).toBe(false);
    expect(document.getElementById('batch-permission-card')!.classList.contains('hidden')).toBe(false);
    expect(document.getElementById('batch-options-summary')!.textContent).toContain('Auto Full');

    // Grant access -> flood guard appears below Options; open Options and click Turn on Zip below it
    document.getElementById('btn-permission-allow')!.click();
    await flush();
    expect(document.getElementById('flood-hint')!.classList.contains('hidden')).toBe(false);

    trigger.click();
    expect(optsBox.classList.contains('is-open')).toBe(true);
    const floodBtn = document.getElementById('flood-fix') as HTMLButtonElement;
    // pointerdown on button below Options must NOT collapse mid-click before click lands
    floodBtn.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(optsBox.classList.contains('is-open')).toBe(true);
    floodBtn.click();
    await flush();
    expect(optsBox.classList.contains('is-open')).toBe(false);
    expect((document.getElementById('chk-zip') as HTMLInputElement).checked).toBe(true);
  });

  it('syncs granted X access between Allow & continue and Save locally -> Media, disables Date inputs mid-run, and restores focus after per-source Reset', async () => {
    const { permissionsRequestMock, tabsReloadMock, flush } = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      permissionsGranted: false,
      permissionRequestAllows: true,
      storageLocal: {
        [BATCH_ENGINE_KEY]: 'scroll',
        [EXPORTED_LEDGER_KEY]: { bookmarks: ['1'], likes: [], profile: [] },
      },
    });

    // Grant via Allow & continue -> Save locally -> Media must NOT re-prompt or reload tab
    selectOption('batch-engine', 'autoFull');
    await flush();
    document.getElementById('btn-permission-allow')!.click();
    await flush();
    expect(permissionsRequestMock).toHaveBeenCalledTimes(1);

    selectOption('save-local', 'media');
    await flush();
    expect(permissionsRequestMock).toHaveBeenCalledTimes(1);
    expect(tabsReloadMock).not.toHaveBeenCalled();

    // Confirming per-source Reset when count drops to 0 focuses active source tab (not disabled Reset / body)
    document.getElementById('btn-batch-reset')!.click();
    document.getElementById('btn-batch-reset-confirm')!.click();
    await flush();
    expect(document.activeElement).toBe(document.getElementById('tab-batch-bookmarks'));

    // Running GraphQL Date range job disables Date inputs & Clear
    await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: {
        [BATCH_ENGINE_KEY]: 'autoFull',
        [FETCH_MODE_KEY]: 'dateRange',
      },
      graphqlProgress: {
        status: 'running',
        source: 'bookmarks',
        phase: 'Fetching posts…',
        done: 5,
        total: 10,
        exported: 5,
        skipped: 0,
      },
    });
    expect((document.getElementById('graphql-date-from') as HTMLInputElement).disabled).toBe(true);
    expect((document.getElementById('graphql-date-to') as HTMLInputElement).disabled).toBe(true);
    expect((document.getElementById('graphql-date-clear') as HTMLButtonElement).disabled).toBe(true);
  });

  it('does not snap Options shut on 800ms Scroll job poll ticks and keeps Line 1 & Line 2 on the running source', async () => {
    const { flush } = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: {
        [BATCH_ENGINE_KEY]: 'scroll',
        [EXPORTED_LEDGER_KEY]: { bookmarks: ['1', '2', '3'], likes: ['9'], profile: [] },
      },
      scrollJob: {
        id: 'scroll-poll',
        status: 'running',
        origin: 'bookmarks',
        total: 10,
        completed: 2,
        failed: 0,
        folder: 'xclipper',
        queuedIds: ['1'],
      },
      harvest: { source: 'bookmarks', urls: ['https://x.com/a/status/1'] },
    });

    // Open Options while Scroll job runs and advance past 800ms poll tick
    document.getElementById('batch-opts-trigger')!.click();
    expect(document.getElementById('batch-opts-box')!.classList.contains('is-open')).toBe(true);
    await vi.advanceTimersByTimeAsync(900);
    await flush();
    expect(document.getElementById('batch-opts-box')!.classList.contains('is-open')).toBe(true);

    // Switch tab to Likes while Bookmarks is running -> Line 1 and Line 2 stay aligned on Bookmarks (3 archived)
    document.getElementById('tab-batch-likes')!.click();
    await flush();
    expect(document.getElementById('batch-readiness-status')!.textContent?.trim()).toBe(
      'Bookmarks · Running'
    );
    expect(document.getElementById('batch-readiness-count')!.textContent?.trim()).toBe(
      '3 archived'
    );
  });

  it('shows inline Batch Save locally -> Media consent card, collapses Options, and dismisses on Cancel, Escape, source/mode switch, and Settings', async () => {
    const { permissionsRequestMock, flush } = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      permissionsGranted: false,
      permissionRequestAllows: true,
      storageLocal: { [BATCH_ENGINE_KEY]: 'scroll' },
    });

    const optsBox = document.getElementById('batch-opts-box')!;
    const trigger = document.getElementById('batch-opts-trigger') as HTMLButtonElement;
    const card = document.getElementById('batch-media-permission-card')!;

    // 1. Selecting Media without permission collapses Options and reveals inline consent card (no request yet)
    trigger.click();
    expect(optsBox.classList.contains('is-open')).toBe(true);
    selectOption('save-local', 'media');
    await flush();
    expect(permissionsRequestMock).not.toHaveBeenCalled();
    expect(optsBox.classList.contains('is-open')).toBe(false);
    expect(card.classList.contains('hidden')).toBe(false);
    expect((document.getElementById('save-local') as HTMLSelectElement).value).toBe('off');

    // 2. Cancel hides card and restores focus to Options trigger
    document.getElementById('btn-batch-media-cancel')!.click();
    expect(card.classList.contains('hidden')).toBe(true);
    expect(document.activeElement).toBe(trigger);

    // 3. Escape dismisses card without closing popup and restores focus
    selectOption('save-local', 'media');
    expect(card.classList.contains('hidden')).toBe(false);
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(card.classList.contains('hidden')).toBe(true);
    expect(document.activeElement).toBe(trigger);

    // 4. Switching source dismisses card
    selectOption('save-local', 'media');
    expect(card.classList.contains('hidden')).toBe(false);
    document.getElementById('tab-batch-likes')!.click();
    await flush();
    expect(card.classList.contains('hidden')).toBe(true);

    // 5. Switching mode (Batch -> Single) dismisses card
    selectOption('save-local', 'media');
    expect(card.classList.contains('hidden')).toBe(false);
    document.getElementById('tab-mode-single')!.click();
    await flush();
    expect(card.classList.contains('hidden')).toBe(true);
    document.getElementById('tab-mode-batch')!.click();
    await flush();

    // 6. Opening Settings dismisses card
    selectOption('save-local', 'media');
    expect(card.classList.contains('hidden')).toBe(false);
    document.getElementById('btn-settings')!.click();
    expect(card.classList.contains('hidden')).toBe(true);
    document.getElementById('btn-back')!.click();

    // 7. Switching Batch format away from Markdown dismisses card
    selectOption('save-local', 'media');
    expect(card.classList.contains('hidden')).toBe(false);
    selectOption('batch-format', 'html');
    expect(card.classList.contains('hidden')).toBe(true);
    selectOption('batch-format', 'md');

    // 8. Allow & continue grants access, commits Media, and syncs to Single + Auto engine
    selectOption('save-local', 'media');
    document.getElementById('btn-batch-media-allow')!.click();
    await flush();
    expect(permissionsRequestMock).toHaveBeenCalledTimes(1);
    expect(card.classList.contains('hidden')).toBe(true);
    expect((document.getElementById('save-local') as HTMLSelectElement).value).toBe('media');
    expect(document.getElementById('btn-save-local-media')!.getAttribute('aria-pressed')).toBe('true');

    // Picking Auto Full now skips consent because shared permission cache is updated
    selectOption('batch-engine', 'autoFull');
    await flush();
    expect(document.getElementById('batch-permission-card')!.classList.contains('hidden')).toBe(true);
  });

  it('syncs permission revocation (onRemoved) across both Single and Batch while the popup is open', async () => {
    const { setPermissionsGranted, flush } = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      permissionsGranted: true,
      permissionRequestAllows: false,
      storageLocal: { [BATCH_ENGINE_KEY]: 'scroll' },
    });

    // Initially granted -> picking Auto Full succeeds without consent
    selectOption('batch-engine', 'autoFull');
    await flush();
    expect(document.getElementById('batch-permission-card')!.classList.contains('hidden')).toBe(true);
    expect((document.getElementById('batch-engine') as HTMLSelectElement).value).toBe('autoFull');

    // Revoke permission while popup stays open
    setPermissionsGranted(false);
    await flush();

    // Batch engine falls back to Scroll and re-selecting Auto Full requires consent
    expect((document.getElementById('batch-engine') as HTMLSelectElement).value).toBe('scroll');
    selectOption('batch-engine', 'autoFull');
    await flush();
    expect(document.getElementById('batch-permission-card')!.classList.contains('hidden')).toBe(false);

    // Batch Save locally -> Media requires consent and dismisses #batch-permission-card (no stacked consent cards)
    selectOption('save-local', 'media');
    await flush();
    expect(document.getElementById('batch-media-permission-card')!.classList.contains('hidden')).toBe(false);
    expect(document.getElementById('batch-permission-card')!.classList.contains('hidden')).toBe(true);
    expect((document.getElementById('batch-engine') as HTMLSelectElement).value).toBe('scroll');

    // Re-selecting Auto Full dismisses #batch-media-permission-card in the opposite direction
    selectOption('batch-engine', 'autoFull');
    await flush();
    expect(document.getElementById('batch-permission-card')!.classList.contains('hidden')).toBe(false);
    expect(document.getElementById('batch-media-permission-card')!.classList.contains('hidden')).toBe(true);

    // Single Save locally -> Media also reflects revoked state and shows Single consent
    document.getElementById('tab-mode-single')!.click();
    await flush();
    document.getElementById('btn-save-local-media')!.click();
    expect(document.getElementById('single-media-permission-card')!.classList.contains('hidden')).toBe(false);
  });

  it('displays both localized source and active GraphQL phase across Expanding, Writing, @handle profile, and empty-phase fallback', async () => {
    await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: { [BATCH_ENGINE_KEY]: 'autoFull' },
      graphqlProgress: {
        status: 'running',
        source: 'bookmarks',
        phase: 'Expanding threads & articles…',
        done: 12,
        total: 40,
        exported: 0,
        skipped: 0,
      },
    });
    expect(document.getElementById('batch-progress-text')!.textContent).toBe(
      'Bookmarks · Expanding threads & articles…'
    );
    expect(document.getElementById('batch-progress-count')!.textContent).toBe('12 / 40');

    await bootBatchPopup({
      activeTabUrl: 'https://x.com/karpathy',
      storageLocal: { [BATCH_ENGINE_KEY]: 'autoFast' },
      graphqlProgress: {
        status: 'running',
        source: 'profile',
        handle: 'karpathy',
        phase: 'Writing files…',
        done: 5,
        total: 10,
        exported: 5,
        skipped: 0,
      },
    });
    expect(document.getElementById('batch-progress-text')!.textContent).toBe(
      '@karpathy · Writing files…'
    );

    // Fallback to batch_exporting_source when phase is empty
    await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history/likes',
      storageLocal: { [BATCH_ENGINE_KEY]: 'autoFull' },
      graphqlProgress: {
        status: 'running',
        source: 'likes',
        phase: '',
        done: 3,
        total: 10,
        exported: 3,
        skipped: 0,
      },
    });
    expect(document.getElementById('batch-progress-text')!.textContent).toBe(
      'Exporting Likes…'
    );
    expect(document.getElementById('batch-bar')!.getAttribute('aria-valuenow')).toBe('30');
  });

  it('normalizes inverted Date range inputs on load and change without cross-locking pickers, and recovers cleanly if batch start IPC throws', async () => {
    const { flush } = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: {
        [BATCH_ENGINE_KEY]: 'autoFull',
        [FETCH_DATE_FROM_KEY]: '2026-08-01',
        [FETCH_DATE_TO_KEY]: '2026-02-01',
      },
      graphqlReady: { feed: true, tweetDetail: true },
    });

    document.getElementById('fetch-mode-daterange')!.click();
    await flush();

    const fromInput = document.getElementById('graphql-date-from') as HTMLInputElement;
    const toInput = document.getElementById('graphql-date-to') as HTMLInputElement;
    // Persisted inverted range normalizes immediately on load without setting min/max locks
    expect(fromInput.value).toBe('2026-02-01');
    expect(toInput.value).toBe('2026-08-01');
    expect(fromInput.hasAttribute('max')).toBe(false);
    expect(toInput.hasAttribute('min')).toBe(false);

    fromInput.value = '2026-06-01';
    fromInput.dispatchEvent(new Event('change'));
    toInput.value = '2026-01-15';
    toInput.dispatchEvent(new Event('change'));

    // Inverted user edits normalize immediately while leaving native date pickers unlocked
    expect(fromInput.value).toBe('2026-01-15');
    expect(toInput.value).toBe('2026-06-01');
    expect(fromInput.hasAttribute('max')).toBe(false);
    expect(toInput.hasAttribute('min')).toBe(false);

    // Clearing empties both fields
    document.getElementById('graphql-date-clear')!.click();
    expect(fromInput.value).toBe('');
    expect(toInput.value).toBe('');

    // If background throws during GRAPHQL_BATCH_START, CTA re-enables with error alert
    const sendMessageMock = chrome.runtime.sendMessage as ReturnType<typeof vi.fn>;
    sendMessageMock.mockImplementation((msg: { action?: string }) => {
      if (msg.action === 'GRAPHQL_BATCH_START') {
        return Promise.reject(new Error('Service worker unavailable'));
      }
      if (msg.action === 'GRAPHQL_BATCH_READY') {
        return Promise.resolve({ feed: true, tweetDetail: true });
      }
      return Promise.resolve(undefined);
    });
    const btnBatch = document.getElementById('btn-batch') as HTMLButtonElement;
    btnBatch.click();
    await flush();

    expect(btnBatch.disabled).toBe(false);
    const progress = document.getElementById('batch-progress')!;
    expect(progress.classList.contains('hidden')).toBe(false);
    expect(progress.classList.contains('is-error')).toBe(true);
    expect(progress.getAttribute('role')).toBe('alert');
  });

  it('allows Stop while Pause is in flight, deduplicates GraphQL cancel, and keeps active progress intact if append IPC throws', async () => {
    const runningJob = {
      id: 'job-1',
      status: 'running' as const,
      origin: 'bookmarks' as const,
      completed: 1,
      failed: 0,
      total: 3,
      queuedIds: ['1', '2', '3'],
    };
    const { flush } = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: { [BATCH_ENGINE_KEY]: 'scroll' },
      scrollJob: runningJob,
      harvest: {
        source: 'bookmarks',
        urls: [
          'https://x.com/u/status/1',
          'https://x.com/u/status/2',
          'https://x.com/u/status/3',
          'https://x.com/u/status/4',
        ],
      },
    });

    const sendMessageMock = chrome.runtime.sendMessage as ReturnType<typeof vi.fn>;
    let resolvePause!: () => void;
    const sentControls: string[] = [];
    sendMessageMock.mockImplementation((msg: { action?: string; control?: string }) => {
      if (msg.action === 'SCROLL_BATCH_CONTROL' && msg.control === 'pause') {
        sentControls.push('pause');
        return new Promise<void>((resolve) => {
          resolvePause = resolve;
        });
      }
      if (msg.action === 'SCROLL_BATCH_CONTROL' && msg.control === 'cancel') {
        sentControls.push('cancel');
        return Promise.resolve();
      }
      if (msg.action === 'SCROLL_BATCH_APPEND') {
        return Promise.reject(new Error('Background restarting'));
      }
      if (msg.action === 'SCROLL_BATCH_STATUS') {
        return Promise.resolve({ job: runningJob });
      }
      return Promise.resolve(undefined);
    });

    // Failing SCROLL_BATCH_APPEND must NOT clobber the active progress bar or hide Pause/Stop
    const btnBatch = document.getElementById('btn-batch') as HTMLButtonElement;
    expect(btnBatch.disabled).toBe(false);
    btnBatch.click();
    await flush();
    expect(document.getElementById('batch-progress')!.classList.contains('is-error')).toBe(false);
    expect(document.getElementById('batch-bar')!.classList.contains('hidden')).toBe(false);
    expect(document.getElementById('batch-progress-actions')!.classList.contains('hidden')).toBe(false);

    // Clicking Stop while Pause is still in flight must NOT be dropped
    const btnPause = document.getElementById('btn-batch-pause') as HTMLButtonElement;
    const btnCancel = document.getElementById('btn-batch-cancel') as HTMLButtonElement;
    btnPause.click();
    btnCancel.click();
    await flush();
    expect(sentControls).toEqual(['pause', 'cancel']);
    resolvePause();
    await flush();

    // GraphQL Stop button deduplicates concurrent clicks while in flight
    await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      storageLocal: { [BATCH_ENGINE_KEY]: 'autoFull' },
      graphqlProgress: {
        status: 'running',
        source: 'bookmarks',
        phase: 'Fetching posts…',
        done: 5,
        total: 20,
        exported: 0,
        skipped: 0,
      },
    });
    let resolveGqlCancel!: () => void;
    let gqlCancelCalls = 0;
    (chrome.runtime.sendMessage as ReturnType<typeof vi.fn>).mockImplementation(
      (msg: { action?: string }) => {
        if (msg.action === 'GRAPHQL_BATCH_CANCEL') {
          gqlCancelCalls += 1;
          return new Promise<void>((resolve) => {
            resolveGqlCancel = resolve;
          });
        }
        return Promise.resolve(undefined);
      }
    );
    const gqlCancelBtn = document.getElementById('btn-batch-cancel') as HTMLButtonElement;
    gqlCancelBtn.click();
    gqlCancelBtn.click();
    expect(gqlCancelCalls).toBe(1);
    expect(gqlCancelBtn.disabled).toBe(true);
    resolveGqlCancel();
    await flush();
    expect(gqlCancelBtn.disabled).toBe(false);
  });

  it('hides primary CTA immediately after starting a Scroll batch without flashing Add to queue for just-queued posts', async () => {
    const urls = ['https://x.com/a/status/101', 'https://x.com/a/status/102'];
    const { sendMessageMock, flush } = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      harvest: { source: 'bookmarks', urls },
      storageLocal: { [BATCH_ENGINE_KEY]: 'scroll' },
    });

    const btnBatch = document.getElementById('btn-batch') as HTMLButtonElement;
    expect(btnBatch.classList.contains('hidden')).toBe(false);
    expect(btnBatch.disabled).toBe(false);

    sendMessageMock.mockImplementation(async (msg: { action?: string }) => {
      if (msg.action === 'SCROLL_BATCH_START') return { success: true };
      if (msg.action === 'SCROLL_BATCH_STATUS') {
        return {
          job: {
            id: 'job-start',
            status: 'running',
            origin: 'bookmarks',
            total: 2,
            completed: 0,
            failed: 0,
            queuedIds: ['101', '102'],
          },
        };
      }
      return undefined;
    });

    btnBatch.click();
    await flush();

    expect(btnBatch.classList.contains('hidden')).toBe(true);
    expect(document.getElementById('batch-progress')!.classList.contains('hidden')).toBe(false);
  });

  it('does not leak previous source archived count or GraphQL checklist copy synchronously on source switch', async () => {
    let resolveLikesReady!: (v: { feed: boolean; tweetDetail: boolean }) => void;
    const { sendMessageMock, flush } = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      permissionsGranted: true,
      storageLocal: {
        [BATCH_ENGINE_KEY]: 'autoFull',
        [EXPORTED_LEDGER_KEY]: { bookmarks: ['1', '2', '3'], likes: [], profile: [] },
      },
      graphqlReady: {
        bookmarks: { feed: false, tweetDetail: true },
        likes: { feed: true, tweetDetail: true },
      },
    });

    expect(document.getElementById('batch-readiness-count')!.textContent).toBe('3 archived');
    expect(document.getElementById('graphql-steps')!.classList.contains('hidden')).toBe(false);

    // Hold Likes' GRAPHQL_BATCH_READY pending to inspect the synchronous switch state
    sendMessageMock.mockImplementation((msg: { action?: string; source?: string }) => {
      if (msg.action === 'GRAPHQL_BATCH_READY' && msg.source === 'likes') {
        return new Promise((resolve) => {
          resolveLikesReady = resolve;
        });
      }
      return Promise.resolve(undefined);
    });

    document.getElementById('tab-batch-likes')!.click();
    expect(document.getElementById('batch-readiness-count')!.textContent).toBe('0 archived');
    expect(document.getElementById('btn-batch-reset')!.classList.contains('hidden')).toBe(true);
    expect(document.getElementById('graphql-steps')!.classList.contains('hidden')).toBe(true);

    // Let countExported('likes') resolve so GRAPHQL_BATCH_READY is in flight; checklist stays hidden
    await flush();
    expect(document.getElementById('graphql-steps')!.classList.contains('hidden')).toBe(true);

    resolveLikesReady({ feed: true, tweetDetail: true });
    await flush();
    expect(document.getElementById('graphql-steps')!.classList.contains('hidden')).toBe(true);
  });

  it('reverts Batch engine to Scroll after a GraphQL run finishes if X access was revoked mid-run', async () => {
    const runningProgress: GraphqlBatchProgress = {
      status: 'running',
      source: 'bookmarks',
      phase: 'Fetching posts…',
      done: 3,
      total: 10,
      exported: 0,
      skipped: 0,
    };
    const { sendMessageMock, setPermissionsGranted, storageLocal, flush } = await bootBatchPopup({
      activeTabUrl: 'https://x.com/i/history',
      permissionsGranted: true,
      storageLocal: { [BATCH_ENGINE_KEY]: 'autoFull' },
      graphqlProgress: runningProgress,
    });

    // Revoke permission mid-run
    setPermissionsGranted(false);
    await flush();

    // Run finishes on the next poll tick -> must revert engine to scroll
    sendMessageMock.mockImplementation(async (msg: { action?: string }) => {
      if (msg.action === 'GRAPHQL_BATCH_STATUS') {
        return {
          progress: { ...runningProgress, status: 'done', phase: 'Done', done: 10, exported: 10 },
        };
      }
      return undefined;
    });
    await vi.advanceTimersByTimeAsync(900);
    await flush();

    expect((document.getElementById('batch-engine') as HTMLSelectElement).value).toBe('scroll');
    expect(storageLocal[BATCH_ENGINE_KEY]).toBe('scroll');
  });
});
