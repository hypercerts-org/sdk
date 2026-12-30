import { l } from "@atproto/lex";
import * as collection from "@hypercerts-org/lexicon/org/hypercerts/collection";
import {
  type ActivityEntryResult,
  entryWeight,
  planActivityEntry,
} from "../activity/activity-entry.js";
import type { SDKContext } from "../context.js";
import { type BuildContext, createBuildContext, parseInput } from "../internal/build-context.js";
import { strictObject } from "../internal/input.js";
import { type ReadStage, rereadStage } from "../internal/patch.js";
import { recordTarget } from "../internal/record-target.js";
import { type ParsedRecordTarget, parseOwnTargetUri } from "../internal/record-update.js";
import type { StoredRecord, StrongRef } from "../internal/resolve-record-ref.js";
import { type Planned, prepareSlots } from "../internal/slots.js";
import { readCommitGuard } from "../internal/submit-writes.js";
import type { WriteOptions } from "../write-options.js";
import {
  appendRetryAdvice,
  assertCollectionCapacity,
  collectionItem,
  readOwnCollection,
  selectItemsToAdd,
  submitCollectionUpdate,
} from "./collection-record.js";

/**
 * How one public operation names the Collection it adds to, and what else it requires of it.
 *
 * `addActivityToCollection` and `addActivityToProject` do the same work; they differ in
 * the words of their messages and in the Project's check of the Collection's `type`.
 */
interface AddActivityTarget {
  /** The input field that holds the `{ uri, cid? }`, as the caller wrote it: "collection" or "project". */
  readonly field: string;
  /** What the record is called in messages: "Collection" or "Project". */
  readonly noun: string;
  /**
   * Refuses a stored Collection this operation does not take, by throwing a `StoredRecordRefusal`
   * that says what to do instead. Runs on both reads of the Collection, because only the second is
   * guarded; on the second it is reported as `InvalidSwap`.
   */
  readonly check?: (stored: collection.Main, uri: string) => void;
}

/**
 * What both public operations return: the Collection, the Activity, and how many items were added
 * (`1`) or skipped (`1`, when the Activity was already an item and nothing was written).
 */
type AddActivityResult = StrongRef & {
  activity: ActivityEntryResult;
  added: 0 | 1;
  skipped: 0 | 1;
};

/**
 * Adds one Activity, new or existing, to a Collection in the repository written to, in one atomic
 * write guarded against a concurrent change to the Collection.
 *
 * Order, so that a mistake costs as little as possible:
 * 1. the URI and the entry are checked, with no request;
 * 2. the Collection is read and checked, so a missing, invalid or full one fails before any upload,
 *    unless another writer changes it during the uploads (step 4 reads it again). With
 *    `deduplicate`, an existing Activity that is already an item ends the call here: the Activity
 *    is not read, nothing is written, and the Collection is returned as read (`skipped`). Its type
 *    check comes first, and a full Collection is not an error then;
 * 3. an existing Activity is read and blobs are uploaded (see `prepareSlots`);
 * 4. with new records to create, the repository's head is read, then the Collection again, which is
 *    the read `swapCommit` guards: a write that lands between the head and the second read moves the
 *    head and fails the request, and one before the head is part of the Collection that was read.
 *    With an existing Activity only, there is no head: the Collection is read, and its CID is the
 *    `swapRecord` of the write;
 * 5. new records and the Collection go in one `applyWrites`; the Collection alone in one `putRecord`
 *    with `swapRecord`, which other writes to the account do not fail.
 *
 * The reads are `readOwnCollection`'s, as in `addCollectionItems`: a `cid` the caller pinned is
 * checked on both, and a Collection the operation refuses is an InvalidInputError on the first and
 * `InvalidSwap` on the second. The write is `submitCollectionUpdate`'s.
 *
 * Throws InvalidInputError for input the caller must change, Error for a Collection that cannot
 * take the item, RecordResolutionError for anything unreadable, and what `submitCollectionUpdate`
 * throws.
 *
 * The second read of step 4 is checked for a listed Activity again, as `addCollectionItems` does,
 * because another writer may have added it since the first read; the call then writes nothing, but
 * the Activity was read in step 3.
 */
