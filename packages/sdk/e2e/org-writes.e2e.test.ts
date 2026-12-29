import type { DidString } from "@atproto/lex";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createActivity, createRights, deleteActivity } from "../src/activity/index.js";
import { deleteProfile, updateProfile } from "../src/actor/index.js";
import { awardBadges } from "../src/badge/index.js";
import { uploadBlob } from "../src/blob/index.js";
import { addActivityToCollection, createCollection } from "../src/collection/index.js";
import { createSDKContext, type SDKContext } from "../src/index.js";
import { deleteOrganization, updateOrganization } from "../src/organization/index.js";
import {
  addActivityToProject,
  createProject,
  RecordAlreadyExistsError,
  WriteRejectedError,
} from "../src/project/index.js";
import { deleteRecords, followAccount } from "../src/social/index.js";
import { readE2eEnv } from "./env.js";
import { coordinates, png, rights, unique } from "./fixtures.js";
import {
  addMember,
  apiKeyContext,
  CGS_SERVICE_ID,
  type CgsRequest,
  callCgs,
  claimsOf,
  createApiKey,
  type MintedKey,
  mustCallCgs,
  registerGroup,
  revokeApiKey,
  setRole,
  watchCgs,
} from "./group.js";
import { redirectPlcDirectory } from "./plc.js";
import {
  collections,
  defined,
  expectMissing,
  expectReferencesResolve,
  expectStored,
  latestCommit,
  type Ref,
  snapshotCounts,
} from "./records.js";
import { type Account, loginAs } from "./session.js";
import { expectOneVerifiedCreatedVia, newSigner } from "./signing.js";

// Every test here writes to a group through a real Certified Group Service (CGS) in the sandbox,
// with the SDK's own `cgsTarget` and the service-auth tokens it asks the PDS for. `owner` (user1)
// registers the group; `member` (user2) writes to it with the role `member`, which may create
// records and replace its own, but not replace another member's (that needs `admin`).
let owner: Account;
let member: Account;
beforeAll(async () => {
  owner = await loginAs("user1");
  member = await loginAs("user2");
});
// The SDK finds the group's PDS in the sandbox's PLC directory, not plc.directory.
beforeEach(() => redirectPlcDirectory(readE2eEnv().plcUrl));
afterEach(() => {
  vi.unstubAllGlobals();
});

/** Registers a group owned by `owner` through CGS and adds `member` to it with the role `member`. */
async function newGroup(): Promise<DidString> {
  const groupDid = await registerGroup(owner, unique("sdk-e2e", "-"));
  await addMember(owner, groupDid, member, "member");
  return groupDid;
}

const refOf = ({ uri, cid }: Ref): Ref => ({ uri, cid });
const activityInput = () => ({
  title: unique("E2E activity"),
  shortDescription: "Planting native trees",
});
const APPLY_WRITES = "app.certified.group.repo.applyWrites";
const PUT_RECORD = "app.certified.group.repo.putRecord";
/** The writes of an `applyWrites` request, in the order the SDK sent them. */
const writesOf = (request: CgsRequest) =>
  request.body.writes as { $type: string; collection: string; rkey: string; value: object }[];
const uriOf = (request: CgsRequest, write: { collection: string; rkey: string }) =>
  `at://${request.body.repo}/${write.collection}/${write.rkey}`;
const itemsOf = (stored: Record<string, unknown>) =>
  stored.items as { itemIdentifier: Ref; itemWeight?: string }[];

describe("a group registered through CGS", () => {
  it("is an account on the sandbox PDS", async () => {
    const groupDid = await newGroup();

    const { pdsUrl } = readE2eEnv();
    const described = await fetch(
      new URL(`/xrpc/com.atproto.repo.describeRepo?repo=${groupDid}`, pdsUrl),
    );
    expect(described.status).toBe(200);
    expect(await described.json()).toMatchObject({ did: groupDid });
  });
});

