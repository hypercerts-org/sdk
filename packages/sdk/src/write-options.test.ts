import { type LexMap, lexParse } from "@atproto/lex";
import { cidForLex } from "@atproto/lex-cbor";
import { describe, expect, it } from "vitest";
import { createRights, deleteActivity } from "./activity/index.js";
import { addActivityToCollection, updateCollection } from "./collection/index.js";
import { WriteRejectedError } from "./errors.js";
import { createOrganization } from "./organization/index.js";
import { CID, DID, json } from "./test-utils/fake-pds.js";
import { fakeRepo, HEAD, methods, OTHER_HEAD } from "./test-utils/fake-repo.js";

// `swapCommit` on the account's own repository. Through CGS: org-writes.test.ts.
const HEAD_REQUEST = "com.atproto.sync.getLatestCommit";
const COLLECTION = "org.hypercerts.collection";
const collectionUri = `at://${DID}/${COLLECTION}/3k2a4b5c6d7e8`;
const stored: LexMap = {
  $type: COLLECTION,
  title: "Bhutan portfolio",
  createdAt: "2024-01-01T00:00:00.000Z",
};
const cidOf = async (record: LexMap) =>
  (await cidForLex(lexParse(JSON.stringify(record)))).toString();

describe("WriteOptions.swapCommit on the account's own repository", () => {
  const add = {
    collection: { uri: collectionUri },
    activity: { title: "T", shortDescription: "s" },
  };

  it("replaces the head the SDK reads: it reads none and sends the caller's commit", async () => {
    const { context, requests, swapCommits } = fakeRepo({ records: { [collectionUri]: stored } });

    await addActivityToCollection(context, add, { swapCommit: HEAD });

    expect(methods(requests)).not.toContain(HEAD_REQUEST);
    expect(swapCommits).toEqual([HEAD]);
  });

  it("fails with InvalidSwap and a message naming swapCommit when the repository has moved on", async () => {
    const { context, state, creates } = fakeRepo({ records: { [collectionUri]: stored } });
    state.head = OTHER_HEAD;

    const error = await addActivityToCollection(context, add, { swapCommit: HEAD }).catch((e) => e);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error).toMatchObject({ status: 400, code: "InvalidSwap" });
    expect(error.message).toContain("`swapCommit`");
    expect(error.message).toContain("com.atproto.sync.getLatestCommit");
    expect(creates).toEqual([]);
  });

  it("is sent with swapRecord on the putRecord of a single update, and either failing is InvalidSwap", async () => {
    const storedCid = await cidOf(stored);
    const input = { collection: { uri: collectionUri, cid: storedCid }, title: "Renamed" };
    const ok = fakeRepo({ records: { [collectionUri]: stored } });
    const moved = fakeRepo({ records: { [collectionUri]: stored } });
    moved.state.head = OTHER_HEAD;

    await updateCollection(ok.context, input, { swapCommit: HEAD });
    const error = await updateCollection(moved.context, input, { swapCommit: HEAD }).catch(
      (e) => e,
    );

    expect(ok.puts.map(({ swapRecord, swapCommit }) => ({ swapRecord, swapCommit }))).toEqual([
      { swapRecord: storedCid, swapCommit: HEAD },
    ]);
    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error.code).toBe("InvalidSwap");
    expect(error.message).toContain("`swapCommit`");
    expect(error.message).toContain("no longer has the version that was read");
    expect(moved.puts).toEqual([]);
  });

  it("createOrganization reads no head either and sends the caller's", async () => {
    const { context, requests, swapCommits } = fakeRepo({
      existing: { [`at://${DID}/app.certified.actor.profile/self`]: CID },
    });

    await createOrganization(
      context,
      { organization: { legalName: "Acme" } },
      { swapCommit: HEAD },
    );

    expect(methods(requests)).not.toContain(HEAD_REQUEST);
    expect(swapCommits).toEqual([HEAD]);
  });

  it("is sent with the applyWrites of a create and with deleteRecord", async () => {
    const sent: unknown[] = [];
    const { context, swapCommits } = fakeRepo({
      deleteRecord: (request) => {
        sent.push(JSON.parse(new TextDecoder().decode(request.body)));
        return json(200, {});
      },
    });
    const uri = `at://${DID}/org.hypercerts.claim.activity/3k2a4b5c6d7e8`;

    await createRights(
      context,
      { rightsName: "CC BY", rightsType: "CC-BY", rightsDescription: "Share with credit" },
      { swapCommit: HEAD },
    );
    await deleteActivity(context, { activity: { uri } }, { swapCommit: HEAD });

    expect(swapCommits).toEqual([HEAD]);
    expect(sent).toEqual([
      {
        repo: DID,
        collection: "org.hypercerts.claim.activity",
        rkey: "3k2a4b5c6d7e8",
        swapCommit: HEAD,
      },
    ]);
  });

  it("reports a stale commit on a delete as InvalidSwap that names swapCommit", async () => {
    const { context } = fakeRepo({
      deleteRecord: () => json(400, { error: "InvalidSwap", message: "Commit was at x" }),
    });
    const uri = `at://${DID}/org.hypercerts.claim.activity/3k2a4b5c6d7e8`;

    const error = await deleteActivity(context, { activity: { uri } }, { swapCommit: HEAD }).catch(
      (e) => e,
    );

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error.code).toBe("InvalidSwap");
    expect(error.message).toContain("`swapCommit`");
  });

  it("rejects a value that is not a CID before sending anything", async () => {
    const { context, requests } = fakeRepo();

    const error = await createRights(
      context,
      { rightsName: "CC BY", rightsType: "CC-BY", rightsDescription: "Share with credit" },
      { swapCommit: "not-a-cid" as never },
    ).catch((e) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toMatch(/^createRights: `swapCommit` must be the CID/);
    expect(requests).toEqual([]);
  });
});
