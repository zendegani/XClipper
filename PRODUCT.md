# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Primary — Markdown & Obsidian note-takers:** People who read X daily and clip individual posts, threads, and long-form articles into a local Markdown or Obsidian knowledge base. They clip one item at a time on a daily basis, and periodically catch up on bookmarked or liked posts every few days.
- **Secondary — Researchers & archivists:** People backing up large X collections (Bookmarks, Likes, or Profiles — potentially thousands of posts) into local files for long-term archiving, research, or AI/RAG workflows. They perform an initial **Backfill** over multiple runs and then use **Catch-up** to keep the archive current.
- **Long tail — Casual exporters:** Readers who occasionally want a clean, selectable-text PDF or a clipboard copy of a single thread without configuring a full note-taking workflow.

## Product Purpose

XClipper is a free, source-available Chrome and Firefox Manifest V3 web clipper that exports X (`x.com`) posts, threads, and long-form articles into clean local files — **Single** exports one at a time, or **Batch** exports across Bookmarks, Likes, Profiles, Timeline, and hand-picked Selection — running 100% locally in the browser with no API key, no account, and no server.

Success means:
- Daily **Single** clips take minimal friction from the popup (or via the inline tweet button / right-click menu governed by popup settings) and produce ready-to-keep Markdown, Obsidian notes, or PDFs with no manual cleanup.
- **Batch** archiving cleanly separates **Catch-up** (grabbing only what is new since the last run) from **Backfill** (working through older history run after run) without duplicate exports or risking the user's X session.

## Positioning

- **Typed Content AST, not raw HTML→Markdown:** Posts, nested threads, quote tweets, polls, link cards, and full long-form Articles (headings, lists, code blocks) are parsed into a structured AST before rendering; `t.co` links are resolved, truncated **Previews** are expanded, and UI chrome/trackers are stripped.
- **Real PDFs, not screenshots:** PDF export uses the browser's native print engine, producing selectable text, clickable links, embedded images, and full Unicode/emoji.
- **Local media that survives link rot:** Images and videos/GIFs (including quoted posts) can be saved as real local files (`.mp4` for video) alongside Markdown or bundled into a `.zip`.
- **Session-native Batch at ~10× speed without API keys:** Optional **Auto Full** and **Auto Fast** engines use the user's logged-in X session via optional browser permissions (`webRequest` + `x.com` / `api.x.com`), while **Scroll** works with zero extra permissions.
- **100% local, zero tracking:** No backend, no accounts, no telemetry, no external servers (`PRIVACY.md`).

## Operating Context

- **Browser extension environments:** Chrome Manifest V3 (Chrome Web Store) and Firefox Manifest V3 (Firefox Add-ons), maintained at feature parity.
- **Entry points & control model:**
  - The **toolbar popup** is the primary entry point and settings control surface. Its settings also govern the inline button and right-click menu, so those triggers stay simple without needing separate configuration panels.
  - The **inline button** on X tweets/articles stays minimal and native to X's action bar.
  - The **right-click context menu** holds quick variants (e.g., copy just this tweet without its thread) without requiring the popup to open.
- **Popup mode routing (target behavior):** The popup can switch the user *into* **Batch** (e.g., on Bookmarks, Likes, or Profile pages, with that source selected) and always opens to progress while a batch is running, but never switches *out* of Batch onto Single when opening a tweet page (needed to initialize GraphQL session capture). Everywhere else opens the last mode used.
- **Obsidian integration:** Local desktop handoff via the clipboard and `obsidian://new` URI scheme (optional vault name configured in Settings).
- **Popup vs. Settings split (target behavior):** Only settings changed between exports — **Format**, **Save locally** (Off / Images / Media), and **Zip files** — stay on the main popup. Set-once options (engagement stats, metadata, Obsidian vault, filename templates, global reset) live behind the Settings gear.
- **Batch mental model (target behavior):** Users choose the **task** first (**Catch-up** or **Backfill** for Bookmarks, Likes, and Profile; one-off loaded/picked export for Timeline and Selection), with the **Batch engine** (**Scroll**, **Auto Full**, **Auto Fast**) remembered as a secondary choice. Auto engine setup (optional permission + opening one tweet per browser session) appears as a setup card only when a step is missing.

## Capabilities and Constraints

