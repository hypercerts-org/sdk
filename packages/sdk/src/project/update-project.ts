import { l } from "@atproto/lex";
import * as activity from "@hypercerts-org/lexicon/org/hypercerts/claim/activity";
import * as collection from "@hypercerts-org/lexicon/org/hypercerts/collection";
import { clearableEntryWeight, planActivityEntry } from "../activity/activity-entry.js";
import {
  assertCollectionCapacity,
  buildPatchedCollectionMetadata,
  collectionMetadataSchemaFields,
  MAX_COLLECTION_ITEMS,
  planCollectionMetadataSlots,
  replacementItems,
  storedItemRefs,
  summariseCollectionMetadata,
} from "../collection/collection-record.js";
import type {
  UpdateCollectionInput,
  UpdateCollectionResult,
} from "../collection/update-collection.js";
import type { SDKContext } from "../context.js";
import { InvalidInputError } from "../errors.js";
import { parseInput, refuseFields } from "../internal/build-context.js";
import { compact, strictObject } from "../internal/input.js";
import { collectSlots } from "../internal/patch.js";
import type { RecordTarget } from "../internal/record-target.js";
import { createRecordPatchSpec, runRecordPatch } from "../internal/record-update.js";
import { collectionOf } from "../internal/resolve-record-ref.js";
import { isInputObject } from "../internal/slots.js";
import type { WriteOptions } from "../write-options.js";
import { assertIsProject } from "./assert-is-project.js";
import type { ProjectActivityInput, ProjectActivityResult } from "./build-project.js";

/**
 * The fields to change on an existing Project (`org.hypercerts.collection` with `type: "project"`).
 *
 * @remarks
 * Omitted (`undefined`) fields keep their existing values (including `type`, `createdAt`,
 * non-plain `description` and untouched `items`); `null` removes an optional field.
 *
 * `activities` replaces only the Project's Activity items; Features and child Collections stay. It
 * cannot move an Activity relative to them: the new Activities take the place of the first stored
 * Activity, so non-Activity items that were before it stay before, and all the others, also those
 * that were between Activities, follow. When the Project had no Activities, the new ones go after
 * all the other items. To choose the whole order, replace the list with `updateCollection` `items`.
 *
 * Passing `type` or `items` throws `InvalidInputError`. To change a Project's non-Activity items,
 * use `addCollectionItems` or `removeCollectionItems` from `@hypercerts-org/sdk/collection`. To
 * replace every item of the Project, its Activities included, pass `items` to `updateCollection`
 * from there: unlike `activities`, it replaces the whole list. `updateCollection` also changes the
 * metadata of a Collection of another type.
 */
export interface UpdateProjectInput extends Omit<UpdateCollectionInput, "collection" | "items"> {
  /**
   * The Project to update: `{ uri, cid? }`. Pass `{ uri: created.uri, cid: created.cid }` rather
   * than the full result of {@link createProject}.
   */
  project: RecordTarget;
  /**
   * Replacement Activities, in order (at most 1000 combined with the non-Activity items the Project
   * keeps). Each entry is `{ activity, weight? }` where `activity` is a new Activity or `{ uri }` of
   * an existing Activity. `[]` removes all Activity items; `items` is then stored as an empty list
   * when no other items remain, never removed. `null` is not accepted.
   *
   * An Activity the Project already lists keeps what the Project stores for it, as in
   * {@link UpdateCollectionInput.items}: its `weight` when the entry omits it (`null` stores none,
   * a string sets it), the CID its item pins, and any other fields of the item. It is not read
   * again, so a listed Activity that was deleted since can be kept. That CID can be older than the
   * Activity's current one, and one call cannot refresh it: to pin the current CID, remove the
   * Activity in one call and add it again in another. An Activity the Project does not list is read
   * to pin its current CID, and a new Activity (the data of one) has no weight unless it sets one.
   *
   * When the Project lists an Activity more than once, entries and stored items are matched by
   * occurrence: the first entry for a URI takes the first stored item with that URI (its weight,
   * CID and fields; none, when it has no weight), the second entry the second's, and entries beyond
   * the stored count are new. An entry with its own `weight` still counts as an occurrence. URIs
   * are compared as exact strings and no handle is resolved: a stored item that names the Activity
   * with a handle (`at://alice.example.com/...`) does not match the entry that names it with its
   * DID. Such an item can be removed (leave it out) but not kept or reordered: pass the DID form,
   * with `weight` if it had one.
   */
  activities?: readonly UpdateProjectActivityInput[] | undefined;
}

