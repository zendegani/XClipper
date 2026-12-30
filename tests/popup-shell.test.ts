// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POPUP_EVENTS } from '../src/popup/events';
import { readPopupTsFiles } from './ts-scan';
import {
  CHROME_STORE_REVIEW_URL,
  CHROME_STORE_SUPPORT_URL,
  FIREFOX_ADDONS_URL,
  REVIEW_KEY,
  REVIEW_THRESHOLD,
} from '../src/shared/review-prompt';
import { SETTINGS_KEY } from '../src/shared/settings';
import {
  DATE_CURSOR_KEY,
  EXPORTED_LEDGER_KEY,
  INCOMPLETE_LEDGER_KEY,
  RESUME_CURSOR_KEY,
} from '../src/shared/storage-keys';
import type {
  GraphqlBatchProgress,
  HarvestResponse,
  ScrollBatchStatusResponse,
} from '../src/types/messages';

const POPUP_HTML_PATH = resolve(__dirname, '../src/popup/popup.html');
const POPUP_CSS_PATH = resolve(__dirname, '../src/popup/popup.css');
const chromeGlobal = (globalThis as unknown as { chrome: Record<string, unknown> }).chrome;
const originalChrome = {
  runtime: chromeGlobal.runtime,
  storage: chromeGlobal.storage,
  tabs: chromeGlobal.tabs,
  i18n: chromeGlobal.i18n,
  permissions: chromeGlobal.permissions,
};

interface BootOptions {
  activeTabUrl?: string;
  storageLocal?: Record<string, unknown>;
  scrollJob?: ScrollBatchStatusResponse['job'];
  graphqlProgress?: GraphqlBatchProgress;
  harvest?: HarvestResponse;
  browser?: 'chrome' | 'firefox';
  manifestVersion?: string;
  permissionsGranted?: boolean;
}

interface PopupHarness {
  storageLocal: Record<string, unknown>;
  tabsCreated: Array<{ url?: string }>;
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

async function bootPopup(opts: BootOptions = {}): Promise<PopupHarness> {
  vi.resetModules();
  trackEventListeners(document);
  trackEventListeners(window);

  const popupHtml = readFileSync(POPUP_HTML_PATH, 'utf8');
  const bodyMatch = popupHtml.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  document.body.innerHTML = bodyMatch ? bodyMatch[1] : popupHtml;

  const storageLocal: Record<string, unknown> = { ...(opts.storageLocal ?? {}) };
  const tabsCreated: Array<{ url?: string }> = [];
  const isFirefox = opts.browser === 'firefox';
  const version = opts.manifestVersion ?? '2.9.0';
  const permissionsGranted = opts.permissionsGranted ?? true;

  chromeGlobal.i18n = {
    getMessage: () => '',
  };

  chromeGlobal.runtime = {
    ...(originalChrome.runtime as Record<string, unknown>),
    lastError: undefined,
    getURL: (path: string) =>
      isFirefox ? `moz-extension://test-uuid/${path}` : `chrome-extension://test-id/${path}`,
    getManifest: () =>
      isFirefox
        ? { version, browser_specific_settings: { gecko: { id: 'xclipper@zendegani.github.io' } } }
        : { version },
    sendMessage: vi.fn(async (msg: { action: string }) => {
      if (msg.action === 'SCROLL_BATCH_STATUS') return { job: opts.scrollJob };
      if (msg.action === 'GRAPHQL_BATCH_STATUS') return { progress: opts.graphqlProgress };
      if (msg.action === 'GRAPHQL_BATCH_READY') return { feed: true, tweetDetail: true, reposts: true };
      return undefined;
    }),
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
      addListener: vi.fn(),
    },
  };

  chromeGlobal.permissions = {
    contains: (_p: unknown, cb: (has: boolean) => void) => cb(permissionsGranted),
    request: (_p: unknown, cb: (granted: boolean) => void) => cb(permissionsGranted),
  };

