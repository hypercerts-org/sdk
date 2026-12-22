import { Client, type DidString } from "@atproto/lex";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  deleteActivity,
  deleteContribution,
  deleteContributorInformation,
  deleteRights,
} from "../activity/index.js";
import { deleteProfile } from "../actor/index.js";
import { deleteBadgeAward, deleteBadgeDefinition, deleteBadgeResponse } from "../badge/index.js";
import { deleteCollection } from "../collection/index.js";
import { createSDKContext } from "../context.js";
import {
  deleteAcknowledgement,
  deleteAttachment,
  deleteEvaluation,
  deleteMeasurement,
} from "../context-records/index.js";
import {
  RecordResolutionError,
  ServiceAuthError,
  WriteOutcomeUnknownError,
  WriteRejectedError,
} from "../errors.js";
import { deleteFeature } from "../feature/index.js";
import { deleteFundingReceipt } from "../funding/index.js";
import { deleteLocation } from "../location/index.js";
import { deleteOrganization } from "../organization/index.js";
import { deleteProject } from "../project/index.js";
import { deleteVocabularyTag, deleteWorkScopeTag } from "../tag/index.js";
import { fakeCgs, ORG } from "../test-utils/fake-cgs.js";
import { CID, DID, fakePds, json } from "../test-utils/fake-pds.js";
import { fakeRepo, methods } from "../test-utils/fake-repo.js";
import { cidOf } from "../test-utils/records.js";

const RKEY = "3k2a4b5c6d7e8";
const OTHER_ACCOUNT = "did:plc:other456";

afterEach(() => {
  vi.unstubAllGlobals();
});

