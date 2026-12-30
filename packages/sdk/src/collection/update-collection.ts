import { l } from "@atproto/lex";
import * as collection from "@hypercerts-org/lexicon/org/hypercerts/collection";
import type { SDKContext } from "../context.js";
import type { BuildContext } from "../internal/build-context.js";
import { compact } from "../internal/input.js";
import type { LeafletDocumentInput } from "../internal/long-description.js";
import type { MediaPatch } from "../internal/media.js";
import { collectSlots } from "../internal/patch.js";
import { createRecordPatchSpec, runRecordPatch } from "../internal/record-update.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import type { ExistingRecord, SupportingRecordRef } from "../internal/slots.js";
import type { LocationInput } from "../location/create-location.js";
import type { VocabularyTagEntryResult, VocabularyTagInput } from "../tag/build-tag.js";
import type { WriteOptions } from "../write-options.js";
import {
  type CollectionItemInput,
  type CreateCollectionItemResult,
  type PlannedReplacementItem,
  planReplacementItem,
} from "./build-collection.js";
import {
  assertNoSelfItem,
  buildPatchedCollectionMetadata,
  collectionMetadataSchemaFields,
  MAX_COLLECTION_ITEMS,
  type PatchResolution,
  planCollectionMetadataSlots,
  type RecordTarget,
  replacementItems,
  storedItemRefs,
  summariseCollectionMetadata,
} from "./collection-record.js";

/**
 * The fields to change on an existing `org.hypercerts.collection` record.
 *
 * @remarks
 * Omitted (`undefined`) fields keep their existing values; `null` removes an optional field.
 * `type`, `createdAt` and any extra fields on the stored record are always preserved untouched,
 * and `type` cannot be changed.
 *
 * `items` replaces the whole list: the list you pass becomes the stored list, in that order, so one
 * call can reorder, reweight, add and remove items. {@link addCollectionItems},
 * {@link removeCollectionItems} and {@link addActivityToCollection} are shortcuts for adding or
 * removing items without sending the list.
 *
 * When `shortDescription` changes or is cleared and `shortDescriptionFacets` is omitted, any
 * existing `shortDescriptionFacets` are removed so stale byte offsets are not left behind.
 */
