# Contributing to kontor

Thank you for taking the time to contribute. This document describes how to propose changes, what we expect from a pull request, and how releases are made.

By participating in this project you agree to abide by our [Code of Conduct](CODE_OF_CONDUCT.md).

## Ways to contribute

- **Report bugs** using the [bug report template](https://github.com/miralem-cebic/kontor/issues/new?template=bug_report.yml).
- **Suggest features** using the [feature request template](https://github.com/miralem-cebic/kontor/issues/new?template=feature_request.yml).
- **Improve documentation**, typos and unclear wording included.
- **Submit code** via pull requests.

For security issues, do not open a public issue. See [SECURITY.md](SECURITY.md).

## Workflow

`main` is protected by a ruleset (see [Repository settings](#repository-settings-maintainers)). Every change reaches it through a pull request:

1. **Discuss first** for anything larger than a small fix. Open an issue or comment on an existing one.
2. **Fork** the repository (or create a branch if you have write access).
3. **Create a branch** with a descriptive name, for example `feat/invoice-pdf` or `fix/iban-spaces`.
4. **Make your change** and keep it focused. One pull request should solve one problem.
5. **Commit** using [Conventional Commits](#commit-messages).
6. **Open a pull request** against `main` and fill in the template.
7. **Pass all checks.** The required checks must be green and the branch must be up to date with `main` before a pull request can be merged. Open review conversations must be resolved.
8. **Get a review.** The maintainer reviews every pull request before it is merged. The ruleset does not require an approving review: kontor has one maintainer, and GitHub does not let anyone approve their own pull request.
9. **Merge.** Only squash merges are allowed, so the pull request title becomes the commit message on `main`. The branch is deleted after the merge.

## Commit messages

We follow [Conventional Commits](https://www.conventionalcommits.org/). The pull request title must follow the same format, because it becomes the commit message after a squash merge and is used for release notes.

```text
<type>(<optional scope>): <short summary>
```

Allowed types:

| Type       | What it is for                               |
| ---------- | -------------------------------------------- |
| `feat`     | A new feature                                |
| `fix`      | A bug fix                                    |
| `docs`     | Documentation only                           |
| `refactor` | Restructuring code without changing behavior |
| `perf`     | Performance improvement                      |
| `test`     | Adding or fixing tests                       |
| `build`    | Build system or dependency changes           |
| `ci`       | CI configuration                             |
| `style`    | Formatting only, no logic change             |
| `chore`    | Maintenance that does not fit elsewhere      |
| `revert`   | Reverting a previous commit                  |

Breaking changes are marked with `!` after the type (for example `feat!: change data file format`) and explained in the pull request body.

Examples:

- `feat(invoices): issue an invoice and write its PDF`
- `fix(storage): handle files locked by OneDrive sync`
- `docs: explain how to share a company folder with a tax advisor`

## Coding guidelines

Set up the project and run the checks before you push (see [DEVELOPMENT.md](DEVELOPMENT.md) for details):

```bash
npm ci
npm run verify
```

`npm run verify` runs the Markdown lint, ESLint (without warnings), the unit tests, the production build (with the type check) and the `file://` build check. A change is done when it is green. CI additionally runs the browser tests (`npm run test:e2e`, or `npm run verify:full` to run both; needs an installed Chrome), `npm audit` (blocking for the production dependencies, a warning for the others), the check of the pull request title, the `docker` job (builds the container image and smoke tests it with `scripts/docker-smoke.sh`), the `einvoice` job (`npm run test:einvoice`, the e-invoices against the official XRechnung validator) and the `conformance` job against `baseline.json`. If `conformance` fails on a rule, fix the cause; there are no waivers, see [DEVELOPMENT.md](DEVELOPMENT.md#conformance-engineering-baseline).

- Keep changes small and focused. Avoid unrelated refactoring in the same pull request.
- Match the style of the surrounding code and existing naming conventions.
- Add or update tests for behavior you change.
- Update the documentation when behavior changes.
- Do not commit generated files, secrets, or local configuration. The `.gitignore` covers the common cases.
- Editor settings are shared via [`.editorconfig`](.editorconfig).
- Code, comments, log messages and tests are in English. The user interface is German first and also English (`src/i18n/messages.ts`); every new text needs both.
- Money is integer cents, never a float (see `src/domain/money.ts` and ADR 0003). Tax parameters that change by year live in `src/domain/tax/params/<year>.ts` with their legal source.
- The rules for data, finance and the `file://` build are listed in [CLAUDE.md](CLAUDE.md). They apply to every change.

## Pull request checklist

Before requesting a review, make sure that:

- [ ] The PR title follows Conventional Commits.
- [ ] Tests pass locally and in CI.
- [ ] New behavior is covered by tests.
- [ ] Documentation and the changelog are updated where relevant (`## [Unreleased]` in `CHANGELOG.md`).
- [ ] Breaking changes are called out in the description.

## Labels

Labels are used to sort the release notes automatically (see [`.github/release.yml`](.github/release.yml)):

| Label                         | Release notes section |
| ----------------------------- | --------------------- |
| `breaking-change`             | Breaking changes      |
| `enhancement`, `feature`      | Features              |
| `bug`                         | Bug fixes             |
| `documentation`               | Documentation         |
| `chore`, `dependencies`, `ci` | Maintenance           |
| `ignore-for-release`          | Excluded from notes   |

## Releasing

Releases are created by maintainers. A release is published when a version tag is pushed.

1. Make sure `main` is green and all planned changes are merged.
2. In `CHANGELOG.md`, rename `## [Unreleased]` to `## [X.Y.Z] - YYYY-MM-DD` and add a new empty `## [Unreleased]` section above it.
3. Merge that change through a pull request.
4. Create and push a tag on the resulting commit on `main`:

   ```bash
   git switch main && git pull
   git tag -a vX.Y.Z -m "Release vX.Y.Z"
   git push origin vX.Y.Z
   ```

The [release workflow](.github/workflows/release.yml) then:

- refuses to release tags that do not point to a commit on `main`,
- builds the package, its SHA-256 checksum and an SBOM of the bundled packages (`kontor-<version>.cdx.json`, CycloneDX),
- attests the build provenance of the zip and the SBOM (check with `gh attestation verify kontor-<version>.zip -R miralem-cebic/kontor`),
- publishes a GitHub release with the changelog section and the generated release notes.

Tags containing a hyphen (for example `v1.2.0-rc.1`) are published as pre-releases.

## Repository settings (maintainers)

These settings live on GitHub, not in the repository. They are set as follows; `gh api repos/miralem-cebic/kontor/rulesets` and `gh api repos/miralem-cebic/kontor/rules/branches/main` show the rules in force.

**Ruleset `main`** (the default branch, active, no bypass, so it applies to administrators too):

- Deletion and force pushes are blocked; the history must be linear.
- Changes need a pull request. Only squash merges are allowed. Open review conversations must be resolved; an approval is dismissed when new commits are pushed.
- No approving review is required. kontor has one maintainer, who cannot approve their own pull requests: a required approval would block every merge, or need an administrator bypass that the maintainer would tick on every pull request. Neither adds a review. The maintainer reviews every pull request instead (step 8 above). With a second maintainer, require one approval.
- Required status checks, from GitHub Actions only, on a branch that is up to date with `main`: `pr-title`, `markdown-lint`, `e2e`, `build / package` and `conformance / check`. `docker / image` and `einvoice` run on every pull request but are not required. The names are the job names in `ci.yml`, `build.yml` and the baseline workflow; a pull request that renames one of these jobs must change the ruleset as well, or every pull request waits for the old name.

**Ruleset `release tags`** (`v*`): only administrators may create, move or delete a version tag.

**Other settings:**

- Merge methods: squash only, with the pull request title as the commit title and the commit messages as the body. "Always suggest updating pull request branches" is on, so a branch that fell behind `main` can be updated from the pull request.
- Head branches are deleted automatically after a merge.
- Dependabot alerts and Dependabot security updates are on; `.github/dependabot.yml` adds the weekly version updates (npm, GitHub Actions, Docker).
- Secret scanning with push protection and private vulnerability reporting (see [SECURITY.md](SECURITY.md)) are on.
- The default `GITHUB_TOKEN` of workflows is read-only; jobs ask for more in their `permissions`.
- The repository has a description and topics; there is no website.

## Questions

Not sure about something? Open a [discussion](https://github.com/miralem-cebic/kontor/discussions) or an issue. There are no bad questions.