const directDeleters = [
  {
    name: "deleteActivity",
    collection: "org.hypercerts.claim.activity",
    field: "activity",
    del: (
      context: Parameters<typeof deleteActivity>[0],
      input: object,
      options?: { repo: DidString },
    ) => deleteActivity(context, input as never, options),
  },
  {
    name: "deleteCollection",
    collection: "org.hypercerts.collection",
    field: "collection",
    del: (
      context: Parameters<typeof deleteCollection>[0],
      input: object,
      options?: { repo: DidString },
    ) => deleteCollection(context, input as never, options),
  },
  {
    name: "deleteBadgeAward",
    collection: "app.certified.badge.award",
    field: "award",
    del: (
      context: Parameters<typeof deleteBadgeAward>[0],
      input: object,
      options?: { repo: DidString },
    ) => deleteBadgeAward(context, input as never, options),
  },
  {
    name: "deleteBadgeDefinition",
    collection: "app.certified.badge.definition",
    field: "definition",
    del: (
      context: Parameters<typeof deleteBadgeDefinition>[0],
      input: object,
      options?: { repo: DidString },
    ) => deleteBadgeDefinition(context, input as never, options),
  },
  {
    name: "deleteBadgeResponse",
    collection: "app.certified.badge.response",
    field: "response",
    del: (
      context: Parameters<typeof deleteBadgeResponse>[0],
      input: object,
      options?: { repo: DidString },
    ) => deleteBadgeResponse(context, input as never, options),
  },
  {
    name: "deleteContribution",
    collection: "org.hypercerts.claim.contribution",
    field: "contribution",
    del: (
      context: Parameters<typeof deleteContribution>[0],
      input: object,
      options?: { repo: DidString },
    ) => deleteContribution(context, input as never, options),
  },
  {
    name: "deleteContributorInformation",
    collection: "org.hypercerts.claim.contributorInformation",
    field: "contributorInformation",
    del: (
      context: Parameters<typeof deleteContributorInformation>[0],
      input: object,
      options?: { repo: DidString },
    ) => deleteContributorInformation(context, input as never, options),
  },
  {
    name: "deleteRights",
    collection: "org.hypercerts.claim.rights",
    field: "rights",
    del: (
      context: Parameters<typeof deleteRights>[0],
      input: object,
      options?: { repo: DidString },
    ) => deleteRights(context, input as never, options),
  },
  {
    name: "deleteAttachment",
    collection: "org.hypercerts.context.attachment",
    field: "attachment",
    del: (
      context: Parameters<typeof deleteAttachment>[0],
      input: object,
      options?: { repo: DidString },
    ) => deleteAttachment(context, input as never, options),
  },
  {
    name: "deleteMeasurement",
    collection: "org.hypercerts.context.measurement",
    field: "measurement",
    del: (
      context: Parameters<typeof deleteMeasurement>[0],
      input: object,
      options?: { repo: DidString },
    ) => deleteMeasurement(context, input as never, options),
  },
  {
    name: "deleteEvaluation",
    collection: "org.hypercerts.context.evaluation",
    field: "evaluation",
    del: (
      context: Parameters<typeof deleteEvaluation>[0],
      input: object,
      options?: { repo: DidString },
    ) => deleteEvaluation(context, input as never, options),
  },
  {
    name: "deleteAcknowledgement",
    collection: "org.hypercerts.context.acknowledgement",
    field: "acknowledgement",
    del: (
      context: Parameters<typeof deleteAcknowledgement>[0],
      input: object,
      options?: { repo: DidString },
    ) => deleteAcknowledgement(context, input as never, options),
  },
  {
    name: "deleteLocation",
    collection: "app.certified.location",
    field: "location",
    del: (
      context: Parameters<typeof deleteLocation>[0],
      input: object,
      options?: { repo: DidString },
    ) => deleteLocation(context, input as never, options),
  },
  {
    name: "deleteVocabularyTag",
    collection: "org.hypercerts.vocab.tag",
    field: "tag",
    del: (
      context: Parameters<typeof deleteVocabularyTag>[0],
      input: object,
      options?: { repo: DidString },
    ) => deleteVocabularyTag(context, input as never, options),
  },
  {
    name: "deleteWorkScopeTag",
    collection: "org.hypercerts.workscope.tag",
    field: "tag",
    del: (
      context: Parameters<typeof deleteWorkScopeTag>[0],
      input: object,
      options?: { repo: DidString },
    ) => deleteWorkScopeTag(context, input as never, options),
  },
  {
    name: "deleteFeature",
    collection: "org.hypercerts.entity.feature",
    field: "feature",
    del: (
      context: Parameters<typeof deleteFeature>[0],
      input: object,
      options?: { repo: DidString },
    ) => deleteFeature(context, input as never, options),
  },
  {
    name: "deleteFundingReceipt",
    collection: "org.hypercerts.funding.receipt",
    field: "receipt",
    del: (
      context: Parameters<typeof deleteFundingReceipt>[0],
      input: object,
      options?: { repo: DidString },
    ) => deleteFundingReceipt(context, input as never, options),
  },
];

describe.each(directDeleters)("$name", ({ collection, field, del }) => {
  const uri = `at://${DID}/${collection}/${RKEY}`;

  it.each([
    ["with the CID guard when `cid` is given", { cid: CID }, CID],
    ["without a guard when `cid` is not given", {}, undefined],
  ])("deletes the record at the URI, %s, and sends nothing else", async (_, extra, swapRecord) => {
    const { context, requests } = fakeRepo({ deleteRecord: () => json(200, {}) });

    await expect(del(context, { [field]: { uri, ...extra } })).resolves.toBeUndefined();

    expect(methods(requests)).toEqual(["com.atproto.repo.deleteRecord"]);
    const sent = JSON.parse(new TextDecoder().decode(requests[0]?.body));
    expect(sent).toEqual({ repo: DID, collection, rkey: RKEY, swapRecord });
  });
});

