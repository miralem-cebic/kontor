# Dependencies

Every third-party package is attack surface and upgrade work, so each one is listed here with what it is for and the
native alternative that was considered (rule `GEN-012` of [engineering-baseline](https://github.com/miralem-cebic/engineering-baseline)).
Owner of every entry is the maintainer named in `.github/CODEOWNERS`. A new dependency is added to this list in the
same pull request; one that is removed from `package.json` is removed here too.

## Runtime

The build bundles these into the single script of `dist/index.html`. They ship with every release, and the release
lists them in its CycloneDX SBOM (`kontor-<version>.cdx.json`).

| Package | Purpose | Native alternative considered |
| --- | --- | --- |
| `react`, `react-dom` | User interface | DOM APIs by hand: no components, no declarative updates, much more code for every form and list |
| `zustand` | State store; `src/store/appStore.ts` owns every state change | React context with `useReducer`: re-renders every consumer on every change, and actions outside components need extra plumbing |
| `date-fns` | Date formatting in German and English (`src/i18n/`), file names of the backups | `Intl.DateTimeFormat`: no pattern strings such as `yyyy-MM-dd`, so the formats would differ by browser locale |
| `@cantoo/pdf-lib` | PDF of quotes, invoices, cancellations and dunning letters; ZUGFeRD / Factur-X as PDF/A-3 (ADR 0005) | None: browsers can print to PDF but cannot write a PDF file with embedded fonts, attachments and XMP. `@e-invoice-eu/core` was rejected in ADR 0005 (needs `unsafe-eval` and network) |
| `@cantoo/fontkit` | Embeds the fonts into the PDF as subsets, for `@cantoo/pdf-lib` | None: pdf-lib needs a fontkit instance to embed any font other than its 14 standard fonts, which only cover WinAnsi characters |
| `@fontsource/inter` | Inter for the interface, embedded as a `data:` URL in the CSS (Latin subset) | A system font stack: looks different on every system; a web font from a CDN is refused by the CSP (`connect-src 'none'`) |
| `@expo-google-fonts/inter` | Inter as static TTF files (full character set) for the PDFs | The WOFF files of `@fontsource/inter`: fontkit cannot subset them (ADR 0005) |

## Development

None of these ship: they build, check and test the app.

| Package | Purpose | Native alternative considered |
| --- | --- | --- |
| `typescript` | Strict type check (`npm run typecheck`, before every build) | None: Vite strips types but does not check them |
| `vite`, `@vitejs/plugin-react` | Production build as one classic script for `file://`, dev server | None: browsers cannot load TypeScript or JSX, and the app must be one script without `type="module"` |
| `eslint`, `@eslint/js`, `typescript-eslint`, `eslint-plugin-react-hooks`, `globals` | Zero-warning lint with type-aware rules and the rules of hooks | None: `tsc` has no lint rules such as floating promises or exhaustive switches |
| `@types/node`, `@types/react`, `@types/react-dom` | Types for Node (scripts, configs, tests) and React | None |
| `vitest` | Unit tests (`tests/unit`) | `node:test`: no Vite transform, so no TSX and no `?inline` imports of fonts and the ICC profile as in the build |
| `fast-check` | Property-based tests (money, rounding, parsing, IBAN check digits) | None: `node:test` and Vitest have no generators or shrinking, and hand-written generators would need their own tests |
| `fake-indexeddb` | IndexedDB in unit tests of the folder handle store | None: Node has no IndexedDB |
| `@playwright/test` | End-to-end tests against `dist/index.html` in the installed Chrome | None: no other way to drive a real Chrome over `file://` |
| `playwright-core` | Opens `dist/index.html` for `npm run check:file` | None, see `@playwright/test` (the same package without the test runner) |
| `markdownlint-cli2` | Markdown lint, the same tool and rules as the CI job `markdown-lint` | None |

## Pinned on purpose

| Package | Held at | Why |
| --- | --- | --- |
| `typescript` | `~6.0` | The peer range of `typescript-eslint` is `<6.1.0`; with a newer TypeScript `npm ci` fails with `ERESOLVE` |

Dependabot does not propose what is held back (an `ignore` entry in `.github/dependabot.yml`). Remove the entry together with the row.
