import { type LexMap, lexParse } from "@atproto/lex";
import { describe, expect, it } from "vitest";
import { WriteRejectedError } from "../errors.js";
import { fakeCgs, ORG } from "../test-utils/fake-cgs.js";
import { CID, DID } from "../test-utils/fake-pds.js";
import { fakeRepo, methods } from "../test-utils/fake-repo.js";
import { cidOf, createdViaSignatures, inlineSignature, uriOf } from "../test-utils/records.js";
import { createdViaVerifies, signatureTypes, signing } from "../test-utils/signing.js";
import { updateFundingReceipt } from "./index.js";

const RECEIPT = "org.hypercerts.funding.receipt";
const PROJECT = "org.hypercerts.collection";
const ACTIVITY = "org.hypercerts.claim.activity";
const TEXT_TYPE = `${RECEIPT}#text`;
const DID_TYPE = "app.certified.defs#did";
const STRONG_REF = "com.atproto.repo.strongRef";
const CREATED_AT = "2026-06-16T00:00:00.000Z";
const receiptUri = uriOf(RECEIPT);
const projectUri = uriOf(PROJECT);
const donorUri = uriOf("app.certified.actor.profile", "self");
const recipientUri = uriOf(ACTIVITY);

const baseReceipt: LexMap = {
  $type: RECEIPT,
  to: { $type: DID_TYPE, did: DID },
  type: "donation",
  amount: "100.00",
  currency: "EUR",
  paymentRail: "card",
  for: { uri: projectUri, cid: CID },
  createdAt: CREATED_AT,
  signatures: [inlineSignature],
  extraField: "preserved",
};

