---
"@hypercerts-org/sdk": minor
---

Add singleton upsert operations for profiles and organizations:

- Add `updateProfile` (`UpdateProfileInput`, `UpdateProfileResult`) to `@hypercerts-org/sdk/actor` to update or create `app.certified.actor.profile/self` with partial patches (`null` clears optional fields, `undefined` preserves untouched fields and `createdAt`), blob upload support for `avatar`/`banner`, and an optional `profile: { cid }` that writes only if the stored profile has that CID (`InvalidSwap` otherwise, also when none exists). Fails if the record changed since it was read.
- `updateProfile` and `updateOrganization` return `created`: `true` when the call created the record at `self` because none existed, `false` when it updated the existing one.
- Add `updateOrganization` (`UpdateOrganizationInput`, `UpdateOrganizationResult`) to `@hypercerts-org/sdk/organization` to update or create `app.certified.actor.organization/self` with partial patches, preserving non-plain `longDescription` values when omitted, supporting `logo`, `location`, `additionalLocations`, `urls`, `foundedDate`, `organizationType`, `visibility`, `langs`, and an optional `organization: { cid }` that writes only if the stored organization has that CID (`InvalidSwap` otherwise, also when none exists). Fails if the record changed since it was read.
