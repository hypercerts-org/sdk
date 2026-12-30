import { type Cid, jsonToLex, l } from "@atproto/lex";
import * as strongRef from "@hypercerts-org/lexicon/com/atproto/repo/strongRef";
import * as defs from "@hypercerts-org/lexicon/org/hypercerts/defs";
import * as linearDocument from "@hypercerts-org/lexicon/pub/leaflet/pages/linearDocument";
import { type BuildContext, parseInput } from "./build-context.js";
import type { FieldTransform, ReferenceField } from "./record-kind.js";
import {
  type ExistingRecord,
  isExistingRecord,
  type ReferenceOf,
  type Slot,
  toExistingSlot,
} from "./slots.js";

/** A Leaflet document in its native lexicon form, with CIDs for embedded image references. */
export type LeafletDocument = l.$Typed<linearDocument.Main>;

/** What a lexicon value looks like as JSON. `$type` keeps its literal, so unions still narrow. */
type JsonOf<T> = T extends Cid
  ? { $link: string }
  : T extends Uint8Array
    ? { $bytes: string }
    : T extends string
      ? string
      : T extends readonly (infer Item)[]
        ? JsonOf<Item>[]
        : T extends object
          ? { [Key in keyof T]: Key extends "$type" ? T[Key] : JsonOf<T[Key]> }
          : T;

/**
 * A {@link LeafletDocument} or its JSON representation, accepted by SDK write operations.
 *
 * @remarks
 * Editors and APIs can supply embedded image references as `{ $link: string }`.
 * The SDK converts these references to CIDs before writing the document. A document it cannot convert,
 * such as one nested too deeply, is refused with `InvalidInputError` before anything is sent.
 */
export type LeafletDocumentInput = LeafletDocument | JsonOf<LeafletDocument>;

/** A string or a Leaflet document as a record stores it. A document that is not JSON is unchanged. */
export const inlineDescription = (description: string | LeafletDocumentInput) =>
  typeof description === "string"
    ? defs.descriptionString.build({ value: description })
    : (jsonToLex(description as Parameters<typeof jsonToLex>[0]) as unknown as LeafletDocument);

const isLeafletDocumentInput = (value: unknown): value is LeafletDocumentInput =>
  typeof value === "object" &&
  value !== null &&
  "$type" in value &&
  value.$type === linearDocument.$type;

// `jsonToLex` throws a plain TypeError or, for deep nesting, a RangeError. The document comes from the
// caller, so the schema refuses it as bad input before anything is read or uploaded.
function isConvertible(document: LeafletDocumentInput): boolean {
  try {
    inlineDescription(document);
    return true;
  } catch {
    return false;
  }
}

/**
 * The input schema of a long description: a string, a Leaflet document with its `$type`, or `{ uri }`
 * of an existing record.
 *
 * For lexicon fields that are the union of `org.hypercerts.defs#descriptionString`,
 * `pub.leaflet.pages.linearDocument` and `com.atproto.repo.strongRef` (a Feature's `description`, an
 * organization's `longDescription`). Use it with `longDescriptionTransform` and
 * `longDescriptionReference`, which turn each of the three into the stored value.
 */
export const longDescription = l.refine(
  l.custom<string | LeafletDocumentInput | ExistingRecord>(
    (value): value is string | LeafletDocumentInput | ExistingRecord =>
      typeof value === "string" || isExistingRecord(value) || isLeafletDocumentInput(value),
    `must be a string, { uri } of an existing record, or a Leaflet document with $type "${linearDocument.$type}"`,
  ),
  {
    check: (value) => !isLeafletDocumentInput(value) || isConvertible(value),
    message:
      "is a Leaflet document that cannot be stored: it has a `__proto__` key, holds a value that JSON has no form for, or is nested too deeply",
  },
);

/**
 * The `recordKind` transform of a long description: a string becomes `descriptionString`, and a
 * Leaflet document given as JSON its stored form. A reference arrives here already stored with its `$type` (see
 * `longDescriptionReference`) and is kept too.
 */
export const longDescriptionTransform: FieldTransform = (_build, _field, value: string | object) =>
  Promise.resolve(
    typeof value === "string" || isLeafletDocumentInput(value) ? inlineDescription(value) : value,
  );

/**
 * The `recordKind` reference spec of a long description. Only `{ uri }` is a reference, to a record
 * of any type. The field's union has the strong reference as a member, so it is stored with its
 * `$type`.
 */
export const longDescriptionReference: ReferenceField = {
  kind: undefined,
  many: false,
  when: isExistingRecord,
  typed: true,
};

/**
 * Plans the `description` of a record built by hand: the slot of the existing record for `{ uri }`,
 * `undefined` for a string, a Leaflet document or no value.
 *
 * Pair it with `longDescriptionValue`. Throws InvalidInputError, naming `field`, for any other
 * value.
 */
export function planLongDescription(
  build: BuildContext,
  field: string,
  value: unknown,
): Slot | undefined {
  if (value === undefined) return undefined;
  const description = parseInput(build, field, longDescription, value);
  return isExistingRecord(description) ? toExistingSlot(build, field, description) : undefined;
}

/** Like `planLongDescription`, but also accepts `null` (clear) for partial update inputs. */
export function planNullableLongDescription(
  build: BuildContext,
  field: string,
  value: unknown,
): Slot | undefined {
  return value === null ? undefined : planLongDescription(build, field, value);
}

/**
 * The value a record stores for a description planned by `planLongDescription`: `descriptionString`
 * for a string, the strong reference (with its `$type`) for `{ uri }`, a Leaflet document in its stored form.
 *
 * `existing` is the slot `planLongDescription` returned.
 */
export function longDescriptionValue(
  description: unknown,
  existing: Slot | undefined,
  refOf: ReferenceOf,
) {
  if (existing !== undefined) return strongRef.main.build(refOf(existing));
  if (description === undefined) return undefined;
  return inlineDescription(description as string | LeafletDocumentInput);
}

/**
 * Resolves a nullable patched long description for either a pre-upload validation preview
 * (`skipSlots: true`, leaving `{ uri }` as `current`) or the final record build.
 */
export function patchedLongDescription(
  input: unknown,
  current: unknown,
  slot: Slot | undefined,
  refOf: ReferenceOf | undefined,
  skipSlots: boolean,
): unknown {
  if (input === undefined) return current;
  if (input === null) return undefined;
  if (skipSlots) {
    return typeof input === "string" || isLeafletDocumentInput(input)
      ? longDescriptionValue(input, undefined, noRef)
      : current;
  }
  return longDescriptionValue(input, slot, refOf ?? noRef);
}

function noRef(): never {
  throw new Error(
    "patchedLongDescription: attempted to resolve a reference without prepared slots.",
  );
}
