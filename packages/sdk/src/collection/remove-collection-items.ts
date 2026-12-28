import { l } from "@atproto/lex";
import type { SDKContext } from "../context.js";
import { strictObject } from "../internal/input.js";
import type { StrongRef } from "../internal/resolve-record-ref.js";
import type { ExistingRecord } from "../internal/slots.js";
import type { WriteOptions } from "../write-options.js";
import {
  collectionMutationSchema,
  nonEmptyItems,
  type RecordTarget,
  readOwnCollection,
  repeatSafeReason,
  startCollection,
  submitCollectionUpdate,
} from "./collection-record.js";

// Completes "calling removeCollectionItems again is safe: ..." in the unknown-outcome message.
const retrySafeReason = (cidField: string | undefined) =>
  repeatSafeReason("Collection", "finds the items already removed and writes nothing", cidField);

/**
 * Input for {@link removeCollectionItems}: the Collection to edit and the item URIs to remove.
 */
export interface RemoveCollectionItemsInput {
  /**
   * The Collection to remove items from: `{ uri, cid? }`. Pass
   * `{ uri: created.uri, cid: created.cid }` rather than the full result of
   * {@link createCollection}.
   */
  collection: RecordTarget;
  /**
   * The items to remove, each strictly as `{ uri }`, any AT-URI (a handle authority is accepted, so
   * an item another app stored that way can be removed; {@link updateCollection} and
   * {@link addCollectionItems} take only DIDs, so they cannot keep or add such an item). At least
   * one item is required.
   *
   * Pass `{ uri: item.itemIdentifier.uri }` — objects with extra fields such as `{ uri, cid }` are
   * rejected with `InvalidInputError`. URIs are matched directly against the Collection's stored
   * `itemIdentifier.uri` values without fetching the referenced records. Every matching entry is
   * removed; URIs not present are ignored, and if none match nothing is written (`removed: 0`).
   */
  items: readonly ExistingRecord[];
}

/**
 * The result of {@link removeCollectionItems}: the Collection's URI and CID, and how many item
 * entries were removed.
 */
export interface RemoveCollectionItemsResult extends StrongRef {
  /** How many item entries were removed (`0` when none of the given URIs were in the Collection). */
  removed: number;
}

/**
 * Removes one or more items by URI from an existing `org.hypercerts.collection` record in the
 * signed-in account's repository (or an organization's with `{ repo: orgDid }`), preserving all
 * remaining items, their weights, and every other field on the Collection.
 *
 * @param context - SDK context from {@link createSDKContext}, with an authenticated client or, for
 *   `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and no
 *   client.
 * @param input - The Collection target `{ uri, cid? }` and a non-empty list of `{ uri }` items to
 *   remove. Fails if the record changed since it was read.
 * @param options - Optional write options. Pass `{ repo: orgDid }` to update a Collection in an
 *   organization's repository through the Certified Group Service.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns The Collection's URI and CID, and how many item entries were removed (`0` when none
 *   matched, in which case no write is sent).
 *
 * @throws {@link InvalidInputError} Invalid input, empty `items`, an item URI that is not an
 * AT-URI, extra fields on an
 *   item (such as `{ uri, cid }`), or a Collection URI of another lexicon or repository. Nothing is
 *   written.
 * @throws {@link RecordResolutionError} The Collection cannot be read (`reason: "not_found"`,
 *   `"invalid"`, or `"unavailable"`), or the stored Collection is not a valid
 *   `org.hypercerts.collection` record (`reason: "invalid"`). Nothing was written.
 * @throws {@link ServiceAuthError} For organization writes through CGS, the signed-in account's PDS
 *   could not issue a service-auth token.
 * @throws {@link WriteRejectedError} The PDS or CGS rejected the write — including
 *   `code: "InvalidSwap"` when `collection.cid` does not match or the Collection changed
 *   concurrently. Nothing was written. Without a pinned `collection.cid`, call again to read
 *   afresh; a stale `collection.cid` fails again, so call again without it, or with the
 *   Collection's current CID.
 *   With a `swapCommit` you passed, `InvalidSwap` also means the repository is no longer at it:
 *   calling again with it fails again, so pass a current one.
 * @throws {@link WriteOutcomeUnknownError} No usable answer came back. Calling again is safe: it
 *   reads the Collection first and writes nothing if the items are already gone. If you passed
 *   `collection.cid` and the first attempt did succeed, the repeat fails with `"InvalidSwap"`
 *   (the Collection has a new CID): leave `cid` out or pass the current one.
 * @throws {@link WriteResultMismatchError} The PDS reported a different URI or CID than computed.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 *   64 bytes or, for a `did:key` signer, does not verify. Nothing was written.
 * @throws {@link Error} The client is not authenticated.
 *
 * @remarks
 * The record's `createdVia` signature is replaced: see {@link CreateSDKContextOptions.signer}.
 *
 * Removing items never fetches or deletes the referenced records themselves; it matches URIs
 * against stored `itemIdentifier.uri` entries and updates only the Collection's `items` array
 * (storing `items: []` when the last item is removed). Sends a single `putRecord` guarded by
 * `swapRecord`, so unrelated writes to the repository do not conflict.
 *
 * @example
 * ```ts
 * import { removeCollectionItems } from "@hypercerts-org/sdk/collection";
 *
 * // `context` comes from createSDKContext; `list` came from createCollection.
 * const result = await removeCollectionItems(context, {
 *   collection: { uri: list.uri, cid: list.cid },
 *   items: [{ uri: "at://did:plc:alice/app.certified.actor.profile/self" }],
 * });
 * ```
 */
export async function removeCollectionItems(
  context: SDKContext,
  input: RemoveCollectionItemsInput,
  options?: WriteOptions,
): Promise<RemoveCollectionItemsResult> {
  const { build, parsed, rkey } = startCollection(
    context,
    removeCollectionItemsSpec,
    input,
    options,
  );
  const { stored, current } = await readOwnCollection(build, parsed.collection);

  const toRemove = new Set(parsed.items.map((item) => item.uri));
  const currentItems = current.items ?? [];
  const nextItems = currentItems.filter((item) => !toRemove.has(item.itemIdentifier.uri));
  const removed = currentItems.length - nextItems.length;
  if (removed === 0) {
    return { ...stored.ref, removed: 0 };
  }

  const updated = await submitCollectionUpdate(
    build,
    { ...current, items: nextItems },
    rkey,
    stored.ref.cid,
    {
      retrySafe: true,
      retrySafeReason: retrySafeReason(parsed.collection.cid && "input.collection.cid"),
    },
  );

  return { ...updated.ref, removed };
}

const removeCollectionItemsSpec = {
  operation: "removeCollectionItems",
  schema: collectionMutationSchema({
    // Matched as strings against what is stored, never fetched, so any AT-URI is accepted: an item
    // another app stored with a handle authority must still be removable.
    items: nonEmptyItems(strictObject({ uri: l.string({ format: "at-uri" }) })),
  }),
};
