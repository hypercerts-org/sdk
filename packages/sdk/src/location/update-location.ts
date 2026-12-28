import { l } from "@atproto/lex";
import * as location from "@hypercerts-org/lexicon/app/certified/location";
import type { SDKContext } from "../context.js";
import { InvalidInputError } from "../errors.js";
import type { BuildContext } from "../internal/build-context.js";
import { compact, isBlob, nullableText } from "../internal/input.js";
import { assertWithinLimits } from "../internal/media.js";
import { applyNullableFields } from "../internal/patch.js";
import type { RecordTarget } from "../internal/record-target.js";
import { createRecordPatchSpec, runRecordPatch } from "../internal/record-update.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import { isInputObject } from "../internal/slots.js";
import type { WriteOptions } from "../write-options.js";
import {
  type LocationValue,
  locationDataRules,
  locationFields,
  storedLocationValue,
} from "./create-location.js";

/**
 * The fields to change on an existing `app.certified.location` record.
 *
 * @remarks
 * Omitted (`undefined`) fields keep their existing values, `createdAt` and any extra fields on the
 * stored record included; `null` removes an optional field. The fields are those of
 * {@link LocationInput}, except that the location's data is `data` here: `location` names the record
 * to update, as in every other operation that changes one record.
 */
export interface UpdateLocationInput {
  /**
   * The location to update: `{ uri, cid? }`. Pass `{ uri: created.uri, cid: created.cid }`, for
   * example from {@link createLocation}. This is the record, not its data: that is `data`.
   */
  location: RecordTarget;
  /** The new version of the Location Protocol, for example `1.0`. At most 10 characters. Required on the record, so cannot be `null`. */
  lpVersion?: string | undefined;
  /** The new spatial reference system URI. At most 100 characters. Required on the record, so cannot be `null`. */
  srs?: string | undefined;
  /**
   * The new format of the data, for example `coordinate-decimal`, `geojson-point` or `country-code`
   * (at most 20 characters). Required on the record, so cannot be `null`.
   *
   * `country-code` and `geojson-point` are checked as in {@link createLocation}, against the data
   * the location will have: `data` when you pass it, otherwise the stored data. To change to a type
   * the stored data does not fit, pass `data` too.
   */
  locationType?: string | undefined;
  /**
   * The new location data, one of `{ string }` (stored in the record), `{ uri }` (a URL to external
   * data, never fetched) and `{ blob }` (a file, uploaded). See {@link LocationValue}. Replaces the
   * stored data. Required on the record, so cannot be `null`.
   */
  data?: LocationValue | undefined;
  /** A new human-readable name (at most 100 characters), or `null` to clear it. */
  name?: string | null | undefined;
  /** New context about the location (at most 500 characters), or `null` to clear it. */
  description?: string | null | undefined;
}

type StoredLocationValue = Awaited<ReturnType<typeof storedLocationValue>>;

const SCALAR_FIELDS = ["lpVersion", "srs", "locationType", "name", "description"] as const;

const LOCATION_PATCH_SPEC = createRecordPatchSpec({
  operation: "updateLocation",
  schema: location.main,
  noun: "location",
  targetField: "location",
  required: ["lpVersion", "srs", "locationType", "data"],
  fields: {
    lpVersion: l.optional(locationFields.lpVersion),
    srs: l.optional(locationFields.srs),
    locationType: l.optional(locationFields.locationType),
    data: l.optional(locationFields.location),
    name: nullableText,
    description: nullableText,
  },
  beforeParse: refuseDataAsTarget,
});

