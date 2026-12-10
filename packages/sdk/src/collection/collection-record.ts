import { type CidString, l, type RecordKeyString } from "@atproto/lex";
import * as collection from "@hypercerts-org/lexicon/org/hypercerts/collection";
import type { SDKContext } from "../context.js";
import { type BuildContext, startCall } from "../internal/build-context.js";
import { recordTarget } from "../internal/delete-record.js";
import {
  compact,
  nullableMedia,
  nullableRichTextFields,
  nullableText,
  nullableUnknown,
  nullableUnknownArray,
  optionalText,
  strictObject,
} from "../internal/input.js";
import {
  patchedLongDescription,
  planNullableLongDescription,
} from "../internal/long-description.js";
import { resolvePatchedMedia } from "../internal/media.js";
import * as patch from "../internal/patch.js";
import type { PreparedRecord } from "../internal/prepare-record.js";
import {
  type ParsedRecordTarget,
  parseOwnTargetUri,
  type RecordTarget,
  type RecordUpdateOptions,
  readOwnRecord,
  resolveShortDescription,
  submitRecordUpdate,
  validateStoredRecord,
} from "../internal/record-update.js";
import type { StoredRecord } from "../internal/resolve-record-ref.js";
import { type ReferenceOf, recordRef, resultOf, type Slot } from "../internal/slots.js";
import { locationKind } from "../location/create-location.js";
import { type VocabularyTagEntryResult, vocabularyTagKind } from "../tag/build-tag.js";
import type { WriteOptions } from "../write-options.js";

/**
 * The `maxLength` of the lexicon's `items`. Used to reject a full Collection before uploading blobs
 * or resolving references; validating the updated record against the lexicon still decides validity.
 */
export const MAX_COLLECTION_ITEMS = 1000;

/**
 * The Collection an update or item operation modifies: `{ uri, cid? }`.
 *
 * @remarks
 * Pass `{ uri: created.uri, cid: created.cid }` rather than the whole result of
 * {@link createCollection}, which carries extra fields the strict input check rejects. When `cid`
 * is given, the SDK verifies the stored Collection still has that CID before uploading blobs and
 * again before writing, failing with {@link WriteRejectedError} (`code: "InvalidSwap"`) if it
 * changed. A change that lands during the uploads is therefore found after the blobs are uploaded;
 * uploaded blobs are not rolled back (see {@link uploadBlob}). A stale `cid` fails the same way on
 * every call: pass the Collection's current CID, or leave `cid` out.
 */
export type CollectionTarget = RecordTarget;

/** Validates a stored `org.hypercerts.collection` record against its lexicon + optional check. */
export const validateStoredCollection = (
  build: BuildContext,
  noun: string,
  stored: StoredRecord,
  check?: (current: collection.Main, uri: string) => void,
): collection.Main => validateStoredRecord(build, collection.main, noun, stored, check);

/**
 * Fails before writing when appending `addingCount` items would exceed the lexicon's 1,000-item
 * limit. The operations check on their first read, before any upload, and again on their second
 * read, after uploads, so blobs may already be uploaded when the second check fails. `counted`
 * names what `currentCount` counts, for an operation that keeps only some of the items.
 */
export function assertCollectionCapacity(
  build: BuildContext,
  noun: string,
  uri: string,
  currentCount: number,
  addingCount: number,
  counted = "items",
): void {
  if (currentCount + addingCount <= MAX_COLLECTION_ITEMS) return;
  const detail =
    addingCount === 1
      ? `already lists ${currentCount} ${counted}, the most a ${noun} can hold (${MAX_COLLECTION_ITEMS})`
      : `lists ${currentCount} ${counted} and adding ${addingCount} would reach ${currentCount + addingCount}, above the most a ${noun} can hold (${MAX_COLLECTION_ITEMS})`;
  throw new Error(`${build.operation}: the ${noun} ${uri} ${detail}. No record was written.`);
}

