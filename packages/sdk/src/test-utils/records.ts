import { type LexMap, lexParse, parseCid, type TypedBlobRef } from "@atproto/lex";
import { cidForLex } from "@atproto/lex-cbor";
import { CID, DID } from "./fake-pds.js";

/** The AT-URI of a record owned by the test account. */
export const uriOf = (collection: string, rkey = "3k2a4b5c6d7e8") =>
  `at://${DID}/${collection}/${rkey}`;

/** A small PNG-typed blob. */
export const png = () => new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });

/** A valid `TypedBlobRef` as uploadBlob returns it, for tests that reuse a blob. */
export const typedBlobRef = (
  { cid = CID, mimeType = "image/png", size = 3 } = {} as {
    cid?: string;
    mimeType?: string;
    size?: number;
  },
): TypedBlobRef => ({
  $type: "blob",
  ref: parseCid(cid, { flavor: "raw" }),
  mimeType,
  size,
});

/** The CID a PDS reports for a stored record, as it computes it from the stored value. */
export const cidOf = async (value: LexMap) =>
  (await cidForLex(lexParse(JSON.stringify(value)))).toString();

/** A coordinate location input with the given name. */
export const location = (name: string) => ({
  lpVersion: "1.0",
  srs: "http://www.opengis.net/def/crs/OGC/1.3/CRS84",
  locationType: "coordinate-decimal",
  location: { string: "90.17,27.47" },
  name,
});

/** The `signatures` of a stored record: one inline `createdVia` signature, with bytes in it. */
export const createdViaSignatures = [
  {
    $type: "app.certified.signature.defs#createdVia",
    signature: { $bytes: "AQID" },
    key: "did:web:app.example#key",
  },
];

/** A stored `#inline` signature by another party: no operation changes or re-signs it. */
export const inlineSignature = {
  $type: "app.certified.signature.defs#inline",
  signature: { $bytes: "AQID" },
  key: "did:web:other.example#key",
};
