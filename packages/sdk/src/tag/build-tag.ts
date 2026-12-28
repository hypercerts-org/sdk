import { l, type RecordKeyString } from "@atproto/lex";
import * as vocabularyTag from "@hypercerts-org/lexicon/org/hypercerts/vocab/tag";
import * as workScopeTag from "@hypercerts-org/lexicon/org/hypercerts/workscope/tag";
import { InvalidInputError } from "../errors.js";
import type { BuildContext } from "../internal/build-context.js";
import {
  nullableMedia,
  nullableStringList,
  nullableText,
  optionalMedia,
  optionalText,
} from "../internal/input.js";
import {
  type MediaInputValue,
  type MediaPatch,
  mediaTransform,
  resolvePatchedMedia,
} from "../internal/media.js";
import { applyNullableFields, collectSlots } from "../internal/patch.js";
import { type RecordKind, recordKind, references } from "../internal/record-kind.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import type { ExistingRecord, Slot, SupportingRecordRef } from "../internal/slots.js";

/**
 * The fields that vocabulary tags and work-scope tags have in common. Documented here once; the
 * two inputs extend it.
 */
export interface TagFields {
  /** A human-readable name. At most 200 characters. */
  name: string;
  /** A definition and notes on scope. At most 10000 characters and 1000 graphemes. */
  description?: string | undefined;
  /**
   * Alternative labels such as translations, abbreviations or synonyms, at most 50 of at most 200
   * characters each. Plain text: they identify nothing, references always point at the record.
   */
  aliases?: readonly string[] | undefined;
  /**
   * URIs of exactly equivalent concepts in external vocabularies (for example Wikidata, ENVO or SDG
   * targets), at most 20.
   */
  sameAs?: readonly string[] | undefined;
  /**
   * A document that defines or explains the tag: a `Blob` or `File` (up to 10 MB) that the SDK
   * uploads, a `TypedBlobRef` of a blob already in the target repository that is reused without
   * uploading (pass the inner ref), or a URL string stored as it is.
   */
  referenceDocument?: MediaInputValue | undefined;
  /** An ISO 8601 date-time. Defaults to the time of the call. */
  createdAt?: string | undefined;
}

/** The input schema of the fields in {@link TagFields}, for `recordKind`. */
const tagFields = {
  name: l.string(),
  description: optionalText,
  aliases: l.optional(l.array(l.string())),
  sameAs: l.optional(l.array(l.string())),
  referenceDocument: optionalMedia,
};

/** The fields of {@link TagFields} that are not stored as given, for `recordKind`. */
const tagTransforms = { referenceDocument: mediaTransform("blob") };

/** The data of a new `org.hypercerts.vocab.tag` record. */
export interface VocabularyTagInput extends TagFields {
  /**
   * The classification axis the term belongs to, for example `land-cover` or `zone-role`. At most
   * 50 characters, a valid record key, and **no dots**: it is the first part of the record key,
   * `<category>.<key>`.
   */
  category: string;
  /**
   * The stable, lowercase machine identifier of the term within its category, for example
   * `mangrove`. At most 120 characters, a valid record key, and **no dots**: it is the second part
   * of the record key, `<category>.<key>`.
   */
  key: string;
  /**
   * The lifecycle status: `proposed`, `accepted` or `deprecated`. Other values are accepted. At
   * most 20 characters. Required, because the SDK does not decide a term's governance status.
   */
  status: string;
  /**
   * The directly broader terms, forming a polyhierarchy, at most 20: each entry is the data of a
   * new vocabulary tag or `{ uri }` of an existing one.
   */
  broader?: readonly (VocabularyTagInput | ExistingRecord)[] | undefined;
  /**
   * The replacement of a deprecated term: the data of a new vocabulary tag, or `{ uri }` of an
   * existing one.
   */
  supersededBy?: VocabularyTagInput | ExistingRecord | undefined;
}

