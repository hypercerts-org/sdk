import * as response from "@hypercerts-org/lexicon/app/certified/badge/response";
import { deleterOf } from "../internal/delete-record.js";
import type { RecordTarget } from "../internal/record-target.js";

/** The input of {@link deleteBadgeResponse}: the `app.certified.badge.response` record to delete. */
export interface DeleteBadgeResponseInput {
  /**
   * The badge response to delete, as `{ uri, cid? }`. Pass only `{ uri, cid }` (a result of
   * {@link respondToBadgeAward} already has exactly those two fields).
   */
  response: RecordTarget;
}

/**
 * Deletes a badge response (`app.certified.badge.response`), undoing {@link respondToBadgeAward},
 * from the repository written to.
 *
 * @remarks
 * Deletes only the response record in the recipient's repository. The award and the badge
 * definition are left untouched. If it was the recipient's only response, the award is again one
 * they have not answered; any other responses they made stay. The response's weight goes with it.
 *
 * The SDK has no operation that changes a response in place. To change an answer or a weight,
 * delete the response and call {@link respondToBadgeAward} again. These are two separate writes,
 * not one atomic change: between them the award has no response from this delete (any others
 * stay), and the new response has a new record key and a new `createdAt`. {@link respondToBadgeAward} does not look for an earlier
 * response, so calling it without deleting the old one leaves both.
 *
 * With `response.cid`, the PDS deletes the record only if it still has that CID (`swapRecord`),
 * rejecting a concurrent change with {@link WriteRejectedError} (`code: "InvalidSwap"`). Without
 * `cid`, the record is deleted regardless of its current version.
 *
 * Deleting a record that is already gone succeeds, so calling again after
 * {@link WriteOutcomeUnknownError} is safe. With OAuth, the session needs `delete` permission on
 * `app.certified.badge.response`; in an organization (`{ repo }`), deleting a response created by
 * another member requires the `admin` role.
 *
 * @param context - The shared context from {@link createSDKContext}.
 * @param input - The badge response to delete. See {@link DeleteBadgeResponseInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the
 * Certified Group Service instead of the account's own repository; see {@link WriteOptions}.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns Resolves when the record is gone.
 * @throws {@link InvalidInputError} If `response.uri` is not an `app.certified.badge.response` URI
 * in the repository written to (the recipient's, not the issuer's), `response.cid` is not a valid
 * CID, or `input` or `input.response` has unknown fields. Nothing was sent.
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
 * import { deleteBadgeResponse } from "@hypercerts-org/sdk/badge";
 *
 * // `context` comes from createSDKContext, signed in as the recipient; `responded` came from
 * // respondToBadgeAward.
 * await deleteBadgeResponse(context, { response: { uri: responded.uri, cid: responded.cid } });
 * ```
 *
 * @example Changing an answer: delete the response, then respond again
 * ```ts
 * import { deleteBadgeResponse, respondToBadgeAward } from "@hypercerts-org/sdk/badge";
 *
 * // `context` comes from createSDKContext, signed in as the recipient; `responded` came from
 * // respondToBadgeAward; `awardUri` is the URI of the award the response answers.
 * await deleteBadgeResponse(context, { response: { uri: responded.uri } });
 * await respondToBadgeAward(context, { award: { uri: awardUri }, response: "rejected" });
 * ```
 *
 * @example Passing the award URI instead of the response URI throws
 * ```ts
 * import { deleteBadgeResponse } from "@hypercerts-org/sdk/badge";
 *
 * // `context` comes from createSDKContext; `awardUri` is the URI of the award. Throws InvalidInputError
 * // before sending anything: the award is the issuer's record, not the recipient's answer to it.
 * await deleteBadgeResponse(context, { response: { uri: awardUri } });
 * ```
 */
export const deleteBadgeResponse = deleterOf<DeleteBadgeResponseInput>(
  "deleteBadgeResponse",
  response.main.$type,
  "response",
  {
    collectionHint:
      "Pass the URI of the app.certified.badge.response record to delete (the recipient's answer, not the award it answers or the badge definition).",
  },
);
