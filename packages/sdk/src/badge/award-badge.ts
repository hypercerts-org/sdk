import { type DatetimeString, l, type UriString } from "@atproto/lex";
import * as award from "@hypercerts-org/lexicon/app/certified/badge/award";
import type { SDKContext } from "../context.js";
import { InvalidInputError } from "../errors.js";
import { type BuildContext, prepareChecked, startCall } from "../internal/build-context.js";
import { RKEY_RETRY_SAFE_REASON } from "../internal/create-record.js";
import { compact, endsBeforeStart, optionalText, strictObject } from "../internal/input.js";
import { validateCreateRkey } from "../internal/prepare-record.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import {
  assertCreateKeyFree,
  type ExistingRecord,
  type SupportingRecordRef,
} from "../internal/slots.js";
import { submitCreateOnly, submitWrites } from "../internal/submit-writes.js";
import type { CreateOptions } from "../write-options.js";
import {
  parseSubject,
  planDefinition,
  resolveDefinition,
  resolveSubject,
} from "./award-targets.js";
import type { BadgeDefinitionInput } from "./create-badge-definition.js";

const OPERATION = "awardBadge";

/** What a badge is awarded to: an account, or any record. */
export type AwardSubject =
  | {
      /** The DID of the account. */
      did: string;
    }
  | {
      /**
       * The record, as `at://<did>/<collection>/<rkey>`, identified by a DID, not a handle. It may
       * be of any type and in any account's repository if it is public.
       */
      uri: string;
    };

/** The input of {@link awardBadge}. */
export interface AwardBadgeInput {
  /**
   * The badge to award: the data of a new definition, which is created in the same commit, or
   * `{ uri }` of an existing `app.certified.badge.definition`, which is read and reused as it is.
   * See {@link BadgeDefinitionInput}.
   */
  definition: BadgeDefinitionInput | ExistingRecord;
  /** What the badge is awarded to: `{ did }` for an account, `{ uri }` for a record. */
  subject: AwardSubject;
  /** Why the badge is awarded. At most 500 characters. */
  note?: string | undefined;
  /** A URL the award links to. */
  url?: string | undefined;
  /**
   * An ISO 8601 date-time: when the badge starts to apply, which may differ from when the award is
   * written. Left out: it applies from `createdAt`.
   */
  validFrom?: string | undefined;
  /**
   * An ISO 8601 date-time, not before `validFrom` (or `createdAt` when `validFrom` is left out):
   * when the badge stops applying. Left out: no end. After it the award is expired, not revoked.
   */
  validUntil?: string | undefined;
  /** An ISO 8601 date-time. Defaults to the time of the call. */
  createdAt?: string | undefined;
}

/** The result of {@link awardBadge}. */
export interface AwardBadgeResult extends StrongRef {
  // `uri` and `cid` are the new award's.
  /**
   * The badge definition the award references, with the CID of the version that was checked.
   * `created` is `true` when this call created it, `false` when it reused an existing one.
   */
  definition: SupportingRecordRef;
}

const awardInput = strictObject({
  definition: l.unknown(),
  subject: l.unknown(),
  note: optionalText,
  url: optionalText,
  validFrom: optionalText,
  validUntil: optionalText,
  createdAt: optionalText,
});

function describeStart(
  start: string,
  { validFrom, createdAt }: Pick<l.InferOutput<typeof awardInput>, "validFrom" | "createdAt">,
): string {
  if (validFrom !== undefined) return `validFrom (${start})`;
  const defaulted =
    createdAt === undefined ? " and createdAt defaults to the time of the call" : "";
  return `createdAt (${start}), which is when the badge starts to apply because validFrom is left out${defaulted}`;
}

// The effective start is the one the lexicon documents: `validFrom`, else `createdAt` (which, left
// out, is the time of the call). A date that does not parse is not judged here: the lexicon
// rejects it when the award is validated.
function assertValidityRange(build: BuildContext, input: l.InferOutput<typeof awardInput>): void {
  const { validFrom, validUntil, createdAt } = input;
  const start = validFrom ?? createdAt ?? build.createdAt;
  if (!endsBeforeStart({ startDate: start, endDate: validUntil })) return;
  const startsAt = describeStart(start, input);
  throw new InvalidInputError(
    `${build.operation}: validUntil (${validUntil}) is earlier than ${startsAt}, so the badge would end before it starts. Nothing was written.`,
  );
}

