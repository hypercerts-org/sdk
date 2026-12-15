import { type LexMap, lexParse } from "@atproto/lex";
import { describe, expect, it } from "vitest";
import { CID, DID } from "../test-utils/fake-pds.js";
import { fakeRepo, methods, refTo, writeOf } from "../test-utils/fake-repo.js";
import { cidOf, inlineSignature } from "../test-utils/records.js";
import { type UpdateWorkScopeTagInput, updateWorkScopeTag } from "./index.js";

const WORKSCOPE = "org.hypercerts.workscope.tag";
const uri = `at://${DID}/${WORKSCOPE}/3k2a4b5c6d7e8`;
const parentUri = `at://${DID}/${WORKSCOPE}/3k2a4b5c6d7e9`;
const newerUri = `at://${DID}/${WORKSCOPE}/3k2a4b5c6d7f1`;

const stored: LexMap = {
  $type: WORKSCOPE,
  key: "mangrove_restoration",
  name: "Mangrove restoration",
  category: "topic",
  status: "proposed",
  description: "Planting mangroves.",
  parent: { uri: parentUri, cid: CID },
  signatures: [inlineSignature],
  extraField: "preserved",
  createdAt: "2026-06-16T00:00:00.000Z",
};

describe("updateWorkScopeTag", () => {
  it("replaces the given fields with putRecord + swapRecord and keeps the key, the parent and the rest", async () => {
    const { context, requests, puts } = fakeRepo({ records: { [uri]: stored } });
    const storedCid = await cidOf(stored);

    const result = await updateWorkScopeTag(context, {
      tag: { uri, cid: storedCid },
      name: "Mangrove restoration and care",
      status: "accepted",
      category: null,
      aliases: ["mangrove care"],
    });

    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord", "com.atproto.repo.putRecord"]);
    expect(puts[0]).toMatchObject({ collection: WORKSCOPE, rkey: "3k2a4b5c6d7e8" });
    expect(puts[0]?.swapRecord).toBe(storedCid);
    const { category: _category, ...kept } = stored;
    expect(puts[0]?.value).toEqual(
      lexParse(
        JSON.stringify({
          ...kept,
          name: "Mangrove restoration and care",
          status: "accepted",
          aliases: ["mangrove care"],
        }),
      ),
    );
    expect(result).toEqual({ uri, cid: puts[0]?.cid });
  });

  it("refuses to change the key, which CEL expressions name the tag by, before any request", async () => {
    const { context, requests } = fakeRepo({ records: { [uri]: stored } });

    await expect(
      updateWorkScopeTag(context, { tag: { uri }, key: "mangroves" } as UpdateWorkScopeTagInput),
    ).rejects.toThrow(
      /input\.key is not accepted: CEL expressions name the tag by its key.*createWorkScopeTag/,
    );

    expect(requests).toHaveLength(0);
  });

  it("pins an existing superseding tag and creates a new parent in the same atomic write", async () => {
    const { context, creates, updates, swapCommits } = fakeRepo({
      records: { [uri]: stored },
      existing: { [newerUri]: CID },
    });

    const result = await updateWorkScopeTag(context, {
      tag: { uri },
      status: "deprecated",
      parent: { key: "ecosystem_restoration", name: "Ecosystem restoration" },
      supersededBy: { uri: newerUri },
    });

    const created = writeOf(creates[0] ?? [], WORKSCOPE);
    expect(swapCommits).toHaveLength(1);
    expect(updates[0]?.[0]?.value).toMatchObject({
      status: "deprecated",
      parent: refTo(created),
      supersededBy: { uri: newerUri, cid: CID },
    });
    expect(result.parent).toEqual({ ...refTo(created), created: true });
    expect(result.supersededBy).toEqual({ uri: newerUri, cid: CID, created: false });
  });

  it("refuses a tag that points at itself, or a vocabulary tag as its parent, before any request", async () => {
    const { context, requests } = fakeRepo({ records: { [uri]: stored } });

    await expect(updateWorkScopeTag(context, { tag: { uri }, parent: { uri } })).rejects.toThrow(
      `updateWorkScopeTag: input.parent is the work-scope tag itself (${uri}).`,
    );
    await expect(
      updateWorkScopeTag(context, {
        tag: { uri },
        parent: { uri: `at://${DID}/org.hypercerts.vocab.tag/zone-role.site` },
      }),
    ).rejects.toThrow(/input\.parent.*org\.hypercerts\.workscope\.tag/);

    expect(requests).toHaveLength(0);
  });
});
