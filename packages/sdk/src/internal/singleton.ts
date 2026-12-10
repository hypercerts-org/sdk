import { type CidString, l, type NsidString, type RecordKeyString } from "@atproto/lex";
import type { SDKContext } from "../context.js";
import { RecordAlreadyExistsError, RecordResolutionError, WriteRejectedError } from "../errors.js";
import type { WriteOptions } from "../write-options.js";
import { type BuildContext, startCall } from "./build-context.js";
import { describeError, isRecordNotFound } from "./describe.js";
import { cidString, strictObject } from "./input.js";
import type { MediaEntry } from "./media.js";
import { preparePatchWrites } from "./patch.js";
import { type PreparedRecord, prepareUpdate } from "./prepare-record.js";
import { resolutionFailure } from "./resolution.js";
import { readRecord, type StoredRecord, type StrongRef } from "./resolve-record-ref.js";
import type { ReferenceOf, Slot } from "./slots.js";
import { submitCreateOnly, submitWrites } from "./submit-writes.js";

/** The fixed record key of singleton account records (`profile` and `organization`). */
export const SELF = "self" as RecordKeyString;

/**
 * Validator for the optional target of a singleton upsert, `{ cid }`: the version the stored record
 * must have. Strict, so a stray field or a `cid` that is not a CID string is a `TypeError`.
 */
export const singletonTargetSchema = l.optional(strictObject({ cid: cidString }));

/** Builds `at://<written repo did>/<collection>/self`. */
export const singletonUri = (build: BuildContext, collection: NsidString) =>
  `at://${build.did}/${collection}/${SELF}`;

/**
 * Reads `at://<written repo did>/<collection>/self`, returning `undefined` only when the PDS
 * confirms no record exists (`RecordNotFound`). Any other read failure throws
 * {@link RecordResolutionError} so an unreachable PDS is never mistaken for an absent record.
 * `afterUploads` says the operation's blobs are already uploaded, so the error does not claim
 * otherwise.
 */
export async function readOptionalSingleton(
  build: BuildContext,
  collection: NsidString,
  afterUploads = false,
): Promise<StoredRecord | undefined> {
  const uri = singletonUri(build, collection);
  try {
    return await readRecord(build.context, uri, build.operation);
  } catch (error) {
    // `readRecord` keeps the client's error as the cause of its own.
    const cause = error instanceof Error ? error.cause : undefined;
    if (isRecordNotFound(cause)) return undefined;
    const detail = describeError(cause ?? error).replace(`${build.operation}: `, "");
    throw resolutionFailure(
      `${build.operation}: cannot check whether ${uri} exists (${detail}), so nothing was ${afterUploads ? "written (the blobs it uploaded are not referenced by any record)" : "uploaded or written"}.`,
      error,
      uri,
    );
  }
}

/**
 * Reads the singleton record at `self` (if any), validates it against `schema` when present, and
 * enforces the target `cid` the caller gave in `field` (a CID requires an exact match, so an absent
 * record fails too; `undefined` skips the pre-check).
 */
export async function readAndCheckSingleton<S extends l.RecordSchema>(
  build: BuildContext,
  schema: S,
  noun: string,
  target: SingletonTarget,
  afterUploads = false,
): Promise<{
  readonly uri: string;
  readonly stored: StoredRecord | undefined;
  readonly current: l.InferOutput<S> | undefined;
}> {
  const uri = singletonUri(build, schema.$type);
  const stored = await readOptionalSingleton(build, schema.$type, afterUploads);
  let current: l.InferOutput<S> | undefined;
  if (stored !== undefined) {
    const validated = schema.safeValidate(stored.value);
    if (!validated.success) {
      throw new RecordResolutionError(
        `${build.operation}: the ${noun} ${uri} is not a valid ${schema.$type} record (${describeError(validated.reason)}), so the SDK does not change it. No record was written.`,
        { target: uri, reason: "invalid" },
        { cause: validated.reason },
      );
    }
    current = validated.value as l.InferOutput<S>;
  }
  assertExpectedSingletonCid(build, noun, uri, stored, target);
  return { uri, stored, current };
}

