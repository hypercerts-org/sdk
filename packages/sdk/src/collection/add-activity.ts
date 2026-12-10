import { l, type RecordKeyString } from "@atproto/lex";
import * as collection from "@hypercerts-org/lexicon/org/hypercerts/collection";
import {
  type ActivityEntryResult,
  entryWeight,
  planActivityEntry,
} from "../activity/activity-entry.js";
import type { SDKContext } from "../context.js";
import {
  type BuildContext,
  createBuildContext,
  parseInput,
  prepareUpdated,
} from "../internal/build-context.js";
import { compact, strictObject } from "../internal/input.js";
import type { PreparedRecord } from "../internal/prepare-record.js";
import { parseOwnTargetUri } from "../internal/record-update.js";
import { readRecord, type StoredRecord, type StrongRef } from "../internal/resolve-record-ref.js";
import { type Planned, prepareSlots } from "../internal/slots.js";
import { submitWrites } from "../internal/submit-writes.js";
import type { WriteOptions } from "../write-options.js";
import {
  assertCollectionCapacity,
  selectItemsToAdd,
  validateStoredCollection,
} from "./collection-record.js";

const collectionRef = strictObject({ uri: l.string() });

/**
 * How one public operation names the Collection it adds to, and what else it requires of it.
 *
 * `addActivityToCollection` and `addActivityToProject` do the same work; they differ in
 * the words of their messages and in the Project's check of the Collection's `type`.
 */
interface AddActivityTarget {
  /** The input field that holds the `{ uri }`, as the caller wrote it: "collection" or "project". */
  readonly field: string;
  /** What the record is called in messages: "Collection" or "Project". */
  readonly noun: string;
  /**
   * Refuses a stored Collection this operation does not take: throws a TypeError that says what to
   * do instead. Runs on both reads of the Collection, because only the second is guarded.
   */
  readonly check?: (stored: collection.Main, uri: string) => void;
}

/** What both public operations return: the Collection, the Activity, and whether nothing was written. */
type AddActivityResult = StrongRef & { activity: ActivityEntryResult; skipped: boolean };

/**
 * Adds one Activity, new or existing, to a Collection in the signed-in account's repo, in one atomic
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
 * Throws TypeError for input the caller must change, Error for anything unreadable or a Collection
 * that cannot take the item, and what `submitWrites` throws.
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
  const {
    uri,
    activity: activityValue,
    weight,
    deduplicate,
  } = parseAddInput(build, target.field, input);
  const rkey = parseOwnTargetUri(build, target.field, collection.main.$type, target.noun, uri);
  const planned = planActivityEntry(build, "input.activity", activityValue);
  const first = await readCollection(context, build, target, uri, planned, deduplicate);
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
  const head = created.size === 0 ? undefined : await build.target.readHead();
  const second = await readCollection(context, build, target, uri, planned, deduplicate);
  if (second.skipped !== undefined) return second.skipped;
  const item = compact({ itemIdentifier: refOf(planned.slot), itemWeight: weight });
  const updated = await appendItem(build, target, second.current, rkey, item);

  await submitWrites(build, [...created.values()], {
    updates: [{ record: updated, swapRecord: second.stored.ref.cid, noun: target.noun }],
    swapCommit: head,
  });
  return { ...updated.ref, activity: planned.result(created, refOf), skipped: false };
}

// The input of both public operations, which differ only in the name of the field that holds the
// Collection's `{ uri }`: that, the Activity (checked by `planActivityEntry`), the weight of its
// item and `deduplicate`.
function parseAddInput(build: BuildContext, field: string, input: unknown) {
  const shape: Record<string, l.Validator> = {
    [field]: l.unknown(),
    activity: l.unknown(),
    weight: entryWeight,
    deduplicate: l.optional(l.boolean()),
  };
  const parsed = parseInput(build, "input", strictObject(shape), input);
  const { uri } = parseInput(build, `input.${field}`, collectionRef, parsed[field]);
  return {
    uri,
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
  context: SDKContext,
  build: BuildContext,
  target: AddActivityTarget,
  uri: string,
  planned: Planned<ActivityEntryResult>,
  deduplicate: boolean,
): Promise<ReadCollection> {
  const stored = await readRecord(context, uri, build.operation);
  const current = validateStoredCollection(build, target.noun, stored, target.check);
  const listed = listedActivity(planned, current, deduplicate);
  if (listed !== undefined) {
    return { stored, current, skipped: skippedResult(stored, listed) };
  }
  assertCollectionCapacity(build, target.noun, uri, current.items?.length ?? 0, 1);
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
  return { ...ref, activity: { ...activity, created: false }, skipped: true };
}

type Item = NonNullable<collection.Main["items"]>[number];

// The Collection as it will be written: the stored record with `item` added at the end of `items`
// and everything else untouched.
async function appendItem(
  build: BuildContext,
  target: AddActivityTarget,
  current: collection.Main,
  rkey: RecordKeyString,
  item: Item,
): Promise<PreparedRecord> {
  const items = current.items ?? [];
  return prepareUpdated(
    build,
    target.noun,
    collection.main,
    { ...current, items: [...items, item] },
    rkey,
  );
}
