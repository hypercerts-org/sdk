# Writing to an organization (`{ repo: orgDid }`)

Read [../SKILL.md](../SKILL.md) first for setup and error handling. This applies to every write operation in every domain; the operation's own reference describes its input.

Create calls accept `{ rkey }` alongside `{ repo }` for group writes; see [Deterministic record keys](../SKILL.md#deterministic-record-keys-rkey).

An organization's repository is written through the Certified Group Service (CGS). The signed-in account must be a **member** of the group, with the role the operation needs (CGS decides, the SDK does not check it). `createProfile`, `updateProfile`, `deleteProfile`, `createOrganization`, `updateOrganization` and `deleteOrganization` write `app.certified.actor.profile` and `app.certified.actor.organization`, which need the `admin` role whatever the record key and whoever wrote the record, so they throw `WriteRejectedError` (`status` 403) for a member, and nothing of the call is written (new locations included). A member's delete is refused even when the record is already gone; deleting the profile or organization record does not delete the group or its account. CGS also restricts `app.bsky.actor.profile` to admins; no SDK operation writes it.

## Setup

The CGS must be `group-service` 0.8.0 or later (it has `applyWrites` and labels its results `app.certified.group.repo.applyWrites#createResult` / `#updateResult`); older versions are not supported. A CGS without the fix for deleting a record that is already gone answers 403 for it, so a repeated delete throws `WriteRejectedError` there.

```ts
import { Client } from "@atproto/lex";
import { createSDKContext } from "@hypercerts-org/sdk";

export const context = createSDKContext({
  client: new Client(session),
  cgs: { url: "https://cgs.example.com" },
});
```

With OAuth the session needs one scope per CGS method the call uses. `lxm` must be a full method name (`rpc:...repo.*` is invalid) and `aud` needs the `#certified_group_service` fragment, written `%23`:

```
rpc:app.certified.group.repo.applyWrites?aud=did:web:cgs.example.com%23certified_group_service
rpc:app.certified.group.repo.putRecord?aud=did:web:cgs.example.com%23certified_group_service
rpc:app.certified.group.repo.deleteRecord?aud=did:web:cgs.example.com%23certified_group_service
rpc:app.certified.group.repo.uploadBlob?aud=did:web:cgs.example.com%23certified_group_service
```

`applyWrites` is required for every create and for every call that writes several records. `putRecord` is needed for a call that updates one record and creates nothing (for example `updateCollection` with no new records). `deleteRecord` is needed only for the delete and undo functions (`deleteActivity`, `unlike`, ...), and `uploadBlob` only when the call uploads files. The old `createRecord` scope is no longer used: a session that only has it fails with a `ServiceAuthError` that names the `applyWrites` scope to add.

`cgs.did` is optional and defaults to `did:web:<CGS host>` (the host of `cgs.url`, no port). Pass it (bare DID; the SDK appends the fragment) only if the CGS operator set a custom `SERVICE_DID`; a `401` saying the audience does not match means it differs. With a session, the SDK asks the account's PDS for a service-auth token before every CGS request, so a missing scope fails with a `ServiceAuthError` that names `lxm` and the scope. That request is not sent, so nothing was written; blobs the call uploaded earlier stay uploaded.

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

Scopes the key needs: `repo:<collection>?action=create|update|delete` per record type the call writes (`repo:org.hypercerts.claim.activity?action=create`, several actions with `&action=`), and `blob:<mime>` for uploads (`blob:image/*`). Key creation, registration and ownership transfers are not available to a key. The key-accessible group helpers (`listGroupMembers`, `addGroupMember`, `removeGroupMember`, `setGroupMemberRole`) accept a key with the matching `rpc:<method>` scope and its member's current role; `listGroupMemberships` needs a signed-in account, rejects a key context, and has no API-key scope. See [group.md](group.md).

- `cgs.url` must be `https:` with a key (`TypeError` otherwise); plain `http:` works only for `localhost`, `127.0.0.1` and `[::1]`, for local development.
- The key is a secret: never in a browser (`createSDKContext` throws a `TypeError`), never logged. Errors name only `cgsk_<ref>`.
- Without `{ repo }` the call throws a `TypeError` before any request, even if you also passed a `client`: a key context never writes to a PDS.
- No token is asked for from a PDS.
- 401 (`WriteRejectedError`): the key is unknown, revoked, or for another group. CGS does not say which. 403: the message says whether the key lacks a scope (it names it) or its member's role does not allow the write (for example replacing another member's record or writing a profile or organization record needs admin, or the member left the group).
- A call's records go in one request, so one record outside the key's scopes refuses the whole call (403): nothing is written, and the message lists every scope the call needs, because CGS does not say which write it refused.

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

