import type { CidString, l, NsidString, RecordKeyString } from "@atproto/lex";
import type { SDKContext } from "../context.js";
import { RecordResolutionError, WriteRejectedError } from "../errors.js";
import type { WriteOptions } from "../write-options.js";
import {
  type BuildContext,
  createBuildContext,
  describeWrittenRepo,
  parseInput,
  parseOwnRecordUri,
  prepareUpdated,
} from "./build-context.js";
import { recordTarget } from "./delete-record.js";
import { describeError } from "./describe.js";
import { strictObject } from "./input.js";
import type { MediaEntry } from "./media.js";
import {
  assertHasPatchField,
  assertValidPatchPreview,
  type PatchToResult,
  preparePatchWrites,
} from "./patch.js";
import type { PreparedRecord } from "./prepare-record.js";
import { readRecord, type StoredRecord } from "./resolve-record-ref.js";
import type { ReferenceOf, Slot } from "./slots.js";
import { type SubmitOptions, submitWrites } from "./submit-writes.js";

/**
 * The record an update operation modifies: `{ uri, cid? }`.
 *
 * @remarks
 * Pass `{ uri: created.uri, cid: created.cid }` rather than a full create result object, which
 * carries extra fields the strict input check rejects. When `cid` is given, the SDK verifies the
 * stored record still has that CID before uploading blobs and again before writing, failing with
 * {@link WriteRejectedError} (`code: "InvalidSwap"`) if it changed. A change that lands during the
 * uploads is therefore found after the blobs are uploaded; uploaded blobs are not rolled back (see
 * {@link uploadBlob}). A stale `cid` fails the same way on every call: pass the record's current
 * CID, or leave `cid` out.
 */
export interface RecordTarget {
  /**
   * The URI of the record to update (`at://<did>/<collection>/<rkey>`), in the repository written
   * to (the signed-in account's own repository, or `{ repo }` for an organization).
   */
  uri: string;
  /**
   * The CID the record must still have for the change to apply. When given, a mismatch fails with
   * {@link WriteRejectedError} (`code: "InvalidSwap"`) and nothing is written. Absent: the SDK
   * reads the current version and guards the write against concurrent changes since that read.
   * Calling again with a `cid` that is already stale fails again; use the current CID or none.
   */
  cid?: string | undefined;
}

/** Validated target after schema parsing: `cid`, when present, is a CID. */
export interface ParsedRecordTarget {
  readonly uri: string;
  readonly cid?: CidString | undefined;
}

/**
 * Checks before any request that `uri` names a record of `collection` in the repository `build`
 * writes to, and returns its record key. `field` names the input field in the messages.
 */
export function parseOwnTargetUri(
  build: BuildContext,
  field: string,
  collection: NsidString,
  noun: string,
  uri: string,
): RecordKeyString {
  return parseOwnRecordUri(
    build,
    uri,
    collection,
    {
      collection: `it must be of type ${collection}`,
      repository: (did) =>
        `${build.operation}: ${field}.uri is in the repository of ${did}, but this operation writes to ${describeWrittenRepo(build)} and changes only that repository's own ${noun}s: ${uri}.`,
    },
    `${field}.uri`,
  ).rkey;
}

/**
 * Validates a stored record against `schema` and runs an optional operation-specific check (for
 * example verifying a Project's `type === "project"`). Throws {@link RecordResolutionError}
 * (`reason: "invalid"`) when malformed.
 */
export function validateStoredRecord<S extends l.RecordSchema>(
  build: BuildContext,
  schema: S,
  noun: string,
  stored: StoredRecord,
  check?: (current: l.InferOutput<S>, uri: string) => void,
): l.InferOutput<S> {
  const { uri } = stored.ref;
  const current = schema.safeValidate(stored.value);
  if (!current.success) {
    throw new RecordResolutionError(
      `${build.operation}: the ${noun} ${uri} is not a valid ${schema.$type} record (${describeError(current.reason)}), so the SDK does not change it. No record was written.`,
      { target: uri, reason: "invalid" },
      { cause: current.reason },
    );
  }
  const value = current.value as l.InferOutput<S>;
  check?.(value, uri);
  return value;
}

