# @hypercerts-org/sdk

TypeScript SDK for reading and writing [Hypercerts](https://hypercerts.org) records on the AT Protocol.

> Work in progress. The package is not published yet.

## Agent skill

This repository ships a [consumer skill](https://github.com/hypercerts-org/sdk/blob/main/.agents/skills/hypercerts-org-sdk/SKILL.md) that teaches coding agents to use the SDK. Point your agent at it, or copy `.agents/skills/hypercerts-org-sdk` into your project's `.agents/skills/` directory. It covers setup, choosing an operation, field tables, pitfalls and error handling, with a separate reference for each domain.

## Install

Once published. The SDK is in prerelease, so install the `beta` tag; `latest` is still the deprecated v1 SDK:

```sh
pnpm add @hypercerts-org/sdk@beta @atproto/lex
```

The package is ESM-only and requires Node.js 24 or later. `@atproto/lex` is a peer dependency: your application owns the client, so the SDK uses your copy.

On pnpm 11 and later, installing `@atproto/lex` fails with `ERR_PNPM_IGNORED_BUILDS` for `core-js`. Add it to `allowBuilds` in your `pnpm-workspace.yaml` (its postinstall script only prints a banner):

```yaml
allowBuilds:
  core-js: false
```

## Set up

The SDK never logs in, refreshes or stores sessions. Authenticate in your application, wrap the session in an `@atproto/lex` `Client`, and create the SDK context once:

```ts
import { Client } from "@atproto/lex";
import { createSDKContext } from "@hypercerts-org/sdk";

// `session` comes from your own auth code, for example an OAuth session.
export const context = createSDKContext({ client: new Client(session) });
```

Every operation takes this context as its first argument. Create a new context when your application switches client, for example after signing in as another account.

```ts
import { uploadBlob } from "@hypercerts-org/sdk/blob";

// `file` is a Blob or File, for example from an <input type="file">.
const image = await uploadBlob(context, file);
```

Operations are imported individually from subpath exports grouped by domain, so the ones you do not import stay out of your bundle.

Create an Activity together with its supporting records in one write:

```ts
import { createActivity } from "@hypercerts-org/sdk/activity";

const { uri, cid } = await createActivity(context, {
  title: "Reforestation in the Phobjikha valley",
  shortDescription: "Planting 5,000 native trees.",
  contributors: [{ identity: { displayName: "Alice" }, details: { inline: "Lead" } }],
});
```

Each domain has a reference with examples, pitfalls and field tables in the [consumer skill](https://github.com/hypercerts-org/sdk/blob/main/.agents/skills/hypercerts-org-sdk/SKILL.md), for example [activities](https://github.com/hypercerts-org/sdk/blob/main/.agents/skills/hypercerts-org-sdk/references/activity.md), [profiles](https://github.com/hypercerts-org/sdk/blob/main/.agents/skills/hypercerts-org-sdk/references/profile.md) and [tags](https://github.com/hypercerts-org/sdk/blob/main/.agents/skills/hypercerts-org-sdk/references/tag.md).

## Write to an organization

Every write operation takes an optional last argument `{ repo }`. Without it the record goes to your own repository; pass an organization's DID to write through the [Certified Group Service](https://github.com/hypercerts-org/certified-group-service) (CGS) instead. Configure CGS once:

```ts
export const context = createSDKContext({
  client: new Client(session),
  cgs: { url: "https://cgs.example.com" },
});

await createProject(context, input, { repo: orgDid });
```

A call's records go to CGS in one atomic request: either all are written or none. The signed-in account must be a member of the group, and CGS checks its role for every write; a refused write throws `WriteRejectedError` (HTTP 403) and writes nothing. Writes to profile and organization records need the `admin` role. One request holds at most 200 records; a larger call throws `TypeError` before sending.

A multi-record call is one `applyWrites`, which does not check per-record CIDs, so an update overwrites concurrent changes. Pass the repository's latest commit as `swapCommit` to fail with `WriteRejectedError` (`code` `"InvalidSwap"`) if anything changed since that commit. `swapCommit` also works on your own repository.

With OAuth, add one `rpc:` scope per CGS method the session uses (`applyWrites`, `putRecord`, `deleteRecord`, `uploadBlob`), each with `aud=<cgs.did>%23certified_group_service`. `cgs.did` defaults to `did:web:<CGS host>`; pass it only if the CGS operator set a custom `SERVICE_DID`. A missing scope fails with a `ServiceAuthError` naming it. CGS must be `group-service` 0.8.0 or later. See [docs/org-writes.md](https://github.com/hypercerts-org/sdk/blob/main/docs/org-writes.md) for the full guide, scopes and failure modes.

### With an API key (server only)

A backend with no signed-in user can write to a group with a CGS API key (`cgsk_<ref>.<secret>`, minted by a group member with `app.certified.group.keys.create`). Pass it as `cgs.auth`; `client` is then optional, and every write needs `{ repo: groupDid }`:

```ts
export const context = createSDKContext({
  cgs: {
    url: "https://cgs.example.com",
    auth: { kind: "apiKey", key: process.env.CGS_API_KEY! },
  },
});
```

A key acts as the member who minted it, limited to its scopes and current role. Store it like a password: `createSDKContext` refuses it in a browser, and the SDK never puts it in an error message. A key needs a scope per collection action (`repo:<collection>?action=create`, `update`, `delete`) and per blob type (`blob:image/*`); a request outside them throws `WriteRejectedError` with status 403 naming the missing scope.

## Sign records

Pass a `signer` and every record the SDK writes carries a `createdVia` signature that says your application wrote it. Use one long-lived key, on the server only. To load the key as below, add `@atproto/crypto` to your dependencies. A KMS signer needs it only for `sha256`, in digest mode.

```ts
import { Secp256k1Keypair } from "@atproto/crypto";
import { signerFromKeypair } from "@hypercerts-org/sdk/signature";

const keypair = await Secp256k1Keypair.import(privateKeyBytes); // from your secret store
export const context = createSDKContext({
  client: new Client(session),
  signer: signerFromKeypair(keypair, "did:web:app.example#signing-key"),
});
```

Naming your application with a `did:web`, signing with a KMS and verifying are in [docs/signing.md](https://github.com/hypercerts-org/sdk/blob/main/docs/signing.md).

See the TSDoc on `createSDKContext` (shown in your editor) for the full contract.