/**
 * Awards a badge (`app.certified.badge.award`) to an account or a record, creating the badge's
 * definition in the same commit when it is new.
 *
 * @remarks
 * `definition` is either the data of a new definition (see {@link createBadgeDefinition}) or
 * `{ uri }` of an existing one. A new definition and the award go into a single
 * `com.atproto.repo.applyWrites` request, which the PDS commits as a whole: both exist afterwards,
 * or neither does. An existing definition is read and reused as it is; the award pins the version
 * that was read by its CID.
 *
 * `subject` is `{ did }` for an account, stored as the lexicon's DID object, or `{ uri }` for any
 * record, of any type and in any account's repository, stored as a strong reference to the record
 * as it is now. The record is read, never changed.
 *
 * Who may award: the signed-in account's DID must be in the definition's `allowedIssuers`. Left out,
 * anyone may award the badge; an empty array means no one may. The check is made against the
 * definition version the award references, so a later change of the list does not affect an award
 * that was already made. It is made by the SDK from what it read, not by the PDS. A refused award
 * writes nothing and uploads nothing.
 *
 * `createdAt` defaults to the time of the call and `validFrom` to `createdAt`. A `validUntil` earlier
 * than `validFrom` (or, without `validFrom`, than `createdAt`) is refused. `validUntil` marks the
 * award as expired from then on; it does not revoke anything. To revoke an award, delete it with
 * {@link deleteBadgeAward}; the SDK has no operation that changes an award. The recipient accepts
 * or rejects the award with {@link respondToBadgeAward}; awarding does not do it for them.
 *
 * The award's record key is a new TID chosen by the SDK, or `options.rkey` when supplied. An
 * award's lexicon key rule is `tid`, so a supplied key must be a valid TID; a new definition created
 * in the same call keeps its own key. An invalid key throws `InvalidInputError` before any request;
 * a taken key throws {@link RecordAlreadyExistsError} without overwriting the existing award. With
 * a supplied `rkey`, calling again after {@link WriteOutcomeUnknownError} is safe while the record
 * at that key exists (see {@link CreateOptions}). On your own repository, an `awardBadge` call with
 * `rkey` and an existing definition uses `putRecord`, so the OAuth session also needs `update` on
 * `app.certified.badge.award`.
 *
 * Nothing is deduplicated: awarding the same badge to the same subject twice creates two awards.
 * The order is: validate the input, read the subject record, read an existing definition or upload
 * a new definition's icon, validate the records against their lexicons, write. Invalid input, a
 * refused issuer and an unreadable subject or definition stop before any upload. A rule of the
 * award's or the new definition's lexicon (for example a `note` over 500 characters) is found only
 * after the icon is uploaded. A new definition's `icon` is the only file uploaded when it is a
 * `Blob`/`File`; a `TypedBlobRef` icon reuses a blob that must already exist in the target
 * repository, is validated against the icon limits, and skips the upload (same-repository only).
 * Blobs are uploaded before the write and are not rolled back if it fails; see
 * {@link uploadBlob}.
 *
 * @param context - The shared context from {@link createSDKContext}. Its client must be
 * authenticated; the award, and a new definition, are created in that account's repo.
 * @param input - The badge, the subject and the optional note, link and validity. See
 * {@link AwardBadgeInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the Certified Group Service instead of the account's own repository; see {@link WriteOptions}. Needs `cgs` on the context.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 *   `{ rkey }`: the award's record key; must be a valid TID (`tid` rule). Omitted, a fresh TID is generated. See {@link CreateOptions}.
 * @returns The award's URI and CID at the top, and the definition's beside them, with whether this call created it. See
 * {@link AwardBadgeResult}.
 * @throws {@link InvalidInputError} If `input` has an unknown field; `subject` is neither `{ did }`
 * nor `{ uri }` of a record; `definition` mixes `{ uri }` with other fields, points at another type
 * of record, or is invalid as a new definition; `validUntil` is before its start; `rkey` is
 * invalid; or a value is not allowed by the lexicons. Nothing was written. An icon may already have
 * been uploaded when a lexicon rule rejects the award or the new definition.
 * @throws {@link RecordAlreadyExistsError} If the supplied `rkey` is already taken. A confirmed
 * refusal writes nothing and leaves the existing record unchanged; an identical keyed retry on your
 * own repository (same content/CID) is a no-op returning the existing record instead. After an
 * uncertain CGS answer, this error can be raised after records were written: check `attempted`.
 * @throws {@link PermissionError} If the repository written to is not allowed to award the badge
 * definition (`allowedIssuers`). Nothing was written.
 * @throws {@link RecordResolutionError} If the subject or existing definition cannot be read, or
 * the definition is not a valid `app.certified.badge.definition`. Nothing was written.
 * @throws {@link ServiceAuthError} For organization writes through CGS, if the account's PDS
 * refuses or fails to issue a service-auth token. The request that needed the token was not sent;
 * blobs uploaded earlier in the call stay uploaded.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 * 64 bytes or, for a `did:key` signer, does not verify. Other keys get only the length check.
 * @throws {@link Error} If the client is not authenticated or the icon upload fails. Nothing was
 * written.
 * @throws {@link WriteRejectedError} If the PDS rejected the write (HTTP 4xx).
 * @throws {@link WriteOutcomeUnknownError} If the PDS gave no usable answer. Without `rkey`, not safe
 * to call again: a retry can duplicate records under new keys. With a supplied `rkey`, calling again
 * is safe while the record at that key exists: it either creates everything or fails with
 * {@link RecordAlreadyExistsError}; if that record was deleted in between, a retry writes new
 * supporting records too. Check that URI and compare its CID with `attempted` before relying on the
 * records. `attempted` lists a new definition, if any, then the award.
 * @throws {@link WriteResultMismatchError} If the PDS reported different URIs or CIDs than the SDK
 * computed.
 *
 * @example Awarding an existing badge to an account
 * ```ts
 * import { awardBadge } from "@hypercerts-org/sdk/badge";
 *
 * // `context` comes from createSDKContext.
 * const { uri, definition } = await awardBadge(context, {
 *   definition: { uri: "at://did:plc:abc123/app.certified.badge.definition/3k2a4b5c6d7e8" },
 *   subject: { did: "did:plc:xyz789" },
 *   note: "Completed the stewardship course.",
 *   validUntil: "2027-06-01T00:00:00.000Z",
 * });
 * console.log(uri, definition.created); // uri is the award's; definition.created is false
 * ```
 *
 * @example Choosing the award's record key
 * ```ts
 * import { awardBadge } from "@hypercerts-org/sdk/badge";
 *
 * const award = await awardBadge(
 *   context,
 *   { definition: { uri: "at://did:plc:abc123/app.certified.badge.definition/3k2a4b5c6d7e8" }, subject: { did: "did:plc:xyz789" } },
 *   { rkey: "3k2a4b5c6d7ef" }, // a TID; any other key throws InvalidInputError
 * );
 * ```
 *
 * @example Defining a new badge and awarding it to a record in one commit
 * ```ts
 * import { awardBadge } from "@hypercerts-org/sdk/badge";
 *
 * const { uri, definition } = await awardBadge(context, {
 *   definition: { title: "Field verified", badgeType: "verification" }, // created too
 *   subject: { uri: "at://did:plc:xyz789/org.hypercerts.claim.activity/3k2a4b5c6d7e8" },
 * });
 * console.log(definition.created, uri); // true
 * ```
 */
