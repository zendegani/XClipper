// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAutoTriggers } from '../src/content/auto-triggers';
import { REVIEW_KEY, type ReviewState } from '../src/shared/review-prompt';
import { SETTINGS_KEY } from '../src/shared/settings';
import type { PdfPrintResponse, SingleReadinessInfo } from '../src/types/messages';
import {
  disposeContentHarnesses,
  mountContentHarness,
  type ContentHarness,
} from './helpers/content-harness';

const TWEET_HTML = `
  <article role="article">
    <div data-testid="User-Name">
      <a href="/alice"><span>Alice</span></a>
      <a href="/alice"><span>@alice</span></a>
    </div>
    <a href="/alice/status/222"><time datetime="2026-05-01T00:01:00.000Z">May 1</time></a>
    <div data-testid="tweetText"><span>Hello world</span></div>
    <div role="group" id="id__bar_222"></div>
  </article>
`;

const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

describe('content bootstrap', () => {
  let harness: ContentHarness;
  let pdfAnswer: PdfPrintResponse;

  function mountDefault(opts: Parameters<typeof mountContentHarness>[0] = {}): ContentHarness {
    return mountContentHarness({
      pathname: '/alice/status/222',
      html: TWEET_HTML,
      onSendMessage: (msg, cb) => {
        if (msg.action === 'PDF_PRINT_REQUEST') return Promise.resolve(pdfAnswer);
        cb?.(undefined);
        return undefined;
      },
      ...opts,
    });
  }

  beforeEach(() => {
    pdfAnswer = { success: true };
    writeText.mockReset().mockResolvedValue(undefined);
    harness = mountDefault();
  });

  afterEach(() => {
    disposeContentHarnesses();
  });

  it('registers a single merged chrome.runtime.onMessage listener and one onConnect listener', () => {
    expect(harness.messageListeners.size).toBe(1);
    expect(harness.connectListeners.size).toBe(1);
  });

  it('cleanly tears down listeners, injector observer, and active Selection UI on dispose()', () => {
    const disconnectSpy = vi.spyOn(MutationObserver.prototype, 'disconnect');
    try {
      harness.storageLocal[SETTINGS_KEY] = { showInlineButton: true };
      harness.emitStorageChange({ [SETTINGS_KEY]: { newValue: { showInlineButton: true } } });
      expect(document.querySelectorAll('[data-xclipper-injected]')).toHaveLength(1);

      const sel = harness.dispatchMessage({ action: 'XCLIPPER_SELECTION', enable: true });
      expect(sel.response).toEqual({ ok: true });
      expect(document.querySelectorAll('[data-xclipper-select]')).toHaveLength(1);

      harness.dispose();

      expect(harness.messageListeners.size).toBe(0);
      expect(harness.connectListeners.size).toBe(0);
      expect(harness.storageListeners.size).toBe(0);
      expect(disconnectSpy).toHaveBeenCalledTimes(1);
      expect(document.querySelectorAll('[data-xclipper-injected]')).toHaveLength(0);
      expect(document.querySelectorAll('[data-xclipper-select]')).toHaveLength(0);

      // Calling dispose() again is a safe no-op.
      harness.dispose();
      expect(disconnectSpy).toHaveBeenCalledTimes(1);
    } finally {
      disconnectSpy.mockRestore();
    }
  });

  it('returns false for unknown or empty messages without responding', () => {
    const unknown = harness.dispatchMessage({ action: 'UNKNOWN_ACTION' });
    expect(unknown.asyncResponse).toBe(false);
    expect(unknown.responded).toBe(false);

    const empty = harness.dispatchMessage(null);
    expect(empty.asyncResponse).toBe(false);
    expect(empty.responded).toBe(false);
  });

  it('routes EXPORT_PDF through the merged listener and records the export only on success', async () => {
    const okCall = harness.dispatchMessage({ action: 'EXPORT_PDF' });
    expect(okCall.asyncResponse).toBe(true);
    expect(await okCall.promise).toEqual({ success: true });
    expect(harness.runtimeSendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'PDF_PRINT_REQUEST' })
    );
    await vi.waitFor(() =>
      expect((harness.storageLocal[REVIEW_KEY] as ReviewState | undefined)?.count).toBe(1)
    );

    pdfAnswer = { success: false, error: 'Print tab failed' };
    const failCall = harness.dispatchMessage({ action: 'EXPORT_PDF' });
    expect(failCall.asyncResponse).toBe(true);
    expect(await failCall.promise).toEqual({ success: false, error: 'Print tab failed' });
    await Promise.resolve();
    expect((harness.storageLocal[REVIEW_KEY] as ReviewState | undefined)?.count).toBe(1);
  });

  it('routes XCLIPPER_AUTOEXTRACT pdf through the merged listener and records the export only on success', async () => {
    const okCall = harness.dispatchMessage({ action: 'XCLIPPER_AUTOEXTRACT', subAction: 'pdf' });
    expect(okCall.asyncResponse).toBe(true);
    expect(await okCall.promise).toEqual({ ok: true });
    await vi.waitFor(() =>
      expect((harness.storageLocal[REVIEW_KEY] as ReviewState | undefined)?.count).toBe(1)
    );

    pdfAnswer = { success: false, error: 'Print blocked' };
    const failCall = harness.dispatchMessage({ action: 'XCLIPPER_AUTOEXTRACT', subAction: 'pdf' });
    expect(await failCall.promise).toEqual({ ok: false, error: 'Print blocked' });
    await Promise.resolve();
    expect((harness.storageLocal[REVIEW_KEY] as ReviewState | undefined)?.count).toBe(1);
  });

  it('routes XCLIPPER_HARVEST, XCLIPPER_HARVEST_RESET, and XCLIPPER_SELECTION through the single merged listener', () => {
    harness.setLocation('/i/bookmarks');
    const harvest = harness.dispatchMessage({ action: 'XCLIPPER_HARVEST' });
    expect(harvest.asyncResponse).toBe(false);
    expect(harvest.response).toEqual({
      source: 'bookmarks',
      urls: ['https://x.com/alice/status/222'],
    });

    const reset = harness.dispatchMessage({ action: 'XCLIPPER_HARVEST_RESET' });
    expect(reset.asyncResponse).toBe(false);
    expect(reset.response).toEqual({ count: 1 });

    const selOn = harness.dispatchMessage({ action: 'XCLIPPER_SELECTION', enable: true });
    expect(selOn.asyncResponse).toBe(false);
    expect(selOn.response).toEqual({ ok: true });
    expect(document.querySelectorAll('[data-xclipper-select]')).toHaveLength(1);

    const selOff = harness.dispatchMessage({ action: 'XCLIPPER_SELECTION', enable: false });
    expect(selOff.asyncResponse).toBe(false);
    expect(document.querySelectorAll('[data-xclipper-select]')).toHaveLength(0);
  });

  it('triggers in-place export directly from the inline button without closing the tab and ignores legacy xclipper:autoextract events', async () => {
    const closeSpy = vi.fn();
    window.close = closeSpy;

    // Legacy CustomEvent bridge is gone — dispatching it must do nothing.
    window.dispatchEvent(
      new CustomEvent('xclipper:autoextract', { detail: { action: 'copy', single: true } })
    );
    await Promise.resolve();
    expect(writeText).not.toHaveBeenCalled();

    // Enabling the inline button via settings injects the button and wires it
    // directly to autoTriggers.
    const nextSettings = { showInlineButton: true, inlineButtonCopies: true };
    harness.storageLocal[SETTINGS_KEY] = nextSettings;
    harness.emitStorageChange({ [SETTINGS_KEY]: { newValue: nextSettings } });

    const btn = document.querySelector<HTMLElement>('[data-xclipper-injected]');
    expect(btn).not.toBeNull();
    btn!.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));

    await vi.waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('Hello world'))
    );
    expect(closeSpy).not.toHaveBeenCalled();
  });

  it('registers only content.js on *://x.com/* in manifest.json so SPA navigation to /status/ needs no reload', () => {
    const manifest = JSON.parse(
      readFileSync(resolve(__dirname, '../src/manifest.json'), 'utf8')
    ) as {
      content_scripts: Array<{ matches: string[]; js: string[] }>;
    };
    expect(manifest.content_scripts).toHaveLength(1);
    expect(manifest.content_scripts[0].matches).toEqual(['*://x.com/*']);
    expect(manifest.content_scripts[0].js).toEqual(['content.js']);
  });

  it('answers SINGLE_READINESS_PROBE after SPA navigation from a non-status page and ignores triggers off /status/', async () => {
    harness.dispose();

    const replaceState = vi.spyOn(history, 'replaceState').mockImplementation(() => {});
    const addSpy = vi.spyOn(window, 'addEventListener');
    try {
      harness = mountDefault({
        pathname: '/i/history',
        hash: '#xclipper=copy',
        html: `<main><article role="article"><div data-testid="tweetText"><span>Bookmark cell</span></div></article></main>`,
      });
      await Promise.resolve();
      expect(addSpy).not.toHaveBeenCalledWith('xclipper:autoextract', expect.anything());
      expect(replaceState).not.toHaveBeenCalled();
      expect(writeText).not.toHaveBeenCalled();

      const probe = (): SingleReadinessInfo =>
        harness.dispatchMessage({ action: 'SINGLE_READINESS_PROBE' }).response as SingleReadinessInfo;

      expect(probe()).toEqual({ ready: false });

      // Simulate X SPA navigation from Bookmarks to a single tweet without reloading
      document.body.innerHTML = TWEET_HTML;
      harness.setLocation('/alice/status/222');
      expect(probe()).toEqual({
        ready: true,
        kind: 'tweet',
        handle: '@alice',
        summary: 'Hello world',
        postCount: 1,
        mediaCount: 0,
      });
    } finally {
      addSpy.mockRestore();
      replaceState.mockRestore();
    }
  });
});

