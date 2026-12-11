import { Client, type LexMap, lexParse } from "@atproto/lex";
import { cidForLex } from "@atproto/lex-cbor";
import { describe, expect, it } from "vitest";
import { createSDKContext } from "../context.js";
import { fakeCgs, ORG } from "../test-utils/fake-cgs.js";
import { CID, DID, json } from "../test-utils/fake-pds.js";
import { fakeRepo, methods } from "../test-utils/fake-repo.js";
import { inlineSignature } from "../test-utils/records.js";
import {
  RecordResolutionError,
  removeCollectionItems,
  WriteOutcomeUnknownError,
  WriteRejectedError,
} from "./index.js";

const COLLECTION = "org.hypercerts.collection";
const ACTIVITY = "org.hypercerts.claim.activity";
const PROFILE = "app.certified.actor.profile";

const OTHER_CID = "bafkreigzfgfbbunqonmdpxcl3bo2yza3b46o6j5epzovhjkpf47vwl6p7i";
const collectionUri = `at://${DID}/${COLLECTION}/3k2a4b5c6d7e8`;
const itemA = `at://${DID}/${PROFILE}/self`;
const itemB = `at://${DID}/${ACTIVITY}/3k2a4b5c6d7ea`;
const itemC = `at://${DID}/${ACTIVITY}/3k2a4b5c6d7eb`;

const cidOf = async (record: LexMap) =>
  (await cidForLex(lexParse(JSON.stringify(record)))).toString();

const populatedStored: LexMap = {
  $type: COLLECTION,
  type: "favorites",
  title: "Saved items",
  items: [
    { itemIdentifier: { uri: itemA, cid: CID }, itemWeight: "1" },
    { itemIdentifier: { uri: itemB, cid: CID }, itemWeight: "2", note: "kept" },
    { itemIdentifier: { uri: itemA, cid: CID }, itemWeight: "3" },
    { itemIdentifier: { uri: itemC, cid: CID } },
  ],
  signatures: [inlineSignature],
  createdAt: "2024-01-01T00:00:00.000Z",
};

