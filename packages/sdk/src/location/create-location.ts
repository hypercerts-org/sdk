import { l, type TypedBlobRef } from "@atproto/lex";
import * as location from "@hypercerts-org/lexicon/app/certified/location";
import type { BuildContext } from "../internal/build-context.js";
import { type StandaloneCreator, standaloneCreatorOf } from "../internal/create-record.js";
import { blobOrRef, optionalText } from "../internal/input.js";
import { assertWithinLimits, type BlobInput, mediaValue } from "../internal/media.js";
import { type RecordKind, recordKind } from "../internal/record-kind.js";

/**
 * Where a location's data is: a URI to external data, the data itself as a string, or a file the
 * SDK uploads (or a `TypedBlobRef` of a blob already in the target repository that is reused
 * without uploading).
 *
 * @remarks
 * `{ uri }` here is a URI to external data (for example a GeoJSON file). It is unrelated to the
 * `{ uri }` that refers to an existing record when it stands in the place of a whole location.
 */
export type LocationValue = { uri: string } | { string: string } | { blob: Blob | TypedBlobRef };

/** The data of a new `app.certified.location` record. */
export interface LocationInput {
  /** The version of the Location Protocol, for example `1.0`. At most 10 characters. */
  lpVersion: string;
  /** The spatial reference system URI, for example `http://www.opengis.net/def/crs/OGC/1.3/CRS84`. At most 100 characters. */
  srs: string;
  /**
   * The format of the data, for example `coordinate-decimal`, `geojson-point` or `country-code`.
   * At most 20 characters. Values outside the lexicon's known set are accepted.
   *
   * Two types have their `location` checked: `country-code` needs `{ string }` with an uppercase
   * ISO 3166-1 alpha-2 code (`"BT"`), and `geojson-point` given as `{ string }` needs a GeoJSON
   * Point with `[longitude, latitude]` coordinates.
   */
  locationType: string;
  /** The location data. See {@link LocationValue}. */
  location: LocationValue;
  /** A human-readable name. At most 100 characters. */
  name?: string | undefined;
  /** Context about the location. At most 500 characters. */
  description?: string | undefined;
  /** An ISO 8601 date-time. Defaults to the time of the call. */
  createdAt?: string | undefined;
}

/** The input schema of a location's data: exactly one of `{ uri }`, `{ string }` and `{ blob }`. */
export const locationValue = l.custom<LocationValue>((value): value is LocationValue => {
  const entries = typeof value === "object" && value !== null ? Object.entries(value) : [];
  const [[key, data] = []] = entries;
  if (entries.length !== 1) return false;
  return key === "blob"
    ? blobOrRef.matches(data)
    : (key === "uri" || key === "string") && typeof data === "string";
}, "must be { uri: string } for external data, { string: string } for inline data, or { blob: Blob | TypedBlobRef } to upload a file or reuse an existing blob in the target repository");

/**
 * Turns a location's data into the value the record stores: `{ string }` inline, `{ uri }` as a URL
 * that is never fetched, `{ blob }` as an uploaded file.
 */
export const storedLocationValue = Object.assign(
  function storedLocationValue(build: BuildContext, field: string, value: LocationValue) {
    if ("string" in value) return Promise.resolve(location.string.build({ string: value.string }));
    return mediaValue(build, field, "uri" in value ? value.uri : value.blob, "blob");
  },
  {
    validate: (build: BuildContext, field: string, value: unknown) => {
      if (typeof value === "object" && value !== null && "blob" in value) {
        assertWithinLimits(build, field, (value as { blob: BlobInput }).blob, "blob");
      }
    },
  },
);

/**
 * A rule between `locationType` and the data. `inline` is the data when the record holds it as a
 * string, and `undefined` when it is a URL or a file, which the SDK does not read.
 */
export interface LocationDataRule {
  readonly check: (locationType: string, inline: string | undefined) => boolean;
  /** Completes "the location's data ...". */
  readonly message: string;
}

/**
 * The rules {@link createLocation} and {@link updateLocation} apply to a location's type and data,
 * on the values the record would have.
 */
