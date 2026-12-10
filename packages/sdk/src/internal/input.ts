import { type CidString, isCidString, l } from "@atproto/lex";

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

/** A `Blob` (or `File`) to upload, or a URL string to store as it is. */
export const blobOrUrl = l.custom<Blob | string>(
  (value): value is Blob | string => typeof value === "string" || isBlob(value),
  "must be a Blob or File to upload, or a URL string to store as it is",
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

/** A `Blob` or `File` to upload. */
export const blob = l.custom<Blob>(isBlob, "must be a Blob or File");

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

/** An optional string. The lexicon checks its length and format. */
export const optionalText = l.optional(l.string());

/** An optional file to upload or URL to keep; see `mediaTransform`. */
export const optionalMedia = l.optional(blobOrUrl);

/** A strict CID string validator (`bafy...`). */
export const cidString = l.custom<CidString>(
  isCidString,
  "must be a CID string such as bafyreie7fzwthi3rp3ucmnj2ibf2iymndlxlnb4226jwxtuo2x2gqfesju, as returned with the record's URI",
);

/** An optional nullable string (`undefined` keeps existing, `null` clears). */
export const nullableText = l.optional(l.nullable(l.string()));

/** An optional nullable media input (`Blob`, URL string, or `null` to clear). */
export const nullableMedia = l.optional(l.nullable(blobOrUrl));

/** An optional nullable unknown field (refined later by slot or nested planners). */
export const nullableUnknown = l.optional(l.nullable(l.unknown()));

/** An optional nullable array of unknown entries, optionally bounded by `maxLength`. */
export const nullableUnknownArray = (maxLength?: number) =>
  l.optional(l.nullable(l.array(l.unknown(), maxLength === undefined ? undefined : { maxLength })));

/** Shared nullable rich-text fields (`shortDescriptionFacets`, `description`, `langs`) on content record updates. */
export const nullableRichTextFields = {
  shortDescriptionFacets: nullableUnknownArray(),
  description: nullableUnknown,
  langs: l.optional(l.nullable(l.array(l.string()))),
};
