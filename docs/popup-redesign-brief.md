# XClipper Popup Redesign — Shape Brief

- **Status:** Confirmed design brief (ready for `/to-spec` → `/to-tickets`)
- **Date:** 2026-12-28
- **Target surface:** `src/popup/popup.html` (plus `src/popup/popup.css`, `src/popup/*.ts`, and `src/_locales/*/messages.json`)
- **Visitor mode:** **Operate** (`416px` Chrome & Firefox Manifest V3 browser extension popup)
- **Visual direction:** **Archival Index Slip** (`model-pick`, concept-seed key `d57089b6`, comp-led build path)
- **Related documents:**
  - `PRODUCT.md` — product truth, target popup/Settings split, planned behavior changes, brand commitments
  - `GLOSSARY.md` — canonical domain vocabulary (and retired terms to purge)
  - `docs/adr/0004-per-source-uncapped-export-ledger.md` — per-source uncapped Export ledger & migration
  - Local (gitignored) authoritative visual references:
    - `.impeccable/shape/popup-prototype.html` — final approved interactive HTML prototype (Single Option D, Batch refined B2, Settings, Light/Dark, EN/DE/JA, all states)
    - `.impeccable/shape/approved-single.png` — approved Single view (Option D bottom-anchored concave-hug trio)
    - `.impeccable/shape/approved-batch-collapsed.jpg` — approved Batch view (collapsed `Options` summary bar)
    - `.impeccable/shape/approved-batch-expanded.png` — approved Batch view (expanded 2×2 `Options` grid + review banner)
    - `.impeccable/shape/approved-settings.png` — approved Settings view (unified switches, Export defaults + Obsidian co-located)
    - `.impeccable/critique/2026-12-28T15-19-12Z__src-popup-popup-html.md` — baseline heuristic critique
    - *(Earlier exploratory comps under `.impeccable/mocks/decision/` are superseded and must not override the final prototype above.)*

> **Note on `DESIGN.md`:** `DESIGN.md` is intentionally written at the end of the build from the shipped implementation (not pre-authored during shaping) so it documents actual shipped tokens, typography, and components rather than an unbuilt draft.

---

## 1. Job and Audience

- **Primary — Daily Markdown & Obsidian note-takers:** Clip individual posts, threads, and long-form articles mid-read into a local Markdown or Obsidian library, and periodically run **Catch-up** on Bookmarks or Likes.
- **Secondary — Researchers & archivists:** Archive large collections (Bookmarks, Likes, Profiles — up to tens of thousands of posts) across multi-run **Backfill** and **Date range** runs without duplicates or risking their X session.
- **Long tail — Casual exporters:** Copy a single thread or export a clean, selectable-text PDF without configuring a full note-taking workflow.

## 2. Outcome and Proof

- **Single success:** The user sees immediately whether the active X tab is ready to clip, adjusts `Save locally` or `Format` only when needed, and triggers `Download`, `Copy`, `Add to Obsidian`, or `Export .pdf` in one click with zero manual cleanup.
- **Batch success:** The user selects a **Source**, picks **Catch-up** or **Backfill** directly (never buried inside a collapsed drawer), trusts the per-source **Export ledger** not to duplicate exports or delete saved files, and recovers smoothly from setup steps or X's **Rate limit**.
- **Product-specific truth:** 100% local in-browser AST extraction, real native-print PDFs, local image/video archiving (`.mp4`), and session-native Auto Batch (~10× faster than Scroll) with no account, API key, or server.

## 3. Selected Direction — Archival Index Slip (Option D + Refined B2)

