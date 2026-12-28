import * as vocabularyTag from "@hypercerts-org/lexicon/org/hypercerts/vocab/tag";
import type { SDKContext } from "../context.js";
import { refuseFields } from "../internal/build-context.js";
import { compact, nullableUnknown, nullableUnknownArray, optionalText } from "../internal/input.js";
import * as patch from "../internal/patch.js";
import type { RecordTarget } from "../internal/record-target.js";
import { createRecordPatchSpec, runRecordPatch } from "../internal/record-update.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import { type ExistingRecord, resultOf } from "../internal/slots.js";
import type { WriteOptions } from "../write-options.js";
import {
  assertNoSelfReference,
  patchTagFields,
  type TagPatchFields,
  tagPatchFields,
  type VocabularyTagEntryResult,
  type VocabularyTagInput,
  vocabularyTagKind,
} from "./build-tag.js";

/**
 * The fields to change on an existing `org.hypercerts.vocab.tag` record.
 *
 * @remarks
 * Omitted (`undefined`) fields keep their existing values, `createdAt` and any extra fields on the
 * stored record included; `null` removes an optional field.
 *
 * `category` and `key` cannot be changed, and passing them throws `InvalidInputError`: a tag's
 * record key is fixed at update time (by default `<category>.<key>`, or the `rkey` supplied when it
 * was created), so another category or key is another tag. To rename a term, create the tag under
 * its new key with {@link createVocabularyTag} and set `supersededBy` on this one.
 */
export interface UpdateVocabularyTagInput extends TagPatchFields {
  /**
   * The vocabulary tag to update: `{ uri, cid? }`. Pass `{ uri: created.uri, cid: created.cid }`
   * rather than the full result of {@link createVocabularyTag}.
   */
  tag: RecordTarget;
  /**
   * The new lifecycle status: `proposed`, `accepted` or `deprecated`. Other values are accepted. At
   * most 20 characters. Required on the record, so cannot be `null`.
   */
  status?: string | undefined;
  /**
   * Replacement directly broader terms, at most 20, or `null` to clear `broader`: each entry is the
   * data of a new vocabulary tag or `{ uri }` of an existing one. The list replaces the stored one.
   * `[]` stores an empty list; only `null` removes the field.
   */
  broader?: readonly (VocabularyTagInput | ExistingRecord)[] | null | undefined;
  /**
   * The replacement of a deprecated term: the data of a new vocabulary tag, `{ uri }` of an
   * existing one, or `null` to clear it.
   */
  supersededBy?: VocabularyTagInput | ExistingRecord | null | undefined;
}

/**
 * The result of {@link updateVocabularyTag}: the tag's URI and new CID, plus the results for
 * `broader` and `supersededBy` when the call set them.
 */
export interface UpdateVocabularyTagResult extends StrongRef {
  /** Present when the call set `broader` to an array, one result per entry in input order. */
  broader?: readonly VocabularyTagEntryResult[];
  /** Present when the call set `supersededBy` to a new or existing tag. */
  supersededBy?: VocabularyTagEntryResult;
}

// The lexicon's `maxLength` of `broader`, to refuse a longer list before reading its tags.
const MAX_BROADER = 20;

const REFUSED_FIELDS = {
  category:
    "the record key is <category>.<key> by default (or the rkey supplied when the tag was created), and cannot change at update time, so another category is another tag. Create the tag under its new category and key with createVocabularyTag, and set supersededBy on this one",
  key: "the record key is <category>.<key> by default (or the rkey supplied when the tag was created), and cannot change at update time, so another key is another tag. Create the tag under its new key with createVocabularyTag, and set supersededBy on this one",
} as const;

const VOCABULARY_TAG_PATCH_SPEC = createRecordPatchSpec({
  operation: "updateVocabularyTag",
  schema: vocabularyTag.main,
  noun: "vocabulary tag",
  targetField: "tag",
  required: ["name", "status"],
  fields: {
    ...tagPatchFields,
    status: optionalText,
    broader: nullableUnknownArray(MAX_BROADER),
    supersededBy: nullableUnknown,
  },
  beforeParse: (build, input) => refuseFields(build, input, REFUSED_FIELDS),
});

