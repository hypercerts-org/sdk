import * as defs from "@hypercerts-org/lexicon/app/certified/defs";
import * as strongRef from "@hypercerts-org/lexicon/com/atproto/repo/strongRef";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createActivity } from "../src/activity/index.js";
import {
  awardBadge,
  awardBadges,
  createBadgeDefinition,
  deleteBadgeDefinition,
  deleteBadgeResponse,
  respondToBadgeAward,
  updateBadgeDefinition,
} from "../src/badge/index.js";
import { readE2eEnv } from "./env.js";
import { PNG, png, unique } from "./fixtures.js";
import { redirectPlcDirectory } from "./plc.js";
import {
  blobIn,
  collections,
  deleteStored,
  expectBlobServed,
  expectMissing,
  expectReferencesResolve,
  expectStored,
  type Ref,
  snapshotCounts,
} from "./records.js";
import { type Account, loginAs } from "./session.js";

// `user` defines and awards badges. `other` is the recipient: only it can respond to an award, and
// its Activity is a record `user` can award a badge to.
let user: Account;
let other: Account;
let otherActivity: Ref;

beforeAll(async () => {
  redirectPlcDirectory(readE2eEnv().plcUrl);
  [user, other] = await Promise.all([loginAs("user1"), loginAs("user2")]);
  expect(other.did, "SDK_E2E_USER2 must be a different account than SDK_E2E_USER1").not.toBe(
    user.did,
  );
  const activity = await createActivity(other.context, {
    title: unique("E2E badge subject"),
    shortDescription: "Planting native trees",
  });
  otherActivity = { uri: activity.uri, cid: activity.cid };
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await deleteStored(other.client, otherActivity.uri);
});

// A second valid 1x1 PNG, a red pixel, so a replaced icon has different bytes than `png()`.
const RED_PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
    "base64",
  ),
);

const newDefinition = (extra: Record<string, unknown> = {}) => ({
  title: unique("Verified steward"),
  badgeType: "verification",
  ...extra,
});

it("awards an existing definition to an account and a record in order", async () => {
  const definition = await createBadgeDefinition(user.context, newDefinition());
  const subjects = [{ did: other.did }, { uri: otherActivity.uri }];
  const result = await awardBadges(user.context, { definition: { uri: definition.uri }, subjects });
  expect(result.definition).toMatchObject({
    uri: definition.uri,
    cid: definition.cid,
    created: false,
  });
  expect(result.awards.map((a) => a.subject)).toEqual(subjects);
  const values = await Promise.all(result.awards.map((a) => expectStored(user.client, a)));
  expect(values).toMatchObject([
    { subject: { did: other.did }, badge: definition },
    { subject: otherActivity, badge: definition },
  ]);
});

describe("createBadgeDefinition", () => {
  it("stores the definition with its issuers as DID objects and the icon the PDS serves", async () => {
    const input = newDefinition({
      description: "Checked on site.",
      icon: png(),
      allowedIssuers: [user.did, other.did],
    });

    const result = await createBadgeDefinition(user.context, input);

    expect(result.uri.startsWith(`at://${user.did}/${collections.badgeDefinition}/`)).toBe(true);
    const stored = await expectStored(user.client, result);
    expect(stored).toMatchObject({
      title: input.title,
      badgeType: "verification",
      description: "Checked on site.",
      allowedIssuers: [
        { $type: defs.did.$type, did: user.did },
        { $type: defs.did.$type, did: other.did },
      ],
    });
    await expectBlobServed(user.client, user.did, blobIn(stored, "icon"), PNG);
  });

  it("writes nothing when the icon is not an allowed image type", async () => {
    const before = await snapshotCounts(user.client);

    const error = await createBadgeDefinition(
      user.context,
      newDefinition({ icon: new Blob(["GIF89a"], { type: "image/gif" }) }),
    ).catch((e) => e);

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(/cannot be used as a badge icon/);
    expect(await snapshotCounts(user.client)).toEqual(before);
  });
});

