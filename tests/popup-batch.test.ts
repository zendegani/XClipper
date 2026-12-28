import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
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
import type {
  GraphqlBatchProgress,
  GraphqlBatchReadyResponse,
  HarvestResponse,
  ScrollBatchStatusResponse,
} from '../src/types/messages';

const POPUP_HTML_PATH = resolve(__dirname, '../src/popup/popup.html');
const chromeGlobal = (globalThis as unknown as { chrome: Record<string, unknown> }).chrome;
const originalChrome = {
  runtime: chromeGlobal.runtime,
  storage: chromeGlobal.storage,
  tabs: chromeGlobal.tabs,
  i18n: chromeGlobal.i18n,
  permissions: chromeGlobal.permissions,
};

type StorageChangeListener = (
  changes: Record<string, { newValue?: unknown }>,
  areaName: string
) => void;

interface BatchBootOptions {
  activeTabUrl?: string;
  storageLocal?: Record<string, unknown>;
  scrollJob?: ScrollBatchStatusResponse['job'];
  graphqlProgress?: GraphqlBatchProgress;
  graphqlReady?: Record<string, GraphqlBatchReadyResponse>;
  harvest?: HarvestResponse;
  permissionsGranted?: boolean;
  permissionRequestAllows?: boolean;
}

interface BatchHarness {
  storageLocal: Record<string, unknown>;
  storageListeners: StorageChangeListener[];
  sendMessageMock: ReturnType<typeof vi.fn>;
  permissionsRequestMock: ReturnType<typeof vi.fn>;
  tabsReloadMock: ReturnType<typeof vi.fn>;
  flush: () => Promise<void>;
}

function readKeys(store: Record<string, unknown>, keys: unknown): Record<string, unknown> {
  if (keys == null) return { ...store };
  if (typeof keys === 'string') return keys in store ? { [keys]: store[keys] } : {};
  if (Array.isArray(keys)) {
    const out: Record<string, unknown> = {};
    for (const k of keys) if (typeof k === 'string' && k in store) out[k] = store[k];
    return out;
  }
  if (typeof keys === 'object') {
    const out: Record<string, unknown> = { ...(keys as Record<string, unknown>) };
    for (const k of Object.keys(out)) if (k in store) out[k] = store[k];
    return out;
  }
  return { ...store };
}

const cleanups: Array<() => void> = [];

function trackEventListeners(target: EventTarget): void {
  const originalAdd = target.addEventListener.bind(target);
  const tracked: Array<{
    type: string;
    listener: EventListenerOrEventListenerObject;
    options?: boolean | AddEventListenerOptions;
  }> = [];
  target.addEventListener = ((
    type: string,
    listener: EventListenerOrEventListenerObject | null,
    options?: boolean | AddEventListenerOptions
  ) => {
    if (listener) tracked.push({ type, listener, options });
    originalAdd(type, listener, options);
  }) as typeof target.addEventListener;
  cleanups.push(() => {
    target.addEventListener = originalAdd;
    for (const { type, listener, options } of tracked) {
      target.removeEventListener(type, listener, options);
    }
  });
}

