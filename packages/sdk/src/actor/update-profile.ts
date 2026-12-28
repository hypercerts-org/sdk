import * as profile from "@hypercerts-org/lexicon/app/certified/actor/profile";
import type { SDKContext } from "../context.js";
import {
  compact,
  nullableMedia,
  nullableStringList,
  nullableText,
  strictObject,
} from "../internal/input.js";
import { type MediaPatch, resolvePatchedMedia } from "../internal/media.js";
import { applyNullableFields } from "../internal/patch.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import { runSingletonPatch, singletonTargetSchema } from "../internal/singleton.js";
import type { WriteOptions } from "../write-options.js";

/**
 * Fields to set or clear on the account's `app.certified.actor.profile` record at key `self`.
 *
 * @remarks
 * Omitted (`undefined`) fields keep their existing values; `null` removes an optional field. If
 * the repository does not have a profile record yet, {@link updateProfile} creates it at `self`
 * with the provided fields and a fresh `createdAt`. When updating an existing profile, `createdAt`
 * and any extra fields on the stored record are preserved untouched.
 */
export interface UpdateProfileInput {
  /**
   * Optional: the version of the profile to update, `{ cid }`. The update is written only if
   * `app.certified.actor.profile/self` exists and still has this CID; otherwise it fails with
   * {@link WriteRejectedError} (`InvalidSwap`), also when no profile exists. Omitted: the SDK reads
   * the current profile, creates it if absent, and fails if it changed between its read and its
   * write. To create a profile and fail if one exists, use {@link createProfile}.
   */
  profile?: { cid: string } | undefined;
  /** The name to show for the account (at most 64 graphemes), or `null` to clear it. */
  displayName?: string | null | undefined;
  /** Free-form text about the account (at most 256 graphemes), or `null` to clear it. */
  description?: string | null | undefined;
  /** Free-form pronouns (at most 20 graphemes), or `null` to clear them. */
  pronouns?: string | null | undefined;
  /** Languages as BCP-47 tags (up to three), or `null` to clear them. */
  langs?: readonly string[] | null | undefined;
  /** The account's website as a URL, or `null` to clear it. */
  website?: string | null | undefined;
  /**
   * The avatar: an image `Blob` or `File` (JPEG, PNG or WebP, up to 5 MB) that the SDK uploads,
   * a `TypedBlobRef` of a blob already in the target repository that is reused without uploading
   * (pass the inner ref), a URL string stored as it is, or `null` to clear it.
   */
  avatar?: MediaPatch;
  /**
   * The banner: an image `Blob` or `File` (JPEG, PNG or WebP, up to 10 MB) that the SDK uploads,
   * a `TypedBlobRef` of a blob already in the target repository that is reused without uploading
   * (pass the inner ref), a URL string stored as it is, or `null` to clear it.
   */
  banner?: MediaPatch;
}

/** The result of {@link updateProfile}: the profile record's URI and new CID, and whether it was created. */
export interface UpdateProfileResult extends StrongRef {
  /**
   * `true` when the repository had no profile at `self` and the call created it; `false` when the
   * call updated the existing profile.
   */
  created: boolean;
}

const updateProfileInput = strictObject({
  profile: singletonTargetSchema,
  displayName: nullableText,
  description: nullableText,
  pronouns: nullableText,
  langs: nullableStringList,
  website: nullableText,
  avatar: nullableMedia,
  banner: nullableMedia,
});

const SCALAR_FIELDS = ["displayName", "description", "pronouns", "langs", "website"] as const;
const PATCH_FIELDS = [...SCALAR_FIELDS, "avatar", "banner"] as const;

