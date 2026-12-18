# Contributing

Setup, commands and tests are in the [README](./README.md#development). This file covers changesets and releasing.

## Changesets

A change that affects a published package needs a changeset: run `pnpm changeset` and commit the file it creates. Docs, tests and CI changes need none.

## Releasing

The **Release** workflow (`.github/workflows/release.yml`) runs on every push to `main`:

- **Changesets are pending:** it opens or updates the release PR, which bumps versions and writes `CHANGELOG.md`.
- **The release PR was merged:** it runs the checks, publishes to npm through Trusted Publishing (no npm token), and creates the git tag and GitHub Release.

To release, merge the release PR. To retry a failed run, run the workflow from the Actions tab on `main`.

The npm trusted publisher (`release.yml`, environment `release`), the `release` environment (limited to `main`) and the org release bot app are already set up.

### SDK reference

Run `pnpm docs:build` to generate the [SDK reference](https://hypercerts-sdk-reference.vercel.app/) in `docs/dist`. Edit the public TSDoc comments in `packages/sdk/src`. The generator reads the package export map, and CI checks the build on every pull request. The private `docs` workspace pins the TypeScript compiler API supported by TypeDoc independently of the SDK compiler.

After npm publication, the `reference` job deploys only the generated site to Vercel, including for beta releases. Set `SDK_REFERENCE_VERCEL_TOKEN` in GitHub's `release` environment to a token scoped to the Foundation's `hypercerts-sdk-reference` project. Without it, the job warns and skips deployment. To retry a failed deployment, rerun the `reference` job for the latest release.

### Beta

The SDK is in prerelease mode (`.changeset/pre.json`): releases are `3.0.0-beta.N` under the npm dist-tag `beta`, installed with `@hypercerts-org/sdk@beta`. It starts at 3.0.0 because the deprecated v1 SDK used versions up to 2.9.1.

To release a stable version, run `pnpm changeset pre exit` in a PR, drop `@beta` from the install commands in the READMEs and the consumer skill, and merge it. The next release PR is the stable version, published under `latest`.
