import { l } from "@atproto/lex";
import type { SDKContext } from "../context.js";
import { startCall } from "../internal/build-context.js";
import { strictObject } from "../internal/input.js";
import { recordUri } from "../internal/record-target.js";
import { assertWithinWriteLimit, submitWrites } from "../internal/submit-writes.js";
import type { WriteOptions } from "../write-options.js";
import type { AwardBadgesInput, AwardBadgesResult } from "./award-badges.js";
import {
  assertValidityRange,
  parseSubjects,
  prepareAwards,
  sharedAwardFields,
} from "./build-award.js";
import { endorsementDefinition } from "./endorsement-definition.js";

const schema = strictObject({
  ...sharedAwardFields,
  subjects: l.array(l.unknown(), { minLength: 1, maxLength: 200 }),
  definitionUri: l.optional(recordUri),
});

/** Subjects and shared award fields for the writing account's own endorsement badge. */
export interface EndorseInput extends Omit<AwardBadgesInput, "definition"> {
  /** Recheck a previously selected definition directly. Omit to discover or create one. */
  definitionUri?: string | undefined;
}

/**
 * Endorses accounts or records with the writing repository's own Endorsement badge.
 *
 * @remarks
 * Discovery reads at most ten pages of 100 definitions. The oldest eligible definition with
 * type `endorsement` and trimmed title `Endorsement` wins, with URI breaking ties. A complete
 * search with no match creates a new definition in the same commit as the first awards.
 * Pass the returned definition URI on later calls to skip discovery. A missing, renamed or
 * disallowed cached definition fails the call. A concurrent write can fail the commit even
 * when unrelated. A lost response must be reconciled before another call.
 *
 * @param context - Authenticated SDK context.
 * @param input - Distinct subjects, optional cached definition URI and shared award fields.
 * @param options - Set `repo` to endorse as a group, or `swapCommit` to provide the head.
 * @returns The definition and award references in subject order, as in {@link awardBadges}.
 * @throws {@link TypeError} For invalid input, duplicates, foreign URIs or more than 200 writes.
 * @throws {@link PermissionError} If the cached definition no longer qualifies.
 * @throws {@link RecordResolutionError} For a failed read or incomplete search.
 * @throws {@link ServiceAuthError} If authentication with CGS fails.
 * @throws {@link SignatureError} If signing fails.
 * @throws {@link WriteRejectedError} On refusal or a stale repository head.
 * @throws {@link WriteOutcomeUnknownError} If the outcome is uncertain. Check `attempted`.
 * @throws {@link WriteResultMismatchError} If the server reports different references.
 * @example
 * ```ts
 * import { endorse } from "@hypercerts-org/sdk/badge";
 * const first = await endorse(context, { subjects: [{ did: "did:plc:abc123" }] });
 * await endorse(context, { definitionUri: first.definition.uri, subjects: [{ did: "did:plc:xyz789" }] });
 * ```
 */
export async function endorse(
  context: SDKContext,
  input: EndorseInput,
  options?: WriteOptions,
): Promise<AwardBadgesResult> {
  const { build, parsed } = startCall(context, "endorse", schema, input, options);
  assertValidityRange(build, parsed);
  const subjects = parseSubjects(build, parsed.subjects);
  const swapCommit = build.swapCommit ?? (await build.target.readHead());
  const plan = await endorsementDefinition(build, parsed.definitionUri);
  assertWithinWriteLimit(build.operation, subjects.length + (plan.kind === "new" ? 1 : 0));
  const { writes, result } = await prepareAwards(build, parsed, subjects, plan);
  await submitWrites(build, writes, { swapCommit });
  return result;
}