export const locationDataRules: readonly LocationDataRule[] = [
  {
    check: (locationType, inline) =>
      locationType !== "country-code" || (inline !== undefined && isCountryCode(inline)),
    message:
      'must be { string } with an uppercase ISO 3166-1 alpha-2 code, such as { string: "BT" }, when locationType is "country-code"',
  },
  {
    check: (locationType, inline) =>
      locationType !== "geojson-point" || inline === undefined || isGeoJsonPoint(inline),
    message:
      'must be a GeoJSON Point with [longitude, latitude] coordinates, such as { string: \'{"type":"Point","coordinates":[90.17,27.47]}\' }, when locationType is "geojson-point"',
  },
];

/** The input schema of a location's fields, shared by `createLocation` and `updateLocation`. */
export const locationFields = {
  lpVersion: l.string(),
  srs: l.string(),
  locationType: l.string(),
  location: locationValue,
  name: optionalText,
  description: optionalText,
};

export const locationKind: RecordKind<LocationInput> = recordKind(
  location.main,
  locationFields,
  { location: storedLocationValue },
  {
    refinements: locationDataRules.map(({ check, message }) => ({
      check: (input: LocationInput) =>
        check(input.locationType, "string" in input.location ? input.location.string : undefined),
      message,
      path: "location",
    })),
  },
);

// The lexicon asks for uppercase ISO 3166-1 alpha-2. Only the form is checked, not that the code is
// assigned, so the SDK needs no country list.
function isCountryCode(value: string): boolean {
  return /^[A-Z]{2}$/.test(value);
}

// RFC 7946 Point: a position of longitude, latitude and an optional altitude. Range checks catch
// swapped coordinates only when the latitude ends up outside ±90.
function isGeoJsonPoint(value: string): boolean {
  let point: unknown;
  try {
    point = JSON.parse(value);
  } catch {
    return false;
  }
  if (typeof point !== "object" || point === null) return false;
  const { type, coordinates } = point as { type?: unknown; coordinates?: unknown };
  if (type !== "Point" || !Array.isArray(coordinates)) return false;
  const [longitude, latitude, ...rest] = coordinates as unknown[];
  return (
    rest.length <= 1 &&
    rest.every(Number.isFinite) &&
    Number.isFinite(longitude) &&
    Number.isFinite(latitude) &&
    Math.abs(longitude as number) <= 180 &&
    Math.abs(latitude as number) <= 90
  );
}

