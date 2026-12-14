import { type DidString, type LexMap, lexParse } from "@atproto/lex";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createActivity, createRights } from "../activity/index.js";
import { addActivityToCollection } from "../collection/index.js";
import type { SDKContext } from "../context.js";
import { SignatureError } from "../errors.js";
import { addActivityToProject } from "../project/index.js";
import { type CgsRequest, fakeCgs, ORG, writesOf } from "../test-utils/fake-cgs.js";
import { DID } from "../test-utils/fake-pds.js";
import { fakeRepo, methods, refTo, writeOf } from "../test-utils/fake-repo.js";
import {
  CREATED_VIA,
  createdVia,
  createdViaVerifies,
  entries,
  signing,
} from "../test-utils/signing.js";
import type { Signer } from "./signer.js";

const ACTIVITY = "org.hypercerts.claim.activity";
const COLLECTION = "org.hypercerts.collection";
const RIGHTS = "org.hypercerts.claim.rights";
const INLINE = "app.certified.signature.defs#inline";

afterEach(() => {
  vi.unstubAllGlobals();
});

const rights = { rightsName: "CC BY", rightsType: "CC-BY", rightsDescription: "Share with credit" };
const activity = { title: "Trees", shortDescription: "Planting trees" };

describe("a context with a signer", () => {
  it("signs every record it creates, and records that point at one hold its signed CID", async () => {
    const { context: unsigned, creates } = fakeRepo();
    const { context, didKey } = await signing(unsigned);

    const result = await createActivity(context, { ...activity, rights });

    const writes = creates[0] ?? [];
    for (const collection of [RIGHTS, ACTIVITY]) {
      const { value } = writeOf(writes, collection);
      expect(createdVia(value)).toHaveLength(1);
      expect(await createdViaVerifies(value, DID, didKey)).toBe(true);
    }
    // The fake PDS computed these CIDs from the bytes it received, signatures included.
    const rightsRef = refTo(writeOf(writes, RIGHTS));
    expect(writeOf(writes, ACTIVITY).value.rights).toEqual(rightsRef);
    expect(result.rights).toMatchObject(rightsRef);
  });

  it("writes no signatures without a signer", async () => {
    const { context, creates } = fakeRepo();

    await createActivity(context, { ...activity, rights });

    expect(writeOf(creates[0] ?? [], ACTIVITY).value).not.toHaveProperty("signatures");
  });

  it("signs for the organization's repository, not the signer's account, when writing with { repo }", async () => {
    const cgs = fakeCgs();
    const { context, didKey } = await signing(cgs.context);

    await createRights(context, rights, { repo: ORG as DidString });

    // The fake decodes the request body as a PDS would, so bytes arrive as bytes.
    const [write] = writesOf(cgs.of("applyWrites")[0] as CgsRequest);
    const record = write?.value as LexMap;
    expect(await createdViaVerifies(record, ORG, didKey)).toBe(true);
    expect(await createdViaVerifies(record, DID, didKey)).toBe(false);
  });
});

describe("addActivityToCollection replaces the Collection's createdVia", () => {
  const collectionUri = `at://${DID}/${COLLECTION}/3k2a4b5c6d7e8`;
  const activityUri = `at://${DID}/${ACTIVITY}/3jzfcijpj2z2a`;
  // CIDv1 (raw, sha-256) of the word "activity".
  const ACTIVITY_CID = "bafkreiagkgddx5ozaitcwf6emipmgqcuj7ybm5jfipmzvewx2iuhfwfeku";
  const bytes = (key: string) => ({ signature: { $bytes: "AQID" }, key });
  const inline = { $type: INLINE, ...bytes("did:web:other.example#key") };
  const strongRef = {
    $type: "com.atproto.repo.strongRef",
    uri: `at://did:plc:verifier/app.certified.signature.proof/abc`,
    cid: ACTIVITY_CID,
  };
  const stored = {
    $type: COLLECTION,
    title: "Bhutan portfolio",
    createdAt: "2024-01-01T00:00:00.000Z",
    signatures: [{ $type: CREATED_VIA, ...bytes("did:web:old.example#key") }, inline, strongRef],
  };
  const call = () => ({ collection: { uri: collectionUri }, activity: { uri: activityUri } });
  const options = () => ({
    existing: { [activityUri]: ACTIVITY_CID },
    records: { [collectionUri]: stored as LexMap },
  });

  it("appends a new one that verifies, and still holds exactly one after a second update", async () => {
    const repo = fakeRepo(options());
    const { context, didKey } = await signing(repo.context);
    const types = [INLINE, "com.atproto.repo.strongRef", CREATED_VIA];

    await addActivityToCollection(context, call());
    // The Activity is an item now; without `deduplicate: false` the second call would write nothing.
    await addActivityToCollection(context, { ...call(), deduplicate: false });

    const [first = {}, second = {}] = repo.puts.map((put) => put.value);
    expect(entries(first).map((e) => e.$type)).toEqual(types);
    expect(entries(second).map((e) => e.$type)).toEqual(types);
    // The kept entries are untouched.
    expect(entries(first)[0]).toEqual(lexParse(JSON.stringify(inline)));
    // The second signature covers the second version of the Collection (two items), not the first.
    expect(second.items).toHaveLength(2);
    expect(await createdViaVerifies(second, DID, didKey)).toBe(true);
    expect(await createdViaVerifies({ ...first, signatures: second.signatures }, DID, didKey)).toBe(
      false,
    );
  });
});

