import type { Keypair } from "@atproto/crypto";
import { assertSignerKey, type Signer } from "./signer.js";

const DID_KEY_PREFIX = "did:key:";

/**
 * Makes a {@link Signer} from an `@atproto/crypto` keypair, such as a `Secp256k1Keypair` or a
 * `P256Keypair`.
 *
 * @remarks
 * Keypair signatures are raw 64-byte low-S ECDSA over SHA-256, which is what a `Signer` returns.
 * Load the key from your secret store at start-up and reuse one signer for every context: the key is
 * a long-lived identity, and a fresh key per process or per record means nobody can tell that two
 * records came from the same application. Keep the key on the server. See {@link Signer}.
 *
 * `key` defaults to the keypair's own `did:key` verification method, which proves the signature
 * but names no application. The SDK checks every signature against such a key before it writes.
 * Pass the verification method from your DID document (preferably a `did:web` on your
 * application's domain) to name the application; it must hold the public key of `keypair`. The SDK
 * makes no network calls, so for such a key it checks only the length of each signature and cannot
 * tell whether `key` resolves to the same key as `keypair`: verify that once when you set it up.
 *
 * @param keypair - The signing key. Never leaves your process: only its `sign` method is called.
 * @param key - The verification method to store in signatures, for example
 * `did:web:app.example#signing-key`. Default: `<did:key>#<multibase>` of `keypair`.
 * @returns A signer for {@link createSDKContext}.
 * @throws {@link TypeError} If `key` is not a DID verification method reference of at most 512
 * UTF-8 bytes, or is a `did:key` that is not a secp256k1 (`did:key:zQ3s…`) or P-256
 * (`did:key:zDn…`) key, or is missing and `keypair.did()` is not a `did:key`. The default `key` of
 * a keypair of another type, such as Ed25519, throws here too, not at the first write.
 *
 * @example
 * ```ts
 * import { Secp256k1Keypair } from "@atproto/crypto";
 * import { createSDKContext } from "@hypercerts-org/sdk";
 * import { signerFromKeypair } from "@hypercerts-org/sdk/signature";
 *
 * // `privateKeyBytes` come from your secret store; `client` from your auth code.
 * const keypair = await Secp256k1Keypair.import(privateKeyBytes);
 * const signer = signerFromKeypair(keypair, "did:web:app.example#signing-key");
 * const context = createSDKContext({ client, signer });
 * ```
 */
export function signerFromKeypair(keypair: Keypair, key?: string): Signer {
  const resolved = key ?? didKeyReference(keypair.did());
  assertSignerKey("signerFromKeypair", resolved);
  return { key: resolved, sign: (cidBytes) => keypair.sign(cidBytes) };
}

function didKeyReference(did: string): string {
  if (!did.startsWith(DID_KEY_PREFIX)) {
    throw new TypeError(
      `signerFromKeypair: \`key\` is missing and the keypair's DID is ${did}, not a did:key, so there is no default. Pass the verification method of the keypair's public key, for example "did:web:app.example#signing-key".`,
    );
  }
  return `${did}#${did.slice(DID_KEY_PREFIX.length)}`;
}