  chromeGlobal.tabs = {
    query: vi.fn(async () => [{ id: 10, url: opts.activeTabUrl ?? 'https://x.com/alice/status/123' }]),
    connect: vi.fn(() => ({
      postMessage: vi.fn(),
      onMessage: { addListener: vi.fn() },
      onDisconnect: { addListener: vi.fn() },
    })),
    sendMessage: vi.fn(async (_tabId: number, msg: { action: string }) => {
      if (msg.action === 'XCLIPPER_HARVEST') {
        return opts.harvest ?? { source: null, urls: [] };
      }
      return undefined;
    }),
    create: vi.fn((createOpts: { url?: string }) => {
      tabsCreated.push(createOpts);
      return Promise.resolve({ id: 99, url: createOpts.url });
    }),
    update: vi.fn(async () => {}),
    reload: vi.fn(async () => {}),
  };

  await import('../src/popup/popup');

  const flush = async (): Promise<void> => {
    for (let i = 0; i < 6; i++) {
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(0);
    }
  };
  await flush();

  return { storageLocal, tabsCreated, flush };
}

function activeMode(): 'single' | 'batch' {
  const singleTab = document.getElementById('tab-mode-single')!;
  const batchTab = document.getElementById('tab-mode-batch')!;
  const panelSingle = document.getElementById('panel-single')!;
  const panelBatch = document.getElementById('batch-section')!;
  const singleSelected = singleTab.getAttribute('aria-selected') === 'true';
  const batchSelected = batchTab.getAttribute('aria-selected') === 'true';
  expect(singleSelected).toBe(!batchSelected);
  expect(panelSingle.classList.contains('hidden')).toBe(!singleSelected);
  expect(panelBatch.classList.contains('hidden')).toBe(singleSelected);
  return singleSelected ? 'single' : 'batch';
}

