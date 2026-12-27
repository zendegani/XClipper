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

export const INCOMPLETE_LEDGER_KEY = 'xclipper_fast_incomplete';
export const RESUME_CURSOR_KEY = 'xclipper_fast_resume';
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
