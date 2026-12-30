import type { AtUriString, DidString, LexMap, l, NsidString, RecordKeyString } from "@atproto/lex";
import { cidForLex } from "@atproto/lex-cbor";
import * as signatureDefs from "@hypercerts-org/lexicon/app/certified/signature/defs";
import { InvalidInputError } from "../errors.js";
import { signRecord } from "../signature/sign-record.js";
import type { Signer } from "../signature/signer.js";
import { describeValue } from "./describe.js";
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
 * Checks a caller-supplied `rkey` against the record's lexicon key rule before any request is sent.
 * Returns the key when given, or `undefined` when omitted.
 *
 * Throws InvalidInputError, naming the rule and the shape of a valid key, for a key the lexicon
 * rejects and for any key on a record whose key is fixed (`literal:...`). The check reuses the
 * generated `RecordSchema.keySchema`, which uses the canonical `@atproto/syntax` TID validator for
 * `tid`.
 */
export function validateCreateRkey(
  operation: string,
  schema: l.RecordSchema,
  rkey: unknown,
): RecordKeyString | undefined {
  if (rkey === undefined) return undefined;
  const fixed = fixedRecordKey(schema);
  if (fixed !== undefined) {
    throw new InvalidInputError(
      `${operation}: \`rkey\` cannot be set for ${schema.$type}: its lexicon fixes the record key to "${fixed}" (lexicon key rule "${schema.key}"), so fixed-key records do not accept an \`rkey\` override. Omit \`rkey\` and the SDK writes this record at "${fixed}". Nothing was sent.`,
    );
  }
  const expectation = keyRuleExpectation(schema.key);
  if (typeof rkey !== "string") {
    throw new InvalidInputError(
      `${operation}: \`rkey\` must be a string key for ${schema.$type}, but received ${describeValue(rkey)}. The record uses lexicon key rule "${schema.key}", which expects ${expectation}. Nothing was sent.`,
    );
  }
  const result = schema.keySchema.safeValidate(rkey);
  if (result.success) return result.value as RecordKeyString;
  throw new InvalidInputError(
    `${operation}: \`rkey\` ${JSON.stringify(rkey)} is not valid for ${schema.$type} (lexicon key rule "${schema.key}"): expected ${expectation}. Nothing was sent.`,
    { cause: result.reason },
  );
}

function keyRuleExpectation(key: string): string {
  if (key === "tid") {
    return 'a valid TID: 13 characters from the base32-sortable alphabet 234567abcdefghijklmnopqrstuvwxyz whose first character is one of 234567abcdefghij (leading bit zero), for example "3k2a4b5c6d7ef"';
  }
  if (key === "any") {
    return 'a valid AT Protocol record key: 1 to 512 characters from a-z, A-Z, 0-9, ".", "_", "~", ":", or "-", and not "." or "..", for example "maearth-12345"';
  }
  if (key === "nsid") return 'a valid NSID, for example "com.example.record"';
  return `a key matching the lexicon's "${key}" record key rule`;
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
