import { type CidString, l, type RecordKeyString } from "@atproto/lex";
import * as collection from "@hypercerts-org/lexicon/org/hypercerts/collection";
import type { SDKContext } from "../context.js";
import { InvalidInputError } from "../errors.js";
import { type BuildContext, startCall } from "../internal/build-context.js";
import { property } from "../internal/describe.js";
import {
  compact,
  MAX_TAGS,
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
import { recordTarget } from "../internal/record-target.js";
import {
  type ParsedRecordTarget,
  parseOwnTargetUri,
  type RecordUpdateOptions,
  readOwnRecord,
  submitRecordUpdate,
} from "../internal/record-update.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import { type ReferenceOf, recordRef, resultOf, type Slot } from "../internal/slots.js";
import { locationKind } from "../location/create-location.js";
import { type VocabularyTagEntryResult, vocabularyTagKind } from "../tag/build-tag.js";
import type { WriteOptions } from "../write-options.js";

/**
 * The `maxLength` of the lexicon's `items`. Used to reject a full Collection before uploading blobs
 * or resolving references; validating the updated record against the lexicon still decides validity.
 */
export const MAX_COLLECTION_ITEMS = 1000;

export type { RecordTarget } from "../internal/record-target.js";

/** What a call does to the items of a Collection, for the words of {@link assertCollectionCapacity}. */
export type CapacityChange =
  | { readonly kind: "add" }
  | {
      /**
       * The call replaces some of the items and keeps the others: `kept` names the ones it keeps
       * ("non-Activity items") and `list` the input field that holds the replacements.
       */
      readonly kind: "replace";
      readonly kept: string;
      readonly list: string;
    };

/**
 * Fails before writing when `addingCount` more items would take a Collection past the lexicon's
 * 1,000-item limit. `currentCount` is the number of items the call keeps; `change` says whether the
 * call adds to them (the default) or replaces the rest. The operations check on their first read,
 * before any upload, and again on their second read, after uploads, so blobs may already be
 * uploaded when the second check fails. Throws a plain `Error`, as the limit is the Collection's
 * and not a mistake in the input's shape.
 */
export function assertCollectionCapacity(
  build: BuildContext,
  noun: string,
  uri: string,
  currentCount: number,
  addingCount: number,
  change?: CapacityChange,
): void {
  const total = currentCount + addingCount;
  if (total <= MAX_COLLECTION_ITEMS) return;
  const limit = `the most a ${noun} can hold (${MAX_COLLECTION_ITEMS})`;
  throw new Error(
    `${build.operation}: the ${noun} ${uri} ${overCapacity(noun, limit, currentCount, addingCount, change)}.`,
  );
}

// What is wrong, and what to do, for a Collection that the change would take over its limit.
function overCapacity(
  noun: string,
  limit: string,
  currentCount: number,
  addingCount: number,
  change: CapacityChange | undefined,
): string {
  const total = currentCount + addingCount;
  if (change?.kind === "replace") {
    return `keeps ${currentCount} ${change.kept} that this call does not replace, so replacing the rest with ${addingCount} would give ${total} items, above ${limit}. No record was written. Pass fewer entries in ${change.list}, or remove the ${change.kept} first with removeCollectionItems`;
  }
  if (addingCount === 1) {
    return `already lists ${currentCount} items, ${limit}, so one more cannot be added. No record was written. Remove items first with removeCollectionItems, or create another ${noun} for it`;
  }
  return `lists ${currentCount} items and adding ${addingCount} would reach ${total}, above ${limit}. No record was written. Add fewer items, remove items first with removeCollectionItems, or create another ${noun} for them`;
}

/**
 * One item of a Collection as stored: the strong reference of the record it lists and, when given,
 * its weight.
 */
export function collectionItem(ref: StrongRef, weight: string | undefined) {
  return compact({ itemIdentifier: ref, itemWeight: weight });
}

/**
 * Fails when an item of `items` is the Collection itself: it would pin the Collection's current
 * CID, which the same write replaces. `field` names the list in the message, for example
 * `input.items`. Throws `InvalidInputError`.
 */
export function assertNoSelfItem(
  build: BuildContext,
  collectionUri: string,
  items: readonly unknown[],
  field: string,
): void {
  items.forEach((item, i) => {
    if (property(item, "uri") === collectionUri) {
      throw new InvalidInputError(
        `${build.operation}: ${field}[${i}] is the Collection itself (${collectionUri}). A Collection cannot contain itself. Nothing was sent.`,
      );
    }
  });
}

/**
 * The references the Collection already holds for the existing records among `planned`: an entry
 * that is matched with a stored item of `current` (see {@link matchStoredItems}: by URI and
 * occurrence) gets the reference that item stores, so the record is not read again. Entries that
 * create a record, existing records the Collection does not list, and occurrences beyond the stored
 * count have no entry in the result.
 */
export function storedItemRefs(
  planned: readonly { readonly slot: Slot }[],
  current: collection.Main,
): Map<Slot, StrongRef> {
  const matched = matchStoredItems(current.items ?? [], planned);
  const reused = new Map<Slot, StrongRef>();
  planned.forEach(({ slot }, i) => {
    const item = matched[i];
    if (item !== undefined) {
      reused.set(slot, { uri: item.itemIdentifier.uri, cid: item.itemIdentifier.cid });
    }
  });
  return reused;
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

type StoredItems = NonNullable<collection.Main["items"]>;
type StoredItem = StoredItems[number];

/**
 * The stored item each entry of a list that replaces some of a Collection's items is matched with,
 * one per entry, `undefined` for none. `stored` are the items being replaced, in stored order.
 *
 * An entry that points at an existing record is matched with a stored item with the same URI. A
 * record that is listed more than once is matched by occurrence: the first entry for a URI with the
 * first stored item with that URI, the second entry with the second, and entries beyond the stored
 * count with none. An entry that creates a record matches none: it is new, so nothing stored is its.
 * Every entry for an existing record counts as an occurrence, whatever else it sets.
 *
 * URIs are compared as exact strings and no record is read, so a stored item that names a record
 * with a handle does not match an entry that names it with its DID.
 */
export function matchStoredItems(
  stored: StoredItems,
  entries: readonly { readonly slot: Slot }[],
): (StoredItem | undefined)[] {
  const byUri = new Map<string, StoredItem[]>();
  for (const item of stored) {
    const uri: string = item.itemIdentifier.uri;
    const items = byUri.get(uri);
    if (items === undefined) byUri.set(uri, [item]);
    else items.push(item);
  }
  const occurrences = new Map<string, number>();
  return entries.map(({ slot }) => {
    if (slot.choice.kind !== "existing") return undefined;
    const { uri } = slot.choice;
    const occurrence = occurrences.get(uri) ?? 0;
    occurrences.set(uri, occurrence + 1);
    return byUri.get(uri)?.[occurrence];
  });
}

/**
 * The items to store for a list that replaces some of a Collection's items, one per entry, for the
 * operations whose entries may leave `weight` out to keep the stored one. `stored` are the items
 * being replaced, in stored order.
 *
 * An entry that is matched with a stored item (see {@link matchStoredItems}: by URI and occurrence)
 * is built from that item, so fields the SDK does not know survive a reorder or a reweight. Its
 * `itemIdentifier` is `refOf(slot)`, and its `itemWeight`:
 * - a string `weight` is used as given, and `null` stores no weight;
 * - an omitted `weight` takes the weight of the matched item (none, when that item has none). An
 *   entry with its own `weight` or `null` still counts as an occurrence, so it does not change which
 *   stored item the later entries for that URI are matched with.
 *
 * An entry that creates a record, or an existing one the Collection does not list, matches no item:
 * it is new, so it has an identifier and the weight it was given, nothing else.
 */
export function replacementItems(
  stored: StoredItems,
  entries: readonly { readonly slot: Slot; readonly weight: string | null | undefined }[],
  refOf: ReferenceOf,
): StoredItem[] {
  const matched = matchStoredItems(stored, entries);
  return entries.map(({ slot, weight }, i) => {
    const previous = matched[i];
    const itemWeight = weight === null ? undefined : (weight ?? previous?.itemWeight);
    return compact({ ...previous, itemIdentifier: refOf(slot), itemWeight });
  });
}

/**
 * The `retrySafeReason` of an operation that reads the record first and whose repeat then finds
 * its change already made: `outcome` says what the repeat finds and does, for example "finds the
 * items already removed and writes nothing". It completes "calling <operation> again is safe: ...".
 *
 * `cidField` names the `cid` the caller pinned, if any (for example `input.collection.cid`): once
 * the first attempt applied, the record no longer has that CID, so a repeat that passes it fails
 * with `InvalidSwap` instead of finding the change made, and the reason says to leave it out.
 */
export function repeatSafeReason(
  noun: string,
  outcome: string,
  cidField: string | undefined,
): string {
  const reads = `the call reads the ${noun} first, so a repeat call ${outcome}`;
  return cidField === undefined
    ? reads
    : `without ${cidField} (with it, a repeat fails with InvalidSwap once the first attempt applied, because the ${noun} no longer has that CID), ${reads}`;
}

/**
 * The unknown-outcome advice of an operation that appends `entries` to a Collection, to spread into
 * the options of `submitCollectionUpdate`. With `deduplicate` and only existing records, a repeat
 * call reads the Collection, finds them listed and writes nothing, so it is safe. An entry that
 * creates a record would be created again under a new key. `cidField` names the `cid` the caller
 * pinned, if any (see {@link repeatSafeReason}).
 */
export function appendRetryAdvice(
  noun: string,
  deduplicate: boolean,
  entries: readonly { readonly slot: Slot }[],
  cidField: string | undefined,
): Pick<RecordUpdateOptions, "retrySafe" | "retrySafeReason"> {
  if (!deduplicate || entries.some(({ slot }) => slot.choice.kind !== "existing")) return {};
  return {
    retrySafe: true,
    retrySafeReason: repeatSafeReason(
      noun,
      "finds what it adds already listed and writes nothing",
      cidField,
    ),
  };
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
 * How {@link readOwnCollection} names what it reads: `noun` is what the record is called in
 * messages ("Collection" or "Project"), `field` the input field that holds the target.
 */
export interface OwnCollectionRead {
  readonly noun?: string;
  readonly field?: string;
  /** Refuses a stored Collection by what it is; see `StoredRecordRefusal`. */
  readonly check?: ((current: collection.Main, uri: string) => void) | undefined;
  /** Which read this is. Default: the first. */
  readonly stage?: patch.ReadStage | undefined;
}

/**
 * Reads the target Collection, validates it, and enforces `target.cid` when given, on the read the
 * `stage` says.
 */
export const readOwnCollection = (
  build: BuildContext,
  target: ParsedRecordTarget,
  { noun = "Collection", field = "input.collection", check, stage }: OwnCollectionRead = {},
) => readOwnRecord(build, collection.main, noun, target, { field, check, stage });

/**
 * Prepares the updated Collection record under `rkey` and submits it with the `creates` in
 * `options`. An operation whose repeat is safe says so there (`retrySafe`), so its unknown-outcome
 * message does not warn that a second call would apply the change again. `noun` is what the record
 * is called in messages, "Project" for a Project.
 */
export const submitCollectionUpdate = (
  build: BuildContext,
  nextRecord: Omit<collection.Main, "$type">,
  rkey: RecordKeyString,
  swapRecord: CidString,
  { noun = "Collection", ...options }: RecordUpdateOptions & { readonly noun?: string } = {},
): Promise<PreparedRecord> =>
  submitRecordUpdate(build, collection.main, noun, nextRecord, rkey, swapRecord, options);

/** Shared metadata input schema fields for `updateCollection` and `updateProject`. */
export const collectionMetadataSchemaFields = {
  title: optionalText,
  shortDescription: nullableText,
  ...nullableRichTextFields,
  avatar: nullableMedia,
  banner: nullableMedia,
  location: nullableUnknown,
  tags: nullableUnknownArray(MAX_TAGS),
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
  const { shortDescription, shortDescriptionFacets } = patch.resolveShortDescription(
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
