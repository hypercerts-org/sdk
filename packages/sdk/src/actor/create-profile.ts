import { l } from "@atproto/lex";
import * as profile from "@hypercerts-org/lexicon/app/certified/actor/profile";
import type { SDKContext } from "../context.js";
import { RecordAlreadyExistsError } from "../errors.js";
import { standaloneCreatorOf } from "../internal/create-record.js";
import { optionalMedia, optionalText } from "../internal/input.js";
import { type MediaInputValue, mediaTransform } from "../internal/media.js";
import { type RecordKind, recordKind } from "../internal/record-kind.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import type { CreateOptions } from "../write-options.js";

/** The data of the `app.certified.actor.profile` record of an account. */
export interface ProfileInput {
  /** The name to show for the account. At most 64 graphemes. */
  displayName?: string | undefined;
  /** Free-form text about the account. At most 256 graphemes. */
  description?: string | undefined;
  /** Free-form pronouns. At most 20 graphemes. */
  pronouns?: string | undefined;
  /**
   * The languages of the profile's text, as BCP-47 language tags such as `en` or `pt-BR`. At most
   * three.
   */
  langs?: readonly string[] | undefined;
  /** The account's website, as a URL. */
  website?: string | undefined;
  /**
   * The picture shown next to the account's name (an organization should use its brandmark): an
   * image `Blob` or `File` (JPEG, PNG or WebP, up to 5 MB) that the SDK uploads, a `TypedBlobRef`
   * of a blob already in the target repository that is reused without uploading (pass the inner
   * ref), or a URL string stored as it is.
   */
  avatar?: MediaInputValue | undefined;
  /**
   * The wide image shown behind the profile: an image `Blob` or `File` (JPEG, PNG or WebP, up to
   * 10 MB) that the SDK uploads, a `TypedBlobRef` of a blob already in the target repository that
   * is reused without uploading (pass the inner ref), or a URL string stored as it is.
   */
  banner?: MediaInputValue | undefined;
  /** An ISO 8601 date-time. Defaults to the time of the call. */
  createdAt?: string | undefined;
}

export const profileKind: RecordKind<ProfileInput> = recordKind(
  profile.main,
  {
    displayName: optionalText,
    description: optionalText,
    pronouns: optionalText,
    langs: l.optional(l.array(l.string())),
    website: optionalText,
    avatar: optionalMedia,
    banner: optionalMedia,
  },
  { avatar: mediaTransform("image"), banner: mediaTransform("largeImage") },
);

/**
 * The account already has a profile record, so `createProfile` did not write one.
 *
 * @remarks
 * Nothing was changed: the existing profile is untouched. `attempted` holds the URI and CID the
 * new profile would have had. Extends {@link RecordAlreadyExistsError}, which extends
 * {@link WriteRejectedError}, so code that handles either also handles this; `status` is `400` and
 * `code` is `InvalidSwap`, as the PDS reported them.
 */
export class ProfileAlreadyExistsError extends RecordAlreadyExistsError {
  override readonly name = "ProfileAlreadyExistsError";
}

const createStandaloneProfile = standaloneCreatorOf("createProfile", profileKind);

