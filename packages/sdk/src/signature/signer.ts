import { isDidString } from "@atproto/lex";
import * as signatureDefs from "@hypercerts-org/lexicon/app/certified/signature/defs";
import { describeValue } from "../internal/describe.js";

/**
 * Signs record CIDs with an application's long-lived key, without the key entering the SDK.
 *
 * @remarks
 * `sign` receives the 36 bytes of a CIDv1 (DAG-CBOR, SHA-256) and must return a raw 64-byte ECDSA
 * signature (`r` then `s`, not DER) over SHA-256 of those bytes, with the low-S form required by
 * BIP-0062. That is what `Keypair.sign` from `@atproto/crypto` returns.
 *
 * A KMS or HSM must produce the same signature: ECDSA over SHA-256(`cidBytes`), with SHA-256
 * applied exactly once. If the service hashes the message itself (message mode), pass it
 * `cidBytes`. If it only takes a digest (digest mode), pass it `sha256(cidBytes)`, computed once
 * (`sha256` is exported by `@atproto/crypto`). Never pass a digest to a service that hashes it
 * again, and never pass `cidBytes` to one that expects a digest. Then convert DER to raw `r||s`
 * and, if `s` is above half the curve order, replace it with the curve order minus `s`. The SDK
 * checks the result before it writes anything (fully only for a `did:key`); see
 * {@link SignatureError}.
 *
 * `key` names the verification method that holds the matching public key, for example
 * `did:web:app.example#signing-key`. It is stored in every signature, so it should resolve for the
 * lifetime of the records, and it should be a `did:web` on the application's domain so the DID names
 * the application. A `did:key:<multibase>#<multibase>` also works, but names no one, and must be a
 * secp256k1 (`did:key:zQ3s…`) or P-256 (`did:key:zDn…`) key: `signerFromKeypair` and
 * `createSDKContext` throw a `TypeError` for a `did:key` of another type, such as Ed25519
 * (`did:key:z6Mk…`), when the signer is set up.
 *
 * The SDK calls `sign` once for every record it writes, so a KMS is called as often as there are
 * records. Records that do not reference each other are signed concurrently. It sets no timeout and
 * does not retry: a `sign` that never settles stalls the operation before anything is written, and
 * one that throws fails it with {@link SignatureError}. If your signer calls a service that can
 * hang, put the timeout (and any retry) inside `sign`.
 *
 * Use a signer only in server-side code. A signature is worth something only if the key stays with
 * the application: a browser that calls an endpoint of yours to "sign this CID" lets any visitor
 * sign any record as your application.
 */
export interface Signer {
  /** The DID verification method reference of the signing key, at most 512 UTF-8 bytes. */
  readonly key: string;
  /**
   * Signs the CID bytes of a record. Returns a raw 64-byte low-S ECDSA signature over SHA-256 of
   * `cidBytes`.
   */
  sign(cidBytes: Uint8Array): Promise<Uint8Array>;
}

// A signature stores `key` under the lexicons' own rules, so the generated schemas decide what is
// accepted. The bytes are a placeholder: only `key` is checked here.
const SIGNATURE_SCHEMAS = [signatureDefs.createdVia, signatureDefs.inline];

// The lexicons' `maxLength` for `key`, in UTF-8 bytes, not characters. Only used to word the error
// for a key that is too long; the schemas above decide whether a key is accepted.
const MAX_KEY_BYTES = 512;

const DID_KEY_PREFIX = "did:key:";

// The multibase prefixes of a compressed secp256k1 (`zQ3s`) and P-256 (`zDn`) public key, the only
// did:key types @atproto/crypto can verify with. Setup checks the prefix and does not decode the key:
// importing `parseDidKey` here would put @atproto/crypto's curve code into every bundle that calls
// `createSDKContext`, signer or not (see `assertVerifiesAgainstDidKey` in sign-record.ts, which loads it
// lazily). A key with a supported prefix that is not a valid public key is still refused, as a
// SignatureError, when a record is signed.
const SUPPORTED_DID_KEY_PREFIXES = ["zQ3s", "zDn"];

function lexiconKeyProblem(key: string): string | undefined {
  for (const schema of SIGNATURE_SCHEMAS) {
    const result = schema.safeParse({ key, signature: new Uint8Array(64) });
    if (result.success) continue;
    const bytes = new TextEncoder().encode(key).length;
    if (bytes > MAX_KEY_BYTES) {
      return `it is too long: a key may be at most ${MAX_KEY_BYTES} UTF-8 bytes (got ${bytes}), and a non-ASCII character takes more than one byte`;
    }
    return `the signature lexicon does not accept it (${result.reason.issues.map((issue) => issue.message).join(", ")})`;
  }
  return undefined;
}

/**
 * Checks that `key` is a DID verification method reference the lexicon accepts, so a bad one is
 * found when the signer is set up and not after the first record is prepared.
 *
 * A `did:key` is its own public key, and its verification method is `<did>#<same multibase>`; a
 * verifier that resolves it finds no other fragment. It must also be of a type atproto supports,
 * secp256k1 or P-256, judged by the key's multibase prefix: the key is not decoded here (see
 * `SUPPORTED_DID_KEY_PREFIXES`).
 *
 * Throws TypeError, naming `operation`, with what to change.
 */
export function assertSignerKey(operation: string, key: unknown): asserts key is string {
  const problem = signerKeyProblem(key);
  if (problem === undefined) return;
  throw new TypeError(
    `${operation}: \`signer.key\` must be a DID verification method reference such as "did:web:app.example#signing-key", but ${problem}.`,
  );
}

function signerKeyProblem(key: unknown): string | undefined {
  if (typeof key !== "string") return `received ${describeValue(key)}`;
  const separator = key.indexOf("#");
  const did = key.slice(0, separator);
  const fragment = key.slice(separator + 1);
  if (separator === -1 || fragment === "" || fragment.includes("#") || !isDidString(did)) {
    return `"${key}" is not a DID, "#" and a fragment`;
  }
  const lexiconProblem = lexiconKeyProblem(key);
  if (lexiconProblem !== undefined) return lexiconProblem;
  return did.startsWith(DID_KEY_PREFIX) ? didKeyProblem(did, fragment) : undefined;
}

function didKeyProblem(did: string, fragment: string): string | undefined {
  const multibase = did.slice(DID_KEY_PREFIX.length);
  if (fragment !== multibase) {
    return `the fragment of a did:key must be the key itself ("${did}#${multibase}")`;
  }
  if (!SUPPORTED_DID_KEY_PREFIXES.some((prefix) => multibase.startsWith(prefix))) {
    return `"${did}" is a did:key for a key type atproto does not support; use a secp256k1 (did:key:zQ3s…) or P-256 (did:key:zDn…) key`;
  }
  return undefined;
}

/**
 * Checks that `value` has the shape of a {@link Signer}: a valid `key` and a `sign` function.
 *
 * Throws TypeError, naming `operation`, with what to change.
 */
export function assertSigner(operation: string, value: unknown): asserts value is Signer {
  const { key, sign } = (typeof value === "object" && value !== null ? value : {}) as Record<
    string,
    unknown
  >;
  if (typeof sign !== "function") {
    throw new TypeError(
      `${operation}: \`signer\` must be an object with a \`key\` and a sign(cidBytes) method, but received ${describeValue(value)}. Build one from an @atproto/crypto keypair with signerFromKeypair (from "@hypercerts-org/sdk/signature"), or implement the interface to sign with a KMS or HSM.`,
    );
  }
  assertSignerKey(operation, key);
}
