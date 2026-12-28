// Pure feed-merge and cursor planner for GraphQL batch (ADR 0003).
//
// Owns cursor resolution/advancement (Recent / Resume / Date range), merging
// Posts and Reposts newest-first, Date range filtering, repost unwrapping,
// ledger/incomplete filtering, and advancing a feed's frontier only after a
// page is fully consumed. No chrome.* APIs and no side effects.

import type { Document } from '../ast/types';
import type { FetchMode } from '../types/messages';
import type { DateCursors, ResumeCursors } from '../shared/export-ledger';
import {
  isRepost,
  jsonToAst,
  repliesToAnotherAuthor,
  repostOriginal,
  tweetCreatedAtMs,
} from '../graphql/json-to-ast';
import type { FeedPage } from './x-graphql-client';

import { PROFILE_REPOSTS_CURSOR } from '../shared/storage-keys';

// Not a user-facing source. Backfill and Date range keep a second frontier for
// the profile Reposts tab so a later run does not re-read reposts already
// passed (#110). Re-exported here from storage-keys.ts for callers.
export { PROFILE_REPOSTS_CURSOR };

export interface DateWindow {
  from: string;
  to: string;
}

export interface SavedCursors {
  resume: ResumeCursors;
  date: DateCursors;
}

export type CursorUpdate =
  | { kind: 'resume'; cursors: ResumeCursors }
  | { kind: 'dateRange'; cursors: DateCursors };

// Starting cursor for one feed stream. Recent always starts at the top; Resume
// uses the saved backfill frontier; Date range uses its own window-tagged
// cursor so changing the window restarts from the top (#83).
export function resolveStartCursor(
  fetchMode: FetchMode,
  cursorKey: string,
  saved: SavedCursors,
  dateWindow: DateWindow
): string | null {
  if (fetchMode === 'resume') return saved.resume[cursorKey] ?? null;
  if (fetchMode === 'dateRange') {
    const entry = saved.date[cursorKey];
    if (entry && entry.from === dateWindow.from && entry.to === dateWindow.to) {
      return entry.cursor;
    }
  }
  return null;
}

// Compute the cursor map to persist at the end of a run, or null when nothing
// should be saved (Recent mode, or cancelled — a cancelled run may have
// paginated past items it never wrote).
export function planNextCursors(
  fetchMode: FetchMode,
  frontiers: Readonly<Record<string, string | null>>,
  saved: SavedCursors,
  dateWindow: DateWindow,
  cancelled: boolean
): CursorUpdate | null {
  if (cancelled || fetchMode === 'recent') return null;
  if (fetchMode === 'resume') {
    const cursors: ResumeCursors = { ...saved.resume };
    for (const [key, frontier] of Object.entries(frontiers)) {
      if (frontier) cursors[key] = frontier;
    }
    return { kind: 'resume', cursors };
  }
  const cursors: DateCursors = { ...saved.date };
  for (const [key, frontier] of Object.entries(frontiers)) {
    if (frontier) {
      cursors[key] = { cursor: frontier, from: dateWindow.from, to: dateWindow.to };
    }
  }
  return { kind: 'dateRange', cursors };
}

export interface CollectedItem {
  doc: Document;
  needsExpand: boolean;
  // True when the item is complete and eligible for the export ledger; false
  // means it must be quarantined and retried on a later run.
  complete: boolean;
  // The id the FEED presented for this item — what next run's dedup check
  // uses. Expansion can replace doc.metadata.tweetId with a different
  // canonical id (edited tweets), so we ledger both (ADR 0003 #14).
  feedId: string;
}

// How a feed treats repost wrappers: Bookmarks/Likes keep them as-is ('keep'),
// Profile without Include reposts drops them ('skip'), and Profile with
// Include reposts unwraps each row to the original post ('unwrap').
export type RepostMode = 'keep' | 'skip' | 'unwrap';

export interface FeedFilterConfig {
  repostMode: RepostMode;
  // Lowercased profile owner handle, when filtering a profile source.
  handle?: string;
  fromMs: number;
  toMs: number;
  expandThreads: boolean;
  exportedIds: ReadonlySet<string>;
  incompleteIds: ReadonlySet<string>;
  // Catch-up ('recent') stop rule: terminate each stream immediately upon
  // encountering the first post whose feed ID is already in exportedIds.
  stopOnExported?: boolean;
}

type ParseEntryResult =
  | { kind: 'take'; item: CollectedItem; warning?: unknown }
  | { kind: 'skipped' }
  | { kind: 'drop'; error?: unknown };

