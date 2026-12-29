import { Client, type DidString } from "@atproto/lex";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRights } from "../activity/index.js";
import { createSDKContext } from "../context.js";
import { ServiceAuthError, WriteOutcomeUnknownError, WriteRejectedError } from "../errors.js";
import {
  CGS_AUD,
  CGS_DID,
  CGS_URL,
  fakeCgs,
  fakeServiceToken,
  ORG,
} from "../test-utils/fake-cgs.js";
import { DID, json } from "../test-utils/fake-pds.js";
import {
  addGroupMember,
  listGroupMembers,
  listGroupMemberships,
  removeGroupMember,
  setGroupMemberRole,
} from "./index.js";

const repo = ORG as DidString;
const MEMBER = "did:plc:member222" as DidString;
const OTHER = "did:plc:other333" as DidString;
const THIRD_GROUP = "did:plc:thirdgroup444" as DidString;
const KEY = "cgsk_ref123.s3cr3tS3cr3tValue";
const SECRET = "s3cr3tS3cr3tValue";
const rights = {
  rightsName: "CC BY 4.0",
  rightsType: "CC-BY",
  rightsDescription: "Free to share and adapt with attribution.",
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("group membership lists", () => {
  it("listGroupMembers returns one page with its cursor and a fresh token per page", async () => {
    const cgs = fakeCgs({
      groups: {
        [ORG]: {
          [DID]: "owner",
          [MEMBER]: "member",
          [OTHER]: "admin",
        },
      },
    });

    const first = await listGroupMembers(cgs.context, { repo, limit: 2 });
    const second = await listGroupMembers(cgs.context, {
      repo,
      limit: 2,
      ...(first.cursor === undefined ? {} : { cursor: first.cursor }),
    });

    expect(first.items.map((item) => item.did)).toEqual([DID, MEMBER]);
    expect(first.items.map((item) => item.role)).toEqual(["owner", "member"]);
    expect(first.cursor).toBe("2");
    expect(second.items.map((item) => item.did)).toEqual([OTHER]);
    expect(second.cursor).toBeUndefined();
    expect(cgs.requests.map((request) => request.method)).toEqual([
      "app.certified.group.member.list",
      "app.certified.group.member.list",
    ]);
    expect(cgs.requests[0]?.params).toEqual({ repo: ORG, limit: "2" });
    expect(cgs.requests[1]?.params).toEqual({ repo: ORG, limit: "2", cursor: "2" });
    expect(cgs.tokens.map(({ aud, lxm }) => [aud, lxm])).toEqual([
      [CGS_AUD, "app.certified.group.member.list"],
      [CGS_AUD, "app.certified.group.member.list"],
    ]);
    expect(new Set(cgs.tokens.map(({ jti }) => jti)).size).toBe(2);
    expect(cgs.calls.filter((call) => call.startsWith("account "))).toHaveLength(2);
  });

  it("listGroupMemberships returns one page with its cursor, sends no repo, and uses a fresh token per page", async () => {
    const cgs = fakeCgs({
      groups: {
        [ORG]: { [DID]: "owner" },
        [THIRD_GROUP]: { [DID]: "member" },
        [OTHER]: {},
      },
    });

    const first = await listGroupMemberships(cgs.context, { limit: 1 });
    const second = await listGroupMemberships(cgs.context, {
      limit: 1,
      ...(first.cursor === undefined ? {} : { cursor: first.cursor }),
    });

    expect(first.items).toEqual([
      { groupDid: ORG, role: "owner", joinedAt: "2024-01-01T00:00:00.000Z" },
    ]);
    expect(first.cursor).toBe("1");
    expect(second.items).toEqual([
      { groupDid: THIRD_GROUP, role: "member", joinedAt: "2024-01-01T00:00:00.000Z" },
    ]);
    expect(second.cursor).toBeUndefined();
    expect(cgs.requests.map((request) => request.method)).toEqual([
      "app.certified.groups.membership.list",
      "app.certified.groups.membership.list",
    ]);
    expect(cgs.requests[0]?.params).toEqual({ limit: "1" });
    expect(cgs.requests[1]?.params).toEqual({ limit: "1", cursor: "1" });
    expect(cgs.requests.every((request) => request.params.repo === undefined)).toBe(true);
    expect(cgs.tokens.map(({ aud, lxm }) => [aud, lxm])).toEqual([
      [CGS_AUD, "app.certified.groups.membership.list"],
      [CGS_AUD, "app.certified.groups.membership.list"],
    ]);
    expect(new Set(cgs.tokens.map(({ jti }) => jti)).size).toBe(2);
  });

  it("listGroupMemberships sends no repo when called without input", async () => {
    const cgs = fakeCgs({ groups: { [ORG]: { [DID]: "owner" } } });

    await listGroupMemberships(cgs.context);

    expect(cgs.requests).toHaveLength(1);
    expect(cgs.requests[0]?.params.repo).toBeUndefined();
  });

  it("listGroupMemberships rejects an API-key context before any request", async () => {
    const cgs = fakeCgs({
      apiKey: KEY,
      groups: { [ORG]: { [DID]: "owner" } },
    });

    const error = await listGroupMemberships(cgs.context).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toContain("needs a signed-in account");
    expect((error as Error).message).toContain("API key");
    expect(cgs.requests).toEqual([]);
    expect(cgs.tokens).toEqual([]);
  });

  it("listGroupMemberships refuses an unauthenticated client before any request", async () => {
    const requests: string[] = [];
    const client = new Client({
      fetchHandler: (path) => {
        requests.push(path);
        return Promise.resolve(json(500, { error: "InternalServerError" }));
      },
    });
    const context = createSDKContext({
      client,
      cgs: { url: CGS_URL, did: CGS_DID },
    });

    const error = await listGroupMemberships(context).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("not authenticated");
    expect(requests).toEqual([]);
  });

  it("never queries memberships with another account's token", async () => {
    const lxm = "app.certified.groups.membership.list";
    const token = fakeServiceToken({ iss: OTHER, aud: CGS_AUD, lxm });
    const cgs = fakeCgs({ refuseServiceAuth: () => json(200, { token }) });

    await expect(listGroupMemberships(cgs.context)).rejects.toBeInstanceOf(ServiceAuthError);
    expect(cgs.requests).toEqual([]);
  });

  it("reports a 403 from listGroupMembers as an actionable WriteRejectedError", async () => {
    const cgs = fakeCgs({ groups: { [ORG]: { [OTHER]: "owner" } } });

    const error = await listGroupMembers(cgs.context, { repo }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error).toMatchObject({ status: 403, code: "Forbidden", attempted: [] });
    expect((error as Error).message).toContain("app.certified.group.member.list");
    expect((error as Error).message).toContain(`Only a member of ${ORG}`);
  });
});

describe("group membership mutations", () => {
  it("adds, promotes, lists and removes a member, with the exact method and audience on every request", async () => {
    const cgs = fakeCgs({ groups: { [ORG]: { [DID]: "owner" } } });

    const added = await addGroupMember(cgs.context, {
      repo,
      memberDid: MEMBER,
      role: "member",
    });
    const promoted = await setGroupMemberRole(cgs.context, {
      repo,
      memberDid: MEMBER,
      role: "admin",
    });
    const listed = await listGroupMembers(cgs.context, { repo });
    await removeGroupMember(cgs.context, { repo, memberDid: MEMBER });
    const memberships = await listGroupMemberships(cgs.context);

    expect(added).toMatchObject({ memberDid: MEMBER, role: "member", addedBy: DID });
    expect(promoted).toEqual({ memberDid: MEMBER, role: "admin" });
    expect(listed.items.map((member) => [member.did, member.role])).toEqual([
      [DID, "owner"],
      [MEMBER, "admin"],
    ]);
    expect(memberships.items.some((membership) => membership.groupDid === ORG)).toBe(true);
    expect(cgs.tokens.map(({ aud, lxm }) => [aud, lxm])).toEqual([
      [CGS_AUD, "app.certified.group.member.add"],
      [CGS_AUD, "app.certified.group.role.set"],
      [CGS_AUD, "app.certified.group.member.list"],
      [CGS_AUD, "app.certified.group.member.remove"],
      [CGS_AUD, "app.certified.groups.membership.list"],
    ]);
    expect(new Set(cgs.tokens.map(({ jti }) => jti)).size).toBe(5);
    const methods = cgs.requests.map((request) => request.method);
    expect(methods).toEqual([
      "app.certified.group.member.add",
      "app.certified.group.role.set",
      "app.certified.group.member.list",
      "app.certified.group.member.remove",
      "app.certified.groups.membership.list",
    ]);
    expect(cgs.requests[0]?.params).toEqual({ repo: ORG });
    expect(cgs.requests[0]?.body).toEqual({ repo: ORG, memberDid: MEMBER, role: "member" });
    expect(cgs.requests[1]?.body).toEqual({ repo: ORG, memberDid: MEMBER, role: "admin" });
    expect(cgs.requests[3]?.body).toEqual({ repo: ORG, memberDid: MEMBER });
  });

  it("reports a member's 403 on add, remove and set as WriteRejectedError naming the required role", async () => {
    const cgs = fakeCgs({
      groups: { [ORG]: { [DID]: "member", [OTHER]: "admin" } },
    });

    const addError = await addGroupMember(cgs.context, {
      repo,
      memberDid: OTHER,
      role: "member",
    }).catch((e: unknown) => e);
    const removeError = await removeGroupMember(cgs.context, {
      repo,
      memberDid: OTHER,
    }).catch((e: unknown) => e);
    const setError = await setGroupMemberRole(cgs.context, {
      repo,
      memberDid: OTHER,
      role: "member",
    }).catch((e: unknown) => e);

    for (const error of [addError, removeError, setError]) {
      expect(error).toBeInstanceOf(WriteRejectedError);
      expect(error).toMatchObject({ status: 403, code: "Forbidden", attempted: [] });
    }
    expect((addError as Error).message).toContain("app.certified.group.member.add");
    expect((addError as Error).message).toContain(`Only an admin or owner of ${ORG}`);
    expect((removeError as Error).message).toContain("app.certified.group.member.remove");
    expect((removeError as Error).message).toContain(`Only an admin or owner of ${ORG}`);
    expect((setError as Error).message).toContain("app.certified.group.role.set");
    expect((setError as Error).message).toContain(`Only the owner of ${ORG}`);
  });

  it("reports duplicate and missing members with the cause and the next step", async () => {
    const cgs = fakeCgs({
      groups: { [ORG]: { [DID]: "owner", [MEMBER]: "member" } },
    });

    const duplicate = await addGroupMember(cgs.context, {
      repo,
      memberDid: MEMBER,
      role: "member",
    }).catch((e: unknown) => e);
    const missing = await removeGroupMember(cgs.context, {
      repo,
      memberDid: OTHER,
    }).catch((e: unknown) => e);

    expect(duplicate).toBeInstanceOf(WriteRejectedError);
    expect(duplicate).toMatchObject({ code: "MemberAlreadyExists", attempted: [] });
    expect((duplicate as Error).message).toContain(MEMBER);
    expect((duplicate as Error).message).toContain("already a member");
    expect((duplicate as Error).message).toContain("setGroupMemberRole");
    expect(missing).toBeInstanceOf(WriteRejectedError);
    expect(missing).toMatchObject({ code: "MemberNotFound", attempted: [] });
    expect((missing as Error).message).toContain(OTHER);
    expect((missing as Error).message).toContain("listGroupMembers");
  });

  it("lets a plain member remove themselves (leave the group)", async () => {
    const cgs = fakeCgs({
      groups: { [ORG]: { [OTHER]: "owner", [DID]: "member", [MEMBER]: "member" } },
    });

    await expect(removeGroupMember(cgs.context, { repo, memberDid: DID })).resolves.toBeUndefined();

    expect(cgs.requests[0]?.method).toBe("app.certified.group.member.remove");
    expect(cgs.requests[0]?.body).toEqual({ repo: ORG, memberDid: DID });
    const after = await listGroupMembers(cgs.context, { repo }).catch((e: unknown) => e);
    expect(after).toBeInstanceOf(WriteRejectedError);
    expect(after).toMatchObject({ status: 403 });
  });

  it("reports the owner as unremovable and unmodifiable", async () => {
    const cgs = fakeCgs({ groups: { [ORG]: { [DID]: "owner" } } });

    const removeError = await removeGroupMember(cgs.context, {
      repo,
      memberDid: DID,
    }).catch((e: unknown) => e);
    const setError = await setGroupMemberRole(cgs.context, {
      repo,
      memberDid: DID,
      role: "admin",
    }).catch((e: unknown) => e);

    expect(removeError).toBeInstanceOf(WriteRejectedError);
    expect(removeError).toMatchObject({ code: "CannotRemoveOwner", attempted: [] });
    expect((removeError as Error).message).toContain("owner");
    expect((removeError as Error).message).toContain("Ownership transfers");
    expect(setError).toBeInstanceOf(WriteRejectedError);
    expect(setError).toMatchObject({ code: "CannotModifyOwner", attempted: [] });
    expect((setError as Error).message).toContain("cannot have their role changed");
  });

  it("throws ServiceAuthError naming the method and rpc scope when the PDS refuses a service token", async () => {
    const cases = [
      {
        method: "app.certified.group.member.add",
        call: (cgs: ReturnType<typeof fakeCgs>) =>
          addGroupMember(cgs.context, { repo, memberDid: MEMBER, role: "member" }),
      },
      {
        method: "app.certified.group.member.list",
        call: (cgs: ReturnType<typeof fakeCgs>) => listGroupMembers(cgs.context, { repo }),
      },
      {
        method: "app.certified.groups.membership.list",
        call: (cgs: ReturnType<typeof fakeCgs>) => listGroupMemberships(cgs.context),
      },
    ];

    for (const { method, call } of cases) {
      const cgs = fakeCgs({
        refuseServiceAuth: () => json(400, { error: "InvalidRequest", message: "no scope" }),
      });
      const error = await call(cgs).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ServiceAuthError);
      expect((error as ServiceAuthError).lxm).toBe(method);
      expect((error as Error).message).toContain(
        `rpc:${method}?aud=did:web:cgs.test%23certified_group_service`,
      );
      expect(cgs.requests).toEqual([]);
    }
  });
});

