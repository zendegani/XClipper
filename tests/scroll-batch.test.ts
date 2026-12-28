import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Document } from '../src/ast/types';
import { planBatch } from '../src/background/batch-sink';
import { EXPORTED_LEDGER_KEY } from '../src/shared/export-ledger';
import { REVIEW_KEY } from '../src/shared/review-prompt';
import { DEFAULT_SETTINGS, type Settings } from '../src/shared/settings';

// The Scroll orchestrator with chrome mocked down to the downloads it starts:
// the worker tab reports each post's AST, and the background writes its files.

let settings: Settings;

vi.mock('../src/shared/settings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/shared/settings')>();
  return { ...actual, loadSettings: async () => ({ ...settings }) };
});
vi.mock('../src/background/resolve-video', () => ({ resolveVideoUrls: async () => new Map() }));

const alarmListeners: ((alarm: { name: string }) => void)[] = [];
let downloads: { filename: string; url: string }[] = [];
let session: Record<string, unknown> = {};
let local: Record<string, unknown> = {};

function storageArea(get: () => Record<string, unknown>) {
  return {
    get: (keys: string | string[], cb?: (out: Record<string, unknown>) => void) => {
      const out: Record<string, unknown> = {};
      for (const k of Array.isArray(keys) ? keys : [keys]) if (k in get()) out[k] = structuredClone(get()[k]);
      cb?.(out);
      return Promise.resolve(out);
    },
    set: async (items: Record<string, unknown>) => void Object.assign(get(), structuredClone(items)),
    remove: async (keys: string | string[]) => {
      for (const k of Array.isArray(keys) ? keys : [keys]) delete get()[k];
    },
  };
}

const chromeGlobal = (globalThis as unknown as { chrome: Record<string, unknown> }).chrome;
Object.assign(chromeGlobal, {
  storage: {
    ...(chromeGlobal.storage as object),
    local: storageArea(() => local),
    session: storageArea(() => session),
  },
  alarms: {
    create: () => {},
    clear: async () => true,
    onAlarm: { addListener: (fn: (alarm: { name: string }) => void) => alarmListeners.push(fn) },
  },
  tabs: { update: async () => ({}), get: async () => ({ id: 7 }), remove: async () => {}, onRemoved: { addListener: () => {} } },
  windows: { create: async () => ({ id: 1, tabs: [{ id: 7 }] }), remove: async () => {} },
  downloads: {
    download: (opts: { filename: string; url: string }, cb: (id: number) => void) => {
      downloads.push(opts);
      cb(downloads.length);
      queueMicrotask(() => changeListeners.forEach((l) => l({ id: downloads.length, state: { current: 'complete' } })));
    },
    onChanged: {
      addListener: (fn: ChangeListener) => changeListeners.add(fn),
      removeListener: (fn: ChangeListener) => changeListeners.delete(fn),
    },
  },
});
type ChangeListener = (delta: { id: number; state: { current: string } }) => void;
const changeListeners = new Set<ChangeListener>();

const { scrollBatchRoutes, initScrollBatch, startScrollBatch, appendScrollBatch } = await import(
  '../src/background/scroll-batch'
);
const { dispatch } = await import('../src/background/router');
initScrollBatch();

function post(id: string, text: string): Document {
  const author = { name: 'Jane', handle: 'jane' };
  const date = '2026-01-02T10:00:00.000Z';
  return {
    version: 1,
    metadata: { type: 'tweet', sourceUrl: `https://x.com/jane/status/${id}`, tweetId: id, author, date },
    body: { type: 'tweet', author, date, tweetId: id, text: [{ type: 'text', value: text }], media: [] },
  };
}

// What the worker tab sends once it has extracted a post: the AST, nothing else.
async function workerReports(doc: Document): Promise<void> {
  const msg = { action: 'SCROLL_BATCH_ITEM_RESULT', url: doc.metadata.sourceUrl, success: true, doc };
  dispatch(scrollBatchRoutes, msg, { tab: { id: 7 }, url: doc.metadata.sourceUrl }, () => {});
  await vi.advanceTimersByTimeAsync(2_000);
  for (const l of alarmListeners) l({ name: 'xclipper-batch-watchdog' });
  await vi.advanceTimersByTimeAsync(0);
}

const fileNames = (): string[] => downloads.map((d) => d.filename.split('/').pop() ?? '');
const text = (name: string): string => {
  const d = downloads.find((x) => x.filename.endsWith('/' + name));
  return d ? decodeURIComponent(d.url.slice(d.url.indexOf(',') + 1)) : '';
};

// Chrome's service worker has no URL.createObjectURL, so files go out as the
// data: URLs that text() decodes (Firefox's blob: path is in firefox-compat).
const createObjectURL = URL.createObjectURL;

beforeEach(() => {
  // @ts-expect-error -- absent in a Chrome MV3 service worker
  URL.createObjectURL = undefined;
  vi.useFakeTimers();
  settings = { ...DEFAULT_SETTINGS, filenameTemplate: '{id}' };
  downloads = [];
  session = {};
  local = {};
});

