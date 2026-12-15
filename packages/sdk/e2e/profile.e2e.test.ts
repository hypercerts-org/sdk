import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createProfile,
  ProfileAlreadyExistsError,
  updateProfile,
  WriteRejectedError,
} from "../src/actor/index.js";
import { PNG, png, unique } from "./fixtures.js";
import { blobIn, collections, defined, expectBlobServed, expectStored } from "./records.js";
import { type Account, loginAs } from "./session.js";

let user: Account;
beforeAll(async () => {
  user = await loginAs("user1");
});

// An account has one profile, at the key `self`, so a profile left by an earlier test or run would
// make every later `createProfile` fail. Deleting with the raw client is plain setup here, so these
// tests do not depend on `deleteProfile`.
beforeEach(async () => {
  await user.client.deleteRecord(collections.profile, "self");
});

describe("createProfile", () => {
  it("stores the profile at `self` with the CID the PDS reports", async () => {
    const input = {
      displayName: unique("Alice"),
      description: "Planting trees.",
      langs: ["en"],
      website: "https://example.org",
    };

    const ref = await createProfile(user.context, {
      ...input,
      banner: "https://example.org/banner.png",
    });

    expect(ref.uri).toBe(`at://${user.did}/${collections.profile}/self`);
    expect(await expectStored(user.client, ref)).toMatchObject({
      ...input,
      banner: { $type: "org.hypercerts.defs#uri", uri: "https://example.org/banner.png" },
    });
  });

  it("stores Blob images as blobs the PDS serves", async () => {
    const ref = await createProfile(user.context, { avatar: png(), banner: png() });

    const stored = await expectStored(user.client, ref);
    expect(stored.avatar).toMatchObject({ $type: "org.hypercerts.defs#smallImage" });
    expect(stored.banner).toMatchObject({ $type: "org.hypercerts.defs#largeImage" });
    await expectBlobServed(user.client, user.did, blobIn(stored.avatar, "image"), PNG);
    await expectBlobServed(user.client, user.did, blobIn(stored.banner, "image"), PNG);
  });

  it("refuses to overwrite: a second call throws ProfileAlreadyExistsError and the first profile stays", async () => {
    const first = await createProfile(user.context, { displayName: unique("First") });

    const error = await createProfile(user.context, { displayName: "Second" }).catch((e) => e);

    expect(error).toBeInstanceOf(ProfileAlreadyExistsError);
    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error).toMatchObject({ status: 400, code: "InvalidSwap" });
    await expectStored(user.client, first);
  });

  it("lets exactly one of two simultaneous calls create the profile", async () => {
    const results = await Promise.allSettled([
      createProfile(user.context, { displayName: unique("One") }),
      createProfile(user.context, { displayName: unique("Two") }),
    ]);

    const created = results.filter((result) => result.status === "fulfilled");
    const refused = results.filter((result) => result.status === "rejected");
    expect(created).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect(refused[0]?.reason).toBeInstanceOf(ProfileAlreadyExistsError);
    await expectStored(user.client, defined(created[0]).value);
  });
});

describe("updateProfile", () => {
  it("upserts when absent, patches/clears fields preserving untouched ones, uploads blobs, and enforces profile.cid", async () => {
    // Creates the profile when absent (no target)
    const created = await updateProfile(user.context, {
      displayName: unique("Alice"),
      description: "Original bio",
      pronouns: "she/her",
      langs: ["en"],
    });
    expect(created.created).toBe(true);
    const storedAfterCreate = await expectStored(user.client, created);
    expect(storedAfterCreate).toMatchObject({
      description: "Original bio",
      pronouns: "she/her",
      langs: ["en"],
    });

    // Patches displayName & uploads avatar while clearing pronouns and preserving description/langs/createdAt
    const updated = await updateProfile(user.context, {
      profile: { cid: created.cid },
      displayName: unique("Alice Updated"),
      pronouns: null,
      avatar: png(),
    });
    expect(updated.created).toBe(false);
    const storedAfterUpdate = await expectStored(user.client, updated);
    expect(storedAfterUpdate).toMatchObject({
      description: "Original bio",
      langs: ["en"],
      createdAt: storedAfterCreate.createdAt,
    });
    expect("pronouns" in storedAfterUpdate).toBe(false);
    await expectBlobServed(user.client, user.did, blobIn(storedAfterUpdate.avatar, "image"), PNG);

    // Stale profile.cid fails with InvalidSwap
    const staleError = await updateProfile(user.context, {
      profile: { cid: created.cid },
      displayName: "Should fail",
    }).catch((err: unknown) => err);
    expect(staleError).toBeInstanceOf(WriteRejectedError);
    expect((staleError as WriteRejectedError).code).toBe("InvalidSwap");
  });
});
