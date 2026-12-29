# Badge domain (`@hypercerts-org/sdk/badge`)

Read [../SKILL.md](../SKILL.md) first for setup, blob uploads and error handling. Every example assumes `context` from `createSDKContext`.

Single-target create functions accept `{ rkey }` to choose the top-level record's key (`createBadgeDefinition`, `awardBadge` and `respondToBadgeAward` require a TID); see [Deterministic record keys](../SKILL.md#deterministic-record-keys-rkey). On your own repository, a single-record keyed create uses `putRecord` and needs both `create` and `update` OAuth permission on that collection; calls that create supporting records in one batch use `applyWrites` and need only `create`.

Nine operations include `createBadgeDefinition`, `updateBadgeDefinition` and `deleteBadgeDefinition` (`app.certified.badge.definition`), `awardBadge`, `awardBadges`, `endorse` and `deleteBadgeAward` (`app.certified.badge.award`; deleting revokes), and `respondToBadgeAward` and `deleteBadgeResponse` (`app.certified.badge.response`). Definitions can be edited. An award and a response cannot: to change a response, delete it and respond again.

## createBadgeDefinition

`createBadgeDefinition(context, input)` creates one definition in your repo and returns `{ uri, cid }`.

```ts
import { createBadgeDefinition } from "@hypercerts-org/sdk/badge";

const definition = await createBadgeDefinition(context, {
  title: "Verified steward",
  badgeType: "verification", // free text; values outside the lexicon's known set are fine
  description: "Confirmed to manage the land they report on.",
  icon: iconFile, // a PNG, JPEG, WebP or SVG File/Blob of at most 1 MiB, from your app, uploaded for you
  allowedIssuers: ["did:plc:abc123"], // plain DIDs; the SDK stores them as DID objects
});
```

- `allowedIssuers`: omitted means **anyone** may award the badge; `[]` means **no one** may. You do not have to be on the list to create the definition, only to award it.
- `icon` is a `Blob`/`File` or a `TypedBlobRef` already in the target repository (reused without uploading; pass the inner ref); a URL is not accepted. A type or size the lexicon refuses, an invalid `TypedBlobRef`, and a `Blob` with an empty `type` throw `TypeError` before anything is uploaded or written; for an empty `type`, wrap the file in a `Blob` or `File` that has one. A `TypedBlobRef` must point at a blob already in the target repo (same-repo reuse only); a missing blob surfaces the PDS/CGS write error.
- Nothing is deduplicated: two calls create two definitions.

## updateBadgeDefinition

`updateBadgeDefinition(context, { definition: { uri, cid? }, title?, badgeType?, description?, icon?, allowedIssuers? })` changes a definition in your repo (or `{ repo }`) and returns `{ uri, cid }`: the same URI with a new CID. Omitted fields keep their stored value, `null` removes an optional field, and `createdAt` and fields the SDK does not know are kept.

```ts
import { updateBadgeDefinition } from "@hypercerts-org/sdk/badge";

// `created` came from createBadgeDefinition.
const updated = await updateBadgeDefinition(context, {
  definition: { uri: created.uri, cid: created.cid }, // `cid` optional: fails if the record changed since
  title: "Verified land steward",
  icon: newIconFile, // a PNG, JPEG, WebP or SVG File/Blob of at most 1 MiB; null removes the icon
  description: null, // removes the description
});

// No one can award the badge any more:
await updateBadgeDefinition(context, { definition: { uri: created.uri }, allowedIssuers: [] });
```

- **Awards already made do not change.** An award pins the definition's URI and the CID of the version it was made with. After an update they still point at the old CID, and the SDK neither finds nor re-pins them. `allowedIssuers` is checked when an award is made, so the new list applies only to later awards.
- `allowedIssuers` replaces the whole list. `[]` means **no one** may award; `null` removes the list, so **anyone** may. To lock a badge, pass `[]`, not `null`. Entries are plain DIDs, stored as given and never looked up.
- `title` and `badgeType` are required on the record: `null` throws `TypeError`; omit them to keep them. An update that sets no field throws `TypeError`.
- Pass `{ uri, cid }`, not the `definition` entry of an `awardBadge` result (it also has `created`): extra fields throw `TypeError`.
- A new `icon` is uploaded before the write when it is a `Blob`/`File`, or reused without uploading when it is a `TypedBlobRef` already in the target repo; the SDK checks its type and size first, like `createBadgeDefinition`. With `cid`, a stale one fails with `WriteRejectedError` (`InvalidSwap`) before the upload, and a change that lands during the upload fails after it.