function activeBatchSource(): string | null {
  const tabs = Array.from(document.querySelectorAll<HTMLButtonElement>('#batch-tabs [role="tab"]'));
  const selected = tabs.find((b) => b.getAttribute('aria-selected') === 'true');
  if (selected) return selected.id.replace('tab-batch-', '');
  const scrollPills = Array.from(
    document.querySelectorAll<HTMLButtonElement>('#batch-scroll-sources button')
  );
  const pressed = scrollPills.find((b) => b.getAttribute('aria-pressed') === 'true');
  return pressed?.id.replace('tab-batch-', '') ?? null;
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

describe('popup mode routing', () => {

  it('lands on Batch (on the active Scroll job source) even when lastExportMode is single', async () => {
    const { storageLocal } = await bootPopup({
      activeTabUrl: 'https://x.com/alice/status/42',
      storageLocal: { lastExportMode: 'single' },
      scrollJob: {
        id: 'job-1',
        status: 'running',
        origin: 'likes',
        total: 10,
        completed: 3,
        failed: 0,
        queuedIds: [],
      },
    });

    expect(activeMode()).toBe('batch');
    expect(activeBatchSource()).toBe('likes');
    expect(storageLocal.lastExportMode).toBe('single');
  });

  it('keeps an active Scroll timeline run focused even when Auto Full is the saved engine', async () => {
    await bootPopup({
      activeTabUrl: 'https://example.com/',
      storageLocal: { lastExportMode: 'single', batchMode: 'autoFull' },
      scrollJob: {
        id: 'job-2',
        status: 'paused',
        origin: 'timeline',
        total: 8,
        completed: 2,
        failed: 0,
        queuedIds: [],
      },
    });

    expect(activeMode()).toBe('batch');
    expect(activeBatchSource()).toBe('timeline');
  });

  it.each(['running', 'paused'] as const)(
    'lands on Batch without overwriting lastExportMode during a %s origin-less Scroll job',
    async (status) => {
      const { storageLocal } = await bootPopup({
        activeTabUrl: 'https://x.com/alice/status/42',
        storageLocal: { lastExportMode: 'single' },
        scrollJob: {
          id: `job-originless-${status}`,
          status,
          total: 6,
          completed: 2,
          failed: 0,
          queuedIds: [],
        },
      });

      expect(activeMode()).toBe('batch');
      expect(storageLocal.lastExportMode).toBe('single');
    }
  );

  it('lands on Batch (on the active GraphQL run source) even when lastExportMode is single', async () => {
    const { storageLocal } = await bootPopup({
      activeTabUrl: 'https://x.com/alice/status/42',
      storageLocal: { lastExportMode: 'single', batchMode: 'autoFull' },
      graphqlProgress: {
        status: 'running',
        source: 'profile',
        handle: 'karpathy',
        phase: 'Expanding threads & articles…',
        done: 5,
        total: 20,
        exported: 5,
        skipped: 0,
      },
    });

    expect(activeMode()).toBe('batch');
    expect(activeBatchSource()).toBe('profile');
    expect(storageLocal.lastExportMode).toBe('single');
  });

  it.each([
    ['Bookmarks', 'https://x.com/i/history', 'bookmarks'],
    ['Likes', 'https://x.com/i/history/likes', 'likes'],
    ['Profile', 'https://x.com/karpathy', 'profile'],
  ])('auto-enters Batch with %s pre-selected when opening on that page', async (_label, url, expectedSource) => {
    const { storageLocal } = await bootPopup({
      activeTabUrl: url,
      storageLocal: { lastExportMode: 'single' },
    });

    expect(activeMode()).toBe('batch');
    expect(activeBatchSource()).toBe(expectedSource);
    expect(storageLocal.lastExportMode).toBe('single');
  });

  it('never auto-exits Batch onto Single when opening on a /status/ tweet page', async () => {
    await bootPopup({
      activeTabUrl: 'https://x.com/alice/status/999',
      storageLocal: { lastExportMode: 'batch' },
    });

    expect(activeMode()).toBe('batch');
  });

  it('restores Single on /status/ or Home timeline when lastExportMode is single', async () => {
    await bootPopup({
      activeTabUrl: 'https://x.com/home',
      storageLocal: { lastExportMode: 'single' },
    });

    expect(activeMode()).toBe('single');
  });

  it('supports roving arrow-key focus and aria-selected on Single | Batch tabs', async () => {
    const { storageLocal } = await bootPopup({
      activeTabUrl: 'https://x.com/alice/status/42',
      storageLocal: { lastExportMode: 'single' },
    });

    const tabSingle = document.getElementById('tab-mode-single') as HTMLButtonElement;
    const tabBatch = document.getElementById('tab-mode-batch') as HTMLButtonElement;

    expect(tabSingle.tabIndex).toBe(0);
    expect(tabBatch.tabIndex).toBe(-1);

    tabSingle.focus();
    tabSingle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));

    expect(activeMode()).toBe('batch');
    expect(document.activeElement).toBe(tabBatch);
    expect(tabBatch.tabIndex).toBe(0);
    expect(tabSingle.tabIndex).toBe(-1);
    expect(storageLocal.lastExportMode).toBe('batch');

    tabBatch.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(activeMode()).toBe('single');
    expect(document.activeElement).toBe(tabSingle);
    expect(storageLocal.lastExportMode).toBe('single');
  });
});

