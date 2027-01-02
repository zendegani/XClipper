# XClipper Design System — Archival Index Slip

This document captures the **shipped** visual design system, token contract, layout architecture, and component behavior for XClipper's Manifest V3 browser extension popup (`src/popup/popup.html`, `src/popup/popup.css`, and `src/popup/*.ts`).

## 1. Visual Direction & Principles

- **Identity — Archival Index Slip:** Calm, permanent archival-library utility built around XClipper's tri-band clip mark (`assets/xclipper-mark.svg`) and soft archival-blue header. Replaces X/Twitter's bird-blue and dim-slate skin with a neutral paper-and-ink palette in light mode and calm slate-navy surfaces in dark mode.
- **Operating surface:** Fixed `416px` width Chrome & Firefox Manifest V3 toolbar popup (`min-height: 200px`, `max-height: 600px`), respecting OS/browser `prefers-color-scheme` (light and dark), `prefers-reduced-motion: reduce`, `forced-colors: active` (high contrast), and `@@bidi_dir` (`dir="rtl"` / `"ltr"`).
- **Single vertical rhythm with frozen header & dock:** The bottom footer is removed (version badge, GitHub, browser-aware store review/support, and Settings gear live in the header). Both **Single** and **Batch** views follow one predictable flow where `.xc-header` stays frozen at the top, `.xc-dock` stays frozen at the bottom, and only `.xc-body` scrolls when content exceeds `600px`:
  1. **Frozen Archival-Blue Header** + `Single | Batch` Export mode switcher
  2. **Two-Line Catalog Index Readiness Strip**
  3. **Optional Review Banner slot** (`#review-banner`, when triggered)
  4. **Scrollable Task & Controls Body** (`.xc-body`)
  5. **Frozen Bottom-Anchored Primary Action / Progress Dock** (`.xc-dock`)
- **Non-negotiable guardrails:**
  - Never hide critical caveats (Obsidian clipboard handoff, Reset non-destructive scope, Settings help) behind hover-only tooltips; surface them inline or via accessible disclosures.
  - Never call `chrome.tabs.reload()` silently after a permission grant; always offer an explicit reload button.
  - Always invoke `chrome.permissions.request()` synchronously inside a direct click handler via `src/popup/x-access.ts` (required by Firefox MV3 user-gesture enforcement).
  - Preserve thin scrollbars (`scrollbar-width: thin`, `6px` WebKit thumb) — never hide scrollbars with `scrollbar-width: none`.
  - Keep one unified toggle switch (`.xc-switch`) across the entire popup and Settings view.

---

## 2. Design Tokens (`src/popup/popup.css`)

All popup components consume `--xc-*` semantic CSS custom properties defined on `:root` (`color-scheme: light dark`).

### Color Tokens