/**
 * The target `cid` a singleton upsert was given, with the input field that held it (`"profile"` or
 * `"organization"`, for messages). `cid` is `undefined` when the caller gave no target.
 */
export interface SingletonTarget {
  readonly field: string;
  readonly cid: CidString | undefined;
}

/**
 * Enforces the target `cid` against the read singleton state before writing: the stored record must
 * exist and have exactly that CID. The upserts read twice, before and after their uploads, so this
 * can fail after blobs were uploaded. Throws {@link WriteRejectedError} (`status: 400`,
 * `code: "InvalidSwap"`, `attempted: []`), also for a record that does not exist.
 */
export function assertExpectedSingletonCid(
  build: BuildContext,
  noun: string,
  uri: string,
  stored: StoredRecord | undefined,
  { field, cid }: SingletonTarget,
): void {
  if (cid === undefined || stored?.ref.cid === cid) return;
  const reason =
    stored === undefined
      ? `does not exist, but input.${field}.cid was ${cid}`
      : `no longer has the version (CID ${cid}) that was given (current CID is ${stored.ref.cid})`;
  const advice =
    stored === undefined
      ? `Leave out input.${field} to create it`
      : `Read the ${noun} afresh and call again with its current CID, or without input.${field}`;
  throw new WriteRejectedError(
    `${build.operation}: the ${noun} ${uri} ${reason}, so nothing was written. The SDK neither retries nor merges. ${advice}.`,
    [],
    { status: 400, code: "InvalidSwap" },
  );
}

/** Ensures at least one patchable field in `fields` is defined on `parsed`, else throws `TypeError`. */
export function assertHasPatchField<T extends object>(
  build: BuildContext,
  parsed: T,
  fields: readonly (keyof T & string)[],
): void {
  if (fields.some((field) => parsed[field] !== undefined)) return;
  throw new TypeError(
    `${build.operation}: input must set at least one field to update (${fields.join(", ")}). Nothing was sent.`,
  );
}

/**
 * Validates `preview` against `schema` before network work (blob uploads or slot preparation),
 * throwing `TypeError` if any scalar/inline field violates the lexicon.
 */
export function assertValidPatchPreview<S extends l.RecordSchema>(
  build: BuildContext,
  schema: S,
  noun: string,
  preview: Omit<l.InferInput<S>, "$type">,
): void {
  const checked = schema.safeValidate(schema.build(preview));
  if (checked.success) return;
  throw new TypeError(
    `${build.operation}: the updated ${noun} is not a valid ${schema.$type} record: ${describeError(checked.reason)}. No record was written.`,
    { cause: checked.reason },
  );
}

/**
 * Prepares a singleton `self` record and writes it atomically:
 * - When `stored` exists: replaces it via `putRecord` + `swapRecord` (or `applyWrites` + `swapCommit`
 *   when `creates` is non-empty).
 * - When `stored` is absent and `creates` is non-empty: creates supporting records and the
 *   singleton together via `applyWrites` + `swapCommit`.
 * - When `stored` is absent and `creates` is empty: creates the singleton via `submitCreateOnly`
 *   (`putRecord` with `swapRecord: null` on PDS, or `createRecord` on CGS). If a concurrent writer
 *   raced to create it first, converts `RecordAlreadyExistsError` into a retryable
 *   {@link WriteRejectedError} (`code: "InvalidSwap"`).
 */
export async function submitSingletonWrite<S extends l.RecordSchema>(
  build: BuildContext,
  schema: S,
  noun: string,
  record: Omit<l.InferInput<S>, "$type">,
  stored: StoredRecord | undefined,
  creates: readonly PreparedRecord[] = [],
  swapCommit?: CidString | undefined,
): Promise<PreparedRecord> {
  let prepared: PreparedRecord;
  try {
    prepared = await prepareUpdate(build.did, schema, record, SELF);
  } catch (error) {
    throw new TypeError(
      `${build.operation}: the updated ${noun} is not a valid ${schema.$type} record: ${describeError(error)}. No record was written.`,
      { cause: error },
    );
  }

  if (stored !== undefined) {
    await submitWrites(build, creates, {
      updates: [{ record: prepared, swapRecord: stored.ref.cid, noun }],
      swapCommit,
    });
    return prepared;
  }

  if (creates.length > 0) {
    await submitWrites(build, [...creates, prepared], { swapCommit });
    return prepared;
  }

  try {
    await submitCreateOnly(build, prepared, { retrySafe: false });
    return prepared;
  } catch (error) {
    if (error instanceof RecordAlreadyExistsError) {
      throw new WriteRejectedError(
        `${build.operation}: the ${noun} ${prepared.ref.uri} was created concurrently since it was read, so nothing was written. The SDK neither retries nor merges. Read the ${noun} afresh and call again.`,
        error.attempted,
        { status: error.status, code: "InvalidSwap" },
        { cause: error.cause },
      );
    }
    throw error;
  }
}

