# Dependencies

Why each package in `package.json` is there, and which native alternative was weighed against it. The owner of every dependency is the maintainer, [@miralem-cebic](https://github.com/miralem-cebic) (see `.github/CODEOWNERS`): he decides on adding, updating and removing packages.

The rule of [CLAUDE.md](../CLAUDE.md) holds: the app has no runtime dependency beyond those listed here, and it loads nothing over the network. Add a row before adding a package, and remove the row with the package.

## Runtime dependencies

These are bundled into `dist/assets/app.js`, so every user runs them. The SBOM of a release lists them with their own dependencies (`kontor-<version>.cdx.json`).

| Package | Purpose | Native alternative considered |
| --- | --- | --- |
| `react`, `react-dom` | The user interface: components, state per form, rendering | Plain DOM APIs or web components: possible, but the app has dozens of forms and lists with derived state, and every one would need its own update code |
| `zustand` | The store of the app (`src/store/appStore.ts`, `src/store/prefs.ts`, `src/app/session.ts`): state, actions and selectors | React context with `useSyncExternalStore`: possible; zustand is about 1 KB and re-renders only the components whose selection changed |
| `date-fns` | Dates in fixed patterns such as `dd.MM.yyyy` in German and English (`src/i18n/index.ts`), the date in backup names (`src/data/maintenance.ts`) | `Intl.DateTimeFormat`: localizes, but has no fixed patterns; only `format` and two locales are bundled |
| `@cantoo/pdf-lib` | Writes the PDFs of quotes, invoices, cancellations and dunning letters, later ZUGFeRD ([ADR 0005](adr/0005-e-invoice-library.md)) | None: a browser has no API that writes a PDF file; printing to PDF gives no control over the file, no PDF/A and no embedded XML |
| `@cantoo/fontkit` | Embeds the fonts of a PDF as subsets ([ADR 0005](adr/0005-e-invoice-library.md), update of 24 October 2026) | The 14 standard PDF fonts need no fontkit, but they are not embedded, which PDF/A does not allow |
| `@expo-google-fonts/inter` | Inter as static TTF files for the PDFs (`src/pdf/assets.ts`), with the full character set | Copying the TTF files into the repository: possible; the package keeps their source, version and licence (OFL-1.1) traceable |
| `@fontsource/inter` | Inter for the interface, the Latin subset embedded as a `data:` URL (`src/styles/fonts.css`) | System fonts (`system-ui`): no download at all, but the interface would look different on every system and differ from the PDFs |

## Development dependencies

These run on the developer's machine and in CI. They do not reach `dist/` as code, but the build tools produce it.

| Package | Purpose | Native alternative considered |
| --- | --- | --- |
| `typescript` | The type check (`npm run typecheck`, the first step of `npm run build`) | None: Node strips types but does not check them |
| `vite`, `@vitejs/plugin-react` | The build into one classic script for `file://` (`vite.config.ts`), the dev server | None in Node; a hand-written bundler would have to inline CSS, fonts and the ICC profile |
| `vitest` | The unit tests (`npm test`), with the asset rules of the Vite configuration | `node:test`: Node strips the types, but does not resolve the `?inline` imports and the asset rules of the Vite configuration |
| `fast-check` | Property tests for money, sums and rounding, which CLAUDE.md requires | None |
| `fake-indexeddb` | IndexedDB in Node for `tests/unit/handleStore.test.ts` | None: Node has no IndexedDB |
| `@playwright/test`, `playwright-core` | The e2e tests and `npm run check:file` in the installed Chrome under `file://` | Node cannot drive a browser by itself; own code over the DevTools protocol would replace a maintained tool |
| `eslint`, `@eslint/js`, `typescript-eslint`, `eslint-plugin-react-hooks`, `globals` | Lint with type-aware rules and zero warnings (`npm run lint`) | None; `tsc` finds type errors, not these patterns |
| `markdownlint-cli2` | The Markdown lint (`npm run lint:md`, CI job `markdown-lint`) | None |
| `@types/node`, `@types/react`, `@types/react-dom` | Types for Node and React | None |

## Held back on purpose

| Package | Held at | Why | Lift when |
| --- | --- | --- | --- |
| `typescript` | below 6.1 (`~6.0`) | `typescript-eslint` declares the peer range `>=4.8.4 <6.1.0`; a newer TypeScript makes `npm ci` fail with ERESOLVE | `typescript-eslint` supports it |

Dependabot does not propose what is held back (an `ignore` entry in `.github/dependabot.yml`). Remove the entry together with the row.
