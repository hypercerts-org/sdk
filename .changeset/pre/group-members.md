---
"@hypercerts-org/sdk": minor
---

- Add `@hypercerts-org/sdk/group` with `listGroupMemberships`, `listGroupMembers`, `addGroupMember`, `removeGroupMember` and `setGroupMemberRole`.
- Membership helpers reuse the context's Certified Group Service service-auth or API-key credential, return one page with its next cursor, and throw actionable `ServiceAuthError` or `WriteRejectedError` errors for missing scopes, denied roles and duplicates; malformed input throws `TypeError` before any request, and mutations with no usable answer throw `WriteOutcomeUnknownError`.
- `removeGroupMember` lets a plain member remove themselves, and `setGroupMemberRole` accepts both the `{ memberDid, role }` handler response and the binding's `updatedAt` response without retrying a mutation.
