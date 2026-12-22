import { isTidString, type LexMap } from "@atproto/lex";
import { describe, expect, it, vi } from "vitest";
import {
  createActivity,
  createRights,
  RecordAlreadyExistsError,
  WriteOutcomeUnknownError,
} from "./activity/index.js";
import { createProfile } from "./actor/index.js";
import { awardBadge, respondToBadgeAward } from "./badge/index.js";
import { createCollection } from "./collection/index.js";
import { createFeature } from "./feature/index.js";
import { createOrganization } from "./organization/index.js";
import { createProject } from "./project/index.js";
import { like } from "./social/index.js";
import { createVocabularyTag } from "./tag/index.js";
import { fakeCgs, ORG, writesOf } from "./test-utils/fake-cgs.js";
import { CID, DID, json } from "./test-utils/fake-pds.js";
import { fakeRepo, methods } from "./test-utils/fake-repo.js";
import { png } from "./test-utils/records.js";

const ACTIVITY = "org.hypercerts.claim.activity";
const RIGHTS = "org.hypercerts.claim.rights";
const COLLECTION = "org.hypercerts.collection";
const VOCAB = "org.hypercerts.vocab.tag";
const PROFILE = "app.certified.actor.profile";
const ORGANIZATION = "app.certified.actor.organization";

const TID = "3k2a4b5c6d7ef";
const base = { title: "Trees", shortDescription: "Planting trees" };
const rightsInput = {
  rightsName: "CC BY 4.0",
  rightsType: "CC-BY",
  rightsDescription: "Share and adapt with credit",
};

