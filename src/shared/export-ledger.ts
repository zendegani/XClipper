// The Export ledger: per-source record of posts past batch runs already
// exported, persisted in chrome.storage.local with no truncation cap (ADR 0004).
// All three batch engines read and write only the active archive source
// (bookmarks | likes | profile), and the popup reads it for per-source counts
// and Catch-up previews. No chrome.* at import time, so the popup can import it.

import {
  DATE_CURSOR_KEY,
  EXPORTED_LEDGER_KEY,
  INCOMPLETE_LEDGER_KEY,
  LEDGER_SOURCES,
  PROFILE_REPOSTS_CURSOR,
  RESUME_CURSOR_KEY,
  isLedgerSource,
  resolveStoredExportLedger,
  resolveStoredIncompleteLedger,
  type LedgerSource,
  type PerSourceExportLedger,
} from './storage-keys';
import { statusIdOf } from './x-routes';

export {
  EXPORTED_LEDGER_KEY,
  LEDGER_SOURCES,
  isLedgerSource,
  type LedgerSource,
  type PerSourceExportLedger,
};

// The incomplete ledger drains as items complete, so this cap only guards
// against a pathological run of rate limits growing one source's backlog
// unbounded. The Export ledger itself has NO cap (ADR 0004).
export const INCOMPLETE_CAP = 2000;

export function appendToLedger(ledger: string[], id: string): string[] {
  if (ledger.includes(id)) return ledger;
  return [...ledger, id];
}

// Shared Scroll Catch-up helper (used by both Scroll queue creation/append and
// the popup new-item preview): walks harvested URLs in top-to-bottom encounter
// order and stops immediately at the first status ID already in the active
// source's Export ledger. IDs in `skipIds` (e.g., already queued in a running
// job) are skipped without tripping the stop rule so appending can walk past
// items that the running job itself already completed and ledgered.
export function filterScrollCatchUpUrls(
  urls: readonly string[],
  exportedIds: ReadonlySet<string>,
  skipIds?: ReadonlySet<string>
): string[] {
  const fresh: string[] = [];
  for (const url of urls) {
    const id = statusIdOf(url);
    if (id) {
      if (skipIds?.has(id)) continue;
      if (exportedIds.has(id)) break;
    }
    fresh.push(url);
  }
  return fresh;
}

function dedupeStrings(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (typeof id !== 'string' || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

export async function loadAllExported(): Promise<PerSourceExportLedger> {
  const raw = (await chrome.storage.local.get(EXPORTED_LEDGER_KEY))[EXPORTED_LEDGER_KEY];
  return resolveStoredExportLedger(raw);
}

export async function loadExported(source: LedgerSource): Promise<string[]> {
  return (await loadAllExported())[source];
}

export async function countExported(source: LedgerSource): Promise<number> {
  return (await loadExported(source)).length;
}

export async function loadAllIncomplete(): Promise<PerSourceExportLedger> {
  const raw = (await chrome.storage.local.get(INCOMPLETE_LEDGER_KEY))[INCOMPLETE_LEDGER_KEY];
  return resolveStoredIncompleteLedger(raw);
}

export async function loadIncomplete(source: LedgerSource): Promise<string[]> {
  return (await loadAllIncomplete())[source];
}

// Scroll batch: one post at a time, so read-append-write per post for the active
// archive source without disturbing other sources.
export async function recordExported(source: LedgerSource, id: string): Promise<void> {
  const all = await loadAllExported();
  const next = appendToLedger(all[source], id);
  await chrome.storage.local.set({
    [EXPORTED_LEDGER_KEY]: { ...all, [source]: next },
  });
}

// Auto Full/Auto Fast: holds the active source's lists in memory for the run
// and saves them whole without disturbing other sources.
export async function saveLedgers(
  source: LedgerSource,
  exported: string[],
  incomplete: string[]
): Promise<void> {
  const [allExported, allIncomplete] = await Promise.all([loadAllExported(), loadAllIncomplete()]);
  const dedupedIncomplete = dedupeStrings(incomplete);
  await chrome.storage.local.set({
    [EXPORTED_LEDGER_KEY]: { ...allExported, [source]: dedupeStrings(exported) },
    [INCOMPLETE_LEDGER_KEY]: {
      ...allIncomplete,
      [source]: dedupedIncomplete.slice(-INCOMPLETE_CAP),
    },
  });
}

// Keyed by Auto Full/Auto Fast source ('bookmarks' | 'profile' | 'likes', plus
// 'profileReposts'). Plain string keys keep this shared module decoupled from
// src/background/.
export type ResumeCursors = Partial<Record<string, string>>;
type DateCursor = { cursor: string; from: string; to: string };
export type DateCursors = Partial<Record<string, DateCursor>>;

// Storage holds whatever an older build or a manual edit left there, so keep
// only the entries with the right shape.
async function loadCursors<T>(key: string, keep: (v: unknown) => v is T): Promise<Record<string, T>> {
  const raw = (await chrome.storage.local.get(key))[key];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).filter((e): e is [string, T] => keep(e[1])));
}

const isString = (v: unknown): v is string => typeof v === 'string';

const isDateCursor = (v: unknown): v is DateCursor =>
  !!v &&
  typeof v === 'object' &&
  isString((v as DateCursor).cursor) &&
  isString((v as DateCursor).from) &&
  isString((v as DateCursor).to);

export function loadResumeCursors(): Promise<ResumeCursors> {
  return loadCursors(RESUME_CURSOR_KEY, isString);
}

export async function saveResumeCursors(cursors: ResumeCursors): Promise<void> {
  await chrome.storage.local.set({ [RESUME_CURSOR_KEY]: cursors });
}

export function loadDateCursors(): Promise<DateCursors> {
  return loadCursors(DATE_CURSOR_KEY, isDateCursor);
}

export async function saveDateCursors(cursors: DateCursors): Promise<void> {
  await chrome.storage.local.set({ [DATE_CURSOR_KEY]: cursors });
}

// Per-source reset for Batch: clears only `source`'s exported IDs, incomplete
// backlog, and Backfill/Date range cursors (including the profile reposts
// cursor when resetting `profile`). Other sources stay intact.
export async function resetSourceHistory(source: LedgerSource): Promise<void> {
  const [allExported, allIncomplete, resume, date] = await Promise.all([
    loadAllExported(),
    loadAllIncomplete(),
    loadResumeCursors(),
    loadDateCursors(),
  ]);
  allExported[source] = [];
  allIncomplete[source] = [];
  delete resume[source];
  delete date[source];
  if (source === 'profile') {
    delete resume[PROFILE_REPOSTS_CURSOR];
    delete date[PROFILE_REPOSTS_CURSOR];
  }
  await chrome.storage.local.set({
    [EXPORTED_LEDGER_KEY]: allExported,
    [INCOMPLETE_LEDGER_KEY]: allIncomplete,
    [RESUME_CURSOR_KEY]: resume,
    [DATE_CURSOR_KEY]: date,
  });
}

// Global reset-all for Settings: clears every source's ledger, incomplete
// backlog, and continuation cursors.
export async function resetHistory(): Promise<void> {
  await chrome.storage.local.remove([
    EXPORTED_LEDGER_KEY,
    INCOMPLETE_LEDGER_KEY,
    RESUME_CURSOR_KEY,
    DATE_CURSOR_KEY,
  ]);
}
