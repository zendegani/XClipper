// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { REVIEW_KEY, type ReviewState } from '../src/shared/review-prompt';
import type { PdfPrintResponse, SingleReadinessInfo } from '../src/types/messages';

const runtime = (globalThis as unknown as { chrome: { runtime: Record<string, unknown> } }).chrome
  .runtime;

type MessageListener = (msg: unknown, sender: unknown, respond: (r: unknown) => void) => boolean;
const messageListeners: MessageListener[] = [];
runtime.onMessage = { addListener: (fn: MessageListener) => messageListeners.push(fn) };

let pdfAnswer: PdfPrintResponse = { success: true };
const sendMessage = vi.fn((msg: { action: string }, cb?: (r: unknown) => void) => {
  if (msg.action === 'PDF_PRINT_REQUEST') return Promise.resolve(pdfAnswer);
  cb?.(undefined);
  return undefined;
});
runtime.sendMessage = sendMessage;

const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

let savedReview: ReviewState | undefined;
const storageLocal = (
  globalThis as unknown as { chrome: { storage: { local: Record<string, unknown> } } }
).chrome.storage.local;
storageLocal.get = (_keys: unknown, cb: (r: Record<string, unknown>) => void) =>
  cb(savedReview ? { [REVIEW_KEY]: savedReview } : {});
storageLocal.set = (items: Record<string, unknown>) => {
  if (REVIEW_KEY in items) savedReview = items[REVIEW_KEY] as ReviewState;
};

await import('../src/content/content');

function buildTweet(pathname = '/alice/status/222', hash = ''): void {
  document.body.innerHTML = `
    <article role="article">
      <div data-testid="User-Name">
        <a href="/alice"><span>Alice</span></a>
        <a href="/alice"><span>@alice</span></a>
      </div>
      <a href="/alice/status/222"><time datetime="2026-05-01T00:01:00.000Z">May 1</time></a>
      <div data-testid="tweetText"><span>Hello world</span></div>
    </article>
  `;
  Object.defineProperty(window, 'location', {
    value: {
      ...window.location,
      pathname,
      search: '',
      hash,
      href: `https://x.com${pathname}${hash}`,
    },
    writable: true,
    configurable: true,
  });
}

describe('content bootstrap', () => {
  beforeEach(() => {
    buildTweet();
    sendMessage.mockClear();
    writeText.mockReset().mockResolvedValue(undefined);
    pdfAnswer = { success: true };
    savedReview = undefined;
  });

  it('registers a single merged chrome.runtime.onMessage listener', () => {
    expect(messageListeners).toHaveLength(1);
  });

  it('returns false for unknown or empty messages without responding', () => {
    const respond = vi.fn();
    expect(messageListeners[0]({ action: 'UNKNOWN_ACTION' }, {}, respond)).toBe(false);
    expect(messageListeners[0](null, {}, respond)).toBe(false);
    expect(respond).not.toHaveBeenCalled();
  });

  it('routes EXPORT_PDF through the merged listener and records the export only on success', async () => {
    const ok = await new Promise<unknown>((resolve) => {
      const handled = messageListeners[0]({ action: 'EXPORT_PDF' }, {}, resolve);
      expect(handled).toBe(true);
    });
    expect(ok).toEqual({ success: true });
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'PDF_PRINT_REQUEST' })
    );
    await vi.waitFor(() => expect(savedReview?.count).toBe(1));

    pdfAnswer = { success: false, error: 'Print tab failed' };
    const fail = await new Promise<unknown>((resolve) => {
      const handled = messageListeners[0]({ action: 'EXPORT_PDF' }, {}, resolve);
      expect(handled).toBe(true);
    });
    expect(fail).toEqual({ success: false, error: 'Print tab failed' });
    await Promise.resolve();
    expect(savedReview?.count).toBe(1);
  });

  it('routes XCLIPPER_AUTOEXTRACT pdf through the merged listener and records the export only on success', async () => {
    const ok = await new Promise<unknown>((resolve) => {
      const handled = messageListeners[0](
        { action: 'XCLIPPER_AUTOEXTRACT', subAction: 'pdf' },
        {},
        resolve
      );
      expect(handled).toBe(true);
    });
    expect(ok).toEqual({ ok: true });
    await vi.waitFor(() => expect(savedReview?.count).toBe(1));

    pdfAnswer = { success: false, error: 'Print blocked' };
    const fail = await new Promise<unknown>((resolve) => {
      messageListeners[0]({ action: 'XCLIPPER_AUTOEXTRACT', subAction: 'pdf' }, {}, resolve);
    });
    expect(fail).toEqual({ ok: false, error: 'Print blocked' });
    await Promise.resolve();
    expect(savedReview?.count).toBe(1);
  });

  it('handles the in-page xclipper:autoextract event without closing the tab', async () => {
    const closeSpy = vi.fn();
    window.close = closeSpy;

    window.dispatchEvent(
      new CustomEvent('xclipper:autoextract', { detail: { action: 'copy', single: true } })
    );

    await vi.waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('Hello world'))
    );
    expect(closeSpy).not.toHaveBeenCalled();
  });

  it('registers content.js on *://x.com/* in manifest.json so SPA navigation to /status/ needs no reload', () => {
    const manifest = JSON.parse(
      readFileSync(resolve(__dirname, '../src/manifest.json'), 'utf8')
    ) as {
      content_scripts: Array<{ matches: string[]; js: string[] }>;
    };
    const contentEntry = manifest.content_scripts.find((entry) => entry.js.includes('content.js'));
    expect(contentEntry).toBeDefined();
    expect(contentEntry!.matches).toEqual(['*://x.com/*']);
  });

  it('answers SINGLE_READINESS_PROBE after SPA navigation from a non-status page and ignores triggers off /status/', async () => {
    // Load content.ts while sitting on Bookmarks (which also renders <article> cells) with a hash marker
    const replaceState = vi.spyOn(history, 'replaceState').mockImplementation(() => {});
    const addedWindowListeners: Array<[string, EventListenerOrEventListenerObject]> = [];
    const origAdd = window.addEventListener.bind(window);
    const addSpy = vi.spyOn(window, 'addEventListener').mockImplementation(((
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions
    ) => {
      if (listener) addedWindowListeners.push([type, listener]);
      origAdd(type, listener, options);
    }) as typeof window.addEventListener);
    try {
      vi.resetModules();
      messageListeners.length = 0;
      document.body.innerHTML = `<main><article role="article"><div data-testid="tweetText"><span>Bookmark cell</span></div></article></main>`;
      Object.defineProperty(window, 'location', {
        value: {
          ...window.location,
          pathname: '/i/history',
          search: '',
          hash: '#xclipper=copy',
          href: 'https://x.com/i/history#xclipper=copy',
        },
        writable: true,
        configurable: true,
      });

      await import('../src/content/content');
      await Promise.resolve();
      expect(replaceState).not.toHaveBeenCalled();
      expect(writeText).not.toHaveBeenCalled();

      // In-page autoextract events must also stay inert off /status/
      window.dispatchEvent(
        new CustomEvent('xclipper:autoextract', { detail: { action: 'copy', single: true } })
      );
      await Promise.resolve();
      expect(writeText).not.toHaveBeenCalled();

      const probe = (): SingleReadinessInfo | undefined => {
        let result: SingleReadinessInfo | undefined;
        messageListeners[0]({ action: 'SINGLE_READINESS_PROBE' }, {}, (res) => {
          result = res as SingleReadinessInfo;
        });
        return result;
      };

      expect(probe()).toEqual({ ready: false });

      // Simulate X SPA navigation from Bookmarks to a single tweet without reloading
      buildTweet('/alice/status/222');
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
      for (const [type, listener] of addedWindowListeners) {
        window.removeEventListener(type, listener);
      }
      replaceState.mockRestore();
    }
  });
});

