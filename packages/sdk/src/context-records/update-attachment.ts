import { l, type UriString } from "@atproto/lex";
import * as attachment from "@hypercerts-org/lexicon/org/hypercerts/context/attachment";
import * as defs from "@hypercerts-org/lexicon/org/hypercerts/defs";
import type { SDKContext } from "../context.js";
import {
  cidString,
  compact,
  isBlob,
  nullableRichTextFields,
  nullableText,
  nullableUnknown,
  nullableUnknownArray,
  optionalText,
  strictObject,
} from "../internal/input.js";
import {
  type LeafletDocument,
  patchedLongDescription,
  planNullableLongDescription,
} from "../internal/long-description.js";
import { assertWithinLimits, mediaValue } from "../internal/media.js";
import * as patch from "../internal/patch.js";
import {
  createRecordPatchSpec,
  type RecordTarget,
  resolveShortDescription,
  runRecordPatch,
} from "../internal/record-update.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import {
  type ExistingRecord,
  isInputObject,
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

/**
 * Keeps an already-uploaded `org.hypercerts.defs#smallBlob` entry from the stored Attachment's
 * `content` by its blob CID, avoiding re-uploading existing files during {@link updateAttachment}.
 */
export interface KeptAttachmentBlob {
  /** The CID string of a `smallBlob` already present in the stored Attachment's `content`. */
  blobCid: string;
}

/**
 * One entry in {@link UpdateAttachmentInput.content}: a new `Blob`/`File` to upload (up to 10 MB),
 * a URL string stored as `org.hypercerts.defs#uri`, or `{ blobCid }` referencing an existing
 * uploaded blob already stored in the Attachment's `content`.
 */
export type UpdateAttachmentContentItem = Blob | string | KeptAttachmentBlob;

