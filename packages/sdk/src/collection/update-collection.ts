import { l, type UriString } from "@atproto/lex";
import * as collection from "@hypercerts-org/lexicon/org/hypercerts/collection";
import * as defs from "@hypercerts-org/lexicon/org/hypercerts/defs";
import type { SDKContext } from "../context.js";
import type { BuildContext } from "../internal/build-context.js";
import { describeError } from "../internal/describe.js";
import { blobOrUrl, compact, isBlob, optionalText } from "../internal/input.js";
import {
  type LeafletDocument,
  longDescriptionValue,
  planLongDescription,
} from "../internal/long-description.js";
import { assertWithinLimits, mediaValue } from "../internal/media.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import {
  type ExistingRecord,
  prepareSlots,
  type ReferenceOf,
  recordRef,
  resultOf,
  type Slot,
  type SupportingRecordRef,
  toSlot,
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
  avatar?: Blob | string | null | undefined;
  /**
   * A new banner: an image `Blob` or `File` (JPEG, PNG or WebP, up to 10 MB) that the SDK uploads,
   * a URL string stored as it is, or `null` to clear it.
   */
  banner?: Blob | string | null | undefined;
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
const nullableText = l.optional(l.nullable(l.string()));
const nullableMedia = l.optional(l.nullable(blobOrUrl));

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

interface PlannedUpdateFields {
  readonly descriptionSlot: Slot | undefined;
  readonly locationSlot: Slot | undefined;
  readonly tagSlots: readonly Slot[] | undefined;
  readonly slots: readonly Slot[];
  readonly uploadsBlobs: boolean;
}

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
  const plan = planUpdateFields(build, parsed);

  let state = await readOwnCollection(build, parsed.collection);

  const hasNetworkWork = plan.slots.length > 0 || plan.uploadsBlobs;
  if (hasNetworkWork) {
    // Reject bad scalar fields (for example an oversized title or langs) before resolving/creating
    // supporting records or uploading blobs.
    validateDirectFields(build, state.current, parsed);
  }

  // Prepare supporting slots first so unreadable `{ uri }` refs, duplicate/taken tag keys, or
  // invalid new locations fail before `avatar`/`banner` blobs are uploaded.
  const prepared =
    plan.slots.length > 0
      ? await prepareSlots(build, plan.slots, { checkKeys: true, otherWrites: 1 })
      : undefined;
  const uploaded = await uploadMediaFields(build, parsed);

  const created = prepared?.created ?? new Map();
  const refOf: ReferenceOf = prepared?.refOf ?? missingRef;
  const head = created.size === 0 ? undefined : await build.target.readHead();

  if (hasNetworkWork) {
    state = await readOwnCollection(build, parsed.collection, build.uploads.size > 0);
  }

  const nextRecord = buildPatchedRecord(state.current, parsed, plan, uploaded, refOf);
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
      location: plan.locationSlot && recordRef(plan.locationSlot, created, refOf),
      tags: plan.tagSlots?.map((tag) => resultOf<CreateVocabularyTagResult>(tag, created, refOf)),
    }),
  };
}

function planUpdateFields(build: BuildContext, parsed: ParsedUpdateInput): PlannedUpdateFields {
  if (!PATCH_FIELDS.some((field) => parsed[field] !== undefined)) {
    throw new TypeError(
      `${build.operation}: input must set at least one field to update (${PATCH_FIELDS.join(", ")}). Nothing was sent.`,
    );
  }
  if (isBlob(parsed.avatar)) assertWithinLimits(build, "input.avatar", parsed.avatar, "image");
  if (isBlob(parsed.banner)) assertWithinLimits(build, "input.banner", parsed.banner, "largeImage");

  const descriptionSlot =
    parsed.description === undefined || parsed.description === null
      ? undefined
      : planLongDescription(build, "input.description", parsed.description);
  const locationSlot =
    parsed.location === undefined || parsed.location === null
      ? undefined
      : toSlot(build, "input.location", parsed.location, locationKind, false);
  const tagSlots =
    parsed.tags === undefined || parsed.tags === null
      ? undefined
      : parsed.tags.map((tag, i) =>
          toSlot(build, `input.tags[${i}]`, tag, vocabularyTagKind, false),
        );

  const slots: Slot[] = [
    ...(descriptionSlot === undefined ? [] : [descriptionSlot]),
    ...(locationSlot === undefined ? [] : [locationSlot]),
    ...(tagSlots ?? []),
  ];
  return {
    descriptionSlot,
    locationSlot,
    tagSlots,
    slots,
    uploadsBlobs: isBlob(parsed.avatar) || isBlob(parsed.banner),
  };
}

function validateDirectFields(
  build: BuildContext,
  current: collection.Main,
  parsed: ParsedUpdateInput,
): void {
  const preview = applyScalarFields(current, parsed, {
    avatar:
      typeof parsed.avatar === "string"
        ? defs.uri.build({ uri: parsed.avatar as UriString })
        : undefined,
    banner:
      typeof parsed.banner === "string"
        ? defs.uri.build({ uri: parsed.banner as UriString })
        : undefined,
    skipBlobs: true,
  });
  const checked = collection.main.safeValidate(collection.main.build(preview));
  if (!checked.success) {
    throw new TypeError(
      `${build.operation}: the updated Collection is not a valid ${collection.main.$type} record: ${describeError(checked.reason)}. No record was written.`,
      { cause: checked.reason },
    );
  }
}

