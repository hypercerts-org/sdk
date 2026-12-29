import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type DeleteRecordsInput,
  deleteRecords,
  WriteOutcomeUnknownError,
  WriteRejectedError,
  WriteResultMismatchError,
} from "../social/index.js";
import { fakeCgs, ORG } from "../test-utils/fake-cgs.js";
import { CID, DID, json } from "../test-utils/fake-pds.js";
import { fakeRepo, HEAD, methods, OTHER_HEAD } from "../test-utils/fake-repo.js";

const follow = "app.certified.graph.follow";
const award = "app.certified.badge.award";
const first = { uri: `at://${DID}/${follow}/one`, cid: CID };
const second = { uri: `at://${DID}/${award}/two`, cid: CID };
const existing = { [first.uri]: CID, [second.uri]: CID };
const targets = [
  { kind: "follow", record: first },
  { kind: "badgeAward", record: second },
] as const;
afterEach(() => {
  vi.unstubAllGlobals();
});
describe("deleteRecords", () => {
  it("checks versions under the head, collapses exact duplicates, skips absent records and sends one batch", async () => {
    const missing = `at://${DID}/${follow}/missing`;
    const repo = fakeRepo({
      existing,
      applyWrites: () =>
        json(200, {
          results: targets.map(() => ({ $type: "com.atproto.repo.applyWrites#deleteResult" })),
        }),
    });
    const result = await deleteRecords(repo.context, {
      targets: [...targets, targets[0], { kind: "follow", record: { uri: missing } }],
    });
    expect(result).toEqual({ deleted: [first, second], absent: [missing] });
    expect(methods(repo.requests)).toEqual([
      "com.atproto.sync.getLatestCommit",
      ...Array(3).fill("com.atproto.repo.getRecord"),
      "com.atproto.repo.applyWrites",
    ]);
    const deletion = "com.atproto.repo.applyWrites#delete";
    expect(JSON.parse(new TextDecoder().decode(repo.requests.at(-1)?.body))).toMatchObject({
      repo: DID,
      swapCommit: HEAD,
      writes: [
        { $type: deletion, collection: follow, rkey: "one" },
        { $type: deletion, collection: award, rkey: "two" },
      ],
    });
  });
  it("does not submit missing records", async () => {
    const repo = fakeRepo();
    expect(await deleteRecords(repo.context, { targets })).toEqual({
      deleted: [],
      absent: [first.uri, second.uri],
    });
    expect(repo.requests).toHaveLength(3);
  });
  it.each([
    { name: "empty", targets: [] },
    { name: "wrong collection", targets: [{ kind: "follow", record: second }] },
    {
      name: "mixed repositories",
      targets: [...targets, { kind: "follow", record: { uri: `at://${ORG}/${follow}/one` } }],
    },
    {
      name: "different versions",
      targets: [...targets, { kind: "follow", record: { ...first, cid: OTHER_HEAD } }],
    },
    {
      name: "missing condition",
      targets: [...targets, { kind: "follow", record: { uri: first.uri } }],
    },
    { name: "201 targets", targets: Array(201).fill(targets[0]) },
  ])("rejects $name before any request", async (input) => {
    const repo = fakeRepo();
    await expect(
      deleteRecords(repo.context, { targets: input.targets } as DeleteRecordsInput),
    ).rejects.toBeInstanceOf(TypeError);
    expect(repo.requests).toEqual([]);
  });
  it("rejects stale versions before submitting", async () => {
    const repo = fakeRepo({ existing: { ...existing, [second.uri]: OTHER_HEAD } });
    await expect(deleteRecords(repo.context, { targets })).rejects.toMatchObject({
      code: "InvalidSwap",
      attempted: [],
    });
    expect(methods(repo.requests)).not.toContain("com.atproto.repo.applyWrites");
  });
  it("rejects an intervening edit", async () => {
    const repo = fakeRepo({
      existing,
      onRequest: (method, state) => {
        if (method.endsWith("getRecord")) state.head = OTHER_HEAD;
      },
    });
    await expect(deleteRecords(repo.context, { targets })).rejects.toMatchObject({
      code: "InvalidSwap",
      attempted: [first, second],
    });
    expect(repo.swapCommits).toEqual([]);
  });
  it("does not report success for unexpected results", async () => {
    const repo = fakeRepo({ existing, applyWrites: () => json(200, { results: [] }) });
    await expect(deleteRecords(repo.context, { targets })).rejects.toBeInstanceOf(
      WriteResultMismatchError,
    );
  });
  it("reports all affected versions when a reply is lost", async () => {
    const repo = fakeRepo({
      existing,
      applyWrites: () => {
        throw new Error("offline");
      },
    });
    const error = await deleteRecords(repo.context, { targets }, { swapCommit: HEAD }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(WriteOutcomeUnknownError);
    expect(error).toMatchObject({ attempted: [first, second] });
    expect(methods(repo.requests)).toEqual([
      "com.atproto.repo.getRecord",
      "com.atproto.repo.getRecord",
      "com.atproto.repo.applyWrites",
    ]);
  });
  it.each([
    [403, WriteRejectedError],
    [502, WriteOutcomeUnknownError],
  ] as const)("sends one guarded request on CGS %i", async (status, type) => {
    const uri = `at://${ORG}/${follow}/one`;
    const cgs = fakeCgs({
      records: { [uri]: { $type: follow } },
      answer: () => json(status, { error: "Failure", message: "failed" }),
    });
    await expect(
      deleteRecords(cgs.context, { targets: [{ kind: "follow", record: { uri } }] }, { repo: ORG }),
    ).rejects.toBeInstanceOf(type);
    expect(cgs.requests).toHaveLength(1);
    expect(cgs.requests[0]?.body).toMatchObject({
      swapCommit: HEAD,
      writes: [
        { $type: "app.certified.group.repo.applyWrites#delete", collection: follow, rkey: "one" },
      ],
    });
    expect(cgs.store.has(uri)).toBe(true);
  });
});
