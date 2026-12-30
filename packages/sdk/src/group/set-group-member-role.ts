import { type DidString, l } from "@atproto/lex";
import { app } from "@hypercerts-org/certified-group-service";
import type { SDKContext } from "../context.js";
import { strictObject } from "../internal/input.js";
import type { AssignableGroupRole } from "./group-types.js";
import {
  assignableRoleInput,
  didInput,
  type GroupAction,
  mutationResponseFailure,
  parseGroupInput,
  sendGroup,
  startGroupCall,
} from "./shared.js";

const OPERATION = "setGroupMemberRole";
const method = app.certified.group.role.set.main;

const action: GroupAction = {
  lxm: method.nsid,
  changes: true,
  requiredRole: (repo) => `Only the owner of ${repo ?? "the group"} can change a member's role.`,
  change: ({ repo, memberDid }) =>
    `${memberDid ?? "the member"}'s role in ${repo ?? "the group"} was changed`,
};

const inputSchema = strictObject({
  repo: didInput,
  memberDid: didInput,
  role: assignableRoleInput,
});

// CGS bindings 0.3.1 type `updatedAt` as required, but the handler answers only `memberDid` and
// `role`. This schema accepts both shapes; the compatibility check stays local to this operation.
const responseSchema = l.object({
  memberDid: didInput,
  role: assignableRoleInput,
  updatedAt: l.optional(l.string({ format: "datetime" })),
});

/** The input of {@link setGroupMemberRole}. */
export interface SetGroupMemberRoleInput {
  /** The DID of the group whose member's role to change. A plain DID: the SDK validates and sends it as given, never looking it up. */
  repo: DidString;
  /** The DID of the existing member whose role to change. A plain DID: the SDK validates the DID format and sends it as given, never looking up the account. */
  memberDid: DidString;
  /** The new role: `"member"` or `"admin"`. `"owner"` cannot be assigned here. */
  role: AssignableGroupRole;
}

/** The result of {@link setGroupMemberRole}: the member's new role, as CGS confirmed it. */
export interface SetGroupMemberRoleResult {
  /** The member DID whose role was changed, as CGS returned it. */
  memberDid: DidString;
  /** The role CGS confirmed: `"member"` or `"admin"`. */
  role: AssignableGroupRole;
  /**
   * When the role changed, as an ISO 8601 date-time string, when CGS includes it in its response.
   *
   * @remarks
   * CGS `group-service` handlers answer only `memberDid` and `role`, so this field is usually
   * absent; the installed 0.3.1 bindings declare it required. The SDK accepts both response shapes
   * and returns `updatedAt` only when CGS sent a valid date-time.
   */
  updatedAt?: string | undefined;
}

