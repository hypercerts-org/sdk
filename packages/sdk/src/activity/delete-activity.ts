import * as activity from "@hypercerts-org/lexicon/org/hypercerts/claim/activity";
import { deleterOf } from "../internal/delete-record.js";
import type { RecordTarget } from "../internal/record-target.js";

/** The input of {@link deleteActivity}: the `org.hypercerts.claim.activity` record to delete. */
export interface DeleteActivityInput {
  /**
   * The activity record to delete, as `{ uri, cid? }`. Pass only `{ uri, cid }` (not the full
   * {@link CreateActivityResult} object from {@link createActivity}, which carries extra fields
   * and is rejected with `InvalidInputError`).
   */
  activity: RecordTarget;
}

/**
 * Deletes an Activity (`org.hypercerts.claim.activity`) from the repository written to.
 *
 * @remarks
 * Deletes only the Activity record itself. Supporting records it pointed at (rights, locations,
 * contributions, contributor information, tags) and any Projects, Collections or context records
 * referencing it are left untouched.
 *
 * With `activity.cid`, the PDS deletes the record only if it still has that CID (`swapRecord`),
 * rejecting a concurrent edit with {@link WriteRejectedError} (`code: "InvalidSwap"`). Without
 * `cid`, the record is deleted regardless of its current version.
 *
 * Deleting a record that is already gone succeeds, so calling again after
 * {@link WriteOutcomeUnknownError} is safe. With OAuth, the session needs `delete` permission on
 * `org.hypercerts.claim.activity`; in an organization (`{ repo }`), deleting a record created by
 * another member requires the `admin` role.
 *
 * @param context - The shared context from {@link createSDKContext}.
 * @param input - The activity record to delete. See {@link DeleteActivityInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the
 * Certified Group Service instead of the account's own repository; see {@link WriteOptions}.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns Resolves when the record is gone.
 * @throws {@link InvalidInputError} If `activity.uri` is not an `org.hypercerts.claim.activity` URI
 * in the repository written to, `activity.cid` is not a valid CID, or `input` or `input.activity`
 * has unknown fields (such as passing a full {@link CreateActivityResult}). Nothing was sent.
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
 * import { deleteActivity } from "@hypercerts-org/sdk/activity";
 *
 * // `context` comes from createSDKContext; `created` came from createActivity.
 * await deleteActivity(context, { activity: { uri: created.uri, cid: created.cid } });
 * ```
 *
 * @example Passing the whole create result throws
 * ```ts
 * import { deleteActivity } from "@hypercerts-org/sdk/activity";
 *
 * // Wrong: `created` has more fields than `{ uri, cid }`, so this throws InvalidInputError.
 * await deleteActivity(context, { activity: created });
 *
 * // Right: pass only the URI and CID.
 * await deleteActivity(context, { activity: { uri: created.uri, cid: created.cid } });
 * ```
 */
export const deleteActivity = deleterOf<DeleteActivityInput>(
  "deleteActivity",
  activity.main.$type,
  "activity",
);