describe("{ repo: groupDid } with a signed-in member", () => {
  it("awards a new badge to two accounts in one group commit", async () => {
    const repo = await newGroup();
    const requests = watchCgs();
    const result = await awardBadges(
      member.context,
      {
        definition: {
          title: unique("Verified"),
          badgeType: "verification",
          allowedIssuers: [repo],
        },
        subjects: [{ did: owner.did }, { did: member.did }],
      },
      { repo },
    );
    expect(requests.map((r) => r.nsid)).toEqual([APPLY_WRITES]);
    expect(requests.flatMap(writesOf)).toHaveLength(3);
    await expectStored(member.client, result.definition);
    for (const award of result.awards) {
      expect(await expectStored(member.client, award)).toMatchObject({
        badge: refOf(result.definition),
        subject: award.subject,
      });
    }
  });

  it("createProject writes every record to the group's repository with the CIDs the SDK computed, in one request", async () => {
    const groupDid = await newGroup();
    const own = await snapshotCounts(member.client);
    const requests = watchCgs();

    const result = await createProject(
      member.context,
      {
        title: unique("E2E project"),
        shortDescription: "Restoring the valley's forests",
        location: coordinates,
        tags: [
          { category: "theme", key: unique("forest", "-"), name: "Forest", status: "proposed" },
        ],
      },
      { repo: groupDid },
    );

    // The project, its default Activity, the location and the tag: four records in one applyWrites
    // request, and every one of them is in the group's repository, not the member's.
    expect(requests.map((r) => r.nsid)).toEqual([APPLY_WRITES]);
    const [request] = requests as [CgsRequest];
    expect(request.body.repo).toBe(groupDid);
    expect(writesOf(request)).toHaveLength(4);
    expect(await snapshotCounts(member.client)).toEqual(own);

    const stored = await expectStored(member.client, result);
    expect(result.uri).toMatch(new RegExp(`^at://${groupDid}/${collections.collection}/`));
    expect(stored).toMatchObject({ type: "project", title: expect.any(String) });
    await expectReferencesResolve(member.client, stored);
    const activity = defined(result.activities[0]);
    await expectStored(member.client, activity);
    expect(itemsOf(stored)).toEqual([{ itemIdentifier: refOf(activity) }]);
    // The request wrote the records the call reports: the URIs match.
    const written = new Set(writesOf(request).map((write) => uriOf(request, write)));
    expect(written.has(result.uri)).toBe(true);
    expect(written.has(activity.uri)).toBe(true);
  });
});

describe("{ repo: groupDid } with a signer", () => {
  it("stores one createdVia that verifies for the group's repository", async () => {
    const groupDid = await newGroup();
    const { signer, didKey } = await newSigner();
    const context = createSDKContext({ client: member.client, cgs: readE2eEnv().cgs, signer });

    const ref = await createRights(
      context,
      { ...rights, rightsName: unique("Rights") },
      { repo: groupDid },
    );

    // CGS kept the signature bytes as sent: the stored CID is the one the SDK computed, and the
    // signature verifies against the group's DID, the repository that holds the record.
    const stored = await expectStored(member.client, ref);
    await expectOneVerifiedCreatedVia(stored, groupDid, didKey);
  });
});

it("refuses a mixed-author batch as a whole, then lets the group owner delete both", async () => {
  const repo = await newGroup();
  const subject = { did: owner.did };
  const first = await followAccount(member.context, { subject }, { repo });
  const second = await followAccount(owner.context, { subject }, { repo });
  const targets = [first, second].map((record) => ({ kind: "follow" as const, record }));
  const requests = watchCgs();
  await expect(deleteRecords(member.context, { targets }, { repo })).rejects.toBeInstanceOf(
    WriteRejectedError,
  );
  await expectStored(owner.client, first);
  await expectStored(owner.client, second);
  await deleteRecords(owner.context, { targets }, { repo });
  expect(requests.map((r) => r.nsid)).toEqual([APPLY_WRITES, APPLY_WRITES]);
  await expectMissing(owner.client, first.uri);
  await expectMissing(owner.client, second.uri);
});