const singletonDeleters = [
  {
    name: "deleteProfile",
    collection: "app.certified.actor.profile",
    field: "profile",
    del: (
      context: Parameters<typeof deleteProfile>[0],
      input?: object,
      options?: { repo: DidString },
    ) => deleteProfile(context, input as never, options),
  },
  {
    name: "deleteOrganization",
    collection: "app.certified.actor.organization",
    field: "organization",
    del: (
      context: Parameters<typeof deleteOrganization>[0],
      input?: object,
      options?: { repo: DidString },
    ) => deleteOrganization(context, input as never, options),
  },
];

describe.each(singletonDeleters)("$name", ({ name, collection, field, del }) => {
  const uri = `at://${DID}/${collection}/self`;
  const orgUri = `at://${ORG}/${collection}/self`;
  const record = { $type: collection, createdAt: "2024-01-01T00:00:00.000Z" };

  it.each([
    ["with the CID guard when `cid` is given", { [field]: { cid: CID } }, CID],
    ["without a guard when called with no input", undefined, undefined],
  ])("deletes the record at `self`, %s, and sends nothing else", async (_, input, swapRecord) => {
    const { context, requests } = fakeRepo({ deleteRecord: () => json(200, {}) });

    await expect(del(context, input)).resolves.toBeUndefined();

    expect(methods(requests)).toEqual(["com.atproto.repo.deleteRecord"]);
    const sent = JSON.parse(new TextDecoder().decode(requests[0]?.body));
    expect(sent).toEqual({ repo: DID, collection, rkey: "self", swapRecord });
  });

  it.each([
    [
      "the whole result of a create or update, which has a `uri`",
      { [field]: { uri, cid: CID } },
      /has a field the SDK does not know\. Allowed fields: cid/,
    ],
    ["a cid that is not a CID string", { [field]: { cid: "not-a-cid" } }, /must be a CID string/],
    ["an unknown input field", { [field]: { cid: CID }, extra: true }, /Allowed fields: /],
  ])("throws TypeError for %s before sending anything", async (_, input, message) => {
    const { context, requests } = fakeRepo();

    const error = await del(context, input).catch((e) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toMatch(new RegExp(`^${name}: invalid input`));
    expect(error.message).toMatch(message);
    expect(requests).toHaveLength(0);
  });

  it("deletes the organization's record through CGS when `{ repo }` is given, guarded by `cid`", async () => {
    const storedCid = await cidOf(record);
    const cgs = fakeCgs({ records: { [orgUri]: record } });

    await del(cgs.context, { [field]: { cid: storedCid } }, { repo: ORG as DidString });

    expect(cgs.requests.map((r) => r.method)).toEqual(["app.certified.group.repo.deleteRecord"]);
    expect(cgs.of("deleteRecord")[0]?.body).toEqual({
      repo: ORG,
      collection,
      rkey: "self",
      swapRecord: storedCid,
    });
    expect(cgs.store.has(orgUri)).toBe(false);
  });

  it.each([
    ["an existing record", { [orgUri]: record }],
    ["a record that is already gone", {}],
  ])("refuses a member with 403 for %s, whoever wrote it", async (_, records) => {
    const cgs = fakeCgs({ member: true, records });

    const error = await del(cgs.context, undefined, { repo: ORG as DidString }).catch((e) => e);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error).toMatchObject({ status: 403 });
    expect(cgs.store.size).toBe(Object.keys(records).length);
  });

  it("warns that repeating after an unknown outcome is safe only with `cid`", async () => {
    const broken = fakeRepo({ deleteRecord: () => json(500, {}) });

    const unguarded = await del(broken.context, undefined).catch((e) => e);
    const guarded = await del(broken.context, { [field]: { cid: CID } }).catch((e) => e);

    expect(unguarded).toBeInstanceOf(WriteOutcomeUnknownError);
    expect(unguarded.message).toMatch(/Do not call .* again without a cid/);
    expect(unguarded.message).not.toMatch(/again is safe/);
    expect(guarded).toBeInstanceOf(WriteOutcomeUnknownError);
    expect(guarded.message).toMatch(/again is safe/);
  });
});

