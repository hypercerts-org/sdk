# @hypercerts-org/sdk

TypeScript SDK for reading and writing [Hypercerts](https://hypercerts.org) records on the AT Protocol.

> Work in progress. The package is not published yet.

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

Every operation that writes takes an optional last argument `{ repo }`. Leave it out and the record goes to your own repository. Pass an organization's DID and the SDK writes through the [Certified Group Service](https://github.com/hypercerts-org/certified-group-service) (CGS) instead. Tell the context where CGS is, once:

```ts
export const context = createSDKContext({
  client: new Client(session),
  cgs: { url: "https://cgs.example.com" },
});

await createProject(context, input, { repo: orgDid });
```

A call's records go to CGS in one atomic request: every record is written or none is. The signed-in account must be a member of the group; CGS checks the role of every write first, and one refused write refuses the whole call with `WriteRejectedError` (HTTP 403) and writes nothing. Writes to the profile and organization records (`app.certified.actor.profile`, `app.certified.actor.organization`, and `app.bsky.actor.profile`, so `createProfile`, `updateProfile`, `deleteProfile`, `createOrganization`, `updateOrganization`, `deleteOrganization`) need the `admin` role, whoever wrote the record; a member gets 403. One request holds at most 200 records; a bigger call throws `TypeError` before anything is sent.

A call that updates one record and creates nothing is a `putRecord` with `swapRecord`, so it fails with `WriteRejectedError` (`code` `"InvalidSwap"`) if someone changed the record after the SDK read it, as on your own repository. A call that writes several records is one `applyWrites`, which has no per-record check, and the SDK sends no `swapCommit` on its own (it is repository-wide, so any member's write would fail it): an update in it does not fail when someone changed the record after the SDK read it. Your write replaces their change, even if you passed `cid`. To guard such a call, pass the repository's latest commit as `swapCommit`, read before the records you base the change on:

```ts
// `pdsUrl` is the PDS that hosts the organization's repository.
const url = `${pdsUrl}/xrpc/com.atproto.sync.getLatestCommit?did=${orgDid}`;
const response = await fetch(url);
const { cid: swapCommit } = await response.json();
// An error body has no `cid`, and `swapCommit: undefined` would send the write unguarded.
if (!response.ok || typeof swapCommit !== "string") {
  throw new Error(`getLatestCommit failed (HTTP ${response.status})`);
}

await updateCollection(context, input, { repo: orgDid, swapCommit });
```

If anyone wrote to the repository after that commit (any member, for an organization), the call fails with `WriteRejectedError` (`code` `"InvalidSwap"`) and writes nothing. Get the new commit, read again and call again; the SDK does not retry. `swapCommit` also works on your own repository, where it replaces the commit the SDK would read itself.

The SDK asks your PDS for a service-auth token before each CGS request. With OAuth, add one scope per method the session uses (a scope's `lxm` must be a full method name, and its `aud` needs the `#certified_group_service` fragment, written `%23`): `rpc:app.certified.group.repo.applyWrites?aud=did:web:cgs.example.com%23certified_group_service` for creates and calls that write several records, and the same for `putRecord` (a call that only updates one record), `deleteRecord` (delete and undo functions) and `uploadBlob` (file uploads). A session without the scope fails with a `ServiceAuthError` that names it. `cgs.did` defaults to `did:web:<CGS host>` (the host of `cgs.url`, without a port); pass it, without the fragment, only if the CGS operator set a custom `SERVICE_DID`. The SDK adds the fragment.

The CGS must be `group-service` 0.8.0 or later: it provides `app.certified.group.repo.applyWrites` and labels its results `app.certified.group.repo.applyWrites#createResult` and `#updateResult`, and older versions are not supported. A CGS without the fix for deleting a record that is already gone answers 403 for it, so a repeated delete throws `WriteRejectedError` there.

> **Breaking change for organization writes:** replace the `createRecord` scope with the `applyWrites` scope (keep `putRecord`, `deleteRecord` and `uploadBlob`), and delete your `PartialWriteError` handling: the class is gone, and a call never fails with only some of its records written (after `WriteOutcomeUnknownError` the whole call may have been written: check `attempted`).

### With an API key (server only)

A backend with no signed-in user can write to a group with a CGS API key instead (`cgsk_<ref>.<secret>`, minted by a group member with `app.certified.group.keys.create`). The key acts as the member who minted it, limited to its scopes and that member's current role. Pass it as `cgs.auth`; `client` is then optional, and every write needs `{ repo: groupDid }`:

```ts
export const context = createSDKContext({
  cgs: {
    url: "https://cgs.example.com",
    auth: { kind: "apiKey", key: process.env.CGS_API_KEY! },
  },
});

await createProject(context, input, { repo: groupDid });
```

A key is a long-lived secret: store it like a password. `createSDKContext` refuses it in a browser, and the SDK never puts it in an error message. A key needs a scope per collection and action (`repo:<collection>?action=create`, `update`, `delete`) and one per blob type (`blob:image/*`); a request outside them throws `WriteRejectedError` with status 403 that names the missing scope or the role that does not allow the write. A call is one request, so one record outside the key's scopes refuses all of it, and the message lists every scope the call needs.

For diagrams of where a write goes and how it fails, see [docs/org-writes.md](https://github.com/hypercerts-org/sdk/blob/main/docs/org-writes.md).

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
