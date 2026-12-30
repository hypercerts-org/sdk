import type { DidString } from "@atproto/lex";
import { app } from "@hypercerts-org/certified-group-service";
import type { SDKContext } from "../context.js";
import { strictObject } from "../internal/input.js";
import type { GroupMember, GroupRole } from "./group-types.js";
import {
  didInput,
  type GroupAction,
  paginationFields,
  paginationParams,
  parseGroupInput,
  sendGroup,
  startGroupCall,
} from "./shared.js";

const OPERATION = "listGroupMembers";
const method = app.certified.group.member.list.main;

const action: GroupAction = {
  lxm: method.nsid,
  changes: false,
  requiredRole: (repo) => `Only a member of ${repo ?? "the group"} can list its members.`,
  reading: "the group's members",
};

const inputSchema = strictObject({
  repo: didInput,
  ...paginationFields,
});

/** The input of {@link listGroupMembers}. */
export interface ListGroupMembersInput {
  /** The DID of the group whose members to list. A plain DID: the SDK validates and sends it as given, never looking it up. Required. */
  repo: DidString;
  /**
   * The maximum number of members to return in this page, from 1 to 100. Omit it and the SDK does
   * not set a limit; the Certified Group Service applies its default page size of 50. The SDK does
   * not fetch more pages itself.
   */
  limit?: number | undefined;
  /** The `cursor` from the previous page. Omit it for the first page. */
  cursor?: string | undefined;
}

/** One page of {@link listGroupMembers}. */
export interface ListGroupMembersResult {
  /** The members in this page, in the order the Certified Group Service returned them. */
  items: readonly GroupMember[];
  /**
   * The cursor to pass as `input.cursor` for the next page, or absent when this is the last page.
   */
  cursor?: string | undefined;
}

/**
 * Lists the members and roles of one group, one page at a time.
 *
 * @remarks
 * `repo` is a plain DID: the SDK validates its DID format and sends it as given, never resolving or
 * looking up the group; the Certified Group Service checks that it hosts the group. The signed-in
 * account, or the member who created the API key, must be a member of the group; CGS checks that
 * and the SDK does not pre-check it. The call is one
 * `app.certified.group.member.list` request with `repo` on the querystring and a fresh
 * service-auth token (`aud` `<cgs.did>#certified_group_service`, `lxm` the method) for a session,
 * or the context's API key and no token request for an API-key context.
 *
 * Each page is one request. Pass `input.cursor` from the previous page as `cursor` to read the
 * next page, and stop when `cursor` is absent. The Certified Group Service decides which roles
 * exist and returns them.
 *
 * @param context - The shared context from {@link createSDKContext}, with `cgs` configured and
 *   either an authenticated client or a CGS API key.
 * @param input - The group DID and optional pagination: `limit` (1-100) and `cursor`. When
 *   `limit` is omitted the SDK leaves it unset and the service applies its default of 50. See
 *   {@link ListGroupMembersInput}.
 * @returns One page of members as `items`, with the `cursor` for the next page when there is one.
 *   See {@link ListGroupMembersResult}.
 * @throws {@link InvalidInputError} If `input` has an unknown field, `repo` is not a DID (handles
 * are not accepted), `limit` is not an integer from 1 to 100, or `cursor` is not a string. Nothing
 * was sent.
 * @throws {@link TypeError} If the context has no `cgs`. Nothing was sent.
 * @throws {@link Error} If the client is not authenticated, or the Certified Group Service gave no
 * usable answer (network failure, 5xx or an unreadable response). No change was made; call again
 * to read the page.
 * @throws {@link ServiceAuthError} For a session context, if the account's PDS refuses or fails to
 * issue a service-auth token. The message names the required
 * `rpc:app.certified.group.member.list?aud=...#certified_group_service` scope. Nothing was sent.
 * @throws {@link WriteRejectedError} If the Certified Group Service refused the request (HTTP 4xx),
 * with `status` and `code`: for example HTTP 403 when the caller is not a member of the group, or
 * HTTP 401 for a key that is unknown, revoked or for another group. `attempted` is empty: this
 * call writes no records. The message names the cause and what to check.
 *
 * @example Reading a group's members
 * ```ts
 * import { listGroupMembers } from "@hypercerts-org/sdk/group";
 *
 * // `context` comes from createSDKContext; `groupDid` is the group's DID.
 * const { items, cursor } = await listGroupMembers(context, { repo: groupDid, limit: 100 });
 * // Each item is { did, role, addedBy?, addedAt }; role is "member", "admin" or "owner".
 * if (cursor !== undefined) {
 *   const next = await listGroupMembers(context, { repo: groupDid, limit: 100, cursor });
 * }
 * ```
 *
 * @example Reading a group's members with an API-key context
 * ```ts
 * import { listGroupMembers } from "@hypercerts-org/sdk/group";
 *
 * // `keyContext` was created with cgs.auth: { kind: "apiKey", key } and needs the RPC scope for
 * // app.certified.group.member.list.
 * const { items } = await listGroupMembers(keyContext, { repo: groupDid });
 * ```
 */
export async function listGroupMembers(
  context: SDKContext,
  input: ListGroupMembersInput,
): Promise<ListGroupMembersResult> {
  const call = startGroupCall(context, OPERATION, action);
  const parsed = parseGroupInput(OPERATION, inputSchema, input);
  const body = await sendGroup(
    call,
    method,
    { params: { repo: parsed.repo, ...paginationParams(parsed) } },
    parsed.repo,
  );
  return {
    items: body.members.map((member) => ({
      did: member.did,
      role: member.role as GroupRole,
      ...(member.addedBy === undefined ? {} : { addedBy: member.addedBy }),
      addedAt: member.addedAt,
    })),
    ...(body.cursor === undefined ? {} : { cursor: body.cursor }),
  };
}
