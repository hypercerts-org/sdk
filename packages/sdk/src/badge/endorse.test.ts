import { describe, expect, it } from "vitest";
import { CID, DID, fakePds, json } from "../test-utils/fake-pds.js";
import { fakeRepo, HEAD, methods } from "../test-utils/fake-repo.js";
import {
  endorse,
  PermissionError,
  RecordResolutionError,
  WriteOutcomeUnknownError,
} from "./index.js";

const definition = "app.certified.badge.definition";
const legacy = {
  $type: definition,
  title: " Endorsement ",
  badgeType: "endorsement",
  createdAt: "2025-01-01T00:00:00.000Z",
};
const uri = `at://${DID}/${definition}/3k2a4b5c6d7ef`;
const subject = { did: "did:plc:other" };
const subjects = [subject, { did: DID }];
const pageEntry = { uri, cid: CID, value: legacy };

function listing(page: (index: number) => Response) {
  let pages = 0;
  return fakePds(({ path }) => {
    if (path.includes("getLatestCommit")) return json(200, { cid: HEAD, rev: "3k2a4b5c6d7ef" });
    if (path.includes("listRecords")) return page(pages++);
    if (path.includes("applyWrites")) return json(200, {});
    throw new Error("Unexpected request");
  });
}

describe("endorse", () => {
  it("uses the oldest eligible match across pages and breaks ties by URI", async () => {
    const pds = listing((index) =>
      index === 0
        ? json(200, {
            cursor: "more",
            records: [
              {
                ...pageEntry,
                uri: `${uri}2`,
                value: { ...legacy, createdAt: "2026-01-01T00:00:00.000Z" },
              },
              {
                ...pageEntry,
                uri: `${uri}3`,
                value: { ...legacy, createdAt: "2024-01-01T00:00:00.000Z", allowedIssuers: [] },
              },
              { ...pageEntry, uri: `${uri}4` },
            ],
          })
        : json(200, { records: [pageEntry] }),
    );
    const result = await endorse(pds.context, { subjects });
    expect(result.definition).toEqual({ uri, cid: CID, created: false });
    expect(result.awards).toHaveLength(2);
    expect(methods(pds.requests)).toEqual([
      "com.atproto.sync.getLatestCommit",
      "com.atproto.repo.listRecords",
      "com.atproto.repo.listRecords",
      "com.atproto.repo.applyWrites",
    ]);
    const body = JSON.parse(new TextDecoder().decode(pds.requests.at(-1)?.body));
    expect(body.swapCommit).toBe(HEAD);
    expect(body.writes).toMatchObject(
      subjects.map((subject) => ({ value: { subject, badge: { uri, cid: CID } } })),
    );
  });
  it("creates a valid TID definition and awards together after a complete miss", async () => {
    const pds = listing(() =>
      json(200, { records: [{ ...pageEntry, value: { ...legacy, badgeType: "verification" } }] }),
    );
    const result = await endorse(pds.context, { subjects });
    expect(result.definition.created).toBe(true);
    expect(result.definition.uri.split("/").at(-1)).toMatch(/^[234567abcdefghij][234567a-z]{12}$/);
    const body = JSON.parse(new TextDecoder().decode(pds.requests.at(-1)?.body));
    expect(body.writes).toHaveLength(3);
    expect(body.writes[0].value).toMatchObject({ title: "Endorsement", badgeType: "endorsement" });
  });
  it.each([
    { name: "repeated cursor", page: () => json(200, { cursor: "again", records: [] }) },
    { name: "incomplete scan", page: (i: number) => json(200, { cursor: String(i), records: [] }) },
    {
      name: "unavailable next page",
      page: (i: number) =>
        i === 0
          ? json(200, { cursor: "more", records: [pageEntry] })
          : json(503, { error: "Unavailable" }),
    },
    {
      name: "foreign record",
      page: () => json(200, { records: [{ ...pageEntry, uri: uri.replace(DID, subject.did) }] }),
    },
    {
      name: "invalid definition",
      page: () => json(200, { records: [{ ...pageEntry, value: {} }] }),
    },
  ])("stops without writing on $name", async ({ page }) => {
    const pds = listing(page);
    await expect(endorse(pds.context, { subjects })).rejects.toBeInstanceOf(RecordResolutionError);
    expect(methods(pds.requests)).not.toContain("com.atproto.repo.applyWrites");
    expect(pds.requests.length).toBeLessThanOrEqual(11);
  });
  it("rechecks a cached definition once without scanning", async () => {
    const repo = fakeRepo({ records: { [uri]: legacy } });
    const result = await endorse(repo.context, { subjects, definitionUri: uri });
    expect(result.definition).toMatchObject({ uri, created: false });
    expect(methods(repo.requests)).toEqual([
      "com.atproto.sync.getLatestCommit",
      "com.atproto.repo.getRecord",
      "com.atproto.repo.applyWrites",
    ]);
    expect(repo.swapCommits).toEqual([HEAD]);
  });
  it.each([
    { title: "Retired" },
    { allowedIssuers: [] },
    { allowedIssuers: [{ $type: "app.certified.defs#did", did: subject.did }] },
  ])("refuses a stale or disallowed selection", async (change) => {
    const repo = fakeRepo({ records: { [uri]: { ...legacy, ...change } } });
    await expect(endorse(repo.context, { subjects, definitionUri: uri })).rejects.toBeInstanceOf(
      PermissionError,
    );
    expect(repo.creates).toEqual([]);
  });
  it("never resolves a cached definition in a foreign repository", async () => {
    const repo = fakeRepo();
    await expect(
      endorse(repo.context, { subjects, definitionUri: uri.replace(DID, subject.did) }),
    ).rejects.toBeInstanceOf(TypeError);
    expect(methods(repo.requests)).toEqual(["com.atproto.sync.getLatestCommit"]);
  });
  it("never retries a lost reply", async () => {
    const repo = fakeRepo({
      records: { [uri]: legacy },
      applyWrites: () => json(502, { error: "Unknown" }),
    });
    await expect(endorse(repo.context, { subjects, definitionUri: uri })).rejects.toBeInstanceOf(
      WriteOutcomeUnknownError,
    );
    expect(methods(repo.requests).filter((m) => m.endsWith("applyWrites"))).toHaveLength(1);
  });
});
