import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createActivity, createRights } from "../src/activity/index.js";
import { createBadgeDefinition } from "../src/badge/index.js";
import {
  addActivityToCollection,
  addCollectionItems,
  createCollection,
  removeCollectionItems,
  updateCollection,
  WriteRejectedError,
} from "../src/collection/index.js";
import { createFeature } from "../src/feature/index.js";
import { readE2eEnv } from "./env.js";
import { coordinates, rights, unique } from "./fixtures.js";
import { redirectPlcDirectory } from "./plc.js";
import {
  collections,
  defined,
  expectReferencesResolve,
  expectStored,
  type Ref,
  snapshotCounts,
} from "./records.js";
import { type Account, loginAs, type RewriteRequest } from "./session.js";

let user: Account;
beforeAll(async () => {
  user = await loginAs("user1");
});

const base = () => ({ title: unique("E2E activity"), shortDescription: "Planting native trees" });
const rkeyOf = (uri: string) => uri.slice(uri.lastIndexOf("/") + 1);
const refOnly = ({ uri, cid }: Ref): Ref => ({ uri, cid });

// A Collection that already lists one Activity, as an application or an earlier call left it, and
// the record as the PDS stores it.
async function seedCollection() {
  const first = await createActivity(user.context, base());
  const created = await createCollection(user.context, {
    type: "portfolio",
    title: unique("E2E collection"),
    items: [{ uri: first.uri, weight: "1" }],
  });
  const ref = refOnly(created);
  return { ref, stored: await expectStored(user.client, ref) };
}

// A vocabulary tag's key is chosen by the caller and cannot be reused, so every run uses a new one.
const vocabularyTag = () => ({
  category: "theme",
  key: unique("forest", "-"),
  name: unique("Forest"),
  status: "proposed",
});

// The items a stored Collection lists, as the strong references and weights it holds.
const itemsOf = (stored: Record<string, unknown>) =>
  stored.items as { itemIdentifier: Ref; itemWeight?: string }[];

describe("createCollection with new records", () => {
  it("stores the Collection, its nested records and a child Collection in one write, and every reference resolves", async () => {
    const existing = await createActivity(user.context, base());
    const before = await snapshotCounts(user.client);

    const result = await createCollection(user.context, {
      type: "portfolio",
      title: unique("E2E collection"),
      description: "Everything we do in the valley.",
      location: coordinates,
      tags: [vocabularyTag()],
      items: [
        {
          activity: {
            ...base(),
            locations: [coordinates],
            // Inline: stored in the Activity, no record of its own.
            contributors: [{ identity: { inline: "did:plc:bob456" }, details: { inline: "Lead" } }],
          },
          weight: "2",
        },
        { feature: { type: "zone", title: unique("E2E feature") } },
        {
          collection: {
            title: unique("E2E child collection"),
            items: [{ uri: existing.uri, weight: "0.5" }],
          },
        },
      ],
    });

    // The Collection and every record it points at exist with the CIDs the SDK reported.
    const stored = await expectStored(user.client, result);
    await expectReferencesResolve(user.client, stored);
    const [activityItem, featureItem, childItem] = result.items;
    expect(result.items.map(({ type, created }) => [type, created])).toEqual([
      ["activity", true],
      ["feature", true],
      ["collection", true],
    ]);
    expect(itemsOf(stored)).toEqual([
      { itemIdentifier: refOnly(defined(activityItem)), itemWeight: "2" },
      { itemIdentifier: refOnly(defined(featureItem)) },
      { itemIdentifier: refOnly(defined(childItem)) },
    ]);

    // The new Activity holds its new location by reference and its contributor inline.
    const activity = await expectStored(user.client, defined(activityItem));
    expect(await expectReferencesResolve(user.client, activity)).toHaveLength(1);
    expect(activity.contributors).toEqual([
      {
        contributorIdentity: {
          $type: "org.hypercerts.claim.activity#contributorIdentity",
          identity: "did:plc:bob456",
        },
        contributionDetails: {
          $type: "org.hypercerts.claim.activity#contributorRole",
          role: "Lead",
        },
      },
    ]);

    // The child Collection lists the existing Activity at the version that was read.
    const child = await expectStored(user.client, defined(childItem));
    expect(itemsOf(child)).toEqual([{ itemIdentifier: refOnly(existing), itemWeight: "0.5" }]);

    // Two Collections, one Activity, one Feature, two locations and one tag; nothing else.
    expect(await snapshotCounts(user.client)).toEqual({
      ...before,
      collection: before.collection + 2,
      activity: before.activity + 1,
      feature: before.feature + 1,
      location: before.location + 2,
      vocabularyTag: before.vocabularyTag + 1,
    });
  });

  it("mixes new and reused records: a new Activity at an existing location, and an existing Feature", async () => {
    const seed = await createActivity(user.context, { ...base(), locations: [coordinates] });
    const location = refOnly(defined(seed.locations[0]));
    const feature = await createFeature(user.context, { title: unique("E2E feature") });
    const before = await snapshotCounts(user.client);

    const result = await createCollection(user.context, {
      title: unique("E2E collection"),
      location: { uri: location.uri },
      items: [
        { activity: { ...base(), locations: [{ uri: location.uri }] } },
        { uri: feature.uri },
      ],
    });

    expect(result.location).toEqual({ ...location, created: false });
    const [activityItem, featureItem] = result.items;
    expect(featureItem).toEqual({ ...refOnly(feature), type: "feature", created: false });
    expect(activityItem).toMatchObject({ type: "activity", created: true });
    // The new Activity points at the reused location, not a copy of it.
    const activity = await expectStored(user.client, defined(activityItem));
    expect(await expectReferencesResolve(user.client, activity)).toEqual([location]);
    const stored = await expectStored(user.client, result);
    expect(itemsOf(stored)).toEqual([
      { itemIdentifier: refOnly(defined(activityItem)) },
      { itemIdentifier: refOnly(feature) },
    ]);
    // Only the Collection and the Activity are new.
    expect(await snapshotCounts(user.client)).toEqual({
      ...before,
      collection: before.collection + 1,
      activity: before.activity + 1,
    });
  });
});

