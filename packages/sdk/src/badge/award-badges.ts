import { l } from "@atproto/lex";
import type { SDKContext } from "../context.js";
import { startCall } from "../internal/build-context.js";
import { strictObject } from "../internal/input.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import type { SupportingRecordRef } from "../internal/slots.js";
import { assertWithinWriteLimit, submitWrites } from "../internal/submit-writes.js";
import type { WriteOptions } from "../write-options.js";
import type { AwardBadgeInput, AwardSubject } from "./award-badge.js";
import {
  parseSubject,
  planDefinition,
  resolveDefinition,
  resolveSubject,
} from "./award-targets.js";
import { assertValidityRange, awardFields, prepareAward } from "./build-award.js";

const OPERATION = "awardBadges";
const batchInput = strictObject({
  ...awardFields,
  subjects: l.array(l.unknown(), { minLength: 1, maxLength: 200 }),
});

/** One badge definition and shared award fields for a set of distinct subjects. */
export interface AwardBadgesInput extends Omit<AwardBadgeInput, "subject"> {
  /** Account DIDs and record URIs in the desired result order. */
  subjects: readonly AwardSubject[];
}

/** The checked definition and the URI and CID of each award, in input order. */
export interface AwardBadgesResult {
  /** The definition version referenced by every award, including whether this call created it. */
  definition: SupportingRecordRef;
  /** Each original subject paired with its new award's URI and CID. */
  awards: (StrongRef & { subject: AwardSubject })[];
}

/**
 * Awards one badge to several accounts or records in a single repository commit.
 *
 * @remarks
 * Pass up to 200 distinct subjects for an existing definition, or 199 with a new one.
 * Repeating a DID or record URI in the call is an error. Prior awards are not looked up.
 * The SDK pins each record subject to the CID it reads and checks the issuing repository
 * against the definition's allowed issuers. Shared fields work as in {@link awardBadge}.
 * Each award gets a fresh TID. An uploaded definition icon can remain after a failed write.
 *
 * @param context - The authenticated SDK context.
 * @param input - A new or existing definition, subjects and optional shared award fields.
 * @param options - Set `repo` to write through CGS or `swapCommit` to guard the commit.
 * @returns The definition and each subject paired with its new award reference.
 * @throws {@link TypeError} For invalid input, duplicates or a batch outside the limits.
 * @throws {@link PermissionError} When the writing repository cannot issue this badge.
 * @throws {@link RecordResolutionError} When a referenced record cannot be read or the definition is invalid.
 * @throws {@link ServiceAuthError} When the SDK cannot authenticate a CGS request.
 * @throws {@link SignatureError} When a record cannot be signed.
 * @throws {@link Error} When the client is unauthenticated or an icon upload fails.
 * @throws {@link WriteRejectedError} When the repository refuses the commit.
 * @throws {@link WriteOutcomeUnknownError} If the reply is lost. Check `attempted` before retrying,
 * since another call can create duplicate awards.
 * @throws {@link WriteResultMismatchError} When reported references differ from the prepared records.
 *
 * @example
 * ```ts
 * import { awardBadges } from "@hypercerts-org/sdk/badge";
 * const { awards } = await awardBadges(context, {
 *   definition: { title: "Field verified", badgeType: "verification" },
 *   subjects: [{ did: "did:plc:abc123" }, { did: "did:plc:xyz789" }],
 *   note: "Completed the course.",
 * });
 * ```
 */
export async function awardBadges(
  context: SDKContext,
  input: AwardBadgesInput,
  options?: WriteOptions,
): Promise<AwardBadgesResult> {
  const { build, parsed } = startCall(context, OPERATION, batchInput, input, options);
  assertValidityRange(build, parsed);
  const plan = planDefinition(build, parsed.definition);
  assertWithinWriteLimit(OPERATION, parsed.subjects.length + (plan.kind === "new" ? 1 : 0));
  const seen = new Set<string>();
  const subjects = parsed.subjects.map((value) => {
    const subject = parseSubject(build, value);
    const key = "did" in subject ? subject.did : subject.uri;
    if (seen.has(key)) throw new TypeError(`${OPERATION}: duplicate subject ${key}.`);
    seen.add(key);
    return subject;
  });

  // Finish all subject reads before a new definition can upload its icon.
  const resolved = [];
  for (const subject of subjects) {
    resolved.push({ subject, value: await resolveSubject(build, subject) });
  }
  const badge = await resolveDefinition(build, plan);
  const writes = badge.created === undefined ? [] : [badge.created];
  const awards = [];
  for (const { subject, value } of resolved) {
    const record = await prepareAward(build, parsed, badge.ref, value);
    writes.push(record);
    awards.push({ subject, ...record.ref });
  }
  await submitWrites(build, writes);
  return { definition: { ...badge.ref, created: badge.created !== undefined }, awards };
}
