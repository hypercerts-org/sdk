import { l } from "@atproto/lex";
import * as collection from "@hypercerts-org/lexicon/org/hypercerts/collection";
import type { SDKContext } from "../context.js";
import { compact, nullableMedia, nullableText, optionalText } from "../internal/input.js";
import {
  type LeafletDocument,
  patchedLongDescription,
  planNullableLongDescription,
} from "../internal/long-description.js";
import type { MediaPatch } from "../internal/media.js";
import { resolvePatchedMedia } from "../internal/media.js";
import {
  collectSlots,
  planPatchedSlot,
  planPatchedSlots,
  preparePatchWrites,
  resolvePatchedSlot,
  resolvePatchedSlots,
} from "../internal/patch.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import { assertHasPatchField, assertValidPatchPreview } from "../internal/singleton.js";
import {
  type ExistingRecord,
  type ReferenceOf,
  recordRef,
  resultOf,
  type SupportingRecordRef,
} from "../internal/slots.js";
import { type LocationInput, locationKind } from "../location/create-location.js";
import {
  type CreateVocabularyTagResult,
  type VocabularyTagInput,
  vocabularyTagKind,
} from "../tag/build-tag.js";
import type { WriteOptions } from "../write-options.js";
import {
  type CollectionTarget,
  collectionMutationSchema,
  readOwnCollection,
  startCollection,
  submitCollectionUpdate,
} from "./collection-record.js";

/**
 * The fields to change on an existing `org.hypercerts.collection` record.
 *
 * @remarks
 * Omitted (`undefined`) fields keep their existing values; `null` removes an optional field.
 * `type`, `items`, `createdAt`, `signatures` and any extra fields on the stored record are always
 * preserved untouched. To change `items`, use {@link addCollectionItems},
 * {@link removeCollectionItems} or {@link addActivityToCollection}.
 *
 * When `shortDescription` changes or is cleared and `shortDescriptionFacets` is omitted, any
 * existing `shortDescriptionFacets` are removed so stale byte offsets are not left behind.
 */
export interface UpdateCollectionInput {
  /**
   * The Collection to update: `{ uri, cid? }`. Pass `{ uri: created.uri, cid: created.cid }`
   * rather than the full result of {@link createCollection}.
   */
  collection: CollectionTarget;
  /** The new display name. At most 800 characters and 80 graphemes. Required on the record, so cannot be `null`. */
  title?: string | undefined;
  /** A new summary (at most 3000 characters and 300 graphemes), or `null` to clear it. */
  shortDescription?: string | null | undefined;
  /**
   * Rich-text annotations of `shortDescription`, or `null` to clear them. Omitted when
   * `shortDescription` changes or is cleared: existing facets are cleared automatically.
   */
  shortDescriptionFacets?: collection.Main["shortDescriptionFacets"] | null | undefined;
  /**
   * A new long description (plain text, a {@link LeafletDocument}, or `{ uri }` of an existing
   * record of any type), or `null` to clear it.
   */
  description?: string | LeafletDocument | ExistingRecord | null | undefined;
  /** Languages as BCP-47 tags (up to three), or `null` to clear them. */
  langs?: readonly string[] | null | undefined;
  /**
   * A new avatar: an image `Blob` or `File` (JPEG, PNG or WebP, up to 5 MB) that the SDK uploads,
   * a URL string stored as it is, or `null` to clear it.
   */
  avatar?: MediaPatch;
  /**
   * A new banner: an image `Blob` or `File` (JPEG, PNG or WebP, up to 10 MB) that the SDK uploads,
   * a URL string stored as it is, or `null` to clear it.
   */
  banner?: MediaPatch;
  /** A new location, `{ uri }` of an existing location, or `null` to clear it. */
  location?: LocationInput | ExistingRecord | null | undefined;
  /**
   * Replacement vocabulary tags (at most 20, each a new tag or `{ uri }` of an existing one), or
   * `null` to clear `tags`.
   */
  tags?: readonly (VocabularyTagInput | ExistingRecord)[] | null | undefined;
}

/**
 * The result of {@link updateCollection}: the updated Collection's URI and new CID, plus any
 * `location` or `tags` set by the call.
 */
