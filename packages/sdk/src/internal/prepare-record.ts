import type { AtUriString, DidString, LexMap, l, NsidString, RecordKeyString } from "@atproto/lex";
import { cidForLex } from "@atproto/lex-cbor";
import * as signatureDefs from "@hypercerts-org/lexicon/app/certified/signature/defs";
import { signRecord } from "../signature/sign-record.js";
import type { Signer } from "../signature/signer.js";
import type { StrongRef } from "./resolve-record-ref.js";
import { nextTid } from "./tid.js";

/**
 * A record that is ready to be written: validated, with the record key chosen and its CID
 * computed, so other records can reference it before anything is submitted.
 */
export interface PreparedRecord {
  readonly collection: NsidString;
  readonly rkey: RecordKeyString;
  /** The record exactly as it will be submitted. The CID is computed over this value. */
  readonly value: LexMap;
  /** The URI and CID the record will have once the PDS commits it. */
  readonly ref: StrongRef;
}

/**
 * The record key a lexicon fixes for its records (`literal:self` gives `self`), or `undefined` when
 * the key is chosen by the writer. Such a record exists at most once per repo.
 */
export function fixedRecordKey(schema: l.RecordSchema): RecordKeyString | undefined {
  return schema.key.startsWith("literal:")
    ? (schema.key.slice("literal:".length) as RecordKeyString)
    : undefined;
}

/**
 * Validates a record and computes the URI and CID it will have in `did`'s repo, without writing it.
 *
 * Boundaries:
 * - Uses `chosenKey` when the input decides the key (a vocabulary tag's `<category>.<key>`), after
 *   checking it against the lexicon's key rule; otherwise the key the lexicon fixes (see
 *   `fixedRecordKey`); otherwise allocates a fresh TID (see `nextTid`). Builds the URI from `did`.
 * - Validates against the lexicon's `RecordSchema`; the lexicon decides what is valid, not the SDK.
 * - The CID is that of the DAG-CBOR encoding of the validated value, the same function the
 *   reference PDS applies to the record it receives, so the PDS arrives at the same CID as long as
 *   it stores the record unchanged. `submitWrites` checks this against the PDS's response.
 *
 * With a `signer`, the record carries one `createdVia` signature (see `prepareUpdate`).
 *
 * Throws LexValidationError when the record or `chosenKey` does not satisfy the schema, Error when
 * the value cannot be encoded (for example a non-integer number), and SignatureError when the
 * signer fails.
 */
export async function prepareRecord<S extends l.RecordSchema>(
  did: DidString,
  schema: S,
  input: Omit<l.InferInput<S>, "$type">,
  chosenKey?: RecordKeyString,
  signer?: Signer,
): Promise<PreparedRecord> {
  if (chosenKey !== undefined) {
    const key = schema.keySchema.safeValidate(chosenKey);
    if (!key.success) throw key.reason;
  }
  return prepareUpdate(
    did,
    schema,
    input,
    chosenKey ?? fixedRecordKey(schema) ?? nextTid(),
    signer,
  );
}

/**
 * Like `prepareRecord`, but for replacing the existing record at `rkey` with `input` as its whole
 * new value.
 *
 * `rkey` is not checked against the lexicon's key rule: it is the key the record already
 * has, which another app may have chosen, and rejecting it would make the record impossible to
 * update.
 *
 * Signatures: after validation, any `app.certified.signature.defs#createdVia` in `input.signatures`
 * is dropped, because it signed an earlier version of the record and no longer verifies. With a
 * `signer`, a new one is signed over the record without `signatures`, for the repository `did`, and
 * appended after the entries that were kept (`#inline` entries and strong references stay as they
 * were). The CID in `ref` is that of the final value, so records that reference this one point at
 * the signed version.
 *
 * Throws LexValidationError when the record does not satisfy the schema, Error when the value
 * cannot be encoded, and SignatureError when the signer fails.
 */
export async function prepareUpdate<S extends l.RecordSchema>(
  did: DidString,
  schema: S,
  input: Omit<l.InferInput<S>, "$type">,
  rkey: RecordKeyString,
  signer?: Signer,
): Promise<PreparedRecord> {
  const result = schema.safeValidate(schema.build(input));
  if (!result.success) throw result.reason;
  const value = await withCreatedVia(result.value, did, signer);
  const uri: AtUriString = `at://${did}/${schema.$type}/${rkey}`;
  const cid = (await cidForLex(value)).toString();
  return { collection: schema.$type, rkey, value, ref: { uri, cid } };
}

const CREATED_VIA = signatureDefs.createdVia.$type;

const isCreatedVia = (entry: unknown) =>
  typeof entry === "object" && entry !== null && "$type" in entry && entry.$type === CREATED_VIA;

// The record with its `createdVia` replaced: the old one removed, a new one appended when there is
// a signer. A record with no `createdVia` and no signer is returned as it is.
async function withCreatedVia(
  record: LexMap,
  repository: DidString,
  signer: Signer | undefined,
): Promise<LexMap> {
  const stored = Array.isArray(record.signatures) ? record.signatures : [];
  const kept = stored.filter((entry) => !isCreatedVia(entry));
  if (signer === undefined && kept.length === stored.length) return record;
  const { signatures: _stored, ...unsigned } = record;
  const entries =
    signer === undefined ? kept : [...kept, await signRecord(unsigned, repository, signer)];
  return entries.length === 0 ? unsigned : { ...unsigned, signatures: entries };
}