describe('Archival Index Slip shell, shared header, and store URL parity', () => {

  it('removes the bottom footer and renders brand, changelog version badge, GitHub, store link, gear, and mode switcher in the shared header', async () => {
    await bootPopup({ browser: 'chrome', manifestVersion: '2.9.0' });

    expect(document.getElementById('popup-footer')).toBeNull();
    const header = document.getElementById('popup-header');
    expect(header).not.toBeNull();
    expect(header!.querySelector('.xc-mark')).not.toBeNull();
    expect(header!.textContent).toContain('XClipper');

    const versionBadge = document.getElementById('header-version') as HTMLAnchorElement;
    expect(versionBadge).not.toBeNull();
    expect(versionBadge.textContent).toBe('v2.9.0');
    expect(versionBadge.href).toContain('CHANGELOG.md');

    const tools = Array.from(header!.querySelectorAll<HTMLElement>('.xc-header-tools > *'));
    expect(tools.map((el) => el.id)).toEqual([
      'link-support',
      'link-github',
      'link-store',
      'btn-settings',
    ]);

    const supportLink = document.getElementById('link-support') as HTMLAnchorElement;
    expect(supportLink?.href).toBe(CHROME_STORE_SUPPORT_URL);
    expect(supportLink.classList.contains('hidden')).toBe(false);
    expect(supportLink.querySelector('svg')).not.toBeNull();

    const githubLink = document.getElementById('link-github') as HTMLAnchorElement;
    expect(githubLink?.href).toContain('github.com/zendegani/xclipper');

    const storeLink = document.getElementById('link-store') as HTMLAnchorElement;
    expect(storeLink?.href).toBe(CHROME_STORE_REVIEW_URL);

    expect(header!.contains(document.getElementById('btn-settings'))).toBe(true);
    expect(header!.contains(document.getElementById('tab-mode-single'))).toBe(true);
    expect(header!.contains(document.getElementById('tab-mode-batch'))).toBe(true);
  });

  it('routes both the header store link and #review-banner Rate action to Chrome Web Store on Chrome', async () => {
    const { tabsCreated } = await bootPopup({
      browser: 'chrome',
      storageLocal: {
        [REVIEW_KEY]: { count: REVIEW_THRESHOLD, status: 'unseen', nextAt: REVIEW_THRESHOLD },
      },
    });

    const storeLink = document.getElementById('link-store') as HTMLAnchorElement;
    expect(storeLink.href).toBe(CHROME_STORE_REVIEW_URL);

    const banner = document.getElementById('review-banner')!;
    expect(banner.classList.contains('hidden')).toBe(false);
    expect(document.getElementById('view-main')!.contains(banner)).toBe(true);
    expect(document.getElementById('popup-header')!.contains(banner)).toBe(false);

    document.getElementById('review-rate')!.click();
    expect(tabsCreated).toEqual([{ url: CHROME_STORE_REVIEW_URL }]);
  });

  it('routes both the header store link and #review-banner Rate action to Firefox Add-ons on Firefox', async () => {
    const { tabsCreated } = await bootPopup({
      browser: 'firefox',
      storageLocal: {
        [REVIEW_KEY]: { count: REVIEW_THRESHOLD, status: 'unseen', nextAt: REVIEW_THRESHOLD },
      },
    });

    const supportLink = document.getElementById('link-support') as HTMLAnchorElement;
    expect(supportLink.classList.contains('hidden')).toBe(true);

    const storeLink = document.getElementById('link-store') as HTMLAnchorElement;
    expect(storeLink.href).toBe(FIREFOX_ADDONS_URL);

    const rateBtn = document.getElementById('review-rate')!;
    expect(rateBtn.textContent).toContain('Firefox Add-ons');
    rateBtn.click();
    expect(tabsCreated).toEqual([{ url: FIREFOX_ADDONS_URL }]);
  });

  it('implements Archival Index Slip CSS tokens, thin scrollbar, fixed obsidian contrast, and no thick border-left stripes', () => {
    const css = readFileSync(POPUP_CSS_PATH, 'utf8');
    expect(css).toContain('--xc-header-bg: #E8EFF8');
    expect(css).toContain('--xc-header-bg: #1B2940');
    expect(css).toContain('--xc-primary: #2B4C7E');
    expect(css).toContain('--xc-primary: #4473BE');
    expect(css).toContain('--xc-obsidian: #6D4AFF');
    expect(css).toContain('--xc-obsidian: #A78BFA');
    expect(css).toContain('scrollbar-width: thin');
    expect(css).not.toContain('scrollbar-width: none');
    expect(css).toContain('@media (forced-colors: active)');
    expect(css).toContain('.toggle-obsidian .xc-switch input:checked + .xc-switch-track');
    expect(css).toContain('.xc-progress-fill.is-paused');
    expect(css).toContain('[dir="rtl"] .xc-progress-fill');
    expect(css).toContain('@keyframes progress-sweep-rtl');
    expect(css).toContain('animation-name: progress-sweep-rtl');
    expect(css.toLowerCase()).not.toContain('#7c3aed');
    expect(css).not.toMatch(/border-(?:left|inline-start)\s*:\s*[2-9]\d*px/i);

    // Zero legacy non-`--xc-*` token aliases and zero unused `.xc-select-inline` rules
    const allowedNonXcTokens = new Set([
      '--radius',
      '--radius-sm',
      '--radius-xs',
      '--transition',
      '--tooltip-delay',
      '--tooltip-fade',
      '--moat',
      '--tuck',
    ]);
    const definedTokens = [...css.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]);
    const legacyDefs = [...new Set(definedTokens)].filter(
      (tok) => !tok.startsWith('--xc-') && !allowedNonXcTokens.has(tok)
    );
    expect(legacyDefs).toEqual([]);

    const definedSet = new Set(definedTokens);
    const usedTokens = [...css.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]);
    const undefinedUses = [...new Set(usedTokens)].filter((tok) => !definedSet.has(tok));
    expect(undefinedUses).toEqual([]);

    expect(css).toContain('.xc-icon-btn.hidden');
    expect(css).not.toContain('.xc-select-inline');
  });
});

