import * as rights from "@hypercerts-org/lexicon/org/hypercerts/claim/rights";
import { deleterOf } from "../internal/delete-record.js";
import type { RecordTarget } from "../internal/record-target.js";

/** The input of {@link deleteRights}: the `org.hypercerts.claim.rights` record to delete. */
export interface DeleteRightsInput {
  /**
   * The rights record to delete, as `{ uri, cid? }`. Pass only `{ uri, cid }`, as returned by
   * {@link createRights}; an object with other fields is rejected with `InvalidInputError`.
   */
  rights: RecordTarget;
}

/**
 * Deletes a rights record (`org.hypercerts.claim.rights`) from the repository written to.
 *
 * @remarks
 * Deletes only the rights record itself. An uploaded `attachment` is not deleted separately: a PDS
 * usually removes blobs that no record uses, but does not have to.
 *
 * Activities that reference the record as their `rights` are left untouched and keep a reference
 * to a record that no longer exists; the SDK does not look for them. To remove the reference, call
 * {@link updateActivity} with `rights: null`, or with the rights the Activity should have
 * afterwards.
 *
 * With `rights.cid`, the PDS deletes the record only if it still has that CID (`swapRecord`),
 * rejecting a concurrent edit with {@link WriteRejectedError} (`code: "InvalidSwap"`). Without
 * `cid`, the record is deleted regardless of its current version.
 *
 * Deleting a record that is already gone succeeds, so calling again after
 * {@link WriteOutcomeUnknownError} is safe. With OAuth, the session needs `delete` permission on
 * `org.hypercerts.claim.rights`; in an organization (`{ repo }`), deleting a record created by
 * another member requires the `admin` role.
 *
 * @param context - The shared context from {@link createSDKContext}.
 * @param input - The rights record to delete. See {@link DeleteRightsInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the
 * Certified Group Service instead of the account's own repository; see {@link WriteOptions}.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns Resolves when the record is gone.
 * @throws {@link InvalidInputError} If `rights.uri` is not an `org.hypercerts.claim.rights` URI in
 * the repository written to, `rights.cid` is not a valid CID, or `input` or `input.rights` has
 * unknown fields. Nothing was sent.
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
 * import { deleteRights } from "@hypercerts-org/sdk/activity";
 *
 * // `context` comes from createSDKContext; `license` came from createRights.
 * await deleteRights(context, { rights: { uri: license.uri, cid: license.cid } });
 * ```
 *
 * @example Deleting the rights does not unlink them from an Activity
 * ```ts
 * import { deleteRights, updateActivity } from "@hypercerts-org/sdk/activity";
 *
 * await deleteRights(context, { rights: { uri: license.uri } });
 *
 * // The Activity still points at the deleted record. Clear it yourself.
 * await updateActivity(context, { activity: { uri: activityUri }, rights: null });
 * ```
 */
export const deleteRights = deleterOf<DeleteRightsInput>(
  "deleteRights",
  rights.main.$type,
  "rights",
);
