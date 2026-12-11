import { Client, type LexMap, lexParse } from "@atproto/lex";
import { cidForLex } from "@atproto/lex-cbor";
import { describe, expect, it } from "vitest";
import { createSDKContext } from "../context.js";
import { fakeCgs, ORG } from "../test-utils/fake-cgs.js";
import { CID, DID, json } from "../test-utils/fake-pds.js";
import { fakeRepo, HEAD, methods, refTo, writeOf } from "../test-utils/fake-repo.js";
import {
  addCollectionItems,
  RecordResolutionError,
  WriteOutcomeUnknownError,
  WriteRejectedError,
} from "./index.js";

const COLLECTION = "org.hypercerts.collection";
const ACTIVITY = "org.hypercerts.claim.activity";
const PROFILE = "app.certified.actor.profile";
const BSKY_PROFILE = "app.bsky.actor.profile";
const BADGE_AWARD = "app.certified.badge.award";

const OTHER_CID = "bafkreigzfgfbbunqonmdpxcl3bo2yza3b46o6j5epzovhjkpf47vwl6p7i";
const collectionUri = `at://${DID}/${COLLECTION}/3k2a4b5c6d7e8`;
const profileUri = `at://${DID}/${PROFILE}/self`;
const bskyProfileUri = `at://${DID}/${BSKY_PROFILE}/self`;
const awardUri = `at://${DID}/${BADGE_AWARD}/3k2a4b5c6d7e9`;
const activityUri = `at://${DID}/${ACTIVITY}/3k2a4b5c6d7ea`;

const cidOf = async (record: LexMap) =>
  (await cidForLex(lexParse(JSON.stringify(record)))).toString();

const baseStored: LexMap = {
  $type: COLLECTION,
  type: "favorites",
  title: "My list",
  createdAt: "2024-01-01T00:00:00.000Z",
};

const existingRecords: Record<string, LexMap> = {
  [profileUri]: { $type: PROFILE, displayName: "Alice" },
  [bskyProfileUri]: { $type: BSKY_PROFILE, displayName: "Alice Bsky" },
  [awardUri]: {
    $type: BADGE_AWARD,
    badge: { uri: `at://${DID}/app.certified.badge.definition/3def000000000`, cid: CID },
    subject: { uri: activityUri, cid: CID },
    createdAt: "2024-01-01T00:00:00.000Z",
  },
  [activityUri]: {
    $type: ACTIVITY,
    title: "Planting trees",
    shortDescription: "Trees",
    createdAt: "2024-01-01T00:00:00.000Z",
  },
};