export interface UpdateCollectionResult extends StrongRef {
  /** Present when the call set `location` to a new or existing location (absent when omitted or cleared). */
  location?: SupportingRecordRef;
  /** Present when the call set `tags` to an array (absent when omitted or cleared). */
  tags?: readonly CreateVocabularyTagResult[];
}

const MAX_COLLECTION_TAGS = 20;

const updateCollectionSpec = {
  operation: "updateCollection",
  schema: collectionMutationSchema({
    title: optionalText,
    shortDescription: nullableText,
    shortDescriptionFacets: l.optional(l.nullable(l.array(l.unknown()))),
    description: l.optional(l.nullable(l.unknown())),
    langs: l.optional(l.nullable(l.array(l.string()))),
    avatar: nullableMedia,
    banner: nullableMedia,
    location: l.optional(l.nullable(l.unknown())),
    tags: l.optional(l.nullable(l.array(l.unknown(), { maxLength: MAX_COLLECTION_TAGS }))),
  }),
};

type ParsedUpdateInput = l.InferOutput<typeof updateCollectionSpec.schema>;

const PATCH_FIELDS = [
  "title",
  "shortDescription",
  "shortDescriptionFacets",
  "description",
  "langs",
  "avatar",
  "banner",
  "location",
  "tags",
] as const;

/**
 * Updates metadata on an existing `org.hypercerts.collection` record in the signed-in account's
 * repository (or an organization's with `{ repo: orgDid }`), preserving `type`, `items`,
 * `createdAt`, `signatures` and any untouched fields.
 *
 * @param context - SDK context from {@link createSDKContext}, with an authenticated client.
 * @param input - The Collection target `{ uri, cid? }` and at least one field to update or clear
 *   (`null` clears an optional field; omitted fields stay as they are).
 * @param options - Optional write options. Pass `{ repo: orgDid }` to update a Collection in an
 *   organization's repository through the Certified Group Service.
 * @returns The Collection's URI and new CID, plus `location` and `tags` when set by the call.
 *
 * @throws {@link TypeError} Invalid input, no fields to update, invalid blob size/type, more than
 *   20 tags, duplicate new tag keys, a URI that is not an `org.hypercerts.collection` record or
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
 *   `code: "InvalidSwap"` when `collection.cid` does not match or the Collection (or repo, when
 *   also creating a new location or tags) changed concurrently. Nothing was written. Without a
 *   pinned `collection.cid`, call again to read afresh; a stale `collection.cid` fails again, so
 *   call again without it, or with the Collection's current CID.
 * @throws {@link WriteOutcomeUnknownError} No usable answer came back. Check `attempted` before
 *   retrying.
 * @throws {@link WriteResultMismatchError} The PDS reported different URIs or CIDs than computed.
 * @throws {@link PartialWriteError} For organization writes through CGS creating a new location or
 *   tags, a later request failed after at least one record landed. Nothing is rolled back.
 * @throws {@link Error} The client is not authenticated, or a blob upload failed.
 *
 * @remarks
 * `{ uri }` values in `description`, `location` and `tags` are strong references: each record is
 * read to pin its current CID. URL strings in `avatar` and `banner` are stored as given and never
 * fetched.
 *
 * When the call only updates fields on the Collection itself (no new `location` or `tags` created),
 * it sends a single `putRecord` guarded by `swapRecord` so unrelated writes to the repository do
 * not conflict. When it also creates a new `location` or `tags`, it sends one atomic `applyWrites`
 * guarded by `swapCommit` on the account's own PDS. For organization writes through CGS
 * (`{ repo: orgDid }`), writes are sent one record per request without `swapCommit` (though
 * `swapRecord` still guards the Collection update itself, and a mid-batch failure throws
 * {@link PartialWriteError}).
 *
 * `Blob`/`File` values (`avatar`, `banner`, a new location's `{ blob }`) are uploaded before the
 * write and are not rolled back if it fails; see {@link uploadBlob}. The Collection is read before
 * the uploads and again before the write, and `collection.cid` is checked both times, so a change
 * that lands during the uploads fails after the blobs are uploaded.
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
 */
