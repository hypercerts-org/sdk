import { beforeAll, describe, expect, it } from "vitest";
import { createActivity } from "../src/activity/index.js";
import { updateProfile } from "../src/actor/index.js";
import {
  addActivityToCollection,
  createCollection,
  updateCollection,
} from "../src/collection/index.js";
import { createSDKContext } from "../src/index.js";
import { rights, unique } from "./fixtures.js";
import {
  collections,
  defined,
  expectReferencesResolve,
  expectStored,
  type Ref,
} from "./records.js";
import { type Account, loginAs } from "./session.js";
import { expectOneVerifiedCreatedVia, newSigner } from "./signing.js";

let user: Account;
beforeAll(async () => {
  user = await loginAs("user1");
});

const refOnly = ({ uri, cid }: Ref): Ref => ({ uri, cid });

async function signingContext() {
  const { signer, didKey } = await newSigner();
  return { context: createSDKContext({ client: user.client, signer }), didKey };
}

describe("records written with a signer", () => {
  it("are stored with a createdVia that verifies, and references hold the signed CIDs", async () => {
    const { context, didKey } = await signingContext();

    const result = await createActivity(context, {
      title: unique("E2E signed activity"),
      shortDescription: "Planting native trees",
      rights,
    });

    // `expectStored` checks the PDS stored the version whose CID the SDK computed, signature
    // bytes included; the references inside the Activity must then resolve to the signed Rights.
    const activity = await expectStored(user.client, refOnly(result));
    const [rightsRef] = await expectReferencesResolve(user.client, activity);
    expect(rightsRef).toEqual(refOnly(defined(result.rights)));
    await expectOneVerifiedCreatedVia(activity, user.did, didKey);
    await expectOneVerifiedCreatedVia(
      await expectStored(user.client, defined(rightsRef)),
      user.did,
      didKey,
    );
  });

  it("replace the createdVia of an earlier version when a record is updated", async () => {
    const first = await signingContext();
    const second = await signingContext();
    const created = await createCollection(first.context, {
      type: "portfolio",
      title: unique("E2E signed collection"),
    });
    const existing = await createActivity(user.context, {
      title: unique("E2E activity"),
      shortDescription: "Planting native trees",
    });

    await expectOneVerifiedCreatedVia(
      await expectStored(user.client, created),
      user.did,
      first.didKey,
    );
    const updated = await addActivityToCollection(second.context, {
      collection: { uri: created.uri },
      activity: { uri: existing.uri },
    });

    const stored = await expectStored(user.client, refOnly(updated));
    await expectOneVerifiedCreatedVia(stored, user.did, second.didKey);
  });

  it("replace the createdVia of an earlier version when a record is updated in place", async () => {
    const first = await signingContext();
    const second = await signingContext();
    const created = await createCollection(first.context, {
      type: "portfolio",
      title: unique("E2E signed collection"),
    });

    const updated = await updateCollection(second.context, {
      collection: { uri: created.uri },
      title: unique("E2E retitled collection"),
    });

    const stored = await expectStored(user.client, refOnly(updated));
    await expectOneVerifiedCreatedVia(stored, user.did, second.didKey);
  });

  it("replace the createdVia of an earlier version when the profile is updated", async () => {
    const first = await signingContext();
    const second = await signingContext();
    // An account has one profile, so one left by an earlier test is removed first (plain setup).
    await user.client.deleteRecord(collections.profile, "self");
    await updateProfile(first.context, { displayName: unique("Alice") });

    const updated = await updateProfile(second.context, { displayName: unique("Alice B.") });

    const stored = await expectStored(user.client, refOnly(updated));
    await expectOneVerifiedCreatedVia(stored, user.did, second.didKey);
    await user.client.deleteRecord(collections.profile, "self");
  });
});
