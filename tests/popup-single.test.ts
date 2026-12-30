// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REVIEW_KEY, type ReviewState } from '../src/shared/review-prompt';
import { SETTINGS_KEY } from '../src/shared/settings';
import {
  SINGLE_EXPORT_PORT,
  type ExtractedContent,
  type SingleExportState,
  type SingleReadinessInfo,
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

interface MockPort {
  postMessage: ReturnType<typeof vi.fn>;
  emitMessage: (msg: unknown) => void;
  emitDisconnect: () => void;
}

interface BootSingleOptions {
  activeTabUrl?: string;
  readiness?: SingleReadinessInfo | 'throw' | 'undefined';
  storageLocal?: Record<string, unknown>;
  permissionsGranted?: boolean;
  permissionUserAllows?: boolean;
  pdfResponse?: { success: boolean; error?: string };
}

interface SingleHarness {
  storageLocal: Record<string, unknown>;
  tabsSendMessage: ReturnType<typeof vi.fn>;
  tabsReload: ReturnType<typeof vi.fn>;
  emitTabComplete: (tabId?: number) => void;
  permissionsRequest: ReturnType<typeof vi.fn>;
  ports: MockPort[];
  flush: () => Promise<void>;
  clickWithGesture: (el: HTMLElement) => void;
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

async function bootSinglePopup(opts: BootSingleOptions = {}): Promise<SingleHarness> {
  vi.resetModules();
  trackEventListeners(document);
  trackEventListeners(window);

  const popupHtml = readFileSync(POPUP_HTML_PATH, 'utf8');
  const bodyMatch = popupHtml.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  document.body.innerHTML = bodyMatch ? bodyMatch[1] : popupHtml;

  const storageLocal: Record<string, unknown> = {
    lastExportMode: 'single',
    ...(opts.storageLocal ?? {}),
  };
  let permissionsGranted = opts.permissionsGranted ?? false;
  const userAllows = opts.permissionUserAllows ?? true;
  let inUserGesture = false;
  const ports: MockPort[] = [];

  chromeGlobal.i18n = {
    getMessage: () => '',
  };

  chromeGlobal.runtime = {
    ...(originalChrome.runtime as Record<string, unknown>),
    lastError: undefined,
    getURL: (path: string) => `chrome-extension://test-id/${path}`,
    getManifest: () => ({ version: '2.9.0' }),
    sendMessage: vi.fn(async (msg: { action: string }) => {
      if (msg.action === 'SCROLL_BATCH_STATUS') return {};
      if (msg.action === 'GRAPHQL_BATCH_STATUS') return {};
      if (msg.action === 'GRAPHQL_BATCH_READY') return { feed: true, tweetDetail: true };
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

  const permissionsRequest = vi.fn((_p: unknown, cb: (granted: boolean) => void) => {
    // Enforce Firefox MV3 rule: request() must be invoked synchronously in a click handler.
    const granted = permissionsGranted || (inUserGesture && userAllows);
    if (granted) permissionsGranted = true;
    setTimeout(() => cb(granted), 0);
  });

  chromeGlobal.permissions = {
    contains: (_p: unknown, cb: (has: boolean) => void) => setTimeout(() => cb(permissionsGranted), 0),
    request: permissionsRequest,
  };

  const tabsReload = vi.fn(async () => {});
  const tabUpdatedListeners = new Set<(tabId: number, info: { status?: string }) => void>();
  const tabsSendMessage = vi.fn(
    (
      _tabId: number,
      msg: { action: string },
      cb?: (resp: unknown) => void
    ): Promise<unknown> | undefined => {
      if (msg.action === 'SINGLE_READINESS_PROBE') {
        if (opts.readiness === 'throw') {
          return Promise.reject(new Error('Could not establish connection. Receiving end does not exist.'));
        }
        if (opts.readiness === 'undefined') {
          return Promise.resolve(undefined);
        }
        return Promise.resolve(
          opts.readiness ?? {
            ready: true,
            kind: 'thread',
            handle: '@karpathy',
            summary: 'How I organize long-form notes',
            postCount: 14,
            mediaCount: 2,
          }
        );
      }
      if (msg.action === 'EXPORT_PDF') {
        const resp = opts.pdfResponse ?? { success: true };
        if (cb) {
          cb(resp);
          return undefined;
        }
        return Promise.resolve(resp);
      }
      if (msg.action === 'XCLIPPER_HARVEST') {
        return Promise.resolve({ source: null, urls: [] });
      }
      return Promise.resolve(undefined);
    }
  );

  chromeGlobal.tabs = {
    query: vi.fn((_q: unknown, cb?: (tabs: Array<{ id: number; url?: string }>) => void) => {
      const tabs = [{ id: 10, url: opts.activeTabUrl ?? 'https://x.com/karpathy/status/12345' }];
      if (cb) {
        cb(tabs);
        return undefined;
      }
      return Promise.resolve(tabs);
    }),
    connect: vi.fn((_tabId: number, connectInfo?: { name?: string }) => {
      expect(connectInfo?.name).toBe(SINGLE_EXPORT_PORT);
      const msgListeners: Array<(m: unknown) => void> = [];
      const discListeners: Array<() => void> = [];
      const postMessage = vi.fn();
      const port: MockPort = {
        postMessage,
        emitMessage: (m) => msgListeners.forEach((fn) => fn(m)),
        emitDisconnect: () => discListeners.forEach((fn) => fn()),
      };
      ports.push(port);
      return {
        postMessage,
        onMessage: { addListener: (fn: (m: unknown) => void) => msgListeners.push(fn) },
        onDisconnect: { addListener: (fn: () => void) => discListeners.push(fn) },
      };
    }),
    sendMessage: tabsSendMessage,
    create: vi.fn(async () => ({ id: 99 })),
    update: vi.fn(async () => {}),
    reload: tabsReload,
    onUpdated: {
      addListener: (fn: (tabId: number, info: { status?: string }) => void) => tabUpdatedListeners.add(fn),
      removeListener: (fn: (tabId: number, info: { status?: string }) => void) => tabUpdatedListeners.delete(fn),
    },
  };

  await import('../src/popup/popup');

  const flush = async (): Promise<void> => {
    for (let i = 0; i < 8; i++) {
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(0);
    }
  };
  await flush();

  const clickWithGesture = (el: HTMLElement): void => {
    inUserGesture = true;
    try {
      el.click();
    } finally {
      inUserGesture = false;
    }
  };

  const emitTabComplete = (tabId = 10): void => {
    for (const fn of Array.from(tabUpdatedListeners)) fn(tabId, { status: 'complete' });
  };

  return {
    storageLocal,
    tabsSendMessage,
    tabsReload,
    emitTabComplete,
    permissionsRequest,
    ports,
    flush,
    clickWithGesture,
  };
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

describe('Single export Readiness Strip and URL gating', () => {
  it('renders ACTIVE THREAD · READY, tabular counts, and @handle — summary, and enables all Single export controls', async () => {
    await bootSinglePopup({
      activeTabUrl: 'https://x.com/karpathy/status/12345',
      readiness: {
        ready: true,
        kind: 'thread',
        handle: '@karpathy',
        summary: 'How I organize long-form notes',
        postCount: 14,
        mediaCount: 2,
      },
    });

    const strip = document.getElementById('single-readiness')!;
    expect(strip.classList.contains('hidden')).toBe(false);
    expect(document.getElementById('single-readiness-status')!.textContent).toBe('Thread ready');
    expect(document.getElementById('single-readiness-counts')!.textContent).toBe('14 posts · 2 media');
    expect(document.getElementById('single-readiness-sub')!.textContent).toBe(
      '@karpathy — How I organize long-form notes'
    );
    expect(document.getElementById('btn-single-readiness-reload')!.classList.contains('hidden')).toBe(true);

    for (const id of ['btn-copy', 'btn-fmt-trigger', 'btn-download', 'btn-pdf', 'btn-obsidian']) {
      expect((document.getElementById(id) as HTMLButtonElement).disabled).toBe(false);
    }
  });

  it('renders POST READY for single tweets and ARTICLE READY for articles', async () => {
    await bootSinglePopup({
      activeTabUrl: 'https://x.com/alice/status/222',
      readiness: {
        ready: true,
        kind: 'tweet',
        handle: '@alice',
        summary: 'Quick note',
        postCount: 1,
        mediaCount: 0,
      },
    });
    expect(document.getElementById('single-readiness-status')!.textContent).toBe('Post ready');
    expect(document.getElementById('single-readiness-counts')!.textContent).toBe('1 post');

    await bootSinglePopup({
      activeTabUrl: 'https://x.com/writer/status/333',
      readiness: {
        ready: true,
        kind: 'article',
        handle: '@writer',
        summary: 'Calm Archival Tools',
        postCount: 1,
        mediaCount: 3,
      },
    });
    expect(document.getElementById('single-readiness-status')!.textContent).toBe('Article ready');
    expect(document.getElementById('single-readiness-counts')!.textContent).toBe('3 media');
    expect(document.getElementById('single-readiness-sub')!.textContent).toBe(
      '@writer — Calm Archival Tools'
    );
  });

  it('keeps Single export controls active on non-x.com tabs and shows an inline info hint on click without messaging the tab', async () => {
    const { tabsSendMessage, flush } = await bootSinglePopup({
      activeTabUrl: 'https://example.com/article',
    });

    const probeCalls = tabsSendMessage.mock.calls.filter(
      ([, msg]) => (msg as { action?: string })?.action === 'SINGLE_READINESS_PROBE'
    );
    expect(probeCalls).toHaveLength(0);

    expect(document.getElementById('single-readiness-status')!.textContent).toBe('Waiting for X post');
    expect(document.getElementById('single-readiness-sub')!.textContent).toBe(
      'Open a post, thread, or article on x.com to clip.'
    );
    expect(document.getElementById('single-readiness-counts')!.classList.contains('hidden')).toBe(true);

    for (const id of ['btn-copy', 'btn-fmt-trigger', 'btn-download', 'btn-pdf', 'btn-obsidian']) {
      expect((document.getElementById(id) as HTMLButtonElement).disabled).toBe(false);
    }

    // Format selector still works off x.com so users can pick a default format anytime
    const fmtTrigger = document.getElementById('btn-fmt-trigger') as HTMLButtonElement;
    const fmtMenu = document.getElementById('fmt-menu')!;
    fmtTrigger.click();
    expect(fmtMenu.classList.contains('hidden')).toBe(false);
    fmtTrigger.click();
    expect(fmtMenu.classList.contains('hidden')).toBe(true);

    // Every export delivery button shows an inline info hint without messaging the tab
    const status = document.getElementById('status')!;
    for (const id of ['btn-download', 'btn-copy', 'btn-pdf', 'btn-obsidian']) {
      document.getElementById(id)!.click();
      await flush();
      expect(status.classList.contains('hidden')).toBe(false);
      expect(status.classList.contains('info')).toBe(true);
      expect(status.textContent).toBe('Open a post or article on x.com first.');
      expect((document.getElementById(id) as HTMLButtonElement).disabled).toBe(false);
    }

    const exportCalls = tabsSendMessage.mock.calls.filter(
      ([, msg]) => (msg as { action?: string })?.action === 'EXPORT_PDF'
    );
    expect(exportCalls).toHaveLength(0);
  });

  it('shows a specific-post inline info hint when clicking Single export controls on a non-status x.com tab', async () => {
    const { tabsSendMessage, flush } = await bootSinglePopup({
      activeTabUrl: 'https://x.com/home',
    });

    for (const id of ['btn-copy', 'btn-fmt-trigger', 'btn-download', 'btn-pdf', 'btn-obsidian']) {
      expect((document.getElementById(id) as HTMLButtonElement).disabled).toBe(false);
    }

    const status = document.getElementById('status')!;
    for (const id of ['btn-download', 'btn-copy', 'btn-pdf', 'btn-obsidian']) {
      document.getElementById(id)!.click();
      await flush();
      expect(status.classList.contains('hidden')).toBe(false);
      expect(status.classList.contains('info')).toBe(true);
      expect(status.textContent).toBe('Open a specific post or article page (URL with /status/).');
    }

    const exportCalls = tabsSendMessage.mock.calls.filter(
      ([, msg]) => (msg as { action?: string })?.action === 'EXPORT_PDF'
    );
    expect(exportCalls).toHaveLength(0);
  });

  it('re-probes Single readiness when switching from Batch to Single so a newly hydrated tweet does not stay stuck on Reload needed', async () => {
    const { tabsSendMessage, flush } = await bootSinglePopup({
      activeTabUrl: 'https://x.com/alice/status/222',
      storageLocal: { lastExportMode: 'batch' },
      readiness: { ready: false, needsReload: true },
    });

    // Popup started in Batch mode; initial probe saw unhydrated DOM
    expect(document.getElementById('tab-mode-batch')!.classList.contains('active')).toBe(true);
    expect(document.getElementById('single-readiness-status')!.textContent).toBe('Reload needed');

    // Tweet finishes hydrating in DOM before user switches to Single
    tabsSendMessage.mockImplementation((_tabId: number, msg: { action: string }) => {
      if (msg.action === 'SINGLE_READINESS_PROBE') {
        return Promise.resolve({
          ready: true,
          kind: 'tweet',
          handle: '@alice',
          summary: 'Hydrated post',
          postCount: 1,
          mediaCount: 0,
        });
      }
      return Promise.resolve(undefined);
    });

    document.getElementById('tab-mode-single')!.click();
    await flush();

    expect(document.getElementById('single-readiness-status')!.textContent).toBe('Post ready');
    expect(document.getElementById('single-readiness-sub')!.textContent).toBe('@alice — Hydrated post');
    expect(document.getElementById('btn-single-readiness-reload')!.classList.contains('hidden')).toBe(true);
  });

  it('preserves Reloading… button state if user switches Single -> Batch -> Single while a reload is in flight', async () => {
    const { tabsSendMessage, emitTabComplete, flush } = await bootSinglePopup({
      activeTabUrl: 'https://x.com/alice/status/222',
      readiness: { ready: false, needsReload: true },
    });

    const reloadBtn = document.getElementById('btn-single-readiness-reload') as HTMLButtonElement;
    reloadBtn.click();
    await flush();
    expect(reloadBtn.disabled).toBe(true);
    expect(reloadBtn.textContent).toBe('Reloading…');

    // Switch away to Batch and back to Single before the tab finishes reloading
    document.getElementById('tab-mode-batch')!.click();
    document.getElementById('tab-mode-single')!.click();
    await flush();
    expect(reloadBtn.disabled).toBe(true);
    expect(reloadBtn.textContent).toBe('Reloading…');

    // Once reload completes, readiness updates cleanly to ready
    tabsSendMessage.mockResolvedValueOnce({
      ready: true,
      kind: 'tweet',
      handle: '@alice',
      summary: 'Reloaded post',
      postCount: 1,
      mediaCount: 0,
    });
    emitTabComplete(10);
    await flush();
    expect(document.getElementById('single-readiness-status')!.textContent).toBe('Post ready');
    expect(reloadBtn.classList.contains('hidden')).toBe(true);
  });

  it('shows reload-needed state with an explicit Reload post button when the content script does not answer on a status tab', async () => {
    const { tabsReload, tabsSendMessage, emitTabComplete, ports, flush } = await bootSinglePopup({
      activeTabUrl: 'https://x.com/alice/status/999',
      readiness: 'throw',
    });

    expect(document.getElementById('single-readiness-pill')!.classList.contains('is-warn')).toBe(true);
    expect(document.getElementById('single-readiness-status')!.textContent).toBe('Reload needed');
    const reloadBtn = document.getElementById('btn-single-readiness-reload') as HTMLButtonElement;
    expect(reloadBtn.classList.contains('hidden')).toBe(false);
    expect(tabsReload).not.toHaveBeenCalled();

    for (const id of ['btn-copy', 'btn-fmt-trigger', 'btn-download', 'btn-pdf', 'btn-obsidian']) {
      expect((document.getElementById(id) as HTMLButtonElement).disabled).toBe(false);
    }

    // Clicking an export button before reloading surfaces a reload error when the
    // orphaned port disconnects, and Reload post clears that stale error on recovery.
    const status = document.getElementById('status')!;
    document.getElementById('btn-download')!.click();
    await flush();
    ports[0].emitDisconnect();
    await flush();
    expect(status.classList.contains('error')).toBe(true);
    expect(status.classList.contains('hidden')).toBe(false);
    expect(status.textContent).toBe('Reload the page and try again.');

    // After reload completes, content script answers, readiness transitions to ready, and stale error clears
    tabsSendMessage.mockImplementationOnce(async () => ({
      ready: true,
      kind: 'tweet',
      handle: '@alice',
      summary: 'Recovered after reload',
      postCount: 1,
      mediaCount: 0,
    }));
    reloadBtn.click();
    await flush();
    expect(tabsReload).toHaveBeenCalledWith(10);

    emitTabComplete(10);
    await flush();
    expect(document.getElementById('single-readiness-status')!.textContent).toBe('Post ready');
    expect(reloadBtn.classList.contains('hidden')).toBe(true);
    expect(status.classList.contains('hidden')).toBe(true);
    expect((document.getElementById('btn-download') as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('Single Option D dock, format popover, secondary deliveries, and Save locally', () => {
  it('opens the upward format popover with 5 described formats, supports arrow keys, Escape, outside click, and non-Markdown notes', async () => {
    const { storageLocal } = await bootSinglePopup();

    const trigger = document.getElementById('btn-fmt-trigger') as HTMLButtonElement;
    const menu = document.getElementById('fmt-menu')!;
    const triggerVal = document.getElementById('fmt-trigger-value')!;
    const obsidianNote = document.getElementById('single-obsidian-md-note')!;
    const mediaNote = document.getElementById('single-media-md-note')!;
    const saveLocalBtns = Array.from(
      document.querySelectorAll<HTMLButtonElement>('#save-local-single [data-save-local]')
    );

    expect(menu.classList.contains('hidden')).toBe(true);
    expect(obsidianNote.classList.contains('hidden')).toBe(true);
    expect(mediaNote.classList.contains('hidden')).toBe(true);
    expect(saveLocalBtns.every((b) => !b.disabled)).toBe(true);

    // Open popover
    trigger.click();
    expect(menu.classList.contains('hidden')).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');

    const opts = Array.from(menu.querySelectorAll<HTMLButtonElement>('.btn-fmt'));
    expect(opts.map((b) => b.dataset.format)).toEqual(['html', 'json', 'md', 'csv', 'txt']);
    expect(opts.every((b) => (b.querySelector('.xc-fmt-desc')?.textContent || '').length > 0)).toBe(true);
    expect(opts.every((b) => b.querySelector('.xc-fmt-icon') !== null)).toBe(true);
    expect(document.activeElement).toBe(opts[2]); // .md centered

    // Arrow key navigation (horizontal + vertical)
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(document.activeElement).toBe(opts[3]); // .csv
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(document.activeElement).toBe(opts[2]); // .md
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(document.activeElement).toBe(opts[1]); // .json
    menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(opts[2]); // .md

    // Escape closes popover without closing popup and returns focus to trigger
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(menu.classList.contains('hidden')).toBe(true);
    expect(document.activeElement).toBe(trigger);

    // Reopen and close via outside click
    trigger.click();
    expect(menu.classList.contains('hidden')).toBe(false);
    document.getElementById('single-readiness')!.dispatchEvent(
      new MouseEvent('pointerdown', { bubbles: true })
    );
    expect(menu.classList.contains('hidden')).toBe(true);

    // Select .json -> trigger updates (icon + extension), Save locally disabled + clarified, Obsidian MD note shown
    trigger.click();
    document.getElementById('btn-fmt-json')!.click();
    expect(menu.classList.contains('hidden')).toBe(true);
    expect(triggerVal.textContent?.trim()).toBe('.json');
    expect(triggerVal.querySelector('.xc-fmt-icon')).not.toBeNull();
    expect(obsidianNote.classList.contains('hidden')).toBe(false);
    expect(mediaNote.classList.contains('hidden')).toBe(false);
    expect(document.getElementById('save-local-single')!.getAttribute('aria-describedby')).toBe(
      'single-media-md-note'
    );
    expect(saveLocalBtns.every((b) => b.disabled)).toBe(true);
    expect((storageLocal[SETTINGS_KEY] as { singleFormat: string }).singleFormat).toBe('json');

    // Switch back to .md -> notes hide and Save locally re-enables
    trigger.click();
    document.getElementById('btn-fmt-md')!.click();
    expect(triggerVal.textContent?.trim()).toBe('.md');
    expect(obsidianNote.classList.contains('hidden')).toBe(true);
    expect(mediaNote.classList.contains('hidden')).toBe(true);
    expect(document.getElementById('save-local-single')!.hasAttribute('aria-describedby')).toBe(false);
    expect(saveLocalBtns.every((b) => !b.disabled)).toBe(true);

    // Tabbing out (focusout to an outside element) closes the open format popover
    trigger.click();
    expect(menu.classList.contains('hidden')).toBe(false);
    menu.dispatchEvent(
      new FocusEvent('focusout', {
        bubbles: true,
        relatedTarget: document.getElementById('btn-download'),
      })
    );
    expect(menu.classList.contains('hidden')).toBe(true);
  });

  it('syncs Save locally (Off | Images | Media) with downloadImages/saveVideos and enforces pre-permission consent + explicit Reload post with zero silent reloads', async () => {
    const { storageLocal, permissionsRequest, tabsReload, emitTabComplete, ports, flush, clickWithGesture } =
      await bootSinglePopup({ permissionsGranted: false, permissionUserAllows: true });

    const btnOff = document.getElementById('btn-save-local-off') as HTMLButtonElement;
    const btnImages = document.getElementById('btn-save-local-images') as HTMLButtonElement;
    const btnMedia = document.getElementById('btn-save-local-media') as HTMLButtonElement;
    const permCard = document.getElementById('single-media-permission-card')!;
    const btnAllow = document.getElementById('btn-single-media-allow') as HTMLButtonElement;
    const reloadCard = document.getElementById('single-media-reload-card')!;
    const btnReload = document.getElementById('btn-single-media-reload') as HTMLButtonElement;

    // Images requires no optional permission
    btnImages.click();
    expect(btnImages.getAttribute('aria-pressed')).toBe('true');
    expect(permCard.classList.contains('hidden')).toBe(true);
    expect(permissionsRequest).not.toHaveBeenCalled();
    expect(storageLocal[SETTINGS_KEY]).toMatchObject({ downloadImages: true, saveVideos: false });

    // Clicking Media without optional X access opens inline consent card — no immediate request, no reload
    btnMedia.click();
    expect(permCard.classList.contains('hidden')).toBe(false);
    expect(reloadCard.classList.contains('hidden')).toBe(true);
    expect(permissionsRequest).not.toHaveBeenCalled();
    expect(tabsReload).not.toHaveBeenCalled();
    expect(storageLocal[SETTINGS_KEY]).toMatchObject({ downloadImages: true, saveVideos: false });

    // Clicking Allow & continue requests permission synchronously inside click handler,
    // updates Save locally to Media, and offers explicit Reload post — NEVER reloading silently!
    clickWithGesture(btnAllow);
    expect(permissionsRequest).toHaveBeenCalledTimes(1);
    await flush();

    expect(permCard.classList.contains('hidden')).toBe(true);
    expect(reloadCard.classList.contains('hidden')).toBe(false);
    expect(btnMedia.getAttribute('aria-pressed')).toBe('true');
    expect((document.getElementById('save-local') as HTMLSelectElement).value).toBe('media');
    expect(storageLocal[SETTINGS_KEY]).toMatchObject({ downloadImages: true, saveVideos: true });
    expect(tabsReload).not.toHaveBeenCalled();

    // Explicit click on Reload post reloads the active tab, reconnects port, and hides card on completion
    const portsBefore = ports.length;
    btnReload.click();
    await flush();
    expect(tabsReload).toHaveBeenCalledTimes(1);
    expect(tabsReload).toHaveBeenCalledWith(10);

    ports[0].emitDisconnect();
    emitTabComplete(10);
    await flush();
    expect(reloadCard.classList.contains('hidden')).toBe(true);
    expect(ports.length).toBeGreaterThan(portsBefore);

    // Switching back to Off persists downloadImages: false, saveVideos: false
    btnOff.click();
    expect(btnOff.getAttribute('aria-pressed')).toBe('true');
    expect(storageLocal[SETTINGS_KEY]).toMatchObject({ downloadImages: false, saveVideos: false });
  });

  it('does not show Reload post card on non-status tabs and dismisses Single consent when switching to Batch so Escape is never hijacked', async () => {
    const { flush, clickWithGesture } = await bootSinglePopup({
      activeTabUrl: 'https://example.com/blog',
      permissionsGranted: false,
      permissionUserAllows: true,
    });

    const btnMedia = document.getElementById('btn-save-local-media') as HTMLButtonElement;
    const permCard = document.getElementById('single-media-permission-card')!;
    const reloadCard = document.getElementById('single-media-reload-card')!;

    // Open Single consent, switch to Batch, open Options -> Escape must collapse Batch Options!
    btnMedia.click();
    expect(permCard.classList.contains('hidden')).toBe(false);
    document.getElementById('tab-mode-batch')!.click();
    expect(permCard.classList.contains('hidden')).toBe(true);

    document.getElementById('batch-opts-trigger')!.click();
    expect(document.getElementById('batch-opts-box')!.classList.contains('is-open')).toBe(true);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(document.getElementById('batch-opts-box')!.classList.contains('is-open')).toBe(false);

    // Back to Single on non-status tab: granting Media must NOT show a dead Reload post card
    document.getElementById('tab-mode-single')!.click();
    btnMedia.click();
    clickWithGesture(document.getElementById('btn-single-media-allow') as HTMLButtonElement);
    await flush();
    expect(reloadCard.classList.contains('hidden')).toBe(true);
  });

  it('uses calm secondary cards, symmetric tinted Option D concave-hug trio columns, and upward viewport-safe horizontal popover in CSS', async () => {
    await bootSinglePopup();
    const css = readFileSync(POPUP_CSS_PATH, 'utf8');
    expect(css).toContain('minmax(0, 1fr) auto minmax(0, 1fr)');
    expect(css).toContain('bottom: calc(100% + 6px)');
    expect(css).toContain('repeat(5, minmax(58px, 1fr))');
    expect(css).toContain('--xc-primary-tint-hover');
    expect(css).toMatch(
      /\.xc-trio-copy,\s*\.xc-trio-dl\s*\{[^}]*background:\s*var\(--xc-primary-tint\);[^}]*color:\s*var\(--xc-primary-ink\);/s
    );
    expect(css).not.toMatch(/\.xc-trio-dl\s*\{[^}]*background:\s*var\(--xc-primary\);/s);
    expect(css).not.toContain('position-anchor: --fmt-trigger');
    expect(document.getElementById('btn-pdf')!.hasAttribute('data-tooltip')).toBe(false);
    expect(document.getElementById('btn-obsidian')!.hasAttribute('data-tooltip')).toBe(false);
  });
});

describe('Single export handoff, reopen busy state, and PDF flow', () => {
  it('shows busy state on reopen via SINGLE_EXPORT_STATE and restores ready state when export finishes', async () => {
    const { ports } = await bootSinglePopup();
    expect(ports).toHaveLength(1);

    const btnCopy = document.getElementById('btn-copy') as HTMLButtonElement;
    const btnDownload = document.getElementById('btn-download') as HTMLButtonElement;

    const busyMsg: SingleExportState = { action: 'SINGLE_EXPORT_STATE', busy: 'copy' };
    ports[0].emitMessage(busyMsg);
    expect(btnCopy.classList.contains('loading')).toBe(true);
    expect(btnCopy.getAttribute('aria-busy')).toBe('true');
    expect(btnCopy.disabled).toBe(true);
    expect(btnDownload.disabled).toBe(true);

    const idleMsg: SingleExportState = { action: 'SINGLE_EXPORT_STATE', busy: null };
    ports[0].emitMessage(idleMsg);
    expect(btnCopy.classList.contains('loading')).toBe(false);
    expect(btnCopy.hasAttribute('aria-busy')).toBe(false);
    expect(btnCopy.disabled).toBe(false);
    expect(btnDownload.disabled).toBe(false);
  });

  it('keeps Export PDF working end-to-end via EXPORT_PDF message without double-recording in the popup', async () => {
    const { tabsSendMessage, storageLocal, flush } = await bootSinglePopup({
      pdfResponse: { success: true },
    });

    document.getElementById('btn-pdf')!.click();
    await flush();

    expect(tabsSendMessage).toHaveBeenCalledWith(
      10,
      { action: 'EXPORT_PDF' },
      expect.any(Function)
    );
    expect(document.getElementById('status')!.textContent).toContain('Print preview opened — save as PDF.');
    // Recording is owned by runPdfExport() in the content script, not the popup callback.
    expect(storageLocal[REVIEW_KEY]).toBeUndefined();
  });

  it('cancels a prior success auto-hide timer when a subsequent export fails', async () => {
    vi.useFakeTimers();
    try {
      let pdfCall = 0;
      const { flush } = await bootSinglePopup({
        pdfResponse: { success: true },
      });
      const origSendMessage = chrome.tabs.sendMessage as ReturnType<typeof vi.fn>;
      origSendMessage.mockImplementation((_tabId, msg, cb) => {
        if ((msg as { action?: string }).action === 'EXPORT_PDF') {
          pdfCall += 1;
          const resp = pdfCall === 1 ? { success: true } : { success: false, error: 'Print blocked' };
          cb?.(resp);
          return Promise.resolve(resp);
        }
        return Promise.resolve({ ready: true });
      });

      const status = document.getElementById('status')!;
      document.getElementById('btn-pdf')!.click();
      await flush();
      expect(status.classList.contains('success')).toBe(true);

      vi.advanceTimersByTime(1500);
      document.getElementById('btn-pdf')!.click();
      await flush();
      expect(status.classList.contains('error')).toBe(true);
      expect(status.textContent).toContain('Print blocked');

      // Advance past the first export's 3s timer: error message must remain visible
      vi.advanceTimersByTime(2000);
      expect(status.classList.contains('hidden')).toBe(false);
      expect(status.classList.contains('error')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('recovers from chrome.tabs.query failure during singleReloadRequest without deadlocking subsequent reloads', async () => {
    const { flush } = await bootSinglePopup();
    const queryMock = chrome.tabs.query as ReturnType<typeof vi.fn>;
    const reloadMock = chrome.tabs.reload as ReturnType<typeof vi.fn>;
    let doneCount = 0;
    window.addEventListener('xclipper-single-reload-done', () => {
      doneCount += 1;
    });

    // First reload fails during chrome.tabs.query
    queryMock.mockRejectedValueOnce(new Error('Tab query failed'));
    window.dispatchEvent(new CustomEvent('xclipper-single-reload-request', { cancelable: true }));
    await flush();
    expect(doneCount).toBe(1);

    // Subsequent reload must not be deadlocked
    reloadMock.mockClear();
    window.dispatchEvent(new CustomEvent('xclipper-single-reload-request', { cancelable: true }));
    await flush();
    expect(reloadMock).toHaveBeenCalledWith(10);
  });

  it('records popup Markdown Copy as an export on success and skips recording on clipboard failure', async () => {
    const originalClipboard = navigator.clipboard;
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      const { ports, storageLocal, flush } = await bootSinglePopup();
      const extracted: ExtractedContent = {
        type: 'tweet',
        author: { name: 'Alice', handle: '@alice' },
        markdown: 'Hello world',
        sourceUrl: 'https://x.com/alice/status/222',
        date: '2026-05-01T00:01:00.000Z',
        tweetId: '222',
      };

      document.getElementById('btn-copy')!.click();
      await flush();
      ports[0].emitMessage({
        action: 'SINGLE_EXPORT_RESULT',
        response: { success: true, data: extracted },
      });
      await flush();

      expect(writeText).toHaveBeenCalledTimes(1);
      expect((storageLocal[REVIEW_KEY] as ReviewState | undefined)?.count).toBe(1);

      // Clipboard failure must not record an export
      writeText.mockRejectedValueOnce(new Error('Clipboard denied'));
      document.getElementById('btn-copy')!.click();
      await flush();
      ports[0].emitMessage({
        action: 'SINGLE_EXPORT_RESULT',
        response: { success: true, data: extracted },
      });
      await flush();

      expect((storageLocal[REVIEW_KEY] as ReviewState | undefined)?.count).toBe(1);
    } finally {
      Object.defineProperty(navigator, 'clipboard', { value: originalClipboard, configurable: true });
    }
  });
});