describe("deleteProject", () => {
  const collection = "org.hypercerts.collection";
  const uri = `at://${DID}/${collection}/${RKEY}`;
  const projectRecord = {
    $type: collection,
    type: "project",
    title: "Mangrove restoration",
    createdAt: "2024-01-01T00:00:00.000Z",
  };

  it.each([
    ["with the CID guard when `cid` is given", { cid: CID }, CID],
    ["without a guard when `cid` is not given", {}, undefined],
  ])(
    "reads the collection, confirms type === 'project', and deletes %s",
    async (_, extra, swapRecord) => {
      const { context, requests } = fakeRepo({
        records: { [uri]: projectRecord },
        deleteRecord: () => json(200, {}),
      });

      await expect(deleteProject(context, { project: { uri, ...extra } })).resolves.toBeUndefined();

      expect(methods(requests)).toEqual([
        "com.atproto.repo.getRecord",
        "com.atproto.repo.deleteRecord",
      ]);
      const sent = JSON.parse(new TextDecoder().decode(requests[1]?.body));
      expect(sent).toEqual({ repo: DID, collection, rkey: RKEY, swapRecord });
    },
  );

  it.each([
    [
      "a list collection",
      { $type: collection, type: "list:projects", title: "Saved" },
      /has type "list:projects"/,
    ],
    ["a collection with no type", { $type: collection, title: "Untyped" }, /has no type/],
  ])("refuses %s with TypeError and sends no deleteRecord", async (_, record, detail) => {
    const { context, requests } = fakeRepo({ records: { [uri]: record } });

    const error = await deleteProject(context, { project: { uri } }).catch((e) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toMatch(
      /^deleteProject: input\.project\.uri points at a Collection that /,
    );
    expect(error.message).toMatch(detail);
    expect(error.message).toContain("deleteCollection");
    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord"]);
  });

  it("resolves idempotently when the project record is already absent", async () => {
    const { context, requests } = fakeRepo();

    await expect(deleteProject(context, { project: { uri } })).resolves.toBeUndefined();

    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord"]);
  });

  it("throws RecordResolutionError when reading the project fails before delete", async () => {
    const { context, requests } = fakePds(() =>
      json(503, { error: "Unavailable", message: "try later" }),
    );

    const error = await deleteProject(context, { project: { uri } }).catch((e) => e);

    expect(error).toBeInstanceOf(RecordResolutionError);
    expect(error).toMatchObject({ target: uri, reason: "unavailable" });
    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord"]);
  });

  it("deletes an organization project through CGS when `{ repo }` is given", async () => {
    const orgUri = `at://${ORG}/${collection}/${RKEY}`;
    const cgs = fakeCgs({ records: { [orgUri]: projectRecord } });

    await expect(
      deleteProject(cgs.context, { project: { uri: orgUri } }, { repo: ORG as DidString }),
    ).resolves.toBeUndefined();

    expect(cgs.requests.map((r) => r.method)).toEqual(["app.certified.group.repo.deleteRecord"]);
    expect(cgs.store.has(orgUri)).toBe(false);
  });

  it("throws RecordResolutionError (not absent) when an org DID returns 404/410", async () => {
    const orgUri = `at://${ORG}/${collection}/${RKEY}`;
    const cgs = {
      url: "https://cgs.test",
      did: "did:web:cgs.test" as const,
      auth: { kind: "apiKey" as const, key: "cgsk_ref1.secretValue" },
    };
    const context = createSDKContext({
      cgs,
      fetch: async () => json(410, { message: "DID tombstoned" }),
    });

    const error = await deleteProject(
      context,
      { project: { uri: orgUri } },
      { repo: ORG as DidString },
    ).catch((e) => e);

    expect(error).toBeInstanceOf(RecordResolutionError);
    expect(error).toMatchObject({ target: ORG, reason: "not_found" });
  });

  it("works with a CGS API key context (no client), and skips CGS when already absent", async () => {
    const orgUri = `at://${ORG}/${collection}/${RKEY}`;
    const calls: string[] = [];
    const apiContext = createSDKContext({
      cgs: {
        url: "https://cgs.test",
        did: "did:web:cgs.test",
        auth: { kind: "apiKey", key: "cgsk_ref1.secretValue" },
      },
      fetch: async (input) => {
        const url = input instanceof Request ? input.url : String(input);
        calls.push(url);
        if (url.startsWith("https://plc.directory/")) {
          return json(200, {
            id: ORG,
            service: [
              {
                id: "#atproto_pds",
                type: "AtprotoPersonalDataServer",
                serviceEndpoint: "https://org-pds.test",
              },
            ],
          });
        }
        if (url.includes("com.atproto.repo.getRecord")) {
          return json(200, { uri: orgUri, cid: CID, value: projectRecord });
        }
        return json(200, {});
      },
    });

    await expect(
      deleteProject(apiContext, { project: { uri: orgUri, cid: CID } }, { repo: ORG as DidString }),
    ).resolves.toBeUndefined();
    expect(calls.some((u) => u.includes("app.certified.group.repo.deleteRecord"))).toBe(true);

    // When already absent on CGS, deleteProject returns without asking for a service-auth token.
    const cgs = fakeCgs();
    await expect(
      deleteProject(cgs.context, { project: { uri: orgUri } }, { repo: ORG as DidString }),
    ).resolves.toBeUndefined();
    expect(cgs.tokens).toEqual([]);
    expect(cgs.requests).toEqual([]);
  });

  it("reports InvalidSwap as WriteRejectedError when deleteProject receives a stale cid", async () => {
    const { context } = fakeRepo({
      records: { [uri]: projectRecord },
      deleteRecord: () => json(400, { error: "InvalidSwap", message: "cid mismatch" }),
    });

    const error = await deleteProject(context, { project: { uri, cid: CID } }).catch((e) => e);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error).toMatchObject({ status: 400, code: "InvalidSwap" });
  });

  it("throws RecordResolutionError (invalid) when validateResponse is off and PDS omits value", async () => {
    const { context } = fakePds(() => json(200, { uri, cid: CID }), { validateResponse: false });

    const error = await deleteProject(context, { project: { uri } }).catch((e) => e);

    expect(error).toBeInstanceOf(RecordResolutionError);
    expect(error).toMatchObject({ target: uri, reason: "invalid" });
  });
});

