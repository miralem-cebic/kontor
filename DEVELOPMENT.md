# Development guide

kontor is a local web app (React 18, TypeScript, Vite, zustand) for invoicing and cash-basis accounting (EÜR) in Germany. It runs without a server: open `dist/index.html` directly via `file://` in Chrome or Edge. Every company is a folder of JSON files, chosen by the user through the File System Access API. The architecture follows [teamtodo](https://github.com/miralem-cebic/teamtodo); the decisions are recorded in [docs/adr/](docs/adr/).

## Setup

Requirements: Node.js `^22.13.0 || ^24.0.0 || >=26.0.0` and an installed Google Chrome for the browser tests. That is the range in which the locked toolchain (Vitest 5, ESLint 10, Vite 8) supports Node; Node 20, 22.0 to 22.12, 23 and 25 are outside it. `.nvmrc` pins the major version CI uses (`node-version-file` in `ci.yml` and `build.yml`), so `nvm use` picks the same one. When an update of the toolchain changes its Node ranges, change `engines` in `package.json` and this line together.

```bash
npm ci             # install exact dependencies from package-lock.json
npm run dev        # development server at http://localhost:5173
```

The project should not live inside a synced folder such as OneDrive, because `node_modules` contains tens of thousands of files.

## Scripts

| Script | Purpose |
| --- | --- |
| `npm run dev` | Vite development server |
| `npm run build` | Type check (`tsc --noEmit`) and production build into `dist/` |
| `npm run typecheck` | TypeScript check only |
| `npm run lint` | ESLint over the whole repository, fails on any warning (`--max-warnings 0`); type-aware for `src/` |
| `npm run lint:md` | markdownlint-cli2 over all Markdown files, with the rules in `.markdownlint.jsonc` (the same tool and rules as the CI job `markdown-lint`) |
| `npm test` | Unit and property tests (Vitest, `tests/unit`) |
| `npm run test:e2e` | Build, then Playwright tests against `dist/index.html` via `file://` in the installed Chrome |
| `npm run test:einvoice` | The XRechnung of every invoice in `tests/fixtures/einvoice` against the official validator of KoSIT (`tests/einvoice`). Needs Java 11 or newer and `unzip`; the first run downloads the bundle (60 MB) into `node_modules/.cache/kosit` and checks its SHA-256. Not part of `verify` |
| `npm run check:file` | Build acceptance test: checks the size budget of `dist/assets/`, opens `dist/index.html` via `file://` and checks console, secure context, API, font |
| `npm run fonts:subset` | Makes the font subsets the PDFs embed (`src/pdf/assets/`) from `@expo-google-fonts/inter`; after a font update or a change of its character ranges |
| `npm run verify` | The definition of done: `lint:md`, `lint`, `test`, `build` and `check:file`, in this order, stopping at the first failure. It does not run `typecheck` separately, because `build` does |
| `npm run verify:full` | `verify`, then `test:e2e`. Needs an installed Chrome and takes longer, which is why e2e is not part of `verify` |
| `scripts/docker-smoke.sh [image]` | Smoke test of the container image (default `kontor:test`, built with `docker build -t kontor:test .`): starts it like `compose.yaml` does and checks the page, the script, the security headers, compression, 404, the non-root user and the health check. Runs in CI for every pull request (job `docker`) |

Playwright uses the installed Chrome (`channel: 'chrome'`), so no browsers are downloaded. `HEADED=1` shows the window.

## Claude Code

`.claude/settings.json` applies to everyone who opens the repository in Claude Code. Personal permissions belong in `.claude/settings.local.json`, which git ignores.

- Allowed without asking: the scripts of the definition of done (`npm run verify`, `verify:full`, `typecheck`, `lint`, `lint:md`, `test`, `test:e2e`, `build`, `check:file`), `npm test`, and reading the git status, diff and log. Any other `npm run` asks first. A script that an agent has changed in `package.json` still runs without asking, but the change itself needed an approval.
- Denied: reading `.env` files, and a push with `--force` (also `--force-with-lease`), `-f` as an option of its own, a `+` refspec or `--mirror`, also after a global option such as `git -C <dir>`. Combined short options such as `-uf` are not matched, and a rule on the command text never covers every spelling. The ruleset of `main` blocks force pushes on GitHub regardless; the deny rules stop an agent before it tries.

## Lint rules and CI

`eslint.config.js` starts from `@eslint/js` and `typescript-eslint` recommended. On top of that:

- `react-hooks/rules-of-hooks` is an error; `react-hooks/exhaustive-deps` is a warning. Because `npm run lint` runs with `--max-warnings 0`, that warning blocks as well: fix the dependency list, or explain a deliberate exception in a comment next to a disable directive.
- In `src/`: `no-non-null-assertion` and `no-explicit-any` are errors; type-aware `switch-exhaustiveness-check` and `no-floating-promises` are errors. `consistent-type-assertions` allows `as` but not on an object or array literal (annotate the variable instead), and a type asserted onto `JSON.parse(...)` is an error: parsed content is `unknown` until `src/data/validate.ts` has checked it (`as unknown` is fine). `tests/unit/lintRules.test.ts` checks these two. Tests keep the looser defaults.
- `tsconfig.json` has `verbatimModuleSyntax` (a type-only import is written `import type` or `{ type X }`) and `noImplicitOverride` (a method that overrides one of the base class needs `override`).

CI (`.github/workflows/ci.yml`) runs these jobs for every pull request and for `main`:

| Job | What it runs | Required status check |
| --- | --- | --- |
| `pr-title` | Conventional Commits check of the pull request title (cannot be run locally) | yes |
| `markdown-lint` | markdownlint-cli2 on `**/*.md`; locally `npm run lint:md` | yes |
| `e2e` | `npm run build`, `npm run check:file`, `npx playwright test` in the Chrome of the runner image; locally `npm run test:e2e` | yes |
| `build / package` | `.github/workflows/build.yml`: typecheck, lint, tests, build, then `npm audit --omit=dev --audit-level=high` (and `npm audit --audit-level=high` for all dependencies as a warning only), then the zip with its SHA-256 and the CycloneDX SBOM (`npm sbom --omit dev`) | yes |
| `einvoice` | `npm run test:einvoice` | no |
| `docker / image` | Builds the container image and runs `scripts/docker-smoke.sh` against it, see "Container image" | no |
| `conformance / check` | Checks the repository against [engineering-baseline](https://github.com/miralem-cebic/engineering-baseline), see below | yes |

`npm run verify` covers the Markdown lint and everything in `build / package` except `npm audit` (it needs the network). It does not cover `e2e` (use `npm run verify:full`), `pr-title`, `docker`, `einvoice` or `conformance`. Both workflows read the Node version from `.nvmrc`. The required checks are set in the ruleset of `main`, see "Repository settings" in [CONTRIBUTING.md](CONTRIBUTING.md#repository-settings-maintainers).

Supply chain of the build:

- Every action in `.github/workflows/` is pinned to a full commit SHA with its version in a comment (`uses: actions/checkout@<sha> # v7.0.1`, rule `SEC-004`). Dependabot updates both.
- Dependabot proposes updates every Monday for npm (minor and patch grouped into one pull request for production and one for development dependencies, a major update alone), GitHub Actions and the Docker base images. Why each package is there, and what is held back, is in [docs/dependencies.md](docs/dependencies.md).
- CI and the Dockerfile install with `npm ci --ignore-scripts`, so no install script of a dependency runs while `dist/` is built.
- A release publishes an SBOM of the bundled packages (`npm sbom`, CycloneDX) and signed build provenance for the zip and the SBOM (`actions/attest`, job `attest` in `release.yml`).

### Conformance (engineering-baseline)

`baseline.json` in the repository root selects the rule set (`ecosystems`, `topology`) and names the baseline version. The `conformance` job runs the baseline checker against the repository and fails on a violated `must` rule (`strict: false`, so `should` rules are reported but do not fail the job). The `uses:` line of the job is pinned to the commit of a baseline release, and the checker runs from the same commit. Dependabot proposes new releases there; change `baseline` in `baseline.json` in the same pull request. `conformance / check` is a required check. The `REPO-*` rules need a token and are skipped in CI; the settings they check are listed in [CONTRIBUTING.md](CONTRIBUTING.md#repository-settings-maintainers).

To run it locally after `npm ci` (the ESLint-based rules need `node_modules`):

```bash
npx github:miralem-cebic/engineering-baseline#v0.6.0 check
```

If a rule fails, fix the cause. There are no waivers (since baseline 0.6.0): if kontor cannot meet a rule of a new release yet, it stays on the previous pinned version until it does, and a rule that is wrong for kontor is fixed in engineering-baseline. Every third-party package is justified in [docs/dependencies.md](docs/dependencies.md) (`GEN-012`).

## Building for `file://`

Chrome blocks module scripts and CORS requests under `file://`. Therefore:

- `vite.config.ts`: `format: 'iife'`, no code splitting, `base: './'`, `modulePreload: false`.
- `build/fileProtocol.ts`: a Vite plugin that removes `type="module"` and `crossorigin` from the built `index.html` and loads the script with `defer`. It fails the build if `type="module"` remains.
- The Inter font (`@fontsource/inter`, Latin subset: umlauts, ß and € included) is embedded as a `data:` URL in the CSS: only the woff2 files of the weights 400, 500 and 600 (`src/styles/fonts.css`); bold text uses 600 (`src/styles/base.css`).
- The PDFs embed subsets of Inter (made from the static TTF files of `@expo-google-fonts/inter` by `npm run fonts:subset`, see `src/pdf/assets/README.md`) and an sRGB ICC profile (`src/pdf/assets/`). `src/pdf/assets.ts` imports them with `?inline`, so they are part of the script as `data:` URLs and decoded when the first PDF is made; `*.icc` is listed in `assetsInclude` of `vite.config.ts` and `vitest.config.ts`. With pdf-lib and fontkit the script is about 2 MB.
- `npm run check:file` also checks the size budget: `dist/assets/` holds only `app.js` (at most 2 MiB) and `style.css` (at most 128 KiB). The script is parsed on every start, from disk and without a cache.
- The same plugin adds a Content Security Policy (`CONTENT_SECURITY_POLICY`): no network access (`connect-src 'none'`), scripts only from the build, images from the build, `data:` and `blob:` (the logo). It is not added in `npm run dev`, because the dev server injects inline scripts. `npm run check:file` reports a refused inline script as a console error, which fails the check.

## Container image

`Dockerfile` builds `dist/` on the build platform (`node:22-alpine`, the version of `.nvmrc`) and copies it into `nginxinc/nginx-unprivileged`, which serves it on port 8080 with `docker/default.conf` (ADR 0007). The last stage has no `RUN` step, so the image for `linux/arm64` and `linux/arm/v7` needs no emulation.

- `docker/default.conf` sends the Content Security Policy of the build plus `frame-ancestors 'none'`. `tests/unit/docker.test.ts` fails when it differs from `CONTENT_SECURITY_POLICY` in `build/fileProtocol.ts`: change both together.
- Do not add `listen [::]:8080`: nginx stops on a host without IPv6.
- `compose.yaml` runs the published image (`build: .` builds it instead); `compose.https.yaml` adds Caddy with `tls internal` (`docker/Caddyfile`).
- `.github/workflows/docker.yml` builds and smoke tests the image (called by `ci.yml` and `release.yml`). The job `docker` in `release.yml` publishes `ghcr.io/miralem-cebic/kontor` for a release tag. A package that a workflow creates is private at first: after the first release, set its visibility to public in the package settings on GitHub, or `docker pull` asks for a login.
- Dependabot keeps the base images (`docker`) and `compose.yaml` (`docker-compose`) current.

## Architecture

```text
src/
  main.tsx, App.tsx            Entry point; start screens, setup assistant or the app frame
  app/session.ts               Startup: check browser → known company folders → permission → load
                               Setup assistant actions (choose folder, finish), switching companies, logo
  app/crashReporting.ts        Global handlers for uncaught errors (emergency copy, then a toast)
  app/documentPdf.ts           PDF of a quote or an invoice: logo from the folder (SVG drawn into a PNG), download;
                               an issued invoice or a finalized quote is its stored file, checked against its SHA-256
  app/reports.ts, reportsExport.ts, search.ts  Reports (F11): the records mapped into rows and named; each report as a CSV table
                               (reusing the encoder of csvExport.ts); the records as entries for the search
  app/issue.ts                 Issuing and cancelling an invoice, finalizing a quote (ADR 0004): reserve the number,
                               write the PDF and the XRechnung once, the record with its hash, audit
  app/eInvoice.ts              XRechnung of an issued invoice (ADR 0005), written beside its PDF by issue.ts
  app/integrity.ts             The integrity check (ADR 0009): on opening a company, and on demand with every PDF
  app/customerAccount.ts       The invoices and payments of one customer mapped into the rows of the customer account
  app/vatStatus.ts             The VAT status of a day from the issued invoices (expenses have no snapshot; #70)
  app/ustva.ts                 Advance VAT return: the records of the company mapped into the domain, copy values, CSV
  app/zm.ts                    Summary report (ZM, R8): the issued invoices mapped into the domain, the check against Kz 21, copy values, CSV
  app/sending.ts               E-mail to the customer (F04): the mail as .eml with the PDF attached, or a mailto: link;
                               the text from the templates, a changed PDF is not sent, the audit line `send`
  domain/                      Pure logic, no I/O:
    check.ts                   Checker for form drafts, shared field checks (address, email, phone, IBAN, price, payment term)
    money.ts                   Cents, basis points, quantities, rounding, tax totals, parsing and formatting
    vat.ts, units.ts           VAT rates (§ 12 UStG), EU member states; units as UN/ECE Rec. 20 codes (e-invoice BT-130)
    dates.ts                   Calendar days as ISO strings (YYYY-MM-DD), without time zones
    iban.ts, taxIds.ts         IBAN/BIC, Steuernummer, USt-IdNr. (check digit)
    links.ts                   Which URLs may become a link (http: and https: only; https only for a statement link; the mailto: link of the sending, F04)
    sending.ts                 E-mail (F04): placeholders, the .eml file with the PDF (base64, RFC 2047 subject), mail checks
    tax/params/<year>.ts       Values that depend on the tax year, each with its legal source; tax/params/index.ts
                               picks the year (an unknown later year gets the last known one)
    tax/tradeTax.ts            Trade tax: the minimum multiplier of a year
    smallBusiness.ts           Small business scheme (§ 19 UStG): the day the limit is crossed, when the exemption ends, the refusal by invoice
                               date, the warning on the overview, the § 13b expense count; what is not verified is listed in its header
    payout.ts                  Payouts (platform income without an invoice): tax treatment chosen by the person, checks, net part
    ustva.ts                   Advance VAT return (R1): periods, due date, the fields of the form from invoices, payments and expenses
    zm.ts                      Summary report (R8): per recipient VAT ID the services and supplies of a period, VAT ID checks, due date, check against Kz 21
    numbering.ts               Number patterns of invoices and quotes ("RE-{YYYY}-{NNNN}", "AN-{YYYY}-{NNNN}")
    company.ts                 Company profile types, the form draft, checks per section, logo checks
    contact.ts                 Customers and suppliers: profile, form draft, checks, search
    bankAccount.ts             Bank and PayPal accounts: details, form draft, checks
    item.ts                    Catalogue of items and services: profile, form draft, checks, search
    document.ts                Lines of quotes and invoices: drafts, checks, totals per rate
    quote.ts                   Quotes: content, form draft, checks, what is missing before finalizing, search
    quoteVersions.ts           Quote versions: version numbers, what changed between two, the versions of a quote, how
                               often quotes were changed
    invoice.ts                 Invoices: content, tax treatment, form draft, checks, what is missing before issuing
    einvoice/                  E-invoice: the EN 16931 terms kontor fills (model.ts), and an issued invoice as such, with what
                               keeps it from being one (fromInvoice.ts)
    reports.ts                 Reports (F11): income per customer, expenses per category, open items, the year against the year
                               before; the same cash-basis rules as overview.ts, and sums that equal its totals
    vatStatus.ts               The VAT status on a day, from the status of the issued invoices around it (expenses have no snapshot; #70)
    search.ts                  Global search (F11): the words of a query against the fields of an entry, ordered by kind
  data/
    types.ts                   File formats (company.json, backups)
    schema.ts                  SCHEMA_VERSION, factories
    ids.ts                     Branded IDs (CompanyId, ContactId, AccountId, ItemId, DocumentId)
    clock.ts                   Hybrid clock for change timestamps
    validate.ts                Hand-written checks for everything read from the folder or browser storage
    migrations.ts              Upgrade per file kind, then validate
    merge.ts                   Field-level merge of company.json and the record files (a quote never merges with an invoice)
    integrity.ts               Record hash of an issued document, chain of the audit log, what the integrity check finds (ADR 0009)
    repository.ts              Repository interface, StorageError
    result.ts                  Result instead of exceptions
    export/cii.ts              An e-invoice as XRechnung XML (CII)
    persister.ts               Watches the store, writes changes (400 ms debounce), emergency copy in localStorage
    backup.ts                  The lines of the daily backup (JSONL, gzipped, made a chunk at a time)
    maintenance.ts             Daily backup (14 kept, 500 MB at most); the only place that removes files
    fs/FsRepository.ts         Repository on a FileSystemDirectoryHandle
    fs/handleStore.ts          The company folders of this browser (several handles, IndexedDB)
    fs/memoryFs.ts             In-memory folder (unit tests)
    fs/storageFs.ts            Folders in localStorage and their list (test mode of the e2e tests)
    fs/jsonFile.ts, fileNames.ts, permission.ts, support.ts
  pdf/                         PDF of quotes and invoices (@cantoo/pdf-lib, @cantoo/fontkit):
    content.ts                 What the document says, formatted in its language (German for now, F05); the footer
                               columns (`footerColumns`) are also the preview in the invoice settings (F26)
    layout.ts                  Where it goes: DIN 5008 form B, the lines table over several pages, footer (pure)
    render.ts                  The file: subset fonts, logo, metadata, sRGB output intent, missing characters
    assets.ts, assets/         The embedded font and ICC profile (sources and licences in assets/README.md)
  store/appStore.ts            State (zustand) and all actions
  store/prefs.ts               Per-browser settings: language, last company
  i18n/                        Texts in de and en
  features/                    setup (assistant), company (shared form fields, summary), shell (frame, switcher),
                               quotes, invoices, documents (line editor, totals, customer choice), contacts (list and
                               form), items (catalogue), reports (the four reports and the search), settings (with the bank accounts card), sending (the e-mail
                               card and form of an issued document), home, start
  components/                  Form fields, icon, toast, error boundary, language select, side panel with jump marks,
                               links to pages outside kontor
  lib/                         labels.ts (texts for error codes), sha256.ts
  styles/                      tokens.css, base.css, fonts.css, app.css
```

### Startup and companies

1. `boot()` checks the browser (`checkSupport`), then reads the list of known company folders (`handleStore`).
2. No entry: the setup assistant. Otherwise the last opened company (`prefs.lastCompany`) or the first one.
3. If the browser still has write permission, the company is loaded; otherwise "Continue with …" asks for permission (needs a click).
   Before its records are read, the window takes the Web Lock of the company (`app/companyLock.ts`, `kontor.company.<id>`) and holds it while the company is open. A second window of the same browser does not get it and shows that the company is open elsewhere (`busy`); "Open here" takes the lock over. The first window then writes what is pending, closes the company, shows that it was opened elsewhere and says so on the `BroadcastChannel` `kontor.session`; the new window waits for that (at most 3 s) and reads `company.json` again. This guards against a second tab, not against a second device.
4. Loading: `readCompany` (validated), the records of every kind (`loadContacts`, `loadItems`, `loadDocuments`, …; a broken file is left out and kept in `loadIssues` of the store), then the store, the persister, an emergency copy from an earlier session if it is newer, the logo and, once the page is idle, the daily backup (`app/backup.ts`; a failure shows in the sidebar). One toast sums up the load; the files that could not be read stay listed with their reason on the overview, the reports and the taxes (`LoadIssuesNotice`), and while there are any, no daily backup is written, so that the older, complete backups are not pushed out.
5. The switcher opens another company: it asks for permission first (while the click counts as a user gesture), then writes what is pending and closes the current company.

"Add company" runs the assistant while the current company stays open. A folder that already holds a company is opened directly. A folder that is empty becomes the company folder; in a folder that is not empty, a subfolder named after the company is created on "Finish". Nothing is written before "Finish": the logo first, `company.json` last, so a folder counts as set up only when it is complete.

### Data flow

1. The UI calls actions in `store/appStore.ts`. They change the state immediately and immutably.
2. `Persister` compares object references and queues what changed; objects that are saved are kept in a `WeakSet`.
3. After 400 ms it writes through the `Repository`. Repository operations return a `Result`; exceptions from the browser API are turned into results once, in `FsRepository`.
4. A failed write stays in the queue; the status in the sidebar offers "Try again" (which asks for the folder permission again when it was refused), a file held by another program (`locked`) or an unexpected failure is tried again by itself after 2 s, 10 s, 30 s, 1 and 2 minutes, and an emergency copy of the unsaved records is kept in `localStorage` (`kontor.unsaved.v2.<companyId>`, as `<HMAC-SHA-256>.<JSON>`, signed with the key of the folder from `Repository.copyKey()`, `.kontor/emergency-copy.key`) until the write succeeds. Every page under `file://` shares that storage (see SECURITY.md): at the next start, a copy without the folder's signature is removed and reported, unsigned copies of version 1 too, and even a signed copy brings back neither issued documents nor payments, dunnings and decisions on quotes (`recoverEmergencyCopy`). The signature is computed synchronously (`lib/hmac.ts`), because the copy is also written in `beforeunload`. When the browser cannot keep the copy (its storage is full), the sidebar says so. A change the folder refuses for good (`newerSchema`, `invalid`, `conflict`) waits apart: the other records are written, the status is "saved", and the sidebar lists the change with its reason and "Discard", which drops it and reads the company from the folder again. `flushWrites()` does not wait for such changes, so they do not stop issuing, payments, dunnings, sending or the export; the export of the folder offers to leave them out.
5. `saveCompany`, `saveContact`, `saveItem` and `saveDocument` compare the file's `lastModified` and size with the last read or write. If they differ in any way (also an older time), they read the file again and merge field by field (`merge.ts`, newer `fieldUpdatedAt` wins). A file of another record or a newer format version is never overwritten.
6. Deleting a contact, an item, a quote draft or an invoice draft sets `deletedAt` (a mergeable field with its own timestamp): the file stays, the record is hidden, and an edit made elsewhere later does not bring it back.
7. Bank accounts are a list in `company.json` (`bank`), merged as one field: when two devices change accounts at the same time, the later change wins for the whole list. Removing an account sets its `deletedAt`; it stays in the list, because payments will refer to it by ID. The default account cannot be removed.

### Boundary rules

- Everything read from a company folder, a backup, IndexedDB or `localStorage` is checked (`validate.ts`, via `migrate`). Wrong types and unknown values are errors; unknown top-level fields are kept and written back. `fieldUpdatedAt` keeps only known keys.
- Checks are structural plus what other code relies on for safety: IDs (`isValidId`), the logo file name (must match its hash and type), the number patterns (they produce file names). A value that is wrong but safe (an IBAN with a wrong check digit) passes and is reported by the forms.
- `switch` over a union must be exhaustive (`@typescript-eslint/switch-exhaustiveness-check`), and a promise must be awaited, returned or explicitly discarded with `void` (`@typescript-eslint/no-floating-promises`). Both apply to `src/` and are type-aware.

## Data format (schema version 17)

The format is described for people who keep their data, in [docs/data-format.md](docs/data-format.md). What follows is the detail for the code.

kontor writes `company.json`, `contacts/`, `items/`, `documents/` (with `documents/issued/` and `documents/quotes/`), `payments/`, `expenses/`, `payouts/`, `numbering/`, `audit/`, `assets/` and `backups/`. The rest of the layout is planned (see [roadmap](docs/roadmap.md)):

```text
<company folder>/
  company.json            { schemaVersion, id, name, owner, address, contact, logo, tax, invoiceDefaults, bank, createdAt, fieldUpdatedAt }
  assets/logo-<hash>.<ext> logo files, named after the start of their SHA-256, never overwritten
  backups/<YYYY-MM-DD>.jsonl.gz gzipped JSON lines: { kind: 'backup', schemaVersion, createdAt }, then { kind, record } per record (`BackupLine`);
                          earlier versions wrote backups/<YYYY-MM-DD>.json { schemaVersion, createdAt, company, contacts, … }
  contacts/<id>.json      customers and suppliers, file name = contact ID; other names (conflict copies) are not read
  items/<id>.json         catalogue of items and services, named like contacts
  documents/<id>.json     quotes, invoices and cancellation invoices, named like contacts
  documents/issued/<nr>.pdf  the PDF of an issued invoice, named after its number, written once (XML planned)
  documents/quotes/<nr>.pdf  the PDF of a finalized quote, the same way
  numbering/<range>.json  range `invoice` or `quote`: { schemaVersion, range, counters: [{ key, last }], reservations: [...] }
  payments/<id>.json      money received for an issued invoice, named like contacts (see below)
  dunnings/<id>.json      dunnings (Mahnungen) of an issued invoice, named like contacts; never changed (see below)
  quoteStatus/<id>.json   the decision of the customer on a finalized quote (accepted or declined, with its date); never changed, only removed (soft delete), see below
  expenses/<id>.json      what the business paid for, edited like an item, removed by soft delete; `receipt` is the receipt (see below)
  payouts/<id>.json       income without an invoice of kontor (platform payouts), edited like an expense, removed by soft delete (see below)
  belege/<year>/<id>-<name>  the receipt files of the expenses of that year, never overwritten (see below)
  eingang/                inbox: files waiting to be assigned (F06)                 (planned)
  audit/<YYYY-MM>.jsonl   one JSON line per action ({ at, action: 'issue' | 'cancel' | 'issueQuote' | 'recordPayment' | 'deletePayment' | 'dunning' | 'send' | 'quoteDecision' | 'deleteQuoteDecision' | 'bookPayout' | 'changePayout' | 'deletePayout', documentId, number, files, device, payment?, dunning?, send? }), only appended; `payment` is { id, date, amount } for the two payment actions, `dunning` is { id, level, date, amount } for a dunning, where amount is what it adds to the claim; `quoteDecision` and `deleteQuoteDecision` are { id, decision, date } for a decision on a quote recorded or removed (F21); `send` is { kind, channel, to, dunningId } for a mail that was prepared (`kind`: invoice, cancellation, quote or dunning; `channel`: eml or mailto), and `files` names the PDF it attached with its SHA-256 (a letter has none). `issue`, `cancel` and `issueQuote` also have `recordSha256` (the hash of the record as written, see below) and `totals` { net, vat, gross } in cents. The repository adds `prev` to every line: the SHA-256 of the canonical JSON of the line before it in the log (of its text when it is no JSON), across the month files in order, `null` for the first line of the log (ADR 0009). Appends run one at a time per open folder and read the file right before writing it. The audit lines have no schema version; the integrity check (`src/app/integrity.ts`) reads them back, checks each one at the boundary (`src/data/integrity.ts`) and uses only `prev` and, of the lines about issuing, the document, the number and the record hash, so a new action needs no migration
  exports/                generated exports, such as the ZIP of the company folder (F12, planned). The CSV export of the lists (F35) is a download and writes nothing to the folder.
```

`company.json` in detail (types in `src/domain/company.ts`, `src/domain/bankAccount.ts` and `src/data/types.ts`):

| Field | Content |
| --- | --- |
| `address` | `street`, `postalCode`, `city`, `country` (ISO code) |
| `contact` | `email`, `phone` (may be empty) |
| `logo` | `null` or `{ file, type, sha256 }` |
| `tax.vat` | `{ kind: 'smallBusiness' }` or `{ kind: 'regular', method: 'cash' \| 'accrual', period: 'monthly' \| 'quarterly' \| 'yearly', permanentExtension }` |
| `tax.business` | `{ kind: 'freelance' }` or `{ kind: 'trade', municipality, multiplierPercent }` |
| `tax.taxNumber`, `tax.vatId` | at least one is set |
| `bank` | `{ defaultAccountId, accounts }`; `defaultAccountId` is an active account of the list |
| `bank.accounts[]` | `{ id, kind: 'bank', name, holder, iban (normalized), bic (may be empty), deletedAt }` or `{ id, kind: 'paypal', name, email, deletedAt }`; `name` may be empty; at most 50, removed ones included |
| `invoiceDefaults` | `numberPattern` (invoices), `quotePattern` (quotes; the form requires it to differ from `numberPattern`), `contactPattern` and `itemPattern` (the numbers a new contact or item starts with; counters only, no date, F28), `paymentTermDays`, `footer` (free text below the columns), `footerParts` (`{ address, phone, email }`, booleans: which of these the footer columns show, F26; the tax numbers and the account always stand) |
| `fieldUpdatedAt` | timestamp per top-level field, for the merge |

A contact file (`contacts/<id>.json`, types in `src/domain/contact.ts`) has `kind` (`company` or `person`), `roles` (`customer`, `supplier`), `name`, `nameLine2`, `contactPerson`, `customerNumber` (unique among active contacts), `address` (`null` or complete), `contact` (`email`, `phone`), `vatId` (EU), `leitwegId`, `orderReference` (default PO number), `language` (`de` or `en`, the language of its documents; `de` by default, F05), `paymentTermDays` (`null` = company default), `notes`, `createdAt`, `deletedAt` and `fieldUpdatedAt`. Contacts were added in schema version 1 as a new kind of file; no existing file changed, so the version stayed.

An item file (`items/<id>.json`, types in `src/domain/item.ts`) has `number` (unique among active items, may be empty), `name`, `description`, `unit` (a code of UN/ECE Recommendation 20 from `src/domain/units.ts`, for example `HUR` for hour), `netPrice` (integer cents, not negative), `vatRate` (basis points: `1900`, `700` or `0`), `createdAt`, `deletedAt` and `fieldUpdatedAt`. Items were added in schema version 2 as a new kind of file; an app that does not know them leaves the folder alone. A new unit code or rate is a format change: older apps would refuse the file.

A contact or an item that an import made carries `importBatchId` (schema version 14): the ID of the import, `null` for a record typed in. An import is taken back by removing every record with its ID (`undoContactImport`, `undoItemImport`: a soft delete each). The importer (`src/data/import/`) reads CSV and Excel with the limits of the roadmap's importer rules; the rules that map columns to fields and check each row are in `src/domain/import.ts` and use the checks of the forms.

A payout file (`payouts/<id>.json`, type `PayoutFile` in `src/data/types.ts`, the rules in `src/domain/payout.ts`) is income that arrives without an invoice of kontor, for example the payout of Apple, Google, Stripe or PayPal. It has `date` (`YYYY-MM-DD`, the day the money arrived: the EÜR counts income when it is received), `accountId` (an account of `company.json`, which may have been removed since), `amount` (integer cents, more than 0, in euros; foreign currencies are F15), `payerId` (a contact, the payer), `period` (the month the payout covers as `YYYY-MM`, or empty), `taxTreatment`, `vatRate` (`1900`, `700` or `0`; always `0` unless the treatment is `domesticTaxed`), `statementUrl` (empty or an https link; the file of the statement is not kept, the receipts of expenses are tied to the expense), `note`, `createdAt`, `deletedAt` and `fieldUpdatedAt`. The tax treatment is chosen by the person and never guessed: `domesticTaxed` (German payer, VAT inside the amount; only the net part is income), `euB2bNotTaxable` (§ 3a Abs. 2 UStG; the payer needs a plausible VAT ID of another EU state, checked with `isPlausibleEuVatId`), `thirdCountryB2bNotTaxable`, `smallBusiness` (only for a small business) or `platformCollectsVat` (a manual treatment with a warning, epic #30 question 1). A small business cannot pick `domesticTaxed`, a company with regular VAT not `smallBusiness`. Except for `domesticTaxed` the whole amount is income (`payoutNet`). A payout is edited like an expense: every field is merged one by one, and a deletion wins. It counts in the overview, in the income report per payer and in the customer account of the payer (beside the account, without changing its balance), but not in the turnover that is compared with the small business limits (open question 2 of #30) and not in the UStVA (#34). Each booking appends a line to the audit log: `{ at, action: 'bookPayout' | 'changePayout' | 'deletePayout', payout: { id, date, amount, payerId, taxTreatment }, device }`; such a line has no `documentId`, `number` or `files`. Payouts were added in schema version 17 as a new kind of file.

An expense file (`expenses/<id>.json`, type `ExpenseFile` in `src/data/types.ts`, the rules in `src/domain/expense.ts`) is what the business paid for. It has `date` (`YYYY-MM-DD`, the day it was paid: the EÜR counts expenses when they are paid), `supplier` (free text), `reference` (the receipt number of the supplier, may be empty), `gross` (integer cents, more than 0, VAT included), `taxTreatment` (`domestic`, `euReverseCharge`, `thirdCountry` or `noVat`), `vatRate` (`1900`, `700` or `0`; always `0` unless the treatment is `domestic`), `category` (free text, may be empty), `accountId` (an account of `company.json`, which may have been removed since, or `null` for cash or another payment), `note`, `createdAt`, `deletedAt` and `fieldUpdatedAt`. It is edited like an item: every field is merged one by one, and a deletion wins. The VAT inside the gross amount is the difference to the net amount, rounded once (`splitGross`), and only for `domestic`. Expenses were added in schema version 13 as a new kind of file. `receipt` (schema version 15) is `null`, or `{ kind: 'file', year, name, type, size, sha256 }` for a file of `belege/<year>/<name>` (`type` is `application/pdf`, `image/png` or `image/jpeg`; `name` is the expense ID, a dash, and the original name without its extension, cleaned of the characters a file name cannot hold, plus the extension of the type), or `{ kind: 'link', url }` for an http or https link. A file is copied when the receipt is attached and never overwritten: the same bytes under that name are kept, other bytes are a conflict, and a second receipt of the expense gets the start of its SHA-256 in its name. Opening a receipt checks its size and SHA-256 first. Removing a receipt keeps its file. Each attach and detach appends a line to the audit log: `{ at, action: 'attachReceipt' | 'detachReceipt', expenseId, receipt, device }`, with `receipt` as the file (`year`, `name`, `sha256`) or the link (`url`); such a line has no `documentId`, `number` or `files`.

A document file (`documents/<id>.json`, types in `src/data/types.ts`, `src/domain/quote.ts`, `src/domain/invoice.ts` and `src/domain/document.ts`) is a quote or an invoice, told apart by `kind`. Both have `customerId` (a contact), `date` (`YYYY-MM-DD`), `subject`, `introText`, `closingText`, `lines`, `createdAt`, `deletedAt` and `fieldUpdatedAt`. A line has `name`, `description`, `quantity` (thousandths, not 0, negative for a deduction), `unit`, `unitPrice` (cents, not negative) and `vatRate`; its amount stays within 999,999,999.99 €, so every total is an exact integer. The lines are one mergeable field.

- `kind: 'quote'` adds `validUntil`.
- `kind: 'invoice'` adds `service` (`{ kind: 'date', date }` or `{ kind: 'period', start, end }`), `paymentTermDays` (0 to 365; the due date is the date plus the term), `accountId` (an account of `company.json`, possibly removed since), `taxTreatment` (`standard`, `reverseCharge`, `intraCommunitySupply` or `notTaxable`; always `standard` for a small business), `orderReference` (BT-13), `leitwegId` (BT-10) and `quoteId` (the quote it was made from, or `null`; not mergeable, it never changes).

An invoice also has `issued`: `null` for a draft, or `{ number, counter, counterKey, issuedAt, snapshot, pdf: { file, sha256 }, xml: { file, sha256 } | null, recordSha256 }` once issued (ADR 0004). `snapshot` holds the company profile, the customer profile and the account details at that time; `pdf.file` must be `<number>.pdf`. `xml` (schema version 21, ADR 0005) is the XRechnung, `<number>.xml`; `null` when the invoice could not be one, for a document issued before version 21, and always for a quote. `recordSha256` (schema version 20, ADR 0009) is the SHA-256 of the canonical JSON (keys sorted, no whitespace, `canonicalJson` in `src/data/integrity.ts`) of the record as written, without `schemaVersion` and without `recordSha256` itself; `null` for a document issued before version 20. `loadDocuments` recomputes it from the file content before migration and reports a mismatch (`changed`); the document is loaded anyway. `issued` is not a mergeable field: an issued invoice wins over a draft as a whole, the repository never writes over a record that the folder holds as issued (not even with itself), and two different numbers for one invoice stop the save (`conflict`). The store neither changes nor deletes an issued invoice. A quote has `issued` as well: `null` for a draft, or the same object once it is finalized, with its PDF in `documents/quotes/`; it follows the same rules. A quote also has `revises`: `null` for a first version, or for a new version `{ id, number, date, firstNumber, version }` of the finalized quote it replaces (`version` from 2); once finalized, its number must be `<firstNumber>-<version>`. `revises` is not mergeable: it never changes. The repository never merges a quote with an invoice of the same ID; such a save stops. Documents were added in schema version 2 as a new kind of file, invoices in version 3, issuing in version 4, cancelling in version 5, finalizing quotes in version 6.

An invoice also has `cancels`: `null`, or for a cancellation invoice `{ id, number, date }` of the issued invoice it cancels. A cancellation is issued as soon as it is made, so a file with `cancels` and without `issued` is refused. Its ID is a UUID derived from the invoice's ID (`cancellationId`, SHA-256, version 8 of RFC 9562), so an invoice has at most one cancellation, also when two attempts or two devices make it. The cancelled invoice itself does not change: it counts as cancelled because a document cancels it (`cancellationOf`).

Issuing (`src/app/issue.ts`) reads `numbering/invoice.json` and the files in `documents/issued/`, takes the next counter of the key (the year of the invoice date when the pattern contains `{YYYY}` or `{YY}`, otherwise `all`) as one more than the highest counter known from the range file, its reservations and the issued invoices, and stops when the formatted number is taken already. It writes the reservation (number, document ID, device, time), reads the file back and checks that the reservation holds, then writes the PDF (never replacing a file), saves the invoice and appends the audit line. A second attempt for the same invoice finds its reservation and its file and goes on with them. The device is a random ID of the browser (`localStorage` `kontor.device.v1`).

When a company is opened, `checkOpenedCompany` (`src/app/integrity.ts`, ADR 0009) checks in the background, without reading the PDFs: the record hashes from the load, each issued record against its line in the audit log (`recordDiffersFromLog`, `recordMissing`), that the PDF of every issued document is there, the files in `documents/issued/` and `documents/quotes/` that no issued record owns (a number reserved for a document that is not issued yet is an interrupted issue and not reported), the files in `audit/` that are no month files, and the chain of the log. It reads the log before it takes the documents from the store, and the PDFs and range files after, so that a document issued meanwhile is no finding. Settings → App runs the same check with the SHA-256 of every PDF (`checkIntegrityNow`). The findings are in the store (`integrity`) and shown by `IntegrityNotice` (overview, reports, taxes) and `IntegrityMark` (the issued document); no file is changed.

Finalizing a quote (`issueQuote` in the same file) needs a customer, at least one line and a validity that has not run out (`quoteProblems`). It goes the same way in the quote range: `numbering/quote.json`, the pattern `quotePattern`, the PDF in `documents/quotes/`, the snapshot with the company's default account (the one the quote's footer shows), and an audit line with `action: 'issueQuote'`. The two ranges have their own counters and folders, so they never block each other. A new version is numbered `<firstNumber>-<version>` with the counter of its first number (the highest counter of the range file never goes back), and it cannot be finalized once the quote it replaces has another finalized version (`replacedAlready`).

Cancelling (`cancel` in the same file) makes the cancellation of an issued invoice (`cancellationContent`): the lines with the opposite quantity, the service, tax treatment and references of the invoice, no texts, dated today but never before the invoice. It is issued like an invoice, with the next number of the invoice range and the snapshot of the cancelled invoice, so it reverses exactly what the invoice said; the audit line has `action: 'cancel'` and `cancels: { documentId, number }`. Calling it again returns the cancellation issued before.

A payment (`payments/<id>.json`, type `PaymentFile` in `src/data/types.ts`, the rules in `src/domain/payment.ts`) is money that arrived for an issued invoice. It has `invoiceId` (the invoice), `date` (`YYYY-MM-DD`, the day the money arrived, which does not have to match the invoice date: the EÜR is cash-based), `amount` (integer cents, from 1 to 99,999,999,999), `accountId` (an account of `company.json`; it stays when the account is removed later), `note` (up to 200 characters), `createdAt`, `deletedAt` and `fieldUpdatedAt`. A payment never changes. Only its deletion is a change (a soft delete), and the merge keeps a deletion made on another device. Every payment is a file of its own, so two devices that record payments for the same invoice never overwrite each other. Only an issued invoice takes a payment, and not a cancellation or a cancelled invoice; the payments made before a cancellation stay visible and are not refunded by the app. The open amount of an invoice is its gross amount less the active payments and is never below 0 (`openAmount`); its state is open, partly paid, paid or cancelled (`paymentStateOf`), and it is overdue when something is open after the due date (`isOverdue`). `recordPayment` and `removePayment` (`src/app/payments.ts`) check the invoice and the amount again against the state of the folder, because another device may have recorded a payment in the meantime, then write the payment file and append the audit line.

A dunning (`dunnings/<id>.json`, type `DunningFile` in `src/data/types.ts`, the rules in `src/domain/dunning.ts`) is a letter of an issued invoice that went out: its `level` (`reminder`, `level1`, `level2` or `level3`), `date`, `debtor` (`business` or `consumer`, from the customer's kind at issue), the `open` amount it was made on, `interestFrom`, `interest`, `flatFee` (40 € once for a business customer), `fee` (typed in, 0 for none), `payBy` (the date plus 14 days) and `createdAt`. A dunning is never changed and never deleted. Its interest is counted for the days from `interestFrom` to its date at the base rate of each day (`BASE_RATES` in `src/domain/tax/params/baseRate.ts`, § 247 BGB, valid from each announcement and not past the half year of the last one: `baseRatesKnownUntil()`; interest for later days is refused as `rateUnknown` until the table has the next announcement) plus 9 points for a business customer or 5 points for a consumer (§ 288 BGB), rounded per period. The claim of an invoice is its open amount plus the interest, fees and flat fees of all its dunnings (`claimTotal`). A dunning needs an overdue invoice that is not cancelled, a date not before the last dunning and not in the future, and a base rate for every day it counts; `planDunning` reports every reason it is refused. `issueDunning` (`src/app/dunning.ts`) writes the file and appends the audit line `dunning`.

A decision of the customer on a finalized quote (`quoteStatus/<id>.json`, type `QuoteStatusFile` in `src/data/types.ts`, the rules in `src/domain/quoteStatus.ts`, F21) has `quoteId`, `decision` (`accepted` or `declined`), `date` (the day the customer decided, not after today and not before the quote), `createdAt`, `deletedAt` and `fieldUpdatedAt`. It never changes; removing it is a soft delete, and only the deletion is merged. A quote takes one decision at a time: a second one is refused until the first is removed (`alreadyDecided`), and a quote that a later version replaced, or a draft, takes none. Two devices can record different decisions; the one created later counts (`activeDecision`). The state of a quote is `draft`, `open` (finalized, no decision), `accepted` or `declined`. The quote itself does not change (ADR 0004). `decideQuote` and `removeQuoteDecision` (`src/app/quoteStatus.ts`) write the file and then the audit line `quoteDecision` or `deleteQuoteDecision`.

Sending (F04, `src/app/sending.ts`, `src/domain/sending.ts`): kontor prepares an e-mail to the customer for an issued invoice, its cancellation, a finalized quote or a dunning, and never sends one. The text comes from the templates `send.tpl.*` in `src/i18n` (German, like the documents), with the document's values in braces (`{Rechnungsnummer}`, `{Fälligkeit}`, …), filled in once by `fillTemplate`, which does not fill a value again. The form changes the text per mail, and the change is not saved. There are two ways out: an `.eml` file (`buildEml`: a multipart message with the text and the PDF in base64, `X-Unsent: 1` so that Outlook and Thunderbird open it as a draft, the subject as RFC 2047 words, CRLF lines) or a `mailto:` link (`mailtoHref` in `src/domain/links.ts`, the one exception to the href rule; the text is left out above 2,000 characters, the subject stays), for which the PDF is downloaded beside it. The PDF of an invoice, a cancellation or a quote is its stored file, checked against its SHA-256; a file that changed since it was issued is not sent. A dunning letter is not a stored file: `dunningContent` and `makeDunningPdf` make it from the dunning record and the snapshot of its invoice, so a letter made again says the same, though its bytes can differ (the creation date). A letter about a cancelled invoice and a draft are refused. Each prepared mail appends the audit line `send`.

App-wide data is not in a company folder: the list of folder handles (IndexedDB `kontor`, store `companies`), the last company and the language (`localStorage` `kontor.prefs.v1`).

### Migrations

To change a file format, increase `SCHEMA_VERSION` in `data/schema.ts` and add `{ from: n, up(raw) }` for every file kind in `data/migrations.ts`. Files are upgraded when read and saved in the new version on the next write. A file from a newer version stops loading with a message, so an older app never overwrites it. `tests/unit/migrations.test.ts` contains a template for testing a step before it is added.

| Version | Change |
| --- | --- |
| 1 | First format; contacts were added in it as a new kind of file |
| 2 | `company.json`: the one bank account `{ holder, iban, bic }` becomes `bank.accounts[0]` with the fixed ID `account-1` and is the default (two devices that upgrade the same file get the same ID). Contact files are unchanged. Item and document files are new. |
| 3 | Document files can be invoices (`kind: 'invoice'`). No existing file changes; every kind gets `unchanged(2)`. An app of version 2 refuses the files of version 3 instead of overwriting them. `notTaxable` joined the tax treatments before version 3 was released, so it did not get a version of its own. |
| 4 | Invoices can be issued: a draft of version 3 gets `issued: null`; the other kinds get `unchanged(3)`. Range files (`numbering/`) are a new kind of file. An app of version 3 refuses the files of version 4, so it can never edit an issued invoice as a draft. |
| 5 | Invoices can be cancelled: every invoice of version 4 gets `cancels: null`; the other kinds get `unchanged(4)`. An app of version 4 refuses the files of version 5, so it never shows a cancelled invoice as open. |
| 6 | Quotes get numbers and versions: `company.json` gets `invoiceDefaults.quotePattern` (`AN-{YYYY}-{NNNN}`), and a quote of version 5 gets `issued: null` and `revises: null`. The company in the snapshot of an issued invoice is a company profile and gets the quote pattern as well, so that it passes the same checks; nothing else of the invoice changes, and its PDF is not touched. Range files may be of the range `quote`; contacts, items and range files get `unchanged(5)`. An app of version 5 refuses the files of version 6, so it never edits a finalized quote as a draft. |
| 7 | Payments: a new kind of file (`payments/`). No existing file changes; every kind gets `unchanged(6)`. An app of version 6 refuses a payment file instead of dropping it. The daily backup holds the payments as well. |
| 11 | Decisions of the customer on a finalized quote (`quoteStatus/`, F21): a new kind of file. No existing file changes; every other kind gets `unchanged(10)`. An app of version 10 refuses a decision instead of dropping it. |
| 10 | Contacts and items get their numbers from a pattern (F28): `company.json` gets `invoiceDefaults.contactPattern` (`K-{NNNN}`) and `itemPattern` (`A-{NNNN}`), and the company in the snapshot of an issued document gets them as well. No other file changes; every other kind gets `unchanged(9)`. An app of version 9 refuses a company with these patterns instead of dropping them. |
| 9 | Contacts get the language of their documents (`language`, `de` for existing contacts). The customer in the snapshot of an issued document gets it too (`de` for existing documents). No other file changes; every other kind gets `unchanged(8)`. An app of version 8 refuses a contact or a document with a language instead of dropping it. |
| 8 | Dunnings: a new kind of file (`dunnings/`). No existing file changes; every kind gets `unchanged(7)`. An app of version 7 refuses a dunning file instead of dropping it. The daily backup holds the dunnings as well. |
| 13 | Expenses: a new kind of file (`expenses/`). No existing file changes; every other kind gets `unchanged(12)`. An app of version 12 refuses an expense instead of dropping it. The daily backup holds the expenses as well. |
| 14 | Contacts and items get `importBatchId`, the import they came from (`null` for records typed in). Every other kind gets `unchanged(13)`. An app of version 13 refuses a contact or an item of version 14, so it never drops a batch. |
| 15 | Expenses get `receipt` (`null` when there is none). Every other kind gets `unchanged(14)`. An app of version 14 refuses an expense with a receipt, so it never drops one. |
| 16 | The footer shows the parts of the master data the company chooses (F26): `company.json` gets `invoiceDefaults.footerParts` (all three `true` for existing companies, as their documents showed everything), and the company in the snapshot of an issued document gets it too, so that a dunning letter made later from the snapshot still prints the footer as before. Every other kind gets `unchanged(15)`. An app of version 15 refuses a company with the choice, so it never drops it. |
| 17 | Payouts: income without an invoice of kontor, a new kind of file (`payouts/`). No existing file changes; every other kind gets `unchanged(16)`. An app of version 16 refuses a payout instead of dropping it. The daily backup holds the payouts as well. |

## Tests

- **Unit** (`tests/unit`): domain checks (company, contacts, accounts, items, quotes, invoices and what they need before issuing, payments: paid and open amounts that add up to the gross amount (property), states, overdue, the checks of a payment in the language of the form), totals per rate and tax treatment, quantities and dates, validation, migrations (including a file of version 1), repository (merge, assets, backups) on an in-memory folder, persister including the error path, handle store on `fake-indexeddb`, i18n completeness, the PDF (its content per document and tax treatment, wrapping and page layout with a property test that no text runs into the footer, and a rendered file with real fonts: metadata, output intent, embedded subsets, missing characters), issuing on an in-memory folder (numbers per year, a range file that fell behind, a taken number, a second attempt after an interruption, a reservation that does not hold), cancelling (the next number, the master data of the invoice, once per invoice, a second attempt; a property test that the totals are reversed exactly), finalizing quotes (a range and a folder of their own, numbers per year, what a quote needs, a second attempt), quote versions (numbers with a suffix and the counter of the first, one version at a time, what changed between two, chains with loops from other devices, how often quotes were changed), and that an issued invoice or a finalized quote is never overwritten; recording and removing payments on an in-memory folder (the file, the audit line, partial payments, a payment above the open amount refused, no payment on a draft, a cancelled invoice or a cancellation, a removed payment counting as no payment), payment files on the folder (saved and read, a broken file reported, a deletion from another device kept), and the payments the persister writes or keeps in the emergency copy. The VAT reference scenarios (`tests/fixtures/vat`, run by `tests/unit/vatScenarios.test.ts`): worked examples with exact cents for the advance return (19 % and 7 % with half cents, supplies into Kz 41, 21, 45 and 60, quarter and month boundaries, cash against accrual, a small business, expenses without German input tax) and the small business limits, each with its paragraph and URL in a comment and what could not be verified marked as such, a property test that net plus tax is the gross amount for any rate and amount, the summary report (ZM) built from invoices, and the scenarios that wait for payouts or § 13b expenses as `it.todo`. The summary report (`tests/unit/zm.test.ts`, `zmApp.test.ts`): quarter and month boundaries, several recipients, a small business, cancellations, supplies against services, the VAT ID checks, the due date, whole euros, and properties that the quarters add up to the year and that the services equal Kz 21.
- **Property-based** (fast-check): money sums and rounding, gross/net splits, parsing and formatting, IBAN check digits, profile normalization. CI uses a fixed seed (`CI` is set); locally the seed is random. `FC_SEED=<seed>` repeats a failing run, `FC_RUNS=<n>` runs more cases.
- **E2E** (`tests/e2e`): the real build under `file://`. The assistant with all checks, the written folder, a folder that is not empty, an existing company folder, two companies with switching and reload, settings, English, contacts (checks, search, filter, edit, soft delete, reload, separate per company), bank accounts (checks, default, removal, reload), a company folder of version 1 that is upgraded, the catalogue (checks, search, edit, delete, reload, English prices, small business) unsaved items restored from the emergency copy, quotes (lines from the catalogue and free lines, totals per rate, checks per line, order, edit, delete, reload, small business, expired, the PDF with an SVG logo), and invoices (defaults from the customer, period of service, tax treatment, due date, what is missing before issuing, edit, delete, reload, the PDF download, an invoice made from a quote, small business, issuing with the files in the folder and the read-only view), finalizing a quote (what is missing, the number, the final PDF and the files in the folder, the read-only view, an invoice and a copy made from it), and quote versions (a new version with a suffix, the links between the versions, what changed, how often quotes were changed), and dunnings (the base rate of each half year and the interest across a change of it, the flat fee once, the levels and the reasons a dunning is refused, the claim, the property that the interest does not depend on splitting a period), and customer accounts (the entries in date order with the balance after each, a credit after a cancellation, overdue, the balance equal to the open amounts of the invoices as a property test), and payments (a part payment leaves the rest open, the list shows the state and counts the open invoices, a payment above the open amount is refused, a removal asks first and reopens the amount, the audit log). Dunnings (an overdue invoice: the preview of the reminder with its interest and the flat fee, the reminder recorded with its interest and the log). Sending (an issued invoice and a dunning: the form filled in from the document, the .eml file with the PDF attached and its audit line, the mailto: link with the PDF downloaded beside it, the audit log of both).

Test mode: the native folder picker is replaced by folders in `localStorage` (`data/fs/storageFs.ts`), and the list of companies is kept in `localStorage` too. `window.__e2e` provides `flush()` (wait for pending writes) and `nextFolder(name)` (the next folder picker returns this folder). Only active when `window.__kontorE2E` is `true` before the app's script runs: the `test` exported by `tests/e2e/helpers.ts` sets it with `addInitScript` in every page, so every spec imports `test` from there (ESLint refuses the one of `@playwright/test`). No URL parameter switches it on, so a link cannot make the app keep a company in `localStorage`, which every `file://` page can read (#83); `tests/e2e/testMode.spec.ts` checks that.
