import { Secp256k1Keypair, verifySignature } from "@atproto/crypto";
import { type DidString, type LexMap, parseCid } from "@atproto/lex";
import { describe, expect, it, vi } from "vitest";
import { SignatureError } from "../errors.js";
import { attestationCid, signerFromKeypair } from "./index.js";
import { signRecord } from "./sign-record.js";
import type { Signer } from "./signer.js";

const REPOSITORY = "did:plc:ewvi7nxzyoun6zhxrhs64oiz" as DidString;
const CREATED_VIA = "app.certified.signature.defs#createdVia";
const record: LexMap = {
  $type: "org.hypercerts.claim.rights",
  rightsName: "CC BY 4.0",
  rightsType: "CC-BY",
  rightsDescription: "Free to share and adapt with attribution.",
  createdAt: "2026-05-21T12:00:00.000Z",
  // Blobs and bytes must encode the way a PDS encodes them, or the CID differs from the verifier's.
  attachment: {
    $type: "blob",
    ref: parseCid("bafkreibm6jg3ux5qumhcn2b3flc3tyu6dmlb4xa7u5bf44yegnrjhc4yeq"),
    mimeType: "image/png",
    size: 5,
  },
};

describe("attestationCid", () => {
  it("is the CID of the record with $sig in place of signatures", async () => {
    const entry = { $type: CREATED_VIA, key: "did:web:app.example#signing-key" };
    const withSignatures = {
      ...record,
      signatures: [{ $type: "app.certified.signature.defs#inline", key: "x", signature: [] }],
    } as LexMap;

    const cid = await attestationCid(withSignatures, entry, REPOSITORY);

    // Computed once with @ipld/dag-cbor and multiformats, following the lexicon README step by step.
    expect(cid.toString()).toBe("bafyreif7mwxtoukxxpvvslvelvdxruxi57tchnf55mevf5id7e53ztu7pe");
    expect(cid.bytes).toHaveLength(36);
  });

  it("refuses an entry that still holds its signature, which no verifier could reproduce", async () => {
    const entry = {
      $type: CREATED_VIA,
      key: "did:web:app.example#k",
      signature: new Uint8Array(64),
    };

    await expect(attestationCid(record, entry, REPOSITORY)).rejects.toThrow(TypeError);
  });
});

describe("signerFromKeypair", () => {
  it("uses the key it is given, and needs one when the keypair is not a did:key", async () => {
    const kp = await Secp256k1Keypair.create();

    expect(signerFromKeypair(kp, "did:web:app.example#signing-key").key).toBe(
      "did:web:app.example#signing-key",
    );
    const notDidKey = { ...kp, did: () => "did:web:app.example", sign: kp.sign.bind(kp) };
    expect(() => signerFromKeypair(notDidKey)).toThrow(/Pass the verification method/);
  });
});