export async function updateCollection(
  context: SDKContext,
  input: UpdateCollectionInput,
  options?: WriteOptions,
): Promise<UpdateCollectionResult> {
  const { build, parsed, rkey } = startCollection(context, updateCollectionSpec, input, options);
  assertHasPatchField(build, parsed, PATCH_FIELDS);
  const descriptionSlot = planNullableLongDescription(
    build,
    "input.description",
    parsed.description,
  );
  const locationSlot = planPatchedSlot(build, "input.location", parsed.location, locationKind);
  const tagSlots = planPatchedSlots(build, "input.tags", parsed.tags, vocabularyTagKind);
  const refs = { descriptionSlot, locationSlot, tagSlots };

  const { state, media, created, refOf, head } = await preparePatchWrites({
    build,
    slots: collectSlots(descriptionSlot, locationSlot, tagSlots),
    media: {
      avatar: [parsed.avatar, "image"],
      banner: [parsed.banner, "largeImage"],
    },
    read: ({ afterUploads }) => readOwnCollection(build, parsed.collection, afterUploads),
    validatePreview: (initial) =>
      assertValidPatchPreview(
        build,
        collection.main,
        "Collection",
        buildPatchedRecord(initial.current, parsed, refs, {}, undefined, true),
      ),
  });

  const nextRecord = buildPatchedRecord(state.current, parsed, refs, media, refOf, false);
  const updated = await submitCollectionUpdate(
    build,
    nextRecord,
    rkey,
    state.stored.ref.cid,
    [...created.values()],
    head,
  );

  return {
    ...updated.ref,
    ...compact({
      location: locationSlot && recordRef(locationSlot, created, refOf),
      tags: tagSlots?.map((tag) => resultOf<CreateVocabularyTagResult>(tag, created, refOf)),
    }),
  };
}

// Facets index into `shortDescription`, so they survive only when neither changed: given facets
// are taken as they are, and any change to or removal of the summary drops the stored ones.
function patchedFacets(
  current: collection.Main,
  parsed: ParsedUpdateInput,
  shortDescription: string | undefined,
): collection.Main["shortDescriptionFacets"] {
  if (parsed.shortDescriptionFacets !== undefined) {
    return (parsed.shortDescriptionFacets ??
      undefined) as collection.Main["shortDescriptionFacets"];
  }
  if (parsed.shortDescription === null || shortDescription !== current.shortDescription) {
    return undefined;
  }
  return current.shortDescriptionFacets;
}

function buildPatchedRecord(
  current: collection.Main,
  parsed: ParsedUpdateInput,
  plan: {
    readonly descriptionSlot: ReturnType<typeof planNullableLongDescription>;
    readonly locationSlot: ReturnType<typeof planPatchedSlot>;
    readonly tagSlots: ReturnType<typeof planPatchedSlots>;
  },
  media: { readonly avatar?: unknown; readonly banner?: unknown },
  refOf: ReferenceOf | undefined,
  skipSlots: boolean,
): Omit<collection.Main, "$type"> {
  const { $type: _type, ...existing } = current;
  const shortDescription =
    parsed.shortDescription === undefined
      ? current.shortDescription
      : (parsed.shortDescription ?? undefined);
  const shortDescriptionFacets = patchedFacets(current, parsed, shortDescription);
  if (shortDescriptionFacets?.length && shortDescription === undefined) {
    throw new TypeError(
      "updateCollection: input.shortDescriptionFacets is given, but the Collection would have no shortDescription for the facets to point into. Pass shortDescription too, or leave the facets out. Nothing was written.",
    );
  }
  const langs = parsed.langs === undefined ? current.langs : (parsed.langs ?? undefined);

  return compact({
    ...existing,
    title: parsed.title ?? current.title,
    shortDescription,
    shortDescriptionFacets,
    description: patchedLongDescription(
      parsed.description,
      current.description,
      plan.descriptionSlot,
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
    location: resolvePatchedSlot(
      parsed.location,
      current.location,
      plan.locationSlot,
      refOf,
      skipSlots,
    ),
    tags: resolvePatchedSlots(parsed.tags, current.tags, plan.tagSlots, refOf, skipSlots),
  }) as Omit<collection.Main, "$type">;
}
