# XClipper

XClipper exports X posts, threads, and articles. These terms distinguish what a user exports, where it comes from, and how a batch acquires it.

## Language

**Export mode**:
Single or Batch: export one post (with its thread or article when applicable), or many posts in one run.
_Avoid_: Engine, fetch mode

**Batch engine**:
Scroll, Auto Full, or Auto Fast: the user's choice of how a batch acquires posts and expands their content.
_Avoid_: Batch mode, fast mode

**Scroll**:
The default batch engine, exporting posts loaded by scrolling a source or chosen through Selection, with full threads and articles. It supports pause, resume, and stop.
_Avoid_: Manual, Standard, standard batch

**Auto Full**:
The optional batch engine that fetches a source feed automatically and expands full threads and articles.
_Avoid_: Auto, Fast Batch, auto extract

**Auto Fast**:
The optional batch engine that fetches a source feed automatically while skipping self-thread expansion for greater volume. Articles and replies to other authors are still expanded; fetched replies can include the author's follow-up posts.
_Avoid_: Super, Super Fast, root-only engine

**Source**:
The collection a batch exports: Bookmarks, Profile, Likes, Timeline, or Selection. Timeline and Selection use Scroll; the other sources support all three engines.
_Avoid_: Engine, export mode

**Fetch mode**:
**Catch-up**, **Backfill**, or Date range: how a batch traverses a Bookmarks, Likes, or Profile feed. Scroll offers Catch-up only; Date range finds posts published in a chosen window with its own continuation position.
_Avoid_: Engine, pagination mode, Recent, Resume

**Catch-up**:
The fetch mode that exports a source's posts from the newest down to the first post already in the **Export ledger**: everything new since the last run, and nothing older.
_Avoid_: Recent, sync, refresh

**Backfill**:
The fetch mode that continues through a source's older posts from where the previous Backfill stopped, run after run, until the source is exhausted.
_Avoid_: Resume, continue, full export

**Export ledger**:
The per-source record of every post a batch has exported, so **Catch-up** and **Backfill** never export a post twice from that source. Reset clears one source's ledger.
_Avoid_: History, dedup list, seen list

**Rate limit**:
X's cap on how many requests a session may make within a time window. Reaching it stops a batch to protect the user's own browsing; unfinished posts are fetched on the next run.
_Avoid_: Soft rate limit, soft block, throttle

**Files**:
One per post, One for all, or Both: how many files a batch writes. One per post writes a file for each post; One for all writes every post into one Compilation; Both writes the two. CSV always uses One for all.
_Avoid_: Output, Separate, Combined

**Compilation**:
The single file that One for all and Both write, holding every post in the batch (`x-compilation-<date>.<ext>`).
_Avoid_: Combined file, digest, merged file

**Delivery**:
Download, Copy, or Add to Obsidian: the last step of a single export, done by the popup or the page.
_Avoid_: Action, target, finish

**Preview**:
A post X shows cut short behind "Show more". Single export fills in its full text; a Preview it can't fill ends with a link to the post.
_Avoid_: Truncated post, stub

**Acquisition path**:
The way post content is obtained: DOM acquisition for Scroll and single exports, or GraphQL acquisition for Auto Full and Auto Fast.
_Avoid_: Engine (when referring to the two acquisition paths)

**Automatic single-post trigger**:
An inline action, context menu action, or URL marker that starts a single export without the popup's export button.
_Avoid_: Auto Full engine, Auto Full batch
