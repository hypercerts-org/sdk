import { l } from "@atproto/lex";
import * as activity from "@hypercerts-org/lexicon/org/hypercerts/claim/activity";
import * as collection from "@hypercerts-org/lexicon/org/hypercerts/collection";
import { planActivityEntry } from "../activity/activity-entry.js";
import {
  buildPatchedCollectionMetadata,
  collectionMetadataSchemaFields,
  MAX_COLLECTION_ITEMS,
  planCollectionMetadataSlots,
  summariseCollectionMetadata,
} from "../collection/collection-record.js";
import type {
  UpdateCollectionInput,
  UpdateCollectionResult,
} from "../collection/update-collection.js";
import type { SDKContext } from "../context.js";
import { parseInput } from "../internal/build-context.js";
import { compact, strictObject, WEIGHT_MAX_LENGTH, weightString } from "../internal/input.js";
import { collectSlots } from "../internal/patch.js";
import {
  createRecordPatchSpec,
  type RecordTarget,
  runRecordPatch,
} from "../internal/record-update.js";
import { collectionOf } from "../internal/resolve-record-ref.js";
import { isInputObject } from "../internal/slots.js";
import type { WriteOptions } from "../write-options.js";
import type { ProjectActivityInput, ProjectActivityResult } from "./build-project.js";

/**
 * The fields to change on an existing Project (`org.hypercerts.collection` with `type: "project"`).
 *
 * @remarks
 * Omitted (`undefined`) fields keep their existing values (including `type`, `createdAt`,
 * non-plain `description`, and untouched `items`); `null` removes an optional field.
 * Existing `signatures` are removed: each covers the exact content it signed, so none is valid
 * for the new version, and the SDK does not sign records.
 *
 * When `activities` is given, it replaces only the Project's Activity items while preserving any
 * non-Activity items (such as Features or child Collections) untouched. The new Activities take the
 * place of the first existing Activity, so non-Activity items keep their order: those that were
 * before the first Activity stay before the new ones, and all the others, also those that were
 * between Activities, follow them. When the Project had no Activities, the new Activities go after
 * all the other items. For any existing Activity `{ uri }` whose `weight` is omitted, its
 * existing `itemWeight` in the Project (if any) is preserved.
 *
 * Passing `type` or `items` throws `TypeError`. To change a Project's non-Activity items, use
 * `addCollectionItems` or `removeCollectionItems` from `@hypercerts-org/sdk/collection`;
 * `updateCollection` from there changes only the metadata of a Collection of another type, never
 * its `items`.
 */
export interface UpdateProjectInput extends Omit<UpdateCollectionInput, "collection"> {
  /**
   * The Project to update: `{ uri, cid? }`. Pass `{ uri: created.uri, cid: created.cid }` rather
   * than the full result of {@link createProject}.
   */
  project: RecordTarget;
  /**
   * Replacement Activities, in order (at most 1000 combined with any preserved non-Activity items).
   * Each entry is `{ activity, weight? }` where `activity` is a new Activity or `{ uri }` of an
   * existing Activity. Passing `[]` removes all Activity items while keeping non-Activity items;
   * `null` is not accepted. Omitting `weight` on an Activity already in the Project keeps its
   * existing `itemWeight`; `weight: null` removes it. When the Project stores the same Activity more
   * than once, an omitted `weight` takes the first stored weight the Activity has (an occurrence
   * without a weight is skipped), for every entry; pass `weight` to set each one.
   */
  activities?: readonly UpdateProjectActivityInput[] | undefined;
}

/**
 * One entry of {@link UpdateProjectInput.activities}: like {@link ProjectActivityInput}, except
 * that `weight: null` removes the weight an Activity already in the Project has.
 */
export interface UpdateProjectActivityInput extends Omit<ProjectActivityInput, "weight"> {
  /**
   * A positive decimal as a string, such as `"2"` or `"0.5"`, kept as written. Up to 100 chars.
   * Omitted: an Activity already in the Project under the same URI keeps its weight. `null`: no
   * weight.
   */
  weight?: string | null | undefined;
}

/**
 * The result of {@link updateProject}: the updated Project's URI and new CID, plus any
 * `description`, `location`, `tags` or `activities` set by the call.
 */
export interface UpdateProjectResult extends UpdateCollectionResult {
  /** Present when the call set `activities` to an array, in input order. */
  activities?: readonly ProjectActivityResult[];
}

const REFUSED_FIELDS = {
  type: 'a Project always has type "project". To update a Collection of another type, use updateCollection from @hypercerts-org/sdk/collection',
  items:
    "a Project updates its Activities in `activities`, each { activity, weight? } with the data of a new Activity or { uri } of an existing one. To change non-Activity items, use addCollectionItems or removeCollectionItems from @hypercerts-org/sdk/collection",
} as const;

