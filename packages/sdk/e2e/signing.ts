import { Secp256k1Keypair, verifySignature } from "@atproto/crypto";
import type { DidString, LexMap } from "@atproto/lex";
import { expect } from "vitest";
import { attestationCid, type Signer, signerFromKeypair } from "../src/signature/index.js";
import { defined } from "./records.js";

const CREATED_VIA = "app.certified.signature.defs#createdVia";

/** A signer with a fresh key, and the `did:key` a verifier finds for it. */
export async function newSigner(): Promise<{ signer: Signer; didKey: string }> {
  const keypair = await Secp256k1Keypair.create();
  return { signer: signerFromKeypair(keypair), didKey: keypair.did() };
}

/**
 * What an indexer does with a record it reads from a PDS: rebuild the CID from the stored
 * `createdVia` entry and the repository that holds the record, then check the signature. Expects
 * exactly one `createdVia`.
 */
export async function expectOneVerifiedCreatedVia(
  stored: LexMap,
  repository: DidString,
  didKey: string,
): Promise<void> {
  const entries = (stored.signatures as (LexMap & { signature: Uint8Array })[]).filter(
    (entry) => entry.$type === CREATED_VIA,
  );
  expect(entries).toHaveLength(1);
  const { signature, ...entry } = defined(entries[0]);
  const cid = await attestationCid(stored, entry as never, repository);
  expect(await verifySignature(didKey, cid.bytes, signature)).toBe(true);
}
