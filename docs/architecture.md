# XClipper architecture

A living overview of how XClipper turns x.com pages into Markdown, PDF, and
Obsidian notes — one item at a time or in batch. For the per-node AST contract
see [`ast-schema.md`](./ast-schema.md); for *why* the AST exists see
[`adr/0001`](./adr/0001-content-ast-architecture.md). Product terms are defined in
[`GLOSSARY.md`](../GLOSSARY.md); the batch navigation map below connects them to code.

## The one diagram

Both acquisition paths converge on **Content AST → renderers**: DOM acquisition
serves single exports and Scroll batches; GraphQL acquisition serves Auto Full and
Auto Fast batches. The AST is the source of truth; renderers never touch the DOM.

```mermaid
flowchart LR
  DOM[/"x.com DOM"/] --> EX["Extraction<br/>(content/dom-to-ast)"]
  EX --> AST[("Content AST<br/>Document")]
  GQL[/"X GraphQL JSON"/] --> MAP["Mapping<br/>(graphql/)"]
  MAP --> AST
  AST --> RM["renderMarkdown"]
  AST --> RP["renderPdfHtml"]
  RM --> MD["Markdown .md<br/>+ frontmatter (postProcess)"]
  RM --> OB["Obsidian<br/>clipboard + obsidian:// URI"]
  RP --> PDF["PDF<br/>Chrome native print"]
```

Three planes, each independently testable:

| Plane | Lives in | Input → Output | Knows about |
|---|---|---|---|
| **Acquisition** | `content/dom-to-ast/`, `graphql/` | DOM `Element` or GraphQL JSON → `Document` | X's DOM or response shape |
| **Rendering** | `ast/` | `Document` → string (MD / HTML) | the AST only |
| **Orchestration** | `content/`, `popup/`, `background/` | user intent → message → file | Chrome APIs, settings |

The seam that makes scaling possible: `Document` (`src/ast/types.ts`) is **JSON-serializable by contract** (no `Element`, `Node`, `Function`, `Map`, or `Set`) and crosses the `chrome.runtime` message boundary inside `ExtractedContent`. Never place a live DOM reference on an AST node; ASTs can be produced in one context, collected, and rendered in another.

## Content AST — node relationships

What gets extracted and how the nodes nest. Full field-level contract in
[`ast-schema.md`](./ast-schema.md).

```mermaid
flowchart TD
  Doc["Document"] --> Meta["metadata<br/>(author, date, url, engagement)"]
  Doc --> Body{"body"}
  Doc -. optional .-> Context["context: TweetNode[]<br/>(posts a reply answers)"]
  Context --> Tweet
  Body --> Tweet["TweetNode"]
  Body --> Thread["ThreadNode"]
  Body --> Article["ArticleNode"]
  Thread --> Tweet
  Tweet --> Inline["text: InlineNode[]"]
  Tweet --> Media["media: MediaItem[]"]
  Tweet -. optional .-> Poll["PollNode"]
  Tweet -. optional .-> LinkCard["LinkCardNode"]
  Tweet -. optional .-> ArtCard["ArticleCardNode"]
  Tweet -. optional .-> Quote["quotedTweet: TweetNode"]
  Quote --> Tweet
  Article --> Banner["banner: ImageNode"]
  Article --> Blocks["children: Block[]"]
  Blocks --> Prose["paragraph / heading / list / code / image / hr"]
  Blocks --> ArtCard
  Blocks --> Embed["embedded TweetNode (simpleTweet)"]
  Embed --> Tweet
```

Two recursions matter: a tweet can **quote** another tweet, and an article can
**embed** a full tweet. Both reuse `TweetNode`, so any renderer that handles a
tweet handles quotes and embeds for free.

## Extraction module map (`content/dom-to-ast/`)

A clean dependency DAG. The orchestrator (`index.ts`) and two composing nodes
(`tweet-node.ts`, `article-body.ts`) wire together the leaves — `inline`,
`cards`, `media`, `poll`, and the tiny `shared` helpers — none of which import
another `dom-to-ast` module. `quote.ts` sits between: it composes the leaves but
is itself only consumed by `tweet-node`. `articleToTweetNode` is the hub, used by
both the tweet path and, via `simpleTweet`, the article path.

```mermaid
flowchart TD
  index["index.ts — domToAst (orchestrator)"] --> articleBody["article-body.ts"]
  index --> tweetNode["tweet-node.ts"]
  articleBody --> tweetNode
  tweetNode --> quote["quote.ts"]
  tweetNode --> inline["inline.ts"]
  tweetNode --> cards["cards.ts"]
  tweetNode --> media["media.ts"]
  tweetNode --> poll["poll.ts"]
  quote --> cards
  quote --> inline
  quote --> media
  articleBody --> inline
  articleBody --> cards
  index --> shared["shared.ts"]
  articleBody --> shared
  tweetNode --> shared
  quote --> shared
```

