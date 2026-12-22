import type { LexMap, TypedBlobRef } from "@atproto/lex";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createActivity, updateActivity } from "./activity/index.js";
import { updateProfile } from "./actor/index.js";
import { createBadgeDefinition, updateBadgeDefinition } from "./badge/index.js";
import { createCollection, updateCollection } from "./collection/index.js";
import { createAttachment, createEvaluation, updateAttachment } from "./context-records/index.js";
import { WriteRejectedError } from "./index.js";
import { createLocation, updateLocation } from "./location/index.js";
import { createOrganization, updateOrganization } from "./organization/index.js";
import { createProject, updateProject } from "./project/index.js";
import { createVocabularyTag, updateVocabularyTag } from "./tag/index.js";
import { fakeCgs, ORG } from "./test-utils/fake-cgs.js";
import { DID, json, type RecordedRequest } from "./test-utils/fake-pds.js";
import { fakeRepo, methods, writeOf } from "./test-utils/fake-repo.js";
import { typedBlobRef } from "./test-utils/records.js";

const ACTIVITY = "org.hypercerts.claim.activity";
const COLLECTION = "org.hypercerts.collection";
const LOCATION = "app.certified.location";
const ORGANIZATION = "app.certified.actor.organization";
const BADGE_DEFINITION = "app.certified.badge.definition";
const VOCAB = "org.hypercerts.vocab.tag";
const ATTACHMENT = "org.hypercerts.context.attachment";
const EVALUATION = "org.hypercerts.context.evaluation";

const activityUri = `at://${DID}/${ACTIVITY}/3k2a4b5c6d7e8`;
const projectUri = `at://${DID}/${COLLECTION}/3k2a4b5c6d7e9`;
const collectionUri = `at://${DID}/${COLLECTION}/3k2a4b5c6d7ea`;
const locationUri = `at://${DID}/${LOCATION}/3k2a4b5c6d7eb`;
const orgUri = `at://${DID}/${ORGANIZATION}/self`;
const badgeUri = `at://${DID}/${BADGE_DEFINITION}/3k2a4b5c6d7ec`;
const vocabUri = `at://${DID}/${VOCAB}/land-cover.mangrove`;
const orgProjectUri = `at://${ORG}/${COLLECTION}/3k2a4b5c6d7e9`;
const attachmentUri = `at://${DID}/${ATTACHMENT}/3k2a4b5c6d7ed`;

const baseActivity: LexMap = {
  $type: ACTIVITY,
  title: "Trees",
  shortDescription: "Planting trees",
  createdAt: "2024-01-01T00:00:00.000Z",
};
const baseProject: LexMap = {
  $type: COLLECTION,
  type: "project",
  title: "Valley restoration",
  createdAt: "2024-01-01T00:00:00.000Z",
};
const baseCollection: LexMap = {
  $type: COLLECTION,
  type: "favorites",
  title: "Favorites",
  createdAt: "2024-01-01T00:00:00.000Z",
};
const baseLocation: LexMap = {
  $type: LOCATION,
  lpVersion: "1.0",
  srs: "http://www.opengis.net/def/crs/OGC/1.3/CRS84",
  locationType: "coordinate-decimal",
  location: { $type: `${LOCATION}#string`, string: "90.17,27.47" },
  createdAt: "2024-01-01T00:00:00.000Z",
};
const baseOrg: LexMap = {
  $type: ORGANIZATION,
  legalName: "Valley Society",
  createdAt: "2024-01-01T00:00:00.000Z",
};
const baseBadge: LexMap = {
  $type: BADGE_DEFINITION,
  title: "Steward",
  badgeType: "verification",
  createdAt: "2024-01-01T00:00:00.000Z",
};
const baseVocab: LexMap = {
  $type: VOCAB,
  category: "land-cover",
  key: "mangrove",
  name: "Mangrove",
  status: "accepted",
  createdAt: "2024-01-01T00:00:00.000Z",
};
const baseAttachment: LexMap = {
  $type: ATTACHMENT,
  title: "Survey",
  createdAt: "2024-01-01T00:00:00.000Z",
};

const noUploads = (requests: readonly RecordedRequest[]) =>
  methods(requests).filter((method) => method.endsWith("uploadBlob"));

// The stored wrapper holds the reused ref as it was given, and no upload occurred.
function expectBlobWrapper(
  wrapper: unknown,
  type: string,
  field: "image" | "blob",
  blob: TypedBlobRef,
) {
  expect(wrapper).toMatchObject({ $type: type });
  const stored = (
    wrapper as Record<string, { $type?: string; ref?: unknown; mimeType?: string; size?: number }>
  )[field];
  expect(stored).toMatchObject({
    $type: "blob",
    mimeType: blob.mimeType,
    size: blob.size,
  });
  expect(String(stored?.ref)).toBe(blob.ref.toString());
}