/**
 * Fails before writing when the caller passed an expected CID that does not match the stored
 * record's. Throws {@link WriteRejectedError} (`status: 400`, `code: "InvalidSwap"`,
 * `attempted: []`). `afterUploads` is true when the check runs on the read after the uploads, so
 * blobs may already be uploaded. `cidLabel` names the input the caller can leave out in the advice
 * to call again, for example `input.profile`.
 */
export function assertExpectedRecordCid(
  build: BuildContext,
  noun: string,
  uri: string,
  stored: StoredRecord,
  expectedCid: CidString | undefined,
  afterUploads = false,
  cidLabel = "a CID",
): void {
  if (expectedCid === undefined || stored.ref.cid === expectedCid) return;
  const outcome = afterUploads
    ? "so nothing was written (blobs uploaded earlier in this call are not rolled back)."
    : "so nothing was written.";
  throw new WriteRejectedError(
    `${build.operation}: the ${noun} ${uri} no longer has the version (CID ${expectedCid}) that was given (current CID is ${stored.ref.cid}), ${outcome} The SDK neither retries nor merges. Read the ${noun} afresh and call again with its current CID, or without ${cidLabel}.`,
    [],
    { status: 400, code: "InvalidSwap" },
  );
}

/** Reads an existing own record, enforces `target.cid`, then validates it against `schema` + `check`. */
export async function readOwnRecord<S extends l.RecordSchema>(
  build: BuildContext,
  schema: S,
  noun: string,
  target: ParsedRecordTarget,
  check?: (current: l.InferOutput<S>, uri: string) => void,
  afterUploads = false,
): Promise<{ readonly stored: StoredRecord; readonly current: l.InferOutput<S> }> {
  const stored = await readRecord(build.context, target.uri, build.operation);
  // The pinned CID comes first: a record another writer changed into something this operation
  // refuses (for example a Project that became a favorites Collection) is a conflict the caller
  // handles as `InvalidSwap`, not a type error about the new version.
  assertExpectedRecordCid(build, noun, stored.ref.uri, stored, target.cid, afterUploads);
  const current = validateStoredRecord(build, schema, noun, stored, check);
  return { stored, current };
}

/**
 * What an update writes with the updated record, and how its repeat is advised.
 * `retrySafe` and `retrySafeReason` change only the advice in the unknown-outcome message: an
 * operation whose repeat is safe says so, so the message does not warn that a second call would
 * apply the change again.
 */
export interface RecordUpdateOptions
  extends Pick<SubmitOptions, "swapCommit" | "retrySafe" | "retrySafeReason"> {
  /** Records created in the same request, written before the update. */
  readonly creates?: readonly PreparedRecord[];
}

/** Validates and prepares an updated record under its existing `rkey`, then submits it. */
export async function submitRecordUpdate<S extends l.RecordSchema>(
  build: BuildContext,
  schema: S,
  noun: string,
  nextRecord: Omit<l.InferInput<S>, "$type">,
  rkey: RecordKeyString,
  swapRecord: CidString,
  { creates = [], ...submitOptions }: RecordUpdateOptions = {},
): Promise<PreparedRecord> {
  const updated = await prepareUpdated(build, noun, schema, nextRecord, rkey);
  await submitWrites(build, creates, {
    updates: [{ record: updated, swapRecord, noun }],
    ...submitOptions,
  });
  return updated;
}

interface StoredShortDescription<TFacets extends readonly unknown[]> {
  readonly shortDescription?: string | undefined;
  readonly shortDescriptionFacets?: TFacets | undefined;
}

interface ParsedShortDescription {
  readonly shortDescription?: string | null | undefined;
  readonly shortDescriptionFacets?: readonly unknown[] | null | undefined;
}

/**
 * Resolves `shortDescription` and `shortDescriptionFacets` for a partial record patch:
 * - Drops stale facets automatically when `shortDescription` changes or is cleared (`null`) and
 *   no replacement facets are given.
 * - Preserves existing facets when `shortDescription` is omitted or unchanged.
 * - Throws `TypeError` when non-empty facets are given but the record would have no `shortDescription`.
 */