`domToAst()` dispatches: article page → `articleDocument()`; otherwise it
collects the same-author run of `<article>` elements (the thread) and maps each
through `articleToTweetNode()`. Unsupported DOM branches **throw** intentionally;
coverage grows fixture-by-fixture rather than by silently degrading.

## Output pipelines

All outputs start from a `Document`. For single exports, the content script
renders Markdown; `postProcess` then shapes it per the user's settings. For all
batch engines, `background/batch-sink.ts` renders each acquired document using
the same renderers and post-processing rules.

```mermaid
flowchart TD
  AST[("Document")] --> RM["renderMarkdown(doc)"]
  RM --> EC["ExtractedContent<br/>{ markdown, body, metadata }"]
  EC --> PP["postProcess<br/>frontmatter · filename · images · inline stats"]
  PP -->|DOWNLOAD_MD → background| DL["chrome.downloads (.md + images)"]
  PP -->|clipboard| CP["Copy"]
  PP -->|clipboard + buildObsidianUrl| OBS["obsidian://…&clipboard navigation"]
  AST -->|EXPORT_PDF path| RPF["renderPdfFragment(doc)"]
  RPF -->|PDF_PRINT_REQUEST → background| PRINT["print.html → window.print()"]
  PRINT --> PDF["Save as PDF (Chrome)"]
```

