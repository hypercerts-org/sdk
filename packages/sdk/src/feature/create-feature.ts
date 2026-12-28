import { l } from "@atproto/lex";
import * as feature from "@hypercerts-org/lexicon/org/hypercerts/entity/feature";
import type { SDKContext } from "../context.js";
import { creatorOf } from "../internal/create-record.js";
import { optionalText } from "../internal/input.js";
import {
  type LeafletDocument,
  longDescription,
  longDescriptionReference,
  longDescriptionTransform,
} from "../internal/long-description.js";
import { type RecordKind, recordKind, references } from "../internal/record-kind.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import type { ExistingRecord, SupportingRecordRef } from "../internal/slots.js";
import { type LocationInput, locationKind } from "../location/create-location.js";
import {
  type VocabularyTagEntryResult,
  type VocabularyTagInput,
  vocabularyTagKind,
} from "../tag/build-tag.js";
import type { CreateOptions } from "../write-options.js";

/** The data of a new `org.hypercerts.entity.feature` record. */
export interface FeatureInput {
  /**
   * The coarse kind of subject: `zone` (an area a steward authors and manages) or `stratum` (an
   * analytical unit derived from a model or methodology). Other values are accepted. At most 64
   * characters. This is not the feature's role: that is what `tags` express.
   */
  type?: string | undefined;
  /** The display name. At most 800 characters and 80 graphemes. */
  title: string;
  /**
   * A long description: plain text, a {@link LeafletDocument}, or `{ uri }` of an existing record
   * of any type, stored as a reference to it. A string is stored as it is, and a document is stored
   * as it is (it needs its `$type`). The SDK never creates a document record.
   */
  description?: string | LeafletDocument | ExistingRecord | undefined;
  /** Languages of the text fields as BCP-47 tags (up to three), for example `["en"]`. */
  langs?: readonly string[] | undefined;
  /**
   * Published spatial representations of the feature, at most 1000, **most preferred first**: each
   * entry is the data of a new location or `{ uri }` of an existing one. Several entries are
   * alternative representations of the same subject (different precision or encoding), never
   * different places. The order is kept, nothing is deduplicated, and an empty array is valid.
   */
  locations?: readonly (LocationInput | ExistingRecord)[] | undefined;
  /**
   * The vocabulary tags that classify the feature, at most 20, all applying at once: each entry is
   * the data of a new vocabulary tag, which gets the record key `<category>.<key>`, or `{ uri }` of
   * an existing one.
   */
  tags?: readonly (VocabularyTagInput | ExistingRecord)[] | undefined;
  /** URIs of external identifiers that denote the same subject, at most 20, for example a parcel ID. */
  sameAs?: readonly string[] | undefined;
  /** An ISO 8601 date-time. Defaults to the time of the call. */
  createdAt?: string | undefined;
}

/**
 * The result of {@link createFeature}.
 *
 * @remarks
 * `tags[i]` and `locations[i]` belong to the input entry at the same index, whether it was created
 * or reused. A new tag nested in a new tag (`broader`) is reported under it. Filter on `created`
 * for only the records this call wrote.
 */
export interface CreateFeatureResult extends StrongRef {
  /** The vocabulary tags, in input order. */
  tags: readonly VocabularyTagEntryResult[];
  /** The locations, in input order. */
  locations: readonly SupportingRecordRef[];
}

export const featureKind: RecordKind<FeatureInput> = recordKind(
  feature.main,
  {
    type: optionalText,
    title: l.string(),
    description: l.optional(longDescription),
    langs: l.optional(l.array(l.string())),
    sameAs: l.optional(l.array(l.string())),
  },
  { description: longDescriptionTransform },
  {
    references: {
      locations: references.many(() => locationKind),
      tags: references.many(() => vocabularyTagKind),
      description: longDescriptionReference,
    },
  },
);

export type FeatureTree = SupportingRecordRef & {
  tags?: readonly VocabularyTagEntryResult[];
  locations?: readonly SupportingRecordRef[];
};

