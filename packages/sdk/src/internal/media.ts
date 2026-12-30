import {
  type Cid,
  isTypedBlobRef,
  type l,
  parseCid,
  type TypedBlobRef,
  type UriString,
} from "@atproto/lex";
import * as defs from "@hypercerts-org/lexicon/org/hypercerts/defs";
import { InvalidInputError, ServiceAuthError } from "../errors.js";
import type { BuildContext } from "./build-context.js";
import { describeError, describeValue } from "./describe.js";
import { isBlob } from "./input.js";
import { isUploadMimeType } from "./upload-via.js";

/**
 * Which blob wrapper a lexicon field uses: `smallImage` (images only, 5 MB), `largeImage` (images
 * only, 10 MB) or `smallBlob` (any file, 10 MB).
 */
type BlobKind = "image" | "largeImage" | "blob";

/** A `Blob` or `File` to upload, or an existing {@link TypedBlobRef} to reuse. */
export type BlobInput = Blob | TypedBlobRef;

/**
 * A media value for a create or update input: a `Blob` or `File` to upload, an existing
 * {@link TypedBlobRef} to reuse without uploading, or a URL string to store as it is.
 */
export type MediaInputValue = Blob | TypedBlobRef | string;

/**
 * A patched media field ({@link MediaPatch}): a `Blob` to upload, a {@link TypedBlobRef} to reuse
 * in the target repository, a URL string to store, `null` to clear, or `undefined` to keep.
 */
export type MediaPatch = Blob | TypedBlobRef | string | null | undefined;

/**
 * How a media value is stored: as a URL, as a newly uploaded blob, or as a reused blob reference.
 * Throws InvalidInputError, naming `field`, for a value that is neither a `Blob`, a URL string nor
 * a valid {@link TypedBlobRef}; a wrapper object (for example a stored `smallImage`) is refused
 * with advice to pass its inner reference instead.
 */
export function mediaKind(
  build: BuildContext,
  field: string,
  value: unknown,
): "url" | "blob" | "ref" {
  if (typeof value === "string") return "url";
  if (isBlob(value)) return "blob";
  if (isTypedBlobRef(value)) return "ref";
  const wrapper = isBlobWrapper(value)
    ? " This looks like a lexicon wrapper or record; pass its inner TypedBlobRef (for example `activity.image.image`), not the wrapper object."
    : "";
  throw new InvalidInputError(
    `${build.operation}: ${field} must be a Blob or File to upload, a TypedBlobRef to reuse an existing blob in the target repository, or a URL string to store as it is, but received ${describeValue(value)}.${wrapper} Nothing was uploaded or written.`,
  );
}

// Whether `value` looks like one of the lexicon's blob wrapper objects, so the error can say what
// to pass instead. The wrapper is never accepted.
function isBlobWrapper(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    ("image" in record && isTypedBlobRef(record.image)) ||
    ("blob" in record && isTypedBlobRef(record.blob)) ||
    (typeof record.$type === "string" &&
      /^org\.hypercerts\.defs#(smallImage|largeImage|smallBlob)$/.test(record.$type))
  );
}

/** Whether `value` is a valid {@link TypedBlobRef} to reuse without uploading. */
export const isBlobRef = (value: unknown): value is TypedBlobRef => isTypedBlobRef(value);

/**
 * Turns a media input into the lexicon value for the field: a URL string becomes
 * `org.hypercerts.defs#uri` as it is, a `Blob` is uploaded and wrapped as `smallImage`,
 * `largeImage` or `smallBlob`, and a {@link TypedBlobRef} is wrapped the same way without calling
 * `uploadBlob`.
 *
 * Boundaries:
 * - Never fetches a URL, and does not validate it here; the record's lexicon does.
 * - Checks a blob's type and size against the lexicon's limits before uploading or reusing, so a
 *   file or reference the record would reject is never uploaded or written.
 * - A reused reference must point at a blob that already exists in the target repository. The SDK
 *   does not copy blobs between repositories or check existence; the write surfaces the PDS/CGS
 *   error when it is missing.
 *
 * Throws InvalidInputError for a file or reference the lexicon does not allow, and Error when the
 * upload fails.
 */