/**
 * Updates an existing location (`app.certified.location`) in the signed-in account's repository
 * (or an organization's with `{ repo: orgDid }`), preserving `createdAt` and any untouched fields.
 *
 * @param context - SDK context from {@link createSDKContext}, with an authenticated client or, for
 *   `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and no
 *   client.
 * @param input - The location target `{ uri, cid? }` and at least one field to update or clear
 *   (`null` clears an optional field; omitted fields stay as they are). Fails if the record
 *   changed since it was read.
 * @param options - Optional write options. Pass `{ repo: orgDid }` to update a location in an
 *   organization's repository through the Certified Group Service.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns The location's URI and new CID.
 *
 * @throws {@link InvalidInputError} Invalid input, no fields to update, location data in
 * `input.location`
 *   instead of `input.data`, a `locationType` and data that break the `country-code` or
 *   `geojson-point` rule (see {@link UpdateLocationInput.locationType}), a blob with a missing
 *   MIME type or over 10 MB, a `TypedBlobRef` the blob field does not allow, a URI that is not an
 *   `app.certified.location` record or belongs to
 *   another repository, or a resulting record that fails lexicon validation. Input and blob-limit
 *   checks run before the blob is uploaded; nothing is written.
 * @throws {@link RecordResolutionError} The location or a repository cannot be read, or the stored
 *   location is not a valid `app.certified.location` record (`reason: "not_found"`, `"invalid"`, or
 *   `"unavailable"`). Nothing was written. If the read that failed is the one after the upload, the
 *   uploaded blob is not rolled back.
 * @throws {@link ServiceAuthError} For organization writes through CGS, the signed-in account's PDS
 *   could not issue a service-auth token.
 * @throws {@link WriteRejectedError} The PDS or CGS rejected the write — including
 *   `code: "InvalidSwap"` when `location.cid` does not match, or the location changed concurrently
 *   (also while a `data: { blob }` was uploading). Nothing was written. Without a pinned
 *   `location.cid`, call again to read afresh; a stale `location.cid` fails again, so call again
 *   without it, or with the location's current CID. With a `swapCommit` you passed, `InvalidSwap`
 *   also means the repository is no longer at it: calling again with it fails again, so pass a
 *   current one.
 * @throws {@link WriteOutcomeUnknownError} No usable answer came back. Check `attempted` before
 *   retrying.
 * @throws {@link WriteResultMismatchError} The PDS reported a different URI or CID than computed.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 *   64 bytes or, for a `did:key` signer, does not verify. Nothing was written; a blob uploaded
 *   earlier in the call stays uploaded.
 * @throws {@link Error} The client is not authenticated, or the blob upload failed.
 *
 * @remarks
 * The record's `createdVia` signature is replaced: see {@link CreateSDKContextOptions.signer}.
 *
 * A location points at no other record, so there is nothing to read or pin: the call reads the
 * location, builds the new version from it and sends one `putRecord` guarded by `swapRecord`.
 * Records that point at the location (for example activities, attachments, features, collections,
 * measurements, evaluations, organizations) are not changed and are not checked: their strong
 * references keep the CID of the version they pinned, the one before this update. They are not re-pinned, so a reader that follows
 * one by its CID sees the old data, and one that follows the URI sees the new data.
 *
 * `data` replaces the stored data. `{ uri }` is stored as a URL and never fetched. `{ blob }` is
 * uploaded (any type, up to 10 MB) after the location is read and the input checked, before the
 * write, and is not rolled back if the write fails; see {@link uploadBlob}. A `TypedBlobRef` in
 * `{ blob }` reuses a blob that must already exist in the target repository, is validated against
 * the field's limits before the write, and skips the upload; same-repository reuse only, and a
 * missing blob surfaces the underlying PDS/CGS write error. The location is read
 * again after the upload, and `location.cid` is checked again, so a change that lands during the
 * upload fails after the blob is uploaded. Nothing is geocoded, and only `country-code` and an
 * inline `geojson-point` are checked, as in {@link createLocation}. The check runs only when the
 * call sets `locationType` or `data`: updating the name of a stored location that breaks a rule
 * does not fail.
 *
 * With OAuth, the session needs `update` permission on `app.certified.location`.
 *
 * @example
 * ```ts
 * import { updateLocation } from "@hypercerts-org/sdk/location";
 *
 * // `context` comes from createSDKContext; `created` came from createLocation.
 * const updated = await updateLocation(context, {
 *   location: { uri: created.uri, cid: created.cid }, // the record to update
 *   name: "Phobjikha valley (north)",
 *   description: null, // clears the description
 * });
 * ```
 *
 * @example The new data goes in `data`, not in `location`
 * ```ts
 * import { updateLocation } from "@hypercerts-org/sdk/location";
 *
 * // Wrong: `location` is the record to update, so this throws InvalidInputError.
 * await updateLocation(context, { location: { string: "90.17,27.47" } });
 *
 * // Right: the record in `location`, the new data in `data`.
 * await updateLocation(context, {
 *   location: { uri: created.uri },
 *   locationType: "coordinate-decimal",
 *   data: { string: "90.17,27.47" },
 * });
 * ```
 */