/**
 * Chooses which of the planned entries to append to `current`, for the operations that take a
 * `deduplicate` option. With it (the default of the operations), an entry that points at an existing
 * record is skipped when its URI is already an item of `current` or an earlier entry has the same
 * URI (the first is kept). The URIs are compared as strings, and no record is read. An entry that
 * creates a record is never skipped. `skipped` counts the entries left out.
 */
export function selectItemsToAdd<T extends { readonly slot: Slot }>(
  planned: readonly T[],
  current: collection.Main,
  deduplicate: boolean,
): { readonly toAdd: readonly T[]; readonly skipped: number } {
  if (!deduplicate) return { toAdd: planned, skipped: 0 };
  const seen = new Set((current.items ?? []).map((item) => item.itemIdentifier.uri as string));
  const toAdd: T[] = [];
  let skipped = 0;
  for (const entry of planned) {
    if (entry.slot.choice.kind === "existing") {
      if (seen.has(entry.slot.choice.uri)) {
        skipped++;
        continue;
      }
      seen.add(entry.slot.choice.uri);
    }
    toAdd.push(entry);
  }
  return { toAdd, skipped };
}

/** Non-empty array schema for Collection item batch operations. */
export function nonEmptyItems<T>(item: l.Validator<T>) {
  return l.refine(l.array(item), {
    check: (items: readonly T[]) => items.length > 0,
    message: "must contain at least one item",
  });
}

/** Strict input schema with a `collection: { uri, cid? }` target plus operation-specific fields. */
export function collectionMutationSchema<const TShape extends Record<string, l.Validator>>(
  fields: TShape,
) {
  return strictObject({ collection: recordTarget, ...fields });
}

/** Context handed to a Collection mutation handler after auth, input and URI checks pass. */
export interface CollectionCall<T> {
  readonly build: BuildContext;
  readonly parsed: T;
  readonly rkey: RecordKeyString;
}

/** Operation name and validated input schema for a Collection mutation. */
export interface CollectionSpec<TParsed> {
  readonly operation: string;
  readonly schema: l.Schema<TParsed>;
}

/** Starts a Collection item mutation call: checks auth, validates input, and verifies own URI. */
export function startCollection<TParsed extends { collection: ParsedRecordTarget }>(
  context: SDKContext,
  spec: CollectionSpec<TParsed>,
  input: unknown,
  options?: WriteOptions,
): CollectionCall<TParsed> {
  const { build, parsed } = startCall(context, spec.operation, spec.schema, input, options);
  const rkey = parseOwnTargetUri(
    build,
    "input.collection",
    collection.main.$type,
    "Collection",
    parsed.collection.uri,
  );
  return { build, parsed, rkey };
}

/**
 * Reads the target Collection, validates it, and enforces `target.cid` when given. `afterUploads` is
 * true for the read after the operation's uploads.
 */
export const readOwnCollection = (
  build: BuildContext,
  target: ParsedRecordTarget,
  afterUploads = false,
) => readOwnRecord(build, collection.main, "Collection", target, undefined, afterUploads);

/**
 * Prepares the updated Collection record under `rkey` and submits it with the `creates` in
 * `options`. An operation whose repeat is safe says so there (`retrySafe`), so its unknown-outcome
 * message does not warn that a second call would apply the change again.
 */
export const submitCollectionUpdate = (
  build: BuildContext,
  nextRecord: Omit<collection.Main, "$type">,
  rkey: RecordKeyString,
  swapRecord: CidString,
  options?: RecordUpdateOptions,
): Promise<PreparedRecord> =>
  submitRecordUpdate(build, collection.main, "Collection", nextRecord, rkey, swapRecord, options);

const MAX_COLLECTION_TAGS = 20;

/** Shared metadata input schema fields for `updateCollection` and `updateProject`. */
export const collectionMetadataSchemaFields = {
  title: optionalText,
  shortDescription: nullableText,
  ...nullableRichTextFields,
  avatar: nullableMedia,
  banner: nullableMedia,
  location: nullableUnknown,
  tags: nullableUnknownArray(MAX_COLLECTION_TAGS),
};

