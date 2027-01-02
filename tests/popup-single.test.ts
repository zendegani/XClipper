// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REVIEW_KEY, type ReviewState } from '../src/shared/review-prompt';
import { SETTINGS_KEY } from '../src/shared/settings';
import type { ExtractedContent, SingleExportState } from '../src/types/messages';
import {
  POPUP_CSS_PATH,
  disposePopupHarnesses,
  mountPopupHarness,
  type PopupHarness,
  type PopupHarnessOptions,
} from './helpers/popup-harness';

function bootSinglePopup(opts: PopupHarnessOptions = {}): Promise<PopupHarness> {
  disposePopupHarnesses();
  return mountPopupHarness({
    activeTabUrl: 'https://x.com/karpathy/status/12345',
    permissionsGranted: false,
    permissionUserAllows: true,
    permissionsAsync: true,
    enforceUserGesture: true,
    ...opts,
    storageLocal: {
      lastExportMode: 'single',
      ...(opts.storageLocal ?? {}),
    },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  disposePopupHarnesses();
  vi.clearAllTimers();
  vi.useRealTimers();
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

  it('dismisses Single media reload card on Escape (after Format popover), mode switch, and Settings open', async () => {
    const { flush, clickWithGesture } = await bootSinglePopup({
      permissionsGranted: false,
      permissionUserAllows: true,
    });

    const btnMedia = document.getElementById('btn-save-local-media') as HTMLButtonElement;
    const btnAllow = document.getElementById('btn-single-media-allow') as HTMLButtonElement;
    const reloadCard = document.getElementById('single-media-reload-card')!;
    const fmtTrigger = document.getElementById('btn-fmt-trigger') as HTMLButtonElement;
    const fmtMenu = document.getElementById('fmt-menu')!;

    // Grant Media on a status tab -> Reload post card appears
    btnMedia.click();
    clickWithGesture(btnAllow);
    await flush();
    expect(reloadCard.classList.contains('hidden')).toBe(false);

    // Format popover has higher Escape priority than Single media reload card
    fmtTrigger.click();
    expect(fmtMenu.classList.contains('hidden')).toBe(false);
    const escFmt = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(escFmt);
    expect(escFmt.defaultPrevented).toBe(true);
    expect(fmtMenu.classList.contains('hidden')).toBe(true);
    expect(reloadCard.classList.contains('hidden')).toBe(false);

    // Next Escape dismisses Reload post card, prevents popup close, and restores focus to active Save locally button
    const escReload = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(escReload);
    expect(escReload.defaultPrevented).toBe(true);
    expect(reloadCard.classList.contains('hidden')).toBe(true);
    expect(document.activeElement).toBe(btnMedia);

    // Next Escape with nothing open lets the browser close the popup
    const escIdle = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(escIdle);
    expect(escIdle.defaultPrevented).toBe(false);

    // Explicit Dismiss button also hides the card and restores focus to active Save locally button
    reloadCard.classList.remove('hidden');
    const btnReloadDismiss = document.getElementById(
      'btn-single-media-reload-dismiss'
    ) as HTMLButtonElement;
    btnReloadDismiss.focus();
    btnReloadDismiss.click();
    expect(reloadCard.classList.contains('hidden')).toBe(true);
    expect(document.activeElement).toBe(btnMedia);

    // Switching to Batch or opening Settings dismisses Reload post card via single scope teardown
    reloadCard.classList.remove('hidden');
    document.getElementById('tab-mode-batch')!.click();
    expect(reloadCard.classList.contains('hidden')).toBe(true);

    document.getElementById('tab-mode-single')!.click();
    reloadCard.classList.remove('hidden');
    document.getElementById('btn-settings')!.click();
    expect(reloadCard.classList.contains('hidden')).toBe(true);
  });

  it('does not reveal Single media reload card or hijack Batch Escape if user switches to Batch before tabs.query resolves', async () => {
    const { flush, clickWithGesture } = await bootSinglePopup({
      permissionsGranted: false,
      permissionUserAllows: true,
    });

    const btnMedia = document.getElementById('btn-save-local-media') as HTMLButtonElement;
    const btnAllow = document.getElementById('btn-single-media-allow') as HTMLButtonElement;
    const reloadCard = document.getElementById('single-media-reload-card')!;

    btnMedia.click();
    clickWithGesture(btnAllow);
    // Switch to Batch synchronously before chrome.tabs.query promise resolves
    document.getElementById('tab-mode-batch')!.click();
    await flush();

    expect(reloadCard.classList.contains('hidden')).toBe(true);

    // Batch Escape must still collapse Batch Options (never hijacked by hidden Single reload card)
    document.getElementById('batch-opts-trigger')!.click();
    expect(document.getElementById('batch-opts-box')!.classList.contains('is-open')).toBe(true);
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(document.getElementById('batch-opts-box')!.classList.contains('is-open')).toBe(false);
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

  it('recovers from chrome.tabs.query failure during Single media reload without deadlocking subsequent reloads', async () => {
    const { flush, clickWithGesture } = await bootSinglePopup({
      permissionsGranted: false,
      permissionUserAllows: true,
    });
    const queryMock = chrome.tabs.query as ReturnType<typeof vi.fn>;
    const reloadMock = chrome.tabs.reload as ReturnType<typeof vi.fn>;

    // Grant Media permission so the explicit Reload post card appears
    document.getElementById('btn-save-local-media')!.click();
    clickWithGesture(document.getElementById('btn-single-media-allow') as HTMLButtonElement);
    await flush();

    const reloadCard = document.getElementById('single-media-reload-card')!;
    const btnReload = document.getElementById('btn-single-media-reload') as HTMLButtonElement;
    expect(reloadCard.classList.contains('hidden')).toBe(false);

    // First reload fails during chrome.tabs.query
    queryMock.mockRejectedValueOnce(new Error('Tab query failed'));
    btnReload.click();
    await flush();
    expect(btnReload.disabled).toBe(false);
    expect(btnReload.textContent).toBe('Reload post');
    expect(reloadCard.classList.contains('hidden')).toBe(true);

    // Subsequent reload must not be deadlocked
    reloadCard.classList.remove('hidden');
    reloadMock.mockClear();
    btnReload.click();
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

  it('hides Single media reload card on permission revocation and skips revealing it if Save locally changed before tabs.query resolves', async () => {
    const { setPermissionsGranted, clickWithGesture, flush } = await bootSinglePopup({
      permissionsGranted: false,
      permissionUserAllows: true,
    });

    const btnMedia = document.getElementById('btn-save-local-media') as HTMLButtonElement;
    const btnOff = document.getElementById('btn-save-local-off') as HTMLButtonElement;
    const btnAllow = document.getElementById('btn-single-media-allow') as HTMLButtonElement;
    const reloadCard = document.getElementById('single-media-reload-card')!;

    // Grant Media -> Reload post card opens; revoking X access must hide it
    btnMedia.click();
    clickWithGesture(btnAllow);
    await flush();
    expect(reloadCard.classList.contains('hidden')).toBe(false);

    setPermissionsGranted(false);
    await flush();
    expect(reloadCard.classList.contains('hidden')).toBe(true);

    // Grant again while tabs.query is held pending, then switch Save locally to Off before it resolves
    let resolveQuery!: (tabs: Array<{ id: number; url?: string }>) => void;
    (chrome.tabs.query as ReturnType<typeof vi.fn>).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveQuery = resolve;
        })
    );
    btnMedia.click();
    clickWithGesture(btnAllow);
    await flush();
    btnOff.click();
    resolveQuery([{ id: 10, url: 'https://x.com/karpathy/status/12345' }]);
    await flush();
    expect(reloadCard.classList.contains('hidden')).toBe(true);
  });

  it('surfaces Zip files alongside Save locally with live disabled states, non-stacked inline notes, and shared Batch sync', async () => {
    const { storageLocal, flush } = await bootSinglePopup({
      storageLocal: {
        [SETTINGS_KEY]: {
          singleFormat: 'md',
          downloadImages: false,
          saveVideos: false,
          batchZip: false,
        },
      },
    });

    const singleZipRow = document.getElementById('single-zip-row')!;
    const chkZipSingle = document.getElementById('chk-zip-single') as HTMLInputElement;
    const singleZipNote = document.getElementById('single-zip-note')!;
    const singleMediaMdNote = document.getElementById('single-media-md-note')!;
    const chkZipBatch = document.getElementById('chk-zip') as HTMLInputElement;

    // Default .md + Save locally Off -> Zip disabled with its 1-line media note
    expect(singleZipRow.classList.contains('disabled')).toBe(true);
    expect(chkZipSingle.disabled).toBe(true);
    expect(chkZipSingle.checked).toBe(false);
    expect(singleZipNote.classList.contains('hidden')).toBe(false);
    expect(chkZipSingle.getAttribute('aria-describedby')).toBe('single-zip-note');

    // Switch Save locally to Images -> Zip enables immediately and hides its note
    document.getElementById('btn-save-local-images')!.click();
    await flush();
    expect(singleZipRow.classList.contains('disabled')).toBe(false);
    expect(chkZipSingle.disabled).toBe(false);
    expect(singleZipNote.classList.contains('hidden')).toBe(true);
    expect(chkZipSingle.hasAttribute('aria-describedby')).toBe(false);

    // Toggle Single Zip ON -> persists batchZip and syncs Batch checkbox
    chkZipSingle.checked = true;
    chkZipSingle.dispatchEvent(new Event('change', { bubbles: true }));
    await flush();
    expect((storageLocal[SETTINGS_KEY] as { batchZip?: boolean }).batchZip).toBe(true);
    expect(chkZipBatch.checked).toBe(true);

    // Switch format to .json -> both Save locally & Zip disable; only #single-media-md-note shows (no stacked Zip note)
    document.getElementById('btn-fmt-trigger')!.click();
    document.getElementById('btn-fmt-json')!.click();
    await flush();
    expect(singleZipRow.classList.contains('disabled')).toBe(true);
    expect(chkZipSingle.disabled).toBe(true);
    expect(chkZipSingle.checked).toBe(true);
    expect(singleMediaMdNote.classList.contains('hidden')).toBe(false);
    expect(singleZipNote.classList.contains('hidden')).toBe(true);
    expect(chkZipSingle.getAttribute('aria-describedby')).toBe('single-media-md-note');

    // Switch back to .md (still Images) -> Zip re-enables with saved checked state intact
    document.getElementById('btn-fmt-trigger')!.click();
    document.getElementById('btn-fmt-md')!.click();
    await flush();
    expect(singleZipRow.classList.contains('disabled')).toBe(false);
    expect(chkZipSingle.disabled).toBe(false);
    expect(chkZipSingle.checked).toBe(true);
    expect(singleZipNote.classList.contains('hidden')).toBe(true);
  });

  it('gates Single Zip during Media permission consent (cancel, deny, grant) and syncs Batch summary and flood hint', async () => {
    // 1. Cancel or deny Media permission keeps Zip disabled
    const denied = await bootSinglePopup({
      permissionsGranted: false,
      permissionUserAllows: false,
      storageLocal: {
        [SETTINGS_KEY]: {
          singleFormat: 'md',
          downloadImages: false,
          saveVideos: false,
          batchZip: false,
        },
      },
    });
    const chkZipDenied = document.getElementById('chk-zip-single') as HTMLInputElement;
    document.getElementById('btn-save-local-media')!.click();
    expect(chkZipDenied.disabled).toBe(true);
    document.getElementById('btn-single-media-cancel')!.click();
    await denied.flush();
    expect(chkZipDenied.disabled).toBe(true);

    document.getElementById('btn-save-local-media')!.click();
    denied.clickWithGesture(document.getElementById('btn-single-media-allow') as HTMLButtonElement);
    await denied.flush();
    expect(chkZipDenied.disabled).toBe(true);

    // 2. Granting Media permission enables Single Zip; toggling it syncs Batch summary & flood hint
    const granted = await bootSinglePopup({
      permissionsGranted: false,
      permissionUserAllows: true,
      storageLocal: {
        [SETTINGS_KEY]: {
          singleFormat: 'md',
          batchFormat: 'json',
          batchOutput: 'separate',
          downloadImages: false,
          saveVideos: false,
          batchZip: false,
        },
      },
    });

    const chkZipSingle = document.getElementById('chk-zip-single') as HTMLInputElement;
    const summary = document.getElementById('batch-options-summary')!;
    const floodHint = document.getElementById('flood-hint')!;
    const engineSelect = document.getElementById('batch-engine') as HTMLSelectElement;

    document.getElementById('btn-save-local-media')!.click();
    granted.clickWithGesture(document.getElementById('btn-single-media-allow') as HTMLButtonElement);
    await granted.flush();
    expect(chkZipSingle.disabled).toBe(false);

    // Switch to Batch (Bookmarks) and pick Auto Full -> flood hint shows (Zip is still off)
    document.getElementById('tab-mode-batch')!.click();
    document.getElementById('tab-batch-bookmarks')!.click();
    await granted.flush();
    engineSelect.value = 'autoFull';
    engineSelect.dispatchEvent(new Event('change', { bubbles: true }));
    await granted.flush();
    expect(summary.textContent?.trim()).toBe('Auto Full · .json · Off');
    expect(floodHint.classList.contains('hidden')).toBe(false);

    // Switch back to Single and toggle Zip ON -> Batch summary appends · Zip and flood hint clears
    document.getElementById('tab-mode-single')!.click();
    await granted.flush();
    chkZipSingle.checked = true;
    chkZipSingle.dispatchEvent(new Event('change', { bubbles: true }));
    await granted.flush();
    expect(summary.textContent?.trim()).toBe('Auto Full · .json · Off · Zip');

    document.getElementById('tab-mode-batch')!.click();
    await granted.flush();
    expect(floodHint.classList.contains('hidden')).toBe(true);
  });
});
