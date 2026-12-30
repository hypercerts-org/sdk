import * as contributorInformation from "@hypercerts-org/lexicon/org/hypercerts/claim/contributorInformation";
import { deleterOf } from "../internal/delete-record.js";
import type { RecordTarget } from "../internal/record-target.js";

/**
 * The input of {@link deleteContributorInformation}: the
 * `org.hypercerts.claim.contributorInformation` record to delete.
 */
export interface DeleteContributorInformationInput {
  /**
   * The contributor-information record to delete, as `{ uri, cid? }`. Pass only `{ uri, cid }`, as
   * returned by {@link createContributorInformation}; an object with other fields is rejected with
   * `InvalidInputError`.
   */
  contributorInformation: RecordTarget;
}

/**
 * Deletes a contributor-information record (`org.hypercerts.claim.contributorInformation`) from the
 * repository written to.
 *
 * @remarks
 * Deletes only the contributor-information record itself. An uploaded `image` is not deleted
 * separately: a PDS usually removes blobs that no record uses, but does not have to.
 *
 * Activities that reference the record as a contributor's `identity` are left untouched and keep a
 * reference to a record that no longer exists; the SDK does not look for them. To remove the
 * reference, call {@link updateActivity} with the `contributors` the Activity should have
 * afterwards (an inline name needs no record).
 *
 * With `contributorInformation.cid`, the PDS deletes the record only if it still has that CID
 * (`swapRecord`), rejecting a concurrent edit with {@link WriteRejectedError}
 * (`code: "InvalidSwap"`). Without `cid`, the record is deleted regardless of its current version.
 *
 * Deleting a record that is already gone succeeds, so calling again after
 * {@link WriteOutcomeUnknownError} is safe. With OAuth, the session needs `delete` permission on
 * `org.hypercerts.claim.contributorInformation`; in an organization (`{ repo }`), deleting a
 * record created by another member requires the `admin` role.
 *
 * @param context - The shared context from {@link createSDKContext}.
 * @param input - The record to delete. See {@link DeleteContributorInformationInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the
 * Certified Group Service instead of the account's own repository; see {@link WriteOptions}.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns Resolves when the record is gone.
 * @throws {@link InvalidInputError} If `contributorInformation.uri` is not an
 * `org.hypercerts.claim.contributorInformation` URI in the repository written to,
 * `contributorInformation.cid` is not a valid CID, or `input` or `input.contributorInformation`
 * has unknown fields. Nothing was sent.
 * @throws {@link ServiceAuthError} For organization writes through CGS (`{ repo }`), if the
 * account's PDS refuses or fails to issue a service-auth token. Nothing was sent to CGS.
 * @throws {@link WriteRejectedError} If the PDS or CGS rejected the delete (HTTP 4xx), including
 * `"InvalidSwap"` when `cid` no longer matches or the repository is no longer at the `swapCommit`
 * you passed. Nothing was deleted.
 * @throws {@link WriteOutcomeUnknownError} If no usable answer came back. Safe to call again.
 * @throws {@link Error} If the client is not authenticated.
 *
 * @example
 * ```ts
 * import { deleteContributorInformation } from "@hypercerts-org/sdk/activity";
 *
 * // `context` comes from createSDKContext; `alice` came from createContributorInformation.
 * await deleteContributorInformation(context, {
 *   contributorInformation: { uri: alice.uri, cid: alice.cid },
 * });
 * ```
 *
 * @example Passing a record of another kind throws
 * ```ts
 * import { deleteContributorInformation } from "@hypercerts-org/sdk/activity";
 *
 * // Wrong: `details` came from createContribution, so this is the URI of a contribution and
 * // throws InvalidInputError.
 * await deleteContributorInformation(context, { contributorInformation: { uri: details.uri } });
 *
 * // Right: pass the URI of the contributor-information record, as
 * // createContributorInformation returned it.
 * await deleteContributorInformation(context, { contributorInformation: { uri: alice.uri } });
 * ```
 */
export const deleteContributorInformation = deleterOf<DeleteContributorInformationInput>(
  "deleteContributorInformation",
  contributorInformation.main.$type,
  "contributorInformation",
);
