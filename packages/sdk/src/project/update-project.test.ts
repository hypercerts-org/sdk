import { Client, type LexMap, lexParse } from "@atproto/lex";
import { cidForLex } from "@atproto/lex-cbor";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSDKContext } from "../context.js";
import { fakeCgs, ORG } from "../test-utils/fake-cgs.js";
import { CID, DID, json } from "../test-utils/fake-pds.js";
import { fakeRepo, HEAD, methods } from "../test-utils/fake-repo.js";
import {
  PartialWriteError,
  RecordAlreadyExistsError,
  RecordResolutionError,
  ServiceAuthError,
  updateProject,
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
  signatures: [
    {
      $type: "app.certified.signature.defs#createdVia",
      signature: { $bytes: "AQID" },
      key: "did:web:app.example#key",
    },
  ],
  extraField: "preserved",
  createdAt: "2025-01-01T00:00:00.000Z",
};

describe("updateProject", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("updates metadata via putRecord + swapRecord while preserving type, items, Leaflet description and extra fields, and drops signatures", async () => {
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
          // The old signatures do not cover the new content, so they are dropped.
          signatures: undefined,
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

  it("replaces Activity items while preserving non-Activity items untouched and keeping omitted weights", async () => {
    const { context, requests, puts } = fakeRepo({
      records: { [projectUri]: baseProject },
      existing: { [activityAUri]: CID, [activityBUri]: CID },
    });

    const result = await updateProject(context, {
      project: { uri: projectUri },
      activities: [
        { activity: { uri: activityAUri } }, // weight omitted -> preserves existing "3"
        { activity: { uri: activityBUri }, weight: "5" }, // explicit weight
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

  it("overrides an existing Activity's weight when a new weight is given", async () => {
    const { context, puts } = fakeRepo({
      records: { [projectUri]: baseProject },
      existing: { [activityAUri]: CID },
    });

    await updateProject(context, {
      project: { uri: projectUri },
      activities: [{ activity: { uri: activityAUri }, weight: "10" }],
    });

    const items = puts[0]?.value.items as LexMap[];
    expect(items[0]?.itemWeight).toBe("10");
  });

  it("removes an Activity's weight with weight: null", async () => {
    const { context, puts } = fakeRepo({
      records: { [projectUri]: baseProject },
      existing: { [activityAUri]: CID },
    });

    await updateProject(context, {
      project: { uri: projectUri },
      activities: [{ activity: { uri: activityAUri }, weight: null }],
    });

    const items = puts[0]?.value.items as LexMap[];
    expect(items[0]).toEqual({ itemIdentifier: { uri: activityAUri, cid: CID } });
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

  it("handles activities: [] by keeping non-Activity items or omitting items when none remain", async () => {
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
    expect("items" in (withoutOthers.puts[0]?.value ?? {})).toBe(false);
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
    ).rejects.toThrow(/would list 999 non-Activity items and 2 Activities, 1001 in all/);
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

  it("refuses type and items fields with helpful TypeError before any network call", async () => {
    const { context, requests } = fakeRepo({ records: { [projectUri]: baseProject } });

    await expect(
      updateProject(context, { project: { uri: projectUri }, type: "favorites" } as never),
    ).rejects.toThrow(/updateCollection/);
    await expect(
      updateProject(context, { project: { uri: projectUri }, items: [] } as never),
    ).rejects.toThrow(/activities/);
    expect(requests).toHaveLength(0);
  });

  it("refuses Collections whose type is not 'project' before uploading blobs", async () => {
    const avatar = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });

    const wrongType = fakeRepo({
      records: { [projectUri]: { ...baseProject, type: "favorites" } },
    });
    await expect(
      updateProject(wrongType.context, { project: { uri: projectUri }, avatar }),
    ).rejects.toThrow(/updateCollection/);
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
    ).rejects.toThrow(/has no type/);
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

  it("updates an organization's Project through CGS with swapRecord and surfaces ServiceAuthError / PartialWriteError", async () => {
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
    expect((requests[0]?.body as { swapRecord?: string } | undefined)?.swapRecord).toBe(storedCid);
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

    const midFail = fakeCgs({
      records: { [orgProjectUri]: baseProject },
      answer: (req) =>
        req.method === "app.certified.group.repo.putRecord"
          ? json(500, { error: "InternalServerError" })
          : undefined,
    });
    const partialErr = await updateProject(
      midFail.context,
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
    expect(partialErr).toBeInstanceOf(PartialWriteError);
    expect((partialErr as PartialWriteError).written).toHaveLength(1);
  });

  it.each([
    ["two weights", ["3", "9"], ["3", "3", "7"]],
    ["no weight, then a weight", [undefined, "9"], ["9", "9", "7"]],
  ])(
    "gives an omitted weight the first stored weight of an Activity the Project lists twice: %s",
    async (_, stored, expected) => {
      const twice: LexMap = {
        ...baseProject,
        items: stored.map((itemWeight) => ({
          itemIdentifier: { uri: activityAUri, cid: CID },
          ...(itemWeight === undefined ? {} : { itemWeight }),
        })),
      };
      const { context, puts } = fakeRepo({
        records: { [projectUri]: twice },
        existing: { [activityAUri]: CID },
      });

      await updateProject(context, {
        project: { uri: projectUri },
        activities: [
          { activity: { uri: activityAUri } },
          { activity: { uri: activityAUri } },
          { activity: { uri: activityAUri }, weight: "7" },
        ],
      });

      const items = puts[0]?.value.items as LexMap[];
      expect(items.map((item) => item.itemWeight)).toEqual(expected);
    },
  );

  it("rejects activities: null, handles duplicate Activity URIs with weights, returns description { uri }, and re-checks type after uploads", async () => {
    const docUri = `at://${DID}/pub.leaflet.document/3doc000000000`;
    const { context, requests, puts } = fakeRepo({
      records: { [projectUri]: baseProject },
      existing: { [activityAUri]: CID, [docUri]: CID },
    });

    await expect(
      updateProject(context, { project: { uri: projectUri }, activities: null as never }),
    ).rejects.toThrow(TypeError);
    expect(requests).toHaveLength(0);

    // Duplicate Activity URI: omitted weight reuses stored weight; explicit weight overrides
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

    // Concurrent type mutation between Read 1 & Read 2 during avatar upload is rejected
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
    await expect(
      updateProject(race.context, { project: { uri: projectUri }, avatar }),
    ).rejects.toThrow(/updateCollection/);
    expect(race.puts).toHaveLength(0);
  });
});
