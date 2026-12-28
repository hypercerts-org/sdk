import * as rights from "@hypercerts-org/lexicon/org/hypercerts/claim/rights";
import type { SDKContext } from "../context.js";
import { compact, nullableMedia, optionalText } from "../internal/input.js";
import { type MediaPatch, resolvePatchedMedia } from "../internal/media.js";
import { applyNullableFields } from "../internal/patch.js";
import type { RecordTarget } from "../internal/record-target.js";
import { createRecordPatchSpec, runRecordPatch } from "../internal/record-update.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import type { WriteOptions } from "../write-options.js";

/**
 * The fields to change on an existing `org.hypercerts.claim.rights` record.
 *
 * @remarks
 * Omitted (`undefined`) fields keep their existing values (including `createdAt` and any extra
 * fields on the stored record); `null` removes an optional field. `rightsName`, `rightsType` and
 * `rightsDescription` are required on the record, so they cannot be `null`.
 */
export interface UpdateRightsInput {
  /**
   * The rights record to update, as `{ uri, cid? }`, for example the `{ uri, cid }` returned by
   * {@link createRights}. An object with other fields is rejected with `InvalidInputError`.
   */
  rights: RecordTarget;
  /** The new human-readable name (at most 100 characters). Required on the record, so cannot be `null`. */
  rightsName?: string | undefined;
  /** The new short code (at most 10 characters). Required on the record, so cannot be `null`. */
  rightsType?: string | undefined;
  /**
   * What the rights holders may and may not do (at most 1000 characters). Required on the record,
   * so cannot be `null`.
   */
  rightsDescription?: string | undefined;
  /**
   * A new document that defines the rights further: a `Blob` or `File` (up to 10 MB) that the SDK
   * uploads, a `TypedBlobRef` of a blob already in the target repository that is reused without
   * uploading (pass the inner ref), a URL string stored as it is, or `null` to clear it.
   */
  attachment?: MediaPatch;
}

