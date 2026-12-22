# @hypercerts-org/sdk

## 3.0.0-beta.1

### Minor Changes

- 7a185f6: - Add optional `rkey` to every create call's options (`CreateOptions`) to choose the new top-level record's key.
  - Validate a supplied `rkey` against the record's lexicon key rule before any request (`any` accepts any valid AT Protocol record key, `tid` requires a canonical TID, fixed-key records such as `createProfile` and `createOrganization` reject it).
  - Surface a taken `rkey` as `RecordAlreadyExistsError` without overwriting the existing record, for personal and organization (`{ repo }`) writes.
- c38d116: - Add `createFundingReceipt` for `org.hypercerts.funding.receipt` records with text, DID or strong-reference parties, gross and net amounts, and a pinned `for` reference.
  - Add `updateFundingReceipt` to change a receipt in place under the same URI, including adding the final net amount after payout and renewing its signature.
  - Add `deleteFundingReceipt` for personal and organization repositories, including `{ repo }` writes through CGS.
- df1a742: - Add `@hypercerts-org/sdk/group` with `listGroupMemberships`, `listGroupMembers`, `addGroupMember`, `removeGroupMember` and `setGroupMemberRole`.
  - Membership helpers reuse the context's Certified Group Service service-auth or API-key credential, return one page with its next cursor, and throw actionable `ServiceAuthError` or `WriteRejectedError` errors for missing scopes, denied roles and duplicates; malformed input throws `TypeError` before any request, and mutations with no usable answer throw `WriteOutcomeUnknownError`.
  - `removeGroupMember` lets a plain member remove themselves, and `setGroupMemberRole` accepts both the `{ memberDid, role }` handler response and the binding's `updatedAt` response without retrying a mutation.
- 57c8e83: - Media fields now accept a `TypedBlobRef` (`uploadBlob` result or a stored blob reference, passed as the inner ref) to reuse an existing blob in the same repository without uploading it again; invalid MIME/size throws `TypeError` before any write, and a missing blob surfaces the PDS/CGS write error.

## 3.0.0-beta.0

### Major Changes

- 1a2e9b6: First beta of the rewritten Hypercerts SDK for the AT Protocol. It replaces the retired v1 SDK (2.x and earlier) and shares none of its API.
  
  - **Setup:** `createSDKContext` takes an authenticated `@atproto/lex` `Client`. Optional: a custom `fetch`, a DID resolver, a `signer` and a Certified Group Service (`cgs`) config. Peer dependencies: `@atproto/lex` `^0.4.8` and `@hypercerts-org/lexicon` `^2.1.0`.
  - **Activities and projects:** create, update and delete Activities and Projects, with their contributors, contributions, rights, locations and work-scope tags in one atomic write.
  - **Collections:** create, update and delete Collections, and add, remove or reorder items.
  - **Context records:** attachments, measurements, evaluations and acknowledgements.
  - **Profiles and organizations:** create and update the account's profile and organization record.
  - **Tags, features and locations:** vocabulary and work-scope tags, Features and locations.
  - **Badges:** define, award and respond to badges.
  - **Social:** follow, like and repost, and undo each.
  - **Blobs:** `uploadBlob`, and automatic uploads of files passed to create and update functions.
  - **Organization writes:** pass `{ repo: orgDid }` to write to a group's repository through the Certified Group Service, with OAuth or an API key. Writes are atomic and role-checked.
  - **Signing:** an optional `signer` adds a `createdVia` signature to every record the SDK writes.
  - **Safe writes:** optional `cid` and `swapCommit` guards, and typed errors that say whether anything was written and whether calling again is safe.
