# Signing records

Give the SDK a signer and every record it writes carries one `app.certified.signature.defs#createdVia` signature: "this application wrote this version of the record". It does not mean the application vouches for the content. Feeds and indexers can filter on it. The signature format is the one in the [lexicon README](https://github.com/hypercerts-org/hypercerts-lexicon#cryptographic-signatures), which follows the ATProtocol Attestation Specification.

The SDK only signs. It has no function that verifies a signature, because that needs DID resolution and network policy that belong to the verifier. It does export `attestationCid`, the one piece a verifier must get exactly right.

## Set up

Generate one key (step 1 of the [lexicon README](https://github.com/hypercerts-org/hypercerts-lexicon#cryptographic-signatures) shows how, with `Secp256k1Keypair.create({ exportable: true })` and `export()`), keep it in your secret store, and reuse it for every record, in every process. A new key per process or per record means nobody can tell that two records came from the same application.

To load a key with `Secp256k1Keypair` or `P256Keypair`, add `@atproto/crypto` to your own dependencies: the SDK depends on it but does not re-export it, and pnpm only lets you import what you declare. `@atproto/lex` installs it too, but only as a transitive dependency, so declare it yourself. A KMS signer needs it only for `sha256` in digest mode (below).

```ts
import { Secp256k1Keypair } from "@atproto/crypto";
import { createSDKContext } from "@hypercerts-org/sdk";
import { signerFromKeypair } from "@hypercerts-org/sdk/signature";

// `privateKeyBytes` come from your secret store; `client` from your auth code.
const keypair = await Secp256k1Keypair.import(privateKeyBytes);
const signer = signerFromKeypair(keypair, "did:web:app.example#signing-key");
export const context = createSDKContext({ client, signer });
```

From then on, every operation that creates or replaces a record signs it, including operations that write to an organization (`{ repo }`) and the records that the `update*` functions, `addCollectionItems`, `removeCollectionItems`, `addActivityToCollection` and `addActivityToProject` replace. Records already in a repository are not touched.

Run the signer only in server-side code. The SDK refuses an API key in a browser, but it does not check where a signer runs. If the key reaches a browser, or you expose an endpoint that signs any CID it receives, anyone can sign records as your application and `createdVia` proves nothing.

## Name the application with a `did:web`

`signerFromKeypair(keypair)` uses the keypair's own `did:key` as the signature's `key`. That verifies, but it names nobody. Put the public key in your application's DID document and pass that verification method as `key`, so the DID names the application. Serve this at `https://app.example/.well-known/did.json`, and set `publicKeyMultibase` to `keypair.did()` without the leading `did:key:`:

```json
{
  "@context": ["https://www.w3.org/ns/did/v1", "https://w3id.org/security/multikey/v1"],
  "id": "did:web:app.example",
  "verificationMethod": [
    {
      "id": "did:web:app.example#signing-key",
      "type": "Multikey",
      "controller": "did:web:app.example",
      "publicKeyMultibase": "your_public_key_multibase_here"
    }
  ]
}
```

`key` must be a DID verification method reference, `did:…#fragment` (for a `did:key`, the fragment is the key itself), and at most 512 UTF-8 bytes. `signerFromKeypair` and `createSDKContext` throw a `TypeError` for anything else, before any record is prepared. A `did:key` must also be a secp256k1 (`did:key:zQ3s…`) or P-256 (`did:key:zDn…`) key, the types atproto supports; an Ed25519 `did:key:z6Mk…` throws the same `TypeError`, when you set up the signer and not at the first write.

Records keep this `key` for good, so keep the method in the document for as long as the records matter. When you rotate keys, add the new method and keep the old one.

## Sign with a KMS or HSM

A `Signer` is a `key` and a `sign(cidBytes)` function, so the private key never has to enter your process. The signature must be ECDSA over SHA-256(`cidBytes`), with SHA-256 applied exactly once. What you pass to the service depends on what it does with its input:

| The service                              | Pass it                           |
| ---------------------------------------- | --------------------------------- |
| hashes the message itself (message mode) | `cidBytes`                        |
| takes a digest (digest mode)             | `sha256(cidBytes)`, computed once |

Never pass a digest to a service that also hashes, and never pass `cidBytes` to one that expects a digest. Either mistake gives a signature that does not verify, or an error from the service. For a `did:key` the SDK catches that before it writes; for a `did:web` key only the first verifier does. Check in your service's documentation which mode it uses.

```ts
import { sha256 } from "@atproto/crypto";
import type { Signer } from "@hypercerts-org/sdk/signature";

const signer: Signer = {
  key: "did:web:app.example#signing-key",
  // Digest mode shown. In message mode pass `cidBytes` itself and skip `sha256`.
  sign: async (cidBytes) => derToRawLowS(await kmsSignDigest(await sha256(cidBytes))), // yours
};
```

A KMS may return DER; convert it to the raw 64 bytes `r || s`. Always normalise `s` to low-S: if `s` is above half the curve order, replace it with the order minus `s`. The lexicon requires low-S, and a KMS may return either form.

The SDK sets no timeout on `sign` and does not retry. A call to a KMS that never answers stalls the operation before anything is written, so put the timeout (and any retry policy) inside `sign`. It calls `sign` once per record. Records that do not reference each other are signed concurrently, so a service with a low rate limit may throttle a large `createCollection`.

## What the SDK checks, and when

When you set up the signer (`signerFromKeypair`, or the `signer` option of `createSDKContext`), the SDK checks `key` and throws a `TypeError` for a malformed one or for a `did:key` that is not secp256k1 or P-256. It tells the type from the key's prefix and does not decode the key, so a `did:key` with a supported prefix that is not a valid public key passes setup and fails as a `SignatureError` when the first record is signed.

Before any record is written, the SDK checks what the signer returned:

- It must be 64 bytes. A DER signature fails here.
- If `key` is a `did:key`, the signature must also verify against that key and be low-S.
- For any other key (`did:web`, `did:plc`) only the length is checked: resolving the key needs the network, and signing makes no network calls. A wrong key or a high-S signature from a KMS is found by the first verifier. After you set up a `did:web` signer, sign any record with `signRecord` and check it as in [Verify a signature](#verify-a-signature), using `did:key:` plus the `publicKeyMultibase` from your published DID document as `didKey`.

A failure throws `SignatureError` and nothing is written. Blobs the SDK already uploaded stay uploaded: it uploads a record's files just before it signs that record, and never undoes an upload.

## Signatures on updated records

A signature covers the whole record, so any change breaks it. Every operation that replaces a record (`updateActivity`, `updateProject`, `updateAttachment`, `updateCollection`, `updateContribution`, `updateContributorInformation`, `updateRights`, `updateBadgeDefinition`, `updateMeasurement`, `updateEvaluation`, `updateAcknowledgement`, `updateLocation`, `updateVocabularyTag`, `updateWorkScopeTag`, `updateFeature`, `updateFundingReceipt`, `updateProfile`, `updateOrganization`, `addCollectionItems`, `removeCollectionItems`, `addActivityToCollection`, `addActivityToProject`) removes the old `createdVia`, whoever made it, and adds its own if there is a signer. Without a signer the old one is still removed, because it no longer verifies and a record should not carry a signature that fails. The new signature is made before the record's CID is computed, so a record that points at the updated one holds the signed CID.

Other entries in `signatures` (`#inline`, references to proof records) are kept as they were; if they signed the earlier version, they fail too, which is for their owners to renew.

Records an update creates (a new location, tag, rights, Activity) are signed like any record the SDK creates.

`createdVia` also covers the repository, so the same record written to another repository needs its own signature. The SDK signs for the repository it writes to: yours, or the organization's with `{ repo }`.

## Verify a signature

```ts
import { verifySignature } from "@atproto/crypto";
import { attestationCid } from "@hypercerts-org/sdk/signature";

// `record` is the stored record, `repo` the DID in its URI, `didKey` the did:key of the public
// key that `entry.key` resolves to (see the lexicon README for resolving a did:web).
const stored = record.signatures.find((e) => e.$type === "app.certified.signature.defs#createdVia");
if (!stored) throw new Error("the record has no createdVia signature");
const { signature, ...entry } = stored; // without `signature`: everything left was signed
const cid = await attestationCid(record, entry, repo);
const valid = await verifySignature(didKey, cid.bytes, signature); // rejects high-S by default
```

Rebuild `entry` from the stored entry by dropping `signature`, never from a fixed list of fields: every field on it is part of what was signed.

Resolving `entry.key` makes your server fetch a host the record's author chose. Refuse hosts that resolve to private addresses, set a timeout and do not follow redirects. The resolver in the lexicon README is an example: it rejects redirects and IP-address hosts, but leaves the private-address check and the timeout to you.

## What the SDK leaves out

- Input `signatures`: operations reject them with an `InvalidInputError`. To add an `#inline` signature or a reference to a proof record, build the record yourself, sign it with `signRecord` and write it with your own client.
- Verification, key resolution and trust: left to the verifier.