## awardBadge

`awardBadge(context, { definition, subject, note?, url?, validFrom?, validUntil?, createdAt? })` creates an award in your repo and returns `{ uri, cid, definition }`: `uri` and `cid` are the award's, `definition` is the definition record with `created`.

`definition` is either the fields of a **new** definition (created in the same commit) or `{ uri }` of an **existing** one (read, never rewritten):

```ts
import { awardBadge } from "@hypercerts-org/sdk/badge";

// An existing badge, awarded to an account.
const { uri, definition } = await awardBadge(context, {
  definition: { uri: "at://did:plc:abc123/app.certified.badge.definition/3k2a4b5c6d7e8" },
  subject: { did: "did:plc:xyz789" },
  note: "Completed the stewardship course.",
  validUntil: "2027-06-01T00:00:00.000Z",
});
definition.created; // false

// A new badge awarded to a record (any type, any account's repository), one atomic commit.
await awardBadge(context, {
  definition: { title: "Field verified", badgeType: "verification" },
  subject: { uri: "at://did:plc:xyz789/org.hypercerts.claim.activity/3k2a4b5c6d7e8" },
});
```

- `subject` is `{ did }` (an account) or `{ uri }` (a record, identified by a DID, not a handle). You never build a strong reference or DID object: the SDK reads the record and pins its current CID.
- The award pins the definition by the CID it read. The repo written to (the signed-in account, or `{ repo }`, see [org-writes.md](org-writes.md)) must be in **that version's** `allowedIssuers` (omitted: anyone, `[]`: no one), otherwise `PermissionError` and nothing is written or uploaded.
- `validFrom` defaults to `createdAt` (which defaults to the time of the call). A `validUntil` earlier than `validFrom`, or than `createdAt` when `validFrom` is omitted, throws `TypeError`. Timestamps are stored as given. `validUntil` marks the award expired; it is not revocation.
- Awarding does not accept the badge for the recipient; they use `respondToBadgeAward`.
- The new definition and the award are one `applyWrites` commit: both exist, or neither does.
- After `WriteOutcomeUnknownError`, `attempted` lists the new definition (if any) first, then the award. Without `rkey`, calling again is not safe: it would create a second award. With a supplied `rkey`, a retry is safe while the award exists at that key: it either creates the definition (if any) and award or fails with `RecordAlreadyExistsError`; if that record was deleted in between, a retry writes new supporting records too. Compare the stored CID with the award entry of `attempted` (and the definition entry, if any) before treating the records as created.
- Nothing is deduplicated: awarding the same badge to the same subject twice creates two awards.

## awardBadges

Use one call to award the same badge to several distinct accounts or records. A saved definition allows 1–200 awards. A new definition takes one of the 200 writes, leaving room for 1–199 awards. The SDK rejects duplicates within the call and never splits a batch. It does not search for earlier awards.

```ts
import { awardBadges } from "@hypercerts-org/sdk/badge";

const result = await awardBadges(context, {
  definition: { uri: definitionUri },
  subjects: [{ did: participantDid }, { uri: activityUri }],
  note: "Completed the course.",
});
for (const { subject, uri, cid } of result.awards) {
  console.log(subject, uri, cid);
}
```

The result follows input order. The shared fields and issuer rules match `awardBadge`. Pass `{ repo: groupDid }` as the third argument to issue as a group. The SDK generates every award key. After `WriteOutcomeUnknownError`, check the URIs and CIDs in `attempted` before retrying because a second call can create duplicates.

## endorse

Use `endorse` when each account or group should have its own Endorsement badge. It accepts the subjects and shared award fields of `awardBadges`. Save the returned definition URI per repository.

```ts
import { endorse } from "@hypercerts-org/sdk/badge";

const first = await endorse(context, { subjects: [{ did: participantDid }] });
await endorse(context, {
  definitionUri: first.definition.uri,
  subjects: [{ uri: activityUri }, { did: secondParticipantDid }],
});
```

With a saved URI the SDK reads that definition directly and checks ownership, type, title and issuer eligibility. If it was removed, renamed or disabled, decide whether to run discovery again by omitting the URI.

Discovery chooses the oldest eligible `endorsement` definition with trimmed title `Endorsement`, breaking timestamp ties by URI. It stops with an error on an incomplete search, including a cursor after ten pages of 100. Only a complete miss creates a definition in the same commit as the awards. The 200-write limit includes that definition. A repository commit guard covers the search through the write on both personal and group accounts. On `InvalidSwap`, refresh and discover again. On an uncertain reply, check the attempted records before issuing any new awards.

