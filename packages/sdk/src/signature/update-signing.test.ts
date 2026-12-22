import { type LexMap, lexParse } from "@atproto/lex";
import { describe, expect, it } from "vitest";
import { updateActivity } from "../activity/index.js";
import { updateProfile } from "../actor/index.js";
import {
  addActivityToCollection,
  addCollectionItems,
  removeCollectionItems,
  updateCollection,
} from "../collection/index.js";
import type { SDKContext } from "../context.js";
import {
  updateAcknowledgement,
  updateAttachment,
  updateEvaluation,
  updateMeasurement,
} from "../context-records/index.js";
import { SignatureError } from "../errors.js";
import { updateFeature } from "../feature/index.js";
import { updateFundingReceipt } from "../funding/index.js";
import { updateLocation } from "../location/index.js";
import { updateOrganization } from "../organization/index.js";
import { addActivityToProject, updateProject } from "../project/index.js";
import { updateVocabularyTag, updateWorkScopeTag } from "../tag/index.js";
import { CID, DID } from "../test-utils/fake-pds.js";
import { fakeRepo, methods } from "../test-utils/fake-repo.js";
import { createdViaSignatures, inlineSignature, uriOf } from "../test-utils/records.js";
import {
  createdVia,
  createdViaVerifies,
  entries,
  signatureTypes,
  signing,
} from "../test-utils/signing.js";
import type { Signer } from "./signer.js";

const INLINE = "app.certified.signature.defs#inline";
const CREATED_VIA = "app.certified.signature.defs#createdVia";
const STRONG_REF = "com.atproto.repo.strongRef";

const ACTIVITY = "org.hypercerts.claim.activity";
const ATTACHMENT = "org.hypercerts.context.attachment";
const MEASUREMENT = "org.hypercerts.context.measurement";
const EVALUATION = "org.hypercerts.context.evaluation";
const ACKNOWLEDGEMENT = "org.hypercerts.context.acknowledgement";
const COLLECTION = "org.hypercerts.collection";
const PROFILE = "app.certified.actor.profile";
const ORGANIZATION = "app.certified.actor.organization";
const LOCATION = "app.certified.location";
const FEATURE = "org.hypercerts.entity.feature";
const FUNDING_RECEIPT = "org.hypercerts.funding.receipt";
const VOCAB = "org.hypercerts.vocab.tag";
const WORKSCOPE = "org.hypercerts.workscope.tag";
const CREATED_AT = "2024-01-01T00:00:00.000Z";

const activityUri = uriOf(ACTIVITY);
const attachmentUri = uriOf(ATTACHMENT);
const measurementUri = uriOf(MEASUREMENT);
const evaluationUri = uriOf(EVALUATION);
const acknowledgementUri = uriOf(ACKNOWLEDGEMENT);
const collectionUri = uriOf(COLLECTION);
const profileUri = uriOf(PROFILE, "self");
const organizationUri = uriOf(ORGANIZATION, "self");
const listedUri = uriOf(ACTIVITY, "3jzfcijpj2z2b");
const locationUri = uriOf(LOCATION);
const featureUri = uriOf(FEATURE);
const fundingReceiptUri = uriOf(FUNDING_RECEIPT);
const vocabularyTagUri = uriOf(VOCAB, "land-cover.mangrove");
const workScopeTagUri = uriOf(WORKSCOPE);

const collection: LexMap = {
  $type: COLLECTION,
  type: "favorites",
  title: "Saved",
  createdAt: CREATED_AT,
};
const project: LexMap = { ...collection, type: "project", title: "Phobjikha" };
const listed = { itemIdentifier: { uri: listedUri, cid: CID } };

/** One operation that rewrites a record in place, and the record it rewrites. */
interface UpdatePath {
  readonly name: string;
  /** The record the operation reads and replaces, as stored before the operation: no `signatures`. */
  readonly stored: LexMap;
  readonly uri: string;
  /** Other records the operation reads, by URI. */
  readonly others?: Record<string, LexMap>;
  readonly existing?: Record<string, string>;
  readonly run: (context: SDKContext) => Promise<{ uri: string; cid: string }>;
}