describe("input validation before any request", () => {
  it.each<[string, (cgs: ReturnType<typeof fakeCgs>) => Promise<unknown>, RegExp]>([
    [
      "addGroupMember with a handle as repo",
      (cgs) =>
        addGroupMember(cgs.context, {
          repo: "acme.test" as DidString,
          memberDid: MEMBER,
          role: "member",
        }),
      /^addGroupMember: invalid input: .*Invalid DID.*\$\.repo/,
    ],
    [
      "addGroupMember with an invalid memberDid",
      (cgs) =>
        addGroupMember(cgs.context, { repo, memberDid: "not-a-did" as DidString, role: "member" }),
      /^addGroupMember: invalid input: .*Invalid DID.*\$\.memberDid/,
    ],
    [
      "addGroupMember with the owner role",
      (cgs) => addGroupMember(cgs.context, { repo, memberDid: MEMBER, role: "owner" as never }),
      /^addGroupMember: invalid input: .*Expected one of "member" or "admin".*\$\.role/,
    ],
    [
      "addGroupMember with an unknown field",
      (cgs) =>
        addGroupMember(cgs.context, {
          repo,
          memberDid: MEMBER,
          role: "member",
          extra: true,
        } as never),
      /^addGroupMember: invalid input: .*has a field the SDK does not know/,
    ],
    [
      "setGroupMemberRole with the owner role",
      (cgs) => setGroupMemberRole(cgs.context, { repo, memberDid: MEMBER, role: "owner" as never }),
      /^setGroupMemberRole: invalid input: .*Expected one of "member" or "admin".*\$\.role/,
    ],
    [
      "removeGroupMember without memberDid",
      (cgs) => removeGroupMember(cgs.context, { repo } as never),
      /^removeGroupMember: invalid input: .*Missing required key "memberDid"/,
    ],
    [
      "listGroupMembers with a handle as repo",
      (cgs) => listGroupMembers(cgs.context, { repo: "acme.test" as DidString }),
      /^listGroupMembers: invalid input: .*Invalid DID.*\$\.repo/,
    ],
    [
      "listGroupMembers with limit 0",
      (cgs) => listGroupMembers(cgs.context, { repo, limit: 0 }),
      /^listGroupMembers: invalid input: .*at \$\.limit/,
    ],
    [
      "listGroupMembers with limit 101",
      (cgs) => listGroupMembers(cgs.context, { repo, limit: 101 }),
      /^listGroupMembers: invalid input: .*at \$\.limit/,
    ],
    [
      "listGroupMembers with a fractional limit",
      (cgs) => listGroupMembers(cgs.context, { repo, limit: 1.5 }),
      /^listGroupMembers: invalid input: .*at \$\.limit/,
    ],
    [
      "listGroupMemberships with a non-string cursor",
      (cgs) => listGroupMemberships(cgs.context, { cursor: 1 as never }),
      /^listGroupMemberships: invalid input: .*at \$\.cursor/,
    ],
    [
      "listGroupMemberships with an unknown field",
      (cgs) => listGroupMemberships(cgs.context, { repo } as never),
      /^listGroupMemberships: invalid input: .*has a field the SDK does not know/,
    ],
  ])("rejects %s without sending", async (_name, call, message) => {
    const cgs = fakeCgs({ groups: { [ORG]: { [DID]: "owner" } } });

    const error = await call(cgs).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toMatch(message);
    expect(cgs.requests).toEqual([]);
    expect(cgs.tokens).toEqual([]);
  });

  it("rejects an operation whose context has no cgs before any request", async () => {
    const requests: string[] = [];
    const client = new Client({
      did: DID,
      fetchHandler: (path) => {
        requests.push(path);
        return Promise.resolve(json(500, { error: "InternalServerError" }));
      },
    });
    const context = createSDKContext({ client });

    const error = await addGroupMember(context, {
      repo,
      memberDid: MEMBER,
      role: "member",
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toContain("has no `cgs`");
    expect(requests).toEqual([]);
  });
});

describe("setGroupMemberRole response shapes", () => {
  it("accepts the handler's { memberDid, role } response without updatedAt", async () => {
    const cgs = fakeCgs({
      groups: { [ORG]: { [DID]: "owner", [MEMBER]: "member" } },
    });

    const result = await setGroupMemberRole(cgs.context, {
      repo,
      memberDid: MEMBER,
      role: "admin",
    });

    expect(result).toEqual({ memberDid: MEMBER, role: "admin" });
    expect("updatedAt" in result).toBe(false);
    expect(cgs.requests).toHaveLength(1);
    expect(cgs.requests[0]?.params).toEqual({ repo: ORG });
    expect(cgs.requests[0]?.body).toEqual({ repo: ORG, memberDid: MEMBER, role: "admin" });
  });

  it("accepts a response with updatedAt", async () => {
    const updatedAt = "2026-01-01T00:00:00.000Z";
    const cgs = fakeCgs({
      groups: { [ORG]: { [DID]: "owner", [MEMBER]: "member" } },
      answer: (request) =>
        request.method === "app.certified.group.role.set"
          ? json(200, { memberDid: MEMBER, role: "admin", updatedAt })
          : undefined,
    });

    const result = await setGroupMemberRole(cgs.context, {
      repo,
      memberDid: MEMBER,
      role: "admin",
    });

    expect(result).toEqual({ memberDid: MEMBER, role: "admin", updatedAt });
    expect(cgs.requests).toHaveLength(1);
  });

  it.each<[string, () => unknown]>([
    ["an invalid returned DID", () => ({ memberDid: "not-a-did", role: "admin" })],
    ["a returned DID other than the requested member", () => ({ memberDid: OTHER, role: "admin" })],
    ["an invalid returned role", () => ({ memberDid: MEMBER, role: "owner" })],
    [
      "a returned role other than the requested role",
      () => ({ memberDid: MEMBER, role: "member" }),
    ],
    ["an invalid updatedAt", () => ({ memberDid: MEMBER, role: "admin", updatedAt: "yesterday" })],
  ])("refuses %s without retrying the mutation", async (_name, bodyOf) => {
    const cgs = fakeCgs({
      groups: { [ORG]: { [DID]: "owner", [MEMBER]: "member" } },
      answer: (request) =>
        request.method === "app.certified.group.role.set" ? json(200, bodyOf()) : undefined,
    });

    const error = await setGroupMemberRole(cgs.context, {
      repo,
      memberDid: MEMBER,
      role: "admin",
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(WriteOutcomeUnknownError);
    expect((error as WriteOutcomeUnknownError).attempted).toEqual([]);
    expect((error as Error).message).toContain("accepted the request");
    expect((error as Error).message).toContain("listGroupMembers");
    expect((error as Error).message).toContain("does not retry");
    expect(cgs.requests).toHaveLength(1);
  });
});

describe("scoped API keys", () => {
  it("puts repo on the query and in the body, sends only X-API-Key, and mints no token", async () => {
    const scopes = [
      "rpc:app.certified.group.member.add",
      "rpc:app.certified.group.role.set",
      "rpc:app.certified.group.member.remove",
      "rpc:app.certified.group.member.list",
    ];
    const cgs = fakeCgs({
      apiKey: KEY,
      apiKeyScopes: scopes,
      groups: { [ORG]: { [DID]: "owner" } },
    });

    const added = await addGroupMember(cgs.context, {
      repo,
      memberDid: MEMBER,
      role: "member",
    });
    await listGroupMembers(cgs.context, { repo, limit: 10 });
    await setGroupMemberRole(cgs.context, { repo, memberDid: MEMBER, role: "admin" });
    await removeGroupMember(cgs.context, { repo, memberDid: MEMBER });

    expect(added).toMatchObject({ memberDid: MEMBER, role: "member" });
    expect(cgs.tokens).toEqual([]);
    expect(cgs.calls.some((call) => call.startsWith("account "))).toBe(false);
    expect(cgs.requests.map((request) => request.method)).toEqual([
      "app.certified.group.member.add",
      "app.certified.group.member.list",
      "app.certified.group.role.set",
      "app.certified.group.member.remove",
    ]);
    for (const request of cgs.requests) {
      expect(request.headers.get("x-api-key")).toBe(KEY);
      expect(request.headers.has("authorization")).toBe(false);
      expect(request.params.repo).toBe(ORG);
    }
    expect(cgs.requests[0]?.body).toMatchObject({ repo: ORG, memberDid: MEMBER, role: "member" });
    expect(cgs.requests[1]?.body).toBeUndefined();
    expect(cgs.requests[2]?.body).toMatchObject({ repo: ORG, memberDid: MEMBER, role: "admin" });
    expect(cgs.requests[3]?.body).toMatchObject({ repo: ORG, memberDid: MEMBER });
  });

  it("keeps duplicate and missing-member 400 codes and messages on API-key contexts", async () => {
    const cgs = fakeCgs({
      apiKey: KEY,
      apiKeyScopes: ["rpc:app.certified.group.member.add", "rpc:app.certified.group.member.remove"],
      groups: { [ORG]: { [DID]: "owner", [MEMBER]: "member" } },
    });

    const duplicate = await addGroupMember(cgs.context, {
      repo,
      memberDid: MEMBER,
      role: "member",
    }).catch((e: unknown) => e);
    const missing = await removeGroupMember(cgs.context, {
      repo,
      memberDid: OTHER,
    }).catch((e: unknown) => e);

    expect(duplicate).toBeInstanceOf(WriteRejectedError);
    expect(duplicate).toMatchObject({ status: 400, code: "MemberAlreadyExists", attempted: [] });
    expect((duplicate as Error).message).toContain(MEMBER);
    expect((duplicate as Error).message).toContain("already a member");
    expect((duplicate as Error).message).toContain("setGroupMemberRole");
    expect((duplicate as Error).message).not.toContain("RPC scope");
    expect(missing).toBeInstanceOf(WriteRejectedError);
    expect(missing).toMatchObject({ status: 400, code: "MemberNotFound", attempted: [] });
    expect((missing as Error).message).toContain(OTHER);
    expect((missing as Error).message).toContain("is not a member");
    expect((missing as Error).message).not.toContain("no longer a member");
    expect(cgs.tokens).toEqual([]);
  });

  it("names only the key ref and the missing RPC scope on a 403, never the secret", async () => {
    const cgs = fakeCgs({
      apiKey: KEY,
      apiKeyScopes: [],
      groups: { [ORG]: { [DID]: "owner" } },
    });

    const error = await addGroupMember(cgs.context, {
      repo,
      memberDid: MEMBER,
      role: "member",
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error).toMatchObject({ status: 403, code: "Forbidden", attempted: [] });
    expect((error as Error).message).toContain("cgsk_ref123");
    expect((error as Error).message).toContain("rpc:app.certified.group.member.add");
    for (let e = error; e instanceof Error; e = e.cause) {
      expect(e.message).not.toContain(SECRET);
    }
    expect(cgs.requests).toHaveLength(1);
  });

  it("explains a key's 403 role refusal and a 401 revoked key without the secret", async () => {
    const memberKey = fakeCgs({
      apiKey: KEY,
      apiKeyScopes: ["rpc:app.certified.group.member.add"],
      groups: { [ORG]: { [DID]: "member" } },
    });
    const roleError = await addGroupMember(memberKey.context, {
      repo,
      memberDid: MEMBER,
      role: "member",
    }).catch((e: unknown) => e);
    expect(roleError).toBeInstanceOf(WriteRejectedError);
    expect(roleError).toMatchObject({ status: 403 });
    expect((roleError as Error).message).toContain("cgsk_ref123");
    expect((roleError as Error).message).toContain("never exceeds its member's current role");

    const revoked = fakeCgs({
      apiKey: KEY,
      groups: { [ORG]: { [DID]: "owner" } },
      answer: () => json(401, { error: "AuthRequired", message: "Invalid API key" }),
    });
    const revokedError = await listGroupMembers(revoked.context, { repo }).catch((e: unknown) => e);
    expect(revokedError).toBeInstanceOf(WriteRejectedError);
    expect(revokedError).toMatchObject({ status: 401 });
    expect((revokedError as Error).message).toContain("cgsk_ref123");
    expect((revokedError as Error).message).toMatch(
      /unknown, revoked, or belongs to another group/,
    );
    for (const error of [roleError, revokedError]) {
      for (let e = error; e instanceof Error; e = e.cause) {
        expect(e.message).not.toContain(SECRET);
      }
    }
  });
});

describe("existing group record writes", () => {
  it("keep working through the same context after membership helpers are used", async () => {
    const cgs = fakeCgs({ groups: { [ORG]: { [DID]: "owner" } } });
    await addGroupMember(cgs.context, { repo, memberDid: MEMBER, role: "member" });

    const created = await createRights(cgs.context, rights, { repo });

    expect(created.uri.startsWith(`at://${ORG}/org.hypercerts.claim.rights/`)).toBe(true);
    expect(cgs.of("applyWrites")).toHaveLength(1);
    expect(cgs.tokens.at(-1)).toMatchObject({
      aud: CGS_AUD,
      lxm: "app.certified.group.repo.applyWrites",
    });
  });
});
