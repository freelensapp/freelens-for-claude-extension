# Release process

This document describes how a release of `@freelensapp/for-claude-extension`
is cut. It relies entirely on the GitHub Actions automation already present
in the repository — no manual `npm publish` or `git tag` is needed.

## Mechanics

The release chain is three workflows that hand off to one another.

1. **Bump the version.** Run the **Automated npm version**
   (`npm-version.yaml`) workflow from the Actions tab (`workflow_dispatch`),
   choosing the `bump` input from its list:
   - `patch`, `minor` or `major` for a real release, as `2.1.0` after
     `2.1.0-0`, or `manual` with an exact `X.Y.Z` in the `version` input;
   - the default `prerelease` for a development pack;
     `prepatch`, `preminor` and `premajor` start the first pre-release of
     the next version.

   The workflow bumps `package.json` via `pnpm bump-version` and opens (or
   updates) a pull request titled `Automated npm version vX.Y.Z` on the
   `automated/npm-version` branch.

2. **Merge the version PR.** Review the `Automated npm version vX.Y.Z` PR
   and merge it. On merge, the **tag** workflow (`tag.yaml`) creates the
   `vX.Y.Z` tag from `main`, for every version but the first pre-release
   `X.Y.Z-0`, which only opens the next version; a later pre-release is
   published under the `next` dist-tag. (Commenting `/tag` on the closed
   PR's issue triggers the same tagging.)

3. **Publish on tag push.** The `vX.Y.Z` tag push triggers the **release**
   workflow (`release.yaml`), which:
   - guards that the tag matches the `package.json` version;
   - builds the extension with `pnpm build` (`dist/main.js`,
     `dist/renderer.js`, `dist/renderer.css`) and packs it;
   - publishes to npm (with provenance or `NPM_TOKEN`) — dist-tag `next` for
     hyphenated prerelease versions, `latest` otherwise;
   - generates the SBOM, as SPDX and as CycloneDX, and writes a sha256
     checksum for the package and each SBOM;
   - attests the build provenance of every asset;
   - creates the GitHub release with the `.tgz`, the SBOMs and their
     checksums.

4. **Reopen the dev cycle.** After the GitHub release is published, run the
   version workflow again with `prepatch`, or `preminor`, to bump into the
   next development version, `X.Y.Z-0`, which is not tagged.

The integration-tests workflow (`integration-tests.yaml`) builds the
extension, starts Freelens dev from `freelensapp/freelens` at the ref in its
matrix, installs the checkout in place from the Extensions page and fails on
any renderer or main-process error output. It runs per pull request and on
`main`. It does not install the packed `.tgz`, which the manual smoke test
below covers.

The release workflow creates the GitHub release without a description. Write
it afterwards, from the pull requests since the last tag.

Note: the workflow files under `.github/workflows/` cannot be edited through
the Claude GitHub App. A change there is proposed under
`github-workflow-fix/` and moved by a maintainer, as "Modifying GitHub
Actions Workflows" in `AGENTS.md` describes; none is required to cut a
release.

## Pre-release checklist

Before cutting a stable `X.Y.Z` release:

- [ ] `pnpm type:check && pnpm lint:check && pnpm test:unit && pnpm build &&
      pnpm knip:check` pass on `main`; the type check and integration tests
      workflows are green.
- [ ] Manual smoke test in a real Freelens (>= 2.2.0, the floor in
      `engines.freelens`), with the packed `.tgz` installed:
  - onboarding panel appears when Claude Code is absent;
  - a read-only question is answered from tool calls;
  - one approved mutation succeeds;
  - one denied mutation is refused;
  - restart Freelens and confirm the transcript resumes.
- [ ] README claims are still accurate — the Freelens version floor and the
      feature/tool list match the shipped code.
- [ ] **Anthropic terms-of-service contact (D2 gate).** Before any public
      announcement or marketplace submission, contact Anthropic to confirm
      the terms-of-service posture: the extension drives the user's own
      Claude Code installation and never handles their credentials.
      Publishing the GitHub release itself is fine — the project has been
      public throughout; it is the announcement that the maintainer
      deferred until after legal review.
