import * as contribution from "@hypercerts-org/lexicon/org/hypercerts/claim/contribution";
import { type StandaloneCreator, standaloneCreatorOf } from "../internal/create-record.js";
import { dateRange, optionalText } from "../internal/input.js";
import { type RecordKind, recordKind } from "../internal/record-kind.js";

/** The data of a new `org.hypercerts.claim.contribution` record. */
export interface ContributionInput {
  /** The contributor's role or title. At most 100 characters. */
  role?: string | undefined;
  /** What the contribution concretely involved. At most 1000 characters. */
  contributionDescription?: string | undefined;
  /** An ISO 8601 date-time. Should fall within the Activity's timeframe; this is not checked. */
  startDate?: string | undefined;
  /** An ISO 8601 date-time, not before `startDate`. */
  endDate?: string | undefined;
  /** An ISO 8601 date-time. Defaults to the time of the call. */
  createdAt?: string | undefined;
}

export const contributionKind: RecordKind<ContributionInput> = recordKind(
  contribution.main,
  {
    role: optionalText,
    contributionDescription: optionalText,
    startDate: optionalText,
    endDate: optionalText,
  },
  {},
  { refinements: [dateRange] },
);

/**
 * Creates a contribution record (`org.hypercerts.claim.contribution`), the details of one
 * contributor's work, in the authenticated account's repo.
 *
 * @remarks
 * The record key is a new TID chosen by the SDK, or `options.rkey` when supplied (the lexicon key
 * rule is `tid`, so a supplied key must be a valid TID; an invalid key throws `InvalidInputError`
 * before any request, and a taken key throws `RecordAlreadyExistsError` without overwriting the
 * existing record), and `createdAt` defaults to the time of the call. The dates are not compared
 * with any Activity's timeframe.
 *
 * Nothing is looked up or deduplicated: calling this twice creates two records. To use a record
 * that already exists, pass its URI as a contributor's `details` to {@link createActivity}. For a
 * role that needs no record of its own, pass `{ inline: "<role>" }` there instead.
 *
 * @param context - The shared context from {@link createSDKContext}. Its client must be
 * authenticated.
 * @param input - The contribution's data. See {@link ContributionInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the Certified Group Service instead of the account's own repository; see {@link WriteOptions}. Needs `cgs` on the context.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 *   `{ rkey }`: the record key of the new record; must be a valid TID (`tid` rule). Omitted, a fresh TID is generated. See {@link CreateOptions}.
 * @returns The new record's URI and CID.
 * @throws {@link InvalidInputError} If `input` has an unknown field, an `endDate` before its
 * `startDate`, an invalid `rkey`, or a value the lexicon does not allow. Nothing was written.
 * @throws {@link RecordAlreadyExistsError} If the supplied `rkey` is already taken. A confirmed
 * refusal writes nothing and leaves the existing record unchanged; an identical keyed retry on your
 * own repository (same content/CID) is a no-op returning the existing record instead. After an
 * uncertain CGS answer, this error can be raised after records were written: check `attempted`.
 * @throws {@link ServiceAuthError} For organization writes through CGS (`{ repo }`), if the
 * account's PDS refuses or fails to issue a service-auth token. Nothing was sent to CGS.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 * 64 bytes or, for a `did:key` signer, does not verify. Other keys get only the length check.
 * @throws {@link Error} If the client is not authenticated.
 * @throws {@link WriteRejectedError} If the PDS rejected the write (HTTP 4xx).
 * @throws {@link WriteOutcomeUnknownError} If the PDS gave no usable answer. Without `rkey`, not safe
 * to call again: a retry can duplicate records under new keys. With a supplied `rkey`, calling again
 * is safe while the record at that key exists: it either creates the record or fails with
 * {@link RecordAlreadyExistsError}; check that URI and compare its CID with `attempted` before
 * relying on it.
 * @throws {@link WriteResultMismatchError} If the PDS reported a different URI or CID than the SDK
 * computed.
 *
 * @example
 * ```ts
 * import { createContribution } from "@hypercerts-org/sdk/activity";
 *
 * const details = await createContribution(context, {
 *   role: "Field coordinator",
 *   contributionDescription: "Organised the planting days.",
 *   startDate: "2024-03-01T00:00:00Z",
 *   endDate: "2024-06-30T00:00:00Z",
 * });
 * ```
 */
export const createContribution: StandaloneCreator<ContributionInput> = standaloneCreatorOf(
  "createContribution",
  contributionKind,
);