describe("removeCollectionItems", () => {
  it("removes all matching entries, preserves remaining items/weights/metadata, and uses putRecord + swapRecord", async () => {
    const { context, requests, puts } = fakeRepo({
      records: { [collectionUri]: populatedStored },
    });
    const storedCid = await cidOf(populatedStored);

    const result = await removeCollectionItems(context, {
      collection: { uri: collectionUri, cid: storedCid },
      items: [{ uri: itemA }, { uri: `at://${DID}/${ACTIVITY}/3notpresent00` }],
    });

    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord", "com.atproto.repo.putRecord"]);
    expect(puts).toHaveLength(1);
    const [put] = puts;
    expect(put?.swapRecord).toBe(storedCid);
    expect(result).toEqual({ uri: collectionUri, cid: put?.cid, removed: 2 });
    expect(put?.value).toEqual(
      lexParse(
        JSON.stringify({
          ...populatedStored,
          items: [
            { itemIdentifier: { uri: itemB, cid: CID }, itemWeight: "2", note: "kept" },
            { itemIdentifier: { uri: itemC, cid: CID } },
          ],
        }),
      ),
    );
  });

  it("stores an empty items list when the last item is removed", async () => {
    const { context, puts } = fakeRepo({
      records: { [collectionUri]: populatedStored },
    });

    const result = await removeCollectionItems(context, {
      collection: { uri: collectionUri },
      items: [{ uri: itemA }, { uri: itemB }, { uri: itemC }],
    });

    expect(result.removed).toBe(4);
    const value = puts[0]?.value ?? {};
    expect(value.items).toEqual([]);
    expect(value.type).toBe("favorites");
    expect(value.title).toBe("Saved items");
  });

  it("returns removed: 0 without sending a write when none of the URIs are present", async () => {
    const { context, requests, puts } = fakeRepo({
      records: { [collectionUri]: populatedStored },
    });
    const storedCid = await cidOf(populatedStored);

    const result = await removeCollectionItems(context, {
      collection: { uri: collectionUri, cid: storedCid },
      items: [{ uri: `at://${DID}/${ACTIVITY}/3absent000000` }],
    });

    expect(result).toEqual({ uri: collectionUri, cid: storedCid, removed: 0 });
    expect(puts).toHaveLength(0);
    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord"]);
  });

  it("fails with InvalidSwap when collection.cid is stale, even if none of the URIs match", async () => {
    const { context, requests } = fakeRepo({
      records: { [collectionUri]: populatedStored },
    });

    const error = await removeCollectionItems(context, {
      collection: { uri: collectionUri, cid: OTHER_CID },
      items: [{ uri: `at://${DID}/${ACTIVITY}/3absent000000` }],
    }).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect((error as WriteRejectedError).code).toBe("InvalidSwap");
    expect((error as WriteRejectedError).attempted).toEqual([]);
    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord"]);
  });

  it("removes an item another app stored with a handle authority", async () => {
    const handleUri = "at://alice.example.com/org.hypercerts.claim.activity/3k2a4b5c6d7ec";
    const stored: LexMap = {
      ...populatedStored,
      items: [
        { itemIdentifier: { uri: handleUri, cid: CID } },
        { itemIdentifier: { uri: itemB, cid: CID } },
      ],
    };
    const { context, puts } = fakeRepo({ records: { [collectionUri]: stored } });

    const result = await removeCollectionItems(context, {
      collection: { uri: collectionUri },
      items: [{ uri: handleUri }],
    });

    expect(result.removed).toBe(1);
    expect(puts[0]?.value.items).toEqual([{ itemIdentifier: { uri: itemB, cid: CID } }]);
  });

  it("rejects empty items, malformed URIs, unknown fields, wrong collection/repo, invalid stored record, and unauthenticated client", async () => {
    const { context, requests } = fakeRepo({
      records: {
        [collectionUri]: { $type: COLLECTION, createdAt: "2024-01-01T00:00:00.000Z" },
      },
    });

    await expect(
      removeCollectionItems(context, { collection: { uri: collectionUri }, items: [] }),
    ).rejects.toThrow(TypeError);

    await expect(
      removeCollectionItems(context, {
        collection: { uri: collectionUri },
        items: [{ uri: "not-an-at-uri" }],
      }),
    ).rejects.toThrow(TypeError);

    await expect(
      removeCollectionItems(context, {
        collection: { uri: collectionUri },
        items: [{ uri: itemA, cid: CID } as never],
      }),
    ).rejects.toThrow(TypeError);

    await expect(
      removeCollectionItems(context, {
        collection: { uri: `at://${DID}/${ACTIVITY}/3k2a4b5c6d7e8` },
        items: [{ uri: itemA }],
      }),
    ).rejects.toThrow(TypeError);

    await expect(
      removeCollectionItems(context, {
        collection: { uri: `at://did:plc:other/${COLLECTION}/3k2a4b5c6d7e8` },
        items: [{ uri: itemA }],
      }),
    ).rejects.toThrow(TypeError);

    expect(requests).toHaveLength(0);

    const malformed = await removeCollectionItems(context, {
      collection: { uri: collectionUri },
      items: [{ uri: itemA }],
    }).catch((err: unknown) => err);
    expect(malformed).toBeInstanceOf(RecordResolutionError);
    expect((malformed as RecordResolutionError).reason).toBe("invalid");

    const missing = await removeCollectionItems(context, {
      collection: { uri: `at://${DID}/${COLLECTION}/3missing00000` },
      items: [{ uri: itemA }],
    }).catch((err: unknown) => err);
    expect(missing).toBeInstanceOf(RecordResolutionError);
    expect((missing as RecordResolutionError).reason).toBe("not_found");

    await expect(
      removeCollectionItems(createSDKContext({ client: new Client("https://pds.test") }), {
        collection: { uri: collectionUri },
        items: [{ uri: itemA }],
      }),
    ).rejects.toThrow(/not authenticated/);
  });

  it("removes items from an organization Collection through CGS with swapRecord", async () => {
    const orgCollectionUri = `at://${ORG}/${COLLECTION}/3k2a4b5c6d7e8`;
    const storedCid = await cidOf(populatedStored);
    const { context, requests } = fakeCgs({
      records: { [orgCollectionUri]: populatedStored },
    });

    const result = await removeCollectionItems(
      context,
      { collection: { uri: orgCollectionUri, cid: storedCid }, items: [{ uri: itemC }] },
      { repo: ORG },
    );

    expect(result.removed).toBe(1);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("app.certified.group.repo.putRecord");
    expect((requests[0]?.body as { swapRecord?: string } | undefined)?.swapRecord).toBe(storedCid);
  });

  it("says calling again is safe when the outcome is unknown, instead of warning of a second application", async () => {
    const { context, requests } = fakeRepo({
      records: { [collectionUri]: populatedStored },
      putRecord: () => json(500, {}),
    });

    const error = await removeCollectionItems(context, {
      collection: { uri: collectionUri },
      items: [{ uri: itemC }],
    }).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(WriteOutcomeUnknownError);
    const { message } = error as WriteOutcomeUnknownError;
    expect(message).toMatch(
      /calling removeCollectionItems again is safe: the call reads the Collection first.*writes nothing/,
    );
    expect(message).not.toMatch(/second time|fixed key|duplicates/);
    // The SDK still does not retry on its own.
    expect(methods(requests).filter((method) => method.endsWith("putRecord"))).toHaveLength(1);
  });

  it("tells a caller who pinned collection.cid to leave it out when calling again", async () => {
    const { context } = fakeRepo({
      records: { [collectionUri]: populatedStored },
      putRecord: () => json(500, {}),
    });

    const error = await removeCollectionItems(context, {
      collection: { uri: collectionUri, cid: await cidOf(populatedStored) },
      items: [{ uri: itemC }],
    }).catch((err: unknown) => err);

    expect((error as Error).message).toMatch(
      /again is safe: without input\.collection\.cid \(with it, a repeat fails with InvalidSwap once the first attempt applied, because the Collection no longer has that CID\), the call reads the Collection first.*writes nothing, most likely from the first attempt\./,
    );
  });

  it("gives the same safe-repeat advice when the outcome of a CGS write is unknown", async () => {
    const orgCollectionUri = `at://${ORG}/${COLLECTION}/3k2a4b5c6d7e8`;
    const { context } = fakeCgs({
      records: { [orgCollectionUri]: populatedStored },
      answer: (request) =>
        request.method === "app.certified.group.repo.putRecord"
          ? json(502, { error: "UpstreamFailure", message: "upstream request failed" })
          : undefined,
    });

    const error = await removeCollectionItems(
      context,
      { collection: { uri: orgCollectionUri }, items: [{ uri: itemC }] },
      { repo: ORG },
    ).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(WriteOutcomeUnknownError);
    expect((error as WriteOutcomeUnknownError).message).toMatch(
      /calling removeCollectionItems again is safe: the call reads the Collection first/,
    );
    expect((error as WriteOutcomeUnknownError).message).not.toMatch(/fixed key|second time/);
  });

  it("handles an empty Collection (no items field) and duplicate URIs in input.items", async () => {
    const emptyStored: LexMap = {
      $type: COLLECTION,
      type: "favorites",
      title: "Empty list",
      createdAt: "2024-01-01T00:00:00.000Z",
    };
    const empty = fakeRepo({ records: { [collectionUri]: emptyStored } });
    const emptyCid = await cidOf(emptyStored);

    const noop = await removeCollectionItems(empty.context, {
      collection: { uri: collectionUri, cid: emptyCid },
      items: [{ uri: itemA }],
    });
    expect(noop).toEqual({ uri: collectionUri, cid: emptyCid, removed: 0 });
    expect(empty.puts).toHaveLength(0);

    // Duplicate URIs in request still remove matching entries cleanly and report exact count.
    const dup = fakeRepo({ records: { [collectionUri]: populatedStored } });
    const res = await removeCollectionItems(dup.context, {
      collection: { uri: collectionUri },
      items: [{ uri: itemB }, { uri: itemB }],
    });
    expect(res.removed).toBe(1);
    expect(dup.puts[0]?.value.items).toHaveLength(3);
  });
});
