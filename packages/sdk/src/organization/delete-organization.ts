import * as organization from "@hypercerts-org/lexicon/app/certified/actor/organization";
import { singletonDeleterOf } from "../internal/delete-record.js";

/** The input of {@link deleteOrganization}. */
export interface DeleteOrganizationInput {
  /**
   * Optional: the version of the organization to delete, `{ cid }`. The PDS deletes the
   * organization only if it still has this CID; otherwise the call fails with
   * {@link WriteRejectedError} (`InvalidSwap`) and the organization stays. Omitted: the
   * organization is deleted whatever its version.
   *
   * Not `{ uri }`: the organization is always `app.certified.actor.organization/self` in the
   * repository written to. Pass `{ cid: created.cid }`, not the whole result of
   * {@link createOrganization} or {@link updateOrganization}, which carries a `uri` and is rejected
   * with `InvalidInputError`.
   */
  organization?: { cid: string } | undefined;
}

/**
 * Deletes the `app.certified.actor.organization` record at key `self` from the repository written
 * to.
 *
 * @remarks
 * Deletes only the organization record. The account itself stays, and so do its
 * `app.certified.actor.profile` record (use `deleteProfile` from `@hypercerts-org/sdk/actor`), the
 * locations and the long description record it pointed at (they may be shared with other records),
 * its other records and, with `{ repo: orgDid }`, the organization's group and its members. The
 * SDK does not touch the blobs the organization pointed at (`logo`), and it neither checks nor
 * changes anything that references the organization. {@link createOrganization} makes a new
 * organization afterwards.
 *
 * With `organization.cid`, the PDS deletes the record only if it still has that CID
 * (`swapRecord`), rejecting a concurrent edit with {@link WriteRejectedError}
 * (`code: "InvalidSwap"`). Without `cid`, the organization is deleted regardless of its current
 * version. The SDK reads nothing first.
 *
 * Deleting an organization that is already gone succeeds, with or without `cid`. After
 * {@link WriteOutcomeUnknownError}, calling again with `cid` is safe: if the first attempt deleted
 * the organization the repeat succeeds, and a new organization created since has another CID, so it
 * stays. Without `cid`, a repeat also deletes that new organization: read the record with
 * `com.atproto.repo.getRecord` first, and pass its `cid` only if you intend to delete that version.
 * With OAuth, the session needs `delete` permission on `app.certified.actor.organization`.
 *
 * Through CGS (`{ repo: orgDid }`) the signed-in account (or the API key's member) must have the
 * `admin` role, whoever wrote the organization: CGS allows only an admin to delete
 * `app.certified.actor.organization` records, so a member is refused with HTTP 403, even when the
 * organization is already gone. The SDK does not check the role.
 *
 * @param context - The shared context from {@link createSDKContext}, with an authenticated client
 *   or, for `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and
 *   no client.
 * @param input - Optional. The `organization: { cid }` version guard. See
 *   {@link DeleteOrganizationInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the
 *   Certified Group Service instead of the account's own repository; see {@link WriteOptions}.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns Resolves when the organization is gone.
 * @throws {@link InvalidInputError} If `input` has a field other than `organization`,
 * `organization` has a
 *   field other than `cid` (such as the `uri` of a whole create or update result), or
 *   `organization.cid` is not a CID string. Nothing was sent.
 * @throws {@link ServiceAuthError} For organization writes through CGS (`{ repo }`), if the
 *   account's PDS refuses or fails to issue a service-auth token. Nothing was sent to CGS.
 * @throws {@link WriteRejectedError} If the PDS or CGS rejected the delete (HTTP 4xx), including
 *   `"InvalidSwap"` when `organization.cid` no longer matches or the repository is no longer at
 *   the `swapCommit` you passed, and HTTP 403 for a member who is not an admin when writing
 *   through CGS (calling again does not help until the account has the `admin` role). Nothing was
 *   deleted.
 * @throws {@link WriteOutcomeUnknownError} If no usable answer came back. Safe to call again only
 *   with `organization.cid`; see the remarks.
 * @throws {@link Error} If the client is not authenticated.
 *
 * @example
 * ```ts
 * import { deleteOrganization } from "@hypercerts-org/sdk/organization";
 *
 * // `context` comes from createSDKContext; `currentCid` is the CID of the organization you read earlier.
 * await deleteOrganization(context, { organization: { cid: currentCid } }); // omit the input to delete whatever is stored
 * ```
 *
 * @example Deleting an organization's record through the Certified Group Service
 * ```ts
 * import { deleteOrganization } from "@hypercerts-org/sdk/organization";
 *
 * // `context` was created with `cgs`, and the signed-in account is an admin of the group `orgDid`.
 * // This removes the group's organization record only, not the group or its account.
 * await deleteOrganization(context, undefined, { repo: orgDid });
 * ```
 *
 * @example Passing the whole create result throws
 * ```ts
 * import { deleteOrganization, updateOrganization } from "@hypercerts-org/sdk/organization";
 *
 * const updated = await updateOrganization(context, { legalName: "Phobjikha Conservation Society" });
 *
 * // Wrong: `updated` has a `uri`, which this function does not take, so this throws InvalidInputError.
 * await deleteOrganization(context, { organization: updated });
 *
 * // Right: pass only the CID.
 * await deleteOrganization(context, { organization: { cid: updated.cid } });
 * ```
 */
export const deleteOrganization = singletonDeleterOf<DeleteOrganizationInput>(
  "deleteOrganization",
  organization.main.$type,
  "organization",
);
