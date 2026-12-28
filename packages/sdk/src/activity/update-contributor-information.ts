import * as contributorInformation from "@hypercerts-org/lexicon/org/hypercerts/claim/contributorInformation";
import type { SDKContext } from "../context.js";
import { compact, nullableMedia, nullableText } from "../internal/input.js";
import { type MediaPatch, resolvePatchedMedia } from "../internal/media.js";
import { applyNullableFields } from "../internal/patch.js";
import type { RecordTarget } from "../internal/record-target.js";
import { createRecordPatchSpec, runRecordPatch } from "../internal/record-update.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import type { WriteOptions } from "../write-options.js";

/**
 * The fields to change on an existing `org.hypercerts.claim.contributorInformation` record.
 *
 * @remarks
 * Omitted (`undefined`) fields keep their existing values (including `createdAt` and any extra
 * fields on the stored record); `null` removes a field. Every field of this input can be
 * cleared: none is required on the record.
 */
export interface UpdateContributorInformationInput {
  /**
   * The contributor-information record to update, as `{ uri, cid? }`, for example the
   * `{ uri, cid }` returned by {@link createContributorInformation}. An object with other fields is
   * rejected with `InvalidInputError`.
   */
  contributorInformation: RecordTarget;
  /**
   * A DID or a URI of a social profile (at most 2048 characters), or `null` to clear it. Stored as
   * given and never looked up.
   */
  identifier?: string | null | undefined;
  /** The name as it should appear in a UI (at most 100 characters), or `null` to clear it. */
  displayName?: string | null | undefined;
  /**
   * A new picture: an image `Blob` or `File` (JPEG, PNG or WebP, up to 5 MB) that the SDK uploads,
   * a `TypedBlobRef` of a blob already in the target repository that is reused without uploading
   * (pass the inner ref), a URL string stored as it is, or `null` to clear it.
   */
  image?: MediaPatch;
}

