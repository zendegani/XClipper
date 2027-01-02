// Persisted chrome.storage.local keys whose on-disk names predate the
// Scroll / Auto Full / Auto Fast rename. Keeping the literal strings here
// isolates legacy names to one module while preserving existing users'
// history, continuation cursors, and preferences.

import type { BatchEngine } from '../types/messages';

export const BATCH_ENGINE_KEY = 'batchMode';
export const LEGACY_GRAPHQL_FLAG_KEY = 'fastBatchMode';
export const LEGACY_AUTO_FAST_FLAG_KEY = 'fastSuperMode';
export const FETCH_MODE_KEY = 'fastPaginateMode';
export const FETCH_DATE_FROM_KEY = 'fastDateFrom';
export const FETCH_DATE_TO_KEY = 'fastDateTo';

// Status ids already exported, stored per archive source with no truncation cap
// (ADR 0004). Legacy builds stored a flat string[] under the same key;
// resolveStoredExportLedger migrates it on read.
export const EXPORTED_LEDGER_KEY = 'xclipper_batch_exported';

// Auto Full/Auto Fast only: ids written as partial (rate-limited) stubs — un-ledgered so
// a re-run retries them, and expanded FIRST next run so a stable feed order
// can't starve the same tail forever (issue #81). Stored per archive source.
export const INCOMPLETE_LEDGER_KEY = 'xclipper_fast_incomplete';

// Auto Full/Auto Fast only: per-source cursor for Backfill ('resume') fetch mode —
// where the last Backfill run left off, so the next continues instead of re-scanning
// the feed from the top (issue #83). Shape { [source]: cursor }. Cleared by Reset.
export const RESUME_CURSOR_KEY = 'xclipper_fast_resume';

// Auto Full/Auto Fast only: Date-range mode's OWN continuation cursor, kept separate from
// RESUME_CURSOR_KEY so a date-range crawl never disturbs a Backfill's
// position (issue #83). Scoped to the window it was scanning ({cursor,from,to});
// a different window starts over. Shape { [source]: {cursor,from,to} }.
export const DATE_CURSOR_KEY = 'xclipper_fast_date';

// Secondary cursor key for the profile Reposts tab so Backfill and Date range
// track reposts independently of own posts (#110), and resetting Profile clears
// both cursors.
export const PROFILE_REPOSTS_CURSOR = 'profileReposts';

// Session-storage prefix for PDF print payloads handed from the background
// service worker to print.html?key=<uuid>.
export const PRINT_STORAGE_PREFIX = 'xclipper_print_';

export type LedgerSource = 'bookmarks' | 'likes' | 'profile';
export type PerSourceExportLedger = Record<LedgerSource, string[]>;

export function isLedgerSource(value: unknown): value is LedgerSource {
  return value === 'bookmarks' || value === 'likes' || value === 'profile';
}

export function sanitizeUniqueIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const v of raw) {
    if (typeof v !== 'string' || seen.has(v)) continue;
    seen.add(v);
    ids.push(v);
  }
  return ids;
}

// Reads a per-source `{ bookmarks, likes, profile }` ID map, sanitizing
// non-strings and deduplicating. Non-object and array values fall back safely
// to empty lists (so untagged legacy flat incomplete backlogs are never
// triplicated across unrelated sources).
export function resolvePerSourceIdLists(raw: unknown): Record<LedgerSource, string[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { bookmarks: [], likes: [], profile: [] };
  }
  const obj = raw as Record<string, unknown>;
  return {
    bookmarks: sanitizeUniqueIds(obj.bookmarks),
    likes: sanitizeUniqueIds(obj.likes),
    profile: sanitizeUniqueIds(obj.profile),
  };
}

// Read-time migration (ADR 0004): converts a legacy flat string[] Export ledger
// by sanitizing non-string values, deduplicating IDs, and seeding every archive
// source so upgrading users never re-export. Corrupt/non-object values fall back
// safely to empty per-source lists. No truncation cap is applied.
export function resolveStoredExportLedger(raw: unknown): PerSourceExportLedger {
  if (Array.isArray(raw)) {
    const seeded = sanitizeUniqueIds(raw);
    return {
      bookmarks: [...seeded],
      likes: [...seeded],
      profile: [...seeded],
    };
  }
  return resolvePerSourceIdLists(raw);
}

const LEGACY_ENGINE_VALUES: Record<string, BatchEngine> = {
  manual: 'scroll',
  auto: 'autoFull',
  super: 'autoFast',
};

// Read-time migration: accepts current BatchEngine values, converts legacy
// stored engine strings ('manual' | 'auto' | 'super'), and still migrates the
// older two-flag booleans (fastBatchMode / fastSuperMode).
export function resolveStoredBatchEngine(res: Record<string, unknown>): BatchEngine {
  const saved = res[BATCH_ENGINE_KEY];
  if (saved === 'scroll' || saved === 'autoFull' || saved === 'autoFast') return saved;
  if (typeof saved === 'string' && Object.hasOwn(LEGACY_ENGINE_VALUES, saved)) {
    return LEGACY_ENGINE_VALUES[saved];
  }
  if (res[LEGACY_GRAPHQL_FLAG_KEY] === true) {
    return res[LEGACY_AUTO_FAST_FLAG_KEY] === true ? 'autoFast' : 'autoFull';
  }
  return 'scroll';
}
