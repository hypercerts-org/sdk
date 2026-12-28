import { l } from "@atproto/lex";
import * as evaluation from "@hypercerts-org/lexicon/org/hypercerts/context/evaluation";
import type { SDKContext } from "../context.js";
import { compact, nullableUnknown, nullableUnknownArray, optionalText } from "../internal/input.js";
import * as patch from "../internal/patch.js";
import type { RecordTarget } from "../internal/record-target.js";
import { createRecordPatchSpec, runRecordPatch } from "../internal/record-update.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import {
  type ExistingRecord,
  recordRef,
  resultOf,
  type SupportingRecordRef,
} from "../internal/slots.js";
import { type LocationInput, locationKind } from "../location/create-location.js";
import type { WriteOptions } from "../write-options.js";
import {
  contentPatchInput,
  planContentPatch,
  type UpdateContentItem,
  type UploadedContent,
} from "./content-patch.js";
import {
  type MeasurementEntryResult,
  type MeasurementInput,
  measurementKind,
} from "./create-measurement.js";
import { type EvaluationScore, scoreInput } from "./score.js";
import { didListInput } from "./shared.js";

/**
 * The fields to change on an existing `org.hypercerts.context.evaluation` record.
 *
 * @remarks
 * Omitted (`undefined`) fields keep their existing values; `null` removes an optional field.
 * `subject`, `createdAt` and any extra fields on the stored record are always preserved untouched,
 * and `subject` cannot be changed: it says what is being evaluated, so an evaluation of something
 * else is a new evaluation ({@link createEvaluation}).
 */
export interface UpdateEvaluationInput {
  /**
   * The Evaluation to update: `{ uri, cid? }`. Pass `{ uri: created.uri, cid: created.cid }`
   * rather than the full result of {@link createEvaluation}.
   */
  evaluation: RecordTarget;
  /**
   * Replacement evaluators as `{ did }` (at most 1000). The list replaces the stored one. Required
   * on the record, so cannot be `null`. Declared data, as in {@link createEvaluation}.
   */
  evaluators?: readonly { did: string }[] | undefined;
  /** A new brief summary (at most 5000 characters and 1000 graphemes). Required on the record, so cannot be `null`. */
  summary?: string | undefined;
  /**
   * Replacement `content` array (at most 100 entries, in order): each entry is a new `Blob`/`File`
   * to upload (up to 10 MB), a `TypedBlobRef` of a blob already in the target repository (reused
   * without uploading; pass the inner ref), a URL string, or `{ blobCid }` to preserve a file already
   * stored in the Evaluation. Pass `null` to clear `content`. `[]` stores an empty list; only `null` removes
   * the field.
   */
  content?: readonly UpdateContentItem[] | null | undefined;
  /**
   * Replacement measurements (at most 100), each the data of a new measurement (created in the
   * same write, see {@link MeasurementInput}) or `{ uri }` of an existing
   * `org.hypercerts.context.measurement`, or `null` to clear `measurements`. `[]` stores an empty
   * list; only `null` removes the field.
   */
  measurements?: readonly (MeasurementInput | ExistingRecord)[] | null | undefined;
  /** A new overall score (decimal strings, `value` from `min` to `max`) that replaces the stored one, or `null` to clear it. */
  score?: EvaluationScore | null | undefined;
  /** A new location, `{ uri }` of an existing location, or `null` to clear it. */
  location?: LocationInput | ExistingRecord | null | undefined;
}

/**
 * The result of {@link updateEvaluation}: the updated Evaluation's URI and new CID, plus any
 * `measurements` or `location` set by the call.
 */
export interface UpdateEvaluationResult extends StrongRef {
  /**
   * Present when the call set `measurements` to an array, in input order: each entry belongs to the
   * input entry at the same index, whether it was created or reused, and a new measurement reports
   * its own `locations`.
   */
  measurements?: readonly MeasurementEntryResult[];
  /** Present when the call set `location` to a new or existing location. */
  location?: SupportingRecordRef;
}

const MAX_MEASUREMENTS = 100;
const SCALAR_FIELDS = ["evaluators", "summary", "score"] as const;

const EVALUATION_PATCH_SPEC = createRecordPatchSpec({
  operation: "updateEvaluation",
  schema: evaluation.main,
  noun: "Evaluation",
  targetField: "evaluation",
  required: ["evaluators", "summary"],
  fields: {
    evaluators: l.optional(didListInput),
    summary: optionalText,
    content: contentPatchInput,
    measurements: nullableUnknownArray(MAX_MEASUREMENTS),
    score: l.optional(l.nullable(scoreInput)),
    location: nullableUnknown,
  },
});