export function resolveShortDescription<TFacets extends readonly unknown[]>(
  operation: string,
  noun: string,
  current: StoredShortDescription<TFacets>,
  parsed: ParsedShortDescription,
): {
  readonly shortDescription: string | undefined;
  readonly shortDescriptionFacets: TFacets | undefined;
} {
  const shortDescription =
    parsed.shortDescription === undefined
      ? current.shortDescription
      : (parsed.shortDescription ?? undefined);
  const shortDescriptionFacets = patchedFacets(current, parsed, shortDescription);
  if (shortDescriptionFacets?.length && shortDescription === undefined) {
    throw new TypeError(
      `${operation}: input.shortDescriptionFacets is given, but the ${noun} would have no shortDescription for the facets to point into. Pass shortDescription too, or leave the facets out. Nothing was written.`,
    );
  }
  return { shortDescription, shortDescriptionFacets };
}

// Facets index into `shortDescription`, so they survive only when neither changed: given facets
// are taken as they are, and any change to or removal of the summary drops the stored ones.
function patchedFacets<TFacets extends readonly unknown[]>(
  current: StoredShortDescription<TFacets>,
  parsed: ParsedShortDescription,
  shortDescription: string | undefined,
): TFacets | undefined {
  if (parsed.shortDescriptionFacets !== undefined) {
    return (parsed.shortDescriptionFacets ?? undefined) as TFacets | undefined;
  }
  if (parsed.shortDescription === null || shortDescription !== current.shortDescription) {
    return undefined;
  }
  return current.shortDescriptionFacets;
}

/**
 * Fails when a patch gives `shortDescriptionFacets` without `shortDescription` and the stored
 * `shortDescription` changed between the read before the uploads (`initial`) and the read after
 * them (`current`): the facets were written for the first text, and their byte offsets may not fit
 * the new one. Throws {@link WriteRejectedError} (`code: "InvalidSwap"`, `attempted: []`), the same
 * conflict a pinned `cid` reports when the record changed.
 */
export function assertFacetsStillFit(
  build: BuildContext,
  noun: string,
  uri: string,
  parsed: ParsedShortDescription,
  initial: unknown,
  current: unknown,
): void {
  if (parsed.shortDescription !== undefined || !parsed.shortDescriptionFacets?.length) return;
  if (storedSummary(initial) === storedSummary(current)) return;
  const outcome =
    build.uploads.size > 0
      ? "Nothing was written (blobs uploaded earlier in this call are not rolled back)."
      : "Nothing was written.";
  throw new WriteRejectedError(
    `${build.operation}: the shortDescription of the ${noun} ${uri} changed while this call was running, so input.shortDescriptionFacets no longer points into it. ${outcome} Read the ${noun} afresh and call again with facets for its current shortDescription, or pass shortDescription together with the facets.`,
    [],
    { status: 400, code: "InvalidSwap" },
  );
}

// The `shortDescription` of a stored record that passed its schema, whatever the record type.
function storedSummary(record: unknown): string | undefined {
  const { shortDescription } = record as { readonly shortDescription?: unknown };
  return typeof shortDescription === "string" ? shortDescription : undefined;
}

/** Static specification of a targeted record-update operation. */
export interface RecordPatchSpec<
  TSchema extends l.RecordSchema,
  TField extends string,
  TParsed extends Record<TField, ParsedRecordTarget>,
> {
  readonly operation: string;
  readonly schema: TSchema;
  readonly noun: string;
  readonly targetField: TField;
  readonly inputSchema: l.Schema<TParsed>;
  readonly patchFields: readonly (keyof TParsed & string)[];
  readonly checkStored?: ((current: l.InferOutput<TSchema>, uri: string) => void) | undefined;
  readonly beforeParse?: ((build: BuildContext, input: unknown) => void) | undefined;
}

/** Builds a {@link RecordPatchSpec} from its target field and patchable field validators. */
export function createRecordPatchSpec<
  TSchema extends l.RecordSchema,
  const TField extends string,
  const TFields extends Record<string, l.Validator>,