describe("addCollectionItems", () => {
  it("appends a batch of arbitrary record URIs with putRecord + swapRecord and reports types", async () => {
    const { context, requests, puts } = fakeRepo({
      records: { [collectionUri]: baseStored, ...existingRecords },
    });
    const storedCid = await cidOf(baseStored);

    const result = await addCollectionItems(context, {
      collection: { uri: collectionUri, cid: storedCid },
      items: [
        { uri: profileUri },
        { uri: bskyProfileUri },
        { uri: awardUri, weight: "2" },
        { uri: activityUri },
      ],
    });

    expect(methods(requests)).not.toContain("com.atproto.sync.getLatestCommit");
    expect(methods(requests).at(-1)).toBe("com.atproto.repo.putRecord");
    expect(puts).toHaveLength(1);
    expect(puts[0]?.swapRecord).toBe(storedCid);
    expect(result.added).toBe(4);
    expect(result.skipped).toBe(0);
    expect(result.items.map(({ uri, type, created }) => ({ uri, type, created }))).toEqual([
      { uri: profileUri, type: "record", created: false },
      { uri: bskyProfileUri, type: "record", created: false },
      { uri: awardUri, type: "record", created: false },
      { uri: activityUri, type: "activity", created: false },
    ]);
    const writtenItems = puts[0]?.value.items as {
      itemIdentifier: { uri: string; cid: string };
      itemWeight?: string;
    }[];
    expect(writtenItems).toHaveLength(4);
    expect(writtenItems[2]?.itemWeight).toBe("2");
  });

  it("deduplicates against stored items and within input.items by default, without fetching skipped duplicates", async () => {
    const missingDuplicateUri = `at://${DID}/${PROFILE}/missing-but-already-in-list`;
    const populated: LexMap = {
      ...baseStored,
      items: [{ itemIdentifier: { uri: missingDuplicateUri, cid: CID }, itemWeight: "5" }],
    };
    const { context, requests, puts } = fakeRepo({
      records: { [collectionUri]: populated, ...existingRecords },
    });

    const result = await addCollectionItems(context, {
      collection: { uri: collectionUri },
      items: [
        { uri: missingDuplicateUri }, // already in Collection -> skipped, never fetched
        { uri: profileUri }, // new -> added
        { uri: profileUri }, // duplicate in batch -> skipped
      ],
    });

    expect(result.added).toBe(1);
    expect(result.skipped).toBe(2);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.uri).toBe(profileUri);
    // Skipped URI was never requested from PDS.
    expect(requests.some((r) => r.path.includes("missing-but-already-in-list"))).toBe(false);
    // Existing item and its weight were preserved.
    const writtenItems = puts[0]?.value.items as {
      itemIdentifier: { uri: string };
      itemWeight?: string;
    }[];
    expect(writtenItems[0]?.itemWeight).toBe("5");
    expect(writtenItems[1]?.itemIdentifier.uri).toBe(profileUri);
  });

  it("says uploads are not rolled back when collection.cid goes stale during an inline item's upload", async () => {
    const records: Record<string, LexMap> = { [collectionUri]: baseStored };
    const { context, puts } = fakeRepo({
      records,
      onRequest: (method) => {
        if (method === "com.atproto.repo.uploadBlob") {
          records[collectionUri] = { ...baseStored, title: "Edited concurrently" };
        }
      },
    });

    const error = await addCollectionItems(context, {
      collection: { uri: collectionUri, cid: await cidOf(baseStored) },
      items: [
        {
          activity: {
            title: "With a picture",
            shortDescription: "Inline",
            image: new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }),
          },
        },
      ],
    }).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect((error as WriteRejectedError).code).toBe("InvalidSwap");
    expect((error as WriteRejectedError).message).toMatch(
      /blobs uploaded earlier in this call are not rolled back/,
    );
    expect(puts).toHaveLength(0);
  });

  it("returns added: 0 without writing when every item is already in the Collection", async () => {
    const populated: LexMap = {
      ...baseStored,
      items: [{ itemIdentifier: { uri: profileUri, cid: CID } }],
    };
    const storedCid = await cidOf(populated);
    const { context, requests, puts } = fakeRepo({
      records: { [collectionUri]: populated },
    });

    const result = await addCollectionItems(context, {
      collection: { uri: collectionUri, cid: storedCid },
      items: [{ uri: profileUri }],
    });

    expect(result).toEqual({
      uri: collectionUri,
      cid: storedCid,
      added: 0,
      skipped: 1,
      items: [],
    });
    expect(puts).toHaveLength(0);
    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord"]);
  });

  it("refuses to add the Collection to itself, before any request", async () => {
    const { context, requests } = fakeRepo({ records: {} });

    const error = await addCollectionItems(context, {
      collection: { uri: collectionUri },
      items: [{ uri: profileUri }, { uri: collectionUri }],
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect((error as TypeError).message).toMatch(/input\.items\[1\] is the Collection itself/);
    expect(requests).toHaveLength(0);
  });

  it("appends duplicates when deduplicate is false", async () => {
    const populated: LexMap = {
      ...baseStored,
      items: [{ itemIdentifier: { uri: profileUri, cid: CID } }],
    };
    const { context, puts } = fakeRepo({
      records: { [collectionUri]: populated, ...existingRecords },
    });

    const result = await addCollectionItems(context, {
      collection: { uri: collectionUri },
      items: [
        { uri: profileUri, weight: "2" },
        { uri: profileUri, weight: "3" },
      ],
      deduplicate: false,
    });

    expect(result.added).toBe(2);
    expect(result.skipped).toBe(0);
    expect(puts[0]?.value.items).toHaveLength(3);
  });

  it("creates inline new records alongside existing URIs in one atomic applyWrites guarded by swapCommit", async () => {
    const { context, requests, creates, updates, swapCommits } = fakeRepo({
      records: { [collectionUri]: baseStored, ...existingRecords },
    });

    const result = await addCollectionItems(context, {
      collection: { uri: collectionUri },
      items: [
        { activity: { title: "New activity", shortDescription: "Created inline" }, weight: "3" },
        { uri: profileUri },
      ],
    });

    expect(methods(requests)).toContain("com.atproto.sync.getLatestCommit");
    expect(methods(requests).at(-1)).toBe("com.atproto.repo.applyWrites");
    expect(swapCommits).toEqual([HEAD]);
    const createdActivity = writeOf(creates[0] ?? [], ACTIVITY);
    expect(result.added).toBe(2);
    expect(result.skipped).toBe(0);
    expect(result.items[0]).toMatchObject({
      ...refTo(createdActivity),
      type: "activity",
      created: true,
    });
    expect(result.items[1]).toMatchObject({ uri: profileUri, type: "record", created: false });
    expect(writeOf(updates[0] ?? [], COLLECTION).value.items).toHaveLength(2);
  });

  it("fails with InvalidSwap before fetching items when collection.cid is stale, even if items are duplicates", async () => {
    const populated: LexMap = {
      ...baseStored,
      items: [{ itemIdentifier: { uri: profileUri, cid: CID } }],
    };
    const { context, requests } = fakeRepo({
      records: { [collectionUri]: populated, ...existingRecords },
    });

    const error = await addCollectionItems(context, {
      collection: { uri: collectionUri, cid: OTHER_CID },
      items: [{ uri: profileUri }],
    }).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect((error as WriteRejectedError).code).toBe("InvalidSwap");
    expect((error as WriteRejectedError).attempted).toEqual([]);
    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord"]);
  });

  it("enforces the 1,000-item limit after deduplication", async () => {
    const fullItems = Array.from({ length: 1000 }, (_, i) => ({
      itemIdentifier: {
        uri: `at://${DID}/${ACTIVITY}/3item${String(i).padStart(8, "0")}`,
        cid: CID,
      },
    }));
    const full: LexMap = { ...baseStored, items: fullItems };
    const { context, requests } = fakeRepo({
      records: { [collectionUri]: full, ...existingRecords },
    });

    // Adding an already-present item to a 1000-item collection is a no-op (skipped: 1).
    const firstFullUri = fullItems[0]?.itemIdentifier.uri ?? "";
    const noop = await addCollectionItems(context, {
      collection: { uri: collectionUri },
      items: [{ uri: firstFullUri }],
    });
    expect(noop.added).toBe(0);
    expect(noop.skipped).toBe(1);

    // Adding a genuinely new item fails before fetching the item or writing.
    const error = await addCollectionItems(context, {
      collection: { uri: collectionUri },
      items: [{ uri: profileUri }],
    }).catch((e: unknown) => e);
    // It says what is wrong, why and what to do.
    expect((error as Error).message).toBe(
      `addCollectionItems: the Collection ${collectionUri} already lists 1000 items, the most a Collection can hold (1000), so one more cannot be added. No record was written. Remove items first with removeCollectionItems, or create another Collection for it.`,
    );
    expect(requests.some((r) => r.path.includes(PROFILE))).toBe(false);

    const batch = await addCollectionItems(context, {
      collection: { uri: collectionUri },
      items: [{ uri: profileUri }, { uri: awardUri }],
    }).catch((e: unknown) => e);
    expect((batch as Error).message).toMatch(
      /lists 1000 items and adding 2 would reach 1002.*Add fewer items, remove items first with removeCollectionItems, or create another Collection for them\.$/,
    );
  });

  describe("when the outcome of the write is unknown", () => {
    const failed = async (
      items: Parameters<typeof addCollectionItems>[1]["items"],
      deduplicate = true,
    ): Promise<Error> => {
      const { context } = fakeRepo({
        records: { [collectionUri]: baseStored, ...existingRecords },
        putRecord: () => json(500, {}),
        applyWrites: () => json(500, {}),
      });
      const outcome = await addCollectionItems(context, {
        collection: { uri: collectionUri },
        items,
        deduplicate,
      }).catch((e: unknown) => e);
      return outcome as Error;
    };

    it("says that calling again is safe when every item is an existing { uri } and deduplicate is on", async () => {
      const error = await failed([{ uri: profileUri }, { uri: awardUri }]);

      expect(error).toBeInstanceOf(WriteOutcomeUnknownError);
      expect(error.message).toMatch(
        /calling addCollectionItems again is safe: the call reads the Collection first, so a repeat call finds what it adds already listed and writes nothing/,
      );
    });

    it.each([
      [
        "an item that creates a record",
        [{ uri: profileUri }, { activity: { title: "Trees", shortDescription: "Planting trees" } }],
        true,
      ],
      ["deduplicate: false", [{ uri: profileUri }], false],
    ])("does not say so with %s", async (_, items, deduplicate) => {
      const error = await failed(items, deduplicate);

      expect(error).toBeInstanceOf(WriteOutcomeUnknownError);
      expect(error.message).not.toMatch(/again is safe/);
    });
  });

  it("rejects empty items, malformed URIs, wrong collection/repo, invalid stored record, and unauthenticated client", async () => {
    const { context, requests } = fakeRepo({
      records: {
        [collectionUri]: { $type: COLLECTION, createdAt: "2024-01-01T00:00:00.000Z" },
      },
    });

    await expect(
      addCollectionItems(context, { collection: { uri: collectionUri }, items: [] }),
    ).rejects.toThrow(TypeError);

    await expect(
      addCollectionItems(context, {
        collection: { uri: collectionUri },
        items: [{ uri: "at://alice.bsky.social/app.certified.actor.profile/self" }],
      }),
    ).rejects.toThrow(TypeError);

    await expect(
      addCollectionItems(context, {
        collection: { uri: `at://${DID}/${ACTIVITY}/3k2a4b5c6d7e8` },
        items: [{ uri: profileUri }],
      }),
    ).rejects.toThrow(TypeError);

    await expect(
      addCollectionItems(context, {
        collection: { uri: `at://did:plc:other/${COLLECTION}/3k2a4b5c6d7e8` },
        items: [{ uri: profileUri }],
      }),
    ).rejects.toThrow(TypeError);

    expect(requests).toHaveLength(0);

    const malformed = await addCollectionItems(context, {
      collection: { uri: collectionUri },
      items: [{ uri: profileUri }],
    }).catch((err: unknown) => err);
    expect(malformed).toBeInstanceOf(RecordResolutionError);
    expect((malformed as RecordResolutionError).reason).toBe("invalid");

    await expect(
      addCollectionItems(createSDKContext({ client: new Client("https://pds.test") }), {
        collection: { uri: collectionUri },
        items: [{ uri: profileUri }],
      }),
    ).rejects.toThrow(/not authenticated/);
  });

  it("appends items to an organization Collection through CGS", async () => {
    const orgCollectionUri = `at://${ORG}/${COLLECTION}/3k2a4b5c6d7e8`;
    const orgProfileUri = `at://${ORG}/${PROFILE}/self`;
    const { context, requests } = fakeCgs({
      records: {
        [orgCollectionUri]: baseStored,
        [orgProfileUri]: { $type: PROFILE, displayName: "Org" },
      },
    });

    const result = await addCollectionItems(
      context,
      { collection: { uri: orgCollectionUri }, items: [{ uri: orgProfileUri }] },
      { repo: ORG },
    );

    expect(result.added).toBe(1);
    expect(result.items[0]?.type).toBe("record");
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("app.certified.group.repo.putRecord");
  });

  it("re-deduplicates on Read 2 after concurrent additions (both uri-only no-op and mixed inline+uri)", async () => {
    // 1. Existing-only: another writer adds `profileUri` while we resolve it -> Read 2 becomes no-op.
    const uriOnlyRecords: Record<string, LexMap> = {
      [collectionUri]: baseStored,
      ...existingRecords,
    };
    let getCount = 0;
    const uriOnly = fakeRepo({
      records: uriOnlyRecords,
      onRequest: (method) => {
        if (method === "com.atproto.repo.getRecord" && ++getCount === 2) {
          uriOnlyRecords[collectionUri] = {
            ...baseStored,
            items: [{ itemIdentifier: { uri: profileUri, cid: CID } }],
          };
        }
      },
    });
    const noop = await addCollectionItems(uriOnly.context, {
      collection: { uri: collectionUri },
      items: [{ uri: profileUri }],
    });
    expect(noop.added).toBe(0);
    expect(noop.skipped).toBe(1);
    expect(noop.items).toEqual([]);
    expect(uriOnly.puts).toHaveLength(0);

    // 2. Mixed inline Activity + existing URI: URI added concurrently -> only inline Activity appended.
    const mixedRecords: Record<string, LexMap> = {
      [collectionUri]: baseStored,
      ...existingRecords,
    };
    const mixed = fakeRepo({
      records: mixedRecords,
      onRequest: (method) => {
        if (method === "com.atproto.sync.getLatestCommit") {
          mixedRecords[collectionUri] = {
            ...baseStored,
            items: [{ itemIdentifier: { uri: profileUri, cid: CID } }],
          };
        }
      },
    });
    const res = await addCollectionItems(mixed.context, {
      collection: { uri: collectionUri },
      items: [{ activity: { title: "Fresh", shortDescription: "Inline" } }, { uri: profileUri }],
    });
    expect(res.added).toBe(1);
    expect(res.skipped).toBe(1);
    expect(res.items).toHaveLength(1);
    expect(res.items[0]?.type).toBe("activity");
    expect(mixed.creates[0]).toHaveLength(1);
    expect(writeOf(mixed.updates[0] ?? [], COLLECTION).value.items).toHaveLength(2);
  });

  it("validates duplicate entries offline and rejects >200 inline creates before uploading", async () => {
    const { context, requests } = fakeRepo({
      records: { [collectionUri]: baseStored, ...existingRecords },
    });

    // Duplicate URI entry with invalid weight still throws TypeError offline.
    await expect(
      addCollectionItems(context, {
        collection: { uri: collectionUri },
        items: [{ uri: profileUri }, { uri: profileUri, weight: "-5" }],
      }),
    ).rejects.toThrow(TypeError);

    // Duplicate URI entry with unknown field throws TypeError offline.
    await expect(
      addCollectionItems(context, {
        collection: { uri: collectionUri },
        items: [{ uri: profileUri }, { uri: profileUri, cid: CID } as never],
      }),
    ).rejects.toThrow(TypeError);

    expect(requests).toHaveLength(0);

    // 200 inline Activities + 1 Collection update = 201 writes (> 200 limit) rejected before upload.
    const tooManyInline = Array.from({ length: 200 }, (_, i) => ({
      activity: { title: `Act ${i}`, shortDescription: "Desc" },
    }));
    await expect(
      addCollectionItems(context, {
        collection: { uri: collectionUri },
        items: tooManyInline,
      }),
    ).rejects.toThrow(TypeError);
    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord"]);
  });
});