/**
 * What a call did for a vocabulary tag that appears inside another result, such as the `tags` of a
 * Feature, an Attachment, a Collection or a Project, or the `broader` of another tag: its URI and
 * CID, and whether the call created it.
 *
 * @remarks
 * `broader` and `supersededBy` mirror the input and appear only on a tag this call created and
 * only when its input had them. Each entry is a result of the same shape, so a new tag nested at
 * any depth is reported with its URI and CID.
 */
export interface VocabularyTagEntryResult extends SupportingRecordRef {
  broader?: readonly VocabularyTagEntryResult[];
  supersededBy?: VocabularyTagEntryResult;
}

/**
 * The result of {@link createVocabularyTag}: the new tag's URI and CID, and the results for the
 * tags it points at.
 *
 * @remarks
 * The tag itself is always new, so it has no `created` flag. `broader` and `supersededBy` mirror
 * the input and appear only when its input had them; each entry says whether it was created.
 */
export interface CreateVocabularyTagResult extends StrongRef {
  broader?: readonly VocabularyTagEntryResult[];
  supersededBy?: VocabularyTagEntryResult;
}

// The record key is `<category>.<key>`, so each part must be a record key and have no dot: with one,
// the key could be read in two ways. Their length is left to the lexicon, which checks it when the
// record is built.
const recordKeyPart = l.refine(l.string({ format: "record-key" }), {
  check: (value: string) => !value.includes("."),
  message:
    "must not contain dots, because the record key is <category>.<key> and a dot would make it ambiguous",
});

export const vocabularyTagKind: RecordKind<VocabularyTagInput> = recordKind(
  vocabularyTag.main,
  {
    category: recordKeyPart,
    key: recordKeyPart,
    status: l.string(),
    ...tagFields,
  },
  tagTransforms,
  {
    references: {
      broader: references.many(() => vocabularyTagKind),
      supersededBy: references.one(() => vocabularyTagKind),
    },
    recordKey: ({ category, key }: VocabularyTagInput) => `${category}.${key}` as RecordKeyString,
  },
);

/** The data of a new `org.hypercerts.workscope.tag` record. */
export interface WorkScopeTagInput extends TagFields {
  /**
   * The machine-readable identifier of the scope, lowercase and underscore-separated (for example
   * `mangrove_restoration`). CEL expressions name the tag by it. At most 120 characters.
   */
  key: string;
  /**
   * The kind of scope: `topic`, `language`, `domain` or `method`. Other values are accepted. At
   * most 50 characters.
   */
  category?: string | undefined;
  /** The parent in a hierarchy: the data of a new work-scope tag, or `{ uri }` of an existing one. */
  parent?: WorkScopeTagInput | ExistingRecord | undefined;
  /**
   * The lifecycle status: `proposed`, `accepted` or `deprecated`. Other values are accepted. At
   * most 20 characters. The SDK sets none by default.
   */
  status?: string | undefined;
  /**
   * The replacement of a deprecated tag: the data of a new work-scope tag, or `{ uri }` of an
   * existing one.
   */
  supersededBy?: WorkScopeTagInput | ExistingRecord | undefined;
}

/**
 * What a call did for a work-scope tag that appears inside another result, such as the `usedTags`
 * of an Activity's CEL `workScope`, or the `parent` of another tag: its URI and CID, and whether
 * the call created it.
 *
 * @remarks
 * `parent` and `supersededBy` mirror the input and appear only on a tag this call created and only
 * when its input had them. Each is a result of the same shape, so a new tag nested at any depth is
 * reported with its URI and CID.
 */
export interface WorkScopeTagEntryResult extends SupportingRecordRef {
  parent?: WorkScopeTagEntryResult;
  supersededBy?: WorkScopeTagEntryResult;
}

/**
 * The result of {@link createWorkScopeTag}: the new tag's URI and CID, and the results for the tags
 * it points at.
 *
 * @remarks
 * The tag itself is always new, so it has no `created` flag. `parent` and `supersededBy` mirror the
 * input and appear only when its input had them; each says whether it was created.
 */
