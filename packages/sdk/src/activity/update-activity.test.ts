import { Client, type LexMap, lexParse } from "@atproto/lex";
import { cidForLex } from "@atproto/lex-cbor";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSDKContext } from "../context.js";
import { fakeCgs, ORG } from "../test-utils/fake-cgs.js";
import { CID, DID, json } from "../test-utils/fake-pds.js";
import { fakeRepo, HEAD, methods } from "../test-utils/fake-repo.js";
import { inlineSignature } from "../test-utils/records.js";
import {
  RecordResolutionError,
  ServiceAuthError,
  updateActivity,
  WriteOutcomeUnknownError,
  WriteRejectedError,
} from "./index.js";

const ACTIVITY = "org.hypercerts.claim.activity";
const RIGHTS = "org.hypercerts.claim.rights";
const LOCATION = "app.certified.location";
const WORK_SCOPE_TAG = "org.hypercerts.workscope.tag";
const CONTRIBUTOR_ID = "org.hypercerts.claim.contributorInformation";
const CONTRIBUTION_DETAILS = "org.hypercerts.claim.contribution";

const STRONG_REF = "com.atproto.repo.strongRef";

const OTHER_CID = "bafkreigzfgfbbunqonmdpxcl3bo2yza3b46o6j5epzovhjkpf47vwl6p7i";
const activityUri = `at://${DID}/${ACTIVITY}/3k2a4b5c6d7e8`;
const existingRightsUri = `at://${DID}/${RIGHTS}/3k2a4b5c6d7e9`;
const existingLocationUri = `at://${DID}/${LOCATION}/3k2a4b5c6d7ea`;
const existingScopeTagUri = `at://${DID}/${WORK_SCOPE_TAG}/3k2a4b5c6d7eb`;
const existingContributorUri = `at://${DID}/${CONTRIBUTOR_ID}/3k2a4b5c6d7ec`;
const existingDetailsUri = `at://${DID}/${CONTRIBUTION_DETAILS}/3k2a4b5c6d7ed`;

const cidOf = async (record: LexMap) =>
  (await cidForLex(lexParse(JSON.stringify(record)))).toString();

const baseStored: LexMap = {
  $type: ACTIVITY,
  title: "Reforestation Phase 1",
  shortDescription: "Planted 10,000 trees with @alice",
  shortDescriptionFacets: [
    {
      index: { byteStart: 26, byteEnd: 32 },
      features: [{ $type: "app.bsky.richtext.facet#mention", did: DID }],
    },
  ],
  description: {
    $type: "pub.leaflet.pages.linearDocument",
    blocks: [],
  },
  langs: ["en"],
  image: { $type: "org.hypercerts.defs#uri", uri: "https://example.com/old.png" },
  workScope: {
    $type: "org.hypercerts.workscope.cel",
    expression: "scope.hasAll(['restoration'])",
    version: "v1",
    usedTags: [{ uri: existingScopeTagUri, cid: CID }],
    createdAt: "2026-01-02T00:00:00.000Z",
  },
  startDate: "2026-01-01T00:00:00.000Z",
  endDate: "2026-06-01T00:00:00.000Z",
  rights: { uri: existingRightsUri, cid: CID },
  locations: [{ uri: existingLocationUri, cid: CID }],
  contributors: [
    {
      contributorIdentity: {
        $type: "org.hypercerts.claim.activity#contributorIdentity",
        identity: "did:plc:alice",
      },
      contributionWeight: "1",
    },
  ],
  signatures: [inlineSignature],
  extraField: "preserved",
  createdAt: "2026-01-02T00:00:00.000Z",
};

