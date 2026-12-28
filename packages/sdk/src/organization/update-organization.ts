import { l } from "@atproto/lex";
import * as organization from "@hypercerts-org/lexicon/app/certified/actor/organization";
import type { SDKContext } from "../context.js";
import {
  compact,
  nullableMedia,
  nullableStringList,
  nullableText,
  strictObject,
} from "../internal/input.js";
import {
  type LeafletDocument,
  patchedLongDescription,
  planNullableLongDescription,
} from "../internal/long-description.js";
import { type MediaPatch, resolvePatchedMedia } from "../internal/media.js";
import * as patch from "../internal/patch.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import { runSingletonPatch, singletonTargetSchema } from "../internal/singleton.js";
import { type ExistingRecord, recordRef, type SupportingRecordRef } from "../internal/slots.js";
import { type LocationInput, locationKind } from "../location/create-location.js";
import type { WriteOptions } from "../write-options.js";
import { type OrganizationUrl, urlItem } from "./build-organization.js";

/**
 * Fields to set or clear on the account's `app.certified.actor.organization` record at key `self`.
 *
 * @remarks
 * Omitted (`undefined`) fields keep their existing values (including non-plain `longDescription`
 * values such as a {@link LeafletDocument} or external record reference); `null` removes an
 * optional field. If the repository does not have an organization record yet,
 * {@link updateOrganization} creates it at `self` with the provided fields and a fresh `createdAt`.
 * When updating an existing organization, `createdAt` and any extra fields on the stored record are
 * preserved untouched.
 *
 * This only updates `app.certified.actor.organization/self` and never modifies the account's
 * profile (`app.certified.actor.profile/self`): use `updateProfile` from `@hypercerts-org/sdk/actor`
 * for display name, avatar, banner, website and short description.
 */
export interface UpdateOrganizationInput {
  /**
   * Optional: the version of the organization to update, `{ cid }`. The update is written only if
   * `app.certified.actor.organization/self` exists and still has this CID; otherwise it fails with
   * {@link WriteRejectedError} (`InvalidSwap`), also when no organization exists. Omitted: the SDK
   * reads the current organization, creates it if absent, and (on your own repository; not through
   * CGS, see the function's remarks) fails if it changed between its read and its write. To create
   * an organization and fail if one exists, use {@link createOrganization}.
   */
  organization?: { cid: string } | undefined;
  /** The organization's registered legal name (at most 256 graphemes), or `null` to clear it. */
  legalName?: string | null | undefined;
  /** Public contact email (at most 254 characters), or `null` to clear it. */
  publicEmail?: string | null | undefined;
  /**
   * Legal or operational structures (at most 10, each at most 100 graphemes), or `null` to clear
   * them.
   */
  organizationType?: readonly string[] | null | undefined;
  /** Labeled reference URLs (social media, donation page, etc.), or `null` to clear them. */
  urls?: readonly OrganizationUrl[] | null | undefined;
  /**
   * The full logo: an image `Blob` or `File` (JPEG, PNG or WebP, up to 5 MB) that the SDK uploads,
   * a `TypedBlobRef` of a blob already in the target repository that is reused without uploading
   * (pass the inner ref), a URL string stored as it is, or `null` to clear it.
   */
  logo?: MediaPatch;
  /**
   * The primary location (new {@link LocationInput}, `{ uri }` of an existing
   * `app.certified.location`), or `null` to clear it.
   */
  location?: LocationInput | ExistingRecord | null | undefined;
  /**
   * Replacement additional locations (at most 1000, each a new location or `{ uri }` of an
   * existing one), or `null` to clear `additionalLocations`. `[]` stores an empty list; only `null` removes the field.
   */
  additionalLocations?: readonly (LocationInput | ExistingRecord)[] | null | undefined;
  /**
   * When the organization was established as an ISO 8601 date-time (for example
   * `2005-01-01T00:00:00.000Z`), or `null` to clear it.
   */
  foundedDate?: string | null | undefined;
  /**
   * A long description (plain text, a {@link LeafletDocument} stored inline, or `{ uri }` of an
   * existing record of any type), or `null` to clear it.
   */
  longDescription?: string | LeafletDocument | ExistingRecord | null | undefined;
  /** Languages as BCP-47 tags (up to three), or `null` to clear them. */
  langs?: readonly string[] | null | undefined;
  /** Whether the organization may be listed (`public` or `unlisted`, etc.), or `null` to clear it. */
  visibility?: string | null | undefined;
}

/**
 * The result of {@link updateOrganization}: the organization record's URI and new CID, whether the
 * call created the record (`created`), plus any referenced or newly created `location`,
 * `additionalLocations` and `{ uri }` `longDescription` set by the call.
 */