async function bootBatchPopup(opts: BatchBootOptions = {}): Promise<BatchHarness> {
  vi.resetModules();
  trackEventListeners(document);
  trackEventListeners(window);

  const popupHtml = readFileSync(POPUP_HTML_PATH, 'utf8');
  const bodyMatch = popupHtml.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  document.body.innerHTML = bodyMatch ? bodyMatch[1] : popupHtml;

  const storageLocal: Record<string, unknown> = {
    lastExportMode: 'batch',
    ...(opts.storageLocal ?? {}),
  };
  const storageListeners: StorageChangeListener[] = [];
  let permissionsGranted = opts.permissionsGranted ?? true;
  const allowRequest = opts.permissionRequestAllows ?? true;

  chromeGlobal.i18n = { getMessage: () => '' };

  const sendMessageMock = vi.fn(async (msg: { action: string; source?: string }) => {
    if (msg.action === 'SCROLL_BATCH_STATUS') return { job: opts.scrollJob };
    if (msg.action === 'GRAPHQL_BATCH_STATUS') return { progress: opts.graphqlProgress };
    if (msg.action === 'GRAPHQL_BATCH_READY') {
      const src = msg.source ?? 'bookmarks';
      return opts.graphqlReady?.[src] ?? { feed: true, tweetDetail: true, reposts: true };
    }
    return undefined;
  });

  chromeGlobal.runtime = {
    ...(originalChrome.runtime as Record<string, unknown>),
    lastError: undefined,
    getURL: (path: string) => `chrome-extension://test-id/${path}`,
    getManifest: () => ({ version: '2.9.0' }),
    sendMessage: sendMessageMock,
  };

  chromeGlobal.storage = {
    local: {
      get: (keys: unknown, cb?: (r: Record<string, unknown>) => void) => {
        const res = readKeys(storageLocal, keys);
        if (cb) {
          cb(res);
          return undefined;
        }
        return Promise.resolve(res);
      },
      set: (items: Record<string, unknown>, cb?: () => void) => {
        Object.assign(storageLocal, items);
        cb?.();
        return Promise.resolve();
      },
      remove: (keys: string | string[], cb?: () => void) => {
        for (const k of Array.isArray(keys) ? keys : [keys]) delete storageLocal[k];
        cb?.();
        return Promise.resolve();
      },
    },
    onChanged: {
      addListener: (fn: StorageChangeListener) => storageListeners.push(fn),
    },
  };

  const permissionsRequestMock = vi.fn((_p: unknown, cb: (granted: boolean) => void) => {
    if (allowRequest) permissionsGranted = true;
    cb(allowRequest);
  });

  chromeGlobal.permissions = {
    contains: (_p: unknown, cb: (has: boolean) => void) => cb(permissionsGranted),
    request: permissionsRequestMock,
  };

  const tabsReloadMock = vi.fn(async () => {});
  chromeGlobal.tabs = {
    query: vi.fn(async () => [{ id: 10, url: opts.activeTabUrl ?? 'https://x.com/i/history' }]),
    connect: vi.fn(() => ({
      postMessage: vi.fn(),
      onMessage: { addListener: vi.fn() },
      onDisconnect: { addListener: vi.fn() },
    })),
    sendMessage: vi.fn(async (_tabId: number, msg: { action: string }) => {
      if (msg.action === 'XCLIPPER_HARVEST') {
        return opts.harvest ?? { source: 'bookmarks', urls: [] };
      }
      return undefined;
    }),
    create: vi.fn(async () => ({ id: 99 })),
    update: vi.fn(async () => {}),
    reload: tabsReloadMock,
  };

  await import('../src/popup/popup');

  const flush = async (): Promise<void> => {
    for (let i = 0; i < 6; i++) {
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(0);
    }
  };
  await flush();

  return {
    storageLocal,
    storageListeners,
    sendMessageMock,
    permissionsRequestMock,
    tabsReloadMock,
    flush,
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
  while (cleanups.length > 0) cleanups.pop()!();
  vi.clearAllTimers();
  vi.useRealTimers();
  document.body.innerHTML = '';
  chromeGlobal.runtime = originalChrome.runtime;
  chromeGlobal.storage = originalChrome.storage;
  chromeGlobal.tabs = originalChrome.tabs;
  chromeGlobal.i18n = originalChrome.i18n;
  if (originalChrome.permissions === undefined) delete chromeGlobal.permissions;
  else chromeGlobal.permissions = originalChrome.permissions;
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
      "Clear this source's Export ledger? Saved files are never deleted."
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

  it('shows Fetch mode directly for primary sources, disables Backfill/Date range in Scroll with inline reason, and reveals inline Date range inputs', async () => {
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

    expect(document.getElementById('batch-task-box')!.classList.contains('hidden')).toBe(false);
    expect(btnCatchUp.classList.contains('active')).toBe(true);
    expect(btnBackfill.disabled).toBe(true);
    expect(btnDateRange.disabled).toBe(true);
    expect(caption.textContent).toContain('Auto Full');
    expect(dateRange.classList.contains('hidden')).toBe(true);

    // Switch engine to Auto Full (permission granted in this harness)
    selectOption('batch-engine', 'autoFull');
    await flush();

    expect(btnBackfill.disabled).toBe(false);
    expect(btnDateRange.disabled).toBe(false);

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
    expect(summary.textContent?.trim()).toBe('Auto Full · .md · One per post · Off');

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
    expect(summary.textContent?.trim()).toBe('Auto Full · .csv · One for all · Off');

    // Switch back to .md and set Save locally -> Images (synced to storage & Single)
    selectOption('batch-format', 'md');
    selectOption('save-local', 'images');
    await flush();
    expect((document.getElementById('save-local') as HTMLSelectElement).disabled).toBe(false);
    expect(document.getElementById('batch-media-md-note')!.classList.contains('hidden')).toBe(true);
    expect((document.getElementById('save-local-single') as HTMLSelectElement).value).toBe('images');
    expect((storageLocal[SETTINGS_KEY] as { downloadImages?: boolean }).downloadImages).toBe(true);
    expect(summary.textContent?.trim()).toBe('Auto Full · .md · One for all · Images');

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

    // Use Scroll instead dismisses consent and returns to Scroll
    btnUseScroll.click();
    await flush();
    expect(consentCard.classList.contains('hidden')).toBe(true);
    expect((document.getElementById('batch-engine') as HTMLSelectElement).value).toBe('scroll');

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
});
