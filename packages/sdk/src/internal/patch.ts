import type { CidString, l } from "@atproto/lex";
import { WriteRejectedError } from "../errors.js";
import { type BuildContext, invalidUpdatedRecord, nothingWritten } from "./build-context.js";
import { assertPatchedMediaLimits, type MediaEntry, uploadPatchedMedia } from "./media.js";
import type { PreparedRecord } from "./prepare-record.js";
import type { RecordKind } from "./record-kind.js";
import type { StrongRef } from "./resolve-record-ref.js";
import { prepareSlots, type ReferenceOf, type Slot, toSlot } from "./slots.js";
import { readCommitGuard } from "./submit-writes.js";

/** Result builder callback shared by singleton and targeted record patch runners. */
export type PatchToResult<TResult> = (
  written: StrongRef,
  created: ReadonlyMap<Slot, PreparedRecord>,
  refOf: ReferenceOf,
) => TResult;

/**
 * Which read of the record an operation is making. An operation that makes network requests after
 * its first read reads the record again before it writes (`reread`), and that read can come after
 * blob uploads (`afterUploads`), which a failure then says were not rolled back.
 */
export interface ReadStage {
  readonly reread: boolean;
  readonly afterUploads: boolean;
}

/** The first read of the record, before any request that follows it. */
export const FIRST_READ: ReadStage = { reread: false, afterUploads: false };

/** The read before the write, after the call's other requests: `afterUploads` if it uploaded blobs. */
export const rereadStage = (build: BuildContext): ReadStage => ({
  reread: true,
  afterUploads: build.uploads.size > 0,
});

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
  throw invalidUpdatedRecord(build, noun, schema, checked.reason);
}

/**
 * Copies `current` (dropping `$type`), removes any field in `keys` cleared with `null`, and
 * applies non-null replacement values (shallow-copying arrays).
 */
export function applyNullableFields<T extends Record<string, unknown>>(
  current: Record<string, unknown> | undefined,
  parsed: T,
  keys: readonly (keyof T & string)[],
): Record<string, unknown> {
  const { $type: _type, ...out } = current ?? {};
  for (const key of keys) {
    const incoming = parsed[key];
    if (incoming === null) {
      delete out[key];
    } else if (incoming !== undefined) {
      out[key] = Array.isArray(incoming) ? [...incoming] : incoming;
    }
  }
  return out;
}

interface StoredShortDescription<TFacets extends readonly unknown[]> {
  readonly shortDescription?: string | undefined;
  readonly shortDescriptionFacets?: TFacets | undefined;
}

