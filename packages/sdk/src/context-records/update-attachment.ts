import * as attachment from "@hypercerts-org/lexicon/org/hypercerts/context/attachment";
import type { SDKContext } from "../context.js";
import {
  compact,
  MAX_TAGS,
  nullableRichTextFields,
  nullableText,
  nullableUnknown,
  nullableUnknownArray,
  optionalText,
} from "../internal/input.js";
import {
  type LeafletDocumentInput,
  patchedLongDescription,
  planNullableLongDescription,
} from "../internal/long-description.js";
import * as patch from "../internal/patch.js";
import type { RecordTarget } from "../internal/record-target.js";
import { createRecordPatchSpec, runRecordPatch } from "../internal/record-update.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import {
  type ExistingRecord,
  recordRef,
  resultOf,
  type SupportingRecordRef,
  toExistingSlot,
} from "../internal/slots.js";
import { type LocationInput, locationKind } from "../location/create-location.js";
import {
  type VocabularyTagEntryResult,
  type VocabularyTagInput,
  vocabularyTagKind,
} from "../tag/build-tag.js";
import type { WriteOptions } from "../write-options.js";
import {
  contentPatchInput,
  type KeptContentBlob,
  planContentPatch,
  type UpdateContentItem,
  type UploadedContent,
} from "./content-patch.js";

/**
 * Keeps an already-uploaded `org.hypercerts.defs#smallBlob` entry from the stored Attachment's
 * `content` by its blob CID, avoiding re-uploading existing files during {@link updateAttachment}.
 */
export type KeptAttachmentBlob = KeptContentBlob;

/**
 * One entry in {@link UpdateAttachmentInput.content}: a new `Blob`/`File` to upload (up to 10 MB),
 * a `TypedBlobRef` to reuse a blob already in the target repository without uploading (pass the
 * inner ref), a URL string stored as `org.hypercerts.defs#uri`, or `{ blobCid }` referencing an
 * existing uploaded blob already stored in the Attachment's `content`.
 */
export type UpdateAttachmentContentItem = UpdateContentItem;

/**
 * The fields to change on an existing `org.hypercerts.context.attachment` record.
 *
 * @remarks
 * Omitted (`undefined`) fields keep their existing values (including `subjects`, `contentType`,
 * `content`, `createdAt`, non-plain `description`, and any extra fields on the stored record);
 * `null` removes an optional field.
 *
 * When `shortDescription` changes or is cleared and `shortDescriptionFacets` is omitted, any
 * existing `shortDescriptionFacets` are removed so stale byte offsets are not left behind.
 */
