import * as collection from "@hypercerts-org/lexicon/org/hypercerts/collection";
import type { SDKContext } from "../context.js";
import type { BuildContext } from "../internal/build-context.js";
import type { LeafletDocument } from "../internal/long-description.js";
import type { MediaPatch } from "../internal/media.js";
import { collectSlots } from "../internal/patch.js";
import { createRecordPatchSpec, runRecordPatch } from "../internal/record-update.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import type { ExistingRecord, SupportingRecordRef } from "../internal/slots.js";
import type { LocationInput } from "../location/create-location.js";
import type { VocabularyTagEntryResult, VocabularyTagInput } from "../tag/build-tag.js";
import type { WriteOptions } from "../write-options.js";
import {
  buildPatchedCollectionMetadata,
  collectionMetadataSchemaFields,
  type ParsedCollectionMetadata,
  type PatchResolution,
  planCollectionMetadataSlots,
  type RecordTarget,
  summariseCollectionMetadata,
} from "./collection-record.js";

/**
 * The fields to change on an existing `org.hypercerts.collection` record.
 *
 * @remarks
 * Omitted (`undefined`) fields keep their existing values; `null` removes an optional field.
 * `type`, `items`, `createdAt`, other `signatures` and any extra fields on the stored record are
 * always preserved untouched; the stored `createdVia` is replaced, see {@link updateCollection}. To
 * change `items`, use {@link addCollectionItems}, {@link removeCollectionItems} or
 * {@link addActivityToCollection}.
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
   * a URL string stored as it is, or `null` to clear it.
   */
  avatar?: MediaPatch;
  /**
   * A new banner: an image `Blob` or `File` (JPEG, PNG or WebP, up to 10 MB) that the SDK uploads,
   * a URL string stored as it is, or `null` to clear it.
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
   * A new long description (plain text, a {@link LeafletDocument}, or `{ uri }` of an existing
   * record of any type), or `null` to clear it.
   */
  description?: string | LeafletDocument | ExistingRecord | null | undefined;
  /** Languages as BCP-47 tags (up to three), or `null` to clear them. */
  langs?: readonly string[] | null | undefined;
  /** A new location, `{ uri }` of an existing location, or `null` to clear it. */
  location?: LocationInput | ExistingRecord | null | undefined;
  /**
   * Replacement vocabulary tags (at most 20, each a new tag or `{ uri }` of an existing one), or
   * `null` to clear `tags`. `[]` stores an empty list; only `null` removes the field.
   */
  tags?: readonly (VocabularyTagInput | ExistingRecord)[] | null | undefined;
}

/**
 * The result of {@link updateCollection}: the updated Collection's URI and new CID, plus any
 * `description`, `location` or `tags` set by the call.
 */
export interface UpdateCollectionResult extends StrongRef {
  /** Present when the call set `description` to `{ uri }` (`created: false`). */
  description?: SupportingRecordRef;
  /** Present when the call set `location` to a new or existing location (absent when omitted or cleared). */
  location?: SupportingRecordRef;
  /** Present when the call set `tags` to an array (absent when omitted or cleared). */
  tags?: readonly VocabularyTagEntryResult[];
}

const COLLECTION_PATCH_SPEC = createRecordPatchSpec({
  operation: "updateCollection",
  schema: collection.main,
  noun: "Collection",
  targetField: "collection",
  required: ["title"],
  fields: collectionMetadataSchemaFields,
});

/**
 * Updates metadata on an existing `org.hypercerts.collection` record in the signed-in account's
 * repository (or an organization's with `{ repo: orgDid }`), preserving `type`, `items`,
 * `createdAt`, other `signatures` and any untouched fields.
 *
 * @param context - SDK context from {@link createSDKContext}, with an authenticated client or, for
 *   `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and no
 *   client.
 * @param input - The Collection target `{ uri, cid? }` and at least one field to update or clear
 *   (`null` clears an optional field; omitted fields stay as they are). Fails if the record
 *   changed since it was read.
 * @param options - Optional write options. Pass `{ repo: orgDid }` to update a Collection in an
 *   organization's repository through the Certified Group Service.
 * @returns The Collection's URI and new CID, plus `description`, `location` and `tags` when set by
 *   the call.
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
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 *   64 bytes or, for a `did:key` signer, does not verify. Nothing was written; blobs uploaded earlier in
 *   the call stay uploaded.
 * @throws {@link Error} The client is not authenticated, or a blob upload failed.
 *
 * @remarks
 * Signatures: the Collection's `createdVia` signature signed the version that was read, so it no
 * longer verifies and is removed, whether or not the context has a `signer`. With a `signer` (see
 * {@link createSDKContext}) a new one, for the updated Collection, is signed before the write and
 * appended. Other entries in `signatures` (`#inline` signatures, references to proof records) are
 * kept as they were and are not checked: if they signed the earlier version, they no longer verify
 * either. Records the call creates, such as a new location, are signed like any record this SDK creates.
 *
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
 * write and are not rolled back if it fails; see {@link uploadBlob}. The Collection is read first,
 * and read again when the call uploads blobs or has other records to read or create (a `{ uri }`
 * reference, a new location or tag); a call with none of those, for example one that only changes
 * the title, reads once. `collection.cid` is checked on every read, so a change that lands during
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
 */
export async function updateCollection(
  context: SDKContext,
  input: UpdateCollectionInput,
  options?: WriteOptions,
): Promise<UpdateCollectionResult> {
  return runRecordPatch(context, COLLECTION_PATCH_SPEC, input, options, planCollectionPatch);
}

function planCollectionPatch(build: BuildContext, parsed: ParsedCollectionMetadata) {
  const metaSlots = planCollectionMetadataSlots(build, parsed);
  return {
    slots: collectSlots(metaSlots.descriptionSlot, metaSlots.locationSlot, metaSlots.tagSlots),
    media: {
      avatar: [parsed.avatar, "image"] as const,
      banner: [parsed.banner, "largeImage"] as const,
    },
    buildRecord: (
      current: collection.Main,
      media: { readonly avatar?: unknown; readonly banner?: unknown },
      _extra: undefined,
      refOf: PatchResolution["refOf"],
      skipSlots: boolean,
    ) =>
      buildPatchedCollectionMetadata("updateCollection", "Collection", current, parsed, metaSlots, {
        media,
        refOf,
        skipSlots,
      }),
    toResult: (
      written: StrongRef,
      created: Parameters<typeof summariseCollectionMetadata>[1],
      refOf: Parameters<typeof summariseCollectionMetadata>[2],
    ): UpdateCollectionResult => ({
      ...written,
      ...summariseCollectionMetadata(metaSlots, created, refOf),
    }),
  };
}
