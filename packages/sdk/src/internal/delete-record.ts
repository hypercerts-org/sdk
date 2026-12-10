import { type CidString, l } from "@atproto/lex";
import type { SDKContext } from "../context.js";
import type { WriteOptions } from "../write-options.js";
import {
  type BuildContext,
  describeWrittenRepo,
  parseOwnRecordUri,
  startCall,
} from "./build-context.js";
import { cidString, strictObject } from "./input.js";
import { tryParseRecordUri } from "./resolve-record-ref.js";
import { submitDelete } from "./submit-writes.js";

/**
 * The record an operation targets, as `{ uri, cid? }`: the `activity`, `project`, `attachment`,
 * `collection` or `award` field of the input of every update, add, remove and delete operation.
 *
 * @remarks
 * Take `uri` and `cid` from the result of the create function; do not pass the whole result, which
 * is rejected with `TypeError` when it has fields besides `uri` and `cid`, as most create results
 * do.
 *
 * `cid` is a guard, and its absence means something different for each kind of operation:
 *
 * - Delete operations delete whatever version the record has.
 * - Update, add and remove operations build the new record from the latest read of the stored
 *   record, and fail if it changed since that read.
 *
 * With a `cid`, an operation that changes the record fails unless the stored record still has it,
 * before uploading blobs and again before writing, so a change that lands during the uploads is
 * found after the blobs are uploaded and they are not rolled back (see {@link uploadBlob}). A stale
 * `cid` fails the same way on every call: pass the record's current CID, or leave `cid` out.
 */
export interface RecordTarget {
  /**
   * The URI of the record (`at://<did>/<collection>/<rkey>`), in the repository written to (the
   * signed-in account's own repository, or `{ repo }` for an organization).
   */
  uri: string;
  /**
   * The CID the record must still have, as returned with its URI. A mismatch fails with
   * {@link WriteRejectedError} (`code: "InvalidSwap"`) and nothing is written or deleted. Absent: a
   * delete removes the record whatever its version, and an operation that changes it guards the
   * write against changes since its own read. A string that is not a CID is rejected.
   */
  cid?: string | undefined;
}

/** Validated shape of a delete input after schema parsing: `cid`, when present, is a CID. */
export type ValidatedDeleteInput<TField extends string> = {
  [K in TField]: { uri: string; cid?: CidString | undefined };
};

/** Strict validator for a full record AT-URI (`at://<did>/<collection>/<rkey>`). */
export const recordUri = l.custom<string>(
  (value): value is string => typeof value === "string" && tryParseRecordUri(value) !== undefined,
  "must be a full record URI, at://<did>/<collection>/<rkey>, with a DID (not a handle) as the authority; a bare DID or a URI without a collection and record key is not accepted",
);

const cid = l.optional(cidString);

/** Strict validator for a record target `{ uri, cid? }` used by delete and update operations. */
export const recordTarget = strictObject({ uri: recordUri, cid });

/** Builds the strict input validator `{ [field]: { uri, cid? } }` for a delete operation. */
export function deleteInputSchema<TField extends string>(
  field: TField,
): l.Schema<ValidatedDeleteInput<TField>> {
  return strictObject({ [field]: recordTarget }) as never;
}

/** Configuration for `deleteOwnRecord`. */
export interface DeleteSpec<TField extends string> {
  /** Public operation name for error messages (for example `"deleteActivity"`). */
  readonly operation: string;
  /** Lexicon NSID of the only collection this operation may delete from. */
  readonly collection: string;
  /** Input property holding the {@link RecordTarget}. */
  readonly field: TField;
  /** Cached schema from {@link deleteInputSchema}. */
  readonly schema: l.Schema<ValidatedDeleteInput<TField>>;
  /** Optional guidance appended to the wrong-collection TypeError message. */
  readonly collectionHint?: string | undefined;
  /**
   * Optional pre-delete hook run after URI/repo validation (for example checking a Collection's
   * `type`). Return `"absent"` to treat an already-missing record as an idempotent no-op.
   */
  readonly beforeDelete?:
    | ((
        build: BuildContext,
        target: { uri: string; cid?: CidString | undefined },
      ) => Promise<"delete" | "absent">)
    | undefined;
}

/** A function that deletes one record from the repository written to. */
export type RecordDeleter<TInput> = (
  context: SDKContext,
  input: TInput,
  options?: WriteOptions,
) => Promise<void>;

/**
 * Builds a public delete function for one collection (`operation`, `collection`, `field`),
 * validating the input, checking collection and repository ownership before sending anything,
 * running any `beforeDelete` check, and calling `submitDelete`.
 */
export function deleterOf<
  TInput extends { [K in TField]: RecordTarget },
  TField extends keyof TInput & string = keyof TInput & string,
>(
  operation: string,
  collection: string,
  field: TField,
  extra?: {
    readonly collectionHint?: string | undefined;
    readonly beforeDelete?: DeleteSpec<TField>["beforeDelete"];
  },
): RecordDeleter<TInput> {
  const spec: DeleteSpec<TField> = {
    operation,
    collection,
    field,
    schema: deleteInputSchema(field),
    collectionHint: extra?.collectionHint,
    beforeDelete: extra?.beforeDelete,
  };
  return (context, input, options) => deleteOwnRecord(context, spec, input, options);
}

/**
 * Deletes one record from the repository written to (the signed-in account's own repository, or
 * `{ repo }` through CGS), refusing URIs of another collection or another repository before any
 * request is sent.
 */
async function deleteOwnRecord<TField extends string>(
  context: SDKContext,
  spec: DeleteSpec<TField>,
  input: unknown,
  options?: WriteOptions,
): Promise<void> {
  const { build, parsed } = startCall(context, spec.operation, spec.schema, input, options);
  const { uri, cid: recordCid } = parsed[spec.field];
  const hint = spec.collectionHint ?? `Pass the URI of the ${spec.collection} record to delete.`;
  parseOwnRecordUri(build, uri, spec.collection, {
    collection: (actual) =>
      `${build.operation}: ${uri} is a ${actual} record, not a ${spec.collection} record. ${hint} Nothing was sent.`,
    repository: (did) =>
      `${build.operation}: ${uri} is in the repository of ${did}, not of ${describeWrittenRepo(build)}. Only records in the repository written to can be deleted. Nothing was sent.`,
  });
  if (spec.beforeDelete !== undefined) {
    const decision = await spec.beforeDelete(build, { uri, cid: recordCid });
    if (decision === "absent") return;
  }
  await submitDelete(build, { uri, cid: recordCid });
}