/**
 * The fields to change on an existing `org.hypercerts.context.attachment` record.
 *
 * @remarks
 * Omitted (`undefined`) fields keep their existing values (including `subjects`, `contentType`,
 * `content`, `createdAt`, non-plain `description`, and any extra fields on the stored record);
 * `null` removes an optional field.
 * Existing `signatures` are removed: each covers the exact content it signed, so none is valid
 * for the new version, and the SDK does not sign records.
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
   * to upload (up to 10 MB), a URL string, or `{ blobCid }` to preserve an existing blob already
   * stored in the Attachment. Pass `null` to clear `content`. `[]` stores an empty list; only `null` removes the field.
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
   * A new long description (plain text, a {@link LeafletDocument}, or `{ uri }` of an existing
   * record of any type), or `null` to clear it.
   */
  description?: string | LeafletDocument | ExistingRecord | null | undefined;
  /** A new summary (at most 3000 characters and 300 graphemes), or `null` to clear it. */
  shortDescription?: string | null | undefined;
  /**
   * Rich-text annotations of `shortDescription`, or `null` to clear them. Omitted when
   * `shortDescription` changes or is cleared: existing facets are cleared automatically.
   * Given without `shortDescription`, the facets point into the stored summary, so the update fails
   * with `InvalidSwap` if the summary changed during the uploads.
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
 * untouched fields. Existing `signatures` are removed.
 *
 * @param context - SDK context from {@link createSDKContext}, with an authenticated client or, for
 *   `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and no
 *   client.
 * @param input - The Attachment target `{ uri, cid? }` and at least one field to update or clear
 *   (`null` clears an optional field; omitted fields stay as they are).
 * @param options - Optional write options. Pass `{ repo: orgDid }` to update an Attachment in an
 *   organization's repository through the Certified Group Service.
 * @returns The Attachment's URI and new CID, plus `subjects`, `location`, `description` and `tags`
 *   when set by the call.
 *
 * @throws {@link TypeError} Invalid input, no fields to update, invalid blob size (over 10 MB),
 *   a `{ blobCid }` that is not present in the stored Attachment's `content`, more than 100
 *   `subjects` or `content` entries, more than 20 `tags`, duplicate new tag keys, more than 200
 *   records in one write, a URI that is not an `org.hypercerts.context.attachment` record or
 *   belongs to another repository, or a resulting record that fails lexicon validation. Input,
 *   scalar, `{ blobCid }` and supporting-record checks run before `content` blob uploads; nothing
 *   is written. A `{ blobCid }` that disappears from the stored Attachment while `content` is
 *   uploading is found after the uploads, which are not rolled back.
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
 *   also creating a new location or tags) changed concurrently. Nothing was written. Without a
 *   pinned `attachment.cid`, call again to read afresh; a stale `attachment.cid` fails again, so
 *   call again without it, or with the Attachment's current CID.
 * @throws {@link WriteOutcomeUnknownError} No usable answer came back. Check `attempted` before
 *   retrying.
 * @throws {@link WriteResultMismatchError} The PDS reported different URIs or CIDs than computed.
 * @throws {@link PartialWriteError} For organization writes through CGS creating a new location or
 *   tags, a later request failed after at least one record landed. Nothing is rolled back.
 * @throws {@link Error} The client is not authenticated, or a blob upload failed.
 *
 * @remarks
 * `{ uri }` values in `subjects`, `description`, `location` and `tags` are strong references: each
 * record is read to pin its current CID. URL strings in `content` are stored as given and never
 * fetched. To keep existing uploaded files (images, PDFs, etc.) while editing `content`, pass
 * `{ blobCid }` for each blob to preserve alongside any new `Blob`/`File` uploads and URL strings.
 *
 * Sends a single `putRecord` + `swapRecord` when no new `location` or `tags` are created, or one
 * atomic `applyWrites` + `swapCommit` when creating them (on CGS, writes go one record per request
 * without `swapCommit` and without reading the latest commit, with `swapRecord` on the Attachment
 * update and {@link PartialWriteError} on mid-batch failure).
 *
 * New `Blob`/`File` entries of `content` (and a new location's `{ blob }`) are uploaded before the
 * write and are not rolled back if it fails; see {@link uploadBlob}. The Attachment is read before
 * the uploads and again before the write, and every `{ blobCid }` is checked on both reads. With
 * `attachment.cid`, both reads must still have that CID. A change that lands during the uploads
 * therefore fails after the blobs are uploaded: with `InvalidSwap` when `attachment.cid` no longer
 * matches, and with `TypeError` for a `{ blobCid }` that the second read no longer finds in the
 * stored `content`. Without `attachment.cid`, the fields you did not pass are taken from the second
 * read, and the write fails only if the Attachment changes after that read.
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
    const contentItems = parsed.content ?? undefined;
    let hasContentBlobs = false;
    if (contentItems !== undefined) {
      for (const [i, item] of contentItems.entries()) {
        if (isBlob(item)) {
          assertWithinLimits(build, `input.content[${i}]`, item, "blob");
          hasContentBlobs = true;
        }
      }
    }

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

    return {
      slots: patch.collectSlots(subjectSlots, descriptionSlot, locationSlot, tagSlots),
      media: {},
      extraBlobs: hasContentBlobs,
      uploadExtra: hasContentBlobs
        ? async () => {
            const uploaded = new Map<number, l.$Typed<defs.SmallBlob>>();
            if (contentItems === undefined) return uploaded;
            await Promise.all(
              contentItems.map(async (item, i) => {
                if (!isBlob(item)) return;
                const ref = await mediaValue(build, `input.content[${i}]`, item, "blob");
                uploaded.set(i, ref as l.$Typed<defs.SmallBlob>);
              }),
            );
            return uploaded;
          }
        : undefined,
      buildRecord: (
        current,
        _media,
        uploadedContent: ReadonlyMap<number, l.$Typed<defs.SmallBlob>> | undefined,
        refOf,
        skipSlots,
      ) => {
        const scalars = patch.applyNullableFields(current, parsed, SCALAR_FIELDS);
        const { shortDescription, shortDescriptionFacets } = resolveShortDescription(
          "updateAttachment",
          "Attachment",
          current,
          parsed,
        );
        const content = buildPatchedContent(
          current.content,
          parsed.content,
          uploadedContent,
          skipSlots,
          build.uploads.size > 0,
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
          content,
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

type StoredContentEntry = NonNullable<attachment.Main["content"]>[number];

function buildPatchedContent(
  current: attachment.Main["content"] | undefined,
  incoming: readonly UpdateAttachmentContentItem[] | null | undefined,
  uploaded: ReadonlyMap<number, l.$Typed<defs.SmallBlob>> | undefined,
  skipBlobs: boolean,
  afterUploads: boolean,
): StoredContentEntry[] | undefined {
  if (incoming === undefined) return current;
  if (incoming === null) return undefined;

  const resolution: ContentResolution = {
    storedBlobs: indexStoredBlobs(current),
    uploaded,
    skipBlobs,
    afterUploads,
  };
  const out: StoredContentEntry[] = [];
  // Input order is the order of the stored `content`.
  for (const [i, item] of incoming.entries()) {
    const entry = resolveContentItem(item, i, resolution);
    if (entry !== undefined) out.push(entry);
  }
  return out;
}

// The stored blob entries by CID. When two entries hold the same CID, the first one wins.
function indexStoredBlobs(
  current: attachment.Main["content"] | undefined,
): Map<string, StoredContentEntry> {
  const byCid = new Map<string, StoredContentEntry>();
  for (const entry of current ?? []) {
    if (entry.$type !== defs.smallBlob.$type || !("blob" in entry)) continue;
    const cid = "ref" in entry.blob ? entry.blob.ref.toString() : entry.blob.cid;
    if (!byCid.has(cid)) byCid.set(cid, entry);
  }
  return byCid;
}

interface ContentResolution {
  readonly storedBlobs: ReadonlyMap<string, StoredContentEntry>;
  readonly uploaded: ReadonlyMap<number, l.$Typed<defs.SmallBlob>> | undefined;
  /** The pre-upload preview: a Blob has not been uploaded yet, so it has no entry. */
  readonly skipBlobs: boolean;
  /** Whether blobs were already uploaded, for the message of a failure. */
  readonly afterUploads: boolean;
}

