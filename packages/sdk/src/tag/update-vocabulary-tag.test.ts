import { type LexMap, lexParse } from "@atproto/lex";
import { describe, expect, it } from "vitest";
import { CID, DID } from "../test-utils/fake-pds.js";
import { fakeRepo, HEAD, methods, refTo, writeOf } from "../test-utils/fake-repo.js";
import { cidOf, inlineSignature } from "../test-utils/records.js";
import { type UpdateVocabularyTagInput, updateVocabularyTag } from "./index.js";

const VOCAB = "org.hypercerts.vocab.tag";
const WORKSCOPE = "org.hypercerts.workscope.tag";
const uri = `at://${DID}/${VOCAB}/land-cover.mangrove`;
const forestUri = `at://${DID}/${VOCAB}/land-cover.forest`;
const wetlandUri = `at://${DID}/${VOCAB}/land-cover.wetland`;

const stored: LexMap = {
  $type: VOCAB,
  key: "mangrove",
  category: "land-cover",
  name: "Mangrove",
  status: "proposed",
  description: "Tidal forest.",
  aliases: ["mangal"],
  sameAs: ["https://example.org/envo/mangrove"],
  broader: [{ uri: forestUri, cid: CID }],
  supersededBy: { uri: wetlandUri, cid: CID },
  referenceDocument: { $type: "org.hypercerts.defs#uri", uri: "https://example.org/old.pdf" },
  signatures: [inlineSignature],
  extraField: "preserved",
  createdAt: "2026-06-16T00:00:00.000Z",
};

describe("updateVocabularyTag", () => {
  it("replaces the given fields at the same record key with putRecord + swapRecord and keeps the rest", async () => {
    const { context, requests, puts } = fakeRepo({ records: { [uri]: stored } });
    const storedCid = await cidOf(stored);

    const result = await updateVocabularyTag(context, {
      tag: { uri, cid: storedCid },
      name: "Mangrove forest",
      status: "accepted",
      description: null,
      aliases: [],
      referenceDocument: "https://example.org/new.pdf",
      supersededBy: null,
    });

    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord", "com.atproto.repo.putRecord"]);
    expect(puts[0]).toMatchObject({ collection: VOCAB, rkey: "land-cover.mangrove" });
    expect(puts[0]?.swapRecord).toBe(storedCid);
    const { description: _description, supersededBy: _superseded, ...kept } = stored;
    expect(puts[0]?.value).toEqual(
      lexParse(
        JSON.stringify({
          ...kept,
          name: "Mangrove forest",
          status: "accepted",
          aliases: [],
          referenceDocument: {
            $type: "org.hypercerts.defs#uri",
            uri: "https://example.org/new.pdf",
          },
        }),
      ),
    );
    expect(result).toEqual({ uri, cid: puts[0]?.cid });
  });

  it("uploads a referenceDocument file after the first read, and clears it with null", async () => {
    const uploading = fakeRepo({ records: { [uri]: stored } });
    const file = new Blob(["definition"], { type: "application/pdf" });

    await updateVocabularyTag(uploading.context, { tag: { uri }, referenceDocument: file });

    expect(methods(uploading.requests)).toEqual([
      "com.atproto.repo.getRecord",
      "com.atproto.repo.uploadBlob",
      "com.atproto.repo.getRecord",
      "com.atproto.repo.putRecord",
    ]);
    expect(uploading.puts[0]?.value.referenceDocument).toMatchObject({
      $type: "org.hypercerts.defs#smallBlob",
      blob: { mimeType: "application/pdf", size: 10 },
    });

    const clearing = fakeRepo({ records: { [uri]: stored } });
    await updateVocabularyTag(clearing.context, { tag: { uri }, referenceDocument: null });
    expect("referenceDocument" in (clearing.puts[0]?.value ?? {})).toBe(false);
  });

  it.each([
    [
      "category",
      { category: "habitat" },
      /input\.category is not accepted: the record key is <category>\.<key>.*createVocabularyTag/,
    ],
    [
      "key",
      { key: "red-mangrove" },
      /input\.key is not accepted: the record key is <category>\.<key>.*createVocabularyTag/,
    ],
  ])(
    "refuses to change the %s, which is part of the record key, before any request",
    async (_, change, message) => {
      const { context, requests } = fakeRepo({ records: { [uri]: stored } });

      await expect(
        updateVocabularyTag(context, { tag: { uri }, ...change } as UpdateVocabularyTagInput),
      ).rejects.toThrow(message);

      expect(requests).toHaveLength(0);
    },
  );

  it("refuses null for the required name and status, before any request", async () => {
    const { context, requests } = fakeRepo({ records: { [uri]: stored } });

    await expect(
      updateVocabularyTag(context, { tag: { uri }, status: null as never }),
    ).rejects.toThrow(
      "updateVocabularyTag: input.status cannot be null: it is required on the record. Omit it to keep the current value.",
    );

    expect(requests).toHaveLength(0);
  });

  it("pins the CID of an existing broader tag and creates a new one in the same atomic write", async () => {
    const { context, requests, creates, updates, swapCommits } = fakeRepo({
      records: { [uri]: stored },
      existing: { [wetlandUri]: CID },
    });

    const result = await updateVocabularyTag(context, {
      tag: { uri },
      broader: [
        { uri: wetlandUri },
        { category: "land-cover", key: "coastal", name: "Coastal", status: "accepted" },
      ],
    });

    expect(methods(requests)).toEqual([
      "com.atproto.repo.getRecord", // the tag
      "com.atproto.repo.getRecord", // the existing broader tag
      "com.atproto.repo.getRecord", // the new tag's key
      "com.atproto.sync.getLatestCommit",
      "com.atproto.repo.getRecord", // read again before writing
      "com.atproto.repo.applyWrites",
    ]);
    expect(swapCommits).toEqual([HEAD]);
    const created = writeOf(creates[0] ?? [], VOCAB);
    expect(created.rkey).toBe("land-cover.coastal");
    expect(updates[0]?.[0]?.value.broader).toEqual([{ uri: wetlandUri, cid: CID }, refTo(created)]);
    expect(result.broader).toEqual([
      { uri: wetlandUri, cid: CID, created: false },
      { ...refTo(created), created: true },
    ]);
  });

  it.each([
    ["broader", { broader: [{ uri: forestUri }, { uri }] }, "input.broader[1]"],
    ["supersededBy", { supersededBy: { uri } }, "input.supersededBy"],
  ])("refuses a tag that points at itself in %s, before any request", async (_, change, field) => {
    const { context, requests } = fakeRepo({ records: { [uri]: stored } });

    await expect(updateVocabularyTag(context, { tag: { uri }, ...change })).rejects.toThrow(
      `updateVocabularyTag: ${field} is the vocabulary tag itself (${uri}). A vocabulary tag cannot point at itself`,
    );

    expect(requests).toHaveLength(0);
  });

  it("refuses a work-scope tag as a broader tag, naming the field", async () => {
    const { context, requests } = fakeRepo({ records: { [uri]: stored } });

    await expect(
      updateVocabularyTag(context, {
        tag: { uri },
        broader: [{ uri: `at://${DID}/${WORKSCOPE}/3k2a4b5c6d7e8` }],
      }),
    ).rejects.toThrow(/input\.broader\[0\].*org\.hypercerts\.vocab\.tag/);

    expect(requests).toHaveLength(0);
  });
});
