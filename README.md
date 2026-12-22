# Hypercerts SDK

TypeScript SDK for reading and writing [Hypercerts](https://hypercerts.org) records on the AT Protocol.

The Hypercerts SDK is in beta. Browse the [TypeScript reference](https://sdk.hypercerts.dev/) for functions, types and examples.

## Packages

| Package                                 | Description                                                                                  |
| --------------------------------------- | -------------------------------------------------------------------------------------------- |
| [`@hypercerts-org/sdk`](./packages/sdk) | Read and write Hypercerts records. Operations are grouped by domain through subpath exports. |

The SDK takes an already-authenticated AT Protocol client. Authentication is the application's responsibility; an optional `@hypercerts-org/auth` package is planned. See the [package README](./packages/sdk/README.md) for setup.

## Agent skill

A [consumer skill](./.agents/skills/hypercerts-org-sdk/SKILL.md) teaches coding agents to use the SDK. Copy `.agents/skills/hypercerts-org-sdk` into your project's `.agents/skills/` directory, or point your agent at it.

## Install

Install the `beta` tag. The `latest` tag still points to the deprecated SDK:

```sh
pnpm add @hypercerts-org/sdk@beta @atproto/lex @hypercerts-org/lexicon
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

| Command              | What it does                                                                                                                                         |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm build`         | Build all packages                                                                                                                                   |
| `pnpm docs:build`    | Generate the TypeDoc reference in `docs/dist` from the SDK's public exports and TSDoc comments                                                       |
| `pnpm typecheck`     | Type-check all packages                                                                                                                              |
| `pnpm test`          | Run the tests with Vitest                                                                                                                            |
| `pnpm test:e2e`      | Run the end-to-end tests against a PDS in a local sandbox (needs setup, see [End-to-end tests](./docs/e2e-testing.md))                               |
| `pnpm lint`          | Lint with Biome                                                                                                                                      |
| `pnpm format`        | Format files with Biome                                                                                                                              |
| `pnpm format:check`  | Check formatting without changing files                                                                                                              |
| `pnpm check:package` | Build, pack and install each package in an isolated project, check it in Node, TypeScript and a Vite browser build, and enforce package size budgets |
| `pnpm changeset`     | Record a change for the next release                                                                                                                 |

See [CONTRIBUTING.md](./CONTRIBUTING.md) for changesets and releasing and [Package size budgets](./docs/package-size-budgets.md) for what `pnpm check:package` measures and how the size budgets work.