const createFeatureTree = creatorOf<FeatureInput, FeatureTree>("createFeature", featureKind);

/**
 * Creates a Feature (`org.hypercerts.entity.feature`), a subject such as a land zone or an
 * ecological stratum that other records can be about, together with the tags and locations it needs,
 * in one atomic write.
 *
 * @remarks
 * Each `tags` and `locations` entry is either a new record's fields or `{ uri }` of an existing
 * record of the right type, which is reused as it is. A new tag can have its own `broader` and
 * `supersededBy` tags (see {@link createVocabularyTag}). Nothing is deduplicated, and order is kept.
 *
 * `description` is a string, a Leaflet document (with `$type: "pub.leaflet.pages.linearDocument"`),
 * or `{ uri }` of an existing record. `createdAt` defaults to the time of the call.
 *
 * The Feature's record key is a new TID chosen by the SDK, or `options.rkey` when supplied. A
 * Feature's lexicon key rule is `any`, so a supplied key may be any valid AT Protocol record key;
 * new tags and locations keep their own keys. An invalid key throws `InvalidInputError` before any
 * request; a taken key throws {@link RecordAlreadyExistsError} without overwriting the existing
 * record. With a supplied `rkey`, calling again after {@link WriteOutcomeUnknownError} is safe
 * while the record at that key exists (see {@link CreateOptions}).
 *
 * A new tag's record key is `<category>.<key>`, so the SDK checks first that no such tag exists and
 * throws {@link RecordAlreadyExistsError} if one does. To use an existing tag, pass its `uri`.
 *
 * Everything is created in one write: all the records exist afterwards, or none do. One write holds
 * at most 200 records. The OAuth session needs `create` on the Feature, tag and location
 * collections it writes to. On your own repository, a call with `rkey` that creates only the Feature
 * (no new tags or locations) uses `putRecord`, so the session also needs `update` on
 * `org.hypercerts.entity.feature`.
 *
 * Files (`Blob` values) are uploaded: a new tag's `referenceDocument` and a new location's
 * `{ blob }`. Blobs are uploaded before the write and are not rolled back if it fails; see
 * {@link uploadBlob}.
 *
 * A `TypedBlobRef` in a nested media field reuses a blob that must already exist in the repository
 * written to (same-repository only; no cross-repository fetch or copy is attempted). Not
 * supported: `signatures` in the input. To change a Feature later, see {@link updateFeature}.
 *
 * @param context - The shared context from {@link createSDKContext}. Its client must be
 * authenticated; the records are created in that account's repo.
 * @param input - The Feature and the records it needs. See {@link FeatureInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the Certified Group Service instead of the account's own repository; see {@link WriteOptions}. Needs `cgs` on the context.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 *   `{ rkey }`: the Feature's record key; must be a valid AT Protocol record key (`any` rule). Omitted, a fresh TID is generated. See {@link CreateOptions}.
 * @returns The new Feature's URI and CID, and the references of the tags and locations in input
 * order. See {@link CreateFeatureResult}.
 * @throws {@link InvalidInputError} If `input` has an unknown field, a mixed or wrongly typed entry
 * (a `tags` URI that points at another record type, `{ uri }` combined with record fields), a
 * `description` that is none of the three forms or not valid for the lexicon, a tag `category` or
 * `key` with a dot, an invalid `rkey`, two new tags with the same key, more new records than one
 * write holds, or any value the lexicons do not allow. The message names the field. Nothing was
 * written. Blobs may already have been uploaded when a lexicon rule rejects a record.
 * @throws {@link RecordResolutionError} If an existing record the input points at cannot be read,
 * or the SDK cannot check whether a new tag's key is free. `reason` says whether retrying can help
 * (`"unavailable"`) or not. Nothing was written.
 * @throws {@link ServiceAuthError} For organization writes through CGS (`{ repo }`), if the
 * account's PDS refuses or fails to issue a service-auth token. The request that needed the token
 * was not sent; blobs uploaded earlier in the call stay uploaded.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 * 64 bytes or, for a `did:key` signer, does not verify. Other keys get only the length check.
 * @throws {@link Error} If the client is not authenticated, or an upload fails.
 * @throws {@link RecordAlreadyExistsError} If the supplied `rkey` or a new tag's key is taken. A
 * confirmed refusal writes nothing and leaves the existing record unchanged; an identical keyed
 * retry on your own repository (same content/CID) is a no-op returning the existing record instead.
 * After an uncertain CGS answer, this error can be raised after records were written: check
 * `attempted`.
 * @throws {@link WriteRejectedError} If the PDS rejected the write (HTTP 4xx).
 * @throws {@link WriteOutcomeUnknownError} If the PDS gave no usable answer. Without `rkey`, not safe
 * to call again: a retry can duplicate records under new keys. With a supplied `rkey`, calling again
 * is safe while the record at that key exists: it either creates everything or fails with
 * {@link RecordAlreadyExistsError}; if that record was deleted in between, a retry writes new
 * supporting records too. Check that URI and compare its CID with `attempted` before relying on the
 * records.
 * @throws {@link WriteResultMismatchError} If the PDS reported different URIs or CIDs than the SDK
 * computed.
 *
 * @example A Feature with a new tag, an existing tag and a new location
 * ```ts
 * import { createFeature } from "@hypercerts-org/sdk/feature";
 *
 * // `context` comes from createSDKContext.
 * const feature = await createFeature(context, {
 *   type: "zone",
 *   title: "Phobjikha restoration zone",
 *   description: "The valley floor north of the crane centre.",
 *   langs: ["en"],
 *   tags: [
 *     { category: "zone-role", key: "site", name: "Site", status: "accepted" }, // created
 *     { uri: "at://did:plc:abc123/org.hypercerts.vocab.tag/land-cover.wetland" }, // reused
 *   ],
 *   locations: [
 *     {
 *       lpVersion: "1.0",
 *       srs: "http://www.opengis.net/def/crs/OGC/1.3/CRS84",
 *       locationType: "coordinate-decimal",
 *       location: { string: "90.17,27.47" },
 *     }, // created
 *   ],
 * });
 * console.log(feature.uri, feature.tags[0]); // { uri, cid, created: true }
 * ```
 *
 * @example Choosing the Feature's record key
 * ```ts
 * import { createFeature } from "@hypercerts-org/sdk/feature";
 *
 * const feature = await createFeature(
 *   context,
 *   { title: "Phobjikha restoration zone" },
 *   { rkey: "maearth-zone-1" }, // any valid record key
 * );
 * ```
 *
 * @example The description can point at an existing record
 * ```ts
 * import { createFeature } from "@hypercerts-org/sdk/feature";
 *
 * await createFeature(context, {
 *   title: "Phobjikha restoration zone",
 *   // Placeholder: the URI of a record you wrote earlier, of any type.
 *   description: { uri: "at://did:plc:abc123/pub.leaflet.document/3k2a4b5c6d7e8" },
 * });
 * ```
 *
 * @example A work-scope tag is not a vocabulary tag
 * ```ts
 * import { createFeature } from "@hypercerts-org/sdk/feature";
 *
 * await createFeature(context, {
 *   title: "Phobjikha restoration zone",
 *   // InvalidInputError: this field holds org.hypercerts.vocab.tag
 *   tags: [{ uri: "at://did:plc:abc123/org.hypercerts.workscope.tag/3k2a4b5c6d7e8" }],
 * });
 * ```
 */
export async function createFeature(
  context: SDKContext,
  input: FeatureInput,
  options?: CreateOptions,
): Promise<CreateFeatureResult> {
  return featureResult(await createFeatureTree(context, input, options));
}

/** The public result of a Feature, from what `creatorOf` reports for its record. */
export function featureResult({ uri, cid, tags, locations }: FeatureTree): CreateFeatureResult {
  return { uri, cid, tags: tags ?? [], locations: locations ?? [] };
}
