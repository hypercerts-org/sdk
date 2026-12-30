import * as contribution from "@hypercerts-org/lexicon/org/hypercerts/claim/contribution";
import { deleterOf } from "../internal/delete-record.js";
import type { RecordTarget } from "../internal/record-target.js";

/**
 * The input of {@link deleteContribution}: the `org.hypercerts.claim.contribution` record to
 * delete.
 */
export interface DeleteContributionInput {
  /**
   * The contribution record to delete, as `{ uri, cid? }`. Pass only `{ uri, cid }`, as returned
   * by {@link createContribution}; an object with other fields is rejected with
   * `InvalidInputError`.
   */
  contribution: RecordTarget;
}

/**
 * Deletes a contribution (`org.hypercerts.claim.contribution`) from the repository written to.
 *
 * @remarks
 * Deletes only the contribution record itself. Activities that reference it as a contributor's
 * `details` are left untouched and keep a reference to a record that no longer exists; the SDK
 * does not look for them. To remove the reference, call {@link updateActivity} with the
 * `contributors` the Activity should have afterwards (an inline role needs no record).
 *
 * With `contribution.cid`, the PDS deletes the record only if it still has that CID
 * (`swapRecord`), rejecting a concurrent edit with {@link WriteRejectedError}
 * (`code: "InvalidSwap"`). Without `cid`, the record is deleted regardless of its current version.
 *
 * Deleting a record that is already gone succeeds, so calling again after
 * {@link WriteOutcomeUnknownError} is safe. With OAuth, the session needs `delete` permission on
 * `org.hypercerts.claim.contribution`; in an organization (`{ repo }`), deleting a record created
 * by another member requires the `admin` role.
 *
 * @param context - The shared context from {@link createSDKContext}.
 * @param input - The contribution to delete. See {@link DeleteContributionInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the
 * Certified Group Service instead of the account's own repository; see {@link WriteOptions}.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns Resolves when the record is gone.
 * @throws {@link InvalidInputError} If `contribution.uri` is not an
 * `org.hypercerts.claim.contribution` URI in the repository written to, `contribution.cid` is not a
 * valid CID, or `input` or `input.contribution` has unknown fields. Nothing was sent.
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
 * import { deleteContribution } from "@hypercerts-org/sdk/activity";
 *
 * // `context` comes from createSDKContext; `details` came from createContribution.
 * await deleteContribution(context, { contribution: { uri: details.uri, cid: details.cid } });
 * ```
 *
 * @example Passing a record of another kind throws
 * ```ts
 * import { deleteContribution } from "@hypercerts-org/sdk/activity";
 *
 * // Wrong: `alice` came from createContributorInformation, so this is the URI of a
 * // contributor-information record and throws InvalidInputError.
 * await deleteContribution(context, { contribution: { uri: alice.uri } });
 *
 * // Right: pass the URI of the contribution record, as createContribution returned it.
 * await deleteContribution(context, { contribution: { uri: details.uri } });
 * ```
 */
export const deleteContribution = deleterOf<DeleteContributionInput>(
  "deleteContribution",
  contribution.main.$type,
  "contribution",
);
