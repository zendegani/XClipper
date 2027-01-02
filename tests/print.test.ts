// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRINT_STORAGE_PREFIX } from '../src/shared/storage-keys';
import { runPrintPage } from '../src/print/print';

type ChromeGlobal = {
  chrome: {
    storage: {
      local: Record<string, unknown>;
      session?: {
        get: ReturnType<typeof vi.fn>;
        remove: ReturnType<typeof vi.fn>;
      };
      onChanged: { addListener: (fn: unknown) => void };
    };
  };
};

const chromeGlobal = (globalThis as unknown as ChromeGlobal).chrome;

describe('runPrintPage()', () => {
  let sessionStore: Record<string, unknown>;
  let sessionGet: ReturnType<typeof vi.fn>;
  let sessionRemove: ReturnType<typeof vi.fn>;
  let printSpy: ReturnType<typeof vi.fn>;
  let closeSpy: ReturnType<typeof vi.fn>;
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    sessionStore = {};
    sessionGet = vi.fn(async (key: string) => ({ [key]: sessionStore[key] }));
    sessionRemove = vi.fn(async (key: string) => {
      delete sessionStore[key];
    });
    chromeGlobal.storage.session = {
      get: sessionGet,
      remove: sessionRemove,
    };

    document.title = 'XClipper — print preview';
    document.body.innerHTML = '';
    window.history.replaceState({}, '', '/print.html');

    printSpy = vi.fn();
    closeSpy = vi.fn();
    window.print = printSpy;
    window.close = closeSpy;
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    logSpy.mockRestore();
    delete chromeGlobal.storage.session;
    document.body.removeAttribute('data-xclipper-print');
  });

  it('shows an error when the key query parameter is missing', async () => {
    await runPrintPage();

    expect(document.body.textContent).toContain('missing required data');
    expect(sessionGet).not.toHaveBeenCalled();
    expect(printSpy).not.toHaveBeenCalled();
  });

  it('shows an expired error when no payload exists in session storage', async () => {
    window.history.replaceState({}, '', '/print.html?key=abc-123');

    await runPrintPage();

    expect(sessionGet).toHaveBeenCalledWith(`${PRINT_STORAGE_PREFIX}abc-123`);
    expect(document.body.textContent).toContain('has expired');
    expect(printSpy).not.toHaveBeenCalled();
  });

  it('hydrates a valid payload, strips non-http images, prints, cleans storage, and closes on afterprint', async () => {
    const key = 'valid-key-1';
    const storageKey = `${PRINT_STORAGE_PREFIX}${key}`;
    sessionStore[storageKey] = {
      html:
        '<article><h1>Post</h1>' +
        '<img id="good" src="https://pbs.twimg.com/media/ok.jpg">' +
        '<img id="empty" src="">' +
        '<img id="data" src="data:image/png;base64,AAAA">' +
        '<img id="proto" src="javascript:alert(1)">' +
        '</article>',
      filenameBase: 'alice-12345',
    };
    window.history.replaceState({}, '', `/print.html?key=${key}`);

    const run = runPrintPage();
    await vi.waitFor(() => expect(document.querySelector('#good')).not.toBeNull());

    // Non-http(s) images are stripped before waiting so they don't stall print().
    expect(document.querySelector('#empty')).toBeNull();
    expect(document.querySelector('#data')).toBeNull();
    expect(document.querySelector('#proto')).toBeNull();

    // Settle the surviving https image so waitForImages completes.
    document.querySelector('#good')!.dispatchEvent(new Event('load'));
    await run;

    expect(document.title).toBe('alice-12345');
    expect(sessionRemove).toHaveBeenCalledWith(storageKey);
    expect(printSpy).toHaveBeenCalledTimes(1);
    expect(closeSpy).not.toHaveBeenCalled();

    window.dispatchEvent(new Event('afterprint'));
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });

  it('displays an escaped error when reading session storage fails', async () => {
    window.history.replaceState({}, '', '/print.html?key=boom');
    sessionGet.mockRejectedValueOnce(new Error('<storage failed>'));

    await runPrintPage();

    expect(document.body.textContent).toContain('<storage failed>');
    expect(document.body.innerHTML).toContain('&lt;storage failed&gt;');
    expect(printSpy).not.toHaveBeenCalled();
  });

  it('auto-runs when loaded inside print.html', async () => {
    const html = readFileSync(resolve('src/print/print.html'), 'utf8');
    document.documentElement.innerHTML = html;
    const key = 'auto-run-key';
    const storageKey = `${PRINT_STORAGE_PREFIX}${key}`;
    sessionStore[storageKey] = {
      html: '<article>auto</article>',
      filenameBase: 'auto-1',
    };
    window.history.replaceState({}, '', `/print.html?key=${key}`);

    vi.resetModules();
    await import('../src/print/print');

    await vi.waitFor(() => expect(printSpy).toHaveBeenCalledTimes(1));
    expect(document.title).toBe('auto-1');
    expect(sessionRemove).toHaveBeenCalledWith(storageKey);
  });
});