describe("signRecord", () => {
  const keypair = Secp256k1Keypair.create();

  // What an indexer does: rebuild the CID from the stored entry, then check the signature.
  async function verifies(stored: LexMap, repository: DidString, didKey: string) {
    const [entry] = stored.signatures as [{ signature: Uint8Array } & LexMap];
    const { signature, ...unsigned } = entry;
    const cid = await attestationCid(stored, unsigned as never, repository);
    return verifySignature(didKey, cid.bytes, signature);
  }

  it("signs a record so that the stored form verifies against the key", async () => {
    const kp = await keypair;
    const signer = signerFromKeypair(kp);

    const entry = await signRecord(record, REPOSITORY, signer);

    expect(entry).toMatchObject({ $type: CREATED_VIA, key: `${kp.did()}#${kp.did().slice(8)}` });
    expect(await verifies({ ...record, signatures: [entry] }, REPOSITORY, kp.did())).toBe(true);
  });

  it("signs as #inline on request", async () => {
    const entry = await signRecord(record, REPOSITORY, signerFromKeypair(await keypair), {
      type: "inline",
    });

    expect(entry.$type).toBe("app.certified.signature.defs#inline");
  });

  it.each([
    ["an unknown type in options", { type: "unknown" }],
    ["a type of the wrong kind in options", { type: 1 }],
    ["a misspelled option", { typ: "inline" }],
    ["options that are not an object", "inline"],
  ])("rejects %s before it asks the signer to sign", async (_name, options) => {
    const sign = vi.fn(async () => new Uint8Array(64));
    const signer = { key: "did:web:app.example#signing-key", sign };

    // @ts-expect-error The point is to reject what the types already forbid.
    const error = await signRecord(record, REPOSITORY, signer, options).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect((error as TypeError).message).toMatch(/signRecord: invalid options/);
    expect(sign).not.toHaveBeenCalled();
  });

  it("signs a record as createdVia when options is empty, undefined or null", async () => {
    const signer = signerFromKeypair(await keypair);

    for (const options of [{}, { type: undefined }, undefined, null]) {
      // @ts-expect-error null is not in the types; a caller without type-checking may pass it.
      const entry = await signRecord(record, REPOSITORY, signer, options);
      expect(entry.$type).toBe(CREATED_VIA);
    }
  });

  it("rejects a key over 512 UTF-8 bytes, though it has fewer than 512 characters", async () => {
    const sign = vi.fn(async () => new Uint8Array(64));
    const key = `did:web:app.example#${"é".repeat(250)}`;
    expect(key.length).toBeLessThan(512);

    const error = await signRecord(record, REPOSITORY, { key, sign }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect((error as TypeError).message).toContain(
      "a key may be at most 512 UTF-8 bytes (got 520)",
    );
    expect(sign).not.toHaveBeenCalled();
  });

  it("accepts a key of exactly 512 UTF-8 bytes", async () => {
    const key = `did:web:app.example#${"é".repeat(246)}`;
    expect(new TextEncoder().encode(key)).toHaveLength(512);

    await expect(
      signRecord(record, REPOSITORY, { key, sign: async () => new Uint8Array(64) }),
    ).resolves.toMatchObject({ key });
  });

  const OTHER_REPOSITORY = "did:plc:abcdefghijklmnopqrstuvwx" as DidString;
  it.each([
    ["a changed field", { change: { rightsName: "CC0" } }],
    ["another repository", { repository: OTHER_REPOSITORY }],
    ["another signature type", { type: "app.certified.signature.defs#inline" }],
    ["another key", { key: "did:web:other.example#signing-key" }],
  ])("does not verify after %s", async (_name, tampered) => {
    const kp = await keypair;
    const entry = await signRecord(record, REPOSITORY, signerFromKeypair(kp));
    const { change, repository, type, key } = {
      change: {},
      repository: REPOSITORY,
      ...tampered,
    } as {
      change: LexMap;
      repository: DidString;
      type?: string;
      key?: string;
    };
    const stored = {
      ...record,
      ...change,
      signatures: [{ ...entry, $type: type ?? entry.$type, key: key ?? entry.key }],
    };

    expect(await verifies(stored, repository, kp.did())).toBe(false);
  });
});

describe("signRecord checks the signer's output before anything is written", () => {
  // The order of the secp256k1 curve: the high-S twin of a signature has s' = n - s.
  const ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const highS = (signature: Uint8Array) => {
    const s = signature.slice(32).reduce((n, byte) => (n << 8n) | BigInt(byte), 0n);
    const flipped = new Uint8Array(signature);
    let rest = ORDER - s;
    for (let i = 63; i >= 32; i--, rest >>= 8n) flipped[i] = Number(rest & 0xffn);
    return flipped;
  };

  it.each([
    ["a DER signature", async () => new Uint8Array(71).fill(7), /64 raw bytes/],
    ["a high-S signature", async (real: Uint8Array) => highS(real), /does not verify/],
    ["64 bytes that are not a signature", async () => new Uint8Array(64), /does not verify/],
    [
      "a signature made with another key",
      async (_real: Uint8Array, bytes: Uint8Array) => (await Secp256k1Keypair.create()).sign(bytes),
      /does not verify/,
    ],
  ])("rejects %s from a did:key signer", async (_name, produce, message) => {
    const honest = signerFromKeypair(await Secp256k1Keypair.create());
    const signer: Signer = {
      key: honest.key,
      sign: async (bytes) => produce(await honest.sign(bytes), bytes),
    };

    const error = await signRecord(record, REPOSITORY, signer).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(SignatureError);
    expect((error as SignatureError).message).toMatch(message);
    expect((error as SignatureError).key).toBe(signer.key);
  });

  it("blames the signature, with the verifier's error as cause, when 64 bytes are no valid (r, s)", async () => {
    const { key } = signerFromKeypair(await Secp256k1Keypair.create());

    const error = await signRecord(record, REPOSITORY, {
      key,
      sign: async () => new Uint8Array(64),
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(SignatureError);
    expect((error as SignatureError).message).not.toMatch(/not a did:key/);
    expect((error as SignatureError).cause).toBeInstanceOf(Error);
  });

  it("wraps a signer that throws, keeping its error as the cause", async () => {
    const failure = new Error("KMS unreachable");
    const signer: Signer = { key: "did:web:app.example#k", sign: () => Promise.reject(failure) };

    const error = await signRecord(record, REPOSITORY, signer).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(SignatureError);
    expect((error as SignatureError).cause).toBe(failure);
  });

  it("checks only the length of a signature for a key that is not a did:key", async () => {
    const key = "did:web:app.example#signing-key";

    // Not a real signature: without the key, the SDK cannot tell.
    await expect(
      signRecord(record, REPOSITORY, { key, sign: async () => new Uint8Array(64) }),
    ).resolves.toMatchObject({ key });
    await expect(
      signRecord(record, REPOSITORY, { key, sign: async () => new Uint8Array(71) }),
    ).rejects.toBeInstanceOf(SignatureError);
  });
});
