import * as award from "@hypercerts-org/lexicon/app/certified/badge/award";
import { deleterOf } from "../internal/delete-record.js";
import type { RecordTarget } from "../internal/record-target.js";

/** The input of {@link deleteBadgeAward}: the `app.certified.badge.award` record to delete. */
export interface DeleteBadgeAwardInput {
  /**
   * The badge award record to delete, as `{ uri, cid? }`. Pass only `{ uri, cid }` (not the full
   * {@link AwardBadgeResult} object from {@link awardBadge}, which carries `definition` and is
   * rejected with `InvalidInputError`).
   */
  award: RecordTarget;
}

/**
 * Deletes (revokes) a badge award (`app.certified.badge.award`) from the issuer repository written
 * to.
 *
 * @remarks
 * Deletes only the award record itself. The badge definition, the subject, and any
 * `app.certified.badge.response` records created by the recipient in their own repository are left
 * untouched.
 *
 * With `award.cid`, the PDS deletes the record only if it still has that CID (`swapRecord`),
 * rejecting a concurrent change with {@link WriteRejectedError} (`code: "InvalidSwap"`). Without
 * `cid`, the record is deleted regardless of its current version.
 *
 * Deleting a record that is already gone succeeds, so calling again after
 * {@link WriteOutcomeUnknownError} is safe. With OAuth, the session needs `delete` permission on
 * `app.certified.badge.award`; in an organization (`{ repo }`), deleting an award created by
 * another member requires the `admin` role.
 *
 * @param context - The shared context from {@link createSDKContext}.
 * @param input - The badge award record to delete. See {@link DeleteBadgeAwardInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the
 * Certified Group Service instead of the account's own repository; see {@link WriteOptions}.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns Resolves when the record is gone.
 * @throws {@link InvalidInputError} If `award.uri` is not an `app.certified.badge.award` URI in the
 * repository written to, `award.cid` is not a valid CID, or `input` or `input.award` has unknown
 * fields (such as passing a full {@link AwardBadgeResult}). Nothing was sent.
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
 * import { deleteBadgeAward } from "@hypercerts-org/sdk/badge";
 *
 * // `context` comes from createSDKContext; `awarded` came from awardBadge.
 * await deleteBadgeAward(context, { award: { uri: awarded.uri, cid: awarded.cid } });
 * ```
 *
 * @example Passing a badge definition URI instead of the award URI throws
 * ```ts
 * import { deleteBadgeAward } from "@hypercerts-org/sdk/badge";
 *
 * // Throws InvalidInputError before sending anything: pass the award URI, not its definition or subject.
 * await deleteBadgeAward(context, { award: { uri: definitionUri } });
 * ```
 */
export const deleteBadgeAward = deleterOf<DeleteBadgeAwardInput>(
  "deleteBadgeAward",
  award.main.$type,
  "award",
  {
    collectionHint:
      "Pass the URI of the app.certified.badge.award record to delete (not its badge definition or subject).",
  },
);
