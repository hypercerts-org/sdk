import * as location from "@hypercerts-org/lexicon/app/certified/location";
import { deleterOf } from "../internal/delete-record.js";
import type { RecordTarget } from "../internal/record-target.js";

/** The input of {@link deleteLocation}: the `app.certified.location` record to delete. */
export interface DeleteLocationInput {
  /**
   * The location record to delete, as `{ uri, cid? }`: the result of {@link createLocation} is
   * exactly that.
   */
  location: RecordTarget;
}

/**
 * Deletes a location (`app.certified.location`) from the repository written to.
 *
 * @remarks
 * Deletes only the location record itself, and nothing is checked about who uses it. Records that
 * point at it (for example activities, attachments, features, collections, measurements,
 * evaluations and organizations) are left as they are: their strong references keep the CID of the
 * version they pinned, which no longer resolves to a record after the delete. Update those records
 * first if that matters.
 *
 * With `location.cid`, the PDS deletes the record only if it still has that CID (`swapRecord`),
 * rejecting a concurrent edit with {@link WriteRejectedError} (`code: "InvalidSwap"`). Without
 * `cid`, the record is deleted regardless of its current version.
 *
 * Deleting a record that is already gone succeeds, so calling again after
 * {@link WriteOutcomeUnknownError} is safe. With OAuth, the session needs `delete` permission on
 * `app.certified.location`; in an organization (`{ repo }`), deleting a record created by another
 * member requires the `admin` role.
 *
 * @param context - The shared context from {@link createSDKContext}.
 * @param input - The location record to delete. See {@link DeleteLocationInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the
 * Certified Group Service instead of the account's own repository; see {@link WriteOptions}.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns Resolves when the record is gone.
 * @throws {@link InvalidInputError} If `location.uri` is not an `app.certified.location` URI in the
 * repository written to, `location.cid` is not a valid CID, or `input` or `input.location` has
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
 * import { deleteLocation } from "@hypercerts-org/sdk/location";
 *
 * // `context` comes from createSDKContext; `created` came from createLocation.
 * await deleteLocation(context, { location: { uri: created.uri, cid: created.cid } });
 * ```
 *
 * @example The URI of another record type throws
 * ```ts
 * import { deleteLocation } from "@hypercerts-org/sdk/location";
 *
 * // Wrong: this is an Activity, so this throws InvalidInputError and nothing is sent.
 * await deleteLocation(context, { location: { uri: activity.uri } });
 *
 * // Right: the URI of the location record, for example one the Activity points at.
 * await deleteLocation(context, { location: { uri: created.uri } });
 * ```
 */
export const deleteLocation = deleterOf<DeleteLocationInput>(
  "deleteLocation",
  location.main.$type,
  "location",
);
