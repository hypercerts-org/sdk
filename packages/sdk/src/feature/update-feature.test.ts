import { type LexMap, lexParse } from "@atproto/lex";
import { describe, expect, it } from "vitest";
import { CID, DID } from "../test-utils/fake-pds.js";
import { fakeRepo, HEAD, methods, refTo, writeOf } from "../test-utils/fake-repo.js";
import { cidOf, inlineSignature, location } from "../test-utils/records.js";
import { updateFeature } from "./index.js";

const FEATURE = "org.hypercerts.entity.feature";
const LOCATION = "app.certified.location";
const VOCAB = "org.hypercerts.vocab.tag";
const uri = `at://${DID}/${FEATURE}/3k2a4b5c6d7e8`;
const siteTag = `at://${DID}/${VOCAB}/zone-role.site`;
const wetlandTag = `at://${DID}/${VOCAB}/land-cover.wetland`;
const coarseLocation = `at://${DID}/${LOCATION}/3k2a4b5c6d7e9`;
const rightsUri = `at://${DID}/org.hypercerts.claim.rights/3k2a4b5c6d7f1`;

const stored: LexMap = {
  $type: FEATURE,
  type: "zone",
  title: "Phobjikha restoration zone",
  description: { $type: "org.hypercerts.defs#descriptionString", value: "The valley floor." },
  langs: ["en"],
  locations: [{ uri: coarseLocation, cid: CID }],
  tags: [{ uri: siteTag, cid: CID }],
  sameAs: ["https://example.org/parcel/42"],
  signatures: [inlineSignature],
  extraField: "preserved",
  createdAt: "2026-06-16T00:00:00.000Z",
};

describe("updateFeature", () => {
  it("replaces the given fields with putRecord + swapRecord and keeps the rest", async () => {
    const { context, requests, puts } = fakeRepo({ records: { [uri]: stored } });
    const storedCid = await cidOf(stored);

    const result = await updateFeature(context, {
      feature: { uri, cid: storedCid },
      title: "Phobjikha restoration zone (north)",
      type: null,
      description: "The northern valley floor.",
      sameAs: [],
    });

    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord", "com.atproto.repo.putRecord"]);
    expect(puts[0]?.swapRecord).toBe(storedCid);
    const { type: _type, ...kept } = stored;
    expect(puts[0]?.value).toEqual(
      lexParse(
        JSON.stringify({
          ...kept,
          title: "Phobjikha restoration zone (north)",
          description: {
            $type: "org.hypercerts.defs#descriptionString",
            value: "The northern valley floor.",
          },
          sameAs: [],
        }),
      ),
    );
    expect(result).toEqual({ uri, cid: puts[0]?.cid });
  });

  it("stores a description that is { uri } as a typed strong reference, and clears lists with null", async () => {
    const { context, puts } = fakeRepo({
      records: { [uri]: stored },
      existing: { [rightsUri]: CID },
    });

    const result = await updateFeature(context, {
      feature: { uri },
      description: { uri: rightsUri },
      locations: null,
      tags: [],
    });

    expect(puts[0]?.value.description).toEqual({
      $type: "com.atproto.repo.strongRef",
      uri: rightsUri,
      cid: CID,
    });
    expect("locations" in (puts[0]?.value ?? {})).toBe(false);
    expect(puts[0]?.value.tags).toEqual([]);
    expect(result.description).toEqual({ uri: rightsUri, cid: CID, created: false });
  });

  it("replaces the lists in order, pinning existing records and creating new ones in one atomic write", async () => {
    const { context, requests, creates, updates, swapCommits } = fakeRepo({
      records: { [uri]: stored },
      existing: { [wetlandTag]: CID, [coarseLocation]: CID },
    });
    const newTag = { category: "zone-role", key: "buffer", name: "Buffer", status: "accepted" };

    const result = await updateFeature(context, {
      feature: { uri },
      locations: [location("Site"), { uri: coarseLocation }],
      tags: [{ uri: wetlandTag }, newTag],
    });

    expect(methods(requests)).toEqual([
      "com.atproto.repo.getRecord", // the Feature
      "com.atproto.repo.getRecord", // the existing location
      "com.atproto.repo.getRecord", // the existing tag
      "com.atproto.repo.getRecord", // the new tag's key
      "com.atproto.sync.getLatestCommit",
      "com.atproto.repo.getRecord", // read again before writing
      "com.atproto.repo.applyWrites",
    ]);
    expect(swapCommits).toEqual([HEAD]);
    const newLocation = refTo(writeOf(creates[0] ?? [], LOCATION));
    const createdTag = refTo(writeOf(creates[0] ?? [], VOCAB));
    expect(updates[0]?.[0]?.value).toMatchObject({
      locations: [newLocation, { uri: coarseLocation, cid: CID }],
      tags: [{ uri: wetlandTag, cid: CID }, createdTag],
      title: stored.title,
    });
    expect(result.locations).toEqual([
      { ...newLocation, created: true },
      { uri: coarseLocation, cid: CID, created: false },
    ]);
    expect(result.tags).toEqual([
      { uri: wetlandTag, cid: CID, created: false },
      { ...createdTag, created: true },
    ]);
  });

  it("refuses null for the required title, and a work-scope tag as a tag, before any request", async () => {
    const { context, requests } = fakeRepo({ records: { [uri]: stored } });

    await expect(
      updateFeature(context, { feature: { uri }, title: null as never }),
    ).rejects.toThrow(
      "updateFeature: input.title cannot be null: it is required on the record. Omit it to keep the current value.",
    );
    await expect(
      updateFeature(context, {
        feature: { uri },
        tags: [{ uri: `at://${DID}/org.hypercerts.workscope.tag/3k2a4b5c6d7e8` }],
      }),
    ).rejects.toThrow(/input\.tags\[0\].*org\.hypercerts\.vocab\.tag/);

    expect(requests).toHaveLength(0);
  });
});
