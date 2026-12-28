import { l } from "@atproto/lex";
import * as measurement from "@hypercerts-org/lexicon/org/hypercerts/context/measurement";
import type { SDKContext } from "../context.js";
import { InvalidInputError } from "../errors.js";
import {
  compact,
  endsBeforeStart,
  nullableText,
  nullableUnknownArray,
  optionalText,
} from "../internal/input.js";
import * as patch from "../internal/patch.js";
import type { RecordTarget } from "../internal/record-target.js";
import { createRecordPatchSpec, runRecordPatch } from "../internal/record-update.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import { type ExistingRecord, recordRef, type SupportingRecordRef } from "../internal/slots.js";
import { type LocationInput, locationKind } from "../location/create-location.js";
import type { WriteOptions } from "../write-options.js";
import { decimalString, didListInput } from "./shared.js";

/**
 * The fields to change on an existing `org.hypercerts.context.measurement` record.
 *
 * @remarks
 * Omitted (`undefined`) fields keep their existing values; `null` removes an optional field.
 * `subjects`, `createdAt` and any extra fields on the stored record are always preserved untouched,
 * and `subjects` cannot be changed: it says what the measurement is about, so a measurement of
 * something else is a new measurement ({@link createMeasurement}).
 *
 * When `comment` changes or is cleared, any stored `commentFacets` are removed so stale byte
 * offsets are not left behind. This SDK does not accept `commentFacets` as input.
 */
export interface UpdateMeasurementInput {
  /**
   * The Measurement to update: `{ uri, cid? }`. Pass `{ uri: created.uri, cid: created.cid }`
   * rather than the full result of {@link createMeasurement}.
   */
  measurement: RecordTarget;
  /** The new metric (at most 500 characters). Required on the record, so cannot be `null`. */
  metric?: string | undefined;
  /** The new unit (at most 50 characters). Required on the record, so cannot be `null`. */
  unit?: string | undefined;
  /**
   * The new measured value as a decimal number written as a string, for example `"1234.56"` (at
   * most 500 characters). Required on the record, so cannot be `null`. A JavaScript number, `"1,234"`
   * and `"1e3"` are rejected, as in {@link createMeasurement}.
   */
  value?: string | undefined;
  /** An ISO 8601 date-time: when the measurement began, or `null` to clear it. */
  startDate?: string | null | undefined;
  /**
   * An ISO 8601 date-time, not before the `startDate` the record will have: when the measurement
   * ended, or `null` to clear it.
   */
  endDate?: string | null | undefined;
  /**
   * Replacement locations (at most 100, each the data of a new location or `{ uri }` of an existing
   * one), or `null` to clear `locations`. `[]` stores an empty list; only `null` removes the field.
   */
  locations?: readonly (LocationInput | ExistingRecord)[] | null | undefined;
  /** A short identifier for the methodology (at most 30 characters), or `null` to clear it. */
  methodType?: string | null | undefined;
  /** A URI to the methodology documentation, stored as written and never fetched, or `null` to clear it. */
  methodURI?: string | null | undefined;
  /**
   * Replacement URIs to evidence or the underlying data (at most 50), stored as written and never
   * fetched, or `null` to clear them.
   */
  evidenceURI?: readonly string[] | null | undefined;
  /**
   * Replacement accounts (`{ did }`, at most 100) that performed the measurement, or `null` to clear
   * them. Declared data, as in {@link createMeasurement}.
   */
  measurers?: readonly { did: string }[] | null | undefined;
  /** A new short comment (at most 3000 characters and 300 graphemes), or `null` to clear it. */
  comment?: string | null | undefined;
}

/**
 * The result of {@link updateMeasurement}: the updated Measurement's URI and new CID, plus the
 * `locations` set by the call.
 */
export interface UpdateMeasurementResult extends StrongRef {
  /** Present when the call set `locations` to an array, in input order (absent when omitted or cleared). */
  locations?: readonly SupportingRecordRef[];
}

const MAX_LOCATIONS = 100;

const SCALAR_FIELDS = [
  "metric",
  "unit",
  "value",
  "startDate",
  "endDate",
  "methodType",
  "methodURI",
  "evidenceURI",
  "measurers",
  "comment",
] as const;