describe("the service-auth token", () => {
  it("has aud <cgs did>#certified_group_service and the method as lxm, and CGS accepts it", async () => {
    const groupDid = await newGroup();
    const { cgs } = readE2eEnv();
    const requests = watchCgs();

    const ref = await createRights(
      member.context,
      { ...rights, rightsName: unique("Rights") },
      { repo: groupDid },
    );

    const request = defined(requests[0]);
    expect(requests).toHaveLength(1);
    expect(claimsOf(request.token)).toMatchObject({
      iss: member.did,
      aud: `${cgs.did}#${CGS_SERVICE_ID}`,
      lxm: APPLY_WRITES,
    });
    // CGS accepted it: the record is in the group's repository.
    await expectStored(member.client, ref);
  });

  // Proves CGS really checks `aud`, so the aud assertion above is meaningful and not decorative.
  it("is checked: CGS refuses a token whose aud is another service", async () => {
    const groupDid = await newGroup();

    const answer = await callCgs(
      member,
      APPLY_WRITES,
      { repo: groupDid, writes: [] },
      `did:web:other.example#${CGS_SERVICE_ID}`,
    );

    expect(answer.status).toBe(401);
  });
});

describe("addActivityToProject with an existing Activity", () => {
  it("replaces the project with one putRecord guarded by the project's CID", async () => {
    const groupDid = await newGroup();
    const project = await createProject(
      member.context,
      { title: unique("E2E project"), shortDescription: "A project" },
      { repo: groupDid },
    );
    const activity = await createActivity(member.context, activityInput(), { repo: groupDid });
    const requests = watchCgs();

    const result = await addActivityToProject(
      member.context,
      { project: { uri: project.uri }, activity: { uri: activity.uri }, weight: "2" },
      { repo: groupDid },
    );

    const request = defined(requests[0]);
    expect(requests).toHaveLength(1);
    expect(request.nsid).toBe(PUT_RECORD);
    expect(request.body).toMatchObject({ repo: groupDid, swapRecord: project.cid });
    expect(request.body.swapCommit).toBeUndefined();
    expect(result.uri).toBe(project.uri);
    expect(result.cid).not.toBe(project.cid);
    const stored = await expectStored(member.client, result);
    expect(itemsOf(stored).map((item) => item.itemIdentifier.uri)).toEqual([
      defined(project.activities[0]).uri,
      activity.uri,
    ]);
    expect(itemsOf(stored).at(-1)).toMatchObject({ itemWeight: "2" });
  });
});