>(config: {
  readonly operation: string;
  readonly schema: TSchema;
  readonly noun: string;
  readonly targetField: TField;
  readonly fields: TFields;
  readonly checkStored?: ((current: l.InferOutput<TSchema>, uri: string) => void) | undefined;
  readonly beforeParse?: ((build: BuildContext, input: unknown) => void) | undefined;
}): RecordPatchSpec<
  TSchema,
  TField,
  Record<TField, ParsedRecordTarget> & { [K in keyof TFields]: l.InferOutput<TFields[K]> }
> {
  type Parsed = Record<TField, ParsedRecordTarget> & {
    [K in keyof TFields]: l.InferOutput<TFields[K]>;
  };
  const shape = { [config.targetField]: recordTarget, ...config.fields };
  return {
    operation: config.operation,
    schema: config.schema,
    noun: config.noun,
    targetField: config.targetField,
    inputSchema: strictObject(shape) as unknown as l.Schema<Parsed>,
    patchFields: Object.keys(config.fields) as (keyof Parsed & string)[],
    checkStored: config.checkStored,
    beforeParse: config.beforeParse,
  };
}

/**
 * Full lifecycle for a partial update of an existing record by `{ uri, cid? }`, which fails if the
 * record changed since it was read: auth & input check → own-URI check → patch-field check →
 * offline plan → read/check CID → preview validation → supporting slots → media uploads →
 * `readHead` / re-read → atomic write.
 */
export async function runRecordPatch<
  TSchema extends l.RecordSchema,
  TField extends string,
  TParsed extends Record<TField, ParsedRecordTarget>,
  TMedia extends Readonly<Record<string, MediaEntry>>,
  TResult,
  TExtra = undefined,
>(
  context: SDKContext,
  spec: RecordPatchSpec<TSchema, TField, TParsed>,
  input: unknown,
  writeOptions: WriteOptions | undefined,
  plan: (
    build: BuildContext,
    parsed: TParsed,
  ) => {
    readonly slots: readonly Slot[];
    readonly media: TMedia;
    readonly extraBlobs?: boolean | undefined;
    readonly uploadExtra?: (() => Promise<TExtra>) | undefined;
    readonly buildRecord: (
      current: l.InferOutput<TSchema>,
      media: { [K in keyof TMedia]: unknown },
      extra: TExtra | undefined,
      refOf: ReferenceOf | undefined,
      skipSlots: boolean,
    ) => Omit<l.InferInput<TSchema>, "$type">;
    readonly toResult: PatchToResult<TResult>;
  },
): Promise<TResult> {
  const build = createBuildContext(context, spec.operation, writeOptions);
  spec.beforeParse?.(build, input);
  const parsed = parseInput(build, "input", spec.inputSchema, input);
  const target = parsed[spec.targetField];
  const rkey = parseOwnTargetUri(
    build,
    `input.${spec.targetField}`,
    spec.schema.$type,
    spec.noun,
    target.uri,
  );
  assertHasPatchField(build, parsed, spec.patchFields);
  const planned = plan(build, parsed);

  const validatePreview = (initial: { readonly current: l.InferOutput<TSchema> }) =>
    assertValidPatchPreview(
      build,
      spec.schema,
      spec.noun,
      planned.buildRecord(
        initial.current,
        {} as { [K in keyof TMedia]: unknown },
        undefined,
        undefined,
        true,
      ),
    );
  const { initial, state, media, extra, created, refOf, head } = await preparePatchWrites({
    build,
    slots: planned.slots,
    media: planned.media,
    extraBlobs: planned.extraBlobs,
    uploadExtra: planned.uploadExtra,
    read: ({ afterUploads }) =>
      readOwnRecord(build, spec.schema, spec.noun, target, spec.checkStored, afterUploads),
    validatePreview,
  });

  assertFacetsStillFit(build, spec.noun, target.uri, parsed, initial.current, state.current);
  const nextRecord = planned.buildRecord(state.current, media, extra, refOf, false);
  const updated = await submitRecordUpdate(
    build,
    spec.schema,
    spec.noun,
    nextRecord,
    rkey,
    state.stored.ref.cid,
    { creates: [...created.values()], swapCommit: head },
  );
  return planned.toResult(updated.ref, created, refOf);
}
