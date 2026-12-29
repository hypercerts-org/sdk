import type { CidString } from "@atproto/lex";
import * as profile from "@hypercerts-org/lexicon/app/certified/actor/profile";
import * as rights from "@hypercerts-org/lexicon/org/hypercerts/claim/rights";
import { describe, expect, it } from "vitest";
import type { SDKContext } from "../context.js";
import {
  WriteOutcomeUnknownError,
  WriteRejectedError,
  WriteResultMismatchError,
} from "../errors.js";
import { CID, DID, json } from "../test-utils/fake-pds.js";
import { fakeRepo, HEAD, methods } from "../test-utils/fake-repo.js";
import { createBuildContext } from "./build-context.js";
import { prepareRecord, prepareUpdate } from "./prepare-record.js";
import { submitCreateOnly, submitDelete, submitWrites } from "./submit-writes.js";

const build = (context: SDKContext) => createBuildContext(context, "op");

async function prepared() {
  return prepareRecord(DID, rights.main, {
    rightsName: "CC BY",
    rightsType: "CC-BY",
    rightsDescription: "Share with credit",
    createdAt: "2024-01-01T00:00:00.000Z",
  });
}

// A rights record that already exists at `rkey`, with a new description.
async function updated() {
  return prepareUpdate(
    DID,
    rights.main,
    {
      rightsName: "CC BY",
      rightsType: "CC-BY",
      rightsDescription: "Share with credit and a link",
      createdAt: "2024-01-01T00:00:00.000Z",
    },
    "3k2a4b5c6d7e8",
  );
}

describe("submitWrites", () => {
  it("treats an HTTP 4xx as a definite rejection", async () => {
    const { context } = fakeRepo({
      applyWrites: () => json(400, { error: "InvalidRequest", message: "no" }),
    });
    const record = await prepared();

    const error = await submitWrites(build(context), [record]).catch((e) => e);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error).toMatchObject({ status: 400, code: "InvalidRequest", attempted: [record.ref] });
  });

  it.each([
    ["HTTP 408", () => json(408, { error: "RequestTimeout", message: "slow" })],
    ["HTTP 500", () => json(500, { error: "InternalServerError", message: "boom" })],
    ["an unreadable 2xx body", () => new Response("not json", { status: 200 })],
    [
      "a network failure",
      () => {
        throw new TypeError("fetch failed");
      },
    ],
  ])("treats %s as an unknown outcome", async (_, applyWrites) => {
    const { context, requests } = fakeRepo({ applyWrites });
    const record = await prepared();

    const error = await submitWrites(build(context), [record]).catch((e) => e);

    expect(error).toBeInstanceOf(WriteOutcomeUnknownError);
    expect(error.attempted).toEqual([record.ref]);
    expect(error.message).toContain(record.ref.uri);
    expect(methods(requests)).toEqual(["com.atproto.repo.applyWrites"]);
  });

  it("accepts a PDS that omits the results", async () => {
    const { context } = fakeRepo({ applyWrites: () => json(200, {}) });

    await expect(submitWrites(build(context), [await prepared()])).resolves.toBeUndefined();
  });

  it("reports results that differ from the computed references", async () => {
    const record = await prepared();
    const { context } = fakeRepo({
      applyWrites: () =>
        json(200, {
          results: [
            { $type: "com.atproto.repo.applyWrites#createResult", uri: record.ref.uri, cid: CID },
          ],
        }),
    });

    const error = await submitWrites(build(context), [record]).catch((e) => e);

    expect(error).toBeInstanceOf(WriteResultMismatchError);
    expect(error.reported).toEqual([{ uri: record.ref.uri, cid: CID }]);
  });

  it("rejects a matching CID reported under another account", async () => {
    const record = await prepared();
    const { context } = fakeRepo({
      applyWrites: () =>
        json(200, {
          results: [
            {
              $type: "com.atproto.repo.applyWrites#createResult",
              uri: `at://did:plc:other/${record.collection}/${record.rkey}`,
              cid: record.ref.cid,
            },
          ],
        }),
    });

    await expect(submitWrites(build(context), [record])).rejects.toBeInstanceOf(
      WriteResultMismatchError,
    );
  });

  describe("with an update", () => {
    it("applies the update after the creates in one request, conditional on the head", async () => {
      const { context, requests, creates, updates, swapCommits } = fakeRepo();
      const [created, update] = [await prepared(), await updated()];

      await submitWrites(build(context), [created], {
        updates: [{ record: update }],
        swapCommit: HEAD,
      });

      expect(methods(requests)).toEqual(["com.atproto.repo.applyWrites"]);
      expect(creates[0]?.map((write) => write.rkey)).toEqual([created.rkey]);
      expect(updates[0]?.map((write) => [write.rkey, write.cid])).toEqual([
        [update.rkey, update.ref.cid],
      ]);
      expect(swapCommits).toEqual([HEAD]);
    });

    it("reports a CID for the updated record that differs from the computed one", async () => {
      const [created, update] = [await prepared(), await updated()];
      const { context } = fakeRepo({
        applyWrites: () =>
          json(200, {
            results: [
              { $type: "com.atproto.repo.applyWrites#createResult", ...created.ref },
              { $type: "com.atproto.repo.applyWrites#updateResult", uri: update.ref.uri, cid: CID },
            ],
          }),
      });

      const error = await submitWrites(build(context), [created], {
        updates: [{ record: update }],
      }).catch((e) => e);

      expect(error).toBeInstanceOf(WriteResultMismatchError);
      expect(error.attempted).toEqual([created.ref, update.ref]);
      expect(error.message).toMatch(/applied the writes/);
    });

    it("says the update was not changed when the PDS rejects the request", async () => {
      const { context } = fakeRepo({
        applyWrites: () => json(400, { error: "InvalidRequest", message: "no" }),
      });
      const update = await updated();

      const error = await submitWrites(build(context), [await prepared()], {
        updates: [{ record: update }],
      }).catch((e) => e);

      expect(error).toBeInstanceOf(WriteRejectedError);
      expect(error.message).toContain(
        `the new record was not created and ${update.ref.uri} was not changed`,
      );
    });

    it("explains InvalidSwap only when the request was conditional on a commit", async () => {
      const { context } = fakeRepo({
        applyWrites: () => json(400, { error: "InvalidSwap", message: "Commit was at x" }),
      });
      const options = { updates: [{ record: await updated() }] };

      const conditional = await submitWrites(build(context), [], {
        ...options,
        swapCommit: HEAD,
      }).catch((e) => e);
      const unconditional = await submitWrites(build(context), [], options).catch((e) => e);

      expect(conditional).toMatchObject({ code: "InvalidSwap" });
      expect(conditional.message).toMatch(/the repository changed since it was read/);
      expect(unconditional).toMatchObject({ code: "InvalidSwap" });
      expect(unconditional.message).toMatch(/the PDS rejected the request/);
    });
  });
});

