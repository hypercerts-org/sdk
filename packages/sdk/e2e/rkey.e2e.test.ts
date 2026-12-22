import type { DidString } from "@atproto/lex";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createActivity, createRights, RecordAlreadyExistsError } from "../src/activity/index.js";
import { createProject } from "../src/project/index.js";
import { readE2eEnv } from "./env.js";
import { unique } from "./fixtures.js";
import { addMember, registerGroup } from "./group.js";
import { redirectPlcDirectory } from "./plc.js";
import { collections, expectStored } from "./records.js";
import { type Account, loginAs } from "./session.js";

// A fresh canonical TID (13 base32-sortable characters, first character in 234567abcdefghij).
const TID_ALPHABET = "234567abcdefghijklmnopqrstuvwxyz";
function uniqueTid(): string {
  const [firstByte = 0, ...rest] = crypto.getRandomValues(new Uint8Array(13));
  const first = TID_ALPHABET[firstByte % 16] ?? "2";
  return [first, ...rest.map((byte) => TID_ALPHABET[byte % 32] ?? "2")].join("");
}

let owner: Account;
let member: Account;
beforeAll(async () => {
  owner = await loginAs("user1");
  member = await loginAs("user2");
});
beforeEach(() => redirectPlcDirectory(readE2eEnv().plcUrl));
afterEach(() => vi.unstubAllGlobals());

async function newGroup(): Promise<DidString> {
  const groupDid = await registerGroup(owner, unique("sdk-e2e-rkey", "-"));
  await addMember(owner, groupDid, member, "member");
  return groupDid;
}

describe("a supplied rkey on personal writes", () => {
  it("creates an Activity at an any key and a rights record at a TID key, and refuses a taken key", async () => {
    const activityKey = unique("maearth-activity", "-");
    const activity = await createActivity(
      owner.context,
      { title: unique("E2E rkey activity"), shortDescription: "Planting native trees" },
      { rkey: activityKey },
    );

    expect(activity.uri).toBe(`at://${owner.did}/${collections.activity}/${activityKey}`);
    await expectStored(owner.client, activity);

    const collision = await createActivity(
      owner.context,
      { title: unique("E2E duplicate"), shortDescription: "Should not overwrite" },
      { rkey: activityKey },
    ).catch((error: unknown) => error);
    expect(collision).toBeInstanceOf(RecordAlreadyExistsError);

    const rightsKey = uniqueTid();
    const rights = await createRights(
      owner.context,
      {
        rightsName: unique("Rights"),
        rightsType: "CC-BY",
        rightsDescription: "Share and adapt with credit",
      },
      { rkey: rightsKey },
    );
    expect(rights.uri).toBe(`at://${owner.did}/${collections.rights}/${rightsKey}`);
    await expectStored(owner.client, rights);
  });
});

describe("a supplied rkey on organization writes through CGS", () => {
  it("creates group records at any and tid keys", async () => {
    const groupDid = await newGroup();

    const activityKey = unique("maearth-group-activity", "-");
    const activity = await createActivity(
      member.context,
      { title: unique("E2E group rkey activity"), shortDescription: "Planting native trees" },
      { repo: groupDid, rkey: activityKey },
    );
    expect(activity.uri).toBe(`at://${groupDid}/${collections.activity}/${activityKey}`);
    await expectStored(member.client, activity);

    const projectKey = uniqueTid();
    const project = await createProject(
      member.context,
      { title: unique("E2E group rkey project"), shortDescription: "Restoring the valley" },
      { repo: groupDid, rkey: projectKey },
    );
    expect(project.uri).toBe(`at://${groupDid}/${collections.collection}/${projectKey}`);
    await expectStored(member.client, project);
  });
});
