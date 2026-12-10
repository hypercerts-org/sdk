import { Client, type LexMap, lexParse } from "@atproto/lex";
import { cidForLex } from "@atproto/lex-cbor";
import { describe, expect, it } from "vitest";
import { createSDKContext } from "../context.js";
import { fakeCgs, ORG } from "../test-utils/fake-cgs.js";
import { CID, DID, fakePds, json } from "../test-utils/fake-pds.js";
import { fakeRepo, methods } from "../test-utils/fake-repo.js";
import { createdViaSignatures } from "../test-utils/records.js";
import {
  RecordAlreadyExistsError,
  RecordResolutionError,
  ServiceAuthError,
  updateProfile,
  WriteOutcomeUnknownError,
  WriteRejectedError,
} from "./index.js";

const PROFILE = "app.certified.actor.profile";
const profileUri = `at://${DID}/${PROFILE}/self`;
const OTHER_CID = "bafkreigzfgfbbunqonmdpxcl3bo2yza3b46o6j5epzovhjkpf47vwl6p7i";

const cidOf = async (record: LexMap) =>
  (await cidForLex(lexParse(JSON.stringify(record)))).toString();

const baseProfile: LexMap = {
  $type: PROFILE,
  displayName: "Alice",
  description: "Planting trees.",
  pronouns: "she/her",
  langs: ["en"],
  website: "https://example.org",
  avatar: { $type: "org.hypercerts.defs#uri", uri: "https://example.org/avatar.png" },
  banner: { $type: "org.hypercerts.defs#uri", uri: "https://example.org/banner.png" },
  customField: "kept",
  createdAt: "2024-01-01T00:00:00.000Z",
};

