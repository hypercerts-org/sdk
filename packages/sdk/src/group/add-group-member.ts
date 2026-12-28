import type { DidString } from "@atproto/lex";
import { app } from "@hypercerts-org/certified-group-service";
import type { SDKContext } from "../context.js";
import { strictObject } from "../internal/input.js";
import type { AssignableGroupRole } from "./group-types.js";
import {
  assignableRoleInput,
  didInput,
  type GroupAction,
  parseGroupInput,
  sendGroup,
  startGroupCall,
} from "./shared.js";

const OPERATION = "addGroupMember";
const method = app.certified.group.member.add.main;

const action: GroupAction = {
  lxm: method.nsid,
  changes: true,
  requiredRole: (repo) => `Only an admin or owner of ${repo ?? "the group"} can add a member.`,
  change: ({ repo, memberDid }) =>
    `${memberDid ?? "the member"} was added to ${repo ?? "the group"}`,
};

const inputSchema = strictObject({
  repo: didInput,
  memberDid: didInput,
  role: assignableRoleInput,
});

/** The input of {@link addGroupMember}. */
export interface AddGroupMemberInput {
  /** The DID of the group to add the member to. A plain DID: the SDK validates and sends it as given, never looking it up. */
  repo: DidString;
  /** The account's DID. A plain DID: the SDK validates the DID format and sends it as given, never looking up the account. CGS also checks only the DID format, so a well-formed DID for an account that does not exist is accepted. */
  memberDid: DidString;
  /** The role to give the new member: `"member"` or `"admin"`. `"owner"` cannot be assigned here. */
  role: AssignableGroupRole;
}

/** The result of {@link addGroupMember}: the member as the Certified Group Service stored it. */
export interface AddGroupMemberResult {
  /** The member DID that was added, as the Certified Group Service returned it. */
  memberDid: DidString;
  /** The role that was assigned: `"member"` or `"admin"`. */
  role: AssignableGroupRole;
  /** The DID of the account that added the member (the signed-in account or the key's member). */
  addedBy: DidString;
  /** When the member was added, as an ISO 8601 date-time string. */
  addedAt: string;
}

/**
 * Adds an account to a group with the `"member"` or `"admin"` role.
 *
 * @remarks
 * The Certified Group Service is the authority on who may add members: an admin or the owner must
 * make the call, and the SDK does not check the caller's role first. The call is one
 * `app.certified.group.member.add` procedure with `repo` on the querystring and in the body. A
 * session context asks the account's PDS for a fresh service-auth token (`aud`
 * `<cgs.did>#certified_group_service`, `lxm` the method); an API-key context sends the key's
 * `X-API-Key` header, needs the RPC scope for this method, and asks no PDS for a token.
 *
 * The input is validated before any request: `repo` and `memberDid` must be DIDs (not handles) and
 * `role` must be `"member"` or `"admin"`. Both are plain DIDs: the SDK sends them as given and
 * never resolves or looks them up; CGS checks that `repo` is a group it hosts and validates
 * `memberDid` by format only, without looking up whether that account exists. CGS decides whether
 * the account is already a member
 * (`MemberAlreadyExists`), whether the caller's role allows the add (`Forbidden`), and whether it
 * accepts the role. Nothing is retried. If CGS accepts the request but answers with a response the
 * SDK cannot use, the call throws {@link WriteOutcomeUnknownError} with `attempted` empty; the
 * member may have been added, so check `listGroupMembers` before calling again.
 *
 * @param context - The shared context from {@link createSDKContext}, with `cgs` configured and
 *   either an authenticated client or a CGS API key.
 * @param input - The group, the member DID and the role to assign. See {@link AddGroupMemberInput}.
 * @returns The added member as CGS stored it: `memberDid`, `role`, `addedBy` and `addedAt`. See
 *   {@link AddGroupMemberResult}.
 * @throws {@link InvalidInputError} If `input` has an unknown field, `repo` or `memberDid` is not a
 * DID, or `role` is not `"member"` or `"admin"`. Nothing was sent.
 * @throws {@link TypeError} If the context has no `cgs`. Nothing was sent.
 * @throws {@link Error} If the client is not authenticated. Nothing was sent.
 * @throws {@link ServiceAuthError} For a session context, if the account's PDS refuses or fails to
 * issue a service-auth token. The message names the required
 * `rpc:app.certified.group.member.add?aud=...#certified_group_service` scope. The request was not
 * sent to CGS.
 * @throws {@link WriteRejectedError} If CGS refused the request (HTTP 4xx), with `status` and
 * `code`. `attempted` is empty: no records were written. The message names the cause and next
 * step: for example `MemberAlreadyExists` suggests `setGroupMemberRole`, HTTP 403 names the
 * admin/owner role requirement, and API-key refusals name only the non-secret `cgsk_<ref>` and the
 * missing RPC scope.
 * @throws {@link WriteOutcomeUnknownError} If there was no usable answer from CGS (network
 * failure, 5xx or an unreadable response). `attempted` is empty. The member may have been added;
 * check with `listGroupMembers` before calling again. The SDK does not retry.
 *
 * @example Adding a member as an admin or owner
 * ```ts
 * import { addGroupMember } from "@hypercerts-org/sdk/group";
 *
 * // `context` comes from createSDKContext({ client, cgs: { url } }); the signed-in account is an
 * // admin or owner of `groupDid`.
 * const member = await addGroupMember(context, {
 *   repo: groupDid,
 *   memberDid: "did:plc:abc123",
 *   role: "member",
 * });
 * console.log(member.role); // "member"
 * ```
 *
 * @example Adding a member with an API-key context
 * ```ts
 * import { addGroupMember } from "@hypercerts-org/sdk/group";
 *
 * // `keyContext` was created with cgs.auth: { kind: "apiKey", key }. The key needs the RPC scope
 * // for app.certified.group.member.add and its member must hold the admin or owner role.
 * await addGroupMember(keyContext, {
 *   repo: groupDid,
 *   memberDid: "did:plc:abc123",
 *   role: "admin",
 * });
 * ```
 *
 * @example Passing the owner role throws before any request
 * ```ts
 * import { addGroupMember } from "@hypercerts-org/sdk/group";
 *
 * await addGroupMember(context, { repo: groupDid, memberDid, role: "owner" });
 * // InvalidInputError: invalid input: Expected one of "member" or "admin" (got "owner") at $.role.
 * ```
 */
export async function addGroupMember(
  context: SDKContext,
  input: AddGroupMemberInput,
): Promise<AddGroupMemberResult> {
  const call = startGroupCall(context, OPERATION, action);
  const parsed = parseGroupInput(OPERATION, inputSchema, input);
  const body = await sendGroup(
    call,
    method,
    {
      params: { repo: parsed.repo },
      body: { repo: parsed.repo, memberDid: parsed.memberDid, role: parsed.role },
    },
    parsed.repo,
    { memberDid: parsed.memberDid },
  );
  return {
    memberDid: body.memberDid,
    role: body.role as AssignableGroupRole,
    addedBy: body.addedBy,
    addedAt: body.addedAt,
  };
}
