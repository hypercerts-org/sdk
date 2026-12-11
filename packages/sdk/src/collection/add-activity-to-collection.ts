import type { ActivityEntryResult } from "../activity/activity-entry.js";
import type { ActivityInput } from "../activity/create-activity.js";
import type { SDKContext } from "../context.js";
import type { RecordTarget } from "../internal/record-target.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import type { ExistingRecord } from "../internal/slots.js";
import type { WriteOptions } from "../write-options.js";
import { addActivity } from "./add-activity.js";

const OPERATION = "addActivityToCollection";

/** The input of {@link addActivityToCollection}. */
export interface AddActivityToCollectionInput {
  /**
   * The Collection to add to: `{ uri, cid? }`, with the URI as
   * `at://<did>/org.hypercerts.collection/<rkey>`. It must be in the repository written to (your
   * own, or `{ repo }`), and be identified by a DID, not a handle. The SDK reads it and writes the
   * new version. Pass `{ uri: created.uri, cid: created.cid }` rather than the full result of
   * {@link createCollection}.
   */
  collection: RecordTarget;
  /**
   * The Activity to add: the data of a new Activity (see {@link ActivityInput}), or `{ uri }` of an
   * existing one, which is read once for its CID and never changed.
   */
  activity: ActivityInput | ExistingRecord;
  /** A positive decimal as a string, such as `"2"` or `"0.5"`, kept as written. Up to 100 chars. */
  weight?: string | undefined;
  /**
   * Whether to skip an existing Activity (`activity: { uri }`) whose URI is already an item of the
   * Collection. Default: `true`. The URIs are compared as strings with the Collection the call reads
   * first, so an Activity that Collection already lists is not read. If another writer lists it only
   * after that read, it is read, but the call still writes nothing and returns `skipped: 1`.
   *
   * A new Activity (its data) always gets a fresh key and is never skipped. With `false`, the
   * Activity is appended even if it is already listed, which lists it twice. This is the same option
   * as {@link addCollectionItems} has.
   */
  deduplicate?: boolean | undefined;
}

/**
 * The result of {@link addActivityToCollection}.
 *
 * @remarks
 * `uri` and `cid` are the Collection that was updated: its unchanged URI and the CID of its new
 * version. The Collection is the main record because the call changes it; the Activity may only be
 * reused, and sits beside it as `activity`.
 *
 * `added` and `skipped` are counts, as in {@link AddCollectionItemsResult}: one of them is `1`.
 * When `skipped` is `1`, nothing was written: `uri` and `cid` are the Collection as it was read,
 * and `activity` is the Activity as the Collection already lists it (`created` is `false`, and
 * `cid` is the CID that item pins, which may be older than the Activity's current version).
 */
export interface AddActivityToCollectionResult extends StrongRef {
  /** The Activity, created or reused. See {@link ActivityEntryResult}. */
  activity: ActivityEntryResult;
  /** `1` when the Activity was appended to the Collection, `0` when it was skipped. */
  added: 0 | 1;
  /**
   * `1` when the Activity was already an item of the Collection and `deduplicate` (the default)
   * skipped it, so nothing was written; `0` when it was appended.
   */
  skipped: 0 | 1;
}

