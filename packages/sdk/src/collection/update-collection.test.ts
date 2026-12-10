import { Client, type LexMap, lexParse } from "@atproto/lex";
import { cidForLex } from "@atproto/lex-cbor";
import { describe, expect, it } from "vitest";
import { createSDKContext } from "../context.js";
import { fakeCgs, ORG } from "../test-utils/fake-cgs.js";
import { CID, DID, json } from "../test-utils/fake-pds.js";
import { fakeRepo, HEAD, methods, refTo, writeOf } from "../test-utils/fake-repo.js";
import {
  RecordAlreadyExistsError,
  RecordResolutionError,
  ServiceAuthError,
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
  signatures: [
    {
      $type: "app.certified.signature.defs#createdVia",
      signature: { $bytes: "AQID" },
      key: "did:web:app.example#key",
    },
  ],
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
    // and createdAt stay completely untouched; signatures are dropped.
    expect(put?.value).toEqual(
      lexParse(
        JSON.stringify({
          ...baseStored,
          // The old signatures do not cover the new content, so they are dropped.
          signatures: undefined,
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
