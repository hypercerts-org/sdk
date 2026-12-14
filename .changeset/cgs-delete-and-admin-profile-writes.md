---
"@hypercerts-org/sdk": minor
---

- Deletes through CGS no longer read the record back after a 403.
- `createProfile`, `updateProfile`, `createOrganization` and `updateOrganization` with `{ repo }` need the `admin` role in the group; a member gets `WriteRejectedError` (`status` 403).
- A member's `createOrganization` or `updateOrganization` that already wrote new locations throws `PartialWriteError` with the 403 as `failure`.