export type ParsedCollectionMetadata = l.InferOutput<
  l.ObjectSchema<typeof collectionMetadataSchemaFields>
>;

/** Plans the reference slots (`description`, `location`, `tags`) for a Collection/Project metadata patch. */
export function planCollectionMetadataSlots(build: BuildContext, parsed: ParsedCollectionMetadata) {
  return {
    descriptionSlot: planNullableLongDescription(build, "input.description", parsed.description),
    locationSlot: patch.planPatchedSlot(build, "input.location", parsed.location, locationKind),
    tagSlots: patch.planPatchedSlots(build, "input.tags", parsed.tags, vocabularyTagKind),
  };
}

/** What a patch's uploads and slots resolved to, as `runRecordPatch` hands them to `buildRecord`. */
export interface PatchResolution {
  /** What each media field was uploaded as; unused for a field that is not a `Blob`. */
  readonly media: { readonly avatar?: unknown; readonly banner?: unknown };
  /** The reference of each slot once resolved; `undefined` in the preview before any are. */
  readonly refOf: ReferenceOf | undefined;
  /** True in the preview before uploads, where an unresolved slot or blob keeps the stored value. */
  readonly skipSlots: boolean;
}

/** Applies Collection/Project metadata patch fields onto `current`, preserving untouched fields. */
export function buildPatchedCollectionMetadata(
  operation: string,
  noun: string,
  current: collection.Main,
  parsed: ParsedCollectionMetadata,
  slots: {
    readonly descriptionSlot: Slot | undefined;
    readonly locationSlot: Slot | undefined;
    readonly tagSlots: readonly Slot[] | undefined;
  },
  { media, refOf, skipSlots }: PatchResolution,
): Omit<collection.Main, "$type"> {
  const { $type: _type, ...existing } = current;
  const { shortDescription, shortDescriptionFacets } = resolveShortDescription(
    operation,
    noun,
    current,
    parsed,
  );
  const langs = parsed.langs === undefined ? current.langs : (parsed.langs ?? undefined);

  return compact({
    ...existing,
    title: parsed.title ?? current.title,
    shortDescription,
    shortDescriptionFacets,
    description: patchedLongDescription(
      parsed.description,
      current.description,
      slots.descriptionSlot,
      refOf,
      skipSlots,
    ),
    langs: langs === undefined ? undefined : [...langs],
    avatar: resolvePatchedMedia(
      parsed.avatar,
      current.avatar,
      media.avatar as collection.Main["avatar"] | undefined,
      skipSlots,
    ),
    banner: resolvePatchedMedia(
      parsed.banner,
      current.banner,
      media.banner as collection.Main["banner"] | undefined,
      skipSlots,
    ),
    location: patch.resolvePatchedSlot(
      parsed.location,
      current.location,
      slots.locationSlot,
      refOf,
      skipSlots,
    ),
    tags: patch.resolvePatchedSlots(parsed.tags, current.tags, slots.tagSlots, refOf, skipSlots),
  }) as Omit<collection.Main, "$type">;
}

/** Summarises patched `description`, `location` and `tags` slots for `updateCollection` and `updateProject`. */
export function summariseCollectionMetadata(
  slots: {
    readonly descriptionSlot: Slot | undefined;
    readonly locationSlot: Slot | undefined;
    readonly tagSlots: readonly Slot[] | undefined;
  },
  created: ReadonlyMap<Slot, PreparedRecord>,
  refOf: ReferenceOf,
) {
  return compact({
    description: slots.descriptionSlot && recordRef(slots.descriptionSlot, created, refOf),
    location: slots.locationSlot && recordRef(slots.locationSlot, created, refOf),
    tags: slots.tagSlots?.map((tag) => resultOf<VocabularyTagEntryResult>(tag, created, refOf)),
  });
}