export interface UpdateAttachmentInput {
  /**
   * The Attachment to update: `{ uri, cid? }`. Pass `{ uri: created.uri, cid: created.cid }`
   * rather than the full result of {@link createAttachment}.
   */
  attachment: RecordTarget;
  /** The new display title (at most 256 characters). Required on the record, so cannot be `null`. */
  title?: string | undefined;
  /**
   * Replacement subject references (at most 100, each `{ uri }` of an existing record of any type),
   * or `null` to clear `subjects`. `[]` stores an empty list; only `null` removes the field.
   */
  subjects?: readonly ExistingRecord[] | null | undefined;
  /**
   * The kind of attachment (for example `update`, `comment`, `report`, `evidence`; at most 64
   * characters), or `null` to clear it.
   */
  contentType?: string | null | undefined;
  /**
   * Replacement `content` array (at most 100 entries, in order): each entry is a new `Blob`/`File`
   * to upload (up to 10 MB), a `TypedBlobRef` of a blob already in the target repository (reused
   * without uploading; pass the inner ref), a URL string, or `{ blobCid }` to preserve an existing
   * blob already stored in the Attachment. Pass `null` to clear `content`. `[]` stores an empty list; only `null` removes the field.
   */
  content?: readonly UpdateAttachmentContentItem[] | null | undefined;
  /**
   * When the attached material was captured (ISO 8601 date-time with timezone), or `null` to clear
   * it.
   */
  capturedAt?: string | null | undefined;
  /** A new location, `{ uri }` of an existing location, or `null` to clear it. */
  location?: LocationInput | ExistingRecord | null | undefined;
  /**
   * Replacement vocabulary tags (at most 20, each a new tag or `{ uri }` of an existing one), or
   * `null` to clear `tags`. `[]` stores an empty list; only `null` removes the field.
   */
  tags?: readonly (VocabularyTagInput | ExistingRecord)[] | null | undefined;
  /** Languages as BCP-47 tags (up to three), or `null` to clear them. */
  langs?: readonly string[] | null | undefined;
  /**
   * Plain text or a {@link LeafletDocumentInput | Leaflet document} stored inline.
   * Pass `{ uri }` to pin an existing record by its current CID. Use `null` to clear the field.
   */
  description?: string | LeafletDocumentInput | ExistingRecord | null | undefined;
  /** A new summary (at most 3000 characters and 300 graphemes), or `null` to clear it. */
  shortDescription?: string | null | undefined;
  /**
   * Rich-text annotations of `shortDescription`, or `null` to clear them. Omitted when
   * `shortDescription` changes or is cleared: existing facets are cleared automatically.
   * Given without `shortDescription`, the facets point into the stored summary, so the update fails
   * with `InvalidSwap` if the summary changed during the uploads. An update can set facets though
   * {@link createAttachment} does not accept them.
   */
  shortDescriptionFacets?: attachment.Main["shortDescriptionFacets"] | null | undefined;
}

/**
 * The result of {@link updateAttachment}: the updated Attachment's URI and new CID, plus any
 * `subjects`, `location`, `description` (`{ uri }`) or `tags` set by the call.
 */
export interface UpdateAttachmentResult extends StrongRef {
  /** Present when the call set `subjects` to an array (`created: false` for each). */
  subjects?: readonly SupportingRecordRef[];
  /** Present when the call set `location` to a new or existing location. */
  location?: SupportingRecordRef;
  /** Present when the call set `description` to `{ uri }` (`created: false`). */
  description?: SupportingRecordRef;
  /** Present when the call set `tags` to an array. */
  tags?: readonly VocabularyTagEntryResult[];
}