/**
 * Creates the account's profile record (`app.certified.actor.profile`) if it does not have one.
 *
 * @remarks
 * A profile is the single record at the key `self` in the authenticated account's repo. This
 * function only creates: it never overwrites or merges into an existing profile (use
 * {@link updateProfile} to change one). It writes with `com.atproto.repo.putRecord` and `swapRecord:
 * null`, the protocol's "only if no record is there yet", which the PDS checks as part of the
 * write. So two simultaneous calls cannot overwrite each other: one creates the profile and the
 * other throws {@link ProfileAlreadyExistsError}. This was verified against the reference PDS
 * only; another implementation that ignores `swapRecord: null` would overwrite.
 *
 * The profile has the fixed key `self` (lexicon key rule `literal:self`), so `options.rkey` is not
 * accepted: supplying any `rkey` throws `InvalidInputError` before any request is sent.
 *
 * Because it uses `putRecord`, an OAuth session needs both the `create` and the `update`
 * permission on `app.certified.actor.profile` (for example the scope
 * `repo:app.certified.actor.profile?action=create&action=update`): the PDS checks both for a
 * `putRecord`, even though this function never overwrites. With only `create` the PDS answers
 * HTTP 403 and this function throws {@link WriteRejectedError}.
 *
 * `createdAt` defaults to the time of the call. A `Blob` avatar or banner is uploaded before the
 * record is written; a URL string is stored as it is and never fetched. Blobs are uploaded before
 * the write and are not rolled back if it fails, including when the profile already exists; see
 * {@link uploadBlob}. A `TypedBlobRef` avatar or banner reuses a blob that must already exist in
 * the repository written to, is validated against the field's limits first, and skips the upload.
 * Reuse is same-repository only: no cross-repository fetch or copy is attempted, and a missing
 * blob surfaces the underlying PDS/CGS write error.
 *
 * With `{ repo }` (through CGS) the signed-in account, or the API key's member, must have the
 * `admin` role: CGS allows only an admin to create `app.certified.actor.profile` records, so a
 * member is refused with HTTP 403 ({@link WriteRejectedError}). The SDK does not check the role.
 *
 * @param context - The shared context from {@link createSDKContext}. Its client must be
 * authenticated.
 * @param input - The profile's data. See {@link ProfileInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the Certified Group Service instead of the account's own repository; see {@link WriteOptions}. Needs `cgs` on the context.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 *   `{ rkey }`: not accepted; the profile's key is fixed to `self`.
 * @returns The new record's URI and CID.
 * @throws {@link InvalidInputError} If `input` has an unknown field, a `TypedBlobRef` whose MIME
 * type or size the target field does not allow, a value the lexicon does not allow, for example
 * more than three `langs` or an avatar that is not a JPEG, PNG or WebP image, or `rkey` is supplied
 * (the profile's key is fixed to `self`). Nothing was written. Blobs may already have been uploaded
 * when a lexicon rule rejects the record.
 * @throws {@link RecordResolutionError} For organization writes through CGS, if the organization's
 * PDS cannot be found or the SDK cannot check whether the organization already has a profile.
 * `reason` says whether retrying can help (`"unavailable"`) or not. Nothing was written, but the
 * check comes after the avatar and banner are uploaded, so those blobs stay uploaded.
 * @throws {@link ServiceAuthError} For organization writes through CGS (`{ repo }`), if the
 * account's PDS refuses or fails to issue a service-auth token. The request that needed the token
 * was not sent; blobs uploaded earlier in the call stay uploaded.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 * 64 bytes or, for a `did:key` signer, does not verify. Other keys get only the length check.
 * @throws {@link Error} If the client is not authenticated, or an image upload fails.
 * @throws {@link ProfileAlreadyExistsError} If the account already has a profile. Nothing was
 * changed.
 * @throws {@link WriteRejectedError} If the PDS or CGS rejected the write for another reason
 * (HTTP 4xx). Through CGS that includes HTTP 403 for a member who is not an admin.
 * @throws {@link WriteOutcomeUnknownError} If there was no usable answer from the PDS. Calling again
 * is safe: the profile is only created if absent, so the call either creates it or throws
 * {@link ProfileAlreadyExistsError}, which then means the profile exists, most likely from the
 * first attempt.
 * @throws {@link WriteResultMismatchError} If the PDS reported a different URI or CID than the SDK
 * computed.
 *
 * @example
 * ```ts
 * import { createProfile } from "@hypercerts-org/sdk/actor";
 *
 * // `context` comes from createSDKContext; `avatarFile` is a File, for example from an
 * // <input type="file">.
 * const profile = await createProfile(context, {
 *   displayName: "Alice",
 *   description: "Planting trees in the Phobjikha valley.",
 *   langs: ["en"],
 *   avatar: avatarFile, // uploaded; a URL string would be stored as it is
 *   banner: "https://example.org/banner.png",
 * });
 * console.log(profile.uri); // at://<did>/app.certified.actor.profile/self
 * ```
 *
 * @example A fixed-key record rejects `rkey`
 * ```ts
 * import { createProfile } from "@hypercerts-org/sdk/actor";
 *
 * // InvalidInputError: the profile's lexicon fixes its key to self.
 * await createProfile(context, { displayName: "Alice" }, { rkey: "alice" });
 * ```
 *
 * @example Calling it twice does not update the profile
 * ```ts
 * import { createProfile, ProfileAlreadyExistsError } from "@hypercerts-org/sdk/actor";
 *
 * try {
 *   await createProfile(context, { displayName: "Alice" });
 *   await createProfile(context, { displayName: "Alice B." }); // the first call created it
 * } catch (error) {
 *   if (!(error instanceof ProfileAlreadyExistsError)) throw error;
 *   // The profile still says "Alice". Use updateProfile to change an existing profile.
 * }
 * ```
 */
export async function createProfile(
  context: SDKContext,
  input: ProfileInput,
  options?: CreateOptions,
): Promise<StrongRef> {
  try {
    return await createStandaloneProfile(context, input, options);
  } catch (error) {
    throw error instanceof RecordAlreadyExistsError ? alreadyExists(error) : error;
  }
}

function alreadyExists(exists: RecordAlreadyExistsError): ProfileAlreadyExistsError {
  return new ProfileAlreadyExistsError(
    `createProfile: the account already has a profile, so nothing was written and the existing one is unchanged (${exists.uri}). createProfile only creates a profile; it never overwrites one. Use updateProfile to change an existing profile.`,
    exists.uri,
    exists.attempted,
    { status: exists.status, code: exists.code },
    { cause: exists.cause },
  );
}
