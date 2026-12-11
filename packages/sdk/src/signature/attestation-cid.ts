import {
  type CborCid,
  type DidString,
  isDidString,
  type LexMap,
  type LexValue,
} from "@atproto/lex";
import { cidForLex } from "@atproto/lex-cbor";
import { describeValue } from "../internal/describe.js";

/**
 * A signature entry without its `signature` bytes: what is stored in `signatures` minus the
 * signature itself. `$type` says what the entry attests (for example
 * `app.certified.signature.defs#createdVia`) and `key` names the signing key. Any other field the
 * entry has is signed too.
 */
export type UnsignedSignatureEntry = {
  readonly $type: string;
  readonly key: string;
  readonly [field: string]: LexValue;
};

/**
 * Computes the CID that an inline signature (`app.certified.signature.defs#createdVia` or
 * `#inline`) signs, per the ATProtocol Attestation Specification.
 *
 * @remarks
 * The CID is that of `record` with its `signatures` field removed and a temporary
 * `$sig: { ...entry, repository }` inserted, encoded as canonical DAG-CBOR: CIDv1, codec `0x71`,
 * SHA-256. The signature therefore covers the entry's `$type` and `key` and the repository that
 * holds the record, so it cannot be copied to another record, repository or meaning. The encoding
 * is the one the SDK uses for record CIDs, so blobs and bytes fields encode as a PDS stores them.
 *
 * To verify a signature, rebuild `entry` from the stored entry without its `signature` field, take
 * `record` as stored and `repository` from the record's URI, and check the stored `signature`
 * against `cid.bytes` with the public key `entry.key` resolves to. Do not rebuild `entry` from a
 * fixed list of fields: every field on it is part of what was signed, including fields of signature
 * types the SDK does not know. This function does not resolve keys or verify anything.
 *
 * @param record - The record as stored. Its `signatures` field, if any, is ignored.
 * @param entry - The signature entry without `signature`. It must not have a `signature` field:
 * that would be signed too, and no verifier would reproduce the CID.
 * @param repository - The DID of the repository that holds the record. When an application writes
 * on a user's behalf, this is the user's DID, not the application's.
 * @returns The CID; sign or check its `bytes` (36 bytes).
 * @throws {@link TypeError} If `entry` has a `signature` field, or `repository` is not a DID.
 * @throws {@link Error} If `record` cannot be encoded, for example it holds a non-integer number.
 *
 * @example Checking a stored signature
 * ```ts
 * import { attestationCid } from "@hypercerts-org/sdk/signature";
 *
 * // `record` is the stored record, `repo` the DID in its URI, `publicKey` the resolved key.
 * const stored = record.signatures.find((e) => e.$type === "app.certified.signature.defs#createdVia");
 * if (!stored) return;
 * const { signature, ...entry } = stored;
 * const cid = await attestationCid(record, entry, repo);
 * // Verify `signature` against `cid.bytes` with `publicKey`, for example with `verifySignature`
 * // from @atproto/crypto, which checks low-S as the lexicon requires.
 * ```
 */
export async function attestationCid(
  record: LexMap,
  entry: UnsignedSignatureEntry,
  repository: DidString,
): Promise<CborCid> {
  if ("signature" in entry) {
    throw new TypeError(
      "attestationCid: `entry` must be the signature entry without its `signature` field, but it has one. Destructure it first: `const { signature, ...entry } = stored`.",
    );
  }
  if (typeof repository !== "string" || !isDidString(repository)) {
    throw new TypeError(
      `attestationCid: \`repository\` must be the DID of the repository that holds the record, but received ${describeValue(repository)}. Handles are not accepted.`,
    );
  }
  const { signatures: _signatures, ...unsigned } = record;
  return await cidForLex({ ...unsigned, $sig: { ...entry, repository } });
}
