import { beforeAll, describe, expect, it } from "vitest";
import {
  createActivity,
  createContribution,
  createContributorInformation,
  createRights,
  updateContribution,
  updateContributorInformation,
  updateRights,
  WriteRejectedError,
} from "../src/activity/index.js";
import { InvalidInputError } from "../src/errors.js";
import { createLocation, updateLocation } from "../src/location/index.js";
import { coordinates, PNG, png, rights, unique } from "./fixtures.js";
import { blobIn, collections, expectBlobServed, expectStored, snapshotCounts } from "./records.js";
import { type Account, loginAs } from "./session.js";

let user: Account;
beforeAll(async () => {
  user = await loginAs("user1");
});

describe("the standalone creators", () => {
  it("createRights stores the record and returns the CID the PDS reports", async () => {
    const ref = await createRights(user.context, rights);

    const stored = await expectStored(user.client, ref);
    expect(ref.uri).toMatch(new RegExp(`^at://${user.did}/${collections.rights}/`));
    expect(stored).toMatchObject(rights);
  });

  it("createContributorInformation stores the record and returns the CID the PDS reports", async () => {
    const input = { identifier: "did:plc:alice123", displayName: unique("Alice") };

    const ref = await createContributorInformation(user.context, input);

    expect(await expectStored(user.client, ref)).toMatchObject(input);
  });

  it("createContribution stores the record and returns the CID the PDS reports", async () => {
    const input = { role: "Lead", startDate: "2024-01-01T00:00:00Z" };

    const ref = await createContribution(user.context, input);

    expect(await expectStored(user.client, ref)).toMatchObject(input);
  });

  it("stores a Blob attachment of a rights record as a blob the PDS serves", async () => {
    const bytes = new TextEncoder().encode(unique("terms"));
    const attachment = new File([bytes], "terms.txt", { type: "text/plain" });

    const ref = await createRights(user.context, { ...rights, attachment });

    const stored = await expectStored(user.client, ref);
    expect(stored.attachment).toMatchObject({ $type: "org.hypercerts.defs#smallBlob" });
    await expectBlobServed(user.client, user.did, blobIn(stored.attachment, "blob"), bytes);
  });

  it("stores a Blob image of a contributor as a blob the PDS serves", async () => {
    const ref = await createContributorInformation(user.context, {
      displayName: unique("Bob"),
      image: png(),
    });

    const stored = await expectStored(user.client, ref);
    expect(stored.image).toMatchObject({ $type: "org.hypercerts.defs#smallImage" });
    await expectBlobServed(user.client, user.did, blobIn(stored.image, "image"), PNG);
  });

  it("createLocation stores the record and returns the CID the PDS reports", async () => {
    const input = { ...coordinates, name: unique("Valley") };

    const ref = await createLocation(user.context, input);

    const stored = await expectStored(user.client, ref);
    expect(stored).toMatchObject({
      ...input,
      location: { $type: "app.certified.location#string", string: "90.17,27.47" },
    });
  });

  it("stores a Blob location as a blob the PDS serves", async () => {
    const bytes = new TextEncoder().encode(unique('{"type":"Point","coordinates":[90.17,27.47]}'));
    const blob = new File([bytes], "point.geojson", { type: "application/geo+json" });

    const ref = await createLocation(user.context, {
      ...coordinates,
      locationType: "geojson-point",
      location: { blob },
    });

    const stored = await expectStored(user.client, ref);
    expect(stored.location).toMatchObject({ $type: "org.hypercerts.defs#smallBlob" });
    await expectBlobServed(user.client, user.did, blobIn(stored.location, "blob"), bytes);
  });
});