export async function updateLocation(
  context: SDKContext,
  input: UpdateLocationInput,
  options?: WriteOptions,
): Promise<StrongRef> {
  return runRecordPatch(context, LOCATION_PATCH_SPEC, input, options, (build, parsed) => {
    const data = parsed.data;
    const file = data !== undefined && "blob" in data ? data.blob : undefined;
    if (file !== undefined) assertWithinLimits(build, "input.data.blob", file, "blob");
    return {
      slots: [],
      media: {},
      extraBlobs: file !== undefined && isBlob(file),
      uploadExtra:
        data === undefined ? undefined : () => storedLocationValue(build, "input.data", data),
      buildRecord: (current, _media, storedData: StoredLocationValue | undefined) => {
        assertDataFitsType(build, parsed, current);
        return compact({
          ...applyNullableFields(current, parsed, SCALAR_FIELDS),
          // Before the upload (the check of the lexicon) the stored data stands in for the new.
          location: storedData ?? current.location,
        }) as Omit<location.Main, "$type">;
      },
      toResult: (written) => written,
    };
  });
}

// The rules between the type and the data, on the values the record would have. They run only when
// the call sets the type or the data, so a stored record that already breaks one can still be
// renamed.
function assertDataFitsType(
  build: BuildContext,
  parsed: { readonly locationType?: string | undefined; readonly data?: LocationValue | undefined },
  current: location.Main,
): void {
  if (parsed.locationType === undefined && parsed.data === undefined) return;
  const locationType = parsed.locationType ?? current.locationType;
  const inline =
    parsed.data === undefined ? storedInlineString(current.location) : inlineString(parsed.data);
  const broken = locationDataRules.find((rule) => !rule.check(locationType, inline));
  if (broken === undefined) return;
  throw new InvalidInputError(
    parsed.data === undefined
      ? `${build.operation}: input.locationType is ${JSON.stringify(locationType)}, but the location's stored data ${broken.message}. Pass input.data together with it, or keep the current locationType. Nothing was written.`
      : `${build.operation}: input.data ${broken.message}. Nothing was written.`,
  );
}

const inlineString = (value: LocationValue): string | undefined =>
  "string" in value ? value.string : undefined;

// The string a stored location holds in the record itself, if its data is not a URL or a file.
function storedInlineString(stored: location.Main["location"]): string | undefined {
  const { $type, string } = stored as { $type?: unknown; string?: unknown };
  return $type === location.string.$type && typeof string === "string" ? string : undefined;
}

// `location` is the record to update here, while it is the data in `createLocation`. A caller who
// carries the fields over would put the data there, and the target schema would only report an
// unknown field, so say what to do instead.
function refuseDataAsTarget(build: BuildContext, input: unknown): void {
  const target = isInputObject(input) ? (input as { location?: unknown }).location : undefined;
  if (!isInputObject(target)) return;
  const { uri } = target as { uri?: unknown };
  const isData =
    "string" in target || "blob" in target || (typeof uri === "string" && !uri.startsWith("at://"));
  if (!isData) return;
  throw new InvalidInputError(
    `${build.operation}: input.location is the location record to update, { uri, cid? }, but it holds location data. Keep the record's AT URI in input.location and pass the new data as input.data, for example { location: { uri: created.uri }, data: { string: "90.17,27.47" } }. Nothing was sent.`,
  );
}
