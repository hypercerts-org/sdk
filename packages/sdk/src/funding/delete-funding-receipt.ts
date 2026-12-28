import * as receipt from "@hypercerts-org/lexicon/org/hypercerts/funding/receipt";
import { deleterOf } from "../internal/delete-record.js";
import type { RecordTarget } from "../internal/record-target.js";

/** The input of {@link deleteFundingReceipt}: the `org.hypercerts.funding.receipt` record to delete. */
export interface DeleteFundingReceiptInput {
  /**
   * The funding receipt to delete, as `{ uri, cid? }`. Pass only `{ uri, cid }` (not the full
   * {@link CreateFundingReceiptResult} or {@link UpdateFundingReceiptResult}, which can carry extra
   * `from`, `to`, `via` or `for` fields and are rejected with `InvalidInputError`).
   */
  receipt: RecordTarget;
}

/**
 * Deletes a funding receipt (`org.hypercerts.funding.receipt`) from the repository written to.
 *
 * @remarks
 * Deletes only the receipt record itself. The Activities, Projects, Organizations and other
 * records it referenced, and any records that point at it, are left untouched.
 *
 * With `receipt.cid`, the PDS deletes the record only if it still has that CID (`swapRecord`),
 * rejecting a concurrent edit with {@link WriteRejectedError} (`code: "InvalidSwap"`). Without
 * `cid`, the record is deleted regardless of its current version.
 *
 * Deleting a record that is already gone succeeds, so calling again after
 * {@link WriteOutcomeUnknownError} is safe. With OAuth, the session needs `delete` permission on
 * `org.hypercerts.funding.receipt`; in an organization (`{ repo }`), deleting a record created by
 * another member requires the `admin` role, and CGS returns `WriteRejectedError` 403 naming the
 * missing role or API key scope.
 *
 * @param context - The shared context from {@link createSDKContext}.
 * @param input - The funding receipt to delete. See {@link DeleteFundingReceiptInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the
 * Certified Group Service instead of the account's own repository; see {@link WriteOptions}.
 * `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns Resolves when the record is gone.
 * @throws {@link InvalidInputError} If `receipt.uri` is not an `org.hypercerts.funding.receipt` URI
 * in the repository written to, `receipt.cid` is not a valid CID, or `input` or `input.receipt` has
 * unknown fields (such as passing a full create or update result). Nothing was sent.
 * @throws {@link ServiceAuthError} For organization writes through CGS (`{ repo }`), if the
 * account's PDS refuses or fails to issue a service-auth token. Nothing was sent to CGS.
 * @throws {@link WriteRejectedError} If the PDS or CGS rejected the delete (HTTP 4xx), including
 * `"InvalidSwap"` when `cid` no longer matches or the repository is no longer at the `swapCommit`
 * you passed, or HTTP 403 when the organization member lacks permission. Nothing was deleted.
 * @throws {@link WriteOutcomeUnknownError} If no usable answer came back. Safe to call again.
 * @throws {@link Error} If the client is not authenticated.
 *
 * @example
 * ```ts
 * import { deleteFundingReceipt } from "@hypercerts-org/sdk/funding";
 *
 * // `context` comes from createSDKContext; `created` came from createFundingReceipt.
 * await deleteFundingReceipt(context, { receipt: { uri: created.uri, cid: created.cid } });
 * ```
 *
 * @example Passing the whole create result can throw
 * ```ts
 * import { deleteFundingReceipt } from "@hypercerts-org/sdk/funding";
 *
 * // Wrong: throws InvalidInputError when `created` has fields besides `{ uri, cid }` (`for` or a `{ uri }`
 * // party, when the input had them).
 * await deleteFundingReceipt(context, { receipt: created });
 *
 * // Right: pass only the URI and CID.
 * await deleteFundingReceipt(context, { receipt: { uri: created.uri, cid: created.cid } });
 * ```
 */
export const deleteFundingReceipt = deleterOf<DeleteFundingReceiptInput>(
  "deleteFundingReceipt",
  receipt.main.$type,
  "receipt",
);
