import * as acknowledgement from "@hypercerts-org/lexicon/org/hypercerts/context/acknowledgement";
import * as attachment from "@hypercerts-org/lexicon/org/hypercerts/context/attachment";
import * as evaluation from "@hypercerts-org/lexicon/org/hypercerts/context/evaluation";
import * as measurement from "@hypercerts-org/lexicon/org/hypercerts/context/measurement";
import * as defs from "@hypercerts-org/lexicon/org/hypercerts/defs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createActivity } from "../src/activity/index.js";
import { uploadBlob } from "../src/blob/index.js";
import {
  createAcknowledgement,
  createAttachment,
  createEvaluation,
  createMeasurement,
  updateAcknowledgement,
  updateAttachment,
  updateEvaluation,
  updateMeasurement,
  WriteRejectedError,
} from "../src/context-records/index.js";
import { readE2eEnv } from "./env.js";
import { coordinates, PNG, unique } from "./fixtures.js";
import { redirectPlcDirectory } from "./plc.js";
import {
  blobIn,
  collections,
  countRecords,
  defined,
  deleteStored,
  expectBlobServed,
  expectReferencesResolve,
  expectStored,
  type Ref,
} from "./records.js";
import { type Account, loginAs } from "./session.js";

const contexts = {
  attachment: attachment.main.$type,
  measurement: measurement.main.$type,
  evaluation: evaluation.main.$type,
  acknowledgement: acknowledgement.main.$type,
} as const;

// `user` writes. `other` owns the Activity the records are about: a record of another account is
// what an application's users attach evidence to, and it is read from that account's own PDS.
let user: Account;
let other: Account;
let target: Ref;

beforeAll(async () => {
  redirectPlcDirectory(readE2eEnv().plcUrl);
  [user, other] = await Promise.all([loginAs("user1"), loginAs("user2")]);
  expect(other.did, "SDK_E2E_USER2 must be a different account than SDK_E2E_USER1").not.toBe(
    user.did,
  );
  const activity = await createActivity(other.context, {
    title: unique("E2E activity"),
    shortDescription: "Planting native trees",
  });
  target = { uri: activity.uri, cid: activity.cid };
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await deleteStored(other.client, target.uri);
});

// A record of `other` that was never written.
const missingUri = () => `at://${other.did}/${collections.activity}/${unique("missing", "-")}`;

// Reads a record the SDK reported, after checking it is in the signed-in account's repo and in
// `collection`, and returns what is stored. Every strong reference in it must resolve.
async function storedOwn(ref: Ref, collection: string) {
  expect(ref.uri.startsWith(`at://${user.did}/${collection}/`)).toBe(true);
  const stored = await expectStored(user.client, ref);
  await expectReferencesResolve(user.client, stored);
  return stored;
}

