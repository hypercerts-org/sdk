import { type Cid, type l, parseCid, type TypedBlobRef, type UriString } from "@atproto/lex";
import * as defs from "@hypercerts-org/lexicon/org/hypercerts/defs";
import { ServiceAuthError } from "../errors.js";
import type { BuildContext } from "./build-context.js";
import { describeError } from "./describe.js";
import { isBlob } from "./input.js";
import { isUploadMimeType } from "./upload-via.js";

/**
 * Which blob wrapper a lexicon field uses: `smallImage` (images only, 5 MB), `largeImage` (images
 * only, 10 MB) or `smallBlob` (any file, 10 MB).
 */
type BlobKind = "image" | "largeImage" | "blob";

/** A patched media field: `Blob` to upload, URL string to store, `null` to clear, `undefined` to keep. */
export type MediaPatch = Blob | string | null | undefined;

/**
 * Turns a field that accepts a URL or a file into the lexicon value for it: a string becomes
 * `org.hypercerts.defs#uri` as it is, a `Blob` is uploaded and wrapped as `smallImage`,
 * `largeImage` or `smallBlob`.
 *
 * Boundaries:
 * - Never fetches a URL, and does not validate it here; the record's lexicon does.
 * - Checks a blob's type and size against the lexicon's limits before uploading, so a file the
 *   record would reject is never uploaded.
 *
 * Throws TypeError for a file the lexicon does not allow, and Error when the upload fails.
 */
export async function mediaValue<TKind extends BlobKind>(
  build: BuildContext,
  field: string,
  value: Blob | string,
  kind: TKind,
): Promise<l.$Typed<defs.Uri> | l.$Typed<StoredBlob[TKind]>> {
  if (typeof value === "string") return defs.uri.build({ uri: value as UriString });
  assertWithinLimits(build, field, value, kind);
  const blob = await uploadField(build, field, value);
  const { schema, property } = WRAPPERS[kind];
  return { $type: schema.$type, [property]: blob } as unknown as l.$Typed<StoredBlob[TKind]>;
}

// The lexicon object a blob is stored in, by kind.
type StoredBlob = { image: defs.SmallImage; largeImage: defs.LargeImage; blob: defs.SmallBlob };

// What each kind stores a blob reference in: the lexicon's wrapper object, the property of it that
// holds the reference, and what error messages call it.
const WRAPPERS = {
  image: { schema: defs.smallImage, property: "image", label: "small image" },
  largeImage: { schema: defs.largeImage, property: "image", label: "large image" },
  blob: { schema: defs.smallBlob, property: "blob", label: "blob" },
} as const;

/**
 * Uploads a file for a record field, wrapping a failure in an `Error` that names the operation and
 * the field (`could not upload <field>`) and keeps the original as `cause`.
 *
 * For fields that do not go through `mediaValue`, for example a blob stored directly in
 * the record. Check the file against the lexicon first, see `assertFileAllowed`.
 *
 * The same `Blob` object is uploaded once per call and gives every field the same blob reference.
 * Two objects with the same bytes are uploaded twice.
 */
export function uploadField(build: BuildContext, field: string, file: Blob): Promise<TypedBlobRef> {
  let upload = build.uploads.get(file);
  if (upload === undefined) {
    // A failed upload is reported under the field that asked first.
    upload = uploadNamingField(build, field, file);
    build.uploads.set(file, upload);
  }
  return upload;
}

async function uploadNamingField(
  build: BuildContext,
  field: string,
  file: Blob,
): Promise<TypedBlobRef> {
  try {
    return await build.target.uploadBlob(file);
  } catch (error) {
    if (error instanceof ServiceAuthError) throw error;
    // `uploadBlob` prefixes its messages with its own name, which would follow ours.
    const reason = describeError(error).replace(/^uploadBlob: /, "");
    throw new Error(`${build.operation}: could not upload ${field}: ${reason}`, { cause: error });
  }
}

/**
 * Checks a file against a lexicon's rules before it is uploaded, so a file the record would reject
 * is never uploaded.
 *
 * `validate` runs the lexicon's own schema on a blob reference built from the file's type
 * and size, with a well-formed CID standing in for the one the upload will return; that reference
 * must never be put in a record. `purpose` finishes the sentence "<field> cannot be ..." in the
 * error. A Blob with no type fails immediately with a TypeError advising how to attach a type, and
 * so does one whose type `uploadBlob` would refuse, so that no file of a batch is uploaded when
 * another one cannot be.
 *
 * Throws TypeError when `file.type` is empty or not an uploadable MIME type, or `validate` fails.
 */