export async function addActivity(
  context: SDKContext,
  operation: string,
  target: AddActivityTarget,
  input: unknown,
  options?: WriteOptions,
): Promise<AddActivityResult> {
  const build = createBuildContext(context, operation, options);
  const parsed = parseAddInput(build, target.field, input);
  const rkey = parseOwnTargetUri(
    build,
    `input.${target.field}`,
    collection.main.$type,
    target.noun,
    parsed.target.uri,
  );
  const planned = planActivityEntry(build, "input.activity", parsed.activity);
  const first = await readCollection(build, target, parsed, planned);
  if (first.skipped !== undefined) return first.skipped;

  // The records that need the network are read as late as possible, to keep the window in which
  // another write can slip in small. The head comes first: see `WriteTarget.readHead`.
  const { created, refOf } = await prepareSlots(build, [planned.slot], {
    checkKeys: true,
    // The Collection update goes in the same request.
    otherWrites: 1,
  });
  // Only a request that also creates records needs the whole repo's head: it is one `applyWrites`,
  // which has no per-record check. An update alone is guarded by the Collection's own CID.
  const head = await readCommitGuard(build, created);
  const second = await readCollection(build, target, parsed, planned, rereadStage(build));
  if (second.skipped !== undefined) return second.skipped;

  const item = collectionItem(refOf(planned.slot), parsed.weight);
  const updated = await submitCollectionUpdate(
    build,
    { ...second.current, items: [...(second.current.items ?? []), item] },
    rkey,
    second.stored.ref.cid,
    {
      noun: target.noun,
      creates: [...created.values()],
      swapCommit: head,
      ...appendRetryAdvice(
        target.noun,
        parsed.deduplicate,
        [planned],
        parsed.target.cid && `input.${target.field}.cid`,
      ),
    },
  );
  return { ...updated.ref, activity: planned.result(created, refOf), added: 1, skipped: 0 };
}

// What both public operations take, which differ only in the name of the field that holds the
// Collection's `{ uri, cid? }`: that, the Activity (checked by `planActivityEntry`), the weight of
// its item and `deduplicate`.
interface AddInput {
  readonly target: ParsedRecordTarget;
  readonly activity: unknown;
  readonly weight: string | undefined;
  readonly deduplicate: boolean;
}

function parseAddInput(build: BuildContext, field: string, input: unknown): AddInput {
  const shape: Record<string, l.Validator> = {
    [field]: recordTarget,
    activity: l.unknown(),
    weight: entryWeight,
    deduplicate: l.optional(l.boolean()),
  };
  const parsed = parseInput(build, "input", strictObject(shape), input);
  return {
    // The shape above made `parsed[field]` a record target.
    target: parsed[field] as ParsedRecordTarget,
    activity: parsed.activity,
    weight: parsed.weight as string | undefined,
    deduplicate: (parsed.deduplicate as boolean | undefined) ?? true,
  };
}

// The Collection as it was read: the stored record and its content, valid and accepted by the
// operation (for a Project, of type `project`). `skipped` is the result of the call when the
// Activity is already an item and `deduplicate` skips it; otherwise the Collection has room for one
// more item, or the read throws.
interface ReadCollection {
  readonly stored: StoredRecord;
  readonly current: collection.Main;
  readonly skipped: AddActivityResult | undefined;
}

async function readCollection(
  build: BuildContext,
  target: AddActivityTarget,
  { target: record, deduplicate }: AddInput,
  planned: Planned<ActivityEntryResult>,
  stage?: ReadStage,
): Promise<ReadCollection> {
  const { stored, current } = await readOwnCollection(build, record, {
    noun: target.noun,
    field: `input.${target.field}`,
    check: target.check,
    stage,
  });
  const listed = listedActivity(planned, current, deduplicate);
  if (listed !== undefined) {
    return { stored, current, skipped: skippedResult(stored, listed) };
  }
  assertCollectionCapacity(build, target.noun, stored.ref.uri, current.items?.length ?? 0, 1);
  return { stored, current, skipped: undefined };
}

// The reference an item of `current` already holds for the Activity, when `deduplicate` skips the
// Activity: it is an existing one whose URI is already an item (`selectItemsToAdd` decides). It is
// the CID the item pins, which may be older than the Activity's current version, because the
// Activity is not read.
function listedActivity(
  planned: Planned<ActivityEntryResult>,
  current: collection.Main,
  deduplicate: boolean,
): StrongRef | undefined {
  const { choice } = planned.slot;
  if (choice.kind !== "existing") return undefined;
  if (selectItemsToAdd([planned], current, deduplicate).toAdd.length > 0) return undefined;
  const listed = current.items?.find((item) => item.itemIdentifier.uri === choice.uri);
  return listed && { uri: listed.itemIdentifier.uri, cid: listed.itemIdentifier.cid };
}

// The result of a call that wrote nothing because the Activity was already an item: the Collection
// as read, and the Activity as the Collection lists it.
function skippedResult({ ref }: StoredRecord, activity: StrongRef): AddActivityResult {
  return { ...ref, activity: { ...activity, created: false }, added: 0, skipped: 1 };
}