describe('auto-triggers hash markers', () => {
  let harness: ContentHarness;
  let pdfAnswer: PdfPrintResponse;

  beforeEach(() => {
    pdfAnswer = { success: true };
    writeText.mockReset().mockResolvedValue(undefined);
    harness = mountContentHarness({
      pathname: '/alice/status/222',
      html: TWEET_HTML,
      onSendMessage: (msg, cb) => {
        if (msg.action === 'PDF_PRINT_REQUEST') return Promise.resolve(pdfAnswer);
        cb?.(undefined);
        return undefined;
      },
    });
  });

  afterEach(() => {
    disposeContentHarnesses();
  });

  it('matches copy-txt before bare copy and strips both #xclipper and #xclipper_single markers', async () => {
    const replaceState = vi.spyOn(history, 'replaceState').mockImplementation(() => {});
    try {
      harness.setLocation('/alice/status/222', '#xclipper=copy-txt&xclipper_single=1');
      const triggers = createAutoTriggers();
      expect(triggers.runHashTrigger(window.location.hash)).toBe(true);

      await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      // Plain text format (txt), not Markdown frontmatter.
      expect(writeText.mock.calls[0][0]).not.toMatch(/^---/);
      expect(writeText.mock.calls[0][0]).toContain('Hello world');
      expect(replaceState).toHaveBeenCalledWith(null, '', '/alice/status/222');
    } finally {
      replaceState.mockRestore();
    }
  });

  it('triggers PDF export for #xclipper=pdf and records the export exactly once on success', async () => {
    const replaceState = vi.spyOn(history, 'replaceState').mockImplementation(() => {});
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      harness.setLocation('/alice/status/222', '#xclipper=pdf');
      const triggers = createAutoTriggers();

      expect(triggers.runHashTrigger(window.location.hash)).toBe(true);
      await vi.waitFor(
        () =>
          expect(harness.runtimeSendMessage).toHaveBeenCalledWith(
            expect.objectContaining({ action: 'PDF_PRINT_REQUEST' })
          ),
        { timeout: 3000 }
      );
      await vi.waitFor(() =>
        expect((harness.storageLocal[REVIEW_KEY] as ReviewState | undefined)?.count).toBe(1)
      );
      // Allow any duplicate microtask to settle and confirm count stays 1
      await Promise.resolve();
      expect((harness.storageLocal[REVIEW_KEY] as ReviewState | undefined)?.count).toBe(1);
      expect(replaceState).toHaveBeenCalledWith(null, '', '/alice/status/222');

      // Failed hash-triggered PDF must not increment the export count
      pdfAnswer = { success: false, error: 'Print failed' };
      expect(triggers.runHashTrigger('#xclipper=pdf')).toBe(true);
      await vi.waitFor(() => expect(consoleError).toHaveBeenCalledTimes(1), { timeout: 3000 });
      await Promise.resolve();
      expect((harness.storageLocal[REVIEW_KEY] as ReviewState | undefined)?.count).toBe(1);
    } finally {
      consoleError.mockRestore();
      replaceState.mockRestore();
    }
  });

  it('ignores non-trigger hashes like #xclipper=batch and #xclipper=fulltext', () => {
    const triggers = createAutoTriggers();
    expect(triggers.runHashTrigger('#xclipper=batch')).toBe(false);
    expect(triggers.runHashTrigger('#xclipper=fulltext')).toBe(false);
    expect(triggers.runHashTrigger('')).toBe(false);
  });
});
