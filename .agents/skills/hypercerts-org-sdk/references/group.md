# Group domain (`@hypercerts-org/sdk/group`)

Read [../SKILL.md](../SKILL.md) first for setup and error handling. Every example assumes `context` from `createSDKContext` with `cgs`.

Five helpers for groups managed by the Certified Group Service (CGS). They reuse the context's existing CGS configuration and credential: a fresh service-auth token per request for a session context, or the group's `X-API-Key` header for an API-key context on the four key-accessible operations (`listGroupMemberships` requires a session). Registration, ownership transfers and key management are not part of the SDK; use the CGS API or package directly for those.

| Operation | CGS method | Who may call it | Input |
| --------- | ---------- | ---------------- | ----- |
| `listGroupMemberships(context, input?)` | `app.certified.groups.membership.list` | a signed-in account (no API key) | `{ limit?, cursor? }`; sends no `repo` |
| `listGroupMembers(context, input)` | `app.certified.group.member.list` | a member of the group | `{ repo, limit?, cursor? }` |
| `addGroupMember(context, input)` | `app.certified.group.member.add` | an `admin` or `owner` | `{ repo, memberDid, role }` |
| `removeGroupMember(context, input)` | `app.certified.group.member.remove` | an `admin` or `owner` to remove another member; a member may remove themselves; not the `owner` | `{ repo, memberDid }` |
| `setGroupMemberRole(context, input)` | `app.certified.group.role.set` | the `owner` | `{ repo, memberDid, role }` |

`repo` and `memberDid` must be DIDs (`did:plc:...` or `did:web:...`), never handles. The assignable roles are only `"member"` and `"admin"`; `"owner"` is rejected with `TypeError` before any request. CGS is the authority on roles: the SDK does not check membership or roles before sending, and CGS refuses calls that lack the required role. A plain member can remove themselves (`removeGroupMember(context, { repo, memberDid: myDid })`) to leave a group; removing another member needs `admin` or `owner`.

`repo` and `memberDid` are **plain DIDs**: the SDK validates their DID format, sends them as given, and never resolves or looks them up (no DID document, account or group lookup). CGS checks that `repo` is a group it hosts and enforces the caller's role; for `memberDid`, CGS checks only the DID format (there is no account-existence lookup), so a well-formed DID for an account that does not exist is accepted.

## Examples

### Add and list members

```ts
import { addGroupMember, listGroupMembers } from "@hypercerts-org/sdk/group";

// `groupDid` is the group's DID; the signed-in account is an admin or owner of it.
const added = await addGroupMember(context, {
  repo: groupDid,
  memberDid: "did:plc:member123",
  role: "member", // or "admin"
});
console.log(added); // { memberDid, role, addedBy, addedAt }

const { items, cursor } = await listGroupMembers(context, { repo: groupDid, limit: 100 });
// items: [{ did, role, addedBy?, addedAt }, ...]; cursor: next page cursor or undefined
```

### Read memberships across groups

```ts
import { listGroupMemberships } from "@hypercerts-org/sdk/group";

// Needs a signed-in account (a context with an API key throws TypeError before any request).
let cursor: string | undefined;
do {
  const page = await listGroupMemberships(context, { limit: 100, cursor });
  for (const membership of page.items) {
    console.log(membership.groupDid, membership.role, membership.joinedAt); // role: member | admin | owner
  }
  cursor = page.cursor;
} while (cursor !== undefined);
```

### Promote and remove a member

```ts
import { removeGroupMember, setGroupMemberRole } from "@hypercerts-org/sdk/group";

// Only the group's owner can change roles.
const promoted = await setGroupMemberRole(context, {
  repo: groupDid,
  memberDid: "did:plc:member123",
  role: "admin",
});
console.log(promoted); // { memberDid: "did:plc:member123", role: "admin", updatedAt? }

await removeGroupMember(context, { repo: groupDid, memberDid: "did:plc:member123" });
```

A plain member can leave a group with the same helper, removing their own DID:

```ts
await removeGroupMember(context, { repo: groupDid, memberDid: myDid });
```

### With a CGS API key

```ts
import { createSDKContext } from "@hypercerts-org/sdk";
import { addGroupMember, listGroupMembers } from "@hypercerts-org/sdk/group";

const keyContext = createSDKContext({
  cgs: {
    url: "https://cgs.example.com",
    auth: { kind: "apiKey", key: process.env.CGS_API_KEY! },
  },
});

// The key needs the RPC scope (rpc:<method>) for app.certified.group.member.list and
// app.certified.group.member.add, and its member must have the admin or owner role for the add.
await listGroupMembers(keyContext, { repo: groupDid });
await addGroupMember(keyContext, { repo: groupDid, memberDid: "did:plc:member123", role: "member" });
```

Every procedure puts `repo` on the querystring and in the JSON body; `listGroupMembers` puts it on the querystring. A key request sends only `X-API-Key`, never `Authorization`, and never asks a PDS for a token. Errors name only the non-secret `cgsk_<ref>`.

## Scopes

With OAuth, the session needs one `rpc:` scope per CGS method it uses (full method name as `lxm`, `#certified_group_service` written `%23`):