export async function mediaValue<TKind extends BlobKind>(
  build: BuildContext,
  field: string,
  value: MediaInputValue,
  kind: TKind,
): Promise<l.$Typed<defs.Uri> | l.$Typed<StoredBlob[TKind]>> {
  const how = mediaKind(build, field, value);
  if (how === "url") return defs.uri.build({ uri: value as string as UriString });
  assertWithinLimits(build, field, value as BlobInput, kind);
  if (how === "ref") return blobWrapper(kind, value as TypedBlobRef);
  const blob = await uploadField(build, field, value as Blob);
  return blobWrapper(kind, blob);
}

/**
 * Wraps a validated {@link TypedBlobRef} in the wrapper the target field's lexicon uses, without
 * uploading. Checks it against the field's limits first.
 *
 * Throws InvalidInputError, naming `field`, for a reference the lexicon does not allow.
 */
export function mediaRefValue<TKind extends BlobKind>(
  build: BuildContext,
  field: string,
  ref: TypedBlobRef,
  kind: TKind,
): l.$Typed<StoredBlob[TKind]> {
  assertWithinLimits(build, field, ref, kind);
  return blobWrapper(kind, ref);
}

function blobWrapper<TKind extends BlobKind>(
  kind: TKind,
  blob: TypedBlobRef,
): l.$Typed<StoredBlob[TKind]> {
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
 * the record. Check the file against the lexicon first, see `assertBlobAllowed`.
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
 * Checks a file or blob reference against a lexicon's rules before it is uploaded or written, so a
 * value the record would reject is never uploaded or stored.
 *
 * `validate` runs the lexicon's own schema on a blob reference built from the value's type and
 * size, with a well-formed CID standing in for the one the upload will return; that placeholder
 * must never be put in a record. `purpose` finishes the sentence "<field> cannot be ..." in the
 * error. A `Blob` with no type fails immediately with an InvalidInputError advising how to attach a
 * type, and so does one whose type `uploadBlob` would refuse, so that no file of a batch is
 * uploaded when another one cannot be. A {@link TypedBlobRef} is validated with its own reference,
 * which is then stored as it is.
 *
 * Throws InvalidInputError when a `Blob`'s type is empty or not an uploadable MIME type, when a
 * reference's MIME type is not uploadable, or when `validate` fails.
 */
export function assertBlobAllowed(
  build: BuildContext,
  field: string,
  value: BlobInput,
  purpose: string,
  validate: (ref: TypedBlobRef) => l.ValidationResult<unknown>,
): void {
  if (isBlob(value)) {
    assertFileAllowed(build, field, value, purpose, validate);
    return;
  }
  assertBlobRefAllowed(build, field, value, purpose, validate);
}

function assertFileAllowed(
  build: BuildContext,
  field: string,
  file: Blob,
  purpose: string,
  validate: (ref: TypedBlobRef) => l.ValidationResult<unknown>,
): void {
  if (file.type === "") {
    throw new InvalidInputError(
      `${build.operation}: ${field} has no MIME type and cannot be ${purpose}. Wrap it in a Blob or File with a type, for example \`new Blob([file], { type: "image/png" })\`. Nothing was written.`,
    );
  }
  if (!isUploadMimeType(file.type)) {
    throw new InvalidInputError(
      `${build.operation}: ${field} has the MIME type ${JSON.stringify(file.type)}, which cannot be uploaded: it must look like \`type/subtype\`, for example \`image/png\`. Nothing was uploaded or written.`,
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
    throw new InvalidInputError(
      `${build.operation}: ${field} cannot be ${purpose} (${file.type}, ${file.size} bytes): ${result.message}. Nothing was uploaded or written.`,
      { cause: result },
    );
  }
}

function assertBlobRefAllowed(
  build: BuildContext,
  field: string,
  ref: TypedBlobRef,
  purpose: string,
  validate: (ref: TypedBlobRef) => l.ValidationResult<unknown>,
): void {
  if (!isUploadMimeType(ref.mimeType)) {
    throw new InvalidInputError(
      `${build.operation}: ${field} holds a blob reference with the MIME type ${JSON.stringify(ref.mimeType)}, which is not a valid MIME type: it must look like \`type/subtype\`, for example \`image/png\`. Nothing was uploaded or written.`,
    );
  }
  const result = validate(ref);
  if (!result.success) {
    throw new InvalidInputError(
      `${build.operation}: ${field} cannot be ${purpose} (${ref.mimeType}, ${ref.size} bytes): ${result.message}. Pass a TypedBlobRef whose MIME type and size the field accepts. Nothing was uploaded or written.`,
      { cause: result },
    );
  }
}

type PlaceholderBlobRef = { $type: "blob"; ref: Cid; mimeType: string; size: number };

/**
 * Checks a file or blob reference against the limits of a blob `kind` before it is uploaded or
 * reused, as `mediaValue` does.
 *
 * Throws InvalidInputError, naming `field`, for a value the lexicon does not allow.
 */
export function assertWithinLimits(
  build: BuildContext,
  field: string,
  value: BlobInput,
  kind: BlobKind,
): void {
  const { schema, property, label } = WRAPPERS[kind];
  assertBlobAllowed(build, field, value, `stored as a ${label}`, (ref) =>
    schema.safeValidate({ [property]: ref }),
  );
}

/**
 * Checks one create-input media field before any upload starts: a URL is accepted as given, a
 * `Blob` or `TypedBlobRef` is checked against the target field's lexicon wrapper limits.
 */
export function assertMediaFieldWithinLimits(
  build: BuildContext,
  field: string,
  value: unknown,
  kind: BlobKind,
): void {
  if (mediaKind(build, field, value) === "url") return;
  assertWithinLimits(build, field, value as BlobInput, kind);
}

/** A field transform for `recordKind` that stores a URL, uploads a `Blob`, or wraps a `TypedBlobRef`, see `mediaValue`. */
export const mediaTransform = (kind: BlobKind) =>
  Object.assign(
    (build: BuildContext, field: string, value: MediaInputValue) =>
      mediaValue(build, field, value, kind),
    {
      validate: (build: BuildContext, field: string, value: unknown) =>
        assertMediaFieldWithinLimits(build, field, value, kind),
    },
  );

/**
 * Resolves a patched media field ({@link MediaPatch}):
 * `undefined` keeps `current`, `null` clears it, and during a pre-upload validation preview
 * (`skipBlobs: true`) a `Blob` or `TypedBlobRef` keeps `current` while a URL string is converted to
 * `defs.uri`. In the final build a URL string or new media value is `resolved`, which
 * `uploadPatchedMedia` has already turned into the stored wrapper.
 */
export function resolvePatchedMedia<T>(
  input: MediaPatch,
  current: T | undefined,
  resolved: T | undefined,
  skipBlobs: boolean,
): T | undefined {
  if (input === undefined) return current;
  if (input === null) return undefined;
  if (typeof input === "string") {
    return skipBlobs ? (defs.uri.build({ uri: input as UriString }) as unknown as T) : resolved;
  }
  return skipBlobs ? current : resolved;
}

export type MediaEntry = readonly [MediaPatch, BlobKind];

/**
 * Checks media limits for each patched media field offline, returning whether any field needs an
 * upload. A `TypedBlobRef` is validated here (against the target field's wrapper) but does not
 * need an upload; an invalid reference fails before any request or write.
 */
export function assertPatchedMediaLimits(
  build: BuildContext,
  entries: Readonly<Record<string, MediaEntry>>,
): boolean {
  let uploadsBlobs = false;
  for (const [name, [value, kind]] of Object.entries(entries)) {
    if (value === undefined || value === null || typeof value === "string") continue;
    const how = mediaKind(build, `input.${name}`, value);
    assertWithinLimits(build, `input.${name}`, value as BlobInput, kind);
    if (how === "blob") uploadsBlobs = true;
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