- **Format priority:** Markdown (with **Add to Obsidian** as a primary **Delivery**) comes first; PDF is clearly second; HTML, JSON, TXT, and CSV live under "More formats".
- **Canonical domain vocabulary:** Defined in `GLOSSARY.md` (`Export mode`, `Single`, `Batch`, `Batch engine`, `Scroll`, `Auto Full`, `Auto Fast`, `Source`, `Fetch mode`, `Catch-up`, `Backfill`, `Date range`, `Export ledger`, `Rate limit`, `Files`, `Compilation`, `Delivery`, `Preview`). Avoid retired terms (`Recent`, `Resume`, `Manual`, `Standard`, `Super`, `soft rate limit`).
- **Redesign scope:** Popup (Single and Batch), Settings view, and Batch progress/pause/stop UI are fully in scope. The inline button stays small and native to X; the right-click menu gets a wording check only; the PDF print template (`src/print/`) is out of scope because it is part of exported output.
- **Output & contract stability:** Exported Markdown, extractor scope, frontmatter fields, and host-scoped manifest permissions require explicit user discussion before changing (`AGENTS.md`, `PRIVACY.md`). Storage keys and migrations must preserve existing user data.
- **Planned behavior changes (accepted intent, pending spec & implementation):**
  1. **Catch-up** stops at the first post already in the **Export ledger** (including in **Scroll**).
  2. **Backfill** reports when a source is exhausted.
  3. **Export ledger** is stored per source with no 5,000-item cap, with per-source Reset in Batch and global Reset in Settings (ADR 0004; requires storage migration).
  4. **Catch-up** and **Backfill** apply only to Bookmarks, Likes, and Profile (Timeline and Selection remain one-off exports).
  5. Reaching X's **Rate limit** surfaces a clear status message explaining that the run stopped to protect the user's session, unfinished items will be fetched next run, and suggesting retrying later (roughly 15 minutes as guidance, not a guarantee).
- **Explicitly not now (deliberate non-goals with revisit triggers):**
  - No accounts, server, or cloud sync — core 100% local privacy commitment.
  - No in-extension export library or history browser.
  - No in-extension reading view.
  - No scheduled or automatic background archiving — *revisit trigger:* if automating workarounds for X's **Rate limit** across long backfills becomes worth the complexity.
- **Licensing:** PolyForm Noncommercial 1.0.0 (`LICENSE.md`) — free for noncommercial use; commercial license required to sell or build a paid product on it.

## Brand Commitments

- **Name:** XClipper (`homepage_url`: `https://x-clipper.vercel.app/`).
- **Logo & mark:** Keep the existing XClipper mark (`assets/xclipper-mark.svg`, `src/icons/icon-*.png`) and wordmark (`assets/xclipper-wordmark.svg`) — the tri-band clip that stays legible on both light and dark surfaces.
- **Store review prompt:** Keep the optional, dismissible review banner (`#review-banner` in `src/popup/popup.html`) that occasionally asks satisfied users for a Chrome Web Store / Firefox review.
- **Voice:** Clear, practical, honest about browser permissions and X's rate limits; no hype or fabricated claims.

## Evidence on Hand

- **Chrome Web Store recognition:** Featured badge (`assets/featured-badge.svg`) and 2,000+ users badge (`assets/users-badge.svg`) referenced in `README.md`.
- **Store & product visuals:** Product overview, feature mockups, and promo tiles in `assets/` and `store/promo/`.
- **Incumbent UI captures:** 6-locale popup and settings screenshots in `screenshots/` (`en`, `de`, `es`, `fr`, `ja`, `zh_CN`).
- **Governance & architecture docs:** `GLOSSARY.md`, `PRIVACY.md`, `LICENSE.md`, `docs/architecture.md`, `docs/ast-schema.md`, and `docs/adr/0001`–`0004`.
- **Absences (do not fabricate):** No customer testimonials, user quotes, named case studies, press mentions, or formal benchmark reports beyond the ~10× GraphQL vs. DOM speedup documented in ADR 0003.

## Product Principles

1. **Popup as the single control center:** Keep day-to-day choices minimal in the popup, push set-once configuration behind Settings, and let those choices govern inline and context-menu triggers without duplicating controls.
2. **Task before mechanism:** Lead with what the user came to do (**Single** clip, **Catch-up**, **Backfill**) rather than internal mechanics (engines, cursors, or session capture), revealing setup steps only when needed.
3. **Markdown & Obsidian first, without hiding PDF:** Keep the primary note-taking workflow fastest while preserving PDF as a clear secondary output and tucking niche formats out of the way.
4. **Local-first trust and session safety:** Never require accounts or external servers, ask for optional permissions only when an Auto engine needs them, and stop gracefully when X's **Rate limit** is reached.
5. **Respectful, compact international utility:** Design every label and state to fit cleanly in a browser extension popup across all 6 shipped locales (including longer German strings and CJK scripts) in both light and dark themes.

## Accessibility & Inclusion

- **Themes:** Must support both light and dark modes following OS/browser preference (`prefers-color-scheme`).
- **Motion:** Respect `prefers-reduced-motion: reduce`.
- **Internationalization:** Full parity across all 6 shipped locales (`en`, `de`, `es`, `fr`, `ja`, `zh_CN`); labels and controls must avoid truncation in longer languages (especially German) and wrap cleanly in Japanese and Chinese.
- **Formal accessibility standard:** No strict WCAG AA compliance target was set for this pass, though existing semantic landmarks and keyboard tab navigation should be preserved.