## respondToBadgeAward

`respondToBadgeAward(context, { award: { uri }, response, weight?, createdAt? })` creates a response in **your** repo and returns `{ uri, cid }`. You must be the award's recipient.

```ts
import { respondToBadgeAward } from "@hypercerts-org/sdk/badge";

// The URI of the award, from the issuer or your app.
const awardUri = "at://did:plc:issuer/app.certified.badge.award/3k2a4b5c6d7e8";

await respondToBadgeAward(context, { award: { uri: awardUri }, response: "accepted", weight: "2" });
// Or reject it (no weight here):
await respondToBadgeAward(context, { award: { uri: awardUri }, response: "rejected" });
```

- The recipient must be the repo written to (the signed-in account, or `{ repo }`). The recipient of an award to an account is that account. For an award to a record it is the account whose repository holds the record (the SDK's rule; the lexicon does not say). Any other repo written to (the signed-in account or `{ repo }`), the issuer included, gets a `PermissionError` and nothing is written.
- `weight` only goes with `"accepted"`; with `"rejected"` it throws `TypeError`. It must be a positive decimal number written as a string of at most 50 characters and is stored exactly as written (`"007.50"` stays `"007.50"`).
- Nothing is deduplicated or overwritten: every call creates a response under a new key. Responding twice leaves two responses. Without `rkey`, calling again after `WriteOutcomeUnknownError` is not safe: it would create a second response. With a supplied `rkey`, a retry is safe while the response exists at that key: it either creates the response or fails with `RecordAlreadyExistsError`. Compare the stored CID with `attempted` before treating the response as created.
- To remove or change a response, use `deleteBadgeResponse` (below). There is no edit.

## deleteBadgeResponse

`deleteBadgeResponse(context, { response: { uri, cid? } })` deletes the recipient's own `app.certified.badge.response` from the repo written to and returns `void`. It undoes `respondToBadgeAward`.

```ts
import { deleteBadgeResponse, respondToBadgeAward } from "@hypercerts-org/sdk/badge";

// `responded` came from respondToBadgeAward: pass it, it is exactly { uri, cid }.
await deleteBadgeResponse(context, { response: responded });
```

To change an answer instead, delete the response and respond again:

```ts
// `awardUri` is the URI of the award the response answers.
await deleteBadgeResponse(context, { response: { uri: responded.uri } });
await respondToBadgeAward(context, { award: { uri: awardUri }, response: "rejected" });
```

- Deletes only the response; the award and the definition stay. It is a **delete and a new create, not one atomic change**: between the two calls the award has no response from this delete (unless the recipient made other responses, which stay), and the new response has a new key and `createdAt`. `respondToBadgeAward` does not look for an earlier response, so skipping the delete leaves both.
- The response is in the recipient's repo, so it must be that repo's own record: the issuer's context, or another account's response URI, throws `TypeError` before anything is sent. The award URI is not the response URI (`TypeError`).
- Idempotent if already gone; safe to repeat after `WriteOutcomeUnknownError`. An optional `cid` makes the delete conditional on that version (`InvalidSwap` otherwise).

## Uploads are outside the commit

A new definition's `icon` (in `createBadgeDefinition`, `awardBadge` or `updateBadgeDefinition`) is the only file uploaded, before the write, and is not rolled back if it fails; see [Uploads are not part of the atomic write](../SKILL.md#uploads-are-not-part-of-the-atomic-write). Invalid input, a refused issuer and an unreadable subject or definition fail before any upload. For `awardBadge` and `createBadgeDefinition`, a rule of the award's or the new definition's lexicon (for example a `note` over 500 characters) is found only after it. `updateBadgeDefinition` checks the whole updated record against the lexicon before it uploads the icon, so a too-long `title` or `description` fails before any upload.

## Input fields

`BadgeDefinitionInput` (also `definition` of `awardBadge` when new):

| Field            | Type                 | Notes                                                                  |
| ---------------- | -------------------- | ---------------------------------------------------------------------- |
| `title`          | `string`             | Required. At most 256 characters.                                      |
| `badgeType`      | `string`             | Required. At most 100 characters. Any value is accepted.               |
| `description`    | `string`             | At most 500 graphemes.                                                 |
| `icon`           | `Blob` / `File` / `TypedBlobRef` | PNG, JPEG, WebP or SVG, at most 1 MiB. Uploaded by the SDK, or a `TypedBlobRef` reused in the same repo (pass inner ref). |
| `allowedIssuers` | `string[]` (DIDs)    | At most 100. Omitted: anyone. `[]`: no one.                            |
| `createdAt`      | ISO 8601 `string`    | Defaults to the time of the call.                                      |

`AwardBadgeInput`: `definition` (`BadgeDefinitionInput` or `{ uri }`), `subject` (`{ did }` or `{ uri }`), `note` (at most 500 characters), `url`, `validFrom`, `validUntil`, `createdAt`.

`RespondToBadgeAwardInput`: `award` (`{ uri }`), `response` (`"accepted"` or `"rejected"`), `weight` (accepted only, at most 50 characters), `createdAt`.

`UpdateBadgeDefinitionInput`: `definition` (`{ uri, cid? }`), then at least one of:

| Field            | Type                     | Notes                                                                            |
| ---------------- | ------------------------ | -------------------------------------------------------------------------------- |
| `title`          | `string`                 | At most 256 characters. Not nullable.                                            |
| `badgeType`      | `string`                 | At most 100 characters. Not nullable.                                            |
| `description`    | `string` / `null`        | At most 500 graphemes. `null` removes it.                                        |
| `icon`           | `Blob` / `File` / `TypedBlobRef` / `null` | PNG, JPEG, WebP or SVG, at most 1 MiB. Uploaded, reused in the same repo, or `null` removes it. |
| `allowedIssuers` | `string[]` / `null`      | DIDs, at most 100, stored as given. `[]`: no one may award. `null`: anyone may.  |

`DeleteBadgeAwardInput`: `award` (`{ uri, cid? }`). `DeleteBadgeDefinitionInput`: `definition` (`{ uri, cid? }`). `DeleteBadgeResponseInput`: `response` (`{ uri, cid? }`).

## `deleteBadgeAward`

Deletes (revokes) an `app.certified.badge.award` record from the issuer repository written to (your own, or `{ repo }` through CGS):

```ts
import { deleteBadgeAward } from "@hypercerts-org/sdk/badge";

await deleteBadgeAward(context, { award: { uri, cid } }); // `cid` optional: guards with swapRecord
```

- Deletes only the award record; the badge definition, subject, and recipient's responses are untouched.
- Pass `{ uri: created.uri, cid: created.cid }`, not the whole result of `awardBadge`: `{ award: created }` throws `TypeError` because the result has more fields than `uri` and `cid`.
- Idempotent if already gone; safe to repeat after `WriteOutcomeUnknownError`.

## deleteBadgeDefinition

`deleteBadgeDefinition(context, { definition: { uri, cid? } })` deletes an `app.certified.badge.definition` from the repo written to (your own, or `{ repo }` through CGS) and returns `void`.

```ts
import { deleteBadgeDefinition } from "@hypercerts-org/sdk/badge";

await deleteBadgeDefinition(context, { definition: { uri: created.uri, cid: created.cid } });
```

- **Awards that use the definition are not deleted or changed**; they keep pointing at the deleted record (a dangling reference). The SDK does not look for them (they are in the issuers' repos) and does not check before deleting. Revoke an award with `deleteBadgeAward`.
- `awardBadge` with the deleted definition's `{ uri }` fails with `RecordResolutionError` (`reason: "not_found"`). To stop new awards but keep the definition, use `updateBadgeDefinition` with `allowedIssuers: []`.
- Pass `{ uri, cid }`, not a full result. An award URI instead of the definition URI throws `TypeError` before anything is sent.
- Idempotent if already gone; safe to repeat after `WriteOutcomeUnknownError`.

## Pitfalls

- `definition: { uri, title }` (a mix of an existing URI and new fields) throws `TypeError`. Pass one or the other.
- A definition `{ uri }` must be an `app.certified.badge.definition`; another type of record throws `TypeError`.
- An empty `allowedIssuers` is not "no restriction": it makes the badge impossible to award.
- `allowedIssuers: null` in `updateBadgeDefinition` opens the badge to everyone; `[]` closes it.
- Editing or deleting a definition does not touch awards already made: they pin the old version (or a deleted record). Do not expect an award's `badge.cid` to equal the definition's current CID after an edit.
- There is no `updateBadgeResponse` or `updateBadgeAward`. Change a response with `deleteBadgeResponse` and `respondToBadgeAward`; revoke an award with `deleteBadgeAward`.

## Revoke several awards

Use [deleteRecords](social.md#deleterecords) from this entry point with `kind: "badgeAward"` and each selected award's `record: { uri, cid }`. Revocation does not remove collection references.