describe("submitCreateOnly", () => {
  const prepareProfile = () =>
    prepareRecord(DID, profile.main, {
      displayName: "Alice",
      createdAt: "2024-01-01T00:00:00.000Z",
    });

  it("rejects a matching CID reported in another collection", async () => {
    const record = await prepareProfile();
    const { context } = fakeRepo({
      putRecord: () =>
        json(200, { uri: `at://${DID}/app.bsky.actor.profile/self`, cid: record.ref.cid }),
    });

    await expect(submitCreateOnly(build(context), record)).rejects.toBeInstanceOf(
      WriteResultMismatchError,
    );
  });

  it("reports a URI or CID that differs from the computed one", async () => {
    const record = await prepareProfile();
    const { context } = fakeRepo({ putRecord: () => json(200, { uri: record.ref.uri, cid: CID }) });

    const error = await submitCreateOnly(build(context), record).catch((e) => e);

    expect(error).toBeInstanceOf(WriteResultMismatchError);
    expect(error.reported).toEqual([{ uri: record.ref.uri, cid: CID }]);
  });
});

describe("submitDelete", () => {
  const ref = { uri: `at://${DID}/app.certified.feed.like/3k2a4b5c6d7e8` as const, cid: CID };

  it("treats an HTTP 4xx other than a conflict as a definite rejection, naming what was not deleted", async () => {
    const { context } = fakeRepo({
      deleteRecord: () => json(403, { error: "Forbidden", message: "no delete permission" }),
    });

    const error = await submitDelete(build(context), ref).catch((e) => e);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error).toMatchObject({ status: 403, code: "Forbidden", attempted: [ref] });
    expect(error.message).toContain(`${ref.uri} was not deleted`);
  });

  it.each([
    ["HTTP 408", () => json(408, { error: "RequestTimeout", message: "slow" })],
    [
      "a network failure",
      () => {
        throw new TypeError("fetch failed");
      },
    ],
  ])("treats %s as an unknown outcome", async (_, deleteRecord) => {
    const { context } = fakeRepo({ deleteRecord });

    const error = await submitDelete(build(context), ref).catch((e) => e);

    expect(error).toBeInstanceOf(WriteOutcomeUnknownError);
    expect(error.attempted).toEqual([ref]);
    expect(error.message).toContain(`whether ${ref.uri} was deleted`);
  });

  it("explains an InvalidSwap by the CID it was given, and says how to delete without it", async () => {
    const { context } = fakeRepo({
      deleteRecord: () => json(400, { error: "InvalidSwap", message: "Record CID did not match" }),
    });

    const error = await submitDelete(build(context), ref).catch((e) => e);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error).toMatchObject({ status: 400, code: "InvalidSwap", attempted: [ref] });
    expect(error.message).toContain(`no longer has the version (CID ${ref.cid})`);
    expect(error.message).toContain("without `cid`");
  });

  it("lists nothing as attempted, and words a rejection and an unknown outcome without a CID", async () => {
    const rejected = fakeRepo({
      deleteRecord: () => json(403, { error: "Forbidden", message: "no delete permission" }),
    });
    const unknown = fakeRepo({
      deleteRecord: () => json(500, { error: "InternalServerError", message: "boom" }),
    });

    const rejection = await submitDelete(build(rejected.context), { uri: ref.uri }).catch((e) => e);
    const outcome = await submitDelete(build(unknown.context), { uri: ref.uri }).catch((e) => e);

    expect(rejection).toBeInstanceOf(WriteRejectedError);
    expect(rejection.attempted).toEqual([]);
    expect(rejection.message).toContain(`${ref.uri} was not deleted`);
    expect(outcome).toBeInstanceOf(WriteOutcomeUnknownError);
    expect(outcome.attempted).toEqual([]);
    expect(outcome.message).toContain(`whether ${ref.uri} was deleted`);
    expect(outcome.message).toContain("calling op again is safe");
  });

  describe("with one update that has a swapRecord", () => {
    it("sends one putRecord conditional on that record's CID, and reads no head", async () => {
      const update = await updated();
      const { context, requests, puts } = fakeRepo({
        records: { [update.ref.uri]: { $type: update.collection } },
      });
      const stored = await context.client.getRecord(update.collection, update.rkey);
      const swapRecord = stored.body.cid as CidString;

      await submitWrites(build(context), [], { updates: [{ record: update, swapRecord }] });

      expect(methods(requests).filter((m) => !m.endsWith("getRecord"))).toEqual([
        "com.atproto.repo.putRecord",
      ]);
      expect(puts.map((put) => [put.rkey, put.swapRecord])).toEqual([[update.rkey, swapRecord]]);
    });

    it("says the record changed, and that other writes do not cause it, when the CID is stale", async () => {
      const update = await updated();
      const { context, puts } = fakeRepo({
        records: { [update.ref.uri]: { $type: update.collection } },
      });

      const error = await submitWrites(build(context), [], {
        updates: [{ record: update, swapRecord: CID as CidString, noun: "Collection" }],
      }).catch((e) => e);

      expect(error).toBeInstanceOf(WriteRejectedError);
      expect(error).toMatchObject({ status: 400, code: "InvalidSwap", attempted: [update.ref] });
      expect(error.message).toMatch(
        /the Collection changed since it was read.*Other writes to the account do not cause this.*Call again/,
      );
      expect(puts).toEqual([]);
    });

    it("does not advise a retry after an unknown outcome", async () => {
      const update = await updated();
      const { context } = fakeRepo({
        putRecord: () => json(500, { error: "InternalServerError" }),
      });

      const error = await submitWrites(build(context), [], {
        updates: [{ record: update, swapRecord: CID as CidString }],
      }).catch((e) => e);

      expect(error).toBeInstanceOf(WriteOutcomeUnknownError);
      expect(error.message).toMatch(/apply the change a second time/);
    });
  });
});