describe('Settings view navigation, accordions, coupling, inline help, and global reset', () => {

  it('auto-focuses Back when opening Settings and returns to previous tab + Settings gear on Back or Escape', async () => {
    await bootPopup({
      activeTabUrl: 'https://x.com/alice/status/42',
      storageLocal: { lastExportMode: 'batch' },
    });

    expect(activeMode()).toBe('batch');

    const btnSettings = document.getElementById('btn-settings') as HTMLButtonElement;
    const btnBack = document.getElementById('btn-back') as HTMLButtonElement;
    const viewMain = document.getElementById('view-main')!;
    const viewSettings = document.getElementById('view-settings')!;
    const settingsBar = document.getElementById('header-settings-bar')!;
    const settingsVersion = document.getElementById('settings-version')!;

    btnSettings.click();

    expect(viewMain.classList.contains('hidden')).toBe(true);
    expect(viewSettings.classList.contains('hidden')).toBe(false);
    expect(settingsBar.classList.contains('hidden')).toBe(false);
    expect(settingsBar.textContent).toContain('Settings');
    expect(settingsVersion.textContent).toBe('v2.9.0');
    expect(document.activeElement).toBe(btnBack);

    btnBack.click();
    expect(viewSettings.classList.contains('hidden')).toBe(true);
    expect(viewMain.classList.contains('hidden')).toBe(false);
    expect(activeMode()).toBe('batch');
    expect(document.activeElement).toBe(btnSettings);

    // Re-open and close with Escape (must preventDefault so the browser popup stays open)
    btnSettings.click();
    expect(document.activeElement).toBe(btnBack);
    const escEvent = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(escEvent);
    expect(escEvent.defaultPrevented).toBe(true);
    expect(viewSettings.classList.contains('hidden')).toBe(true);
    expect(viewMain.classList.contains('hidden')).toBe(false);
    expect(activeMode()).toBe('batch');
    expect(document.activeElement).toBe(btnSettings);
  });

  it('allows opening all five Settings accordion sections simultaneously with no eviction and drops retired downloads ID', async () => {
    const { storageLocal } = await bootPopup({
      storageLocal: {
        [SETTINGS_KEY]: {
          settingsSectionsOpen: ['downloads', 'obsidian', 'frontmatter', 'inline'],
        },
      },
    });

    const viewSettings = document.getElementById('view-settings')!;
    const sections = Array.from(
      viewSettings.querySelectorAll<HTMLDetailsElement>('details[data-section-id]')
    );
    expect(sections.map((s) => s.dataset.sectionId)).toEqual([
      'exportDefaults',
      'obsidian',
      'frontmatter',
      'inline',
      'ledger',
    ]);
    expect(viewSettings.querySelector('details[data-section-id="downloads"]')).toBeNull();

    // Remaining legacy sections all restored open without truncation
    expect(sections.filter((s) => s.open).map((s) => s.dataset.sectionId)).toEqual([
      'obsidian',
      'frontmatter',
      'inline',
    ]);

    // Open the remaining two — all 5 stay open!
    for (const s of sections) {
      if (!s.open) {
        s.open = true;
        s.dispatchEvent(new Event('toggle'));
      }
    }
    expect(sections.every((s) => s.open)).toBe(true);
    const persisted = storageLocal[SETTINGS_KEY] as { settingsSectionsOpen: string[] };
    expect(persisted.settingsSectionsOpen).toHaveLength(5);

    // Closing Obsidian does NOT implicitly close Frontmatter
    const obsidian = sections.find((s) => s.dataset.sectionId === 'obsidian')!;
    const frontmatter = sections.find((s) => s.dataset.sectionId === 'frontmatter')!;
    obsidian.open = false;
    obsidian.dispatchEvent(new Event('toggle'));
    expect(frontmatter.open).toBe(true);
  });

  it('moves Export defaults into Settings above Obsidian and preserves metadata <-> Obsidian sync, gating, previews, autocomplete, unified switches, and accessible inline help', async () => {
    await bootPopup();

    const viewMain = document.getElementById('view-main')!;
    const viewSettings = document.getElementById('view-settings')!;
    const chkZip = document.getElementById('chk-zip') as HTMLInputElement;
    const chkInlineStats = document.getElementById('chk-inline-stats') as HTMLInputElement;
    const chkMetadata = document.getElementById('chk-include-metadata') as HTMLInputElement;
    const chkObsidian = document.getElementById('chk-obsidian-friendly') as HTMLInputElement;
    const chkShowInline = document.getElementById('chk-show-inline') as HTMLInputElement;
    const chkInlineCopies = document.getElementById('chk-inline-copies') as HTMLInputElement;
    const txtDownloadFolder = document.getElementById('txt-download-folder') as HTMLInputElement;
    const txtFilename = document.getElementById('txt-filename-template') as HTMLInputElement;
    const txtTags = document.getElementById('txt-obsidian-tags') as HTMLInputElement;

    expect(viewMain.contains(chkZip)).toBe(false);
    expect(viewMain.contains(chkInlineStats)).toBe(false);
    expect(viewMain.contains(chkMetadata)).toBe(false);
    expect(viewSettings.contains(chkZip)).toBe(true);
    expect(viewSettings.contains(chkInlineStats)).toBe(true);
    expect(viewSettings.contains(chkMetadata)).toBe(true);

    // Include metadata lives as the first item of Frontmatter (not in Export defaults);
    // Subfolder and Filename template live inside Export defaults
    const exportDefaultsSection = viewSettings.querySelector<HTMLDetailsElement>(
      'details[data-section-id="exportDefaults"]'
    )!;
    const frontmatterSection = viewSettings.querySelector<HTMLDetailsElement>(
      'details[data-section-id="frontmatter"]'
    )!;
    expect(exportDefaultsSection.contains(chkMetadata)).toBe(false);
    expect(exportDefaultsSection.contains(txtDownloadFolder)).toBe(true);
    expect(exportDefaultsSection.contains(txtFilename)).toBe(true);
    const firstFrontmatterItem = frontmatterSection.querySelector('.xc-drawer-body > .xc-setting-item');
    expect(firstFrontmatterItem?.contains(chkMetadata)).toBe(true);

    // Zero aria-hidden hover-only tooltips or legacy hover-help button in Settings
    expect(document.getElementById('btn-settings-help')).toBeNull();
    expect(viewSettings.querySelector('[aria-hidden="true"][data-tooltip]')).toBeNull();

    // Unified toggle switch component across all Settings toggles including frontmatter fields
    expect(viewSettings.querySelector('.switch-ui, .toggle-switch, .toggle-switch-mini')).toBeNull();
    expect(viewSettings.querySelectorAll('.xc-switch-track').length).toBeGreaterThan(20);

    // Two-way sync: Obsidian-friendly ON -> Metadata ON; Metadata OFF -> Obsidian-friendly OFF
    // plus Frontmatter field picker gating
    const fmPicker = viewSettings.querySelector<HTMLElement>('.fm-picker')!;
    const authorField = viewSettings.querySelector<HTMLInputElement>(
      '.fm-field-input[data-mode="default"][data-field="author"]'
    )!;
    const obsList = viewSettings.querySelector<HTMLElement>('.fm-picker-list[data-mode="obsidian"]')!;
    const defList = viewSettings.querySelector<HTMLElement>('.fm-picker-list[data-mode="default"]')!;

    chkMetadata.checked = false;
    chkMetadata.dispatchEvent(new Event('change'));
    expect(chkMetadata.disabled).toBe(false);
    expect(chkObsidian.checked).toBe(false);
    expect(txtTags.disabled).toBe(true);
    expect(fmPicker.classList.contains('disabled')).toBe(true);
    expect(authorField.disabled).toBe(true);

    chkObsidian.checked = true;
    chkObsidian.dispatchEvent(new Event('change'));
    expect(chkMetadata.checked).toBe(true);
    expect(txtTags.disabled).toBe(false);
    expect(fmPicker.classList.contains('disabled')).toBe(false);
    expect(authorField.disabled).toBe(false);
    expect(obsList.hidden).toBe(false);
    expect(defList.hidden).toBe(true);

    chkMetadata.checked = false;
    chkMetadata.dispatchEvent(new Event('change'));
    expect(chkMetadata.disabled).toBe(false);
    expect(chkObsidian.checked).toBe(false);
    expect(txtTags.disabled).toBe(true);
    expect(fmPicker.classList.contains('disabled')).toBe(true);
    expect(authorField.disabled).toBe(true);
    expect(obsList.hidden).toBe(true);
    expect(defList.hidden).toBe(false);

    // Show inline button -> Inline button copies gating
    expect(chkInlineCopies.disabled).toBe(true);
    chkShowInline.checked = true;
    chkShowInline.dispatchEvent(new Event('change'));
    expect(chkInlineCopies.disabled).toBe(false);

    // Live filename preview + `{` autocomplete (Escape closes popover without closing Settings)
    document.getElementById('btn-settings')!.click();
    txtFilename.value = '{ha';
    txtFilename.setSelectionRange(3, 3);
    txtFilename.dispatchEvent(new Event('input'));
    const filenameAuto = document.getElementById('filename-template-autocomplete')!;
    expect(filenameAuto.hidden).toBe(false);
    txtFilename.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    );
    expect(filenameAuto.hidden).toBe(true);
    expect(viewSettings.classList.contains('hidden')).toBe(false);

    txtFilename.value = '{date}-{handle}';
    txtFilename.dispatchEvent(new Event('input'));
    expect(document.getElementById('filename-preview')!.textContent).toContain('2026-05-19-janedoe');

    // Live tags preview
    txtTags.value = 'notes, {type}';
    txtTags.dispatchEvent(new Event('input'));
    expect(document.getElementById('obsidian-tags-preview')!.textContent).toContain('#notes');
    expect(document.getElementById('obsidian-tags-preview')!.textContent).toContain('#thread');
  });

  it('renders Settings Export ledger with global Reset all sources inline confirmation (Cancel default focus)', async () => {
    const { storageLocal, flush } = await bootPopup({
      storageLocal: {
        [EXPORTED_LEDGER_KEY]: { bookmarks: ['1', '2'], likes: ['3'], profile: ['4'] },
        [INCOMPLETE_LEDGER_KEY]: { bookmarks: ['9'], likes: [], profile: [] },
        [RESUME_CURSOR_KEY]: { bookmarks: 'cur-1' },
        [DATE_CURSOR_KEY]: { bookmarks: { cursor: 'cur-2', from: '2026-01-01', to: '2026-02-01' } },
      },
    });

    document.getElementById('btn-settings')!.click();
    const btnResetAll = document.getElementById('btn-settings-reset-all') as HTMLButtonElement;
    const confirmBar = document.getElementById('settings-reset-confirm')!;
    const btnConfirm = document.getElementById('btn-settings-reset-confirm') as HTMLButtonElement;
    const btnCancel = document.getElementById('btn-settings-reset-cancel') as HTMLButtonElement;

    expect(confirmBar.classList.contains('hidden')).toBe(true);
    btnResetAll.click();

    expect(confirmBar.classList.contains('hidden')).toBe(false);
    expect(confirmBar.textContent).toContain(
      'Clear Export ledgers for Bookmarks, Likes, and Profile? Your saved files won’t be deleted.'
    );
    expect(document.activeElement).toBe(btnCancel);

    // Cancel keeps ledgers intact and restores focus
    btnCancel.click();
    expect(confirmBar.classList.contains('hidden')).toBe(true);
    expect(document.activeElement).toBe(btnResetAll);
    expect(storageLocal[EXPORTED_LEDGER_KEY]).toBeDefined();

    // Escape while confirm is open dismisses confirm without closing Settings or popup
    btnResetAll.click();
    const confirmEsc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(confirmEsc);
    expect(confirmEsc.defaultPrevented).toBe(true);
    expect(confirmBar.classList.contains('hidden')).toBe(true);
    expect(document.getElementById('view-settings')!.classList.contains('hidden')).toBe(false);
    expect(document.activeElement).toBe(btnResetAll);

    // Confirm wipes all ledgers and cursors
    btnResetAll.click();
    btnConfirm.click();
    await flush();

    expect(confirmBar.classList.contains('hidden')).toBe(true);
    expect(document.activeElement).toBe(btnResetAll);
    expect(storageLocal[EXPORTED_LEDGER_KEY]).toBeUndefined();
    expect(storageLocal[INCOMPLETE_LEDGER_KEY]).toBeUndefined();
    expect(storageLocal[RESUME_CURSOR_KEY]).toBeUndefined();
    expect(storageLocal[DATE_CURSOR_KEY]).toBeUndefined();
  });
});