describe("awardBadge", () => {
  it("creates a new definition and an award to an account in one commit, the award pinning the definition's CID", async () => {
    const before = await snapshotCounts(user.client);

    const result = await awardBadge(user.context, {
      definition: newDefinition(),
      subject: { did: other.did },
      note: "Completed the stewardship course.",
    });

    expect(result.definition.created).toBe(true);
    const award = await expectStored(user.client, { uri: result.uri, cid: result.cid });
    expect(award).toMatchObject({
      subject: { $type: defs.did.$type, did: other.did },
      note: "Completed the stewardship course.",
    });
    expect(await expectReferencesResolve(user.client, award)).toEqual([
      { uri: result.definition.uri, cid: result.definition.cid },
    ]);
    await expectStored(user.client, result.definition);
    expect(await snapshotCounts(user.client)).toEqual({
      ...before,
      badgeDefinition: before.badgeDefinition + 1,
      badgeAward: before.badgeAward + 1,
    });
  });

  it("reuses an existing definition and awards another account's record with a strong reference", async () => {
    const definition = await createBadgeDefinition(user.context, newDefinition());
    const before = await snapshotCounts(user.client);

    const result = await awardBadge(user.context, {
      definition: { uri: definition.uri },
      subject: { uri: otherActivity.uri },
    });

    expect(result.definition).toEqual({ uri: definition.uri, cid: definition.cid, created: false });
    const award = await expectStored(user.client, { uri: result.uri, cid: result.cid });
    expect(award.subject).toEqual({ $type: strongRef.main.$type, ...otherActivity });
    expect(
      (await expectReferencesResolve(user.client, award)).map((ref) => ref.uri).sort(),
    ).toEqual([definition.uri, otherActivity.uri].sort());
    expect(await snapshotCounts(user.client)).toEqual({
      ...before,
      badgeAward: before.badgeAward + 1,
    });
  });

  it("writes nothing when the signed-in account is not among the definition's allowed issuers", async () => {
    const definition = await createBadgeDefinition(
      user.context,
      newDefinition({ allowedIssuers: [other.did] }),
    );
    const before = await snapshotCounts(user.client);

    const error = await awardBadge(user.context, {
      definition: { uri: definition.uri },
      subject: { did: other.did },
    }).catch((e) => e);

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(new RegExp(`lets only ${other.did} award it`));
    expect(await snapshotCounts(user.client)).toEqual(before);
  });
});

describe("respondToBadgeAward", () => {
  const awardTo = (account: Account) =>
    awardBadge(user.context, { definition: newDefinition(), subject: { did: account.did } });

  const awardRef = async (account: Account) => {
    const { uri, cid } = await awardTo(account);
    return { uri, cid };
  };

  it("lets the recipient accept an award, the response pinning the award's CID", async () => {
    const award = await awardRef(other);

    const response = await respondToBadgeAward(other.context, {
      award: { uri: award.uri },
      response: "accepted",
      weight: "2.5",
    });

    expect(response.uri.startsWith(`at://${other.did}/${collections.badgeResponse}/`)).toBe(true);
    const stored = await expectStored(other.client, response);
    expect(stored).toMatchObject({ response: "accepted", weight: "2.5", badgeAward: award });
    // The award lives in `user`'s repo, so this also reads another account's record.
    expect(await expectReferencesResolve(user.client, stored)).toEqual([award]);
  });

  it("writes nothing when the issuer responds to an award made for someone else", async () => {
    const award = await awardRef(other);
    const before = await snapshotCounts(user.client);

    const error = await respondToBadgeAward(user.context, {
      award: { uri: award.uri },
      response: "accepted",
    }).catch((e) => e);

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toMatch(/only the recipient can respond to a badge award/);
    expect(await snapshotCounts(user.client)).toEqual(before);
  });
});