describe("updateFundingReceipt", () => {
  it("adds the final net amount with one putRecord + swapRecord, keeping the URI and other fields", async () => {
    const { context, requests, puts } = fakeRepo({
      records: { [receiptUri]: baseReceipt },
    });
    const storedCid = await cidOf(baseReceipt);

    const result = await updateFundingReceipt(context, {
      receipt: { uri: receiptUri, cid: storedCid },
      netAmount: "94.25",
      netCurrency: "USDC",
    });

    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord", "com.atproto.repo.putRecord"]);
    expect(puts).toHaveLength(1);
    expect(puts[0]?.swapRecord).toBe(storedCid);
    expect(puts[0]?.value).toEqual(
      lexParse(
        JSON.stringify({
          ...baseReceipt,
          netAmount: "94.25",
          netCurrency: "USDC",
        }),
      ),
    );
    expect(result).toEqual({ uri: receiptUri, cid: puts[0]?.cid });
  });

  it("adds a named sender to an anonymous receipt and clears optional fields with null", async () => {
    const anonymous: LexMap = {
      $type: RECEIPT,
      to: { $type: TEXT_TYPE, value: "Community fund" },
      notes: "Anonymous gift",
      netAmount: "50",
      netCurrency: "EUR",
      createdAt: CREATED_AT,
    };
    const { context, puts } = fakeRepo({ records: { [receiptUri]: anonymous } });

    await updateFundingReceipt(context, {
      receipt: { uri: receiptUri },
      from: { text: "Ananda Foundation" },
      notes: null,
      netAmount: null,
      netCurrency: null,
    });

    const { netAmount: _a, netCurrency: _c, notes: _n, ...kept } = anonymous;
    expect(puts[0]?.value).toEqual(
      lexParse(
        JSON.stringify({
          ...kept,
          from: { $type: TEXT_TYPE, value: "Ananda Foundation" },
        }),
      ),
    );
  });

  it("pins { uri } parties as typed strong references and for as a plain strong reference", async () => {
    const { context, puts } = fakeRepo({
      records: { [receiptUri]: baseReceipt },
      existing: { [donorUri]: CID, [recipientUri]: CID, [projectUri]: CID },
    });

    const result = await updateFundingReceipt(context, {
      receipt: { uri: receiptUri },
      from: { uri: donorUri },
      to: { uri: recipientUri },
      for: { uri: projectUri },
    });

    const value = puts[0]?.value ?? {};
    expect(value.from).toEqual({ $type: STRONG_REF, uri: donorUri, cid: CID });
    expect(value.to).toEqual({ $type: STRONG_REF, uri: recipientUri, cid: CID });
    expect(value.for).toEqual({ uri: projectUri, cid: CID });
    expect(result).toEqual({
      uri: receiptUri,
      cid: puts[0]?.cid,
      from: { uri: donorUri, cid: CID, created: false },
      to: { uri: recipientUri, cid: CID, created: false },
      for: { uri: projectUri, cid: CID, created: false },
    });
  });

  it("clears an existing for and party references with null", async () => {
    const withRefs: LexMap = {
      ...baseReceipt,
      from: { $type: STRONG_REF, uri: donorUri, cid: CID },
      via: { $type: DID_TYPE, did: "did:plc:platform123" },
    };
    const { context, puts } = fakeRepo({
      records: { [receiptUri]: withRefs },
      existing: { [donorUri]: CID, [projectUri]: CID },
    });

    await updateFundingReceipt(context, {
      receipt: { uri: receiptUri },
      from: null,
      via: null,
      for: null,
    });

    const value = puts[0]?.value ?? {};
    expect("from" in value).toBe(false);
    expect("via" in value).toBe(false);
    expect("for" in value).toBe(false);
  });

  it("renews the createdVia signature when the context has a signer, keeping other entries", async () => {
    const signedBefore: LexMap = {
      ...baseReceipt,
      signatures: [...createdViaSignatures, inlineSignature],
    };
    const repo = fakeRepo({ records: { [receiptUri]: signedBefore } });
    const { context, didKey } = await signing(repo.context);

    const result = await updateFundingReceipt(context, {
      receipt: { uri: receiptUri },
      netAmount: "90",
      netCurrency: "USDC",
    });

    const [put] = repo.puts;
    const value = put?.value ?? {};
    expect(signatureTypes(value)).toEqual([
      "app.certified.signature.defs#inline",
      "app.certified.signature.defs#createdVia",
    ]);
    expect(await createdViaVerifies(value, DID, didKey)).toBe(true);
    expect(result).toEqual({ uri: receiptUri, cid: put?.cid });
  });

  it("drops the stale createdVia and keeps other signature entries without a signer", async () => {
    const signedBefore: LexMap = {
      ...baseReceipt,
      signatures: [...createdViaSignatures, inlineSignature],
    };
    const { context, puts } = fakeRepo({ records: { [receiptUri]: signedBefore } });

    await updateFundingReceipt(context, { receipt: { uri: receiptUri }, notes: "Updated" });

    expect(signatureTypes(puts[0]?.value ?? {})).toEqual(["app.certified.signature.defs#inline"]);
  });

  it.each<[string, Record<string, unknown>, RegExp]>([
    ["no field to update", {}, /must set at least one field to update/],
    ["a null to", { to: null }, /input\.to cannot be null: it is required on the record/],
    ["an unknown field", { createdAt: CREATED_AT }, /has a field the SDK does not know/],
    [
      "signatures, which are not SDK input",
      { signatures: [] },
      /has a field the SDK does not know/,
    ],
    ["a bare string party", { from: "Ananda" }, /must be \{ text: "\.\.\." \} for free text/],
    [
      "an amount as a JavaScript number",
      { amount: 100 },
      /must be a decimal number written as a string/,
    ],
    [
      "a for that is a bare string",
      { for: projectUri },
      /input\.for must be \{ uri \} of an existing record/,
    ],
  ])("throws TypeError for %s before any request", async (_, change, message) => {
    const { context, requests } = fakeRepo({ records: { [receiptUri]: baseReceipt } });

    await expect(
      updateFundingReceipt(context, { receipt: { uri: receiptUri }, ...change } as never),
    ).rejects.toThrow(message);

    expect(requests).toHaveLength(0);
  });

  it("refuses a resulting receipt with an amount but no currency, and writes nothing", async () => {
    const withoutAmount: LexMap = { $type: RECEIPT, to: baseReceipt.to, createdAt: CREATED_AT };
    const { context, puts } = fakeRepo({ records: { [receiptUri]: withoutAmount } });

    await expect(
      updateFundingReceipt(context, { receipt: { uri: receiptUri }, amount: "10" }),
    ).rejects.toThrow(/would have an amount \(10\) without a currency/);
    await expect(
      updateFundingReceipt(context, { receipt: { uri: receiptUri }, netAmount: "9" }),
    ).rejects.toThrow(/would have a netAmount \(9\) without a netCurrency/);

    const withAmount = fakeRepo({ records: { [receiptUri]: baseReceipt } });
    await expect(
      updateFundingReceipt(withAmount.context, { receipt: { uri: receiptUri }, currency: null }),
    ).rejects.toThrow(/clear amount with null/);

    expect(puts).toHaveLength(0);
    expect(withAmount.puts).toHaveLength(0);
  });

  it("throws TypeError when the receipt URI is another collection or repository", async () => {
    const { context, requests } = fakeRepo({ records: { [receiptUri]: baseReceipt } });

    await expect(
      updateFundingReceipt(context, { receipt: { uri: uriOf(ACTIVITY) }, notes: "x" }),
    ).rejects.toThrow(/must be of type org\.hypercerts\.funding\.receipt/);
    await expect(
      updateFundingReceipt(context, {
        receipt: { uri: `at://did:plc:other456/${RECEIPT}/3k2a4b5c6d7e8` },
        notes: "x",
      }),
    ).rejects.toThrow(/repository of did:plc:other456/);

    expect(requests).toHaveLength(0);
  });

  it("updates an organization's receipt through CGS with putRecord and swapRecord", async () => {
    const orgUri = `at://${ORG}/${RECEIPT}/3k2a4b5c6d7e8`;
    const cgs = fakeCgs({ records: { [orgUri]: baseReceipt } });
    const storedCid = await cidOf(baseReceipt);

    const result = await updateFundingReceipt(
      cgs.context,
      { receipt: { uri: orgUri, cid: storedCid }, netAmount: "88", netCurrency: "EUR" },
      { repo: ORG },
    );

    expect(cgs.requests.map((request) => request.method)).toEqual([
      "app.certified.group.repo.putRecord",
    ]);
    expect(cgs.of("putRecord")[0]?.body).toMatchObject({
      repo: ORG,
      swapRecord: storedCid,
    });
    expect(result.uri).toBe(orgUri);
    expect(cgs.store.get(orgUri)?.value).toMatchObject({
      netAmount: "88",
      netCurrency: "EUR",
    });
  });

  it("surfaces a CGS member's 403 clearly and leaves the receipt unchanged", async () => {
    const orgUri = `at://${ORG}/${RECEIPT}/3k2a4b5c6d7e8`;
    const cgs = fakeCgs({
      member: true,
      records: { [orgUri]: baseReceipt },
      writtenByOthers: [orgUri],
    });

    const error = await updateFundingReceipt(
      cgs.context,
      { receipt: { uri: orgUri }, notes: "Not allowed" },
      { repo: ORG },
    ).catch((e) => e);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error).toMatchObject({ status: 403 });
    expect(cgs.store.get(orgUri)?.value).toEqual(baseReceipt);
  });
});
