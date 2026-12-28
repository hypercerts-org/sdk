import * as feature from "@hypercerts-org/lexicon/org/hypercerts/entity/feature";
import type { SDKContext } from "../context.js";
import {
  compact,
  MAX_TAGS,
  nullableStringList,
  nullableText,
  nullableUnknown,
  nullableUnknownArray,
  optionalText,
} from "../internal/input.js";
import {
  type LeafletDocument,
  patchedLongDescription,
  planNullableLongDescription,
} from "../internal/long-description.js";
import * as patch from "../internal/patch.js";
import type { RecordTarget } from "../internal/record-target.js";
import { createRecordPatchSpec, runRecordPatch } from "../internal/record-update.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import {
  type ExistingRecord,
  recordRef,
  resultOf,
  type SupportingRecordRef,
} from "../internal/slots.js";
import { type LocationInput, locationKind } from "../location/create-location.js";
import {
  type VocabularyTagEntryResult,
  type VocabularyTagInput,
  vocabularyTagKind,
} from "../tag/build-tag.js";
import type { WriteOptions } from "../write-options.js";

/**
 * The fields to change on an existing `org.hypercerts.entity.feature` record.
 *
 * @remarks
 * Omitted (`undefined`) fields keep their existing values, `createdAt` and any extra fields on the
 * stored record included; `null` removes an optional field. The fields are those of
 * {@link FeatureInput}.
 */
export interface UpdateFeatureInput {
  /**
   * The Feature to update: `{ uri, cid? }`. Pass `{ uri: created.uri, cid: created.cid }` rather
   * than the full result of {@link createFeature}.
   */
  feature: RecordTarget;
  /**
   * The new coarse kind of subject: `zone` or `stratum`. Other values are accepted. At most 64
   * characters. `null` clears it.
   */
  type?: string | null | undefined;
  /** The new display name. At most 800 characters and 80 graphemes. Required on the record, so cannot be `null`. */
  title?: string | undefined;
  /**
   * A new long description: plain text, a {@link LeafletDocument}, or `{ uri }` of an existing
   * record of any type, stored as a reference to it; or `null` to clear it. As in
   * {@link createFeature}.
   */
  description?: string | LeafletDocument | ExistingRecord | null | undefined;
  /** Languages of the text fields as BCP-47 tags (up to three), or `null` to clear them. */
  langs?: readonly string[] | null | undefined;
  /**
   * Replacement published spatial representations, at most 1000, **most preferred first**: each
   * entry is the data of a new location or `{ uri }` of an existing one. The list replaces the
   * stored one, in that order, and nothing is deduplicated. `[]` stores an empty list; `null`
   * removes the field.
   */
  locations?: readonly (LocationInput | ExistingRecord)[] | null | undefined;
  /**
   * Replacement vocabulary tags, at most 20, each the data of a new vocabulary tag or `{ uri }` of
   * an existing one. The list replaces the stored one. `[]` stores an empty list; `null` removes
   * the field.
   */
  tags?: readonly (VocabularyTagInput | ExistingRecord)[] | null | undefined;
  /** Replacement URIs of external identifiers that denote the same subject, at most 20, or `null` to clear them. */
  sameAs?: readonly string[] | null | undefined;
}

/**
 * The result of {@link updateFeature}: the Feature's URI and new CID, plus any `description`
 * (`{ uri }`), `locations` or `tags` set by the call.
 */
export interface UpdateFeatureResult extends StrongRef {
  /** Present when the call set `description` to `{ uri }` (`created: false`). */
  description?: SupportingRecordRef;
  /** Present when the call set `locations` to an array, in input order. */
  locations?: readonly SupportingRecordRef[];
  /** Present when the call set `tags` to an array, in input order. */
  tags?: readonly VocabularyTagEntryResult[];
}

// The lexicon's `maxLength` of `locations`, to refuse a longer list before reading its locations.
const MAX_LOCATIONS = 1000;

const SCALAR_FIELDS = ["type", "langs", "sameAs"] as const;

const FEATURE_PATCH_SPEC = createRecordPatchSpec({
  operation: "updateFeature",
  schema: feature.main,
  noun: "Feature",
  targetField: "feature",
  required: ["title"],
  fields: {
    type: nullableText,
    title: optionalText,
    description: nullableUnknown,
    langs: nullableStringList,
    locations: nullableUnknownArray(MAX_LOCATIONS),
    tags: nullableUnknownArray(MAX_TAGS),
    sameAs: nullableStringList,
  },
});

