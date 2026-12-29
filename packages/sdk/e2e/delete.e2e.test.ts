import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createActivity,
  createContribution,
  createContributorInformation,
  createRights,
  deleteActivity,
  deleteContribution,
  deleteContributorInformation,
  deleteRights,
} from "../src/activity/index.js";
import { deleteProfile, updateProfile } from "../src/actor/index.js";
import {
  awardBadge,
  createBadgeDefinition,
  deleteBadgeAward,
  deleteBadgeDefinition,
} from "../src/badge/index.js";
import { createCollection, deleteCollection } from "../src/collection/index.js";
import {
  createAcknowledgement,
  createAttachment,
  createEvaluation,
  createMeasurement,
  deleteAcknowledgement,
  deleteAttachment,
  deleteEvaluation,
  deleteMeasurement,
} from "../src/context-records/index.js";
import { createFeature, deleteFeature } from "../src/feature/index.js";
import { createLocation, deleteLocation } from "../src/location/index.js";
import { deleteOrganization, updateOrganization } from "../src/organization/index.js";
import { createProject, deleteProject } from "../src/project/index.js";
import { deleteRecords, followAccount } from "../src/social/index.js";
import {
  createVocabularyTag,
  createWorkScopeTag,
  deleteVocabularyTag,
  deleteWorkScopeTag,
} from "../src/tag/index.js";
import { readE2eEnv } from "./env.js";
import { coordinates, unique } from "./fixtures.js";
import { redirectPlcDirectory } from "./plc.js";
import { defined, deleteStored, expectMissing, expectStored, type Ref } from "./records.js";
import { type Account, loginAs } from "./session.js";

let user: Account;
let other: Account;
let otherActivity: Ref;
let badgeDefinition: Ref;

const fixtures: { account: Account; uri: string }[] = [];
const cleanup: { account: Account; uri: string }[] = [];
function track<T extends { uri: string }>(
  list: { account: Account; uri: string }[],
  account: Account,
  ref: T,
): T {
  list.push({ account, uri: ref.uri });
  return ref;
}

beforeAll(async () => {
  redirectPlcDirectory(readE2eEnv().plcUrl);
  [user, other] = await Promise.all([loginAs("user1"), loginAs("user2")]);
  const activity = await createActivity(other.context, {
    title: unique("E2E delete subject"),
    shortDescription: "Planting native trees",
  });
  otherActivity = track(fixtures, other, { uri: activity.uri, cid: activity.cid });
  const def = await createBadgeDefinition(user.context, {
    title: unique("E2E delete badge"),
    badgeType: "endorsement",
  });
  badgeDefinition = track(fixtures, user, { uri: def.uri, cid: def.cid });
});

it("deletes duplicate follows in one conditional batch and skips missing records", async () => {
  const input = { subject: { did: other.did } };
  const first = await followAccount(user.context, input);
  const second = await followAccount(user.context, input);
  const targets = [first, second].map((record) => ({ kind: "follow" as const, record }));
  const result = await deleteRecords(user.context, { targets });
  expect(result.deleted).toEqual([first, second]);
  await expectMissing(user.client, first.uri);
  await expectMissing(user.client, second.uri);
  expect(await deleteRecords(user.context, { targets })).toEqual({
    deleted: [],
    absent: [first.uri, second.uri],
  });
});

afterEach(async () => {
  for (const { account, uri } of cleanup.splice(0)) await deleteStored(account.client, uri);
});

afterAll(async () => {
  vi.unstubAllGlobals();
  for (const { account, uri } of fixtures.splice(0)) await deleteStored(account.client, uri);
});

type DeleteTarget = { uri: string; cid?: string };

