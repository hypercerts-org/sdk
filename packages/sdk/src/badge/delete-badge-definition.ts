import * as definition from "@hypercerts-org/lexicon/app/certified/badge/definition";
import { deleterOf } from "../internal/delete-record.js";
import type { RecordTarget } from "../internal/record-target.js";

/** The input of {@link deleteBadgeDefinition}: the `app.certified.badge.definition` record to delete. */
export interface DeleteBadgeDefinitionInput {
  /**
   * The badge definition to delete, as `{ uri, cid? }`. Pass only `{ uri, cid }` (not the
   * `definition` entry of an {@link AwardBadgeResult}, which also has `created` and is rejected with
   * `InvalidInputError`).
   */
  definition: RecordTarget;
}

/**
 * Deletes a badge definition (`app.certified.badge.definition`) from the repository written to.
 *
 * @remarks
 * Deletes only the definition record. **Existing awards are not changed.** An award pins the
 * definition by its URI and CID, so every award already made keeps pointing at the deleted
 * definition: the reference dangles. The SDK does not look for awards that use the definition (they
 * live in the issuers' repositories), does not delete them and does not check them before
 * deleting. To take an award back, delete it with {@link deleteBadgeAward}.
 *
 * A deleted definition cannot be awarded any more: {@link awardBadge} with its `{ uri }` fails with
 * {@link RecordResolutionError}. To stop new awards but keep the definition, use
 * {@link updateBadgeDefinition} with `allowedIssuers: []`.
 *
 * With `definition.cid`, the PDS deletes the record only if it still has that CID (`swapRecord`),
 * rejecting a concurrent change with {@link WriteRejectedError} (`code: "InvalidSwap"`). Without
 * `cid`, the record is deleted regardless of its current version.
 *
 * Deleting a record that is already gone succeeds, so calling again after
 * {@link WriteOutcomeUnknownError} is safe. With OAuth, the session needs `delete` permission on
 * `app.certified.badge.definition`; in an organization (`{ repo }`), deleting a definition created
 * by another member requires the `admin` role.
 *
 * @param context - The shared context from {@link createSDKContext}.
 * @param input - The badge definition to delete. See {@link DeleteBadgeDefinitionInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the
 * Certified Group Service instead of the account's own repository; see {@link WriteOptions}.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns Resolves when the record is gone.
 * @throws {@link InvalidInputError} If `definition.uri` is not an `app.certified.badge.definition`
 * URI in the repository written to, `definition.cid` is not a valid CID, or `input` or
 * `input.definition` has unknown fields (such as the `definition` of an {@link AwardBadgeResult},
 * which also has `created`). Nothing was sent.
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
 * import { deleteBadgeDefinition } from "@hypercerts-org/sdk/badge";
 *
 * // `context` comes from createSDKContext; `created` came from createBadgeDefinition.
 * await deleteBadgeDefinition(context, { definition: { uri: created.uri, cid: created.cid } });
 * ```
 *
 * @example Passing an award URI instead of the definition URI throws
 * ```ts
 * import { deleteBadgeDefinition } from "@hypercerts-org/sdk/badge";
 *
 * // `context` comes from createSDKContext; `awardUri` is the URI of an award that uses the
 * // definition. Throws InvalidInputError before sending anything: pass the definition URI. To take an
 * // award back, use deleteBadgeAward.
 * await deleteBadgeDefinition(context, { definition: { uri: awardUri } });
 * ```
 */
export const deleteBadgeDefinition = deleterOf<DeleteBadgeDefinitionInput>(
  "deleteBadgeDefinition",
  definition.main.$type,
  "definition",
  {
    collectionHint:
      "Pass the URI of the app.certified.badge.definition record to delete (not an award that uses it). To take an award back, use deleteBadgeAward.",
  },
);