/**
 * Updates an existing Feature (`org.hypercerts.entity.feature`) in the signed-in account's
 * repository (or an organization's with `{ repo: orgDid }`), preserving `createdAt` and any
 * untouched fields.
 *
 * @param context - SDK context from {@link createSDKContext}, with an authenticated client or, for
 *   `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and no
 *   client.
 * @param input - The Feature target `{ uri, cid? }` and at least one field to update or clear
 *   (`null` clears an optional field; omitted fields stay as they are). Fails if the record
 *   changed since it was read.
 * @param options - Optional write options. Pass `{ repo: orgDid }` to update a Feature in an
 *   organization's repository through the Certified Group Service.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns The Feature's URI and new CID, plus `description`, `locations` and `tags` when set by
 *   the call.
 *
 * @throws {@link InvalidInputError} Invalid input, no fields to update, a `description` that is
 * none of the
 *   three forms, more than 20 `tags` or 1000 `locations`, an entry that is not a record's data or
 *   `{ uri }` (or combines `uri` with other fields, or points at another type of record), two new
 *   tags with the same key, more than 200 records in one write, a URI that is not an
 *   `org.hypercerts.entity.feature` record or belongs to another repository, or a resulting
 *   record that fails lexicon validation. Input and blob-limit checks run before any blob is
 *   uploaded; nothing is written.
 * @throws {@link RecordResolutionError} The Feature, a referenced `{ uri }` record or a repository
 *   cannot be read, the SDK cannot check whether a new tag's key is free, or it cannot read the
 *   repository's latest commit (`reason: "not_found"`, `"invalid"`, or `"unavailable"`); or the
 *   stored Feature is not a valid `org.hypercerts.entity.feature` record (`reason: "invalid"`).
 *   Nothing was written. If the read that failed is the one after an upload, the uploaded blobs
 *   are not rolled back.
 * @throws {@link RecordAlreadyExistsError} A new vocabulary tag's `<category>.<key>` is already
 *   taken. Nothing is uploaded or written.
 * @throws {@link ServiceAuthError} For organization writes through CGS, the signed-in account's PDS
 *   could not issue a service-auth token.
 * @throws {@link WriteRejectedError} The PDS or CGS rejected the write — including
 *   `code: "InvalidSwap"` when `feature.cid` does not match or the Feature (or repo, when also
 *   creating new records) changed concurrently. Nothing was written. Without a pinned
 *   `feature.cid`, call again to read afresh; a stale `feature.cid` fails again, so call again
 *   without it, or with the Feature's current CID. With a `swapCommit` you passed, `InvalidSwap`
 *   also means the repository is no longer at it: calling again with it fails again, so pass a
 *   current one.
 * @throws {@link WriteOutcomeUnknownError} No usable answer came back. Check `attempted` before
 *   retrying.
 * @throws {@link WriteResultMismatchError} The PDS reported different URIs or CIDs than computed.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 *   64 bytes or, for a `did:key` signer, does not verify. Nothing was written; blobs uploaded
 *   earlier in the call stay uploaded.
 * @throws {@link Error} The client is not authenticated, or a blob upload failed.
 *
 * @remarks
 * The record's `createdVia` signature is replaced: see {@link CreateSDKContextOptions.signer}.
 *
 * `{ uri }` values in `description`, `locations` and `tags` are strong references: each record is
 * read to pin its current CID. A new tag or location in them is created, as in
 * {@link createFeature}, with a vocabulary tag's record key `<category>.<key>`. `locations` and
 * `tags` replace the stored lists as given, in order, with nothing deduplicated. The URIs in
 * `sameAs` are plain strings: they are stored as given and never looked up.
 *
 * Records that point at the Feature (Collections that list it, measurements, evaluations and the
 * like) are not changed and are not checked: their strong references keep the CID of the version
 * they pinned, the one before this update. They are not re-pinned, so a reader that follows one by
 * its CID sees the old Feature, and one that follows the URI sees the new one.
 *
 * Sends a single `putRecord` + `swapRecord` when no new tag or location is created, or one atomic
 * `applyWrites` + `swapCommit` when creating them. Through CGS, a call that creates new records is
 * one `applyWrites` with no per-record check and no default `swapCommit`: pass `swapCommit`
 * ({@link WriteOptions}) to guard it. A new location's `{ blob }` and a new tag's
 * `referenceDocument` are uploaded before the write and are not rolled back if it fails; see
 * {@link uploadBlob}. A `TypedBlobRef` in a nested media field reuses a blob that must already
 * exist in the repository written to, validates it against the field's limits, and skips the
 * upload; same-repository reuse only, and a missing blob surfaces the underlying PDS/CGS write
 * error. The Feature is read first, and read again when the call uploads blobs or has
 * other records to read or create; a call with none of those, for example one that only changes the
 * title, reads once. `feature.cid` is checked on every read, so a change that lands during an
 * upload fails after the blobs are uploaded. When the call creates records in the account's own
 * repository, the one atomic write is also guarded by the repository's latest commit, so any write
 * to the repository since then fails it with `InvalidSwap`, even when the Feature is unchanged.
 *
 * With OAuth, the session needs `update` permission on `org.hypercerts.entity.feature`, and
 * `create` on the collection of each new record the call writes.
 *
 * @example
 * ```ts
 * import { updateFeature } from "@hypercerts-org/sdk/feature";
 *
 * // `context` comes from createSDKContext; `created` came from createFeature; `wetland` is a
 * // vocabulary tag from createVocabularyTag.
 * const updated = await updateFeature(context, {
 *   feature: { uri: created.uri, cid: created.cid },
 *   title: "Phobjikha restoration zone (north)",
 *   tags: [{ uri: wetland.uri }], // replaces the stored tags
 *   type: null, // clears the type
 * });
 * ```
 *
 * @example `tags` and `locations` replace the lists
 * ```ts
 * import { updateFeature } from "@hypercerts-org/sdk/feature";
 *
 * // Wrong: this leaves the Feature with only `newTag`, because the list replaces the stored one.
 * await updateFeature(context, { feature: { uri: created.uri }, tags: [{ uri: newTag.uri }] });
 *
 * // Right: to add one, pass the tags to keep too.
 * await updateFeature(context, {
 *   feature: { uri: created.uri },
 *   tags: [...created.tags.map(({ uri }) => ({ uri })), { uri: newTag.uri }],
 * });
 * ```
 */
