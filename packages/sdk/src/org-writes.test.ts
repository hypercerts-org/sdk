import type { DidString, LexMap } from "@atproto/lex";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createActivity, createRights, updateActivity } from "./activity/index.js";
import { createProfile } from "./actor/index.js";
import { awardBadge, respondToBadgeAward } from "./badge/index.js";
import { addActivityToCollection, createCollection } from "./collection/index.js";
import { WriteRejectedError } from "./errors.js";
import { createOrganization, OrganizationAlreadyExistsError } from "./organization/index.js";
import { like, unlike } from "./social/index.js";
import { type CgsRequest, fakeCgs, ORG, writesOf } from "./test-utils/fake-cgs.js";
import { DID, json } from "./test-utils/fake-pds.js";
import { fakeRepo, OTHER_HEAD } from "./test-utils/fake-repo.js";
import { png } from "./test-utils/records.js";

const repo = ORG as DidString;
const APPLY = "app.certified.group.repo.applyWrites";
const COLLECTION = "org.hypercerts.collection";
const ACTIVITY = "org.hypercerts.claim.activity";
const RIGHTS = "org.hypercerts.claim.rights";
const PROFILE = "app.certified.actor.profile";
const ORGANIZATION = "app.certified.actor.organization";

afterEach(() => {
  vi.unstubAllGlobals();
});

const rightsInput = {
  rightsName: "CC BY 4.0",
  rightsType: "CC-BY",
  rightsDescription: "Free to share and adapt with attribution.",
};

