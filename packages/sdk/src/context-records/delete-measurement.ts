import * as measurement from "@hypercerts-org/lexicon/org/hypercerts/context/measurement";
import { deleterOf } from "../internal/delete-record.js";
import type { RecordTarget } from "../internal/record-target.js";

/** The input of {@link deleteMeasurement}: the `org.hypercerts.context.measurement` record to delete. */
export interface DeleteMeasurementInput {
  /**
   * The measurement record to delete, as `{ uri, cid? }`. Pass only `{ uri, cid }` (not the full
   * {@link CreateMeasurementResult} object from {@link createMeasurement}, which can carry extra fields and is
   * rejected with `InvalidInputError`).
   */
  measurement: RecordTarget;
}

/**
 * Deletes a Measurement (`org.hypercerts.context.measurement`) from the repository written to.
 *
 * @remarks
 * Deletes only the Measurement record itself. Its subjects and locations are left untouched, and so are the Evaluations that list it in `measurements`.
 * Nothing checks whether other records still point at it, and nothing is cascaded: a strong
 * reference to the deleted record stays in the records that hold it and no longer resolves.
 *
 * With `measurement.cid`, the PDS deletes the record only if it still has that CID (`swapRecord`),
 * rejecting a concurrent edit with {@link WriteRejectedError} (`code: "InvalidSwap"`). Without
 * `cid`, the record is deleted regardless of its current version.
 *
 * Deleting a record that is already gone succeeds, so calling again after
 * {@link WriteOutcomeUnknownError} is safe. With OAuth, the session needs `delete` permission on
 * `org.hypercerts.context.measurement`; in an organization (`{ repo }`), deleting a record created
 * by another member requires the `admin` role.
 *
 * @param context - The shared context from {@link createSDKContext}.
 * @param input - The measurement record to delete. See {@link DeleteMeasurementInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the
 * Certified Group Service instead of the account's own repository; see {@link WriteOptions}.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns Resolves when the record is gone.
 * @throws {@link InvalidInputError} If `measurement.uri` is not an
 * `org.hypercerts.context.measurement` URI in the repository written to, `measurement.cid` is not a
 * valid CID, or `input` or `input.measurement` has unknown fields (such as passing a full {@link
 * CreateMeasurementResult}). Nothing was sent.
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
 * import { deleteMeasurement } from "@hypercerts-org/sdk/context";
 *
 * // `context` comes from createSDKContext; `created` came from createMeasurement.
 * await deleteMeasurement(context, { measurement: { uri: created.uri, cid: created.cid } });
 * ```
 *
 * @example Passing the whole create result can throw
 * ```ts
 * import { deleteMeasurement } from "@hypercerts-org/sdk/context";
 *
 * // Wrong: throws InvalidInputError when `created` has fields besides `{ uri, cid }` (`subjects` or `locations`, when the input had them).
 * await deleteMeasurement(context, { measurement: created });
 *
 * // Right: pass only the URI and CID.
 * await deleteMeasurement(context, { measurement: { uri: created.uri, cid: created.cid } });
 * ```
 */
export const deleteMeasurement = deleterOf<DeleteMeasurementInput>(
  "deleteMeasurement",
  measurement.main.$type,
  "measurement",
);
