import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createActivity, createRights, deleteActivity } from "../src/activity/index.js";
import { createProfile, ProfileAlreadyExistsError } from "../src/actor/index.js";
import { createCollection, updateCollection } from "../src/collection/index.js";
import { WriteRejectedError } from "../src/index.js";
import { rights, unique } from "./fixtures.js";
import { collections, expectMissing, expectStored, latestCommit } from "./records.js";
import { type Account, loginAs } from "./session.js";

// `WriteOptions.swapCommit` on the account's own repository: the PDS accepts it on `applyWrites`,
// `putRecord` and `deleteRecord`, and refuses a write once any other write has moved the head.
// Through CGS: org-writes.e2e.test.ts.
let user: Account;
beforeAll(async () => {
  user = await loginAs("user1");
});

const newActivity = () =>
  createActivity(user.context, { title: unique("E2E activity"), shortDescription: "Planting" });

/** Moves the repository's head, as any other write to the account would. */
const moveHead = () => newActivity();

async function expectStale(call: Promise<unknown>) {
  const error = await call.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(WriteRejectedError);
  expect(error).toMatchObject({ status: 400, code: "InvalidSwap" });
  expect((error as Error).message).toContain("`swapCommit`");
}

describe("swapCommit on the account's own repository", () => {
  it("applyWrites: a current commit lets the write land, a stale one refuses it", async () => {
    const head = await latestCommit(user.did);

    const ref = await createRights(
      user.context,
      { ...rights, rightsName: unique("Rights") },
      {
        swapCommit: head,
      },
    );

    await expectStored(user.client, ref);
    // The write moved the head, so the same commit is stale now.
    await expectStale(
      createRights(user.context, { ...rights, rightsName: unique("Rights") }, { swapCommit: head }),
    );
  });

  it("putRecord of a single update: sent with swapRecord, and a stale commit refuses it", async () => {
    const collection = await createCollection(user.context, { title: unique("E2E collection") });
    const head = await latestCommit(user.did);
    const input = { collection: { uri: collection.uri, cid: collection.cid } };

    const updated = await updateCollection(
      user.context,
      { ...input, title: unique("Renamed") },
      { swapCommit: head },
    );

    expect(await expectStored(user.client, updated)).toMatchObject({ title: expect.any(String) });
    await expectStale(
      updateCollection(
        user.context,
        { collection: { uri: updated.uri, cid: updated.cid }, title: unique("Again") },
        { swapCommit: head },
      ),
    );
  });

  describe("a create-only write (putRecord with swapRecord: null)", () => {
    // An account has one profile, so one left by an earlier test would be in the way.
    beforeEach(async () => {
      await user.client.deleteRecord(collections.profile, "self");
    });

    it("lands with a current commit", async () => {
      const ref = await createProfile(
        user.context,
        { displayName: unique("Alice") },
        { swapCommit: await latestCommit(user.did) },
      );

      await expectStored(user.client, ref);
    });

    it("with a stale commit is refused as a stale commit, not as an existing profile", async () => {
      const head = await latestCommit(user.did);
      await moveHead();

      await expectStale(
        createProfile(user.context, { displayName: "Alice" }, { swapCommit: head }),
      );
      await expectMissing(user.client, `at://${user.did}/${collections.profile}/self`);
    });

    it("with a profile that exists, still says it exists", async () => {
      await createProfile(user.context, { displayName: "Alice" });

      const error = await createProfile(
        user.context,
        { displayName: "Again" },
        { swapCommit: await latestCommit(user.did) },
      ).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ProfileAlreadyExistsError);
    });
  });

  it("deleteRecord: a stale commit keeps the record, a current one deletes it", async () => {
    const activity = await newActivity();
    const staleHead = await latestCommit(user.did);
    await moveHead();

    await expectStale(
      deleteActivity(user.context, { activity: { uri: activity.uri } }, { swapCommit: staleHead }),
    );
    await expectStored(user.client, activity);

    const current = await latestCommit(user.did);
    await deleteActivity(
      user.context,
      { activity: { uri: activity.uri } },
      { swapCommit: current },
    );
    await expectMissing(user.client, activity.uri);
    // The PDS has nothing to delete, so a repeat with the commit the delete made stale still
    // succeeds: calling again after an unknown outcome stays safe.
    await expect(
      deleteActivity(user.context, { activity: { uri: activity.uri } }, { swapCommit: current }),
    ).resolves.toBeUndefined();
  });
});