/**
 * Creates a location record (`app.certified.location`) in the authenticated account's repo.
 *
 * @remarks
 * The record key is a new TID chosen by the SDK, or `options.rkey` when supplied (the lexicon key
 * rule is `tid`, so a supplied key must be a valid TID; an invalid key throws `InvalidInputError`
 * before any request, and a taken key throws `RecordAlreadyExistsError` without overwriting the
 * existing record), and `createdAt` defaults to the time of the call. `location` says where the
 * data is: `{ string }` stores it in the record, `{ uri }` points at external data that is stored
 * as a URL and never fetched, and `{ blob }` uploads a file (any type, up to 10 MB) before the
 * record is written. Blobs are uploaded before the write and are not rolled back if it fails; see
 * {@link uploadBlob}. A `TypedBlobRef` in `{ blob }` reuses a blob that must already exist in the
 * target repository, is validated against the field's limits first, and skips the upload;
 * same-repository reuse only, with no cross-repository fetch or copy.
 *
 * The data is stored as you give it and nothing is geocoded. Only two types are checked:
 * `country-code` must be `{ string }` with an uppercase ISO 3166-1 alpha-2 code, as the lexicon
 * asks (only the form is checked, not that the code is assigned), and an inline `geojson-point`
 * must be a GeoJSON Point whose longitude and latitude are in range. Coordinates are longitude
 * first; swapped ones are caught only when the latitude falls outside ±90. A `{ uri }` or
 * `{ blob }` geojson-point is not read. A `locationType` outside the lexicon's known values is
 * accepted. Nothing is looked up or
 * deduplicated either: calling this twice creates two records. To use a location that already
 * exists, pass its URI in `locations` of {@link createActivity} instead.
 *
 * @param context - The shared context from {@link createSDKContext}. Its client must be
 * authenticated.
 * @param input - The location's data. See {@link LocationInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the Certified Group Service instead of the account's own repository; see {@link WriteOptions}. Needs `cgs` on the context.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 *   `{ rkey }`: the record key of the new record; must be a valid TID (`tid` rule). Omitted, a fresh TID is generated. See {@link CreateOptions}.
 * @returns The new record's URI and CID.
 * @throws {@link InvalidInputError} If `input` has an unknown field, an invalid `rkey`, a
 * `location` that is not exactly one of `{ uri }`, `{ string }` and `{ blob }`, a `{ blob }` whose
 * `TypedBlobRef` the field does not allow, a `location` that does not match a `country-code` or
 * `geojson-point` `locationType` (see remarks), or a value the lexicon does not allow, for example
 * a `srs` that is not a URI. Nothing was written. Blobs may already have been uploaded when a
 * lexicon rule rejects the record.
 * @throws {@link RecordAlreadyExistsError} If the supplied `rkey` is already taken. A confirmed
 * refusal writes nothing and leaves the existing record unchanged; an identical keyed retry on your
 * own repository (same content/CID) is a no-op returning the existing record instead. After an
 * uncertain CGS answer, this error can be raised after records were written: check `attempted`.
 * @throws {@link ServiceAuthError} For organization writes through CGS (`{ repo }`), if the
 * account's PDS refuses or fails to issue a service-auth token. The request that needed the token
 * was not sent; blobs uploaded earlier in the call stay uploaded.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 * 64 bytes or, for a `did:key` signer, does not verify. Other keys get only the length check.
 * @throws {@link Error} If the client is not authenticated, or the blob upload fails.
 * @throws {@link WriteRejectedError} If the PDS rejected the write (HTTP 4xx).
 * @throws {@link WriteOutcomeUnknownError} If the PDS gave no usable answer. Without `rkey`, not safe
 * to call again: a retry can duplicate records under new keys. With a supplied `rkey`, calling again
 * is safe while the record at that key exists: it either creates the record or fails with
 * {@link RecordAlreadyExistsError}; check that URI and compare its CID with `attempted` before
 * relying on it.
 * @throws {@link WriteResultMismatchError} If the PDS reported a different URI or CID than the SDK
 * computed.
 *
 * @example
 * ```ts
 * import { createLocation } from "@hypercerts-org/sdk/location";
 *
 * // `context` comes from createSDKContext.
 * const location = await createLocation(context, {
 *   lpVersion: "1.0",
 *   srs: "http://www.opengis.net/def/crs/OGC/1.3/CRS84",
 *   locationType: "geojson-point",
 *   location: { string: '{"type":"Point","coordinates":[90.17,27.47]}' }, // [longitude, latitude]
 *   name: "Phobjikha valley",
 * });
 * console.log(location.uri, location.cid);
 * ```
 *
 * @example A country
 * ```ts
 * import { createLocation } from "@hypercerts-org/sdk/location";
 *
 * await createLocation(context, {
 *   lpVersion: "1.0",
 *   srs: "http://www.opengis.net/def/crs/OGC/1.3/CRS84", // required, but means nothing here
 *   locationType: "country-code",
 *   location: { string: "BT" }, // not "bt", "BTN" or "Bhutan", which throw
 * });
 * ```
 *
 * @example Pointing at external data is not the same as reusing a record
 * ```ts
 * import { createLocation } from "@hypercerts-org/sdk/location";
 *
 * // `{ uri }` here is the address of a GeoJSON file, stored as a URL. It is not the AT URI of an
 * // existing location record, which `createLocation` does not accept.
 * await createLocation(context, {
 *   lpVersion: "1.0",
 *   srs: "http://www.opengis.net/def/crs/OGC/1.3/CRS84",
 *   locationType: "geojson",
 *   location: { uri: "https://example.org/valley.geojson" },
 * });
 * ```
 */
export const createLocation: StandaloneCreator<LocationInput> = standaloneCreatorOf(
  "createLocation",
  locationKind,
);
