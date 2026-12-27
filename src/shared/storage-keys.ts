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

// Auto Full/Auto Fast only: ids written as partial (rate-limited) stubs — un-ledgered so
// a re-run retries them, and expanded FIRST next run so a stable feed order
// can't starve the same tail forever (issue #81).
export const INCOMPLETE_LEDGER_KEY = 'xclipper_fast_incomplete';

// Auto Full/Auto Fast only: per-source cursor for Resume fetch mode — where the last
// Resume run left off, so the next continues instead of re-scanning the feed
// from the top (issue #83). Shape { [source]: cursor }. Cleared by Reset history.
export const RESUME_CURSOR_KEY = 'xclipper_fast_resume';

// Auto Full/Auto Fast only: Date-range mode's OWN continuation cursor, kept separate from
// RESUME_CURSOR_KEY so a date-range crawl never disturbs a Resume backfill's
// position (issue #83). Scoped to the window it was scanning ({cursor,from,to});
// a different window starts over. Shape { [source]: {cursor,from,to} }.
export const DATE_CURSOR_KEY = 'xclipper_fast_date';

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
