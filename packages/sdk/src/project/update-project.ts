import { l } from "@atproto/lex";
import * as activity from "@hypercerts-org/lexicon/org/hypercerts/claim/activity";
import * as collection from "@hypercerts-org/lexicon/org/hypercerts/collection";
import { clearableEntryWeight, planActivityEntry } from "../activity/activity-entry.js";
import {
  assertCollectionCapacity,
  buildPatchedCollectionMetadata,
  collectionItem,
  collectionMetadataSchemaFields,
  MAX_COLLECTION_ITEMS,
  planCollectionMetadataSlots,
  resolveReplacementWeights,
  summariseCollectionMetadata,
} from "../collection/collection-record.js";
import type {
  UpdateCollectionInput,
  UpdateCollectionResult,
} from "../collection/update-collection.js";
import type { SDKContext } from "../context.js";
import { parseInput } from "../internal/build-context.js";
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
 * non-plain `description`, other `signatures` and untouched `items`); `null` removes an optional
 * field. The stored `createdVia` is replaced; see {@link updateProject}.
 *
 * When `activities` is given, it replaces only the Project's Activity items while preserving any
 * non-Activity items (such as Features or child Collections) untouched. The new Activities take the
 * place of the first existing Activity, so non-Activity items keep their order: those that were
 * before the first Activity stay before the new ones, and all the others, also those that were
 * between Activities, follow them. When the Project had no Activities, the new Activities go after
 * all the other items. An entry that names an existing Activity as `{ uri }` and omits `weight`
 * keeps the weight that Activity has in the Project; `weight: null` removes it. See
 * {@link UpdateProjectInput.activities} for how an Activity listed more than once is matched.
 *
 * Passing `type` or `items` throws `TypeError`. To change a Project's non-Activity items, use
 * `addCollectionItems` or `removeCollectionItems` from `@hypercerts-org/sdk/collection`. To replace
 * every item of the Project, its Activities included, pass `items` to `updateCollection` from
 * there: unlike `activities`, it replaces the whole list. `updateCollection` also changes the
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
   * an existing Activity.
   *
   * An entry with `{ uri }` and no `weight` keeps the weight the Project stores for that URI.
   * `weight: null` stores none, and a string sets it. When the Project lists an Activity more than
   * once, entries and stored items are matched by occurrence: the first entry for a URI takes the
   * weight of the first stored item with that URI (none, when that item has none), the second
   * entry the second's, and entries beyond the stored count get none. An entry with its own
   * `weight` still counts as an occurrence. A new Activity (the data of one) never keeps a weight:
   * without `weight` it has none. URIs are compared as exact strings: a stored item that names the
   * Activity with a handle (`at://alice.example.com/...`) does not match the entry that names it
   * with its DID, so pass `weight` when you replace such an item.
   *
   * `[]` removes all Activity items; `items` is then stored as an empty list when no other items
   * remain, never removed. `null` is not accepted.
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
   * Omitted: an Activity `{ uri }` already in the Project keeps its weight (see
   * {@link UpdateProjectInput.activities}); a new Activity has none. `null`: no weight.
   */
  weight?: string | null | undefined;
}

/**
 * The result of {@link updateProject}: the updated Project's URI and new CID, plus any
 * `description`, `location`, `tags` or `activities` set by the call.
 */
