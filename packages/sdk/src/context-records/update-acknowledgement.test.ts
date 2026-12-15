import { type LexMap, lexParse } from "@atproto/lex";
import { describe, expect, it } from "vitest";
import { fakeCgs, ORG } from "../test-utils/fake-cgs.js";
import { CID } from "../test-utils/fake-pds.js";
import { fakeRepo, methods } from "../test-utils/fake-repo.js";
import { cidOf, inlineSignature, uriOf } from "../test-utils/records.js";
import { updateAcknowledgement } from "./index.js";

const ACKNOWLEDGEMENT = "org.hypercerts.context.acknowledgement";
const acknowledgementUri = uriOf(ACKNOWLEDGEMENT);
const subjectUri = uriOf("org.hypercerts.claim.contributorInformation");
const contextUri = uriOf("org.hypercerts.claim.activity");

const baseAcknowledgement: LexMap = {
  $type: ACKNOWLEDGEMENT,
  subject: { uri: subjectUri, cid: CID },
  context: { $type: "com.atproto.repo.strongRef", uri: contextUri, cid: CID },
  acknowledged: true,
  comment: "Happy to be listed.",
  signatures: [inlineSignature],
  extraField: "preserved",
  createdAt: "2026-07-01T00:00:00.000Z",
};

describe("updateAcknowledgement", () => {
  it("flips acknowledged with one putRecord + swapRecord and keeps subject, context and createdAt", async () => {
    const { context, requests, puts } = fakeRepo({
      records: { [acknowledgementUri]: baseAcknowledgement },
    });
    const storedCid = await cidOf(baseAcknowledgement);

    const result = await updateAcknowledgement(context, {
      acknowledgement: { uri: acknowledgementUri, cid: storedCid },
      acknowledged: false,
      comment: "No longer part of our collection.",
    });

    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord", "com.atproto.repo.putRecord"]);
    expect(puts[0]?.swapRecord).toBe(storedCid);
    expect(puts[0]?.value).toEqual(
      lexParse(
        JSON.stringify({
          ...baseAcknowledgement,
          acknowledged: false,
          comment: "No longer part of our collection.",
        }),
      ),
    );
    expect(result).toEqual({ uri: acknowledgementUri, cid: puts[0]?.cid });
  });

  it("removes the comment when it is set to null", async () => {
    const { context, puts } = fakeRepo({ records: { [acknowledgementUri]: baseAcknowledgement } });

    await updateAcknowledgement(context, {
      acknowledgement: { uri: acknowledgementUri },
      comment: null,
    });

    const { comment: _comment, ...withoutComment } = baseAcknowledgement;
    expect(puts[0]?.value).toEqual(lexParse(JSON.stringify(withoutComment)));
  });

  it.each([
    ["a subject, which cannot be changed", { subject: { uri: subjectUri } }],
    ["a context, which cannot be changed", { context: contextUri }],
    ["a null acknowledged", { acknowledged: null }],
    ["no field to update", {}],
  ])("throws TypeError for %s before any request", async (_, change) => {
    const { context, requests } = fakeRepo({
      records: { [acknowledgementUri]: baseAcknowledgement },
    });

    await expect(
      updateAcknowledgement(context, {
        acknowledgement: { uri: acknowledgementUri },
        ...change,
      } as never),
    ).rejects.toThrow(TypeError);
    expect(requests).toHaveLength(0);
  });

  it("updates an organization's acknowledgement through CGS", async () => {
    const orgUri = `at://${ORG}/${ACKNOWLEDGEMENT}/3k2a4b5c6d7e8`;
    const { context, requests } = fakeCgs({ records: { [orgUri]: baseAcknowledgement } });

    const result = await updateAcknowledgement(
      context,
      { acknowledgement: { uri: orgUri }, acknowledged: false },
      { repo: ORG },
    );

    expect(requests.map((request) => request.method)).toEqual([
      "app.certified.group.repo.putRecord",
    ]);
    expect(result.uri).toBe(orgUri);
  });
});
