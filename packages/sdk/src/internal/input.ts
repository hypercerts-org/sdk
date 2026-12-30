import { type CidString, isCidString, isTypedBlobRef, l } from "@atproto/lex";
import { InvalidInputError } from "../errors.js";
import type { BlobInput, MediaInputValue } from "./media.js";

/**
 * An object schema that also rejects properties it does not list, so a misspelled optional field
 * is an error instead of being silently ignored (or written into the record).
 *
 * Used for the SDK's input shapes, never for records: records are open objects.
 */
export function strictObject<const TShape extends Record<string, l.Validator>>(shape: TShape) {
  const known = new Set(Object.keys(shape));
  return l.refine(l.object(shape), {
    check: (value: object) => Object.keys(value).every((key) => known.has(key)),
    message: `has a field the SDK does not know. Allowed fields: ${[...known].join(", ")}`,
  });
}

/**
 * A `Blob` or `File` to upload, an existing `TypedBlobRef` to reuse in the target repository, or a
 * URL string to store as it is. Pass the inner reference (for example `activity.image.image`), not
 * a stored wrapper object.
 */
export const blobOrUrl = l.custom<MediaInputValue>(
  (value): value is MediaInputValue =>
    typeof value === "string" || isBlob(value) || isTypedBlobRef(value),
  "must be a Blob or File to upload, a TypedBlobRef to reuse an existing blob in the target repository (pass the inner reference, not a wrapper or record), or a URL string to store as it is",
);

// By tag, not `instanceof`, so a Blob from another realm (an iframe, jsdom) is accepted, as in
// `uploadBlob`.
export function isBlob(value: unknown): value is Blob {
  const tag = Object.prototype.toString.call(value);
  return tag === "[object Blob]" || tag === "[object File]";
}

/** Whether `end` is before `start`. Unparseable dates are not judged here: the lexicon rejects them. */
export function endsBeforeStart(range: {
  startDate?: string | undefined;
  endDate?: string | undefined;
}): boolean {
  if (range.startDate === undefined || range.endDate === undefined) return false;
  return Date.parse(range.endDate) < Date.parse(range.startDate);
}

/** Refinement for inputs with `startDate` and `endDate`. */
export const dateRange = {
  check: (range: { startDate?: string | undefined; endDate?: string | undefined }) =>
    !endsBeforeStart(range),
  message: "has an endDate before its startDate",
};

/** The record an update checks the order of dates of: the operation and the record's kind and URI, for messages. */
export interface DatedRecord {
  readonly operation: string;
  /** What messages call the record, for example `Activity`. */
  readonly noun: string;
  readonly uri: string;
}

/**
 * Fails when `result`, the dates the updated record would have, has an `endDate` before its
 * `startDate`. `given` are the dates the caller passed: the message says which date the caller
 * gave and which one the record already has, because the stored one can be the cause.
 *
 * Throws `InvalidInputError`.
 */
export function assertDatesInOrder(
  { operation, noun, uri }: DatedRecord,
  given: {
    readonly startDate?: string | null | undefined;
    readonly endDate?: string | null | undefined;
  },
  result: { readonly startDate?: unknown; readonly endDate?: unknown },
): void {
  const { startDate, endDate } = result;
  if (typeof startDate !== "string" || typeof endDate !== "string") return;
  if (!endsBeforeStart({ startDate, endDate })) return;

  const givenStart = typeof given.startDate === "string";
  const givenEnd = typeof given.endDate === "string";
  if (givenStart && givenEnd) {
    throw new InvalidInputError(
      `${operation}: input.endDate (${endDate}) is before input.startDate (${startDate}). Pass an endDate that is not before the startDate, or null to clear it. Nothing was sent.`,
    );
  }
  if (givenEnd) {
    throw new InvalidInputError(
      `${operation}: input.endDate (${endDate}) is before the startDate already stored on the ${noun} ${uri} (${startDate}). Pass an endDate that is not before it, or also pass input.startDate (or null to clear it). No record was written.`,
    );
  }
  if (givenStart) {
    throw new InvalidInputError(
      `${operation}: input.startDate (${startDate}) is after the endDate already stored on the ${noun} ${uri} (${endDate}). Pass a startDate that is not after it, or also pass input.endDate (or null to clear it). No record was written.`,
    );
  }
  throw new InvalidInputError(
    `${operation}: the ${noun} ${uri} already stores an endDate (${endDate}) before its startDate (${startDate}). Pass input.startDate or input.endDate to correct it, or null to clear one. No record was written.`,
  );
}

