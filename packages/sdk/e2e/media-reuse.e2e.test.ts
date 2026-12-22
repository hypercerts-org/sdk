import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createActivity } from "../src/activity/index.js";
import { createProject, updateProject } from "../src/project/index.js";
import { readE2eEnv } from "./env.js";
import { PNG, png, unique } from "./fixtures.js";
import { registerGroup, watchCgs } from "./group.js";
import { redirectPlcDirectory } from "./plc.js";
import { blobIn, defined, expectStored } from "./records.js";
import { type Account, loginAs } from "./session.js";

// The account owns the group, so it may write any record in the group's repository through CGS.
let owner: Account;
beforeAll(async () => {
  owner = await loginAs("user1");
});
// The SDK finds the group's PDS in the sandbox's PLC directory, not plc.directory.
beforeEach(() => redirectPlcDirectory(readE2eEnv().plcUrl));
afterEach(() => {
  vi.unstubAllGlobals();
});

const newGroup = () => registerGroup(owner, unique("sdk-e2e", "-"));
const uploadBlobRequests = (requests: { nsid: string }[]) =>
  requests.filter((request) => request.nsid.endsWith("uploadBlob"));

describe("reusing a blob in an organization's repository", () => {
  it("createProject reuses an Activity image as the Project banner and Activity image without uploading again", async () => {
    const groupDid = await newGroup();
    const activity = await createActivity(
      owner.context,
      {
        title: unique("E2E activity"),
        shortDescription: "Planting native trees",
        image: png(),
      },
      { repo: groupDid },
    );
    const storedActivity = await expectStored(owner.client, activity);
    const image = blobIn(storedActivity.image, "image");
    const requests = watchCgs();

    const project = await createProject(
      owner.context,
      {
        title: unique("E2E project"),
        shortDescription: "Restoring the valley's forests",
        banner: image,
      },
      { repo: groupDid },
    );

    expect(uploadBlobRequests(requests)).toEqual([]);
    const storedProject = await expectStored(owner.client, project);
    const banner = blobIn(storedProject.banner, "image");
    expect(banner.ref.toString()).toBe(image.ref.toString());
    const defaultActivity = await expectStored(owner.client, defined(project.activities[0]));
    const copiedImage = blobIn(defaultActivity.image, "image");
    expect(copiedImage.ref.toString()).toBe(image.ref.toString());
    expect(PNG.byteLength).toBe(banner.size);
  });

  it("updateProject reuses an Activity image as the Project banner without uploading again", async () => {
    const groupDid = await newGroup();
    const activity = await createActivity(
      owner.context,
      {
        title: unique("E2E activity"),
        shortDescription: "Planting native trees",
        image: png(),
      },
      { repo: groupDid },
    );
    const project = await createProject(
      owner.context,
      { title: unique("E2E project"), shortDescription: "Restoring the valley's forests" },
      { repo: groupDid },
    );
    const storedActivity = await expectStored(owner.client, activity);
    const image = blobIn(storedActivity.image, "image");
    const requests = watchCgs();

    const updated = await updateProject(
      owner.context,
      { project: { uri: project.uri, cid: project.cid }, banner: image },
      { repo: groupDid },
    );

    expect(uploadBlobRequests(requests)).toEqual([]);
    const storedProject = await expectStored(owner.client, updated);
    const banner = blobIn(storedProject.banner, "image");
    expect(banner.ref.toString()).toBe(image.ref.toString());
    expect(banner.mimeType).toBe("image/png");
    expect(banner.size).toBe(PNG.byteLength);
  });
});