- **Visual authority:** Replaces the borrowed X/Twitter `#1d9bf0` bird-blue and `#15202b` dim-slate skin with a calm, permanent archival-library identity built around the existing tri-band XClipper clip mark (`assets/xclipper-mark.svg`) and wordmark.
- **Palette intent (Light & Dark via `prefers-color-scheme`):**
  - **Committed deep archival-blue header** (derived directly as a darker shade of the primary button's blue hue — never near-black):
    - Light: header `#1A3256`, recessed mode track `#122440`, header ink `#F6F8FB`, blue-tinted secondary header text/icons `#B6CAE6` (tinted from header hue, never neutral gray).
    - Dark: header `#152744`, recessed mode track `#0E1C33`, header ink `#F0F4FA`, blue-tinted secondary header text/icons `#9BB6DC`.
  - **Work surfaces & borders:**
    - Light: ground `#F6F7F5`, card/control surface `#FFFFFF`, subtle surface `#EFF2EE`, hairline border `#DCE0D9`, strong border `#C4CBC4`, primary ink `#172233`, secondary ink `#4E5D70`.
    - Dark: ground `#121823`, card/control surface `#192231`, subtle surface `#202B3D`, borders `rgba(203, 219, 242, 0.11)` / `0.19`, primary ink `#EEF2F8`, secondary ink `#A2B2C8`.
  - **Primary action & semantic tokens:**
    - Primary CTA fill: `#2B4C7E` (hover `#223E68`) in light mode; `#4B7BC7` (hover `#5B8AD6`) in dark mode, with `#FFFFFF` label.
    - Ready/Success: `#047857` (light) / `#34D399` (dark).
    - Warning / Rate limit / Paused: `#B45309` (light) / `#F59E0B` (dark).
    - Danger / Stop / Reset confirm: `#B91C1C` (light) / `#F87171` (dark).
    - Format icons only (no loud full-button colored outlines): Obsidian `#6D4AFF` (light) / `#A78BFA` (dark — fixes legacy hardcoded `#7c3aed` dark-mode contrast bug); PDF `#BE123C` (light) / `#FB7185` (dark).
- **Typography & browser surfaces:** Clean humanist/system UI sans paired with tabular monospace (`font-variant-numeric: tabular-nums`) for counts, ledger totals, file extensions, filename/tag previews, and version badges; `scrollbar-width: thin` (never `scrollbar-width: none`); one unified toggle switch component across the entire extension; no colored `border-left` stripes thicker than `1px`.
- **Signature move — Two-Line Catalog Index Readiness Strip:** Directly beneath the dark archival-blue header in both Single and Batch, showing live target or archive ledger status across two clean, non-colliding lines (see Section 5).
- **Structural thesis — Bottom-Anchored Action Dock:** The bottom footer is removed (moving `v2.x`, GitHub, store review/support, and Settings gear compactly into the header). Both **Single** and **Batch** follow one consistent vertical flow: **Header + Mode Switcher → Two-Line Readiness Strip → Controls → Bottom-Anchored Primary Action Dock**.

## 4. Scope and Boundaries

- **In scope:**
  - Main popup (**Single** and **Batch** views)
  - **Settings** view (`#view-settings`)
  - Live **Batch progress / pause / stop** card, **Auto setup** checklist, **pre-permission consent**, **download-flood guard**, and **Rate limit** recovery card
  - **Popup mode routing** and **Single active-tab readiness detection**
  - Full alignment of all 6 locales (`en`, `de`, `es`, `fr`, `ja`, `zh_CN`) to `GLOSSARY.md` and Chrome/Firefox MV3 store URL parity
- **Out of scope / untouched:**
  - Existing tri-band XClipper logo mark (`assets/xclipper-mark.svg`, `src/icons/icon-*.png`) and dismissible `#review-banner`
  - Inline tweet button (stays minimal and native to X's action bar) and right-click context menu (wording check only)
  - PDF print template (`src/print/`), exported Markdown format, AST schema (`src/ast/types.ts`), frontmatter fields, and host-scoped manifest permissions
- **Explicit anti-goals:**
  - No accounts, server, cloud sync, in-extension archive browser, reading view, or scheduled background runs
  - No hover-only critical warnings (500ms tooltips cannot hide Obsidian clipboard/no-local-images caveats, Reset scope, or Settings help)
  - No silent `chrome.tabs.reload()` on permission grant
  - No `SECTION_MAX_OPEN` auto-eviction in Settings

## 5. Layout, Topology, and Interaction Specification

### 5.1 Shared Deep Archival-Blue Header (Footer Removed)
- **Top row:** Left = tri-band XClipper mark + `XClipper` wordmark + subtle monospace version badge (`v2.x`, links to changelog). Right = compact icon buttons for GitHub, store review/support (browser-aware Chrome Web Store vs. Firefox Add-ons), and Settings gear (`#btn-settings`).
- **Second row:** Full-width `Single | Batch` segmented switcher in a recessed `#122440` / `#0E1C33` track with roving keyboard focus (`aria-selected`).
- **Footer:** Removed from the bottom edge so the primary action dock sits directly at the lowest position of the popup.

### 5.2 Single Export View (Option D — Bottom-Anchored Concave-Hug Trio)
1. **Two-Line Catalog Index Readiness Strip:**
   - **Line 1:** Semantic status dot + uppercase monospace status (`ACTIVE THREAD · READY`, `POST READY`, `ARTICLE READY`, or idle `WAITING FOR X POST`) on the left; tabular post/media count (`14 posts · 2 img`) on the right when clippable.
   - **Line 2:** Clippable subject summary (`@handle — opening text / article title`, truncated cleanly on one line) or calm guidance (`Open a tweet, thread, or article on x.com to clip.`) when not on a clippable page. Export buttons are cleanly disabled when not on a clippable page (no post-click URL error).
2. **Optional Review Banner slot:** When triggered, renders cleanly inside the body below the Readiness Strip without shifting the header or hiding the bottom dock.
3. **`Save locally` card:** Single horizontal row (`Save locally` + segmented `Off | Images | Media`) — the **only** setting remaining on Single. Selecting `Images + video` when optional media host permission is missing shows an inline pre-permission consent card before calling `chrome.permissions.request()`, and offers an explicit `Reload post` button afterward instead of silently reloading the active tab. Disabled/clarified when a non-Markdown format is active.
4. **Secondary Delivery row:** Equal two-column calm cards (`Export .pdf` with small crimson PDF icon; `Add to Obsidian` with small violet Obsidian icon — no loud colored borders). When a non-Markdown format (`.html`, `.json`, `.txt`, `.csv`) is selected in the bottom Format picker, display a concise inline note clarifying that `Add to Obsidian` always sends Markdown via clipboard.
5. **Bottom-Anchored Trio Dock (lowest element in Single):**
   - Hairline-separated dock holding the refined interlocking **`Copy | FORMAT .md ▾ | Download`** concave-hug trio:
     - **Left (`Copy`):** Crisp neutral secondary surface.
     - **Center (`FORMAT .md ▾`):** Compact, quieter auto-sized pill (`min-width` sized to content rather than a rigid `1fr` third) with clean background-colored concave moat carving the inner edges of `Copy` and `Download`. Opens an upward popover listing `.md`, `.html`, `.json`, `.txt`, `.csv` with one-line descriptions (closes on outside click or `Escape`; viewport-safe positioning with zero right-edge clipping).
     - **Right (`Download`):** Solid filled primary archival-blue CTA (`#2B4C7E` / `#4B7BC7`, white text) given flexible column priority (`minmax(126px, 1.32fr)` or equivalent) so German `"Herunterladen"` and Japanese `"ダウンロード"` never collide with borders or overflow.

### 5.3 Batch Export View (Refined B2 — Task-First + Collapsible 2×2 Options)
1. **Two-Line Catalog Index Readiness Strip (locale-proof, no horizontal wrap collision):**
   - **Line 1:** Full-width single-line status dot + `<Source> · <State>` (e.g., `Bookmarks · Catch-up`, `Bookmarks · Rate limit`, `Bookmarks · Running`, `Timeline · Scroll`) using concise status labels so German/Japanese never wrap across two lines.
   - **Line 2:** Tabular ledger/page count on the left (`412 archived` / `412 archiviert` / `24 loaded on page`) and quiet inline per-source `Reset` action on the right (for Bookmarks, Likes, Profile). Clicking `Reset` expands an inline confirmation bar (`Clear this source's Export ledger? Saved files are never deleted.` with `Clear` / `Cancel`, default focus on `Cancel`).
2. **Source selector (6-locale safe):**
   - **Primary 3-tab bar:** `Bookmarks` | `Likes` | `Profile` (the archive sources that support Catch-up/Backfill/Date range and Auto engines, with spacious width so German `Lesezeichen` and Japanese `ブックマーク` / `プロフィール` fit without clipping).
   - **Secondary Scroll-only row:** Quiet horizontal strip right beneath (`On this page (Scroll):` `Timeline` `Selection`) so users can reach both in one click without hitting Auto-engine dead ends.
3. **Task-first Fetch mode (visible directly — never hidden inside a drawer):**
   - For **Bookmarks**, **Likes**, and **Profile**: segmented `Catch-up | Backfill | Date range` directly below Sources, with a 1-line live explanation of the selected mode (`Backfill` and `Date range` disabled with clear reason when `Scroll` engine is active; selecting `Date range` reveals compact `From → To` date inputs inline).
   - For **Timeline** and **Selection**: replaced by a 1-line note explaining one-off Scroll export of loaded/picked posts.
4. **Collapsible 2×2 `Options` Grid (auto-collapses on outside click):**
   - **Collapsed default:** One quiet summary row (`Options` on left + concise monospace summary `Auto Full · .md · One per post · Off` + chevron on right) so daily Catch-up runs stay visually calm and 1-click.
   - **Expanded state:** Crisp 2×2 grid containing `Batch engine` (`Scroll` / `Auto Full` / `Auto Fast`), `Format` (`.md` / `.html` / `.json` / `.txt` / `.csv`), `Files` (`One per post` / `One for all` / `Both`, locked to `One for all` with inline note when CSV is chosen), and `Save locally` (`Off` / `Images` / `Media`), plus Profile-only `Include reposts` toggle spanning full width when Profile is active.
   - **Auto-collapse behavior:** Clicking anywhere outside the open `Options` container (or pressing `Escape`) collapses it cleanly back to its single-line summary.
5. **Conditional Notice / Recovery slot (shown only when applicable):**
   - **Pre-permission consent:** Brief local-first explanation before calling `chrome.permissions.request()` for Auto Full / Auto Fast (`Allow & continue` + `Use Scroll instead`).
   - **Auto setup checklist:** Shows only missing steps (e.g., `Reload <source> tab` with `Reload` action; `Open any single tweet once this session` with expandable `Why?` explanation + `Use Scroll instead`).
   - **Rate limit card:** Honest warning stating XClipper stopped to protect the user's X session, unfinished posts will be fetched next run, and suggesting retrying later (roughly 15 minutes as guidance, not a guarantee).
   - **Download flood guard:** Proactive warning with 1-click inline fix (`Turn on Zip` / `Use One for all`).
6. **Bottom-Anchored Action / Live Progress Dock (lowest element in Batch):**
   - Idle: Solid full-width primary CTA reflecting source + task (`Catch up Bookmarks`, `Backfill Bookmarks`, `Export Timeline`, etc.).
   - Running: Transforms in place into the live **Progress Card** (`Exporting Bookmarks…` + tabular `84 / 136`, progress bar with distinct static striped/pattern appearance when paused or indeterminate under `prefers-reduced-motion: reduce`, `"Stopping keeps saved files."` always visible including in Scroll, and `Pause` / `Resume` + `Stop` controls).

### 5.4 Settings View (`#view-settings`)
- **Header:** Deep archival-blue bar with `← Back` (auto-focused on open; `Escape` returns to the previous main tab), explicit `"Settings"` title, and version badge.
- **Set-once sections** (standard accordions with **no** `SECTION_MAX_OPEN` auto-eviction, one unified toggle switch component, and accessible inline help instead of `aria-hidden` hover tooltips):
  1. **Export defaults:** `Zip files (one download)`, `Show engagement stats inline`, and `Include metadata (YAML frontmatter)` (co-located directly above Obsidian & Frontmatter so cross-setting coupling is immediately visible).
  2. **Obsidian:** `Obsidian-friendly frontmatter` (synced cleanly with `Include metadata`), `Vault name`, `Subfolder`, `Tags` with live tag-chip preview and `{` placeholder autocomplete.
  3. **Downloads:** `Subfolder`, `Filename template` with live filename preview and `{` placeholder autocomplete.
  4. **Frontmatter fields:** Per-mode field toggles (`Default` / `Obsidian-friendly`) using the unified switch language.
  5. **Inline button & context menu:** `Show inline button on tweets`, `Inline button copies instead`, `Close tab after export`.
  6. **Export ledger:** Global `Reset all sources` with inline non-destructive confirmation (`Clears tracked IDs across Bookmarks, Likes, and Profile. Never deletes local files.`).

## 6. States, Ranges, and Behavioral Rules

- **Popup mode routing:** Auto-enter **Batch** when opening the popup on Bookmarks, Likes, or Profile tabs (with that source pre-selected), and always open to **Batch** progress while a batch is running; **never** auto-exit Batch onto Single when opening a tweet page (needed to capture GraphQL session queries); everywhere else open the last-used mode.
- **Data ranges:** Single threads 1–100+ posts and 0–50+ media items; Batch Export ledger 0–50,000+ IDs per source with no 5,000-item cap; long German and CJK strings across all controls.
- **Accessibility & motion:** Preserve semantic landmarks, roving tab focus, `aria-expanded` / `aria-pressed` / `aria-live`, focus handoff to `Back` in Settings, `Escape` dismissal for popovers/Options/Settings, and static indeterminate/paused progress styling under `prefers-reduced-motion: reduce`.

## 7. Constraints & Paired Engineering Prerequisites

- **Localization & glossary:** Align all 6 `src/_locales/*/messages.json` files strictly to `GLOSSARY.md`; purge retired terms (`Recent`, `Resume`, `Manual`, `Standard`, `Super`, `soft rate limit`, `Fetch engine`, `Scope`, `Reset history`) and fix cross-locale contradictions (`de` `du`/`Sie` register clash and `Scrollen` vs. `Scroll`, plus `fr`/`es`/`ja` mismatches).
- **Platform parity:** Chrome MV3 and Firefox MV3 parity, including runtime-detected store review/support links (no hardcoded Chrome Web Store links on Firefox).
- **Paired backend changes to specify in `/to-spec`:**
  1. **ADR 0004:** Per-source uncapped Export ledger (`src/shared/export-ledger.ts`) with migration isolated in `src/shared/storage-keys.ts` seeding existing global IDs into each source so upgrading users never re-export.
  2. **Catch-up stop rule:** Stop at the first post already in the source's Export ledger (including in Scroll).
  3. **Backfill exhaustion:** Report clearly when a source reaches its end.
  4. **Active-tab readiness probe & popup mode routing:** Lightweight message/URL check on popup open (routed through `src/background/router.ts` if background messaging is needed, updating `src/types/messages.ts` and `tests/message-routes.test.ts`).
  5. **Visual regression fixtures:** Refresh 6-locale screenshots (and add dark-mode captures) after implementation, and remove the obsolete `layout-transition` ignore in `.impeccable/config.json`.
