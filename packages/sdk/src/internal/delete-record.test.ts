import { Client, type DidString } from "@atproto/lex";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deleteActivity } from "../activity/index.js";
import { deleteBadgeAward } from "../badge/index.js";
import { deleteCollection } from "../collection/index.js";
import { createSDKContext } from "../context.js";
import { deleteAttachment } from "../context-records/index.js";
import {
  RecordResolutionError,
  ServiceAuthError,
  WriteOutcomeUnknownError,
  WriteRejectedError,
} from "../errors.js";
import { deleteProject } from "../project/index.js";
import { fakeCgs, ORG } from "../test-utils/fake-cgs.js";
import { CID, DID, fakePds, json } from "../test-utils/fake-pds.js";
import { fakeRepo, methods } from "../test-utils/fake-repo.js";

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
    name: "deleteAttachment",
    collection: "org.hypercerts.context.attachment",
    field: "attachment",
    del: (
      context: Parameters<typeof deleteAttachment>[0],
      input: object,
      options?: { repo: DidString },
    ) => deleteAttachment(context, input as never, options),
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

  it("deletes through CGS when `{ repo }` is given, treating a 403 on an absent record as success", async () => {
    const orgUri = `at://${ORG}/${collection}/${RKEY}`;
    const cgs = fakeCgs({
      answer: () => json(403, { error: "Forbidden", message: "requires admin" }),
    });

    await expect(
      del(cgs.context, { [field]: { uri: orgUri } }, { repo: ORG as DidString }),
    ).resolves.toBeUndefined();

    expect(cgs.requests.map((r) => r.method)).toEqual(["app.certified.group.repo.deleteRecord"]);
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

  it("preserves CGS 403 when record still exists, propagates ServiceAuthError, and rejects unauthenticated clients", async () => {
    const orgUri = `at://${ORG}/org.hypercerts.claim.activity/${RKEY}`;
    const existing = fakeCgs({
      records: { [orgUri]: { $type: "org.hypercerts.claim.activity", title: "A" } },
      answer: () => json(403, { error: "Forbidden", message: "requires admin" }),
    });
    const forbidden = await deleteActivity(
      existing.context,
      { activity: { uri: orgUri } },
      { repo: ORG as DidString },
    ).catch((e) => e);
    expect(forbidden).toBeInstanceOf(WriteRejectedError);
    expect(forbidden).toMatchObject({ status: 403 });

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
