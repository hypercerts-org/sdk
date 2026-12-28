import { l } from "@atproto/lex";
import { cidString, strictObject } from "./input.js";
import { tryParseRecordUri } from "./resolve-record-ref.js";

/**
 * The record a call changes or removes in the repository written to, as `{ uri, cid? }`: the
 * `activity`, `project`, `attachment`, `collection`, `award`, `contribution`,
 * `contributorInformation`, `rights`, `measurement`, `evaluation`, `acknowledgement`, `location`,
 * `tag`, `feature`, `definition`, `response` or `receipt` field of an update operation (including
 * `updateFundingReceipt`), of `addCollectionItems`, `removeCollectionItems`,
 * `addActivityToCollection` and `addActivityToProject`, and of a delete operation (including
 * `deleteFundingReceipt`), and the record a social undo operation deletes.
 *
 * @remarks
 * This is not how a call refers to a record it only points at. A subject, an item, a location, a
 * tag or any other record you reference is `{ uri }` ({@link ExistingRecord}): the SDK reads it and
 * pins its current CID itself, and nothing checks whether it changed since you read it.
 *
 * Take `uri` and `cid` from the result of the create function; do not pass the whole result, which
 * is rejected with `InvalidInputError` when it has fields besides `uri` and `cid`, as most create
 * results do.
 *
 * `cid` is a guard, and its absence means something different for each kind of operation:
 *
 * - Delete operations delete whatever version the record has.
 * - Update, add and remove operations build the new record from the latest read of the stored
 *   record, and fail if it changed since that read.
 *
 * With a `cid`, an operation that changes the record fails unless the stored record still has it,
 * before uploading blobs and again before writing, so a change that lands during the uploads is
 * found after the blobs are uploaded and they are not rolled back (see {@link uploadBlob}). A stale
 * `cid` fails the same way on every call: pass the record's current CID, or leave `cid` out.
 */
export interface RecordTarget {
  /**
   * The URI of the record (`at://<did>/<collection>/<rkey>`), in the repository written to (the
   * signed-in account's own repository, or `{ repo }` for an organization).
   */
  uri: string;
  /**
   * The CID the record must still have, as returned with its URI. A mismatch fails with
   * {@link WriteRejectedError} (`code: "InvalidSwap"`) and nothing is written or deleted. Absent: a
   * delete removes the record whatever its version, and an operation that changes it guards the
   * write against changes since its own read. A string that is not a CID is rejected.
   */
  cid?: string | undefined;
}

/** Strict validator for a full record AT-URI (`at://<did>/<collection>/<rkey>`). */
export const recordUri = l.custom<string>(
  (value): value is string => typeof value === "string" && tryParseRecordUri(value) !== undefined,
  "must be a full record URI, at://<did>/<collection>/<rkey>, with a DID (not a handle) as the authority; a bare DID or a URI without a collection and record key is not accepted",
);

const cid = l.optional(cidString);

/** Strict validator for a record target `{ uri, cid? }` used by delete and update operations. */
export const recordTarget = strictObject({ uri: recordUri, cid });
