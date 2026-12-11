import { l } from "@atproto/lex";
import type { SDKContext } from "../context.js";
import { property } from "../internal/describe.js";
import { compact } from "../internal/input.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import { prepareSlots } from "../internal/slots.js";
import { readCommitGuard } from "../internal/submit-writes.js";
import type { WriteOptions } from "../write-options.js";
import {
  type CollectionItemInput,
  type CreateCollectionItemResult,
  planCollectionItem,
} from "./build-collection.js";
import {
  assertCollectionCapacity,
  collectionMutationSchema,
  nonEmptyItems,
  type RecordTarget,
  readOwnCollection,
  selectItemsToAdd,
  startCollection,
  submitCollectionUpdate,
} from "./collection-record.js";

/**
 * Input for {@link addCollectionItems}: the Collection to append to, the items to add, and whether
 * to skip duplicate existing-record URIs.
 */
export interface AddCollectionItemsInput {
  /**
   * The Collection to add items to: `{ uri, cid? }`. Pass `{ uri: created.uri, cid: created.cid }`
   * rather than the full result of {@link createCollection}.
   */
  collection: RecordTarget;
  /**
   * The items to append, in order (at least one). Each entry is a new Activity, Feature or child
   * Collection, or `{ uri }` of an existing record of any lexicon (for example an Activity,
   * Feature, Collection, profile or badge award), with an optional `weight`. See
   * {@link CollectionItemInput}.
   */
  items: readonly CollectionItemInput[];
  /**
   * Whether to skip existing-record (`{ uri }`) items whose URI is already in the Collection, or
   * repeated earlier in `items` (keeping the first). Default: `true`.
   *
   * New inline items (`{ activity }`, `{ feature }`, `{ collection }`) always get fresh keys and
   * are never skipped. When every item is skipped, nothing is written and `added` is `0`.
   */
  deduplicate?: boolean | undefined;
}

/**
 * The result of {@link addCollectionItems}: the Collection's URI and CID, how many items were
 * appended vs skipped, and the results for the appended items in order.
 */
export interface AddCollectionItemsResult extends StrongRef {
  /** How many items were appended (`0` when every item was skipped as a duplicate). */
  added: number;
  /** How many `{ uri }` items were skipped because their URI was already present or repeated in `items`. */
  skipped: number;
  /** Results for the items that were appended, in input order (omitting skipped duplicates). */
  items: readonly CreateCollectionItemResult[];
}

const addCollectionItemsSpec = {
  operation: "addCollectionItems",
  schema: collectionMutationSchema({
    items: nonEmptyItems(l.unknown()),
    deduplicate: l.optional(l.boolean()),
  }),
};

/**
 * Appends one or more items (new Activities, Features, child Collections, or `{ uri }` references
 * to existing records of any lexicon) to an existing `org.hypercerts.collection` record in the
 * signed-in account's repository (or an organization's with `{ repo: orgDid }`).
 *
 * @param context - SDK context from {@link createSDKContext}, with an authenticated client or, for
 *   `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and no
 *   client.
 * @param input - The Collection target `{ uri, cid? }`, a non-empty list of items, and optional
 *   `deduplicate` (default `true`).
 * @param options - Optional write options. Pass `{ repo: orgDid }` to update a Collection in an
 *   organization's repository through the Certified Group Service.
 * @returns The Collection's URI and CID, `added` and `skipped` counts, and the appended items'
 *   results in input order.
 *
 * @throws {@link TypeError} Invalid input, empty `items`, invalid item shape or URI, an item that is
 *   the Collection itself, duplicate new
 *   vocabulary tag keys, more than 200 records in one write, a Collection URI of another lexicon or
 *   repository, or a resulting record that fails lexicon validation. Input and write-limit checks
 *   run before uploads; nothing is written.
 * @throws {@link RecordResolutionError} The Collection, a referenced `{ uri }` item or a
 *   repository cannot be read, the SDK cannot check whether a new tag's key is free, or it cannot
 *   read the repository's latest commit (`reason: "not_found"`, `"invalid"`, or `"unavailable"`);
 *   or the stored Collection is not a valid `org.hypercerts.collection` record (`reason:
 *   "invalid"`). Nothing was written.
 * @throws {@link RecordAlreadyExistsError} A new supporting record (such as a vocabulary tag) has a
 *   key that is already taken. Nothing is uploaded or written.
 * @throws {@link ServiceAuthError} For organization writes through CGS, the signed-in account's PDS
 *   could not issue a service-auth token.
 * @throws {@link WriteRejectedError} The PDS or CGS rejected the write — including
 *   `code: "InvalidSwap"` when `collection.cid` does not match or the Collection (or repo, when
 *   creating inline items) changed concurrently. Nothing was written. Without a pinned
 *   `collection.cid`, call again to read afresh; a stale `collection.cid` fails again, so call
 *   again without it, or with the Collection's current CID.
 * @throws {@link WriteOutcomeUnknownError} No usable answer came back. Check `attempted` before
 *   retrying.
 * @throws {@link WriteResultMismatchError} The PDS reported different URIs or CIDs than computed.
 * @throws {@link PartialWriteError} For organization writes through CGS creating inline items, a
 *   later request failed after at least one record landed. Nothing is rolled back.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 *   64 bytes or, for a `did:key` signer, does not verify. Nothing was written; blobs uploaded earlier in
 *   the call stay uploaded.
 * @throws {@link Error} The client is not authenticated, the Collection would exceed 1,000 items,
 *   or a blob upload failed.
 *
 * @remarks
 * Signatures: the Collection's `createdVia` signature signed the version that was read, so it no
 * longer verifies and is removed, whether or not the context has a `signer`. With a `signer` (see
 * {@link createSDKContext}) a new one, for the updated Collection, is signed before the write and
 * appended. Other entries in `signatures` (`#inline` signatures, references to proof records) are
 * kept as they were and are not checked: if they signed the earlier version, they no longer verify
 * either. Records the call creates, such as a new location, are signed like any record this SDK creates.
 *
 * Every `{ uri }` item that is appended (not skipped as a duplicate) is a strong reference: the SDK
 * reads the record to pin its current CID. All items in `input.items` are validated before any
 * network request (so malformed URIs or weights fail with `TypeError` even if they would have been
 * deduplicated). With `deduplicate: true` (the default), skipped duplicate `{ uri }` items are not
 * fetched; if every item is skipped, no write is sent and the Collection's existing `{ uri, cid }`
 * is returned with `added: 0`, and its `signatures` are left as they are.
 *
 * When all appended items are existing `{ uri }` references, the SDK sends a single `putRecord`
 * guarded by `swapRecord`. When any item creates new records, it sends one atomic `applyWrites`
 * guarded by `swapCommit` on the account's own PDS. For organization writes through CGS
 * (`{ repo: orgDid }`), writes are sent one record per request without `swapCommit` (though
 * `swapRecord` still guards the Collection update itself, and a mid-batch failure throws
 * {@link PartialWriteError}).
 *
 * Files of new inline items are uploaded before the write and are not rolled back if it fails; see
 * {@link uploadBlob}. The Collection is read before the uploads and again before the write, and
 * `collection.cid` and the 1,000-item limit are checked both times, so a change that lands during
 * the uploads fails after the blobs are uploaded.
 *
 * @example
 * ```ts
 * import { addCollectionItems } from "@hypercerts-org/sdk/collection";
 *
 * // `context` comes from createSDKContext; `list` came from createCollection.
 * const result = await addCollectionItems(context, {
 *   collection: { uri: list.uri, cid: list.cid },
 *   items: [
 *     { uri: "at://did:plc:alice/app.certified.actor.profile/self" },
 *     { uri: "at://did:plc:bob/app.certified.actor.profile/self" },
 *   ],
 * });
 * ```
 */
