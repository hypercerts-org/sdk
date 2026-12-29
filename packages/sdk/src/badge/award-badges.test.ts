import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeCgs, ORG, writesOf } from "../test-utils/fake-cgs.js";
import { CID, DID, json } from "../test-utils/fake-pds.js";
import { fakeRepo, methods, refTo } from "../test-utils/fake-repo.js";
import { png } from "../test-utils/records.js";
import { signing } from "../test-utils/signing.js";
import {
  awardBadges,
  PermissionError,
  RecordResolutionError,
  WriteOutcomeUnknownError,
  WriteRejectedError,
  WriteResultMismatchError,
} from "./index.js";

const definition = { title: "Field verified", badgeType: "verification" };
const uri = `at://${DID}/app.certified.badge.definition/3k2a4b5c6d7ef`;
const activity = `at://${DID}/org.hypercerts.claim.activity/3k2a4b5c6d7ef`;
const stored = {
  ...definition,
  $type: "app.certified.badge.definition",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const accounts = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ did: `did:plc:user${index}` }));
const subjects = accounts(2);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("awardBadges", () => {
  it("signs each new record once and returns each award in subject order", async () => {
    const repo = fakeRepo({ existing: { [activity]: CID } });
    const { signer, context } = await signing(repo.context);
    const sign = vi.spyOn(signer, "sign");
    const subjects = [{ uri: activity }, { did: DID }];
    const shared = {
      note: "Verified",
      url: "https://example.org",
      validFrom: "2026-01-01T00:00:00.000Z",
      validUntil: "2027-01-01T00:00:00.000Z",
    };
    const result = await awardBadges(context, { definition, subjects, ...shared });
    expect(sign).toHaveBeenCalledTimes(3);
    expect(methods(repo.requests)).toEqual([
      "com.atproto.repo.getRecord",
      "com.atproto.repo.applyWrites",
    ]);
    const [badge, ...awards] = repo.creates[0] ?? [];
    if (!badge) throw new Error("Missing definition");
    expect(result.definition).toEqual({ ...refTo(badge), created: true });
    expect(result.awards).toEqual(
      awards.map((record, i) => ({ subject: subjects[i], ...refTo(record) })),
    );
    expect(awards.map(({ value }) => value)).toMatchObject([
      { ...shared, badge: refTo(badge), subject: { uri: activity, cid: CID } },
      { ...shared, badge: refTo(badge), subject: { did: DID } },
    ]);
  });

  it.each([true, false])("uses a single 200-record commit (new definition %s)", async (create) => {
    const repo = fakeRepo({ records: { [uri]: stored } });
    const count = create ? 199 : 200;
    const result = await awardBadges(repo.context, {
      definition: create ? definition : { uri },
      subjects: accounts(count),
    });
    expect(result.definition.created).toBe(create);
    expect(new Set(result.awards.map((a) => a.uri)).size).toBe(count);
    expect(repo.creates).toHaveLength(1);
    expect(repo.creates[0]).toHaveLength(200);
    expect(methods(repo.requests).filter((m) => m.endsWith("getRecord"))).toHaveLength(
      create ? 0 : 1,
    );
  });

  it.each([
    { name: "empty list", subjects: [] },
    { name: "invalid last account", subjects: [{ uri: activity }, { did: "bad" }] },
    { name: "duplicate account", subjects: [{ did: DID }, { did: DID }] },
    { name: "duplicate record", subjects: [{ uri: activity }, { uri: activity }] },
    { name: "200 awards plus a definition", subjects: accounts(200) },
  ])("rejects $name before any request", async ({ subjects }) => {
    const repo = fakeRepo();
    await expect(
      awardBadges(repo.context, { definition: { ...definition, icon: png() }, subjects }),
    ).rejects.toBeInstanceOf(TypeError);
    expect(repo.requests).toEqual([]);
  });

  it("does not upload or write if the last subject cannot be read", async () => {
    const repo = fakeRepo();
    await expect(
      awardBadges(repo.context, {
        definition: { ...definition, icon: png() },
        subjects: [...subjects, { uri: activity }],
      }),
    ).rejects.toBeInstanceOf(RecordResolutionError);
    expect(methods(repo.requests)).toEqual(["com.atproto.repo.getRecord"]);
  });

  it("checks existing issuer restrictions before writing", async () => {
    const repo = fakeRepo({ records: { [uri]: { ...stored, allowedIssuers: [] } } });
    await expect(
      awardBadges(repo.context, { definition: { uri }, subjects }),
    ).rejects.toBeInstanceOf(PermissionError);
    expect(methods(repo.requests)).toEqual(["com.atproto.repo.getRecord"]);
  });

  it("uses the group as issuer and submits every record together", async () => {
    const cgs = fakeCgs();
    const result = await awardBadges(
      cgs.context,
      { definition: { ...definition, allowedIssuers: [ORG] }, subjects },
      { repo: ORG },
    );
    expect(cgs.requests).toHaveLength(1);
    expect(cgs.requests.flatMap(writesOf)).toHaveLength(3);
    for (const ref of [result.definition, ...result.awards])
      expect(cgs.store.get(ref.uri)?.cid).toBe(ref.cid);
  });

  it.each([
    [403, WriteRejectedError],
    [502, WriteOutcomeUnknownError],
  ] as const)("does not retry CGS after HTTP %i", async (status, error) => {
    const cgs = fakeCgs({ answer: () => json(status, { error: "Failure", message: "failed" }) });
    const result = await awardBadges(cgs.context, { definition, subjects }, { repo: ORG }).catch(
      (e: unknown) => e,
    );
    expect(result).toBeInstanceOf(error);
    expect((result as WriteRejectedError).attempted).toHaveLength(3);
    expect(cgs.requests).toHaveLength(1);
    expect(cgs.store.size).toBe(0);
  });

  it("reports all attempts on a lost PDS reply without retrying", async () => {
    const repo = fakeRepo({
      applyWrites: () => {
        throw new Error("disconnected");
      },
    });
    const result = await awardBadges(repo.context, { definition, subjects }).catch(
      (e: unknown) => e,
    );
    expect(result).toBeInstanceOf(WriteOutcomeUnknownError);
    expect((result as WriteOutcomeUnknownError).attempted).toHaveLength(3);
    expect(methods(repo.requests)).toEqual(["com.atproto.repo.applyWrites"]);
  });

  it("refuses a response with missing results", async () => {
    const repo = fakeRepo({ applyWrites: () => json(200, { results: [] }) });
    await expect(awardBadges(repo.context, { definition, subjects })).rejects.toBeInstanceOf(
      WriteResultMismatchError,
    );
    expect(repo.requests).toHaveLength(1);
  });
});