/** The optional target of each singleton upsert, by input field: the version the record must have. */
export interface SingletonTargets {
  readonly profile?: { readonly cid: CidString } | undefined;
  readonly organization?: { readonly cid: CidString } | undefined;
}

/** Static specification of a singleton `self` patch operation. */
export interface SingletonPatchSpec<
  TSchema extends l.RecordSchema,
  TParsed extends SingletonTargets,
> {
  readonly operation: string;
  readonly schema: TSchema;
  readonly noun: string;
  /** The input field that holds the optional target `{ cid }`. */
  readonly targetField: keyof SingletonTargets;
  readonly inputSchema: l.Schema<TParsed>;
  readonly patchFields: readonly (keyof TParsed & string)[];
}

/**
 * Full lifecycle for a singleton `self` partial upsert (`updateProfile`, `updateOrganization`):
 * auth & input check → patch-field check → offline plan → read/check CID → preview validation →
 * supporting slots → media uploads → `readHead` / re-read → atomic write.
 *
 * The result is the plan's `toResult` plus `created`: `true` when the read the write is based on
 * found no record at `self`, so the call created it, and `false` when it replaced the stored one.
 */
export async function runSingletonPatch<
  TSchema extends l.RecordSchema,
  TParsed extends SingletonTargets,
  TMedia extends Readonly<Record<string, MediaEntry>>,
  TResult,
>(
  context: SDKContext,
  spec: SingletonPatchSpec<TSchema, TParsed>,
  input: unknown,
  writeOptions: WriteOptions | undefined,
  plan: (
    build: BuildContext,
    parsed: TParsed,
  ) => {
    readonly slots: readonly Slot[];
    readonly media: TMedia;
    readonly buildRecord: (
      current: l.InferOutput<TSchema> | undefined,
      media: { [K in keyof TMedia]: unknown },
      refOf: ReferenceOf | undefined,
      skipSlots: boolean,
    ) => Omit<l.InferInput<TSchema>, "$type">;
    readonly toResult: (
      written: StrongRef,
      created: ReadonlyMap<Slot, PreparedRecord>,
      refOf: ReferenceOf,
    ) => TResult;
  },
): Promise<TResult & { readonly created: boolean }> {
  const { build, parsed } = startCall(
    context,
    spec.operation,
    spec.inputSchema,
    input,
    writeOptions,
  );
  assertHasPatchField(build, parsed, spec.patchFields);
  const planned = plan(build, parsed);

  const { state, media, created, refOf, head } = await preparePatchWrites({
    build,
    slots: planned.slots,
    media: planned.media,
    read: ({ afterUploads }) =>
      readAndCheckSingleton(
        build,
        spec.schema,
        spec.noun,
        { field: spec.targetField, cid: parsed[spec.targetField]?.cid },
        afterUploads,
      ),
    validatePreview: (initial) =>
      assertValidPatchPreview(
        build,
        spec.schema,
        spec.noun,
        planned.buildRecord(
          initial.current,
          {} as { [K in keyof TMedia]: unknown },
          undefined,
          true,
        ),
      ),
  });

  const nextRecord = planned.buildRecord(state.current, media, refOf, false);
  const written = await submitSingletonWrite(
    build,
    spec.schema,
    spec.noun,
    nextRecord,
    state.stored,
    [...created.values()],
    head,
  );
  return {
    ...planned.toResult(written.ref, created, refOf),
    created: state.stored === undefined,
  };
}
