import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DownloadResponse, PdfPrintResponse } from '../src/types/messages';

const runtime = (globalThis as unknown as { chrome: { runtime: Record<string, unknown> } }).chrome
  .runtime;

type MessageListener = (msg: unknown, sender: unknown, respond: (r: unknown) => void) => boolean;
const messageListeners: MessageListener[] = [];
runtime.onMessage = { addListener: (fn: MessageListener) => messageListeners.push(fn) };

let pdfAnswer: PdfPrintResponse = { success: true };
let downloadAnswer: DownloadResponse = { success: true, downloadId: 1 };
const sendMessage = vi.fn((msg: { action: string }, cb?: (r: unknown) => void) => {
  if (msg.action === 'PDF_PRINT_REQUEST') return Promise.resolve(pdfAnswer);
  if (msg.action === 'DOWNLOAD_MD') cb?.(downloadAnswer);
  else cb?.(undefined);
  return undefined;
});
runtime.sendMessage = sendMessage;

const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined);
Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });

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
    downloadAnswer = { success: true, downloadId: 1 };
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

  it('routes EXPORT_PDF through the merged listener and reports success and failure', async () => {
    const ok = await new Promise<unknown>((resolve) => {
      const handled = messageListeners[0]({ action: 'EXPORT_PDF' }, {}, resolve);
      expect(handled).toBe(true);
    });
    expect(ok).toEqual({ success: true });
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'PDF_PRINT_REQUEST' })
    );

    pdfAnswer = { success: false, error: 'Print tab failed' };
    const fail = await new Promise<unknown>((resolve) => {
      const handled = messageListeners[0]({ action: 'EXPORT_PDF' }, {}, resolve);
      expect(handled).toBe(true);
    });
    expect(fail).toEqual({ success: false, error: 'Print tab failed' });
  });

  it('routes XCLIPPER_AUTOEXTRACT pdf through the merged listener with { ok } responses', async () => {
    const ok = await new Promise<unknown>((resolve) => {
      const handled = messageListeners[0](
        { action: 'XCLIPPER_AUTOEXTRACT', subAction: 'pdf' },
        {},
        resolve
      );
      expect(handled).toBe(true);
    });
    expect(ok).toEqual({ ok: true });

    pdfAnswer = { success: false, error: 'Print blocked' };
    const fail = await new Promise<unknown>((resolve) => {
      messageListeners[0]({ action: 'XCLIPPER_AUTOEXTRACT', subAction: 'pdf' }, {}, resolve);
    });
    expect(fail).toEqual({ ok: false, error: 'Print blocked' });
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
});

describe('auto-triggers hash markers', () => {
  beforeEach(() => {
    writeText.mockReset().mockResolvedValue(undefined);
    sendMessage.mockClear();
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

  it('ignores non-trigger hashes like #xclipper=batch and #xclipper=fulltext', async () => {
    const { createAutoTriggers } = await import('../src/content/auto-triggers');
    const triggers = createAutoTriggers();
    expect(triggers.runHashTrigger('#xclipper=batch')).toBe(false);
    expect(triggers.runHashTrigger('#xclipper=fulltext')).toBe(false);
    expect(triggers.runHashTrigger('')).toBe(false);
  });
});