| Token | Light (default) | Dark (`prefers-color-scheme: dark`) | Role |
|---|---|---|---|
| `--xc-header-bg` | `#E8EFF8` | `#1B2940` | Soft archival-blue header bar |
| `--xc-header-track` | `#DAE4F2` | `#111B2C` | Recessed `Single \| Batch` switcher track |
| `--xc-header-ink` | `#172233` | `#F0F4FA` | Header wordmark, active text, Back button, focus ring |
| `--xc-header-muted` | `#465B78` | `#9DB6DB` | Slate-blue secondary header icons, version badge, inactive tab |
| `--xc-header-border` | `rgba(43, 76, 126, 0.14)` | `rgba(155, 182, 220, 0.16)` | Recessed switcher track hairline border |
| `--xc-header-badge-bg` | `rgba(43, 76, 126, 0.10)` | `rgba(157, 182, 219, 0.14)` | Version badge & Back button rest fill |
| `--xc-header-hover` | `rgba(43, 76, 126, 0.14)` | `rgba(255, 255, 255, 0.14)` | Header icon, version badge, and Back hover fill |
| `--xc-header-active-bg` | `#FFFFFF` | `#253652` | Elevated active `Single \| Batch` mode tab fill |
| `--xc-bg` | `#F6F7F5` | `#121823` | Popup ground, dock background, input/select fills, trio moat |
| `--xc-surface` | `#FFFFFF` | `#192231` | Cards, Readiness Strip, Settings drawers, secondary buttons |
| `--xc-surface-subtle` | `#EFF2EE` | `#202B3D` | Disabled selects, progress track, chips |
| `--xc-surface-hover` | `#EAEFF5` | `#27344A` | Control hover fills |
| `--xc-control-track` | `#E7EBE6` | `#0E141E` | Recessed segmented control track |
| `--xc-control-active` | `#FFFFFF` | `#253349` | Elevated active segmented control pill |
| `--xc-border` | `#DCE0D9` | `rgba(203, 219, 242, 0.11)` | Default hairline card and divider borders |
| `--xc-border-strong` | `#C4CBC4` | `rgba(203, 219, 242, 0.19)` | Interactive button/input borders, scrollbar thumb |
| `--xc-ink` | `#172233` | `#EEF2F8` | Primary text |
| `--xc-ink-secondary` | `#4E5D70` | `#A2B2C8` | Secondary labels, captions, help copy, tabular stamps |
| `--xc-primary` | `#2B4C7E` | `#4473BE` | Primary CTA fill, switch active track, focus ring |
| `--xc-primary-hover` | `#223E68` | `#3C68B1` | Primary CTA hover fill |
| `--xc-primary-ink` | `#2B4C7E` | `#A8C7FA` | Contrast-safe archival-blue ink on tinted and dark surfaces |
| `--xc-primary-fg` | `#FFFFFF` | `#FFFFFF` | Label ink on `--xc-primary` |
| `--xc-primary-tint` | `rgba(43, 76, 126, 0.10)` | `rgba(75, 123, 199, 0.18)` | Active source pill, Single trio `Copy` / `Download` fill, info notices, active format option, review banner fill |
| `--xc-primary-tint-hover` | `rgba(43, 76, 126, 0.16)` | `rgba(75, 123, 199, 0.26)` | Single trio `Copy` / `Download` hover fill |
| `--xc-ready` | `#047857` | `#34D399` | Ready status pill, success toast, completed checklist badge |
| `--xc-ready-bg` | `rgba(4, 120, 87, 0.09)` | `rgba(52, 211, 153, 0.12)` | Ready notice / exhausted / success status fill |
| `--xc-warn` | `#B45309` | `#F59E0B` | Rate limit, paused state, reload needed, warning notices |
| `--xc-warn-bg` | `rgba(180, 83, 9, 0.10)` | `rgba(245, 158, 11, 0.14)` | Warning / reset-confirm / rate-limit notice fill |
| `--xc-danger` | `#B91C1C` | `#F87171` | Stop button, destructive reset confirmation, error status |
| `--xc-danger-bg` | `rgba(185, 28, 28, 0.10)` | `rgba(248, 113, 113, 0.14)` | Error status / danger button hover fill |
| `--xc-obsidian` | `#6D4AFF` | `#A78BFA` | Obsidian icon & Obsidian-friendly switch accent (icon/switch only) |
| `--xc-pdf` | `#BE123C` | `#FB7185` | PDF icon accent (icon only) |
| `--xc-switch-off` | `#CFD5CE` | `rgba(203, 219, 242, 0.20)` | Unified switch unchecked track |
| `--xc-switch-knob` | `#FFFFFF` | `#EEF2F8` | Unified switch circular knob |

### Shape, Motion & Spacing Tokens

| Token | Value | Usage |
|---|---|---|
| `--radius` | `10px` | Cards, primary/secondary buttons, Settings drawers, format popover |
| `--radius-sm` | `7px` | Segmented control tracks, notices, status banners, autocomplete |
| `--radius-xs` | `6px` | Text inputs, small buttons, header icon buttons, inline chips |
| `--transition` | `160ms cubic-bezier(0.25, 0.1, 0.25, 1)` | Hover, border, switch, and chevron transitions |

