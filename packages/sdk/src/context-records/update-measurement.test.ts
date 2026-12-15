import { type LexMap, lexParse } from "@atproto/lex";
import { describe, expect, it } from "vitest";
import { fakeCgs, ORG } from "../test-utils/fake-cgs.js";
import { CID, DID } from "../test-utils/fake-pds.js";
import { fakeRepo, HEAD, methods } from "../test-utils/fake-repo.js";
import { cidOf, inlineSignature, location, uriOf } from "../test-utils/records.js";
import { updateMeasurement } from "./index.js";

const MEASUREMENT = "org.hypercerts.context.measurement";
const measurementUri = uriOf(MEASUREMENT);
const subjectUri = uriOf("org.hypercerts.claim.activity", "3jzfcijpj2z2a");
const existingLocationUri = uriOf("app.certified.location");

const baseMeasurement: LexMap = {
  $type: MEASUREMENT,
  metric: "Forest area restored",
  unit: "hectares",
  value: "1234.56",
  subjects: [{ uri: subjectUri, cid: CID }],
  startDate: "2026-01-01T00:00:00.000Z",
  endDate: "2026-06-30T00:00:00.000Z",
  locations: [{ uri: existingLocationUri, cid: CID }],
  methodType: "remote-sensing",
  methodURI: "https://example.org/method",
  evidenceURI: ["https://example.org/data.csv"],
  measurers: [{ did: "did:plc:abc123" }],
  comment: "Season one, with @alice",
  commentFacets: [
    {
      index: { byteStart: 17, byteEnd: 23 },
      features: [{ $type: "app.bsky.richtext.facet#mention", did: DID }],
    },
  ],
  signatures: [inlineSignature],
  extraField: "preserved",
  createdAt: "2026-07-01T00:00:00.000Z",
};

const GET = "com.atproto.repo.getRecord";
const PUT = "com.atproto.repo.putRecord";

