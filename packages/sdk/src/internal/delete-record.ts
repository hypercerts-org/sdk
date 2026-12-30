import type { CidString, l, NsidString } from "@atproto/lex";
import type { SDKContext } from "../context.js";
import type { WriteOptions } from "../write-options.js";
import { type BuildContext, startCall } from "./build-context.js";
import { strictObject } from "./input.js";
import { type RecordTarget, recordTarget } from "./record-target.js";
import { parseOwnTargetUri } from "./record-update.js";
import { type SingletonTargets, singletonTargetSchema, singletonUri } from "./singleton.js";
import { submitDelete } from "./submit-writes.js";

/** Validated shape of a delete input after schema parsing: `cid`, when present, is a CID. */
export type ValidatedDeleteInput<TField extends string> = {
  [K in TField]: { uri: string; cid?: CidString | undefined };
};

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
  readonly collection: NsidString;
  /** Input property holding the {@link RecordTarget}. */
  readonly field: TField;
  /** Cached schema from {@link deleteInputSchema}. */
  readonly schema: l.Schema<ValidatedDeleteInput<TField>>;
  /** Optional guidance appended to the wrong-collection InvalidInputError message. */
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
 * A function that deletes the singleton `self` record of one collection from the repository
 * written to. The input is optional: it only carries the version guard.
 */
export type SingletonDeleter<TInput> = (
  context: SDKContext,
  input?: TInput,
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
  collection: NsidString,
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
  parseOwnTargetUri(build, `input.${spec.field}`, spec.collection, spec.collection, uri, {
    verb: "deletes",
    collectionHint: hint,
  });
  if (spec.beforeDelete !== undefined) {
    const decision = await spec.beforeDelete(build, { uri, cid: recordCid });
    if (decision === "absent") return;
  }
  await submitDelete(build, { uri, cid: recordCid });
}

/**
 * Builds a public delete function for the singleton record at `self` in one collection
 * (`deleteProfile`, `deleteOrganization`). The input is optional and holds only
 * `{ [field]: { cid } }`, which becomes `swapRecord`. The record's URI is always
 * `at://<written repo>/<collection>/self`, so there is nothing to check against another repository
 * or collection and nothing to read first.
 */
export function singletonDeleterOf<
  TInput extends { [K in TField]?: { cid: string } | undefined },
  TField extends keyof SingletonTargets & keyof TInput = keyof SingletonTargets & keyof TInput,
>(operation: string, collection: NsidString, field: TField): SingletonDeleter<TInput> {
  const schema: l.Schema<Pick<SingletonTargets, TField>> = strictObject({
    [field]: singletonTargetSchema,
  }) as never;
  // A default (not `input ?? {}`) so only an omitted input means "no guard": `null` stays an error.
  return async (context, input: unknown = {}, options) => {
    const { build, parsed } = startCall(context, operation, schema, input, options);
    await submitDelete(build, {
      uri: singletonUri(build, collection),
      cid: parsed[field]?.cid,
    });
  };
}