describe("writes with { repo: orgDid }", () => {
  it("createRights sends one applyWrites for the org, with a URI in the org's repo", async () => {
    const cgs = fakeCgs();

    const result = await createRights(cgs.context, rightsInput, { repo });

    expect(cgs.requests.map((request) => request.method)).toEqual([APPLY]);
    const [request] = cgs.requests as [CgsRequest];
    expect(request.body).toMatchObject({ repo: ORG });
    const [write] = writesOf(request);
    expect(write).toMatchObject({ collection: RIGHTS });
    expect(result.uri).toBe(`at://${ORG}/${RIGHTS}/${write?.rkey}`);
    expect(cgs.store.get(result.uri)?.cid).toBe(result.cid);
  });

  it("creates supporting records before the Activity in one request, and every reference points into the org", async () => {
    const cgs = fakeCgs();

    const result = await createActivity(
      cgs.context,
      {
        title: "Trees",
        shortDescription: "Planting trees",
        rights: rightsInput,
        image: png(),
      },
      { repo },
    );

    // The blob is its own request, uploaded before the batch.
    expect(cgs.requests.map((request) => request.method.split(".").pop())).toEqual([
      "uploadBlob",
      "applyWrites",
    ]);
    expect(cgs.of("uploadBlob")[0]?.params).toEqual({ repo: ORG });
    const writes = writesOf(cgs.of("applyWrites")[0] as CgsRequest);
    expect(writes.map((write) => write.collection)).toEqual([RIGHTS, ACTIVITY]);
    const activity = writes[1]?.value as { rights: { uri: string; cid: string } };
    expect(activity.rights.uri).toBe(`at://${ORG}/${RIGHTS}/${writes[0]?.rkey}`);
    expect(activity.rights.cid).toBe(cgs.store.get(activity.rights.uri)?.cid);
    expect(result.uri.startsWith(`at://${ORG}/${ACTIVITY}/`)).toBe(true);
  });

  it("adds a new Activity to an org Collection in one applyWrites: the Activity is created and the Collection replaced, with no swapRecord or swapCommit", async () => {
    const uri = `at://${ORG}/${COLLECTION}/3k2a4b5c6d7e8`;
    const stored: LexMap = {
      $type: COLLECTION,
      title: "Portfolio",
      createdAt: "2024-01-01T00:00:00.000Z",
    };
    const cgs = fakeCgs({ records: { [uri]: stored } });

    const result = await addActivityToCollection(
      cgs.context,
      { collection: { uri }, activity: { title: "Trees", shortDescription: "Planting trees" } },
      { repo },
    );

    expect(cgs.requests.map((request) => request.method)).toEqual([APPLY]);
    const [request] = cgs.requests as [CgsRequest];
    const [created, replaced] = writesOf(request);
    expect(created).toMatchObject({ $type: `${APPLY}#create`, collection: ACTIVITY });
    expect(replaced).toMatchObject({ $type: `${APPLY}#update`, collection: COLLECTION });
    expect(replaced?.value.items).toHaveLength(1);
    expect(JSON.stringify(request.body)).not.toContain("swapRecord");
    expect(request.body?.swapCommit).toBeUndefined();
    expect(result.uri).toBe(uri);
  });

  it("does not read the org's head commit for a write that creates records beside an update, so a failing head request cannot block it", async () => {
    const collectionUri = `at://${ORG}/${COLLECTION}/3k2a4b5c6d7e8`;
    const activityUri = `at://${ORG}/${ACTIVITY}/3k2a4b5c6d7e9`;
    const headDown = (url: URL) =>
      url.pathname.endsWith("com.atproto.sync.getLatestCommit")
        ? json(500, { error: "InternalServerError", message: "down" })
        : undefined;
    const cgs = fakeCgs({
      records: {
        [collectionUri]: {
          $type: COLLECTION,
          title: "Portfolio",
          createdAt: "2024-01-01T00:00:00.000Z",
        },
        [activityUri]: {
          $type: ACTIVITY,
          title: "Trees",
          shortDescription: "Planting trees",
          createdAt: "2024-01-01T00:00:00.000Z",
        },
      },
      answerOrgPds: headDown,
    });

    await addActivityToCollection(
      cgs.context,
      { collection: { uri: collectionUri }, activity: { title: "More", shortDescription: "More" } },
      { repo },
    );
    await updateActivity(
      cgs.context,
      { activity: { uri: activityUri }, rights: rightsInput },
      { repo },
    );

    expect(cgs.requests.map((request) => request.method)).toEqual([APPLY, APPLY]);
    expect(cgs.calls).not.toContain("org com.atproto.sync.getLatestCommit");
  });

  it("guards an update through CGS with the caller's swapCommit: a stale commit is InvalidSwap, naming swapCommit, and nothing is written", async () => {
    const collectionUri = `at://${ORG}/${COLLECTION}/3k2a4b5c6d7e8`;
    const stored: LexMap = {
      $type: COLLECTION,
      title: "Portfolio",
      createdAt: "2024-01-01T00:00:00.000Z",
    };
    const cgs = fakeCgs({ records: { [collectionUri]: stored } });

    const error = await addActivityToCollection(
      cgs.context,
      {
        collection: { uri: collectionUri },
        activity: { title: "Trees", shortDescription: "Planting trees" },
      },
      { repo, swapCommit: OTHER_HEAD },
    ).catch((e) => e);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error).toMatchObject({ status: 400, code: "InvalidSwap" });
    expect(error.message).toContain("`swapCommit`");
    expect(error.message).toContain("Certified Group Service");
    expect(error.message).toContain("com.atproto.sync.getLatestCommit");
    // A rejection, not an unknown outcome: no read-back of the created records follows.
    expect(cgs.calls.at(-1)).toBe(`cgs ${APPLY}`);
    expect(cgs.store.get(collectionUri)?.value).toEqual(stored);
    // The new Activity of the rejected batch was not stored either.
    expect([...cgs.store.keys()]).toEqual([collectionUri]);
  });

  it("refuses a Collection in another repo than the org", async () => {
    const cgs = fakeCgs();

    const error = await addActivityToCollection(
      cgs.context,
      {
        collection: { uri: `at://${DID}/${COLLECTION}/3k2a4b5c6d7e8` },
        activity: { title: "Trees", shortDescription: "Planting trees" },
      },
      { repo },
    ).catch((e) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toContain("repository of");
    expect(error.message).toContain(`the organization repo ${ORG} (written via { repo })`);
    expect(error.message).not.toContain(`(${DID})`);
    expect(cgs.requests).toEqual([]);
  });

  it("createCollection with an existing org Activity writes the Collection with one applyWrites", async () => {
    const activityUri = `at://${ORG}/${ACTIVITY}/3k2a4b5c6d7e8`;
    const cgs = fakeCgs({
      records: {
        [activityUri]: {
          $type: ACTIVITY,
          title: "Trees",
          shortDescription: "x",
          createdAt: "2024-01-01T00:00:00.000Z",
        },
      },
    });

    await createCollection(
      cgs.context,
      { title: "Portfolio", items: [{ uri: activityUri, weight: "2" }] },
      { repo },
    );

    expect(cgs.requests.map((request) => request.method)).toEqual([APPLY]);
  });

  it("createOrganization writes the profile then the organization at `self` in one request, without swapCommit or reading the head", async () => {
    const cgs = fakeCgs();

    const result = await createOrganization(
      cgs.context,
      { organization: { legalName: "Acme" }, profileIfMissing: { displayName: "Acme" } },
      { repo },
    );

    expect(cgs.requests.map((request) => request.method)).toEqual([APPLY]);
    const [request] = cgs.requests as [CgsRequest];
    const writes = writesOf(request);
    expect(writes.map((write) => write.collection)).toEqual([PROFILE, ORGANIZATION]);
    expect(writes.every((write) => write.rkey === "self")).toBe(true);
    expect(request.body?.swapCommit).toBeUndefined();
    expect(result.uri).toBe(`at://${ORG}/${ORGANIZATION}/self`);
    // A group's repo is written by every member, so no head guard is read for it.
    expect(cgs.calls).not.toContain("org com.atproto.sync.getLatestCommit");
  });

  it("createOrganization stops before writing when the org already has an organization", async () => {
    const cgs = fakeCgs({
      records: { [`at://${ORG}/${ORGANIZATION}/self`]: { $type: ORGANIZATION } },
    });

    const error = await createOrganization(
      cgs.context,
      { organization: {}, profileIfMissing: { displayName: "Acme" } },
      { repo },
    ).catch((e) => e);

    expect(error).toBeInstanceOf(OrganizationAlreadyExistsError);
    expect(cgs.requests).toEqual([]);
  });

  it("createOrganization reports OrganizationAlreadyExistsError when another writer creates the organization after it was read", async () => {
    const organizationUri = `at://${ORG}/${ORGANIZATION}/self`;
    // Plants another writer's organization the moment the SDK sends its own.
    const cgs: ReturnType<typeof fakeCgs> = fakeCgs({
      records: { [`at://${ORG}/${PROFILE}/self`]: { $type: PROFILE, displayName: "Old" } },
      answer: (request) => {
        if (writesOf(request).some((write) => write.collection === ORGANIZATION)) {
          cgs.store.set(organizationUri, {
            cid: "bafkreibm6jg3ux5qumhcn2b3flc3tyu6dmlb4xa7u5bf44yegnrjhc4yeq",
            value: { $type: ORGANIZATION, legalName: "Someone else" },
          });
        }
        return undefined;
      },
    });

    const error = await createOrganization(
      cgs.context,
      { organization: { legalName: "Acme" } },
      { repo },
    ).catch((e) => e);

    expect(error).toBeInstanceOf(OrganizationAlreadyExistsError);
    expect(error.uri).toBe(organizationUri);
    // The answer was lost, so it is not proven that nothing was written: the call's records stay listed.
    expect(error.message).toContain("not known whether it was refused");
    expect(error.attempted.map((ref: { uri: string }) => ref.uri)).toEqual([organizationUri]);
    expect(
      writesOf(cgs.of("applyWrites")[0] as CgsRequest).map((write) => write.collection),
    ).toEqual([ORGANIZATION]);
  });

  it("createProfile of the org: a taken `self` key is reported through the read-back", async () => {
    const cgs = fakeCgs({
      records: { [`at://${ORG}/${PROFILE}/self`]: { $type: PROFILE, displayName: "Old" } },
    });

    const error = await createProfile(cgs.context, { displayName: "New" }, { repo }).catch(
      (e) => e,
    );

    expect(error.name).toBe("ProfileAlreadyExistsError");
  });

  it("createProfile as a member is refused with 403, as profile records need the admin role", async () => {
    const cgs = fakeCgs({ member: true });

    const error = await createProfile(cgs.context, { displayName: "New" }, { repo }).catch(
      (e) => e,
    );

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error).toMatchObject({ status: 403 });
    expect(cgs.store.size).toBe(0);
  });

  it("like and unlike act on the org's repo: unlike deletes with swapRecord", async () => {
    const subject = `at://${ORG}/${ACTIVITY}/3k2a4b5c6d7e8`;
    const cgs = fakeCgs({
      records: {
        [subject]: {
          $type: ACTIVITY,
          title: "T",
          shortDescription: "s",
          createdAt: "2024-01-01T00:00:00.000Z",
        },
      },
    });

    const liked = await like(cgs.context, { subject: { uri: subject } }, { repo });
    await unlike(cgs.context, { like: liked }, { repo });

    expect(liked.uri.startsWith(`at://${ORG}/app.certified.feed.like/`)).toBe(true);
    expect(cgs.of("deleteRecord")[0]?.body).toMatchObject({ repo: ORG, swapRecord: liked.cid });
    // `repo` is on the querystring of every method, because an API-key request finds its group there.
    expect(cgs.requests.map((request) => request.params.repo)).toEqual([ORG, ORG]);
    expect(cgs.store.has(liked.uri)).toBe(false);
  });

  it("unlike refuses a record of the account's own repo when writing to the org", async () => {
    const cgs = fakeCgs();

    const error = await unlike(
      cgs.context,
      { like: { uri: `at://${DID}/app.certified.feed.like/3k2a4b5c6d7e8` } },
      { repo },
    ).catch((e) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toContain(`the organization repo ${ORG} (written via { repo })`);
    expect(cgs.requests).toEqual([]);
  });

  it("awardBadge checks allowedIssuers against the org, not the member, and names the org", async () => {
    const definition = `at://${ORG}/app.certified.badge.definition/3k2a4b5c6d7e8`;
    const cgs = fakeCgs({
      records: {
        [definition]: {
          $type: "app.certified.badge.definition",
          title: "T",
          badgeType: "verification",
          allowedIssuers: [{ did: DID }],
          createdAt: "2024-01-01T00:00:00.000Z",
        },
      },
    });

    const error = await awardBadge(
      cgs.context,
      { definition: { uri: definition }, subject: { did: "did:plc:other222" } },
      { repo },
    ).catch((e) => e);

    expect(error.message).toContain(`the award would be written to the organization repo ${ORG}`);
    expect(error.message).toContain(`lets only ${DID} award it`);
    expect(cgs.requests).toEqual([]);
  });

  it("awardBadge writes the award to the org when the org is an allowed issuer", async () => {
    const definition = `at://${ORG}/app.certified.badge.definition/3k2a4b5c6d7e8`;
    const cgs = fakeCgs({
      records: {
        [definition]: {
          $type: "app.certified.badge.definition",
          title: "T",
          badgeType: "verification",
          allowedIssuers: [{ did: ORG }],
          createdAt: "2024-01-01T00:00:00.000Z",
        },
      },
    });

    const result = await awardBadge(
      cgs.context,
      { definition: { uri: definition }, subject: { did: "did:plc:other222" } },
      { repo },
    );

    expect(result.uri.startsWith(`at://${ORG}/app.certified.badge.award/`)).toBe(true);
    expect(cgs.requests.map((request) => request.method)).toEqual([APPLY]);
  });

  it("respondToBadgeAward requires the org to be the recipient and names the org", async () => {
    const award = `at://${ORG}/app.certified.badge.award/3k2a4b5c6d7e8`;
    const cgs = fakeCgs({
      records: {
        [award]: {
          $type: "app.certified.badge.award",
          badge: {
            uri: `at://${ORG}/app.certified.badge.definition/3k2a4b5c6d7e8`,
            cid: "bafyreigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi",
          },
          subject: { $type: "app.certified.defs#did", did: DID },
          createdAt: "2024-01-01T00:00:00.000Z",
        },
      },
    });

    const error = await respondToBadgeAward(
      cgs.context,
      { award: { uri: award }, response: "accepted" },
      { repo },
    ).catch((e) => e);

    expect(error.message).toContain(`is for ${DID}`);
    expect(error.message).toContain(
      `the response would be written to the organization repo ${ORG}`,
    );
    expect(cgs.requests).toEqual([]);
  });

  it("respondToBadgeAward writes the response to the org when the award is for the org", async () => {
    const award = `at://${ORG}/app.certified.badge.award/3k2a4b5c6d7e8`;
    const cgs = fakeCgs({
      records: {
        [award]: {
          $type: "app.certified.badge.award",
          badge: {
            uri: `at://${ORG}/app.certified.badge.definition/3k2a4b5c6d7e8`,
            cid: "bafyreigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi",
          },
          subject: { $type: "app.certified.defs#did", did: ORG },
          createdAt: "2024-01-01T00:00:00.000Z",
        },
      },
    });

    const result = await respondToBadgeAward(
      cgs.context,
      { award: { uri: award }, response: "accepted" },
      { repo },
    );

    expect(result.uri.startsWith(`at://${ORG}/app.certified.badge.response/`)).toBe(true);
  });

  it("a handle as repo throws a TypeError before any request", async () => {
    const cgs = fakeCgs();

    const error = await createRights(cgs.context, rightsInput, {
      repo: "acme.test" as DidString,
    }).catch((e) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toContain("Handles are not accepted");
    expect(cgs.requests).toEqual([]);
  });

  it("an own-DID repo is the account's own PDS: no CGS request, no token", async () => {
    const { context, requests } = fakeRepo();

    await createRights(context, rightsInput, { repo: DID as DidString });

    expect(requests.map((request) => request.path)).toEqual([
      expect.stringContaining("com.atproto.repo.applyWrites"),
    ]);
  });

  it("an org repo without cgs on the context throws a TypeError before any request", async () => {
    const { context, requests } = fakeRepo();

    const error = await createRights(context, rightsInput, { repo }).catch((e) => e);

    expect(error).toBeInstanceOf(TypeError);
    expect(error.message).toContain("cgs");
    expect(requests).toEqual([]);
  });
});