describe("a concurrent change", () => {
  it("to a Collection between the SDK's read and its single-record update is refused with InvalidSwap, and the change stands", async () => {
    const groupDid = await newGroup();
    const first = await createActivity(member.context, activityInput(), { repo: groupDid });
    const second = await createActivity(member.context, activityInput(), { repo: groupDid });
    const collection = await createCollection(
      member.context,
      { title: unique("E2E collection"), items: [{ uri: first.uri }] },
      { repo: groupDid },
    );
    const original = await expectStored(member.client, collection);
    const ownerTitle = unique("Changed by the owner");
    let changed: Ref | undefined;
    // The SDK has read the Collection and holds its token. The owner replaces the Collection now.
    const requests = watchCgs(async (request) => {
      if (request.nsid !== PUT_RECORD) return;
      changed = await mustCallCgs<Ref>(owner, PUT_RECORD, {
        repo: groupDid,
        collection: request.body.collection,
        rkey: request.body.rkey,
        record: { ...original, title: ownerTitle },
      });
    });

    const error = await addActivityToCollection(
      member.context,
      { collection: { uri: collection.uri }, activity: { uri: second.uri } },
      { repo: groupDid },
    ).catch((e: unknown) => e);

    // The SDK sent `swapRecord`; CGS passed the PDS's refusal on: a rejection, not an unknown outcome.
    expect(defined(requests[0]).body.swapRecord).toBe(collection.cid);
    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error).toMatchObject({ status: 400, code: "InvalidSwap" });
    expect((error as Error).message).toMatch(/the Collection changed since it was read/);
    const stored = await expectStored(member.client, defined(changed));
    expect(stored.title).toBe(ownerTitle);
    expect(itemsOf(stored).map((item) => item.itemIdentifier.uri)).toEqual([first.uri]);
  });

  // A request with more than one write is an `applyWrites`, which has no per-record `swapRecord`.
  // By default the SDK sends no `swapCommit` either (it fails on any member's write); the next test
  // shows how a caller closes the gap. This test records the gap: if CGS ever offers a per-record
  // check in `applyWrites`, adopt it and turn this into a test that the change is refused.
  it("to a Collection between the SDK's read and a write that also creates records is not detected: the SDK's write replaces it", async () => {
    const groupDid = await newGroup();
    const first = await createActivity(member.context, activityInput(), { repo: groupDid });
    const collection = await createCollection(
      member.context,
      { title: unique("E2E collection"), items: [{ uri: first.uri }] },
      { repo: groupDid },
    );
    const original = await expectStored(member.client, collection);
    watchCgs(async (request) => {
      if (request.nsid !== APPLY_WRITES) return;
      const update = defined(writesOf(request).find((write) => write.$type.endsWith("#update")));
      await mustCallCgs<Ref>(owner, PUT_RECORD, {
        repo: groupDid,
        collection: update.collection,
        rkey: update.rkey,
        record: { ...original, title: unique("Changed by the owner") },
      });
    });

    const result = await addActivityToCollection(
      member.context,
      { collection: { uri: collection.uri }, activity: activityInput() },
      { repo: groupDid },
    );

    // No error, and the owner's new title is gone: the SDK wrote the Collection it had read.
    const stored = await expectStored(member.client, result);
    expect(stored.title).toBe(original.title);
    expect(itemsOf(stored).map((item) => item.itemIdentifier.uri)).toEqual([
      first.uri,
      result.activity.uri,
    ]);
  });
});

describe("swapCommit through CGS", () => {
  it("lets the caller guard an update: a commit read before the owner's change refuses the SDK's write", async () => {
    const groupDid = await newGroup();
    const first = await createActivity(member.context, activityInput(), { repo: groupDid });
    const collection = await createCollection(
      member.context,
      { title: unique("E2E collection"), items: [{ uri: first.uri }] },
      { repo: groupDid },
    );
    const original = await expectStored(member.client, collection);
    const swapCommit = await latestCommit(groupDid);
    const ownerTitle = unique("Changed by the owner");
    let changed: Ref | undefined;
    // A new Activity makes the request an `applyWrites`, where the commit is the only guard.
    const requests = watchCgs(async (request) => {
      if (request.nsid !== APPLY_WRITES) return;
      const update = defined(writesOf(request).find((write) => write.$type.endsWith("#update")));
      changed = await mustCallCgs<Ref>(owner, PUT_RECORD, {
        repo: groupDid,
        collection: update.collection,
        rkey: update.rkey,
        record: { ...original, title: ownerTitle },
      });
    });

    const error = await addActivityToCollection(
      member.context,
      { collection: { uri: collection.uri }, activity: activityInput() },
      { repo: groupDid, swapCommit },
    ).catch((e: unknown) => e);

    // CGS passed the commit on and the PDS refused: a rejection (HTTP 400), not an unknown outcome.
    expect(defined(requests[0]).body.swapCommit).toBe(swapCommit);
    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error).toMatchObject({ status: 400, code: "InvalidSwap" });
    expect((error as Error).message).toContain("`swapCommit`");
    // The owner's change stands, and the second Activity was not added.
    const stored = await expectStored(member.client, defined(changed));
    expect(stored.title).toBe(ownerTitle);
    expect(itemsOf(stored).map((item) => item.itemIdentifier.uri)).toEqual([first.uri]);
  });

  it("sends a current commit on a create, and the record lands", async () => {
    const groupDid = await newGroup();
    const swapCommit = await latestCommit(groupDid);
    const requests = watchCgs();

    const ref = await createRights(
      member.context,
      { ...rights, rightsName: unique("Rights") },
      { repo: groupDid, swapCommit },
    );

    expect(defined(requests[0]).body.swapCommit).toBe(swapCommit);
    await expectStored(member.client, ref);
  });

  it("applies to a delete: a stale commit keeps the record, a current one deletes it", async () => {
    const groupDid = await newGroup();
    const activity = await createActivity(member.context, activityInput(), { repo: groupDid });
    const stale = await latestCommit(groupDid);
    await createActivity(member.context, activityInput(), { repo: groupDid });

    const error = await deleteActivity(
      member.context,
      { activity: { uri: activity.uri } },
      { repo: groupDid, swapCommit: stale },
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error).toMatchObject({ status: 400, code: "InvalidSwap" });
    await expectStored(member.client, activity);
    const current = await latestCommit(groupDid);
    await deleteActivity(
      member.context,
      { activity: { uri: activity.uri } },
      { repo: groupDid, swapCommit: current },
    );
    await expectMissing(member.client, activity.uri);
    // Nothing is left to delete, so a repeat with the commit the delete made stale still succeeds.
    await deleteActivity(
      member.context,
      { activity: { uri: activity.uri } },
      { repo: groupDid, swapCommit: current },
    );
  });
});