describe("createCollection reusing another account's records", () => {
  beforeAll(() => redirectPlcDirectory(readE2eEnv().plcUrl));
  afterAll(() => vi.unstubAllGlobals());

  it("lists them at the version it read without writing to either account's copies", async () => {
    const other = await loginAs("user2");
    expect(other.did, "SDK_E2E_USER2 must be a different account than SDK_E2E_USER1").not.toBe(
      user.did,
    );
    const theirs = await createActivity(other.context, { ...base(), locations: [coordinates] });
    const theirLocation = refOnly(defined(theirs.locations[0]));
    const userBefore = await snapshotCounts(user.client);
    const otherBefore = await snapshotCounts(other.client);

    const result = await createCollection(user.context, {
      title: unique("E2E collection"),
      location: { uri: theirLocation.uri },
      items: [{ uri: theirs.uri, weight: "1" }],
    });

    expect(result.location).toEqual({ ...theirLocation, created: false });
    expect(result.items).toEqual([{ ...refOnly(theirs), type: "activity", created: false }]);
    const stored = await expectStored(user.client, result);
    await expectReferencesResolve(user.client, stored);
    expect(itemsOf(stored)).toEqual([{ itemIdentifier: refOnly(theirs), itemWeight: "1" }]);
    expect(await snapshotCounts(user.client)).toEqual({
      ...userBefore,
      collection: userBefore.collection + 1,
    });
    expect(await snapshotCounts(other.client)).toEqual(otherBefore);
  });
});

describe("createCollection when the PDS rejects one record of the write", () => {
  // Gives the Feature in an applyWrites request the record key of `taken`, a Feature that already
  // exists, so the PDS must refuse that one create. Counts the requests it changed.
  function collideFeatureWith(taken: Ref): RewriteRequest & { rewritten: number } {
    const rkey = defined(taken.uri.split("/").at(-1));
    const rewrite = (path: string, init: RequestInit): RequestInit => {
      if (!path.includes("com.atproto.repo.applyWrites") || typeof init.body !== "string") {
        return init;
      }
      const body = JSON.parse(init.body) as { writes: { collection: string; rkey: string }[] };
      const write = defined(body.writes.find((w) => w.collection === collections.feature));
      write.rkey = rkey;
      rewrite.rewritten += 1;
      return { ...init, body: JSON.stringify(body) };
    };
    rewrite.rewritten = 0;
    return rewrite;
  }

  it("creates none of the records, nested ones included", async () => {
    const taken = await createFeature(user.context, { title: unique("E2E feature") });
    const rewrite = collideFeatureWith(taken);
    const tampered = await loginAs("user1", rewrite);
    const before = await snapshotCounts(user.client);

    // The PDS answers a create on an existing record key with HTTP 500, so the outcome is unknown
    // to the SDK; the counts show nothing was written.
    await expect(
      createCollection(tampered.context, {
        title: unique("E2E collection"),
        location: coordinates,
        items: [
          { activity: { ...base(), locations: [coordinates] } },
          { feature: { title: unique("E2E feature") } },
          { collection: { title: unique("E2E child collection") } },
        ],
      }),
    ).rejects.toMatchObject({ name: "WriteOutcomeUnknownError" });

    expect(rewrite.rewritten, "the applyWrites request was not changed").toBe(1);
    expect(await snapshotCounts(user.client)).toEqual(before);
    await expectStored(user.client, taken);
  });
});