/**
 * Updates an existing `org.hypercerts.context.attachment` record in the signed-in account's
 * repository (or an organization's with `{ repo: orgDid }`), preserving `createdAt` and any
 * untouched fields.
 *
 * @param context - SDK context from {@link createSDKContext}, with an authenticated client or, for
 *   `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and no
 *   client.
 * @param input - The Attachment target `{ uri, cid? }` and at least one field to update or clear
 *   (`null` clears an optional field; omitted fields stay as they are). Fails if the record
 *   changed since it was read.
 * @param options - Optional write options. Pass `{ repo: orgDid }` to update an Attachment in an
 *   organization's repository through the Certified Group Service.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns The Attachment's URI and new CID, plus `subjects`, `location`, `description` and `tags`
 *   when set by the call.
 *
 * @throws {@link InvalidInputError} Invalid input, no fields to update, a `TypedBlobRef` whose MIME
 *   type or size the field does not allow, invalid blob size (over 10 MB), a `{ blobCid }` that is
 *   not present in the stored Attachment's `content`, more than 100 `subjects` or `content`
 *   entries, more than 20 `tags`, duplicate new tag keys, more than 200 records in one write, a URI
 *   that is not an `org.hypercerts.context.attachment` record or belongs to another repository, or
 *   a resulting record that fails lexicon validation. Input, scalar, `{ blobCid }` and
 *   supporting-record checks run before `content` blob uploads; nothing is written.
 * @throws {@link RecordResolutionError} The Attachment, a referenced `{ uri }` record or a
 *   repository cannot be read, the SDK cannot check whether a new tag's key is free, or it cannot
 *   read the repository's latest commit (`reason: "not_found"`, `"invalid"`, or `"unavailable"`);
 *   or the stored Attachment is not a valid `org.hypercerts.context.attachment` record
 *   (`reason: "invalid"`). Nothing was written. If the read that failed is the one after an
 *   upload, the uploaded blobs are not rolled back.
 * @throws {@link RecordAlreadyExistsError} A new vocabulary tag's `<category>.<key>` is already
 *   taken. Nothing is uploaded or written.
 * @throws {@link ServiceAuthError} For organization writes through CGS, the signed-in account's PDS
 *   could not issue a service-auth token.
 * @throws {@link WriteRejectedError} The PDS or CGS rejected the write — including
 *   `code: "InvalidSwap"` when `attachment.cid` does not match or the Attachment (or repo, when
 *   also creating a new location or tags) changed concurrently, or a `{ blobCid }` that the first
 *   read found is no longer in the stored `content` on the read after the uploads. Nothing was
 *   written. Without a pinned `attachment.cid`, call again to read afresh; a stale
 *   `attachment.cid` fails again, so call again without it, or with the Attachment's current CID.
 *   With a `swapCommit` you passed, `InvalidSwap` also means the repository is no longer at it:
 *   calling again with it fails again, so pass a current one.
 * @throws {@link WriteOutcomeUnknownError} No usable answer came back. Check `attempted` before
 *   retrying.
 * @throws {@link WriteResultMismatchError} The PDS reported different URIs or CIDs than computed.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 *   64 bytes or, for a `did:key` signer, does not verify. Nothing was written; blobs uploaded earlier in
 *   the call stay uploaded.
 * @throws {@link Error} The client is not authenticated, or a blob upload failed.
 *
 * @remarks
 * The record's `createdVia` signature is replaced: see {@link CreateSDKContextOptions.signer}.
 *
 * `{ uri }` values in `subjects`, `description`, `location` and `tags` are strong references: each
 * record is read to pin its current CID. URL strings in `content` are stored as given and never
 * fetched. To keep existing uploaded files (images, PDFs, etc.) while editing `content`, pass
 * `{ blobCid }` for each blob to preserve alongside any new `Blob`/`File` uploads and URL strings.
 *
 * Sends a single `putRecord` + `swapRecord` when no new `location` or `tags` are created, or one
 * atomic `applyWrites` + `swapCommit` when creating them. Through CGS, a call that creates a new
 * `location` or `tags` is one `applyWrites` with no per-record check and no default `swapCommit`:
 * pass `swapCommit` ({@link WriteOptions}) to guard it.
 *
 * New `Blob`/`File` entries of `content` (and a new location's `{ blob }`) are uploaded before the
 * write and are not rolled back if it fails; see {@link uploadBlob}. A `TypedBlobRef` in `content`
 * or a nested media field reuses a blob that must already exist in the target repository, is
 * validated against the field's limits before the write, and skips the upload; reuse is
 * same-repository only, and a missing blob surfaces the underlying PDS/CGS write error. The Attachment is read first,
 * and read again when the call uploads blobs or has other records to read or create (a `{ uri }`
 * reference, a new location or tag); a call with none of those, for example one that only changes
 * the title, reads once. `attachment.cid` and every `{ blobCid }` are checked on every read. A
 * change that lands during the uploads therefore fails after the blobs are uploaded, with
 * `InvalidSwap`: when `attachment.cid` no longer matches, and also for a `{ blobCid }` that a later
 * read no longer finds in the stored `content`, with or without `attachment.cid`. (A `{ blobCid }`
 * that the first read does not find is an `InvalidInputError`, before any upload.) Without
 * `attachment.cid`, the fields you did not pass are taken from the last read, and the check on the
 * Attachment itself fails only if it changes after that read. When the call creates a location or
 * tags in the account's own repository, the one atomic write is also guarded by the repository's
 * latest commit, so any write to the repository since then fails it with `InvalidSwap`, even when
 * the Attachment is unchanged.
 *
 * @example
 * ```ts
 * import { updateAttachment } from "@hypercerts-org/sdk/context";
 *
 * // `context` comes from createSDKContext; `created` came from createAttachment; `newPhoto` is a File.
 * const updated = await updateAttachment(context, {
 *   attachment: { uri: created.uri, cid: created.cid },
 *   title: "Field survey, June 2026 (revised)",
 *   content: [
 *     { blobCid: existingPhotoCid }, // keeps existing uploaded blob
 *     newPhoto, // uploads a new blob
 *     "https://example.org/survey/2026-06",
 *   ],
 * });
 * ```
 */
