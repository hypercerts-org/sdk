import * as feature from "@hypercerts-org/lexicon/org/hypercerts/entity/feature";
import { deleterOf } from "../internal/delete-record.js";
import type { RecordTarget } from "../internal/record-target.js";

/** The input of {@link deleteFeature}: the `org.hypercerts.entity.feature` record to delete. */
export interface DeleteFeatureInput {
  /**
   * The Feature to delete, as `{ uri, cid? }`. Pass only `{ uri, cid }` (not the full
   * {@link CreateFeatureResult} object from {@link createFeature}, which carries `tags` and
   * `locations` and is rejected with `InvalidInputError`).
   */
  feature: RecordTarget;
}

/**
 * Deletes a Feature (`org.hypercerts.entity.feature`) from the repository written to.
 *
 * @remarks
 * Deletes only the Feature record itself, and nothing is checked about who uses it. The tags and
 * locations it pointed at are left untouched, and so are Collections that list it and records that
 * are about it (measurements, evaluations and the like): their strong references keep the CID of
 * the version they pinned, which no longer resolves to a record after the delete. Update those
 * records first if that matters.
 *
 * With `feature.cid`, the PDS deletes the record only if it still has that CID (`swapRecord`),
 * rejecting a concurrent edit with {@link WriteRejectedError} (`code: "InvalidSwap"`). Without
 * `cid`, the record is deleted regardless of its current version.
 *
 * Deleting a record that is already gone succeeds, so calling again after
 * {@link WriteOutcomeUnknownError} is safe. With OAuth, the session needs `delete` permission on
 * `org.hypercerts.entity.feature`; in an organization (`{ repo }`), deleting a record created by
 * another member requires the `admin` role.
 *
 * @param context - The shared context from {@link createSDKContext}.
 * @param input - The Feature to delete. See {@link DeleteFeatureInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the
 * Certified Group Service instead of the account's own repository; see {@link WriteOptions}.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns Resolves when the record is gone.
 * @throws {@link InvalidInputError} If `feature.uri` is not an `org.hypercerts.entity.feature` URI
 * in the repository written to, `feature.cid` is not a valid CID, or `input` or `input.feature` has
 * unknown fields (such as passing a full {@link CreateFeatureResult}). Nothing was sent.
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
 * import { deleteFeature } from "@hypercerts-org/sdk/feature";
 *
 * // `context` comes from createSDKContext; `created` came from createFeature.
 * await deleteFeature(context, { feature: { uri: created.uri, cid: created.cid } });
 * ```
 *
 * @example Passing the whole create result throws
 * ```ts
 * import { deleteFeature } from "@hypercerts-org/sdk/feature";
 *
 * // Wrong: `created` has `tags` and `locations` besides `{ uri, cid }`, so this throws InvalidInputError.
 * await deleteFeature(context, { feature: created });
 *
 * // Right: pass only the URI and CID.
 * await deleteFeature(context, { feature: { uri: created.uri, cid: created.cid } });
 * ```
 */
export const deleteFeature = deleterOf<DeleteFeatureInput>(
  "deleteFeature",
  feature.main.$type,
  "feature",
);
