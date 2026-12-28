import { describe, it, expect, beforeEach } from 'vitest';
import {
  EXPORTED_LEDGER_KEY,
  INCOMPLETE_CAP,
  appendToLedger,
  countExported,
  filterScrollCatchUpUrls,
  loadAllExported,
  loadDateCursors,
  loadExported,
  loadIncomplete,
  loadResumeCursors,
  recordExported,
  resetHistory,
  resetSourceHistory,
  saveDateCursors,
  saveLedgers,
  saveResumeCursors,
} from '../src/shared/export-ledger';
import {
  DATE_CURSOR_KEY,
  INCOMPLETE_LEDGER_KEY,
  PROFILE_REPOSTS_CURSOR,
  RESUME_CURSOR_KEY,
} from '../src/shared/storage-keys';

let store: Record<string, unknown>;

beforeEach(() => {
  store = {};
  const chromeGlobal = (globalThis as unknown as { chrome: Record<string, Record<string, unknown>> }).chrome;
  chromeGlobal.storage.local = {
    get: async (key: string | string[]) => {
      const keys = Array.isArray(key) ? key : [key];
      const out: Record<string, unknown> = {};
      for (const k of keys) if (k in store) out[k] = structuredClone(store[k]);
      return out;
    },
    set: async (items: Record<string, unknown>) => void Object.assign(store, structuredClone(items)),
    remove: async (keys: string | string[]) => {
      for (const k of Array.isArray(keys) ? keys : [keys]) delete store[k];
    },
  };
});

describe('appendToLedger', () => {
  it('appends new ids, skips duplicates, and does not truncate past 5,000 items', () => {
    const one = appendToLedger([], '1');
    expect(one).toEqual(['1']);
    expect(appendToLedger(one, '1')).toBe(one);
    expect(appendToLedger(one, '2')).toEqual(['1', '2']);

    const large = Array.from({ length: 5500 }, (_, i) => String(i));
    const next = appendToLedger(large, 'newest');
    expect(next).toHaveLength(5501);
    expect(next[0]).toBe('0');
    expect(next[next.length - 1]).toBe('newest');
  });
});

describe('loadExported / loadAllExported / countExported / loadIncomplete', () => {
  it('returns empty lists and 0 count when nothing is stored', async () => {
    expect(await loadAllExported()).toEqual({ bookmarks: [], likes: [], profile: [] });
    expect(await loadExported('bookmarks')).toEqual([]);
    expect(await countExported('bookmarks')).toBe(0);
    expect(await loadIncomplete('bookmarks')).toEqual([]);
  });

  it('migrates a legacy flat string[] Export ledger into every archive source without triplicating legacy incomplete backlogs', async () => {
    store[EXPORTED_LEDGER_KEY] = ['1', 2, null, '3', '1'];
    store[INCOMPLETE_LEDGER_KEY] = [4, '5', '5'];
    expect(await loadExported('bookmarks')).toEqual(['1', '3']);
    expect(await loadExported('likes')).toEqual(['1', '3']);
    expect(await loadExported('profile')).toEqual(['1', '3']);
    expect(await countExported('likes')).toBe(2);
    expect(await loadIncomplete('bookmarks')).toEqual([]);
    expect(await loadIncomplete('likes')).toEqual([]);
    expect(await loadIncomplete('profile')).toEqual([]);
  });

  it('falls back safely on corrupt or non-object storage values', async () => {
    store[EXPORTED_LEDGER_KEY] = { 1: true, bookmarks: 'bad', likes: ['ok', 42] };
    store[INCOMPLETE_LEDGER_KEY] = 'corrupt';
    expect(await loadExported('bookmarks')).toEqual([]);
    expect(await loadExported('likes')).toEqual(['ok']);
    expect(await loadExported('profile')).toEqual([]);
    expect(await loadIncomplete('bookmarks')).toEqual([]);
  });
});

describe('recordExported', () => {
  it('appends the id only to the targeted source and preserves other sources', async () => {
    store[EXPORTED_LEDGER_KEY] = { bookmarks: ['1'], likes: ['9'], profile: [] };
    await recordExported('bookmarks', '2');
    await recordExported('bookmarks', '2');
    await recordExported('likes', '2');
    expect(store[EXPORTED_LEDGER_KEY]).toEqual({
      bookmarks: ['1', '2'],
      likes: ['9', '2'],
      profile: [],
    });
  });

  it('migrates legacy flat storage on write while preserving seeded IDs for other sources', async () => {
    store[EXPORTED_LEDGER_KEY] = ['legacy-1', 'legacy-1', 99];
    await recordExported('bookmarks', 'new-1');
    expect(store[EXPORTED_LEDGER_KEY]).toEqual({
      bookmarks: ['legacy-1', 'new-1'],
      likes: ['legacy-1'],
      profile: ['legacy-1'],
    });
  });
});

