import * as collection from "@hypercerts-org/lexicon/org/hypercerts/collection";
import { deleterOf } from "../internal/delete-record.js";
import type { RecordTarget } from "../internal/record-target.js";

/** The input of {@link deleteCollection}: the `org.hypercerts.collection` record to delete. */
export interface DeleteCollectionInput {
  /**
   * The collection record to delete, as `{ uri, cid? }`. Pass only `{ uri, cid }` (not the full
   * {@link CreateCollectionResult} object from {@link createCollection}, which carries extra
   * fields and is rejected with `InvalidInputError`).
   */
  collection: RecordTarget;
}

/**
 * Deletes a Collection (`org.hypercerts.collection` — including favorites, portfolios, programs
 * or projects) from the repository written to.
 *
 * @remarks
 * Deletes only the Collection record itself. Items it pointed at (activities, features, nested
 * collections) and supporting records (locations, tags) are left untouched. To guard against accidentally deleting a non-project collection, use `deleteProject`
 * from `@hypercerts-org/sdk/project`.
 *
 * With `collection.cid`, the PDS deletes the record only if it still has that CID (`swapRecord`),
 * rejecting a concurrent edit with {@link WriteRejectedError} (`code: "InvalidSwap"`). Without
 * `cid`, the record is deleted regardless of its current version.
 *
 * Deleting a record that is already gone succeeds, so calling again after
 * {@link WriteOutcomeUnknownError} is safe. With OAuth, the session needs `delete` permission on
 * `org.hypercerts.collection`; in an organization (`{ repo }`), deleting a record created by
 * another member requires the `admin` role.
 *
 * @param context - The shared context from {@link createSDKContext}.
 * @param input - The collection record to delete. See {@link DeleteCollectionInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the
 * Certified Group Service instead of the account's own repository; see {@link WriteOptions}.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns Resolves when the record is gone.
 * @throws {@link InvalidInputError} If `collection.uri` is not an `org.hypercerts.collection` URI
 * in the repository written to, `collection.cid` is not a valid CID, or `input` or
 * `input.collection` has unknown fields (such as passing a full {@link CreateCollectionResult}).
 * Nothing was sent.
 * @throws {@link ServiceAuthError} For organization writes through CGS (`{ repo }`), if the
 * account's PDS refuses or fails to issue a service-auth token. Nothing was sent to CGS.
 * @throws {@link WriteRejectedError} If the PDS or CGS rejected the delete (HTTP 4xx), including
 * `"InvalidSwap"` when `cid` no longer matches or the repository is no longer at the `swapCommit`
 * you passed. Nothing was deleted.
 * @throws {@link WriteOutcomeUnknownError} If no usable answer came back. Safe to call again.
 * @throws {@link Error} If the client is not authenticated.
 *
 * @example
 * ```ts
 * import { deleteCollection } from "@hypercerts-org/sdk/collection";
 *
 * // `context` comes from createSDKContext; `created` came from createCollection.
 * await deleteCollection(context, { collection: { uri: created.uri, cid: created.cid } });
 * ```
 *
 * @example Passing the whole create result throws
 * ```ts
 * import { deleteCollection } from "@hypercerts-org/sdk/collection";
 *
 * // Wrong: `created` has more fields than `{ uri, cid }`, so this throws InvalidInputError.
 * await deleteCollection(context, { collection: created });
 *
 * // Right: pass only the URI and CID.
 * await deleteCollection(context, { collection: { uri: created.uri, cid: created.cid } });
 * ```
 */
export const deleteCollection = deleterOf<DeleteCollectionInput>(
  "deleteCollection",
  collection.main.$type,
  "collection",
);
