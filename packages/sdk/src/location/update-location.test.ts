import { type LexMap, lexParse } from "@atproto/lex";
import { describe, expect, it } from "vitest";
import { DID } from "../test-utils/fake-pds.js";
import { fakeRepo, methods } from "../test-utils/fake-repo.js";
import { cidOf, inlineSignature } from "../test-utils/records.js";
import { type UpdateLocationInput, updateLocation } from "./index.js";

const LOCATION = "app.certified.location";
const uri = `at://${DID}/${LOCATION}/3k2a4b5c6d7e8`;
const CRS84 = "http://www.opengis.net/def/crs/OGC/1.3/CRS84";

const stored: LexMap = {
  $type: LOCATION,
  lpVersion: "1.0",
  srs: CRS84,
  locationType: "coordinate-decimal",
  location: { $type: `${LOCATION}#string`, string: "90.17,27.47" },
  name: "Phobjikha valley",
  description: "Wetland restoration site.",
  signatures: [inlineSignature],
  extraField: "preserved",
  createdAt: "2026-06-16T00:00:00.000Z",
};

const point = '{"type":"Point","coordinates":[90.17,27.47]}';

describe("updateLocation", () => {
  it("replaces the given fields with putRecord + swapRecord and keeps the rest", async () => {
    const { context, requests, puts } = fakeRepo({ records: { [uri]: stored } });
    const storedCid = await cidOf(stored);

    const result = await updateLocation(context, {
      location: { uri, cid: storedCid },
      lpVersion: "1.1",
      locationType: "geojson-point",
      data: { string: point },
      name: "Phobjikha valley (north)",
      description: null,
    });

    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord", "com.atproto.repo.putRecord"]);
    expect(puts[0]?.swapRecord).toBe(storedCid);
    const { description: _cleared, ...kept } = stored;
    expect(puts[0]?.value).toEqual(
      lexParse(
        JSON.stringify({
          ...kept,
          lpVersion: "1.1",
          locationType: "geojson-point",
          location: { $type: `${LOCATION}#string`, string: point },
          name: "Phobjikha valley (north)",
        }),
      ),
    );
    expect(result).toEqual({ uri, cid: puts[0]?.cid });
  });

  it("stores a URL as the data, without fetching it", async () => {
    const { context, puts } = fakeRepo({ records: { [uri]: stored } });

    await updateLocation(context, {
      location: { uri },
      locationType: "geojson",
      data: { uri: "https://example.org/valley.geojson" },
    });

    expect(puts[0]?.value.location).toEqual({
      $type: "org.hypercerts.defs#uri",
      uri: "https://example.org/valley.geojson",
    });
  });

  it("uploads a file as the data after the first read, and reads again before writing", async () => {
    const { context, requests, puts } = fakeRepo({ records: { [uri]: stored } });
    const file = new Blob([point], { type: "application/geo+json" });

    await updateLocation(context, { location: { uri }, data: { blob: file } });

    expect(methods(requests)).toEqual([
      "com.atproto.repo.getRecord",
      "com.atproto.repo.uploadBlob",
      "com.atproto.repo.getRecord",
      "com.atproto.repo.putRecord",
    ]);
    expect(puts[0]?.value.location).toMatchObject({
      $type: "org.hypercerts.defs#smallBlob",
      blob: { mimeType: "application/geo+json", size: point.length },
    });
  });

  it("refuses a file over the limit before any request", async () => {
    const { context, requests } = fakeRepo({ records: { [uri]: stored } });
    const huge = new Blob([new Uint8Array(11_000_000)], { type: "application/geo+json" });

    await expect(
      updateLocation(context, { location: { uri }, data: { blob: huge } }),
    ).rejects.toThrow(/updateLocation: input\.data\.blob cannot be stored as a blob/);

    expect(requests).toHaveLength(0);
  });

  it.each<[string, UpdateLocationInput, RegExp]>([
    [
      "a country-code type over stored data that is not a country code",
      { location: { uri }, locationType: "country-code" },
      /input\.locationType is "country-code", but the location's stored data must be \{ string \} with an uppercase ISO 3166-1 alpha-2 code.*Pass input\.data together with it/,
    ],
    [
      "a lowercase country code",
      { location: { uri }, locationType: "country-code", data: { string: "bt" } },
      /input\.data must be \{ string \} with an uppercase ISO 3166-1 alpha-2 code/,
    ],
    [
      "a country-code type with a URL as the data",
      { location: { uri }, locationType: "country-code", data: { uri: "https://example.org/bt" } },
      /input\.data must be \{ string \} with an uppercase ISO 3166-1 alpha-2 code/,
    ],
    [
      "a geojson-point with a latitude out of range",
      {
        location: { uri },
        locationType: "geojson-point",
        data: { string: '{"type":"Point","coordinates":[27.47,95]}' },
      },
      /input\.data must be a GeoJSON Point with \[longitude, latitude\]/,
    ],
  ])("refuses %s, as createLocation does, and writes nothing", async (_, input, message) => {
    const { context, puts } = fakeRepo({ records: { [uri]: stored } });

    await expect(updateLocation(context, input)).rejects.toThrow(message);

    expect(puts).toHaveLength(0);
  });

  it("refuses a type the new file does not fit before uploading it", async () => {
    const { context, requests } = fakeRepo({ records: { [uri]: stored } });
    const file = new Blob(["BT"], { type: "text/plain" });

    await expect(
      updateLocation(context, {
        location: { uri },
        locationType: "country-code",
        data: { blob: file },
      }),
    ).rejects.toThrow(/input\.data must be \{ string \} with an uppercase ISO 3166-1 alpha-2/);

    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord"]);
  });

  it("checks the type and data only when the call changes them", async () => {
    const odd: LexMap = {
      ...stored,
      locationType: "country-code",
      location: { $type: `${LOCATION}#string`, string: "bt" },
    };
    const { context, puts } = fakeRepo({ records: { [uri]: odd } });

    await updateLocation(context, { location: { uri }, name: "Bhutan" });

    expect(puts[0]?.value).toMatchObject({ name: "Bhutan", location: { string: "bt" } });
  });

  it.each([
    ["location data in `location`", { location: { string: "90.17,27.47" } }],
    ["a URL in `location`", { location: { uri: "https://example.org/valley.geojson" } }],
  ])("says to use `data` when given %s, before any request", async (_, input) => {
    const { context, requests } = fakeRepo({ records: { [uri]: stored } });

    await expect(updateLocation(context, input as never)).rejects.toThrow(
      /input\.location is the location record to update, \{ uri, cid\? \}, but it holds location data\. Keep the record's AT URI in input\.location and pass the new data as input\.data/,
    );

    expect(requests).toHaveLength(0);
  });

  it("refuses null for the required data, before any request", async () => {
    const { context, requests } = fakeRepo({ records: { [uri]: stored } });

    await expect(
      updateLocation(context, { location: { uri }, data: null as never }),
    ).rejects.toThrow(
      "updateLocation: input.data cannot be null: it is required on the record. Omit it to keep the current value.",
    );

    expect(requests).toHaveLength(0);
  });
});