function parseFeedEntry(raw: unknown, config: FeedFilterConfig): ParseEntryResult {
  const original = config.repostMode === 'unwrap' ? repostOriginal(raw) : null;
  // Only a profile run with Include reposts unwraps the row. Bookmarks and
  // Likes keep the wrapper they already saved. A repost with no original
  // post is skipped — the "RT @…" text is not the post.
  if (isRepost(raw) && (config.repostMode === 'skip' || (config.repostMode === 'unwrap' && !original))) {
    return { kind: 'drop' };
  }
  const payload = original ?? raw;
  let doc: Document;
  try {
    doc = jsonToAst(payload);
  } catch (error) {
    return { kind: 'drop', error };
  }
  if (!doc.metadata.tweetId) return { kind: 'drop' };

  // The file stays the original post. Record who reposted it, and dedup on
  // the repost event, so the author's own export of this post is still saved.
  let feedId = doc.metadata.tweetId;
  let warning: unknown;
  if (original) {
    try {
      const wrap = jsonToAst(raw);
      const who = wrap.metadata.author;
      if (who.handle || who.name) {
        doc.metadata.repost = { name: who.name, handle: who.handle, date: wrap.metadata.date };
      }
      if (wrap.metadata.tweetId) feedId = wrap.metadata.tweetId;
    } catch (err) {
      warning = err;
    }
  }
  if (config.repostMode === 'skip' && config.handle && doc.metadata.author.handle.toLowerCase() !== config.handle) {
    return { kind: 'drop' }; // rarely, a top-level post by someone other than the profile owner
  }
  const dateFiltered = config.fromMs !== -Infinity || config.toMs !== Infinity;
  if (dateFiltered) {
    // A repost joins the Date range by when this profile reposted it (#110).
    const d = tweetCreatedAtMs(raw);
    if (d === Number.NEGATIVE_INFINITY || d < config.fromMs || d > config.toMs) {
      return { kind: 'drop' };
    }
  }
  if (config.exportedIds.has(feedId)) return { kind: 'skipped' };
  if (config.incompleteIds.has(feedId)) return { kind: 'drop' }; // retried by id in expansion backlog

  // Auto Fast still fetches a reply to someone else: the posts it answers
  // only come with TweetDetail (issue #154).
  const needsExpand =
    doc.metadata.type === 'article' || config.expandThreads || repliesToAnotherAuthor(payload);
  return {
    kind: 'take',
    item: { doc, needsExpand, complete: !needsExpand, feedId },
    ...(warning === undefined ? {} : { warning }),
  };
}

export interface FeedMergeStreamSpec {
  key: string;
  startCursor: string | null;
}

export interface FeedMergePlanResult {
  items: CollectedItem[];
  skipped: number;
  frontiers: Record<string, string | null>;
  // True when every active stream reached the natural end of its feed with no
  // further cursor (not truncated by maxItems, Catch-up stop, maxPages, or error).
  exhausted: boolean;
}

export interface FeedStepResult {
  done: boolean;
  item?: CollectedItem;
  pageCompleted?: boolean;
  error?: unknown;
  warning?: unknown;
}

export interface FeedMergePlanner {
  readonly count: number;
  readonly skipped: number;
  readonly isFull: boolean;
  nextNeed(): string | null;
  pushPage(key: string, page: FeedPage | null, opts?: { error?: boolean }): void;
  step(): FeedStepResult;
  result(): FeedMergePlanResult;
}

interface StreamState {
  key: string;
  page: FeedPage | null;
  index: number;
  closed: boolean;
  reachedEnd: boolean;
  hasMoreCursor: boolean;
  frontier: string | null;
}

