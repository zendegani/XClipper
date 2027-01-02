# Coding Standards (Code Review)

Judgement-call and repository-specific rules consulted during `/code-review` alongside [`CONTRIBUTING.md`](CONTRIBUTING.md), [`GLOSSARY.md`](GLOSSARY.md), and [`DESIGN.md`](DESIGN.md). Rules already enforced mechanically by `tsc`, Biome, Knip, or Vitest contract tests live in those tools, not here.

## 1. State-transition & upstream boundary audit

When a diff introduces or scopes an overlay, confirmation dialog, notice card, or cached state by tab, source, or mode, audit **untouched** code paths that cross the same boundary:

- Trace every state-transition handler — tab/mode switches (`src/popup/export-mode.ts`), source/format switches, layered `Escape` dismissal (`src/popup/surfaces.ts`), and `chrome.permissions.onRemoved` revocation paths — for leaked state, stale visibility, or mutual-exclusivity bugs across open surfaces.
- Trace upstream parsers and data producers (for example `src/graphql/timeline.ts` or DOM/feed extractors) when downstream consumers assume new invariants, exhaustion flags, or stop conditions.

## 2. Doc & spec freshness

- Changes to `src/popup/popup.html`, `src/popup/popup.css`, layered `Escape` dismissal order, or `scripts/popup-screenshots.mjs` must keep [`DESIGN.md`](DESIGN.md) accurate for semantic tokens, component contracts, interaction order, and screenshot workflow (beyond the automated view-list parity test).
- Record deliberate deviations from an issue or epic spec on the parent issue or relevant ADR (`docs/adr/*.md`) in the same PR rather than leaving silent drift between spec and code.

## 3. Popup consolidation

Extend shared popup modules and test harnesses rather than duplicating per-file logic across `src/popup/settings-form.ts`, `src/popup/batch-engine-ui.ts`, `src/popup/batch-ui.ts`, and `src/popup/actions.ts`:

- Share dismissible-overlay coordination, permission-flow helpers, URL/source parsing, and localization helpers instead of introducing parallel per-module copies.
- Reuse or extract shared setup/harness helpers across `tests/popup-*.test.ts` rather than copy-pasting chrome-mock and DOM scaffolding into new test files.

## 4. Single-use helper exception

`CONTRIBUTING.md` prefers inlining single-use abstractions over speculative indirection. **Exception:** exports explicitly mandated by a ticket's public-API acceptance criteria are intentional seams — exempt them from single-use helper and Speculative Generality findings.

## 5. Repo review hygiene

- **Keep reviews read-only:** inspect via git, file reads, and `codegraph_explore` only; skip write-producing build, package, or screenshot commands (`npm run build`, `npm run build:firefox`, `npm run package*`, `npm run screenshots*`) that write `dist/`, `dist-firefox/`, `*.zip`, or `screenshots/`.
- **Check parent-epic guardrails:** for any sub-issue (`Part of #<epic>` or native parent issue), read the parent epic and verify its cross-cutting guardrails alongside the sub-issue's own acceptance criteria.
- **Run a whole-spec epic closing review:** before closing a multi-ticket epic, run one whole-spec `/code-review` from the epic merge-base against the parent spec to catch cross-ticket drift that per-ticket reviews miss.