describe("updateBadgeDefinition", () => {
  it("replaces the fields it is given, keeps the rest and issues a new CID under the same URI", async () => {
    const created = await createBadgeDefinition(
      user.context,
      newDefinition({ description: "Checked on site.", icon: png(), allowedIssuers: [user.did] }),
    );
    const before = await expectStored(user.client, created);
    const newIcon = new Blob([RED_PNG], { type: "image/png" });

    const updated = await updateBadgeDefinition(user.context, {
      definition: created,
      title: unique("Verified land steward"),
      allowedIssuers: [other.did],
      icon: newIcon,
    });

    expect(updated.uri).toBe(created.uri);
    expect(updated.cid).not.toBe(created.cid);
    const stored = await expectStored(user.client, updated);
    expect(stored).toMatchObject({
      badgeType: "verification",
      description: "Checked on site.",
      createdAt: before.createdAt,
      allowedIssuers: [{ $type: defs.did.$type, did: other.did }],
    });
    expect(stored.title).not.toBe(before.title);
    await expectBlobServed(user.client, user.did, blobIn(stored, "icon"), RED_PNG);
  });

  it("removes the fields set to null", async () => {
    const created = await createBadgeDefinition(
      user.context,
      newDefinition({ description: "Checked on site.", icon: png(), allowedIssuers: [user.did] }),
    );

    const updated = await updateBadgeDefinition(user.context, {
      definition: created,
      description: null,
      icon: null,
      allowedIssuers: null,
    });

    const stored = await expectStored(user.client, updated);
    expect(stored).not.toHaveProperty("description");
    expect(stored).not.toHaveProperty("icon");
    expect(stored).not.toHaveProperty("allowedIssuers");
  });

  it("leaves an existing award pinned to the old version and applies the new issuers to later awards", async () => {
    const created = await createBadgeDefinition(user.context, newDefinition());
    const award = await awardBadge(user.context, {
      definition: { uri: created.uri },
      subject: { did: other.did },
    });

    const updated = await updateBadgeDefinition(user.context, {
      definition: created,
      allowedIssuers: [other.did],
    });

    const storedAward = await expectStored(user.client, { uri: award.uri, cid: award.cid });
    expect(storedAward.badge).toEqual(created);
    expect(updated.cid).not.toBe(created.cid);
    const error = await awardBadge(user.context, {
      definition: { uri: created.uri },
      subject: { did: other.did },
    }).catch((e) => e);
    expect(error.message).toMatch(new RegExp(`lets only ${other.did} award it`));
  });

  it("refuses a stale cid with InvalidSwap and leaves the definition unchanged", async () => {
    const created = await createBadgeDefinition(user.context, newDefinition());
    const updated = await updateBadgeDefinition(user.context, {
      definition: created,
      title: unique("Second title"),
    });

    await expect(
      updateBadgeDefinition(user.context, { definition: created, title: unique("Third title") }),
    ).rejects.toMatchObject({ name: "WriteRejectedError", code: "InvalidSwap" });

    await expectStored(user.client, updated);
  });
});

describe("deleteBadgeDefinition", () => {
  it("removes the definition, leaves an award that pins it in place and stops new awards", async () => {
    const created = await createBadgeDefinition(user.context, newDefinition());
    const award = await awardBadge(user.context, {
      definition: { uri: created.uri },
      subject: { did: other.did },
    });

    await deleteBadgeDefinition(user.context, { definition: created });

    await expectMissing(user.client, created.uri);
    const storedAward = await expectStored(user.client, { uri: award.uri, cid: award.cid });
    expect(storedAward.badge).toEqual(created);
    await expect(
      awardBadge(user.context, { definition: { uri: created.uri }, subject: { did: other.did } }),
    ).rejects.toMatchObject({ name: "RecordResolutionError", reason: "not_found" });
    await deleteStored(user.client, award.uri);
  });
});

describe("deleteBadgeResponse", () => {
  it("lets the recipient remove a response, which leaves the award and allows a new response", async () => {
    const award = await awardBadge(user.context, {
      definition: newDefinition(),
      subject: { did: other.did },
    });
    const accepted = await respondToBadgeAward(other.context, {
      award: { uri: award.uri },
      response: "accepted",
    });

    await deleteBadgeResponse(other.context, { response: accepted });

    await expectMissing(other.client, accepted.uri);
    await expect(
      deleteBadgeResponse(other.context, { response: accepted }),
    ).resolves.toBeUndefined();
    await expectStored(user.client, { uri: award.uri, cid: award.cid });
    // Changing an answer is a delete followed by a new response, which has its own key.
    const rejected = await respondToBadgeAward(other.context, {
      award: { uri: award.uri },
      response: "rejected",
    });
    expect(rejected.uri).not.toBe(accepted.uri);
    await expectStored(other.client, rejected);
    await deleteStored(other.client, rejected.uri);
  });
});