export function assertFileAllowed(
  build: BuildContext,
  field: string,
  file: Blob,
  purpose: string,
  validate: (ref: PlaceholderBlobRef) => l.ValidationResult<unknown>,
): void {
  if (file.type === "") {
    throw new TypeError(
      `${build.operation}: ${field} has no MIME type and cannot be ${purpose}. Wrap it in a Blob or File with a type, for example \`new Blob([file], { type: "image/png" })\`. Nothing was written.`,
    );
  }
  if (!isUploadMimeType(file.type)) {
    throw new TypeError(
      `${build.operation}: ${field} has the MIME type ${JSON.stringify(file.type)}, which cannot be uploaded: it must look like \`type/subtype\`, for example \`image/png\`. Nothing was uploaded.`,
    );
  }
  const ref: PlaceholderBlobRef = {
    $type: "blob",
    ref: parseCid("bafkreibm6jg3ux5qumhcn2b3flc3tyu6dmlb4xa7u5bf44yegnrjhc4yeq", { flavor: "raw" }),
    mimeType: file.type,
    size: file.size,
  };
  const result = validate(ref);
  if (!result.success) {
    throw new TypeError(
      `${build.operation}: ${field} cannot be ${purpose} (${file.type}, ${file.size} bytes): ${result.message}. Nothing was uploaded.`,
      { cause: result },
    );
  }
}

type PlaceholderBlobRef = { $type: "blob"; ref: Cid; mimeType: string; size: number };

/**
 * Checks a file against the limits of a blob `kind` before it is uploaded, as `mediaValue` does.
 *
 * Throws TypeError, naming `field`, for a file the lexicon does not allow.
 */
export function assertWithinLimits(
  build: BuildContext,
  field: string,
  file: Blob,
  kind: BlobKind,
): void {
  const { schema, property, label } = WRAPPERS[kind];
  assertFileAllowed(build, field, file, `stored as a ${label}`, (ref) =>
    schema.safeValidate({ [property]: ref }),
  );
}

/** A field transform for `recordKind` that uploads a `Blob` or keeps a URL string, see `mediaValue`. */
export const mediaTransform =
  (kind: BlobKind) => (build: BuildContext, field: string, value: Blob | string) =>
    mediaValue(build, field, value, kind);

/**
 * Resolves a patched media field ({@link MediaPatch}):
 * `undefined` keeps `current`, `null` clears it, and during a pre-upload validation preview
 * (`skipBlobs: true`) a `Blob` keeps `current` while a URL string is converted to `defs.uri`.
 */
export function resolvePatchedMedia<T>(
  input: MediaPatch,
  current: T | undefined,
  resolved: T | undefined,
  skipBlobs: boolean,
): T | undefined {
  if (input === undefined) return current;
  if (input === null) return undefined;
  if (skipBlobs) {
    return isBlob(input) ? current : (defs.uri.build({ uri: input as UriString }) as unknown as T);
  }
  return resolved;
}

export type MediaEntry = readonly [MediaPatch, BlobKind];

/** Checks blob limits for each patched media field offline, returning whether any is a `Blob`. */
export function assertPatchedMediaLimits(
  build: BuildContext,
  entries: Readonly<Record<string, MediaEntry>>,
): boolean {
  let uploadsBlobs = false;
  for (const [name, [value, kind]] of Object.entries(entries)) {
    if (isBlob(value)) {
      assertWithinLimits(build, `input.${name}`, value, kind);
      uploadsBlobs = true;
    }
  }
  return uploadsBlobs;
}

/** Uploads/wraps every non-null patched media field in parallel. */
export async function uploadPatchedMedia<TEntries extends Readonly<Record<string, MediaEntry>>>(
  build: BuildContext,
  entries: TEntries,
): Promise<{ [K in keyof TEntries]: unknown }> {
  const pairs = await Promise.all(
    Object.entries(entries).map(async ([name, [value, kind]]) => [
      name,
      value === undefined || value === null
        ? undefined
        : await mediaValue(build, `input.${name}`, value, kind),
    ]),
  );
  return Object.fromEntries(pairs) as { [K in keyof TEntries]: unknown };
}
