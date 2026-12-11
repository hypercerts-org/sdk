// Entry point for @hypercerts-org/sdk/signature.

export { SignatureError } from "../errors.js";
export type { UnsignedSignatureEntry } from "./attestation-cid.js";
export { attestationCid } from "./attestation-cid.js";
export type { SignatureEntry, SignRecordOptions } from "./sign-record.js";
export { signRecord } from "./sign-record.js";
export type { Signer } from "./signer.js";
export { signerFromKeypair } from "./signer-from-keypair.js";