/**
 * Updates an existing rights record (`org.hypercerts.claim.rights`) in the signed-in account's
 * repository (or an organization's with `{ repo: orgDid }`), preserving `createdAt` and any
 * untouched fields.
 *
 * @param context - SDK context from {@link createSDKContext}, with an authenticated client or, for
 *   `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and no
 *   client.
 * @param input - The rights record `{ uri, cid? }` and at least one field to update or clear
 *   (`null` clears `attachment`; omitted fields stay as they are). See {@link UpdateRightsInput}.
 * @param options - Optional write options. Pass `{ repo: orgDid }` to update a rights record in an
 *   organization's repository through the Certified Group Service.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns The rights record's URI and its new CID.
 *
 * @throws {@link InvalidInputError} Invalid input, no fields to update, a required field set to
 * `null`, an
 *   `attachment` that is not an allowed file (over 10 MB, or a `Blob` with no type), a URI that is
 *   not an `org.hypercerts.claim.rights` record or belongs to another repository, or a resulting
 *   record that fails lexicon validation. These checks run before the `attachment` upload; nothing
 *   is written.
 * @throws {@link RecordResolutionError} The rights record or its repository cannot be read
 *   (`reason: "not_found"` or `"unavailable"`), or the stored record is not a valid
 *   `org.hypercerts.claim.rights` record (`reason: "invalid"`). Nothing was written. If the read
 *   that failed is the one after an upload, the uploaded blob is not rolled back.
 * @throws {@link ServiceAuthError} For organization writes through CGS, the signed-in account's PDS
 *   could not issue a service-auth token. Nothing was sent to CGS; a blob uploaded earlier in the
 *   call stays uploaded.
 * @throws {@link WriteRejectedError} The PDS or CGS rejected the write, including
 *   `code: "InvalidSwap"` when `rights.cid` does not match or the record changed concurrently,
 *   even during an `attachment` upload. Nothing was written. A stale `rights.cid` fails again: call
 *   again without it, or with the current CID. With a `swapCommit` you passed, `InvalidSwap` also
 *   means the repository is no longer at it: pass a current one.
 * @throws {@link WriteOutcomeUnknownError} No usable answer came back. Check `attempted` before
 *   retrying.
 * @throws {@link WriteResultMismatchError} The PDS reported a different URI or CID than computed.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is
 *   not 64 bytes or, for a `did:key` signer, does not verify. Nothing was written; a blob uploaded
 *   earlier in the call stays uploaded.
 * @throws {@link Error} The client is not authenticated, or the `attachment` upload failed.
 *
 * @remarks
 * The record has no reference fields (`attachment` is a file or a URL, stored as given), so nothing
 * but the rights record is read or written: one read, then one `putRecord` guarded by
 * `swapRecord`. The record's `createdVia` signature is replaced: see
 * {@link CreateSDKContextOptions.signer}.
 *
 * A `Blob` or `File` `attachment` is uploaded before the write and is not rolled back if it fails;
 * see {@link uploadBlob}. A `TypedBlobRef` `attachment` reuses a blob that must already exist in
 * the target repository, validates it against the field's limits before the write, and skips the
 * upload; reuse is same-repository only, and a missing blob surfaces the underlying PDS/CGS write
 * error. A URL string is stored as it is and never fetched. A call that uploads
 * reads the record again after the upload, and `rights.cid` is checked on both reads, so a change
 * that lands during the upload fails after the blob is uploaded.
 *
 * Activities that reference this record are left untouched. They keep the CID they pinned, which
 * is not the record's CID after this call, and the SDK does not look for them. Editing a rights
 * record changes it for every Activity that points at it. To give one Activity different rights,
 * create a new record and pass it to {@link updateActivity}.
 *
 * @example
 * ```ts
 * import { updateRights } from "@hypercerts-org/sdk/activity";
 *
 * // `context` comes from createSDKContext; `license` came from createRights.
 * const updated = await updateRights(context, {
 *   rights: { uri: license.uri, cid: license.cid },
 *   rightsDescription: "Free to share and adapt with attribution, including commercially.",
 *   attachment: "https://creativecommons.org/licenses/by/4.0/legalcode",
 * });
 * ```
 *
 * @example Clearing a required field throws
 * ```ts
 * import { updateRights } from "@hypercerts-org/sdk/activity";
 *
 * // Wrong: `rightsName` is required on the record. `null` does not type-check and throws
 * // InvalidInputError, because it would clear the field.
 * await updateRights(context, { rights: license, rightsName: null });
 *
 * // Right: leave it out to keep it, or pass a new value. Only `attachment` can be `null`.
 * await updateRights(context, { rights: license, attachment: null });
 * ```
 */
export async function updateRights(
  context: SDKContext,
  input: UpdateRightsInput,
  options?: WriteOptions,
): Promise<StrongRef> {
  return runRecordPatch(context, RIGHTS_PATCH_SPEC, input, options, (_, parsed) => ({
    slots: [],
    media: { attachment: [parsed.attachment, "blob"] as const },
    buildRecord: (current, media, _extra, _refOf, skipBlobs) =>
      compact({
        ...applyNullableFields(current, parsed, PATCH_FIELDS),
        attachment: resolvePatchedMedia(
          parsed.attachment,
          current.attachment,
          media.attachment as rights.Main["attachment"],
          skipBlobs,
        ),
      }) as Omit<rights.Main, "$type">,
    toResult: (written) => written,
  }));
}

const PATCH_FIELDS = ["rightsName", "rightsType", "rightsDescription"] as const;

const RIGHTS_PATCH_SPEC = createRecordPatchSpec({
  operation: "updateRights",
  schema: rights.main,
  noun: "Rights",
  targetField: "rights",
  required: PATCH_FIELDS,
  fields: {
    rightsName: optionalText,
    rightsType: optionalText,
    rightsDescription: optionalText,
    attachment: nullableMedia,
  },
});
