import * as profile from "@hypercerts-org/lexicon/app/certified/actor/profile";
import { singletonDeleterOf } from "../internal/delete-record.js";

/** The input of {@link deleteProfile}. */
export interface DeleteProfileInput {
  /**
   * Optional: the version of the profile to delete, `{ cid }`. The PDS deletes the profile only if
   * it still has this CID; otherwise the call fails with {@link WriteRejectedError}
   * (`InvalidSwap`) and the profile stays. Omitted: the profile is deleted whatever its version.
   *
   * Not `{ uri }`: the profile is always `app.certified.actor.profile/self` in the repository
   * written to. Pass `{ cid: created.cid }`, not the whole result of {@link createProfile} or
   * {@link updateProfile}, which carries a `uri` and is rejected with `InvalidInputError`.
   */
  profile?: { cid: string } | undefined;
}

/**
 * Deletes the `app.certified.actor.profile` record at key `self` from the repository written to.
 *
 * @remarks
 * Deletes only the profile record. The account itself stays, and so do its
 * `app.certified.actor.organization` record (use {@link deleteOrganization} from
 * `@hypercerts-org/sdk/organization`), its other records and, with `{ repo: orgDid }`, the
 * organization's group and its members. The SDK does not touch the blobs the profile pointed at
 * (`avatar`, `banner`), and it neither checks nor changes anything that references the profile.
 * {@link createProfile} makes a new profile afterwards.
 *
 * With `profile.cid`, the PDS deletes the record only if it still has that CID (`swapRecord`),
 * rejecting a concurrent edit with {@link WriteRejectedError} (`code: "InvalidSwap"`). Without
 * `cid`, the profile is deleted regardless of its current version. The SDK reads nothing first.
 *
 * Deleting a profile that is already gone succeeds, with or without `cid`. After
 * {@link WriteOutcomeUnknownError}, calling again with `cid` is safe: if the first attempt deleted
 * the profile the repeat succeeds, and a new profile created since has another CID, so it stays.
 * Without `cid`, a repeat also deletes that new profile: read the record with
 * `com.atproto.repo.getRecord` first, and pass its `cid` only if you intend to delete that version.
 * With OAuth, the session needs `delete` permission on `app.certified.actor.profile`.
 *
 * Through CGS (`{ repo: orgDid }`) the signed-in account (or the API key's member) must have the
 * `admin` role, whoever wrote the profile: CGS allows only an admin to delete
 * `app.certified.actor.profile` records, so a member is refused with HTTP 403, even when the
 * profile is already gone. The SDK does not check the role.
 *
 * @param context - The shared context from {@link createSDKContext}, with an authenticated client
 *   or, for `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and
 *   no client.
 * @param input - Optional. The `profile: { cid }` version guard. See {@link DeleteProfileInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the
 *   Certified Group Service instead of the account's own repository; see {@link WriteOptions}.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns Resolves when the profile is gone.
 * @throws {@link InvalidInputError} If `input` has a field other than `profile`, `profile` has a
 * field
 *   other than `cid` (such as the `uri` of a whole create or update result), or `profile.cid` is
 *   not a CID string. Nothing was sent.
 * @throws {@link ServiceAuthError} For organization writes through CGS (`{ repo }`), if the
 *   account's PDS refuses or fails to issue a service-auth token. Nothing was sent to CGS.
 * @throws {@link WriteRejectedError} If the PDS or CGS rejected the delete (HTTP 4xx), including
 *   `"InvalidSwap"` when `profile.cid` no longer matches or the repository is no longer at the
 *   `swapCommit` you passed, and HTTP 403 for a member who is not an admin when writing through
 *   CGS (calling again does not help until the account has the `admin` role). Nothing was deleted.
 * @throws {@link WriteOutcomeUnknownError} If no usable answer came back. Safe to call again only
 *   with `profile.cid`; see the remarks.
 * @throws {@link Error} If the client is not authenticated.
 *
 * @example
 * ```ts
 * import { deleteProfile } from "@hypercerts-org/sdk/actor";
 *
 * // `context` comes from createSDKContext; `currentCid` is the CID of the profile you read earlier.
 * await deleteProfile(context, { profile: { cid: currentCid } }); // omit the input to delete whatever is stored
 * ```
 *
 * @example Deleting an organization's profile through the Certified Group Service
 * ```ts
 * import { deleteProfile } from "@hypercerts-org/sdk/actor";
 *
 * // `context` was created with `cgs`, and the signed-in account is an admin of the group `orgDid`.
 * // This removes the group's profile record only, not the group or its account.
 * await deleteProfile(context, undefined, { repo: orgDid });
 * ```
 *
 * @example Passing the whole create result throws
 * ```ts
 * import { createProfile, deleteProfile } from "@hypercerts-org/sdk/actor";
 *
 * const created = await createProfile(context, { displayName: "Alice" });
 *
 * // Wrong: `created` has a `uri`, which this function does not take, so this throws InvalidInputError.
 * await deleteProfile(context, { profile: created });
 *
 * // Right: pass only the CID.
 * await deleteProfile(context, { profile: { cid: created.cid } });
 * ```
 */
export const deleteProfile = singletonDeleterOf<DeleteProfileInput>(
  "deleteProfile",
  profile.main.$type,
  "profile",
);