afterEach(() => {
  URL.createObjectURL = createObjectURL;
  vi.useRealTimers();
});

describe('Scroll batch', () => {
  it('writes each post from the AST the worker tab sends', async () => {
    const a = post('1', 'first post');
    await startScrollBatch([a.metadata.sourceUrl], 'selection');
    await workerReports(a);

    expect(fileNames()).toContain('1.md');
    expect(text('1.md')).toContain('first post');
  });

  it('keeps the settings from the start of the job when they change mid-run', async () => {
    const a = post('1', 'first');
    const b = post('2', 'second');
    await startScrollBatch([a.metadata.sourceUrl, b.metadata.sourceUrl], 'selection');
    await workerReports(a);
    settings = { ...settings, filenameTemplate: '{handle}-{id}', obsidianFriendly: true };
    await workerReports(b);

    expect(fileNames().filter((n) => n.endsWith('.md'))).toEqual(['1.md', '2.md']);
    expect(text('2.md')).not.toContain('tags:');
  });

  it('records a post it cannot render as failed right away, not after the timeout', async () => {
    const a = post('1', 'first');
    await startScrollBatch([a.metadata.sourceUrl], 'selection');
    const broken = { ...a, metadata: { ...a.metadata, author: undefined } } as unknown as Document;
    await workerReports(broken);

    const job = session['xclipper_batch_job'] as { status: string; failures: { error: string }[] };
    expect(job.status).toBe('done');
    expect(job.failures).toHaveLength(1);
  });

  it('exposes xclipperScrollBatch and deprecates xclipperStartBatch with a warning', async () => {
    const g = globalThis as Record<string, unknown>;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const a = post('1', 'via new helper');
    const b = post('2', 'via legacy alias');

    const first = await (g.xclipperScrollBatch as (urls: string[]) => Promise<{ success: boolean }>)(
      [a.metadata.sourceUrl]
    );
    expect(first.success).toBe(true);
    expect(warn).not.toHaveBeenCalled();
    await workerReports(a);

    const second = await (g.xclipperStartBatch as (urls: string[]) => Promise<{ success: boolean }>)(
      [b.metadata.sourceUrl]
    );
    expect(second.success).toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('xclipperStartBatch'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('xclipperScrollBatch'));
    await workerReports(b);
    warn.mockRestore();
  });

  it('reopens a run from stored items after a service-worker restart and dedupes colliding filenames', async () => {
    const a = post('1', 'before restart');
    const b = post('2', 'after restart');
    const plan = planBatch({ ...DEFAULT_SETTINGS, filenameTemplate: '{handle}', batchZip: true }, 'md', 'both');

    // Simulate state left in chrome.storage.session by an earlier worker instance.
    session['xclipper_batch_job'] = {
      id: 'batch-restarted-sw',
      status: 'running',
      urls: [a.metadata.sourceUrl, b.metadata.sourceUrl],
      nextIndex: 1,
      folder: 'saved/xclipper-batch-20260102-100000',
      plan,
      workerTabId: 7,
      workerWindowId: 1,
      awaitingResult: true,
      deadline: Date.now() + 90_000,
      completed: 1,
      failures: [],
      consecutiveFailures: 0,
    };
    session['xclipper_batch_doc_0'] = { url: a.metadata.sourceUrl, filename: 'jane.md', doc: a };

    await workerReports(b);

    const manifestRaw = text('data.json');
    expect(manifestRaw).not.toBe('');
    const manifest = JSON.parse(manifestRaw) as { items: { filename: string }[]; completed: number };
    expect(manifest.completed).toBe(2);
    expect(manifest.items.map((i) => i.filename)).toEqual(['jane.md', 'jane-2.md']);

    const compilation = downloads.find((d) => d.filename.includes('x-compilation-'));
    expect(compilation).toBeDefined();
    const compilationText = decodeURIComponent(compilation!.url.slice(compilation!.url.indexOf(',') + 1));
    expect(compilationText).toContain('before restart');
    expect(compilationText).toContain('after restart');

    const zipDownload = downloads.find((d) => d.filename.endsWith('.zip'));
    expect(zipDownload).toBeDefined();
    const zipText = new TextDecoder().decode(
      Uint8Array.from(atob(zipDownload!.url.slice(zipDownload!.url.indexOf(',') + 1)), (c) => c.charCodeAt(0))
    );
    expect(zipText).toContain('jane.md');
    expect(zipText).toContain('jane-2.md');

    expect(session['xclipper_batch_doc_0']).toBeUndefined();
    expect(session['xclipper_batch_doc_1']).toBeUndefined();
    expect((local[REVIEW_KEY] as { count: number } | undefined)?.count).toBe(1);
  });

  it('writes a zip-mode post loose once without zip duplication when session storage hits quota', async () => {
    settings = { ...DEFAULT_SETTINGS, filenameTemplate: '{id}', batchZip: true };
    const a = post('1', 'fits in session');
    const b = post('2', 'exceeds quota');
    await startScrollBatch([a.metadata.sourceUrl, b.metadata.sourceUrl], 'selection');
    await workerReports(a);

    const sessionArea = (chromeGlobal.storage as { session: { set: (items: Record<string, unknown>) => Promise<void> } }).session;
    const origSet = sessionArea.set;
    sessionArea.set = async (items: Record<string, unknown>) => {
      if ('xclipper_batch_doc_1' in items) throw new Error('QUOTA_BYTES exceeded');
      return origSet(items);
    };
    try {
      await workerReports(b);
    } finally {
      sessionArea.set = origSet;
    }

    expect(fileNames()).toContain('2.md');
    expect(fileNames()).not.toContain('1.md');
    const zipDownload = downloads.find((d) => d.filename.endsWith('.zip'));
    expect(zipDownload).toBeDefined();
    const zipText = new TextDecoder().decode(
      Uint8Array.from(atob(zipDownload!.url.slice(zipDownload!.url.indexOf(',') + 1)), (c) => c.charCodeAt(0))
    );
    expect(zipText).toContain('1.md');
    expect(zipText).not.toContain('2.md');
  });

  it('stops at the first ledgered post in encounter order for archive sources and writes only to that source ledger', async () => {
    const p10 = post('10', 'newest');
    const p9 = post('9', 'second newest');
    const p8 = post('8', 'already exported');
    const p7 = post('7', 'older unexported');
    local[EXPORTED_LEDGER_KEY] = { bookmarks: ['8'], likes: ['10'], profile: [] };

    const started = await startScrollBatch(
      [p10, p9, p8, p7].map((p) => p.metadata.sourceUrl),
      'bookmarks'
    );
    expect(started).toEqual({ success: true, total: 2 });

    await workerReports(p10);
    await workerReports(p9);

    expect(fileNames().filter((n) => n.endsWith('.md'))).toEqual(['10.md', '9.md']);
    expect(local[EXPORTED_LEDGER_KEY]).toEqual({
      bookmarks: ['8', '10', '9'],
      likes: ['10'],
      profile: [],
    });

    // Top item already in bookmarks ledger → stops immediately with 0 fresh items.
    const blocked = await startScrollBatch(
      [p10, p7].map((p) => p.metadata.sourceUrl),
      'bookmarks'
    );
    expect(blocked.success).toBe(false);

    // Same post 9 is NOT in likes ledger → likes tracks independently.
    const likesStarted = await startScrollBatch([p9.metadata.sourceUrl], 'likes');
    expect(likesStarted).toEqual({ success: true, total: 1 });
    await workerReports(p9);
    expect(local[EXPORTED_LEDGER_KEY]).toEqual({
      bookmarks: ['8', '10', '9'],
      likes: ['10', '9'],
      profile: [],
    });
  });

  it('applies Catch-up stop on appendScrollBatch while walking past items already completed by the running job', async () => {
    const p10 = post('10', 'top');
    const p9 = post('9', 'second');
    const p8 = post('8', 'newly scrolled');
    const p7 = post('7', 'prior ledger boundary');
    const p6 = post('6', 'older than boundary');
    local[EXPORTED_LEDGER_KEY] = { bookmarks: ['7'], likes: [], profile: [] };

    const started = await startScrollBatch([p10.metadata.sourceUrl, p9.metadata.sourceUrl], 'bookmarks');
    expect(started).toEqual({ success: true, total: 2 });
    // Complete p10 so it enters both the running queue and the bookmarks ledger.
    await workerReports(p10);

    const appended = await appendScrollBatch([p10, p9, p8, p7, p6].map((p) => p.metadata.sourceUrl));
    expect(appended).toEqual({ success: true, total: 3 });

    const job = session['xclipper_batch_job'] as { urls: string[] };
    expect(job.urls).toEqual([p10.metadata.sourceUrl, p9.metadata.sourceUrl, p8.metadata.sourceUrl]);
  });

  it('keeps Timeline and Selection as one-off exports that never truncate against or write archive ledgers', async () => {
    const p1 = post('1', 'in all archive ledgers');
    const p2 = post('2', 'also exported');
    const initialLedger = { bookmarks: ['1'], likes: ['1'], profile: ['1'] };
    local[EXPORTED_LEDGER_KEY] = structuredClone(initialLedger);

    const timelineStart = await startScrollBatch(
      [p1.metadata.sourceUrl, p2.metadata.sourceUrl],
      'timeline'
    );
    expect(timelineStart).toEqual({ success: true, total: 2 });
    await workerReports(p1);
    await workerReports(p2);
    expect(local[EXPORTED_LEDGER_KEY]).toEqual(initialLedger);

    const selectionStart = await startScrollBatch(
      [p1.metadata.sourceUrl, p2.metadata.sourceUrl],
      'selection'
    );
    expect(selectionStart).toEqual({ success: true, total: 2 });
    await workerReports(p1);
    await workerReports(p2);
    expect(local[EXPORTED_LEDGER_KEY]).toEqual(initialLedger);
  });
});
