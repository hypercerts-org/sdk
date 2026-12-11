import { addActivity } from "../collection/add-activity.js";
import type {
  AddActivityToCollectionInput,
  AddActivityToCollectionResult,
} from "../collection/add-activity-to-collection.js";
import type { SDKContext } from "../context.js";
import type { ExistingRecord } from "../internal/slots.js";
import type { WriteOptions } from "../write-options.js";
import { assertIsProject } from "./assert-is-project.js";

const OPERATION = "addActivityToProject";

/**
 * The input of {@link addActivityToProject}: {@link AddActivityToCollectionInput} with `project` in
 * place of `collection`.
 */
export interface AddActivityToProjectInput
  extends Omit<AddActivityToCollectionInput, "collection"> {
  /**
   * The Project to add to: `{ uri }` as `at://<did>/org.hypercerts.collection/<rkey>`, a Collection
   * of type `project` in the repository written to (your own, or `{ repo }`), identified by a DID.
   */
  project: ExistingRecord;
}

/**
 * The result of {@link addActivityToProject}: the Project's new version as `uri` and `cid`, the
 * Activity as `activity`, and `skipped`. Same shape as {@link AddActivityToCollectionResult}: when
 * `skipped` is `true`, nothing was written and `uri` and `cid` are the Project as it was read.
 */
export type AddActivityToProjectResult = AddActivityToCollectionResult;

/**
 * Adds an Activity to an existing Project (a Collection of type `project`) in one atomic write.
 *
 * @remarks
 * Works like {@link addActivityToCollection}, which also covers the `activity` forms, the
 * concurrency check, `deduplicate` and the handling of the Project's `signatures` (its old
 * `createdVia` is removed, and a new one is added if the context has a `signer`). With
 * `activity: { uri }` and `deduplicate` (the default), an Activity whose URI is already an item of
 * the Project is not added again: nothing is written and the call returns the Project as read with
 * `skipped: true`. It also checks that the Collection's type is `project`, before anything else; a
 * Collection of another type is refused with a `TypeError`.
 *
 * With `{ repo: orgDid }` the Project must be in the organization's repository. A new Activity is
 * created first, then the Project is replaced with one `putRecord` guarded by the Project's own
 * version (`swapRecord`), so a concurrent change to it is still refused. The repository-wide
 * `swapCommit` that guards the account's own repository when a new Activity is created is not
 * available through the Certified Group Service and is not sent: another write to the organization
 * that does not touch the Project is not detected. If the update fails after the Activity was created,
 * {@link PartialWriteError} says so; pass the new Activity as `{ uri }` to try again, but only when
 * the Project update was rejected. When its `failure` is a {@link WriteOutcomeUnknownError}, the
 * update may have landed: read the Project first, because adding a new Activity again appends a
 * second item, and so does an existing one with `deduplicate: false`. Replacing a
 * Project that another member created needs the admin role.
 *
 * @param context - The shared context from {@link createSDKContext}, with an authenticated client or, for
 *   `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and no
 *   client.
 * @param input - The Project, the Activity and an optional weight.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the Certified Group Service instead of the account's own repository; see {@link WriteOptions}. Needs `cgs` on the context.
 * @returns The Project's new version as `uri` and `cid`, and the Activity as `activity` (`created` is
 * `false` for `{ uri }`). When `skipped` is `true`, the Activity was already an item and nothing was
 * written: `uri` and `cid` are the Project as read, and `activity` is the item as the Project lists
 * it.
 * @throws {@link TypeError} If the input is invalid, or the Collection is not your own Project.
 * @throws {@link RecordResolutionError} If the Project, the repository's latest commit or an
 * existing record the input points at cannot be read, or the Project is not a valid collection
 * record (`"invalid"`). `reason` says whether retrying can help (`"unavailable"`) or not. Nothing
 * was written, but the repository's latest commit and the second read of the Project come after a
 * new Activity's uploads, so blobs uploaded earlier in the call stay uploaded.
 * @throws {@link ServiceAuthError} For organization writes through CGS (`{ repo }`), if the
 * account's PDS refuses or fails to issue a service-auth token. The request that needed the token
 * was not sent; blobs uploaded earlier in the call stay uploaded.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 * 64 bytes or, for a `did:key` signer, does not verify. Other keys get only the length check.
 * Nothing was written; blobs uploaded earlier in the call stay uploaded.
 * @throws {@link WriteRejectedError} If the PDS rejected the write, including `"InvalidSwap"`: the
 * Project changed since it was read (`activity: { uri }`), or the repository did (a new Activity).
 * @throws {@link PartialWriteError} For organization writes through CGS, if a write fails after at least one record of the call was written. Nothing is rolled back.
 * @throws {@link WriteOutcomeUnknownError} If the PDS gave no usable answer. Not safe to call again:
 * a retry can duplicate new records under new keys. For `activity: { uri }` only the Project was written
 * (one `putRecord`): its stored CID is no proof either way. Compare it with the Project entry of `attempted`:
 * a match means the append applied, so do not call again. Any other CID is inconclusive (another writer
 * may have changed the Project before or after the append). With `deduplicate` (the default) a retry
 * re-reads the Project and, if the append applied, returns `skipped: true` without writing; with
 * `deduplicate: false` it can add the item twice.
 *
 * @example
 * ```ts
 * import { addActivityToProject } from "@hypercerts-org/sdk/project";
 *
 * // `context` comes from createSDKContext. `activity` is the data of a new Activity or { uri }.
 * const { uri, cid, activity, skipped } = await addActivityToProject(context, {
 *   project: { uri: "at://did:plc:abc123/org.hypercerts.collection/3k2a4b5c6d7e8" },
 *   activity: { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e8" },
 *   weight: "2",
 * });
 * // `skipped` is true when the Activity was already an item: nothing was written, and `cid` is the
 * // Project as it was read.
 * ```
 */
export async function addActivityToProject(
  context: SDKContext,
  input: AddActivityToProjectInput,
  options?: WriteOptions,
): Promise<AddActivityToProjectResult> {
  return addActivity(
    context,
    OPERATION,
    {
      field: "project",
      noun: "Project",
      check: ({ type }, uri) =>
        assertIsProject(OPERATION, uri, type, {
          verb: "add to",
          operation: "addActivityToCollection",
        }),
    },
    input,
    options,
  );
}