export interface UpdateProjectResult extends Omit<UpdateCollectionResult, "items"> {
  /** Present when the call set `activities` to an array, in input order. */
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
    if (!isInputObject(value)) return;
    for (const [field, advice] of Object.entries(REFUSED_FIELDS)) {
      if (field in value) {
        throw new TypeError(`${build.operation}: input.${field} is not accepted: ${advice}.`);
      }
    }
    if ((value as { activities?: unknown }).activities === null) {
      throw new TypeError(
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
 * `type`, `createdAt`, untouched fields, non-Activity items and the weights of Activities that are
 * kept, and other `signatures`.
 *
 * @param context - SDK context from {@link createSDKContext}, with an authenticated client or, for
 *   `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and no
 *   client.
 * @param input - The Project target `{ uri, cid? }` and at least one field to update or clear. Fails
 *   if the record changed since it was read.
 * @param options - Optional write options. Pass `{ repo: orgDid }` to update a Project in an
 *   organization's repository through the Certified Group Service.
 * @returns The Project's URI and new CID, plus `description`, `location`, `tags` and `activities`
 *   when set.
 *
 * @throws {@link TypeError} Invalid input, `type` or `items` passed, no fields to update, invalid
 *   blob size/type, more than 20 tags or 1,000 activities, more than 200 records in one write,
 *   duplicate new tag keys, a URI that is not an `org.hypercerts.collection` record in the repo
 *   written to, a Collection whose `type` is not `"project"`, or a resulting record that fails
 *   lexicon validation. Input and supporting-record checks run before `avatar`/`banner` uploads;
 *   nothing is written.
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
 *   `code: "InvalidSwap"` when `project.cid` does not match or the Project (or repo, when also
 *   creating new records) changed concurrently. Nothing was written. Without a pinned
 *   `project.cid`, call again to read afresh; a stale `project.cid` fails again, so call again
 *   without it, or with the Project's current CID.
 * @throws {@link WriteOutcomeUnknownError} No usable answer came back. Check `attempted` before
 *   retrying.
 * @throws {@link WriteResultMismatchError} The PDS reported different URIs or CIDs than computed.
 * @throws {@link PartialWriteError} For organization writes through CGS creating new records, a
 *   later request failed after at least one record landed. Nothing is rolled back.
 * @throws {@link SignatureError} If the context's `signer` throws, or returns a signature that is not
 *   64 bytes or, for a `did:key` signer, does not verify. Nothing was written; blobs uploaded earlier in
 *   the call stay uploaded.
 * @throws {@link Error} The client is not authenticated, the Project would exceed 1,000 items when
 *   combined with preserved non-Activity items, or a blob upload failed.
 *
 * @remarks
 * Signatures: the Project's `createdVia` signature signed the version that was read, so it no
 * longer verifies and is removed, whether or not the context has a `signer`. With a `signer` (see
 * {@link createSDKContext}) a new one, for the updated Project, is signed before the write and
 * appended. Other entries in `signatures` (`#inline` signatures, references to proof records) are
 * kept as they were and are not checked: if they signed the earlier version, they no longer verify
 * either. Records the call creates, such as a new location, are signed like any record this SDK creates.
 *
 * `{ uri }` values in `description`, `location`, `tags` and `activities` are strong references:
 * each record is read to pin its current CID. URL strings in `avatar` and `banner` are stored as
 * given and never fetched.
 *
 * Sends a single `putRecord` + `swapRecord` when no new records are created, or one atomic
 * `applyWrites` + `swapCommit` when creating new Activities, locations or tags (on CGS, writes go
 * one record per request without `swapCommit` and without reading the latest commit, with
 * `swapRecord` on the Project update and {@link PartialWriteError} on mid-batch failure).
 *
 * `Blob`/`File` values (`avatar`, `banner`, and the files of new Activities, locations and tags)
 * are uploaded before the write and are not rolled back if it fails; see {@link uploadBlob}. The
 * Project is read first, and read again when the call uploads blobs or has other records to read or
 * create (a `{ uri }` reference, a new Activity, location or tag); a call with none of those, for
 * example one that only changes the title, reads once. Its `type` is checked on every read, and so
 * is `project.cid`, so a change that lands during the uploads fails after the blobs are uploaded.
 * Without `project.cid`, the fields you did not pass (and the weights of kept Activities) are taken
 * from the last read, and the check on the Project itself fails only if it changes after that read.
 * When the call creates records in the account's own repository, the one atomic write is also
 * guarded by the repository's latest commit, so any write to the repository since then fails it
 * with `InvalidSwap`, even when the Project is unchanged.
 *
 * An entry `{ activity: { uri } }` without `weight` takes the weight of the stored Activity item
 * with that URI, `weight: null` stores none and a string sets it. When the Project lists an
 * Activity more than once, entries and stored items are matched by occurrence: the first entry for
 * a URI takes the first stored weight for it, the second entry the second, and entries beyond the
 * stored count get none (an entry with its own `weight` still counts as an occurrence). A new
 * Activity never takes a weight. The stored weights are those of the read the write is built from,
 * so with `project.cid` they are the weights of that version. Entries are not deduplicated: listing
 * an Activity twice stores two items.
 *
 * URIs are matched as exact strings and no handle is resolved: a stored item that names the
 * Activity with a handle (`at://alice.example.com/...`) is replaced like any other Activity item,
 * but its weight is not carried over to the entry that names the Activity with its DID. When you
 * replace such an item, pass `weight` explicitly.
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

        const weights = resolveReplacementWeights(
          current.items ?? [],
          plannedActivities.map(({ planned, weight }) => ({ slot: planned.slot, weight })),
        );
        const activityItems = plannedActivities.map(({ planned }, i) =>
          collectionItem(refOf(planned.slot), weights[i]),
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