describe("delete validation and write error handling", () => {
  const activityUri = `at://${DID}/org.hypercerts.claim.activity/${RKEY}`;
  const collectionUri = `at://${DID}/org.hypercerts.collection/${RKEY}`;

  it.each([
    [
      "an unknown field",
      { activity: { uri: activityUri }, extra: true },
      /has a field the SDK does not know/,
    ],
    [
      "a nested unknown field (such as a full create result)",
      { activity: { uri: activityUri, cid: CID, locations: [] } },
      /has a field the SDK does not know/,
    ],
    ["a bare DID", { activity: { uri: DID } }, /must be a full record URI/],
    [
      "a handle authority",
      { activity: { uri: `at://alice.bsky.social/org.hypercerts.claim.activity/${RKEY}` } },
      /DID/,
    ],
    [
      "an invalid cid",
      { activity: { uri: activityUri, cid: "not-a-cid" } },
      /must be a CID string/,
    ],
    [
      "a URI from another collection",
      { activity: { uri: collectionUri } },
      /input\.activity\.uri points at a record of type org\.hypercerts\.collection, but it must be of type org\.hypercerts\.claim\.activity.*Pass the URI of the org\.hypercerts\.claim\.activity record to delete\. Nothing was sent\./,
    ],
    [
      "a record in another account's repository",
      { activity: { uri: `at://${OTHER_ACCOUNT}/org.hypercerts.claim.activity/${RKEY}` } },
      new RegExp(
        `input\\.activity\\.uri is in the repository of ${OTHER_ACCOUNT}, but this operation writes to the signed-in account.*deletes only that repository's own org\\.hypercerts\\.claim\\.activity records.*Nothing was sent\\.`,
      ),
    ],
  ])("throws TypeError for %s before sending anything", async (_, input, message) => {
    const { context, requests } = fakeRepo();

    const error = await deleteActivity(context, input as never).catch((e) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toMatch(/^deleteActivity: /);
    expect(error.message).toMatch(message);
    expect(requests).toHaveLength(0);
  });

  it("reports InvalidSwap as WriteRejectedError and a 5xx as WriteOutcomeUnknownError", async () => {
    const stale = fakeRepo({
      deleteRecord: () => json(400, { error: "InvalidSwap", message: "cid mismatch" }),
    });
    const rejected = await deleteActivity(stale.context, {
      activity: { uri: activityUri, cid: CID },
    }).catch((e) => e);
    expect(rejected).toBeInstanceOf(WriteRejectedError);
    expect(rejected).toMatchObject({ status: 400, code: "InvalidSwap" });

    const broken = fakeRepo({ deleteRecord: () => json(500, {}) });
    const unknown = await deleteActivity(broken.context, {
      activity: { uri: activityUri },
    }).catch((e) => e);
    expect(unknown).toBeInstanceOf(WriteOutcomeUnknownError);
    expect(unknown.attempted).toEqual([]);
    expect(unknown.message).toContain(activityUri);
  });

  it("shows deleteBadgeAward's tailored hint when given a definition URI", async () => {
    const { context, requests } = fakeRepo();
    const defUri = `at://${DID}/app.certified.badge.definition/${RKEY}`;

    const error = await deleteBadgeAward(context, { award: { uri: defUri } }).catch((e) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toContain("not its badge definition or subject");
    expect(requests).toHaveLength(0);
  });

  it.each([
    ["deleteBadgeDefinition", deleteBadgeDefinition, "definition", "use deleteBadgeAward"],
    ["deleteBadgeResponse", deleteBadgeResponse, "response", "not the award it answers"],
  ])("shows %s's tailored hint when given an award URI", async (_, del, field, hint) => {
    const { context, requests } = fakeRepo();
    const awardUri = `at://${DID}/app.certified.badge.award/${RKEY}`;

    const error = await del(context, { [field]: { uri: awardUri } } as never).catch((e) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toContain(hint);
    expect(requests).toHaveLength(0);
  });

  it("surfaces a CGS 403 as WriteRejectedError without a read-back, propagates ServiceAuthError, and rejects unauthenticated clients", async () => {
    const orgUri = `at://${ORG}/org.hypercerts.claim.activity/${RKEY}`;
    const existing = fakeCgs({
      member: true,
      records: { [orgUri]: { $type: "org.hypercerts.claim.activity", title: "A" } },
    });
    const forbidden = await deleteActivity(
      existing.context,
      { activity: { uri: orgUri } },
      { repo: ORG as DidString },
    ).catch((e) => e);
    expect(forbidden).toBeInstanceOf(WriteRejectedError);
    expect(forbidden).toMatchObject({ status: 403 });
    expect(existing.calls.filter((call) => call.startsWith("org"))).toEqual([]);

    const badAuth = fakeCgs({
      refuseServiceAuth: () => json(400, { error: "InvalidRequest", message: "no scope" }),
    });
    const authErr = await deleteActivity(
      badAuth.context,
      { activity: { uri: orgUri } },
      { repo: ORG as DidString },
    ).catch((e) => e);
    expect(authErr).toBeInstanceOf(ServiceAuthError);
    expect(authErr.lxm).toBe("app.certified.group.repo.deleteRecord");

    const unauthenticated = createSDKContext({
      client: new Client({ service: "https://pds.example.test" }),
    });
    await expect(
      deleteActivity(unauthenticated, { activity: { uri: activityUri } }),
    ).rejects.toThrow(/authenticated/);
  });
});
