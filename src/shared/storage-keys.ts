// Persisted chrome.storage.local keys whose on-disk names predate the
// Scroll / Auto Full / Auto Fast rename. Keeping the literal strings here
// isolates legacy names to one module while preserving existing users'
// history, continuation cursors, and preferences.

export const BATCH_ENGINE_KEY = 'batchMode';
export const LEGACY_GRAPHQL_FLAG_KEY = 'fastBatchMode';
export const LEGACY_AUTO_FAST_FLAG_KEY = 'fastSuperMode';
export const FETCH_MODE_KEY = 'fastPaginateMode';
export const FETCH_DATE_FROM_KEY = 'fastDateFrom';
export const FETCH_DATE_TO_KEY = 'fastDateTo';

export const INCOMPLETE_LEDGER_KEY = 'xclipper_fast_incomplete';
export const RESUME_CURSOR_KEY = 'xclipper_fast_resume';
export const DATE_CURSOR_KEY = 'xclipper_fast_date';