Core spacing rhythm:
- Header padding: `12px 16px` (`gap: 10px` between top row and mode switcher).
- Readiness Strip padding: `10px 16px` (`gap: 5px` between Line 1 and Line 2).
- Body padding: `14px 16px` (`gap: 12px` between control groups).
- Dock padding: `12px 16px 14px` with `1px solid var(--xc-border)` top hairline.
- Settings body padding: `12px 16px 16px` (`gap: 10px`, `max-height: 500px; overflow-y: auto`).

---

## 3. Typography

- **UI sans (`--xc-font`):** `-apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif`
- **Tabular monospace (`--xc-mono`):** `ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace` with `font-variant-numeric: tabular-nums` on every counter, ledger total, file extension, filename/tag preview, checklist badge, and version stamp.

| Role | Size | Weight | Font / Style |
|---|---|---|---|
| Wordmark (`.xc-wordmark`) | `16px` | `700` | Sans, `letter-spacing: -0.02em` |
| Settings title (`.xc-settings-title`) | `14px` | `700` | Sans |
| Primary CTAs (`.xc-trio-copy`, `.xc-trio-dl`, `.xc-batch-cta`) | `13.5px` | `650`–`700` | Sans, single-line with ellipsis fallback |
| Mode tabs, status (`.xc-mode-tab`, `.status`) | `13px` | `600` (status `400`) | Sans |
| Secondary buttons, body labels, inputs, drawers, readiness subtitle | `12.5px` | `500`–`700` | Sans (`line-height: 1.4`–`1.45`) |
| Segmented buttons, notices, small buttons, selects, inline notes, help text, stamps, secondary pills, field names | `12px` | `400`–`600` | Sans (stamps & field names: Mono) |
| Status pills, version badge, options summary, date inputs, format trigger caption | `11px` | `500`–`700` | Mono / Sans (status pills & format caption uppercase, `0.04em` tracking) |
| Mini field labels (`.xc-mini-field label`) | `11px` | `600` | Sans |

---

## 4. Component Contracts

### 4.1 Shared Header (`.xc-header`)
- **Main header (`#header-main-bar`):**
  - Top row (`.xc-header-top`): tri-band `.xc-mark` (`24×24px`) + `XClipper` wordmark + `#header-version` monospace pill (`v2.x`, links to `CHANGELOG.md`) on left; Chrome-only `#link-support` headphones icon (hidden on Firefox via `isFirefoxRuntime()`), `#link-github`, browser-aware `#link-store` (Chrome Web Store on Chrome, Firefox Add-ons on Firefox via `getStoreReviewUrl()`), and `#btn-settings` gear (`28×28px` icon buttons) on right.
  - Mode switcher (`.xc-mode-track`, `role="tablist"`): equal 2-column grid (`#tab-mode-single`, `#tab-mode-batch`) inside `--xc-header-track`. Active tab lifts to `--xc-surface` with `--xc-ink`. Supports roving `tabindex` and `ArrowLeft` / `ArrowRight` / `Home` / `End`.
- **Settings header (`#header-settings-bar`):**
  - Replaces `#header-main-bar` when Settings opens: `#btn-back` (auto-focused on open), `<h1>` `"Settings"`, and `#settings-version`.

### 4.2 Two-Line Catalog Index Readiness Strip (`.xc-readiness`)
Directly beneath `.xc-header` on `--xc-surface` with a bottom hairline border. Never wraps onto 3 lines and never collides horizontally across all 6 locales.
- **Single (`#single-readiness`):**
  - **Line 1:** `.xc-status-pill` (7px semantic dot + uppercase monospace status: `POST READY`, `ACTIVE THREAD · READY`, `ARTICLE READY`, `WAITING FOR X POST` `.is-idle`, or `RELOAD POST NEEDED` `.is-warn`) on left; `#single-readiness-counts` tabular count (`14 posts · 2 media`) on right when ready.
  - **Line 2:** Single-line truncated subject summary (`@handle — opening text / title`) or muted guidance, plus `#btn-single-readiness-reload` when reload is needed.