const MEASUREMENT_PATCH_SPEC = createRecordPatchSpec({
  operation: "updateMeasurement",
  schema: measurement.main,
  noun: "Measurement",
  targetField: "measurement",
  required: ["metric", "unit", "value"],
  fields: {
    metric: optionalText,
    unit: optionalText,
    value: l.optional(decimalString),
    startDate: nullableText,
    endDate: nullableText,
    locations: nullableUnknownArray(MAX_LOCATIONS),
    methodType: nullableText,
    methodURI: nullableText,
    evidenceURI: l.optional(l.nullable(l.array(l.string()))),
    measurers: l.optional(l.nullable(didListInput)),
    comment: nullableText,
  },
});

/**
 * Updates an existing `org.hypercerts.context.measurement` record in the signed-in account's
 * repository (or an organization's with `{ repo: orgDid }`), preserving `subjects`, `createdAt`
 * and any untouched fields.
 *
 * @param context - SDK context from {@link createSDKContext}, with an authenticated client or, for
 *   `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and no
 *   client.
 * @param input - The Measurement target `{ uri, cid? }` and at least one field to update or clear
 *   (`null` clears an optional field; omitted fields stay as they are). Fails if the record
 *   changed since it was read.
 * @param options - Optional write options. Pass `{ repo: orgDid }` to update a Measurement in an
 *   organization's repository through the Certified Group Service.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns The Measurement's URI and new CID, plus `locations` when set by the call.
 *
 * @throws {@link InvalidInputError} Invalid input, no fields to update, a `null` for `metric`,
 * `unit` or
 *   `value`, a `value` that is not a decimal string, an `endDate` before the record's `startDate`
 *   (checked when the call sets either), more than 100 `locations`, more than 200 records in one
 *   write, a `measurers` entry that is not `{ did }` with a DID, a URI that is not an
 *   `org.hypercerts.context.measurement` record or belongs to another repository, or a resulting
 *   record that fails lexicon validation. Nothing is written.
 * @throws {@link RecordResolutionError} The Measurement, a referenced `{ uri }` location or a
 *   repository cannot be read, or the SDK cannot read the repository's latest commit
 *   (`reason: "not_found"`, `"invalid"`, or `"unavailable"`); or the stored Measurement is not a
 *   valid `org.hypercerts.context.measurement` record (`reason: "invalid"`). Nothing was written.
 * @throws {@link ServiceAuthError} For organization writes through CGS, the signed-in account's PDS
 *   could not issue a service-auth token.
 * @throws {@link WriteRejectedError} The PDS or CGS rejected the write — including
 *   `code: "InvalidSwap"` when `measurement.cid` does not match or the Measurement (or repo, when
 *   also creating new locations) changed concurrently. Nothing was written. Without a pinned
 *   `measurement.cid`, call again to read afresh; a stale `measurement.cid` fails again, so call
 *   again without it, or with the Measurement's current CID. With a `swapCommit` you passed,
 *   `InvalidSwap` also means the repository is no longer at it: calling again with it fails again,
 *   so pass a current one.
 * @throws {@link WriteOutcomeUnknownError} No usable answer came back. Check `attempted` before
 *   retrying.
 * @throws {@link WriteResultMismatchError} The PDS reported different URIs or CIDs than computed.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 *   64 bytes or, for a `did:key` signer, does not verify. Nothing was written; blobs uploaded
 *   earlier in the call stay uploaded.
 * @throws {@link Error} The client is not authenticated, or a blob upload of a new location failed.
 *
 * @remarks
 * The record's `createdVia` signature is replaced: see {@link CreateSDKContextOptions.signer}.
 *
 * `subjects` cannot be changed and are kept as stored, with the CIDs they were pinned at. To
 * measure something else, create a new measurement.
 *
 * `{ uri }` values in `locations` are strong references: each record is read to pin its current
 * CID. `methodURI` and `evidenceURI` are stored as given and never fetched; `measurers` are plain
 * `{ did }` accounts, stored as given and never looked up: they are not proof that those accounts
 * took part, and nobody is notified.
 *
 * Records that point at this Measurement by strong reference, such as the `measurements` of an
 * Evaluation, pin the CID it had when they were written. They are not updated: after this call
 * they still name the version before it, not the new one. The SDK neither looks for such records
 * nor warns about them. To point an Evaluation at the new version, update the Evaluation with
 * `measurements` listing this Measurement as `{ uri }` ({@link updateEvaluation}); the list
 * replaces the stored one, so pass every measurement you want to keep.
 *
 * Sends a single `putRecord` + `swapRecord` when no new location is created, or one atomic
 * `applyWrites` + `swapCommit` when creating them. Through CGS, a call that creates a new location
 * is one `applyWrites` with no per-record check and no default `swapCommit`: pass `swapCommit`
 * ({@link WriteOptions}) to guard it. The Measurement is read first, and read again when the call
 * has other records to read or create (a `{ uri }` location or a new one); a call with none of
 * those reads once. `measurement.cid` is checked on every read. Without it, the fields you did not
 * pass are taken from the last read, and the check on the Measurement itself fails only if it
 * changes after that read. When the call creates locations in the account's own repository, the
 * one atomic write is also guarded by the repository's latest commit, so any write to the
 * repository since then fails it with `InvalidSwap`, even when the Measurement is unchanged. A
 * `{ blob }` in a new location is uploaded before the write and is not rolled back if it fails;
 * see {@link uploadBlob}.
 *
 * @example
 * ```ts
 * import { updateMeasurement } from "@hypercerts-org/sdk/context";
 *
 * // `context` comes from createSDKContext; `created` came from createMeasurement.
 * const updated = await updateMeasurement(context, {
 *   measurement: { uri: created.uri, cid: created.cid },
 *   value: "1300.25", // a string, not a number
 *   comment: null, // clears the comment and any stale commentFacets
 * });
 * ```
 *
 * @example A number is rejected, and so is a date range that would be reversed
 * ```ts
 * import { updateMeasurement } from "@hypercerts-org/sdk/context";
 *
 * await updateMeasurement(context, {
 *   measurement: { uri: created.uri },
 *   value: 1300, // InvalidInputError: must be a decimal number written as a string
 * });
 * await updateMeasurement(context, {
 *   measurement: { uri: created.uri },
 *   // InvalidInputError when the stored startDate is later than this endDate.
 *   endDate: "2025-01-01T00:00:00.000Z",
 * });
 * ```
 */
