import { Client, type LexMap, lexParse } from "@atproto/lex";
import { cidForLex } from "@atproto/lex-cbor";
import { describe, expect, expectTypeOf, it } from "vitest";
import { createSDKContext } from "../context.js";
import { fakeCgs, ORG } from "../test-utils/fake-cgs.js";
import { CID, DID, json } from "../test-utils/fake-pds.js";
import { fakeRepo, HEAD, methods, refTo, writeOf } from "../test-utils/fake-repo.js";
import { inlineSignature } from "../test-utils/records.js";
import {
  RecordAlreadyExistsError,
  RecordResolutionError,
  ServiceAuthError,
  type UpdateCollectionInput,
  type UpdateCollectionItemInput,
  updateCollection,
  WriteRejectedError,
} from "./index.js";

const COLLECTION = "org.hypercerts.collection";
const LOCATION = "app.certified.location";
const TAG = "org.hypercerts.vocab.tag";
const ACTIVITY = "org.hypercerts.claim.activity";

const OTHER_CID = "bafkreigzfgfbbunqonmdpxcl3bo2yza3b46o6j5epzovhjkpf47vwl6p7i";
const collectionUri = `at://${DID}/${COLLECTION}/3k2a4b5c6d7e8`;
const existingLocationUri = `at://${DID}/${LOCATION}/3k2a4b5c6d7e9`;
const existingTagUri = `at://${DID}/${TAG}/theme.forest`;

const cidOf = async (record: LexMap) =>
  (await cidForLex(lexParse(JSON.stringify(record)))).toString();

const baseStored: LexMap = {
  $type: COLLECTION,
  type: "favorites",
  title: "Original list",
  shortDescription: "Short summary with @alice",
  shortDescriptionFacets: [
    {
      index: { byteStart: 19, byteEnd: 25 },
      features: [{ $type: "app.bsky.richtext.facet#mention", did: DID }],
    },
  ],
  description: {
    $type: "pub.leaflet.pages.linearDocument",
    blocks: [],
  },
  langs: ["en"],
  avatar: { $type: "org.hypercerts.defs#uri", uri: "https://example.com/old-avatar.png" },
  banner: { $type: "org.hypercerts.defs#uri", uri: "https://example.com/old-banner.png" },
  items: [
    {
      itemIdentifier: { uri: `at://${DID}/${ACTIVITY}/3jzfcijpj2z2a`, cid: CID },
      itemWeight: "2",
      extra: "preserved",
    },
  ],
  signatures: [inlineSignature],
  createdAt: "2024-01-01T00:00:00.000Z",
};