export interface UpdateCollectionInput {
  /**
   * The Collection to update: `{ uri, cid? }`. Pass `{ uri: created.uri, cid: created.cid }`
   * rather than the full result of {@link createCollection}.
   */
  collection: RecordTarget;
  /** The new display name. At most 800 characters and 80 graphemes. Required on the record, so cannot be `null`. */
  title?: string | undefined;
  /**
   * A new avatar: an image `Blob` or `File` (JPEG, PNG or WebP, up to 5 MB) that the SDK uploads,
   * a `TypedBlobRef` of a blob already in the target repository that is reused without uploading
   * (pass the inner ref), a URL string stored as it is, or `null` to clear it.
   */
  avatar?: MediaPatch;
  /**
   * A new banner: an image `Blob` or `File` (JPEG, PNG or WebP, up to 10 MB) that the SDK uploads,
   * a `TypedBlobRef` of a blob already in the target repository that is reused without uploading
   * (pass the inner ref), a URL string stored as it is, or `null` to clear it.
   */
  banner?: MediaPatch;
  /** A new summary (at most 3000 characters and 300 graphemes), or `null` to clear it. */
  shortDescription?: string | null | undefined;
  /**
   * Rich-text annotations of `shortDescription`, or `null` to clear them. Omitted when
   * `shortDescription` changes or is cleared: existing facets are cleared automatically.
   * Given without `shortDescription`, the facets point into the stored summary, so the update fails
   * with `InvalidSwap` if the summary changed during the uploads.
   */
  shortDescriptionFacets?: collection.Main["shortDescriptionFacets"] | null | undefined;
  /**
   * Plain text or a {@link LeafletDocumentInput | Leaflet document} stored inline.
   * Pass `{ uri }` to pin an existing record by its current CID. Use `null` to clear the field.
   */
  description?: string | LeafletDocumentInput | ExistingRecord | null | undefined;
  /** Languages as BCP-47 tags (up to three), or `null` to clear them. */
  langs?: readonly string[] | null | undefined;
  /** A new location, `{ uri }` of an existing location, or `null` to clear it. */
  location?: LocationInput | ExistingRecord | null | undefined;
  /**
   * Replacement vocabulary tags (at most 20, each a new tag or `{ uri }` of an existing one), or
   * `null` to clear `tags`. `[]` stores an empty list; only `null` removes the field.
   */
  tags?: readonly (VocabularyTagInput | ExistingRecord)[] | null | undefined;
  /**
   * The new list of items, in order (at most 1,000), each as in {@link createCollection}: a new
   * Activity, Feature or child Collection (`{ activity }`, `{ feature }`, `{ collection }`) or
   * `{ uri }` of an existing record of any lexicon, with an optional `weight`. The list replaces the
   * stored one: an item you leave out is removed. Omitted: the items are kept. `null`: the `items`
   * field is removed. `[]`: the Collection is left with an empty list. Nothing is deduplicated: the
   * list is stored as given, so the same `{ uri }` twice gives two items. A Collection cannot list
   * itself. A Project is a Collection of type `project`, so on a Project this replaces all its
   * items, not only its Activities (see {@link updateProject} to replace only those).
   *
   * An existing `{ uri }` that the Collection already lists keeps what the Collection stores for
   * it: its `weight` when the entry omits it (`null` stores none, a string sets it), the CID its
   * item pins, and any other fields of the item. It is not read again, so a listed record that was
   * deleted since can be kept. That CID can be older than the record's current one, and one call
   * cannot refresh it: to pin the current CID, remove the item in one call and add it again in
   * another. Any other `{ uri }` is read to pin its current CID, and a new Activity, Feature or
   * Collection has no weight unless it sets one.
   *
   * When the Collection lists a record more than once, entries and stored items are matched by
   * occurrence: the first entry for a URI takes the first stored item with that URI (its weight,
   * CID and fields; none, when it has no weight), the second entry the second's, and entries beyond
   * the stored count are new. An entry with its own `weight` still counts as an occurrence. The
   * stored items are those of the read the write is built from, so with `collection.cid` they are
   * the items of that version. URIs are compared as exact strings and no handle is resolved: a
   * stored item that names a record with a handle (`at://alice.example.com/...`) does not match the
   * entry that names it with its DID. Such an item can be removed (leave it out) but not kept or
   * reordered: pass the DID form, with `weight` if it had one.
   */
  items?: readonly UpdateCollectionItemInput[] | null | undefined;
}

/**
 * One item of {@link UpdateCollectionInput.items}: like {@link CollectionItemInput}, except that an
 * omitted `weight` keeps the stored one and `weight: null` removes it.
 */
export type UpdateCollectionItemInput = ClearableWeight<CollectionItemInput>;

// `CollectionItemInput` is a union by the kind of item, so the weight is swapped in each member:
// an `Omit` of the union itself would lose which choice excludes which.
type ClearableWeight<T> = T extends unknown
  ? Omit<T, "weight"> & {
      /**
       * A positive decimal as a string, such as `"2"` or `"0.5"`, kept as written. Up to 100 chars.
       * Omitted: an existing `{ uri }` keeps the weight the Collection stores for it, a new record
       * has none (see {@link UpdateCollectionInput.items}). `null`: no weight.
       */
      weight?: string | null | undefined;
    }
  : never;

/**
 * The result of {@link updateCollection}: the updated Collection's URI and new CID, plus any
 * `description`, `location`, `tags` or `items` set by the call.
 */