```
rpc:app.certified.groups.membership.list?aud=did:web:cgs.example.com%23certified_group_service
rpc:app.certified.group.member.list?aud=did:web:cgs.example.com%23certified_group_service
rpc:app.certified.group.member.add?aud=did:web:cgs.example.com%23certified_group_service
rpc:app.certified.group.member.remove?aud=did:web:cgs.example.com%23certified_group_service
rpc:app.certified.group.role.set?aud=did:web:cgs.example.com%23certified_group_service
```

A context with a CGS API key needs the matching RPC scope `rpc:<method>` only for the key-accessible methods it calls: `listGroupMembers`, `addGroupMember`, `removeGroupMember` and `setGroupMemberRole` (for example `rpc:app.certified.group.member.add`), on top of its member's role. `listGroupMemberships` is session-only: it has no API-key scope and rejects an API-key context with `TypeError` before any request.

## Pagination

Both list operations return **one page**: `{ items, cursor? }`. Each page is one CGS request with its own fresh service-auth token (or key request). Pass the previous page's `cursor` as `cursor` to read the next page; stop when `cursor` is `undefined`. `limit` is an integer from 1 to 100; when omitted, the SDK does not set it and CGS applies its default page size of 50. The SDK does not loop or accumulate pages.

## `setGroupMemberRole` response shape

The installed `certified-group-service` bindings (0.3.1) require `updatedAt` in the `role.set` response, while the handler returns only `{ memberDid, role }`. The SDK accepts both shapes, validates that `memberDid` is a DID equal to the request, that `role` is `"member"` or `"admin"` equal to the request, and that `updatedAt` (when present) is a valid ISO 8601 date-time. `updatedAt` is omitted from the result when CGS did not send it. If the response does not match, the call throws `WriteOutcomeUnknownError`; the mutation is never retried, and the role may have changed, so check `listGroupMembers` before calling again.

## Input and result fields

| Field | Used by | Type | Notes |
| ----- | ------- | ---- | ----- |
| `repo` | list members, add, remove, set role | `string` (DID) | Required. Plain DID sent as given and never looked up by the SDK; not a handle. |
| `memberDid` | add, remove, set role | `string` (DID) | Required. Plain DID sent as given and never looked up by the SDK; CGS checks only the DID format and does not look up whether the account exists. |
| `role` | add, set role | `"member" \| "admin"` | Required. `"owner"` throws `TypeError`. |
| `limit` | both lists | `number` | Optional integer 1-100; omit it and the SDK leaves it unset, so CGS applies its default 50. |
| `cursor` | both lists | `string` | Optional, from the previous page. |

| Result | Fields |
| ------ | ------ |
| `listGroupMemberships` | `{ items: { groupDid, role, joinedAt }[], cursor? }` |
| `listGroupMembers` | `{ items: { did, role, addedBy?, addedAt }[], cursor? }` |
| `addGroupMember` | `{ memberDid, role, addedBy, addedAt }` |
| `removeGroupMember` | `void` |
| `setGroupMemberRole` | `{ memberDid, role, updatedAt? }` |

Unknown fields and malformed values throw `TypeError` before any request.

## Errors

These helpers throw the shared SDK errors from `@hypercerts-org/sdk/group` and the root entry. `attempted` is always empty: these calls write no records.

| Error | When | What to do |
| ----- | ---- | ---------- |
| `TypeError` | Unknown input field, non-DID `repo`/`memberDid`, role not `"member"` or `"admin"`, `limit` outside 1-100, missing `cgs`, or `listGroupMemberships` with an API-key context. | Fix the input or context; nothing was sent. |
| `Error` | No authenticated client, or a list got no usable answer (network failure, 5xx, unreadable response). | Sign in or call again; no change was made. |
| `ServiceAuthError` | The PDS failed `getServiceAuth` or returned a malformed token or one for a different account, service or method. The SDK did not send the CGS request for `lxm`. | Check the session’s `rpc:` scope if the token request failed. For a token mismatch, check the PDS and CGS configuration. |
| `WriteRejectedError` | CGS answered 4xx: `401` for an unknown/revoked key or an unaccepted session; `403` for a missing role, membership or API-key RPC scope; `400` (or other 4xx) with `MemberAlreadyExists`, `MemberNotFound`, `CannotRemoveOwner`, `CannotModifyOwner`, `CannotPromoteToOwner` or `InvalidRole`. | Read the message for the cause and next step; `status` and `code` are set. CGS is authoritative for roles. |
| `WriteOutcomeUnknownError` | A mutation got no usable answer or an unusable/mismatched response. | The change may have been applied. Check `listGroupMembers` before retrying; the SDK never retries a mutation. |

## Pitfalls

- `listGroupMemberships` never sends `repo` and requires a session; an API-key context throws `TypeError`. Use `listGroupMembers` for one group.
- `role: "owner"` is not assignable through the SDK. Ownership transfers stay on CGS.
- A plain member can remove themselves with `removeGroupMember`; removing another member needs `admin` or `owner`. The owner cannot be removed (`CannotRemoveOwner`), and `setGroupMemberRole` cannot modify the owner (`CannotModifyOwner`).
- Duplicate adds return `WriteRejectedError` with `code: "MemberAlreadyExists"`; call `setGroupMemberRole` to change the existing member's role.
- A list returns one page, not all members. Loop on `cursor` yourself; each page is a separate request and token.
- `WriteRejectedError` messages for API-key refusals name only `cgsk_<ref>`; the secret is never in a message.
- An API key's effective permissions are its RPC scopes intersected with its member's current role; demoting the member caps the key immediately.