- **One request per call.** All creates and updates of one call go to CGS in a single request (`applyWrites`, or `putRecord` for one update), supporting records before the records that point at them: every record is written or none is. There is no partial result. CGS checks the role (or API-key scope) of every write first, so one refused write refuses all of them with `WriteRejectedError` (`status` 403) and nothing is written. A plan of more than 200 records throws an `InvalidInputError` before anything is sent; the SDK never splits it, because that would break atomicity. Create some of the records in an earlier call and pass them as `{ uri }`.
- **A call that updates one record and creates nothing is guarded by `swapRecord`, as on your own repo.** `updateCollection`, `updateActivity`, `addActivityToCollection` with `{ uri }` and the like fail with `InvalidSwap` when the record changed after the SDK read it. A member updating a record CGS has no author row for (written before the group was registered or imported, or outside CGS) gets `InvalidSwap` too, and the message names both causes: re-read once, and if it fails again ask an admin to make the change.
- **A call that writes several records has no per-record guard.** It is one `applyWrites`, which has no `swapRecord`, so an update in it (a new Activity in `addActivityToCollection`, new locations in `updateOrganization`, ...) does not fail when the record changed after the SDK read it: your write replaces the other member's change, even with a pinned `cid`. A pinned `cid` is only checked against what the SDK reads. If lost updates matter, pass `swapCommit` (below) or serialize writes to the same record in your application.
- **`swapCommit` is not sent unless you pass it.** It is repository-wide, so any other member's write to the group would fail the call with `InvalidSwap`. `createOrganization` and the several-record updates therefore have no commit guard. `createOrganization` still reports a concurrent creation, because its keys are fixed.
- **Passing `swapCommit` is the way to guard a several-record call.** Read the group's latest commit (`com.atproto.sync.getLatestCommit`, from the PDS that hosts the group) before you read the records you base the change on, and pass it: `{ repo: orgDid, swapCommit }`. Every write function takes it, deletes included. If any member wrote since, the call fails with `WriteRejectedError` (`code === "InvalidSwap"`) and writes nothing; read a new commit and the records, then call again. Expect this on a busy group.
- **Taken keys** (a chosen key such as a vocabulary tag's) are detected by reading the organization's PDS before the write (and again after an unknown outcome), so they still throw `RecordAlreadyExistsError`. Two calls racing for the same key can both pass the check; the loser gets `RecordAlreadyExistsError` and none of its records are written. After an uncertain answer, the error is found by read-back and may have `cause` set to `WriteOutcomeUnknownError`: check `attempted` before retrying.
- **Unknown outcome.** A lost answer (`WriteOutcomeUnknownError`) means the whole call may have landed or none of it: `attempted` lists every record of the request. After a create, the SDK reads the records back from the organization's PDS: every created and updated record there with the CID it computed means the call landed and it returns normally; another record at a created key is `RecordAlreadyExistsError` (most likely the key was taken and nothing was written, but a call that landed and was changed since looks the same, so its message says so); anything else stays unknown. Calling again is safe exactly when the operation's reference says it is.
- **Delete and undo functions** (`deleteActivity`, `deleteProject`, `deleteCollection`, `deleteBadgeAward`, `deleteBadgeDefinition`, `deleteBadgeResponse`, `deleteAttachment`, `deleteContribution`, `deleteContributorInformation`, `deleteRights`, `deleteMeasurement`, `deleteEvaluation`, `deleteAcknowledgement`, `deleteLocation`, `deleteVocabularyTag`, `deleteWorkScopeTag`, `deleteFeature`, `deleteFundingReceipt`, `deleteProfile`, `deleteOrganization`, `unlike`, ...) take the organization's own record and are safe to repeat: deleting a record that is already gone counts as deleted (for a member, only where CGS allows the delete at all: `deleteProfile` and `deleteOrganization` need `admin`). Those two are safe to repeat only with `cid`: without it a repeat also deletes a new record created at `self` since. Each is a separate `deleteRecord` request that keeps its `cid` check.
- Blobs go to the organization's repo (their own `uploadBlob` requests, before the write), so its records never point at blobs the repo does not have. A `TypedBlobRef` in a media field is reused without `uploadBlob` only if the blob already exists in the organization's repo; the SDK does not fetch or copy it from the account's repo or elsewhere, and a missing blob surfaces the CGS/PDS write error.

## Pitfalls

- `{ repo }` with a DID other than the signed-in account's and no `cgs` on the context throws a `TypeError` before any request. (`{ repo }` with the account's own DID writes to its own repo and needs no `cgs`.)
- Passing the org as the second argument (`createProject(context, { repo })`) is treated as input and throws an `InvalidInputError`; `{ repo }` is always last.
- A call is one token and one request (`applyWrites`, or `putRecord` for a single update), plus a token and a request per blob. A session without the scope for the method fails before that request is sent; blobs uploaded earlier stay uploaded.
