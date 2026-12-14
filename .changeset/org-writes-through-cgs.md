---
"@hypercerts-org/sdk": minor
---

- Every write function takes an optional last argument `{ repo }` (`WriteOptions`); an organization's DID writes to its repository through the Certified Group Service.
- `uploadBlob` takes `repo` in its options.
- `createSDKContext` takes `cgs: { url }`; an organization write without it throws a `TypeError` before any request.
- Organization writes send no `swapCommit` unless you pass one.
- `cgs.did` is optional and defaults to `did:web:<CGS host>`; pass it only if the CGS operator set a custom `SERVICE_DID`. It is the bare DID; the SDK requests tokens for `<cgs.did>#certified_group_service`. OAuth needs one `rpc:` scope per CGS method the session uses (see the README).