export interface UpdateCollectionResult extends StrongRef {
  /** Present when the call set `description` to `{ uri }` (`created: false`). */
  description?: SupportingRecordRef;
  /** Present when the call set `location` to a new or existing location (absent when omitted or cleared). */
  location?: SupportingRecordRef;
  /** Present when the call set `tags` to an array (absent when omitted or cleared). */
  tags?: readonly VocabularyTagEntryResult[];
  /**
   * Present when the call set `items` to an array, one result per input item in order, as in
   * {@link createCollection}: `created` says whether the call created the record, `type` which kind
   * it is. The CID of an item that was already listed is the one the Collection stores for it, which
   * can be older than the record's current CID (see {@link UpdateCollectionInput.items}).
   */
  items?: readonly CreateCollectionItemResult[];
}

// `items` belongs to `updateCollection` alone: `updateProject` refuses it, and so the shared
// metadata fields do not have it.
const COLLECTION_PATCH_SPEC = createRecordPatchSpec({
  operation: "updateCollection",
  schema: collection.main,
  noun: "Collection",
  targetField: "collection",
  required: ["title"],
  fields: {
    ...collectionMetadataSchemaFields,
    items: l.optional(l.nullable(l.array(l.unknown(), { maxLength: MAX_COLLECTION_ITEMS }))),
  },
});

type ParsedCollectionUpdate = l.InferOutput<typeof COLLECTION_PATCH_SPEC.inputSchema>;

