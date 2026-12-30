import { l } from "@atproto/lex";
import * as evaluation from "@hypercerts-org/lexicon/org/hypercerts/context/evaluation";
import type { MediaInputValue } from "../internal/media.js";
import { type RecordKind, recordKind, references } from "../internal/record-kind.js";
import type { ExistingRecord, SupportingRecordRef } from "../internal/slots.js";
import type { LocationInput } from "../location/create-location.js";
import {
  type MeasurementEntryResult,
  type MeasurementInput,
  measurementKind,
} from "./create-measurement.js";
import { type EvaluationScore, scoreInput } from "./score.js";
import {
  contentInput,
  contentTransform,
  creatorWithoutCreatedOf,
  didListInput,
  didListTransform,
  existingRecordReference,
  locationReference,
  type StrongRef,
} from "./shared.js";

/** The data of a new `org.hypercerts.context.evaluation` record. */
export interface EvaluationInput {
  /**
   * The evaluators as `{ did }`, at most 1000. Declared data: it is not proof that those accounts wrote
   * or agree with the evaluation, and nothing is sent to them. The SDK does not default it to the
   * signed-in account.
   */
  evaluators: readonly { did: string }[];
  /** A brief summary. At most 5000 characters and 1000 graphemes. */
  summary: string;
  /**
   * What is being evaluated: `{ uri }` of an existing record of any type (an Activity, a
   * measurement, a contribution, ...). Pinned by the CID read before the write and never modified.
   */
  subject?: ExistingRecord | undefined;
  /**
   * Detailed reports or methodology, at most 100, in order: each `Blob` or `File` (up to 10 MB, any
   * type) is uploaded by the SDK, each `TypedBlobRef` reuses a blob already in the target repository
   * without uploading (pass the inner ref), and each string is stored as a URL and never fetched.
   */
  content?: readonly MediaInputValue[] | undefined;
  /**
   * The measurements the evaluation is based on, at most 100: each entry is the data of a new
   * measurement (created in the same write, with its own new `locations`) or `{ uri }` of an
   * existing `org.hypercerts.context.measurement`, reused as it is.
   */
  measurements?: readonly (MeasurementInput | ExistingRecord)[] | undefined;
  /** An overall score. See {@link EvaluationScore}. */
  score?: EvaluationScore | undefined;
  /**
   * For a georeferenced evaluation: the data of a new location or `{ uri }` of an existing one.
   */
  location?: LocationInput | ExistingRecord | undefined;
  /** An ISO 8601 date-time. Defaults to the time of the call. */
  createdAt?: string | undefined;
}

/**
 * The result of {@link createEvaluation}: the new Evaluation's URI and CID,
 * and the results for the records it points at.
 *
 * @remarks
 * `subject`, `measurements` and `location` mirror the input and appear only when the input had
 * them. `measurements[i]` belongs to the input entry at the same index, whether it was created or
 * reused, and a new measurement reports its own `locations`. Filter on `created` for only the
 * records this call wrote.
 */
export interface CreateEvaluationResult extends StrongRef {
  /** The subject with the CID it was pinned at. `created` is `false`. */
  subject?: SupportingRecordRef;
  /** The measurements, in input order. */
  measurements?: readonly MeasurementEntryResult[];
  /** The location. */
  location?: SupportingRecordRef;
}

const evaluationKind: RecordKind<EvaluationInput> = recordKind(
  evaluation.main,
  {
    evaluators: didListInput,
    summary: l.string(),
    content: contentInput,
    score: l.optional(scoreInput),
  },
  { evaluators: didListTransform, content: contentTransform },
  {
    references: {
      subject: existingRecordReference,
      measurements: references.many(() => measurementKind),
      location: locationReference,
    },
  },
);

