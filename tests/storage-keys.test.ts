import { describe, expect, it } from 'vitest';
import {
  BATCH_ENGINE_KEY,
  LEGACY_AUTO_FAST_FLAG_KEY,
  LEGACY_GRAPHQL_FLAG_KEY,
  PRINT_STORAGE_PREFIX,
  isLedgerSource,
  resolvePerSourceIdLists,
  resolveStoredBatchEngine,
  resolveStoredExportLedger,
} from '../src/shared/storage-keys';

describe('isLedgerSource', () => {
  it('accepts only bookmarks, likes, and profile', () => {
    expect(isLedgerSource('bookmarks')).toBe(true);
    expect(isLedgerSource('likes')).toBe(true);
    expect(isLedgerSource('profile')).toBe(true);
    expect(isLedgerSource('timeline')).toBe(false);
    expect(isLedgerSource('selection')).toBe(false);
    expect(isLedgerSource(undefined)).toBe(false);
    expect(isLedgerSource(null)).toBe(false);
  });
});

describe('resolveStoredExportLedger', () => {
  it('returns empty per-source lists when nothing or corrupt data is stored', () => {
    const empty = { bookmarks: [], likes: [], profile: [] };
    expect(resolveStoredExportLedger(undefined)).toEqual(empty);
    expect(resolveStoredExportLedger(null)).toEqual(empty);
    expect(resolveStoredExportLedger('corrupt')).toEqual(empty);
    expect(resolveStoredExportLedger(42)).toEqual(empty);
    expect(resolveStoredExportLedger({ unknown: ['1'], bookmarks: 'not-an-array' })).toEqual(empty);
  });

  it('migrates a legacy flat string[] by sanitizing non-strings, deduplicating, and seeding every source', () => {
    const migrated = resolveStoredExportLedger(['1', 2, null, '3', '1', undefined, '2']);
    expect(migrated).toEqual({
      bookmarks: ['1', '3', '2'],
      likes: ['1', '3', '2'],
      profile: ['1', '3', '2'],
    });
    // Each source gets its own array instance so mutations stay isolated.
    migrated.bookmarks.push('99');
    expect(migrated.likes).toEqual(['1', '3', '2']);
    expect(migrated.profile).toEqual(['1', '3', '2']);
  });

  it('reads per-source object storage, sanitizes non-strings, deduplicates, and preserves >5,000 IDs uncapped', () => {
    const large = Array.from({ length: 6500 }, (_, i) => String(i + 1));
    const resolved = resolveStoredExportLedger({
      bookmarks: [...large, '1', 999, null],
      likes: ['a', 'b', 'a'],
      profile: 'corrupt',
    });
    expect(resolved.bookmarks).toHaveLength(6500);
    expect(resolved.bookmarks[0]).toBe('1');
    expect(resolved.bookmarks[6499]).toBe('6500');
    expect(resolved.likes).toEqual(['a', 'b']);
    expect(resolved.profile).toEqual([]);
  });
});

describe('resolvePerSourceIdLists', () => {
  it('reads per-source maps safely and does not triplicate untagged legacy flat arrays across sources', () => {
    expect(resolvePerSourceIdLists(['inc-1', 42, 'inc-1', 'inc-2'])).toEqual({
      bookmarks: [],
      likes: [],
      profile: [],
    });
    expect(resolvePerSourceIdLists({ bookmarks: ['b1', 'b1', 99], likes: null, profile: ['p1'] })).toEqual({
      bookmarks: ['b1'],
      likes: [],
      profile: ['p1'],
    });
    expect(resolvePerSourceIdLists(false)).toEqual({ bookmarks: [], likes: [], profile: [] });
  });
});

describe('resolveStoredBatchEngine', () => {
  it('supports current values, legacy engine strings, and legacy boolean flags', () => {
    expect(resolveStoredBatchEngine({ [BATCH_ENGINE_KEY]: 'autoFull' })).toBe('autoFull');
    expect(resolveStoredBatchEngine({ [BATCH_ENGINE_KEY]: 'manual' })).toBe('scroll');
    expect(resolveStoredBatchEngine({ [BATCH_ENGINE_KEY]: 'auto' })).toBe('autoFull');
    expect(resolveStoredBatchEngine({ [BATCH_ENGINE_KEY]: 'super' })).toBe('autoFast');
    expect(resolveStoredBatchEngine({ [LEGACY_GRAPHQL_FLAG_KEY]: true })).toBe('autoFull');
    expect(
      resolveStoredBatchEngine({ [LEGACY_GRAPHQL_FLAG_KEY]: true, [LEGACY_AUTO_FAST_FLAG_KEY]: true })
    ).toBe('autoFast');
    expect(resolveStoredBatchEngine({})).toBe('scroll');
  });
});

describe('PRINT_STORAGE_PREFIX', () => {
  it('preserves the compatibility session-storage prefix', () => {
    expect(PRINT_STORAGE_PREFIX).toBe('xclipper_print_');
  });
});