describe("CreateOptions.rkey", () => {
  it("uses an any key on an Activity, and keeps a fresh TID when rkey is omitted", async () => {
    const keyed = fakeRepo();
    const plain = fakeRepo();

    const withKey = await createActivity(keyed.context, base, { rkey: "maearth-12345" });
    const withoutKey = await createActivity(plain.context, base);

    expect(withKey.uri).toBe(`at://${DID}/${ACTIVITY}/maearth-12345`);
    expect(methods(keyed.requests)).toEqual([
      "com.atproto.repo.getRecord",
      "com.atproto.repo.putRecord",
    ]);
    expect(keyed.puts[0]).toMatchObject({ rkey: "maearth-12345", swapRecord: null });
    const generated = withoutKey.uri.split("/").at(-1) ?? "";
    expect(isTidString(generated)).toBe(true);
    expect(generated).not.toBe("maearth-12345");
  });

  it("keeps supporting records' own keys when the Feature gets an rkey", async () => {
    const { context, creates } = fakeRepo();

    const result = await createFeature(
      context,
      {
        title: "Phobjikha zone",
        tags: [{ category: "theme", key: "forest", name: "Forest", status: "accepted" }],
      },
      { rkey: "maearth-zone-1" },
    );

    expect(result.uri).toBe(`at://${DID}/org.hypercerts.entity.feature/maearth-zone-1`);
    expect(result.tags[0]?.uri).toBe(`at://${DID}/${VOCAB}/theme.forest`);
    const writes = creates[0] ?? [];
    expect(writes.find((write) => write.collection === VOCAB)?.rkey).toBe("theme.forest");
    expect(writes.find((write) => write.collection === "org.hypercerts.entity.feature")?.rkey).toBe(
      "maearth-zone-1",
    );
  });

  it("requires a canonical TID for a tid record, on both shared and custom create paths", async () => {
    const standalone = fakeRepo();
    const project = fakeRepo();

    const rights = await createRights(standalone.context, rightsInput, { rkey: TID });
    const created = await createProject(project.context, base, { rkey: TID });

    expect(rights.uri).toBe(`at://${DID}/${RIGHTS}/${TID}`);
    expect(created.uri).toBe(`at://${DID}/${COLLECTION}/${TID}`);
    const writes = project.creates[0] ?? [];
    expect(writes.find((write) => write.collection === COLLECTION)?.rkey).toBe(TID);
    const activity = writes.find((write) => write.collection === ACTIVITY);
    expect(activity?.rkey).not.toBe(TID);
    expect(isTidString(activity?.rkey ?? "")).toBe(true);
  });

  it.each([
    "maearth-12345",
    "3k2a4b5c6d7e",
    "3k2a4b5c6d7e8",
    "3k2a4b5c6d7e8aa",
    "0k2a4b5c6d7ef",
    "1k2a4b5c6d7ef",
    "k2a4b5c6d7efa",
    "z2a4b5c6d7efa",
    "3K2a4b5c6d7ef",
    "3k2a4b5c6d7e!",
  ])("rejects %s for a tid record before any request", async (rkey) => {
    const { context, requests } = fakeRepo();

    const error = await createCollection(context, { ...base }, { rkey }).catch((e) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toMatch(/^createCollection: `rkey`/);
    expect(error.message).toContain('lexicon key rule "tid"');
    expect(error.message).toContain("13 characters");
    expect(requests).toEqual([]);
  });

  it.each(["bad/key", ".", "..", "", "bad key", "a".repeat(513)])(
    "rejects %j for an any record before any request",
    async (rkey) => {
      const { context, requests } = fakeRepo();

      const error = await createActivity(context, base, { rkey }).catch((e) => e);

      expect(error).toBeInstanceOf(TypeError);
      expect(error.message).toMatch(/^createActivity: `rkey`/);
      expect(error.message).toContain('lexicon key rule "any"');
      expect(error.message).toContain("1 to 512 characters");
      expect(requests).toEqual([]);
    },
  );

  it("rejects a non-string rkey before any request", async () => {
    const { context, requests } = fakeRepo();

    const error = await createActivity(context, base, { rkey: 123 as never }).catch((e) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toContain("`rkey` must be a string");
    expect(requests).toEqual([]);
  });

  it.each([
    ["createProfile", PROFILE],
    ["createOrganization", ORGANIZATION],
  ])("rejects rkey for fixed-key %s before any request", async (name) => {
    const { context, requests } = fakeRepo();

    const error =
      name === "createProfile"
        ? await createProfile(context, { displayName: "Alice" }, { rkey: "alice" }).catch((e) => e)
        : await createOrganization(
            context,
            { organization: { legalName: "Acme" }, profileIfMissing: { displayName: "Acme" } },
            { rkey: "acme" },
          ).catch((e) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toContain('lexicon key rule "literal:self"');
    expect(error.message).toContain('fixes the record key to "self"');
    expect(requests).toEqual([]);
  });

  it("throws RecordAlreadyExistsError for a taken rkey, before uploading or overwriting", async () => {
    const uri = `at://${DID}/${ACTIVITY}/maearth-12345`;
    const { context, requests, creates, puts } = fakeRepo({ existing: { [uri]: CID } });

    const error = await createActivity(
      context,
      { ...base, image: png() },
      { rkey: "maearth-12345" },
    ).catch((e) => e);

    expect(error).toBeInstanceOf(RecordAlreadyExistsError);
    expect(error.uri).toBe(uri);
    expect(error.attempted).toEqual([]);
    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord"]);
    expect(creates).toEqual([]);
    expect(puts).toEqual([]);
  });

  it("overrides a vocabulary tag's input-derived key with an any key", async () => {
    const { context, puts } = fakeRepo();

    const result = await createVocabularyTag(
      context,
      { category: "theme", key: "forest", name: "Forest", status: "accepted" },
      { rkey: "maearth-forest" },
    );

    expect(result.uri).toBe(`at://${DID}/${VOCAB}/maearth-forest`);
    expect(puts[0]).toMatchObject({
      rkey: "maearth-forest",
      value: { category: "theme", key: "forest" },
    });
  });

  it("applies rkey to awardBadge's award while a new definition keeps its TID", async () => {
    const { context, creates } = fakeRepo();

    const result = await awardBadge(
      context,
      {
        definition: { title: "Field verified", badgeType: "verification" },
        subject: { did: "did:plc:other222" },
      },
      { rkey: TID },
    );

    expect(result.uri).toBe(`at://${DID}/app.certified.badge.award/${TID}`);
    const writes = creates[0] ?? [];
    expect(writes.find((write) => write.collection === "app.certified.badge.award")?.rkey).toBe(
      TID,
    );
    expect(
      writes.find((write) => write.collection === "app.certified.badge.definition")?.rkey,
    ).not.toBe(TID);
  });

  it("applies rkey to a social create and rejects a taken key before writing", async () => {
    const subjectUri = `at://${DID}/${ACTIVITY}/3k2a4b5c6d7e9`;
    const takenUri = `at://${DID}/app.certified.feed.like/${TID}`;
    const ok = fakeRepo({ existing: { [subjectUri]: CID } });
    const taken = fakeRepo({ existing: { [subjectUri]: CID, [takenUri]: CID } });

    const liked = await like(ok.context, { subject: { uri: subjectUri } }, { rkey: TID });
    const error = await like(taken.context, { subject: { uri: subjectUri } }, { rkey: TID }).catch(
      (e) => e,
    );

    expect(liked.uri).toBe(takenUri);
    expect(error).toBeInstanceOf(RecordAlreadyExistsError);
    expect(error.uri).toBe(takenUri);
    expect(taken.puts).toEqual([]);
    expect(taken.creates).toEqual([]);
  });

  it("applies rkey to respondToBadgeAward", async () => {
    const awardUri = `at://${DID}/app.certified.badge.award/3k2a4b5c6d7e9a`;
    const award: LexMap = {
      $type: "app.certified.badge.award",
      badge: { uri: `at://${DID}/app.certified.badge.definition/${TID}`, cid: CID },
      subject: { $type: "app.certified.defs#did", did: DID },
      createdAt: "2024-01-01T00:00:00.000Z",
    };
    const { context, puts } = fakeRepo({ records: { [awardUri]: award } });

    const response = await respondToBadgeAward(
      context,
      { award: { uri: awardUri }, response: "accepted" },
      { rkey: TID },
    );

    expect(response.uri).toBe(`at://${DID}/app.certified.badge.response/${TID}`);
    expect(puts[0]?.rkey).toBe(TID);
  });

  it("uses rkey retry-safe wording for a create-only write with an unknown outcome", async () => {
    const down = () => json(500, { error: "InternalServerError", message: "down" });
    const activityRepo = fakeRepo({ putRecord: down });
    const collectionRepo = fakeRepo({ putRecord: down });

    const activityError = await createActivity(activityRepo.context, base, {
      rkey: "maearth-12345",
    }).catch((error: unknown) => error);
    const collectionError = await createCollection(
      collectionRepo.context,
      { title: "Portfolio" },
      {
        rkey: TID,
      },
    ).catch((error: unknown) => error);

    for (const error of [activityError, collectionError]) {
      expect(error).toBeInstanceOf(WriteOutcomeUnknownError);
      expect((error as Error).message).toContain("supplied `rkey`");
      expect((error as Error).message).not.toContain("fixed key");
    }
  });

  it("uses rkey retry-safe wording for standalone creators, including when all keys are chosen", async () => {
    const down = () => json(500, { error: "InternalServerError", message: "down" });
    const rightsRepo = fakeRepo({ putRecord: down });
    const tagsRepo = fakeRepo({ applyWrites: down });

    const rightsError = await createRights(rightsRepo.context, rightsInput, { rkey: TID }).catch(
      (error: unknown) => error,
    );
    const tagError = await createVocabularyTag(
      tagsRepo.context,
      {
        category: "theme",
        key: "forest",
        name: "Forest",
        status: "accepted",
        broader: [{ category: "theme", key: "tree", name: "Tree", status: "accepted" }],
      },
      { rkey: "maearth-forest" },
    ).catch((error: unknown) => error);

    for (const error of [rightsError, tagError]) {
      expect(error).toBeInstanceOf(WriteOutcomeUnknownError);
      expect((error as Error).message).toContain("supplied `rkey`");
      expect((error as Error).message).not.toContain("fixed key");
    }
  });

  it("reports a taken supplied rkey after an unknown batch outcome", async () => {
    const uri = `at://${DID}/${ACTIVITY}/maearth-12345`;
    const existing: Record<string, string> = {};
    const repo = fakeRepo({
      existing,
      applyWrites: () => {
        existing[uri] = CID;
        return json(500, { error: "InternalServerError", message: "boom" });
      },
    });

    const error = await createActivity(
      repo.context,
      { ...base, rights: rightsInput },
      { rkey: "maearth-12345" },
    ).catch((e) => e);

    expect(error).toBeInstanceOf(RecordAlreadyExistsError);
    expect(error.uri).toBe(uri);
    expect(error.cause).toBeInstanceOf(WriteOutcomeUnknownError);
    expect(error.message).toMatch(/not known whether it was refused/);
    expect(error.attempted.map((ref: { uri: string }) => ref.uri)).toContain(uri);
  });

  it("reports a taken supplied rkey after an unknown standalone batch outcome", async () => {
    const uri = `at://${DID}/${VOCAB}/maearth-forest`;
    const existing: Record<string, string> = {};
    const repo = fakeRepo({
      existing,
      applyWrites: () => {
        existing[uri] = CID;
        return json(500, { error: "InternalServerError", message: "boom" });
      },
    });

    const error = await createVocabularyTag(
      repo.context,
      {
        category: "theme",
        key: "forest",
        name: "Forest",
        status: "accepted",
        broader: [{ category: "theme", key: "tree", name: "Tree", status: "accepted" }],
      },
      { rkey: "maearth-forest" },
    ).catch((e) => e);

    expect(error).toBeInstanceOf(RecordAlreadyExistsError);
    expect(error.uri).toBe(uri);
    expect(error.cause).toBeInstanceOf(WriteOutcomeUnknownError);
  });

  it("keeps the unknown outcome when the supplied key holds this call's own CID", async () => {
    const createdAt = "2024-01-01T00:00:00.000Z";
    const input = {
      title: "Phobjikha zone",
      createdAt,
      tags: [{ category: "theme", key: "forest", name: "Forest", status: "accepted", createdAt }],
    };
    const first = await createFeature(fakeRepo().context, input, { rkey: "maearth-zone-1" });
    const existing: Record<string, string> = {};
    const repo = fakeRepo({
      existing,
      applyWrites: () => {
        existing[first.uri] = first.cid;
        return json(500, { error: "InternalServerError", message: "boom" });
      },
    });

    const error = await createFeature(repo.context, input, { rkey: "maearth-zone-1" }).catch(
      (e) => e,
    );

    expect(error).toBeInstanceOf(WriteOutcomeUnknownError);
    expect(error).not.toBeInstanceOf(RecordAlreadyExistsError);
  });

  it("uses rkey retry-safe wording for a CGS create-only write", async () => {
    const cgs = fakeCgs({
      answer: (request) =>
        request.method.endsWith("applyWrites")
          ? json(502, { error: "BadGateway", message: "down" })
          : undefined,
    });

    const error = await createActivity(cgs.context, base, {
      repo: ORG,
      rkey: "maearth-group-1",
    }).catch((error: unknown) => error);

    expect(error).toBeInstanceOf(WriteOutcomeUnknownError);
    expect((error as Error).message).toContain("supplied `rkey`");
    expect((error as Error).message).not.toContain("fixed key");
    vi.unstubAllGlobals();
  });

  it("writes a supplied rkey to an organization repo through CGS, with any and tid keys", async () => {
    const cgs = fakeCgs();

    const activity = await createActivity(cgs.context, base, {
      repo: ORG,
      rkey: "maearth-group-1",
    });
    const rights = await createRights(cgs.context, rightsInput, { repo: ORG, rkey: TID });

    expect(activity.uri).toBe(`at://${ORG}/${ACTIVITY}/maearth-group-1`);
    expect(rights.uri).toBe(`at://${ORG}/${RIGHTS}/${TID}`);
    expect(cgs.store.get(activity.uri)?.cid).toBe(activity.cid);
    expect(cgs.store.get(rights.uri)?.cid).toBe(rights.cid);
    const writes = cgs.of("applyWrites").flatMap(writesOf);
    expect(writes.find((write) => write.collection === ACTIVITY)?.rkey).toBe("maearth-group-1");
    expect(writes.find((write) => write.collection === RIGHTS)?.rkey).toBe(TID);
    vi.unstubAllGlobals();
  });

  it("reports a taken rkey on an organization repo without sending a CGS write", async () => {
    const uri = `at://${ORG}/${ACTIVITY}/maearth-group-1`;
    const stored: LexMap = { $type: ACTIVITY, ...base, createdAt: "2024-01-01T00:00:00.000Z" };
    const cgs = fakeCgs({ records: { [uri]: stored } });

    const error = await createActivity(cgs.context, base, {
      repo: ORG,
      rkey: "maearth-group-1",
    }).catch((e) => e);

    expect(error).toBeInstanceOf(RecordAlreadyExistsError);
    expect(error.uri).toBe(uri);
    expect(cgs.requests).toEqual([]);
    expect(cgs.store.get(uri)?.value).toEqual(stored);
    vi.unstubAllGlobals();
  });
});