/**
 * Creates an Evaluation (`org.hypercerts.context.evaluation`), an assessment of a record such as
 * an Activity, together with the measurements and location it needs, in one atomic write.
 *
 * @remarks
 * The record key is a new TID chosen by the SDK, or `options.rkey` when supplied (the lexicon key
 * rule is `tid`, so a supplied key must be a valid TID; an invalid key throws `InvalidInputError`
 * before any request, and a taken key throws `RecordAlreadyExistsError` without overwriting the
 * existing record), and `createdAt` defaults to the time of the call.
 *
 * Each `measurements` entry is either a new measurement's fields (see {@link MeasurementInput}),
 * created in the same write together with its own new locations, or `{ uri }` of an existing
 * measurement, which is reused as it is. The two can be mixed. The measurements' own `subjects` are
 * not filled in from the evaluation's `subject`. `location` is a new location's fields or `{ uri }`
 * of an existing one. Nothing is deduplicated, and order is kept.
 *
 * `subject` is `{ uri }` of an existing record of any type; it is pinned by its current CID and
 * never modified, and does not learn about the evaluation. `evaluators` are `{ did }` accounts stored as given:
 * they are not proof that those accounts wrote or agree with the evaluation, and nobody is
 * notified. `score` takes decimal strings and is checked exactly, without JavaScript numbers:
 * `value` must be from `min` to `max`, inclusive.
 *
 * `content` takes files and links in one array. A `Blob` or `File` is uploaded before the write and
 * needs a `type`; a `TypedBlobRef` reuses a blob that must already exist in the repository written
 * to, is validated against the field's limits, and skips the upload (same-repository only); a
 * string is stored as a URL and never fetched.
 *
 * Everything is created in one write: all the records exist afterwards, or none do. An evaluation
 * with no new measurement or location is a write of one record. One write holds at most 200
 * records. The OAuth session needs `create` on the evaluation, measurement and location collections
 * it writes to. On your own repository, a call with `rkey` that creates only the Evaluation uses
 * `putRecord`, so the session also needs `update` on `org.hypercerts.context.evaluation`.
 *
 * Files (`Blob` or `File` values) are uploaded: the `content` entries and a `{ blob }` in a new
 * location, whether it is the evaluation's or a new measurement's. Blobs are uploaded before the
 * write and are not rolled back if it fails; see {@link uploadBlob}. A `TypedBlobRef` in a media
 * field reuses a blob that must already exist in the repository written to, is validated against
 * the field's limits, and skips the upload; same-repository reuse only, and a missing blob surfaces
 * the underlying PDS/CGS write error. A lexicon rule that rejects a record is found only after the
 * uploads.
 *
 * Not supported: `signatures` in the input.
 *
 * @param context - The shared context from {@link createSDKContext}. Its client must be
 * authenticated; the records are created in that account's repo.
 * @param input - The evaluation and the records it needs. See {@link EvaluationInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the Certified Group Service instead of the account's own repository; see {@link WriteOptions}. Needs `cgs` on the context.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 *   `{ rkey }`: the record key of the new record; must be a valid TID (`tid` rule). Omitted, a fresh TID is generated. See {@link CreateOptions}.
 * @returns The new Evaluation's URI and CID, and the references of its
 * measurements (with their locations) and location. See {@link CreateEvaluationResult}.
 * @throws {@link InvalidInputError} If `input` has an unknown field, an invalid `rkey`, an
 * `evaluators` entry that is not `{ did }` with a DID, a `score` that is not decimal strings or has
 * a `value` outside `min` to `max`, a mixed or wrongly typed entry (a `measurements` URI that
 * points at another record type, `{ uri }` combined with record fields), more new records than one
 * write holds, or any value the lexicons do not allow. The message names the field. Nothing was
 * written. Blobs may already have been uploaded when a lexicon rule rejects a record.
 * @throws {@link RecordAlreadyExistsError} If the supplied `rkey` is already taken. A confirmed
 * refusal writes nothing and leaves the existing record unchanged; an identical keyed retry on your
 * own repository (same content/CID) is a no-op returning the existing record instead. After an
 * uncertain CGS answer, this error can be raised after records were written: check `attempted`.
 * @throws {@link RecordResolutionError} If an existing record the input points at cannot be read,
 * or the SDK cannot check whether a new record's chosen key is free. `reason` says whether retrying
 * can help (`"unavailable"`) or not. Nothing was written.
 * @throws {@link ServiceAuthError} For organization writes through CGS (`{ repo }`), if the
 * account's PDS refuses or fails to issue a service-auth token. The request that needed the token
 * was not sent; blobs uploaded earlier in the call stay uploaded.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 * 64 bytes or, for a `did:key` signer, does not verify. Other keys get only the length check.
 * @throws {@link Error} If the client is not authenticated, or an upload fails. Nothing was written.
 * @throws {@link WriteRejectedError} If the PDS rejected the write (HTTP 4xx).
 * @throws {@link WriteOutcomeUnknownError} If the PDS gave no usable answer. Without `rkey`, not safe
 * to call again: a retry can duplicate records under new keys. With a supplied `rkey`, calling again
 * is safe while the record at that key exists: it either creates everything or fails with
 * {@link RecordAlreadyExistsError}; if that record was deleted in between, a retry writes new
 * supporting records too. Check that URI and compare its CID with `attempted` before relying on the
 * records.
 * @throws {@link WriteResultMismatchError} If the PDS reported different URIs or CIDs than the SDK
 * computed.
 *
 * @example An evaluation with a new measurement, an existing one and a score
 * ```ts
 * import { createEvaluation } from "@hypercerts-org/sdk/context";
 *
 * // `context` comes from createSDKContext.
 * const evaluation = await createEvaluation(context, {
 *   evaluators: [{ did: "did:plc:abc123" }],
 *   summary: "The restoration meets its stated targets.",
 *   subject: { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e8" },
 *   score: { min: "0", max: "5", value: "4.2" },
 *   content: ["https://example.org/reports/2026-evaluation.pdf"],
 *   measurements: [
 *     { metric: "Forest area restored", unit: "hectares", value: "1234.56" }, // created
 *     { uri: "at://did:plc:abc123/org.hypercerts.context.measurement/3k2a4b5c6d7e8" }, // reused
 *   ],
 * });
 * console.log(evaluation.uri, evaluation.measurements?.[0]); // { uri, cid, created: true }
 * ```
 *
 * @example A score outside its scale is rejected
 * ```ts
 * import { createEvaluation } from "@hypercerts-org/sdk/context";
 *
 * await createEvaluation(context, {
 *   evaluators: [{ did: "did:plc:abc123" }],
 *   summary: "Strong results.",
 *   score: { min: "0", max: "5", value: "7" }, // InvalidInputError: must have a value from min to max
 * });
 * ```
 */
export const createEvaluation = creatorWithoutCreatedOf<EvaluationInput, CreateEvaluationResult>(
  "createEvaluation",
  evaluationKind,
);
