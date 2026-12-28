import { l, type UriString } from "@atproto/lex";
import * as acknowledgement from "@hypercerts-org/lexicon/org/hypercerts/context/acknowledgement";
import * as defs from "@hypercerts-org/lexicon/org/hypercerts/defs";
import { optionalText } from "../internal/input.js";
import { type RecordKind, recordKind } from "../internal/record-kind.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import {
  type ExistingRecord,
  isExistingRecord,
  type SupportingRecordRef,
} from "../internal/slots.js";
import { creatorWithoutCreatedOf, existingRecordInput, existingRecordReference } from "./shared.js";

/** The data of a new `org.hypercerts.context.acknowledgement` record. */
export interface AcknowledgementInput {
  /**
   * The record being acknowledged: `{ uri }` of an existing record of any type (an Activity, a
   * contributor-information record, an evaluation, ...). Pinned by the CID read before the write
   * and never modified.
   */
  subject: ExistingRecord;
  /** `true` to acknowledge the relationship, `false` to reject it. */
  acknowledged: boolean;
  /**
   * What the acknowledgement is in the context of, for example the Collection that includes an
   * Activity, or the Activity that includes a contributor:
   * - a string is stored as a URI as it is: a lightweight reference that is never fetched and has
   *   no CID, so it does not pin a version;
   * - `{ uri }` of an existing record is stored as a strong reference, pinned by the CID read
   *   before the write, so the acknowledgement says which version of it was meant.
   */
  context?: string | ExistingRecord | undefined;
  /** An optional plain-text comment. At most 10000 characters and 1000 graphemes. */
  comment?: string | undefined;
  /** An ISO 8601 date-time. Defaults to the time of the call. */
  createdAt?: string | undefined;
}

/**
 * The result of {@link createAcknowledgement}: the new Acknowledgement's URI and CID, and the CIDs
 * of the records it points at.
 *
 * @remarks
 * `subject` is always present, and `context` only when the input's `context` was `{ uri }`. Both
 * have `created: false`: an acknowledgement creates no record besides itself.
 */
export interface CreateAcknowledgementResult extends StrongRef {
  /** The subject with the CID it was pinned at. */
  subject: SupportingRecordRef;
  /** The context with the CID it was pinned at, when `context` was `{ uri }`. */
  context?: SupportingRecordRef;
}

const contextInput = l.custom<string | ExistingRecord>(
  (value): value is string | ExistingRecord => typeof value === "string" || isExistingRecord(value),
  "must be a URI string, stored as it is, or { uri } of an existing record, stored as a strong reference",
);

const acknowledgementKind: RecordKind<AcknowledgementInput> = recordKind(
  acknowledgement.main,
  {
    subject: existingRecordInput,
    acknowledged: l.boolean(),
    context: l.optional(contextInput),
    comment: optionalText,
  },
  {
    // A `{ uri }` arrives here already stored as a strong reference (see `typed` below).
    context: (_build, _field, value: string | object) =>
      Promise.resolve(
        typeof value === "string" ? defs.uri.build({ uri: value as UriString }) : value,
      ),
  },
  {
    references: {
      subject: existingRecordReference,
      // Only `{ uri }` is a reference. The union has the strong reference as a member, so it is
      // stored with its `$type`.
      context: { kind: undefined, many: false, when: isExistingRecord, typed: true },
    },
  },
);