/**
 * Updates an existing `org.hypercerts.collection` record in the signed-in account's repository (or
 * an organization's with `{ repo: orgDid }`): its metadata and, with `items`, its whole list of
 * items. Preserves `type`, `createdAt` and any untouched fields.
 *
 * @param context - SDK context from {@link createSDKContext}, with an authenticated client or, for
 *   `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and no
 *   client.
 * @param input - The Collection target `{ uri, cid? }` and at least one field to update or clear
 *   (`null` clears an optional field; omitted fields stay as they are). Fails if the record
 *   changed since it was read.
 * @param options - Optional write options. Pass `{ repo: orgDid }` to update a Collection in an
 *   organization's repository through the Certified Group Service.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns The Collection's URI and new CID, plus `description`, `location`, `tags` and `items`
 *   when set by the call.
 *
 * @throws {@link InvalidInputError} Invalid input, no fields to update, a `TypedBlobRef` whose MIME
 *   type or size the field does not allow, invalid blob size/type, more than 20 tags or 1,000
 *   items, an invalid item, an item that is the Collection itself, more than 200 records in one
 *   write, duplicate new tag keys, a URI that is not an `org.hypercerts.collection` record or
 *   belongs to another repository, or a resulting record that fails lexicon validation. Input and
 *   supporting-record checks run before `avatar`/`banner` uploads; nothing is written.
 * @throws {@link RecordResolutionError} The Collection, a referenced `{ uri }` record or a
 *   repository cannot be read, the SDK cannot check whether a new tag's key is free, or it cannot
 *   read the repository's latest commit (`reason: "not_found"`, `"invalid"`, or `"unavailable"`);
 *   or the stored Collection is not a valid `org.hypercerts.collection` record (`reason:
 *   "invalid"`). Nothing was written.
 * @throws {@link RecordAlreadyExistsError} A new vocabulary tag's `<category>.<key>` is already
 *   taken. Nothing is uploaded or written.
 * @throws {@link ServiceAuthError} For organization writes through CGS, the signed-in account's PDS
 *   could not issue a service-auth token.
 * @throws {@link WriteRejectedError} The PDS or CGS rejected the write — including
 *   `code: "InvalidSwap"` when `collection.cid` does not match, the Collection (or repo, when also
 *   creating new records) changed concurrently, or an item of `items` that kept its stored
 *   reference was re-pinned or removed, or another writer listed a record the call read as not
 *   listed, meanwhile. Nothing was written. Without a pinned `collection.cid`, call again to read
 *   afresh; a stale `collection.cid` fails again, so call again without it, or with the
 *   Collection's current CID.
 *   With a `swapCommit` you passed, `InvalidSwap` also means the repository is no longer at it:
 *   calling again with it fails again, so pass a current one.
 * @throws {@link WriteOutcomeUnknownError} No usable answer came back. Check `attempted` before
 *   retrying.
 * @throws {@link WriteResultMismatchError} The PDS reported different URIs or CIDs than computed.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 *   64 bytes or, for a `did:key` signer, does not verify. Nothing was written; blobs uploaded earlier in
 *   the call stay uploaded.
 * @throws {@link Error} The client is not authenticated, or a blob upload failed.
 *
 * @remarks
 * The record's `createdVia` signature is replaced: see {@link CreateSDKContextOptions.signer}.
 *
 * `{ uri }` values in `description`, `location`, `tags` and `items` are strong references: each
 * record is read to pin its current CID, except an item `{ uri }` that the Collection already
 * lists, which keeps the CID of the stored item it is matched with and is not read again. URL
 * strings in `avatar` and `banner` are stored as given and never fetched.
 *
 * `items` stores the list you pass as given, in that order and without removing duplicates; how its
 * entries are matched with the stored items, for the weights, CIDs and fields they keep, is
 * described at {@link UpdateCollectionInput.items}. The items are validated before anything is
 * uploaded or written (their shape, the 1,000 limit and an item that is the Collection itself
 * before any request; the limit of 200 records in one write, for new records, after the first read
 * of the Collection). If another writer changes the stored reference of an item that kept it,
 * removes that item, or lists a record the call read as not listed, while the call runs, the call
 * fails with `InvalidSwap` and writes nothing.
 *
 * When the call only updates fields on the Collection itself (no new `location`, `tags` or inline
 * items created), it sends a single `putRecord` guarded by `swapRecord` so unrelated writes to the
 * repository do not conflict. When it also creates a new `location`, `tags` or inline items
 * (`{ activity }`, `{ feature }`, `{ collection }`), it sends one atomic `applyWrites` guarded by
 * `swapCommit` on the account's own PDS. Through CGS, a call that creates new records is one
 * `applyWrites` with no per-record check and no default `swapCommit`: pass `swapCommit`
 * ({@link WriteOptions}) to guard it.
 *
 * `Blob`/`File` values (`avatar`, `banner`, a new location's `{ blob }`) are uploaded before the
 * write and are not rolled back if it fails; see {@link uploadBlob}. A `TypedBlobRef` in `avatar`,
 * `banner` or a nested media field reuses a blob that must already exist in the repository written
 * to, is validated against the field's lexicon limits before the write, and skips the upload.
 * Same-repository reuse only: no cross-repository fetch or copy is attempted, and a missing blob
 * surfaces the underlying PDS/CGS write error. The Collection is read first,
 * and read again when the call uploads blobs or has other records to read or create (a `{ uri }`
 * reference that is not an item the Collection already lists, a new location, tag or item); a call
 * with none of those, for example one that only changes the title or reorders the stored items,
 * reads once. `collection.cid` is checked on every read, so a change that lands during
 * the uploads fails after the blobs are uploaded. Without it, the fields you did not pass are taken
 * from the last read, and the check on the Collection itself fails only if it changes after that
 * read. When the call creates records in the account's own repository, the one atomic write is
 * also guarded by the repository's latest commit, so any write to the repository since then fails
 * it with `InvalidSwap`, even when the Collection is unchanged.
 *
 * @example
 * ```ts
 * import { updateCollection } from "@hypercerts-org/sdk/collection";
 *
 * // `context` comes from createSDKContext; `created` came from createCollection.
 * const updated = await updateCollection(context, {
 *   collection: { uri: created.uri, cid: created.cid },
 *   title: "Updated title",
 *   shortDescription: null, // clears the summary and any stale shortDescriptionFacets
 * });
 * ```
 *
 * @example Replacing the items: reorder, reweight, add and remove in one call
 * ```ts
 * import { updateCollection } from "@hypercerts-org/sdk/collection";
 *
 * // `context` comes from createSDKContext; `created` came from createCollection with weighted items.
 * const updated = await updateCollection(context, {
 *   collection: { uri: created.uri, cid: created.cid },
 *   items: [
 *     // Keeps the weight this item has in the Collection.
 *     { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e9" },
 *     // Sets a weight.
 *     { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e8", weight: "3" },
 *     // Removes the weight this item has.
 *     { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7f1", weight: null },
 *   ], // any other item is removed; `items: null` removes the field, `items: []` empties the list
 * });
 * ```
 */
