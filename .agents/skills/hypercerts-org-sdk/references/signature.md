# Signing records (`createdVia`)

Read [../SKILL.md](../SKILL.md) first for setup and error handling. This applies to every write operation in every domain. A guide to key setup is in [docs/signing.md](https://github.com/hypercerts-org/sdk/blob/main/docs/signing.md).

With a `signer` on the context, every record the SDK writes or replaces carries exactly one `app.certified.signature.defs#createdVia` signature: "this application wrote this version of the record". It does not mean the application vouches for the content. Without a `signer`, records the SDK creates carry no signature.

## Set up a signer (server only)

```ts
import { Secp256k1Keypair } from "@atproto/crypto"; // add it to your own dependencies
import { Client } from "@atproto/lex";
import { createSDKContext } from "@hypercerts-org/sdk";
import { signerFromKeypair } from "@hypercerts-org/sdk/signature";

// `privateKeyBytes` come from the server's secret store, `session` from the app's auth code.
const keypair = await Secp256k1Keypair.import(privateKeyBytes);
const signer = signerFromKeypair(keypair, "did:web:app.example#signing-key");
export const context = createSDKContext({ client: new Client(session), signer });
```

Operations then need no change: `createActivity(context, input)` signs the Activity and each supporting record, and the Activity's references hold the signed CIDs. A context with a CGS API key takes a `signer` too.

`signerFromKeypair(keypair, key?)` defaults `key` to the keypair's `did:key` method, which verifies but names no application. Pass a verification method from your own DID document, preferably a `did:web` on your domain. The SDK cannot check that it resolves to the same key.

`key` is a DID verification method reference, `did:…#fragment` (for a `did:key`, the fragment is the key itself), at most 512 UTF-8 bytes. Anything else throws `TypeError` from `signerFromKeypair` or `createSDKContext`, before any record is prepared. A `did:key` must be secp256k1 (`did:key:zQ3s…`) or P-256 (`did:key:zDn…`); an Ed25519 `did:key:z6Mk…` throws the same `TypeError` at setup, not at the first write.

A KMS or HSM implements `Signer` as `{ key, sign(cidBytes) }`. `sign` returns a raw 64-byte (`r || s`), low-S ECDSA signature over SHA-256(`cidBytes`), not DER, with SHA-256 applied exactly once: pass `cidBytes` to a service that hashes its message, or `sha256(cidBytes)` (from `@atproto/crypto`), once, to one that takes a digest. Never pass a digest to a service that also hashes. The SDK sets no timeout and does not retry `sign`; put them inside it. See [docs/signing.md](https://github.com/hypercerts-org/sdk/blob/main/docs/signing.md#sign-with-a-kms-or-hsm).

## What happens on update

Every operation that replaces a record does the same: `updateActivity`, `updateProject`, `updateAttachment`, `updateCollection`, `updateContribution`, `updateContributorInformation`, `updateRights`, `updateBadgeDefinition`, `updateMeasurement`, `updateEvaluation`, `updateAcknowledgement`, `updateLocation`, `updateVocabularyTag`, `updateWorkScopeTag`, `updateFeature`, `updateFundingReceipt`, `updateProfile`, `updateOrganization`, `addCollectionItems`, `removeCollectionItems`, `addActivityToCollection` and `addActivityToProject`. They remove the record's old `createdVia` (it no longer verifies) and, with a signer, sign the new version and add that one before the write. `#inline` entries and strong references to proof records are kept as they were. Kept `#inline` entries are not re-signed, so after an edit they no longer match the content. Without a signer the old `createdVia` is removed too. Records an update creates (a new location, tag, rights or Activity) are signed like any created record.

## Sign a record yourself

```ts
import { attestationCid, signRecord } from "@hypercerts-org/sdk/signature";

// `record` is the record you will write; `signer` as above.
const entry = await signRecord(record, "did:plc:abc123", signer); // the repository that will hold it
const signed = { ...record, signatures: [entry] };

// What a verifier computes: the CID that was signed.
const { signature, ...unsigned } = entry;
const cid = await attestationCid(record, unsigned, "did:plc:abc123");
```

`signRecord(record, repository, signer, { type: "inline" })` makes an `#inline` signature instead.

## Errors

`SignatureError` (from the root entry or the operation's subpath) means the signer threw, or returned a signature that is not 64 bytes, or, for a `did:key`, does not verify as low-S. Nothing was written; blobs uploaded earlier in the call stay uploaded. Fix the signer and call again. For any key other than a `did:key` (such as a `did:web`) the SDK checks only the length, because it makes no network calls: a wrong key or a high-S signature does not throw, and is found by the first verifier.

## Pitfalls

- Never create a signer in browser code, or sign through an endpoint that signs any CID it is sent: anyone could then sign as your application.
- Use one long-lived key. A key per process or per record means no one can tell the records came from one application.
- `signatures` is not accepted as input by any operation; do not pass one.
- A signature covers the repository the record is written to (the organization's, for `{ repo }` writes). A record copied to another repository needs its own signature.
- `signRecord` does not add the entry to the record and does not remove an older `createdVia`; keep at most one.
- The SDK has no verify function. Verifying needs the signer's DID document; use `attestationCid` and `@atproto/crypto`'s `verifySignature` (see [docs/signing.md](https://github.com/hypercerts-org/sdk/blob/main/docs/signing.md#verify-a-signature)).

## Field reference

| Export | From | Notes |
| - | - | - |
| `signerFromKeypair(keypair, key?)` | `@hypercerts-org/sdk/signature` | Makes a `Signer` from an `@atproto/crypto` keypair. `key` defaults to the keypair's `did:key` method. |
| `Signer` | `@hypercerts-org/sdk/signature` | `{ key: string; sign(cidBytes: Uint8Array): Promise<Uint8Array> }` |
| `signRecord(record, repository, signer, options?)` | `@hypercerts-org/sdk/signature` | Returns a `SignatureEntry` (`$type`, `key`, `signature`). `options.type`: `"createdVia"` (default) or `"inline"`. |
| `attestationCid(record, entry, repository)` | `@hypercerts-org/sdk/signature` | The CID that is signed. `entry` is the signature entry without `signature`; it throws if it has one. |
| `signer` | `createSDKContext` option | Signs every record the SDK writes. |
| `SignatureError` | root, `/signature` and every subpath that writes records (all but `/blob`) | The signer threw, or returned a signature that is not 64 bytes or, for a `did:key`, does not verify. |