export async function updateAttachment(
  context: SDKContext,
  input: UpdateAttachmentInput,
  options?: WriteOptions,
): Promise<UpdateAttachmentResult> {
  return runRecordPatch(context, ATTACHMENT_PATCH_SPEC, input, options, (build, parsed) => {
    const content = planContentPatch(
      build,
      { noun: "Attachment", uri: parsed.attachment.uri },
      parsed.content,
    );
    const subjectSlots = patch.planWhenSet(parsed.subjects, (subjects) =>
      subjects.map((subject, i) => toExistingSlot(build, `input.subjects[${i}]`, subject)),
    );
    const descriptionSlot = planNullableLongDescription(
      build,
      "input.description",
      parsed.description,
    );
    const locationSlot = patch.planPatchedSlot(
      build,
      "input.location",
      parsed.location,
      locationKind,
    );
    const tagSlots = patch.planPatchedSlots(build, "input.tags", parsed.tags, vocabularyTagKind);

    const slots = patch.collectSlots(subjectSlots, descriptionSlot, locationSlot, tagSlots);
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
      ) => {
        const scalars = patch.applyNullableFields(current, parsed, SCALAR_FIELDS);
        const { shortDescription, shortDescriptionFacets } = patch.resolveShortDescription(
          "updateAttachment",
          "Attachment",
          current,
          parsed,
        );

        return compact({
          ...scalars,
          title: parsed.title ?? current.title,
          subjects: patch.resolvePatchedSlots(
            parsed.subjects,
            current.subjects,
            subjectSlots,
            refOf,
            skipSlots,
          ),
          // The final build runs on the second read when there is one, and the preview on the first.
          content: content.resolve(current.content, uploadedContent, {
            skipBlobs: skipSlots,
            secondRead: rereads && !skipSlots,
          }),
          shortDescription,
          shortDescriptionFacets,
          description: patchedLongDescription(
            parsed.description,
            current.description,
            descriptionSlot,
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
          tags: patch.resolvePatchedSlots(parsed.tags, current.tags, tagSlots, refOf, skipSlots),
        }) as Omit<attachment.Main, "$type">;
      },
      toResult: (written, created, refOf) => ({
        ...written,
        ...compact({
          subjects: subjectSlots?.map((slot) => recordRef(slot, created, refOf)),
          location: locationSlot && recordRef(locationSlot, created, refOf),
          description: descriptionSlot && recordRef(descriptionSlot, created, refOf),
          tags: tagSlots?.map((tag) => resultOf<VocabularyTagEntryResult>(tag, created, refOf)),
        }),
      }),
    };
  });
}

const MAX_SUBJECTS = 100;
const SCALAR_FIELDS = ["contentType", "langs", "capturedAt"] as const;

const ATTACHMENT_PATCH_SPEC = createRecordPatchSpec({
  operation: "updateAttachment",
  schema: attachment.main,
  noun: "Attachment",
  targetField: "attachment",
  required: ["title"],
  fields: {
    title: optionalText,
    subjects: nullableUnknownArray(MAX_SUBJECTS),
    contentType: nullableText,
    content: contentPatchInput,
    shortDescription: nullableText,
    ...nullableRichTextFields,
    location: nullableUnknown,
    tags: nullableUnknownArray(MAX_TAGS),
    capturedAt: nullableText,
  },
});