export interface UpdateOrganizationResult extends StrongRef {
  /**
   * `true` when the repository had no organization at `self` and the call created it; `false` when
   * the call updated the existing one.
   */
  created: boolean;
  /** Present when the call set `location` to a new or existing location (absent when omitted or cleared). */
  location?: SupportingRecordRef;
  /** Present when the call set `additionalLocations` to an array (absent when omitted or cleared). */
  additionalLocations?: readonly SupportingRecordRef[];
  /**
   * Present when the call set `longDescription` to `{ uri }` (`created: false`). Absent for plain
   * text, Leaflet documents, omitted or cleared descriptions.
   */
  longDescription?: SupportingRecordRef;
}

const MAX_ADDITIONAL_LOCATIONS = 1000;

const updateOrganizationInput = strictObject({
  organization: singletonTargetSchema,
  legalName: nullableText,
  publicEmail: nullableText,
  organizationType: nullableStringList,
  urls: l.optional(l.nullable(l.array(urlItem))),
  logo: nullableMedia,
  location: l.optional(l.nullable(l.unknown())),
  additionalLocations: l.optional(
    l.nullable(l.array(l.unknown(), { maxLength: MAX_ADDITIONAL_LOCATIONS })),
  ),
  foundedDate: nullableText,
  longDescription: l.optional(l.nullable(l.unknown())),
  langs: nullableStringList,
  visibility: nullableText,
});

const SCALAR_FIELDS = [
  "legalName",
  "publicEmail",
  "organizationType",
  "foundedDate",
  "langs",
  "visibility",
] as const;

const PATCH_FIELDS = [
  ...SCALAR_FIELDS,
  "urls",
  "logo",
  "location",
  "additionalLocations",
  "longDescription",
] as const;

/**
 * Updates (or creates if absent) the `app.certified.actor.organization` record at key `self` in
 * the signed-in account's repository (or an organization's with `{ repo: orgDid }`).
 *
 * @param context - SDK context from {@link createSDKContext}, with an authenticated client or, for
 *   `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and no
 *   client.
 * @param input - At least one organization field to set or clear (`null` clears an optional field;
 *   omitted fields stay as they are), plus the optional `organization: { cid }` target. Fails if
 *   the record changed since it was read.
 * @param options - Optional write options. Pass `{ repo: orgDid }` to update an organization's
 *   record through the Certified Group Service.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns The organization record's URI (`at://<did>/app.certified.actor.organization/self`) and
 *   new CID, `created` (`true` when the organization did not exist and the call created it,
 *   `false` when it updated the existing one), plus `location`, `additionalLocations` and
 *   `{ uri }` `longDescription` when set.
 *
 * @throws {@link InvalidInputError} Invalid input, unknown field, no fields to update, a
 * `TypedBlobRef`
 *   whose MIME type or size the field does not allow, invalid blob size/type, more than 1,000 `additionalLocations`, more than 200 records in one write, an
 *   `organization.cid` that is not a CID string, or a resulting record that fails lexicon
 *   validation. Input, scalar-field and supporting-record checks run before `logo` upload; nothing
 *   is written.
 * @throws {@link RecordResolutionError} The existing organization, a referenced `{ uri }` record,
 *   a repository PDS or its latest commit cannot be read (`reason: "not_found"`, `"invalid"`, or
 *   `"unavailable"`), or the stored organization is not a valid
 *   `app.certified.actor.organization` record (`reason: "invalid"`). Nothing is written. If the read
 *   that failed is the one after an upload (a `logo`, or the `{ blob }` of a new location), the
 *   uploaded blobs are not rolled back.
 * @throws {@link ServiceAuthError} For organization writes through CGS, the signed-in account's PDS
 *   could not issue a service-auth token.
 * @throws {@link WriteRejectedError} The PDS or CGS rejected the write — including HTTP 403 for a
 *   member who is not an admin when writing through CGS (calling again does not help until the
 *   account has the `admin` role), and
 *   `code: "InvalidSwap"` when `organization.cid` does not match, when it is given and the
 *   organization does not exist, or when the organization (or repo, when also creating new
 *   locations) changed concurrently. Nothing was written. Without `organization`, call again to
 *   read afresh; a stale `organization.cid` fails again, so call again with the organization's
 *   current CID, or without `organization`.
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
 * `{ uri }` values in `location`, `additionalLocations` and `longDescription` are strong
 * references: each record is read to pin its current CID. URL strings in `logo` and `urls` are
 * stored as given and never fetched.
 *
 * A `Blob`/`File` `logo` and the `{ blob }` of a new location are uploaded before the write and
 * are not rolled back if it fails; see {@link uploadBlob}. A `TypedBlobRef` in `logo` or a nested
 * media field reuses a blob that must already exist in the repository written to, is validated
 * against the field's lexicon limits before the write, and skips the upload. Same-repository reuse
 * only: no cross-repository fetch or copy is attempted, and a missing blob surfaces the underlying
 * PDS/CGS write error. The organization is read again before
 * the write and `organization.cid` is checked again, so a change that lands during the uploads
 * fails after the blobs are uploaded.
 *
 * When no new locations are created, the call sends a single `putRecord` guarded by `swapRecord`
 * (the existing CID when updating, or `null` when creating on the account's own PDS), so unrelated
 * writes to the repository do not conflict. When creating new locations, it sends one atomic
 * `applyWrites` guarded by `swapCommit` on the account's own PDS. With OAuth, the session needs
 * both `create` and `update` permissions on `app.certified.actor.organization` (plus `create` on
 * `app.certified.location` when creating new locations). Through CGS, a call that creates new
 * locations is one `applyWrites` with no per-record check and no default `swapCommit`: pass
 * `swapCommit` ({@link WriteOptions}) to guard it.
 *
 * Through CGS the signed-in account (or the API key's member) must have the `admin` role: CGS allows
 * only an admin to create or update `app.certified.actor.organization` records, so a member is
 * refused with HTTP 403. The SDK does not check the role. CGS refuses the whole request when it
 * refuses one write, so nothing is written, including new locations, which are not admin-only.
 *
 * @example
 * ```ts
 * import { updateOrganization } from "@hypercerts-org/sdk/organization";
 *
 * // `context` comes from createSDKContext; `currentCid` is the CID of the organization you read earlier.
 * const updated = await updateOrganization(context, {
 *   organization: { cid: currentCid }, // omit to update whatever is stored (or create the organization)
 *   legalName: "Phobjikha Conservation Society",
 *   visibility: "public",
 *   publicEmail: null, // clears publicEmail while keeping logo, locations, longDescription, etc.
 * });
 * ```
 */