describe("updating the standalone records", () => {
  it("updateContribution changes and clears fields, keeps createdAt, and refuses a stale cid", async () => {
    const created = await createContribution(user.context, {
      role: "Lead",
      contributionDescription: unique("Ran the planting days"),
      startDate: "2024-03-01T00:00:00Z",
      endDate: "2024-06-01T00:00:00Z",
    });
    const before = await expectStored(user.client, created);

    const updated = await updateContribution(user.context, {
      contribution: { uri: created.uri, cid: created.cid },
      role: "Coordinator",
      endDate: null,
    });

    expect(updated.uri).toBe(created.uri);
    expect(updated.cid).not.toBe(created.cid);
    const stored = await expectStored(user.client, updated);
    expect(stored).toMatchObject({
      role: "Coordinator",
      contributionDescription: before.contributionDescription,
      startDate: "2024-03-01T00:00:00Z",
      createdAt: before.createdAt,
    });
    expect("endDate" in stored).toBe(false);

    const stale = await updateContribution(user.context, {
      contribution: { uri: created.uri, cid: created.cid },
      role: "Should fail",
    }).catch((err: unknown) => err);
    expect(stale).toBeInstanceOf(WriteRejectedError);
    expect((stale as WriteRejectedError).code).toBe("InvalidSwap");
  });

  it("updateContributorInformation replaces the image with an uploaded blob the PDS serves, then clears it", async () => {
    const created = await createContributorInformation(user.context, {
      identifier: "did:plc:alice123",
      displayName: unique("Alice"),
      image: "https://example.com/alice.png",
    });

    const withBlob = await updateContributorInformation(user.context, {
      contributorInformation: { uri: created.uri, cid: created.cid },
      identifier: null,
      image: png(),
    });

    const stored = await expectStored(user.client, withBlob);
    expect("identifier" in stored).toBe(false);
    expect(stored.image).toMatchObject({ $type: "org.hypercerts.defs#smallImage" });
    await expectBlobServed(user.client, user.did, blobIn(stored.image, "image"), PNG);

    const cleared = await updateContributorInformation(user.context, {
      contributorInformation: { uri: created.uri },
      image: null,
    });
    const after = await expectStored(user.client, cleared);
    expect("image" in after).toBe(false);
    expect(after.displayName).toBe(stored.displayName);
  });

  it("updateRights replaces the attachment with an uploaded file the PDS serves and refuses to clear a required field", async () => {
    const created = await createRights(user.context, {
      ...rights,
      attachment: "https://example.com/terms",
    });
    const bytes = new TextEncoder().encode(unique("revised terms"));

    const updated = await updateRights(user.context, {
      rights: { uri: created.uri, cid: created.cid },
      rightsType: "CC-BY-SA",
      attachment: new File([bytes], "terms.txt", { type: "text/plain" }),
    });

    const stored = await expectStored(user.client, updated);
    expect(stored).toMatchObject({ ...rights, rightsType: "CC-BY-SA" });
    await expectBlobServed(user.client, user.did, blobIn(stored.attachment, "blob"), bytes);

    await expect(
      updateRights(user.context, { rights: { uri: created.uri }, rightsName: null } as never),
    ).rejects.toBeInstanceOf(InvalidInputError);
    await expectStored(user.client, updated);
  });

  it("leaves the Activity that references a record as it was, pinned to the old version", async () => {
    const license = await createRights(user.context, rights);
    const activity = await createActivity(user.context, {
      title: unique("E2E activity with rights"),
      shortDescription: "Planting native trees",
      rights: { uri: license.uri },
    });

    const updated = await updateRights(user.context, {
      rights: { uri: license.uri },
      rightsDescription: "Share and adapt with credit, also commercially",
    });

    expect(updated.cid).not.toBe(license.cid);
    const stored = await expectStored(user.client, activity);
    expect(stored.rights).toMatchObject({ uri: license.uri, cid: license.cid });
  });
});

describe("updateLocation", () => {
  it("replaces the data with an uploaded file, keeps the rest, and the PDS stores the CID reported", async () => {
    const created = await createLocation(user.context, {
      ...coordinates,
      name: unique("Valley"),
      description: "Old",
    });
    const original = await expectStored(user.client, created);
    const bytes = new TextEncoder().encode('{"type":"Point","coordinates":[90.17,27.47]}');
    const before = await snapshotCounts(user.client);

    const updated = await updateLocation(user.context, {
      location: { uri: created.uri, cid: created.cid },
      locationType: "geojson-point",
      data: { blob: new File([bytes], "point.geojson", { type: "application/geo+json" }) },
      description: null,
    });

    expect(updated.uri).toBe(created.uri);
    expect(updated.cid).not.toBe(created.cid);
    const stored = await expectStored(user.client, updated);
    expect(stored).toMatchObject({
      locationType: "geojson-point",
      name: original.name,
      createdAt: original.createdAt,
    });
    expect("description" in stored).toBe(false);
    await expectBlobServed(user.client, user.did, blobIn(stored.location, "blob"), bytes);
    expect(await snapshotCounts(user.client)).toEqual(before);
  });

  it("refuses a stale cid with InvalidSwap and leaves the record as it is", async () => {
    const created = await createLocation(user.context, { ...coordinates, name: unique("Valley") });
    const updated = await updateLocation(user.context, {
      location: { uri: created.uri },
      name: unique("Renamed"),
    });

    const error = await updateLocation(user.context, {
      location: { uri: created.uri, cid: created.cid },
      name: "Stale",
    }).catch((e) => e);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error).toMatchObject({ code: "InvalidSwap" });
    await expectStored(user.client, updated);
  });
});
