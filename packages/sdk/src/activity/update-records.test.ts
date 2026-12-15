import { type LexMap, lexParse } from "@atproto/lex";
import { describe, expect, it } from "vitest";
import type { SDKContext } from "../context.js";
import { DID } from "../test-utils/fake-pds.js";
import { fakeRepo, methods } from "../test-utils/fake-repo.js";
import { cidOf, inlineSignature, uriOf } from "../test-utils/records.js";
import {
  type StrongRef,
  updateContribution,
  updateContributorInformation,
  updateRights,
} from "./index.js";

type Updater = (context: SDKContext, input: never) => Promise<StrongRef>;

const CONTRIBUTION = "org.hypercerts.claim.contribution";
const CONTRIBUTOR_INFORMATION = "org.hypercerts.claim.contributorInformation";
const RIGHTS = "org.hypercerts.claim.rights";

const common = {
  signatures: [inlineSignature],
  extraField: "kept",
  createdAt: "2024-01-01T00:00:00.000Z",
};

const contribution: LexMap = {
  $type: CONTRIBUTION,
  role: "Lead",
  contributionDescription: "Ran the planting days.",
  startDate: "2024-03-01T00:00:00.000Z",
  endDate: "2024-06-01T00:00:00.000Z",
  ...common,
};
const contributorInformation: LexMap = {
  $type: CONTRIBUTOR_INFORMATION,
  identifier: DID,
  displayName: "Alice",
  image: { $type: "org.hypercerts.defs#uri", uri: "https://example.com/old.png" },
  ...common,
};
const rights: LexMap = {
  $type: RIGHTS,
  rightsName: "CC BY 4.0",
  rightsType: "CC-BY",
  rightsDescription: "Share with credit.",
  attachment: { $type: "org.hypercerts.defs#uri", uri: "https://example.com/terms" },
  ...common,
};

describe.each<{
  name: string;
  update: Updater;
  field: string;
  stored: LexMap;
  patch: object;
  expected: LexMap;
}>([
  {
    name: "updateContribution",
    update: updateContribution as Updater,
    field: "contribution",
    stored: contribution,
    patch: { role: "Coordinator", contributionDescription: null },
    expected: { ...contribution, role: "Coordinator", contributionDescription: undefined },
  },
  {
    name: "updateContributorInformation",
    update: updateContributorInformation as Updater,
    field: "contributorInformation",
    stored: contributorInformation,
    patch: { displayName: "Alice Smith", identifier: null, image: "https://example.com/new.png" },
    expected: {
      ...contributorInformation,
      displayName: "Alice Smith",
      identifier: undefined,
      image: { $type: "org.hypercerts.defs#uri", uri: "https://example.com/new.png" },
    },
  },
  {
    name: "updateRights",
    update: updateRights as Updater,
    field: "rights",
    stored: rights,
    patch: { rightsType: "CC-BY-SA", attachment: null },
    expected: { ...rights, rightsType: "CC-BY-SA", attachment: undefined },
  },
])("$name", ({ update, field, stored, patch, expected }) => {
  const uri = uriOf(String(stored.$type));

  it("changes the given fields, clears the null ones and keeps the rest, with one swapRecord write", async () => {
    const { context, requests, puts } = fakeRepo({ records: { [uri]: stored } });
    const storedCid = await cidOf(stored);

    const result = await update(context, { [field]: { uri, cid: storedCid }, ...patch } as never);

    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord", "com.atproto.repo.putRecord"]);
    expect(puts[0]?.swapRecord).toBe(storedCid);
    // createdAt, signatures and the field the SDK does not know stay as stored.
    expect(puts[0]?.value).toEqual(lexParse(JSON.stringify(expected)));
    expect(result).toEqual({ uri, cid: puts[0]?.cid });
  });
});

describe("updateRights", () => {
  const uri = uriOf(RIGHTS);

  it.each(["rightsName", "rightsType", "rightsDescription"])(
    "refuses %s: null, which the record requires, before any request",
    async (field) => {
      const { context, requests } = fakeRepo({ records: { [uri]: rights } });

      await expect(
        updateRights(context, { rights: { uri }, [field]: null } as never),
      ).rejects.toThrow(
        `updateRights: input.${field} cannot be null: it is required on the record. Omit it to keep the current value.`,
      );
      expect(requests).toHaveLength(0);
    },
  );
});

describe("updateContribution dates", () => {
  const uri = uriOf(CONTRIBUTION);

  it("refuses an endDate before the stored startDate and says the stored date is the cause", async () => {
    const { context, puts } = fakeRepo({ records: { [uri]: contribution } });

    const error = await updateContribution(context, {
      contribution: { uri },
      endDate: "2024-02-01T00:00:00.000Z",
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toContain(
      `input.endDate (2024-02-01T00:00:00.000Z) is before the startDate already stored on the Contribution ${uri} (2024-03-01T00:00:00.000Z)`,
    );
    expect(puts).toHaveLength(0);
  });

  it("refuses two reversed dates before any request", async () => {
    const { context, requests } = fakeRepo({ records: { [uri]: contribution } });

    await expect(
      updateContribution(context, {
        contribution: { uri },
        startDate: "2024-08-01T00:00:00.000Z",
        endDate: "2024-07-01T00:00:00.000Z",
      }),
    ).rejects.toThrow(/^updateContribution: input\.endDate .* is before input\.startDate/);
    expect(requests).toHaveLength(0);
  });
});

describe.each([
  {
    name: "updateContributorInformation",
    update: updateContributorInformation as Updater,
    field: "contributorInformation",
    stored: contributorInformation,
    file: { name: "image", type: "image/png", wrapper: "org.hypercerts.defs#smallImage" },
  },
  {
    name: "updateRights",
    update: updateRights as Updater,
    field: "rights",
    stored: rights,
    file: { name: "attachment", type: "application/pdf", wrapper: "org.hypercerts.defs#smallBlob" },
  },
])("$name with a file", ({ update, field, stored, file }) => {
  it("uploads it after the first read, reads again, and stores it in the lexicon's wrapper", async () => {
    const uri = uriOf(String(stored.$type));
    const { context, requests, puts } = fakeRepo({ records: { [uri]: stored } });

    await update(context, {
      [field]: { uri },
      [file.name]: new Blob([new Uint8Array([1, 2, 3])], { type: file.type }),
    } as never);

    expect(methods(requests)).toEqual([
      "com.atproto.repo.getRecord",
      "com.atproto.repo.uploadBlob",
      "com.atproto.repo.getRecord",
      "com.atproto.repo.putRecord",
    ]);
    expect(puts[0]?.value[file.name]).toMatchObject({ $type: file.wrapper });
    expect(puts[0]?.value.createdAt).toBe(stored.createdAt);
  });
});