describe("deleting records", () => {
  const cases = [
    {
      name: "deleteActivity",
      create: async (): Promise<Ref> => {
        const res = await createActivity(user.context, {
          title: unique("Activity to delete"),
          shortDescription: "Short summary",
        });
        return { uri: res.uri, cid: res.cid };
      },
      del: (ref: DeleteTarget) => deleteActivity(user.context, { activity: ref }),
    },
    {
      name: "deleteProject",
      create: async (): Promise<Ref> => {
        const res = await createProject(user.context, {
          title: unique("Project to delete"),
          shortDescription: "Short summary",
          activities: [{ activity: { uri: otherActivity.uri } }],
        });
        return { uri: res.uri, cid: res.cid };
      },
      del: (ref: DeleteTarget) => deleteProject(user.context, { project: ref }),
    },
    {
      name: "deleteCollection",
      create: async (): Promise<Ref> => {
        const res = await createCollection(user.context, {
          title: unique("Collection to delete"),
          type: "favorites",
        });
        return { uri: res.uri, cid: res.cid };
      },
      del: (ref: DeleteTarget) => deleteCollection(user.context, { collection: ref }),
    },
    {
      name: "deleteBadgeAward",
      create: async (): Promise<Ref> => {
        const res = await awardBadge(user.context, {
          definition: { uri: badgeDefinition.uri },
          subject: { did: other.did },
        });
        return { uri: res.uri, cid: res.cid };
      },
      del: (ref: DeleteTarget) => deleteBadgeAward(user.context, { award: ref }),
    },
    {
      name: "deleteBadgeDefinition",
      create: async (): Promise<Ref> => {
        const res = await createBadgeDefinition(user.context, {
          title: unique("Badge definition to delete"),
          badgeType: "endorsement",
        });
        return { uri: res.uri, cid: res.cid };
      },
      del: (ref: DeleteTarget) => deleteBadgeDefinition(user.context, { definition: ref }),
    },
    {
      name: "deleteContribution",
      create: async (): Promise<Ref> => {
        const res = await createContribution(user.context, { role: unique("Role") });
        return { uri: res.uri, cid: res.cid };
      },
      del: (ref: DeleteTarget) => deleteContribution(user.context, { contribution: ref }),
    },
    {
      name: "deleteContributorInformation",
      create: async (): Promise<Ref> => {
        const res = await createContributorInformation(user.context, {
          displayName: unique("Contributor"),
        });
        return { uri: res.uri, cid: res.cid };
      },
      del: (ref: DeleteTarget) =>
        deleteContributorInformation(user.context, { contributorInformation: ref }),
    },
    {
      name: "deleteRights",
      create: async (): Promise<Ref> => {
        const res = await createRights(user.context, {
          rightsName: unique("Rights"),
          rightsType: "CC-BY",
          rightsDescription: "Share and adapt with credit",
        });
        return { uri: res.uri, cid: res.cid };
      },
      del: (ref: DeleteTarget) => deleteRights(user.context, { rights: ref }),
    },
    {
      name: "deleteAttachment",
      create: async (): Promise<Ref> => {
        const res = await createAttachment(user.context, {
          title: unique("Attachment to delete"),
          contentType: "update",
          subjects: [{ uri: otherActivity.uri }],
        });
        return { uri: res.uri, cid: res.cid };
      },
      del: (ref: DeleteTarget) => deleteAttachment(user.context, { attachment: ref }),
    },
    {
      name: "deleteMeasurement",
      create: async (): Promise<Ref> => {
        const res = await createMeasurement(user.context, {
          metric: unique("Measurement to delete"),
          unit: "trees",
          value: "500",
          subjects: [{ uri: otherActivity.uri }],
        });
        return { uri: res.uri, cid: res.cid };
      },
      del: (ref: DeleteTarget) => deleteMeasurement(user.context, { measurement: ref }),
    },
    {
      name: "deleteEvaluation",
      create: async (): Promise<Ref> => {
        const res = await createEvaluation(user.context, {
          evaluators: [{ did: user.did }],
          summary: unique("Evaluation to delete"),
          subject: { uri: otherActivity.uri },
        });
        return { uri: res.uri, cid: res.cid };
      },
      del: (ref: DeleteTarget) => deleteEvaluation(user.context, { evaluation: ref }),
    },
    {
      name: "deleteAcknowledgement",
      create: async (): Promise<Ref> => {
        const res = await createAcknowledgement(user.context, {
          subject: { uri: otherActivity.uri },
          acknowledged: true,
        });
        return { uri: res.uri, cid: res.cid };
      },
      del: (ref: DeleteTarget) => deleteAcknowledgement(user.context, { acknowledgement: ref }),
    },
    {
      name: "deleteLocation",
      create: async (): Promise<Ref> => {
        const res = await createLocation(user.context, {
          ...coordinates,
          name: unique("Location to delete"),
        });
        return { uri: res.uri, cid: res.cid };
      },
      del: (ref: DeleteTarget) => deleteLocation(user.context, { location: ref }),
    },
    {
      name: "deleteVocabularyTag",
      create: async (): Promise<Ref> => {
        const res = await createVocabularyTag(user.context, {
          category: "land-cover",
          key: unique("delete", "-"),
          name: unique("Tag to delete"),
          status: "proposed",
        });
        return { uri: res.uri, cid: res.cid };
      },
      del: (ref: DeleteTarget) => deleteVocabularyTag(user.context, { tag: ref }),
    },
    {
      name: "deleteWorkScopeTag",
      create: async (): Promise<Ref> => {
        const res = await createWorkScopeTag(user.context, {
          key: "tag_to_delete",
          name: unique("Work-scope tag to delete"),
        });
        return { uri: res.uri, cid: res.cid };
      },
      del: (ref: DeleteTarget) => deleteWorkScopeTag(user.context, { tag: ref }),
    },
    {
      name: "deleteFeature",
      create: async (): Promise<Ref> => {
        const res = await createFeature(user.context, { title: unique("Feature to delete") });
        return { uri: res.uri, cid: res.cid };
      },
      del: (ref: DeleteTarget) => deleteFeature(user.context, { feature: ref }),
    },
    // The profile and organization are singletons at `self`: their delete takes only `{ cid }`.
    {
      name: "deleteProfile",
      create: async (): Promise<Ref> => {
        const res = await updateProfile(user.context, { displayName: unique("Profile to delete") });
        return { uri: res.uri, cid: res.cid };
      },
      del: (ref: DeleteTarget) =>
        deleteProfile(
          user.context,
          ref.cid === undefined ? undefined : { profile: { cid: ref.cid } },
        ),
    },
    {
      name: "deleteOrganization",
      create: async (): Promise<Ref> => {
        const res = await updateOrganization(user.context, {
          legalName: unique("Organization to delete"),
        });
        return { uri: res.uri, cid: res.cid };
      },
      del: (ref: DeleteTarget) =>
        deleteOrganization(
          user.context,
          ref.cid === undefined ? undefined : { organization: { cid: ref.cid } },
        ),
    },
  ];

  it.each(cases)("$name deletes the record and is idempotent when repeated", async (entry) => {
    const ref = track(cleanup, user, await entry.create());
    await expectStored(user.client, ref);

    await entry.del(ref);
    await expectMissing(user.client, ref.uri);

    // Repeating after it is already gone succeeds cleanly, with or without cid.
    await expect(entry.del({ uri: ref.uri })).resolves.toBeUndefined();
    await expect(entry.del({ uri: ref.uri, cid: ref.cid })).resolves.toBeUndefined();
  });

  it("deleteRights leaves the Activity that references the rights as it was", async () => {
    const license = track(
      cleanup,
      user,
      await createRights(user.context, {
        rightsName: unique("Rights in use"),
        rightsType: "CC-BY",
        rightsDescription: "Share and adapt with credit",
      }),
    );
    const activity = track(
      cleanup,
      user,
      await createActivity(user.context, {
        title: unique("Activity with rights"),
        shortDescription: "Short summary",
        rights: { uri: license.uri },
      }),
    );

    await deleteRights(user.context, { rights: { uri: license.uri } });

    await expectMissing(user.client, license.uri);
    const stored = await expectStored(user.client, activity);
    expect(stored.rights).toMatchObject({ uri: license.uri, cid: license.cid });
  });

  it("deleteFeature leaves the tags and locations the Feature pointed at", async () => {
    const feature = await createFeature(user.context, {
      title: unique("Feature with records"),
      tags: [
        {
          category: "zone-role",
          key: unique("site", "-"),
          name: unique("Site"),
          status: "accepted",
        },
      ],
      locations: [{ ...coordinates, name: unique("Zone") }],
    });
    const tag = track(cleanup, user, defined(feature.tags[0]));
    const location = track(cleanup, user, defined(feature.locations[0]));
    track(cleanup, user, feature);

    await deleteFeature(user.context, { feature: { uri: feature.uri, cid: feature.cid } });

    await expectMissing(user.client, feature.uri);
    await expectStored(user.client, tag);
    await expectStored(user.client, location);
  });

  it("deletes an existing record without cid (unguarded)", async () => {
    const activity = track(
      cleanup,
      user,
      await createActivity(user.context, {
        title: unique("Activity unguarded delete"),
        shortDescription: "Short summary",
      }),
    );

    await deleteActivity(user.context, { activity: { uri: activity.uri } });

    await expectMissing(user.client, activity.uri);
  });

  it("refuses a stale cid with InvalidSwap and leaves the record intact", async () => {
    const activity = track(
      cleanup,
      user,
      await createActivity(user.context, {
        title: unique("Activity with stale cid"),
        shortDescription: "Short summary",
      }),
    );

    await expect(
      deleteActivity(user.context, { activity: { uri: activity.uri, cid: otherActivity.cid } }),
    ).rejects.toMatchObject({ name: "WriteRejectedError", code: "InvalidSwap" });

    await expectStored(user.client, { uri: activity.uri, cid: activity.cid });
  });

  it.each([
    {
      name: "deleteProfile",
      create: () => updateProfile(user.context, { displayName: unique("Profile stale cid") }),
      del: (cid: string) => deleteProfile(user.context, { profile: { cid } }),
    },
    {
      name: "deleteOrganization",
      create: () =>
        updateOrganization(user.context, { legalName: unique("Organization stale cid") }),
      del: (cid: string) => deleteOrganization(user.context, { organization: { cid } }),
    },
  ])("$name refuses a stale cid with InvalidSwap and leaves the record intact", async (entry) => {
    const ref = track(cleanup, user, await entry.create());

    await expect(entry.del(otherActivity.cid)).rejects.toMatchObject({
      name: "WriteRejectedError",
      code: "InvalidSwap",
    });

    await expectStored(user.client, { uri: ref.uri, cid: ref.cid });
  });

  it("deleteProject refuses a non-project collection and leaves it intact", async () => {
    const list = track(
      cleanup,
      user,
      await createCollection(user.context, {
        title: unique("List not project"),
        type: "favorites",
      }),
    );

    await expect(
      deleteProject(user.context, { project: { uri: list.uri } }),
    ).rejects.toBeInstanceOf(TypeError);

    await expectStored(user.client, { uri: list.uri, cid: list.cid });
  });

  it("throws TypeError before sending anything for another account's record", async () => {
    const sent: string[] = [];
    const watched = await loginAs("user1", (path, init) => {
      sent.push(path);
      return init;
    });

    await expect(
      deleteActivity(watched.context, { activity: { uri: otherActivity.uri } }),
    ).rejects.toBeInstanceOf(TypeError);

    expect(sent).toEqual([]);
    await expectStored(other.client, otherActivity);
  });
});
