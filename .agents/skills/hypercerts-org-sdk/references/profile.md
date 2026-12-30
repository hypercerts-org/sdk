# Profile domain (`@hypercerts-org/sdk/actor`)

Three operations on `app.certified.actor.profile` at key `self` (in your own repo, or `{ repo }`'s through CGS; see [org-writes.md](org-writes.md)):

`createProfile` does not accept `rkey`: the profile record's key is fixed to `self` (see [Deterministic record keys](../SKILL.md#deterministic-record-keys-rkey)).

- `createProfile(context, input)` creates the profile only if absent; throws `ProfileAlreadyExistsError` if one already exists.
- `updateProfile(context, input)` partially updates the profile (or creates it at `self` if absent); an optional `profile: { cid }` writes only if the stored profile has that CID.
- `deleteProfile(context, input?)` deletes the profile at `self` ([below](#deleteprofile)); it returns nothing.

The first two return `{ uri, cid }`.

Through CGS (`{ repo }`) all three need the `admin` role ([org-writes.md](org-writes.md)). A member's call writes or deletes no profile (an avatar or banner already uploaded stays), and works once an admin runs it.

## OAuth scope

An OAuth session needs both `create` and `update` on `app.certified.actor.profile`:

```
repo:app.certified.actor.profile?action=create&action=update
```

`createProfile` writes with `putRecord`, and the PDS checks both permissions for a `putRecord`, even though this call never overwrites. With only `create` the PDS answers 403 and you get `WriteRejectedError`. `deleteProfile` needs `delete`:

```
repo:app.certified.actor.profile?action=delete
```

## Examples

### Minimal

```ts
import { createProfile } from "@hypercerts-org/sdk/actor";

// `context` comes from createSDKContext.
const profile = await createProfile(context, { displayName: "Alice" });
console.log(profile.uri); // at://<did>/app.certified.actor.profile/self
```

### With images

```ts
// `avatarFile` is a File, for example from an <input type="file">.
await createProfile(context, {
  displayName: "Phobjikha Conservation",
  description: "Planting trees in the Phobjikha valley.",
  pronouns: "they/them",
  langs: ["en"], // the language the text is written in
  website: "https://example.org",
  avatar: avatarFile, // uploaded
  banner: "https://example.org/banner.png", // stored as a URL, never fetched
});
```

### The profile may already exist

```ts
import { createProfile, ProfileAlreadyExistsError } from "@hypercerts-org/sdk/actor";

try {
  await createProfile(context, { displayName: "Alice" });
} catch (error) {
  if (!(error instanceof ProfileAlreadyExistsError)) throw error;
  // The account already has a profile. Nothing was changed; use updateProfile to change it.
}
```

### Retrying after an unknown outcome

```ts
import {
  createProfile,
  ProfileAlreadyExistsError,
  WriteOutcomeUnknownError,
} from "@hypercerts-org/sdk/actor";

try {
  await createProfile(context, input);
} catch (error) {
  if (!(error instanceof WriteOutcomeUnknownError)) throw error;
  // Safe to call again: the key is fixed and the profile is only created if absent.
  try {
    await createProfile(context, input);
  } catch (retryError) {
    // The profile exists, most likely from the first attempt. Its CID is not
    // `retryError.attempted[0].cid`: `createdAt` differs between calls. Read the record if you need it.
    if (!(retryError instanceof ProfileAlreadyExistsError)) throw retryError;
  }
}
```

## Errors

- `ProfileAlreadyExistsError` (`createProfile` only): the account already has a profile; nothing changed. It extends `WriteRejectedError` (`status` 400, `code` `InvalidSwap`), so check for it first.
- The other `Write*` errors behave as described in "Handle failures" in [SKILL.md](../SKILL.md). For `createProfile`, retrying after `WriteOutcomeUnknownError` cannot create a duplicate; for `updateProfile`, check the profile first (see [`updateProfile`](#updateprofile)).

## Pitfalls (`createProfile`)

- Two simultaneous `createProfile` calls can't overwrite each other: one creates, the other throws `ProfileAlreadyExistsError`. This relies on `swapRecord: null` and was verified against the reference PDS only.
- For `createProfile`, an avatar or banner `Blob` is uploaded before the write and is not rolled back if it fails, including because the profile already exists; see [Uploads are not part of the atomic write](../SKILL.md#uploads-are-not-part-of-the-atomic-write). A `TypedBlobRef` avatar/banner reuses a blob that must already exist in the target repo, is validated against the image limits, and skips the upload (same-repo reuse only; pass the inner ref).
- For `createProfile`, an image that is not JPEG, PNG or WebP throws `InvalidInputError` before anything is uploaded; other lexicon errors (such as more than three `langs`) are found only after the images are uploaded. (`updateProfile` validates scalar fields and checks `profile.cid`, if given, before uploading blobs, and checks it again before the write.)

## `ProfileInput` (`app.certified.actor.profile`)

Every field is optional.

| Field         | Type             | Notes                                                      |
| ------------- | ---------------- | ---------------------------------------------------------- |
| `displayName` | `string`         | Max 64 graphemes.                                          |
| `description` | `string`         | Max 256 graphemes.                                         |
| `pronouns`    | `string`         | Free-form. Max 20 graphemes.                               |
| `langs`       | `string[]`       | BCP-47 tags of the languages the text is written in, up to 3. Usually one; list more only when the text mixes languages. |
| `website`     | `string`         | A URL.                                                     |
| `avatar`      | `Blob \| TypedBlobRef \| string` | JPEG/PNG/WebP up to 5 MB (uploaded), a `TypedBlobRef` reused in the same repo (inner ref), or a URL. An organization should use its brandmark. |
| `banner`      | `Blob \| TypedBlobRef \| string` | JPEG/PNG/WebP up to 10 MB (uploaded), a `TypedBlobRef` reused in the same repo (inner ref), or a URL. |
| `createdAt`   | `string`         | ISO 8601 date-time. Defaults to the time of the call.      |

## updateProfile

Updates (or creates at `self` if absent) the account's `app.certified.actor.profile` record. Omitted fields keep their value; `null` clears an optional field.

```ts
import { updateProfile } from "@hypercerts-org/sdk/actor";

// `context` comes from createSDKContext; `currentCid` is the CID of the profile you read earlier.
const updated = await updateProfile(context, {
  profile: { cid: currentCid }, // optional: omit to update whatever is stored (or create the profile)
  displayName: "Alice B.",
  pronouns: null, // `null` clears an optional field; omitted fields stay untouched
  avatar: avatarFile, // Blob/File (uploaded), URL string, or null
});
updated.created; // false: the profile existed and was updated; true when the call created it at `self`
```

- At least one field besides `profile` (`{}` or `{ profile }` alone throws `InvalidInputError`).
- `profile`: `{ cid }` only | omitted. Not `{ uri }`: the profile is always `self` in your repo.
- `displayName`, `description`, `pronouns`, `langs`, `website`: value | null (limits in the table)
- `avatar`, `banner`: `Blob`/`File` | `TypedBlobRef` reused in the same repo (pass the inner ref) | URL string | null
- Creates the profile when none exists (`created: true`; the result is `{ uri, cid, created }`). To fail when one exists, use `createProfile`.
- Doesn't touch `createdAt` or unknown stored fields.
- With `profile.cid`: fails (`InvalidSwap`) unless the stored profile has that CID, also when none exists, even if it changes during an upload; uploaded blobs stay ([Uploads are not part of the atomic write](../SKILL.md#uploads-are-not-part-of-the-atomic-write)). A stale `cid` always fails: pass the current one, or omit `profile`.
- Without `cid`: builds on the latest read; the profile itself conflicts only if it changes right before the write. Two first-time creates racing: one fails with a retryable `InvalidSwap`.
- A profile that can't be read or isn't a valid `app.certified.actor.profile` → `RecordResolutionError`, never taken as absent; nothing is written. Retry only on `reason: "unavailable"`.
- After `WriteOutcomeUnknownError`, don't call again blindly: a repeat applies your patch to the stored profile a second time if the first attempt succeeded. Read the profile first.

### `UpdateProfileInput`

| Field | Type | Notes |
| --- | --- | --- |
| `profile` | `{ cid }` | Optional. Write only if the stored profile has this CID (`InvalidSwap` otherwise, also when none exists). Omitted: update whatever is stored. Fails if the record changed since it was read. |
| `displayName` | `string \| null` | Optional. Max 64 graphemes, or `null` to clear. |
| `description` | `string \| null` | Optional. Max 256 graphemes, or `null` to clear. |
| `pronouns` | `string \| null` | Optional. Max 20 graphemes, or `null` to clear. |
| `langs` | `string[] \| null` | Optional. Up to 3 BCP-47 tags, or `null` to clear. |
| `website` | `string \| null` | Optional. URL string, or `null` to clear. |
| `avatar` / `banner` | `Blob \| TypedBlobRef \| string \| null` | Optional. Uploaded image (`5 MB` / `10 MB`), `TypedBlobRef` reused in the same repo, URL string, or `null` to clear. |

## deleteProfile

Deletes the account's `app.certified.actor.profile` record at `self` from the repository written to (your own, or `{ repo }` through CGS). The input is optional.

```ts
import { deleteProfile } from "@hypercerts-org/sdk/actor";

// `context` comes from createSDKContext; `currentCid` is the CID of the profile you read earlier.
await deleteProfile(context, { profile: { cid: currentCid } }); // `cid` optional: guards with swapRecord
await deleteProfile(context); // deletes whatever version is stored
await deleteProfile(context, undefined, { repo: orgDid }); // an organization's profile; needs the `admin` role
```

- Deletes only the profile record. The account, its organization record (`deleteOrganization`), its other records and, with `{ repo }`, the group and its members stay. A new profile can be created afterwards with `createProfile`.
- `profile`: `{ cid }` only | omitted. Not `{ uri }`: the profile is always `self` in the repository written to. Pass `{ profile: { cid: created.cid } }`, not `{ profile: created }`: that type-checks, then throws `InvalidInputError` because the create or update result has a `uri`.
- With `profile.cid`: fails (`InvalidSwap`) if the stored profile has another CID, and the profile stays. A stale `cid` fails while the profile exists (if it is already gone, the delete succeeds): read the profile for its current CID, or leave `profile` out. Without it the profile is deleted whatever its version.
- Nothing is read first, and nothing that references the profile is checked. Blobs it pointed at are not touched.
- Idempotent if already gone, with or without `cid`. After `WriteOutcomeUnknownError`, repeat only with `cid`: without it, a repeat also deletes a new profile another writer created at `self` since. Read it with `com.atproto.repo.getRecord` first and pass its `cid` only if you mean to delete that version.
- With OAuth the session needs `delete` on `app.certified.actor.profile`.
- Through CGS only an `admin` may delete it, whoever wrote it: a member gets `WriteRejectedError` (`status` 403), also when the profile is already gone.
