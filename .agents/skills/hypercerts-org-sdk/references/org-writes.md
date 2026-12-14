# Writing to an organization (`{ repo: orgDid }`)

Read [../SKILL.md](../SKILL.md) first for setup and error handling. This applies to every write operation in every domain; the operation's own reference describes its input.

An organization's repository is written through the Certified Group Service (CGS). The signed-in account must be a **member** of the group, with the role the operation needs (CGS decides, the SDK does not check it). `createProfile`, `updateProfile`, `createOrganization` and `updateOrganization` write `app.certified.actor.profile` and `app.certified.actor.organization`, which need the `admin` role whatever the record key, so they throw `WriteRejectedError` (`status` 403) for a member, or `PartialWriteError` with the 403 as `failure` when the call had already written new locations (read `written` before trying again; see [`PartialWriteError`](#partialwriteerror)). CGS also restricts `app.bsky.actor.profile` to admins; no SDK operation writes it.

## Setup

```ts
import { Client } from "@atproto/lex";
import { createSDKContext } from "@hypercerts-org/sdk";

export const context = createSDKContext({
  client: new Client(session),
  cgs: { url: "https://cgs.example.com" },
});
```

With OAuth the session needs one scope per CGS method. `lxm` must be a full method name (`rpc:...repo.*` is invalid) and `aud` needs the `#certified_group_service` fragment, written `%23`:

```
rpc:app.certified.group.repo.createRecord?aud=did:web:cgs.example.com%23certified_group_service
rpc:app.certified.group.repo.putRecord?aud=did:web:cgs.example.com%23certified_group_service
rpc:app.certified.group.repo.deleteRecord?aud=did:web:cgs.example.com%23certified_group_service
rpc:app.certified.group.repo.uploadBlob?aud=did:web:cgs.example.com%23certified_group_service
```

`cgs.did` is optional and defaults to `did:web:<CGS host>` (the host of `cgs.url`, no port). Pass it (bare DID; the SDK appends the fragment) only if the CGS operator set a custom `SERVICE_DID`; a `401` saying the audience does not match means it differs. With a session, the SDK asks the account's PDS for a service-auth token before every CGS request, so a missing scope fails with a `ServiceAuthError` that names `lxm` and the scope. That request is not sent; blobs the call uploaded earlier stay uploaded. If earlier records of the same call were already written, it arrives as a `PartialWriteError` with the `ServiceAuthError` in `failure`, so inspect `written` before retrying.

## With an API key (server only, no client)

A backend with no signed-in user uses a CGS API key. A group member mints it (`app.certified.group.keys.create`, over service auth, with scopes; the SDK has no wrapper). The key acts as that member: scopes ∩ the member's current role, so demoting the member caps the key at once. `client` is optional here and every write needs `{ repo: groupDid }`:

```ts
const context = createSDKContext({
  cgs: {
    url: "https://cgs.example.com",
    auth: { kind: "apiKey", key: process.env.CGS_API_KEY! }, // "cgsk_<ref>.<secret>"
  },
});

await createProject(context, input, { repo: groupDid });
```

Scopes the key needs: `repo:<collection>?action=create|update|delete` per record type the call writes (`repo:org.hypercerts.claim.activity?action=create`, several actions with `&action=`), and `blob:<mime>` for uploads (`blob:image/*`). Group admin and key creation are not available to a key.

- `cgs.url` must be `https:` with a key (`TypeError` otherwise); plain `http:` works only for `localhost`, `127.0.0.1` and `[::1]`, for local development.
- The key is a secret: never in a browser (`createSDKContext` throws a `TypeError`), never logged. Errors name only `cgsk_<ref>`.
- Without `{ repo }` the call throws a `TypeError` before any request, even if you also passed a `client`: a key context never writes to a PDS.
- No token is asked for from a PDS, so one request per CGS call.
- 401 (`WriteRejectedError`): the key is unknown, revoked, or for another group. CGS does not say which. 403: the message says whether the key lacks a scope (it names it) or its member's role does not allow the write (for example replacing another member's record or writing a profile or organization record needs admin, or the member left the group).
- A later record outside the key's scopes makes a `PartialWriteError`; the earlier records stay.

## Calls

`{ repo }` is the optional last argument. Leave it out, or pass your own DID, and the call is unchanged.

```ts
import { createProject } from "@hypercerts-org/sdk/project";
import { uploadBlob } from "@hypercerts-org/sdk/blob";
import { addActivityToCollection } from "@hypercerts-org/sdk/collection";

// `orgDid` is the organization's DID, never a handle.
await createProject(context, input, { repo: orgDid });
await addActivityToCollection(context, { collection: { uri: orgCollectionUri }, activity }, { repo: orgDid });
const blob = await uploadBlob(context, file, { repo: orgDid }); // inside the options
```

Records get URIs in the organization's repo. A `{ uri }` you reference can be anywhere; one that must be changed (a Collection, a like to undo) must be in the organization's repo.

## What differs from your own repo

- **Not atomic.** One request per record, creates first (supporting records before the records that point at them), updates last. If a write fails after at least one record landed, the call throws `PartialWriteError`; if none landed it throws that write's own error (`WriteRejectedError`, `WriteOutcomeUnknownError`, ...).
- **`swapCommit` is never sent.** `createOrganization`, a new Activity in `addActivityToCollection` / `addActivityToProject`, and `updateOrganization` / `updateCollection` / `updateActivity` / `updateProject` / `updateAttachment` / `addCollectionItems` when creating new supporting records or inline items lose that repository-wide guard. The updated record is still guarded by its own version (`swapRecord`), and `createOrganization` still reports a concurrent creation, because its keys are fixed.
- **Taken keys** (a chosen key such as a vocabulary tag's) are detected by reading the organization's PDS before the write (and again after an unknown outcome), so they still throw `RecordAlreadyExistsError`. Two calls racing for the same key can both pass the check.
- **Delete and undo functions** (`deleteActivity`, `deleteProject`, `deleteCollection`, `deleteBadgeAward`, `deleteAttachment`, `unlike`, ...) take the organization's own record and are safe to repeat: deleting a record that is already gone counts as deleted.
- Blobs go to the organization's repo, so its records never point at blobs the repo does not have.

## `PartialWriteError`

```ts
import { createActivity, PartialWriteError } from "@hypercerts-org/sdk/activity";

try {
  return await createActivity(context, input, { repo: orgDid });
} catch (error) {
  if (error instanceof PartialWriteError) {
    // error.written: what landed, in order. error.failed: the record that failed, with
    // error.failure the error for it. error.notAttempted: never sent.
    // Nothing is rolled back; the written records are valid on their own.
    // To try again, pass `written` entries as { uri } where the input accepts existing records.
  }
  throw error;
}
```

If `failure` is a `WriteOutcomeUnknownError` or `WriteResultMismatchError`, `failed` may exist too: check `failure.attempted` with `com.atproto.repo.getRecord`.

## Pitfalls

- `{ repo }` with a DID other than the signed-in account's and no `cgs` on the context throws a `TypeError` before any request. (`{ repo }` with the account's own DID writes to its own repo and needs no `cgs`.)
- Passing the org as the second argument (`createProject(context, { repo })`) is treated as input and throws a `TypeError`; `{ repo }` is always last.
- A 20-record call is about 40 requests (a token and a write each), plus blobs. Expect it to be slower than your own repo.