describe('auto-triggers hash markers', () => {
  beforeEach(() => {
    writeText.mockReset().mockResolvedValue(undefined);
    sendMessage.mockClear();
    pdfAnswer = { success: true };
    savedReview = undefined;
  });

  it('matches copy-txt before bare copy and strips both #xclipper and #xclipper_single markers', async () => {
    const replaceState = vi.spyOn(history, 'replaceState').mockImplementation(() => {});
    buildTweet('/alice/status/222', '#xclipper=copy-txt&xclipper_single=1');

    const { createAutoTriggers } = await import('../src/content/auto-triggers');
    const triggers = createAutoTriggers();
    expect(triggers.runHashTrigger(window.location.hash)).toBe(true);

    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    // Plain text format (txt), not Markdown frontmatter.
    expect(writeText.mock.calls[0][0]).not.toMatch(/^---/);
    expect(writeText.mock.calls[0][0]).toContain('Hello world');
    expect(replaceState).toHaveBeenCalledWith(null, '', '/alice/status/222');
    replaceState.mockRestore();
  });

  it('triggers PDF export for #xclipper=pdf and records the export exactly once on success', async () => {
    const replaceState = vi.spyOn(history, 'replaceState').mockImplementation(() => {});
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      buildTweet('/alice/status/222', '#xclipper=pdf');
      const { createAutoTriggers } = await import('../src/content/auto-triggers');
      const triggers = createAutoTriggers();

      expect(triggers.runHashTrigger(window.location.hash)).toBe(true);
      await vi.waitFor(
        () =>
          expect(sendMessage).toHaveBeenCalledWith(
            expect.objectContaining({ action: 'PDF_PRINT_REQUEST' })
          ),
        { timeout: 3000 }
      );
      await vi.waitFor(() => expect(savedReview?.count).toBe(1));
      // Allow any duplicate microtask to settle and confirm count stays 1
      await Promise.resolve();
      expect(savedReview?.count).toBe(1);
      expect(replaceState).toHaveBeenCalledWith(null, '', '/alice/status/222');

      // Failed hash-triggered PDF must not increment the export count
      pdfAnswer = { success: false, error: 'Print failed' };
      expect(triggers.runHashTrigger('#xclipper=pdf')).toBe(true);
      await vi.waitFor(() => expect(consoleError).toHaveBeenCalledTimes(1), { timeout: 3000 });
      await Promise.resolve();
      expect(savedReview?.count).toBe(1);
    } finally {
      consoleError.mockRestore();
      replaceState.mockRestore();
    }
  });

  it('ignores non-trigger hashes like #xclipper=batch and #xclipper=fulltext', async () => {
    const { createAutoTriggers } = await import('../src/content/auto-triggers');
    const triggers = createAutoTriggers();
    expect(triggers.runHashTrigger('#xclipper=batch')).toBe(false);
    expect(triggers.runHashTrigger('#xclipper=fulltext')).toBe(false);
    expect(triggers.runHashTrigger('')).toBe(false);
  });
});