describe("reusing a TypedBlobRef in media fields", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("updateProject wraps an Activity image reference as the Project banner and skips uploadBlob", async () => {
    const image = typedBlobRef();
    const { context, requests, puts } = fakeRepo({
      records: { [projectUri]: baseProject, [activityUri]: baseActivity },
    });

    await updateProject(context, { project: { uri: projectUri }, banner: image });

    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord", "com.atproto.repo.putRecord"]);
    expect(noUploads(requests)).toEqual([]);
    expectBlobWrapper(puts[0]?.value.banner, "org.hypercerts.defs#largeImage", "image", image);
  });

  it("updateActivity and updateCollection wrap reused refs in their own wrappers", async () => {
    const image = typedBlobRef();
    const { context, requests, puts } = fakeRepo({
      records: { [activityUri]: baseActivity, [collectionUri]: baseCollection },
    });

    await updateActivity(context, { activity: { uri: activityUri }, image });

    expect(noUploads(requests)).toEqual([]);
    expectBlobWrapper(puts[0]?.value.image, "org.hypercerts.defs#smallImage", "image", image);

    const collection = fakeRepo({ records: { [collectionUri]: baseCollection } });
    await updateCollection(collection.context, {
      collection: { uri: collectionUri },
      avatar: image,
      banner: image,
    });
    expect(noUploads(collection.requests)).toEqual([]);
    expectBlobWrapper(
      collection.puts[0]?.value.avatar,
      "org.hypercerts.defs#smallImage",
      "image",
      image,
    );
    expectBlobWrapper(
      collection.puts[0]?.value.banner,
      "org.hypercerts.defs#largeImage",
      "image",
      image,
    );
  });

  it("updateProfile and updateOrganization reuse refs on singleton records", async () => {
    const avatar = typedBlobRef();
    const logo = typedBlobRef();

    const profile = fakeRepo();
    await updateProfile(profile.context, { displayName: "Alice", avatar });
    expect(noUploads(profile.requests)).toEqual([]);
    expectBlobWrapper(
      profile.puts[0]?.value.avatar,
      "org.hypercerts.defs#smallImage",
      "image",
      avatar,
    );

    const org = fakeRepo({ records: { [orgUri]: baseOrg } });
    await updateOrganization(org.context, { logo });
    expect(noUploads(org.requests)).toEqual([]);
    expectBlobWrapper(org.puts[0]?.value.logo, "org.hypercerts.defs#smallImage", "image", logo);
  });

  it("updateVocabularyTag and updateLocation reuse refs without uploading", async () => {
    const document = typedBlobRef({ mimeType: "application/pdf", size: 10 });
    const tag = fakeRepo({ records: { [vocabUri]: baseVocab } });

    await updateVocabularyTag(tag.context, {
      tag: { uri: vocabUri },
      referenceDocument: document,
    });
    expect(noUploads(tag.requests)).toEqual([]);
    expectBlobWrapper(
      tag.puts[0]?.value.referenceDocument,
      "org.hypercerts.defs#smallBlob",
      "blob",
      document,
    );

    const location = fakeRepo({ records: { [locationUri]: baseLocation } });
    await updateLocation(location.context, {
      location: { uri: locationUri },
      data: { blob: document },
    });
    expect(noUploads(location.requests)).toEqual([]);
    expectBlobWrapper(
      location.puts[0]?.value.location,
      "org.hypercerts.defs#smallBlob",
      "blob",
      document,
    );
  });

  it("updateBadgeDefinition stores a reused icon reference directly, without wrapping or uploading", async () => {
    const icon = typedBlobRef();
    const { context, requests, puts } = fakeRepo({ records: { [badgeUri]: baseBadge } });

    await updateBadgeDefinition(context, { definition: { uri: badgeUri }, icon });

    expect(noUploads(requests)).toEqual([]);
    const stored = puts[0]?.value.icon as {
      $type?: string;
      mimeType?: string;
      size?: number;
      ref?: unknown;
    };
    expect(stored).toMatchObject({ $type: "blob", mimeType: "image/png", size: 3 });
    expect(String(stored.ref)).toBe(icon.ref.toString());
    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord", "com.atproto.repo.putRecord"]);
  });

  it("updateAttachment content reuses a ref and still uploads a new Blob beside it", async () => {
    const document = typedBlobRef({ mimeType: "application/pdf", size: 6 });
    const { context, requests, puts } = fakeRepo({
      records: { [attachmentUri]: baseAttachment },
    });

    await updateAttachment(context, {
      attachment: { uri: attachmentUri },
      content: [document, new Blob(["report"], { type: "application/pdf" })],
    });

    expect(methods(requests).filter((method) => method.endsWith("uploadBlob"))).toHaveLength(1);
    const content = puts[0]?.value.content as LexMap[];
    expectBlobWrapper(content[0], "org.hypercerts.defs#smallBlob", "blob", document);
    expect(content[1]).toMatchObject({ $type: "org.hypercerts.defs#smallBlob" });
  });

  it("create inputs reuse refs across Activity, Collection, Location, Organization, Badge, Tag, Attachment, Evaluation and Project", async () => {
    const image = typedBlobRef();
    const doc = typedBlobRef({ mimeType: "application/pdf", size: 6 });

    const activity = fakeRepo();
    await createActivity(activity.context, { title: "Trees", shortDescription: "x", image });
    expect(noUploads(activity.requests)).toEqual([]);
    expectBlobWrapper(
      writeOf(activity.creates[0] ?? [], ACTIVITY).value.image,
      "org.hypercerts.defs#smallImage",
      "image",
      image,
    );

    const collection = fakeRepo();
    await createCollection(collection.context, {
      title: "Favorites",
      avatar: image,
      banner: image,
    });
    expect(noUploads(collection.requests)).toEqual([]);
    expectBlobWrapper(
      writeOf(collection.creates[0] ?? [], COLLECTION).value.banner,
      "org.hypercerts.defs#largeImage",
      "image",
      image,
    );

    const location = fakeRepo();
    await createLocation(location.context, {
      lpVersion: "1.0",
      srs: "http://www.opengis.net/def/crs/OGC/1.3/CRS84",
      locationType: "coordinate-decimal",
      location: { blob: doc },
    });
    expect(noUploads(location.requests)).toEqual([]);
    expectBlobWrapper(
      writeOf(location.creates[0] ?? [], LOCATION).value.location,
      "org.hypercerts.defs#smallBlob",
      "blob",
      doc,
    );

    const org = fakeRepo();
    await createOrganization(org.context, {
      organization: { legalName: "Valley", logo: image },
      profileIfMissing: { displayName: "Valley", avatar: image },
    });
    expect(noUploads(org.requests)).toEqual([]);
    expectBlobWrapper(
      writeOf(org.creates[0] ?? [], ORGANIZATION).value.logo,
      "org.hypercerts.defs#smallImage",
      "image",
      image,
    );

    const badge = fakeRepo();
    await createBadgeDefinition(badge.context, {
      title: "Steward",
      badgeType: "verification",
      icon: image,
    });
    expect(noUploads(badge.requests)).toEqual([]);
    const storedIcon = writeOf(badge.creates[0] ?? [], BADGE_DEFINITION).value.icon as {
      $type?: string;
      mimeType?: string;
      size?: number;
      ref?: unknown;
    };
    expect(storedIcon).toMatchObject({ $type: "blob", mimeType: "image/png", size: 3 });
    expect(String(storedIcon.ref)).toBe(image.ref.toString());

    const tag = fakeRepo();
    await createVocabularyTag(tag.context, {
      category: "land-cover",
      key: "mangrove",
      name: "Mangrove",
      status: "accepted",
      referenceDocument: doc,
    });
    expect(noUploads(tag.requests)).toEqual([]);
    expectBlobWrapper(
      tag.puts[0]?.value.referenceDocument,
      "org.hypercerts.defs#smallBlob",
      "blob",
      doc,
    );

    const attachment = fakeRepo();
    await createAttachment(attachment.context, {
      title: "Survey",
      content: [doc, "https://x.test"],
    });
    expect(noUploads(attachment.requests)).toEqual([]);
    const attachmentContent = writeOf(attachment.creates[0] ?? [], ATTACHMENT).value.content;
    expect(attachmentContent).toHaveLength(2);
    expectBlobWrapper(
      (attachmentContent as unknown[])[0],
      "org.hypercerts.defs#smallBlob",
      "blob",
      doc,
    );
    expect((attachmentContent as unknown[])[1]).toMatchObject({
      $type: "org.hypercerts.defs#uri",
      uri: "https://x.test",
    });

    const evaluation = fakeRepo();
    await createEvaluation(evaluation.context, {
      evaluators: [{ did: "did:plc:abc123" }],
      summary: "Good",
      content: [doc],
    });
    expect(noUploads(evaluation.requests)).toEqual([]);
    const evaluationContent = writeOf(evaluation.creates[0] ?? [], EVALUATION).value.content;
    expectBlobWrapper(
      (evaluationContent as unknown[])[0],
      "org.hypercerts.defs#smallBlob",
      "blob",
      doc,
    );

    const project = fakeRepo();
    await createProject(project.context, {
      title: "Valley",
      shortDescription: "Restoring",
      banner: image,
    });
    expect(noUploads(project.requests)).toEqual([]);
    expectBlobWrapper(
      writeOf(project.creates[0] ?? [], COLLECTION).value.banner,
      "org.hypercerts.defs#largeImage",
      "image",
      image,
    );
  });

  it("rejects a ref whose MIME type or size the target field does not allow, with nothing sent", async () => {
    const project = fakeRepo({ records: { [projectUri]: baseProject } });
    const wrongType = await updateProject(project.context, {
      project: { uri: projectUri },
      banner: typedBlobRef({ mimeType: "image/gif" }),
    }).catch((error: unknown) => error);
    expect(wrongType).toBeInstanceOf(TypeError);
    expect((wrongType as TypeError).message).toMatch(
      /^updateProject: input\.banner cannot be stored as a large image/,
    );
    expect((wrongType as TypeError).message).toMatch(/image\/gif/);
    expect(project.requests).toHaveLength(0);

    const tooBig = await updateProject(project.context, {
      project: { uri: projectUri },
      banner: typedBlobRef({ size: 10 * 1024 * 1024 + 1 }),
    }).catch((error: unknown) => error);
    expect(tooBig).toBeInstanceOf(TypeError);
    expect((tooBig as TypeError).message).toMatch(/maximum 10485760/);
    expect(project.requests).toHaveLength(0);

    const activity = fakeRepo();
    const imageTooBig = await createActivity(activity.context, {
      title: "Trees",
      shortDescription: "x",
      image: typedBlobRef({ size: 5 * 1024 * 1024 + 1 }),
    }).catch((error: unknown) => error);
    expect(imageTooBig).toBeInstanceOf(TypeError);
    expect((imageTooBig as TypeError).message).toMatch(
      /^createActivity: image cannot be stored as a small image/,
    );
    expect((imageTooBig as TypeError).message).toMatch(/maximum 5242880/);
    expect(activity.requests).toHaveLength(0);
  });

  it("validates all media on a mixed create before uploading any sibling or nested Blob", async () => {
    // A valid avatar Blob would otherwise upload before the invalid banner ref is discovered.
    const collection = fakeRepo();
    const invalidBanner = typedBlobRef({ mimeType: "image/gif" });
    const mixedCollection = await createCollection(collection.context, {
      title: "Favorites",
      avatar: new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }),
      banner: invalidBanner,
    }).catch((error: unknown) => error);
    expect(mixedCollection).toBeInstanceOf(TypeError);
    expect((mixedCollection as TypeError).message).toMatch(
      /^createCollection: input\.banner cannot be stored as a large image/,
    );
    expect((mixedCollection as TypeError).message).toContain("Nothing was uploaded or written.");
    expect(methods(collection.requests)).toEqual([]);
    expect(collection.creates).toEqual([]);
    expect(collection.puts).toEqual([]);

    // A valid content Blob beside an invalid-size ref must also upload nothing.
    const attachment = fakeRepo();
    const invalidRef = typedBlobRef({ mimeType: "application/pdf", size: 10 * 1024 * 1024 + 1 });
    const mixedContent = await createAttachment(attachment.context, {
      title: "Survey",
      content: [new Blob(["report"], { type: "application/pdf" }), invalidRef],
    }).catch((error: unknown) => error);
    expect(mixedContent).toBeInstanceOf(TypeError);
    expect((mixedContent as TypeError).message).toMatch(
      /^createAttachment: input\.content\[1\] cannot be stored as a blob/,
    );
    expect((mixedContent as TypeError).message).toContain("Nothing was uploaded or written.");
    expect(methods(attachment.requests)).toEqual([]);
    expect(attachment.creates).toEqual([]);
    expect(attachment.puts).toEqual([]);
  });

  it("rejects a wrapper object or malformed ref before any request", async () => {
    const project = fakeRepo({ records: { [projectUri]: baseProject } });

    const wrapper = await updateProject(project.context, {
      project: { uri: projectUri },
      banner: { $type: "org.hypercerts.defs#smallImage", image: typedBlobRef() } as never,
    }).catch((error: unknown) => error);
    expect(wrapper).toBeInstanceOf(TypeError);
    expect((wrapper as TypeError).message).toMatch(/banner/);
    expect((wrapper as TypeError).message).toMatch(/inner reference|wrapper/);
    expect(project.requests).toHaveLength(0);

    const malformed = await updateProject(project.context, {
      project: { uri: projectUri },
      banner: { $type: "blob", ref: "bad", mimeType: "image/png", size: 3 } as never,
    }).catch((error: unknown) => error);
    expect(malformed).toBeInstanceOf(TypeError);
    expect(project.requests).toHaveLength(0);
  });

  it("surfaces the underlying write error when the blob is missing from the target repo, without uploading", async () => {
    const image = typedBlobRef();
    const { context, requests } = fakeRepo({
      records: { [projectUri]: baseProject },
      putRecord: () =>
        json(400, {
          error: "InvalidRequest",
          message: `blob ${image.ref.toString()} was not found in repo ${DID}`,
        }),
    });

    const error = await updateProject(context, {
      project: { uri: projectUri },
      banner: image,
    }).catch((error: unknown) => error);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect((error as WriteRejectedError).message).toContain(`blob ${image.ref.toString()}`);
    expect((error as WriteRejectedError).message).toContain(DID);
    expect((error as WriteRejectedError).message).toContain(projectUri);
    expect(noUploads(requests)).toEqual([]);
  });

  it("writes a reused ref into an organization repo through CGS without uploadBlob", async () => {
    const image = typedBlobRef();
    const cgs = fakeCgs({ records: { [orgProjectUri]: baseProject } });

    await updateProject(
      cgs.context,
      { project: { uri: orgProjectUri }, banner: image },
      { repo: ORG },
    );

    expect(cgs.requests.map((request) => request.method)).toEqual([
      "app.certified.group.repo.putRecord",
    ]);
    expectBlobWrapper(
      cgs.store.get(orgProjectUri)?.value.banner,
      "org.hypercerts.defs#largeImage",
      "image",
      image,
    );
  });

  it("surfaces a missing blob error from CGS without uploading", async () => {
    const image = typedBlobRef();
    const message = `blob ${image.ref.toString()} was not found in ${ORG}`;
    const cgs = fakeCgs({
      records: { [orgProjectUri]: baseProject },
      answer: (request) =>
        request.method.endsWith("putRecord")
          ? json(400, { error: "InvalidRequest", message })
          : undefined,
    });

    const error = await updateProject(
      cgs.context,
      { project: { uri: orgProjectUri }, banner: image },
      { repo: ORG },
    ).catch((error: unknown) => error);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect((error as WriteRejectedError).message).toContain(message);
    expect((error as WriteRejectedError).message).toContain(orgProjectUri);
    expect(cgs.requests.some((request) => request.method.endsWith("uploadBlob"))).toBe(false);
  });

  it("keeps Blob upload, URL storage, null clearing and undefined keeping unchanged", async () => {
    const uploading = fakeRepo({ records: { [projectUri]: baseProject } });
    await updateProject(uploading.context, {
      project: { uri: projectUri },
      banner: new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }),
    });
    expect(noUploads(uploading.requests)).toHaveLength(1);
    expect(uploading.puts[0]?.value.banner).toMatchObject({
      $type: "org.hypercerts.defs#largeImage",
    });

    const url = fakeRepo({ records: { [projectUri]: baseProject } });
    await updateProject(url.context, {
      project: { uri: projectUri },
      banner: "https://example.org/banner.png",
    });
    expect(noUploads(url.requests)).toEqual([]);
    expect(url.puts[0]?.value.banner).toEqual({
      $type: "org.hypercerts.defs#uri",
      uri: "https://example.org/banner.png",
    });

    const clearing = fakeRepo({
      records: {
        [projectUri]: {
          ...baseProject,
          banner: { $type: "org.hypercerts.defs#uri", uri: "https://example.org/old.png" },
        },
      },
    });
    await updateProject(clearing.context, { project: { uri: projectUri }, banner: null });
    expect(noUploads(clearing.requests)).toEqual([]);
    expect("banner" in (clearing.puts[0]?.value ?? {})).toBe(false);

    const keeping = fakeRepo({
      records: {
        [projectUri]: {
          ...baseProject,
          banner: { $type: "org.hypercerts.defs#uri", uri: "https://example.org/old.png" },
        },
      },
    });
    await updateProject(keeping.context, { project: { uri: projectUri }, title: "Renamed" });
    expect(noUploads(keeping.requests)).toEqual([]);
    expect(keeping.puts[0]?.value.banner).toEqual({
      $type: "org.hypercerts.defs#uri",
      uri: "https://example.org/old.png",
    });
  });
});
