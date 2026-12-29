import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { Routes } from '../src/background/router';

// Imports background.ts for its route table only: listen() is captured, and
// the batch engines are not started.

let routes: Routes = {};

vi.mock('../src/background/router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/background/router')>();
  return {
    ...actual,
    listen: (table: Routes) => {
      routes = table;
    },
  };
});
vi.mock('../src/background/scroll-batch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/background/scroll-batch')>();
  return { ...actual, initScrollBatch: () => {} };
});
vi.mock('../src/background/graphql-batch', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/background/graphql-batch')>();
  return { ...actual, initGraphqlBatch: () => {} };
});
vi.mock('../src/background/single-zip', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/background/single-zip')>();
  return { ...actual, buildSingleZipEntries: vi.fn(actual.buildSingleZipEntries) };
});

const runtime = (globalThis as unknown as { chrome: { runtime: Record<string, unknown> } }).chrome
  .runtime;
runtime.onInstalled = { addListener: () => {} };
runtime.onStartup = { addListener: () => {} };

await import('../src/background/background');
const { dispatch } = await import('../src/background/router');
const { buildSingleZipEntries } = await import('../src/background/single-zip');

describe('background message routes', () => {
  // A change to this table changes who may do what. Review it as a security
  // change.
  it('gives each action its trust rule', () => {
    const trust = Object.fromEntries(Object.entries(routes).map(([a, r]) => [a, r.trust]));
    expect(trust).toEqual({
      XCLIPPER_CTX_URL: ['x-content'],
      RESOLVE_VIDEO_URLS: ['extension-page', 'x-content'],
      RESOLVE_FULL_TEXT: ['x-content'],
      FULL_TEXT_RESULT: ['x-content'],
      PDF_PRINT_REQUEST: ['x-content'],
      DOWNLOAD_MD: ['x-content', 'extension-page'],
      SCROLL_BATCH_START: ['extension-page', 'x-content'],
      SCROLL_BATCH_APPEND: ['extension-page', 'x-content'],
      SCROLL_BATCH_CONTROL: ['extension-page'],
      SCROLL_BATCH_STATUS: ['extension-page'],
      SCROLL_BATCH_ITEM_RESULT: ['x-content'],
      GRAPHQL_BATCH_START: ['extension-page'],
      GRAPHQL_BATCH_STATUS: ['extension-page'],
      GRAPHQL_BATCH_CANCEL: ['extension-page'],
      GRAPHQL_BATCH_DISMISS_NOTICE: ['extension-page'],
      GRAPHQL_BATCH_READY: ['extension-page'],
    });
  });

  it('rejects PDF_PRINT_REQUEST from a page that is not x.com', () => {
    const respond = vi.fn();
    const sender = { id: 'test-extension', url: 'https://example.com/' } as chrome.runtime.MessageSender;
    const msg = { action: 'PDF_PRINT_REQUEST', html: '<p>x</p>', filenameBase: 'x' };
    expect(dispatch(routes, msg, sender, respond)).toBe(false);
    expect(respond).not.toHaveBeenCalled();
  });

  it('sends the error when a zip download fails', async () => {
    vi.mocked(buildSingleZipEntries).mockRejectedValueOnce(new Error('zip failed'));
    const logError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const respond = vi.fn();
    const sender = {
      id: 'test-extension',
      url: 'chrome-extension://test-extension/popup.html',
    } as chrome.runtime.MessageSender;
    const msg = { action: 'DOWNLOAD_MD', content: '# x', filename: 'x.md', zip: true };
    expect(dispatch(routes, msg, sender, respond)).toBe(true);
    await vi.waitFor(() =>
      expect(respond).toHaveBeenCalledWith({ success: false, error: 'zip failed' })
    );
    logError.mockRestore();
  });

  // A listener outside the router would skip the trust check.
  it('has no onMessage listener in the background other than the router', () => {
    const dir = 'src/background';
    const listeners = readdirSync(dir).filter((f) =>
      readFileSync(`${dir}/${f}`, 'utf8').includes('onMessage.addListener')
    );
    expect(listeners).toEqual(['router.ts']);
  });
});
