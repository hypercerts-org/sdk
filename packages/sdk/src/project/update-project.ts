import { l } from "@atproto/lex";
import * as activity from "@hypercerts-org/lexicon/org/hypercerts/claim/activity";
import * as collection from "@hypercerts-org/lexicon/org/hypercerts/collection";
import { entryWeight, planActivityEntry } from "../activity/activity-entry.js";
import {
  assertCollectionCapacity,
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
import { compact, strictObject } from "../internal/input.js";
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
 * `signatures`, non-plain `description`, and untouched `items`); `null` removes an optional field.
 *
 * When `activities` is given, it replaces only the Project's Activity items while preserving any
 * non-Activity items (such as Features or child Collections) untouched. For any existing Activity
 * `{ uri }` whose `weight` is omitted, its existing `itemWeight` in the Project (if any) is
 * preserved. Passing `type` or `items` throws `TypeError` (use `updateCollection` from
 * `@hypercerts-org/sdk/collection` for arbitrary collections).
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
   * `null` is not accepted. Omitting `weight` on an Activity already in the Project preserves (and
   * does not clear) its existing `itemWeight`.
   */
  activities?: readonly ProjectActivityInput[] | undefined;
}

/**
 * The result of {@link updateProject}: the updated Project's URI and new CID, plus any `location`,
 * `tags` or `activities` set by the call.
 */
export interface UpdateProjectResult extends UpdateCollectionResult {
  /** Present when the call set `activities` to an array, in input order. */
  activities?: readonly ProjectActivityResult[];
}

const REFUSED_FIELDS = {
  type: 'a Project always has type "project". To update a Collection of another type, use updateCollection from @hypercerts-org/sdk/collection',
  items:
    "a Project updates its Activities in `activities`, each { activity, weight? } with the data of a new Activity or { uri } of an existing one. To change non-Activity items, use @hypercerts-org/sdk/collection",
} as const;

const activityEntrySchema = strictObject({ activity: l.unknown(), weight: entryWeight });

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
 * `type`, `createdAt`, `signatures`, untouched fields, non-Activity items, and existing Activity
 * weights when omitted.
 *
 * @param context - SDK context from {@link createSDKContext}, with an authenticated client.
 * @param input - The Project target `{ uri, cid? }` and at least one field to update or clear.
 * @param options - Optional write options. Pass `{ repo: orgDid }` to update a Project in an
 *   organization's repository through the Certified Group Service.
 * @returns The Project's URI and new CID, plus `location`, `tags` and `activities` when set.
 *
 * @throws {@link TypeError} Invalid input, `type` or `items` passed, no fields to update, invalid
 *   blob size/type, more than 20 tags or 1,000 activities, more than 200 records in one write,
 *   duplicate new tag keys, a URI that is not an `org.hypercerts.collection` record in the repo
 *   written to, a Collection whose `type` is not `"project"`, or a resulting record that fails
 *   lexicon validation. Input and supporting-record checks run before `avatar`/`banner` uploads;
 *   nothing is written.
 * @throws {@link RecordResolutionError} The Project, a referenced `{ uri }` record, or a
 *   repository cannot be read (`reason: "not_found"`, `"invalid"`, or `"unavailable"`), or the
 *   stored Project is not a valid `org.hypercerts.collection` record (`reason: "invalid"`).
 * @throws {@link RecordAlreadyExistsError} A new vocabulary tag's `<category>.<key>` is already
 *   taken. Nothing is uploaded or written.
 * @throws {@link ServiceAuthError} For organization writes through CGS, the signed-in account's PDS
 *   could not issue a service-auth token.
 * @throws {@link WriteRejectedError} The PDS or CGS rejected the write — including
 *   `code: "InvalidSwap"` when `project.cid` does not match or the Project (or repo, when also
 *   creating new records) changed concurrently. Nothing was written; read afresh and call again.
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
 * one record per request without `swapCommit`, with `swapRecord` on the Project update and
 * {@link PartialWriteError} on mid-batch failure).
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
          media,
          refOf,
          skipSlots,
        );
        if (plannedActivities === undefined) return base;

        const { weightsByUri, nonActivityItems } = partitionProjectItems(current.items ?? []);
        assertCollectionCapacity(
          build,
          "Project",
          parsed.project.uri,
          nonActivityItems.length,
          plannedActivities.length,
        );
        if (skipSlots) return base;

        const activityItems = plannedActivities.map(({ planned, weight }) => {
          const ref = refOf?.(planned.slot);
          const resolvedWeight = weight ?? (ref ? weightsByUri.get(ref.uri) : undefined);
          return compact({ itemIdentifier: ref, itemWeight: resolvedWeight });
        });
        const nextItems = [...activityItems, ...nonActivityItems];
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

function partitionProjectItems(items: NonNullable<collection.Main["items"]>) {
  const weightsByUri = new Map<string, string>();
  const nonActivityItems: NonNullable<collection.Main["items"]>[number][] = [];
  for (const item of items) {
    const uri = item.itemIdentifier.uri;
    if (collectionOf(uri) === activity.main.$type) {
      if (item.itemWeight !== undefined && !weightsByUri.has(uri)) {
        weightsByUri.set(uri, item.itemWeight);
      }
    } else {
      nonActivityItems.push(item);
    }
  }
  return { weightsByUri, nonActivityItems };
}