export async function updateFeature(
  context: SDKContext,
  input: UpdateFeatureInput,
  options?: WriteOptions,
): Promise<UpdateFeatureResult> {
  return runRecordPatch(context, FEATURE_PATCH_SPEC, input, options, (build, parsed) => {
    const descriptionSlot = planNullableLongDescription(
      build,
      "input.description",
      parsed.description,
    );
    const locationSlots = patch.planPatchedSlots(
      build,
      "input.locations",
      parsed.locations,
      locationKind,
    );
    const tagSlots = patch.planPatchedSlots(build, "input.tags", parsed.tags, vocabularyTagKind);

    return {
      slots: patch.collectSlots(descriptionSlot, locationSlots, tagSlots),
      media: {},
      buildRecord: (current, _media, _extra, refOf, skipSlots) =>
        compact({
          ...patch.applyNullableFields(current, parsed, SCALAR_FIELDS),
          title: parsed.title ?? current.title,
          description: patchedLongDescription(
            parsed.description,
            current.description,
            descriptionSlot,
            refOf,
            skipSlots,
          ),
          locations: patch.resolvePatchedSlots(
            parsed.locations,
            current.locations,
            locationSlots,
            refOf,
            skipSlots,
          ),
          tags: patch.resolvePatchedSlots(parsed.tags, current.tags, tagSlots, refOf, skipSlots),
        }) as Omit<feature.Main, "$type">,
      toResult: (written, created, refOf) => ({
        ...written,
        ...compact({
          description: descriptionSlot && recordRef(descriptionSlot, created, refOf),
          locations: locationSlots?.map((slot) => recordRef(slot, created, refOf)),
          tags: tagSlots?.map((slot) => resultOf<VocabularyTagEntryResult>(slot, created, refOf)),
        }),
      }),
    };
  });
}