describe("a write that fails", () => {
  // CGS answers a create at a taken key with an error and applies none of the request. A record of
  // the plan is taken by another member's record at the same key just before the request is sent,
  // which is the only way for a real CGS to refuse a create: the key was free when the plan was made.
  it("lands none of its records, and reports the one whose key was taken as RecordAlreadyExistsError", async () => {
    const groupDid = await newGroup();
    let collider: Ref | undefined;
    const requests = watchCgs(async (request) => {
      if (request.nsid !== APPLY_WRITES) return;
      const write = defined(writesOf(request)[2]);
      collider = await mustCallCgs<Ref>(owner, "app.certified.group.repo.createRecord", {
        repo: groupDid,
        collection: write.collection,
        rkey: write.rkey,
        record: { ...write.value, e2eCollision: true },
      });
    });

    const error = await createProject(
      member.context,
      {
        title: unique("E2E project"),
        shortDescription: "Restoring the valley's forests",
        location: coordinates,
        tags: [
          { category: "theme", key: unique("forest", "-"), name: "Forest", status: "proposed" },
        ],
      },
      { repo: groupDid },
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RecordAlreadyExistsError);
    const refused = error as RecordAlreadyExistsError;
    // One request held all four records; none of them landed except the other member's.
    expect(requests).toHaveLength(1);
    const request = defined(requests[0]);
    const attemptedUris = writesOf(request).map((write) => uriOf(request, write));
    expect(refused.attempted.map((ref) => ref.uri)).toEqual(attemptedUris);
    expect(refused.uri).toBe(defined(collider).uri);
    expect(refused.uri).toBe(attemptedUris[2]);
    for (const uri of attemptedUris.filter((uri) => uri !== refused.uri)) {
      await expectMissing(member.client, uri);
    }
    // The key holds the other member's record, not the SDK's.
    expect((await expectStored(member.client, defined(collider))).e2eCollision).toBe(true);
  });
});