export async function updateMeasurement(
  context: SDKContext,
  input: UpdateMeasurementInput,
  options?: WriteOptions,
): Promise<UpdateMeasurementResult> {
  return runRecordPatch(context, MEASUREMENT_PATCH_SPEC, input, options, (build, parsed) => {
    const locationSlots = patch.planPatchedSlots(
      build,
      "input.locations",
      parsed.locations,
      locationKind,
    );
    const changesDates = parsed.startDate !== undefined || parsed.endDate !== undefined;

    return {
      slots: patch.collectSlots(locationSlots),
      media: {},
      buildRecord: (current, _media, _extra, refOf, skipSlots) => {
        const scalars = patch.applyNullableFields(current, parsed, SCALAR_FIELDS);
        const next = compact({
          ...scalars,
          locations: patch.resolvePatchedSlots(
            parsed.locations,
            current.locations,
            locationSlots,
            refOf,
            skipSlots,
          ),
          // Facets index into `comment`, so they survive only while it is unchanged.
          commentFacets: scalars.comment === current.comment ? current.commentFacets : undefined,
        }) as Omit<measurement.Main, "$type">;
        if (changesDates) assertDatesInOrder(build.operation, next);
        return next;
      },
      toResult: (written, created, refOf) => ({
        ...written,
        ...compact({ locations: locationSlots?.map((slot) => recordRef(slot, created, refOf)) }),
      }),
    };
  });
}

// Only a call that sets a date is judged: a range the stored record already has reversed is not the
// caller's doing, and the lexicon does not forbid it.
function assertDatesInOrder(
  operation: string,
  { startDate, endDate }: Pick<measurement.Main, "startDate" | "endDate">,
): void {
  if (!endsBeforeStart({ startDate, endDate })) return;
  throw new InvalidInputError(
    `${operation}: the updated Measurement would have an endDate (${endDate}) before its startDate (${startDate}). Pass dates in order: a date you leave out keeps its stored value. Nothing was written.`,
  );
}
