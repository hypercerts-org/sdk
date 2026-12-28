import { isTypedBlobRef, l, type TypedBlobRef, type UriString } from "@atproto/lex";
import * as defs from "@hypercerts-org/lexicon/org/hypercerts/defs";
import { InvalidInputError, WriteRejectedError } from "../errors.js";
import { type BuildContext, nothingWritten } from "../internal/build-context.js";
import { cidString, isBlob, strictObject } from "../internal/input.js";
import { assertWithinLimits, mediaRefValue, mediaValue } from "../internal/media.js";
import { isInputObject } from "../internal/slots.js";

// What the context records that update a `content` array (attachment and evaluation) have in
// common: files to upload, URLs, and blobs the stored record already holds.

/**
 * Keeps a file already stored in a record's `content` (an `org.hypercerts.defs#smallBlob` entry),
 * by its blob CID, so an update does not upload it again.
 */
export interface KeptContentBlob {
  /** The CID string of a `smallBlob` already present in the stored record's `content`. */
  blobCid: string;
}

/**
 * One entry in the replacement `content` of an update: a new `Blob`/`File` to upload (up to 10 MB),
 * a `TypedBlobRef` to reuse a blob already in the target repository without uploading (pass the
 * inner ref), a URL string stored as `org.hypercerts.defs#uri`, or `{ blobCid }` referencing a blob
 * already stored in the record's `content`.
 */
export type UpdateContentItem = Blob | TypedBlobRef | string | KeptContentBlob;

/** The lexicon's `maxLength` for `content` on an Attachment and an Evaluation. */
const MAX_CONTENT = 100;

type StoredContentEntry = l.$Typed<defs.Uri> | l.$Typed<defs.SmallBlob> | l.Unknown$TypedObject;

/** The files the call uploaded, by the position of their entry in the new `content`. */
export type UploadedContent = ReadonlyMap<number, l.$Typed<defs.SmallBlob>>;

const keptBlobSchema = strictObject({ blobCid: cidString });

const isKeptBlob = (value: unknown): value is KeptContentBlob =>
  isInputObject(value) && keptBlobSchema.safeValidate(value).success;

const contentItemSchema = l.custom<UpdateContentItem>(
  (value): value is UpdateContentItem =>
    typeof value === "string" || isBlob(value) || isTypedBlobRef(value) || isKeptBlob(value),
  "must be a Blob or File to upload, a TypedBlobRef to reuse an existing blob in the target repository (pass the inner reference, not a wrapper or record), a URL string, or { blobCid } of an existing blob in the record",
);

/** Input schema of an optional, clearable replacement `content` (at most 100 entries). */
export const contentPatchInput = l.optional(
  l.nullable(l.array(contentItemSchema, { maxLength: MAX_CONTENT })),
);

/** What {@link planContentPatch} decides before any request, and how it builds the stored `content`. */
export interface ContentPatch {
  /** Whether the new `content` has a file to upload. */
  readonly uploadsBlobs: boolean;
  /** Uploads those files; `undefined` when there are none. */
  readonly upload: (() => Promise<UploadedContent>) | undefined;
  /**
   * The `content` to store: `current` when the update leaves `content` out, nothing when it clears
   * it, else the new list in input order. `skipBlobs` is the preview before the uploads, where a
   * file has no entry yet. `secondRead` says that `current` comes from the read after the
   * uploads, which a `{ blobCid }` was already found in on the first.
   */
  readonly resolve: (
    current: StoredContentEntry[] | undefined,
    uploaded: UploadedContent | undefined,
    read: { readonly skipBlobs: boolean; readonly secondRead: boolean },
  ) => StoredContentEntry[] | undefined;
}

/**
 * Plans the `content` of an update without sending a request: checks every file against the
 * lexicon's limits, so one it would reject is never uploaded, and says what has to be uploaded.
 * `target` names the record in messages: `noun` its kind (for example `Attachment`) and `uri` its
 * URI.
 *
 * Throws InvalidInputError, naming `input.content[i]`, for a file the lexicon does not allow.
 */
export function planContentPatch(
  build: BuildContext,
  target: { readonly noun: string; readonly uri: string },
  incoming: readonly UpdateContentItem[] | null | undefined,
): ContentPatch {
  const items = incoming ?? undefined;
  let uploadsBlobs = false;
  for (const [i, item] of (items ?? []).entries()) {
    if (typeof item === "string" || isKeptBlob(item)) continue;
    assertWithinLimits(build, `input.content[${i}]`, item, "blob");
    if (isBlob(item)) uploadsBlobs = true;
  }
  return {
    uploadsBlobs,
    upload: uploadsBlobs ? () => uploadContent(build, items ?? []) : undefined,
    resolve: (current, uploaded, read) =>
      patchedContent(build, target, current, { incoming, uploaded, ...read }),
  };
}