describe("a member without the role", () => {
  it("is refused with WriteRejectedError 403 when replacing another member's Collection, and may once made an admin", async () => {
    const groupDid = await newGroup();
    const first = await createActivity(owner.context, activityInput(), { repo: groupDid });
    const second = await createActivity(owner.context, activityInput(), { repo: groupDid });
    const collection = await createCollection(
      owner.context,
      { title: unique("E2E collection"), items: [{ uri: first.uri }] },
      { repo: groupDid },
    );
    const add = () =>
      addActivityToCollection(
        member.context,
        { collection: { uri: collection.uri }, activity: { uri: second.uri } },
        { repo: groupDid },
      );

    const error = await add().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error).toMatchObject({ status: 403 });
    const unchanged = await expectStored(member.client, collection);
    expect(itemsOf(unchanged)).toHaveLength(1);

    // The same call works once the role allows it, so the 403 was the role and nothing else.
    await setRole(owner, groupDid, member, "admin");
    const result = await add();
    const stored = await expectStored(member.client, result);
    expect(itemsOf(stored).map((item) => item.itemIdentifier.uri)).toEqual([first.uri, second.uri]);
  });
});

describe("deleting the group's profile and organization", () => {
  it("is refused with WriteRejectedError 403 for a member, whoever wrote the records, and works once the member is an admin", async () => {
    const groupDid = await newGroup();
    const profile = await updateProfile(
      owner.context,
      { displayName: unique("E2E group") },
      { repo: groupDid },
    );
    const organization = await updateOrganization(
      owner.context,
      { legalName: unique("E2E group") },
      { repo: groupDid },
    );

    const refused = await Promise.all([
      deleteProfile(member.context, { profile: { cid: profile.cid } }, { repo: groupDid }).catch(
        (e: unknown) => e,
      ),
      deleteOrganization(
        member.context,
        { organization: { cid: organization.cid } },
        { repo: groupDid },
      ).catch((e: unknown) => e),
    ]);

    for (const error of refused) {
      expect(error).toBeInstanceOf(WriteRejectedError);
      expect(error).toMatchObject({ status: 403 });
    }
    await expectStored(member.client, profile);
    await expectStored(member.client, organization);

    // The same calls work once the role allows it, so the 403 was the role and nothing else.
    await setRole(owner, groupDid, member, "admin");
    await deleteProfile(member.context, { profile: { cid: profile.cid } }, { repo: groupDid });
    await deleteOrganization(member.context, undefined, { repo: groupDid });
    await expectMissing(member.client, profile.uri);
    await expectMissing(member.client, organization.uri);
    // The group's account stays: only its records were deleted.
    const described = await fetch(
      new URL(`/xrpc/com.atproto.repo.describeRepo?repo=${groupDid}`, readE2eEnv().pdsUrl),
    );
    expect(described.status).toBe(200);
    // Nothing is left to delete, which counts as deleted.
    await deleteProfile(member.context, undefined, { repo: groupDid });
  });
});

describe("{ repo: ownDid }", () => {
  it("writes to the account's own PDS, with no CGS configured", async () => {
    const context = createSDKContext({ client: member.client });
    const requests = watchCgs();

    const ref = await createRights(
      context,
      { ...rights, rightsName: unique("Rights") },
      { repo: member.did },
    );

    expect(requests).toEqual([]);
    expect(ref.uri).toMatch(new RegExp(`^at://${member.did}/${collections.rights}/`));
    await expectStored(member.client, ref);
  });
});

