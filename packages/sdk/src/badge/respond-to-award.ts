import { type DatetimeString, type DidString, l } from "@atproto/lex";
import * as award from "@hypercerts-org/lexicon/app/certified/badge/award";
import * as response from "@hypercerts-org/lexicon/app/certified/badge/response";
import * as certifiedDefs from "@hypercerts-org/lexicon/app/certified/defs";
import * as strongRef from "@hypercerts-org/lexicon/com/atproto/repo/strongRef";
import type { SDKContext } from "../context.js";
import { PermissionError, RecordResolutionError } from "../errors.js";
import { describeWrittenRepo, prepareChecked, startCall } from "../internal/build-context.js";
import { RKEY_RETRY_SAFE_REASON } from "../internal/create-record.js";
import { describeError } from "../internal/describe.js";
import { compact, optionalText, strictObject, weightString } from "../internal/input.js";
import { validateCreateRkey } from "../internal/prepare-record.js";
import {
  assertRecordUriOfType,
  parseRecordUri,
  readRecord,
  type StrongRef,
} from "../internal/resolve-record-ref.js";
import { assertCreateKeyFree, type ExistingRecord } from "../internal/slots.js";
import { submitCreateOnly, submitWrites } from "../internal/submit-writes.js";
import type { CreateOptions } from "../write-options.js";

const OPERATION = "respondToBadgeAward";

/** The input of {@link respondToBadgeAward}. */
export interface RespondToBadgeAwardInput {
  /**
   * The award to respond to: `{ uri }` as `at://<did>/app.certified.badge.award/<rkey>`, identified
   * by a DID, not a handle. It may be in any account's repository if it is public. The SDK reads it
   * and pins the CID it read.
   */
  award: ExistingRecord;
  /** Whether the recipient accepts or rejects the award. */
  response: "accepted" | "rejected";
  /**
   * How much the recipient weighs this badge, a positive decimal number written as a string (for
   * example `"2"` or `"0.5"`), only for an accepted award. It is stored exactly as written. At most
   * 50 characters.
   */
  weight?: string | undefined;
  /** An ISO 8601 date-time. Defaults to the time of the call. */
  createdAt?: string | undefined;
}

/** The `maxLength` of `weight` in the lexicon of `app.certified.badge.response`. */
const BADGE_RESPONSE_WEIGHT_MAX_LENGTH = 50;

const inputSchema = l.refine(
  strictObject({
    award: strictObject({ uri: l.string() }),
    response: l.enum(["accepted", "rejected"]),
    weight: l.optional(weightString(BADGE_RESPONSE_WEIGHT_MAX_LENGTH)),
    createdAt: optionalText,
  }),
  {
    check: ({ response: answer, weight }) => !(answer === "rejected" && weight !== undefined),
    message: 'has a weight on a rejected award; a weight applies only when response is "accepted"',
    path: "weight",
  },
);

// Checked before any request: the URI must name a badge award.
function assertAwardUri(uri: string): void {
  parseRecordUri(uri, OPERATION);
  assertRecordUriOfType(
    OPERATION,
    "award.uri",
    uri,
    [award.main.$type],
    `it must be of type ${award.main.$type}`,
  );
}

// The account the award is for: the DID of an account subject, or the repository that holds a
// record subject. That a record's repository is its recipient is the SDK's rule; the lexicon only
// says responses are written by the recipient.
function recipientOf({ subject }: award.Main, uri: string): DidString {
  if (certifiedDefs.did.isTypeOf(subject)) return subject.did as DidString;
  if (!strongRef.main.isTypeOf(subject)) {
    throw new RecordResolutionError(
      `${OPERATION}: the award ${uri} is for something that is neither an account (${certifiedDefs.did.$type}) nor a record (${strongRef.main.$type}), so the SDK cannot tell who its recipient is. No record was written.`,
      { target: uri, reason: "invalid" },
    );
  }
  try {
    return parseRecordUri(subject.uri, OPERATION).did;
  } catch (error) {
    throw new RecordResolutionError(
      `${OPERATION}: the award ${uri} is for ${subject.uri}, which does not name its repository by DID, so the SDK cannot tell who its recipient is. No record was written.`,
      { target: uri, reason: "invalid" },
      { cause: error },
    );
  }
}