/**
 * Updates an existing vocabulary tag (`org.hypercerts.vocab.tag`) in the signed-in account's
 * repository (or an organization's with `{ repo: orgDid }`), keeping its record key, `category`,
 * `key`, `createdAt` and any untouched fields.
 *
 * @param context - SDK context from {@link createSDKContext}, with an authenticated client or, for
 *   `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and no
 *   client.
 * @param input - The tag target `{ uri, cid? }` and at least one field to update or clear (`null`
 *   clears an optional field; omitted fields stay as they are). Fails if the record changed since
 *   it was read.
 * @param options - Optional write options. Pass `{ repo: orgDid }` to update a tag in an
 *   organization's repository through the Certified Group Service.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns The tag's URI and new CID, plus `broader` and `supersededBy` when set by the call.
 *
 * @throws {@link InvalidInputError} Invalid input, `category` or `key` passed, no fields to update,
 * a
 *   `Blob` or `TypedBlobRef` in `referenceDocument` with a missing/invalid MIME type or over 10 MB,
 *   more than 20 `broader`
 *   entries, an entry that is not a tag's data or `{ uri }` (or combines `uri` with other fields,
 *   or points at another type of record), a reference to the tag itself, two new tags with the
 *   same key, more than 200 records in one write, a URI that is not an
 *   `org.hypercerts.vocab.tag` record or belongs to another repository, or a resulting record that
 *   fails lexicon validation. Input and blob-limit checks run before the blob is uploaded; nothing
 *   is written.
 * @throws {@link RecordResolutionError} The tag, a referenced `{ uri }` record or a repository
 *   cannot be read, the SDK cannot check whether a new tag's key is free, or it cannot read the
 *   repository's latest commit (`reason: "not_found"`, `"invalid"`, or `"unavailable"`); or the
 *   stored tag is not a valid `org.hypercerts.vocab.tag` record (`reason: "invalid"`). Nothing was
 *   written. If the read that failed is the one after an upload, the uploaded blob is not rolled
 *   back.
 * @throws {@link RecordAlreadyExistsError} A new tag's `<category>.<key>` is already taken. Nothing
 *   is uploaded or written.
 * @throws {@link ServiceAuthError} For organization writes through CGS, the signed-in account's PDS
 *   could not issue a service-auth token.
 * @throws {@link WriteRejectedError} The PDS or CGS rejected the write — including
 *   `code: "InvalidSwap"` when `tag.cid` does not match or the tag (or repo, when also creating new
 *   tags) changed concurrently. Nothing was written. Without a pinned `tag.cid`, call again to
 *   read afresh; a stale `tag.cid` fails again, so call again without it, or with the tag's current
 *   CID. With a `swapCommit` you passed, `InvalidSwap` also means the repository is no longer at
 *   it: calling again with it fails again, so pass a current one.
 * @throws {@link WriteOutcomeUnknownError} No usable answer came back. Check `attempted` before
 *   retrying.
 * @throws {@link WriteResultMismatchError} The PDS reported different URIs or CIDs than computed.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 *   64 bytes or, for a `did:key` signer, does not verify. Nothing was written; a blob uploaded
 *   earlier in the call stays uploaded.
 * @throws {@link Error} The client is not authenticated, or a blob upload failed.
 *
 * @remarks
 * The record's `createdVia` signature is replaced: see {@link CreateSDKContextOptions.signer}.
 *
 * `{ uri }` values in `broader` and `supersededBy` are strong references: each record is read to
 * pin its current CID, and a new tag in either field is created with the record key
 * `<category>.<key>`, as in {@link createVocabularyTag}. A tag cannot point at itself. The URIs in
 * `sameAs` and a `referenceDocument` URL are plain strings: they are stored as given and never
 * fetched or looked up.
 *
 * Records that point at this tag (features, attachments, collections, projects, other tags) are
 * not changed and are not checked: their strong references keep the CID of the version they
 * pinned, the one before this update. They are not re-pinned, so a reader that follows one by its
 * CID sees the old term, and one that follows the URI sees the new one. The SDK does not check
 * that a `deprecated` tag has a `supersededBy`.
 *
 * Sends a single `putRecord` + `swapRecord` when no new tag is created, or one atomic
 * `applyWrites` + `swapCommit` when creating them. Through CGS, a call that creates new tags is one
 * `applyWrites` with no per-record check and no default `swapCommit`: pass `swapCommit`
 * ({@link WriteOptions}) to guard it. A `Blob` in `referenceDocument` is uploaded before the write
 * and is not rolled back if it fails; see {@link uploadBlob}. A `TypedBlobRef` reuses a blob that
 * must already exist in the target repository, validates it against the field's limits before the
 * write, and skips the upload; reuse is same-repository only, and a missing blob surfaces the
 * underlying PDS/CGS write error. The tag is read first, and read again
 * when the call uploads a blob or has other records to read or create (a `{ uri }` reference, a new
 * tag); `tag.cid` is checked on every read, so a change that lands during the upload fails after
 * the blob is uploaded.
 *
 * With OAuth, the session needs `update` permission on `org.hypercerts.vocab.tag`, and `create`
 * too when the call writes new tags.
 *
 * @example
 * ```ts
 * import { updateVocabularyTag } from "@hypercerts-org/sdk/tag";
 *
 * // `context` comes from createSDKContext; `created` came from createVocabularyTag; `forest` is
 * // another tag, from createVocabularyTag.
 * const updated = await updateVocabularyTag(context, {
 *   tag: { uri: created.uri, cid: created.cid },
 *   status: "deprecated",
 *   supersededBy: { uri: forest.uri }, // read and pinned
 *   aliases: null, // clears the aliases
 * });
 * ```
 *
 * @example The key cannot be changed
 * ```ts
 * import { createVocabularyTag, updateVocabularyTag } from "@hypercerts-org/sdk/tag";
 *
 * // Wrong: category cannot change on an existing tag, so this throws InvalidInputError.
 * await updateVocabularyTag(context, { tag: { uri: created.uri }, key: "red-mangrove" });
 *
 * // Right: create the tag under the new key, then point the old one at it.
 * const replacement = await createVocabularyTag(context, {
 *   category: "land-cover",
 *   key: "red-mangrove",
 *   name: "Red mangrove",
 *   status: "accepted",
 * });
 * await updateVocabularyTag(context, {
 *   tag: { uri: created.uri },
 *   status: "deprecated",
 *   supersededBy: { uri: replacement.uri },
 * });
 * ```
 */