- **Batch (`#batch-readiness`):**
  - **Line 1:** Full-width single-line `.xc-status-pill` showing `<Source> · <State>` (e.g., `Bookmarks · Catch-up`, `Bookmarks · Running` `.is-run`, `Bookmarks · Paused` / `Bookmarks · Rate limit` `.is-warn`, `Bookmarks · Complete`, `Timeline · Scroll`).
  - **Line 2:** Tabular `#batch-readiness-count` (`412 archived` for ledger sources, `24 loaded on page` for Scroll-only sources) on left; quiet underlined `#btn-batch-reset-queue` (`Reset queue`, shown in idle Scroll when posts are harvested on the current page, excluding Selection, sending `XCLIPPER_HARVEST_RESET`) and `#btn-batch-reset` (`Reset ledger`, hidden on Scroll-only sources and when `0 archived`; disabled while running) on right.
  - **Inline Reset confirmation (`#batch-reset-confirm`):** Warning alertdialog expanding beneath Line 2 (`Clear this source's Export ledger? Saved files are never deleted.`) with `Clear` (`.is-danger`) and `Cancel` (focused by default).

### 4.3 Single Export View (`#panel-single`)
1. **`Save locally` + `Zip files` pair (`.xc-single-opts`):** Unboxed 2-row stack pairing `#save-local-single-card` (`.xc-card-row`, 3-way `.xc-seg`: `Off | Images | Media` on recessed `--xc-control-track` with lifted `--xc-control-active` pill) directly above `#single-zip-row` (`.xc-toggle-row.xc-single-zip-row`, `#chk-zip-single`, synced to the shared `batchZip` setting). Selecting `Media` without optional X access permission shows `#single-media-permission-card` (`Allow & continue` invokes `chrome.permissions.request()` synchronously); granting shows `#single-media-reload-card` with explicit `Reload post` button (no silent reload). When a non-Markdown format is active, both `Save locally` and `Zip files` disable with `#single-media-md-note` (without stacking a redundant Zip note). When `.md` is active with `Save locally` set to `Off`, `Zip files` disables with `#single-zip-note` (`Available when Save locally is Images or Media.`) and enables immediately on `Images` or `Media`.
2. **Secondary Delivery row (`.xc-pair-row`):** Equal 2-column calm `.xc-sec-btn` cards (`min-height: 42px`) for `#btn-pdf` (crimson icon) and `#btn-obsidian` (violet icon). No full-button colored outlines. Shows inline `#single-obsidian-md-note` when a non-Markdown format is active.
3. **Status toast slot (`#status`):** Inline `.status` (`success` auto-hides after 3s, `error`, `info`).
4. **Bottom-Anchored Option D Concave-Hug Trio Dock (`#single-dock`):**
   - Grid template: `minmax(0, 1fr) auto minmax(0, 1fr)` (`--moat: 5px`, `--tuck: 14px`) giving `Copy` and `Download` equal, symmetric widths flanking the centered format pill across all 6 locales.
   - Left (`#btn-copy`, `.xc-trio-copy`) & Right (`#btn-download`, `.xc-trio-dl`): symmetric archival-blue tinted surfaces (`--xc-primary-tint` fill, `--xc-primary-ink` label/icon, subtle primary hairline border, `--xc-primary-tint-hover` on hover), `height: 46px`, tucked behind the center pill.
   - Center (`#btn-fmt-trigger`, `.xc-trio-fmt`): compact auto-sized neutral elevated pill (`--xc-surface`, `min-width: 82px`, `z-index: 2`) displaying `FORMAT`, the active format icon + extension (`.md`), and rotating chevron, with an opaque `::before` box-shadow moat (`0 0 0 5px var(--xc-bg)`) carving concave edges into Copy and Download. Disabled state dims children (`opacity: 0.45`) while keeping the pill and moat opaque so tucked borders never bleed through.
   - **Format popover (`#fmt-menu`, `.xc-fmt-pop`):** Opens upward (`bottom: calc(100% + 6px)`), centered and viewport-clamped (`width: max-content; max-width: calc(100% - 32px)`), arranged as a horizontal 5-tile icon+extension row (`.html`, `.json`, **`.md` centered**, `.csv`, `.txt`) with `role="radiogroup"`, arrow-key navigation, localized hover/screen-reader descriptions, outside-click dismissal, and `Escape` dismissal.
   - All Single export controls stay visually active/ungreyed off `x.com` (and disable only while an export is running); clicking an export action on a non-`x.com` or non-`/status/` tab surfaces an inline `.status.info` hint above the dock instructing the user to open a post on `x.com` first.

