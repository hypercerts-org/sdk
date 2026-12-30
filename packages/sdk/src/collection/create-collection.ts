import type { SDKContext } from "../context.js";
import { createBuildContext } from "../internal/build-context.js";
import { RKEY_RETRY_SAFE_REASON } from "../internal/create-record.js";
import { prepareSlots } from "../internal/slots.js";
import { submitCreateOnly, submitWrites } from "../internal/submit-writes.js";
import type { CreateOptions } from "../write-options.js";
import {
  type CollectionInput,
  type CreateCollectionResult,
  planCollection,
} from "./build-collection.js";

const OPERATION = "createCollection";

/**
 * Creates a Collection (`org.hypercerts.collection`) with its items and supporting records, in one
 * atomic write: the Collection, and every new Activity, Feature, child Collection, location and
 * tag in it.
 *
 * @remarks
 * Each item is exactly one of `{ activity }`, `{ feature }` and `{ collection }` (the data of a
 * new record, created with the same rules as {@link createActivity}, {@link createFeature} and
 * this function) or `{ uri }` (an existing record of any lexicon, reused as it is). The
 * choice is explicit; the SDK never guesses it from the fields. Each item can have a `weight`.
 * The same holds for `location` and `tags`: the data of a new record, or `{ uri }` of an existing
 * one. The SDK builds every strong reference itself, pointing at the exact CID of each new record.
 *
 * Existing records are read once to learn their current CID, never rewritten, and may belong to
 * another account if they are public. Nothing is searched for or deduplicated: the same data twice
 * creates two records, and the same `{ uri }` twice gives two items. Order is kept, and weights are
 * stored as the strings you pass; they are not normalised.
 *
 * `description` is a string or a Leaflet document (with `$type: "pub.leaflet.pages.linearDocument"`),
 * both stored in the Collection, or `{ uri }` of an existing record of any type, stored as a
 * reference. `avatar` and `banner` are a URL string, stored as it is, an image `Blob` or `File`
 * that the SDK uploads, or a `TypedBlobRef` of a blob already in the target repository that is
 * reused without uploading (pass the inner ref). `createdAt` defaults to the time of the call, for
 * every new record.
 *
 * Everything is created in one `com.atproto.repo.applyWrites` request, which the PDS commits as a
 * whole: all the records exist afterwards, or none do. One write holds at most 200 records, the
 * Collection and every record nested in it included; the SDK never splits a call, so a larger one
 * throws before anything is read or uploaded. Create some records first and pass them as `{ uri }`.
 * The session needs `create` on every collection it writes to. On your own repository, a call with
 * `rkey` that creates only the Collection uses `putRecord`, so the OAuth session also needs `update`
 * on `org.hypercerts.collection`.
 *
 * A new tag's record key is `<category>.<key>`, so the SDK checks first that no such tag exists and
 * throws {@link RecordAlreadyExistsError} if one does; use the existing tag's `uri` instead. Two
 * new tags with the same key in one call are an `InvalidInputError`.
 *
 * Order: validate input, count records, read existing records and tag keys, upload blobs, build,
 * write. Input, media-limit and read errors stop before any upload; a lexicon rule that rejects a
 * record is found at build time, after files may have uploaded. Uploaded blobs are not rolled
 * back; see {@link uploadBlob}. Not supported: `signatures` in the input.
 *
 * `avatar` and `banner` take a `TypedBlobRef` to reuse a blob that must already exist in the
 * repository written to (same-repository only; no cross-repository fetch or copy is attempted).
 *
 * The Collection's record key is a new TID chosen by the SDK, or `options.rkey` when supplied. A
 * Collection's lexicon key rule is `tid`, so a supplied key must be a valid TID; nested records
 * (items, tags, locations) keep their own keys. An invalid key throws `InvalidInputError` before
 * any request; a taken key throws {@link RecordAlreadyExistsError} without overwriting the existing
 * record. With a supplied `rkey`, calling again after {@link WriteOutcomeUnknownError} is safe
 * while the record at that key exists (see {@link CreateOptions}).
 *
 * To change an existing Collection's metadata or items, use {@link updateCollection},
 * {@link addCollectionItems}, {@link removeCollectionItems} or {@link addActivityToCollection}.
 *
 * @param context - The shared context from {@link createSDKContext}. Its client must be
 * authenticated; the records are created in that account's repo.
 * @param input - The Collection, its items and the records it needs. See {@link CollectionInput}.
 * @param options - Optional. `{ repo }`: the DID of an organization to write to through the Certified Group Service instead of the account's own repository; see {@link WriteOptions}. Needs `cgs` on the context.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 *   `{ rkey }`: the Collection's record key; must be a valid TID (`tid` rule). Omitted, a fresh TID is generated. See {@link CreateOptions}.
 * @returns The new Collection's URI and CID, and what was created or reused for its location, tags
 * and items, in input order. See {@link CreateCollectionResult}.
 * @throws {@link InvalidInputError} If `input` has an unknown field, an item that is not exactly
 * one of the four choices, a malformed or handle-based `{ uri }` (or a `location` or `tag` URI of
 * the wrong type), a `description` that is none of the three forms, an invalid weight, an invalid
 * `rkey`, a nested record that is invalid, more new records than one write holds, or any value the
 * lexicons do not allow. The message names the field. Nothing was written.
 * @throws {@link RecordResolutionError} If an existing record the input points at cannot be read,
 * or the SDK cannot check whether a new tag's key is free. `reason` says whether retrying can help
 * (`"unavailable"`) or not. Nothing was written.
 * @throws {@link ServiceAuthError} For organization writes through CGS (`{ repo }`), if the
 * account's PDS refuses or fails to issue a service-auth token. The request that needed the token
 * was not sent; blobs uploaded earlier in the call stay uploaded.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 * 64 bytes or, for a `did:key` signer, does not verify. Other keys get only the length check.
 * @throws {@link Error} If the client is not authenticated, or an upload fails. Nothing was written.
 * @throws {@link RecordAlreadyExistsError} If the supplied `rkey` or a new tag's key is taken. A
 * confirmed refusal writes nothing and leaves the existing record unchanged; an identical keyed
 * retry on your own repository (same content/CID) is a no-op returning the existing record instead.
 * After an uncertain CGS answer, this error can be raised after records were written: check
 * `attempted`.
 * @throws {@link WriteRejectedError} If the PDS rejected the write (HTTP 4xx).
 * @throws {@link WriteOutcomeUnknownError} If the PDS gave no usable answer. Without `rkey`, not safe
 * to call again: a retry can duplicate records under new keys. With a supplied `rkey`, calling again
 * is safe while the record at that key exists: it either creates everything or fails with
 * {@link RecordAlreadyExistsError}; if that record was deleted in between, a retry writes new
 * supporting records too. Check that URI and compare its CID with `attempted` before relying on the
 * records. `attempted` lists the new records, Collection last.
 * @throws {@link WriteResultMismatchError} If the PDS reported different URIs or CIDs than the SDK
 * computed.
 *
 * @example A Collection with a new Activity, a new Feature and an existing Activity
 * ```ts
 * import { createCollection } from "@hypercerts-org/sdk/collection";
 *
 * // `context` comes from createSDKContext.
 * const collection = await createCollection(context, {
 *   type: "portfolio",
 *   title: "Phobjikha valley restoration",
 *   description: "Everything we do in the valley.",
 *   avatar: "https://example.org/valley.png", // a URL is stored as it is
 *   items: [
 *     {
 *       activity: {
 *         title: "Reforestation in the Phobjikha valley",
 *         shortDescription: "Planting 5,000 native trees.",
 *       },
 *       weight: "2", // created
 *     },
 *     { feature: { type: "zone", title: "Valley floor zone" } }, // created
 *     { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e8", weight: "0.5" }, // reused
 *   ],
 * });
 * console.log(collection.uri, collection.items[0]); // { uri, cid, type: "activity", created: true, ... }
 * ```
 *
 * @example A child Collection, a new tag and an existing location
 * ```ts
 * import { createCollection } from "@hypercerts-org/sdk/collection";
 *
 * await createCollection(context, {
 *   title: "Bhutan programmes",
 *   location: { uri: "at://did:plc:abc123/app.certified.location/3k2a4b5c6d7e8" }, // reused
 *   tags: [{ category: "theme", key: "forest", name: "Forest", status: "accepted" }], // created
 *   items: [
 *     {
 *       collection: {
 *         title: "Phobjikha",
 *         items: [{ uri: "at://did:plc:abc123/org.hypercerts.collection/3k2a4b5c6d7e8" }],
 *       },
 *     },
 *   ],
 * });
 * ```
 *
 * @example Setting the Collection's record key
 * ```ts
 * import { createCollection } from "@hypercerts-org/sdk/collection";
 *
 * const collection = await createCollection(
 *   context,
 *   { title: "Bhutan programmes" },
 *   { rkey: "3k2a4b5c6d7ef" }, // a TID; any other key throws InvalidInputError
 * );
 * console.log(collection.uri); // at://<did>/org.hypercerts.collection/3k2a4b5c6d7ef
 * ```
 *
 * @example An item is not a bare Activity
 * ```ts
 * import { createCollection } from "@hypercerts-org/sdk/collection";
 *
 * await createCollection(context, {
 *   title: "Portfolio",
 *   // InvalidInputError: an item is { activity }, { feature }, { collection } or { uri }
 *   items: [{ title: "Reforestation", shortDescription: "Planting trees." } as never],
 * });
 * ```
 *
 * @example Handling an unknown outcome
 * ```ts
 * import { createCollection, WriteOutcomeUnknownError } from "@hypercerts-org/sdk/collection";
 *
 * try {
 *   await createCollection(context, input);
 * } catch (error) {
 *   if (error instanceof WriteOutcomeUnknownError) {
 *     // The Collection is last. Check it with com.atproto.repo.getRecord: the write is
 *     // all-or-nothing, so if it exists, every record in `attempted` does.
 *     console.log(error.attempted.map((ref) => ref.uri));
 *   }
 *   throw error;
 * }
 * ```
 */
export async function createCollection(
  context: SDKContext,
  input: CollectionInput,
  options?: CreateOptions,
): Promise<CreateCollectionResult> {
  const build = createBuildContext(context, OPERATION, options);
  const planned = planCollection(build, "input", input, undefined, options?.rkey);
  // Reads and key checks first, then uploads: a URI that cannot be resolved, or a taken key, fails
  // before anything is uploaded.
  const { created, refOf, createOnly } = await prepareSlots(build, [planned.slot], {
    checkKeys: true,
    createOnly: true,
  });
  const writes = [...created.values()];
  const [only] = writes;
  const topLevel = writes[writes.length - 1];
  if (createOnly && only !== undefined && writes.length === 1) {
    await submitCreateOnly(
      build,
      only,
      options?.rkey === undefined
        ? undefined
        : { retrySafe: true, retrySafeReason: RKEY_RETRY_SAFE_REASON },
    );
  } else {
    await submitWrites(
      build,
      writes,
      options?.rkey === undefined || topLevel === undefined
        ? undefined
        : {
            retrySafe: true,
            retrySafeReason: RKEY_RETRY_SAFE_REASON,
            suppliedKey: topLevel,
          },
    );
  }
  return planned.result(created, refOf);
}