/**
 * One entry of {@link UpdateProjectInput.activities}: like {@link ProjectActivityInput}, except that
 * an omitted `weight` keeps the stored one and `weight: null` removes it.
 */
export interface UpdateProjectActivityInput extends Omit<ProjectActivityInput, "weight"> {
  /**
   * A positive decimal as a string, such as `"2"` or `"0.5"`, kept as written. Up to 100 chars.
   * Omitted: an Activity `{ uri }` already in the Project keeps its weight, a new one has none (see
   * {@link UpdateProjectInput.activities}). `null`: no weight.
   */
  weight?: string | null | undefined;
}

/**
 * The result of {@link updateProject}: the updated Project's URI and new CID, plus any
 * `description`, `location`, `tags` or `activities` set by the call.
 */
export interface UpdateProjectResult extends Omit<UpdateCollectionResult, "items"> {
  /**
   * Present when the call set `activities` to an array, one result per input entry in order, as in
   * {@link createProject}: `created` says whether the call created the Activity. The CID of an
   * Activity that was already listed is the one the Project stores for it, which can be older than
   * the Activity's current CID (see {@link UpdateProjectInput.activities}).
   */
  activities?: readonly ProjectActivityResult[];
}

const REFUSED_FIELDS = {
  type: 'a Project always has type "project". To update a Collection of another type, use updateCollection from @hypercerts-org/sdk/collection',
  items:
    "a Project updates its Activities in `activities`, each { activity, weight? } with the data of a new Activity or { uri } of an existing one. To change non-Activity items, use addCollectionItems or removeCollectionItems from @hypercerts-org/sdk/collection. To replace every item of the Project, Activities included, use updateCollection with `items` from @hypercerts-org/sdk/collection",
} as const;

const activityEntry = strictObject({ activity: l.unknown(), weight: clearableEntryWeight });

const PROJECT_PATCH_SPEC = createRecordPatchSpec({
  operation: "updateProject",
  schema: collection.main,
  noun: "Project",
  targetField: "project",
  required: ["title"],
  fields: {
    ...collectionMetadataSchemaFields,
    activities: l.optional(l.array(l.unknown(), { maxLength: MAX_COLLECTION_ITEMS })),
  },
  beforeParse: (build, value) => {
    refuseFields(build, value, REFUSED_FIELDS);
    if (isInputObject(value) && (value as { activities?: unknown }).activities === null) {
      throw new InvalidInputError(
        `${build.operation}: input.activities cannot be null: pass [] to remove all Activities, or omit it to keep them.`,
      );
    }
  },
  checkStored: (current, uri) =>
    assertIsProject("updateProject", "input.project", uri, current.type, {
      verb: "update",
      operation: "updateCollection",
    }),
});

