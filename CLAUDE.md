# CLAUDE.md

Guidance for AI agents working in this repository. Details live in [DEVELOPMENT.md](DEVELOPMENT.md), [CONTRIBUTING.md](CONTRIBUTING.md) and the decisions in [docs/adr/](docs/adr/).

kontor is a local invoicing and cash-basis accounting app (EÜR) for self-employed people in Germany. It runs entirely in the browser from `dist/index.html` (`file://`), without server, database, user accounts or network access. Every company has its own folder of JSON files, chosen by the user through the File System Access API.

## Commands

```bash
npm run verify        # definition of done: lint:md, lint, tests, build (typechecks first) and check:file
npm run verify:full   # verify plus test:e2e (Playwright, needs installed Chrome, slower)
npm run typecheck     # tsc --noEmit
npm run lint          # eslint . --max-warnings 0
npm run lint:md       # markdownlint-cli2 on **/*.md, same rules as the CI job
npm test              # vitest unit tests (tests/unit)
npm run build         # typecheck + production build into dist/
npm run check:file    # opens dist/index.html via file:// and checks the build
npm run test:e2e      # builds, then Playwright against dist/index.html (needs installed Chrome)
npm run test:einvoice # the XRechnung fixtures against the KoSIT validator (needs Java 11 and unzip, downloads it once)
```

## Working agreement

- **Test first.** Write the failing test, watch it fail for the right reason, then implement. A bug fix starts with a test that reproduces the bug.
- **Done means verified.** A change is done when `npm run verify` is green (zero lint warnings, zero Markdown lint findings) and you have read its output. `verify` does not repeat `typecheck`, because `build` runs `tsc --noEmit` first.
- **E2E is separate on purpose.** It needs Chrome and is slow, so it is not part of `verify`. If a change can affect the running app (`src/app/`, `src/components/`, `src/features/`, `src/store/`, `vite.config.ts`, `build/`), also run `npm run verify:full` when Chrome is installed; otherwise say that e2e was not run.
- **CI runs more than `verify`.** The pull request checks are `pr-title`, `markdown-lint`, `e2e`, `build / package` (typecheck, lint, tests, build and `npm audit --omit=dev --audit-level=high`), `docker` (builds the container image and smoke tests it), `einvoice` (`npm run test:einvoice`; run it after a change to the e-invoice) and `conformance`. Local `verify` covers the Markdown lint, but not `e2e` (use `verify:full`), `npm audit`, `pr-title`, `docker`, `einvoice` or `conformance`.

## Layering

- `src/domain/` is pure: money, tax identifiers, number patterns, the company profile and its checks. No I/O, no React, no store. It imports only from `src/domain/` and the generic `src/data/result.ts`.
- `src/data/` (file formats, validation, migrations, merge, persister, maintenance) never imports from `src/features/` or `src/components/`.
- Only `src/data/fs/` talks to the File System Access API. Everything else goes through the `Repository` interface.
- `src/store/appStore.ts` owns every state change. Components dispatch actions; they do not write files. `src/app/session.ts` runs the startup flow and the actions that need the folder (setup, logo).
- User-facing text goes only through `src/i18n/` and must exist in both languages, `de` (primary) and `en`.

## Data invariants

- Anything read from a company folder, a backup, IndexedDB or `localStorage` is untrusted until it has passed validation at the boundary (`src/data/validate.ts`, via `migrate` in `src/data/migrations.ts`). Do not use `JSON.parse(...) as T`.
- Records keyed by IDs that come from file content use `Map` or a null-prototype object. IDs match `[A-Za-z0-9_-]` and are never names like `__proto__` or `constructor` (`isValidId`). IDs are branded types (`src/data/ids.ts`).
- Every change to a mergeable field sets that field's `fieldUpdatedAt` entry (`updateCompany` does it). The field-level merge depends on it.
- Deletes are soft (`deletedAt`). Physical removal of files happens only in `src/data/maintenance.ts`.
- Drafts are never written to disk: the setup assistant and the settings forms keep their state in memory until the user finishes or saves.
- Links: only `http:` and `https:` may become an `href`. One exception: the `mailto:` link of the e-mail sending (F04) is built only by `mailtoHref()` in `src/domain/links.ts`, from a checked address and percent-encoded parts, never from raw text.
- File names that come from file content (logo, later invoice numbers) are checked before any file access.

## Finance rules

- Money is never a float. Amounts are integer cents (`Cents`), rates are basis points (`1900` = 19 %), quantities are thousandths. All rounding happens in `src/domain/money.ts` (half away from zero); the tax of a document is rounded per rate (`perDocument`, required for e-invoices) unless `perLine` is chosen explicitly. Sums and rounding have property tests.
- An issued invoice is immutable. Corrections are cancellation or correction invoices that reference it. On issue, the PDF (and XML) are written to `documents/issued/` with their SHA-256 in the record, and the record gets the SHA-256 of itself (`issued.recordSha256`, checked on every load); neither the file nor the issued record is ever written again, not even by the merge. (Phase 1, see ADR 0004 and 0009.)
- Invoice numbers are sequential per company and number range, assigned only on issue, never reused. With `{YYYY}` or `{YY}` in the pattern the counter restarts at 1 every calendar year (invoice date). Before assigning: check existing numbers and write a reservation file with a timestamp; on a conflict, stop and report, never assign a number twice. MVP assumption: one writer per company at a time. (Phase 1, see ADR 0004.)
- Issue, cancel, record payment, link receipt: each writes an append-only audit entry (`audit/<YYYY-MM>.jsonl`), only through `Repository.appendAudit`, which chains it to the line before (`prev`) and never drops a line. (Phase 1, ADR 0009.)
- Everything that depends on the tax year (income tax tariff § 32a EStG, solidarity surcharge threshold, trade tax allowance and base rate, small business limits, UStVA fields, Anlage EÜR lines) lives in `src/domain/tax/params/<year>.ts`, with the source (paragraph and URL) in a comment and tests with worked examples. No magic numbers elsewhere.
- No tax advice: calculators and exports are labelled as estimates and filling aids, in the UI and in the README.

## Build constraints (`file://`)

The app must run by double-clicking `dist/index.html` in Chrome or Edge:

- Single classic IIFE script (`vite.config.ts`), no `type="module"`, no `crossorigin` (`build/fileProtocol.ts` enforces this).
- No code splitting, no network requests, no runtime dependencies beyond those in `package.json`.
- Fonts are embedded as `data:` URLs. The Content Security Policy is active (`connect-src 'none'`).

## Schema changes

1. Increase `SCHEMA_VERSION` in `src/data/schema.ts`.
2. Add a `{ from: n, up(raw) }` step in `src/data/migrations.ts` for each file kind (`unchanged(n)` for kinds that did not change).
3. Add a migration test in `tests/unit/migrations.test.ts` (there is a template).

## Conventions

- Code, comments, log messages and test names are in English. The README is in German, for the people who use kontor.
- Commit messages and pull request titles follow Conventional Commits (see CONTRIBUTING.md).
- Keep changes small and focused. Do not refactor unrelated code in the same change.
- Update `CHANGELOG.md` under `## [Unreleased]` for user-visible changes.
- Do not copy features from teamtodo "in case they are needed". Port only what a task uses, adapted to this domain, with its tests.