describe("with a CGS API key and no client", () => {
  // The key acts as `member`, the group member who minted it, with only the scopes it was given.
  // The unit tests (src/api-key.test.ts) cover every other refusal and the wording of each.
  const scope = (collection: string, ...actions: string[]) =>
    `repo:${collection}?${actions.map((action) => `action=${action}`).join("&")}`;

  async function keyedGroup(...scopes: string[]) {
    const groupDid = await newGroup();
    const minted = await createApiKey(member, groupDid, scopes);
    return { groupDid, minted, context: apiKeyContext(minted.key) };
  }

  // What the call threw, which must be a refusal by CGS with `status` that never repeats the secret.
  async function expectRefused(call: Promise<unknown>, status: number, { key }: MintedKey) {
    const error = await call.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error).toMatchObject({ status });
    const secret = key.slice(key.indexOf(".") + 1);
    for (let e = error; e instanceof Error; e = e.cause) expect(e.message).not.toContain(secret);
    return error;
  }

  // An owner's Collection and an Activity, for a key to try to change the Collection.
  async function ownersCollection(groupDid: DidString) {
    const activity = await createActivity(owner.context, activityInput(), { repo: groupDid });
    const collection = await createCollection(
      owner.context,
      { title: unique("E2E collection") },
      { repo: groupDid },
    );
    return (context: SDKContext) =>
      addActivityToCollection(
        context,
        { collection: { uri: collection.uri }, activity: { uri: activity.uri } },
        { repo: groupDid },
      );
  }

  it("writes records to the group with the key alone: no token is asked for, the member's own repo is untouched", async () => {
    const { groupDid, context } = await keyedGroup(
      scope(collections.activity, "create"),
      scope(collections.rights, "create"),
      "blob:image/png",
    );
    const own = await snapshotCounts(member.client);
    const requests = watchCgs();

    const result = await createActivity(
      context,
      { ...activityInput(), rights, image: png() },
      { repo: groupDid },
    );

    expect(requests.map((r) => r.nsid.split(".").pop())).toEqual(["uploadBlob", "applyWrites"]);
    expect(requests.every((r) => r.apiKey.startsWith("cgsk_") && r.token === "")).toBe(true);
    expect(result.uri).toMatch(new RegExp(`^at://${groupDid}/${collections.activity}/`));
    await expectStored(member.client, result);
    expect(await snapshotCounts(member.client)).toEqual(own);
  });

  it("is refused with 401 once the key is revoked", async () => {
    const { groupDid, minted, context } = await keyedGroup(scope(collections.rights, "create"));
    await createRights(context, rights, { repo: groupDid });
    await revokeApiKey(member, groupDid, minted.keyRef);

    const error = await expectRefused(
      createRights(context, rights, { repo: groupDid }),
      401,
      minted,
    );

    expect((error as Error).message).toContain(minted.keyRef);
  });

  it("is refused with 403 naming the missing scope when the key may create but not update", async () => {
    const { groupDid, minted, context } = await keyedGroup(scope(collections.collection, "create"));
    const addToCollection = await ownersCollection(groupDid);

    const error = await expectRefused(addToCollection(context), 403, minted);

    expect((error as Error).message).toContain(scope(collections.collection, "update"));
    expect((error as Error).message).toContain(minted.keyRef);
  });

  it("is refused with 403 for the member's current role once the member who made the key is demoted", async () => {
    const groupDid = await newGroup();
    await setRole(owner, groupDid, member, "admin");
    const minted = await createApiKey(member, groupDid, [
      scope(collections.collection, "create", "update"),
    ]);
    const addToCollection = await ownersCollection(groupDid);
    // As an admin the key may replace the owner's Collection; as a member it may not.
    await setRole(owner, groupDid, member, "member");

    const error = await expectRefused(addToCollection(apiKeyContext(minted.key)), 403, minted);

    expect((error as Error).message).toContain("current role");
  });

  it("refuses an upload without a blob scope, naming blob:<mime>", async () => {
    const { groupDid, minted, context } = await keyedGroup(scope(collections.rights, "create"));

    const error = await expectRefused(uploadBlob(context, png(), { repo: groupDid }), 403, minted);

    expect((error as Error).message).toContain("blob:image/png");
  });

  it("refuses the whole request, writing nothing, when one record is outside the key's scopes", async () => {
    const { groupDid, minted, context } = await keyedGroup(scope(collections.rights, "create"));
    const requests = watchCgs();

    const error = await expectRefused(
      createActivity(context, { ...activityInput(), rights }, { repo: groupDid }),
      403,
      minted,
    );

    // The rights record is inside the key's scopes, but it was in the same request as the Activity.
    expect(requests).toHaveLength(1);
    const { attempted, message } = error as WriteRejectedError;
    expect(attempted).toHaveLength(2);
    for (const ref of attempted) await expectMissing(member.client, ref.uri);
    expect(message).toContain(scope(collections.activity, "create"));
  });
});
