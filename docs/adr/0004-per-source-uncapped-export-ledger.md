# ADR 0004 — Per-source, uncapped Export ledger

- Status: **Accepted — ledger & engines implemented (Settings global reset UI pending under #233)**
- Date: 2026-12-28
- Deciders: @zendegani
- Relates to: ADR 0002 (Batch export), ADR 0003 (Fast Batch GraphQL)

The **Export ledger** becomes one ledger per source (Bookmarks, Likes, Profile) with no size cap, and Reset clears a single source. It was one global list capped at 5,000 ids. Batch is being reframed around **Catch-up** (newest down to the first already-exported post) and **Backfill** (older posts until the source is exhausted). Both depend on the ledger never forgetting: with the cap, an archive above ~2,500–5,000 posts (a post can take two ids, ADR 0003 #14) silently re-exports its oldest posts, and Catch-up's stop rule could not trust the ledger. Even 50,000 ids is about 1 MB, well within extension storage.

## Considered Options

- **Keep one global ledger, raise or remove the cap.** Rejected: Reset could only clear everything, so resetting Likes would make the next Bookmarks Catch-up re-export the whole archive.
- **Per-source ledger (chosen).** Trade-off accepted: a post that is both bookmarked and liked is exported once per source. Each source is its own archive.

## Consequences

- The ledger's persisted storage format changes (`xclipper_batch_exported` in `src/shared/export-ledger.ts`), so this needs a migration isolated in `src/shared/storage-keys.ts`. Existing global ids should seed every source's ledger, so no user gets a full re-export after upgrading.
- "Reset everything" moves to settings; the Batch view's Reset applies to the current source only.