/**
 * Updates an existing Project (`org.hypercerts.collection` with `type: "project"`) in the
 * signed-in account's repository (or an organization's with `{ repo: orgDid }`), preserving
 * `type`, `createdAt`, untouched fields, non-Activity items, and the weights and fields of
 * Activities that are kept.
 *
 * @param context - SDK context from {@link createSDKContext}, with an authenticated client or, for
 *   `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and no
 *   client.
 * @param input - The Project target `{ uri, cid? }` and at least one field to update or clear. Fails
 *   if the record changed since it was read.
 * @param options - Optional write options. Pass `{ repo: orgDid }` to update a Project in an
 *   organization's repository through the Certified Group Service.
 *   `{ swapCommit }`: write only if the repository's latest commit is still this one.
 * @returns The Project's URI and new CID, plus `description`, `location`, `tags` and `activities`
 *   when set.
 *
 * @throws {@link InvalidInputError} Invalid input, `type` or `items` passed, no fields to update, a
 *   `TypedBlobRef` whose MIME type or size the field does not allow, invalid blob size/type, more
 *   than 20 tags or 1,000 activities, more than 200 records in one write, duplicate new tag keys, a
 *   URI that is not an `org.hypercerts.collection` record in the repo written to, a Collection
 *   whose `type` is not `"project"`, or a resulting record that fails lexicon validation. Input and
 *   supporting-record checks run before `avatar`/`banner` uploads; nothing is written.
 * @throws {@link RecordResolutionError} The Project, a referenced `{ uri }` record or a repository
 *   cannot be read, the SDK cannot check whether a new tag's key is free, or it cannot read the
 *   repository's latest commit (`reason: "not_found"`, `"invalid"`, or `"unavailable"`); or the
 *   stored Project is not a valid `org.hypercerts.collection` record (`reason: "invalid"`). Nothing
 *   was written. If the read that failed is the one after the uploads, the uploaded blobs are not
 *   rolled back.
 * @throws {@link RecordAlreadyExistsError} A new vocabulary tag's `<category>.<key>` is already
 *   taken. Nothing is uploaded or written.
 * @throws {@link ServiceAuthError} For organization writes through CGS, the signed-in account's PDS
 *   could not issue a service-auth token.
 * @throws {@link WriteRejectedError} The PDS or CGS rejected the write — including
 *   `code: "InvalidSwap"` when `project.cid` does not match, the Project (or repo, when also
 *   creating new records) changed concurrently, it stopped being a Project while the call ran, an
 *   Activity of `activities` that kept its stored reference was re-pinned or removed, or another
 *   writer listed an Activity the call read as not listed, meanwhile. Nothing was written. Without
 *   a pinned `project.cid`, call again to read afresh; a stale `project.cid` fails again, so call
 *   again without it, or with the Project's current CID.
 *   With a `swapCommit` you passed, `InvalidSwap` also means the repository is no longer at it:
 *   calling again with it fails again, so pass a current one.
 * @throws {@link WriteOutcomeUnknownError} No usable answer came back. Check `attempted` before
 *   retrying.
 * @throws {@link WriteResultMismatchError} The PDS reported different URIs or CIDs than computed.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 *   64 bytes or, for a `did:key` signer, does not verify. Nothing was written; blobs uploaded earlier in
 *   the call stay uploaded.
 * @throws {@link Error} The client is not authenticated, the Project would exceed 1,000 items when
 *   combined with preserved non-Activity items, or a blob upload failed.
 *
 * @remarks
 * The record's `createdVia` signature is replaced: see {@link CreateSDKContextOptions.signer}.
 *
 * `{ uri }` values in `description`, `location` and `tags` are strong references: each record is
 * read to pin its current CID. So is each `activities` entry, except an Activity the Project
 * already lists, which keeps the CID of its stored item and is not read again (see
 * {@link UpdateProjectInput.activities}). URL strings in `avatar` and `banner` are stored as given
 * and never fetched.
 *
 * Sends a single `putRecord` + `swapRecord` when no new records are created, or one atomic
 * `applyWrites` + `swapCommit` when creating new Activities, locations or tags. Through CGS, a call
 * that creates new records is one `applyWrites` with no per-record check and no default
 * `swapCommit`: pass `swapCommit` ({@link WriteOptions}) to guard it.
 *
 * `Blob`/`File` values (`avatar`, `banner`, and the files of new Activities, locations and tags)
 * are uploaded before the write and are not rolled back if it fails; see {@link uploadBlob}. A
 * `TypedBlobRef` in `avatar`, `banner` or a nested media field reuses a blob that must already
 * exist in the repository written to, is validated against the field's lexicon limits before the
 * write, and skips the upload. Reuse is same-repository only: the SDK does not fetch or copy blobs
 * from another repository, and a missing blob surfaces the underlying PDS/CGS write error. The
 * Project is read first, and read again when the call uploads blobs or has other records to read or
 * create (a `{ uri }` reference that is not an Activity the Project already lists, a new Activity,
 * location or tag); a call with none of those, for example one that only changes the title or
 * reorders the listed Activities, reads once. Its `type` is checked on every read (a refusal on
 * the first is an `InvalidInputError`, on a later one `InvalidSwap`), and so is `project.cid`, so a
 * change that lands during the uploads fails after the blobs are uploaded. Without `project.cid`,
 * the fields you did not pass (and the weights and fields of kept Activities) are taken from the
 * last read, and the check on the Project itself fails only if it changes after that read. If
 * another writer re-pins or removes an Activity that kept its stored reference, or lists one the
 * call read as not listed, while the call runs, the call fails with `InvalidSwap` and writes
 * nothing.
 *
 * When the call creates records in the account's own repository, the one atomic write is also
 * guarded by the repository's latest commit, so any write to the repository since then fails it
 * with `InvalidSwap`, even when the Project is unchanged.
 *
 * @example
 * ```ts
 * import { updateProject } from "@hypercerts-org/sdk/project";
 *
 * // `context` comes from createSDKContext; `created` came from createProject.
 * const updated = await updateProject(context, {
 *   project: { uri: created.uri, cid: created.cid },
 *   title: "Phobjikha valley restoration — 2026",
 *   activities: [
 *     { activity: { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e8" } },
 *   ],
 * });
 * ```
 *
 * @example Reuse an Activity's image as the Project banner, without uploading it again
 * ```ts
 * import type { TypedBlobRef } from "@atproto/lex";
 * import { updateProject } from "@hypercerts-org/sdk/project";
 *
 * // `storedActivity` was read from the same repository; its `image` is a smallImage wrapper, so
 * // pass the inner TypedBlobRef (`storedActivity.image.image`), not the wrapper or the whole record.
 * await updateProject(context, {
 *   project: { uri: project.uri, cid: project.cid },
 *   banner: (storedActivity.image as { image: TypedBlobRef }).image,
 * });
 * ```
 * The blob must already exist in the repository written to (the account's own, or an
 * organization's with `{ repo: orgDid }`). The SDK validates it against the Project banner's
 * image and size limits, wraps it as `largeImage`, and does not call `uploadBlob`.
 *
 * @example Reordering and changing weights: an omitted `weight` keeps the stored one
 * ```ts
 * import { updateProject } from "@hypercerts-org/sdk/project";
 *
 * // `context` comes from createSDKContext; `created` came from createProject with weighted Activities.
 * await updateProject(context, {
 *   project: { uri: created.uri, cid: created.cid },
 *   activities: [
 *     // Keeps the weight this Activity has in the Project.
 *     { activity: { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e9" } },
 *     // Sets a weight.
 *     { activity: { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7e8" }, weight: "3" },
 *     // Removes the weight this Activity has.
 *     { activity: { uri: "at://did:plc:abc123/org.hypercerts.claim.activity/3k2a4b5c6d7f1" }, weight: null },
 *   ],
 * });
 * ```
 */