describe('saveLedgers', () => {
  it('writes only the active source without disturbing other sources', async () => {
    store[EXPORTED_LEDGER_KEY] = { bookmarks: ['b0'], likes: ['l0'], profile: ['p0'] };
    store[INCOMPLETE_LEDGER_KEY] = { bookmarks: [], likes: ['l-inc'], profile: ['p-inc'] };

    await saveLedgers('bookmarks', ['b0', 'b1', 'b1'], ['b-inc']);
    expect(store[EXPORTED_LEDGER_KEY]).toEqual({
      bookmarks: ['b0', 'b1'],
      likes: ['l0'],
      profile: ['p0'],
    });
    expect(store[INCOMPLETE_LEDGER_KEY]).toEqual({
      bookmarks: ['b-inc'],
      likes: ['l-inc'],
      profile: ['p-inc'],
    });
  });

  it('stores more than 5,000 exported IDs uncapped while still capping incomplete backlog', async () => {
    const exported = Array.from({ length: 6200 }, (_, i) => String(i));
    const incomplete = Array.from({ length: INCOMPLETE_CAP + 5 }, (_, i) => String(i));
    await saveLedgers('bookmarks', exported, incomplete);
    const savedExported = (store[EXPORTED_LEDGER_KEY] as Record<string, string[]>).bookmarks;
    const savedIncomplete = (store[INCOMPLETE_LEDGER_KEY] as Record<string, string[]>).bookmarks;
    expect(savedExported).toHaveLength(6200);
    expect(savedExported[0]).toBe('0');
    expect(savedExported[6199]).toBe('6199');
    expect(savedIncomplete).toEqual(incomplete.slice(5));
  });
});

describe('loadResumeCursors / saveResumeCursors', () => {
  it('returns no cursors when nothing is stored', async () => {
    expect(await loadResumeCursors()).toEqual({});
  });

  it('reads back the cursors it saved', async () => {
    await saveResumeCursors({ bookmarks: 'c1', likes: 'c2' });
    expect(await loadResumeCursors()).toEqual({ bookmarks: 'c1', likes: 'c2' });
  });

  it('drops resume cursors that are not strings', async () => {
    store[RESUME_CURSOR_KEY] = { bookmarks: 'c1', likes: 2, profile: null };
    expect(await loadResumeCursors()).toEqual({ bookmarks: 'c1' });
  });

  it('ignores a stored value that is not an object', async () => {
    store[RESUME_CURSOR_KEY] = ['c1'];
    expect(await loadResumeCursors()).toEqual({});
  });
});

describe('loadDateCursors / saveDateCursors', () => {
  const scan = { cursor: 'c1', from: '2026-01-01', to: '2026-02-01' };

  it('returns no cursors when nothing is stored', async () => {
    expect(await loadDateCursors()).toEqual({});
  });

  it('reads back the cursors it saved', async () => {
    await saveDateCursors({ bookmarks: scan });
    expect(await loadDateCursors()).toEqual({ bookmarks: scan });
  });

  it('drops date cursors with the wrong shape', async () => {
    store[DATE_CURSOR_KEY] = {
      bookmarks: scan,
      likes: 'c2',
      profile: { cursor: 'c3', from: 1, to: '' },
    };
    expect(await loadDateCursors()).toEqual({ bookmarks: scan });
  });

  it('ignores a stored value that is not an object', async () => {
    store[DATE_CURSOR_KEY] = [scan];
    expect(await loadDateCursors()).toEqual({});
  });
});

