import { type DidString, ifUint8Array, type LexMap, l } from "@atproto/lex";
import * as signatureDefs from "@hypercerts-org/lexicon/app/certified/signature/defs";
import { SignatureError } from "../errors.js";
import { describeError } from "../internal/describe.js";
import { strictObject } from "../internal/input.js";
import { attestationCid } from "./attestation-cid.js";
import { assertSigner, type Signer } from "./signer.js";

/** A signature entry as stored in a record's `signatures`: what {@link signRecord} returns. */
export type SignatureEntry = l.$Typed<signatureDefs.CreatedVia> | l.$Typed<signatureDefs.Inline>;

/** Options for {@link signRecord}. */
export interface SignRecordOptions {
  /**
   * What the signature attests. `"createdVia"` (default): the application that wrote this version
   * of the record. `"inline"`: the holder of the key signed this version, in no particular role.
   */
  type?: "createdVia" | "inline";
}

// A raw ECDSA signature is `r` then `s`, 32 bytes each, on both curves the lexicon allows.
const SIGNATURE_LENGTH = 64;

const TYPES = {
  createdVia: signatureDefs.createdVia.$type,
  inline: signatureDefs.inline.$type,
} as const;

// `options` comes from application code that may not be type-checked. An unknown `type` would give
// an entry without `$type`, because CBOR encoding drops an undefined value silently. Every check
// accepts such an entry, for any key type, and no record can hold it.
const optionsSchema = strictObject({ type: l.optional(l.enum(["createdVia", "inline"])) });

function signatureType(options: unknown): (typeof TYPES)[keyof typeof TYPES] {
  const result = optionsSchema.safeValidate(options ?? {});
  if (!result.success) {
    throw new TypeError(
      `signRecord: invalid options: ${describeError(result)}. \`options.type\` is "createdVia" (the default) or "inline". Nothing was signed.`,
      { cause: result },
    );
  }
  return TYPES[result.value.type ?? "createdVia"];
}

/**
 * Signs a record as `signer`'s application and returns the signature entry to put in the record's
 * `signatures`.
 *
 * @remarks
 * Signs the CID that {@link attestationCid} computes for `record`, with the entry's `$type` and
 * `signer.key` and `repository`. The SDK already does this for every record it writes when the
 * context has a `signer` (see {@link createSDKContext}); call this to sign a record you write
 * yourself.
 *
 * `record` must be exactly what will be stored, apart from `signatures`: changing any other value
 * afterwards breaks the signature, and the application that makes the change signs again. The
 * result is not added to `record`, and existing entries in `record.signatures` are neither read nor
 * removed. A record should carry at most one `createdVia` entry; replacing an old one is up to you.
 *
 * Before it returns, the SDK checks the signer's output. The signature must be 64 bytes. If
 * `signer.key` is a `did:key`, it must also verify against that key and be low-S, as the lexicon
 * requires. For other keys (`did:web`, `did:plc`) the SDK makes no network call and checks only the
 * length, so a wrong key or a high-S signature from a KMS is found by the first verifier, not here.
 *
 * @param record - The record as it will be stored. Its `signatures` field, if any, is ignored.
 * @param repository - The DID of the repository that will hold the record.
 * @param signer - Signs the CID; see {@link Signer} and {@link signerFromKeypair}.
 * @param options - `{ type }`: `"createdVia"` (default) or `"inline"`.
 * @returns The signature entry with its `$type`, `key` and `signature` bytes.
 * @throws {@link TypeError} If `signer` or its `key` is malformed (a `key` the signature lexicon does
 * not accept, such as one over 512 UTF-8 bytes, or a `did:key` that is not a secp256k1 or P-256
 * key), `options` has a field other than `type` or a `type` other than the two above, or
 * `repository` is not a DID.
 * @throws {@link SignatureError} If `signer.sign` fails, or returns a signature that is not 64
 * bytes or, for a `did:key`, does not verify as low-S (or the `did:key` has a supported prefix but
 * is not a valid public key).
 * @throws {@link Error} If `record` cannot be encoded.
 *
 * @example
 * ```ts
 * import { signRecord } from "@hypercerts-org/sdk/signature";
 *
 * // `signer` comes from signerFromKeypair; `record` is the record you are about to write.
 * const entry = await signRecord(record, "did:plc:abc123", signer);
 * const signed = { ...record, signatures: [entry] };
 * ```
 */