- **Markdown / Copy / Obsidian** share the markdown plane. `postProcess` prepends
  YAML frontmatter (default or Obsidian-friendly schema, per-field toggles),
  resolves local images, and builds the filename. Obsidian gets that same
  markdown through the clipboard: the note is copied, then an
  `obsidian://new?…&clipboard` URI tells Obsidian to read it from there. The
  note never goes in the URL (#181).
- **PDF** is a separate plane: AST → HTML fragment → handed to the background
  worker, which opens an extension-origin `print.html` and calls `window.print()`.
  It never touches markdown or `postProcess`. (See ADR 0001 → "Renderer decisions".)

## Orchestration & entry points

Three ways into a single export, one DOM extractor. Every single-post trigger
converges on `src/content/content.ts` (the single `content.js` x.com entry
point, delegating to `mountContent()` in `src/content/mount.ts` to wire one
`chrome.runtime.onMessage` listener, `chrome.runtime.onConnect`, `injector.ts`
with instance-scoped `selection.ts`, `popup-handoff.ts`, `readiness.ts`,
`auto-triggers.ts`, `scroll-worker.ts`, and `full-text.ts` over `extract.ts`,
`pdf-export.ts`, and `delivery.ts`, with symmetric `dispose()` teardown); these
automatic triggers are unrelated to the Auto Full batch engine.

```mermaid
flowchart LR
  Popup["Popup buttons"] -->|"SINGLE_EXPORT port / EXPORT_PDF"| Content["content.ts → mount.ts<br/>mountContent() → extract() / runPdfExport()"]
  Inline["Inline button (injector.ts)"] -->|"#xclipper= marker or direct onAutoExtract"| Content
  Ctx["Context menu (bootstrap.ts)"] -->|"new tab + marker, or XCLIPPER_AUTOEXTRACT"| Content
  Content --> domToAst["domToAst()"]
  Content -->|DOWNLOAD_MD / PDF_PRINT_REQUEST| BG["background.ts → bootstrap.ts<br/>downloads.ts · print · context menus"]
```

The popup's Download, Copy, and Add to Obsidian go over a port that the popup
opens to the tab (`SINGLE_EXPORT_PORT`, handled by `src/content/popup-handoff.ts`),
not through the background router.
While the popup is open, it gets the post and does the last step itself,
because a content script can't write the clipboard while the popup has the
focus. Chrome closes the port when the popup closes. If that happens before the
popup sends `SINGLE_EXPORT_CLAIM` (or `SINGLE_EXPORT_DOWNLOAD`), the content
script does the last step with the popup's settings (`deliverSingleExport` in
`src/content/delivery.ts`) and shows a toast (#191). Both the popup
(`src/popup/single.ts`) and the content script (`src/content/delivery.ts`)
delegate the shared single-export
delivery rules (local-video resolution and re-render, `postProcess`,
`buildFormatExport` and filename swaps, the zip-only-with-media rule, and the
clipboard-before-Obsidian guard) to `src/shared/single-export.ts` (`deliver`),
the single-export counterpart of `batch-sink.ts`, and render its result through
their own UI (popup status bar or page toast). The popup's own download also
goes through the content script (`SINGLE_EXPORT_DOWNLOAD`), because the
background can take long to answer in zip mode; an answer that comes after the
popup closed becomes a toast. A popup
opened during that export gets `SINGLE_EXPORT_STATE` and shows the button as
busy until the export ends.

`background.ts` is the thin service-worker entry point calling `initBackground()`
in `src/background/bootstrap.ts`, which wires context menus, the PDF print tab
(`printPdf`, sharing `PRINT_STORAGE_PREFIX` in `src/shared/storage-keys.ts` with
`runPrintPage()` in `src/print/print.ts`), the batch orchestrators, the one-time
`tweet2md → xclipper` settings migration, and the route table
(`buildBackgroundRoutes()`). Low-level `chrome.downloads` execution
(`startFileDownload`, shared with `batch-sink.ts` and `graphql-batch.ts`) and
Single Delivery (`handleDownloadMd` — loose files, allowlisted media, and Single
`.zip` archives) live in `src/background/downloads.ts` and sanitize file paths
via `src/background/security.ts`; do not bypass those checks. All background
messages go through `src/background/router.ts`, which checks each action's
trusted senders before its handler runs — add new actions to
`src/types/messages.ts`, register a row in the route table (never a separate
`chrome.runtime.onMessage` listener), and update the trust list in
`tests/message-routes.test.ts`.
`src/shared/` holds logic shared across contexts (`single-export`, `post-process`,
`settings`, `media`, `obsidian`, `export-formats`, `review-prompt`, `export-ledger`,
`x-routes`).

## Batch export: three engines, two acquisition paths

Export mode (Single / Batch), batch engine (Scroll / Auto Full / Auto Fast), source, and
fetch mode are separate choices. Batch supports Markdown, TXT, HTML, JSON, and
CSV, with One per post / One for all / Both files; PDF remains a single-export format.

| Engine | Acquisition | Sources | Expansion and controls |
|---|---|---|---|
| **Scroll** (default) | DOM in an unfocused worker window | Bookmarks, Profile, Likes, Timeline, Selection | Full threads/articles; determinate progress, pause/resume/stop |
| **Auto Full** (opt-in) | GraphQL feed + per-item TweetDetail | Bookmarks, Profile, Likes | Full threads/articles; open-ended counts and stop |
| **Auto Fast** (opt-in) | Same GraphQL path, `expandThreads: false` | Bookmarks, Profile, Likes | Skips self-thread expansion; still expands articles and replies to other authors; open-ended counts and stop |

Auto Fast can include an author's follow-up posts when expanding a reply to another
author. It is not a guarantee of one tweet per document. Auto Full/Auto Fast share one
implementation and require the optional `webRequest` permission, requested
through Chrome's own prompt when selected.

```mermaid
flowchart LR
  Scroll["Scroll: loaded or selected status URLs"] -->|SCROLL_BATCH_START| DOM["scroll-batch.ts<br/>worker window → DOM → Document"]
  AutoFull["Auto Full: expandThreads true"] -->|GRAPHQL_BATCH_START| GQL["graphql-batch.ts<br/>feed + TweetDetail → Document"]
  AutoFast["Auto Fast: expandThreads false"] -->|GRAPHQL_BATCH_START| GQL
  DOM --> Sink["batch-sink.ts<br/>plan → render → write"]
  GQL --> Sink
  Sink --> Files["One per post / One for all / Both<br/>selected format, optional zip/media"]
```

**Output rules live in one place for every engine** (`src/background/batch-sink.ts`):
`planBatch` decides format, grouping, zip, and local media once per run;
`batchFolderName` owns run folder naming; `openRun(plan, folder, storedItems?)`
creates a per-run sink (`{ write, quarantine, finalize }`) that owns filename
collisions, the zip buffer, the incomplete-stub subfolder, `data.json`, the
Compilation, and `recordExport()`; `renderItem` is the only place a batch
post's Markdown is made; `itemFiles` lists its files. Scroll reopens a run
after a service-worker restart by passing in its stored items; export history
stays with each engine. Worker tabs send only the AST. Do not re-decide any of
this inside `scroll-batch.ts` or `graphql-batch.ts` (drift between engines
caused #136).

### Navigation map

| Responsibility | Current code | Contracts / verification |
|---|---|---|
| Content mount, injector, and Selection lifecycle | `src/content/content.ts`, `src/content/mount.ts`, `src/content/injector.ts`, `src/content/selection.ts` | `mountContent()` → `{ dispose }`; single merged `onMessage` / `onConnect` listeners; instance-scoped `createSelectionController()`; `tests/helpers/content-harness.ts`, `tests/content-bootstrap.test.ts`, `tests/injector.test.ts` |
| Popup mount, Single / Batch export mode, dismissible overlays | `src/popup/mount.ts`, `src/popup/export-mode.ts`, `src/popup/surfaces.ts` | `mountPopup(root)` lifecycle; `resolveInitialPopupRoute` + `lastExportMode`; scoped `Escape` surface stack |
| Single export view (readiness, format popover, local media, 4 flows) | `src/popup/single.ts`, `src/popup/x-access.ts` | Single reload path, `SINGLE_EXPORT_PORT` handoff, `EXPORT_PDF`; `tests/popup-single.test.ts` |
| Batch export view (sources, engine, fetch mode, options, progress, polling) | `src/popup/batch.ts`, `src/popup/batch-view-model.ts`, `src/popup/x-access.ts` | Pure view-model derivation; `BatchEngine` (`scroll` \| `autoFull` \| `autoFast`), `FetchMode`; Scroll sends `SCROLL_BATCH_START`, Auto Full/Auto Fast send `GRAPHQL_BATCH_START` (`expandThreads: true/false`); `x-access.ts` is the sole popup `chrome.permissions` caller; `tests/popup-batch-view-model.test.ts`, `tests/popup-batch.test.ts` |
| Settings view & persisted Settings | `src/popup/settings-form.ts` | Persisted `Settings` load/read/persist, Settings-view controls, direct setters for main-view slices (`singleFormat`, `batchFormat`, `batchOutput`, `batchZip`, `saveLocal`), and callbacks for `includeReposts` and global Export ledger reset; `tests/popup-shell.test.ts` |
| Scroll acquisition and persisted job | `src/background/scroll-batch.ts`, `batch-state.ts`, `src/content/scroll-worker.ts` | `ScrollBatch*` types, `SCROLL_BATCH_*` actions; `tests/scroll-batch.test.ts`, `tests/batch-state.test.ts`, `tests/scroll-worker.test.ts` |
| GraphQL acquisition for Auto Full/Auto Fast | `src/background/graphql-batch.ts`, `graphql-feed-planner.ts`, `graphql-expand.ts`, `x-graphql-client.ts`, `src/graphql/` | `GraphqlBatch*` types, `GRAPHQL_BATCH_*` actions; `tests/graphql-batch.test.ts`, `tests/graphql-feed-planner.test.ts`, `tests/graphql-expand.test.ts`, `tests/x-graphql-client.test.ts`, GraphQL mapper tests |
| Shared output and export history | `src/background/batch-sink.ts`, `src/shared/export-ledger.ts`, `src/shared/storage-keys.ts` | Every engine uses `planBatch` and `openRun` (`write`, `quarantine`, `finalize`); sink/ledger tests |
| Background file Delivery & PDF print | `src/background/downloads.ts`, `src/background/bootstrap.ts`, `src/print/print.ts`, `src/shared/storage-keys.ts` | `startFileDownload` (shared with `batch-sink.ts` and `graphql-batch.ts`), `handleDownloadMd` (Single loose + `.zip`), `printPdf` + `runPrintPage()` (`PRINT_STORAGE_PREFIX`); `tests/background-downloads.test.ts`, `tests/print.test.ts` |
| Background bootstrap, routing, and context menus | `src/types/messages.ts`, `src/background/background.ts`, `src/background/bootstrap.ts`, `src/background/router.ts` | `initBackground()` + `buildBackgroundRoutes()`; `router.ts` is the sole `onMessage` listener; `tests/message-routes.test.ts`, `tests/context-menu.test.ts` |

### Scroll acquisition

The injector accumulates status permalinks as virtualized cells scroll through
the page (`XCLIPPER_HARVEST`); Selection supplies checked permalinks. The
background owns a sequential `ScrollBatchJob`, persisted to
`chrome.storage.session`, and navigates one reused, unfocused worker window to
each permalink with `#xclipper=batch`. A visible window lets X render thread
continuations and lazy media. The content script extracts the DOM and reports a
`Document` via `SCROLL_BATCH_ITEM_RESULT`; the background renders and writes it
through `batch-sink.ts`'s `openRun` (reopening from saved session items after a
service-worker restart).

The queue, watchdog, pause/resume, and restart policy belong to Scroll. See
[`ADR 0002`](./adr/0002-batch-export-architecture.md) for their rationale.

### GraphQL acquisition

`x-graphql-client.ts` captures the user's existing X auth headers and request
templates with the optional permission, restores them from session storage after
a service-worker restart, and exposes `readiness`, `fetchTweetDetail`,
`fetchArticle`, and `openFeed` with private variable patching, GraphQL error
detection, and retry/backoff. `graphql-feed-planner.ts` owns pure feed merging
(Posts and Reposts newest-first), Date range filtering, and page-complete cursor
advancement. `graphql-expand.ts` completes the prior incomplete backlog and
expands fresh items via TweetDetail, `ArticleByTweetId`, and embedded tweet
fetches. `graphql-batch.ts` wires the client, feed planner, expansion phase,
export history, and `batch-sink.ts` `openRun` sink together.
Auto Full expands self-threads; Auto Fast skips them to allow a larger collection cap.
Both still fetch articles and replies to other authors, and both stop when X
rate-limits expansion. Incomplete items remain available for a later run.

Catch-up (`'recent'`) starts at the top of the feed and stops each active stream
at its first post already in that source's Export ledger (stopping Profile
own-posts and Profile reposts independently without moving the Backfill cursor).
Backfill (`'resume'`) uses a saved per-source backfill cursor and reports
`exhausted: true` on `GraphqlBatchProgress` when all active streams reach their
end with no further cursor. Date range uses a separate continuation cursor keyed
by its date window; it does not move Backfill's cursor. Archive sources
(`bookmarks`, `likes`, `profile`) share uncapped per-source Export ledgers
through `src/shared/export-ledger.ts` (with legacy flat-array migration isolated
in `src/shared/storage-keys.ts`, per-source `resetSourceHistory` for Batch, and
global `resetHistory` for Settings); Timeline and Selection remain one-off
Scroll exports that do not read or write archive ledgers. See
[`ADR 0003`](./adr/0003-fast-batch-graphql.md) and
[`ADR 0004`](./adr/0004-per-source-uncapped-export-ledger.md) for the decisions
and amendments.