// Pure state machine that merges one or more GraphQL feeds newest-first
// (earlier streams in `streams` win timestamp ties), filters/maps each row,
// enforces Catch-up stop per stream when configured, tracks Backfill stream
// exhaustion, and advances a stream's frontier only after every row on a page
// is consumed.
export function createFeedMergePlanner(
  streams: readonly FeedMergeStreamSpec[],
  config: FeedFilterConfig & { maxItems: number }
): FeedMergePlanner {
  const states: StreamState[] = streams.map((s) => ({
    key: s.key,
    page: null,
    index: 0,
    closed: false,
    reachedEnd: false,
    hasMoreCursor: false,
    frontier: s.startCursor,
  }));
  const byKey = new Map(states.map((s) => [s.key, s]));
  const items: CollectedItem[] = [];
  let skipped = 0;

  const headOf = (s: StreamState): unknown | undefined =>
    s.page ? s.page.tweetResults[s.index] : undefined;

  return {
    get count() {
      return items.length;
    },
    get skipped() {
      return skipped;
    },
    get isFull() {
      return items.length >= config.maxItems;
    },
    nextNeed() {
      for (const s of states) {
        if (!s.closed && s.page === null) return s.key;
      }
      return null;
    },
    pushPage(key, page, opts) {
      const s = byKey.get(key);
      if (!s) return;
      if (page === null) {
        s.closed = true;
        s.page = null;
        s.index = 0;
        if (!opts?.error && !s.hasMoreCursor) {
          s.reachedEnd = true;
        }
        return;
      }
      if (page.tweetResults.length === 0) {
        if (page.cursor) {
          s.frontier = page.cursor;
          s.hasMoreCursor = true;
        } else {
          s.hasMoreCursor = false;
          s.closed = true;
          s.reachedEnd = true;
        }
        s.page = null;
        s.index = 0;
        return;
      }
      s.page = page;
      s.index = 0;
    },
    step() {
      if (items.length >= config.maxItems) return { done: true };
      let chosen: StreamState | null = null;
      let chosenMs = Number.NEGATIVE_INFINITY;
      for (const s of states) {
        const raw = headOf(s);
        if (raw === undefined) continue;
        const ms = tweetCreatedAtMs(raw);
        if (chosen === null || ms > chosenMs) {
          chosen = s;
          chosenMs = ms;
        }
      }
      if (!chosen || !chosen.page) return { done: true };

      const page = chosen.page;
      const raw = page.tweetResults[chosen.index++];
      const parsed = parseFeedEntry(raw, config);

      // Catch-up stop rule: terminate ONLY this stream on its first already-
      // exported entry, discarding the remainder of its page and preventing
      // further page fetches while letting sibling streams finish independently.
      if (parsed.kind === 'skipped' && config.stopOnExported) {
        skipped++;
        chosen.page = null;
        chosen.index = 0;
        chosen.closed = true;
        return { done: false, pageCompleted: false };
      }

      let pageCompleted = false;
      if (chosen.index >= page.tweetResults.length) {
        if (page.cursor) {
          chosen.frontier = page.cursor;
          chosen.hasMoreCursor = true;
        } else {
          chosen.hasMoreCursor = false;
          chosen.closed = true;
          chosen.reachedEnd = true;
        }
        chosen.page = null;
        chosen.index = 0;
        pageCompleted = true;
      }

      if (parsed.kind === 'take') {
        items.push(parsed.item);
        return { done: false, item: parsed.item, pageCompleted, warning: parsed.warning };
      }
      if (parsed.kind === 'skipped') {
        skipped++;
        return { done: false, pageCompleted };
      }
      return { done: false, pageCompleted, error: parsed.error };
    },
    result() {
      const frontiers: Record<string, string | null> = {};
      for (const s of states) frontiers[s.key] = s.frontier;
      const exhausted = states.length > 0 && states.every((s) => s.reachedEnd);
      return { items, skipped, frontiers, exhausted };
    },
  };
}

export interface CollectFeedHooks {
  isCancelled?: () => boolean;
  onItem?: (item: CollectedItem) => void;
  onPageCompleted?: (done: number, skipped: number) => void;
  onFeedError?: (key: string, err: unknown) => void;
  onEntryError?: (err: unknown) => void;
  onWarning?: (err: unknown) => void;
}

// Drive a FeedMergePlanner against live or fake AsyncIterable<FeedPage> feeds.
export async function collectFeedPages(
  planner: FeedMergePlanner,
  feeds: Record<string, AsyncIterable<FeedPage>>,
  hooks: CollectFeedHooks = {}
): Promise<FeedMergePlanResult> {
  const iters = new Map<string, AsyncIterator<FeedPage>>(
    Object.entries(feeds).map(([k, iterable]) => [k, iterable[Symbol.asyncIterator]()])
  );
  while (!hooks.isCancelled?.() && !planner.isFull) {
    let need = planner.nextNeed();
    while (need !== null) {
      if (hooks.isCancelled?.()) return planner.result();
      const iter = iters.get(need);
      if (!iter) {
        planner.pushPage(need, null);
      } else {
        try {
          const next = await iter.next();
          planner.pushPage(need, next.done ? null : next.value);
        } catch (err) {
          hooks.onFeedError?.(need, err);
          planner.pushPage(need, null, { error: true });
        }
      }
      need = planner.nextNeed();
    }
    if (hooks.isCancelled?.()) break;
    const outcome = planner.step();
    if (outcome.error) hooks.onEntryError?.(outcome.error);
    if (outcome.warning) hooks.onWarning?.(outcome.warning);
    if (outcome.item) hooks.onItem?.(outcome.item);
    if (outcome.pageCompleted) hooks.onPageCompleted?.(planner.count, planner.skipped);
    if (outcome.done) break;
  }
  return planner.result();
}
