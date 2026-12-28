import type { DidString } from "@atproto/lex";
import { app } from "@hypercerts-org/certified-group-service";
import type { SDKContext } from "../context.js";
import { strictObject } from "../internal/input.js";
import {
  didInput,
  type GroupAction,
  parseGroupInput,
  sendGroup,
  startGroupCall,
} from "./shared.js";

const OPERATION = "removeGroupMember";
const method = app.certified.group.member.remove.main;

const action: GroupAction = {
  lxm: method.nsid,
  changes: true,
  requiredRole: (repo) =>
    `Only an admin or owner of ${repo ?? "the group"} can remove another member; a member may remove themselves, and the owner cannot be removed.`,
  change: ({ repo, memberDid }) =>
    `${memberDid ?? "the member"} was removed from ${repo ?? "the group"}`,
};

const inputSchema = strictObject({
  repo: didInput,
  memberDid: didInput,
});

/** The input of {@link removeGroupMember}. */
export interface RemoveGroupMemberInput {
  /** The DID of the group to remove the member from. A plain DID: the SDK validates and sends it as given, never looking it up. */
  repo: DidString;
  /** The DID of the member to remove. A plain DID: the SDK validates the DID format and sends it as given, never looking up the account. */
  memberDid: DidString;
}

/**
 * Removes a member from a group.
 *
 * @remarks
 * The Certified Group Service is the authority on who may remove members: removing another member
 * needs the `admin` or `owner` role, while a plain member can remove themselves (leave the group).
 * The group's owner cannot be removed. The SDK does not check roles first. `repo` and `memberDid`
 * are plain DIDs: the SDK validates their DID format and sends them as given, never resolving or
 * looking them up; CGS checks that `repo` is a group it hosts and does not look up whether the
 * member account exists. The call is one `app.certified.group.member.remove` procedure with `repo`
 * on the querystring and in the body. A session context asks the account's PDS for a fresh
 * service-auth token (`aud` `<cgs.did>#certified_group_service`, `lxm` the method); an API-key
 * context sends the key's `X-API-Key` header, needs the RPC scope for this method, and asks no PDS
 * for a token.
 *
 * The input is validated before any request: `repo` and `memberDid` must be DIDs, not handles.
 * CGS decides whether the member exists (`MemberNotFound`), is the owner (`CannotRemoveOwner`) or
 * whether the caller may remove them (`Forbidden`). Nothing is retried. If CGS accepts the request
 * but answers with a response the SDK cannot use, the call throws {@link WriteOutcomeUnknownError}
 * with `attempted` empty; the member may have been removed, so check `listGroupMembers` before
 * calling again.
 *
 * @param context - The shared context from {@link createSDKContext}, with `cgs` configured and
 *   either an authenticated client or a CGS API key.
 * @param input - The group and the member DID to remove. See {@link RemoveGroupMemberInput}.
 * @returns Resolves when the member was removed. CGS answers this procedure with an empty object.
 * @throws {@link InvalidInputError} If `input` has an unknown field, or `repo` or `memberDid` is
 * not a DID. Nothing was sent.
 * @throws {@link TypeError} If the context has no `cgs`. Nothing was sent.
 * @throws {@link Error} If the client is not authenticated. Nothing was sent.
 * @throws {@link ServiceAuthError} For a session context, if the account's PDS refuses or fails to
 * issue a service-auth token. The message names the required
 * `rpc:app.certified.group.member.remove?aud=...#certified_group_service` scope. The request was
 * not sent to CGS.
 * @throws {@link WriteRejectedError} If CGS refused the request (HTTP 4xx), with `status` and
 * `code`. `attempted` is empty: no records were written. The message names the cause and next
 * step: for example `MemberNotFound`, `CannotRemoveOwner`, HTTP 403 for a caller removing another
 * member without the admin/owner role, or an API-key refusal naming the non-secret `cgsk_<ref>`
 * and the missing RPC scope.
 * @throws {@link WriteOutcomeUnknownError} If there was no usable answer from CGS (network
 * failure, 5xx or an unreadable response). `attempted` is empty. The member may have been removed;
 * check with `listGroupMembers` before calling again. The SDK does not retry.
 *
 * @example Removing a member as an admin or owner
 * ```ts
 * import { removeGroupMember } from "@hypercerts-org/sdk/group";
 *
 * // `context` comes from createSDKContext({ client, cgs: { url } }); the signed-in account is an
 * // admin or owner of `groupDid`.
 * await removeGroupMember(context, { repo: groupDid, memberDid: "did:plc:abc123" });
 * ```
 *
 * @example A member leaving the group by removing themselves
 * ```ts
 * import { removeGroupMember } from "@hypercerts-org/sdk/group";
 *
 * // The signed-in account is a plain member of `groupDid`; self-removal needs no admin role.
 * await removeGroupMember(context, { repo: groupDid, memberDid: myDid });
 * ```
 *
 * @example The owner cannot be removed
 * ```ts
 * import { removeGroupMember } from "@hypercerts-org/sdk/group";
 *
 * try {
 *   await removeGroupMember(context, { repo: groupDid, memberDid: ownerDid });
 * } catch (error) {
 *   // WriteRejectedError with code "CannotRemoveOwner" and the owner's DID in the message.
 * }
 * ```
 */
export async function removeGroupMember(
  context: SDKContext,
  input: RemoveGroupMemberInput,
): Promise<void> {
  const call = startGroupCall(context, OPERATION, action);
  const parsed = parseGroupInput(OPERATION, inputSchema, input);
  await sendGroup(
    call,
    method,
    {
      params: { repo: parsed.repo },
      body: { repo: parsed.repo, memberDid: parsed.memberDid },
    },
    parsed.repo,
    { memberDid: parsed.memberDid },
  );
}
