import * as contribution from "@hypercerts-org/lexicon/org/hypercerts/claim/contribution";
import type { SDKContext } from "../context.js";
import { assertDatesInOrder, nullableText } from "../internal/input.js";
import { applyNullableFields } from "../internal/patch.js";
import type { RecordTarget } from "../internal/record-target.js";
import { createRecordPatchSpec, runRecordPatch } from "../internal/record-update.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import type { WriteOptions } from "../write-options.js";

/**
 * The fields to change on an existing `org.hypercerts.claim.contribution` record.
 *
 * @remarks
 * Omitted (`undefined`) fields keep their existing values (including `createdAt` and any extra
 * fields on the stored record); `null` removes a field. Every field of this input can be
 * cleared: none is required on the record.
 */
export interface UpdateContributionInput {
  /**
   * The contribution to update, as `{ uri, cid? }`, for example the `{ uri, cid }` returned by
   * {@link createContribution}. An object with other fields is rejected with `InvalidInputError`.
   */
  contribution: RecordTarget;
  /** The contributor's new role or title (at most 100 characters), or `null` to clear it. */
  role?: string | null | undefined;
  /** What the contribution concretely involved (at most 1000 characters), or `null` to clear it. */
  contributionDescription?: string | null | undefined;
  /**
   * An ISO 8601 date-time, or `null` to clear it. Should fall within the Activity's timeframe; this
   * is not checked.
   */
  startDate?: string | null | undefined;
  /**
   * An ISO 8601 date-time, not before the resulting `startDate`, or `null` to clear it.
   */
  endDate?: string | null | undefined;
}

/**
 * Updates an existing contribution record (`org.hypercerts.claim.contribution`) in the signed-in
 * account's repository (or an organization's with `{ repo: orgDid }`), preserving `createdAt` and
 * any untouched fields.
 *
 * @param context - SDK context from {@link createSDKContext}, with an authenticated client or, for
 *   `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and no
 *   client.
 * @param input - The contribution `{ uri, cid? }` and at least one field to update or clear
 *   (`null` clears a field; omitted fields stay as they are). See {@link UpdateContributionInput}.
 * @param options - Optional write options. Pass `{ repo: orgDid }` to update a contribution in an
 *   organization's repository through the Certified Group Service.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns The contribution's URI and its new CID.
 *
 * @throws {@link InvalidInputError} Invalid input, no fields to update, an `endDate` before the
 *   resulting `startDate` (the stored date included), a URI that is not an
 *   `org.hypercerts.claim.contribution` record or belongs to another repository, or a resulting
 *   record that fails lexicon validation. Nothing was written.
 * @throws {@link RecordResolutionError} The contribution or its repository cannot be read
 *   (`reason: "not_found"` or `"unavailable"`), or the stored record is not a valid
 *   `org.hypercerts.claim.contribution` record (`reason: "invalid"`). Nothing was written.
 * @throws {@link ServiceAuthError} For organization writes through CGS, the signed-in account's PDS
 *   could not issue a service-auth token. Nothing was sent to CGS.
 * @throws {@link WriteRejectedError} The PDS or CGS rejected the write, including
 *   `code: "InvalidSwap"` when `contribution.cid` does not match or the contribution changed
 *   concurrently. Nothing was written. A stale `contribution.cid` fails again: call again without
 *   it, or with the current CID. With a `swapCommit` you passed, `InvalidSwap` also means the
 *   repository is no longer at it: pass a current one.
 * @throws {@link WriteOutcomeUnknownError} No usable answer came back. Check `attempted` before
 *   retrying.
 * @throws {@link WriteResultMismatchError} The PDS reported a different URI or CID than computed.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is
 *   not 64 bytes or, for a `did:key` signer, does not verify. Nothing was written.
 * @throws {@link Error} The client is not authenticated.
 *
 * @remarks
 * The record has no reference fields, so nothing but the contribution itself is read or written:
 * one read, then one `putRecord` guarded by `swapRecord`. The record's `createdVia` signature is
 * replaced: see {@link CreateSDKContextOptions.signer}.
 *
 * `endDate` is checked against the dates the updated record would have, so changing only one date
 * fails when it falls on the wrong side of the stored other one. Neither date is compared with any
 * Activity's timeframe.
 *
 * Activities that reference this record are left untouched. They keep the CID they pinned, which
 * is not the record's CID after this call, and the SDK does not look for them. To point an
 * Activity at a different contribution, use {@link updateActivity}.
 *
 * @example
 * ```ts
 * import { updateContribution } from "@hypercerts-org/sdk/activity";
 *
 * // `context` comes from createSDKContext; `details` came from createContribution.
 * const updated = await updateContribution(context, {
 *   contribution: { uri: details.uri, cid: details.cid },
 *   role: "Lead coordinator",
 *   endDate: "2024-07-31T00:00:00Z",
 * });
 * ```
 *
 * @example Moving one date past the stored other one throws
 * ```ts
 * import { updateContribution } from "@hypercerts-org/sdk/activity";
 *
 * // Wrong: the stored startDate is 2024-03-01, so this endDate is before it and throws InvalidInputError.
 * await updateContribution(context, {
 *   contribution: details,
 *   endDate: "2024-02-01T00:00:00Z",
 * });
 *
 * // Right: move both dates together (or pass `null` to clear the one in the way).
 * await updateContribution(context, {
 *   contribution: details,
 *   startDate: "2024-01-01T00:00:00Z",
 *   endDate: "2024-02-01T00:00:00Z",
 * });
 * ```
 */
export async function updateContribution(
  context: SDKContext,
  input: UpdateContributionInput,
  options?: WriteOptions,
): Promise<StrongRef> {
  return runRecordPatch(context, CONTRIBUTION_PATCH_SPEC, input, options, (build, parsed) => {
    const target = {
      operation: build.operation,
      noun: "Contribution",
      uri: parsed.contribution.uri,
    };
    assertDatesInOrder(target, parsed, parsed);
    return {
      slots: [],
      media: {},
      buildRecord: (current) => {
        const next = applyNullableFields(current, parsed, PATCH_FIELDS);
        assertDatesInOrder(target, parsed, next);
        return next as Omit<contribution.Main, "$type">;
      },
      toResult: (written) => written,
    };
  });
}

const PATCH_FIELDS = ["role", "contributionDescription", "startDate", "endDate"] as const;

const CONTRIBUTION_PATCH_SPEC = createRecordPatchSpec({
  operation: "updateContribution",
  schema: contribution.main,
  noun: "Contribution",
  targetField: "contribution",
  fields: {
    role: nullableText,
    contributionDescription: nullableText,
    startDate: nullableText,
    endDate: nullableText,
  },
});
