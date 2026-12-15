# Hypercerts SDK

TypeScript SDK for reading and writing [Hypercerts](https://hypercerts.org) records on the AT Protocol.

> Work in progress. The package is not published yet.

## Packages

| Package                                 | Description                                                                                  |
| --------------------------------------- | -------------------------------------------------------------------------------------------- |
| [`@hypercerts-org/sdk`](./packages/sdk) | Read and write Hypercerts records. Operations are grouped by domain through subpath exports. |

The SDK takes an already-authenticated AT Protocol client. Authentication is the application's responsibility; an optional `@hypercerts-org/auth` package is planned. See the [package README](./packages/sdk/README.md) for setup.

## Agent skill

A [consumer skill](./.agents/skills/hypercerts-org-sdk/SKILL.md) teaches coding agents to use the SDK. Copy `.agents/skills/hypercerts-org-sdk` into your project's `.agents/skills/` directory, or point your agent at it.

## Install

Once published. The SDK is in prerelease, so install the `beta` tag; `latest` is still the deprecated v1 SDK:

```sh
pnpm add @hypercerts-org/sdk@beta @atproto/lex
```

The package is ESM-only and requires Node.js 24 or later.

## Development

Prerequisites:

- Node.js 24 (see `.nvmrc`; also the lowest supported version)
- pnpm 12 (the exact version is pinned in `package.json` under `packageManager`)

```sh
pnpm install
pnpm build
```

| Command              | What it does                                                                                                            |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `pnpm build`         | Build all packages                                                                                                      |
| `pnpm typecheck`     | Type-check all packages                                                                                                 |
| `pnpm test`          | Run the tests with Vitest                                                                                               |
| `pnpm test:e2e`      | Run the end-to-end tests against a PDS in a local sandbox (needs setup, see [End-to-end tests](./docs/e2e-testing.md))  |
| `pnpm lint`          | Lint with Biome                                                                                                         |
| `pnpm format`        | Format files with Biome                                                                                                 |
| `pnpm format:check`  | Check formatting without changing files                                                                                 |
| `pnpm check:package` | Build, pack and install each package in an isolated project, then check it in Node, TypeScript and a Vite browser build |
| `pnpm changeset`     | Record a change for the next release                                                                                    |

See [CONTRIBUTING.md](./CONTRIBUTING.md) for changesets and releasing.