/** Types a record's optional fields as absent rather than `undefined`, which the lexicon types require. */
type Compacted<T> = {
  [K in keyof T as undefined extends T[K] ? never : K]: T[K];
} & {
  [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<T[K], undefined>;
};

/** Drops properties whose value is `undefined`, so they are not part of the record that is hashed and sent. */
export function compact<T extends object>(value: T): Compacted<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, v]) => v !== undefined),
  ) as Compacted<T>;
}

/** A `Blob` or `File` to upload, or an existing `TypedBlobRef` to reuse in the target repository. */
export const blobOrRef = l.custom<BlobInput>(
  (value): value is BlobInput => isBlob(value) || isTypedBlobRef(value),
  "must be a Blob or File to upload, or a TypedBlobRef to reuse an existing blob in the target repository (pass the inner reference, not a wrapper or record)",
);

/** The lexicons' `maxLength` for `tags` on a Collection, a Project and an Attachment. */
export const MAX_TAGS = 20;

/** The lexicon's `maxLength` for a weight in an activity contributor, a collection item or a project/collection entry. */
export const WEIGHT_MAX_LENGTH = 100;

/**
 * A positive decimal number written as a string, for example `"2"` or `"0.5"`, of at most
 * `maxLength` characters. The lexicons store weights as strings and say only that they are positive
 * and how long they may be; this is the SDK's one rule for them. The string is kept as written,
 * not normalised.
 *
 * Pass the `maxLength` of the lexicon field the weight is stored in, so a too-long weight
 * is rejected before any request, with a message that names the field the caller wrote.
 */
export const weightString = (maxLength: number) =>
  l.refine(
    l.refine(l.string(), {
      check: (value: string) => /^\d+(\.\d+)?$/.test(value) && Number(value) > 0,
      message: 'must be a positive decimal number written as a string, for example "1" or "0.25"',
    }),
    {
      check: (value: string) => value.length <= maxLength,
      message: `must be at most ${maxLength} characters`,
    },
  );

const DECIMAL = /^-?\d+(\.\d+)?$/;

/**
 * A decimal number written as a string, for example `"1234.56"` or `"-3"`. The lexicons store
 * measured values, scores and funding amounts as numeric strings so that no precision is lost;
 * this rejects a JavaScript number (which would be converted silently) and text such as `"1,234"`
 * or `"1e3"`. The string is kept as written. Its length is left to the lexicon.
 */
export const decimalString = l.custom<string>(
  (value): value is string => typeof value === "string" && DECIMAL.test(value),
  'must be a decimal number written as a string, such as "1234.56" or "-3", not a JavaScript number',
);

/** An optional string. The lexicon checks its length and format. */
export const optionalText = l.optional(l.string());

/** An optional file or existing blob reference to store, or URL to keep; see `mediaTransform`. */
export const optionalMedia = l.optional(blobOrUrl);

/** A strict CID string validator (`bafy...`). */
export const cidString = l.custom<CidString>(
  isCidString,
  "must be a CID string such as bafyreie7fzwthi3rp3ucmnj2ibf2iymndlxlnb4226jwxtuo2x2gqfesju, as returned with the record's URI",
);

/** An optional nullable string (`undefined` keeps existing, `null` clears). */
export const nullableText = l.optional(l.nullable(l.string()));

/** An optional nullable media input (`Blob`, `TypedBlobRef`, URL string, or `null` to clear). */
export const nullableMedia = l.optional(l.nullable(blobOrUrl));

/** An optional nullable list of strings (`undefined` keeps existing, `null` clears). */
export const nullableStringList = l.optional(l.nullable(l.array(l.string())));

/** An optional nullable unknown field (refined later by slot or nested planners). */
export const nullableUnknown = l.optional(l.nullable(l.unknown()));

/** An optional nullable array of unknown entries, optionally bounded by `maxLength`. */
export const nullableUnknownArray = (maxLength?: number) =>
  l.optional(l.nullable(l.array(l.unknown(), maxLength === undefined ? undefined : { maxLength })));

/** Shared nullable rich-text fields (`shortDescriptionFacets`, `description`, `langs`) on content record updates. */
export const nullableRichTextFields = {
  shortDescriptionFacets: nullableUnknownArray(),
  description: nullableUnknown,
  langs: nullableStringList,
};