describe("createAttachment", () => {
  it("stores the attachment with its subject pinned and the uploaded file served", async () => {
    const bytes = new TextEncoder().encode(unique("survey"));

    const result = await createAttachment(user.context, {
      title: unique("E2E attachment"),
      subjects: [{ uri: target.uri }],
      content: [new File([bytes], "survey.txt", { type: "text/plain" }), "https://example.org/s"],
      location: coordinates,
    });

    const stored = await storedOwn(result, contexts.attachment);
    expect(stored.subjects).toEqual([target]);
    const [file, link] = defined(stored.content as unknown[] | undefined);
    await expectBlobServed(user.client, user.did, blobIn(file, "blob"), bytes);
    expect(link).toMatchObject({ $type: defs.uri.$type, uri: "https://example.org/s" });
    // The location is a new record the attachment points at.
    expect(defined(result.location).created).toBe(true);
    await expectStored(user.client, defined(result.location));
  });

  it("stores a description that is a Leaflet document or points at an existing record", async () => {
    const document = { $type: "pub.leaflet.pages.linearDocument" as const, blocks: [] };
    const asDocument = await createAttachment(user.context, {
      title: unique("E2E attachment"),
      description: document,
    });
    const asReference = await createAttachment(user.context, {
      title: unique("E2E attachment"),
      description: { uri: target.uri },
    });

    expect(await expectStored(user.client, asDocument)).toMatchObject({ description: document });
    const stored = await storedOwn(asReference, contexts.attachment);
    expect(stored.description).toEqual({
      $type: "com.atproto.repo.strongRef",
      uri: target.uri,
      cid: target.cid,
    });
  });

  it("stores a Leaflet document given as JSON, with its embedded image", async () => {
    const image = await uploadBlob(user.context, PNG, { mimeType: "image/png" });
    const document = {
      $type: "pub.leaflet.pages.linearDocument" as const,
      blocks: [
        {
          block: {
            $type: "pub.leaflet.blocks.image" as const,
            image: {
              $type: "blob" as const,
              ref: { $link: image.ref.toString() },
              mimeType: image.mimeType,
              size: image.size,
            },
            aspectRatio: { width: 1, height: 1 },
          },
        },
      ],
    };
    const created = await createAttachment(user.context, {
      title: unique("E2E attachment"),
      description: document,
    });

    await expectStored(user.client, created);
    // A PDS serves a blob only once a record refers to it, so the reference is a real one.
    await expectBlobServed(user.client, user.did, image, PNG);
  });

  it("throws and writes nothing, not even its new location, when a subject cannot be read", async () => {
    const before = await countRecords(user.client, contexts.attachment);
    const locations = await countRecords(user.client, collections.location);

    await expect(
      createAttachment(user.context, {
        title: unique("E2E attachment"),
        subjects: [{ uri: missingUri() }],
        location: coordinates,
      }),
    ).rejects.toThrow(/cannot resolve/);

    expect(await countRecords(user.client, contexts.attachment)).toBe(before);
    expect(await countRecords(user.client, collections.location)).toBe(locations);
  });
});

describe("updateAttachment", () => {
  it("keeps existing uploaded blobs via { blobCid }, appends a new blob and URL, and rejects stale cid", async () => {
    const firstBytes = new TextEncoder().encode(unique("first-doc"));
    const secondBytes = new TextEncoder().encode(unique("second-doc"));
    const created = await createAttachment(user.context, {
      title: unique("E2E attachment"),
      subjects: [{ uri: target.uri }],
      content: [new File([firstBytes], "first.txt", { type: "text/plain" })],
    });
    const initial = await storedOwn(created, contexts.attachment);
    const firstBlob = blobIn(defined((initial.content as unknown[] | undefined)?.[0]), "blob");
    const firstCid = firstBlob.ref.toString();

    const updated = await updateAttachment(user.context, {
      attachment: { uri: created.uri, cid: created.cid },
      title: unique("E2E attachment updated"),
      content: [
        { blobCid: firstCid },
        new File([secondBytes], "second.txt", { type: "text/plain" }),
        "https://example.org/updated",
      ],
    });

    expect(updated.uri).toBe(created.uri);
    expect(updated.cid).not.toBe(created.cid);
    const stored = await storedOwn(updated, contexts.attachment);
    const items = defined(stored.content as unknown[] | undefined);
    expect(items).toHaveLength(3);
    await expectBlobServed(user.client, user.did, blobIn(items[0], "blob"), firstBytes);
    await expectBlobServed(user.client, user.did, blobIn(items[1], "blob"), secondBytes);
    expect(items[2]).toMatchObject({ $type: defs.uri.$type, uri: "https://example.org/updated" });

    const stale = await updateAttachment(user.context, {
      attachment: { uri: created.uri, cid: created.cid },
      title: "Should fail",
    }).catch((err: unknown) => err);
    expect(stale).toBeInstanceOf(WriteRejectedError);
    expect((stale as WriteRejectedError).code).toBe("InvalidSwap");
  });
});

describe("createMeasurement", () => {
  it("stores the measurement with its subject pinned and the measurers as DIDs", async () => {
    const result = await createMeasurement(user.context, {
      metric: "Forest area restored",
      unit: "hectares",
      value: "1234.56",
      subjects: [{ uri: target.uri }],
      measurers: [{ did: other.did }],
    });

    const stored = await storedOwn(result, contexts.measurement);
    expect(stored).toMatchObject({ value: "1234.56", subjects: [target] });
    expect(stored.measurers).toEqual([{ did: other.did }]);
  });

  it("throws and writes nothing when a subject cannot be read", async () => {
    const before = await countRecords(user.client, contexts.measurement);

    await expect(
      createMeasurement(user.context, {
        metric: "Forest area restored",
        unit: "hectares",
        value: "1",
        subjects: [{ uri: missingUri() }],
      }),
    ).rejects.toThrow(/cannot resolve/);

    expect(await countRecords(user.client, contexts.measurement)).toBe(before);
  });
});