export async function updateProject(
  context: SDKContext,
  input: UpdateProjectInput,
  options?: WriteOptions,
): Promise<UpdateProjectResult> {
  return runRecordPatch(context, PROJECT_PATCH_SPEC, input, options, (build, parsed) => {
    const plannedActivities = parsed.activities?.map((entry, i) => {
      const { activity: activityValue, weight } = parseInput(
        build,
        `input.activities[${i}]`,
        activityEntry,
        entry,
      );
      return {
        planned: planActivityEntry(build, `input.activities[${i}].activity`, activityValue),
        weight,
      };
    });
    const metaSlots = planCollectionMetadataSlots(build, parsed);

    return {
      slots: collectSlots(
        metaSlots.descriptionSlot,
        metaSlots.locationSlot,
        metaSlots.tagSlots,
        plannedActivities?.map(({ planned }) => planned.slot),
      ),
      media: {
        avatar: [parsed.avatar, "image"] as const,
        banner: [parsed.banner, "largeImage"] as const,
      },
      // An Activity the Project already lists keeps its stored reference and is not read.
      knownRefs:
        plannedActivities &&
        ((current: collection.Main) =>
          storedItemRefs(
            plannedActivities.map(({ planned }) => planned),
            current,
          )),
      buildRecord: (current, media, _extra, refOf, skipSlots) => {
        const base = buildPatchedCollectionMetadata(
          "updateProject",
          "Project",
          current,
          parsed,
          metaSlots,
          { media, refOf, skipSlots },
        );
        if (plannedActivities === undefined) return base;

        const { nonActivityItems, before, after } = partitionProjectItems(current.items ?? []);
        assertCollectionCapacity(
          build,
          "Project",
          parsed.project.uri,
          nonActivityItems.length,
          plannedActivities.length,
          { kind: "replace", kept: "non-Activity items", list: "input.activities" },
        );
        if (skipSlots || refOf === undefined) return base;

        const activityItems = replacementItems(
          current.items ?? [],
          plannedActivities.map(({ planned, weight }) => ({ slot: planned.slot, weight })),
          refOf,
        );
        // An empty result is stored as `items: []`: only `null` removes a field, as everywhere.
        return { ...base, items: [...before, ...activityItems, ...after] };
      },
      toResult: (written, created, refOf) => ({
        ...written,
        ...summariseCollectionMetadata(metaSlots, created, refOf),
        ...compact({
          activities: plannedActivities?.map(({ planned }) => planned.result(created, refOf)),
        }),
      }),
    };
  });
}

// Splits a Project's items for replacing its Activities. The new Activities go where the first
// Activity was: non-Activity items before it stay before, and every other one, also one between two
// Activities, goes after the new ones. When there were no Activities, the new ones go after all the
// other items.
function partitionProjectItems(items: NonNullable<collection.Main["items"]>) {
  const before: NonNullable<collection.Main["items"]>[number][] = [];
  const after: NonNullable<collection.Main["items"]>[number][] = [];
  let seenActivity = false;
  for (const item of items) {
    const uri = item.itemIdentifier.uri;
    if (collectionOf(uri) === activity.main.$type) {
      seenActivity = true;
    } else {
      (seenActivity ? after : before).push(item);
    }
  }
  return { nonActivityItems: [...before, ...after], before, after };
}