describe("updateCollection", () => {
  it("updates scalar fields with a single putRecord guarded by swapRecord and preserves untouched fields", async () => {
    const { context, requests, puts } = fakeRepo({
      records: { [collectionUri]: baseStored },
    });
    const storedCid = await cidOf(baseStored);

    const result = await updateCollection(context, {
      collection: { uri: collectionUri, cid: storedCid },
      title: "Renamed list",
      langs: ["en", "sv"],
    });

    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord", "com.atproto.repo.putRecord"]);
    expect(puts).toHaveLength(1);
    const [put] = puts;
    expect(put?.swapRecord).toBe(storedCid);
    expect(put?.rkey).toBe("3k2a4b5c6d7e8");
    // type, shortDescription, shortDescriptionFacets, Leaflet description, avatar, banner, items,
    // signatures and createdAt stay completely untouched.
    expect(put?.value).toEqual(
      lexParse(
        JSON.stringify({
          ...baseStored,
          title: "Renamed list",
          langs: ["en", "sv"],
        }),
      ),
    );
    expect(result).toEqual({ uri: collectionUri, cid: put?.cid });
  });

  it("clears optional fields with null and removes stale shortDescriptionFacets", async () => {
    const { context, puts } = fakeRepo({
      records: { [collectionUri]: baseStored },
    });

    await updateCollection(context, {
      collection: { uri: collectionUri },
      shortDescription: null,
      description: null,
      langs: null,
      avatar: null,
      banner: null,
    });

    const value = puts[0]?.value ?? {};
    expect("shortDescription" in value).toBe(false);
    expect("shortDescriptionFacets" in value).toBe(false);
    expect("description" in value).toBe(false);
    expect("langs" in value).toBe(false);
    expect("avatar" in value).toBe(false);
    expect("banner" in value).toBe(false);
    expect(value.type).toBe("favorites");
    expect(value.items).toEqual(baseStored.items);
  });

  it("refuses title: null, which a required field cannot take, before any request", async () => {
    const { context, requests } = fakeRepo({ records: { [collectionUri]: baseStored } });

    await expect(
      updateCollection(context, { collection: { uri: collectionUri }, title: null as never }),
    ).rejects.toThrow(
      "updateCollection: input.title cannot be null: it is required on the record. Omit it to keep the current value.",
    );
    expect(requests).toHaveLength(0);
  });

  it("refuses shortDescriptionFacets when the Collection would have no shortDescription", async () => {
    const { context, puts } = fakeRepo({ records: { [collectionUri]: baseStored } });

    const error = await updateCollection(context, {
      collection: { uri: collectionUri },
      shortDescription: null,
      shortDescriptionFacets: baseStored.shortDescriptionFacets as never,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect((error as TypeError).message).toMatch(/no shortDescription for the facets/);
    expect(puts).toHaveLength(0);
  });

  it("drops stale shortDescriptionFacets when shortDescription changes, but keeps them when unchanged", async () => {
    const unchanged = fakeRepo({ records: { [collectionUri]: baseStored } });
    await updateCollection(unchanged.context, {
      collection: { uri: collectionUri },
      shortDescription: baseStored.shortDescription as string,
    });
    expect(unchanged.puts[0]?.value.shortDescriptionFacets).toEqual(
      baseStored.shortDescriptionFacets,
    );

    const changed = fakeRepo({ records: { [collectionUri]: baseStored } });
    await updateCollection(changed.context, {
      collection: { uri: collectionUri },
      shortDescription: "Completely different summary",
    });
    expect("shortDescriptionFacets" in (changed.puts[0]?.value ?? {})).toBe(false);
  });

  it("uploads avatar and banner blobs after verifying the Collection and re-reads before writing", async () => {
    const { context, requests, puts } = fakeRepo({
      records: { [collectionUri]: baseStored },
    });
    const avatarBlob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    const bannerBlob = new Blob([new Uint8Array([4, 5, 6])], { type: "image/webp" });

    await updateCollection(context, {
      collection: { uri: collectionUri },
      avatar: avatarBlob,
      banner: bannerBlob,
    });

    expect(methods(requests)).toEqual([
      "com.atproto.repo.getRecord",
      "com.atproto.repo.uploadBlob",
      "com.atproto.repo.uploadBlob",
      "com.atproto.repo.getRecord",
      "com.atproto.repo.putRecord",
    ]);
    const value = puts[0]?.value;
    expect(value?.avatar).toMatchObject({ $type: "org.hypercerts.defs#smallImage" });
    expect(value?.banner).toMatchObject({ $type: "org.hypercerts.defs#largeImage" });
  });

  it("creates new location and tags in one atomic applyWrites guarded by swapCommit", async () => {
    const { context, requests, creates, updates, swapCommits } = fakeRepo({
      records: { [collectionUri]: baseStored },
    });

    const result = await updateCollection(context, {
      collection: { uri: collectionUri },
      description: "Plain text long description",
      location: {
        lpVersion: "1.0.0",
        srs: "EPSG:4326",
        locationType: "coordinate-decimal",
        location: { uri: "https://example.com/loc" },
      },
      tags: [{ category: "theme", key: "forest", name: "Forest", status: "proposed" }],
    });

    expect(methods(requests)).toEqual([
      "com.atproto.repo.getRecord",
      "com.atproto.repo.getRecord", // checks tag key is free
      "com.atproto.sync.getLatestCommit",
      "com.atproto.repo.getRecord", // re-reads Collection after head
      "com.atproto.repo.applyWrites",
    ]);
    expect(swapCommits).toEqual([HEAD]);
    const loc = writeOf(creates[0] ?? [], LOCATION);
    const tag = writeOf(creates[0] ?? [], TAG);
    const update = writeOf(updates[0] ?? [], COLLECTION);
    expect(update.value.description).toEqual({
      $type: "org.hypercerts.defs#descriptionString",
      value: "Plain text long description",
    });
    expect(update.value.location).toEqual(refTo(loc));
    expect(update.value.tags).toEqual([refTo(tag)]);
    expect(result).toEqual({
      uri: collectionUri,
      cid: update.cid,
      location: { ...refTo(loc), created: true },
      tags: [{ ...refTo(tag), created: true }],
    });
  });

  it("reuses existing location and tag URIs via putRecord without reading head", async () => {
    const { context, requests, puts } = fakeRepo({
      records: {
        [collectionUri]: baseStored,
        [existingLocationUri]: {
          $type: LOCATION,
          lpVersion: "1.0.0",
          srs: "EPSG:4326",
          locationType: "coordinate-decimal",
          location: { $type: "org.hypercerts.defs#uri", uri: "https://example.com/loc" },
          createdAt: "2024-01-01T00:00:00.000Z",
        },
        [existingTagUri]: {
          $type: TAG,
          category: "theme",
          key: "forest",
          name: "Forest",
          status: "proposed",
          createdAt: "2024-01-01T00:00:00.000Z",
        },
      },
    });

    const result = await updateCollection(context, {
      collection: { uri: collectionUri },
      location: { uri: existingLocationUri },
      tags: [{ uri: existingTagUri }],
    });

    expect(methods(requests)).not.toContain("com.atproto.sync.getLatestCommit");
    expect(methods(requests).at(-1)).toBe("com.atproto.repo.putRecord");
    expect(result.location?.created).toBe(false);
    expect(result.tags?.[0]?.created).toBe(false);
    expect(puts[0]?.value.location).toEqual({
      uri: existingLocationUri,
      cid: result.location?.cid,
    });
  });

  it("fails with InvalidSwap before uploading blobs when collection.cid does not match", async () => {
    const { context, requests } = fakeRepo({
      records: { [collectionUri]: baseStored },
    });
    const avatarBlob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });

    const error = await updateCollection(context, {
      collection: { uri: collectionUri, cid: OTHER_CID },
      avatar: avatarBlob,
    }).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect((error as WriteRejectedError).code).toBe("InvalidSwap");
    expect((error as WriteRejectedError).status).toBe(400);
    expect((error as WriteRejectedError).attempted).toEqual([]);
    // The advice names the input to change, as the singleton updates do.
    expect((error as WriteRejectedError).message).toMatch(/or without input\.collection\.cid\.$/);
    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord"]);
  });

  it("rejects bad scalar fields before uploading blobs", async () => {
    const { context, requests } = fakeRepo({
      records: { [collectionUri]: baseStored },
    });
    const avatarBlob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });

    await expect(
      updateCollection(context, {
        collection: { uri: collectionUri },
        title: "a".repeat(801),
        avatar: avatarBlob,
      }),
    ).rejects.toThrow(TypeError);

    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord"]);
  });

  it("rejects empty updates, unknown fields, wrong collection/repo, invalid blob MIME, and invalid stored records", async () => {
    const { context, requests } = fakeRepo({
      records: {
        [collectionUri]: { $type: COLLECTION, createdAt: "2024-01-01T00:00:00.000Z" }, // missing title
      },
    });

    // No fields to update
    await expect(updateCollection(context, { collection: { uri: collectionUri } })).rejects.toThrow(
      TypeError,
    );

    // Unknown field (`type` cannot be changed via updateCollection)
    await expect(
      updateCollection(context, {
        collection: { uri: collectionUri },
        type: "project",
      } as never),
    ).rejects.toThrow(TypeError);

    // Full result passed as `collection` (extra keys rejected)
    await expect(
      updateCollection(context, {
        collection: { uri: collectionUri, cid: CID, items: [] } as never,
        title: "New",
      }),
    ).rejects.toThrow(TypeError);

    // Wrong collection NSID
    await expect(
      updateCollection(context, {
        collection: { uri: `at://${DID}/${ACTIVITY}/3k2a4b5c6d7e8` },
        title: "New",
      }),
    ).rejects.toThrow(TypeError);

    // Another account's repo
    await expect(
      updateCollection(context, {
        collection: { uri: `at://did:plc:other/${COLLECTION}/3k2a4b5c6d7e8` },
        title: "New",
      }),
    ).rejects.toThrow(TypeError);

    // Disallowed blob MIME rejected before any network call
    await expect(
      updateCollection(context, {
        collection: { uri: collectionUri },
        avatar: new Blob(["hello"], { type: "text/plain" }),
      }),
    ).rejects.toThrow(TypeError);

    expect(requests).toHaveLength(0);

    // Malformed stored Collection throws RecordResolutionError("invalid")
    const malformed = await updateCollection(context, {
      collection: { uri: collectionUri },
      title: "New",
    }).catch((err: unknown) => err);
    expect(malformed).toBeInstanceOf(RecordResolutionError);
    expect((malformed as RecordResolutionError).reason).toBe("invalid");

    // Missing Collection throws RecordResolutionError("not_found")
    const missing = await updateCollection(context, {
      collection: { uri: `at://${DID}/${COLLECTION}/3missing00000` },
      title: "New",
    }).catch((err: unknown) => err);
    expect(missing).toBeInstanceOf(RecordResolutionError);
    expect((missing as RecordResolutionError).reason).toBe("not_found");

    // Unauthenticated client
    await expect(
      updateCollection(createSDKContext({ client: new Client("https://pds.test") }), {
        collection: { uri: collectionUri },
        title: "New",
      }),
    ).rejects.toThrow(/not authenticated/);
  });

  it("updates an organization Collection through CGS with swapRecord and surfaces ServiceAuthError", async () => {
    const orgCollectionUri = `at://${ORG}/${COLLECTION}/3k2a4b5c6d7e8`;
    const storedCid = await cidOf(baseStored);
    const { context, requests } = fakeCgs({
      records: { [orgCollectionUri]: baseStored },
    });

    const result = await updateCollection(
      context,
      { collection: { uri: orgCollectionUri, cid: storedCid }, title: "Org list renamed" },
      { repo: ORG },
    );

    expect(result.uri).toBe(orgCollectionUri);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("app.certified.group.repo.putRecord");
    expect((requests[0]?.body as { swapRecord?: string } | undefined)?.swapRecord).toBe(storedCid);

    const authFailed = fakeCgs({
      records: { [orgCollectionUri]: baseStored },
      refuseServiceAuth: () => json(401, { error: "AuthRequired", message: "denied" }),
    });
    await expect(
      updateCollection(
        authFailed.context,
        { collection: { uri: orgCollectionUri }, title: "Fail" },
        { repo: ORG },
      ),
    ).rejects.toThrow(ServiceAuthError);
  });

  it("rejects >20 tags offline, and fails slot/scalar errors before uploading avatar/banner blobs", async () => {
    const avatarBlob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    const bannerBlob = new Blob([new Uint8Array([4, 5, 6])], { type: "image/webp" });

    // >20 tags rejected offline with zero requests.
    const tooMany = fakeRepo({ records: { [collectionUri]: baseStored } });
    const twentyOneTags = Array.from({ length: 21 }, (_, i) => ({
      uri: `at://${DID}/${TAG}/theme.t${i}`,
    }));
    await expect(
      updateCollection(tooMany.context, {
        collection: { uri: collectionUri },
        tags: twentyOneTags,
        avatar: avatarBlob,
      }),
    ).rejects.toThrow(TypeError);
    expect(tooMany.requests).toHaveLength(0);

    // Unreadable location `{ uri }` fails before uploading avatar.
    const missingRef = fakeRepo({ records: { [collectionUri]: baseStored } });
    await expect(
      updateCollection(missingRef.context, {
        collection: { uri: collectionUri },
        location: { uri: `at://${DID}/${LOCATION}/3missing00000` },
        avatar: avatarBlob,
      }),
    ).rejects.toThrow(RecordResolutionError);
    expect(methods(missingRef.requests)).not.toContain("com.atproto.repo.uploadBlob");

    // Taken vocabulary tag key fails with RecordAlreadyExistsError before uploading avatar.
    const takenTag = fakeRepo({
      records: {
        [collectionUri]: baseStored,
        [existingTagUri]: {
          $type: TAG,
          category: "theme",
          key: "forest",
          name: "Forest",
          status: "proposed",
          createdAt: "2024-01-01T00:00:00.000Z",
        },
      },
    });
    await expect(
      updateCollection(takenTag.context, {
        collection: { uri: collectionUri },
        tags: [{ category: "theme", key: "forest", name: "Forest", status: "proposed" }],
        avatar: avatarBlob,
      }),
    ).rejects.toThrow(RecordAlreadyExistsError);
    expect(methods(takenTag.requests)).not.toContain("com.atproto.repo.uploadBlob");

    // Invalid avatar URL string fails before uploading banner Blob.
    const badUrl = fakeRepo({ records: { [collectionUri]: baseStored } });
    await expect(
      updateCollection(badUrl.context, {
        collection: { uri: collectionUri },
        avatar: "not a valid uri",
        banner: bannerBlob,
      }),
    ).rejects.toThrow(TypeError);
    expect(methods(badUrl.requests)).not.toContain("com.atproto.repo.uploadBlob");

    // Invalid LeafletDocument fails before uploading avatar Blob.
    const badDoc = fakeRepo({ records: { [collectionUri]: baseStored } });
    await expect(
      updateCollection(badDoc.context, {
        collection: { uri: collectionUri },
        description: {
          $type: "pub.leaflet.pages.linearDocument",
          blocks: "not-an-array",
        } as never,
        avatar: avatarBlob,
      }),
    ).rejects.toThrow(TypeError);
    expect(methods(badDoc.requests)).not.toContain("com.atproto.repo.uploadBlob");
  });

  it("supports description { uri }, distinguishes tags: [] from tags: null, and preserves open-object fields", async () => {
    const docUri = `at://${DID}/pub.leaflet.document/3doc000000000`;
    const withCustomField: LexMap = { ...baseStored, customExtension: "kept" };
    const { context, puts } = fakeRepo({
      records: {
        [collectionUri]: withCustomField,
        [docUri]: { $type: "pub.leaflet.document", title: "Full report" },
      },
    });

    const res = await updateCollection(context, {
      collection: { uri: collectionUri },
      description: { uri: docUri },
      tags: [],
    });

    expect(res.tags).toEqual([]);
    const value = puts[0]?.value;
    expect(value?.description).toMatchObject({
      $type: "com.atproto.repo.strongRef",
      uri: docUri,
    });
    expect(value?.tags).toEqual([]);
    expect(value?.customExtension).toBe("kept");

    // Clearing tags with `null` omits `tags` from both record and result.
    const cleared = await updateCollection(context, {
      collection: { uri: collectionUri },
      tags: null,
    });
    expect("tags" in cleared).toBe(false);
    expect("tags" in (puts[1]?.value ?? {})).toBe(false);
  });

  it("handles concurrent changes between Read 1 and Read 2 with vs without pinned collection.cid", async () => {
    const avatarBlob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    const storedCid = await cidOf(baseStored);

    // With pinned `collection.cid`: concurrent change during upload throws InvalidSwap.
    const pinnedRecords: Record<string, LexMap> = { [collectionUri]: baseStored };
    const pinned = fakeRepo({
      records: pinnedRecords,
      onRequest: (method) => {
        if (method === "com.atproto.repo.uploadBlob") {
          pinnedRecords[collectionUri] = { ...baseStored, title: "Edited concurrently" };
        }
      },
    });
    const pinnedError = await updateCollection(pinned.context, {
      collection: { uri: collectionUri, cid: storedCid },
      avatar: avatarBlob,
    }).catch((err: unknown) => err);
    expect(pinnedError).toBeInstanceOf(WriteRejectedError);
    expect((pinnedError as WriteRejectedError).code).toBe("InvalidSwap");
    // The avatar was uploaded before this second read, and the message says uploads are not rolled back.
    expect((pinnedError as WriteRejectedError).message).toMatch(
      /blobs uploaded earlier in this call are not rolled back/,
    );
    expect(pinned.puts).toHaveLength(0);

    // Without pinned `collection.cid`: Read 2 picks up concurrent title edit while applying avatar.
    const unpinnedRecords: Record<string, LexMap> = { [collectionUri]: baseStored };
    const unpinned = fakeRepo({
      records: unpinnedRecords,
      onRequest: (method) => {
        if (method === "com.atproto.repo.uploadBlob") {
          unpinnedRecords[collectionUri] = { ...baseStored, title: "Edited concurrently" };
        }
      },
    });
    await updateCollection(unpinned.context, {
      collection: { uri: collectionUri },
      avatar: avatarBlob,
    });
    expect(unpinned.puts[0]?.value.title).toBe("Edited concurrently");
    expect(unpinned.puts[0]?.value.avatar).toMatchObject({
      $type: "org.hypercerts.defs#smallImage",
    });
  });
});