describe("updateMeasurement", () => {
  it("changes the fields and adds a location, keeps the subject and createdAt, and rejects a stale cid", async () => {
    const created = await createMeasurement(user.context, {
      metric: "Forest area restored",
      unit: "hectares",
      value: "1234.56",
      subjects: [{ uri: target.uri }],
      comment: "First estimate",
    });
    const before = await storedOwn(created, contexts.measurement);

    const updated = await updateMeasurement(user.context, {
      measurement: { uri: created.uri, cid: created.cid },
      value: "1300.25",
      comment: null,
      locations: [coordinates],
    });

    expect(updated.uri).toBe(created.uri);
    expect(updated.cid).not.toBe(created.cid);
    const stored = await storedOwn(updated, contexts.measurement);
    expect(stored).toMatchObject({
      value: "1300.25",
      subjects: [target],
      createdAt: before.createdAt,
    });
    expect("comment" in stored).toBe(false);
    // The new location is a record the measurement points at; storedOwn resolved the reference.
    expect(defined(updated.locations?.[0]).created).toBe(true);
    expect(stored.locations).toEqual([
      { uri: updated.locations?.[0]?.uri, cid: updated.locations?.[0]?.cid },
    ]);

    const stale = await updateMeasurement(user.context, {
      measurement: { uri: created.uri, cid: created.cid },
      value: "1",
    }).catch((err: unknown) => err);
    expect(stale).toBeInstanceOf(WriteRejectedError);
    expect((stale as WriteRejectedError).code).toBe("InvalidSwap");
  });
});

describe("createEvaluation", () => {
  it("stores the evaluation with its subject, a new measurement and the uploaded file", async () => {
    const bytes = new TextEncoder().encode(unique("report"));

    const result = await createEvaluation(user.context, {
      evaluators: [{ did: user.did }],
      summary: unique("Meets its targets"),
      subject: { uri: target.uri },
      content: [new File([bytes], "report.pdf", { type: "application/pdf" })],
      measurements: [{ metric: "Trees planted", unit: "trees", value: "500" }],
      score: { min: "0", max: "5", value: "4.2" },
    });

    const stored = await storedOwn(result, contexts.evaluation);
    expect(stored).toMatchObject({ subject: target, score: { min: "0", max: "5", value: "4.2" } });
    const [file] = defined(stored.content as unknown[] | undefined);
    await expectBlobServed(user.client, user.did, blobIn(file, "blob"), bytes);
    // The new measurement is stored too, and the evaluation points at it by the CID it has.
    const created = defined(result.measurements?.[0]);
    expect(created.created).toBe(true);
    expect(stored.measurements).toEqual([{ uri: created.uri, cid: created.cid }]);
  });

  it("throws and writes nothing, not even its new measurement, when the subject cannot be read", async () => {
    const evaluations = await countRecords(user.client, contexts.evaluation);
    const measurements = await countRecords(user.client, contexts.measurement);

    await expect(
      createEvaluation(user.context, {
        evaluators: [{ did: user.did }],
        summary: "Meets its targets",
        subject: { uri: missingUri() },
        measurements: [{ metric: "Trees planted", unit: "trees", value: "500" }],
      }),
    ).rejects.toThrow(/cannot resolve/);

    expect(await countRecords(user.client, contexts.evaluation)).toBe(evaluations);
    expect(await countRecords(user.client, contexts.measurement)).toBe(measurements);
  });
});