describe("addActivityToCollection", () => {
  it("stores a new Activity, its records and the new version of the Collection together", async () => {
    const seeded = await seedCollection();
    const before = await snapshotCounts(user.client);

    const result = await addActivityToCollection(user.context, {
      collection: { uri: seeded.ref.uri },
      activity: { ...base(), rights, locations: [coordinates] },
      weight: "2.5",
    });

    // The Activity and its two new records exist and reference each other by the stored CIDs.
    expect(result.activity.created).toBe(true);
    const activity = await expectStored(user.client, result.activity);
    expect(await expectReferencesResolve(user.client, activity)).toHaveLength(2);
    // The Collection is stored at the CID the SDK reported, under the same URI, with everything
    // else as it was and the new item last.
    expect(result.uri).toBe(seeded.ref.uri);
    expect(result.cid).not.toBe(seeded.ref.cid);
    const stored = await expectStored(user.client, result);
    expect(stored).toEqual({
      ...seeded.stored,
      items: [
        ...itemsOf(seeded.stored),
        { itemIdentifier: refOnly(result.activity), itemWeight: "2.5" },
      ],
    });
    expect(await snapshotCounts(user.client)).toEqual({
      ...before,
      activity: before.activity + 1,
      rights: before.rights + 1,
      location: before.location + 1,
    });
  });

  it("writes nothing when another write to the account lands between the read and the write", async () => {
    const seeded = await seedCollection();
    // Just before the SDK sends its write, a second client writes an unrelated record to the same
    // account, which moves the repository past the commit the SDK read.
    let interfered = 0;
    const interfering = await loginAs("user1", async (path, init) => {
      if (path.includes("com.atproto.repo.applyWrites")) {
        interfered += 1;
        await createRights(user.context, rights);
      }
      return init;
    });
    const before = await snapshotCounts(user.client);

    await expect(
      addActivityToCollection(interfering.context, {
        collection: { uri: seeded.ref.uri },
        activity: { ...base(), rights, locations: [coordinates] },
      }),
    ).rejects.toMatchObject({ name: "WriteRejectedError", code: "InvalidSwap" });

    expect(interfered, "the applyWrites request was not intercepted").toBe(1);
    // Only the unrelated record exists: no Activity, no supporting records, and the Collection is
    // the version it was.
    expect(await snapshotCounts(user.client)).toEqual({ ...before, rights: before.rights + 1 });
    await expectStored(user.client, seeded.ref);
  });
});