/**
 * Adds an Activity to an existing Collection (`org.hypercerts.collection`) in one atomic write.
 *
 * @remarks
 * `collection` is `{ uri, cid? }`: a record that is read, and written again with the Activity added.
 * `activity` is the data of a new Activity (created as {@link createActivity} does) or `{ uri }` (an
 * existing one, read once for its CID and never changed). It is appended as the last item, with
 * `weight`, and the rest of the Collection is kept. The record's `createdVia` signature is
 * replaced: see {@link CreateSDKContextOptions.signer}.
 *
 * Deduplication: with `activity: { uri }` and `deduplicate` (the default), an Activity whose URI is
 * already an item is not added again. The URI is compared as a string with the items of the
 * Collection that was read first, so the Activity is not read and nothing is written; the call
 * returns the Collection as read, `skipped: 1` and the Activity as the Collection lists it. The
 * check runs again on the read before the write, in case another writer added it meanwhile: the
 * Activity has been read by then, but nothing is written. A new Activity (its data) is never
 * skipped. Pass `deduplicate: false` to append the Activity even when it is listed.
 *
 * Concurrent changes: with `activity: { uri }` the Collection alone is replaced (`putRecord` with
 * `swapRecord`, the CID of the version read), so only a change to the Collection itself since it
 * was read fails the write; other writes to the account do not. With a new Activity, its records
 * and the Collection go in one `applyWrites`, which can only be guarded by the repository's head
 * commit (`swapCommit`), so any write to the account since then fails it. Both fail with
 * {@link WriteRejectedError} (`code` `"InvalidSwap"`) and nothing is written: call again. With
 * `collection.cid` the Collection must still have that version, on both reads; a stale one fails
 * every time, so call again without it, or with the current CID. Only your own Collections.
 *
 * With `{ repo: orgDid }` the Collection must be in the organization's repository. A new Activity is
 * created first, then the Collection is replaced with one `putRecord` guarded by the Collection's own
 * version (`swapRecord`), so a concurrent change to it is still refused. The repository-wide
 * `swapCommit` that guards the account's own repository when a new Activity is created is not
 * available through the Certified Group Service and is not sent: another write to the organization
 * that does not touch the Collection is not detected. If the update fails after the Activity was created,
 * {@link PartialWriteError} says so; pass the new Activity as `{ uri }` to try again, but only when
 * the Collection update was rejected. When its `failure` is a {@link WriteOutcomeUnknownError}, the
 * update may have landed: read the Collection first, because adding a new Activity again appends a
 * second item, and so does an existing one with `deduplicate: false`. Replacing a
 * Collection that another member created needs the admin role.
 *
 * @param context - The shared context from {@link createSDKContext}, with an authenticated client or, for
 *   `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and no
 *   client.
 * @param input - The Collection `{ uri, cid? }` (fails if the record changed since it was read),
 *   the Activity and an optional weight.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the Certified Group Service instead of the account's own repository; see {@link WriteOptions}. Needs `cgs` on the context.
 * @returns The Collection's new version as `uri` and `cid`, the Activity as `activity` (`created`
 * is `false` for `{ uri }`), and `added` and `skipped` (`1` or `0`).
 * @throws {@link TypeError} If the input is invalid or the Collection is not your own. Nothing
 * was written.
 * @throws {@link RecordResolutionError} If the Collection, the repository's latest commit or an
 * existing record the input points at cannot be read, or the Collection is not a valid collection
 * record (`"invalid"`). `reason` says whether retrying can help (`"unavailable"`) or not. Nothing
 * was written, but the repository's latest commit and the second read of the Collection come after
 * a new Activity's uploads, so blobs uploaded earlier in the call stay uploaded.
 * @throws {@link ServiceAuthError} For organization writes through CGS (`{ repo }`), if the
 * account's PDS refuses or fails to issue a service-auth token. The request that needed the token
 * was not sent; blobs uploaded earlier in the call stay uploaded.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 * 64 bytes or, for a `did:key` signer, does not verify. Other keys get only the length check.
 * Nothing was written; blobs uploaded earlier in the call stay uploaded.
 * @throws {@link Error} If an upload fails, or the Collection is full (1000 items). Nothing was
 * written.
 * @throws {@link WriteRejectedError} If the PDS rejected the write, including `"InvalidSwap"` (the
 * Collection, or for a new Activity the repository, changed since it was read, or the Collection
 * no longer has `collection.cid`). Nothing was changed.
 * @throws {@link PartialWriteError} For organization writes through CGS, if a write fails after at least one record of the call was written. Nothing is rolled back.
 * @throws {@link WriteOutcomeUnknownError} If the PDS gave no usable answer. For `activity: { uri }`
 * with `deduplicate` (the default), calling again is safe: it re-reads the Collection and, if the
 * append applied, returns `skipped: 1` without writing (with `collection.cid`, a repeat after an
 * applied append fails with `"InvalidSwap"`: leave `cid` out). Otherwise a retry can duplicate
 * records: a new Activity is created again under new keys, and `deduplicate: false` can add the
 * item twice. Compare the Collection's stored CID with the Collection entry of `attempted`: a match
 * means the append applied. Any other CID is inconclusive (another writer may have changed the
 * Collection before or after the append).
 *
 * @example
 * ```ts
 * import { addActivityToCollection } from "@hypercerts-org/sdk/collection";
 *
 * // `context` comes from createSDKContext. `activity` is the data of a new Activity or { uri }.
 * const { uri, cid, activity } = await addActivityToCollection(context, {
 *   collection: { uri: "at://did:plc:abc123/org.hypercerts.collection/3k2a4b5c6d7e8" },
 *   activity: { title: "Reforestation", shortDescription: "Planting trees." },
 *   weight: "2",
 * });
 * ```
 *
 * @example An existing Activity that may already be listed
 * ```ts
 * import { addActivityToCollection } from "@hypercerts-org/sdk/collection";
 *
 * // `context` comes from createSDKContext.
 * const result = await addActivityToCollection(context, {
 *   collection: { uri: "at://did:plc:abc123/org.hypercerts.collection/3k2a4b5c6d7e8" },
 *   activity: { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e8" },
 * });
 * // `skipped` is 1 when it was already an item: nothing was written, and `result.cid` is the
 * // Collection as it was read.
 * console.log(result.skipped);
 * ```
 */
export async function addActivityToCollection(
  context: SDKContext,
  input: AddActivityToCollectionInput,
  options?: WriteOptions,
): Promise<AddActivityToCollectionResult> {
  return addActivity(
    context,
    OPERATION,
    { field: "collection", noun: "Collection" },
    input,
    options,
  );
}