### Compatibility names and historical terms

Code identifiers now follow the glossary engine names (`ScrollBatch*` /
`SCROLL_BATCH_*` for Scroll, `GraphqlBatch*` / `GRAPHQL_BATCH_*` for the shared
GraphQL acquisition path, and `BatchEngine = 'scroll' | 'autoFull' | 'autoFast'`).
Only persisted keys, runtime markers, and a one-release DevTools alias keep
their prior names so existing users' history and workflows continue uninterrupted:

- Persisted `chrome.storage.local` keys isolated in `src/shared/storage-keys.ts`:
  `batchMode` (read-time migration converts legacy `'manual' | 'auto' | 'super'`
  values and the older `fastBatchMode` / `fastSuperMode` booleans to
  `'scroll' | 'autoFull' | 'autoFast'`), `fastPaginateMode`, `fastDateFrom`,
  `fastDateTo`, `xclipper_batch_exported` (read-time migration converts legacy
  flat `string[]` ledgers into per-source `{ bookmarks, likes, profile }` lists
  with no cap), `xclipper_fast_incomplete` (stored per source),
  `xclipper_fast_resume`, and `xclipper_fast_date`. `lastExportMode` is unchanged.
- `xclipper_batch_job`, `xclipper_batch_doc_*`, `xclipper_print_`
  (`PRINT_STORAGE_PREFIX` in `src/shared/storage-keys.ts`), `xclipper-batch-watchdog`,
  `#xclipper=batch`, `#xclipper=fulltext` (`original=1`), and the single-export
  URL markers (centralized in `src/shared/x-routes.ts`), output folder names, and
  manifest permissions remain unchanged. Session-only GraphQL capture now uses
  `graphqlAuth` / `graphqlTemplates` (cleared on browser close), and GraphQL
  batch manifests (`data.json`) use the `graphql-<timestamp>` `jobId` prefix.
- The DevTools helpers are `xclipperScrollBatch` and `xclipperGraphqlBatch`;
  `xclipperStartBatch` and `xclipperFastBatch` remain for one release as
  deprecated aliases that log a warning. `XCLIPPER_AUTOEXTRACT` is a single-post
  trigger, not the Auto Full engine.

ADRs, release notes, and historical artifacts retain the language of their time:
**Manual** / **Standard** mean today's Scroll, **Auto** means Auto Full, and
**Super** / **Super Fast** mean Auto Fast. **Fast Batch** names the shared GraphQL
path. ADR 0003's amendments record the engine-selector transition and the #214
code rename; current names and navigation belong here.