export interface ParsedShortDescription {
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
 * Plans a field only when the update sets it: an omitted (`undefined`) field keeps the stored value
 * and `null` removes it, so neither needs a plan.
 */
export function planWhenSet<TInput, TPlan>(
  input: TInput | null | undefined,
  plan: (input: TInput) => TPlan,
): TPlan | undefined {
  return input === undefined || input === null ? undefined : plan(input);
}

/** Plans one nullable reference field (`undefined`/`null` → `undefined`). */
export function planPatchedSlot<T extends { createdAt?: string | undefined }>(
  build: BuildContext,
  field: string,
  value: unknown,
  kind: RecordKind<T>,
): Slot | undefined {
  return planWhenSet(value, (set) => toSlot(build, field, set, kind, false));
}

/** Plans a nullable array reference field (`undefined`/`null` → `undefined`). */
export function planPatchedSlots<T extends { createdAt?: string | undefined }>(
  build: BuildContext,
  field: string,
  values: readonly unknown[] | null | undefined,
  kind: RecordKind<T>,
): readonly Slot[] | undefined {
  return planWhenSet(values, (set) =>
    set.map((item, i) => toSlot(build, `${field}[${i}]`, item, kind, false)),
  );
}

/** Resolves a nullable single-slot reference field for either pre-upload preview or final build. */
export function resolvePatchedSlot<T>(
  input: unknown,
  current: T | undefined,
  slot: Slot | undefined,
  refOf: ReferenceOf | undefined,
  skipSlots: boolean,
): T | undefined {
  if (input === null) return undefined;
  if (skipSlots || input === undefined) return current;
  return (slot && refOf?.(slot)) as T | undefined;
}

/** Resolves a nullable slot-array reference field for either pre-upload preview or final build. */
export function resolvePatchedSlots<T>(
  input: unknown,
  current: readonly T[] | undefined,
  slots: readonly Slot[] | undefined,
  refOf: ReferenceOf | undefined,
  skipSlots: boolean,
): readonly T[] | undefined {
  if (input === null) return undefined;
  if (skipSlots || input === undefined) return current;
  return slots?.map((slot) => refOf?.(slot)) as readonly T[] | undefined;
}

/**
 * Whether `preparePatchWrites` reads the record a second time: it does when it makes any request
 * after the first read (supporting slots to prepare, or blobs to upload). An update whose result
 * depends on what the record held at the first read uses this to tell the two reads apart.
 *
 * `slots` are the ones `preparePatchWrites` prepares, so an update that passes `knownRefs` leaves
 * out the slots those cover.
 */
export function rereadsRecord(slots: readonly Slot[], uploadsBlobs: boolean): boolean {
  return slots.length > 0 || uploadsBlobs;
}

/** Flattens optional single slots and slot arrays into one array for `prepareSlots`. */
export function collectSlots(...groups: readonly (Slot | readonly Slot[] | undefined)[]): Slot[] {
  const out: Slot[] = [];
  for (const group of groups) {
    if (group === undefined) continue;
    if (Array.isArray(group)) out.push(...group);
    else out.push(group as Slot);
  }
  return out;
}

/**
 * Runs the shared read → preview validation → slot preparation → blob upload → `readHead` →
 * second-read lifecycle for partial update operations that fail if the record changed since it was
 * read.
 *
 * Ordering guarantees:
 * 1. Validates media blob size/MIME limits offline before any network call.
 * 2. Reads the target record first (checking existence and any pinned target `cid`).
 * 3. Validates direct scalar/inline fields against the lexicon before any supporting reads/uploads.
 * 4. Prepares supporting slots (`{ uri }` reads, key checks, new supporting records) BEFORE
 *    uploading the updated record's own blobs, preventing orphan blob uploads on pre-write errors.
 *    A slot whose reference `knownRefs` already has, from the first read, is not read again.
 * 5. Reads the repo head when creating supporting records if the target or patch requires a
 *    commit guard and the caller did not supply one. Re-reads the target
 *    record whenever any network work occurred so concurrent changes are either merged safely
 *    (unpinned) or rejected with `InvalidSwap` (pinned).
 */
export async function preparePatchWrites<
  TState,
  TMedia extends Readonly<Record<string, MediaEntry>>,
  TExtra = undefined,
>(options: {
  readonly build: BuildContext;
  readonly slots: readonly Slot[];
  readonly media: TMedia;
  /** Require a commit guard even on CGS when this patch creates supporting records. */
  readonly guardBatch?: boolean | undefined;
  readonly extraBlobs?: boolean | undefined;
  readonly uploadExtra?: (() => Promise<TExtra>) | undefined;
  /** Reads the target record, for the `stage` of the call it is. */
  readonly read: (stage: ReadStage) => Promise<TState>;
  readonly validatePreview: (state: TState) => void;
  /**
   * Reuses the references some of `slots` already have in the record as first read: `of` gives
   * them, those slots are not read from the PDS again, and `refOf` answers with the given
   * reference. When the record is read a second time, the references must still be the same there,
   * or the call fails with `InvalidSwap` (see `assertKnownRefsUnchanged`), so that writing them
   * cannot undo a change another writer made meanwhile. `noun` and `uri` name the record in that
   * message.
   */
  readonly knownRefs?:
    | {
        readonly noun: string;
        readonly uri: string;
        readonly of: (state: TState) => ReadonlyMap<Slot, StrongRef>;
      }
    | undefined;
}): Promise<{
  /** The record as read before any upload; the same object as `state` when nothing was uploaded. */
  readonly initial: TState;
  readonly state: TState;
  readonly media: { [K in keyof TMedia]: unknown };
  readonly extra: TExtra;
  readonly created: ReadonlyMap<Slot, PreparedRecord>;
  readonly refOf: ReferenceOf;
  readonly head: CidString | undefined;
}> {
  const {
    build,
    slots,
    media: mediaEntries,
    extraBlobs,
    uploadExtra,
    read,
    validatePreview,
    knownRefs,
  } = options;
  const uploadsBlobs = assertPatchedMediaLimits(build, mediaEntries) || extraBlobs === true;
  const initial = await read(FIRST_READ);
  let state = initial;

  const known = knownRefs?.of(initial) ?? new Map<Slot, StrongRef>();
  const slotsToRead = slots.filter((slot) => !known.has(slot));
  const hasNetworkWork = rereadsRecord(slotsToRead, uploadsBlobs);
  if (hasNetworkWork) validatePreview(state);

  const prepared =
    slotsToRead.length > 0
      ? await prepareSlots(build, slotsToRead, { checkKeys: true, otherWrites: 1 })
      : undefined;
  const [media, extra] = await Promise.all([
    uploadPatchedMedia(build, mediaEntries),
    uploadExtra ? uploadExtra() : Promise.resolve(undefined as TExtra),
  ]);

  const created = prepared?.created ?? new Map<Slot, PreparedRecord>();
  const refOf: ReferenceOf = (slot) => known.get(slot) ?? (prepared?.refOf ?? missingRef)(slot);
  const head =
    options.guardBatch && created.size > 0
      ? (build.swapCommit ?? (await build.target.readHead()))
      : await readCommitGuard(build, created);

  // `prepareSlots` uploads the blobs of new supporting records too, so ask what was uploaded, not
  // only whether the record's own media were.
  if (hasNetworkWork) {
    state = await read(rereadStage(build));
    if (knownRefs !== undefined) {
      assertKnownRefsUnchanged(build, knownRefs, known, knownRefs.of(state));
    }
  }

  return { initial, state, media, extra, created, refOf, head };
}

/**
 * Fails when what the second read of the record (`latest`, the one the write is guarded by) holds
 * for the slots that were matched with stored items differs from the first (`known`, whose
 * references are not read from the PDS again): another writer re-pinned a matched item, removed it,
 * or added one that now matches a slot the first read found no item for, so writing the old
 * references or the weights and fields of the new item would mix two versions of the record.
 * Throws {@link WriteRejectedError} (`status: 400`, `code: "InvalidSwap"`, `attempted: []`), the
 * same conflict a pinned `cid` reports when the record changed.
 */
function assertKnownRefsUnchanged(
  build: BuildContext,
  { noun, uri }: { readonly noun: string; readonly uri: string },
  known: ReadonlyMap<Slot, StrongRef>,
  latest: ReadonlyMap<Slot, StrongRef>,
): void {
  for (const [slot, ref] of known) {
    const now = latest.get(slot);
    if (now?.cid === ref.cid) continue;
    throw changedSinceFirstRead(
      build,
      noun,
      now === undefined
        ? `${ref.uri} is no longer in the ${noun} ${uri}, where the call read it at the start`
        : `the ${noun} ${uri} no longer holds ${ref.uri} with the CID (${ref.cid}) the call read at the start, its CID there is now ${now.cid}`,
    );
  }
  for (const [slot, ref] of latest) {
    if (known.has(slot)) continue;
    throw changedSinceFirstRead(
      build,
      noun,
      `the ${noun} ${uri} now lists ${ref.uri} where the call read it at the start as not listed`,
    );
  }
}

function changedSinceFirstRead(build: BuildContext, noun: string, change: string) {
  return new WriteRejectedError(
    `${build.operation}: ${change}, so ${nothingWritten(build.uploads.size > 0)}. Read the ${noun} afresh and call again.`,
    [],
    { status: 400, code: "InvalidSwap" },
  );
}

function missingRef(): never {
  throw new Error("preparePatchWrites: attempted to resolve a reference without prepared slots.");
}