### 4.4 Batch Export View (`#batch-section`)
1. **3+2 Source Selector:**
   - Primary 3-tab bar (`#batch-tabs`, `.xc-src-primary`, `role="tablist"`): `Bookmarks | Likes | Profile` (`grid-template-columns: repeat(3, minmax(0, 1fr))`). Active tab uses tinted `--xc-primary-tint` with contrast-safe `--xc-primary-ink`, reserving solid `--xc-primary` for the primary CTA.
   - Quiet Scroll-only row (`#batch-scroll-sources`, `.xc-src-secondary`): `"On this page (Scroll):"` + compact `.xc-pill-btn` buttons for `Timeline` and `Selection`.
2. **Task-first Fetch mode (`#batch-task-box`):**
   - Visible directly for `Bookmarks`, `Likes`, and `Profile` with no outer card wrapper: full-width 3-way `.xc-seg.full` (`Catch-up | Backfill | Date range`, lifted `--xc-control-active` pill on `--xc-control-track`) + live 1-line `#fetch-mode-caption` + inline `#graphql-date-range` (`From → To` + `Clear`) when Date range is selected. When `Scroll` is active (idle), `Backfill` and `Date range` render visually muted via `aria-disabled="true"` with a hover/focus `[data-tooltip]` explaining they require Auto Full or Auto Fast, and clicking either expands **Options** and focuses **Batch engine**; while a batch runs, all three disable natively.
   - Replaced by `#batch-one-off-note` for `Timeline` and `Selection`.
3. **Collapsible 2×2 `Options` Grid (`#batch-opts-box`):**
   - Collapsed default: single-row `#batch-opts-trigger` showing `"Options"`, tabular monospace `#batch-options-summary` (`Scroll · .md · Off`, appending `· Zip` only when Zip is effectively active), and rotating chevron. The summary hides while expanded so values are not repeated directly above the controls, and expanding scrolls `#batch-opts-box` into view (`block: 'nearest'`) so trailing rows stay unclipped above `.xc-dock`.
   - Expanded (`.xc-grid-body`, `grid-template-columns: repeat(2, minmax(0, 1fr))`): `Batch engine` (`#batch-engine`), `Format` (`#batch-format`), `Files` (`#batch-output`, locked to `One for all` with inline note for CSV), `Save locally` (`#save-local`, gated to Markdown with inline note), full-span `#batch-zip-row` (`#chk-zip`, synced to the shared `batchZip` setting, disabled with `#batch-zip-note` when `Files` is `One for all` / `.csv` or when saving local Markdown media), plus full-span `#batch-reposts-row` switch when `Profile` is active.
   - Auto-collapses on outside `pointerdown` or `Escape`; defers collapse until after `click` when the user clicks an interactive control below `#batch-opts-box` so layout shrinkage cannot swallow clicks.