/**
 * Updates (or creates if absent) the `app.certified.actor.profile` record at key `self` in the
 * signed-in account's repository (or an organization's with `{ repo: orgDid }`).
 *
 * @param context - SDK context from {@link createSDKContext}, with an authenticated client or, for
 *   `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and no
 *   client.
 * @param input - At least one profile field to set or clear (`null` clears an optional field;
 *   omitted fields stay as they are), plus the optional `profile: { cid }` target. Fails if the
 *   record changed since it was read.
 * @param options - Optional write options. Pass `{ repo: orgDid }` to update an organization's
 *   profile through the Certified Group Service.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns The profile record's URI (`at://<did>/app.certified.actor.profile/self`) and new CID,
 *   and `created`: `true` when the profile did not exist and the call created it, `false` when it
 *   updated the existing one.
 *
 * @throws {@link InvalidInputError} Invalid input, unknown field, no fields to update, a
 * `TypedBlobRef`
 *   whose MIME type or size the field does not allow, invalid blob size/type, a `profile.cid` that is not a CID string, or a resulting record that fails lexicon
 *   validation. Scalar
 *   field and blob-limit checks run before any upload; nothing is written.
 * @throws {@link RecordResolutionError} The existing profile or repository PDS cannot be read
 *   (`reason: "not_found"`, `"invalid"`, or `"unavailable"` — for example a missing `{ repo }`
 *   DID), or the stored profile is not a valid `app.certified.actor.profile` record
 *   (`reason: "invalid"`). Nothing is written. If the read that failed is the one after an
 *   `avatar` or `banner` upload, the uploaded blobs are not rolled back.
 * @throws {@link ServiceAuthError} For organization writes through CGS, the signed-in account's PDS
 *   could not issue a service-auth token.
 * @throws {@link WriteRejectedError} The PDS or CGS rejected the write — including HTTP 403 for a
 *   member who is not an admin when writing through CGS (calling again does not help until the
 *   account has the `admin` role), and
 *   `code: "InvalidSwap"` when `profile.cid` does not match, when it is given and the profile does
 *   not exist, or when the profile changed (or was created) concurrently. Nothing was written.
 *   Without `profile`, call again to read afresh; a stale `profile.cid` fails again, so call again
 *   with the profile's current CID, or without `profile`.
 *   With a `swapCommit` you passed, `InvalidSwap` also means the repository is no longer at it:
 *   calling again with it fails again, so pass a current one.
 * @throws {@link WriteOutcomeUnknownError} No usable answer came back. Check `attempted` before
 *   retrying.
 * @throws {@link WriteResultMismatchError} The PDS reported a different URI or CID than computed.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 *   64 bytes or, for a `did:key` signer, does not verify. Nothing was written; blobs uploaded earlier in
 *   the call stay uploaded.
 * @throws {@link Error} The client is not authenticated, or a blob upload failed.
 *
 * @remarks
 * The record's `createdVia` signature is replaced: see {@link CreateSDKContextOptions.signer}.
 *
 * URL strings in `avatar`, `banner` and `website` are stored as given and never fetched. `Blob` or
 * `File` values in `avatar` (up to 5 MB) and `banner` (up to 10 MB) are uploaded only after the
 * current profile is read, `profile.cid` is checked, and scalar fields pass lexicon validation.
 * Uploaded blobs are not rolled back if the write fails; see {@link uploadBlob}. A `TypedBlobRef`
 * in `avatar` or `banner` reuses a blob that must already exist in the target repository, is
 * validated against the field's limits before the write, and skips the upload; reuse is
 * same-repository only, and a missing blob surfaces the underlying PDS/CGS write error. The profile
 * is read again before the write and `profile.cid` is checked again, so a change that lands during
 * the uploads fails after the blobs are uploaded.
 *
 * Uses `putRecord` guarded by `swapRecord` (the existing CID when updating, or `null` when creating
 * on the account's own PDS), so unrelated writes to the repository do not conflict. With OAuth, the
 * session needs both `create` and `update` permissions on `app.certified.actor.profile`.
 *
 * Through CGS (`{ repo: orgDid }`) the signed-in account (or the API key's member) must have the
 * `admin` role: CGS allows only an admin to create or update `app.certified.actor.profile`
 * records, so a member is refused with HTTP 403. The SDK does not check the role.
 *
 * @example
 * ```ts
 * import { updateProfile } from "@hypercerts-org/sdk/actor";
 *
 * // `context` comes from createSDKContext; `currentCid` is the CID of the profile you read earlier.
 * const updated = await updateProfile(context, {
 *   profile: { cid: currentCid }, // omit to update whatever is stored (or create the profile)
 *   displayName: "Alice",
 *   pronouns: null, // clears pronouns while keeping description, avatar, banner, etc.
 * });
 * ```
 */
export async function updateProfile(
  context: SDKContext,
  input: UpdateProfileInput,
  options?: WriteOptions,
): Promise<UpdateProfileResult> {
  return runSingletonPatch(context, PROFILE_SPEC, input, options, (build, parsed) => ({
    slots: [],
    media: {
      avatar: [parsed.avatar, "image"] as const,
      banner: [parsed.banner, "largeImage"] as const,
    },
    buildRecord: (current, media, _refOf, skipBlobs) =>
      compact({
        ...applyNullableFields(current, parsed, SCALAR_FIELDS),
        avatar: resolvePatchedMedia(
          parsed.avatar,
          current?.avatar,
          media.avatar as profile.Main["avatar"] | undefined,
          skipBlobs,
        ),
        banner: resolvePatchedMedia(
          parsed.banner,
          current?.banner,
          media.banner as profile.Main["banner"] | undefined,
          skipBlobs,
        ),
        createdAt: current?.createdAt ?? build.createdAt,
      }) as Omit<profile.Main, "$type">,
    toResult: (written) => written,
  }));
}

const PROFILE_SPEC = {
  operation: "updateProfile",
  schema: profile.main,
  noun: "profile",
  targetField: "profile",
  inputSchema: updateProfileInput,
  patchFields: PATCH_FIELDS,
} as const;
