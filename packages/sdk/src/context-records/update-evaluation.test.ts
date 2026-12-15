import { type LexMap, lexParse } from "@atproto/lex";
import { describe, expect, it } from "vitest";
import { CID } from "../test-utils/fake-pds.js";
import { fakeRepo, methods } from "../test-utils/fake-repo.js";
import { cidOf, inlineSignature, uriOf } from "../test-utils/records.js";
import { updateEvaluation } from "./index.js";

const EVALUATION = "org.hypercerts.context.evaluation";
const MEASUREMENT = "org.hypercerts.context.measurement";
const evaluationUri = uriOf(EVALUATION);
const subjectUri = uriOf("org.hypercerts.claim.activity", "3jzfcijpj2z2a");
const measurementUri = uriOf(MEASUREMENT);
const locationUri = uriOf("app.certified.location");

const OLDER_CID = "bafkreigzfgfbbunqonmdpxcl3bo2yza3b46o6j5epzovhjkpf47vwl6p7i";
const BLOB_CID = "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
const OTHER_BLOB_CID = "bafkreie7fzwthi3rp3ucmnj2ibf2iymndlxlnb4226jwxtuo2x2gqfesju";

const storedBlob: LexMap = {
  $type: "org.hypercerts.defs#smallBlob",
  blob: { $type: "blob", ref: { $link: BLOB_CID }, mimeType: "application/pdf", size: 1234 },
};

const baseEvaluation: LexMap = {
  $type: EVALUATION,
  subject: { uri: subjectUri, cid: CID },
  evaluators: [{ did: "did:plc:abc123" }],
  summary: "The restoration meets its stated targets.",
  content: [storedBlob, { $type: "org.hypercerts.defs#uri", uri: "https://example.org/report" }],
  measurements: [{ uri: measurementUri, cid: OLDER_CID }],
  score: { min: "0", max: "5", value: "4.2" },
  location: { uri: locationUri, cid: CID },
  signatures: [inlineSignature],
  extraField: "preserved",
  createdAt: "2026-07-01T00:00:00.000Z",
};

const GET = "com.atproto.repo.getRecord";
const PUT = "com.atproto.repo.putRecord";
const UPLOAD = "com.atproto.repo.uploadBlob";

