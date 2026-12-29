# AGENTS.md

Guidance for AI coding agents working in this repository (`CLAUDE.md` is a local symlink to this file).

XClipper is a Chrome/Firefox Manifest V3 extension that exports x.com posts, threads, and articles to Markdown, PDF, and Obsidian — single or batch, entirely in the browser (TypeScript, esbuild, Vitest).

## Commands

See `package.json` for standard scripts (`build`, `watch`, `test`, `typecheck`, `package`, `clean`). Non-obvious invocations:

```bash
npm run check                               # Biome lint + Knip dead-code/unused-export check
npm run build:firefox                       # Firefox MV3 bundle → dist-firefox/
npm run screenshots:smoke                   # build + Chrome layout check on en & de (light/dark)
npx vitest run tests/post-process.test.ts   # single test file (or -t "pattern")
```

CI (`.github/workflows/ci.yml`) runs `tsc --noEmit`, `npm run check`, `npm test`, `npm run build`, and `npm run build:firefox` on Node 22. `src/manifest.json` is the source of truth copied to `dist/` by `build.mjs` (no root `manifest.json`). Content/injector/popup/print bundles are IIFE; the MV3 background service worker is ESM.

## Read before changing

- **Architecture, AST planes, extraction DAG, output pipelines, batch engines, or legacy identifiers**: read `docs/architecture.md` (and `docs/ast-schema.md` for AST node fields).
- **Domain terms (engines, sources, fetch modes, acquisition paths) and ADRs**: read `GLOSSARY.md` and relevant `docs/adr/*.md` (see `docs/agents/domain.md`).
- **Popup UI, CSS tokens, `src/_locales/`, or screenshots**: read `DESIGN.md` and verify visual/layout changes with `npm run screenshots:smoke`.
- **Snapshot fixtures, extractor scope, frontmatter policy, code style, or permissions**: read `CONTRIBUTING.md`.
- **Code exploration ("how does X work" / call paths)**: when `.codegraph/` exists, use `codegraph_explore` MCP (or `codegraph explore "<query>"` CLI) before grep+read loops.

## Guardrails

- **AST contract**: keep `Document` (`src/ast/types.ts`) JSON-serializable — no DOM nodes, functions, `Map`, or `Set`. Preserve `TweetNode` recursion for quoted and embedded tweets. Unsupported DOM branches in `src/content/dom-to-ast/` throw intentionally; keep its DAG clean.
- **Background message security**: route every background message through `src/background/router.ts` (never add a second `chrome.runtime.onMessage` listener). Add new actions to `src/types/messages.ts`, register their trusted senders in the route table, and update `tests/message-routes.test.ts`. Keep `DOWNLOAD_MD` path sanitization in `src/background/security.ts`.
- **Single batch sink**: keep all batch format, grouping, zip, rendering, and media decisions in `src/background/batch-sink.ts` — never duplicate them in `scroll-batch.ts` or `graphql-batch.ts` (#136).
- **Compatibility names**: preserve persisted storage keys/migrations (isolated in `src/shared/storage-keys.ts`), URL markers (`#xclipper=…`), job/watchdog keys, output folder names, and the deprecated DevTools aliases (listed in `docs/architecture.md`).
- **Snapshot tests**: missing gitignored `tests/fixtures/*.html` files skip with a warning, so a green run on a fresh clone does not mean the extractor was exercised. Treat a failing `.md` or `.ast.json` diff as a signal — fix the code unless the change is deliberate and explained.
- **Deliberate consent for user-visible changes**: discuss before changing exported Markdown, extractor scope, frontmatter fields (product copy only — no diagnostics), or host-scoped manifest permissions (requires an issue and `PRIVACY.md` update).
- **CHANGELOG entry titles**: the website summarizes each release using *only* the bold title up to the first colon. Start every bullet with `**Standalone action/outcome title**:` (colon separator, not em-dash; no bare nouns like `Polls` — write `Polls now captured`).

## Agent skills

### Issue tracker

GitHub Issues on `zendegani/XClipper` (via the `gh` CLI). See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.