const paths: UpdatePath[] = [
  {
    name: "updateActivity",
    stored: {
      $type: ACTIVITY,
      title: "Trees",
      shortDescription: "Planting",
      createdAt: CREATED_AT,
    },
    uri: activityUri,
    run: (context) =>
      updateActivity(context, { activity: { uri: activityUri }, title: "Retitled" }),
  },
  {
    name: "updateProject",
    stored: project,
    uri: collectionUri,
    run: (context) => updateProject(context, { project: { uri: collectionUri }, title: "Renamed" }),
  },
  {
    name: "updateAttachment",
    stored: { $type: ATTACHMENT, title: "Survey", createdAt: CREATED_AT },
    uri: attachmentUri,
    run: (context) =>
      updateAttachment(context, { attachment: { uri: attachmentUri }, title: "Renamed" }),
  },
  {
    name: "updateMeasurement",
    stored: {
      $type: MEASUREMENT,
      metric: "Trees planted",
      unit: "trees",
      value: "500",
      createdAt: CREATED_AT,
    },
    uri: measurementUri,
    run: (context) =>
      updateMeasurement(context, { measurement: { uri: measurementUri }, value: "600" }),
  },
  {
    name: "updateEvaluation",
    stored: {
      $type: EVALUATION,
      evaluators: [{ did: DID }],
      summary: "Meets its targets.",
      createdAt: CREATED_AT,
    },
    uri: evaluationUri,
    run: (context) =>
      updateEvaluation(context, { evaluation: { uri: evaluationUri }, summary: "Exceeds them." }),
  },
  {
    name: "updateAcknowledgement",
    stored: {
      $type: ACKNOWLEDGEMENT,
      subject: { uri: activityUri, cid: CID },
      acknowledged: true,
      createdAt: CREATED_AT,
    },
    uri: acknowledgementUri,
    run: (context) =>
      updateAcknowledgement(context, {
        acknowledgement: { uri: acknowledgementUri },
        acknowledged: false,
      }),
  },
  {
    name: "updateCollection",
    stored: collection,
    uri: collectionUri,
    run: (context) =>
      updateCollection(context, { collection: { uri: collectionUri }, title: "Renamed" }),
  },
  {
    name: "updateCollection with items",
    stored: { ...collection, items: [listed] },
    uri: collectionUri,
    others: { [profileUri]: { $type: PROFILE, displayName: "Alice", createdAt: CREATED_AT } },
    run: (context) =>
      updateCollection(context, {
        collection: { uri: collectionUri },
        items: [{ uri: profileUri }, { uri: listedUri }],
      }),
  },
  {
    name: "updateProfile",
    stored: { $type: PROFILE, displayName: "Alice", createdAt: CREATED_AT },
    uri: profileUri,
    run: (context) => updateProfile(context, { displayName: "Alice B." }),
  },
  {
    name: "updateOrganization",
    stored: { $type: ORGANIZATION, legalName: "Phobjikha Society", createdAt: CREATED_AT },
    uri: organizationUri,
    run: (context) => updateOrganization(context, { legalName: "Phobjikha Conservation Society" }),
  },
  {
    name: "updateLocation",
    stored: {
      $type: LOCATION,
      lpVersion: "1.0",
      srs: "http://www.opengis.net/def/crs/OGC/1.3/CRS84",
      locationType: "coordinate-decimal",
      location: { $type: `${LOCATION}#string`, string: "90.17,27.47" },
      createdAt: CREATED_AT,
    },
    uri: locationUri,
    run: (context) => updateLocation(context, { location: { uri: locationUri }, name: "Valley" }),
  },
  {
    name: "updateVocabularyTag",
    stored: {
      $type: VOCAB,
      key: "mangrove",
      category: "land-cover",
      name: "Mangrove",
      status: "proposed",
      createdAt: CREATED_AT,
    },
    uri: vocabularyTagUri,
    run: (context) =>
      updateVocabularyTag(context, { tag: { uri: vocabularyTagUri }, name: "Mangrove forest" }),
  },
  {
    name: "updateWorkScopeTag",
    stored: {
      $type: WORKSCOPE,
      key: "mangrove_restoration",
      name: "Mangroves",
      createdAt: CREATED_AT,
    },
    uri: workScopeTagUri,
    run: (context) =>
      updateWorkScopeTag(context, { tag: { uri: workScopeTagUri }, name: "Mangrove restoration" }),
  },
  {
    name: "updateFeature",
    stored: { $type: FEATURE, title: "Phobjikha zone", createdAt: CREATED_AT },
    uri: featureUri,
    run: (context) => updateFeature(context, { feature: { uri: featureUri }, title: "North zone" }),
  },
  {
    name: "updateFundingReceipt",
    stored: {
      $type: FUNDING_RECEIPT,
      to: { $type: "app.certified.defs#did", did: DID },
      createdAt: CREATED_AT,
    },
    uri: fundingReceiptUri,
    run: (context) =>
      updateFundingReceipt(context, {
        receipt: { uri: fundingReceiptUri },
        notes: "Final payout received",
      }),
  },
  {
    name: "addCollectionItems",
    stored: collection,
    uri: collectionUri,
    others: { [profileUri]: { $type: PROFILE, displayName: "Alice", createdAt: CREATED_AT } },
    run: (context) =>
      addCollectionItems(context, {
        collection: { uri: collectionUri },
        items: [{ uri: profileUri }],
      }),
  },
  {
    name: "removeCollectionItems",
    stored: { ...collection, items: [listed] },
    uri: collectionUri,
    run: (context) =>
      removeCollectionItems(context, {
        collection: { uri: collectionUri },
        items: [{ uri: listedUri }],
      }),
  },
  {
    name: "addActivityToCollection",
    stored: collection,
    uri: collectionUri,
    existing: { [activityUri]: CID },
    run: (context) =>
      addActivityToCollection(context, {
        collection: { uri: collectionUri },
        activity: { uri: activityUri },
      }),
  },
  {
    name: "addActivityToProject",
    stored: project,
    uri: collectionUri,
    existing: { [activityUri]: CID },
    run: (context) =>
      addActivityToProject(context, {
        project: { uri: collectionUri },
        activity: { uri: activityUri },
      }),
  },
];