/**
 * Updates an existing `org.hypercerts.context.evaluation` record in the signed-in account's
 * repository (or an organization's with `{ repo: orgDid }`), preserving `subject`, `createdAt` and
 * any untouched fields.
 *
 * @param context - SDK context from {@link createSDKContext}, with an authenticated client or, for
 *   `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and no
 *   client.
 * @param input - The Evaluation target `{ uri, cid? }` and at least one field to update or clear
 *   (`null` clears an optional field; omitted fields stay as they are). Fails if the record
 *   changed since it was read.
 * @param options - Optional write options. Pass `{ repo: orgDid }` to update an Evaluation in an
 *   organization's repository through the Certified Group Service.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns The Evaluation's URI and new CID, plus `measurements` and `location` when set by the
 *   call.
 *
 * @throws {@link InvalidInputError} Invalid input, no fields to update, a `null` for `evaluators`
 * or
 *   `summary`, a `score` that is not decimal strings or has a `value` outside `min` to `max`,
 *   a `TypedBlobRef` whose MIME type or size the field does not allow, invalid blob size (over
 *   10 MB), a `{ blobCid }` that is not present in the stored Evaluation's
 *   `content`, more than 100 `content` entries or `measurements`, more than 200 records in one
 *   write, a `measurements` URI that is not an `org.hypercerts.context.measurement` record, a URI
 *   that is not an `org.hypercerts.context.evaluation` record or belongs to another repository, or
 *   a resulting record that fails lexicon validation. Input, scalar, `{ blobCid }` and
 *   supporting-record checks run before `content` blob uploads; nothing is written.
 * @throws {@link RecordResolutionError} The Evaluation, a referenced `{ uri }` record or a
 *   repository cannot be read, or the SDK cannot read the repository's latest commit
 *   (`reason: "not_found"`, `"invalid"`, or `"unavailable"`); or the stored Evaluation is not a
 *   valid `org.hypercerts.context.evaluation` record (`reason: "invalid"`). Nothing was written. If
 *   the read that failed is the one after an upload, the uploaded blobs are not rolled back.
 * @throws {@link ServiceAuthError} For organization writes through CGS, the signed-in account's PDS
 *   could not issue a service-auth token.
 * @throws {@link WriteRejectedError} The PDS or CGS rejected the write — including
 *   `code: "InvalidSwap"` when `evaluation.cid` does not match or the Evaluation (or repo, when
 *   also creating new measurements or a location) changed concurrently, or a `{ blobCid }` that the
 *   first read found is no longer in the stored `content` on the read after the uploads. Nothing
 *   was written. Without a pinned `evaluation.cid`, call again to read afresh; a stale
 *   `evaluation.cid` fails again, so call again without it, or with the Evaluation's current CID.
 *   With a `swapCommit` you passed, `InvalidSwap` also means the repository is no longer at it:
 *   calling again with it fails again, so pass a current one.
 * @throws {@link WriteOutcomeUnknownError} No usable answer came back. Check `attempted` before
 *   retrying.
 * @throws {@link WriteResultMismatchError} The PDS reported different URIs or CIDs than computed.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 *   64 bytes or, for a `did:key` signer, does not verify. Nothing was written; blobs uploaded
 *   earlier in the call stay uploaded.
 * @throws {@link Error} The client is not authenticated, or a blob upload failed.
 *
 * @remarks
 * The record's `createdVia` signature is replaced: see {@link CreateSDKContextOptions.signer}.
 *
 * `subject` cannot be changed and is kept as stored, with the CID it was pinned at. The Evaluation
 * is not re-pinned to a newer version of its subject; to evaluate the newer version, create a new
 * evaluation.
 *
 * `{ uri }` values in `measurements` and `location` are strong references: each record is read to
 * pin its current CID, including a measurement the Evaluation already lists, which is pinned
 * again at its current CID. A new measurement in `measurements` is a new record created by every
 * call. `evaluators` are plain `{ did }` accounts, stored as given and never looked up: they are
 * not proof that those accounts wrote or agree with the evaluation, and nobody is notified. URL
 * strings in `content` are stored as given and never fetched. To keep existing uploaded
 * files while editing `content`, pass `{ blobCid }` for each, alongside any new `Blob`/`File`
 * uploads and URL strings.
 *
 * Records that point at this Evaluation by strong reference, such as an Acknowledgement whose
 * `subject` is the Evaluation, pin the CID it had when they were written. They are not updated:
 * after this call they still name the version before it, not the new one. The SDK neither looks
 * for such records nor warns about them.
 *
 * Sends a single `putRecord` + `swapRecord` when no new measurement or location is created, or one
 * atomic `applyWrites` + `swapCommit` when creating them. Through CGS, a call that creates new
 * records is one `applyWrites` with no per-record check and no default `swapCommit`: pass
 * `swapCommit` ({@link WriteOptions}) to guard it. New `Blob`/`File` entries of `content` (and a
 * new location's `{ blob }`) are uploaded before the write and are not rolled back if it fails;
 * see {@link uploadBlob}. A `TypedBlobRef` in `content` or a nested media field reuses a blob that
 * must already exist in the target repository, is validated against the field's limits before the
 * write, and skips the upload; reuse is same-repository only, and a missing blob surfaces the
 * underlying PDS/CGS write error. The Evaluation is read first, and read again when the call uploads blobs
 * or has other records to read or create; a call with none of those, for example one that only
 * changes the summary, reads once. `evaluation.cid` and every `{ blobCid }` are checked on every
 * read, so a change that lands during the uploads fails after the blobs are uploaded, with
 * `InvalidSwap`. When the call creates records in the account's own repository, the one atomic
 * write is also guarded by the repository's latest commit, so any write to the repository since
 * then fails it with `InvalidSwap`, even when the Evaluation is unchanged.
 *
 * @example
 * ```ts
 * import { updateEvaluation } from "@hypercerts-org/sdk/context";
 *
 * // `context` comes from createSDKContext; `created` came from createEvaluation; `report` is a File.
 * const updated = await updateEvaluation(context, {
 *   evaluation: { uri: created.uri, cid: created.cid },
 *   summary: "The restoration exceeds its stated targets.",
 *   score: { min: "0", max: "5", value: "4.6" },
 *   content: [{ blobCid: existingReportCid }, report], // keeps one stored file, uploads another
 * });
 * ```
 *
 * @example The subject cannot be changed
 * ```ts
 * import { updateEvaluation } from "@hypercerts-org/sdk/context";
 *
 * await updateEvaluation(context, {
 *   evaluation: { uri: created.uri },
 *   // InvalidInputError: has a field the SDK does not know. Create a new evaluation to evaluate another record.
 *   subject: { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e9" },
 * });
 * ```
 */