export interface CreateWorkScopeTagResult extends StrongRef {
  parent?: WorkScopeTagEntryResult;
  supersededBy?: WorkScopeTagEntryResult;
}

export const workScopeTagKind: RecordKind<WorkScopeTagInput> = recordKind(
  workScopeTag.main,
  { key: l.string(), category: optionalText, status: optionalText, ...tagFields },
  tagTransforms,
  {
    references: {
      parent: references.one(() => workScopeTagKind),
      supersededBy: references.one(() => workScopeTagKind),
    },
  },
);

/**
 * The fields that updates of vocabulary tags and work-scope tags have in common. Documented here
 * once; the two inputs extend it. An omitted (`undefined`) field keeps the stored value, and `null`
 * removes an optional one.
 */
export interface TagPatchFields {
  /** A new human-readable name (at most 200 characters). Required on the record, so cannot be `null`. */
  name?: string | undefined;
  /** A new definition and notes on scope (at most 10000 characters and 1000 graphemes), or `null` to clear it. */
  description?: string | null | undefined;
  /**
   * Replacement alternative labels (at most 50 of at most 200 characters each), or `null` to clear
   * them. `[]` stores an empty list; only `null` removes the field.
   */
  aliases?: readonly string[] | null | undefined;
  /**
   * Replacement URIs of exactly equivalent concepts in external vocabularies (at most 20), or
   * `null` to clear them. `[]` stores an empty list; only `null` removes the field.
   */
  sameAs?: readonly string[] | null | undefined;
  /**
   * A new document that defines or explains the tag: a `Blob` or `File` (up to 10 MB) that the SDK
   * uploads, a `TypedBlobRef` of a blob already in the target repository that is reused without
   * uploading (pass the inner ref), a URL string stored as it is, or `null` to clear it.
   */
  referenceDocument?: MediaPatch;
}

/** The input schema of the fields in {@link TagPatchFields}, for `createRecordPatchSpec`. */
export const tagPatchFields = {
  name: optionalText,
  description: nullableText,
  aliases: nullableStringList,
  sameAs: nullableStringList,
  referenceDocument: nullableMedia,
};

const TAG_SCALAR_FIELDS = ["description", "aliases", "sameAs"] as const;

/**
 * The stored tag with the fields of {@link TagPatchFields} patched: untouched fields, `createdAt`
 * and unknown fields stay, and a `Blob` in `referenceDocument` is the upload in `media` (`skipBlobs`
 * is true before the uploads, where the stored document stands in for it).
 */
export function patchTagFields<T extends TagPatchFields & Record<string, unknown>>(
  current: vocabularyTag.Main | workScopeTag.Main,
  parsed: T,
  media: { readonly referenceDocument?: unknown },
  skipBlobs: boolean,
) {
  return {
    ...applyNullableFields(current, parsed, TAG_SCALAR_FIELDS),
    name: parsed.name ?? current.name,
    referenceDocument: resolvePatchedMedia(
      parsed.referenceDocument,
      current.referenceDocument,
      media.referenceDocument as vocabularyTag.Main["referenceDocument"] | undefined,
      skipBlobs,
    ),
  };
}

/**
 * Fails when an update points a tag at itself: a reference pins the CID of the version it points
 * at, and the same write replaces that version. `noun` names the tag in the message; `slots` are
 * the planned `broader`, `parent` and `supersededBy` references. Throws `InvalidInputError`.
 */
export function assertNoSelfReference(
  build: BuildContext,
  noun: string,
  uri: string,
  ...slots: readonly (Slot | readonly Slot[] | undefined)[]
): void {
  for (const slot of collectSlots(...slots)) {
    if (slot.choice.kind === "existing" && slot.choice.uri === uri) {
      throw new InvalidInputError(
        `${build.operation}: ${slot.field} is the ${noun} itself (${uri}). A ${noun} cannot point at itself: the reference would pin the version this update replaces. Pass another tag. Nothing was sent.`,
      );
    }
  }
}