async function uploadContent(
  build: BuildContext,
  items: readonly UpdateContentItem[],
): Promise<UploadedContent> {
  const uploaded = new Map<number, l.$Typed<defs.SmallBlob>>();
  await Promise.all(
    items.map(async (item, i) => {
      if (!isBlob(item)) return;
      const ref = await mediaValue(build, `input.content[${i}]`, item, "blob");
      uploaded.set(i, ref as l.$Typed<defs.SmallBlob>);
    }),
  );
  return uploaded;
}

interface ContentInput {
  readonly incoming: readonly UpdateContentItem[] | null | undefined;
  readonly uploaded: UploadedContent | undefined;
  readonly skipBlobs: boolean;
  readonly secondRead: boolean;
}

interface ContentResolution extends ContentInput {
  readonly build: BuildContext;
  readonly noun: string;
  readonly uri: string;
  readonly storedBlobs: ReadonlyMap<string, StoredContentEntry>;
}

function patchedContent(
  build: BuildContext,
  { noun, uri }: { readonly noun: string; readonly uri: string },
  current: StoredContentEntry[] | undefined,
  resolution: ContentInput,
): StoredContentEntry[] | undefined {
  const { incoming } = resolution;
  if (incoming === undefined) return current;
  if (incoming === null) return undefined;

  const context: ContentResolution = {
    ...resolution,
    build,
    noun,
    uri,
    storedBlobs: indexStoredBlobs(current),
  };
  const out: StoredContentEntry[] = [];
  // Input order is the order of the stored `content`.
  for (const [i, item] of incoming.entries()) {
    const entry = resolveContentItem(item, i, context);
    if (entry !== undefined) out.push(entry);
  }
  return out;
}

// The stored blob entries by CID. When two entries hold the same CID, the first one wins.
function indexStoredBlobs(
  current: StoredContentEntry[] | undefined,
): Map<string, StoredContentEntry> {
  const byCid = new Map<string, StoredContentEntry>();
  for (const entry of current ?? []) {
    if (entry.$type !== defs.smallBlob.$type || !("blob" in entry)) continue;
    const cid = "ref" in entry.blob ? entry.blob.ref.toString() : entry.blob.cid;
    if (!byCid.has(cid)) byCid.set(cid, entry);
  }
  return byCid;
}

// The stored entry for item `i` of the new `content`: a URL, the blob uploaded for a Blob (none
// while previewing), or the stored blob a `{ blobCid }` keeps.
function resolveContentItem(
  item: UpdateContentItem,
  i: number,
  context: ContentResolution,
): StoredContentEntry | undefined {
  if (typeof item === "string") return defs.uri.build({ uri: item as UriString });
  if (isBlob(item)) return context.skipBlobs ? undefined : context.uploaded?.get(i);
  if (isTypedBlobRef(item)) {
    return mediaRefValue(context.build, `input.content[${i}]`, item, "blob");
  }
  if (!isKeptBlob(item)) {
    throw new InvalidInputError(
      `${context.build.operation}: input.content[${i}] is not a Blob, TypedBlobRef, URL string or { blobCid }. Nothing was written.`,
    );
  }
  const kept = context.storedBlobs.get(item.blobCid);
  if (kept === undefined) throw missingKeptBlob(`input.content[${i}]`, item.blobCid, context);
  return kept;
}

// A `{ blobCid }` the first read does not hold is the caller's mistake (`InvalidInputError`). One
// the first read held and the second does not is a change made by someone else during the call, the
// conflict a pinned `cid` reports as `InvalidSwap`, so a caller that reads again on it also catches
// this.
function missingKeptBlob(
  field: string,
  blobCid: string,
  { build, noun, uri, secondRead }: ContentResolution,
): InvalidInputError | WriteRejectedError {
  if (!secondRead) {
    return new InvalidInputError(
      `${build.operation}: ${field}.blobCid (${blobCid}) is not present in the stored ${noun}'s content. Pass a new Blob to upload or omit it. Nothing was written.`,
    );
  }
  return new WriteRejectedError(
    `${build.operation}: ${field}.blobCid (${blobCid}) is no longer in the content of the ${noun} ${uri}, which changed while this call was running, so ${nothingWritten(build.uploads.size > 0)}. The SDK neither retries nor merges. Read the ${noun} afresh and call again.`,
    [],
    { status: 400, code: "InvalidSwap" },
  );
}
