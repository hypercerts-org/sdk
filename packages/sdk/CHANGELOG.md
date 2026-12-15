# @hypercerts-org/sdk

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
