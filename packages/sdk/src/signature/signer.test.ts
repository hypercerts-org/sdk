import { P256Keypair, Secp256k1Keypair } from "@atproto/crypto";
import type { DidString, LexMap } from "@atproto/lex";
import { describe, expect, it } from "vitest";
import { SignatureError } from "../errors.js";
import { signerFromKeypair } from "./index.js";
import { signRecord } from "./sign-record.js";
import { assertSigner, type Signer } from "./signer.js";

const REPOSITORY = "did:plc:ewvi7nxzyoun6zhxrhs64oiz" as DidString;
const record: LexMap = {
  $type: "org.hypercerts.claim.rights",
  rightsName: "CC BY 4.0",
  rightsType: "CC-BY",
  rightsDescription: "Free to share and adapt with attribution.",
  createdAt: "2026-05-21T12:00:00.000Z",
};
const sign = async () => new Uint8Array(64);
const reference = (did: string) => `${did}#${did.slice("did:key:".length)}`;

// Well-formed did:keys of types atproto does not support, from the did:key spec's examples.
const ED25519 = "did:key:z6MkhaXgBZDvotDkL5257faiztiGiC2QtKLGpbnnEGta2doK";
const X25519 = "did:key:z6LSbysY2xFMRpGMhb7tFTLMpeuPRaqaWM1yECx2AtzE3KCc";
const UNSUPPORTED =
  /did:key for a key type atproto does not support; use a secp256k1 \(did:key:zQ3s…\) or P-256 \(did:key:zDn…\) key/;

describe("a did:key signer key", () => {
  it.each([
    ["secp256k1", () => Secp256k1Keypair.create()],
    ["P-256", () => P256Keypair.create()],
  ])(
    "is accepted for a %s keypair, by signerFromKeypair and by a custom signer",
    async (_name, create) => {
      const keypair = await create();

      const { key } = signerFromKeypair(keypair);

      expect(key).toBe(reference(keypair.did()));
      expect(() => assertSigner("test", { key, sign })).not.toThrow();
    },
  );

  it.each([
    ["Ed25519", ED25519],
    ["X25519", X25519],
  ])(
    "is refused with a TypeError at setup for %s, naming the key and the fix",
    async (_name, did) => {
      const keypair = await Secp256k1Keypair.create();
      const withDid = { ...keypair, did: () => did, sign: keypair.sign.bind(keypair) };
      const custom: Signer = { key: reference(did), sign };

      const fromKeypair = () => signerFromKeypair(withDid);
      const fromKeypairWithKey = () => signerFromKeypair(keypair, reference(did));
      const customSigner = () => assertSigner("createSDKContext", custom);

      for (const setup of [fromKeypair, fromKeypairWithKey, customSigner]) {
        expect(setup).toThrow(TypeError);
        expect(setup).toThrow(UNSUPPORTED);
        expect(setup).toThrow(`"${did}"`);
      }
    },
  );

  it("does not affect other DIDs", async () => {
    const keypair = await Secp256k1Keypair.create();

    for (const key of ["did:web:app.example#signing-key", "did:plc:ewvi7nxzyoun6zhxrhs64oiz#k"]) {
      expect(signerFromKeypair(keypair, key).key).toBe(key);
    }
  });

  it("makes signRecord throw a TypeError for an unsupported type, before it signs anything", async () => {
    let signed = false;
    const signer: Signer = {
      key: reference(ED25519),
      sign: async () => {
        signed = true;
        return new Uint8Array(64);
      },
    };

    const error = await signRecord(record, REPOSITORY, signer).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect(signed).toBe(false);
  });

  it("is judged by its prefix at setup: a key that is no public key is refused when signing", async () => {
    // Decoding the key needs @atproto/crypto's curve code, which setup does not load.
    const key = reference("did:key:zQ3sNotAPublicKey");
    const signer: Signer = { key, sign };

    expect(() => assertSigner("test", signer)).not.toThrow();
    const error = await signRecord(record, REPOSITORY, signer).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SignatureError);
    expect((error as SignatureError).message).toMatch(/not a did:key the SDK can verify with/);
    expect((error as SignatureError).key).toBe(key);
  });
});
