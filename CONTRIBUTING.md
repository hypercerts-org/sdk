# Contributing

Setup, commands and tests are in the [README](./README.md#development). This file covers changesets and releasing.

## Changesets

A change that affects a published package needs a changeset: run `pnpm changeset` and commit the file it creates. Docs, tests, CI and repository tooling changes that do not affect a published package need none.

## Releasing

The **Release** workflow (`.github/workflows/release.yml`) runs on every push to `main`:

- **Changesets are pending:** it opens or updates the release PR, which bumps versions and writes `CHANGELOG.md`.
- **The release PR was merged:** it runs the checks, publishes to npm through Trusted Publishing (no npm token), and creates the git tag and GitHub Release.

To release, merge the release PR. To retry a failed run, run the workflow from the Actions tab on `main`.

The npm trusted publisher (`release.yml`, environment `release`), the `release` environment (limited to `main`) and the org release bot app are already set up.

### SDK reference

Run `pnpm docs:build` to generate the [SDK reference](https://sdk.hypercerts.dev/) in `docs/dist`. Edit the public TSDoc comments in `packages/sdk/src`. The generator reads the package export map, and CI checks the build on every pull request. The private `docs` workspace pins the TypeScript compiler API supported by TypeDoc independently of the SDK compiler.

After npm publication, the `reference` job deploys the generated site to Vercel. For a documentation-only change or retry, run **Release** from `main` with **reference_only** checked. This skips Changesets entirely. Set `SDK_REFERENCE_VERCEL_TOKEN` in GitHub's `release` environment to a token scoped to the Foundation's `hypercerts-sdk-reference` project.

The job checks function documentation, examples, links, npm tags and the tagged SDK source before deployment. Comment changes are allowed. A failed check leaves the previous deployment in place. After deployment, it compares `reference.json` on the public domain with the local version and content digest. The root follows `beta` until npm `latest` reaches v3, then follows stable. Publish any subsequent concurrent beta on a separate hostname before resuming beta deployments; the job rejects a beta replacing stable.

### Beta

The SDK is in prerelease mode (`.changeset/pre.json`): releases are `3.0.0-beta.N` under the npm dist-tag `beta`, installed with `@hypercerts-org/sdk@beta`. It starts at 3.0.0 because the deprecated v1 SDK used versions up to 2.9.1.

To release a stable version, run `pnpm changeset pre exit` in a PR, drop `@beta` from the install commands in the READMEs and the consumer skill, and merge it. The next release PR is the stable version, published under `latest`.
