import { type LexMap, lexParse } from "@atproto/lex";
import { cidForLex } from "@atproto/lex-cbor";
import * as collection from "@hypercerts-org/lexicon/org/hypercerts/collection";
import { describe, expect, it, vi } from "vitest";
import { SignatureError } from "../errors.js";
import type { Signer } from "../signature/signer.js";
import { DID } from "../test-utils/fake-pds.js";
import { fakeRepo } from "../test-utils/fake-repo.js";
import { createdViaSignatures, inlineSignature } from "../test-utils/records.js";
import { createdViaVerifies, signatureTypes, signing } from "../test-utils/signing.js";
import { createBuildContext, prepareUpdated } from "./build-context.js";

const INLINE = "app.certified.signature.defs#inline";
const CREATED_VIA = "app.certified.signature.defs#createdVia";

// The record an update read, with the `createdVia` an earlier write left and another signature.
const read = lexParse(
  JSON.stringify({
    title: "Saved",
    type: "favorites",
    createdAt: "2024-01-01T00:00:00.000Z",
    signatures: [...createdViaSignatures, inlineSignature],
  }),
) as LexMap;

// `prepareUpdated` is the one place every operation that replaces a record passes through.
const prepare = (context: Parameters<typeof createBuildContext>[0], record = read) =>
  prepareUpdated(
    createBuildContext(context, "updateCollection"),
    "Collection",
    collection.main,
    record as never,
    "3k2a4b5c6d7e8",
  );

describe("prepareUpdated and the createdVia of the record it prepares", () => {
  it("drops the stale one and keeps the other signatures when the context has no signer", async () => {
    const { value } = await prepare(fakeRepo().context);

    expect(signatureTypes(value)).toEqual([INLINE]);
  });

  it("drops the stale one and appends a new one before the CID is computed, when it has a signer", async () => {
    const { context, didKey } = await signing(fakeRepo().context);

    const { value, ref } = await prepare(context);

    expect(signatureTypes(value)).toEqual([INLINE, CREATED_VIA]);
    expect(await createdViaVerifies(value, DID, didKey)).toBe(true);
    expect(ref.cid).toBe((await cidForLex(value)).toString());
  });

  it("does not sign a record that is not valid, and reports it as an invalid update", async () => {
    const sign = vi.fn(async () => new Uint8Array(64));
    const signer: Signer = { key: "did:web:app.example#key", sign };

    await expect(
      prepare({ ...fakeRepo().context, signer }, { ...read, title: undefined } as never),
    ).rejects.toThrow(/the updated Collection is not a valid org\.hypercerts\.collection record/);
    expect(sign).not.toHaveBeenCalled();
  });

  it("lets a failing signer's SignatureError through, not as an invalid record", async () => {
    const signer: Signer = { key: "did:web:app.example#key", sign: async () => new Uint8Array(71) };

    await expect(prepare({ ...fakeRepo().context, signer })).rejects.toBeInstanceOf(SignatureError);
  });
});
