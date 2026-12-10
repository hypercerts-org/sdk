import { Client, type LexMap, lexParse } from "@atproto/lex";
import { cidForLex } from "@atproto/lex-cbor";
import { describe, expect, it } from "vitest";
import { createSDKContext } from "../context.js";
import { fakeCgs, ORG } from "../test-utils/fake-cgs.js";
import { CID, DID, fakePds, json } from "../test-utils/fake-pds.js";
import { fakeRepo, HEAD, methods, refTo, writeOf } from "../test-utils/fake-repo.js";
import { createdViaSignatures } from "../test-utils/records.js";
import {
  PartialWriteError,
  RecordAlreadyExistsError,
  RecordResolutionError,
  ServiceAuthError,
  updateOrganization,
  WriteOutcomeUnknownError,
  WriteRejectedError,
} from "./index.js";

const ORGANIZATION = "app.certified.actor.organization";
const LOCATION = "app.certified.location";
const orgUri = `at://${DID}/${ORGANIZATION}/self`;
const existingLocUri = `at://${DID}/${LOCATION}/3k2a4b5c6d7e8`;
const docUri = `at://${DID}/pub.leaflet.document/3doc000000000`;
const OTHER_CID = "bafkreigzfgfbbunqonmdpxcl3bo2yza3b46o6j5epzovhjkpf47vwl6p7i";

const cidOf = async (record: LexMap) =>
  (await cidForLex(lexParse(JSON.stringify(record)))).toString();

const newLocation = {
  lpVersion: "1.0.0",
  srs: "EPSG:4326",
  locationType: "coordinate-decimal",
  location: { uri: "https://example.org/loc" },
};

const baseOrg: LexMap = {
  $type: ORGANIZATION,
  legalName: "Phobjikha Society",
  publicEmail: "hello@example.org",
  organizationType: ["ngo"],
  urls: [{ url: "https://example.org/donate", label: "Donate" }],
  logo: { $type: "org.hypercerts.defs#uri", uri: "https://example.org/logo.png" },
  location: { uri: existingLocUri, cid: CID },
  foundedDate: "2005-01-01T00:00:00.000Z",
  longDescription: { $type: "pub.leaflet.pages.linearDocument", blocks: [] },
  langs: ["en"],
  visibility: "public",
  customExtension: "kept",
  createdAt: "2024-01-01T00:00:00.000Z",
};