interface ResolvedMedia {
  readonly avatar: collection.Main["avatar"] | undefined;
  readonly banner: collection.Main["banner"] | undefined;
}

async function uploadMediaFields(
  build: BuildContext,
  parsed: ParsedUpdateInput,
): Promise<ResolvedMedia> {
  const [avatar, banner] = await Promise.all([
    parsed.avatar === undefined || parsed.avatar === null
      ? undefined
      : mediaValue(build, "input.avatar", parsed.avatar, "image"),
    parsed.banner === undefined || parsed.banner === null
      ? undefined
      : mediaValue(build, "input.banner", parsed.banner, "largeImage"),
  ]);
  return { avatar, banner };
}

function buildPatchedRecord(
  current: collection.Main,
  parsed: ParsedUpdateInput,
  plan: PlannedUpdateFields,
  uploaded: ResolvedMedia,
  refOf: ReferenceOf,
): Omit<collection.Main, "$type"> {
  const base = applyScalarFields(current, parsed, {
    avatar: uploaded.avatar,
    banner: uploaded.banner,
    skipBlobs: false,
  });
  const description = patchedField(parsed.description, current.description, (input) =>
    longDescriptionValue(input, plan.descriptionSlot, refOf),
  );
  const location = patchedField(
    parsed.location,
    current.location,
    () => plan.locationSlot && refOf(plan.locationSlot),
  );
  const tags = patchedField(parsed.tags, current.tags, () => plan.tagSlots?.map(refOf));

  return compact({ ...base, description, location, tags }) as Omit<collection.Main, "$type">;
}

function applyScalarFields(
  current: collection.Main,
  parsed: ParsedUpdateInput,
  media: {
    readonly avatar: collection.Main["avatar"] | null | undefined;
    readonly banner: collection.Main["banner"] | null | undefined;
    readonly skipBlobs: boolean;
  },
): Omit<collection.Main, "$type"> {
  const { $type: _type, ...existing } = current;
  const shortDescription =
    parsed.shortDescription === undefined
      ? current.shortDescription
      : (parsed.shortDescription ?? undefined);
  const shortDescriptionFacets = patchedFacets(current, parsed, shortDescription);
  if (shortDescriptionFacets?.length && shortDescription === undefined) {
    throw new TypeError(
      `updateCollection: input.shortDescriptionFacets is given, but the Collection would have no shortDescription for the facets to point into. Pass shortDescription too, or leave the facets out. Nothing was written.`,
    );
  }
  const langs = parsed.langs === undefined ? current.langs : (parsed.langs ?? undefined);

  const avatar = resolvePatchedMedia(parsed.avatar, current.avatar, media.avatar, media.skipBlobs);
  const banner = resolvePatchedMedia(parsed.banner, current.banner, media.banner, media.skipBlobs);

  // When running the pre-upload preview, inline non-URI descriptions (strings and Leaflet docs)
  // are validated too; `{ uri }` descriptions wait for slot resolution.
  const description = previewDescription(parsed.description, current.description, media.skipBlobs);

  return compact({
    ...existing,
    title: parsed.title ?? current.title,
    shortDescription,
    shortDescriptionFacets,
    description,
    langs: langs === undefined ? undefined : [...langs],
    avatar,
    banner,
  }) as Omit<collection.Main, "$type">;
}

// What a field of the update becomes: `undefined` keeps the stored value, `null` removes it, and
// anything else is whatever `compute` makes of it.
function patchedField<TInput, TStored>(
  input: TInput | null | undefined,
  current: TStored | undefined,
  compute: (input: TInput) => TStored | undefined,
): TStored | undefined {
  if (input === undefined) return current;
  if (input === null) return undefined;
  return compute(input);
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

// The description for the pre-upload check: an inline one (a string or a Leaflet document) is
// built so it is validated too, while a `{ uri }` waits for slot resolution and keeps the stored
// value for now.
function previewDescription(
  input: ParsedUpdateInput["description"],
  current: collection.Main["description"],
  skipBlobs: boolean,
): collection.Main["description"] {
  if (input === null) return undefined;
  const inline = input !== undefined && (typeof input === "string" || "$type" in (input as object));
  if (skipBlobs && inline) return longDescriptionValue(input, undefined, missingRef);
  return current;
}

function resolvePatchedMedia<T>(
  input: Blob | string | null | undefined,
  current: T | undefined,
  resolved: T | null | undefined,
  skipBlobs: boolean,
): T | undefined {
  if (input === undefined) return current;
  if (input === null) return undefined;
  return skipBlobs && isBlob(input) ? current : (resolved ?? undefined);
}

function missingRef(): never {
  throw new Error("updateCollection: attempted to resolve a reference without prepared slots.");
}