export async function updateVocabularyTag(
  context: SDKContext,
  input: UpdateVocabularyTagInput,
  options?: WriteOptions,
): Promise<UpdateVocabularyTagResult> {
  return runRecordPatch(context, VOCABULARY_TAG_PATCH_SPEC, input, options, (build, parsed) => {
    const broaderSlots = patch.planPatchedSlots(
      build,
      "input.broader",
      parsed.broader,
      vocabularyTagKind,
    );
    const supersededSlot = patch.planPatchedSlot(
      build,
      "input.supersededBy",
      parsed.supersededBy,
      vocabularyTagKind,
    );
    assertNoSelfReference(build, "vocabulary tag", parsed.tag.uri, broaderSlots, supersededSlot);

    return {
      slots: patch.collectSlots(broaderSlots, supersededSlot),
      media: { referenceDocument: [parsed.referenceDocument, "blob"] as const },
      buildRecord: (current, media, _extra, refOf, skipSlots) =>
        compact({
          ...patchTagFields(current, parsed, media, skipSlots),
          status: parsed.status ?? current.status,
          broader: patch.resolvePatchedSlots(
            parsed.broader,
            current.broader,
            broaderSlots,
            refOf,
            skipSlots,
          ),
          supersededBy: patch.resolvePatchedSlot(
            parsed.supersededBy,
            current.supersededBy,
            supersededSlot,
            refOf,
            skipSlots,
          ),
        }) as Omit<vocabularyTag.Main, "$type">,
      toResult: (written, created, refOf) => ({
        ...written,
        ...compact({
          broader: broaderSlots?.map((slot) =>
            resultOf<VocabularyTagEntryResult>(slot, created, refOf),
          ),
          supersededBy:
            supersededSlot && resultOf<VocabularyTagEntryResult>(supersededSlot, created, refOf),
        }),
      }),
    };
  });
}
