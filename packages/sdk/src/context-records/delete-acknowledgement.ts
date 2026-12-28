import * as acknowledgement from "@hypercerts-org/lexicon/org/hypercerts/context/acknowledgement";
import { deleterOf } from "../internal/delete-record.js";
import type { RecordTarget } from "../internal/record-target.js";

/** The input of {@link deleteAcknowledgement}: the `org.hypercerts.context.acknowledgement` record to delete. */
export interface DeleteAcknowledgementInput {
  /**
   * The acknowledgement record to delete, as `{ uri, cid? }`. Pass only `{ uri, cid }` (not the full
   * {@link CreateAcknowledgementResult} object from {@link createAcknowledgement}, which can carry extra fields and is
   * rejected with `InvalidInputError`).
   */
  acknowledgement: RecordTarget;
}

/**
 * Deletes an Acknowledgement (`org.hypercerts.context.acknowledgement`) from the repository written to.
 *
 * @remarks
 * Deletes only the Acknowledgement record itself. The acknowledged subject and context are left untouched.
 * Deleting removes the acknowledgement; it does not record a rejection. To say "no" while keeping
 * the record, use {@link updateAcknowledgement} with `acknowledged: false`.
 * Nothing checks whether other records still point at it, and nothing is cascaded: a strong
 * reference to the deleted record stays in the records that hold it and no longer resolves.
 *
 * With `acknowledgement.cid`, the PDS deletes the record only if it still has that CID (`swapRecord`),
 * rejecting a concurrent edit with {@link WriteRejectedError} (`code: "InvalidSwap"`). Without
 * `cid`, the record is deleted regardless of its current version.
 *
 * Deleting a record that is already gone succeeds, so calling again after
 * {@link WriteOutcomeUnknownError} is safe. With OAuth, the session needs `delete` permission on
 * `org.hypercerts.context.acknowledgement`; in an organization (`{ repo }`), deleting a record created
 * by another member requires the `admin` role.
 *
 * @param context - The shared context from {@link createSDKContext}.
 * @param input - The acknowledgement record to delete. See {@link DeleteAcknowledgementInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the
 * Certified Group Service instead of the account's own repository; see {@link WriteOptions}.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns Resolves when the record is gone.
 * @throws {@link InvalidInputError} If `acknowledgement.uri` is not an
 * `org.hypercerts.context.acknowledgement` URI in the repository written to, `acknowledgement.cid`
 * is not a valid CID, or `input` or `input.acknowledgement` has unknown fields (such as passing a
 * full {@link CreateAcknowledgementResult}). Nothing was sent.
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
 * import { deleteAcknowledgement } from "@hypercerts-org/sdk/context";
 *
 * // `context` comes from createSDKContext; `created` came from createAcknowledgement.
 * await deleteAcknowledgement(context, { acknowledgement: { uri: created.uri, cid: created.cid } });
 * ```
 *
 * @example Passing the whole create result can throw
 * ```ts
 * import { deleteAcknowledgement } from "@hypercerts-org/sdk/context";
 *
 * // Wrong: throws InvalidInputError when `created` has fields besides `{ uri, cid }` (`subject`, which a create result always has, and `context` when the input had one).
 * await deleteAcknowledgement(context, { acknowledgement: created });
 *
 * // Right: pass only the URI and CID.
 * await deleteAcknowledgement(context, { acknowledgement: { uri: created.uri, cid: created.cid } });
 * ```
 */
export const deleteAcknowledgement = deleterOf<DeleteAcknowledgementInput>(
  "deleteAcknowledgement",
  acknowledgement.main.$type,
  "acknowledgement",
);