describe('popup DOM & custom event hygiene contract', () => {
  it('centralizes all document.getElementById calls in src/popup/ inside src/popup/dom.ts', () => {
    const offenders: string[] = [];
    for (const [file, code] of readPopupTsFiles()) {
      if (file !== 'dom.ts' && /\bdocument\.getElementById\s*\(/.test(code)) {
        offenders.push(file);
      }
    }

    expect(offenders).toEqual([]);
  });

  it('centralizes all xclipper-* custom window event names in src/popup/ inside src/popup/events.ts', () => {
    const files = readPopupTsFiles();
    const rawEventOffenders: string[] = [];
    const nonEventsChunks: string[] = [];

    for (const [file, code] of files) {
      if (file === 'events.ts') continue;
      nonEventsChunks.push(code);
      if (/['"`]xclipper-[^'"`\n]+['"`]/i.test(code) || /`xclipper-/i.test(code)) {
        rawEventOffenders.push(file);
      }
    }

    expect(rawEventOffenders).toEqual([]);

    const nonEventsCode = nonEventsChunks.join('\n');
    const unusedEvents = Object.keys(POPUP_EVENTS).filter(
      (key) => !new RegExp(`\\bPOPUP_EVENTS\\.${key}\\b`).test(nonEventsCode)
    );
    expect(unusedEvents).toEqual([]);
  });
});
