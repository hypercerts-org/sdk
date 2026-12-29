import type { LexMap } from "@atproto/lex";
import { expect, it } from "vitest";
import { CID, DID, fakePds, json } from "../test-utils/fake-pds.js";
import { fakeRepo, HEAD } from "../test-utils/fake-repo.js";
import { cidOf, uriOf } from "../test-utils/records.js";
import {
  addEndorsementsToCollection,
  PermissionError,
  removeAndRevokeEndorsements,
  WriteRejectedError,
} from "./index.js";

const createdAt = "2026-01-01T00:00:00.000Z";
const base = {
  $type: "org.hypercerts.collection",
  title: "People",
  type: "list:endorsements",
  createdAt,
};
const uri = uriOf(base.$type);
const subject = { did: DID };
const definition = {
  $type: "app.certified.badge.definition",
  title: "Endorsement",
  badgeType: "endorsement",
  createdAt,
};
const definitionUri = uriOf(definition.$type);
const awardUri = uriOf("app.certified.badge.award");

async function fixture(title = "Endorsement") {
  const value = { ...definition, title };
  const record = {
    $type: "app.certified.badge.award",
    badge: { uri: definitionUri, cid: await cidOf(value) },
    subject: { $type: "app.certified.defs#did", ...subject },
    createdAt,
  };
  const award = { uri: awardUri, cid: await cidOf(record) };
  const records = { [definitionUri]: value, [awardUri]: record };
  return { award, records };
}

it("reuses a verified award with no discovery, new records or index requests", async () => {
  const { records, award } = await fixture();
  const { context, requests, puts } = fakeRepo({ records: { ...records, [uri]: base } });
  const collection = { uri, cid: await cidOf(base) };
  const result = await addEndorsementsToCollection(context, {
    collection,
    items: [{ award: { uri: award.uri } }],
  });
  expect(result.awards).toEqual([{ ...award, created: false }]);
  expect(result.definition).toBeUndefined();
  expect(puts).toMatchObject([
    { swapRecord: collection.cid, swapCommit: HEAD, value: { items: [{ itemIdentifier: award }] } },
  ]);
  expect(requests.filter((r) => r.method === "POST")).toHaveLength(1);
});

it("counts the collection and a new definition against the same 200-write budget", async () => {
  const collection = { uri, cid: await cidOf(base) };
  const { context, requests } = fakePds(({ path }) => {
    if (path.includes("getLatestCommit")) return json(200, { cid: HEAD, rev: "3k2a4b5c6d7ef" });
    if (path.includes("getRecord")) return json(200, { ...collection, value: base });
    if (path.includes("listRecords")) return json(200, { records: [] });
    throw new Error("Unexpected request");
  });
  const items = Array.from({ length: 199 }, (_, i) => ({ subject: { did: `did:plc:user${i}` } }));
  await expect(addEndorsementsToCollection(context, { collection, items })).rejects.toThrow(
    /201 records/,
  );
  expect(requests.every((r) => r.method === "GET")).toBe(true);
});

it("refuses duplicate subjects across new and reused entries and duplicate award URIs", async () => {
  const { award, records } = await fixture();
  const { context, requests } = fakeRepo({ records: { ...records, [uri]: base } });
  const collection = { uri, cid: await cidOf(base) };
  for (const items of [
    [{ subject }, { award }],
    [{ award }, { award }],
    [{ subject }, { subject }],
  ])
    await expect(addEndorsementsToCollection(context, { collection, items })).rejects.toThrow(
      /duplicate/,
    );
  expect(requests.every((r) => r.method === "GET")).toBe(true);
});

it("checks type, remaining capacity, listed URIs and pinned CIDs before preparing awards", async () => {
  const { award } = await fixture();
  const item = { itemIdentifier: award };
  for (const [list, reason] of [
    [{ ...base, type: "project" }, /list:endorsements/],
    [{ ...base, items: Array(1000).fill(item) }, /1000/],
    [{ ...base, items: [item] }, /duplicate award/],
  ] satisfies [LexMap, RegExp][]) {
    const { context, requests } = fakeRepo({ records: { [uri]: list } });
    const collection = { uri, cid: await cidOf(list) };
    await expect(
      addEndorsementsToCollection(context, { collection, items: [{ award }] }),
    ).rejects.toThrow(reason);
    await expect(
      addEndorsementsToCollection(context, { collection: { uri, cid: CID }, items: [{ subject }] }),
    ).rejects.toBeInstanceOf(WriteRejectedError);
    expect(requests.every((r) => r.method === "GET")).toBe(true);
  }
});

it("never deletes foreign, repeated, unlisted, stale or unrelated awards", async () => {
  const { award, records } = await fixture("Participation");
  const list = { ...base, items: [{ itemIdentifier: award }] };
  const collection = { uri, cid: await cidOf(list) };
  const { context, requests } = fakeRepo({ records: { ...records, [uri]: list } });
  for (const awards of [
    [award, award],
    [{ ...award, uri: award.uri.replace(DID, "did:plc:other") }],
    [{ ...award, uri: `${award.uri}2` }],
    [{ ...award, cid: CID }],
  ]) {
    await expect(
      removeAndRevokeEndorsements(context, { collection, awards }),
    ).rejects.toBeInstanceOf(TypeError);
  }
  await expect(
    removeAndRevokeEndorsements(context, { collection, awards: [award] }),
  ).rejects.toBeInstanceOf(PermissionError);
  const changed = fakeRepo({
    records: { ...records, [uri]: list, [awardUri]: { ...records[awardUri], note: "changed" } },
  });
  await expect(
    removeAndRevokeEndorsements(changed.context, { collection, awards: [award] }),
  ).rejects.toBeInstanceOf(WriteRejectedError);
  expect([...requests, ...changed.requests].every((r) => r.method === "GET")).toBe(true);
});

it("deletes a repeated award once and preserves the weights and order of all other entries", async () => {
  const { award, records } = await fixture();
  const item = { itemIdentifier: award };
  const a = {
    itemIdentifier: { uri: uriOf("app.certified.actor.profile", "self"), cid: CID },
    itemWeight: "2",
  };
  const b = { itemIdentifier: { uri: definitionUri, cid: CID }, itemWeight: "0.5" };
  const list = { ...base, items: [a, item, b, item] };
  const collection = { uri, cid: await cidOf(list) };
  const { context, requests } = fakeRepo({
    records: { ...records, [uri]: list },
    applyWrites: () => json(200, {}),
  });
  const result = await removeAndRevokeEndorsements(context, { collection, awards: [award] });
  expect(result).toMatchObject({ removed: 2, revoked: [award] });
  const body = JSON.parse(new TextDecoder().decode(requests.at(-1)?.body));
  expect(body).toMatchObject({
    swapCommit: HEAD,
    writes: [
      { value: { items: [a, b] } },
      {
        $type: "com.atproto.repo.applyWrites#delete",
        collection: "app.certified.badge.award",
        rkey: award.uri.split("/").at(-1),
      },
    ],
  });
});