export async function addCollectionItems(
  context: SDKContext,
  input: AddCollectionItemsInput,
  options?: WriteOptions,
): Promise<AddCollectionItemsResult> {
  const { build, parsed, rkey } = startCollection(context, addCollectionItemsSpec, input, options);
  const deduplicate = parsed.deduplicate ?? true;
  const planned = parsed.items.map((item, i) =>
    planCollectionItem(build, `input.items[${i}]`, item),
  );
  parsed.items.forEach((item, i) => {
    // The item would pin the Collection's current CID, which this same write replaces.
    if (property(item, "uri") === parsed.collection.uri) {
      throw new TypeError(
        `${build.operation}: input.items[${i}] is the Collection itself (${parsed.collection.uri}). A Collection cannot contain itself. Nothing was sent.`,
      );
    }
  });

  const first = await readOwnCollection(build, parsed.collection);
  const firstPass = selectItemsToAdd(planned, first.current, deduplicate);
  if (firstPass.toAdd.length === 0) {
    return { ...first.stored.ref, added: 0, skipped: firstPass.skipped, items: [] };
  }
  assertCollectionCapacity(
    build,
    "Collection",
    first.stored.ref.uri,
    first.current.items?.length ?? 0,
    firstPass.toAdd.length,
  );

  const { created, refOf } = await prepareSlots(
    build,
    firstPass.toAdd.map((item) => item.slot),
    { checkKeys: true, otherWrites: 1 },
  );

  const head = await readCommitGuard(build, created);
  const second = await readOwnCollection(build, parsed.collection, build.uploads.size > 0);

  // Re-check deduplication and capacity against the fresh Collection in case another write
  // landed while slots were prepared (when `collection.cid` was not pinned).
  const secondPass = selectItemsToAdd(firstPass.toAdd, second.current, deduplicate);
  const totalSkipped = firstPass.skipped + secondPass.skipped;
  if (secondPass.toAdd.length === 0) {
    return { ...second.stored.ref, added: 0, skipped: totalSkipped, items: [] };
  }

  const existingItems = second.current.items ?? [];
  assertCollectionCapacity(
    build,
    "Collection",
    second.stored.ref.uri,
    existingItems.length,
    secondPass.toAdd.length,
  );

  const appended = secondPass.toAdd.map((item) =>
    compact({ itemIdentifier: refOf(item.slot), itemWeight: item.weight }),
  );
  const updated = await submitCollectionUpdate(
    build,
    { ...second.current, items: [...existingItems, ...appended] },
    rkey,
    second.stored.ref.cid,
    { creates: [...created.values()], swapCommit: head },
  );

  return {
    ...updated.ref,
    added: secondPass.toAdd.length,
    skipped: totalSkipped,
    items: secondPass.toAdd.map((item) => item.result(created, refOf)),
  };
}