/**
 * Updates an existing contributor-information record (`org.hypercerts.claim.contributorInformation`)
 * in the signed-in account's repository (or an organization's with `{ repo: orgDid }`), preserving
 * `createdAt` and any untouched fields.
 *
 * @param context - SDK context from {@link createSDKContext}, with an authenticated client or, for
 *   `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and no
 *   client.
 * @param input - The record `{ uri, cid? }` and at least one field to update or clear (`null`
 *   clears a field; omitted fields stay as they are). See
 *   {@link UpdateContributorInformationInput}.
 * @param options - Optional write options. Pass `{ repo: orgDid }` to update a record in an
 *   organization's repository through the Certified Group Service.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns The record's URI and its new CID.
 *
 * @throws {@link InvalidInputError} Invalid input, no fields to update, an `image` that is not an
 * allowed
 *   file (type or size over 5 MB), a URI that is not an
 *   `org.hypercerts.claim.contributorInformation` record or belongs to another repository, or a
 *   resulting record that fails lexicon validation. These checks run before the `image` upload;
 *   nothing is written.
 * @throws {@link RecordResolutionError} The record or its repository cannot be read
 *   (`reason: "not_found"` or `"unavailable"`), or the stored record is not a valid
 *   `org.hypercerts.claim.contributorInformation` record (`reason: "invalid"`). Nothing was
 *   written. If the read that failed is the one after an upload, the uploaded blob is not rolled
 *   back.
 * @throws {@link ServiceAuthError} For organization writes through CGS, the signed-in account's PDS
 *   could not issue a service-auth token. Nothing was sent to CGS; a blob uploaded earlier in the
 *   call stays uploaded.
 * @throws {@link WriteRejectedError} The PDS or CGS rejected the write, including
 *   `code: "InvalidSwap"` when `contributorInformation.cid` does not match or the record changed
 *   concurrently, even during an `image` upload. Nothing was written. A stale
 *   `contributorInformation.cid` fails again: call again without it, or with the current CID. With
 *   a `swapCommit` you passed, `InvalidSwap` also means the repository is no longer at it: pass a
 *   current one.
 * @throws {@link WriteOutcomeUnknownError} No usable answer came back. Check `attempted` before
 *   retrying.
 * @throws {@link WriteResultMismatchError} The PDS reported a different URI or CID than computed.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is
 *   not 64 bytes or, for a `did:key` signer, does not verify. Nothing was written; a blob uploaded
 *   earlier in the call stays uploaded.
 * @throws {@link Error} The client is not authenticated, or the `image` upload failed.
 *
 * @remarks
 * The record has no reference fields (`identifier` is a plain DID or URI, stored as given), so
 * nothing but this record is read or written: one read, then one `putRecord` guarded by
 * `swapRecord`. The record's `createdVia` signature is replaced: see
 * {@link CreateSDKContextOptions.signer}.
 *
 * A `Blob` or `File` `image` is uploaded before the write and is not rolled back if it fails; see
 * {@link uploadBlob}. A `TypedBlobRef` `image` reuses a blob that must already exist in the target
 * repository, validates it against the field's limits before the write, and skips the upload;
 * reuse is same-repository only, and a missing blob surfaces the underlying PDS/CGS write error.
 * A URL string is stored as it is and never fetched. A call that uploads reads
 * the record again after the upload, and `contributorInformation.cid` is checked on both reads, so
 * a change that lands during the upload fails after the blob is uploaded.
 *
 * Activities that reference this record are left untouched. They keep the CID they pinned, which
 * is not the record's CID after this call, and the SDK does not look for them. To point an
 * Activity at a different contributor, use {@link updateActivity}.
 *
 * @example
 * ```ts
 * import { updateContributorInformation } from "@hypercerts-org/sdk/activity";
 *
 * // `context` comes from createSDKContext; `alice` came from createContributorInformation.
 * const updated = await updateContributorInformation(context, {
 *   contributorInformation: { uri: alice.uri, cid: alice.cid },
 *   displayName: "Alice Smith",
 *   image: null, // removes the picture; leave `image` out to keep it
 * });
 * ```
 *
 * @example A file without a type throws
 * ```ts
 * import { updateContributorInformation } from "@hypercerts-org/sdk/activity";
 *
 * // Wrong: bytes wrapped in a Blob with no type cannot be uploaded, so this throws InvalidInputError.
 * await updateContributorInformation(context, {
 *   contributorInformation: alice,
 *   image: new Blob([bytes]),
 * });
 *
 * // Right: give the Blob its type (a `File` from an <input type="file"> already has one).
 * await updateContributorInformation(context, {
 *   contributorInformation: alice,
 *   image: new Blob([bytes], { type: "image/png" }),
 * });
 * ```
 */
export async function updateContributorInformation(
  context: SDKContext,
  input: UpdateContributorInformationInput,
  options?: WriteOptions,
): Promise<StrongRef> {
  return runRecordPatch(
    context,
    CONTRIBUTOR_INFORMATION_PATCH_SPEC,
    input,
    options,
    (_, parsed) => ({
      slots: [],
      media: { image: [parsed.image, "image"] as const },
      buildRecord: (current, media, _extra, _refOf, skipBlobs) =>
        compact({
          ...applyNullableFields(current, parsed, PATCH_FIELDS),
          image: resolvePatchedMedia(
            parsed.image,
            current.image,
            media.image as contributorInformation.Main["image"],
            skipBlobs,
          ),
        }) as Omit<contributorInformation.Main, "$type">,
      toResult: (written) => written,
    }),
  );
}

const PATCH_FIELDS = ["identifier", "displayName"] as const;

const CONTRIBUTOR_INFORMATION_PATCH_SPEC = createRecordPatchSpec({
  operation: "updateContributorInformation",
  schema: contributorInformation.main,
  noun: "Contributor information",
  targetField: "contributorInformation",
  fields: {
    identifier: nullableText,
    displayName: nullableText,
    image: nullableMedia,
  },
});
