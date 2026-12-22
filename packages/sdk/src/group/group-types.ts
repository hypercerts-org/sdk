import type { DidString } from "@atproto/lex";

/**
 * A role a member holds in a group, as the Certified Group Service reports it.
 *
 * @remarks
 * `owner` is the group's owner. Only the owner can change roles, and the owner's own role cannot be
 * changed through this SDK. The SDK never assigns `owner`: {@link AssignableGroupRole} is the set
 * of roles that `addGroupMember` and `setGroupMemberRole` accept.
 */
export type GroupRole = "member" | "admin" | "owner";

/**
 * A role that `addGroupMember` and `setGroupMemberRole` can assign: `"member"` or `"admin"`.
 *
 * @remarks
 * The Certified Group Service is the authority on roles: it rejects a role change the signed-in
 * account's role does not allow, and only an owner can promote or demote members. Ownership
 * transfers are not part of the SDK.
 */
export type AssignableGroupRole = "member" | "admin";

/** One group the signed-in account belongs to, as returned by `listGroupMemberships`. */
export interface GroupMembership {
  /** The group's repository DID. */
  groupDid: DidString;
  /** The signed-in account's role in the group: `"member"`, `"admin"` or `"owner"`. */
  role: GroupRole;
  /** When the account joined the group, as an ISO 8601 date-time string. */
  joinedAt: string;
}

/** One member of a group, as returned by `listGroupMembers`. */
export interface GroupMember {
  /** The member account's DID. */
  did: DidString;
  /** The member's role in the group: `"member"`, `"admin"` or `"owner"`. */
  role: GroupRole;
  /** The DID of the account that added the member, when CGS reports it. */
  addedBy?: DidString | undefined;
  /** When the member was added, as an ISO 8601 date-time string. */
  addedAt: string;
}