describe("updateProfile", () => {
  it("updates an existing profile with putRecord + swapRecord and preserves untouched fields", async () => {
    const { context, requests, puts } = fakeRepo({
      records: { [profileUri]: baseProfile },
    });
    const storedCid = await cidOf(baseProfile);

    const ref = await updateProfile(context, {
      profile: { cid: storedCid },
      displayName: "Alice B.",
      langs: ["en", "sv"],
    });

    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord", "com.atproto.repo.putRecord"]);
    expect(puts).toHaveLength(1);
    const [put] = puts;
    expect(put?.rkey).toBe("self");
    expect(put?.swapRecord).toBe(storedCid);
    expect(put?.value).toEqual({
      ...baseProfile,
      displayName: "Alice B.",
      langs: ["en", "sv"],
    });
    expect(ref).toEqual({ uri: profileUri, cid: put?.cid, created: false });
  });

  it("keeps the stored signatures as they are", async () => {
    const signed: LexMap = { ...baseProfile, signatures: createdViaSignatures };
    const { context, puts } = fakeRepo({ records: { [profileUri]: signed } });

    await updateProfile(context, { displayName: "Alice B." });

    expect(puts[0]?.value.signatures).toEqual(lexParse(JSON.stringify(createdViaSignatures)));
  });

  it("clears optional fields with null while preserving createdAt and open fields", async () => {
    const { context, puts } = fakeRepo({
      records: { [profileUri]: baseProfile },
    });

    await updateProfile(context, {
      displayName: null,
      description: null,
      pronouns: null,
      langs: null,
      website: null,
      avatar: null,
      banner: null,
    });

    const value = puts[0]?.value ?? {};
    expect(value).toEqual({
      $type: PROFILE,
      customField: "kept",
      createdAt: "2024-01-01T00:00:00.000Z",
    });
  });

  it("creates the profile at self with swapRecord: null when absent and no profile target is given", async () => {
    const { context, requests, puts } = fakeRepo();

    const ref = await updateProfile(context, {
      displayName: "Brand New",
      website: "https://example.org",
    });

    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord", "com.atproto.repo.putRecord"]);
    const [put] = puts;
    expect(put?.rkey).toBe("self");
    expect(put?.swapRecord).toBeNull();
    expect(put?.value).toMatchObject({
      $type: PROFILE,
      displayName: "Brand New",
      website: "https://example.org",
    });
    expect(typeof put?.value.createdAt).toBe("string");
    expect(ref).toEqual({ uri: profileUri, cid: put?.cid, created: true });
  });

  it("reports `created: false` when another writer created the profile after the first read", async () => {
    // The profile is absent on the first read and present on the read after the upload, so the
    // call updates it.
    const records: Record<string, LexMap> = {};
    const { context, puts } = fakeRepo({
      records,
      onRequest: (method) => {
        if (method === "com.atproto.repo.uploadBlob") records[profileUri] = baseProfile;
      },
    });

    const result = await updateProfile(context, {
      avatar: new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }),
    });

    expect(puts[0]?.swapRecord).toBe(await cidOf(baseProfile));
    expect(result).toEqual({ uri: profileUri, cid: puts[0]?.cid, created: false });
  });

  it("uploads avatar and banner blobs after preview validation and handles concurrent edits on re-read", async () => {
    const avatarBlob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    const bannerBlob = new Blob([new Uint8Array([4, 5, 6])], { type: "image/webp" });
    const storedCid = await cidOf(baseProfile);

    // A pinned profile.cid rejects a concurrent change during the upload with InvalidSwap.
    const pinnedRecords: Record<string, LexMap> = { [profileUri]: baseProfile };
    const pinned = fakeRepo({
      records: pinnedRecords,
      onRequest: (method) => {
        if (method === "com.atproto.repo.uploadBlob") {
          pinnedRecords[profileUri] = { ...baseProfile, displayName: "Concurrent" };
        }
      },
    });
    const pinnedErr = await updateProfile(pinned.context, {
      profile: { cid: storedCid },
      avatar: avatarBlob,
    }).catch((err: unknown) => err);
    expect(pinnedErr).toBeInstanceOf(WriteRejectedError);
    expect((pinnedErr as WriteRejectedError).code).toBe("InvalidSwap");
    expect(pinned.puts).toHaveLength(0);

    // Unpinned update preserves concurrent edit made while uploading blobs.
    const unpinnedRecords: Record<string, LexMap> = { [profileUri]: baseProfile };
    const unpinned = fakeRepo({
      records: unpinnedRecords,
      onRequest: (method) => {
        if (method === "com.atproto.repo.uploadBlob") {
          unpinnedRecords[profileUri] = { ...baseProfile, displayName: "Concurrent" };
        }
      },
    });
    await updateProfile(unpinned.context, { avatar: avatarBlob, banner: bannerBlob });
    expect(methods(unpinned.requests)).toEqual([
      "com.atproto.repo.getRecord",
      "com.atproto.repo.uploadBlob",
      "com.atproto.repo.uploadBlob",
      "com.atproto.repo.getRecord",
      "com.atproto.repo.putRecord",
    ]);
    expect(unpinned.puts[0]?.value.displayName).toBe("Concurrent");
    expect(unpinned.puts[0]?.value.avatar).toMatchObject({
      $type: "org.hypercerts.defs#smallImage",
    });
    expect(unpinned.puts[0]?.value.banner).toMatchObject({
      $type: "org.hypercerts.defs#largeImage",
    });
  });

  it("says the blobs were already uploaded when the read after uploading fails", async () => {
    let uploaded = false;
    const { context, puts } = fakeRepo({
      records: { [profileUri]: baseProfile },
      onRequest: (method) => {
        if (method === "com.atproto.repo.uploadBlob") uploaded = true;
        else if (method === "com.atproto.repo.getRecord" && uploaded) {
          throw new TypeError("fetch failed");
        }
      },
    });

    const error = await updateProfile(context, {
      avatar: new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }),
    }).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(RecordResolutionError);
    expect((error as Error).message).toMatch(/nothing was written \(the blobs it uploaded/);
    expect((error as Error).message).not.toMatch(/uploaded or written/);
    expect(puts).toHaveLength(0);
  });

  it("enforces profile.cid (stale, or given when no profile exists) before uploading blobs", async () => {
    const avatarBlob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    const storedCid = await cidOf(baseProfile);

    // Stale CID
    const stale = fakeRepo({ records: { [profileUri]: baseProfile } });
    const staleErr = await updateProfile(stale.context, {
      profile: { cid: OTHER_CID },
      avatar: avatarBlob,
    }).catch((err: unknown) => err);
    expect(staleErr).toBeInstanceOf(WriteRejectedError);
    expect((staleErr as WriteRejectedError).code).toBe("InvalidSwap");
    expect((staleErr as WriteRejectedError).attempted).toEqual([]);
    expect((staleErr as WriteRejectedError).message).toContain(
      `no longer has the version (CID ${OTHER_CID}) that was given (current CID is ${storedCid}), so nothing was written`,
    );
    expect(methods(stale.requests)).toEqual(["com.atproto.repo.getRecord"]);

    // A cid given when the profile does not exist is refused too, not created.
    const absent = fakeRepo();
    const absentErr = await updateProfile(absent.context, {
      profile: { cid: CID },
      avatar: avatarBlob,
    }).catch((err: unknown) => err);
    expect(absentErr).toBeInstanceOf(WriteRejectedError);
    expect((absentErr as WriteRejectedError).code).toBe("InvalidSwap");
    expect((absentErr as WriteRejectedError).message).toContain(
      `does not exist, but input.profile.cid was ${CID}, so nothing was written`,
    );
    expect((absentErr as WriteRejectedError).message).toContain(
      "Leave out input.profile to create it",
    );
    expect((absentErr as WriteRejectedError).attempted).toEqual([]);
    expect(methods(absent.requests)).toEqual(["com.atproto.repo.getRecord"]);
  });

  it("reports a lost first-time creation race as retryable WriteRejectedError(InvalidSwap), not RecordAlreadyExistsError", async () => {
    const { context } = fakeRepo({
      putRecord: () => json(400, { error: "InvalidSwap", message: "Record already exists" }),
    });

    const err = await updateProfile(context, { displayName: "Raced" }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(WriteRejectedError);
    expect(err).not.toBeInstanceOf(RecordAlreadyExistsError);
    expect((err as WriteRejectedError).code).toBe("InvalidSwap");
  });

  it("rejects invalid scalar fields and URLs before uploading blobs", async () => {
    const avatarBlob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    const { context, requests } = fakeRepo({ records: { [profileUri]: baseProfile } });

    await expect(
      updateProfile(context, {
        langs: ["en", "sv", "de", "fr"], // max 3
        avatar: avatarBlob,
      }),
    ).rejects.toThrow(TypeError);

    await expect(
      updateProfile(context, {
        website: "not a valid uri",
        avatar: avatarBlob,
      }),
    ).rejects.toThrow(TypeError);

    await expect(
      updateProfile(context, {
        banner: "not a valid uri",
        avatar: avatarBlob,
      }),
    ).rejects.toThrow(TypeError);

    expect(methods(requests)).not.toContain("com.atproto.repo.uploadBlob");
  });

  it("rejects empty input, unknown fields, an invalid profile target, disallowed MIME, malformed/unreadable stored profile, and unauthenticated client", async () => {
    const { context, requests } = fakeRepo({
      records: { [profileUri]: { $type: PROFILE, langs: ["a", "b", "c", "d"] } }, // invalid stored
    });

    await expect(updateProfile(context, {})).rejects.toThrow(TypeError);
    await expect(updateProfile(context, { profile: { cid: CID } })).rejects.toThrow(TypeError);
    await expect(
      updateProfile(context, { displayName: "A", unknownField: 1 } as never),
    ).rejects.toThrow(TypeError);
    // The target is a strict `{ cid }` with a CID string; `null` (create-only) and the old flat
    // `expectedCid` are no longer accepted.
    for (const bad of [
      { profile: { cid: "not-a-cid" } },
      { profile: {} },
      { profile: { cid: CID, extra: 1 } },
      { profile: null },
      { profile: CID },
      { expectedCid: CID },
      { expectedCid: null },
    ]) {
      await expect(updateProfile(context, { displayName: "A", ...bad } as never)).rejects.toThrow(
        TypeError,
      );
    }
    await expect(
      updateProfile(context, { avatar: new Blob(["hi"], { type: "text/plain" }) }),
    ).rejects.toThrow(TypeError);
    expect(requests).toHaveLength(0);

    // Malformed stored record -> RecordResolutionError("invalid")
    const invalidErr = await updateProfile(context, { displayName: "Fix" }).catch(
      (e: unknown) => e,
    );
    expect(invalidErr).toBeInstanceOf(RecordResolutionError);
    expect((invalidErr as RecordResolutionError).reason).toBe("invalid");

    // 503 during read -> RecordResolutionError("unavailable") (never treated as absent!)
    const unavailable = fakePds(() =>
      json(503, { error: "UpstreamFailure", message: "try again" }),
    );
    const unavailErr = await updateProfile(unavailable.context, { displayName: "Fix" }).catch(
      (e: unknown) => e,
    );
    expect(unavailErr).toBeInstanceOf(RecordResolutionError);
    expect((unavailErr as RecordResolutionError).reason).toBe("unavailable");

    // Unauthenticated client
    await expect(
      updateProfile(createSDKContext({ client: new Client("https://pds.test") }), {
        displayName: "Alice",
      }),
    ).rejects.toThrow(/not authenticated/);
  });

  it("updates and creates an organization profile through CGS and surfaces ServiceAuthError", async () => {
    const orgProfileUri = `at://${ORG}/${PROFILE}/self`;
    const storedCid = await cidOf(baseProfile);

    // Existing org profile -> putRecord with swapRecord
    const existing = fakeCgs({ records: { [orgProfileUri]: baseProfile } });
    const updated = await updateProfile(
      existing.context,
      { profile: { cid: storedCid }, displayName: "Org Name" },
      { repo: ORG },
    );
    expect(updated.uri).toBe(orgProfileUri);
    expect(existing.requests).toHaveLength(1);
    expect(existing.requests[0]?.method).toBe("app.certified.group.repo.putRecord");
    expect((existing.requests[0]?.body as { swapRecord?: string } | undefined)?.swapRecord).toBe(
      storedCid,
    );

    // Absent org profile -> createRecord
    const absent = fakeCgs();
    const created = await updateProfile(absent.context, { displayName: "New Org" }, { repo: ORG });
    expect(created.uri).toBe(orgProfileUri);
    expect(absent.requests[0]?.method).toBe("app.certified.group.repo.createRecord");

    // ServiceAuthError
    const authFail = fakeCgs({
      records: { [orgProfileUri]: baseProfile },
      refuseServiceAuth: () => json(401, { error: "AuthRequired", message: "denied" }),
    });
    await expect(
      updateProfile(authFail.context, { displayName: "Fail" }, { repo: ORG }),
    ).rejects.toThrow(ServiceAuthError);
  });

  it("does not claim retry is safe on WriteOutcomeUnknownError, normalizes CGS creation race to InvalidSwap, and classifies 403 read as invalid", async () => {
    // 1. First-time create 500 -> WriteOutcomeUnknownError must NOT say calling again is safe.
    const unknown = fakeRepo({
      putRecord: () => json(500, { error: "InternalServerError", message: "boom" }),
    });
    const unknownErr = await updateProfile(unknown.context, { displayName: "Alice" }).catch(
      (e: unknown) => e,
    );
    expect(unknownErr).toBeInstanceOf(WriteOutcomeUnknownError);
    expect((unknownErr as Error).message).not.toMatch(/calling .* again is safe/i);
    expect((unknownErr as Error).message).toMatch(/apply the change to it a second time/);

    // 2. CGS concurrent creation race (caught via 502 read-back) -> WriteRejectedError(code: "InvalidSwap")
    const orgProfileUri = `at://${ORG}/${PROFILE}/self`;
    const cgsRaced = fakeCgs({
      answer: (req) => {
        if (req.method === "app.certified.group.repo.createRecord") {
          cgsRaced.store.set(orgProfileUri, { cid: OTHER_CID, value: baseProfile });
          return json(502, { error: "UpstreamFailure", message: "upstream failed" });
        }
        return undefined;
      },
    });
    const raceErr = await updateProfile(
      cgsRaced.context,
      { displayName: "Raced" },
      { repo: ORG },
    ).catch((e: unknown) => e);
    expect(raceErr).toBeInstanceOf(WriteRejectedError);
    expect(raceErr).not.toBeInstanceOf(RecordAlreadyExistsError);
    expect((raceErr as WriteRejectedError).code).toBe("InvalidSwap");

    // 3. Non-RecordNotFound 403 during read -> RecordResolutionError("invalid"), never treated as absent
    const forbidden = fakePds(() => json(403, { error: "Forbidden", message: "denied" }));
    const forbiddenErr = await updateProfile(forbidden.context, { displayName: "Fix" }).catch(
      (e: unknown) => e,
    );
    expect(forbiddenErr).toBeInstanceOf(RecordResolutionError);
    expect((forbiddenErr as RecordResolutionError).reason).toBe("invalid");
  });
});
