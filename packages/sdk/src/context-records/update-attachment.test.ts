import { Client, cidForRawBytes, type LexMap, lexParse } from "@atproto/lex";
import { cidForLex } from "@atproto/lex-cbor";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSDKContext } from "../context.js";
import { fakeCgs, ORG } from "../test-utils/fake-cgs.js";
import { CID, DID, json } from "../test-utils/fake-pds.js";
import { fakeRepo, HEAD, methods } from "../test-utils/fake-repo.js";
import {
  PartialWriteError,
  RecordAlreadyExistsError,
  RecordResolutionError,
  ServiceAuthError,
  updateAttachment,
  WriteRejectedError,
} from "./index.js";

const ATTACHMENT = "org.hypercerts.context.attachment";
const ACTIVITY = "org.hypercerts.claim.activity";
const LOCATION = "app.certified.location";
const TAG = "org.hypercerts.vocab.tag";

const OTHER_CID = "bafkreigzfgfbbunqonmdpxcl3bo2yza3b46o6j5epzovhjkpf47vwl6p7i";
const BLOB_CID_A = "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
const BLOB_CID_B = "bafkreie7fzwthi3rp3ucmnj2ibf2iymndlxlnb4226jwxtuo2x2gqfesju";
const attachmentUri = `at://${DID}/${ATTACHMENT}/3k2a4b5c6d7e8`;
const subjectUri = `at://${DID}/${ACTIVITY}/3jzfcijpj2z2a`;
const existingLocationUri = `at://${DID}/${LOCATION}/3k2a4b5c6d7e9`;
const existingTagUri = `at://${DID}/${TAG}/evidence.photo`;

const cidOf = async (record: LexMap) =>
  (await cidForLex(lexParse(JSON.stringify(record)))).toString();

// The CID of the blob that entry `i` of an Attachment's `content` holds, as the PDS decoded it.
const blobCidAt = (content: LexMap[], i: number) =>
  String((content[i] as unknown as { blob: { ref: unknown } }).blob.ref);

const storedBlobA: LexMap = {
  $type: "org.hypercerts.defs#smallBlob",
  blob: {
    $type: "blob",
    ref: { $link: BLOB_CID_A },
    mimeType: "image/jpeg",
    size: 1234,
  },
};

const baseAttachment: LexMap = {
  $type: ATTACHMENT,
  title: "Field survey, June 2026",
  subjects: [{ uri: subjectUri, cid: CID }],
  contentType: "report",
  content: [
    storedBlobA,
    { $type: "org.hypercerts.defs#uri", uri: "https://example.org/survey/2026-06" },
  ],
  shortDescription: "Survey summary with @alice",
  shortDescriptionFacets: [
    {
      index: { byteStart: 20, byteEnd: 26 },
      features: [{ $type: "app.bsky.richtext.facet#mention", did: DID }],
    },
  ],
  description: {
    $type: "pub.leaflet.pages.linearDocument",
    blocks: [],
  },
  langs: ["en"],
  capturedAt: "2026-06-15T10:00:00.000Z",
  signatures: [
    {
      $type: "app.certified.signature.defs#createdVia",
      signature: { $bytes: "AQID" },
      key: "did:web:app.example#key",
    },
  ],
  extraField: "preserved",
  createdAt: "2026-06-16T00:00:00.000Z",
};