export async function updateCollection(
  context: SDKContext,
  input: UpdateCollectionInput,
  options?: WriteOptions,
): Promise<UpdateCollectionResult> {
  return runRecordPatch(context, COLLECTION_PATCH_SPEC, input, options, planCollectionPatch);
}

function planCollectionPatch(build: BuildContext, parsed: ParsedCollectionUpdate) {
  const metaSlots = planCollectionMetadataSlots(build, parsed);
  const items = planItems(build, parsed);
  return {
    slots: collectSlots(
      metaSlots.descriptionSlot,
      metaSlots.locationSlot,
      metaSlots.tagSlots,
      items?.map((item) => item.slot),
    ),
    media: {
      avatar: [parsed.avatar, "image"] as const,
      banner: [parsed.banner, "largeImage"] as const,
    },
    // An item `{ uri }` the Collection already lists keeps its stored reference and is not read.
    knownRefs: items && ((current: collection.Main) => storedItemRefs(items, current)),
    buildRecord: (
      current: collection.Main,
      media: { readonly avatar?: unknown; readonly banner?: unknown },
      _extra: undefined,
      refOf: PatchResolution["refOf"],
      skipSlots: boolean,
    ) =>
      withPatchedItems(
        buildPatchedCollectionMetadata(
          "updateCollection",
          "Collection",
          current,
          parsed,
          metaSlots,
          {
            media,
            refOf,
            skipSlots,
          },
        ),
        current,
        parsed.items,
        items,
        { refOf, skipSlots },
      ),
    toResult: (
      written: StrongRef,
      created: Parameters<typeof summariseCollectionMetadata>[1],
      refOf: Parameters<typeof summariseCollectionMetadata>[2],
    ): UpdateCollectionResult => ({
      ...written,
      ...summariseCollectionMetadata(metaSlots, created, refOf),
      ...compact({ items: items?.map((item) => item.result(created, refOf)) }),
    }),
  };
}

// The items to store, validated and planned like the items of `createCollection`, without sending a
// request, so a bad item fails before anything is read or uploaded.
function planItems(
  build: BuildContext,
  parsed: ParsedCollectionUpdate,
): readonly PlannedReplacementItem[] | undefined {
  if (parsed.items === undefined || parsed.items === null) return undefined;
  const planned = parsed.items.map((item, i) =>
    planReplacementItem(build, `input.items[${i}]`, item),
  );
  assertNoSelfItem(build, parsed.collection.uri, parsed.items, "input.items");
  return planned;
}

// Puts the `items` of the update on `record`, which holds the stored list: `null` removes the field
// and a list becomes the stored list, in order. In the preview before the uploads (`skipSlots`) the
// stored list stands in, as no reference is known yet.
function withPatchedItems(
  record: Omit<collection.Main, "$type">,
  current: collection.Main,
  input: ParsedCollectionUpdate["items"],
  planned: readonly PlannedReplacementItem[] | undefined,
  { refOf, skipSlots }: Pick<PatchResolution, "refOf" | "skipSlots">,
): Omit<collection.Main, "$type"> {
  if (input === null) {
    const { items: _removed, ...rest } = record;
    return rest;
  }
  if (planned === undefined || skipSlots || refOf === undefined) return record;
  return { ...record, items: replacementItems(current.items ?? [], planned, refOf) };
}