describe("updateOrganization", () => {
  it("updates scalar fields with putRecord + swapRecord and preserves Leaflet longDescription, createdAt and open fields", async () => {
    const { context, requests, puts } = fakeRepo({
      records: { [orgUri]: baseOrg },
    });
    const storedCid = await cidOf(baseOrg);

    const res = await updateOrganization(context, {
      organization: { cid: storedCid },
      legalName: "Phobjikha Conservation Society",
      visibility: "unlisted",
      urls: [{ url: "https://example.org/about" }],
    });

    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord", "com.atproto.repo.putRecord"]);
    const [put] = puts;
    expect(put?.rkey).toBe("self");
    expect(put?.swapRecord).toBe(storedCid);
    expect(put?.value).toEqual({
      ...baseOrg,
      legalName: "Phobjikha Conservation Society",
      visibility: "unlisted",
      urls: [{ url: "https://example.org/about" }],
    });
    expect(res).toEqual({ uri: orgUri, cid: put?.cid, created: false });
  });

  it("keeps the stored signatures as they are", async () => {
    const signed: LexMap = { ...baseOrg, signatures: createdViaSignatures };
    const { context, puts } = fakeRepo({ records: { [orgUri]: signed } });

    await updateOrganization(context, { legalName: "Phobjikha Conservation Society" });

    expect(puts[0]?.value.signatures).toEqual(lexParse(JSON.stringify(createdViaSignatures)));
  });

  it("clears optional fields with null while preserving createdAt and open fields", async () => {
    const { context, puts } = fakeRepo({
      records: { [orgUri]: baseOrg },
    });

    const res = await updateOrganization(context, {
      legalName: null,
      publicEmail: null,
      organizationType: null,
      urls: null,
      logo: null,
      location: null,
      additionalLocations: null,
      foundedDate: null,
      longDescription: null,
      langs: null,
      visibility: null,
    });

    expect(puts[0]?.value).toEqual({
      $type: ORGANIZATION,
      customExtension: "kept",
      createdAt: "2024-01-01T00:00:00.000Z",
    });
    expect("location" in res).toBe(false);
    expect("additionalLocations" in res).toBe(false);
    expect("longDescription" in res).toBe(false);
  });

  it("creates the organization at self when absent (both record-only and atomically with new locations)", async () => {
    // Record-only create -> putRecord with swapRecord: null
    const simple = fakeRepo();
    const simpleRes = await updateOrganization(simple.context, {
      legalName: "New Org",
      longDescription: "Plain text description",
    });
    expect(simple.puts[0]?.swapRecord).toBeNull();
    expect(simple.puts[0]?.value).toMatchObject({
      $type: ORGANIZATION,
      legalName: "New Org",
      longDescription: {
        $type: "org.hypercerts.defs#descriptionString",
        value: "Plain text description",
      },
    });
    expect(simpleRes.uri).toBe(orgUri);
    expect(simpleRes.created).toBe(true);

    // With new inline locations -> one atomic applyWrites guarded by swapCommit
    const withLocs = fakeRepo();
    const locsRes = await updateOrganization(withLocs.context, {
      legalName: "Org With Locations",
      location: newLocation,
      additionalLocations: [newLocation],
    });
    expect(methods(withLocs.requests)).toEqual([
      "com.atproto.repo.getRecord",
      "com.atproto.sync.getLatestCommit",
      "com.atproto.repo.getRecord",
      "com.atproto.repo.applyWrites",
    ]);
    expect(withLocs.swapCommits).toEqual([HEAD]);
    expect(withLocs.creates[0]).toHaveLength(3); // 2 locations + organization/self
    expect(withLocs.updates[0]).toHaveLength(0);
    expect(locsRes.created).toBe(true);
    expect(locsRes.location?.created).toBe(true);
    expect(locsRes.additionalLocations).toHaveLength(1);
    expect(locsRes.additionalLocations?.[0]?.created).toBe(true);
  });

  it("updates an existing organization with new locations in one atomic applyWrites guarded by swapCommit", async () => {
    const { context, requests, creates, updates, swapCommits } = fakeRepo({
      records: { [orgUri]: baseOrg },
    });

    const res = await updateOrganization(context, {
      location: newLocation,
      additionalLocations: [newLocation],
    });

    expect(methods(requests)).toEqual([
      "com.atproto.repo.getRecord",
      "com.atproto.sync.getLatestCommit",
      "com.atproto.repo.getRecord",
      "com.atproto.repo.applyWrites",
    ]);
    expect(swapCommits).toEqual([HEAD]);
    expect(creates[0]).toHaveLength(2);
    const updated = writeOf(updates[0] ?? [], ORGANIZATION);
    expect(updated.rkey).toBe("self");
    const [firstLoc, secondLoc] = creates[0] ?? [];
    expect(firstLoc).toBeDefined();
    expect(secondLoc).toBeDefined();
    if (firstLoc && secondLoc) {
      expect(res.location).toEqual({ ...refTo(firstLoc), created: true });
      expect(res.additionalLocations).toEqual([{ ...refTo(secondLoc), created: true }]);
    }
  });

  it("reuses existing location and longDescription URIs via putRecord without reading head", async () => {
    const { context, requests, puts } = fakeRepo({
      records: {
        [orgUri]: baseOrg,
        [existingLocUri]: {
          $type: LOCATION,
          lpVersion: "1.0.0",
          srs: "EPSG:4326",
          locationType: "coordinate-decimal",
          location: { $type: "org.hypercerts.defs#uri", uri: "https://example.org/loc" },
          createdAt: "2024-01-01T00:00:00.000Z",
        },
        [docUri]: { $type: "pub.leaflet.document", title: "About us" },
      },
    });

    const res = await updateOrganization(context, {
      location: { uri: existingLocUri },
      additionalLocations: [],
      longDescription: { uri: docUri },
    });

    expect(methods(requests)).not.toContain("com.atproto.sync.getLatestCommit");
    expect(methods(requests).at(-1)).toBe("com.atproto.repo.putRecord");
    expect(res.location).toMatchObject({ uri: existingLocUri, created: false });
    expect(res.additionalLocations).toEqual([]);
    expect(res.longDescription).toMatchObject({ uri: docUri, created: false });
    expect(puts[0]?.value.longDescription).toMatchObject({
      $type: "com.atproto.repo.strongRef",
      uri: docUri,
    });
  });

  it("validates scalar fields and prepares slots BEFORE uploading logo blob", async () => {
    const logoBlob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });

    // Unreadable location URI fails before uploading logo
    const missingLoc = fakeRepo({ records: { [orgUri]: baseOrg } });
    await expect(
      updateOrganization(missingLoc.context, {
        location: { uri: `at://${DID}/${LOCATION}/3missing00000` },
        logo: logoBlob,
      }),
    ).rejects.toThrow(RecordResolutionError);
    expect(methods(missingLoc.requests)).not.toContain("com.atproto.repo.uploadBlob");

    // Invalid scalar field (bad foundedDate) fails before uploading logo
    const badDate = fakeRepo({ records: { [orgUri]: baseOrg } });
    await expect(
      updateOrganization(badDate.context, {
        foundedDate: "not-a-datetime",
        logo: logoBlob,
      }),
    ).rejects.toThrow(TypeError);
    expect(methods(badDate.requests)).not.toContain("com.atproto.repo.uploadBlob");

    // > 1000 additionalLocations fails offline before any request
    const tooMany = fakeRepo({ records: { [orgUri]: baseOrg } });
    const manyLocs = Array.from({ length: 1001 }, (_, i) => ({
      uri: `at://${DID}/${LOCATION}/3loc${String(i).padStart(9, "0")}`,
    }));
    await expect(
      updateOrganization(tooMany.context, {
        additionalLocations: manyLocs,
        logo: logoBlob,
      }),
    ).rejects.toThrow(TypeError);
    expect(tooMany.requests).toHaveLength(0);

    // Valid logo upload succeeds
    const valid = fakeRepo({ records: { [orgUri]: baseOrg } });
    await updateOrganization(valid.context, { logo: logoBlob });
    expect(valid.puts[0]?.value.logo).toMatchObject({ $type: "org.hypercerts.defs#smallImage" });
  });

  it("enforces organization.cid (stale, or given when no organization exists) and converts a lost first-time creation race into a retryable InvalidSwap", async () => {
    const logoBlob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    const existing = fakeRepo({ records: { [orgUri]: baseOrg } });

    const staleErr = await updateOrganization(existing.context, {
      organization: { cid: OTHER_CID },
      logo: logoBlob,
    }).catch((e: unknown) => e);
    expect(staleErr).toBeInstanceOf(WriteRejectedError);
    expect((staleErr as WriteRejectedError).code).toBe("InvalidSwap");
    expect((staleErr as WriteRejectedError).attempted).toEqual([]);
    expect(methods(existing.requests)).toEqual(["com.atproto.repo.getRecord"]);

    // A cid given when the organization does not exist is refused too, not created.
    const absent = fakeRepo();
    const absentErr = await updateOrganization(absent.context, {
      organization: { cid: CID },
      logo: logoBlob,
    }).catch((e: unknown) => e);
    expect(absentErr).toBeInstanceOf(WriteRejectedError);
    expect(absentErr).toMatchObject({ status: 400, code: "InvalidSwap", attempted: [] });
    expect((absentErr as WriteRejectedError).message).toContain(
      `does not exist, but input.organization.cid was ${CID}, so nothing was written`,
    );
    expect((absentErr as WriteRejectedError).message).toContain(
      "Leave out input.organization to create it",
    );
    expect(methods(absent.requests)).toEqual(["com.atproto.repo.getRecord"]);

    const raced = fakeRepo({
      putRecord: () => json(400, { error: "InvalidSwap", message: "Record already exists" }),
    });
    const raceErr = await updateOrganization(raced.context, { legalName: "Raced" }).catch(
      (e: unknown) => e,
    );
    expect(raceErr).toBeInstanceOf(WriteRejectedError);
    expect(raceErr).not.toBeInstanceOf(RecordAlreadyExistsError);
    expect((raceErr as WriteRejectedError).code).toBe("InvalidSwap");
  });

  it("says the blobs were already uploaded when a new location's blob was uploaded and the later read fails", async () => {
    let uploaded = false;
    const { context, puts } = fakeRepo({
      records: { [orgUri]: baseOrg },
      onRequest: (method) => {
        if (method === "com.atproto.repo.uploadBlob") uploaded = true;
        else if (method === "com.atproto.repo.getRecord" && uploaded) {
          throw new TypeError("fetch failed");
        }
      },
    });

    // No `logo`: the only upload is the blob of the new location.
    const error = await updateOrganization(context, {
      location: {
        ...newLocation,
        location: { blob: new Blob([new Uint8Array([1, 2, 3])], { type: "application/geo+json" }) },
      },
    }).catch((err: unknown) => err);

    expect(error).toBeInstanceOf(RecordResolutionError);
    expect((error as Error).message).toMatch(/nothing was written \(the blobs it uploaded/);
    expect((error as Error).message).not.toMatch(/uploaded or written/);
    expect(puts).toHaveLength(0);
  });

  it("handles concurrent creation between Read 1 and Read 2: updates the organization that appeared", async () => {
    const logoBlob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });

    // Org didn't exist on Read 1, appeared before Read 2 -> updates it with swapRecord
    const records: Record<string, LexMap> = {};
    const unpinned = fakeRepo({
      records,
      onRequest: (method) => {
        if (method === "com.atproto.repo.uploadBlob") {
          records[orgUri] = baseOrg;
        }
      },
    });
    const merged = await updateOrganization(unpinned.context, { logo: logoBlob });
    expect(merged.created).toBe(false);
    expect(unpinned.puts[0]?.swapRecord).toBe(await cidOf(baseOrg));
    expect(unpinned.puts[0]?.value.legalName).toBe("Phobjikha Society");
  });

  it("fails with InvalidSwap after the upload, naming the blobs, when the organization with the given cid is removed meanwhile", async () => {
    const logoBlob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    const records: Record<string, LexMap> = { [orgUri]: baseOrg };
    const { context, puts } = fakeRepo({
      records,
      onRequest: (method) => {
        if (method === "com.atproto.repo.uploadBlob") delete records[orgUri];
      },
    });

    const error = await updateOrganization(context, {
      organization: { cid: await cidOf(baseOrg) },
      logo: logoBlob,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect(error).toMatchObject({ status: 400, code: "InvalidSwap", attempted: [] });
    expect((error as Error).message).toMatch(/does not exist, but input\.organization\.cid was/);
    expect((error as Error).message).toMatch(
      /blobs uploaded earlier in this call are not rolled back/,
    );
    expect((error as Error).message).toMatch(/Leave out input\.organization to create it\./);
    expect(puts).toHaveLength(0);
  });

  it("rejects empty input, unknown fields, malformed/unreadable stored org, and unauthenticated client", async () => {
    const { context, requests } = fakeRepo({
      records: { [orgUri]: { $type: ORGANIZATION, langs: ["a", "b", "c", "d"] } },
    });

    await expect(updateOrganization(context, {})).rejects.toThrow(TypeError);
    await expect(updateOrganization(context, { organization: { cid: CID } })).rejects.toThrow(
      TypeError,
    );
    await expect(
      updateOrganization(context, { legalName: "A", extra: true } as never),
    ).rejects.toThrow(TypeError);
    // The target is a strict `{ cid }` with a CID string; `null` (create-only) and the old flat
    // `expectedCid` are no longer accepted.
    for (const bad of [
      { organization: { cid: "not-a-cid" } },
      { organization: {} },
      { organization: { cid: CID, extra: 1 } },
      { organization: null },
      { organization: CID },
      { expectedCid: CID },
      { expectedCid: null },
    ]) {
      await expect(
        updateOrganization(context, { legalName: "A", ...bad } as never),
      ).rejects.toThrow(TypeError);
    }
    expect(requests).toHaveLength(0);

    const malformed = await updateOrganization(context, { legalName: "Fix" }).catch(
      (e: unknown) => e,
    );
    expect(malformed).toBeInstanceOf(RecordResolutionError);
    expect((malformed as RecordResolutionError).reason).toBe("invalid");

    const unavailable = fakePds(() => json(503, { error: "UpstreamFailure" }));
    const unavail = await updateOrganization(unavailable.context, { legalName: "Fix" }).catch(
      (e: unknown) => e,
    );
    expect(unavail).toBeInstanceOf(RecordResolutionError);
    expect((unavail as RecordResolutionError).reason).toBe("unavailable");

    await expect(
      updateOrganization(createSDKContext({ client: new Client("https://pds.test") }), {
        legalName: "Org",
      }),
    ).rejects.toThrow(/not authenticated/);
  });

  it("updates and creates an organization through CGS, surfacing ServiceAuthError and PartialWriteError", async () => {
    const orgSelfUri = `at://${ORG}/${ORGANIZATION}/self`;
    const storedCid = await cidOf(baseOrg);

    // Update existing via putRecord + swapRecord
    const existing = fakeCgs({ records: { [orgSelfUri]: baseOrg } });
    const updated = await updateOrganization(
      existing.context,
      { organization: { cid: storedCid }, legalName: "Updated Org" },
      { repo: ORG },
    );
    expect(updated.uri).toBe(orgSelfUri);
    expect(existing.requests[0]?.method).toBe("app.certified.group.repo.putRecord");
    expect((existing.requests[0]?.body as { swapRecord?: string } | undefined)?.swapRecord).toBe(
      storedCid,
    );

    // Create absent via createRecord
    const absent = fakeCgs();
    await updateOrganization(absent.context, { legalName: "Fresh Org" }, { repo: ORG });
    expect(absent.requests[0]?.method).toBe("app.certified.group.repo.createRecord");

    // PartialWriteError when new location lands and organization putRecord fails
    const partial = fakeCgs({
      records: { [orgSelfUri]: baseOrg },
      answer: (req) =>
        req.method === "app.certified.group.repo.putRecord"
          ? json(400, { error: "InvalidSwap", message: "stale" })
          : undefined,
    });
    await expect(
      updateOrganization(partial.context, { location: newLocation }, { repo: ORG }),
    ).rejects.toThrow(PartialWriteError);

    // ServiceAuthError
    const authFail = fakeCgs({
      records: { [orgSelfUri]: baseOrg },
      refuseServiceAuth: () => json(401, { error: "AuthRequired", message: "denied" }),
    });
    await expect(
      updateOrganization(authFail.context, { legalName: "Fail" }, { repo: ORG }),
    ).rejects.toThrow(ServiceAuthError);
  });

  it("handles WriteOutcomeUnknownError advice, CGS first-time create PartialWriteError, >10 organizationType before upload, and undefined URL labels", async () => {
    // 1. First-time create 500 -> WriteOutcomeUnknownError must NOT say calling again is safe.
    const unknown = fakeRepo({
      putRecord: () => json(500, { error: "InternalServerError", message: "boom" }),
    });
    const unknownErr = await updateOrganization(unknown.context, { legalName: "Org" }).catch(
      (e: unknown) => e,
    );
    expect(unknownErr).toBeInstanceOf(WriteOutcomeUnknownError);
    expect((unknownErr as Error).message).not.toMatch(/calling .* again is safe/i);
    expect((unknownErr as Error).message).toMatch(/apply the change to it a second time/);

    // 2. CGS first-time create with new location where organization/self loses race -> PartialWriteError(failure: RecordAlreadyExistsError)
    const orgSelfUri = `at://${ORG}/${ORGANIZATION}/self`;
    const cgsPartial = fakeCgs({
      answer: (req) => {
        if (
          req.method === "app.certified.group.repo.createRecord" &&
          (req.body as { collection?: string } | undefined)?.collection === ORGANIZATION
        ) {
          cgsPartial.store.set(orgSelfUri, { cid: OTHER_CID, value: baseOrg });
          return json(502, { error: "UpstreamFailure", message: "upstream failed" });
        }
        return undefined;
      },
    });
    const partialErr = await updateOrganization(
      cgsPartial.context,
      { location: newLocation },
      { repo: ORG },
    ).catch((e: unknown) => e);
    expect(partialErr).toBeInstanceOf(PartialWriteError);
    expect((partialErr as PartialWriteError).written).toHaveLength(1);
    expect((partialErr as PartialWriteError).failure).toBeInstanceOf(RecordAlreadyExistsError);

    // 3. >10 organizationType + logo Blob rejects BEFORE uploading logo
    const logoBlob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    const tooManyTypes = fakeRepo();
    await expect(
      updateOrganization(tooManyTypes.context, {
        organizationType: Array.from({ length: 11 }, (_, i) => `type-${i}`),
        logo: logoBlob,
      }),
    ).rejects.toThrow(TypeError);
    expect(methods(tooManyTypes.requests)).not.toContain("com.atproto.repo.uploadBlob");

    // 4. urls with explicit `label: undefined` strips `label` cleanly
    const urlsRepo = fakeRepo({ records: { [orgUri]: baseOrg } });
    await updateOrganization(urlsRepo.context, {
      urls: [{ url: "https://example.org/a", label: undefined }],
    });
    const writtenUrls = urlsRepo.puts[0]?.value.urls as Record<string, unknown>[];
    expect(writtenUrls).toEqual([{ url: "https://example.org/a" }]);
    expect("label" in (writtenUrls[0] ?? {})).toBe(false);
  });
});
