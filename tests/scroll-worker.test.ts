// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScrollBatchItemResultMessage } from '../src/types/messages';
import { isScrollWorkerHash, runScrollWorker } from '../src/content/scroll-worker';

const runtime = (globalThis as unknown as { chrome: { runtime: Record<string, unknown> } }).chrome
  .runtime;
const originalSendMessage = runtime.sendMessage;

function setLocation(pathname: string, hash = '#xclipper=batch'): void {
  const href = `https://x.com${pathname}${hash}`;
  Object.defineProperty(window, 'location', {
    value: { ...window.location, pathname, href, hash },
    writable: true,
    configurable: true,
  });
}

function buildTweet(extra = ''): void {
  document.body.innerHTML = `
    <article role="article">
      <div data-testid="User-Name">
        <a href="/alice"><span>Alice</span></a>
        <a href="/alice"><span>@alice</span></a>
      </div>
      <a href="/alice/status/222"><time datetime="2026-05-01T00:01:00.000Z">May 1</time></a>
      <div data-testid="tweetText"><span>A batch tweet</span></div>
      ${extra}
    </article>
  `;
  setLocation('/alice/status/222');
}

describe('scroll worker', () => {
  const sendMessage = vi.fn();
  const stopSpy = vi.fn();

  beforeEach(() => {
    sendMessage.mockReset();
    stopSpy.mockReset();
    runtime.sendMessage = sendMessage;
    window.stop = stopSpy;
    document.body.innerHTML = '';
  });

  afterEach(() => {
    runtime.sendMessage = originalSendMessage;
  });

  it('recognizes only #xclipper=batch hash markers', () => {
    expect(isScrollWorkerHash('#xclipper=batch')).toBe(true);
    expect(isScrollWorkerHash('#foo=1&xclipper=batch')).toBe(true);
    expect(isScrollWorkerHash('#xclipper=download')).toBe(false);
    expect(isScrollWorkerHash('#xclipper=fulltext')).toBe(false);
    expect(isScrollWorkerHash('')).toBe(false);
  });

  it('extracts the document with fullText disabled, stops the window, and reports timings', async () => {
    buildTweet(`
      <button role="button" data-testid="tweet-text-show-more-link" type="button"><span>Show more</span></button>
    `);
    await runScrollWorker({ waitTimeoutMs: 50 });

    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    const msg = sendMessage.mock.calls[0][0] as ScrollBatchItemResultMessage;
    expect(msg.action).toBe('SCROLL_BATCH_ITEM_RESULT');
    expect(msg.success).toBe(true);
    expect(msg.url).toBe('https://x.com/alice/status/222#xclipper=batch');
    expect(msg.doc?.body.type).toBe('tweet');
    expect(msg.timings).toEqual({
      waitMs: expect.any(Number),
      extractMs: expect.any(Number),
    });
    // Must not request RESOLVE_FULL_TEXT in Scroll worker mode.
    expect(
      sendMessage.mock.calls.some(([m]) => (m as { action?: string }).action === 'RESOLVE_FULL_TEXT')
    ).toBe(false);
  });

  it('reports interstitial walls immediately without calling window.stop()', async () => {
    setLocation('/alice/status/222');
    document.body.innerHTML = `<div id="react-root"><div>Something went wrong. Try reloading.</div></div>`;

    await runScrollWorker({ waitTimeoutMs: 50 });

    expect(stopSpy).not.toHaveBeenCalled();
    expect(sendMessage).toHaveBeenCalledWith({
      action: 'SCROLL_BATCH_ITEM_RESULT',
      url: 'https://x.com/alice/status/222#xclipper=batch',
      success: false,
      interstitial: expect.any(String),
    });
  });

  it('reports a timeout error when no article or interstitial appears', async () => {
    setLocation('/alice/status/222');
    document.body.innerHTML = `<div id="react-root"></div>`;

    await runScrollWorker({ waitTimeoutMs: 50 });

    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith({
      action: 'SCROLL_BATCH_ITEM_RESULT',
      url: 'https://x.com/alice/status/222#xclipper=batch',
      success: false,
      error: 'Timed out waiting for tweet content',
    });
  });

  it('reports extraction failure when the page is not a status URL', async () => {
    buildTweet();
    setLocation('/home');

    await runScrollWorker({ waitTimeoutMs: 50 });

    expect(stopSpy).toHaveBeenCalledTimes(1);
    expect(sendMessage).toHaveBeenCalledWith({
      action: 'SCROLL_BATCH_ITEM_RESULT',
      url: 'https://x.com/home#xclipper=batch',
      success: false,
      error: expect.stringMatching(/^Not on an X\.com status page/),
    });
  });
});