describe("updateActivity", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("updates scalar fields with putRecord + swapRecord and preserves untouched fields", async () => {
    const { context, requests, puts } = fakeRepo({
      records: { [activityUri]: baseStored },
    });
    const storedCid = await cidOf(baseStored);

    const result = await updateActivity(context, {
      activity: { uri: activityUri, cid: storedCid },
      title: "Reforestation Phase 1 (revised)",
      langs: ["en", "sv"],
    });

    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord", "com.atproto.repo.putRecord"]);
    expect(puts).toHaveLength(1);
    const [put] = puts;
    expect(put?.swapRecord).toBe(storedCid);
    expect(put?.rkey).toBe("3k2a4b5c6d7e8");
    expect(put?.value).toEqual(
      lexParse(
        JSON.stringify({
          ...baseStored,
          title: "Reforestation Phase 1 (revised)",
          langs: ["en", "sv"],
        }),
      ),
    );
    expect(result).toEqual({ uri: activityUri, cid: put?.cid });
  });

  it("clears optional fields with null while preserving required fields and metadata", async () => {
    const { context, puts } = fakeRepo({
      records: { [activityUri]: baseStored },
    });

    await updateActivity(context, {
      activity: { uri: activityUri },
      shortDescriptionFacets: null,
      description: null,
      langs: null,
      image: null,
      workScope: null,
      startDate: null,
      endDate: null,
      rights: null,
      locations: null,
      contributors: null,
    });

    const value = puts[0]?.value ?? {};
    for (const key of [
      "shortDescriptionFacets",
      "description",
      "langs",
      "image",
      "workScope",
      "startDate",
      "endDate",
      "rights",
      "locations",
      "contributors",
    ]) {
      expect(key in value).toBe(false);
    }
    expect(value.title).toBe(baseStored.title);
    expect(value.shortDescription).toBe(baseStored.shortDescription);
    expect(value.createdAt).toBe(baseStored.createdAt);
    expect(value.extraField).toBe("preserved");
  });

  it("drops stale shortDescriptionFacets when shortDescription changes, keeps them when unchanged", async () => {
    const unchanged = fakeRepo({ records: { [activityUri]: baseStored } });
    await updateActivity(unchanged.context, {
      activity: { uri: activityUri },
      shortDescription: baseStored.shortDescription as string,
    });
    expect(unchanged.puts[0]?.value.shortDescriptionFacets).toEqual(
      baseStored.shortDescriptionFacets,
    );

    const changed = fakeRepo({ records: { [activityUri]: baseStored } });
    await updateActivity(changed.context, {
      activity: { uri: activityUri },
      shortDescription: "Updated summary without mention",
    });
    expect("shortDescriptionFacets" in (changed.puts[0]?.value ?? {})).toBe(false);
  });

  it("rejects endDate before startDate offline when both are given, naming both inputs", async () => {
    const { context, requests } = fakeRepo({ records: { [activityUri]: baseStored } });

    const error = await updateActivity(context, {
      activity: { uri: activityUri },
      startDate: "2026-08-01T00:00:00.000Z",
      endDate: "2026-07-01T00:00:00.000Z",
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toBe(
      "updateActivity: input.endDate (2026-07-01T00:00:00.000Z) is before input.startDate (2026-08-01T00:00:00.000Z). Pass an endDate that is not before the startDate, or null to clear it. Nothing was sent.",
    );
    expect(requests).toHaveLength(0);
  });

  it("rejects endDate before stored startDate before uploading image, saying the stored startDate is the cause", async () => {
    const { context, requests, puts } = fakeRepo({
      records: { [activityUri]: baseStored },
    });
    const image = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });

    const error = await updateActivity(context, {
      activity: { uri: activityUri },
      endDate: "2025-12-01T00:00:00.000Z",
      image,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toContain(
      `input.endDate (2025-12-01T00:00:00.000Z) is before the startDate already stored on the Activity ${activityUri} (2026-01-01T00:00:00.000Z)`,
    );
    expect((error as Error).message).toContain("also pass input.startDate (or null to clear it)");
    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord"]);
    expect(puts).toHaveLength(0);
  });

  it("rejects startDate after the stored endDate, saying the stored endDate is the cause", async () => {
    const { context, puts } = fakeRepo({ records: { [activityUri]: baseStored } });

    const error = await updateActivity(context, {
      activity: { uri: activityUri },
      startDate: "2026-09-01T00:00:00.000Z",
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toContain(
      `input.startDate (2026-09-01T00:00:00.000Z) is after the endDate already stored on the Activity ${activityUri} (2026-06-01T00:00:00.000Z)`,
    );
    expect((error as Error).message).toContain("also pass input.endDate (or null to clear it)");
    expect(puts).toHaveLength(0);
  });

  it("says what to do when the stored dates are already reversed and the update does not touch them", async () => {
    const reversed: LexMap = {
      ...baseStored,
      startDate: "2026-09-01T00:00:00.000Z",
      endDate: "2026-06-01T00:00:00.000Z",
    };
    const { context, puts } = fakeRepo({ records: { [activityUri]: reversed } });

    const error = await updateActivity(context, {
      activity: { uri: activityUri },
      title: "Unrelated change",
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toContain(
      `the Activity ${activityUri} already stores an endDate (2026-06-01T00:00:00.000Z) before its startDate (2026-09-01T00:00:00.000Z)`,
    );
    expect((error as Error).message).toContain(
      "Pass input.startDate or input.endDate to correct it",
    );
    expect(puts).toHaveLength(0);
  });

  it.each(["title", "shortDescription"] as const)(
    "refuses %s: null, which a required field cannot take, before any request",
    async (field) => {
      const { context, requests } = fakeRepo({ records: { [activityUri]: baseStored } });

      const error = await updateActivity(context, {
        activity: { uri: activityUri },
        [field]: null as never,
      }).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(TypeError);
      expect((error as Error).message).toBe(
        `updateActivity: input.${field} cannot be null: it is required on the record. Omit it to keep the current value.`,
      );
      expect(requests).toHaveLength(0);
    },
  );

  it("says what to do when the URI is in another repository", async () => {
    const { context, requests } = fakeRepo({ records: { [activityUri]: baseStored } });
    const otherUri = `at://did:plc:someoneelse/${ACTIVITY}/3k2a4b5c6d7e8`;

    const error = await updateActivity(context, {
      activity: { uri: otherUri },
      title: "Nope",
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toMatch(
      /input\.activity\.uri is in the repository of did:plc:someoneelse.*own Activity records: at:\/\/did:plc:someoneelse.*Pass the URI of one of them.*Nothing was sent\.$/,
    );
    expect((error as Error).message).not.toMatch(/Activitys/);
    expect(requests).toHaveLength(0);
  });

  it("rejects oversized inline-only contributors before uploading image", async () => {
    const { context, requests, puts } = fakeRepo({
      records: { [activityUri]: baseStored },
    });
    const image = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });

    await expect(
      updateActivity(context, {
        activity: { uri: activityUri },
        contributors: [{ identity: { inline: "x".repeat(5000) } }],
        image,
      }),
    ).rejects.toThrow(TypeError);
    expect(methods(requests)).not.toContain("com.atproto.repo.uploadBlob");
    expect(puts).toHaveLength(0);
  });

  it("uploads image blob after verifying the Activity and re-reads before writing", async () => {
    const { context, requests, puts } = fakeRepo({
      records: { [activityUri]: baseStored },
    });
    const image = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });

    await updateActivity(context, {
      activity: { uri: activityUri },
      image,
    });

    expect(methods(requests)).toEqual([
      "com.atproto.repo.getRecord",
      "com.atproto.repo.uploadBlob",
      "com.atproto.repo.getRecord",
      "com.atproto.repo.putRecord",
    ]);
    expect((puts[0]?.value.image as LexMap | undefined)?.$type).toBe(
      "org.hypercerts.defs#smallImage",
    );
  });

  it("creates new supporting records (rights, locations, CEL tags, contributors) atomically via applyWrites + swapCommit", async () => {
    const { context, requests, creates, updates, swapCommits } = fakeRepo({
      records: { [activityUri]: baseStored },
    });

    const result = await updateActivity(context, {
      activity: { uri: activityUri },
      rights: { rightsName: "CC-BY 4.0", rightsType: "CC-BY", rightsDescription: "Attribution" },
      locations: [
        {
          lpVersion: "1.0",
          srs: "EPSG:4326",
          locationType: "coordinate-decimal",
          location: { string: "59.0,17.0" },
        },
      ],
      workScope: {
        expression: "scope.hasAll(['wetland'])",
        version: "v1",
        usedTags: [{ key: "wetland", name: "Wetland" }],
      },
      contributors: [
        {
          identity: { identifier: "did:plc:bob", displayName: "Bob" },
          details: { role: "Lead", contributionDescription: "Field work" },
          weight: "2",
        },
        { identity: { inline: "did:plc:carol" }, details: { inline: "Advisor" } },
      ],
    });

    expect(methods(requests)).toEqual([
      "com.atproto.repo.getRecord",
      "com.atproto.sync.getLatestCommit",
      "com.atproto.repo.getRecord",
      "com.atproto.repo.applyWrites",
    ]);
    expect(swapCommits).toEqual([HEAD]);
    // 5 creates (rights, location, workScope tag, contributorInfo, contributionDetails) + 1 update
    expect(creates[0]).toHaveLength(5);
    expect(updates[0]).toHaveLength(1);
    expect(updates[0]?.[0]?.collection).toBe(ACTIVITY);

    expect(result.rights?.created).toBe(true);
    expect(result.locations).toHaveLength(1);
    expect(result.locations?.[0]?.created).toBe(true);
    expect(result.workScope?.usedTags).toHaveLength(1);
    expect(result.workScope?.usedTags[0]?.created).toBe(true);
    expect(result.contributors).toHaveLength(2);
    expect(result.contributors?.[0]?.identity).toMatchObject({ created: true });
    expect(result.contributors?.[0]?.details).toMatchObject({ created: true });
    expect(result.contributors?.[1]).toEqual({
      identity: { inline: "did:plc:carol" },
      details: { inline: "Advisor" },
    });

    // What is stored points at the records this call created, and keeps the inline contributor.
    const createdRef = (collection: string) => {
      const write = creates[0]?.find((created) => created.collection === collection);
      return { uri: `at://${DID}/${collection}/${write?.rkey}`, cid: write?.cid };
    };
    const stored = updates[0]?.[0]?.value;
    expect(stored?.workScope).toEqual({
      $type: "org.hypercerts.workscope.cel",
      expression: "scope.hasAll(['wetland'])",
      version: "v1",
      usedTags: [createdRef(WORK_SCOPE_TAG)],
      createdAt: expect.any(String),
    });
    expect(stored?.contributors).toEqual([
      {
        contributorIdentity: { $type: STRONG_REF, ...createdRef(CONTRIBUTOR_ID) },
        contributionDetails: { $type: STRONG_REF, ...createdRef(CONTRIBUTION_DETAILS) },
        contributionWeight: "2",
      },
      {
        contributorIdentity: {
          $type: `${ACTIVITY}#contributorIdentity`,
          identity: "did:plc:carol",
        },
        contributionDetails: { $type: `${ACTIVITY}#contributorRole`, role: "Advisor" },
      },
    ]);
  });

  it("stores a text workScope as a free-form scope and replaces the stored CEL scope", async () => {
    const { context, puts } = fakeRepo({ records: { [activityUri]: baseStored } });

    await updateActivity(context, { activity: { uri: activityUri }, workScope: "Plant trees" });

    expect(puts[0]?.value.workScope).toEqual({
      $type: `${ACTIVITY}#workScopeString`,
      scope: "Plant trees",
    });
  });

  it("reuses existing { uri } references via putRecord without readHead", async () => {
    const { context, requests, puts } = fakeRepo({
      records: { [activityUri]: baseStored },
      existing: {
        [existingRightsUri]: CID,
        [existingLocationUri]: CID,
        [existingScopeTagUri]: CID,
        [existingContributorUri]: CID,
        [existingDetailsUri]: CID,
      },
    });

    const result = await updateActivity(context, {
      activity: { uri: activityUri },
      rights: { uri: existingRightsUri },
      locations: [{ uri: existingLocationUri }],
      workScope: {
        expression: "scope.hasAll(['restoration'])",
        version: "v1",
        usedTags: [{ uri: existingScopeTagUri }],
      },
      contributors: [
        {
          identity: { uri: existingContributorUri },
          details: { uri: existingDetailsUri },
        },
      ],
    });

    expect(methods(requests)).not.toContain("com.atproto.sync.getLatestCommit");
    expect(puts).toHaveLength(1);
    expect(puts[0]?.value.workScope).toEqual({
      $type: "org.hypercerts.workscope.cel",
      expression: "scope.hasAll(['restoration'])",
      version: "v1",
      usedTags: [{ uri: existingScopeTagUri, cid: CID }],
      createdAt: expect.any(String),
    });
    expect(puts[0]?.value.contributors).toEqual([
      {
        contributorIdentity: { $type: STRONG_REF, uri: existingContributorUri, cid: CID },
        contributionDetails: { $type: STRONG_REF, uri: existingDetailsUri, cid: CID },
      },
    ]);
    expect(result.rights).toEqual({ uri: existingRightsUri, cid: CID, created: false });
    expect(result.locations).toEqual([{ uri: existingLocationUri, cid: CID, created: false }]);
    expect(result.workScope?.usedTags).toEqual([
      { uri: existingScopeTagUri, cid: CID, created: false },
    ]);
    expect(result.contributors).toEqual([
      {
        identity: { uri: existingContributorUri, cid: CID, created: false },
        details: { uri: existingDetailsUri, cid: CID, created: false },
      },
    ]);
  });

  it("fails before uploading image when a referenced { uri } cannot be resolved", async () => {
    const { context, requests, puts } = fakeRepo({
      records: { [activityUri]: baseStored },
    });
    const image = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });

    const error = await updateActivity(context, {
      activity: { uri: activityUri },
      rights: { uri: existingRightsUri },
      image,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(RecordResolutionError);
    expect((error as RecordResolutionError).reason).toBe("not_found");
    expect(methods(requests)).not.toContain("com.atproto.repo.uploadBlob");
    expect(puts).toHaveLength(0);
  });

  it("rejects with WriteRejectedError (InvalidSwap) before uploads when activity.cid does not match", async () => {
    const { context, requests, puts } = fakeRepo({
      records: { [activityUri]: baseStored },
    });
    const image = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });

    const error = await updateActivity(context, {
      activity: { uri: activityUri, cid: OTHER_CID },
      title: "Conflict",
      image,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect((error as WriteRejectedError).code).toBe("InvalidSwap");
    expect((error as WriteRejectedError).attempted).toEqual([]);
    expect(methods(requests)).not.toContain("com.atproto.repo.uploadBlob");
    expect(puts).toHaveLength(0);
  });

  it("detects concurrent change between Read 1 and Read 2 when cid is pinned, or merges when unpinned", async () => {
    const storedCid = await cidOf(baseStored);
    const image = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });

    const pinnedRecords: Record<string, LexMap> = { [activityUri]: baseStored };
    const pinned = fakeRepo({
      records: pinnedRecords,
      onRequest: (method) => {
        if (method === "com.atproto.repo.uploadBlob") {
          pinnedRecords[activityUri] = { ...baseStored, title: "Changed concurrently" };
        }
      },
    });
    const error = await updateActivity(pinned.context, {
      activity: { uri: activityUri, cid: storedCid },
      image,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WriteRejectedError);
    expect((error as WriteRejectedError).code).toBe("InvalidSwap");
    expect(pinned.puts).toHaveLength(0);

    const unpinnedRecords: Record<string, LexMap> = { [activityUri]: baseStored };
    const unpinned = fakeRepo({
      records: unpinnedRecords,
      onRequest: (method) => {
        if (method === "com.atproto.repo.uploadBlob") {
          unpinnedRecords[activityUri] = { ...baseStored, title: "Changed concurrently" };
        }
      },
    });
    await updateActivity(unpinned.context, {
      activity: { uri: activityUri },
      image,
    });
    expect(unpinned.puts).toHaveLength(1);
    expect(unpinned.puts[0]?.value.title).toBe("Changed concurrently");
    expect(unpinned.puts[0]?.value.image).toMatchObject({
      $type: "org.hypercerts.defs#smallImage",
    });
  });

  describe("facets given without a shortDescription while the summary changes during the uploads", () => {
    const image = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    const facets = [
      {
        index: { byteStart: 0, byteEnd: 7 },
        features: [{ $type: "app.bsky.richtext.facet#mention", did: DID }],
      },
    ];
    // Another writer changes the record when the image upload arrives, between the two reads.
    const withConcurrentChange = (change: Partial<LexMap>) => {
      const records: Record<string, LexMap> = { [activityUri]: baseStored };
      return fakeRepo({
        records,
        onRequest: (method) => {
          if (method === "com.atproto.repo.uploadBlob") {
            records[activityUri] = { ...baseStored, ...change };
          }
        },
      });
    };

    it("rejects the update, since the facets were written for the summary that was replaced", async () => {
      const repo = withConcurrentChange({
        shortDescription: "x",
        shortDescriptionFacets: undefined,
      });

      const error = await updateActivity(repo.context, {
        activity: { uri: activityUri },
        image,
        shortDescriptionFacets: facets as never,
      }).catch((e: unknown) => e);

      expect(error).toBeInstanceOf(WriteRejectedError);
      expect((error as WriteRejectedError).code).toBe("InvalidSwap");
      expect((error as WriteRejectedError).attempted).toEqual([]);
      expect((error as WriteRejectedError).message).toMatch(
        /input\.shortDescriptionFacets no longer points into it.*uploaded earlier in this call are not rolled back/,
      );
      expect(repo.puts).toHaveLength(0);
    });

    it("keeps the update when the summary is unchanged, merging the other concurrent change", async () => {
      const repo = withConcurrentChange({ title: "Changed concurrently" });

      await updateActivity(repo.context, {
        activity: { uri: activityUri },
        image,
        shortDescriptionFacets: facets as never,
      });

      expect(repo.puts[0]?.value.title).toBe("Changed concurrently");
      expect(repo.puts[0]?.value.shortDescriptionFacets).toEqual(facets);
    });

    it("keeps the update when the facets come with their own summary", async () => {
      const repo = withConcurrentChange({ shortDescription: "x" });

      await updateActivity(repo.context, {
        activity: { uri: activityUri },
        image,
        shortDescription: "@alice again",
        shortDescriptionFacets: facets as never,
      });

      expect(repo.puts[0]?.value.shortDescription).toBe("@alice again");
      expect(repo.puts[0]?.value.shortDescriptionFacets).toEqual(facets);
    });
  });

  it("validates inputs, URI ownership, stored record validity, and auth offline or on read", async () => {
    const { context, requests } = fakeRepo({
      records: { [activityUri]: baseStored },
    });

    await expect(updateActivity(context, { activity: { uri: activityUri } })).rejects.toThrow(
      TypeError,
    );
    await expect(
      updateActivity(context, { activity: { uri: activityUri }, bogus: 1 } as never),
    ).rejects.toThrow(TypeError);
    await expect(
      updateActivity(context, { activity: { uri: activityUri }, title: null as never }),
    ).rejects.toThrow(TypeError);
    await expect(
      updateActivity(context, { activity: { uri: activityUri }, shortDescription: null as never }),
    ).rejects.toThrow(TypeError);
    await expect(
      updateActivity(context, {
        activity: { uri: `at://${DID}/org.hypercerts.collection/3k2a4b5c6d7e8` },
        title: "Nope",
      }),
    ).rejects.toThrow(TypeError);
    await expect(
      updateActivity(context, {
        activity: { uri: `at://did:plc:someoneelse/${ACTIVITY}/3k2a4b5c6d7e8` },
        title: "Nope",
      }),
    ).rejects.toThrow(TypeError);
    await expect(
      updateActivity(context, {
        activity: { uri: activityUri },
        locations: Array.from({ length: 1001 }, () => ({ uri: existingLocationUri })),
      }),
    ).rejects.toThrow(TypeError);
    expect(requests).toHaveLength(0);

    const unauth = createSDKContext({ client: new Client("https://pds.example") });
    await expect(
      updateActivity(unauth, { activity: { uri: activityUri }, title: "Nope" }),
    ).rejects.toThrow(/authenticated/i);

    const missing = fakeRepo({ records: {} });
    const missingErr = await updateActivity(missing.context, {
      activity: { uri: activityUri },
      title: "Nope",
    }).catch((e: unknown) => e);
    expect(missingErr).toBeInstanceOf(RecordResolutionError);
    expect((missingErr as RecordResolutionError).reason).toBe("not_found");

    const malformed = fakeRepo({ records: { [activityUri]: { $type: ACTIVITY, title: 42 } } });
    const malformedErr = await updateActivity(malformed.context, {
      activity: { uri: activityUri },
      title: "Nope",
    }).catch((e: unknown) => e);
    expect(malformedErr).toBeInstanceOf(RecordResolutionError);
    expect((malformedErr as RecordResolutionError).reason).toBe("invalid");
  });

  it("updates an organization's Activity through CGS (one putRecord, or one applyWrites with new records), and surfaces ServiceAuthError / WriteOutcomeUnknownError", async () => {
    const orgActivityUri = `at://${ORG}/${ACTIVITY}/3k2a4b5c6d7e8`;
    const storedCid = await cidOf(baseStored);

    const { context, requests } = fakeCgs({
      records: { [orgActivityUri]: baseStored },
    });
    const result = await updateActivity(
      context,
      { activity: { uri: orgActivityUri, cid: storedCid }, title: "Org update" },
      { repo: ORG },
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("app.certified.group.repo.putRecord");
    expect(result.uri).toBe(orgActivityUri);

    const authFail = fakeCgs({
      records: { [orgActivityUri]: baseStored },
      refuseServiceAuth: () => json(401, { error: "AuthRequired" }),
    });
    await expect(
      updateActivity(
        authFail.context,
        { activity: { uri: orgActivityUri }, title: "Fail" },
        { repo: ORG },
      ),
    ).rejects.toThrow(ServiceAuthError);

    // The new rights record and the update are one request, so a failed answer is one unknown outcome.
    const unknown = fakeCgs({
      records: { [orgActivityUri]: baseStored },
      answer: () => json(500, { error: "InternalServerError" }),
    });
    const unknownErr = await updateActivity(
      unknown.context,
      {
        activity: { uri: orgActivityUri },
        rights: { rightsName: "CC0", rightsType: "CC0", rightsDescription: "Public domain" },
      },
      { repo: ORG },
    ).catch((e: unknown) => e);
    expect(unknownErr).toBeInstanceOf(WriteOutcomeUnknownError);
    expect((unknownErr as WriteOutcomeUnknownError).attempted).toHaveLength(2);
    expect(unknown.requests.map((request) => request.method)).toEqual([
      "app.certified.group.repo.applyWrites",
    ]);
  });

  const external = `at://did:plc:offline/${CONTRIBUTOR_ID}/3k2a4b5c6d7ef`;
  const pinned = {
    contributorIdentity: { $type: STRONG_REF, uri: external, cid: CID },
    contributionDetails: { $type: STRONG_REF, uri: existingDetailsUri, cid: OTHER_CID },
    contributionWeight: "2.50",
    customField: "untouched",
  };
  const duplicate = {
    ...pinned,
    contributionDetails: { $type: `${ACTIVITY}#contributorRole`, role: "Advisor" },
    contributionWeight: "1",
  };
  const mixed = {
    ...baseStored,
    contributors: [
      pinned,
      duplicate,
      {
        contributorIdentity: { $type: `${ACTIVITY}#contributorIdentity`, identity: "Remove" },
      },
    ],
  };

  it("reorders repeated identities, retaining their pinned versions and reading only the replacement", async () => {
    const repo = fakeRepo({
      records: { [activityUri]: mixed },
      existing: { [existingContributorUri]: CID },
    });
    const resolve = vi.fn().mockRejectedValue(new Error("offline"));
    const cid = await cidOf(mixed);
    const result = await updateActivity(
      { ...repo.context, didResolver: { resolve } },
      {
        activity: { uri: activityUri, cid },
        contributors: [
          { keep: 1 },
          { identity: { uri: existingContributorUri }, details: { inline: "Lead" } },
          { keep: 0 },
        ],
      },
    );
    expect(resolve).not.toHaveBeenCalled();
    expect(
      repo.requests
        .filter((r) => r.path.includes("getRecord"))
        .map((r) => new URL(r.path, "https://pds.test").searchParams.get("collection")),
    ).toEqual([ACTIVITY, CONTRIBUTOR_ID, ACTIVITY]);
    expect(repo.puts[0]?.swapRecord).toBe(cid);
    expect(repo.puts[0]?.value.contributors).toEqual([
      duplicate,
      {
        contributorIdentity: { $type: STRONG_REF, uri: existingContributorUri, cid: CID },
        contributionDetails: { $type: `${ACTIVITY}#contributorRole`, role: "Lead" },
      },
      pinned,
    ]);
    const identity = { uri: external, cid: CID, created: false };
    expect(result.contributors).toEqual([
      { identity, details: { inline: "Advisor" } },
      {
        identity: { uri: existingContributorUri, cid: CID, created: false },
        details: { inline: "Lead" },
      },
      { identity, details: { uri: existingDetailsUri, cid: OTHER_CID, created: false } },
    ]);
  });

  it.each(
    [
      [{ keep: -1 }],
      [{ keep: 0.5 }],
      [{ keep: 1 }],
      [{ keep: 0 }, { keep: 0 }],
      [{ keep: 0, identity: { uri: external } }],
      [{ keep: 0, weight: "5" }],
      [{ keep: 0, cid: CID }],
    ].map((contributors) => ({ contributors })),
  )(
    "rejects invalid selectors $contributors before uploading or writing",
    async ({ contributors }) => {
      const repo = fakeRepo({ records: { [activityUri]: baseStored } });
      await expect(
        updateActivity(repo.context, {
          activity: { uri: activityUri, cid: await cidOf(baseStored) },
          image: new Blob(["x"], { type: "image/png" }),
          contributors,
        }),
      ).rejects.toBeInstanceOf(TypeError);
      expect(methods(repo.requests).every((m) => m.endsWith("getRecord"))).toBe(true);
    },
  );

  it("requires a pinned activity and rejects a stale version before creating new contributors", async () => {
    const repo = fakeRepo({ records: { [activityUri]: baseStored } });
    const contributors = [{ keep: 0 }, { identity: { displayName: "New" } }];
    await expect(
      updateActivity(repo.context, { activity: { uri: activityUri }, contributors }),
    ).rejects.toThrow(/activity.cid/);
    expect(repo.requests).toEqual([]);
    await expect(
      updateActivity(repo.context, {
        activity: { uri: activityUri, cid: OTHER_CID },
        contributors,
      }),
    ).rejects.toMatchObject({ code: "InvalidSwap" });
    expect(methods(repo.requests)).toEqual(["com.atproto.repo.getRecord"]);
  });

  it("still resolves new references and fails when one is missing", async () => {
    const repo = fakeRepo({ records: { [activityUri]: mixed } });
    await expect(
      updateActivity(repo.context, {
        activity: { uri: activityUri, cid: await cidOf(mixed) },
        contributors: [{ keep: 0 }, { identity: { uri: existingContributorUri } }],
      }),
    ).rejects.toBeInstanceOf(RecordResolutionError);
    expect(methods(repo.requests)).toEqual([
      "com.atproto.repo.getRecord",
      "com.atproto.repo.getRecord",
    ]);
  });

  it("uses the group's commit to guard retained entries when creating a supporting record", async () => {
    const uri = `at://${ORG}/${ACTIVITY}/3k2a4b5c6d7ef`;
    const cgs = fakeCgs({ records: { [uri]: mixed } });
    const result = await updateActivity(
      cgs.context,
      {
        activity: { uri, cid: await cidOf(mixed) },
        contributors: [{ keep: 0 }, { identity: { displayName: "New" } }],
      },
      { repo: ORG },
    );
    expect(cgs.calls.filter((c) => c.startsWith("org "))).toEqual([
      "org com.atproto.repo.getRecord",
      "org com.atproto.sync.getLatestCommit",
      "org com.atproto.repo.getRecord",
    ]);
    expect(cgs.requests).toHaveLength(1);
    expect(cgs.requests[0]?.body?.swapCommit).toBe(HEAD);
    expect(cgs.store.get(uri)?.value.contributors).toMatchObject([
      pinned,
      { contributorIdentity: { $type: STRONG_REF } },
    ]);
    expect(result.contributors?.[1]?.identity).toMatchObject({ created: true });
  });

  it("stops a group edit if the activity changes before the guarded reread", async () => {
    const uri = `at://${ORG}/${ACTIVITY}/3k2a4b5c6d7ef`;
    let reads = 0;
    const cgs = fakeCgs({
      records: { [uri]: mixed },
      answerOrgPds: (url) =>
        url.pathname.endsWith("getRecord") && ++reads === 2
          ? json(200, { uri, cid: OTHER_CID, value: baseStored })
          : undefined,
    });
    await expect(
      updateActivity(
        cgs.context,
        {
          activity: { uri, cid: await cidOf(mixed) },
          contributors: [{ keep: 0 }, { identity: { displayName: "New" } }],
        },
        { repo: ORG },
      ),
    ).rejects.toMatchObject({ code: "InvalidSwap" });
    expect(cgs.requests).toEqual([]);
  });

  it("stores each contributor as given: a weight stored for the same contributor is not carried over", async () => {
    const { context, puts } = fakeRepo({ records: { [activityUri]: baseStored } });

    await updateActivity(context, {
      activity: { uri: activityUri },
      // Alice is stored with weight "1"; this entry omits it, and so has none.
      contributors: [{ identity: { inline: "did:plc:alice" } }],
    });

    expect(puts[0]?.value.contributors).toEqual([
      {
        contributorIdentity: {
          $type: "org.hypercerts.claim.activity#contributorIdentity",
          identity: "did:plc:alice",
        },
      },
    ]);
  });

  it("validates CEL workScope scalars, >100 usedTags, and mixed record + inline contributors before uploading image", async () => {
    const image = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });

    // >100 usedTags fails offline with 0 requests
    const tooManyTags = fakeRepo({ records: { [activityUri]: baseStored } });
    await expect(
      updateActivity(tooManyTags.context, {
        activity: { uri: activityUri },
        image,
        workScope: {
          expression: "true",
          usedTags: Array.from({ length: 101 }, () => ({ uri: existingScopeTagUri })),
        },
      }),
    ).rejects.toThrow(TypeError);
    expect(tooManyTags.requests).toHaveLength(0);

    // Invalid CEL version (>16 chars) fails in preview before uploading image
    const badCel = fakeRepo({
      records: { [activityUri]: baseStored },
      existing: { [existingScopeTagUri]: CID },
    });
    await expect(
      updateActivity(badCel.context, {
        activity: { uri: activityUri },
        image,
        workScope: {
          expression: "true",
          version: "v".repeat(20),
          usedTags: [{ uri: existingScopeTagUri }],
        },
      }),
    ).rejects.toThrow(TypeError);
    expect(methods(badCel.requests)).not.toContain("com.atproto.repo.uploadBlob");

    // Mixed record + oversized inline contributor fails in preview before uploading image
    const badMixed = fakeRepo({
      records: { [activityUri]: baseStored },
      existing: { [existingContributorUri]: CID },
    });
    await expect(
      updateActivity(badMixed.context, {
        activity: { uri: activityUri },
        image,
        contributors: [
          { identity: { uri: existingContributorUri } },
          { identity: { inline: "x".repeat(5000) } },
        ],
      }),
    ).rejects.toThrow(TypeError);
    expect(methods(badMixed.requests)).not.toContain("com.atproto.repo.uploadBlob");
  });

  it("supports contributors: [], clearing startDate alongside earlier endDate, and returning description { uri }", async () => {
    const docUri = `at://${DID}/pub.leaflet.document/3doc000000000`;
    const { context, puts } = fakeRepo({
      records: { [activityUri]: baseStored },
      existing: { [docUri]: CID },
    });

    const result = await updateActivity(context, {
      activity: { uri: activityUri },
      contributors: [],
      startDate: null,
      endDate: "2025-01-01T00:00:00.000Z", // earlier than old startDate, valid because startDate is cleared
      description: { uri: docUri },
    });

    expect(result.contributors).toEqual([]);
    expect(result.description).toEqual({ uri: docUri, cid: CID, created: false });
    expect(puts[0]?.value.contributors).toEqual([]);
    expect("startDate" in (puts[0]?.value ?? {})).toBe(false);
    expect(puts[0]?.value.endDate).toBe("2025-01-01T00:00:00.000Z");
  });
});