describe("addActivityToCollection with an existing Activity under concurrent writes", () => {
  it("is not refused when an unrelated record is written between the read and the write", async () => {
    const seeded = await seedCollection();
    const existing = await createActivity(user.context, base());
    let interfered = 0;
    const interfering = await loginAs("user1", async (path, init) => {
      if (path.includes("com.atproto.repo.putRecord")) {
        interfered += 1;
        await createRights(user.context, rights);
      }
      return init;
    });

    const result = await addActivityToCollection(interfering.context, {
      collection: { uri: seeded.ref.uri },
      activity: { uri: existing.uri },
    });

    // The repository moved, but the Collection did not, so the write is accepted.
    expect(interfered, "the putRecord request was not intercepted").toBe(1);
    const stored = await expectStored(user.client, result);
    expect(itemsOf(stored)).toEqual([
      ...itemsOf(seeded.stored),
      { itemIdentifier: refOnly(existing) },
    ]);
  });

  it("writes nothing when the Collection itself changes between the read and the write", async () => {
    const seeded = await seedCollection();
    const [existing, other] = [
      await createActivity(user.context, base()),
      await createActivity(user.context, base()),
    ];
    let interfered = 0;
    const interfering = await loginAs("user1", async (path, init) => {
      if (path.includes("com.atproto.repo.putRecord") && interfered++ === 0) {
        // Another writer adds an item to the same Collection first.
        await addActivityToCollection(user.context, {
          collection: { uri: seeded.ref.uri },
          activity: { uri: other.uri },
        });
      }
      return init;
    });

    const error = await addActivityToCollection(interfering.context, {
      collection: { uri: seeded.ref.uri },
      activity: { uri: existing.uri },
    }).catch((e) => e);

    expect(error).toMatchObject({ name: "WriteRejectedError", code: "InvalidSwap" });
    expect(error.message).toMatch(/the Collection changed since it was read/);
    // Only the other writer's item is stored: the stale write did not overwrite it.
    const { body } = await user.client.getRecord(
      "org.hypercerts.collection",
      rkeyOf(seeded.ref.uri),
      {
        repo: user.did,
      },
    );
    expect(itemsOf(body.value).map((item) => item.itemIdentifier.uri)).toEqual([
      ...itemsOf(seeded.stored).map((item) => item.itemIdentifier.uri),
      other.uri,
    ]);
  });
});

describe("addActivityToCollection with another account's Activity", () => {
  beforeAll(() => redirectPlcDirectory(readE2eEnv().plcUrl));
  afterAll(() => vi.unstubAllGlobals());

  it("lists it at the version it read without writing to either account's copies", async () => {
    const other = await loginAs("user2");
    expect(other.did, "SDK_E2E_USER2 must be a different account than SDK_E2E_USER1").not.toBe(
      user.did,
    );
    const theirs = await createActivity(other.context, base());
    const seeded = await seedCollection();
    const userBefore = await snapshotCounts(user.client);
    const otherBefore = await snapshotCounts(other.client);

    const result = await addActivityToCollection(user.context, {
      collection: { uri: seeded.ref.uri },
      activity: { uri: theirs.uri },
      weight: "1",
    });

    expect(result.activity).toEqual({ ...refOnly(theirs), created: false });
    const stored = await expectStored(user.client, result);
    await expectReferencesResolve(user.client, stored);
    expect(itemsOf(stored)).toEqual([
      ...itemsOf(seeded.stored),
      { itemIdentifier: refOnly(theirs), itemWeight: "1" },
    ]);
    // The Collection was updated and nothing was created, in either account.
    expect(await snapshotCounts(user.client)).toEqual(userBefore);
    expect(await snapshotCounts(other.client)).toEqual(otherBefore);
  });
});

describe("updateCollection, addCollectionItems and removeCollectionItems", () => {
  it("supports arbitrary record URIs, metadata patches/clears, stale CID rejection, batch dedup, and removal", async () => {
    const badgeDef = await createBadgeDefinition(user.context, {
      badgeType: unique("endorsement", "-"),
      title: unique("E2E Badge"),
      description: "Test badge definition used as a non-activity collection item",
    });
    const activity = await createActivity(user.context, base());

    // createCollection accepts arbitrary record URIs (e.g. badge definitions) alongside Activities.
    const created = await createCollection(user.context, {
      type: "favorites",
      title: unique("E2E List"),
      shortDescription: "Original summary",
      items: [{ uri: badgeDef.uri, weight: "2" }],
    });
    expect(created.items).toEqual([{ ...refOnly(badgeDef), type: "record", created: false }]);

    // updateCollection patches title and clears shortDescription while preserving type and items.
    const updated = await updateCollection(user.context, {
      collection: refOnly(created),
      title: unique("E2E List Updated"),
      shortDescription: null,
      description: "Updated long description",
    });
    const afterUpdate = await expectStored(user.client, updated);
    expect(afterUpdate.type).toBe("favorites");
    expect("shortDescription" in afterUpdate).toBe(false);
    expect(afterUpdate.description).toEqual({
      $type: "org.hypercerts.defs#descriptionString",
      value: "Updated long description",
    });
    expect(itemsOf(afterUpdate)).toEqual([{ itemIdentifier: refOnly(badgeDef), itemWeight: "2" }]);

    // Stale CID fails with InvalidSwap before writing.
    const staleError = await updateCollection(user.context, {
      collection: refOnly(created),
      title: "Should fail",
    }).catch((err: unknown) => err);
    expect(staleError).toBeInstanceOf(WriteRejectedError);
    expect((staleError as WriteRejectedError).code).toBe("InvalidSwap");

    // addCollectionItems deduplicates existing URIs and appends genuinely new ones.
    const added = await addCollectionItems(user.context, {
      collection: refOnly(updated),
      items: [{ uri: badgeDef.uri }, { uri: activity.uri, weight: "3" }, { uri: activity.uri }],
    });
    expect(added.added).toBe(1);
    expect(added.skipped).toBe(2);
    expect(added.items).toEqual([{ ...refOnly(activity), type: "activity", created: false }]);

    // removeCollectionItems removes one item while preserving remaining item weights.
    const afterRemoveOne = await removeCollectionItems(user.context, {
      collection: refOnly(added),
      items: [{ uri: badgeDef.uri }],
    });
    expect(afterRemoveOne.removed).toBe(1);
    const remainingStored = await expectStored(user.client, afterRemoveOne);
    expect(itemsOf(remainingStored)).toEqual([
      { itemIdentifier: refOnly(activity), itemWeight: "3" },
    ]);

    // Removing the last item stores an empty `items` list.
    const afterRemoveAll = await removeCollectionItems(user.context, {
      collection: refOnly(afterRemoveOne),
      items: [{ uri: activity.uri }],
    });
    expect(afterRemoveAll.removed).toBe(1);
    const emptyStored = await expectStored(user.client, afterRemoveAll);
    expect(emptyStored.items).toEqual([]);
  });
});

