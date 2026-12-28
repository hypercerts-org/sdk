import { app } from "@hypercerts-org/certified-group-service";
import type { SDKContext } from "../context.js";
import { strictObject } from "../internal/input.js";
import type { GroupMembership, GroupRole } from "./group-types.js";
import {
  type GroupAction,
  paginationFields,
  paginationParams,
  parseGroupInput,
  sendGroup,
  startGroupCall,
} from "./shared.js";

const OPERATION = "listGroupMemberships";
const method = app.certified.groups.membership.list.main;

const action: GroupAction = {
  lxm: method.nsid,
  changes: false,
  requiredRole: () => "Only a signed-in account can list its group memberships.",
  reading: "the memberships",
};

const inputSchema = strictObject(paginationFields);

/** The input of {@link listGroupMemberships}. */
export interface ListGroupMembershipsInput {
  /**
   * The maximum number of memberships to return in this page, from 1 to 100. Omit it and the SDK
   * does not set a limit; the Certified Group Service applies its default page size of 50. The SDK
   * does not fetch more pages itself.
   */
  limit?: number | undefined;
  /** The `cursor` from the previous page. Omit it for the first page. */
  cursor?: string | undefined;
}

/** One page of {@link listGroupMemberships}. */
export interface ListGroupMembershipsResult {
  /** The memberships in this page, in the order the Certified Group Service returned them. */
  items: readonly GroupMembership[];
  /**
   * The cursor to pass as `input.cursor` for the next page, or absent when this is the last page.
   */
  cursor?: string | undefined;
}

/**
 * Lists the groups the signed-in account belongs to, across groups on the context's Certified
 * Group Service, one page at a time.
 *
 * @remarks
 * Requires a signed-in account (`client` on the context with service-auth CGS), because the
 * Certified Group Service answers from the service-auth token's account. A context that
 * authenticates with an API key has no account and throws a {@link TypeError} before any request.
 * This call sends no `repo` parameter: it is not scoped to one group.
 *
 * Each page is one `app.certified.groups.membership.list` request with a fresh service-auth token
 * (`aud` `<cgs.did>#certified_group_service`, `lxm` the method). The call does not loop: pass
 * `input.cursor` from the previous page as `cursor` to read the next page, and stop when `cursor`
 * is absent. The Certified Group Service decides which groups and roles are returned.
 *
 * @param context - The shared context from {@link createSDKContext}, with an authenticated client
 *   and `cgs` configured. An API-key context is rejected.
 * @param input - Optional pagination: `limit` (1-100) and `cursor`. When `limit` is omitted the SDK
 *   leaves it unset and the service applies its default of 50. See
 *   {@link ListGroupMembershipsInput}.
 * @returns One page of memberships as `items`, with the `cursor` for the next page when there is
 * one. See {@link ListGroupMembershipsResult}.
 * @throws {@link InvalidInputError} If `input` has an unknown field, `limit` is not an integer from
 * 1 to 100, or `cursor` is not a string. Nothing was sent.
 * @throws {@link TypeError} If the context has no `cgs`, or uses a CGS API key instead of a
 * signed-in account. Nothing was sent.
 * @throws {@link Error} If the context's client is not authenticated, or the Certified Group
 * Service gave no usable answer (network failure, 5xx or an unreadable response). No change was
 * made; call again to read the page.
 * @throws {@link ServiceAuthError} If the account's PDS refuses or fails to issue a service-auth
 * token. The message names the required `rpc:app.certified.groups.membership.list?aud=...#certified_group_service`
 * scope. Nothing was sent. This operation is session-only: an API-key context cannot call it and
 * there is no API-key scope for it.
 * @throws {@link WriteRejectedError} If the Certified Group Service refused the request (HTTP 4xx),
 * with `status` and `code`. `attempted` is empty: this call writes no records. The message names
 * the cause and what to check.
 *
 * @example Reading the signed-in account's groups one page at a time
 * ```ts
 * import { listGroupMemberships } from "@hypercerts-org/sdk/group";
 *
 * // `context` comes from createSDKContext({ client, cgs: { url } }).
 * let cursor: string | undefined;
 * const groups = [];
 * do {
 *   const page = await listGroupMemberships(context, { limit: 100, cursor });
 *   groups.push(...page.items);
 *   cursor = page.cursor;
 * } while (cursor !== undefined);
 * // Each item is { groupDid, role, joinedAt }; role is "member", "admin" or "owner".
 * ```
 */
export async function listGroupMemberships(
  context: SDKContext,
  input: ListGroupMembershipsInput = {},
): Promise<ListGroupMembershipsResult> {
  const call = startGroupCall(context, OPERATION, action, { sessionOnly: true });
  const parsed = parseGroupInput(OPERATION, inputSchema, input);
  const body = await sendGroup(call, method, { params: paginationParams(parsed) }, undefined);
  return {
    items: body.groups.map((group) => ({
      groupDid: group.groupDid,
      role: group.role as GroupRole,
      joinedAt: group.joinedAt,
    })),
    ...(body.cursor === undefined ? {} : { cursor: body.cursor }),
  };
}