4. **Conditional Notice / Recovery Stack:**
   - `#batch-permission-card` (`.xc-notice.is-info`): Local-first explanation before requesting optional `webRequest` + X host permissions for Auto Full / Auto Fast (`Allow & continue` + `Use Scroll instead`).
   - `#batch-media-permission-card` (`.xc-notice.is-info`): Local-first explanation before requesting optional X access for Batch `Save locally` → `Media` (`Allow & continue` + `Cancel`, mutually exclusive with `#batch-permission-card`).
   - `#graphql-steps` (`.xc-notice.is-info`): Missing-only Auto Full / Auto Fast setup checklist (`Reload <source> tab` + `Open any single tweet once this session` with expandable `Why?` help + `Use Scroll instead`), rendered as hairline-separated rows inside one notice container (no nested step cards). Ready steps stay hidden.
   - `#batch-rate-limit` (`.xc-notice.is-warn`): Honest X Rate limit session-protection recovery card.
   - `#batch-exhausted` (`.xc-notice.is-ready`): Backfill completion notice when a source reaches its end.
   - `#flood-hint` (`.xc-notice.is-warn`): Proactive warning for loose Auto Full / Auto Fast per-post downloads with 1-click fix (`Turn on Zip` or `Use One for all`).
5. **Bottom-Anchored Action / Live Progress Dock (`.xc-dock`):**
   - Idle: Full-width `.xc-batch-cta` (`height: 44px`, `--xc-primary`) reflecting active source + Fetch mode (`Catch up Bookmarks`, `Backfill Bookmarks`, `Export Timeline`, etc.).
   - Running: Replaces CTA with `#batch-progress` (`.xc-progress-card`, unboxed directly inside `.xc-dock`, switching to a tinted danger banner only on `.is-error`) showing label, tabular count (`84 / 136`), GPU-composited `transform: scaleX(...)` progress bar (`.xc-progress-fill` — amber diagonal stripes when `.is-paused`; sweeping or static striped under `prefers-reduced-motion: reduce` when `.indeterminate`), always-visible `"Stopping keeps saved files."`, and `Pause` / `Resume` + `Stop` (`.is-danger`) controls.

### 4.5 Settings View (`#view-settings`)
Scrollable container (`max-height: 500px; overflow-y: auto`) holding five `<details class="xc-drawer">` accordions with **no open-section cap** (all five can stay open simultaneously; state persists in `settingsSectionsOpen`):
1. **Export defaults (`exportDefaults`):** `Show engagement stats inline`, `Subfolder`, `Filename template` with live monospace preview, `{` autocomplete, and inline `Placeholders` disclosure.
2. **Frontmatter fields (`frontmatter`):** `Include metadata (YAML frontmatter)`, followed by 2-column (`column-count: 2`) per-mode switch lists (`Default mode` / `Obsidian-friendly mode`) with `Enable all`. Field lists grey out when `Include metadata` is off; `reposted_by` / `reposted_at` lock individually when `Include reposts` is off.
3. **Obsidian (`obsidian`):** `Obsidian-friendly frontmatter` (`.toggle-obsidian` violet switch, synced cleanly with `Include metadata`), `Vault name`, `Subfolder`, `Tags` with live `.tag-chip` preview, `{` placeholder autocomplete, inline `Placeholders` disclosure, and `Reset`.
4. **Inline button & context menu (`inline`):** `Show inline button on tweets`, `Inline button copies instead` (disabled when inline button is off), `Close the new tab after export`.
5. **Export ledger (`ledger`):** Global `Reset all sources` button expanding `#settings-reset-confirm` inline alertdialog (default focus on `Cancel`, clears all source ledgers without touching local files).

### 4.6 Unified Switch (`.xc-switch`)
- Dimensions: `34px × 19px` pill track with `14px` circular knob (`top: 2.5px; left: 2.5px`), translating `translateX(15px)` when checked. Physical `left` anchor keeps ON = right across both LTR and RTL locales.
- Focus ring: `2px solid var(--xc-primary)` (`outline-offset: 2px`) via `:focus-visible`.

---

## 5. Interaction, Accessibility & Motion Rules

- **Deterministic mode routing (`resolveInitialPopupRoute`):**
  1. Active Scroll or GraphQL batch run → **Batch** on that run's source.
  2. Active tab on Bookmarks, Likes, or Profile → **Batch** with that source selected.
  3. Otherwise restore `lastExportMode` (never auto-exit Batch when navigating to `/status/` pages, so users can open a tweet to satisfy Auto Full / Auto Fast setup).