describe("updateEvaluation", () => {
  it("keeps the subject, replaces measurements and content, and serves the kept and the new file", async () => {
    const firstBytes = new TextEncoder().encode(unique("first-report"));
    const secondBytes = new TextEncoder().encode(unique("second-report"));
    const created = await createEvaluation(user.context, {
      evaluators: [{ did: user.did }],
      summary: unique("Meets its targets"),
      subject: { uri: target.uri },
      content: [new File([firstBytes], "first.txt", { type: "text/plain" })],
      measurements: [{ metric: "Trees planted", unit: "trees", value: "500" }],
    });
    const before = await storedOwn(created, contexts.evaluation);
    const keptCid = blobIn(defined((before.content as unknown[] | undefined)?.[0]), "blob").ref;
    const firstMeasurement = defined(created.measurements?.[0]);

    const updated = await updateEvaluation(user.context, {
      evaluation: { uri: created.uri, cid: created.cid },
      summary: unique("Exceeds its targets"),
      score: { min: "0", max: "5", value: "4.6" },
      content: [
        { blobCid: keptCid.toString() },
        new File([secondBytes], "second.txt", { type: "text/plain" }),
      ],
      // The first measurement is pinned again at its current CID, next to a new one.
      measurements: [
        { uri: firstMeasurement.uri },
        { metric: "Hectares restored", unit: "hectares", value: "12" },
      ],
    });

    expect(updated.uri).toBe(created.uri);
    expect(updated.measurements?.map((entry) => entry.created)).toEqual([false, true]);
    const stored = await storedOwn(updated, contexts.evaluation);
    expect(stored).toMatchObject({
      subject: target,
      score: { min: "0", max: "5", value: "4.6" },
      createdAt: before.createdAt,
    });
    expect(stored.measurements).toEqual(
      updated.measurements?.map(({ uri, cid }) => ({ uri, cid })),
    );
    const items = defined(stored.content as unknown[] | undefined);
    expect(items).toHaveLength(2);
    await expectBlobServed(user.client, user.did, blobIn(items[0], "blob"), firstBytes);
    await expectBlobServed(user.client, user.did, blobIn(items[1], "blob"), secondBytes);
  });
});

describe("createAcknowledgement", () => {
  it("stores the subject and a `{ uri }` context as strong references", async () => {
    const result = await createAcknowledgement(user.context, {
      subject: { uri: target.uri },
      acknowledged: true,
      context: { uri: target.uri },
    });

    const stored = await storedOwn(result, contexts.acknowledgement);
    expect(stored).toMatchObject({ acknowledged: true, subject: target });
    expect(stored.context).toMatchObject(target);
  });

  // A context given as a string is a plain URI: stored as given, never looked up.
  it("stores a string context as given, even if nothing is there", async () => {
    const context = missingUri();

    const result = await createAcknowledgement(user.context, {
      subject: { uri: target.uri },
      acknowledged: false,
      context,
    });

    const stored = await storedOwn(result, contexts.acknowledgement);
    expect(stored.context).toEqual({ $type: defs.uri.$type, uri: context });
  });

  it("throws and writes nothing when the subject cannot be read", async () => {
    const before = await countRecords(user.client, contexts.acknowledgement);

    await expect(
      createAcknowledgement(user.context, { subject: { uri: missingUri() }, acknowledged: true }),
    ).rejects.toThrow(/cannot resolve/);

    expect(await countRecords(user.client, contexts.acknowledgement)).toBe(before);
  });
});

describe("updateAcknowledgement", () => {
  it("flips acknowledged and sets a comment, keeps the subject and context, and rejects a stale cid", async () => {
    const created = await createAcknowledgement(user.context, {
      subject: { uri: target.uri },
      acknowledged: true,
      context: { uri: target.uri },
    });
    const before = await storedOwn(created, contexts.acknowledgement);

    const updated = await updateAcknowledgement(user.context, {
      acknowledgement: { uri: created.uri, cid: created.cid },
      acknowledged: false,
      comment: "No longer part of our collection.",
    });

    expect(updated.uri).toBe(created.uri);
    expect(updated.cid).not.toBe(created.cid);
    const stored = await storedOwn(updated, contexts.acknowledgement);
    expect(stored).toMatchObject({
      acknowledged: false,
      comment: "No longer part of our collection.",
      subject: target,
      createdAt: before.createdAt,
    });
    expect(stored.context).toEqual(before.context);

    const stale = await updateAcknowledgement(user.context, {
      acknowledgement: { uri: created.uri, cid: created.cid },
      acknowledged: true,
    }).catch((err: unknown) => err);
    expect(stale).toBeInstanceOf(WriteRejectedError);
    expect((stale as WriteRejectedError).code).toBe("InvalidSwap");
  });
});
