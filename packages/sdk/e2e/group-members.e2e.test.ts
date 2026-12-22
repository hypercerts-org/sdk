import type { DidString } from "@atproto/lex";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  addGroupMember,
  type GroupMembership,
  listGroupMembers,
  listGroupMemberships,
  removeGroupMember,
  setGroupMemberRole,
  WriteRejectedError,
} from "../src/group/index.js";
import type { SDKContext } from "../src/index.js";
import { readE2eEnv } from "./env.js";
import { unique } from "./fixtures.js";
import { CGS_SERVICE_ID, claimsOf, registerGroup, watchCgs } from "./group.js";
import { type Account, loginAs } from "./session.js";

// Every test here changes group membership through a real Certified Group Service (CGS) in the
// sandbox, with the SDK's own group helpers and the service-auth tokens it asks the PDS for.
// `owner` (user1) registers each group; `member` (user2) is added, promoted and removed.
let owner: Account;
let member: Account;
beforeAll(async () => {
  owner = await loginAs("user1");
  member = await loginAs("user2");
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const MEMBER_ADD = "app.certified.group.member.add";
const MEMBER_LIST = "app.certified.group.member.list";
const MEMBER_REMOVE = "app.certified.group.member.remove";
const ROLE_SET = "app.certified.group.role.set";
const MEMBERSHIP_LIST = "app.certified.groups.membership.list";

/** Finds one group in the account's memberships, reading pages until it turns up. */
async function findMembership(
  context: SDKContext,
  groupDid: DidString,
): Promise<GroupMembership | undefined> {
  let cursor: string | undefined;
  for (let pages = 0; pages < 100; pages += 1) {
    const page = await listGroupMemberships(context, {
      limit: 100,
      ...(cursor === undefined ? {} : { cursor }),
    });
    const found = page.items.find((item) => item.groupDid === groupDid);
    if (found !== undefined) return found;
    if (page.cursor === undefined) return undefined;
    cursor = page.cursor;
  }
  throw new Error("findMembership: read 100 pages without reaching the end");
}

describe("@hypercerts-org/sdk/group through a real CGS", () => {
  it("an owner adds, paginates, promotes and removes a member", async () => {
    const groupDid = await registerGroup(owner, unique("sdk-e2e-group", "-"));
    const requests = watchCgs();

    const added = await addGroupMember(owner.context, {
      repo: groupDid,
      memberDid: member.did,
      role: "member",
    });
    expect(added).toMatchObject({
      memberDid: member.did,
      role: "member",
      addedBy: owner.did,
    });

    // A new group has two members: the owner and the added member. Read them one per page.
    const firstPage = await listGroupMembers(owner.context, { repo: groupDid, limit: 1 });
    expect(firstPage.items).toHaveLength(1);
    expect(firstPage.cursor).toBeDefined();
    const secondPage = await listGroupMembers(owner.context, {
      repo: groupDid,
      limit: 1,
      ...(firstPage.cursor === undefined ? {} : { cursor: firstPage.cursor }),
    });
    expect(secondPage.items).toHaveLength(1);
    expect(secondPage.cursor).toBeUndefined();
    const members = [...firstPage.items, ...secondPage.items];
    expect(members.find((entry) => entry.did === owner.did)?.role).toBe("owner");
    expect(members.find((entry) => entry.did === member.did)?.role).toBe("member");

    const membership = await findMembership(member.context, groupDid);
    expect(membership).toMatchObject({ groupDid, role: "member" });

    const promoted = await setGroupMemberRole(owner.context, {
      repo: groupDid,
      memberDid: member.did,
      role: "admin",
    });
    expect(promoted).toMatchObject({ memberDid: member.did, role: "admin" });
    // The handler answers { memberDid, role }; updatedAt is optional in the result.
    expect("updatedAt" in promoted ? typeof promoted.updatedAt : "string").toBe("string");

    const afterPromote = await listGroupMembers(owner.context, { repo: groupDid });
    expect(afterPromote.items.find((entry) => entry.did === member.did)?.role).toBe("admin");
    expect(afterPromote.cursor).toBeUndefined();

    await removeGroupMember(owner.context, { repo: groupDid, memberDid: member.did });
    const afterRemove = await listGroupMembers(owner.context, { repo: groupDid });
    expect(afterRemove.items.map((entry) => entry.did)).toEqual([owner.did]);

    const refused = await listGroupMembers(member.context, { repo: groupDid }).catch(
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(WriteRejectedError);
    expect(refused).toMatchObject({ status: 403 });

    // Every request carried a fresh service-auth token for its own method and the CGS audience.
    const cgsAud = `${readE2eEnv().cgs.did}#${CGS_SERVICE_ID}`;
    for (const request of requests) {
      expect(request.apiKey).toBe("");
      expect(claimsOf(request.token)).toMatchObject({ aud: cgsAud, lxm: request.nsid });
    }
    expect(requests.filter((request) => request.nsid === MEMBER_ADD)).toHaveLength(1);
    expect(requests.filter((request) => request.nsid === ROLE_SET)).toHaveLength(1);
    expect(requests.filter((request) => request.nsid === MEMBER_REMOVE)).toHaveLength(1);
    expect(
      requests.filter((request) => request.nsid === MEMBER_LIST).length,
    ).toBeGreaterThanOrEqual(4);
    expect(
      requests.filter((request) => request.nsid === MEMBERSHIP_LIST).length,
    ).toBeGreaterThanOrEqual(1);
    expect(new Set(requests.map((request) => request.token)).size).toBe(requests.length);
  });

  it("lets a plain member leave a group by removing themselves", async () => {
    const groupDid = await registerGroup(owner, unique("sdk-e2e-leave", "-"));
    await addGroupMember(owner.context, {
      repo: groupDid,
      memberDid: member.did,
      role: "member",
    });
    const requests = watchCgs();

    await removeGroupMember(member.context, { repo: groupDid, memberDid: member.did });
    vi.unstubAllGlobals();

    expect(requests).toHaveLength(1);
    const request = requests[0];
    expect(request?.nsid).toBe(MEMBER_REMOVE);
    expect(claimsOf(request?.token ?? "")).toMatchObject({
      iss: member.did,
      aud: `${readE2eEnv().cgs.did}#${CGS_SERVICE_ID}`,
      lxm: MEMBER_REMOVE,
    });
    const after = await listGroupMembers(owner.context, { repo: groupDid });
    expect(after.items.map((entry) => entry.did)).toEqual([owner.did]);
  });
});
