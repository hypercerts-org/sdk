import { l } from "@atproto/lex";
import * as acknowledgement from "@hypercerts-org/lexicon/org/hypercerts/context/acknowledgement";
import type { SDKContext } from "../context.js";
import { compact, nullableText } from "../internal/input.js";
import { applyNullableFields } from "../internal/patch.js";
import type { RecordTarget } from "../internal/record-target.js";
import { createRecordPatchSpec, runRecordPatch } from "../internal/record-update.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import type { WriteOptions } from "../write-options.js";

/**
 * The fields to change on an existing `org.hypercerts.context.acknowledgement` record.
 *
 * @remarks
 * Omitted (`undefined`) fields keep their existing values; `null` removes an optional field.
 * `subject`, `context`, `createdAt` and any extra fields on the stored record are always preserved
 * untouched, and `subject` and `context` cannot be changed: together they say which relationship
 * is acknowledged, so acknowledging another one is a new acknowledgement
 * ({@link createAcknowledgement}).
 */
export interface UpdateAcknowledgementInput {
  /**
   * The Acknowledgement to update: `{ uri, cid? }`. Pass `{ uri: created.uri, cid: created.cid }`
   * rather than the full result of {@link createAcknowledgement}.
   */
  acknowledgement: RecordTarget;
  /**
   * `true` to acknowledge the relationship, `false` to reject it. Required on the record, so cannot
   * be `null`.
   */
  acknowledged?: boolean | undefined;
  /** A new plain-text comment (at most 10000 characters and 1000 graphemes), or `null` to clear it. */
  comment?: string | null | undefined;
}

const ACKNOWLEDGEMENT_PATCH_SPEC = createRecordPatchSpec({
  operation: "updateAcknowledgement",
  schema: acknowledgement.main,
  noun: "Acknowledgement",
  targetField: "acknowledgement",
  required: ["acknowledged"],
  fields: { acknowledged: l.optional(l.boolean()), comment: nullableText },
});

const PATCHED_FIELDS = ["acknowledged", "comment"] as const;

/**
 * Updates an existing `org.hypercerts.context.acknowledgement` record in the signed-in account's
 * repository (or an organization's with `{ repo: orgDid }`): whether it acknowledges or rejects,
 * and its comment. Preserves `subject`, `context`, `createdAt` and any untouched fields.
 *
 * @param context - SDK context from {@link createSDKContext}, with an authenticated client or, for
 *   `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and no
 *   client.
 * @param input - The Acknowledgement target `{ uri, cid? }` and at least one field to update or
 *   clear (`null` clears `comment`; omitted fields stay as they are). Fails if the record changed
 *   since it was read.
 * @param options - Optional write options. Pass `{ repo: orgDid }` to update an Acknowledgement in
 *   an organization's repository through the Certified Group Service.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns The Acknowledgement's URI and new CID.
 *
 * @throws {@link InvalidInputError} Invalid input (including `subject` or `context`, which cannot
 * be
 *   changed), no fields to update, a `null` for `acknowledged`, a URI that is not an
 *   `org.hypercerts.context.acknowledgement` record or belongs to another repository, or a
 *   resulting record that fails lexicon validation. Nothing is written.
 * @throws {@link RecordResolutionError} The Acknowledgement cannot be read (`reason: "not_found"`,
 *   `"invalid"`, or `"unavailable"`), or the stored record is not a valid
 *   `org.hypercerts.context.acknowledgement` (`reason: "invalid"`). Nothing was written.
 * @throws {@link ServiceAuthError} For organization writes through CGS, the signed-in account's PDS
 *   could not issue a service-auth token.
 * @throws {@link WriteRejectedError} The PDS or CGS rejected the write — including
 *   `code: "InvalidSwap"` when `acknowledgement.cid` does not match or the Acknowledgement changed
 *   concurrently. Nothing was written. Without a pinned `acknowledgement.cid`, call again to read
 *   afresh; a stale `acknowledgement.cid` fails again, so call again without it, or with the
 *   Acknowledgement's current CID. With a `swapCommit` you passed, `InvalidSwap` also means the
 *   repository is no longer at it: calling again with it fails again, so pass a current one.
 * @throws {@link WriteOutcomeUnknownError} No usable answer came back. Check `attempted` before
 *   retrying.
 * @throws {@link WriteResultMismatchError} The PDS reported a different URI or CID than computed.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 *   64 bytes or, for a `did:key` signer, does not verify. Nothing was written.
 * @throws {@link Error} The client is not authenticated.
 *
 * @remarks
 * The record's `createdVia` signature is replaced: see {@link CreateSDKContextOptions.signer}.
 *
 * `subject` and `context` cannot be changed and are kept as stored, with the CIDs they were pinned
 * at. A strong-reference `context` is not re-pinned to a newer version of its record.
 *
 * Nothing is read besides the Acknowledgement itself, and the call sends one `putRecord` guarded by
 * `swapRecord`. Records that point at this Acknowledgement by strong reference pin the CID it had
 * when they were written; they are not updated, and the SDK neither looks for them nor warns about
 * them.
 *
 * @example Changing an acknowledgement to a rejection
 * ```ts
 * import { updateAcknowledgement } from "@hypercerts-org/sdk/context";
 *
 * // `context` comes from createSDKContext; `created` came from createAcknowledgement.
 * const updated = await updateAcknowledgement(context, {
 *   acknowledgement: { uri: created.uri, cid: created.cid },
 *   acknowledged: false,
 *   comment: "This activity is not part of our collection.",
 * });
 * ```
 *
 * @example The subject cannot be changed
 * ```ts
 * import { updateAcknowledgement } from "@hypercerts-org/sdk/context";
 *
 * await updateAcknowledgement(context, {
 *   acknowledgement: { uri: created.uri },
 *   // InvalidInputError: has a field the SDK does not know. Create a new acknowledgement for another subject.
 *   subject: { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e9" },
 * });
 * ```
 */
export async function updateAcknowledgement(
  context: SDKContext,
  input: UpdateAcknowledgementInput,
  options?: WriteOptions,
): Promise<StrongRef> {
  return runRecordPatch(context, ACKNOWLEDGEMENT_PATCH_SPEC, input, options, (_build, parsed) => ({
    slots: [],
    media: {},
    buildRecord: (current) =>
      compact(applyNullableFields(current, parsed, PATCHED_FIELDS)) as Omit<
        acknowledgement.Main,
        "$type"
      >,
    toResult: (written) => written,
  }));
}