/**
 * Creates an Acknowledgement (`org.hypercerts.context.acknowledgement`), the acknowledging side
 * of a link between two records, in the authenticated account's repo.
 *
 * @remarks
 * The acknowledgement is written to the signed-in account's repo, or with `{ repo }` to an
 * organization's through the Certified Group Service. The SDK does not check that the account has any
 * relationship to the subject: that is for whoever reads the acknowledgement to judge. The
 * acknowledged record is not modified and does not learn about it.
 *
 * `subject` is `{ uri }` of an existing record of any type; the SDK reads it for its current CID
 * and stores a strong reference. `acknowledged: false` records a rejection. `context` is a URI
 * string, stored as it is and never fetched, or `{ uri }` of an existing record, stored as a strong
 * reference pinned to its current CID; use `{ uri }` when the acknowledgement should name the
 * version it was about. Both alternatives are optional.
 *
 * The record key is a new TID chosen by the SDK, or `options.rkey` when supplied (the lexicon key
 * rule is `tid`, so a supplied key must be a valid TID; an invalid key throws `InvalidInputError`
 * before any request, and a taken key throws `RecordAlreadyExistsError` without overwriting the
 * existing record), so acknowledging the same subject twice creates two records; nothing is looked
 * up or deduplicated. `createdAt` defaults to the time of the call. An acknowledgement has no
 * location or tag fields.
 *
 * Not supported: `signatures` in the input.
 *
 * @param context - The shared context from {@link createSDKContext}. Its client must be
 * authenticated; the record is created in that account's repo.
 * @param input - The acknowledgement. See {@link AcknowledgementInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the Certified Group Service instead of the account's own repository; see {@link WriteOptions}. Needs `cgs` on the context.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 *   `{ rkey }`: the record key of the new record; must be a valid TID (`tid` rule). Omitted, a fresh TID is generated. See {@link CreateOptions}.
 * @returns The new record's URI and CID, and the CIDs its `subject` and
 * `{ uri }` `context` were pinned at. See {@link CreateAcknowledgementResult}.
 * @throws {@link InvalidInputError} If `input` has an unknown field, an invalid `rkey`, a `subject`
 * that is not `{ uri }`, an `acknowledged` that is not a boolean, a `context` that is neither a
 * string nor `{ uri }` (or combines `uri` with other fields), or any value the lexicon does not
 * allow, for example a `context` string that is not a URI. The message names the field. Nothing was
 * written.
 * @throws {@link RecordAlreadyExistsError} If the supplied `rkey` is already taken. A confirmed
 * refusal writes nothing and leaves the existing record unchanged; an identical keyed retry on your
 * own repository (same content/CID) is a no-op returning the existing record instead. After an
 * uncertain CGS answer, this error can be raised after records were written: check `attempted`.
 * @throws {@link RecordResolutionError} If the `subject` or `context` record cannot be read.
 * `reason` says whether retrying can help (`"unavailable"`) or not. Nothing was written.
 * @throws {@link ServiceAuthError} For organization writes through CGS (`{ repo }`), if the
 * account's PDS refuses or fails to issue a service-auth token. Nothing was sent to CGS.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 * 64 bytes or, for a `did:key` signer, does not verify. Other keys get only the length check.
 * @throws {@link Error} If the client is not authenticated. Nothing was written.
 * @throws {@link WriteRejectedError} If the PDS rejected the write (HTTP 4xx).
 * @throws {@link WriteOutcomeUnknownError} If the PDS gave no usable answer. Without `rkey`, not safe
 * to call again: a retry can duplicate records under new keys. With a supplied `rkey`, calling again
 * is safe while the record at that key exists: it either creates the record or fails with
 * {@link RecordAlreadyExistsError}; check that URI and compare its CID with `attempted` before
 * relying on it.
 * @throws {@link WriteResultMismatchError} If the PDS reported a different URI or CID than the SDK
 * computed.
 *
 * @example A contributor acknowledges being included in an Activity
 * ```ts
 * import { createAcknowledgement } from "@hypercerts-org/sdk/context";
 *
 * // `context` comes from createSDKContext, signed in as the contributor.
 * const acknowledgement = await createAcknowledgement(context, {
 *   subject: { uri: "at://did:plc:abc123/org.hypercerts.claim.contributorInformation/3k2a4b5c6d7e8" },
 *   context: { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e9" }, // pinned by CID
 *   acknowledged: true,
 * });
 * console.log(acknowledgement.uri, acknowledgement.subject); // { uri, cid, created: false }
 * ```
 *
 * @example Rejecting, with a lightweight context
 * ```ts
 * import { createAcknowledgement } from "@hypercerts-org/sdk/context";
 *
 * await createAcknowledgement(context, {
 *   subject: { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e9" },
 *   context: "at://did:plc:abc123/org.hypercerts.collection/3k2a4b5c6d7e8", // a URI, not pinned
 *   acknowledged: false,
 *   comment: "This activity is not part of our collection.",
 * });
 * ```
 */
export const createAcknowledgement = creatorWithoutCreatedOf<
  AcknowledgementInput,
  CreateAcknowledgementResult
>("createAcknowledgement", acknowledgementKind);