/**
 * Changes the role of an existing group member to `"member"` or `"admin"`.
 *
 * @remarks
 * Only the group's owner can change roles; the Certified Group Service is the authority on that
 * and the SDK does not check it first. The call is one `app.certified.group.role.set` procedure
 * with `repo` on the querystring and in the body. A session context asks the account's PDS for a
 * fresh service-auth token (`aud` `<cgs.did>#certified_group_service`, `lxm` the method); an
 * API-key context sends the key's `X-API-Key` header, needs the RPC scope for this method, and
 * asks no PDS for a token.
 *
 * The input is validated before any request: `repo` and `memberDid` must be DIDs (not handles)
 * and `role` must be `"member"` or `"admin"`. Both are plain DIDs: the SDK sends them as given and
 * never resolves or looks them up; CGS checks that `repo` is a group it hosts and whether
 * `memberDid` is a member. The group's owner cannot be modified or promoted to owner here
 * (`CannotModifyOwner`, `CannotPromoteToOwner`), and ownership transfers are managed through CGS.
 *
 * Response handling: the installed Certified Group Service bindings (0.3.1) expect `updatedAt` in
 * the `role.set` response, but the handler answers only `{ memberDid, role }`. This operation
 * turns off the client's response validation for this one request and checks the response itself,
 * accepting either shape while validating that `memberDid` is a DID equal to the request, `role`
 * is `"member"` or `"admin"` equal to the requested role, and `updatedAt` (when present) is a
 * valid ISO 8601 date-time. If the response does not match, the call throws
 * {@link WriteOutcomeUnknownError} with `attempted` empty: CGS accepted the request, so the role
 * may have changed; check `listGroupMembers` before calling again. The SDK never retries a
 * mutation.
 *
 * @param context - The shared context from {@link createSDKContext}, with `cgs` configured and
 *   either an authenticated client or a CGS API key.
 * @param input - The group, the member DID and the new role. See {@link SetGroupMemberRoleInput}.
 * @returns The member DID, the confirmed role, and `updatedAt` when CGS returned it. See
 *   {@link SetGroupMemberRoleResult}.
 * @throws {@link InvalidInputError} If `input` has an unknown field, `repo` or `memberDid` is not a
 * DID, or `role` is not `"member"` or `"admin"`. Nothing was sent.
 * @throws {@link TypeError} If the context has no `cgs`. Nothing was sent.
 * @throws {@link Error} If the client is not authenticated. Nothing was sent.
 * @throws {@link ServiceAuthError} For a session context, if the account's PDS refuses or fails to
 * issue a service-auth token. The message names the required
 * `rpc:app.certified.group.role.set?aud=...#certified_group_service` scope. The request was not
 * sent to CGS.
 * @throws {@link WriteRejectedError} If CGS refused the request (HTTP 4xx), with `status` and
 * `code`. `attempted` is empty: no records were written. The message names the cause and next
 * step: for example HTTP 403 when the caller is not the owner, `MemberNotFound` for an account
 * that is not a member, `CannotModifyOwner` for the owner, or an API-key refusal naming the
 * non-secret `cgsk_<ref>` and the missing RPC scope.
 * @throws {@link WriteOutcomeUnknownError} If there was no usable answer from CGS (network
 * failure, 5xx, an unreadable response, or a response that does not match the request).
 * `attempted` is empty. The role may have changed; check with `listGroupMembers` before calling
 * again. The SDK does not retry.
 *
 * @example Promoting a member to admin
 * ```ts
 * import { setGroupMemberRole } from "@hypercerts-org/sdk/group";
 *
 * // `context` comes from createSDKContext({ client, cgs: { url } }); the signed-in account owns
 * // `groupDid`.
 * const result = await setGroupMemberRole(context, {
 *   repo: groupDid,
 *   memberDid: "did:plc:abc123",
 *   role: "admin",
 * });
 * console.log(result.role); // "admin"
 * ```
 *
 * @example Passing the owner role throws before any request
 * ```ts
 * import { setGroupMemberRole } from "@hypercerts-org/sdk/group";
 *
 * await setGroupMemberRole(context, { repo: groupDid, memberDid, role: "owner" });
 * // InvalidInputError: invalid input: Expected one of "member" or "admin" (got "owner") at $.role.
 * ```
 */
export async function setGroupMemberRole(
  context: SDKContext,
  input: SetGroupMemberRoleInput,
): Promise<SetGroupMemberRoleResult> {
  const call = startGroupCall(context, OPERATION, action);
  const parsed = parseGroupInput(OPERATION, inputSchema, input);
  // `validateResponse: false` keeps bindings 0.3.1 from rejecting the handler's response before
  // this operation can accept its `{ memberDid, role }` shape. The response is validated below.
  const body: unknown = await sendGroup(
    call,
    method,
    {
      params: { repo: parsed.repo },
      body: { repo: parsed.repo, memberDid: parsed.memberDid, role: parsed.role },
      validateResponse: false,
    },
    parsed.repo,
    { memberDid: parsed.memberDid },
  );
  const checked = responseSchema.safeValidate(body);
  if (!checked.success) {
    throw mutationResponseFailure(call, parsed.repo, checked, {
      memberDid: parsed.memberDid,
    });
  }
  const { memberDid, role, updatedAt } = checked.value;
  if (memberDid !== parsed.memberDid) {
    throw mutationResponseFailure(
      call,
      parsed.repo,
      new Error(`it answered for ${memberDid} instead of ${parsed.memberDid}`),
      { memberDid: parsed.memberDid },
    );
  }
  if (role !== parsed.role) {
    throw mutationResponseFailure(
      call,
      parsed.repo,
      new Error(`it returned role ${role} instead of ${parsed.role}`),
      { memberDid: parsed.memberDid },
    );
  }
  return {
    memberDid,
    role,
    ...(updatedAt === undefined ? {} : { updatedAt }),
  };
}
