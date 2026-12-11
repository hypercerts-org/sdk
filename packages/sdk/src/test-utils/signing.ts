import { Secp256k1Keypair, verifySignature } from "@atproto/crypto";
import type { DidString, LexMap } from "@atproto/lex";
import type { SDKContext } from "../context.js";
import { attestationCid, signerFromKeypair } from "../signature/index.js";

export const CREATED_VIA = "app.certified.signature.defs#createdVia";

/** A context like `context`, but signing every record with a fresh key. */
export async function signing(context: SDKContext) {
  const keypair = await Secp256k1Keypair.create();
  const signer = signerFromKeypair(keypair);
  return { signer, didKey: keypair.did(), context: { ...context, signer } };
}

/** The entries of a record's `signatures`. */
export const entries = (record: LexMap): LexMap[] => (record.signatures ?? []) as LexMap[];

/** The `$type` of each entry of a record's `signatures`, in order. */
export const signatureTypes = (record: LexMap) => entries(record).map((entry) => entry.$type);

/** The `createdVia` entries of a record. */
export const createdVia = (record: LexMap) =>
  entries(record).filter((entry) => entry.$type === CREATED_VIA);

/** What an indexer does with the stored record: rebuild the CID from the entry, check the signature. */
export async function createdViaVerifies(record: LexMap, repository: string, didKey: string) {
  const [stored] = createdVia(record) as [LexMap & { signature: Uint8Array }];
  const { signature, ...entry } = stored;
  const cid = await attestationCid(record, entry as never, repository as DidString);
  return verifySignature(didKey, cid.bytes, signature);
}
