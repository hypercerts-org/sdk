# Organization domain (`@hypercerts-org/sdk/organization`)

Read [../SKILL.md](../SKILL.md) first for setup, blob uploads and error handling. Every example assumes `context` from `createSDKContext`.

`createOrganization` does not accept `rkey`: the organization record's key is fixed to `self` (see [Deterministic record keys](../SKILL.md#deterministic-record-keys-rkey)).

Three operations on `app.certified.actor.organization` at key `self` (in your own repo, or `{ repo }`'s through CGS; see [org-writes.md](org-writes.md)):

- `createOrganization(context, { organization, profileIfMissing? })` creates the organization record and, if the account has no profile yet, its profile (`app.certified.actor.profile`, see [profile.md](profile.md)), together with any new locations (see [location.md](location.md)), in one `applyWrites` commit: all or nothing. Throws `OrganizationAlreadyExistsError` if an organization already exists.
- `updateOrganization(context, input)` partially updates `app.certified.actor.organization/self` (or creates it if absent) without touching the account's profile; an optional `organization: { cid }` writes only if the stored organization has that CID.
- `deleteOrganization(context, input?)` deletes `app.certified.actor.organization/self` ([below](#deleteorganization)); it returns nothing.

None of them creates accounts or registers groups.

Through CGS (`{ repo }`) all three need the `admin` role ([org-writes.md](org-writes.md)). A member's call writes or deletes nothing, new locations included, and the same input works once an admin runs it.

```ts
import { createOrganization } from "@hypercerts-org/sdk/organization";

// `logoFile` is a File, for example from an <input type="file">.
const { uri, cid, profile, location, additionalLocations } = await createOrganization(context, {
  organization: {
    legalName: "Phobjikha Conservation Society",
    organizationType: ["ngo"],
    urls: [{ url: "https://example.org/donate", label: "Donate" }],
    logo: logoFile, // uploaded; a URL string is stored as it is, never fetched
    longDescription: "We plant native trees in the Phobjikha valley.",
    location: {
      lpVersion: "1.0",
      srs: "http://www.opengis.net/def/crs/OGC/1.3/CRS84",
      locationType: "country-code",
      location: { string: "BT" },
    }, // new
    additionalLocations: [
      { uri: "at://did:plc:abc123/app.certified.location/3k2a4b5c6d7e8" }, // existing, reused
    ],
  },
  // Used only when the account has no profile. Ignored (and its images not uploaded) otherwise.
  profileIfMissing: { displayName: "Phobjikha Conservation", avatar: avatarFile },
});
uri; // the new organization's uri and cid are on the result itself, not under a key
profile; // { uri, cid, created: true } (false when the account already had one)
location; // { uri, cid, created: true }
additionalLocations; // [{ uri, cid, created: false }]
```

## The profile

The display name, short description, website, avatar and banner belong to the **profile**, not the organization. Put them in `profileIfMissing`. The organization record holds only organization fields (legal name, logo, public email, types, URLs, locations, founding date, long description, languages, visibility).

| Account state                           | What happens                                                                                  |
| --------------------------------------- | --------------------------------------------------------------------------------------------- |
| Has a profile                           | Reused exactly as it is: `created: false`. `profileIfMissing` is **not** an update and its images are not uploaded. It is still validated, so a typo in it throws either way. |
| No profile, `profileIfMissing` given    | Created in the same commit: `created: true`.                                         |
| No profile, no `profileIfMissing`       | `InvalidInputError` naming `profileIfMissing`. Nothing is uploaded or written. The SDK never creates an empty profile. |

To update an existing profile or organization, use `updateProfile` ([profile.md](profile.md)) or `updateOrganization` below.

## The organization may already exist

```ts
import { createOrganization, OrganizationAlreadyExistsError } from "@hypercerts-org/sdk/organization";

try {
  await createOrganization(context, input);
} catch (error) {
  if (!(error instanceof OrganizationAlreadyExistsError)) throw error;
  // Nothing was written. `error.uri` is the existing record; use updateOrganization to change it.
}
```

`OrganizationAlreadyExistsError` extends `RecordAlreadyExistsError`, which extends `WriteRejectedError` (`status` 400, `code` `"InvalidSwap"`), so check for it first. It is usually thrown before any upload. If another writer creates the organization while the call is running, it is thrown after the uploads, which are not rolled back; see [Uploads are not part of the atomic write](../SKILL.md#uploads-are-not-part-of-the-atomic-write).

A failed read of the profile or the organization (network error, 5xx, 403) throws `RecordResolutionError`; only `reason: "unavailable"` is worth retrying. It is never taken as "absent".

## Locations and the long description

- `location` (primary) and each entry of `additionalLocations` are either the fields of a **new** location or `{ uri }` of an **existing** `app.certified.location`, which is read and reused unchanged. A bare string such as `location: "at://…"` throws `InvalidInputError`; write `{ uri: "at://…" }`.
- Order is kept, the primary location stays separate from the additional ones, and nothing is deduplicated: the SDK does not notice the primary location repeated in `additionalLocations`.
- `longDescription` is a string (stored inline as plain text or Markdown), a Leaflet document (it needs `$type: "pub.leaflet.pages.linearDocument"`; in the lexicon's own form or as JSON, stored inline), or `{ uri }` of an existing record of any type (stored as a strong reference with the CID read first). The SDK never creates a document record. The result's `longDescription` carries the pinned reference only for `{ uri }`.

## Concurrent writes (`InvalidSwap`)

The write is conditional on the account not having changed since the profile and the organization were read, so another call creating either one in between cannot make "reuse or create the profile" stale. When it did change you get `WriteRejectedError` with `code === "InvalidSwap"`, unless the account has an organization by then (another writer created it): the SDK checks once more and throws `OrganizationAlreadyExistsError` instead. See [Concurrent changes](../SKILL.md#concurrent-changes-invalidswap) for the rule and the retry example. Calling again reads everything afresh and then throws `OrganizationAlreadyExistsError` if the other writer created the organization.

## After `WriteOutcomeUnknownError`

`attempted` lists the profile (if it would be created), the new locations and, last, the organization, and calling `createOrganization` again is safe even though new locations get fresh record keys: the write is one commit and the call reads the organization first, so it either creates everything or throws `OrganizationAlreadyExistsError`, and never makes a second set of locations or profile. `OrganizationAlreadyExistsError` does not prove the first attempt succeeded: another admin may have created the organization, and then the first attempt's profile and locations were not written. Reconcile with the first error's `attempted` (for example with `com.atproto.repo.getRecord`) before relying on them.

Through CGS, after an unknown outcome the SDK also reads the records back from the organization's PDS: all stored with the CIDs it computed means the call landed, and it returns normally.

## Uploads are outside the commit

A `Blob`/`File` logo, a new location's `{ blob }` and (when `createOrganization` creates the profile) the profile's images are uploaded after the reads and before the write and are not rolled back if it fails; see [Uploads are not part of the atomic write](../SKILL.md#uploads-are-not-part-of-the-atomic-write). A `TypedBlobRef` in any of those media fields reuses a blob already in the target repository without uploading, after validating its MIME type and size (same-repo reuse only; a missing blob surfaces the PDS/CGS write error). In `createOrganization`, an invalid input, an organization found by the first read, a missing profile without `profileIfMissing`, a failed read, an unreadable `{ uri }` or more than 200 new records fails before any upload, and a lexicon rule that rejects a record (for example more than three `langs`) is only found after the uploads. `updateOrganization` validates scalar fields and prepares supporting slots before uploading `logo`, but reads the organization again after the uploads, so a failed read or a changed record (with `organization.cid`) can fail after blobs are uploaded; see [`updateOrganization`](#updateorganization).

## Pitfalls (`createOrganization`)

- For `createOrganization`, the session needs `create` on `app.certified.actor.organization`, and on `app.certified.actor.profile` and `app.certified.location` when the call creates them (no `update` is needed). For `updateOrganization`, the session needs both `create` and `update` on `app.certified.actor.organization` (plus `create` on `app.certified.location` when creating new locations).
- One write holds at most 200 records: the organization, a created profile and every new location. More is an `InvalidInputError`; create some locations first and pass their `{ uri }`.
- An explicit `profileIfMissing: {}` is data: it creates a profile with only `createdAt`.

## `OrganizationInput` (`app.certified.actor.organization`)

Every field is optional.

| Field                 | Type                                                  | Notes                                                                                         |
| --------------------- | ----------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `legalName`           | `string`                                              | Registered legal name. Max 256 graphemes. The public name is the profile's `displayName`.     |
| `publicEmail`         | `string`                                              | Shown publicly. Max 254 characters. Never an internal address.                                |
| `organizationType`    | `string[]`                                            | For example `ngo`, `cooperative`. Max 10, each max 100 graphemes.                             |
| `urls`                | `{ url: string; label?: string }[]`                   | Reference links. The main website is the profile's `website`.                                 |
| `logo`                | `Blob \| TypedBlobRef \| string`                      | JPEG/PNG/WebP up to 5 MB (uploaded), a `TypedBlobRef` reused in the same repo (inner ref), or a URL. The square symbol is the profile's `avatar`. |
| `location`            | `LocationInput \| { uri }`                            | Primary location: new, or an existing one reused.                                             |
| `additionalLocations` | `(LocationInput \| { uri })[]`                        | Max 1000 by the lexicon, but a write holds 200 records. Do not repeat the primary location.   |
| `foundedDate`         | `string`                                              | ISO 8601 date-time; use midnight UTC.                                                         |
| `longDescription`     | `string \| LeafletDocumentInput \| { uri }`                | See above.                                                                                    |
| `langs`               | `string[]`                                            | BCP-47 tags of the text, up to 3.                                                             |
| `visibility`          | `string`                                              | `public` or `unlisted`; other values are accepted.                                            |
| `createdAt`           | `string`                                              | ISO 8601 date-time. Defaults to the time of the call.                                         |

## updateOrganization

Updates (or creates at `self` if absent) `app.certified.actor.organization/self`. Omitted fields keep their value; `null` clears an optional field.

```ts
import { updateOrganization } from "@hypercerts-org/sdk/organization";

// `context` comes from createSDKContext; `currentCid` is the CID of the organization you read earlier.
const updated = await updateOrganization(context, {
  organization: { cid: currentCid }, // optional: omit to update whatever is stored (or create the organization)
  legalName: "Phobjikha Conservation Society",
  visibility: "public",
  publicEmail: null, // `null` clears an optional field; omitted fields stay untouched
  location: { uri: "at://did:plc:abc123/app.certified.location/3k2a4b5c6d7e8" },
});
updated.created; // false: the organization existed and was updated; true when the call created it at `self`
```

- At least one field besides `organization` (`{}` or `{ organization }` alone throws `InvalidInputError`).
- `organization`: `{ cid }` only | omitted. Not `{ uri }`: the organization is always `self` in your repo.
- `legalName`, `publicEmail`, `foundedDate`, `visibility`, `langs`: value | null (limits in the table)
- `organizationType`: string[] | null. `urls`: `OrganizationUrl[]` | null. Both replace the list.
- `logo`: `Blob`/`File` | `TypedBlobRef` reused in the same repo (inner ref) | URL string | null
- `location`: new data | `{ uri }` | null
- `additionalLocations`: (new data | `{ uri }`)[] | null. Replaces the list; at most 200 new records per call.
- `longDescription`: text | `LeafletDocumentInput` | `{ uri }` | null. `{ uri }` names an existing record; never data for a new one.
- Creates the organization when none exists (`created: true`). The result is `{ uri, cid, created }` plus `location`, `additionalLocations` and `longDescription` when the call set them. To fail when one exists, use `createOrganization`.
- `{ uri }` values (`location`, `additionalLocations`, `longDescription`) are strong references: the SDK reads each record and pins its CID, so an unreadable one stops the call. URL strings in `logo` and `urls` are stored as given.
- Doesn't touch `createdAt`, unknown fields, or the account's profile (`updateProfile` changes that).
- With `organization.cid`: fails (`InvalidSwap`) unless the stored organization has that CID, also when none exists, even if it changes during an upload; uploaded blobs stay ([Uploads are not part of the atomic write](../SKILL.md#uploads-are-not-part-of-the-atomic-write)). A stale `cid` always fails: pass the current one, or omit `organization`.
- Without `cid`: builds on the latest read; the organization itself conflicts only if it changes right before the write.
- New locations are written in one commit on your own repository, which is also guarded by the repository's latest commit: any write to the repository since the read fails the call (`InvalidSwap`), even if the organization is unchanged ([Concurrent changes](../SKILL.md#concurrent-changes-invalidswap)).
- Read failures (the organization, a `{ uri }` you passed, the repository's latest commit when creating locations) or an invalid stored organization → `RecordResolutionError`; nothing is written. Retry only on `reason: "unavailable"`.
- With OAuth the session needs `create` and `update` on `app.certified.actor.organization` (plus `create` on `app.certified.location` for new locations).
- After `WriteOutcomeUnknownError`, don't call again blindly: a repeat applies your patch again and creates new locations again under new keys. Read the organization first; pass existing locations as `{ uri }`.

### `UpdateOrganizationInput`

| Field | Type | Notes |
| --- | --- | --- |
| `organization` | `{ cid }` | Optional. Write only if the stored organization has this CID (`InvalidSwap` otherwise, also when none exists). Omitted: update whatever is stored. Fails if the record changed since it was read. |
| `legalName` | `string \| null` | Optional. Max 256 graphemes, or `null` to clear. |
| `publicEmail` | `string \| null` | Optional. Max 254 chars, or `null` to clear. |
| `organizationType` | `string[] \| null` | Optional. Max 10 items, or `null` to clear. |
| `urls` | `OrganizationUrl[] \| null` | Optional. Labeled links, or `null` to clear. |
| `logo` | `Blob \| TypedBlobRef \| string \| null` | Optional. Uploaded image (`5 MB`), `TypedBlobRef` reused in the same repo, URL string, or `null` to clear. |
| `location` | `LocationInput \| { uri } \| null` | Optional. New or existing location, or `null` to clear. |
| `additionalLocations` | `(LocationInput \| { uri })[] \| null` | Optional. Max 1000 (`200` new records per write), `[]`, or `null` to clear. |
| `foundedDate` | `string \| null` | Optional. ISO 8601 date-time, or `null` to clear. |
| `longDescription` | `string \| LeafletDocumentInput \| { uri } \| null` | Optional. Inline text/document, `{ uri }` strongRef, or `null` to clear. |
| `langs` | `string[] \| null` | Optional. Up to 3 BCP-47 tags, or `null` to clear. |
| `visibility` | `string \| null` | Optional. `public` or `unlisted`, or `null` to clear. |

## deleteOrganization

Deletes `app.certified.actor.organization` at `self` from the repository written to (your own, or `{ repo }` through CGS). The input is optional.

```ts
import { deleteOrganization } from "@hypercerts-org/sdk/organization";

// `context` comes from createSDKContext; `currentCid` is the CID of the organization you read earlier.
await deleteOrganization(context, { organization: { cid: currentCid } }); // `cid` optional: guards with swapRecord
await deleteOrganization(context); // deletes whatever version is stored
await deleteOrganization(context, undefined, { repo: orgDid }); // an organization's record; needs the `admin` role
```

- Deletes only the organization record. The account, its profile (`deleteProfile` from `@hypercerts-org/sdk/actor`), the locations and long description record it pointed at (they may be shared), its other records and, with `{ repo }`, the group and its members stay. A new organization can be created afterwards with `createOrganization`.
- `organization`: `{ cid }` only | omitted. Not `{ uri }`: the organization is always `self` in the repository written to. Pass `{ organization: { cid: updated.cid } }`, not `{ organization: updated }`: that type-checks, then throws `InvalidInputError` because the create or update result has a `uri`.
- With `organization.cid`: fails (`InvalidSwap`) if the stored organization has another CID, and it stays. A stale `cid` fails while the organization exists (if it is already gone, the delete succeeds): read the organization for its current CID, or leave `organization` out. Without it the organization is deleted whatever its version.
- Nothing is read first, and nothing that references the organization is checked. Blobs it pointed at are not touched.
- Idempotent if already gone, with or without `cid`. After `WriteOutcomeUnknownError`, repeat only with `cid`: without it, a repeat also deletes a new organization another writer created at `self` since. Read it with `com.atproto.repo.getRecord` first and pass its `cid` only if you mean to delete that version.
- With OAuth the session needs `delete` on `app.certified.actor.organization`.
- Through CGS only an `admin` may delete it, whoever wrote it: a member gets `WriteRejectedError` (`status` 403), also when the organization is already gone.
