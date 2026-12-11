---
"@hypercerts-org/sdk": minor
---

- `createSDKContext` takes a `signer`: every record the SDK writes or replaces then carries one `createdVia` signature. Server-side only; use one long-lived key.
- New `@hypercerts-org/sdk/signature` entry with `signerFromKeypair`, `signRecord`, `attestationCid` and `Signer`, so a KMS or HSM can sign without the key entering the SDK.
- A signer that throws, or returns a signature that is not 64 bytes or (for a `did:key`) does not verify, throws `SignatureError` before anything is written. Other keys are checked for length only.
- Every operation that replaces a record (`updateActivity`, `updateProject`, `updateAttachment`, `updateCollection`, `updateProfile`, `updateOrganization`, `addCollectionItems`, `removeCollectionItems`, `addActivityToCollection`, `addActivityToProject`) removes its old `createdVia`, with or without a signer, and signs the new version when there is one. Other `signatures` entries stay.
- New dependency: `@atproto/crypto`.