describe("updateCollection with items", () => {
  const activityUri = (rkey: string) => `at://${DID}/${ACTIVITY}/${rkey}`;
  const a = activityUri("3jzfcijpj2z2a");
  const b = activityUri("3jzfcijpj2z2b");
  const c = activityUri("3jzfcijpj2z2c");
  const d = activityUri("3jzfcijpj2z2d");
  // The CID stored for the items, different from the one the PDS reports for `d`, so a reused
  // reference and a freshly read one can be told apart.
  const D_CID = "bafkreiagkgddx5ozaitcwf6emipmgqcuj7ybm5jfipmzvewx2iuhfwfeku";
  const listed = (uri: string, itemWeight?: string) => ({
    itemIdentifier: { uri, cid: CID },
    ...(itemWeight === undefined ? {} : { itemWeight }),
  });
  const stored: LexMap = {
    ...baseStored,
    items: [listed(a, "2"), listed(b), listed(c, "1")],
  };
  const typed = (uri: string, type = "activity") => ({ uri, cid: CID, type, created: false });

  it("reorders and removes with one putRecord, keeping each stored weight and reusing the stored references without reading the records", async () => {
    const { context, requests, puts } = fakeRepo({ records: { [collectionUri]: stored } });

    const result = await updateCollection(context, {
      collection: { uri: collectionUri },
      // C first, then A, B dropped. No weight is passed: each item keeps the one it has.
      items: [{ uri: c }, { uri: a }],
    });

    // Only the Collection is read: the two Activities are not registered with the fake, so reading
    // either would have failed the call.
    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord", "com.atproto.repo.putRecord"]);
    expect(puts[0]?.swapRecord).toBe(await cidOf(stored));
    expect(puts[0]?.value.items).toEqual([listed(c, "1"), listed(a, "2")]);
    // Everything else is kept.
    expect(puts[0]?.value).toEqual(
      lexParse(JSON.stringify({ ...stored, items: [listed(c, "1"), listed(a, "2")] })),
    );
    expect(result).toEqual({
      uri: collectionUri,
      cid: puts[0]?.cid,
      items: [typed(c), typed(a)],
    });
  });

  it("sets a weight with a string, removes it with null, and gives a weightless item none", async () => {
    const { context, puts } = fakeRepo({ records: { [collectionUri]: stored } });

    await updateCollection(context, {
      collection: { uri: collectionUri },
      items: [{ uri: c, weight: "5" }, { uri: a, weight: null }, { uri: b }],
    });

    // B had no weight and gets none; A's is removed; C's is replaced.
    expect(puts[0]?.value.items).toEqual([listed(c, "5"), listed(a), listed(b)]);
  });

  it("stores the list as given: no deduplication, and a record listed twice is matched by occurrence", async () => {
    const twice: LexMap = { ...baseStored, items: [listed(a, "2"), listed(b), listed(a, "7")] };
    // The third entry is beyond the stored count, so its record is read to pin it.
    const repo = fakeRepo({ existing: { [a]: CID }, records: { [collectionUri]: twice } });

    await updateCollection(repo.context, {
      collection: { uri: collectionUri },
      // The 1st entry for A has its own weight but still counts as the 1st occurrence, so the 2nd
      // takes the 2nd stored weight and the 3rd, beyond the stored count, has none.
      items: [{ uri: a, weight: "9" }, { uri: a }, { uri: a }],
    });
    expect(repo.puts[0]?.value.items).toEqual([listed(a, "9"), listed(a, "7"), listed(a)]);

    const plain = fakeRepo({ records: { [collectionUri]: twice } });
    await updateCollection(plain.context, {
      collection: { uri: collectionUri },
      items: [{ uri: a }, { uri: a }],
    });
    expect(plain.puts[0]?.value.items).toEqual([listed(a, "2"), listed(a, "7")]);

    const once = fakeRepo({ existing: { [a]: CID }, records: { [collectionUri]: stored } });
    await updateCollection(once.context, {
      collection: { uri: collectionUri },
      items: [{ uri: a }, { uri: a, weight: "9" }],
    });
    expect(once.puts[0]?.value.items).toEqual([listed(a, "2"), listed(a, "9")]);
  });

  it("keeps the other fields of a stored item that an entry is matched with, and gives a new item only an identifier and a weight", async () => {
    const withNote: LexMap = {
      ...baseStored,
      items: [
        { ...listed(a, "2"), note: "kept" },
        { ...listed(b), note: "dropped with its item" },
        { ...listed(c, "1"), note: "kept after a reorder" },
      ],
    };
    const { context, puts } = fakeRepo({
      existing: { [d]: D_CID },
      records: { [collectionUri]: withNote },
    });

    await updateCollection(context, {
      collection: { uri: collectionUri },
      items: [
        { uri: c, weight: "5" }, // listed: the weight changes, `note` stays
        { uri: d, weight: "9" }, // not listed: a new item, no `note`
        { uri: a, weight: null }, // listed: the weight is removed, `note` stays
      ],
    });

    expect(puts[0]?.value.items).toEqual([
      { ...listed(c, "5"), note: "kept after a reorder" },
      { itemIdentifier: { uri: d, cid: D_CID }, itemWeight: "9" },
      { ...listed(a), note: "kept" },
    ]);
  });

  it("gives an entry for a record that is listed twice the other fields of the occurrence it is matched with", async () => {
    const twice: LexMap = {
      ...baseStored,
      items: [
        { ...listed(a, "2"), note: "first" },
        listed(b),
        { ...listed(a, "7"), note: "second" },
      ],
    };
    const { context, puts } = fakeRepo({ records: { [collectionUri]: twice } });

    await updateCollection(context, {
      collection: { uri: collectionUri },
      items: [{ uri: a }, { uri: a }],
    });

    expect(puts[0]?.value.items).toEqual([
      { ...listed(a, "2"), note: "first" },
      { ...listed(a, "7"), note: "second" },
    ]);
  });

  it("reads a { uri } the Collection does not list yet and pins the CID it reads", async () => {
    const { context, requests, puts } = fakeRepo({
      existing: { [d]: D_CID },
      records: { [collectionUri]: stored },
    });

    const result = await updateCollection(context, {
      collection: { uri: collectionUri },
      items: [
        { uri: a, weight: "2" },
        { uri: d, weight: "4" },
      ],
    });

    expect(methods(requests)).toEqual([
      "com.atproto.repo.getRecord", // the Collection
      "com.atproto.repo.getRecord", // d, which is not listed yet; a is not read
      "com.atproto.repo.getRecord", // the Collection again, before the write
      "com.atproto.repo.putRecord",
    ]);
    expect(puts[0]?.value.items).toEqual([
      listed(a, "2"),
      { itemIdentifier: { uri: d, cid: D_CID }, itemWeight: "4" },
    ]);
    expect(result.items).toEqual([
      typed(a),
      { uri: d, cid: D_CID, type: "activity", created: false },
    ]);
  });

  it("names the entry and what to do when a { uri } it has to read does not exist", async () => {
    const { context, puts } = fakeRepo({ records: { [collectionUri]: stored } });

    const error = await updateCollection(context, {
      collection: { uri: collectionUri },
      items: [{ uri: a }, { uri: d }],
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RecordResolutionError);
    expect(error).toMatchObject({ target: d, reason: "not_found" });
    expect((error as Error).message).toMatch(
      /cannot resolve .*: the record was not found\. It was passed in input\.items\[1\]\.uri\. Check the URI\./,
    );
    expect((error as Error).message).toContain(d);
    expect(puts).toHaveLength(0);
  });

  it("creates inline items in one applyWrites guarded by the head commit, next to a reused item", async () => {
    const { context, requests, creates, updates, swapCommits } = fakeRepo({
      records: { [collectionUri]: stored },
    });

    const result = await updateCollection(context, {
      collection: { uri: collectionUri },
      items: [
        { uri: b },
        { activity: { title: "Planting", shortDescription: "Trees" }, weight: "3" },
      ],
    });

    expect(methods(requests)).toEqual([
      "com.atproto.repo.getRecord", // the Collection
      "com.atproto.sync.getLatestCommit",
      "com.atproto.repo.getRecord", // the Collection again, after the head
      "com.atproto.repo.applyWrites",
    ]);
    expect(swapCommits).toEqual([HEAD]);
    const activity = writeOf(creates[0] ?? [], ACTIVITY);
    const update = writeOf(updates[0] ?? [], COLLECTION);
    expect(update.value.items).toEqual([
      listed(b),
      { itemIdentifier: refTo(activity), itemWeight: "3" },
    ]);
    expect(result.items).toEqual([
      typed(b),
      { ...refTo(activity), type: "activity", created: true, locations: [], contributors: [] },
    ]);
  });

  it("removes the field with null and leaves an empty list with []", async () => {
    const cleared = fakeRepo({ records: { [collectionUri]: stored } });
    const clearedResult = await updateCollection(cleared.context, {
      collection: { uri: collectionUri },
      items: null,
    });
    expect("items" in (cleared.puts[0]?.value ?? {})).toBe(false);
    expect("items" in clearedResult).toBe(false);

    const emptied = fakeRepo({ records: { [collectionUri]: stored } });
    const emptiedResult = await updateCollection(emptied.context, {
      collection: { uri: collectionUri },
      items: [],
    });
    expect(emptied.puts[0]?.value.items).toEqual([]);
    expect(emptiedResult.items).toEqual([]);
  });

  it("keeps the items when `items` is omitted, and does not report them", async () => {
    const { context, puts } = fakeRepo({ records: { [collectionUri]: stored } });

    const result = await updateCollection(context, {
      collection: { uri: collectionUri },
      title: "Renamed",
    });

    expect(puts[0]?.value.items).toEqual(stored.items);
    expect("items" in result).toBe(false);
  });

  it("accepts exactly 1,000 items, all reused, and rejects 1,001 before any request", async () => {
    const many = Array.from({ length: 1000 }, (_, i) =>
      activityUri(`3jzfcij${String(i).padStart(6, "0")}`),
    );
    const full: LexMap = { ...baseStored, items: many.map((uri) => listed(uri)) };
    const ok = fakeRepo({ records: { [collectionUri]: full } });

    await updateCollection(ok.context, {
      collection: { uri: collectionUri },
      items: [...many].reverse().map((uri) => ({ uri })),
    });

    expect(methods(ok.requests)).toEqual([
      "com.atproto.repo.getRecord",
      "com.atproto.repo.putRecord",
    ]);
    expect(ok.puts[0]?.value.items).toHaveLength(1000);

    const tooMany = fakeRepo({ records: { [collectionUri]: stored } });
    await expect(
      updateCollection(tooMany.context, {
        collection: { uri: collectionUri },
        items: [...many, activityUri("3jzfcijpj2z2z")].map((uri) => ({ uri })),
      }),
    ).rejects.toThrow(/array too big \(maximum 1000, got 1001\) at \$\.items/);
    expect(tooMany.requests).toHaveLength(0);
  });

  it("checks every item before any request or upload", async () => {
    const { context, requests } = fakeRepo({ records: { [collectionUri]: stored } });
    const png = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });

    const error = await updateCollection(context, {
      collection: { uri: collectionUri },
      avatar: png,
      items: [{ uri: a }, { uri: b, activity: { title: "Both", shortDescription: "x" } } as never],
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toMatch(/input\.items\[1\] must have exactly one of/);
    expect(requests).toHaveLength(0);

    await expect(
      updateCollection(context, {
        collection: { uri: collectionUri },
        items: [{ uri: collectionUri }],
      }),
    ).rejects.toThrow(/input\.items\[0\] is the Collection itself/);
    expect(requests).toHaveLength(0);
  });

  it("still refuses `type`, and the call still needs at least one field", async () => {
    const { context, requests } = fakeRepo({ records: { [collectionUri]: stored } });

    await expect(
      updateCollection(context, { collection: { uri: collectionUri }, type: "portfolio" } as never),
    ).rejects.toThrow(TypeError);
    await expect(updateCollection(context, { collection: { uri: collectionUri } })).rejects.toThrow(
      /at least one field to update/,
    );
    expect(requests).toHaveLength(0);
  });

  it("fails with InvalidSwap, writing nothing, when collection.cid is stale or the Collection changes before the write", async () => {
    const storedCid = await cidOf(stored);
    const stale = fakeRepo({ records: { [collectionUri]: stored } });
    const staleError = await updateCollection(stale.context, {
      collection: { uri: collectionUri, cid: OTHER_CID },
      items: [{ uri: a }],
    }).catch((e: unknown) => e);
    expect(staleError).toBeInstanceOf(WriteRejectedError);
    expect((staleError as WriteRejectedError).code).toBe("InvalidSwap");
    expect(methods(stale.requests)).toEqual(["com.atproto.repo.getRecord"]);

    // The Collection changes while the new item is read: the second read no longer has the CID.
    const records: Record<string, LexMap> = { [collectionUri]: stored };
    let reads = 0;
    const changing = fakeRepo({
      existing: { [d]: D_CID },
      records,
      onRequest: (method) => {
        if (method === "com.atproto.repo.getRecord" && ++reads === 2) {
          records[collectionUri] = { ...stored, title: "Edited concurrently" };
        }
      },
    });
    const error = await updateCollection(changing.context, {
      collection: { uri: collectionUri, cid: storedCid },
      items: [{ uri: d }],
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WriteRejectedError);
    expect((error as WriteRejectedError).code).toBe("InvalidSwap");
    expect(changing.puts).toHaveLength(0);
  });

  describe("when another writer changes the Collection between the two reads, without collection.cid", () => {
    // `a` keeps its stored reference from the first read and `d` has to be read, so the Collection
    // is read again before the write, the read the write is guarded by.
    const change = async (changed: LexMap) => {
      const records: Record<string, LexMap> = { [collectionUri]: stored };
      let reads = 0;
      const repo = fakeRepo({
        existing: { [d]: D_CID },
        records,
        onRequest: (method) => {
          if (method === "com.atproto.repo.getRecord" && ++reads === 2) {
            records[collectionUri] = changed;
          }
        },
      });
      // `error` stays undefined when the call succeeds, so a test that expects a write says so.
      let error: unknown;
      await updateCollection(repo.context, {
        collection: { uri: collectionUri },
        items: [{ uri: a }, { uri: d }],
      }).catch((e: unknown) => {
        error = e;
      });
      return { repo, error };
    };

    it("fails with InvalidSwap, writing nothing, when an item that kept its stored reference was re-pinned", async () => {
      const repinned = { ...listed(a, "2"), itemIdentifier: { uri: a, cid: OTHER_CID } };

      const { repo, error } = await change({
        ...stored,
        items: [repinned, listed(b), listed(c, "1")],
      });

      expect(error).toBeInstanceOf(WriteRejectedError);
      expect(error).toMatchObject({ status: 400, code: "InvalidSwap", attempted: [] });
      expect((error as Error).message).toMatch(
        new RegExp(`no longer holds ${a} with the CID \\(${CID}\\).*now ${OTHER_CID}`),
      );
      expect((error as Error).message).toMatch(/Read the Collection afresh and call again\./);
      expect(repo.puts).toHaveLength(0);
    });

    it("fails with InvalidSwap when an item that kept its stored reference was removed", async () => {
      const { repo, error } = await change({ ...stored, items: [listed(b), listed(c, "1")] });

      expect(error).toMatchObject({ code: "InvalidSwap" });
      expect((error as Error).message).toMatch(
        new RegExp(`${a} is no longer in the Collection ${collectionUri}`),
      );
      expect((error as Error).message).toMatch(/Read the Collection afresh and call again\./);
      expect(repo.puts).toHaveLength(0);
    });

    it("still writes when the change is to another field, keeping that change", async () => {
      const { repo, error } = await change({ ...stored, title: "Edited concurrently" });

      expect(error).toBeUndefined();
      expect(repo.puts[0]?.value.title).toBe("Edited concurrently");
      expect(repo.puts[0]?.value.items).toEqual([
        listed(a, "2"),
        { itemIdentifier: { uri: d, cid: D_CID } },
      ]);
    });

    it("takes the weights from the second read, the one the write is built from", async () => {
      // The reference of A is the same, so the item still counts as unchanged.
      const { repo, error } = await change({
        ...stored,
        items: [listed(a, "8"), listed(b), listed(c, "1")],
      });

      expect(error).toBeUndefined();
      expect(repo.puts[0]?.value.items).toEqual([
        listed(a, "8"),
        { itemIdentifier: { uri: d, cid: D_CID } },
      ]);
    });
  });

  it("fails with InvalidSwap when another writer lists a record between the reads that an entry read as not listed", async () => {
    const records: Record<string, LexMap> = { [collectionUri]: stored };
    let reads = 0;
    const { context, puts } = fakeRepo({
      existing: { [d]: D_CID },
      records,
      onRequest: (method) => {
        // The second read is D, which the Collection does not list; another writer lists it just
        // then, so the next read of the Collection matches it.
        if (method === "com.atproto.repo.getRecord" && ++reads === 2) {
          records[collectionUri] = {
            ...stored,
            items: [...(stored.items as LexMap[]), listed(d, "7")],
          };
        }
      },
    });

    const error = await updateCollection(context, {
      collection: { uri: collectionUri },
      items: [{ uri: a }, { uri: d }],
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error).toMatchObject({ status: 400, code: "InvalidSwap", attempted: [] });
    expect((error as Error).message).toMatch(
      new RegExp(`now lists ${d} where the call read it at the start as not listed`),
    );
    expect(puts).toHaveLength(0);
  });

  describe("when a record is listed more than once with different CIDs", () => {
    // The same Activity pinned twice: A at CID and, later, at OTHER_CID.
    const pinnedTwice: LexMap = {
      ...baseStored,
      items: [
        listed(a, "2"),
        listed(b),
        { ...listed(a, "7"), itemIdentifier: { uri: a, cid: OTHER_CID } },
      ],
    };

    it("keeps the CID of the stored occurrence each entry is matched with, without reading the record", async () => {
      const { context, requests, puts } = fakeRepo({ records: { [collectionUri]: pinnedTwice } });

      await updateCollection(context, {
        collection: { uri: collectionUri },
        items: [{ uri: a }, { uri: a }],
      });

      expect(methods(requests)).toEqual([
        "com.atproto.repo.getRecord",
        "com.atproto.repo.putRecord",
      ]);
      expect(puts[0]?.value.items).toEqual([
        listed(a, "2"),
        { itemIdentifier: { uri: a, cid: OTHER_CID }, itemWeight: "7" },
      ]);
    });

    it("reads the record for an occurrence beyond the stored count, and gives it no weight", async () => {
      const { context, requests, puts } = fakeRepo({
        existing: { [a]: D_CID },
        records: { [collectionUri]: pinnedTwice },
      });

      await updateCollection(context, {
        collection: { uri: collectionUri },
        items: [{ uri: a }, { uri: a }, { uri: a }],
      });

      expect(methods(requests)).toEqual([
        "com.atproto.repo.getRecord", // the Collection
        "com.atproto.repo.getRecord", // the third A, which the Collection does not list a third time
        "com.atproto.repo.getRecord", // the Collection again, before the write
        "com.atproto.repo.putRecord",
      ]);
      expect(puts[0]?.value.items).toEqual([
        listed(a, "2"),
        { itemIdentifier: { uri: a, cid: OTHER_CID }, itemWeight: "7" },
        { itemIdentifier: { uri: a, cid: D_CID } },
      ]);
    });

    it("fails with InvalidSwap when only the second occurrence was re-pinned between the reads", async () => {
      const records: Record<string, LexMap> = { [collectionUri]: pinnedTwice };
      let reads = 0;
      const repo = fakeRepo({
        existing: { [d]: D_CID },
        records,
        onRequest: (method) => {
          if (method === "com.atproto.repo.getRecord" && ++reads === 2) {
            records[collectionUri] = {
              ...pinnedTwice,
              items: [
                listed(a, "2"),
                listed(b),
                { ...listed(a, "7"), itemIdentifier: { uri: a, cid: D_CID } },
              ],
            };
          }
        },
      });

      const error = await updateCollection(repo.context, {
        collection: { uri: collectionUri },
        items: [{ uri: a }, { uri: a }, { uri: d }],
      }).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(WriteRejectedError);
      expect(error).toMatchObject({ status: 400, code: "InvalidSwap", attempted: [] });
      expect((error as Error).message).toMatch(
        new RegExp(`no longer holds ${a} with the CID \\(${OTHER_CID}\\).*now ${D_CID}`),
      );
      expect(repo.puts).toHaveLength(0);
    });
  });

  it("answers from the stored references alone when every item is reused and a blob is uploaded", async () => {
    // Nothing needs reading, but the avatar is uploaded, so the Collection is read again before the write.
    const { context, requests, puts } = fakeRepo({ records: { [collectionUri]: stored } });
    const png = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });

    const result = await updateCollection(context, {
      collection: { uri: collectionUri },
      avatar: png,
      items: [{ uri: c }, { uri: a }],
    });

    expect(methods(requests)).toEqual([
      "com.atproto.repo.getRecord",
      "com.atproto.repo.uploadBlob",
      "com.atproto.repo.getRecord",
      "com.atproto.repo.putRecord",
    ]);
    expect(puts[0]?.value.items).toEqual([listed(c, "1"), listed(a, "2")]);
    expect(puts[0]?.value.avatar).toMatchObject({ $type: "org.hypercerts.defs#smallImage" });
    expect(result.items).toEqual([typed(c), typed(a)]);
  });

  it("replaces the items of an organization Collection through CGS with swapRecord", async () => {
    const orgCollectionUri = `at://${ORG}/${COLLECTION}/3k2a4b5c6d7e8`;
    const orgStored: LexMap = { ...stored };
    const storedCid = await cidOf(orgStored);
    const { context, requests } = fakeCgs({ records: { [orgCollectionUri]: orgStored } });

    const result = await updateCollection(
      context,
      { collection: { uri: orgCollectionUri, cid: storedCid }, items: [{ uri: c }, { uri: a }] },
      { repo: ORG },
    );

    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("app.certified.group.repo.putRecord");
    const body = requests[0]?.body as { swapRecord?: string; record?: { items?: unknown } };
    expect(body.swapRecord).toBe(storedCid);
    expect(body.record?.items).toEqual([listed(c, "1"), listed(a, "2")]);
    expect(result.items).toEqual([typed(c), typed(a)]);
  });

  it("offers items with a clearable weight on its input, and the result", () => {
    expectTypeOf<UpdateCollectionInput["items"]>().toEqualTypeOf<
      readonly UpdateCollectionItemInput[] | null | undefined
    >();
    expectTypeOf<{ uri: string; weight: null }>().toExtend<UpdateCollectionItemInput>();
    expectTypeOf<{
      activity: { title: string; shortDescription: string };
    }>().toExtend<UpdateCollectionItemInput>();
    // One choice per item: a record cannot be both new and existing.
    expectTypeOf<{
      uri: string;
      feature: { name: string };
    }>().not.toExtend<UpdateCollectionItemInput>();
    expectTypeOf<Awaited<ReturnType<typeof updateCollection>>>().toHaveProperty("items");
  });
});