- **Layered `Escape` dismissal (`src/popup/surfaces.ts`):** Prevents Chrome from closing the popup while dismissing the innermost open surface via the scoped surface stack, in order: Settings reset confirm → Settings view → Single format menu → Single media consent → Single media reload card → Batch reset confirm → Batch engine consent → Batch media consent → Batch Options grid.
- **Keyboard & ARIA:** Buttons, tabs, selects, switches, and links carry a `:focus-visible` `2px` outline (`--xc-header-ink` on header, `--xc-primary` on body); text inputs (`.xc-input:focus`) use a `border-color: var(--xc-primary)` + `2px` `--xc-primary-tint` ring. Mode and primary source tablists implement roving `tabindex` + arrow/Home/End navigation. Single `#status` and live progress use `role="status"` / `aria-live="polite"`; `#batch-rate-limit` and Batch progress errors use `role="alert"`; destructive confirmations use `role="alertdialog"`; `#batch-bar` exposes `role="progressbar"` (`aria-valuemin="0"`, `aria-valuemax="100"`, live `aria-valuenow` when determinate, omitted when indeterminate); placeholder autocomplete inputs implement `role="combobox"` (`aria-autocomplete="list"`, `aria-expanded`, `aria-controls`, `aria-activedescendant`) over `role="option"` items; active Single export buttons set `aria-busy="true"` while running.
- **High contrast & RTL (`@media (forced-colors: active)`, `@@bidi_dir`):** `i18n.ts` applies `dir="rtl"` / `"ltr"` from `@@bidi_dir`, mirroring `.xc-back-btn` arrows, `.xc-date-sep`, and both determinate and indeterminate `.xc-progress-fill` directions (`progress-sweep-rtl`). Under `forced-colors: active`, switches (including `.toggle-obsidian`), progress tracks/fills (determinate, indeterminate, and `.is-paused`), and status dots map strictly to system colors (`ButtonBorder`, `SelectedItem`, `SelectedItemText`, `Highlight`, `Canvas`).
- **Reduced motion (`@media (prefers-reduced-motion: reduce)`):** Collapses all transitions and animations to `0.01ms` and renders indeterminate batch progress as a static diagonal-striped bar instead of a sweeping animation.

---

## 6. Localization & Visual Verification

- **6 shipped locales:** `en`, `de`, `es`, `fr`, `ja`, `zh_CN` (`src/_locales/*/messages.json`), aligned strictly to [`GLOSSARY.md`](./GLOSSARY.md).
- **Automated locale integrity:** `tests/locales.test.ts` and `npm run dead-locales -- --ci` verify 100% key and placeholder parity against `en`, Chrome Web Store length limits, zero dead keys, retired glossary term guards, and consistent right-click context menu wording.
- **Visual regression workflow:** `npm run screenshots:check` (all 6 locales) or `npm run screenshots:smoke` (`en` baseline + `de` longest-copy stress locale) builds the extension and runs `scripts/popup-screenshots.mjs --check`, loading the real built extension in Chrome for Testing (reusing the newest cached binary from `.puppeteer-cache/chrome/`; pass `--update-browser` to download the latest stable build) in both `light` and `dark` themes (`416px`, `2×` DPR) while asserting zero horizontal overflow, edge clipping, text truncation, or label collisions. Each view reloads from a clean popup state before capture:

| View | Captured state |
|---|---|
| `single` | Single view (active thread ready state, Option D trio dock) |
| `batch` | Batch view (collapsed Options summary) |
| `batch-options` | Batch view (expanded 2×2 Options grid) |
| `batch-setup` | Batch view (Auto Full / Auto Fast setup checklist) |
| `batch-rate-limit` | Batch view (Rate limit recovery card) |
| `batch-progress` | Batch view (live Progress Card with active phase) |
| `settings` | Settings view (Export defaults + Frontmatter drawers) |
| `settings-ledger` | Settings view (Inline + Export ledger drawers) |