describe("updateEvaluation", () => {
  it("updates fields with one putRecord + swapRecord and keeps subject, createdAt and unknown fields", async () => {
    const { context, requests, puts } = fakeRepo({ records: { [evaluationUri]: baseEvaluation } });
    const storedCid = await cidOf(baseEvaluation);

    const result = await updateEvaluation(context, {
      evaluation: { uri: evaluationUri, cid: storedCid },
      summary: "Exceeds its targets.",
      evaluators: [{ did: "did:plc:abc123" }, { did: "did:plc:def456" }],
      score: { min: "0", max: "10", value: "9.5" },
    });

    expect(methods(requests)).toEqual([GET, PUT]);
    expect(puts[0]?.swapRecord).toBe(storedCid);
    expect(puts[0]?.value).toEqual(
      lexParse(
        JSON.stringify({
          ...baseEvaluation,
          summary: "Exceeds its targets.",
          evaluators: [{ did: "did:plc:abc123" }, { did: "did:plc:def456" }],
          score: { min: "0", max: "10", value: "9.5" },
        }),
      ),
    );
    expect(result).toEqual({ uri: evaluationUri, cid: puts[0]?.cid });
  });

  it("removes the optional fields that are set to null and keeps the subject", async () => {
    const { context, puts } = fakeRepo({ records: { [evaluationUri]: baseEvaluation } });

    await updateEvaluation(context, {
      evaluation: { uri: evaluationUri },
      content: null,
      measurements: null,
      score: null,
      location: null,
    });

    const { subject, evaluators, summary, extraField, createdAt } = baseEvaluation;
    expect(puts[0]?.value).toEqual(
      lexParse(
        JSON.stringify({
          $type: EVALUATION,
          subject,
          evaluators,
          summary,
          signatures: [inlineSignature],
          extraField,
          createdAt,
        }),
      ),
    );
  });

  it("pins a { uri } location as a strong reference at its current CID", async () => {
    const { context, requests, puts } = fakeRepo({
      records: { [evaluationUri]: baseEvaluation },
      existing: { [locationUri]: OLDER_CID },
    });

    const result = await updateEvaluation(context, {
      evaluation: { uri: evaluationUri },
      location: { uri: locationUri },
    });

    // The stored location pinned CID; the PDS now holds OLDER_CID, which is what the update pins.
    expect(methods(requests)).toEqual([GET, GET, GET, PUT]);
    expect(puts[0]?.value.location).toEqual({ uri: locationUri, cid: OLDER_CID });
    expect(result.location).toEqual({ uri: locationUri, cid: OLDER_CID, created: false });
  });

  it("replaces measurements with a new one and a listed one, pinned again at its current CID", async () => {
    const { context, creates, updates, swapCommits } = fakeRepo({
      records: { [evaluationUri]: baseEvaluation },
      existing: { [measurementUri]: CID },
    });

    const result = await updateEvaluation(context, {
      evaluation: { uri: evaluationUri },
      measurements: [
        { metric: "Trees planted", unit: "trees", value: "500" },
        { uri: measurementUri },
      ],
    });

    expect(swapCommits).toHaveLength(1);
    expect(creates[0]?.map((write) => write.collection)).toEqual([MEASUREMENT]);
    const created = creates[0]?.[0];
    const newRef = {
      uri: `at://${uriOf(MEASUREMENT).split("/")[2]}/${MEASUREMENT}/${created?.rkey}`,
      cid: created?.cid,
    };
    expect(result.measurements).toEqual([
      { ...newRef, created: true },
      { uri: measurementUri, cid: CID, created: false },
    ]);
    expect(updates[0]?.[0]?.value.measurements).toEqual([
      newRef,
      { uri: measurementUri, cid: CID },
    ]);
  });

  it("keeps a stored file by { blobCid }, uploads a new one and keeps the order", async () => {
    const { context, requests, puts } = fakeRepo({ records: { [evaluationUri]: baseEvaluation } });
    const newPdf = new Blob([new Uint8Array([9, 8, 7])], { type: "application/pdf" });

    await updateEvaluation(context, {
      evaluation: { uri: evaluationUri },
      content: ["https://example.org/first", newPdf, { blobCid: BLOB_CID }],
    });

    expect(methods(requests)).toEqual([GET, UPLOAD, GET, PUT]);
    const content = puts[0]?.value.content as LexMap[];
    expect(content[0]).toEqual({
      $type: "org.hypercerts.defs#uri",
      uri: "https://example.org/first",
    });
    expect(content[1]?.$type).toBe("org.hypercerts.defs#smallBlob");
    expect(content[2]).toEqual(lexParse(JSON.stringify(storedBlob)));
  });

  it("names the Evaluation when a { blobCid } is not stored in it, before uploading anything", async () => {
    const { context, requests } = fakeRepo({ records: { [evaluationUri]: baseEvaluation } });
    const newPdf = new Blob([new Uint8Array([9, 8, 7])], { type: "application/pdf" });

    await expect(
      updateEvaluation(context, {
        evaluation: { uri: evaluationUri },
        content: [{ blobCid: OTHER_BLOB_CID }, newPdf],
      }),
    ).rejects.toThrow(/is not present in the stored Evaluation's content/);
    expect(methods(requests)).toEqual([GET]);
  });

  it.each([
    ["a subject, which cannot be changed", { subject: { uri: subjectUri } }],
    ["a null summary", { summary: null }],
    ["null evaluators", { evaluators: null }],
    ["a score outside its scale", { score: { min: "0", max: "5", value: "7" } }],
    ["no field to update", {}],
  ])("throws TypeError for %s before any request", async (_, change) => {
    const { context, requests } = fakeRepo({ records: { [evaluationUri]: baseEvaluation } });

    await expect(
      updateEvaluation(context, { evaluation: { uri: evaluationUri }, ...change } as never),
    ).rejects.toThrow(TypeError);
    expect(requests).toHaveLength(0);
  });
});