const activityEntrySchema = strictObject({
  activity: l.unknown(),
  weight: l.optional(l.nullable(weightString(WEIGHT_MAX_LENGTH))),
});

const PROJECT_PATCH_SPEC = createRecordPatchSpec({
  operation: "updateProject",
  schema: collection.main,
  noun: "Project",
  targetField: "project",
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
  },
  checkStored: (current, uri) => {
    if (current.type === "project") return;
    const actual =
      current.type === undefined ? "has no type" : `has type ${JSON.stringify(current.type)}`;
    throw new TypeError(
      `updateProject: project.uri points at a Collection that ${actual}, but a Project has type "project": ${uri}. To update any Collection, use updateCollection from @hypercerts-org/sdk/collection.`,
    );
  },
});

/**
 * Updates an existing Project (`org.hypercerts.collection` with `type: "project"`) in the
 * signed-in account's repository (or an organization's with `{ repo: orgDid }`), preserving
 * `type`, `createdAt`, untouched fields, non-Activity items, and existing Activity weights when
 * omitted. Existing `signatures` are removed.
 *
 * @param context - SDK context from {@link createSDKContext}, with an authenticated client or, for
 *   `{ repo: orgDid }` writes through the Certified Group Service, with a CGS API key and no
 *   client.
 * @param input - The Project target `{ uri, cid? }` and at least one field to update or clear.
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
 * @throws {@link Error} The client is not authenticated, the Project would exceed 1,000 items when
 *   combined with preserved non-Activity items, or a blob upload failed.
 *
 * @remarks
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
 * Project is read before the uploads and again before the write, and its `type` is checked on both
 * reads. With `project.cid`, both reads must still have that CID, so a change that lands during the
 * uploads fails after the blobs are uploaded. Without it, the fields you did not pass are taken
 * from the second read, and the write fails only if the Project changes after that read.
 *
 * When the Project stores an Activity more than once, an entry that omits `weight` takes the first
 * stored weight the Activity has (an occurrence without a weight is skipped), so every such entry
 * gets that same weight. Pass `weight` on each entry to set them apart.
 *
 * An omitted `weight` is matched by exact URI. The SDK does not resolve handles, so a stored item
 * that names the Activity with a handle (`at://alice.example.com/...`) is replaced like any other
 * Activity item, but its weight is not carried over to the entry that names the same Activity with
 * its DID. When you replace such an item, pass `weight` explicitly.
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
        activityEntrySchema,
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

        const { weightsByUri, nonActivityItems, before, after } = partitionProjectItems(
          current.items ?? [],
        );
        const total = nonActivityItems.length + plannedActivities.length;
        if (total > MAX_COLLECTION_ITEMS) {
          throw new Error(
            `${build.operation}: the Project ${parsed.project.uri} would list ${nonActivityItems.length} non-Activity items and ${plannedActivities.length} Activities, ${total} in all, above the most a Project can hold (${MAX_COLLECTION_ITEMS}). No record was written.`,
          );
        }
        if (skipSlots) return base;

        const activityItems = plannedActivities.map(({ planned, weight }) => {
          const ref = refOf?.(planned.slot);
          return compact({
            itemIdentifier: ref,
            itemWeight: resolveItemWeight(weight, ref?.uri, weightsByUri),
          });
        });
        const nextItems = [...before, ...activityItems, ...after];
        const { items: _dropped, ...withoutItems } = base;
        return nextItems.length === 0
          ? withoutItems
          : ({ ...withoutItems, items: nextItems } as Omit<collection.Main, "$type">);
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

// `null` removes the weight, a given weight is used as it is, and an omitted one keeps the weight
// the Activity already had in the Project: the first one, if it was there more than once.
function resolveItemWeight(
  weight: string | null | undefined,
  uri: string | undefined,
  storedWeights: ReadonlyMap<string, string>,
): string | undefined {
  if (weight === null) return undefined;
  if (weight !== undefined) return weight;
  return uri === undefined ? undefined : storedWeights.get(uri);
}

// Splits a Project's items for replacing its Activities. The new Activities go where the first
// Activity was: non-Activity items before it stay before, and every other one, also one between two
// Activities, goes after the new ones. When there were no Activities, the new ones go after all the
// other items.
function partitionProjectItems(items: NonNullable<collection.Main["items"]>) {
  const weightsByUri = new Map<string, string>();
  const before: NonNullable<collection.Main["items"]>[number][] = [];
  const after: NonNullable<collection.Main["items"]>[number][] = [];
  let seenActivity = false;
  for (const item of items) {
    const uri = item.itemIdentifier.uri;
    if (collectionOf(uri) === activity.main.$type) {
      seenActivity = true;
      if (item.itemWeight !== undefined && !weightsByUri.has(uri)) {
        weightsByUri.set(uri, item.itemWeight);
      }
    } else {
      (seenActivity ? after : before).push(item);
    }
  }
  return { weightsByUri, nonActivityItems: [...before, ...after], before, after };
}
