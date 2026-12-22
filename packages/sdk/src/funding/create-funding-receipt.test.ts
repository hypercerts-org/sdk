import { isTidString } from "@atproto/lex";
import { describe, expect, it } from "vitest";
import { ServiceAuthError } from "../errors.js";
import { fakeCgs, ORG } from "../test-utils/fake-cgs.js";
import { CID, DID, json } from "../test-utils/fake-pds.js";
import { fakeRepo, methods, refTo, writeOf } from "../test-utils/fake-repo.js";
import { uriOf } from "../test-utils/records.js";
import { createFundingReceipt, type FundingReceiptInput } from "./index.js";

const RECEIPT = "org.hypercerts.funding.receipt";
const ACTIVITY = "org.hypercerts.claim.activity";
const PROJECT = "org.hypercerts.collection";
const TEXT_TYPE = `${RECEIPT}#text`;
const DID_TYPE = "app.certified.defs#did";
const STRONG_REF = "com.atproto.repo.strongRef";

describe("createFundingReceipt", () => {
  it("creates a receipt with text and DID parties, gross and net amounts and a pinned for reference", async () => {
    const projectUri = uriOf(PROJECT);
    const { context, requests, creates } = fakeRepo({
      existing: { [projectUri]: CID },
    });

    const result = await createFundingReceipt(context, {
      from: { text: "Anonymous Ember Collective" },
      to: { did: DID },
      via: { did: "did:plc:platform123" },
      type: "donation",
      amount: "100.00",
      currency: "EUR",
      netAmount: "96.50",
      netCurrency: "USDC",
      paymentRail: "card",
      paymentNetwork: "stripe",
      transactionId: "pi_123",
      for: { uri: projectUri },
      notes: "Monthly gift",
      occurredAt: "2026-06-12T09:30:00+06:00",
      createdAt: "2026-06-13T00:00:00.000Z",
    });

    expect(methods(requests)).toEqual([
      "com.atproto.repo.getRecord",
      "com.atproto.repo.applyWrites",
    ]);
    const write = writeOf(creates[0] ?? [], RECEIPT);
    expect(isTidString(write.rkey)).toBe(true);
    expect(write.value).toEqual({
      $type: RECEIPT,
      from: { $type: TEXT_TYPE, value: "Anonymous Ember Collective" },
      to: { $type: DID_TYPE, did: DID },
      via: { $type: DID_TYPE, did: "did:plc:platform123" },
      type: "donation",
      amount: "100.00",
      currency: "EUR",
      netAmount: "96.50",
      netCurrency: "USDC",
      paymentRail: "card",
      paymentNetwork: "stripe",
      transactionId: "pi_123",
      for: { uri: projectUri, cid: CID },
      notes: "Monthly gift",
      occurredAt: "2026-06-12T09:30:00+06:00",
      createdAt: "2026-06-13T00:00:00.000Z",
    });
    expect(result).toEqual({
      ...refTo(write),
      for: { uri: projectUri, cid: CID, created: false },
    });
  });

  it("supports an anonymous donor, a free-text recipient and a match with no amounts", async () => {
    const { context, requests, creates } = fakeRepo();

    const result = await createFundingReceipt(context, {
      to: { text: "Phobjikha community fund" },
      type: "match",
      paymentRail: "bank_transfer",
    });

    expect(methods(requests)).toEqual(["com.atproto.repo.applyWrites"]);
    const write = writeOf(creates[0] ?? [], RECEIPT);
    expect(write.value).toEqual({
      $type: RECEIPT,
      to: { $type: TEXT_TYPE, value: "Phobjikha community fund" },
      type: "match",
      paymentRail: "bank_transfer",
      createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/),
    });
    expect("from" in write.value).toBe(false);
    expect(result).toEqual(refTo(write));
  });

  it("pins { uri } parties and for as strong references, with a typed $type in the parties", async () => {
    const donorUri = uriOf("app.certified.actor.profile", "self");
    const recipientUri = uriOf(ACTIVITY);
    const platformUri = uriOf("org.hypercerts.entity.feature");
    const projectUri = uriOf(PROJECT);
    const { context, requests, creates } = fakeRepo({
      existing: {
        [donorUri]: CID,
        [recipientUri]: CID,
        [platformUri]: CID,
        [projectUri]: CID,
      },
    });

    const result = await createFundingReceipt(context, {
      from: { uri: donorUri },
      to: { uri: recipientUri },
      via: { uri: platformUri },
      type: "grant",
      for: { uri: projectUri },
    });

    expect(methods(requests)).toEqual([
      "com.atproto.repo.getRecord",
      "com.atproto.repo.getRecord",
      "com.atproto.repo.getRecord",
      "com.atproto.repo.getRecord",
      "com.atproto.repo.applyWrites",
    ]);
    const value = writeOf(creates[0] ?? [], RECEIPT).value;
    expect(value.from).toEqual({ $type: STRONG_REF, uri: donorUri, cid: CID });
    expect(value.to).toEqual({ $type: STRONG_REF, uri: recipientUri, cid: CID });
    expect(value.via).toEqual({ $type: STRONG_REF, uri: platformUri, cid: CID });
    expect(value.for).toEqual({ uri: projectUri, cid: CID });
    expect(result).toEqual({
      ...refTo(writeOf(creates[0] ?? [], RECEIPT)),
      from: { uri: donorUri, cid: CID, created: false },
      to: { uri: recipientUri, cid: CID, created: false },
      via: { uri: platformUri, cid: CID, created: false },
      for: { uri: projectUri, cid: CID, created: false },
    });
  });

  it("accepts type values beyond the known set", async () => {
    const { context, creates } = fakeRepo();

    await createFundingReceipt(context, {
      to: { did: DID },
      type: "sponsorship",
    });

    expect(writeOf(creates[0] ?? [], RECEIPT).value.type).toBe("sponsorship");
  });

  it.each<[string, Record<string, unknown>, RegExp]>([
    ["a missing to", {}, /invalid input:.*to/],
    [
      "a bare string party",
      { to: DID },
      /must be \{ text: "\.\.\." \} for free text \(at most 2048 characters\), \{ did: "did:\.\.\." \} for an account DID, or \{ uri: "at:\/\/<did>\/<collection>\/<rkey>" \} of an existing record/,
    ],
    [
      "an invalid DID party",
      { to: { did: "alice.example" } },
      /must be \{ text: "\.\.\." \} for free text/,
    ],
    [
      "a text party over 2048 characters",
      { to: { text: "x".repeat(2049) } },
      /must be \{ text: "\.\.\." \} for free text/,
    ],
    [
      "a party that mixes keys",
      { to: { text: "Alice", did: DID } },
      /must be \{ text: "\.\.\." \} for free text/,
    ],
    [
      "an amount as a JavaScript number",
      { to: { did: DID }, amount: 100, currency: "USD" },
      /must be a decimal number written as a string/,
    ],
    [
      "an amount with a thousands separator",
      { to: { did: DID }, amount: "1,000", currency: "USD" },
      /must be a decimal number written as a string/,
    ],
    [
      "an amount without a currency",
      { to: { did: DID }, amount: "100" },
      /has an amount without a currency/,
    ],
    [
      "a netAmount without a netCurrency",
      { to: { did: DID }, netAmount: "90" },
      /has a netAmount without a netCurrency/,
    ],
    [
      "a for that is a bare string",
      { to: { did: DID }, for: uriOf(ACTIVITY) },
      /input\.for must be \{ uri \} of an existing record/,
    ],
    [
      "a for with a handle authority",
      {
        to: { did: DID },
        for: { uri: `at://alice.example.com/${ACTIVITY}/3k2a4b5c6d7e8` },
      },
      /must use a DID as the authority/,
    ],
    [
      "signatures, which are not SDK input",
      { to: { did: DID }, signatures: [] },
      /has a field the SDK does not know/,
    ],
    ["a misspelled field", { to: { did: DID }, network: "stripe" }, /Allowed fields:/],
    [
      "a type over 50 characters",
      { to: { did: DID }, type: "x".repeat(51) },
      /input is not a valid org\.hypercerts\.funding\.receipt record/,
    ],
    [
      "notes over 500 characters",
      { to: { did: DID }, notes: "x".repeat(501) },
      /input is not a valid org\.hypercerts\.funding\.receipt record/,
    ],
  ])("sends nothing for %s", async (_, fields, message) => {
    const { context, requests } = fakeRepo();

    await expect(
      createFundingReceipt(context, fields as unknown as FundingReceiptInput),
    ).rejects.toThrow(message);

    expect(requests).toHaveLength(0);
  });

  it("writes nothing when a { uri } party or for record cannot be read", async () => {
    const { context, requests } = fakeRepo();

    await expect(
      createFundingReceipt(context, {
        to: { did: DID },
        from: { uri: uriOf(ACTIVITY) },
        for: { uri: uriOf(PROJECT) },
      }),
    ).rejects.toThrow(/cannot resolve/);

    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord", "com.atproto.repo.getRecord"]);
    expect(
      requests.every((request) =>
        new URL(request.path, "https://pds.test").pathname.endsWith("getRecord"),
      ),
    ).toBe(true);
  });

  it("creates a receipt in an organization's repository through CGS", async () => {
    const cgs = fakeCgs();

    const result = await createFundingReceipt(
      cgs.context,
      {
        from: { did: DID },
        to: { did: ORG },
        type: "donation",
        amount: "50",
        currency: "USD",
      },
      { repo: ORG },
    );

    expect(cgs.requests.map((request) => request.method)).toEqual([
      "app.certified.group.repo.applyWrites",
    ]);
    const [request] = cgs.requests;
    expect(request?.body).toMatchObject({ repo: ORG });
    expect(result.uri).toMatch(new RegExp(`^at://${ORG}/${RECEIPT}/`));
    expect(cgs.store.get(result.uri)?.value).toMatchObject({
      $type: RECEIPT,
      type: "donation",
      amount: "50",
      currency: "USD",
    });
  });

  it("surfaces a CGS service-auth failure as ServiceAuthError naming the method", async () => {
    const cgs = fakeCgs({
      refuseServiceAuth: () => json(403, { error: "Forbidden", message: "missing rpc scope" }),
    });

    const error = await createFundingReceipt(
      cgs.context,
      { to: { did: ORG } },
      { repo: ORG },
    ).catch((e) => e);

    expect(error).toBeInstanceOf(ServiceAuthError);
    expect(error.lxm).toBe("app.certified.group.repo.applyWrites");
    expect(cgs.requests).toEqual([]);
  });
});
