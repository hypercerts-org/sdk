# Profile domain (`@hypercerts-org/sdk/actor`)

Two operations on `app.certified.actor.profile` at key `self` (in your own repo, or `{ repo }`'s through CGS; see [org-writes.md](org-writes.md)):

- `createProfile(context, input)` creates the profile only if absent; throws `ProfileAlreadyExistsError` if one already exists.
- `updateProfile(context, input)` partially updates the profile (or creates it at `self` if absent); an optional `profile: { cid }` writes only if the stored profile has that CID.

Both return `{ uri, cid }`.

## OAuth scope

An OAuth session needs both `create` and `update` on `app.certified.actor.profile`:

```
repo:app.certified.actor.profile?action=create&action=update
```

`createProfile` writes with `putRecord`, and the PDS checks both permissions for a `putRecord`, even though this call never overwrites. With only `create` the PDS answers 403 and you get `WriteRejectedError`.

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
- For `createProfile`, an avatar or banner `Blob` is uploaded before the write and is not rolled back if it fails, including because the profile already exists; see [Uploads are not part of the atomic write](../SKILL.md#uploads-are-not-part-of-the-atomic-write).
- For `createProfile`, an image that is not JPEG, PNG or WebP throws `TypeError` before anything is uploaded; other lexicon errors (such as more than three `langs`) are found only after the images are uploaded. (`updateProfile` validates scalar fields and checks `profile.cid`, if given, before uploading blobs, and checks it again before the write.)

## `ProfileInput` (`app.certified.actor.profile`)

Every field is optional.

| Field         | Type             | Notes                                                      |
| ------------- | ---------------- | ---------------------------------------------------------- |
| `displayName` | `string`         | Max 64 graphemes.                                          |
| `description` | `string`         | Max 256 graphemes.                                         |
| `pronouns`    | `string`         | Free-form. Max 20 graphemes.                               |
| `langs`       | `string[]`       | BCP-47 tags of the languages the text is written in, up to 3. Usually one; list more only when the text mixes languages. |
| `website`     | `string`         | A URL.                                                     |
| `avatar`      | `Blob \| string` | JPEG/PNG/WebP up to 5 MB (uploaded), or a URL. An organization should use its brandmark. |
| `banner`      | `Blob \| string` | JPEG/PNG/WebP up to 10 MB (uploaded), or a URL.            |
| `createdAt`   | `string`         | ISO 8601 date-time. Defaults to the time of the call.      |

## updateProfile

Updates (or creates at `self` if absent) the account's `app.certified.actor.profile` record, preserving `createdAt` and any untouched or extra fields (existing `signatures` are removed, because they do not cover the new content):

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

- The result is `{ uri, cid, created }`: the profile's URI and new CID, and `created`, `true` when the repository had no profile and the call created it, `false` when it updated the existing one.
- At least one patchable field is required (`{}` or `{ profile }` alone throws `TypeError`).
- `profile: { cid }` (strict: only `cid`, a CID string): the update is written only if the stored profile has that CID. A mismatch, or a `cid` given when no profile exists, throws `WriteRejectedError` (`code: "InvalidSwap"`, `attempted: []`), nothing written. Omitted: the SDK updates whatever is stored, creates the profile if absent, and still fails if it changed between its read and its write. `profile.cid` is checked before the first upload and again before the write, so a change that lands during the upload fails after the blobs are uploaded. A stale `cid` fails every time: call again with the current CID, or without `profile`.
- There is no "must not exist" mode: to create a profile and fail if one exists, use `createProfile` (it throws `ProfileAlreadyExistsError`).
- Scalar fields and blob limits are validated before uploading `avatar`/`banner`.
- Uses `putRecord` + `swapRecord` (existing CID or `null` on create); a concurrent first-time creation throws a retryable `WriteRejectedError` (`code: "InvalidSwap"`), not `RecordAlreadyExistsError`.
- A profile that cannot be read, or is not a valid `app.certified.actor.profile` record, throws `RecordResolutionError` (`reason` `"unavailable"`, `"not_found"` or `"invalid"`), never taken as absent. Nothing is written; if the read that fails is the one after an `avatar`/`banner` upload, the uploaded blobs are not rolled back.
- An `avatar`/`banner` `Blob`/`File` is uploaded before the write and is not rolled back if it fails; see [Uploads are not part of the atomic write](../SKILL.md#uploads-are-not-part-of-the-atomic-write).
- After `WriteOutcomeUnknownError`, `attempted` lists the profile. **Do not call again blindly**: a repeat reads the profile again and applies your patch to it, so it applies the change a second time if the first attempt succeeded. Read the profile with `getRecord` first.

### `UpdateProfileInput`

| Field | Type | Notes |
| --- | --- | --- |
| `profile` | `{ cid }` | Optional. Write only if the stored profile has this CID (`InvalidSwap` otherwise, also when none exists). Omitted: update whatever is stored. Fails if the record changed since it was read. |
| `displayName` | `string \| null` | Optional. Max 64 graphemes, or `null` to clear. |
| `description` | `string \| null` | Optional. Max 256 graphemes, or `null` to clear. |
| `pronouns` | `string \| null` | Optional. Max 20 graphemes, or `null` to clear. |
| `langs` | `string[] \| null` | Optional. Up to 3 BCP-47 tags, or `null` to clear. |
| `website` | `string \| null` | Optional. URL string, or `null` to clear. |
| `avatar` / `banner` | `Blob \| string \| null` | Optional. Uploaded image (`5 MB` / `10 MB`), URL string, or `null` to clear. |
