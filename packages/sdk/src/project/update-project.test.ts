import { Client, type LexMap, lexParse } from "@atproto/lex";
import { cidForLex } from "@atproto/lex-cbor";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { createSDKContext } from "../context.js";
import { fakeCgs, ORG } from "../test-utils/fake-cgs.js";
import { CID, DID, json } from "../test-utils/fake-pds.js";
import { fakeRepo, HEAD, methods } from "../test-utils/fake-repo.js";
import { inlineSignature } from "../test-utils/records.js";
import {
  RecordAlreadyExistsError,
  RecordResolutionError,
  ServiceAuthError,
  type UpdateProjectInput,
  type UpdateProjectResult,
  updateProject,
  WriteOutcomeUnknownError,
  WriteRejectedError,
} from "./index.js";

const COLLECTION = "org.hypercerts.collection";
const ACTIVITY = "org.hypercerts.claim.activity";
const FEATURE = "org.hypercerts.context.feature";
const LOCATION = "app.certified.location";
const TAG = "org.hypercerts.vocab.tag";

const OTHER_CID = "bafkreigzfgfbbunqonmdpxcl3bo2yza3b46o6j5epzovhjkpf47vwl6p7i";
const projectUri = `at://${DID}/${COLLECTION}/3k2a4b5c6d7e8`;
const activityAUri = `at://${DID}/${ACTIVITY}/3jzfcijpj2z2a`;
const activityBUri = `at://${DID}/${ACTIVITY}/3jzfcijpj2z2b`;
const featureUri = `at://${DID}/${FEATURE}/3jzfcijpj2z2c`;
const nestedCollectionUri = `at://${DID}/${COLLECTION}/3jzfcijpj2z2d`;
const existingLocationUri = `at://${DID}/${LOCATION}/3k2a4b5c6d7e9`;
const existingTagUri = `at://${DID}/${TAG}/theme.forest`;

const cidOf = async (record: LexMap) =>
  (await cidForLex(lexParse(JSON.stringify(record)))).toString();

