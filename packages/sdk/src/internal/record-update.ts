import type { CidString, l, NsidString, RecordKeyString } from "@atproto/lex";
import type { SDKContext } from "../context.js";
import { RecordResolutionError, WriteRejectedError } from "../errors.js";
import type { WriteOptions } from "../write-options.js";
import {
  type BuildContext,
  createBuildContext,
  describeWrittenRepo,
  nothingWritten,
  parseInput,
  parseOwnRecordUri,
  prepareUpdated,
} from "./build-context.js";
import { describeError } from "./describe.js";
import { strictObject } from "./input.js";
import type { MediaEntry } from "./media.js";
import {
  assertHasPatchField,
  assertValidPatchPreview,
  FIRST_READ,
  type ParsedShortDescription,
  type PatchToResult,
  preparePatchWrites,
  type ReadStage,
} from "./patch.js";
import type { PreparedRecord } from "./prepare-record.js";
import { recordTarget } from "./record-target.js";
import { locateRead } from "./resolution.js";
import { readRecord, type StoredRecord, type StrongRef } from "./resolve-record-ref.js";
import { isInputObject, type ReferenceOf, type Slot } from "./slots.js";
import { type SubmitOptions, submitWrites } from "./submit-writes.js";

/** Validated target after schema parsing: `cid`, when present, is a CID. */
export interface ParsedRecordTarget {
  readonly uri: string;
  readonly cid?: CidString | undefined;
}

/**
 * Words the refusals of {@link parseOwnTargetUri} for an operation that does not change the record
 * but removes it.
 */
export interface OwnTargetWording {
  /** What the operation does to the record in "writes to X and <verb> only that repository's own...". Default: "changes". */
  readonly verb?: string;
  /** Said after a record of another lexicon was given, in place of the default advice. */
  readonly collectionHint?: string;
}

/**
 * Checks before any request that `uri` names a record of `collection` in the repository `build`
 * writes to, and returns its record key. `field` names the input field in the messages, for example
 * `input.collection`.
 */
