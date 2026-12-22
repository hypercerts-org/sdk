# Contributing

Setup, commands and tests are in the [README](./README.md#development). This file covers changesets and releasing.

## Changesets

A change that affects a published package needs a changeset: run `pnpm changeset` and commit the file it creates. Docs, tests, CI and repository tooling changes need none.

## Releasing

The **Release** workflow (`.github/workflows/release.yml`) runs on every push to `main`:

- **Changesets are pending:** it opens or updates the release PR, which bumps versions and writes `CHANGELOG.md`.
- **The release PR was merged:** it runs the checks, publishes to npm through Trusted Publishing (no npm token), and creates the git tag and GitHub Release.

To release, merge the release PR. To retry a failed run, run the workflow from the Actions tab on `main`.

The npm trusted publisher (`release.yml`, environment `release`), the `release` environment (limited to `main`) and the org release bot app are already set up.

### Beta

The SDK is in prerelease mode (`.changeset/pre.json`): releases are `3.0.0-beta.N` under the npm dist-tag `beta`, installed with `@hypercerts-org/sdk@beta`. It starts at 3.0.0 because the deprecated v1 SDK used versions up to 2.9.1.

To release a stable version, run `pnpm changeset pre exit` in a PR, drop `@beta` from the install commands in the READMEs and the consumer skill, and merge it. The next release PR is the stable version, published under `latest`.