describe.each([
  [
    "addActivityToCollection",
    (context: SDKContext, uri: string) =>
      addActivityToCollection(context, { collection: { uri }, activity }),
    {},
  ],
  [
    "addActivityToProject",
    (context: SDKContext, uri: string) =>
      addActivityToProject(context, { project: { uri }, activity }),
    { type: "project" },
  ],
])("%s with a signer and a new Activity", (_name, run, extra) => {
  it("signs the Activity and the Collection, and the new item holds the Activity's signed CID", async () => {
    const uri = `at://${DID}/${COLLECTION}/3k2a4b5c6d7e8`;
    const collection = {
      $type: COLLECTION,
      title: "Bhutan portfolio",
      createdAt: "2024-01-01T00:00:00.000Z",
      signatures: [{ $type: CREATED_VIA, signature: { $bytes: "AQID" }, key: "did:web:old#key" }],
      ...extra,
    };
    const repo = fakeRepo({ records: { [uri]: collection } });
    const { context, didKey } = await signing(repo.context);

    await run(context, uri);

    const created = writeOf(repo.creates[0] ?? [], ACTIVITY);
    const updated = writeOf(repo.updates[0] ?? [], COLLECTION);
    for (const { value } of [created, updated]) {
      expect(createdVia(value)).toHaveLength(1);
      expect(await createdViaVerifies(value, DID, didKey)).toBe(true);
    }
    // The fake PDS computed the Activity's CID from the signed bytes it received.
    const items = updated.value.items as { itemIdentifier: unknown }[];
    expect(items.at(-1)?.itemIdentifier).toEqual(refTo(created));
  });
});

describe("a signer that returns an unusable signature", () => {
  const derSigner: Signer = {
    key: "did:web:app.example#key",
    sign: async () => new Uint8Array(71),
  };

  it.each([
    [
      "createActivity",
      (context: SDKContext) => createActivity(context, { ...activity, rights }),
      () => fakeRepo(),
    ],
    [
      "addActivityToCollection",
      (context: SDKContext) =>
        addActivityToCollection(context, {
          collection: { uri: `at://${DID}/${COLLECTION}/3k2a4b5c6d7e8` },
          activity: { uri: `at://${DID}/${ACTIVITY}/3jzfcijpj2z2a` },
        }),
      () =>
        fakeRepo({
          existing: {
            [`at://${DID}/${ACTIVITY}/3jzfcijpj2z2a`]:
              "bafkreiagkgddx5ozaitcwf6emipmgqcuj7ybm5jfipmzvewx2iuhfwfeku",
          },
          records: {
            [`at://${DID}/${COLLECTION}/3k2a4b5c6d7e8`]: {
              $type: COLLECTION,
              title: "Bhutan portfolio",
              createdAt: "2024-01-01T00:00:00.000Z",
            },
          },
        }),
    ],
  ])("makes %s throw SignatureError before any write is sent", async (_name, run, setup) => {
    const repo = setup();
    const context = { ...repo.context, signer: derSigner };

    await expect(run(context)).rejects.toBeInstanceOf(SignatureError);

    expect(
      methods(repo.requests).filter((m) => /applyWrites|putRecord|uploadBlob/.test(m)),
    ).toEqual([]);
  });
});