export function parseOwnTargetUri(
  build: BuildContext,
  field: string,
  collection: NsidString,
  noun: string,
  uri: string,
  { verb = "changes", collectionHint }: OwnTargetWording = {},
): RecordKeyString {
  return parseOwnRecordUri(
    build,
    uri,
    collection,
    {
      collection:
        collectionHint === undefined
          ? `it must be of type ${collection}`
          : (actual) =>
              `${build.operation}: ${field}.uri points at a record of type ${actual}, but it must be of type ${collection}: ${uri}. ${collectionHint} Nothing was sent.`,
      repository: (did) =>
        `${build.operation}: ${field}.uri is in the repository of ${did}, but this operation writes to ${describeWrittenRepo(build)} and ${verb} only that repository's own ${noun} records: ${uri}. Pass the URI of one of them, or pass { repo: orgDid } in the options to write to an organization's repository. Nothing was sent.`,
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
 * A stored record that the operation refuses to change, because of what it is: a Collection that is
 * not a Project, for example. `found` says what the record is, completing "<field>.uri points at
 * ...", and `advice` what to do instead.
 *
 * It is a `TypeError` where the input chose the record (the first read). {@link readOwnRecord}
 * reports it as `InvalidSwap` on the read after the uploads, where the record is one that passed
 * the first read: another writer changed it, so the input is not at fault.
 */
export class StoredRecordRefusal extends TypeError {
  constructor(
    operation: string,
    field: string,
    readonly uri: string,
    readonly found: string,
    readonly advice: string,
  ) {
    super(`${operation}: ${field}.uri points at ${found}: ${uri}. ${advice}`);
  }
}

/**
 * Fails before writing when the caller passed an expected CID that does not match the stored
 * record's. Throws {@link WriteRejectedError} (`status: 400`, `code: "InvalidSwap"`,
 * `attempted: []`). `afterUploads` is true when the check runs on the read after the uploads, so
 * blobs may already be uploaded. `cidLabel` names the input the caller can leave out in the advice
 * to call again, for example `input.collection.cid`.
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
  throw new WriteRejectedError(
    `${build.operation}: the ${noun} ${uri} no longer has the version (CID ${expectedCid}) that was given (current CID is ${stored.ref.cid}), so ${nothingWritten(afterUploads)}. The SDK neither retries nor merges. Read the ${noun} afresh and call again with its current CID, or without ${cidLabel}.`,
    [],
    { status: 400, code: "InvalidSwap" },
  );
}

/**
 * How {@link readOwnRecord} words and orders its checks: `field` is the input field that holds the
 * target, for example `input.project`. `check` refuses a record by what it is (see
 * {@link StoredRecordRefusal}). `stage` defaults to the first read.
 */
export interface OwnRecordRead<S extends l.RecordSchema> {
  readonly field: string;
  readonly check?: ((current: l.InferOutput<S>, uri: string) => void) | undefined;
  readonly stage?: ReadStage | undefined;
}

/**
 * Reads an existing own record, enforces `target.cid`, then validates it against `schema` and
 * `check`. A record the `check` refuses is a `TypeError` on the first read. On the re-read it is
 * `InvalidSwap`, like a changed `cid`: the first read accepted the record, so another writer
 * changed it meanwhile.
 */
export async function readOwnRecord<S extends l.RecordSchema>(
  build: BuildContext,
  schema: S,
  noun: string,
  target: ParsedRecordTarget,
  { field, check, stage = FIRST_READ }: OwnRecordRead<S>,
): Promise<{ readonly stored: StoredRecord; readonly current: l.InferOutput<S> }> {
  const stored = await readRecord(build.context, target.uri, build.operation).catch(
    (error: unknown) => {
      // Only the first read can blame the input: the re-read found the record on the first one, so
      // the URI was right, and a failure there is a change made while the call ran.
      throw stage.reread ? error : locateRead(error, `${field}.uri`);
    },
  );
  // The pinned CID comes first: a record another writer changed into something this operation
  // refuses (for example a Project that became a favorites Collection) is a conflict the caller
  // handles as `InvalidSwap`, not a type error about the new version.
  assertExpectedRecordCid(
    build,
    noun,
    stored.ref.uri,
    stored,
    target.cid,
    stage.afterUploads,
    `${field}.cid`,
  );
  const current = validateStoredRecord(
    build,
    schema,
    noun,
    stored,
    stage.reread && check !== undefined ? changedDuringCall(build, noun, check, stage) : check,
  );
  return { stored, current };
}

// The `check` for the re-read: a refusal means the record changed since the first read accepted it.
function changedDuringCall<S extends l.RecordSchema>(
  build: BuildContext,
  noun: string,
  check: (current: l.InferOutput<S>, uri: string) => void,
  stage: ReadStage,
): (current: l.InferOutput<S>, uri: string) => void {
  return (current, uri) => {
    try {
      check(current, uri);
    } catch (error) {
      if (!(error instanceof StoredRecordRefusal)) throw error;
      throw new WriteRejectedError(
        `${build.operation}: the ${noun} ${uri} changed while this call was running and is now ${error.found}, so ${nothingWritten(stage.afterUploads)}. The SDK neither retries nor merges. Read the ${noun} afresh and call again.`,
        [],
        { status: 400, code: "InvalidSwap" },
        { cause: error },
      );
    }
  };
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
  throw new WriteRejectedError(
    `${build.operation}: the shortDescription of the ${noun} ${uri} changed while this call was running, so input.shortDescriptionFacets no longer points into it, and ${nothingWritten(build.uploads.size > 0)}. Read the ${noun} afresh and call again with facets for its current shortDescription, or pass shortDescription together with the facets.`,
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
  /** Patch fields the record requires: `null` cannot clear them. */
  readonly required: readonly (keyof TParsed & string)[];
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
  /** Fields the record requires, which only a value can change: `null` is refused with advice. */
  readonly required?: readonly (keyof TFields & string)[] | undefined;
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
    required: config.required ?? [],
    checkStored: config.checkStored,
    beforeParse: config.beforeParse,
  };
}

// `null` clears an optional field, but a required one has to keep a value. Said here, because the
// input schema would only report a string expected where `null` was given.
function assertRequiredNotNull(
  build: BuildContext,
  input: unknown,
  required: readonly string[],
): void {
  if (!isInputObject(input)) return;
  for (const field of required) {
    if ((input as Record<string, unknown>)[field] === null) {
      throw new TypeError(
        `${build.operation}: input.${field} cannot be null: it is required on the record. Omit it to keep the current value.`,
      );
    }
  }
}

/**
 * Full lifecycle for a partial update of an existing record by `{ uri, cid? }`, which fails if the
 * record changed since it was read: auth & input check → own-URI check → patch-field check →
 * offline plan → read/check CID → preview validation → supporting slots → media uploads →
 * `readHead` / re-read → check of the references taken from the first read → atomic write.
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
    readonly guardBatch?: boolean | undefined;
    readonly extraBlobs?: boolean | undefined;
    readonly uploadExtra?: (() => Promise<TExtra>) | undefined;
    /**
     * The references the stored record already holds for some of `slots`, as `current` has them:
     * those slots are not read again, and the stored reference is used. The write is guarded by the
     * second read, so after it the same function is applied to the record read then, and the call
     * fails with `InvalidSwap` if a reference is not the same.
     */
    readonly knownRefs?:
      | ((current: l.InferOutput<TSchema>) => ReadonlyMap<Slot, StrongRef>)
      | undefined;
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
  assertRequiredNotNull(build, input, spec.required);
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
  const { knownRefs } = planned;
  const { initial, state, media, extra, created, refOf, head } = await preparePatchWrites({
    build,
    slots: planned.slots,
    media: planned.media,
    guardBatch: planned.guardBatch,
    extraBlobs: planned.extraBlobs,
    uploadExtra: planned.uploadExtra,
    read: (stage) =>
      readOwnRecord(build, spec.schema, spec.noun, target, {
        field: `input.${spec.targetField}`,
        check: spec.checkStored,
        stage,
      }),
    validatePreview,
    knownRefs: knownRefs && {
      noun: spec.noun,
      uri: target.uri,
      of: (first) => knownRefs(first.current),
    },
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
