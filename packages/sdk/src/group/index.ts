// Entry point for @hypercerts-org/sdk/group.
//
// Membership and role helpers for groups managed by the Certified Group Service (CGS). They reuse
// the context's existing CGS configuration and credential (service-auth tokens per request, or an
// API key with `repo` on the query and in the body).

export {
  InvalidInputError,
  ServiceAuthError,
  WriteError,
  WriteOutcomeUnknownError,
  WriteRejectedError,
} from "../errors.js";
export type { AddGroupMemberInput, AddGroupMemberResult } from "./add-group-member.js";
export { addGroupMember } from "./add-group-member.js";
export type {
  AssignableGroupRole,
  GroupMember,
  GroupMembership,
  GroupRole,
} from "./group-types.js";
export type { ListGroupMembersInput, ListGroupMembersResult } from "./list-group-members.js";
export { listGroupMembers } from "./list-group-members.js";
export type {
  ListGroupMembershipsInput,
  ListGroupMembershipsResult,
} from "./list-group-memberships.js";
export { listGroupMemberships } from "./list-group-memberships.js";
export type { RemoveGroupMemberInput } from "./remove-group-member.js";
export { removeGroupMember } from "./remove-group-member.js";
export type {
  SetGroupMemberRoleInput,
  SetGroupMemberRoleResult,
} from "./set-group-member-role.js";
export { setGroupMemberRole } from "./set-group-member-role.js";