// The stored entry for item `i` of the new `content`: a URL, the blob uploaded for a Blob (none
// while previewing), or the stored blob a `{ blobCid }` keeps.
function resolveContentItem(
  item: UpdateAttachmentContentItem,
  i: number,
  { storedBlobs, uploaded, skipBlobs, afterUploads }: ContentResolution,
): StoredContentEntry | undefined {
  if (typeof item === "string") return defs.uri.build({ uri: item as UriString });
  if (isBlob(item)) return skipBlobs ? undefined : uploaded?.get(i);
  const kept = storedBlobs.get(item.blobCid);
  if (kept === undefined) {
    throw new TypeError(
      `updateAttachment: input.content[${i}].blobCid (${item.blobCid}) is not present in the stored Attachment's content. Pass a new Blob to upload or omit it. Nothing was written${afterUploads ? " (blobs uploaded earlier in this call are not rolled back)" : ""}.`,
    );
  }
  return kept;
}

const MAX_SUBJECTS = 100;
const MAX_CONTENT = 100;
const MAX_TAGS = 20;
const SCALAR_FIELDS = ["contentType", "langs", "capturedAt"] as const;

const keptBlobSchema = strictObject({ blobCid: cidString });

const isKeptBlob = (value: unknown): value is KeptAttachmentBlob =>
  isInputObject(value) && keptBlobSchema.safeValidate(value).success;

const contentItemSchema = l.custom<UpdateAttachmentContentItem>(
  (value): value is UpdateAttachmentContentItem =>
    typeof value === "string" || isBlob(value) || isKeptBlob(value),
  "must be a Blob or File to upload, a URL string, or { blobCid } of an existing blob in the attachment",
);

const ATTACHMENT_PATCH_SPEC = createRecordPatchSpec({
  operation: "updateAttachment",
  schema: attachment.main,
  noun: "Attachment",
  targetField: "attachment",
  fields: {
    title: optionalText,
    subjects: nullableUnknownArray(MAX_SUBJECTS),
    contentType: nullableText,
    content: l.optional(l.nullable(l.array(contentItemSchema, { maxLength: MAX_CONTENT }))),
    shortDescription: nullableText,
    ...nullableRichTextFields,
    location: nullableUnknown,
    tags: nullableUnknownArray(MAX_TAGS),
    capturedAt: nullableText,
  },
});