export async function signRecord(
  record: LexMap,
  repository: DidString,
  signer: Signer,
  options?: SignRecordOptions,
): Promise<SignatureEntry> {
  assertSigner("signRecord", signer);
  const entry = { $type: signatureType(options), key: signer.key };
  const { bytes } = await attestationCid(record, entry, repository);
  const signature = await signCid(signer, bytes);
  await assertUsable(signer.key, bytes, signature);
  return { ...entry, signature };
}

async function signCid(signer: Signer, cidBytes: Uint8Array): Promise<Uint8Array> {
  try {
    return await signer.sign(cidBytes);
  } catch (error) {
    throw new SignatureError(
      `The signer for ${signer.key} threw while signing (${describeError(error)}). Nothing was written. Check that the key is reachable and allowed to sign (for a KMS: its credentials and permissions), then call again.`,
      { key: signer.key },
      { cause: error },
    );
  }
}

// Refuses what no verifier would accept, before it is written to a repository. The length check
// catches a DER signature (70 to 72 bytes), which a KMS may return. Only a did:key is its own
// public key, so only it can be checked without a network call.
async function assertUsable(key: string, cidBytes: Uint8Array, signature: unknown): Promise<void> {
  const bytes = ifUint8Array(signature);
  if (bytes?.length !== SIGNATURE_LENGTH) {
    const got = bytes ? `${bytes.length} bytes` : "something that is not a byte array";
    throw new SignatureError(
      `The signer for ${key} returned ${got}, but a signature is 64 raw bytes (r then s). A KMS or HSM may return DER; convert it to raw r||s, and make s low-S (replace it with the curve order minus s when it is above half the order). Nothing was written.`,
      { key },
    );
  }
  if (key.startsWith("did:key:")) await assertVerifiesAgainstDidKey(key, cidBytes, bytes);
}

// `@atproto/crypto` is loaded here and not at the top of the file so that an application that
// never sets a signer does not bundle its curve code with every operation. `verifySignature`
// rejects high-S and DER signatures by default, as the lexicon requires. It also throws, instead of
// returning false, for a 64-byte signature that is not a valid (r, s) pair (for example all zeros).
// That is a bad signature, not a bad key, so the key is parsed first, apart from the verification.
async function assertVerifiesAgainstDidKey(
  key: string,
  cidBytes: Uint8Array,
  signature: Uint8Array,
): Promise<void> {
  const { parseDidKey, verifySignature } = await import("@atproto/crypto");
  const didKey = key.slice(0, key.indexOf("#"));
  try {
    parseDidKey(didKey);
  } catch (error) {
    throw new SignatureError(
      `The key ${key} is not a did:key the SDK can verify with (${describeError(error)}). Use a did:key that @atproto/crypto produces (secp256k1 or P-256), or a did:web key. Nothing was written.`,
      { key },
      { cause: error },
    );
  }
  let failure: { readonly error: unknown } | undefined;
  try {
    if (await verifySignature(didKey, cidBytes, signature)) return;
  } catch (error) {
    failure = { error };
  }
  const reason = failure ? ` (${describeError(failure.error)})` : "";
  throw new SignatureError(
    `The signature from the signer for ${key} does not verify against that key${reason}. The signature must be a raw 64-byte, low-S (BIP-0062) ECDSA signature over SHA-256 of the CID bytes, hashed exactly once, made with the private key of ${didKey}. A high-S signature, SHA-256 applied twice or not at all, and a different key all fail this way. Nothing was written.`,
    { key },
    failure && { cause: failure.error },
  );
}
