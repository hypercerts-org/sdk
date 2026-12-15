import { cidForRawBytes, type LexMap, lexParse } from "@atproto/lex";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeRepo, methods } from "../test-utils/fake-repo.js";
import { cidOf, inlineSignature, uriOf } from "../test-utils/records.js";
import { updateBadgeDefinition, WriteRejectedError } from "./index.js";

const DEFINITION = "app.certified.badge.definition";
const ISSUER = "did:plc:issuer111";
const OTHER = "did:plc:other222";
const OLD_ICON_CID = "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
const OTHER_CID = "bafkreigzfgfbbunqonmdpxcl3bo2yza3b46o6j5epzovhjkpf47vwl6p7i";
const definitionUri = uriOf(DEFINITION);
const target = { uri: definitionUri };
const icon = (type: string, size = 3) => new Blob([new Uint8Array(size)], { type });

const stored: LexMap = {
  $type: DEFINITION,
  title: "Verified steward",
  badgeType: "verification",
  description: "Confirmed to manage the land they report on.",
  icon: { $type: "blob", ref: { $link: OLD_ICON_CID }, mimeType: "image/png", size: 1234 },
  allowedIssuers: [{ $type: "app.certified.defs#did", did: ISSUER }],
  signatures: [inlineSignature],
  extraField: "preserved",
  createdAt: "2026-06-16T00:00:00.000Z",
};

describe("updateBadgeDefinition", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("changes the given fields with one putRecord guarded by swapRecord and keeps everything else", async () => {
    const { context, requests, puts } = fakeRepo({ records: { [definitionUri]: stored } });
    const storedCid = await cidOf(stored);

    const result = await updateBadgeDefinition(context, {
      definition: { uri: definitionUri, cid: storedCid },
      title: "Verified land steward",
      badgeType: "stewardship-circle",
    });

    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord", "com.atproto.repo.putRecord"]);
    expect(puts[0]?.swapRecord).toBe(storedCid);
    // The icon, issuers, description, createdAt, signatures and unknown fields come from the stored record.
    expect(puts[0]?.value).toEqual(
      lexParse(
        JSON.stringify({
          ...stored,
          title: "Verified land steward",
          badgeType: "stewardship-circle",
        }),
      ),
    );
    expect(result).toEqual({ uri: definitionUri, cid: puts[0]?.cid });
  });

  it("removes what null clears, stores an empty issuer list as it is and replaces issuers with DID objects", async () => {
    const cleared = fakeRepo({ records: { [definitionUri]: stored } });
    await updateBadgeDefinition(cleared.context, {
      definition: { uri: definitionUri },
      description: null,
      icon: null,
      allowedIssuers: null,
    });
    const clearedValue = cleared.puts[0]?.value ?? {};
    for (const key of ["description", "icon", "allowedIssuers"]) {
      expect(key in clearedValue).toBe(false);
    }
    expect(clearedValue.title).toBe(stored.title);

    const nobody = fakeRepo({ records: { [definitionUri]: stored } });
    await updateBadgeDefinition(nobody.context, {
      definition: { uri: definitionUri },
      allowedIssuers: [],
    });
    expect(nobody.puts[0]?.value.allowedIssuers).toEqual([]);

    const replaced = fakeRepo({ records: { [definitionUri]: stored } });
    await updateBadgeDefinition(replaced.context, {
      definition: { uri: definitionUri },
      allowedIssuers: [OTHER, ISSUER],
    });
    expect(replaced.puts[0]?.value.allowedIssuers).toEqual([
      { $type: "app.certified.defs#did", did: OTHER },
      { $type: "app.certified.defs#did", did: ISSUER },
    ]);
  });

  it("uploads a new icon between two reads and stores it in place of the old one", async () => {
    const { context, requests, puts } = fakeRepo({ records: { [definitionUri]: stored } });
    const bytes = new Uint8Array([7, 8, 9]);

    await updateBadgeDefinition(context, {
      definition: { uri: definitionUri },
      icon: new Blob([bytes], { type: "image/webp" }),
    });

    expect(methods(requests)).toEqual([
      "com.atproto.repo.getRecord",
      "com.atproto.repo.uploadBlob",
      "com.atproto.repo.getRecord",
      "com.atproto.repo.putRecord",
    ]);
    // A raw blob field, not a wrapper object around it.
    expect(puts[0]?.value.icon).toMatchObject({
      $type: "blob",
      mimeType: "image/webp",
      size: 3,
    });
    const uploaded = puts[0]?.value.icon as { ref: unknown } | undefined;
    expect(String(uploaded?.ref)).toBe((await cidForRawBytes(bytes)).toString());
  });

  it("sends nothing for an icon the lexicon would reject", async () => {
    const { context, requests } = fakeRepo({ records: { [definitionUri]: stored } });

    const error = await updateBadgeDefinition(context, {
      definition: { uri: definitionUri },
      icon: icon("image/gif"),
    }).catch((e) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toMatch(
      /^updateBadgeDefinition: input\.icon cannot be used as a badge icon/,
    );
    expect(requests).toHaveLength(0);
  });

  it.each([
    ["no field to change", { definition: target }, /must set at least one field to update/],
    [
      "an unknown field",
      { definition: target, colour: "red" },
      /has a field the SDK does not know/,
    ],
    ["a null title", { definition: target, title: null }, /input\.title cannot be null/],
    [
      "a null badge type",
      { definition: target, badgeType: null },
      /input\.badgeType cannot be null/,
    ],
    [
      "an issuer that is not a DID",
      { definition: target, allowedIssuers: ["alice.test"] },
      /allowedIssuers/,
    ],
    [
      "an icon that is a URL",
      { definition: target, icon: "https://example.org/i.png" },
      /Blob or File/,
    ],
    [
      "the URI of an award",
      { definition: { uri: uriOf("app.certified.badge.award") }, title: "x" },
      /must be of type app\.certified\.badge\.definition/,
    ],
  ])("sends nothing for %s", async (_, input, message) => {
    const { context, requests } = fakeRepo({ records: { [definitionUri]: stored } });

    const error = await updateBadgeDefinition(context, input as never).catch((e) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toMatch(/^updateBadgeDefinition: /);
    expect(error.message).toMatch(message);
    expect(requests).toHaveLength(0);
  });

  it("refuses a stale definition.cid before uploading and a change made during the upload after it", async () => {
    const storedCid = await cidOf(stored);
    const file = icon("image/png");

    const stale = fakeRepo({ records: { [definitionUri]: stored } });
    const staleError = await updateBadgeDefinition(stale.context, {
      definition: { uri: definitionUri, cid: OTHER_CID },
      icon: file,
    }).catch((e) => e);
    expect(staleError).toBeInstanceOf(WriteRejectedError);
    expect(staleError.code).toBe("InvalidSwap");
    expect(methods(stale.requests)).not.toContain("com.atproto.repo.uploadBlob");

    const records: Record<string, LexMap> = { [definitionUri]: stored };
    const race = fakeRepo({
      records,
      onRequest: (method) => {
        if (method === "com.atproto.repo.uploadBlob") {
          records[definitionUri] = { ...stored, title: "Changed" };
        }
      },
    });
    const raceError = await updateBadgeDefinition(race.context, {
      definition: { uri: definitionUri, cid: storedCid },
      icon: file,
    }).catch((e) => e);
    expect(raceError).toBeInstanceOf(WriteRejectedError);
    expect(raceError.code).toBe("InvalidSwap");
    expect(race.puts).toHaveLength(0);
  });
});