export async function awardBadge(
  context: SDKContext,
  input: AwardBadgeInput,
  options?: CreateOptions,
): Promise<AwardBadgeResult> {
  const { build, parsed } = startCall(context, OPERATION, awardInput, input, options);
  const rkey = validateCreateRkey(OPERATION, award.main, options?.rkey);
  assertValidityRange(build, parsed);
  const subject = parseSubject(build, parsed.subject);
  const plan = planDefinition(build, parsed.definition);
  if (rkey !== undefined) await assertCreateKeyFree(build, award.main.$type, rkey);

  // The subject is read before the definition's icon is uploaded, so an unreadable subject fails first.
  const subjectValue = await resolveSubject(build, subject);
  const badge = await resolveDefinition(build, plan);
  const record = await prepareChecked(
    build,
    "the award",
    award.main,
    compact({
      badge: badge.ref,
      subject: subjectValue,
      note: parsed.note,
      url: parsed.url as UriString | undefined,
      validFrom: parsed.validFrom as DatetimeString | undefined,
      validUntil: parsed.validUntil as DatetimeString | undefined,
      createdAt: (parsed.createdAt ?? build.createdAt) as DatetimeString,
    }),
    rkey,
  );

  const writes = badge.created === undefined ? [record] : [badge.created, record];
  const [only] = writes;
  if (rkey !== undefined && only !== undefined && writes.length === 1) {
    await submitCreateOnly(build, only, {
      retrySafe: true,
      retrySafeReason: RKEY_RETRY_SAFE_REASON,
    });
  } else {
    await submitWrites(
      build,
      writes,
      rkey === undefined
        ? undefined
        : { retrySafe: true, retrySafeReason: RKEY_RETRY_SAFE_REASON, suppliedKey: record },
    );
  }
  return {
    ...record.ref,
    definition: { ...badge.ref, created: badge.created !== undefined },
  };
}
