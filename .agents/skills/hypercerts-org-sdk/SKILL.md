---
name: hypercerts-org-sdk
description: "Write and update Hypercerts and Certified records (org.hypercerts.*, app.certified.*) on a PDS from an app with @hypercerts-org/sdk: setting up the SDK context from an authenticated @atproto/lex Client, choosing the right operation and subpath, uploading blobs, and handling write errors without duplicates. Use when app code imports @hypercerts-org/sdk, or the user wants to create, link, write, update, edit, change or patch hypercert-related records from an app. Not for changing the SDK's own source."
metadata:
  author: hypercerts-org
  version: "19"
---

# @hypercerts-org/sdk

The SDK turns plain input objects into validated `org.hypercerts.*` / `app.certified.*` records and writes them to the signed-in account's repo. It never logs in and never retries.

The TSDoc on each export is the full reference. Read it in `node_modules/@hypercerts-org/sdk/dist/**/*.d.ts` before guessing a field. Each domain has its own reference file with examples and field tables (see [Domains](#4-domains)).

> To publish work, create a project with `createProject`. An Activity on its own may not show up or work in other apps in the ecosystem; apps expect a project (a collection with type `project` that holds its activities). That is why `createProject` exists.

## 1. Install

```sh
pnpm add -E @hypercerts-org/sdk@beta @atproto/lex @hypercerts-org/lexicon
```

`@atproto/lex` and `@hypercerts-org/lexicon` are peer dependencies. On pnpm 11+, installing fails with `ERR_PNPM_IGNORED_BUILDS` for `core-js` until you add this to `pnpm-workspace.yaml`:

```yaml
allowBuilds:
  core-js: false
```

## 2. Create the context once

The app does the authentication itself (OAuth, app password, ...). Wrap the resulting session in an `@atproto/lex` `Client`:

```ts
// sdk.ts
import { Client } from "@atproto/lex";
import { createSDKContext } from "@hypercerts-org/sdk";

// `session` comes from the app's own auth code, e.g. an @atproto/oauth-client-node session.
export const context = createSDKContext({ client: new Client(session) });
```

Make a new context when the signed-in account changes. Records are written to the account behind `client`, unless a call passes `{ repo: orgDid }` as its last argument to write to an organization through the Certified Group Service. That needs `cgs: { url }` (plus `did` only for a CGS with a custom service DID) in `createSDKContext`; a server with no signed-in user can use a CGS API key instead (`cgs.auth`, no `client`). With OAuth, the session needs an `rpc:` scope for each CGS method it uses. See [references/org-writes.md](references/org-writes.md) for the scopes, roles and guards.

To read another account's record (a `{ uri }` that is not in your repo), the SDK looks up that account's DID document to find its PDS. By default it uses its own resolver and keeps each document in memory for up to an hour per context. If the app has an `@atproto/oauth-client` (or `@atproto/oauth-client-node`) client, pass its resolver to reuse the cache it already has:

```ts
export const context = createSDKContext({
  client: new Client(session),
  didResolver: oauthClient.identityResolver, // the resolver, not `oauthClient` itself
  // Server-side apps should pass an SSRF-safe fetch (e.g. safeFetchWrap from @atproto-labs/fetch-node):
  fetch: safeFetch,
});
```

`didResolver` accepts any object with `resolve(did)` that returns a DID document or `{ didDoc }`. `fetch` is used for the SDK's own HTTP requests (other accounts' PDSes when resolving `{ uri }` strong references, the default DID resolver, and CGS). A `didResolver` you pass does its own lookups, so `fetch` does not protect them. CGS requests go through `fetch` too, and `safeFetchWrap` blocks `http:`, custom ports and private or loopback addresses: with a local or private CGS (`http://localhost:3000`, `10.0.0.5`), every CGS write fails as `WriteOutcomeUnknownError` although nothing was sent. Use a `fetch` that lets your CGS host through, or leave `fetch` out in that environment.

## 3. Import from subpaths

| Import from                    | Exports                                                                                                                                                                                                |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@hypercerts-org/sdk`          | `createSDKContext`, `SDKContext`, `CgsConfig`, `CgsAuth`, `ApiKeyContextOptions`, `CreateOptions`, `WriteOptions`, `DidDocumentResolver`, `WriteError`, `WriteRejectedError`, `RecordAlreadyExistsError`, `WriteOutcomeUnknownError`, `WriteResultMismatchError`, `ServiceAuthError`, `SignatureError`, `PermissionError`, `RecordResolutionError`, `RecordResolutionReason`, `Signer` |
| `@hypercerts-org/sdk/activity` | `createActivity`, `updateActivity`, `deleteActivity`, `createRights`, `updateRights`, `deleteRights`, `createContribution`, `updateContribution`, `deleteContribution`, `createContributorInformation`, `updateContributorInformation`, `deleteContributorInformation`, `RecordTarget`, `RecordAlreadyExistsError`, `ServiceAuthError`, `SignatureError`, `RecordResolutionError`, `Write*` errors, input/result types |
| `@hypercerts-org/sdk/actor`    | `createProfile`, `updateProfile`, `deleteProfile`, `ProfileAlreadyExistsError`, `RecordAlreadyExistsError`, `ServiceAuthError`, `SignatureError`, `RecordResolutionError`, `Write*` errors, `ProfileInput`, `UpdateProfileInput`, `DeleteProfileInput` |
| `@hypercerts-org/sdk/funding`  | `createFundingReceipt`, `updateFundingReceipt`, `deleteFundingReceipt`, `RecordTarget`, `RecordAlreadyExistsError`, `ServiceAuthError`, `SignatureError`, `RecordResolutionError`, `Write*` errors, `FundingParty`, `FundingReceiptInput`, `CreateFundingReceiptResult`, `UpdateFundingReceiptInput`, `UpdateFundingReceiptResult`, `DeleteFundingReceiptInput` |
| `@hypercerts-org/sdk/location` | `createLocation`, `updateLocation`, `deleteLocation`, `RecordTarget`, `RecordAlreadyExistsError`, `RecordResolutionError`, `ServiceAuthError`, `SignatureError`, `Write*` errors, `LocationInput`, `LocationValue`, `UpdateLocationInput`, `DeleteLocationInput` |
| `@hypercerts-org/sdk/tag`      | `createVocabularyTag`, `updateVocabularyTag`, `deleteVocabularyTag`, `createWorkScopeTag`, `updateWorkScopeTag`, `deleteWorkScopeTag`, `RecordTarget`, `RecordAlreadyExistsError`, `ServiceAuthError`, `SignatureError`, `RecordResolutionError`, `Write*` errors, input/result types |
| `@hypercerts-org/sdk/feature`  | `createFeature`, `updateFeature`, `deleteFeature`, `RecordTarget`, `RecordAlreadyExistsError`, `ServiceAuthError`, `SignatureError`, `RecordResolutionError`, `Write*` errors, `FeatureInput`, `CreateFeatureResult`, `UpdateFeatureInput`, `UpdateFeatureResult`, `DeleteFeatureInput`, `LeafletDocument`, `LeafletDocumentInput` |
| `@hypercerts-org/sdk/organization` | `createOrganization`, `updateOrganization`, `deleteOrganization`, `OrganizationAlreadyExistsError`, `RecordAlreadyExistsError`, `ServiceAuthError`, `SignatureError`, `RecordResolutionError`, `Write*` errors, `OrganizationInput`, `CreateOrganizationInput`, `CreateOrganizationResult`, `UpdateOrganizationInput`, `UpdateOrganizationResult`, `DeleteOrganizationInput`, `LeafletDocument`, `LeafletDocumentInput` |
| `@hypercerts-org/sdk/social`   | `followAccount`, `followEntity`, `like`, `repost`, `unfollowAccount`, `unfollowEntity`, `unlike`, `unrepost`, `RecordAlreadyExistsError`, `ServiceAuthError`, `SignatureError`, `RecordResolutionError`, `Write*` errors and input types |
| `@hypercerts-org/sdk/badge`    | `createBadgeDefinition`, `updateBadgeDefinition`, `deleteBadgeDefinition`, `awardBadge`, `deleteBadgeAward`, `respondToBadgeAward`, `deleteBadgeResponse`, `RecordTarget`, `RecordAlreadyExistsError`, `PermissionError`, `ServiceAuthError`, `SignatureError`, `RecordResolutionError`, `Write*` errors, input/result types |
| `@hypercerts-org/sdk/context`  | `createAttachment`, `updateAttachment`, `deleteAttachment`, `createMeasurement`, `updateMeasurement`, `deleteMeasurement`, `createEvaluation`, `updateEvaluation`, `deleteEvaluation`, `createAcknowledgement`, `updateAcknowledgement`, `deleteAcknowledgement`, `KeptContentBlob`, `UpdateContentItem`, `KeptAttachmentBlob`, `UpdateAttachmentContentItem`, `RecordTarget`, `RecordAlreadyExistsError`, `ServiceAuthError`, `SignatureError`, `RecordResolutionError`, `Write*` errors, input/result types |
| `@hypercerts-org/sdk/blob`     | `uploadBlob`, `ServiceAuthError` |
| `@hypercerts-org/sdk/signature` | `signerFromKeypair`, `signRecord`, `attestationCid`, `Signer`, `SignatureEntry`, `SignRecordOptions`, `UnsignedSignatureEntry`, `SignatureError` |
| `@hypercerts-org/sdk/collection` | `createCollection`, `updateCollection`, `addCollectionItems`, `removeCollectionItems`, `addActivityToCollection`, `deleteCollection`, `RecordTarget`, `RecordAlreadyExistsError`, `ServiceAuthError`, `SignatureError`, `RecordResolutionError`, `Write*` errors, input/result types |
| `@hypercerts-org/sdk/project`  | `createProject`, `updateProject`, `deleteProject`, `addActivityToProject`, `RecordTarget`, `DeleteProjectInput`, `RecordAlreadyExistsError`, `ServiceAuthError`, `SignatureError`, `RecordResolutionError`, `Write*` errors, `ProjectInput`, `ProjectActivityInput`, `CreateProjectResult`, `ProjectActivityResult`, `UpdateProjectInput`, `UpdateProjectActivityInput`, `UpdateProjectResult` |
| `@hypercerts-org/sdk/group`    | `listGroupMemberships`, `listGroupMembers`, `addGroupMember`, `removeGroupMember`, `setGroupMemberRole`, `ServiceAuthError`, `WriteError`, `WriteRejectedError`, `WriteOutcomeUnknownError`, `GroupRole`, `AssignableGroupRole`, `GroupMember`, `GroupMembership`, input/result types |

The activity, collection, context, feature, organization and project entry points export both Leaflet types. `LeafletDocument` is the native lexicon type. Use `LeafletDocumentInput` for descriptions that can also arrive as JSON with `{ $link }` image references.

The root entry does not re-export operations. `import { createActivity } from "@hypercerts-org/sdk"` fails.

`TypedBlobRef` is the `@atproto/lex` type, not re-exported by the SDK. In TypeScript import it as `import type { TypedBlobRef } from "@atproto/lex";`.

### Deterministic record keys (`rkey`)

Every create function (`create*`, `awardBadge`, `respondToBadgeAward`, `like`, `repost`, `followAccount`, `followEntity`) accepts `{ rkey }` in its options: the same last argument as `{ repo }` and `{ swapCommit }` (type `CreateOptions`, exported by the root and every domain subpath that exports `WriteOptions`). Omit it and keys are chosen as before: a fixed `self`, an input-decided tag key, or a fresh TID.

```ts
import { createActivity } from "@hypercerts-org/sdk/activity";
import { createProject } from "@hypercerts-org/sdk/project";

// Activity uses the `any` key rule: any valid AT Protocol record key.
const activity = await createActivity(context, input, { rkey: "maearth-12345" });
// Project uses the `tid` key rule: 13-character canonical TID.
const project = await createProject(context, input, { rkey: "3k2a4b5c6d7ef" });
```

- Key rules come from the record's lexicon: `any` (Activities, Features, vocabulary tags) accepts any valid AT Protocol record key (`a-z`, `A-Z`, `0-9`, `.`, `_`, `~`, `:`, `-`; 1 to 512 characters; not `.` or `..`); `tid` (Projects, Collections, most records) requires a canonical TID (13 base32-sortable characters, first character in `234567abcdefghij`); fixed-key records (`literal:self`, so `createProfile` and `createOrganization`) reject `rkey` with `InvalidInputError`. An invalid or rejected `rkey` throws `InvalidInputError` naming the key rule and a valid key shape, before any request is sent.
- `rkey` names only the call's top-level record (the Activity, Project, Collection, award, like, ...). Supporting records created in the same call (a new rights record, tag, location, Activity, badge definition) keep their own keys. `createVocabularyTag`'s `rkey` overrides `<category>.<key>`; the tag's `category` and `key` fields are unchanged.
- `rkey` works for personal PDS writes and `{ repo: orgDid }` organization writes through CGS. On your own repository, a single-record keyed create uses `putRecord` and needs both `create` and `update` OAuth permission on that collection; calls that create supporting records in one batch and CGS writes use `applyWrites` and need only `create`.
- A taken key throws `RecordAlreadyExistsError` and never overwrites the existing record. Choose another key, or pass the existing record as `{ uri }` where the input accepts one. An identical keyed retry on the reference PDS (same content, including `createdAt`, so the same CID) is a harmless no-op that returns the existing record instead.
- With `rkey`, retrying after `WriteOutcomeUnknownError` is safe while the record at that key exists: an atomic create either creates everything or fails with `RecordAlreadyExistsError`, most likely from the first attempt. If that record was deleted in between, a retry writes new supporting records too. Compare the stored record's CID and every entry in `attempted` (supporting records included) before relying on the records; mere existence at the key does not prove this call wrote it. Without `rkey`, a retry can duplicate records under new keys.

## 4. Domains

Operations are grouped by domain, each under its own subpath. Read the domain's reference before writing code for it.

| Domain | Import | Reference |
| - | - | - |
| Activity (create, update, delete hypercert claims; rights, contributors, contributions, locations, CEL work scopes; edit or delete a rights, contribution or contributor-information record on its own) | `@hypercerts-org/sdk/activity` | [references/activity.md](references/activity.md) |
| Profile (create the account's `app.certified.actor.profile`, update it, or delete it; `updateProfile` creates it if absent) | `@hypercerts-org/sdk/actor` | [references/profile.md](references/profile.md) |
| Location (create, update, delete a standalone `app.certified.location`, shared by several activities) | `@hypercerts-org/sdk/location` | [references/location.md](references/location.md) |
| Funding (create, update, delete `org.hypercerts.funding.receipt` for donations, matches and grants, with anonymous donors, intermediaries, gross/net amounts and links to the funded record) | `@hypercerts-org/sdk/funding` | [references/funding.md](references/funding.md) |
| Tag (create, update, delete `org.hypercerts.vocab.tag` and `org.hypercerts.workscope.tag`) | `@hypercerts-org/sdk/tag` | [references/tag.md](references/tag.md) |
| Feature (create, update, delete `org.hypercerts.entity.feature`, with its tags and locations) | `@hypercerts-org/sdk/feature` | [references/feature.md](references/feature.md) |
| Collection (create, update, delete a Collection; batch-add or remove items; add an Activity) | `@hypercerts-org/sdk/collection` | [references/collection.md](references/collection.md) |
| Project (create, update, delete a Collection of type `project` with its Activities, or one default Activity; add an Activity to an existing Project). Use it to publish work: an Activity on its own may not show up or work in other apps | `@hypercerts-org/sdk/project` | [references/project.md](references/project.md) |
| Organization (create, update or delete `app.certified.actor.organization`, with its profile and locations; `updateOrganization` creates it if absent) | `@hypercerts-org/sdk/organization` | [references/organization.md](references/organization.md) |
| Social (follow accounts and records, like, repost, and undo them) | `@hypercerts-org/sdk/social` | [references/social.md](references/social.md) |
| Badge (`app.certified.badge.*`: create, update, delete definitions; award to an account or record, revoke an award; respond to an award, delete a response) | `@hypercerts-org/sdk/badge` | [references/badge.md](references/badge.md) |
| Context (create, update, delete attachments, measurements, evaluations, acknowledgements) | `@hypercerts-org/sdk/context` | [references/context.md](references/context.md) |
| Organization writes (any write operation with `{ repo: orgDid }`, through the Certified Group Service) | the operation's own subpath | [references/org-writes.md](references/org-writes.md) |
| Group (list the signed-in account's group memberships, list a group's members, add, remove or change the role of a member through the Certified Group Service) | `@hypercerts-org/sdk/group` | [references/group.md](references/group.md) |
| Signing (a `signer` on the context makes every written record carry a `createdVia` signature; sign a record yourself) | `@hypercerts-org/sdk/signature` | [references/signature.md](references/signature.md) |

Things to know before opening a reference:

- `createProfile` and `updateProfile` need an OAuth scope with both `create` and `update` on `app.certified.actor.profile`. With only `create` they fail with `WriteRejectedError` (403). The same applies to any create call with a supplied `rkey` that writes only one record on your own repository: it uses `putRecord`, so the OAuth session needs both `create` and `update` on that collection; calls that create supporting records in one batch use `applyWrites` and need only `create`.
- `deleteProfile` and `deleteOrganization` take only an optional `{ profile: { cid } }` / `{ organization: { cid } }`, never `{ uri }`: the record is always `self`, and a whole create or update result is rejected with `InvalidInputError`. They delete only that record, not the account or the other singleton.
- `updateLocation` takes the record to update in `location` (`{ uri, cid? }`) and the new location data in `data`, never in `location`. `updateVocabularyTag` cannot change a tag's `category` or `key`, and `updateWorkScopeTag` cannot change its `key`; create a new tag and set `supersededBy`.
- `location: { uri }` inside a location is a link to external data; a whole location given as `{ uri }` in `createActivity` reuses an existing record.
- `createOrganization` takes the name, avatar, banner and website in `profileIfMissing`, not in `organization`, and an existing location as `{ uri }`, never a bare string.
- Social create functions take the **subject**: `subject: { did }` for an account, `subject: { uri }` (a full record URI) for a record, and `via: { uri }`. Undo functions (`unlike`, `unrepost`, `unfollowAccount`, `unfollowEntity`) take **your own like, repost or follow record**, the `{ uri, cid }` the create function returned (`{ like: liked }`, `{ repost }`, `{ follow }`), not the subject, and return `void`. Keep what the create function returned. The keyed delete functions are stricter: they take only `{ uri, cid? }` and reject a whole create result; see [Pitfalls](#pitfalls).
- `awardBadge` returns `{ uri, cid, definition }` (the award is at the top) and takes `{ did }` or `{ uri }` as the subject and `{ uri }` or new fields as the definition; never build strong references or DID objects. `respondToBadgeAward` takes `award: { uri }` and works only as the award's recipient. `updateBadgeDefinition`'s `allowedIssuers: null` lets anyone award, `[]` no one.
- `createAttachment`, `createMeasurement`, `createEvaluation` and `createAcknowledgement` take a subject as `{ uri }`, never a bare string, and a measured value or score as a decimal string, never a number.
- `updateMeasurement`, `updateEvaluation` and `updateAcknowledgement` cannot change a record's `subjects`, `subject` or an acknowledgement's `context`: passing one throws `InvalidInputError`. Create a new record to point at something else.
- `createFundingReceipt` and `updateFundingReceipt` take `from`, `to` and `via` as `{ text }`, `{ did }` or `{ uri }` of an existing record, never a bare string; each amount needs its currency (`currency` for `amount`, `netCurrency` for `netAmount`).
- Group helpers use DID `repo`/`memberDid` and only `role: "member" | "admin"`; `listGroupMemberships` needs a signed-in account (no `repo`), a plain member can remove themselves, and CGS enforces roles. See [references/group.md](references/group.md).

## 5. Images and files

- Write operations (`create*`, `updateProfile`, `updateOrganization`, `updateCollection`, `updateActivity`, `updateProject`, `updateAttachment`, `updateContributorInformation`, `updateRights`, `updateBadgeDefinition`, `updateMeasurement`, `updateEvaluation`, `updateLocation`, `updateVocabularyTag`, `updateWorkScopeTag`, `updateFeature`, `addCollectionItems`, `addActivityToCollection`, `addActivityToProject`) upload `Blob`/`File` values for you (`image`, a badge definition's `icon`, a rights record's `attachment`, `content` of `createAttachment`, `updateAttachment`, `createEvaluation` and `updateEvaluation`, a profile or collection's `avatar` and `banner`, an organization's `logo`, a location's `{ blob }`, `data: { blob }` of `updateLocation`, a tag's `referenceDocument`).
- The same media fields also accept a `TypedBlobRef` (the `@atproto/lex` type, not re-exported by the SDK: `import type { TypedBlobRef } from "@atproto/lex";`) — the object `uploadBlob` returns, or a stored media field's inner ref — to reuse a blob **already in the target repository** without uploading it again. Pass the inner ref, not the stored wrapper object or the whole record: for example a stored activity's `image` is `{ $type: "org.hypercerts.defs#smallImage", image: ref }`, so pass `storedActivity.image.image` (or `(storedActivity.image as { image: TypedBlobRef }).image` after importing `TypedBlobRef`). The SDK validates the ref's MIME type and size against the target field's lexicon limits before the write, wraps it (`smallImage`/`largeImage`/`smallBlob`), and skips `uploadBlob`. The badge-definition `icon` is the exception: it is stored as the raw blob reference, not wrapped. Invalid MIME/size is an `InvalidInputError` naming the field and limit, with nothing uploaded or written. Reuse is same-repository only: the blob must exist in the repository written to (`{ repo: orgDid }` for an organization); the SDK does not fetch or copy blobs from another repository. A missing blob surfaces the underlying PDS/CGS write error and is never retried as an upload.
- To keep an already-uploaded blob when editing `content` in `updateAttachment` or `updateEvaluation`, pass `{ blobCid }` (or a `TypedBlobRef`).
- A string is stored as a URL and never fetched.
- In a browser pass the `File` from an `<input type="file">`. In Node make a `Blob` that carries its type, because the SDK cannot guess it: `await openAsBlob("./avatar.png", { type: "image/png" })` from `node:fs`.
- Use `uploadBlob` only when writing a record yourself with the client:

```ts
import { readFile } from "node:fs/promises";
import { uploadBlob } from "@hypercerts-org/sdk/blob";

const ref = await uploadBlob(context, await readFile("report.pdf"), {
  mimeType: "application/pdf",
});
// Embed `ref` in a record written soon after, or pass `ref` to a media field of a create/update
// call in the same repository to reuse it without uploading again. A PDS may delete blobs no
// record uses.
```

`uploadBlob(context, data, options?)`:

- `data` is a `Blob`, `File`, `Uint8Array` (including Node's `Buffer`) or `ArrayBuffer`. Strings (a path or URL) and streams are rejected; read a stream into a `Blob` or `Uint8Array` first.
- `options.mimeType` is required for bytes. A `Blob`/`File` uses its own `type` when it is omitted.
- It returns the blob ref (`ref`, `mimeType`, `size`) to embed in a record.
- The SDK does not check size or type limits. The PDS checks them on upload, and the record's lexicon checks them on write.

### Uploads are not part of the atomic write

Uploads happen before the write and are not rolled back, so a call that throws can leave blobs that no record references. A PDS usually deletes unreferenced blobs after a while, but that is not guaranteed, and a blob with the same content that another record already uses stays. After `WriteOutcomeUnknownError` or `WriteResultMismatchError` the records may exist, so the blobs may be referenced and publicly readable.

## 6. Handle failures

Order of work: validate input → read `{ uri }` records → upload blobs → validate against lexicons → sign (only with a `signer`) → one write. The SDK never retries.

`WriteError` is the base class of every error thrown when the write itself fails. Its subclasses `WriteRejectedError`, `WriteOutcomeUnknownError`, `WriteResultMismatchError` and `RecordAlreadyExistsError` — along with the pre-write error classes `InvalidInputError`, `ServiceAuthError`, `SignatureError`, `PermissionError` and `RecordResolutionError` — are exported from the root `@hypercerts-org/sdk` entry point as well as the domain subpaths that throw them. `ProfileAlreadyExistsError` from `/actor` and `OrganizationAlreadyExistsError` from `/organization` extend `RecordAlreadyExistsError`. `instanceof WriteError` catches every post-send write error.

Every `WriteError` has `attempted`: the URI and CID of every record in the request, in request order (a delete or undo function called without `cid` has an empty `attempted`; its message names the URI). The order below is that of the plan: for `createActivity` the Activity is last; for `updateProfile`, `updateOrganization`, `updateCollection`, `updateActivity`, `updateProject`, `updateAttachment`, `updateContribution`, `updateContributorInformation`, `updateRights`, `updateBadgeDefinition`, `updateMeasurement`, `updateEvaluation`, `updateAcknowledgement`, `updateLocation`, `updateVocabularyTag`, `updateWorkScopeTag`, `updateFeature`, `updateFundingReceipt`, `addCollectionItems`, `removeCollectionItems`, `addActivityToCollection` and `addActivityToProject` the updated (or created singleton) record is last, after any newly created supporting records (it is the only entry when no new supporting records were created, and `attempted` is empty if an explicit `cid` check, such as `profile.cid`, failed before writing); for `createCollection` the Collection is last, after the records it points at; for `createProject` the Project is last, after its Activities and their records; for `awardBadge` the award is last, after a new definition; for `createOrganization` the organization is last.

| Error                      | Meaning                                                                                        | What to do                                    |
| -------------------------- | ---------------------------------------------------------------------------------------------- | --------------------------------------------- |
| `InvalidInputError`        | Bad input. The message names the field (e.g. `contributors[1].weight`). Nothing written. When a schema refused it, `cause.issues` hold the path of each problem. Extends `TypeError`. | Fix the input, or tell the user it cannot be used. |
| `TypeError`                | The context or `signer` is not set up for the call (no `cgs`, for example). Nothing sent.      | Fix your code; it is not the user's input. Log it. |
| `ServiceAuthError`         | PDS failed/refused `getServiceAuth`, so the CGS request for `lxm` was not sent (`lxm`, `cause`). Nothing written; blobs uploaded earlier in the call stay uploaded. The message names the missing `rpc:` scope. | Prompt re-auth / add the scope the message names. |
| `SignatureError`           | Only with a `signer` on the context: it threw or returned a signature the SDK rejected (`key`). Nothing written; blobs uploaded earlier stay uploaded. | Fix the signer and call again. What is checked and the likely causes: [references/signature.md](references/signature.md#errors). |
| `PermissionError`          | Pre-write protocol permission check failed (not allowed issuer / not recipient). Nothing written. | Surface as forbidden; do not retry.        |
| `RecordResolutionError`    | A read before the write failed: a referenced `{ uri }`, its owner's PDS, the repo's latest commit, or whether a chosen key is free (`target`, `reason`: `"not_found" \| "invalid" \| "unavailable"`). Nothing written. | Retry only if `"unavailable"` (network incl. a failed DNS lookup, timeout, 5xx, 429). `"not_found"`/`"invalid"` (incl. 401/403 and a protocol or port your `fetch` refused with a 4xx) fail again: fix or report. A private address `safeFetchWrap` blocked is `"unavailable"` (it looks like a network error), so a retry fails again. |
| `Error`                    | Not authenticated, a blob upload failed, or a Collection/Project is full. Nothing written.     | Fix auth or retry upload.                     |
| `WriteRejectedError`       | PDS or CGS answered 4xx. Nothing created or changed, unless `cause` is a `WriteOutcomeUnknownError` (a `RecordAlreadyExistsError` found by reading back after a lost answer, on CGS or after a PDS batch write): then the batch may have landed. `status`, `code`. | Safe to fix and retry, but if `cause` is a `WriteOutcomeUnknownError`, check `attempted` first. `InvalidSwap`: see [Concurrent changes](#concurrent-changes-invalidswap); delete and undo functions throw it with `InvalidSwap` when you passed a `cid` the record no longer has; it was not deleted. |
| `RecordAlreadyExistsError` | A key you chose is taken (a `WriteRejectedError`). `uri` names the record. Nothing written, unless `cause` is a `WriteOutcomeUnknownError` (read-back after a lost answer on CGS or a taken key on a PDS batch): the taken key is then only the likely reason, and the batch may have landed. | Use it as `{ uri }`, or choose another key. If `cause` is a `WriteOutcomeUnknownError`, check `attempted` first. |
| `WriteOutcomeUnknownError` | Network error, timeout or 5xx. The records may exist. `attempted` lists every URI (empty for a delete or undo without `cid`; the message names the URI). | Check `attempted` before retrying. Which operations are safe to repeat: see [Pitfalls](#pitfalls). |
| `WriteResultMismatchError` | Created, but the PDS reported other URIs/CIDs (`reported` vs `attempted`).                     | Do not retry. Log it and inspect the records. |

```ts
import { Client } from "@atproto/lex";
import {
  createActivity,
  WriteOutcomeUnknownError,
  WriteRejectedError,
} from "@hypercerts-org/sdk/activity";

try {
  return await createActivity(context, input);
} catch (error) {
  if (error instanceof WriteRejectedError) {
    // A `cause` that is a WriteOutcomeUnknownError (CGS read-back after a lost answer) means the
    // write may have landed: check `error.attempted` as below before calling again.
    if (error.cause instanceof WriteOutcomeUnknownError) throw error;
    // Otherwise nothing exists; safe to correct the input and call again.
    throw new Error(`PDS rejected the activity (${error.code ?? error.status})`, { cause: error });
  }
  if (error instanceof WriteOutcomeUnknownError) {
    // The write is all-or-nothing, so checking the Activity (last in `attempted` for `createActivity`) is enough.
    const activity = error.attempted.at(-1);
    const exists = activity && (await recordExists(context.client, activity.uri));
    if (exists) return { uri: activity.uri, cid: activity.cid }; // it went through
    throw error; // still unknown or not created: let the user retry deliberately
  }
  throw error;
}
```

`recordExists` is your own helper around `com.atproto.repo.getRecord`, which returns `RecordNotFound` when the record is missing.

### Concurrent changes (`InvalidSwap`)

`applyWrites` cannot say "only if this record is absent" or "only if it is unchanged". `createOrganization`, `updateProfile`, `updateOrganization`, `updateCollection`, `updateActivity`, `updateProject`, `updateAttachment`, `updateContribution`, `updateContributorInformation`, `updateRights`, `updateBadgeDefinition`, `updateMeasurement`, `updateEvaluation`, `updateAcknowledgement`, `updateLocation`, `updateVocabularyTag`, `updateWorkScopeTag`, `updateFeature`, `updateFundingReceipt`, `addCollectionItems`, `removeCollectionItems`, `addActivityToCollection` and `addActivityToProject` decide something from what they read. When one request writes several records (`createOrganization`, or an update that also creates new supporting records or items), the SDK reads the account's latest commit first, then the records, and sends the write conditional on that commit. If **anything** wrote to the account in between (even an unrelated record, such as a post), the PDS refuses the whole request: `WriteRejectedError` with `code === "InvalidSwap"`. When the only change is one record (updating a profile, organization, collection, activity, project, attachment, contribution, contributor information, rights, badge definition, measurement, evaluation, acknowledgement, location, tag, feature or funding receipt record without new supporting records, removing items, or adding existing `{ uri }` items), the SDK sends it conditional on that record's own version (`putRecord` with `swapRecord`), so only a change to that record fails. Passing an explicit target `cid` that no longer matches the stored record fails with the same `InvalidSwap` (`attempted: []`). For the singletons, `profile.cid` and `organization.cid` do so also when no record exists; the other update operations throw `RecordResolutionError` with `reason: "not_found"` for a missing target, before they check the `cid`. It is checked before the first upload and again before the write, so a change that lands during the uploads fails after the blobs are uploaded (they are not rolled back; see [Uploads are not part of the atomic write](#uploads-are-not-part-of-the-atomic-write)). Either way nothing was written and nothing is wrong with the input. The SDK never retries or merges. Calling again reads everything afresh, so it is safe, but a stale explicit `cid` fails the same way every time: call again without it, or with the current CID.

Through CGS (`{ repo: orgDid }`) a call that writes several records is guarded differently: see [references/org-writes.md](references/org-writes.md).

To guard a write yourself, pass `swapCommit` in the last argument (`{ swapCommit }`, or `{ repo, swapCommit }`): the CID of the repository's latest commit, read with `com.atproto.sync.getLatestCommit` from the PDS that hosts it **before** the records you base the change on. It goes on the call's write request and replaces the commit the SDK would read itself. If anything wrote to the repository since (any member, on a group's), you get `WriteRejectedError` with `code === "InvalidSwap"` and nothing is written. Calling again with the same commit fails the same way: read a new commit and the records again. A value that is not a CID throws `InvalidInputError`. `uploadBlob` does not take it.

```ts
// `pdsUrl` is the PDS that hosts the repository; `context` and `input` come from your app.
const url = `${pdsUrl}/xrpc/com.atproto.sync.getLatestCommit?did=${orgDid}`;
const response = await fetch(url);
const { cid: swapCommit } = await response.json();
// An error body has no `cid`, and `swapCommit: undefined` would send the write unguarded.
if (!response.ok || typeof swapCommit !== "string") {
  throw new Error(`getLatestCommit failed (HTTP ${response.status})`);
}
await updateCollection(context, input, { repo: orgDid, swapCommit });
```

A taken key has the same `code`, but calling again cannot fix it. `RecordAlreadyExistsError` (and its subclasses `OrganizationAlreadyExistsError` and `ProfileAlreadyExistsError`) is a `WriteRejectedError` too, so rule it out first:

```ts
import {
  createOrganization,
  RecordAlreadyExistsError,
  WriteRejectedError,
} from "@hypercerts-org/sdk/organization";

try {
  return await createOrganization(context, input);
} catch (error) {
  if (
    error instanceof WriteRejectedError &&
    error.code === "InvalidSwap" &&
    !(error instanceof RecordAlreadyExistsError)
  ) {
    return await createOrganization(context, input); // reads everything afresh
  }
  throw error;
}
```

`addActivityToCollection` and `addActivityToProject` use the same check, with `WriteRejectedError` from their own subpaths. Calling again does not help when the cause is a taken `key` of a new tag in the new Activity: pass `{ uri }` or choose another key.

## Pitfalls

- `createSDKContext({ client: session })` or passing an `@atproto/api` `Agent` throws. Wrap it: `new Client(session)`.
- `didResolver: oauthClient` throws. Pass `oauthClient.identityResolver`.
- Passing an `uploadBlob` result as a media field is accepted **only** when the blob already exists in the target repository; pass the inner `TypedBlobRef` (for example `activity.image.image`), never a stored `{ $type: "#smallImage", image }` wrapper or the record. A `TypedBlobRef` from another repository is not fetched or copied; the write surfaces the PDS/CGS error. Invalid MIME/size against the target field is an `InvalidInputError` before upload or write. To upload new bytes, pass the `Blob`/`File`.
- Retrying blindly after `WriteOutcomeUnknownError` duplicates every record under new keys, unless the create call supplied `rkey`: while the record at that `rkey` exists, a retry either creates everything or fails with `RecordAlreadyExistsError` (if the record was deleted in between, a retry writes new supporting records too; compare the stored CID with `attempted` before relying on the records; to create another record use a new key). Without `rkey`, calling again is safe only for operations that create what is absent or only delete: `createProfile`, `createVocabularyTag` (check each URI in `attempted`; a refusal means a key is taken), `createOrganization` (it reads its fixed-key organization before every attempt), `removeCollectionItems` (it only removes: a retry writes nothing, `removed: 0`, or is refused with `InvalidSwap` if you passed `collection.cid`), the delete functions (`deleteActivity`, `deleteProject`, `deleteCollection`, `deleteBadgeAward`, `deleteBadgeDefinition`, `deleteBadgeResponse`, `deleteAttachment`, `deleteContribution`, `deleteContributorInformation`, `deleteRights`, `deleteMeasurement`, `deleteEvaluation`, `deleteAcknowledgement`, `deleteLocation`, `deleteVocabularyTag`, `deleteWorkScopeTag`, `deleteFeature`, `deleteFundingReceipt`, and `deleteProfile` and `deleteOrganization` only with `cid`: without it a repeat also deletes a new record another writer created at `self` since, so read it first), and the undo functions (`unlike`, `unrepost`, `unfollowAccount`, `unfollowEntity`). Every other operation is not safe to repeat without `rkey` (the add operations take no `rkey`): `createActivity`, `createRights`, `createContribution`, `createContributorInformation`, `createLocation`, `createWorkScopeTag`, `createFeature`, `createCollection`, `createProject`, `createFundingReceipt`, `addCollectionItems`, `addActivityToCollection`, `addActivityToProject`, `createAttachment`, `createMeasurement`, `createEvaluation`, `createAcknowledgement`, `createBadgeDefinition`, `awardBadge`, `respondToBadgeAward`, `followAccount`, `followEntity`, `like` and `repost`. Check `attempted` first. The three add operations are safe only as the next bullet says. `updateProfile`, `updateOrganization`, `updateActivity`, `updateProject`, `updateCollection`, `updateAttachment`, `updateContribution`, `updateContributorInformation`, `updateRights`, `updateBadgeDefinition`, `updateMeasurement`, `updateEvaluation`, `updateAcknowledgement`, `updateLocation`, `updateVocabularyTag`, `updateWorkScopeTag`, `updateFeature` and `updateFundingReceipt` are not safe to repeat for another reason: a repeat reads the stored record again and applies your patch to it, so it applies the change a second time if the first attempt succeeded, and creates any new supporting records (new locations, tags or Activities) again under new keys. Read the record first.
- The keyed delete functions (`deleteActivity`, `deleteProject`, `deleteCollection`, `deleteBadgeAward`, `deleteBadgeDefinition`, `deleteBadgeResponse`, `deleteAttachment`, `deleteContribution`, `deleteContributorInformation`, `deleteRights`, `deleteMeasurement`, `deleteEvaluation`, `deleteAcknowledgement`, `deleteLocation`, `deleteVocabularyTag`, `deleteWorkScopeTag`, `deleteFeature`, `deleteFundingReceipt`; `deleteProfile` and `deleteOrganization` take only `{ cid }`, see their references) take `{ <field>: { uri, cid? } }` (`tag` for both tag kinds). Pass `{ uri: created.uri, cid: created.cid }`, not the whole result of the create function: `{ activity: created }` type-checks, then throws `InvalidInputError` when the result has fields besides `uri` and `cid`, which most create results do (for example `locations`, `items`, `definition`). This differs from the undo functions and from `createRights`, `createContribution` and `createContributorInformation`, whose results are exactly `{ uri, cid }` and can be passed as they are. The same `{ uri, cid? }` (type `RecordTarget`) names the record in `updateActivity` (`activity`), `updateProject` (`project`), `updateAttachment` (`attachment`), `updateContribution` (`contribution`), `updateContributorInformation` (`contributorInformation`), `updateRights` (`rights`), `updateBadgeDefinition` (`definition`), `updateMeasurement` (`measurement`), `updateEvaluation` (`evaluation`), `updateAcknowledgement` (`acknowledgement`), `updateLocation` (`location`), `updateVocabularyTag` and `updateWorkScopeTag` (`tag`), `updateFeature` (`feature`), `updateFundingReceipt` (`receipt`), `updateCollection`, `addCollectionItems`, `removeCollectionItems` and `addActivityToCollection` (`collection`), and `addActivityToProject` (`project`). Without `cid` a delete removes whatever version is stored; an update, add or remove builds the new record from the latest read and fails if the record changed since.
- `addCollectionItems`, `addActivityToCollection` and `addActivityToProject` skip an existing `{ uri }` that is already an item (`deduplicate`, default `true`), so repeating one after `WriteOutcomeUnknownError` is safe when every entry is an existing `{ uri }`: an entry that already landed is skipped, and nothing is written when all of them are. A repeat that carries new Activities, Features or Collections, or `deduplicate: false`, adds them again. With a pinned `cid`, a repeat after an applied append fails with `InvalidSwap`: leave `cid` out.
- An item of `createCollection`, `addCollectionItems` or the `items` of `updateCollection` is `{ activity }`, `{ feature }`, `{ collection }` or `{ uri }`, never a bare Activity input; `{ uri }` may point to any valid record AT-URI (`at://<did>/<collection>/<rkey>`), including Activities, Features, Collections, profiles or badge awards (reported with `type: "record"` for lexicons other than Activity/Feature/Collection).
- An entry of `createProject`'s `activities` is `{ activity, weight? }`, where `activity` is the data of a new Activity or `{ uri }` of an existing one (not `{ uri }` at the entry's top level), never a bare Activity input, and a Project takes no `type` or `items`. Without `activities` it creates one default Activity from the Project's own fields, which needs a `shortDescription`; `activities: []` is an `InvalidInputError`; see the [default Activity](references/project.md#the-default-activity) for what is copied and the limits (for example, a banner over 5 MB is not copied).
- `updateProject`'s `activities` replaces only the Activity items, and a listed Activity keeps its stored weight (omit `weight`), CID and item fields; see [references/project.md](references/project.md#updateproject).
- `addActivityToCollection` and `addActivityToProject` take `collection` / `project` as `{ uri, cid? }`, never a bare string, and return the counts `added` and `skipped` (`1` or `0`), not booleans; see [references/collection.md](references/collection.md#addactivitytocollection).
- Without `rkey`, a vocabulary tag's key is `<category>.<key>` exactly as you pass it; a supplied `rkey` replaces the record key while leaving the tag's `category` and `key` fields unchanged. A dot in either part throws an `InvalidInputError`; the SDK does not normalise the parts.
- A work-scope tag URI is not a vocabulary tag URI: each field accepts one collection, and a `{ uri }` of another throws an `InvalidInputError`.
- One write holds at most 200 records on the reference PDS. A larger call throws an `InvalidInputError` before anything is written; the SDK does not split it. Create some records first and pass their URIs.
- The SDK reads a record you reference only to pin its CID in a strong reference (`{ uri }` inputs, the `subject` of `like` and `repost`, `via`); a record it cannot read stops the call. A plain DID or URI (`followAccount`'s `subject.did`, `followEntity`'s `subject.uri`) is stored as given and never looked up, so a mistyped one is stored too. Check it yourself if that matters.
- `{ repo }` goes in the **last** argument of every write function (`createProject(context, input, { repo: orgDid })`; for `uploadBlob` it is inside the options). A DID only, never a handle. A DID other than the signed-in account's, without `cgs` on the context, throws a `TypeError` before any request. Details and what is lost on an organization: [references/org-writes.md](references/org-writes.md).
- A `signer` on the context is for server-side code only, and `signatures` is never operation input. Everything else about signing, including what updates do to a record's existing signatures, is in [references/signature.md](references/signature.md).
- Do not call operations a subpath does not export, even if a TSDoc example mentions them.

## Verify

1. Imports come only from `@hypercerts-org/sdk`, `@hypercerts-org/sdk/activity`, `@hypercerts-org/sdk/actor`, `@hypercerts-org/sdk/badge`, `@hypercerts-org/sdk/collection`, `@hypercerts-org/sdk/context`, `@hypercerts-org/sdk/feature`, `@hypercerts-org/sdk/funding`, `@hypercerts-org/sdk/group`, `@hypercerts-org/sdk/location`, `@hypercerts-org/sdk/organization`, `@hypercerts-org/sdk/project`, `@hypercerts-org/sdk/social`, `@hypercerts-org/sdk/tag`, `@hypercerts-org/sdk/signature` or `@hypercerts-org/sdk/blob`. These are package subpaths, not file paths.
2. `tsc --noEmit` passes. The input types catch wrong field names and shapes.
3. `com.atproto.repo.getRecord` on each returned `uri` returns the record, and any references it holds match the URIs and CIDs the SDK returned.