export async function updateEvaluation(
  context: SDKContext,
  input: UpdateEvaluationInput,
  options?: WriteOptions,
): Promise<UpdateEvaluationResult> {
  return runRecordPatch(context, EVALUATION_PATCH_SPEC, input, options, (build, parsed) => {
    const content = planContentPatch(
      build,
      { noun: "Evaluation", uri: parsed.evaluation.uri },
      parsed.content,
    );
    const measurementSlots = patch.planPatchedSlots(
      build,
      "input.measurements",
      parsed.measurements,
      measurementKind,
    );
    const locationSlot = patch.planPatchedSlot(
      build,
      "input.location",
      parsed.location,
      locationKind,
    );
    const slots = patch.collectSlots(measurementSlots, locationSlot);
    const rereads = patch.rereadsRecord(slots, content.uploadsBlobs);

    return {
      slots,
      media: {},
      extraBlobs: content.uploadsBlobs,
      uploadExtra: content.upload,
      buildRecord: (
        current,
        _media,
        uploadedContent: UploadedContent | undefined,
        refOf,
        skipSlots,
      ) =>
        compact({
          ...patch.applyNullableFields(current, parsed, SCALAR_FIELDS),
          // The final build runs on the second read when there is one, and the preview on the first.
          content: content.resolve(current.content, uploadedContent, {
            skipBlobs: skipSlots,
            secondRead: rereads && !skipSlots,
          }),
          measurements: patch.resolvePatchedSlots(
            parsed.measurements,
            current.measurements,
            measurementSlots,
            refOf,
            skipSlots,
          ),
          location: patch.resolvePatchedSlot(
            parsed.location,
            current.location,
            locationSlot,
            refOf,
            skipSlots,
          ),
        }) as Omit<evaluation.Main, "$type">,
      toResult: (written, created, refOf) => ({
        ...written,
        ...compact({
          measurements: measurementSlots?.map((slot) =>
            resultOf<MeasurementEntryResult>(slot, created, refOf),
          ),
          location: locationSlot && recordRef(locationSlot, created, refOf),
        }),
      }),
    };
  });
}