describe("updateAttachment", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("updates scalar fields via putRecord + swapRecord and preserves untouched fields", async () => {
    const { context, requests, puts } = fakeRepo({
      records: { [attachmentUri]: baseAttachment },
    });
    const storedCid = await cidOf(baseAttachment);

    const result = await updateAttachment(context, {
      attachment: { uri: attachmentUri, cid: storedCid },
      title: "Field survey, June 2026 (final)",
      contentType: "evidence",
    });

    expect(methods(requests)).toEqual(["com.atproto.repo.getRecord", "com.atproto.repo.putRecord"]);
    expect(puts).toHaveLength(1);
    expect(puts[0]?.swapRecord).toBe(storedCid);
    expect(puts[0]?.value).toEqual(
      lexParse(
        JSON.stringify({
          ...baseAttachment,
          title: "Field survey, June 2026 (final)",
          contentType: "evidence",
        }),
      ),
    );
    expect(result).toEqual({ uri: attachmentUri, cid: puts[0]?.cid });
  });

  it("clears optional fields with null and removes stale shortDescriptionFacets", async () => {
    const { context, puts } = fakeRepo({ records: { [attachmentUri]: baseAttachment } });

    await updateAttachment(context, {
      attachment: { uri: attachmentUri },
      subjects: null,
      contentType: null,
      content: null,
      shortDescription: null,
      description: null,
      langs: null,
      capturedAt: null,
    });

    const value = puts[0]?.value ?? {};
    for (const key of [
      "subjects",
      "contentType",
      "content",
      "shortDescription",
      "shortDescriptionFacets",
      "description",
      "langs",
      "capturedAt",
    ]) {
      expect(key in value).toBe(false);
    }
    expect(value.title).toBe(baseAttachment.title);
    expect(value.extraField).toBe("preserved");
  });

  it("refuses shortDescriptionFacets when the Attachment would have no shortDescription", async () => {
    const { context, puts } = fakeRepo({ records: { [attachmentUri]: baseAttachment } });

    await expect(
      updateAttachment(context, {
        attachment: { uri: attachmentUri },
        shortDescription: null,
        shortDescriptionFacets: baseAttachment.shortDescriptionFacets as never,
      }),
    ).rejects.toThrow(/no shortDescription for the facets/);
    expect(puts).toHaveLength(0);
  });

  it("keeps existing uploaded blobs via { blobCid }, uploads new Blobs, and keeps exact order", async () => {
    const { context, requests, puts } = fakeRepo({
      records: { [attachmentUri]: baseAttachment },
    });
    const newPdf = new Blob([new Uint8Array([9, 8, 7])], { type: "application/pdf" });

    await updateAttachment(context, {
      attachment: { uri: attachmentUri },
      content: ["https://example.org/first", { blobCid: BLOB_CID_A }, newPdf],
    });

    expect(methods(requests)).toEqual([
      "com.atproto.repo.getRecord",
      "com.atproto.repo.uploadBlob",
      "com.atproto.repo.getRecord",
      "com.atproto.repo.putRecord",
    ]);
    const content = puts[0]?.value.content as LexMap[];
    expect(content).toHaveLength(3);
    expect(content[0]).toEqual({
      $type: "org.hypercerts.defs#uri",
      uri: "https://example.org/first",
    });
    expect(content[1]).toEqual(lexParse(JSON.stringify(storedBlobA)));
    expect(content[2]?.$type).toBe("org.hypercerts.defs#smallBlob");
    expect(blobCidAt(content, 2)).toBe(
      (await cidForRawBytes(new Uint8Array([9, 8, 7]))).toString(),
    );
  });

  it("puts each uploaded file at its own position, even when the later upload finishes first", async () => {
    const firstBytes = new Uint8Array([1, 1, 1]);
    const secondBytes = new Uint8Array([2, 2, 2, 2]);
    const answer = async (bytes: Uint8Array) =>
      json(200, {
        blob: {
          $type: "blob",
          ref: { $link: (await cidForRawBytes(bytes)).toString() },
          mimeType: "application/pdf",
          size: bytes.byteLength,
        },
      });
    // Both answers are ready before either request is made, and the first is released only after
    // the second has been handed back, so the second upload finishes first.
    const [firstAnswer, secondAnswer] = await Promise.all([
      answer(firstBytes),
      answer(secondBytes),
    ]);
    const finished: string[] = [];
    let releaseFirst: () => void = () => {};
    const firstReleased = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const { context, puts } = fakeRepo({
      records: { [attachmentUri]: baseAttachment },
      uploadBlob: async (request) => {
        if ((request.body ?? new Uint8Array()).byteLength === firstBytes.byteLength) {
          await firstReleased;
          finished.push("first");
          return firstAnswer;
        }
        finished.push("second");
        releaseFirst();
        return secondAnswer;
      },
    });

    await updateAttachment(context, {
      attachment: { uri: attachmentUri },
      content: [
        new Blob([firstBytes], { type: "application/pdf" }),
        "https://example.org/between",
        new Blob([secondBytes], { type: "application/pdf" }),
      ],
    });

    expect(finished).toEqual(["second", "first"]);
    const content = puts[0]?.value.content as LexMap[];
    expect(content).toHaveLength(3);
    expect(blobCidAt(content, 0)).toBe((await cidForRawBytes(firstBytes)).toString());
    expect(content[1]?.uri).toBe("https://example.org/between");
    expect(blobCidAt(content, 2)).toBe((await cidForRawBytes(secondBytes)).toString());
  });

  it("uploads nothing when a later file has a MIME type the upload would refuse", async () => {
    const { context, requests, puts } = fakeRepo({ records: { [attachmentUri]: baseAttachment } });

    await expect(
      updateAttachment(context, {
        attachment: { uri: attachmentUri },
        content: [
          new Blob([new Uint8Array([1])], { type: "image/png" }),
          // A trailing space passes the lexicon's blob check but not the upload's MIME check.
          new Blob([new Uint8Array([2])], { type: "image/png " }),
        ],
      }),
    ).rejects.toThrow(/input\.content\[1\] has the MIME type "image\/png ".*Nothing was uploaded/);

    expect(methods(requests).filter((method) => method.endsWith("uploadBlob"))).toEqual([]);
    expect(puts).toHaveLength(0);
  });

  it("keeps the first stored entry when two blobs share a CID, matching { blobCid } past URL entries", async () => {
    const urlEntry = { $type: "org.hypercerts.defs#uri", uri: "https://example.org/a" };
    const secondA: LexMap = {
      ...storedBlobA,
      blob: { ...(storedBlobA.blob as LexMap), mimeType: "image/png", size: 999 },
    };
    const storedBlobB: LexMap = {
      $type: "org.hypercerts.defs#smallBlob",
      blob: { $type: "blob", ref: { $link: BLOB_CID_B }, mimeType: "image/png", size: 55 },
    };
    const stored: LexMap = {
      ...baseAttachment,
      content: [urlEntry, storedBlobA, urlEntry, secondA, storedBlobB],
    };
    const { context, puts } = fakeRepo({ records: { [attachmentUri]: stored } });

    await updateAttachment(context, {
      attachment: { uri: attachmentUri },
      content: [{ blobCid: BLOB_CID_B }, { blobCid: BLOB_CID_A }],
    });

    expect(puts[0]?.value.content).toEqual([
      lexParse(JSON.stringify(storedBlobB)),
      lexParse(JSON.stringify(storedBlobA)),
    ]);
  });

  it("distinguishes storing empty content [] from clearing with null", async () => {
    const emptyArr = fakeRepo({ records: { [attachmentUri]: baseAttachment } });
    await updateAttachment(emptyArr.context, {
      attachment: { uri: attachmentUri },
      content: [],
    });
    expect(emptyArr.puts[0]?.value.content).toEqual([]);
  });

  it("refuses title: null, which a required field cannot take, before any request", async () => {
    const { context, requests } = fakeRepo({ records: { [attachmentUri]: baseAttachment } });

    await expect(
      updateAttachment(context, { attachment: { uri: attachmentUri }, title: null as never }),
    ).rejects.toThrow(
      "updateAttachment: input.title cannot be null: it is required on the record. Omit it to keep the current value.",
    );
    expect(requests).toHaveLength(0);
  });

  it("rejects an unknown { blobCid } before uploading any new Blobs", async () => {
    const { context, requests, puts } = fakeRepo({
      records: { [attachmentUri]: baseAttachment },
    });
    const newPdf = new Blob([new Uint8Array([1, 2, 3])], { type: "application/pdf" });

    const error = await updateAttachment(context, {
      attachment: { uri: attachmentUri },
      content: [{ blobCid: BLOB_CID_B }, newPdf],
    }).catch((e: unknown) => e);

    // On the first read it is the caller's mistake, not a change made by someone else.
    expect(error).toBeInstanceOf(TypeError);
    expect((error as Error).message).toMatch(
      /is not present in the stored Attachment.*Nothing was written\./,
    );
    expect(methods(requests)).not.toContain("com.atproto.repo.uploadBlob");
    expect(puts).toHaveLength(0);
  });

  it("creates new location and tags atomically via applyWrites + swapCommit and reuses existing subjects", async () => {
    const { context, requests, creates, updates, swapCommits } = fakeRepo({
      records: { [attachmentUri]: baseAttachment },
      existing: { [subjectUri]: CID },
    });

    const result = await updateAttachment(context, {
      attachment: { uri: attachmentUri },
      subjects: [{ uri: subjectUri }],
      location: {
        lpVersion: "1.0",
        srs: "EPSG:4326",
        locationType: "coordinate-decimal",
        location: { string: "59.0,17.0" },
      },
      tags: [{ category: "evidence", key: "photo", name: "Photo", status: "proposed" }],
    });

    expect(methods(requests)).toEqual([
      "com.atproto.repo.getRecord", // attachment
      "com.atproto.repo.getRecord", // subject
      "com.atproto.repo.getRecord", // tag key check
      "com.atproto.sync.getLatestCommit",
      "com.atproto.repo.getRecord", // re-read before applyWrites
      "com.atproto.repo.applyWrites",
    ]);
    expect(swapCommits).toEqual([HEAD]);
    expect(creates[0]).toHaveLength(2);
    expect(updates[0]).toHaveLength(1);
    expect(updates[0]?.[0]?.collection).toBe(ATTACHMENT);
    expect(result.subjects).toEqual([{ uri: subjectUri, cid: CID, created: false }]);
    expect(result.location?.created).toBe(true);
    expect(result.tags?.[0]?.created).toBe(true);
  });

  it("stops before uploading content blobs when subjects cannot be resolved or a tag key is taken", async () => {
    const newBlob = new Blob([new Uint8Array([1, 2, 3])], { type: "application/pdf" });

    const missingSubject = fakeRepo({ records: { [attachmentUri]: baseAttachment } });
    const subjErr = await updateAttachment(missingSubject.context, {
      attachment: { uri: attachmentUri },
      subjects: [{ uri: subjectUri }],
      content: [newBlob],
    }).catch((e: unknown) => e);
    expect(subjErr).toBeInstanceOf(RecordResolutionError);
    expect((subjErr as RecordResolutionError).reason).toBe("not_found");
    expect(methods(missingSubject.requests)).not.toContain("com.atproto.repo.uploadBlob");

    const takenTag = fakeRepo({
      records: { [attachmentUri]: baseAttachment },
      existing: { [existingTagUri]: CID },
    });
    await expect(
      updateAttachment(takenTag.context, {
        attachment: { uri: attachmentUri },
        tags: [{ category: "evidence", key: "photo", name: "Photo", status: "proposed" }],
        content: [newBlob],
      }),
    ).rejects.toThrow(RecordAlreadyExistsError);
    expect(methods(takenTag.requests)).not.toContain("com.atproto.repo.uploadBlob");
  });

  it("rejects stale attachment.cid before uploading blobs and handles concurrent change between Read 1 & Read 2", async () => {
    const newBlob = new Blob([new Uint8Array([1, 2, 3])], { type: "application/pdf" });
    const storedCid = await cidOf(baseAttachment);

    const stale = fakeRepo({ records: { [attachmentUri]: baseAttachment } });
    const swapErr = await updateAttachment(stale.context, {
      attachment: { uri: attachmentUri, cid: OTHER_CID },
      content: [newBlob],
    }).catch((e: unknown) => e);
    expect(swapErr).toBeInstanceOf(WriteRejectedError);
    expect((swapErr as WriteRejectedError).code).toBe("InvalidSwap");
    expect(methods(stale.requests)).not.toContain("com.atproto.repo.uploadBlob");

    const pinnedRecords: Record<string, LexMap> = { [attachmentUri]: baseAttachment };
    const pinnedRace = fakeRepo({
      records: pinnedRecords,
      onRequest: (method) => {
        if (method === "com.atproto.repo.uploadBlob") {
          pinnedRecords[attachmentUri] = { ...baseAttachment, title: "Changed" };
        }
      },
    });
    const raceErr = await updateAttachment(pinnedRace.context, {
      attachment: { uri: attachmentUri, cid: storedCid },
      content: [newBlob],
    }).catch((e: unknown) => e);
    expect(raceErr).toBeInstanceOf(WriteRejectedError);
    expect((raceErr as WriteRejectedError).code).toBe("InvalidSwap");
    expect(pinnedRace.puts).toHaveLength(0);
  });

  it("validates offline limits, inputs, URI ownership, stored validity, and auth", async () => {
    const { context, requests } = fakeRepo({ records: { [attachmentUri]: baseAttachment } });

    await expect(updateAttachment(context, { attachment: { uri: attachmentUri } })).rejects.toThrow(
      TypeError,
    );
    await expect(
      updateAttachment(context, { attachment: { uri: attachmentUri }, bogus: 1 } as never),
    ).rejects.toThrow(TypeError);
    await expect(
      updateAttachment(context, { attachment: { uri: attachmentUri }, title: null as never }),
    ).rejects.toThrow(TypeError);
    const huge = new Blob([new Uint8Array(11_000_000)], { type: "application/pdf" });
    await expect(
      updateAttachment(context, { attachment: { uri: attachmentUri }, content: [huge] }),
    ).rejects.toThrow(TypeError);
    await expect(
      updateAttachment(context, {
        attachment: { uri: attachmentUri },
        subjects: Array.from({ length: 101 }, () => ({ uri: subjectUri })),
      }),
    ).rejects.toThrow(TypeError);
    await expect(
      updateAttachment(context, {
        attachment: { uri: attachmentUri },
        content: Array.from({ length: 101 }, () => "https://example.org/x"),
      }),
    ).rejects.toThrow(TypeError);
    await expect(
      updateAttachment(context, {
        attachment: { uri: attachmentUri },
        tags: Array.from({ length: 21 }, () => ({ uri: existingTagUri })),
      }),
    ).rejects.toThrow(TypeError);
    await expect(
      updateAttachment(context, {
        attachment: { uri: `at://${DID}/${ACTIVITY}/3k2a4b5c6d7e8` },
        title: "Nope",
      }),
    ).rejects.toThrow(TypeError);
    await expect(
      updateAttachment(context, {
        attachment: { uri: `at://did:plc:other/${ATTACHMENT}/3k2a4b5c6d7e8` },
        title: "Nope",
      }),
    ).rejects.toThrow(TypeError);
    expect(requests).toHaveLength(0);

    const unauth = createSDKContext({ client: new Client("https://pds.example") });
    await expect(
      updateAttachment(unauth, { attachment: { uri: attachmentUri }, title: "Nope" }),
    ).rejects.toThrow(/authenticated/i);

    const missing = fakeRepo({ records: {} });
    const missingErr = await updateAttachment(missing.context, {
      attachment: { uri: attachmentUri },
      title: "Nope",
    }).catch((e: unknown) => e);
    expect(missingErr).toBeInstanceOf(RecordResolutionError);
    expect((missingErr as RecordResolutionError).reason).toBe("not_found");

    const malformed = fakeRepo({
      records: { [attachmentUri]: { $type: ATTACHMENT, title: 99 } },
    });
    const malformedErr = await updateAttachment(malformed.context, {
      attachment: { uri: attachmentUri },
      title: "Nope",
    }).catch((e: unknown) => e);
    expect(malformedErr).toBeInstanceOf(RecordResolutionError);
    expect((malformedErr as RecordResolutionError).reason).toBe("invalid");
  });

  it("updates an organization's Attachment through CGS with swapRecord and surfaces ServiceAuthError / PartialWriteError", async () => {
    const orgAttachmentUri = `at://${ORG}/${ATTACHMENT}/3k2a4b5c6d7e8`;
    const storedCid = await cidOf(baseAttachment);

    const { context, requests } = fakeCgs({
      records: { [orgAttachmentUri]: baseAttachment, [existingLocationUri]: { $type: LOCATION } },
    });
    const result = await updateAttachment(
      context,
      { attachment: { uri: orgAttachmentUri, cid: storedCid }, title: "Org Attachment" },
      { repo: ORG },
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]?.method).toBe("app.certified.group.repo.putRecord");
    expect((requests[0]?.body as { swapRecord?: string } | undefined)?.swapRecord).toBe(storedCid);
    expect(result.uri).toBe(orgAttachmentUri);

    const authFail = fakeCgs({
      records: { [orgAttachmentUri]: baseAttachment },
      refuseServiceAuth: () => json(401, { error: "AuthRequired" }),
    });
    await expect(
      updateAttachment(
        authFail.context,
        { attachment: { uri: orgAttachmentUri }, title: "Fail" },
        { repo: ORG },
      ),
    ).rejects.toThrow(ServiceAuthError);

    const midFail = fakeCgs({
      records: { [orgAttachmentUri]: baseAttachment },
      answer: (req) =>
        req.method === "app.certified.group.repo.putRecord"
          ? json(500, { error: "InternalServerError" })
          : undefined,
    });
    const partialErr = await updateAttachment(
      midFail.context,
      {
        attachment: { uri: orgAttachmentUri },
        location: {
          lpVersion: "1.0",
          srs: "EPSG:4326",
          locationType: "coordinate-decimal",
          location: { string: "1,2" },
        },
      },
      { repo: ORG },
    ).catch((e: unknown) => e);
    expect(partialErr).toBeInstanceOf(PartialWriteError);
    expect((partialErr as PartialWriteError).written).toHaveLength(1);
  });

  it("rejects facets given without a shortDescription when the summary changed while the files were uploading", async () => {
    const records: Record<string, LexMap> = { [attachmentUri]: baseAttachment };
    const { context, puts } = fakeRepo({
      records,
      onRequest: (method) => {
        if (method === "com.atproto.repo.uploadBlob") {
          records[attachmentUri] = { ...baseAttachment, shortDescription: "x" };
        }
      },
    });
    const facets = [
      {
        index: { byteStart: 0, byteEnd: 6 },
        features: [{ $type: "app.bsky.richtext.facet#mention", did: DID }],
      },
    ];

    const error = await updateAttachment(context, {
      attachment: { uri: attachmentUri },
      content: [new Blob([new Uint8Array([9, 8, 7])], { type: "application/pdf" })],
      shortDescriptionFacets: facets as never,
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect((error as WriteRejectedError).code).toBe("InvalidSwap");
    expect((error as WriteRejectedError).message).toMatch(/input\.shortDescriptionFacets/);
    expect(puts).toHaveLength(0);
  });

  it("rejects a Blob without a MIME type before any request", async () => {
    const typeless = new Blob([new Uint8Array([1, 2, 3])]);
    const valid = new Blob([new Uint8Array([4, 5, 6])], { type: "application/pdf" });
    const { context, requests } = fakeRepo({ records: { [attachmentUri]: baseAttachment } });

    await expect(
      updateAttachment(context, {
        attachment: { uri: attachmentUri },
        content: [valid, typeless],
      }),
    ).rejects.toThrow(/has no MIME type/);
    expect(requests).toHaveLength(0);
  });

  it("stores a repeated { blobCid } twice and uploads a repeated Blob instance once", async () => {
    const valid = new Blob([new Uint8Array([4, 5, 6])], { type: "application/pdf" });
    const { context, requests, puts } = fakeRepo({ records: { [attachmentUri]: baseAttachment } });

    await updateAttachment(context, {
      attachment: { uri: attachmentUri },
      content: [{ blobCid: BLOB_CID_A }, { blobCid: BLOB_CID_A }, valid, valid],
    });

    expect(methods(requests).filter((m) => m === "com.atproto.repo.uploadBlob")).toHaveLength(1);
    expect(puts[0]?.value.content).toHaveLength(4);
  });

  it("names input.content[i] when an upload fails", async () => {
    const valid = new Blob([new Uint8Array([4, 5, 6])], { type: "application/pdf" });
    const { context } = fakeRepo({
      records: { [attachmentUri]: baseAttachment },
      uploadBlob: () => json(500, { error: "InternalServerError" }),
    });

    await expect(
      updateAttachment(context, {
        attachment: { uri: attachmentUri },
        content: ["https://example.org/a", valid],
      }),
    ).rejects.toThrow(/could not upload input\.content\[1\]/);
  });

  it("fails with InvalidSwap when a kept { blobCid } is gone on the read after the uploads", async () => {
    const valid = new Blob([new Uint8Array([4, 5, 6])], { type: "application/pdf" });
    const raceRecords: Record<string, LexMap> = { [attachmentUri]: baseAttachment };
    const { context, puts } = fakeRepo({
      records: raceRecords,
      onRequest: (method) => {
        if (method === "com.atproto.repo.uploadBlob") {
          raceRecords[attachmentUri] = { ...baseAttachment, content: [] };
        }
      },
    });

    const error = await updateAttachment(context, {
      attachment: { uri: attachmentUri },
      content: [{ blobCid: BLOB_CID_A }, valid],
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect((error as WriteRejectedError).code).toBe("InvalidSwap");
    expect((error as WriteRejectedError).attempted).toEqual([]);
    expect((error as Error).message).toMatch(/input\.content\[0\]\.blobCid \(.*\) is no longer in/);
    expect((error as Error).message).toMatch(
      /blobs uploaded earlier in this call are not rolled back/,
    );
    expect((error as Error).message).toMatch(/Read the Attachment afresh and call again\./);
    expect(puts).toHaveLength(0);
  });

  it("fails with InvalidSwap, not TypeError, when a kept { blobCid } is gone on a second read that uploaded nothing", async () => {
    const raceRecords: Record<string, LexMap> = { [attachmentUri]: baseAttachment };
    let reads = 0;
    const { context, puts } = fakeRepo({
      records: raceRecords,
      existing: { [subjectUri]: CID },
      onRequest: (method) => {
        // The target is read first, the subject next, then the target again.
        if (method === "com.atproto.repo.getRecord" && ++reads === 2) {
          raceRecords[attachmentUri] = { ...baseAttachment, content: [] };
        }
      },
    });

    const error = await updateAttachment(context, {
      attachment: { uri: attachmentUri },
      subjects: [{ uri: subjectUri }],
      content: [{ blobCid: BLOB_CID_A }],
    }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(WriteRejectedError);
    expect((error as WriteRejectedError).code).toBe("InvalidSwap");
    expect((error as Error).message).not.toMatch(/rolled back/);
    expect(puts).toHaveLength(0);
  });
});