/**
 * Accepts or rejects a badge award (`app.certified.badge.response`) as its recipient.
 *
 * @remarks
 * The award is read from its repository and the response is created in the signed-in account's
 * repo. The recipient of an award to an account is that account; the recipient of an award to a
 * record is the account whose repository holds the record. The lexicon says only that a response
 * comes from the recipient, so that second rule is this SDK's: only the recipient's own response is
 * created. Awarding a badge does not accept it for the recipient, so an issuer cannot respond to
 * their own award unless they are also the recipient.
 *
 * The response references the award by URI and the CID that was read. The award, the badge
 * definition and the subject are not changed. `weight` is for an accepted award only and is stored
 * exactly as given: `"007.50"` stays `"007.50"`. It must be a positive decimal number, as elsewhere
 * in the SDK. `createdAt` defaults to the time of the call.
 *
 * The response's record key is a new TID chosen by the SDK, or `options.rkey` when supplied. A
 * response's lexicon key rule is `tid`, so a supplied key must be a valid TID. An invalid key throws
 * `InvalidInputError` before any request; a taken key throws {@link RecordAlreadyExistsError}
 * without overwriting the existing response. With a supplied `rkey`, calling again after {@link
 * WriteOutcomeUnknownError} is safe while the record at that key exists (see {@link
 * CreateOptions}). On your own repository, a keyed response writes one record with `putRecord`, so
 * the OAuth session also needs `update` on `app.certified.badge.response`.
 *
 * Nothing is deduplicated or overwritten: every call creates a response under a new record key, so
 * responding twice, even with a different answer, leaves two responses. The SDK does not check for
 * an earlier response; how to read several responses to one award is up to the consumer. To undo a
 * response, delete it with {@link deleteBadgeResponse}. To change one, delete it and respond again:
 * the SDK has no operation that edits a response in place.
 *
 * @param context - The shared context from {@link createSDKContext}. Its client must be
 * authenticated as the recipient.
 * @param input - The award, the answer and an optional weight. See {@link RespondToBadgeAwardInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the Certified Group Service instead of the account's own repository; see {@link WriteOptions}. Needs `cgs` on the context.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 *   `{ rkey }`: the response's record key; must be a valid TID (`tid` rule). Omitted, a fresh TID is generated. See {@link CreateOptions}.
 * @returns The new response's URI and CID.
 * @throws {@link InvalidInputError} If `award.uri` is not
 * `at://<did>/app.certified.badge.award/<rkey>`, if `response` is not `"accepted"` or `"rejected"`,
 * if `weight` is given with a rejected response or is not a positive decimal number of at most 50
 * characters, if `rkey` is invalid, if `input` has an unknown field, or if a value is not allowed
 * by the lexicon. Nothing was written.
 * @throws {@link RecordAlreadyExistsError} If the supplied `rkey` is already taken. A confirmed
 * refusal writes nothing and leaves the existing record unchanged; an identical keyed retry on your
 * own repository (same content/CID) is a no-op returning the existing record instead. After an
 * uncertain CGS answer, this error can be raised after records were written: check `attempted`.
 * @throws {@link PermissionError} If the repository written to is not the award's recipient.
 * Nothing was written.
 * @throws {@link RecordResolutionError} If the award cannot be read, is not a valid
 * `app.certified.badge.award`, or its recipient cannot be determined. Nothing was written.
 * @throws {@link ServiceAuthError} For organization writes through CGS, if the account's PDS
 * refuses or fails to issue a service-auth token. Nothing was sent to CGS.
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
 * @example Accepting an award with a weight
 * ```ts
 * import { respondToBadgeAward } from "@hypercerts-org/sdk/badge";
 *
 * // `context` comes from createSDKContext, signed in as the award's recipient.
 * const response = await respondToBadgeAward(context, {
 *   award: { uri: "at://did:plc:issuer/app.certified.badge.award/3k2a4b5c6d7e8" },
 *   response: "accepted",
 *   weight: "2",
 * });
 * console.log(response.uri, response.cid);
 * ```
 *
 * @example Choosing the response's record key
 * ```ts
 * import { respondToBadgeAward } from "@hypercerts-org/sdk/badge";
 *
 * await respondToBadgeAward(
 *   context,
 *   { award: { uri: "at://did:plc:issuer/app.certified.badge.award/3k2a4b5c6d7e8" }, response: "accepted" },
 *   { rkey: "3k2a4b5c6d7ef" }, // a TID; any other key throws InvalidInputError
 * );
 * ```
 *
 * @example Rejecting an award
 * ```ts
 * import { respondToBadgeAward } from "@hypercerts-org/sdk/badge";
 *
 * await respondToBadgeAward(context, {
 *   award: { uri: "at://did:plc:issuer/app.certified.badge.award/3k2a4b5c6d7e8" },
 *   response: "rejected", // a weight here throws an InvalidInputError
 * });
 * ```
 */
export async function respondToBadgeAward(
  context: SDKContext,
  input: RespondToBadgeAwardInput,
  options?: CreateOptions,
): Promise<StrongRef> {
  const { build, parsed } = startCall(context, OPERATION, inputSchema, input, options);
  const rkey = validateCreateRkey(OPERATION, response.main, options?.rkey);
  assertAwardUri(parsed.award.uri);

  const stored = await readRecord(context, parsed.award.uri, OPERATION);
  const checked = award.main.safeValidate(stored.value);
  if (!checked.success) {
    throw new RecordResolutionError(
      `${OPERATION}: ${parsed.award.uri} is not a valid ${award.main.$type} record (${describeError(checked.reason)}), so the SDK does not respond to it. No record was written.`,
      { target: parsed.award.uri, reason: "invalid" },
      { cause: checked.reason },
    );
  }
  const recipient = recipientOf(checked.value, parsed.award.uri);
  if (recipient !== build.did) {
    throw new PermissionError(
      `${OPERATION}: only the recipient can respond to a badge award, but ${parsed.award.uri} is for ${recipient} and the response would be written to ${describeWrittenRepo(build)}. No record was written. For an award to a record, the recipient is the account whose repository holds that record.`,
    );
  }

  if (rkey !== undefined) await assertCreateKeyFree(build, response.main.$type, rkey);
  const record = await prepareChecked(
    build,
    "the response",
    response.main,
    compact({
      badgeAward: stored.ref,
      response: parsed.response,
      weight: parsed.weight,
      createdAt: (parsed.createdAt ?? build.createdAt) as DatetimeString,
    }),
    rkey,
  );
  if (rkey !== undefined) {
    await submitCreateOnly(build, record, {
      retrySafe: true,
      retrySafeReason: RKEY_RETRY_SAFE_REASON,
    });
  } else {
    await submitWrites(build, [record]);
  }
  return record.ref;
}