const baseProject: LexMap = {
  $type: COLLECTION,
  type: "project",
  title: "Phobjikha Valley Restoration",
  shortDescription: "Valley-wide work with @alice",
  shortDescriptionFacets: [
    {
      index: { byteStart: 22, byteEnd: 28 },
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
    { itemIdentifier: { uri: activityAUri, cid: CID }, itemWeight: "3" },
    { itemIdentifier: { uri: featureUri, cid: CID }, itemWeight: "1" },
    { itemIdentifier: { uri: nestedCollectionUri, cid: CID } },
  ],
  signatures: [inlineSignature],
  extraField: "preserved",
  createdAt: "2025-01-01T00:00:00.000Z",
};

describe("updateProject", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("updates metadata via putRecord + swapRecord while preserving type, items, Leaflet description and extra fields, and keeps signatures", async () => {
    const { context, requests, puts } = fakeRepo({
      records: { [projectUri]: baseProject },
    });
    const storedCid = await cidOf(baseProject);

    const result = await updateProject(context, {
      project: { uri: projectUri, cid: storedCid },
      title: "Phobjikha Valley Restoration 2026",
      langs: ["en", "dz"],
    });

    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord", "com.atproto.repo.putRecord"]);
    expect(puts).toHaveLength(1);
    expect(puts[0]?.swapRecord).toBe(storedCid);
    expect(puts[0]?.value).toEqual(
      lexParse(
        JSON.stringify({
          ...baseProject,
          title: "Phobjikha Valley Restoration 2026",
          langs: ["en", "dz"],
        }),
      ),
    );
    expect(result).toEqual({ uri: projectUri, cid: puts[0]?.cid });
  });

  it("clears optional metadata fields with null and removes stale shortDescriptionFacets", async () => {
    const { context, puts } = fakeRepo({ records: { [projectUri]: baseProject } });

    await updateProject(context, {
      project: { uri: projectUri },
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
    expect(value.type).toBe("project");
    expect(value.items).toEqual(baseProject.items);
  });

  it("refuses shortDescriptionFacets when the Project would have no shortDescription", async () => {
    const { context, puts } = fakeRepo({ records: { [projectUri]: baseProject } });

    await expect(
      updateProject(context, {
        project: { uri: projectUri },
        shortDescription: null,
        shortDescriptionFacets: baseProject.shortDescriptionFacets as never,
      }),
    ).rejects.toThrow(/no shortDescription for the facets/);
    expect(puts).toHaveLength(0);
  });

  it("replaces Activity items while preserving non-Activity items untouched, keeping an omitted weight and setting an explicit one", async () => {
    const { context, requests, puts } = fakeRepo({
      records: { [projectUri]: baseProject },
      existing: { [activityAUri]: CID, [activityBUri]: CID },
    });

    const result = await updateProject(context, {
      project: { uri: projectUri },
      activities: [
        { activity: { uri: activityAUri } }, // weight omitted -> keeps the stored "3"
        { activity: { uri: activityBUri }, weight: "5" }, // explicit weight, not stored before
      ],
    });

    expect(methods(requests)).not.toContain("com.atproto.sync.getLatestCommit");
    expect(puts).toHaveLength(1);
    const items = puts[0]?.value.items as LexMap[];
    expect(items).toEqual([
      { itemIdentifier: { uri: activityAUri, cid: CID }, itemWeight: "3" },
      { itemIdentifier: { uri: activityBUri, cid: CID }, itemWeight: "5" },
      { itemIdentifier: { uri: featureUri, cid: CID }, itemWeight: "1" },
      { itemIdentifier: { uri: nestedCollectionUri, cid: CID } },
    ]);
    expect(result.activities).toEqual([
      { uri: activityAUri, cid: CID, created: false },
      { uri: activityBUri, cid: CID, created: false },
    ]);
  });

  it("clears a stored weight with weight: null and sets an explicit weight over it", async () => {
    const { context, puts } = fakeRepo({
      records: { [projectUri]: baseProject },
      existing: { [activityAUri]: CID },
    });

    await updateProject(context, {
      project: { uri: projectUri },
      activities: [{ activity: { uri: activityAUri }, weight: null }],
    });
    expect(puts[0]?.value.items).toEqual([
      { itemIdentifier: { uri: activityAUri, cid: CID } },
      { itemIdentifier: { uri: featureUri, cid: CID }, itemWeight: "1" },
      { itemIdentifier: { uri: nestedCollectionUri, cid: CID } },
    ]);

    const override = fakeRepo({
      records: { [projectUri]: baseProject },
      existing: { [activityAUri]: CID },
    });
    await updateProject(override.context, {
      project: { uri: projectUri },
      activities: [{ activity: { uri: activityAUri }, weight: "0.5" }],
    });
    expect(override.puts[0]?.value.items).toEqual([
      { itemIdentifier: { uri: activityAUri, cid: CID }, itemWeight: "0.5" },
      { itemIdentifier: { uri: featureUri, cid: CID }, itemWeight: "1" },
      { itemIdentifier: { uri: nestedCollectionUri, cid: CID } },
    ]);
  });

  it("rejects a weight that is not a positive decimal string before any request", async () => {
    const { context, requests } = fakeRepo({
      records: { [projectUri]: baseProject },
      existing: { [activityAUri]: CID },
    });

    await expect(
      updateProject(context, {
        project: { uri: projectUri },
        activities: [{ activity: { uri: activityAUri }, weight: 3 as never }],
      }),
    ).rejects.toThrow(/input\.activities\[0\]/);
    expect(requests).toHaveLength(0);
  });

  it("keeps the weight of each Activity when the entries are reordered", async () => {
    const weighted: LexMap = {
      ...baseProject,
      items: [
        { itemIdentifier: { uri: activityAUri, cid: CID }, itemWeight: "3" },
        { itemIdentifier: { uri: activityBUri, cid: CID }, itemWeight: "5" },
        { itemIdentifier: { uri: featureUri, cid: CID } },
      ],
    };
    const { context, puts } = fakeRepo({
      records: { [projectUri]: weighted },
      existing: { [activityAUri]: CID, [activityBUri]: CID },
    });

    await updateProject(context, {
      project: { uri: projectUri },
      activities: [{ activity: { uri: activityBUri } }, { activity: { uri: activityAUri } }],
    });

    expect(puts[0]?.value.items).toEqual([
      { itemIdentifier: { uri: activityBUri, cid: CID }, itemWeight: "5" },
      { itemIdentifier: { uri: activityAUri, cid: CID }, itemWeight: "3" },
      { itemIdentifier: { uri: featureUri, cid: CID } },
    ]);
  });

  it("matches an Activity that is listed more than once by occurrence, and gives extra entries no weight", async () => {
    const twice = (weights: (string | undefined)[]): LexMap => ({
      ...baseProject,
      items: weights.map((itemWeight) => ({
        itemIdentifier: { uri: activityAUri, cid: CID },
        ...(itemWeight === undefined ? {} : { itemWeight }),
      })),
    });
    const run = async (stored: LexMap, weights: (string | null | undefined)[]) => {
      const { context, puts } = fakeRepo({
        records: { [projectUri]: stored },
        existing: { [activityAUri]: CID },
      });
      await updateProject(context, {
        project: { uri: projectUri },
        activities: weights.map((weight) => ({ activity: { uri: activityAUri }, weight })),
      });
      return ((puts[0]?.value.items ?? []) as LexMap[]).map((item) => item.itemWeight);
    };

    // The nth entry takes the nth stored weight; entries beyond the stored ones get none.
    expect(await run(twice(["1", "2"]), [undefined, undefined, undefined])).toEqual([
      "1",
      "2",
      undefined,
    ]);
    // A stored occurrence without a weight keeps its place: it is not skipped.
    expect(await run(twice([undefined, "2"]), [undefined, undefined])).toEqual([undefined, "2"]);
    // An entry with its own weight or null still counts as an occurrence.
    expect(await run(twice(["1", "2", "3"]), ["9", null, undefined])).toEqual([
      "9",
      undefined,
      "3",
    ]);
  });

  it("never gives a new Activity a stored weight, and matches URIs only as exact strings", async () => {
    const handleUri = `at://alice.example.com/${ACTIVITY}/3jzfcijpj2z2a`;
    const stored: LexMap = {
      ...baseProject,
      items: [
        { itemIdentifier: { uri: handleUri, cid: CID }, itemWeight: "4" },
        { itemIdentifier: { uri: activityBUri, cid: CID }, itemWeight: "6" },
      ],
    };
    const { context, updates } = fakeRepo({
      records: { [projectUri]: stored },
      existing: { [activityAUri]: CID },
    });

    await updateProject(context, {
      project: { uri: projectUri },
      activities: [
        { activity: { title: "Wetland monitoring", shortDescription: "Water sampling" } },
        // The stored item names the same Activity with a handle: it is replaced, its weight is not.
        { activity: { uri: activityAUri } },
      ],
    });

    // The new Activity is created in the same write as the Project update.
    const items = (updates[0]?.[0]?.value.items ?? []) as LexMap[];
    expect(items).toHaveLength(2);
    expect(items[0]).not.toHaveProperty("itemWeight");
    expect(items[1]).toEqual({ itemIdentifier: { uri: activityAUri, cid: CID } });
  });

  it("puts the new Activities where the first Activity was, keeping the order of the other items", async () => {
    const mixed: LexMap = {
      ...baseProject,
      items: [
        { itemIdentifier: { uri: featureUri, cid: CID } },
        { itemIdentifier: { uri: activityAUri, cid: CID } },
        { itemIdentifier: { uri: nestedCollectionUri, cid: CID } },
      ],
    };
    const { context, puts } = fakeRepo({
      records: { [projectUri]: mixed },
      existing: { [activityBUri]: CID },
    });

    await updateProject(context, {
      project: { uri: projectUri },
      activities: [{ activity: { uri: activityBUri } }],
    });

    expect(puts[0]?.value.items).toEqual([
      { itemIdentifier: { uri: featureUri, cid: CID } },
      { itemIdentifier: { uri: activityBUri, cid: CID } },
      { itemIdentifier: { uri: nestedCollectionUri, cid: CID } },
    ]);
  });

  it("moves a non-Activity item that sat between two Activities after the new Activities", async () => {
    const interleaved: LexMap = {
      ...baseProject,
      items: [
        { itemIdentifier: { uri: activityAUri, cid: CID } },
        { itemIdentifier: { uri: featureUri, cid: CID } },
        { itemIdentifier: { uri: activityBUri, cid: CID } },
      ],
    };
    const { context, puts } = fakeRepo({
      records: { [projectUri]: interleaved },
      existing: { [activityAUri]: CID, [activityBUri]: CID },
    });

    await updateProject(context, {
      project: { uri: projectUri },
      activities: [{ activity: { uri: activityAUri } }, { activity: { uri: activityBUri } }],
    });

    expect(puts[0]?.value.items).toEqual([
      { itemIdentifier: { uri: activityAUri, cid: CID } },
      { itemIdentifier: { uri: activityBUri, cid: CID } },
      { itemIdentifier: { uri: featureUri, cid: CID } },
    ]);
  });

  it("handles activities: [] by keeping non-Activity items or storing an empty items list when none remain", async () => {
    const withOthers = fakeRepo({ records: { [projectUri]: baseProject } });
    await updateProject(withOthers.context, {
      project: { uri: projectUri },
      activities: [],
    });
    expect(withOthers.puts[0]?.value.items).toEqual([
      { itemIdentifier: { uri: featureUri, cid: CID }, itemWeight: "1" },
      { itemIdentifier: { uri: nestedCollectionUri, cid: CID } },
    ]);

    const onlyActivities: LexMap = {
      ...baseProject,
      items: [{ itemIdentifier: { uri: activityAUri, cid: CID }, itemWeight: "3" }],
    };
    const withoutOthers = fakeRepo({ records: { [projectUri]: onlyActivities } });
    await updateProject(withoutOthers.context, {
      project: { uri: projectUri },
      activities: [],
    });
    expect(withoutOthers.puts[0]?.value.items).toEqual([]);
  });

  it("enforces combined 1,000-item limit with preserved non-Activity items before uploading blobs", async () => {
    const manyFeatures = Array.from({ length: 999 }, (_, i) => ({
      itemIdentifier: {
        uri: `at://${DID}/${FEATURE}/3jzfcijpj2${String(i).padStart(3, "a")}`,
        cid: CID,
      },
    }));
    const fullProject: LexMap = { ...baseProject, items: manyFeatures };
    const { context, requests, puts } = fakeRepo({
      records: { [projectUri]: fullProject },
      existing: { [activityAUri]: CID, [activityBUri]: CID },
    });
    const avatar = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });

    await expect(
      updateProject(context, {
        project: { uri: projectUri },
        avatar,
        activities: [{ activity: { uri: activityAUri } }, { activity: { uri: activityBUri } }],
      }),
    ).rejects.toThrow(
      /keeps 999 non-Activity items that this call does not replace, so replacing the rest with 2 would give 1001 items, above the most a Project can hold \(1000\)\. No record was written\. Pass fewer entries in input\.activities, or remove the non-Activity items first with removeCollectionItems\./,
    );
    expect(methods(requests)).not.toContain("com.atproto.repo.uploadBlob");
    expect(puts).toHaveLength(0);
  });

  it("creates new inline Activities, location and tags atomically via applyWrites + swapCommit", async () => {
    const { context, requests, creates, updates, swapCommits } = fakeRepo({
      records: { [projectUri]: baseProject },
    });

    const result = await updateProject(context, {
      project: { uri: projectUri },
      location: {
        lpVersion: "1.0",
        srs: "EPSG:4326",
        locationType: "coordinate-decimal",
        location: { string: "27.4,90.1" },
      },
      tags: [{ category: "theme", key: "conservation", name: "Conservation", status: "proposed" }],
      activities: [
        {
          activity: {
            title: "Wetland monitoring",
            shortDescription: "Quarterly water testing",
          },
          weight: "2",
        },
      ],
    });

    expect(methods(requests)).toEqual([
      "com.atproto.repo.getRecord",
      "com.atproto.repo.getRecord", // tag key check
      "com.atproto.sync.getLatestCommit",
      "com.atproto.repo.getRecord", // re-read before applyWrites
      "com.atproto.repo.applyWrites",
    ]);
    expect(swapCommits).toEqual([HEAD]);
    // 3 creates (location, tag, activity) + 1 update (project)
    expect(creates[0]).toHaveLength(3);
    expect(updates[0]).toHaveLength(1);
    expect(updates[0]?.[0]?.collection).toBe(COLLECTION);
    expect(result.location?.created).toBe(true);
    expect(result.tags?.[0]?.created).toBe(true);
    expect(result.activities?.[0]?.created).toBe(true);
  });

  it("does not offer type, items or collection on its input, nor items on its result", () => {
    expectTypeOf<UpdateProjectInput>().not.toHaveProperty("type");
    expectTypeOf<UpdateProjectInput>().not.toHaveProperty("items");
    expectTypeOf<UpdateProjectInput>().not.toHaveProperty("collection");
    expectTypeOf<UpdateProjectResult>().not.toHaveProperty("items");
    expectTypeOf<UpdateProjectInput>().toHaveProperty("activities");
  });

  it("names the input and what to do when the Project itself cannot be read", async () => {
    const { context, puts } = fakeRepo();

    const error = await updateProject(context, {
      project: { uri: projectUri },
      title: "Missing",
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RecordResolutionError);
    expect(error).toMatchObject({ target: projectUri, reason: "not_found" });
    expect((error as Error).message).toMatch(
      /^updateProject: cannot resolve .*the record was not found\. It was passed in input\.project\.uri\. Check the URI\./,
    );
    expect(puts).toHaveLength(0);
  });

  it("does not blame the input when the Project is deleted while the call runs", async () => {
    // The first read found the Project, so its URI was right: the re-read before the write is the
    // one that fails, and "Check the URI" would send the caller to fix something correct.
    const records: Record<string, LexMap> = { [projectUri]: baseProject };
    let reads = 0;
    const { context, puts } = fakeRepo({
      records,
      existing: { [activityBUri]: CID },
      onRequest: (method) => {
        if (method === "com.atproto.repo.getRecord" && ++reads === 2) delete records[projectUri];
      },
    });

    const error = await updateProject(context, {
      project: { uri: projectUri },
      activities: [{ activity: { uri: activityBUri } }],
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RecordResolutionError);
    expect(error).toMatchObject({ target: projectUri, reason: "not_found" });
    expect((error as Error).message).toMatch(/cannot resolve .*the record was not found\./);
    expect((error as Error).message).not.toMatch(/Check the URI|input\.project\.uri/);
    expect(puts).toHaveLength(0);
  });

  it("refuses title: null and activities: null with what to do instead, before any request", async () => {
    const { context, requests } = fakeRepo({ records: { [projectUri]: baseProject } });

    await expect(
      updateProject(context, { project: { uri: projectUri }, title: null as never }),
    ).rejects.toThrow(
      "updateProject: input.title cannot be null: it is required on the record. Omit it to keep the current value.",
    );
    await expect(
      updateProject(context, { project: { uri: projectUri }, activities: null as never }),
    ).rejects.toThrow(
      "updateProject: input.activities cannot be null: pass [] to remove all Activities, or omit it to keep them.",
    );
    expect(requests).toHaveLength(0);
  });

  it("refuses type and items fields with helpful TypeError before any network call", async () => {
    const { context, requests } = fakeRepo({ records: { [projectUri]: baseProject } });

    await expect(
      updateProject(context, { project: { uri: projectUri }, type: "favorites" } as never),
    ).rejects.toThrow(/updateCollection/);
    await expect(
      updateProject(context, { project: { uri: projectUri }, items: [] } as never),
    ).rejects.toThrow(
      /activities.*replace every item of the Project.*updateCollection with `items`/,
    );
    expect(requests).toHaveLength(0);
  });

  it("refuses Collections whose type is not 'project' before uploading blobs", async () => {
    const avatar = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });

    const wrongType = fakeRepo({
      records: { [projectUri]: { ...baseProject, type: "favorites" } },
    });
    await expect(
      updateProject(wrongType.context, { project: { uri: projectUri }, avatar }),
    ).rejects.toThrow(
      `updateProject: input.project.uri points at a Collection that has type "favorites", but a Project has type "project": ${projectUri}. To update any Collection, use updateCollection from @hypercerts-org/sdk/collection.`,
    );
    expect(methods(wrongType.requests)).not.toContain("com.atproto.repo.uploadBlob");

    // A pinned CID the record no longer has is reported as the conflict it is, not as a type error
    // about the version that replaced it.
    const changed = await updateProject(wrongType.context, {
      project: { uri: projectUri, cid: OTHER_CID },
      avatar,
    }).catch((e: unknown) => e);
    expect(changed).toBeInstanceOf(WriteRejectedError);
    expect((changed as WriteRejectedError).code).toBe("InvalidSwap");

    const { type: _omit, ...noType } = baseProject;
    const missingType = fakeRepo({ records: { [projectUri]: noType } });
    await expect(
      updateProject(missingType.context, { project: { uri: projectUri }, title: "Nope" }),
    ).rejects.toThrow(/input\.project\.uri points at a Collection that has no type/);
  });

  it("checks project.cid and taken tag keys before uploading avatar/banner", async () => {
    const avatar = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });

    const stale = fakeRepo({ records: { [projectUri]: baseProject } });
    const swapErr = await updateProject(stale.context, {
      project: { uri: projectUri, cid: OTHER_CID },
      avatar,
    }).catch((e: unknown) => e);
    expect(swapErr).toBeInstanceOf(WriteRejectedError);
    expect((swapErr as WriteRejectedError).code).toBe("InvalidSwap");
    expect(methods(stale.requests)).not.toContain("com.atproto.repo.uploadBlob");

    const takenTag = fakeRepo({
      records: { [projectUri]: baseProject },
      existing: { [existingTagUri]: CID },
    });
    await expect(
      updateProject(takenTag.context, {
        project: { uri: projectUri },
        avatar,
        tags: [{ category: "theme", key: "forest", name: "Forest", status: "proposed" }],
      }),
    ).rejects.toThrow(RecordAlreadyExistsError);
    expect(methods(takenTag.requests)).not.toContain("com.atproto.repo.uploadBlob");
  });

  it("validates inputs, URI ownership, stored record validity, and auth", async () => {
    const { context, requests } = fakeRepo({ records: { [projectUri]: baseProject } });

    await expect(updateProject(context, { project: { uri: projectUri } })).rejects.toThrow(
      TypeError,
    );
    await expect(
      updateProject(context, { project: { uri: projectUri }, bogus: true } as never),
    ).rejects.toThrow(TypeError);
    await expect(
      updateProject(context, {
        project: { uri: `at://${DID}/${ACTIVITY}/3k2a4b5c6d7e8` },
        title: "Wrong type",
      }),
    ).rejects.toThrow(TypeError);
    await expect(
      updateProject(context, {
        project: { uri: `at://did:plc:other/${COLLECTION}/3k2a4b5c6d7e8` },
        title: "Wrong repo",
      }),
    ).rejects.toThrow(TypeError);
    expect(requests).toHaveLength(0);

    const unauth = createSDKContext({ client: new Client("https://pds.example") });
    await expect(
      updateProject(unauth, { project: { uri: projectUri }, title: "Nope" }),
    ).rejects.toThrow(/authenticated/i);

    const missing = fakeRepo({ records: {} });
    const missingErr = await updateProject(missing.context, {
      project: { uri: projectUri },
      title: "Nope",
    }).catch((e: unknown) => e);
    expect(missingErr).toBeInstanceOf(RecordResolutionError);
    expect((missingErr as RecordResolutionError).reason).toBe("not_found");

    const malformed = fakeRepo({
      records: { [projectUri]: { $type: COLLECTION, type: "project", title: 123 } },
    });
    const malformedErr = await updateProject(malformed.context, {
      project: { uri: projectUri },
      title: "Nope",
    }).catch((e: unknown) => e);
    expect(malformedErr).toBeInstanceOf(RecordResolutionError);
    expect((malformedErr as RecordResolutionError).reason).toBe("invalid");
  });

  it("updates an organization's Project through CGS (one putRecord, or one applyWrites with new records), and surfaces ServiceAuthError / WriteOutcomeUnknownError", async () => {
    const orgProjectUri = `at://${ORG}/${COLLECTION}/3k2a4b5c6d7e8`;
    const storedCid = await cidOf(baseProject);

    const { context, requests } = fakeCgs({
      records: { [orgProjectUri]: baseProject, [existingLocationUri]: { $type: LOCATION } },
    });
    const result = await updateProject(
      context,
      {
        project: { uri: orgProjectUri, cid: storedCid },
        title: "Org Project Update",
      },
      { repo: ORG },
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("app.certified.group.repo.putRecord");
    expect(result.uri).toBe(orgProjectUri);

    const authFail = fakeCgs({
      records: { [orgProjectUri]: baseProject },
      refuseServiceAuth: () => json(401, { error: "AuthRequired" }),
    });
    await expect(
      updateProject(
        authFail.context,
        { project: { uri: orgProjectUri }, title: "Fail" },
        { repo: ORG },
      ),
    ).rejects.toThrow(ServiceAuthError);

    // The new location and the update are one request, so a failed answer is one unknown outcome.
    const unknown = fakeCgs({
      records: { [orgProjectUri]: baseProject },
      answer: () => json(500, { error: "InternalServerError" }),
    });
    const unknownErr = await updateProject(
      unknown.context,
      {
        project: { uri: orgProjectUri },
        location: {
          lpVersion: "1.0",
          srs: "EPSG:4326",
          locationType: "coordinate-decimal",
          location: { string: "1,2" },
        },
      },
      { repo: ORG },
    ).catch((e: unknown) => e);
    expect(unknownErr).toBeInstanceOf(WriteOutcomeUnknownError);
    expect((unknownErr as WriteOutcomeUnknownError).attempted).toHaveLength(2);
    expect(unknown.requests).toHaveLength(1);
  });

  it("rejects activities: null, lists a duplicated Activity URI twice, returns description { uri }, and re-checks type after uploads", async () => {
    const docUri = `at://${DID}/pub.leaflet.document/3doc000000000`;
    const { context, requests, puts } = fakeRepo({
      records: { [projectUri]: baseProject },
      existing: { [activityAUri]: CID, [docUri]: CID },
    });

    await expect(
      updateProject(context, { project: { uri: projectUri }, activities: null as never }),
    ).rejects.toThrow(TypeError);
    expect(requests).toHaveLength(0);

    // Duplicate Activity URI: both entries are stored; the first takes the one stored weight ("3")
    const res = await updateProject(context, {
      project: { uri: projectUri },
      description: { uri: docUri },
      activities: [
        { activity: { uri: activityAUri } },
        { activity: { uri: activityAUri }, weight: "7" },
      ],
    });
    expect(res.description).toEqual({ uri: docUri, cid: CID, created: false });
    const items = puts[0]?.value.items as LexMap[];
    expect(items.slice(0, 2)).toEqual([
      { itemIdentifier: { uri: activityAUri, cid: CID }, itemWeight: "3" },
      { itemIdentifier: { uri: activityAUri, cid: CID }, itemWeight: "7" },
    ]);

    // A type change between Read 1 and Read 2, during the avatar upload, is a conflict (InvalidSwap),
    // not a mistake in the input: Read 1 accepted the Project.
    const avatar = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    const raceRecords: Record<string, LexMap> = { [projectUri]: baseProject };
    const race = fakeRepo({
      records: raceRecords,
      onRequest: (method) => {
        if (method === "com.atproto.repo.uploadBlob") {
          raceRecords[projectUri] = { ...baseProject, type: "favorites" };
        }
      },
    });
    const raced = await updateProject(race.context, { project: { uri: projectUri }, avatar }).catch(
      (e: unknown) => e,
    );
    expect(raced).toBeInstanceOf(WriteRejectedError);
    expect(raced).toMatchObject({ status: 400, code: "InvalidSwap", attempted: [] });
    expect((raced as Error).message).toMatch(
      /the Project .* changed while this call was running and is now a Collection that has type "favorites".*nothing was written \(blobs uploaded earlier in this call are not rolled back\)/,
    );
    expect(race.puts).toHaveLength(0);
  });
});

