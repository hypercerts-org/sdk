import * as contributorInformation from "@hypercerts-org/lexicon/org/hypercerts/claim/contributorInformation";
import { type StandaloneCreator, standaloneCreatorOf } from "../internal/create-record.js";
import { optionalMedia, optionalText } from "../internal/input.js";
import { type MediaInputValue, mediaTransform } from "../internal/media.js";
import { type RecordKind, recordKind } from "../internal/record-kind.js";

/** The data of a new `org.hypercerts.claim.contributorInformation` record. */
export interface ContributorInformationInput {
  /** A DID or a URI of a social profile, at most 2048 characters. */
  identifier?: string | undefined;
  /** The name as it should appear in a UI. At most 100 characters. */
  displayName?: string | undefined;
  /**
   * A picture of the contributor: an image `Blob` or `File` (JPEG, PNG or WebP, up to 5 MB) that
   * the SDK uploads, a `TypedBlobRef` of a blob already in the target repository that is reused
   * without uploading (pass the inner ref), or a URL string stored as it is.
   */
  image?: MediaInputValue | undefined;
  /** An ISO 8601 date-time. Defaults to the time of the call. */
  createdAt?: string | undefined;
}

export const contributorInformationKind: RecordKind<ContributorInformationInput> = recordKind(
  contributorInformation.main,
  {
    identifier: optionalText,
    displayName: optionalText,
    image: optionalMedia,
  },
  { image: mediaTransform("image") },
);

/**
 * Creates a contributor-information record (`org.hypercerts.claim.contributorInformation`) in the
 * authenticated account's repo.
 *
 * @remarks
 * The record key is a new TID chosen by the SDK, or `options.rkey` when supplied (the lexicon key
 * rule is `tid`, so a supplied key must be a valid TID; an invalid key throws `InvalidInputError`
 * before any request, and a taken key throws `RecordAlreadyExistsError` without overwriting the
 * existing record), and `createdAt` defaults to the time of the call. A `Blob` image is uploaded
 * before the record is written; a URL string is stored as it is and never fetched. Blobs are
 * uploaded before the write and are not rolled back if it fails; see {@link uploadBlob}. A
 * `TypedBlobRef` image reuses a blob that must already exist in the target repository, is validated
 * against the field's limits first, and skips the upload. Same-repository reuse only: no
 * cross-repository fetch or copy is attempted.
 *
 * Nothing is looked up or deduplicated: calling this twice for the same person creates two
 * records. To use a record that already exists, pass its URI as a contributor's `identity` to
 * {@link createActivity}. To name a contributor without a record, pass `{ inline: "<DID or name>" }`
 * there instead.
 *
 * @param context - The shared context from {@link createSDKContext}. Its client must be
 * authenticated.
 * @param input - The contributor's data. See {@link ContributorInformationInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the Certified Group Service instead of the account's own repository; see {@link WriteOptions}. Needs `cgs` on the context.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 *   `{ rkey }`: the record key of the new record; must be a valid TID (`tid` rule). Omitted, a fresh TID is generated. See {@link CreateOptions}.
 * @returns The new record's URI and CID.
 * @throws {@link InvalidInputError} If `input` has an unknown field, an invalid `rkey`, or a value
 * the lexicon does not allow. Nothing was written. Blobs may already have been uploaded when a
 * lexicon rule rejects the record.
 * @throws {@link RecordAlreadyExistsError} If the supplied `rkey` is already taken. A confirmed
 * refusal writes nothing and leaves the existing record unchanged; an identical keyed retry on your
 * own repository (same content/CID) is a no-op returning the existing record instead. After an
 * uncertain CGS answer, this error can be raised after records were written: check `attempted`.
 * @throws {@link ServiceAuthError} For organization writes through CGS (`{ repo }`), if the
 * account's PDS refuses or fails to issue a service-auth token. The request that needed the token
 * was not sent; blobs uploaded earlier in the call stay uploaded.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 * 64 bytes or, for a `did:key` signer, does not verify. Other keys get only the length check.
 * @throws {@link Error} If the client is not authenticated, or the image upload fails.
 * @throws {@link WriteRejectedError} If the PDS rejected the write (HTTP 4xx).
 * @throws {@link WriteOutcomeUnknownError} If the PDS gave no usable answer. Without `rkey`, not safe
 * to call again: a retry can duplicate records under new keys. With a supplied `rkey`, calling again
 * is safe while the record at that key exists: it either creates the record or fails with
 * {@link RecordAlreadyExistsError}; check that URI and compare its CID with `attempted` before
 * relying on it.
 * @throws {@link WriteResultMismatchError} If the PDS reported a different URI or CID than the SDK
 * computed.
 *
 * @example
 * ```ts
 * import { createContributorInformation } from "@hypercerts-org/sdk/activity";
 *
 * const alice = await createContributorInformation(context, {
 *   identifier: "did:plc:alice123",
 *   displayName: "Alice",
 * });
 * ```
 */
export const createContributorInformation: StandaloneCreator<ContributorInformationInput> =
  standaloneCreatorOf("createContributorInformation", contributorInformationKind);
