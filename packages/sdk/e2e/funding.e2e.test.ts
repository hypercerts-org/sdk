import * as certifiedDefs from "@hypercerts-org/lexicon/app/certified/defs";
import * as receipt from "@hypercerts-org/lexicon/org/hypercerts/funding/receipt";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createActivity } from "../src/activity/index.js";
import {
  createFundingReceipt,
  deleteFundingReceipt,
  updateFundingReceipt,
  WriteRejectedError,
} from "../src/funding/index.js";
import { readE2eEnv } from "./env.js";
import { unique } from "./fixtures.js";
import { addMember, registerGroup } from "./group.js";
import { redirectPlcDirectory } from "./plc.js";
import {
  collections,
  deleteStored,
  expectMissing,
  expectReferencesResolve,
  expectStored,
  type Ref,
} from "./records.js";
import { type Account, loginAs } from "./session.js";

const TEXT_TYPE = `${receipt.main.$type}#text`;

// `user` writes the receipts. `other` owns the Activity the receipts fund, so the `for` strong
// reference crosses accounts and must be read from the owner's PDS.
let user: Account;
let other: Account;
let target: Ref;

beforeAll(async () => {
  [user, other] = await Promise.all([loginAs("user1"), loginAs("user2")]);
  expect(other.did, "SDK_E2E_USER2 must be a different account than SDK_E2E_USER1").not.toBe(
    user.did,
  );
  const activity = await createActivity(other.context, {
    title: unique("E2E funded activity"),
    shortDescription: "Planting native trees",
  });
  target = { uri: activity.uri, cid: activity.cid };
});

beforeEach(() => redirectPlcDirectory(readE2eEnv().plcUrl));
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  vi.unstubAllGlobals();
  await deleteStored(other.client, target.uri);
});

describe("createFundingReceipt", () => {
  it("stores a donation with gross and net amounts, parties and a pinned for reference", async () => {
    const notes = unique("Monthly gift");
    const result = await createFundingReceipt(user.context, {
      from: { text: unique("Donor") },
      to: { did: other.did },
      via: { text: unique("Platform") },
      type: "donation",
      amount: "100.00",
      currency: "EUR",
      netAmount: "96.50",
      netCurrency: "USDC",
      paymentRail: "card",
      paymentNetwork: "stripe",
      transactionId: unique("pi", "-"),
      for: { uri: target.uri },
      notes,
      occurredAt: "2026-06-12T09:30:00.000Z",
    });

    const stored = await expectStored(user.client, result);
    await expectReferencesResolve(user.client, stored);
    expect(stored).toMatchObject({
      $type: collections.fundingReceipt,
      from: { $type: TEXT_TYPE },
      to: { $type: certifiedDefs.did.$type, did: other.did },
      via: { $type: TEXT_TYPE },
      type: "donation",
      amount: "100.00",
      currency: "EUR",
      netAmount: "96.50",
      netCurrency: "USDC",
      paymentRail: "card",
      paymentNetwork: "stripe",
      for: target,
      notes,
      occurredAt: "2026-06-12T09:30:00.000Z",
    });
    expect(result.for).toEqual({ ...target, created: false });
  });

  it("stores an anonymous match, then adds the final net amount after payout", async () => {
    const created = await createFundingReceipt(user.context, {
      to: { text: unique("Community fund") },
      type: "match",
      amount: "500",
      currency: "USD",
    });
    const before = await expectStored(user.client, created);
    expect("from" in before).toBe(false);

    const updated = await updateFundingReceipt(user.context, {
      receipt: { uri: created.uri, cid: created.cid },
      netAmount: "482.50",
      netCurrency: "USDC",
    });

    expect(updated.uri).toBe(created.uri);
    expect(updated.cid).not.toBe(created.cid);
    const after = await expectStored(user.client, updated);
    expect(after).toMatchObject({
      to: before.to,
      type: "match",
      amount: "500",
      currency: "USD",
      netAmount: "482.50",
      netCurrency: "USDC",
      createdAt: before.createdAt,
    });
    expect("from" in after).toBe(false);

    const stale = await updateFundingReceipt(user.context, {
      receipt: { uri: created.uri, cid: created.cid },
      notes: "Should fail",
    }).catch((error: unknown) => error);
    expect(stale).toBeInstanceOf(WriteRejectedError);
    expect((stale as WriteRejectedError).code).toBe("InvalidSwap");
  });
});

describe("deleteFundingReceipt", () => {
  it("deletes the receipt and treats an already-deleted receipt as gone", async () => {
    const created = await createFundingReceipt(user.context, {
      to: { did: user.did },
      notes: unique("Temporary receipt"),
    });

    await deleteFundingReceipt(user.context, {
      receipt: { uri: created.uri, cid: created.cid },
    });

    await expectMissing(user.client, created.uri);
    await expect(
      deleteFundingReceipt(user.context, { receipt: { uri: created.uri } }),
    ).resolves.toBeUndefined();
  });
});

describe("funding receipts in an organization repository", () => {
  it("creates, updates and deletes through CGS", async () => {
    const groupDid = await registerGroup(user, unique("sdk-e2e-funding", "-"));
    await addMember(user, groupDid, other, "member");

    const created = await createFundingReceipt(
      user.context,
      {
        from: { did: other.did },
        to: { did: groupDid },
        type: "grant",
        amount: "1000",
        currency: "USD",
        for: { uri: target.uri },
      },
      { repo: groupDid },
    );

    expect(created.uri).toMatch(new RegExp(`^at://${groupDid}/${collections.fundingReceipt}/`));
    const before = await expectStored(user.client, created);
    await expectReferencesResolve(user.client, before);
    expect(before).toMatchObject({
      from: { $type: certifiedDefs.did.$type, did: other.did },
      to: { $type: certifiedDefs.did.$type, did: groupDid },
      type: "grant",
      amount: "1000",
      currency: "USD",
      for: target,
    });

    const updated = await updateFundingReceipt(
      user.context,
      {
        receipt: { uri: created.uri, cid: created.cid },
        netAmount: "990",
        netCurrency: "USDC",
      },
      { repo: groupDid },
    );
    expect(updated.uri).toBe(created.uri);
    expect(await expectStored(user.client, updated)).toMatchObject({
      netAmount: "990",
      netCurrency: "USDC",
      for: target,
    });

    await deleteFundingReceipt(
      user.context,
      { receipt: { uri: created.uri, cid: updated.cid } },
      { repo: groupDid },
    );
    await expectMissing(user.client, created.uri);
    await expect(
      deleteFundingReceipt(user.context, { receipt: { uri: created.uri } }, { repo: groupDid }),
    ).resolves.toBeUndefined();
  });
});