export async function updateOrganization(
  context: SDKContext,
  input: UpdateOrganizationInput,
  options?: WriteOptions,
): Promise<UpdateOrganizationResult> {
  return runSingletonPatch(context, ORGANIZATION_SPEC, input, options, (build, parsed) => {
    const longDescriptionSlot = planNullableLongDescription(
      build,
      "input.longDescription",
      parsed.longDescription,
    );
    const locationSlot = patch.planPatchedSlot(
      build,
      "input.location",
      parsed.location,
      locationKind,
    );
    const additionalLocationSlots = patch.planPatchedSlots(
      build,
      "input.additionalLocations",
      parsed.additionalLocations,
      locationKind,
    );
    return {
      slots: patch.collectSlots(longDescriptionSlot, locationSlot, additionalLocationSlots),
      media: { logo: [parsed.logo, "image"] as const },
      buildRecord: (current, media, refOf, skipSlots) =>
        compact({
          ...patch.applyNullableFields(current, parsed, SCALAR_FIELDS),
          urls: patchedUrls(parsed.urls, current?.urls),
          logo: resolvePatchedMedia(
            parsed.logo,
            current?.logo,
            media.logo as organization.Main["logo"] | undefined,
            skipSlots,
          ),
          longDescription: patchedLongDescription(
            parsed.longDescription,
            current?.longDescription,
            longDescriptionSlot,
            refOf,
            skipSlots,
          ),
          location: patch.resolvePatchedSlot(
            parsed.location,
            current?.location,
            locationSlot,
            refOf,
            skipSlots,
          ),
          additionalLocations: patch.resolvePatchedSlots(
            parsed.additionalLocations,
            current?.additionalLocations,
            additionalLocationSlots,
            refOf,
            skipSlots,
          ),
          createdAt: current?.createdAt ?? build.createdAt,
        }) as Omit<organization.Main, "$type">,
      toResult: (written, created, refOf) => ({
        ...written,
        ...compact({
          location: locationSlot && recordRef(locationSlot, created, refOf),
          additionalLocations: additionalLocationSlots?.map((slot) =>
            recordRef(slot, created, refOf),
          ),
          longDescription: longDescriptionSlot && recordRef(longDescriptionSlot, created, refOf),
        }),
      }),
    };
  });
}

// `undefined` keeps the stored URLs, `null` removes them, and a list replaces them.
function patchedUrls(
  input: readonly OrganizationUrl[] | null | undefined,
  current: organization.Main["urls"],
) {
  if (input === undefined) return current;
  if (input === null) return undefined;
  return input.map((item) => compact({ url: item.url, label: item.label }));
}

const ORGANIZATION_SPEC = {
  operation: "updateOrganization",
  schema: organization.main,
  noun: "organization",
  targetField: "organization",
  inputSchema: updateOrganizationInput,
  patchFields: PATCH_FIELDS,
} as const;