describe("updateMeasurement", () => {
  it("updates fields with one putRecord + swapRecord and keeps subjects, createdAt and unknown fields", async () => {
    const { context, requests, puts } = fakeRepo({
      records: { [measurementUri]: baseMeasurement },
    });
    const storedCid = await cidOf(baseMeasurement);

    const result = await updateMeasurement(context, {
      measurement: { uri: measurementUri, cid: storedCid },
      value: "1300.25",
      unit: "ha",
    });

    expect(methods(requests)).toEqual([GET, PUT]);
    expect(puts[0]?.swapRecord).toBe(storedCid);
    expect(puts[0]?.value).toEqual(
      lexParse(JSON.stringify({ ...baseMeasurement, value: "1300.25", unit: "ha" })),
    );
    expect(result).toEqual({ uri: measurementUri, cid: puts[0]?.cid });
  });

  it("removes the optional fields that are set to null and keeps the rest", async () => {
    const { context, puts } = fakeRepo({ records: { [measurementUri]: baseMeasurement } });

    await updateMeasurement(context, {
      measurement: { uri: measurementUri },
      startDate: null,
      endDate: null,
      locations: null,
      methodType: null,
      methodURI: null,
      evidenceURI: null,
      measurers: null,
    });

    const { metric, unit, value, subjects, comment, commentFacets, extraField, createdAt } =
      baseMeasurement;
    expect(puts[0]?.value).toEqual(
      lexParse(
        JSON.stringify({
          $type: MEASUREMENT,
          metric,
          unit,
          value,
          subjects,
          comment,
          commentFacets,
          signatures: [inlineSignature],
          extraField,
          createdAt,
        }),
      ),
    );
  });

  it.each([
    ["changed", { comment: "A new comment" }, "A new comment"],
    ["cleared", { comment: null }, undefined],
  ])("drops the stored commentFacets when the comment is %s", async (_, change, comment) => {
    const { context, puts } = fakeRepo({ records: { [measurementUri]: baseMeasurement } });

    await updateMeasurement(context, { measurement: { uri: measurementUri }, ...change });

    expect(puts[0]?.value.comment).toBe(comment);
    expect("commentFacets" in (puts[0]?.value ?? {})).toBe(false);
  });

  it("refuses a date range the call would reverse, but not one the record already has", async () => {
    const { context, puts } = fakeRepo({ records: { [measurementUri]: baseMeasurement } });

    await expect(
      updateMeasurement(context, {
        measurement: { uri: measurementUri },
        endDate: "2025-01-01T00:00:00.000Z",
      }),
    ).rejects.toThrow(/would have an endDate \(2025.*before its startDate \(2026-01-01/);
    expect(puts).toHaveLength(0);

    const reversed = fakeRepo({
      records: {
        [measurementUri]: {
          ...baseMeasurement,
          startDate: "2026-09-01T00:00:00.000Z",
          endDate: "2026-06-30T00:00:00.000Z",
        },
      },
    });
    await updateMeasurement(reversed.context, {
      measurement: { uri: measurementUri },
      unit: "ha",
    });
    expect(reversed.puts).toHaveLength(1);
  });

  it("replaces locations with an existing and a new one in one atomic write, keeping subjects", async () => {
    const otherLocationUri = uriOf("app.certified.location", "3k2a4b5c6d7ea");
    const { context, creates, updates, swapCommits } = fakeRepo({
      records: { [measurementUri]: baseMeasurement },
      existing: { [otherLocationUri]: CID },
    });

    const result = await updateMeasurement(context, {
      measurement: { uri: measurementUri },
      locations: [{ uri: otherLocationUri }, location("Wetland")],
    });

    expect(swapCommits).toEqual([HEAD]);
    expect(creates[0]?.map((write) => write.collection)).toEqual(["app.certified.location"]);
    const created = creates[0]?.[0];
    const stored = updates[0]?.[0]?.value;
    expect(result.locations).toEqual([
      { uri: otherLocationUri, cid: CID, created: false },
      {
        uri: `at://${DID}/app.certified.location/${created?.rkey}`,
        cid: created?.cid,
        created: true,
      },
    ]);
    expect(stored?.locations).toEqual(result.locations?.map(({ uri, cid }) => ({ uri, cid })));
    expect(stored?.subjects).toEqual(lexParse(JSON.stringify(baseMeasurement.subjects)));
  });

  it.each([
    ["a subject, which cannot be changed", { subjects: [{ uri: subjectUri }] }],
    ["a value that is a number", { value: 5 }],
    ["a null value", { value: null }],
    [
      "more than 100 locations",
      { locations: Array.from({ length: 101 }, () => ({ uri: existingLocationUri })) },
    ],
    ["no field to update", {}],
  ])("throws TypeError for %s before any request", async (_, change) => {
    const { context, requests } = fakeRepo({ records: { [measurementUri]: baseMeasurement } });

    await expect(
      updateMeasurement(context, { measurement: { uri: measurementUri }, ...change } as never),
    ).rejects.toThrow(TypeError);
    expect(requests).toHaveLength(0);
  });

  it("refuses the URI of another record type before any request", async () => {
    const { context, requests } = fakeRepo();

    await expect(
      updateMeasurement(context, { measurement: { uri: subjectUri }, unit: "ha" }),
    ).rejects.toThrow(/must be of type org\.hypercerts\.context\.measurement/);
    expect(requests).toHaveLength(0);
  });

  it("updates an organization's measurement through CGS with one putRecord", async () => {
    const orgUri = `at://${ORG}/${MEASUREMENT}/3k2a4b5c6d7e8`;
    const { context, requests } = fakeCgs({ records: { [orgUri]: baseMeasurement } });

    const result = await updateMeasurement(
      context,
      { measurement: { uri: orgUri, cid: await cidOf(baseMeasurement) }, unit: "ha" },
      { repo: ORG },
    );

    expect(requests.map((request) => request.method)).toEqual([
      "app.certified.group.repo.putRecord",
    ]);
    expect(result.uri).toBe(orgUri);
  });
});