describe('resetSourceHistory vs resetHistory', () => {
  const dateScan = (c: string) => ({ cursor: c, from: '2026-01-01', to: '2026-02-01' });

  it('resetSourceHistory clears only the targeted source (bookmarks) and preserves others', async () => {
    store = {
      [EXPORTED_LEDGER_KEY]: { bookmarks: ['b1'], likes: ['l1'], profile: ['p1'] },
      [INCOMPLETE_LEDGER_KEY]: { bookmarks: ['bi1'], likes: ['li1'], profile: ['pi1'] },
      [RESUME_CURSOR_KEY]: { bookmarks: 'cb', likes: 'cl', profile: 'cp', [PROFILE_REPOSTS_CURSOR]: 'cr' },
      [DATE_CURSOR_KEY]: {
        bookmarks: dateScan('db'),
        likes: dateScan('dl'),
        profile: dateScan('dp'),
        [PROFILE_REPOSTS_CURSOR]: dateScan('dr'),
      },
      other: 'kept',
    };

    await resetSourceHistory('bookmarks');
    expect(store).toEqual({
      [EXPORTED_LEDGER_KEY]: { bookmarks: [], likes: ['l1'], profile: ['p1'] },
      [INCOMPLETE_LEDGER_KEY]: { bookmarks: [], likes: ['li1'], profile: ['pi1'] },
      [RESUME_CURSOR_KEY]: { likes: 'cl', profile: 'cp', [PROFILE_REPOSTS_CURSOR]: 'cr' },
      [DATE_CURSOR_KEY]: {
        likes: dateScan('dl'),
        profile: dateScan('dp'),
        [PROFILE_REPOSTS_CURSOR]: dateScan('dr'),
      },
      other: 'kept',
    });
  });

  it('resetSourceHistory(profile) also clears profileReposts cursors without touching bookmarks or likes', async () => {
    store = {
      [EXPORTED_LEDGER_KEY]: { bookmarks: ['b1'], likes: ['l1'], profile: ['p1'] },
      [INCOMPLETE_LEDGER_KEY]: { bookmarks: ['bi1'], likes: ['li1'], profile: ['pi1'] },
      [RESUME_CURSOR_KEY]: { bookmarks: 'cb', likes: 'cl', profile: 'cp', [PROFILE_REPOSTS_CURSOR]: 'cr' },
      [DATE_CURSOR_KEY]: {
        bookmarks: dateScan('db'),
        likes: dateScan('dl'),
        profile: dateScan('dp'),
        [PROFILE_REPOSTS_CURSOR]: dateScan('dr'),
      },
    };

    await resetSourceHistory('profile');
    expect(store).toEqual({
      [EXPORTED_LEDGER_KEY]: { bookmarks: ['b1'], likes: ['l1'], profile: [] },
      [INCOMPLETE_LEDGER_KEY]: { bookmarks: ['bi1'], likes: ['li1'], profile: [] },
      [RESUME_CURSOR_KEY]: { bookmarks: 'cb', likes: 'cl' },
      [DATE_CURSOR_KEY]: { bookmarks: dateScan('db'), likes: dateScan('dl') },
    });
  });

  it('resetHistory removes all ledgers and cursors across all sources for Settings', async () => {
    store = {
      [EXPORTED_LEDGER_KEY]: { bookmarks: ['1'], likes: ['2'], profile: ['3'] },
      [INCOMPLETE_LEDGER_KEY]: { bookmarks: ['4'], likes: [], profile: [] },
      [RESUME_CURSOR_KEY]: { bookmarks: 'c', profile: 'p', [PROFILE_REPOSTS_CURSOR]: 'r' },
      [DATE_CURSOR_KEY]: { bookmarks: dateScan('c') },
      other: 'kept',
    };
    await resetHistory();
    expect(store).toEqual({ other: 'kept' });
  });
});

describe('filterScrollCatchUpUrls', () => {
  const u = (id: string) => `https://x.com/user/status/${id}`;

  it('walks in top-to-bottom encounter order and stops at the first ledgered status ID', () => {
    const urls = [u('10'), u('9'), u('8'), u('7'), u('6')];
    // 8 is in the ledger; 7 and 6 are older and un-ledgered, so Catch-up must stop before 8.
    expect(filterScrollCatchUpUrls(urls, new Set(['8']))).toEqual([u('10'), u('9')]);
  });

  it('returns empty when the very first harvested post is already ledgered', () => {
    expect(filterScrollCatchUpUrls([u('10'), u('9')], new Set(['10']))).toEqual([]);
  });

  it('skips IDs already queued in a running job without stopping, then stops at the first prior ledgered ID', () => {
    // 10 finished mid-run (so it is in both queued and exportedIds), 9 is queued,
    // 8 is newly scrolled, 7 is from a prior run, 6 is older than 7.
    const urls = [u('10'), u('9'), u('8'), u('7'), u('6')];
    expect(filterScrollCatchUpUrls(urls, new Set(['10', '7']), new Set(['10', '9']))).toEqual([u('8')]);
  });
});
