import { describe, expect, it } from "vitest";
import { WriteRejectedError } from "../errors.js";
import { fakeCgs, ORG } from "../test-utils/fake-cgs.js";
import { CID, DID, json } from "../test-utils/fake-pds.js";
import { fakeRepo, methods } from "../test-utils/fake-repo.js";
import { cidOf, uriOf } from "../test-utils/records.js";
import { deleteFundingReceipt } from "./index.js";

const RECEIPT = "org.hypercerts.funding.receipt";
const receiptUri = uriOf(RECEIPT);
const otherCollectionUri = uriOf("org.hypercerts.claim.activity");

describe("deleteFundingReceipt", () => {
  it.each([
    ["with the CID guard when cid is given", { cid: CID }, CID],
    ["without a guard when cid is not given", {}, undefined],
  ])("deletes the receipt at the URI, %s", async (_, extra, swapRecord) => {
    const { context, requests } = fakeRepo({ deleteRecord: () => json(200, {}) });

    await expect(
      deleteFundingReceipt(context, { receipt: { uri: receiptUri, ...extra } }),
    ).resolves.toBeUndefined();

    expect(methods(requests)).toEqual(["com.atproto.repo.deleteRecord"]);
    const sent = JSON.parse(new TextDecoder().decode(requests[0]?.body));
    expect(sent).toEqual({ repo: DID, collection: RECEIPT, rkey: "3k2a4b5c6d7e8", swapRecord });
  });

  it("is idempotent when called again on a record that is already gone", async () => {
    const { context, requests } = fakeRepo({ deleteRecord: () => json(200, {}) });

    await deleteFundingReceipt(context, { receipt: { uri: receiptUri } });
    await deleteFundingReceipt(context, { receipt: { uri: receiptUri } });

    expect(methods(requests)).toEqual([
      "com.atproto.repo.deleteRecord",
      "com.atproto.repo.deleteRecord",
    ]);
  });

  it.each<[string, Record<string, unknown>, RegExp]>([
    [
      "the whole create result, which has extra fields",
      { receipt: { uri: receiptUri, cid: CID, for: { uri: otherCollectionUri, cid: CID } } },
      /has a field the SDK does not know/,
    ],
    ["an invalid CID", { receipt: { uri: receiptUri, cid: "not-a-cid" } }, /must be a CID string/],
    [
      "a URI from another collection",
      { receipt: { uri: otherCollectionUri } },
      /must be of type org\.hypercerts\.funding\.receipt/,
    ],
    [
      "a URI in another account's repository",
      { receipt: { uri: `at://did:plc:other456/${RECEIPT}/3k2a4b5c6d7e8` } },
      /repository of did:plc:other456/,
    ],
    ["an unknown input field", { receipt: { uri: receiptUri }, extra: true }, /Allowed fields:/],
  ])("throws TypeError for %s before sending anything", async (_, input, message) => {
    const { context, requests } = fakeRepo();

    const error = await deleteFundingReceipt(context, input as never).catch((e) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toMatch(/^deleteFundingReceipt: /);
    expect(error.message).toMatch(message);
    expect(requests).toHaveLength(0);
  });

  it("deletes an organization's receipt through CGS and is idempotent on repeat", async () => {
    const orgUri = `at://${ORG}/${RECEIPT}/3k2a4b5c6d7e8`;
    const record = {
      $type: RECEIPT,
      to: { $type: "app.certified.defs#did", did: ORG },
      createdAt: "2026-06-16T00:00:00.000Z",
    };
    const cgs = fakeCgs({ records: { [orgUri]: record } });
    const storedCid = await cidOf(record);

    await deleteFundingReceipt(
      cgs.context,
      { receipt: { uri: orgUri, cid: storedCid } },
      { repo: ORG },
    );

    expect(cgs.requests.map((request) => request.method)).toEqual([
      "app.certified.group.repo.deleteRecord",
    ]);
    expect(cgs.of("deleteRecord")[0]?.body).toEqual({
      repo: ORG,
      collection: RECEIPT,
      rkey: "3k2a4b5c6d7e8",
      swapRecord: storedCid,
    });
    expect(cgs.store.has(orgUri)).toBe(false);

    await expect(
      deleteFundingReceipt(cgs.context, { receipt: { uri: orgUri } }, { repo: ORG }),
    ).resolves.toBeUndefined();
  });

  it("surfaces a CGS member's 403 clearly and keeps the receipt", async () => {
    const orgUri = `at://${ORG}/${RECEIPT}/3k2a4b5c6d7e8`;
    const record = {
      $type: RECEIPT,
      to: { $type: "app.certified.defs#did", did: ORG },
      createdAt: "2026-06-16T00:00:00.000Z",
    };
    const cgs = fakeCgs({
      member: true,
      records: { [orgUri]: record },
      writtenByOthers: [orgUri],
    });

    const error = await deleteFundingReceipt(
      cgs.context,
      { receipt: { uri: orgUri } },
      { repo: ORG },
    ).catch((e) => e);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error).toMatchObject({ status: 403 });
    expect(cgs.store.has(orgUri)).toBe(true);
  });
});