describe("updateProject with Activities the Project already lists", () => {
  const listed = (uri: string, itemWeight?: string, cid: string = CID) => ({
    itemIdentifier: { uri, cid },
    ...(itemWeight === undefined ? {} : { itemWeight }),
  });
  const activityCUri = `at://${DID}/${ACTIVITY}/3jzfcijpj2z2c`;
  const activityDUri = `at://${DID}/${ACTIVITY}/3jzfcijpj2z2d`;
  // The CID the PDS reports for the Activities, different from the one stored in the Project, so a
  // reused reference and a freshly read one can be told apart.
  const CURRENT_CID = "bafkreiagkgddx5ozaitcwf6emipmgqcuj7ybm5jfipmzvewx2iuhfwfeku";
  const stored: LexMap = {
    ...baseProject,
    items: [listed(activityAUri, "3"), listed(activityBUri), listed(featureUri, "1")],
  };
  const typed = (uri: string, cid: string = CID) => ({ uri, cid, created: false });

  it("reorders with one putRecord, keeping the stored CIDs and weights without reading the Activities", async () => {
    // The Activities are not registered with the fake: reading either would fail the call, and one
    // that was deleted since the Project listed it can still be kept.
    const { context, requests, puts } = fakeRepo({ records: { [projectUri]: stored } });

    const result = await updateProject(context, {
      project: { uri: projectUri },
      activities: [{ activity: { uri: activityBUri } }, { activity: { uri: activityAUri } }],
    });

    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord", "com.atproto.repo.putRecord"]);
    expect(puts[0]?.swapRecord).toBe(await cidOf(stored));
    expect(puts[0]?.value.items).toEqual([
      listed(activityBUri),
      listed(activityAUri, "3"),
      listed(featureUri, "1"),
    ]);
    expect(result.activities).toEqual([typed(activityBUri), typed(activityAUri)]);
  });

  it("pins the stored CID, not the Activity's current one, and the current one for an Activity it does not list yet", async () => {
    const { context, requests, puts } = fakeRepo({
      records: { [projectUri]: stored },
      existing: { [activityAUri]: CURRENT_CID, [activityCUri]: CURRENT_CID },
    });

    const result = await updateProject(context, {
      project: { uri: projectUri },
      activities: [{ activity: { uri: activityAUri } }, { activity: { uri: activityCUri } }],
    });

    expect(methods(requests)).toEqual([
      "com.atproto.repo.getRecord", // the Project
      "com.atproto.repo.getRecord", // C, which the Project does not list; A is not read
      "com.atproto.repo.getRecord", // the Project again, before the write
      "com.atproto.repo.putRecord",
    ]);
    expect(puts[0]?.value.items).toEqual([
      listed(activityAUri, "3"),
      listed(activityCUri, undefined, CURRENT_CID),
      listed(featureUri, "1"),
    ]);
    expect(result.activities).toEqual([typed(activityAUri), typed(activityCUri, CURRENT_CID)]);
  });

  describe("when another writer changes the Project between the two reads, without project.cid", () => {
    // A keeps its stored reference from the first read and C has to be read, so the Project is read
    // again before the write, the read the write is guarded by.
    const change = async (changed: LexMap) => {
      const records: Record<string, LexMap> = { [projectUri]: stored };
      let reads = 0;
      const repo = fakeRepo({
        existing: { [activityCUri]: CURRENT_CID },
        records,
        onRequest: (method) => {
          if (method === "com.atproto.repo.getRecord" && ++reads === 2) {
            records[projectUri] = changed;
          }
        },
      });
      // `error` stays undefined when the call succeeds, so a test that expects a write says so.
      let error: unknown;
      await updateProject(repo.context, {
        project: { uri: projectUri },
        activities: [{ activity: { uri: activityAUri } }, { activity: { uri: activityCUri } }],
      }).catch((e: unknown) => {
        error = e;
      });
      return { repo, error };
    };

    it("fails with InvalidSwap, writing nothing, when an Activity that kept its stored reference was re-pinned", async () => {
      const { repo, error } = await change({
        ...stored,
        items: [
          listed(activityAUri, "3", OTHER_CID),
          listed(activityBUri),
          listed(featureUri, "1"),
        ],
      });

      expect(error).toBeInstanceOf(WriteRejectedError);
      expect(error).toMatchObject({ status: 400, code: "InvalidSwap", attempted: [] });
      expect((error as Error).message).toMatch(
        new RegExp(`no longer holds ${activityAUri} with the CID \\(${CID}\\).*now ${OTHER_CID}`),
      );
      expect((error as Error).message).toMatch(/Read the Project afresh and call again\./);
      expect(repo.puts).toHaveLength(0);
    });

    it("fails with InvalidSwap when an Activity that kept its stored reference was removed", async () => {
      const { repo, error } = await change({
        ...stored,
        items: [listed(activityBUri), listed(featureUri, "1")],
      });

      expect(error).toMatchObject({ code: "InvalidSwap" });
      expect((error as Error).message).toMatch(
        new RegExp(`${activityAUri} is no longer in the Project ${projectUri}`),
      );
      expect(repo.puts).toHaveLength(0);
    });

    it("still writes when the change is to another field, taking the weights from the second read", async () => {
      const { repo, error } = await change({
        ...stored,
        title: "Edited concurrently",
        items: [listed(activityAUri, "8"), listed(activityBUri), listed(featureUri, "1")],
      });

      expect(error).toBeUndefined();
      expect(repo.puts[0]?.value.title).toBe("Edited concurrently");
      expect(repo.puts[0]?.value.items).toEqual([
        listed(activityAUri, "8"),
        listed(activityCUri, undefined, CURRENT_CID),
        listed(featureUri, "1"),
      ]);
    });
  });

  it("fails with InvalidSwap when another writer lists an Activity again between the reads, so an entry that was new now matches an item", async () => {
    const records: Record<string, LexMap> = { [projectUri]: stored };
    let reads = 0;
    const { context, puts } = fakeRepo({
      existing: { [activityAUri]: CURRENT_CID },
      records,
      onRequest: (method) => {
        // The second read is the second A, which the Project did not list a second time; another
        // writer lists it just then, so the next read of the Project matches it.
        if (method === "com.atproto.repo.getRecord" && ++reads === 2) {
          records[projectUri] = {
            ...stored,
            items: [
              listed(activityAUri, "3"),
              listed(activityBUri),
              listed(featureUri, "1"),
              listed(activityAUri, "7", OTHER_CID),
            ],
          };
        }
      },
    });

    const error = await updateProject(context, {
      project: { uri: projectUri },
      activities: [{ activity: { uri: activityAUri } }, { activity: { uri: activityAUri } }],
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error).toMatchObject({ status: 400, code: "InvalidSwap", attempted: [] });
    expect((error as Error).message).toMatch(
      new RegExp(
        `the Project ${projectUri} now lists ${activityAUri} where the call read it at the start as not listed.*Read the Project afresh and call again\\.`,
      ),
    );
    expect(puts).toHaveLength(0);
  });

  describe("when an Activity is listed more than once with different CIDs", () => {
    const pinnedTwice: LexMap = {
      ...baseProject,
      items: [
        listed(activityAUri, "2"),
        listed(activityBUri),
        listed(activityAUri, "7", OTHER_CID),
      ],
    };

    it("keeps the CID of the stored occurrence each entry is matched with, without reading the Activity", async () => {
      const { context, requests, puts } = fakeRepo({ records: { [projectUri]: pinnedTwice } });

      await updateProject(context, {
        project: { uri: projectUri },
        activities: [{ activity: { uri: activityAUri } }, { activity: { uri: activityAUri } }],
      });

      expect(methods(requests)).toEqual([
        "com.atproto.repo.getRecord",
        "com.atproto.repo.putRecord",
      ]);
      expect(puts[0]?.value.items).toEqual([
        listed(activityAUri, "2"),
        listed(activityAUri, "7", OTHER_CID),
      ]);
    });

    it("reads the Activity for an occurrence beyond the stored count, and gives it no weight", async () => {
      const { context, requests, puts } = fakeRepo({
        existing: { [activityAUri]: CURRENT_CID },
        records: { [projectUri]: pinnedTwice },
      });

      await updateProject(context, {
        project: { uri: projectUri },
        activities: [
          { activity: { uri: activityAUri } },
          { activity: { uri: activityAUri } },
          { activity: { uri: activityAUri } },
        ],
      });

      expect(methods(requests)).toEqual([
        "com.atproto.repo.getRecord", // the Project
        "com.atproto.repo.getRecord", // the third A, which the Project does not list a third time
        "com.atproto.repo.getRecord", // the Project again, before the write
        "com.atproto.repo.putRecord",
      ]);
      expect(puts[0]?.value.items).toEqual([
        listed(activityAUri, "2"),
        listed(activityAUri, "7", OTHER_CID),
        listed(activityAUri, undefined, CURRENT_CID),
      ]);
    });
  });

  it("keeps the other fields of a stored Activity item, and gives a new item only an identifier and a weight", async () => {
    const withNote: LexMap = {
      ...baseProject,
      items: [
        { ...listed(activityAUri, "3"), note: "kept" },
        { ...listed(activityBUri, "4"), note: "dropped with its item" },
        { ...listed(featureUri, "1"), note: "kept as it is" },
      ],
    };
    const { context, puts } = fakeRepo({
      records: { [projectUri]: withNote },
      existing: { [activityDUri]: CURRENT_CID },
    });

    await updateProject(context, {
      project: { uri: projectUri },
      activities: [
        { activity: { uri: activityDUri }, weight: "9" }, // not listed: a new item
        { activity: { uri: activityAUri }, weight: null }, // listed: weight cleared, `note` kept
      ],
    });

    expect(puts[0]?.value.items).toEqual([
      listed(activityDUri, "9", CURRENT_CID),
      { ...listed(activityAUri), note: "kept" },
      { ...listed(featureUri, "1"), note: "kept as it is" },
    ]);
  });

  it("does not match a stored item that names the Activity with a handle, so none of its fields carry over", async () => {
    const handleUri = `at://alice.example.com/${ACTIVITY}/3jzfcijpj2z2a`;
    const withHandle: LexMap = {
      ...baseProject,
      items: [{ ...listed(handleUri, "4"), note: "stays with the handle form" }],
    };
    const { context, puts } = fakeRepo({
      records: { [projectUri]: withHandle },
      existing: { [activityAUri]: CURRENT_CID },
    });

    await updateProject(context, {
      project: { uri: projectUri },
      activities: [{ activity: { uri: activityAUri } }],
    });

    expect(puts[0]?.value.items).toEqual([listed(activityAUri, undefined, CURRENT_CID)]);
  });
});
