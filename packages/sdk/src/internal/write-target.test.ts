import type { RecordKeyString } from "@atproto/lex";
import * as rights from "@hypercerts-org/lexicon/org/hypercerts/claim/rights";
import { describe, expect, it } from "vitest";
import { RecordAlreadyExistsError, RecordResolutionError, WriteRejectedError } from "../errors.js";
import { CID, DID, fakePds, json } from "../test-utils/fake-pds.js";
import { fakeRepo, HEAD, OTHER_HEAD } from "../test-utils/fake-repo.js";
import { prepareRecord } from "./prepare-record.js";
import { pdsTarget } from "./write-target.js";

const rightsRecord = () =>
  prepareRecord(DID, rights.main, {
    rightsName: "CC BY",
    rightsType: "CC-BY",
    rightsDescription: "Share with credit",
    createdAt: "2024-01-01T00:00:00.000Z",
  });

describe("pdsTarget", () => {
  it("rejects a create-only plan that is not exactly one create", async () => {
    const { context } = fakeRepo({});
    const record = await rightsRecord();

    const error = await pdsTarget(context, DID, "op")
      .submit({ creates: [record, record], updates: [], createOnly: true })
      .catch((e) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toContain("exactly one create");
  });

  describe("a create-only plan with a swapCommit the caller passed", () => {
    const plan = async () => ({
      creates: [await rightsRecord()],
      updates: [],
      createOnly: true,
      swapCommit: HEAD,
      swapCommitFromCaller: true,
    });

    it("sends it with swapRecord: null, so only a free key and a current commit write", async () => {
      const { context, puts } = fakeRepo();

      await pdsTarget(context, DID, "op").submit(await plan());

      expect(puts.map(({ swapRecord, swapCommit }) => ({ swapRecord, swapCommit }))).toEqual([
        { swapRecord: null, swapCommit: HEAD },
      ]);
    });

    it("tells a stale commit from a taken key by reading the key", async () => {
      const stale = fakeRepo();
      stale.state.head = OTHER_HEAD;
      const stalePlan = await plan();
      const taken = fakeRepo({
        existing: { [stalePlan.creates[0]?.ref.uri ?? ""]: CID },
      });
      taken.state.head = OTHER_HEAD;

      const staleError = await pdsTarget(stale.context, DID, "op")
        .submit(stalePlan)
        .catch((e) => e);
      const takenError = await pdsTarget(taken.context, DID, "op")
        .submit(stalePlan)
        .catch((e) => e);

      expect(staleError).toBeInstanceOf(WriteRejectedError);
      expect(staleError).not.toBeInstanceOf(RecordAlreadyExistsError);
      expect(staleError).toMatchObject({ code: "InvalidSwap" });
      expect(staleError.message).toContain("swapCommit");
      expect(takenError).toBeInstanceOf(RecordAlreadyExistsError);
    });
  });

  it("returns the uri and cid of an existing record", async () => {
    const rkey = "3k2a4b5c6d7e8" as RecordKeyString;
    const uri = `at://${DID}/${rights.$nsid}/${rkey}`;
    const cid = "bafkreie7fzwthi3rp3ucmnj2ibf2iymndlxlnb4226jwxtuo2x2gqfesju";
    const { context } = fakeRepo({ existing: { [uri]: cid } });

    await expect(pdsTarget(context, DID, "op").recordExists(rights.$nsid, rkey)).resolves.toEqual({
      uri,
      cid,
    });
  });

  it.each([
    ["a foreign repo", `at://did:plc:other/${rights.$nsid}/my-key`, CID],
    ["a different collection", `at://${DID}/app.bsky.feed.post/my-key`, CID],
    ["a different key", `at://${DID}/${rights.$nsid}/other`, CID],
    ["a missing CID", `at://${DID}/${rights.$nsid}/my-key`, undefined],
  ])("rejects %s when checking a record key", async (_, uri, cid) => {
    const { context } = fakePds(() => json(200, { uri, cid, value: {} }), {
      validateResponse: false,
    });
    await expect(
      pdsTarget(context, DID, "op").recordExists(rights.$nsid, "my-key"),
    ).rejects.toMatchObject({
      name: "RecordResolutionError",
      reason: "invalid",
      target: `at://${DID}/${rights.$nsid}/my-key`,
    });
  });

  it("names the operation and cause when the head cannot be read", async () => {
    const { context } = fakeRepo({
      getLatestCommit: () => json(500, { error: "InternalServerError", message: "down" }),
    });

    const error = await pdsTarget(context, DID, "op")
      .readHead()
      .catch((e) => e);

    expect(error).toBeInstanceOf(RecordResolutionError);
    expect(error).toMatchObject({ target: DID, reason: "unavailable" });
    expect(error.message).toMatch(/^op: cannot read the latest commit of did:plc:testowner123/);
    expect(error.message).toContain("Nothing was written.");
    expect(error.cause).toBeDefined();
  });
});
