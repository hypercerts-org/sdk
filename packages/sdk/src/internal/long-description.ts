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

type StoredDocument = l.$Typed<linearDocument.Main>;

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
 * A Leaflet document (`pub.leaflet.pages.linearDocument`): rich text in blocks. The lexicon
 * validates it.
 *
 * @remarks
 * Either the lexicon's own form, or that form as JSON, as an editor or an API holds it: the CID of
 * an embedded image is then `{ $link }`. The SDK converts JSON before it writes the record.
 */
export type LeafletDocument = StoredDocument | JsonOf<StoredDocument>;

/** A string or a Leaflet document as a record stores it. A document that is not JSON is unchanged. */
export const inlineDescription = (description: string | LeafletDocument) =>
  typeof description === "string"
    ? defs.descriptionString.build({ value: description })
    : (jsonToLex(description as Parameters<typeof jsonToLex>[0]) as unknown as StoredDocument);

const isLeafletDocument = (value: unknown): value is LeafletDocument =>
  typeof value === "object" &&
  value !== null &&
  "$type" in value &&
  value.$type === linearDocument.$type;

/**
 * The input schema of a long description: a string, a Leaflet document with its `$type`, or `{ uri }`
 * of an existing record.
 *
 * For lexicon fields that are the union of `org.hypercerts.defs#descriptionString`,
 * `pub.leaflet.pages.linearDocument` and `com.atproto.repo.strongRef` (a Feature's `description`, an
 * organization's `longDescription`). Use it with `longDescriptionTransform` and
 * `longDescriptionReference`, which turn each of the three into the stored value.
 */
export const longDescription = l.custom<string | LeafletDocument | ExistingRecord>(
  (value): value is string | LeafletDocument | ExistingRecord =>
    typeof value === "string" || isExistingRecord(value) || isLeafletDocument(value),
  `must be a string, { uri } of an existing record, or a Leaflet document with $type "${linearDocument.$type}"`,
);

/**
 * The `recordKind` transform of a long description: a string becomes `descriptionString`, and a
 * Leaflet document given as JSON its stored form. A reference arrives here already stored with its `$type` (see
 * `longDescriptionReference`) and is kept too.
 */
export const longDescriptionTransform: FieldTransform = (_build, _field, value: string | object) =>
  Promise.resolve(
    typeof value === "string" || isLeafletDocument(value) ? inlineDescription(value) : value,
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
  return inlineDescription(description as string | LeafletDocument);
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
    return typeof input === "string" || isLeafletDocument(input)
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