const strongRef = {
  $type: STRONG_REF,
  uri: "at://did:plc:verifier/app.certified.signature.proof/abc",
  cid: CID,
};

/** The record as an earlier write left it: a `createdVia` by someone else, plus two other entries. */
const signedBefore = (stored: LexMap): LexMap => ({
  ...stored,
  signatures: [...createdViaSignatures, inlineSignature, strongRef],
});

function repoWith(path: UpdatePath) {
  return fakeRepo({
    existing: path.existing ?? {},
    records: { ...path.others, [path.uri]: signedBefore(path.stored) },
  });
}

describe.each(paths)("$name and the Signature entries of the record it replaces", (path) => {
  it("drops the stale createdVia and keeps the other entries as they were, without a signer", async () => {
    const { context, puts } = repoWith(path);

    await path.run(context);

    const [put] = puts;
    expect(signatureTypes(put?.value ?? {})).toEqual([INLINE, STRONG_REF]);
    expect(put?.value.signatures).toEqual(lexParse(JSON.stringify([inlineSignature, strongRef])));
  });

  it("drops the stale createdVia and signs the new version, which is the one the PDS stored", async () => {
    const repo = repoWith(path);
    const { context, didKey } = await signing(repo.context);

    const result = await path.run(context);

    const [put] = repo.puts;
    const value = put?.value ?? {};
    expect(signatureTypes(value)).toEqual([INLINE, STRONG_REF, CREATED_VIA]);
    expect(entries(value).slice(0, 2)).toEqual(
      lexParse(JSON.stringify([inlineSignature, strongRef])),
    );
    expect(await createdViaVerifies(value, DID, didKey)).toBe(true);
    // The fake computed this CID from the signed bytes it received: signed before the CID was taken.
    expect(result).toMatchObject({ uri: path.uri, cid: put?.cid });
  });

  it("writes no createdVia of its own when the record had none and there is no signer", async () => {
    const { context, puts } = fakeRepo({
      existing: path.existing ?? {},
      records: { ...path.others, [path.uri]: path.stored },
    });

    await path.run(context);

    expect(puts[0]?.value).not.toHaveProperty("signatures");
  });
});

describe("a signer that returns an unusable signature", () => {
  const derSigner: Signer = {
    key: "did:web:app.example#key",
    sign: async () => new Uint8Array(71),
  };

  it.each(paths)("makes $name throw SignatureError before any write is sent", async (path) => {
    const repo = repoWith(path);

    await expect(path.run({ ...repo.context, signer: derSigner })).rejects.toBeInstanceOf(
      SignatureError,
    );

    expect(
      methods(repo.requests).filter((m) => /applyWrites|putRecord|uploadBlob/.test(m)),
    ).toEqual([]);
  });
});

describe("records an update creates", () => {
  it("are signed like any created record, and the updated record holds their signed CIDs", async () => {
    const repo = fakeRepo({
      records: { [activityUri]: signedBefore(paths[0]?.stored ?? {}) },
    });
    const { context, didKey } = await signing(repo.context);

    await updateActivity(context, {
      activity: { uri: activityUri },
      locations: [
        {
          lpVersion: "1.0",
          srs: "EPSG:4326",
          locationType: "coordinate-decimal",
          location: { string: "59.0,17.0" },
        },
      ],
    });

    const [created] = repo.creates[0] ?? [];
    const [updated] = repo.updates[0] ?? [];
    expect(created?.collection).toBe("app.certified.location");
    for (const record of [created?.value ?? {}, updated?.value ?? {}]) {
      expect(createdVia(record)).toHaveLength(1);
      expect(await createdViaVerifies(record, DID, didKey)).toBe(true);
    }
    expect(updated?.value.locations).toEqual([{ uri: expect.any(String), cid: created?.cid }]);
  });

  it("include an Activity listed inline in updateCollection items, which the Collection lists by its signed CID", async () => {
    const repo = fakeRepo({
      records: { [collectionUri]: signedBefore(collection) },
    });
    const { context, didKey } = await signing(repo.context);

    await updateCollection(context, {
      collection: { uri: collectionUri },
      items: [{ activity: { title: "Planting", shortDescription: "Trees" } }],
    });

    const [created] = repo.creates[0] ?? [];
    const [updated] = repo.updates[0] ?? [];
    expect(created?.collection).toBe(ACTIVITY);
    for (const record of [created?.value ?? {}, updated?.value ?? {}]) {
      expect(createdVia(record)).toHaveLength(1);
      expect(await createdViaVerifies(record, DID, didKey)).toBe(true);
    }
    expect(updated?.value.items).toEqual([
      { itemIdentifier: { uri: expect.any(String), cid: created?.cid } },
    ]);
  });
});