describe("updateCollection with items", () => {
  it("replaces the list in one write: reorders, reweights, removes, adds a record and a new Activity, keeps stored weights, then empties and clears it", async () => {
    const [first, second, third] = [
      await createActivity(user.context, base()),
      await createActivity(user.context, base()),
      await createActivity(user.context, base()),
    ];
    const created = await createCollection(user.context, {
      type: "portfolio",
      title: unique("E2E collection"),
      items: [
        { uri: first.uri, weight: "1" },
        { uri: second.uri, weight: "2" },
      ],
    });

    // `third` first, `first` reweighted and moved, `second` dropped, and a new Activity created in
    // the same write.
    const replaced = await updateCollection(user.context, {
      collection: refOnly(created),
      items: [
        { uri: third.uri, weight: "5" },
        { uri: first.uri, weight: "3" },
        { activity: base() },
      ],
    });

    expect(replaced.items?.map((item) => item.created)).toEqual([false, false, true]);
    const stored = await expectStored(user.client, replaced);
    expect(stored.type).toBe("portfolio");
    const items = itemsOf(stored);
    expect(items.map((item) => item.itemIdentifier.uri)).toEqual([
      third.uri,
      first.uri,
      replaced.items?.[2]?.uri,
    ]);
    expect(items.map((item) => item.itemWeight)).toEqual(["5", "3", undefined]);
    // `first` is listed at the CID the Collection already stored for it.
    expect(items[1]?.itemIdentifier).toEqual(refOnly(first));
    await expectReferencesResolve(user.client, stored);

    // Reordering without weights keeps the stored ones, and `null` removes one.
    const reordered = await updateCollection(user.context, {
      collection: refOnly(replaced),
      items: [{ uri: first.uri }, { uri: third.uri, weight: null }],
    });
    const reorderedItems = itemsOf(await expectStored(user.client, reordered));
    expect(reorderedItems.map((item) => item.itemIdentifier.uri)).toEqual([first.uri, third.uri]);
    expect(reorderedItems.map((item) => item.itemWeight)).toEqual(["3", undefined]);

    const emptied = await updateCollection(user.context, {
      collection: refOnly(reordered),
      items: [],
    });
    expect(itemsOf(await expectStored(user.client, emptied))).toEqual([]);

    const cleared = await updateCollection(user.context, {
      collection: refOnly(emptied),
      items: null,
    });
    expect("items" in (await expectStored(user.client, cleared))).toBe(false);

    // The old version is no longer the current one.
    const staleError = await updateCollection(user.context, {
      collection: refOnly(replaced),
      items: [{ uri: first.uri }],
    }).catch((err: unknown) => err);
    expect(staleError).toBeInstanceOf(WriteRejectedError);
    expect((staleError as WriteRejectedError).code).toBe("InvalidSwap");
  });
});
